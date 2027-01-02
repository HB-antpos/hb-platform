using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 一个商品在一家店的销量和预计日均（方案 3.9）。
/// 数量按订货单位：2 个及以上子项的套装是「套」（各子项合计 ÷ 子项个数），其余是件。
/// </summary>
/// <param name="RecentQuantity">截至昨天的 28 个整天的销量。</param>
/// <param name="RecentDaily">近 28 天日均；新开的店按实际有数的天数算。</param>
/// <param name="LastYearQuantity">去年同期往后 28 天的销量；没有去年的数时为空，不是 0。</param>
/// <param name="YearOverYear">今年同比（0.5–2）；用不上去年的数时为空。</param>
/// <param name="ForecastDaily">预计日均销量。</param>
public sealed record SalesForecast(
    decimal RecentQuantity,
    decimal RecentDaily,
    decimal? LastYearQuantity,
    decimal? LastYearDaily,
    decimal? YearOverYear,
    decimal ForecastDaily
)
{
    /// <summary>这家店近 28 天和去年同期都没卖过。</summary>
    public static readonly SalesForecast None = new(0, 0, null, null, null, 0);
}

/// <summary>一个商品该不该订、订多少。</summary>
/// <param name="Status">见 <see cref="StoreReorderStatuses"/>。</param>
/// <param name="DaysOfCover">当前库存还能卖几天；预计日均为 0 或无库存数据时为空。</param>
internal sealed record ReorderDecision(int Status, decimal TargetQuantity, int SuggestedQuantity, decimal? DaysOfCover);

/// <summary>一个数量在一种单据里出现了几次。</summary>
/// <param name="Source">见 <see cref="ProductOrderInnerSources"/>，进货单或仓库订单。</param>
internal sealed record InnerQuantityCount(int Quantity, int Count, int Source);

/// <param name="Source">这个数量主要来自哪种单据。</param>
/// <param name="MatchedLineCount">这个数量一共出现过几次。</param>
internal sealed record InnerHistory(int Quantity, int Source, int MatchedLineCount, int InvoiceLineCount, int WarehouseOrderLineCount)
{
    public int OrderLineCount => InvoiceLineCount + WarehouseOrderLineCount;
}

/// <summary>
/// 订货推荐里不碰数据库的口径（方案 3.9 和第 10 节第 6、13、14 条）。
/// 每日重算、手工刷新、标「已下单」后的即时更新、第 4 批的仓库配货都走这里，各处的数字才对得上。
/// </summary>
internal static class StoreReorderRules
{
    /// <summary>仓库（中国货）在主档里的本地供应商编码；也是「供应商填成公司自己」的旧进货单上的编码。</summary>
    public const string WarehouseSupplierCode = "200";

    public const int SalesWindowDays = 28;

    /// <summary>去年同期往前推 52 周整（星期几对齐），和商品历史页的「去年同期」是同一个口径。</summary>
    public const int LastYearOffsetDays = 364;

    /// <summary>去年那 28 天里至少要有这么多天有销量统计才用；缺的天数跳过，不当成 0。</summary>
    public const int MinLastYearDays = 14;

    public const decimal MinYearOverYear = 0.5m;
    public const decimal MaxYearOverYear = 2m;

    public const int DefaultOrderCycleDays = 14;
    public const int DefaultLeadTimeDays = 7;
    public const int DefaultSafetyDays = 7;

    public const int DefaultOpportunityMinStores = 8;
    public const decimal DefaultOpportunityMinAverageSales = 14m;
    public const int DefaultOpportunityDismissDays = 90;

    public const decimal MinStoreScale = 0.5m;
    public const decimal MaxStoreScale = 1.5m;

    /// <summary>去年同期往后 28 天全公司日均不到近 28 天的三成 = 季节货，过季了不推荐。</summary>
    public const decimal SeasonalRatio = 0.3m;

    /// <summary>「已下单」30 天没到货自动失效。</summary>
    public const int PlacedOrderExpiryDays = 30;

    /// <summary>仓库订单、录了单没入库的进货单，超过这么多天还没到就不再当已订未到：多半是单据没人管了。</summary>
    public const int PendingDocumentMaxAgeDays = 60;

    /// <summary>「本店没有」往回看多久：和库存预测一样是半年。</summary>
    public static DateTime HalfYearAgo(DateTime today) => today.Date.AddMonths(-StockContext.PredictionMonths);

    public static DateTime OneYearAgo(DateTime today) => today.Date.AddYears(-1);

    public static bool IsWarehouse(string? supplierCode) =>
        string.Equals(supplierCode?.Trim(), WarehouseSupplierCode, StringComparison.OrdinalIgnoreCase);

    /// <summary>今年同比：近 28 天日均 ÷ 去年同期 28 天日均，限制在 0.5–2 倍。去年没卖（或没有数）时为空，只用近 28 天。</summary>
    public static decimal? YearOverYear(decimal recentDaily, decimal? lastYearDaily) =>
        lastYearDaily is > 0
            ? Math.Clamp(Math.Round(Math.Max(0, recentDaily) / lastYearDaily.Value, 4, MidpointRounding.AwayFromZero), MinYearOverYear, MaxYearOverYear)
            : null;

    /// <summary>
    /// 预计日均销量 = 近 28 天日均 和「去年同期往后 28 天日均 × 今年同比」各占一半；没有去年同期数据的只用近 28 天。
    /// </summary>
    /// <param name="recentDays">近 28 天日均除以几天：通常是 28，新开的店是实际有数的天数。</param>
    /// <param name="lastYearQuantity">去年同期往后 28 天的销量；这个商品去年没有数时传空。</param>
    /// <param name="lastYearDays">去年那段里有销量统计的天数。</param>
    public static SalesForecast Forecast(
        decimal recentQuantity, int recentDays, decimal? lastYearQuantity, int lastYearDays, decimal? yearOverYear)
    {
        // 退货比卖的多时销量是负的，日均按 0。
        var recentDaily = recentDays > 0 ? Math.Round(Math.Max(0, recentQuantity) / recentDays, 4, MidpointRounding.AwayFromZero) : 0m;
        if (lastYearQuantity is not { } lastYear || yearOverYear is not { } ratio || lastYearDays < MinLastYearDays)
        {
            return new SalesForecast(recentQuantity, recentDaily, null, null, null, recentDaily);
        }
        var lastYearDaily = Math.Round(Math.Max(0, lastYear) / lastYearDays, 4, MidpointRounding.AwayFromZero);
        var forecast = Math.Round((recentDaily + lastYearDaily * ratio) / 2, 4, MidpointRounding.AwayFromZero);
        return new SalesForecast(recentQuantity, recentDaily, lastYear, lastYearDaily, ratio, forecast);
    }

    /// <summary>按最小订货量向上取整。</summary>
    public static int RoundUp(decimal quantity, int minOrderQuantity)
    {
        if (quantity <= 0)
        {
            return 0;
        }
        var inner = Math.Max(1, minOrderQuantity);
        return (int)Math.Min(int.MaxValue, Math.Ceiling(quantity / inner) * inner);
    }

    /// <summary>
    /// 目标库存 = 预计日均 × 覆盖天数；建议订货量 = 目标库存 − 当前库存 − 已订未到（不大于 0 就不订，按最小订货量向上取整）。
    /// 返回空 = 库存够卖，不用列出来。
    /// </summary>
    /// <param name="stockQuantity">当前库存；空 = 无库存数据，不给建议量。</param>
    /// <param name="leadSafetyDays">到货天数 + 安全天数：库存撑不到这么多天才是「该订了」。</param>
    public static ReorderDecision? Decide(
        decimal? stockQuantity, decimal forecastDaily, int coverDays, int leadSafetyDays, decimal onOrderQuantity, int minOrderQuantity)
    {
        var target = Math.Round(Math.Max(0, forecastDaily) * Math.Max(0, coverDays), 2, MidpointRounding.AwayFromZero);
        if (stockQuantity is not { } stock)
        {
            return new ReorderDecision(StoreReorderStatuses.NoStockData, target, 0, null);
        }
        // 盘过的商品卖超了库存会是负数；按 0 算，不为了补这个负数多订。
        var onHand = Math.Max(0, stock);
        var daysOfCover = forecastDaily > 0 ? Math.Round(onHand / forecastDaily, 2, MidpointRounding.AwayFromZero) : (decimal?)null;
        var shortage = target - onHand;
        var need = shortage - Math.Max(0, onOrderQuantity);
        if (need > 0)
        {
            var status = daysOfCover < leadSafetyDays ? StoreReorderStatuses.Due : StoreReorderStatuses.CanWait;
            return new ReorderDecision(status, target, RoundUp(need, minOrderQuantity), daysOfCover);
        }
        // 光看库存是缺的，是已订未到的货把它补够了。
        return shortage > 0 ? new ReorderDecision(StoreReorderStatuses.Ordered, target, 0, daysOfCover) : null;
    }

    /// <summary>本店规模系数 = 本店近 28 天总销量 ÷ 在卖的那些店的平均总销量，限制在 0.5–1.5。</summary>
    public static decimal StoreScale(decimal storeTotalSales, decimal sellingStoresAverageSales) =>
        sellingStoresAverageSales > 0
            ? Math.Clamp(Math.Round(Math.Max(0, storeTotalSales) / sellingStoresAverageSales, 4, MidpointRounding.AwayFromZero), MinStoreScale, MaxStoreScale)
            : 1m;

    /// <summary>
    /// 首批建议量 = 在卖的店的店均日销 × 本店规模系数 × 覆盖天数，按最小订货量向上取整。
    /// 传进来的是店均近 28 天销量（两位小数，也就是存下来的那个数），不是除过 28 的日销：先乘后除，取整前先化到两位小数。
    /// 除不尽的日销连乘回来会带一个极小的尾数（18 ÷ 28 × 28 得到 18.000…01），向上取整就凭空多出一个最小订货量；
    /// 每天重算和总部改最小订货量后的当场重算都用这一个数，两边算出来才一样。
    /// </summary>
    public static int FirstOrder(decimal averageStoreSales28Days, decimal storeScale, int coverDays, int minOrderQuantity) =>
        RoundUp(
            Math.Round(Math.Max(0, averageStoreSales28Days) * storeScale * coverDays / SalesWindowDays, 2, MidpointRounding.AwayFromZero),
            minOrderQuantity);

    /// <summary>
    /// 历史上订过的最小数量（方案 3.9 和第 10 节第 14 条）：两种单据的订货行放在一起看，
    /// 一个数量至少出现过 2 次、而且占全部订货行的一成以上才算数，取其中最小的。
    /// 全公司只有一条订货记录的先用那一次的数量；行数不少但没有一个数量够得上的（每次订的都不一样），用出现最多的那个。
    /// </summary>
    public static InnerHistory? InnerFromHistory(IEnumerable<InnerQuantityCount> counts)
    {
        var rows = counts.Where(row => row.Quantity > 0 && row.Count > 0).ToList();
        if (rows.Count == 0)
        {
            return null;
        }
        var invoiceLines = rows.Where(row => row.Source == ProductOrderInnerSources.SupplierInvoice).Sum(row => row.Count);
        var warehouseLines = rows.Where(row => row.Source == ProductOrderInnerSources.WarehouseOrder).Sum(row => row.Count);
        var total = invoiceLines + warehouseLines;
        var byQuantity = rows
            .GroupBy(row => row.Quantity)
            .Select(group => new
            {
                Quantity = group.Key,
                Count = group.Sum(row => row.Count),
                // 两种单据里都有这个数量时，记出现得多的那种。
                Source = group.OrderByDescending(row => row.Count).ThenBy(row => row.Source).First().Source,
            })
            .ToList();
        var picked = byQuantity
            .Where(item => item.Count >= 2 && item.Count * 10 >= total)
            .OrderBy(item => item.Quantity)
            .FirstOrDefault()
            ?? byQuantity.OrderByDescending(item => item.Count).ThenBy(item => item.Quantity).First();
        return new InnerHistory(picked.Quantity, picked.Source, picked.Count, invoiceLines, warehouseLines);
    }

    /// <summary>生效的最小订货量 = 总部手工改的 → 历史最小 → 仓库档案 → 1。</summary>
    public static int EffectiveInner(int? manualQuantity, int? historyQuantity, int? archiveQuantity) =>
        manualQuantity is > 0 ? manualQuantity.Value
        : historyQuantity is > 0 ? historyQuantity.Value
        : archiveQuantity is > 0 ? archiveQuantity.Value
        : 1;

    /// <summary>节日商品清单上的节日有没有固定的节期；「自定义」「Diaries」没有，判断不了过没过节，交给季节货那条规则。</summary>
    public static bool HasFixedSeason(int holidayType) =>
        Enum.IsDefined(typeof(HolidayType), holidayType)
        && (HolidayType)holidayType is not (HolidayType.Custom or HolidayType.Diaries);

    /// <summary>节日商品清单里的商品是不是不在节期里（过了节，或者还没到）。节期沿用节日商品页面的那一份。</summary>
    public static bool IsPastHoliday(int holidayType, DateTime today)
    {
        if (!HasFixedSeason(holidayType))
        {
            return false;
        }
        var (start, end) = ((HolidayType)holidayType).GetDateRange(today.Year);
        return today.Date < start.Date || today.Date > end.Date;
    }

    /// <summary>去年同期往后 28 天全公司日均 ÷ 近 28 天全公司日均；近 28 天没卖或去年没有数时为空。</summary>
    public static decimal? LastYearForwardRatio(decimal recentDaily, decimal? lastYearForwardDaily) =>
        recentDaily > 0 && lastYearForwardDaily is { } lastYear
            ? Math.Round(Math.Max(0, lastYear) / recentDaily, 4, MidpointRounding.AwayFromZero)
            : null;

    /// <summary>建档满一年、去年这时候往后基本不卖的是季节货。</summary>
    public static bool IsSeasonal(decimal? lastYearForwardRatio) => lastYearForwardRatio < SeasonalRatio;
}
