namespace BlazorApp.Api.Services.Planogram;

// 定价现状（设计器里就地改价 / 打折 / 改等级之前看的，只读）的请求与返回。
// 单独放一个文件：陈列方案自己的 DTO 在 PlanogramDtos.cs，两边各改各的。

/// <summary>定价现状的请求体。</summary>
public sealed class PlanogramProductPricingRequest
{
    /// <summary>商品编码（ProductCode），最多 200 个；空值与重复会被忽略。</summary>
    public List<string>? ProductCodes { get; set; }
}

public sealed class PlanogramProductPricingDto
{
    /// <summary>启用且未删除的分店数：改价时勾选「同步分店零售价」就是作用到这些店。</summary>
    public int ActiveStoreCount { get; set; }

    /// <summary>主档里查得到（未删除）的商品各一条；查不到的编码不返回。</summary>
    public List<PlanogramProductPricingItemDto> Items { get; set; } = new();
}

public sealed class PlanogramProductPricingItemDto
{
    /// <summary>与请求里的写法完全一致，页面可以直接按它对回去。</summary>
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>主档零售价（Product.RetailPrice）：陈列图价签上印的就是它。</summary>
    public decimal? ProductRetailPrice { get; set; }

    /// <summary>有没有仓库商品记录。没有的（比如本地供应商直送的商品）不能在这里改价：改价接口要求仓库商品存在。</summary>
    public bool HasWarehouseProduct { get; set; }

    /// <summary>仓库零售价（WarehouseProduct.OEMPrice）；没有仓库商品记录或没填时为 null。</summary>
    public decimal? WarehouseRetailPrice { get; set; }

    /// <summary>
    /// 分店价格任务现在按哪个零售价比较：仓库零售价优先，其次主档零售价（与价格任务服务同一口径）。
    /// 它和 <see cref="ProductRetailPrice"/> 不一样时，价签上的数字就不是分店任务的目标价，页面要说清楚。
    /// </summary>
    public decimal? TargetRetailPrice { get; set; }

    /// <summary>建议折扣（减免比例 0~1，0.2 = 减 20%）；null = 未设置（不比较分店折扣），0 = 明确无折扣。</summary>
    public decimal? SuggestedDiscountRate { get; set; }

    /// <summary>商品等级 A / B / C / D；未分级为 null。</summary>
    public string? Grade { get; set; }

    /// <summary>等级记录的 Id：改回「未分级」要按它删除；未分级为 null。</summary>
    public string? GradeId { get; set; }

    /// <summary>各启用分店现在的价格概况。</summary>
    public PlanogramStorePriceSummaryDto Stores { get; set; } = new();

    /// <summary>这个商品还没完成的「改价格」任务有多少家店（只算启用分店）。</summary>
    public int PendingPriceUpdateStores { get; set; }

    /// <summary>这个商品还没完成的「待换标签」任务有多少家店（只算启用分店）。</summary>
    public int PendingLabelOnlyStores { get; set; }
}

public sealed class PlanogramStorePriceSummaryDto
{
    /// <summary>启用分店里有这个商品价格行的店数。</summary>
    public int StoreCount { get; set; }

    /// <summary>
    /// 其中自动定价的店数：零售价由进价策略推导，不比较零售价，所以不会因为零售价不同收到「改价格」任务。
    /// 但改价时勾了「同步分店零售价」，这些店的价格照样被直接改成新价，并收到「待换标签」。
    /// </summary>
    public int AutoPricingStoreCount { get; set; }

    /// <summary>
    /// 其中标成特殊商品的店数（分店刻意定价）：不生成价格任务。
    /// 但改价时勾了「同步分店零售价」，这些店的价格照样被直接改成新价（原入口的行内改价就是这样）。
    /// </summary>
    public int SpecialStoreCount { get; set; }

    /// <summary>其中本店折扣不为 0 的店数。</summary>
    public int DiscountedStoreCount { get; set; }

    public decimal? MinRetailPrice { get; set; }

    public decimal? MaxRetailPrice { get; set; }

    /// <summary>按分店零售价分组，店数多的在前；最多 6 组，其余并进 <see cref="OtherPriceStoreCount"/>。</summary>
    public List<PlanogramStorePriceGroupDto> PriceGroups { get; set; } = new();

    public int OtherPriceStoreCount { get; set; }

    /// <summary>按本店折扣分组（没设折扣算 0），店数多的在前；最多 6 组，其余并进 <see cref="OtherDiscountStoreCount"/>。</summary>
    public List<PlanogramStoreDiscountGroupDto> DiscountGroups { get; set; } = new();

    public int OtherDiscountStoreCount { get; set; }
}

public sealed class PlanogramStorePriceGroupDto
{
    /// <summary>分店零售价（两位小数）；分店价格行没填零售价时为 null。</summary>
    public decimal? RetailPrice { get; set; }

    public int StoreCount { get; set; }
}

public sealed class PlanogramStoreDiscountGroupDto
{
    /// <summary>本店折扣（减免比例，四位小数）；没设折扣算 0。</summary>
    public decimal DiscountRate { get; set; }

    public int StoreCount { get; set; }
}
