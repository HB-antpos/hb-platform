using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 充气提醒的界面状态：大弹窗（<c>BalloonReminderOverlay</c>）和底部提示条（<c>BalloonReminderStrip</c>）共用。
/// 什么时候弹由 <see cref="BalloonReminderBoard"/> 决定；这里负责采样「在不在收银」、让位给收银屏消息，
/// 以及把结果变成绑定属性。所有成员只在界面线程上访问。
/// </summary>
public sealed partial class BalloonReminderViewModel : ObservableObject
{
    private readonly BalloonBookingUiContext _context;
    private readonly FloatingBoardCoordinator _boards;
    private readonly Func<bool> _isEditing;
    private readonly BalloonReminderBoard _board = new();
    private Guid? _shownGuid;

    [ObservableProperty]
    private bool _isCardVisible;

    [ObservableProperty]
    private bool _isStripVisible;

    /// <summary>弹窗上正显示着「延后 / 取消 / 改时间」面板；为 null 时显示提醒本身。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsReminderVisible))]
    private BalloonBookingActionViewModel? _action;

    /// <summary>刚收完的那一单：弹窗会盖住找零，所以放在最上面照样显示。</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasCompletedSale))]
    private PaymentSuccessViewModel? _completedSale;

    [ObservableProperty]
    private bool _isOverdue;

    [ObservableProperty]
    private string _titleText = string.Empty;

    [ObservableProperty]
    private string _subtitleText = string.Empty;

    [ObservableProperty]
    private bool _hasQueue;

    [ObservableProperty]
    private string _positionText = string.Empty;

    [ObservableProperty]
    private string _pickupClockText = string.Empty;

    [ObservableProperty]
    private string _pickupDayText = string.Empty;

    [ObservableProperty]
    private string _nameText = string.Empty;

    [ObservableProperty]
    private string _phoneText = string.Empty;

    [ObservableProperty]
    private string _noteText = string.Empty;

    [ObservableProperty]
    private string _bookedByText = string.Empty;

    [ObservableProperty]
    private string _itemsTitleText = string.Empty;

    [ObservableProperty]
    private IReadOnlyList<BalloonItemLine> _items = [];

    [ObservableProperty]
    private string _cashierText = string.Empty;

    [ObservableProperty]
    private string _deviceText = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    private string _errorText = string.Empty;

    // —— 提示条 ——

    /// <summary>提示条正在说「被别的收银机先处理了」，不是到点提醒。</summary>
    [ObservableProperty]
    private bool _isNotice;

    [ObservableProperty]
    private string _stripTitleText = string.Empty;

    [ObservableProperty]
    private string _stripWhoText = string.Empty;

    [ObservableProperty]
    private string _stripBodyText = string.Empty;

    [ObservableProperty]
    private string _stripStatusText = string.Empty;

    [ObservableProperty]
    private string _stripActionText = string.Empty;

    [ObservableProperty]
    private bool _isStripUrgent;

    internal BalloonReminderViewModel(
        BalloonBookingUiContext context,
        FloatingBoardCoordinator boards,
        Func<bool> isEditing)
    {
        _context = context;
        _boards = boards;
        _isEditing = isEditing;
        Done = new HoldToConfirmViewModel(context, "reminder.done", () => PendingWork = CompleteAsync());
        CheckoutFirstCommand = new RelayCommand(CheckoutFirst, () => !Done.IsBusy);
        CancelBookingCommand = new RelayCommand(() => OpenAction(BalloonBookingActionPanel.Cancel), () => !Done.IsBusy);
        SnoozeCommand = new RelayCommand(() => OpenAction(BalloonBookingActionPanel.Snooze), () => !Done.IsBusy);
        PreviousCommand = new RelayCommand(() => Move(-1), () => CanMove(-1));
        NextCommand = new RelayCommand(() => Move(1), () => CanMove(1));
        StripCommand = new RelayCommand(PressStrip);
        _boards.Changed += OnBoardChanged;
    }

    /// <summary>「已充好（按住 2 秒）」。</summary>
    public HoldToConfirmViewModel Done { get; }

    public IRelayCommand CheckoutFirstCommand { get; }

    public IRelayCommand CancelBookingCommand { get; }

    public IRelayCommand SnoozeCommand { get; }

    public IRelayCommand PreviousCommand { get; }

    public IRelayCommand NextCommand { get; }

    /// <summary>点提示条：到点提醒就打开弹窗；「被别人先处理了」就收掉。</summary>
    public IRelayCommand StripCommand { get; }

    public bool IsReminderVisible => Action is null;

    public bool HasCompletedSale => CompletedSale is not null;

    public bool HasError => ErrorText.Length > 0;

    /// <summary>最近一次「已充好」；测试用它等待保存结束。</summary>
    internal Task PendingWork { get; private set; } = Task.CompletedTask;

    private BalloonBookingText Text => _context.Text;

    /// <summary>每秒一次，另外在购物车变化、预定变化时立刻推进。</summary>
    internal void Tick()
    {
        if (!_context.Service.IsEnabled)
        {
            _board.Reset();
            Action = null;
            Refresh();
            return;
        }

        var now = _context.Now;
        var due = BalloonReminderBoard.Due(_context.Service.Snapshot.Records, now);
        // 没有到点的就不去读收银状态：平时一天里绝大多数时间都是这样。
        var isBusy = due.Count > 0 && (_context.Shell.IsSelling || _isEditing());
        if (_board.Tick(due, isBusy, now))
        {
            // 和收银屏消息同一个提示音。
            _context.Feedback.Play(UserFeedbackCue.Download);
        }

        Refresh();
    }

    internal void Detach() => _boards.Changed -= OnBoardChanged;

    internal void Refresh()
    {
        var snapshot = _context.Service.Snapshot;
        var selected = _board.SelectedGuid is { } guid ? Find(snapshot, guid) : null;
        if (_shownGuid != selected?.BookingGuid)
        {
            // 换了一个预定：按住进度和失败提示都从头开始。
            _shownGuid = selected?.BookingGuid;
            Done.CancelHold();
            ErrorText = string.Empty;
        }

        RefreshAction(snapshot);
        var notice = _context.Service.IsEnabled ? snapshot.Notice : null;
        var showCard = Action is not null || (_board.Form == BalloonReminderForm.Card && selected is not null);
        var showStrip = !showCard && (notice is not null || (_board.Form == BalloonReminderForm.Strip && selected is not null));
        // 收银屏消息正开着大卡片时先不出来，等它处理完。
        var isAllowed = _boards.Request(
            FloatingBoardOwner.BalloonBooking,
            showCard ? FloatingBoardForm.Card : showStrip ? FloatingBoardForm.Strip : FloatingBoardForm.None);

        // 先填内容再显示，弹出来的那一刻就是对的。
        if (selected is not null)
        {
            RefreshReminder(selected);
        }

        if (showStrip)
        {
            RefreshStrip(selected, notice);
        }

        CompletedSale = showCard ? _context.Shell.CompletedSale : null;
        IsCardVisible = showCard && isAllowed;
        IsStripVisible = showStrip && isAllowed;
        if (!IsCardVisible || Action is not null)
        {
            Done.CancelHold();
        }

        RefreshCommands();
    }

    private static BalloonBookingDto? Find(BalloonBookingSnapshot snapshot, Guid bookingGuid) =>
        snapshot.Records.FirstOrDefault(record => record.Booking.BookingGuid == bookingGuid)?.Booking;

    private void OnBoardChanged(FloatingBoardOwner owner)
    {
        if (owner != FloatingBoardOwner.BalloonBooking)
        {
            Refresh();
        }
    }

    // 面板单独记着：改完取货时间那个预定就不再到点了，但还要等打印结果。
    private void RefreshAction(BalloonBookingSnapshot snapshot)
    {
        if (Action is not { } action)
        {
            return;
        }

        var latest = Find(snapshot, action.Booking.BookingGuid);
        var booking = latest is not null && latest.Revision >= action.Booking.Revision ? latest : action.Booking;
        var isStillDue = _board.Reminders.Any(reminder => reminder.BookingGuid == booking.BookingGuid);
        // 别的收银机已经处理掉了；或者开始扫下一位顾客的商品，弹窗要让出屏幕。
        if (booking.Status != BalloonBookingStatuses.Pending ||
            (_board.Form == BalloonReminderForm.Strip && isStillDue))
        {
            Action = null;
            return;
        }

        action.Update(booking);
    }

    private void RefreshReminder(BalloonBookingDto booking)
    {
        var now = _context.Now;
        var zone = booking.TimeZoneId;
        var chinese = Text.IsChinese;
        var (state, isOverdue) = Text.PickupState(booking.PickupAtUtc, now);
        IsOverdue = isOverdue;
        TitleText = Text.F("reminder.title", state);
        SubtitleText = Text.T(isOverdue ? "reminder.overdueHint" : "reminder.hint");
        PickupClockText = BalloonBookingTime.FormatClock(booking.PickupAtUtc, zone);
        PickupDayText = Text.F("reminder.pickupDay", BalloonBookingTime.FormatDay(booking.PickupAtUtc, now, zone, chinese));
        NameText = booking.CustomerName;
        PhoneText = BalloonBookingForm.FormatPhone(booking.CustomerPhone);
        NoteText = booking.Note ?? string.Empty;
        BookedByText = Text.F(
            "reminder.bookedBy",
            booking.OrderNo,
            BalloonBookingTime.FormatDateClock(booking.CreatedAtUtc, zone, chinese),
            booking.CreatedByCashierName);
        var lines = BalloonBookingText.Lines(booking.Items, _context.Service.IsInflationItem);
        if (!lines.SequenceEqual(Items))
        {
            Items = lines;
        }

        ItemsTitleText = Text.F("reminder.items", FormatInflationQuantity(booking));
        CashierText = _context.Cashier?.Name ?? string.Empty;
        DeviceText = _context.Shell.DeviceCode;
        var reminders = _board.Reminders;
        HasQueue = reminders.Count > 1;
        PositionText = Text.F("reminder.position", SelectedIndex + 1, reminders.Count);
        Done.RefreshText();
    }

    private void RefreshStrip(BalloonBookingDto? selected, BalloonBookingNotice? notice)
    {
        IsNotice = notice is not null;
        if (notice is not null)
        {
            StripTitleText = Text.T("title");
            StripWhoText = string.Empty;
            StripBodyText = NoticeText(notice);
            StripStatusText = string.Empty;
            StripActionText = Text.T("notice.dismiss");
            IsStripUrgent = false;
            return;
        }

        if (selected is null)
        {
            return;
        }

        var (state, isOverdue) = Text.PickupState(selected.PickupAtUtc, _context.Now);
        var (inflation, _) = BalloonBookingItems.Split(selected.Items, _context.Service.IsInflationItem);
        var count = _board.Reminders.Count;
        StripTitleText = count > 1 ? $"{Text.T("title")} ({count})" : Text.T("title");
        StripWhoText = BalloonBookingText.Joined(
            selected.CustomerName,
            BalloonBookingTime.FormatClock(selected.PickupAtUtc, selected.TimeZoneId));
        StripBodyText = Text.F("strip.items", state, FormatInflationQuantity(selected), Text.Items(inflation));
        StripStatusText = _board.ReopensAfterSale ? Text.T("strip.opensAfter") : string.Empty;
        StripActionText = Text.T("strip.open");
        IsStripUrgent = isOverdue;
    }

    private string NoticeText(BalloonBookingNotice notice)
    {
        var name = notice.Booking?.CustomerName ?? string.Empty;
        return notice.Kind switch
        {
            BalloonBookingNoticeKind.Conflict => Text.F("notice.conflict", name, notice.Booking?.UpdatedByDeviceCode ?? string.Empty),
            BalloonBookingNoticeKind.OrderAlreadyBooked => Text.T("notice.order-already-booked"),
            BalloonBookingNoticeKind.NotFound => Text.T("notice.not-found"),
            _ => Text.F("notice.rejected", name)
        };
    }

    private string FormatInflationQuantity(BalloonBookingDto booking)
    {
        var (inflation, _) = BalloonBookingItems.Split(booking.Items, _context.Service.IsInflationItem);
        return BalloonBookingItems.FormatQuantity(BalloonBookingItems.Quantity(inflation));
    }

    private void RefreshCommands()
    {
        CheckoutFirstCommand.NotifyCanExecuteChanged();
        CancelBookingCommand.NotifyCanExecuteChanged();
        SnoozeCommand.NotifyCanExecuteChanged();
        PreviousCommand.NotifyCanExecuteChanged();
        NextCommand.NotifyCanExecuteChanged();
    }

    // —— 操作 ——

    private int SelectedIndex
    {
        get
        {
            var reminders = _board.Reminders;
            for (var index = 0; index < reminders.Count; index++)
            {
                if (reminders[index].BookingGuid == _board.SelectedGuid)
                {
                    return index;
                }
            }

            return 0;
        }
    }

    private bool CanMove(int delta)
    {
        var target = SelectedIndex + delta;
        return !Done.IsBusy && target >= 0 && target < _board.Reminders.Count;
    }

    private void Move(int delta)
    {
        if (CanMove(delta))
        {
            _board.Select(_board.Reminders[SelectedIndex + delta].BookingGuid);
            Refresh();
        }
    }

    private void CheckoutFirst()
    {
        _board.CheckoutFirst(_context.Now);
        Refresh();
    }

    private void PressStrip()
    {
        if (IsNotice)
        {
            _context.Service.DismissNotice();
        }
        else
        {
            _board.OpenFromStrip();
        }

        Refresh();
    }

    private void OpenAction(BalloonBookingActionPanel panel)
    {
        if (_board.SelectedGuid is { } guid && Find(_context.Service.Snapshot, guid) is { } booking)
        {
            Action = new BalloonBookingActionViewModel(_context, booking, panel, CloseAction);
            Refresh();
        }
    }

    private void CloseAction()
    {
        Action = null;
        Refresh();
    }

    private async Task CompleteAsync()
    {
        if (_board.SelectedGuid is not { } guid || Find(_context.Service.Snapshot, guid) is not { } booking)
        {
            return;
        }

        Done.IsBusy = true;
        ErrorText = string.Empty;
        RefreshCommands();
        var isSaved = true;
        try
        {
            await _context.Service.CompleteAsync(booking, _context.Cashier);
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report("complete", booking.BookingGuid, ex);
            isSaved = false;
        }

        Done.IsBusy = false;
        // 存好后预定不再到点，马上换下一个或收起，不等下一秒。
        Tick();
        if (!isSaved && _shownGuid == guid)
        {
            ErrorText = Text.T("reminder.failed");
        }
    }
}
