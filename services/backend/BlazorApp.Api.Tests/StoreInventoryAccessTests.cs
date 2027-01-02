using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using BlazorApp.Api.Authorization;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.StoreInventory;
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
/// 谁能看哪家店的库存、能在哪家店入库：正式权限、打卡上班的店员、开关。
/// 除了角色权限表用替身，策略、鉴权处理器、在班判断、分店范围都是真的。时钟停在悉尼 2026-12-07 13:00，1002 启用了库存。
/// </summary>
public sealed class StoreInventoryAccessTests : IDisposable
{
    private readonly TemporaryAccessTestHost _host = new();

    /// <summary>账号的正式权限。</summary>
    private readonly HashSet<string> _permissions = new(StringComparer.OrdinalIgnoreCase);

    public StoreInventoryAccessTests()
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

    // ---- 店员：打卡上班才有，只有那家店 ----

    [Fact]
    public async Task 店员_打卡上班后能看能入库_只有打卡的那家店_下班收回()
    {
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), Denied(await ResolveAsync()));

        // 账号关联了 1002 和 1003，在 1002 上班就只有 1002。
        Enable("1003");
        _host.AddPunch("ClockIn", "09:00");
        var op = (await ResolveAsync()).Data!;
        Assert.Equal([new StoreInventoryStore("1002", "Sydney A", CanReceive: true) { CanCount = true, CanAdjust = true }], op.Stores);
        Assert.False(op.CanManage);
        // 靠打卡放行的看不到按进货价算的金额。
        Assert.False(op.CanSeeCost);

        _host.AddPunch("ClockOut", "12:30");
        Assert.Equal(403, (await ResolveAsync()).StatusCode);
    }

    [Fact]
    public async Task 店员_借调到没关联的店_打卡后也能用()
    {
        _host.Main.Deleteable<UserStore>().Where(row => row.StoreGUID == "s-1002").ExecuteCommand();
        _host.AddPunch("ClockIn", "09:00");

        Assert.Equal(["1002"], (await ResolveAsync()).Data!.Stores.Select(store => store.StoreCode));
    }

    [Fact]
    public async Task 店员_闭店后收回_过了零点收回()
    {
        _host.AddPunch("ClockIn", "09:00");
        _host.AddOrder("POS1", "10:00");
        Assert.True((await ResolveAsync()).Success);

        _host.AddDailyClose("POS1", "12:30");
        Assert.False((await ResolveAsync()).Success);

        // 日结后又开单 = 重新营业；忘了打下班卡，过了零点也收回。
        _host.AddOrder("POS1", "12:45");
        Assert.True((await ResolveAsync()).Success);
        _host.Now = new DateTimeOffset(2026, 12, 7, 13, 5, 0, TimeSpan.Zero);
        Assert.False((await ResolveAsync()).Success);
    }

    [Fact]
    public async Task 店员_打卡的店没启用库存_不给()
    {
        _host.AddPunch("ClockIn", "09:00", storeCode: "1003");

        Assert.False((await ResolveAsync()).Success);
    }

    [Theory]
    // 店员角色以外的账号打了卡也不自动给：店长、仓库都走正式权限。
    [InlineData("StoreManager", false)]
    [InlineData("WarehouseStaff", false)]
    [InlineData("店员", true)]
    public async Task 在班自动可用_只给店员角色(string role, bool expected)
    {
        SetRole(role);
        _host.AddPunch("ClockIn", "09:00");

        Assert.Equal(expected, (await ResolveAsync()).Success);
    }

    [Fact]
    public async Task 在班开关_和临时权限的开关互不影响()
    {
        _host.AddPunch("ClockIn", "09:00");
        _permissions.UnionWith([Permissions.Inventory.View, Permissions.Inventory.Receive]);

        // 关掉在班开关，正式权限照旧。
        Assert.Equal(["1002", "1003"], (await ResolveAsync(onShift: false)).Data!.Stores.Select(store => store.StoreCode));
        _permissions.Clear();
        Assert.False((await ResolveAsync(onShift: false)).Success);
        // 关掉「上班期间临时权限」，库存的照常。
        Assert.True((await ResolveAsync(temporaryAccess: false)).Success);
        Assert.NotEqual(TemporaryAccessService.EnabledConfigurationKey, StoreInventoryOnShiftAccess.EnabledConfigurationKey);
    }

    [Fact]
    public async Task 店员在班_不能改设置_浏览器扩展的令牌不算在店里()
    {
        _host.AddPunch("ClockIn", "09:00");

        Assert.True(await AuthorizeAsync(Permissions.Inventory.View));
        Assert.True(await AuthorizeAsync(Permissions.Inventory.Receive));
        Assert.True(await AuthorizeAsync(Permissions.Inventory.Count));
        Assert.True(await AuthorizeAsync(Permissions.Inventory.Adjust));
        Assert.False(await AuthorizeAsync(Permissions.Inventory.Manage));
        Assert.False(await AuthorizeAsync(Permissions.SalesOrders.View));
        var extension = new Claim("token_use", "browser_extension");
        Assert.False(await AuthorizeAsync(Permissions.Inventory.View, extension));
        Assert.Equal(403, (await ResolveAsync(claims: extension)).StatusCode);
    }

    [Fact]
    public async Task 店员_App里的库存管理_打卡上班后出现并标临时_下班后消失()
    {
        Assert.Empty(await InventoryEntriesAsync());

        _host.AddPunch("ClockIn", "09:00");
        Assert.True(Assert.Single(await InventoryEntriesAsync()).Temporary);
        // 旧版 App 不认识「临时」，不给它。
        Assert.Empty(await InventoryEntriesAsync(temporaryAccess: false));

        _host.AddPunch("ClockOut", "12:30");
        Assert.Empty(await InventoryEntriesAsync());
    }

    // ---- 正式权限 ----

    [Fact]
    public async Task 店长和订货账号_自己所属的分店_没有入库权限的只能看()
    {
        _permissions.Add(Permissions.Inventory.View);
        Assert.Equal(
            [new StoreInventoryStore("1002", "Sydney A", false), new StoreInventoryStore("1003", "Sydney B", false)],
            (await ResolveAsync()).Data!.Stores);

        _permissions.Add(Permissions.Inventory.Receive);
        Assert.All((await ResolveAsync()).Data!.Stores, store => Assert.True(store.CanReceive));
        // 「查看」「入库」两个权限都写明了不显示进货价和金额。
        Assert.False((await ResolveAsync()).Data!.CanSeeCost);

        // 盘点、登记自用损耗各管各的：有入库权限不等于能盘点。正式能盘点或登记的账号看得到金额。
        Assert.All((await ResolveAsync()).Data!.Stores, store => Assert.False(store.CanCount || store.CanAdjust));
        _permissions.Add(Permissions.Inventory.Count);
        Assert.All((await ResolveAsync()).Data!.Stores, store => Assert.True(store.CanCount && !store.CanAdjust));
        Assert.True((await ResolveAsync()).Data!.CanSeeCost);
        _permissions.Add(Permissions.Inventory.Adjust);
        var full = (await ResolveAsync()).Data!;
        Assert.All(full.Stores, store => Assert.True(store.CanCount && store.CanAdjust));
        Assert.True(full.CanSeeCost);

        _host.Main.Updateable<UserStore>().SetColumns(row => row.IsDeleted == true).Where(row => row.UserGUID == "staff").ExecuteCommand();
        Assert.Equal(403, (await ResolveAsync()).StatusCode);
    }

    [Fact]
    public async Task 店员另外授了查看权限_打卡后能盘点_仍然看不到金额()
    {
        _permissions.Add(Permissions.Inventory.View);
        _host.AddPunch("ClockIn", "09:00");

        // 两家店都能看；盘点和登记是打卡得来的，只在上班的那家店。
        var op = (await ResolveAsync()).Data!;
        Assert.Equal([("1002", true, true), ("1003", false, false)], op.Stores.Select(store => (store.StoreCode, store.CanCount, store.CanAdjust)));
        Assert.False(op.CanSeeCost);
    }

    [Fact]
    public async Task 仓库经理看全部分店_能改设置_不能替分店入库和盘点_管理员都可以()
    {
        _permissions.Add(Permissions.Inventory.Manage);
        var manager = (await ResolveAsync()).Data!;
        Assert.True(manager.CanManage);
        Assert.Equal(["1002", "1003", "1004"], manager.Stores.Select(store => store.StoreCode));
        Assert.All(manager.Stores, store => Assert.False(store.CanReceive || store.CanCount || store.CanAdjust));
        Assert.True(manager.CanSeeCost);

        _permissions.Clear();
        var admin = (await ResolveAsync(claims: new Claim(ClaimTypes.Role, Permissions.SuperAdminRoleNames[0]))).Data!;
        Assert.True(admin.CanManage);
        Assert.Equal(3, admin.Stores.Count);
        Assert.All(admin.Stores, store => Assert.True(store.CanReceive && store.CanCount && store.CanAdjust));
    }

    // ---- 接口约束 ----

    [Fact]
    public void 接口标注_整组要能看库存_入库撤销和改设置另外要权限() =>
        AssertPolicies<StoreInventoryController>(new Dictionary<string, string?>
        {
            [nameof(StoreInventoryController.Receive)] = Permissions.Inventory.Receive,
            [nameof(StoreInventoryController.Undo)] = Permissions.Inventory.Receive,
            [nameof(StoreInventoryController.SaveSetting)] = Permissions.Inventory.Manage,
        });

    [Fact]
    public void 接口标注_录数量核对提交作废要能盘点_门槛和预测校验要能管理()
    {
        AssertPolicies<StoreStocktakeController>(new Dictionary<string, string?>
        {
            [nameof(StoreStocktakeController.StartCount)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.Lookup)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.SaveEntries)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.Review)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.SubmitCount)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.VoidCount)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.AddUnclaimed)] = Permissions.Inventory.Count,
            [nameof(StoreStocktakeController.SaveThresholds)] = Permissions.Inventory.Manage,
            [nameof(StoreStocktakeController.GetForecastCheck)] = Permissions.Inventory.Manage,
        });
        AssertPolicies<StoreStockAdjustmentController>(new Dictionary<string, string?>
        {
            [nameof(StoreStockAdjustmentController.CreateAdjustment)] = Permissions.Inventory.Adjust,
            [nameof(StoreStockAdjustmentController.UndoAdjustment)] = Permissions.Inventory.Adjust,
        });
    }

    private static void AssertPolicies<TController>(Dictionary<string, string?> expected)
    {
        Assert.Equal(Permissions.Inventory.View, typeof(TController).GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        Assert.Equal(
            expected,
            typeof(TController)
                .GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
                .Where(method => method.GetCustomAttribute<AuthorizeAttribute>() != null)
                .ToDictionary(method => method.Name, method => method.GetCustomAttribute<AuthorizeAttribute>()!.Policy));
    }

    [Fact]
    public void 返回结构_没有进货价和金额()
    {
        string[] forbidden = ["Price", "Cost", "Amount", "Rate", "Profit", "Margin"];
        var properties = typeof(StockFiguresDto).Assembly.GetTypes()
            .Where(type => type.Namespace == typeof(StockFiguresDto).Namespace && type.IsPublic && type.Name.EndsWith("Dto", StringComparison.Ordinal))
            .SelectMany(type => type.GetProperties().Select(property => $"{type.Name}.{property.Name}"))
            .ToList();

        Assert.NotEmpty(properties);
        Assert.DoesNotContain(properties, name => forbidden.Any(word => name.Contains(word, StringComparison.OrdinalIgnoreCase)));
    }

    [Fact]
    public void 店员在班权限只接在接口鉴权上_不进通知收件人等共用的权限查询()
    {
        // RoleService.UserHasPermissionAsync 被通知收件人、考勤审批人共用，接进去在班店员会收到不该收的通知。
        var apiRoot = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(SourcePath())!, "..", "BlazorApp.Api"));
        var users = Directory.EnumerateFiles(apiRoot, "*.cs", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(apiRoot, path).Replace('\\', '/'))
            .Where(path => !path.StartsWith("bin/") && !path.StartsWith("obj/") && !path.StartsWith("Features/StoreInventory/"))
            .Where(path => File.ReadAllText(Path.Combine(apiRoot, path)).Contains("IStoreInventoryOnShiftAccess", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal);

        Assert.Equal(["Authorization/PermissionAuthorizationHandler.cs", "Program.cs"], users);
    }

    [Fact]
    public async Task 控制器_没权限403_业务失败照原样给状态码_出错500不透露细节()
    {
        _permissions.Add(Permissions.Inventory.View);
        var settings = new Mock<IStoreInventorySettingsService>();
        settings.Setup(service => service.GetStoresAsync(It.IsAny<StoreInventoryOperator>())).ReturnsAsync(new StoreInventoryStoresDto(false, []));
        var stocks = new Mock<IStoreInventoryStockService>();
        stocks
            .Setup(service => service.GetSummaryAsync(It.IsAny<StoreInventoryOperator>(), "1002"))
            .ReturnsAsync(StoreInventoryResult<StockSummaryDto>.Fail(409, StoreInventoryErrorCodes.NotEnabled, "没启用"));
        stocks
            .Setup(service => service.GetSummaryAsync(It.IsAny<StoreInventoryOperator>(), "boom"))
            .ThrowsAsync(new InvalidOperationException("数据库口令"));

        await using var chain = CreateChain();
        var controller = new StoreInventoryController(
            chain.Access, stocks.Object, Mock.Of<IStoreInventoryReceiptQueryService>(), Mock.Of<IStoreInventoryReceiptService>(),
            settings.Object, NullLogger<StoreInventoryController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = chain.HttpContext },
        };

        Assert.IsType<OkObjectResult>(await controller.GetStores());
        var disabled = Assert.IsType<ObjectResult>(await controller.GetStockSummary("1002"));
        Assert.Equal(409, disabled.StatusCode);
        Assert.Contains(StoreInventoryErrorCodes.NotEnabled, disabled.Value!.ToString());
        var failed = Assert.IsType<ObjectResult>(await controller.GetStockSummary("boom"));
        Assert.Equal(500, failed.StatusCode);
        Assert.DoesNotContain("数据库口令", failed.Value!.ToString());

        _permissions.Clear();
        Assert.Equal(403, Assert.IsType<ObjectResult>(await controller.GetStores()).StatusCode);
    }

    // ---- 搭链路 ----

    private sealed class Chain(ServiceProvider provider, HttpContext httpContext, IStoreInventoryAccessService access) : IAsyncDisposable
    {
        public HttpContext HttpContext => httpContext;
        public IStoreInventoryAccessService Access => access;
        public IAuthorizationService Authorization => provider.GetRequiredService<IAuthorizationService>();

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
        return new Chain(
            provider,
            httpContext,
            new StoreInventoryAccessService(_host.MainContext, provider.GetRequiredService<IAuthorizationService>(), accessor));
    }

    private async Task<StoreInventoryResult<StoreInventoryOperator>> ResolveAsync(
        bool onShift = true, bool temporaryAccess = true, params Claim[] claims)
    {
        await using var chain = CreateChain(onShift, temporaryAccess, claims);
        return await chain.Access.ResolveAsync(chain.HttpContext.User);
    }

    /// <summary>真实的菜单接口和鉴权链路，取出 App 菜单里的「库存管理」。</summary>
    private async Task<List<AppNavigationMenuDto>> InventoryEntriesAsync(bool temporaryAccess = true)
    {
        await using var chain = CreateChain();
        var navigation = new NavigationService();
        // 店长没有授过任何临时权限：入口只靠打卡。
        var grants = new Mock<ITemporaryAccessService>();
        grants.Setup(service => service.GetItemsAsync("staff")).ReturnsAsync([]);
        var controller = new NavigationController(
            navigation,
            Mock.Of<IDeviceRegistrationService>(),
            grants.Object,
            new StoreInventoryMenuGate(_host.MainContext, chain.Access, navigation, [], NullLogger<StoreInventoryMenuGate>.Instance),
            NullLogger<NavigationController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = chain.HttpContext },
        };
        return Assert.IsType<List<AppNavigationMenuDto>>(Assert.IsType<OkObjectResult>(await controller.GetAppMenu(temporaryAccess)).Value)
            .Where(node => node.RouteName == StoreInventoryMenuGate.AppRouteName)
            .ToList();
    }

    private async Task<bool> AuthorizeAsync(string permission, params Claim[] claims)
    {
        await using var chain = CreateChain(claims: claims);
        return (await chain.Authorization.AuthorizeAsync(chain.HttpContext.User, null, permission)).Succeeded;
    }

    private void Enable(string storeCode) =>
        _host.Main.Insertable(new StoreStockSetting
        {
            StoreCode = storeCode,
            IsEnabled = true,
            EnabledDate = new DateTime(2026, 12, 1),
            CreatedAtUtc = _host.Now.UtcDateTime,
            UpdatedAtUtc = _host.Now.UtcDateTime,
        }).ExecuteCommand();

    /// <summary>staff 这个账号只有一个角色。</summary>
    private void SetRole(string roleName)
    {
        _host.Main.Deleteable<UserRole>().Where(row => row.UserGUID == "staff").ExecuteCommand();
        _host.Main.Insertable(new Role { RoleGUID = $"role-{roleName}", RoleName = roleName, IsActive = true }).ExecuteCommand();
        _host.Main.Insertable(new UserRole { UserRoleGUID = $"staff-{roleName}", UserGUID = "staff", RoleGUID = $"role-{roleName}" }).ExecuteCommand();
    }

    private static (int, string?) Denied<T>(StoreInventoryResult<T> result) => (result.StatusCode, result.ErrorCode);

    private static string SourcePath([CallerFilePath] string path = "") => path;
}
