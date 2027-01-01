using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>分店库存的纯口径：预测滚算、新店累计、套装按子项、「没分出子项」怎么扣，以及认子项的规则。不连库。</summary>
public sealed class StoreInventoryCalculatorTests
{
    private static readonly DateTime Today = new(2027, 1, 1);
    private static readonly StockContext OldStore = new(Today, new DateTime(2026, 12, 31), IsNewStoreMode: false);

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private static StockFlow Receipt(DateTime at, decimal quantity, string slot = "") => new(slot, at, quantity, IsReceipt: true);

    private static StockFlow Out(DateTime at, decimal quantity, string slot = "") => new(slot, at, -quantity, IsReceipt: false);

    private static StockSale Sale(DateTime date, decimal quantity, string slot = "") => new(slot, date, quantity);

    /// <summary>按整店重算写库时的同一套步骤得到最终的行。</summary>
    private static StoreStock ToRow(StockResult result)
    {
        var row = new StoreStock
        {
            SetCodeId = result.SetCodeId,
            Source = result.Source,
            OpeningQuantity = result.OpeningQuantity,
            SalesQuantity = result.SalesQuantity,
            SalesToday = result.SalesToday,
            AverageDailySales = result.AverageDailySales,
        };
        StoreStockCalculator.ApplySalesToday(row, result.SalesToday);
        return row;
    }

    private static StockResult CalculateSingle(StockContext context, IEnumerable<StockFlow> flows, IEnumerable<StockSale> sales, bool hasHistory = false) =>
        Assert.Single(StoreStockCalculator.Calculate(context, [new StockSlot(string.Empty, HasMovementHistory: hasHistory)], flows, sales));

    [Fact]
    public void 预测_半年内两次进货_按方案例子得16_较可信()
    {
        var result = CalculateSingle(
            OldStore,
            [Receipt(Day(12, 2), 24), Receipt(Day(12, 20), 24)],
            [Sale(Day(12, 3), 12), Sale(Day(12, 19), 8), Sale(Day(12, 20), 5), Sale(Day(12, 30), 7)]);

        var row = ToRow(result);
        Assert.Equal(StoreStockSources.Predicted, result.Source);
        Assert.Equal(16m, row.Quantity);
        Assert.Equal(16m, row.PredictedQuantity);
        Assert.Equal(StoreStockConfidences.Credible, result.Confidence);
        Assert.False(row.IsOversold);
        Assert.Equal(Day(12, 20), result.LastReceivedAt);
        Assert.Equal(24m, result.LastReceivedQuantity);
        // 「怎么算出来的」：进 24 → 卖 20 剩 4 → 进 24 剩 28 → 卖 12 剩 16。
        Assert.Equal(
            [("receipt", 24m, 24m), ("sales", -20m, 4m), ("receipt", 24m, 28m), ("sales", -12m, 16m)],
            result.Steps.Select(step => (step.Kind, step.Quantity, step.Balance)));
        Assert.Equal((Day(12, 3), (DateTime?)Day(12, 19)), (result.Steps[1].Date, result.Steps[1].Through));
    }

    [Fact]
    public void 预测_再往前还进过一次_得26_只算最近两次会少估10()
    {
        var result = CalculateSingle(
            OldStore,
            [Receipt(Day(10, 10), 24), Receipt(Day(12, 2), 24), Receipt(Day(12, 20), 24)],
            [Sale(Day(11, 1), 14), Sale(Day(12, 10), 20), Sale(Day(12, 25), 12)]);

        Assert.Equal(26m, ToRow(result).Quantity);
        Assert.Equal(StoreStockConfidences.Credible, result.Confidence);
        Assert.Equal([24m, 10m, 34m, 14m, 38m, 26m], result.Steps.Select(step => step.Balance));
    }

    [Fact]
    public void 预测_只有一次进货标参考_没有进货不给库存()
    {
        var once = CalculateSingle(OldStore, [Receipt(Day(12, 2), 24)], [Sale(Day(12, 10), 4)]);
        Assert.Equal(20m, ToRow(once).Quantity);
        Assert.Equal(StoreStockConfidences.Reference, once.Confidence);

        // 半年内卖过但没有进货记录：不预测，不建行。
        Assert.Empty(StoreStockCalculator.Calculate(OldStore, [new StockSlot(string.Empty)], [], [Sale(Day(12, 10), 4)]));
        // 进货在半年以前的也不算。
        Assert.Empty(StoreStockCalculator.Calculate(OldStore, [new StockSlot(string.Empty)], [Receipt(new DateTime(2026, 6, 30), 24)], []));
    }

    [Fact]
    public void 预测_同一天几张单算一次进货()
    {
        var result = CalculateSingle(OldStore, [Receipt(Day(12, 2), 24), Receipt(Day(12, 2).AddHours(15), 12)], []);
        Assert.Equal(36m, ToRow(result).Quantity);
        Assert.Equal(StoreStockConfidences.Reference, result.Confidence);
        Assert.Equal(36m, result.LastReceivedQuantity);
    }

    [Fact]
    public void 预测_中间卖超从0接着算_最后小于0显示0并标卖超()
    {
        // 第一段进 10 卖 15（有进货没录进系统），第二次进 20 时从 0 接着算，不背着 −5。
        var middle = CalculateSingle(
            OldStore,
            [Receipt(Day(11, 1), 10), Receipt(Day(12, 1), 20)],
            [Sale(Day(11, 5), 15), Sale(Day(12, 5), 6)]);
        Assert.Equal(14m, ToRow(middle).Quantity);
        Assert.False(ToRow(middle).IsOversold);
        Assert.Equal((-5m, true), (middle.Steps[1].Balance, middle.Steps[1].ResetToZero));

        var final = ToRow(CalculateSingle(OldStore, [Receipt(Day(12, 1), 10)], [Sale(Day(12, 5), 13)]));
        Assert.Equal(0m, final.Quantity);
        Assert.True(final.IsOversold);
        Assert.Equal(-3m, final.OpeningQuantity);
    }

    [Fact]
    public void 预测_进货当天的销量算在这次进货之后_下次进货当天的不算在上一段()
    {
        var result = CalculateSingle(
            OldStore,
            [Receipt(Day(12, 2), 10), Receipt(Day(12, 20), 10)],
            [Sale(Day(12, 1), 99), Sale(Day(12, 2), 3), Sale(Day(12, 20), 4)]);
        // 第一次进货之前卖的 99 件不算；10 − 3 + 10 − 4。
        Assert.Equal(13m, ToRow(result).Quantity);
        Assert.Equal(7m, result.SalesQuantity);
    }

    [Fact]
    public void 预测_返仓和其它出库往下减_不算一次进货()
    {
        var result = CalculateSingle(
            OldStore,
            [Receipt(Day(12, 2), 24), Receipt(Day(12, 10), -6), Out(Day(12, 12), 2)],
            [Sale(Day(12, 5), 4)]);
        Assert.Equal(12m, ToRow(result).Quantity);
        Assert.Equal(StoreStockConfidences.Reference, result.Confidence);
        Assert.Equal(16m, result.MovementQuantity);
        // 只有返仓、没有进货的商品没有起点。
        Assert.Empty(StoreStockCalculator.Calculate(OldStore, [new StockSlot(string.Empty)], [Receipt(Day(12, 10), -6)], []));
    }

    [Fact]
    public void 新店模式_从启用日0件累加_可以为负_撤销后仍保留这一行()
    {
        var context = new StockContext(Today, Day(12, 28), IsNewStoreMode: true);
        var row = ToRow(CalculateSingle(
            context,
            [Receipt(Day(12, 28).AddHours(10), 40)],
            [Sale(Day(12, 27), 50), Sale(Day(12, 29), 2), Sale(Today, 1)],
            hasHistory: true));
        Assert.Equal(StoreStockSources.Accumulated, row.Source);
        Assert.Equal(37m, row.Quantity);
        Assert.Null(row.PredictedQuantity);

        // 撤销入库之后没有有效流水，但这一格入过库：还显示，卖掉的 3 件变成 −3（待核对），不归零。
        var undone = ToRow(CalculateSingle(context, [], [Sale(Day(12, 29), 2), Sale(Today, 1)], hasHistory: true));
        Assert.Equal(-3m, undone.Quantity);
        Assert.True(undone.IsOversold);

        // 新店里从没入过库的商品没有库存数据。
        Assert.Empty(StoreStockCalculator.Calculate(context, [new StockSlot(string.Empty)], [], [Sale(Today, 1)]));
    }

    [Fact]
    public void 日均按截至昨天的28个整天算_新店不满28天按实际天数()
    {
        var old = CalculateSingle(
            OldStore,
            [Receipt(Day(11, 1), 100)],
            [Sale(Day(12, 3), 9), Sale(Day(12, 4), 14), Sale(Day(12, 31), 14), Sale(Today, 50)]);
        // 12-04 到 12-31 是 28 天；12-03 和今天都不在里面。
        Assert.Equal(28m, old.Sales28Days);
        Assert.Equal(1m, old.AverageDailySales);
        Assert.Equal(13m, ToRow(old).Quantity);
        Assert.Equal(13m, ToRow(old).DaysOfCover);

        var fresh = CalculateSingle(
            new StockContext(Today, Day(12, 28), IsNewStoreMode: true), [Receipt(Day(12, 28), 40)], [Sale(Day(12, 29), 8)], hasHistory: true);
        Assert.Equal(2m, fresh.AverageDailySales);

        var firstDay = CalculateSingle(
            new StockContext(Today, Today, IsNewStoreMode: true), [Receipt(Today, 40)], [Sale(Today, 8)], hasHistory: true);
        Assert.Equal(0m, firstDay.AverageDailySales);
        Assert.Null(ToRow(firstDay).DaysOfCover);
    }

    [Fact]
    public void 还能卖几天_没卖过算不出_没货是0天()
    {
        Assert.Null(StoreStockCalculator.CoverDays(10m, 0m));
        Assert.Equal(0m, StoreStockCalculator.CoverDays(0m, 1.5m));
        Assert.Equal(0m, StoreStockCalculator.CoverDays(-3m, 1.5m));
        Assert.Equal(6.67m, StoreStockCalculator.CoverDays(10m, 1.5m));
    }

    [Fact]
    public void 半小时跟销量_和重新整算一次结果相同()
    {
        StockFlow[] flows = [Receipt(Day(12, 2), 24), Receipt(Today.AddHours(9), 6)];
        var morning = ToRow(CalculateSingle(OldStore, flows, [Sale(Day(12, 10), 20), Sale(Today, 1)]));
        Assert.Equal(9m, morning.Quantity);

        StoreStockCalculator.ApplySalesToday(morning, 12m);
        var evening = ToRow(CalculateSingle(OldStore, flows, [Sale(Day(12, 10), 20), Sale(Today, 12)]));
        Assert.Equal(
            (evening.Quantity, evening.IsOversold, evening.SalesQuantity, evening.DaysOfCover),
            (morning.Quantity, morning.IsOversold, morning.SalesQuantity, morning.DaysOfCover));
        Assert.Equal((0m, true), (morning.Quantity, morning.IsOversold));
        // 退货把今天的销量降回去，卖超的标记跟着取消。
        StoreStockCalculator.ApplySalesToday(morning, 9m);
        Assert.Equal((1m, false), (morning.Quantity, morning.IsOversold));
    }

    [Fact]
    public void 零点之后重算之前点的入库_先归到今天_不丢()
    {
        var result = CalculateSingle(OldStore, [Receipt(Day(12, 2), 10), Receipt(Today.AddDays(1).AddHours(1), 6)], [Sale(Today, 4)]);
        Assert.Equal(12m, ToRow(result).Quantity);
    }

    [Fact]
    public void 套装_入库12套每个子项各12_卖一个子项只减那一个()
    {
        StockSlot[] slots = [new("A"), new("B"), new("C")];
        var flows = slots.Select(slot => Receipt(Day(12, 2), 12, slot.SetCodeId)).ToList();
        var results = StoreStockCalculator.Calculate(OldStore, slots, flows, [Sale(Day(12, 10), 2, "A")]);
        Assert.Equal([("A", 10m), ("B", 12m), ("C", 12m)], results.Select(result => (result.SetCodeId, ToRow(result).Quantity)));
    }

    [Fact]
    public void 套装_没分出子项的扣在当时库存最多的子项上_并记成待核对()
    {
        StockSlot[] slots = [new("A"), new("B"), new("C")];
        var flows = slots.Select(slot => Receipt(Day(12, 2), 12, slot.SetCodeId)).ToList();
        var results = StoreStockCalculator.Calculate(
            OldStore, slots, flows,
            [Sale(Day(12, 10), 2, "A"), Sale(Day(12, 10), 1, "B")],
            // 同一天先扣分得清的：A 剩 10、B 剩 11、C 剩 12；3 件依次扣 C、B、C（B 和 C 并列时取排在前面的）。
            [new StockUnresolvedSale(Day(12, 10), ["A", "B", "C"], 3)]);
        Assert.Equal(
            [("A", 10m, 0m), ("B", 10m, 1m), ("C", 10m, 2m)],
            results.Select(result => (result.SetCodeId, ToRow(result).Quantity, result.UnresolvedSalesQuantity)));
        Assert.Equal(30m, results.Sum(result => ToRow(result).Quantity));

        // 只在候选里挑：C 更多也不扣它。退货加给候选里最少的。
        var narrowed = StoreStockCalculator.Calculate(
            OldStore, slots, flows, [Sale(Day(12, 10), 5, "A")],
            [new StockUnresolvedSale(Day(12, 11), ["A", "B"], 1), new StockUnresolvedSale(Day(12, 12), ["A", "B"], -1)]);
        Assert.Equal([8m, 11m, 12m], narrowed.Select(result => ToRow(result).Quantity));
    }

    [Fact]
    public void 套装_后加的子项只算建立之后的进货_还没有数的不参与分摊()
    {
        StockSlot[] slots = [new("A"), new("B"), new("新", CountFrom: Day(12, 15))];
        var before = StoreStockCalculator.Calculate(
            OldStore, slots,
            slots.Select(slot => Receipt(Day(12, 2), 12, slot.SetCodeId)),
            [],
            [new StockUnresolvedSale(Day(12, 20), ["A", "B", "新"], 1)]);
        // 新子项没有进货记录，就还是「无库存数据」。
        Assert.Equal([("A", 11m), ("B", 12m)], before.Select(result => (result.SetCodeId, ToRow(result).Quantity)));

        var after = StoreStockCalculator.Calculate(
            OldStore, slots,
            slots.SelectMany(slot => new[] { Receipt(Day(12, 2), 12, slot.SetCodeId), Receipt(Day(12, 20), 6, slot.SetCodeId) }),
            []);
        Assert.Equal([18m, 18m, 6m], after.Select(result => ToRow(result).Quantity));
    }

    // ---- 认子项 ----

    private static ProductSetDefinition Set(decimal mainPrice, string? mainBarcode, params ProductSetChild[] children) =>
        new("P-SET", "KI093120", mainBarcode, mainPrice, children);

    private static ProductSetChild Child(string id, string? barcode, decimal price, params string[] references) =>
        new(id, $"KI093120-{id}", barcode, price, references);

    private static string Describe(ProductSetSaleMatch match) => match.Kind switch
    {
        ProductSetSaleKinds.Child => match.Child!.SetCodeId,
        ProductSetSaleKinds.WholeSet => "整套",
        _ => "没分出:" + string.Join("/", match.Candidates.Select(child => child.SetCodeId)),
    };

    [Theory]
    // 新版收银端带了子项编号的以它为准；编号对不上（档案改过）就按码认。
    [InlineData("02", null, "9300000000001", 5, "02")]
    [InlineData("已删", null, "9300000000001", 5, "01")]
    // 旧版收银端：扫的码，大小写和空格不影响；手工输子项货号也认。
    [InlineData(null, null, " 9300000000002 ", 5, "02")]
    [InlineData(null, null, "ki093120-03", 8, "03")]
    // 引用号指向套装档案行或本店多码价行；条码后来改过的旧小票靠它认。
    [InlineData(null, "02", "旧条码", 5, "02")]
    [InlineData(null, "MULTI-3", "旧条码", 8, "03")]
    // 扫主码：收整套价是整套；收的价只有一个子项是这个价，就是那一个。
    [InlineData(null, null, "9300000000000", 15, "整套")]
    [InlineData(null, null, "KI093120", 15, "整套")]
    [InlineData(null, null, "9300000000000", 8, "03")]
    [InlineData(null, null, "9300000000000", 5, "没分出:01/02")]
    // 收的价谁都不是（改过价）：按整套。
    [InlineData(null, null, "9300000000000", 12.5, "整套")]
    public void 认子项_每个子项有自己的条码(string? setCodeId, string? reference, string lookup, double price, string expected)
    {
        var set = Set(
            15m, "9300000000000",
            Child("01", "9300000000001", 5m), Child("02", "9300000000002", 5m), Child("03", "9300000000003", 8m, "MULTI-3"));
        Assert.Equal(expected, Describe(ProductSetSaleClassifier.Classify(set, new(setCodeId, reference, lookup, (decimal)price))));
    }

    [Fact]
    public void 认子项_主码同时也是某个子项的码_按收的价分整套还是子项()
    {
        var set = Set(15m, "9300000000001", Child("01", "9300000000001", 5m), Child("02", "9300000000002", 5m));
        Assert.Equal("整套", Describe(ProductSetSaleClassifier.Classify(set, new(null, null, "9300000000001", 15m))));
        Assert.Equal("01", Describe(ProductSetSaleClassifier.Classify(set, new(null, null, "9300000000001", 5m))));

        // 子项价和整套价一样时分不出，和收银取价的先后一致：按那个子项记。
        var samePrice = Set(5m, "9300000000001", Child("01", "9300000000001", 5m), Child("02", "9300000000002", 5m));
        Assert.Equal("01", Describe(ProductSetSaleClassifier.Classify(samePrice, new(null, null, "9300000000001", 5m))));
    }

    [Fact]
    public void 认子项_同价花色扫主码_和几个子项共用一个条码_都是没分出子项()
    {
        var samePrice = Set(5m, "9300000000000", Child("01", "9300000000001", 5m), Child("02", "9300000000002", 5m));
        Assert.Equal("没分出:01/02", Describe(ProductSetSaleClassifier.Classify(samePrice, new(null, null, "9300000000000", 5m))));

        var shared = Set(
            20m, "9300000000000",
            Child("01", "9300000000009", 5m, "MULTI-1"), Child("02", "9300000000009", 5m), Child("03", "9300000000009", 7m), Child("04", "9300000000004", 5m));
        Assert.Equal("没分出:01/02", Describe(ProductSetSaleClassifier.Classify(shared, new(null, null, "9300000000009", 5m))));
        // 按原价再筛一次只剩一个，就记它。
        Assert.Equal("03", Describe(ProductSetSaleClassifier.Classify(shared, new(null, null, "9300000000009", 7m))));
        // 价格谁都对不上：候选是共用这个码的全部子项，不牵扯有自己条码的 04。
        Assert.Equal("没分出:01/02/03", Describe(ProductSetSaleClassifier.Classify(shared, new(null, null, "9300000000009", 3m))));
        // 目录里一个码只下发一行，引用号指向的是决胜出来的那个，不能当真。
        Assert.Equal("没分出:01/02", Describe(ProductSetSaleClassifier.Classify(shared, new(null, "MULTI-1", "9300000000009", 5m))));
    }

    [Fact]
    public void 认子项_整套价和子项价一样的_扫主码收了别的价_还是卖一件不是整套()
    {
        // 收银员改了价，或者卖的时候还是旧价。主码在这种商品上从来不卖整套。
        var samePrice = Set(5m, "9300000000000", Child("01", "9300000000001", 5m), Child("02", "9300000000002", 5m), Child("03", "9300000000003", 8m));
        Assert.Equal("没分出:01/02", Describe(ProductSetSaleClassifier.Classify(samePrice, new(null, null, "9300000000000", 3m))));
        Assert.Equal("03", Describe(ProductSetSaleClassifier.Classify(samePrice, new(null, null, "9300000000000", 8m))));

        var oneSame = Set(5m, "9300000000000", Child("01", "9300000000001", 5m), Child("02", "9300000000002", 8m));
        Assert.Equal("01", Describe(ProductSetSaleClassifier.Classify(oneSame, new(null, null, "9300000000000", 3m))));
    }

    [Fact]
    public void 认子项_没有价格的不拿来比()
    {
        var set = Set(0m, "9300000000000", Child("01", "9300000000001", 0m), Child("02", "9300000000002", 0m));
        Assert.Equal("整套", Describe(ProductSetSaleClassifier.Classify(set, new(null, null, "9300000000000", 0m))));
        Assert.Equal("01", Describe(ProductSetSaleClassifier.Classify(set, new(null, null, "9300000000001", 0m))));
    }
}
