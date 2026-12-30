using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Globalization;
using BlazorApp.Shared.Constants;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

public sealed partial class DailyCloseViewModel : ObservableObject, IDisposable
{
    private const int MaxCashCountDigits = 9;
    private const int HistoryTabIndex = 0;
    private const int LinklySettlementTabIndex = 1;

    private readonly IDailyCloseService _dailyCloseService;
    private readonly IDailyClosePrintService _dailyClosePrintService;
    private readonly ILinklySettlementService? _linklySettlementService;
    private readonly ILocalizationService? _localization;
    private readonly ICashierSessionContext _cashierSessionContext;
    private readonly bool _enforcePermissions;
    private readonly Action? _returnToPos;
    private readonly IOperationAuditLogger? _operationAuditLogger;
    private readonly IOperationAuthorizationService? _operationAuthorizationService;
    private readonly Func<DateTime, Task<bool>>? _confirmLinklySettlementAsync;
    private readonly Func<IPostDailyCloseRestartCoordinator?>? _restartCoordinatorProvider;
    private readonly Func<DateTimeOffset?, TimeSpan?>? _requestAutoLogout;
    // 保存前的日期 / 重复保存确认框（参数为已拼好的提示文案）；为空时不弹确认，直接保存。
    private readonly Func<string, Task<bool>>? _confirmDailyCloseSaveAsync;
    // 「今天」的来源：默认取本机日期，测试可注入固定日期来模拟客户端跨天不重启。
    private readonly Func<DateTime> _todayProvider;
    private DailyCloseReport? _currentReport;
    private DailyCloseDraftScope? _dailyCloseDraftScope;
    private int _archivePreviewVersion;
    private bool _replaceKeypadOnNextInput;

    [ObservableProperty]
    private PosSessionState _session;

    [ObservableProperty]
    private DateTime? _selectedDate = DateTime.Today;

    [ObservableProperty]
    private string _keypadBuffer = string.Empty;

    [ObservableProperty]
    private CashDenominationEntryViewModel? _selectedCashDenomination;

    [ObservableProperty]
    private bool _isBusy;

    [ObservableProperty]
    private string _statusMessage = string.Empty;

    [ObservableProperty]
    private int _selectedTabIndex;

    [ObservableProperty]
    private bool _hasDailyCloseDraft;

    [ObservableProperty]
    private bool _isCashCountWorkspaceOpen;

    [ObservableProperty]
    private bool _isDiscardDailyCloseDraftConfirmationOpen;

    // 保存日结后会自动发送 Linkly 结算时，在保存按钮上提示收银员。
    [ObservableProperty]
    private bool _willAutoSendLinklySettlement;

    [ObservableProperty]
    private decimal _expectedCashAmount;

    // 现金进位合计（5 分进位）；应有现金已包含它，单独展示是为了让收银员看懂为什么应有现金不等于现金销售额。
    [ObservableProperty]
    private decimal _cashRoundingAmount;

    // 今天本机的收银端现金存入 / 取出（冲正已抵消）；应有现金已包含它们，单列出来让收银员看懂应有现金的来历。
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasCashMovements))]
    private decimal _cashInAmount;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasCashMovements))]
    private decimal _cashOutAmount;

    public bool HasCashMovements => CashInAmount != 0m || CashOutAmount != 0m;

    [ObservableProperty]
    private decimal _grossAmount;

    [ObservableProperty]
    private decimal _netAmount;

    [ObservableProperty]
    private decimal _refundAmount;

    [ObservableProperty]
    private decimal _returnQuantity;

    [ObservableProperty]
    private int _transactionCount;

    private DailyCloseArchiveListItemViewModel? _selectedArchive;
    private LocalLinklySettlementRecord? _selectedSettlement;
    private LocalLinklySettlementManualResolution? _pendingSettlementManualResolution;

    public DailyCloseViewModel(
        IDailyCloseService dailyCloseService,
        IDailyClosePrintService dailyClosePrintService,
        PosSessionState session,
        ILocalizationService? localization = null,
        Action? returnToPos = null,
        ICashierSessionContext? cashierSessionContext = null,
        bool enforcePermissionsWhenNoCashier = false,
        IOperationAuditLogger? operationAuditLogger = null,
        IOperationAuthorizationService? operationAuthorizationService = null,
        ILinklySettlementService? linklySettlementService = null,
        Func<DateTime, Task<bool>>? confirmLinklySettlementAsync = null,
        Func<IPostDailyCloseRestartCoordinator?>? restartCoordinatorProvider = null,
        Func<DateTimeOffset?, TimeSpan?>? requestAutoLogout = null,
        Func<string, Task<bool>>? confirmDailyCloseSaveAsync = null,
        Func<DateTime>? todayProvider = null)
    {
        _todayProvider = todayProvider ?? (() => DateTime.Today);
        // 字段初始值只能用 DateTime.Today，这里按注入的「今天」重新赋值（直接写字段，不触发日期变更逻辑）。
        _selectedDate = Today;
        _confirmDailyCloseSaveAsync = confirmDailyCloseSaveAsync;
        _dailyCloseService = dailyCloseService;
        _dailyClosePrintService = dailyClosePrintService;
        _session = session;
        _localization = localization;
        _cashierSessionContext = cashierSessionContext ?? new CashierSessionContext();
        _enforcePermissions = enforcePermissionsWhenNoCashier;
        _operationAuditLogger = operationAuditLogger;
        _operationAuthorizationService = operationAuthorizationService;
        _linklySettlementService = linklySettlementService;
        _confirmLinklySettlementAsync = confirmLinklySettlementAsync;
        _restartCoordinatorProvider = restartCoordinatorProvider;
        _requestAutoLogout = requestAutoLogout;
        if (session.CashierSession is not null)
        {
            _cashierSessionContext.SetCurrent(session.CashierSession);
        }

        _returnToPos = returnToPos;

        foreach (var denomination in _dailyCloseService.Denominations)
        {
            var entry = new CashDenominationEntryViewModel(denomination.Value, denomination.Label, denomination.Kind);
            entry.PropertyChanged += OnDenominationChanged;
            Denominations.Add(entry);
        }

        RefreshSummaryCommand = new AsyncRelayCommand(RefreshSummaryAsync, () => !IsBusy);
        SaveAndPrintCommand = new AsyncRelayCommand(SaveAndPrintAsync, CanSaveAndPrint);
        LoadHistoryCommand = new AsyncRelayCommand(LoadHistoryAsync, () => !IsBusy);
        CreateOrResumeDailyCloseCommand = new AsyncRelayCommand(CreateOrResumeDailyCloseAsync, () => !IsBusy);
        CloseCashCountWorkspaceCommand = new RelayCommand(
            CloseCashCountWorkspace,
            () => !IsBusy && IsCashCountWorkspaceOpen);
        RequestDiscardDailyCloseDraftCommand = new RelayCommand(
            RequestDiscardDailyCloseDraft,
            () => !IsBusy && HasDailyCloseDraft && IsCashCountWorkspaceOpen && !IsDiscardDailyCloseDraftConfirmationOpen);
        ConfirmDiscardDailyCloseDraftCommand = new RelayCommand(
            ConfirmDiscardDailyCloseDraft,
            () => !IsBusy && HasDailyCloseDraft && IsDiscardDailyCloseDraftConfirmationOpen);
        CancelDiscardDailyCloseDraftCommand = new RelayCommand(
            CancelDiscardDailyCloseDraft,
            () => !IsBusy && IsDiscardDailyCloseDraftConfirmationOpen);
        ReprintSelectedArchiveCommand = new AsyncRelayCommand(ReprintSelectedArchiveAsync, CanReprintSelectedArchive);
        SettleAndPrintCommand = new AsyncRelayCommand(SettleAndPrintAsync, CanSettleAndPrint);
        LoadSettlementHistoryCommand = new AsyncRelayCommand(LoadSettlementHistoryAsync, () => !IsBusy && _linklySettlementService is not null);
        ReprintSelectedSettlementCommand = new AsyncRelayCommand(ReprintSelectedSettlementAsync, CanReprintSelectedSettlement);
        PrepareSettlementManualResolutionCommand = new RelayCommand<LocalLinklySettlementManualResolution>(
            PrepareSettlementManualResolution,
            CanPrepareSettlementManualResolution);
        ConfirmSettlementManualResolutionCommand = new AsyncRelayCommand(
            ConfirmSettlementManualResolutionAsync,
            CanConfirmSettlementManualResolution);
        CancelSettlementManualResolutionCommand = new RelayCommand(
            CancelSettlementManualResolution,
            CanCancelSettlementManualResolution);
        QuerySettlementResultCommand = new AsyncRelayCommand(
            QuerySettlementResultAsync,
            CanQuerySettlementResult);
        OpenCashCountDialogCommand = new RelayCommand<CashDenominationEntryViewModel>(
            OpenCashCountDialog,
            CanOpenCashCountDialog);
        CancelCashCountDialogCommand = new RelayCommand(
            CancelCashCountDialog,
            () => !IsBusy && IsCashCountDialogOpen);
        KeypadInputCommand = new RelayCommand<string>(AppendKeypadInput, _ => !IsBusy && IsCashCountDialogOpen);
        KeypadBackspaceCommand = new RelayCommand(BackspaceKeypad, () => !IsBusy && IsCashCountDialogOpen && KeypadBuffer.Length > 0);
        KeypadClearCommand = new RelayCommand(ClearKeypad, () => !IsBusy && IsCashCountDialogOpen && KeypadBuffer.Length > 0);
        ApplyDenominationCommand = new RelayCommand<CashDenominationEntryViewModel>(ApplyDenominationCount, CanApplyDenominationCount);
        ReturnToPosCommand = new RelayCommand(() => _returnToPos?.Invoke(), () => _returnToPos is not null);
        StatusMessage = T("dailyClose.status.ready", "Review daily close history or create a new daily close.");
    }

    public ObservableCollection<CashDenominationEntryViewModel> Denominations { get; } = [];

    public ObservableCollection<DailyClosePaymentSummaryItemViewModel> PaymentSummaries { get; } = [];

    public ObservableCollection<DailyCloseArchiveListItemViewModel> Archives { get; } = [];

    public ObservableCollection<ReceiptPreviewRow> ArchivePreviewRows { get; } = [];

    public ObservableCollection<LocalLinklySettlementRecord> Settlements { get; } = [];

    public ObservableCollection<string> SettlementReceiptPreviewLines { get; } = [];

    public ObservableCollection<CashDenominationCount> SelectedArchiveNoteCounts { get; } = [];

    public ObservableCollection<CashDenominationCount> SelectedArchiveCoinCounts { get; } = [];

    public IAsyncRelayCommand RefreshSummaryCommand { get; }

    public IAsyncRelayCommand SaveAndPrintCommand { get; }

    public IAsyncRelayCommand LoadHistoryCommand { get; }

    public IAsyncRelayCommand CreateOrResumeDailyCloseCommand { get; }

    public IRelayCommand CloseCashCountWorkspaceCommand { get; }

    public IRelayCommand RequestDiscardDailyCloseDraftCommand { get; }

    public IRelayCommand ConfirmDiscardDailyCloseDraftCommand { get; }

    public IRelayCommand CancelDiscardDailyCloseDraftCommand { get; }

    public IAsyncRelayCommand ReprintSelectedArchiveCommand { get; }

    public IAsyncRelayCommand SettleAndPrintCommand { get; }

    public IAsyncRelayCommand LoadSettlementHistoryCommand { get; }

    public IAsyncRelayCommand ReprintSelectedSettlementCommand { get; }

    public IRelayCommand<LocalLinklySettlementManualResolution> PrepareSettlementManualResolutionCommand { get; }

    public IAsyncRelayCommand ConfirmSettlementManualResolutionCommand { get; }

    public IRelayCommand CancelSettlementManualResolutionCommand { get; }

    // 只向 Linkly 服务端查询选中结算的结果并补录，绝不发送新结算（CloudBackendAsync 的未决记录，含前一营业日的）。
    public IAsyncRelayCommand QuerySettlementResultCommand { get; }

    public IRelayCommand<CashDenominationEntryViewModel> OpenCashCountDialogCommand { get; }

    public IRelayCommand CancelCashCountDialogCommand { get; }

    public IRelayCommand<string> KeypadInputCommand { get; }

    public IRelayCommand KeypadBackspaceCommand { get; }

    public IRelayCommand KeypadClearCommand { get; }

    public IRelayCommand<CashDenominationEntryViewModel> ApplyDenominationCommand { get; }

    public IRelayCommand ReturnToPosCommand { get; }

    public IEnumerable<CashDenominationEntryViewModel> NoteDenominations => Denominations.Where(item => item.Kind == CashDenominationKind.Note);

    public IEnumerable<CashDenominationEntryViewModel> CoinDenominations => Denominations.Where(item => item.Kind == CashDenominationKind.Coin);

    public decimal NoteSubtotal => NoteDenominations.Sum(item => item.Subtotal);

    public decimal CoinSubtotal => CoinDenominations.Sum(item => item.Subtotal);

    public decimal CountedCashAmount => NoteSubtotal + CoinSubtotal;

    public bool IsCashCountDialogOpen => SelectedCashDenomination is not null;

    public bool CanChangeBusinessDate => !IsBusy && !HasDailyCloseDraft;

    public bool IsHistoryTabSelected => SelectedTabIndex == HistoryTabIndex;

    public bool IsLinklySettlementTabSelected => SelectedTabIndex == LinklySettlementTabIndex;

    public int CashCountDialogQuantity =>
        int.TryParse(KeypadBuffer, NumberStyles.None, CultureInfo.InvariantCulture, out var quantity)
            ? quantity
            : 0;

    public decimal CashCountDialogSubtotal => decimal.Round(
        (SelectedCashDenomination?.Value ?? 0m) * CashCountDialogQuantity,
        2,
        MidpointRounding.AwayFromZero);

    public decimal CashDifference => CountedCashAmount - ExpectedCashAmount;

    /// <summary>页面显示的差额文本，与小票同一格式（+$x / -$x），不再用 XAML 的 C2（负数写法随区域设置变化）。</summary>
    public string CashDifferenceText => DailyCloseMoneyFormat.SignedMoney(CashDifference);

    public CashDifferenceStatus CashDifferenceStatus => CashDifferenceStatusResolver.From(CashDifference);

    public bool IsBusinessDateToday => BusinessDate == Today;

    public bool HasSelectedArchive => SelectedArchive is not null;

    public int DenominationCount => Denominations.Count;

    public int SelectedCashDenominationPosition =>
        SelectedCashDenomination is null ? 0 : Denominations.IndexOf(SelectedCashDenomination) + 1;

    public string BusinessDateText => BusinessDate.ToString("ddd, dd MMM yyyy", CultureInfo.CurrentCulture);

    public DailyCloseArchiveListItemViewModel? SelectedArchive
    {
        get => _selectedArchive;
        set
        {
            if (SetProperty(ref _selectedArchive, value))
            {
                ReprintSelectedArchiveCommand.NotifyCanExecuteChanged();
                _ = ApplySelectedArchiveAsync(value, CancellationToken.None);
            }
        }
    }

    public LocalLinklySettlementRecord? SelectedSettlement
    {
        get => _selectedSettlement;
        set
        {
            if (SetProperty(ref _selectedSettlement, value))
            {
                SettlementReceiptPreviewLines.ReplaceWith(value?.ReceiptTexts ?? []);
                ClearPendingSettlementManualResolution();
                ReprintSelectedSettlementCommand.NotifyCanExecuteChanged();
                PrepareSettlementManualResolutionCommand.NotifyCanExecuteChanged();
                QuerySettlementResultCommand.NotifyCanExecuteChanged();
                OnPropertyChanged(nameof(IsSettlementManualResolutionVisible));
                OnPropertyChanged(nameof(IsSettlementQueryVisible));
            }
        }
    }

    public bool IsSettlementQueryVisible => IsSettlementQueryEligible(SelectedSettlement);

    public bool IsSettlementManualResolutionVisible =>
        CanPrepareSettlementManualResolution(LocalLinklySettlementManualResolution.ConfirmedSucceeded);

    public bool IsSettlementManualResolutionConfirmationVisible =>
        _pendingSettlementManualResolution is not null &&
        IsSettlementManualResolutionVisible;

    public string SettlementManualResolutionPrompt => _pendingSettlementManualResolution switch
    {
        LocalLinklySettlementManualResolution.ConfirmedSucceeded => T(
            "dailyClose.linklySettlement.manual.confirmSucceeded",
            "Confirm that the settlement succeeded at the terminal. This only updates the saved record; it will not send another settlement."),
        LocalLinklySettlementManualResolution.ConfirmedFailed => T(
            "dailyClose.linklySettlement.manual.confirmFailed",
            "Confirm that the settlement failed at the terminal. This only updates the saved record; it will not send another settlement."),
        LocalLinklySettlementManualResolution.ConfirmedNotSubmitted => T(
            "dailyClose.linklySettlement.manual.confirmNotSubmitted",
            "Confirm that the settlement was not submitted. This only updates the saved record; it will not send another settlement."),
        _ => string.Empty
    };

    private DateTime BusinessDate => (SelectedDate ?? Today).Date;

    partial void OnSessionChanged(PosSessionState? oldValue, PosSessionState newValue)
    {
        if (newValue.CashierSession is not null)
        {
            _cashierSessionContext.SetCurrent(newValue.CashierSession);
        }

        if (HasDailyCloseDraft && (oldValue is null || !HasSameDraftIdentity(oldValue, newValue)))
        {
            ClearDailyCloseDraft(clearReportSnapshot: true);
            SelectedTabIndex = HistoryTabIndex;
            StatusMessage = T(
                "dailyClose.status.draftIdentityChanged",
                "The daily close draft was discarded because the store, terminal, or cashier changed.");
        }
    }

    public async Task LoadAsync(CancellationToken cancellationToken = default)
    {
        SelectedTabIndex = HistoryTabIndex;
        CloseCashCountDialog();
        IsDiscardDailyCloseDraftConfirmationOpen = false;
        IsCashCountWorkspaceOpen = false;

        // 先作废前一天留下的草稿（例如昨晚日结后又点开了一张空白草稿），下面才会回到今天。
        var staleDraftMessage = DiscardDraftFromEarlierDay();

        if (HasDailyCloseDraft && !IsCurrentDraftScope())
        {
            ClearDailyCloseDraft(clearReportSnapshot: true);
        }

        // 日结页面实例会跨天复用，进入页面时没有未完成草稿就回到当天，
        // 避免客户端隔夜不重启时把今天的点钞存成首次打开那天的日结。
        if (!HasDailyCloseDraft && SelectedDate?.Date != Today)
        {
            SelectedDate = Today;
        }

        // 每次进入都默认选中最新存档，避免沿用上次选中的旧存档导致重打错单。
        await SelectArchiveAsync(null, cancellationToken);
        await LoadHistoryAsync(cancellationToken);
        if (staleDraftMessage is not null)
        {
            // 加载历史会改写状态栏，作废提示放在之后，确保收银员看得到。
            StatusMessage = staleDraftMessage;
        }

        try
        {
            await RefreshSettlementsAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            StatusMessage = ex.Message;
        }
    }

    public async Task CreateOrResumeDailyCloseAsync(CancellationToken cancellationToken = default)
    {
        if (IsBusy)
        {
            return;
        }

        // 页面隔夜一直开着时不会经过 LoadAsync：「继续日结」也要先作废前一天建的草稿，改为新建今天的日结。
        var staleDraftMessage = DiscardDraftFromEarlierDay();

        if (HasDailyCloseDraft && IsCurrentDraftScope())
        {
            await ResumeDailyCloseDraftAsync(cancellationToken);
            return;
        }

        if (HasDailyCloseDraft)
        {
            ClearDailyCloseDraft(clearReportSnapshot: true);
        }

        SelectedTabIndex = HistoryTabIndex;
        IsCashCountWorkspaceOpen = false;
        IsDiscardDailyCloseDraftConfirmationOpen = false;
        ClearCashCountWorkspaceSnapshot();
        IsBusy = true;
        StatusMessage = T("dailyClose.status.draftPreparing", "Preparing a new daily close...");
        var draftPrepared = false;

        try
        {
            var report = await _dailyCloseService.LoadReportAsync(Session, BusinessDate, cancellationToken);
            ApplyReport(report);
            await RefreshArchivesAsync(cancellationToken);

            _dailyCloseDraftScope = CreateDraftScope(Session, BusinessDate);
            HasDailyCloseDraft = true;
            draftPrepared = true;
            await RefreshAutoSettlementHintAsync(cancellationToken);
            var draftReadyMessage = T("dailyClose.status.draftReady", "New daily close ready for cash counting.");
            StatusMessage = staleDraftMessage is null ? draftReadyMessage : $"{staleDraftMessage} {draftReadyMessage}";
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ClearDailyCloseDraft(clearReportSnapshot: true);
            SelectedTabIndex = HistoryTabIndex;
            StatusMessage = ex.Message;
        }
        catch (OperationCanceledException)
        {
            ClearDailyCloseDraft(clearReportSnapshot: true);
            SelectedTabIndex = HistoryTabIndex;
            throw;
        }
        finally
        {
            IsBusy = false;
            if (draftPrepared)
            {
                IsCashCountWorkspaceOpen = true;
            }
        }
    }

    /// <summary>
    /// 继续未保存的日结草稿：草稿保留期间（例如先回收银台继续结账）可能又有新销售，
    /// 所以每次继续都重新统计并刷新汇总；已录入的点钞数量保持不变，只有应有现金等数字更新。
    /// 重新统计失败时留在历史页并提示原因，不打开用旧数字对账的点钞页。
    /// </summary>
    private async Task ResumeDailyCloseDraftAsync(CancellationToken cancellationToken)
    {
        IsDiscardDailyCloseDraftConfirmationOpen = false;
        IsBusy = true;
        var resumed = false;

        try
        {
            var previousReport = _currentReport;
            var latestReport = await _dailyCloseService.LoadReportAsync(Session, BusinessDate, cancellationToken);
            ApplyReport(latestReport);
            StatusMessage = previousReport is not null && !previousReport.HasSameFiguresAs(latestReport)
                ? T(
                    "dailyClose.status.draftResumedRefreshed",
                    "Daily close draft resumed. Sales changed since it was opened - figures were refreshed, please check them.")
                : T("dailyClose.status.draftResumed", "Daily close draft resumed.");
            resumed = true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
            if (resumed)
            {
                IsCashCountWorkspaceOpen = true;
            }
        }

        if (resumed)
        {
            await RefreshAutoSettlementHintAsync(cancellationToken);
        }
    }

    private void CloseCashCountWorkspace()
    {
        if (IsBusy || !IsCashCountWorkspaceOpen)
        {
            return;
        }

        CloseCashCountDialog();
        IsDiscardDailyCloseDraftConfirmationOpen = false;
        IsCashCountWorkspaceOpen = false;
        SelectedTabIndex = HistoryTabIndex;
        StatusMessage = T(
            "dailyClose.status.draftPreserved",
            "Daily close draft preserved. Select Continue Daily Close when you are ready.");
    }

    private void RequestDiscardDailyCloseDraft()
    {
        if (IsBusy || !HasDailyCloseDraft || !IsCashCountWorkspaceOpen)
        {
            return;
        }

        CloseCashCountDialog();
        IsDiscardDailyCloseDraftConfirmationOpen = true;
    }

    private void ConfirmDiscardDailyCloseDraft()
    {
        if (IsBusy || !HasDailyCloseDraft || !IsDiscardDailyCloseDraftConfirmationOpen)
        {
            return;
        }

        ClearDailyCloseDraft(clearReportSnapshot: true);
        SelectedTabIndex = HistoryTabIndex;
        StatusMessage = T("dailyClose.status.draftDiscarded", "Daily close draft discarded.");
    }

    private void CancelDiscardDailyCloseDraft()
    {
        if (IsBusy || !IsDiscardDailyCloseDraftConfirmationOpen)
        {
            return;
        }

        IsDiscardDailyCloseDraftConfirmationOpen = false;
    }

    private bool IsCurrentDraftScope()
    {
        return _dailyCloseDraftScope is not null &&
               HasSameDraftIdentity(_dailyCloseDraftScope, Session) &&
               _dailyCloseDraftScope.BusinessDate == BusinessDate;
    }

    private static bool HasSameDraftIdentity(PosSessionState oldValue, PosSessionState newValue)
    {
        return string.Equals(oldValue.StoreCode, newValue.StoreCode, StringComparison.OrdinalIgnoreCase) &&
               string.Equals(oldValue.DeviceCode, newValue.DeviceCode, StringComparison.OrdinalIgnoreCase) &&
               string.Equals(oldValue.CashierId, newValue.CashierId, StringComparison.OrdinalIgnoreCase);
    }

    private static bool HasSameDraftIdentity(DailyCloseDraftScope scope, PosSessionState session)
    {
        return string.Equals(scope.StoreCode, session.StoreCode, StringComparison.OrdinalIgnoreCase) &&
               string.Equals(scope.DeviceCode, session.DeviceCode, StringComparison.OrdinalIgnoreCase) &&
               string.Equals(scope.CashierId, session.CashierId, StringComparison.OrdinalIgnoreCase);
    }

    private DailyCloseDraftScope CreateDraftScope(PosSessionState session, DateTime businessDate)
    {
        return new DailyCloseDraftScope(
            session.StoreCode,
            session.DeviceCode,
            session.CashierId,
            businessDate.Date,
            Today);
    }

    private DateTime Today => _todayProvider().Date;

    /// <summary>
    /// 作废「建于今天之前」的日结草稿，并把营业日期切回今天；返回给收银员看的提示，没有作废时返回 null。
    /// 门店电脑常跨天不重启，昨天日结后又点开、没保存的空白草稿会一直留在内存里；
    /// 若第二天继续使用，今天点的钱会按昨天的销售对账并存成昨天的「第 2 次」日结（11-29 POS_1013_0222）。
    /// 今天特意选昨天补做的草稿 CreatedOn 是今天，不受影响；点钞页隔夜开着直接保存的情况由保存前的日期确认兜底。
    /// </summary>
    private string? DiscardDraftFromEarlierDay()
    {
        if (!HasDailyCloseDraft || _dailyCloseDraftScope is not { } scope || scope.CreatedOn >= Today)
        {
            return null;
        }

        ClearDailyCloseDraft(clearReportSnapshot: true);
        SelectedTabIndex = HistoryTabIndex;
        if (SelectedDate?.Date != Today)
        {
            SelectedDate = Today;
        }

        ConsoleLog.Write(
            "DailyCloseAudit",
            $"stale daily close draft discarded businessDate={scope.BusinessDate:yyyy-MM-dd} createdOn={scope.CreatedOn:yyyy-MM-dd}");
        var message = Format(
            "dailyClose.status.staleDraftDiscarded",
            "An unsaved daily close draft for {0:d}, opened on an earlier day, was discarded. The business date is back to today.",
            scope.BusinessDate);
        StatusMessage = message;
        return message;
    }

    /// <summary>
    /// 保存前确认：营业日期不是今天，或本机这个营业日已经保存过日结时，弹窗让收银员明确确认；其他情况直接保存。
    /// 已保存列表用打开草稿时加载的 Archives（同一营业日、本机），草稿期间日期不能改、本机也不会另有保存。
    /// </summary>
    private async Task<bool> ConfirmSaveBusinessDateAsync()
    {
        if (_confirmDailyCloseSaveAsync is null)
        {
            return true;
        }

        var businessDate = BusinessDate;
        var today = Today;
        var lines = new List<string>();
        if (businessDate != today)
        {
            lines.Add(Format(
                "dailyClose.saveConfirm.notToday",
                "You are saving the daily close for {0:d}, but today is {1:d}.",
                businessDate,
                today));
        }

        var latestArchive = Archives.MaxBy(item => item.SavedAt);
        if (latestArchive is not null)
        {
            lines.Add(Format(
                "dailyClose.saveConfirm.alreadySaved",
                "The daily close for {0:d} was already saved {1} time(s) on this terminal (latest {2}). Saving again adds another record.",
                businessDate,
                Archives.Count,
                latestArchive.ClosedAtDisplay));
        }

        if (lines.Count == 0)
        {
            return true;
        }

        lines.Add(T("dailyClose.saveConfirm.question", "Check the business date before saving. Save anyway?"));
        return await _confirmDailyCloseSaveAsync(string.Join(Environment.NewLine + Environment.NewLine, lines));
    }

    private void ClearDailyCloseDraft(bool clearReportSnapshot)
    {
        _dailyCloseDraftScope = null;
        IsDiscardDailyCloseDraftConfirmationOpen = false;
        IsCashCountWorkspaceOpen = false;
        HasDailyCloseDraft = false;
        WillAutoSendLinklySettlement = false;
        ClearCashCounts();

        if (clearReportSnapshot)
        {
            ClearReportSnapshot();
        }
    }

    private void ClearCashCountWorkspaceSnapshot()
    {
        ClearCashCounts();
        ClearReportSnapshot();
    }

    private void ClearReportSnapshot()
    {
        _currentReport = null;
        PaymentSummaries.Clear();
        ExpectedCashAmount = 0m;
        CashRoundingAmount = 0m;
        CashInAmount = 0m;
        CashOutAmount = 0m;
        GrossAmount = 0m;
        NetAmount = 0m;
        RefundAmount = 0m;
        ReturnQuantity = 0m;
        TransactionCount = 0;
        SaveAndPrintCommand.NotifyCanExecuteChanged();
    }

    public async Task RefreshSummaryAsync(CancellationToken cancellationToken = default)
    {
        if (IsBusy)
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.status.refreshing", "Refreshing daily close summary...");

        try
        {
            var report = await _dailyCloseService.LoadReportAsync(Session, BusinessDate, cancellationToken);
            ApplyReport(report);
            await RefreshArchivesAsync(cancellationToken);
            StatusMessage = T("dailyClose.status.refreshed", "Daily close summary refreshed.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    public async Task SaveAndPrintAsync(CancellationToken cancellationToken = default)
    {
        // 先确认营业日期 / 重复保存，再走权限授权，收银员取消时不用惊动店长授权。
        // 不能保存（无草稿等）时维持原流程，交给下面的授权与 CanSaveAndPrint 处理。
        if (CanSaveAndPrint() && !await ConfirmSaveBusinessDateAsync())
        {
            StatusMessage = T("dailyClose.status.saveCancelled", "Daily close not saved. Check the business date.");
            return;
        }

        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Save,
            "daily-close",
            "save-and-print",
            Session,
            cancellationToken);
        if (authorization is null)
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        if (!CanSaveAndPrint())
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.status.saving", "Saving and printing daily close...");

        var auditRecorded = false;
        var correlation = OperationAuditEvents.CreateCorrelation();

        // 日结保存成功后才排凌晨重启（开机超过阈值天数）并安排自动登出；都放在 finally 里 IsBusy 复位之后，
        // 这样自动结算等后续步骤都已结束，状态文案也不会被覆盖。
        DateTime? savedBusinessDate = null;
        var returnToPosDeferred = false;
        try
        {
            // 带上点钞时界面显示的汇总快照：保存时若发现销售已变化，服务层会拒绝保存，
            // 由下面的 DailyCloseReportChangedException 分支刷新界面让收银员重新核对。
            var archive = await _dailyCloseService.SaveAsync(Session, BusinessDate, BuildCashCounts(), _currentReport, cancellationToken);
            // 以存档金额为准记录应有、实点与差异，避免界面草稿值与实际保存值不一致。
            OperationAuditEvents.RecordDailyCloseSave(
                _operationAuditLogger,
                Session,
                archive.DailyCloseGuid,
                archive.Report.ExpectedCashAmount,
                archive.CountedCashAmount,
                archive.CashDifference,
                correlation.CorrelationId,
                correlation.TraceId);
            auditRecorded = true;
            savedBusinessDate = archive.Report.BusinessDate;
            ClearDailyCloseDraft(clearReportSnapshot: true);
            SelectedTabIndex = HistoryTabIndex;

            ReceiptPrintResult printResult;
            try
            {
                printResult = await _dailyClosePrintService.PrintAsync(archive, ReceiptPrintReason.Manual, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                ConsoleLog.WriteError(
                    "DailyCloseAudit",
                    $"daily close printing failed error={ex.GetType().Name}",
                    new ApplicationLogContext(TraceId: correlation.TraceId),
                    ex);
                printResult = new ReceiptPrintResult(false, ex.Message);
            }

            var dailyCloseStatus = printResult.Succeeded
                ? T("dailyClose.status.savedPrinted", "Daily close saved and sent to printer.")
                : Format(
                    "dailyClose.status.savedPrintFailed",
                    "Daily close saved, but printing failed: {0}",
                    printResult.Message);
            if (await ShouldAutoSettleAfterDailyCloseAsync(correlation.TraceId, cancellationToken))
            {
                // 集成 Linkly 刷卡（未开手动刷卡）时，保存日结即视为收银员确认结算，不再二次弹窗；
                // 发送前先查刷卡机，离线就只给说明、不发送（也就不会留下失败的结算记录）。
                // 结算较慢且结果（含刷卡机离线的说明）须让收银员看到，所以留在结算页签而不是回收银台。
                await RefreshArchivesAsync(cancellationToken, archive.DailyCloseGuid);
                SelectedTabIndex = LinklySettlementTabIndex;
                StatusMessage = $"{dailyCloseStatus} {T("dailyClose.linklySettlement.checkingTerminal", "Checking the card terminal...")}";
                var settlementStatus = await CheckAndRunAutoLinklySettlementAsync(dailyCloseStatus, cancellationToken);
                StatusMessage = $"{dailyCloseStatus} {settlementStatus}";
                return;
            }

            if (printResult.Succeeded)
            {
                StatusMessage = dailyCloseStatus;
                if (_returnToPos is null)
                {
                    await RefreshArchivesAsync(cancellationToken, archive.DailyCloseGuid);
                }
                else
                {
                    // 先不立刻回收银台：排定凌晨重启、安排自动登出之后再回去。
                    returnToPosDeferred = true;
                }

                return;
            }

            SelectedTabIndex = HistoryTabIndex;
            await RefreshArchivesAsync(cancellationToken, archive.DailyCloseGuid);
            StatusMessage = dailyCloseStatus;
        }
        catch (DailyCloseReportChangedException changed)
        {
            // 点钞期间有新订单/退款入账：没有保存也没有打印。草稿和已录入的点钞数量原样保留，
            // 只把应有现金等汇总刷新成最新值，收银员核对（必要时重点）后再次保存即可。
            ApplyReport(changed.LatestReport);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.DailyCloseSave,
                "Failed",
                Session,
                reasonCode: "REPORT_CHANGED",
                safeMessage: nameof(DailyCloseReportChangedException),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            StatusMessage = T(
                "dailyClose.status.reportChanged",
                "Sales changed while counting. Figures were refreshed and nothing was saved - check Expected Cash and the difference, then save again.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (!auditRecorded)
            {
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.DailyCloseSave,
                    "Failed",
                    Session,
                    reasonCode: "SAVE_FAILED",
                    safeMessage: ex.GetType().Name,
                    correlationId: correlation.CorrelationId,
                    traceId: correlation.TraceId);
            }

            ConsoleLog.WriteError(
                "DailyCloseAudit",
                $"daily close save/print failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: correlation.TraceId),
                ex);
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
            if (savedBusinessDate is { } businessDate)
            {
                var restartAt = await ScheduleOvernightRestartAsync(businessDate, cancellationToken);
                if (restartAt is { } scheduled)
                {
                    StatusMessage = $"{StatusMessage} {Format(
                        "dailyClose.status.restartScheduled",
                        "This computer has been running for a long time and will restart automatically at {0}.",
                        scheduled.ToLocalTime().ToString("HH:mm", CultureInfo.InvariantCulture))}";
                }

                if (RequestAutoLogout(restartAt) is { } logoutDelay)
                {
                    StatusMessage = $"{StatusMessage} {Format(
                        "dailyClose.status.autoLogout",
                        "The cashier will be signed out automatically in {0} seconds.",
                        (int)logoutDelay.TotalSeconds)}";
                }
            }

            if (returnToPosDeferred)
            {
                _returnToPos?.Invoke();
            }
        }
    }

    /// <summary>
    /// 日结保存之后排凌晨重启（是否需要、排到几点都在协调器里），返回排定的时间。
    /// 任何异常都在这里吞掉：重启是附加功能，不能影响日结本身。
    /// </summary>
    private async Task<DateTimeOffset?> ScheduleOvernightRestartAsync(DateTime businessDate, CancellationToken cancellationToken)
    {
        try
        {
            var coordinator = _restartCoordinatorProvider?.Invoke();
            return coordinator is null
                ? null
                : await coordinator.ScheduleAfterDailyCloseAsync(Session, businessDate, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.WriteError(
                "RestartAfterClose",
                $"schedule restart after daily close failed error={ex.GetType().Name}",
                exception: ex);
            return null;
        }
        catch (OperationCanceledException)
        {
            return null;
        }
    }

    /// <summary>请主界面在日结后自动登出当前收银员；返回登出前的等待时间，未安排时返回 null。</summary>
    private TimeSpan? RequestAutoLogout(DateTimeOffset? restartAt)
    {
        try
        {
            return _requestAutoLogout?.Invoke(restartAt);
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(
                "DailyCloseAutoLogout",
                $"request auto logout after daily close failed error={ex.GetType().Name}",
                exception: ex);
            return null;
        }
    }

    public async Task LoadHistoryAsync(CancellationToken cancellationToken = default)
    {
        if (IsBusy)
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.status.historyLoading", "Loading daily close history...");

        try
        {
            await RefreshArchivesAsync(cancellationToken);
            StatusMessage = Archives.Count == 0
                ? T("dailyClose.status.historyEmpty", "No daily close archives found for this business date.")
                : Format(
                    "dailyClose.status.historyLoaded",
                    "Loaded {0} daily close archive(s).",
                    Archives.Count);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    public async Task SelectArchiveAsync(
        DailyCloseArchiveListItemViewModel? archive,
        CancellationToken cancellationToken = default)
    {
        if (SetProperty(ref _selectedArchive, archive, nameof(SelectedArchive)))
        {
            ReprintSelectedArchiveCommand.NotifyCanExecuteChanged();
        }

        await ApplySelectedArchiveAsync(archive, cancellationToken);
    }

    private async Task ReprintSelectedArchiveAsync(CancellationToken cancellationToken = default)
    {
        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Reprint,
            "daily-close",
            "reprint-archive",
            Session,
            cancellationToken);
        if (authorization is null)
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        if (!CanReprintSelectedArchive())
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.status.reprinting", "Reprinting daily close archive...");

        var correlation = OperationAuditEvents.CreateCorrelation();
        try
        {
            var result = await _dailyClosePrintService.PrintAsync(SelectedArchive!.Archive, ReceiptPrintReason.Reprint, cancellationToken);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.DailyCloseReprint,
                result.Succeeded ? "Succeeded" : "Failed",
                Session,
                reasonCode: "REPRINT",
                safeMessage: result.Succeeded ? null : result.Message,
                orderGuid: SelectedArchive.Archive.DailyCloseGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            StatusMessage = result.Succeeded
                ? T("dailyClose.status.reprintPrinted", "Daily close archive sent to printer.")
                : Format(
                    "dailyClose.status.reprintFailed",
                    "Daily close reprint failed: {0}",
                    result.Message);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.DailyCloseReprint,
                "Failed",
                Session,
                reasonCode: "REPRINT_EXCEPTION",
                safeMessage: ex.GetType().Name,
                orderGuid: SelectedArchive?.Archive.DailyCloseGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            ConsoleLog.WriteError(
                "DailyCloseAudit",
                $"daily close reprint failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: correlation.TraceId),
                ex);
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    private async Task SettleAndPrintAsync(CancellationToken cancellationToken = default)
    {
        if (!IsBusy && _linklySettlementService is not null && BusinessDate != Today)
        {
            // 页面跨过零点后按钮状态可能过时：明确提示只能结算今天，而不是静默不响应；也不先弹授权。
            StatusMessage = Format(
                "dailyClose.linklySettlement.notToday",
                "Linkly settlement is only available when the business date is today. Change the business date to {0:yyyy-MM-dd} and try again.",
                Today);
            SettleAndPrintCommand.NotifyCanExecuteChanged();
            return;
        }

        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Save,
            "daily-close",
            "linkly-settlement",
            Session,
            cancellationToken);
        if (authorization is null || !CanSettleAndPrint())
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        if (_confirmLinklySettlementAsync is null)
        {
            return;
        }

        // 先看刷卡机：离线就直接说明原因和下一步，不再让收银员确认一个发不出去的结算。
        var statusBeforeCheck = StatusMessage;
        IsBusy = true;
        StatusMessage = T("dailyClose.linklySettlement.checkingTerminal", "Checking the card terminal...");
        string? terminalNotReadyMessage;
        try
        {
            terminalNotReadyMessage = await CheckLinklyTerminalBeforeSettlementAsync(cancellationToken);
        }
        finally
        {
            IsBusy = false;
        }

        if (terminalNotReadyMessage is not null)
        {
            StatusMessage = terminalNotReadyMessage;
            return;
        }

        // 刷卡机日结会向支付终端提交当日结算，必须由收银员再次明确确认。
        StatusMessage = statusBeforeCheck;
        if (!await _confirmLinklySettlementAsync(BusinessDate))
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.linklySettlement.sending", "Sending Linkly settlement...");
        try
        {
            StatusMessage = await RunLinklySettlementAsync(cancellationToken);
        }
        finally
        {
            IsBusy = false;
        }
    }

    // 结算前先问刷卡机：不在线就返回给收银员看的说明（此时结算不会发送，也不会留下任何记录），在线返回 null。
    // 预检本身出错不拦流程：服务层发送前还会再检一次，真有问题会在那里拦下。不负责 IsBusy，由调用方处理。
    private async Task<string?> CheckLinklyTerminalBeforeSettlementAsync(CancellationToken cancellationToken)
    {
        var correlation = OperationAuditEvents.CreateCorrelation();
        try
        {
            var check = await _linklySettlementService!.CheckTerminalReadyAsync(Session, BusinessDate, cancellationToken);
            if (check.Ready)
            {
                return null;
            }

            RecordLinklyTerminalNotReadyAudit(check, correlation.CorrelationId, correlation.TraceId);
            return DescribeLinklyTerminalNotReady(check);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.WriteError(
                "LinklySettlement",
                $"terminal pre-check failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: correlation.TraceId),
                ex);
            return null;
        }
    }

    // 日结保存后的 Linkly 结算：先查刷卡机，离线直接说明、不发送；在线则按 #602 的约定直接发送，不再二次弹窗。
    // 日结已经保存，没发出的结算收银员随时可在「Linkly 结算」页签手动发送。
    private async Task<string> CheckAndRunAutoLinklySettlementAsync(
        string dailyCloseStatus,
        CancellationToken cancellationToken)
    {
        var terminalNotReadyMessage = await CheckLinklyTerminalBeforeSettlementAsync(cancellationToken);
        if (terminalNotReadyMessage is not null)
        {
            return terminalNotReadyMessage;
        }

        StatusMessage = $"{dailyCloseStatus} {T("dailyClose.linklySettlement.sending", "Sending Linkly settlement...")}";
        return await RunLinklySettlementAsync(cancellationToken);
    }

    private string DescribeLinklyTerminalNotReady(LinklySettlementTerminalCheck check)
    {
        // 明确离线（PF）与「连不上 EFT-Client / 状态查询超时」分开说明，后者带上具体原因。
        return check.Offline
            ? PinpadOfflineSettlementMessage()
            : Format(
                "dailyClose.linklySettlement.terminalNotReady",
                "The card terminal is not ready, so the Linkly settlement was not sent ({0}). Make sure the Linkly program is open and the terminal is connected, then press Settle & Print on the Linkly Settlement tab to retry.",
                check.Message ?? "--");
    }

    private string PinpadOfflineSettlementMessage()
    {
        return T(
            "dailyClose.linklySettlement.pinpadOffline",
            "The card terminal (PINpad) is offline, so the Linkly settlement was not sent. Check the terminal connection, then press Settle & Print on the Linkly Settlement tab to retry.");
    }

    // 结算被拦在发送之前（刷卡机离线/未就绪）：审计里留一条，方便按设备回溯“为什么这天没有结算”。
    private void RecordLinklyTerminalNotReadyAudit(
        LinklySettlementTerminalCheck check,
        string correlationId,
        string traceId)
    {
        OperationAuditEvents.RecordAction(
            _operationAuditLogger,
            OperationAuditTypes.LinklySettlement,
            "Failed",
            Session,
            reasonCode: check.Offline ? "TERMINAL_OFFLINE" : "TERMINAL_NOT_READY",
            correlationId: correlationId,
            traceId: traceId);
    }

    // 手动结算与日结后自动结算共用：调用终端、记审计、刷新列表，返回给收银员看的结果文案。
    // 不负责授权与 IsBusy，由调用方在各自流程里处理。
    private async Task<string> RunLinklySettlementAsync(CancellationToken cancellationToken)
    {
        var correlation = OperationAuditEvents.CreateCorrelation();
        var auditRecorded = false;
        try
        {
            var execution = await _linklySettlementService!.SettleAndPrintAsync(Session, BusinessDate, cancellationToken);
            var settlementSucceeded = execution.Settlement.Status == LocalLinklySettlementStatus.Succeeded &&
                execution.PrintResult?.Succeeded == true;
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.LinklySettlement,
                settlementSucceeded ? "Succeeded" : "Failed",
                Session,
                reasonCode: execution.BlockedByEarlierBusinessDay
                    ? "EARLIER_BUSINESS_DAY_UNRESOLVED"
                    : execution.ResultUnknown
                    ? "RESULT_UNKNOWN"
                    : execution.ReusedFinalEvidence
                        ? "REUSED_FINAL_EVIDENCE"
                        : execution.Settlement.Status == LocalLinklySettlementStatus.Pending
                            ? "SETTLEMENT_BLOCKED"
                            : execution.Settlement.Status == LocalLinklySettlementStatus.Failed
                                ? "SETTLEMENT_FAILED"
                                : execution.PrintResult?.Succeeded == false
                                    ? "PRINT_FAILED"
                                    : "SETTLEMENT_COMPLETED",
                safeMessage: execution.PrintResult?.Succeeded == false ? execution.PrintResult.Message : null,
                orderGuid: execution.Settlement.SettlementGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            auditRecorded = true;
            await RefreshSettlementsAsync(cancellationToken, execution.Settlement.SettlementGuid);

            if (execution.BlockedByEarlierBusinessDay)
            {
                // 前一营业日有没补完的结算：今天的没有发送。营业日页切到那一天，在结算页签查询或结案后再发今天的。
                return Format(
                    "dailyClose.linklySettlement.blockedEarlierBusinessDay",
                    "An unresolved Linkly settlement from {0:yyyy-MM-dd} must be resolved first, so today's settlement was not sent. Change the business date to {0:yyyy-MM-dd}, open the Linkly Settlement tab, then query the result or record the supervisor decision.",
                    execution.Settlement.BusinessDate);
            }

            return execution.ResultUnknown
                ? T(
                    "dailyClose.linklySettlement.unknown",
                    "Settlement result is unknown. Do not submit it again.")
                : execution.ReusedFinalEvidence
                    ? T(
                        "dailyClose.linklySettlement.reusedFinalEvidence",
                        "The existing final settlement record was retained. Reprint it manually if needed.")
                : execution.Settlement.Status switch
            {
                LocalLinklySettlementStatus.Pending => T(
                    "dailyClose.linklySettlement.blocked",
                    "An unresolved Linkly settlement already exists for this business date."),
                LocalLinklySettlementStatus.Unknown => T(
                    "dailyClose.linklySettlement.unknown",
                    "Settlement result is unknown. Do not submit it again."),
                LocalLinklySettlementStatus.Failed when IsPinpadOfflineSettlement(execution.Settlement) => PinpadOfflineSettlementMessage(),
                LocalLinklySettlementStatus.Failed when execution.Settlement.ReceiptTexts.Count == 0 => Format(
                    "dailyClose.linklySettlement.failedNoReceipt",
                    "Settlement failed: {0}",
                    execution.Settlement.ResponseText ?? "No bank settlement receipt is available."),
                LocalLinklySettlementStatus.Failed when execution.PrintResult?.Succeeded == true => Format(
                    "dailyClose.linklySettlement.failedReceiptPrinted",
                    "Settlement failed, but the bank response receipt was printed: {0}",
                    execution.Settlement.ResponseText ?? "No response detail."),
                LocalLinklySettlementStatus.Failed => Format(
                    "dailyClose.linklySettlement.failedPrintFailed",
                    "Settlement failed and its receipt could not be printed: {0}",
                    execution.PrintResult?.Message ?? "Unknown printer error."),
                _ when execution.Settlement.ReceiptTexts.Count == 0 => T(
                    "dailyClose.linklySettlement.noReceipt",
                    "Settlement result saved. No bank settlement receipt is available to print."),
                _ when execution.PrintResult?.Succeeded == true => T(
                    "dailyClose.linklySettlement.succeededPrinted",
                    "Settlement saved and sent to the POS printer."),
                _ => Format(
                    "dailyClose.linklySettlement.succeededPrintFailed",
                    "Settlement saved, but printing failed: {0}",
                    execution.PrintResult?.Message ?? "Unknown printer error.")
            };
        }
        catch (LinklySettlementTerminalUnavailableException ex)
        {
            // 确认框期间刷卡机掉线：服务层在创建结算记录之前拦下，没有任何记录，说明原因让收银员重试即可。
            RecordLinklyTerminalNotReadyAudit(ex.Check, correlation.CorrelationId, correlation.TraceId);
            return DescribeLinklyTerminalNotReady(ex.Check);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            if (!auditRecorded)
            {
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.LinklySettlement,
                    "Failed",
                    Session,
                    reasonCode: "SETTLEMENT_EXCEPTION",
                    safeMessage: ex.GetType().Name,
                    correlationId: correlation.CorrelationId,
                    traceId: correlation.TraceId);
            }
            return ex.Message;
        }
    }

    private async Task LoadSettlementHistoryAsync(CancellationToken cancellationToken = default)
    {
        if (IsBusy || _linklySettlementService is null)
        {
            return;
        }

        IsBusy = true;
        StatusMessage = T("dailyClose.linklySettlement.historyLoading", "Loading Linkly settlement history...");
        try
        {
            await RefreshSettlementsAsync(cancellationToken);
            StatusMessage = Settlements.Count == 0
                ? T("dailyClose.linklySettlement.historyEmpty", "No Linkly settlement records found for this business date.")
                : Format(
                    "dailyClose.linklySettlement.historyLoaded",
                    "Loaded {0} Linkly settlement record(s).",
                    Settlements.Count);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    private async Task ReprintSelectedSettlementAsync(CancellationToken cancellationToken = default)
    {
        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Reprint,
            "daily-close",
            "reprint-linkly-settlement",
            Session,
            cancellationToken);
        if (authorization is null || !CanReprintSelectedSettlement())
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        IsBusy = true;
        StatusMessage = T("dailyClose.linklySettlement.reprinting", "Reprinting Linkly settlement receipt...");
        var correlation = OperationAuditEvents.CreateCorrelation();
        var auditRecorded = false;
        try
        {
            var result = await _linklySettlementService!.ReprintAsync(SelectedSettlement!, cancellationToken);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.LinklySettlementReprint,
                result.Succeeded ? "Succeeded" : "Failed",
                Session,
                reasonCode: "REPRINT",
                safeMessage: result.Succeeded ? null : result.Message,
                orderGuid: SelectedSettlement!.SettlementGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            auditRecorded = true;
            await RefreshSettlementsAsync(cancellationToken, SelectedSettlement!.SettlementGuid);
            StatusMessage = result.Succeeded
                ? T("dailyClose.linklySettlement.reprintPrinted", "Linkly settlement receipt sent to the POS printer.")
                : Format(
                    "dailyClose.linklySettlement.reprintFailed",
                    "Linkly settlement reprint failed: {0}",
                    result.Message);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (!auditRecorded)
            {
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.LinklySettlementReprint,
                    "Failed",
                    Session,
                    reasonCode: "REPRINT_EXCEPTION",
                    safeMessage: ex.GetType().Name,
                    orderGuid: SelectedSettlement?.SettlementGuid.ToString("D"),
                    correlationId: correlation.CorrelationId,
                    traceId: correlation.TraceId);
            }
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    private void PrepareSettlementManualResolution(LocalLinklySettlementManualResolution resolution)
    {
        if (!CanPrepareSettlementManualResolution(resolution))
        {
            return;
        }

        _pendingSettlementManualResolution = resolution;
        OnPropertyChanged(nameof(IsSettlementManualResolutionConfirmationVisible));
        OnPropertyChanged(nameof(SettlementManualResolutionPrompt));
        ConfirmSettlementManualResolutionCommand.NotifyCanExecuteChanged();
        CancelSettlementManualResolutionCommand.NotifyCanExecuteChanged();
        StatusMessage = T(
            "dailyClose.linklySettlement.manual.confirmRequired",
            "Review the supervisor decision, then confirm it. This will not send another settlement.");
    }

    private async Task ConfirmSettlementManualResolutionAsync(CancellationToken cancellationToken = default)
    {
        if (!CanConfirmSettlementManualResolution())
        {
            return;
        }

        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Save,
            "daily-close",
            "resolve-linkly-settlement",
            Session,
            cancellationToken);
        if (authorization is null || !CanConfirmSettlementManualResolution())
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        var resolution = _pendingSettlementManualResolution!.Value;
        var settlement = SelectedSettlement!;
        IsBusy = true;
        var correlation = OperationAuditEvents.CreateCorrelation();
        var auditRecorded = false;
        try
        {
            var result = await _linklySettlementService!.ResolveUncertainAsync(
                Session,
                settlement,
                resolution,
                cancellationToken);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.LinklySettlement,
                result.Resolved ? "Succeeded" : "Failed",
                Session,
                reasonCode: resolution.ToString(),
                safeMessage: result.Resolved ? null : result.Message,
                orderGuid: settlement.SettlementGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            auditRecorded = true;
            await RefreshSettlementsAsync(cancellationToken, settlement.SettlementGuid);
            if (result.Resolved)
            {
                ClearPendingSettlementManualResolution();
            }

            StatusMessage = result.Resolved
                ? T(
                    "dailyClose.linklySettlement.manual.resolved",
                    "Supervisor decision saved and queued for upload. No new settlement was sent.")
                : result.Message;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (!auditRecorded)
            {
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.LinklySettlement,
                    "Failed",
                    Session,
                    reasonCode: resolution.ToString(),
                    safeMessage: ex.GetType().Name,
                    orderGuid: settlement.SettlementGuid.ToString("D"),
                    correlationId: correlation.CorrelationId,
                    traceId: correlation.TraceId);
            }
            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    private void CancelSettlementManualResolution()
    {
        if (!CanCancelSettlementManualResolution())
        {
            return;
        }

        ClearPendingSettlementManualResolution();
        StatusMessage = T(
            "dailyClose.linklySettlement.manual.cancelled",
            "Supervisor decision was not saved.");
    }

    partial void OnSelectedDateChanged(DateTime? value)
    {
        ClearDailyCloseDraft(clearReportSnapshot: true);
        Archives.Clear();
        SelectedArchive = null;
        ArchivePreviewRows.Clear();
        SelectedArchiveNoteCounts.Clear();
        SelectedArchiveCoinCounts.Clear();
        Settlements.Clear();
        SelectedSettlement = null;
        ClearPendingSettlementManualResolution();
        SettlementReceiptPreviewLines.Clear();
        OnPropertyChanged(nameof(BusinessDateText));
        OnPropertyChanged(nameof(IsBusinessDateToday));
        StatusMessage = Format(
            "dailyClose.status.dateChanged",
            "Switched to {0:yyyy-MM-dd}. Refresh history or create a new daily close.",
            BusinessDate);
        SaveAndPrintCommand.NotifyCanExecuteChanged();
        SettleAndPrintCommand.NotifyCanExecuteChanged();
    }

    partial void OnSelectedTabIndexChanged(int value)
    {
        OnPropertyChanged(nameof(IsHistoryTabSelected));
        OnPropertyChanged(nameof(IsLinklySettlementTabSelected));
        // “是否今天”随时间变化，切换页签时重新评估结算按钮，避免跨零点后仍显示可点。
        SettleAndPrintCommand?.NotifyCanExecuteChanged();
    }

    partial void OnKeypadBufferChanged(string value)
    {
        KeypadBackspaceCommand.NotifyCanExecuteChanged();
        KeypadClearCommand.NotifyCanExecuteChanged();
        ApplyDenominationCommand.NotifyCanExecuteChanged();
        OnPropertyChanged(nameof(CashCountDialogQuantity));
        OnPropertyChanged(nameof(CashCountDialogSubtotal));
    }

    partial void OnSelectedCashDenominationChanged(
        CashDenominationEntryViewModel? oldValue,
        CashDenominationEntryViewModel? newValue)
    {
        if (oldValue is not null)
        {
            oldValue.IsSelected = false;
        }

        if (newValue is not null)
        {
            newValue.IsSelected = true;
        }

        OnPropertyChanged(nameof(IsCashCountDialogOpen));
        OnPropertyChanged(nameof(SelectedCashDenominationPosition));
        OnPropertyChanged(nameof(CashCountDialogQuantity));
        OnPropertyChanged(nameof(CashCountDialogSubtotal));
        OpenCashCountDialogCommand.NotifyCanExecuteChanged();
        CancelCashCountDialogCommand.NotifyCanExecuteChanged();
        KeypadInputCommand.NotifyCanExecuteChanged();
        KeypadBackspaceCommand.NotifyCanExecuteChanged();
        KeypadClearCommand.NotifyCanExecuteChanged();
        ApplyDenominationCommand.NotifyCanExecuteChanged();
    }

    partial void OnIsBusyChanged(bool value)
    {
        OnPropertyChanged(nameof(CanChangeBusinessDate));
        RefreshSummaryCommand.NotifyCanExecuteChanged();
        SaveAndPrintCommand.NotifyCanExecuteChanged();
        LoadHistoryCommand.NotifyCanExecuteChanged();
        CreateOrResumeDailyCloseCommand.NotifyCanExecuteChanged();
        CloseCashCountWorkspaceCommand.NotifyCanExecuteChanged();
        RequestDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        ConfirmDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        CancelDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        ReprintSelectedArchiveCommand.NotifyCanExecuteChanged();
        SettleAndPrintCommand.NotifyCanExecuteChanged();
        LoadSettlementHistoryCommand.NotifyCanExecuteChanged();
        ReprintSelectedSettlementCommand.NotifyCanExecuteChanged();
        PrepareSettlementManualResolutionCommand.NotifyCanExecuteChanged();
        ConfirmSettlementManualResolutionCommand.NotifyCanExecuteChanged();
        CancelSettlementManualResolutionCommand.NotifyCanExecuteChanged();
        QuerySettlementResultCommand.NotifyCanExecuteChanged();
        OpenCashCountDialogCommand.NotifyCanExecuteChanged();
        CancelCashCountDialogCommand.NotifyCanExecuteChanged();
        KeypadInputCommand.NotifyCanExecuteChanged();
        KeypadBackspaceCommand.NotifyCanExecuteChanged();
        KeypadClearCommand.NotifyCanExecuteChanged();
        ApplyDenominationCommand.NotifyCanExecuteChanged();
    }

    partial void OnHasDailyCloseDraftChanged(bool value)
    {
        OnPropertyChanged(nameof(CanChangeBusinessDate));
        SaveAndPrintCommand.NotifyCanExecuteChanged();
        RequestDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        ConfirmDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        OpenCashCountDialogCommand.NotifyCanExecuteChanged();
    }

    partial void OnIsCashCountWorkspaceOpenChanged(bool value)
    {
        if (!value)
        {
            CloseCashCountDialog();
            IsDiscardDailyCloseDraftConfirmationOpen = false;
        }
        else if (HasDailyCloseDraft && SelectedCashDenomination is null && Denominations.Count > 0)
        {
            // 数字键盘常驻在工作区内，打开时直接从第一个面额开始清点。
            SelectCashDenomination(Denominations[0]);
        }

        CloseCashCountWorkspaceCommand.NotifyCanExecuteChanged();
        RequestDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        OpenCashCountDialogCommand.NotifyCanExecuteChanged();
    }

    partial void OnIsDiscardDailyCloseDraftConfirmationOpenChanged(bool value)
    {
        RequestDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        ConfirmDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
        CancelDiscardDailyCloseDraftCommand.NotifyCanExecuteChanged();
    }

    partial void OnExpectedCashAmountChanged(decimal value)
    {
        OnPropertyChanged(nameof(CashDifference));
        OnPropertyChanged(nameof(CashDifferenceText));
        OnPropertyChanged(nameof(CashDifferenceStatus));
    }

    private void ApplyReport(DailyCloseReport report)
    {
        _currentReport = report;
        // 分期（Lay-by）收款接在销售汇总后面单列；没有分期收款的日子不显示这几行。
        var installmentRows = report.HasInstallmentPayments
            ? report.InstallmentPayments.Select(summary => new DailyClosePaymentSummaryItemViewModel(
                $"Lay-by {summary.MethodLabel}",
                summary.SalesAmount,
                summary.RefundAmount,
                summary.NetAmount,
                summary.TransactionCount))
            : [];
        PaymentSummaries.ReplaceWith(report.PaymentSummaries.Select(summary => new DailyClosePaymentSummaryItemViewModel(
            summary.MethodLabel,
            summary.SalesAmount,
            summary.RefundAmount,
            summary.NetAmount,
            summary.TransactionCount)).Concat(installmentRows));
        CashRoundingAmount = report.CashRoundingAmount;
        CashInAmount = report.CashInAmount;
        CashOutAmount = report.CashOutAmount;
        ExpectedCashAmount = report.ExpectedCashAmount;
        GrossAmount = report.SalesAmount;
        NetAmount = report.NetAmount;
        RefundAmount = report.RefundAmount;
        ReturnQuantity = report.ReturnQuantity;
        TransactionCount = report.OrderCount;
        RaiseCashTotalsChanged();
    }

    private async Task RefreshArchivesAsync(
        CancellationToken cancellationToken,
        Guid? preferredArchiveGuid = null)
    {
        var selectedArchiveGuid = preferredArchiveGuid ?? SelectedArchive?.DailyCloseGuid;
        var archives = await _dailyCloseService.GetArchivesAsync(Session, BusinessDate, cancellationToken);
        var items = archives.Select(archive => new DailyCloseArchiveListItemViewModel(archive)).ToList();
        Archives.ReplaceWith(items);

        var selected = items.FirstOrDefault(item => item.DailyCloseGuid == selectedArchiveGuid) ?? items.FirstOrDefault();
        await SelectArchiveAsync(selected, cancellationToken);
    }

    private async Task RefreshSettlementsAsync(
        CancellationToken cancellationToken,
        Guid? preferredSettlementGuid = null)
    {
        if (_linklySettlementService is null)
        {
            Settlements.Clear();
            SelectedSettlement = null;
            SettleAndPrintCommand.NotifyCanExecuteChanged();
            return;
        }

        var selectedSettlementGuid = preferredSettlementGuid ?? SelectedSettlement?.SettlementGuid;
        var settlements = await _linklySettlementService.GetHistoryAsync(Session, BusinessDate, cancellationToken);
        Settlements.ReplaceWith(settlements);
        SelectedSettlement = settlements.FirstOrDefault(item => item.SettlementGuid == selectedSettlementGuid) ?? settlements.FirstOrDefault();
        SettleAndPrintCommand.NotifyCanExecuteChanged();
    }

    private bool CanSaveAndPrint()
    {
        return !IsBusy &&
               HasDailyCloseDraft &&
               IsCurrentDraftScope() &&
               _currentReport is not null;
    }

    private bool CanReprintSelectedArchive()
    {
        return !IsBusy && SelectedArchive is not null;
    }

    private static bool IsPinpadOfflineSettlement(LocalLinklySettlementRecord settlement)
    {
        // EFT-Client 在刷卡机离线时立即回 PF、无小票，结算没有到达银行；原文 "PINpad Offline" 只保留在记录里作证据，
        // 界面改为中英文说明和下一步操作。带小票的 PF 不归为离线，仍显示银行原文。
        return string.Equals(settlement.ResponseCode?.Trim(), "PF", StringComparison.OrdinalIgnoreCase) &&
            settlement.ReceiptTexts.Count == 0;
    }

    private async Task RefreshAutoSettlementHintAsync(CancellationToken cancellationToken)
    {
        // 只是提示；保存时会按当时的设置与结算记录重新判断，以保存那一刻为准。
        WillAutoSendLinklySettlement = await ShouldAutoSettleAfterDailyCloseAsync(traceId: null, cancellationToken);
    }

    private async Task<bool> ShouldAutoSettleAfterDailyCloseAsync(string? traceId, CancellationToken cancellationToken)
    {
        if (_linklySettlementService is null)
        {
            return false;
        }

        try
        {
            return await _linklySettlementService.ShouldAutoSettleAfterDailyCloseAsync(Session, BusinessDate, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 读设置失败不能影响已保存的日结；跳过自动结算，收银员仍可在结算页签手动结算。
            ConsoleLog.WriteError(
                "DailyCloseAudit",
                $"linkly auto settlement check failed error={ex.GetType().Name}",
                new ApplicationLogContext(TraceId: traceId),
                ex);
            return false;
        }
    }

    private bool CanSettleAndPrint()
    {
        return !IsBusy &&
               _linklySettlementService is not null &&
               BusinessDate == Today;
    }

    private bool CanReprintSelectedSettlement()
    {
        return !IsBusy &&
               _linklySettlementService is not null &&
               SelectedSettlement is { ReceiptTexts.Count: > 0 };
    }

    private bool CanPrepareSettlementManualResolution(LocalLinklySettlementManualResolution resolution)
    {
        _ = resolution;
        return !IsBusy &&
            _linklySettlementService is not null &&
            IsManualSettlementResolutionEligible(SelectedSettlement);
    }

    private bool CanConfirmSettlementManualResolution()
    {
        return _pendingSettlementManualResolution is not null &&
            CanPrepareSettlementManualResolution(_pendingSettlementManualResolution.Value);
    }

    private bool CanCancelSettlementManualResolution()
    {
        return !IsBusy && _pendingSettlementManualResolution is not null;
    }

    private void ClearPendingSettlementManualResolution()
    {
        if (_pendingSettlementManualResolution is null)
        {
            return;
        }

        _pendingSettlementManualResolution = null;
        OnPropertyChanged(nameof(IsSettlementManualResolutionConfirmationVisible));
        OnPropertyChanged(nameof(SettlementManualResolutionPrompt));
        ConfirmSettlementManualResolutionCommand?.NotifyCanExecuteChanged();
        CancelSettlementManualResolutionCommand?.NotifyCanExecuteChanged();
    }

    private static bool IsManualSettlementResolutionEligible(LocalLinklySettlementRecord? settlement)
    {
        return settlement is not null &&
            settlement.Status is LocalLinklySettlementStatus.Pending or LocalLinklySettlementStatus.Unknown &&
            (string.Equals(settlement.ConnectionMode, LinklyConnectionMode.LocalIp.ToString(), StringComparison.Ordinal) ||
             string.Equals(settlement.ConnectionMode, LinklyConnectionMode.CloudDirectSync.ToString(), StringComparison.Ordinal) ||
             string.Equals(settlement.ConnectionMode, LinklyConnectionMode.CloudBackendAsync.ToString(), StringComparison.Ordinal));
    }

    private static bool IsSettlementQueryEligible(LocalLinklySettlementRecord? settlement)
    {
        return settlement is not null &&
            settlement.Status is LocalLinklySettlementStatus.Pending or LocalLinklySettlementStatus.Unknown &&
            string.Equals(settlement.ConnectionMode, LinklyConnectionMode.CloudBackendAsync.ToString(), StringComparison.Ordinal);
    }

    private bool CanQuerySettlementResult()
    {
        return !IsBusy &&
            _linklySettlementService is not null &&
            IsSettlementQueryEligible(SelectedSettlement);
    }

    private async Task QuerySettlementResultAsync(CancellationToken cancellationToken = default)
    {
        if (!CanQuerySettlementResult())
        {
            return;
        }

        // 查询会把结果写回本地并 ack 服务端会话，与结案同权限。
        using var authorization = await ViewModelOperationAuthorization.AuthorizeAsync(
            _operationAuthorizationService,
            TryRequirePermission,
            Permissions.PosTerminal.DailyClose.Save,
            "daily-close",
            "query-linkly-settlement",
            Session,
            cancellationToken);
        if (authorization is null || !CanQuerySettlementResult())
        {
            return;
        }
        using var authorizationActivation = authorization.Activate();

        var settlement = SelectedSettlement!;
        IsBusy = true;
        var correlation = OperationAuditEvents.CreateCorrelation();
        var auditRecorded = false;
        try
        {
            var result = await _linklySettlementService!.QueryUnresolvedAsync(Session, settlement, cancellationToken);
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                OperationAuditTypes.LinklySettlement,
                result.Resolved ? "Succeeded" : "Failed",
                Session,
                reasonCode: result.Resolved ? "QUERY_RESOLVED" : "QUERY_UNRESOLVED",
                safeMessage: result.Resolved ? null : result.Message,
                orderGuid: settlement.SettlementGuid.ToString("D"),
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
            auditRecorded = true;
            await RefreshSettlementsAsync(cancellationToken, settlement.SettlementGuid);
            StatusMessage = result.Resolved
                ? T(
                    "dailyClose.linklySettlement.query.resolved",
                    "The Linkly settlement result was found and recorded. No new settlement was sent.")
                : T(
                    "dailyClose.linklySettlement.query.unresolved",
                    "The Linkly settlement result is still unavailable. If the terminal shows the result, record the supervisor decision below.");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (!auditRecorded)
            {
                OperationAuditEvents.RecordAction(
                    _operationAuditLogger,
                    OperationAuditTypes.LinklySettlement,
                    "Failed",
                    Session,
                    reasonCode: "QUERY_EXCEPTION",
                    safeMessage: ex.GetType().Name,
                    orderGuid: settlement.SettlementGuid.ToString("D"),
                    correlationId: correlation.CorrelationId,
                    traceId: correlation.TraceId);
            }

            StatusMessage = ex.Message;
        }
        finally
        {
            IsBusy = false;
        }
    }

    private async Task ApplySelectedArchiveAsync(
        DailyCloseArchiveListItemViewModel? selectedArchive,
        CancellationToken cancellationToken)
    {
        var previewVersion = Interlocked.Increment(ref _archivePreviewVersion);
        OnPropertyChanged(nameof(HasSelectedArchive));
        ArchivePreviewRows.Clear();
        SelectedArchiveNoteCounts.Clear();
        SelectedArchiveCoinCounts.Clear();

        if (selectedArchive is null)
        {
            ReprintSelectedArchiveCommand.NotifyCanExecuteChanged();
            return;
        }

        var normalizedCounts = NormalizeCashCounts(selectedArchive.Archive.CashCounts);
        SelectedArchiveNoteCounts.ReplaceWith(normalizedCounts.Where(count => count.Kind == CashDenominationKind.Note));
        SelectedArchiveCoinCounts.ReplaceWith(normalizedCounts.Where(count => count.Kind == CashDenominationKind.Coin));

        try
        {
            var document = await _dailyClosePrintService.BuildDocumentAsync(selectedArchive.Archive, ReceiptPrintReason.Reprint, cancellationToken);
            if (previewVersion != _archivePreviewVersion)
            {
                return;
            }

            ArchivePreviewRows.ReplaceWith(document.PreviewRows);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (previewVersion == _archivePreviewVersion)
            {
                StatusMessage = ex.Message;
            }
        }
        finally
        {
            ReprintSelectedArchiveCommand.NotifyCanExecuteChanged();
        }
    }

    private bool CanOpenCashCountDialog(CashDenominationEntryViewModel? denomination)
    {
        // 键盘常驻后点另一个面额即切换，未应用的输入随之放弃。
        return !IsBusy &&
               HasDailyCloseDraft &&
               IsCashCountWorkspaceOpen &&
               denomination is not null;
    }

    private void OpenCashCountDialog(CashDenominationEntryViewModel? denomination)
    {
        if (!CanOpenCashCountDialog(denomination))
        {
            return;
        }

        SelectCashDenomination(denomination!);
    }

    private void SelectCashDenomination(CashDenominationEntryViewModel denomination)
    {
        SelectedCashDenomination = denomination;
        KeypadBuffer = denomination.Count == 0
            ? string.Empty
            : denomination.Count.ToString(CultureInfo.InvariantCulture);
        _replaceKeypadOnNextInput = true;
    }

    private void CancelCashCountDialog()
    {
        if (IsBusy)
        {
            return;
        }

        CloseCashCountDialog();
    }

    private void CloseCashCountDialog()
    {
        _replaceKeypadOnNextInput = false;
        KeypadBuffer = string.Empty;
        SelectedCashDenomination = null;
    }

    private void AppendKeypadInput(string? input)
    {
        if (IsBusy || !IsCashCountDialogOpen || string.IsNullOrWhiteSpace(input) || !input.All(char.IsDigit))
        {
            return;
        }

        var nextBuffer = _replaceKeypadOnNextInput || KeypadBuffer == "0"
            ? input
            : KeypadBuffer + input;
        if (nextBuffer.Length > MaxCashCountDigits)
        {
            return;
        }

        KeypadBuffer = nextBuffer;
        _replaceKeypadOnNextInput = false;
    }

    private void BackspaceKeypad()
    {
        if (IsBusy || !IsCashCountDialogOpen)
        {
            return;
        }

        _replaceKeypadOnNextInput = false;
        if (KeypadBuffer.Length > 0)
        {
            KeypadBuffer = KeypadBuffer[..^1];
        }
    }

    private void ClearKeypad()
    {
        if (IsBusy || !IsCashCountDialogOpen)
        {
            return;
        }

        _replaceKeypadOnNextInput = false;
        KeypadBuffer = string.Empty;
    }

    private bool CanApplyDenominationCount(CashDenominationEntryViewModel? denomination)
    {
        var target = denomination ?? SelectedCashDenomination;
        return !IsBusy &&
               SelectedCashDenomination is not null &&
               ReferenceEquals(target, SelectedCashDenomination) &&
               int.TryParse(KeypadBuffer, NumberStyles.None, CultureInfo.InvariantCulture, out var count) &&
               count >= 0;
    }

    private void ApplyDenominationCount(CashDenominationEntryViewModel? denomination)
    {
        var target = denomination ?? SelectedCashDenomination;
        if (IsBusy ||
            SelectedCashDenomination is null ||
            !ReferenceEquals(target, SelectedCashDenomination) ||
            !int.TryParse(KeypadBuffer, NumberStyles.None, CultureInfo.InvariantCulture, out var count) ||
            count < 0)
        {
            return;
        }

        target.Count = count;
        RaiseCashTotalsChanged();

        // 应用后自动进入下一面额；最后一个面额应用完即结束选择。
        var nextIndex = Denominations.IndexOf(target) + 1;
        if (nextIndex > 0 && nextIndex < Denominations.Count)
        {
            SelectCashDenomination(Denominations[nextIndex]);
        }
        else
        {
            CloseCashCountDialog();
        }
    }

    private IReadOnlyList<CashDenominationCount> BuildCashCounts()
    {
        return Denominations
            .Select(item => new CashDenominationCount(item.Value, item.Label, item.Kind, item.Count))
            .ToList();
    }

    private static IReadOnlyList<CashDenominationCount> NormalizeCashCounts(IReadOnlyList<CashDenominationCount> cashCounts)
    {
        return DailyCloseService.AustralianDenominations
            .Select(denomination =>
            {
                var count = cashCounts.FirstOrDefault(item => item.Kind == denomination.Kind && item.Value == denomination.Value);
                return count ?? new CashDenominationCount(denomination.Value, denomination.Label, denomination.Kind, 0);
            })
            .ToList();
    }

    private void ClearCashCounts()
    {
        foreach (var denomination in Denominations)
        {
            denomination.Count = 0;
        }

        CloseCashCountDialog();
        RaiseCashTotalsChanged();
    }

    private void OnDenominationChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(CashDenominationEntryViewModel.Subtotal))
        {
            RaiseCashTotalsChanged();
        }
    }

    private void RaiseCashTotalsChanged()
    {
        OnPropertyChanged(nameof(NoteSubtotal));
        OnPropertyChanged(nameof(CoinSubtotal));
        OnPropertyChanged(nameof(CountedCashAmount));
        OnPropertyChanged(nameof(CashDifference));
        OnPropertyChanged(nameof(CashDifferenceText));
        OnPropertyChanged(nameof(CashDifferenceStatus));
        SaveAndPrintCommand.NotifyCanExecuteChanged();
    }

    private string T(string key, string fallback)
    {
        return _localization?.T(key) ?? fallback;
    }

    private string Format(string key, string fallback, params object[] args)
    {
        return string.Format(
            _localization?.CurrentCulture ?? CultureInfo.CurrentCulture,
            _localization?.T(key) ?? fallback,
            args);
    }

    private bool TryRequirePermission(string permissionCode)
    {
        if ((!_enforcePermissions && _cashierSessionContext.CurrentSession is null && Session.CashierSession is null) ||
            _cashierSessionContext.RequirePermission(permissionCode, out var message))
        {
            return true;
        }

        // 中文注释：日结保存会写本地归档，执行前必须再次校验权限。
        var operationType = permissionCode switch
        {
            Permissions.PosTerminal.DailyClose.Save => OperationAuditTypes.DailyCloseSave,
            Permissions.PosTerminal.DailyClose.Reprint => OperationAuditTypes.DailyCloseReprint,
            _ => null
        };
        if (operationType is not null)
        {
            OperationAuditEvents.RecordAction(
                _operationAuditLogger,
                operationType,
                "Denied",
                Session,
                reasonCode: "PERMISSION_DENIED",
                safeMessage: message);
        }

        StatusMessage = message;
        return false;
    }

    public void Dispose()
    {
        foreach (var entry in Denominations)
        {
            entry.PropertyChanged -= OnDenominationChanged;
        }

        Denominations.Clear();
    }

    /// <summary>
    /// 日结草稿的归属。CreatedOn 是建草稿那天的本机日期：用它区分「今天特意补做昨天的日结」（今天建、保留）
    /// 和「昨天建了没保存、今天又被继续」（作废），后者会把今天点的钱存进昨天的营业日。
    /// </summary>
    private sealed record DailyCloseDraftScope(
        string StoreCode,
        string DeviceCode,
        string CashierId,
        DateTime BusinessDate,
        DateTime CreatedOn);
}

public sealed partial class CashDenominationEntryViewModel : ObservableObject
{
    public CashDenominationEntryViewModel(decimal value, string label, CashDenominationKind kind)
    {
        Value = value;
        Label = label;
        Kind = kind;
    }

    [ObservableProperty]
    private int _count;

    [ObservableProperty]
    private bool _isSelected;

    public decimal Value { get; }

    public string Label { get; }

    public CashDenominationKind Kind { get; }

    public bool IsCoin => Kind == CashDenominationKind.Coin;

    public decimal Amount => Value;

    public decimal Subtotal => decimal.Round(Value * Count, 2, MidpointRounding.AwayFromZero);

    partial void OnCountChanged(int value)
    {
        OnPropertyChanged(nameof(Subtotal));
    }
}

public sealed record DailyClosePaymentSummaryItemViewModel(
    string Label,
    decimal SalesAmount,
    decimal RefundAmount,
    decimal NetAmount,
    int TransactionCount);

public sealed record DailyCloseArchiveListItemViewModel(DailyCloseArchive Archive)
{
    public Guid DailyCloseGuid => Archive.DailyCloseGuid;

    public DateTimeOffset SavedAt => Archive.SavedAt;

    public string OperatorName => Archive.Report.CashierName;

    public decimal CountedCashAmount => Archive.CountedCashAmount;

    public decimal CashDifference => Archive.CashDifference;

    /// <summary>已存档日结的差额文本，与小票同一格式（+$x / -$x）。</summary>
    public string CashDifferenceText => DailyCloseMoneyFormat.SignedMoney(CashDifference);

    public string ClosedAtDisplay => SavedAt.ToLocalTime().ToString("yyyy-MM-dd HH:mm", CultureInfo.CurrentCulture);

    public string ClosedTimeDisplay => SavedAt.ToLocalTime().ToString("HH:mm", CultureInfo.CurrentCulture);

    public string SavedAtDisplay => Archive.SavedAtDisplay;

    public string ShortArchiveId => Archive.ShortArchiveId;

    public decimal ExpectedCashAmount => Archive.Report.ExpectedCashAmount;

    public decimal CashRoundingAmount => Archive.Report.CashRoundingAmount;

    public decimal NetAmount => Archive.Report.NetAmount;

    public int OrderCount => Archive.Report.OrderCount;

    public CashDifferenceStatus DifferenceStatus => CashDifferenceStatusResolver.From(CashDifference);
}

public enum CashDifferenceStatus
{
    Balanced,
    Over,
    Short
}

public static class CashDifferenceStatusResolver
{
    // 现金差额 = 实盘 - 应有：负数为短款，正数为长款。
    public static CashDifferenceStatus From(decimal cashDifference) => cashDifference switch
    {
        < 0m => CashDifferenceStatus.Short,
        > 0m => CashDifferenceStatus.Over,
        _ => CashDifferenceStatus.Balanced
    };
}
