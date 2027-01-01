using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.TemporaryAccess;

/// <param name="Status">取值见 <see cref="TemporaryAccessStatuses"/>，Active 就是在班。</param>
/// <param name="ClockIn">在班时是当前这段的上班卡，否则为空。</param>
internal readonly record struct OnShiftState(string Status, AttendancePunch? ClockIn);

/// <param name="Store">今天最后一张有效卡打在哪家店。</param>
/// <param name="Today">那家店当地的今天。</param>
/// <param name="TodayPunches">这个人今天在所有分店的卡。</param>
internal sealed record OnShiftLocation(Store Store, DateOnly Today, IReadOnlyCollection<AttendancePunch> TodayPunches);

/// <summary>
/// 「此刻是否在班」的唯一规则，上班期间临时权限、门店对讲、店员在班看库存共用：
/// 今天最后一张有效卡是上班卡，并且打卡的那家店还没闭店。
/// </summary>
internal static class OnShiftRule
{
    /// <summary>
    /// 事先不知道在哪家店时，由打卡记录反推：合并一个人今天在所有分店的卡，最后一张有效卡打在哪家店，就算在哪家店。
    /// 借调到别店上班也因此算得对。今天没打过卡的人不在结果里；已停用的分店不算。
    /// </summary>
    public static async Task<Dictionary<string, OnShiftLocation>> LocateAsync(
        ISqlSugarClient db,
        IReadOnlyCollection<string> userGuids,
        DateTimeOffset utcNow,
        CancellationToken cancellationToken = default
    )
    {
        var result = new Dictionary<string, OnShiftLocation>(StringComparer.OrdinalIgnoreCase);
        // 各店的「今天」可能差一天，先放宽一天取出来，再逐张卡按它所在门店的日期精确判断。
        // 打卡不缓存：打完下班卡，马上来查就必须看到结果。
        var punches = await AttendanceReactService.LoadWorkTimePunchesAsync(
            db, userGuids, null, utcNow.UtcDateTime.Date.AddDays(-1), utcNow.UtcDateTime.Date.AddDays(2), cancellationToken);
        if (punches.Count == 0)
        {
            return result;
        }

        var storeCodes = punches.Select(punch => punch.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var stores = (await db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted && storeCodes.Contains(store.StoreCode))
            .ToListAsync(cancellationToken))
            .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                store => store.StoreCode,
                store => (Store: store, Today: StoreCashClock.GetStoreToday(store, utcNow)),
                StringComparer.OrdinalIgnoreCase);
        var todayPunches = punches
            .Where(punch =>
                stores.TryGetValue(punch.StoreCode, out var entry)
                && StoreCashClock.FromColumn(punch.WorkDate) == entry.Today)
            .GroupBy(punch => punch.UserGuid, StringComparer.OrdinalIgnoreCase);
        foreach (var group in todayPunches)
        {
            var mine = group.ToList();
            if (AttendanceReactService.ResolveLastEffectivePunch(mine) is { } last)
            {
                var (store, today) = stores[last.StoreCode];
                result[group.Key] = new OnShiftLocation(store, today, mine);
            }
        }
        return result;
    }

    /// <param name="todayPunches">这个人今天的有效卡；只看一家店就传这家店的，要跨店判断就传全部。</param>
    /// <param name="store">最后一张卡所在的分店。</param>
    public static async Task<OnShiftState> EvaluateAsync(
        IReadOnlyCollection<AttendancePunch> todayPunches,
        Store store,
        DateOnly today,
        IStoreClosingStatusReader closingStatusReader
    )
    {
        if (todayPunches.Count == 0)
        {
            return new OnShiftState(TemporaryAccessStatuses.WaitingClockIn, null);
        }

        // 「下一张该打下班卡」= 现在在班。直接复用考勤的算法，补卡、改卡、没排班的情况口径一致。
        if (AttendanceReactService.ResolveUnscheduledNextPunchType(todayPunches) != "ClockOut")
        {
            return new OnShiftState(TemporaryAccessStatuses.ClockedOut, null);
        }

        return await closingStatusReader.IsClosedAsync(
            store.StoreCode,
            today,
            StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(store))
        )
            ? new OnShiftState(TemporaryAccessStatuses.StoreClosed, null)
            : new OnShiftState(
                TemporaryAccessStatuses.Active,
                AttendanceReactService.ResolveLastEffectivePunch(todayPunches));
    }
}
