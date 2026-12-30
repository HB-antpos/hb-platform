namespace BlazorApp.Shared.DTOs
{
    /// <summary>可创建加班的班次查询（考勤审核页「创建加班」选员工 / 选班次用）。</summary>
    public class AttendanceOvertimeShiftQueryDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? UserGuid { get; set; }
        /// <summary>只取一个班次（从通知 / 工时明细直接打开时用）；给了就不看日期区间。</summary>
        public string? ScheduleGuid { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
    }

    /// <summary>班次上的一条加班记录（已生效或待审；已撤销 / 已拒绝的不返回）。</summary>
    public class AttendanceOvertimeRecordDto
    {
        public string ApprovalGuid { get; set; } = string.Empty;
        public int Minutes { get; set; }
        /// <summary>Approved = 已生效；Pending = 店长给自己申请、等别人批。</summary>
        public string Status { get; set; } = string.Empty;
        public string? Reason { get; set; }
        public string? CreatedByName { get; set; }
        public DateTime CreatedAt { get; set; }
        /// <summary>店长创建的才能修改 / 撤销；改版前系统生成的历史加班只读。</summary>
        public bool IsManagerCreated { get; set; }
    }

    public class AttendanceOvertimeShiftDto
    {
        public string ScheduleGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public string? UserName { get; set; }
        public DateTime WorkDate { get; set; }
        /// <summary>排班开始 / 结束 HH:mm（门店本地；跨午夜的班结束为次日时刻）。</summary>
        public string ScheduleStart { get; set; } = string.Empty;
        public string ScheduleEnd { get; set; } = string.Empty;
        public List<AttendancePayrollSegmentDto> Segments { get; set; } = new();
        public int WorkedMinutes { get; set; }
        /// <summary>打卡落在排班时段外的实际分钟（早到 + 晚走），不计薪。</summary>
        public int OutsideScheduleMinutes { get; set; }
        /// <summary>其中早到的分钟；创建加班页分开显示用，计薪不区分。</summary>
        public int EarlyOutsideMinutes { get; set; }
        /// <summary>其中晚走的分钟；与早到相加等于 OutsideScheduleMinutes。</summary>
        public int LateOutsideMinutes { get; set; }
        /// <summary>已计入工时的加班分钟。</summary>
        public int OvertimeMinutes { get; set; }
        public int PaidMinutes { get; set; }
        /// <summary>班次已完成（上下班齐全）且周期未锁定，可以创建 / 修改 / 撤销加班。</summary>
        public bool CanCreateOvertime { get; set; }
        /// <summary>超出排班较多、还没有加班记录：页面灰标「超 N」和默认候选列表用它。</summary>
        public bool SuggestOvertime { get; set; }
        public bool IsPeriodLocked { get; set; }
        public List<AttendanceOvertimeRecordDto> Overtimes { get; set; } = new();
    }

    /// <summary>店长创建 / 修改加班（预览与保存共用）。</summary>
    public class SaveAttendanceManagerOvertimeDto
    {
        public string ScheduleGuid { get; set; } = string.Empty;
        /// <summary>加班分钟，1–240；同一班次合计也不超过 240。可以多于打卡超出排班的时间。</summary>
        public int Minutes { get; set; }
        /// <summary>原因；预览时可空，保存时必填。</summary>
        public string? Reason { get; set; }
        /// <summary>修改时填被替换的加班记录；新建为 null。</summary>
        public string? ReplaceApprovalGuid { get; set; }
        /// <summary>预览返回的版本；保存必须带回。</summary>
        public string? PreviewRevision { get; set; }
    }

    public class AttendanceManagerOvertimePreviewDto
    {
        public string PreviewRevision { get; set; } = string.Empty;
        public string ScheduleGuid { get; set; } = string.Empty;
        public int Minutes { get; set; }
        public int OutsideScheduleMinutes { get; set; }
        /// <summary>同一班次其他加班记录的分钟数（不含正在修改的这条）。</summary>
        public int OtherOvertimeMinutes { get; set; }
        /// <summary>这一条最多还能填多少分钟。</summary>
        public int MaxMinutes { get; set; }
        /// <summary>计薪分钟：创建 / 修改前 → 生效后。</summary>
        public int PaidMinutesBefore { get; set; }
        public int PaidMinutesAfter { get; set; }
        /// <summary>加班合计多于打卡超出排班的时间：只提示，不拦。</summary>
        public bool ExceedsPunch { get; set; }
        /// <summary>保存后会失效、要重新审核的已批准补工时分钟（整周合计）；0 表示不受影响。只提示，不拦。</summary>
        public int MakeupMinutesLost { get; set; }
        /// <summary>店长给自己创建又没有「审核本人申请」权限：保存后是待审，由别人批。</summary>
        public bool RequiresApproval { get; set; }
    }

    public class RevokeAttendanceManagerOvertimeDto
    {
        public string ApprovalGuid { get; set; } = string.Empty;
    }
}
