using System.IO;
using System.Net;
using System.Net.Http;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.Services.Facades;
using Hbpos.Client.Wpf.Services.NetworkDiagnostics;
using Hbpos.Client.Wpf.Services.Zeller;
using Hbpos.Client.Wpf.Services.Zeller.Sdk;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.RemoteMaintenance.Setup;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Hbpos.Client.Wpf;

internal sealed class ApiBaseAddressConfigurationException : Exception
{
    public ApiBaseAddressConfigurationException(Exception innerException)
        : base("HBPOS_API_BASE_URL must be an absolute, permitted HTTP or HTTPS server address.", innerException)
    {
    }
}

public static class ServiceRegistration
{
    private const string ApiBaseUrlEnvironmentVariable = "HBPOS_API_BASE_URL";
    // 建连超时：线路"黑洞"（个别运营商到新加坡丢 SYN）时 TCP 连接会一直挂到系统默认的约 21 秒，
    // 长于多数接口 10~15 秒的请求超时，入口故障转移根本来不及触发。取 4 秒：澳洲境内正常建连只要几十到几百毫秒，
    // 同时必须明显短于最短的 10 秒请求超时，给备用入口的重试留出时间。
    internal static readonly TimeSpan ApiConnectTimeout = TimeSpan.FromSeconds(4);
    internal const string PreviewApiBaseAddress = "http://127.0.0.1:0/";
    private const string ApplicationLogUploadClientName = "HbposApplicationLogUpload";
    internal const string SquareDirectGatewayHttpClientName = "HbposSquareDirect";
    private const string OperationAuditUploadClientName = "HbposOperationAuditUpload";
#if DEBUG
    private const bool IsDebugBuild = true;
#else
    private const bool IsDebugBuild = false;
#endif

    public static IServiceCollection AddHbposClientServices(
        this IServiceCollection services,
        AppStartupOptions startupOptions,
        StartupProgressTracker? startupProgress = null,
        IStartupScreen? startupScreen = null)
    {
        services.AddSingleton(startupOptions);
        // 启动页要最先出现，追踪器和启动页在服务容器建立前就已创建；这里登记同一个实例，
        // 供主窗口上报启动阶段、启动更新提示弹框前让启动页让位。Preview 不显示启动页，两者都为空。
        if (startupProgress is not null)
        {
            services.AddSingleton(startupProgress);
        }

        if (startupScreen is not null)
        {
            services.AddSingleton(startupScreen);
        }

        services.AddSingleton<ILocalizationService, LocalizationService>();
        var initialApiAddress = GetInitialApiBaseAddress(startupOptions);
        services.AddSingleton(new ApiRuntimeEndpointState(initialApiAddress.AbsoluteUri));
        // 进程内共享的主备入口选择器：所有 API 客户端的处理器必须共用同一份状态，才能一起切到备用入口。
        // 冷启动先套用本机记住的后台首选入口（见 ApiEntryPreferenceService），再被 receipt-profile/sync 下发的值覆盖。
        services.AddSingleton(sp => ApiEntryPreferenceService.CreateSelector(sp.GetRequiredService<IApiEntryPreferenceStore>()));
        // 所有 HttpClient 的默认主处理器：只增加建连超时，其余保持与 HttpClientFactory 默认一致（不用 Cookie）。
        // 建连超时必须由我们自己实现（见 ApiHttpHandlerFactory），否则超时异常和请求超时无法区分。
        // 自行配置了主处理器的客户端（目录同步、远程维护）以各自配置为准。
        services.ConfigureHttpClientDefaults(builder => builder.ConfigurePrimaryHttpMessageHandler(
            () => ApiHttpHandlerFactory.Create(ApiConnectTimeout)));
        services.AddTransient<ApiRuntimeEndpointHandler>();
        services.AddHttpClient<ApiServerSettingsService>(client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddSingleton<ApiServerSettingsViewModel>();
        // 网络检测与一键修复：检测只读；修复经确认、备份、可还原（见 NetworkFixService）。
        services.AddSingleton<INetworkProbe, SystemNetworkProbe>();
        // 服务器探测失败后用它区分「服务器断开」和「没有网络」（ConnectivityApiClient 的可选依赖）。
        services.AddSingleton<IDeviceNetworkStatus>(sp => new DeviceNetworkStatus(sp.GetRequiredService<INetworkProbe>()));
        services.AddSingleton<INetworkDiagnosticsService, NetworkDiagnosticsService>();
        services.AddSingleton<IDnsConfigurator, PowerShellDnsConfigurator>();
        services.AddSingleton<IProxyAutoDetectStore, RegistryProxyAutoDetectStore>();
        services.AddSingleton<ITrustedRootInstaller, PowerShellTrustedRootInstaller>();
        services.AddSingleton<INetworkFixStore, JsonNetworkFixStore>();
        services.AddSingleton<INetworkFixService, NetworkFixService>();
        var localDataDirectory = startupOptions.PreviewMode
            ? Path.Combine(Path.GetTempPath(), $"hbpos-client-preview-{Environment.ProcessId}")
            : Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Hbpos.Client");
        services.AddSingleton<IApiEntryPreferenceStore>(
            new FileApiEntryPreferenceStore(Path.Combine(localDataDirectory, "api-entry-mode.json")));
        services.AddSingleton<IApiEntryPreferenceService, ApiEntryPreferenceService>();
        // 正式与调试 API 共用同一业务数据库，本地数据也固定落在同一个文件中。
        services.AddSingleton(new LocalSqliteStore(Path.Combine(localDataDirectory, "hbpos_client.db")));
        services.AddSingleton<ILocalSqliteCheckpointService>(sp => sp.GetRequiredService<LocalSqliteStore>());
        services.AddSingleton<LocalSchemaService>();
        services.AddSingleton<ILocalSchemaService>(sp => sp.GetRequiredService<LocalSchemaService>());
        services.AddSingleton<IAppUpdateDeviceCacheInitializer, AppUpdateDeviceCacheInitializer>();
        services.AddSingleton<IDeviceAuthorizationProtector, WindowsDpapiDeviceAuthorizationProtector>();
        services.AddSingleton<IDeviceActivationRecoveryStore>(sp =>
            new LocalDeviceActivationRecoveryStore(
                sp.GetRequiredService<IDeviceAuthorizationProtector>(),
                sp.GetRequiredService<ApiRuntimeEndpointState>(),
                sp.GetRequiredService<IDeviceFingerprintService>(),
                Path.Combine(localDataDirectory, "device-activation-recovery.pending")));
        services.AddSingleton<DeviceAuthorizationState>();
        services.AddTransient<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<ILocalAppSettingsRepository, LocalAppSettingsRepository>();
        services.AddSingleton<IPaymentMethodSettingsService, PaymentMethodSettingsService>();
        services.AddSingleton<IRemoteMaintenanceSecretProtector, DpapiRemoteMaintenanceSecretProtector>();
        services.AddSingleton(sp => new RemoteMaintenanceJournal(
            Path.Combine(localDataDirectory, "remote-maintenance.journal"),
            sp.GetRequiredService<IRemoteMaintenanceSecretProtector>()));
        services.AddSingleton<IRemoteMaintenanceCommandRunner, WindowsRemoteMaintenanceCommandRunner>();
        services.AddSingleton<IRemoteMaintenanceServiceControl, WindowsRemoteMaintenanceServiceControl>();
        services.AddSingleton<IRemoteMaintenanceUacHelperLauncher, WindowsRemoteMaintenanceUacHelperLauncher>();
        // 免 UAC 代理：安装包注册了 SYSTEM 计划任务时，启动对账改由它执行，不再弹 UAC。
        services.AddSingleton<IRemoteMaintenanceAgentTaskScheduler, WindowsRemoteMaintenanceAgentTaskScheduler>();
        services.AddSingleton<IRemoteMaintenanceAgentClient>(sp => new RemoteMaintenanceAgentClient(
            sp.GetRequiredService<IRemoteMaintenanceAgentTaskScheduler>()));
        services.AddSingleton<RustDeskUpdatePromptSuppressor>(sp => new RustDeskUpdatePromptSuppressor(
            sp.GetRequiredService<RemoteMaintenanceJournal>()));
        services.AddSingleton<IRemoteMaintenanceInstaller, WindowsRemoteMaintenanceInstaller>();
        services.AddSingleton<IRemoteMaintenanceArtifactDownloader, RemoteMaintenanceArtifactDownloader>();
        // 同一个实例同时提供安装服务与启动对账，二者共用操作闸门，避免对账与手动安装并发改 journal。
        services.AddSingleton<RemoteMaintenanceService>();
        services.AddSingleton<IRemoteMaintenanceService>(sp => sp.GetRequiredService<RemoteMaintenanceService>());
        services.AddSingleton<IRemoteMaintenanceReconciler>(sp => sp.GetRequiredService<RemoteMaintenanceService>());
        services.AddSingleton<IRemoteMaintenanceUpgrader>(sp => sp.GetRequiredService<RemoteMaintenanceService>());
        services.AddSingleton<IAppShutdownCoordinator, AppShutdownCoordinator>();
        services.AddSingleton<ICashierSessionContext, CashierSessionContext>();
        services.AddSingleton<IEmergencyLoginPublicKeyCache, EmergencyLoginPublicKeyCache>();
        services.AddHttpClient<IEmergencyLoginPublicKeyApiClient, EmergencyLoginPublicKeyApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<IEmergencyLoginPublicKeySyncService, EmergencyLoginPublicKeySyncService>();
        services.AddSingleton<EmergencyLoginPublicKeySyncHostedService>();
        services.AddSingleton<IHostedService>(sp =>
            sp.GetRequiredService<EmergencyLoginPublicKeySyncHostedService>());
        services.AddSingleton<IEmergencyLoginTokenService, EmergencyLoginTokenService>();
        services.AddSingleton(_ => new ClientLogOutboxStore(GetLogDatabasePath(startupOptions)));
        services.AddSingleton(_ => ClientLogIdentity.CreateCurrent());
        services.AddSingleton(sp =>
        {
            var configuration = sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build();
            var options = ApplicationLogOptions.FromConfiguration(configuration, initialApiAddress);
            if (!startupOptions.PreviewMode)
            {
                return options;
            }

            // Preview 不得把测试日志上传到真实中心；清空端点并关闭上传，保留本地日志用于审计。
            return options with
            {
                Enabled = false,
                IngestUri = null
            };
        });
        services.AddSingleton(sp => OperationAuditUploadOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton(sp => new ClientLogOutboxWriter(
            sp.GetRequiredService<ClientLogOutboxStore>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            sp.GetRequiredService<ICashierSessionContext>(),
            sp.GetRequiredService<ClientLogIdentity>(),
            sp.GetRequiredService<ApplicationLogOptions>().QueueCapacity));
        services.AddSingleton<IApplicationLogSink>(sp => sp.GetRequiredService<ClientLogOutboxWriter>());
        services.AddSingleton<IOperationAuditLogger>(sp => sp.GetRequiredService<ClientLogOutboxWriter>());
        services.AddHttpClient(ApplicationLogUploadClientName, client =>
        {
            client.Timeout = Timeout.InfiniteTimeSpan;
        });
        services.AddHttpClient(OperationAuditUploadClientName, client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = Timeout.InfiniteTimeSpan;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton(sp => new ApplicationLogUploadService(
            sp.GetRequiredService<ClientLogOutboxStore>(),
            sp.GetRequiredService<ApplicationLogOptions>(),
            sp.GetRequiredService<IHttpClientFactory>().CreateClient(ApplicationLogUploadClientName),
            TimeProvider.System,
            () => sp.GetRequiredService<ClientLogOutboxWriter>().RuntimeQueueDroppedCount));
        services.AddSingleton(sp => new OperationAuditUploadService(
            sp.GetRequiredService<ClientLogOutboxStore>(),
            sp.GetRequiredService<IHttpClientFactory>().CreateClient(OperationAuditUploadClientName),
            TimeProvider.System,
            sp.GetRequiredService<OperationAuditUploadOptions>(),
            sp.GetRequiredService<DeviceAuthorizationState>()));
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<ApplicationLogUploadService>());
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<OperationAuditUploadService>());
        // Generic Host 按注册逆序停止：writer 最后注册，退出时先落库，再由 uploader 做最终上传。
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<ClientLogOutboxWriter>());
        services.AddSingleton(sp => new CashierLoginService(
            sp.GetRequiredService<ICashierLoginApiClient>(),
            sp.GetRequiredService<ILocalAppSettingsRepository>(),
            sp.GetRequiredService<IDeviceAuthorizationProtector>(),
            sp.GetRequiredService<IEmergencyLoginTokenService>()));
        services.AddSingleton<ICashierLoginService>(sp => sp.GetRequiredService<CashierLoginService>());
        services.AddSingleton<ICashierSessionCacheUpdater>(sp => sp.GetRequiredService<CashierLoginService>());
        services.AddSingleton<IOperationAuthorizationService, OperationAuthorizationService>();
        services.AddSingleton<ApiServerSwitchRuntime>();
        services.AddSingleton<IApiServerSwitchRuntime>(sp => sp.GetRequiredService<ApiServerSwitchRuntime>());
        services.AddSingleton<ApiServerSwitchCoordinator>(sp => new ApiServerSwitchCoordinator(
            sp.GetRequiredService<ApiServerSettingsService>(),
            sp.GetRequiredService<ApiRuntimeEndpointState>(),
            sp.GetRequiredService<IApiServerSwitchRuntime>()));
        services.AddSingleton<IApiServerSwitchCoordinator>(sp =>
            sp.GetRequiredService<ApiServerSwitchCoordinator>());
        services.AddHttpClient<ICashierSessionRefreshApiClient, CashierSessionRefreshApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<CashierSessionRefreshService>();
        services.AddSingleton<CashierSessionRefreshHostedService>();
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<CashierSessionRefreshHostedService>());
        services.AddSingleton<IScannerBindingService, ScannerBindingService>();
        services.AddSingleton<ILocalDeviceRepository, LocalDeviceRepository>();
        services.AddSingleton<ILocalCatalogRepository, LocalCatalogRepository>();
        services.AddSingleton<ILocalPromotionRepository, LocalPromotionRepository>();
        services.AddSingleton<IPromotionEvaluationService, PromotionEvaluationService>();
        services.AddSingleton<ILocalOrderRepository, LocalOrderRepository>();
        services.AddSingleton<ISharedHeldOrderPayloadProtector, WindowsDpapiSharedHeldOrderPayloadProtector>();
        services.AddSingleton<ISharedHeldOrderCanonicalSerializer, SharedHeldOrderCanonicalJsonSerializer>();
        services.AddSingleton<ISharedHeldOrderPayloadSerializer, SharedHeldOrderJsonPayloadSerializer>();
        services.AddSingleton<ISharedHeldOrderRepository, SharedHeldOrderRepository>();
        services.AddSingleton<ISharedHeldOrderMapper, SharedHeldOrderMapper>();
        services.AddSingleton<ISharedHeldOrderReverseMapper, SharedHeldOrderReverseMapper>();
        services.AddSingleton<ISharedHeldOrderPaymentSourceResolver, SharedHeldOrderPaymentSourceResolver>();
        services.AddSingleton<ISharedHeldOrderCoordinator, SharedHeldOrderCoordinator>();
        services.AddSingleton<ISharedHeldOrderPublicationGate, SharedHeldOrderPublicationGate>();
        services.AddSingleton<ISharedHeldOrderPublicationWorker>(sp =>
            new SharedHeldOrderPublicationWorker(
                sp.GetRequiredService<ISharedHeldOrderRepository>(),
                sp.GetRequiredService<ISharedHeldOrderMapper>(),
                sp.GetRequiredService<ISharedHeldOrderApiClient>(),
                sp.GetRequiredService<ISharedHeldOrderPublicationGate>(),
                order => order.FrozenPromotionRules));
        services.AddSingleton<SharedHeldOrderPublicationHostedService>();
        services.AddSingleton<IHostedService>(sp =>
            sp.GetRequiredService<SharedHeldOrderPublicationHostedService>());
        services.AddSingleton<ILocalCardPaymentAttemptRepository, LocalCardPaymentAttemptRepository>();
        services.AddSingleton<ILinklyPaymentAttemptContextAccessor, LinklyPaymentAttemptContextAccessor>();
        services.AddSingleton<ILinklyTerminalSelectionTransitionGate, LinklyTerminalSelectionTransitionGate>();
        services.AddSingleton<ILocalSquarePaymentAttemptRepository, LocalSquarePaymentAttemptRepository>();
        services.AddSingleton<ISquarePaymentAttemptContextAccessor, SquarePaymentAttemptContextAccessor>();
        AddZellerServices(services);
        services.AddSingleton<ILocalInstallmentOrderRepository, LocalInstallmentOrderRepository>();
        services.AddSingleton<ILocalInstallmentOperationRepository, LocalInstallmentOperationRepository>();
        services.AddSingleton<LocalFinancialSupervisorResolutionRepository>();
        services.AddSingleton(sp => new FinancialSupervisorAuditReplayService(
            sp.GetRequiredService<LocalFinancialSupervisorResolutionRepository>(),
            sp.GetRequiredService<ClientLogOutboxStore>()));
        services.AddSingleton<FinancialSupervisorAuditReplayHostedService>();
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<FinancialSupervisorAuditReplayHostedService>());
        services.AddSingleton<ILocalOrderUploadRepository, LocalOrderUploadRepository>();
        services.AddSingleton<ISuspendedOrderRepository, SuspendedOrderRepository>();
        services.AddSingleton<ISyncQueueRepository, SyncQueueRepository>();
        // 中文注释：日结仓储同时承担上传状态读写，三个注册必须解析到同一个单例（共用同一个 LocalSqliteStore）。
        services.AddSingleton<LocalDailyCloseRepository>();
        services.AddSingleton<ILocalDailyCloseRepository>(sp => sp.GetRequiredService<LocalDailyCloseRepository>());
        services.AddSingleton<ILocalDailyCloseUploadRepository>(sp => sp.GetRequiredService<LocalDailyCloseRepository>());
        services.AddSingleton<ILocalLinklySettlementRepository, LocalLinklySettlementRepository>();
        services.AddSingleton<ILinklyUnresolvedSettlementReader>(sp =>
            sp.GetRequiredService<ILocalLinklySettlementRepository>());
        services.AddSingleton<ITestSalesDataResetService, TestSalesDataResetService>();
        services.AddHttpClient<ICatalogApiClient, CatalogApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            // 商品同步由调用方令牌控制，禁止 HttpClient 隐式 100 秒超时截断冷缓存构建。
            client.Timeout = Timeout.InfiniteTimeSpan;
        })
        // 中文注释：声明并自动解压 gzip，服务端只对 checksumVersion=2 的目录分页与码冲突候选压缩，其它接口响应不变。
        .ConfigurePrimaryHttpMessageHandler(() =>
        {
            // 该客户端自带主处理器，不会继承默认的建连超时；这里同样使用带建连超时的处理器，
            // 保证目录同步在线路黑洞时也能及时切到备用入口。
            // 请求不设超时，就得靠保活探测发现「已经断掉却没人通知」的连接，否则一次读取会永远等下去、卡死之后所有同步。
            var handler = ApiHttpHandlerFactory.Create(ApiConnectTimeout, detectBrokenConnections: true);
            handler.AutomaticDecompression =
                DecompressionMethods.GZip | DecompressionMethods.Deflate | DecompressionMethods.Brotli;
            return handler;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IDeviceApiClient, DeviceApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = DeviceApiClient.DefaultRequestTimeout;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IRemoteMaintenanceApiClient, RemoteMaintenanceApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(30);
        })
        .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 员工 App 下载页访问的是总部公网上的匿名接口（版本信息），不是 POS API：
        // 不挂 API 地址切换与设备授权处理器；地址可用 MobileAppDownload:CenterBaseUrl 覆盖，默认生产域名。
        services.AddHttpClient<IMobileAppDownloadService, MobileAppDownloadService>((sp, client) =>
        {
            var configured = sp.GetService<IConfiguration>()?["MobileAppDownload:CenterBaseUrl"]?.Trim();
            if (!string.IsNullOrEmpty(configured) && !configured.EndsWith('/'))
            {
                configured += "/";
            }

            client.BaseAddress = Uri.TryCreate(configured, UriKind.Absolute, out var configuredUri)
                && configuredUri.Scheme == Uri.UriSchemeHttps
                    ? configuredUri
                    : new Uri(MobileAppDownloadService.DefaultCenterBaseUrl);
            client.Timeout = TimeSpan.FromSeconds(10);
        });
        services.AddHttpClient<IConnectivityApiClient, ConnectivityApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = ConnectivityApiClient.ProbeTimeout;
        })
        .AddRuntimeApiEndpoint();
        services.AddHttpClient<IAttendanceSigningKeyApiClient, AttendanceSigningKeyApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IPosRuntimeStatusApiClient, PosRuntimeStatusApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(3);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ICashierLoginApiClient, CashierLoginApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = CashierLoginApiClient.RequestTimeout;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ICashierPreferenceApiClient, CashierPreferenceApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = CashierPreferenceApiClient.RequestTimeout;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IAdvertisementApiClient, AdvertisementApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IPromotionApiClient, PromotionApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IAdvertisementMediaCache, AdvertisementMediaCacheService>(client =>
        {
            client.Timeout = TimeSpan.FromMinutes(5);
        });
        services.AddSingleton<IAdvertisementMediaCacheDirectoryProvider, AdvertisementMediaCacheDirectoryProvider>();
        services.AddHttpClient<IOrderHistoryApiClient, OrderHistoryApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(10);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IStoreReceiptProfileApiClient, StoreReceiptProfileApiClient>(client =>
        {
            client.BaseAddress = GetApiBaseAddress();
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 收银端设置下发（业务开关）：与小票资料同步同一套认证与入口切换。
        services.AddHttpClient<IPosSettingsApiClient, PosSettingsApiClient>(client =>
        {
            client.BaseAddress = GetApiBaseAddress();
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 收银屏消息：轮询与确认只要设备认证（登录页也要能拉），与其他接口同一套入口切换。
        // 轮询挂在连通性探测里，超时给短一点，网络不好时不拖住后面的同步。
        services.AddHttpClient<IScreenMessageApiClient, ScreenMessageApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(8);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 充气预定：登记和处理先存本机再上传，超时短一点，断网时登记页不用干等。
        services.AddHttpClient<IBalloonBookingApiClient, BalloonBookingApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(8);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 消息图片是发送时签好名的私有地址，直接下载，不带设备凭据（与客显广告素材同一做法）。
        services.AddHttpClient<IScreenMessageImageLoader, ScreenMessageImageLoader>(client =>
        {
            client.Timeout = TimeSpan.FromSeconds(30);
        });
        services.AddHttpClient<IOrderSyncApiClient, OrderSyncApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ISharedHeldOrderApiClient, SharedHeldOrderApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IInstallmentApiClient, InstallmentApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<IVoucherApiClient, VoucherApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(10);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ISquareTokenApiClient, SquareTokenApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ILinklyCloudCredentialApiClient, LinklyCloudCredentialApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(5);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<IDeviceFingerprintService, DeviceFingerprintService>();
        services.AddSingleton<IAppUpdateDeviceCredentialProvider, AppUpdateDeviceCredentialProvider>();
        services.AddSingleton<IUiPriorityCoordinator, UiPriorityCoordinator>();
        // 整文件目录下载的残片与已校验文件放在本地数据目录下，跨重启续传；写入本地库后即删除。
        services.AddSingleton<ICatalogFileDownloader>(sp => new CatalogFileDownloader(
            sp.GetRequiredService<ICatalogApiClient>(),
            Path.Combine(localDataDirectory, "catalog-files")));
        // 套装码清单：购物车标签由界面绑定直接查共用的那一份，所以登记的也是它，不能另建实例。
        services.AddSingleton(ProductSetCodeDirectory.Shared);
        services.AddSingleton<IProductSetCodeService, ProductSetCodeService>();
        services.AddSingleton<ILocalCatalogSyncService, LocalCatalogSyncService>();
        services.AddSingleton<IRemoteLookupRefreshService, RemoteLookupRefreshService>();
        services.AddSingleton<ISpecialProductService, SpecialProductService>();
        services.AddSingleton<IShellCultureService, ShellCultureService>();
        services.AddSingleton<ICatalogSyncStatusService, CatalogSyncStatusService>();
        services.AddSingleton(sp => CatalogAutoSyncOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton<IShellCatalogService, ShellCatalogService>();
        services.AddSingleton<IMainShellStartupService, MainShellStartupService>();
        services.AddSingleton<IShellSyncCenterService, ShellSyncCenterService>();
        services.AddSingleton<IAppVersionProvider, AppVersionProvider>();
        services.AddSingleton<IRuntimeResourceSampler, RuntimeResourceSampler>();
        services.AddSingleton(serviceProvider =>
        {
            var state = new AppUpdateState();
            state.InitializeCurrentVersion(
                serviceProvider.GetRequiredService<IAppVersionProvider>().CurrentVersion);
            return state;
        });
        services.AddSingleton<IAppUpdateChannelProvider, AppUpdateChannelProvider>();
        services.AddHttpClient<IAppUpdateApiClient, AppUpdateApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(10);
        })
        .AddRuntimeApiEndpoint();
        services.AddHttpClient<IAppUpdateDownloadService, AppUpdateDownloadService>(client =>
        {
            client.Timeout = TimeSpan.FromMinutes(5);
        });
        services.AddSingleton<IAppUpdateDownloadDirectoryProvider, AppUpdateDownloadDirectoryProvider>();
        services.AddSingleton<IProcessLauncher, ProcessLauncher>();
        services.AddSingleton<IAppUpdateInstallSafetyGuard, ShellAppUpdateInstallSafetyGuard>();
        services.AddSingleton<IAppUpdateProgressWindowLauncher>(sp => new AppUpdateProgressWindowLauncher(
            sp.GetRequiredService<IProcessLauncher>(),
            sp.GetRequiredService<IAppVersionProvider>(),
            AppUpdateProgressWindowOptions.CreateDefault()));
        services.AddSingleton<IAppUpdateInstallerLauncher, AppUpdateInstallerLauncher>();
        services.AddSingleton<IAppUpdatePromptService, WpfAppUpdatePromptService>();
        services.AddSingleton(sp => AppUpdatePostponeOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton<IAppUpdateCoordinator, AppUpdateCoordinator>();
        services.AddSingleton(sp => AppUpdateBackgroundCheckOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton<AppUpdateBackgroundCheckScheduler>();
        services.AddSingleton<IAppUpdateElevationProbe, WindowsAppUpdateElevationProbe>();
        services.AddSingleton(sp => AppUpdateUnattendedInstallOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build(),
            IsDebugBuild));
        // 当天日结保存后由 DailyCloseService 打开；收银员登出后两个调度器不必等夜间窗口开始。
        services.AddSingleton<IPostDailyCloseMaintenanceWindow, PostDailyCloseMaintenanceWindow>();
        services.AddSingleton<AppUpdateUnattendedInstallScheduler>();
        // 与 WPF 夜间无人值守安装共用窗口与空闲判定，把白天预下载的 RustDesk 构建交给 SYSTEM 代理升级。
        services.AddSingleton<RemoteMaintenanceUpgradeScheduler>();
        services.AddSingleton(sp => new AttendanceQrPanelViewModel(
            sp.GetRequiredService<IAttendanceSigningKeyApiClient>(),
            sp.GetRequiredService<IConnectivityApiClient>(),
            sp.GetRequiredService<ILocalDeviceRepository>(),
            sp.GetRequiredService<IDeviceFingerprintService>(),
            sp.GetRequiredService<ILocalAppSettingsRepository>(),
            sp.GetRequiredService<IDeviceAuthorizationProtector>(),
            sp.GetRequiredService<ILocalizationService>(),
            endpointState: sp.GetRequiredService<ApiRuntimeEndpointState>(),
            authorizationState: sp.GetRequiredService<DeviceAuthorizationState>()));
        services.AddSingleton<ICardPaymentResultPolicy, LinklyCardPaymentResultPolicy>();
        services.AddSingleton<ICardPaymentResultPolicy, SquareCardPaymentResultPolicy>();
        // 兜底策略认得所有结果，必须排在各提供方之后。
        services.AddSingleton<ICardPaymentResultPolicy, ZellerCardPaymentResultPolicy>();
        services.AddSingleton<ICardPaymentResultPolicy, FallbackCardPaymentResultPolicy>();
        services.AddSingleton<ICashPaymentWorkflowService, CashPaymentWorkflowService>();
        services.AddSingleton<CardPaymentRecoveryService>();
        services.AddSingleton<ISquarePaymentRecoveryService, SquarePaymentRecoveryService>();
        // 已完成退货的 Square 退款结算跟踪（只查询同一笔退款，不发起退款）。
        services.AddSingleton<ISquareRefundSettlementService, SquareRefundSettlementService>();
        services.AddSingleton<ICardPaymentRecoveryService, CardPaymentRecoveryCoordinator>();
        services.AddSingleton<ISuspendedOrderService, SuspendedOrderService>();
        // 首页「取单」按钮角标：今天仍可取的挂单数量（本机暂存 + 本店共享；远端带超时、短缓存、失败降级只算本机）。
        services.AddSingleton<IHeldOrderTodayCountService>(sp => new HeldOrderTodayCountService(
            sp.GetRequiredService<ISuspendedOrderService>(),
            sp.GetRequiredService<ISharedHeldOrderRepository>(),
            sp.GetRequiredService<ISharedHeldOrderApiClient>(),
            TimeProvider.System));
        services.AddSingleton<IRemoteOrderHistoryService, RemoteOrderHistoryService>();
        services.AddSingleton<IReceiptQueryService, ReceiptQueryService>();
        // 中文注释：小票设置存储同时承担总部下发资料的本机读写，两个接口必须解析到同一个单例（共用写入互斥）。
        services.AddSingleton<ReceiptPrinterSettingsStore>();
        services.AddSingleton<IReceiptPrinterSettingsStore>(sp => sp.GetRequiredService<ReceiptPrinterSettingsStore>());
        services.AddSingleton<IReceiptProfileLocalStore>(sp => sp.GetRequiredService<ReceiptPrinterSettingsStore>());
        services.AddSingleton<IReceiptProfileSyncService>(sp => new ReceiptProfileSyncService(
            sp.GetRequiredService<IReceiptProfileLocalStore>(),
            sp.GetRequiredService<IStoreReceiptProfileApiClient>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            entryPreference: sp.GetRequiredService<IApiEntryPreferenceService>()));
        // 收银端设置下发：本机状态 + 9 个开关与各自原有存储的适配；总部值写穿到原存储，消费方不用改。
        services.AddSingleton<IPosSettingsLocalStore, PosSettingsLocalStore>();
        services.AddSingleton<IPosSettingsService>(sp => new PosSettingsService(
            sp.GetRequiredService<IPosSettingsApiClient>(),
            sp.GetRequiredService<IPosSettingsLocalStore>(),
            PosSettingBindings.Create(
                sp.GetRequiredService<ILocalAppSettingsRepository>(),
                sp.GetRequiredService<IReceiptPrinterSettingsStore>(),
                sp.GetRequiredService<IPaymentMethodSettingsService>(),
                sp.GetRequiredService<ICardTerminalSettingsStore>(),
                sp.GetRequiredService<ISystemRestartSettingsStore>(),
                sp.GetRequiredService<ICustomerDisplayWindowPreferenceStore>()),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            sp.GetRequiredService<IOperationAuditLogger>(),
            sp.GetRequiredService<IAppVersionProvider>()));
        // 充气预定：本机服务、查订单、打印两联。
        services.AddSingleton<ILocalBalloonBookingRepository, LocalBalloonBookingRepository>();
        services.AddSingleton<IBalloonBookingService>(sp => new BalloonBookingService(
            sp.GetRequiredService<IBalloonBookingApiClient>(),
            sp.GetRequiredService<ILocalBalloonBookingRepository>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            sp.GetRequiredService<IPosSettingsService>()));
        services.AddSingleton<IBalloonBookingOrderService, BalloonBookingOrderService>();
        services.AddSingleton<IBalloonBookingPrintService, BalloonBookingPrintService>();
        // 收银屏消息和充气提醒共用同一块地方，由它决定先显示谁。
        services.AddSingleton<FloatingBoardCoordinator>();
        services.AddSingleton(sp =>
        {
            // 与下面的 ScreenMessageViewModel 一样，必须在界面线程上解析。
            var balloonBookings = new BalloonBookingsViewModel(
                sp.GetRequiredService<IBalloonBookingService>(),
                sp.GetRequiredService<IBalloonBookingOrderService>(),
                sp.GetRequiredService<IBalloonBookingPrintService>(),
                sp.GetRequiredService<IScreenMessageShellState>(),
                sp.GetRequiredService<ILocalizationService>(),
                sp.GetRequiredService<IUserFeedbackService>(),
                sp.GetRequiredService<FloatingBoardCoordinator>(),
                sp.GetRequiredService<IRawScannerService>(),
                runOnUi: ScreenMessageViewModel.CreateDispatcherInvoker(
                    System.Windows.Threading.Dispatcher.CurrentDispatcher));
            balloonBookings.Start();
            return balloonBookings;
        });
        // 收银屏消息：业务编排、主界面状态读取、界面状态。
        services.AddSingleton<IScreenMessageService>(sp => new ScreenMessageService(
            sp.GetRequiredService<IScreenMessageApiClient>(),
            sp.GetRequiredService<IScreenMessageImageLoader>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            sp.GetRequiredService<IAppVersionProvider>(),
            sp.GetRequiredService<IBalloonBookingService>()));
        // 主界面用委托延迟取得：ScreenMessageViewModel 是在创建 MainViewModel 的过程中解析的，这里不能直接要 MainViewModel。
        services.AddSingleton<IScreenMessageShellState>(sp => new ShellScreenMessageShellState(
            sp.GetRequiredService<PosCartService>(),
            () => sp.GetRequiredService<MainViewModel>(),
            sp.GetRequiredService<DeviceAuthorizationState>()));
        services.AddSingleton(sp =>
        {
            // 在创建主界面的线程（界面线程）上解析：定时器和跨线程回调都绑定到这个 Dispatcher。
            var screenMessages = new ScreenMessageViewModel(
                sp.GetRequiredService<IScreenMessageService>(),
                sp.GetRequiredService<IScreenMessageShellState>(),
                sp.GetRequiredService<ILocalizationService>(),
                sp.GetRequiredService<IUserFeedbackService>(),
                runOnUi: ScreenMessageViewModel.CreateDispatcherInvoker(
                    System.Windows.Threading.Dispatcher.CurrentDispatcher),
                boards: sp.GetRequiredService<FloatingBoardCoordinator>());
            screenMessages.Start();
            return screenMessages;
        });
        services.AddSingleton<IReceiptTextFormatter, ReceiptTextFormatter>();
        // 中文注释：位图条码输出口暂为「不可用」默认实现（SDK 位图函数签名未验证），原生条码失败时降级为文字单号。
        services.AddSingleton<IReceiptBitmapSink>(UnavailableReceiptBitmapSink.Instance);
        services.AddSingleton<IReceiptPrinterDriver, XpReceiptPrinterDriver>();
        services.AddSingleton<IReceiptPrintService, ReceiptPrintService>();
        services.AddSingleton<ILinklyBankReceiptPrinter, LinklyBankReceiptPrinter>();
        services.AddSingleton<ICashDrawerService, CashDrawerService>();
        services.AddSingleton<IDailyCloseService, DailyCloseService>();
        services.AddSingleton<IDailyClosePrintService, DailyClosePrintService>();
        services.AddSingleton<ILocalCashMovementRepository, LocalCashMovementRepository>();
        services.AddSingleton<ICashMovementService>(sp => new CashMovementService(
            sp.GetRequiredService<ILocalCashMovementRepository>(),
            sp.GetRequiredService<IDailyCloseUploadScheduler>()));
        services.AddSingleton<ICashMovementPrintService, CashMovementPrintService>();
        // 顾客在线小票链接（客显二维码）：本机密钥用 DPAPI 保护后存在本地设置表里；订单上传与成功卡片共用同一个实例。
        services.AddSingleton<IReceiptShareSecretProtector, DpapiReceiptShareSecretProtector>();
        services.AddSingleton<IReceiptShareLinkService>(sp =>
        {
            var posSettings = sp.GetRequiredService<IPosSettingsService>();
            return new ReceiptShareLinkService(
                sp.GetRequiredService<ILocalAppSettingsRepository>(),
                sp.GetRequiredService<IReceiptShareSecretProtector>(),
                // 以下发设置内存快照里的实际生效值为准（含总部下发）；启动早期快照还没建好时按关闭处理。
                () => posSettings.Current.Find(BlazorApp.Shared.Constants.PosSettingKeys.CustomerDisplayReceiptQr)?.Value ?? false);
        });
        services.AddSingleton<IOrderUploadService, OrderUploadService>();
        services.AddSingleton<IOrderUploadExecutionService, OrderUploadExecutionService>();
        services.AddSingleton<IInstallmentOperationService, InstallmentOperationService>();
        services.AddSingleton<IInstallmentOrderService, InstallmentOrderService>();
        services.AddSingleton<ICardTerminalSettingsStore>(sp => new CardTerminalSettingsStore(
            sp.GetRequiredService<ILocalAppSettingsRepository>(),
            sp.GetRequiredService<IDeviceAuthorizationProtector>(),
            sp.GetRequiredService<ISquareTokenApiClient>()));
        services.AddSingleton<ICardTerminalSettingsProvider>(sp => sp.GetRequiredService<ICardTerminalSettingsStore>());
        services.AddSingleton<ILinklyCloudSecretStore>(sp => sp.GetRequiredService<ICardTerminalSettingsStore>());
        services.AddSingleton<ILinklyEftClientFactory, LinklyEftClientFactory>();
        // 本地 Linkly 客户端需要 attempt 上下文，才能在收到批准小票时把证据落到本笔 attempt。
        services.AddSingleton(sp => new LinklyTerminalClient(
            sp.GetRequiredService<ILinklyEftClientFactory>(),
            sp.GetRequiredService<ILocalizationService>(),
            sp.GetRequiredService<ILinklyPaymentAttemptContextAccessor>()));
        services.AddHttpClient<ILinklyCloudApiClient, LinklyCloudApiClient>(client =>
        {
            client.Timeout = LinklyTimeoutPolicy.HttpTimeout;
        });
        services.AddSingleton<ILinklyCloudTerminalClient, LinklyCloudTerminalClient>();
        services.AddHttpClient(nameof(ILinklyBackendTerminalClient), client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = LinklyTimeoutPolicy.HttpTimeout;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 付款页选择与实际扣款必须共享同一终端目录及 revision，避免首笔交易使用另一个冷缓存实例。
        services.AddSingleton<ILinklyBackendTerminalClient>(sp => new LinklyBackendTerminalClient(
            sp.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(ILinklyBackendTerminalClient)),
            sp.GetRequiredService<ILinklyTerminalDialogService>(),
            localization: sp.GetRequiredService<ILocalizationService>(),
            paymentAttemptContextAccessor: sp.GetRequiredService<ILinklyPaymentAttemptContextAccessor>(),
            bankReceiptPrinter: sp.GetRequiredService<ILinklyBankReceiptPrinter>()));
        services.AddHttpClient(LinklyBackendReceiptPrintedNotifier.HttpClientName, client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(10);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<ICardReceiptPrintedNotifier, LinklyBackendReceiptPrintedNotifier>();
        services.AddSingleton<LinklyFallbackPromptCoordinator>();
        services.AddSingleton<ILinklyFallbackPromptCoordinator>(sp => sp.GetRequiredService<LinklyFallbackPromptCoordinator>());
        services.AddSingleton<ILinklyFallbackPromptService>(sp => sp.GetRequiredService<LinklyFallbackPromptCoordinator>());
        services.AddSingleton<ILinklyTerminalClient, ConfiguredLinklyTerminalClient>();
        services.AddHttpClient<ILinklySettlementSyncApiClient, LinklySettlementSyncApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(30);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<LinklySettlementUploadService>();
        services.AddSingleton<ILinklySettlementUploadQueueReader>(sp =>
            sp.GetRequiredService<LinklySettlementUploadService>());
        services.AddSingleton<ILinklySettlementUploadExecutionService>(sp =>
            sp.GetRequiredService<LinklySettlementUploadService>());
        services.AddSingleton<LinklySettlementUploadWorker>();
        services.AddSingleton<ILinklySettlementUploadScheduler>(sp =>
            sp.GetRequiredService<LinklySettlementUploadWorker>());
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<LinklySettlementUploadWorker>());
        // 日结记录上传：与 Linkly 结算上传同一套模式（设备授权 HttpClient、Singleton 服务、IHostedService Worker）。
        services.AddHttpClient<IDailyCloseSyncApiClient, DailyCloseSyncApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(30);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton(sp => new DailyCloseUploadService(
            sp.GetRequiredService<ILocalDailyCloseUploadRepository>(),
            sp.GetRequiredService<IDailyCloseSyncApiClient>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            appVersion: sp.GetRequiredService<ClientLogIdentity>().AppVersion));
        // 收银端现金存入 / 取出：本地仓储、业务服务、凭条打印与上传（复用日结上传 Worker，每轮先传现金进出）。
        services.AddHttpClient<ICashMovementSyncApiClient, CashMovementSyncApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(30);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton(sp => new CashMovementUploadService(
            sp.GetRequiredService<ILocalCashMovementRepository>(),
            sp.GetRequiredService<ICashMovementSyncApiClient>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            appVersion: sp.GetRequiredService<ClientLogIdentity>().AppVersion));
        services.AddSingleton<IDailyCloseUploadExecutionService>(sp =>
            new CashMovementFirstUploadExecutionService(
                sp.GetRequiredService<CashMovementUploadService>(),
                sp.GetRequiredService<DailyCloseUploadService>()));
        services.AddSingleton<DailyCloseUploadWorker>();
        services.AddSingleton<IDailyCloseUploadScheduler>(sp =>
            sp.GetRequiredService<DailyCloseUploadWorker>());
        services.AddSingleton<IHostedService>(sp => sp.GetRequiredService<DailyCloseUploadWorker>());
        services.AddSingleton<ILinklySettlementService, LinklySettlementService>();
        services.AddHttpClient<ISquareTerminalSetupClient, SquareTerminalSetupClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddHttpClient<ISquareTerminalPaymentClient, SquareTerminalPaymentClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(30);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 直连 Square（默认关闭）：领取凭据 / 登记归属走 Hbpos API（带设备授权）。
        services.AddHttpClient<ISquareDirectApiClient, SquareDirectApiClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = TimeSpan.FromSeconds(15);
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        // 直连 Square 本身用独立的命名 HttpClient：绝不能挂设备授权处理器，否则会把设备令牌发给 Square。
        services.AddHttpClient(SquareDirectGatewayHttpClientName, client =>
        {
            client.Timeout = TimeSpan.FromSeconds(30);
        });
        services.AddSingleton<ISquareDirectCredentialStore>(sp => new SquareDirectCredentialStore(
            sp.GetRequiredService<ILocalAppSettingsRepository>(),
            sp.GetRequiredService<IDeviceAuthorizationProtector>()));
        services.AddSingleton<ISquareDirectGateway>(sp => new SquareDirectGateway(
            sp.GetRequiredService<ISquareDirectCredentialStore>(),
            sp.GetRequiredService<ISquareDirectApiClient>(),
            sp.GetRequiredService<IHttpClientFactory>().CreateClient(SquareDirectGatewayHttpClientName)));
        services.AddSingleton<ISquareDirectSettingsService>(sp => new SquareDirectSettingsService(
            sp.GetRequiredService<ISquareDirectCredentialStore>(),
            sp.GetRequiredService<ISquareDirectGateway>()));
        services.AddSingleton<ICardTerminalSetupService>(sp => new CardTerminalSetupService(
            sp.GetRequiredService<ICardTerminalSettingsStore>(),
            sp.GetRequiredService<ISquareTerminalSetupClient>(),
            sp.GetRequiredService<ILinklyTerminalClient>(),
            sp.GetRequiredService<ILinklyCloudApiClient>(),
            sp.GetRequiredService<ILinklyCloudCredentialApiClient>(),
            sp.GetRequiredService<ILinklyCloudTerminalClient>(),
            sp.GetRequiredService<ILinklyBackendTerminalClient>(),
            sp.GetRequiredService<DeviceAuthorizationState>(),
            localization: sp.GetRequiredService<ILocalizationService>(),
            cardPaymentRecoveryService: sp.GetRequiredService<ICardPaymentRecoveryService>(),
            linklyPaymentAttemptContextAccessor: sp.GetRequiredService<ILinklyPaymentAttemptContextAccessor>(),
            linklyTerminalSelectionTransitionGate: sp.GetRequiredService<ILinklyTerminalSelectionTransitionGate>(),
            linklySettlementRepository: sp.GetRequiredService<ILinklyUnresolvedSettlementReader>(),
            squareDirectSettingsService: sp.GetRequiredService<ISquareDirectSettingsService>()));
        services.AddHttpClient<ICardTerminalClient, ConfiguredCardTerminalClient>(client =>
        {
            client.BaseAddress = initialApiAddress;
            client.Timeout = LinklyTimeoutPolicy.HttpTimeout;
        })
        .AddRuntimeApiEndpoint()
        .AddHttpMessageHandler<DeviceAuthorizationMessageHandler>();
        services.AddSingleton<IVoucherTenderClient>(sp => sp.GetRequiredService<IVoucherApiClient>());
        services.AddSingleton<IVoucherExpiryLookup, VoucherExpiryLookup>();
        services.AddSingleton<IDeviceRegistrationWorkflowService, DeviceRegistrationWorkflowService>();
        services.AddSingleton<ISpecialProductsWorkflowService, SpecialProductsWorkflowService>();
        services.AddSingleton<IReceiptReturnsWorkflowService, ReceiptReturnsWorkflowService>();
        services.AddSingleton<ICustomerDisplayOrchestrator, CustomerDisplayOrchestrator>();
        services.AddSingleton<IUserFeedbackService, WpfAudioUserFeedbackService>();
        services.AddSingleton<IApplicationExitService, WpfApplicationExitService>();
        services.AddSingleton<WpfConfirmationDialogService>();
        services.AddSingleton<IConfirmationDialogService>(sp => sp.GetRequiredService<WpfConfirmationDialogService>());
        services.AddSingleton<IConfirmationDialogPresenter>(sp => sp.GetRequiredService<WpfConfirmationDialogService>());
        services.AddSingleton<ICardRecoveryResultDialogService, CardRecoveryResultDialogService>();

        // 日结后「开机超过 7 天提示重启」：选项来自 appsettings Maintenance:RestartPrompt，开关与每营业日一次的状态存本机 AppSettings。
        services.AddSingleton(sp => SystemRestartOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton<ISystemRestartSettingsStore, SystemRestartSettingsStore>();
        services.AddSingleton<IProcessRunner, ProcessRunner>();
        services.AddSingleton<IRestartAutoLaunchRegistrar, RunOnceAutoLaunchRegistrar>();
        services.AddSingleton<ISystemRestartService>(sp => new SystemRestartService(
            sp.GetRequiredService<IProcessRunner>(),
            sp.GetRequiredService<IRestartAutoLaunchRegistrar>()));
        services.AddSingleton<IRestartSafetyProbe, ShellRestartSafetyProbe>();
        services.AddSingleton<IRestartSafetyChecker>(sp => new RestartSafetyChecker(
            sp.GetRequiredService<IRestartSafetyProbe>()));
        services.AddSingleton<WpfRestartPromptService>();
        services.AddSingleton<IRestartPromptUi>(sp => sp.GetRequiredService<WpfRestartPromptService>());
        services.AddSingleton<IPostDailyCloseRestartCoordinator>(sp => new PostDailyCloseRestartCoordinator(
            sp.GetRequiredService<IRuntimeResourceSampler>(),
            sp.GetRequiredService<ISystemRestartSettingsStore>(),
            sp.GetRequiredService<IRestartSafetyChecker>(),
            sp.GetRequiredService<ISystemRestartService>(),
            sp.GetRequiredService<IRestartPromptUi>(),
            sp.GetRequiredService<IApplicationExitService>(),
            sp.GetRequiredService<SystemRestartOptions>(),
            sp.GetRequiredService<ILocalSqliteCheckpointService>(),
            sp.GetService<IOperationAuditLogger>()));

        // 凌晨自动休眠、早上自动唤醒：开关是总部下发的业务开关（写穿到本机 AppSettings），时间参数来自 appsettings Maintenance:Hibernate；
        // 与重启共用同一个提示浮层与安全检查。
        services.AddSingleton(sp => NightlyHibernateOptions.FromConfiguration(
            sp.GetService<IConfiguration>() ?? new ConfigurationBuilder().Build()));
        services.AddSingleton<ISystemHibernateSettingsStore, SystemHibernateSettingsStore>();
        services.AddSingleton<IPowerManagementService, WindowsPowerManagementService>();
        services.AddSingleton<IHibernatePromptUi>(sp => sp.GetRequiredService<WpfRestartPromptService>());
        services.AddSingleton<INightlyHibernateCoordinator>(sp => new NightlyHibernateCoordinator(
            sp.GetRequiredService<ISystemHibernateSettingsStore>(),
            sp.GetRequiredService<ICashierSessionContext>(),
            sp.GetRequiredService<IRestartSafetyChecker>(),
            sp.GetRequiredService<IAppUpdateCoordinator>(),
            sp.GetRequiredService<IPowerManagementService>(),
            sp.GetRequiredService<IHibernatePromptUi>(),
            sp.GetRequiredService<NightlyHibernateOptions>(),
            sp.GetRequiredService<ISystemRestartSettingsStore>(),
            sp.GetRequiredService<SystemRestartOptions>(),
            sp.GetRequiredService<IRuntimeResourceSampler>(),
            sp.GetRequiredService<ILocalSqliteCheckpointService>(),
            sp.GetService<IOperationAuditLogger>()));
        services.AddSingleton<WpfLinklyTerminalDialogService>();
        services.AddSingleton<ILinklyTerminalDialogService>(sp => sp.GetRequiredService<WpfLinklyTerminalDialogService>());
        services.AddSingleton<ILinklyTerminalDialogPresenter>(sp => sp.GetRequiredService<WpfLinklyTerminalDialogService>());
        services.AddTransient<IPosTerminalWorkflowService>(sp => new PosTerminalWorkflowService(
            sp.GetRequiredService<LocalSellableItemIndex>(),
            sp.GetRequiredService<PosCartService>(),
            uiPriorityCoordinator: sp.GetRequiredService<IUiPriorityCoordinator>(),
            isCatalogSyncActive: () => sp.GetRequiredService<IShellCatalogService>().IsCatalogSyncActive));
        services.AddTransient<PosTerminalWorkflowFactory>(sp => (remoteLookupRefreshAsync, reloadCatalogAsync) =>
            new PosTerminalWorkflowService(
                sp.GetRequiredService<LocalSellableItemIndex>(),
                sp.GetRequiredService<PosCartService>(),
                remoteLookupRefreshAsync,
                reloadCatalogAsync,
                sp.GetRequiredService<IUiPriorityCoordinator>(),
                () => sp.GetRequiredService<IShellCatalogService>().IsCatalogSyncActive));
        services.AddSingleton<IDisplayTopologyService, DisplayTopologyService>();
        services.AddSingleton<IColorThemeService, ColorThemeService>();
        services.AddSingleton<CashierColorThemePreferenceService>();
        services.AddSingleton<ColorThemeSwitcherViewModel>();
        services.AddSingleton<ColorThemeOnboardingViewModel>();
        services.AddSingleton<IWindowOwnerProvider, WpfWindowOwnerProvider>();
        services.AddSingleton<ICustomerDisplayWindowPreferenceStore, CustomerDisplayWindowPreferenceStore>();
        services.AddSingleton<ICustomerDisplayWindowService, CustomerDisplayWindowService>();
        services.AddSingleton<RawScannerInputProcessor>();
        services.AddSingleton<IScannerSettingsStore, ScannerSettingsStore>();
        services.AddSingleton<IRawScannerService, RawScannerService>();
        services.AddSingleton<LocalSellableItemIndex>();
        services.AddSingleton<PosCartService>();
        services.AddSingleton<CashCheckoutService>();
        services.AddSingleton<IPosCoreServices>(sp => new PosCoreServices(
            sp.GetRequiredService<LocalSellableItemIndex>(),
            sp.GetRequiredService<PosCartService>(),
            sp.GetRequiredService<CashCheckoutService>(),
            sp.GetRequiredService<ILocalSchemaService>()));

        services.AddSingleton<IPaymentTerminalFacade>(sp => new PaymentTerminalFacade(
            sp.GetRequiredService<IVoucherApiClient>(),
            sp.GetRequiredService<ICardTerminalClient>(),
            sp.GetRequiredService<ICardTerminalSetupService>(),
            sp.GetRequiredService<ILinklyTerminalDialogPresenter>(),
            sp.GetRequiredService<ICardPaymentRecoveryService>(),
            sp.GetRequiredService<ICardRecoveryResultDialogService>(),
            sp.GetRequiredService<ILinklyFallbackPromptCoordinator>(),
            sp.GetRequiredService<ISquareRefundSettlementService>()));

        services.AddSingleton<IPrintFacade>(sp => new PrintFacade(
            sp.GetRequiredService<IReceiptPrintService>(),
            sp.GetRequiredService<IReceiptPrinterSettingsStore>(),
            sp.GetRequiredService<IReceiptTextFormatter>(),
            sp.GetRequiredService<ILinklyBankReceiptPrinter>()));

        services.AddSingleton<IPosInfrastructureFacade>(sp => new PosInfrastructureFacade(
            sp.GetRequiredService<IConnectivityApiClient>(),
            sp.GetRequiredService<IRawScannerService>(),
            sp.GetRequiredService<IUserFeedbackService>(),
            sp.GetRequiredService<IApplicationExitService>(),
            sp.GetRequiredService<IConfirmationDialogService>()));

        services.AddSingleton(sp =>
        {
            var viewModel = new MainViewModel(
            sp.GetRequiredService<IPosCoreServices>(),
            sp.GetRequiredService<IPosInfrastructureFacade>(),
            sp.GetRequiredService<IPaymentTerminalFacade>(),
            sp.GetRequiredService<IPrintFacade>(),
            sp.GetRequiredService<IShellCultureService>(),
            sp.GetRequiredService<IShellCatalogService>(),
            sp.GetRequiredService<ILocalCatalogRepository>(),
            sp.GetRequiredService<IRemoteLookupRefreshService>(),
            sp.GetRequiredService<ISpecialProductService>(),
            sp.GetRequiredService<IMainShellStartupService>(),
            sp.GetRequiredService<ILocalOrderRepository>(),
            sp.GetRequiredService<IShellSyncCenterService>(),
            sp.GetRequiredService<ILocalizationService>(),
            sp.GetRequiredService<ICustomerDisplayOrchestrator>(),
            sp.GetRequiredService<IReceiptQueryService>(),
            sp.GetRequiredService<ICashPaymentWorkflowService>(),
            sp.GetRequiredService<IDeviceRegistrationWorkflowService>(),
            sp.GetRequiredService<ISpecialProductsWorkflowService>(),
            sp.GetRequiredService<PosTerminalWorkflowFactory>(),
            sp.GetRequiredService<ISuspendedOrderService>(),
            sp.GetRequiredService<IRemoteOrderHistoryService>(),
            promotionEvaluationService: sp.GetRequiredService<IPromotionEvaluationService>(),
            receiptReturnsWorkflowService: sp.GetRequiredService<IReceiptReturnsWorkflowService>(),
            orderUploadExecutionService: sp.GetRequiredService<IOrderUploadExecutionService>(),
            dailyCloseService: sp.GetRequiredService<IDailyCloseService>(),
            dailyClosePrintService: sp.GetRequiredService<IDailyClosePrintService>(),
            cashDrawerService: sp.GetRequiredService<ICashDrawerService>(),
            installmentOrderService: sp.GetRequiredService<IInstallmentOrderService>(),
            testSalesDataResetService: sp.GetRequiredService<ITestSalesDataResetService>(),
            windowOwnerProvider: sp.GetRequiredService<IWindowOwnerProvider>(),
            appUpdateState: sp.GetRequiredService<AppUpdateState>(),
            checkForAppUpdateAsync: cancellationToken => sp.GetRequiredService<IAppUpdateCoordinator>().CheckForUpdatesAsync(manual: true, cancellationToken),
            cashierSessionContext: sp.GetRequiredService<ICashierSessionContext>(),
            cashierLoginService: sp.GetRequiredService<ICashierLoginService>(),
            runtimeStatusApiClient: sp.GetRequiredService<IPosRuntimeStatusApiClient>(),
             enforceCashierPermissions: true,
             operationAuditLogger: sp.GetRequiredService<IOperationAuditLogger>(),
                apiServerSettings: sp.GetRequiredService<ApiServerSettingsViewModel>(),
                operationAuthorizationService: sp.GetRequiredService<IOperationAuthorizationService>(),
                runtimeEndpointState: sp.GetRequiredService<ApiRuntimeEndpointState>(),
                attendanceQrPanel: sp.GetRequiredService<AttendanceQrPanelViewModel>(),
                linklySettlementService: sp.GetRequiredService<ILinklySettlementService>(),
                linklySettlementUploadQueueReader: sp.GetRequiredService<ILinklySettlementUploadQueueReader>(),
                linklySettlementUploadExecutionService: sp.GetRequiredService<ILinklySettlementUploadExecutionService>(),
                sharedHeldOrderCoordinator: sp.GetRequiredService<ISharedHeldOrderCoordinator>(),
                sharedHeldOrderApiClient: sp.GetRequiredService<ISharedHeldOrderApiClient>(),
                sharedHeldOrderRepository: sp.GetRequiredService<ISharedHeldOrderRepository>(),
                sharedHeldOrderPublicationWorker: sp.GetRequiredService<ISharedHeldOrderPublicationWorker>(),
                storeReceiptProfileApiClient: sp.GetRequiredService<IStoreReceiptProfileApiClient>(),
                cashierSessionRefreshService: sp.GetRequiredService<CashierSessionRefreshService>(),
                remoteMaintenanceService: sp.GetRequiredService<IRemoteMaintenanceService>(),
                paymentMethodSettingsService: sp.GetRequiredService<IPaymentMethodSettingsService>(),
                catalogSyncStatusService: sp.GetRequiredService<ICatalogSyncStatusService>(),
                receiptProfileSyncService: sp.GetRequiredService<IReceiptProfileSyncService>(),
                mobileAppDownloadService: sp.GetRequiredService<IMobileAppDownloadService>(),
                heldOrderTodayCountService: sp.GetRequiredService<IHeldOrderTodayCountService>(),
                cashMovementService: sp.GetRequiredService<ICashMovementService>(),
                cashMovementPrintService: sp.GetRequiredService<ICashMovementPrintService>());
            viewModel.ConfigureRestartPrompt(
                () => sp.GetService<IPostDailyCloseRestartCoordinator>(),
                sp.GetRequiredService<ISystemRestartSettingsStore>());
            viewModel.ConfigureNightlyHibernate(() => sp.GetService<INightlyHibernateCoordinator>());
            viewModel.ConfigureScannerSettings(sp.GetRequiredService<IScannerSettingsStore>());
            viewModel.ConfigureZellerSettings(sp.GetRequiredService<ZellerSettingsCoordinator>());
            viewModel.ConfigurePosSettings(sp.GetRequiredService<IPosSettingsService>());
            // 必须排在 ConfigurePosSettings 之后：它要订阅设置变化来显示 / 隐藏成功卡片上的「显示小票二维码」按钮。
            viewModel.ConfigureReceiptShareLinks(sp.GetRequiredService<IReceiptShareLinkService>());
            viewModel.ConfigureScreenMessages(sp.GetRequiredService<ScreenMessageViewModel>());
            viewModel.ConfigureBalloonBookings(sp.GetRequiredService<BalloonBookingsViewModel>());
            viewModel.ConfigureCashierColorTheme(sp.GetRequiredService<ColorThemeOnboardingViewModel>().HandleCashierLoginAsync);
            viewModel.ConfigureCatalogAutoSync(sp.GetRequiredService<CatalogAutoSyncOptions>());
            viewModel.ConfigureAuditSyncCenter(
                sp.GetRequiredService<ClientLogOutboxStore>(),
                sp.GetRequiredService<OperationAuditUploadService>(),
                sp.GetRequiredService<DeviceAuthorizationState>());
            sp.GetRequiredService<ApiServerSwitchRuntime>().ConfigureShell(
                () => new ApiServerPaymentSafetyState(
                    viewModel.CashPayment?.IsCardPaymentInProgress == true,
                    viewModel.CashPayment?.IsPaymentInteractionLocked == true,
                    viewModel.CashPayment?.PaymentTenders.Count ?? 0),
                viewModel.ReinitializeAfterServerSwitchAsync,
                switching => viewModel.IsApiServerSwitching = switching);
            return viewModel;
        });
        services.AddSingleton<MainWindow>();

        return services;
    }

    internal static Uri GetInitialApiBaseAddress(AppStartupOptions startupOptions)
    {
        ArgumentNullException.ThrowIfNull(startupOptions);

        return ResolveInitialApiBaseAddress(
            startupOptions.PreviewMode,
            Environment.GetEnvironmentVariable(
                ApiBaseUrlEnvironmentVariable,
                EnvironmentVariableTarget.User),
            Environment.GetEnvironmentVariable(
                ApiBaseUrlEnvironmentVariable,
                EnvironmentVariableTarget.Process));
    }

    internal static Uri ResolveInitialApiBaseAddress(
        bool previewMode,
        string? userBaseUrl,
        string? processBaseUrl)
    {
        return previewMode
            ? new Uri(PreviewApiBaseAddress, UriKind.Absolute)
            : ResolveApiBaseAddress(userBaseUrl, processBaseUrl);
    }

    internal static Uri GetApiBaseAddress()
    {
        return ResolveApiBaseAddress(
            Environment.GetEnvironmentVariable(
                ApiBaseUrlEnvironmentVariable,
                EnvironmentVariableTarget.User),
            Environment.GetEnvironmentVariable(
                ApiBaseUrlEnvironmentVariable,
                EnvironmentVariableTarget.Process));
    }

    internal static Uri ResolveApiBaseAddress(string? userBaseUrl, string? processBaseUrl)
    {
        var configuredBaseUrl = !string.IsNullOrWhiteSpace(userBaseUrl)
            ? userBaseUrl
            : processBaseUrl;
        var baseUrl = string.IsNullOrWhiteSpace(configuredBaseUrl)
#if DEBUG
            ? ApiServerSettingsService.DevelopmentApiBaseAddress
#else
            ? ApiServerSettingsService.ReleaseApiBaseAddress
#endif
            : configuredBaseUrl.Trim();

        try
        {
            return new Uri(ApiServerSettingsService.NormalizeAddress(baseUrl), UriKind.Absolute);
        }
        catch (ArgumentException ex)
        {
            // 不记录配置值，避免把可能包含凭据的错误地址写入日志或启动提示。
            throw new ApiBaseAddressConfigurationException(ex);
        }
    }

    private static string GetLogDatabasePath(AppStartupOptions startupOptions)
    {
        if (startupOptions.PreviewMode)
        {
            return Path.Combine(Path.GetTempPath(), $"hbpos-logs-preview-{Environment.ProcessId}-{Guid.NewGuid():N}.db");
        }

        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Hbpos.Client",
            "hbpos_logs.db");
    }

    private static IHttpClientBuilder AddRuntimeApiEndpoint(this IHttpClientBuilder builder)
    {
        return builder.AddHttpMessageHandler<ApiRuntimeEndpointHandler>();
    }

    /// <summary>
    /// Zeller 刷卡机（本机 SDK 直连）。全部是单例：网关保证同一时刻只有一个 SDK 调用，扣款客户端和恢复服务共用同一份「进行中」登记。
    /// 这些对象创建时都不碰 SDK：Terminal 只在第一次真正调用 Zeller 时才创建，没选 Zeller 的收银机不会加载 SDK。
    /// </summary>
    private static void AddZellerServices(IServiceCollection services)
    {
        static void Log(string message) => ConsoleLog.Write("Zeller", message);

        services.AddSingleton<ILocalZellerPaymentAttemptRepository, LocalZellerPaymentAttemptRepository>();
        services.AddSingleton<ZellerAttemptActivity>();
        services.AddSingleton<IZellerSdkTerminalFactory>(_ => new ZellerSdkTerminalFactory(
            ZellerSdkVendorInfo.ForCurrentApplication(),
            () => ZellerSdkLogging.CreateLoggerFactory()));
        // SDK 的窗口和 WebView2 都在界面线程上：每次调用时取应用的主调度器（没有 WPF 应用时调用失败，不影响容器解析）。
        services.AddSingleton<IZellerUiDispatcher>(_ => new WpfZellerUiDispatcher(() => System.Windows.Application.Current?.Dispatcher));
        services.AddSingleton(sp => new ZellerTerminalGateway(
            sp.GetRequiredService<IZellerSdkTerminalFactory>(),
            sp.GetRequiredService<IZellerUiDispatcher>(),
            log: Log));
        services.AddSingleton<IZellerTerminalGateway>(sp => sp.GetRequiredService<ZellerTerminalGateway>());
        services.AddSingleton(sp => new ZellerCardTerminalClient(
            sp.GetRequiredService<IZellerTerminalGateway>(),
            sp.GetRequiredService<ILocalZellerPaymentAttemptRepository>(),
            log: Log,
            activity: sp.GetRequiredService<ZellerAttemptActivity>()));
        services.AddSingleton(sp => new ZellerPaymentRecoveryService(
            sp.GetRequiredService<IZellerTerminalGateway>(),
            sp.GetRequiredService<ILocalZellerPaymentAttemptRepository>(),
            sp.GetRequiredService<ZellerCardTerminalClient>(),
            log: Log));
        // 设置页 Zeller 分页：检查配对、配对（期间暂停主窗口扫码）、启用。保存走设置向导同一个入口。
        services.AddSingleton<IScannerInputSuspension, ScannerInputSuspension>();
        services.AddSingleton(sp => new ZellerSettingsCoordinator(
            sp.GetRequiredService<IZellerTerminalGateway>(),
            (configuration, cancellationToken) => sp.GetRequiredService<ICardTerminalSetupService>().SaveZellerAsync(configuration, cancellationToken),
            sp.GetRequiredService<IScannerInputSuspension>(),
            Log,
            (allow, cancellationToken) => sp.GetRequiredService<ICardTerminalSetupService>().SaveZellerOptionsAsync(allow, cancellationToken)));
        // 卡交易恢复协调器的 Zeller 提供方（协调器按类型构造，注册后自动带上）。
        services.AddSingleton(sp => new ZellerCardRecoveryProvider(
            sp.GetRequiredService<ZellerPaymentRecoveryService>(),
            sp.GetRequiredService<ZellerCardTerminalClient>(),
            sp.GetRequiredService<ILocalZellerPaymentAttemptRepository>(),
            sp.GetRequiredService<CashCheckoutService>(),
            sp.GetRequiredService<ILocalOrderRepository>(),
            sp.GetRequiredService<ICardTerminalSettingsProvider>(),
            sp.GetService<ILocalizationService>(),
            sp.GetService<FinancialSupervisorAuditReplayService>(),
            sp.GetService<ISharedHeldOrderRepository>()));
    }
}
