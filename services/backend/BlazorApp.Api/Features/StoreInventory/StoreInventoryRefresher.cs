using System.Diagnostics;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>定时任务对一家店做的事。</summary>
internal enum StoreInventoryRefreshOutcome
{
    /// <summary>没有新数据，或者还没到时候，或者没抢到分店锁（下一轮再来）。</summary>
    Skipped,

    /// <summary>只把今天新卖的减掉。</summary>
    SalesApplied,

    /// <summary>整店重算。</summary>
    Recalculated,
}

/// <summary>
/// 让一家店的库存跟上（方案第 6 节）：夜里整店重算一次，白天每次当天销量统计更新后把新卖的减掉。
/// 由 StoreInventoryWorker 逐店调用。
/// </summary>
internal sealed class StoreInventoryRefresher(
    SqlSugarContext context,
    POSMSqlSugarContext posmContext,
    TimeProvider timeProvider,
    ILogger<StoreInventoryRefresher> logger
)
{
    /// <summary>每晚重读最近几天的小票（套装卖的是哪个子项、盘点当天卖在盘点前还是后）：断网的收银机会晚几天才把单传上来。</summary>
    private const int SetSalesRecentDays = 7;

    /// <summary>昨天的销量统计迟迟没算完时，最晚等到分店当地几点。开门前总要有一个今天的数。</summary>
    private const int LatestRecalculationHour = 6;

    /// <summary>任务日志里有中途退出、一直停在「运行中」的老记录，只看最近几小时内开始的。</summary>
    private static readonly TimeSpan FullRefreshLookback = TimeSpan.FromHours(3);

    private static readonly string[] FullRefreshTasks =
    [
        TaskType.FullRefreshPreviousDay,
        TaskType.FullRefreshCurrentDay,
        TaskType.FullRefreshCurrentWeek,
        TaskType.FullRefreshPreviousMonth,
        TaskType.FullRefreshCurrentMonth,
        TaskType.FullRefreshCurrentQuarter,
        TaskType.BatchFullRefreshByMonths,
        TaskType.BatchFullRefreshConcurrent,
    ];

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    /// <summary>启用了库存、还在营业的分店。</summary>
    public Task<List<string>> GetEnabledStoreCodesAsync() =>
        _db.Queryable<StoreStockSetting>()
            .InnerJoin<Store>((setting, store) => setting.StoreCode == store.StoreCode)
            .Where((setting, store) => setting.IsEnabled && store.IsActive && !store.IsDeleted)
            .OrderBy((setting, store) => setting.StoreCode)
            .Select((setting, store) => setting.StoreCode)
            .ToListAsync();

    /// <summary>销量全量刷新是不是正在跑（每晚 23:00 那次、月末和季末的大刷新）。它在跑时库存任务一律让开：销量正在变，也不去抢数据库。</summary>
    public Task<bool> IsSalesFullRefreshRunningAsync()
    {
        var since = timeProvider.GetUtcNow().UtcDateTime - FullRefreshLookback;
        // SqlSugar 的查询表达式读不了私有字段，先取到局部变量。
        var taskTypes = FullRefreshTasks;
        return _db.Queryable<ScheduledTaskLog>()
            .Where(log => log.Status == BlazorApp.Shared.Models.HBweb.TaskStatus.Running
                && log.StartedAt >= since
                && taskTypes.Contains(log.TaskType))
            .AnyAsync();
    }

    public async Task<StoreInventoryRefreshOutcome> RefreshAsync(string storeCode, CancellationToken cancellationToken)
    {
        if (await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode) is not { IsEnabled: true } setting)
        {
            return StoreInventoryRefreshOutcome.Skipped;
        }
        var zone = await StoreInventoryTime.GetZoneAsync(_db, storeCode);
        var localNow = TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), zone).DateTime;
        var today = localNow.Date;
        if (setting.StockDate?.Date == today)
        {
            return await ApplySalesAsync(setting, today, cancellationToken);
        }
        // 刚启用（或刚改了启用日）的马上算；换了一天的，等昨天的销量统计补齐了再算。
        return setting.StockDate == null || localNow.Hour >= LatestRecalculationHour || await IsYesterdayCompleteAsync(today, zone)
            ? await RecalculateAsync(setting, today, cancellationToken)
            : StoreInventoryRefreshOutcome.Skipped;
    }

    /// <summary>昨天的销量统计在今天零点之后又算过一遍：营业到关门的小票都在里面了。</summary>
    private async Task<bool> IsYesterdayCompleteAsync(DateTime today, TimeZoneInfo zone) =>
        await GetSalesStateAsync(today.AddDays(-1)) is { Status: SalesStatisticRefreshStatus.Fresh, CompletedAtUtc: { } completedAt }
        && completedAt >= StoreInventoryTime.StartOfDayUtc(today, zone);

    private async Task<StoreInventoryRefreshOutcome> RecalculateAsync(
        StoreStockSetting setting, DateTime today, CancellationToken cancellationToken)
    {
        var elapsed = Stopwatch.StartNew();
        var stockContext = new StockContext(today, setting.EnabledDate.Date, setting.IsNewStoreMode);
        // 先记下统计算到哪一刻，再去读销量：读的过程中统计又更新了，下一轮会再减一次，不会漏。
        var syncedAt = (await GetSalesStateAsync(today))?.LastAggregatedAtUtc ?? timeProvider.GetUtcNow().UtcDateTime;
        await RefreshSetSalesAsync(setting, stockContext, cancellationToken);
        await new StockCountSales(_db, posmContext.Db).RefreshAsync(setting.StoreCode, RecentFrom(setting, today), today);

        var builtFrom = setting.SetSalesBuiltFrom < stockContext.WindowStart ? setting.SetSalesBuiltFrom : stockContext.WindowStart;
        var changed = 0;
        var done = await RunLockedAsync(setting, async current =>
        {
            var now = timeProvider.GetUtcNow().UtcDateTime;
            changed = await new StoreInventoryRecalculator(_db).RecalculateAsync(current, today, null, now);
            await _db.Updateable<StoreStockSetting>()
                .SetColumns(item => item.StockDate == today)
                .SetColumns(item => item.SalesSyncedAtUtc == syncedAt)
                .SetColumns(item => item.LastRecalculatedAtUtc == now)
                .SetColumns(item => item.SetSalesBuiltFrom == builtFrom)
                .Where(item => item.StoreCode == current.StoreCode)
                .ExecuteCommandAsync();
        });
        if (!done)
        {
            return StoreInventoryRefreshOutcome.Skipped;
        }
        // 数一遍「在售但没有库存数据」的商品，只是页面上的一个数，放在分店锁外面，不让点入库的人跟着等。
        var untracked = await SqlServerSnapshotRead.ExecuteAsync(
            _db, () => _reader.QueryUntracked(setting.StoreCode, stockContext.WindowStart, stockContext.Today).CountAsync());
        await _db.Updateable<StoreStockSetting>()
            .SetColumns(item => item.UntrackedProductCount == untracked)
            .Where(item => item.StoreCode == setting.StoreCode)
            .ExecuteCommandAsync();
        logger.LogInformation(
            "分店库存已整店重算: Store={StoreCode}, Date={StockDate:yyyy-MM-dd}, Changed={Changed}, ElapsedMs={ElapsedMs}",
            setting.StoreCode, today, changed, elapsed.ElapsedMilliseconds);
        return StoreInventoryRefreshOutcome.Recalculated;
    }

    private async Task RefreshSetSalesAsync(StoreStockSetting setting, StockContext stockContext, CancellationToken cancellationToken)
    {
        var setSales = new StoreInventorySetSales(_db, posmContext.Db);
        if (setting.SetSalesBuiltFrom is not { } builtFrom || builtFrom.Date > stockContext.WindowStart)
        {
            await setSales.RebuildAsync(setting.StoreCode, stockContext.WindowStart, stockContext.Today, cancellationToken);
            return;
        }
        var recentFrom = RecentFrom(setting, stockContext.Today);
        await setSales.RefreshRecentAsync(
            setting.StoreCode,
            stockContext.WindowStart,
            recentFrom < stockContext.WindowStart ? stockContext.WindowStart : recentFrom,
            stockContext.Today,
            cancellationToken);
    }

    /// <summary>平时只重读最近一周；任务停过几天的，从上次算过的前一天接着补。</summary>
    private static DateTime RecentFrom(StoreStockSetting setting, DateTime today)
    {
        var recentFrom = today.AddDays(-SetSalesRecentDays);
        return setting.LastRecalculatedAtUtc is { } last && last.Date.AddDays(-1) < recentFrom ? last.Date.AddDays(-1) : recentFrom;
    }

    /// <summary>白天：当天的销量统计更新过才动。</summary>
    private async Task<StoreInventoryRefreshOutcome> ApplySalesAsync(
        StoreStockSetting setting, DateTime today, CancellationToken cancellationToken)
    {
        if ((await GetSalesStateAsync(today))?.LastAggregatedAtUtc is not { } aggregatedAt || aggregatedAt <= setting.SalesSyncedAtUtc)
        {
            return StoreInventoryRefreshOutcome.Skipped;
        }

        // 套装要先从小票认出卖的是哪个子项，今天盘过的要按小票时间把今天的销量切开。这两步读收银库比较慢，放在分店锁外面，自己先提交。
        await new StoreInventorySetSales(_db, posmContext.Db).RebuildAsync(setting.StoreCode, today, today, cancellationToken);
        await new StockCountSales(_db, posmContext.Db).RefreshAsync(setting.StoreCode, today, today);

        var done = await RunLockedAsync(setting, async current =>
        {
            var now = timeProvider.GetUtcNow().UtcDateTime;
            var recalculator = new StoreInventoryRecalculator(_db);
            await recalculator.ApplyTodaySalesAsync(current.StoreCode, today, now);
            var codes = await LoadSetsSoldTodayAsync(current.StoreCode, today);
            codes.AddRange(await LoadCountedTodayAsync(current.StoreCode, today));
            await recalculator.RecalculateAsync(current, today, StoreInventoryReader.DistinctCodes(codes), now);
            await _db.Updateable<StoreStockSetting>()
                .SetColumns(item => item.SalesSyncedAtUtc == aggregatedAt)
                .Where(item => item.StoreCode == current.StoreCode)
                .ExecuteCommandAsync();
        });
        return done ? StoreInventoryRefreshOutcome.SalesApplied : StoreInventoryRefreshOutcome.Skipped;
    }

    /// <summary>
    /// 今天卖过的套装，加上「之前算过今天有销量、现在没有了」的（整单取消、退货抵掉）。每次都全部重算，不挑「和上次比有变化」的：
    /// 子项销量是先提交的，上一轮要是没抢到分店锁或者中途出错，这一轮就看不出变化，那几件会一直漏减。
    /// </summary>
    private async Task<List<string>> LoadSetsSoldTodayAsync(string storeCode, DateTime today)
    {
        var sold = await _reader.LoadSetSalesAsync(storeCode, today, today);
        var counted = await _db.Queryable<StoreStock>()
            .Where(stock => stock.StoreCode == storeCode && stock.IsActive && stock.SetCodeId != "" && stock.SalesToday != 0)
            .Select(stock => stock.ProductCode)
            .Distinct()
            .ToListAsync();
        return StoreInventoryReader.DistinctCodes(sold.Select(sale => sale.ProductCode).Concat(counted));
    }

    /// <summary>今天盘过的商品：今天的销量只有盘点之后的那部分要减，不能整天一起减，每次都按商品重算。</summary>
    private Task<List<string>> LoadCountedTodayAsync(string storeCode, DateTime today) =>
        _db.Queryable<StoreStock>()
            .Where(stock => stock.StoreCode == storeCode && stock.IsActive && stock.LastCountedAt >= today)
            .Select(stock => stock.ProductCode)
            .Distinct()
            .ToListAsync();

    /// <summary>
    /// 某天销量统计的状态。和读销量一样用快照：统计重算没提交时默认会读到它写了一半的时间，
    /// 以为已经更新过，记下来之后这半小时的销量就漏减了。
    /// </summary>
    private async Task<SalesStatisticRefreshState?> GetSalesStateAsync(DateTime date) =>
        await SqlServerSnapshotRead.ExecuteAsync(
            _db,
            () => _db.Queryable<SalesStatisticRefreshState>().With(SqlWith.Null)
                .FirstAsync(state => state.StatisticType == SalesStatisticType.ProductStoreDaily && state.Date == date));

    /// <summary>
    /// 在拿着分店锁的事务里写。锁没拿到、或者等锁的时候设置被改过（关掉了、换了启用日），这一轮作废，下一轮按新设置来。
    /// </summary>
    private async Task<bool> RunLockedAsync(StoreStockSetting expected, Func<StoreStockSetting, Task> write)
    {
        await _db.Ado.BeginTranAsync();
        try
        {
            var storeCode = expected.StoreCode;
            var ready = await StoreInventoryLock.TryAcquireAsync(_db, storeCode)
                && await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode) is { IsEnabled: true } current
                && current.EnabledDate == expected.EnabledDate
                && current.IsNewStoreMode == expected.IsNewStoreMode
                && current.StockDate == expected.StockDate
                    ? current
                    : null;
            if (ready == null)
            {
                await _db.Ado.RollbackTranAsync();
                return false;
            }
            await write(ready);
            await _db.Ado.CommitTranAsync();
            return true;
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
    }
}
