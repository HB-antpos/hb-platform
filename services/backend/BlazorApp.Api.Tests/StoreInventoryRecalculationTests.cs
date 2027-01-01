using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>整店重算、跟销量、套装子项日销量：从真实的表读数，结果写回库存表。</summary>
public sealed class StoreInventoryRecalculationTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private StoreInventorySetSales SetSales => new(_data.Db, _data.Posm);

    // ---- 预测 ----

    [Fact]
    public async Task 整店重算_两次进货16_三次26_一次标参考_没进货的不给库存()
    {
        var setting = _data.Enable(Day(12, 31));
        foreach (var code in new[] { "TWO", "THREE", "ONCE", "NONE" })
        {
            _data.AddProduct(code);
        }
        // 12-02 走仓库订单，12-20 走进货单，两种单据一起算。
        _data.AddOrder(Day(12, 2), [("TWO", 30m, 24m), ("THREE", 24m, 24m), ("ONCE", 24m, 24m)]);
        _data.AddInvoice(Day(12, 20), [("TWO", 24m), ("THREE", 24m)]);
        _data.AddInvoice(Day(10, 10), [("THREE", 24m)]);
        _data.AddDailySales("TWO", Day(12, 10), 20);
        _data.AddDailySales("TWO", Day(12, 25), 12);
        _data.AddDailySales("THREE", Day(11, 1), 14);
        _data.AddDailySales("THREE", Day(12, 10), 20);
        _data.AddDailySales("THREE", Day(12, 25), 12);
        _data.AddDailySales("NONE", Day(12, 25), 3);

        await _data.RecalculateAsync(setting);

        Assert.Equal((16m, StoreStockSources.Predicted, StoreStockConfidences.Credible), Facts("TWO"));
        Assert.Equal((26m, StoreStockSources.Predicted, StoreStockConfidences.Credible), Facts("THREE"));
        Assert.Equal((24m, StoreStockSources.Predicted, StoreStockConfidences.Reference), Facts("ONCE"));
        Assert.Null(_data.Stock("NONE"));
        var untracked = await new StoreInventoryReader(_data.Db).QueryUntracked(StoreCode, Day(7, 1), Today).ToListAsync();
        Assert.Equal(["NONE"], untracked.Select(row => row.ProductCode));

        // 「怎么算出来的」和写进表里的是同一个结果。
        var explained = await new StoreInventoryRecalculator(_data.Db).ExplainAsync(setting, Today, "TWO", _data.Clock.Now.UtcDateTime);
        Assert.Equal([24m, 4m, 28m, 16m], Assert.Single(explained!.Results).Steps.Select(step => step.Balance));

        (decimal, int, int?) Facts(string code)
        {
            var stock = _data.Stock(code)!;
            return (stock.Quantity, stock.Source, stock.PredictedConfidence);
        }
    }

    [Fact]
    public async Task 启用日起的单据入库了才算_启用日之前的只按单据预测()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 10), [("P1", 10m)]);
        var later = _data.AddInvoice(Day(12, 28), [("P1", 7m)]);

        await _data.RecalculateAsync(setting);
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);

        await _data.Receipts.ReceiveAsync(Operator(), "invoice", later, new ReceiveRequest());
        Assert.Equal(17m, _data.Stock("P1")!.Quantity);
        // 入库当场算的，和整店重算一遍是同一个数，不会有行被改。
        Assert.Equal(0, await _data.RecalculateAsync(setting));
    }

    [Fact]
    public async Task 重算_没变化的行不写_半年内没进货了删掉_商品删除后停用留底()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("P3");
        _data.AddInvoice(Day(12, 1), [("P1", 10m), ("P2", 10m)]);
        _data.AddInvoice(Day(7, 5), [("P3", 10m)]);
        Assert.Equal(3, await _data.RecalculateAsync(setting));
        Assert.Equal(0, await _data.RecalculateAsync(setting));

        _data.Db.Updateable<Product>().SetColumns(row => row.IsDeleted == true).Where(row => row.ProductCode == "P2").ExecuteCommand();
        await _data.RecalculateAsync(setting, today: Day(1, 20));

        Assert.True(_data.Stock("P1")!.IsActive);
        Assert.False(_data.Stock("P2")!.IsActive);
        Assert.Null(_data.Stock("P3"));
    }

    [Fact]
    public async Task 只重算几个商品_不碰别的行()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddInvoice(Day(12, 1), [("P1", 10m), ("P2", 10m)]);
        await _data.RecalculateAsync(setting);
        _data.AddDailySales("P1", Day(12, 30), 3);
        _data.AddDailySales("P2", Day(12, 30), 3);

        await new StoreInventoryRecalculator(_data.Db).RecalculateAsync(setting, Today, ["P1"], _data.Clock.Now.UtcDateTime);

        Assert.Equal(7m, _data.Stock("P1")!.Quantity);
        Assert.Equal(10m, _data.Stock("P2")!.Quantity);
    }

    [Fact]
    public async Task 后加的子项和改成单个商品的套装_从分店当地的哪天起算_不看UTC日期()
    {
        var setting = _data.Enable(Today);
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        // 第 3 个子项是悉尼 12-15 早上 9 点加的，UTC 还是 12-14。
        _data.Db.Updateable<ProductSetCode>()
            .SetColumns(row => row.CreatedAt == new DateTime(2026, 12, 14, 22, 0, 0))
            .Where(row => row.SetCodeId == children[2])
            .ExecuteCommand();
        _data.AddInvoice(Day(12, 14), [("SET", 5m)]);
        _data.AddInvoice(Day(12, 15), [("SET", 2m)]);
        _data.AddInvoice(Day(12, 31), [("SET", 1m)]);

        await _data.RecalculateAsync(setting);
        Assert.Equal([8m, 8m, 3m], children.Select(child => _data.Stock("SET", child)!.Quantity));

        // 悉尼 1-1 早上 9 点（UTC 还是 12-31）改成只剩 1 个子项：31 号和更早按整套录的进货，不是现在这个口径。
        _data.Clock.Now = new DateTimeOffset(2027, 1, 1, 9, 0, 0, TimeSpan.FromHours(11));
        _data.Db.Updateable<ProductSetCode>().SetColumns(row => row.IsDeleted == true).Where(row => row.SetCodeId != children[0]).ExecuteCommand();
        for (var round = 0; round < 2; round++)
        {
            // 第二遍时子项的旧行已经停用，靠它停用的时间判断，结果要一样。
            await _data.RecalculateAsync(setting);
            Assert.Null(_data.Stock("SET"));
        }
        _data.AddInvoice(Day(1, 1), [("SET", 9m)]);
        await ReceiveNewestAsync();
        Assert.Equal(9m, _data.Stock("SET")!.Quantity);

        async Task ReceiveNewestAsync()
        {
            var invoice = _data.Db.Queryable<StoreLocalSupplierInvoice>().First(row => row.OrderDate == Day(1, 1)).InvoiceGUID;
            Assert.True((await _data.Receipts.ReceiveAsync(Operator(), "invoice", invoice, new ReceiveRequest())).Success);
        }
    }

    // ---- 跟销量 ----

    [Fact]
    public async Task 跟销量_只按今天的差额改_退掉之后加回来_卖超归零()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 1), [("P1", 10m)]);
        await _data.RecalculateAsync(setting);
        var recalculator = new StoreInventoryRecalculator(_data.Db);

        // 同一个商品按供应商拆成两行，要加总。
        _data.AddDailySales("P1", Today, 3);
        _data.AddDailySales("P1", Today, 1, supplierCode: "112");
        Assert.Equal(1, await recalculator.ApplyTodaySalesAsync(StoreCode, Today, _data.Clock.Now.UtcDateTime));
        Assert.Equal((6m, 4m), (_data.Stock("P1")!.Quantity, _data.Stock("P1")!.SalesToday));
        Assert.Equal(0, await recalculator.ApplyTodaySalesAsync(StoreCode, Today, _data.Clock.Now.UtcDateTime));

        // 当天统计重算后没有销量了（整单取消）。
        _data.Db.Deleteable<ProductStoreDailySalesStatistic>().Where(row => row.Date == Today).ExecuteCommand();
        await recalculator.ApplyTodaySalesAsync(StoreCode, Today, _data.Clock.Now.UtcDateTime);
        Assert.Equal((10m, 0m), (_data.Stock("P1")!.Quantity, _data.Stock("P1")!.SalesToday));

        _data.AddDailySales("P1", Today, 15);
        await recalculator.ApplyTodaySalesAsync(StoreCode, Today, _data.Clock.Now.UtcDateTime);
        Assert.Equal((0m, true), (_data.Stock("P1")!.Quantity, _data.Stock("P1")!.IsOversold));
        // 跟出来的数和重新整店算一遍一致。
        Assert.Equal(0, await _data.RecalculateAsync(setting));
    }

    // ---- 套装：按小票认子项 ----

    [Fact]
    public async Task 套装子项销量_子项码_整套_没分出_退货_各扣各的()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("SET", itemNumber: "KI1", barcode: "main", productType: 1, retailPrice: 10m);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "shared", "shared");
        _data.AddInvoice(Day(12, 1), [("SET", 12m)]);
        // 子项码卖 2 件；整套价扫主码 1 套；共用条码卖 1 件分不出是 03 还是 04。
        _data.AddTicket(Day(12, 10).AddHours(10), ("SET", "c1", null, 4m, 2), ("SET", "main", null, 10m, 1));
        var mistaken = _data.AddTicket(Day(12, 11).AddHours(10), ("SET", "c2", null, 4m, 1));
        _data.AddTicket(Day(12, 12).AddHours(10), ("SET", "shared", null, 4m, 1));
        // 12-13 把 c2 那件退了：退货行自己没有码，按原小票那一行认。
        var original = _data.Posm.Queryable<SalesOrderDetail>().First(row => row.OrderGuid == mistaken);
        var refund = _data.AddTicket(Day(12, 13).AddHours(10));
        _data.Posm.Insertable(new SalesReturnRecord
        {
            ReturnDetailGuid = "return-1",
            ReturnOrderGuid = refund,
            OriginalOrderGuid = mistaken,
            OriginalOrderDetailGuid = original.OrderDetailGuid,
            ProductCode = "SET",
            ReturnQuantity = 1m,
            ReturnAmount = 4m,
        }).ExecuteCommand();

        await SetSales.RebuildAsync(StoreCode, Day(12, 1), Today, CancellationToken.None);
        await _data.RecalculateAsync(setting);

        // 每个子项进 12：01 卖 2+1；02 卖 1+1 退 1；03、04 各卖 1，另有 1 件没分出来，先从多的那个扣。
        Assert.Equal(9m, _data.Stock("SET", children[0])!.Quantity);
        Assert.Equal(11m, _data.Stock("SET", children[1])!.Quantity);
        var shared = new[] { _data.Stock("SET", children[2])!, _data.Stock("SET", children[3])! };
        Assert.Equal(21m, shared.Sum(row => row.Quantity));
        Assert.Contains(shared, row => row.UnresolvedSalesQuantity != 0m);

        // 重跑几遍结果一样。
        var before = Snapshot();
        await SetSales.RebuildAsync(StoreCode, Day(12, 1), Today, CancellationToken.None);
        Assert.Equal(before, Snapshot());

        List<(DateTime, string, decimal)> Snapshot() =>
            _data.Db.Queryable<StoreStockSetChildDailySales>().ToList()
                .Select(row => (row.SalesDate, row.SetCodeId, row.Quantity))
                .OrderBy(row => row.SalesDate).ThenBy(row => row.SetCodeId, StringComparer.Ordinal)
                .ToList();
    }

    [Fact]
    public async Task 套装定义_子项价先看本店多码价_引用号认得本店多码价行()
    {
        _data.AddProduct("SET", productType: 1, retailPrice: 10m);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddProduct("MULTI", productType: 2);
        _data.AddSetChildren("MULTI", 2, "m1", "m2");
        _data.Db.Insertable(new StoreRetailPrice { UUID = "rp-1", StoreCode = StoreCode, ProductCode = "SET", StoreRetailPriceValue = 12m, IsActive = true }).ExecuteCommand();
        _data.Db.Insertable(new StoreMultiCodeProduct
        {
            UUID = "mc-1",
            StoreCode = StoreCode,
            ProductCode = "SET",
            MultiCodeProductCode = $"S{children[0]}",
            MultiBarcode = "c1",
            MultiCodeRetailPrice = 5m,
            IsActive = true,
        }).ExecuteCommand();

        var definitions = await SetSales.LoadDefinitionsAsync(StoreCode);

        var set = Assert.Single(definitions).Value;
        Assert.Equal(12m, set.RetailPrice);
        Assert.Equal([5m, 4m], set.Children.Select(child => child.RetailPrice));
        var match = StoreInventorySetSales.Classify(set, new SetSaleTicketLine("t", Today, "SET", 1m, "mc-1", null, 5m));
        Assert.Equal((ProductSetSaleKinds.Child, children[0]), (match.Kind, match.Child!.SetCodeId));
    }
}
