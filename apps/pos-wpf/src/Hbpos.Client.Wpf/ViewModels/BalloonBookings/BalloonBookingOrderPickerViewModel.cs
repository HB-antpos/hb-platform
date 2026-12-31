using BlazorApp.Shared.Security;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

public sealed partial class BalloonOrderRow : ObservableObject
{
    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(PickCommand))]
    private bool _isBooked;

    [ObservableProperty]
    private string _itemsText = string.Empty;

    [ObservableProperty]
    private string _timeText = string.Empty;

    internal BalloonOrderRow(BalloonBookingOrder order, Action<BalloonBookingOrder> pick)
    {
        Order = order;
        AmountText = BalloonBookingText.Money(order.Total);
        PickCommand = new RelayCommand(() => pick(order), () => !IsBooked);
    }

    internal BalloonBookingOrder Order { get; }

    public string OrderNo => Order.OrderNo;

    public string AmountText { get; }

    public IRelayCommand PickCommand { get; }
}

/// <summary>给哪一单登记预定：扫顾客小票，或从这台今天的订单里选一张。</summary>
public sealed partial class BalloonBookingOrderPickerViewModel : ObservableObject, IBalloonBookingPage, IScannerInputTarget
{
    public const string PageId = "BalloonBookingOrderPicker";

    private readonly BalloonBookingUiContext _context;
    private readonly Action<BalloonBookingOrder> _pick;
    private int _lookupId;

    [ObservableProperty]
    private IReadOnlyList<BalloonOrderRow> _orders = [];

    [ObservableProperty]
    private bool _isSearching;

    [ObservableProperty]
    private string _scanText = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasMessage))]
    private string _messageText = string.Empty;

    /// <summary>正在读取，或这台今天没卖过充气商品；有订单时是空串。</summary>
    [ObservableProperty]
    private string _emptyText = string.Empty;

    private bool _isLoaded;

    internal BalloonBookingOrderPickerViewModel(
        BalloonBookingUiContext context,
        Action back,
        Action<BalloonBookingOrder> pick)
    {
        _context = context;
        _pick = pick;
        BackCommand = new RelayCommand(back);
        Refresh();
        PendingLoad = LoadAsync();
    }

    public string ScannerPageId => PageId;

    public IRelayCommand BackCommand { get; }

    public bool HasMessage => MessageText.Length > 0;

    /// <summary>读取今天的订单；测试用它等待。</summary>
    internal Task PendingLoad { get; }

    internal Task PendingLookup { get; private set; } = Task.CompletedTask;

    private BalloonBookingText Text => _context.Text;

    public void Refresh()
    {
        ScanText = Text.T(IsSearching ? "picker.scanning" : "picker.scan");
        EmptyText = !_isLoaded ? Text.T("picker.loading") : Orders.Count == 0 ? Text.T("picker.empty") : string.Empty;
        foreach (var row in Orders)
        {
            var (inflation, _) = BalloonBookingItems.Split(row.Order.Items, _context.Service.IsInflationItem);
            row.ItemsText = Text.Items(inflation);
            row.TimeText = BalloonBookingTime.FormatClock(row.Order.SoldAt, _context.TimeZoneId);
            // 别的收银机刚登记的也要马上置灰。
            row.IsBooked = _context.Service.FindByOrder(row.Order.OrderGuid) is not null;
        }
    }

    public bool ProcessScannerBarcode(string barcode, string devicePath, string source)
    {
        var code = barcode.Trim();
        // 紧急登录令牌不能拿去查订单，也不写进日志。
        if (code.Length > 0 && !EmergencyLoginTokenCodec.HasSupportedPrefix(code))
        {
            PendingLookup = LookupAsync(code);
        }

        return true;
    }

    private async Task LoadAsync()
    {
        IReadOnlyList<BalloonBookingOrder> orders = [];
        try
        {
            orders = await _context.Orders.ListTodayOrdersAsync();
        }
        catch (Exception ex)
        {
            // 读不出来仍然可以扫小票。
            BalloonBookingUiContext.Report("list-today-orders", Guid.Empty, ex);
        }

        _isLoaded = true;
        Orders = orders.Select(order => new BalloonOrderRow(order, _pick)).ToList();
        Refresh();
    }

    private async Task LookupAsync(string code)
    {
        // 连扫两张时只认最后一张。
        var lookupId = ++_lookupId;
        IsSearching = true;
        MessageText = string.Empty;
        Refresh();
        var result = new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound);
        try
        {
            result = await _context.Orders.FindByReceiptCodeAsync(code);
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("find-receipt", Guid.Empty, ex);
        }

        if (lookupId != _lookupId)
        {
            return;
        }

        IsSearching = false;
        Refresh();
        if (result is not { Status: BalloonBookingOrderLookupStatus.Found, Order: { } order })
        {
            MessageText = Text.T(result.Status == BalloonBookingOrderLookupStatus.Offline ? "picker.offline" : "picker.notFound");
            _context.Feedback.Play(UserFeedbackCue.ScanNoMatch);
            return;
        }

        if (_context.Service.FindByOrder(order.OrderGuid) is { } booked)
        {
            MessageText = Text.AlreadyBooked(booked.Booking, _context.Now);
            _context.Feedback.Play(UserFeedbackCue.ScanNoMatch);
            return;
        }

        _context.Feedback.Play(UserFeedbackCue.ScanAdded);
        _pick(order);
    }
}
