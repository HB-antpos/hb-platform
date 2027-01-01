using System.Runtime.CompilerServices;
using System.Security.Claims;
using AutoMapper;
using BlazorApp.Api.Authorization;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.ProductInsights;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreOrders.ProductHistory.Infrastructure;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.React.OfflineCatalog;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>临时权限接进鉴权、App 菜单、价格更新、扫码查询和离线目录后的行为，以及不该接进去的地方。</summary>
public sealed class TemporaryAccessIntegrationPointTests : IDisposable
{
    private readonly TemporaryAccessTestHost _host = new();
    private readonly Mock<ITemporaryAccessService> _temporaryAccess = new(MockBehavior.Strict);

    [Theory]
    [InlineData(false, true, true)]
    [InlineData(false, false, false)]
    // 正式权限通过时不再查临时权限。
    [InlineData(true, null, true)]
    public async Task 鉴权_正式权限没通过才看临时权限(bool hasPermission, bool? temporary, bool expected)
    {
        if (temporary.HasValue)
        {
            _temporaryAccess
                .Setup(service => service.TryAuthorizeRequestAsync("staff", Permissions.StorePacking.Use))
                .ReturnsAsync(temporary.Value);
        }

        Assert.Equal(expected, await AuthorizeAsync(Permissions.StorePacking.Use, hasPermission));
    }

    [Fact]
    public async Task 鉴权_清单外的权限码_扫码查询权限码_订货助手令牌_都不查临时权限()
    {
        // 严格替身：只要去查临时权限就会抛错；处理器会吞掉异常，所以再确认一次从没被调用。
        Assert.False(await AuthorizeAsync(Permissions.StoreProducts.Edit));
        Assert.False(await AuthorizeAsync(Permissions.StoreProducts.View));
        Assert.False(await AuthorizeAsync(
            Permissions.StorePacking.Use,
            extraClaim: new Claim("token_use", "browser_extension")));
        _temporaryAccess.Verify(
            service => service.TryAuthorizeRequestAsync(It.IsAny<string>(), It.IsAny<string>()),
            Times.Never);
    }

    [Fact]
    public async Task 菜单_旧版App不变_新版App多出生效中的临时页面_正式页面不标临时()
    {
        _temporaryAccess.Setup(service => service.GetItemsAsync("staff")).ReturnsAsync(
        [
            Item("product-query", TemporaryAccessStatuses.Active),
            Item("price-updates", TemporaryAccessStatuses.StoreClosed),
            Item("packing", TemporaryAccessStatuses.Active),
        ]);

        var oldApp = await AppMenuAsync(temporaryAccess: false, Permissions.StorePacking.Use);
        Assert.DoesNotContain(oldApp, node => node.RouteName == "product-query");
        Assert.All(oldApp, node => Assert.Null(node.Temporary));

        var newApp = await AppMenuAsync(temporaryAccess: true, Permissions.StorePacking.Use);
        Assert.Equal(
            ["product-query"],
            newApp.Where(node => node.Temporary == true).Select(node => node.RouteName));
        Assert.Equal(
            oldApp.Select(node => node.RouteName),
            newApp.Where(node => node.Temporary != true).Select(node => node.RouteName));
        Assert.Equal(newApp.OrderBy(node => node.Order).Select(node => node.RouteName), newApp.Select(node => node.RouteName));
        // 同一权限码下的商品进销没有被顺带打开。
        Assert.DoesNotContain(newApp, node => node.RouteName == "product-insights");
    }

    [Fact]
    public async Task 菜单_临时权限查询出错_照常返回正式菜单()
    {
        _temporaryAccess.Setup(service => service.GetItemsAsync("staff")).ThrowsAsync(new InvalidOperationException("boom"));

        Assert.NotEmpty(await AppMenuAsync(temporaryAccess: true, Permissions.StorePacking.Use));
    }

    [Fact]
    public void 功能清单_页面都在App菜单里_权限码与菜单一致()
    {
        var admin = new NavigationService();
        var menu = admin.BuildAppMenu(Principal(new Claim(ClaimTypes.Role, Permissions.SuperAdminRoleNames[0])))
            .ToDictionary(node => node.RouteName);
        foreach (var feature in TemporaryAccessFeatures.All)
        {
            Assert.Equal(feature.Permission, menu[feature.RouteName].Permission);
        }
    }

    [Fact]
    public async Task 价格更新_靠临时权限放行时只能看授权的那家店()
    {
        var tasks = new Mock<IStorePriceUpdateTaskService>();
        IReadOnlyCollection<string>? summaryScope = null;
        tasks
            .Setup(service => service.GetStoreSummariesAsync(It.IsAny<IReadOnlyCollection<string>?>(), It.IsAny<CancellationToken>()))
            .Callback<IReadOnlyCollection<string>?, CancellationToken>((scope, _) => summaryScope = scope)
            .ReturnsAsync(new StorePriceUpdateTaskStoreSummaryListDto());

        // 店员关联 1002 和 1003，只在 1002 临时授权。
        var temporary = ProductController(priceTasks: tasks.Object, temporaryStores: ["1002"]);
        await temporary.GetPriceUpdateTaskStoreSummaries();
        Assert.Equal(["1002"], summaryScope!);
        Assert.IsType<OkObjectResult>(await temporary.GetPriceUpdateTaskCount("1002"));
        Assert.IsType<ForbidResult>(await temporary.GetPriceUpdateTaskCount("1003"));

        // 正式权限的范围不变。
        var permanent = ProductController(priceTasks: tasks.Object);
        await permanent.GetPriceUpdateTaskStoreSummaries();
        Assert.Equal(["1002", "1003"], summaryScope!.Order());
        Assert.IsType<OkObjectResult>(await permanent.GetPriceUpdateTaskCount("1003"));
    }

    [Fact]
    public async Task 自动价更新_靠临时权限放行时只能改授权的那家店_返回里没有进货价()
    {
        // 接口在「价格更新」的临时放行前缀下，不用另外授权。
        Assert.Equal(
            "price-updates",
            TemporaryAccessFeatures.FindForRequest(
                Permissions.StoreProducts.PriceUpdates,
                "/api/react/v1/store-product-maintenance/price-update-tasks/apply-auto-price")?.Key);

        var service = new Mock<IStoreProductMaintenanceReactService>();
        List<string>? scope = null;
        service
            .Setup(item => item.ApplyAutoPriceAsync(It.IsAny<ApplyStoreProductAutoPriceDto>(), It.IsAny<string>(), It.IsAny<List<string>?>()))
            .Callback<ApplyStoreProductAutoPriceDto, string, List<string>?>((_, _, stores) => scope = stores)
            .ReturnsAsync(() => ApiResponse<StoreProductStorePriceDto>.OK(Detail().StorePrice!));
        // 只有「价格更新」放行，正式的 StoreProducts.View 没有：这就是临时授权的店员。
        var authorization = new Mock<IAuthorizationService>();
        authorization
            .Setup(item => item.AuthorizeAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<object?>(), It.IsAny<string>()))
            .ReturnsAsync((ClaimsPrincipal _, object? _, string permission) =>
                permission == Permissions.StoreProducts.PriceUpdates ? AuthorizationResult.Success() : AuthorizationResult.Failed());
        var controller = ProductController(
            priceTasks: Mock.Of<IStorePriceUpdateTaskService>(),
            temporaryStores: ["1002"],
            service: service,
            authorization: authorization.Object);

        var saved = Data<StoreProductStorePriceDto>(await controller.ApplyAutoPrice(new() { ProductCode = "P1", StoreCode = "1002" }));
        Assert.Equal(["1002"], scope!);
        Assert.Equal(9.9m, saved.RetailPrice);
        Assert.Null(saved.PurchasePrice);
        Assert.Null(saved.Rate);
        Assert.Null(saved.StrategyRuleLabel);

        // 账号也关联 1003，但没在那里授权。
        Assert.IsType<ForbidResult>(await controller.ApplyAutoPrice(new() { ProductCode = "P1", StoreCode = "1003" }));
        service.Verify(
            item => item.ApplyAutoPriceAsync(It.IsAny<ApplyStoreProductAutoPriceDto>(), It.IsAny<string>(), It.IsAny<List<string>?>()),
            Times.Once);
    }

    [Theory]
    // 靠临时权限进来：只能查授权的 1002；全店角色也一样收窄。
    [InlineData("StoreStaff", true, false)]
    [InlineData("WarehouseStaff", true, false)]
    // 正式权限的范围不变：店员关联 1002 和 1003。
    [InlineData("StoreStaff", false, true)]
    public async Task 季节商品_靠临时权限放行时只能查授权的那家店(string role, bool temporary, bool canQueryOtherStore)
    {
        var roleService = new Mock<IRoleService>();
        roleService
            .Setup(service => service.GetUserPermissionSnapshotAsync("staff"))
            .ReturnsAsync(ApiResponse<UserPermissionSnapshotDto>.OK(new UserPermissionSnapshotDto { RoleNames = [role] }));
        using var provider = new ServiceCollection()
            .AddSingleton(new ProductSalesHistoryQueryStore(
                _host.MainContext,
                NullLogger<ProductSalesHistoryQueryStore>.Instance,
                _host.TimeProvider))
            .BuildServiceProvider();
        var controllerContext = ControllerContext(Principal());
        if (temporary)
        {
            TemporaryAccessRequest.Record(
                controllerContext.HttpContext,
                Permissions.SeasonalProductInsights.View,
                ["1002"]);
        }
        var controller = new SeasonalProductInsightsController(
            new SeasonalProductInsightQueryService(_host.MainContext, provider),
            roleService.Object,
            _host.MainContext,
            NullLogger<SeasonalProductInsightsController>.Instance)
        {
            ControllerContext = controllerContext,
        };

        // 分店校验在日期校验之前：故意给错的日期，返回 400 就说明这家店通过了分店校验。
        Task<IActionResult> Query(string storeCode) =>
            controller.GetStoreInsight(storeCode, "P1", "bad", "bad", null, null, default);
        Assert.IsType<BadRequestObjectResult>(await Query("1002"));
        var other = await Query("1003");
        if (canQueryOtherStore)
        {
            Assert.IsType<BadRequestObjectResult>(other);
        }
        else
        {
            Assert.IsType<ForbidResult>(other);
        }
    }

    [Theory]
    // 没有正式权限的店员：看不到。
    [InlineData(false, "StoreStaff", false)]
    [InlineData(true, "StoreManager", true)]
    // 仓库员工是全店角色，维持原样。
    [InlineData(false, "WarehouseStaff", true)]
    public async Task 扫码查询_没有正式权限就不返回进货价(bool hasViewPermission, string role, bool visible)
    {
        var controller = ProductController(authorized: hasViewPermission, role: role);

        var details = new[]
        {
            Data<StoreProductScanLabelResultDto>(await controller.ScanLabel(new() { Keyword = "1" })).Detail!,
            Data<StoreProductDetailDto>(await controller.GetFastDetail("P1", "1002")),
            Data<StoreProductDetailDto>(await controller.GetDetail("P1", "1002")),
        };
        foreach (var detail in details)
        {
            Assert.Equal(visible ? 1.5m : null, detail.StorePrice!.PurchasePrice);
            Assert.Equal(visible ? 2.5m : null, detail.SetCodes.Single().SetPurchasePrice);
            Assert.Equal(visible ? 3.5m : null, detail.MultiCodes.Single().PurchasePrice);
            // 倍率能除出进货价，策略文字写着进货价区间，要一起藏。
            Assert.Equal(visible ? 6.6m : null, detail.StorePrice.Rate);
            Assert.Equal(visible ? "默认全局" : null, detail.StorePrice.StrategySourceLabel);
            Assert.Equal(visible ? "0 - 5" : null, detail.StorePrice.StrategyRuleLabel);
            Assert.Equal(visible ? 2.8m : null, detail.MultiCodes.Single().Rate);
            Assert.Equal(visible ? "0 - 5" : null, detail.MultiCodes.Single().StrategyRuleLabel);
            // 零售价不受影响。
            Assert.Equal(9.9m, detail.StorePrice.RetailPrice);
        }

        var setCodes = Data<StoreProductCodePageDto<StoreProductSetCodeDto>>(await controller.GetCodes("P1", "1002", type: 1));
        Assert.Equal(visible ? 2.5m : null, setCodes.Items.Single().SetPurchasePrice);
        var multiCodes = Data<StoreProductCodePageDto<StoreProductMultiCodeDto>>(await controller.GetCodes("P1", "1002", type: 2));
        Assert.Equal(visible ? 3.5m : null, multiCodes.Items.Single().PurchasePrice);
    }

    [Theory]
    [InlineData(false, 403)]
    [InlineData(true, 200)]
    public async Task 离线目录含整店进货价_登录账号没有正式权限不能下载(bool hasViewPermission, int expectedStatus)
    {
        var service = new Mock<IStoreProductOfflineCatalogService>();
        service
            .Setup(item => item.GetSyncPlanAsync("1002", It.IsAny<string?>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new OfflineCatalogSyncPlanDto());
        var controller = new ReactStoreProductOfflineCatalogController(
            service.Object,
            new StoreAccessContextResolver(
                _host.MainContext,
                Mock.Of<IDeviceRegistrationService>(),
                Mock.Of<IMapper>(),
                NullLogger<StoreAccessContextResolver>.Instance),
            Authorization(hasViewPermission),
            NullLogger<ReactStoreProductOfflineCatalogController>.Instance)
        {
            ControllerContext = ControllerContext(Principal()),
        };

        var result = Assert.IsAssignableFrom<ObjectResult>(await controller.GetSyncPlan("1002", null, default));
        Assert.Equal(expectedStatus, result.StatusCode);
    }

    [Fact]
    public void 临时权限只接在鉴权_菜单和当前用户_不进通知收件人等共用的权限查询()
    {
        // RoleService.UserHasPermissionAsync 被通知收件人、考勤审批人、工资单共用，接进去店员会收到不该收的通知。
        var apiRoot = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(SourcePath())!, "..", "BlazorApp.Api"));
        var users = Directory.EnumerateFiles(apiRoot, "*.cs", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(apiRoot, path).Replace('\\', '/'))
            .Where(path => !path.StartsWith("bin/") && !path.StartsWith("obj/") && !path.StartsWith("Features/TemporaryAccess/"))
            .Where(path => File.ReadAllText(Path.Combine(apiRoot, path)).Contains("ITemporaryAccessService", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal);

        Assert.Equal(
            [
                "Authorization/PermissionAuthorizationHandler.cs",
                "Controllers/AuthController.cs",
                "Controllers/NavigationController.cs",
                "Program.cs",
            ],
            users);
    }

    public void Dispose() => _host.Dispose();

    private async Task<bool> AuthorizeAsync(string permission, bool hasPermission = false, Claim? extraClaim = null)
    {
        var roleService = new Mock<IRoleService>();
        roleService
            .Setup(service => service.UserHasPermissionAsync("staff", permission))
            .ReturnsAsync(ApiResponse<bool>.OK(hasPermission));
        await using var provider = new ServiceCollection()
            .AddSingleton(roleService.Object)
            .AddSingleton(_temporaryAccess.Object)
            .BuildServiceProvider();
        var handler = new PermissionAuthorizationHandler(
            provider.GetRequiredService<IServiceScopeFactory>(),
            new MemoryCache(new MemoryCacheOptions()),
            NullLogger<PermissionAuthorizationHandler>.Instance,
            Options.Create(new AppUpdatePolicyOptions()));
        var requirement = new PermissionRequirement(permission);
        var context = new AuthorizationHandlerContext(
            [requirement],
            extraClaim == null ? Principal() : Principal(extraClaim),
            resource: null);

        await handler.HandleAsync(context);
        return context.HasSucceeded;
    }

    private async Task<List<AppNavigationMenuDto>> AppMenuAsync(bool temporaryAccess, params string[] permissionCodes)
    {
        var roleService = new Mock<IRoleService>();
        roleService
            .Setup(service => service.GetUserPermissionSnapshotAsync("staff"))
            .ReturnsAsync(ApiResponse<UserPermissionSnapshotDto>.OK(new UserPermissionSnapshotDto
            {
                RoleNames = ["StoreStaff"],
                PermissionCodes = [.. permissionCodes],
                ExactPermissionCodes = [.. permissionCodes],
            }));
        // 「库存管理」入口另有测试（StoreInventoryMenuGateTests、StoreInventoryAccessTests），这里原样放行。
        var storeInventory = new Mock<IStoreInventoryMenuGate>();
        storeInventory
            .Setup(gate => gate.ApplyAppMenuAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<List<AppNavigationMenuDto>>(), temporaryAccess))
            .ReturnsAsync((ClaimsPrincipal _, List<AppNavigationMenuDto> menu, bool _) => menu);
        var controller = new NavigationController(
            new NavigationService(roleService.Object),
            Mock.Of<IDeviceRegistrationService>(),
            _temporaryAccess.Object,
            storeInventory.Object,
            NullLogger<NavigationController>.Instance)
        {
            ControllerContext = ControllerContext(Principal()),
        };
        return Assert.IsType<List<AppNavigationMenuDto>>(
            Assert.IsType<OkObjectResult>(await controller.GetAppMenu(temporaryAccess)).Value);
    }

    private ReactStoreProductMaintenanceController ProductController(
        bool authorized = true,
        string role = "StoreStaff",
        IStorePriceUpdateTaskService? priceTasks = null,
        string[]? temporaryStores = null,
        Mock<IStoreProductMaintenanceReactService>? service = null,
        IAuthorizationService? authorization = null
    )
    {
        service ??= new Mock<IStoreProductMaintenanceReactService>();
        service
            .Setup(item => item.ScanLabelAsync(It.IsAny<StoreProductLookupRequestDto>(), It.IsAny<List<string>?>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(() => ApiResponse<StoreProductScanLabelResultDto>.OK(new() { Detail = Detail() }));
        service
            .Setup(item => item.GetFastDetailAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(() => ApiResponse<StoreProductDetailDto>.OK(Detail()));
        service
            .Setup(item => item.GetDetailAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<bool>()))
            .ReturnsAsync(() => ApiResponse<StoreProductDetailDto>.OK(Detail()));
        service
            .Setup(item => item.GetSetCodesAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string?>(), It.IsAny<List<string>?>()))
            .ReturnsAsync(() => ApiResponse<StoreProductCodePageDto<StoreProductSetCodeDto>>.OK(new() { Items = Detail().SetCodes }));
        service
            .Setup(item => item.GetMultiCodesAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string?>(), It.IsAny<List<string>?>()))
            .ReturnsAsync(() => ApiResponse<StoreProductCodePageDto<StoreProductMultiCodeDto>>.OK(new() { Items = Detail().MultiCodes }));

        var controllerContext = ControllerContext(Principal(new Claim(ClaimTypes.Role, role)));
        if (temporaryStores != null)
        {
            // 真实链路里由鉴权处理器放行时记下。
            TemporaryAccessRequest.Record(
                controllerContext.HttpContext,
                Permissions.StoreProducts.PriceUpdates,
                temporaryStores);
        }

        return new ReactStoreProductMaintenanceController(
            service.Object,
            Mock.Of<IDeviceRegistrationService>(),
            Mock.Of<IMapper>(),
            _host.MainContext,
            NullLogger<ReactStoreProductMaintenanceController>.Instance,
            authorization ?? Authorization(authorized),
            priceTasks)
        {
            ControllerContext = controllerContext,
        };
    }

    private static StoreProductDetailDto Detail() => new()
    {
        ProductCode = "P1",
        StorePrice = new() { PurchasePrice = 1.5m, RetailPrice = 9.9m, Rate = 6.6m, StrategySourceLabel = "默认全局", StrategyRuleLabel = "0 - 5" },
        SetCodes = [new() { SetPurchasePrice = 2.5m }],
        MultiCodes = [new() { PurchasePrice = 3.5m, Rate = 2.8m, StrategySourceLabel = "默认全局", StrategyRuleLabel = "0 - 5" }],
    };

    private static T Data<T>(IActionResult result) =>
        Assert.IsType<ApiResponse<T>>(Assert.IsType<OkObjectResult>(result).Value).Data!;

    private static TemporaryAccessItemDto Item(string featureKey, string status) =>
        new() { FeatureKey = featureKey, RouteName = featureKey, StoreCode = "1002", Status = status };

    private static IAuthorizationService Authorization(bool succeeded)
    {
        var authorization = new Mock<IAuthorizationService>();
        authorization
            .Setup(item => item.AuthorizeAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<object?>(), It.IsAny<string>()))
            .ReturnsAsync(succeeded ? AuthorizationResult.Success() : AuthorizationResult.Failed());
        return authorization.Object;
    }

    private static ClaimsPrincipal Principal(params Claim[] claims) =>
        new(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, "staff"), new Claim("userId", "staff"), .. claims],
            "test"));

    private static ControllerContext ControllerContext(ClaimsPrincipal user) =>
        new() { HttpContext = new DefaultHttpContext { User = user } };

    private static string SourcePath([CallerFilePath] string path = "") => path;
}
