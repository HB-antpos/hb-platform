using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

public enum BalloonBookingActionPanel
{
    Snooze,
    Cancel,
    Reschedule,

    /// <summary>取货时间已经改好，只差打印。</summary>
    NotPrinted
}

/// <summary>
/// 延后、取消、改取货时间的面板：提醒弹窗和预定列表共用。
/// 同一时间只做一件事；存不上时留在原地说明，不当作已经做完。
/// </summary>
public sealed partial class BalloonBookingActionViewModel : ObservableObject
{
    private readonly BalloonBookingUiContext _context;
    private readonly Action _close;
    private string? _cancelReason;
    private bool _isClosed;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsSnooze))]
    [NotifyPropertyChangedFor(nameof(IsCancel))]
    [NotifyPropertyChangedFor(nameof(IsReschedule))]
    [NotifyPropertyChangedFor(nameof(IsNotPrinted))]
    private BalloonBookingActionPanel _panel;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(IsIdle))]
    private bool _isBusy;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasError))]
    private string _errorText = string.Empty;

    [ObservableProperty]
    private string _titleText = string.Empty;

    [ObservableProperty]
    private string _subtitleText = string.Empty;

    [ObservableProperty]
    private string _pickupClockText = string.Empty;

    [ObservableProperty]
    private string _pickupDayText = string.Empty;

    [ObservableProperty]
    private string _snoozeNoteText = string.Empty;

    [ObservableProperty]
    private string _changeHintText = string.Empty;

    [ObservableProperty]
    private string _confirmRescheduleText = string.Empty;

    [ObservableProperty]
    private string _printAgainText = string.Empty;

    [ObservableProperty]
    private BalloonPickupPickerViewModel? _picker;

    internal BalloonBookingActionViewModel(
        BalloonBookingUiContext context,
        BalloonBookingDto booking,
        BalloonBookingActionPanel panel,
        Action close)
    {
        _context = context;
        _close = close;
        Booking = booking;
        SnoozeNext = new BalloonOptionItem(() => _ = SnoozeAsync(now => BalloonBookingReminders.Next(Booking, now)));
        SnoozeOptions = BalloonBookingReminders.SnoozeMinutes
            .Select(minutes => new BalloonOptionItem(() => _ = SnoozeAsync(now => now.AddMinutes(minutes))))
            .ToList();
        CancelReasons = BalloonBookingCancelReasons.All
            .Select(reason => new BalloonOptionItem(() => PickReason(reason)))
            .ToList();
        ChangeTimeCommand = new RelayCommand(OpenReschedule, () => IsIdle && IsSignedIn);
        ConfirmCancelCommand = new AsyncRelayCommand(CancelBookingAsync, () => IsIdle && IsSignedIn && _cancelReason is not null);
        ConfirmRescheduleCommand = new AsyncRelayCommand(RescheduleAsync, () => IsIdle && IsSignedIn && IsNewTimeReady);
        PrintAgainCommand = new AsyncRelayCommand(PrintAgainAsync, () => IsIdle);
        CloseCommand = new RelayCommand(Close, () => IsIdle);
        if (panel == BalloonBookingActionPanel.Reschedule)
        {
            OpenReschedule();
        }
        else
        {
            _panel = panel;
            Refresh();
        }
    }

    public BalloonBookingDto Booking { get; private set; }

    public bool IsSnooze => Panel == BalloonBookingActionPanel.Snooze;

    public bool IsCancel => Panel == BalloonBookingActionPanel.Cancel;

    public bool IsReschedule => Panel == BalloonBookingActionPanel.Reschedule;

    public bool IsNotPrinted => Panel == BalloonBookingActionPanel.NotPrinted;

    public bool IsIdle => !IsBusy;

    public bool HasError => ErrorText.Length > 0;

    /// <summary>「下一次提醒」；过了取货时间就没有下一次，这一格不出现。</summary>
    public BalloonOptionItem SnoozeNext { get; }

    public IReadOnlyList<BalloonOptionItem> SnoozeOptions { get; }

    public IReadOnlyList<BalloonOptionItem> CancelReasons { get; }

    public IRelayCommand ChangeTimeCommand { get; }

    public IAsyncRelayCommand ConfirmCancelCommand { get; }

    public IAsyncRelayCommand ConfirmRescheduleCommand { get; }

    public IAsyncRelayCommand PrintAgainCommand { get; }

    /// <summary>「返回」「不取消」「不打了」。</summary>
    public IRelayCommand CloseCommand { get; }

    /// <summary>最近一次提交；测试用它等待结束。</summary>
    internal Task PendingSubmit { get; private set; } = Task.CompletedTask;

    private BalloonBookingText Text => _context.Text;

    // 取消和改取货时间要记下是谁做的；没人登录时不能点。
    private bool IsSignedIn => _context.Cashier is not null;

    private bool IsNewTimeReady =>
        Picker?.PickupAt is { } pickupAt &&
        pickupAt != Booking.PickupAtUtc &&
        BalloonBookingPickup.IsAllowed(pickupAt, _context.Now);

    /// <summary>别的收银机刚改过：换成最新的内容，正在选的东西不动。</summary>
    internal void Update(BalloonBookingDto booking)
    {
        Booking = booking;
        Refresh();
    }

    internal void Refresh()
    {
        var now = _context.Now;
        var zone = Booking.TimeZoneId;
        var chinese = Text.IsChinese;
        PickupClockText = BalloonBookingTime.FormatClock(Booking.PickupAtUtc, zone);
        PickupDayText = Text.F("reminder.pickupDay", BalloonBookingTime.FormatDay(Booking.PickupAtUtc, now, zone, chinese));
        (TitleText, SubtitleText) = Panel switch
        {
            BalloonBookingActionPanel.Snooze => (Text.F("snooze.title", Booking.CustomerName), Text.T("snooze.subtitle")),
            BalloonBookingActionPanel.Cancel => (Text.F("cancel.title", Booking.CustomerName), Text.Items(Booking.Items)),
            BalloonBookingActionPanel.Reschedule => (
                Text.F("reschedule.title", Booking.CustomerName),
                Text.F("reschedule.current", BalloonBookingTime.FormatDayClock(Booking.PickupAtUtc, now, zone, chinese))),
            _ => (Text.T("result.savedNotPrinted"), Text.T("result.printFailed"))
        };
        RefreshSnooze(now);
        for (var index = 0; index < CancelReasons.Count; index++)
        {
            var reason = BalloonBookingCancelReasons.All[index];
            CancelReasons[index].Label = Text.T($"cancel.reason.{reason}");
            CancelReasons[index].IsSelected = reason == _cancelReason;
            CancelReasons[index].IsEnabled = IsIdle;
        }

        Picker?.Refresh();
        RefreshCommands();
    }

    partial void OnIsBusyChanged(bool value) => Refresh();

    partial void OnPanelChanged(BalloonBookingActionPanel value) => Refresh();

    private void RefreshSnooze(DateTimeOffset now)
    {
        var zone = Booking.TimeZoneId;
        var next = BalloonBookingReminders.Next(Booking, now);
        SnoozeNext.IsVisible = next is not null;
        SnoozeNext.Label = Text.T("snooze.next");
        SnoozeNext.Note = next is { } nextAt ? BalloonBookingTime.FormatClock(nextAt, zone) : string.Empty;
        SnoozeNext.IsEnabled = IsIdle;
        for (var index = 0; index < SnoozeOptions.Count; index++)
        {
            var minutes = BalloonBookingReminders.SnoozeMinutes[index];
            var until = now.AddMinutes(minutes);
            var option = SnoozeOptions[index];
            option.Label = Text.F("snooze.minutes", minutes);
            option.Note = BalloonBookingTime.FormatClock(until, zone);
            option.IsEnabled = IsIdle && BalloonBookingReminders.CanSnoozeUntil(Booking, until, now);
        }

        SnoozeNoteText = now >= Booking.PickupAtUtc
            ? Text.T("snooze.overdueNote")
            : Text.F("snooze.note", BalloonBookingTime.FormatClock(Booking.PickupAtUtc, zone));
    }

    private void RefreshCommands()
    {
        ChangeHintText = Text.T(IsSignedIn ? "snooze.changeHint" : "error.cashierRequired");
        ConfirmRescheduleText = Text.T(IsBusy ? "new.saving" : "reschedule.confirm");
        PrintAgainText = Text.T(IsBusy ? "print.printing" : "result.printAgain");
        if (!IsSignedIn && ErrorText.Length == 0 && (IsCancel || IsReschedule))
        {
            ErrorText = Text.T("error.cashierRequired");
        }
        else if (IsSignedIn && ErrorText == Text.T("error.cashierRequired"))
        {
            ErrorText = string.Empty;
        }

        ChangeTimeCommand.NotifyCanExecuteChanged();
        ConfirmCancelCommand.NotifyCanExecuteChanged();
        ConfirmRescheduleCommand.NotifyCanExecuteChanged();
        PrintAgainCommand.NotifyCanExecuteChanged();
        CloseCommand.NotifyCanExecuteChanged();
    }

    private Task SnoozeAsync(Func<DateTimeOffset, DateTimeOffset?> untilOf) => SubmitAsync("snooze", async () =>
    {
        // 点下去那一刻再算一次时间：面板可能已经开了几分钟。
        var now = _context.Now;
        if (untilOf(now) is not { } until || !BalloonBookingReminders.CanSnoozeUntil(Booking, until, now))
        {
            return Text.T("reminder.failed");
        }

        await _context.Service.SnoozeAsync(Booking, until, _context.Cashier);
        Close();
        return null;
    });

    private void PickReason(string reason)
    {
        _cancelReason = reason;
        Refresh();
    }

    private Task CancelBookingAsync() => SubmitAsync("cancel", async () =>
    {
        if (_context.Cashier is not { } cashier || _cancelReason is not { } reason)
        {
            return Text.T("error.cashierRequired");
        }

        await _context.Service.CancelAsync(Booking, reason, cashier);
        Close();
        return null;
    });

    private void OpenReschedule()
    {
        var now = _context.Now;
        var zone = Booking.TimeZoneId;
        // 原来的时间还能选就从它开始调；已经过了的只保留今天，让店员重新选。
        var picker = new BalloonPickupPickerViewModel(
            _context,
            zone,
            BalloonBookingPickup.IsAllowed(Booking.PickupAtUtc, now)
                ? BalloonBookingPickup.SelectionOf(Booking.PickupAtUtc, zone)
                : BalloonBookingPickup.Initial(now, zone));
        picker.SelectionChanged += (_, _) =>
        {
            ErrorText = string.Empty;
            RefreshCommands();
        };
        Picker = picker;
        ErrorText = string.Empty;
        Panel = BalloonBookingActionPanel.Reschedule;
        Refresh();
    }

    private Task RescheduleAsync() => SubmitAsync("reschedule", async () =>
    {
        if (_context.Cashier is not { } cashier || Picker?.PickupAt is not { } pickupAt)
        {
            return Text.T("error.cashierRequired");
        }

        var result = await _context.Service.RescheduleAsync(Booking, pickupAt, cashier);
        if (result is { Status: BalloonBookingRescheduleStatus.Saved, Booking: { } saved })
        {
            Booking = saved;
            await PrintSavedAsync();
            return null;
        }

        return Text.T(result.Status switch
        {
            BalloonBookingRescheduleStatus.Offline => "reschedule.offline",
            BalloonBookingRescheduleStatus.Conflict => "reschedule.conflict",
            _ => "pickup.tooSoon"
        });
    });

    private Task PrintAgainAsync() => SubmitAsync("print", async () =>
    {
        await PrintSavedAsync();
        return null;
    });

    private async Task PrintSavedAsync()
    {
        if (await _context.PrintAsync(Booking, soldAt: null, isReprint: false))
        {
            Close();
        }
        else if (!_isClosed)
        {
            Panel = BalloonBookingActionPanel.NotPrinted;
        }
    }

    private Task SubmitAsync(string action, Func<Task<string?>> run)
    {
        if (!IsBusy && !_isClosed)
        {
            PendingSubmit = RunAsync(action, run);
        }

        return PendingSubmit;
    }

    private async Task RunAsync(string action, Func<Task<string?>> run)
    {
        ErrorText = string.Empty;
        IsBusy = true;
        string? failure;
        try
        {
            failure = await run();
        }
        catch (Exception ex)
        {
            BalloonBookingUiContext.Report(action, Booking.BookingGuid, ex);
            failure = Text.T("error.unexpected");
        }

        if (_isClosed)
        {
            return;
        }

        ErrorText = failure ?? string.Empty;
        IsBusy = false;
    }

    private void Close()
    {
        if (!_isClosed)
        {
            _isClosed = true;
            _close();
        }
    }
}
