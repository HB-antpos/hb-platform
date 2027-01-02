using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>一个商品已经订了、还没到店的数量（订货单位：套装是套）。</summary>
/// <param name="Since">最早那一笔是哪天订的。</param>
internal sealed record OnOrder(decimal Quantity, DateTime? Since)
{
    public static readonly OnOrder None = new(0m, null);
}

/// <summary>
/// 已订未到（方案 3.9）：
/// - 仓库订单自动算：已提交、配货中的按订货数量；已完成、还没入库的按实发数量。
/// - 澳洲供应商：点过「已下单」还在等的，和录了单还没入库的进货单，取大的那个（同一批货不算两次）。
/// 超过 60 天还没到的单据不算：多半是没人管了，不能让它一直挡着不推荐。
/// </summary>
internal sealed class StoreReorderOnOrderReader(ISqlSugarClient db)
{
    private const int OrderSubmitted = 1;
    private const int OrderPicking = 3;
    private const int GuidsPerQuery = 300;

    private readonly StoreInventoryReader _reader = new(db);

    /// <param name="enabledDate">这家店的库存启用日；空 = 没启用库存，这时分不出单据入没入库，已完成的单据都当到了。</param>
    /// <param name="documents">这家店的进货单和已完成的仓库订单（StoreInventoryReader.LoadDocumentsAsync）。</param>
    /// <param name="products">涉及到的套装；行上写的是某个子项的条码时要折成套。查不到的按普通商品算。</param>
    /// <param name="productCodes">只看这几个商品；空 = 整店。</param>
    public async Task<Dictionary<string, OnOrder>> LoadAsync(
        string storeCode,
        DateTime today,
        DateTime? enabledDate,
        IReadOnlyCollection<StockDocument> documents,
        IReadOnlyDictionary<string, StockProduct> products,
        IReadOnlyCollection<string>? productCodes = null)
    {
        var oldest = today.Date.AddDays(-StoreReorderRules.PendingDocumentMaxAgeDays);
        var warehouse = new Dictionary<string, OnOrder>(StringComparer.OrdinalIgnoreCase);
        var invoices = new Dictionary<string, OnOrder>(StringComparer.OrdinalIgnoreCase);
        var placed = new Dictionary<string, OnOrder>(StringComparer.OrdinalIgnoreCase);

        foreach (var line in await LoadOpenOrderLinesAsync(storeCode, oldest, productCodes))
        {
            Add(warehouse, line.ProductCode, line.Quantity, line.Date);
        }

        if (enabledDate is { } enabled)
        {
            var pending = documents
                .Where(document =>
                    document.EffectiveDate >= enabled.Date
                    && document.DocumentDate >= oldest
                    && document.InboundStatus != InboundStatuses.Received)
                .ToList();
            var received = await LoadReceivedLinesAsync(storeCode, pending);
            foreach (var line in await _reader.LoadLinesAsync(pending, productCodes))
            {
                if (line.ProductCode == null || line.Quantity <= 0 || received.Contains(line.LineGuid))
                {
                    continue;
                }
                Add(
                    line.Document.MovementType == StoreStockMovementTypes.SupplierInvoice ? invoices : warehouse,
                    line.ProductCode,
                    ToOrderUnits(products.GetValueOrDefault(line.ProductCode), line.Barcode, line.Quantity),
                    line.Document.DocumentDate);
            }
        }

        foreach (var line in await LoadPlacedLinesAsync(storeCode, today, productCodes))
        {
            Add(placed, line.ProductCode, line.Quantity, line.Date);
        }

        var result = new Dictionary<string, OnOrder>(StringComparer.OrdinalIgnoreCase);
        foreach (var code in warehouse.Keys.Concat(invoices.Keys).Concat(placed.Keys).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            var fromWarehouse = warehouse.GetValueOrDefault(code) ?? OnOrder.None;
            var fromInvoice = invoices.GetValueOrDefault(code) ?? OnOrder.None;
            var fromPlaced = placed.GetValueOrDefault(code) ?? OnOrder.None;
            // 点了「已下单」之后货到了、进货单也录了但还没点入库：两边说的是同一批货。
            var supplier = fromPlaced.Quantity >= fromInvoice.Quantity ? fromPlaced : fromInvoice;
            result[code] = new OnOrder(
                Math.Round(fromWarehouse.Quantity + supplier.Quantity, 2, MidpointRounding.AwayFromZero),
                Earliest(fromWarehouse.Since, Earliest(fromInvoice.Since, fromPlaced.Since)));
        }
        return result;
    }

    /// <summary>行上的条码是套装某一个子项的码时，这一行只有那个子项，折成套要除以子项个数。</summary>
    public static decimal ToOrderUnits(StockProduct? product, string? lineBarcode, decimal quantity) =>
        product is { IsSet: true } && product.ResolveSlots(lineBarcode).Count is var slots && slots < product.Children.Count
            ? quantity * slots / product.Children.Count
            : quantity;

    /// <summary>已提交、配货中的仓库订单。仓库主动配的货那一行没有订货数量，按已经配上的数量算。</summary>
    private async Task<List<PendingLine>> LoadOpenOrderLinesAsync(string storeCode, DateTime oldest, IReadOnlyCollection<string>? productCodes)
    {
        var orders = (await db.Queryable<WareHouseOrder>()
            .Where(order => order.StoreCode == storeCode && !order.IsDeleted
                && (order.FlowStatus == OrderSubmitted || order.FlowStatus == OrderPicking))
            .Select(order => new { order.OrderGUID, order.OrderDate, order.CreatedAt })
            .ToListAsync())
            .Select(order => (order.OrderGUID, Date: (order.OrderDate ?? order.CreatedAt).Date))
            .Where(order => order.Date >= oldest)
            .ToDictionary(order => order.OrderGUID, order => order.Date, StringComparer.OrdinalIgnoreCase);
        var result = new List<PendingLine>();
        foreach (var chunk in orders.Keys.Chunk(GuidsPerQuery))
        {
            var guids = chunk.ToList();
            foreach (var codes in Chunks(productCodes))
            {
                var lines = await db.Queryable<WareHouseOrderDetails>()
                    .Where(line => !line.IsDeleted && line.OrderGUID != null && guids.Contains(line.OrderGUID) && line.ProductCode != null)
                    .WhereIF(codes != null, line => codes!.Contains(line.ProductCode!))
                    .Select(line => new { line.OrderGUID, line.ProductCode, line.Quantity, line.AllocQuantity })
                    .ToListAsync();
                result.AddRange(lines
                    .Select(line => new PendingLine(
                        line.ProductCode!.Trim(),
                        line.Quantity is > 0 ? line.Quantity.Value : line.AllocQuantity ?? 0m,
                        orders[line.OrderGUID!]))
                    .Where(line => line.Quantity > 0));
            }
        }
        return result;
    }

    /// <summary>这些单据里已经入过库（没被撤销）的行。部分入库的单据，只有没入的行还算在路上。</summary>
    private async Task<HashSet<string>> LoadReceivedLinesAsync(string storeCode, List<StockDocument> documents)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in documents.Select(document => document.DocumentGuid).Chunk(GuidsPerQuery))
        {
            var guids = chunk.ToList();
            var lines = await db.Queryable<StoreStockMovement>()
                .Where(movement => movement.StoreCode == storeCode && !movement.IsReversal && !movement.IsReversed
                    && movement.SourceGuid != null && guids.Contains(movement.SourceGuid) && movement.SourceLineGuid != null)
                .Select(movement => movement.SourceLineGuid)
                .ToListAsync();
            result.UnionWith(lines.Where(line => line != null)!);
        }
        return result;
    }

    /// <summary>
    /// 点过「已下单」还在等的。过了 30 天没到货的不算，不等每日重算把它标成「已失效」：
    /// 这里的结果不能取决于结单那一步跑没跑过，不然过期的单会多挡一天，别的功能直接来查时还会一直挡着。
    /// </summary>
    private async Task<List<PendingLine>> LoadPlacedLinesAsync(string storeCode, DateTime today, IReadOnlyCollection<string>? productCodes)
    {
        var open = StoreReorderPlacedOrderStatuses.Open;
        var orders = (await db.Queryable<StoreReorderPlacedOrder>()
            .Where(order => order.StoreCode == storeCode && order.Status == open)
            .Select(order => new { order.PlacedOrderGuid, order.PlacedDate, order.ExpiresDate })
            .ToListAsync())
            .Where(order => order.ExpiresDate.Date >= today.Date)
            .ToDictionary(order => order.PlacedOrderGuid, order => order.PlacedDate.Date, StringComparer.OrdinalIgnoreCase);
        if (orders.Count == 0)
        {
            return [];
        }
        var result = new List<PendingLine>();
        foreach (var codes in Chunks(productCodes))
        {
            var lines = await db.Queryable<StoreReorderPlacedOrderLine>()
                .Where(line => line.StoreCode == storeCode && line.IsOpen)
                .WhereIF(codes != null, line => codes!.Contains(line.ProductCode))
                .ToListAsync();
            result.AddRange(lines
                .Where(line => orders.ContainsKey(line.PlacedOrderGuid) && line.Quantity > 0)
                .Select(line => new PendingLine(line.ProductCode.Trim(), line.Quantity, orders[line.PlacedOrderGuid])));
        }
        return result;
    }

    private static void Add(Dictionary<string, OnOrder> target, string productCode, decimal quantity, DateTime date)
    {
        var current = target.GetValueOrDefault(productCode) ?? OnOrder.None;
        target[productCode] = new OnOrder(current.Quantity + quantity, Earliest(current.Since, date));
    }

    private static DateTime? Earliest(DateTime? left, DateTime? right) =>
        left == null ? right : right == null || left <= right ? left : right;

    private static IEnumerable<List<string>?> Chunks(IReadOnlyCollection<string>? codes) =>
        codes == null
            ? new List<string>?[] { null }
            : StoreInventoryReader.DistinctCodes(codes).Chunk(StoreInventoryReader.CodesPerQuery).Select(chunk => (List<string>?)chunk.ToList());

    private sealed record PendingLine(string ProductCode, decimal Quantity, DateTime Date);
}
