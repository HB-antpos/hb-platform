using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreOrders.Common;
using BlazorApp.Api.Features.StoreOrders.Orders.Infrastructure;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Features.WarehousePicking;
using BlazorApp.Api.Filters;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 仓库配货（分店库存第 4 批，方案 3.10）：入口跟着分店库存的开关走；矩阵的库存、来源、可卖天数和第 1 批同一套口径；
/// 生成配货单每家店一张已提交的仓库订单，重复点击不生成两遍，之后照常拣货、打包、签收，签收后分店库存增加。
/// 时钟固定在 2027-01-01 03:30 UTC，总仓（布里斯班）当地是 2027-01-01 13:30。
/// </summary>
public sealed class StoreAllocationTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly StoreAllocationActor Hana = new("u-hana", "Hana Mori", "hana");
    private static readonly WarehousePickerContext Alex = new("user-alex", "Alex Chen", false, "user-alex", null);
    private static readonly PackingOperator Wendy = new(
        "u-wendy", "Wendy", true, false, [new PackingOwner(PackOwners.Warehouse, "HB TEST WAREHOUSE", true)]);
    private static readonly PackingOperator Lily = new("u-lily", "Lily", false, false, [new PackingOwner(Orion, "Orion", false)]);
    private static readonly PackingOperator Ian = new("u-ian", "Ian", false, false, [new PackingOwner(Inala, "Inala", false)]);

    /// <summary>和接口一样的输出口径：驼峰、空值不输出。</summary>
    private static readonly JsonSerializerOptions ApiJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        // 中文原样写出来，断言里好读；不影响字段有没有、值是什么。
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private readonly StoreInventoryTestDatabase _data = new();
    private readonly SequentialOrderNumbers _orderNumbers = new();

    public StoreAllocationTests()
    {
        _data.Db.CodeFirst.InitTables(
            typeof(StoreAllocationBatch),
            typeof(StoreAllocationBatchOrder),
            typeof(Container),
            typeof(ContainerDetail),
            typeof(WarehouseCategory),
            typeof(DomesticProduct),
            typeof(ProductLocation),
            typeof(WarehouseOrderPickSession),
            typeof(WarehouseOrderPickRecord),
            typeof(WarehouseOrderPickParticipant),
            typeof(WarehouseOrderPickStockout),
            typeof(WarehouseOrderPickAssignment));
        // 迁移里有这条唯一索引，按实体建表不带；补上才测得到「两个一样的请求同时到」。
        _data.Db.Ado.ExecuteCommand(
            "CREATE UNIQUE INDEX UX_StoreAllocationBatch_ClientRequestId ON StoreAllocationBatch (ClientRequestId)");
    }

    public void Dispose() => _data.Dispose();

    // ---- 入口：跟着分店库存的开关走 ----

    [Fact]
    public async Task 没有一家在营业的店启用库存_接口全部409_什么都不建()
    {
        AddWarehouseProduct("P1");
        // 启用过又关掉的店、启用着但已经停业的店，都不算。
        _data.Enable(storeCode: Orion);
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == false).Where(row => row.StoreCode == Orion).ExecuteCommand();
        _data.AddStore("2001", "Closed");
        Deactivate("2001");
        _data.Enable(storeCode: "2001");

        Assert.False(await Gate().IsAvailableAsync());
        AssertClosed(await Matrix().GetOptionsAsync());
        AssertClosed(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery()));
        AssertClosed(await Matrix().GetChildrenAsync("P1"));
        AssertClosed(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "P1", 6))));
        AssertClosed(await Orders().GetBatchesAsync(1, 20));
        Assert.Equal(0, _data.Db.Queryable<WareHouseOrder>().Count());
        Assert.Equal(0, _data.Db.Queryable<StoreAllocationBatch>().Count());

        static void AssertClosed<T>(StoreAllocationResult<T> result) =>
            Assert.Equal((false, 409, StoreAllocationErrorCodes.NotAvailable), (result.Success, result.StatusCode, result.ErrorCode));
    }

    [Theory]
    // 管理员拿到的是进程里共用的那棵静态菜单；仓库经理拿到的是按权限筛过的。
    [InlineData(true)]
    [InlineData(false)]
    public async Task 菜单_没有店启用时只少仓库配货这一项_其余一字不差_有店启用后才出现(bool admin)
    {
        var navigation = new NavigationService();
        var user = admin
            ? Principal(new Claim(ClaimTypes.Role, "Admin"))
            : Principal(
                new Claim("permission", Permissions.Warehouse.StoreAllocation),
                new Claim("permission", Permissions.Warehouse.ManageOrders));
        var full = navigation.BuildMenu(user);
        var fullJson = Json(full);
        Assert.Contains(StoreAllocationGate.WebPath, fullJson);

        var filtered = await Gate().FilterWebMenuAsync(full);

        // 用另一套办法（直接在 JSON 上删节点）从完整菜单里去掉这一项，和过滤出来的逐字比较。
        Assert.Equal(WithoutPath(fullJson, StoreAllocationGate.WebPath), Json(filtered));
        Assert.DoesNotContain("store-allocation", Json(filtered));
        // 共用的那棵菜单没有被改动。
        Assert.Equal(fullJson, Json(navigation.BuildMenu(user)));

        _data.Enable(storeCode: Orion);
        Assert.Same(full, await Gate().FilterWebMenuAsync(full));
    }

    [Fact]
    public async Task 菜单_分组里只有仓库配货一项时分组也不出现_没有这个权限的账号原样返回()
    {
        var navigation = new NavigationService();
        var only = navigation.BuildMenu(Principal(new Claim("permission", Permissions.Warehouse.StoreAllocation)));
        Assert.Contains(StoreAllocationGate.WebPath, Json(only));

        var filtered = await Gate().FilterWebMenuAsync(only);
        Assert.Equal(WithoutPath(Json(only), StoreAllocationGate.WebPath), Json(filtered));
        Assert.DoesNotContain(filtered, node => node.Path == "/warehouse");

        // 菜单里本来就没有这一项：不查库，拿回的就是原来那个对象。
        var other = navigation.BuildMenu(Principal(new Claim("permission", Permissions.Warehouse.ManageOrders)));
        Assert.DoesNotContain(StoreAllocationGate.WebPath, Json(other));
        Assert.Same(other, await Gate().FilterWebMenuAsync(other));
    }

    [Fact]
    public async Task 菜单接口_经过配货的门禁_没有店启用时管理员也看不到()
    {
        var storeInventory = new Mock<IStoreInventoryMenuGate>();
        storeInventory
            .Setup(gate => gate.FilterWebMenuAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<List<NavigationMenuDto>>()))
            .ReturnsAsync((ClaimsPrincipal _, List<NavigationMenuDto> menu) => menu);
        var controller = new NavigationController(
            new NavigationService(),
            Mock.Of<IDeviceRegistrationService>(),
            Mock.Of<ITemporaryAccessService>(),
            storeInventory.Object,
            NullLogger<NavigationController>.Instance,
            Gate())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = Principal(new Claim(ClaimTypes.Role, "Admin")) },
            },
        };

        Assert.DoesNotContain(StoreAllocationGate.WebPath, Json(await MenuAsync()));
        _data.Enable(storeCode: Orion);
        Assert.Contains(StoreAllocationGate.WebPath, Json(await MenuAsync()));

        async Task<List<NavigationMenuDto>> MenuAsync() =>
            Assert.IsType<List<NavigationMenuDto>>(Assert.IsType<OkObjectResult>(await controller.GetMenu()).Value);
    }

    [Fact]
    public void 接口只给有仓库配货权限的账号_路由不在分店库存那一组下面()
    {
        var authorize = Assert.Single(typeof(StoreAllocationController).GetCustomAttributes(typeof(AuthorizeAttribute), false).Cast<AuthorizeAttribute>());
        Assert.Equal(Permissions.Warehouse.StoreAllocation, authorize.Policy);
        var route = Assert.Single(typeof(StoreAllocationController).GetCustomAttributes(typeof(RouteAttribute), false).Cast<RouteAttribute>());
        Assert.Equal("api/react/v1/store-allocation", route.Template);
        // 每个接口都没有另外放宽。
        Assert.DoesNotContain(
            typeof(StoreAllocationController).GetMethods(),
            method => method.GetCustomAttributes(typeof(AllowAnonymousAttribute), false).Length > 0);
    }

    [Fact]
    public void 返回里的货柜编号_没有查看完整编号权限的账号只拿到后四位()
    {
        // 控制器挂了遮罩过滤器：有配货权限不等于能看完整货柜编号。
        Assert.Single(typeof(StoreAllocationController).GetCustomAttributes(typeof(MaskContainerNumbersAttribute), false));
        object[] payloads =
        [
            new StoreAllocationContainerDto("C1", "FFAU8228793", new DateOnly(2026, 12, 28), true, 3),
            new StoreAllocationArrivalDto("FFAU8228793", new DateOnly(2026, 12, 28), true, 960m),
        ];

        foreach (var payload in payloads)
        {
            // 过滤器之外（内部序列化）原样。
            Assert.Contains("FFAU8228793", JsonSerializer.Serialize(payload, payload.GetType(), ApiJson));
            using var scope = ContainerNumberMasking.BeginMaskingScope(mask: true);
            var json = JsonSerializer.Serialize(payload, payload.GetType(), ApiJson);
            Assert.DoesNotContain("FFAU8228793", json);
            Assert.Contains("*******8793", json);
        }
    }

    [Fact]
    public async Task 控制器_成功和失败的返回格式_操作人取登录名和姓名()
    {
        var orders = new Mock<IStoreAllocationOrderService>();
        StoreAllocationActor? seen = null;
        orders
            .Setup(service => service.CreateOrdersAsync(It.IsAny<StoreAllocationActor>(), It.IsAny<CreateStoreAllocationRequest?>()))
            .Callback((StoreAllocationActor actor, CreateStoreAllocationRequest? _) => seen = actor)
            .ReturnsAsync(StoreAllocationResult<StoreAllocationBatchDto>.Fail(409, StoreAllocationErrorCodes.RequestIdReused, "重复了"));
        orders
            .Setup(service => service.GetBatchesAsync(2, 5))
            .ReturnsAsync(StoreAllocationResult<StoreAllocationBatchPageDto>.Ok(new StoreAllocationBatchPageDto([], 0, 2, 5)));
        var controller = new StoreAllocationController(
            Mock.Of<IStoreAllocationMatrixService>(),
            Mock.Of<IStoreAllocationSuggestionService>(),
            orders.Object,
            NullLogger<StoreAllocationController>.Instance)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(
                        [new Claim("userId", " u-hana "), new Claim(ClaimTypes.Name, "hana"), new Claim("fullName", "Hana Mori")],
                        "TestAuth")),
                },
            },
        };

        var failed = Assert.IsType<ObjectResult>(await controller.CreateOrders(new CreateStoreAllocationRequest()));
        Assert.Equal(409, failed.StatusCode);
        Assert.Equal(
            """{"success":false,"errorCode":"ALLOCATION_REQUEST_REUSED","message":"重复了"}""",
            JsonSerializer.Serialize(failed.Value, ApiJson));
        Assert.Equal(new StoreAllocationActor("u-hana", "Hana Mori", "hana"), seen);

        var ok = Assert.IsType<OkObjectResult>(await controller.GetBatches(2, 5));
        Assert.Equal(
            """{"success":true,"data":{"items":[],"total":0,"page":2,"pageSize":5}}""",
            JsonSerializer.Serialize(ok.Value, ApiJson));
    }

    // ---- 矩阵 ----

    [Fact]
    public async Task 矩阵_列是所有在营业的分店_只有启用并算过的店才有库存格子()
    {
        _data.Enable(storeCode: Orion);
        _data.Enable(storeCode: Inala, isNewStore: true, calculated: false);
        _data.AddStore("2001", "Kotara");
        _data.AddStore("2002", "Closed");
        Deactivate("2002");
        AddWarehouseProduct("P1", minOrder: 12);
        AddWarehouseProduct("P2", minOrder: null);
        AddStock(Orion, "P1", 30m, 2m);
        // 刚启用还没算完的店、没启用的店：库存表里就算有旧行，也不能拿出来当数。
        AddStock(Inala, "P1", 99m, 1m);
        AddStock("2001", "P1", 50m, 1m);
        // 不再用的行（商品在多码和套装之间改过）不算。
        AddStock(Orion, "P2", 7m, 1m, active: false);

        var matrix = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery()));

        Assert.Equal(
            [
                new StoreAllocationStoreDto(Orion, "Orion", true, false, DateOnly.FromDateTime(Today)),
                new StoreAllocationStoreDto(Inala, "Inala", true, true, null),
                new StoreAllocationStoreDto("2001", "Kotara", false, false, null),
            ],
            matrix.Stores);
        Assert.Equal((2, 1, 50), (matrix.Total, matrix.Page, matrix.PageSize));
        Assert.Equal(["P1", "P2"], matrix.Items.Select(item => item.ProductCode));

        var first = matrix.Items[0];
        Assert.Equal(("P1", "9P1", "商品 P1", 12), (first.ItemNumber, first.Barcode, first.ProductName, first.MinOrderQuantity));
        Assert.Null(first.IsSet);
        Assert.Null(first.IsPaused);
        Assert.Null(first.Arrival);
        var cell = Assert.Single(first.Cells);
        Assert.Equal((Orion, "counted", 30m, 15m, 2m), (cell.StoreCode, cell.Source, cell.Quantity, cell.DaysOfCover, cell.AverageDailySales));
        // 建议配货量不在矩阵里：它另外取（StoreAllocationSuggestionTests），矩阵只管库存。
        Assert.Null(cell.IsOversold);
        Assert.Null(cell.OutOfStockChildCount);
        Assert.Equal(
            """{"storeCode":"1013","source":"counted","quantity":30,"daysOfCover":15,"averageDailySales":2}""",
            JsonSerializer.Serialize(cell, ApiJson));

        Assert.Null(matrix.Items[1].MinOrderQuantity);
        Assert.Empty(matrix.Items[1].Cells);
    }

    [Fact]
    public async Task 矩阵_来源三种都认_卖超标出来_近28天没卖过的没有可卖天数()
    {
        _data.Enable(storeCode: Orion);
        _data.Enable(storeCode: Inala, isNewStore: true);
        AddWarehouseProduct("P1");
        AddStock(Orion, "P1", -2m, 1m, StoreStockSources.Predicted, oversold: true);
        AddStock(Inala, "P1", 5m, 0m, StoreStockSources.Accumulated);

        var cells = Assert.Single(Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery())).Items).Cells;

        Assert.Equal([Orion, Inala], cells.Select(cell => cell.StoreCode));
        Assert.Equal(("predicted", -2m, 0m, true), (cells[0].Source, cells[0].Quantity, cells[0].DaysOfCover, cells[0].IsOversold));
        Assert.Equal(("accumulated", 5m, null, null), (cells[1].Source, cells[1].Quantity, cells[1].DaysOfCover, cells[1].IsOversold));
    }

    [Fact]
    public async Task 矩阵_套装按整套显示_标出几个子项没货_展开看各店每个子项()
    {
        _data.Enable(storeCode: Orion);
        _data.Enable(storeCode: Inala, isNewStore: true);
        AddWarehouseProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        // Orion：三个子项 6、0、3 件，合计 9 件 = 3 套；日均各 0.5，每套日均 0.5，可卖 6 天；1 个子项没货。
        AddStock(Orion, "SET", 6m, 0.5m, setCodeId: children[0]);
        AddStock(Orion, "SET", 0m, 0.5m, setCodeId: children[1]);
        AddStock(Orion, "SET", 3m, 0.5m, StoreStockSources.Predicted, setCodeId: children[2]);
        // Inala：只入过第一个子项 4 件，折合 1.33 套，没卖过。
        AddStock(Inala, "SET", 4m, 0m, StoreStockSources.Accumulated, setCodeId: children[0]);

        var item = Assert.Single(Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery())).Items);

        Assert.Equal((true, 3), (item.IsSet, item.ChildCount));
        var orion = item.Cells.Single(cell => cell.StoreCode == Orion);
        // 只要有一个子项是预测的，整套只能当预测看。
        Assert.Equal(
            ("predicted", 3m, 6m, 0.5m, 1),
            (orion.Source, orion.Quantity, orion.DaysOfCover, orion.AverageDailySales, orion.OutOfStockChildCount));
        var inala = item.Cells.Single(cell => cell.StoreCode == Inala);
        Assert.Equal(("accumulated", 1.33m, null, 0m, null), (inala.Source, inala.Quantity, inala.DaysOfCover, inala.AverageDailySales, inala.OutOfStockChildCount));

        var expanded = Ok(await Matrix().GetChildrenAsync(" SET "));
        Assert.Equal("SET", expanded.ProductCode);
        Assert.Equal(children, expanded.Children.Select(child => child.SetCodeId));
        Assert.Equal(["c1", "c2", "c3"], expanded.Children.Select(child => child.Barcode));
        Assert.Equal(
            [new StoreAllocationChildCellDto(Orion, "counted", 6m, 12m, 0.5m), new StoreAllocationChildCellDto(Inala, "accumulated", 4m, null, 0m)],
            expanded.Children[0].Cells);
        Assert.Equal([new StoreAllocationChildCellDto(Orion, "counted", 0m, 0m, 0.5m)], expanded.Children[1].Cells);
        Assert.Equal([new StoreAllocationChildCellDto(Orion, "predicted", 3m, 6m, 0.5m)], expanded.Children[2].Cells);
    }

    [Fact]
    public async Task 展开套装_不是套装的没有子项_找不到商品404_没给编码400()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        AddStock(Orion, "P1", 3m, 1m);

        Assert.Empty(Ok(await Matrix().GetChildrenAsync("P1")).Children);
        var missing = await Matrix().GetChildrenAsync("NOPE");
        Assert.Equal((404, StoreAllocationErrorCodes.ProductNotFound), (missing.StatusCode, missing.ErrorCode));
        var blank = await Matrix().GetChildrenAsync("  ");
        Assert.Equal((400, StoreAllocationErrorCodes.InvalidRequest), (blank.StatusCode, blank.ErrorCode));
    }

    [Fact]
    public async Task 矩阵_筛选_类别连下级一起看_关键词认货号条码名称和子项码_下架的默认不列_分页()
    {
        _data.Enable(storeCode: Orion);
        AddCategory("cat-home", "Home", null, sort: 2);
        AddCategory("cat-kitchen", "Kitchen", "cat-home", sort: 1);
        AddCategory("cat-toys", "Toys", null, sort: 1);
        AddWarehouseProduct("A", category: "cat-kitchen");
        AddWarehouseProduct("B", category: "cat-home");
        AddWarehouseProduct("C", category: "cat-toys");
        AddWarehouseProduct("D", category: "cat-kitchen", active: false);
        AddWarehouseProduct("SET", category: "cat-toys", productType: 1);
        _data.AddSetChildren("SET", 1, "77001", "77002");
        // 主档里有、仓库商品档案里没有的，不是仓库商品，不列。
        _data.AddProduct("X");
        // 仓库商品删掉的也不列。
        AddWarehouseProduct("Z");
        _data.Db.Updateable<WarehouseProduct>().SetColumns(row => row.IsDeleted == true).Where(row => row.ProductCode == "Z").ExecuteCommand();

        Assert.Equal(["A", "B", "C", "SET"], await CodesAsync(new StoreAllocationMatrixQuery()));
        var withPaused = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { IncludePaused = true }));
        Assert.Equal(["A", "B", "C", "D", "SET"], withPaused.Items.Select(item => item.ProductCode));
        Assert.Equal([null, null, null, true, null], withPaused.Items.Select(item => item.IsPaused));

        Assert.Equal(["A", "B"], await CodesAsync(new StoreAllocationMatrixQuery { CategoryGuid = "cat-home" }));
        Assert.Equal(["A"], await CodesAsync(new StoreAllocationMatrixQuery { CategoryGuid = "cat-kitchen" }));
        Assert.Equal(["C", "SET"], await CodesAsync(new StoreAllocationMatrixQuery { CategoryGuid = "cat-toys" }));
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { CategoryGuid = "cat-none" }));

        Assert.Equal(["SET"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "77002" }));
        Assert.Equal(["SET"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "SET-01" }));
        Assert.Equal(["B"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = " 9B " }));
        Assert.Equal(["C"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "商品 C" }));
        Assert.Equal(["C"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "C", CategoryGuid = "cat-toys" }));

        var page = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { Page = 2, PageSize = 3 }));
        Assert.Equal((4, 2, 3), (page.Total, page.Page, page.PageSize));
        Assert.Equal(["SET"], page.Items.Select(item => item.ProductCode));
        // 页大小有上限，页码不会小于 1。
        var clamped = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { Page = 0, PageSize = 5000 }));
        Assert.Equal((1, 100), (clamped.Page, clamped.PageSize));
    }

    [Fact]
    public async Task 矩阵_货柜筛选和仓库参考_取最近到仓的一个_都没到取最早要到的_取消和删除的货柜不算()
    {
        _data.Enable(storeCode: Orion);
        foreach (var code in new[] { "A", "B", "C", "D", "E" })
        {
            AddWarehouseProduct(code);
        }
        AddContainer("C-OLD", "OLDU1", Day(11, 1), null, ("A", 100m));
        // 同一个货柜里同一个商品有两行：数量取合计。
        AddContainer("C-NEW", "NEWU2", Day(12, 20), null, ("A", 30m), ("A", 10m), ("B", 60m));
        AddContainer("C-NEXT", "NEXTU3", null, Day(1, 10), ("A", 500m), ("C", 80m));
        AddContainer("C-CANCEL", "CANU4", Day(12, 30), null, ("A", 999m), ("D", 1m));
        _data.Db.Updateable<Container>().SetColumns(row => row.Status == 7).Where(row => row.ContainerCode == "C-CANCEL").ExecuteCommand();
        AddContainer("C-DEL", "DELU5", Day(12, 31), null, ("A", 888m));
        _data.Db.Updateable<Container>().SetColumns(row => row.IsDeleted == true).Where(row => row.ContainerCode == "C-DEL").ExecuteCommand();
        // 没填任何日期的货柜：不知道什么时候到，不作参考。
        AddContainer("C-NODATE", "NODU6", null, null, ("E", 5m));

        // 不按货柜筛：全部仓库商品，每个商品带最近到仓的那个货柜。
        var all = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery())).Items.ToDictionary(item => item.ProductCode, item => item.Arrival);
        Assert.Equal(["A", "B", "C", "D", "E"], all.Keys);
        Assert.Equal(new StoreAllocationArrivalDto("NEWU2", new DateOnly(2026, 12, 20), true, 40m), all["A"]);
        Assert.Equal(new StoreAllocationArrivalDto("NEWU2", new DateOnly(2026, 12, 20), true, 60m), all["B"]);
        // 只在还没到的货柜里：取最早要到的，标成没到。
        Assert.Equal(new StoreAllocationArrivalDto("NEXTU3", new DateOnly(2027, 1, 10), false, 80m), all["C"]);
        Assert.Null(all["D"]);
        Assert.Null(all["E"]);

        // 近 30 天到仓：12-02 到今天之间到的只有 C-NEW。
        Assert.Equal(["A", "B"], await CodesAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 30 }));
        Assert.Equal(["A", "B"], await CodesAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 90 }));
        // 这段时间没有货柜到仓：空的，不是「不筛」。
        var none = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 5 }));
        Assert.Equal((0, 0), (none.Total, none.Items.Count));
        // 分店那几列照样返回，页面的表头不会空掉。
        Assert.Equal([Orion, Inala], none.Stores.Select(store => store.StoreCode));

        // 指定货柜：只看它里面的商品，仓库参考也先用这个货柜的。
        var old = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-OLD", ArrivedWithinDays = 5 }));
        Assert.Equal(new StoreAllocationArrivalDto("OLDU1", new DateOnly(2026, 11, 1), true, 100m), Assert.Single(old.Items).Arrival);
        var next = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-NEXT" }));
        Assert.Equal(["A", "C"], next.Items.Select(item => item.ProductCode));
        Assert.Equal(new StoreAllocationArrivalDto("NEXTU3", new DateOnly(2027, 1, 10), false, 500m), next.Items[0].Arrival);
        // 取消的、删掉的、不存在的货柜编号：没有商品。
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-CANCEL" }));
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-DEL" }));
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-NOPE" }));
    }

    [Fact]
    public async Task 选项_在营业的分店_在用的类别_前后一段时间的货柜()
    {
        _data.Enable(storeCode: Orion);
        _data.AddStore("2002", "Closed");
        Deactivate("2002");
        AddCategory("cat-home", "Home", null, sort: 2, chineseName: "家居");
        AddCategory("cat-kitchen", "Kitchen", "cat-home", sort: 1);
        AddCategory("cat-off", "Retired", null, sort: 0, active: false);
        AddWarehouseProduct("A");
        AddWarehouseProduct("B");
        AddContainer("C-NEW", "NEWU2", Day(12, 20), null, ("A", 30m), ("A", 10m), ("B", 60m));
        AddContainer("C-NEXT", "NEXTU3", null, Day(1, 10), ("A", 500m));
        // 太早到的、太晚才到的不进下拉。
        AddContainer("C-ANCIENT", "ANCU0", Day(9, 1), null, ("A", 1m));
        AddContainer("C-FAR", "FARU9", null, Day(3, 1), ("A", 1m));

        var options = Ok(await Matrix().GetOptionsAsync());

        Assert.Equal(new DateOnly(2027, 1, 1), options.Today);
        Assert.Equal([Orion, Inala], options.Stores.Select(store => store.StoreCode));
        Assert.Equal(
            [
                new StoreAllocationCategoryDto("cat-kitchen", "Kitchen", null, "cat-home"),
                new StoreAllocationCategoryDto("cat-home", "Home", "家居", null),
            ],
            options.Categories);
        Assert.Equal(
            [
                new StoreAllocationContainerDto("C-NEXT", "NEXTU3", new DateOnly(2027, 1, 10), false, 1),
                new StoreAllocationContainerDto("C-NEW", "NEWU2", new DateOnly(2026, 12, 20), true, 2),
            ],
            options.Containers);
    }

    // ---- 生成配货单 ----

    [Fact]
    public async Task 生成配货单_12家店各一张已提交的订单_来源是总部配货_重复点击不生成两遍()
    {
        _data.Enable(storeCode: Orion);
        var stores = AddStores(10);
        AddWarehouseProduct("P1", retail: 5m, import: 2m);
        // 仓库已经下架（暂停供货）的商品，总部照样可以配。
        AddWarehouseProduct("P2", retail: 8m, import: 3.5m, active: false);
        var requestId = Guid.NewGuid().ToString();
        var lines = stores.SelectMany(store => new[] { (store, "P1", 6m), (store, "P2", 4m) }).ToArray();

        var batch = Ok(await Orders().CreateOrdersAsync(Hana, Request(requestId, "  新到货柜  ", lines)));

        Assert.False(batch.Duplicate);
        Assert.Equal((12, 24, 120m, "Hana Mori"), (batch.StoreCount, batch.LineCount, batch.TotalQuantity, batch.CreatedByName));
        Assert.Equal(_data.Clock.GetUtcNow().UtcDateTime, batch.CreatedAtUtc);
        Assert.Equal(DateTimeKind.Utc, batch.CreatedAtUtc.Kind);
        Assert.Equal(stores, batch.Orders.Select(order => order.StoreCode));
        Assert.All(batch.Orders, order => Assert.Equal((2, 10m), (order.LineCount, order.Quantity)));
        Assert.Equal("Orion", batch.Orders.Single(order => order.StoreCode == Orion).StoreName);

        var orders = _data.Db.Queryable<WareHouseOrder>().ToList();
        Assert.Equal(12, orders.Count);
        Assert.Equal(stores, orders.Select(order => order.StoreCode).Order());
        Assert.Equal(12, orders.Select(order => order.OrderNo).Distinct().Count());
        Assert.Equal(batch.Orders.Select(order => (order.OrderGuid, order.OrderNo)).Order(), orders.Select(order => (order.OrderGUID, order.OrderNo)).Order());
        Assert.All(orders, order =>
        {
            // 已提交：拣货列表里马上能看到；其余和分店自己下的单同形。
            Assert.Equal(1, order.FlowStatus);
            Assert.Equal(WareHouseOrderSources.HqAllocation, order.SourceType);
            Assert.Null(order.InboundStatus);
            Assert.Null(order.OutboundDate);
            Assert.False(order.IsDeleted);
            Assert.Equal("HQ allocation 总部配货: 新到货柜", order.Remarks);
            Assert.Equal((62m, 26m, 0m), (order.OEMTotalAmount, order.ImportTotalAmount, order.ShippingFee));
            Assert.Equal(("hana", "hana"), (order.CreatedBy, order.UpdatedBy));
            Assert.Equal(_data.Clock.GetLocalNow().DateTime, order.OrderDate);
        });

        var details = _data.Db.Queryable<WareHouseOrderDetails>().ToList();
        Assert.Equal(24, details.Count);
        Assert.All(details, detail =>
        {
            // 订货数量 = 配的数量，配货数量留空（拣货提交时才写）：拣货端照这个数去拣。
            Assert.Null(detail.AllocQuantity);
            Assert.False(detail.IsDeleted);
            Assert.Equal(orders.Single(order => order.OrderGUID == detail.OrderGUID).StoreCode, detail.StoreCode);
            Assert.Equal(
                detail.ProductCode == "P1" ? (6m, 5m, 30m, 2m, 12m) : (4m, 8m, 32m, 3.5m, 14m),
                (detail.Quantity, detail.OEMPrice, detail.OEMAmount, detail.ImportPrice, detail.ImportAmount));
        });

        // 再点一次：同一个提交号，行的先后不一样也是同一次提交。拿回第一次那一批，什么都不新建。
        var again = Ok(await Orders().CreateOrdersAsync(Hana, Request(requestId, "新到货柜", lines.Reverse().ToArray())));
        Assert.True(again.Duplicate);
        Assert.Equal(batch with { Duplicate = true, Orders = [] }, again with { Orders = [] });
        Assert.Equal(batch.Orders, again.Orders);

        // 同一个提交号、内容不一样：拒绝，不能悄悄当成重复。
        lines[0].Item3 = 7m;
        var changed = await Orders().CreateOrdersAsync(Hana, Request(requestId, "新到货柜", lines));
        Assert.Equal((409, StoreAllocationErrorCodes.RequestIdReused), (changed.StatusCode, changed.ErrorCode));
        var otherRemarks = await Orders().CreateOrdersAsync(Hana, Request(requestId, "别的备注", lines.Reverse().ToArray()));
        Assert.Equal(409, otherRemarks.StatusCode);

        Assert.Equal(12, _data.Db.Queryable<WareHouseOrder>().Count());
        Assert.Equal(24, _data.Db.Queryable<WareHouseOrderDetails>().Count());
        Assert.Equal(1, _data.Db.Queryable<StoreAllocationBatch>().Count());
        Assert.Equal(12, _data.Db.Queryable<StoreAllocationBatchOrder>().Count());
    }

    [Fact]
    public async Task 生成配货单_第一次生成之后商品被删了_重试照样拿回第一次的结果()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var requestId = Guid.NewGuid().ToString();
        var first = Ok(await Orders().CreateOrdersAsync(Hana, Request(requestId, null, (Orion, "P1", 6m))));
        _data.Db.Updateable<WarehouseProduct>().SetColumns(row => row.IsDeleted == true).Where(row => row.ProductCode == "P1").ExecuteCommand();

        var again = Ok(await Orders().CreateOrdersAsync(Hana, Request(requestId, null, (Orion, "P1", 6m))));

        Assert.True(again.Duplicate);
        Assert.Equal(first.Orders, again.Orders);
    }

    [Fact]
    public async Task 两个一样的请求同时到_后到的撞上唯一键_整批回滚_拿回先到的那一批()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var service = Orders();
        var submission = new StoreAllocationSubmission(
            Guid.NewGuid().ToString(),
            new string('A', 64),
            null,
            [
                new StoreAllocationSubmissionStore(Inala, [new StoreAllocationSubmissionLine("P1", 3m, 5m, 2m)]),
                new StoreAllocationSubmissionStore(Orion, [new StoreAllocationSubmissionLine("P1", 6m, 5m, 2m)]),
            ]);

        // 两个请求都查过「这个号还没生成过」，先后走到写入这一步。
        var first = Ok(await service.InsertAsync(Hana, submission));
        var second = Ok(await service.InsertAsync(Hana, submission));

        Assert.False(first.Duplicate);
        Assert.True(second.Duplicate);
        Assert.Equal(first.BatchGuid, second.BatchGuid);
        Assert.Equal(first.Orders, second.Orders);
        Assert.Equal(2, _data.Db.Queryable<WareHouseOrder>().Count());
        Assert.Equal(2, _data.Db.Queryable<WareHouseOrderDetails>().Count());
        Assert.Equal(1, _data.Db.Queryable<StoreAllocationBatch>().Count());
        Assert.Equal(2, _data.Db.Queryable<StoreAllocationBatchOrder>().Count());
        // 回滚之后连接上没有留着事务。
        Assert.Null(_data.Db.Ado.Transaction);
    }

    [Fact]
    public async Task 生成配货单_写到一半失败_整批回滚_一张订单都不留()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var service = new StoreAllocationOrderService(
            _data.Context, Gate(), new FailingOrderNumbers(failOnCall: 2), _data.Clock, NullLogger<StoreAllocationOrderService>.Instance);

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            service.CreateOrdersAsync(Hana, Request(null, (Orion, "P1", 6m), (Inala, "P1", 3m))));

        Assert.Equal(0, _data.Db.Queryable<WareHouseOrder>().Count());
        Assert.Equal(0, _data.Db.Queryable<WareHouseOrderDetails>().Count());
        Assert.Equal(0, _data.Db.Queryable<StoreAllocationBatch>().Count());
        Assert.Null(_data.Db.Ado.Transaction);
    }

    [Fact]
    public async Task 生成配货单_请求不对的都拒绝_什么都不建()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        _data.AddProduct("X");
        AddWarehouseProduct("Z");
        _data.Db.Updateable<WarehouseProduct>().SetColumns(row => row.IsDeleted == true).Where(row => row.ProductCode == "Z").ExecuteCommand();
        _data.AddStore("2002", "Closed");
        Deactivate("2002");
        var id = Guid.NewGuid().ToString();

        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, null);
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, new CreateStoreAllocationRequest { Lines = [Line(Orion, "P1", 6m)] });
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request("not-a-guid", null, (Orion, "P1", 6m)));
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, new CreateStoreAllocationRequest { ClientRequestId = id });
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, new CreateStoreAllocationRequest { ClientRequestId = id, Lines = [] });
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request(id, new string('备', 501), (Orion, "P1", 6m)));
        foreach (var quantity in new[] { 0m, -1m, 1.5m, 100000m })
        {
            await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request(id, null, (Orion, "P1", quantity)));
        }
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request(id, null, (" ", "P1", 6m)));
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request(id, null, (Orion, "", 6m)));
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, new CreateStoreAllocationRequest { ClientRequestId = id, Lines = [null!] });
        // 同一家店同一个商品出现两次：不猜是要相加还是填错了。
        await AssertRejectedAsync(400, StoreAllocationErrorCodes.InvalidRequest, Request(id, null, (Orion, "P1", 6m), (Orion, "P1", 2m)));
        await AssertRejectedAsync(
            400,
            StoreAllocationErrorCodes.InvalidRequest,
            new CreateStoreAllocationRequest
            {
                ClientRequestId = id,
                Lines = Enumerable.Range(0, StoreAllocationOrderService.MaxLines + 1).Select(index => Line(Orion, $"P{index}", 1m)).ToList(),
            });

        await AssertRejectedAsync(404, StoreAllocationErrorCodes.StoreNotFound, Request(id, null, (Orion, "P1", 6m), ("9999", "P1", 6m)));
        await AssertRejectedAsync(404, StoreAllocationErrorCodes.StoreNotFound, Request(id, null, ("2002", "P1", 6m)));
        // 主档里有、仓库商品档案里没有；仓库商品删掉了；根本不存在。
        foreach (var code in new[] { "X", "Z", "NOPE" })
        {
            await AssertRejectedAsync(404, StoreAllocationErrorCodes.ProductNotFound, Request(id, null, (Orion, "P1", 6m), (Orion, code, 6m)));
        }

        Assert.Equal(0, _data.Db.Queryable<WareHouseOrder>().Count());
        Assert.Equal(0, _data.Db.Queryable<StoreAllocationBatch>().Count());
        // 前面都没成，这个号还能用。最大数量正好能过。
        Assert.False(Ok(await Orders().CreateOrdersAsync(Hana, Request(id, null, (Orion, "P1", 99999m)))).Duplicate);

        async Task AssertRejectedAsync(int statusCode, string errorCode, CreateStoreAllocationRequest? request)
        {
            var result = await Orders().CreateOrdersAsync(Hana, request);
            Assert.Equal((false, statusCode, errorCode), (result.Success, result.StatusCode, result.ErrorCode));
        }
    }

    [Fact]
    public async Task 配货记录_新的在前_分页_每一批带它的订单()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var first = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "P1", 6m))));
        Tick();
        var second = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "P1", 2m), (Inala, "P1", 3m))));
        Tick();
        var third = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Inala, "P1", 1m))));

        var page = Ok(await Orders().GetBatchesAsync(1, 2));
        Assert.Equal((3, 1, 2), (page.Total, page.Page, page.PageSize));
        Assert.Equal([third.BatchGuid, second.BatchGuid], page.Items.Select(batch => batch.BatchGuid));
        Assert.All(page.Items, batch => Assert.False(batch.Duplicate));
        Assert.Equal(second.Orders, page.Items[1].Orders);
        Assert.Equal([Orion, Inala], page.Items[1].Orders.Select(order => order.StoreCode));

        var last = Ok(await Orders().GetBatchesAsync(2, 2));
        Assert.Equal(first.BatchGuid, Assert.Single(last.Items).BatchGuid);
        // 页码和页大小给了不对的数：按第 1 页、默认大小。
        Assert.Equal((1, 20), (Ok(await Orders().GetBatchesAsync(0, 0)).Page, Ok(await Orders().GetBatchesAsync(0, 0)).PageSize));
        Assert.Equal(50, Ok(await Orders().GetBatchesAsync(1, 999)).PageSize);
    }

    // ---- 配货单之后的路：拣货、打包、签收、入库 ----

    [Fact]
    public async Task 配货单走完拣货打包签收_开了库存的店签收后库存增加_没开的店照常签收不记库存()
    {
        // Orion 用新店模式（从 0 累加），数好算；Inala 没开库存。
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        AddWarehouseProduct("P1", minOrder: 6);
        AddWarehouseProduct("SET", minOrder: 1, productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        var batch = Ok(await Orders().CreateOrdersAsync(
            Hana, Request(null, (Orion, "P1", 12m), (Orion, "SET", 2m), (Inala, "P1", 6m))));
        var orion = batch.Orders.Single(order => order.StoreCode == Orion);
        var inala = batch.Orders.Single(order => order.StoreCode == Inala);

        // 拣货：两张配货单都在「已提交」里，要拣的数就是配的数。
        var picking = PickingPackingTestSupport.PickingService(_data.Db, Mock.Of<IProductWarehouseReactService>(), _data.Clock);
        var listed = await picking.ListOrdersAsync("submitted", null);
        Assert.True(listed.Success, listed.Message);
        Assert.Equal(
            new[] { inala.OrderGuid, orion.OrderGuid }.Order(),
            listed.Data!.Items.Select(item => item.OrderGuid).Order());
        var orionCarton = await PickPackAsync(orion.OrderGuid, ("P1", 12), ("SET", 2));
        var inalaCarton = await PickPackAsync(inala.OrderGuid, ("P1", 6));
        // 拣货提交把实拣数写进配货数量。
        Assert.Equal(
            [("P1", 12m, 12m), ("SET", 2m, 2m)],
            _data.Db.Queryable<WareHouseOrderDetails>().Where(detail => detail.OrderGUID == orion.OrderGuid).ToList()
                .OrderBy(detail => detail.ProductCode).Select(detail => (detail.ProductCode!, detail.Quantity ?? 0m, detail.AllocQuantity ?? 0m)));

        // 仓库照平时的做法填出库日期并标成已完成（配货中的单只能走这条路完成），发出；分店扫码签收。
        foreach (var order in batch.Orders)
        {
            var completed = await _data.Orders().UpdateOrderOutboundDateAsync(
                new UpdateOrderOutboundDateDto { OrderGuid = order.OrderGuid, OutboundDate = Day(1, 1), CompleteOrder = true });
            Assert.True(completed.Success, completed.Message);
        }
        var packing = Packing();
        Ok(await packing.DispatchCartonAsync(Wendy, orionCarton));
        Ok(await packing.DispatchCartonAsync(Wendy, inalaCarton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, orionCarton, new PackingReceiveCartonRequestDto()));
        Ok(await packing.ReceiveCartonAsync(Ian, inalaCarton, new PackingReceiveCartonRequestDto()));

        // Orion：签收触发按订单入库，P1 加 12 件，套装每个子项各加 2。只入了这一次，箱上没有另记调入。
        Assert.Equal(12m, _data.Stock("P1", storeCode: Orion)?.Quantity);
        Assert.All(children, child => Assert.Equal(2m, _data.Stock("SET", child, Orion)?.Quantity));
        Assert.Equal(InboundStatuses.Received, _data.Order(orion.OrderGuid).InboundStatus);
        var movements = _data.Movements(orion.OrderGuid);
        Assert.Equal(4, movements.Count);
        Assert.All(movements, movement => Assert.Equal((StoreStockMovementTypes.WarehouseOrder, false), (movement.MovementType, movement.IsReversal)));
        Assert.Empty(_data.Movements(orionCarton));
        // 配货单签收入库之后，来源标记还在。
        Assert.Equal(WareHouseOrderSources.HqAllocation, _data.Order(orion.OrderGuid).SourceType);

        // Inala 没开库存：箱照常签收，订单入库状态没动，一条流水、一行库存都没有。
        Assert.Equal(PackCartonStatuses.Sealed, _data.Db.Queryable<PackCarton>().First(row => row.CartonGUID == inalaCarton).Status);
        Assert.Equal(Inala, _data.Db.Queryable<PackCarton>().First(row => row.CartonGUID == inalaCarton).OwnerCode);
        Assert.Null(_data.Order(inala.OrderGuid).InboundStatus);
        Assert.Empty(_data.Movements(inala.OrderGuid));
        Assert.Empty(_data.Movements(inalaCarton));
        Assert.Equal(0, _data.Db.Queryable<StoreStock>().Where(row => row.StoreCode == Inala).Count());

        // 入库之后，配货矩阵里 Orion 这两格就是刚加上的数；Inala 还是没有库存数据。
        var items = Ok(await Matrix().GetMatrixAsync(new StoreAllocationMatrixQuery())).Items.ToDictionary(item => item.ProductCode);
        Assert.Equal((Orion, "accumulated", 12m), Cell(items["P1"]));
        Assert.Equal((Orion, "accumulated", 2m), Cell(items["SET"]));

        static (string, string, decimal) Cell(StoreAllocationItemDto item)
        {
            var cell = Assert.Single(item.Cells);
            return (cell.StoreCode, cell.Source, cell.Quantity);
        }

        // 照仓库的做法拣一张单：加入、开箱、每行拣够、封箱、提交。
        async Task<string> PickPackAsync(string orderGuid, params (string ProductCode, int Quantity)[] picks)
        {
            var sheet = await picking.JoinAsync(orderGuid, Alex);
            Assert.True(sheet.Success, sheet.Message);
            Assert.Equal(
                picks.Select(pick => (pick.ProductCode, (decimal)pick.Quantity)).Order(),
                sheet.Data!.Lines.Select(line => (line.ProductCode, line.OrderedQuantity)).Order());
            var carton = await picking.CreateCartonAsync(orderGuid, new WarehousePickingCreateCartonRequestDto(), Alex);
            Assert.True(carton.Success, carton.Message);
            foreach (var (productCode, quantity) in picks)
            {
                var line = sheet.Data.Lines.Single(item => item.ProductCode == productCode);
                var picked = await picking.SetLineTotalAsync(
                    orderGuid,
                    line.DetailGuid,
                    new WarehousePickingSetTotalRequestDto
                    {
                        Total = quantity,
                        ExpectedTotal = 0,
                        ClientRequestId = Guid.NewGuid(),
                        CartonGuid = carton.Data!.CartonGuid,
                    },
                    Alex);
                Assert.True(picked.Success, picked.Message);
            }
            var sealedCarton = await picking.SealCartonAsync(orderGuid, carton.Data!.CartonGuid, new WarehousePickingSealCartonRequestDto(), Alex);
            Assert.True(sealedCarton.Success, sealedCarton.Message);
            var submitted = await picking.SubmitAsync(orderGuid, Alex);
            Assert.True(submitted.Success, submitted.Message);
            return carton.Data.CartonGuid;
        }
    }

    [Fact]
    public async Task 订单列表_总部配货单带来源_分店自己下的单不带这个字段()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var allocated = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "P1", 6m)))).Orders[0].OrderGuid;
        var plain = _data.AddOrder(Day(12, 30), [("P1", 4m, (decimal?)null)], flowStatus: 1);
        var list = new StoreOrderListQueryStore(_data.Context, new EveryStore(), new NobodySignedIn());

        // 平常的那条查询，和按数量排序时走的另一条查询，都带。
        foreach (var sortBy in new[] { null, "totalQuantity" })
        {
            var page = await list.GetAsync(new StoreOrderListFilterDto { PageNumber = 1, PageSize = 20, SortBy = sortBy });

            Assert.Equal(2, page.Total);
            var allocatedItem = page.Items.Single(item => item.OrderGUID == allocated);
            Assert.Equal(WareHouseOrderSources.HqAllocation, allocatedItem.SourceType);
            Assert.Equal(6, allocatedItem.TotalQuantity);
            Assert.Contains("\"sourceType\":1", JsonSerializer.Serialize(allocatedItem, ApiJson));
            var plainItem = page.Items.Single(item => item.OrderGUID == plain);
            Assert.Null(plainItem.SourceType);
            Assert.DoesNotContain("sourceType", JsonSerializer.Serialize(plainItem, ApiJson));
        }
    }

    // ---- 夹具 ----

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private StoreAllocationGate Gate() => new(_data.Context, NullLogger<StoreAllocationGate>.Instance);

    private StoreAllocationMatrixService Matrix() => new(_data.Context, Gate(), new ConfigurationBuilder().Build(), _data.Clock);

    private StoreAllocationOrderService Orders() =>
        new(_data.Context, Gate(), _orderNumbers, _data.Clock, NullLogger<StoreAllocationOrderService>.Instance);

    /// <summary>接了库存的打包服务：签收触发第 1 批的按订单入库，调货按箱记流水。</summary>
    private PackingService Packing() =>
        new(
            _data.Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            _data.Clock,
            _data.Receipts,
            new PackingTransferStock(_data.Context, NullLogger<PackingTransferStock>.Instance, _data.Clock));

    private static T Ok<T>(StoreAllocationResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private static T Ok<T>(PackingResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private async Task<List<string>> CodesAsync(StoreAllocationMatrixQuery query) =>
        Ok(await Matrix().GetMatrixAsync(query)).Items.Select(item => item.ProductCode).ToList();

    private void Tick() => _data.Clock.Now = _data.Clock.Now.AddMinutes(1);

    private static ClaimsPrincipal Principal(params Claim[] claims) => new(new ClaimsIdentity(claims, "TestAuth"));

    private static string Json(object value) => JsonSerializer.Serialize(value, ApiJson);

    /// <summary>直接在 JSON 上去掉某个路径的菜单项；分组因此空了的，分组也去掉。</summary>
    private static string WithoutPath(string menuJson, string path)
    {
        var root = JsonNode.Parse(menuJson)!.AsArray();
        Strip(root);
        return root.ToJsonString(ApiJson);

        bool Strip(JsonArray nodes)
        {
            var removed = false;
            for (var index = nodes.Count - 1; index >= 0; index--)
            {
                var node = nodes[index]!.AsObject();
                if (node["path"]?.GetValue<string>() == path)
                {
                    nodes.RemoveAt(index);
                    removed = true;
                    continue;
                }
                if (node["children"] is JsonArray children && Strip(children))
                {
                    removed = true;
                    if (children.Count == 0)
                    {
                        nodes.RemoveAt(index);
                    }
                }
            }
            return removed;
        }
    }

    private static CreateStoreAllocationRequest Request(string? remarks, params (string StoreCode, string ProductCode, decimal Quantity)[] lines) =>
        Request(Guid.NewGuid().ToString(), remarks, lines);

    private static CreateStoreAllocationRequest Request(
        string clientRequestId, string? remarks, params (string StoreCode, string ProductCode, decimal Quantity)[] lines) =>
        new()
        {
            ClientRequestId = clientRequestId,
            Remarks = remarks,
            Lines = lines.Select(line => Line(line.StoreCode, line.ProductCode, line.Quantity)).ToList(),
        };

    private static StoreAllocationLineRequest Line(string storeCode, string productCode, decimal quantity) =>
        new() { StoreCode = storeCode, ProductCode = productCode, Quantity = quantity };

    /// <summary>再加几家店，返回全部在营业分店的编码（连同夹具自带的两家），按编码排。</summary>
    private List<string> AddStores(int count)
    {
        var codes = new List<string> { Orion, Inala };
        for (var index = 1; index <= count; index++)
        {
            var code = $"{2000 + index}";
            _data.AddStore(code, $"Store {code}");
            codes.Add(code);
        }
        return codes.Order(StringComparer.Ordinal).ToList();
    }

    private void Deactivate(string storeCode) =>
        _data.Db.Updateable<Store>().SetColumns(row => row.IsActive == false).Where(row => row.StoreCode == storeCode).ExecuteCommand();

    private void AddWarehouseProduct(
        string productCode,
        int? minOrder = 6,
        decimal retail = 5m,
        decimal import = 2m,
        bool active = true,
        string? category = null,
        int productType = 0)
    {
        _data.AddProduct(productCode, productType: productType);
        if (category != null)
        {
            _data.Db.Updateable<Product>()
                .SetColumns(row => row.WarehouseCategoryGUID == category)
                .Where(row => row.ProductCode == productCode)
                .ExecuteCommand();
        }
        _data.Db.Insertable(new WarehouseProduct
        {
            ProductCode = productCode,
            OEMPrice = retail,
            ImportPrice = import,
            MinOrderQuantity = minOrder,
            IsActive = active,
        }).ExecuteCommand();
    }

    private void AddCategory(string guid, string name, string? parent, int sort, string? chineseName = null, bool active = true) =>
        _data.Db.Insertable(new WarehouseCategory
        {
            CategoryGUID = guid,
            CategoryName = name,
            ChineseName = chineseName,
            ParentGUID = parent,
            SortOrder = sort,
            IsActive = active,
        }).ExecuteCommand();

    private void AddStock(
        string storeCode,
        string productCode,
        decimal quantity,
        decimal dailySales,
        int source = StoreStockSources.Counted,
        string setCodeId = "",
        bool oversold = false,
        bool active = true) =>
        _data.Db.Insertable(new StoreStock
        {
            StoreCode = storeCode,
            ProductCode = productCode,
            SetCodeId = setCodeId,
            Source = source,
            Quantity = quantity,
            IsOversold = oversold,
            Sales28Days = dailySales * 28m,
            AverageDailySales = dailySales,
            DaysOfCover = StoreStockCalculator.CoverDays(quantity, dailySales),
            IsActive = active,
            CreatedAtUtc = _data.Clock.GetUtcNow().UtcDateTime,
            UpdatedAtUtc = _data.Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommand();

    /// <param name="actual">实际到仓日期；还没到的为空。</param>
    /// <param name="estimated">预计到仓日期。</param>
    private void AddContainer(
        string code, string number, DateTime? actual, DateTime? estimated, params (string ProductCode, decimal Quantity)[] lines)
    {
        _data.Db.Insertable(new Container
        {
            ContainerCode = code,
            ContainerNumber = number,
            ActualArrivalDate = actual,
            EstimatedArrivalDate = estimated,
            Status = actual == null ? 1 : 2,
        }).ExecuteCommand();
        foreach (var (productCode, quantity) in lines)
        {
            _data.Db.Insertable(new ContainerDetail
            {
                ContainerCode = code,
                ProductCode = productCode,
                LoadingQuantity = quantity,
            }).ExecuteCommand();
        }
    }

    /// <summary>订单号一个接一个地给，不重复。</summary>
    private sealed class SequentialOrderNumbers : IOrderNumberGenerator
    {
        private int _next;

        public Task<string> GetNextOrderNoAsync() => Task.FromResult($"2027-{++_next:0000}");
    }

    /// <summary>第 failOnCall 次取订单号时失败：模拟整批写到一半出错。</summary>
    private sealed class FailingOrderNumbers(int failOnCall) : IOrderNumberGenerator
    {
        private int _calls;

        public Task<string> GetNextOrderNoAsync() =>
            ++_calls == failOnCall
                ? throw new InvalidOperationException("订单号生成失败")
                : Task.FromResult($"2027-9{_calls:000}");
    }

    private sealed class EveryStore : IStoreOrderAccessScope
    {
        public Task<IReadOnlyList<string>?> GetAccessibleStoreCodesAsync() => Task.FromResult<IReadOnlyList<string>?>(null);
    }

    private sealed class NobodySignedIn : IStoreOrderActorContext
    {
        public ClaimsPrincipal? User => null;

        public string ActorName => "System";

        public bool HasRole(string role) => false;
    }
}
