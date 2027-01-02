using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

public interface IStoreInventoryOnShiftAccess
{
    /// <summary>
    /// 正式权限没通过时，看是不是正在上班的店员。放行时把打卡的那家店记进请求（<see cref="TemporaryAccessRequest"/>），
    /// 范围据此收窄，否则在 A 店上班的人能顺带看到 B 店。
    /// </summary>
    Task<bool> TryAuthorizeAsync(string userGuid, string permission);

    /// <summary>这个店员此刻在哪家启用了库存的店上班；不是店员、没上班、那家店没启用库存，都返回空。</summary>
    Task<string?> FindStoreCodeAsync(string userGuid);
}

/// <summary>
/// 店员打卡上班后自动能看本店库存、能入库，不用店长逐个授权（方案第 5 节）；下班、闭店、过了零点就收回。
/// 「在不在班」和上班期间临时权限是同一条规则（<see cref="OnShiftRule"/>），但开关是分开的：关掉这里不影响临时权限，反过来也一样。
/// 只接在接口鉴权（PermissionAuthorizationHandler）上。不要接进 RoleService.UserHasPermissionAsync：
/// 通知收件人、审批人都用那个方法，接进去在班的店员会收到不该收的通知。
/// </summary>
internal sealed class StoreInventoryOnShiftAccess(
    SqlSugarContext context,
    IStoreClosingStatusReader closingStatusReader,
    IHttpContextAccessor httpContextAccessor,
    IConfiguration configuration,
    TimeProvider timeProvider
) : IStoreInventoryOnShiftAccess
{
    internal const string EnabledConfigurationKey = "StoreInventory:OnShiftAccessEnabled";
    private const string RequestKey = "StoreInventory:OnShiftStoreCode";

    /// <summary>鉴权处理器先用它挡掉绝大多数请求，不查库。改设置、看全部分店不在其中。</summary>
    public static bool IsOnShiftPermission(string permission) =>
        string.Equals(permission, Permissions.Inventory.View, StringComparison.OrdinalIgnoreCase)
        || string.Equals(permission, Permissions.Inventory.Receive, StringComparison.OrdinalIgnoreCase)
        // 第 2 批：盘点、自用损耗和其它出入库，店员在班同样可用。
        || string.Equals(permission, Permissions.Inventory.Count, StringComparison.OrdinalIgnoreCase)
        || string.Equals(permission, Permissions.Inventory.Adjust, StringComparison.OrdinalIgnoreCase)
        || string.Equals(permission, Permissions.Inventory.Reorder, StringComparison.OrdinalIgnoreCase);

    public async Task<bool> TryAuthorizeAsync(string userGuid, string permission)
    {
        var httpContext = httpContextAccessor.HttpContext;
        if (httpContext == null || !IsOnShiftPermission(permission))
        {
            return false;
        }
        // 同一个请求里会问好几次（类上、方法上、算分店范围时），打卡和闭店只查一次；下一个请求重新查。
        if (!httpContext.Items.TryGetValue(RequestKey, out var cached))
        {
            httpContext.Items[RequestKey] = cached = await FindStoreCodeAsync(userGuid);
        }
        if (cached is not string storeCode)
        {
            return false;
        }
        TemporaryAccessRequest.Record(httpContext, permission, [storeCode]);
        return true;
    }

    public async Task<string?> FindStoreCodeAsync(string userGuid)
    {
        if (!configuration.GetValue(EnabledConfigurationKey, true) || string.IsNullOrWhiteSpace(userGuid))
        {
            return null;
        }
        // 一家店都没启用库存时到此为止，不去查角色和打卡。
        var enabledStores = await context.Db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled)
            .Select(setting => setting.StoreCode)
            .ToListAsync();
        if (enabledStores.Count == 0 || !await IsActiveEmployeeAsync(userGuid))
        {
            return null;
        }

        var locations = await OnShiftRule.LocateAsync(context.Db, [userGuid], timeProvider.GetUtcNow());
        if (!locations.TryGetValue(userGuid, out var location)
            || !enabledStores.Contains(location.Store.StoreCode, StringComparer.OrdinalIgnoreCase))
        {
            return null;
        }
        var state = await OnShiftRule.EvaluateAsync(location.TodayPunches, location.Store, location.Today, closingStatusReader);
        return state.Status == TemporaryAccessStatuses.Active ? location.Store.StoreCode : null;
    }

    private Task<bool> IsActiveEmployeeAsync(string userGuid)
    {
        var roleNames = Permissions.EmployeeRoleNames;
        return context.Db.Queryable<User>()
            .InnerJoin<UserRole>((user, relation) => user.UserGUID == relation.UserGUID)
            .InnerJoin<Role>((user, relation, role) => relation.RoleGUID == role.RoleGUID)
            .Where((user, relation, role) =>
                user.UserGUID == userGuid
                && user.IsActive
                && !user.IsDeleted
                && !relation.IsDeleted
                && role.IsActive
                && !role.IsDeleted
                && roleNames.Contains(role.RoleName))
            .AnyAsync();
    }
}
