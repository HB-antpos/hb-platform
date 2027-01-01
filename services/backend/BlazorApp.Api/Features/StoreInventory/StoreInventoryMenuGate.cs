using System.Security.Claims;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

public interface IStoreInventoryMenuGate
{
    /// <summary>网页后台菜单：账号名下没有一家店启用库存时，去掉「分店库存」，菜单和没有这个功能时一样。</summary>
    Task<List<NavigationMenuDto>> FilterWebMenuAsync(ClaimsPrincipal user, List<NavigationMenuDto> menu);

    /// <summary>
    /// 员工 App 菜单：名下没有一家店启用库存时去掉「库存管理」；没有正式权限、但正在启用了库存的店上班的店员补上它，标「临时」。
    /// </summary>
    /// <param name="temporaryAccess">
    /// 这个 App 认不认识「临时」页面。旧版不认识，会把它当成正式入口存进菜单缓存，下了班断网打开还在，所以不给。
    /// </param>
    Task<List<AppNavigationMenuDto>> ApplyAppMenuAsync(ClaimsPrincipal user, List<AppNavigationMenuDto> menu, bool temporaryAccess);
}

/// <summary>
/// 库存按分店启用，入口也跟着分店走：权限早就发给店长了，不能让没启用的店先看到一个空页面。
/// 能改库存设置的账号（管理员、仓库经理）一直看得到，要靠它去启用第一家店。
/// </summary>
internal sealed class StoreInventoryMenuGate(
    SqlSugarContext context,
    IStoreInventoryAccessService accessService,
    INavigationService navigationService,
    ILogger<StoreInventoryMenuGate> logger
) : IStoreInventoryMenuGate
{
    public const string WebPath = "/pos-admin/store-inventory";
    public const string AppRouteName = "store-inventory";

    public async Task<List<NavigationMenuDto>> FilterWebMenuAsync(ClaimsPrincipal user, List<NavigationMenuDto> menu) =>
        !Contains(menu) || await IsVisibleAsync(user) ? menu : Without(menu);

    public async Task<List<AppNavigationMenuDto>> ApplyAppMenuAsync(
        ClaimsPrincipal user, List<AppNavigationMenuDto> menu, bool temporaryAccess)
    {
        if (menu.Any(node => node.RouteName == AppRouteName))
        {
            return await IsVisibleAsync(user) ? menu : menu.Where(node => node.RouteName != AppRouteName).ToList();
        }
        return temporaryAccess && await IsVisibleAsync(user) ? navigationService.MergeTemporaryAppMenu(menu, [AppRouteName]) : menu;
    }

    /// <summary>和接口用同一个范围：在班店员解析出来的就是打卡的那家店，下班后解析不出，入口跟着消失。</summary>
    private async Task<bool> IsVisibleAsync(ClaimsPrincipal user)
    {
        try
        {
            if ((await accessService.ResolveAsync(user)).Data is not { } op)
            {
                return false;
            }
            if (op.CanManage)
            {
                return true;
            }
            var codes = op.Stores.Select(store => store.StoreCode).ToList();
            return await context.Db.Queryable<StoreStockSetting>()
                .AnyAsync(setting => setting.IsEnabled && codes.Contains(setting.StoreCode));
        }
        catch (Exception exception)
        {
            // 查不到只少一个入口；整份菜单不能跟着失败，否则所有人都进不了后台。
            logger.LogError(exception, "查询分店库存入口失败，先不显示");
            return false;
        }
    }

    private static bool Contains(List<NavigationMenuDto> nodes) =>
        nodes.Any(node => node.Path == WebPath || (node.Children != null && Contains(node.Children)));

    /// <summary>去掉节点时另建一棵：管理员拿到的是进程里共用的那棵静态菜单，改它会影响所有人。分组里只剩它一项时分组也去掉。</summary>
    private static List<NavigationMenuDto> Without(List<NavigationMenuDto> nodes)
    {
        var result = new List<NavigationMenuDto>();
        foreach (var node in nodes.Where(node => node.Path != WebPath))
        {
            if (node.Children == null || !Contains(node.Children))
            {
                result.Add(node);
                continue;
            }
            var children = Without(node.Children);
            if (children.Count > 0)
            {
                result.Add(new NavigationMenuDto
                {
                    Path = node.Path,
                    TitleKey = node.TitleKey,
                    Icon = node.Icon,
                    Permission = node.Permission,
                    RequireAdmin = node.RequireAdmin,
                    RequireExactPermission = node.RequireExactPermission,
                    AnyPermissions = node.AnyPermissions,
                    Children = children,
                });
            }
        }
        return result;
    }
}
