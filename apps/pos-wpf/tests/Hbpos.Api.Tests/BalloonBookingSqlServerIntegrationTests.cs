using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Api.Tests;

/// <summary>
/// 真实 SQL Server 上验证气球预定的原生 SQL：建表可重复执行、并发靠 Revision 和唯一索引兜住、
/// 预定与操作记录同进同退、到期只清姓名和电话。这些都要数据库真正执行才能证明。
/// </summary>
[Collection(DeviceActivationSqlServerCollection.Name)]
[Trait("Category", "SQL")]
public sealed class BalloonBookingSqlServerIntegrationTests(DeviceActivationSqlServerFixture fixture)
{
    private const string Store = "S01";
    private static readonly DateTime Now = new(2026, 12, 31, 1, 0, 0, DateTimeKind.Utc);

    [DeviceActivationSqlServerFact]
    public async Task 建表可重复执行_写入读回一致_重复编号或同一订单写不进去()
    {
        var repository = await ArrangeAsync();
        var booking = Booking();
        Assert.True(await repository.TryInsertAsync(booking, Write(booking.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None));

        var stored = await repository.GetAsync(booking.BookingGuid, CancellationToken.None);
        Assert.Equal(Unspecified(booking), Unspecified(stored!));
        Assert.Equal(
            booking.BookingGuid,
            (await repository.GetActiveByOrderAsync(Store, booking.OrderGuid, CancellationToken.None))!.BookingGuid);

        // 同一个编号、同一张订单都写不进去，而且不留下孤零零的操作记录。
        Assert.False(await repository.TryInsertAsync(
            booking with { OrderGuid = Guid.NewGuid() }, Write(Guid.NewGuid(), BalloonBookingEventTypes.Created), CancellationToken.None));
        var sameOrder = Booking() with { OrderGuid = booking.OrderGuid };
        Assert.False(await repository.TryInsertAsync(sameOrder, Write(sameOrder.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None));
        Assert.Equal(1, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_BalloonBookingEvent];"));

        // 取消之后同一张订单可以重新登记。
        var cancelled = booking with { Status = BalloonBookingStatuses.Cancelled, CancelReason = "Other", Revision = 2 };
        Assert.True(await repository.TryUpdateAsync(cancelled, 1, Write(Guid.NewGuid(), BalloonBookingEventTypes.Cancelled), CancellationToken.None));
        Assert.True(await repository.TryInsertAsync(sameOrder, Write(sameOrder.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None));
    }

    [DeviceActivationSqlServerFact]
    public async Task 多台同时处理只有一台成功_操作记录和结果一致()
    {
        var repository = await ArrangeAsync();
        var booking = Booking();
        await repository.TryInsertAsync(booking, Write(booking.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None);

        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(async index =>
        {
            // 每台收银机各用自己的连接。
            var own = new SqlSugarBalloonBookingRepository(fixture.CreateContext());
            var next = booking with { Status = BalloonBookingStatuses.Completed, Revision = 2, UpdatedByDeviceCode = $"POS{index}" };
            var action = Guid.NewGuid();
            var updated = await own.TryUpdateAsync(
                next, 1, Write(action, BalloonBookingEventTypes.Completed) with { DeviceCode = $"POS{index}" }, CancellationToken.None);
            return (Device: $"POS{index}", Action: action, Updated: updated);
        }));

        var winner = Assert.Single(results, result => result.Updated);
        var stored = (await repository.GetAsync(booking.BookingGuid, CancellationToken.None))!;
        Assert.Equal((2, winner.Device), (stored.Revision, stored.UpdatedByDeviceCode));
        Assert.Equal(2, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_BalloonBookingEvent];"));
        foreach (var result in results)
        {
            Assert.Equal(result.Updated, await repository.HasActionAsync(booking.BookingGuid, result.Action, CancellationToken.None));
        }
    }

    [DeviceActivationSqlServerFact]
    public async Task 同一次点击写两次_第二次整笔回滚()
    {
        var repository = await ArrangeAsync();
        var booking = Booking();
        await repository.TryInsertAsync(booking, Write(booking.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None);
        var action = Guid.NewGuid();
        Assert.True(await repository.TryUpdateAsync(
            booking with { SnoozedUntilUtc = Now.AddMinutes(10), Revision = 2 }, 1, Write(action, BalloonBookingEventTypes.Snoozed), CancellationToken.None));

        Assert.False(await repository.TryUpdateAsync(
            booking with { SnoozedUntilUtc = Now.AddMinutes(20), Revision = 3 }, 2, Write(action, BalloonBookingEventTypes.Snoozed), CancellationToken.None));

        var stored = (await repository.GetAsync(booking.BookingGuid, CancellationToken.None))!;
        Assert.Equal((2, Now.AddMinutes(10)), (stored.Revision, stored.SnoozedUntilUtc!.Value));

        // 补打重复提交只记一次。
        var reprint = Write(Guid.NewGuid(), BalloonBookingEventTypes.Reprinted);
        await repository.AppendEventAsync(stored, reprint, CancellationToken.None);
        await repository.AppendEventAsync(stored, reprint, CancellationToken.None);
        Assert.Equal(3, await fixture.ScalarIntAsync("SELECT COUNT(*) FROM [dbo].[POSM_BalloonBookingEvent];"));
    }

    [DeviceActivationSqlServerFact]
    public async Task 轮询和搜索的条件与顺序()
    {
        var repository = await ArrangeAsync();
        var soon = Booking() with { PickupAtUtc = Now.AddHours(1), CustomerName = "Amy 100%", CustomerPhone = "0412345678", OrderNo = "A-1" };
        var later = Booking() with { PickupAtUtc = Now.AddHours(5), CustomerName = "Bob", CustomerPhone = "0733334444", OrderNo = "A-2" };
        var overdue = Booking() with { PickupAtUtc = Now.AddDays(-2), CustomerName = "Cat", OrderNo = "A-3" };
        var far = Booking() with { PickupAtUtc = Now.AddDays(5), CustomerName = "Dan", OrderNo = "A-4" };
        var done = Booking() with { Status = BalloonBookingStatuses.Completed, PickupAtUtc = Now.AddHours(2), CustomerName = "Eve", OrderNo = "A-5" };
        var otherStore = Booking() with { StoreCode = "S02", OrderNo = "B-1" };
        foreach (var booking in new[] { later, soon, far, done, overdue, otherStore })
        {
            Assert.True(await repository.TryInsertAsync(booking, Write(booking.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None));
        }

        var pending = await repository.GetPendingAsync(Store, Now.AddHours(48), CancellationToken.None);
        Assert.Equal(["A-3", "A-1", "A-2"], pending.Select(row => row.OrderNo));

        async Task<string[]> SearchAsync(BalloonBookingSearchCriteria criteria) =>
            [.. (await repository.SearchAsync(criteria, CancellationToken.None)).Select(row => row.OrderNo)];
        var all = new BalloonBookingSearchCriteria(Store, null, null, null, null, null, null, 50);
        // 待充气的从早到晚，其余从晚到早。
        Assert.Equal(["A-3", "A-1", "A-2", "A-4"], await SearchAsync(all with { Status = BalloonBookingStatuses.Pending }));
        Assert.Equal(["A-4", "A-2", "A-5", "A-1", "A-3"], await SearchAsync(all));
        Assert.Equal(["A-4", "A-2"], await SearchAsync(all with { Take = 2 }));
        Assert.Equal(["A-5", "A-1"], await SearchAsync(all with { PickupFromUtc = Now, PickupToUtc = Now.AddHours(5) }));
        Assert.Equal(["A-2"], await SearchAsync(all with { OrderGuid = later.OrderGuid }));
        // 关键字按原样匹配：% 不是通配符。
        Assert.Equal(["A-1"], await SearchAsync(all with { Keyword = "100%" }));
        Assert.Empty(await SearchAsync(all with { Keyword = "%" + "zzz" }));
        Assert.Equal(["A-1"], await SearchAsync(all with { Keyword = "amy" }));
        Assert.Equal(["A-2"], await SearchAsync(all with { Keyword = "3333 4444", PhoneKeyword = "33334444" }));
    }

    [DeviceActivationSqlServerFact]
    public async Task 到期只清姓名和电话_分批_清过的不再碰()
    {
        var repository = await ArrangeAsync();
        var old = Enumerable.Range(0, 3).Select(index => Booking() with
        {
            PickupAtUtc = Now.AddDays(-91 - index), Status = BalloonBookingStatuses.Completed, Note = "Call first"
        }).ToList();
        var recent = Booking() with { PickupAtUtc = Now.AddDays(-89) };
        foreach (var booking in old.Append(recent))
        {
            await repository.TryInsertAsync(booking, Write(booking.BookingGuid, BalloonBookingEventTypes.Created), CancellationToken.None);
        }

        Assert.Equal(2, await repository.ClearPersonalDataAsync(Now.AddDays(-90), Now, 2, CancellationToken.None));
        Assert.Equal(1, await repository.ClearPersonalDataAsync(Now.AddDays(-90), Now, 2, CancellationToken.None));
        Assert.Equal(0, await repository.ClearPersonalDataAsync(Now.AddDays(-90), Now, 2, CancellationToken.None));

        var cleared = (await repository.GetAsync(old[0].BookingGuid, CancellationToken.None))!;
        Assert.Equal(("", "", "Call first", 1), (cleared.CustomerName, cleared.CustomerPhone, cleared.Note, cleared.Revision));
        Assert.Equal("Amy", (await repository.GetAsync(recent.BookingGuid, CancellationToken.None))!.CustomerName);
        // 操作记录表里本来就没有姓名和电话的列。
        Assert.Equal(0, await fixture.ScalarIntAsync(
            "SELECT COUNT(*) FROM sys.columns WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_BalloonBookingEvent]') AND [name] LIKE N'Customer%';"));
    }

    [DeviceActivationSqlServerFact]
    public async Task 充气商品清单_表还没建时按空处理_只取启用的()
    {
        var repository = await ArrangeAsync();
        await fixture.ExecuteMainAsync("DROP TABLE IF EXISTS [dbo].[PosBalloonInflationItem];");
        Assert.Empty(await repository.GetInflationProductCodesAsync(CancellationToken.None));

        // 列名与主后台迁移 pos-balloon-inflation-item 一致，这里只建要读的两列。
        await fixture.ExecuteMainAsync("""
            CREATE TABLE [dbo].[PosBalloonInflationItem] ([ProductCode] nvarchar(50) NOT NULL PRIMARY KEY, [IsActive] bit NOT NULL);
            INSERT INTO [dbo].[PosBalloonInflationItem] VALUES (N'P1', 1), (N'P2', 0);
            """);
        try
        {
            Assert.Equal(["P1"], await repository.GetInflationProductCodesAsync(CancellationToken.None));
        }
        finally
        {
            await fixture.ExecuteMainAsync("DROP TABLE [dbo].[PosBalloonInflationItem];");
        }
    }

    private async Task<SqlSugarBalloonBookingRepository> ArrangeAsync()
    {
        // 夹具库是本轮测试专用的临时库；建表连续执行两次，证明重复启动安全。
        await fixture.ExecutePosmAsync("DROP TABLE IF EXISTS [dbo].[POSM_BalloonBookingEvent]; DROP TABLE IF EXISTS [dbo].[POSM_BalloonBooking];");
        await fixture.ExecutePosmAsync(SqlSugarBalloonBookingSchemaInitializer.EnsureTableSql);
        await fixture.ExecutePosmAsync(SqlSugarBalloonBookingSchemaInitializer.EnsureTableSql);
        return new SqlSugarBalloonBookingRepository(fixture.CreateContext());
    }

    private static BalloonBookingRecord Booking() => new()
    {
        BookingGuid = Guid.NewGuid(),
        StoreCode = Store,
        OrderGuid = Guid.NewGuid(),
        OrderNo = "S01-1",
        PickupAtUtc = Now.AddHours(3),
        TimeZoneId = "Australia/Brisbane",
        CustomerName = "Amy",
        CustomerPhone = "0412345678",
        ItemsJson = """[{"productCode":"P1","name":"气球","quantity":1}]""",
        OrderTotal = 19.98m,
        Status = BalloonBookingStatuses.Pending,
        ScheduledAtUtc = Now,
        Revision = 1,
        CreatedAtUtc = Now,
        CreatedByDeviceCode = "POS1",
        CreatedByCashierId = "C1",
        CreatedByCashierName = "Leo",
        UpdatedAtUtc = Now,
        UpdatedByDeviceCode = "POS1",
        UpdatedByCashierId = "C1",
        UpdatedByCashierName = "Leo"
    };

    private static BalloonBookingEventWrite Write(Guid action, string type) => new(action, type, "POS1", "C1", "Leo", Now);

    // 数据库读出来的 datetime2 没有 Kind，比较前统一成一种。
    private static BalloonBookingRecord Unspecified(BalloonBookingRecord booking) => booking with
    {
        PickupAtUtc = DateTime.SpecifyKind(booking.PickupAtUtc, DateTimeKind.Unspecified),
        ScheduledAtUtc = DateTime.SpecifyKind(booking.ScheduledAtUtc, DateTimeKind.Unspecified),
        CreatedAtUtc = DateTime.SpecifyKind(booking.CreatedAtUtc, DateTimeKind.Unspecified),
        UpdatedAtUtc = DateTime.SpecifyKind(booking.UpdatedAtUtc, DateTimeKind.Unspecified)
    };
}
