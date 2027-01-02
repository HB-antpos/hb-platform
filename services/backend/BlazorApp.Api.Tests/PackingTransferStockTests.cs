using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 调货联动分店库存（分店库存第 4 批）：发出方减、接收方加；撤销发出、撤销签收各自恢复并留下正反两条流水；
/// 一头开一头没开；套装按子项；总仓订单箱按订单入库、不按箱重复加；没开库存时和原来一字不差。
/// 两家店 1013（Orion）、1020（Inala），都用新店模式（从 0 累加），数好算。
/// </summary>
public sealed class PackingTransferStockTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly PackingOwner OrionOwner = new(Orion, "Orion", false);
    private static readonly PackingOwner InalaOwner = new(Inala, "Inala", false);
    private static readonly PackingOwner WarehouseOwner = new(PackOwners.Warehouse, "HB TEST WAREHOUSE", true);

    private static readonly PackingOperator Lily = new("u-lily", "Lily", false, false, [OrionOwner]);
    private static readonly PackingOperator Morgan = new("u-morgan", "Morgan", true, false, [OrionOwner]);
    private static readonly PackingOperator Ian = new("u-ian", "Ian", false, false, [InalaOwner]);
    private static readonly PackingOperator Iris = new("u-iris", "Iris", true, false, [InalaOwner]);
    private static readonly PackingOperator Wendy = new("u-wendy", "Wendy", true, false, [WarehouseOwner]);

    /// <summary>和接口一样的输出口径：驼峰、空值不输出。</summary>
    private static readonly JsonSerializerOptions ApiJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly StoreInventoryTestDatabase _data = new();

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    /// <summary>withStock = false 是没接库存的样子（第 4 批之前）。</summary>
    private PackingService Packing(bool withStock = true, IStoreInventoryReceiptService? receipts = null) =>
        new(
            _data.Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            _data.Clock,
            receipts,
            withStock ? new PackingTransferStock(_data.Context, NullLogger<PackingTransferStock>.Instance, _data.Clock) : null);

    private static T Ok<T>(PackingResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private void EnableBoth()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Inala);
    }

    /// <summary>照页面的做法给 Orion 入一张仓库订单，让它先有库存。</summary>
    private async Task StockOrionAsync(params (string ProductCode, decimal Quantity)[] lines)
    {
        var order = _data.AddOrder(Day(12, 30), lines.Select(line => (line.ProductCode, line.Quantity, (decimal?)line.Quantity)));
        var received = await _data.ReceiveAsync("order", order);
        Assert.True(received.Success, $"{received.ErrorCode} {received.Message}");
    }

    /// <summary>在 op 的店里装一只箱并封好；destinationCode 为空 = 本店存放。</summary>
    private static async Task<string> SealedCartonAsync(
        PackingService packing, PackingOperator op, string? destinationCode, params (string Code, int Quantity)[] items)
    {
        var carton = Ok(await packing.CreateCartonAsync(op, new PackingCreateCartonRequestDto
        {
            DestinationType = destinationCode == null
                ? PackDestinationTypes.Local
                : PackOwners.IsWarehouse(destinationCode) ? PackDestinationTypes.Warehouse : PackDestinationTypes.Store,
            DestinationCode = destinationCode,
        }));
        foreach (var (code, quantity) in items)
        {
            Ok(await packing.ScanIntoCartonAsync(op, carton.CartonGuid, new PackingScanRequestDto { Code = code, Quantity = quantity }));
        }

        Ok(await packing.SealCartonAsync(op, carton.CartonGuid, new PackingSealRequestDto()));
        return carton.CartonGuid;
    }

    private List<StoreStockMovement> Movements(string cartonGuid, string storeCode) =>
        _data.Movements(cartonGuid).Where(movement => movement.StoreCode == storeCode).OrderBy(movement => movement.IsReversal).ToList();

    private decimal? Quantity(string productCode, string storeCode, string setCodeId = "") =>
        _data.Stock(productCode, setCodeId, storeCode)?.Quantity;

    private PackCarton Carton(string cartonGuid) => _data.Db.Queryable<PackCarton>().First(row => row.CartonGUID == cartonGuid);

    private void Tick() => _data.Clock.Now = _data.Clock.Now.AddMinutes(1);

    // ---- 没开库存：和原来一字不差 ----

    [Fact]
    public async Task 没有一家店启用库存_调货每一步的返回和没接库存时一字不差_不写流水_没有撤销()
    {
        _data.AddProduct("P1");
        _data.AddProduct("SET", productType: 1);
        _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        var wired = Packing();
        var plain = Packing(withStock: false);

        // 带着子项编号装套装：没开库存的店不看这个字段。
        var carton = Ok(await wired.CreateCartonAsync(Lily, new PackingCreateCartonRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        }));
        Ok(await wired.ScanIntoCartonAsync(Lily, carton.CartonGuid, new PackingScanRequestDto { Code = "P1", Quantity = 5 }));
        Ok(await wired.ScanIntoCartonAsync(Lily, carton.CartonGuid, new PackingScanRequestDto { Code = "c1", Quantity = 2, SetCodeId = "SET-01" }));
        Assert.Equal(
            JsonSerializer.Serialize(Ok(await plain.LookupForCartonAsync(Lily, carton.CartonGuid, "c1", null)), ApiJson),
            JsonSerializer.Serialize(Ok(await wired.LookupForCartonAsync(Lily, carton.CartonGuid, "c1", null)), ApiJson));
        Assert.Null(_data.Db.Queryable<PackCartonItem>().First(row => row.CartonGUID == carton.CartonGuid && row.ProductCode == "SET").ChildQuantities);

        // 每一步之后：接了库存的服务读出来的详情，和没接库存的（第 4 批之前的样子）一字不差；
        // 这一步自己返回的内容里也没有新加的字段（它和详情是同一段代码拼出来的）。
        async Task SameAsBeforeAsync(PackingOperator op, PackingCartonDetailDto returned)
        {
            var before = JsonSerializer.Serialize(Ok(await plain.GetCartonAsync(op, carton.CartonGuid)), ApiJson);
            Assert.Equal(before, JsonSerializer.Serialize(Ok(await wired.GetCartonAsync(op, carton.CartonGuid)), ApiJson));
            AssertNoNewFields(before);
            AssertNoNewFields(JsonSerializer.Serialize(returned, ApiJson));
        }

        await SameAsBeforeAsync(Lily, Ok(await wired.SetCartonItemQuantityAsync(Lily, carton.CartonGuid, "SET", 3)));
        await SameAsBeforeAsync(Lily, Ok(await wired.SealCartonAsync(Lily, carton.CartonGuid, new PackingSealRequestDto())));
        Tick();
        await SameAsBeforeAsync(Lily, Ok(await wired.DispatchCartonAsync(Lily, carton.CartonGuid)));

        // 撤销只跟着库存开关走：没开就没有，店长也不行；箱原样不动。
        var undoDispatch = await wired.UndoDispatchCartonAsync(Morgan, carton.CartonGuid);
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), (undoDispatch.StatusCode, undoDispatch.ErrorCode));
        Assert.Equal(PackCartonStatuses.InTransit, Carton(carton.CartonGuid).Status);

        Tick();
        await SameAsBeforeAsync(Ian, Ok(await wired.ReceiveCartonAsync(Ian, carton.CartonGuid, new PackingReceiveCartonRequestDto())));
        var undoReceive = await wired.UndoReceiveCartonAsync(Iris, carton.CartonGuid);
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), (undoReceive.StatusCode, undoReceive.ErrorCode));
        Assert.Equal(Inala, Carton(carton.CartonGuid).OwnerCode);

        Assert.Equal(0, _data.Db.Queryable<StoreStockMovement>().Count());
        Assert.Equal(0, _data.Db.Queryable<StoreStock>().Count());
    }

    [Fact]
    public async Task 没有一家店启用库存_整托发出签收的返回和没接库存时一字不差_不写流水_没有撤销()
    {
        _data.AddProduct("P1");
        var wired = Packing();
        var plain = Packing(withStock: false);
        var first = await SealedCartonAsync(wired, Lily, Inala, ("P1", 4));
        var second = await SealedCartonAsync(wired, Lily, Inala, ("P1", 6));
        var pallet = Ok(await wired.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        }));
        Ok(await wired.AddCartonToPalletAsync(Lily, pallet.PalletGuid, new PackingAddCartonRequestDto { Code = first }));
        Ok(await wired.AddCartonToPalletAsync(Lily, pallet.PalletGuid, new PackingAddCartonRequestDto { Code = second }));

        async Task SameAsBeforeAsync(PackingOperator op, PackingPalletDetailDto returned)
        {
            var before = JsonSerializer.Serialize(Ok(await plain.GetPalletAsync(op, pallet.PalletGuid)), ApiJson);
            Assert.Equal(before, JsonSerializer.Serialize(Ok(await wired.GetPalletAsync(op, pallet.PalletGuid)), ApiJson));
            AssertNoNewFields(before);
            AssertNoNewFields(JsonSerializer.Serialize(returned, ApiJson));
        }

        await SameAsBeforeAsync(Lily, Ok(await wired.SealPalletAsync(Lily, pallet.PalletGuid, new PackingSealRequestDto())));
        Tick();
        await SameAsBeforeAsync(Lily, Ok(await wired.DispatchPalletAsync(Lily, pallet.PalletGuid)));
        Assert.Equal(PackingErrorCodes.UndoNotAvailable, (await wired.UndoDispatchPalletAsync(Morgan, pallet.PalletGuid)).ErrorCode);
        Tick();
        await SameAsBeforeAsync(Ian, Ok(await wired.ReceivePalletAsync(
            Ian, pallet.PalletGuid, new PackingReceivePalletRequestDto { ExpectedCartonCount = 2 })));
        Assert.Equal(PackingErrorCodes.UndoNotAvailable, (await wired.UndoReceivePalletAsync(Iris, pallet.PalletGuid)).ErrorCode);

        Assert.Equal(0, _data.Db.Queryable<StoreStockMovement>().Count());
    }

    // ---- 两头都开 ----

    [Fact]
    public async Task 两家店都开了库存_发出时发出方减_签收时接收方加_数量是箱里的数量()
    {
        EnableBoth();
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        await StockOrionAsync(("P1", 20m), ("P2", 10m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5), ("P2", 3));

        // 封箱、没发出：货还在 Orion。
        Assert.Equal(20m, Quantity("P1", Orion));
        Assert.Empty(_data.Movements(carton));

        Tick();
        var dispatched = Ok(await packing.DispatchCartonAsync(Lily, carton));

        Assert.True(dispatched.CanUndoDispatch);
        Assert.Equal((15m, 7m), (Quantity("P1", Orion), Quantity("P2", Orion)));
        Assert.Null(Quantity("P1", Inala));
        var outs = Movements(carton, Orion);
        Assert.Equal(2, outs.Count);
        Assert.All(outs, movement =>
        {
            Assert.Equal(StoreStockMovementTypes.TransferOut, movement.MovementType);
            Assert.Equal(("Lily", dispatched.CartonNo, false, false), (movement.OperatorName, movement.SourceNo, movement.IsReversal, movement.IsReversed));
            Assert.Equal(_data.Clock.Now.UtcDateTime, movement.OccurredAtUtc);
        });
        Assert.Equal(-5m, outs.Single(movement => movement.ProductCode == "P1").Quantity);
        Assert.Single(outs.Select(movement => movement.BatchGuid).Distinct());

        Tick();
        var received = Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));

        Assert.True(received.CanUndoReceive);
        Assert.Null(received.CanUndoDispatch);
        Assert.Equal((15m, 7m), (Quantity("P1", Orion), Quantity("P2", Orion)));
        Assert.Equal((5m, 3m), (Quantity("P1", Inala), Quantity("P2", Inala)));
        var ins = Movements(carton, Inala);
        Assert.Equal(2, ins.Count);
        Assert.All(ins, movement => Assert.Equal(
            (StoreStockMovementTypes.TransferIn, StoreStockReceiveMethods.OnSign, "Ian"),
            (movement.MovementType, movement.Method, movement.OperatorName)));
        Assert.Equal(5m, ins.Single(movement => movement.ProductCode == "P1").Quantity);
    }

    [Fact]
    public async Task 撤销发出_箱回到已封箱_流水留下正反两条_库存恢复_可以重新发出()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Assert.Equal(15m, Quantity("P1", Orion));

        // 店员没有重新开箱的权限，也就不能撤销；接收方不是发出方，看不到这只箱的撤销。
        Assert.Equal((403, PackingErrorCodes.NotAllowed), await CodesAsync(packing.UndoDispatchCartonAsync(Lily, carton)));
        Assert.Equal((404, PackingErrorCodes.CartonNotFound), await CodesAsync(packing.UndoDispatchCartonAsync(Iris, carton)));

        Tick();
        var undone = Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));

        Assert.Equal((PackCartonStatuses.Sealed, Orion, (bool?)null), (undone.Status, undone.OwnerCode, undone.CanUndoDispatch));
        var row = Carton(carton);
        Assert.Equal((PackCartonStatuses.Sealed, Orion, Inala), (row.Status, row.OwnerCode, row.DestinationCode));
        Assert.Null(row.DispatchedAtUtc);
        Assert.Equal(20m, Quantity("P1", Orion));
        var movements = Movements(carton, Orion);
        Assert.Equal(2, movements.Count);
        var original = movements[0];
        var reversal = movements[1];
        Assert.Equal((-5m, true, false), (original.Quantity, original.IsReversed, original.IsReversal));
        Assert.Equal((5m, true, original.MovementGuid, PackingTransferUndoReasons.DispatchUndone, "Morgan"),
            (reversal.Quantity, reversal.IsReversal, reversal.ReversesMovementGuid, reversal.Reason, reversal.OperatorName));
        Assert.Contains(Ok(await packing.ListEventsAsync(Morgan, PackTargetTypes.Carton, carton)), item => item.Action == PackEventActions.DispatchUndone);

        // 已经撤销过了：不在路上，不能再撤一次。
        Assert.Equal((409, PackingErrorCodes.NotInTransit), await CodesAsync(packing.UndoDispatchCartonAsync(Morgan, carton)));

        // 重新发出：又是一笔新的。
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Assert.Equal(15m, Quantity("P1", Orion));
        Assert.Equal(3, Movements(carton, Orion).Count);
    }

    [Fact]
    public async Task 撤销签收_箱回到在路上还给发出方_流水留下正反两条_库存恢复_再签收又加上()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(5m, Quantity("P1", Inala));

        Assert.Equal((403, PackingErrorCodes.NotAllowed), await CodesAsync(packing.UndoReceiveCartonAsync(Ian, carton)));
        // 签收之后箱归接收方：发出方看不到它的撤销。
        Assert.Equal((404, PackingErrorCodes.CartonNotFound), await CodesAsync(packing.UndoReceiveCartonAsync(Morgan, carton)));

        Tick();
        var undone = Ok(await packing.UndoReceiveCartonAsync(Iris, carton));

        Assert.Equal((PackCartonStatuses.InTransit, Orion), (undone.Status, undone.OwnerCode));
        var row = Carton(carton);
        Assert.Equal(
            (PackCartonStatuses.InTransit, Orion, Orion, PackDestinationTypes.Store, Inala),
            (row.Status, row.OwnerCode, row.OriginCode, row.DestinationType, row.DestinationCode));
        Assert.Null(row.ReceivedAtUtc);
        Assert.NotNull(row.DispatchedAtUtc);
        Assert.Equal(0m, Quantity("P1", Inala));
        // 发出方那一头没动：货还在路上。
        Assert.Equal(15m, Quantity("P1", Orion));
        var movements = Movements(carton, Inala);
        Assert.Equal(2, movements.Count);
        Assert.Equal((5m, true), (movements[0].Quantity, movements[0].IsReversed));
        Assert.Equal((-5m, true, PackingTransferUndoReasons.ReceiveUndone, "Iris"),
            (movements[1].Quantity, movements[1].IsReversal, movements[1].Reason, movements[1].OperatorName));
        Assert.Single(Movements(carton, Orion));

        // 回到在路上之后，发出方可以撤销发出，接收方也可以重新签收。
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(5m, Quantity("P1", Inala));
        Assert.Equal(3, Movements(carton, Inala).Count);
        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton));
        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));
        Assert.Equal((20m, 0m), (Quantity("P1", Orion), Quantity("P1", Inala)));
    }

    // ---- 一头开、一头没开 ----

    [Fact]
    public async Task 只有发出方开了库存_只记调货出_接收方什么都不写_接收方没有撤销签收()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        var received = Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));

        Assert.Equal(15m, Quantity("P1", Orion));
        Assert.Single(Movements(carton, Orion));
        Assert.Empty(Movements(carton, Inala));
        Assert.Null(_data.Stock("P1", storeCode: Inala));
        // 接收方没开库存：返回里没有撤销标记，接口也拒绝。
        Assert.Null(received.CanUndoReceive);
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, carton)));
    }

    [Fact]
    public async Task 只有接收方开了库存_只记调货入_发出方什么都不写_撤销签收只动接收方()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Inala);
        _data.AddProduct("P1");
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        var dispatched = Ok(await packing.DispatchCartonAsync(Lily, carton));

        // 发出方没开库存：没有流水，也没有撤销发出。
        Assert.Null(dispatched.CanUndoDispatch);
        Assert.Empty(_data.Movements(carton));
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), await CodesAsync(packing.UndoDispatchCartonAsync(Morgan, carton)));

        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(5m, Quantity("P1", Inala));
        Assert.Empty(Movements(carton, Orion));

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton));
        Assert.Equal(0m, Quantity("P1", Inala));
        Assert.Equal(2, Movements(carton, Inala).Count);
        Assert.Empty(Movements(carton, Orion));
        Assert.Equal((PackCartonStatuses.InTransit, Orion), (Carton(carton).Status, Carton(carton).OwnerCode));
    }

    [Fact]
    public async Task 分店发给总仓_发出时分店减_总仓签收不记库存_总仓签错了可以撤销签收让分店撤销发出()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, PackOwners.Warehouse, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        var received = Ok(await packing.ReceiveCartonAsync(Wendy, carton, new PackingReceiveCartonRequestDto()));

        Assert.Equal(15m, Quantity("P1", Orion));
        Assert.Single(_data.Movements(carton));
        // 货是开了库存的分店发来的：总仓可以撤销签收。
        Assert.True(received.CanUndoReceive);

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Wendy, carton));
        var row = Carton(carton);
        Assert.Equal(
            (PackCartonStatuses.InTransit, Orion, PackDestinationTypes.Warehouse, PackOwners.Warehouse),
            (row.Status, row.OwnerCode, row.DestinationType, row.DestinationCode));
        // 总仓没有库存：撤销签收不写流水，分店那一笔还在。
        Assert.Single(_data.Movements(carton));

        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));
        Assert.Equal(20m, Quantity("P1", Orion));
    }

    [Fact]
    public async Task 总仓发给没有订单的箱_分店签收按箱加_总仓的箱没有撤销发出()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Wendy, Orion, ("P1", 8));
        Tick();
        var dispatched = Ok(await packing.DispatchCartonAsync(Wendy, carton));

        Assert.Null(dispatched.CanUndoDispatch);
        Assert.Empty(_data.Movements(carton));
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), await CodesAsync(packing.UndoDispatchCartonAsync(Wendy, carton)));

        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(8m, Quantity("P1", Orion));
        Assert.Equal(StoreStockMovementTypes.TransferIn, Assert.Single(_data.Movements(carton)).MovementType);
    }

    // ---- 套装 ----

    [Fact]
    public async Task 套装装箱分到子项_发出和签收都按子项_没分的部分每个子项各一件()
    {
        EnableBoth();
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        await StockOrionAsync(("SET", 10m));
        Assert.All(children, child => Assert.Equal(10m, Quantity("SET", Orion, child)));
        var packing = Packing();

        var carton = Ok(await packing.CreateCartonAsync(Lily, new PackingCreateCartonRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).CartonGuid;
        // 2 套（扫主码）、第一个子项再加 3 件（扫子项的码）、第二个子项 1 件（界面上选的）。
        Ok(await packing.ScanIntoCartonAsync(Lily, carton, new PackingScanRequestDto { Code = "SET", Quantity = 2 }));
        Ok(await packing.ScanIntoCartonAsync(Lily, carton, new PackingScanRequestDto { Code = "c1", Quantity = 3 }));
        var packed = Ok(await packing.ScanIntoCartonAsync(
            Lily, carton, new PackingScanRequestDto { ProductCode = "SET", Quantity = 1, SetCodeId = children[1] }));

        var line = Assert.Single(packed.Items);
        Assert.Equal((6, 2), (line.Quantity, line.UnassignedQuantity));
        Assert.Equal(
            [(children[0], 3), (children[1], 1), (children[2], 0)],
            line.Children!.Select(child => (child.SetCodeId, child.Quantity)));

        Ok(await packing.SealCartonAsync(Lily, carton, new PackingSealRequestDto()));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));

        // 每个子项 = 2 套 + 分给它的件数。
        Assert.Equal((5m, 7m, 8m), (Quantity("SET", Orion, children[0]), Quantity("SET", Orion, children[1]), Quantity("SET", Orion, children[2])));
        Assert.Equal(
            [(children[0], -5m), (children[1], -3m), (children[2], -2m)],
            Movements(carton, Orion).OrderBy(movement => movement.SetCodeId).Select(movement => (movement.SetCodeId, movement.Quantity)));

        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal((5m, 3m, 2m), (Quantity("SET", Inala, children[0]), Quantity("SET", Inala, children[1]), Quantity("SET", Inala, children[2])));

        // 撤销签收、撤销发出：每个子项各回各的。
        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton));
        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));
        Assert.All(children, child => Assert.Equal((10m, 0m), (Quantity("SET", Orion, child), Quantity("SET", Inala, child))));
    }

    [Fact]
    public async Task 套装老数据没有分子项_调货照第1批的做法每个子项各加各减一套的数量()
    {
        EnableBoth();
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        await StockOrionAsync(("SET", 10m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("SET", 4));
        // 升级之前装的箱：子项那一列是空的。
        Assert.Null(_data.Db.Queryable<PackCartonItem>().First(row => row.CartonGUID == carton).ChildQuantities);

        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));

        Assert.All(children, child => Assert.Equal((6m, 4m), (Quantity("SET", Orion, child), Quantity("SET", Inala, child))));
        // 流水不记在主商品那一格上：套装的库存只在子项上。
        Assert.DoesNotContain(_data.Movements(carton), movement => movement.SetCodeId == string.Empty);
    }

    // ---- 一批货只入一次：总仓按订单发来的箱 ----

    [Fact]
    public async Task 总仓按订单发来的箱_第一次签收按订单入库不按箱再加_转给别的店按箱加()
    {
        EnableBoth();
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = AddOrderCartonInTransit(order, ("P1", 10));
        var packing = Packing(receipts: _data.Receipts);

        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));

        // 只有按订单入库的那一笔，没有按箱的：不会变成 20。
        Assert.Equal(10m, Quantity("P1", Orion));
        Assert.Empty(_data.Movements(carton));
        Assert.Equal(StoreStockMovementTypes.WarehouseOrder, Assert.Single(_data.Movements(order)).MovementType);

        // Orion 把这只箱原样转给 Inala：这就是调货了，两头都按箱。
        Ok(await packing.UpdateCartonHeaderAsync(Lily, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
            OrderGuid = order,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));

        Assert.Equal((0m, 10m), (Quantity("P1", Orion), Quantity("P1", Inala)));
        Assert.Equal(
            [(Orion, StoreStockMovementTypes.TransferOut), (Inala, StoreStockMovementTypes.TransferIn)],
            _data.Movements(carton).OrderBy(movement => movement.OccurredAtUtc).Select(movement => (movement.StoreCode, movement.MovementType)));
    }

    [Fact]
    public async Task 订单箱已经按订单入库_撤销签收要先撤销入库_撤销入库之后可以撤销签收_再签收不会重复入库()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = AddOrderCartonInTransit(order, ("P1", 10));
        var packing = Packing(receipts: _data.Receipts);
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));

        Tick();
        Assert.Equal((409, PackingErrorCodes.OrderReceivedInStock), await CodesAsync(packing.UndoReceiveCartonAsync(Morgan, carton)));
        Assert.Equal((PackCartonStatuses.Sealed, Orion), (Carton(carton).Status, Carton(carton).OwnerCode));

        var undoneReceipt = await _data.Receipts.UndoAsync(Operator(), "order", order, new UndoReceiptRequest { Reason = "goods-returned" });
        Assert.True(undoneReceipt.Success, undoneReceipt.Message);
        Assert.Equal(0m, Quantity("P1", Orion));

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Morgan, carton));
        Assert.Equal((PackCartonStatuses.InTransit, PackOwners.Warehouse), (Carton(carton).Status, Carton(carton).OwnerCode));
        Assert.Empty(_data.Movements(carton));

        // 再签收：还是「这张订单的货第一次到店」，不按箱加；人撤销过的单也不再自动入库，等人去点。
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Empty(_data.Movements(carton));
        Assert.Equal(0m, Quantity("P1", Orion));
    }

    [Fact]
    public async Task 订单箱退回总仓又发出来_不是第一次到店了_按箱加_撤销一次签收之后再签收仍然按箱()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = AddOrderCartonInTransit(order, ("P1", 10));
        var packing = Packing(receipts: _data.Receipts);
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));

        // 退回总仓：分店按箱减；总仓签收后再发回来。
        Ok(await packing.UpdateCartonHeaderAsync(Lily, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Warehouse,
            OrderGuid = order,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Assert.Equal(0m, Quantity("P1", Orion));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Wendy, carton, new PackingReceiveCartonRequestDto()));
        Ok(await packing.UpdateCartonHeaderAsync(Wendy, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Orion,
            OrderGuid = order,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Wendy, carton));

        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));
        Assert.Equal(
            [StoreStockMovementTypes.TransferOut, StoreStockMovementTypes.TransferIn],
            _data.Movements(carton).OrderBy(movement => movement.OccurredAtUtc).Select(movement => movement.MovementType));

        // 这一程是按箱加的：订单的入库流水还在也不拦，撤掉的是按箱的那一笔。
        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Morgan, carton));
        Assert.Equal(0m, Quantity("P1", Orion));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));
        Assert.Single(_data.Movements(order));
    }

    [Fact]
    public async Task 本店订单的箱先到了别的店再转来_到本店按订单入库_不按箱再加()
    {
        EnableBoth();
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        // Orion 的订单，箱却发去了 Inala。
        var carton = _data.AddCartonInTransit(order, [("P1", 10)], storeCode: Inala);
        var dispatchedAt = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.DispatchedAtUtc == dispatchedAt).Where(row => row.CartonGUID == carton).ExecuteCommand();
        var packing = Packing(receipts: _data.Receipts);

        // 到 Inala：订单不是它的，订单入库加不到它头上，按箱加。
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Inala));
        Assert.Empty(_data.Movements(order));

        // Inala 转给 Orion：Inala 按箱减。
        Ok(await packing.UpdateCartonHeaderAsync(Ian, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Orion,
            OrderGuid = order,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Ian, carton));
        Assert.Equal(0m, Quantity("P1", Inala));

        // 到 Orion：这张订单的货第一次到本店，只按订单入库。以前按「这只箱签收过没有」判断，这里会按箱再加一遍变成 20。
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));
        Assert.Empty(Movements(carton, Orion));
        Assert.Equal(StoreStockMovementTypes.WarehouseOrder, Assert.Single(_data.Movements(order)).MovementType);
        Assert.Equal(
            [StoreStockMovementTypes.TransferIn, StoreStockMovementTypes.TransferOut],
            Movements(carton, Inala).OrderBy(movement => movement.OccurredAtUtc).Select(movement => movement.MovementType));
    }

    [Fact]
    public async Task 旧箱改装到新订单_这家店以前按箱发出过这只箱_新订单的货到店仍然只按订单入库()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        await StockOrionAsync(("P2", 5m));
        var packing = Packing(receipts: _data.Receipts);

        // Orion 把 5 件 P2 装箱退回总仓：按箱减。这时箱没有关联订单。
        var carton = await SealedCartonAsync(packing, Lily, PackOwners.Warehouse, ("P2", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Assert.Equal(0m, Quantity("P2", Orion));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Wendy, carton, new PackingReceiveCartonRequestDto()));

        // 总仓把这只旧箱倒空，改装 Orion 的新订单再发出去。
        var order = _data.AddOrder(Day(12, 31), [("P1", 10m, 10m)]);
        Ok(await packing.ReopenCartonAsync(Wendy, carton));
        Ok(await packing.ClearCartonItemsAsync(Wendy, carton));
        Ok(await packing.ScanIntoCartonAsync(Wendy, carton, new PackingScanRequestDto { Code = "P1", Quantity = 10 }));
        Ok(await packing.UpdateCartonHeaderAsync(Wendy, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Orion,
            OrderGuid = order,
        }));
        Ok(await packing.SealCartonAsync(Wendy, carton, new PackingSealRequestDto()));
        Tick();
        Ok(await packing.DispatchCartonAsync(Wendy, carton));

        // 到店：以前那次按箱发出是另一回事（那时箱没挂这张订单），新订单的货只按订单入库，不会变成 20。
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal(10m, Quantity("P1", Orion));
        Assert.Equal(0m, Quantity("P2", Orion));
        Assert.Equal(StoreStockMovementTypes.TransferOut, Assert.Single(Movements(carton, Orion)).MovementType);
        Assert.Single(_data.Movements(order));
    }

    // ---- 先入库，再发出 ----

    [Fact]
    public async Task 按订单入库到店的箱_订单还没入库就不能发出_入库之后可以_撤销入库之后又不能()
    {
        EnableBoth();
        // Orion 关掉「签收自动入库」：签收之后订单等人去点。
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.AutoReceiveOnSign == false)
            .Where(row => row.StoreCode == Orion)
            .ExecuteCommand();
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = AddOrderCartonInTransit(order, ("P1", 10));
        var packing = Packing(receipts: _data.Receipts);
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        Assert.Empty(_data.Movements(order));

        // 货还没进库存就按箱减，会多减一次：拦下来，告诉是哪张订单。
        Ok(await packing.UpdateCartonHeaderAsync(Lily, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
            OrderGuid = order,
        }));
        Tick();
        var blocked = await packing.DispatchCartonAsync(Lily, carton);
        Assert.Equal((409, PackingErrorCodes.OrderNotReceivedInStock), (blocked.StatusCode, blocked.ErrorCode));
        Assert.Contains(_data.Order(order).OrderNo!, blocked.Message, StringComparison.Ordinal);
        Assert.Equal(PackCartonStatuses.Sealed, Carton(carton).Status);
        Assert.Empty(_data.Movements(carton));

        // 放在托盘上整托发出也一样拦。
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = carton }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));
        Assert.Equal((409, PackingErrorCodes.OrderNotReceivedInStock), await CodesAsync(packing.DispatchPalletAsync(Lily, pallet)));
        Assert.Empty(_data.Movements(carton));

        // 入库又撤销：订单回到没入库，还是拦。
        Assert.True((await _data.ReceiveAsync("order", order)).Success);
        var undone = await _data.Receipts.UndoAsync(Operator(), "order", order, new UndoReceiptRequest { Reason = "goods-returned" });
        Assert.True(undone.Success, undone.Message);
        Assert.Equal((409, PackingErrorCodes.OrderNotReceivedInStock), await CodesAsync(packing.DispatchPalletAsync(Lily, pallet)));

        // 入库之后可以发出：先加后减，正好抵掉。
        Assert.True((await _data.ReceiveAsync("order", order)).Success);
        Assert.Equal(10m, Quantity("P1", Orion));
        Tick();
        Ok(await packing.DispatchPalletAsync(Lily, pallet));
        Assert.Equal(0m, Quantity("P1", Orion));
        Assert.Equal(StoreStockMovementTypes.TransferOut, Assert.Single(Movements(carton, Orion)).MovementType);
    }

    [Fact]
    public async Task 启用日之前的订单和还没完成的订单_现在入不了库_不拦发出()
    {
        EnableBoth();
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        // 启用日是 12-20：这张单只参与预测，永远不入库。
        var early = _data.AddOrder(Day(12, 10), [("P1", 10m, 10m)]);
        // 还在配货中，没有实发数，现在入不了。
        var open = _data.AddOrder(Day(12, 30), [("P2", 5m, null)], flowStatus: 3);
        var packing = Packing(receipts: _data.Receipts);
        foreach (var carton in new[] { AddOrderCartonInTransit(early, ("P1", 10)), AddOrderCartonInTransit(open, ("P2", 5)) })
        {
            Tick();
            Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
            Ok(await packing.UpdateCartonHeaderAsync(Lily, carton, new PackingCartonHeaderRequestDto
            {
                DestinationType = PackDestinationTypes.Warehouse,
                OrderGuid = Carton(carton).OrderGUID,
            }));
            Tick();
            Ok(await packing.DispatchCartonAsync(Lily, carton));
            Assert.Equal(StoreStockMovementTypes.TransferOut, Assert.Single(Movements(carton, Orion)).MovementType);
        }

        Assert.Empty(_data.Movements(early));
        Assert.Empty(_data.Movements(open));
    }

    [Fact]
    public async Task 撤销签收_箱还给发出方时_签收人和签收时间还原成发出方自己上一次签收的()
    {
        EnableBoth();
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = AddOrderCartonInTransit(order, ("P1", 10));
        var packing = Packing(receipts: _data.Receipts);
        Tick();
        Ok(await packing.ReceiveCartonAsync(Lily, carton, new PackingReceiveCartonRequestDto()));
        var firstReceipt = Carton(carton).ReceivedAtUtc;
        Assert.NotNull(firstReceipt);

        Ok(await packing.UpdateCartonHeaderAsync(Lily, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
            OrderGuid = order,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal("Ian", Carton(carton).ReceivedByName);

        // Inala 撤销签收：箱还给 Orion。Orion 自己签收过这只箱，那一次的签收要留着，不能清成空。
        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton));
        var row = Carton(carton);
        Assert.Equal(
            (PackCartonStatuses.InTransit, Orion, firstReceipt, "Lily"),
            (row.Status, row.OwnerCode, row.ReceivedAtUtc, row.ReceivedByName));

        // Orion 再撤销发出：箱回到本店，订单入库照样认得它到过（归本店、有签收时间）。
        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));
        row = Carton(carton);
        Assert.Equal((PackCartonStatuses.Sealed, Orion, firstReceipt), (row.Status, row.OwnerCode, row.ReceivedAtUtc));
        Assert.True(StoreInventoryReceiptPlanner.IsSigned(row.OwnerCode, row.ReceivedAtUtc, Orion));
        Assert.Equal((10m, 0m), (Quantity("P1", Orion), Quantity("P1", Inala)));
    }

    [Fact]
    public async Task 可以撤销的标记只给所属地点的账号_收货方查看和扫码待签收时的返回和原来一样()
    {
        // 只有发出方开了库存。
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 4));
        var onPallet = await SealedCartonAsync(packing, Lily, Inala, ("P1", 6));
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = onPallet }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));
        Tick();
        Assert.True(Ok(await packing.DispatchCartonAsync(Lily, carton)).CanUndoDispatch);
        Assert.True(Ok(await packing.DispatchPalletAsync(Lily, pallet)).CanUndoDispatch);

        // 发出方自己看：有。
        Assert.True(Ok(await packing.GetCartonAsync(Lily, carton)).CanUndoDispatch);
        Assert.True(Ok(await packing.GetPalletAsync(Lily, pallet)).CanUndoDispatch);

        // 收货方（没开库存）看得到在路上的箱和托盘，但撤销发出不是它的事：返回里没有新字段。
        AssertNoNewFields(JsonSerializer.Serialize(Ok(await packing.GetCartonAsync(Ian, carton)), ApiJson));
        AssertNoNewFields(JsonSerializer.Serialize(Ok(await packing.GetPalletAsync(Ian, pallet)), ApiJson));
        var cartonLookup = Ok(await packing.LookupForReceiveAsync(Ian, Carton(carton).CartonNo));
        Assert.True(cartonLookup.CanReceive);
        AssertNoNewFields(JsonSerializer.Serialize(cartonLookup, ApiJson));
        var palletLookup = Ok(await packing.LookupForReceiveAsync(Ian, Carton(onPallet).CartonNo));
        Assert.Equal("pallet", palletLookup.Kind);
        AssertNoNewFields(JsonSerializer.Serialize(palletLookup, ApiJson));
        // 数箱对不上、只签收一部分：这时托盘还归发出方，返回里同样没有。
        var mismatch = await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { ExpectedCartonCount = 5 });
        Assert.Equal(PackingErrorCodes.CountMismatch, mismatch.ErrorCode);
        AssertNoNewFields(JsonSerializer.Serialize(mismatch.Data, ApiJson));
    }

    // ---- 撤销签收的条件 ----

    [Fact]
    public async Task 撤销签收_签收后重新开过箱或又发出去了_都不能撤销()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var reopened = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        var forwarded = await SealedCartonAsync(packing, Lily, Inala, ("P1", 2));
        var local = await SealedCartonAsync(packing, Ian, null, ("P1", 1));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, reopened));
        Ok(await packing.DispatchCartonAsync(Lily, forwarded));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, reopened, new PackingReceiveCartonRequestDto()));
        Ok(await packing.ReceiveCartonAsync(Ian, forwarded, new PackingReceiveCartonRequestDto()));

        // 签收后开箱再封上：箱里的货可能已经变了。
        Tick();
        Ok(await packing.ReopenCartonAsync(Iris, reopened));
        Assert.Equal((409, PackingErrorCodes.ChangedAfterReceive), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, reopened)));
        Tick();
        var resealed = Ok(await packing.SealCartonAsync(Ian, reopened, new PackingSealRequestDto()));
        Assert.Null(resealed.CanUndoReceive);
        Assert.Equal((409, PackingErrorCodes.ChangedAfterReceive), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, reopened)));

        // 签收后又发给别人：最近一步已经不是签收。
        Ok(await packing.UpdateCartonHeaderAsync(Ian, forwarded, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Orion,
        }));
        Tick();
        Ok(await packing.DispatchCartonAsync(Ian, forwarded));
        Assert.Equal((409, PackingErrorCodes.NotReceived), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, forwarded)));
        // 撤销这一次发出之后，查不回更早那次签收是谁发来的：也不能撤销那次签收。
        Tick();
        var back = Ok(await packing.UndoDispatchCartonAsync(Iris, forwarded));
        Assert.Null(back.CanUndoReceive);
        Assert.Equal((409, PackingErrorCodes.NotReceived), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, forwarded)));

        // 本店自己装的箱从来没签收过。
        Assert.Equal((409, PackingErrorCodes.NotReceived), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, local)));
        Assert.Equal(5m + 2m, Quantity("P1", Inala));
    }

    // ---- 整托 ----

    [Fact]
    public async Task 整托发出和签收_每只箱各记各的_撤销整托签收和整托发出都恢复()
    {
        EnableBoth();
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        await StockOrionAsync(("P1", 20m), ("P2", 20m));
        var packing = Packing();
        var first = await SealedCartonAsync(packing, Lily, Inala, ("P1", 4));
        var second = await SealedCartonAsync(packing, Lily, Inala, ("P1", 6), ("P2", 5));
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = first }));
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = second }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));

        Tick();
        var dispatched = Ok(await packing.DispatchPalletAsync(Lily, pallet));
        Assert.True(dispatched.CanUndoDispatch);
        Assert.Equal((10m, 15m), (Quantity("P1", Orion), Quantity("P2", Orion)));
        Assert.Single(Movements(first, Orion));
        Assert.Equal(2, Movements(second, Orion).Count);
        // 托盘上的箱不能单独撤销发出。
        Assert.Equal((409, PackingErrorCodes.CartonOnPallet), await CodesAsync(packing.UndoDispatchCartonAsync(Morgan, first)));

        Tick();
        var received = Ok(await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { ExpectedCartonCount = 2 }));
        Assert.True(received.CanUndoReceive);
        Assert.Equal((10m, 5m), (Quantity("P1", Inala), Quantity("P2", Inala)));

        Tick();
        var undoneReceive = Ok(await packing.UndoReceivePalletAsync(Iris, pallet));
        Assert.Equal((PackPalletStatuses.InTransit, Orion), (undoneReceive.Status, undoneReceive.OwnerCode));
        Assert.All(undoneReceive.Cartons, carton => Assert.Equal((PackCartonStatuses.InTransit, Orion), (carton.Status, carton.OwnerCode)));
        Assert.Equal((0m, 0m), (Quantity("P1", Inala), Quantity("P2", Inala)));
        Assert.Equal((10m, 15m), (Quantity("P1", Orion), Quantity("P2", Orion)));

        Tick();
        var undoneDispatch = Ok(await packing.UndoDispatchPalletAsync(Morgan, pallet));
        Assert.Equal(PackPalletStatuses.Sealed, undoneDispatch.Status);
        Assert.All(undoneDispatch.Cartons, carton => Assert.Equal(PackCartonStatuses.Sealed, carton.Status));
        Assert.Equal((20m, 20m), (Quantity("P1", Orion), Quantity("P2", Orion)));
        Assert.Equal(2, Movements(first, Orion).Count);
    }

    [Fact]
    public async Task 整托只签收了一部分_不能整托撤销发出_撤销那一箱的签收之后可以()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var first = await SealedCartonAsync(packing, Lily, Inala, ("P1", 4));
        var second = await SealedCartonAsync(packing, Lily, Inala, ("P1", 6));
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = first }));
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = second }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));
        Tick();
        Ok(await packing.DispatchPalletAsync(Lily, pallet));
        Tick();
        var partly = Ok(await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { CartonGuids = [first] }));

        Assert.Null(partly.CanUndoDispatch);
        Assert.Equal(4m, Quantity("P1", Inala));
        Assert.Equal((409, PackingErrorCodes.PalletPartlyReceived), await CodesAsync(packing.UndoDispatchPalletAsync(Morgan, pallet)));
        // 托盘还在路上、没整托签完：不能整托撤销签收，只能撤销签了的那一箱。
        Assert.Equal((404, PackingErrorCodes.PalletNotFound), await CodesAsync(packing.UndoReceivePalletAsync(Iris, pallet)));

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, first));
        Assert.Equal(0m, Quantity("P1", Inala));
        Tick();
        Ok(await packing.UndoDispatchPalletAsync(Morgan, pallet));
        Assert.Equal(20m, Quantity("P1", Orion));
    }

    [Fact]
    public async Task 整托签完之后只撤销一箱的签收_托盘回到部分签收_那一箱可以再签收()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var first = await SealedCartonAsync(packing, Lily, Inala, ("P1", 4));
        var second = await SealedCartonAsync(packing, Lily, Inala, ("P1", 6));
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = first }));
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = second }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));
        Tick();
        Ok(await packing.DispatchPalletAsync(Lily, pallet));
        Tick();
        Ok(await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { ExpectedCartonCount = 2 }));
        Assert.Equal(10m, Quantity("P1", Inala));

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, first));

        Assert.Equal(6m, Quantity("P1", Inala));
        var row = _data.Db.Queryable<PackPallet>().First(item => item.PalletGUID == pallet);
        Assert.Equal((PackPalletStatuses.InTransit, Orion, Inala), (row.Status, row.OwnerCode, row.DestinationCode));
        Assert.Equal((PackCartonStatuses.Sealed, Inala), (Carton(second).Status, Carton(second).OwnerCode));

        Tick();
        Ok(await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { ExpectedCartonCount = 1 }));
        Assert.Equal(10m, Quantity("P1", Inala));
        Assert.Equal(Inala, _data.Db.Queryable<PackPallet>().First(item => item.PalletGUID == pallet).OwnerCode);
    }

    // ---- 箱本身没变、只是在一个动过的托盘上：移出托盘就能撤销 ----

    [Fact]
    public async Task 撤销签收_箱签收后放上了本店的托盘_没权限的先说没权限_有权限的告诉他先移出托盘_移出之后可以撤销()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));

        // 签收后店员把这只箱放上了本店新建的托盘。
        Tick();
        var pallet = Ok(await packing.CreatePalletAsync(Ian, new PackingCreatePalletRequestDto())).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Ian, pallet, new PackingAddCartonRequestDto { Code = carton }));
        // 箱本身还是签收后原样，详情里「可以撤销签收」照旧：点下去才知道要先移出托盘，所以那句提示得说清楚怎么办。
        Assert.True(Ok(await packing.GetCartonAsync(Iris, carton)).CanUndoReceive);

        // 先看这个人能不能撤销：没权限的不用白去移一趟箱。
        Assert.Equal((403, PackingErrorCodes.NotAllowed), await CodesAsync(packing.UndoReceiveCartonAsync(Ian, carton)));
        var blocked = await packing.UndoReceiveCartonAsync(Iris, carton);
        Assert.Equal(
            (409, PackingErrorCodes.CartonOnChangedPallet, "这只箱在托盘上，请先把箱移出托盘，再撤销签收"),
            (blocked.StatusCode, blocked.ErrorCode, blocked.Message));
        Assert.Equal((5m, 15m), (Quantity("P1", Inala), Quantity("P1", Orion)));
        Assert.Single(Movements(carton, Inala));

        Tick();
        Ok(await packing.RemoveCartonFromPalletAsync(Ian, pallet, carton));
        Tick();
        var undone = Ok(await packing.UndoReceiveCartonAsync(Iris, carton));

        Assert.Equal((PackCartonStatuses.InTransit, Orion), (undone.Status, undone.OwnerCode));
        Assert.Equal((0m, 15m), (Quantity("P1", Inala), Quantity("P1", Orion)));
        Assert.Equal(2, Movements(carton, Inala).Count);
    }

    [Fact]
    public async Task 撤销签收_整托签收后重新开过托_托盘上的箱先移出托盘_再撤销签收和撤销发出_两边库存都对得上()
    {
        EnableBoth();
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var first = await SealedCartonAsync(packing, Lily, Inala, ("P1", 4));
        var second = await SealedCartonAsync(packing, Lily, Inala, ("P1", 6));
        var pallet = Ok(await packing.CreatePalletAsync(Lily, new PackingCreatePalletRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        })).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = first }));
        Ok(await packing.AddCartonToPalletAsync(Lily, pallet, new PackingAddCartonRequestDto { Code = second }));
        Ok(await packing.SealPalletAsync(Lily, pallet, new PackingSealRequestDto()));
        Tick();
        Ok(await packing.DispatchPalletAsync(Lily, pallet));
        Tick();
        Ok(await packing.ReceivePalletAsync(Ian, pallet, new PackingReceivePalletRequestDto { ExpectedCartonCount = 2 }));

        // 签收后店长把托盘打开了（准备拆托）：整托撤销签收已经不行，托盘上的箱要一只只来。
        Tick();
        Ok(await packing.ReopenPalletAsync(Iris, pallet));
        Assert.Equal((409, PackingErrorCodes.ChangedAfterReceive), await CodesAsync(packing.UndoReceivePalletAsync(Iris, pallet)));
        Assert.Equal((403, PackingErrorCodes.NotAllowed), await CodesAsync(packing.UndoReceiveCartonAsync(Ian, first)));
        Assert.Equal((409, PackingErrorCodes.CartonOnChangedPallet), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, first)));
        Assert.Equal((10m, 10m), (Quantity("P1", Inala), Quantity("P1", Orion)));

        Tick();
        Ok(await packing.RemoveCartonFromPalletAsync(Ian, pallet, first));
        Tick();
        var undone = Ok(await packing.UndoReceiveCartonAsync(Iris, first));

        // 这只箱单独回到「在路上」还给发出方，不再挂在托盘上；另一只和托盘都还是接收方的。
        Assert.Equal((PackCartonStatuses.InTransit, Orion, (string?)null), (undone.Status, undone.OwnerCode, Carton(first).PalletGUID));
        Assert.Equal((PackCartonStatuses.Sealed, Inala, pallet), (Carton(second).Status, Carton(second).OwnerCode, Carton(second).PalletGUID));
        Assert.Equal(Inala, _data.Db.Queryable<PackPallet>().First(item => item.PalletGUID == pallet).OwnerCode);
        Assert.Equal((6m, 10m), (Quantity("P1", Inala), Quantity("P1", Orion)));

        // 发出方可以接着撤销这只箱的发出：发出时每只箱各记各的流水，单独撤销对得上。
        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, first));
        Assert.Equal((6m, 14m), (Quantity("P1", Inala), Quantity("P1", Orion)));
    }

    [Fact]
    public async Task 撤销签收_接收方没开库存_箱在动过的托盘上也只说这家店没有撤销()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        await StockOrionAsync(("P1", 20m));
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
        Tick();
        var pallet = Ok(await packing.CreatePalletAsync(Ian, new PackingCreatePalletRequestDto())).PalletGuid;
        Ok(await packing.AddCartonToPalletAsync(Ian, pallet, new PackingAddCartonRequestDto { Code = carton }));

        // 没开库存的店没有撤销这回事：不提移出托盘（移出了也还是不能撤销）。
        Assert.Null(Ok(await packing.GetCartonAsync(Iris, carton)).CanUndoReceive);
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), await CodesAsync(packing.UndoReceiveCartonAsync(Iris, carton)));
        Assert.Equal((409, PackingErrorCodes.UndoNotAvailable), await CodesAsync(packing.UndoReceiveCartonAsync(Ian, carton)));
    }

    // ---- 流水和库存表的先后 ----

    [Fact]
    public async Task 库存还没算过的店_调货只记流水_等整店重算时一起算进去()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion, calculated: false);
        _data.AddProduct("P1");
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5));
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));

        Assert.Equal(-5m, Assert.Single(_data.Movements(carton)).Quantity);
        Assert.Null(_data.Stock("P1", storeCode: Orion));

        var setting = _data.Db.Queryable<StoreStockSetting>().First(row => row.StoreCode == Orion);
        await _data.RecalculateAsync(setting);
        Assert.Equal(-5m, Quantity("P1", Orion));
    }

    [Fact]
    public async Task 无码商品和主档里没有的商品_调货不记库存()
    {
        EnableBoth();
        _data.AddProduct("P1");
        _data.AddProduct("OPENITEM");
        var packing = Packing();
        var carton = await SealedCartonAsync(packing, Lily, Inala, ("P1", 5), ("OPENITEM", 2));
        _data.Db.Insertable(new PackCartonItem
        {
            CartonGUID = carton,
            ProductCode = "GONE",
            Quantity = 3,
            UpdatedAtUtc = _data.Clock.Now.UtcDateTime,
        }).ExecuteCommand();
        Tick();
        Ok(await packing.DispatchCartonAsync(Lily, carton));

        Assert.Equal("P1", Assert.Single(_data.Movements(carton)).ProductCode);
    }

    /// <summary>第 4 批给返回加的字段，没开库存时一个都不能出现。</summary>
    private static void AssertNoNewFields(string json)
    {
        foreach (var added in new[] { "canUndoDispatch", "canUndoReceive", "children", "unassignedQuantity", "matchedSetCodeId" })
        {
            Assert.DoesNotContain(added, json, StringComparison.Ordinal);
        }
    }

    /// <summary>总仓按订单发给 Orion、还在路上的箱。真实的箱发出时都记了发出时间，造数据时补上。</summary>
    private string AddOrderCartonInTransit(string orderGuid, params (string ProductCode, int Quantity)[] items)
    {
        var carton = _data.AddCartonInTransit(orderGuid, items);
        var dispatchedAt = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>()
            .SetColumns(row => row.DispatchedAtUtc == dispatchedAt)
            .Where(row => row.CartonGUID == carton)
            .ExecuteCommand();
        return carton;
    }

    private static async Task<(int StatusCode, string? ErrorCode)> CodesAsync<T>(Task<PackingResult<T>> call)
    {
        var result = await call;
        Assert.False(result.Success);
        return (result.StatusCode, result.ErrorCode);
    }
}
