using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 商品的最小订货量（方案 3.9、第 10 节第 14 条）：全公司一个值，从历史订货里推出来，每晚重算。
/// 订货推荐、别店好卖、仓库配货都从这里查；取整用 <see cref="StoreReorderRules.RoundUp"/>。
/// </summary>
public interface IProductOrderInnerService
{
    /// <summary>
    /// 查一批商品的最小订货量。传进来的每个商品编码都有值：总部手工改的 → 历史上订过的最小数量 → 仓库档案里填的 → 1。
    /// 套装的单位是套。
    /// </summary>
    Task<IReadOnlyDictionary<string, int>> GetEffectiveAsync(
        IReadOnlyCollection<string> productCodes, CancellationToken cancellationToken = default);
}

/// <summary>一次重算的结果。</summary>
internal sealed record ProductOrderInnerRecalculation(int ProductCount, int Inserted, int Updated);

internal sealed class ProductOrderInnerService(SqlSugarContext context, TimeProvider timeProvider) : IProductOrderInnerService
{
    private const int RowsPerWrite = 500;

    private readonly ISqlSugarClient _db = context.Db;

    public async Task<IReadOnlyDictionary<string, int>> GetEffectiveAsync(
        IReadOnlyCollection<string> productCodes, CancellationToken cancellationToken = default)
    {
        var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(productCodes).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var codes = chunk.ToList();
            var known = await _db.Queryable<ProductOrderInner>()
                .Where(row => codes.Contains(row.ProductCode))
                .Select(row => new { row.ProductCode, row.EffectiveQuantity })
                .ToListAsync();
            foreach (var row in known)
            {
                result[row.ProductCode.Trim()] = Math.Max(1, row.EffectiveQuantity);
            }
            // 还没被夜里重算收进来的商品（今天刚建的）：仓库商品先用档案值，其余当 1。
            var missing = codes.Where(code => !result.ContainsKey(code)).ToList();
            if (missing.Count == 0)
            {
                continue;
            }
            var archives = await _db.Queryable<WarehouseProduct>()
                .Where(item => !item.IsDeleted && missing.Contains(item.ProductCode))
                .Select(item => new { item.ProductCode, item.MinOrderQuantity })
                .ToListAsync();
            foreach (var archive in archives)
            {
                result[archive.ProductCode.Trim()] = StoreReorderRules.EffectiveInner(null, null, archive.MinOrderQuantity);
            }
            foreach (var code in missing.Where(code => !result.ContainsKey(code)))
            {
                result[code] = 1;
            }
        }
        return result;
    }

    /// <summary>
    /// 全公司重算一遍。只读单据，不改单据；总部手工改过的值不动。只写和上次不一样的行。
    /// </summary>
    public async Task<ProductOrderInnerRecalculation> RecalculateAsync(CancellationToken cancellationToken)
    {
        var histories = (await LoadCountsAsync(null, cancellationToken))
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Select(group => (ProductCode: group.Key, History: StoreReorderRules.InnerFromHistory(group.Select(row => row.Count))))
            .Where(item => item.History != null)
            .ToDictionary(item => item.ProductCode, item => item.History!, StringComparer.OrdinalIgnoreCase);
        var archives = (await _db.Queryable<WarehouseProduct>()
            .Where(item => !item.IsDeleted)
            .Select(item => new { item.ProductCode, item.MinOrderQuantity })
            .ToListAsync())
            .Where(item => !string.IsNullOrWhiteSpace(item.ProductCode))
            .GroupBy(item => item.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First().MinOrderQuantity, StringComparer.OrdinalIgnoreCase);
        var existing = (await _db.Queryable<ProductOrderInner>().ToListAsync())
            .ToDictionary(row => row.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase);

        var now = timeProvider.GetUtcNow().UtcDateTime;
        var inserts = new List<ProductOrderInner>();
        var updates = new List<ProductOrderInner>();
        var codes = histories.Keys
            .Concat(archives.Where(item => item.Value is > 0).Select(item => item.Key))
            .Concat(existing.Keys)
            .Distinct(StringComparer.OrdinalIgnoreCase);
        foreach (var code in codes)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var current = existing.GetValueOrDefault(code);
            var next = Build(code, histories.GetValueOrDefault(code), archives.GetValueOrDefault(code), current, now);
            if (current == null)
            {
                inserts.Add(next);
            }
            else if (!SameComputed(current, next))
            {
                updates.Add(next);
            }
        }

        foreach (var chunk in inserts.Chunk(RowsPerWrite))
        {
            cancellationToken.ThrowIfCancellationRequested();
            await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
        }
        foreach (var chunk in updates.Chunk(RowsPerWrite))
        {
            cancellationToken.ThrowIfCancellationRequested();
            // 只改算出来的列：总部手工改的那几列不碰。
            await _db.Updateable(chunk.ToList())
                .UpdateColumns(row => new
                {
                    row.HistoryQuantity,
                    row.Source,
                    row.OrderLineCount,
                    row.MatchedLineCount,
                    row.InvoiceLineCount,
                    row.WarehouseOrderLineCount,
                    row.ArchiveQuantity,
                    row.EffectiveQuantity,
                    row.UpdatedAtUtc,
                })
                .ExecuteCommandAsync();
        }
        // 重算的这一会儿总部正好手工改了某个商品：上面写回去的是改之前算的生效值，这里再对一遍。
        await _db.Updateable<ProductOrderInner>()
            .SetColumns(row => row.EffectiveQuantity == row.ManualQuantity)
            .Where(row => row.ManualQuantity != null && row.ManualQuantity > 0 && row.EffectiveQuantity != row.ManualQuantity)
            .ExecuteCommandAsync();
        return new ProductOrderInnerRecalculation(inserts.Count + existing.Count, inserts.Count, updates.Count);
    }

    /// <summary>一个商品现在的记录；从没订过、也不是仓库商品的没有记录。</summary>
    public Task<ProductOrderInner?> FindAsync(string productCode) =>
        _db.Queryable<ProductOrderInner>().FirstAsync(row => row.ProductCode == productCode)!;

    /// <summary>这个商品每个数量订过几次，给总部看来源；次数多的在前。</summary>
    public async Task<List<InnerQuantityCount>> LoadHistoryAsync(string productCode, CancellationToken cancellationToken) =>
        (await LoadCountsAsync([productCode], cancellationToken))
            .Select(row => row.Count)
            .OrderByDescending(count => count.Count)
            .ThenBy(count => count.Quantity)
            .ToList();

    /// <summary>总部手工改最小订货量；quantity 为空 = 取消手工值，回到算出来的。之后的夜间重算不会改回去。</summary>
    public async Task<ProductOrderInner> SetManualAsync(string productCode, int? quantity, string operatorName, CancellationToken cancellationToken)
    {
        var code = productCode.Trim();
        var now = timeProvider.GetUtcNow().UtcDateTime;
        var current = await FindAsync(code);
        if (current == null)
        {
            // 还没有记录的商品先按现有的单据和档案算一行，再记手工值：不然取消手工值之后没有可以回去的数。
            var history = StoreReorderRules.InnerFromHistory((await LoadCountsAsync([code], cancellationToken)).Select(row => row.Count));
            var archive = (await _db.Queryable<WarehouseProduct>()
                .Where(item => !item.IsDeleted && item.ProductCode == code)
                .Select(item => new { item.ProductCode, item.MinOrderQuantity })
                .ToListAsync()).FirstOrDefault()?.MinOrderQuantity;
            current = Build(code, history, archive, null, now);
            await _db.Insertable(current).ExecuteCommandAsync();
        }
        current.ManualQuantity = quantity;
        current.ManualByName = quantity.HasValue ? operatorName : null;
        current.ManualAtUtc = quantity.HasValue ? now : null;
        current.EffectiveQuantity = StoreReorderRules.EffectiveInner(quantity, current.HistoryQuantity, current.ArchiveQuantity);
        current.UpdatedAtUtc = now;
        await _db.Updateable(current)
            .UpdateColumns(row => new { row.ManualQuantity, row.ManualByName, row.ManualAtUtc, row.EffectiveQuantity, row.UpdatedAtUtc })
            .ExecuteCommandAsync();
        return current;
    }

    private static ProductOrderInner Build(string productCode, InnerHistory? history, int? archive, ProductOrderInner? current, DateTime now) =>
        new()
        {
            ProductCode = productCode,
            HistoryQuantity = history?.Quantity,
            Source = history?.Source
                ?? (archive is > 0 ? ProductOrderInnerSources.WarehouseArchive : ProductOrderInnerSources.None),
            OrderLineCount = history?.OrderLineCount ?? 0,
            MatchedLineCount = history?.MatchedLineCount ?? 0,
            InvoiceLineCount = history?.InvoiceLineCount ?? 0,
            WarehouseOrderLineCount = history?.WarehouseOrderLineCount ?? 0,
            ArchiveQuantity = archive,
            ManualQuantity = current?.ManualQuantity,
            ManualByName = current?.ManualByName,
            ManualAtUtc = current?.ManualAtUtc,
            EffectiveQuantity = StoreReorderRules.EffectiveInner(current?.ManualQuantity, history?.Quantity, archive),
            UpdatedAtUtc = now,
        };

    private static bool SameComputed(ProductOrderInner left, ProductOrderInner right) =>
        left.HistoryQuantity == right.HistoryQuantity
        && left.Source == right.Source
        && left.OrderLineCount == right.OrderLineCount
        && left.MatchedLineCount == right.MatchedLineCount
        && left.InvoiceLineCount == right.InvoiceLineCount
        && left.WarehouseOrderLineCount == right.WarehouseOrderLineCount
        && left.ArchiveQuantity == right.ArchiveQuantity
        && left.EffectiveQuantity == right.EffectiveQuantity;

    /// <summary>
    /// 每个商品每个数量订过几次。
    /// 澳洲进货单：没删除的都算，不看流程状态（2026-07 起进货单一直停在草稿）；供应商填成公司自己的旧进货单不算。
    /// 仓库订单：草稿不算；只看分店订的数量，不看仓库实发的数量（仓库主动配的货那一行订货数量是 0，自然不算）。
    /// 两边都只算大于 0 的整数。
    /// </summary>
    private async Task<List<(string ProductCode, InnerQuantityCount Count)>> LoadCountsAsync(
        IReadOnlyCollection<string>? productCodes, CancellationToken cancellationToken)
    {
        var result = new List<(string, InnerQuantityCount)>();
        var warehouseCode = StoreReorderRules.WarehouseSupplierCode;
        var hqAllocation = WareHouseOrderSources.HqAllocation;
        var previousToken = _db.Ado.CancellationToken;
        _db.Ado.CancellationToken = cancellationToken;
        try
        {
            foreach (var codes in Chunks(productCodes))
            {
                var invoiceRows = await _db.Queryable<StoreLocalSupplierInvoiceDetails>()
                    .InnerJoin<StoreLocalSupplierInvoice>((line, invoice) => line.InvoiceGUID == invoice.InvoiceGUID)
                    .Where((line, invoice) =>
                        !line.IsDeleted
                        && !invoice.IsDeleted
                        && line.ProductCode != null
                        && line.Quantity > 0
                        && (invoice.SupplierCode == null || invoice.SupplierCode != warehouseCode))
                    .WhereIF(codes != null, (line, invoice) => codes!.Contains(line.ProductCode!))
                    .GroupBy((line, invoice) => new { line.ProductCode, line.Quantity })
                    .Select((line, invoice) => new InnerCountRow
                    {
                        ProductCode = line.ProductCode!,
                        Quantity = line.Quantity,
                        Count = SqlFunc.AggregateCount(line.DetailGUID),
                    })
                    .ToListAsync();
                Add(invoiceRows, ProductOrderInnerSources.SupplierInvoice);

                // 总部在「仓库配货」里生成的配货单不算：那上面的数量是总部配的，不是分店订的，推不出分店平时一次订几个。
                var orderRows = await _db.Queryable<WareHouseOrderDetails>()
                    .InnerJoin<WareHouseOrder>((line, order) => line.OrderGUID == order.OrderGUID)
                    .Where((line, order) =>
                        !line.IsDeleted
                        && !order.IsDeleted
                        && order.FlowStatus > 0
                        && (order.SourceType == null || order.SourceType != hqAllocation)
                        && line.ProductCode != null
                        && line.Quantity > 0)
                    .WhereIF(codes != null, (line, order) => codes!.Contains(line.ProductCode!))
                    .GroupBy((line, order) => new { line.ProductCode, line.Quantity })
                    .Select((line, order) => new InnerCountRow
                    {
                        ProductCode = line.ProductCode!,
                        Quantity = line.Quantity,
                        Count = SqlFunc.AggregateCount(line.DetailGUID),
                    })
                    .ToListAsync();
                Add(orderRows, ProductOrderInnerSources.WarehouseOrder);
            }
        }
        finally
        {
            _db.Ado.CancellationToken = previousToken;
        }
        return result;

        void Add(List<InnerCountRow> rows, int source)
        {
            foreach (var row in rows)
            {
                // 按重量、按米卖的商品数量带小数，推不出「一箱几个」，不算。
                if (row.Quantity is not { } quantity || quantity < 1 || quantity > int.MaxValue || quantity != Math.Truncate(quantity)
                    || string.IsNullOrWhiteSpace(row.ProductCode))
                {
                    continue;
                }
                result.Add((row.ProductCode.Trim(), new InnerQuantityCount((int)quantity, row.Count, source)));
            }
        }
    }

    private static IEnumerable<List<string>?> Chunks(IReadOnlyCollection<string>? codes) =>
        codes == null
            ? new List<string>?[] { null }
            : StoreInventoryReader.DistinctCodes(codes).Chunk(StoreInventoryReader.CodesPerQuery).Select(chunk => (List<string>?)chunk.ToList());
}

/// <summary>SqlSugar 的查询结果要落在有无参构造的类上。</summary>
public sealed class InnerCountRow
{
    public string ProductCode { get; set; } = string.Empty;
    public decimal? Quantity { get; set; }
    public int Count { get; set; }
}
