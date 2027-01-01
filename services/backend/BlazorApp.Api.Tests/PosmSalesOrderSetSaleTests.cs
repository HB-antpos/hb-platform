using System.Security.Claims;
using AutoMapper;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.PosmSalesOrders;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Mappings.Profiles.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 收银记录里的套装子项：按子项货号搜、明细和退货行显示、导出。
/// 同一组用例在 SQLite 和真实 SQL Server 上各跑一遍：列表的 SQL 批处理只有真库跑得到。
/// </summary>
public abstract class PosmSalesOrderSetSaleScenarios : IDisposable
{
    private protected PosmSalesOrderSetSaleScenarios(string? sqlServer)
    {
        Data = new StoreInventoryTestDatabase(sqlServer);
        Data.Posm.CodeFirst.InitTables<PaymentDetail>();
    }

    private protected StoreInventoryTestDatabase Data { get; }

    public void Dispose() => Data.Dispose();

    protected static DateTime Day(int day, int hour = 10) => new(2026, 12, day, hour, 0, 0);

    private protected PosmSalesOrderReactService Service => new(
        Data.PosmContext,
        Data.Context,
        new MapperConfiguration(config => config.AddProfile<ReactPosmSalesOrderProfile>(), NullLoggerFactory.Instance).CreateMapper(),
        NullLogger<PosmSalesOrderReactService>.Instance);

    protected async Task 按子项货号搜_只出卖过这个子项的单_件数只算这个子项Async()
    {
        Data.AddSetSaleColumns();
        var children = AddSet();
        // 同一张单里卖了两个子项：件数只算搜的那个。
        var child = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 2), ("SET", "c2", null, 4m, 5));
        Data.MarkSetSale(child, "c1", ProductSetSaleKinds.Child, children[0]);
        Data.MarkSetSale(child, "c2", ProductSetSaleKinds.Child, children[1]);
        // 扫的是主码、按价格认出来的子项。
        var byPrice = Data.AddTicket(Day(11), ("SET", "main", null, 4m, 1));
        Data.MarkSetSale(byPrice, "main", ProductSetSaleKinds.Child, children[0]);
        // 还没回填的小票：看扫的码。
        var unmarked = Data.AddTicket(Day(12), ("SET", "c1", null, 4m, 3));
        // 下面这些都不是卖的 01。
        var whole = Data.AddTicket(Day(13), ("SET", "main", null, 10m, 1));
        Data.MarkSetSale(whole, "main", ProductSetSaleKinds.WholeSet);
        var other = Data.AddTicket(Day(14), ("SET", "c2", null, 4m, 1));
        // 扫的是 c1 的码，但收单时记的是 02：以记的为准。
        var recordedOther = Data.AddTicket(Day(15), ("SET", "c1", null, 4m, 1));
        Data.MarkSetSale(recordedOther, "c1", ProductSetSaleKinds.Child, children[1]);

        var result = await SearchAsync("set-01");

        Assert.Equal(
            [$"{child} KI1/SET-01 x2", $"{byPrice} KI1/SET-01 x1", $"{unmarked} KI1/ x3"],
            Describe(result));
        Assert.Equal(3, result.Total);

        // 搜主货号：还是整个套装，所有单都在，件数是全部，不拆子项。
        Assert.Equal(
            [
                $"{child} KI1/ x7", $"{byPrice} KI1/ x1", $"{unmarked} KI1/ x3",
                $"{whole} KI1/ x1", $"{other} KI1/ x1", $"{recordedOther} KI1/ x1",
            ],
            Describe(await SearchAsync("KI1")));
    }

    protected async Task 扫子项的码也能搜_共用码和没分出子项的都出_整套的不算Async()
    {
        Data.AddSetSaleColumns();
        Data.AddProduct("SET", itemNumber: "KI1", barcode: "9300000000017", productType: 1, retailPrice: 10m);
        // 01 的码和主码一样；02、03 共用一个码。
        var children = Data.AddSetChildren("SET", 1, "9300000000017", "0930000000024", "0930000000024");
        var unresolved = Data.AddTicket(Day(10), ("SET", "0930000000024", null, 4m, 1));
        Data.MarkSetSale(unresolved, "0930000000024", ProductSetSaleKinds.Unresolved);
        var whole = Data.AddTicket(Day(11), ("SET", "9300000000017", null, 10m, 1));
        Data.MarkSetSale(whole, "9300000000017", ProductSetSaleKinds.WholeSet);
        var first = Data.AddTicket(Day(12), ("SET", "9300000000017", null, 4m, 1));
        Data.MarkSetSale(first, "9300000000017", ProductSetSaleKinds.Child, children[0]);

        Assert.Equal([$"{unresolved} KI1/ x1"], Describe(await SearchAsync("0930000000024")));
        // 手机相机会去掉条码开头的 0。
        Assert.Equal([$"{unresolved} KI1/ x1"], Describe(await SearchAsync("930000000024")));
        // 扫的是外箱的码：换算成单件的码再找，找到就停，不再试去掉 0 的写法。
        Assert.Equal([$"{unresolved} KI1/ x1"], Describe(await SearchAsync("10930000000021")));
        // 主码同时是 01 的码：整套卖的那单不能当成卖了 01。
        Assert.Equal([$"{first} KI1/SET-01 x1"], Describe(await SearchAsync("SET-01")));
        // 主码命中的是整个商品：三单都在，也不拆子项。
        Assert.Equal(
            [$"{unresolved} KI1/ x1", $"{whole} KI1/ x1", $"{first} KI1/ x1"],
            Describe(await SearchAsync("9300000000017")));
    }

    protected async Task 收银库还没加列_按扫的码搜_详情照常_不报错Async()
    {
        AddSet();
        var child = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 2));
        var refund = Data.AddTicket(Day(11), ("SET", "c2", null, 4m, 1));
        AddReturn(refund, "return-1", "SET", 4m, child);

        Assert.Equal([$"{child} KI1/ x2"], Describe(await SearchAsync("SET-01")));
        var detail = await DetailAsync(refund);
        Assert.Equal(["c2 x1"], detail.OrderDetails!.Select(Describe));
        Assert.Equal(["c1 x-1"], detail.ReturnDetails!.Select(Describe));
    }

    protected async Task 一品多码的副码_照旧只能按主商品搜Async()
    {
        Data.AddSetSaleColumns();
        Data.AddProduct("MULTI", itemNumber: "KI2", productType: 2);
        Data.AddSetChildren("MULTI", 2, "m1", "m2");
        Data.AddTicket(Day(10), ("MULTI", "m1", null, 4m, 1));

        Assert.Empty((await SearchAsync("MULTI-01")).Items);
        Assert.Single((await SearchAsync("KI2")).Items);
    }

    protected async Task 子项没录货号_关键词不会碰上那串系统编号_搜条码照样找得到Async()
    {
        Data.AddSetSaleColumns();
        Data.SetSystemItemNumber(AddSet()[0], "00112233445566778899aabbccddeeff");
        var sold = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 2));

        Assert.Empty((await SearchAsync("778899")).Items);
        Assert.Equal([$"{sold} KI1/ x2"], Describe(await SearchAsync("c1")));
    }

    protected async Task 详情_子项_整套_没分出_退货各显示各的Async()
    {
        Data.AddSetSaleColumns();
        var children = AddSet();
        Data.AddProduct("P1", itemNumber: "KI9");
        var sold = Data.AddTicket(
            Day(10), ("SET", "c1", null, 4m, 2), ("SET", "main", null, 10m, 1), ("SET", "c3", null, 4m, 1), ("P1", "9P1", null, 3m, 1));
        Data.MarkSetSale(sold, "c1", ProductSetSaleKinds.Child, children[0], "卖的时候的货号");
        Data.MarkSetSale(sold, "main", ProductSetSaleKinds.WholeSet);
        Data.MarkSetSale(sold, "c3", ProductSetSaleKinds.Unresolved);

        var detail = await DetailAsync(sold);
        Assert.Equal(
            ["9P1 x1", "c1 子项 卖的时候的货号 x2", "c3 没分出 共3个 x1", "main 整套 共3个 x1"],
            detail.OrderDetails!.Select(Describe).Order(StringComparer.Ordinal));
        Assert.Empty(detail.ReturnDetails!);
        Assert.All(detail.OrderDetails!, line => Assert.Equal(line.ProductCode == "P1" ? "KI9" : "KI1", line.ItemNumber));

        // 一张新单里夹着三行退货：一行跟着原小票，一行自己记过，一行没有原小票。
        var exchange = Data.AddTicket(Day(12), ("P1", "9P1", null, 3m, 1));
        AddReturn(exchange, "return-1", "SET", 7.5m, sold, quantity: 2m);
        AddReturn(exchange, "return-2", "SET", 4m, sold);
        Data.Posm.Updateable<SalesReturnRecordSetSale>()
            .SetColumns(row => row.SetSaleKind == (byte)ProductSetSaleKinds.Child)
            .SetColumns(row => row.SetCodeId == children[1])
            .SetColumns(row => row.SetItemNumber == children[1])
            .Where(row => row.ReturnDetailGuid == "return-2")
            .ExecuteCommand();
        AddReturn(exchange, "return-3", "P1", 6m, null, quantity: 2m);

        detail = await DetailAsync(exchange);
        Assert.Equal(["9P1 x1"], detail.OrderDetails!.Select(Describe));
        Assert.Equal(
            [" x-2", "c1 子项 SET-02 x-1", "c1 子项 卖的时候的货号 x-2"],
            detail.ReturnDetails!.Select(Describe).Order(StringComparer.Ordinal));
        var followed = detail.ReturnDetails!.Single(line => line.Quantity == -2 && line.ProductCode == "SET");
        Assert.Equal((4m, -7.5m, sold, (DateTime?)Day(10), "KI1"),
            (followed.UnitPrice, followed.ActualAmount, followed.OriginalOrderGuid, followed.OriginalOrderTime, followed.ItemNumber));
        var unlinked = detail.ReturnDetails!.Single(line => line.ProductCode == "P1");
        // 没有原小票：名称用主档的，单价按退款金额除以数量。
        Assert.Equal(("商品 P1", 3m, -6m, null, null),
            (unlinked.ProductName, unlinked.UnitPrice, unlinked.ActualAmount, unlinked.OriginalOrderGuid, unlinked.OriginalOrderTime));
        Assert.True(detail.Order!.HasRefundItems);
    }

    protected async Task 详情_旧收银的退款单本来就是负数明细_退货行不重复列Async()
    {
        Data.AddSetSaleColumns();
        var children = AddSet();
        var sold = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 1));
        var refund = Data.AddTicket(Day(11), ("SET", "c1", null, 4m, -1));
        Data.MarkSetSale(refund, "c1", ProductSetSaleKinds.Child, children[0]);
        Data.Posm.Updateable<SalesOrder>().SetColumns(order => order.Status == 3).Where(order => order.OrderGuid == refund).ExecuteCommand();
        // 旧收银在退货表里也记一行，行号和明细不一样。
        AddReturn(refund, "return-1", "SET", 4m, sold);

        var detail = await DetailAsync(refund);

        Assert.Equal(["c1 子项 SET-01 x-1"], detail.OrderDetails!.Select(Describe));
        Assert.Empty(detail.ReturnDetails!);
    }

    protected async Task 旧收银又卖又退的单_同一件退货只列一次_真有两件的照列Async()
    {
        Data.AddSetSaleColumns();
        var children = AddSet();
        Data.AddProduct("P1", itemNumber: "KI9");
        var sold = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 1));
        // 旧收银：退的那件在明细里是负数行，退货表里又记一行，行号和明细不一样，商品编码还带空格、大小写不同。
        var exchange = Data.AddTicket(Day(11), ("P1", "9P1", null, 3m, 1), ("SET", "c1", null, 4m, -1));
        Data.MarkSetSale(exchange, "c1", ProductSetSaleKinds.Child, children[0]);
        AddReturn(exchange, "return-1", "set ", 4m, sold);
        var other = Data.AddTicket(Day(12), ("P1", "9P1", null, 3m, 1), ("SET", "c1", null, 4m, -1));
        AddReturn(other, "return-2", "SET", 4m, sold);
        // 这个商品只有退货表里有，明细里没有负数行：照列。
        AddReturn(other, "return-3", "P1", 3m, null);

        var detail = await DetailAsync(exchange);
        Assert.Equal(["9P1 x1", "c1 子项 SET-01 x-1"], detail.OrderDetails!.Select(Describe).Order(StringComparer.Ordinal));
        Assert.Empty(detail.ReturnDetails!);
        Assert.True(detail.Order!.HasRefundItems);
        Assert.Equal("P1", Assert.Single((await DetailAsync(other)).ReturnDetails!).ProductCode);

        var rows = await Service.GetSalesOrderExportAsync(new PosmSalesOrderQueryParams
        {
            StartDate = Day(11), EndDate = Day(12), SortField = "orderTime", SortDirection = "asc",
        });
        Assert.Equal([exchange, other], rows.Select(row => row.Order!.OrderGuid));
        Assert.Equal(["", "P1"], rows.Select(row => string.Join(",", row.ReturnDetails!.Select(line => line.ProductCode))));
        // 退货并到负数明细里了，还是一张含退货的单，和列表上的标记一样。
        Assert.All(rows, row => Assert.True(row.Order!.HasRefundItems));
    }

    protected async Task 导出_和列表同样的筛选和顺序_带子项和退货行Async()
    {
        Data.AddSetSaleColumns();
        var children = AddSet();
        var sold = Data.AddTicket(Day(10), ("SET", "c1", null, 4m, 2), ("SET", "main", null, 10m, 1));
        Data.MarkSetSale(sold, "c1", ProductSetSaleKinds.Child, children[0]);
        Data.MarkSetSale(sold, "main", ProductSetSaleKinds.WholeSet);
        var exchange = Data.AddTicket(Day(11), ("SET", "c2", null, 4m, 1));
        Data.MarkSetSale(exchange, "c2", ProductSetSaleKinds.Child, children[1]);
        AddReturn(exchange, "return-1", "SET", 4m, sold);
        Data.AddTicket(Day(20), ("SET", "c1", null, 4m, 1));

        var rows = await Service.GetSalesOrderExportAsync(new PosmSalesOrderQueryParams
        {
            StartDate = Day(10), EndDate = Day(12), SortField = "orderTime", SortDirection = "desc", PageNumber = 9, PageSize = 1,
        });

        // 页码、每页条数不管用：导出就是全部。
        Assert.Equal([exchange, sold], rows.Select(row => row.Order!.OrderGuid));
        Assert.Equal(["Orion", "Orion"], rows.Select(row => row.Order!.BranchName));
        Assert.Equal([true, false], rows.Select(row => row.Order!.HasRefundItems));
        Assert.Equal(["c2 子项 SET-02 x1"], rows[0].OrderDetails!.Select(Describe));
        Assert.Equal(["c1 子项 SET-01 x-1"], rows[0].ReturnDetails!.Select(Describe));
        Assert.Equal(["c1 子项 SET-01 x2", "main 整套 共3个 x1"], rows[1].OrderDetails!.Select(Describe).Order(StringComparer.Ordinal));
        Assert.Empty(rows[1].ReturnDetails!);

        // 关键词一样管用。
        var searched = await Service.GetSalesOrderExportAsync(new PosmSalesOrderQueryParams { StartDate = Day(10), EndDate = Day(12), Keyword = "SET-02" });
        Assert.Equal(exchange, Assert.Single(searched).Order!.OrderGuid);
    }

    protected IReadOnlyList<string> AddSet()
    {
        Data.AddProduct("SET", itemNumber: "KI1", barcode: "main", productType: 1, retailPrice: 10m);
        return Data.AddSetChildren("SET", 1, "c1", "c2", "c3");
    }

    private void AddReturn(string returnTicket, string returnGuid, string productCode, decimal amount, string? soldTicket, decimal quantity = 1m) =>
        Data.Posm.Insertable(new SalesReturnRecord
        {
            ReturnDetailGuid = returnGuid,
            ReturnOrderGuid = returnTicket,
            OriginalOrderGuid = soldTicket ?? string.Empty,
            // 原小票里扫 c1 的那一行。
            OriginalOrderDetailGuid = soldTicket == null
                ? string.Empty
                : Data.Posm.Queryable<SalesOrderDetail>().First(row => row.OrderGuid == soldTicket && row.Barcode == "c1").OrderDetailGuid,
            ProductCode = productCode,
            ReturnQuantity = quantity,
            ReturnAmount = amount,
        }).ExecuteCommand();

    private Task<PosmSalesOrderListResultDto> SearchAsync(string keyword) =>
        Service.GetSalesOrderListAsync(new PosmSalesOrderQueryParams { StartDate = Day(1), EndDate = Day(31), Keyword = keyword, PageSize = 50 });

    private async Task<PosmSalesOrderDetailResponse> DetailAsync(string orderGuid)
    {
        var result = await Service.GetSalesOrderDetailAsync(orderGuid);
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    /// <summary>「单号 主货号/子项货号 x件数」，按下单时间从早到晚。搜出来却没有命中商品的单也要列出来，那是搜多了。</summary>
    private static List<string> Describe(PosmSalesOrderListResultDto result)
    {
        Assert.Equal(result.Items.Count, result.Total);
        return result.Items
            .SelectMany(order => order.MatchedProducts is { Count: > 0 } products
                ? products.Select(product => $"{order.OrderGuid} {product.ItemNumber}/{product.SetItemNumber} x{product.Quantity}")
                : [$"{order.OrderGuid} 没有命中商品"])
            .ToList();
    }

    /// <summary>「扫的码 标记 子项货号或子项数 x数量」。</summary>
    private static string Describe(PosmSalesOrderDetailDto line) =>
        line.Barcode
        + line.SetSaleKind switch
        {
            ProductSetSaleKinds.Child => $" 子项 {line.SetItemNumber}",
            ProductSetSaleKinds.WholeSet => $" 整套 共{line.SetChildCount}个",
            ProductSetSaleKinds.Unresolved => $" 没分出 共{line.SetChildCount}个",
            _ => string.Empty,
        }
        + $" x{line.Quantity}";
}

public sealed class PosmSalesOrderSetSaleTests() : PosmSalesOrderSetSaleScenarios(null)
{
    [Fact]
    public Task 按子项货号搜_只出卖过这个子项的单_件数只算这个子项() => 按子项货号搜_只出卖过这个子项的单_件数只算这个子项Async();

    [Fact]
    public Task 扫子项的码也能搜_共用码和没分出子项的都出_整套的不算() => 扫子项的码也能搜_共用码和没分出子项的都出_整套的不算Async();

    [Fact]
    public Task 收银库还没加列_按扫的码搜_详情照常_不报错() => 收银库还没加列_按扫的码搜_详情照常_不报错Async();

    [Fact]
    public Task 一品多码的副码_照旧只能按主商品搜() => 一品多码的副码_照旧只能按主商品搜Async();

    [Fact]
    public Task 子项没录货号_关键词不会碰上那串系统编号_搜条码照样找得到() => 子项没录货号_关键词不会碰上那串系统编号_搜条码照样找得到Async();

    [Fact]
    public Task 详情_子项_整套_没分出_退货各显示各的() => 详情_子项_整套_没分出_退货各显示各的Async();

    [Fact]
    public Task 详情_旧收银的退款单本来就是负数明细_退货行不重复列() => 详情_旧收银的退款单本来就是负数明细_退货行不重复列Async();

    [Fact]
    public Task 旧收银又卖又退的单_同一件退货只列一次_真有两件的照列() => 旧收银又卖又退的单_同一件退货只列一次_真有两件的照列Async();

    [Fact]
    public Task 导出_和列表同样的筛选和顺序_带子项和退货行() => 导出_和列表同样的筛选和顺序_带子项和退货行Async();

    [Fact]
    public async Task 导出_超过上限整个拒绝_不会只给一部分()
    {
        Data.Posm.Ado.ExecuteCommand($"""
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= {PosmSalesOrderListRules.MaxExportOrders})
            INSERT INTO sales_order (OrderGuid, BranchCode, OrderTime, Status) SELECT 'many-' || i, '{StoreCode}', '2026-12-10 10:00:00', 1 FROM n;
            """);
        var query = new PosmSalesOrderQueryParams { StartDate = Day(10), EndDate = Day(10) };

        var rejected = await Assert.ThrowsAsync<PosmSalesOrderQueryRejectedException>(() => Service.GetSalesOrderExportAsync(query));

        Assert.Equal(PosmSalesOrderListRules.ErrorExportTooManyOrders, rejected.ErrorCode);
        Assert.Contains("10001", rejected.Message);

        // 正好到上限的能导。
        Data.Posm.Deleteable<SalesOrder>().Where(order => order.OrderGuid == "many-1").ExecuteCommand();
        Assert.Equal(PosmSalesOrderListRules.MaxExportOrders, (await Service.GetSalesOrderExportAsync(query)).Count);
    }

    [Theory]
    [InlineData(null, "Admin", null, true)]
    [InlineData(OtherStoreCode, "Admin", null, true)]
    [InlineData(null, "StoreManager", StoreCode, true)]
    [InlineData(StoreCode, "StoreManager", null, true)]
    [InlineData(OtherStoreCode, "StoreManager", null, false)]
    public async Task 列表和导出的分店范围一样_指定别人的分店给空结果(string? requested, string role, string? expectedScope, bool queried)
    {
        Data.Db.Insertable(new UserStore { UserStoreGUID = "us-1", UserGUID = "u-lily", StoreGUID = $"store-{StoreCode}" }).ExecuteCommand();
        var seen = new List<PosmSalesOrderQueryParams>();
        var service = new Mock<IPosmSalesOrderReactService>();
        service.Setup(item => item.GetSalesOrderListAsync(It.IsAny<PosmSalesOrderQueryParams>()))
            .Callback<PosmSalesOrderQueryParams>(seen.Add).ReturnsAsync(new PosmSalesOrderListResultDto());
        service.Setup(item => item.GetSalesOrderExportAsync(It.IsAny<PosmSalesOrderQueryParams>()))
            .Callback<PosmSalesOrderQueryParams>(seen.Add).ReturnsAsync([]);
        var controller = new PosmSalesOrderController(
            service.Object, Mock.Of<ITaxInvoiceService>(), Data.Context, NullLogger<PosmSalesOrderController>.Instance)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("userId", "u-lily"), new Claim(ClaimTypes.Role, role)], "test")),
                },
            },
        };
        PosmSalesOrderQueryParams Query() => new() { StartDate = Day(1), EndDate = Day(2), BranchCode = requested };

        Assert.IsType<OkObjectResult>(await controller.GetSalesOrderList(Query()));
        Assert.IsType<OkObjectResult>(await controller.GetSalesOrderExport(Query()));

        Assert.Equal(queried ? 2 : 0, seen.Count);
        Assert.All(seen, query => Assert.Equal((requested, expectedScope), (query.BranchCode, query.BranchCodes?.Single())));
    }
}

[Trait("Category", "SQL")]
public sealed class PosmSalesOrderSetSaleSqlServerTests()
    : PosmSalesOrderSetSaleScenarios(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable))
{
    [StoreInventorySqlServerFact]
    public Task 按子项货号搜_只出卖过这个子项的单_件数只算这个子项() => 按子项货号搜_只出卖过这个子项的单_件数只算这个子项Async();

    [StoreInventorySqlServerFact]
    public Task 扫子项的码也能搜_共用码和没分出子项的都出_整套的不算() => 扫子项的码也能搜_共用码和没分出子项的都出_整套的不算Async();

    [StoreInventorySqlServerFact]
    public Task 收银库还没加列_按扫的码搜_详情照常_不报错() => 收银库还没加列_按扫的码搜_详情照常_不报错Async();

    [StoreInventorySqlServerFact]
    public Task 一品多码的副码_照旧只能按主商品搜() => 一品多码的副码_照旧只能按主商品搜Async();

    [StoreInventorySqlServerFact]
    public Task 子项没录货号_关键词不会碰上那串系统编号_搜条码照样找得到() => 子项没录货号_关键词不会碰上那串系统编号_搜条码照样找得到Async();

    [StoreInventorySqlServerFact]
    public Task 详情_子项_整套_没分出_退货各显示各的() => 详情_子项_整套_没分出_退货各显示各的Async();

    [StoreInventorySqlServerFact]
    public Task 详情_旧收银的退款单本来就是负数明细_退货行不重复列() => 详情_旧收银的退款单本来就是负数明细_退货行不重复列Async();

    [StoreInventorySqlServerFact]
    public Task 旧收银又卖又退的单_同一件退货只列一次_真有两件的照列() => 旧收银又卖又退的单_同一件退货只列一次_真有两件的照列Async();

    [StoreInventorySqlServerFact]
    public Task 导出_和列表同样的筛选和顺序_带子项和退货行() => 导出_和列表同样的筛选和顺序_带子项和退货行Async();
}
