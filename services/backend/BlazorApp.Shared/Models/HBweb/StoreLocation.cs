using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 分店位置（经纬度），用来判断员工打卡时离分店有多远。表由迁移 20261222.002 创建，实体不进 SqlSugarContext 的 tableTypes。
    /// 单独建表、不给 Store 加列：读 Store 整行的地方很多，且「编辑分店」是整行覆盖写，加列会牵连它们。
    /// 没有行＝还没设置位置，这家店的打卡不做判断。
    /// </summary>
    [SugarTable("StoreLocation")]
    public class StoreLocation
    {
        [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
        public string StoreGUID { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false)]
        public double Latitude { get; set; }

        [SugarColumn(IsNullable = false)]
        public double Longitude { get; set; }

        [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
        public DateTime UpdatedAtUtc { get; set; }

        [SugarColumn(IsNullable = true, Length = 100)]
        public string? UpdatedBy { get; set; }
    }
}
