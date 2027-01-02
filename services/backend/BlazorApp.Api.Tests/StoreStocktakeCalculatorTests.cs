using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>不停业盘点的纯口径（方案 3.5、第 9 节）：盘点那一刻前后怎么切、多区域怎么合、和预测怎么并排。不连库。</summary>
public sealed class StoreStocktakeCalculatorTests
{
    private const string Aisle3 = "aisle-3";
    private const string Aisle7 = "aisle-7";
    private const string Queue = "queue";

    /// <summary>周五。</summary>
    private static readonly DateTime Today = new(2027, 1, 1);
    private static readonly StockContext OldStore = new(Today, new DateTime(2026, 12, 15), IsNewStoreMode: false);
    private static readonly StockContext NewStore = new(Today, new DateTime(2026, 12, 15), IsNewStoreMode: true);

    private static DateTime At(int month, int day, int hour = 0, int minute = 0) =>
        new(month >= 2 ? 2026 : 2027, month, day, hour, minute, 0);

    private static StockFlow Receipt(DateTime at, decimal quantity, string slot = "") => new(slot, at, quantity, IsReceipt: true);

    private static StockFlow Out(DateTime at, decimal quantity, string slot = "") => new(slot, at, -quantity, IsReceipt: false);

    private static StockSale Sale(DateTime date, decimal quantity, string slot = "") => new(slot, date.Date, quantity);

    private static StockCount Count(
        DateTime at, decimal shelf, string? area = Aisle3, decimal box = 0m, decimal before = 0m, decimal after = 0m,
        string slot = "", DateTime? closedAt = null) =>
        new(slot, $"{at:MMddHHmm}-{area}-{slot}", area, at, shelf, box, before, after, closedAt);

    private static StockResult Calculate(
        StockContext context, IEnumerable<StockFlow> flows, IEnumerable<StockSale> sales, params StockCount[] counts) =>
        Assert.Single(StoreStockCalculator.Calculate(
            context, [new StockSlot(string.Empty, HasMovementHistory: true)], flows, sales, counts: counts));

    private static decimal Quantity(StockResult result) => result.OpeningQuantity - result.SalesToday;

    /// <summary>写进库存表的样子，今天的销量还没应用。</summary>
    private static StoreStock ToRow(StockResult result) =>
        new()
        {
            Source = result.Source,
            OpeningQuantity = result.OpeningQuantity,
            SalesQuantity = result.SalesQuantity,
            SalesToday = result.SalesToday,
            PredictedQuantity = result.PredictedQuantity,
            AverageDailySales = result.AverageDailySales,
        };

    [Fact]
    public void 两点半盘到货架10箱里24_实盘34_之后卖2件剩32_之前卖的1件不再扣()
    {
        // 当天一共卖 3 件：14:20 卖 1 件在盘点之前，14:40 卖 2 件在盘点之后。
        var result = Calculate(
            OldStore,
            [Receipt(At(11, 20), 60)],
            [Sale(At(12, 10), 21), Sale(Today, 3)],
            Count(At(1, 1, 14, 32), 10, box: 24, before: 1, after: 2));

        Assert.Equal(StoreStockSources.Counted, result.Source);
        Assert.Equal(34m, result.BaselineQuantity);
        Assert.Equal(At(1, 1, 14, 32), result.BaselineAt);
        Assert.Equal(At(1, 1, 14, 32), result.LastCountedAt);
        Assert.Equal(32m, Quantity(result));
        Assert.Equal((2m, 3m), (result.SalesQuantity, result.SalesToday));
        // 盘点那一刻预测是 60 − 21 − 1 = 38，多估 4 件。
        var snapshot = Assert.Single(result.Counts);
        Assert.Equal((38m, (decimal?)-4m), (snapshot.SystemQuantity!.Value, snapshot.Difference));
        Assert.Equal((38m, StoreStockSources.Predicted), (snapshot.PredictedQuantity!.Value, snapshot.SystemSource!.Value));
        // 现在的对比值接着往下减：60 − 21 − 3 = 36。
        Assert.Equal(36m, result.PredictedQuantity);
        // 「怎么算出来的」：盘点 34 → 之后卖 2 → 32。
        Assert.Equal(
            [("count", 34m, 34m), ("sales", -2m, 32m)],
            result.Steps.Select(step => (step.Kind, step.Quantity, step.Balance)));
        Assert.Equal((10m, 24m, 1m), (
            result.Steps[0].Count!.Count.ShelfQuantity, result.Steps[0].Count!.Count.BoxQuantity, result.Steps[0].Count!.Count.SalesBeforeOnDay));
    }

    [Fact]
    public void 周一过道3盘到5件_周三过道7盘到8件_其间卖2件_库存11()
    {
        // 周一当天盘完之后卖 1 件，周二卖 1 件。
        var result = Calculate(
            OldStore,
            [Receipt(At(12, 1), 20)],
            [Sale(At(12, 28), 3), Sale(At(12, 29), 1)],
            Count(At(12, 28, 10), 5, Aisle3, before: 2, after: 1),
            Count(At(12, 30, 11), 8, Aisle7));

        Assert.Equal(11m, Quantity(result));
        var second = result.Counts[1];
        var other = Assert.Single(second.OtherAreas);
        Assert.Equal((Aisle3, At(12, 28, 10), 5m, 2m, 3m), (other.AreaGuid, other.CountedAt, other.CountedQuantity, other.SoldQuantity, other.Remaining));
        // 第二次盘之前系统里就是实盘 5 − 2 = 3，这次多出 8 件。
        Assert.Equal((3m, 8m), (second.SystemQuantity!.Value, second.Difference!.Value));
        Assert.Equal((StoreStockSources.Counted, At(12, 28, 10)), (second.SystemSource!.Value, second.SystemCountedAt!.Value));
    }

    [Fact]
    public void 其它区域的数量最少减到0_重盘同一个区域是取代不是累加()
    {
        var soldOut = Calculate(
            OldStore, [], [Sale(At(12, 29), 9)],
            Count(At(12, 28, 10), 5, Aisle3), Count(At(12, 30, 11), 8, Aisle7));
        Assert.Equal(8m, Quantity(soldOut));
        Assert.Equal(0m, soldOut.Counts[1].OtherAreas.Single().Remaining);

        var recounted = Calculate(
            OldStore, [], [],
            Count(At(12, 28, 10), 5, Aisle3), Count(At(12, 30, 11), 8, Aisle7), Count(At(12, 31, 9), 6, Aisle3));
        Assert.Equal(14m, Quantity(recounted));
    }

    [Fact]
    public void 三个区域都有的商品_卖一件只从一个区域扣_不会越多区域少估越多()
    {
        var result = Calculate(
            OldStore, [], [Sale(At(12, 29), 2)],
            Count(At(12, 28, 9), 5, Aisle3), Count(At(12, 28, 10), 4, Queue), Count(At(12, 30, 11), 8, Aisle7));

        Assert.Equal(15m, Quantity(result));
        Assert.Equal([(Aisle3, 3m), (Queue, 4m)], result.Counts[2].OtherAreas.Select(area => (area.AreaGuid, area.Remaining)));
    }

    [Fact]
    public void 同一天盘两个区域_中间卖的按小票时间切()
    {
        // 9:00 盘过道 3，11:00 盘过道 7；9 点前卖 1，9–11 点卖 2，11 点后卖 3。
        var result = Calculate(
            OldStore, [], [Sale(Today, 6)],
            Count(At(1, 1, 9), 5, Aisle3, before: 1, after: 5), Count(At(1, 1, 11), 8, Aisle7, before: 3, after: 3));

        // 过道 7 的 8 + 过道 3 剩下的 3 − 11 点后卖的 3。
        Assert.Equal(8m, Quantity(result));
        Assert.Equal(3m, result.Counts[1].SystemQuantity);
    }

    [Fact]
    public void 单品盘点数的是全店_之前各区域盘的不再作数_之后盘区域只和之后的合()
    {
        var single = Calculate(
            OldStore, [], [],
            Count(At(12, 28, 9), 5, Aisle3), Count(At(12, 28, 10), 4, Queue), Count(At(12, 30, 11), 7, area: null));
        Assert.Equal(7m, Quantity(single));

        var area = Calculate(
            OldStore, [], [],
            Count(At(12, 28, 9), 5, Aisle3), Count(At(12, 30, 11), 7, area: null), Count(At(12, 31, 9), 6, Aisle7));
        Assert.Equal(6m, Quantity(area));
    }

    [Fact]
    public void 区域停用之后再盘别处_不把它上次的数量加进来_停用之前盘过的照旧()
    {
        var closedAt = At(12, 31, 8);
        StockCount Old(DateTime at, decimal quantity) => Count(at, quantity, Aisle3, closedAt: closedAt);

        // 停用之前盘的过道 7 仍然带着过道 3 的 5 件：停用一个区域不会让库存自己变。
        Assert.Equal(13m, Quantity(Calculate(OldStore, [], [], Old(At(12, 28, 9), 5), Count(At(12, 30, 11), 8, Aisle7))));
        // 停用之后再盘过道 7，才不算它。
        Assert.Equal(9m, Quantity(Calculate(OldStore, [], [], Old(At(12, 28, 9), 5), Count(At(12, 31, 11), 9, Aisle7))));
        // 只在停用的区域盘过的，实盘数也还在。
        Assert.Equal(5m, Quantity(Calculate(OldStore, [], [], Old(At(12, 28, 9), 5))));
    }

    [Fact]
    public void 盘点之前的进出已经在货架上_之后的入库和自用照常加减()
    {
        var day = new DateTime(2026, 12, 30);
        var result = Calculate(
            OldStore,
            [Receipt(day.AddHours(9), 24), Receipt(day.AddHours(16), 12), Out(day.AddHours(17), 2), Out(At(12, 31, 10), 1)],
            [Sale(At(12, 31), 4)],
            Count(day.AddHours(14), 30));

        Assert.Equal(35m, Quantity(result)); // 30 + 12 − 2 − 1 − 4
        Assert.Equal((9m, 4m), (result.MovementQuantity, result.SalesQuantity));
        Assert.Equal(
            [("count", 30m), ("receipt", 42m), ("out", 40m), ("out", 39m), ("sales", 35m)],
            result.Steps.Select(step => (step.Kind, step.Balance)));
    }

    [Fact]
    public void 两个区域之间进过货_不知道放在哪_不算进其它区域_但要提醒()
    {
        var result = Calculate(
            OldStore, [Receipt(At(12, 29, 9), 24)], [],
            Count(At(12, 28, 10), 5, Aisle3), Count(At(12, 30, 11), 8, Aisle7));

        Assert.Equal(13m, Quantity(result));
        Assert.Equal(24m, result.Counts[1].OtherAreas.Single().MovedQuantity);
        Assert.Equal(29m, result.Counts[1].SystemQuantity); // 系统里当时是 5 + 24，差 −16，提交前会标「差得多」。
    }

    [Fact]
    public void 实盘数可以为负_不归零_标卖超()
    {
        var result = Calculate(
            OldStore, [Receipt(At(12, 31, 9), 10)], [Sale(At(12, 30), 5), Sale(At(12, 31), 1)], Count(At(12, 29, 10), 3));

        Assert.Equal(7m, Quantity(result)); // 3 − 5 = −2，再进 10 是 8，卖 1 剩 7：实数不像预测那样在进货前归零。
        Assert.DoesNotContain(result.Steps, step => step.ResetToZero);

        // 进货之前那天的样子：盘到 3 件又卖了 5 件，照实显示 −2 并标卖超。
        var short5 = Calculate(OldStore, [Receipt(At(12, 1), 10)], [Sale(At(12, 30), 5)], Count(At(12, 29, 10), 3));
        var row = ToRow(short5);
        StoreStockCalculator.ApplySalesToday(row, short5.SalesToday);
        Assert.Equal((-2m, true, 0m), (row.Quantity, row.IsOversold, row.DaysOfCover!.Value));
    }

    /// <summary>货来了又走的一来一回两笔：来的那天、走的那天。</summary>
    [Theory]
    [InlineData(18, 10, "盘的时候还没来：+24 再 −24")]
    [InlineData(22, 34, "盘的时候还在：实盘数里有它，走的时候减掉")]
    [InlineData(28, 10, "盘的时候已经走了：都不用管")]
    [InlineData(null, 0, "没盘过：当没发生过")]
    public void 货来了又走的_什么时候盘都不会多算少算(int? countDay, int counted, string because)
    {
        StockFlow[] flows =
        [
            Receipt(At(12, 1), 10),
            Receipt(At(12, 20), 24) with { CountOnly = true },
            Receipt(At(12, 25), -24) with { CountOnly = true },
        ];
        var result = Calculate(OldStore, flows, [], countDay is { } day ? [Count(At(12, day, 10), counted)] : []);
        Assert.True(Quantity(result) == 10m, because);
        // 预测那条线从头到尾当没发生过：不算进货，也不影响「较可信 / 参考」和最近进货。
        Assert.Equal((10m, StoreStockConfidences.Reference, At(12, 1), 10m), (
            result.PredictedQuantity ?? Quantity(result), result.Confidence!.Value, result.LastReceivedAt!.Value, result.LastReceivedQuantity!.Value));
        if (countDay != null)
        {
            Assert.Equal(10m, Assert.Single(result.Counts).PredictedQuantity);
        }
    }

    [Theory]
    [InlineData(18, 44)]
    [InlineData(22, 34)]
    [InlineData(28, 44)]
    public void 发出去又撤回来的_什么时候盘都不会多算少算(int countDay, int counted)
    {
        StockFlow[] flows =
        [
            Receipt(At(12, 1), 44),
            Out(At(12, 20), 10) with { CountOnly = true },
            Receipt(At(12, 25), 10) with { CountOnly = true },
        ];
        var result = Calculate(OldStore, flows, [], Count(At(12, countDay, 10), counted));
        Assert.Equal((44m, 44m), (Quantity(result), result.PredictedQuantity!.Value));
    }

    [Fact]
    public void 盘过的商品_预测照旧在旁边算_和没盘过时一样()
    {
        StockFlow[] flows = [Receipt(At(12, 2), 24), Receipt(At(12, 20), 24)];
        StockSale[] sales = [Sale(At(12, 3), 12), Sale(At(12, 19), 8), Sale(At(12, 20), 5), Sale(At(12, 30), 7)];
        var uncounted = Calculate(OldStore, flows, sales);
        var counted = Calculate(OldStore, flows, sales, Count(At(12, 21, 9), 50), Count(At(12, 29, 9), 2));

        Assert.Equal(Quantity(uncounted), counted.PredictedQuantity);
        Assert.Equal(uncounted.Confidence, counted.Confidence);
        Assert.Equal((uncounted.LastReceivedAt, uncounted.LastReceivedQuantity), (counted.LastReceivedAt, counted.LastReceivedQuantity));
        Assert.Equal((uncounted.Sales28Days, uncounted.AverageDailySales), (counted.Sales28Days, counted.AverageDailySales));
        Assert.Equal(-5m, Quantity(counted)); // 2 − 7
    }

    [Fact]
    public void 盘点那一刻的预测_当天盘点前进的货算_盘点后的不算_卖超的记0并打标()
    {
        var day = new DateTime(2026, 12, 30);
        var received = Calculate(
            OldStore, [Receipt(At(12, 1), 10), Receipt(day.AddHours(9), 24), Receipt(day.AddHours(16), 50)],
            [Sale(At(12, 20), 16), Sale(day, 5)], Count(day.AddHours(14), 20, before: 2, after: 3));
        // 10 − 16 卖超归零，进 24，盘点前卖 2。
        Assert.Equal((22m, false), (received.Counts[0].PredictedQuantity!.Value, received.Counts[0].IsPredictedOversold));
        Assert.Equal(StoreStockConfidences.Credible, received.Counts[0].PredictedConfidence);

        var oversold = Calculate(OldStore, [Receipt(At(12, 1), 10)], [Sale(At(12, 20), 16)], Count(day.AddHours(14), 46));
        Assert.Equal((0m, true), (oversold.Counts[0].PredictedQuantity!.Value, oversold.Counts[0].IsPredictedOversold));
        Assert.Equal(46m, oversold.Counts[0].Difference);
        Assert.Equal(StoreStockConfidences.Reference, oversold.Counts[0].PredictedConfidence);
    }

    [Fact]
    public void 原来没有库存数据的_盘完就有数_没有可比的差异()
    {
        var result = Calculate(OldStore, [], [Sale(At(12, 20), 3), Sale(Today, 2)], Count(At(12, 31, 10), 12));

        Assert.Equal((StoreStockSources.Counted, 10m), (result.Source, Quantity(result)));
        Assert.Null(result.PredictedQuantity);
        Assert.Null(result.Confidence);
        var snapshot = Assert.Single(result.Counts);
        Assert.Null(snapshot.SystemQuantity);
        Assert.Null(snapshot.SystemSource);
        Assert.Null(snapshot.Difference);
    }

    [Fact]
    public void 盘过半年以上没再盘_还是实数_不会又变回预测()
    {
        var longAgo = new DateTime(2026, 3, 2, 10, 0, 0);
        var result = Calculate(
            OldStore,
            [Receipt(new DateTime(2026, 4, 1), 12), Receipt(At(12, 1), 24)],
            [Sale(longAgo, 9), Sale(new DateTime(2026, 5, 1), 6), Sale(At(12, 10), 5)],
            Count(longAgo, 30, before: 7, after: 2));

        Assert.Equal((StoreStockSources.Counted, 53m), (result.Source, Quantity(result))); // 30 − 2 + 12 − 6 + 24 − 5
        // 预测只看半年：只有 12-01 那次进货。
        Assert.Equal((19m, StoreStockConfidences.Reference), (result.PredictedQuantity!.Value, result.Confidence!.Value));
        Assert.Equal(At(12, 1), result.LastReceivedAt);
    }

    [Fact]
    public void 新店模式_第一次盘点后从入库累计变成实盘()
    {
        var result = Calculate(
            NewStore, [Receipt(At(12, 20, 9), 24)], [Sale(At(12, 22), 30)], Count(At(12, 30, 10), 3));

        Assert.Equal((StoreStockSources.Counted, 3m), (result.Source, Quantity(result)));
        Assert.Equal((-6m, StoreStockSources.Accumulated, 9m), (
            result.Counts[0].SystemQuantity!.Value, result.Counts[0].SystemSource!.Value, result.Counts[0].Difference!.Value));
        Assert.Null(result.Counts[0].PredictedQuantity); // 新店没有预测可比。
        Assert.Null(result.Confidence);

        // 启用日改晚过的：启用日之前盘的不算，还是从启用日 0 件开始。
        var restarted = Calculate(NewStore, [Receipt(At(12, 20, 9), 24)], [], Count(At(12, 10, 10), 3));
        Assert.Equal((StoreStockSources.Accumulated, 24m), (restarted.Source, Quantity(restarted)));
    }

    [Fact]
    public void 过了零点夜里还没重算时盘的_先归到今天_当天的销量都算盘点之前()
    {
        // 库存还停在 1-1，1-2 凌晨盘点；1-2 已经卖了 1 件（盘点前 1、盘点后 2）。
        var result = Calculate(
            OldStore, [Receipt(At(12, 1), 40)], [Sale(Today, 5)], Count(At(1, 2, 7), 20, before: 1, after: 2));

        Assert.Equal(20m, Quantity(result)); // 1-2 的销量等换了天再扣。
        Assert.Equal(34m, result.Counts[0].SystemQuantity); // 40 − 5 − 1
        Assert.Equal(5m, result.SalesToday);
    }

    [Fact]
    public void 套装_盘哪个子项只改哪个_当天没分出子项的不扣在当天盘过的子项上()
    {
        StockSlot[] slots = [new("A"), new("B")];
        var results = StoreStockCalculator.Calculate(
            OldStore,
            slots,
            [Receipt(At(12, 1), 10, "A"), Receipt(At(12, 1), 10, "B")],
            [Sale(At(12, 20), 4, "A")],
            [new StockUnresolvedSale(new DateTime(2026, 12, 30), ["A", "B"], 1), new StockUnresolvedSale(Today, ["A", "B"], 1)],
            [Count(At(12, 30, 10), 15, slot: "A")]);

        var a = results.Single(result => result.SetCodeId == "A");
        var b = results.Single(result => result.SetCodeId == "B");
        // 盘点当天的那 1 件按规则先扣在 B（当时最多）；第二天的扣在显示最多的 A 上，A 是实盘 15。
        Assert.Equal((StoreStockSources.Counted, 14m, 1m), (a.Source, Quantity(a), a.UnresolvedSalesQuantity));
        Assert.Equal((StoreStockSources.Predicted, 9m), (b.Source, Quantity(b)));
    }

    [Fact]
    public void 套装_盘点当天分不出子项又扣在盘过的那个上的_不扣数量_列进待核对()
    {
        // 当天卖了 6 件不知道是哪个：B 从 10 扣到 6（4 件）和 A 一样多，再各扣 1 件。
        var results = StoreStockCalculator.Calculate(
            OldStore,
            [new StockSlot("A"), new StockSlot("B")],
            [Receipt(At(12, 1), 6, "A"), Receipt(At(12, 1), 10, "B")],
            [],
            [new StockUnresolvedSale(new DateTime(2026, 12, 30), ["A", "B"], 6)],
            [Count(At(12, 30, 10), 15, slot: "A")]);

        var a = results.Single(result => result.SetCodeId == "A");
        var b = results.Single(result => result.SetCodeId == "B");
        Assert.Equal((15m, 1m), (Quantity(a), a.UnresolvedSalesQuantity));
        Assert.Equal((5m, 5m), (Quantity(b), b.UnresolvedSalesQuantity));

        // 第二天再盘一次：前一天的已经和这次没关系了。
        var again = StoreStockCalculator.Calculate(
            OldStore,
            [new StockSlot("A"), new StockSlot("B")],
            [Receipt(At(12, 1), 6, "A"), Receipt(At(12, 1), 10, "B")],
            [],
            [new StockUnresolvedSale(new DateTime(2026, 12, 30), ["A", "B"], 6)],
            [Count(At(12, 30, 10), 15, slot: "A"), Count(At(12, 31, 10), 14, slot: "A")]).Single(result => result.SetCodeId == "A");
        Assert.Equal((14m, 0m), (Quantity(again), again.UnresolvedSalesQuantity));
    }

    [Fact]
    public void 今天没盘过的实盘行_半小时跟销量和重新整算一次结果相同()
    {
        StockFlow[] flows = [Receipt(At(12, 1), 40)];
        StoreStock Row(decimal soldToday)
        {
            var result = Calculate(OldStore, flows, [Sale(At(12, 31), 2), Sale(Today, soldToday)], Count(At(12, 30, 10), 20));
            var row = ToRow(result);
            StoreStockCalculator.ApplySalesToday(row, result.SalesToday);
            return row;
        }

        var followed = Row(3);
        StoreStockCalculator.ApplySalesToday(followed, 7);
        var recalculated = Row(7);
        Assert.Equal(11m, recalculated.Quantity);
        Assert.Equal(
            (recalculated.Quantity, recalculated.SalesQuantity, recalculated.PredictedQuantity, recalculated.IsOversold, recalculated.DaysOfCover),
            (followed.Quantity, followed.SalesQuantity, followed.PredictedQuantity, followed.IsOversold, followed.DaysOfCover));
    }

    [Fact]
    public void 去掉已经被取代的盘点行_现在的库存和再盘一次的差异都不变()
    {
        // 随便造几百种盘法，只留用得上的几行，算出来要和全部都给时一模一样。
        var random = new Random(20270102);
        string?[] areas = [Aisle3, Aisle7, Queue, null];
        for (var round = 0; round < 300; round++)
        {
            StockFlow[] flows = [Receipt(At(12, 1), random.Next(5, 60)), Receipt(At(12, random.Next(16, 31), 13), random.Next(1, 20))];
            var sales = Enumerable.Range(10, 22).Select(day => Sale(new DateTime(2026, 12, 1).AddDays(day), random.Next(0, 4))).ToList();
            var history = Enumerable.Range(0, random.Next(1, 9))
                .Select(_ => At(12, random.Next(15, 31), random.Next(9, 17), random.Next(0, 60)))
                .Distinct()
                .Select(at => Count(at, random.Next(0, 15), areas[random.Next(areas.Length)], random.Next(0, 3), random.Next(0, 3), random.Next(0, 3)))
                .ToList();
            var again = Count(At(12, 31, 18), 9, areas[random.Next(areas.Length)], before: 1, after: 1);

            var full = Calculate(OldStore, flows, sales, [.. history, again]);
            var pruned = Calculate(OldStore, flows, sales, [.. StockCountTrack.Relevant(history), again]);
            Assert.Equal(Quantity(full), Quantity(pruned));
            Assert.Equal(full.Counts[^1].SystemQuantity, pruned.Counts[^1].SystemQuantity);
            Assert.Equal(full.Counts[^1].OtherAreas, pruned.Counts[^1].OtherAreas);

            Assert.Equal(
                Quantity(Calculate(OldStore, flows, sales, [.. history])),
                Quantity(Calculate(OldStore, flows, sales, [.. StockCountTrack.Relevant(history)])));
        }
    }

    [Fact]
    public void 晚盘的先提交_后来补进一张较早的_只取那一刻起用得上的行_补的和它之后的每一次都不变()
    {
        var random = new Random(20270103);
        string?[] areas = [Aisle3, Aisle7, Queue, null];
        var changedLater = 0;
        for (var round = 0; round < 400; round++)
        {
            StockFlow[] flows = [Receipt(At(12, 1), random.Next(5, 60)), Receipt(At(12, random.Next(16, 31), 13), random.Next(1, 20))];
            var sales = Enumerable.Range(10, 22).Select(day => Sale(new DateTime(2026, 12, 1).AddDays(day), random.Next(0, 4))).ToList();
            StockCount Any() => Count(
                At(12, random.Next(15, 31), random.Next(9, 17), random.Next(0, 60)),
                random.Next(0, 15), areas[random.Next(areas.Length)], random.Next(0, 3), random.Next(0, 3), random.Next(0, 3),
                closedAt: random.Next(6) == 0 ? At(12, random.Next(16, 31), 18) : null);
            var history = Enumerable.Range(0, random.Next(1, 9)).Select(_ => Any()).DistinctBy(count => count.At).ToList();
            var added = Any();
            if (history.Any(count => count.At == added.At))
            {
                continue;
            }

            var full = Calculate(OldStore, flows, sales, [.. history, added]);
            var pruned = Calculate(OldStore, flows, sales, [.. StockCountTrack.Relevant(history, added.At), added]);
            Assert.Equal(Quantity(full), Quantity(pruned));
            List<string> Since(StockResult result) => result.Counts.Where(count => count.Count.At >= added.At).Select(Describe).ToList();
            Assert.Equal(Since(full), Since(pruned));

            // 补进一张，后面几次的差异确实会跟着变：这正是提交时要把它们重算一遍的原因。
            var before = Calculate(OldStore, flows, sales, [.. history]).Counts.Where(count => count.Count.At > added.At).Select(Describe);
            changedLater += before.SequenceEqual(Since(full).Skip(1)) ? 0 : 1;
        }
        Assert.True(changedLater > 50, $"只有 {changedLater} 轮变了");
    }

    // ---- 录入记录 ----

    /// <summary>四条录入，每种到达顺序、每种录入方式、每种时刻的先后都试一遍。</summary>
    [Fact]
    public void 同一台手机录的_不管按什么顺序到_倒推的时刻怎么乱_结果都和照着序号录一样()
    {
        string[] modes = [StoreStockCountEntryModes.Add, StoreStockCountEntryModes.Set, StoreStockCountEntryModes.Remove];
        var arrivals = (
            from a in Enumerable.Range(0, 4) from b in Enumerable.Range(0, 4) from c in Enumerable.Range(0, 4) from d in Enumerable.Range(0, 4)
            where new[] { a, b, c, d }.Distinct().Count() == 4
            select new[] { a, b, c, d }).ToList();
        for (var pick = 0; pick < 3 * 3 * 3 * 3 * 3 * 3 * 3 * 3; pick++)
        {
            int Pick(int place) => pick / (int)Math.Pow(3, place) % 3;
            var entries = Enumerable.Range(0, 4)
                .Select(index => new StoreStockCountEntry(
                    $"e{index}", modes[Pick(index)], 1 << index, null, Today.AddSeconds(Pick(index + 4)), null, "emma", index + 1))
                .ToList();
            var expected = StocktakeEntryLog.Replay(entries.Select(entry => entry with { AtUtc = Today }).ToList());
            foreach (var arrival in arrivals)
            {
                var history = new List<StoreStockCountEntry>();
                foreach (var index in arrival)
                {
                    StocktakeEntryLog.Add(history, entries[index]);
                }
                var replayed = StocktakeEntryLog.Replay(history);
                Assert.True(
                    (expected.ShelfQuantity, expected.IsRemoved) == (replayed.ShelfQuantity, replayed.IsRemoved),
                    $"按 {string.Join("、", arrival)} 到：{string.Join("，", entries)}");
            }
        }
    }

    [Fact]
    public void 序号重了的按先到先排_后录的重数照样排在它们后面()
    {
        var history = new List<StoreStockCountEntry>();
        foreach (var (mode, quantity, second, sequence) in new[]
        {
            (StoreStockCountEntryModes.Add, 10m, 5, 1), (StoreStockCountEntryModes.Add, 3m, 0, 1), (StoreStockCountEntryModes.Set, 8m, 4, 2),
        })
        {
            StocktakeEntryLog.Add(history, new($"e{second}", mode, quantity, null, Today.AddSeconds(second), null, "emma", sequence));
        }
        Assert.Equal(8m, StocktakeEntryLog.Replay(history).ShelfQuantity);
    }

    private static string Describe(StockCountSnapshot snapshot) =>
        $"{snapshot.Count.LineGuid}: 实盘 {snapshot.CountedQuantity}，系统 {snapshot.SystemQuantity}（{snapshot.SystemSource}，{snapshot.SystemCountedAt:MM-dd HH:mm}），"
        + $"预测 {snapshot.PredictedQuantity}，其它区域 {string.Join("；", snapshot.OtherAreas)}";
}
