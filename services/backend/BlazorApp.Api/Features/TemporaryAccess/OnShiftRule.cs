using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.TemporaryAccess;

/// <param name="Status">取值见 <see cref="TemporaryAccessStatuses"/>，Active 就是在班。</param>
/// <param name="ClockIn">在班时是当前这段的上班卡，否则为空。</param>
internal readonly record struct OnShiftState(string Status, AttendancePunch? ClockIn);

/// <summary>
/// 「此刻是否在班」的唯一规则，上班期间临时权限和门店对讲共用：
/// 今天最后一张有效卡是上班卡，并且打卡的那家店还没闭店。
/// </summary>
internal static class OnShiftRule
{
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
