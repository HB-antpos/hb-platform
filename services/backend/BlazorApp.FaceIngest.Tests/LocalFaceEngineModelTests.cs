using BlazorApp.FaceIngest.LocalEngine;
using SkiaSharp;
using Xunit;
using Xunit.Abstractions;

namespace BlazorApp.FaceIngest.Tests;

/// <summary>
/// 需要模型文件的测试：真实加载 YuNet 与 AuraFace，并核对算出的特征与评测脚本一致。
///
/// 关键说明：本文件默认<b>不参与编译</b>。模型有两百多兆、不进仓库，CI 上没有；而 CI 不允许出现「跳过」的测试
/// （scripts/ci/assert-trx-tests.mjs 要求总数 = 执行数 = 通过数，防止假通过）。所以不用「没有模型就跳过」的写法，
/// 而是需要时显式开启：
///   1. 按 scripts/ops/face-eval/README.md 准备模型目录与对照样例；
///   2. 设置环境变量 HB_FACE_MODEL_DIR、HB_FACE_PARITY_DIR；
///   3. dotnet test BlazorApp.FaceIngest.Tests -p:HbFaceModelTests=true --filter LocalFaceEngineModelTests
/// 开启后缺环境变量会直接失败并说明原因，不会悄悄通过。
/// </summary>
public sealed class LocalFaceEngineModelTests(ITestOutputHelper output)
{
    private const string ModelDirectoryVariable = "HB_FACE_MODEL_DIR";

    private const string ParityDirectoryVariable = "HB_FACE_PARITY_DIR";

    private const string DetectorModelFile = "yunet_dynamic.onnx";

    private const string EmbeddingModelFile = "auraface.onnx";

    [Fact]
    public void 引擎_没有人脸的图返回未检出_坏图返回解码失败()
    {
        using var engine = CreateEngine();
        using var bitmap = new SKBitmap(new SKImageInfo(120, 140, SKColorType.Bgra8888, SKAlphaType.Opaque));
        bitmap.Erase(new SKColor(90, 120, 150));
        using var blank = bitmap.Encode(SKEncodedImageFormat.Jpeg, 90);

        Assert.Equal(LocalFaceStatus.NoFace, engine.Extract(blank.AsSpan()).Status);
        Assert.Equal(LocalFaceStatus.DecodeFailed, engine.Extract([1, 2, 3]).Status);
        Assert.Equal(512, engine.EmbeddingDimension);
    }

    /// <summary>
    /// 对照测试：同一张图，这里算出的特征要和评测脚本（Python + OpenCV）算出的几乎一样。
    /// 目录 HB_FACE_PARITY_DIR 里每个样例是一对文件：xxx.jpg 与 xxx.txt（Python 算出的特征，每行一个数）。
    /// 阈值 0.98：阶段 0 标定的名单阈值是 0.45、不同人的最高分 0.37，这里的实现差异必须远小于那段间隔。
    /// </summary>
    [Fact]
    public void 引擎_与评测脚本的特征一致()
    {
        using var engine = CreateEngine();
        var directory = RequiredDirectory(ParityDirectoryVariable);
        var samples = Directory.GetFiles(directory, "*.jpg");
        Assert.NotEmpty(samples);
        foreach (var sample in samples)
        {
            var expected = ReadEmbedding(Path.ChangeExtension(sample, ".txt"));

            var result = engine.Extract(File.ReadAllBytes(sample));

            Assert.True(result.Status == LocalFaceStatus.Ok, $"{Path.GetFileName(sample)}: {result.Status}");
            var similarity = LocalFaceEngine.Cosine(result.Embedding, expected);
            output.WriteLine($"{Path.GetFileName(sample)}: 相似度 {similarity:F4}，补边放大后检出 = {result.UsedFallback}，两眼间距 {result.EyeDistance:F1}");
            Assert.True(similarity >= 0.98f, $"{Path.GetFileName(sample)}: 与评测脚本的相似度只有 {similarity:F4}");

            // 「补边放大后重试」这条路：两边都强制走它再比一次。这里的放大由不同的图像库完成，允许的差异略大。
            var fallbackReference = Path.ChangeExtension(sample, ".fallback.txt");
            if (File.Exists(fallbackReference))
            {
                var forced = engine.Extract(File.ReadAllBytes(sample), forceFallback: true);
                Assert.True(forced.Status == LocalFaceStatus.Ok && forced.UsedFallback, $"{Path.GetFileName(sample)}: 强制补边放大后 {forced.Status}");
                var fallbackSimilarity = LocalFaceEngine.Cosine(forced.Embedding, ReadEmbedding(fallbackReference));
                output.WriteLine($"{Path.GetFileName(sample)}: 强制补边放大，相似度 {fallbackSimilarity:F4}");
                Assert.True(fallbackSimilarity >= 0.97f, $"{Path.GetFileName(sample)}: 补边放大那条路与评测脚本的相似度只有 {fallbackSimilarity:F4}");
            }
        }
    }

    /// <summary>
    /// 整条本地链路用真实模型走一遍：按配置装配 → 建当日访客库 → 建人 → 同一张图再搜能认出 → 重启后还认得。
    /// </summary>
    [Fact]
    public async Task 装配_真实模型下建人后能搜到_重启后还在()
    {
        var sample = Directory.GetFiles(RequiredDirectory(ParityDirectoryVariable), "*.jpg").First();
        var image = File.ReadAllBytes(sample);
        var libraryDirectory = Path.Combine(Path.GetTempPath(), "hb-face-model-tests-" + Guid.NewGuid().ToString("N"));
        var settings = FaceMatchSettings.Create(new Microsoft.Extensions.Configuration.ConfigurationBuilder()
            .Add(new Microsoft.Extensions.Configuration.Memory.MemoryConfigurationSource
            {
                InitialData = new Dictionary<string, string?>
                {
                    ["FaceMatch:Tencent:Region"] = "ap-guangzhou",
                    ["FaceMatch:Tencent:SecretId"] = Infrastructure.MatchSamples.FakeSecretId,
                    ["FaceMatch:Tencent:SecretKey"] = Infrastructure.MatchSamples.FakeSecretKey,
                    ["FaceMatch:Local:ModelDirectory"] = RequiredDirectory(ModelDirectoryVariable),
                    ["FaceMatch:Local:LibraryDirectory"] = libraryDirectory,
                },
            })
            .Build());
        const string group = "v1013_20261204";
        var deadline = DateTime.UtcNow.AddHours(12);
        try
        {
            using (var host = new LocalFaceEngineHost(settings, TimeProvider.System, Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance))
            {
                Assert.Equal("ready", host.Status);
                // 本机对照用的就是评测过的那两份模型（scripts/ops/face-models/prepare_face_models.py 准备出来的）。
                Assert.True(host.ModelsMatchEvaluation, "模型目录里不是评测过的版本：按 scripts/ops/face-models/README 重新准备");
                var engine = host.EngineSet!;
                await engine.Registry.CreateGroupAsync(group, deadline, CancellationToken.None);
                await engine.Registry.CreatePersonAsync(group, "vp-sample", image, CancellationToken.None);
            }

            using var restarted = new LocalFaceEngineHost(settings, TimeProvider.System, Microsoft.Extensions.Logging.Abstractions.NullLoggerFactory.Instance);
            var result = await restarted.EngineSet!.Matcher.SearchAsync(new FaceSearchRequest([group], image, 48), CancellationToken.None);

            var hit = result.BestIn(group);
            output.WriteLine($"重启后同一张图的分数：{hit?.Score}");
            Assert.Equal("vp-sample", hit?.PersonId);
            Assert.True(hit!.Score > 99, $"同一张图的分数应接近 100，实际 {hit.Score}");
        }
        finally
        {
            if (Directory.Exists(libraryDirectory))
            {
                Directory.Delete(libraryDirectory, recursive: true);
            }
        }
    }

    private static float[] ReadEmbedding(string path)
        => [.. File.ReadAllLines(path)
            .Where(static line => line.Length > 0)
            .Select(static line => float.Parse(line, System.Globalization.CultureInfo.InvariantCulture))];

    private static LocalFaceEngine CreateEngine()
    {
        var directory = RequiredDirectory(ModelDirectoryVariable);
        return new LocalFaceEngine(new LocalFaceEngineOptions(Path.Combine(directory, DetectorModelFile), Path.Combine(directory, EmbeddingModelFile)));
    }

    private static string RequiredDirectory(string variable)
    {
        var value = Environment.GetEnvironmentVariable(variable);
        Assert.True(
            !string.IsNullOrWhiteSpace(value) && Directory.Exists(value),
            $"环境变量 {variable} 没有指向一个存在的目录；准备办法见 scripts/ops/face-eval/README.md。");
        return value!;
    }
}
