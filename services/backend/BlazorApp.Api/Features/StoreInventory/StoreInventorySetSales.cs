using BlazorApp.Api.Data;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>一行小票卖的（或退的）套装。Quantity 退货为负。</summary>
/// <param name="Price">原价（没减折扣）。</param>
/// <param name="RecordedKind">收单时记在小票行上的套装标记（<see cref="ProductSetSaleKinds"/>）；没记过的为空。</param>
/// <param name="RecordedSetCodeId">收单时记的子项编号，标记是「子项」时才有。</param>
internal sealed record SetSaleTicketLine(
    string OrderGuid,
    DateTime SoldAt,
    string ProductCode,
    decimal Quantity,
    string? ReferenceCode,
    string? LookupCode,
    decimal Price,
    int? RecordedKind = null,
    string? RecordedSetCodeId = null
);

/// <summary>
/// 套装子项的每日销量：从收银小票明细汇总进 StoreStockSetChildDailySales。
/// 每日销量统计只到主商品，分不出子项；这里用收单时记在小票行上的子项，没记过的按扫的码认（<see cref="ProductSetSaleClassifier"/>），
/// 整套卖的展开成每个子项各 N 件，分不出的连同候选子项另记一行。哪些订单算、退货怎么算，和每日销量统计同一个口径。
/// </summary>
internal sealed class StoreInventorySetSales(ISqlSugarClient db, ISqlSugarClient posm)
{
    /// <summary>一次从收银库读几天的小票。一家店一周约一万行，一两秒。</summary>
    private const int DaysPerRead = 7;

    /// <summary>一晚最多单独补几个商品的历史；平时一个都没有。</summary>
    private const int MaxMissingProducts = 50;

    /// <summary>重建一家店 [from, through] 的套装子项销量，结果和重跑几遍无关。</summary>
    public async Task RebuildAsync(string storeCode, DateTime from, DateTime through, CancellationToken cancellationToken) =>
        await RebuildAsync(storeCode, await LoadDefinitionsAsync(storeCode), from, through, cancellationToken);

    /// <summary>
    /// 每晚用：重建最近几天，再把「后来才变成套装」的商品（比如加了第 2 个子项）从 windowStart 起补一遍。
    /// 它们以前的销量没按子项汇总过，不补的话半年里的进货算了、销量没算，库存会一直偏大。
    /// </summary>
    public async Task RefreshRecentAsync(
        string storeCode, DateTime windowStart, DateTime recentFrom, DateTime through, CancellationToken cancellationToken)
    {
        var sets = await LoadDefinitionsAsync(storeCode);
        await RebuildAsync(storeCode, sets, recentFrom, through, cancellationToken);

        // 只看最近几天之前有没有汇总过：最近几天刚重建完，新变成套装的商品也有行了，一起看就会当成早就补过。
        var historyThrough = recentFrom.Date.AddDays(-1);
        var built = (await db.Queryable<StoreStockSetChildDailySales>()
            .Where(row => row.StoreCode == storeCode && row.SalesDate >= windowStart && row.SalesDate <= historyThrough)
            .Select(row => row.ProductCode)
            .Distinct()
            .ToListAsync())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var unbuilt = sets.Keys.Where(code => !built.Contains(code)).ToList();
        var missing = (await new StoreInventoryReader(db).LoadSalesAsync(storeCode, windowStart, historyThrough, unbuilt))
            .GroupBy(sale => sale.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Where(sales => sales.Sum(sale => sale.Quantity) != 0m)
            .Select(sales => sales.Key)
            .Take(MaxMissingProducts)
            .ToList();
        foreach (var code in missing)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var lines = await ReadTicketLinesAsync(
                storeCode, windowStart, recentFrom.Date, item => string.Equals(item, code, StringComparison.OrdinalIgnoreCase), code);
            await SaveAsync(storeCode, windowStart, historyThrough, Summarize(storeCode, lines, sets), code);
        }
    }

    private async Task RebuildAsync(
        string storeCode,
        Dictionary<string, ProductSetDefinition> sets,
        DateTime from,
        DateTime through,
        CancellationToken cancellationToken
    )
    {
        for (var start = from.Date; start <= through.Date; start = start.AddDays(DaysPerRead))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var end = start.AddDays(DaysPerRead - 1) < through.Date ? start.AddDays(DaysPerRead - 1) : through.Date;
            var lines = sets.Count == 0
                ? []
                : await ReadTicketLinesAsync(storeCode, start, end.AddDays(1), sets.ContainsKey);
            await SaveAsync(storeCode, start, end, Summarize(storeCode, lines, sets));
        }
    }

    /// <summary>按子项汇总；纯计算。</summary>
    internal static List<StoreStockSetChildDailySales> Summarize(
        string storeCode,
        IEnumerable<SetSaleTicketLine> lines,
        IReadOnlyDictionary<string, ProductSetDefinition> sets
    )
    {
        var children = new Dictionary<(DateTime Date, string ProductCode, string SetCodeId), decimal>();
        var unresolved = new Dictionary<(DateTime Date, string ProductCode), Dictionary<string, SetSaleCandidates>>();
        foreach (var line in lines)
        {
            var set = sets[line.ProductCode];
            var date = line.SoldAt.Date;
            var match = Classify(set, line);
            if (match.Kind == ProductSetSaleKinds.Unresolved)
            {
                var key = (date, set.ProductCode);
                if (!unresolved.TryGetValue(key, out var groups))
                {
                    unresolved[key] = groups = new Dictionary<string, SetSaleCandidates>(StringComparer.Ordinal);
                }
                var candidates = match.Candidates.Select(child => child.SetCodeId).ToList();
                var groupKey = string.Join('|', candidates);
                var before = groups.GetValueOrDefault(groupKey);
                groups[groupKey] = new SetSaleCandidates(candidates, (before?.Quantity ?? 0m) + line.Quantity);
                continue;
            }
            foreach (var child in match.Child is { } sold ? [sold] : set.Children)
            {
                var key = (date, set.ProductCode, child.SetCodeId);
                children[key] = children.GetValueOrDefault(key) + line.Quantity;
            }
        }

        // 当天卖了又退、正好抵掉的不留行。
        return children
            .Where(item => item.Value != 0m)
            .Select(item => new StoreStockSetChildDailySales
            {
                StoreCode = storeCode,
                SalesDate = item.Key.Date,
                ProductCode = item.Key.ProductCode,
                SetCodeId = item.Key.SetCodeId,
                Quantity = item.Value,
            })
            .Concat(unresolved
                .Select(item => (item.Key, Groups: item.Value.Values.Where(group => group.Quantity != 0m).ToList()))
                .Where(item => item.Groups.Count > 0)
                .Select(item => new StoreStockSetChildDailySales
                {
                    StoreCode = storeCode,
                    SalesDate = item.Key.Date,
                    ProductCode = item.Key.ProductCode,
                    SetCodeId = string.Empty,
                    Quantity = item.Groups.Sum(group => group.Quantity),
                    CandidatesJson = SetSaleCandidates.Serialize(item.Groups),
                }))
            .ToList();
    }

    /// <summary>
    /// 一行小票卖的是哪个子项。收单时记过的以记的为准：那是按卖的那一刻的档案和价格认的，之后改价、改条码都不影响。
    /// 记的子项已经不在这个套装里（停用、删掉了）才重新按码认。
    /// </summary>
    internal static ProductSetSaleMatch Classify(ProductSetDefinition set, SetSaleTicketLine line)
    {
        var match = ProductSetSaleClassifier.Classify(
            set, new ProductSetSaleLine(line.RecordedSetCodeId, line.ReferenceCode, line.LookupCode, line.Price));
        return line.RecordedKind switch
        {
            ProductSetSaleKinds.WholeSet when match.Kind != ProductSetSaleKinds.WholeSet =>
                new ProductSetSaleMatch(ProductSetSaleKinds.WholeSet, null, []),
            // 卖的时候分不出，现在看着分得出，是档案后来改过。当时可能是哪几个已经看不出来，每个子项都算候选。
            ProductSetSaleKinds.Unresolved when match.Kind != ProductSetSaleKinds.Unresolved =>
                new ProductSetSaleMatch(ProductSetSaleKinds.Unresolved, null, set.Children),
            _ => match,
        };
    }

    /// <summary>
    /// 全部套装，价格是这家店的卖价。子项价的取法和收银目录一致：本店多码价 → 套装档案上的子项价 → 主商品价；
    /// 主商品价 = 本店零售价 → 主档零售价。
    /// </summary>
    public async Task<Dictionary<string, ProductSetDefinition>> LoadDefinitionsAsync(
        string storeCode,
        IReadOnlyCollection<string>? productCodes = null
    )
    {
        // 只有 1 个码的商品不可能是套装，先数一遍，不必把主档几万个多码商品都读出来。
        var candidates = productCodes ?? await db.Queryable<ProductSetCode>()
            .Where(code => !code.IsDeleted && code.IsActive)
            .GroupBy(code => code.ProductCode)
            .Having(code => SqlFunc.AggregateCount(code.SetCodeId) >= ProductSetStructure.MinChildren)
            .Select(code => code.ProductCode)
            .ToListAsync();
        var products = (await new StoreInventoryReader(db).LoadProductsAsync(candidates)).Values
            .Where(product => product.IsSet)
            .ToList();

        var result = new Dictionary<string, ProductSetDefinition>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in products.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.Select(product => product.ProductCode).ToList();
            var storePrices = (await db.Queryable<StoreRetailPrice>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.ProductCode, price.StoreRetailPriceValue, price.UpdatedAt })
                .ToListAsync())
                .GroupBy(price => price.ProductCode!, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => group.OrderByDescending(price => price.UpdatedAt).First().StoreRetailPriceValue,
                    StringComparer.OrdinalIgnoreCase);
            var childPrices = (await db.Queryable<StoreMultiCodeProduct>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                    && price.MultiCodeProductCode != null
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.UUID, price.MultiCodeProductCode, price.MultiCodeRetailPrice, price.UpdatedAt })
                .ToListAsync())
                .ToLookup(price => price.MultiCodeProductCode!, StringComparer.OrdinalIgnoreCase);

            foreach (var product in chunk)
            {
                var mainPrice = storePrices.GetValueOrDefault(product.ProductCode) ?? product.RetailPrice ?? 0m;
                result[product.ProductCode] = new ProductSetDefinition(
                    product.ProductCode,
                    product.ItemNumber,
                    product.Barcode,
                    mainPrice,
                    product.Children
                        .Select(child =>
                        {
                            var rows = childPrices[child.SetProductCode].ToList();
                            var storePrice = rows
                                .Where(price => price.MultiCodeRetailPrice.HasValue)
                                .OrderByDescending(price => price.UpdatedAt)
                                .FirstOrDefault()?.MultiCodeRetailPrice;
                            return new ProductSetChild(
                                child.SetCodeId,
                                child.ItemNumber,
                                child.Barcode,
                                storePrice ?? (child.RetailPrice > 0m ? child.RetailPrice.Value : mainPrice),
                                // 小票的引用号可能是套装档案行，也可能是本店的多码价行。
                                [child.SetProductCode, .. rows.Select(price => price.UUID)]);
                        })
                        .ToList());
            }
        }
        return result;
    }

    /// <summary>
    /// 一家店 [from, until) 里指定商品的小票行，含退货。用快照读：普通读会和正在上传的订单互相等锁，不能拖慢收银。
    /// </summary>
    public Task<List<SetSaleTicketLine>> ReadTicketLinesAsync(
        string storeCode,
        DateTime from,
        DateTime until,
        Func<string, bool> wanted,
        string? productCode = null
    )
    {
        var recorded = PosmSetSaleColumns.Exist(posm);
        return SqlServerSnapshotRead.ExecuteAsync(
            posm, () => QueryTicketLinesAsync(storeCode, from, until, wanted, productCode, recorded));
    }

    /// <param name="recorded">收银库加了「卖的是哪个子项」那几列没有；没加就当都没记过。</param>
    private async Task<List<SetSaleTicketLine>> QueryTicketLinesAsync(
        string storeCode, DateTime from, DateTime until, Func<string, bool> wanted, string? productCode, bool recorded)
    {
        var (saleKind, saleCode, _) = PosmSetSaleColumns.Select(recorded, "detail");
        var (returnKind, returnCode, _) = PosmSetSaleColumns.Select(recorded, "item");
        var (originalKind, originalCode, _) = PosmSetSaleColumns.Select(recorded, "original");

        var sales = await posm.Queryable<SalesOrder>()
            .InnerJoin<SalesOrderDetail>((order, detail) => order.OrderGuid == detail.OrderGuid)
            .Where((order, detail) =>
                order.BranchCode == storeCode
                && order.OrderTime >= from
                && order.OrderTime < until
                && SalesOrderStatusRules.NetSalesStatuses.Contains(order.Status)
                && detail.ProductCode != null)
            .WhereIF(productCode != null, (order, detail) => detail.ProductCode == productCode)
            .Select((order, detail) => new
            {
                order.OrderGuid,
                order.OrderTime,
                detail.ProductCode,
                detail.ReferenceGUID,
                detail.Barcode,
                detail.Price,
                detail.Quantity,
                SetSaleKind = SqlFunc.MappingColumn<byte?>(saleKind),
                SetCodeId = SqlFunc.MappingColumn<string>(saleCode),
            })
            .ToListAsync();
        // 退货单独记一张表。有原小票的按原小票那一行认子项（退回的就是当时卖的那件）；没有的只能看退货行自己的引用号和退款单价。
        var returns = await posm.Queryable<SalesReturnRecord>()
            .InnerJoin<SalesOrder>((item, order) => item.ReturnOrderGuid == order.OrderGuid)
            .LeftJoin<SalesOrderDetail>((item, order, original) => item.OriginalOrderDetailGuid == original.OrderDetailGuid)
            .Where((item, order, original) =>
                order.BranchCode == storeCode
                && order.OrderTime >= from
                && order.OrderTime < until
                && (order.Status == SalesOrderStatusRules.Paid || order.Status == SalesOrderStatusRules.Installment))
            .WhereIF(productCode != null, (item, order, original) => item.ProductCode == productCode || original.ProductCode == productCode)
            .Select((item, order, original) => new
            {
                order.OrderGuid,
                order.OrderTime,
                item.ProductCode,
                item.ReferenceGUID,
                item.ReturnQuantity,
                item.ReturnAmount,
                OriginalProductCode = original.ProductCode,
                OriginalReference = original.ReferenceGUID,
                OriginalBarcode = original.Barcode,
                OriginalPrice = original.Price,
                SetSaleKind = SqlFunc.MappingColumn<byte?>(returnKind),
                SetCodeId = SqlFunc.MappingColumn<string>(returnCode),
                OriginalSetSaleKind = SqlFunc.MappingColumn<byte?>(originalKind),
                OriginalSetCodeId = SqlFunc.MappingColumn<string>(originalCode),
            })
            .ToListAsync();

        // 旧 POS 又卖又退的单，同一件退货记了两遍：销售明细里一行负数，退货表里又一行，行号还不一样。只算明细那一行。
        var negativeSales = sales
            .Where(row => row.Quantity < 0)
            .Select(row => OrderProductKey(row.OrderGuid, row.ProductCode))
            .ToHashSet();
        return sales
            .Where(row => wanted(row.ProductCode!.Trim()))
            .Select(row => new SetSaleTicketLine(
                row.OrderGuid ?? string.Empty, row.OrderTime!.Value, row.ProductCode!.Trim(), row.Quantity ?? 0m,
                row.ReferenceGUID, row.Barcode, row.Price ?? 0m, row.SetSaleKind, row.SetCodeId))
            .Concat(returns
                .Select(row =>
                {
                    var returnedCode = string.IsNullOrWhiteSpace(row.ProductCode) ? row.OriginalProductCode : row.ProductCode;
                    var quantity = Math.Abs(row.ReturnQuantity ?? 0m);
                    var hasOriginal = !string.IsNullOrWhiteSpace(row.OriginalProductCode)
                        && string.Equals(row.OriginalProductCode.Trim(), returnedCode?.Trim(), StringComparison.OrdinalIgnoreCase);
                    // 退货行自己没记过、原小票那一行记过的，跟着原小票。
                    var useOriginal = row.SetSaleKind == null && hasOriginal;
                    return new SetSaleTicketLine(
                        row.OrderGuid ?? string.Empty,
                        row.OrderTime!.Value,
                        returnedCode?.Trim() ?? string.Empty,
                        -quantity,
                        hasOriginal ? row.OriginalReference : row.ReferenceGUID,
                        hasOriginal ? row.OriginalBarcode : null,
                        hasOriginal ? row.OriginalPrice ?? 0m : quantity == 0m ? 0m : Math.Abs(row.ReturnAmount ?? 0m) / quantity,
                        useOriginal ? row.OriginalSetSaleKind : row.SetSaleKind,
                        useOriginal ? row.OriginalSetCodeId : row.SetCodeId);
                })
                .Where(line =>
                    line.Quantity != 0m
                    && wanted(line.ProductCode)
                    && !negativeSales.Contains(OrderProductKey(line.OrderGuid, line.ProductCode))))
            .ToList();

        static (string, string) OrderProductKey(string? orderGuid, string? code) =>
            ((orderGuid ?? string.Empty).ToUpperInvariant(), (code ?? string.Empty).Trim().ToUpperInvariant());
    }

    /// <param name="productCode">只换掉这一个商品的；空 = 这几天里全部套装的。</param>
    private async Task SaveAsync(
        string storeCode, DateTime from, DateTime through, List<StoreStockSetChildDailySales> rows, string? productCode = null)
    {
        await db.Ado.BeginTranAsync();
        try
        {
            await db.Deleteable<StoreStockSetChildDailySales>()
                .Where(row => row.StoreCode == storeCode && row.SalesDate >= from && row.SalesDate <= through)
                .WhereIF(productCode != null, row => row.ProductCode == productCode)
                .ExecuteCommandAsync();
            foreach (var chunk in rows.Chunk(StoreInventoryReader.CodesPerQuery))
            {
                await db.Insertable(chunk.ToList()).ExecuteCommandAsync();
            }
            await db.Ado.CommitTranAsync();
        }
        catch
        {
            await db.Ado.RollbackTranAsync();
            throw;
        }
    }
}
