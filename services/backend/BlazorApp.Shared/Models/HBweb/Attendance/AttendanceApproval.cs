using SqlSugar;

namespace BlazorApp.Shared.Models
{
    [SugarTable("AttendanceApproval")]
    public class AttendanceApproval : BaseEntity
    {
        [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
        public int Id { get; set; }

        [SugarColumn(IsNullable = false, Length = 50)]
        public string ApprovalGuid { get; set; } = Guid.NewGuid().ToString();

        [SugarColumn(IsNullable = false, Length = 30)]
        public string SourceType { get; set; } = "Punch";

        [SugarColumn(IsNullable = false, Length = 50)]
        public string SourceGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false, Length = 50)]
        public string StoreCode { get; set; } = string.Empty;

        [SugarColumn(IsNullable = false, Length = 50)]
        public string ApplicantUserGuid { get; set; } = string.Empty;

        [SugarColumn(IsNullable = true, Length = 50)]
        public string? ReviewerUserGuid { get; set; }

        [SugarColumn(IsNullable = false, Length = 30)]
        public string ReviewStatus { get; set; } = "Pending";

        [SugarColumn(IsNullable = true, Length = 500)]
        public string? ReviewRemark { get; set; }

        [SugarColumn(IsNullable = true)]
        public DateTime? ReviewedAt { get; set; }

        [SugarColumn(IsNullable = true)]
        public int? CandidateOvertimeMinutes { get; set; }

        [SugarColumn(IsNullable = true)]
        public int? ApprovedOvertimeMinutes { get; set; }

        /// <summary>
        /// 本人审批：持 Attendance.Approval.ReviewSelf 的审核人处理了自己的申请。列由迁移 20261026.001 添加。
        /// </summary>
        [SugarColumn(IsNullable = false)]
        public bool IsSelfReview { get; set; }

        /// <summary>
        /// 店长主动创建的加班（SourceType = Overtime）：按所填时长计薪，创建人记在 ReviewerUserGuid，原因记在 ReviewRemark。
        /// false 是改版前由系统按打卡生成的历史加班，计薪时仍封顶到打卡候选分钟。列由迁移 20261222.001 添加。
        /// </summary>
        [SugarColumn(IsNullable = false)]
        public bool IsManagerCreated { get; set; }

        // 以下三列由迁移 20261226.001-attendance-work-time-review 添加。
        /// <summary>缺勤（NoShow）：下班后才第一次扫码的时间。那次扫码不收卡，只记在这里给店长参考。</summary>
        [SugarColumn(IsNullable = true)]
        public DateTime? RejectedScanAtUtc { get; set; }

        /// <summary>补工时（WeeklyMakeup）：补的是哪一周（周一）。同一员工、分店、周只有一张。</summary>
        [SugarColumn(IsNullable = true, ColumnDataType = "date")]
        public DateTime? MakeupWeekStart { get; set; }

        /// <summary>补工时（WeeklyMakeup）：要补的分钟数，等于这一周迟到、早退的合计。</summary>
        [SugarColumn(IsNullable = true)]
        public int? MakeupMinutes { get; set; }
    }
}
