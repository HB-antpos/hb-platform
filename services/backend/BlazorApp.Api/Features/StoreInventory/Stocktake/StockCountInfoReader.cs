using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>商品库存页「怎么算出来的」里盘点那一步要显示的：哪张单、哪个区域、谁盘的，实盘数怎么加出来的，和当时的预测差多少。</summary>
public sealed record StockCountInfoDto
{
    public string? CountGuid { get; init; }

    /// <summary>空 = 单品盘点。</summary>
    public string? AreaName { get; init; }
    public required DateTime CountedAt { get; init; }
    public string? CountedByName { get; init; }
    public decimal ShelfQuantity { get; init; }
    public decimal BoxQuantity { get; init; }
    public IReadOnlyList<StocktakeOtherAreaDto> OtherAreas { get; init; } = [];
    public decimal CountedQuantity { get; init; }

    /// <summary>盘点当天、盘点之前卖的件数：已经不在货架上，不再扣。</summary>
    public decimal SoldBefore { get; init; }

    /// <summary>盘点那一刻照预测口径算的数；没有的（新店、半年内没有进货）为空。</summary>
    public decimal? PredictedQuantity { get; init; }
    public string? PredictedConfidence { get; init; }
}

internal static class StockCountInfoReader
{
    /// <summary>数字用这一次重算出来的，和页面上的结余对得上；区域名、盘点人从盘点单上取。按盘点行的 LineGuid 返回。</summary>
    public static async Task<Dictionary<string, StockCountInfoDto>> LoadAsync(
        ISqlSugarClient db, string storeCode, IReadOnlyCollection<StockCountSnapshot> snapshots)
    {
        var result = new Dictionary<string, StockCountInfoDto>(StringComparer.OrdinalIgnoreCase);
        if (snapshots.Count == 0)
        {
            return result;
        }
        var lineGuids = snapshots.Select(snapshot => snapshot.Count.LineGuid).Distinct().ToList();
        var lines = (await db.Queryable<StoreStockCountLine>()
            .InnerJoin<StoreStockCount>((line, count) => line.CountGuid == count.CountGuid)
            .Where((line, count) => lineGuids.Contains(line.LineGuid))
            .Select((line, count) => new { line.LineGuid, line.CountGuid, line.CountedByName, count.AreaName })
            .ToListAsync())
            .ToDictionary(line => line.LineGuid, StringComparer.OrdinalIgnoreCase);
        var areaNames = (await db.Queryable<StoreStockArea>()
            .Where(area => area.StoreCode == storeCode)
            .Select(area => new { area.AreaGuid, area.Name })
            .ToListAsync())
            .ToDictionary(area => area.AreaGuid, area => area.Name, StringComparer.OrdinalIgnoreCase);
        foreach (var snapshot in snapshots)
        {
            var line = lines.GetValueOrDefault(snapshot.Count.LineGuid);
            result[snapshot.Count.LineGuid] = new StockCountInfoDto
            {
                CountGuid = line?.CountGuid,
                AreaName = line?.AreaName,
                CountedAt = snapshot.Count.At,
                CountedByName = line?.CountedByName,
                ShelfQuantity = snapshot.Count.ShelfQuantity,
                BoxQuantity = snapshot.Count.BoxQuantity,
                OtherAreas = snapshot.OtherAreas
                    .Select(area => new StocktakeOtherAreaDto(
                        area.AreaGuid, areaNames.GetValueOrDefault(area.AreaGuid), area.CountedAt,
                        area.CountedQuantity, area.SoldQuantity, area.MovedQuantity, area.Remaining))
                    .ToList(),
                CountedQuantity = snapshot.CountedQuantity,
                SoldBefore = snapshot.Count.SalesBeforeOnDay,
                PredictedQuantity = snapshot.PredictedQuantity,
                PredictedConfidence = StoreInventoryCodes.Confidence(snapshot.PredictedConfidence),
            };
        }
        return result;
    }
}
