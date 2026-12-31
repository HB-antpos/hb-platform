using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.Services.Zeller;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Wpf.ViewModels;

// 中文说明：Phase 4a 先把子 VM 的创建和事件挂接收束到工厂里，避免直接改动 MainViewModel 中高风险的导航、启动和同步逻辑。
internal sealed class MainChildViewModelFactory
{
    private readonly IDeviceRegistrationWorkflowService _deviceRegistrationWorkflowService;
    private readonly IReceiptQueryService _receiptQueryService;
    private readonly ISuspendedOrderService? _suspendedOrderService;
    private readonly IRemoteOrderHistoryService? _remoteOrderHistoryService;
    private readonly IReceiptTextFormatter _receiptTextFormatter;
    private readonly IReceiptPrinterSettingsStore? _receiptPrinterSettingsStore;
    private readonly IInstallmentOrderService _installmentOrderService;
    private readonly ILocalizationService _localization;
    private readonly ICardTerminalClient? _cardTerminalClient;

    // Phase 2: new dependencies for additional child VMs.
    private readonly LocalSellableItemIndex _priceIndex;
    private readonly PosCartService _cart;
    private readonly ILocalCatalogRepository _catalogRepository;
    private readonly ISpecialProductService _specialProductService;
    private readonly ISpecialProductsWorkflowService _specialProductsWorkflowService;
    private readonly IReceiptReturnsWorkflowService _receiptReturnsWorkflowService;
    private readonly ICashPaymentWorkflowService _cashPaymentWorkflowService;
    private readonly ICardTerminalSetupService? _cardTerminalSetupService;
    private readonly IRawScannerService _rawScannerService;
    private readonly IDailyCloseService _dailyCloseService;
    private readonly IDailyClosePrintService _dailyClosePrintService;
    private readonly ILinklySettlementService? _linklySettlementService;
    private readonly IUserFeedbackService? _userFeedbackService;
    private readonly IPromotionEvaluationService? _promotionEvaluationService;
    private readonly IReceiptPrintService? _receiptPrintService;
    private readonly ICardRecoveryResultDialogService? _cardRecoveryResultDialogService;
    private readonly ICashierSessionContext? _cashierSessionContext;
    private readonly bool _enforceCashierPermissions;
    private readonly Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? _checkForAppUpdateAsync;
    private readonly IAppUpdateChannelProvider? _appUpdateChannelProvider;
    private readonly IOperationAuditLogger? _operationAuditLogger;
    private readonly ApiServerSettingsViewModel? _apiServerSettings;
    private readonly IOperationAuthorizationService? _operationAuthorizationService;
    private readonly IOrderUploadExecutionService _orderUploadExecutionService;
    private readonly ISharedHeldOrderCoordinator? _sharedHeldOrderCoordinator;
    private readonly ISharedHeldOrderApiClient? _sharedHeldOrderApiClient;
    private readonly ISharedHeldOrderRepository? _sharedHeldOrderRepository;
    private readonly ISharedHeldOrderPublicationWorker? _sharedHeldOrderPublicationWorker;
    private readonly IStoreReceiptProfileApiClient? _storeReceiptProfileApiClient;
    private readonly IRemoteMaintenanceService? _remoteMaintenanceService;
    private readonly IPaymentMethodSettingsService? _paymentMethodSettingsService;
    private readonly ICatalogSyncStatusService? _catalogSyncStatusService;
    private readonly IReceiptProfileSyncService? _receiptProfileSyncService;
    private readonly IMobileAppDownloadService? _mobileAppDownloadService;
    private readonly IHeldOrderTodayCountService? _heldOrderTodayCountService;
    private readonly ICashMovementService? _cashMovementService;
    private readonly ICashMovementPrintService? _cashMovementPrintService;

    public MainChildViewModelFactory(
        IDeviceRegistrationWorkflowService deviceRegistrationWorkflowService,
        IReceiptQueryService receiptQueryService,
        ISuspendedOrderService? suspendedOrderService,
        IRemoteOrderHistoryService? remoteOrderHistoryService,
        IReceiptTextFormatter receiptTextFormatter,
        IReceiptPrinterSettingsStore? receiptPrinterSettingsStore,
        IInstallmentOrderService installmentOrderService,
        ILocalizationService localization,
        ICardTerminalClient? cardTerminalClient,
        // Phase 2: new dependencies.
        LocalSellableItemIndex priceIndex,
        PosCartService cart,
        ILocalCatalogRepository catalogRepository,
        ISpecialProductService specialProductService,
        ISpecialProductsWorkflowService specialProductsWorkflowService,
        IReceiptReturnsWorkflowService receiptReturnsWorkflowService,
        ICashPaymentWorkflowService cashPaymentWorkflowService,
        ICardTerminalSetupService? cardTerminalSetupService,
        IRawScannerService rawScannerService,
        IDailyCloseService dailyCloseService,
        IDailyClosePrintService dailyClosePrintService,
        IUserFeedbackService? userFeedbackService = null,
        IPromotionEvaluationService? promotionEvaluationService = null,
        IReceiptPrintService? receiptPrintService = null,
        ICardRecoveryResultDialogService? cardRecoveryResultDialogService = null,
        ICashierSessionContext? cashierSessionContext = null,
        bool enforceCashierPermissions = false,
        Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? checkForAppUpdateAsync = null,
        IAppUpdateChannelProvider? appUpdateChannelProvider = null,
        IOperationAuditLogger? operationAuditLogger = null,
        ApiServerSettingsViewModel? apiServerSettings = null,
        IOperationAuthorizationService? operationAuthorizationService = null,
        IOrderUploadExecutionService? orderUploadExecutionService = null,
        ILinklySettlementService? linklySettlementService = null,
        ISharedHeldOrderCoordinator? sharedHeldOrderCoordinator = null,
        ISharedHeldOrderApiClient? sharedHeldOrderApiClient = null,
        ISharedHeldOrderRepository? sharedHeldOrderRepository = null,
        ISharedHeldOrderPublicationWorker? sharedHeldOrderPublicationWorker = null,
        IStoreReceiptProfileApiClient? storeReceiptProfileApiClient = null,
        IRemoteMaintenanceService? remoteMaintenanceService = null,
        IPaymentMethodSettingsService? paymentMethodSettingsService = null,
        ICatalogSyncStatusService? catalogSyncStatusService = null,
        IReceiptProfileSyncService? receiptProfileSyncService = null,
        IMobileAppDownloadService? mobileAppDownloadService = null,
        IHeldOrderTodayCountService? heldOrderTodayCountService = null,
        ICashMovementService? cashMovementService = null,
        ICashMovementPrintService? cashMovementPrintService = null)
    {
        _deviceRegistrationWorkflowService = deviceRegistrationWorkflowService;
        _receiptQueryService = receiptQueryService;
        _suspendedOrderService = suspendedOrderService;
        _remoteOrderHistoryService = remoteOrderHistoryService;
        _receiptTextFormatter = receiptTextFormatter;
        _receiptPrinterSettingsStore = receiptPrinterSettingsStore;
        _installmentOrderService = installmentOrderService;
        _localization = localization;
        _cardTerminalClient = cardTerminalClient;

        _priceIndex = priceIndex;
        _cart = cart;
        _catalogRepository = catalogRepository;
        _specialProductService = specialProductService;
        _specialProductsWorkflowService = specialProductsWorkflowService;
        _receiptReturnsWorkflowService = receiptReturnsWorkflowService;
        _cashPaymentWorkflowService = cashPaymentWorkflowService;
        _cardTerminalSetupService = cardTerminalSetupService;
        _rawScannerService = rawScannerService;
        _dailyCloseService = dailyCloseService;
        _dailyClosePrintService = dailyClosePrintService;
        _linklySettlementService = linklySettlementService;
        _userFeedbackService = userFeedbackService;
        _promotionEvaluationService = promotionEvaluationService;
        _receiptPrintService = receiptPrintService;
        _cardRecoveryResultDialogService = cardRecoveryResultDialogService;
        _cashierSessionContext = cashierSessionContext;
        _enforceCashierPermissions = enforceCashierPermissions;
        _checkForAppUpdateAsync = checkForAppUpdateAsync;
        _appUpdateChannelProvider = appUpdateChannelProvider;
        _operationAuditLogger = operationAuditLogger;
        _apiServerSettings = apiServerSettings;
        _operationAuthorizationService = operationAuthorizationService;
        _orderUploadExecutionService = orderUploadExecutionService ?? NoopOrderUploadExecutionService.Instance;
        _sharedHeldOrderCoordinator = sharedHeldOrderCoordinator;
        _sharedHeldOrderApiClient = sharedHeldOrderApiClient;
        _sharedHeldOrderRepository = sharedHeldOrderRepository;
        _sharedHeldOrderPublicationWorker = sharedHeldOrderPublicationWorker;
        _storeReceiptProfileApiClient = storeReceiptProfileApiClient;
        _remoteMaintenanceService = remoteMaintenanceService;
        _paymentMethodSettingsService = paymentMethodSettingsService;
        _catalogSyncStatusService = catalogSyncStatusService;
        _receiptProfileSyncService = receiptProfileSyncService;
        _mobileAppDownloadService = mobileAppDownloadService;
        _heldOrderTodayCountService = heldOrderTodayCountService;
        _cashMovementService = cashMovementService;
        _cashMovementPrintService = cashMovementPrintService;
    }

    public DeviceRegistrationViewModel CreateDeviceRegistrationViewModel(
        Func<DeviceActivatedEventArgs, Task> activateDeviceAsync,
        Action applyDeviceReregistered,
        Action cancelDeviceReregistration)
    {
        // 中文说明：工厂只负责组装依赖和绑定回调，真正的状态切换仍由 MainViewModel 提供的委托处理。
        var viewModel = new DeviceRegistrationViewModel(
            _deviceRegistrationWorkflowService,
            _localization,
            apiServerSettings: _apiServerSettings,
            rawScannerService: _rawScannerService);
        viewModel.DeviceActivatedAsync += (_, args) => activateDeviceAsync(args);
        viewModel.DeviceReregistered += (_, _) => applyDeviceReregistered();
        viewModel.CancelRequested += (_, _) => cancelDeviceReregistration();
        return viewModel;
    }

    public TransactionHistoryViewModel CreateTransactionHistoryViewModel(
        PosSessionState session,
        Func<Task> onSuspendedOrderRecalledAsync,
        Action showPos,
        Func<TransactionHistoryViewModel, Task> printSelectedHistoryReceiptAsync,
        Func<InstallmentOrderSummary, Task>? continueInstallmentPaymentAsync = null,
        IConfirmationDialogService? confirmationDialogService = null,
        Action? openInstallmentCenter = null)
    {
        var viewModel = new TransactionHistoryViewModel(
            _receiptQueryService,
            _suspendedOrderService,
            _remoteOrderHistoryService,
            session,
            onSuspendedOrderRecalledAsync,
            showPos,
            _localization,
            _receiptTextFormatter,
            _receiptPrinterSettingsStore,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _installmentOrderService,
            continueInstallmentPaymentAsync,
            _operationAuditLogger,
            _operationAuthorizationService,
            _orderUploadExecutionService,
            confirmationDialogService,
            _sharedHeldOrderCoordinator,
            _sharedHeldOrderApiClient,
            _sharedHeldOrderRepository,
            timeProvider: null,
            sharedHeldOrderPublicationWorker: _sharedHeldOrderPublicationWorker,
            localSellableItemIndex: _priceIndex,
            rawScannerService: _rawScannerService,
            openInstallmentCenter: openInstallmentCenter);
        viewModel.ReprintRequested += async (_, _) => await printSelectedHistoryReceiptAsync(viewModel);
        return viewModel;
    }

    public InstallmentCenterViewModel CreateInstallmentCenterViewModel(
        PosSessionState session,
        Func<PosCartServiceSnapshot?, Task> showInstallmentCreateAsync,
        Action showCashPayment,
        Func<Guid, Task<string?>>? printRefundVouchersAsync = null,
        IConfirmationDialogService? confirmationDialogService = null)
    {
        return new InstallmentCenterViewModel(
            _installmentOrderService,
            session,
            showInstallmentCreateAsync,
            showCashPayment,
            _localization,
            _cardTerminalClient,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _operationAuditLogger,
            _operationAuthorizationService,
            printRefundVouchersAsync,
            confirmationDialogService);
    }

    public InstallmentCreateViewModel CreateInstallmentCreateViewModel(
        PosSessionState session,
        Func<InstallmentOrderSummary, Task> onCreatedAsync,
        Action backToCenter)
    {
        return new InstallmentCreateViewModel(
            _installmentOrderService,
            session,
            onCreatedAsync,
            backToCenter,
            _localization,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _operationAuditLogger,
            _operationAuthorizationService);
    }

    public PaymentSuccessViewModel CreatePaymentSuccessViewModel()
    {
        return new PaymentSuccessViewModel(
            _receiptQueryService,
            _receiptTextFormatter,
            _receiptPrinterSettingsStore);
    }

    public CardRecoveryCenterViewModel CreateCardRecoveryCenterViewModel(
        ICardPaymentRecoveryService recoveryService,
        PosSessionState session,
        Action onBack,
        Action<int> onOpenCountChanged,
        Func<CardRecoveryAttemptKey, CardPaymentRecoveryResult, Task> onRecoveryResultHandledAsync)
    {
        if (_operationAuthorizationService is null)
        {
            throw new InvalidOperationException("卡交易异常中心需要操作授权服务。");
        }

        return CardRecoveryCenterViewModel.CreateWithKeyedRecoveryResultHandler(
            recoveryService,
            _cart,
            session,
            _operationAuthorizationService,
            _localization,
            onBack,
            onOpenCountChanged,
            onRecoveryResultHandledAsync);
    }

    public PosTerminalViewModel CreatePosTerminalViewModel(
        PosSessionState session,
        Action? onOpenPayment,
        Func<Task>? onOpenSpecialProductsAsync = null,
        Func<Task<Guid?>>? onHoldOrderAsync = null,
        Func<Task>? onRecallOrderAsync = null,
        Func<Task>? onOpenHistoryAsync = null,
        Func<Task>? onOpenDailyCloseAsync = null,
        Func<Task>? onOpenSettingsAsync = null,
        Action? onOpenCustomerDisplay = null,
        Func<CancellationToken, Task<IReadOnlyList<SellableItemDto>>>? syncCatalogAsync = null,
        Func<CancellationToken, Task<IReadOnlyList<SellableItemDto>>>? resetCatalogAsync = null,
        Func<CancellationToken, Task<bool>>? refreshOnlineAsync = null,
        Func<Task>? onReregisterDeviceAsync = null,
        IPosTerminalWorkflowService? workflowService = null,
        Action? onOpenReturns = null,
        Func<Task<ReceiptPrintResult>>? onPrintLastReceiptAsync = null,
        Func<Task<ReceiptPrintResult>>? onOpenCashDrawerAsync = null,
        Func<Task>? onExitApplicationAsync = null,
        Func<string, CancellationToken, Task<bool>>? tryLoginCashierFromScannerFallbackAsync = null,
        Func<Task>? onLockCashierAsync = null,
        Func<Task>? onOpenCardRecoveryCenterAsync = null)
    {
        return new PosTerminalViewModel(
            _priceIndex,
            _cart,
            session,
            onOpenPayment,
            onOpenSpecialProductsAsync,
            _localization,
            userFeedbackService: _userFeedbackService,
            promotionEvaluationService: _promotionEvaluationService,
            onHoldOrderAsync: onHoldOrderAsync,
            onRecallOrderAsync: onRecallOrderAsync,
            onOpenHistoryAsync: onOpenHistoryAsync,
            onOpenDailyCloseAsync: onOpenDailyCloseAsync,
            onOpenSettingsAsync: onOpenSettingsAsync,
            onOpenCustomerDisplay: onOpenCustomerDisplay,
            syncCatalogAsync: syncCatalogAsync,
            resetCatalogAsync: resetCatalogAsync,
            refreshOnlineAsync: refreshOnlineAsync,
            rawScannerService: _rawScannerService,
            onReregisterDeviceAsync: onReregisterDeviceAsync,
            workflowService: workflowService,
            onOpenReturns: onOpenReturns,
            onPrintLastReceiptAsync: onPrintLastReceiptAsync,
            onOpenCashDrawerAsync: onOpenCashDrawerAsync,
            onExitApplicationAsync: onExitApplicationAsync,
            tryLoginCashierFromScannerFallbackAsync: tryLoginCashierFromScannerFallbackAsync,
            cashierSessionContext: _cashierSessionContext,
            enforcePermissionsWhenNoCashier: _enforceCashierPermissions,
            operationAuditLogger: _operationAuditLogger,
            onLockCashierAsync: onLockCashierAsync,
            operationAuthorizationService: _operationAuthorizationService,
            onOpenCardRecoveryCenterAsync: onOpenCardRecoveryCenterAsync,
            // 首页「取单」按钮角标：今天仍可取的挂单数量（本机 + 本店共享）。
            heldOrderTodayCountService: _heldOrderTodayCountService,
            // 侧栏「钱箱」：现金存入 / 取出；弹窗里「今日应有现金」取今天的日结统计（与日结页同一个算法）。
            cashMovementService: _cashMovementService,
            cashMovementPrintService: _cashMovementPrintService,
            loadExpectedCashAsync: _cashMovementService is null
                ? null
                : async cancellationToken =>
                    (await _dailyCloseService.LoadReportAsync(session, _cashMovementService.Today, cancellationToken)).ExpectedCashAmount,
            // 总部（全局 / 门店 / 设备）是否开了「现金存入 / 取出」；没开时侧栏仍是原来的「开钱箱」。
            posSettingsService: PosSettingsService,
            // 设置页「无交易开钱箱需要再次扫码」：每次点开钱箱都现读小票设置仓储，改设置后立即生效。
            isNoSaleCashDrawerRescanRequiredAsync: _receiptPrinterSettingsStore is null
                ? null
                : async cancellationToken =>
                    (await _receiptPrinterSettingsStore.LoadAsync(cancellationToken)).NoSaleCashDrawerRequiresRescan,
            // 设置页「退货操作需要再次扫码」：每次点「退款」都现读，改设置后立即生效。
            isReturnsRescanRequiredAsync: _receiptPrinterSettingsStore is null
                ? null
                : async cancellationToken =>
                    (await _receiptPrinterSettingsStore.LoadAsync(cancellationToken)).ReturnsRequireRescan,
            releaseSharedHeldOrderAsync: _sharedHeldOrderCoordinator is null
                ? null
                : (claimId, currentSession, cancellationToken) =>
                    _sharedHeldOrderCoordinator.ReleaseActiveClaimAsync(
                        claimId,
                        currentSession,
                        cancellationToken));
    }

    public SpecialProductsViewModel CreateSpecialProductsViewModel(
        PosSessionState session,
        Action onBack,
        Action<CartLine>? onCartLineAdded = null)
    {
        return new SpecialProductsViewModel(
            _priceIndex,
            _cart,
            _catalogRepository,
            _specialProductService,
            session,
            _localization,
            onBack,
            onCartLineAdded,
            _specialProductsWorkflowService,
            _rawScannerService,
            cashierSessionContext: _cashierSessionContext,
            enforcePermissionsWhenNoCashier: _enforceCashierPermissions,
            operationAuthorizationService: _operationAuthorizationService,
            operationAuditLogger: _operationAuditLogger);
    }

    public ReceiptReturnsViewModel CreateReceiptReturnsViewModel(
        PosSessionState session,
        Action onBack,
        Action<CartLine>? onReturnLineAdded = null)
    {
        return new ReceiptReturnsViewModel(
            _receiptReturnsWorkflowService,
            session,
            onBack,
            onReturnLineAdded,
            _rawScannerService,
            _localization,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _operationAuthorizationService,
            _cart,
            _operationAuditLogger);
    }

    public PaymentViewModel CreatePaymentViewModel(
        PosSessionState session,
        Action? onBackToPos = null,
        Action? onShowInstallmentCenter = null,
        Func<Task<bool>>? recoverPreviousCardTransactionAsync = null,
        ILinklyFallbackPromptCoordinator? linklyFallbackPromptCoordinator = null,
        Func<InstallmentOrderSummary, Task>? onInstallmentOrderCreatedAsync = null,
        Func<Task<bool>>? confirmInstallmentFullFirstPaymentAsync = null)
    {
        return new PaymentViewModel(
            _cart,
            _cashPaymentWorkflowService,
            session,
            _localization,
            onBackToPos,
            onShowInstallmentCenter,
            recoverPreviousCardTransactionAsync,
            linklyFallbackPromptCoordinator,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _installmentOrderService,
            onInstallmentOrderCreatedAsync,
            confirmInstallmentFullFirstPaymentAsync,
            _operationAuditLogger,
            _operationAuthorizationService,
            cardTerminalSetupService: _cardTerminalSetupService,
            paymentMethodSettingsService: _paymentMethodSettingsService);
    }

    /// <summary>
    /// 日结后凌晨重启的协调器提供者。用委托延迟解析：协调器依赖 MainViewModel，而 MainViewModel 在构造时就创建本工厂，
    /// 直接注入会形成循环依赖，所以由 ServiceRegistration 在 MainViewModel 构造完成后再配置。
    /// </summary>
    public Func<IPostDailyCloseRestartCoordinator?>? RestartCoordinatorProvider { get; set; }

    /// <summary>凌晨自动休眠协调器提供者（设置页「休眠测试」用）；与重启协调器同理延迟解析。</summary>
    public Func<INightlyHibernateCoordinator?>? HibernateCoordinatorProvider { get; set; }

    /// <summary>日结保存成功后请主界面自动登出收银员（参数为排定的凌晨重启时间），返回登出前的等待时间；由 MainViewModel 配置。</summary>
    public Func<DateTimeOffset?, TimeSpan?>? RequestAutoLogoutAfterDailyClose { get; set; }

    /// <summary>
    /// 总部下发的收银端设置（业务开关）：设置页「业务开关」分类与各处同名开关的锁定、收银页「钱箱」面板的开关都靠它；
    /// 同样在 MainViewModel 构造完成后配置，没有时（测试 / 预览）各开关保持原来的纯本机行为。
    /// </summary>
    public IPosSettingsService? PosSettingsService { get; set; }

    /// <summary>设置页「日结后凌晨自动重启」开关的存储；同样在 MainViewModel 构造完成后配置。</summary>
    public ISystemRestartSettingsStore? SystemRestartSettingsStore { get; set; }

    /// <summary>设置页「扫码枪灵敏度」的存储；同样在 MainViewModel 构造完成后配置。</summary>
    public IScannerSettingsStore? ScannerSettingsStore { get; set; }

    /// <summary>设置页「Zeller」分页（检查配对、配对、启用）用的协调器；同样在 MainViewModel 构造完成后配置，没有时分页里的按钮不可用。</summary>
    public ZellerSettingsCoordinator? ZellerSettingsCoordinator { get; set; }

    public DailyCloseViewModel CreateDailyCloseViewModel(
        PosSessionState session,
        Action? returnToPos = null,
        Func<DateTime, Task<bool>>? confirmLinklySettlementAsync = null,
        Func<string, Task<bool>>? confirmDailyCloseSaveAsync = null)
    {
        return new DailyCloseViewModel(
            _dailyCloseService,
            _dailyClosePrintService,
            session,
            _localization,
            returnToPos,
            _cashierSessionContext,
            _enforceCashierPermissions,
            _operationAuditLogger,
            _operationAuthorizationService,
            _linklySettlementService,
            confirmLinklySettlementAsync,
            RestartCoordinatorProvider,
            RequestAutoLogoutAfterDailyClose,
            confirmDailyCloseSaveAsync);
    }

    public SettingsViewModel CreateSettingsViewModel(
        PosSessionState? session = null,
        Func<CancellationToken, Task>? downloadCatalogAsync = null,
        Func<CancellationToken, Task>? resetCatalogAsync = null,
        Func<Task<DeviceReregistrationStartResult>>? reregisterDeviceAsync = null,
        Action? returnToPos = null,
        Func<CancellationToken, Task>? resetTestSalesDataAsync = null,
        Func<Task<bool>>? confirmResetTestSalesDataAsync = null,
        Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? checkForAppUpdateAsync = null,
        Func<string, Task<bool>>? confirmLinklyTerminalAssignmentAsync = null)
    {
        return new SettingsViewModel(
            _cardTerminalSetupService!,
            _localization,
            downloadCatalogAsync,
            resetCatalogAsync,
            reregisterDeviceAsync,
            returnToPos,
            _receiptPrinterSettingsStore,
            _receiptPrintService,
            resetTestSalesDataAsync: resetTestSalesDataAsync,
            confirmResetTestSalesDataAsync: confirmResetTestSalesDataAsync,
            cardRecoveryResultDialogService: _cardRecoveryResultDialogService,
            checkForAppUpdateAsync: checkForAppUpdateAsync ?? _checkForAppUpdateAsync,
            appUpdateChannel: _appUpdateChannelProvider?.CurrentChannel,
            cashierSessionContext: _cashierSessionContext,
            enforcePermissionsWhenNoCashier: _enforceCashierPermissions,
            apiServerSettings: _apiServerSettings,
            operationAuthorizationService: _operationAuthorizationService,
            storeReceiptProfileApiClient: _storeReceiptProfileApiClient,
            session: session,
            remoteMaintenanceService: _remoteMaintenanceService,
            confirmLinklyTerminalAssignmentAsync: confirmLinklyTerminalAssignmentAsync,
            paymentMethodSettingsService: _paymentMethodSettingsService,
            catalogSyncStatusService: _catalogSyncStatusService,
            operationAuditLogger: _operationAuditLogger,
            receiptProfileSyncService: _receiptProfileSyncService,
            mobileAppDownloadService: _mobileAppDownloadService,
            systemRestartSettingsStore: SystemRestartSettingsStore,
            restartCoordinatorProvider: RestartCoordinatorProvider,
            scannerSettingsStore: ScannerSettingsStore,
            // 设置页改了直接保存；离开时有保存失败 / 未生效的修改会提示。
            autoSaveSettings: true,
            zellerSettingsCoordinator: ZellerSettingsCoordinator,
            posSettingsService: PosSettingsService,
            hibernateCoordinatorProvider: HibernateCoordinatorProvider);
    }

    public CustomerDisplayViewModel CreateCustomerDisplayViewModel()
    {
        return new CustomerDisplayViewModel();
    }
}
