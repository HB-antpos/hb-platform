using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Services.Planogram;

public interface IPlanogramProductPricingService
{
    /// <summary>
    /// 一批商品的定价现状：主档零售价（陈列图价签上的数字）、仓库零售价、建议折扣、等级、各启用分店的现价分布、未完成的价格任务数。
    /// 只读，不写任何数据。
    /// </summary>
    Task<ApiResponse<PlanogramProductPricingDto>> GetAsync(
        PlanogramProductPricingRequest request, CancellationToken cancellationToken);
}

/// <summary>
/// 陈列图设计器里就地改价 / 打折 / 改等级之前看的「定价现状」（权限 Planogram.View）。
/// <para>
/// 这里只负责读。真正的修改不经过陈列图：改价走仓库商品的行内改价接口，打折走价格任务的建议折扣接口，
/// 改等级走商品等级接口——权限、审计、分店价格任务都由那三个原入口自己负责，陈列图不另开一条写路径。
/// </para>
/// <para>口径：</para>
/// <list type="bullet">
/// <item>价格任务按哪个零售价比较、建议折扣是多少、哪些任务算未完成，都直接问价格任务服务，不在这里重写一遍规则；</item>
/// <item>分店范围 = 启用且未删除的分店（改价勾选「同步分店零售价」时作用的也是这些店）；</item>
/// <item>金额按两位小数、折扣按四位小数归并（与价格任务比较价格时用的舍入一致），分店没设折扣算 0。</item>
/// </list>
/// </summary>
public sealed class PlanogramProductPricingService : IPlanogramProductPricingService
{
    /// <summary>一次最多查多少个商品：设计器里一次只看选中的那一个，留出余量给以后的多选。</summary>
    internal const int MaxProductCodes = 200;

    /// <summary>分店价格 / 折扣最多列几组，其余并进「其它」。</summary>
    internal const int MaxGroups = 6;

    private readonly ISqlSugarClient _db;
    private readonly IStorePriceUpdateTaskService _priceTasks;

    public PlanogramProductPricingService(SqlSugarContext context, IStorePriceUpdateTaskService priceTasks)
        : this(context.Db, priceTasks)
    {
    }

    internal PlanogramProductPricingService(ISqlSugarClient db, IStorePriceUpdateTaskService priceTasks)
    {
        _db = db;
        _priceTasks = priceTasks;
    }

    public async Task<ApiResponse<PlanogramProductPricingDto>> GetAsync(
        PlanogramProductPricingRequest request, CancellationToken cancellationToken)
    {
        request ??= new PlanogramProductPricingRequest();
        var errors = new PlanogramFieldErrors();

        // 与价签附加信息同一个写法：不改写编码本身，只去掉空值和重复。
        var codes = (request.ProductCodes ?? new List<string>())
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (codes.Count > MaxProductCodes)
        {
            errors.Add("productCodes", $"一次最多查 {MaxProductCodes} 个商品，当前 {codes.Count} 个");
            return errors.ToFailure<PlanogramProductPricingDto>();
        }

        var activeStoreCodes = await LoadActiveStoreCodesAsync(cancellationToken);
        var result = new PlanogramProductPricingDto { ActiveStoreCount = activeStoreCodes.Count };
        if (codes.Count == 0)
        {
            return ApiResponse<PlanogramProductPricingDto>.OK(result);
        }

        // SQL Server 默认排序规则不分大小写，这里的字典也不分，保证库里查得到的都能对回请求里的写法。
        var products = (await _db.Queryable<Product>()
                .Where(product => codes.Contains(product.ProductCode!) && product.IsDeleted == false)
                .Select(product => new { product.ProductCode, product.RetailPrice })
                .ToListAsync(cancellationToken))
            .GroupBy(product => product.ProductCode!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First().RetailPrice, StringComparer.OrdinalIgnoreCase);

        var warehouse = (await _db.Queryable<WarehouseProduct>()
                .Where(row => codes.Contains(row.ProductCode) && row.IsDeleted == false)
                .Select(row => new { row.ProductCode, row.OEMPrice })
                .ToListAsync(cancellationToken))
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First().OEMPrice, StringComparer.OrdinalIgnoreCase);

        var grades = (await _db.Queryable<ProductGrade>()
                .Where(row => codes.Contains(row.ProductCode) && row.IsDeleted == false)
                .Select(row => new { row.Id, row.ProductCode, row.Grade })
                .ToListAsync(cancellationToken))
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

        // 目标价（仓库零售价优先，其次主档零售价）和建议折扣：直接用价格任务服务自己的口径。
        var targets = await _priceTasks.GetPriceTargetsAsync(codes, cancellationToken);

        var storeRows = activeStoreCodes.Count == 0
            ? new List<StorePriceRow>()
            : await _db.Queryable<StoreRetailPrice>()
                .Where(row =>
                    row.ProductCode != null
                    && codes.Contains(row.ProductCode)
                    && row.StoreCode != null
                    && activeStoreCodes.Contains(row.StoreCode)
                    && row.IsDeleted == false)
                .Select(row => new StorePriceRow
                {
                    ProductCode = row.ProductCode!,
                    StoreCode = row.StoreCode!,
                    RetailPrice = row.StoreRetailPriceValue,
                    DiscountRate = row.DiscountRate,
                    IsAutoPricing = row.IsAutoPricing,
                    IsSpecialProduct = row.IsSpecialProduct,
                })
                .ToListAsync(cancellationToken);
        var storeRowsByCode = storeRows.ToLookup(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);

        // 未完成的任务也问价格任务服务（同店同商品多条时它只算最新的一条）；任务表还没建好时返回 null，按没有任务算。
        var pending = activeStoreCodes.Count == 0
            ? null
            : await _priceTasks.GetPendingTasksAsync(codes, activeStoreCodes, cancellationToken);
        var pendingByCode = (pending ?? Array.Empty<StorePendingPriceTask>())
            .ToLookup(task => task.ProductCode, StringComparer.OrdinalIgnoreCase);

        foreach (var code in codes)
        {
            // 主档里查不到（或已删除）的商品不返回：页面按「这个商品现在不能操作」处理。
            if (!products.TryGetValue(code, out var productRetailPrice))
            {
                continue;
            }

            var hasWarehouse = warehouse.TryGetValue(code, out var warehouseRetailPrice);
            targets.TryGetValue(code.Trim(), out var target);
            grades.TryGetValue(code, out var grade);
            var tasks = pendingByCode[code].ToList();

            result.Items.Add(new PlanogramProductPricingItemDto
            {
                ProductCode = code,
                ProductRetailPrice = productRetailPrice,
                HasWarehouseProduct = hasWarehouse,
                WarehouseRetailPrice = hasWarehouse ? warehouseRetailPrice : null,
                TargetRetailPrice = target?.RetailPrice,
                SuggestedDiscountRate = target?.DiscountRate,
                Grade = string.IsNullOrWhiteSpace(grade?.Grade) ? null : grade!.Grade.Trim().ToUpperInvariant(),
                GradeId = grade?.Id,
                Stores = SummarizeStores(storeRowsByCode[code]),
                PendingPriceUpdateStores = tasks.Count(task => task.Kind == StorePriceUpdateTaskKinds.PriceUpdate),
                PendingLabelOnlyStores = tasks.Count(task => task.Kind == StorePriceUpdateTaskKinds.LabelOnly),
            });
        }

        return ApiResponse<PlanogramProductPricingDto>.OK(result);
    }

    private async Task<List<string>> LoadActiveStoreCodesAsync(CancellationToken cancellationToken)
    {
        var storeCodes = await _db.Queryable<Store>()
            .Where(store => store.IsActive && store.IsDeleted == false)
            .Select(store => store.StoreCode)
            .ToListAsync(cancellationToken);
        return storeCodes
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    private sealed class StorePriceRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public decimal? RetailPrice { get; set; }
        public decimal? DiscountRate { get; set; }
        public bool IsAutoPricing { get; set; }
        public bool IsSpecialProduct { get; set; }
    }

    /// <summary>
    /// 把一个商品在各启用分店的价格行汇总成概况。金额、折扣的归并用价格任务比较价格时的同一套舍入，
    /// 这样「这里看到的是同一个价」和「任务认为价格相同」不会对不上。
    /// </summary>
    private static PlanogramStorePriceSummaryDto SummarizeStores(IEnumerable<StorePriceRow> rows)
    {
        // 同一家店同一个商品正常只有一行；万一有重复行，只算一次，免得店数虚高。
        var perStore = rows
            .GroupBy(row => row.StoreCode, StringComparer.OrdinalIgnoreCase)
            .Select(group => group.First())
            .ToList();

        var summary = new PlanogramStorePriceSummaryDto
        {
            StoreCount = perStore.Count,
            AutoPricingStoreCount = perStore.Count(row => row.IsAutoPricing),
            SpecialStoreCount = perStore.Count(row => row.IsSpecialProduct),
            DiscountedStoreCount = perStore.Count(row => StorePriceUpdateTaskService.Rate(row.DiscountRate) != 0m),
        };

        var prices = perStore.Select(row => StorePriceUpdateTaskService.Money(row.RetailPrice)).ToList();
        var known = prices.Where(price => price.HasValue).Select(price => price!.Value).ToList();
        if (known.Count > 0)
        {
            summary.MinRetailPrice = known.Min();
            summary.MaxRetailPrice = known.Max();
        }

        // 店数多的在前；店数一样时价格低的在前，没填价格的排最后——顺序固定，页面和测试都不用再排。
        var priceGroups = prices
            .GroupBy(price => price)
            .Select(group => new PlanogramStorePriceGroupDto { RetailPrice = group.Key, StoreCount = group.Count() })
            .OrderByDescending(group => group.StoreCount)
            .ThenBy(group => group.RetailPrice.HasValue ? 0 : 1)
            .ThenBy(group => group.RetailPrice ?? 0m)
            .ToList();
        summary.PriceGroups = priceGroups.Take(MaxGroups).ToList();
        summary.OtherPriceStoreCount = priceGroups.Skip(MaxGroups).Sum(group => group.StoreCount);

        var discountGroups = perStore
            .GroupBy(row => StorePriceUpdateTaskService.Rate(row.DiscountRate))
            .Select(group => new PlanogramStoreDiscountGroupDto { DiscountRate = group.Key, StoreCount = group.Count() })
            .OrderByDescending(group => group.StoreCount)
            .ThenBy(group => group.DiscountRate)
            .ToList();
        summary.DiscountGroups = discountGroups.Take(MaxGroups).ToList();
        summary.OtherDiscountStoreCount = discountGroups.Skip(MaxGroups).Sum(group => group.StoreCount);

        return summary;
    }
}
