using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>预测校验（方案第 5 节）：盘之前预测的和实际盘到的差多少，按供应商看能不能信。</summary>
public sealed class StockForecastCheckTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();
    private readonly StoreStocktakeScenario _shop;

    public StockForecastCheckTests()
    {
        _data.AddScheduledTaskTables();
        _shop = new StoreStocktakeScenario(_data);
        _data.Enable(calculated: false);
    }

    public void Dispose() => _data.Dispose();

    private static DateTime At(int month, int day, int hour = 0) => new(month >= 7 ? 2026 : 2027, month, day, hour, 0, 0);

    private async Task<ForecastCheckDto> GetAsync(int? days = null, string? supplierCode = null)
    {
        var result = await _shop.ForecastCheck.GetAsync(HeadOffice, new() { StoreCode = StoreCode, Days = days, SupplierCode = supplierCode });
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    [Fact]
    public async Task 照盘点时的预测和实盘比_分五档_按供应商给结论_差得多的列出来()
    {
        _data.Db.Insertable(new HBLocalSupplier { Guid = "s-1", LocalSupplierCode = "S1", Name = "Good Supplier" }).ExecuteCommand();
        // S1：每个预测 20，实盘 20、19、21、20、18 → 合计差 2%，可以信。
        decimal[] good = [20m, 19m, 21m, 20m, 18m];
        for (var index = 0; index < good.Length; index++)
        {
            _data.AddProduct($"G{index}", supplierCode: "S1");
            _data.AddInvoice(At(12, 1), [($"G{index}", 20m)]);
        }
        // S2：预测比实盘高一大截，偏高。
        for (var index = 0; index < 5; index++)
        {
            _data.AddProduct($"H{index}", supplierCode: "S2");
            _data.AddInvoice(At(12, 1), [($"H{index}", 20m)]);
        }
        // S3：只有两个商品，看不出来；一个卖超了（有进货没录），一个是还有半年以前的货。
        _data.AddProduct("U1", supplierCode: "S3");
        _data.AddProduct("U2", supplierCode: "S3");
        _data.AddInvoice(At(12, 1), [("U1", 5m), ("U2", 10m)]);
        _data.AddDailySales("U1", At(12, 20), 9);
        // 没有供应商的；没有预测值的（半年内没进过货）不参与。
        _data.AddProduct("NO-SUPPLIER", supplierCode: "");
        _data.AddInvoice(At(12, 1), [("NO-SUPPLIER", 4m)]);
        _data.AddProduct("NO-FORECAST", supplierCode: "S1");
        await _shop.MoveToAsync(At(12, 28, 10));
        await _shop.CountAsync(
            await _shop.AddAreaAsync("过道 3"),
            [
                .. good.Select((quantity, index) => ($"9G{index}", quantity)),
                .. Enumerable.Range(0, 5).Select(index => ($"9H{index}", 10m)),
                ("9U1", 12m), ("9U2", 14m), ("9NO-SUPPLIER", 4m), ("9NO-FORECAST", 7m),
            ]);
        // 盘完又卖了很多：对比的是盘点那一刻的预测，不受影响。
        _shop.Sell("G0", At(12, 29, 10), 15);
        await _shop.MoveToAsync(At(1, 1, 10));

        var check = await GetAsync();
        Assert.Equal(new DateOnly(2026, 10, 4), check.From); // 含今天 90 天
        Assert.Equal((13, 5, 6, 2), (check.ComparedCount, check.WithinCount, check.OverCount, check.UnderCount));
        Assert.Equal([("under-30", 1), ("under-10", 1), ("within", 5), ("over-10", 1), ("over-30", 5)], check.Bands.Select(band => (band.Band, band.Count)));
        Assert.Equal(
            [("S1", 5, "trusted", 2.0m), ("S2", 5, "high", 100m), ("S3", 2, "few", -61.5m), (null, 1, "few", 0m)],
            check.Suppliers.Select(supplier => (supplier.SupplierCode, supplier.ComparedCount, supplier.Verdict, supplier.AverageDeviation!.Value)));
        Assert.Equal("Good Supplier", check.Suppliers[0].SupplierName);
        var worst = check.Items[0];
        Assert.Equal(("U1", 0m, 12m, -12m, -100m, "unrecorded-receipt", "过道 3"), (
            worst.ProductCode, worst.PredictedQuantity, worst.CountedQuantity, worst.Difference, worst.Deviation!.Value, worst.LikelyReason, worst.AreaName));
        Assert.Equal("loss-or-use", check.Items.Single(item => item.ProductCode == "H0").LikelyReason);
        Assert.Equal("older-stock", check.Items.Single(item => item.ProductCode == "U2").LikelyReason);
        Assert.DoesNotContain(check.Items, item => item.ProductCode == "G0");

        // 只看一家供应商：数字和商品都只算它的，供应商表还列全部。
        var selected = await GetAsync(supplierCode: "s3");
        Assert.Equal((2, 4, 2), (selected.ComparedCount, selected.Suppliers.Count, selected.Items.Count));
    }

    [Fact]
    public async Task 一个商品只取最近一次_作废的和期间之外的不算_盘到0件算不出百分比()
    {
        _data.AddProduct("P1", supplierCode: "S1");
        _data.AddInvoice(At(12, 1), [("P1", 20m)]);
        await _shop.MoveToAsync(At(12, 20, 10));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("9P1", 20m));
        await _shop.MoveToAsync(At(12, 30, 10));
        var last = await _shop.CountAsync(area, ("9P1", 0m));

        var check = await GetAsync();
        var item = Assert.Single(check.Items);
        Assert.Equal((1, last, 20m, 0m, null, "loss-or-use"), (
            check.ComparedCount, item.CountGuid, item.PredictedQuantity, item.CountedQuantity, item.Deviation, item.LikelyReason));
        Assert.Null(check.Suppliers.Single().AverageDeviation);

        Assert.True((await _shop.Submits.VoidAsync(Manager, last, new())).Success);
        check = await GetAsync();
        Assert.Equal((1, 1), (check.ComparedCount, check.WithinCount));
        Assert.Equal(0, (await GetAsync(days: 7)).ComparedCount); // 12-20 在 7 天之外
        await _shop.MoveToAsync(At(1, 1, 10));
        Assert.Equal(1, (await GetAsync(days: 9999)).ComparedCount);
    }

    [Fact]
    public async Task 新店没有预测_套装一个子项算一个_只给能管理的人看()
    {
        _data.AddProduct("SET", productType: 1, supplierCode: "S1");
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddInvoice(At(12, 1), [("SET", 10m)]);
        await _shop.MoveToAsync(At(1, 1, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("c1", 10m), ("c2", 2m));

        var check = await GetAsync();
        Assert.Equal((2, 1, 1), (check.ComparedCount, check.WithinCount, check.OverCount));
        Assert.Equal((children[1], children[1]), (check.Items.Single().SetCodeId, check.Items.Single().ChildItemNumber));
        foreach (var op in new[] { Manager, Staff })
        {
            Assert.Equal(403, (await _shop.ForecastCheck.GetAsync(op, new() { StoreCode = StoreCode })).StatusCode);
        }

        // 新店模式：库存从入库累计来，没有预测，盘了也没有可比的。
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.IsNewStoreMode == true).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        await _shop.MoveToAsync(At(1, 2, 10));
        await _shop.CountAsync(null, ("c1", 3m), ("c2", 3m));
        Assert.Equal((At(1, 1, 10), 2), ((await GetAsync()).Items.Single().CountedAt, (await GetAsync()).ComparedCount));
    }
}
