using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>充气预定的一个整页。由 <see cref="BalloonBookingsViewModel"/> 统一通知刷新，页面自己不订阅任何事件。</summary>
public interface IBalloonBookingPage
{
    /// <summary>预定有变化、换了语言，或时间走了一分钟：重新算一遍显示内容。</summary>
    void Refresh();
}

/// <summary>主界面提供的导航。</summary>
public interface IBalloonBookingNavigation
{
    object? CurrentScreen { get; }

    void Show(object screen);

    void ShowPos();

    void ShowSpecialProducts();
}

public enum BalloonPillTone
{
    Good,
    Warning,
    Danger,
    Neutral
}

/// <summary>小标签：「还有 1 小时」「未同步」。</summary>
public sealed record BalloonPill(string Text, BalloonPillTone Tone);

/// <summary>商品行；不用充气的（纸盘、彩带）排在后面、灰一点，拿货时顺手核对。</summary>
public sealed record BalloonItemLine(string QuantityText, string Name, bool IsInflation);

/// <summary>一个可以点的格子或按钮。对象一直是同一个，只改文字和状态：手指按着时刷新也不会丢掉这一下。</summary>
public sealed partial class BalloonOptionItem : ObservableObject
{
    [ObservableProperty]
    private string _label = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(HasNote))]
    private string _note = string.Empty;

    [ObservableProperty]
    [NotifyCanExecuteChangedFor(nameof(PressCommand))]
    private bool _isEnabled = true;

    [ObservableProperty]
    private bool _isSelected;

    [ObservableProperty]
    private bool _isVisible = true;

    public BalloonOptionItem(Action press, string label = "")
    {
        PressCommand = new RelayCommand(press, () => IsEnabled);
        _label = label;
    }

    public bool HasNote => Note.Length > 0;

    public IRelayCommand PressCommand { get; }
}

/// <summary>充气预定各界面共用的文案和排版。</summary>
internal sealed class BalloonBookingText(ILocalizationService localization)
{
    /// <summary>离取货 2 小时以内开始提醒，列表里也从这时起标黄。</summary>
    private static readonly TimeSpan Soon = TimeSpan.FromHours(2);

    public bool IsChinese => localization.CurrentCulture.TwoLetterISOLanguageName == "zh";

    public string T(string key) => localization.T($"balloonBooking.{key}");

    public string F(string key, params object[] args) =>
        string.Format(localization.CurrentCulture, T(key), args);

    public string List(IEnumerable<string> values) => string.Join(IsChinese ? "、" : ", ", values);

    public static string Money(decimal amount) =>
        string.Create(CultureInfo.InvariantCulture, $"${amount:0.00}");

    public static string Joined(params string?[] parts) =>
        string.Join(" · ", parts.Where(part => !string.IsNullOrWhiteSpace(part)));

    /// <summary>「还有 1 小时」「现在取货」「已过 10 分钟」。</summary>
    public (string Label, bool IsOverdue) PickupState(DateTimeOffset pickupAt, DateTimeOffset now)
    {
        var minutes = BalloonBookingTime.MinutesUntil(pickupAt, now);
        if (minutes == 0)
        {
            return (T("time.now"), false);
        }

        var duration = BalloonBookingTime.FormatDuration(minutes, IsChinese);
        return minutes > 0 ? (F("time.left", duration), false) : (F("time.late", duration), true);
    }

    /// <summary>「86CM NUMBER FOIL ×2、3 LATEX BOUQUET ×2」。</summary>
    public string Items(IEnumerable<BalloonBookingItemDto> items) =>
        List(items.Select(item => $"{item.Name} ×{BalloonBookingItems.FormatQuantity(item.Quantity)}"));

    public string AlreadyBooked(BalloonBookingDto? booking, DateTimeOffset now) => booking is null
        ? T("error.alreadyBookedUnknown")
        : F(
            "error.alreadyBooked",
            BalloonBookingTime.FormatDayClock(booking.PickupAtUtc, now, booking.TimeZoneId, IsChinese),
            booking.CustomerName);

    /// <summary>要充气的在前，其他的在后。</summary>
    public static IReadOnlyList<BalloonItemLine> Lines(
        IReadOnlyList<BalloonBookingItemDto> items,
        Func<string, bool> isInflationItem)
    {
        var (inflation, others) = BalloonBookingItems.Split(items, isInflationItem);
        return
        [
            .. inflation.Select(item => Line(item, isInflation: true)),
            .. others.Select(item => Line(item, isInflation: false))
        ];
    }

    /// <summary>列表和明细共用的状态标签。没传上去的优先说明；还早的不加标签。</summary>
    public BalloonPill? State(BalloonBookingRecord record, DateTimeOffset now)
    {
        var booking = record.Booking;
        if (record.Sync != BalloonBookingSyncState.Synced)
        {
            return record.Sync == BalloonBookingSyncState.Rejected
                ? new BalloonPill(T("list.rejected"), BalloonPillTone.Danger)
                : new BalloonPill(T("list.unsynced"), BalloonPillTone.Warning);
        }

        if (booking.Status != BalloonBookingStatuses.Pending)
        {
            return booking.Status == BalloonBookingStatuses.Completed
                ? new BalloonPill(T("list.completed"), BalloonPillTone.Good)
                : new BalloonPill(T("list.cancelled"), BalloonPillTone.Neutral);
        }

        if (booking.PickupAtUtc - now > Soon)
        {
            return null;
        }

        var (label, isOverdue) = PickupState(booking.PickupAtUtc, now);
        return new BalloonPill(label, isOverdue ? BalloonPillTone.Danger : BalloonPillTone.Warning);
    }

    private static BalloonItemLine Line(BalloonBookingItemDto item, bool isInflation) =>
        new($"×{BalloonBookingItems.FormatQuantity(item.Quantity)}", item.Name, isInflation);
}

/// <summary>各界面共用的服务和读取方式。</summary>
internal sealed record BalloonBookingUiContext(
    IBalloonBookingService Service,
    IBalloonBookingOrderService Orders,
    IBalloonBookingPrintService Printer,
    IScreenMessageShellState Shell,
    BalloonBookingText Text,
    IUserFeedbackService Feedback,
    TimeProvider Time,
    IUiTimerFactory Timers)
{
    /// <summary>服务器时间：倒计时和能选的范围都按它算。</summary>
    public DateTimeOffset Now => Service.ServerNow;

    public string? TimeZoneId => Service.Snapshot.TimeZoneId;

    /// <summary>当前登录的收银员；没人登录时为 null。</summary>
    public BalloonBookingCashier? Cashier => Shell.CurrentCashier is { } cashier
        ? new BalloonBookingCashier(cashier.Id ?? string.Empty, cashier.Name ?? string.Empty)
        : null;

    public async Task<bool> PrintAsync(BalloonBookingDto booking, DateTimeOffset? soldAt, bool isReprint)
    {
        // 小票时间印原订单的；这台机器上没有那张单就不印。
        soldAt ??= await FindSoldAtAsync(booking);
        var printed = await Printer.PrintAsync(booking, soldAt, isReprint);
        if (isReprint)
        {
            _ = RecordReprintAsync(booking);
        }

        return printed;
    }

    public static void Report(string action, Guid bookingGuid, Exception ex) =>
        ConsoleLog.Write("BalloonBooking", $"{action} failed id={bookingGuid:D} error={ex.GetType().Name}");

    private async Task<DateTimeOffset?> FindSoldAtAsync(BalloonBookingDto booking)
    {
        try
        {
            return (await Orders.LoadOrderAsync(booking.OrderGuid))?.SoldAt;
        }
        catch (Exception ex)
        {
            Report("load-order-time", booking.BookingGuid, ex);
            return null;
        }
    }

    // 补打的记录传不上去无关紧要：不打扰店员，也不影响这次打印的结果。
    private async Task RecordReprintAsync(BalloonBookingDto booking)
    {
        try
        {
            await Service.RecordReprintAsync(booking, Cashier);
        }
        catch (Exception ex)
        {
            Report("record-reprint", booking.BookingGuid, ex);
        }
    }
}
