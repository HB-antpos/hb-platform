using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 选取货时间：日期、点、分各点一下；−10 分 / +10 分微调；「其他」直接输入 0 到 59 分。
/// 登记和「改取货时间」共用。能不能选全部由 <see cref="BalloonBookingPickup"/> 判断。
/// </summary>
public sealed partial class BalloonPickupPickerViewModel : ObservableObject
{
    private readonly BalloonBookingUiContext _context;
    private readonly string? _timeZoneId;
    private BalloonPickupSelection _selection;
    private string _minuteDigits = string.Empty;

    // 「其他」打开时显示的是现在的分钟；第一次按数字就从头输入，不用先清空。
    private bool _isMinutePristine;

    [ObservableProperty]
    private string _valueText = string.Empty;

    [ObservableProperty]
    private bool _hasValue;

    [ObservableProperty]
    private string _afterText = string.Empty;

    /// <summary>「现在几点，最早可选几点。会在几点提醒。」</summary>
    [ObservableProperty]
    private string _hintText = string.Empty;

    [ObservableProperty]
    private bool _isEnteringMinute;

    [ObservableProperty]
    private string _minuteEntryText = string.Empty;

    [ObservableProperty]
    private string _minuteEntryHourText = string.Empty;

    [ObservableProperty]
    private string _minuteEntryPeriodText = string.Empty;

    [ObservableProperty]
    private bool _isMinuteEntryInvalid;

    internal BalloonPickupPickerViewModel(
        BalloonBookingUiContext context,
        string? timeZoneId,
        BalloonPickupSelection selection)
    {
        _context = context;
        _timeZoneId = timeZoneId;
        _selection = selection;
        Dates = Enumerable.Range(0, BalloonBookingContractConstants.MaximumLeadDays + 1)
            .Select(index => new BalloonOptionItem(() => PickDate(index)))
            .ToList();
        Hours = BalloonBookingPickup.Hours
            .Select(hour => new BalloonOptionItem(() => Apply(BalloonBookingPickup.WithHour(_selection, hour, Now, _timeZoneId)), HourLabel(hour)))
            .ToList();
        Minutes = BalloonBookingPickup.Minutes
            .Select(minute => new BalloonOptionItem(() => Apply(_selection with { Minute = minute }), minute.ToString("00")))
            .ToList();
        OtherMinute = new BalloonOptionItem(OpenMinuteEntry);
        EarlierCommand = new RelayCommand(() => Shift(-BalloonBookingPickup.AdjustMinutes), () => CanShift(-BalloonBookingPickup.AdjustMinutes));
        LaterCommand = new RelayCommand(() => Shift(BalloonBookingPickup.AdjustMinutes), () => CanShift(BalloonBookingPickup.AdjustMinutes));
        MinuteKeyCommand = new RelayCommand<string>(PressMinuteKey);
        ConfirmMinuteCommand = new RelayCommand(ConfirmMinute, () => IsMinuteEntryAllowed);
        CloseMinuteCommand = new RelayCommand(() => IsEnteringMinute = false);
        Refresh();
    }

    /// <summary>店员改了选择（时间自己往前走不算）。</summary>
    public event EventHandler? SelectionChanged;

    public IReadOnlyList<BalloonOptionItem> Dates { get; }

    public IReadOnlyList<BalloonOptionItem> Hours { get; }

    public IReadOnlyList<BalloonOptionItem> Minutes { get; }

    /// <summary>「其他」；选了 5 分格以外的分钟时，直接显示那个分钟。</summary>
    public BalloonOptionItem OtherMinute { get; }

    public IRelayCommand EarlierCommand { get; }

    public IRelayCommand LaterCommand { get; }

    /// <summary>参数：0–9、backspace、clear。</summary>
    public IRelayCommand<string> MinuteKeyCommand { get; }

    public IRelayCommand ConfirmMinuteCommand { get; }

    public IRelayCommand CloseMinuteCommand { get; }

    /// <summary>选全了才有值。</summary>
    public DateTimeOffset? PickupAt => BalloonBookingPickup.ToTime(_selection, _timeZoneId);

    internal BalloonPickupSelection Selection => _selection;

    private DateTimeOffset Now => _context.Now;

    private BalloonBookingText Text => _context.Text;

    private int? EnteredMinute => int.TryParse(_minuteDigits, out var minute) ? minute : null;

    private bool IsMinuteEntryAllowed =>
        EnteredMinute is { } minute && BalloonBookingPickup.IsMinuteEnabled(_selection, minute, Now, _timeZoneId);

    internal void Reset(BalloonPickupSelection selection)
    {
        IsEnteringMinute = false;
        _selection = selection;
        Refresh();
    }

    internal void Refresh()
    {
        var now = Now;
        var chinese = Text.IsChinese;
        var dates = BalloonBookingPickup.Dates(now, _timeZoneId);
        for (var index = 0; index < Dates.Count; index++)
        {
            var date = dates[index];
            var item = Dates[index];
            item.Label = BalloonBookingTime.MonthDayLabel(date, chinese);
            item.Note = index switch
            {
                0 => chinese ? "今天" : "Today",
                1 => chinese ? "明天" : "Tmrw",
                _ => BalloonBookingTime.WeekdayLabel(date, chinese)
            };
            item.IsEnabled = BalloonBookingPickup.IsDateEnabled(date, now, _timeZoneId);
            item.IsSelected = date == _selection.Date;
        }

        for (var index = 0; index < Hours.Count; index++)
        {
            var hour = BalloonBookingPickup.Hours[index];
            Hours[index].IsEnabled = BalloonBookingPickup.IsHourEnabled(_selection.Date, hour, now, _timeZoneId);
            Hours[index].IsSelected = hour == _selection.Hour;
        }

        for (var index = 0; index < Minutes.Count; index++)
        {
            var minute = BalloonBookingPickup.Minutes[index];
            Minutes[index].IsEnabled = BalloonBookingPickup.IsMinuteEnabled(_selection, minute, now, _timeZoneId);
            Minutes[index].IsSelected = minute == _selection.Minute;
        }

        int? custom = _selection.Minute is { } selected && !BalloonBookingPickup.Minutes.Contains(selected) ? selected : null;
        OtherMinute.Label = custom?.ToString("00") ?? Text.T("pickup.other");
        OtherMinute.Note = custom is null ? string.Empty : Text.T("pickup.other");
        OtherMinute.IsSelected = custom is not null;
        OtherMinute.IsEnabled = _selection.Hour is { } currentHour &&
            BalloonBookingPickup.IsHourEnabled(_selection.Date, currentHour, now, _timeZoneId);

        var pickupAt = PickupAt;
        HasValue = pickupAt is not null;
        ValueText = pickupAt is { } value
            ? BalloonBookingTime.FormatDayClock(value, now, _timeZoneId, chinese)
            : Text.T("field.pickup.empty");
        AfterText = pickupAt is { } target
            ? Text.F("pickup.after", BalloonBookingTime.FormatDuration(BalloonBookingTime.MinutesUntil(target, now), chinese))
            : string.Empty;
        HintText = CreateHint(pickupAt, now);
        EarlierCommand.NotifyCanExecuteChanged();
        LaterCommand.NotifyCanExecuteChanged();
        RefreshMinuteEntry();
    }

    /// <summary>12 点制的钟点：7 AM、12 PM。</summary>
    private static string HourLabel(int hour) => $"{(hour % 12 == 0 ? 12 : hour % 12)} {(hour < 12 ? "AM" : "PM")}";

    private string CreateHint(DateTimeOffset? pickupAt, DateTimeOffset now)
    {
        var earliest = Text.F(
            "pickup.earliest",
            BalloonBookingTime.FormatClock(now, _timeZoneId),
            BalloonBookingTime.FormatClock(BalloonBookingPickup.Window(now).Earliest, _timeZoneId));
        if (pickupAt is not { } target)
        {
            return earliest;
        }

        var times = BalloonBookingReminders.Times(target, scheduledAt: now)
            .Select(time => BalloonBookingTime.FormatClock(time, _timeZoneId));
        var reminders = Text.F("pickup.reminders", Text.List(times));
        return Text.IsChinese ? $"{earliest}{reminders}" : $"{earliest} {reminders}";
    }

    private void PickDate(int index) =>
        Apply(BalloonBookingPickup.WithDate(_selection, BalloonBookingPickup.Dates(Now, _timeZoneId)[index], Now, _timeZoneId));

    private bool CanShift(int minutes) => BalloonBookingPickup.Shift(_selection, minutes, Now, _timeZoneId) is not null;

    private void Shift(int minutes)
    {
        if (BalloonBookingPickup.Shift(_selection, minutes, Now, _timeZoneId) is { } next)
        {
            Apply(next);
        }
    }

    private void Apply(BalloonPickupSelection selection)
    {
        _selection = selection;
        Refresh();
        SelectionChanged?.Invoke(this, EventArgs.Empty);
    }

    // —— 「其他」：输入 0 到 59 分 ——

    private void OpenMinuteEntry()
    {
        if (_selection.Hour is not { } hour)
        {
            return;
        }

        var label = HourLabel(hour).Split(' ');
        MinuteEntryHourText = $"{label[0]}:";
        MinuteEntryPeriodText = label[1];
        _minuteDigits = _selection.Minute?.ToString("00") ?? string.Empty;
        _isMinutePristine = true;
        RefreshMinuteEntry();
        IsEnteringMinute = true;
    }

    private void PressMinuteKey(string? key)
    {
        var isPristine = _isMinutePristine;
        _isMinutePristine = false;
        switch (key)
        {
            case "clear":
                _minuteDigits = string.Empty;
                break;
            case "backspace":
                _minuteDigits = BalloonBookingForm.Backspace(_minuteDigits);
                break;
            case { Length: 1 } when char.IsAsciiDigit(key[0]):
                var next = isPristine ? key : _minuteDigits + key;
                // 第三位或超过 59 的按键不收，已经输入的不变。
                if (next.Length <= 2 && int.Parse(next) <= 59)
                {
                    _minuteDigits = next;
                }

                break;
        }

        RefreshMinuteEntry();
    }

    private void RefreshMinuteEntry()
    {
        MinuteEntryText = _minuteDigits.Length == 0 ? "--" : _minuteDigits;
        // 只按了 0 到 5 时后面多半还有一位（15 分先按 1），先不报「不能选」；「确定」仍是灰的。
        var isFinished = _minuteDigits.Length == 2 || EnteredMinute > 5;
        IsMinuteEntryInvalid = isFinished && !IsMinuteEntryAllowed;
        ConfirmMinuteCommand.NotifyCanExecuteChanged();
    }

    private void ConfirmMinute()
    {
        if (EnteredMinute is { } minute && IsMinuteEntryAllowed)
        {
            IsEnteringMinute = false;
            Apply(_selection with { Minute = minute });
        }
    }
}
