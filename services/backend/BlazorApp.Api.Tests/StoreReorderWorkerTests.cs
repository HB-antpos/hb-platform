using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Services.Background;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 订货推荐的定时任务：悉尼 05:00 以后、一家店今天的库存算好了才轮到它，一天一次；
/// 一家店出错不影响别的店；一家店都没启用库存时什么都不做；销量全量刷新在跑时让开。
/// </summary>
public sealed class StoreReorderWorkerTests : IDisposable
{
    private readonly StoreReorderTestDatabase _db = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>一家启用了库存的店：P1 库存 4、每天卖 1.5 件，该订 38 件。</summary>
    private void AddStoreWithShortage(string storeCode = StoreCode)
    {
        Data.Enable(storeCode: storeCode);
        if (!Data.Db.Queryable<Product>().Any(product => product.ProductCode == "P1"))
        {
            Data.AddProduct("P1", supplierCode: Supplier);
        }
        _db.SetStock("P1", 4m, storeCode: storeCode);
        _db.AddSales("P1", Today.AddDays(-40), Today.AddDays(10), OneAndAHalf, storeCode);
    }

    private StoreReorderRun? Run(string storeCode = StoreCode, DateTime? date = null)
    {
        var runDate = date ?? Today;
        return Data.Db.Queryable<StoreReorderRun>().First(run => run.StoreCode == storeCode && run.RunDate == runDate);
    }

    [Fact]
    public async Task 悉尼5点之前不跑_到点后先算全公司的最小订货量再逐店重算_租约放掉()
    {
        AddStoreWithShortage();
        // 历史上按 12 个订过两次：任务先把最小订货量算出来，这家店的建议量才按 12 取整。
        Data.AddInvoice(new DateTime(2026, 6, 1), [("P1", 12m)]);
        Data.AddInvoice(new DateTime(2026, 6, 2), [("P1", 12m)]);
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        AtSydney(4, 59);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal(0, Data.Db.Queryable<ScheduledTaskLease>().Count());

        AtSydney(5, 0);
        await worker.RunOnceAsync(CancellationToken.None);

        var row = _db.Suggestion("P1")!;
        Assert.Equal((12, 48, StoreReorderStatuses.Due), (row.MinOrderQuantity, row.SuggestedQuantity, row.Status));
        // 分店编码为空的那一行是全公司的最小订货量。
        var inners = Run(string.Empty)!;
        Assert.Equal((StoreReorderRunStatuses.Succeeded, 1, 1), (inners.Status, inners.AttemptCount, inners.SuggestionCount));
        var store = Run()!;
        Assert.Equal(
            (StoreReorderRunStatuses.Succeeded, StoreReorderRunTriggers.Scheduled, 1, 1),
            (store.Status, store.Trigger, store.AttemptCount, store.SuggestionCount));
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, Data.Db.Queryable<ScheduledTaskLease>().Single().Status);
    }

    [Fact]
    public async Task 库存今天还没算好的店先等_算好了才轮到它()
    {
        AddStoreWithShortage();
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        // 刚启用、整店库存还没算过；或者库存只算到昨天（昨天的销量统计还没确认完整）。
        SetStockDate(null);
        await worker.RunOnceAsync(CancellationToken.None);
        SetStockDate(Today.AddDays(-1));
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());
        Assert.Equal(0, Data.Db.Queryable<ScheduledTaskLease>().Count());

        SetStockDate(Today);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(Today, _db.Suggestion("P1")!.RunDate);
    }

    [Fact]
    public async Task 一家店一天只算一次_第二天再算()
    {
        AddStoreWithShortage();
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.NotNull(_db.Suggestion("P1"));

        // 白天又多了一个缺货的商品：今天后面几轮不再算，明天开门前才算。
        Data.AddProduct("P2", supplierCode: Supplier);
        _db.SetStock("P2", 4m);
        _db.AddSales("P2", Today.AddDays(-40), Today.AddDays(10), OneAndAHalf);
        Data.Clock.Now = Data.Clock.Now.AddMinutes(5);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P2"));
        Assert.Equal(1, Run()!.AttemptCount);

        _db.GoTo(Today.AddDays(1));
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.NotNull(_db.Suggestion("P2"));
        Assert.Equal(StoreReorderRunStatuses.Succeeded, Run(date: Today.AddDays(1))!.Status);
        // 全公司的最小订货量也是一天一次。
        Assert.Equal(2, Data.Db.Queryable<StoreReorderRun>().Count(run => run.StoreCode == ""));
    }

    [Fact]
    public async Task 一家店出错不影响别的店_不留半截结果_下一轮再试()
    {
        AddStoreWithShortage();
        AddStoreWithShortage(OtherStoreCode);
        // 昨天算出来的一行：今天这家店算到一半失败，它应该原样留着。
        Data.Db.Insertable(new StoreReorderSuggestion
        {
            StoreCode = StoreCode, ProductCode = "YESTERDAY", SupplierCode = Supplier, RunDate = Today.AddDays(-1),
            Status = StoreReorderStatuses.Due, CreatedAtUtc = Data.Clock.Now.UtcDateTime,
        }).ExecuteCommand();
        FailStore(StoreCode);
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        await worker.RunOnceAsync(CancellationToken.None);

        // 1013 排在前面、失败了：整店回滚，昨天的结果还在；1020 照常算完。
        Assert.Null(_db.Suggestion("P1"));
        Assert.NotNull(_db.Suggestion("YESTERDAY"));
        Assert.Equal(38, _db.Suggestion("P1", OtherStoreCode)!.SuggestedQuantity);
        var failed = Run()!;
        Assert.Equal((StoreReorderRunStatuses.Failed, 1), (failed.Status, failed.AttemptCount));
        Assert.Contains("boom", failed.ErrorMessage);
        Assert.Equal(StoreReorderRunStatuses.Succeeded, Run(OtherStoreCode)!.Status);
        // 页面上只有总部看得到「没成功」，而且只给大类和时间：报错原文可能带表名、键值，留在重算记录和日志里。
        var overview = Success(await _db.Queries.GetOverviewAsync(HeadOffice, StoreCode));
        Assert.Equal(StoreReorderFailureKinds.Other, overview.LastError);
        Assert.NotNull(overview.LastFailedAt);
        var manager = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal((null, null), (manager.LastError, manager.LastFailedAt));
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, Data.Db.Queryable<ScheduledTaskLease>().Single().Status);

        // 刚失败的不马上再试：挨着试三次，数据库一时不顺的那十几分钟就把一天的次数用完了。
        StopFailing();
        Data.Clock.Now = Data.Clock.Now.AddMinutes(5);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal((StoreReorderRunStatuses.Failed, 1), (Run()!.Status, Run()!.AttemptCount));

        // 隔了半小时：失败的那家再试一次，这次好了；算过的那家不重复算。
        Data.Clock.Now = Data.Clock.Now.AddMinutes(25);
        await worker.RunOnceAsync(CancellationToken.None);

        Assert.NotNull(_db.Suggestion("P1"));
        Assert.Null(_db.Suggestion("YESTERDAY"));
        var retried = Run()!;
        Assert.Equal((StoreReorderRunStatuses.Succeeded, 2), (retried.Status, retried.AttemptCount));
        Assert.Null(retried.ErrorMessage);
        Assert.Equal(1, Run(OtherStoreCode)!.AttemptCount);
    }

    [Fact]
    public async Task 一家店一天最多试3次_第二天重新来()
    {
        AddStoreWithShortage();
        FailStore(StoreCode);
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        // 每 5 分钟一轮、跑上三个小时：隔半小时才再试一次，一共只试 3 次。
        for (var round = 0; round < 36; round++)
        {
            Data.Clock.Now = Data.Clock.Now.AddMinutes(5);
            await worker.RunOnceAsync(CancellationToken.None);
            if (round == 5)
            {
                // 头半小时里只试了 1 次。
                Assert.Equal(1, Run()!.AttemptCount);
            }
        }

        Assert.Equal((StoreReorderRunStatuses.Failed, 3), (Run()!.Status, Run()!.AttemptCount));
        // 试够了就不再抢租约：只抢过 3 次（每次都放掉了）。
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, Data.Db.Queryable<ScheduledTaskLease>().Single().Status);

        StopFailing();
        _db.GoTo(Today.AddDays(1));
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal((StoreReorderRunStatuses.Succeeded, 1), (Run(date: Today.AddDays(1))!.Status, Run(date: Today.AddDays(1))!.AttemptCount));
        Assert.NotNull(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 最小订货量算不出来_不拦各店_先按上一次的值算()
    {
        AddStoreWithShortage();
        Data.AddInvoice(new DateTime(2026, 6, 1), [("P1", 12m)]);
        Data.AddInvoice(new DateTime(2026, 6, 2), [("P1", 12m)]);
        Data.Db.Ado.ExecuteCommand("CREATE TRIGGER fail_inner BEFORE INSERT ON ProductOrderInner BEGIN SELECT RAISE(ABORT, 'boom'); END;");
        await using var provider = CreateProvider();

        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        var inners = Run(string.Empty)!;
        Assert.Equal((StoreReorderRunStatuses.Failed, 1), (inners.Status, inners.AttemptCount));
        // 还没有记录的商品按 1 算：缺 38 就订 38。
        Assert.Equal((1, 38), (_db.Suggestion("P1")!.MinOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));
        Assert.Equal(StoreReorderRunStatuses.Succeeded, Run()!.Status);
    }

    [Fact]
    public async Task 最小订货量上次没算出来_各店都算完了也接着试_隔半小时一次()
    {
        AddStoreWithShortage();
        Data.AddInvoice(new DateTime(2026, 6, 1), [("P1", 12m)]);
        Data.AddInvoice(new DateTime(2026, 6, 2), [("P1", 12m)]);
        Data.Db.Ado.ExecuteCommand("CREATE TRIGGER fail_inner BEFORE INSERT ON ProductOrderInner BEGIN SELECT RAISE(ABORT, 'boom'); END;");
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal((StoreReorderRunStatuses.Failed, 1), (Run(string.Empty)!.Status, Run(string.Empty)!.AttemptCount));
        Assert.Equal(StoreReorderRunStatuses.Succeeded, Run()!.Status);

        // 这家店今天已经算完了，后面每一轮都没有店要算：最小订货量那一步照样要有人接着试，不然它当天不会再算。
        Data.Clock.Now = Data.Clock.Now.AddMinutes(5);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(1, Run(string.Empty)!.AttemptCount);

        Data.Clock.Now = Data.Clock.Now.AddMinutes(25);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal((StoreReorderRunStatuses.Failed, 2), (Run(string.Empty)!.Status, Run(string.Empty)!.AttemptCount));

        // 这次好了：P1 历史上按 12 订过两次。店里的建议量今天不重算，明天按 12 取整。
        Data.Db.Ado.ExecuteCommand("DROP TRIGGER fail_inner;");
        Data.Clock.Now = Data.Clock.Now.AddMinutes(30);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal((StoreReorderRunStatuses.Succeeded, 3), (Run(string.Empty)!.Status, Run(string.Empty)!.AttemptCount));
        Assert.Equal(12, Data.Db.Queryable<ProductOrderInner>().Single(row => row.ProductCode == "P1").EffectiveQuantity);
        Assert.Equal(1, Run()!.AttemptCount);

        // 成功之后不再算。
        Data.Clock.Now = Data.Clock.Now.AddMinutes(60);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(3, Run(string.Empty)!.AttemptCount);
    }

    [Fact]
    public async Task 全公司销量读不出来_这一轮各店都不算也不记失败_隔半小时再试()
    {
        AddStoreWithShortage();
        AddStoreWithShortage(OtherStoreCode);
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);
        // 各店都要用的那一步（全公司近 28 天销量）读不出来。
        Data.Db.Ado.ExecuteCommand("ALTER TABLE ProductStoreDailySalesStatistic RENAME TO SalesStatisticAway;");

        await worker.RunOnceAsync(CancellationToken.None);

        // 整轮收手：不逐店去撞一遍、各记一次失败（三十家店各等一遍超时，能拖到上午营业时间）。
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count(run => run.StoreCode != ""));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderSuggestion>().Count());
        // 不用销量的那一步照常做完；租约放掉了。
        Assert.Equal(StoreReorderRunStatuses.Succeeded, Run(string.Empty)!.Status);
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, Data.Db.Queryable<ScheduledTaskLease>().Single().Status);

        // 马上就好了，也要隔半小时才再试。
        Data.Db.Ado.ExecuteCommand("ALTER TABLE SalesStatisticAway RENAME TO ProductStoreDailySalesStatistic;");
        Data.Clock.Now = Data.Clock.Now.AddMinutes(5);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderSuggestion>().Count());

        Data.Clock.Now = Data.Clock.Now.AddMinutes(25);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(38, _db.Suggestion("P1")!.SuggestedQuantity);
        Assert.Equal(38, _db.Suggestion("P1", OtherStoreCode)!.SuggestedQuantity);
        Assert.Equal((1, 1), (Run()!.AttemptCount, Run(OtherStoreCode)!.AttemptCount));
    }

    [Fact]
    public async Task 全公司销量一天读不出来3次_当天各店不再试()
    {
        AddStoreWithShortage();
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);
        Data.Db.Ado.ExecuteCommand("ALTER TABLE ProductStoreDailySalesStatistic RENAME TO SalesStatisticAway;");
        for (var round = 0; round < 3; round++)
        {
            await worker.RunOnceAsync(CancellationToken.None);
            Data.Clock.Now = Data.Clock.Now.AddMinutes(31);
        }

        // 第 4 次起不再去读：就算这时候好了，今天也不算了，明天再来。
        Data.Db.Ado.ExecuteCommand("ALTER TABLE SalesStatisticAway RENAME TO ProductStoreDailySalesStatistic;");
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count(run => run.StoreCode != ""));

        _db.GoTo(Today.AddDays(1));
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.NotNull(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 页面上手工点的那次没成功_不占任务当天的次数()
    {
        AddStoreWithShortage();
        FailStore(StoreCode);
        await Assert.ThrowsAnyAsync<Exception>(() => _db.Commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None));

        // 记了一条失败（页面上总部看得到），次数不加。
        var manual = Run()!;
        Assert.Equal(
            (StoreReorderRunStatuses.Failed, StoreReorderRunTriggers.Manual, 0, "Lily"),
            (manual.Status, manual.Trigger, manual.AttemptCount, manual.TriggeredByName));

        // 任务自己的三次机会都还在：隔半小时试一次，试满 3 次才停。
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);
        for (var round = 0; round < 5; round++)
        {
            Data.Clock.Now = Data.Clock.Now.AddMinutes(31);
            await worker.RunOnceAsync(CancellationToken.None);
        }
        Assert.Equal((StoreReorderRunStatuses.Failed, StoreReorderRunTriggers.Scheduled, 3), (Run()!.Status, Run()!.Trigger, Run()!.AttemptCount));
    }

    [Fact]
    public async Task 一家店都没启用库存_什么都不做()
    {
        // 表建了、权限也发下去了，但没有一家店启用库存：不抢租约，不算最小订货量，不留任何记录。
        Data.AddProduct("P1", supplierCode: Supplier);
        Data.AddInvoice(new DateTime(2026, 6, 1), [("P1", 12m)]);
        _db.AddRecentSales("P1", 42);
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        await worker.RunOnceAsync(CancellationToken.None);

        // 启用了库存、但已经停业的分店也不算。
        Data.Enable(storeCode: OtherStoreCode);
        Data.Db.Updateable<Store>().SetColumns(row => row.IsActive == false).Where(row => row.StoreCode == OtherStoreCode).ExecuteCommand();
        await worker.RunOnceAsync(CancellationToken.None);

        Assert.Equal(0, Data.Db.Queryable<ScheduledTaskLease>().Count());
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());
        Assert.Equal(0, Data.Db.Queryable<ProductOrderInner>().Count());
        Assert.Equal(0, Data.Db.Queryable<StoreReorderSuggestion>().Count());
    }

    [Fact]
    public async Task 销量全量刷新在跑时整轮让开_跑完了下一轮照常算()
    {
        AddStoreWithShortage();
        Data.Db.Insertable(new ScheduledTaskLog
        {
            TaskType = TaskType.FullRefreshPreviousDay,
            Status = BlazorApp.Shared.Models.HBweb.TaskStatus.Running,
            StartedAt = Data.Clock.Now.UtcDateTime.AddHours(-1),
        }).ExecuteCommand();
        await using var provider = CreateProvider();
        var worker = CreateWorker(provider);

        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal(0, Data.Db.Queryable<ScheduledTaskLease>().Count());

        Data.Db.Updateable<ScheduledTaskLog>()
            .SetColumns(row => row.Status == BlazorApp.Shared.Models.HBweb.TaskStatus.Success)
            .Where(row => row.TaskType == TaskType.FullRefreshPreviousDay)
            .ExecuteCommand();
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.NotNull(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 计划任务总开关关着_不跑()
    {
        AddStoreWithShortage();

        await using var provider = CreateProvider(schedulerEnabled: false);
        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        Assert.Null(_db.Suggestion("P1"));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());
    }

    // ---- 搭服务 ----

    private ServiceProvider CreateProvider(bool schedulerEnabled = true) =>
        new ServiceCollection()
            .AddLogging()
            .AddSingleton<TimeProvider>(Data.Clock)
            .AddSingleton(Data.Context)
            .AddSingleton(Data.PosmContext)
            .AddSingleton(Options.Create(new ScheduledTaskOptions { Enabled = schedulerEnabled }))
            .AddScoped<ScheduledTaskRuntimeControlService>()
            .AddScoped<ScheduledTaskLeaseService>()
            .AddScoped<StoreInventoryRefresher>()
            .AddScoped<IStoreSalesForecastService, StoreSalesForecastService>()
            .AddScoped<ProductOrderInnerService>()
            .AddScoped<IProductOrderInnerService>(services => services.GetRequiredService<ProductOrderInnerService>())
            .AddScoped<StoreReorderOpportunityFinder>()
            .AddScoped<StoreReorderCalculator>()
            .AddScoped<StoreReorderSchedule>()
            .BuildServiceProvider();

    private StoreReorderWorker CreateWorker(IServiceProvider provider) =>
        new(provider.GetRequiredService<IServiceScopeFactory>(), Data.Clock, NullLogger<StoreReorderWorker>.Instance);

    private void AtSydney(int hour, int minute) =>
        Data.Clock.Now = new DateTimeOffset(Today.AddHours(hour).AddMinutes(minute), TimeSpan.FromHours(11));

    private void SetStockDate(DateTime? stockDate) =>
        Data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.StockDate == stockDate)
            .Where(row => row.StoreCode == StoreCode)
            .ExecuteCommand();

    /// <summary>
    /// 让一家店的重算在最后一步（事务里记「算好了」那一行）失败：前面写进去的建议都得回滚。
    /// 第一次是插入、重试时是更新，两种都拦；记「失败」的那一行不拦。
    /// </summary>
    private void FailStore(string storeCode)
    {
        foreach (var action in new[] { "INSERT", "UPDATE" })
        {
            Data.Db.Ado.ExecuteCommand(
                $"CREATE TRIGGER fail_run_{action} BEFORE {action} ON StoreReorderRun "
                + $"WHEN NEW.StoreCode = '{storeCode}' AND NEW.Status = {StoreReorderRunStatuses.Succeeded} "
                + "BEGIN SELECT RAISE(ABORT, 'boom'); END;");
        }
    }

    private void StopFailing()
    {
        Data.Db.Ado.ExecuteCommand("DROP TRIGGER fail_run_INSERT;");
        Data.Db.Ado.ExecuteCommand("DROP TRIGGER fail_run_UPDATE;");
    }
}
