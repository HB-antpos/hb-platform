using SqlSugar;

namespace BlazorApp.Shared.Models;

// 分店库存第 4 批「仓库配货」（方案 docs/plans/2026-12-31-store-inventory.md 3.10、第 4 节）。
// 两张表由迁移 20270102.003-store-allocation 建，实体不进 SqlSugarContext 的自动建表清单。

/// <summary>仓库订单的来源（WareHouseOrder.SourceType）。空和 0 都是分店自己下的单。</summary>
public static class WareHouseOrderSources
{
    /// <summary>总部在「仓库配货」里生成的配货单。</summary>
    public const int HqAllocation = 1;
}

/// <summary>
/// 一次「生成配货单」：页面每点一次带一个防重复提交号，同一个号只会生成一批订单；
/// 重复点击、网络重试都拿回第一次生成的那一批。
/// </summary>
[SugarTable("StoreAllocationBatch")]
public sealed class StoreAllocationBatch
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string BatchGuid { get; set; } = string.Empty;

    /// <summary>页面生成的防重复提交号，全表唯一。</summary>
    [SugarColumn(IsNullable = false, Length = 64)]
    public string ClientRequestId { get; set; } = string.Empty;

    /// <summary>这次提交内容的指纹：同一个提交号带着不一样的内容再来，要拒绝，不能悄悄当成重复。</summary>
    [SugarColumn(IsNullable = false, Length = 64)]
    public string RequestHash { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public int StoreCount { get; set; }

    [SugarColumn(IsNullable = false)]
    public int LineCount { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal TotalQuantity { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? CreatedByUserGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedByName { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }
}

/// <summary>一次生成里给某家店建的那张仓库订单。</summary>
[SugarTable("StoreAllocationBatchOrder")]
public sealed class StoreAllocationBatchOrder
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string BatchGuid { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 64)]
    public string OrderGUID { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? OrderNo { get; set; }

    [SugarColumn(IsNullable = false)]
    public int LineCount { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }
}
