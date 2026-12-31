using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 充气预定在收银端的总入口：两个入口按钮、页面之间怎么走、到点提醒。
/// 每秒的节拍和所有事件都在这里收，再分给提醒和当前打开的页面。除 <see cref="Start"/> 注册的回调外，只在界面线程上访问。
/// </summary>
public sealed partial class BalloonBookingsViewModel : ObservableObject, IDisposable
{
    private static readonly TimeSpan TickInterval = TimeSpan.FromSeconds(1);

    private readonly BalloonBookingUiContext _context;
    private readonly ILocalizationService _localization;
    private readonly IRawScannerService? _rawScanner;
    private readonly Action<Action> _runOnUi;
    private IBalloonBookingNavigation? _navigation;
    private PaymentSuccessViewModel? _sale;
    private IDisposable? _timer;
    private long _lastMinute = -1;
    private bool _isLoading;
    private bool _isDisposed;

    // 刚收完的那一单里有充气商品时才有值。
    private BalloonBookingOrder? _saleOrder;

    // 退货页上查到的那张单，以及服务器上它还没充的预定。
    private Guid? _returnOrderGuid;
    private BalloonBookingDto? _returnBooking;

    /// <summary>特殊商品页页头的「充气预定」按钮；开关关着时不出现。</summary>
    [ObservableProperty]
    private bool _isEntryVisible;

    /// <summary>按钮右上角的红点：今天还没充的个数，没有时是空串。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasTodayPending))]
    private string _todayPendingText = string.Empty;

    [ObservableProperty]
    private string _entryAccessibleText = string.Empty;

    /// <summary>付款完成卡片上那一行；这一单没有充气商品时不出现。</summary>
    [ObservableProperty]
    private bool _isSaleEntryVisible;

    [ObservableProperty]
    private bool _isSaleBooked;

    [ObservableProperty]
    private string _saleMessageText = string.Empty;

    [ObservableProperty]
    private string _saleButtonText = string.Empty;

    /// <summary>退货页上的一句提醒：查到的那张单还有没充的预定；没有时是空串。只提醒，不拦退货。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasReturnNotice))]
    private string _returnNoticeText = string.Empty;

    public BalloonBookingsViewModel(
        IBalloonBookingService service,
        IBalloonBookingOrderService orders,
        IBalloonBookingPrintService printer,
        IScreenMessageShellState shell,
        ILocalizationService localization,
        IUserFeedbackService feedback,
        FloatingBoardCoordinator boards,
        IRawScannerService? rawScanner = null,
        IUiTimerFactory? timers = null,
        TimeProvider? timeProvider = null,
        Action<Action>? runOnUi = null)
    {
        _localization = localization;
        _rawScanner = rawScanner;
        _runOnUi = runOnUi ?? (static action => action());
        _context = new BalloonBookingUiContext(
            service,
            orders,
            printer,
            shell,
            new BalloonBookingText(localization),
            feedback,
            timeProvider ?? TimeProvider.System,
            timers ?? new DispatcherUiTimerFactory());
        // 没人登录时登录框盖在上面，谈不上「正在登记」：照常弹大卡片。
        Reminder = new BalloonReminderViewModel(_context, boards, () => IsEditing && _context.Cashier is not null);
        OpenListCommand = new RelayCommand(() => ShowList(ShowSpecialProducts));
        SaleEntryCommand = new RelayCommand(OpenSaleEntry);

        service.Changed += OnServiceChanged;
        shell.ActivityChanged += OnShellActivityChanged;
        localization.CultureChanged += OnCultureChanged;
        _rawScanner?.Subscribe(BalloonBookingOrderPickerViewModel.PageId, OnRawBarcodeScanned);
        RefreshEntries();
    }

    /// <summary>到点提醒的弹窗和提示条。</summary>
    public BalloonReminderViewModel Reminder { get; }

    /// <summary>特殊商品页的入口：打开全店的预定列表。</summary>
    public IRelayCommand OpenListCommand { get; }

    /// <summary>付款完成卡片上的「充气预定」或「查看预定」。</summary>
    public IRelayCommand SaleEntryCommand { get; }

    public bool HasTodayPending => TodayPendingText.Length > 0;

    public bool HasReturnNotice => ReturnNoticeText.Length > 0;

    /// <summary>最近一次读取刚收完的那一单；测试用它等待。</summary>
    internal Task PendingSaleLoad { get; private set; } = Task.CompletedTask;

    /// <summary>最近一次查退货那张单的预定；测试用它等待。</summary>
    internal Task PendingReturnLookup { get; private set; } = Task.CompletedTask;

    private IBalloonBookingService Service => _context.Service;

    private BalloonBookingText Text => _context.Text;

    /// <summary>正在登记，或开着「改时间 / 取消」面板：到点只出提示条，不把正在填的内容盖住。</summary>
    private bool IsEditing => _navigation?.CurrentScreen switch
    {
        BalloonBookingRegisterViewModel => true,
        BalloonBookingListViewModel list => list.Action is not null,
        _ => false
    };

    /// <summary>接上主界面：导航，以及付款完成卡片。</summary>
    internal void Attach(IBalloonBookingNavigation navigation, PaymentSuccessViewModel sale)
    {
        _navigation = navigation;
        _sale = sale;
        sale.BalloonBookings = this;
        sale.PropertyChanged += OnSalePropertyChanged;
        LoadSale();
    }

    /// <summary>启动每秒的节拍。必须在界面线程上调用；单元测试直接调 <see cref="Tick"/>。</summary>
    public void Start()
    {
        if (!_isDisposed)
        {
            _timer ??= _context.Timers.Start(TickInterval, () => Guard(Tick));
        }
    }

    internal void Tick()
    {
        LoadBookings();
        Reminder.Tick();
        WatchReturnOrder();
        // 「还有几分钟」、能选的时间、今天的个数，一分钟变一次。
        var minute = _context.Now.ToUnixTimeSeconds() / 60;
        if (minute != _lastMinute)
        {
            _lastMinute = minute;
            RefreshEntries();
            RefreshPage();
        }
    }

    public void Dispose()
    {
        if (_isDisposed)
        {
            return;
        }

        _isDisposed = true;
        _timer?.Dispose();
        Service.Changed -= OnServiceChanged;
        _context.Shell.ActivityChanged -= OnShellActivityChanged;
        _localization.CultureChanged -= OnCultureChanged;
        _rawScanner?.Unsubscribe(BalloonBookingOrderPickerViewModel.PageId);
        if (_sale is not null)
        {
            _sale.PropertyChanged -= OnSalePropertyChanged;
        }

        Reminder.Detach();
    }

    // —— 事件 ——

    private void OnServiceChanged(object? sender, EventArgs e) => RunOnUi(() =>
    {
        if (_saleOrder is null)
        {
            // 充气商品清单可能刚拿到，重新看一眼刚收完的那一单。
            LoadSale();
        }

        RefreshEntries();
        Reminder.Tick();
        if (!Service.IsEnabled && _navigation?.CurrentScreen is IBalloonBookingPage)
        {
            // 总部把开关关了：正开着的页面不能再用。
            _navigation.ShowPos();
            return;
        }

        RefreshPage();
    });

    // 扫了第一件商品：弹窗马上让出屏幕，不等下一秒。
    private void OnShellActivityChanged(object? sender, EventArgs e) => RunOnUi(Reminder.Tick);

    private void OnCultureChanged(object? sender, EventArgs e) => RunOnUi(() =>
    {
        RefreshEntries();
        Reminder.Refresh();
        RefreshPage();
    });

    private void OnRawBarcodeScanned(RawBarcodeScannedEventArgs args)
    {
        if (_navigation?.CurrentScreen is BalloonBookingOrderPickerViewModel picker)
        {
            picker.ProcessScannerBarcode(args.Barcode, args.DevicePath, "raw");
        }
    }

    private void OnSalePropertyChanged(object? sender, System.ComponentModel.PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(PaymentSuccessViewModel.TransactionId))
        {
            LoadSale();
        }
    }

    private void RunOnUi(Action action) => _runOnUi(() => Guard(action));

    // 定时器、购物车事件和跨线程回调里的异常不能往外抛：轻则打断扫码，重则让整个收银程序退出。记日志，下一秒再来。
    private void Guard(Action action)
    {
        if (_isDisposed)
        {
            return;
        }

        try
        {
            action();
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("ui-update", Guid.Empty, ex);
        }
    }

    private void RefreshPage() => (_navigation?.CurrentScreen as IBalloonBookingPage)?.Refresh();

    // 设备认证好、换了门店时才真的去读库，平时只比一下门店编号。
    private async void LoadBookings()
    {
        if (_isLoading)
        {
            return;
        }

        _isLoading = true;
        try
        {
            await Service.LoadAsync();
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("load", Guid.Empty, ex);
        }
        finally
        {
            _isLoading = false;
        }
    }

    // —— 入口按钮 ——

    private void RefreshEntries()
    {
        IsEntryVisible = Service.IsEnabled;
        var snapshot = Service.Snapshot;
        var today = BalloonBookingTime.DateOf(_context.Now, snapshot.TimeZoneId);
        // 昨天以前没处理的也算今天的活。
        var count = snapshot.Records.Count(record =>
            record.Booking.Status == BalloonBookingStatuses.Pending &&
            BalloonBookingTime.DateOf(record.Booking.PickupAtUtc, snapshot.TimeZoneId) <= today);
        TodayPendingText = count switch { 0 => string.Empty, > 99 => "99+", _ => count.ToString() };
        EntryAccessibleText = count > 0
            ? $"{Text.T("special.button")}, {Text.F("special.today", count)}"
            : Text.T("special.button");
        RefreshSaleEntry();
    }

    private void RefreshSaleEntry()
    {
        if (!Service.IsEnabled || _saleOrder is not { } order || order.OrderGuid != _sale?.TransactionId)
        {
            IsSaleEntryVisible = false;
            return;
        }

        var booking = Service.FindByOrder(order.OrderGuid)?.Booking;
        IsSaleBooked = booking is not null;
        SaleButtonText = Text.T(booking is null ? "entry.book" : "entry.view");
        SaleMessageText = booking is null
            ? Text.F("entry.question", BalloonBookingItems.FormatQuantity(InflationQuantity(order)))
            : Text.F(
                "entry.booked",
                BalloonBookingTime.FormatDayClock(booking.PickupAtUtc, _context.Now, booking.TimeZoneId, Text.IsChinese),
                booking.CustomerName);
        IsSaleEntryVisible = true;
    }

    private decimal InflationQuantity(BalloonBookingOrder order) =>
        BalloonBookingItems.Quantity(order.Items.Where(item => Service.IsInflationItem(item.ProductCode)));

    private void LoadSale() => PendingSaleLoad = LoadSaleAsync();

    private async Task LoadSaleAsync()
    {
        _saleOrder = null;
        if (Service.IsEnabled && _sale?.TransactionId is { } orderGuid)
        {
            try
            {
                var order = await _context.Orders.LoadOrderAsync(orderGuid);
                if (_sale?.TransactionId != orderGuid)
                {
                    // 读的过程中又收完了一单。
                    return;
                }

                _saleOrder = order is not null && InflationQuantity(order) > 0m ? order : null;
            }
            catch (Exception ex)
            {
                // 读不到订单就不出按钮，不影响收款；仍可从「充气预定」里扫小票登记。
                BalloonBookingUiContext.Report("load-completed-order", orderGuid, ex);
            }
        }

        RefreshSaleEntry();
    }

    // —— 退货提醒 ——

    // 每秒看一眼退货页查到了哪张单：退货页自己不用知道有充气预定这回事。
    private void WatchReturnOrder()
    {
        var orderGuid = Service.IsEnabled && _navigation?.CurrentScreen is ReceiptReturnsViewModel returns
            ? returns.OrderLines.FirstOrDefault()?.OrderGuid
            : null;
        if (orderGuid != _returnOrderGuid)
        {
            _returnOrderGuid = orderGuid;
            _returnBooking = null;
            // 本机只有过点的和 48 小时内的，更远的要问服务器。
            PendingReturnLookup = orderGuid is { } guid && Service.FindByOrder(guid) is null
                ? FindReturnBookingAsync(guid)
                : Task.CompletedTask;
        }

        RefreshReturnNotice();
    }

    private async Task FindReturnBookingAsync(Guid orderGuid)
    {
        try
        {
            var result = await Service.SearchAsync(
                new BalloonBookingSearchRequest(BalloonBookingStatuses.Pending, OrderGuid: orderGuid, Limit: 1));
            if (_returnOrderGuid == orderGuid)
            {
                _returnBooking = result.Bookings.FirstOrDefault(booking => booking.OrderGuid == orderGuid);
                RefreshReturnNotice();
            }
        }
        catch (Exception ex)
        {
            // 断网时查不到就不提醒，不影响退货。
            BalloonBookingUiContext.Report("find-return-booking", orderGuid, ex);
        }
    }

    private void RefreshReturnNotice()
    {
        var known = Service.Snapshot.Records
            .Select(record => record.Booking)
            .Where(booking => booking.OrderGuid == _returnOrderGuid)
            .ToList();
        // 本机有记录的以本机为准：刚取消、还没传上去的，服务器仍当它待充气。
        var pending = known.FirstOrDefault(booking => booking.Status == BalloonBookingStatuses.Pending) ??
            (known.Any(booking => booking.BookingGuid == _returnBooking?.BookingGuid) ? null : _returnBooking);
        ReturnNoticeText = pending is null
            ? string.Empty
            : Text.F(
                "return.notice",
                BalloonBookingTime.FormatDayClock(pending.PickupAtUtc, _context.Now, pending.TimeZoneId, Text.IsChinese),
                pending.CustomerName);
    }

    // —— 页面之间怎么走 ——

    private void OpenSaleEntry()
    {
        if (_saleOrder is not { } order || _navigation is not { } navigation)
        {
            return;
        }

        if (Service.FindByOrder(order.OrderGuid)?.Booking is { } booking)
        {
            ShowList(navigation.ShowPos, booking.BookingGuid);
        }
        else
        {
            // 从付款完成进来的，登记完回到那张卡片，接着收下一单。
            ShowRegister(order, back: navigation.ShowPos, done: _ => navigation.ShowPos());
        }
    }

    private void ShowSpecialProducts() => _navigation?.ShowSpecialProducts();

    /// <param name="back">从哪里进来的就回哪里。</param>
    private void ShowList(Action back, Guid? selectedGuid = null)
    {
        if (Service.IsEnabled)
        {
            _navigation?.Show(new BalloonBookingListViewModel(_context, selectedGuid, back, () => ShowPicker(back)));
        }
    }

    private void ShowPicker(Action backFromList)
    {
        BalloonBookingOrderPickerViewModel? picker = null;
        picker = new BalloonBookingOrderPickerViewModel(
            _context,
            back: () => ShowList(backFromList),
            pick: order =>
            {
                // 扫小票要等查询结果：这期间已经离开这一页的，就不再跳转。
                if (ReferenceEquals(_navigation?.CurrentScreen, picker))
                {
                    ShowRegister(
                        order,
                        back: () => ShowPicker(backFromList),
                        done: booking => ShowList(backFromList, booking.BookingGuid));
                }
            });
        _navigation?.Show(picker);
    }

    private void ShowRegister(BalloonBookingOrder order, Action back, Action<BalloonBookingDto> done)
    {
        BalloonBookingRegisterViewModel? page = null;
        page = new BalloonBookingRegisterViewModel(
            _context,
            order,
            back,
            booking =>
            {
                // 保存和打印期间页面可能已经被切走（例如开关被关掉）：不把人再拉回来。
                if (ReferenceEquals(_navigation?.CurrentScreen, page))
                {
                    done(booking);
                }
            });
        _navigation?.Show(page);
    }
}
