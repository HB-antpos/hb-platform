using SqlSugar;

namespace BlazorApp.Shared.Models
{
    /// <summary>
    /// 迟到 / 早退 / 早到 / 晚走 / 严重迟到五项规则的生效版本（迁移 20261215.002、20261215.003）。
    /// 一行 = 某个范围（全公司或某家分店）从 EffectiveDate 起的完整一版；同一范围取「不晚于工作日期」的最新一版。
    /// 行只新增或软删，不改数值：被替换、撤销的待生效版本留作修改记录。
    /// </summary>
    [SugarTable("AttendanceTimingRule")]
    public class AttendanceTimingRule : BaseEntity
    {
        /// <summary>全公司默认用空串而不是 NULL，唯一索引才能拦住同一天两版。</summary>
        public const string CompanyScope = "";

        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string RuleGuid { get; set; } = Guid.NewGuid().ToString();

        [SugarColumn(IsNullable = false, Length = 50)]
        public string StoreCode { get; set; } = CompanyScope;

        /// <summary>从这一天（排班 / 打卡的工作日期）起生效，含当天。</summary>
        [SugarColumn(IsNullable = false, ColumnDataType = "date")]
        public DateTime EffectiveDate { get; set; }

        /// <summary>迟到宽限；分店行为 null 表示这一项跟随全公司默认，全公司行必须有值（下同）。</summary>
        [SugarColumn(IsNullable = true)]
        public int? LateGraceMinutes { get; set; }

        [SugarColumn(IsNullable = true)]
        public int? EarlyLeaveGraceMinutes { get; set; }

        /// <summary>提前满多少分钟显示「早到」标签；只影响标签，不影响加班和工资。</summary>
        [SugarColumn(IsNullable = true)]
        public int? EarlyArrivalTagMinutes { get; set; }

        /// <summary>晚于下班时间满多少分钟显示「晚走」标签；只影响标签，不影响加班和工资。</summary>
        [SugarColumn(IsNullable = true)]
        public int? LateLeaveTagMinutes { get; set; }

        /// <summary>
        /// 晚到满多少分钟算严重迟到；只决定群聊打卡卡片的颜色和「未打卡」什么时候发，不影响迟到判定和工资。
        /// 加这一列之前存的行（包括全公司行）为 null，按 15 分钟算。
        /// </summary>
        [SugarColumn(IsNullable = true)]
        public int? SevereLateMinutes { get; set; }
    }
}
