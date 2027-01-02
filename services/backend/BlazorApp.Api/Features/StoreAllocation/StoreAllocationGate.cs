using BlazorApp.Api.Data;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreAllocation;

public interface IStoreAllocationGate
{
    /// <summary>有没有在营业的分店启用了库存。一家都没有时「仓库配货」整个不开：入口不显示，接口拒绝。</summary>
    Task<bool> IsAvailableAsync();

    /// <summary>网页后台菜单：「仓库配货」不开时去掉它，菜单和没有这个功能时一样。</summary>
    Task<List<NavigationMenuDto>> FilterWebMenuAsync(List<NavigationMenuDto> menu);
}

/// <summary>
/// 「仓库配货」跟着分店库存的开关走：这一页看的是各店的库存，一家店都没启用时没有数据可看，
/// 所以在第一家店启用之前，入口不出现、接口不开，后台和没有这个功能时完全一样（管理员也一样）。
/// 有店启用之后，所有在营业的分店都是矩阵的一列：没启用的整列「无库存数据」，由总部手填。
/// </summary>
internal sealed class StoreAllocationGate(SqlSugarContext context, ILogger<StoreAllocationGate> logger) : IStoreAllocationGate
{
    public const string WebPath = "/warehouse/store-allocation";

    public Task<bool> IsAvailableAsync() =>
        context.Db.Queryable<StoreStockSetting>()
            .InnerJoin<Store>((setting, store) => setting.StoreCode == store.StoreCode)
            .Where((setting, store) => setting.IsEnabled && store.IsActive && !store.IsDeleted)
            .AnyAsync();

    public async Task<List<NavigationMenuDto>> FilterWebMenuAsync(List<NavigationMenuDto> menu)
    {
        // 菜单里本来就没有这一项（账号没有权限）：不查库，原样返回。
        if (!Contains(menu))
        {
            return menu;
        }
        try
        {
            return await IsAvailableAsync() ? menu : Without(menu);
        }
        catch (Exception exception)
        {
            // 查不到只少一个入口；整份菜单不能跟着失败，否则所有人都进不了后台。
            logger.LogError(exception, "查询仓库配货入口失败，先不显示");
            return Without(menu);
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
