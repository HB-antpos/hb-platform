namespace BlazorApp.Api.Features.Chat;

/// <summary>
/// 一个人在一家店一天的全部打卡，跟着每张卡片一起发。App 按 <see cref="Key"/> 认卡，同一天只显示最新的一张，
/// 所以每一张都要带全：前面的没发到，后面的也能补上。只有员工自己扫码的原始时间和自己点的用餐。
/// </summary>
/// <param name="Key">分店 | 员工 | 日期。同一个人同一天在两家店打卡是两张卡。</param>
/// <param name="WorkDate">门店当地日期「yyyy-MM-dd」。</param>
/// <param name="UtcOffsetMinutes">门店当地比 UTC 快多少分钟。App 靠它判断排班结束没有、过没过当天 24:00。</param>
/// <param name="Shifts">按时间先后；至少一段。</param>
public sealed record ChatPunchDay(
    string Key,
    string WorkDate,
    int UtcOffsetMinutes,
    IReadOnlyList<ChatPunchShift> Shifts,
    IReadOnlyList<ChatPunchMeal> Meals
);

/// <summary>一个班。没有排班的打卡单独算一段，排班时间为空；到点没来的班没有 <see cref="Segments"/>。</summary>
public sealed record ChatPunchShift(string? RosterStart, string? RosterEnd, IReadOnlyList<ChatPunchSegment> Segments);

/// <summary>一次上班到下班。没扫的那一头为空：还没下班、漏打了，或者是店长补的（补的不显示）。</summary>
public sealed record ChatPunchSegment(string? In, string? InTone, string? Out, string? OutTone);

/// <summary>一次用餐。还没结束时 <see cref="End"/> 为空。</summary>
public sealed record ChatPunchMeal(string Start, string? End);
