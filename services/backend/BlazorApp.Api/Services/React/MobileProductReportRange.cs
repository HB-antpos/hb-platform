using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Services.React;

/// <summary>
/// 复刻移动端商品报告的日期范围规则（apps/mobile/src/modules/reports/periods.ts），
/// 让服务端预热生成的缓存键与 App 真实请求完全一致。
/// 日范围的同期 = 固定往前推 364 天（52 周整，星期几不变）；CompareMode 固定 ByWeek。
/// 不按 ISO 周号找去年：有第 53 周的年份（如 2026 年）之后一整年都会多退一周。
/// </summary>
internal static class MobileProductReportRange
{
    internal static DateRangeDto Day(DateTime date)
    {
        var day = date.Date;
        var compare = LastYearSameWeekday(day);
        return new DateRangeDto
        {
            StartDate = day,
            EndDate = day,
            CompareStartDate = compare,
            CompareEndDate = compare,
            CompareMode = CompareMode.ByWeek,
        };
    }

    internal static DateTime LastYearSameWeekday(DateTime date) => date.Date.AddDays(-364);
}
