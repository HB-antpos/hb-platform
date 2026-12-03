using Microsoft.ML.OnnxRuntime;
using OrtSessionOptions = Microsoft.ML.OnnxRuntime.SessionOptions;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>
/// 人脸特征提取（AuraFace-v1，Apache 2.0 许可）：输入摆正后的 112×112 人脸，输出一组数字（特征），已归一化为单位长度。
/// 两张脸像不像，就看两组特征的点积（余弦相似度，越接近 1 越像）。
/// </summary>
internal sealed class AuraFaceEmbedder : IDisposable
{
    private readonly InferenceSession _session;
    private readonly string _inputName;

    public AuraFaceEmbedder(string modelPath, OrtSessionOptions options)
    {
        _session = new InferenceSession(modelPath, options);
        var input = _session.InputMetadata.Single();
        _inputName = input.Key;
        var dimensions = input.Value.Dimensions;
        if (dimensions.Length != 4 || dimensions[1] != 3 || dimensions[2] != FaceAligner.OutputSize || dimensions[3] != FaceAligner.OutputSize)
        {
            throw new InvalidOperationException("Unexpected embedding model input shape; expected [N, 3, 112, 112].");
        }

        Dimension = _session.OutputMetadata.Single().Value.Dimensions[^1];
    }

    /// <summary>特征长度（AuraFace 为 512）。</summary>
    public int Dimension { get; }

    public float[] Embed(BgrImage aligned)
    {
        if (aligned.Width != FaceAligner.OutputSize || aligned.Height != FaceAligner.OutputSize)
        {
            throw new ArgumentException("Aligned face must be 112x112.", nameof(aligned));
        }

        // 模型要的是 RGB 顺序、数值换算到 −1 到 1。
        const int plane = FaceAligner.OutputSize * FaceAligner.OutputSize;
        var tensor = new DenseTensor<float>([1, 3, FaceAligner.OutputSize, FaceAligner.OutputSize]);
        var buffer = tensor.Buffer.Span;
        for (var i = 0; i < plane; i++)
        {
            buffer[i] = (aligned.Pixels[(i * 3) + 2] - 127.5f) / 127.5f;
            buffer[plane + i] = (aligned.Pixels[(i * 3) + 1] - 127.5f) / 127.5f;
            buffer[(plane * 2) + i] = (aligned.Pixels[i * 3] - 127.5f) / 127.5f;
        }

        using var results = _session.Run([NamedOnnxValue.CreateFromTensor(_inputName, tensor)]);
        var embedding = results[0].AsTensor<float>().ToArray();
        LocalFaceEngine.NormalizeInPlace(embedding);
        return embedding;
    }

    public void Dispose() => _session.Dispose();
}
