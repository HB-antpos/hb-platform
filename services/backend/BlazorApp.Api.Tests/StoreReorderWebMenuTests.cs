using System.Text.Json.Nodes;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 网页后台菜单里的「供应商订货推荐」：NavigationService 里登记的那一项，过了闸门之后谁看得到。
/// 链路和 <see cref="StoreReorderAccessTests"/> 其余部分是同一套（真实的菜单服务、闸门、鉴权），走的是 GET api/navigation/menu。
/// </summary>
public sealed partial class StoreReorderAccessTests
{
    private const string PosAdminGroup = "/pos-admin";

    [Fact]
    public async Task 网页后台_店长_名下的店启用了库存才有这一项_关掉分店开关就消失()
    {
        SetRole("StoreManager");
        // 店长默认同时有分店库存的查看权限和订货推荐的权限。
        _permissions.UnionWith([Permissions.Inventory.View, Permissions.Inventory.Reorder]);
        Assert.Equal([StoreInventoryMenuGate.WebPath, WebPath], await PosAdminPathsAsync());

        // 回退 = 关掉分店开关：两项都跟着消失，菜单和没有这两个功能时一样。
        Disable("1002");
        Assert.Empty(await WebMenuAsync());

        // 别人的店启用了不算。
        Enable("1004");
        Assert.Empty(await WebMenuAsync());

        Enable("1003");
        Assert.Equal([StoreInventoryMenuGate.WebPath, WebPath], await PosAdminPathsAsync());
    }

    [Fact]
    public async Task 网页后台_总部账号_有一家店启用了库存才有_都没启用时分店库存还在()
    {
        SetRole("WarehouseManager");
        _permissions.Add(Permissions.Inventory.Manage);
        Assert.Equal([StoreInventoryMenuGate.WebPath, WebPath], await PosAdminPathsAsync());

        // 一家店都没启用：「分店库存」还在（要靠它去启用第一家店），订货推荐在这之前什么都算不出来，不出现。
        Disable("1002");
        Assert.Equal([StoreInventoryMenuGate.WebPath], await PosAdminPathsAsync());

        // 总部看的是全部分店：不在自己名下的店启用了也算。
        Enable("1004");
        Assert.Equal([StoreInventoryMenuGate.WebPath, WebPath], await PosAdminPathsAsync());
    }

    [Fact]
    public async Task 网页后台_只有订货推荐权限的账号也拿得到菜单_里面只有这一项_没启用时整份菜单是空的()
    {
        SetRole("Buyer");
        _permissions.Add(Permissions.Inventory.Reorder);

        var group = Assert.Single(await WebMenuAsync());
        Assert.Equal(PosAdminGroup, group.Path);
        var node = Assert.Single(group.Children!);
        Assert.Equal(
            (WebPath, "menu.storeReorder", "ShoppingCartOutlined", Permissions.Inventory.Reorder),
            (node.Path, node.TitleKey, node.Icon, node.Permission));

        // 这个功能之前，这种账号拿到的就是一份空菜单。
        Disable("1002");
        Assert.Empty(await WebMenuAsync());
    }

    [Fact]
    public async Task 网页后台_纯订货员账号和在班的店员_没有这一项()
    {
        // 订货员在网页上只用订货前台，后台菜单一直是空的，和有没有订货推荐的权限无关。
        SetRole("Order");
        _permissions.UnionWith([Permissions.Inventory.View, Permissions.Inventory.Reorder]);
        Assert.Empty(await WebMenuAsync());

        // 店员打卡上班后的入口只补在员工 App 里，网页后台不补。
        _permissions.Clear();
        SetRole("StoreStaff");
        _host.AddPunch("ClockIn", "09:00");
        Assert.True(await EntryVisibleAsync());
        Assert.Empty(await WebMenuAsync());
    }

    [Theory]
    // 一家店都没启用库存时，网页后台的菜单和没有这个功能时一样：只少这一项，别的一项不动。
    [InlineData("Admin", null)]
    [InlineData("WarehouseManager", Permissions.Inventory.Manage)]
    [InlineData("StoreManager", Permissions.Inventory.Reorder)]
    [InlineData("Order", Permissions.Inventory.Reorder)]
    [InlineData("StoreStaff", null)]
    public async Task 网页后台_一家店都没启用库存_菜单只少这一项_别的一项不动(string role, string? permission)
    {
        Disable("1002");
        SetRole(role == "Admin" ? Permissions.SuperAdminRoleNames[0] : role);
        if (permission != null)
        {
            _permissions.Add(permission);
        }
        _host.AddPunch("ClockIn", "09:00");

        // 不认识这一项的闸门给出的菜单里，这一项原样留着（它只看权限）：把它去掉，就是这个功能之前的菜单。
        var before = WithoutEntry(await WebMenuAsync(withEntry: false));
        var now = JsonNode.Parse(Json(await WebMenuAsync()))!;

        Assert.Equal(before.ToJsonString(), now.ToJsonString());
        Assert.DoesNotContain(WebPath, now.ToJsonString());
    }

    /// <summary>「/pos-admin」分组下面的几项；整个分组都没有时是空的。</summary>
    private async Task<List<string>> PosAdminPathsAsync() =>
        (await WebMenuAsync()).SingleOrDefault(node => node.Path == PosAdminGroup)?.Children?.Select(node => node.Path).ToList() ?? [];

    /// <summary>在序列化后的菜单上去掉这一项；所在分组只剩它一项时，分组也去掉。别的节点一个字都不碰。</summary>
    private static JsonArray WithoutEntry(List<NavigationMenuDto> menu)
    {
        var nodes = JsonNode.Parse(Json(menu))!.AsArray();
        Remove(nodes);
        return nodes;

        static void Remove(JsonArray nodes)
        {
            for (var index = nodes.Count - 1; index >= 0; index--)
            {
                var node = nodes[index]!.AsObject();
                if (node[nameof(NavigationMenuDto.Path)]?.GetValue<string>() == WebPath)
                {
                    nodes.RemoveAt(index);
                    continue;
                }
                if (node[nameof(NavigationMenuDto.Children)] is JsonArray { Count: > 0 } children)
                {
                    Remove(children);
                    if (children.Count == 0)
                    {
                        nodes.RemoveAt(index);
                    }
                }
            }
        }
    }
}
