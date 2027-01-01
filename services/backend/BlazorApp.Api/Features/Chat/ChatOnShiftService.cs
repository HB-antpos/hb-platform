using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Features.Chat;

public interface IChatOnShiftService
{
    /// <summary>每个传入的账号都返回一条，顺序与传入一致（去重后）。</summary>
    Task<IReadOnlyList<ChatOnShiftDto>> QueryAsync(IReadOnlyCollection<string> userGuids, CancellationToken cancellationToken);
}

/// <summary>
/// 查一批人此刻是否在班、在哪家店，供对讲判断能不能开、要不要自动关。
/// 「在不在班」与上班期间临时权限同一条规则（<see cref="OnShiftRule"/>）；不同的是那边先知道分店，
/// 这里由打卡记录反推（<see cref="OnShiftRule.LocateAsync"/>）。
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

        var locations = await OnShiftRule.LocateAsync(
            context.Db, enabled.ToArray(), timeProvider.GetUtcNow(), cancellationToken);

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
            if (!locations.TryGetValue(id, out var location))
            {
                results.Add(Off(id, accountEnabled: true, hasIntercom, ChatOffShiftReasons.WaitingClockIn));
                continue;
            }

            var store = location.Store;
            var state = await OnShiftRule.EvaluateAsync(location.TodayPunches, store, location.Today, closingStatusReader);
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
