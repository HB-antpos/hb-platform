using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Chat;

public interface IChatOnShiftService
{
    /// <summary>每个传入的账号都返回一条，顺序与传入一致（去重后）。</summary>
    Task<IReadOnlyList<ChatOnShiftDto>> QueryAsync(IReadOnlyCollection<string> userGuids, CancellationToken cancellationToken);
}

/// <summary>
/// 查一批人此刻是否在班、在哪家店，供对讲判断能不能开、要不要自动关。
/// 「在不在班」与上班期间临时权限同一条规则（<see cref="OnShiftRule"/>）；不同的是那边先知道分店，这里由打卡记录反推：
/// 合并这个人今天在所有分店的卡，最后一张有效卡打在哪家店，就算在哪家店。借调到别店上班也因此算得对。
/// </summary>
internal sealed class ChatOnShiftService(
    SqlSugarContext context,
    ChatAccountReader accounts,
    IStoreClosingStatusReader closingStatusReader,
    TimeProvider timeProvider
) : IChatOnShiftService
{
    internal const int MaxUsers = 200;

    private static readonly string[] IntercomPermissions = [Permissions.Chat.Use, Permissions.Chat.Intercom];

    public async Task<IReadOnlyList<ChatOnShiftDto>> QueryAsync(
        IReadOnlyCollection<string> userGuids,
        CancellationToken cancellationToken
    )
    {
        var ids = userGuids
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var enabled = (await accounts.GetEnabledUsersAsync(ids, cancellationToken))
            .Select(user => user.UserGUID)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var permissions = await accounts.GetPermissionsAsync(enabled, IntercomPermissions, cancellationToken);

        var enabledIds = enabled.ToArray();

        // 各店的「今天」可能差一天，先放宽一天取出来，再逐张卡按它所在门店的日期精确判断。
        var utcNow = timeProvider.GetUtcNow();
        var from = utcNow.UtcDateTime.Date.AddDays(-1);
        var until = utcNow.UtcDateTime.Date.AddDays(2);
        // 打卡不缓存：打完下班卡，群聊服务马上来查就必须看到结果。
        var punches = enabled.Count == 0
            ? []
            : await context.Db.Queryable<AttendancePunch>()
                .Where(punch =>
                    !punch.IsDeleted
                    && enabledIds.Contains(punch.UserGuid)
                    && punch.WorkDate >= from
                    && punch.WorkDate < until)
                .ToListAsync(cancellationToken);
        var storeCodes = punches.Select(punch => punch.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var stores = storeCodes.Count == 0
            ? []
            : (await context.Db.Queryable<Store>()
                .Where(store => store.IsActive && !store.IsDeleted && storeCodes.Contains(store.StoreCode))
                .ToListAsync(cancellationToken))
                .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    store => store.StoreCode,
                    store => (Store: store, Today: StoreCashClock.GetStoreToday(store, utcNow)),
                    StringComparer.OrdinalIgnoreCase);
        // 已停用的分店不算在班。
        var todayPunches = punches
            .Where(punch =>
                stores.TryGetValue(punch.StoreCode, out var entry)
                && StoreCashClock.FromColumn(punch.WorkDate) == entry.Today)
            .ToLookup(punch => punch.UserGuid, StringComparer.OrdinalIgnoreCase);

        var results = new List<ChatOnShiftDto>(ids.Count);
        foreach (var id in ids)
        {
            if (!enabled.Contains(id))
            {
                results.Add(Off(id, accountEnabled: false, hasIntercom: false, ChatOffShiftReasons.AccountDisabled));
                continue;
            }

            // 对讲放在门店群里，没有「使用群聊」就进不来，所以两个码缺一不可。
            var hasIntercom = permissions.GetValueOrDefault(id)?.Count == IntercomPermissions.Length;
            var mine = todayPunches[id].ToList();
            var last = AttendanceReactService.ResolveLastEffectivePunch(mine);
            if (last == null)
            {
                results.Add(Off(id, accountEnabled: true, hasIntercom, ChatOffShiftReasons.WaitingClockIn));
                continue;
            }

            var (store, today) = stores[last.StoreCode];
            var state = await OnShiftRule.EvaluateAsync(mine, store, today, closingStatusReader);
            results.Add(state.Status == TemporaryAccessStatuses.Active
                ? new ChatOnShiftDto(
                    id,
                    AccountEnabled: true,
                    hasIntercom,
                    OnShift: true,
                    store.StoreCode,
                    state.ClockIn!.PunchGuid,
                    StoreCashClock.AsUtc(state.ClockIn.PunchTimeUtc),
                    Reason: null)
                : Off(id, accountEnabled: true, hasIntercom, state.Status));
        }

        return results;
    }

    private static ChatOnShiftDto Off(string userGuid, bool accountEnabled, bool hasIntercom, string reason) =>
        new(userGuid, accountEnabled, hasIntercom, OnShift: false, null, null, null, reason);
}
