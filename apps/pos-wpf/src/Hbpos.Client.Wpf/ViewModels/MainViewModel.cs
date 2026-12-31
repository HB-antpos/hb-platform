using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.ExceptionServices;
using System.Windows;
using System.Windows.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Security;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Converters;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.Services.Facades;
using Hbpos.Contracts.Cashiers;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Installments;
using Hbpos.Contracts.Linkly;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.DependencyInjection;

namespace Hbpos.Client.Wpf.ViewModels;

public sealed record DeviceReregistrationStartResult(bool Started, string StatusMessage)
{
    public static DeviceReregistrationStartResult StartedWith(string statusMessage) => new(true, statusMessage);

    public static DeviceReregistrationStartResult Blocked(string statusMessage) => new(false, statusMessage);
}

public sealed partial class MainViewModel : ObservableObject, IDisposable
{
    private const string DefaultTestStoreCode = "1002";

    private readonly LocalSellableItemIndex _priceIndex;
    private readonly PosCartService _cart;
    private readonly CashCheckoutService _checkout;
    private readonly ILocalSchemaService _schema;
    private readonly IPosCoreServices _core;
    private readonly IPaymentTerminalFacade _paymentTerminal;
    private readonly IPrintFacade _print;
    private readonly IPosInfrastructureFacade _infra;
    private readonly ILocalCatalogRepository _catalogRepository;
    private readonly IShellCultureService _shellCultureService;
    private readonly IShellCatalogService _shellCatalogService;
    private readonly IRemoteLookupRefreshService _remoteLookupRefresh;
    private readonly ISpecialProductService _specialProductService;
    private readonly IConnectivityApiClient _connectivityApiClient;
    private readonly IMainShellStartupService _mainShellStartupService;
    private readonly ILocalOrderRepository _orderRepository;
    private readonly IShellSyncCenterService _shellSyncCenterService;
    private readonly IOrderUploadExecutionService _orderUploadExecutionService;
    private readonly ILocalizationService _localization;
    private readonly ICustomerDisplayOrchestrator _customerDisplayOrchestrator;
    private readonly IRawScannerService _rawScannerService;
    private readonly IUserFeedbackService _userFeedbackService;
    private readonly IReceiptQueryService _receiptQueryService;
    private readonly IReceiptPrintService _receiptPrintService;
    private readonly IReceiptPrinterSettingsStore? _receiptPrinterSettingsStore;
    private readonly IReceiptTextFormatter _receiptTextFormatter;
    private readonly IStoreReceiptProfileApiClient? _storeReceiptProfileApiClient;
    private readonly IReceiptProfileSyncService? _receiptProfileSyncService;
    private IPosSettingsService? _posSettingsService;

    // 客显广告开关上一次已应用到客显的值；null = 还没应用过（第一次收到设置变化时无条件刷新一次）。只在 UI 线程读写。
    private bool? _customerDisplayAdvertisementsApplied;
    private readonly IMobileAppDownloadService? _mobileAppDownloadService;
    private readonly IHeldOrderTodayCountService? _heldOrderTodayCountService;
    private readonly ICashMovementService? _cashMovementService;
    private readonly ICashMovementPrintService? _cashMovementPrintService;
    private readonly ILinklyBankReceiptPrinter? _linklyBankReceiptPrinter;
    private readonly IInstallmentOrderService _installmentOrderService;
    private readonly ISuspendedOrderService? _suspendedOrderService;
    private readonly IRemoteOrderHistoryService? _remoteOrderHistoryService;
    private readonly ICashPaymentWorkflowService _cashPaymentWorkflowService;
    private readonly IVoucherApiClient? _voucherApiClient;
    private readonly ICardTerminalClient? _cardTerminalClient;
    private readonly ICardTerminalSetupService? _cardTerminalSetupService;
    private readonly IDeviceRegistrationWorkflowService _deviceRegistrationWorkflowService;
    private readonly ISpecialProductsWorkflowService _specialProductsWorkflowService;
    private readonly IReceiptReturnsWorkflowService _receiptReturnsWorkflowService;
    private readonly IPromotionEvaluationService? _promotionEvaluationService;
    private readonly IDailyCloseService _dailyCloseService;
    private readonly IDailyClosePrintService _dailyClosePrintService;
    private readonly ILinklySettlementService? _linklySettlementService;
    private readonly ICashDrawerService _cashDrawerService;
    private readonly IApplicationExitService _applicationExitService;
    private readonly IConfirmationDialogService _confirmationDialogService;
    private readonly ITestSalesDataResetService? _testSalesDataResetService;
    private readonly ILinklyTerminalDialogPresenter? _linklyTerminalDialogPresenter;
    private readonly ICardPaymentRecoveryService? _cardPaymentRecoveryService;
    private readonly ISquareRefundSettlementService? _squareRefundSettlementService;
    // Square 退款结算多数几小时内完成；后台例行刷新每 15 秒一拍，这里最多每 10 分钟真正查询一次。
    private static readonly TimeSpan RefundSettlementCheckInterval = TimeSpan.FromMinutes(10);
    private DateTimeOffset _lastRefundSettlementCheckAt = DateTimeOffset.MinValue;
    private readonly ICardRecoveryResultDialogService? _cardRecoveryResultDialogService;
    private readonly ILinklyFallbackPromptCoordinator? _linklyFallbackPromptCoordinator;
    private readonly ICashierSessionContext _cashierSessionContext;
    private readonly ICashierLoginService? _cashierLoginService;
    private readonly IOperationAuditLogger? _operationAuditLogger;
    private readonly IOperationAuthorizationService? _operationAuthorizationService;
    private readonly IPosRuntimeStatusApiClient? _runtimeStatusApiClient;
    private readonly CashierSessionRefreshService? _cashierSessionRefreshService;
    private readonly IRemoteMaintenanceService? _remoteMaintenanceService;
    private readonly IPaymentMethodSettingsService? _paymentMethodSettingsService;
    private readonly ICatalogSyncStatusService? _catalogSyncStatusService;
    private readonly Dispatcher? _uiDispatcher;
    private readonly ISharedHeldOrderCoordinator? _sharedHeldOrderCoordinator;
    private readonly ISharedHeldOrderApiClient? _sharedHeldOrderApiClient;
    private readonly ISharedHeldOrderRepository? _sharedHeldOrderRepository;
    private readonly ISharedHeldOrderPublicationWorker? _sharedHeldOrderPublicationWorker;
    private readonly bool _enforceCashierPermissions;
    private readonly PosTerminalWorkflowFactory _posTerminalWorkflowFactory;
    private readonly MainChildViewModelFactory _mainChildViewModelFactory;
    private readonly ScreenNavigator _screenNavigator;
    private readonly IWindowOwnerProvider? _windowOwnerProvider;
    private readonly Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? _checkForAppUpdateAsync;
    private Func<CashierSessionDto, Task>? _onCashierLoggedInForColorTheme;
    private readonly IAppUpdateChannelProvider? _appUpdateChannelProvider;
    private readonly ApiServerSettingsViewModel? _apiServerSettings;
    private readonly AttendanceQrPanelViewModel? _attendanceQrPanel;
    private readonly CustomerDisplayShellController _customerDisplayShellController;
    private readonly DeviceReregistrationCoordinator _deviceReregistrationCoordinator;
    private readonly CatalogStartupCoordinator _catalogStartupCoordinator;
    private readonly DispatcherTimer _clockTimer = new() { Interval = TimeSpan.FromSeconds(1) };
    private readonly DailyCloseAutoLogoutTracker _dailyCloseAutoLogout = new();
    /// <summary>凌晨重启检查间隔；首次检查推迟 1 分钟，等启动流程（本地库、设备授权）先就绪。</summary>
    private static readonly TimeSpan ScheduledRestartCheckInterval = TimeSpan.FromSeconds(30);
    private DateTimeOffset _nextScheduledRestartCheckUtc = DateTimeOffset.UtcNow.AddMinutes(1);
    private int _scheduledRestartCheckRunning;
    private Func<IPostDailyCloseRestartCoordinator?>? _restartCoordinatorProvider;
    /// <summary>营业时间的连通性检查 / 运行状态心跳间隔；夜间静默窗口内由 <see cref="BackgroundPollingSchedule"/> 降频。</summary>
    private static readonly TimeSpan ConnectivityNormalInterval = TimeSpan.FromSeconds(15);

    private readonly DispatcherTimer _connectivityTimer = new() { Interval = ConnectivityNormalInterval };
    /// <summary>促销规则定时刷新：每 4 个探测拍（营业时间约 60 秒；夜间探测本身已降频，随之放慢）拉取一次。</summary>
    internal const int PromotionRefreshTicksPerRound = 4;
    /// <summary>单轮促销刷新的总预算：挂在连通性探测里，网络异常时不能长时间占住它。</summary>
    private static readonly TimeSpan PromotionRefreshBudget = TimeSpan.FromSeconds(20);
    private int _promotionRefreshTicks;
    // 运行中的商品目录自动同步：默认关闭（测试直接构造时不触发），生产由 ConfigureCatalogAutoSync 按配置启用。
    private CatalogAutoSyncScheduler _catalogAutoSync = new(CatalogAutoSyncOptions.Disabled);
    private ShellAppUpdateInstallSafetyGuard? _catalogAutoSyncIdleGuard;
    // 进行中的自动同步任务（不会抛异常）；shutdown 令牌源要等它结束才释放，读写都在 _connectivityRefreshSync 下。
    private Task _catalogAutoSyncTask = Task.CompletedTask;
    private readonly DispatcherTimer _catalogDownloadHideTimer = new();
    private readonly CancellationTokenSource _shutdownCancellation = new();
    private readonly object _connectivityRefreshSync = new();
    // 运行状态上报每 15 秒一次：失败/恢复只在切换时记日志，定时器与关机路径可能并发，用独立锁保护。
    private readonly object _runtimeStatusLogSync = new();
    private bool _runtimeStatusFailing;
    private DateTimeOffset _runtimeStatusFailingSinceUtc;
    private int _runtimeStatusFailedAttempts;

    private bool _isApplyingCulture;
    private bool _schemaReady;
    private LocalOrder? _lastCompletedOrder;
    private LocalDeviceCache? _pendingDeviceRegistrationCache;
    private Task? _deviceRegistrationStoreLoadTask;
    private DeviceActivationRecoveryMode? _startupActivationRecoveryMode;
    private bool _startupActivationRecoveryIsUnreadable;
    private Task? _posPostShowStartupTask;
    private AppStartupOptions? _startupOptions;
    private int _disposed;
    private bool _startupCardRecoveryPendingAfterCashierLogin;
    private bool _shutdownLogoutRecorded;
    private bool _allowApiServerSwitchNavigation;
    private object? _apiServerSwitchFrozenScreen;
    private int _applicationExitStarted;
    private int _shutdownStarted;
    private long _languageSaveRequestVersion;
    private Task<bool>? _connectivityRefreshTask;
    private Task _shutdownCancellationTask = Task.CompletedTask;
    private Task _paymentShutdownCancellationTask = Task.CompletedTask;

    private SyncOrchestrator? _syncOrchestrator;
    private CardRecoveryPresenter? _cardRecoveryPresenter;
    private readonly MainReceiptCoordinator _receiptCoordinator;

    [ObservableProperty]
    private PosSessionState _session = new("HB POS", DefaultTestStoreCode, "Main Branch", "Terminal 04", "C001", "Alice", false, 0);

    public object? CurrentScreen
    {
        get => _screenNavigator.CurrentScreen;
        set
        {
            if (IsApiServerSwitching && !_allowApiServerSwitchNavigation)
            {
                return;
            }

            _screenNavigator.SetCurrentScreen(value);
        }
    }

    public PosTerminalViewModel? CachedPosTerminalScreen => _screenNavigator.CachedPosTerminalScreen;

    public PaymentViewModel? CachedCashPaymentScreen => _screenNavigator.CachedCashPaymentScreen;

    public SpecialProductsViewModel? CachedSpecialProductsScreen => _screenNavigator.CachedSpecialProductsScreen;

    public TransactionHistoryViewModel? CachedTransactionHistoryScreen => _screenNavigator.TransactionHistory;

    public SettingsViewModel? CachedSettingsScreen => _screenNavigator.Settings;

    public AppUpdateState AppUpdate { get; }

    public IOperationAuthorizationService? OperationAuthorization => _operationAuthorizationService;

    [ObservableProperty]
    private string _selectedCultureName = LocalizationService.DefaultCultureName;

    [ObservableProperty]
    private string _onlineStateText = string.Empty;

    public string PendingSyncText
    {
        get => _syncOrchestrator?.PendingSyncText ?? string.Empty;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.PendingSyncText = value;
                OnPropertyChanged();
            }
        }
    }

    [ObservableProperty]
    private string _statusMessage = string.Empty;

    /// <summary>登录弹窗里"输入框下方的错误条"文案；输入变化或登录成功时清空。</summary>
    [ObservableProperty]
    private string _loginErrorMessage = string.Empty;

    /// <summary>最近一次登录失败的稳定错误码；弹窗据此区分"连不上服务器"与"条码无效"。</summary>
    [ObservableProperty]
    private string _loginErrorCode = string.Empty;

    [ObservableProperty]
    private bool _isApiServerSwitching;

    [ObservableProperty]
    private string _currentTime = string.Empty;

    [ObservableProperty]
    private string _terminalInfo = string.Empty;

    [ObservableProperty]
    private string _storeInfo = string.Empty;

    [ObservableProperty]
    private string _cashierInfo = string.Empty;

    [ObservableProperty]
    private string _cashierBarcodeInput = string.Empty;

    [ObservableProperty]
    private string _versionStatusText = string.Empty;

    public string OrderSyncStatusText
    {
        get => _syncOrchestrator?.OrderSyncStatusText ?? string.Empty;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.OrderSyncStatusText = value;
                OnPropertyChanged();
            }
        }
    }

    public string SyncCenterDetailTitle
    {
        get => _syncOrchestrator?.SyncCenterDetailTitle ?? string.Empty;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.SyncCenterDetailTitle = value;
                OnPropertyChanged();
            }
        }
    }

    public string LastOrderSyncErrorText
    {
        get => _syncOrchestrator?.LastOrderSyncErrorText ?? string.Empty;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.LastOrderSyncErrorText = value;
                OnPropertyChanged();
            }
        }
    }

    public string LastAuditSyncErrorText
    {
        get => _syncOrchestrator?.LastAuditSyncErrorText ?? string.Empty;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.LastAuditSyncErrorText = value;
                OnPropertyChanged();
            }
        }
    }

    public bool IsSyncCenterExpanded
    {
        get => _syncOrchestrator?.IsSyncCenterExpanded ?? false;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.IsSyncCenterExpanded = value;
                OnPropertyChanged();
            }
        }
    }

    [ObservableProperty]
    private bool _isDeviceReregistrationDialogOpen;

    public bool IsCardRecoveryResultDialogOpen
    {
        get => _cardRecoveryPresenter?.IsCardRecoveryResultDialogOpen ?? false;
        set
        {
            if (_cardRecoveryPresenter is not null)
            {
                _cardRecoveryPresenter.IsCardRecoveryResultDialogOpen = value;
                OnPropertyChanged();
            }
        }
    }

    public CardRecoveryResultDialogViewModel? CardRecoveryResultDialog
    {
        get => _cardRecoveryPresenter?.CardRecoveryResultDialog;
        set
        {
            if (_cardRecoveryPresenter is not null)
            {
                _cardRecoveryPresenter.CardRecoveryResultDialog = value;
                OnPropertyChanged();
            }
        }
    }

    [ObservableProperty]
    private bool _isCustomerDisplayOpen;

    [ObservableProperty]
    private CustomerDisplayWindowMode _customerDisplayWindowMode = CustomerDisplayWindowMode.Closed;

    public int PendingUploadCount
    {
        get => _syncOrchestrator?.PendingUploadCount ?? 0;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.PendingUploadCount = value;
                OnPropertyChanged();
            }
        }
    }

    public int FailedUploadCount
    {
        get => _syncOrchestrator?.FailedUploadCount ?? 0;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.FailedUploadCount = value;
                OnPropertyChanged();
            }
        }
    }

    public int SyncingOrderCount
    {
        get => _syncOrchestrator?.SyncingOrderCount ?? 0;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.SyncingOrderCount = value;
                OnPropertyChanged();
            }
        }
    }

    [ObservableProperty]
    private bool _isCatalogDownloadProgressVisible;

    [ObservableProperty]
    private double _catalogDownloadProgressValue;

    [ObservableProperty]
    private string _catalogDownloadProgressText = string.Empty;

    [ObservableProperty]
    private string _catalogDownloadProgressDetailText = string.Empty;

    [ObservableProperty]
    private bool _isCatalogDownloadProgressFailed;

    public bool IsOrderSyncRetrying
    {
        get => _syncOrchestrator?.IsOrderSyncRetrying ?? false;
        set
        {
            if (_syncOrchestrator is not null)
            {
                _syncOrchestrator.IsOrderSyncRetrying = value;
                OnPropertyChanged();
            }
        }
    }


    public MainViewModel(
        IPosCoreServices core,
        IPosInfrastructureFacade infra,
        IPaymentTerminalFacade paymentTerminal,
        IPrintFacade print,
        IShellCultureService shellCultureService,
        IShellCatalogService shellCatalogService,
        ILocalCatalogRepository catalogRepository,
        IRemoteLookupRefreshService remoteLookupRefresh,
        ISpecialProductService specialProductService,
        IMainShellStartupService mainShellStartupService,
        ILocalOrderRepository orderRepository,
        IShellSyncCenterService shellSyncCenterService,
        ILocalizationService localization,
        ICustomerDisplayOrchestrator customerDisplayOrchestrator,
        IReceiptQueryService receiptQueryService,
        ICashPaymentWorkflowService cashPaymentWorkflowService,
        IDeviceRegistrationWorkflowService deviceRegistrationWorkflowService,
        ISpecialProductsWorkflowService specialProductsWorkflowService,
        PosTerminalWorkflowFactory posTerminalWorkflowFactory,
        ISuspendedOrderService? suspendedOrderService = null,
        IRemoteOrderHistoryService? remoteOrderHistoryService = null,
        IPromotionEvaluationService? promotionEvaluationService = null,
        IReceiptReturnsWorkflowService? receiptReturnsWorkflowService = null,
        IOrderUploadExecutionService? orderUploadExecutionService = null,
        IDailyCloseService? dailyCloseService = null,
        IDailyClosePrintService? dailyClosePrintService = null,
        ICashDrawerService? cashDrawerService = null,
        IInstallmentOrderService? installmentOrderService = null,
        ITestSalesDataResetService? testSalesDataResetService = null,
        IWindowOwnerProvider? windowOwnerProvider = null,
        AppUpdateState? appUpdateState = null,
        Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? checkForAppUpdateAsync = null,
        IAppUpdateChannelProvider? appUpdateChannelProvider = null,
        ICashierSessionContext? cashierSessionContext = null,
        ICashierLoginService? cashierLoginService = null,
        IPosRuntimeStatusApiClient? runtimeStatusApiClient = null,
        bool enforceCashierPermissions = false,
        IOperationAuditLogger? operationAuditLogger = null,
        ApiServerSettingsViewModel? apiServerSettings = null,
        IOperationAuthorizationService? operationAuthorizationService = null,
        ApiRuntimeEndpointState? runtimeEndpointState = null,
        AttendanceQrPanelViewModel? attendanceQrPanel = null,
        ILinklySettlementService? linklySettlementService = null,
        ILinklySettlementUploadQueueReader? linklySettlementUploadQueueReader = null,
        ILinklySettlementUploadExecutionService? linklySettlementUploadExecutionService = null,
        ISharedHeldOrderCoordinator? sharedHeldOrderCoordinator = null,
        ISharedHeldOrderApiClient? sharedHeldOrderApiClient = null,
        ISharedHeldOrderRepository? sharedHeldOrderRepository = null,
        ISharedHeldOrderPublicationWorker? sharedHeldOrderPublicationWorker = null,
        IStoreReceiptProfileApiClient? storeReceiptProfileApiClient = null,
        CashierSessionRefreshService? cashierSessionRefreshService = null,
        IRemoteMaintenanceService? remoteMaintenanceService = null,
        IPaymentMethodSettingsService? paymentMethodSettingsService = null,
        ICatalogSyncStatusService? catalogSyncStatusService = null,
        IReceiptProfileSyncService? receiptProfileSyncService = null,
        IMobileAppDownloadService? mobileAppDownloadService = null,
        IHeldOrderTodayCountService? heldOrderTodayCountService = null,
        ICashMovementService? cashMovementService = null,
        ICashMovementPrintService? cashMovementPrintService = null)
    {
        _core = core;
        _infra = infra;
        _paymentTerminal = paymentTerminal;
        _print = print;
        _priceIndex = core.PriceIndex;
        _cart = core.Cart;
        _checkout = core.Checkout;
        _schema = core.Schema;
        _shellCultureService = shellCultureService;
        _shellCatalogService = shellCatalogService;
        _catalogRepository = catalogRepository;
        _remoteLookupRefresh = remoteLookupRefresh;
        _specialProductService = specialProductService;
        _connectivityApiClient = infra.ConnectivityApiClient;
        _mainShellStartupService = mainShellStartupService;
        _orderRepository = orderRepository;
        _shellSyncCenterService = shellSyncCenterService;
        _orderUploadExecutionService = orderUploadExecutionService ?? NoopOrderUploadExecutionService.Instance;
        _localization = localization;
        _customerDisplayOrchestrator = customerDisplayOrchestrator;
        _rawScannerService = infra.RawScannerService;
        _userFeedbackService = infra.UserFeedbackService ?? NoopUserFeedbackService.Instance;
        _receiptQueryService = receiptQueryService;
        _receiptPrintService = print.ReceiptPrintService ?? new NoopReceiptPrintService(_localization);
        _receiptPrinterSettingsStore = print.ReceiptPrinterSettingsStore;
        _receiptTextFormatter = print.ReceiptTextFormatter ?? new ReceiptTextFormatter();
        _storeReceiptProfileApiClient = storeReceiptProfileApiClient;
        _receiptProfileSyncService = receiptProfileSyncService;
        _mobileAppDownloadService = mobileAppDownloadService;
        _heldOrderTodayCountService = heldOrderTodayCountService;
        _cashMovementService = cashMovementService;
        _cashMovementPrintService = cashMovementPrintService;
        _linklyBankReceiptPrinter = print.LinklyBankReceiptPrinter;
        _installmentOrderService = installmentOrderService ?? NoopInstallmentOrderService.Instance;
        _suspendedOrderService = suspendedOrderService;
        _remoteOrderHistoryService = remoteOrderHistoryService;
        _cashPaymentWorkflowService = cashPaymentWorkflowService;
        _voucherApiClient = paymentTerminal.VoucherApiClient;
        _cardTerminalClient = paymentTerminal.CardTerminalClient;
        _cardTerminalSetupService = paymentTerminal.CardTerminalSetupService;
        _deviceRegistrationWorkflowService = deviceRegistrationWorkflowService;
        _specialProductsWorkflowService = specialProductsWorkflowService;
        _promotionEvaluationService = promotionEvaluationService;
        _receiptReturnsWorkflowService = receiptReturnsWorkflowService ?? new ReceiptReturnsWorkflowService(
            _receiptQueryService,
            _orderRepository,
            _remoteOrderHistoryService,
            _priceIndex,
            _cart,
            _localization);
        _dailyCloseService = dailyCloseService ?? NoopDailyCloseService.Instance;
        _dailyClosePrintService = dailyClosePrintService ?? NoopDailyClosePrintService.Instance;
        _linklySettlementService = linklySettlementService;
        _cashDrawerService = cashDrawerService ?? new NoopCashDrawerService(_localization);
        _applicationExitService = infra.ApplicationExitService ?? new WpfApplicationExitService();
        _confirmationDialogService = infra.ConfirmationDialogService ?? new WpfConfirmationDialogService(_localization);
        ConfirmationDialog = _confirmationDialogService as IConfirmationDialogPresenter ??
            throw new InvalidOperationException("The confirmation dialog service must expose its presenter.");
        _testSalesDataResetService = testSalesDataResetService;
        _linklyTerminalDialogPresenter = paymentTerminal.LinklyTerminalDialogPresenter;
        _cardPaymentRecoveryService = paymentTerminal.CardPaymentRecoveryService;
        _squareRefundSettlementService = paymentTerminal.SquareRefundSettlementService;
        _cardRecoveryResultDialogService = paymentTerminal.CardRecoveryResultDialogService;
        _linklyFallbackPromptCoordinator = paymentTerminal.LinklyFallbackPromptCoordinator;
        _cashierSessionContext = cashierSessionContext ?? new CashierSessionContext();
        _cashierLoginService = cashierLoginService;
        _operationAuditLogger = operationAuditLogger;
        _operationAuthorizationService = operationAuthorizationService;
        _sharedHeldOrderCoordinator = sharedHeldOrderCoordinator;
        _sharedHeldOrderApiClient = sharedHeldOrderApiClient;
        _sharedHeldOrderRepository = sharedHeldOrderRepository;
        _sharedHeldOrderPublicationWorker = sharedHeldOrderPublicationWorker;
        if (runtimeEndpointState is not null && Application.Current is not null)
        {
            ProductThumbnailImageSourceConverter.ConfigureApiBaseAddressProvider(
                () => runtimeEndpointState.CurrentAddress);
        }
        _runtimeStatusApiClient = runtimeStatusApiClient;
        _cashierSessionRefreshService = cashierSessionRefreshService;
        _remoteMaintenanceService = remoteMaintenanceService;
        _paymentMethodSettingsService = paymentMethodSettingsService;
        _catalogSyncStatusService = catalogSyncStatusService;
        var applicationDispatcher = Application.Current?.Dispatcher;
        // 主界面只绑定到构造它的 WPF Dispatcher，避免之后误用其他测试或退出流程遗留的全局 Application。
        _uiDispatcher = applicationDispatcher?.CheckAccess() == true
            ? applicationDispatcher
            : null;
        _enforceCashierPermissions = enforceCashierPermissions;
        _windowOwnerProvider = windowOwnerProvider;
        AppUpdate = appUpdateState ?? new AppUpdateState();
        _checkForAppUpdateAsync = checkForAppUpdateAsync;
        _appUpdateChannelProvider = appUpdateChannelProvider;
        _apiServerSettings = apiServerSettings;
        _attendanceQrPanel = attendanceQrPanel;
        _posTerminalWorkflowFactory = posTerminalWorkflowFactory;
        _mainChildViewModelFactory = CreateMainChildViewModelFactory();
        _mainChildViewModelFactory.RequestAutoLogoutAfterDailyClose = ScheduleAutoLogoutAfterDailyClose;

        _cardRecoveryPresenter = CreateCardRecoveryPresenter();

        _syncOrchestrator = CreateSyncOrchestrator(
            linklySettlementUploadQueueReader,
            linklySettlementUploadExecutionService);

        _screenNavigator = CreateScreenNavigator();
        _screenNavigator.RefreshCardRecoveryCountAsync = RefreshCardRecoveryCountAsync;

        if (_operationAuthorizationService is not null)
        {
            // 关键逻辑：授权遮罩拥有独立扫码页，避免授权条码落入当前业务页面。
            _operationAuthorizationService.PropertyChanged += OnOperationAuthorizationPropertyChanged;
            _rawScannerService.Subscribe(
                _operationAuthorizationService.ScannerPageId,
                OnOperationAuthorizationBarcodeScanned);
        }

        if (_cashierLoginService is not null)
        {
            // 关键逻辑：登录弹窗拥有独立扫码页，Raw Input 扫码直接走收银员登录，不再先绕到商品查询。
            _rawScannerService.Subscribe(CashierLoginScannerPageId, OnCashierLoginBarcodeScanned);
        }

        _screenNavigator.PaymentSuccess = _mainChildViewModelFactory.CreatePaymentSuccessViewModel();
        PaymentSuccess.NewTransactionRequested += OnPaymentSuccessNewTransactionRequested;
        PaymentSuccess.PrintReceiptRequested += OnPaymentSuccessPrintReceiptRequested;

        _receiptCoordinator = new MainReceiptCoordinator(
            _receiptPrintService,
            _cashDrawerService,
            _localization,
            msg => StatusMessage = msg ?? string.Empty);

        _customerDisplayShellController = new CustomerDisplayShellController(
            _customerDisplayOrchestrator,
            _localization,
            () => CustomerDisplay,
            () => Session,
            () => _cart,
            mode => CustomerDisplayWindowMode = mode,
            () => CustomerDisplayWindowMode,
            msg => StatusMessage = msg ?? string.Empty);

        _deviceReregistrationCoordinator = new DeviceReregistrationCoordinator(
            _mainShellStartupService,
            _localization,
            _shellSyncCenterService,
            _cart,
            snapshot => ApplySyncCenterSnapshot(snapshot),
            msg => StatusMessage = msg ?? string.Empty,
            () => _startupOptions?.PreviewMode == true,
            HasUnresolvedCardAttemptsAsync);

        _catalogStartupCoordinator = new CatalogStartupCoordinator(
            _shellCatalogService,
            _catalogRepository,
            _localization,
            msg => StatusMessage = msg ?? string.Empty);

        ShowPosCommand = _screenNavigator.ShowPosCommand;
        ShowCashPaymentCommand = _screenNavigator.ShowCashPaymentCommand;
        ShowReturnsCommand = _screenNavigator.ShowReturnsCommand;
        ShowPaymentSuccessCommand = _screenNavigator.ShowPaymentSuccessCommand;
        ShowHistoryCommand = _screenNavigator.ShowHistoryCommand;
        ShowDailyCloseCommand = _screenNavigator.ShowDailyCloseCommand;
        ShowCustomerDisplayCommand = _screenNavigator.ShowCustomerDisplayCommand;
        ShowSettingsCommand = _screenNavigator.ShowSettingsCommand;
        ToggleSyncCenterCommand = _syncOrchestrator.ToggleSyncCenterCommand;
        RetrySyncOrderCommand = _syncOrchestrator.RetrySyncOrderCommand;
        RetryAllSyncOrdersCommand = _syncOrchestrator.RetryAllSyncOrdersCommand;
        ToggleCustomerDisplayWindowCommand = new AsyncRelayCommand(ToggleCustomerDisplayWindowAsync);
        CloseCustomerDisplayWindowCommand = new AsyncRelayCommand(CloseCustomerDisplayWindowFromCommandAsync);
        ShowCustomerDisplayNormalCommand = new AsyncRelayCommand(() => SetCustomerDisplayWindowModeFromCommandAsync(CustomerDisplayWindowMode.Normal));
        ShowCustomerDisplayFullscreenCommand = new AsyncRelayCommand(() => SetCustomerDisplayWindowModeFromCommandAsync(CustomerDisplayWindowMode.Fullscreen));
        SwapCustomerDisplayScreensCommand = new AsyncRelayCommand(SwapCustomerDisplayScreensAsync);
        ToggleCultureCommand = new AsyncRelayCommand(
            ToggleCultureAsync,
            AsyncRelayCommandOptions.AllowConcurrentExecutions);
        ResetScannerBindingCommand = new AsyncRelayCommand(ResetScannerBindingAsync);
        LoginCashierCommand = new AsyncRelayCommand(LoginCashierFromInputAsync, CanLoginCashierFromInput);
        ExitApplicationCommand = new AsyncRelayCommand(ExitApplicationAsync);
        RetryConnectionCommand = new AsyncRelayCommand(RetryConnectionAsync);
        CloseCardRecoveryResultDialogCommand = _cardRecoveryPresenter.CloseCardRecoveryResultDialogCommand;
        PrintRecoveredReceiptCommand = _cardRecoveryPresenter.PrintRecoveredReceiptCommand;
        RetryActiveSessionRecoveryCommand = _cardRecoveryPresenter.RetryActiveSessionRecoveryCommand;
        ResolveCardRefundCommand = _cardRecoveryPresenter.ResolveCardRefundCommand;
        ResolveCardPaymentCommand = _cardRecoveryPresenter.ResolveCardPaymentCommand;

        _cart.CartChanged += OnCartChanged;
        AppUpdate.IsTransactionInProgress = !_cart.IsEmpty;
        _localization.CultureChanged += OnCultureChanged;
        _customerDisplayOrchestrator.Closed += OnCustomerDisplayClosed;
        _customerDisplayOrchestrator.FullscreenRequested += OnCustomerDisplayFullscreenRequested;
        _customerDisplayOrchestrator.SwapScreensRequested += OnCustomerDisplaySwapScreensRequested;
        _clockTimer.Tick += OnClockTimerTick;
        _connectivityTimer.Tick += OnConnectivityTimerTick;
        _catalogDownloadHideTimer.Tick += OnCatalogDownloadHideTimerTick;
        if (_cashierSessionRefreshService is not null)
        {
            _cashierSessionRefreshService.SessionRejected += OnCashierSessionRejected;
        }
        RefreshLocalizedShell(resetStatus: true);
    }

    private MainChildViewModelFactory CreateMainChildViewModelFactory() =>
        new(
            _deviceRegistrationWorkflowService,
            _receiptQueryService,
            _suspendedOrderService,
            _remoteOrderHistoryService,
            _receiptTextFormatter,
            _receiptPrinterSettingsStore,
            _installmentOrderService,
            _localization,
            _cardTerminalClient,
            _priceIndex,
            _cart,
            _catalogRepository,
            _specialProductService,
            _specialProductsWorkflowService,
            _receiptReturnsWorkflowService,
            _cashPaymentWorkflowService,
            _cardTerminalSetupService,
            _rawScannerService,
            _dailyCloseService,
            _dailyClosePrintService,
            _userFeedbackService,
            _promotionEvaluationService,
            _receiptPrintService,
            _cardRecoveryResultDialogService,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _checkForAppUpdateAsync,
            _appUpdateChannelProvider,
             _operationAuditLogger,
             // 中文说明：组合根只转交 DI 单例，确保注册页与设置页共享同一份重启状态。
             apiServerSettings: _apiServerSettings,
             // 中文说明：主壳与全部子页面共享同一个单次操作授权服务，授权不会变成新的登录会话。
             operationAuthorizationService: _operationAuthorizationService,
             orderUploadExecutionService: _orderUploadExecutionService,
             linklySettlementService: _linklySettlementService,
             sharedHeldOrderCoordinator: _sharedHeldOrderCoordinator,
             sharedHeldOrderApiClient: _sharedHeldOrderApiClient,
             sharedHeldOrderRepository: _sharedHeldOrderRepository,
             sharedHeldOrderPublicationWorker: _sharedHeldOrderPublicationWorker,
             storeReceiptProfileApiClient: _storeReceiptProfileApiClient,
             remoteMaintenanceService: _remoteMaintenanceService,
             paymentMethodSettingsService: _paymentMethodSettingsService,
             catalogSyncStatusService: _catalogSyncStatusService,
             receiptProfileSyncService: _receiptProfileSyncService,
             mobileAppDownloadService: _mobileAppDownloadService,
             heldOrderTodayCountService: _heldOrderTodayCountService,
             cashMovementService: _cashMovementService,
             cashMovementPrintService: _cashMovementPrintService);

    private CardRecoveryPresenter CreateCardRecoveryPresenter() =>
        new(
            _cardPaymentRecoveryService,
            _cardRecoveryResultDialogService,
            _receiptQueryService,
            _receiptPrinterSettingsStore,
            _receiptTextFormatter,
            _localization,
            _linklyFallbackPromptCoordinator,
            _linklyBankReceiptPrinter,
            _mainChildViewModelFactory,
            _cart,
            setStatusMessage: msg => StatusMessage = msg ?? string.Empty,
            setPaymentRecoveryBlocked: (blocked, message) =>
                CashPayment?.SetCurrentCardRecoveryRequired(blocked, message),
            getOwner: () => CurrentOwner,
            navigateToPaymentOnDraft: () =>
            {
                ExecuteCardRecoveryPresenterUiStep(
                    "prepare-cached-payment",
                    _screenNavigator.PrepareCachedCashPaymentScreen);
                // PrepareForEntry 是 durable handoff 的核心步骤；失败必须交给 presenter 保留 owner 与恢复锁。
                CashPayment?.PrepareForEntry(Session);
                ExecuteCardRecoveryPresenterUiStep(
                    "navigate-payment",
                    () => CurrentScreen = CashPayment);
                return Task.CompletedTask;
            },
            getSession: () => Session,
            setSession: value => ExecuteCardRecoveryPresenterUiStep(
                "apply-session",
                () => Session = value),
            onCardRecoveryOrderCompleted: order =>
            {
                _lastCompletedOrder = order;
                // 中文注释：恢复完成的是另一单，不能沿用上一单的收尾告警。
                PaymentSuccess.HasPostCommitWarning = false;
                PaymentSuccess.LoadFromOrder(order);
                _screenNavigator.ShowCompletedSaleOnPos();
                // 真实恢复订单完成后仅在首次进入成功页时播放一次结账成功音。
                _userFeedbackService.Play(UserFeedbackCue.Checkout);
                PosTerminal?.RefreshCart();
                CashPayment?.RefreshCart();
            },
            onCardRecoveryDraftRestored: (restoredTenders, restoredStatusMessage) =>
            {
                PosTerminal?.RefreshCart();
                if (restoredTenders is { Count: > 0 })
                {
                    CashPayment?.RestoreRecoveredPaymentTenders(restoredTenders, restoredStatusMessage);
                    return;
                }

                CashPayment?.RefreshCart();
            },
            tryApplyCardRecoveryDraft: (requiresAlternativeRefundMethod, restoredTenders, restoredStatusMessage) =>
            {
                PosTerminal?.RefreshCart();
                return CashPayment?.TryApplyRecoveredPaymentProjection(
                    requiresAlternativeRefundMethod,
                    restoredTenders,
                    restoredStatusMessage) ?? false;
            },
            completeRecoveredDraftHandoffAsync: (attemptKey, cancellationToken) =>
                _cardPaymentRecoveryService is CardPaymentRecoveryCoordinator coordinator
                    ? coordinator.CompleteDraftHandoffAsync(attemptKey, _cart, cancellationToken)
                    : Task.FromResult(false),
            refreshPendingSyncAsync: () => RefreshPendingSyncAsync(),
            printReceiptAsync: (receipt, reason) => PrintReceiptWithShellPermissionAsync(receipt, reason),
            canPrintReceipt: () => IsShellPermissionAllowed(Permissions.PosTerminal.Receipt.PrintLast),
            notifyShowCashPaymentCanExecuteChanged: () => ShowCashPaymentCommand!.NotifyCanExecuteChanged(),
            notifyPrintRecoveredReceiptCanExecuteChanged: () => PrintRecoveredReceiptCommand!.NotifyCanExecuteChanged(),
            notifyPropertyChanged: name => OnPropertyChanged(name),
            operationAuthorizationService: _operationAuthorizationService,
            operationAuditLogger: _operationAuditLogger,
            requirePermission: TryRequireShellPermission,
            setAlternativeRefundMethodRequired: required => CashPayment?.SetAlternativeRefundMethodRequired(required));

    private static void ExecuteCardRecoveryPresenterUiStep(string stage, Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // MainViewModel 的 setter 会先提交 backing state 再通知；订阅者失败不能撤销已提交的恢复交接。
            try
            {
                ConsoleLog.WriteError(
                    "CardRecovery",
                    $"recovery presenter UI step failed stage={stage}",
                    exception: ex);
            }
            catch (Exception logException) when (
                logException is not OutOfMemoryException and not StackOverflowException)
            {
                // 诊断外围失败不能覆盖恢复交接结果。
            }
        }
    }

    private SyncOrchestrator CreateSyncOrchestrator(
        ILinklySettlementUploadQueueReader? linklySettlementUploadQueueReader,
        ILinklySettlementUploadExecutionService? linklySettlementUploadExecutionService) =>
        new(
            _shellSyncCenterService,
            _orderUploadExecutionService,
            _localization,
            setStatusMessage: msg => StatusMessage = msg ?? string.Empty,
            onPendingSyncCountChanged: count => Session = Session with { PendingSyncCount = count },
            getPendingSyncCount: () => Session.PendingSyncCount,
            refreshShell: () => RefreshLocalizedShell(),
            notifyPropertyChanged: name => OnPropertyChanged(name),
            linklySettlementUploadQueueReader: linklySettlementUploadQueueReader,
            linklySettlementUploadExecutionService: linklySettlementUploadExecutionService);

    internal void ConfigureAuditSyncCenter(
        ClientLogOutboxStore logOutboxStore,
        OperationAuditUploadService operationAuditUploadService,
        DeviceAuthorizationState deviceAuthorizationState)
    {
        _syncOrchestrator?.ConfigureAudit(logOutboxStore, operationAuditUploadService, deviceAuthorizationState);
    }

    /// <summary>配置日结后「凌晨自动重启」协调器（见 <see cref="MainChildViewModelFactory.RestartCoordinatorProvider"/>），主界面时钟也用它检查是否到点。</summary>
    internal void ConfigureRestartPrompt(
        Func<IPostDailyCloseRestartCoordinator?> coordinatorProvider,
        ISystemRestartSettingsStore? settingsStore = null)
    {
        _restartCoordinatorProvider = coordinatorProvider;
        _mainChildViewModelFactory.RestartCoordinatorProvider = coordinatorProvider;
        _mainChildViewModelFactory.SystemRestartSettingsStore = settingsStore;
    }

    /// <summary>配置设置页「扫码枪灵敏度」的存储（见 <see cref="MainChildViewModelFactory.ScannerSettingsStore"/>）。</summary>
    internal void ConfigureScannerSettings(IScannerSettingsStore? settingsStore)
    {
        _mainChildViewModelFactory.ScannerSettingsStore = settingsStore;
    }

    /// <summary>配置设置页「Zeller」分页用的协调器（见 <see cref="MainChildViewModelFactory.ZellerSettingsCoordinator"/>）。</summary>
    internal void ConfigureZellerSettings(Services.Zeller.ZellerSettingsCoordinator? coordinator)
    {
        _mainChildViewModelFactory.ZellerSettingsCoordinator = coordinator;
    }

    /// <summary>
    /// 配置总部下发的收银端设置（业务开关）：联网探测结果告诉它（在线锁定 / 离线解锁）、搭探测节拍同步，
    /// 并立刻读一遍本机缓存——离线启动时没有探测成功的那一拍，钱箱面板等也要按上次下发的值显示。
    /// </summary>
    internal void ConfigurePosSettings(IPosSettingsService? service)
    {
        if (_posSettingsService is not null)
        {
            _posSettingsService.Changed -= OnPosSettingsChangedForCustomerDisplay;
        }

        _posSettingsService = service;
        _mainChildViewModelFactory.PosSettingsService = service;
        if (service is null)
        {
            return;
        }

        // 总部下发（或离线修改）了客显广告开关后，已打开的客显要立即跟着变，不用等下一次 5 分钟刷新。
        service.Changed += OnPosSettingsChangedForCustomerDisplay;
        _ = RefreshPosSettingsAtStartupAsync(service);
    }

    // 设置变化事件来自线程池（同步轮询线程）：客显的购物车与广告集合只能在 UI 线程改，先切回去再处理。
    private void OnPosSettingsChangedForCustomerDisplay(object? sender, EventArgs e)
    {
        var dispatcher = _uiDispatcher;
        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            _ = dispatcher.InvokeAsync(ApplyCustomerDisplayAdvertisementsSetting, DispatcherPriority.Background);
            return;
        }

        ApplyCustomerDisplayAdvertisementsSetting();
    }

    private void ApplyCustomerDisplayAdvertisementsSetting()
    {
        if (IsLifetimeEnding)
        {
            return;
        }

        try
        {
            // 以设置视图里的实际生效值为准；还没有视图（启动早期）时退回偏好里的值。
            var enabled = _posSettingsService?.Current.Find(PosSettingKeys.CustomerDisplayAdvertisements)?.Value
                ?? _customerDisplayShellController.AdvertisementsEnabled;
            if (_customerDisplayAdvertisementsApplied == enabled)
            {
                return;
            }

            _customerDisplayAdvertisementsApplied = enabled;
            _customerDisplayShellController.ApplyAdvertisementsSetting();
        }
        catch (Exception ex)
        {
            // 设置事件不能让异常逃逸到 WPF Dispatcher，否则整个 POS 会退出；广告没刷新最多等下一次定时刷新。
            ConsoleLog.WriteError("CustomerDisplay", "应用客显广告开关失败。", exception: ex);
        }
    }

    private static async Task RefreshPosSettingsAtStartupAsync(IPosSettingsService service)
    {
        try
        {
            await service.RefreshAsync(CancellationToken.None);
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("PosSettings", $"startup refresh failed error={ex.GetType().Name}");
        }
    }

    /// <summary>收银员登录成功后切换到其个人配色（没有偏好时由回调弹首次选择窗）；未配置时保持本机配色。</summary>
    internal void ConfigureCashierColorTheme(Func<CashierSessionDto, Task>? onCashierLoggedIn)
    {
        _onCashierLoggedInForColorTheme = onCashierLoggedIn;
    }

    /// <summary>启用运行中的商品目录自动同步；须在启动流程之前调用，间隔为 0 表示关闭。</summary>
    internal void ConfigureCatalogAutoSync(CatalogAutoSyncOptions options)
    {
        _catalogAutoSync = new CatalogAutoSyncScheduler(options);
        ConsoleLog.Write(
            "CatalogSync",
            $"auto sync configured enabled={options.IsEnabled} intervalMinutes={options.Interval.TotalMinutes.ToString(System.Globalization.CultureInfo.InvariantCulture)}");
    }

    private ScreenNavigator CreateScreenNavigator() =>
        new(
            _mainChildViewModelFactory,
            _cart,
            _localization,
            _suspendedOrderService,
            _cardTerminalSetupService,
            _testSalesDataResetService,
            _confirmationDialogService,
            _customerDisplayOrchestrator,
            _linklyFallbackPromptCoordinator,
            _cardPaymentRecoveryService,
            HandleCardRecoveryCenterResultAsync,
            SyncCatalogAndReloadAsync,
            ResetCatalogAndReloadAsync,
            _checkForAppUpdateAsync,
            BeginDeviceReregistrationAsync,
            () => _cardRecoveryPresenter!.RecoverActiveCardPaymentSessionFromPaymentAsync(),
            OnInstallmentOrderCreatedAsync,
            setScreen: OnScreenChanged,
            onPaymentCreated: vm =>
            {
                vm.PaymentCompleted += OnPaymentCompleted;
                vm.PropertyChanged += OnCashPaymentPropertyChanged;
                var cardRecoveryPresenter = _cardRecoveryPresenter!;
                vm.ConfigureCardPaymentHandoff(
                    cardRecoveryPresenter.PrepareCardPaymentHandoffAsync,
                    async (candidate, request) =>
                    {
                        var handedOff = await cardRecoveryPresenter.HandoffCardPaymentAsync(candidate, request);
                        if (handedOff)
                        {
                            await RefreshCardRecoveryCountAsync();
                        }

                        return handedOff;
                    },
                    () => _ = _screenNavigator.ShowCardRecoveryCenterAsync());
            },
            onPaymentDisposed: vm =>
            {
                vm.PaymentCompleted -= OnPaymentCompleted;
                vm.PropertyChanged -= OnCashPaymentPropertyChanged;
            },
            printSelectedHistoryReceiptAsync: vm => PrintSelectedHistoryReceiptAsync(vm),
            setStatusMessage: msg => StatusMessage = msg,
            getLastCompletedOrder: () => _lastCompletedOrder,
            setLastCompletedOrder: value => _lastCompletedOrder = value,
            printInstallmentRefundVouchersAsync: PrintInstallmentRefundVouchersAfterCancelAsync,
            printInstallmentReceiptAsync: PrintInstallmentReceiptAutomaticallyAsync);

    public PosTerminalViewModel? PosTerminal
    {
        get => _screenNavigator.PosTerminal;
        set => _screenNavigator.PosTerminal = value;
    }

    public SpecialProductsViewModel? SpecialProducts
    {
        get => _screenNavigator.SpecialProducts;
        set => _screenNavigator.SpecialProducts = value;
    }

    public PaymentViewModel? CashPayment
    {
        get => _screenNavigator.CashPayment;
        set => _screenNavigator.CashPayment = value;
    }

    public InstallmentCenterViewModel? InstallmentCenter
    {
        get => _screenNavigator.InstallmentCenter;
        set => _screenNavigator.InstallmentCenter = value;
    }

    public InstallmentCreateViewModel? InstallmentCreate
    {
        get => _screenNavigator.InstallmentCreate;
        set => _screenNavigator.InstallmentCreate = value;
    }

    public ReceiptReturnsViewModel? ReceiptReturns
    {
        get => _screenNavigator.ReceiptReturns;
        set => _screenNavigator.ReceiptReturns = value;
    }

    public PaymentSuccessViewModel PaymentSuccess
    {
        get => _screenNavigator.PaymentSuccess;
    }

    public TransactionHistoryViewModel? TransactionHistory
    {
        get => _screenNavigator.TransactionHistory;
        set => _screenNavigator.TransactionHistory = value;
    }

    public DailyCloseViewModel? DailyClose
    {
        get => _screenNavigator.DailyClose;
        set => _screenNavigator.DailyClose = value;
    }

    public CustomerDisplayViewModel CustomerDisplay => _screenNavigator.CustomerDisplay;

    private DeviceRegistrationViewModel? _deviceRegistration;

    public DeviceRegistrationViewModel? DeviceRegistration
    {
        get => _deviceRegistration;
        private set
        {
            if (ReferenceEquals(_deviceRegistration, value))
            {
                return;
            }

            var previous = _deviceRegistration;
            if (SetProperty(ref _deviceRegistration, value))
            {
                // 设备注册页会订阅本地化并保留审批轮询，替换或关闭时必须立即释放旧实例。
                previous?.Dispose();
            }
        }
    }

    public SettingsViewModel? Settings => _screenNavigator.Settings;

    public ApiServerSettingsViewModel? ApiServerSettings => _apiServerSettings;

    public ILinklyTerminalDialogPresenter? LinklyTerminalDialog => _linklyTerminalDialogPresenter;

    public IConfirmationDialogPresenter ConfirmationDialog { get; }

    public bool IsPosTerminalScreenActive => ReferenceEquals(CurrentScreen, CachedPosTerminalScreen);

    public bool IsCashPaymentScreenActive => ReferenceEquals(CurrentScreen, CachedCashPaymentScreen);

    public bool IsSpecialProductsScreenActive => ReferenceEquals(CurrentScreen, CachedSpecialProductsScreen);

    public bool IsTransactionHistoryScreenActive => ReferenceEquals(CurrentScreen, CachedTransactionHistoryScreen);

    public bool IsSettingsScreenActive => ReferenceEquals(CurrentScreen, CachedSettingsScreen);

    public bool IsFallbackScreenActive => CurrentScreen is not null &&
        !IsPosTerminalScreenActive &&
        !IsCashPaymentScreenActive &&
        !IsSpecialProductsScreenActive &&
        !IsTransactionHistoryScreenActive &&
        !IsSettingsScreenActive;

    /// <summary>
    /// 登录框左栏「员工打卡」卡片用：与收银页侧栏共用同一个考勤面板实例。
    /// 面板在程序启动时就已开始出码 / 登记，不依赖收银员会话，所以登录前也能显示。
    /// </summary>
    public AttendanceQrPanelViewModel? AttendanceQrPanel => _attendanceQrPanel;

    public bool HasAttendanceQrPanel => _attendanceQrPanel is not null;

    public bool IsCashierLoginOverlayOpen =>
        CurrentScreen is not null &&
        !ReferenceEquals(CurrentScreen, DeviceRegistration) &&
        !IsDeviceReregistrationDialogOpen &&
        Session.CashierSession is null;

    public string ActivePageTitleText => GetActivePageTitleText();

    // 标题栏副屏按钮上的状态文字：随客显窗口模式与界面语言刷新。
    public string CustomerDisplayStateText => _localization.T(CustomerDisplayWindowMode switch
    {
        CustomerDisplayWindowMode.Normal => "shell.customerDisplayState.normal",
        CustomerDisplayWindowMode.Fullscreen => "shell.customerDisplayState.fullscreen",
        _ => "shell.customerDisplayState.closed"
    });

    private static readonly ObservableCollection<SyncQueueListItem> _emptySyncOrders = [];
    private static readonly ObservableCollection<OperationAuditQueueListItem> _emptyAuditLogs = [];

    public ObservableCollection<SyncQueueListItem> SyncCenterOrders => _syncOrchestrator?.SyncCenterOrders ?? _emptySyncOrders;

    public ObservableCollection<OperationAuditQueueListItem> SyncCenterAuditLogs => _syncOrchestrator?.SyncCenterAuditLogs ?? _emptyAuditLogs;

    public IRelayCommand ShowPosCommand { get; }

    public IRelayCommand CloseCardRecoveryResultDialogCommand { get; }

    public IAsyncRelayCommand PrintRecoveredReceiptCommand { get; }

    public IRelayCommand RetryActiveSessionRecoveryCommand { get; }

    public IAsyncRelayCommand<CardRefundSupervisorDecision> ResolveCardRefundCommand { get; }

    public IAsyncRelayCommand<CardPaymentSupervisorDecision> ResolveCardPaymentCommand { get; }

    public IRelayCommand ShowCashPaymentCommand { get; }

    public IRelayCommand ShowReturnsCommand { get; }

    public IAsyncRelayCommand ShowPaymentSuccessCommand { get; }

    public IAsyncRelayCommand ShowHistoryCommand { get; }

    public IAsyncRelayCommand ShowDailyCloseCommand { get; }

    public IRelayCommand ShowCustomerDisplayCommand { get; }

    public IAsyncRelayCommand ShowSettingsCommand { get; }

    public IAsyncRelayCommand ToggleSyncCenterCommand { get; }

    public IAsyncRelayCommand<SyncQueueListItem?> RetrySyncOrderCommand { get; }

    public IAsyncRelayCommand RetryAllSyncOrdersCommand { get; }

    public IAsyncRelayCommand RetrySelectedSyncOrdersCommand => _syncOrchestrator!.RetrySelectedSyncOrdersCommand;

    public IRelayCommand SelectAllSyncOrdersCommand => _syncOrchestrator!.SelectAllSyncOrdersCommand;

    public IAsyncRelayCommand RetrySelectedAuditLogsCommand => _syncOrchestrator!.RetrySelectedAuditLogsCommand;

    public IRelayCommand SelectAllAuditLogsCommand => _syncOrchestrator!.SelectAllAuditLogsCommand;

    public IAsyncRelayCommand ToggleCustomerDisplayWindowCommand { get; }

    public IAsyncRelayCommand CloseCustomerDisplayWindowCommand { get; }

    public IAsyncRelayCommand ShowCustomerDisplayNormalCommand { get; }

    public IAsyncRelayCommand ShowCustomerDisplayFullscreenCommand { get; }

    public IAsyncRelayCommand SwapCustomerDisplayScreensCommand { get; }

    public IAsyncRelayCommand ToggleCultureCommand { get; }

    public IAsyncRelayCommand ResetScannerBindingCommand { get; }

    public IAsyncRelayCommand LoginCashierCommand { get; }

    /// <summary>登录弹窗里的「Retry」：立即重新探测与服务器的连接，不用等 15 秒的定时探测。</summary>
    public IAsyncRelayCommand RetryConnectionCommand { get; }

    public bool HasLoginError => !string.IsNullOrEmpty(LoginErrorMessage);

    public bool IsLoginServiceUnavailable =>
        string.Equals(LoginErrorCode, "CASHIER_LOGIN_API_UNAVAILABLE", StringComparison.Ordinal);

    public bool IsConnectionOnline => Session.IsOnline;

    /// <summary>登录弹窗左栏状态条：online / offline / unreachable（刚刚登录时确认连不上服务器）。</summary>
    public string LoginConnectionState =>
        IsLoginServiceUnavailable ? "unreachable" : Session.IsOnline ? "online" : "offline";

    public string LoginConnectionTitleText => LoginConnectionState switch
    {
        "unreachable" => _localization.T("shell.cashierLogin.connection.unreachable.title"),
        "online" => _localization.T("Online"),
        _ => _localization.T(Session.LinkState.ToStatusTextKey())
    };

    public string LoginConnectionDetailText => _localization.T(LoginConnectionState switch
    {
        "unreachable" => "shell.cashierLogin.connection.unreachable.detail",
        "online" => "shell.cashierLogin.connection.online.detail",
        _ => "shell.cashierLogin.connection.offline.detail"
    });

    public IAsyncRelayCommand ExitApplicationCommand { get; }

    public void BeginShutdown()
    {
        lock (_connectivityRefreshSync)
        {
            if (_shutdownStarted != 0)
            {
                return;
            }

            Volatile.Write(ref _shutdownStarted, 1);
            // CancellationToken 回调属于外部代码，必须离开 Dispatcher，避免关机截止时间被同步回调绕过。
            _shutdownCancellationTask = CancelForShutdownAsync(
                _shutdownCancellation,
                "main-view-model");
            // 中文注释：持有精确付款取消 Task，shutdown coordinator 必须正式观察其中的致命异常。
            _paymentShutdownCancellationTask = CashPayment?.BeginShutdown() ?? Task.CompletedTask;
        }

        _clockTimer.Stop();
        _connectivityTimer.Stop();
        _catalogDownloadHideTimer.Stop();

    }

    public void Dispose()
    {
        lock (_connectivityRefreshSync)
        {
            if (_disposed != 0)
            {
                return;
            }

            Volatile.Write(ref _disposed, 1);
        }

        BeginShutdown();
        _clockTimer.Tick -= OnClockTimerTick;
        _connectivityTimer.Tick -= OnConnectivityTimerTick;
        _catalogDownloadHideTimer.Tick -= OnCatalogDownloadHideTimerTick;
        if (_cashierSessionRefreshService is not null)
        {
            _cashierSessionRefreshService.SessionRejected -= OnCashierSessionRejected;
        }

        _cart.CartChanged -= OnCartChanged;
        _localization.CultureChanged -= OnCultureChanged;
        if (_posSettingsService is not null)
        {
            _posSettingsService.Changed -= OnPosSettingsChangedForCustomerDisplay;
        }

        _customerDisplayOrchestrator.Closed -= OnCustomerDisplayClosed;
        _customerDisplayOrchestrator.FullscreenRequested -= OnCustomerDisplayFullscreenRequested;
        _customerDisplayOrchestrator.SwapScreensRequested -= OnCustomerDisplaySwapScreensRequested;
        if (_operationAuthorizationService is not null)
        {
            _operationAuthorizationService.RevokeAll();
            _operationAuthorizationService.PropertyChanged -= OnOperationAuthorizationPropertyChanged;
            _rawScannerService.Unsubscribe(_operationAuthorizationService.ScannerPageId);
        }
        _cardRecoveryPresenter?.DetachDialogService();

        PaymentSuccess.NewTransactionRequested -= OnPaymentSuccessNewTransactionRequested;
        PaymentSuccess.PrintReceiptRequested -= OnPaymentSuccessPrintReceiptRequested;
        DisposeReceiptQr();

        // 主壳销毁时统一释放当前缓存子页面，避免 singleton 服务事件继续持有旧页面。
        _screenNavigator.ClearScreens();
        DeviceRegistration = null;
        CancelStartupCatalogIndexLoad();
        DisposeShutdownCancellationWhenSafe();
    }

    public async Task InitializeAsync(
        AppStartupOptions startupOptions,
        Action<StartupPhase>? reportStartupPhase = null)
    {
        _startupOptions = startupOptions;
        // 关键逻辑：重新初始化会创建新的页面实例，必须丢弃上一轮 post-show 任务，避免新注册页永久停在“正在加载门店”。
        _deviceRegistrationStoreLoadTask = null;
        _startupActivationRecoveryMode = null;
        _startupActivationRecoveryIsUnreadable = false;
        _posPostShowStartupTask = null;
        // Host 启动时审计回放服务已初始化过同一数据库；这里只在它失败或数据库已切换时才会真正再跑一遍。
        await _schema.EnsureInitializedAsync();
        _schemaReady = true;

        await RestoreLanguageAsync(startupOptions);
        // 关键逻辑：登录遮罩复用设置页与设备注册页的单例，未登录时也要显示当前服务器地址。
        _apiServerSettings?.Load();
        DeviceActivationRecoveryMode? pendingActivationRecoveryMode = null;
        if (!startupOptions.PreviewMode)
        {
            try
            {
                pendingActivationRecoveryMode =
                    await _deviceRegistrationWorkflowService.GetPendingActivationRecoveryModeAsync();
            }
            catch (DeviceActivationRecoveryUnreadableException)
            {
                // 恢复文件存在但无法安全读取时，禁止旧 Enabled 缓存回到离线营业。
                DeviceRegistration = CreateDeviceRegistrationViewModel(startupOptions);
                _pendingDeviceRegistrationCache = null;
                DeviceRegistration.Prepare(null);
                DeviceRegistration.CanCancel = false;
                DeviceRegistration.IsBusy = true;
                DeviceRegistration.IsActivationRecoveryPending = true;
                DeviceRegistration.StatusMessage = _localization.T(
                    "deviceActivation.status.recoveryUnreadable");
                _startupActivationRecoveryIsUnreadable = true;
                CurrentScreen = DeviceRegistration;
                RefreshClock();
                _clockTimer.Start();
                return;
            }
        }

        var startupResult = await _mainShellStartupService.EvaluateAsync(Session, startupOptions.PreviewMode);
        Session = startupResult.Session;
        if (pendingActivationRecoveryMode is not null)
        {
            // 恢复记录优先于旧 Enabled 缓存：响应丢失时旧缓存仍可能可离线营业，绝不能清掉开通码继续旧分店。
            DeviceRegistration = CreateDeviceRegistrationViewModel(startupOptions);
            _pendingDeviceRegistrationCache = startupResult.CachedDevice;
            if (pendingActivationRecoveryMode == DeviceActivationRecoveryMode.Rebind)
            {
                DeviceRegistration.PrepareReregister(
                    startupResult.CachedDevice?.StoreCode ?? Session.StoreCode);
                DeviceRegistration.CanCancel = false;
            }
            else
            {
                DeviceRegistration.Prepare(startupResult.CachedDevice);
            }

            DeviceRegistration.IsActivationRecoveryPending = true;
            DeviceRegistration.IsBusy = true;
            DeviceRegistration.StatusMessage = _localization.T("deviceActivation.status.recovering");
            _startupActivationRecoveryMode = pendingActivationRecoveryMode;
            CurrentScreen = DeviceRegistration;
            RefreshClock();
            _clockTimer.Start();
            return;
        }

        if (startupResult.RequiresDeviceRegistration)
        {
            DeviceRegistration = CreateDeviceRegistrationViewModel(startupOptions);
            _pendingDeviceRegistrationCache = startupResult.CachedDevice;
            DeviceRegistration.Prepare(startupResult.CachedDevice);
            CurrentScreen = DeviceRegistration;
            RefreshClock();
            _clockTimer.Start();
            return;
        }

        await ClearActivationRecoverySafeAsync();
        // 设备已确认可营业，启动页进入"加载商品"阶段（注册页分支不会走到这里，该阶段按跳过处理）。
        reportStartupPhase?.Invoke(StartupPhase.Catalog);
        await InitializePosExperienceAsync(startupOptions);
    }

    internal async Task ReinitializeAfterServerSwitchAsync(CancellationToken cancellationToken)
    {
        _allowApiServerSwitchNavigation = true;
        try
        {
            await ReinitializeAfterServerSwitchCoreAsync(cancellationToken);
        }
        finally
        {
            _allowApiServerSwitchNavigation = false;
        }
    }

    private async Task ReinitializeAfterServerSwitchCoreAsync(CancellationToken cancellationToken)
    {
        var startupOptions = _startupOptions ?? new AppStartupOptions([], false, null, null);
        _connectivityTimer.Stop();
        // 中文注释：换服务器后由重新初始化里的启动同步重新开始计时；进行中的同步与手动同步一样不打断。
        _catalogAutoSync.Disarm();
        _deviceRegistrationStoreLoadTask = null;
        _startupActivationRecoveryMode = null;
        _startupActivationRecoveryIsUnreadable = false;
        _posPostShowStartupTask = null;
        CancelStartupCatalogIndexLoad();
        _screenNavigator.ClearScreens();
        _screenNavigator.SetCachedPosTerminalScreen(null);
        _screenNavigator.SetCachedSpecialProductsScreen(null);
        DeviceRegistration = null;
        _mainShellStartupService.ClearAuthorization();

        // 服务器边界切换后清空旧身份与门店上下文，再只使用目标分区重新建立壳层。
        Session = Session with
        {
            StoreCode = string.Empty,
            StoreName = string.Empty,
            DeviceCode = string.Empty,
            CashierId = string.Empty,
            CashierName = string.Empty,
            CashierSession = null,
            IsOnline = false,
            PendingSyncCount = 0
        };

        await _schema.InitializeAsync(cancellationToken);
        var startupResult = await _mainShellStartupService.EvaluateAfterServerSwitchAsync(
            Session,
            cancellationToken);
        Session = startupResult.Session;
        if (startupResult.RequiresDeviceRegistration)
        {
            DeviceRegistration = CreateDeviceRegistrationViewModel(startupOptions);
            _pendingDeviceRegistrationCache = startupResult.CachedDevice;
            DeviceRegistration.Prepare(startupResult.CachedDevice);
            CurrentScreen = DeviceRegistration;
            _deviceRegistrationStoreLoadTask = DeviceRegistration.ResumeActivationOrLoadLegacyAsync(startupResult.CachedDevice);
            return;
        }

        await InitializePosExperienceAsync(startupOptions);
        // 热切换必须等待后续启动链完成，确保失败能进入 PostCommitFailed，壳层也不会提前解冻。
        await ContinuePosStartupAfterShownAsync(startupOptions, CurrentOwner);
    }

    public Task ContinueStartupAfterShownAsync(AppStartupOptions startupOptions, Window? owner = null)
    {
        if (startupOptions.PreviewMode)
        {
            return Task.CompletedTask;
        }

        if (DeviceRegistration is not null && CurrentScreen == DeviceRegistration)
        {
            _deviceRegistrationStoreLoadTask ??= ContinueDeviceRegistrationStartupAsync(startupOptions);
            return _deviceRegistrationStoreLoadTask;
        }

        return ContinuePosStartupAfterShownAsync(startupOptions, owner);
    }

    private async Task ContinueDeviceRegistrationStartupAsync(AppStartupOptions startupOptions)
    {
        var registration = DeviceRegistration;
        if (registration is null)
        {
            return;
        }

        if (_startupActivationRecoveryIsUnreadable)
        {
            // 文件仍存在但不可读时只允许管理员修复本地权限/数据后重启，不能加载旧缓存。
            registration.IsBusy = true;
            registration.StatusMessage = _localization.T("deviceActivation.status.recoveryUnreadable");
            return;
        }

        await registration.ResumeActivationOrLoadLegacyAsync(_pendingDeviceRegistrationCache);
        if (_startupActivationRecoveryMode is null
            || !ReferenceEquals(DeviceRegistration, registration)
            || !ReferenceEquals(CurrentScreen, registration))
        {
            return;
        }

        var stillPending = await _deviceRegistrationWorkflowService.GetPendingActivationRecoveryModeAsync();
        if (stillPending is not null)
        {
            // 网络或响应仍不确定时，继续锁在恢复页，禁止旧缓存回到离线营业。
            registration.IsBusy = true;
            return;
        }

        // 确定性拒绝已经由 workflow 清除恢复记录，此时才重新应用既有设备缓存/离线规则。
        _startupActivationRecoveryMode = null;
        _startupActivationRecoveryIsUnreadable = false;
        var startupResult = await _mainShellStartupService.EvaluateAsync(Session, startupOptions.PreviewMode);
        Session = startupResult.Session;
        _pendingDeviceRegistrationCache = startupResult.CachedDevice;
        if (startupResult.RequiresDeviceRegistration)
        {
            registration.Prepare(startupResult.CachedDevice);
            await registration.ResumeActivationOrLoadLegacyAsync(startupResult.CachedDevice);
            return;
        }

        DeviceRegistration = null;
        await InitializePosExperienceAsync(startupOptions);
        _ = ContinuePosStartupAfterShownAsync(startupOptions, CurrentOwner);
    }

    /// <summary>收银员登录弹窗在 Raw Input 扫码服务里的页面标识。</summary>
    public const string CashierLoginScannerPageId = RawScannerPageIds.CashierLogin;

    public bool TryProcessKeyboardScannerInput(string barcode)
    {
        if (IsApiServerSwitching)
        {
            return true;
        }

        if (_operationAuthorizationService?.IsPromptOpen == true)
        {
            return _operationAuthorizationService.ProcessScannerBarcode(barcode);
        }

        if (IsDeviceReregistrationDialogOpen && DeviceRegistration is IScannerInputTarget registrationScannerTarget)
        {
            return registrationScannerTarget.ProcessScannerBarcode(
                barcode,
                "keyboard-focus-fallback",
                "keyboard-fallback");
        }

        if (ReferenceEquals(CurrentScreen, DeviceRegistration)
            && DeviceRegistration is IScannerInputTarget initialRegistrationScannerTarget)
        {
            return initialRegistrationScannerTarget.ProcessScannerBarcode(
                barcode,
                "keyboard-focus-fallback",
                "keyboard-fallback");
        }

        if (HasAsciiCaseInsensitiveActivationPrefix(barcode))
        {
            // 普通业务页永远不能把设备开通码当作商品、订单或员工条码继续处理。
            return true;
        }

        if (EmergencyLoginTokenCodec.HasSupportedPrefix(barcode.Trim()) &&
            TryProcessCashierLoginInput(barcode))
        {
            // 紧急令牌优先于当前商品页，禁止进入商品查询和页面日志。
            return true;
        }

        if (IsCashierLoginOverlayOpen && TryProcessCashierLoginInput(barcode))
        {
            // 登录弹窗打开时还没有收银员，扫码只可能是员工条码：直接登录，不经过当前页面的商品查询。
            return true;
        }

        if (CurrentScreen is IScannerInputTarget scannerInputTarget)
        {
            return scannerInputTarget.ProcessScannerBarcode(
                barcode,
                "keyboard-focus-fallback",
                "keyboard-fallback");
        }

        if (Session.CashierSession is not null)
        {
            if (CurrentScreen is PaymentViewModel payment)
            {
                // 付款页扫码多半是代金券：弹窗打开就填进券号框；弹窗没开则提示先点「代金券」。
                if (payment.TryAcceptScannedVoucherCode(barcode))
                {
                    ConsoleLog.Write(
                        "RawScanner",
                        $"keyboard fallback scan routed to voucher entry barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(barcode)}");
                    return true;
                }

                if (payment.CanScanVoucherAfterOpeningEntry)
                {
                    StatusMessage = _localization.T("shell.scanner.status.openVoucherEntryFirst");
                    ConsoleLog.Write(
                        "RawScanner",
                        $"keyboard fallback scan on payment screen without voucher entry barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(barcode)}");
                    return true;
                }
            }

            // 已登录时，设置、日结、付款等不接收扫码的页面不能把条码当员工码登录：
            // 否则商品条码会提示「收银员条码无效」，同事的员工码还会直接顶替当前收银员。
            StatusMessage = _localization.T("shell.scanner.status.unsupportedScreen");
            ConsoleLog.Write(
                "RawScanner",
                $"keyboard fallback scan ignored on non-scanner screen while signed in screen={CurrentScreen?.GetType().Name ?? "<none>"} barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(barcode)}");
            return true;
        }

        if (TryProcessCashierLoginInput(barcode))
        {
            return true;
        }

        ConsoleLog.Write(
            "RawScanner",
            $"keyboard fallback scan ignored because active screen cannot handle scanner screen={CurrentScreen?.GetType().Name ?? "<none>"} barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(barcode)}");
        return true;
    }

    public async Task LoginCashierByBarcodeAsync(string barcode, CancellationToken cancellationToken = default)
    {
        await ProcessCashierLoginInputAsync(barcode, updateFailureStatus: true, cancellationToken);
    }

    public Task<bool> TryLoginCashierFromScannerFallbackAsync(
        string barcode,
        CancellationToken cancellationToken = default)
    {
        return ProcessCashierLoginInputAsync(barcode, updateFailureStatus: false, cancellationToken);
    }

    private bool CanLoginCashierFromInput()
    {
        return !string.IsNullOrWhiteSpace(CashierBarcodeInput) && _cashierLoginService is not null;
    }

    private async Task LoginCashierFromInputAsync()
    {
        var input = CashierBarcodeInput.Trim();
        if (input.Length == 0)
        {
            StatusMessage = _localization.T("shell.cashierLogin.status.required");
            return;
        }

        CashierBarcodeInput = string.Empty;
        await ProcessCashierLoginInputAsync(input, updateFailureStatus: true, CancellationToken.None);
    }

    private bool TryProcessCashierLoginInput(string barcode)
    {
        if (_cashierLoginService is null)
        {
            return false;
        }

        _ = ProcessCashierLoginInputSafeAsync(barcode);
        return true;
    }

    private async Task ProcessCashierLoginInputSafeAsync(string barcode)
    {
        try
        {
            await ProcessCashierLoginInputAsync(barcode, updateFailureStatus: true, CancellationToken.None);
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("CashierLogin", $"cashier login input failed error={ex.Message}");
            StatusMessage = _localization.T("shell.cashierLogin.status.failed");
        }
    }

    private async Task<bool> ProcessCashierLoginInputAsync(
        string barcode,
        bool updateFailureStatus,
        CancellationToken cancellationToken)
    {
        // 手工检索取消后，紧急令牌和普通登录都不能再写入旧收银员会话。
        cancellationToken.ThrowIfCancellationRequested();
        var input = barcode.Trim();
        if (input.Length == 0)
        {
            return false;
        }

        if (_cashierLoginService is null)
        {
            return false;
        }

        CashierLoginResult result;
        try
        {
            result = await _cashierLoginService.LoginAsync(
                Session.StoreCode,
                Session.DeviceCode,
                input,
                attemptOnline: Session.IsOnline,
                cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            var correlation = OperationAuditEvents.CreateCorrelation();
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.CashierLogin,
                "Failed",
                CreateCashierLoginAuditSession(),
                reasonCode: "LOGIN_EXCEPTION",
                safeMessage: ex.GetType().Name,
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            ConsoleLog.WriteError(
                "CashierLogin",
                $"cashier login failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: correlation.TraceId),
                ex);
            throw;
        }

        // 某些登录服务无法及时响应取消；在应用成功或失败状态前再次拦截旧请求。
        cancellationToken.ThrowIfCancellationRequested();
        if (!result.Succeeded || result.Session is null)
        {
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.CashierLogin,
                "Denied",
                CreateCashierLoginAuditSession(),
                reasonCode: "LOGIN_REJECTED",
                safeMessage: result.Message);
            if (updateFailureStatus)
            {
                // 关键逻辑：界面只按稳定错误码本地化，避免直接显示后端语言或内部消息。
                StatusMessage = ResolveCashierLoginStatusMessage(result.ErrorCode);
                // 登录弹窗在输入框下方显示同一条文案的错误条，并按错误码区分"连不上服务器"与"条码无效"。
                LoginErrorCode = result.ErrorCode ?? string.Empty;
                LoginErrorMessage = StatusMessage;
            }

            return false;
        }

        ClearLoginError();
        var sessionApplyStopwatch = Stopwatch.StartNew();
        ApplyCashierSession(result.Session);
        sessionApplyStopwatch.Stop();
        ConsoleLog.Write(
            "CashierLoginTiming",
            $"sessionApplyMs={sessionApplyStopwatch.ElapsedMilliseconds} offlineCached={result.Session.IsOfflineCached}");
        // 配色查询走网络，不等待：登录流程照常继续，配色到了再切换。
        StartCashierColorTheme(result.Session);
        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.CashierLogin,
            "Succeeded",
            Session,
            reasonCode: result.Session.IsOfflineCached ? "OFFLINE_CACHE" : "ONLINE");
        StatusMessage = result.Session.IsOfflineCached
            ? _localization.T("shell.cashierLogin.status.offlineSuccess")
            : _localization.T("shell.cashierLogin.status.success");
        await ReportRuntimeStatusSafeAsync(Session.IsOnline, cancellationToken);
        await RecoverPendingStartupCardPaymentAttemptAfterLoginAsync();
        await RecoverSharedHeldClaimsSafelyAsync();
        // 中文注释：分期操作的恢复要用收银员身份向后台核对；启动时那一次发生在登录之前，一定被拒。
        // 登录成功后在后台再恢复一次，不拖住登录。没有待恢复的操作时只查一次本地库。
        _ = RecoverPendingInstallmentOperationsSafelyAsync("login");
        return true;
    }

    private void StartCashierColorTheme(CashierSessionDto cashierSession)
    {
        if (_onCashierLoggedInForColorTheme is not { } onCashierLoggedIn)
        {
            return;
        }

        _ = RunCashierColorThemeSafeAsync(onCashierLoggedIn, cashierSession);
    }

    private static async Task RunCashierColorThemeSafeAsync(
        Func<CashierSessionDto, Task> onCashierLoggedIn,
        CashierSessionDto cashierSession)
    {
        try
        {
            await onCashierLoggedIn(cashierSession);
        }
        catch (Exception ex)
        {
            // 配色只是体验项，任何异常都不能影响收银。
            ConsoleLog.WriteError("ColorTheme", $"cashier theme apply failed error={ex.GetType().Name}", exception: ex);
        }
    }

    private string ResolveCashierLoginStatusMessage(string? errorCode)
    {
        var resourceKey = errorCode switch
        {
            "CASHIER_LOGIN_FAILED" => "shell.cashierLogin.status.invalidOrDisabled",
            "CASHIER_LOGIN_API_UNAVAILABLE" => "shell.cashierLogin.status.apiUnavailable",
            "EMERGENCY_LOGIN_SERVICE_UNAVAILABLE" => "shell.cashierLogin.status.emergencyServiceUnavailable",
            "EMERGENCY_TOKEN_EXPIRED" => "shell.cashierLogin.status.emergencyExpired",
            "EMERGENCY_TOKEN_NOT_ACTIVE" => "shell.cashierLogin.status.emergencyNotActive",
            "EMERGENCY_TOKEN_KEY_UNKNOWN" => "shell.cashierLogin.status.emergencyKeyUnknown",
            "EMERGENCY_TOKEN_TOO_LONG" => "shell.cashierLogin.status.emergencyTooLong",
            "EMERGENCY_CLOCK_ROLLBACK" => "shell.cashierLogin.status.emergencyClockRollback",
            "EMERGENCY_TOKEN_WRONG_STORE" => "shell.cashierLogin.status.emergencyWrongStore",
            _ when errorCode?.StartsWith("EMERGENCY_TOKEN_", StringComparison.Ordinal) == true =>
                "shell.cashierLogin.status.emergencyInvalid",
            _ => "shell.cashierLogin.status.failed"
        };

        return _localization.T(resourceKey);
    }

    private PosSessionState CreateCashierLoginAuditSession(CashierSessionDto? candidateSession = null)
    {
        // 登录尚未成功时不能使用 MainViewModel 的演示占位员工；仅保留已认证会话或明确候选身份。
        var establishedSession = candidateSession ?? _cashierSessionContext.CurrentSession ?? Session.CashierSession;
        return Session with
        {
            CashierId = establishedSession?.CashierId ?? string.Empty,
            CashierName = establishedSession?.CashierName ?? string.Empty,
            CashierSession = establishedSession
        };
    }

    private void ApplyCashierSession(CashierSessionDto cashierSession)
    {
        RevokeOperationAuthorizationsForSessionChange();
        // 切换收银员时只更新当前 POS 会话；紧急授权由专用登录服务验证，不写普通缓存。
        _cashierSessionContext.SetCurrent(cashierSession);
        Session = CashierSessionContext.ApplyToSession(Session, cashierSession);
    }

    private async Task ActivateDeviceAsync(DeviceActivatedEventArgs args, AppStartupOptions startupOptions)
    {
        _deviceRegistrationStoreLoadTask = null;
        _startupActivationRecoveryMode = null;
        _startupActivationRecoveryIsUnreadable = false;
        _posPostShowStartupTask = null;
        if (DeviceRegistration is not null)
        {
            DeviceRegistration.IsBusy = true;
            DeviceRegistration.StatusMessage = _localization.T("startup.stage.loadingProducts");
        }

        // 换绑前的会话即发起换绑的收银员与原门店终端，必须在会话被替换前捕获。
        var sessionBeforeActivation = Session;
        if (args.IsReregistered)
        {
            // 换店成功后旧设备和旧分店收银员会话均不可复用；购物车已由前置门禁保证为空。
            _mainShellStartupService.ClearAuthorization();
            _cart.Clear();
        }

        var activationSession = args.IsReregistered
            ? Session with
            {
                CashierId = string.Empty,
                CashierName = string.Empty,
                CashierSession = null
            }
            : Session;
        Session = activationSession with
        {
            StoreCode = args.StoreCode,
            StoreName = args.StoreName,
            DeviceCode = args.DeviceCode
        };
        if (!string.IsNullOrWhiteSpace(args.AuthorizationCode))
        {
            _mainShellStartupService.SetAuthorizedDevice(
                args.DeviceCode,
                args.StoreCode,
                args.HardwareId,
                args.AuthorizationCode);
        }

        if (args.IsReregistered)
        {
            // 审计上传只发送与当前设备一致的事件；换绑后设备号必然改变，所以在新授权生效后
            // 以新终端身份记录，操作人仍是发起换绑的收银员，原门店终端写入说明。
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.DeviceReregister,
                "Succeeded",
                sessionBeforeActivation,
                reasonCode: "ACTIVATION_REBIND",
                safeMessage: $"{sessionBeforeActivation.StoreCode}/{sessionBeforeActivation.DeviceCode} -> {args.StoreCode}/{args.DeviceCode}");
        }

        await InitializePosExperienceAsync(startupOptions);
        IsDeviceReregistrationDialogOpen = false;
        DeviceRegistration = null;
        _ = ContinuePosStartupAfterShownAsync(startupOptions, CurrentOwner);
    }

    private async Task InitializePosExperienceAsync(AppStartupOptions startupOptions)
    {
        if (!startupOptions.PreviewMode)
        {
            await RecoverPendingInstallmentOperationsSafelyAsync("startup");
            await RecoverSharedHeldClaimsSafelyAsync();
        }

        _screenNavigator.ClearScreens();
        _screenNavigator.SetCachedPosTerminalScreen(null);
        _screenNavigator.SetCachedSpecialProductsScreen(null);
        CancelStartupCatalogIndexLoad();
        IReadOnlyList<SellableItemDto> cachedItems = [];
        if (startupOptions.PreviewMode)
        {
            cachedItems = CreateStarterItems();
            await _shellCatalogService.ReplacePreviewCatalogAsync(cachedItems);
        }

        var posWorkflowService = _posTerminalWorkflowFactory(RefreshRemoteLookupAsync, ReloadCatalogIndexAsync);
        PosTerminal = _mainChildViewModelFactory.CreatePosTerminalViewModel(
            Session,
            _screenNavigator.ShowCashPayment,
            _screenNavigator.ShowSpecialProductsAsync,
            onHoldOrderAsync: _screenNavigator.SuspendCurrentOrderAsync,
            onRecallOrderAsync: _screenNavigator.ShowSuspendedHistoryAsync,
            onOpenHistoryAsync: _screenNavigator.ShowLocalHistoryAsync,
            onOpenDailyCloseAsync: _screenNavigator.ShowDailyCloseAsync,
            onOpenSettingsAsync: _screenNavigator.ShowSettingsAsync,
            onOpenCustomerDisplay: _screenNavigator.ShowCustomerDisplay,
            syncCatalogAsync: SyncCatalogAndReloadAsync,
            resetCatalogAsync: ResetCatalogAndReloadAsync,
            refreshOnlineAsync: RefreshOnlineStateAsync,
            onReregisterDeviceAsync: BeginDeviceReregistrationFromPosAsync,
            workflowService: posWorkflowService,
            onOpenReturns: _screenNavigator.ShowReturns,
            onPrintLastReceiptAsync: PrintLatestReceiptAsync,
            onOpenCashDrawerAsync: OpenCashDrawerAsync,
            onExitApplicationAsync: ExitApplicationAsync,
            tryLoginCashierFromScannerFallbackAsync: TryLoginCashierFromScannerFallbackAsync,
            onLockCashierAsync: LockCashierAsync,
            onOpenCardRecoveryCenterAsync: _screenNavigator.ShowCardRecoveryCenterAsync);
        // POS 页面在启动或重注册后才创建，考勤面板必须在此处随新页面挂载。
        PosTerminal.AttendanceQrPanel = _attendanceQrPanel;
        SpecialProducts = _mainChildViewModelFactory.CreateSpecialProductsViewModel(
            Session,
            _screenNavigator.ShowPos,
            line => PosTerminal?.RevealCartLine(line));
        _screenNavigator.SetCachedPosTerminalScreen(PosTerminal);
        ReceiptReturns = _mainChildViewModelFactory.CreateReceiptReturnsViewModel(
            Session,
            _screenNavigator.ShowPos,
            line => PosTerminal?.RevealCartLine(line));
        if (cachedItems.Count > 0)
        {
            PosTerminal.LoadMatches(cachedItems);
        }

        TransactionHistory = _screenNavigator.CreateTransactionHistoryViewModel();

        if (startupOptions.PreviewMode)
        {
            AddPreviewCartItems(cachedItems);
            _lastCompletedOrder = await CreatePreviewOrderAsync(cachedItems);
        }

        await RefreshPendingSyncAsync();
        RefreshClock();
        _clockTimer.Start();
        _screenNavigator.ApplySessionToScreens();
        _screenNavigator.PrepareCachedCashPaymentScreen();
        // 诊断启动卡顿时先关闭客显预热，避免启动阶段创建隐藏窗口。
        ConsoleLog.Write(
            "CustomerDisplay",
            $"startup prewarm skipped store={Session.StoreCode} device={Session.DeviceCode} reason=auto-open-disabled");
        await BeginStartupCatalogIndexLoadAsync(startupOptions);
        await PreloadStartupSpecialProductsDataAsync(startupOptions);
        _screenNavigator.NavigateFromStartup(startupOptions.InitialScreen);
    }

    private async Task RecoverPendingInstallmentOperationsSafelyAsync(string trigger)
    {
        try
        {
            // 中文注释：服务端/本地操作使用 CAS 领取状态；此处不重置或读取购物车，启动与服务切换可安全重复调用。
            var recovered = await Task.Run(
                () => _installmentOrderService.RecoverPendingOperationsAsync(Session, CancellationToken.None),
                CancellationToken.None);
            if (recovered.Count > 0)
            {
                ConsoleLog.Write(
                    "InstallmentRecovery",
                    $"{trigger} recovery completed store={Session.StoreCode} count={recovered.Count}");
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 未知金融结果必须继续保持锁定；启动恢复失败不能阻断 POS 或清空后来建立的购物车。
            ConsoleLog.WriteError(
                "InstallmentRecovery",
                $"{trigger} recovery failed store={Session.StoreCode} error={ex.GetType().Name}",
                null,
                ex);
        }
    }

    /// <summary>
    /// 登录/启动恢复会话后 best-effort 执行本地共享挂单 claim 恢复：
    /// 只恢复 OfflineOrigin 本地事实（Prepared 补激活、Active 回灌购物车），
    /// 不访问 API，API 离线绝不能阻止登录/启动；任何异常只记录日志。
    /// </summary>
    private async Task RecoverSharedHeldClaimsSafelyAsync()
    {
        if (_sharedHeldOrderCoordinator is null || Session.CashierSession is null)
        {
            return;
        }

        try
        {
            var recovered = await _sharedHeldOrderCoordinator.RecoverLocalClaimsAsync(
                Session,
                CancellationToken.None);
            if (recovered.RestoredClaimIds.Count > 0)
            {
                ConsoleLog.Write(
                    "SharedHeldRecovery",
                    $"local claim recovery completed store={Session.StoreCode} count={recovered.RestoredClaimIds.Count}");
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError(
                "SharedHeldRecovery",
                $"local claim recovery failed store={Session.StoreCode} error={ex.GetType().Name}",
                null,
                ex);
        }

        try
        {
            // 本地恢复完成后再用 claims/mine 调和 RemoteClaim 崩溃窗口；
            // API 离线只记录并保留 durable 事实，绝不回滚登录或自动释放 Active。
            var reconciled = await _sharedHeldOrderCoordinator.ReconcileClaimsAsync(
                Session,
                CancellationToken.None);
            if (reconciled.RestoredClaimIds.Count > 0)
            {
                ConsoleLog.Write(
                    "SharedHeldRecovery",
                    $"remote claim recovery completed store={Session.StoreCode} count={reconciled.RestoredClaimIds.Count}");
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError(
                "SharedHeldRecovery",
                $"remote claim recovery deferred store={Session.StoreCode} error={ex.GetType().Name}",
                null,
                ex);
        }
    }

    private Task ContinuePosStartupAfterShownAsync(AppStartupOptions startupOptions, Window? owner)
    {
        if (startupOptions.PreviewMode)
        {
            return Task.CompletedTask;
        }

        _posPostShowStartupTask ??= ContinuePosStartupAfterShownCoreAsync(owner);
        return _posPostShowStartupTask;
    }

    private async Task ContinuePosStartupAfterShownCoreAsync(Window? owner)
    {
        var stopwatch = Stopwatch.StartNew();
        ConsoleLog.Write(
            "CustomerDisplay",
            $"post-show open start store={Session.StoreCode} device={Session.DeviceCode} ownerPresent={owner is not null}");
        try
        {
            // 主窗口显示后才按本机记住的上次模式恢复客显，不阻塞首屏；从未记录或上次已关闭时不打开。
            await _customerDisplayShellController.RestoreRememberedModeAsync(owner);
            stopwatch.Stop();
            ConsoleLog.Write(
                "CustomerDisplay",
                $"post-show open completed store={Session.StoreCode} device={Session.DeviceCode} displayMode={CustomerDisplayWindowMode} elapsedMs={stopwatch.ElapsedMilliseconds}");
        }
        catch (Exception ex)
        {
            stopwatch.Stop();
            // 关键逻辑：客显恢复失败只记日志，不能中断后面的卡支付恢复、联网检测与目录同步。
            ConsoleLog.WriteError(
                "CustomerDisplay",
                $"post-show open failed store={Session.StoreCode} device={Session.DeviceCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}",
                exception: ex);
        }

        ConsoleLog.Write(
            "SpecialProducts",
            $"startup home preload skipped store={Session.StoreCode} reason=moved-before-main-window");
        await RecoverStartupCardPaymentAttemptAsync();
        await RefreshOnlineStateAsync(CancellationToken.None, autoRetryOrders: true);
        // 启动（或重新初始化）时先按当前时间设好间隔，避免沿用上次停表时的夜间间隔而白等 5 分钟。
        ApplyConnectivityTimerInterval();
        _connectivityTimer.Start();
        BeginInitialCatalogSync();
    }

    private async Task<IReadOnlyList<SellableItemDto>> LoadStartupCatalogIndexAsync(CancellationToken cancellationToken)
    {
        return await _catalogStartupCoordinator.LoadLocalCatalogForStartupAsync(
            Session.StoreCode,
            cancellationToken,
            items => PosTerminal?.LoadMatches(items),
            () => { PosTerminal?.RefreshCart(); CashPayment?.RefreshCart(); });
    }

    private async Task<IReadOnlyList<SellableItemDto>> BeginStartupCatalogIndexLoadAsync(AppStartupOptions startupOptions)
        => await _catalogStartupCoordinator.LoadStartupCatalogIndexAsync(
            Session.StoreCode,
            startupOptions.PreviewMode,
            items => PosTerminal?.LoadMatches(items),
            () => { PosTerminal?.RefreshCart(); CashPayment?.RefreshCart(); });

    private void CancelStartupCatalogIndexLoad() => _catalogStartupCoordinator.CancelStartupLoad();

    partial void OnSessionChanged(PosSessionState value)
    {
        if (value.CashierSession is not null)
        {
            if (!ReferenceEquals(_cashierSessionContext.CurrentSession, value.CashierSession))
            {
                RevokeOperationAuthorizationsForSessionChange();
            }
            _cashierSessionContext.SetCurrent(value.CashierSession);
        }
        else
        {
            // 关键逻辑：登出后立即销毁待授权操作，授权不能跨收银员会话继续。
            RevokeOperationAuthorizationsForSessionChange();
            _cashierSessionContext.Clear();
        }

        _screenNavigator.Session = value;
        RefreshLocalizedShell();
        _screenNavigator.ApplySessionToScreens();
        OnPropertyChanged(nameof(IsCashierLoginOverlayOpen));
        // 登录/登出会开关登录弹窗，Raw Input 扫码页要随之在「登录」与当前页面之间切换。
        RefreshActiveScannerPage();
    }

    partial void OnCashierBarcodeInputChanged(string value)
    {
        LoginCashierCommand?.NotifyCanExecuteChanged();
        // 再次输入就是重新尝试：旧的错误条不再适用。
        if (HasLoginError)
        {
            ClearLoginError();
        }
    }

    partial void OnLoginErrorMessageChanged(string value)
    {
        OnPropertyChanged(nameof(HasLoginError));
    }

    partial void OnLoginErrorCodeChanged(string value)
    {
        OnPropertyChanged(nameof(IsLoginServiceUnavailable));
        RaiseLoginConnectionChanged();
    }

    private void ClearLoginError()
    {
        LoginErrorMessage = string.Empty;
        LoginErrorCode = string.Empty;
    }

    private void RaiseLoginConnectionChanged()
    {
        OnPropertyChanged(nameof(IsConnectionOnline));
        OnPropertyChanged(nameof(LoginConnectionState));
        OnPropertyChanged(nameof(LoginConnectionTitleText));
        OnPropertyChanged(nameof(LoginConnectionDetailText));
    }

    private async Task RetryConnectionAsync()
    {
        ClearLoginError();
        await RefreshOnlineStateAsync(CancellationToken.None);
        RaiseLoginConnectionChanged();
    }

    /// <summary>
    /// 屏幕切换的统一入口：通知绑定刷新 CurrentScreen、缓存屏幕、active state、页面标题和扫码 active page。
    /// 集中在此方法内，避免多处分散通知导致的绑定遗漏（如"顶部显示收银但内容为空"）。
    /// </summary>
    private void OnScreenChanged(object? screen)
    {
        if (IsApiServerSwitching &&
            !_allowApiServerSwitchNavigation &&
            !ReferenceEquals(screen, _apiServerSwitchFrozenScreen))
        {
            _screenNavigator.SetCurrentScreen(_apiServerSwitchFrozenScreen);
            return;
        }

        _operationAuthorizationService?.Cancel();
        OnPropertyChanged(nameof(CurrentScreen));
        if (!ReferenceEquals(screen, _screenNavigator!.ReceiptReturns))
        {
            _screenNavigator.ReceiptReturns?.ResetToDefault();
        }

        RaiseScreenHostStateChanged();
        OnPropertyChanged(nameof(IsCashierLoginOverlayOpen));
        RefreshActiveScannerPage();
    }

    private void OnOperationAuthorizationPropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName != nameof(IOperationAuthorizationService.IsPromptOpen))
        {
            return;
        }

        // 关键逻辑：授权开始时抢占扫码页，结束后恢复当前页面，不改变当前收银员或页面。
        _rawScannerService.ClearPendingInput();
        RefreshActiveScannerPage();
    }

    partial void OnIsApiServerSwitchingChanged(bool value)
    {
        if (!value)
        {
            _apiServerSwitchFrozenScreen = null;
            RefreshActiveScannerPage();
            return;
        }

        // 切换边界关闭所有常用交互入口，避免扫描、导航或临时提权生成新的旧环境工作。
        _apiServerSwitchFrozenScreen = CurrentScreen;
        _operationAuthorizationService?.Cancel();
        _rawScannerService.ClearPendingInput();
        _rawScannerService.SetActivePage(null);
    }

    private void OnOperationAuthorizationBarcodeScanned(RawBarcodeScannedEventArgs args)
    {
        _operationAuthorizationService?.ProcessScannerBarcode(args.Barcode);
    }

    private void OnCashierLoginBarcodeScanned(RawBarcodeScannedEventArgs args)
    {
        if (!IsCashierLoginOverlayOpen)
        {
            // 会话已建立但扫码页尚未刷新的竞态窗口：丢弃，绝不在已登录后切换收银员。
            ConsoleLog.Write(
                "RawScanner",
                $"cashier login scan ignored because login overlay is closed barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(args.Barcode)}");
            return;
        }

        _ = TryProcessCashierLoginInput(args.Barcode);
    }

    private void RefreshActiveScannerPage()
    {
        _rawScannerService.SetGlobalBarcodeInterceptor(ShouldConsumeReservedActivationBarcode);
        if (IsApiServerSwitching)
        {
            _rawScannerService.SetActivePage(null);
            return;
        }

        var pageId = _operationAuthorizationService?.IsPromptOpen == true
            ? _operationAuthorizationService.ScannerPageId
            : IsDeviceReregistrationDialogOpen
                ? (DeviceRegistration as IScannerInputTarget)?.ScannerPageId
                : IsCashierLoginOverlayOpen && _cashierLoginService is not null
                    ? CashierLoginScannerPageId
                    : (CurrentScreen as IScannerInputTarget)?.ScannerPageId;
        _rawScannerService.SetActivePage(pageId);
    }

    private bool ShouldConsumeReservedActivationBarcode(RawBarcodeScannedEventArgs args)
    {
        if (!HasAsciiCaseInsensitiveActivationPrefix(args.Barcode))
        {
            return false;
        }

        // 授权弹窗、换店弹窗、首次开通页依次保留现有扫码优先级；其余页面全局吞掉开通码。
        return _operationAuthorizationService?.IsPromptOpen != true
            && !IsDeviceReregistrationDialogOpen
            && !(DeviceRegistration is not null && ReferenceEquals(CurrentScreen, DeviceRegistration));
    }

    private static bool HasAsciiCaseInsensitiveActivationPrefix(string? value)
    {
        const string prefix = "HBDEV1-";
        if (string.IsNullOrEmpty(value))
        {
            return false;
        }

        var prefixIndex = 0;
        foreach (var inputCharacter in value)
        {
            if (inputCharacter is ' ' or '\t' or '\n' or '\v' or '\f' or '\r')
            {
                continue;
            }

            var character = inputCharacter;
            if (character is >= 'a' and <= 'z')
            {
                character = (char)(character - ('a' - 'A'));
            }

            if (character != prefix[prefixIndex])
            {
                return false;
            }

            prefixIndex++;
            if (prefixIndex == prefix.Length)
            {
                return true;
            }
        }

        return false;
    }

    private void RaiseScreenHostStateChanged()
    {
        // 缓存屏幕在 ScreenNavigator 内部创建，切换页面时必须通知宿主重新读取内容绑定。
        OnPropertyChanged(nameof(CachedPosTerminalScreen));
        OnPropertyChanged(nameof(CachedCashPaymentScreen));
        OnPropertyChanged(nameof(CachedSpecialProductsScreen));
        OnPropertyChanged(nameof(CachedTransactionHistoryScreen));
        OnPropertyChanged(nameof(CachedSettingsScreen));
        OnPropertyChanged(nameof(IsPosTerminalScreenActive));
        OnPropertyChanged(nameof(IsCashPaymentScreenActive));
        OnPropertyChanged(nameof(IsSpecialProductsScreenActive));
        OnPropertyChanged(nameof(IsTransactionHistoryScreenActive));
        OnPropertyChanged(nameof(IsSettingsScreenActive));
        OnPropertyChanged(nameof(IsFallbackScreenActive));
        OnPropertyChanged(nameof(ActivePageTitleText));
    }

    partial void OnCustomerDisplayWindowModeChanged(CustomerDisplayWindowMode value)
    {
        IsCustomerDisplayOpen = value != CustomerDisplayWindowMode.Closed;
        OnPropertyChanged(nameof(CustomerDisplayStateText));
        // 客显开 / 关会影响成功卡片上「显示小票二维码」按钮能不能点；客显被关掉时把还亮着的二维码一并收起。
        RefreshReceiptQrAvailability();
    }

    partial void OnIsDeviceReregistrationDialogOpenChanged(bool value)
    {
        // 关键逻辑：设备重注册弹窗优先级更高，打开或关闭时都要重新计算收银员登录遮盖。
        OnPropertyChanged(nameof(IsCashierLoginOverlayOpen));
        _rawScannerService.ClearPendingInput();
        RefreshActiveScannerPage();
    }

    partial void OnSelectedCultureNameChanged(string value)
    {
        if (_isApplyingCulture || string.IsNullOrWhiteSpace(value))
        {
            return;
        }

        _ = ApplyLanguageSafeAsync(value);
    }

    private void OnCultureChanged(object? sender, EventArgs e)
    {
        RefreshLocalizedShell();
        OnPropertyChanged(nameof(SelectedCultureName));
    }

    private async Task RestoreLanguageAsync(AppStartupOptions startupOptions)
    {
        ApplySelectedCultureName(await _shellCultureService.RestoreAsync(startupOptions, _schemaReady));
    }

    private async Task ApplyLanguageSafeAsync(string cultureName)
    {
        var requestVersion = Interlocked.Increment(ref _languageSaveRequestVersion);
        try
        {
            var applyTask = _shellCultureService.ApplyAsync(cultureName, persist: true, _schemaReady);
            // 服务会在首个 await 前切换运行文化，选择器也要立即反映本次选择。
            ApplySelectedCultureName(_localization.CurrentCulture.Name);
            var appliedCulture = await applyTask;
            if (requestVersion != Volatile.Read(ref _languageSaveRequestVersion))
            {
                return;
            }

            ApplySelectedCultureName(appliedCulture);
        }
        catch (Exception ex)
        {
            if (requestVersion != Volatile.Read(ref _languageSaveRequestVersion))
            {
                return;
            }

            // SetCulture 已先于本地设置写入执行；保存失败时保留本次运行语言，并让选择器回显实际文化。
            ConsoleLog.WriteError("ShellCulture", "language persistence failed", null, ex);
            ApplySelectedCultureName(_localization.CurrentCulture.Name);
            StatusMessage = _localization.T("shell.language.saveFailedRestartMayRevert");
        }
    }

    private Task ToggleCultureAsync()
    {
        var nextCultureName = string.Equals(
            _localization.CurrentCulture.Name,
            LocalizationService.ChineseCultureName,
            StringComparison.OrdinalIgnoreCase)
            ? LocalizationService.DefaultCultureName
            : LocalizationService.ChineseCultureName;
        return ApplyLanguageSafeAsync(nextCultureName);
    }

    private void RefreshLocalizedShell(bool resetStatus = false)
    {
        // 离线分两种显示：服务器断开 / 没有网络。
        OnlineStateText = _localization.T(Session.IsOnline ? "Online" : Session.LinkState.ToStatusTextKey());
        _syncOrchestrator?.RefreshLocalizedText();
        TerminalInfo = string.Format(_localization.CurrentCulture, _localization.T("shell.footer.terminalInfo"), Session.DeviceCode);
        StoreInfo = string.Format(_localization.CurrentCulture, _localization.T("shell.top.storeInfo"), Session.StoreName, Session.StoreCode);
        CashierInfo = string.Format(_localization.CurrentCulture, _localization.T("shell.top.cashierInfo"), Session.CashierName);
        VersionStatusText = _localization.T("shell.footer.versionReady");
        // 登录弹窗左栏的连接状态条跟着在线状态和语言一起刷新。
        RaiseLoginConnectionChanged();
        OnPropertyChanged(nameof(ActivePageTitleText));
        OnPropertyChanged(nameof(CustomerDisplayStateText));
        if (resetStatus || string.IsNullOrWhiteSpace(StatusMessage))
        {
            StatusMessage = _localization.T("StatusOfflineReady");
        }
    }

    private string GetActivePageTitleText()
    {
        // 启动更新闸门可能在页面 VM 创建前显示主窗口，两个 null 不能被误判为同一页面。
        if (InstallmentCenter is not null && ReferenceEquals(CurrentScreen, InstallmentCenter))
        {
            return InstallmentCenter?.PageTitleText ?? "分期中心";
        }

        if (InstallmentCreate is not null && ReferenceEquals(CurrentScreen, InstallmentCreate))
        {
            return InstallmentCreate?.PageTitleText ?? "创建分期";
        }

        return _localization.T(GetActivePageTitleKey());
    }

    private string GetActivePageTitleKey()
    {
        if (CurrentScreen is null)
        {
            return "shell.page.pos";
        }

        if (ReferenceEquals(CurrentScreen, PosTerminal))
        {
            return "shell.page.pos";
        }

        if (ReferenceEquals(CurrentScreen, CashPayment))
        {
            return CashPayment?.PaymentMode switch
            {
                PaymentEntryMode.Refund => "shell.page.refund",
                PaymentEntryMode.ZeroSettlement => "shell.page.zeroSettlement",
                _ => "shell.page.payment"
            };
        }

        if (ReferenceEquals(CurrentScreen, SpecialProducts))
        {
            return "shell.page.specialProducts";
        }

        if (ReferenceEquals(CurrentScreen, ReceiptReturns))
        {
            return "shell.page.returns";
        }

        if (ReferenceEquals(CurrentScreen, TransactionHistory))
        {
            return "shell.page.history";
        }

        if (ReferenceEquals(CurrentScreen, DailyClose))
        {
            return "shell.page.dailyClose";
        }

        if (ReferenceEquals(CurrentScreen, Settings))
        {
            return "shell.page.settings";
        }

        if (ReferenceEquals(CurrentScreen, _screenNavigator.CardRecoveryCenter))
        {
            return "shell.page.cardRecovery";
        }

        if (ReferenceEquals(CurrentScreen, CustomerDisplay))
        {
            return "shell.page.customerDisplay";
        }

        if (ReferenceEquals(CurrentScreen, DeviceRegistration))
        {
            return "shell.page.deviceRegistration";
        }

        if (CurrentScreen is IBalloonBookingPage)
        {
            return "balloonBooking.title";
        }

        return "shell.page.loading";
    }

    private async Task RefreshPendingSyncAsync()
    {
        if (_syncOrchestrator is not null)
        {
            await _syncOrchestrator.RefreshPendingSyncAsync();
        }
    }


    private DeviceRegistrationViewModel CreateDeviceRegistrationViewModel(AppStartupOptions startupOptions)
    {
        return _mainChildViewModelFactory.CreateDeviceRegistrationViewModel(
            args => ActivateDeviceAsync(args, startupOptions),
            ApplyDeviceReregistered,
            CancelDeviceReregistration);
    }

    private async Task ClearActivationRecoverySafeAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            await _deviceRegistrationWorkflowService.ClearActivationRecoveryAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 已验证设备不能因临时恢复记录清理失败而阻断营业；日志不得包含一次性开通码。
            ConsoleLog.Write(
                "DeviceActivation",
                $"activation recovery cleanup failed error={ex.GetType().Name}");
        }
    }

    private void ApplySelectedCultureName(string cultureName)
    {
        _isApplyingCulture = true;
        SelectedCultureName = cultureName;
        _isApplyingCulture = false;
    }

    private void ApplySyncCenterSnapshot(ShellSyncCenterSnapshot snapshot)
    {
        _syncOrchestrator?.ApplySyncCenterSnapshot(snapshot);
    }

    private void RefreshClock()
    {
        CurrentTime = DateTimeOffset.Now.ToString("yyyy-MM-dd HH:mm:ss");
    }

    private void BeginInitialCatalogSync()
    {
        // 中文注释：在线时启动同步正在跑，由它的结果开始计时；离线跳过时，自动同步在恢复联网后补这一次。
        _catalogAutoSync.Arm(initialSyncStarted: Session.IsOnline);
        if (!Session.IsOnline)
        {
            return;
        }

        _ = TryInitialCatalogSyncAsync();
    }

    private void BeginSpecialProductsHomePreload()
    {
        if (SpecialProducts is null)
        {
            return;
        }

        _screenNavigator.PrepareCachedSpecialProductsScreen();
        _ = TryPreloadSpecialProductsHomeAsync();
    }

    private async Task PreloadStartupSpecialProductsDataAsync(AppStartupOptions startupOptions)
    {
        if (startupOptions.PreviewMode || SpecialProducts is null)
        {
            return;
        }

        var stopwatch = Stopwatch.StartNew();
        ConsoleLog.Write("SpecialProducts", $"startup data preload start store={Session.StoreCode}");
        try
        {
            _screenNavigator.PrepareCachedSpecialProductsScreen();
            // 启动阶段只预加载特殊商品数据，图片缩略图留给页面进入后异步加载。
            await SpecialProducts.PreloadAsync(CancellationToken.None);
            stopwatch.Stop();
            ConsoleLog.Write(
                "SpecialProducts",
                $"startup data preload completed store={Session.StoreCode} items={SpecialProducts.SpecialItems.Count} elapsedMs={stopwatch.ElapsedMilliseconds}");
        }
        catch (Exception ex)
        {
            stopwatch.Stop();
            ConsoleLog.Write(
                "SpecialProducts",
                $"startup data preload failed store={Session.StoreCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
        }
    }

    private async Task TryPreloadSpecialProductsHomeAsync()
    {
        try
        {
            if (SpecialProducts is not null)
            {
                await SpecialProducts.PreloadFirstPageThumbnailsAsync(CancellationToken.None);
            }
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("SpecialProducts", $"startup home preload failed store={Session.StoreCode} error={ex.Message}");
        }
    }

    private async Task<bool> RefreshOnlineStateAsync(CancellationToken cancellationToken)
    {
        return await RefreshOnlineStateAsync(cancellationToken, autoRetryOrders: false);
    }

    private async Task<bool> RefreshOnlineStateAsync(CancellationToken cancellationToken, bool autoRetryOrders)
    {
        Task<bool> refreshTask;
        lock (_connectivityRefreshSync)
        {
            if (IsLifetimeEnding || _connectivityRefreshTask is not null)
            {
                return Session.IsOnline;
            }

            var publicationGate = new TaskCompletionSource(
                TaskCreationOptions.RunContinuationsAsynchronously);
            refreshTask = RefreshOnlineStateAfterPublicationAsync(
                publicationGate.Task,
                cancellationToken,
                autoRetryOrders);
            _connectivityRefreshTask = refreshTask;
            publicationGate.TrySetResult();
        }

        try
        {
            return await refreshTask;
        }
        finally
        {
            lock (_connectivityRefreshSync)
            {
                if (ReferenceEquals(_connectivityRefreshTask, refreshTask))
                {
                    _connectivityRefreshTask = null;
                }
            }
        }
    }

    private async Task<bool> RefreshOnlineStateAfterPublicationAsync(
        Task publicationGate,
        CancellationToken cancellationToken,
        bool autoRetryOrders)
    {
        await publicationGate;
        return await RefreshOnlineStateCoreAsync(cancellationToken, autoRetryOrders);
    }

    private async Task<bool> RefreshOnlineStateCoreAsync(CancellationToken cancellationToken, bool autoRetryOrders)
    {
        using var linkedCancellation = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            _shutdownCancellation.Token);
        var refreshCancellation = linkedCancellation.Token;
        try
        {
            // 联网三态：服务器连不上时再分「有网络」和「没有网络」，付款页据此决定哪些付款方式能用。
            var linkState = await _connectivityApiClient.CheckLinkStateAsync(refreshCancellation);
            var isOnline = linkState == PosLinkState.Online;
            if (!TryApplyConnectivityState(isOnline, linkState != PosLinkState.NoNetwork))
            {
                return Session.IsOnline;
            }

            if (IsLifetimeEnding)
            {
                return Session.IsOnline;
            }

            await ReportRuntimeStatusSafeAsync(isOnline, refreshCancellation);
            if (IsLifetimeEnding)
            {
                return Session.IsOnline;
            }

            if (isOnline && autoRetryOrders)
            {
                // 中文注释：autoRetryOrders=true 即启动后首次探测和 15 秒定时探测（后台例行刷新）。
                // 小票资料同步放在待传订单重试之前：它每 4 拍才真正请求一次、单轮有 20 秒预算，
                // 而订单重试可能很久，不能让总部下发的资料被它拖慢生效。
                await TrySyncReceiptProfileAsync(refreshCancellation);
                // 总部下发的业务开关紧跟在小票资料之后：同样每 4 拍才真正请求一次，且同样要先于订单重试生效。
                await TrySyncPosSettingsAsync(refreshCancellation);
                // 收银屏消息每一拍都拉（带指纹，没变化时服务端只回一个标记）；同样先于订单重试，消息要尽快上屏。
                await TrySyncScreenMessagesAsync(refreshCancellation);
                // 促销同样放在订单重试之前：PDA / 后台新建的促销要尽快在收银端生效。
                await TryRefreshPromotionsAsync(refreshCancellation);
                await TryAutoRetryPendingOrdersAsync(refreshCancellation);
                await TryCheckSquareRefundSettlementsAsync(refreshCancellation);
            }

            return isOnline;
        }
        catch (OperationCanceledException) when (IsLifetimeEnding)
        {
            return Session.IsOnline;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (IsLifetimeEnding)
            {
                return Session.IsOnline;
            }

            // API 探测失败只代表当前离线，不能阻断已授权设备继续使用本地缓存收银。
            ConsoleLog.Write("Connectivity", $"online check failed; fallback offline error={ex.Message}");
            if (!TryApplyConnectivityState(false))
            {
                return Session.IsOnline;
            }

            if (IsLifetimeEnding)
            {
                return Session.IsOnline;
            }

            await ReportRuntimeStatusSafeAsync(false, refreshCancellation);
            return false;
        }
    }

    /// <param name="isNetworkAvailable">设备有没有网络；null 表示这次没测到（探测本身出错），沿用上一次的结论。</param>
    private bool TryApplyConnectivityState(bool isOnline, bool? isNetworkAvailable = null)
    {
        lock (_connectivityRefreshSync)
        {
            if (IsLifetimeEnding)
            {
                return false;
            }

            // 服务器连得上就一定有网络；连不上时才采用设备网络的探测结果。
            var networkAvailable = isOnline || (isNetworkAvailable ?? Session.IsNetworkAvailable);
            if (Session.IsOnline != isOnline || Session.IsNetworkAvailable != networkAvailable)
            {
                Session = Session with { IsOnline = isOnline, IsNetworkAvailable = networkAvailable };
            }
        }

        // 总部下发的开关：在线锁定、离线解锁，与状态栏「在线 / 离线」同一个判断；状态没变时服务内部不会再通知。
        _posSettingsService?.ReportConnectivity(isOnline);
        return true;
    }

    private async Task TryInitialCatalogSyncAsync()
    {
        var hasLocalCatalogItems = await _catalogStartupCoordinator.HasLocalCatalogItemsAsync(Session.StoreCode);
        var syncMode = hasLocalCatalogItems ? "background-refresh" : "initial-full-download";
        try
        {
            // 启动后的商品同步已在 POS 显示之后执行，不能再用启动超时截断，避免半包缓存反复无法补全。
            ConsoleLog.Write(
                "CatalogSync",
                $"initial sync mode={syncMode} localItemCount={(hasLocalCatalogItems ? ">0" : "0")} timeoutSeconds=none");
            var cachedItems = await SyncCatalogAndReloadAsync(CancellationToken.None);
            PosTerminal?.LoadMatches(cachedItems);
            PosTerminal?.RefreshCart();
            CashPayment?.RefreshCart();
        }
        catch (OperationCanceledException)
        {
            ConsoleLog.Write("CatalogSync", $"initial sync canceled mode={syncMode} timeoutSeconds=none");
            StatusMessage = hasLocalCatalogItems
                ? _localization.T("main.catalogSync.timedOut")
                : _localization.T("main.catalogSync.initialDownloadTimedOut");
        }
        catch (Exception ex)
        {
            var statusKey = hasLocalCatalogItems
                ? "main.catalogSync.failed"
                : "main.catalogSync.initialDownloadFailed";
            StatusMessage = string.Format(_localization.CurrentCulture, _localization.T(statusKey), ex.Message);
        }
    }

    /// <summary>
    /// 挂在连接探测流程里同步总部下发的小票资料。放在探测任务内部，shutdown 取消令牌会同步取消它，
    /// 且 shutdown 令牌源要等探测任务结束才释放，不会在同步进行时被销毁。失败只记日志，不影响探测。
    /// </summary>
    private async Task TrySyncReceiptProfileAsync(CancellationToken cancellationToken)
    {
        if (_receiptProfileSyncService is null || IsLifetimeEnding)
        {
            return;
        }

        try
        {
            await _receiptProfileSyncService.RunScheduledTickAsync(cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested || IsLifetimeEnding)
        {
            // 关闭时的预期取消。
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("ReceiptProfile", $"scheduled sync failed error={ex.GetType().Name}");
        }
    }

    /// <summary>挂在连接探测流程里同步总部下发的业务开关；失败只记日志，不影响探测。</summary>
    private async Task TrySyncPosSettingsAsync(CancellationToken cancellationToken)
    {
        if (_posSettingsService is null || IsLifetimeEnding)
        {
            return;
        }

        try
        {
            await _posSettingsService.RunScheduledTickAsync(cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested || IsLifetimeEnding)
        {
            // 关闭时的预期取消。
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("PosSettings", $"scheduled sync failed error={ex.GetType().Name}");
        }
    }

    /// <summary>
    /// 搭探测节拍定时刷新本店促销：PDA / 后台新增或修改促销后，收银端不必重启或手动同步。
    /// 付款界面不刷新（避免付款中合计变化），到点状态保留，离开付款界面后的下一拍补刷；
    /// 失败只记日志，沿用本地缓存，下一轮重试。
    /// </summary>
    private async Task TryRefreshPromotionsAsync(CancellationToken cancellationToken)
    {
        var storeCode = Session.StoreCode;
        if (IsLifetimeEnding || string.IsNullOrWhiteSpace(storeCode))
        {
            return;
        }

        if (_promotionRefreshTicks < PromotionRefreshTicksPerRound)
        {
            _promotionRefreshTicks++;
        }

        if (_promotionRefreshTicks < PromotionRefreshTicksPerRound || CurrentScreen is PaymentViewModel)
        {
            return;
        }

        _promotionRefreshTicks = 0;
        try
        {
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            budget.CancelAfter(PromotionRefreshBudget);
            var changed = await _shellCatalogService.RefreshPromotionsAsync(storeCode, budget.Token);
            if (changed)
            {
                ConsoleLog.Write("Promotion", $"scheduled refresh applied new rules store={storeCode}");
                PosTerminal?.RefreshCart();
                CashPayment?.RefreshCart();
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested || IsLifetimeEnding)
        {
            // 关闭或外层取消：不是刷新失败，交给外层处理。
            throw;
        }
        catch (Exception ex)
        {
            // 含单轮预算超时：保留本地旧缓存，下一轮再试。
            ConsoleLog.Write("Promotion", $"scheduled refresh failed store={storeCode} error={ex.GetType().Name}");
        }
    }

    private Task TryAutoRetryPendingOrdersAsync(CancellationToken cancellationToken) =>
        _syncOrchestrator?.TryAutoRetryPendingAsync(cancellationToken) ?? Task.CompletedTask;

    private Task<RemoteLookupRefreshResult> RefreshRemoteLookupAsync(
        string storeCode,
        string lookupCode,
        CancellationToken cancellationToken)
    {
        return _remoteLookupRefresh.RefreshLookupAsync(storeCode, lookupCode, cancellationToken);
    }

    private Task<IReadOnlyList<SellableItemDto>> SyncCatalogAndReloadAsync(CancellationToken cancellationToken)
    {
        return SyncCatalogAndReloadAsync(forceFullDownload: false, cancellationToken);
    }

    private Task<IReadOnlyList<SellableItemDto>> ResetCatalogAndReloadAsync(CancellationToken cancellationToken)
    {
        return SyncCatalogAndReloadAsync(forceFullDownload: true, cancellationToken);
    }

    private async Task<IReadOnlyList<SellableItemDto>> SyncCatalogAndReloadAsync(
        bool forceFullDownload,
        CancellationToken cancellationToken)
    {
        var progress = new Progress<CatalogSyncProgress>(ApplyCatalogDownloadProgress);
        try
        {
            var items = await _shellCatalogService.SyncCatalogAndReloadAsync(
                Session.StoreCode,
                forceFullDownload,
                progress,
                cancellationToken);
            // 中文注释：启动、手动、重置同步成功都让自动同步重新计时，并清掉白天推迟的全量。
            _catalogAutoSync.RecordSucceeded();
            return items;
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception)
        {
            _catalogAutoSync.RecordFailed();
            throw;
        }
    }

    private void ApplyCatalogDownloadProgress(CatalogSyncProgress progress)
    {
        _catalogDownloadHideTimer.Stop();
        IsCatalogDownloadProgressVisible = true;
        IsCatalogDownloadProgressFailed = progress.Stage == CatalogSyncProgressStage.Failed;

        if (progress.Stage == CatalogSyncProgressStage.Failed)
        {
            CatalogDownloadProgressText = _localization.T("shell.catalogDownload.failed");
            CatalogDownloadProgressDetailText = progress.ErrorMessage ?? string.Empty;
            StartCatalogDownloadHideTimer(TimeSpan.FromSeconds(15));
            return;
        }

        var stagePercent = CalculateCatalogDownloadStagePercent(progress);
        CatalogDownloadProgressValue = stagePercent;

        if (progress.Stage is CatalogSyncProgressStage.Preparing or CatalogSyncProgressStage.Comparing)
        {
            var stageTitleKey = progress.Stage == CatalogSyncProgressStage.Preparing
                ? "shell.catalogDownload.preparing"
                : "shell.catalogDownload.comparing";
            CatalogDownloadProgressText = string.Format(
                _localization.CurrentCulture,
                "{0} {1}%",
                _localization.T(stageTitleKey),
                stagePercent);
            CatalogDownloadProgressDetailText = string.Format(
                _localization.CurrentCulture,
                _localization.T("shell.catalogDownload.compareDetail"),
                progress.ComparedCount,
                progress.ComparePages,
                progress.UpsertedCount,
                progress.DeletedCount,
                FormatElapsed(progress.ElapsedMilliseconds));
            return;
        }

        var titleKey = progress.Stage == CatalogSyncProgressStage.Completed
            ? "shell.catalogDownload.completed"
            : "shell.catalogDownload.downloading";
        CatalogDownloadProgressText = string.Format(
            _localization.CurrentCulture,
            _localization.T(titleKey),
            stagePercent);
        CatalogDownloadProgressDetailText = string.Format(
            _localization.CurrentCulture,
            _localization.T("shell.catalogDownload.detail"),
            progress.DownloadedCount,
            progress.TotalCount,
            progress.RemotePages,
            progress.UpsertedCount,
            progress.DeletedCount,
            FormatElapsed(progress.ElapsedMilliseconds));

        if (progress.Stage == CatalogSyncProgressStage.Completed)
        {
            StartCatalogDownloadHideTimer(TimeSpan.FromSeconds(5));
        }
    }

    private static int CalculateCatalogDownloadStagePercent(CatalogSyncProgress progress)
    {
        // 核对和下载分别按当前阶段计算，阶段切换时允许重新从 0% 开始。
        return progress.Stage switch
        {
            CatalogSyncProgressStage.Preparing => 0,
            CatalogSyncProgressStage.Comparing when progress.TotalCount <= 0 => 0,
            CatalogSyncProgressStage.Comparing => Math.Clamp(
                (int)(progress.ComparedCount * 100L / progress.TotalCount),
                0,
                100),
            CatalogSyncProgressStage.Completed => 100,
            _ => Math.Clamp(progress.Percent, 0, 100)
        };
    }

    private void StartCatalogDownloadHideTimer(TimeSpan interval)
    {
        _catalogDownloadHideTimer.Interval = interval;
        _catalogDownloadHideTimer.Start();
    }

    private string FormatElapsed(long elapsedMilliseconds)
    {
        return string.Format(
            _localization.CurrentCulture,
            _localization.T("shell.catalogDownload.elapsedSeconds"),
            elapsedMilliseconds / 1000d);
    }

    private async Task<IReadOnlyList<SellableItemDto>> ReloadCatalogIndexAsync(CancellationToken cancellationToken = default)
    {
        return await ReloadCatalogIndexAsync(Session.StoreCode, cancellationToken);
    }

    private async Task<IReadOnlyList<SellableItemDto>> ReloadCatalogIndexAsync(string storeCode, CancellationToken cancellationToken)
    {
        return await _shellCatalogService.LoadLocalCatalogAsync(storeCode, cancellationToken);
    }

    private void PrewarmCustomerDisplay() => _customerDisplayShellController.Prewarm();

    private async Task BeginDeviceReregistrationFromPosAsync()
    {
        await BeginDeviceReregistrationAsync();
    }

    private async Task<DeviceReregistrationStartResult> BeginDeviceReregistrationAsync()
    {
        var blocked = await _deviceReregistrationCoordinator.CheckCanBeginAsync();
        if (blocked is not null)
        {
            return blocked;
        }

        var startupOptions = _startupOptions ?? new AppStartupOptions([], false, null, null);
        DeviceRegistration = CreateDeviceRegistrationViewModel(startupOptions);
        _startupActivationRecoveryMode = null;
        _startupActivationRecoveryIsUnreadable = false;
        _pendingDeviceRegistrationCache = null;
        _deviceRegistrationStoreLoadTask = null;
        _screenNavigator.ClearCashPaymentCache();
        DeviceRegistration.PrepareReregister(Session.StoreCode);
        IsDeviceReregistrationDialogOpen = true;
        return DeviceReregistrationStartResult.StartedWith(DeviceRegistration.StatusMessage);
    }

    private void ApplyDeviceReregistered()
    {
        // 审批制换绑提交后立即清除授权，只能以原终端身份记录；审批通过后设备号会变，
        // 这条记录可能无法再上传，但仍保留在本机审计库中。
        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.DeviceReregister,
            "Succeeded",
            Session,
            reasonCode: "SUBMITTED_PENDING_APPROVAL");
        _deviceReregistrationCoordinator.ClearAuthorization();
        _posPostShowStartupTask = null;
        CancelStartupCatalogIndexLoad();
        _screenNavigator.ClearScreens();
        _screenNavigator.SetCachedPosTerminalScreen(null);
        _screenNavigator.SetCachedSpecialProductsScreen(null);
        _screenNavigator.PosTerminal = null;
        _screenNavigator.SpecialProducts = null;
        _screenNavigator.InstallmentCenter = null;
        _screenNavigator.InstallmentCreate = null;
        _screenNavigator.ReceiptReturns = null;
        _screenNavigator.TransactionHistory = null;
        _lastCompletedOrder = null;
        _cart.Clear();
        SetCustomerDisplayWindowMode(CustomerDisplayWindowMode.Closed, CurrentOwner);
        StatusMessage = _deviceReregistrationCoordinator.SubmittedStatusMessage;
    }

    private void CancelDeviceReregistration()
    {
        var wasCurrentScreen = ReferenceEquals(CurrentScreen, DeviceRegistration);
        if (PosTerminal is null)
        {
            IsDeviceReregistrationDialogOpen = false;
            DeviceRegistration = null;
            return;
        }

        DeviceRegistration = null;
        IsDeviceReregistrationDialogOpen = false;
        _deviceRegistrationStoreLoadTask = null;
        if (wasCurrentScreen)
        {
            _screenNavigator.ShowPos();
        }
        StatusMessage = _deviceReregistrationCoordinator.CancelStatusMessage;
    }

    private void OnCartChanged(object? sender, EventArgs e)
    {
        _screenNavigator.RefreshCartRelatedState();
        _screenNavigator.LoadCustomerDisplayFromCart();
        // 中文注释：底部更新提示条据此决定给“安装更新”按钮还是“交易完成后可安装”。
        AppUpdate.IsTransactionInProgress = !_cart.IsEmpty;
    }

    private Task<bool> RecoverCardPaymentAttemptAsync(bool navigateToPaymentOnDraft) =>
        _cardRecoveryPresenter?.RecoverCardPaymentAttemptAsync(navigateToPaymentOnDraft) ?? Task.FromResult(false);

    private async Task RecoverStartupCardPaymentAttemptAsync()
    {
        if (Session.CashierSession is null)
        {
            // 启动阶段只统计异常数量；等收银员身份建立后再按当前门店、设备与环境查询。
            _startupCardRecoveryPendingAfterCashierLogin = true;
            return;
        }

        _startupCardRecoveryPendingAfterCashierLogin = false;
        await RunStartupCardAutoRecoveryAsync();
        await RefreshCardRecoveryCountAsync();
    }

    private async Task RecoverPendingStartupCardPaymentAttemptAfterLoginAsync()
    {
        if (!_startupCardRecoveryPendingAfterCashierLogin)
        {
            return;
        }

        // pending 只消费一次：先静默恢复确定性记录（已批准待建单/待收尾/已完成未 ack），再刷新异常数量；
        // 不查询终端、不重发扣款，也不弹阻断对话框，结果未知的记录仍留给异常中心。
        _startupCardRecoveryPendingAfterCashierLogin = false;
        await RunStartupCardAutoRecoveryAsync();
        await RefreshCardRecoveryCountAsync();
    }

    // 自动恢复可能要向 Linkly 补 ack（网络请求），启动不能被它拖住：超过等待时间就让它在后台继续，
    // 完成后自己刷新数量；任何异常都只记日志，不影响收银。
    private static readonly TimeSpan StartupCardAutoRecoveryWait = TimeSpan.FromSeconds(5);

    private async Task RunStartupCardAutoRecoveryAsync()
    {
        var recovery = AutoRecoverDeterministicCardAttemptsAsync();
        try
        {
            await recovery.WaitAsync(StartupCardAutoRecoveryWait);
        }
        catch (TimeoutException)
        {
            ConsoleLog.Write(
                "CardRecovery",
                $"startup auto recovery still running after {StartupCardAutoRecoveryWait.TotalSeconds:0}s, continuing in background");
        }
    }

    private async Task AutoRecoverDeterministicCardAttemptsAsync()
    {
        if (_cardPaymentRecoveryService is null)
        {
            return;
        }

        try
        {
            var summary = await _cardPaymentRecoveryService.AutoRecoverDeterministicAsync(
                Session,
                CancellationToken.None);
            if (summary.RecoveredOrders > 0)
            {
                // 不回写 summary.UpdatedSession：它是启动时刻的会话快照，后台跑完时收银员可能已经切换；
                // 待同步数量由下面的 RefreshPendingSyncAsync 刷新。
                StatusMessage = string.Format(
                    _localization.CurrentCulture,
                    _localization.T("cardRecovery.auto.recoveredOrders"),
                    summary.RecoveredOrders);
                await RefreshPendingSyncAsync();
            }

            if (summary.Examined > 0)
            {
                // 调用方在等待超时后会先刷新一次数量；真正有记录被处理时这里再刷新，保证角标跟上后台完成的结果。
                await RefreshCardRecoveryCountAsync();
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 自动恢复失败不能阻断收银；记录仍在异常中心队列里，可手动恢复。
            ConsoleLog.Write(
                "CardRecovery",
                $"startup auto recovery failed store={Session.StoreCode} device={Session.DeviceCode} error={ex.GetType().Name}: {ex.Message}");
        }
    }

    private void OnCashierSessionRejected(object? sender, CashierSessionRejectedEventArgs eventArgs)
    {
        var dispatcher = _uiDispatcher;
        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            _ = dispatcher.InvokeAsync(
                () => ApplyRejectedCashierSessionSafe(eventArgs.RejectedSession),
                DispatcherPriority.DataBind);
            return;
        }

        ApplyRejectedCashierSessionSafe(eventArgs.RejectedSession);
    }

    private void ApplyRejectedCashierSessionSafe(CashierSessionDto rejectedSession)
    {
        try
        {
            ApplyRejectedCashierSession(rejectedSession);
        }
        catch (Exception ex)
        {
            // 后台刷新事件不得把异常逃逸到 WPF Dispatcher，否则会导致整个 POS 退出。
            ConsoleLog.WriteError(
                "CashierSession",
                "同步收银员会话失效状态失败。",
                exception: ex);
        }
    }

    private void ApplyRejectedCashierSession(CashierSessionDto rejectedSession)
    {
        var shellCashier = Session.CashierSession;
        if (IsLifetimeEnding ||
            _cashierSessionContext.CurrentSession is not null ||
            shellCashier is null ||
            !HasSameCashierScope(shellCashier, rejectedSession))
        {
            return;
        }

        RevokeOperationAuthorizationsForSessionChange();
        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.CashierLogout,
            "Succeeded",
            CreateCashierLoginAuditSession(shellCashier),
            reasonCode: "SESSION_REJECTED");

        // 服务端已明确拒绝会话时，界面与鉴权上下文必须一起退回扫码登录；购物车和设备授权保持不变。
        _cashierSessionContext.Clear();
        Session = Session with
        {
            CashierId = string.Empty,
            CashierName = string.Empty,
            CashierSession = null
        };
        CashierBarcodeInput = string.Empty;
        StatusMessage = _localization.T("shell.cashierLogin.status.sessionExpired");
        _ = ReportRuntimeStatusSafeAsync(Session.IsOnline, CancellationToken.None, clearCashier: true);
    }

    private static bool HasSameCashierScope(
        CashierSessionDto left,
        CashierSessionDto right)
    {
        return string.Equals(left.UserGuid, right.UserGuid, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(left.StoreCode, right.StoreCode, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(left.DeviceCode, right.DeviceCode, StringComparison.OrdinalIgnoreCase);
    }

    private async Task TryCheckSquareRefundSettlementsAsync(CancellationToken cancellationToken)
    {
        if (_squareRefundSettlementService is null ||
            DateTimeOffset.UtcNow - _lastRefundSettlementCheckAt < RefundSettlementCheckInterval)
        {
            return;
        }

        _lastRefundSettlementCheckAt = DateTimeOffset.UtcNow;
        try
        {
            var result = await _squareRefundSettlementService.CheckPendingAsync(Session, cancellationToken: cancellationToken);
            if (result.Failed > 0)
            {
                // 退货已完成但 Square 拒绝退款：刷新收银页的异常中心角标，提醒主管改用其他方式退给顾客。
                await RefreshCardRecoveryCountAsync();
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 结算跟踪失败不影响收银；下一个周期再查。
            ConsoleLog.Write(
                "SquareRefundSettlement",
                $"background check failed store={Session.StoreCode} device={Session.DeviceCode} error={ex.GetType().Name}: {ex.Message}");
        }
    }

    // 设备重注册前置检查：本机（当前门店/设备/环境）是否还有未结卡交易。读取失败时抛出，由协调器失败关闭。
    private async Task<bool> HasUnresolvedCardAttemptsAsync(CancellationToken cancellationToken)
    {
        if (_cardPaymentRecoveryService is null)
        {
            return false;
        }

        var openAttempts = await _cardPaymentRecoveryService.ListOpenAsync(Session, cancellationToken);
        return openAttempts.Count > 0;
    }

    private async Task RefreshCardRecoveryCountAsync()
    {
        if (_cardPaymentRecoveryService is null || PosTerminal is null)
        {
            return;
        }

        try
        {
            var openAttempts = await _cardPaymentRecoveryService.ListOpenAsync(Session, CancellationToken.None);
            // 已完成退货但 Square 拒绝的退款同样需要主管处理，计入角标。
            var settlementFailures = _squareRefundSettlementService is null
                ? 0
                : await _squareRefundSettlementService.CountUnhandledFailuresAsync(Session, CancellationToken.None);
            PosTerminal.CardRecoveryOpenCount = openAttempts.Count + settlementFailures;
        }
        catch (Exception ex)
        {
            // 异常中心不可用不能阻断收银；保留现有数量并记录诊断，稍后可在专门页面手动刷新。
            ConsoleLog.Write(
                "CardRecovery",
                $"startup queue scan failed store={Session.StoreCode} device={Session.DeviceCode} error={ex.GetType().Name}: {ex.Message}");
        }
    }

    private async Task HandleCardRecoveryCenterResultAsync(
        CardRecoveryAttemptKey selectedKey,
        CardPaymentRecoveryResult result)
    {
        try
        {
            await HandleCardRecoveryCenterResultCoreAsync(selectedKey, result);
        }
        finally
        {
            // 中文注释：「立即检查状态」收尾（如确认未付款后的收尾待处理）会让本地队列变空，但这条路径不经过「返回」，
            // 主页角标因此停在旧数字。无论哪种结果都按本地队列全量重算一次（内部已吞掉异常，不影响收银）。
            await RefreshCardRecoveryCountAsync();
        }
    }

    private async Task HandleCardRecoveryCenterResultCoreAsync(
        CardRecoveryAttemptKey selectedKey,
        CardPaymentRecoveryResult result)
    {
        if (result.Outcome == CardPaymentRecoveryOutcome.DraftRestored)
        {
            // Recovery Center 与启动恢复共用同一条原子交接，不能再次手工投影并绕过 owner 收尾。
            var presenter = _cardRecoveryPresenter ??
                throw new InvalidOperationException("Card recovery presenter is unavailable.");
            var postCommitWarning =
                await presenter.HandoffRecoveredCardDraftFromRecoveryCenterAsync(result);
            if (!string.IsNullOrWhiteSpace(postCommitWarning))
            {
                // 让异常中心显示“已提交但仍锁定”的明确告警，不能回退成普通成功提示。
                throw new CardRecoveryDraftHandoffPostCommitException(postCommitWarning);
            }

            return;
        }

        if (result.UpdatedSession is not null)
        {
            await ExecuteCardRecoveryPostResultStepAsync(
                "apply-updated-session",
                () =>
                {
                    Session = result.UpdatedSession;
                    return Task.CompletedTask;
                },
                allowPaymentCompletedWarning: result.Outcome == CardPaymentRecoveryOutcome.OrderCompleted);
        }

        await ExecuteCardRecoveryPostResultStepAsync(
            "set-result-status",
            () =>
            {
                StatusMessage = result.Message;
                return Task.CompletedTask;
            },
            allowPaymentCompletedWarning: result.Outcome == CardPaymentRecoveryOutcome.OrderCompleted);
        if (result.Outcome == CardPaymentRecoveryOutcome.OrderCompleted)
        {
            if (result.Order is not null)
            {
                _lastCompletedOrder = result.Order;
            }

            var cachedCashPayment = _screenNavigator.CachedCashPaymentScreen;
            var paymentRecoveryIdentity = cachedCashPayment?.CreateCardPaymentHandoffRequest();
            var recoveredPaymentKey = selectedKey.Processor switch
            {
                CardProcessorKind.Linkly => $"CARD_ATTEMPT:{selectedKey.AttemptGuid:N}",
                CardProcessorKind.Square => $"SQUARE_ATTEMPT:{selectedKey.AttemptGuid:N}",
                CardProcessorKind.Zeller => CashPaymentWorkflowService.FormatZellerAttemptTenderKey(selectedKey.AttemptGuid),
                _ => null
            };
            // 中文注释：批准后的落盘异常只有冻结订单身份；补单须同时匹配订单和所选 attempt 的付款证据。
            var completedPersistenceOrder = cachedCashPayment?.IsCardPaymentRecoveryRequired == true &&
                paymentRecoveryIdentity?.RecoveryOrderGuid is { } recoveryOrderGuid &&
                recoveryOrderGuid != Guid.Empty &&
                recoveredPaymentKey is not null &&
                result.Order?.OrderGuid == recoveryOrderGuid &&
                result.Order.Payments.Any(payment =>
                    payment.Method == PaymentMethodKind.Card &&
                    string.Equals(payment.IdempotencyKey, recoveredPaymentKey, StringComparison.Ordinal));
            if (cachedCashPayment is not null &&
                ReferenceEquals(cachedCashPayment, CashPayment) &&
                (paymentRecoveryIdentity?.RecoveryAttemptKey == selectedKey || completedPersistenceOrder))
            {
                // 只有核心购物车和 tender 都确认清空后，付款页才会释放同 key 锁；失败时继续 fail-closed。
                await ExecuteCardRecoveryPostResultStepAsync(
                    "complete-payment-handoff",
                    () =>
                    {
                        if (!cachedCashPayment.CompleteCardPaymentHandoff())
                        {
                            throw new InvalidOperationException("Card recovery payment handoff remained locked.");
                        }

                        if (cachedCashPayment.LastCardPaymentHandoffHadWarning)
                        {
                            throw new InvalidOperationException(
                                "Card recovery payment handoff completed with a UI follow-up warning.");
                        }

                        return Task.CompletedTask;
                    });
            }

            await ExecuteCardRecoveryPostResultStepAsync(
                "pos-cart-refresh",
                () =>
                {
                    PosTerminal?.RefreshCart();
                    return Task.CompletedTask;
                });
            await ExecuteCardRecoveryPostResultStepAsync(
                "cash-payment-cart-refresh",
                () =>
                {
                    CashPayment?.RefreshCart();
                    return Task.CompletedTask;
                });
            await ExecuteCardRecoveryPostResultStepAsync(
                "pending-sync-refresh",
                RefreshPendingSyncAsync);
            if (result.Order is { ActualAmount: < 0m } recoveredRefund)
            {
                // 中文注释：从恢复中心补完成的退款，和正常完成的退款一样自动出退款小票（含退款券券面）。
                // 排在界面收尾和待同步刷新之后：打印慢或失败只在状态栏留提示，不影响已经落库的退款。
                await ExecuteCardRecoveryPostResultStepAsync(
                    "refund-receipt-print",
                    () => PrintAutomaticallyAfterPaymentAsync(recoveredRefund));
            }

            return;
        }

    }

    private async Task ExecuteCardRecoveryPostResultStepAsync(
        string stage,
        Func<Task> action,
        bool allowPaymentCompletedWarning = true)
    {
        try
        {
            await action();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 金融结果已经确定；普通 UI/同步收尾异常只能告警并继续，不能回写异常中心为失败。
            if (allowPaymentCompletedWarning)
            {
                try
                {
                    SetPaymentCompletedWarning();
                }
                catch (Exception warningException) when (
                    warningException is not OutOfMemoryException and not StackOverflowException)
                {
                    // 告警本身也是 UI 收尾，失败时仍保留已经落库的金融结果。
                }
            }

            try
            {
                ConsoleLog.WriteError(
                    "CardRecovery",
                    $"card recovery post-result step failed stage={stage}",
                    null,
                    ex);
            }
            catch (Exception logException) when (
                logException is not OutOfMemoryException and not StackOverflowException)
            {
                // 日志订阅者失败不能中断后续收尾，也不能覆盖已确定的金融结果。
            }
        }
    }

    private Window? CurrentOwner => _windowOwnerProvider?.CurrentOwner;

    private void OnPaymentSuccessNewTransactionRequested(object? sender, EventArgs e)
    {
        _screenNavigator.ResetForNewTransaction();
    }

    private void OnPaymentSuccessPrintReceiptRequested(object? sender, EventArgs e)
    {
        _ = HandlePaymentSuccessPrintReceiptRequestedAsync();
    }

    private async Task HandlePaymentSuccessPrintReceiptRequestedAsync()
    {
        try
        {
            using var grant = await AuthorizeShellOperationAsync(
                Permissions.PosTerminal.Receipt.PrintLast,
                "print-payment-success-receipt");
            if (grant is null)
            {
                return;
            }

            using var activation = grant.Activate();
            await PrintPaymentSuccessReceiptAsync();
        }
        catch (Exception ex)
        {
            // 事件桥不得让授权、查询或打印异常逃逸到 Dispatcher，否则 WPF 会按未处理异常退出。
            var safeMessage = ex.GetType().Name;
            StatusMessage = string.Format(
                _localization.CurrentCulture,
                _localization.T("receipt.print.failed"),
                safeMessage);
            ConsoleLog.WriteError(
                "ReceiptPrint",
                $"payment success receipt print failed error={safeMessage}",
                exception: ex);
        }
    }

    private void OnCustomerDisplayClosed(object? sender, EventArgs e)
    {
        CustomerDisplayWindowMode = CustomerDisplayWindowMode.Closed;
    }

    private void OnCustomerDisplayFullscreenRequested(object? sender, EventArgs e)
    {
        // 与主窗口客显按钮同一条命令：先过客显管理权限，再切模式并同步按钮状态。
        if (ShowCustomerDisplayFullscreenCommand.CanExecute(null))
        {
            ShowCustomerDisplayFullscreenCommand.Execute(null);
        }
    }

    private void OnCustomerDisplaySwapScreensRequested(object? sender, EventArgs e)
    {
        // 客显上的互换按钮走同一条命令：先过客显管理权限，再互换并记住主窗口所在屏。
        if (SwapCustomerDisplayScreensCommand.CanExecute(null))
        {
            SwapCustomerDisplayScreensCommand.Execute(null);
        }
    }

    private void OnClockTimerTick(object? sender, EventArgs e)
    {
        RefreshClock();
        var now = DateTimeOffset.UtcNow;
        ExpireEmergencySessionIfNeeded(now);
        _ = AutoLogoutAfterDailyCloseSafeAsync(now);
        _ = RunScheduledRestartIfDueSafeAsync(now);
        _ = RunNightlyHibernateIfDueSafeAsync(now);
    }

    /// <summary>日结保存成功后由日结页调用：安排稍后自动登出当前收银员，返回等待时间；没有收银员登录时返回 null。</summary>
    internal TimeSpan? ScheduleAutoLogoutAfterDailyClose(DateTimeOffset? restartAt) =>
        ScheduleAutoLogoutAfterDailyClose(restartAt, DateTimeOffset.UtcNow);

    internal TimeSpan? ScheduleAutoLogoutAfterDailyClose(DateTimeOffset? restartAt, DateTimeOffset nowUtc)
    {
        var cashier = _cashierSessionContext.CurrentSession ?? Session.CashierSession;
        if (cashier is null || IsLifetimeEnding)
        {
            return null;
        }

        var delay = _dailyCloseAutoLogout.Schedule(
            DailyCloseAutoLogoutTracker.CreateCashierKey(cashier.CashierId, cashier.UserGuid),
            _cart.Lines.Count,
            nowUtc,
            restartAt);
        ConsoleLog.WriteInformation(
            "DailyCloseAutoLogout",
            $"scheduled delaySeconds={delay.TotalSeconds:0} restartAt={restartAt?.ToString("O", System.Globalization.CultureInfo.InvariantCulture) ?? "none"}");
        StatusMessage = string.Format(
            _localization.CurrentCulture,
            _localization.T("shell.cashierLogin.status.autoLogoutPending"),
            (int)delay.TotalSeconds);
        return delay;
    }

    /// <summary>
    /// 时钟驱动：日结后的等待时间到了就自动登出（回到扫码登录）。收银员期间又开始收银或已换人则作废；
    /// 和手动锁屏一样只清收银员会话，购物车、离线缓存、设备授权原样保留。
    /// </summary>
    internal async Task AutoLogoutAfterDailyCloseIfDueAsync(DateTimeOffset nowUtc)
    {
        if (!_dailyCloseAutoLogout.IsPending || IsLifetimeEnding)
        {
            return;
        }

        var cashier = _cashierSessionContext.CurrentSession ?? Session.CashierSession;
        var payment = CachedCashPaymentScreen;
        var decision = _dailyCloseAutoLogout.Evaluate(
            nowUtc,
            cashier is null ? null : DailyCloseAutoLogoutTracker.CreateCashierKey(cashier.CashierId, cashier.UserGuid),
            _cart.Lines.Count,
            isPaymentActive: payment is not null &&
                (payment.IsCardPaymentInProgress || payment.IsPaymentInteractionLocked || payment.PaymentTenders.Count > 0),
            isScreenBusy: DailyClose?.IsBusy == true);
        if (decision == DailyCloseAutoLogoutDecision.Cancelled)
        {
            ConsoleLog.WriteInformation("DailyCloseAutoLogout", "cancelled: cashier resumed work or changed");
            return;
        }

        if (decision != DailyCloseAutoLogoutDecision.Logout)
        {
            return;
        }

        var message = _localization.T("shell.cashierLogin.status.autoLoggedOut");
        if (_dailyCloseAutoLogout.RestartAt is { } restartAt)
        {
            message += " " + string.Format(
                _localization.CurrentCulture,
                _localization.T("shell.cashierLogin.status.restartScheduled"),
                restartAt.ToLocalTime().ToString("HH:mm", System.Globalization.CultureInfo.InvariantCulture));
        }

        // 下一位收银员登录后直接回到收银台，而不是停在上一位的日结页。
        if (ReferenceEquals(CurrentScreen, DailyClose))
        {
            _screenNavigator.ShowPos();
        }

        ConsoleLog.WriteInformation("DailyCloseAutoLogout", "signed out after daily close");
        await SignOutCashierAsync("DAILY_CLOSE_AUTO_LOGOUT", message);
    }

    private async Task AutoLogoutAfterDailyCloseSafeAsync(DateTimeOffset nowUtc)
    {
        try
        {
            await AutoLogoutAfterDailyCloseIfDueAsync(nowUtc);
        }
        catch (Exception ex)
        {
            // 时钟回调不得把异常逃逸到 WPF Dispatcher。
            ConsoleLog.WriteError("DailyCloseAutoLogout", "auto logout after daily close failed", exception: ex);
        }
    }

    /// <summary>
    /// 每 30 秒问一次协调器：日结后排定的凌晨重启是否到时间（判定、安全检查、倒计时、审计都在协调器里）。
    /// 在 UI 线程上执行，倒计时浮层可以直接显示；同一时刻只跑一个检查。
    /// </summary>
    private async Task RunScheduledRestartIfDueSafeAsync(DateTimeOffset nowUtc)
    {
        if (IsLifetimeEnding ||
            _restartCoordinatorProvider is null ||
            nowUtc < _nextScheduledRestartCheckUtc ||
            Interlocked.Exchange(ref _scheduledRestartCheckRunning, 1) != 0)
        {
            return;
        }

        _nextScheduledRestartCheckUtc = nowUtc + ScheduledRestartCheckInterval;
        try
        {
            var coordinator = _restartCoordinatorProvider();
            if (coordinator is not null)
            {
                await coordinator.RunScheduledIfDueAsync(Session);
            }
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError("RestartAfterClose", "scheduled restart check failed", exception: ex);
        }
        finally
        {
            Volatile.Write(ref _scheduledRestartCheckRunning, 0);
        }
    }

    internal void ExpireEmergencySessionIfNeeded(DateTimeOffset now)
    {
        var contextCashier = _cashierSessionContext.CurrentSession;
        var cashier = contextCashier ?? Session.CashierSession;
        var rejectedByServer = contextCashier is null && cashier?.IsEmergencyOverride == true;
        if (cashier?.IsEmergencyOverride != true ||
            (!rejectedByServer && cashier.AuthorizationExpiresAtUtc > now))
        {
            return;
        }

        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.CashierLogout,
            "Succeeded",
            Session,
            reasonCode: "EMERGENCY_EXPIRED");
        _cashierSessionContext.Clear();
        Session = Session with
        {
            CashierId = string.Empty,
            CashierName = string.Empty,
            CashierSession = null
        };
        _screenNavigator.ApplySessionToScreens();
        OnPropertyChanged(nameof(IsCashierLoginOverlayOpen));
        StatusMessage = rejectedByServer
            ? "紧急登录已被服务端拒绝，请重新登录"
            : "紧急登录已到期，请重新登录";
    }

    private void OnConnectivityTimerTick(object? sender, EventArgs e)
    {
        ApplyConnectivityTimerInterval();
        _ = RefreshOnlineStateFromTimerSafeAsync();
        TryBeginScheduledCatalogSync();
    }

    /// <summary>
    /// 搭连通性探测节拍检查要不要做运行中的商品目录自动同步（节奏见 <see cref="CatalogAutoSyncScheduler"/>）。
    /// 只在收银主页空闲时开始，与 #1114 自动弹更新遮罩同一判定：购物车空、无付款进行或已收款、无确认框 / 授权框；
    /// 日结、交班、退货等页面都不算空闲。同步在后台进行、不报进度，失败只记日志，不打扰收银员。
    /// </summary>
    private void TryBeginScheduledCatalogSync()
    {
        var storeCode = Session.StoreCode;
        if (IsLifetimeEnding ||
            IsApiServerSwitching ||
            _startupOptions?.PreviewMode == true ||
            string.IsNullOrWhiteSpace(storeCode))
        {
            return;
        }

        _catalogAutoSyncIdleGuard ??= new ShellAppUpdateInstallSafetyGuard(_cart, this);
        var start = _catalogAutoSync.TryBegin(
            Session.IsOnline,
            _catalogAutoSyncIdleGuard.CanInterruptForUpdatePrompt(out _, out _),
            _shellCatalogService.IsCatalogSyncActive);
        if (start is null)
        {
            return;
        }

        lock (_connectivityRefreshSync)
        {
            if (IsLifetimeEnding)
            {
                _catalogAutoSync.Complete(CatalogAutoSyncOutcome.Canceled);
                return;
            }

            _catalogAutoSyncTask = RunScheduledCatalogSyncAsync(storeCode, start, _shutdownCancellation.Token);
        }
    }

    private async Task RunScheduledCatalogSyncAsync(
        string storeCode,
        CatalogAutoSyncStart start,
        CancellationToken cancellationToken)
    {
        var stopwatch = Stopwatch.StartNew();
        var outcome = CatalogAutoSyncOutcome.Failed;
        ConsoleLog.Write(
            "CatalogSync",
            $"scheduled sync start store={storeCode} reason={start.Reason} allowFullDownload={start.AllowFullDownload}");
        try
        {
            // 中文注释：让出当前探测节拍，同步本身在 ShellCatalogService 的后台线程上进行。
            await Task.Yield();
            await _shellCatalogService.SyncCatalogInBackgroundAsync(storeCode, start.AllowFullDownload, cancellationToken);
            outcome = CatalogAutoSyncOutcome.Succeeded;
            ConsoleLog.Write(
                "CatalogSync",
                $"scheduled sync completed store={storeCode} elapsedMs={stopwatch.ElapsedMilliseconds}");
            if (!IsLifetimeEnding)
            {
                // 中文注释：只重跑打开的搜索弹窗（与手动同步一致）；不调用 LoadMatches，也不碰购物车。
                PosTerminal?.RefreshOpenSearchMatches();
            }
        }
        catch (CatalogFullDownloadDeferredException ex)
        {
            outcome = CatalogAutoSyncOutcome.FullDownloadDeferred;
            ConsoleLog.Write(
                "CatalogSync",
                $"scheduled sync deferred full download store={storeCode} reason={ex.Reason} elapsedMs={stopwatch.ElapsedMilliseconds} next=quiet-hours-or-manual");
        }
        catch (OperationCanceledException)
        {
            outcome = CatalogAutoSyncOutcome.Canceled;
            ConsoleLog.Write(
                "CatalogSync",
                $"scheduled sync canceled store={storeCode} elapsedMs={stopwatch.ElapsedMilliseconds}");
        }
        catch (Exception ex)
        {
            // 中文注释：失败只记日志、按 5/10/20/30 分钟退避重试，本地目录与扫码索引保持原样。
            ConsoleLog.Write(
                "CatalogSync",
                $"scheduled sync failed store={storeCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            _catalogAutoSync.Complete(outcome);
        }
    }

    /// <summary>
    /// 按本地时间调整连通性定时器的间隔：夜间静默窗口内放慢到 5 分钟，窗口结束后恢复 15 秒。
    /// 付款等关键路径会主动检查在线状态，不依赖这个周期；这里只是后台保活 / 离线恢复 / 订单重试的节奏。
    /// </summary>
    private void ApplyConnectivityTimerInterval()
    {
        var interval = BackgroundPollingSchedule.GetInterval(DateTimeOffset.Now, ConnectivityNormalInterval);
        if (_connectivityTimer.Interval != interval)
        {
            _connectivityTimer.Interval = interval;
        }
    }

    private async Task RefreshOnlineStateFromTimerSafeAsync()
    {
        try
        {
            await RefreshOnlineStateAsync(CancellationToken.None, autoRetryOrders: true);
        }
        catch (OperationCanceledException) when (IsShutdownRequested)
        {
            // 关闭时的预期取消不能返回 Dispatcher。
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError("Connectivity", "connectivity timer refresh failed", null, ex);
        }
    }

    public async Task ReportOfflineForShutdownAsync(CancellationToken cancellationToken = default)
    {
        BeginShutdown();
        // 中文注释：取消 Task 即使超过 runtime-offline 的单步预算也继续由协调器观察；
        // 步骤 token 只能中止后续网络清理，不能丢弃迟到的终端 OOM/SO。
        await ObserveCriticalShutdownCancellationsAsync();
        if (!_shutdownLogoutRecorded && Session.CashierSession is not null)
        {
            _shutdownLogoutRecorded = true;
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.CashierLogout,
                "Succeeded",
                Session,
                reasonCode: "APP_SHUTDOWN");
        }

        cancellationToken.ThrowIfCancellationRequested();
        await ObserveConnectivityRefreshForShutdownAsync(cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        await ReportRuntimeStatusSafeAsync(
            false,
            cancellationToken,
            clearCashier: true,
            throwOnCancellation: true);
    }

    private async Task ObserveCriticalShutdownCancellationsAsync()
    {
        Task shellCancellationTask;
        Task paymentCancellationTask;
        lock (_connectivityRefreshSync)
        {
            shellCancellationTask = _shutdownCancellationTask;
            paymentCancellationTask = _paymentShutdownCancellationTask;
        }

        var fatalExceptionSource = new TaskCompletionSource<Exception>(
            TaskCreationOptions.RunContinuationsAsynchronously);
        var shellObservationTask = ObserveShutdownCancellationTaskAsync(
            shellCancellationTask,
            "main-view-model",
            fatalExceptionSource);
        var paymentObservationTask = ObserveShutdownCancellationTaskAsync(
            paymentCancellationTask,
            "payment-view-model",
            fatalExceptionSource);
        var allObservationTasks = Task.WhenAll(shellObservationTask, paymentObservationTask);

        await Task.WhenAny(allObservationTasks, fatalExceptionSource.Task);
        if (fatalExceptionSource.Task.IsCompletedSuccessfully)
        {
            var fatalException = await fatalExceptionSource.Task;
            ExceptionDispatchInfo.Capture(fatalException).Throw();
        }

        await allObservationTasks;
    }

    private static async Task ObserveShutdownCancellationTaskAsync(
        Task cancellationTask,
        string stage,
        TaskCompletionSource<Exception> fatalExceptionSource)
    {
        try
        {
            await cancellationTask.ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            var fatalException = FindFatalException(ex);
            if (fatalException is not null)
            {
                fatalExceptionSource.TrySetResult(fatalException);
                return;
            }

            ConsoleLog.WriteError(
                "Shutdown",
                $"shutdown cancellation observation failed stage={stage} error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }
    }

    private async Task ObserveConnectivityRefreshForShutdownAsync(CancellationToken cancellationToken)
    {
        Task<bool>? pendingRefresh;
        lock (_connectivityRefreshSync)
        {
            pendingRefresh = _connectivityRefreshTask;
        }

        if (pendingRefresh is null || pendingRefresh.IsCompleted)
        {
            return;
        }

        try
        {
            await pendingRefresh.WaitAsync(cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError("Connectivity", "closing connectivity refresh failed", null, ex);
        }
    }

    private bool IsShutdownRequested => Volatile.Read(ref _shutdownStarted) != 0;

    private bool IsLifetimeEnding =>
        IsShutdownRequested || Volatile.Read(ref _disposed) != 0;

    private async Task ReportRuntimeStatusSafeAsync(
        bool isOnline,
        CancellationToken cancellationToken,
        bool clearCashier = false,
        bool throwOnCancellation = false)
    {
        if (_runtimeStatusApiClient is null)
        {
            return;
        }

        try
        {
            var cashier = clearCashier ? null : Session.CashierSession ?? _cashierSessionContext.CurrentSession;
            // 中文注释：运行状态上报是后台看板信息，失败不能阻断本机收银和离线缓存流程。
            await _runtimeStatusApiClient.ReportAsync(
                new PosRuntimeStatusReport(
                    isOnline,
                    cashier?.CashierId,
                    cashier?.CashierName),
                cancellationToken);
            RecordRuntimeStatusReportSucceeded();
        }
        catch (OperationCanceledException) when (
            throwOnCancellation && cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // 关机/刷新被取消属于预期，不算上报失败。
        }
        catch (Exception ex)
        {
            RecordRuntimeStatusReportFailed(ex);
        }
    }

    private void RecordRuntimeStatusReportFailed(Exception exception)
    {
        lock (_runtimeStatusLogSync)
        {
            if (_runtimeStatusFailing)
            {
                _runtimeStatusFailedAttempts++;
                return;
            }

            _runtimeStatusFailing = true;
            _runtimeStatusFailingSinceUtc = DateTimeOffset.UtcNow;
            _runtimeStatusFailedAttempts = 1;
        }

        var statusCode = exception is System.Net.Http.HttpRequestException { StatusCode: { } status } ? (int)status : (int?)null;
        var reason = exception switch
        {
            TaskCanceledException => "timeout",
            System.Net.Http.HttpRequestException { StatusCode: not null } => "http-status",
            System.Net.Http.HttpRequestException => "network",
            _ => "unexpected"
        };
        ConsoleLog.WriteWarning(
            "RuntimeStatus",
            $"runtime status report failing reason={reason} status={statusCode?.ToString() ?? "-"} error={exception.GetType().Name}",
            new ApplicationLogContext(
                RequestPath: "api/v1/devices/runtime-status",
                RequestMethod: "POST",
                StatusCode: statusCode,
                Properties: new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase)
                {
                    ["reason"] = reason
                }),
            exception);
    }

    private void RecordRuntimeStatusReportSucceeded()
    {
        long offlineSeconds;
        int failedAttempts;
        lock (_runtimeStatusLogSync)
        {
            if (!_runtimeStatusFailing)
            {
                return;
            }

            offlineSeconds = (long)(DateTimeOffset.UtcNow - _runtimeStatusFailingSinceUtc).TotalSeconds;
            failedAttempts = _runtimeStatusFailedAttempts;
            _runtimeStatusFailing = false;
            _runtimeStatusFailedAttempts = 0;
        }

        ConsoleLog.WriteInformation(
            "RuntimeStatus",
            $"runtime status report recovered offlineSeconds={offlineSeconds} failedAttempts={failedAttempts}",
            new ApplicationLogContext(
                RequestPath: "api/v1/devices/runtime-status",
                RequestMethod: "POST",
                Properties: new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase)
                {
                    ["offlineSeconds"] = offlineSeconds,
                    ["attemptCount"] = failedAttempts
                }));
    }

    private static Task CancelForShutdownAsync(
        CancellationTokenSource cancellation,
        string stage)
    {
        return Task.Run(() =>
        {
            try
            {
                cancellation.Cancel();
            }
            catch (Exception ex)
            {
                var fatalException = FindFatalException(ex);
                if (fatalException is not null)
                {
                    // CancellationTokenSource 会聚合回调异常；致命异常必须以原实例穿过 shutdown coordinator。
                    ExceptionDispatchInfo.Capture(fatalException).Throw();
                }

                ConsoleLog.WriteError(
                    "Shutdown",
                    $"shutdown cancellation failed stage={stage} error={ex.GetType().Name} message={ex.Message}",
                    exception: ex);
            }
        });
    }

    private static Exception? FindFatalException(Exception exception)
    {
        if (exception is OutOfMemoryException or StackOverflowException)
        {
            return exception;
        }

        if (exception is AggregateException aggregateException)
        {
            foreach (var innerException in aggregateException.InnerExceptions)
            {
                var fatalException = FindFatalException(innerException);
                if (fatalException is not null)
                {
                    return fatalException;
                }
            }

            return null;
        }

        return exception.InnerException is null
            ? null
            : FindFatalException(exception.InnerException);
    }

    private void DisposeShutdownCancellationWhenSafe()
    {
        Task cancellationTask;
        Task<bool>? connectivityRefreshTask;
        Task catalogAutoSyncTask;
        lock (_connectivityRefreshSync)
        {
            cancellationTask = _shutdownCancellationTask;
            connectivityRefreshTask = _connectivityRefreshTask;
            catalogAutoSyncTask = _catalogAutoSyncTask;
        }

        _ = DisposeShutdownCancellationWhenSafeAsync(
            cancellationTask,
            connectivityRefreshTask,
            catalogAutoSyncTask);
    }

    private async Task DisposeShutdownCancellationWhenSafeAsync(
        Task cancellationTask,
        Task<bool>? connectivityRefreshTask,
        Task catalogAutoSyncTask)
    {
        try
        {
            await cancellationTask.ConfigureAwait(false);
            if (connectivityRefreshTask is not null)
            {
                await connectivityRefreshTask.ConfigureAwait(false);
            }

            // 中文注释：自动目录同步持有 shutdown 令牌；它已被取消，结束后再释放令牌源。
            await catalogAutoSyncTask.ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(
                "Shutdown",
                $"shutdown cancellation cleanup wait failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }
        finally
        {
            _shutdownCancellation.Dispose();
        }
    }

    private void OnCatalogDownloadHideTimerTick(object? sender, EventArgs e)
    {
        _catalogDownloadHideTimer.Stop();
        IsCatalogDownloadProgressVisible = false;
    }

    private async Task ShowInstallmentCreateAsync(PosCartServiceSnapshot? cartSnapshot) =>
        await _screenNavigator.ShowInstallmentCreateAsync(cartSnapshot);

    private void OnCashPaymentPropertyChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(PaymentViewModel.PaymentMode) &&
            ReferenceEquals(CurrentScreen, CashPayment))
        {
            OnPropertyChanged(nameof(ActivePageTitleText));
        }
    }

    private void OnPaymentCompleted(object? sender, PaymentCompletedEventArgs e) =>
        _ = HandlePaymentCompletedSafelyAsync(e);

    private async Task HandlePaymentCompletedSafelyAsync(PaymentCompletedEventArgs e)
    {
        try
        {
            await HandlePaymentCompletedCoreAsync(e);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 该入口来自同步事件，绝不能把未知后续异常重新抛回 Dispatcher。
            ConsoleLog.WriteError("PaymentCompleted", "payment follow-up failed outside an isolated stage", null, ex);
            SetPaymentCompletedWarning();
        }
    }

    private async Task HandlePaymentCompletedCoreAsync(PaymentCompletedEventArgs e)
    {
        // 支付成功卡片必须优先呈现；其余设备、同步与打印都是不可反向影响收款的后续处理。
        await ExecutePaymentCompletionFollowUpAsync(
            "success-page-load-sync",
            () =>
            {
                _lastCompletedOrder = e.Order;
                PaymentSuccess.HasPostCommitWarning = e.HasPostCommitWarning;
                PaymentSuccess.LoadFromOrder(e.Order);
                return Task.CompletedTask;
            });
        if (e.HasPostCommitWarning)
        {
            SetPaymentCompletedWarning();
        }
        await ExecutePaymentCompletionFollowUpAsync(
            "success-page-navigate",
            () =>
            {
                // 中文注释：成功结果以卡片显示在收银主页购物车区域，收银员可直接扫下一单。
                _screenNavigator.ShowCompletedSaleOnPos();
                ShowCashPaymentCommand.NotifyCanExecuteChanged();
                return Task.CompletedTask;
            });
        await ExecutePaymentCompletionFollowUpAsync(
            "payment-feedback",
            () =>
            {
                _userFeedbackService.Play(UserFeedbackCue.Checkout);
                return Task.CompletedTask;
            });
        // 中文注释：现金是最高频场景，钱箱紧跟提示音打开，不再排在成功页小票预览（读小票设置）与待同步刷新之后。
        // 开钱箱只依赖订单付款明细、收银员权限与审计记录，不依赖成功页加载结果；失败只在成功卡片上留告警。
        await ExecutePaymentCompletionFollowUpAsync("cash-drawer", () => OpenCashDrawerAfterPaymentAsync(e.Order));
        await ExecutePaymentCompletionFollowUpAsync(
            "success-page-load",
            () => PaymentSuccess.LoadFromOrderAsync(e.Order));

        // 中文注释：待同步刷新排在全部自动打印之后。SyncQueue 读取目前仍在调用线程（UI 线程）上同步执行
        // （Microsoft.Data.Sqlite 的 *Async 实际同步），若与打印「并行」，全表统计会插到打印续体前面、照样挡住打印；
        // 放到最后，角标晚一点更新，但退款券、刷卡退款小票、余额券等自动打印不再等这次扫描。
        var autoPrintStatusShown = await PrintAutomaticallyAfterPaymentAsync(e.Order);
        await RefreshPendingSyncAfterPaymentAsync(e.Order, autoPrintStatusShown);
    }

    /// <summary>
    /// 收款完成后的自动打印：不含卡、不含代金券的普通销售不自动打印；
    /// 退款一律自动出退款小票（刷卡、现金、退成退款券都出），退成退款券的再逐张出券面；
    /// 用代金券付款的销售先自动出普通小票，再出余额凭证。
    /// 返回本次是否有自动打印把结果（成功或失败）写到了状态栏，供随后的待同步刷新判断能否覆盖状态栏。
    /// </summary>
    private async Task<bool> PrintAutomaticallyAfterPaymentAsync(LocalOrder order)
    {
        // 中文注释：自动打印无论成败都会经 MainReceiptCoordinator 把结果写到状态栏，这里只记「是否打过」；
        // 一单可能连打几张，状态栏只剩最后一张的结果，所以另记失败，最后把失败提示放回状态栏。
        var printStatusShown = false;
        string? receiptFailure = null;
        string? voucherFailure = null;
        var voucherFailureShown = false;
        async Task PrintAsync(ReceiptDetails receipt, ReceiptPrintReason reason)
        {
            printStatusShown = true;
            var result = await PrintReceiptWithShellPermissionAsync(receipt, reason);
            if (result.Succeeded)
            {
                return;
            }

            if (receipt.RefundVoucher is { } refundVoucher)
            {
                voucherFailure ??= $"{refundVoucher.VoucherCode}: {result.Message}";
            }
            else
            {
                receiptFailure ??= result.Message;
            }
        }

        var containsVoucher = ContainsVoucherPayment(order);
        if (order.ActualAmount < 0m)
        {
            if (MainReceiptCoordinator.ContainsCardPayment(order))
            {
                await ExecutePaymentCompletionFollowUpAsync(
                    "card-refund-print",
                    () => PrintAsync(
                        ReceiptQueryService.CreateReceipt(order),
                        ReceiptPrintReason.CardAuto));
            }
            else if (containsVoucher)
            {
                // 中文注释：退成退款券（纯退券或现金 + 退款券）时先出带商品明细的退款小票，客人要留存退款凭证。
                await ExecutePaymentCompletionFollowUpAsync(
                    "voucher-refund-receipt-print",
                    () => PrintAsync(
                        ReceiptQueryService.CreateReceipt(order),
                        ReceiptPrintReason.VoucherOrderAuto));
            }
            else
            {
                // 中文注释：其余退款（纯现金退款）也自动出退款小票：钱已经退给客人，双方都要留退款凭证，
                // 不能靠收银员记得去点成功卡片上的「打印小票」。
                await ExecutePaymentCompletionFollowUpAsync(
                    "refund-receipt-print",
                    () => PrintAsync(
                        ReceiptQueryService.CreateReceipt(order),
                        ReceiptPrintReason.RefundAuto));
            }

            // 代金券买的商品须退代金券后，刷卡/现金 + 退款券的混合退款变得常见；每张退款券都要能扫码使用。
            await ExecutePaymentCompletionFollowUpAsync(
                "voucher-refund-print",
                async () =>
                {
                    foreach (var document in ReceiptRefundVoucherDocuments.Create(ReceiptQueryService.CreateReceipt(order)))
                    {
                        await PrintAsync(document, ReceiptPrintReason.VoucherRefundAuto);
                    }
                });
        }
        else if (containsVoucher)
        {
            // 中文注释：用代金券付款的销售先出普通小票（TAX INVOICE），再出余额凭证。
            await ExecutePaymentCompletionFollowUpAsync(
                "voucher-sale-receipt-print",
                () => PrintAsync(
                    ReceiptQueryService.CreateReceipt(order),
                    ReceiptPrintReason.VoucherOrderAuto));
            await ExecutePaymentCompletionFollowUpAsync(
                "voucher-balance-print",
                async () =>
                {
                    var balances = await PrintVoucherBalancesAsync(order);
                    printStatusShown |= balances.Attempted;
                    voucherFailureShown = balances.FailureShown;
                });
        }

        // 中文注释：退款券面/余额凭证的打印失败优先提示（余额凭证没有补打入口，混合退款的券面也没有）；
        // 只有普通小票失败时才提示它，收银员可在成功卡片上点「打印小票」补打。
        if (voucherFailure is not null)
        {
            SetReceiptPrintFailedStatus(voucherFailure);
        }
        else if (receiptFailure is not null && !voucherFailureShown)
        {
            SetReceiptPrintFailedStatus(receiptFailure);
        }

        return printStatusShown;
    }

    private void SetReceiptPrintFailedStatus(string message) =>
        StatusMessage = string.Format(
            _localization.CurrentCulture,
            _localization.T("receipt.print.failed"),
            message);

    private static bool ContainsVoucherPayment(LocalOrder order) =>
        order.Payments.Any(payment => payment.Method == PaymentMethodKind.Voucher);

    /// <summary>
    /// 收款完成后的待同步刷新（只更新待同步角标），在全部自动打印结束后执行。
    /// 自身吞掉并记录全部普通异常，返回的 Task 只会正常完成，不会产生未观察的异常。
    /// </summary>
    private async Task RefreshPendingSyncAfterPaymentAsync(LocalOrder order, bool autoPrintStatusShown)
    {
        if (IsLifetimeEnding)
        {
            // 关机/释放后不再访问本地库与绑定属性。
            return;
        }

        try
        {
            await RefreshPendingSyncAsync();
        }
        catch (OperationCanceledException) when (IsLifetimeEnding)
        {
            // 关闭过程中的预期取消不记为收尾失败。
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError("PaymentCompleted", "payment follow-up failed stage=pending-sync-refresh", null, ex);
            // 中文注释：失败要在这一单的成功卡片上留告警；但自动打印可能耗时数秒，期间若已完成下一单（或已关机），
            // 不能把告警挂到别的订单上。
            if (IsLifetimeEnding || !ReferenceEquals(_lastCompletedOrder, order))
            {
                return;
            }

            if (autoPrintStatusShown)
            {
                // 中文注释：原串行流程里刷新排在打印前，打印结果会盖过收尾告警文字；现在刷新排在打印后，
                // 只给成功卡片留告警、保住状态栏上的打印结果，尤其是打印失败提示（收银员要据此补打退款券/余额券）。
                PaymentSuccess.HasPostCommitWarning = true;
            }
            else
            {
                SetPaymentCompletedWarning();
            }
        }
    }

    private async Task OpenCashDrawerAfterPaymentAsync(LocalOrder order)
    {
        if (!MainReceiptCoordinator.ContainsCashPayment(order))
        {
            return;
        }

        var drawerPermissionAllowed = IsShellPermissionAllowed(Permissions.PosTerminal.CashDrawer.Open);
        var cashDrawerResult = await OpenCashDrawerWithShellPermissionAsync();
        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.CashDrawerOpen,
            cashDrawerResult.Succeeded ? "Succeeded" : drawerPermissionAllowed ? "Failed" : "Denied",
            Session,
            reasonCode: "PAYMENT_COMPLETE",
            safeMessage: cashDrawerResult.Succeeded ? null : cashDrawerResult.Message,
            paymentMethod: PaymentMethodKind.Cash.ToString(),
            paymentAmount: order.Payments
                .Where(payment => payment.Method == PaymentMethodKind.Cash)
                .Sum(payment => payment.Amount),
            orderGuid: order.OrderGuid.ToString("D"));
        if (!cashDrawerResult.Succeeded)
        {
            SetPaymentCompletedWarning();
        }
    }

    private async Task ExecutePaymentCompletionFollowUpAsync(string stage, Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError("PaymentCompleted", $"payment follow-up failed stage={stage}", null, ex);
            SetPaymentCompletedWarning();
        }
    }

    private void SetPaymentCompletedWarning()
    {
        // 中文注释：收款已落地后的任何收尾失败都必须在成功卡片留下可见提示，阻止收银员重复收款。
        PaymentSuccess.HasPostCommitWarning = true;
        StatusMessage = _localization.T("payment.status.completedWarning");
    }

    /// <summary>
    /// 逐张打印代金券余额凭证；返回是否至少尝试打印了一张（每张的结果都会写到状态栏），
    /// 以及是否有失败并已把首个失败写回状态栏。
    /// </summary>
    private async Task<(bool Attempted, bool FailureShown)> PrintVoucherBalancesAsync(LocalOrder order)
    {
        var receipt = ReceiptQueryService.CreateReceipt(order);
        var balances = receipt.Payments
            .Where(payment => payment.Method == PaymentMethodKind.Voucher && payment.Amount > 0m)
            .Select(payment => new
            {
                VoucherCode = payment.DisplayReference?.Trim(),
                RemainingBalance = payment.VoucherRemainingBalance
            })
            .Where(item => !string.IsNullOrWhiteSpace(item.VoucherCode) && item.RemainingBalance is > 0m)
            .GroupBy(item => item.VoucherCode!, StringComparer.OrdinalIgnoreCase)
            .Select(group => new
            {
                // 中文注释：保持券码首次出现顺序，但余额必须采用同券最后一笔兑换后的最终值。
                VoucherCode = group.First().VoucherCode,
                RemainingBalance = group.Last().RemainingBalance
            })
            .ToList();

        (string VoucherCode, ReceiptPrintResult Result)? firstFailure = null;
        foreach (var balance in balances)
        {
            var voucherCode = balance.VoucherCode!;
            // 中文注释：每张余额券独立尝试打印；单张失败不能阻断其余券，也不能回滚已完成交易。
            var result = await PrintReceiptWithShellPermissionAsync(
                receipt with
                {
                    RefundVoucher = null,
                    VoucherBalance = new VoucherBalanceReceipt(voucherCode, balance.RemainingBalance!.Value)
                },
                ReceiptPrintReason.VoucherBalanceAuto);
            firstFailure ??= result.Succeeded ? null : (voucherCode, result);
        }

        if (firstFailure is { } failure)
        {
            SetReceiptPrintFailedStatus($"{failure.VoucherCode}: {failure.Result.Message}");
        }

        return (balances.Count > 0, firstFailure is not null);
    }

    private async Task OnInstallmentOrderCreatedAsync(InstallmentOrderSummary order)
    {
        try
        {
            var localOrder = await _installmentOrderService.GetLocalOrderAsync(order.OrderId);
            if (localOrder is not null)
            {
                localOrder = await ConfirmInstallmentPickupAfterPaidOffAsync(order, localOrder);
                await PrintReceiptWithShellPermissionAsync(
                    InstallmentReceiptMapper.CreateReceipt(localOrder),
                    ReceiptPrintReason.InstallmentAuto);
            }
        }
        finally
        {
            // 分期首单完成后无论打印结果如何都回到 POS，避免收银员继续在已清空的付款页操作。
            CashPayment?.PrepareForEntry(Session);
            _screenNavigator.ResetForNewTransaction();
            PosTerminal?.RefreshCart();
        }
    }

    // 中文注释：分期中心还款、取消分期、交易记录修改商品行完成后自动出一张最新的分期小票。
    // 和付款页完成分期时一样用 InstallmentAuto：属于系统完成交易的一部分，不检查「补打上一张」权限。
    // 小票按本地最新快照生成，带当前状态、还款历史和余额，所以取消或修改后也能看出变化。
    private async Task PrintInstallmentReceiptAutomaticallyAsync(Guid installmentGuid)
    {
        var order = await _installmentOrderService.GetLocalOrderAsync(installmentGuid);
        if (order is null)
        {
            return;
        }

        await PrintReceiptWithShellPermissionAsync(
            InstallmentReceiptMapper.CreateReceipt(order),
            ReceiptPrintReason.InstallmentAuto);
    }

    private async Task<string?> PrintInstallmentRefundVouchersAfterCancelAsync(Guid installmentGuid)
    {
        var order = await _installmentOrderService.GetLocalOrderAsync(installmentGuid);
        return order is null ? null : await PrintInstallmentRefundVouchersAsync(order);
    }

    // 取消分期签发的每张退款代金券单独出一张带条码/二维码的凭证；单张失败不阻断其余券，返回首个失败原因。
    private async Task<string?> PrintInstallmentRefundVouchersAsync(LocalInstallmentOrder order)
    {
        string? firstFailure = null;
        foreach (var voucher in InstallmentReceiptMapper.GetRefundVouchers(order))
        {
            ReceiptPrintResult result;
            try
            {
                result = await PrintReceiptWithShellPermissionAsync(
                    InstallmentReceiptMapper.CreateRefundVoucherReceipt(order, voucher),
                    ReceiptPrintReason.VoucherRefundAuto);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                ConsoleLog.WriteError("InstallmentAudit", "installment refund voucher print failed", null, ex);
                result = new ReceiptPrintResult(false, ex.GetType().Name, order.OrderGuid);
            }

            firstFailure ??= result.Succeeded ? null : $"{voucher.VoucherCode}: {result.Message}";
        }

        return firstFailure;
    }

    private async Task<LocalInstallmentOrder> ConfirmInstallmentPickupAfterPaidOffAsync(
        InstallmentOrderSummary order,
        LocalInstallmentOrder localOrder)
    {
        if (!ShouldConfirmInstallmentPickupAfterPaidOff(order, localOrder))
        {
            return localOrder;
        }

        var confirmed = await _confirmationDialogService.ConfirmInstallmentPickupAfterPaidOffAsync();
        if (!confirmed)
        {
            return localOrder;
        }

        try
        {
            // 分期付清后先确认提货，确认成功后重新读取本地快照，确保自动小票打印真实提货状态。
            var result = await _installmentOrderService.ConfirmPickupAsync(order.OrderId, Session);
            if (!result.Succeeded)
            {
                SetInstallmentPickupConfirmFailedStatus(result.Message);
                return localOrder;
            }

            return await _installmentOrderService.GetLocalOrderAsync(order.OrderId) ?? localOrder;
        }
        catch (Exception ex)
        {
            SetInstallmentPickupConfirmFailedStatus(ex.Message);
            return localOrder;
        }
    }

    private static bool ShouldConfirmInstallmentPickupAfterPaidOff(
        InstallmentOrderSummary order,
        LocalInstallmentOrder localOrder)
    {
        if (localOrder.PickupInfo is not null)
        {
            return false;
        }

        var localPaidOff = localOrder.Status == InstallmentStatus.PaidOff && localOrder.BalanceAmount <= 0m;
        var summaryPaidOff = order.CanConfirmPickup && order.OutstandingAmount <= 0m;
        return localPaidOff || summaryPaidOff;
    }

    private void SetInstallmentPickupConfirmFailedStatus(string? message)
    {
        StatusMessage = string.Format(
            _localization.CurrentCulture,
            _localization.T("payment.installment.status.pickupConfirmFailed"),
            string.IsNullOrWhiteSpace(message) ? _localization.T("payment.installment.status.actionFailed") : message);
    }

    private async Task<ReceiptPrintResult> PrintLatestReceiptAsync() =>
        await _receiptCoordinator.PrintLatestAsync();

    private async Task<ReceiptPrintResult> OpenCashDrawerAsync() =>
        await _receiptCoordinator.OpenCashDrawerAsync();

    private async Task<ReceiptPrintResult> OpenCashDrawerWithShellPermissionAsync()
    {
        if (!TryRequireShellPermission(Permissions.PosTerminal.CashDrawer.Open))
        {
            return new ReceiptPrintResult(false, StatusMessage);
        }

        return await OpenCashDrawerAsync();
    }

    private async Task<ReceiptPrintResult> PrintReceiptWithShellPermissionAsync(ReceiptDetails receipt, ReceiptPrintReason reason)
    {
        // 关键逻辑：自动卡支付/恢复小票是系统完成交易流程，不等同于人工补打上一张。
        var isAutomatic = reason is ReceiptPrintReason.CardAuto or
            ReceiptPrintReason.InstallmentAuto or
            ReceiptPrintReason.VoucherRefundAuto or
            ReceiptPrintReason.VoucherBalanceAuto or
            ReceiptPrintReason.VoucherOrderAuto or
            ReceiptPrintReason.RefundAuto;
        if (isAutomatic)
        {
            return await _receiptCoordinator.PrintReceiptAsync(receipt, reason);
        }

        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.Receipt.PrintLast,
            "print-receipt");
        if (grant is null)
        {
            return new ReceiptPrintResult(
                false,
                _operationAuthorizationService?.StatusMessage ?? StatusMessage,
                receipt.OrderGuid);
        }

        using var activation = grant.Activate();
        return await _receiptCoordinator.PrintReceiptAsync(receipt, reason);
    }

    private async Task ExitApplicationAsync()
    {
        if (!await _confirmationDialogService.ConfirmExitApplicationAsync())
        {
            return;
        }

        if (Interlocked.Exchange(ref _applicationExitStarted, 1) != 0)
        {
            return;
        }

        // 关键逻辑：两处退出入口共用本方法，只有首次确认成功才关闭客显并退出应用。
        SetCustomerDisplayWindowMode(CustomerDisplayWindowMode.Closed, CurrentOwner);
        _applicationExitService.Exit();
    }

    internal Task LockCashierAsync() =>
        SignOutCashierAsync("MANUAL_LOCK", _localization.T("shell.cashierLogin.status.locked"));

    private async Task SignOutCashierAsync(string reasonCode, string statusMessage)
    {
        var cashier = _cashierSessionContext.CurrentSession ?? Session.CashierSession;
        if (cashier is null)
        {
            return;
        }

        _dailyCloseAutoLogout.Cancel();
        RevokeOperationAuthorizationsForSessionChange();

        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.CashierLogout,
            "Succeeded",
            CreateCashierLoginAuditSession(cashier),
            reasonCode: reasonCode);

        // 关键逻辑：锁屏 / 日结后自动登出都只清当前收银员会话，购物车、离线缓存和设备授权必须原样保留。
        _cashierSessionContext.Clear();
        Session = Session with
        {
            CashierId = string.Empty,
            CashierName = string.Empty,
            CashierSession = null
        };
        CashierBarcodeInput = string.Empty;
        _screenNavigator.ApplySessionToScreens();
        OnPropertyChanged(nameof(IsCashierLoginOverlayOpen));
        StatusMessage = statusMessage;
        await ReportRuntimeStatusSafeAsync(Session.IsOnline, CancellationToken.None, clearCashier: true);
    }

    private void RevokeOperationAuthorizationsForSessionChange()
    {
        _operationAuthorizationService?.RevokeAll();
        // 中文注释：无条码退货弹窗会暂存一次 grant；换收银员时同时关闭弹窗并销毁该 grant。
        _screenNavigator?.ReceiptReturns?.ResetToDefault();
    }

    private async Task PrintPaymentSuccessReceiptAsync()
    {
        if (PaymentSuccess.TransactionId is Guid orderGuid)
        {
            ReceiptPrintResult result;
            try
            {
                result = await _receiptCoordinator.PrintSuccessAsync(orderGuid);
            }
            catch (Exception ex)
            {
                // 取消类异常会穿透协调器，先留下失败审计再交给事件桥统一提示。
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.ReceiptReprint,
                    "Failed",
                    Session,
                    reasonCode: "PAYMENT_SUCCESS_EXCEPTION",
                    safeMessage: ex.GetType().Name,
                    orderGuid: orderGuid.ToString("D"));
                throw;
            }

            // 付款成功页可反复点击打印，按打印服务返回结果记录，与“打印上一张”同属小票补打审计。
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.ReceiptReprint,
                result.Succeeded ? "Succeeded" : "Failed",
                Session,
                reasonCode: "PAYMENT_SUCCESS",
                safeMessage: result.Succeeded ? null : result.Message,
                orderGuid: orderGuid.ToString("D"));
        }
    }

    private async Task PrintSelectedHistoryReceiptAsync(TransactionHistoryViewModel history)
    {
        var selectedOrder = history.SelectedOrder;
        if (selectedOrder is null)
        {
            return;
        }

        try
        {
            // 只有打印服务返回结果后才记录补打成功或失败，避免把点击动作误记成已打印。
            ReceiptPrintResult result;
            if (selectedOrder.Source is
                TransactionHistorySource.RemoteOrders or
                TransactionHistorySource.InstallmentOrders)
            {
                if (history.SelectedReceipt is not { } loadedReceipt ||
                    loadedReceipt.OrderGuid != selectedOrder.OrderGuid)
                {
                    var message = _localization.T("receipt.print.noReceiptFound");
                    StatusMessage = string.Format(
                        _localization.CurrentCulture,
                        _localization.T("receipt.print.failed"),
                        message);
                    result = new ReceiptPrintResult(false, message, selectedOrder.OrderGuid);
                }
                else
                {
                    // 远程订单和分期订单都不能回退到普通本地订单查询，直接打印历史页已加载的完整小票。
                    result = await _receiptCoordinator.PrintReceiptAsync(loadedReceipt, ReceiptPrintReason.Reprint);
                    if (result.Succeeded &&
                        selectedOrder.Source == TransactionHistorySource.InstallmentOrders &&
                        history.SelectedInstallmentDetailsForReprint is { } installmentDetails &&
                        await PrintInstallmentRefundVouchersAsync(installmentDetails) is { } voucherFailure)
                    {
                        // 已取消分期补打时一并补打退款券凭证，作为取消后自动打印失败的补救入口。
                        StatusMessage = string.Format(
                            _localization.CurrentCulture,
                            _localization.T("receipt.print.failed"),
                            voucherFailure);
                    }
                }
            }
            else
            {
                result = await _receiptCoordinator.PrintReceiptAsync(
                    selectedOrder.OrderGuid,
                    ReceiptPrintReason.Reprint);
            }
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.ReceiptReprint,
                result.Succeeded ? "Succeeded" : "Failed",
                Session,
                reasonCode: "HISTORY",
                safeMessage: result.Succeeded ? null : result.Message,
                orderGuid: selectedOrder.OrderGuid.ToString("D"));
        }
        catch (Exception ex)
        {
            var correlation = OperationAuditEvents.CreateCorrelation();
            var safeMessage = ex.GetType().Name;
            StatusMessage = string.Format(
                _localization.CurrentCulture,
                _localization.T("receipt.print.failed"),
                safeMessage);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.ReceiptReprint,
                "Failed",
                Session,
                reasonCode: "HISTORY_EXCEPTION",
                safeMessage: safeMessage,
                orderGuid: selectedOrder.OrderGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            ConsoleLog.WriteError(
                "ReceiptReprintAudit",
                $"history receipt reprint failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: correlation.TraceId),
                ex);
            // 历史补打由 async void 事件桥触发；异常已审计并展示后必须在此终止，避免逃逸到 Dispatcher 导致应用退出。
        }
    }

    private async Task<ReceiptPrintResult> PrintReceiptAsync(Guid orderGuid, ReceiptPrintReason reason) =>
        await _receiptCoordinator.PrintReceiptAsync(orderGuid, reason);

    private async Task<ReceiptPrintResult> PrintReceiptAsync(ReceiptDetails receipt, ReceiptPrintReason reason) =>
        await _receiptCoordinator.PrintReceiptAsync(receipt, reason);

    private async Task ToggleCustomerDisplayWindowAsync()
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.CustomerDisplay.Manage,
            "toggle-customer-display");
        if (grant is null)
        {
            return;
        }

        var owner = CurrentOwner;
        if (owner is null)
        {
            return;
        }

        using var activation = grant.Activate();
        _customerDisplayShellController.Toggle(owner);
    }

    public async Task ToggleCustomerDisplayWindow(Window? owner)
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.CustomerDisplay.Manage,
            "toggle-customer-display");
        if (grant is null)
        {
            return;
        }

        using var activation = grant.Activate();
        _customerDisplayShellController.Toggle(owner);
    }

    public void SetCustomerDisplayWindowMode(CustomerDisplayWindowMode mode, Window? owner) => _customerDisplayShellController.SetMode(mode, owner);

    private void OpenCustomerDisplayWindow(Window? owner) => _customerDisplayShellController.Open(owner);

    private async Task CloseCustomerDisplayWindowFromCommandAsync()
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.CustomerDisplay.Manage,
            "close-customer-display");
        if (grant is null)
        {
            return;
        }

        using var activation = grant.Activate();
        _customerDisplayShellController.Close(CurrentOwner);
    }

    private async Task SetCustomerDisplayWindowModeFromCommandAsync(CustomerDisplayWindowMode mode)
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.CustomerDisplay.Manage,
            "set-customer-display-mode");
        if (grant is null)
        {
            return;
        }

        using var activation = grant.Activate();
        _customerDisplayShellController.SetMode(mode, CurrentOwner, rememberChoice: true);
    }

    private async Task SwapCustomerDisplayScreensAsync()
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.CustomerDisplay.Manage,
            "swap-customer-display-screens");
        if (grant is null)
        {
            return;
        }

        var owner = CurrentOwner;
        if (owner is null)
        {
            return;
        }

        using var activation = grant.Activate();
        _customerDisplayShellController.SwapScreens(owner);
    }

    private async Task ResetScannerBindingAsync()
    {
        using var grant = await AuthorizeShellOperationAsync(
            Permissions.PosTerminal.Settings.DeviceRegistration,
            "reset-scanner-binding");
        if (grant is null)
        {
            return;
        }

        using var activation = grant.Activate();
        await _rawScannerService.ResetBindingAsync();
        StatusMessage = _localization.T("main.scannerBindingReset");
    }

    private async Task<ViewModelAuthorizationGrant?> AuthorizeShellOperationAsync(
        string permissionCode,
        string action,
        CancellationToken cancellationToken = default) =>
        await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequireShellPermission,
            permissionCode,
            "main-shell",
            action,
            Session,
            cancellationToken);

    private bool TryRequireShellPermission(string permissionCode)
    {
        if ((!_enforceCashierPermissions && _cashierSessionContext.CurrentSession is null && Session.CashierSession is null) ||
            _cashierSessionContext.RequirePermission(permissionCode, out var message))
        {
            return true;
        }

        // 关键逻辑：顶栏命令也必须经过当前收银员上下文，避免绕过页面内按钮权限。
        StatusMessage = message;
        return false;
    }

    private bool IsShellPermissionAllowed(string permissionCode)
    {
        if (!_enforceCashierPermissions && _cashierSessionContext.CurrentSession is null && Session.CashierSession is null)
        {
            return true;
        }

        return _cashierSessionContext.HasPermission(permissionCode);
    }

    private void AddPreviewCartItems(IReadOnlyList<SellableItemDto> items)
    {
        _cart.Clear();
        foreach (var item in items.Take(3))
        {
            _cart.AddItem(item);
        }

        if (items.Count > 1)
        {
            _cart.AddItem(items[1]);
        }

        ShowCashPaymentCommand.NotifyCanExecuteChanged();
    }

    private async Task<LocalOrder> CreatePreviewOrderAsync(IReadOnlyList<SellableItemDto> items)
    {
        var previewCart = new PosCartService();
        foreach (var item in items.Take(2))
        {
            previewCart.AddItem(item);
        }

        if (items.Count > 0)
        {
            previewCart.AddItem(items[0]);
        }

        var result = _checkout.CreateCashOrder(previewCart, Session, previewCart.ActualAmount);
        await _orderRepository.SavePendingOrderAsync(result.Order);
        PaymentSuccess.LoadFromOrder(result.Order);
        return result.Order;
    }

    private static IReadOnlyList<SellableItemDto> CreateStarterItems()
    {
        var now = DateTimeOffset.UtcNow;
        return
        [
            new(DefaultTestStoreCode, "SKU-001", null, "Organic Fuji Apple", "690001", "SKU-001", "690001", 4.50m, PriceSourceKind.StoreRetailPrice, "Store Price", 1m, now),
            new(DefaultTestStoreCode, "SKU-002", null, "Whole Milk 1L", "690002", "SKU-002", "690002", 3.20m, PriceSourceKind.ProductBase, "Base Price", 1m, now),
            new(DefaultTestStoreCode, "SKU-003", "SET-003", "Greek Yogurt Blueberry", "690003", "SKU-003", "690003", 3.75m, PriceSourceKind.StoreMultiCodeProduct, "Multi-code Store Price", 1m, now),
            new(DefaultTestStoreCode, "SKU-004", "CLR-004", "Cold Brew Concentrate", "690004", "SKU-004", "690004", 12.90m, PriceSourceKind.StoreClearancePrice, "Clearance Price", 1m, now)
        ];
    }
}

internal static class ObservableCollectionExtensions
{
    public static void ReplaceWith<T>(this ObservableCollection<T> collection, IEnumerable<T> items)
    {
        collection.Clear();
        foreach (var item in items)
        {
            collection.Add(item);
        }
    }
}
