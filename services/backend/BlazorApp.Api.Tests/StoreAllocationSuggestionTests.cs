using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 配货矩阵的建议配货量（方案 3.10）：数字来自订货推荐（第 3 批）的公式、最小订货量和别店好卖，
/// 这里只测配货这一层自己的决定：哪些店、哪些商品给建议，覆盖天数用谁的，已订未到怎么算，和订货推荐那一页对不对得上。
/// 公式本身、预计日均、别店好卖的门槛在第 3 批的测试里。
/// 时钟停在悉尼 2027-01-01 14:30，库存算到 2027-01-01；默认参数是订货周期 14 + 到货 7 + 安全 7 = 覆盖 28 天。
/// </summary>
public sealed class StoreAllocationSuggestionTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;
    private const string Warehouse = StoreReorderTestDatabase.Warehouse;

    private static readonly StoreAllocationActor Hana = new("u-hana", "Hana Mori", "hana");

    /// <summary>和接口一样的输出口径：驼峰、空值不输出。</summary>
    private static readonly JsonSerializerOptions ApiJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly StoreReorderTestDatabase _db = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    private StoreAllocationGate Gate() => new(Data.Context, NullLogger<StoreAllocationGate>.Instance);

    private StoreAllocationSuggestionService Suggestions() => new(Data.Context, Gate(), _db.Forecasts, _db.Inners, _db.Finder);

    private async Task<StoreAllocationSuggestionsDto> SuggestAsync(params string[] productCodes)
    {
        var result = await Suggestions().GetSuggestionsAsync(new StoreAllocationSuggestionRequest { ProductCodes = productCodes.ToList() });
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    /// <summary>一个仓库商品：主档上的供应商默认就是仓库。</summary>
    private void AddWarehouseProduct(string productCode, int? minOrder = 12, bool listed = true, string? supplierCode = Warehouse)
    {
        Data.AddProduct(productCode, supplierCode: supplierCode);
        _db.AddWarehouseProduct(productCode, minOrder, listed);
    }

    /// <summary>这家店有 quantity 件、近 28 天卖了 sold 件。</summary>
    private void Stocked(string productCode, decimal quantity, int sold, string storeCode = Orion)
    {
        _db.SetStock(productCode, quantity, storeCode: storeCode);
        if (sold > 0)
        {
            _db.AddRecentSales(productCode, sold, storeCode);
        }
    }

    private void SetDays(string supplierCode, string storeCode, int cycle, int lead, int safety) =>
        Data.Db.Insertable(new LocalSupplierReorderSetting
        {
            SupplierCode = supplierCode,
            StoreCode = storeCode,
            OrderCycleDays = cycle,
            LeadTimeDays = lead,
            SafetyDays = safety,
            UpdatedAtUtc = Data.Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommand();

    private static StoreAllocationSuggestionDto Cell(StoreAllocationSuggestionsDto result, string productCode, string storeCode = Orion) =>
        Assert.Single(result.Suggestions, cell => cell.ProductCode == productCode && cell.StoreCode == storeCode);

    // ---- 入口 ----

    [Fact]
    public async Task 没有分店启用库存_接口不开()
    {
        AddWarehouseProduct("W1");

        var closed = await Suggestions().GetSuggestionsAsync(new StoreAllocationSuggestionRequest { ProductCodes = ["W1"] });

        Assert.Equal((false, 409, StoreAllocationErrorCodes.NotAvailable), (closed.Success, closed.StatusCode, closed.ErrorCode));
    }

    [Fact]
    public async Task 一次最多一百个商品_没给商品时什么都不返回()
    {
        Data.Enable();

        var tooMany = await Suggestions().GetSuggestionsAsync(
            new StoreAllocationSuggestionRequest { ProductCodes = Enumerable.Range(1, 101).Select(index => $"P{index}").ToList() });
        Assert.Equal((false, 400, StoreAllocationErrorCodes.InvalidRequest), (tooMany.Success, tooMany.StatusCode, tooMany.ErrorCode));

        // 重复的、空白的不算数：正好一百个不同的编码可以。
        var codes = Enumerable.Range(1, 100).Select(index => $"P{index}").Append(" p1 ").Append(" ").ToList();
        Assert.True((await Suggestions().GetSuggestionsAsync(new StoreAllocationSuggestionRequest { ProductCodes = codes })).Success);

        foreach (var request in new StoreAllocationSuggestionRequest?[] { null, new(), new() { ProductCodes = [] } })
        {
            var empty = await Suggestions().GetSuggestionsAsync(request);
            Assert.True(empty.Success);
            Assert.Equal((0, 0, 0), (empty.Data!.Stores.Count, empty.Data.Products.Count, empty.Data.Suggestions.Count));
        }
    }

    // ---- 有库存数据的格子 ----

    [Fact]
    public async Task 有库存数据的格子_库存4日均1点5覆盖28天最小订货量12_建议48_和订货推荐那一页是同一个数()
    {
        Data.Enable();
        AddWarehouseProduct("W1", minOrder: 12);
        Stocked("W1", 4m, 42);

        var result = await SuggestAsync("W1");

        var store = Assert.Single(result.Stores);
        Assert.Equal((Orion, 14, 7, 7, 28), (store.StoreCode, store.OrderCycleDays, store.LeadTimeDays, store.SafetyDays, store.CoverDays));
        Assert.Equal([new StoreAllocationSuggestionProductDto("W1", 12)], result.Products);
        var cell = Assert.Single(result.Suggestions);
        // 目标 1.5 × 28 = 42，缺 38，按 12 向上取整。
        Assert.Equal(("W1", Orion, 48, 1.5m), (cell.ProductCode, cell.StoreCode, cell.Quantity, cell.ForecastDailySales));
        Assert.Null(cell.OnOrderQuantity);
        Assert.Null(cell.SellsElsewhere);
        Assert.Null(cell.SellingStoreCount);

        // 同一家店同一个商品，分店自己在订货推荐里看到的也是这个数。
        await _db.RunAsync();
        Assert.Equal(cell.Quantity, _db.Suggestion("W1")!.SuggestedQuantity);
    }

    [Fact]
    public async Task 套装按套算_库存折合套数_和订货推荐那一页是同一个数()
    {
        Data.Enable();
        Data.AddProduct("SET", productType: 1);
        _db.AddWarehouseProduct("SET", 12);
        var children = Data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        _db.SetStock("SET", 6m, children[0]);
        _db.SetStock("SET", 6m, children[1]);
        _db.SetStock("SET", 0m, children[2]);
        // 销量记在主商品上，是各子项合计的件数：126 件 = 42 套。
        _db.AddRecentSales("SET", 126);

        var cell = Cell(await SuggestAsync("SET"), "SET");

        // 库存 12 件折合 4 套，每套日均 1.5 → 目标 42 套，缺 38 套，按 12 套取整。
        Assert.Equal((48, 1.5m), (cell.Quantity, cell.ForecastDailySales));
        await _db.RunAsync();
        Assert.Equal(cell.Quantity, _db.Suggestion("SET")!.SuggestedQuantity);
    }

    [Fact]
    public async Task 库存够卖的格子不返回_卖超的库存按0算()
    {
        Data.Enable();
        AddWarehouseProduct("ENOUGH");
        Stocked("ENOUGH", 60m, 42);
        AddWarehouseProduct("NOSALES");
        Stocked("NOSALES", 0m, 0);
        AddWarehouseProduct("OVERSOLD");
        Stocked("OVERSOLD", -7m, 42);

        var result = await SuggestAsync("ENOUGH", "NOSALES", "OVERSOLD");

        // 够卖的、没卖过的都没什么可建议的；三个商品都算过，生效的最小订货量照样带回去。
        Assert.Equal(["ENOUGH", "NOSALES", "OVERSOLD"], result.Products.Select(product => product.ProductCode));
        var cell = Assert.Single(result.Suggestions);
        // 不为了补那 −7 多配：目标 42，按 12 取整是 48。照 −7 算的话缺 49，会取整成 60。
        Assert.Equal(("OVERSOLD", 48), (cell.ProductCode, cell.Quantity));
    }

    // ---- 已订未到 ----

    [Fact]
    public async Task 已订未到的先扣掉_补够了的建议量是0_在路上的数量带回去()
    {
        Data.Enable();
        foreach (var code in new[] { "PART", "FULL", "SPARE" })
        {
            AddWarehouseProduct(code);
        }
        Stocked("PART", 4m, 42);
        Stocked("FULL", 4m, 42);
        Stocked("SPARE", 60m, 42);
        // 已提交还没发的仓库订单：订货数量就是在路上的数量。
        Data.AddOrder(Today, [("PART", 24m, null), ("FULL", 48m, null), ("SPARE", 12m, null)], flowStatus: 1);

        var result = await SuggestAsync("PART", "FULL", "SPARE");

        // 缺 38，路上 24，还差 14 → 按 12 取整。
        Assert.Equal((24, 24m), (Cell(result, "PART").Quantity, Cell(result, "PART").OnOrderQuantity));
        // 路上的货补够了：不用再配，但要让总部看到已经订了多少。
        Assert.Equal((0, 48m), (Cell(result, "FULL").Quantity, Cell(result, "FULL").OnOrderQuantity));
        // 库存本来就够：同样只带在路上的数量。
        Assert.Equal((0, 12m), (Cell(result, "SPARE").Quantity, Cell(result, "SPARE").OnOrderQuantity));
    }

    [Fact]
    public async Task 生成配货单之后_同一格不再建议配第二遍()
    {
        Data.Db.CodeFirst.InitTables(typeof(StoreAllocationBatch), typeof(StoreAllocationBatchOrder));
        Data.Enable();
        AddWarehouseProduct("W1");
        Stocked("W1", 4m, 42);
        Assert.Equal(48, Cell(await SuggestAsync("W1"), "W1").Quantity);

        var orders = new StoreAllocationOrderService(
            Data.Context, Gate(), new OrderNumbers(), Data.Clock, NullLogger<StoreAllocationOrderService>.Instance);
        var created = await orders.CreateOrdersAsync(Hana, new CreateStoreAllocationRequest
        {
            ClientRequestId = Guid.NewGuid().ToString(),
            Lines = [new StoreAllocationLineRequest { StoreCode = Orion, ProductCode = "W1", Quantity = 48m }],
        });
        Assert.True(created.Success, $"{created.ErrorCode} {created.Message}");

        // 配货单是一张已提交的仓库订单：还没发出就已经算在「已订未到」里。
        var after = Cell(await SuggestAsync("W1"), "W1");
        Assert.Equal((0, 48m), (after.Quantity, after.OnOrderQuantity));
    }

    [Fact]
    public async Task 取建议量的那几秒里有店点了入库_这批货不会既不算在路上又没进库存()
    {
        Data.Enable();
        AddWarehouseProduct("W1");
        _db.AddRecentSales("W1", 42);
        // 这家店的 4 件是照页面的做法入库入出来的：后面再入库，库存才是接着往上加，不是被重算冲掉。
        StoreReorderTestDatabase.Success(await Data.ReceiveAsync("order", Data.AddOrder(Today.AddDays(-2), [("W1", 4m, 4m)])));
        Assert.Equal(4m, Data.Stock("W1")!.Quantity);
        // 仓库发出的 24 件到店了，还没点入库：算已订未到。缺 38，路上 24，还差 14 → 24。
        var arrival = Data.AddOrder(Today, [("W1", 24m, 24m)]);
        var before = Cell(await SuggestAsync("W1"), "W1");
        Assert.Equal((24, 24m), (before.Quantity, before.OnOrderQuantity));

        // 这一次读数读到一半（正在取销量），店里点了入库：库存变成 28，这批货不再算在路上。
        var service = new StoreAllocationSuggestionService(
            Data.Context,
            Gate(),
            new ForecastsMeanwhile(_db.Forecasts, async () => StoreReorderTestDatabase.Success(await Data.ReceiveAsync("order", arrival))),
            _db.Inners,
            _db.Finder);
        var result = await service.GetSuggestionsAsync(new StoreAllocationSuggestionRequest { ProductCodes = ["W1"] });

        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        Assert.Equal(28m, Data.Stock("W1")!.Quantity);
        var cell = Cell(result.Data!, "W1");
        // 按入库之后的库存算：目标 42，库存 28，缺 14 → 24，没有在路上的了。
        // 库存读在单据前面的话，读到的是入库前的 4 件、单据却已经入了库，这批货两头都没算上，会建议 48，多配一整批。
        Assert.Equal(24, cell.Quantity);
        Assert.Null(cell.OnOrderQuantity);
    }

    [Fact]
    public async Task 页面翻走了_请求被掐掉_服务不再往下读()
    {
        Data.Enable();
        AddWarehouseProduct("W1");
        Stocked("W1", 4m, 42);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Suggestions().GetSuggestionsAsync(
            new StoreAllocationSuggestionRequest { ProductCodes = ["W1"] }, new CancellationToken(canceled: true)));
    }

    // ---- 哪些店、哪些商品给建议 ----

    [Fact]
    public async Task 只有启用了库存_已经算过_不是新店的分店才给建议量()
    {
        Data.Enable(storeCode: Orion);
        // 新店模式：没有销量可依据，由总部手填。
        Data.Enable(storeCode: Inala, isNewStore: true);
        // 没启用库存。
        Data.AddStore("2001", "Kotara");
        // 刚启用、还没算完。
        Data.AddStore("2002", "Maitland");
        Data.Enable(storeCode: "2002", calculated: false);
        AddWarehouseProduct("W1");
        foreach (var storeCode in new[] { Orion, Inala, "2001", "2002" })
        {
            Stocked("W1", 4m, 42, storeCode);
        }

        var result = await SuggestAsync("W1");

        Assert.Equal([Orion], result.Stores.Select(store => store.StoreCode));
        Assert.Equal([Orion], result.Suggestions.Select(cell => cell.StoreCode));
    }

    [Fact]
    public async Task 仓库下架_主档停用_不是仓库商品的不给_本店下架的只有那家店不给()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseProduct("PAUSED", listed: false);
        AddWarehouseProduct("OFF");
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "OFF").ExecuteCommand();
        // 仓库档案里没有：不是这一页的商品。
        Data.AddProduct("LOCAL", supplierCode: StoreReorderTestDatabase.Supplier);
        AddWarehouseProduct("DELISTED");
        _db.AddStorePrice("DELISTED", 2m, isActive: false, storeCode: Orion);
        AddWarehouseProduct("OK");
        foreach (var code in new[] { "PAUSED", "OFF", "LOCAL", "DELISTED", "OK" })
        {
            Stocked(code, 4m, 42, Orion);
            Stocked(code, 4m, 42, Inala);
        }

        var result = await SuggestAsync("PAUSED", "OFF", "LOCAL", "DELISTED", "OK", "MISSING");

        Assert.Equal(["DELISTED", "OK"], result.Products.Select(product => product.ProductCode));
        Assert.Equal(
            [("DELISTED", Inala), ("OK", Orion), ("OK", Inala)],
            result.Suggestions
                .OrderBy(cell => cell.ProductCode, StringComparer.Ordinal)
                .ThenBy(cell => cell.StoreCode, StringComparer.Ordinal)
                .Select(cell => (cell.ProductCode, cell.StoreCode)));
    }

    // ---- 覆盖天数 ----

    [Fact]
    public async Task 覆盖天数用仓库的参数_分店单独设过的用分店的_不看商品主档上写的供应商()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        // 仓库对所有分店：7 + 3 + 4 = 14 天；Inala 自己设了 14 + 2 + 5 = 21 天。
        SetDays(Warehouse, string.Empty, 7, 3, 4);
        SetDays(Warehouse, Inala, 14, 2, 5);
        // 另一个供应商的参数不该用到配货上。
        SetDays(StoreReorderTestDatabase.Supplier, string.Empty, 30, 10, 10);
        AddWarehouseProduct("W1");
        // 仓库档案里有、主档上的供应商却写成了别家：配的还是仓库的货。
        AddWarehouseProduct("W2", supplierCode: StoreReorderTestDatabase.Supplier);
        foreach (var code in new[] { "W1", "W2" })
        {
            Stocked(code, 4m, 42, Orion);
            Stocked(code, 4m, 42, Inala);
        }

        var result = await SuggestAsync("W1", "W2");

        Assert.Equal(
            [(Orion, 7, 3, 4, 14), (Inala, 14, 2, 5, 21)],
            result.Stores.Select(store => (store.StoreCode, store.OrderCycleDays, store.LeadTimeDays, store.SafetyDays, store.CoverDays)));
        foreach (var code in new[] { "W1", "W2" })
        {
            // Orion：目标 1.5 × 14 = 21，缺 17 → 24。Inala：目标 1.5 × 21 = 31.5，缺 27.5 → 36。
            Assert.Equal(24, Cell(result, code, Orion).Quantity);
            Assert.Equal(36, Cell(result, code, Inala).Quantity);
        }
    }

    [Fact]
    public async Task 各店按自己库存算到的那一天算_销量看到它的前一天()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        // Inala 昨晚的重算还没跑：库存停在前一天。
        var yesterday = Today.AddDays(-1);
        Data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.StockDate == yesterday).Where(row => row.StoreCode == Inala).ExecuteCommand();
        AddWarehouseProduct("W1");
        _db.SetStock("W1", 4m, storeCode: Orion);
        _db.SetStock("W1", 4m, storeCode: Inala);
        // 29 天前卖的 42 件：按昨天算还在近 28 天里，按今天算已经出去了。
        Data.AddDailySales("W1", Today.AddDays(-29), 42, Orion);
        Data.AddDailySales("W1", Today.AddDays(-29), 42, Inala);

        var result = await SuggestAsync("W1");

        Assert.Equal([Orion, Inala], result.Stores.Select(store => store.StoreCode).Order(StringComparer.Ordinal));
        var cell = Assert.Single(result.Suggestions);
        Assert.Equal((Inala, 48), (cell.StoreCode, cell.Quantity));
    }

    // ---- 没有库存数据的格子 ----

    [Fact]
    public async Task 没有库存数据_别的店好卖_标出来并给首批建议量()
    {
        Data.Enable();
        AddWarehouseProduct("X1", minOrder: 12);
        // 8 家别的店每天卖 1.5 件；它们近 28 天各卖 100 件，本店卖 120 件（规模系数 1.2）。
        _db.AddSellingStores("X1");
        // 别的店卖得不够多的、本店没有库存数据的：什么都不给，由总部手填。
        AddWarehouseProduct("QUIET");

        var result = await SuggestAsync("X1", "QUIET");

        var cell = Assert.Single(result.Suggestions);
        // 1.5 × 1.2 × 28 = 50.4，按 12 向上取整。
        Assert.Equal(("X1", Orion, 60, true, 8, 42m), (cell.ProductCode, cell.StoreCode, cell.Quantity, cell.SellsElsewhere, cell.SellingStoreCount, cell.AverageStoreSales28Days));
        Assert.Null(cell.ForecastDailySales);
        Assert.Null(cell.OnOrderQuantity);
        // 首批建议量和订货推荐那边查出来的是同一个数。
        var opportunity = Assert.Single(await _db.Finder.FindAsync(Orion, ["X1"], Today));
        Assert.Equal(cell.Quantity, opportunity.FirstOrderQuantity);
    }

    [Fact]
    public async Task 别店好卖的首批建议量_也用仓库的覆盖天数_不看商品主档上写的供应商()
    {
        Data.Enable();
        // 仓库对所有分店：7 + 3 + 4 = 14 天；另一个供应商：30 + 10 + 10 = 50 天。
        SetDays(Warehouse, string.Empty, 7, 3, 4);
        SetDays(StoreReorderTestDatabase.Supplier, string.Empty, 30, 10, 10);
        // 仓库档案里有、主档上的供应商却写成了别家：订货推荐那边按那家的 50 天算首批量，
        // 而且要这家店近一年从那家进过货才推荐它（下面这张进货单）。
        AddWarehouseProduct("X1", minOrder: 12, supplierCode: StoreReorderTestDatabase.Supplier);
        Data.AddInvoice(Today.AddDays(-30), [("OTHER", 6m)], supplierCode: StoreReorderTestDatabase.Supplier);
        _db.AddSellingStores("X1");

        var cell = Cell(await SuggestAsync("X1"), "X1");

        // 配的是仓库的货：1.5 × 1.2 × 14 = 25.2，按 12 向上取整。
        Assert.Equal((36, true), (cell.Quantity, cell.SellsElsewhere));
        // 订货推荐那边给它的首批量是按那家供应商的 50 天算的（1.5 × 1.2 × 50 = 90 → 96），配货不照搬。
        Assert.Equal(96, Assert.Single(await _db.Finder.FindAsync(Orion, ["X1"], Today)).FirstOrderQuantity);
    }

    [Fact]
    public async Task 没有库存数据_已经订了还没到_不算别店好卖_只带在路上的数量()
    {
        Data.Enable();
        AddWarehouseProduct("X1");
        _db.AddSellingStores("X1");
        Data.AddOrder(Today, [("X1", 24m, null)], flowStatus: 1);

        var cell = Cell(await SuggestAsync("X1"), "X1");

        Assert.Equal((0, 24m), (cell.Quantity, cell.OnOrderQuantity));
        Assert.Null(cell.SellsElsewhere);
    }

    // ---- 控制器 ----

    [Fact]
    public async Task 控制器_建议量原样返回_页面翻走时不记成服务器出错()
    {
        var service = new Mock<IStoreAllocationSuggestionService>();
        StoreAllocationSuggestionRequest? seen = null;
        CancellationToken seenToken = default;
        service
            .Setup(item => item.GetSuggestionsAsync(It.IsAny<StoreAllocationSuggestionRequest?>(), It.IsAny<CancellationToken>()))
            .Callback((StoreAllocationSuggestionRequest? request, CancellationToken token) => (seen, seenToken) = (request, token))
            .ReturnsAsync(StoreAllocationResult<StoreAllocationSuggestionsDto>.Ok(new StoreAllocationSuggestionsDto(
                [new StoreAllocationSuggestionStoreDto(Orion, 14, 7, 7)],
                [new StoreAllocationSuggestionProductDto("W1", 12)],
                [
                    new StoreAllocationSuggestionDto { ProductCode = "W1", StoreCode = Orion, Quantity = 48, ForecastDailySales = 1.5m },
                    new StoreAllocationSuggestionDto
                    {
                        ProductCode = "X1", StoreCode = Orion, Quantity = 60, SellsElsewhere = true, SellingStoreCount = 8, AverageStoreSales28Days = 42m,
                    },
                ])));
        var logger = new Mock<ILogger<StoreAllocationController>>();
        using var aborted = new CancellationTokenSource();
        var http = new DefaultHttpContext { RequestAborted = aborted.Token };
        var controller = new StoreAllocationController(
            Mock.Of<IStoreAllocationMatrixService>(), service.Object, Mock.Of<IStoreAllocationOrderService>(), logger.Object)
        {
            ControllerContext = new ControllerContext { HttpContext = http },
        };
        var request = new StoreAllocationSuggestionRequest { ProductCodes = ["W1", "X1"] };

        var ok = Assert.IsType<OkObjectResult>(await controller.GetSuggestions(request));

        Assert.Same(request, seen);
        // 传下去的是这个请求自己的取消令牌：页面翻走的时候，服务端的查询才会跟着停，不替没人看的页面读完。
        Assert.Equal(aborted.Token, seenToken);
        // 页面认的就是这几个字段名；空着的不输出。
        const string expected = """
            {"success":true,"data":{
            "stores":[{"storeCode":"1013","orderCycleDays":14,"leadTimeDays":7,"safetyDays":7,"coverDays":28}],
            "products":[{"productCode":"W1","minOrderQuantity":12}],
            "suggestions":[
            {"productCode":"W1","storeCode":"1013","quantity":48,"forecastDailySales":1.5},
            {"productCode":"X1","storeCode":"1013","quantity":60,"sellsElsewhere":true,"sellingStoreCount":8,"averageStoreSales28Days":42}
            ]}}
            """;
        Assert.Equal(expected.ReplaceLineEndings(string.Empty), JsonSerializer.Serialize(ok.Value, ApiJson));

        // 页面翻页、换筛选条件时会掐掉还没回来的请求：查询跟着取消，不算服务器出错，也不进错误日志。
        service
            .Setup(item => item.GetSuggestionsAsync(It.IsAny<StoreAllocationSuggestionRequest?>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new OperationCanceledException());
        http.RequestAborted = new CancellationToken(canceled: true);
        Assert.Equal(499, Assert.IsType<StatusCodeResult>(await controller.GetSuggestions(request)).StatusCode);
        Assert.Empty(logger.Invocations);

        // 客户端还在、服务端自己出的错照旧是 500。
        http.RequestAborted = CancellationToken.None;
        Assert.Equal(500, Assert.IsType<ObjectResult>(await controller.GetSuggestions(request)).StatusCode);
        Assert.Single(logger.Invocations, invocation => invocation.Method.Name == nameof(ILogger.Log));
    }

    /// <summary>取销量预测之前先做一件事：好比读数读到一半，店里有人做了别的操作。</summary>
    private sealed class ForecastsMeanwhile(IStoreSalesForecastService inner, Func<Task> meanwhile) : IStoreSalesForecastService
    {
        public async Task<StoreSalesForecasts> ForecastAsync(
            IReadOnlyCollection<string> storeCodes,
            IReadOnlyCollection<string>? productCodes,
            DateTime today,
            CancellationToken cancellationToken = default)
        {
            await meanwhile();
            return await inner.ForecastAsync(storeCodes, productCodes, today, cancellationToken);
        }
    }

    /// <summary>订单号一个接一个地给，不重复。</summary>
    private sealed class OrderNumbers : IOrderNumberGenerator
    {
        private int _next;

        public Task<string> GetNextOrderNoAsync() => Task.FromResult($"2027-{++_next:0000}");
    }
}
