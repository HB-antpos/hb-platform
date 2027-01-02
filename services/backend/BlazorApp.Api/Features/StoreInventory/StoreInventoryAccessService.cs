using System.Security.Claims;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;

namespace BlazorApp.Api.Features.StoreInventory;

public interface IStoreInventoryAccessService
{
    /// <summary>把登录账号换成「当前操作人」：能看哪几家店、能在哪几家店入库、能不能改设置。没有任何库存权限时返回 403。</summary>
    Task<StoreInventoryResult<StoreInventoryOperator>> ResolveAsync(ClaimsPrincipal user);
}

/// <summary>
/// 分店库存的数据范围，只在这里算一次，后面的服务只认 StoreInventoryOperator.Stores：
/// - 管理员：全部分店，都能入库，能改设置；
/// - 持有 Inventory.Manage（仓库经理）：看全部分店、改设置；要入库、盘点、登记自用损耗还得另有对应的权限，并且只能在自己所属的店；
/// - 持有 Inventory.View / Receive / Count / Adjust（店长、订货账号）：自己所属的分店；
/// - 打卡上班的店员：只有打卡的那家店（<see cref="StoreInventoryOnShiftAccess"/>）。
/// </summary>
internal sealed class StoreInventoryAccessService(
    SqlSugarContext context,
    IAuthorizationService authorizationService,
    IHttpContextAccessor httpContextAccessor
) : IStoreInventoryAccessService
{
    public async Task<StoreInventoryResult<StoreInventoryOperator>> ResolveAsync(ClaimsPrincipal user)
    {
        // 浏览器扩展的令牌不代表人在店里操作。
        if (user.Identity?.IsAuthenticated != true
            || user.HasClaim("token_use", "browser_extension")
            || ResolveUserGuid(user) is not { } userGuid)
        {
            return Denied();
        }

        var isAdmin = HasAnyRole(user, Permissions.SuperAdminRoleNames);
        var canManage = isAdmin || await HasPermissionAsync(user, Permissions.Inventory.Manage);
        if (!canManage && !await HasPermissionAsync(user, Permissions.Inventory.View))
        {
            return Denied();
        }
        var canReceive = isAdmin || await HasPermissionAsync(user, Permissions.Inventory.Receive);
        var canCount = isAdmin || await HasPermissionAsync(user, Permissions.Inventory.Count);
        var canAdjust = isAdmin || await HasPermissionAsync(user, Permissions.Inventory.Adjust);

        var own = isAdmin ? [] : await LoadOwnStoreGuidsAsync(userGuid);
        var stores = (await context.Db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .Select(store => new { store.StoreGUID, store.StoreCode, store.StoreName })
            .ToListAsync())
            .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
            .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .Select(store => new
            {
                Store = new StoreInventoryStore(
                    store.StoreCode,
                    store.StoreName,
                    canReceive && (isAdmin || IsInScope(Permissions.Inventory.Receive, store.StoreCode, own.Contains(store.StoreGUID))))
                {
                    CanCount = canCount && (isAdmin || IsInScope(Permissions.Inventory.Count, store.StoreCode, own.Contains(store.StoreGUID))),
                    CanAdjust = canAdjust && (isAdmin || IsInScope(Permissions.Inventory.Adjust, store.StoreCode, own.Contains(store.StoreGUID))),
                },
                CanView = canManage || IsInScope(Permissions.Inventory.View, store.StoreCode, own.Contains(store.StoreGUID)),
            })
            .Where(item => item.CanView)
            .Select(item => item.Store)
            .OrderBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (stores.Count == 0)
        {
            return StoreInventoryResult<StoreInventoryOperator>.Fail(
                403, StoreInventoryErrorCodes.NotAllowed, "当前账号没有关联分店，请先在用户管理里分配分店");
        }

        var name = user.FindFirst("fullName")?.Value;
        if (string.IsNullOrWhiteSpace(name))
        {
            name = user.Identity.Name ?? userGuid;
        }
        return StoreInventoryResult<StoreInventoryOperator>.Ok(new StoreInventoryOperator(userGuid, name.Trim(), canManage, stores)
        {
            // 按进货价算的金额：能管理的、正式有盘点或登记权限的（店长、订货账号）才给看。
            // 只有「查看分店库存」的不给，那个权限的说明写明了不显示进货价和金额；靠打卡得来的（在班店员）也不给。
            CanSeeCost = canManage
                || IsFormal(canCount, Permissions.Inventory.Count)
                || IsFormal(canAdjust, Permissions.Inventory.Adjust),
        });
    }

    private bool IsFormal(bool granted, string permission) =>
        granted && TemporaryAccessRequest.FindStoreCodes(httpContextAccessor.HttpContext, permission) == null;

    /// <summary>靠打卡放行的只有打卡的那家店（不要求账号关联过它，借调也算）；正式权限是账号关联的分店。</summary>
    private bool IsInScope(string permission, string storeCode, bool isOwnStore) =>
        TemporaryAccessRequest.FindStoreCodes(httpContextAccessor.HttpContext, permission) is { } onShiftStores
            ? onShiftStores.Contains(storeCode, StringComparer.OrdinalIgnoreCase)
            : isOwnStore;

    private async Task<HashSet<string>> LoadOwnStoreGuidsAsync(string userGuid) =>
        (await context.Db.Queryable<UserStore>()
            .Where(relation => relation.UserGUID == userGuid && !relation.IsDeleted)
            .Select(relation => relation.StoreGUID)
            .ToListAsync())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

    private async Task<bool> HasPermissionAsync(ClaimsPrincipal user, string permission) =>
        (await authorizationService.AuthorizeAsync(user, null, permission)).Succeeded;

    private static bool HasAnyRole(ClaimsPrincipal user, IEnumerable<string> roles) =>
        user.FindAll(ClaimTypes.Role).Any(claim => roles.Contains(claim.Value, StringComparer.OrdinalIgnoreCase));

    private static string? ResolveUserGuid(ClaimsPrincipal user)
    {
        var value = user.FindFirst("userId")?.Value
            ?? user.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? user.FindFirst("userGuid")?.Value
            ?? user.FindFirst("sub")?.Value;
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    private static StoreInventoryResult<StoreInventoryOperator> Denied() =>
        StoreInventoryResult<StoreInventoryOperator>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能查看分店库存");
}
