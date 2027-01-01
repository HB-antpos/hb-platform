using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Services.Background;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>库存的定时任务：什么时候整店重算、什么时候只减今天的销量、什么时候必须让开。</summary>
public sealed class StoreInventoryWorkerTests : IDisposable
{
    private static readonly DateTime WindowStart = new(2026, 7, 1);

    private readonly StoreInventoryTestDatabase _data = new();

    public StoreInventoryWorkerTests() => _data.AddScheduledTaskTables();

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private StoreInventoryRefresher Refresher =>
        new(_data.Context, _data.PosmContext, _data.Clock, NullLogger<StoreInventoryRefresher>.Instance);

    private Task<StoreInventoryRefreshOutcome> RefreshAsync() => Refresher.RefreshAsync(StoreCode, CancellationToken.None);

    private StoreStockSetting Setting(string storeCode = StoreCode) =>
        _data.Db.Queryable<StoreStockSetting>().First(row => row.StoreCode == storeCode);

    // ---- 整店重算 ----

    [Fact]
    public async Task 刚启用_马上整店算_记下算到哪天_销量截至几点_没有库存数据的有几个()
    {
        _data.Enable(calculated: false);
        _data.AddProduct("P1");
        _data.AddProduct("NEW");
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddInvoice(Day(12, 1), [("P1", 10m), ("SET", 6m)]);
        _data.AddDailySales("P1", Day(12, 10), 3);
        _data.AddDailySales("NEW", Day(12, 10), 1);
        _data.AddTicket(Day(12, 10).AddHours(10), ("SET", "c1", null, 4m, 2));
        var aggregatedAt = new DateTime(2027, 1, 1, 3, 2, 0);
        AddSalesState(Today, aggregatedAt);

        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await RefreshAsync());

        Assert.Equal(7m, _data.Stock("P1")!.Quantity);
        Assert.Equal((4m, 6m), (_data.Stock("SET", children[0])!.Quantity, _data.Stock("SET", children[1])!.Quantity));
        var setting = Setting();
        Assert.Equal((Today, aggregatedAt, 1), (setting.StockDate!.Value, setting.SalesSyncedAtUtc!.Value, setting.UntrackedProductCount));
        Assert.Equal((WindowStart, _data.Clock.Now.UtcDateTime), (setting.SetSalesBuiltFrom!.Value, setting.LastRecalculatedAtUtc!.Value));
        // 算过了，销量也没更新过：下一轮什么都不做。
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());
    }

    [Fact]
    public async Task 过了零点_等昨天的销量统计在零点后补完再算_最晚等到早上6点()
    {
        _data.Enable();
        SetStockDate(Day(12, 31));
        AtSydney(1, 1, 0, 30);
        // 昨晚 23:10 那次刷新算完过，但 23:10 之后还可能有小票，不算补齐。
        AddSalesState(Day(12, 31), completedAt: new DateTime(2026, 12, 31, 12, 10, 0));
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());

        // 凌晨 1:30 又算了一遍。
        AtSydney(1, 1, 2, 0);
        _data.Db.Updateable<SalesStatisticRefreshState>()
            .SetColumns(row => row.CompletedAtUtc == new DateTime(2026, 12, 31, 14, 30, 0))
            .Where(row => row.Date == Day(12, 31))
            .ExecuteCommand();
        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await RefreshAsync());
        Assert.Equal(Today, Setting().StockDate);

        // 第二天统计一直没补上：到早上 6 点不再等。
        AtSydney(1, 2, 5, 55);
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());
        AtSydney(1, 2, 6, 1);
        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await RefreshAsync());
        Assert.Equal(Day(1, 2), Setting().StockDate);
    }

    [Fact]
    public async Task 每晚只重读最近一周的套装小票_后来才变成套装的补半年()
    {
        _data.Enable();
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1");
        _data.AddInvoice(Day(12, 1), [("SET", 10m)]);
        _data.AddTicket(Day(12, 10).AddHours(10), ("SET", "c1", null, 4m, 3));
        _data.AddDailySales("SET", Day(12, 10), 3);
        SetStockDate(Day(12, 31), builtFrom: WindowStart);
        AtSydney(1, 1, 7, 0);
        await RefreshAsync();
        // 只有 1 个子项时是一个库存。
        Assert.Equal(7m, _data.Stock("SET")!.Quantity);

        // 加了第 2 个子项，变成套装；12-10 的小票在一周以外，也要补上。
        children = [.. children, .. _data.AddSetChildren("SET", 1, "c2")];
        AtSydney(1, 2, 7, 0);
        await RefreshAsync();

        Assert.False(_data.Stock("SET")!.IsActive);
        Assert.Equal((7m, 10m), (_data.Stock("SET", children[0])!.Quantity, _data.Stock("SET", children[1])!.Quantity));
    }

    [Fact]
    public async Task 后来才变成套装的_最近一周也卖过_更早的销量照样补()
    {
        _data.Enable();
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1");
        _data.AddInvoice(Day(12, 1), [("SET", 100m)]);
        foreach (var (date, quantity) in new[] { (Day(12, 10), 78), (Day(12, 30), 2) })
        {
            _data.AddTicket(date.AddHours(10), ("SET", "c1", null, 4m, quantity));
            _data.AddDailySales("SET", date, quantity);
        }
        SetStockDate(Day(12, 31), builtFrom: WindowStart);
        AtSydney(1, 1, 7, 0);
        await RefreshAsync();
        Assert.Equal(20m, _data.Stock("SET")!.Quantity);

        children = [.. children, .. _data.AddSetChildren("SET", 1, "c2")];
        AtSydney(1, 2, 7, 0);
        await RefreshAsync();

        // 一周内那 2 件当晚就按子项汇总了，不能因此当成整个半年都补过（那样会是 98）。
        Assert.Equal((20m, 100m), (_data.Stock("SET", children[0])!.Quantity, _data.Stock("SET", children[1])!.Quantity));
    }

    [Fact]
    public async Task 算到一半设置被改了_这一轮作废_按新设置重来()
    {
        _data.Enable(calculated: false);
        _data.AddProduct("SET", productType: 1);
        _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddInvoice(Day(12, 20), [("SET", 6m)]);
        var changed = false;
        _data.Posm.Aop.OnLogExecuting = (_, _) =>
        {
            if (!changed)
            {
                changed = true;
                _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.EnabledDate == Day(12, 31)).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
            }
        };

        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());
        Assert.True(changed);
        Assert.Null(Setting().StockDate);
        Assert.Equal(0, _data.Db.Queryable<StoreStock>().Count());

        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await RefreshAsync());
        // 12-20 的单落到启用日之前了，参与预测。
        Assert.Equal(2, _data.Db.Queryable<StoreStock>().Count());
    }

    // ---- 白天跟销量 ----

    [Fact]
    public async Task 白天_当天统计更新过才动_普通商品和套装子项都扣()
    {
        _data.Enable(calculated: false);
        _data.AddProduct("P1");
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddInvoice(Day(12, 1), [("P1", 10m), ("SET", 6m)]);
        await RefreshAsync();

        _data.AddDailySales("P1", Today, 2);
        _data.AddTicket(Today.AddHours(14), ("SET", "c2", null, 4m, 1));
        // 统计还没更新：不动。
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());

        var aggregatedAt = _data.Clock.Now.UtcDateTime.AddMinutes(30);
        AddSalesState(Today, aggregatedAt);
        Assert.Equal(StoreInventoryRefreshOutcome.SalesApplied, await RefreshAsync());

        Assert.Equal((8m, 2m), (_data.Stock("P1")!.Quantity, _data.Stock("P1")!.SalesToday));
        Assert.Equal((6m, 5m), (_data.Stock("SET", children[0])!.Quantity, _data.Stock("SET", children[1])!.Quantity));
        Assert.Equal(aggregatedAt, Setting().SalesSyncedAtUtc);
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped, await RefreshAsync());
    }

    [Fact]
    public async Task 白天_上一轮只汇总了子项销量没减库存_这一轮补上_整单取消后加回来()
    {
        _data.Enable(calculated: false);
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddInvoice(Day(12, 1), [("SET", 6m)]);
        await RefreshAsync();
        var ticket = _data.AddTicket(Today.AddHours(14), ("SET", "c2", null, 4m, 1));

        // 上一轮：子项销量提交了，接着没抢到分店锁（或者出错），库存没动，「销量截至」也没往前走。
        await new StoreInventorySetSales(_data.Db, _data.Posm).RebuildAsync(StoreCode, Today, Today, CancellationToken.None);
        AddSalesState(Today, _data.Clock.Now.UtcDateTime.AddMinutes(30));
        Assert.Equal(StoreInventoryRefreshOutcome.SalesApplied, await RefreshAsync());
        Assert.Equal((5m, 1m), (_data.Stock("SET", children[1])!.Quantity, _data.Stock("SET", children[1])!.SalesToday));

        // 那张小票后来整单取消：今天这个套装一件都没卖，也要重算一次把它加回来。
        _data.Posm.Deleteable<SalesOrder>().Where(row => row.OrderGuid == ticket).ExecuteCommand();
        _data.Posm.Deleteable<SalesOrderDetail>().Where(row => row.OrderGuid == ticket).ExecuteCommand();
        var aggregatedAt = _data.Clock.Now.UtcDateTime.AddMinutes(60);
        _data.Db.Updateable<SalesStatisticRefreshState>().SetColumns(row => row.LastAggregatedAtUtc == aggregatedAt).Where(row => row.Date == Today).ExecuteCommand();
        Assert.Equal(StoreInventoryRefreshOutcome.SalesApplied, await RefreshAsync());
        Assert.Equal((6m, 0m), (_data.Stock("SET", children[1])!.Quantity, _data.Stock("SET", children[1])!.SalesToday));
    }

    // ---- 一轮任务 ----

    [Fact]
    public async Task 一家店都没启用_不抢租约_什么都不做()
    {
        _data.Db.Insertable(new StoreStockSetting { StoreCode = StoreCode, IsEnabled = false, EnabledDate = Today, CreatedAtUtc = Today, UpdatedAtUtc = Today }).ExecuteCommand();
        // 已停业的分店就算开着也不算。
        _data.Enable(storeCode: OtherStoreCode, calculated: false);
        _data.Db.Updateable<Store>().SetColumns(row => row.IsActive == false).Where(row => row.StoreCode == OtherStoreCode).ExecuteCommand();
        var receipts = new Mock<IStoreInventoryReceiptService>(MockBehavior.Strict);

        await using var provider = CreateProvider(receipts.Object);
        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        Assert.Equal(0, _data.Db.Queryable<ScheduledTaskLease>().Count());
        Assert.Null(Setting(OtherStoreCode).StockDate);
    }

    [Theory]
    [InlineData(TaskType.FullRefreshPreviousDay, TaskStatuses.Running, 1, true)]
    [InlineData(TaskType.FullRefreshCurrentQuarter, TaskStatuses.Running, 2, true)]
    [InlineData(TaskType.FullRefreshPreviousDay, TaskStatuses.Success, 1, false)]
    // 中途退出、一直停在「运行中」的老记录不算；别的任务在跑也不用让。
    [InlineData(TaskType.FullRefreshPreviousDay, TaskStatuses.Running, 5, false)]
    [InlineData(TaskType.WarmUpStoreOrderCache, TaskStatuses.Running, 1, false)]
    public async Task 销量全量刷新在跑时整轮让开(string taskType, string status, int startedHoursAgo, bool yields)
    {
        _data.Enable(calculated: false);
        _data.Db.Insertable(new ScheduledTaskLog
        {
            TaskType = taskType,
            Status = status,
            StartedAt = _data.Clock.Now.UtcDateTime.AddHours(-startedHoursAgo),
        }).ExecuteCommand();

        await using var provider = CreateProvider();
        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        Assert.Equal(yields, Setting().StockDate == null);
    }

    [Fact]
    public async Task 一家店出错不影响别的店_下一轮再试_自动入库每小时一次()
    {
        _data.Enable(calculated: false);
        _data.Enable(storeCode: OtherStoreCode, calculated: false);
        var calls = new List<string>();
        var failing = true;
        var receipts = new Mock<IStoreInventoryReceiptService>();
        receipts
            .Setup(service => service.AutoReceiveAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((string storeCode, CancellationToken _) =>
            {
                calls.Add(storeCode);
                return storeCode == StoreCode && failing ? throw new InvalidOperationException("boom") : 0;
            });
        await using var provider = CreateProvider(receipts.Object);
        var worker = CreateWorker(provider);

        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal([StoreCode, OtherStoreCode], calls);
        Assert.Equal(Today, Setting(OtherStoreCode).StockDate);

        // 1020 刚入过，一小时内不再入；1013 上次失败了，马上重试。
        failing = false;
        calls.Clear();
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal([StoreCode], calls);

        calls.Clear();
        _data.Clock.Now = _data.Clock.Now.AddMinutes(61);
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal([StoreCode, OtherStoreCode], calls);
    }

    [Fact]
    public async Task 一轮跑完_超过7天没点的进货单自动入库_租约放掉()
    {
        _data.Enable(calculated: false);
        _data.AddProduct("P1");
        var overdue = _data.AddInvoice(Day(12, 20), [("P1", 5m)]);
        var recent = _data.AddInvoice(Day(12, 28), [("P1", 3m)]);

        await using var provider = CreateProvider();
        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        Assert.Equal((InboundStatuses.Received, InboundStatuses.NotReceived), (_data.Invoice(overdue).InboundStatus!.Value, _data.Invoice(recent).InboundStatus!.Value));
        Assert.Equal(5m, _data.Stock("P1")!.Quantity);
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, _data.Db.Queryable<ScheduledTaskLease>().Single().Status);
    }

    [Fact]
    public async Task 计划任务总开关关着_不跑()
    {
        _data.Enable(calculated: false);

        await using var provider = CreateProvider(schedulerEnabled: false);
        await CreateWorker(provider).RunOnceAsync(CancellationToken.None);

        Assert.Null(Setting().StockDate);
    }

    // ---- 搭服务 ----

    private ServiceProvider CreateProvider(IStoreInventoryReceiptService? receipts = null, bool schedulerEnabled = true) =>
        new ServiceCollection()
            .AddLogging()
            .AddSingleton<TimeProvider>(_data.Clock)
            .AddSingleton(_data.Context)
            .AddSingleton(_data.PosmContext)
            .AddSingleton(Options.Create(new ScheduledTaskOptions { Enabled = schedulerEnabled }))
            .AddScoped<ScheduledTaskRuntimeControlService>()
            .AddScoped<ScheduledTaskLeaseService>()
            .AddScoped<StoreInventoryRefresher>()
            .AddSingleton(receipts ?? _data.Receipts)
            .BuildServiceProvider();

    private StoreInventoryWorker CreateWorker(IServiceProvider provider) =>
        new(provider.GetRequiredService<IServiceScopeFactory>(), _data.Clock, NullLogger<StoreInventoryWorker>.Instance);

    private void AddSalesState(DateTime date, DateTime? aggregatedAt = null, DateTime? completedAt = null) =>
        _data.Db.Insertable(new SalesStatisticRefreshState
        {
            StatisticType = SalesStatisticType.ProductStoreDaily,
            Date = date,
            Status = SalesStatisticRefreshStatus.Fresh,
            LastAggregatedAtUtc = aggregatedAt,
            CompletedAtUtc = completedAt,
        }).ExecuteCommand();

    private void SetStockDate(DateTime stockDate, DateTime? builtFrom = null) =>
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.StockDate == stockDate)
            .SetColumns(row => row.SetSalesBuiltFrom == builtFrom)
            .Where(row => row.StoreCode == StoreCode)
            .ExecuteCommand();

    private void AtSydney(int month, int day, int hour, int minute) =>
        _data.Clock.Now = new DateTimeOffset(Day(month, day).AddHours(hour).AddMinutes(minute), TimeSpan.FromHours(11));

    /// <summary>任务状态的常量类叫 TaskStatus，和系统的撞名，这里起个短名给 InlineData 用。</summary>
    private static class TaskStatuses
    {
        public const string Running = BlazorApp.Shared.Models.HBweb.TaskStatus.Running;
        public const string Success = BlazorApp.Shared.Models.HBweb.TaskStatus.Success;
    }
}
