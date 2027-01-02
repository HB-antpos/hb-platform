using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 结算澳洲供应商的「已下单」（方案 3.9）：对应的进货单入库了就冲掉，30 天没到货自动失效。
/// 「对应」= 这家店这个商品有一笔没撤销的进货单入库，而且那张进货单的单据日期不早于下单那天。
/// 用单据日期而不是点入库的时刻：下单之后才补录、补入库的旧进货单，不是这次订的货。
/// 到了一部分也算到了：剩下的缺口第二天按实际库存重新推荐，不会被一笔没到齐的订单一直挡着。
/// 要在拿着这家店的锁的事务里调。
/// </summary>
internal sealed class StoreReorderPlacedOrderSettler(ISqlSugarClient db)
{
    private const int GuidsPerQuery = 300;

    private readonly StoreInventoryReader _reader = new(db);

    public async Task SettleAsync(string storeCode, DateTime today, DateTime utcNow)
    {
        var open = StoreReorderPlacedOrderStatuses.Open;
        var arrived = StoreReorderPlacedOrderStatuses.Arrived;
        // 还在等的，和近 60 天下的、已经到货的：还在 30 天内的，入库被撤销了要重新打开；
        // 过了 30 天的也要留在这里占着它冲掉的那批货，不然同一个商品后下的那一单会把同一批货再冲一遍。
        var keepArrivedFrom = today.Date.AddDays(-StoreReorderRules.PlacedOrderExpiryDays);
        var orders = (await db.Queryable<StoreReorderPlacedOrder>()
            .Where(order => order.StoreCode == storeCode && (order.Status == open || order.Status == arrived))
            .ToListAsync())
            .Where(order => order.Status == open || order.ExpiresDate.Date >= keepArrivedFrom)
            .OrderBy(order => order.PlacedDate)
            .ThenBy(order => order.CreatedAtUtc)
            .ToList();
        if (orders.Count == 0)
        {
            return;
        }
        var lines = new List<StoreReorderPlacedOrderLine>();
        foreach (var chunk in orders.Select(order => order.PlacedOrderGuid).Chunk(GuidsPerQuery))
        {
            var guids = chunk.ToList();
            lines.AddRange(await db.Queryable<StoreReorderPlacedOrderLine>().Where(line => guids.Contains(line.PlacedOrderGuid)).ToListAsync());
        }
        var arrivals = await LoadArrivalsAsync(storeCode, lines.Select(line => line.ProductCode));
        var ordersByGuid = orders.ToDictionary(order => order.PlacedOrderGuid, StringComparer.OrdinalIgnoreCase);

        // 同一个商品下过几次单时，先到的货先冲早下的那一单，冲满了再往后冲。
        var arrivedByLine = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in lines.GroupBy(line => line.ProductCode, StringComparer.OrdinalIgnoreCase))
        {
            var queue = group
                .OrderBy(line => ordersByGuid[line.PlacedOrderGuid].PlacedDate)
                .ThenBy(line => ordersByGuid[line.PlacedOrderGuid].CreatedAtUtc)
                .ToList();
            foreach (var arrival in arrivals[group.Key].OrderBy(arrival => arrival.DocumentDate))
            {
                var remaining = arrival.Quantity;
                foreach (var line in queue)
                {
                    var need = line.Quantity - arrivedByLine.GetValueOrDefault(line.LineGuid);
                    if (remaining <= 0 || need <= 0 || ordersByGuid[line.PlacedOrderGuid].PlacedDate.Date > arrival.DocumentDate)
                    {
                        continue;
                    }
                    var taken = Math.Min(need, remaining);
                    arrivedByLine[line.LineGuid] = arrivedByLine.GetValueOrDefault(line.LineGuid) + taken;
                    remaining -= taken;
                }
            }
        }

        foreach (var order in orders)
        {
            var expired = order.ExpiresDate.Date < today.Date;
            var orderLines = lines.Where(line => string.Equals(line.PlacedOrderGuid, order.PlacedOrderGuid, StringComparison.OrdinalIgnoreCase)).ToList();
            foreach (var line in orderLines)
            {
                var quantity = Math.Round(arrivedByLine.GetValueOrDefault(line.LineGuid), 2, MidpointRounding.AwayFromZero);
                var isOpen = quantity <= 0 && !expired;
                if (line.IsOpen == isOpen && line.ArrivedQuantity == quantity)
                {
                    continue;
                }
                line.IsOpen = isOpen;
                line.ArrivedQuantity = quantity;
                await db.Updateable(line).UpdateColumns(item => new { item.IsOpen, item.ArrivedQuantity }).ExecuteCommandAsync();
            }
            var status = orderLines.Count > 0 && orderLines.All(line => line.ArrivedQuantity > 0)
                ? arrived
                : expired ? StoreReorderPlacedOrderStatuses.Expired : open;
            if (order.Status == status)
            {
                continue;
            }
            order.Status = status;
            order.ClosedAtUtc = status == open ? null : utcNow;
            await db.Updateable(order).UpdateColumns(item => new { item.Status, item.ClosedAtUtc }).ExecuteCommandAsync();
        }
    }

    /// <summary>这些商品的进货单入库（没撤销的），数量折成订货单位：套装每个子项各记了一笔，合起来除以子项个数。</summary>
    private async Task<ILookup<string, Arrival>> LoadArrivalsAsync(string storeCode, IEnumerable<string> productCodes)
    {
        var codes = StoreInventoryReader.DistinctCodes(productCodes);
        var invoice = StoreStockMovementTypes.SupplierInvoice;
        var movements = new List<StoreStockMovement>();
        foreach (var chunk in codes.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var part = chunk.ToList();
            movements.AddRange(await db.Queryable<StoreStockMovement>()
                .Where(movement => movement.StoreCode == storeCode && movement.MovementType == invoice
                    && !movement.IsReversal && !movement.IsReversed && movement.SourceGuid != null && part.Contains(movement.ProductCode))
                .ToListAsync());
        }
        var documentDates = (await _reader.LoadDocumentsAsync(
                invoice, movements.Select(movement => movement.SourceGuid!).Distinct(StringComparer.OrdinalIgnoreCase).ToList()))
            .ToDictionary(document => document.DocumentGuid, document => document.DocumentDate, StringComparer.OrdinalIgnoreCase);
        var products = await _reader.LoadProductsAsync(movements.Select(movement => movement.ProductCode));
        return movements
            .Where(movement => movement.Quantity > 0 && documentDates.ContainsKey(movement.SourceGuid!))
            .GroupBy(movement => (Product: movement.ProductCode.Trim().ToUpperInvariant(), Document: movement.SourceGuid!.ToUpperInvariant()))
            .Select(group => new Arrival(
                group.First().ProductCode.Trim(),
                documentDates[group.First().SourceGuid!],
                group.Sum(movement => movement.Quantity)
                    / Math.Max(1, products.GetValueOrDefault(group.First().ProductCode.Trim())?.Children.Count ?? 0)))
            .ToLookup(arrival => arrival.ProductCode, StringComparer.OrdinalIgnoreCase);
    }

    private sealed record Arrival(string ProductCode, DateTime DocumentDate, decimal Quantity);
}
