using System.Security.Cryptography;

namespace BlazorApp.FaceIngest.LocalEngine;

/// <summary>
/// 本地引擎的装配点：按配置加载模型、打开特征库，给流水线提供一组可用的实现。
/// 业务口径：
/// - 只有配置了模型目录（<c>FaceMatch:Local:ModelDirectory</c>）才加载——模型要占几百兆内存，没用到的部署不该为它付出；
/// - 任何一步失败（模型文件缺失 / 损坏、特征库目录不可写）都只是「本地引擎不可用」，记一条 Error，<b>不</b>让服务启动失败：
///   接收落盘是底线，不能被比对拖垮；这时选了本地引擎的门店不做比对并计失败（见 <see cref="FaceMatchPipeline"/>），不会改用腾讯云；
/// - 日志只含结论与加载失败的原因，不含模型内容。
/// </summary>
internal sealed class LocalFaceEngineHost : IDisposable
{
    public const string DetectorModelFile = "yunet_dynamic.onnx";

    public const string EmbeddingModelFile = "auraface.onnx";

    private readonly LocalFaceEngine? _engine;

    public LocalFaceEngineHost(FaceMatchSettings settings, TimeProvider timeProvider, ILoggerFactory loggerFactory)
    {
        var logger = loggerFactory.CreateLogger<LocalFaceEngineHost>();
        if (!settings.MatcherEnabled || !settings.LocalConfigured)
        {
            Status = settings.LocalConfigured ? "matching-disabled" : "not-configured";
            return;
        }

        try
        {
            var detectorPath = Path.Combine(settings.LocalModelDirectory, DetectorModelFile);
            var embeddingPath = Path.Combine(settings.LocalModelDirectory, EmbeddingModelFile);
            if (!File.Exists(detectorPath) || !File.Exists(embeddingPath))
            {
                Status = "model-files-missing";
                logger.LogError(
                    "Local face engine is UNAVAILABLE: model files not found in FaceMatch:Local:ModelDirectory (expected {Detector} and {Embedding})",
                    DetectorModelFile,
                    EmbeddingModelFile);
                return;
            }

            _engine = new LocalFaceEngine(new LocalFaceEngineOptions(detectorPath, embeddingPath, settings.LocalThreads));
            Library = new LocalFaceLibrary(
                settings.LocalLibraryDirectory,
                _engine.EmbeddingDimension,
                Fingerprint(embeddingPath),
                timeProvider,
                loggerFactory.CreateLogger<LocalFaceLibrary>());
            Library.Load();
            var service = new LocalFaceMatchService(_engine, Library);
            EngineSet = new LocalFaceEngineSet(service, service);
            Extractor = _engine;
            Status = "ready";
        }
        catch (Exception ex)
        {
            _engine?.Dispose();
            _engine = null;
            Library = null;
            EngineSet = null;
            Extractor = null;
            Status = "load-failed";
            // 加载阶段还没有任何图片或特征参与，异常消息只会是模型 / 目录方面的原因，可以完整记下来方便排查。
            logger.LogError("Local face engine is UNAVAILABLE: failed to load ({ExceptionType}: {Reason})", ex.GetType().Name, ex.Message);
        }
    }

    /// <summary>测试用：直接给定一组实现（或 null 表示不可用），不读配置、不加载模型。</summary>
    internal LocalFaceEngineHost(LocalFaceEngineSet? engineSet, LocalFaceLibrary? library = null, IFaceEmbeddingExtractor? extractor = null)
    {
        EngineSet = engineSet;
        Library = library;
        Extractor = extractor;
        Status = engineSet is null ? "not-configured" : "ready";
    }

    /// <summary>可用时的一组实现；不可用为 null。</summary>
    public LocalFaceEngineSet? EngineSet { get; }

    /// <summary>特征库；不可用为 null。</summary>
    public LocalFaceLibrary? Library { get; }

    /// <summary>提特征的能力（内部管理接口给名单 / 员工照片算特征用）；不可用为 null。</summary>
    public IFaceEmbeddingExtractor? Extractor { get; }

    /// <summary>状态标记（只用于日志）：ready / not-configured / matching-disabled / model-files-missing / load-failed。</summary>
    public string Status { get; }

    /// <summary>
    /// 模型指纹 = 特征模型文件内容的 SHA-256 前 16 字节，记在每个特征库文件头里。
    /// 关键逻辑：换了模型文件，旧特征就不能再和新模型算出来的比（哪怕维度一样），靠指纹让旧库自动作废。
    /// </summary>
    internal static byte[] Fingerprint(string modelPath)
    {
        using var stream = File.OpenRead(modelPath);
        return SHA256.HashData(stream)[..LocalFaceLibrary.FingerprintLength];
    }

    public void Dispose() => _engine?.Dispose();
}

/// <summary>
/// 后台每分钟清一次到期的当日访客库。访客特征按设计不跨天，到点必须删；
/// 即使这个定时没跑，库到期后也查不到（特征库在每次访问时都会检查到期时间），这里只是把内存和磁盘及时腾出来。
/// </summary>
internal sealed class LocalFaceLibraryCleanupService : BackgroundService
{
    internal static readonly TimeSpan Interval = TimeSpan.FromMinutes(1);

    private readonly LocalFaceEngineHost _host;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<LocalFaceLibraryCleanupService> _logger;

    public LocalFaceLibraryCleanupService(LocalFaceEngineHost host, TimeProvider timeProvider, ILogger<LocalFaceLibraryCleanupService> logger)
    {
        _host = host;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (_host.Library is not { } library)
        {
            return;
        }

        await Task.Yield();
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var deleted = library.DeleteExpiredGroups();
                if (deleted > 0)
                {
                    _logger.LogInformation("Local face library expired groups deleted count={Count}", deleted);
                }
            }
            catch (Exception ex)
            {
                // 整轮异常只记 Error，不让服务崩溃（BackgroundService 未处理异常默认会停掉整个宿主）。
                _logger.LogError("Local face library cleanup round failed ({ExceptionType}); will retry next interval.", ex.GetType().Name);
            }

            try
            {
                await Task.Delay(Interval, _timeProvider, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }
}
