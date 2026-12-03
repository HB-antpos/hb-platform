using Hbpos.Client.Wpf.Localization;
using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Wpf.ViewModels;

public sealed partial class PaymentSuccessViewModel : ObservableObject
{
    private readonly IReceiptQueryService? _receiptQueryService;
    private readonly IReceiptTextFormatter _receiptTextFormatter;
    private readonly IReceiptPrinterSettingsStore? _receiptPrinterSettingsStore;

    [ObservableProperty]
    private Guid? _transactionId;

    [ObservableProperty]
    private decimal _totalAmountPaid;

    [ObservableProperty]
    private DateTimeOffset? _soldAt;

    [ObservableProperty]
    private string _storeCode = string.Empty;

    [ObservableProperty]
    private string _deviceCode = string.Empty;

    [ObservableProperty]
    private string _cashierName = string.Empty;

    [ObservableProperty]
    private decimal? _tenderedAmount;

    [ObservableProperty]
    private decimal? _changeAmount;

    [ObservableProperty]
    private bool _isCashChangeVisible;

    [ObservableProperty]
    private string? _cardPaymentSummary;

    [ObservableProperty]
    private bool _isCardPaymentSummaryVisible;

    [ObservableProperty]
    private bool _hasPostCommitWarning;

    // 中文注释：主页支付成功卡片的醒目信息（找零 / 退现金 / 已收款等），只由已完成订单推导。
    [ObservableProperty]
    private PaymentSuccessCardSummary _cardSummary = PaymentSuccessCardSummary.Empty;

    // —— 客显小票二维码（成功卡片上的按钮）。这三个状态都由 MainViewModel 写入，这里只负责呈现与转发点击 ——

    /// <summary>本机开了「客显小票二维码」：成功卡片上多出「显示小票二维码」按钮。默认关，卡片与原来完全一样。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsReceiptQrStatusVisible))]
    private bool _isReceiptQrButtonVisible;

    /// <summary>客显此刻正在显示这张单的小票二维码。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ReceiptQrButtonTextKey))]
    [NotifyPropertyChangedFor(nameof(ReceiptQrStatusKey))]
    [NotifyPropertyChangedFor(nameof(IsReceiptQrStatusVisible))]
    private bool _isReceiptQrShowing;

    /// <summary>客显窗口是否开着；没开时按钮置灰并提示，不让收银员以为顾客已经能扫码。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ReceiptQrStatusKey))]
    [NotifyPropertyChangedFor(nameof(IsReceiptQrStatusVisible))]
    private bool _isCustomerDisplayAvailable;

    /// <summary>上一次点击没能生成二维码（取不到本机密钥等极少见情况）。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ReceiptQrStatusKey))]
    [NotifyPropertyChangedFor(nameof(IsReceiptQrStatusVisible))]
    private bool _isReceiptQrFailed;

    public PaymentSuccessViewModel()
        : this(initialize: true, receiptQueryService: null, receiptTextFormatter: null, receiptPrinterSettingsStore: null)
    {
    }

    public PaymentSuccessViewModel(ILocalOrderRepository orderRepository)
        : this(initialize: true, receiptQueryService: new ReceiptQueryService(orderRepository), receiptTextFormatter: null, receiptPrinterSettingsStore: null)
    {
    }

    public PaymentSuccessViewModel(
        IReceiptQueryService receiptQueryService,
        IReceiptTextFormatter? receiptTextFormatter = null,
        IReceiptPrinterSettingsStore? receiptPrinterSettingsStore = null)
        : this(initialize: true, receiptQueryService, receiptTextFormatter, receiptPrinterSettingsStore)
    {
    }

    private PaymentSuccessViewModel(
        bool initialize,
        IReceiptQueryService? receiptQueryService,
        IReceiptTextFormatter? receiptTextFormatter,
        IReceiptPrinterSettingsStore? receiptPrinterSettingsStore)
    {
        _receiptQueryService = receiptQueryService;
        _receiptTextFormatter = receiptTextFormatter ?? new ReceiptTextFormatter();
        _receiptPrinterSettingsStore = receiptPrinterSettingsStore;
        PrintReceiptCommand = new RelayCommand(() => PrintReceiptRequested?.Invoke(this, EventArgs.Empty), () => TransactionId is not null);
        NewTransactionCommand = new RelayCommand(() => NewTransactionRequested?.Invoke(this, EventArgs.Empty));
        ToggleReceiptQrCommand = new RelayCommand(
            () => ToggleReceiptQrRequested?.Invoke(this, EventArgs.Empty),
            () => CanToggleReceiptQr);
    }

    public event EventHandler? PrintReceiptRequested;

    public event EventHandler? NewTransactionRequested;

    /// <summary>收银员点了「显示 / 隐藏小票二维码」。</summary>
    public event EventHandler? ToggleReceiptQrRequested;

    /// <summary>成功卡片被收起（扫了下一件、点了关闭等）：客显上的二维码要跟着收起。</summary>
    public event EventHandler? HideReceiptQrRequested;

    public IRelayCommand ToggleReceiptQrCommand { get; }

    public string ReceiptQrButtonTextKey => IsReceiptQrShowing ? "success.card.hideReceiptQr" : "success.card.showReceiptQr";

    /// <summary>
    /// 正在显示时一定能点（收起）；没在显示时要求有订单且客显开着。
    /// </summary>
    public bool CanToggleReceiptQr => IsReceiptQrShowing || (TransactionId is not null && IsCustomerDisplayAvailable);

    /// <summary>按钮下方那行状态：正在显示（绿色）＞ 客显没开 ＞ 生成失败；都不是就不占位置。</summary>
    public string? ReceiptQrStatusKey =>
        IsReceiptQrShowing ? "success.card.receiptQrShowing"
        : !IsCustomerDisplayAvailable ? "success.card.receiptQrDisplayOff"
        : IsReceiptQrFailed ? "success.card.receiptQrUnavailable"
        : null;

    public bool IsReceiptQrStatusVisible => IsReceiptQrButtonVisible && ReceiptQrStatusKey is not null;

    /// <summary>成功卡片收起时由收银页调用；没在显示二维码时不打扰任何人。</summary>
    public void RequestHideReceiptQr()
    {
        if (IsReceiptQrShowing)
        {
            HideReceiptQrRequested?.Invoke(this, EventArgs.Empty);
        }
    }

    partial void OnIsReceiptQrShowingChanged(bool value) => ToggleReceiptQrCommand.NotifyCanExecuteChanged();

    partial void OnIsCustomerDisplayAvailableChanged(bool value) => ToggleReceiptQrCommand.NotifyCanExecuteChanged();

    partial void OnTransactionIdChanged(Guid? value) => ToggleReceiptQrCommand.NotifyCanExecuteChanged();

    public ObservableCollection<ReceiptPreviewLine> ReceiptLines { get; } = [];

    public ObservableCollection<ReceiptPaymentLine> Payments { get; } = [];

    public ObservableCollection<ReceiptPreviewRow> ReceiptPreviewRows { get; } = [];

    public IRelayCommand PrintReceiptCommand { get; }

    public IRelayCommand NewTransactionCommand { get; }

    public string TitleText => "PaymentSuccessful";

    public string SubtitleText => "success.subtitle";

    public string TotalAmountPaidLabel => "success.totalPaid";

    public string TransactionIdLabel => "success.transactionId";

    public string ReceiptPreviewLabel => "success.receiptPreview";

    public string PrintReceiptLabel => "success.printReceipt";

    public string NewTransactionLabel => "success.newTransaction";

    // 中文注释：金额固定按 $ 显示，不随界面语言变成其它货币符号。
    public string TotalAmountPaidDisplay => FormatMoney(TotalAmountPaid);

    public string TenderedAmountDisplay => TenderedAmount is { } amount ? FormatMoney(amount) : "-";

    public string ChangeAmountDisplay => ChangeAmount is { } amount ? FormatMoney(amount) : "-";

    public string TransactionIdDisplay => TransactionId is null
        ? "-"
        : $"#{ReceiptOrderShortCode.Create(TransactionId.Value)}";

    // 日期版式随界面语言走（中文「2026年12月3日 23:31」）；切换语言后由 RefreshLocalizedText 通知界面重取。
    public string SoldAtDisplay => SoldAt?.ToLocalTime().ToString(
        LocalizationResourceProvider.Instance["success.card.soldAtFormat"],
        LocalizationResourceProvider.Instance.CurrentCulture) ?? "-";

    public void RefreshLocalizedText() => OnPropertyChanged(nameof(SoldAtDisplay));

    public decimal Subtotal => ReceiptLines.Sum(line => line.ActualAmount);

    public decimal DiscountTotal => ReceiptLines.Sum(line => line.DiscountAmount);

    public async Task LoadAsync(Guid orderGuid, CancellationToken cancellationToken = default)
    {
        if (_receiptQueryService is null)
        {
            return;
        }

        var receipt = await _receiptQueryService.GetReceiptAsync(orderGuid, cancellationToken);
        if (receipt is not null)
        {
            ApplyReceipt(receipt, await LoadPreviewSettingsAsync(cancellationToken));
        }
    }

    public async Task LoadLatestAsync(CancellationToken cancellationToken = default)
    {
        if (_receiptQueryService is null)
        {
            return;
        }

        var latest = await _receiptQueryService.GetLatestReceiptAsync(cancellationToken);
        if (latest is not null)
        {
            ApplyReceipt(latest, await LoadPreviewSettingsAsync(cancellationToken));
        }
    }

    public void LoadFromOrder(LocalOrder order)
    {
        ApplyReceipt(ReceiptQueryService.CreateReceipt(order), ReceiptPrinterSettings.Default);
    }

    public async Task LoadFromOrderAsync(LocalOrder order, CancellationToken cancellationToken = default)
    {
        ApplyReceipt(
            ReceiptQueryService.CreateReceipt(order),
            await LoadPreviewSettingsAsync(cancellationToken));
    }

    private void ApplyReceipt(ReceiptDetails receipt, ReceiptPrinterSettings settings)
    {
        // 换了一张单：上一张单「二维码生成失败」的提示不再适用。
        IsReceiptQrFailed = false;
        TransactionId = receipt.OrderGuid;
        TotalAmountPaid = receipt.ActualAmount;
        SoldAt = receipt.SoldAt;
        StoreCode = receipt.StoreCode;
        DeviceCode = receipt.DeviceCode;
        CashierName = receipt.CashierName;
        TenderedAmount = receipt.TenderedAmount;
        ChangeAmount = receipt.ChangeAmount;
        IsCashChangeVisible = ShouldShowCashChange(receipt);
        CardPaymentSummary = GetCardPaymentSummary(receipt);
        IsCardPaymentSummaryVisible = !string.IsNullOrWhiteSpace(CardPaymentSummary);

        ReceiptLines.ReplaceWith(receipt.Lines);
        Payments.ReplaceWith(receipt.Payments);
        ReceiptPreviewRows.ReplaceWith(BuildPreviewRows(receipt, settings));

        OnPropertyChanged(nameof(TransactionIdDisplay));
        OnPropertyChanged(nameof(TotalAmountPaidDisplay));
        OnPropertyChanged(nameof(SoldAtDisplay));
        OnPropertyChanged(nameof(Subtotal));
        OnPropertyChanged(nameof(DiscountTotal));
        OnPropertyChanged(nameof(TenderedAmountDisplay));
        OnPropertyChanged(nameof(ChangeAmountDisplay));
        CardSummary = PaymentSuccessCardSummary.Create(receipt);
        PrintReceiptCommand.NotifyCanExecuteChanged();
    }

    private async Task<ReceiptPrinterSettings> LoadPreviewSettingsAsync(CancellationToken cancellationToken)
    {
        if (_receiptPrinterSettingsStore is null)
        {
            return ReceiptPrinterSettings.Default;
        }

        try
        {
            return await _receiptPrinterSettingsStore.LoadAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return ReceiptPrinterSettings.Default;
        }
    }

    private IReadOnlyList<ReceiptPreviewRow> BuildPreviewRows(ReceiptDetails receipt, ReceiptPrinterSettings settings)
    {
        try
        {
            return AddCashChangePreviewRows(_receiptTextFormatter.Build(receipt, settings, receipt.SoldAt).PreviewRows, receipt);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            try
            {
                return AddCashChangePreviewRows(new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt).PreviewRows, receipt);
            }
            catch (Exception fallbackEx) when (fallbackEx is not OperationCanceledException)
            {
                return [];
            }
        }
    }

    private static bool ShouldShowCashChange(ReceiptDetails receipt)
    {
        // 旧订单没有持久化找零字段时不推测，避免历史交易显示错误找零。
        return receipt.ActualAmount > 0m &&
            receipt.ChangeAmount is not null &&
            receipt.Payments.Any(payment => payment.Method == PaymentMethodKind.Cash);
    }

    private static string? GetCardPaymentSummary(ReceiptDetails receipt)
    {
        // 成功页只展示已经脱敏的本地卡交易摘要，不从原始 Square 响应推导任何敏感字段。
        return receipt.Payments
            .Where(payment => payment.Method == PaymentMethodKind.Card)
            .Select(payment => payment.CardSummary)
            .FirstOrDefault(summary => !string.IsNullOrWhiteSpace(summary))?
            .Trim();
    }

    private static IReadOnlyList<ReceiptPreviewRow> AddCashChangePreviewRows(
        IReadOnlyList<ReceiptPreviewRow> rows,
        ReceiptDetails receipt)
    {
        if (!ShouldShowCashChange(receipt))
        {
            return rows;
        }

        var previewRows = rows.ToList();
        previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Separator, new string('-', 42)));
        // 这里只增强成功页预览，不写入 ReceiptTextFormatter，因此不会改变实际打印小票。
        previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Text, FitPreviewColumns("Tendered", FormatMoney(receipt.TenderedAmount ?? 0m)), ReceiptPrintAlignment.Left, true));
        previewRows.Add(new ReceiptPreviewRow(ReceiptPreviewRowKind.Text, FitPreviewColumns("Change", FormatMoney(receipt.ChangeAmount ?? 0m)), ReceiptPrintAlignment.Left, true));
        return previewRows;
    }

    private static string FormatMoney(decimal amount)
    {
        return string.Create(CultureInfo.InvariantCulture, $"${amount:0.00}");
    }

    private static string FitPreviewColumns(string left, string right)
    {
        const int lineWidth = 42;
        left = left.Length > 24 ? left[..24] : left;
        right = right.Length > 16 ? right[..16] : right;
        return left + new string(' ', Math.Max(1, lineWidth - left.Length - right.Length)) + right;
    }
}
