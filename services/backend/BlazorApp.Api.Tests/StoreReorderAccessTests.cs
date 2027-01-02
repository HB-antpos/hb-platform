using System.Reflection;
using System.Security.Claims;
using BlazorApp.Api.Authorization;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 谁能看哪家店的订货推荐、能不能看进货价，「订货推荐」入口什么时候该出现。
/// 除了角色权限表用替身，策略、鉴权处理器、在班判断、分店范围、菜单都是真的。
/// 时钟停在悉尼 2026-12-07 13:00；账号 staff 关联 1002、1003 两家店，1002 启用了库存。
/// 菜单里的那一项由网页后台、员工 App 各自的改动登记（连同各自的页面），所以是分部类：
/// 它们各加一个分部文件，测自己菜单里那一项；这里测的是闸门问的那个判断。
/// 网页后台的那一项见 StoreReorderWebMenuTests.cs，员工 App 的那一项见 StoreReorderAppMenuTests.cs。
/// </summary>
public sealed partial class StoreReorderAccessTests : IDisposable
{
    private const string WebPath = StoreReorderMenuEntry.WebMenuPath;
    private const string AppRoute = StoreReorderMenuEntry.AppMenuRouteName;

    private readonly TemporaryAccessTestHost _host = new();

    /// <summary>账号的正式权限。</summary>
    private readonly HashSet<string> _permissions = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>账号的角色：数据库里（在班判断看它）和登录声明里（菜单看它）是同一个。</summary>
    private string _role = string.Empty;

    /// <summary>另外授给这个账号的「上班期间临时权限」；默认没有。</summary>
    private readonly List<TemporaryAccessItemDto> _temporaryGrants = [];

    public StoreReorderAccessTests()
    {
        _host.Main.CodeFirst.InitTables<StoreStockSetting>();
        _host.Main.Insertable(new Store
        {
            StoreGUID = "s-1004", StoreCode = "1004", StoreName = "Sydney C", TimeZoneId = "Australia/Sydney", IsActive = true,
        }).ExecuteCommand();
        Enable("1002");
        SetRole("StoreStaff");
    }

    public void Dispose() => _host.Dispose();

    // ---- 店员：打卡上班才有，只有那家店，看不到进货价 ----

    [Fact]
    public async Task 店员_打卡上班后能看订货推荐_只有打卡的那家店_看不到进货价_下班收回()
    {
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), Denied(await ResolveAsync()));

        // 账号关联了 1002 和 1003，在 1002 上班就只有 1002。
        Enable("1003");
        _host.AddPunch("ClockIn", "09:00");
        var op = (await ResolveAsync()).Data!;
        Assert.Equal([new StoreInventoryStore("1002", "Sydney A", CanReceive: false)], op.Inventory.Stores);
        Assert.Equal((false, false, "staff", "Staff One"), (op.CanManage, op.CanSeeCost, op.UserGuid, op.Name));

        _host.AddPunch("ClockOut", "12:30");
        Assert.Equal(403, (await ResolveAsync()).StatusCode);
    }

    [Fact]
    public async Task 店员在班_能调订货推荐的接口_不能改参数_浏览器扩展的令牌不算在店里()
    {
        Assert.False(await AuthorizeAsync(Permissions.Inventory.Reorder));

        _host.AddPunch("ClockIn", "09:00");
        Assert.True(await AuthorizeAsync(Permissions.Inventory.Reorder));
        Assert.False(await AuthorizeAsync(Permissions.Inventory.Manage));
        var extension = new Claim("token_use", "browser_extension");
        Assert.False(await AuthorizeAsync(Permissions.Inventory.Reorder, extension));
        Assert.Equal(403, (await ResolveAsync(claims: extension)).StatusCode);
        // 关掉在班开关：没有正式权限的店员进不来；关掉「上班期间临时权限」不影响。
        Assert.False((await ResolveAsync(onShift: false)).Success);
        Assert.True((await ResolveAsync(temporaryAccess: false)).Success);
    }

    [Fact]
    public async Task 店员_打卡的店没启用库存_不给()
    {
        _host.AddPunch("ClockIn", "09:00", storeCode: "1003");

        Assert.False((await ResolveAsync()).Success);
        Assert.False(await AuthorizeAsync(Permissions.Inventory.Reorder));
    }

    [Theory]
    // 店员角色以外的账号打了卡也不自动给：店长、订货账号走正式权限。
    [InlineData("StoreManager", false)]
    [InlineData("Order", false)]
    [InlineData("店员", true)]
    public async Task 在班自动可用_只给店员角色(string role, bool expected)
    {
        SetRole(role);
        _host.AddPunch("ClockIn", "09:00");

        Assert.Equal(expected, (await ResolveAsync()).Success);
    }

    // ---- 正式权限 ----

    [Fact]
    public async Task 店长和订货账号_自己所属的分店_能看进货价_不用另外有库存的权限()
    {
        _permissions.Add(Permissions.Inventory.Reorder);
        var op = (await ResolveAsync()).Data!;
        Assert.Equal(["1002", "1003"], op.Inventory.Stores.Select(store => store.StoreCode));
        Assert.Equal((false, true), (op.CanManage, op.CanSeeCost));
        // 订货推荐不涉及入库。
        Assert.All(op.Inventory.Stores, store => Assert.False(store.CanReceive));

        // 有正式权限的人打了卡，还是按正式权限算：两家店都在，看得到进货价。
        _host.AddPunch("ClockIn", "09:00");
        op = (await ResolveAsync()).Data!;
        Assert.Equal((2, true), (op.Inventory.Stores.Count, op.CanSeeCost));

        _host.Main.Updateable<UserStore>().SetColumns(row => row.IsDeleted == true).Where(row => row.UserGUID == "staff").ExecuteCommand();
        _host.AddPunch("ClockOut", "12:30");
        Assert.Equal(403, (await ResolveAsync()).StatusCode);
    }

    [Fact]
    public async Task 总部_能改库存设置的看全部分店_能改订货参数_管理员也是()
    {
        _permissions.Add(Permissions.Inventory.Manage);
        var manager = (await ResolveAsync()).Data!;
        Assert.Equal((true, true), (manager.CanManage, manager.CanSeeCost));
        Assert.Equal(["1002", "1003", "1004"], manager.Inventory.Stores.Select(store => store.StoreCode));

        _permissions.Clear();
        var admin = (await ResolveAsync(claims: new Claim(ClaimTypes.Role, Permissions.SuperAdminRoleNames[0]))).Data!;
        Assert.Equal((true, true, 3), (admin.CanManage, admin.CanSeeCost, admin.Inventory.Stores.Count));
    }

    [Fact]
    public void 权限_能改库存设置的自动具备_店员靠在班_默认给店长和订货账号()
    {
        Assert.Contains(Permissions.Inventory.Manage, Permissions.GetPermissionAliases()[Permissions.Inventory.Reorder]);
        Assert.True(StoreInventoryOnShiftAccess.IsOnShiftPermission(Permissions.Inventory.Reorder));
        foreach (var roleName in new[] { "StoreManager", "店长", "Order", "订货员" })
        {
            var template = Assert.Single(PermissionSeedData.RolePermissionTemplates, item => item.RoleName == roleName);
            Assert.Contains(Permissions.Inventory.Reorder, template.PermissionCodes);
        }
        // 别的角色模板里没有：店员靠打卡上班，总部靠「管理分店库存」。
        Assert.All(
            PermissionSeedData.RolePermissionTemplates.Where(item => item.RoleName is not ("StoreManager" or "店长" or "Order" or "订货员")),
            template => Assert.DoesNotContain(Permissions.Inventory.Reorder, template.PermissionCodes));
    }

    // ---- 入口：跟着分店启用库存走 ----

    [Fact]
    public async Task 入口_店长和订货账号_名下的店启用了库存才有_关掉分店开关就消失()
    {
        SetRole("StoreManager");
        _permissions.Add(Permissions.Inventory.Reorder);
        Assert.True(await EntryVisibleAsync());

        // 回退 = 关掉分店开关：入口跟着消失。
        Disable("1002");
        Assert.False(await EntryVisibleAsync());

        // 别人的店启用了不算。
        Enable("1004");
        Assert.False(await EntryVisibleAsync());

        Enable("1003");
        Assert.True(await EntryVisibleAsync());
    }

    [Fact]
    public async Task 入口_店员_打卡上班后才有_下班后消失()
    {
        Assert.False(await EntryVisibleAsync());

        _host.AddPunch("ClockIn", "09:00");
        Assert.True(await EntryVisibleAsync());

        _host.AddPunch("ClockOut", "12:30");
        Assert.False(await EntryVisibleAsync());
    }

    [Fact]
    public async Task 入口_总部账号_有一家店启用了库存才有_不管是不是自己名下的店()
    {
        SetRole("StoreManager");
        _permissions.Add(Permissions.Inventory.Manage);
        Assert.True(await EntryVisibleAsync());

        // 一家店都没启用：订货推荐在这之前什么都算不出来，不出现。
        Disable("1002");
        Assert.False(await EntryVisibleAsync());

        // 总部看的是全部分店：不在自己名下的店启用了也算。
        Enable("1004");
        Assert.True(await EntryVisibleAsync());
    }

    [Fact]
    public async Task 入口_总部账号_只剩停业的店还开着库存_不出现_和接口给的分店范围一致()
    {
        SetRole("WarehouseManager");
        _permissions.Add(Permissions.Inventory.Manage);
        Assert.True(await EntryVisibleAsync());

        // 唯一启用了库存的店停业了：接口给的分店里已经没有它，入口出来了点进去也是一家店都没有，所以不出现。
        _host.Main.Updateable<Store>().SetColumns(store => store.IsActive == false).Where(store => store.StoreCode == "1002").ExecuteCommand();
        var stores = (await ResolveAsync(claims: AccountClaims())).Data!.Inventory.Stores;
        Assert.DoesNotContain(stores, store => store.StoreCode == "1002");
        Assert.False(await EntryVisibleAsync());
        Assert.DoesNotContain(WebPath, await AllWebPathsAsync());
        Assert.DoesNotContain(AppRoute, await AllAppRoutesAsync());

        // 另一家营业中的店启用了就有。
        Enable("1004");
        Assert.True(await EntryVisibleAsync());
        Assert.Contains(WebPath, await AllWebPathsAsync());
        Assert.Contains(AppRoute, await AllAppRoutesAsync());
    }

    [Theory]
    // 一家店都没启用库存时，谁的菜单里都没有订货推荐：管理员、总部、店长、订货账号、在班的店员。
    [InlineData("Admin", null)]
    [InlineData("WarehouseManager", Permissions.Inventory.Manage)]
    [InlineData("StoreManager", Permissions.Inventory.Reorder)]
    [InlineData("Order", Permissions.Inventory.Reorder)]
    [InlineData("StoreStaff", null)]
    public async Task 一家店都没启用库存_谁的菜单里都没有订货推荐(string role, string? permission)
    {
        Disable("1002");
        SetRole(role == "Admin" ? Permissions.SuperAdminRoleNames[0] : role);
        if (permission != null)
        {
            _permissions.Add(permission);
        }
        _host.AddPunch("ClockIn", "09:00");

        Assert.False(await EntryVisibleAsync());
        Assert.DoesNotContain(WebPath, await AllWebPathsAsync());
        Assert.DoesNotContain(await AllAppRoutesAsync(), route => route.StartsWith(AppRoute, StringComparison.Ordinal));
    }

    // ---- 接口约束 ----

    [Fact]
    public void 接口标注_整组要订货推荐的权限_改参数门槛排除和最小订货量另外要总部的权限()
    {
        Assert.Equal(Permissions.Inventory.Reorder, typeof(StoreReorderController).GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        var policies = typeof(StoreReorderController)
            .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Where(method => method.GetCustomAttribute<AuthorizeAttribute>() != null)
            .ToDictionary(method => method.Name, method => method.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        Assert.Equal(
            new Dictionary<string, string?>
            {
                [nameof(StoreReorderController.SaveSetting)] = Permissions.Inventory.Manage,
                [nameof(StoreReorderController.SaveThresholds)] = Permissions.Inventory.Manage,
                [nameof(StoreReorderController.AddExclusion)] = Permissions.Inventory.Manage,
                [nameof(StoreReorderController.GetInner)] = Permissions.Inventory.Manage,
                [nameof(StoreReorderController.SaveInner)] = Permissions.Inventory.Manage,
                [nameof(StoreReorderController.GetInnerMismatches)] = Permissions.Inventory.Manage,
            },
            policies);
        // 没有允许匿名的接口。
        Assert.DoesNotContain(
            typeof(StoreReorderController).GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly),
            method => method.GetCustomAttribute<AllowAnonymousAttribute>() != null);
    }

    [Fact]
    public async Task 控制器_没权限403_业务失败照原样给状态码_出错500不透露细节()
    {
        _permissions.Add(Permissions.Inventory.Reorder);
        var queries = new Mock<IStoreReorderQueryService>();
        queries.Setup(service => service.GetStoresAsync(It.IsAny<StoreReorderOperator>())).ReturnsAsync(new ReorderStoresDto(false, true, []));
        queries
            .Setup(service => service.GetOverviewAsync(It.IsAny<StoreReorderOperator>(), "1002"))
            .ReturnsAsync(StoreInventoryResult<ReorderOverviewDto>.Fail(409, StoreInventoryErrorCodes.NotEnabled, "没启用"));
        queries
            .Setup(service => service.GetOverviewAsync(It.IsAny<StoreReorderOperator>(), "boom"))
            .ThrowsAsync(new InvalidOperationException("数据库口令"));

        await using var chain = CreateChain();
        var controller = new StoreReorderController(
            chain.Access, queries.Object, Mock.Of<IStoreReorderCommandService>(), NullLogger<StoreReorderController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = chain.HttpContext },
        };

        Assert.IsType<OkObjectResult>(await controller.GetStores());
        var disabled = Assert.IsType<ObjectResult>(await controller.GetOverview("1002"));
        Assert.Equal(409, disabled.StatusCode);
        Assert.Contains(StoreInventoryErrorCodes.NotEnabled, disabled.Value!.ToString());
        var failed = Assert.IsType<ObjectResult>(await controller.GetOverview("boom"));
        Assert.Equal(500, failed.StatusCode);
        Assert.DoesNotContain("数据库口令", failed.Value!.ToString());

        _permissions.Clear();
        Assert.Equal(403, Assert.IsType<ObjectResult>(await controller.GetStores()).StatusCode);
    }

    [Fact]
    public async Task 控制器_重新计算不跟着请求取消_网关先断开了也接着算完_出错照样按服务器出错处理()
    {
        _permissions.Add(Permissions.Inventory.Reorder);
        var commands = new Mock<IStoreReorderCommandService>();
        // 只认「不会被取消」的信号：把请求的取消信号传下去的话，这里对不上，下面的断言会失败。
        commands
            .Setup(service => service.RefreshAsync(
                It.IsAny<StoreReorderOperator>(), "1002", It.Is<CancellationToken>(token => !token.CanBeCanceled)))
            .ReturnsAsync(StoreInventoryResult<ReorderOverviewDto>.Fail(409, StoreReorderErrorCodes.JustRefreshed, "刚算过"));
        commands
            .Setup(service => service.RefreshAsync(It.IsAny<StoreReorderOperator>(), "boom", It.IsAny<CancellationToken>()))
            .ThrowsAsync(new InvalidOperationException("算到一半出错"));
        var queries = new Mock<IStoreReorderQueryService>();
        queries
            .Setup(service => service.GetInnerAsync(It.IsAny<StoreReorderOperator>(), "P1", It.IsAny<CancellationToken>()))
            .ThrowsAsync(new OperationCanceledException());

        await using var chain = CreateChain();
        // 算得久，网关等不及先断开了：请求的取消信号已经亮了。
        chain.HttpContext.RequestAborted = new CancellationToken(canceled: true);
        var controller = new StoreReorderController(
            chain.Access, queries.Object, commands.Object, NullLogger<StoreReorderController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = chain.HttpContext },
        };

        // 重新计算照常走完，拿到的是业务结果（页面上说的「还在算」才是真的）。
        var refreshed = Assert.IsType<ObjectResult>(await controller.Refresh(new ReorderStoreRequest { StoreCode = "1002" }));
        Assert.Equal(409, refreshed.StatusCode);
        Assert.Contains(StoreReorderErrorCodes.JustRefreshed, refreshed.Value!.ToString());
        // 断开之后算出错：不是「客户端自己走了」，照样按服务器出错处理，进错误日志。
        var failed = Assert.IsType<ObjectResult>(await controller.Refresh(new ReorderStoreRequest { StoreCode = "boom" }));
        Assert.Equal(500, failed.StatusCode);
        // 查询仍然跟着请求取消：客户端走了不算出错。
        Assert.IsType<EmptyResult>(await controller.GetInner("P1", chain.HttpContext.RequestAborted));
    }

    // ---- 搭链路 ----

    private sealed class Chain(ServiceProvider provider, HttpContext httpContext, HttpContextAccessor accessor, SqlSugarContext context)
        : IAsyncDisposable
    {
        public HttpContext HttpContext => httpContext;
        public IAuthorizationService Authorization => provider.GetRequiredService<IAuthorizationService>();
        public IStoreReorderAccessService Access => new StoreReorderAccessService(context, Authorization, accessor);
        public IStoreInventoryAccessService InventoryAccess => new StoreInventoryAccessService(context, Authorization, accessor);

        public ValueTask DisposeAsync() => provider.DisposeAsync();
    }

    /// <summary>一次请求：自己的 HttpContext，鉴权处理器放行时把打卡的店记在里面。</summary>
    private Chain CreateChain(bool onShift = true, bool temporaryAccess = true, params Claim[] claims)
    {
        var httpContext = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, "staff"), new Claim("userId", "staff"), new Claim("fullName", "Staff One"), .. claims],
                "test")),
        };
        var accessor = new HttpContextAccessor { HttpContext = httpContext };
        var roleService = new Mock<IRoleService>();
        roleService
            .Setup(service => service.UserHasPermissionAsync("staff", It.IsAny<string>()))
            .ReturnsAsync((string _, string permission) => ApiResponse<bool>.OK(_permissions.Contains(permission)));
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [StoreInventoryOnShiftAccess.EnabledConfigurationKey] = onShift ? null : "false",
                [TemporaryAccessService.EnabledConfigurationKey] = temporaryAccess ? null : "false",
            })
            .Build();
        var provider = new ServiceCollection()
            .AddLogging()
            .AddMemoryCache()
            .AddAuthorization()
            .AddSingleton<IAuthorizationPolicyProvider, PermissionPolicyProvider>()
            .AddSingleton<IAuthorizationHandler, PermissionAuthorizationHandler>()
            .AddSingleton(Options.Create(new AppUpdatePolicyOptions()))
            .AddSingleton(roleService.Object)
            .AddSingleton<IStoreInventoryOnShiftAccess>(
                new StoreInventoryOnShiftAccess(_host.MainContext, _host.ClosingReader(), accessor, configuration, _host.TimeProvider))
            .BuildServiceProvider();
        return new Chain(provider, httpContext, accessor, _host.MainContext);
    }

    private async Task<StoreInventoryResult<StoreReorderOperator>> ResolveAsync(
        bool onShift = true, bool temporaryAccess = true, params Claim[] claims)
    {
        await using var chain = CreateChain(onShift, temporaryAccess, claims);
        return await chain.Access.ResolveAsync(chain.HttpContext.User);
    }

    private async Task<bool> AuthorizeAsync(string permission, params Claim[] claims)
    {
        await using var chain = CreateChain(claims: claims);
        return (await chain.Authorization.AuthorizeAsync(chain.HttpContext.User, null, permission)).Succeeded;
    }

    /// <summary>登录时带上的角色和权限声明：菜单按它们出项。</summary>
    private Claim[] AccountClaims() =>
        [new Claim(ClaimTypes.Role, _role), .. _permissions.Select(permission => new Claim("permission", permission))];

    /// <summary>入口现在该不该出现：菜单闸门问的就是这个方法。</summary>
    private async Task<bool> EntryVisibleAsync()
    {
        await using var chain = CreateChain(claims: AccountClaims());
        return await new StoreReorderMenuEntry(_host.MainContext, chain.Access, NullLogger<StoreReorderMenuEntry>.Instance)
            .IsVisibleAsync(chain.HttpContext.User);
    }

    /// <summary>真实的菜单服务、闸门和鉴权链路，走一遍 GET api/navigation/menu。</summary>
    private async Task<List<NavigationMenuDto>> WebMenuAsync(bool withEntry = true)
    {
        await using var chain = CreateChain(claims: AccountClaims());
        return Assert.IsType<List<NavigationMenuDto>>(Assert.IsType<OkObjectResult>(await Controller(chain, withEntry).GetMenu()).Value);
    }

    private async Task<List<string>> AllWebPathsAsync() => Flatten(await WebMenuAsync());

    /// <summary>走一遍 GET api/navigation/app-menu。</summary>
    private async Task<List<AppNavigationMenuDto>> AppMenuAsync(bool temporaryAccess, bool withEntry = true)
    {
        await using var chain = CreateChain(claims: AccountClaims());
        return Assert.IsType<List<AppNavigationMenuDto>>(
            Assert.IsType<OkObjectResult>(await Controller(chain, withEntry).GetAppMenu(temporaryAccess)).Value);
    }

    private async Task<List<string>> AllAppRoutesAsync() =>
        (await AppMenuAsync(temporaryAccess: true)).Select(node => node.RouteName).ToList();

    /// <param name="withEntry">false = 闸门不认识订货推荐这个入口（这个功能之前的样子），用来对比。</param>
    private NavigationController Controller(Chain chain, bool withEntry = true)
    {
        var navigation = new NavigationService();
        // 默认没有授过任何临时权限：入口只靠正式权限和打卡。
        var grants = new Mock<ITemporaryAccessService>();
        grants.Setup(service => service.GetItemsAsync("staff")).ReturnsAsync(_temporaryGrants);
        IStoreGatedMenuEntry[] entries = withEntry
            ? [new StoreReorderMenuEntry(_host.MainContext, chain.Access, NullLogger<StoreReorderMenuEntry>.Instance)]
            : [];
        return new NavigationController(
            navigation,
            Mock.Of<IDeviceRegistrationService>(),
            grants.Object,
            new StoreInventoryMenuGate(_host.MainContext, chain.InventoryAccess, navigation, entries, NullLogger<StoreInventoryMenuGate>.Instance),
            NullLogger<NavigationController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = chain.HttpContext },
        };
    }

    private void Enable(string storeCode)
    {
        _host.Main.Deleteable<StoreStockSetting>().Where(row => row.StoreCode == storeCode).ExecuteCommand();
        _host.Main.Insertable(new StoreStockSetting
        {
            StoreCode = storeCode,
            IsEnabled = true,
            EnabledDate = new DateTime(2026, 12, 1),
            CreatedAtUtc = _host.Now.UtcDateTime,
            UpdatedAtUtc = _host.Now.UtcDateTime,
        }).ExecuteCommand();
    }

    /// <summary>关掉一家店的库存开关（设置那一行还在）。</summary>
    private void Disable(string storeCode) =>
        _host.Main.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == false).Where(row => row.StoreCode == storeCode).ExecuteCommand();

    /// <summary>staff 这个账号只有一个角色。</summary>
    private void SetRole(string roleName)
    {
        _role = roleName;
        _host.Main.Deleteable<UserRole>().Where(row => row.UserGUID == "staff").ExecuteCommand();
        var roleGuid = _host.Main.Queryable<Role>().Where(row => row.RoleName == roleName).Select(row => row.RoleGUID).First();
        if (roleGuid == null)
        {
            roleGuid = $"role-{roleName}";
            _host.Main.Insertable(new Role { RoleGUID = roleGuid, RoleName = roleName, IsActive = true }).ExecuteCommand();
        }
        _host.Main.Insertable(new UserRole { UserRoleGUID = $"staff-{roleName}", UserGUID = "staff", RoleGUID = roleGuid }).ExecuteCommand();
    }

    private static (int, string?) Denied<T>(StoreInventoryResult<T> result) => (result.StatusCode, result.ErrorCode);

    private static string Json<T>(T value) => System.Text.Json.JsonSerializer.Serialize(value);

    private static List<string> Flatten(IEnumerable<NavigationMenuDto> nodes) =>
        nodes.SelectMany(node => new[] { node.Path }.Concat(Flatten(node.Children ?? []))).ToList();
}
