using System.Globalization;
using System.IO;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.BalloonBookings;
using Microsoft.Extensions.Time.Testing;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>充气预定的本机存储与断网补传：真实建表语句、真实 SQLite，加一个按服务端规则写的假服务器。</summary>
public sealed class BalloonBookingServiceTests : IAsyncLifetime
{
    private static readonly DateTimeOffset Start = At("2027-01-02T00:00:00Z");

    private readonly FakeTimeProvider _clock = new(Start);
    private readonly FakeBalloonServer _server;
    private readonly List<string> _databases = [];

    public BalloonBookingServiceTests() => _server = new FakeBalloonServer(_clock);

    public Task InitializeAsync() => Task.CompletedTask;

    public async Task DisposeAsync()
    {
        foreach (var path in _databases)
        {
            await SqliteTestDatabaseCleanup.DeleteDatabaseFilesAsync(path);
        }
    }

    [Fact]
    public async Task Online_registration_reaches_other_tills_and_completing_there_clears_it_here()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var result = await RegisterAsync(till1);
        var booking = result.Booking!;
        Assert.True(result.Synced);
        Assert.Equal(("Test Customer", "0400000000", 1), (booking.CustomerName, booking.CustomerPhone, booking.Revision));

        await PollAsync(till2);
        Assert.Equal(BalloonBookingSyncState.Synced, Assert.Single(till2.Snapshot.Records).Sync);
        _clock.Advance(TimeSpan.FromMinutes(1));
        await till2.CompleteAsync(booking, null);
        await till2.FlushAsync();
        // 处理完并同步好的不在本机多留顾客信息。
        Assert.Empty(till2.Snapshot.Records);
        await PollAsync(till1);
        Assert.Empty(till1.Snapshot.Records);
    }

    [Fact]
    public async Task Offline_registration_survives_a_restart_and_keeps_its_own_registration_time()
    {
        _server.Offline = true;
        var till = await OpenTillAsync("POS_1");
        var result = await RegisterAsync(till, pickupAt: Start.AddMinutes(40));
        Assert.Equal((BalloonBookingRegisterStatus.Saved, false), (result.Status, result.Synced));
        Assert.Equal(BalloonBookingSyncState.Pending, Assert.Single(till.Snapshot.Records).Sync);
        await till.FlushAsync();

        // 收银程序重启：从本机库读回来。
        var restarted = await OpenTillAsync("POS_1", _databases[0]);
        Assert.Single(restarted.Snapshot.Records);
        _clock.Advance(TimeSpan.FromMinutes(20));
        _server.Offline = false;
        await restarted.FlushAsync();
        // 「至少 30 分钟后」按登记那一刻算，不按补传那一刻。
        Assert.Equal(Start, _server.Get(result.Booking!.BookingGuid).ScheduledAtUtc);
        Assert.Equal(BalloonBookingSyncState.Synced, Assert.Single(restarted.Snapshot.Records).Sync);
    }

    [Fact]
    public async Task Offline_actions_are_sent_in_order_with_rising_revisions()
    {
        _server.Offline = true;
        var till = await OpenTillAsync("POS_1");
        var booking = (await RegisterAsync(till)).Booking!;
        await till.SnoozeAsync(booking, Start.AddHours(1), null);
        await till.CompleteAsync(booking, Amy);
        await till.FlushAsync();
        _server.Offline = false;
        _server.ClearCalls();

        await till.FlushAsync();

        Assert.Equal(["create", "snooze", "complete"], _server.Calls);
        var latest = _server.Get(booking.BookingGuid);
        Assert.Equal((BalloonBookingStatuses.Completed, 3), (latest.Status, latest.Revision));
        Assert.Empty(till.Snapshot.Records);
        Assert.Null(till.Snapshot.Notice);
    }

    [Fact]
    public async Task Lost_responses_are_retried_without_being_mistaken_for_a_conflict()
    {
        var till = await OpenTillAsync("POS_1");
        var booking = (await RegisterAsync(till)).Booking!;
        await till.FlushAsync();
        _server.LoseNextResponse = true;
        await till.CompleteAsync(booking, Amy);
        await till.FlushAsync();
        await till.FlushAsync();
        Assert.Equal(2, _server.Calls.Count(call => call == "complete"));
        Assert.Null(till.Snapshot.Notice);
        Assert.Empty(till.Snapshot.Records);

        _server.LoseNextResponse = true;
        var again = await RegisterAsync(till);
        Assert.False(again.Synced);
        await till.FlushAsync();
        await till.FlushAsync();
        Assert.Equal(BalloonBookingSyncState.Synced, Assert.Single(till.Snapshot.Records).Sync);
        Assert.Equal(2, _server.Count);
    }

    [Fact]
    public async Task First_action_to_reach_the_server_wins_and_the_other_till_is_told()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var booking = (await RegisterAsync(till1)).Booking!;
        await PollAsync(till2);
        await till1.SnoozeAsync(booking, Start.AddHours(1), Amy);
        await till1.FlushAsync();

        // 第二台还没收到新状态就点了取消。
        await till2.CancelAsync(booking, BalloonBookingCancelReasons.Other, new BalloonBookingCashier("c2", "Ben"));
        await till2.FlushAsync();

        var snapshot = till2.Snapshot;
        Assert.Equal(BalloonBookingNoticeKind.Conflict, snapshot.Notice?.Kind);
        Assert.Equal("Amy", snapshot.Notice?.Booking?.UpdatedByCashierName);
        var record = Assert.Single(snapshot.Records);
        Assert.Equal(BalloonBookingStatuses.Pending, record.Booking.Status);
        Assert.Equal(Start.AddHours(1), record.Booking.SnoozedUntilUtc);
        Assert.Equal(BalloonBookingStatuses.Pending, _server.Get(booking.BookingGuid).Status);
        till2.DismissNotice();
        Assert.Null(till2.Snapshot.Notice);
    }

    [Fact]
    public async Task Polling_never_overwrites_an_action_that_is_still_waiting_to_be_sent()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var booking = (await RegisterAsync(till1)).Booking!;
        await PollAsync(till2);
        _server.Offline = true;
        await till2.CompleteAsync(booking, null);
        await till2.FlushAsync();
        _server.Offline = false;
        await till1.SnoozeAsync(booking, Start.AddHours(1), Amy);
        await till1.FlushAsync();

        await PollAsync(till2);
        Assert.Equal(BalloonBookingStatuses.Completed, Assert.Single(till2.Snapshot.Records).Booking.Status);
        await till2.FlushAsync();
        // 第一台的延后先到：第二台的「已充好」作废，不能悄悄盖掉。
        Assert.Equal(BalloonBookingStatuses.Pending, _server.Get(booking.BookingGuid).Status);
        Assert.Equal(BalloonBookingNoticeKind.Conflict, till2.Snapshot.Notice?.Kind);
    }

    [Fact]
    public async Task Booking_the_same_sale_twice_shows_the_existing_one()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var sale = Order(Start);
        var first = await RegisterAsync(till1, sale);
        var second = await RegisterAsync(till2, sale);
        Assert.Equal(BalloonBookingRegisterStatus.AlreadyBooked, second.Status);
        Assert.Equal(first.Booking!.BookingGuid, second.Booking!.BookingGuid);
        // 换成对方那一个，这台也能提醒。
        Assert.Equal(first.Booking.BookingGuid, Assert.Single(till2.Snapshot.Records).Booking.BookingGuid);
        Assert.Null(till2.Snapshot.Notice);

        // 本机已经知道有了：不用再问服务器。
        await till1.FlushAsync();
        _server.ClearCalls();
        Assert.Equal(BalloonBookingRegisterStatus.AlreadyBooked, (await RegisterAsync(till1, sale)).Status);
        Assert.Empty(_server.Calls);
    }

    [Fact]
    public async Task Two_offline_registrations_of_one_sale_leave_only_the_first_to_arrive()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var sale = Order(Start);
        _server.Offline = true;
        await RegisterAsync(till1, sale);
        await RegisterAsync(till2, sale);
        await till1.FlushAsync();
        await till2.FlushAsync();
        _server.Offline = false;
        await till1.FlushAsync();
        await till2.FlushAsync();
        Assert.Equal(1, _server.Count);
        Assert.Equal(BalloonBookingNoticeKind.OrderAlreadyBooked, till2.Snapshot.Notice?.Kind);
        Assert.Single(till2.Snapshot.Records);
    }

    [Fact]
    public async Task Refused_registration_goes_back_to_the_form_but_a_printed_one_stays_visible()
    {
        var till = await OpenTillAsync("POS_1");
        var refused = await RegisterAsync(till, pickupAt: Start.AddMinutes(10));
        Assert.Equal(
            (BalloonBookingRegisterStatus.Rejected, BalloonBookingFailure.PickupTimeInvalid),
            (refused.Status, refused.Failure));
        Assert.Empty(till.Snapshot.Records);
        Assert.Null(till.Snapshot.Notice);

        // 断网时已经打印给顾客了，补传才被拒：留在列表里标出来。
        await till.FlushAsync();
        _server.Offline = true;
        var booking = (await RegisterAsync(till, pickupAt: Start.AddMinutes(10))).Booking!;
        await till.FlushAsync();
        _server.Offline = false;
        await till.FlushAsync();
        Assert.Equal(BalloonBookingSyncState.Rejected, Assert.Single(till.Snapshot.Records).Sync);
        Assert.Equal(BalloonBookingNoticeKind.Rejected, till.Snapshot.Notice?.Kind);
        // 下一轮轮询不会把它当成「被别人处理了」删掉。
        _clock.Advance(TimeSpan.FromMinutes(1));
        await PollAsync(till);
        Assert.Single(till.Snapshot.Records);
        // 店员处理完就删，不再往服务器发。
        _server.ClearCalls();
        await till.CompleteAsync(booking, null);
        await till.FlushAsync();
        Assert.Empty(till.Snapshot.Records);
        Assert.Empty(_server.Calls);
    }

    [Fact]
    public async Task Slow_server_is_waited_for_six_seconds_only()
    {
        var till = await OpenTillAsync("POS_1");
        var gate = new TaskCompletionSource();
        _server.CreateGate = gate.Task;
        var registering = RegisterAsync(till);
        await WaitUntilAsync(() => till.Snapshot.Records.Count == 1);
        // 登记页的 6 秒等待走虚拟时间：推进到它结束为止。
        while (!registering.IsCompleted)
        {
            _clock.Advance(BalloonBookingService.RegisterWait);
            await Task.Delay(10);
        }

        var result = await registering;
        Assert.Equal((BalloonBookingRegisterStatus.Saved, false), (result.Status, result.Synced));
        gate.SetResult();
        await till.FlushAsync();
        Assert.Equal(BalloonBookingSyncState.Synced, Assert.Single(till.Snapshot.Records).Sync);
    }

    [Fact]
    public async Task Server_list_only_removes_what_it_could_have_contained()
    {
        var till = await OpenTillAsync("POS_1");
        var requestedAt = _clock.GetUtcNow();
        var beforeRegister = _server.List();
        _clock.Advance(TimeSpan.FromSeconds(1));
        await RegisterAsync(till);
        var far = (await RegisterAsync(till, pickupAt: Start.AddHours(72))).Booking!;
        // 登记之前发出去的旧列表：不能把刚登记的删掉。
        await till.AcceptServerListAsync(beforeRegister, requestedAt, _clock.GetUtcNow());
        Assert.Equal(2, till.Snapshot.Records.Count);
        _clock.Advance(TimeSpan.FromMinutes(1));
        // null = 服务端这次没查到，不是「一个都没有」。
        await till.AcceptServerListAsync(null, _clock.GetUtcNow(), _clock.GetUtcNow());
        Assert.Equal(2, till.Snapshot.Records.Count);
        // 48 小时以后的本来就不在列表里。
        _server.Delete(far.BookingGuid);
        await PollAsync(till);
        Assert.Equal(2, till.Snapshot.Records.Count);
        // 进了 48 小时范围还没出现，才算被处理掉了。
        _clock.Advance(TimeSpan.FromHours(30));
        await PollAsync(till);
        Assert.DoesNotContain(till.Snapshot.Records, record => record.Booking.BookingGuid == far.BookingGuid);
    }

    [Fact]
    public async Task Snooze_that_expired_before_it_was_sent_is_dropped_quietly()
    {
        var till = await OpenTillAsync("POS_1");
        var booking = (await RegisterAsync(till)).Booking!;
        await till.FlushAsync();
        _server.Offline = true;
        await till.SnoozeAsync(booking, Start.AddMinutes(5), null);
        await till.FlushAsync();
        _clock.Advance(TimeSpan.FromMinutes(20));
        _server.Offline = false;
        await till.FlushAsync();
        var record = Assert.Single(till.Snapshot.Records);
        Assert.Equal((BalloonBookingSyncState.Synced, null), (record.Sync, record.Booking.SnoozedUntilUtc));
        Assert.Null(till.Snapshot.Notice);
    }

    [Fact]
    public async Task Rescheduling_needs_the_server_and_a_retry_counts_as_the_same_request()
    {
        var till = await OpenTillAsync("POS_1");
        var booking = (await RegisterAsync(till)).Booking!;
        await till.FlushAsync();
        _clock.Advance(TimeSpan.FromHours(1));
        _server.LoseNextResponse = true;
        Assert.Equal(
            BalloonBookingRescheduleStatus.Offline,
            (await till.RescheduleAsync(booking, Start.AddHours(5), Amy)).Status);
        var retried = await till.RescheduleAsync(booking, Start.AddHours(5), Amy);
        Assert.Equal((BalloonBookingRescheduleStatus.Saved, 2), (retried.Status, retried.Booking!.Revision));
        // 提醒从改的那一刻重新算。
        Assert.Equal(Start.AddHours(1), Assert.Single(till.Snapshot.Records).Booking.ScheduledAtUtc);
        Assert.Equal(
            BalloonBookingRescheduleStatus.Rejected,
            (await till.RescheduleAsync(retried.Booking, _clock.GetUtcNow().AddMinutes(10), Amy)).Status);

        // 还有没传的操作、又连不上：不能改。
        _server.Offline = true;
        await till.SnoozeAsync(retried.Booking, Start.AddHours(2), null);
        await till.FlushAsync();
        Assert.Equal(
            BalloonBookingRescheduleStatus.Offline,
            (await till.RescheduleAsync(retried.Booking, Start.AddHours(6), Amy)).Status);
        // 恢复联网：先把延后传完，再改时间。
        _server.Offline = false;
        var latest = await till.RescheduleAsync(retried.Booking, Start.AddHours(6), Amy);
        Assert.Equal((BalloonBookingRescheduleStatus.Saved, 4), (latest.Status, latest.Booking!.Revision));
    }

    [Fact]
    public async Task Rescheduling_a_booking_another_till_changed_shows_the_latest_version()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var booking = (await RegisterAsync(till1)).Booking!;
        await PollAsync(till2);
        await till1.SnoozeAsync(booking, Start.AddHours(1), Amy);
        await till1.FlushAsync();

        var result = await till2.RescheduleAsync(booking, Start.AddHours(6), Amy);

        Assert.Equal(BalloonBookingRescheduleStatus.Conflict, result.Status);
        Assert.Equal(2, Assert.Single(till2.Snapshot.Records).Booking.Revision);
    }

    [Fact]
    public async Task Completed_booking_found_by_search_can_be_reopened()
    {
        var till = await OpenTillAsync("POS_1");
        var booking = (await RegisterAsync(till)).Booking!;
        await till.CompleteAsync(booking, Amy);
        await till.FlushAsync();
        // 本机已经不存它了，从服务器搜出来再改回去。
        var completed = Assert.Single(
            (await till.SearchAsync(new BalloonBookingSearchRequest(BalloonBookingStatuses.Completed))).Bookings);
        await till.ReopenAsync(completed, null);
        await till.FlushAsync();
        var record = Assert.Single(till.Snapshot.Records);
        Assert.Equal((BalloonBookingStatuses.Pending, BalloonBookingSyncState.Synced), (record.Booking.Status, record.Sync));
    }

    [Fact]
    public async Task Reprint_records_never_vouch_for_a_newer_version_from_another_till()
    {
        var till1 = await OpenTillAsync("POS_1");
        var till2 = await OpenTillAsync("POS_2");
        var booking = (await RegisterAsync(till1)).Booking!;
        await PollAsync(till2);
        _server.Offline = true;
        await till2.RecordReprintAsync(booking, null);
        await till2.CompleteAsync(booking, null);
        await till2.FlushAsync();
        _server.Offline = false;
        await till1.SnoozeAsync(booking, Start.AddHours(1), Amy);
        await till1.FlushAsync();
        await till2.FlushAsync();
        // 补打返回的是别人延后过的版本：不能拿它让后面的「已充好」蒙混过去。
        Assert.Equal(BalloonBookingStatuses.Pending, _server.Get(booking.BookingGuid).Status);
        Assert.Equal(BalloonBookingNoticeKind.Conflict, till2.Snapshot.Notice?.Kind);
    }

    [Fact]
    public async Task Changing_store_hides_and_holds_back_the_old_stores_bookings()
    {
        var authorization = new DeviceAuthorizationState();
        var till = await OpenTillAsync("POS_1", authorization: authorization);
        _server.Offline = true;
        await RegisterAsync(till);
        await till.FlushAsync();
        authorization.Set(new DeviceAuthorizationContext("POS_1", "1013", "HW", "AUTH"));
        await till.LoadAsync();
        Assert.Empty(till.Snapshot.Records);
        _server.Offline = false;
        _server.ClearCalls();
        await till.FlushAsync();
        Assert.Empty(_server.Calls);
        // 新门店登记不能和旧门店没传的操作撞序号。
        Assert.True((await RegisterAsync(till)).Synced);
        await till.FlushAsync();
        authorization.Set(new DeviceAuthorizationContext("POS_1", "1042", "HW", "AUTH"));
        await till.LoadAsync();
        Assert.Single(till.Snapshot.Records);
    }

    [Fact]
    public async Task Customer_details_are_deleted_ninety_days_after_pickup()
    {
        _server.Offline = true;
        var till = await OpenTillAsync("POS_1");
        await RegisterAsync(till);
        await till.FlushAsync();
        _clock.Advance(TimeSpan.FromDays(91));
        var later = await OpenTillAsync("POS_1", _databases[0]);
        Assert.Empty(later.Snapshot.Records);
        await using var connection = await new LocalSqliteStore(_databases[0]).OpenConnectionAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            "SELECT (SELECT COUNT(*) FROM LocalBalloonBookings) + (SELECT COUNT(*) FROM LocalBalloonBookingActions);";
        Assert.Equal(0L, Convert.ToInt64(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture));
    }

    [Fact]
    public async Task Inflation_items_are_cached_checked_every_five_minutes_and_ignore_letter_case()
    {
        var till = await OpenTillAsync("POS_1");
        Assert.False(till.IsInflationItem("P-BALLOON"));
        await till.RefreshInflationItemsAsync();
        Assert.True(till.IsInflationItem(" p-balloon "));
        await till.RefreshInflationItemsAsync();
        // 这里直接写 5 分钟，不用常量：后台页面上写的就是这个数，改间隔时要让这条测试提醒一声。
        _clock.Advance(TimeSpan.FromMinutes(5) - TimeSpan.FromSeconds(1));
        await till.RefreshInflationItemsAsync();
        Assert.Single(_server.Calls, call => call == "inflation-items");
        _clock.Advance(TimeSpan.FromSeconds(1));
        _server.ProductCodes = ["P-OTHER"];
        await till.RefreshInflationItemsAsync();
        Assert.False(till.IsInflationItem("P-BALLOON"));

        var restarted = await OpenTillAsync("POS_1", _databases[0]);
        Assert.True(restarted.IsInflationItem("P-OTHER"));
        // 存坏了当没拉过：下一轮重新拿整份。
        var store = new LocalSqliteStore(_databases[0]);
        var settings = new LocalAppSettingsRepository(store);
        await settings.SetValueAsync(LocalBalloonBookingRepository.InflationItemsKey, "{broken");
        Assert.Null(await new LocalBalloonBookingRepository(store, settings).LoadInflationItemsAsync());
    }

    [Fact]
    public async Task Store_time_zone_comes_from_the_server_and_is_not_carried_to_another_store()
    {
        var authorization = new DeviceAuthorizationState();
        var till = await OpenTillAsync("POS_1", authorization: authorization);
        Assert.Null(till.Snapshot.TimeZoneId);
        await till.RefreshInflationItemsAsync();
        Assert.Equal(Sydney, till.Snapshot.TimeZoneId);

        // 重启后不用等联网就知道本店时区；清单内容没有丢。
        var restarted = await OpenTillAsync("POS_1", _databases[0], authorization);
        Assert.Equal(Sydney, restarted.Snapshot.TimeZoneId);
        authorization.Set(new DeviceAuthorizationContext("POS_1", "1013", "HW", "AUTH"));
        await restarted.LoadAsync();
        Assert.Null(restarted.Snapshot.TimeZoneId);
        _server.TimeZoneId = "Australia/Melbourne";
        await restarted.RefreshInflationItemsAsync();
        Assert.Equal("Australia/Melbourne", restarted.Snapshot.TimeZoneId);
        Assert.True(restarted.IsInflationItem("P-BALLOON"));
        // 旧服务端没有这一项：保留手里的。
        _server.TimeZoneId = null;
        _clock.Advance(BalloonBookingService.InflationItemsInterval);
        await restarted.RefreshInflationItemsAsync();
        Assert.Equal("Australia/Melbourne", restarted.Snapshot.TimeZoneId);
    }

    [Fact]
    public async Task Reminders_follow_the_server_clock_and_small_jitter_is_ignored()
    {
        var till = await OpenTillAsync("POS_1");
        await till.AcceptServerListAsync([], Start, Start.AddMinutes(10));
        Assert.Equal(Start.AddMinutes(10), till.ServerNow);
        var changes = 0;
        till.Changed += (_, _) => changes++;
        await till.AcceptServerListAsync([], Start, Start.AddMinutes(10).AddMilliseconds(300));
        Assert.Equal(0, changes);
        // 登记时间也按服务器时间，收银机时钟慢 10 分钟也不会算错。
        var booking = (await RegisterAsync(till)).Booking!;
        Assert.Equal(BalloonBookingRegisterStatus.AlreadyBooked, (await RegisterAsync(till, SaleOf(booking))).Status);
    }

    [Fact]
    public async Task Switch_changes_are_announced_once_and_a_faulty_listener_cannot_break_saving()
    {
        var settings = new FakeBalloonSwitch();
        var till = await OpenTillAsync("POS_1", settings: settings);
        var changes = 0;
        till.Changed += (_, _) =>
        {
            changes++;
            throw new InvalidOperationException("ui");
        };
        settings.Set(false);
        settings.Set(false);
        Assert.False(till.IsEnabled);
        Assert.Equal(1, changes);
        settings.Set(true);
        Assert.Equal(BalloonBookingRegisterStatus.Saved, (await RegisterAsync(till)).Status);
    }

    [Fact]
    public async Task Unregistered_till_cannot_save_and_loads_nothing()
    {
        var till = await OpenTillAsync("POS_1", authorization: new DeviceAuthorizationState(), isAuthorized: false);
        Assert.Empty(till.Snapshot.Records);
        await Assert.ThrowsAsync<InvalidOperationException>(() => RegisterAsync(till));
    }

    private static BalloonBookingOrder SaleOf(BalloonBookingDto booking) =>
        new(booking.OrderGuid, booking.OrderNo, Start, 44.97m, booking.Items);

    private async Task<BalloonBookingService> OpenTillAsync(
        string deviceCode,
        string? databasePath = null,
        DeviceAuthorizationState? authorization = null,
        FakeBalloonSwitch? settings = null,
        bool isAuthorized = true)
    {
        if (databasePath is null)
        {
            databasePath = Path.Combine(Path.GetTempPath(), $"hbpos-balloon-{Guid.NewGuid():N}.db");
            _databases.Add(databasePath);
        }

        authorization ??= new DeviceAuthorizationState();
        if (isAuthorized && authorization.Current is null)
        {
            authorization.Set(new DeviceAuthorizationContext(deviceCode, "1042", "HW", "AUTH"));
        }

        var store = new LocalSqliteStore(databasePath);
        await new LocalSchemaService(store).InitializeAsync();
        var till = new BalloonBookingService(
            _server,
            new LocalBalloonBookingRepository(store, new LocalAppSettingsRepository(store)),
            authorization,
            settings ?? new FakeBalloonSwitch(),
            _clock);
        await till.LoadAsync();
        return till;
    }

    private Task PollAsync(BalloonBookingService till) =>
        till.AcceptServerListAsync(_server.List(), _clock.GetUtcNow(), _clock.GetUtcNow());

    private static Task<BalloonBookingRegisterResult> RegisterAsync(
        BalloonBookingService till,
        BalloonBookingOrder? order = null,
        DateTimeOffset? pickupAt = null) =>
        till.RegisterAsync(new BalloonBookingRegisterInput(
            order ?? Order(Start),
            pickupAt ?? Start.AddHours(3),
            " Test  Customer ",
            "0400 000 000",
            "",
            Amy));
}
