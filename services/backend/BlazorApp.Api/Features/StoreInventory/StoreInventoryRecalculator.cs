using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 按单据、流水和销量把库存表算一遍。整店重算、点入库后只算几个商品、库存页展开「怎么算出来的」，
/// 都从这里进，读数和口径是同一份；不同的只是要算哪些商品、写不写回去。
/// 写回的方法要在拿着分店锁（<see cref="StoreInventoryLock"/>）的事务里调用，
/// 否则整店重算会拿旧流水盖掉别人刚点的入库。
/// </summary>
internal sealed class StoreInventoryRecalculator(ISqlSugarClient db)
{
    private const int RowsPerWrite = 500;
    private readonly StoreInventoryReader _reader = new(db);

    /// <param name="Results">这几格现在有库存数据，以及每一步怎么算的。</param>
    internal sealed record ProductCalculation(StockProduct Product, IReadOnlyList<StockResult> Results);

    /// <summary>还没提交的盘点行：哪个商品、盘了多少。</summary>
    internal sealed record PendingCount(string ProductCode, StockCount Count);

    /// <summary>重算并写回。返回改动了几行。</summary>
    /// <param name="today">这家店的库存算到哪一天（分店当地日期）。</param>
    /// <param name="productCodes">空 = 整店。</param>
    /// <param name="pending">同一个事务里接下来才写回的单据：库里还是旧样子，按这个算。</param>
    public async Task<int> RecalculateAsync(
        StoreStockSetting setting,
        DateTime today,
        IReadOnlyCollection<string>? productCodes,
        DateTime utcNow,
        StockDocument? pending = null
    )
    {
        if (productCodes is { Count: 0 })
        {
            return 0;
        }
        var context = new StockContext(today.Date, setting.EnabledDate.Date, setting.IsNewStoreMode);
        var existing = await _reader.LoadStocksAsync(setting.StoreCode, productCodes);
        var calculations = await CalculateAsync(setting.StoreCode, context, productCodes, existing, utcNow, pending);
        return await SaveAsync(setting.StoreCode, calculations, existing, utcNow);
    }

    /// <summary>只算不写：库存页的「怎么算出来的」。</summary>
    public async Task<ProductCalculation?> ExplainAsync(StoreStockSetting setting, DateTime today, string productCode, DateTime utcNow)
    {
        string[] codes = [productCode];
        var context = new StockContext(today.Date, setting.EnabledDate.Date, setting.IsNewStoreMode);
        var existing = await _reader.LoadStocksAsync(setting.StoreCode, codes);
        return (await CalculateAsync(setting.StoreCode, context, codes, existing, utcNow)).SingleOrDefault();
    }

    /// <summary>
    /// 只算不写：提交盘点之前的核对。pending 还没生效，当成已经提交来算；
    /// 每一行那一刻的情形（实盘库存怎么加出来的、系统里是多少、差多少）在结果的 <see cref="StockResult.Counts"/> 里，按 LineGuid 找。
    /// </summary>
    public async Task<List<ProductCalculation>> PreviewCountsAsync(
        StoreStockSetting setting, DateTime today, IReadOnlyCollection<PendingCount> pending, DateTime utcNow) =>
        pending.Count == 0
            ? []
            : await ReviewCountsAsync(
                setting,
                today,
                StoreInventoryReader.DistinctCodes(pending.Select(item => item.ProductCode)),
                pending.Min(item => item.Count.At),
                utcNow,
                pending);

    /// <summary>只算不写：从 since 那一刻起，每一次盘点那一刻的情形（当时别的区域还剩多少、系统里是多少）。</summary>
    public async Task<List<ProductCalculation>> ReviewCountsAsync(
        StoreStockSetting setting,
        DateTime today,
        IReadOnlyCollection<string> productCodes,
        DateTime since,
        DateTime utcNow,
        IReadOnlyCollection<PendingCount>? pending = null)
    {
        var context = new StockContext(today.Date, setting.EnabledDate.Date, setting.IsNewStoreMode);
        var existing = await _reader.LoadStocksAsync(setting.StoreCode, productCodes);
        return await CalculateAsync(
            setting.StoreCode, context, productCodes, existing, utcNow, pendingCounts: pending, countsSince: since);
    }

    /// <summary>
    /// 白天每半小时用：不是套装的商品只换掉「今天卖了几件」，不重读半年的销量。
    /// 套装要先认出卖的是哪个子项，今天盘过的要按小票时间把今天的销量切成盘点前、后两段，都走按商品重算。
    /// </summary>
    public async Task<int> ApplyTodaySalesAsync(string storeCode, DateTime today, DateTime utcNow)
    {
        var sold = (await _reader.LoadSalesAsync(storeCode, today.Date, today.Date))
            .ToDictionary(sale => sale.ProductCode, sale => sale.Quantity, StringComparer.OrdinalIgnoreCase);
        // 今天有销量的，加上「之前算过今天有销量、现在没有了」的（整单取消、退货抵掉）。
        var rows = await db.Queryable<StoreStock>()
            .Where(stock => stock.StoreCode == storeCode && stock.IsActive && stock.SetCodeId == "" && stock.SalesToday != 0)
            .ToListAsync();
        foreach (var chunk in sold.Keys.Except(rows.Select(row => row.ProductCode), StringComparer.OrdinalIgnoreCase)
            .Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            rows.AddRange(await db.Queryable<StoreStock>()
                .Where(stock => stock.StoreCode == storeCode && stock.IsActive && stock.SetCodeId == "" && codes.Contains(stock.ProductCode))
                .ToListAsync());
        }

        var changed = new List<StoreStock>();
        foreach (var row in rows.Where(row => !(row.LastCountedAt >= today.Date)))
        {
            var quantity = sold.GetValueOrDefault(row.ProductCode);
            if (quantity != row.SalesToday)
            {
                StoreStockCalculator.ApplySalesToday(row, quantity);
                row.UpdatedAtUtc = utcNow;
                changed.Add(row);
            }
        }
        await UpdateAsync(changed);
        return changed.Count;
    }

    private async Task<List<ProductCalculation>> CalculateAsync(
        string storeCode,
        StockContext context,
        IReadOnlyCollection<string>? productCodes,
        IReadOnlyList<StoreStock> existing,
        DateTime utcNow,
        StockDocument? pending = null,
        IReadOnlyCollection<PendingCount>? pendingCounts = null,
        DateTime? countsSince = null
    )
    {
        var counts = await _reader.LoadCountsAsync(storeCode, productCodes, countsSince);
        foreach (var (productCode, count) in pendingCounts ?? [])
        {
            if (!counts.TryGetValue(productCode, out var productCounts))
            {
                counts[productCode] = productCounts = [];
            }
            productCounts.Add(count);
        }
        var movements = await _reader.LoadMovementsAsync(storeCode, context.WindowStart, productCodes);
        var dailySales = await _reader.LoadSalesAsync(storeCode, context.WindowStart, context.Today, productCodes);
        var dailySetSales = await _reader.LoadSetSalesAsync(storeCode, context.WindowStart, context.Today, productCodes);
        // 上次盘点在半年以前的商品，实盘数要从那次一路减到现在，单独给它们多读一段；预测照旧只看半年。
        // 新店从启用日开始记，启用日之前的盘点不作数，没有这一段。
        var longCounted = context.IsNewStoreMode
            ? []
            : counts.Where(product => product.Value.Any(count => count.At.Date < context.WindowStart)).ToList();
        if (longCounted.Count > 0)
        {
            var from = longCounted.Min(product => product.Value.Min(count => count.At)).Date;
            var through = context.WindowStart.AddDays(-1);
            var longCodes = longCounted.Select(product => product.Key).ToList();
            movements.AddRange((await _reader.LoadMovementsAsync(storeCode, from, longCodes))
                .Where(movement => movement.EffectiveAt < context.WindowStart));
            dailySales.AddRange(await _reader.LoadSalesAsync(storeCode, from, through, longCodes));
            dailySetSales.AddRange(await _reader.LoadSetSalesAsync(storeCode, from, through, longCodes));
        }
        // 盘点差异那种流水只是给人看的记录：实盘数已经是新的起点，再加一遍就重了。
        movements.RemoveAll(movement => movement.MovementType == StoreStockMovementTypes.CountAdjustment);
        // 撤销产生的反向记录不算库存，被撤销的那笔也不算，等于从没发生过。只有货真的又走了的，留给盘过的商品用（见 IsGoodsMoved）。
        var goodsMoved = movements.Where(movement => movement.IsReversal && IsGoodsMoved(movement)).ToList();
        movements.RemoveAll(movement => movement.IsReversal);
        var lines = context.IsNewStoreMode
            ? []
            : await LoadPredictionLinesAsync(storeCode, context, productCodes, movements, pending);

        var codes = productCodes
            ?? StoreInventoryReader.DistinctCodes(
                lines.Select(line => line.ProductCode)
                    .Concat(movements.Select(movement => movement.ProductCode))
                    .Concat(counts.Keys)
                    .Concat(existing.Where(row => row.IsActive).Select(row => row.ProductCode)));
        var products = await _reader.LoadProductsAsync(codes);

        var linesByProduct = lines.ToLookup(line => line.ProductCode!, StringComparer.OrdinalIgnoreCase);
        var movementsByProduct = movements.ToLookup(movement => movement.ProductCode, StringComparer.OrdinalIgnoreCase);
        var goodsMovedByProduct = goodsMoved.ToLookup(movement => movement.ProductCode, StringComparer.OrdinalIgnoreCase);
        var existingByProduct = existing.ToLookup(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);
        var salesByProduct = dailySales.ToLookup(sale => sale.ProductCode, StringComparer.OrdinalIgnoreCase);
        var setSalesByProduct = dailySetSales.ToLookup(sale => sale.ProductCode, StringComparer.OrdinalIgnoreCase);
        var zone = await StoreInventoryTime.GetZoneAsync(db, storeCode);

        var result = new List<ProductCalculation>();
        foreach (var product in products.Values.Where(product => !product.IsOpenItem))
        {
            var productMovements = movementsByProduct[product.ProductCode].ToList();
            var movedBack = goodsMovedByProduct[product.ProductCode].ToList();
            var cameAndWent = movedBack
                .Select(movement => movement.ReversesMovementGuid)
                .OfType<string>()
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var flows = productMovements
                .Where(movement => !movement.IsReversed || cameAndWent.Contains(movement.MovementGuid))
                .Select(movement => new StockFlow(
                    movement.SetCodeId,
                    movement.EffectiveAt,
                    movement.Quantity,
                    StoreStockCalculator.IsReceiptType(movement.MovementType),
                    CountOnly: movement.IsReversed))
                // 反向的那笔按多了还是少了分进出，「怎么算出来的」里才不会写成进货 −24。
                .Concat(movedBack.Select(movement => new StockFlow(
                    movement.SetCodeId, movement.EffectiveAt, movement.Quantity, IsReceipt: movement.Quantity > 0m, CountOnly: true)))
                .Concat(linesByProduct[product.ProductCode].SelectMany(line =>
                    product.ResolveSlots(line.Barcode)
                        .Select(slot => new StockFlow(slot, line.Document.EffectiveDate, line.Quantity, IsReceipt: true))));
            var slots = BuildSlots(product, productMovements, existingByProduct[product.ProductCode].ToList(), utcNow, zone);
            var productCounts = counts.GetValueOrDefault(product.ProductCode);
            var results = product.IsSet
                ? StoreStockCalculator.Calculate(
                    context,
                    slots,
                    flows,
                    setSalesByProduct[product.ProductCode]
                        .Where(sale => sale.SetCodeId.Length > 0)
                        .Select(sale => new StockSale(sale.SetCodeId, sale.SalesDate, sale.Quantity)),
                    setSalesByProduct[product.ProductCode]
                        .Where(sale => sale.SetCodeId.Length == 0)
                        .SelectMany(sale => SetSaleCandidates.Parse(sale.CandidatesJson)
                            .Select(group => new StockUnresolvedSale(sale.SalesDate, group.SetCodeIds, group.Quantity))),
                    productCounts)
                : StoreStockCalculator.Calculate(
                    context,
                    slots,
                    flows,
                    salesByProduct[product.ProductCode].Select(sale => new StockSale(string.Empty, sale.Date, sale.Quantity)),
                    counts: productCounts);
            result.Add(new ProductCalculation(product, results));
        }
        return result;
    }

    /// <summary>
    /// 撤销的时候货是不是真的又动了：入库以「货退回去了」撤的，货来过、后来走了；调货撤回的，箱子跟着回去了。
    /// 入库之后盘过的商品，实盘数里已经有（调出的是已经没有）这批货，撤销那一刻要再减（加）一次。
    /// 别的撤销（点错单、数量不对、登记错）只是把记录改对，实盘数本来就是对的，不动它。
    /// </summary>
    private static bool IsGoodsMoved(StoreStockMovement reversal) =>
        reversal.MovementType is StoreStockMovementTypes.TransferIn or StoreStockMovementTypes.TransferOut
        || reversal.Reason == StoreStockUndoReasons.GoodsReturned;

    /// <summary>
    /// 老分店参与预测的单据行：启用日之前的、没入过库的。启用日起的单据入库了才算数（那时看流水，不看单据）。
    /// </summary>
    private async Task<List<StockDocumentLine>> LoadPredictionLinesAsync(
        string storeCode,
        StockContext context,
        IReadOnlyCollection<string>? productCodes,
        IReadOnlyList<StoreStockMovement> movements,
        StockDocument? pending
    )
    {
        var received = movements
            .Where(movement => !movement.IsReversed && movement.SourceLineGuid != null)
            .Select(movement => movement.SourceLineGuid!)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var documents = (await _reader.LoadDocumentsAsync(storeCode))
            .Select(document => document.DocumentGuid == pending?.DocumentGuid ? pending : document)
            .Where(document => document.EffectiveDate >= context.WindowStart && document.EffectiveDate < context.EnabledDate);
        return (await _reader.LoadLinesAsync(documents, productCodes))
            .Where(line => line.ProductCode != null && line.Quantity != 0m && !received.Contains(line.LineGuid))
            .ToList();
    }

    private static List<StockSlot> BuildSlots(
        StockProduct product,
        IReadOnlyList<StoreStockMovement> movements,
        IReadOnlyList<StoreStock> existing,
        DateTime utcNow,
        TimeZoneInfo zone
    )
    {
        var withHistory = movements.Select(movement => movement.SetCodeId).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (product.IsSet)
        {
            return product.Children
                .Select(child => new StockSlot(child.SetCodeId, child.CountFrom(zone), withHistory.Contains(child.SetCodeId)))
                .ToList();
        }
        // 原来是套装、现在改成一个库存的商品：以前按整套录的进货数不是现在这个口径，只从改的那天往后算。
        // 子项的旧行停用之后不再更新，它的更新时间就是改的那天；还没停用的就是刚刚才改。
        var formerChildren = existing.Where(row => row.SetCodeId.Length > 0).ToList();
        DateTime? changedAtUtc = formerChildren.Count == 0
            ? null
            : formerChildren.Any(row => row.IsActive) ? utcNow : formerChildren.Max(row => row.UpdatedAtUtc);
        return [new StockSlot(string.Empty, StoreInventoryTime.ToLocal(changedAtUtc, zone)?.Date, withHistory.Contains(string.Empty))];
    }

    private async Task<int> SaveAsync(
        string storeCode,
        IReadOnlyList<ProductCalculation> calculations,
        IReadOnlyList<StoreStock> existing,
        DateTime utcNow
    )
    {
        var remaining = existing.ToDictionary(row => Key(row.ProductCode, row.SetCodeId), StringComparer.OrdinalIgnoreCase);
        var currentSlots = calculations
            .SelectMany(item => item.Product.SlotCodes.Select(slot => Key(item.Product.ProductCode, slot)))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var inserts = new List<StoreStock>();
        var updates = new List<StoreStock>();
        foreach (var (product, results) in calculations)
        {
            foreach (var result in results)
            {
                if (!remaining.Remove(Key(product.ProductCode, result.SetCodeId), out var before))
                {
                    inserts.Add(ToRow(storeCode, product.ProductCode, result, null, utcNow));
                    continue;
                }
                var after = ToRow(storeCode, product.ProductCode, result, before, utcNow);
                if (!SameValues(before, after))
                {
                    updates.Add(after);
                }
            }
        }

        // 剩下的是这次没算出数的行：这一格还在，只是半年内没有进货了 → 没有库存数据，删掉；
        // 这一格不在了（子项停用、套装和多码互换、商品删除） → 停用留底，不再更新。
        var deletes = new List<StoreStock>();
        foreach (var row in remaining.Values.Where(row => row.IsActive))
        {
            if (currentSlots.Contains(Key(row.ProductCode, row.SetCodeId)))
            {
                deletes.Add(row);
            }
            else
            {
                row.IsActive = false;
                row.UpdatedAtUtc = utcNow;
                updates.Add(row);
            }
        }

        foreach (var chunk in inserts.Chunk(RowsPerWrite))
        {
            await db.Insertable(chunk.ToList()).ExecuteCommandAsync();
        }
        await UpdateAsync(updates);
        foreach (var chunk in deletes.Chunk(RowsPerWrite))
        {
            await db.Deleteable(chunk.ToList()).ExecuteCommandAsync();
        }
        return inserts.Count + updates.Count + deletes.Count;
    }

    private async Task UpdateAsync(IReadOnlyCollection<StoreStock> rows)
    {
        foreach (var chunk in rows.Chunk(RowsPerWrite))
        {
            await db.Updateable(chunk.ToList()).ExecuteCommandAsync();
        }
    }

    private static StoreStock ToRow(string storeCode, string productCode, StockResult result, StoreStock? before, DateTime utcNow)
    {
        var row = new StoreStock
        {
            StoreCode = before?.StoreCode ?? storeCode,
            ProductCode = before?.ProductCode ?? productCode,
            SetCodeId = before?.SetCodeId ?? result.SetCodeId,
            Source = result.Source,
            BaselineQuantity = result.BaselineQuantity,
            BaselineAt = result.BaselineAt,
            MovementQuantity = result.MovementQuantity,
            SalesQuantity = result.SalesQuantity,
            OpeningQuantity = result.OpeningQuantity,
            SalesToday = result.SalesToday,
            PredictedQuantity = result.PredictedQuantity,
            PredictedConfidence = result.Confidence,
            UnresolvedSalesQuantity = result.UnresolvedSalesQuantity,
            LastCountedAt = result.LastCountedAt,
            LastReceivedAt = result.LastReceivedAt,
            LastReceivedQuantity = result.LastReceivedQuantity,
            Sales28Days = result.Sales28Days,
            AverageDailySales = result.AverageDailySales,
            IsActive = true,
            CreatedAtUtc = before?.CreatedAtUtc ?? utcNow,
            UpdatedAtUtc = utcNow,
        };
        StoreStockCalculator.ApplySalesToday(row, result.SalesToday);
        return row;
    }

    private static bool SameValues(StoreStock a, StoreStock b) => Values(a).Equals(Values(b));

    private static object Values(StoreStock row) =>
        new
        {
            row.Source,
            row.BaselineQuantity,
            row.BaselineAt,
            row.MovementQuantity,
            row.SalesQuantity,
            row.OpeningQuantity,
            row.SalesToday,
            row.Quantity,
            row.PredictedQuantity,
            row.PredictedConfidence,
            row.IsOversold,
            row.UnresolvedSalesQuantity,
            row.LastCountedAt,
            row.LastReceivedAt,
            row.LastReceivedQuantity,
            row.Sales28Days,
            row.AverageDailySales,
            row.DaysOfCover,
            row.IsActive,
        };

    private static string Key(string productCode, string setCodeId) => $"{productCode}\n{setCodeId}";
}
