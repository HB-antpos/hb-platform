using System.Data;
using System.Globalization;
using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.TemporaryAccess;

public interface ITemporaryAccessGrantService
{
    Task<ApiResponse<StoreUserTemporaryAccessDto>> GetAsync(string userGuid, string? storeCode);

    /// <summary>授予，或改期限（收回旧授权再新建一条）。</summary>
    Task<ApiResponse<StoreUserTemporaryAccessDto>> GrantAsync(
        string userGuid,
        string featureKey,
        GrantTemporaryAccessRequest request
    );

    /// <summary>立即收回；本来就没有授权时也算成功。</summary>
    Task<ApiResponse<StoreUserTemporaryAccessDto>> RevokeAsync(string userGuid, string featureKey, string? storeCode);
}

/// <summary>
/// 店长给店员授予、收回上班期间的临时权限。接口层已校验 Users.GrantTemporaryAccess，这里管「能不能动这个人、这家店、这个功能」：
/// 分店必须是自己管理的；目标沿用员工授权的统一保护（不能是本人、高权限账号、等级不低于自己的人）；
/// 只能授予自己本来就有的功能，防止借临时授权放出自己都没有的能力。
/// </summary>
internal sealed class TemporaryAccessGrantService(
    SqlSugarContext context,
    ITemporaryAccessService temporaryAccessService,
    ICurrentUserManageableStoreScopeService storeScopeService,
    TimeProvider timeProvider
) : ITemporaryAccessGrantService
{
    /// <summary>到期日期最晚只能选到一年后，避免选个很远的日期变成长期权限。</summary>
    internal const int MaxDays = 365;

    public async Task<ApiResponse<StoreUserTemporaryAccessDto>> GetAsync(string userGuid, string? storeCode)
    {
        var access = await ResolveAccessAsync(userGuid, storeCode);
        return await RespondAsync(userGuid, access, "查询成功");
    }

    public async Task<ApiResponse<StoreUserTemporaryAccessDto>> GrantAsync(
        string userGuid,
        string featureKey,
        GrantTemporaryAccessRequest request
    )
    {
        if (!temporaryAccessService.IsEnabled)
        {
            return Fail("临时权限功能已停用", "TEMPORARY_ACCESS_DISABLED");
        }

        if (TemporaryAccessFeatures.Find(featureKey) is not { } feature)
        {
            return Fail("这个功能不能临时授权", "TEMPORARY_ACCESS_FEATURE_INVALID");
        }

        // 读校验和写入放在同一个串行化事务里，避免校验通过后操作人或目标的权限、分店刚好被改掉。
        var result = await InTransactionAsync(async () =>
        {
            var access = await ResolveAccessAsync(userGuid, request.StoreCode);
            if (access.Error != null)
            {
                return access;
            }

            if (!access.CanGrant(feature))
            {
                return AccessResult.Denied("只能授予自己本来就有的功能", "TEMPORARY_ACCESS_FEATURE_NOT_OWNED");
            }

            var today = access.Today;
            var expiresOn = today;
            if (
                !string.IsNullOrWhiteSpace(request.ExpiresOn)
                && !DateOnly.TryParseExact(
                    request.ExpiresOn.Trim(),
                    "yyyy-MM-dd",
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.None,
                    out expiresOn
                )
            )
            {
                return AccessResult.Denied("到期日期格式不正确", "TEMPORARY_ACCESS_EXPIRY_INVALID");
            }

            if (expiresOn < today || expiresOn > today.AddDays(MaxDays))
            {
                return AccessResult.Denied("到期日期只能选今天到一年以内", "TEMPORARY_ACCESS_EXPIRY_INVALID");
            }

            await RevokeRowsAsync(userGuid, feature, access);
            await context.Db.Insertable(new TemporaryAccessGrant
            {
                GrantGuid = UuidHelper.GenerateUuid7(),
                UserGuid = userGuid,
                StoreCode = access.Store!.StoreCode,
                FeatureKey = feature.Key,
                ValidFrom = StoreCashClock.ToColumn(today),
                ExpiresOn = StoreCashClock.ToColumn(expiresOn),
                GrantedAtUtc = timeProvider.GetUtcNow().UtcDateTime,
                GrantedByUserGuid = access.ActorUserGuid,
                GrantedByName = access.ActorName,
            }).ExecuteCommandAsync();

            return access;
        });
        return await RespondAsync(userGuid, result, "已授权");
    }

    public async Task<ApiResponse<StoreUserTemporaryAccessDto>> RevokeAsync(
        string userGuid,
        string featureKey,
        string? storeCode
    )
    {
        // 收回不看总开关，也不要求操作人自己有这个功能：收回永远要能做。
        if (TemporaryAccessFeatures.Find(featureKey) is not { } feature)
        {
            return Fail("这个功能不能临时授权", "TEMPORARY_ACCESS_FEATURE_INVALID");
        }

        var result = await InTransactionAsync(async () =>
        {
            var access = await ResolveAccessAsync(userGuid, storeCode);
            if (access.Error == null)
            {
                await RevokeRowsAsync(userGuid, feature, access);
            }

            return access;
        });
        return await RespondAsync(userGuid, result, "已收回");
    }

    /// <summary>返回最新状态。要查收银库判断闭店，所以放在写入事务提交之后。</summary>
    private async Task<ApiResponse<StoreUserTemporaryAccessDto>> RespondAsync(
        string userGuid,
        AccessResult access,
        string message
    ) =>
        access.Error
        ?? ApiResponse<StoreUserTemporaryAccessDto>.OK(await BuildAsync(userGuid, access), message);

    private async Task<AccessResult> InTransactionAsync(Func<Task<AccessResult>> action)
    {
        await context.Db.Ado.BeginTranAsync(IsolationLevel.Serializable);
        try
        {
            var result = await action();
            if (result.Error == null)
            {
                await context.Db.Ado.CommitTranAsync();
            }
            else
            {
                await context.Db.Ado.RollbackTranAsync();
            }

            return result;
        }
        catch
        {
            await context.Db.Ado.RollbackTranAsync();
            throw;
        }
    }

    /// <summary>收回还没到期的授权。已过期的行不动，记录里才看得出它是自己到期的。</summary>
    private async Task RevokeRowsAsync(string userGuid, TemporaryAccessFeature feature, AccessResult access)
    {
        var storeCode = access.Store!.StoreCode;
        var today = StoreCashClock.ToColumn(access.Today);
        var now = timeProvider.GetUtcNow().UtcDateTime;
        await context.Db.Updateable<TemporaryAccessGrant>()
            .SetColumns(grant => new TemporaryAccessGrant
            {
                RevokedAtUtc = now,
                RevokedByUserGuid = access.ActorUserGuid,
                RevokedByName = access.ActorName,
            })
            .Where(grant =>
                grant.UserGuid == userGuid
                && grant.StoreCode == storeCode
                && grant.FeatureKey == feature.Key
                && grant.RevokedAtUtc == null
                && grant.ExpiresOn >= today
            )
            .ExecuteCommandAsync();
    }

    private async Task<AccessResult> ResolveAccessAsync(string userGuid, string? storeCode)
    {
        var db = context.Db;
        var code = storeCode?.Trim();
        var store = string.IsNullOrEmpty(code)
            ? null
            : await db.Queryable<Store>()
                .Where(item => item.StoreCode == code && !item.IsDeleted && item.IsActive)
                .FirstAsync();
        if (store == null)
        {
            return AccessResult.Denied("分店不存在或已停用", "STORE_NOT_FOUND");
        }

        var scope = await storeScopeService.GetScopeAsync();
        if (!scope.IsAllowed || !scope.CanAccessStoreCode(store.StoreCode))
        {
            return AccessResult.Denied("当前账号不能管理该分店", "STORE_SCOPE_DENIED");
        }

        var actor = await UserAccessMutationSecurity.ResolveActorAsync(db, storeScopeService);
        var decision = await UserAccessMutationSecurity.ValidateTargetAsync(db, actor, userGuid);
        if (!decision.IsAllowed)
        {
            return AccessResult.Denied(decision.Message, decision.ErrorCode);
        }

        var targetInStore = await db.Queryable<UserStore>()
            .InnerJoin<User>((relation, user) => relation.UserGUID == user.UserGUID)
            .Where((relation, user) =>
                relation.UserGUID == userGuid
                && relation.StoreGUID == store.StoreGUID
                && !relation.IsDeleted
                && user.IsActive
                && !user.IsDeleted
            )
            .AnyAsync();
        if (!targetInStore)
        {
            return AccessResult.Denied("该员工不在这家分店或已停用", "USER_SCOPE_DENIED");
        }

        // 店员和其他店长看到的「谁授的」用姓名，没填姓名才用登录名。
        var actorFullName = await db.Queryable<User>()
            .Where(user => user.UserGUID == scope.UserGuid)
            .Select(user => user.FullName)
            .FirstAsync();
        return new AccessResult(
            null,
            store,
            StoreCashClock.GetStoreToday(store, timeProvider.GetUtcNow()),
            scope.UserGuid,
            string.IsNullOrWhiteSpace(actorFullName) ? scope.ActorLabel : actorFullName.Trim(),
            // 管理员不逐个持有权限码，null 表示全部都能授。
            actor.IsSuperAdmin
                ? null
                : await UserAccessMutationSecurity.GetEffectivePermissionCodesAsync(db, scope.UserGuid)
        );
    }

    private async Task<StoreUserTemporaryAccessDto> BuildAsync(string userGuid, AccessResult access)
    {
        var storeCode = access.Store!.StoreCode;
        var today = StoreCashClock.ToColumn(access.Today);
        var grants = await context.Db.Queryable<TemporaryAccessGrant>()
            .Where(grant =>
                grant.UserGuid == userGuid
                && grant.StoreCode == storeCode
                && grant.RevokedAtUtc == null
                && grant.ExpiresOn >= today
            )
            .OrderByDescending(grant => grant.ExpiresOn)
            .ToListAsync();
        var items = (await temporaryAccessService.GetItemsAsync(userGuid))
            .Where(item => string.Equals(item.StoreCode, storeCode, StringComparison.OrdinalIgnoreCase))
            .ToDictionary(item => item.FeatureKey, StringComparer.Ordinal);
        var targetCodes = await UserAccessMutationSecurity.GetEffectivePermissionCodesAsync(context.Db, userGuid);

        return new StoreUserTemporaryAccessDto
        {
            Enabled = temporaryAccessService.IsEnabled,
            StoreCode = storeCode,
            StoreToday = TemporaryAccessService.FormatDate(access.Today),
            MaxExpiresOn = TemporaryAccessService.FormatDate(access.Today.AddDays(MaxDays)),
            Features = TemporaryAccessFeatures.All
                .Select(feature =>
                {
                    var grant = grants.FirstOrDefault(item => item.FeatureKey == feature.Key);
                    return new StoreUserTemporaryAccessFeatureDto
                    {
                        FeatureKey = feature.Key,
                        HasPermanentAccess = targetCodes.Contains(feature.Permission),
                        CanGrant = access.CanGrant(feature),
                        Grant = grant == null
                            ? null
                            : new StoreUserTemporaryAccessGrantDto
                            {
                                Status = items.GetValueOrDefault(feature.Key)?.Status
                                    ?? TemporaryAccessStatuses.WaitingClockIn,
                                ExpiresOn = TemporaryAccessService.FormatDate(StoreCashClock.FromColumn(grant.ExpiresOn)),
                                ExpiresToday = StoreCashClock.FromColumn(grant.ExpiresOn) == access.Today,
                                GrantedByName = grant.GrantedByName,
                                GrantedAtUtc = StoreCashClock.AsUtc(grant.GrantedAtUtc),
                            },
                    };
                })
                .ToList(),
        };
    }

    private static ApiResponse<StoreUserTemporaryAccessDto> Fail(string message, string? errorCode) =>
        ApiResponse<StoreUserTemporaryAccessDto>.Error(message, errorCode);

    private sealed record AccessResult(
        ApiResponse<StoreUserTemporaryAccessDto>? Error,
        Store? Store,
        DateOnly Today,
        string ActorUserGuid,
        string ActorName,
        HashSet<string>? ActorPermissionCodes
    )
    {
        public bool CanGrant(TemporaryAccessFeature feature) =>
            ActorPermissionCodes == null || ActorPermissionCodes.Contains(feature.Permission);

        public static AccessResult Denied(string message, string? errorCode) =>
            new(Fail(message, errorCode), null, default, string.Empty, string.Empty, new HashSet<string>());
    }
}
