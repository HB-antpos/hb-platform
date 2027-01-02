using System.Security.Claims;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

public interface IStoreReorderAccessService
{
    /// <summary>把登录账号换成「当前操作人」：能看哪几家店的订货推荐、能不能看进货价、能不能改参数。没有权限时返回 403。</summary>
    Task<StoreInventoryResult<StoreReorderOperator>> ResolveAsync(ClaimsPrincipal user);
}

/// <summary>
/// 订货推荐的数据范围，只在这里算一次：
/// - 管理员、持有 Inventory.Manage 的总部：全部分店，能看进货价，能改参数；
/// - 持有 Inventory.Reorder 的店长、订货账号：自己所属的分店，能看进货价；
/// - 打卡上班的店员：只有打卡的那家店，看不到进货价和金额。
/// 库存的那个访问服务要求 Inventory.View，订货账号不一定有，所以单独算；「这家店启用了库存没有」仍然走库存那一关。
/// </summary>
internal sealed class StoreReorderAccessService(
    SqlSugarContext context,
    IAuthorizationService authorizationService,
    IHttpContextAccessor httpContextAccessor
) : IStoreReorderAccessService
{
    public async Task<StoreInventoryResult<StoreReorderOperator>> ResolveAsync(ClaimsPrincipal user)
    {
        // 浏览器扩展的令牌不代表人在店里操作。
        if (user.Identity?.IsAuthenticated != true
            || user.HasClaim("token_use", "browser_extension")
            || ResolveUserGuid(user) is not { } userGuid)
        {
            return Denied();
        }

        var isAdmin = user.FindAll(ClaimTypes.Role)
            .Any(claim => Permissions.SuperAdminRoleNames.Contains(claim.Value, StringComparer.OrdinalIgnoreCase));
        var canManage = isAdmin || await HasPermissionAsync(user, Permissions.Inventory.Manage);
        if (!canManage && !await HasPermissionAsync(user, Permissions.Inventory.Reorder))
        {
            return Denied();
        }
        // 靠打卡放行的只有打卡的那家店（不要求账号关联过它，借调也算）；正式权限是账号关联的分店。
        var onShiftStores = canManage
            ? null
            : TemporaryAccessRequest.FindStoreCodes(httpContextAccessor.HttpContext, Permissions.Inventory.Reorder);
        var own = canManage || onShiftStores != null
            ? []
            : (await context.Db.Queryable<UserStore>()
                .Where(relation => relation.UserGUID == userGuid && !relation.IsDeleted)
                .Select(relation => relation.StoreGUID)
                .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var stores = (await context.Db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .Select(store => new { store.StoreGUID, store.StoreCode, store.StoreName })
            .ToListAsync())
            .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
            .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .Where(store => canManage
                || (onShiftStores?.Contains(store.StoreCode, StringComparer.OrdinalIgnoreCase) ?? own.Contains(store.StoreGUID)))
            // 订货推荐不涉及入库，CanReceive 一律 false。
            .Select(store => new StoreInventoryStore(store.StoreCode, store.StoreName, CanReceive: false))
            .OrderBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToList();
        if (stores.Count == 0)
        {
            return StoreInventoryResult<StoreReorderOperator>.Fail(
                403, StoreInventoryErrorCodes.NotAllowed, "当前账号没有关联分店，请先在用户管理里分配分店");
        }

        var name = user.FindFirst("fullName")?.Value;
        if (string.IsNullOrWhiteSpace(name))
        {
            name = user.Identity.Name ?? userGuid;
        }
        return StoreInventoryResult<StoreReorderOperator>.Ok(new StoreReorderOperator(
            new StoreInventoryOperator(userGuid, name.Trim(), canManage, stores),
            CanSeeCost: onShiftStores == null));
    }

    private async Task<bool> HasPermissionAsync(ClaimsPrincipal user, string permission) =>
        (await authorizationService.AuthorizeAsync(user, null, permission)).Succeeded;

    private static string? ResolveUserGuid(ClaimsPrincipal user)
    {
        var value = user.FindFirst("userId")?.Value
            ?? user.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? user.FindFirst("userGuid")?.Value
            ?? user.FindFirst("sub")?.Value;
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    private static StoreInventoryResult<StoreReorderOperator> Denied() =>
        StoreInventoryResult<StoreReorderOperator>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能查看订货推荐");
}

/// <summary>
/// 「订货推荐」入口跟着分店启用库存走：名下没有一家店启用库存时不出现；在启用了库存的店上班的店员，App 里补一个临时入口。
/// 总部账号（管理员、能改订货参数的）名下是全部分店：有一家店启用了才出现。
/// 所以一家店都没启用时，所有账号的菜单都和没有这个功能时一样。
/// </summary>
internal sealed class StoreReorderMenuEntry(
    SqlSugarContext context,
    IStoreReorderAccessService accessService,
    ILogger<StoreReorderMenuEntry> logger
) : IStoreGatedMenuEntry
{
    public const string WebMenuPath = "/pos-admin/store-reorder";
    public const string AppMenuRouteName = "store-reorder";

    public string WebPath => WebMenuPath;

    public string AppRouteName => AppMenuRouteName;

    /// <summary>和接口用同一个范围：在班店员解析出来的就是打卡的那家店，下班后解析不出，入口跟着消失。</summary>
    public async Task<bool> IsVisibleAsync(ClaimsPrincipal user)
    {
        try
        {
            if ((await accessService.ResolveAsync(user)).Data is not { } op)
            {
                return false;
            }
            // 和「分店库存」入口不同：那个入口要留给总部去启用第一家店；订货推荐在没有店启用库存之前什么都算不出来，不用先露出来。
            if (op.CanManage)
            {
                return await context.Db.Queryable<StoreStockSetting>().AnyAsync(setting => setting.IsEnabled);
            }
            var codes = op.Inventory.Stores.Select(store => store.StoreCode).ToList();
            return await context.Db.Queryable<StoreStockSetting>()
                .AnyAsync(setting => setting.IsEnabled && codes.Contains(setting.StoreCode));
        }
        catch (Exception exception)
        {
            // 查不到只少一个入口；整份菜单不能跟着失败。
            logger.LogError(exception, "查询订货推荐入口失败，先不显示");
            return false;
        }
    }
}
