using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

public enum BalloonReminderForm
{
    Hidden,
    Strip,
    Card
}

/// <summary>一次到点的提醒。同一个预定的下一次提醒算新的，会再响、再弹。</summary>
public sealed record BalloonReminder(Guid BookingGuid, DateTimeOffset PickupAt, DateTimeOffset ReminderAt);

/// <summary>
/// 充气提醒弹窗的显示规则（只有状态，不碰界面）。只在界面线程上访问。
/// - 到点：不在收银就弹大卡片，在收银只出底部提示条，响一声；
/// - 收完这一单就弹；没人处理，每收完一单再弹一次；
/// - 点「先收银」只收起这台：收完下一单再弹，一直没收银就 30 秒后弹回；
/// - 任何一台处理后，这一条从所有收银机上消失。
/// </summary>
public sealed class BalloonReminderBoard
{
    /// <summary>点了「先收银」却一直没开始收银：这么久以后弹回来。</summary>
    public static readonly TimeSpan IdleReboundDelay = TimeSpan.FromSeconds(30);

    // 已经提醒过的「预定 + 第几次」。
    private HashSet<(Guid, DateTimeOffset)> _announced = [];
    private bool _busy;
    private DateTimeOffset _stripSince;

    public BalloonReminderForm Form { get; private set; } = BalloonReminderForm.Hidden;

    /// <summary>已到点、还没人处理的，按取货时间从早到晚。</summary>
    public IReadOnlyList<BalloonReminder> Reminders { get; private set; } = [];

    public Guid? SelectedGuid { get; private set; }

    /// <summary>提示条状态下出现过收银：这一单收完就弹。</summary>
    public bool ReopensAfterSale { get; private set; }

    /// <summary>本机存着的预定里，现在该提醒的。</summary>
    public static IReadOnlyList<BalloonReminder> Due(IEnumerable<BalloonBookingRecord> records, DateTimeOffset now) =>
        records
            .Select(record => BalloonBookingReminders.Current(record.Booking, now) is { } reminderAt
                ? new BalloonReminder(record.Booking.BookingGuid, record.Booking.PickupAtUtc, reminderAt)
                : null)
            .OfType<BalloonReminder>()
            .OrderBy(reminder => reminder.PickupAt)
            .ToList();

    /// <summary>
    /// 推进一次。<paramref name="busy"/>：正在收银，或正在本机登记 / 改预定。
    /// 返回 true 表示这一下要响提示音。
    /// </summary>
    public bool Tick(IReadOnlyList<BalloonReminder> reminders, bool busy, DateTimeOffset now)
    {
        if (reminders.Count == 0)
        {
            Reset();
            return false;
        }

        var fresh = reminders.FirstOrDefault(reminder => !_announced.Contains(KeyOf(reminder)));
        SelectedGuid = SelectionFor(reminders, fresh);
        Reminders = reminders;
        _announced = reminders.Select(KeyOf).ToHashSet();
        var wasBusy = _busy;
        _busy = busy;

        if (Form == BalloonReminderForm.Card)
        {
            // 弹窗开着时开始扫码：让出屏幕，这一单收完再弹。本来就在收银、店员自己点开的，不收。
            if (busy && !wasBusy)
            {
                Form = BalloonReminderForm.Strip;
                ReopensAfterSale = true;
                _stripSince = now;
            }

            return fresh is not null;
        }

        if (busy)
        {
            if (Form == BalloonReminderForm.Hidden)
            {
                _stripSince = now;
            }

            Form = BalloonReminderForm.Strip;
            ReopensAfterSale = true;
            return fresh is not null;
        }

        if (fresh is null && !ReopensAfterSale && now - _stripSince < IdleReboundDelay)
        {
            return false;
        }

        Form = BalloonReminderForm.Card;
        ReopensAfterSale = false;
        return true;
    }

    /// <summary>点「先收银」。</summary>
    public void CheckoutFirst(DateTimeOffset now)
    {
        if (Form == BalloonReminderForm.Hidden)
        {
            return;
        }

        Form = BalloonReminderForm.Strip;
        ReopensAfterSale = false;
        _stripSince = now;
    }

    /// <summary>点提示条：正在收银时也能打开看。</summary>
    public void OpenFromStrip()
    {
        if (Form != BalloonReminderForm.Hidden)
        {
            Form = BalloonReminderForm.Card;
        }
    }

    /// <summary>多个到点时翻页。</summary>
    public void Select(Guid bookingGuid)
    {
        if (Reminders.Any(reminder => reminder.BookingGuid == bookingGuid))
        {
            SelectedGuid = bookingGuid;
        }
    }

    public void Reset()
    {
        Form = BalloonReminderForm.Hidden;
        Reminders = [];
        SelectedGuid = null;
        ReopensAfterSale = false;
        _announced = [];
        _busy = false;
        _stripSince = default;
    }

    // 弹窗开着时不换人；没开着时先给刚到点的那一个看。
    private Guid? SelectionFor(IReadOnlyList<BalloonReminder> reminders, BalloonReminder? fresh)
    {
        var stillThere = SelectedGuid is { } selected && reminders.Any(reminder => reminder.BookingGuid == selected);
        return stillThere && (Form == BalloonReminderForm.Card || fresh is null)
            ? SelectedGuid
            : (fresh ?? reminders[0]).BookingGuid;
    }

    private static (Guid, DateTimeOffset) KeyOf(BalloonReminder reminder) => (reminder.BookingGuid, reminder.ReminderAt);
}
