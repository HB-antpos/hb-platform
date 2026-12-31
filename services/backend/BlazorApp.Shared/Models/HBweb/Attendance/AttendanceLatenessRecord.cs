using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 迟到早退记录：一个班过完后按原始打卡和当时的排班生成，只新增，不修改、不删除。
/// 审核、补工时、修改计入工时、之后改排班都不影响它，供以后评判员工。
/// 表由迁移 20261226.001 创建；不进 SqlSugarContext 的 tableTypes（启动不得代建表），也不继承 BaseEntity（没有软删除和更新时间）。
/// </summary>
[SugarTable("AttendanceLatenessRecord")]
public class AttendanceLatenessRecord
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public int Id { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string RecordGuid { get; set; } = Guid.NewGuid().ToString();

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string UserGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ScheduleGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime WorkDate { get; set; }

    /// <summary>生成时的排班时间；以后改排班不影响。</summary>
    [SugarColumn(IsNullable = false)]
    public DateTime ScheduleStartLocal { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime ScheduleEndLocal { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string PunchGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public DateTime PunchTimeLocal { get; set; }

    [SugarColumn(IsNullable = false)]
    public int Minutes { get; set; }

    /// <summary>false 是迟到，true 是早退。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsEarlyLeave { get; set; }

    /// <summary>在宽限分钟以内的小迟到、小早退：只记录，不审核。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsMinor { get; set; }

    /// <summary>上线前的班事后补算的：排班后来改过的话，结果可能和当时不同。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsBackfilled { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime CreatedAtUtc { get; set; }
}
