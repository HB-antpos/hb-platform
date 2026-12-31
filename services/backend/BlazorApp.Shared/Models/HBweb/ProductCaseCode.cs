using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 外箱箱码（印在外箱 / 中包上的 14 位码）对应一箱几件。箱码本身不带件数，由员工第一次扫到时手工输入并记住，全公司共用。
    /// 表由迁移 20261223.001 创建，实体不进 SqlSugarContext 的 tableTypes。没有行＝还没人记过，界面要让人输件数。
    /// </summary>
    [SugarTable("ProductCaseCode")]
    public class ProductCaseCode
    {
        [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 14)]
        public string CaseCode { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false)]
        public int PiecesPerCase { get; set; }

        [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
        public DateTime UpdatedAtUtc { get; set; }

        [SugarColumn(IsNullable = true, Length = 100)]
        public string? UpdatedBy { get; set; }
    }
}
