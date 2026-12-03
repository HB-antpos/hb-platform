using Microsoft.ML.OnnxRuntime;
using OrtSessionOptions = Microsoft.ML.OnnxRuntime.SessionOptions;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>提特征的结果状态。</summary>
internal enum LocalFaceStatus
{
    /// <summary>得到了可用的人脸特征。</summary>
    Ok,

    /// <summary>图片解不开。</summary>
    DecodeFailed,

    /// <summary>图里没有检出人脸（或关键点不可用）。</summary>
    NoFace,
}

/// <summary>
/// 一张图的处理结果。<paramref name="Embedding"/> 只在 <see cref="LocalFaceStatus.Ok"/> 时有值。
/// <paramref name="UsedFallback"/> 表示原图没检出、补边放大后才检出。
/// </summary>
internal sealed record LocalFaceResult(LocalFaceStatus Status, float[]? Embedding, float DetectionScore, float EyeDistance, bool UsedFallback)
{
    public static readonly LocalFaceResult DecodeFailed = new(LocalFaceStatus.DecodeFailed, null, 0, 0, false);

    public static readonly LocalFaceResult NoFace = new(LocalFaceStatus.NoFace, null, 0, 0, false);
}

/// <summary>本地比对引擎的模型配置。</summary>
internal sealed record LocalFaceEngineOptions(string DetectorModelPath, string EmbeddingModelPath, int Threads = 2, float DetectionScoreThreshold = 0.5f);

/// <summary>
/// 本地人脸比对引擎的核心：一张图 → 检测 → 摆正 → 提特征。
/// 设计见 docs/plans/2026-12-03-face-match-aws-self-hosted.md；流程与阈值的依据见同目录的阶段 0 评测结果。
/// 本类只负责「算出特征」，不碰数据库、不存图、不记录图片或特征内容；特征库与判定在上层。
/// 线程安全：可以多线程同时调用 <see cref="Extract"/>。
/// </summary>
internal sealed class LocalFaceEngine : IFaceEmbeddingExtractor, IDisposable
{
    /// <summary>原图没检出时的补边比例（按较长边）与放大倍数。阶段 0 实测：不做这一步会多漏约 2% 的图。</summary>
    internal const float FallbackPadRatio = 0.3f;

    internal const int FallbackScale = 2;

    private readonly OrtSessionOptions _sessionOptions;
    private readonly YuNetDetector _detector;
    private readonly AuraFaceEmbedder _embedder;

    public LocalFaceEngine(LocalFaceEngineOptions options)
    {
        _sessionOptions = new OrtSessionOptions
        {
            IntraOpNumThreads = Math.Max(1, options.Threads),
            LogSeverityLevel = OrtLoggingLevel.ORT_LOGGING_LEVEL_ERROR,
        };
        try
        {
            _detector = new YuNetDetector(options.DetectorModelPath, _sessionOptions, options.DetectionScoreThreshold);
            _embedder = new AuraFaceEmbedder(options.EmbeddingModelPath, _sessionOptions);
        }
        catch
        {
            _detector?.Dispose();
            _sessionOptions.Dispose();
            throw;
        }
    }

    public int EmbeddingDimension => _embedder.Dimension;

    public LocalFaceResult Extract(ReadOnlySpan<byte> encodedImage) => Extract(encodedImage, forceFallback: false);

    /// <summary>
    /// <paramref name="forceFallback"/> 只给对照测试用：跳过原图检测、直接走「补边放大」那条路，
    /// 这样普通清晰照片也能验证这条路与评测脚本一致（真实数据里它只在约 2% 的小图上触发）。
    /// </summary>
    internal LocalFaceResult Extract(ReadOnlySpan<byte> encodedImage, bool forceFallback)
    {
        var image = BgrImage.TryDecode(encodedImage);
        if (image is null)
        {
            return LocalFaceResult.DecodeFailed;
        }

        var face = forceFallback ? null : Largest(_detector.Detect(image));
        var usedFallback = false;
        if (face is null)
        {
            // 关键逻辑：海康裁出的小图里人脸常常顶满画面，检测器看不到完整轮廓。
            // 四周补边并放大后再试一次，检出的坐标要换算回原图，摆正时仍从原图取像素。
            var pad = (int)(Math.Max(image.Width, image.Height) * FallbackPadRatio);
            var padded = image.PadReplicate(pad);
            var enlarged = padded.Resize(padded.Width * FallbackScale, padded.Height * FallbackScale);
            face = Largest(_detector.Detect(enlarged));
            if (face is null)
            {
                return LocalFaceResult.NoFace;
            }

            face = MapBack(face, pad);
            usedFallback = true;
        }

        var aligned = FaceAligner.Align(image, face.Landmarks);
        if (aligned is null)
        {
            return LocalFaceResult.NoFace;
        }

        return new LocalFaceResult(LocalFaceStatus.Ok, _embedder.Embed(aligned), face.Score, face.EyeDistance, usedFallback);
    }

    /// <summary>两组已归一化特征的相似度（−1 到 1，越大越像）。</summary>
    public static float Cosine(ReadOnlySpan<float> a, ReadOnlySpan<float> b)
    {
        if (a.Length != b.Length)
        {
            throw new ArgumentException("Embeddings must have the same length.");
        }

        var sum = 0f;
        for (var i = 0; i < a.Length; i++)
        {
            sum += a[i] * b[i];
        }

        return sum;
    }

    internal static void NormalizeInPlace(Span<float> vector)
    {
        var sum = 0d;
        foreach (var value in vector)
        {
            sum += (double)value * value;
        }

        var norm = (float)Math.Sqrt(sum);
        if (norm <= 0f)
        {
            return;
        }

        for (var i = 0; i < vector.Length; i++)
        {
            vector[i] /= norm;
        }
    }

    /// <summary>补边放大后检出的坐标 → 原图坐标：先除以放大倍数，再减去补边。</summary>
    internal static DetectedFace MapBack(DetectedFace face, int pad)
        => new(
            (face.X / FallbackScale) - pad,
            (face.Y / FallbackScale) - pad,
            face.Width / FallbackScale,
            face.Height / FallbackScale,
            [.. face.Landmarks.Select(value => (value / FallbackScale) - pad)],
            face.Score);

    private static DetectedFace? Largest(IReadOnlyList<DetectedFace> faces)
        => faces.Count == 0 ? null : faces.MaxBy(static face => face.Area);

    public void Dispose()
    {
        _detector.Dispose();
        _embedder.Dispose();
        _sessionOptions.Dispose();
    }
}
