using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>盘点当天的销量，按盘点那一刻切成两段；退货是负的。</summary>
internal sealed record StockCountDaySales(decimal Before, decimal After);

/// <summary>
/// 不停业盘点怎么算（方案 3.5）：盘点那一刻之前卖的已经不在货架上，之后卖的要从实盘数里扣。
/// 每日销量统计只有整天的数，所以盘点当天从收银小票明细取；哪些单算、退货怎么算、套装怎么认子项，和套装子项销量是同一个读法。
/// 小票上的时间是分店当地时间，盘点行的 CountedAt 也已经按分店时区换成当地时间，直接比。
/// 夏令时结束那天 2 点到 3 点的钟面时间会走两遍，小票上看不出是哪一遍，只能按钟面比；误差最多是那一小时的销量，那时店不营业。
/// 分不出是哪个子项的那几件，两段都不算。
/// </summary>
internal sealed class StockCountSales(ISqlSugarClient db, ISqlSugarClient posm)
{
    private readonly StoreInventorySetSales _setSales = new(db, posm);

    /// <summary>每一行盘点当天、盘点前后各卖了几件，按 LineGuid。</summary>
    public async Task<Dictionary<string, StockCountDaySales>> SplitAsync(
        string storeCode, IReadOnlyCollection<StoreStockCountLine> lines)
    {
        var result = new Dictionary<string, StockCountDaySales>(StringComparer.OrdinalIgnoreCase);
        var setCodes = StoreInventoryReader.DistinctCodes(lines.Where(line => line.SetCodeId.Length > 0).Select(line => line.ProductCode));
        var sets = setCodes.Count == 0 ? [] : await _setSales.LoadDefinitionsAsync(storeCode, setCodes);
        foreach (var day in lines.GroupBy(line => line.CountedAt.Date))
        {
            var codes = day.Select(line => line.ProductCode).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var tickets = (await _setSales.ReadTicketLinesAsync(
                    storeCode, day.Key, day.Key.AddDays(1), codes.Contains, codes.Count == 1 ? codes.Single() : null))
                .ToLookup(ticket => ticket.ProductCode, StringComparer.OrdinalIgnoreCase);
            foreach (var line in day)
            {
                var sold = tickets[line.ProductCode]
                    .Where(ticket => IsSaleOf(line, ticket, sets.GetValueOrDefault(line.ProductCode)))
                    .ToLookup(ticket => ticket.SoldAt <= line.CountedAt, ticket => ticket.Quantity);
                result[line.LineGuid] = new StockCountDaySales(sold[true].Sum(), sold[false].Sum());
            }
        }
        return result;
    }

    /// <summary>某一天这一格卖了几件、最后一次是几点。录数量时提醒用，和上面切两段是同一个认法。</summary>
    public async Task<(decimal Quantity, DateTime? LastSoldAt)> ReadDayAsync(
        string storeCode, DateTime day, string productCode, string setCodeId)
    {
        var slot = new StoreStockCountLine { ProductCode = productCode, SetCodeId = setCodeId };
        var set = setCodeId.Length == 0
            ? null
            : (await _setSales.LoadDefinitionsAsync(storeCode, [productCode])).GetValueOrDefault(productCode);
        var sold = (await _setSales.ReadTicketLinesAsync(
                storeCode, day.Date, day.Date.AddDays(1),
                code => string.Equals(code, productCode, StringComparison.OrdinalIgnoreCase), productCode))
            .Where(ticket => IsSaleOf(slot, ticket, set))
            .ToList();
        return (sold.Sum(ticket => ticket.Quantity), sold.Count == 0 ? null : sold.Max(ticket => ticket.SoldAt));
    }

    /// <summary>重读 [from, through] 这几天生效的盘点行：白天跟着销量走，夜里补断网的收银机晚传上来的单。</summary>
    public async Task RefreshAsync(string storeCode, DateTime from, DateTime through)
    {
        var (start, end) = (from.Date, through.Date.AddDays(1));
        var lines = await db.Queryable<StoreStockCountLine>()
            .Where(line => line.StoreCode == storeCode && line.IsEffective && line.CountedAt >= start && line.CountedAt < end)
            .Select(line => new StoreStockCountLine
            {
                LineGuid = line.LineGuid,
                ProductCode = line.ProductCode,
                SetCodeId = line.SetCodeId,
                CountedAt = line.CountedAt,
                SalesBeforeOnDay = line.SalesBeforeOnDay,
                SalesAfterOnDay = line.SalesAfterOnDay,
            })
            .ToListAsync();
        if (lines.Count == 0)
        {
            return;
        }
        var split = await SplitAsync(storeCode, lines);
        var changed = lines.Where(line => Apply(line, split[line.LineGuid])).ToList();
        foreach (var chunk in changed.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            await db.Updateable(chunk.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .UpdateColumns(line => new { line.SalesBeforeOnDay, line.SalesAfterOnDay })
                .ExecuteCommandAsync();
        }
    }

    /// <returns>和原来不一样。</returns>
    private static bool Apply(StoreStockCountLine line, StockCountDaySales sales)
    {
        if (line.SalesBeforeOnDay == sales.Before && line.SalesAfterOnDay == sales.After)
        {
            return false;
        }
        (line.SalesBeforeOnDay, line.SalesAfterOnDay) = (sales.Before, sales.After);
        return true;
    }

    /// <summary>这一行小票卖的是不是盘点的这一格：不是套装的都算；套装卖的是这个子项，或者整套。</summary>
    private static bool IsSaleOf(StoreStockCountLine line, SetSaleTicketLine ticket, ProductSetDefinition? set)
    {
        if (line.SetCodeId.Length == 0)
        {
            return true;
        }
        if (set == null)
        {
            return false;
        }
        var match = StoreInventorySetSales.Classify(set, ticket);
        return match.Kind == ProductSetSaleKinds.WholeSet
            || (match.Kind == ProductSetSaleKinds.Child
                && string.Equals(match.Child!.SetCodeId, line.SetCodeId, StringComparison.OrdinalIgnoreCase));
    }
}
