using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 盘点、撤销入库和打包的箱怎么对上，箱都由真实的打包服务装、封、发、签：
/// 签收来的箱不算进「本店存放」，本店拆开重新封过的才算；订单的箱发走了，撤销那张订单的入库会多减一次，要拦。
/// 两家店 1013（Orion）、1020（Inala）都是新店模式，从 0 累加，数好算。
/// </summary>
public sealed class StoreStocktakeCartonTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly PackingOperator Morgan = new("u-morgan", "Morgan", true, false, [new PackingOwner(Orion, "Orion", false)]);
    private static readonly PackingOperator Iris = new("u-iris", "Iris", true, false, [new PackingOwner(Inala, "Inala", false)]);
    private static readonly PackingOperator Wendy = new("u-wendy", "Wendy", true, false, [new PackingOwner(PackOwners.Warehouse, "HB TEST WAREHOUSE", true)]);

    private readonly StoreInventoryTestDatabase _data = new();
    private readonly StoreStocktakeScenario _shop;
    private readonly PackingService _packing;

    public StoreStocktakeCartonTests()
    {
        _shop = new StoreStocktakeScenario(_data);
        _packing = new PackingService(
            _data.Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            _data.Clock,
            _data.Receipts,
            new PackingTransferStock(_data.Context, NullLogger<PackingTransferStock>.Instance, _data.Clock));
        _data.Enable(new DateTime(2026, 12, 20), isNewStore: true, storeCode: Orion);
        _data.Enable(new DateTime(2026, 12, 20), isNewStore: true, storeCode: Inala);
        _data.AddProduct("P1");
    }

    public void Dispose() => _data.Dispose();

    private decimal Quantity(string storeCode = Orion) => _data.Stock("P1", storeCode: storeCode)?.Quantity ?? 0m;

    /// <summary>做一步打包的操作，钟往前走一分钟：封箱、签收谁先谁后要分得出来。</summary>
    private async Task<PackingCartonDetailDto> DoAsync(Func<PackingService, Task<PackingResult<PackingCartonDetailDto>>> step)
    {
        _data.Clock.Now = _data.Clock.Now.AddMinutes(1);
        var result = await step(_packing);
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private async Task SendAsync(PackingOperator op, string carton, string? destinationCode, string? orderGuid)
    {
        await DoAsync(packing => packing.UpdateCartonHeaderAsync(op, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = destinationCode == null ? PackDestinationTypes.Warehouse : PackDestinationTypes.Store,
            DestinationCode = destinationCode,
            OrderGuid = orderGuid,
        }));
        await DoAsync(packing => packing.DispatchCartonAsync(op, carton));
    }

    private Task<PackingCartonDetailDto> ReceiveAsync(PackingOperator op, string carton) =>
        DoAsync(packing => packing.ReceiveCartonAsync(op, carton, new PackingReceiveCartonRequestDto()));

    /// <summary>总仓按订单发来一箱 P1，本店签收，订单跟着自动入库。</summary>
    private async Task<(string Order, string Carton)> ArriveByOrderAsync(int quantity)
    {
        var order = _data.AddOrder(new DateTime(2026, 12, 30), [("P1", quantity, quantity)]);
        var carton = _data.AddCartonInTransit(order, [("P1", quantity)]);
        var dispatchedAt = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>()
            .SetColumns(row => row.DispatchedAtUtc == dispatchedAt)
            .SetColumns(row => row.SealedAtUtc == dispatchedAt)
            .Where(row => row.CartonGUID == carton)
            .ExecuteCommand();
        await ReceiveAsync(Morgan, carton);
        return (order, carton);
    }

    private Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoReceiptAsync(string order, string reason) =>
        _data.Receipts.UndoAsync(StoreInventoryTestDatabase.Operator(), "order", order, new UndoReceiptRequest { Reason = reason });

    private async Task AssertUndoneAsync(string order, string reason)
    {
        var undone = await UndoReceiptAsync(order, reason);
        Assert.True(undone.Success, $"{undone.ErrorCode} {undone.Message}");
    }

    // ---- 本店存放的箱 ----

    [Fact]
    public async Task 签收来的箱不算本店存放_拆开重新封过的才算_自己装的照常算()
    {
        var own = (await DoAsync(packing => packing.CreateCartonAsync(Morgan, new PackingCreateCartonRequestDto { DestinationType = PackDestinationTypes.Local }))).CartonGuid;
        await DoAsync(packing => packing.ScanIntoCartonAsync(Morgan, own, new PackingScanRequestDto { Code = "9P1", Quantity = 12 }));
        await DoAsync(packing => packing.SealCartonAsync(Morgan, own, new PackingSealRequestDto()));
        var (_, arrived) = await ArriveByOrderAsync(24);

        // 签收的那 24 件多半已经上架了，箱的记录却还是「已封箱」：算进来就和货架上数到的重了。
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        async Task AssertStoredAsync(int cartons, decimal quantity)
        {
            var product = (await _shop.Counts.LookupAsync(Manager, count, "9P1")).Data!.Product!;
            Assert.Equal((cartons, quantity), (product.StoredCartonCount, product.StoredQuantity));
            var overview = (await _shop.Areas.GetOverviewAsync(Manager, Orion)).Data!;
            Assert.Equal((cartons, quantity), (overview.StoredCartonCount, overview.StoredCartonQuantity));
        }
        await AssertStoredAsync(1, 12m);

        // 拆开，拿走 18 件上架，剩 6 件重新封起来放着：这一箱是本店自己装的了。
        await DoAsync(packing => packing.ReopenCartonAsync(Morgan, arrived));
        await AssertStoredAsync(1, 12m);
        await DoAsync(packing => packing.SetCartonItemQuantityAsync(Morgan, arrived, "P1", 6));
        await DoAsync(packing => packing.SealCartonAsync(Morgan, arrived, new PackingSealRequestDto()));
        await AssertStoredAsync(2, 18m);

        // 货架上数到 20 件，加上两箱 18 件。
        var line = Assert.Single((await _shop.SaveAsync(count, Add("9P1", 20))).Results).Line!;
        Assert.Equal((20m, 18m, 2), (line.ShelfQuantity, line.BoxQuantity, line.BoxCount));
        await _shop.SubmitAsync(count);
        Assert.Equal(38m, Quantity());
    }

    // ---- 箱发走了，撤销那张订单的入库 ----

    [Fact]
    public async Task 订单的箱已经发走_撤销入库要先撤销发出_撤销发出之后可以撤()
    {
        var (order, carton) = await ArriveByOrderAsync(10);
        Assert.Equal(10m, Quantity());
        await SendAsync(Morgan, carton, Inala, order);
        Assert.Equal(0m, Quantity());

        // 发出时减过了，再撤销入库就是 −10。
        foreach (var reason in new[] { StoreStockUndoReasons.GoodsReturned, StoreStockUndoReasons.WrongDocument, StoreStockUndoReasons.Other })
        {
            var blocked = await UndoReceiptAsync(order, reason);
            Assert.Equal((409, StoreInventoryErrorCodes.UndoDispatchFirst), (blocked.StatusCode, blocked.ErrorCode));
            Assert.Contains(_data.Db.Queryable<PackCarton>().First(row => row.CartonGUID == carton).CartonNo, blocked.Message, StringComparison.Ordinal);
        }
        Assert.False(Assert.Single(_data.Movements(order)).IsReversed);
        Assert.Equal((0m, InboundStatuses.Received), (Quantity(), _data.Order(order).InboundStatus!.Value));

        // 对方签收了也一样：货在对方那边。
        await ReceiveAsync(Iris, carton);
        Assert.Equal(StoreInventoryErrorCodes.UndoDispatchFirst, (await UndoReceiptAsync(order, StoreStockUndoReasons.Other)).ErrorCode);

        // 对方撤销签收、本店撤销发出，货又算在本店，就能撤了。
        await DoAsync(packing => packing.UndoReceiveCartonAsync(Iris, carton));
        await DoAsync(packing => packing.UndoDispatchCartonAsync(Morgan, carton));
        Assert.Equal(10m, Quantity());
        await AssertUndoneAsync(order, StoreStockUndoReasons.GoodsReturned);
        Assert.Equal(0m, Quantity());
    }

    [Fact]
    public async Task 箱发走又按箱收回来了_撤销入库照常()
    {
        var (order, carton) = await ArriveByOrderAsync(10);
        await SendAsync(Morgan, carton, Inala, order);
        await ReceiveAsync(Iris, carton);
        await SendAsync(Iris, carton, Orion, order);
        Assert.Equal(StoreInventoryErrorCodes.UndoDispatchFirst, (await UndoReceiptAsync(order, StoreStockUndoReasons.Other)).ErrorCode);
        await ReceiveAsync(Morgan, carton);
        Assert.Equal((10m, 0m), (Quantity(), Quantity(Inala)));

        await AssertUndoneAsync(order, StoreStockUndoReasons.WrongDocument);
        Assert.Equal(0m, Quantity());
    }

    [Fact]
    public async Task 只是数量不对要重录_箱发走了也能撤_改好再入库数是平的()
    {
        var (order, carton) = await ArriveByOrderAsync(10);
        await SendAsync(Morgan, carton, Inala, order);
        await ReceiveAsync(Iris, carton);

        // 实际发来 12 件，箱里转走 10 件，店里剩 2 件。对方已经签收，发出撤不掉；总部要改实发数，只有先撤销入库。
        await AssertUndoneAsync(order, StoreStockUndoReasons.WrongQuantity);
        _data.Db.Updateable<WareHouseOrderDetails>().SetColumns(row => row.AllocQuantity == 12m).Where(row => row.OrderGUID == order).ExecuteCommand();
        var redone = await _data.ReceiveAsync("order", order);
        Assert.True(redone.Success, $"{redone.ErrorCode} {redone.Message}");
        Assert.Equal((2m, 10m), (Quantity(), Quantity(Inala)));
    }

    [Fact]
    public async Task 只拦那一程关联的订单_旧箱改装到别的订单_没关联订单的箱_都不影响别的订单()
    {
        var (first, carton) = await ArriveByOrderAsync(10);
        // 退回总仓，总仓倒空之后拿这只旧箱装本店的另一张订单，又到店了。
        await SendAsync(Morgan, carton, null, first);
        await ReceiveAsync(Wendy, carton);
        await DoAsync(packing => packing.ReopenCartonAsync(Wendy, carton));
        var second = _data.AddOrder(new DateTime(2026, 12, 31), [("P1", 10m, 10m)]);
        await DoAsync(packing => packing.UpdateCartonHeaderAsync(Wendy, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Orion,
            OrderGuid = second,
        }));
        await DoAsync(packing => packing.SealCartonAsync(Wendy, carton, new PackingSealRequestDto()));
        await DoAsync(packing => packing.DispatchCartonAsync(Wendy, carton));
        await ReceiveAsync(Morgan, carton);
        Assert.Equal(10m, Quantity());

        // 本店自己装的箱，没关联订单，也发走了。
        var own = (await DoAsync(packing => packing.CreateCartonAsync(Morgan, new PackingCreateCartonRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        }))).CartonGuid;
        await DoAsync(packing => packing.ScanIntoCartonAsync(Morgan, own, new PackingScanRequestDto { Code = "9P1", Quantity = 3 }));
        await DoAsync(packing => packing.SealCartonAsync(Morgan, own, new PackingSealRequestDto()));
        await DoAsync(packing => packing.DispatchCartonAsync(Morgan, own));
        Assert.Equal(7m, Quantity());

        // 第一张订单的货退回总仓了，不能再撤；箱现在挂着第二张订单，但第二张订单的货没发走过，可以撤。
        Assert.Equal(StoreInventoryErrorCodes.UndoDispatchFirst, (await UndoReceiptAsync(first, StoreStockUndoReasons.GoodsReturned)).ErrorCode);
        await AssertUndoneAsync(second, StoreStockUndoReasons.GoodsReturned);
        Assert.Equal(-3m, Quantity());
    }
}
