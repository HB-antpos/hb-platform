using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 节日贺卡的估算成本价（迁移 20261231.001-seasonal-card-cost-price）：一个供应商的一个价格档最多一行，各节日、各年份通用。
    /// 店长填报时只选供应商和价格档，不知道具体是哪款卡，所以成本只能按这张表估算；只给后台统计用，不返回给移动端。
    /// 没有行、或行已软删 = 未设置（统计里显示「未设置」，不按 0 算）。
    /// </summary>
    [SugarTable("SeasonalCardCostPrice")]
    public class SeasonalCardCostPrice : BaseEntity
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 64)]
        public string LocalSupplierCode { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false)]
        public SeasonalCardPriceOptionType PriceOption { get; set; }

        /// <summary>每张卡的进价，最多 4 位小数（有 0.465 这样的单价）。</summary>
        [SugarColumn(IsNullable = false, Length = 18, DecimalDigits = 4)]
        public decimal UnitCost { get; set; }
    }
}
