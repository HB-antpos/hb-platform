using System.Diagnostics;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.Services.Facades;

namespace Hbpos.Client.Wpf.ViewModels;

internal sealed class ScreenNavigator
{
    private readonly MainChildViewModelFactory _factory;
    private readonly PosCartService _cart;
    private readonly ILocalizationService _localization;
    private readonly ISuspendedOrderService? _suspendedOrderService;
    private readonly ICardTerminalSetupService? _cardTerminalSetupService;
    private readonly ITestSalesDataResetService? _testSalesDataResetService;
    private readonly IConfirmationDialogService _confirmationDialogService;
    private readonly ICustomerDisplayOrchestrator _customerDisplayOrchestrator;
    private readonly ILinklyFallbackPromptCoordinator? _linklyFallbackPromptCoordinator;
    private readonly ICardPaymentRecoveryService? _cardPaymentRecoveryService;
    private readonly Func<CardRecoveryAttemptKey, CardPaymentRecoveryResult, Task> _onCardRecoveryCenterResultAsync;
    private readonly Func<CancellationToken, Task> _syncCatalogAndReloadAsync;
    private readonly Func<CancellationToken, Task> _resetCatalogAndReloadAsync;
    private readonly Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? _checkForAppUpdateAsync;
    private readonly Func<Task<DeviceReregistrationStartResult>> _beginDeviceReregistrationAsync;
    private readonly Func<Task<bool>>? _recoverActiveCardPaymentSessionFromPaymentAsync;
    private readonly Func<InstallmentOrderSummary, Task> _onInstallmentOrderCreatedAsync;
    private readonly Func<Guid, Task<string?>>? _printInstallmentRefundVouchersAsync;
    // 中文注释：分期动作（中心还款 / 取消 / 修改商品行）完成后自动出分期小票，由 MainViewModel 提供。
    private readonly Func<Guid, Task>? _printInstallmentReceiptAsync;

    // Callbacks provided by MainViewModel for integration points.
    private readonly Action<object?> _setScreen;
    private readonly Action<PaymentViewModel> _onPaymentCreated;
    private readonly Action<PaymentViewModel> _onPaymentDisposed;
    private readonly Func<TransactionHistoryViewModel, Task> _printSelectedHistoryReceiptAsync;
    private readonly Action<string> _setStatusMessage;
    private readonly Func<LocalOrder?> _getLastCompletedOrder;
    private readonly Action<LocalOrder?> _setLastCompletedOrder;

    // Screen state
    private object? _currentScreen;
    private PosTerminalViewModel? _cachedPosTerminalScreen;
    private PaymentViewModel? _cachedCashPaymentScreen;
    private SpecialProductsViewModel? _cachedSpecialProductsScreen;

    // Navigation commands
    public IRelayCommand ShowPosCommand { get; }
    public IRelayCommand ShowCashPaymentCommand { get; }
    public IRelayCommand ShowReturnsCommand { get; }
    public IAsyncRelayCommand ShowPaymentSuccessCommand { get; }
    public IAsyncRelayCommand ShowHistoryCommand { get; }
    public IAsyncRelayCommand ShowDailyCloseCommand { get; }
    public IRelayCommand ShowCustomerDisplayCommand { get; }
    public IAsyncRelayCommand ShowSettingsCommand { get; }


    public ScreenNavigator(
        MainChildViewModelFactory factory,
        PosCartService cart,
        ILocalizationService localization,
        ISuspendedOrderService? suspendedOrderService,
        ICardTerminalSetupService? cardTerminalSetupService,
        ITestSalesDataResetService? testSalesDataResetService,
        IConfirmationDialogService confirmationDialogService,
        ICustomerDisplayOrchestrator customerDisplayOrchestrator,
        ILinklyFallbackPromptCoordinator? linklyFallbackPromptCoordinator,
        ICardPaymentRecoveryService? cardPaymentRecoveryService,
        Func<CardRecoveryAttemptKey, CardPaymentRecoveryResult, Task> onCardRecoveryCenterResultAsync,
        Func<CancellationToken, Task> syncCatalogAndReloadAsync,
        Func<CancellationToken, Task> resetCatalogAndReloadAsync,
        Func<CancellationToken, Task<AppUpdateCoordinatorResult>>? checkForAppUpdateAsync,
        Func<Task<DeviceReregistrationStartResult>> beginDeviceReregistrationAsync,
        Func<Task<bool>>? recoverActiveCardPaymentSessionFromPaymentAsync,
        Func<InstallmentOrderSummary, Task> onInstallmentOrderCreatedAsync,
        Action<object?> setScreen,
        Action<PaymentViewModel> onPaymentCreated,
        Action<PaymentViewModel> onPaymentDisposed,
        Func<TransactionHistoryViewModel, Task> printSelectedHistoryReceiptAsync,
        Action<string> setStatusMessage,
        Func<LocalOrder?> getLastCompletedOrder,
        Action<LocalOrder?> setLastCompletedOrder,
        Func<Guid, Task<string?>>? printInstallmentRefundVouchersAsync = null,
        Func<Guid, Task>? printInstallmentReceiptAsync = null)
    {
        _factory = factory;
        _cart = cart;
        _localization = localization;
        _suspendedOrderService = suspendedOrderService;
        _cardTerminalSetupService = cardTerminalSetupService;
        _testSalesDataResetService = testSalesDataResetService;
        _confirmationDialogService = confirmationDialogService;
        _customerDisplayOrchestrator = customerDisplayOrchestrator;
        _linklyFallbackPromptCoordinator = linklyFallbackPromptCoordinator;
        _cardPaymentRecoveryService = cardPaymentRecoveryService;
        _onCardRecoveryCenterResultAsync = onCardRecoveryCenterResultAsync;
        _syncCatalogAndReloadAsync = syncCatalogAndReloadAsync;
        _resetCatalogAndReloadAsync = resetCatalogAndReloadAsync;
        _checkForAppUpdateAsync = checkForAppUpdateAsync;
        _beginDeviceReregistrationAsync = beginDeviceReregistrationAsync;
        _recoverActiveCardPaymentSessionFromPaymentAsync = recoverActiveCardPaymentSessionFromPaymentAsync;
        _onInstallmentOrderCreatedAsync = onInstallmentOrderCreatedAsync;
        _printInstallmentRefundVouchersAsync = printInstallmentRefundVouchersAsync;
        _printInstallmentReceiptAsync = printInstallmentReceiptAsync;
        _setScreen = setScreen;
        _onPaymentCreated = onPaymentCreated;
        _onPaymentDisposed = onPaymentDisposed;
        _printSelectedHistoryReceiptAsync = printSelectedHistoryReceiptAsync;
        _setStatusMessage = setStatusMessage;
        _getLastCompletedOrder = getLastCompletedOrder;
        _setLastCompletedOrder = setLastCompletedOrder;

        ShowPosCommand = new RelayCommand(ShowPos);
        ShowCashPaymentCommand = new RelayCommand(ShowCashPayment, () => !_cart.IsEmpty);
        ShowReturnsCommand = new RelayCommand(ShowReturns);
        ShowPaymentSuccessCommand = new AsyncRelayCommand(ShowPaymentSuccessLatestAsync);
        ShowHistoryCommand = new AsyncRelayCommand(ShowHistoryAsync);
        ShowDailyCloseCommand = new AsyncRelayCommand(ShowDailyCloseAsync);
        ShowCustomerDisplayCommand = new RelayCommand(ShowCustomerDisplay);
        ShowSettingsCommand = new AsyncRelayCommand(ShowSettingsAsync);

    }

    // ── Public getters for MainViewModel pass-through ──

    public object? CurrentScreen => _currentScreen;

    public void SetCurrentScreen(object? screen)
    {
        _currentScreen = screen;
        _setScreen(screen);
        SyncPosTerminalVisibility();
    }

    /// <summary>
    /// 首页可见性通知：挂单角标只在首页显示时刷新 / 轮询。
    /// 以 _setScreen 之后的 _currentScreen 为准（API 切换冻结时回调内会把屏幕改回冻结屏）；
    /// 通知只改标志、起停定时器并发起异步刷新，不抛异常、不阻塞导航。
    /// </summary>
    private void SyncPosTerminalVisibility()
    {
        if (PosTerminal is not { } posTerminal)
        {
            return;
        }

        if (ReferenceEquals(_currentScreen, posTerminal))
        {
            posTerminal.OnScreenShown();
        }
        else
        {
            posTerminal.OnScreenHidden();
        }
    }

    public PosTerminalViewModel? CachedPosTerminalScreen => _cachedPosTerminalScreen;
    public PaymentViewModel? CachedCashPaymentScreen => _cachedCashPaymentScreen;
    public SpecialProductsViewModel? CachedSpecialProductsScreen => _cachedSpecialProductsScreen;

    // ── Screen active-state computed properties ──

    public bool IsPosTerminalScreenActive => ReferenceEquals(_currentScreen, _cachedPosTerminalScreen);
    public bool IsCashPaymentScreenActive => ReferenceEquals(_currentScreen, _cachedCashPaymentScreen);
    public bool IsSpecialProductsScreenActive => ReferenceEquals(_currentScreen, _cachedSpecialProductsScreen);
    public bool IsFallbackScreenActive => _currentScreen is not null &&
        !IsPosTerminalScreenActive &&
        !IsCashPaymentScreenActive &&
        !IsSpecialProductsScreenActive;

    // 标题栏页面标题统一由 MainViewModel.ActivePageTitleText 解析（含设备注册页与启动闸门的 null 保护），这里不再维护副本。

    // ── Screen VM instances ──

    public PosTerminalViewModel? PosTerminal { get; set; }
    public SpecialProductsViewModel? SpecialProducts { get; set; }
    public PaymentViewModel? CashPayment { get; set; }
    public InstallmentCenterViewModel? InstallmentCenter { get; set; }
    public InstallmentCreateViewModel? InstallmentCreate { get; set; }
    public ReceiptReturnsViewModel? ReceiptReturns { get; set; }
    public PaymentSuccessViewModel PaymentSuccess { get; set; } = null!;
    public TransactionHistoryViewModel? TransactionHistory { get; set; }
    public DailyCloseViewModel? DailyClose { get; set; }
    public SettingsViewModel? Settings { get; set; }
    public CardRecoveryCenterViewModel? CardRecoveryCenter { get; set; }

    /// <summary>
    /// 从异常中心返回时按本地队列全量重算主页角标。中心自己回写的数字只含卡交易、
    /// 且仅在各渠道都加载成功时才回写，主管确认后主页可能一直停在旧数字。
    /// </summary>
    public Func<Task>? RefreshCardRecoveryCountAsync { get; set; }

    private CustomerDisplayViewModel? _customerDisplay;
    public CustomerDisplayViewModel CustomerDisplay => _customerDisplay ??= _factory.CreateCustomerDisplayViewModel();

    // ── Session (updated by MainViewModel) ──

    public PosSessionState Session { get; set; } = new("HB POS", "1002", "Main Branch", "Terminal 04", "C001", "Alice", false, 0);

    // ── Startup options ──

    public AppStartupOptions? StartupOptions { get; set; }

    // ── Navigation methods ──

    public void ShowPos()
    {
        if (PosTerminal is null)
        {
            return;
        }

        SetCurrentScreen(PosTerminal);
    }

    // 中文注释：结账完成后留在收银主页，在购物车区域显示成功卡片，扫码或加入商品后自动收起。
    public void ShowCompletedSaleOnPos()
    {
        ShowPos();
        PosTerminal?.ShowLastSale(PaymentSuccess);
    }

    public async Task ShowCardRecoveryCenterAsync()
    {
        if (_cardPaymentRecoveryService is null)
        {
            _setStatusMessage(_localization.T("cardRecovery.center.status.unavailable"));
            return;
        }

        var originPayment =
            ReferenceEquals(_currentScreen, CashPayment) &&
            ReferenceEquals(CashPayment, _cachedCashPaymentScreen)
                ? CashPayment
                : null;
        Action returnFromRecoveryCenter = ShowPos;
        if (originPayment is not null)
        {
            returnFromRecoveryCenter = () =>
            {
                // 未解决交易返回原支付实例，避免 PrepareForEntry 清掉同一购物车的未知结果锁。
                if (ReferenceEquals(CashPayment, originPayment) &&
                    ReferenceEquals(_cachedCashPaymentScreen, originPayment))
                {
                    SetCurrentScreen(originPayment);
                    return;
                }

                // 原支付实例已被替换或释放时不得恢复陈旧页面。
                ShowPos();
            };
        }

        var backToOrigin = returnFromRecoveryCenter;
        returnFromRecoveryCenter = () =>
        {
            backToOrigin();
            _ = RefreshCardRecoveryCountAsync?.Invoke();
        };

        CardRecoveryCenter?.Dispose();
        CardRecoveryCenter = _factory.CreateCardRecoveryCenterViewModel(
            _cardPaymentRecoveryService,
            Session,
            returnFromRecoveryCenter,
            count =>
            {
                if (PosTerminal is not null)
                {
                    PosTerminal.CardRecoveryOpenCount = count;
                }
            },
            _onCardRecoveryCenterResultAsync);
        SetCurrentScreen(CardRecoveryCenter);
        await CardRecoveryCenter.LoadAsync();
    }

    public Task ShowSpecialProductsAsync()
    {
        if (SpecialProducts is null)
        {
            return Task.CompletedTask;
        }

        SpecialProducts.Session = Session;
        PrepareCachedSpecialProductsScreen();
        SpecialProducts.ActivateForEntry();
        SetCurrentScreen(SpecialProducts);
        _ = EnsureSpecialProductsLoadedAsync(SpecialProducts);
        return Task.CompletedTask;
    }

    public void ShowReturns()
    {
        if (ReceiptReturns is null)
        {
            return;
        }

        ReceiptReturns.Session = Session;
        SetCurrentScreen(ReceiptReturns);
    }

    public void ShowCashPayment()
    {
        if (_cart.IsEmpty)
        {
            ShowPos();
            return;
        }

        PrepareCachedCashPaymentScreen();
        if (CashPayment is null)
        {
            ShowPos();
            return;
        }

        CashPayment.PrepareForEntry(Session);
        SetCurrentScreen(CashPayment);
    }

    public void ShowInstallmentCenter()
    {
        if (CashPayment is null)
        {
            return;
        }

        // 分期入口从支付页进入，先带上当前购物车汇总做 UI 骨架展示。
        InstallmentCenter ??= CreateInstallmentCenterViewModel();
        // 分期中心视图模型常驻复用，每次进入都要重设「返回」去向，避免沿用上次从历史页进入时的设置。
        InstallmentCenter.SetBackTarget(InstallmentCenterBackTarget.Payment);
        InstallmentCenter.Prepare(Session, CreateCurrentCartSnapshot());
        SetCurrentScreen(InstallmentCenter);
        _ = InstallmentCenter.LoadAsync();
    }

    /// <summary>
    /// 历史页「在线」来源里的「分期中心」入口：不依赖付款页，直接进入分期中心整页。
    /// 「返回」回到历史页本身（见 <see cref="BackFromInstallmentCenter"/>）。
    /// </summary>
    public void ShowInstallmentCenterFromHistory()
    {
        InstallmentCenter ??= CreateInstallmentCenterViewModel();
        InstallmentCenter.SetBackTarget(InstallmentCenterBackTarget.History);
        // 带上当前购物车汇总（购物车为空时为 null，分期中心已能处理）。
        InstallmentCenter.Prepare(Session, CreateCurrentCartSnapshot());
        SetCurrentScreen(InstallmentCenter);
        _ = InstallmentCenter.LoadAsync();
    }

    /// <summary>
    /// 分期中心「返回」按钮的统一落点：按进入时设定的去向回到历史页或付款页。
    /// 回历史页只切换当前屏幕，不重新加载——历史页视图模型常驻缓存，来源 / 日期 / 关键词 / 选中订单原样保留。
    /// 历史页视图模型若已被释放（如设备重新注册后清屏），退回收银首页。
    /// </summary>
    public void BackFromInstallmentCenter()
    {
        if (InstallmentCenter?.BackTarget == InstallmentCenterBackTarget.History)
        {
            if (TransactionHistory is null)
            {
                ShowPos();
                return;
            }

            SetCurrentScreen(TransactionHistory);
            return;
        }

        ShowCashPayment();
    }

    public async Task ShowInstallmentCreateAsync(PosCartServiceSnapshot? cartSnapshot)
    {
        InstallmentCreate ??= CreateInstallmentCreateViewModel();
        InstallmentCreate.Prepare(Session, cartSnapshot);
        SetCurrentScreen(InstallmentCreate);
        await Task.CompletedTask;
    }

    public Task ShowInstallmentRepaymentAsync(InstallmentOrderSummary order)
    {
        PrepareCachedCashPaymentScreen();
        if (CashPayment is null)
        {
            ShowPos();
            return Task.CompletedTask;
        }

        // 中文注释：历史分期续付复用普通支付页，只替换收款目标为原分期单余额。
        CashPayment.PrepareForInstallmentRepayment(Session, order);
        SetCurrentScreen(CashPayment);
        return Task.CompletedTask;
    }

    public async Task ShowPaymentSuccessLatestAsync()
    {
        var lastCompletedOrder = _getLastCompletedOrder();
        if (lastCompletedOrder is not null)
        {
            await PaymentSuccess.LoadFromOrderAsync(lastCompletedOrder);
        }
        else
        {
            await PaymentSuccess.LoadLatestAsync();
        }

        ShowCompletedSaleOnPos();
    }

    public async Task ShowHistoryAsync()
    {
        TransactionHistory ??= CreateTransactionHistoryViewModel();
        TransactionHistory.ResetDateRangeToToday();
        // 历史页视图模型常驻复用：每次进入都清掉上次留下的关键词（页签沿用上次选择）。
        TransactionHistory.ClearKeywordForEntry();
        await TransactionHistory.LoadAsync();
        SetCurrentScreen(TransactionHistory);
    }

    /// <summary>
    /// 收银页功能栏「历史」入口（今天没有挂单时）：固定落在「本地」订单页签、日期为今天、关键词清空。
    /// 与 <see cref="ShowHistoryAsync"/> 不同，不沿用上次离开时停的页签。
    /// </summary>
    public async Task ShowLocalHistoryAsync()
    {
        TransactionHistory ??= CreateTransactionHistoryViewModel();
        await TransactionHistory.ShowLocalOrdersAsync();
        SetCurrentScreen(TransactionHistory);
    }

    public async Task ShowDailyCloseAsync()
    {
        DailyClose ??= _factory.CreateDailyCloseViewModel(
            Session,
            ShowPos,
            _confirmationDialogService.ConfirmLinklySettlementAsync,
            _confirmationDialogService.ConfirmDailyCloseSaveAsync);
        DailyClose.Session = Session;
        await DailyClose.LoadAsync();
        SetCurrentScreen(DailyClose);
    }

    public async Task ShowSettingsAsync()
    {
        if (_cardTerminalSetupService is null)
        {
            _setStatusMessage(_localization.T("main.settingsUnavailable"));
            return;
        }

        Func<CancellationToken, Task>? resetTestSalesDataAsync = null;
        Func<Task<bool>>? confirmResetTestSalesDataAsync = null;
#if DEBUG
        resetTestSalesDataAsync = async cancellationToken =>
        {
            if (_testSalesDataResetService is null)
            {
                throw new InvalidOperationException(_localization.T("settings.status.testSalesDataResetNotConfigured"));
            }

            await _testSalesDataResetService.ResetAsync(cancellationToken);
        };
        confirmResetTestSalesDataAsync = _confirmationDialogService.ConfirmResetTestSalesDataAsync;
#endif

        Settings ??= _factory.CreateSettingsViewModel(
            session: Session,
            downloadCatalogAsync: async cancellationToken =>
            {
                await _syncCatalogAndReloadAsync(cancellationToken);
            },
            resetCatalogAsync: async cancellationToken =>
            {
                await _resetCatalogAndReloadAsync(cancellationToken);
            },
            reregisterDeviceAsync: _beginDeviceReregistrationAsync,
            returnToPos: ShowPos,
            resetTestSalesDataAsync: resetTestSalesDataAsync,
            confirmResetTestSalesDataAsync: confirmResetTestSalesDataAsync,
            checkForAppUpdateAsync: _checkForAppUpdateAsync,
            confirmLinklyTerminalAssignmentAsync: _confirmationDialogService.ConfirmLinklyTerminalAssignmentAsync);
        await Settings.LoadAsync();
        SetCurrentScreen(Settings);
    }

    public async Task ShowSuspendedHistoryAsync()
    {
        TransactionHistory ??= CreateTransactionHistoryViewModel();
        // 进到这里说明今天有挂单：本机没有时自动看非本机，避免角标有数字、列表却是空的。
        await TransactionHistory.ShowSuspendedOrdersAsync(fallbackToOtherScopeWhenLocalEmpty: true);
        SetCurrentScreen(TransactionHistory);
    }

    /// <summary>
    /// 挂起当前购物车。返回落库的挂单 Guid，供收银页把它写进 ORDER_HOLD 审计；
    /// 服务不可用或挂单失败（异常已转成状态提示）时返回 null。
    /// </summary>
    public async Task<Guid?> SuspendCurrentOrderAsync()
    {
        if (_suspendedOrderService is null)
        {
            _setStatusMessage(_localization.T("main.suspendedUnavailable"));
            return null;
        }

        try
        {
            var suspended = await _suspendedOrderService.SuspendCurrentOrderAsync(Session);
            PosTerminal?.RefreshCart();
            CashPayment?.RefreshCart();
            _setStatusMessage(string.Format(_localization.CurrentCulture, _localization.T("main.suspendedSaved"), ReceiptOrderShortCode.Create(suspended.SuspendedOrderGuid)));
            return suspended.SuspendedOrderGuid;
        }
        catch (Exception ex)
        {
            _setStatusMessage(ex.Message);
            return null;
        }
    }

    public void ShowCustomerDisplay()
    {
        LoadCustomerDisplayFromCart(forceAdvertisementRefresh: true);
        SetCurrentScreen(CustomerDisplay);
    }

    public void NavigateFromStartup(string? initialScreen)
    {
        switch ((initialScreen ?? "pos").Trim().ToLowerInvariant())
        {
            case "cash":
            case "payment":
                ShowCashPayment();
                break;
            case "success":
                var lastCompletedOrder = _getLastCompletedOrder();
                if (lastCompletedOrder is not null)
                {
                    PaymentSuccess.LoadFromOrder(lastCompletedOrder);
                }

                ShowCompletedSaleOnPos();
                break;
            case "history":
                _ = ShowHistoryAsync();
                break;
            case "settings":
                _ = ShowSettingsAsync();
                break;
            case "customer":
            case "display":
                ShowCustomerDisplay();
                break;
            default:
                ShowPos();
                break;
        }
    }

    public Task OnSuspendedOrderRecalledAsync()
    {
        PosTerminal?.RefreshCart();
        CashPayment?.RefreshCart();
        // 取单成功：本机 / 共享挂单少了一张，立即重算首页「取单」角标（绕过远端缓存取最新）。
        // 先于 ShowPos 发起，这样进入首页时的普通刷新会并入这次强制刷新，不重复请求。
        _ = PosTerminal?.RefreshHeldOrderTodayCountAsync(forceRemoteRefresh: true);
        ShowPos();
        _setStatusMessage(_localization.T("main.suspendedRecalled"));
        return Task.CompletedTask;
    }

    public void ResetForNewTransaction()
    {
        _cart.Clear();
        ShowCashPaymentCommand.NotifyCanExecuteChanged();
        ShowPos();
    }

    // ── Cache management ──

    public void PrepareCachedCashPaymentScreen()
    {
        if (CashPayment is null)
        {
            CashPayment = _factory.CreatePaymentViewModel(
                Session,
                ShowPos,
                ShowInstallmentCenter,
                _recoverActiveCardPaymentSessionFromPaymentAsync,
                _linklyFallbackPromptCoordinator,
                _onInstallmentOrderCreatedAsync,
                ConfirmInstallmentFullFirstPaymentAsync);
            _onPaymentCreated(CashPayment);
        }

        if (ReferenceEquals(_cachedCashPaymentScreen, CashPayment))
        {
            return;
        }

        _cachedCashPaymentScreen = CashPayment;
    }

    private Task<bool> ConfirmInstallmentFullFirstPaymentAsync() =>
        _confirmationDialogService.ConfirmInstallmentFullFirstPaymentAsync();

    public void PrepareCachedSpecialProductsScreen()
    {
        if (SpecialProducts is null || ReferenceEquals(_cachedSpecialProductsScreen, SpecialProducts))
        {
            return;
        }

        var stopwatch = Stopwatch.StartNew();
        _cachedSpecialProductsScreen = SpecialProducts;
        stopwatch.Stop();
        ConsoleLog.Write(
            "SpecialProducts",
            $"special screen view prepared store={Session.StoreCode} elapsedMs={stopwatch.ElapsedMilliseconds}");
    }

    public void ClearCashPaymentCache()
    {
        if (CashPayment is not null)
        {
            _onPaymentDisposed(CashPayment);
            CashPayment.Dispose();
        }

        _cachedCashPaymentScreen = null;
        CashPayment = null;
    }

    public void SetCachedPosTerminalScreen(PosTerminalViewModel? value)
    {
        _cachedPosTerminalScreen = value;
    }

    public void SetCachedSpecialProductsScreen(SpecialProductsViewModel? value)
    {
        _cachedSpecialProductsScreen = value;
    }

    // ── Clear all screens (for dispose) ──

    public void ClearScreens()
    {
        PosTerminal?.Dispose();
        PosTerminal = null;
        SpecialProducts?.Dispose();
        SpecialProducts = null;
        ReceiptReturns?.Dispose();
        ReceiptReturns = null;
        Settings?.Dispose();
        Settings = null;
        CardRecoveryCenter?.Dispose();
        CardRecoveryCenter = null;
        (DailyClose as IDisposable)?.Dispose();
        DailyClose = null;
        (InstallmentCenter as IDisposable)?.Dispose();
        InstallmentCenter = null;
        (InstallmentCreate as IDisposable)?.Dispose();
        InstallmentCreate = null;
        (TransactionHistory as IDisposable)?.Dispose();
        TransactionHistory = null;
        ClearCashPaymentCache();
        _customerDisplay = null;
    }

    // ── Helper methods ──

    public void LoadCustomerDisplayFromCart(bool forceAdvertisementRefresh = false)
    {
        // 显式打开客显页面要立即拿最新广告；购物车变化调用保持默认节流。
        _customerDisplayOrchestrator.LoadFromCart(
            CustomerDisplay,
            Session,
            _cart,
            forceAdvertisementRefresh: forceAdvertisementRefresh);
    }

    public PosCartServiceSnapshot? CreateCurrentCartSnapshot()
    {
        if (_cart.IsEmpty)
        {
            return null;
        }

        return new PosCartServiceSnapshot(
            _cart.TotalAmount,
            _cart.DiscountAmount,
            _cart.ActualAmount,
            _cart.Lines.Select(line => new PosCartLineServiceSnapshot(
                line.ProductCode,
                line.ReferenceCode,
                line.DisplayName,
                line.LookupCode,
                line.ItemNumber,
                line.Quantity,
                line.UnitPrice,
                line.DiscountAmount,
                line.ActualAmount)).ToList());
    }

    public void RefreshCartRelatedState()
    {
        CashPayment?.RefreshCart();
        InstallmentCenter?.Prepare(Session, CreateCurrentCartSnapshot());
        if (InstallmentCreate is not null)
        {
            InstallmentCreate.CartSnapshot = CreateCurrentCartSnapshot();
        }

        ShowCashPaymentCommand.NotifyCanExecuteChanged();
    }

    // ── Factory helper methods for creating child VMs ──

    public TransactionHistoryViewModel CreateTransactionHistoryViewModel()
    {
        var viewModel = _factory.CreateTransactionHistoryViewModel(
            Session,
            OnSuspendedOrderRecalledAsync,
            ShowPos,
            viewModel => _printSelectedHistoryReceiptAsync(viewModel),
            ShowInstallmentRepaymentAsync,
            _confirmationDialogService,
            ShowInstallmentCenterFromHistory);
        viewModel.PrintInstallmentReceiptAsync = _printInstallmentReceiptAsync;
        return viewModel;
    }

    public InstallmentCenterViewModel CreateInstallmentCenterViewModel()
    {
        var viewModel = _factory.CreateInstallmentCenterViewModel(
            Session,
            ShowInstallmentCreateAsync,
            // 「返回」按分期中心当前的去向分流：历史页入口回历史页，付款页入口回付款页。
            BackFromInstallmentCenter,
            _printInstallmentRefundVouchersAsync,
            // 作废二次确认用同一个全局确认弹窗服务。
            _confirmationDialogService);
        viewModel.PrintInstallmentReceiptAsync = _printInstallmentReceiptAsync;
        return viewModel;
    }

    public InstallmentCreateViewModel CreateInstallmentCreateViewModel()
    {
        return _factory.CreateInstallmentCreateViewModel(
            Session,
            _onInstallmentOrderCreatedAsync,
            () =>
            {
                InstallmentCenter ??= CreateInstallmentCenterViewModel();
                InstallmentCenter.Prepare(Session, CreateCurrentCartSnapshot());
                SetCurrentScreen(InstallmentCenter);
            });
    }

    public void ApplySessionToScreens()
    {
        if (PosTerminal is not null)
        {
            PosTerminal.Session = Session;
        }

        if (CashPayment is not null)
        {
            CashPayment.Session = Session;
        }

        if (SpecialProducts is not null)
        {
            SpecialProducts.Session = Session;
        }

        if (ReceiptReturns is not null)
        {
            ReceiptReturns.Session = Session;
        }

        if (TransactionHistory is not null)
        {
            TransactionHistory.Session = Session;
        }

        if (DailyClose is not null)
        {
            DailyClose.Session = Session;
        }

        if (Settings is not null)
        {
            Settings.Session = Session;
        }

        InstallmentCenter?.Prepare(Session, CreateCurrentCartSnapshot());
        if (InstallmentCreate is not null)
        {
            InstallmentCreate.Session = Session;
        }

        // 换收银员（登录/登出）时购物车可能没变，客显徽标要单独跟着会话刷新；客显尚未创建时不强行创建。
        _customerDisplay?.ApplyCashier(Session);
    }

    private static async Task EnsureSpecialProductsLoadedAsync(SpecialProductsViewModel specialProducts)
    {
        try
        {
            await specialProducts.EnsureLoadedAsync(CancellationToken.None);
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("SpecialProducts", $"background load failed error={ex.Message}");
        }
    }
}
