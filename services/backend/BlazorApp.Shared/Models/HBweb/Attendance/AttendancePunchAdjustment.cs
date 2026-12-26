using SqlSugar;

namespace BlazorApp.Shared.Models;

[SugarTable("AttendancePunchAdjustment")]
public class AttendancePunchAdjustment : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public int Id { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string AdjustmentGuid { get; set; } = Guid.NewGuid().ToString();

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string UserGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ScheduleGuid { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? OriginalPunchGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 30)]
    public string PunchType { get; set; } = "ClockIn";

    [SugarColumn(IsNullable = false)]
    public DateTime RequestedPunchTimeLocal { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime RequestedPunchTimeUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 500)]
    public string Reason { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 30)]
    public string Status { get; set; } = "Pending";

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? AppliedPunchGuid { get; set; }

    [SugarColumn(IsNullable = false)]
    public bool IsManagerSelfDirect { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string RequestedByUserGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ReviewedByUserGuid { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? ReviewedAt { get; set; }

    // 以下五列由迁移 20261226.001-attendance-work-time-review 添加。
    /// <summary>
    /// true：只影响计入工时，打卡表里没有对应的修正卡，算工时时由 LoadWorkTimePunchesAsync 合并进来。
    /// false：改版前的记录，已经往打卡表插过修正卡，绝不能再合并一次。
    /// </summary>
    [SugarColumn(IsNullable = false)]
    public bool IsWorkTimeOnly { get; set; }

    /// <summary>计入哪个考勤日；IsWorkTimeOnly 的记录一定有值。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "date")]
    public DateTime? WorkDate { get; set; }

    /// <summary>从哪里来：ManualEntry（补录整天）/ ManualAdjustment（修改单个时间点）。</summary>
    [SugarColumn(IsNullable = true, Length = 30)]
    public string? EntrySource { get; set; }

    /// <summary>来自哪张审核卡；不是在审核时改的为空。</summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ApprovalGuid { get; set; }

    /// <summary>同一个时间点后来又改过：指向顶替它的那条（本条状态为 Superseded）。</summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ReplacedByAdjustmentGuid { get; set; }
}
