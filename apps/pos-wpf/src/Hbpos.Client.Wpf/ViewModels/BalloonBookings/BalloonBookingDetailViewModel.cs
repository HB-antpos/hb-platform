using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>「登记：12月31日 10:44 AM · Mia」这样的一行。</summary>
public sealed record BalloonFactLine(string Label, string Value);

/// <summary>列表右侧：一个预定的全部信息和能做的操作。换一个预定就换一个对象，打印结果不会带过去。</summary>
public sealed partial class BalloonBookingDetailViewModel : ObservableObject
{
    private readonly BalloonBookingUiContext _context;
    private bool _isPrinting;

    [ObservableProperty]
    private string _nameText = string.Empty;

    [ObservableProperty]
    private string _phoneText = string.Empty;

    [ObservableProperty]
    private string _pickupClockText = string.Empty;

    [ObservableProperty]
    private string _pickupDayText = string.Empty;

    [ObservableProperty]
    private BalloonPill? _state;

    [ObservableProperty]
    private string _noteText = string.Empty;

    [ObservableProperty]
    private IReadOnlyList<BalloonItemLine> _items = [];

    [ObservableProperty]
    private IReadOnlyList<BalloonFactLine> _facts = [];

    [ObservableProperty]
    private bool _isPending;

    [ObservableProperty]
    private bool _isCompleted;

    /// <summary>已取消的什么都不能做。</summary>
    [ObservableProperty]
    private bool _canReprint;

    [ObservableProperty]
    private string _reprintText = string.Empty;

    [ObservableProperty]
    private string _feedbackText = string.Empty;

    [ObservableProperty]
    private bool _isFeedbackBad;

    [ObservableProperty]
    private bool _isBusy;

    internal BalloonBookingDetailViewModel(
        BalloonBookingUiContext context,
        BalloonBookingRecord record,
        Action<BalloonBookingDto, BalloonBookingActionPanel> openAction)
    {
        _context = context;
        Record = record;
        Done = new HoldToConfirmViewModel(
            context,
            "action.done",
            () => PendingWork = SaveAsync("complete", () => _context.Service.CompleteAsync(Booking, _context.Cashier)));
        ChangeTimeCommand = new RelayCommand(() => openAction(Booking, BalloonBookingActionPanel.Reschedule), () => !IsBusy);
        CancelBookingCommand = new RelayCommand(() => openAction(Booking, BalloonBookingActionPanel.Cancel), () => !IsBusy);
        ReopenCommand = new RelayCommand(
            () => PendingWork = SaveAsync("reopen", () => _context.Service.ReopenAsync(Booking, _context.Cashier)),
            () => !IsBusy);
        ReprintCommand = new RelayCommand(() => PendingWork = ReprintAsync(), () => !IsBusy);
        Refresh();
    }

    public BalloonBookingRecord Record { get; private set; }

    public HoldToConfirmViewModel Done { get; }

    public IRelayCommand ChangeTimeCommand { get; }

    public IRelayCommand CancelBookingCommand { get; }

    public IRelayCommand ReopenCommand { get; }

    public IRelayCommand ReprintCommand { get; }

    /// <summary>最近一次保存或打印；测试用它等待结束。</summary>
    internal Task PendingWork { get; private set; } = Task.CompletedTask;

    private BalloonBookingDto Booking => Record.Booking;

    private BalloonBookingText Text => _context.Text;

    internal void Update(BalloonBookingRecord record)
    {
        Record = record;
        Refresh();
    }

    internal void Refresh()
    {
        var booking = Booking;
        var now = _context.Now;
        var zone = booking.TimeZoneId;
        var chinese = Text.IsChinese;
        NameText = booking.CustomerName.Length > 0 ? booking.CustomerName : Text.T("detail.purged");
        PhoneText = BalloonBookingForm.FormatPhone(booking.CustomerPhone);
        PickupClockText = BalloonBookingTime.FormatClock(booking.PickupAtUtc, zone);
        PickupDayText = BalloonBookingTime.FormatDay(booking.PickupAtUtc, now, zone, chinese);
        State = Text.State(Record, now);
        NoteText = booking.Note ?? string.Empty;
        Items = BalloonBookingText.Lines(booking.Items, _context.Service.IsInflationItem);
        Facts = CreateFacts(booking, now);
        IsPending = booking.Status == BalloonBookingStatuses.Pending;
        IsCompleted = booking.Status == BalloonBookingStatuses.Completed;
        CanReprint = IsPending || IsCompleted;
        ReprintText = Text.T(_isPrinting ? "print.printing" : "action.reprint");
        Done.RefreshText();
        if (!IsPending)
        {
            Done.CancelHold();
        }
    }

    partial void OnIsBusyChanged(bool value)
    {
        Done.IsBusy = value && !_isPrinting;
        ReprintText = Text.T(value && _isPrinting ? "print.printing" : "action.reprint");
        ChangeTimeCommand.NotifyCanExecuteChanged();
        CancelBookingCommand.NotifyCanExecuteChanged();
        ReopenCommand.NotifyCanExecuteChanged();
        ReprintCommand.NotifyCanExecuteChanged();
    }

    private IReadOnlyList<BalloonFactLine> CreateFacts(BalloonBookingDto booking, DateTimeOffset now)
    {
        var zone = booking.TimeZoneId;
        var chinese = Text.IsChinese;
        List<BalloonFactLine> facts =
        [
            new(
                Text.T("detail.order"),
                BalloonBookingText.Joined(
                    booking.OrderNo,
                    booking.OrderTotal is { } total ? BalloonBookingText.Money(total) : null)),
            new(
                Text.T("detail.booked"),
                BalloonBookingText.Joined(
                    BalloonBookingTime.FormatDateClock(booking.CreatedAtUtc, zone, chinese),
                    booking.CreatedByCashierName,
                    booking.CreatedByDeviceCode))
        ];
        if (booking.UpdatedAtUtc != booking.CreatedAtUtc)
        {
            facts.Add(new(
                Text.T("detail.updated"),
                BalloonBookingText.Joined(
                    BalloonBookingTime.FormatDateClock(booking.UpdatedAtUtc, zone, chinese),
                    booking.UpdatedByCashierName,
                    booking.UpdatedByDeviceCode)));
        }

        if (booking.Status == BalloonBookingStatuses.Pending && BalloonBookingReminders.Next(booking, now) is { } next)
        {
            var time = BalloonBookingTime.FormatDayClock(next, now, zone, chinese);
            facts.Add(new(
                Text.T("detail.nextReminder"),
                next == booking.SnoozedUntilUtc ? Text.F("detail.snoozedUntil", time) : time));
        }

        if (booking.Status == BalloonBookingStatuses.Cancelled && booking.CancelReason is { Length: > 0 } reason)
        {
            facts.Add(new(
                Text.T("detail.cancelReason"),
                BalloonBookingCancelReasons.All.Contains(reason) ? Text.T($"cancel.reason.{reason}") : reason));
        }

        return facts;
    }

    private Task ReprintAsync()
    {
        _isPrinting = true;
        return RunAsync("reprint", async () =>
        {
            var printed = await _context.PrintAsync(Booking, soldAt: null, isReprint: true);
            return (Text.T(printed ? "print.printed" : "print.failed"), !printed);
        });
    }

    private Task SaveAsync(string action, Func<Task> work) => RunAsync(action, async () =>
    {
        await work();
        return (string.Empty, false);
    });

    private async Task RunAsync(string action, Func<Task<(string Text, bool IsBad)>> work)
    {
        if (IsBusy)
        {
            return;
        }

        IsBusy = true;
        FeedbackText = string.Empty;
        (string Text, bool IsBad) result;
        try
        {
            result = await work();
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report(action, Booking.BookingGuid, ex);
            result = (Text.T("reminder.failed"), true);
        }

        _isPrinting = false;
        IsFeedbackBad = result.IsBad;
        FeedbackText = result.Text;
        IsBusy = false;
    }
}
