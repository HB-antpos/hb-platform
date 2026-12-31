using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.Attendance;

/// <summary>某家店某一天实际使用的五项考勤时间规则（分钟）。与加班候选门槛无关，后者仍全公司统一。</summary>
public sealed record AttendanceTimingRules(
    int LateGraceMinutes,
    int EarlyLeaveGraceMinutes,
    int EarlyArrivalTagMinutes,
    int LateLeaveTagMinutes,
    int SevereLateMinutes = AttendanceTimingRules.DefaultSevereLateMinutes)
{
    /// <summary>早到 / 晚走标签在可配置之前写死的分钟数。</summary>
    public const int DefaultTagMinutes = 15;

    /// <summary>没设过「严重迟到」时的分钟数。</summary>
    public const int DefaultSevereLateMinutes = 15;
}

/// <summary>
/// 考勤时间规则的唯一取值入口：按「排班 / 打卡所在分店 + 工作日期」解析，扫码判定与事后重算共用，结果才会一致。
/// 一次读入全部有效版本（每次改规则才多一行，数据量很小），批量计算时在内存里取值，不逐条查库。
/// </summary>
public sealed class AttendanceTimingRuleBook
{
    private readonly AttendanceTimingRules _baseline;
    private readonly Dictionary<string, List<AttendanceTimingRule>> _versionsByScope;

    /// <param name="settings">第一版全公司规则生效之前的基准：沿用设置表原有的迟到 / 早退值，早到 / 晚走 / 严重迟到为 15。</param>
    /// <param name="versions">全部规则版本；已软删的会被忽略。</param>
    public AttendanceTimingRuleBook(AttendanceSettings settings, IEnumerable<AttendanceTimingRule> versions)
    {
        _baseline = new AttendanceTimingRules(
            settings.LateGraceMinutes,
            settings.EarlyLeaveGraceMinutes,
            AttendanceTimingRules.DefaultTagMinutes,
            AttendanceTimingRules.DefaultTagMinutes);
        _versionsByScope = versions
            .Where(item => !item.IsDeleted)
            .GroupBy(item => item.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.OrderByDescending(item => item.EffectiveDate).ToList(),
                StringComparer.OrdinalIgnoreCase);
    }

    public AttendanceTimingRules Resolve(string? storeCode, DateTime workDate)
    {
        var company = ResolveCompany(workDate);
        var store = FindVersion(storeCode, workDate);
        // 分店逐项覆盖：没单独设的那几项继续跟随全公司默认（包括默认以后的变化）。
        return store == null || string.IsNullOrWhiteSpace(storeCode) ? company : Merge(store, company);
    }

    public AttendanceTimingRules ResolveCompany(DateTime workDate)
    {
        var company = FindVersion(AttendanceTimingRule.CompanyScope, workDate);
        return company == null ? _baseline : Merge(company, _baseline);
    }

    /// <summary>某个范围在指定日期起作用的那一版；没有则为 null。</summary>
    public AttendanceTimingRule? FindVersion(string? storeCode, DateTime workDate) =>
        _versionsByScope.GetValueOrDefault(storeCode?.Trim() ?? AttendanceTimingRule.CompanyScope)
            ?.FirstOrDefault(item => item.EffectiveDate.Date <= workDate.Date);

    /// <summary>某个范围的全部有效版本，生效日从新到旧。</summary>
    public IReadOnlyList<AttendanceTimingRule> GetVersions(string storeCode) =>
        _versionsByScope.GetValueOrDefault(storeCode.Trim()) ?? new List<AttendanceTimingRule>();

    public IReadOnlyList<string> StoreCodesWithVersions =>
        _versionsByScope.Keys.Where(item => item.Length > 0).ToList();

    private static AttendanceTimingRules Merge(AttendanceTimingRule version, AttendanceTimingRules fallback) => new(
        version.LateGraceMinutes ?? fallback.LateGraceMinutes,
        version.EarlyLeaveGraceMinutes ?? fallback.EarlyLeaveGraceMinutes,
        version.EarlyArrivalTagMinutes ?? fallback.EarlyArrivalTagMinutes,
        version.LateLeaveTagMinutes ?? fallback.LateLeaveTagMinutes,
        version.SevereLateMinutes ?? fallback.SevereLateMinutes);
}
