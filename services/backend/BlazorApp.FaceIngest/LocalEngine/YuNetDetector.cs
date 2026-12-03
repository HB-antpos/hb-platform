using Microsoft.ML.OnnxRuntime;
using OrtSessionOptions = Microsoft.ML.OnnxRuntime.SessionOptions;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>一张检出的人脸：外框、五个关键点（图上从左到右的两只眼、鼻尖、两个嘴角）、置信度。坐标是传入图片的像素坐标。</summary>
internal sealed record DetectedFace(float X, float Y, float Width, float Height, float[] Landmarks, float Score)
{
    public float Area => Width * Height;

    /// <summary>两眼间距（像素）。脸越小这个数越小，可用作质量指标。</summary>
    public float EyeDistance => MathF.Sqrt(MathF.Pow(Landmarks[2] - Landmarks[0], 2) + MathF.Pow(Landmarks[3] - Landmarks[1], 2));
}

/// <summary>
/// YuNet 人脸检测（OpenCV Zoo，MIT 许可）。
/// 关键逻辑：必须按图片的实际尺寸运行（宽高各补到 32 的倍数，补的部分为黑），与 OpenCV 的 FaceDetectorYN 做法相同——
/// 阶段 0 评测用的就是后者，阈值也是在那个条件下标定的。官方模型文件把输入写死成 640×640，
/// 要先用 scripts/ops/face-eval/make_dynamic_yunet.py 转成输入尺寸可变的版本；
/// 如果偷懒把小图贴到 640×640 的黑底上，「人脸顶满画面」的图关键点会偏，特征与评测不一致（实测相似度 0.946）。
/// </summary>
internal sealed class YuNetDetector : IDisposable
{
    /// <summary>超过这个边长的图先等比缩小再检测（名单参考照片常见 2000 像素左右，不受影响）。</summary>
    internal const int MaxEdge = 2560;

    private static readonly int[] Strides = [8, 16, 32];

    private readonly InferenceSession _session;
    private readonly string _inputName;
    private readonly float _scoreThreshold;
    private readonly float _nmsThreshold;

    public YuNetDetector(string modelPath, OrtSessionOptions options, float scoreThreshold = 0.5f, float nmsThreshold = 0.3f)
    {
        _session = new InferenceSession(modelPath, options);
        var input = _session.InputMetadata.Single();
        _inputName = input.Key;
        var dimensions = input.Value.Dimensions;
        if (dimensions.Length != 4 || dimensions[2] > 0 || dimensions[3] > 0)
        {
            _session.Dispose();
            throw new InvalidOperationException(
                "YuNet model must accept a variable input size. Convert the official model with scripts/ops/face-eval/make_dynamic_yunet.py first.");
        }

        _scoreThreshold = scoreThreshold;
        _nmsThreshold = nmsThreshold;
    }

    public IReadOnlyList<DetectedFace> Detect(BgrImage image)
    {
        var scale = Math.Min(1f, (float)MaxEdge / Math.Max(image.Width, image.Height));
        var fitted = scale < 1f
            ? image.Resize(Math.Max(1, (int)(image.Width * scale)), Math.Max(1, (int)(image.Height * scale)))
            : image;
        var (paddedWidth, paddedHeight) = (PadTo32(fitted.Width), PadTo32(fitted.Height));

        // 模型要的是 BGR、0–255 的原始数值，不做归一化；图片放左上角，右边和下边不足 32 倍数的部分留黑。
        var tensor = new DenseTensor<float>([1, 3, paddedHeight, paddedWidth]);
        var buffer = tensor.Buffer.Span;
        var plane = paddedWidth * paddedHeight;
        for (var y = 0; y < fitted.Height; y++)
        {
            var source = y * fitted.Width * 3;
            var target = y * paddedWidth;
            for (var x = 0; x < fitted.Width; x++)
            {
                buffer[target + x] = fitted.Pixels[source++];
                buffer[plane + target + x] = fitted.Pixels[source++];
                buffer[(plane * 2) + target + x] = fitted.Pixels[source++];
            }
        }

        using var results = _session.Run([NamedOnnxValue.CreateFromTensor(_inputName, tensor)]);
        var outputs = results.ToDictionary(static value => value.Name, static value => value.AsTensor<float>().ToArray(), StringComparer.Ordinal);
        var candidates = new List<DetectedFace>();
        foreach (var stride in Strides)
        {
            Decode(
                outputs[$"cls_{stride}"], outputs[$"obj_{stride}"], outputs[$"bbox_{stride}"], outputs[$"kps_{stride}"],
                stride, paddedWidth / stride, paddedHeight / stride, _scoreThreshold, candidates);
        }

        var kept = NonMaxSuppression(candidates, _nmsThreshold);
        return scale < 1f ? [.. kept.Select(face => Rescale(face, 1f / scale))] : kept;
    }

    /// <summary>向上取到 32 的倍数（模型里最粗的一层每格 32 像素）。</summary>
    internal static int PadTo32(int size) => (((size - 1) / 32) + 1) * 32;

    /// <summary>
    /// 解码一个尺度的输出。每个格子给出：是不是人脸（cls × obj 开方）、外框（中心偏移 + 对数宽高）、五个关键点偏移，单位都是格子。
    /// </summary>
    internal static void Decode(
        ReadOnlySpan<float> cls, ReadOnlySpan<float> obj, ReadOnlySpan<float> bbox, ReadOnlySpan<float> kps,
        int stride, int columns, int rows, float scoreThreshold, List<DetectedFace> results)
    {
        for (var row = 0; row < rows; row++)
        {
            for (var column = 0; column < columns; column++)
            {
                var index = (row * columns) + column;
                var score = MathF.Sqrt(Math.Clamp(cls[index], 0f, 1f) * Math.Clamp(obj[index], 0f, 1f));
                if (score < scoreThreshold)
                {
                    continue;
                }

                var centerX = (column + bbox[index * 4]) * stride;
                var centerY = (row + bbox[(index * 4) + 1]) * stride;
                var width = MathF.Exp(bbox[(index * 4) + 2]) * stride;
                var height = MathF.Exp(bbox[(index * 4) + 3]) * stride;
                var landmarks = new float[10];
                for (var point = 0; point < 5; point++)
                {
                    landmarks[point * 2] = (kps[(index * 10) + (point * 2)] + column) * stride;
                    landmarks[(point * 2) + 1] = (kps[(index * 10) + (point * 2) + 1] + row) * stride;
                }

                results.Add(new DetectedFace(centerX - (width / 2), centerY - (height / 2), width, height, landmarks, score));
            }
        }
    }

    /// <summary>同一张脸会被相邻格子重复检出：按置信度从高到低保留，与已保留的框重叠超过阈值的丢掉。</summary>
    internal static List<DetectedFace> NonMaxSuppression(List<DetectedFace> candidates, float threshold)
    {
        var kept = new List<DetectedFace>();
        foreach (var candidate in candidates.OrderByDescending(static face => face.Score))
        {
            if (kept.TrueForAll(existing => IntersectionOverUnion(existing, candidate) <= threshold))
            {
                kept.Add(candidate);
            }
        }

        return kept;
    }

    private static float IntersectionOverUnion(DetectedFace a, DetectedFace b)
    {
        var width = Math.Min(a.X + a.Width, b.X + b.Width) - Math.Max(a.X, b.X);
        var height = Math.Min(a.Y + a.Height, b.Y + b.Height) - Math.Max(a.Y, b.Y);
        if (width <= 0 || height <= 0)
        {
            return 0f;
        }

        var intersection = width * height;
        return intersection / (a.Area + b.Area - intersection);
    }

    private static DetectedFace Rescale(DetectedFace face, float factor)
        => new(face.X * factor, face.Y * factor, face.Width * factor, face.Height * factor, [.. face.Landmarks.Select(value => value * factor)], face.Score);

    public void Dispose() => _session.Dispose();
}
