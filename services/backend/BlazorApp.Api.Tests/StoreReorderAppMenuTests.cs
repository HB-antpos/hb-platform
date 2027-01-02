using System.Text.Json.Nodes;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 员工 App 菜单里的「订货推荐」：NavigationService 里登记的那一项，过了闸门之后谁看得到。
/// 链路和 <see cref="StoreReorderAccessTests"/> 其余部分是同一套（真实的菜单服务、闸门、鉴权），走的是 GET api/navigation/app-menu。
/// </summary>
public sealed partial class StoreReorderAccessTests
{
    private const string InventoryAppRoute = StoreInventoryMenuGate.AppRouteName;

    [Theory]
    // 店长、订货账号默认同时有库存管理和订货推荐两项权限。
    [InlineData("StoreManager")]
    [InlineData("Order")]
    public async Task 员工App_店长和订货账号_名下的店启用了库存才有这一项_关掉分店开关就消失(string role)
    {
        SetRole(role);
        _permissions.UnionWith([Permissions.Inventory.View, Permissions.Inventory.Reorder]);
        Assert.Equal([InventoryAppRoute, AppRoute], await InventoryAppRoutesAsync());

        // 这一项是正式入口（不标临时），排在库存管理后面；不认识「临时」的旧版 App 也拿得到。
        var menu = await AppMenuAsync(temporaryAccess: false);
        var node = Assert.Single(menu, item => item.RouteName == AppRoute);
        Assert.Equal(
            ("tabs.storeReorder", "cart-arrow-down", Permissions.Inventory.Reorder, (bool?)null),
            (node.TitleKey, node.Icon, node.Permission, node.Temporary));
        Assert.Equal(menu.FindIndex(item => item.RouteName == InventoryAppRoute) + 1, menu.IndexOf(node));

        // 回退 = 关掉分店开关：两项都跟着消失。
        Disable("1002");
        Assert.Empty(await InventoryAppRoutesAsync());

        // 别人的店启用了不算。
        Enable("1004");
        Assert.Empty(await InventoryAppRoutesAsync());

        Enable("1003");
        Assert.Equal([InventoryAppRoute, AppRoute], await InventoryAppRoutesAsync());
    }

    [Fact]
    public async Task 员工App_店员_打卡上班后出现并标临时_下班后消失_旧版App不给()
    {
        Assert.Empty(await InventoryAppRoutesAsync());

        _host.AddPunch("ClockIn", "09:00");
        Assert.Equal([$"{InventoryAppRoute}（临时）", $"{AppRoute}（临时）"], await InventoryAppRoutesAsync());
        // 旧版 App 不认识「临时」，不给它。
        Assert.Empty(await InventoryAppRoutesAsync(temporaryAccess: false));

        _host.AddPunch("ClockOut", "12:30");
        Assert.Empty(await InventoryAppRoutesAsync());
    }

    [Fact]
    public async Task 员工App_店员_打卡的店没启用库存_不出现()
    {
        _host.AddPunch("ClockIn", "09:00", storeCode: "1003");

        Assert.Empty(await InventoryAppRoutesAsync());
    }

    [Fact]
    public async Task 员工App_总部账号_有一家店启用了库存才有_都没启用时库存管理还在()
    {
        SetRole("WarehouseManager");
        _permissions.Add(Permissions.Inventory.Manage);
        Assert.Equal([InventoryAppRoute, AppRoute], await InventoryAppRoutesAsync());

        // 一家店都没启用：「库存管理」还在（要靠它去启用第一家店），订货推荐在这之前什么都算不出来，不出现。
        Disable("1002");
        Assert.Equal([InventoryAppRoute], await InventoryAppRoutesAsync());

        // 总部看的是全部分店：不在自己名下的店启用了也算。
        Enable("1004");
        Assert.Equal([InventoryAppRoute, AppRoute], await InventoryAppRoutesAsync());
    }

    [Theory]
    // 不管分店启没启用库存、App 新旧，这个功能只影响菜单里它自己那一项：把它去掉，剩下的和闸门不认识这个入口时一字不差。
    // 一家店都没启用时连这一项也没有，也就是菜单和没有这个功能时完全一样。
    [InlineData("Admin", null)]
    [InlineData("WarehouseManager", Permissions.Inventory.Manage)]
    [InlineData("StoreManager", Permissions.Inventory.Reorder)]
    [InlineData("Order", Permissions.Inventory.Reorder)]
    [InlineData("StoreStaff", null)]
    public async Task 员工App_菜单只多出这一项_别的一项不动_一家店都没启用时连这一项也没有(string role, string? permission)
    {
        SetRole(role == "Admin" ? Permissions.SuperAdminRoleNames[0] : role);
        if (permission != null)
        {
            _permissions.Add(permission);
        }
        _host.AddPunch("ClockIn", "09:00");

        foreach (var enabled in new[] { true, false })
        {
            if (!enabled)
            {
                Disable("1002");
            }
            foreach (var temporaryAccess in new[] { true, false })
            {
                // 不认识这一项的闸门给出的菜单里，这一项原样留着（它只看权限）：把它去掉，就是这个功能之前的菜单。
                var before = WithoutAppEntry(await AppMenuAsync(temporaryAccess, withEntry: false));
                var now = await AppMenuAsync(temporaryAccess);

                Assert.Equal(before, WithoutAppEntry(now));
                // 启用了才有；店员是在班临时补上的，不认识「临时」的旧版 App 不给。
                var expected = enabled && (role != "StoreStaff" || temporaryAccess);
                Assert.Equal(expected, now.Any(node => node.RouteName == AppRoute));
            }
        }
    }

    [Theory]
    // 没打卡的店员（没有订货推荐的权限）：这个功能对他的菜单没有任何影响，和闸门不认识这个入口时逐字相同。
    [InlineData(true)]
    [InlineData(false)]
    public async Task 员工App_没打卡的店员_菜单和没有这个功能时一字不差(bool temporaryAccess)
    {
        var before = Json(await AppMenuAsync(temporaryAccess, withEntry: false));
        var now = await AppMenuAsync(temporaryAccess);

        Assert.Equal(before, Json(now));
        Assert.DoesNotContain(now, node => node.RouteName == AppRoute);
    }

    [Fact]
    public async Task 员工App_店员在班_另有临时授权的页面_只多出订货推荐这一项_别的临时页面不动()
    {
        // 店长另外授了一个上班期间可用的页面：它和订货推荐是两条路补进菜单的（一个按授权、一个按在班），互不影响。
        _temporaryGrants.Add(new TemporaryAccessItemDto
        {
            FeatureKey = "daily-closes", RouteName = "daily-closes", StoreCode = "1002", Status = TemporaryAccessStatuses.Active,
        });
        _host.AddPunch("ClockIn", "09:00");

        var before = await AppMenuAsync(temporaryAccess: true, withEntry: false);
        var now = await AppMenuAsync(temporaryAccess: true);

        Assert.Contains(before, node => node.RouteName == "daily-closes" && node.Temporary == true);
        Assert.DoesNotContain(before, node => node.RouteName == AppRoute);
        Assert.Equal(Json(before), WithoutAppEntry(now));
        Assert.Contains(now, node => node.RouteName == AppRoute && node.Temporary == true);
        // 排序照旧：按 Order 从小到大。
        Assert.Equal(now.OrderBy(node => node.Order).Select(node => node.RouteName), now.Select(node => node.RouteName));

        // 关掉这家店的库存：订货推荐消失，授权的那个页面还在。
        Disable("1002");
        Assert.Equal(Json(before.Where(node => node.RouteName != InventoryAppRoute).ToList()), Json(await AppMenuAsync(temporaryAccess: true)));
    }

    /// <summary>App 菜单里库存管理和订货推荐这两项（别的项和这里无关）；在班补上的标「临时」。</summary>
    private async Task<List<string>> InventoryAppRoutesAsync(bool temporaryAccess = true) =>
        (await AppMenuAsync(temporaryAccess))
            .Where(node => node.RouteName is InventoryAppRoute or AppRoute)
            .Select(node => node.Temporary == true ? $"{node.RouteName}（临时）" : node.RouteName)
            .ToList();

    /// <summary>在序列化后的 App 菜单上去掉这一项，别的节点一个字都不碰。</summary>
    private static string WithoutAppEntry(List<AppNavigationMenuDto> menu)
    {
        var nodes = JsonNode.Parse(Json(menu))!.AsArray();
        for (var index = nodes.Count - 1; index >= 0; index--)
        {
            if (nodes[index]![nameof(AppNavigationMenuDto.RouteName)]?.GetValue<string>() == AppRoute)
            {
                nodes.RemoveAt(index);
            }
        }
        return nodes.ToJsonString();
    }
}
