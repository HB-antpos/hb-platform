using System.Globalization;
using System.Linq.Expressions;
using BlazorApp.Api.Data;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.Planogram;

public interface IPlanogramProductInsightService
{
    /// <summary>
    /// 一批商品现在的供货状态（下架 / 断货），以及某个营业日区间内全部门店的销售件数（给了区间才查）。只读，不写任何数据。
    /// </summary>
    Task<ApiResponse<PlanogramProductInsightsDto>> GetAsync(
        PlanogramProductInsightsRequest request, CancellationToken cancellationToken);
}

/// <summary>
/// 陈列图价签的附加信息（权限 Planogram.View）。口径：
/// <list type="bullet">
/// <item>下架 = 商品主档已停用 / 已删除，或仓库商品已下架（暂停向分店供货）；</item>
/// <item>断货 = 仓库已下架，但当前有效的供货说明登记的是「会补货」（分店端看到的是「暂时缺货 · 计划补货」）；</item>
/// <item>没有仓库商品记录的商品（不归仓库供货，比如本地供应商直送）按正常算，不标色；</item>
/// <item>销量 = <see cref="ProductStoreDailySalesStatistic"/>（日期 × 分店 × 供应商 × 商品的日汇总）在区间内的件数合计：全部门店，退货已扣，套装按卖出的套数算。</item>
/// </list>
/// 断货不看 <see cref="WarehouseProduct.StockQuantity"/>：总部库存同步 2026-09 起已停，新建商品默认写 0，这个数没有人维护，
/// 按它判断会把刚到货的新品全标成断货。
/// </summary>
public sealed class PlanogramProductInsightService : IPlanogramProductInsightService
{
    /// <summary>一次最多查多少个商品：与一个方案的明细上限一致。</summary>
    internal const int MaxProductCodes = PlanogramPlanService.MaxItems;

    /// <summary>销量区间最长多少天（3 年）。</summary>
    internal const int MaxSalesRangeDays = 1096;

    // IN 子句分批：SQL Server 单语句最多 2100 个参数。
    private const int QueryChunkSize = 500;

    private const string DateFormat = "yyyy-MM-dd";

    private readonly ISqlSugarClient _db;

    public PlanogramProductInsightService(SqlSugarContext context)
        : this(context.Db)
    {
    }

    internal PlanogramProductInsightService(ISqlSugarClient db)
    {
        _db = db;
    }

    public async Task<ApiResponse<PlanogramProductInsightsDto>> GetAsync(
        PlanogramProductInsightsRequest request, CancellationToken cancellationToken)
    {
        request ??= new PlanogramProductInsightsRequest();
        var errors = new PlanogramFieldErrors();

        // 与方案详情取商品行同一个写法：不改写编码本身，只去掉空值和重复。
        var codes = (request.ProductCodes ?? new List<string>())
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (codes.Count > MaxProductCodes)
        {
            errors.Add("productCodes", $"一次最多查 {MaxProductCodes} 个商品，当前 {codes.Count} 个");
        }

        var range = ParseSalesRange(request.SalesFrom, request.SalesTo, errors);
        if (errors.Any)
        {
            return errors.ToFailure<PlanogramProductInsightsDto>();
        }

        var result = new PlanogramProductInsightsDto
        {
            SalesFrom = range?.From.ToString(DateFormat, CultureInfo.InvariantCulture),
            SalesTo = range?.To.ToString(DateFormat, CultureInfo.InvariantCulture),
        };
        if (codes.Count == 0)
        {
            return ApiResponse<PlanogramProductInsightsDto>.OK(result);
        }

        var statuses = await LoadSupplyStatusesAsync(_db, codes, cancellationToken);
        var known = codes.Where(statuses.ContainsKey).ToList();
        var sales = range is null ? null : await LoadSalesAsync(known, range.Value, cancellationToken);

        result.Items = known
            .Select(code => new PlanogramProductInsightItemDto
            {
                ProductCode = code,
                SupplyStatus = statuses[code],
                // 区间内一件没卖的商品在汇总表里没有行，补成 0，页面上才分得清「没卖过」和「没取到」。
                SalesQuantity = sales is null ? null : sales.GetValueOrDefault(code),
            })
            .ToList();
        return ApiResponse<PlanogramProductInsightsDto>.OK(result);
    }

    // ---------------------------------------------------------------- 销量区间

    private readonly record struct SalesRange(DateOnly From, DateOnly To);

    /// <summary>两个日期要么都给、要么都不给；都不给返回 null（只查供货状态）。不合法时把原因收进 <paramref name="errors"/>。</summary>
    private static SalesRange? ParseSalesRange(string? from, string? to, PlanogramFieldErrors errors)
    {
        var hasFrom = !string.IsNullOrWhiteSpace(from);
        var hasTo = !string.IsNullOrWhiteSpace(to);
        if (!hasFrom && !hasTo)
        {
            return null;
        }

        if (!hasFrom || !hasTo)
        {
            errors.Add(hasFrom ? "salesTo" : "salesFrom", "销量区间的开始和结束日期要一起给");
            return null;
        }

        var fromOk = TryParseDate(from, out var start);
        var toOk = TryParseDate(to, out var end);
        if (!fromOk)
        {
            errors.Add("salesFrom", $"销量区间的开始日期格式不对，应为 {DateFormat}");
        }

        if (!toOk)
        {
            errors.Add("salesTo", $"销量区间的结束日期格式不对，应为 {DateFormat}");
        }

        if (!fromOk || !toOk)
        {
            return null;
        }

        if (end < start)
        {
            errors.Add("salesTo", "销量区间的结束日期不能早于开始日期");
            return null;
        }

        if (end.DayNumber - start.DayNumber + 1 > MaxSalesRangeDays)
        {
            errors.Add("salesTo", $"销量区间最长 {MaxSalesRangeDays} 天");
            return null;
        }

        return new SalesRange(start, end);
    }

    private static bool TryParseDate(string? value, out DateOnly date) =>
        DateOnly.TryParseExact(value?.Trim(), DateFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out date);

    // ---------------------------------------------------------------- 供货状态

    /// <summary>
    /// 一个商品的供货状态。<paramref name="warehouseActive"/> 为 null 表示没有仓库商品记录；
    /// <paramref name="openSupplyPlan"/> 是当前有效（未关闭）的供货说明，没有登记时为 null。
    /// </summary>
    internal static string ResolveSupplyStatus(bool productAvailable, bool? warehouseActive, string? openSupplyPlan)
    {
        // 主档已停用 / 已删除：门店已经不能卖，按下架算。
        if (!productAvailable)
        {
            return PlanogramSupplyStatus.Delisted;
        }

        // 仓库在供货，或者这个商品根本不归仓库供货：正常。
        if (warehouseActive != false)
        {
            return PlanogramSupplyStatus.Normal;
        }

        // 仓库已下架：登记了「会补货」的只是暂时没货；不再供应、季节性、尚未确定和没登记说明的都算下架。
        return string.Equals(openSupplyPlan, WarehouseProductSupplyPlans.WillRestock, StringComparison.Ordinal)
            ? PlanogramSupplyStatus.OutOfStock
            : PlanogramSupplyStatus.Delisted;
    }

    /// <summary>
    /// 上面这套规则的查询写法：只留供货状态在 <paramref name="statuses"/> 里的商品（多选取并集）。
    /// 改规则时两处要一起改，测试会拿筛选结果和列表行上的状态逐个比对。
    /// 传进来的查询必须已经排除停用、已删除的商品：它们一律算下架，这里只看仓库，不再判断主档。
    /// <para>
    /// 每种选法都只用一个 EXISTS / NOT EXISTS（选两种就是「不是第三种」）。不要改成几段条件用 OR 相连：
    /// SQL Server 遇到 OR 相连的 EXISTS 没法整批比对，线上十几万商品选「下架 + 断货」60 秒都没查完。
    /// </para>
    /// </summary>
    internal static ISugarQueryable<Product> WhereSupplyStatusIn(
        ISugarQueryable<Product> query, IReadOnlyCollection<string> statuses)
    {
        // 选了上架：去掉没选的那几种；没选上架：只留选中的那几种。
        var exclude = statuses.Contains(PlanogramSupplyStatus.Normal);
        var delisted = statuses.Contains(PlanogramSupplyStatus.Delisted) != exclude;
        var outOfStock = statuses.Contains(PlanogramSupplyStatus.OutOfStock) != exclude;
        var willRestock = WarehouseProductSupplyPlans.WillRestock;

        Expression<Func<Product, bool>> match;
        if (delisted && outOfStock)
        {
            // 下架和断货一起：仓库已下架的都算，不用看供货说明。
            match = product => SqlFunc.Subqueryable<WarehouseProduct>()
                .Where(row => row.ProductCode == product.ProductCode && row.IsDeleted == false && row.IsActive == false)
                .Any();
        }
        else if (delisted)
        {
            // 下架：仓库已下架，并且当前有效的说明不是「会补货」（或没登记说明）。
            match = product => SqlFunc.Subqueryable<WarehouseProduct>()
                .Where(row => row.ProductCode == product.ProductCode && row.IsDeleted == false && row.IsActive == false
                    && SqlFunc.Subqueryable<WarehouseProductSupplyNotice>()
                        .Where(notice => notice.ProductCode == row.ProductCode && notice.ClosedAtUtc == null && notice.SupplyPlan == willRestock)
                        .NotAny())
                .Any();
        }
        else if (outOfStock)
        {
            // 断货：仓库已下架，并且当前有效的说明是「会补货」。
            match = product => SqlFunc.Subqueryable<WarehouseProduct>()
                .Where(row => row.ProductCode == product.ProductCode && row.IsDeleted == false && row.IsActive == false
                    && SqlFunc.Subqueryable<WarehouseProductSupplyNotice>()
                        .Where(notice => notice.ProductCode == row.ProductCode && notice.ClosedAtUtc == null && notice.SupplyPlan == willRestock)
                        .Any())
                .Any();
        }
        else
        {
            // 一种没选、或三种全选：不筛选。
            return query;
        }

        return query.Where(exclude ? Expression.Lambda<Func<Product, bool>>(Expression.Not(match.Body), match.Parameters) : match);
    }

    /// <summary>
    /// 返回「请求里的编码 → 供货状态」；主档里查不到的编码不在结果里。
    /// 价签接口和商品行（列表、方案详情）共用这一份取数。
    /// </summary>
    internal static async Task<Dictionary<string, string>> LoadSupplyStatusesAsync(
        ISqlSugarClient db, IReadOnlyList<string> codes, CancellationToken cancellationToken)
    {
        // SQL Server 默认排序规则不分大小写，这里的字典也不分，保证库里查得到的都能对回请求里的写法。
        var available = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        var warehouse = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
        var plans = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        foreach (var chunk in codes.Chunk(QueryChunkSize))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var batch = chunk.ToList();

            var products = await db.Queryable<Product>()
                .Where(product => batch.Contains(product.ProductCode!))
                .Select(product => new { product.ProductCode, product.IsActive, product.IsDeleted })
                .ToListAsync(cancellationToken);
            foreach (var product in products)
            {
                available.TryAdd(product.ProductCode!, product.IsActive && !product.IsDeleted);
            }

            var warehouseRows = await db.Queryable<WarehouseProduct>()
                .Where(row => batch.Contains(row.ProductCode) && row.IsDeleted == false)
                .Select(row => new { row.ProductCode, row.IsActive })
                .ToListAsync(cancellationToken);
            foreach (var row in warehouseRows)
            {
                warehouse.TryAdd(row.ProductCode, row.IsActive);
            }

            // 供货说明只在仓库下架时才有意义，只查这一批里已下架的。
            var offShelf = warehouseRows.Where(row => !row.IsActive).Select(row => row.ProductCode).ToList();
            if (offShelf.Count == 0)
            {
                continue;
            }

            // 同一商品同时最多一条未关闭的说明（表上有「未关闭 + 商品」的唯一索引），所以直接按商品取，不用再挑。
            var notices = await db.Queryable<WarehouseProductSupplyNotice>()
                .Where(notice => offShelf.Contains(notice.ProductCode) && notice.ClosedAtUtc == null)
                .Select(notice => new { notice.ProductCode, notice.SupplyPlan })
                .ToListAsync(cancellationToken);
            foreach (var notice in notices)
            {
                plans[notice.ProductCode] = notice.SupplyPlan;
            }
        }

        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var code in codes)
        {
            if (!available.TryGetValue(code, out var productAvailable))
            {
                continue;
            }

            bool? warehouseActive = warehouse.TryGetValue(code, out var active) ? active : null;
            result[code] = ResolveSupplyStatus(productAvailable, warehouseActive, plans.GetValueOrDefault(code));
        }

        return result;
    }

    // ---------------------------------------------------------------- 销量

    private sealed class SalesRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public int Quantity { get; set; }
    }

    /// <summary>返回「请求里的编码 → 区间内全部门店件数」；区间内没有销售的商品不在结果里。</summary>
    private async Task<Dictionary<string, int>> LoadSalesAsync(
        IReadOnlyList<string> codes, SalesRange range, CancellationToken cancellationToken)
    {
        // Date 是营业日。历史数据可能带时间部分，所以用半开区间 [开始日 0 点, 结束日次日 0 点)，两种情况都对。
        var start = range.From.ToDateTime(TimeOnly.MinValue);
        var endExclusive = range.To.AddDays(1).ToDateTime(TimeOnly.MinValue);

        var totals = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in codes.Chunk(QueryChunkSize))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var batch = chunk.ToList();

            // 条件直接写在列上（不套函数），走 (ProductCode, Date) 那个带件数的索引；在数据库里按商品合计，不把日明细拉回来。
            // 同一商品同一天同一分店可能有多行（供应商也是主键的一部分），必须合计。
            // With(SqlWith.Null) 去掉默认的 NOLOCK：这张表营业时段每半小时重写当天的行，脏读会读到写了一半的数（与批量销售分析同一个读法）。
            var rows = await _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                .Where(row => batch.Contains(row.ProductCode) && row.Date >= start && row.Date < endExclusive)
                .GroupBy(row => row.ProductCode)
                .Select(row => new SalesRow
                {
                    ProductCode = row.ProductCode,
                    Quantity = SqlFunc.AggregateSum(row.TotalQuantity),
                })
                .ToListAsync(cancellationToken);
            foreach (var row in rows)
            {
                totals[row.ProductCode] = totals.GetValueOrDefault(row.ProductCode) + row.Quantity;
            }
        }

        var result = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var code in codes)
        {
            if (totals.TryGetValue(code, out var quantity))
            {
                result[code] = quantity;
            }
        }

        return result;
    }
}
