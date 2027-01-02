using AutoMapper;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 分店提交仓库订单之后，订货推荐当场刷新（方案 3.9）：这张单上的商品马上算已订未到、建议量马上减掉，
/// 不用等第二天清晨整店重算——不然当天照着推荐再加一遍、再提交一次，就是把同一批货订了两遍。
/// 当场刷新和整店重算是同一个口径：库存也现读，早上入了库的货不会两头都不算。
/// </summary>
public sealed class StoreReorderOrderSubmittedTests : IDisposable
{
    private readonly StoreReorderTestDatabase _db = new();
    private readonly ReorderTestLogger _log = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>订单已经提交成功之后的那一步，和生产里提交处理器调的是同一个类。</summary>
    private Task SubmittedAsync(string orderGuid, string storeCode = StoreCode) =>
        new StoreReorderOrderSubmittedListener(Data.Db, Data.Clock, _log).OrderSubmittedAsync(storeCode, orderGuid);

    /// <summary>仓库商品：库存 4（盘过的数）、近 28 天卖了 42（日均 1.5）、按 12 个订。目标库存 42，缺 38，该订 48。</summary>
    private void AddWarehouseItem(string productCode)
    {
        Data.AddProduct(productCode);
        _db.AddWarehouseProduct(productCode, minOrderQuantity: 12);
        _db.SetStock(productCode, 4m);
        _db.AddRecentSales(productCode, 42);
    }

    /// <summary>分店刚提交的一张仓库订单。</summary>
    private string AddSubmittedOrder(params (string ProductCode, decimal Ordered, decimal? Alloc)[] lines) =>
        Data.AddOrder(Today, lines, flowStatus: 1);

    private (int Status, int Suggested, decimal OnOrder) Row(string productCode)
    {
        var row = _db.Suggestion(productCode)!;
        return (row.Status, row.SuggestedQuantity, row.OnOrderQuantity);
    }

    // ---- 当场刷新 ----

    [Fact]
    public async Task 分店提交仓库订单后_当场算进已订未到_订够的不再催_没订够的只催差额()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        AddWarehouseItem("W2");
        AddWarehouseItem("W3");
        await _db.RunAsync();
        Assert.All(new[] { "W1", "W2", "W3" }, code => Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row(code)));

        // 照着推荐订：W2 订够了 48，W1 只订了 24，W3 没订。
        var order = AddSubmittedOrder(("W1", 24m, null), ("W2", 48m, null));
        await SubmittedAsync(order);

        // W1 缺 38、路上 24，还差 14 → 按 12 取整是 24；W2 路上的货补够了；W3 不在这张单上，原样。
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1"));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W2"));
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("W3"));
        Assert.Equal(Today.AddDays(-1), _db.Suggestion("W2")!.OnOrderDate);
        // 库存没变：还是 4 件、还能卖 2.67 天。
        Assert.Equal((4m, 2.67m), (_db.Suggestion("W1")!.StockQuantity, _db.Suggestion("W1")!.DaysOfCover));
        var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal((2, 1), (overview.DueCount, overview.OrderedCount));
        // 刷上了只记一条，不是警告：哪家店、哪张单、清单上改了几行（W1、W2 两行）、用了多久。
        // 提交的响应在等这一步，上线后从这一条看它多等了多久。
        var refreshed = Assert.Single(_log.Entries);
        Assert.Equal((LogLevel.Information, null), (refreshed.Level, refreshed.Exception));
        Assert.StartsWith(
            $"仓库订单提交后订货推荐已刷新: Store={StoreCode}, Order={order}, Changed=2, ElapsedMs=", refreshed.Message, StringComparison.Ordinal);
        Assert.Matches(@"ElapsedMs=\d+$", refreshed.Message);
        // 刷新用的限时令牌做完就摘掉，不留在这条连接上。
        Assert.Null(Data.Db.Ado.CancellationToken);

        // 当天又补了一单：两张单加起来算。
        await SubmittedAsync(AddSubmittedOrder(("W1", 24m, null)));

        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        // 这一张只改了 W1 一行。
        Assert.Equal(2, _log.Entries.Count);
        Assert.Contains("Changed=1, ElapsedMs=", _log.Entries[1].Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task 早上到的货入了库_下午再提交订单_按现在的库存算_不会多催一批_库存够了的不再列()
    {
        // 新店模式：库存 = 入库的 − 启用之后卖的。
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        foreach (var code in new[] { "W1", "W2" })
        {
            Data.AddProduct(code);
            _db.AddWarehouseProduct(code, minOrderQuantity: 12);
            _db.AddSales(code, new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        }
        // 另一个已经停用的商品天天在卖，只为让这家店每天都有销量统计（近 28 天才按 28 天算）。
        Data.AddProduct("DAILY");
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        Success(await Data.ReceiveAsync("order", Data.AddOrder(new DateTime(2026, 12, 29), [("W1", 4m, 4m), ("W2", 4m, 4m)])));
        // 上周订的货仓库已经发出，还在路上：W1 24 件，W2 48 件。
        var arrival = Data.AddOrder(Today, [("W1", 24m, 24m), ("W2", 48m, 48m)]);
        await _db.RunAsync();
        // 清晨：W1 缺 38、路上 24，还差 14 → 建议 24；W2 路上的货补够了。
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1"));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W2"));

        // 早上货到了，点了入库：这批货不再算在路上，进了库存。
        Success(await Data.ReceiveAsync("order", arrival));
        Assert.Equal((28m, 52m), (Data.Stock("W1")!.Quantity, Data.Stock("W2")!.Quantity));
        // 下午照着推荐订了 W1 24 件，顺手给 W2 也加了 12 件。
        await SubmittedAsync(AddSubmittedOrder(("W1", 24m, null), ("W2", 12m, null)));

        // W1 按现在的 28 件算：缺 14、路上 24，订够了。
        // 还拿清晨的 4 件算的话，早上那 24 件既不在路上、也不在库存里，又会催着再订 24 件。
        var row = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 24m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal((28m, 18.67m), (row.StockQuantity, row.DaysOfCover));
        // W2 库存 52 件，自己就够卖了：和整店重算一样，不再列出来。
        Assert.Null(_db.Suggestion("W2"));
        // 日志里的改动行数：改了的（W1）和不再列出来的（W2）都算。
        Assert.Contains("Changed=2, ElapsedMs=", Assert.Single(_log.Entries).Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task 没有库存数据的商品_卖过的留着不给建议量_近28天没卖过的不再列()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        AddWarehouseItem("W2");
        await _db.RunAsync();
        // 之后两个商品都没有库存数据了（比如唯一的一笔入库被撤销）；
        // W2 近 28 天没卖过，清晨是靠去年同期的销量才有预计日均的。
        Data.Db.Deleteable<StoreStock>().Where(stock => stock.StoreCode == StoreCode).ExecuteCommand();
        Data.Db.Updateable<StoreReorderSuggestion>().SetColumns(row => row.Sales28Days == 0m).Where(row => row.ProductCode == "W2").ExecuteCommand();

        await SubmittedAsync(AddSubmittedOrder(("W1", 12m, null), ("W2", 12m, null)));

        var row = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.NoStockData, 0, 12m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal((null, 0, null), (row.StockQuantity, row.StockSource, row.DaysOfCover));
        Assert.Null(_db.Suggestion("W2"));
    }

    [Fact]
    public async Task 从别店好卖订的商品_提交后不再列在别店好卖里()
    {
        Data.Enable();
        foreach (var code in new[] { "X1", "X2" })
        {
            Data.AddProduct(code);
            Data.Db.Insertable(new StoreReorderOpportunity
            {
                StoreCode = StoreCode,
                ProductCode = code,
                SupplierCode = Warehouse,
                RunDate = Today,
                // X1 已经从「别店好卖」加进了购物车；X2 只是推荐，没加。
                Status = code == "X1" ? StoreReorderOpportunityStatuses.Added : StoreReorderOpportunityStatuses.Recommended,
                AddedQuantity = code == "X1" ? 24 : null,
                SellingStoreCount = 8,
                AverageStoreSales28Days = 42m,
                AverageStoreDailySales = 1.5m,
                StoreScaleFactor = 1m,
                CoverDays = 28,
                MinOrderQuantity = 12,
                FirstOrderQuantity = 24,
                Rank = 1,
                CreatedAtUtc = Data.Clock.GetUtcNow().UtcDateTime,
                UpdatedAtUtc = Data.Clock.GetUtcNow().UtcDateTime,
            }).ExecuteCommand();
        }

        await SubmittedAsync(AddSubmittedOrder(("X1", 24m, null)));

        // 在等货的商品已经算「本店有」；没订的那个还在。
        Assert.Null(_db.Opportunity("X1"));
        Assert.NotNull(_db.Opportunity("X2"));
        // 刷是刷了，清单上没有这个商品的行：日志里的改动行数是 0（只数清单上的行，别店好卖不算）。
        Assert.Contains("Changed=0, ElapsedMs=", Assert.Single(_log.Entries).Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task 客户端没等到响应就断开_连接上挂着已取消的请求令牌_照样刷新_做完把令牌原样换回去()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        var order = AddSubmittedOrder(("W1", 48m, null));
        // 生产里认证阶段把请求的取消令牌留在了这条连接上，之后不带令牌的语句也跟着它取消。
        // 订单提交成功了，响应还没回去，客户端断开了（切后台、断网、超时）。
        using var requestAborted = new CancellationTokenSource();
        Data.Db.Ado.CancellationToken = requestAborted.Token;
        await requestAborted.CancelAsync();

        await SubmittedAsync(order);

        // 刷新不跟着请求取消；请求的令牌做完原样换回去，这个请求后面的语句照旧跟着它走。
        Assert.Equal(requestAborted.Token, Data.Db.Ado.CancellationToken);
        Data.Db.Ado.RemoveCancellationToken();
        Assert.Empty(_log.Warnings);
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
    }

    [Fact]
    public async Task 一张单上的商品比一批能查的多_分批刷新_后面那一批也刷到()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        AddWarehouseItem("W2");
        await _db.RunAsync();
        // 一张大单：前面一整批是不在清单上的商品，清单上的两个排在后面，落进第二批。
        var lines = Enumerable.Range(1, StoreInventoryReader.CodesPerQuery)
            .Select(index => ($"A{index:000}", 6m, (decimal?)null))
            .Append(("W1", 48m, null))
            .Append(("W2", 24m, null))
            .ToArray();

        await SubmittedAsync(AddSubmittedOrder(lines));

        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W2"));
        Assert.Empty(_log.Warnings);
        // 日志里的改动行数是几批加起来的：落在第二批的 W1、W2。
        Assert.Contains("Changed=2, ElapsedMs=", Assert.Single(_log.Entries).Message, StringComparison.Ordinal);
    }

    // ---- 不该动的时候不动 ----

    [Theory]
    [InlineData("none")]
    [InlineData("disabled")]
    [InlineData("not-calculated")]
    public async Task 没启用库存或库存还没算出来的店_提交订单只读一下开关_什么都不写(string state)
    {
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        var order = AddSubmittedOrder(("W1", 48m, null));
        // 这家店后来关掉了库存（或者刚启用、库存还没算出来）；之前算出来的行还留在表里。
        switch (state)
        {
            case "none":
                Data.Db.Deleteable<StoreStockSetting>().Where(setting => setting.StoreCode == StoreCode).ExecuteCommand();
                break;
            case "disabled":
                Data.Db.Updateable<StoreStockSetting>().SetColumns(setting => setting.IsEnabled == false).Where(setting => setting.StoreCode == StoreCode).ExecuteCommand();
                break;
            default:
                Data.Db.Updateable<StoreStockSetting>().SetColumns(setting => setting.StockDate == null).Where(setting => setting.StoreCode == StoreCode).ExecuteCommand();
                break;
        }
        var statements = new List<string>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);

        await SubmittedAsync(order);

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        // 只读了库存开关这一条，没开事务、没拿锁、没写任何东西。
        var statement = Assert.Single(statements);
        Assert.StartsWith("SELECT", statement.TrimStart(), StringComparison.OrdinalIgnoreCase);
        Assert.Contains(nameof(StoreStockSetting), statement, StringComparison.Ordinal);
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("W1"));
        // 日志也一条不记（「已刷新」那条也没有）：没启用的店和没接这一步之前一模一样。
        Assert.Empty(_log.Entries);
    }

    [Fact]
    public async Task 刷新出了错_只记日志不往外抛_事务不留着()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        var order = AddSubmittedOrder(("W1", 48m, null));
        // 刷新到一半出错（这里是少了一张表）。订单已经提交成功了，这一步不能把它变成失败。
        Data.Db.Ado.ExecuteCommand("DROP TABLE StoreReorderPlacedOrder");

        await SubmittedAsync(order);

        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Null(Data.Db.Ado.CancellationToken);
        var entry = Assert.Single(_log.Entries);
        Assert.Equal(LogLevel.Warning, entry.Level);
        Assert.NotNull(entry.Exception);
        // 没刷新上的留着清晨的数，等下次整店重算。
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("W1"));

        // 连库存开关那张表都没有的库（没跑过分店库存迁移的环境）：一样只记日志。
        Data.Db.Ado.ExecuteCommand("DROP TABLE StoreStockSetting");
        await SubmittedAsync(order);

        Assert.Equal(2, _log.Entries.Count);
        Assert.False(Data.Db.Ado.IsAnyTran());
    }

    [Fact]
    public async Task 被叫到的时候还在别人的事务里_不刷新_也不在里面另开事务()
    {
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        var order = AddSubmittedOrder(("W1", 48m, null));

        Data.Db.Ado.BeginTran();
        await SubmittedAsync(order);

        // 外面那个事务原样留着，由开它的人决定提交还是回滚。
        Assert.True(Data.Db.Ado.IsAnyTran());
        Data.Db.Ado.RollbackTran();
        var entry = Assert.Single(_log.Entries);
        Assert.Equal((LogLevel.Warning, null), (entry.Level, entry.Exception));
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("W1"));
    }

    // ---- 两条提交的路都接上了 ----

    [Fact]
    public async Task 购物车提交_走真实的提交处理器_提交成功后当场刷新_没提交成的不刷新()
    {
        Data.Db.CodeFirst.InitTables(typeof(PreorderActivation), typeof(PreorderActivationStore), typeof(PreorderWarehouseOrder));
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        // 购物车里加了 W1 48 件。
        var cart = Data.AddOrder(Today, [("W1", 48m, null)], flowStatus: 0);
        var numbers = new Mock<IOrderNumberGenerator>();
        numbers.Setup(generator => generator.GetNextOrderNoAsync()).ReturnsAsync("SO-REORDER");
        StoreOrderReactService Orders() => StoreOrderReactServiceTestFactory.Create(
            Data.Context,
            new HttpContextAccessor(),
            numbers.Object,
            new ConfigurationBuilder().Build(),
            Mock.Of<IMapper>(),
            Mock.Of<IStoreOrderLocationProductLookupService>(),
            WarehouseProductChangeHistoryTestDouble.CreateNoop(),
            createHqConnection: () => Data.Db);

        var submitted = await Orders().SubmitOrderAsync(new SubmitStoreOrderRequestDto { StoreCode = StoreCode });

        Assert.True(submitted.Success, submitted.Message);
        Assert.Equal((cart, 1), (submitted.Data!.OrderGUID, Data.Order(cart).FlowStatus));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.False(Data.Db.Ado.IsAnyTran());

        // 再点一次：购物车已经空了，提交不成；没提交成的不去碰订货推荐，连库存开关都不读。
        var statements = new List<string>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);
        var again = await Orders().SubmitOrderAsync(new SubmitStoreOrderRequestDto { StoreCode = StoreCode });
        Data.Db.Aop.OnLogExecuting = (_, _) => { };

        Assert.False(again.Success);
        Assert.NotEmpty(statements);
        Assert.DoesNotContain(statements, sql => sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));
    }

    [Fact]
    public async Task PDA提交_提交成功后当场刷新_没提交成的不刷新()
    {
        Data.Db.CodeFirst.InitTables(typeof(PreorderActivation), typeof(PreorderActivationStore), typeof(PreorderWarehouseOrder));
        Data.Enable();
        AddWarehouseItem("W1");
        await _db.RunAsync();
        var draft = Data.AddOrder(Today, [("W1", 48m, null)], flowStatus: 0);
        var pda = new PDAWarehouseOrderService(
            Data.Context,
            Mock.Of<IMapper>(),
            NullLogger<PDAWarehouseOrderService>.Instance,
            Mock.Of<IWarehouseProductService>(),
            Mock.Of<IOrderNumberGenerator>());

        // 别的店的设备提交不了这张单，订货推荐也不动。
        var wrongStore = await pda.SubmitOrderAsync(new SubmitPDAWarehouseOrderRequestDto { OrderGUID = draft }, OtherStoreCode, "device-2");
        Assert.False(wrongStore.Success);
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("W1"));

        var submitted = await pda.SubmitOrderAsync(new SubmitPDAWarehouseOrderRequestDto { OrderGUID = draft }, StoreCode, "device-1");

        Assert.True(submitted.Success, submitted.Message);
        Assert.Equal(1, Data.Order(draft).FlowStatus);
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.False(Data.Db.Ado.IsAnyTran());
    }

    // ---- 澳洲供应商的「已下单」：当场刷新用的是同一套 ----

    [Fact]
    public async Task 已下单_早上到的货已经入库_当场按现在的库存算_不再催着补差额()
    {
        // 新店模式：P1 按 12 个订，日均 1.5，已经入库了 4 件。目标库存 42，缺 38，该订 48。
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetInner("P1", 12);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        Data.AddProduct("DAILY", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        Success(await Data.ReceiveAsync("invoice", Data.AddInvoice(new DateTime(2026, 12, 29), [("P1", 4m)])));
        await _db.RunAsync();
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), Row("P1"));

        // 早上到了 12 件，入库了（上一批没标过「已下单」）；下午订了 36 件，点了「已下单」。
        Success(await Data.ReceiveAsync("invoice", Data.AddInvoice(Today, [("P1", 12m)])));
        _db.Wait(120);
        Success(await _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
        {
            StoreCode = StoreCode,
            SupplierCode = Supplier,
            Lines = [new PlaceReorderLine { ProductCode = "P1", Quantity = 36m }],
        }));

        // 现在库存 16 件，缺 26，订的 36 件够了。拿清晨的 4 件算的话还差 2 件，会接着催再订 12 件。
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 36m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal(16m, row.StockQuantity);
        // 早上那批货不是这一单订的：这一单还在等。
        Assert.Equal(StoreReorderPlacedOrderStatuses.Open, Data.Db.Queryable<StoreReorderPlacedOrder>().Single().Status);
    }
}

/// <summary>把日志一条条记下来，给订货推荐的测试看「有没有记、记的是哪一级、带没带异常」。</summary>
internal sealed class ReorderTestLogger : ILogger
{
    public List<(LogLevel Level, string Message, Exception? Exception)> Entries { get; } = [];

    /// <summary>警告及以上的那几条：没刷新上才有。刷上了记的那一条是 Information，不在这里面。</summary>
    public List<(LogLevel Level, string Message, Exception? Exception)> Warnings =>
        Entries.Where(entry => entry.Level >= LogLevel.Warning).ToList();

    public IDisposable? BeginScope<TState>(TState state)
        where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
        Entries.Add((logLevel, formatter(state, exception), exception));
}
