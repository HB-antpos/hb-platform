using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;

namespace BlazorApp.Api.Features.TemporaryAccess;

public interface ITemporaryAccessService
{
    /// <summary>服务端总开关；关掉后所有临时权限立即失效（授权记录保留，重新打开后照旧）。</summary>
    bool IsEnabled { get; }

    /// <summary>某人今天没到期的临时权限及其此刻状态；没有授权、总开关关着或账号停用时为空。</summary>
    Task<IReadOnlyList<TemporaryAccessItemDto>> GetItemsAsync(string userGuid);

    /// <summary>
    /// 正式权限没通过时，看本次请求能不能靠临时权限放行：请求路径属于这个功能，且此刻在某家授权分店生效。
    /// 放行时把分店范围记进请求，见 <see cref="TemporaryAccessRequest"/>。
    /// </summary>
    Task<bool> TryAuthorizeRequestAsync(string userGuid, string permission);
}

/// <summary>
/// 「上班期间临时权限」是否生效，每次都实时判断，四个条件同时成立才算：
/// 没收回、今天没到期、今天在授权的那家店最后一张有效卡是上班卡、那家店还没闭店。
/// 只有鉴权处理器、App 菜单和当前用户接口会用到它。不要接进 RoleService.UserHasPermissionAsync：
/// 通知收件人、考勤审批人和工资单都用那个方法，接进去店员会收到不该收的通知。
/// </summary>
internal sealed class TemporaryAccessService(
    SqlSugarContext context,
    IStoreClosingStatusReader closingStatusReader,
    IHttpContextAccessor httpContextAccessor,
    IConfiguration configuration,
    TimeProvider timeProvider
) : ITemporaryAccessService
{
    internal const string EnabledConfigurationKey = "TemporaryAccess:Enabled";

    public bool IsEnabled => configuration.GetValue(EnabledConfigurationKey, true);

    public async Task<bool> TryAuthorizeRequestAsync(string userGuid, string permission)
    {
        var httpContext = httpContextAccessor.HttpContext;
        if (httpContext == null)
        {
            return false;
        }

        var feature = TemporaryAccessFeatures.FindForRequest(permission, httpContext.Request.Path);
        if (feature == null)
        {
            return false;
        }

        var storeCodes = (await GetItemsAsync(userGuid, feature.Key))
            .Where(item => item.Status == TemporaryAccessStatuses.Active)
            .Select(item => item.StoreCode)
            .ToList();
        if (storeCodes.Count == 0)
        {
            return false;
        }

        TemporaryAccessRequest.Record(httpContext, permission, storeCodes);
        return true;
    }

    public Task<IReadOnlyList<TemporaryAccessItemDto>> GetItemsAsync(string userGuid) => GetItemsAsync(userGuid, null);

    private async Task<IReadOnlyList<TemporaryAccessItemDto>> GetItemsAsync(string userGuid, string? featureKey)
    {
        if (!IsEnabled || string.IsNullOrWhiteSpace(userGuid))
        {
            return [];
        }

        // 各店的「今天」可能差一天，先放宽一天取出来，再逐店按门店日期精确判断。
        var utcNow = timeProvider.GetUtcNow();
        var earliestToday = utcNow.UtcDateTime.Date.AddDays(-1);
        var grants = await context.Db.Queryable<TemporaryAccessGrant>()
            .Where(grant =>
                grant.UserGuid == userGuid && grant.RevokedAtUtc == null && grant.ExpiresOn >= earliestToday
            )
            .WhereIF(featureKey != null, grant => grant.FeatureKey == featureKey)
            .ToListAsync();
        if (grants.Count == 0)
        {
            return [];
        }

        // 账号停用、调离这家店或分店停用后，没到期的授权也不再生效。
        var storeCodes = grants.Select(grant => grant.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var stores = await context.Db.Queryable<UserStore>()
            .InnerJoin<Store>((relation, store) => relation.StoreGUID == store.StoreGUID)
            .InnerJoin<User>((relation, store, user) => relation.UserGUID == user.UserGUID)
            .Where((relation, store, user) =>
                relation.UserGUID == userGuid
                && !relation.IsDeleted
                && !store.IsDeleted
                && store.IsActive
                && !user.IsDeleted
                && user.IsActive
                && storeCodes.Contains(store.StoreCode)
            )
            .Select((relation, store, user) => store)
            .ToListAsync();

        var items = new List<TemporaryAccessItemDto>();
        foreach (var store in stores.DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase))
        {
            var today = StoreCashClock.GetStoreToday(store, utcNow);
            // 正常情况下同一功能只有一条有效授权；并发授权留下两条时取到期更晚的那条。
            var active = grants
                .Where(grant => string.Equals(grant.StoreCode, store.StoreCode, StringComparison.OrdinalIgnoreCase))
                .Where(grant => IsWithinDates(grant, today))
                .GroupBy(grant => grant.FeatureKey, StringComparer.Ordinal)
                .Select(group => group.OrderByDescending(grant => grant.ExpiresOn).First())
                .ToList();
            if (active.Count == 0)
            {
                continue;
            }

            var status = await ResolveStatusAsync(userGuid, store, today);
            foreach (var grant in active)
            {
                // 功能从清单里撤掉后，库里留着的授权自然失效。
                if (TemporaryAccessFeatures.Find(grant.FeatureKey) is not { } feature)
                {
                    continue;
                }

                var expiresOn = StoreCashClock.FromColumn(grant.ExpiresOn);
                items.Add(new TemporaryAccessItemDto
                {
                    FeatureKey = feature.Key,
                    RouteName = feature.RouteName,
                    StoreCode = store.StoreCode,
                    StoreName = store.StoreName,
                    Status = status,
                    ExpiresOn = FormatDate(expiresOn),
                    ExpiresToday = expiresOn == today,
                });
            }
        }

        return items;
    }

    /// <summary>此刻在这家店的状态；同一个人在同一家店的所有功能状态相同。</summary>
    private async Task<string> ResolveStatusAsync(string userGuid, Store store, DateOnly today)
    {
        var from = StoreCashClock.ToColumn(today);
        var until = from.AddDays(1);
        // 打卡不缓存：打完下班卡的下一个请求就必须失效。
        var punches = await context.Db.Queryable<AttendancePunch>()
            .Where(punch =>
                !punch.IsDeleted
                && punch.UserGuid == userGuid
                && punch.StoreCode == store.StoreCode
                && punch.WorkDate >= from
                && punch.WorkDate < until
            )
            .ToListAsync();
        if (punches.Count == 0)
        {
            return TemporaryAccessStatuses.WaitingClockIn;
        }

        // 「下一张该打下班卡」= 现在在班。直接复用考勤的算法，补卡、改卡、没排班的情况口径一致。
        if (AttendanceReactService.ResolveUnscheduledNextPunchType(punches) != "ClockOut")
        {
            return TemporaryAccessStatuses.ClockedOut;
        }

        return await closingStatusReader.IsClosedAsync(
            store.StoreCode,
            today,
            StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(store))
        )
            ? TemporaryAccessStatuses.StoreClosed
            : TemporaryAccessStatuses.Active;
    }

    internal static bool IsWithinDates(TemporaryAccessGrant grant, DateOnly today) =>
        StoreCashClock.FromColumn(grant.ValidFrom) <= today && today <= StoreCashClock.FromColumn(grant.ExpiresOn);

    internal static string FormatDate(DateOnly date) =>
        date.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
}
