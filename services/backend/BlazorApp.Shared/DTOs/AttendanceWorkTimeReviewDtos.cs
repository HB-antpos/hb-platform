namespace BlazorApp.Shared.DTOs
{
    // ---------------- 原始打卡与计入工时对照 ----------------

    /// <summary>员工真正扫过的一次卡；任何人都不能改。</summary>
    public class AttendanceRawPunchDto
    {
        public string PunchGuid { get; set; } = string.Empty;
        /// <summary>ClockIn / ClockOut。</summary>
        public string PunchType { get; set; } = string.Empty;
        /// <summary>门店本地 HH:mm。</summary>
        public string Time { get; set; } = string.Empty;
    }

    /// <summary>现在生效的一处「计入工时」修改（补录、修改、审核时录入都算）。</summary>
    public class AttendanceWorkTimeEditDto
    {
        public string PunchType { get; set; } = string.Empty;
        /// <summary>计入工时按这个时间算，HH:mm。</summary>
        public string Time { get; set; } = string.Empty;
        /// <summary>对应的原始打卡时间；没打过这张卡为 null。</summary>
        public string? OriginalTime { get; set; }
        public string? Reason { get; set; }
        public string? ByName { get; set; }
        public DateTime At { get; set; }
    }

    /// <summary>一个班的原始打卡、店长改过的时间和处理结果。</summary>
    public class AttendanceWorkTimeTraceDto
    {
        public List<AttendanceRawPunchDto> RawPunches { get; set; } = new();
        public List<AttendanceWorkTimeEditDto> Edits { get; set; } = new();
        /// <summary>漏打下班卡、店长选了「这段不计工时」。</summary>
        public bool IsSegmentExcluded { get; set; }
        public string? ExcludedReason { get; set; }
        /// <summary>有改过的时间或已处理的审核，可以「恢复按打卡计算」。</summary>
        public bool CanRestore { get; set; }
    }

    // ---------------- 审核时录入计入工时 / 转病假 ----------------

    public class ResolveAttendanceApprovalDto
    {
        /// <summary>SetWorkTime 修改计入工时 / ExcludeSegment 这段不计工时 / ConvertSickLeave 转病假。</summary>
        public string Action { get; set; } = string.Empty;
        /// <summary>计入工时的上班时间 HH:mm；不改传 null。</summary>
        public string? ClockInTime { get; set; }
        /// <summary>计入工时的下班时间 HH:mm；不改传 null。</summary>
        public string? ClockOutTime { get; set; }
        /// <summary>原因；预览可空，保存必填。</summary>
        public string? Reason { get; set; }
        /// <summary>预览返回的版本；SetWorkTime、ConvertSickLeave 保存时必须带回。</summary>
        public string? PreviewRevision { get; set; }
    }

    public class AttendanceApprovalResolvePreviewDto
    {
        public string PreviewRevision { get; set; } = string.Empty;
        public string ScheduleGuid { get; set; } = string.Empty;
        /// <summary>当天这个班的计薪分钟：现在 → 保存后。转病假时保存后是病假带薪分钟。</summary>
        public int PaidMinutesBefore { get; set; }
        public int PaidMinutesAfter { get; set; }
        /// <summary>保存后会失效的已批准补工时分钟；0 表示不受影响。</summary>
        public int MakeupMinutesLost { get; set; }
    }

    /// <summary>恢复按打卡计算，或把已处理的补工时重新打开；两个编号填一个。</summary>
    public class RestoreAttendanceWorkTimeDto
    {
        public string? ScheduleGuid { get; set; }
        /// <summary>补工时审核卡的编号。</summary>
        public string? ApprovalGuid { get; set; }
    }

    // ---------------- 迟到早退记录 ----------------

    public class AttendanceLatenessQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
    }

    public class AttendanceLatenessReportDto
    {
        public DateTime FromDate { get; set; }
        public DateTime ToDate { get; set; }
        /// <summary>一周小迟到或小早退满几次标「经常」。</summary>
        public int FrequentMinorCount { get; set; }
        public List<AttendanceLatenessRecordDto> Records { get; set; } = new();
        /// <summary>每人每店每周的次数，按整周算，不受所选日期切断。</summary>
        public List<AttendanceLatenessWeekDto> Weeks { get; set; } = new();
    }

    public class AttendanceLatenessRecordDto
    {
        public string RecordGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string UserGuid { get; set; } = string.Empty;
        public string? UserName { get; set; }
        public DateTime WorkDate { get; set; }
        public string ScheduleStart { get; set; } = string.Empty;
        public string ScheduleEnd { get; set; } = string.Empty;
        public string PunchTime { get; set; } = string.Empty;
        public int Minutes { get; set; }
        public bool IsEarlyLeave { get; set; }
        public bool IsMinor { get; set; }
        /// <summary>上线前的班补算的，排班后来改过的话可能和当时不同。</summary>
        public bool IsBackfilled { get; set; }
        /// <summary>后来怎么处理：MadeUp 已补工时 / Corrected 店长已更正 / Pending 待审核 / ByPunch 按打卡计算。</summary>
        public string Outcome { get; set; } = string.Empty;
        public string? CorrectionReason { get; set; }
        public string? CorrectedByName { get; set; }
    }

    public class AttendanceLatenessWeekDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string UserGuid { get; set; } = string.Empty;
        public string? UserName { get; set; }
        public DateTime WeekStart { get; set; }
        public int LateCount { get; set; }
        public int LateMinutes { get; set; }
        public int EarlyLeaveCount { get; set; }
        public int EarlyLeaveMinutes { get; set; }
        public int MinorLateCount { get; set; }
        public int MinorLateMinutes { get; set; }
        public int MinorEarlyLeaveCount { get; set; }
        public int MinorEarlyLeaveMinutes { get; set; }
        public bool IsFrequentMinorLate { get; set; }
        public bool IsFrequentMinorEarlyLeave { get; set; }
    }

    // ---------------- 整周补工时 ----------------

    public class AttendanceWeeklyMakeupQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        /// <summary>这一周的任意一天；不传按本周。</summary>
        public DateTime? WeekStart { get; set; }
        /// <summary>从 WeekStart 起连看几周，1–2。</summary>
        public int? Weeks { get; set; }
    }

    public class AttendanceWeeklyMakeupDto
    {
        /// <summary>审核卡编号；没有生成过为 null。</summary>
        public string? ApprovalGuid { get; set; }
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string UserGuid { get; set; } = string.Empty;
        public string? UserName { get; set; }
        public DateTime WeekStart { get; set; }
        /// <summary>
        /// InProgress 这周没过完 / Pending 待审核 / Approved 已批准 / Declined 店长选择不补 /
        /// NotEnough 可用时间不够 / Equal 正好相等（也不能补）/ NotStarted 规则生效前的周，不补 /
        /// Locked 工时已提交。
        /// </summary>
        public string Status { get; set; } = string.Empty;
        /// <summary>缺的分钟：超过宽限的迟到 + 早退。</summary>
        public int ShortMinutes { get; set; }
        /// <summary>可以用来补的分钟：早到 + 晚走，扣掉已经算加班的。</summary>
        public int AvailableMinutes { get; set; }
        /// <summary>批准的（或待批准的）补工时分钟；不能补为 0。</summary>
        public int MakeupMinutes { get; set; }
        /// <summary>全周计薪分钟（不含请假）：不补 → 补。</summary>
        public int PaidMinutesBefore { get; set; }
        public int PaidMinutesAfter { get; set; }
        /// <summary>这一周还没处理完的其他审核；清零前不能批准补工时。</summary>
        public List<AttendanceMakeupBlockerDto> Blockers { get; set; } = new();
        public List<AttendanceMakeupDayDto> Days { get; set; } = new();
        public string? ReviewRemark { get; set; }
        public string? ReviewedByName { get; set; }
        public DateTime? ReviewedAt { get; set; }
    }

    public class AttendanceMakeupBlockerDto
    {
        public string ApprovalGuid { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public DateTime WorkDate { get; set; }
    }

    public class AttendanceMakeupDayDto
    {
        public string ScheduleGuid { get; set; } = string.Empty;
        public DateTime WorkDate { get; set; }
        public string ScheduleStart { get; set; } = string.Empty;
        public string ScheduleEnd { get; set; } = string.Empty;
        public List<AttendanceRawPunchDto> RawPunches { get; set; } = new();
        /// <summary>计入工时的首次上班、最后下班 HH:mm。</summary>
        public string? WorkStart { get; set; }
        public string? WorkEnd { get; set; }
        /// <summary>上下班齐全才参与合计。</summary>
        public bool IsCompleted { get; set; }
        public int LateMinutes { get; set; }
        public int EarlyLeaveMinutes { get; set; }
        /// <summary>早到、晚走分钟；不满标记标准（默认 15 分钟）的不算，为 0。</summary>
        public int EarlyArrivalMinutes { get; set; }
        public int LateDepartureMinutes { get; set; }
        /// <summary>早到、晚走里已经算成加班、不能再用的分钟。</summary>
        public int UsedByOvertimeMinutes { get; set; }
        public int ShortMinutes { get; set; }
        public int AvailableMinutes { get; set; }
        /// <summary>批准后补在这一天的分钟。</summary>
        public int MakeupMinutes { get; set; }
    }
}
