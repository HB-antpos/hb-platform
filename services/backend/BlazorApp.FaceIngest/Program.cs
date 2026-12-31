using BlazorApp.FaceIngest;
using BlazorApp.FaceIngest.LocalEngine;
using Microsoft.Extensions.DependencyInjection.Extensions;

// 人脸抓拍接收服务：校验摄像机 token → 请求体逐字节原样落盘 + 元数据 → 立刻 200（P0，接收端点不做任何网络调用）。
// P1 后台处理器再异步解析 multipart、存图（本地或私有 COS）、写库（直连主库受限账号）；不做人脸比对。
// 部署与运维见 docs/runbooks/face-ingest.md。
var builder = WebApplication.CreateBuilder(args);

// 中文注释：cameras.json 的目录必须在 AddJsonFile 之前，从已有配置（环境变量 FaceIngest__ConfigDirectory /
// appsettings / 命令行）读出来。目录不存在时不注册：FileConfigurationSource 会一路向上找到存在的祖先目录
// （最坏是 /）并递归监听，开销不可控；生产由 compose 挂载 /app/config，必然存在。
var configDirectory = builder.Configuration[FaceIngestOptions.ConfigDirectoryKey];
if (string.IsNullOrWhiteSpace(configDirectory))
{
    configDirectory = FaceIngestOptions.DefaultConfigDirectory;
}

configDirectory = Path.GetFullPath(configDirectory);
var camerasFileLoadErrors = new CamerasFileLoadErrorRelay();
if (Directory.Exists(configDirectory))
{
    // 中文注释：reloadOnChange 让现场加 / 停摄像机不必重启容器；绑定挂载下由 DOTNET_USE_POLLING_FILE_WATCHER=true 改为轮询。
    // OnLoadException：运行中改成坏 JSON 时框架默认只在监听线程里静默吞掉异常，这里转成 Error 日志（见 CamerasFileLoadErrorRelay）。
    builder.Configuration.AddJsonFile(source =>
    {
        source.Path = Path.Combine(configDirectory, FaceIngestOptions.CamerasFileName);
        source.Optional = true;
        source.ReloadOnChange = true;
        source.ResolveFileProvider();
        source.OnLoadException = camerasFileLoadErrors.OnLoadException;
    });
}

builder.Logging.AddSimpleConsole(options =>
{
    options.SingleLine = true;
    options.UseUtcTimestamp = true;
    options.TimestampFormat = "yyyy-MM-dd'T'HH:mm:ss.fff'Z' ";
    // 关键逻辑：ASP.NET Core 的请求 scope 带完整 RequestPath（含路径 token）。这里在配置绑定之后强制关闭，
    // 即使有人为排障加了 Logging__Console__FormatterOptions__IncludeScopes=true 也不会把 token 打进容器日志。
    options.IncludeScopes = false;
});
// 关键逻辑：请求 scope 只在 Hosting.Diagnostics 类别启用 Critical 时才创建；从源头关掉这个类别，
// 任何日志提供程序（含以后接入的）都拿不到带 token 的 RequestPath。该类别只记请求起止，本服务用不上。
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.None);

builder.WebHost.ConfigureKestrel((context, kestrel) =>
{
    kestrel.AddServerHeader = false;
    // 中文注释：全局请求体上限与 FaceIngest:MaxRequestBodyBytes 同值（默认 16MB，与 Nginx client_max_body_size 对齐），
    // 超限由 Kestrel 在读取时抛 413；端点里按当前快照再兜底一次。
    var maxRequestBodyBytes = context.Configuration.GetValue(
        FaceIngestOptions.SectionName + ":" + nameof(FaceIngestOptions.MaxRequestBodyBytes),
        FaceIngestOptions.DefaultMaxRequestBodyBytes);
    if (maxRequestBodyBytes > 0)
    {
        kestrel.Limits.MaxRequestBodySize = maxRequestBodyBytes;
    }
});

builder.Services.AddOptions<FaceIngestOptions>()
    .Bind(builder.Configuration.GetSection(FaceIngestOptions.SectionName));
builder.Services.TryAddSingleton(TimeProvider.System);
builder.Services.TryAddSingleton<IDiskSpaceProbe, DriveInfoDiskSpaceProbe>();
builder.Services.AddSingleton(camerasFileLoadErrors);
builder.Services.AddSingleton<FaceIngestSettingsMonitor>();
builder.Services.AddSingleton<RawCaptureStore>();
builder.Services.AddSingleton<FaceIngestRequestHandler>();
builder.Services.AddSingleton<CaptureStorageCleaner>();
builder.Services.AddHostedService<CaptureStorageCleanupService>();

// 中文注释：以下按「已校验快照」在首次解析时决定实现（测试的内存配置在 Build 之后才可见，不能在这里读 builder.Configuration）。
// 摄像机来源：配置了数据库连接串 → FaceCamera 表；否则 → cameras.json（P0 行为不变）。不合并。
builder.Services.AddSingleton<JsonFileCameraSource>();
builder.Services.AddSingleton<IFaceCameraRepository>(services => new SqlFaceCameraRepository(
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.DatabaseConnectionString
    ?? throw new InvalidOperationException("FaceIngest:Database:ConnectionString is not configured.")));
builder.Services.AddSingleton<DatabaseCameraSource>();
builder.Services.AddSingleton<ICameraRegistrySource>(services =>
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.DatabaseConfigured
        ? services.GetRequiredService<DatabaseCameraSource>()
        : services.GetRequiredService<JsonFileCameraSource>());
builder.Services.AddHostedService<CameraRegistryRefreshService>();

// 后台处理器：图片存储按 Cos:Enabled 选择；写库只在配置了数据库时启用（由 CaptureProcessor 判断）。
builder.Services.AddHttpClient(CosImageStore.HttpClientName, client => client.Timeout = TimeSpan.FromSeconds(30));
builder.Services.AddSingleton<LocalImageStore>();
builder.Services.AddSingleton<CosImageStore>();
builder.Services.AddSingleton<IImageStore>(services =>
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.Cos.Enabled
        ? services.GetRequiredService<CosImageStore>()
        : services.GetRequiredService<LocalImageStore>());
builder.Services.AddSingleton<ICaptureEventWriter>(services => new SqlCaptureEventWriter(
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.DatabaseConnectionString
    ?? throw new InvalidOperationException("FaceIngest:Database:ConnectionString is not configured.")));

// 人脸比对（设计 docs/design/face-matching-service-20261012.md 第 13、15 节）：默认全部关闭。
// 腾讯云凭据只认 FaceMatch:Tencent:SecretId/SecretKey（compose 由 FACE_MATCH_TENCENT_SECRET_ID/KEY 映射），不读 COS 密钥；
// 地域取 FaceMatch:Tencent:Region（白名单）；缺凭据 / 地域非法时 MatcherEnabled=false，注册占位实现，绝不发任何网络请求。
builder.Services.AddSingleton(services => FaceMatchSettings.Create(services.GetRequiredService<IConfiguration>()));
builder.Services.AddHttpClient(TencentFaceClient.HttpClientName, client => client.Timeout = TencentFaceClient.RequestTimeout);
builder.Services.AddSingleton<IFaceMatcher>(services =>
{
    var matchSettings = services.GetRequiredService<FaceMatchSettings>();
    // TencentAvailable 通常等于 MatcherEnabled；只有影子模式允许不配腾讯云，那时注册占位实现，不可能发出腾讯云请求。
    return matchSettings.TencentAvailable
        ? new TencentFaceClient(services.GetRequiredService<IHttpClientFactory>(), matchSettings, services.GetRequiredService<TimeProvider>())
        : new DisabledFaceMatchService();
});
builder.Services.AddSingleton<IVisitorRegistry>(services => (IVisitorRegistry)services.GetRequiredService<IFaceMatcher>());
builder.Services.AddSingleton<IUnwelcomeHitImageStore>(services =>
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.Cos.Enabled
        ? services.GetRequiredService<CosImageStore>()
        : new NoUnwelcomeHitImageStore());
builder.Services.AddSingleton<IFaceStoreProfileRepository>(services => new SqlFaceStoreProfileRepository(
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.DatabaseConnectionString
    ?? throw new InvalidOperationException("FaceIngest:Database:ConnectionString is not configured.")));
builder.Services.AddSingleton<IFaceMatchStore>(services => new SqlFaceMatchStore(
    services.GetRequiredService<FaceIngestSettingsMonitor>().Current.DatabaseConnectionString
    ?? throw new InvalidOperationException("FaceIngest:Database:ConnectionString is not configured.")));
builder.Services.AddSingleton<FaceStoreProfileSource>();
builder.Services.AddSingleton<StoreModePolicy>();
// 本地引擎（docs/plans/2026-12-03-face-match-aws-self-hosted.md）：只有配了 FaceMatch:Local:ModelDirectory 才加载模型；
// 没配或加载失败时不可用，选了本地引擎的门店不做比对并计失败，绝不改用腾讯云。
builder.Services.AddSingleton<LocalFaceEngineHost>();
builder.Services.AddSingleton<ShadowResultLog>();
builder.Services.AddHostedService<LocalFaceLibraryCleanupService>();
builder.Services.AddSingleton<FaceMatchPipeline>();
builder.Services.AddHostedService<FaceStoreProfileRefreshService>();

builder.Services.AddSingleton<CaptureProcessor>();
builder.Services.AddHostedService<CaptureProcessingService>();

var app = builder.Build();

// 中文注释：启动即校验配置（等效 ValidateOnStart：非法直接抛 OptionsValidationException，容器启动失败）
// 并扫描已有报文得到存储统计，确保第一个请求进来前护栏数据已就绪。
var startupSettings = app.Services.GetRequiredService<FaceIngestSettingsMonitor>().Current;
app.Services.GetRequiredService<RawCaptureStore>();
// 中文注释：同样在启动时就把摄像机来源与图片存储建出来，COS 配置缺项等问题在启动阶段暴露（缺项已由配置校验拦下）。
var cameraSource = app.Services.GetRequiredService<ICameraRegistrySource>();
var imageStore = app.Services.GetRequiredService<IImageStore>();
app.Logger.LogInformation(
    "Face ingest started cameraSource={CameraSource} imageStorage={ImageStorage} database={DatabaseConfigured} processingEnabled={ProcessingEnabled} uploadRawBody={UploadRawBody}",
    cameraSource.SourceName,
    imageStore.StorageName,
    startupSettings.DatabaseConfigured,
    startupSettings.ProcessingEnabled,
    startupSettings.Cos.Enabled && startupSettings.Cos.UploadRawBody);

// 中文注释：启动时就把比对配置解析出来并记一行状态（只含开关、地域名与不可用原因，绝不含密钥）。
var matchStartup = app.Services.GetRequiredService<FaceMatchSettings>();
if (matchStartup.MatcherEnabled)
{
    // 影子机可以不配腾讯云：这时 tencentAvailable=false，region 只是配置里的默认值、不会有任何腾讯云请求。
    app.Logger.LogInformation(
        "Face match configured matcherEnabled=true tencentAvailable={TencentAvailable} region={Region}",
        matchStartup.TencentAvailable,
        matchStartup.Region);
}
else if (matchStartup.CredentialsConfigured)
{
    // 配了凭据却不可用：多半是地域或格式写错，必须醒目（Error），否则会以为在比对其实全部按 Off 丢弃。
    app.Logger.LogError("Face match is DISABLED despite credentials being configured: {Reason}", matchStartup.DisabledReason);
}
else
{
    app.Logger.LogInformation("Face match not configured matcherEnabled=false (no FaceMatch:Tencent credentials); store modes are not enforced");
}

// 中文注释：本地引擎在启动时就加载（模型两百多兆，加载要几秒），不拖到第一条抓拍；状态记一行。
// 配置里有门店（或全局）选了本地引擎、而本地引擎不可用时必须醒目：这些门店此刻完全不比对。
var localEngineHost = app.Services.GetRequiredService<LocalFaceEngineHost>();
if (localEngineHost.EngineSet is not null)
{
    app.Logger.LogInformation("Local face engine ready threads={Threads}", matchStartup.LocalThreads);
}
else if (matchStartup.UsesLocalEngine)
{
    app.Logger.LogError(
        "Local face engine is selected by configuration but is NOT available status={Status}; stores on the local engine are not matched (they never fall back to Tencent Cloud)",
        localEngineHost.Status);
}

if (matchStartup.ShadowEnabled)
{
    // 影子模式必须在启动日志里一眼看得见：这台机器不写生产库、不存图。
    app.Logger.LogWarning(
        "Face ingest is running in SHADOW MODE: captures are matched with the local engine only; nothing is written to the production database or image storage matcherEnabled={MatcherEnabled}",
        matchStartup.MatcherEnabled);
}

app.MapFaceIngestEndpoints();
// 内部管理接口（主后台维护本机名单库 / 员工库用）：没配 FaceMatch:Local:AdminKey 时一律 404。
app.MapFaceLibraryAdminEndpoints();

app.Run();

/// <summary>供 WebApplicationFactory 集成测试引用的入口类型。</summary>
public partial class Program;
