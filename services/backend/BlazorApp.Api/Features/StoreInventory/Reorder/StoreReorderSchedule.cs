using System.Diagnostics;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 每次重算留一行记录（一家店一天一行；分店编码为空的那一行是全公司的最小订货量）。
/// 任务靠它知道今天算过没有、失败过几次，页面靠它显示「今天 05:00 更新」。
/// </summary>
internal static class StoreReorderRunLog
{
    private const int MaxErrorLength = 1000;

    public static async Task SaveAsync(ISqlSugarClient db, StoreReorderRun run)
    {
        var storeCode = run.StoreCode;
        var runDate = run.RunDate;
        var existing = await db.Queryable<StoreReorderRun>().FirstAsync(row => row.StoreCode == storeCode && row.RunDate == runDate);
        // 这一天已经成功算过：后来的失败（多半是页面上手工点的那一次）不盖掉它，页面上的数仍然是那次成功算出来的。
        if (run.Status == StoreReorderRunStatuses.Failed && existing is { Status: StoreReorderRunStatuses.Succeeded })
        {
            return;
        }
        // 页面上手工点的那次没成功，不占任务的次数：任务一天只试几次，不能让店里点的一次失败把它当天的机会用掉。
        var counts = run.Status == StoreReorderRunStatuses.Succeeded || run.Trigger == StoreReorderRunTriggers.Scheduled;
        run.AttemptCount = (existing?.AttemptCount ?? 0) + (counts ? 1 : 0);
        run.ErrorMessage = run.ErrorMessage is { Length: > MaxErrorLength } error ? error[..MaxErrorLength] : run.ErrorMessage;
        if (existing == null)
        {
            await db.Insertable(run).ExecuteCommandAsync();
        }
        else
        {
            await db.Updateable(run).ExecuteCommandAsync();
        }
    }
}

/// <summary>这一轮该做什么。</summary>
/// <param name="StoreCodes">现在该重算订货推荐的分店。</param>
/// <param name="Inners">全公司的最小订货量这一轮要不要算（今天第一次，或者上次没成功、到了再试的时候）。</param>
internal sealed record StoreReorderDue(IReadOnlyList<string> StoreCodes, bool Inners)
{
    public static readonly StoreReorderDue Nothing = new([], false);
}

/// <summary>
/// 每天开门前的重算排程（方案 3.9、第 6 节）：哪几家店现在该算，全公司的最小订货量今天算过没有。
/// 由 StoreReorderWorker 调用；一家店都没启用库存时两样都不做。
/// </summary>
internal sealed class StoreReorderSchedule(
    SqlSugarContext context,
    ProductOrderInnerService inners,
    TimeProvider timeProvider,
    ILogger<StoreReorderSchedule> logger
)
{
    /// <summary>悉尼时间几点以后才开始：排在每晚 23:00 的销量全量刷新、夜里的整店库存重算之后，开门之前。</summary>
    public const int RunHour = 5;

    /// <summary>一家店一天最多试几次；还不行就等第二天，总部在页面上看得到上次没算出来。</summary>
    public const int MaxAttemptsPerDay = 3;

    /// <summary>
    /// 没成功之后隔多久再试。任务每 5 分钟一轮，挨着试的话，数据库一时不顺的那十几分钟就把一天的三次用完了，
    /// 这家店当天不再算；隔开之后三次能跨一个多小时。
    /// </summary>
    public static readonly TimeSpan RetryDelay = TimeSpan.FromMinutes(30);

    private readonly ISqlSugarClient _db = context.Db;

    /// <summary>
    /// 这一轮该做什么。分店：启用了库存、今天的库存已经算好、今天还没成功算过、没试够次数、也不是刚失败。
    /// 最小订货量：有店要算时排在各店之前算；它上次没成功的，各店都算完了也要接着试，不然当天不会再有人来试它。
    /// </summary>
    public async Task<StoreReorderDue> GetDueAsync()
    {
        var now = timeProvider.GetUtcNow();
        var sydney = TimeZoneInfo.ConvertTime(now, StoreInventoryTime.ZoneOf(null));
        if (sydney.Hour < RunHour)
        {
            return StoreReorderDue.Nothing;
        }
        var settings = await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled && setting.StockDate != null)
            .ToListAsync();
        if (settings.Count == 0)
        {
            return StoreReorderDue.Nothing;
        }
        var codes = settings.Select(setting => setting.StoreCode).ToList();
        var stores = (await _db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted && codes.Contains(store.StoreCode))
            .ToListAsync())
            .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
            .GroupBy(store => store.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);
        var since = now.UtcDateTime.Date.AddDays(-2);
        var runs = (await _db.Queryable<StoreReorderRun>()
            .Where(run => run.RunDate >= since && codes.Contains(run.StoreCode))
            .ToListAsync())
            .ToLookup(run => run.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase);

        var due = new List<string>();
        foreach (var setting in settings.OrderBy(setting => setting.StoreCode, StringComparer.OrdinalIgnoreCase))
        {
            if (!stores.TryGetValue(setting.StoreCode.Trim(), out var store))
            {
                continue;
            }
            var today = TimeZoneInfo.ConvertTime(now, StoreInventoryTime.ZoneOf(store)).Date;
            // 库存算到今天 = 昨天的销量统计已经确认完整（或者等到了兜底的钟点），库存也按它重算过了。
            // 订货接着它算，用的是同一批销量；库存还没算好就先不算，下一轮再看。
            if (setting.StockDate!.Value.Date != today)
            {
                continue;
            }
            var run = runs[setting.StoreCode.Trim()].FirstOrDefault(row => row.RunDate.Date == today);
            if (!IsDue(run, now.UtcDateTime))
            {
                continue;
            }
            due.Add(setting.StoreCode);
        }
        if (!stores.Keys.Any())
        {
            // 启用了库存的店都停业了：和一家都没启用一样，什么都不做。
            return StoreReorderDue.Nothing;
        }
        var innerRun = await LoadInnerRunAsync(sydney.Date);
        var inners = due.Count > 0
            ? IsDue(innerRun, now.UtcDateTime)
            : innerRun is { Status: StoreReorderRunStatuses.Failed } && IsDue(innerRun, now.UtcDateTime);
        return new StoreReorderDue(due, inners);
    }

    /// <summary>今天还要不要（再）算：成功过的不算；试够次数的等明天；刚失败的隔一阵再试。</summary>
    private static bool IsDue(StoreReorderRun? run, DateTime utcNow) =>
        run is not ({ Status: StoreReorderRunStatuses.Succeeded } or { AttemptCount: >= MaxAttemptsPerDay })
        && (run is not { Status: StoreReorderRunStatuses.Failed } || utcNow - run.CompletedAtUtc >= RetryDelay);

    /// <summary>分店编码为空的那一行：全公司的最小订货量今天算得怎么样。</summary>
    private Task<StoreReorderRun> LoadInnerRunAsync(DateTime sydneyToday) =>
        _db.Queryable<StoreReorderRun>().FirstAsync(row => row.StoreCode == "" && row.RunDate == sydneyToday);

    /// <summary>
    /// 全公司的最小订货量一天重算一次，排在各店之前：各店的建议量才按今天的值取整。
    /// 算不出来不拦各店（先用昨天的值），隔一阵再试，同样一天最多试几次。
    /// </summary>
    public async Task EnsureInnersAsync(CancellationToken cancellationToken)
    {
        var startedAt = timeProvider.GetUtcNow();
        var today = TimeZoneInfo.ConvertTime(startedAt, StoreInventoryTime.ZoneOf(null)).Date;
        if (!IsDue(await LoadInnerRunAsync(today), startedAt.UtcDateTime))
        {
            return;
        }
        var elapsed = Stopwatch.StartNew();
        var run = new StoreReorderRun
        {
            StoreCode = string.Empty,
            RunDate = today,
            Trigger = StoreReorderRunTriggers.Scheduled,
            StartedAtUtc = startedAt.UtcDateTime,
        };
        try
        {
            var result = await inners.RecalculateAsync(cancellationToken);
            run.Status = StoreReorderRunStatuses.Succeeded;
            // 这一行没有建议和机会可数，记这次新增、改动了几个商品的最小订货量。
            run.SuggestionCount = result.Inserted + result.Updated;
            logger.LogInformation(
                "最小订货量已重算: Products={Products}, Inserted={Inserted}, Updated={Updated}, ElapsedMs={ElapsedMs}",
                result.ProductCount, result.Inserted, result.Updated, elapsed.ElapsedMilliseconds);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            run.Status = StoreReorderRunStatuses.Failed;
            run.ErrorMessage = exception.Message;
            logger.LogError(exception, "最小订货量重算失败，各店先按上一次的值算，隔一阵再试");
        }
        run.CompletedAtUtc = timeProvider.GetUtcNow().UtcDateTime;
        run.DurationMs = (int)Math.Min(int.MaxValue, elapsed.ElapsedMilliseconds);
        await StoreReorderRunLog.SaveAsync(_db, run);
    }
}
