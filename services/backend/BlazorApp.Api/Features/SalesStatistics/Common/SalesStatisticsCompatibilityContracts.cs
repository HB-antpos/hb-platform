using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services;

/// <summary>
/// 批量统计更新结果。保留历史命名空间，物理归属销售统计模块。
/// </summary>
public class BatchStatisticsUpdateResult
{
    /// <summary>是否成功。</summary>
    public bool Success { get; set; }

    /// <summary>总天数。</summary>
    public int TotalDays { get; set; }

    /// <summary>已处理天数。</summary>
    public int ProcessedDays { get; set; }

    /// <summary>失败日期列表。</summary>
    public List<string> FailedDates { get; set; } = new();

    /// <summary>失败日期中因套装成本锁竞争而失败的部分，仅供月度刷新收尾补算，不对外返回。</summary>
    internal List<string> LockContentionDates { get; set; } = new();

    /// <summary>因已有运行租约而跳过的日期列表。</summary>
    public List<string> SkippedDates { get; set; } = new();

    /// <summary>结果消息。</summary>
    public string Message { get; set; } = string.Empty;

    /// <summary>总月数。</summary>
    public int TotalMonths { get; set; }

    /// <summary>已处理月数。</summary>
    public int ProcessedMonths { get; set; }

    /// <summary>失败月份列表。</summary>
    public List<string> FailedMonths { get; set; } = new();

    /// <summary>任务 ID。</summary>
    public Guid TaskId { get; set; }

    /// <summary>范围内至少一天因已有执行权而未完成。</summary>
    public bool HasSkippedDates => SkippedDates.Count > 0;

    /// <summary>范围内至少一天实际执行失败。</summary>
    public bool HasFailedDates => FailedDates.Count > 0;

    /// <summary>仅所有请求日期均实际处理、且没有失败或跳过时才是完整成功。</summary>
    public bool IsComplete => TotalDays > 0
        && ProcessedDays == TotalDays
        && !HasFailedDates
        && !HasSkippedDates;
}

internal sealed class FullRefreshRangeExecutionResult
{
    public int ProcessedDays { get; set; }
    public List<string> SkippedDates { get; set; } = new();
    public List<string> FailedDates { get; set; } = new();
    public List<string> LockContentionDates { get; set; } = new();
}

public class ProductStoreDailyRecalculationSubmitResult
{
    public Guid JobId { get; set; }
    /// <summary>
    /// 本次请求仍占有排队或执行状态的任务；持久队列以此向调用方暴露实际执行归属。
    /// </summary>
    public IReadOnlyCollection<Guid> ActiveJobIds { get; set; } = Array.Empty<Guid>();
    public List<DateTime> SubmittedDates { get; set; } = new();
    public List<DateTime> SkippedDates { get; set; } = new();
    public string Status { get; set; } = SalesStatisticRefreshStatus.Queued;
    public string Message { get; set; } = string.Empty;
}

/// <summary>日期范围。</summary>
public class DateRange
{
    /// <summary>开始日期。</summary>
    public DateTime StartDate { get; set; }

    /// <summary>结束日期。</summary>
    public DateTime EndDate { get; set; }

    /// <summary>天数。</summary>
    public int DayCount => (int)(EndDate - StartDate).TotalDays + 1;
}
