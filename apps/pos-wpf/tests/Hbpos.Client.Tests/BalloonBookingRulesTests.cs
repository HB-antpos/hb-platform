using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>充气预定的纯规则：时区、提醒时刻、可选的取货时间、姓名电话备注、列表合并。与大屏同一组场景。</summary>
public sealed class BalloonBookingRulesTests
{
    private static readonly DateTimeOffset Morning = At("2026-12-31T00:44:20Z"); // 昆士兰 10:44:20 AM
    private static readonly DateTimeOffset Pickup = At("2027-01-02T05:30:00Z");

    // ---- 时间和时区 ----

    [Fact]
    public void Store_time_uses_the_store_zone_and_converts_back_to_the_same_instant()
    {
        Assert.Equal("3:30 PM", BalloonBookingTime.FormatClock(Pickup, Brisbane));
        Assert.Equal("4:30 PM", BalloonBookingTime.FormatClock(Pickup, Sydney));
        Assert.Equal("Sat 2 Jan 2027", BalloonBookingTime.FormatSlipDate(Pickup, Brisbane));
        Assert.Equal("02/01/2027 3:30 PM", BalloonBookingTime.FormatSlipDateTime(Pickup, Brisbane));
        foreach (var zone in new[] { Brisbane, Sydney })
        {
            Assert.Equal(Pickup, BalloonBookingTime.FromStoreLocal(BalloonBookingTime.ToStoreLocal(Pickup, zone), zone));
        }

        Assert.Equal("12:05 AM", BalloonBookingTime.FormatClock(At("2027-01-01T14:05:00Z"), Brisbane));
        Assert.Equal("12:05 PM", BalloonBookingTime.FormatClock(At("2027-01-02T02:05:00Z"), Brisbane));
    }

    [Fact]
    public void Clock_hour_skipped_by_daylight_saving_has_no_instant()
    {
        Assert.Null(BalloonBookingTime.FromStoreLocal(new DateTime(2027, 10, 3, 2, 30, 0), Sydney));
        Assert.Equal(
            At("2027-10-02T16:30:00Z"),
            BalloonBookingTime.FromStoreLocal(new DateTime(2027, 10, 3, 3, 30, 0), Sydney));
        Assert.Equal(
            At("2027-04-03T23:00:00Z"),
            BalloonBookingTime.FromStoreLocal(new DateTime(2027, 4, 4, 9, 0, 0), Sydney));
    }

    [Theory]
    [InlineData("Mars/Base")]
    [InlineData("")]
    [InlineData(null)]
    public void Unknown_zone_falls_back_to_the_till_instead_of_failing(string? zone)
    {
        Assert.False(BalloonBookingTime.IsSupportedTimeZone(zone));
        Assert.Matches(@"^\d{1,2}:\d{2} [AP]M$", BalloonBookingTime.FormatClock(Pickup, zone));
    }

    [Fact]
    public void Store_day_covers_exactly_the_local_day_even_when_the_clock_changes()
    {
        Assert.Equal(
            (At("2026-12-30T14:00:00Z"), At("2026-12-31T14:00:00Z")),
            BalloonBookingTime.StoreDay(Morning, Brisbane));
        // 悉尼夏令时开始那天只有 23 小时。
        var (from, to) = BalloonBookingTime.StoreDay(At("2027-10-03T03:00:00Z"), Sydney);
        Assert.Equal(TimeSpan.FromHours(23), to - from);
    }

    [Fact]
    public void Day_and_duration_labels_read_naturally_in_both_languages()
    {
        var now = At("2026-12-31T00:44:00Z");
        Assert.Equal("今天 2:17 PM", BalloonBookingTime.FormatDayClock(At("2026-12-31T04:17:00Z"), now, Brisbane, chinese: true));
        Assert.Equal("Tomorrow 2:17 PM", BalloonBookingTime.FormatDayClock(At("2027-01-01T04:17:00Z"), now, Brisbane, chinese: false));
        Assert.Equal("周六 1月2日 3:30 PM", BalloonBookingTime.FormatDayClock(Pickup, now, Brisbane, chinese: true));
        Assert.Equal("Sat 2 Jan 3:30 PM", BalloonBookingTime.FormatDayClock(Pickup, now, Brisbane, chinese: false));
        Assert.Equal("3 小时 33 分", BalloonBookingTime.FormatDuration(213, chinese: true));
        Assert.Equal("1 h 10 min", BalloonBookingTime.FormatDuration(-70, chinese: false));
        Assert.Equal("1 小时", BalloonBookingTime.FormatDuration(60, chinese: true));
        Assert.Equal("30 分钟", BalloonBookingTime.FormatDuration(30, chinese: true));
        Assert.Equal("1 day 2 h", BalloonBookingTime.FormatDuration(1440 + 125, chinese: false));
        // 59 分 58 秒仍然写 60 分钟，不会刚弹出来就少一分钟。
        Assert.Equal(60, BalloonBookingTime.MinutesUntil(now.AddSeconds(3598), now));
    }

    // ---- 提醒时刻 ----

    [Fact]
    public void Reminders_fire_two_hours_one_hour_and_half_an_hour_before_and_skip_missed_ones()
    {
        Assert.Equal([Before(120), Before(60), Before(30)], BalloonBookingReminders.Times(Pickup, Before(300)));
        Assert.Equal([Before(30)], BalloonBookingReminders.Times(Pickup, Before(50)));
        // 刚好在提醒点上登记：那一次算错过，不会打完单马上弹。
        Assert.Equal([Before(30)], BalloonBookingReminders.Times(Pickup, Before(60)));
        // 不到 35 分钟才登记：改为提前 15 分钟。
        Assert.Equal([Before(15)], BalloonBookingReminders.Times(Pickup, Before(34)));
        Assert.Equal([Before(30)], BalloonBookingReminders.Times(Pickup, Before(35)));
        Assert.Empty(BalloonBookingReminders.Times(Pending() with { Status = BalloonBookingStatuses.Completed }));
    }

    [Fact]
    public void Current_reminder_is_only_the_latest_one_and_stays_due_until_handled()
    {
        var booking = Pending();
        Assert.Null(BalloonBookingReminders.Current(booking, Before(121)));
        Assert.Equal(Before(120), BalloonBookingReminders.Current(booking, Before(120)));
        Assert.Equal(Before(30), BalloonBookingReminders.Current(booking, Before(10)));
        Assert.Equal(Before(30), BalloonBookingReminders.Current(booking, Pickup.AddMinutes(70)));

        // 还有 65 分钟时延后 15 分钟：1 小时那次跳过，延后到的那一刻提醒，之后 30 分钟那次照常。
        var snoozed = booking with { SnoozedUntilUtc = Before(50) };
        Assert.Null(BalloonBookingReminders.Current(snoozed, Before(60)));
        Assert.Equal(Before(50), BalloonBookingReminders.Current(snoozed, Before(50)));
        Assert.Equal(Before(30), BalloonBookingReminders.Current(snoozed, Before(30)));
        // 延后到正好是下一次提醒：只算一次。
        Assert.Equal(
            [Before(60), Before(30)],
            BalloonBookingReminders.Times(booking with { SnoozedUntilUtc = Before(60) }));
    }

    [Fact]
    public void Snooze_offers_the_next_reminder_and_never_passes_the_pickup_time()
    {
        var booking = Pending();
        Assert.Equal(Before(60), BalloonBookingReminders.Next(booking, Before(118)));
        Assert.Equal(Pickup, BalloonBookingReminders.Next(booking, Before(20)));
        Assert.Null(BalloonBookingReminders.Next(booking, Pickup.AddMinutes(1)));

        Assert.True(BalloonBookingReminders.CanSnoozeUntil(booking, Before(5), Before(20)));
        Assert.False(BalloonBookingReminders.CanSnoozeUntil(booking, Pickup.AddMinutes(10), Before(20)));
        // 过点后四档都能选，最多 30 分钟。
        var late = Pickup.AddMinutes(70);
        Assert.True(BalloonBookingReminders.CanSnoozeUntil(booking, late.AddMinutes(30), late));
        Assert.False(BalloonBookingReminders.CanSnoozeUntil(booking, late.AddMinutes(31), late));
        Assert.False(BalloonBookingReminders.CanSnoozeUntil(booking, late, late));
    }

    // ---- 选取货时间 ----

    [Fact]
    public void Pickup_choices_start_thirty_minutes_from_now_and_end_fourteen_days_later()
    {
        var today = new DateOnly(2026, 12, 31);
        var (earliest, latest) = BalloonBookingPickup.Window(Morning);
        Assert.Equal("11:15 AM", BalloonBookingTime.FormatClock(earliest, Brisbane));
        Assert.Equal(today.AddDays(14), BalloonBookingTime.DateOf(latest, Brisbane));

        var dates = BalloonBookingPickup.Dates(Morning, Brisbane);
        Assert.Equal(15, dates.Count);
        Assert.Equal((today, today.AddDays(14)), (dates[0], dates[^1]));
        Assert.Equal((7, 22), (BalloonBookingPickup.Hours[0], BalloonBookingPickup.Hours[^1]));

        Assert.False(BalloonBookingPickup.IsHourEnabled(today, 10, Morning, Brisbane));
        Assert.True(BalloonBookingPickup.IsHourEnabled(today, 11, Morning, Brisbane));
        var eleven = new BalloonPickupSelection(today, 11, null);
        Assert.False(BalloonBookingPickup.IsMinuteEnabled(eleven, 10, Morning, Brisbane));
        Assert.False(BalloonBookingPickup.IsMinuteEnabled(eleven, 14, Morning, Brisbane));
        Assert.True(BalloonBookingPickup.IsMinuteEnabled(eleven, 15, Morning, Brisbane));
        // 第 14 天只到同一钟点为止。
        Assert.True(BalloonBookingPickup.IsHourEnabled(today.AddDays(14), 10, Morning, Brisbane));
        Assert.False(BalloonBookingPickup.IsHourEnabled(today.AddDays(14), 11, Morning, Brisbane));
    }

    [Fact]
    public void Choosing_an_hour_fills_a_valid_minute_and_changing_the_date_keeps_the_time()
    {
        var today = new DateOnly(2026, 12, 31);
        var start = BalloonBookingPickup.Initial(Morning, Brisbane);
        Assert.Equal(new BalloonPickupSelection(today, null, null), start);
        Assert.Null(BalloonBookingPickup.ToTime(start, Brisbane));

        var eleven = BalloonBookingPickup.WithHour(start, 11, Morning, Brisbane);
        Assert.Equal(15, eleven.Minute);
        var two = BalloonBookingPickup.WithHour(eleven, 14, Morning, Brisbane);
        Assert.Equal(new BalloonPickupSelection(today, 14, 15), two);
        Assert.Equal(
            two with { Date = new DateOnly(2027, 1, 2) },
            BalloonBookingPickup.WithDate(two, new DateOnly(2027, 1, 2), Morning, Brisbane));
        // 最后一天 14 点已经超出 14 天：钟点清掉重选。
        Assert.Equal(
            new BalloonPickupSelection(today.AddDays(14), null, null),
            BalloonBookingPickup.WithDate(two, today.AddDays(14), Morning, Brisbane));

        // 9 点里 5 分一格的都太早，也要落在能选的分钟上。
        var late = At("2026-12-31T11:28:00Z"); // 9:28 PM
        Assert.Equal(
            58,
            BalloonBookingPickup.WithHour(BalloonBookingPickup.Initial(late, Brisbane), 21, late, Brisbane).Minute);
    }

    [Fact]
    public void After_half_past_ten_at_night_the_picker_opens_on_tomorrow()
    {
        var late = At("2026-12-31T12:31:00Z"); // 10:31 PM
        Assert.False(BalloonBookingPickup.IsDateEnabled(new DateOnly(2026, 12, 31), late, Brisbane));
        Assert.Equal(new DateOnly(2027, 1, 1), BalloonBookingPickup.Initial(late, Brisbane).Date);
    }

    [Fact]
    public void Ten_minute_steps_cross_hours_and_days_but_stay_in_range()
    {
        var today = new DateOnly(2026, 12, 31);
        Assert.Equal(10, BalloonBookingPickup.AdjustMinutes);
        BalloonPickupSelection? Shift(int? hour, int? minute, int by) =>
            BalloonBookingPickup.Shift(new BalloonPickupSelection(today, hour, minute), by, Morning, Brisbane);

        Assert.Equal(new BalloonPickupSelection(today, 12, 5), Shift(11, 55, 10));
        Assert.Null(Shift(11, 20, -10));
        Assert.Equal(new BalloonPickupSelection(today.AddDays(1), 0, 5), Shift(23, 55, 10));
        Assert.Null(Shift(null, null, 10));
    }

    [Fact]
    public void Confirming_allows_the_few_minutes_spent_filling_in_the_form()
    {
        var pickup = Morning.AddMinutes(30);
        Assert.True(BalloonBookingPickup.IsSubmittable(pickup, Morning.AddMinutes(3)));
        Assert.False(BalloonBookingPickup.IsSubmittable(pickup, Morning.AddMinutes(6)));
        Assert.False(BalloonBookingPickup.IsSubmittable(Morning.AddDays(15), Morning));
    }

    // ---- 姓名、电话、备注 ----

    [Theory]
    [InlineData("0412345678", true)]
    [InlineData("0412 345 678", true)]
    [InlineData("+61 412 345 678", true)]
    [InlineData("(07) 3456 7890", true)]
    [InlineData("02-9876-5432", true)]
    [InlineData("", false)]
    [InlineData("041234567", false)]
    [InlineData("04123456789", false)]
    [InlineData("0512345678", false)]
    [InlineData("1300123456", false)]
    [InlineData("041234567a", false)]
    [InlineData("0412345678\n", true)] // 尾部换行会被当成空白去掉
    public void Phone_accepts_mobiles_and_the_four_landline_areas(string value, bool expected) =>
        Assert.Equal(expected, BalloonBookingForm.IsPhoneValid(value));

    [Fact]
    public void Phone_is_grouped_while_it_is_being_typed()
    {
        Assert.Equal("0412345678", BalloonBookingForm.NormalizePhone("+61 412-345-678"));
        Assert.Equal("0412 345 678", BalloonBookingForm.FormatPhone("0412345678"));
        Assert.Equal("07 3456 7890", BalloonBookingForm.FormatPhone("0734567890"));
        Assert.Equal("0412 3", BalloonBookingForm.FormatPhone("04123"));
    }

    [Fact]
    public void Name_and_note_keyboard_rules()
    {
        Assert.False(BalloonBookingForm.IsCustomerNameValid("  "));
        Assert.True(BalloonBookingForm.IsCustomerNameValid(new string('x', 40)));
        Assert.False(BalloonBookingForm.IsCustomerNameValid(new string('x', 41)));
        Assert.Equal("", BalloonBookingForm.Append("", ' ', 40));
        Assert.Equal("Amy ", BalloonBookingForm.Append("Amy", ' ', 40));
        Assert.Equal("Amy ", BalloonBookingForm.Append("Amy ", ' ', 40));
        Assert.Equal("ab", BalloonBookingForm.Append("ab", 'c', 2));
        Assert.Equal("a", BalloonBookingForm.Backspace("ab"));
        Assert.Equal("", BalloonBookingForm.Backspace(""));
        Assert.True(BalloonBookingForm.ShouldCapitalizeNext("", isName: false));
        Assert.True(BalloonBookingForm.ShouldCapitalizeNext("Amy ", isName: true));
        Assert.False(BalloonBookingForm.ShouldCapitalizeNext("pink ", isName: false));
        Assert.Equal("Add weight", BalloonBookingForm.AppendNotePhrase("", "Add weight"));
        Assert.Equal("Pink ribbon, Add weight", BalloonBookingForm.AppendNotePhrase("Pink ribbon", "Add weight"));
        Assert.Equal("add weight", BalloonBookingForm.AppendNotePhrase("add weight", "Add weight"));
        var full = new string('x', 75);
        Assert.Equal(full, BalloonBookingForm.AppendNotePhrase(full, "Add weight"));
    }

    // ---- 商品 ----

    [Fact]
    public void Items_outside_the_list_are_kept_apart_unless_nothing_matches()
    {
        var items = SampleItems;
        var (inflation, others) = BalloonBookingItems.Split(items, code => code == "P-BALLOON");
        Assert.Equal(["P-BALLOON"], inflation.Select(item => item.ProductCode));
        Assert.Equal(["P-PLATES"], others.Select(item => item.ProductCode));
        // 清单还没更新时，扫小票登记的订单一件都对不上：不能写「要充 0 件」。
        var (all, none) = BalloonBookingItems.Split(items, _ => false);
        Assert.Equal(2, all.Count);
        Assert.Empty(none);
        Assert.Equal("1.5", BalloonBookingItems.FormatQuantity(1.500m));
        Assert.Equal("2", BalloonBookingItems.FormatQuantity(2.000m));
    }

    // ---- 预定列表 ----

    [Fact]
    public void List_trusts_the_server_over_unchanged_local_copies()
    {
        var a = Listed("a", 1);
        var gone = Listed("gone", 1);
        var merged = BalloonBookingList.Merge(
            [Listed("b", 2), a with { Revision = 3 }],
            // gone：别的收银机已经处理掉，本机还没收到。
            [Synced(gone), Synced(a with { Status = BalloonBookingStatuses.Completed, Revision = 2 })],
            BalloonBookingStatuses.Pending,
            keyword: "");
        Assert.Equal(["a:Synced", "b:Synced"], Describe(merged));
    }

    [Fact]
    public void List_shows_what_this_till_just_did_before_the_server_catches_up()
    {
        var done = Listed("done", 1);
        var syncedDone = Listed("synced-done", 1);
        IReadOnlyList<BalloonBookingRecord> records =
        [
            new(done with { Status = BalloonBookingStatuses.Completed }, BalloonBookingSyncState.Pending),
            Synced(syncedDone with { Status = BalloonBookingStatuses.Completed, Revision = 2 }),
            new(Listed("new", 2) with { Revision = 0 }, BalloonBookingSyncState.Pending)
        ];
        Assert.Equal(
            ["kept:Synced", "new:Pending"],
            Describe(BalloonBookingList.Merge([done, syncedDone, Listed("kept", 1)], records, BalloonBookingStatuses.Pending, null)));
        Assert.Equal(
            ["done:Pending"],
            Describe(BalloonBookingList.Merge([], records, BalloonBookingStatuses.Completed, null)));
    }

    [Theory]
    [InlineData("", "sarah,tom")]
    [InlineData(" sar ", "sarah")]
    [InlineData("aa11", "tom")]
    [InlineData("0412 345", "sarah")]
    [InlineData("04", "")] // 电话少于 3 位不算
    public void List_searches_local_records_when_offline(string keyword, string expected)
    {
        IReadOnlyList<BalloonBookingRecord> records =
        [
            Synced(Listed("sarah", 1) with { CustomerName = "Sarah Chen", OrderNo = "8F2C41D7" }),
            Synced(Listed("tom", 2) with { CustomerName = "Tom", CustomerPhone = "0499000321", OrderNo = "AA11BB22" })
        ];
        var merged = BalloonBookingList.Merge(null, records, BalloonBookingStatuses.Pending, keyword);
        Assert.Equal(expected, string.Join(',', merged.Select(record => record.Booking.Note)));
    }

    [Fact]
    public void Finished_bookings_show_the_most_recent_first()
    {
        var merged = BalloonBookingList.Merge(
            [
                Listed("old", -5) with { Status = BalloonBookingStatuses.Completed },
                Listed("recent", -1) with { Status = BalloonBookingStatuses.Completed }
            ],
            [],
            BalloonBookingStatuses.Completed,
            null);
        Assert.Equal(["recent:Synced", "old:Synced"], Describe(merged));
    }

    [Fact]
    public void Pending_bookings_are_grouped_by_the_store_local_day()
    {
        // Now = 悉尼 2027-01-02 14:30。
        var groups = BalloonBookingList.GroupByDay(
            [
                Synced(Listed("yesterday", -15)), Synced(Listed("this-morning", -5)),
                Synced(Listed("tonight", 9)), Synced(Listed("tomorrow", 10))
            ],
            ListNow,
            Sydney);
        Assert.Equal(
            ["Earlier:yesterday", "Today:this-morning,tonight", "Later:tomorrow"],
            groups.Select(group =>
                $"{group.Group}:{string.Join(',', group.Records.Select(record => record.Booking.Note))}"));
        Assert.Empty(BalloonBookingList.GroupByDay([], ListNow, Sydney));
    }

    private static readonly DateTimeOffset ListNow = At("2027-01-02T03:30:00Z");

    private static DateTimeOffset Before(int minutes) => Pickup.AddMinutes(-minutes);

    private static BalloonBookingDto Pending() => Booking(Pickup, scheduledAt: Before(300));

    // 名字放在备注里，断言时一眼看得出是哪一个。
    private static BalloonBookingDto Listed(string label, int hoursFromNow) =>
        Booking(ListNow.AddHours(hoursFromNow)) with { Note = label };

    private static BalloonBookingRecord Synced(BalloonBookingDto booking) => new(booking, BalloonBookingSyncState.Synced);

    private static IEnumerable<string> Describe(IEnumerable<BalloonBookingRecord> records) =>
        records.Select(record => $"{record.Booking.Note}:{record.Sync}");
}
