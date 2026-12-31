using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>充气提醒什么时候弹、什么时候只出提示条。每一步记成「形态:选中的!」，末尾的 ! 表示响了一声。</summary>
public sealed class BalloonReminderBoardTests
{
    private static readonly DateTimeOffset Start = At("2027-01-02T04:30:00Z");
    private static readonly BalloonReminder A = new(new Guid(new string('a', 32)), Start.AddHours(1), Start);
    private static readonly BalloonReminder B = new(new Guid(new string('b', 32)), Start.AddMinutes(30), Start.AddMinutes(1));

    private readonly BalloonReminderBoard _board = new();

    [Fact]
    public void Idle_till_opens_the_card_once_and_keeps_it_until_handled()
    {
        Assert.Equal("Hidden", Tick(0, false));
        Assert.Equal("Card:a!", Tick(1, false, A));
        Assert.Equal("Card:a", Tick(2, false, A));
        Assert.Equal("Card:a", Tick(600, false, A));
    }

    [Fact]
    public void Selling_till_shows_a_strip_and_opens_the_card_after_every_sale()
    {
        Assert.Equal("Strip:a!", Tick(1, true, A));
        Assert.Equal("Strip:a", Tick(4, true, A));
        Assert.Equal("Card:a!", Tick(5, false, A));
        _board.CheckoutFirst(Start.AddSeconds(6));
        Assert.Equal("Strip:a", Tick(7, false, A));
        Assert.Equal("Strip:a", Tick(8, true, A));
        Assert.Equal("Card:a!", Tick(20, false, A));
    }

    [Fact]
    public void Scanning_while_the_card_is_open_folds_it_until_the_sale_ends()
    {
        Assert.Equal("Card:a!", Tick(1, false, A));
        Assert.Equal("Strip:a", Tick(2, true, A));
        Assert.True(_board.ReopensAfterSale);
        Assert.Equal("Strip:a", Tick(3, true, A));
        Assert.Equal("Card:a!", Tick(30, false, A));
    }

    [Fact]
    public void Checkout_first_without_a_sale_comes_back_after_thirty_seconds()
    {
        Tick(1, false, A);
        _board.CheckoutFirst(Start.AddSeconds(2));
        Assert.Equal("Strip:a", Tick(31, false, A));
        Assert.Equal("Card:a!", Tick(32, false, A));
    }

    [Fact]
    public void Card_opened_by_hand_during_a_sale_is_not_taken_away_again()
    {
        Assert.Equal("Strip:a!", Tick(1, true, A));
        _board.OpenFromStrip();
        Assert.Equal("Card:a", Tick(2, true, A));
        Assert.Equal("Card:a", Tick(3, false, A));
        // 下一单开始时才收回去。
        Assert.Equal("Strip:a", Tick(4, true, A));
    }

    [Fact]
    public void Several_due_bookings_page_without_switching_the_one_on_screen()
    {
        Assert.Equal("Card:a!", Tick(1, false, A));
        Assert.Equal("Card:a!", Tick(61, false, B, A));
        _board.Select(B.BookingGuid);
        Assert.Equal(B.BookingGuid, _board.SelectedGuid);
        _board.Select(Guid.NewGuid());
        Assert.Equal(B.BookingGuid, _board.SelectedGuid);
        Assert.Equal("Card:a", Tick(62, false, A));
        Assert.Equal("Hidden", Tick(63, false));
    }

    [Fact]
    public void New_reminder_while_folded_opens_on_the_new_booking()
    {
        Tick(1, false, A);
        _board.CheckoutFirst(Start.AddSeconds(2));
        Assert.Equal("Card:b!", Tick(3, false, B, A));
    }

    [Fact]
    public void Next_reminder_of_the_same_booking_counts_as_new_and_reset_clears_everything()
    {
        Tick(1, false, A);
        _board.CheckoutFirst(Start.AddSeconds(2));
        Assert.Equal("Card:a!", Tick(3, false, A with { ReminderAt = Start.AddSeconds(3) }));

        _board.Reset();
        _board.OpenFromStrip();
        _board.CheckoutFirst(Start);
        Assert.Equal(BalloonReminderForm.Hidden, _board.Form);
        Assert.Null(_board.SelectedGuid);
    }

    [Fact]
    public void Due_lists_only_pending_bookings_whose_time_has_come_earliest_pickup_first()
    {
        BalloonBookingRecord Record(string label, int minutes, string status = BalloonBookingStatuses.Pending) => new(
            Booking(Start.AddMinutes(minutes), scheduledAt: Start.AddDays(-1)) with { Note = label, Status = status },
            BalloonBookingSyncState.Synced);
        IReadOnlyList<BalloonBookingRecord> records =
        [
            Record("late", 60), Record("early", -1), Record("not-yet", 121),
            Record("done", 0, BalloonBookingStatuses.Completed)
        ];

        var due = BalloonReminderBoard.Due(records, Start);

        Assert.Equal(
            [("early", -31d), ("late", 0d)],
            due.Select(reminder => (
                records.Single(record => record.Booking.BookingGuid == reminder.BookingGuid).Booking.Note!,
                (reminder.ReminderAt - Start).TotalMinutes)));
    }

    private string Tick(int seconds, bool busy, params BalloonReminder[] reminders)
    {
        var chimed = _board.Tick(reminders, busy, Start.AddSeconds(seconds));
        var selected = _board.SelectedGuid is { } guid ? $":{guid:N}"[..2] : string.Empty;
        return $"{_board.Form}{selected}{(chimed ? "!" : string.Empty)}";
    }
}
