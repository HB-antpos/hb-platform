using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 充气商品清单（全部门店共用一份）：订单里有这些商品时，收银端付款完成页才出现「充气预定」。
/// 主键是商品编码，不是货号：同一个货号可能属于好几家供应商（例如「2」），只按货号认会误中别家的商品。
/// 移除 = IsActive 置 0（保留行，记录谁改的）；重新加入 = 置回 1 并刷新快照。不物理删除。
/// 表由版本号迁移 20261231.004-pos-balloon-inflation-item 创建，实体不进 SqlSugarContext 的自动建表清单。
/// POS 接口按列名直接读这张表，列名和类型不能改。
/// </summary>
[SugarTable("PosBalloonInflationItem")]
public sealed class PosBalloonInflationItem
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>加入时的货号快照。</summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ItemNumber { get; set; }

    /// <summary>加入时的名称快照。</summary>
    [SugarColumn(IsNullable = true, Length = 200)]
    public string? ProductName { get; set; }

    [SugarColumn(IsNullable = false)]
    public bool IsActive { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedBy { get; set; } = string.Empty;

    /// <summary>最近一次加入或移除的时间；在清单里的行就是「最近一次加入」的时间。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string UpdatedBy { get; set; } = string.Empty;
}
