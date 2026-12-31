using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Api.Tests;

/// <summary>
/// 气球充气预定的规则：登记内容校验、30 分钟到 14 天（断网补传按登记那一刻算）、一张订单一个预定、
/// 多台收银机同时处理以先到为准、重发不会误报「已被别人处理」。
/// </summary>
public sealed class BalloonBookingServiceTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 31, 1, 0, 0, TimeSpan.Zero);
    private static readonly BalloonBookingScope Till1 = new("1042", "POS_1042_01");
    private static readonly BalloonBookingScope Till2 = new("1042", "POS_1042_02");
    private static readonly BalloonBookingScope OtherStore = new("1013", "POS_1013_01");

    private readonly FakeBalloonBookingRepository repository = new();
    private readonly BalloonBookingClock clock = new(Now);
    private readonly BalloonBookingService service;

    public BalloonBookingServiceTests()
    {
        service = new BalloonBookingService(repository, new StubStoreTimeZoneResolver(TimeZoneInfo.FindSystemTimeZoneById("Australia/Brisbane")), clock);
    }

    [Fact]
    public async Task 登记_规整内容并带上门店时区()
    {
        var request = Request(pickup: Now.AddHours(3)) with
        {
            CustomerName = "  Amy\n Chen ",
            CustomerPhone = "+61 412-345 678",
            Note = "  Call   first ",
        };

        var result = await service.CreateAsync(Till1, request, CancellationToken.None);

        Assert.True(result.Success);
        var booking = result.Booking!;
        Assert.Equal("Amy Chen", booking.CustomerName);
        Assert.Equal("0412345678", booking.CustomerPhone);
        Assert.Equal("Call first", booking.Note);
        Assert.Equal("Australia/Brisbane", booking.TimeZoneId);
        Assert.Equal(BalloonBookingStatuses.Pending, booking.Status);
        Assert.Equal(1, booking.Revision);
        Assert.Equal(Now.AddHours(3), booking.PickupAtUtc);
        Assert.Equal(TimeSpan.Zero, booking.PickupAtUtc.Offset);
        Assert.Equal(request.Items, booking.Items);
        Assert.Equal((Till1.DeviceCode, "Leo"), (booking.CreatedByDeviceCode, booking.CreatedByCashierName));
        Assert.Equal(BalloonBookingEventTypes.Created, Assert.Single(repository.Events).Write.EventType);
    }

    [Theory]
    // 放宽 5 分钟：填表花了几分钟，刚好不足 30 分钟的不让店员重填。
    [InlineData(25, true)]
    [InlineData(24, false)]
    [InlineData(14 * 24 * 60, true)]
    [InlineData(14 * 24 * 60 + 6, false)]
    [InlineData(-10, false)]
    public async Task 登记_取货时间必须在30分钟到14天之内(int minutes, bool allowed)
    {
        var result = await service.CreateAsync(Till1, Request(pickup: Now.AddMinutes(minutes)), CancellationToken.None);

        Assert.Equal(allowed ? null : BalloonBookingErrorCodes.PickupTimeInvalid, result.ErrorCode);
    }

    [Fact]
    public async Task 登记_断网补传按登记那一刻算_即使现在已经不足30分钟甚至过了点()
    {
        // 40 分钟前断网登记、当时是 40 分钟后取货，现在联网补传时已经到点了。
        var request = Request(pickup: Now) with { RegisteredAtUtc = Now.AddMinutes(-40) };

        var result = await service.CreateAsync(Till1, request, CancellationToken.None);

        Assert.True(result.Success);
        // 提醒的起算点也是登记那一刻，否则各台机器会算错「哪几次提醒已经错过」。
        Assert.Equal(Now.AddMinutes(-40), result.Booking!.ScheduledAtUtc);
        Assert.Equal(Now, result.Booking.CreatedAtUtc);
    }

    [Fact]
    public async Task 登记_收银机时钟快了不能放松30分钟的限制()
    {
        var request = Request(pickup: Now.AddMinutes(10)) ;
        Assert.Equal(BalloonBookingErrorCodes.PickupTimeInvalid, (await service.CreateAsync(Till1, request, CancellationToken.None)).ErrorCode);

        var ahead = Request(pickup: Now.AddHours(2)) with { RegisteredAtUtc = Now.AddHours(1) };
        Assert.Equal(Now, (await service.CreateAsync(Till1, ahead, CancellationToken.None)).Booking!.ScheduledAtUtc);
    }

    [Theory]
    [InlineData("0412345678", true)]
    [InlineData("(07) 3123 4567", true)]
    [InlineData("02.9123.4567", true)]
    [InlineData("0512345678", false)]
    [InlineData("041234567", false)]
    [InlineData("04123456789", false)]
    [InlineData("1300123456", false)]
    [InlineData("04１2345678", false)]
    [InlineData("", false)]
    public async Task 登记_电话要是澳洲手机或座机(string phone, bool allowed)
    {
        var result = await service.CreateAsync(Till1, Request() with { CustomerPhone = phone }, CancellationToken.None);

        Assert.Equal(allowed ? null : BalloonBookingErrorCodes.Invalid, result.ErrorCode);
    }

    [Fact]
    public async Task 登记_必填项和长度()
    {
        var bad = new[]
        {
            Request() with { BookingGuid = Guid.Empty },
            Request() with { OrderGuid = Guid.Empty },
            Request() with { OrderNo = " " },
            Request() with { CustomerName = "   " },
            Request() with { CustomerName = new string('A', 41) },
            Request() with { Note = new string('A', 81) },
            Request() with { CashierId = "" },
            Request() with { CashierName = " " },
            Request() with { Items = null! },
            Request() with { Items = [new BalloonBookingItemDto("", null, "x", 1)] },
            Request() with { Items = [.. Enumerable.Repeat(new BalloonBookingItemDto("P1", null, "x", 1), 201)] },
        };

        foreach (var request in bad)
        {
            Assert.Equal(BalloonBookingErrorCodes.Invalid, (await service.CreateAsync(Till1, request, CancellationToken.None)).ErrorCode);
        }

        Assert.Empty(repository.Events);
        // 刚好到上限的可以。
        Assert.True((await service.CreateAsync(
            Till1,
            Request() with { CustomerName = new string('A', 40), Note = new string('A', 80) },
            CancellationToken.None)).Success);
    }

    [Fact]
    public async Task 登记_重复提交返回第一次的结果_哪怕现在已经不满足时间限制()
    {
        var request = Request(pickup: Now.AddMinutes(30));
        var first = await service.CreateAsync(Till1, request, CancellationToken.None);
        clock.Now = Now.AddHours(1);

        var again = await service.CreateAsync(Till1, request, CancellationToken.None);

        Assert.True(again.Success);
        Assert.Equal(first.Booking!.CreatedAtUtc, again.Booking!.CreatedAtUtc);
        Assert.Single(repository.Events);
        // 别的门店拿着同一个编号什么也看不到。
        Assert.Equal(BalloonBookingErrorCodes.NotFound, (await service.CreateAsync(OtherStore, request, CancellationToken.None)).ErrorCode);
    }

    [Fact]
    public async Task 登记_一张订单只能有一个没取消的预定_取消后可以重新登记()
    {
        var orderGuid = Guid.NewGuid();
        var first = (await service.CreateAsync(Till1, Request() with { OrderGuid = orderGuid }, CancellationToken.None)).Booking!;

        var second = await service.CreateAsync(Till2, Request() with { OrderGuid = orderGuid }, CancellationToken.None);
        Assert.Equal(BalloonBookingErrorCodes.OrderAlreadyBooked, second.ErrorCode);
        Assert.Equal(first.BookingGuid, second.Booking!.BookingGuid);

        await service.CancelAsync(Till1, first.BookingGuid, Cancel(first.Revision), CancellationToken.None);
        Assert.True((await service.CreateAsync(Till2, Request() with { OrderGuid = orderGuid }, CancellationToken.None)).Success);
    }

    [Fact]
    public async Task 登记_写入前被另一台抢先_返回抢先的那个()
    {
        var orderGuid = Guid.NewGuid();
        var rival = Request() with { OrderGuid = orderGuid };
        repository.BeforeWrite = () => service.CreateAsync(Till2, rival, CancellationToken.None).GetAwaiter().GetResult();

        var result = await service.CreateAsync(Till1, Request() with { OrderGuid = orderGuid }, CancellationToken.None);

        Assert.Equal(BalloonBookingErrorCodes.OrderAlreadyBooked, result.ErrorCode);
        Assert.Equal(rival.BookingGuid, result.Booking!.BookingGuid);
    }

    [Fact]
    public async Task 已充好_不用登录_记下设备_并清掉延后()
    {
        var booking = await CreateAsync();
        booking = (await service.SnoozeAsync(Till1, booking.BookingGuid, Snooze(booking.Revision, Now.AddMinutes(10)), CancellationToken.None)).Booking!;

        var result = await service.CompleteAsync(Till2, booking.BookingGuid, Act(booking.Revision), CancellationToken.None);

        Assert.True(result.Success);
        Assert.Equal(BalloonBookingStatuses.Completed, result.Booking!.Status);
        Assert.Null(result.Booking.SnoozedUntilUtc);
        Assert.Equal(3, result.Booking.Revision);
        Assert.Equal(Till2.DeviceCode, result.Booking.UpdatedByDeviceCode);
        Assert.Null(result.Booking.UpdatedByCashierName);
    }

    [Fact]
    public async Task 两台同时处理_先到的算数_后到的拿到最新状态()
    {
        var booking = await CreateAsync();
        await service.CompleteAsync(
            Till1, booking.BookingGuid, new BalloonBookingActionRequest(Guid.NewGuid(), 1, "C1", "Leo"), CancellationToken.None);

        var late = await service.SnoozeAsync(Till2, booking.BookingGuid, Snooze(1, Now.AddMinutes(10)), CancellationToken.None);

        Assert.Equal(BalloonBookingErrorCodes.Conflict, late.ErrorCode);
        Assert.Equal(BalloonBookingStatuses.Completed, late.Booking!.Status);
        Assert.Equal("Leo", late.Booking.UpdatedByCashierName);
        Assert.Equal(2, repository.Events.Count);
    }

    [Fact]
    public async Task 读完到写入之间被抢先_同样报冲突不覆盖()
    {
        var booking = await CreateAsync();
        repository.BeforeWrite = () => service.CancelAsync(Till2, booking.BookingGuid, Cancel(1), CancellationToken.None).GetAwaiter().GetResult();

        var result = await service.CompleteAsync(Till1, booking.BookingGuid, Act(1), CancellationToken.None);

        Assert.Equal(BalloonBookingErrorCodes.Conflict, result.ErrorCode);
        Assert.Equal(BalloonBookingStatuses.Cancelled, repository.Row(booking.BookingGuid).Status);
    }

    [Fact]
    public async Task 响应丢了重发同一次点击_算成功_不误报已被处理()
    {
        var booking = await CreateAsync();
        var action = Act(1);
        await service.CompleteAsync(Till1, booking.BookingGuid, action, CancellationToken.None);

        var again = await service.CompleteAsync(Till1, booking.BookingGuid, action, CancellationToken.None);

        Assert.True(again.Success);
        Assert.Equal(2, again.Booking!.Revision);
        Assert.Equal(2, repository.Events.Count);
        // 换一次点击就是真的冲突了。
        Assert.Equal(
            BalloonBookingErrorCodes.Conflict,
            (await service.CompleteAsync(Till1, booking.BookingGuid, Act(1), CancellationToken.None)).ErrorCode);
    }

    [Fact]
    public async Task 改回待充气_只对已充好有效()
    {
        var booking = await CreateAsync();
        Assert.Equal(
            BalloonBookingErrorCodes.Conflict,
            (await service.ReopenAsync(Till1, booking.BookingGuid, Act(1), CancellationToken.None)).ErrorCode);

        await service.CompleteAsync(Till1, booking.BookingGuid, Act(1), CancellationToken.None);
        var reopened = await service.ReopenAsync(Till1, booking.BookingGuid, Act(2), CancellationToken.None);
        Assert.Equal(BalloonBookingStatuses.Pending, reopened.Booking!.Status);

        await service.CancelAsync(Till1, booking.BookingGuid, Cancel(3), CancellationToken.None);
        Assert.Equal(
            BalloonBookingErrorCodes.Conflict,
            (await service.ReopenAsync(Till1, booking.BookingGuid, Act(4), CancellationToken.None)).ErrorCode);
    }

    [Theory]
    // 现在离取货 60 分钟：最晚只能延到取货时间。
    [InlineData(0, 60, true)]
    [InlineData(0, 61, false)]
    [InlineData(0, -5, false)]
    // 已经过点 10 分钟：从现在起最多 30 分钟（容 1 分钟时钟误差）。
    [InlineData(70, 100, true)]
    [InlineData(70, 102, false)]
    [InlineData(70, 65, false)]
    public async Task 延后_取货前不能延过取货时间_过点后最多再延30分钟(int nowMinutes, int untilMinutes, bool allowed)
    {
        var booking = await CreateAsync(Now.AddMinutes(60));
        clock.Now = Now.AddMinutes(nowMinutes);

        var result = await service.SnoozeAsync(Till1, booking.BookingGuid, Snooze(1, Now.AddMinutes(untilMinutes)), CancellationToken.None);

        if (allowed)
        {
            Assert.Equal(Now.AddMinutes(untilMinutes), result.Booking!.SnoozedUntilUtc);
            Assert.Equal(booking.PickupAtUtc, result.Booking.PickupAtUtc);
        }
        else
        {
            Assert.Equal(BalloonBookingErrorCodes.SnoozeTimeInvalid, result.ErrorCode);
            Assert.Equal(1, repository.Row(booking.BookingGuid).Revision);
        }
    }

    [Fact]
    public async Task 改取货时间_重新计提醒_延后作废_时间照样要在范围内()
    {
        var booking = await CreateAsync();
        await service.SnoozeAsync(Till1, booking.BookingGuid, Snooze(1, Now.AddMinutes(10)), CancellationToken.None);
        clock.Now = Now.AddMinutes(20);

        var tooSoon = await service.RescheduleAsync(Till1, booking.BookingGuid, Reschedule(2, clock.Now.AddMinutes(10)), CancellationToken.None);
        Assert.Equal(BalloonBookingErrorCodes.PickupTimeInvalid, tooSoon.ErrorCode);

        var result = await service.RescheduleAsync(Till1, booking.BookingGuid, Reschedule(2, clock.Now.AddHours(5)), CancellationToken.None);
        Assert.Equal(clock.Now.AddHours(5), result.Booking!.PickupAtUtc);
        Assert.Equal(clock.Now, result.Booking.ScheduledAtUtc);
        Assert.Null(result.Booking.SnoozedUntilUtc);
        Assert.Equal(Now, result.Booking.CreatedAtUtc);
    }

    [Fact]
    public async Task 取消和改时间要有收银员_取消原因只认四种()
    {
        var booking = await CreateAsync();

        Assert.Equal(BalloonBookingErrorCodes.Invalid, (await service.CancelAsync(
            Till1, booking.BookingGuid, Cancel(1) with { CashierId = "" }, CancellationToken.None)).ErrorCode);
        Assert.Equal(BalloonBookingErrorCodes.Invalid, (await service.RescheduleAsync(
            Till1, booking.BookingGuid, Reschedule(1, Now.AddHours(4)) with { CashierName = " " }, CancellationToken.None)).ErrorCode);
        Assert.Equal(BalloonBookingErrorCodes.Invalid, (await service.CancelAsync(
            Till1, booking.BookingGuid, Cancel(1) with { Reason = "refund" }, CancellationToken.None)).ErrorCode);
        Assert.Equal(1, repository.Row(booking.BookingGuid).Revision);

        var cancelled = await service.CancelAsync(Till1, booking.BookingGuid, Cancel(1), CancellationToken.None);
        Assert.Equal(BalloonBookingCancelReasons.CustomerDeclined, cancelled.Booking!.CancelReason);
    }

    [Fact]
    public async Task 别的门店看不到也改不了()
    {
        var booking = await CreateAsync();

        Assert.Equal(BalloonBookingErrorCodes.NotFound, (await service.CompleteAsync(OtherStore, booking.BookingGuid, Act(1), CancellationToken.None)).ErrorCode);
        Assert.Equal(BalloonBookingErrorCodes.NotFound, (await service.RecordReprintAsync(
            OtherStore, booking.BookingGuid, new BalloonBookingReprintRequest(Guid.NewGuid()), CancellationToken.None)).ErrorCode);
        Assert.Empty(await service.GetPendingAsync(OtherStore.StoreCode, CancellationToken.None));
    }

    [Fact]
    public async Task 补打只留记录_不改版本号_同一次点击只记一次()
    {
        var booking = await CreateAsync();
        var reprint = new BalloonBookingReprintRequest(Guid.NewGuid());

        var result = await service.RecordReprintAsync(Till2, booking.BookingGuid, reprint, CancellationToken.None);
        await service.RecordReprintAsync(Till2, booking.BookingGuid, reprint, CancellationToken.None);

        Assert.Equal(1, result.Booking!.Revision);
        Assert.Equal(
            [BalloonBookingEventTypes.Created, BalloonBookingEventTypes.Reprinted],
            repository.Events.Select(item => item.Write.EventType));
    }

    [Fact]
    public async Task 没带操作编号的请求直接拒绝()
    {
        var booking = await CreateAsync();

        Assert.Equal(BalloonBookingErrorCodes.Invalid, (await service.CompleteAsync(
            Till1, booking.BookingGuid, new BalloonBookingActionRequest(Guid.Empty, 1), CancellationToken.None)).ErrorCode);
    }

    [Fact]
    public async Task 轮询只带48小时内的()
    {
        await CreateAsync();

        Assert.Single(await service.GetPendingAsync(Till1.StoreCode, CancellationToken.None));
        Assert.Equal(Now.AddHours(48).UtcDateTime, repository.LastPendingBefore);
    }

    [Theory]
    [InlineData("0412 345", "0412345")]
    [InlineData("678", "678")]
    // 数字太少、或根本不是电话的，不拿去配电话。
    [InlineData("67", null)]
    [InlineData("Amy", null)]
    public async Task 搜索_关键字里的数字才拿去配电话(string keyword, string? phoneKeyword)
    {
        await service.SearchAsync(Till1, new BalloonBookingSearchRequest(Keyword: keyword), CancellationToken.None);

        Assert.Equal(keyword, repository.LastSearch!.Keyword);
        Assert.Equal(phoneKeyword, repository.LastSearch.PhoneKeyword);
    }

    [Fact]
    public async Task 搜索_多取一行判断后面还有没有()
    {
        await CreateAsync();
        await CreateAsync();

        var page = await service.SearchAsync(Till1, new BalloonBookingSearchRequest(Status: "pending", Limit: 1), CancellationToken.None);
        Assert.Single(page.Bookings);
        Assert.True(page.HasMore);
        Assert.Equal(BalloonBookingStatuses.Pending, repository.LastSearch!.Status);

        var all = await service.SearchAsync(Till1, new BalloonBookingSearchRequest(Limit: 100_000), CancellationToken.None);
        Assert.False(all.HasMore);
        Assert.Equal(BalloonBookingContractConstants.MaximumSearchResults + 1, repository.LastSearch.Take);
    }

    [Fact]
    public async Task 充气商品清单_指纹不受顺序影响_没变就不回内容()
    {
        repository.ProductCodes.AddRange(["P2", " P1 ", "P2", ""]);
        var first = await service.GetInflationItemsAsync(Till1.StoreCode, null, CancellationToken.None);
        Assert.Equal(["P1", "P2"], first.ProductCodes);

        repository.ProductCodes.Clear();
        repository.ProductCodes.AddRange(["P1", "P2"]);
        var same = await service.GetInflationItemsAsync(Till1.StoreCode, first.Hash, CancellationToken.None);
        Assert.False(same.Changed);
        Assert.Null(same.ProductCodes);
        // 门店时区每次都带：清单没变的收银机也要拿得到。
        Assert.Equal("Australia/Brisbane", same.TimeZoneId);

        repository.ProductCodes.Clear();
        var empty = await service.GetInflationItemsAsync(Till1.StoreCode, first.Hash, CancellationToken.None);
        Assert.True(empty.Changed);
        Assert.Empty(empty.ProductCodes!);
    }

    private async Task<BalloonBookingDto> CreateAsync(DateTimeOffset? pickup = null) =>
        (await service.CreateAsync(Till1, Request(pickup), CancellationToken.None)).Booking!;

    private static BalloonBookingCreateRequest Request(DateTimeOffset? pickup = null) => new(
        Guid.NewGuid(),
        Guid.NewGuid(),
        "1042-01-000123",
        pickup ?? Now.AddHours(3),
        "Amy",
        "0412345678",
        null,
        [new BalloonBookingItemDto("P-L301", "L301", "Balloon bouquet", 2, 19.98m)],
        19.98m,
        Now,
        "C1",
        "Leo");

    private static BalloonBookingActionRequest Act(int revision) => new(Guid.NewGuid(), revision);

    private static BalloonBookingSnoozeRequest Snooze(int revision, DateTimeOffset until) => new(Guid.NewGuid(), revision, until);

    private static BalloonBookingRescheduleRequest Reschedule(int revision, DateTimeOffset pickup) =>
        new(Guid.NewGuid(), revision, pickup, "C1", "Leo");

    private static BalloonBookingCancelRequest Cancel(int revision) =>
        new(Guid.NewGuid(), revision, BalloonBookingCancelReasons.CustomerDeclined, "C1", "Leo");
}
