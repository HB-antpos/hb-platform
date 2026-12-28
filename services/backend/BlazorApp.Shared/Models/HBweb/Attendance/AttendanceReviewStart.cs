using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 分店的考勤审核起算日（迁移 20261228.002-attendance-review-start）。
    /// 一家分店最多一行：StartDate 之前的工作日不再生成系统待审核（缺勤、漏下班、打卡异常、补工时）。
    /// 没有行、或行已软删 = 不限制。改日期直接改这一行，谁改的、什么时候改的记在 UpdatedBy / UpdatedAt。
    /// </summary>
    [SugarTable("AttendanceReviewStart")]
    public class AttendanceReviewStart : BaseEntity
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string StoreCode { get; set; } = string.Empty;

        /// <summary>从这一天（排班 / 打卡的工作日期，含当天）起才生成系统待审核。</summary>
        [SugarColumn(IsNullable = false, ColumnDataType = "date")]
        public DateTime StartDate { get; set; }
    }
}
