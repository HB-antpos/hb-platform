using System.Security.Claims;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>网页后台「分店库存」、员工 App「库存管理」的入口：权限早就发下去了，名下有店启用了才出现；没启用的账号菜单和原来一样。</summary>
public sealed class StoreInventoryMenuGateTests : IDisposable
{
    private static readonly string[] StoreManagerPermissions = [Permissions.Inventory.View, Permissions.StorePacking.Use];

    private readonly StoreInventoryTestDatabase _data = new();
    private readonly Mock<IStoreInventoryAccessService> _access = new();

    public StoreInventoryMenuGateTests() => SetOperator(canManage: false);

    public void Dispose() => _data.Dispose();

    [Fact]
    public async Task 店长_名下的店启用了才有入口_别家店启用不算()
    {
        Assert.Equal(["/packing"], PosAdminPaths(await MenuAsync(StoreManagerPermissions)));

        _data.Enable(storeCode: OtherStoreCode);
        Assert.Equal(["/packing"], PosAdminPaths(await MenuAsync(StoreManagerPermissions)));

        _data.Enable();
        Assert.Equal([StoreInventoryMenuGate.WebPath, "/packing"], PosAdminPaths(await MenuAsync(StoreManagerPermissions)));

        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == false).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        Assert.Equal(["/packing"], PosAdminPaths(await MenuAsync(StoreManagerPermissions)));
    }

    [Fact]
    public async Task 能改设置的账号_一家都没启用时也有入口()
    {
        SetOperator(canManage: true);

        Assert.Contains(StoreInventoryMenuGate.WebPath, PosAdminPaths(await MenuAsync([Permissions.Inventory.Manage])));
        Assert.Contains(StoreInventoryMenuGate.WebPath, PosAdminPaths(await MenuAsync([], Permissions.SuperAdminRoleNames[0])));
    }

    [Fact]
    public async Task 只有库存权限又没启用_整个分组也不留()
    {
        Assert.Empty(await MenuAsync([Permissions.Inventory.View]));

        _data.Enable();
        Assert.Equal([StoreInventoryMenuGate.WebPath], PosAdminPaths(await MenuAsync([Permissions.Inventory.View])));
    }

    [Fact]
    public async Task 去掉入口时不改进程里共用的菜单_其余项原样()
    {
        // 管理员拿到的就是那棵静态菜单；拿它去过滤，再取一次必须还是完整的。
        var admin = User([], Permissions.SuperAdminRoleNames[0]);
        var shared = new NavigationService().BuildMenu(admin);
        var before = Flatten(shared);

        var filtered = await Gate.FilterWebMenuAsync(admin, shared);

        Assert.Equal(before.Where(path => path != StoreInventoryMenuGate.WebPath && path != HiddenEntryPath), Flatten(filtered));
        Assert.Equal(before, Flatten(new NavigationService().BuildMenu(admin)));
    }

    [Fact]
    public async Task 查询失败只少一个入口_菜单照常返回()
    {
        _access.Setup(service => service.ResolveAsync(It.IsAny<ClaimsPrincipal>())).ThrowsAsync(new InvalidOperationException("boom"));

        Assert.Equal(["/packing"], PosAdminPaths(await MenuAsync(StoreManagerPermissions)));
    }

    [Fact]
    public async Task 菜单里本来就没有这一项的账号_不查库()
    {
        Assert.Equal(["/packing"], PosAdminPaths(await MenuAsync([Permissions.StorePacking.Use])));
        _access.Verify(service => service.ResolveAsync(It.IsAny<ClaimsPrincipal>()), Times.Never);
    }

    // ---- 员工 App ----

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task App_店长_名下的店启用了才有入口_其余项原样(bool temporaryAccess)
    {
        Assert.Equal(["packing"], await AppRoutesAsync(temporaryAccess, StoreManagerPermissions));

        _data.Enable(storeCode: OtherStoreCode);
        Assert.Equal(["packing"], await AppRoutesAsync(temporaryAccess, StoreManagerPermissions));

        _data.Enable();
        // 正式权限进来的不标「临时」。
        Assert.Equal(["packing", StoreInventoryMenuGate.AppRouteName], await AppRoutesAsync(temporaryAccess, StoreManagerPermissions));
    }

    [Fact]
    public async Task App_能改设置的账号_一家都没启用时也有入口()
    {
        SetOperator(canManage: true);

        Assert.Equal([StoreInventoryMenuGate.AppRouteName], await AppRoutesAsync(temporaryAccess: true, [Permissions.Inventory.Manage]));
    }

    [Fact]
    public async Task App_查询失败只少一个入口_菜单照常返回()
    {
        _data.Enable();
        _access.Setup(service => service.ResolveAsync(It.IsAny<ClaimsPrincipal>())).ThrowsAsync(new InvalidOperationException("boom"));

        Assert.Equal(["packing"], await AppRoutesAsync(temporaryAccess: true, StoreManagerPermissions));
        Assert.Equal(["packing"], await AppRoutesAsync(temporaryAccess: true, [Permissions.StorePacking.Use]));
    }

    [Fact]
    public async Task App_旧版不补临时入口_也不多查库()
    {
        // 没有正式权限、但解析得出范围：就是在班的店员。
        _data.Enable();

        Assert.Equal(["packing"], await AppRoutesAsync(temporaryAccess: false, [Permissions.StorePacking.Use]));
        _access.Verify(service => service.ResolveAsync(It.IsAny<ClaimsPrincipal>()), Times.Never);
        Assert.Equal(
            ["packing", $"{StoreInventoryMenuGate.AppRouteName}（临时）"],
            await AppRoutesAsync(temporaryAccess: true, [Permissions.StorePacking.Use]));
    }

    private StoreInventoryMenuGate Gate =>
        new(_data.Context, _access.Object, new NavigationService(), [HiddenEntry()], NullLogger<StoreInventoryMenuGate>.Instance);

    /// <summary>
    /// 挂在同一个闸门上的另一个入口（订货推荐，它自己的测试在 StoreReorderAccessTests）。
    /// 这里的场景它都不该出现：下面断言的菜单就是没有它时的样子。
    /// </summary>
    private const string HiddenEntryPath = "/pos-admin/store-reorder";

    private static IStoreGatedMenuEntry HiddenEntry()
    {
        var entry = new Mock<IStoreGatedMenuEntry>();
        entry.SetupGet(item => item.WebPath).Returns(HiddenEntryPath);
        entry.SetupGet(item => item.AppRouteName).Returns("store-reorder");
        entry.Setup(item => item.IsVisibleAsync(It.IsAny<ClaimsPrincipal>())).ReturnsAsync(false);
        return entry.Object;
    }

    private void SetOperator(bool canManage) =>
        _access
            .Setup(service => service.ResolveAsync(It.IsAny<ClaimsPrincipal>()))
            .ReturnsAsync(StoreInventoryResult<StoreInventoryOperator>.Ok(Operator() with { CanManage = canManage }));

    /// <summary>真实的菜单服务和控制器，走一遍 GET api/navigation/menu。</summary>
    private async Task<List<NavigationMenuDto>> MenuAsync(string[] permissions, string role = "StoreManager") =>
        Assert.IsType<List<NavigationMenuDto>>(Assert.IsType<OkObjectResult>(await Controller(permissions, role).GetMenu()).Value);

    /// <summary>真实的菜单服务和控制器，走一遍 GET api/navigation/app-menu；工资单任何账号都有，和这里无关，去掉。</summary>
    private async Task<List<string>> AppRoutesAsync(bool temporaryAccess, string[] permissions) =>
        Assert.IsType<List<AppNavigationMenuDto>>(
                Assert.IsType<OkObjectResult>(await Controller(permissions, "StoreManager").GetAppMenu(temporaryAccess)).Value)
            .Where(node => node.Permission != null)
            .Select(node => node.Temporary == true ? $"{node.RouteName}（临时）" : node.RouteName)
            .ToList();

    private NavigationController Controller(string[] permissions, string role) =>
        new(
            new NavigationService(),
            Mock.Of<IDeviceRegistrationService>(),
            Mock.Of<ITemporaryAccessService>(),
            Gate,
            NullLogger<NavigationController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = User(permissions, role) } },
        };

    private static ClaimsPrincipal User(string[] permissions, string role) =>
        new(new ClaimsIdentity(
            [new Claim(ClaimTypes.Role, role), .. permissions.Select(permission => new Claim("permission", permission))], "test"));

    private static IEnumerable<string> PosAdminPaths(List<NavigationMenuDto> menu) =>
        menu.Single(node => node.Path == "/pos-admin").Children!.Select(node => node.Path);

    private static List<string> Flatten(IEnumerable<NavigationMenuDto> nodes) =>
        nodes.SelectMany(node => new[] { node.Path }.Concat(Flatten(node.Children ?? []))).ToList();
}
