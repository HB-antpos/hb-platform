using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>把盘点行和系统比出来。提交前核对、提交时写库用同一份算法，看到的和写进去的才一样。</summary>
internal sealed class StocktakeEvaluator(ISqlSugarClient db, StocktakeReader reader)
{
    /// <summary>
    /// 算出每一行的实盘库存、盘点那一刻系统里的库存、差异，写在传进来的行上（不存库）。
    /// 当成「这张单已经提交」来算，但只在内存里：库里这些行还没有生效。
    /// </summary>
    /// <param name="setting">整店已经算过的（StockDate 不为空）。</param>
    /// <param name="sales">盘点当天、盘点前后各卖了几件，见 <see cref="StockCountSales.SplitAsync"/>。</param>
    /// <returns>算不出来的行的 LineGuid：商品删除了，或者套装改过子项，这一格已经不在了。</returns>
    public async Task<HashSet<string>> EvaluateAsync(
        StoreStockSetting setting,
        IReadOnlyCollection<StoreStockCountLine> lines,
        IReadOnlyDictionary<string, StockCountDaySales> sales,
        DateTime utcNow)
    {
        var storeCode = setting.StoreCode;
        var pending = new List<StoreInventoryRecalculator.PendingCount>();
        foreach (var line in lines)
        {
            var sold = sales[line.LineGuid];
            (line.SalesBeforeOnDay, line.SalesAfterOnDay) = (sold.Before, sold.After);
            pending.Add(new StoreInventoryRecalculator.PendingCount(
                line.ProductCode, StoreInventoryReader.ToStockCount(line)));
        }
        var calculations = await new StoreInventoryRecalculator(db)
            .PreviewCountsAsync(setting, setting.StockDate!.Value, pending, utcNow);
        var snapshots = ToSnapshots(calculations);
        var costs = await new StockUnitCosts(db).LoadAsync(storeCode, calculations.Select(calculation => calculation.Product).ToList());
        var thresholds = await StocktakeAreaService.LoadThresholdsAsync(db, storeCode);
        var areaNames = await reader.LoadAreaNamesAsync(storeCode);

        var invalid = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines)
        {
            if (!snapshots.TryGetValue(line.LineGuid, out var snapshot))
            {
                invalid.Add(line.LineGuid);
                continue;
            }
            line.UnitCost = costs.TryGetValue(KeyOf(line), out var value) ? value : null;
            line.PredictedQuantity = snapshot.PredictedQuantity;
            line.PredictedConfidence = snapshot.PredictedConfidence;
            line.IsPredictedOversold = snapshot.IsPredictedOversold;
            ApplyDifference(line, snapshot, thresholds, areaNames);
        }
        return invalid;
    }

    /// <summary>
    /// 两个人同时盘不同的区域，晚盘的可能先提交；盘过之后又作废更早的一张也一样：排在这张单后面的那些行，
    /// 当时系统里是多少、别的区域还剩多少、差多少都跟着变，存着的数、单子的合计和流水一起改。
    /// 预测值不动：它和盘点没有关系，留着当时记的。平时没有这样的行，查一下就返回。
    /// 在拿着分店锁的事务里调用：这张单的行已经写成生效（作废的已经写成不生效），库存还没重算。
    /// </summary>
    public async Task RefreshLaterAsync(StoreStockSetting setting, IReadOnlyCollection<StoreStockCountLine> changed, DateTime utcNow)
    {
        if (changed.Count == 0)
        {
            return;
        }
        var (storeCode, stockDate) = (setting.StoreCode, setting.StockDate!.Value);
        // 半年以前盘的不改：那时的预测已经不在计算的范围里，再算只会把原来记着的数弄丢。
        var windowStart = new StockContext(stockDate, setting.EnabledDate.Date, setting.IsNewStoreMode).WindowStart;
        var earliest = changed.Min(line => line.CountedAt);
        var since = earliest < windowStart ? windowStart : earliest;
        var changedBySlot = changed.ToDictionary(KeyOf, StockSlotKey.Comparer);
        var later = new List<StoreStockCountLine>();
        foreach (var chunk in StoreInventoryReader.DistinctCodes(changed.Select(line => line.ProductCode)).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            // 要的列都在索引里（单号是聚集键，本来就带着）：多取一列就可能变成扫整张表，去等别的店正在写的行。
            later.AddRange((await db.Queryable<StoreStockCountLine>()
                .Where(line => line.StoreCode == storeCode && line.IsEffective && codes.Contains(line.ProductCode) && line.CountedAt >= since)
                .Select(line => new StoreStockCountLine
                {
                    LineGuid = line.LineGuid,
                    CountGuid = line.CountGuid,
                    ProductCode = line.ProductCode,
                    SetCodeId = line.SetCodeId,
                    CountedAt = line.CountedAt,
                })
                .ToListAsync())
                .Where(line => changedBySlot.TryGetValue(KeyOf(line), out var before) && IsAfter(line, before)));
        }
        if (later.Count == 0)
        {
            return;
        }

        var snapshots = ToSnapshots(await new StoreInventoryRecalculator(db).ReviewCountsAsync(
            setting, stockDate, StoreInventoryReader.DistinctCodes(later.Select(line => line.ProductCode)), since, utcNow));
        var thresholds = await StocktakeAreaService.LoadThresholdsAsync(db, storeCode);
        var areaNames = await reader.LoadAreaNamesAsync(storeCode);
        var affected = later.Select(line => line.LineGuid).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var countGuid in later.Select(line => line.CountGuid).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var lines = await reader.LoadLinesAsync(countGuid);
            var updated = new List<StoreStockCountLine>();
            foreach (var line in lines.Where(line => affected.Contains(line.LineGuid)))
            {
                if (snapshots.TryGetValue(line.LineGuid, out var snapshot))
                {
                    ApplyDifference(line, snapshot, thresholds, areaNames);
                    line.UpdatedAtUtc = utcNow;
                    updated.Add(line);
                }
            }
            await SaveDifferencesAsync(storeCode, countGuid, lines, updated, utcNow);
        }
    }

    private async Task SaveDifferencesAsync(
        string storeCode,
        string countGuid,
        IReadOnlyCollection<StoreStockCountLine> lines,
        IReadOnlyCollection<StoreStockCountLine> updated,
        DateTime utcNow)
    {
        if (updated.Count == 0)
        {
            return;
        }
        foreach (var chunk in updated.Chunk(StocktakeSubmitService.RowsPerWrite))
        {
            await db.Updateable(chunk.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .UpdateColumns(line => new
                {
                    line.OtherAreaQuantity,
                    line.OtherAreaDetail,
                    line.CountedQuantity,
                    line.SystemQuantity,
                    line.SystemSource,
                    line.SystemCountedAt,
                    line.Difference,
                    line.IsLarge,
                    line.UpdatedAtUtc,
                })
                .ExecuteCommandAsync();
        }

        var count = (await reader.FindCountAsync(countGuid))!;
        Summarize(count, lines);
        count.UpdatedAtUtc = utcNow;
        await db.Updateable(count)
            .UpdateColumns(item => new
            {
                item.LineCount,
                item.MatchedCount,
                item.OverCount,
                item.OverQuantity,
                item.ShortCount,
                item.ShortQuantity,
                item.NoDataCount,
                item.LargeCount,
                item.UpdatedAtUtc,
            })
            .ExecuteCommandAsync();

        var byLine = updated.ToDictionary(line => line.LineGuid, StringComparer.OrdinalIgnoreCase);
        var movements = (await db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == storeCode
                && movement.SourceGuid == countGuid
                && movement.MovementType == StoreStockMovementTypes.CountAdjustment
                && !movement.IsReversal
                && !movement.IsReversed)
            .Select(movement => new StoreStockMovement { MovementGuid = movement.MovementGuid, SourceLineGuid = movement.SourceLineGuid })
            .ToListAsync())
            .Where(movement => movement.SourceLineGuid != null && byLine.ContainsKey(movement.SourceLineGuid))
            .ToList();
        foreach (var movement in movements)
        {
            movement.Quantity = MovementQuantity(byLine[movement.SourceLineGuid!]);
        }
        foreach (var chunk in movements.Chunk(StocktakeSubmitService.RowsPerWrite))
        {
            await db.Updateable(chunk.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .UpdateColumns(movement => new { movement.Quantity })
                .ExecuteCommandAsync();
        }
    }

    /// <summary>流水里「盘点」那一行写几件：差异；原来没有库存数据的，这次盘点让它从无到有，变动就是实盘数。</summary>
    public static decimal MovementQuantity(StoreStockCountLine line) => line.Difference ?? line.CountedQuantity!.Value;

    private static Dictionary<string, StockCountSnapshot> ToSnapshots(
        IEnumerable<StoreInventoryRecalculator.ProductCalculation> calculations) =>
        calculations
            .SelectMany(calculation => calculation.Results)
            .SelectMany(result => result.Counts)
            .ToDictionary(snapshot => snapshot.Count.LineGuid, StringComparer.OrdinalIgnoreCase);

    private static string KeyOf(StoreStockCountLine line) => StockSlotKey.Of(line.ProductCode, line.SetCodeId);

    /// <summary>同一格里谁在后面，和算库存时排的先后一致。</summary>
    private static bool IsAfter(StoreStockCountLine line, StoreStockCountLine other) =>
        line.CountedAt > other.CountedAt
        || (line.CountedAt == other.CountedAt && string.CompareOrdinal(line.LineGuid, other.LineGuid) > 0);

    private static void ApplyDifference(
        StoreStockCountLine line,
        StockCountSnapshot snapshot,
        StocktakeThresholdsDto thresholds,
        IReadOnlyDictionary<string, string> areaNames)
    {
        line.OtherAreaQuantity = snapshot.OtherAreaQuantity;
        line.OtherAreaDetail = StocktakeOtherAreaRecord.Serialize(snapshot.OtherAreas
            .Select(area => new StocktakeOtherAreaRecord(
                area.AreaGuid, areaNames.GetValueOrDefault(area.AreaGuid), area.CountedAt,
                area.CountedQuantity, area.SoldQuantity, area.MovedQuantity))
            .ToList());
        line.CountedQuantity = snapshot.CountedQuantity;
        line.SystemQuantity = snapshot.SystemQuantity;
        line.SystemSource = snapshot.SystemSource;
        line.SystemCountedAt = snapshot.SystemCountedAt;
        line.Difference = snapshot.Difference;
        line.IsLarge = snapshot.Difference is { } difference
            && (Math.Abs(difference) >= thresholds.LargeQuantity || Math.Abs(difference) * line.UnitCost >= thresholds.LargeAmount);
    }

    /// <summary>这张单的合计。没有库存数据的没有可比的数，单独一类，不算盘盈也不算盘亏。</summary>
    public static void Summarize(StoreStockCount count, IReadOnlyCollection<StoreStockCountLine> lines)
    {
        count.LineCount = lines.Count;
        count.MatchedCount = lines.Count(line => line.Difference == 0m);
        count.OverCount = lines.Count(line => line.Difference > 0m);
        count.OverQuantity = lines.Where(line => line.Difference > 0m).Sum(line => line.Difference!.Value);
        count.ShortCount = lines.Count(line => line.Difference < 0m);
        count.ShortQuantity = -lines.Where(line => line.Difference < 0m).Sum(line => line.Difference!.Value);
        count.NoDataCount = lines.Count(line => line.Difference == null);
        count.LargeCount = lines.Count(line => line.IsLarge);
    }
}
