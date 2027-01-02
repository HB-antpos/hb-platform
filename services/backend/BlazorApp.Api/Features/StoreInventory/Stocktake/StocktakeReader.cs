using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>其它区域结余的明细，提交时存进盘点行（StoreStockCountLine.OtherAreaDetail）。区域后来改名，这里还是当时的名字。</summary>
internal sealed record StocktakeOtherAreaRecord(
    [property: JsonPropertyName("g")] string AreaGuid,
    [property: JsonPropertyName("n")] string? AreaName,
    [property: JsonPropertyName("t")] DateTime CountedAt,
    [property: JsonPropertyName("c")] decimal CountedQuantity,
    [property: JsonPropertyName("s")] decimal SoldQuantity,
    [property: JsonPropertyName("m")] decimal MovedQuantity
)
{
    private const int MaxJsonLength = 2000;
    private static readonly JsonSerializerOptions Options = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>没有别的区域返回空。区域多到存不下的少存几个：只是给人看的明细，合计在另一列，不受影响。</summary>
    public static string? Serialize(IReadOnlyList<StocktakeOtherAreaRecord> areas)
    {
        for (var count = areas.Count; count > 0; count--)
        {
            var json = JsonSerializer.Serialize(areas.Take(count), Options);
            if (json.Length <= MaxJsonLength)
            {
                return json;
            }
        }
        return null;
    }

    public static IReadOnlyList<StocktakeOtherAreaRecord> Parse(string? json) =>
        string.IsNullOrWhiteSpace(json) ? [] : JsonSerializer.Deserialize<List<StocktakeOtherAreaRecord>>(json, Options) ?? [];
}

/// <summary>盘点单的读数和返回结构的拼装，几个盘点服务共用。只读。</summary>
internal sealed class StocktakeReader(ISqlSugarClient db, IStoreStockPhotoStore photos)
{
    private readonly StoreInventoryReader _products = new(db);
    private readonly StoreStockCartonReader _cartons = new(db);

    /// <summary>只读提交了的（查询默认带 NOLOCK，这里关掉）：别人正在提交、后来又退回的那张，不能当成「已经提交过」。</summary>
    public async Task<StoreStockCount?> FindCountAsync(string countGuid) =>
        await db.Queryable<StoreStockCount>().With(SqlWith.Null).FirstAsync(count => count.CountGuid == countGuid);

    /// <summary>按编号取一张盘点单，连同它那家店。别的店的单和不存在的单回同一句。</summary>
    /// <param name="forCounting">要录数量、提交、作废：除了能看，还要能在这家店盘点。</param>
    public async Task<(StoreInventoryScope? Scope, StoreStockCount? Count, StoreInventoryError? Error)> ResolveCountAsync(
        StoreInventoryOperator op, string countGuid, DateTimeOffset utcNow, bool forCounting)
    {
        if (await FindCountAsync(countGuid) is not { } count || op.Find(count.StoreCode) == null)
        {
            return (null, null, new StoreInventoryError(404, StoreInventoryErrorCodes.CountNotFound, "盘点单不存在，或不属于你的分店"));
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(db, op, count.StoreCode, utcNow);
        return scope != null && forCounting && !scope.Store.CanCount
            ? (null, null, StocktakeErrors.NotAllowed)
            : (scope, count, error);
    }

    /// <summary>一张单里的行，按录入先后倒着排：刚盘的在最上面。</summary>
    public Task<List<StoreStockCountLine>> LoadLinesAsync(
        string countGuid, bool includeRemoved = false, IReadOnlyCollection<string>? productCodes = null)
    {
        var codes = productCodes?.ToList();
        return db.Queryable<StoreStockCountLine>()
            .Where(line => line.CountGuid == countGuid)
            .WhereIF(!includeRemoved, line => !line.IsRemoved)
            .WhereIF(codes != null, line => codes!.Contains(line.ProductCode))
            .OrderByDescending(line => line.CountedAtUtc)
            .OrderBy(line => line.LineGuid)
            .ToListAsync();
    }

    /// <summary>
    /// 现在还算数的「上次在这个区域盘到」：每格最近一次生效的盘点行，货架上有货的，之后没有被单品盘点取代的。
    /// 上次选了「没盘，保持不变」的没有新行，用的还是更早那次，下次进这个区域照样会列出来。
    /// </summary>
    public async Task<List<StoreStockCountLine>> LoadExpectedAsync(string storeCode, string areaGuid)
    {
        var last = (await db.Queryable<StoreStockCountLine>()
            .Where(line => line.StoreCode == storeCode && line.AreaGuid == areaGuid && line.IsEffective)
            .Select(line => new StoreStockCountLine
            {
                LineGuid = line.LineGuid,
                ProductCode = line.ProductCode,
                SetCodeId = line.SetCodeId,
                ShelfQuantity = line.ShelfQuantity,
                CountedAt = line.CountedAt,
            })
            .ToListAsync())
            .GroupBy(line => StockSlotKey.Of(line.ProductCode, line.SetCodeId), StockSlotKey.Comparer)
            .Select(slot => slot.OrderByDescending(line => line.CountedAt).ThenByDescending(line => line.LineGuid, StringComparer.Ordinal).First())
            .Where(line => line.ShelfQuantity > 0m)
            .ToList();
        if (last.Count == 0)
        {
            return [];
        }
        var from = last.Min(line => line.CountedAt);
        var replacedAt = (await db.Queryable<StoreStockCountLine>()
            .Where(line => line.StoreCode == storeCode && line.AreaGuid == null && line.IsEffective && line.CountedAt >= from)
            .Select(line => new { line.ProductCode, line.SetCodeId, line.CountedAt })
            .ToListAsync())
            .GroupBy(line => StockSlotKey.Of(line.ProductCode, line.SetCodeId), StockSlotKey.Comparer)
            .ToDictionary(slot => slot.Key, slot => slot.Max(line => line.CountedAt), StockSlotKey.Comparer);
        // 商品删了、套装改过子项的，那一格已经不在了，不用再问。
        var products = await _products.LoadProductsAsync(last.Select(line => line.ProductCode));
        return last
            .Where(line => !(replacedAt.TryGetValue(StockSlotKey.Of(line.ProductCode, line.SetCodeId), out var at) && at > line.CountedAt))
            .Where(line => HasSlot(products.GetValueOrDefault(line.ProductCode), line.SetCodeId))
            .OrderBy(line => products[line.ProductCode].ItemNumber ?? line.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ThenBy(line => line.SetCodeId, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    public static bool HasSlot(StockProduct? product, string setCodeId) =>
        product is { IsOpenItem: false } && product.SlotCodes.Contains(setCodeId, StringComparer.OrdinalIgnoreCase);

    public async Task<Dictionary<string, string>> LoadAreaNamesAsync(string storeCode) =>
        (await db.Queryable<StoreStockArea>()
            .Where(area => area.StoreCode == storeCode)
            .Select(area => new { area.AreaGuid, area.Name })
            .ToListAsync())
            .ToDictionary(area => area.AreaGuid, area => area.Name, StringComparer.OrdinalIgnoreCase);

    /// <summary>一张盘点单的全部内容；进行中的不带系统里的数。</summary>
    public async Task<StocktakeCountDto> BuildCountAsync(StoreInventoryOperator op, StoreStockCount count, TimeZoneInfo zone)
    {
        var isOpen = count.Status == StoreStockCountStatuses.InProgress;
        var lines = await LoadLinesAsync(count.CountGuid);
        var expected = isOpen && count.AreaGuid != null ? await LoadExpectedAsync(count.StoreCode, count.AreaGuid) : [];
        var products = await _products.LoadProductsAsync(lines.Select(line => line.ProductCode).Concat(expected.Select(line => line.ProductCode)));
        var expectedProducts = (await BuildProductsAsync(
                count.StoreCode, expected.Select(line => products[line.ProductCode]).DistinctBy(product => product.ProductCode).ToList()))
            .ToDictionary(product => product.ProductCode, StringComparer.OrdinalIgnoreCase);
        return new StocktakeCountDto
        {
            Count = ToSummary(count, zone),
            Lines = isOpen
                ? lines.Select(line => ToLine(line, products.GetValueOrDefault(line.ProductCode), isOpen, op.CanSeeCost)).ToList()
                : SortByDifference(lines.Select(line => ToLine(line, products.GetValueOrDefault(line.ProductCode), isOpen, op.CanSeeCost))),
            Expected = expected
                .GroupBy(line => line.ProductCode, StringComparer.OrdinalIgnoreCase)
                .Select(group => new StocktakeExpectedDto(expectedProducts[group.Key], group.Select(line => line.SetCodeId).ToList()))
                .ToList(),
            Unclaimed = await BuildUnclaimedAsync(
                await db.Queryable<StoreStockCountUnclaimed>()
                    .Where(item => item.CountGuid == count.CountGuid)
                    .OrderByDescending(item => item.CreatedAtUtc)
                    .ToListAsync(),
                zone),
        };
    }

    /// <summary>商品的样子和它的全部码：手机断网时靠它在本机认码。按传进来的顺序返回。</summary>
    public async Task<IReadOnlyList<StocktakeProductDto>> BuildProductsAsync(string storeCode, IReadOnlyCollection<StockProduct> products)
    {
        if (products.Count == 0)
        {
            return [];
        }
        var codes = products.Select(product => product.ProductCode).ToList();
        var cartons = await _cartons.LoadAsync(storeCode, codes);
        var subCodes = new List<(string ProductCode, string? SetCodeId, string? SetProductCode, string? Code)>();
        foreach (var chunk in codes.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var part = chunk.ToList();
            foreach (var row in await db.Queryable<ProductSetCode>()
                .Where(code => !code.IsDeleted && code.IsActive && part.Contains(code.ProductCode))
                .Select(code => new { code.ProductCode, code.SetCodeId, code.SetProductCode, code.SetBarcode, code.SetItemNumber })
                .ToListAsync())
            {
                subCodes.Add((row.ProductCode, row.SetCodeId, row.SetProductCode, row.SetBarcode));
                subCodes.Add((row.ProductCode, row.SetCodeId, row.SetProductCode, ProductSetStructure.ReadableItemNumber(row.SetItemNumber)));
            }
            foreach (var row in await db.Queryable<StoreMultiCodeProduct>()
                .Where(code => code.StoreCode == storeCode && !code.IsDeleted && code.ProductCode != null && part.Contains(code.ProductCode))
                .Select(code => new { code.ProductCode, code.MultiCodeProductCode, code.MultiBarcode })
                .ToListAsync())
            {
                subCodes.Add((row.ProductCode!, null, row.MultiCodeProductCode, row.MultiBarcode));
            }
        }
        var subCodesByProduct = subCodes.ToLookup(code => code.ProductCode, StringComparer.OrdinalIgnoreCase);
        return products.Select(product =>
        {
            var stored = cartons.ForProduct(product);
            string?[] main = [product.Barcode, product.ItemNumber, product.ProductCode];
            return new StocktakeProductDto
            {
                ProductCode = product.ProductCode,
                ItemNumber = product.ItemNumber,
                Barcode = product.Barcode,
                ProductName = product.ProductName,
                ProductImage = product.ProductImage,
                Codes = StoreInventoryReader.DistinctCodes(
                    product.IsSet ? main : main.Concat(subCodesByProduct[product.ProductCode].Select(code => code.Code))),
                StoredCartonCount = stored.CartonCount,
                StoredQuantity = stored.Quantity,
                Children = product.Children
                    .Select(child =>
                    {
                        var childStored = cartons.ForSlot(product, child.SetCodeId);
                        return new StocktakeChildDto(
                            child.SetCodeId,
                            child.ItemNumber,
                            child.Barcode,
                            StoreInventoryReader.DistinctCodes(subCodesByProduct[product.ProductCode]
                                .Where(code => string.Equals(code.SetCodeId, child.SetCodeId, StringComparison.OrdinalIgnoreCase)
                                    || string.Equals(code.SetProductCode, child.SetProductCode, StringComparison.OrdinalIgnoreCase))
                                .Select(code => code.Code)),
                            childStored.CartonCount,
                            childStored.Quantity);
                    })
                    .ToList(),
            };
        }).ToList();
    }

    public async Task<IReadOnlyList<StocktakeUnclaimedDto>> BuildUnclaimedAsync(
        IReadOnlyCollection<StoreStockCountUnclaimed> items, TimeZoneInfo zone)
    {
        if (items.Count == 0)
        {
            return [];
        }
        var guids = items.Select(item => item.CountGuid).Distinct().ToList();
        var areaNames = (await db.Queryable<StoreStockCount>()
            .Where(count => guids.Contains(count.CountGuid))
            .Select(count => new { count.CountGuid, count.AreaName })
            .ToListAsync())
            .ToDictionary(count => count.CountGuid, count => count.AreaName, StringComparer.OrdinalIgnoreCase);
        var products = await _products.LoadProductsAsync(items.Select(item => item.ClaimedProductCode));
        return items.Select(item =>
        {
            var product = products.GetValueOrDefault(item.ClaimedProductCode ?? string.Empty);
            return new StocktakeUnclaimedDto
            {
                UnclaimedGuid = item.UnclaimedGuid,
                CountGuid = item.CountGuid,
                EntryId = item.EntryId,
                AreaName = areaNames.GetValueOrDefault(item.CountGuid),
                Code = item.Code,
                Quantity = item.Quantity,
                PhotoUrl = item.PhotoKey == null ? null : photos.GetUrl(item.PhotoKey),
                Note = item.Note,
                Status = StocktakeCodes.UnclaimedStatus(item.Status),
                ClaimedProductCode = item.ClaimedProductCode,
                ClaimedSetCodeId = item.ClaimedSetCodeId,
                ClaimedItemNumber = product == null ? null : ChildItemNumber(product, item.ClaimedSetCodeId) ?? product.ItemNumber,
                ClaimedProductName = product?.ProductName,
                ResolvedAt = StoreInventoryTime.ToLocal(item.ResolvedAtUtc, zone),
                ResolvedByName = item.ResolvedByName,
                CreatedAt = StoreInventoryTime.ToLocal(item.CreatedAtUtc, zone),
                CreatedByName = item.CreatedByName,
            };
        }).ToList();
    }

    public static StocktakeCountSummaryDto ToSummary(StoreStockCount count, TimeZoneInfo zone) =>
        new()
        {
            CountGuid = count.CountGuid,
            StoreCode = count.StoreCode,
            AreaGuid = count.AreaGuid,
            AreaName = count.AreaName,
            Status = StocktakeCodes.CountStatus(count.Status),
            StartedAt = count.StartedAt,
            CounterName = count.CounterName,
            SubmittedAt = count.SubmittedAt,
            SubmittedByName = count.SubmittedByName,
            VoidedAt = StoreInventoryTime.ToLocal(count.VoidedAtUtc, zone),
            VoidedByName = count.VoidedByName,
            VoidReason = count.VoidReason,
            LineCount = count.LineCount,
            Totals = count.SubmittedAt == null ? null : ToTotals(count),
        };

    public static StocktakeTotalsDto ToTotals(StoreStockCount count) =>
        new()
        {
            MatchedCount = count.MatchedCount,
            OverCount = count.OverCount,
            OverQuantity = count.OverQuantity,
            ShortCount = count.ShortCount,
            ShortQuantity = count.ShortQuantity,
            NoDataCount = count.NoDataCount,
            LargeCount = count.LargeCount,
        };

    /// <param name="isOpen">录数量的阶段：不带系统里的数，行上已经不能管库存的标出来。</param>
    public static StocktakeLineDto ToLine(StoreStockCountLine line, StockProduct? product, bool isOpen, bool canSeeCost) =>
        new()
        {
            LineGuid = line.LineGuid,
            ProductCode = line.ProductCode,
            SetCodeId = line.SetCodeId,
            ItemNumber = product?.ItemNumber,
            ChildItemNumber = product == null ? null : ChildItemNumber(product, line.SetCodeId),
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            ProductImage = product?.ProductImage,
            ShelfQuantity = line.ShelfQuantity,
            BoxQuantity = line.BoxQuantity,
            BoxCount = line.BoxCount,
            CountedAt = line.CountedAt,
            CountedByName = line.CountedByName,
            IsZeroFill = line.IsZeroFill,
            IsInvalid = isOpen && !HasSlot(product, line.SetCodeId),
            Result = isOpen ? null : ToResult(line, canSeeCost),
        };

    /// <summary>要先处理的在前：已经不能管库存的、差得多的，其余按差异从大到小；没有可比的数的排在最后。</summary>
    public static IReadOnlyList<StocktakeLineDto> SortByDifference(IEnumerable<StocktakeLineDto> lines) =>
        lines
            .OrderByDescending(line => line.IsInvalid)
            .ThenByDescending(line => line.Result?.IsLarge == true)
            .ThenByDescending(line => line.Result?.Difference is { } difference ? Math.Abs(difference) : -1m)
            .ThenBy(line => line.ItemNumber ?? line.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ThenBy(line => line.SetCodeId, StringComparer.OrdinalIgnoreCase)
            .ToList();

    /// <summary>算好的结果；还没算过的（作废时没提交过）为空。</summary>
    public static StocktakeLineResultDto? ToResult(StoreStockCountLine line, bool canSeeCost) =>
        line.CountedQuantity is not { } counted
            ? null
            : new StocktakeLineResultDto
            {
                OtherAreaQuantity = line.OtherAreaQuantity ?? 0m,
                OtherAreas = StocktakeOtherAreaRecord.Parse(line.OtherAreaDetail)
                    .Select(area => new StocktakeOtherAreaDto(
                        area.AreaGuid, area.AreaName, area.CountedAt, area.CountedQuantity, area.SoldQuantity, area.MovedQuantity,
                        area.CountedQuantity - area.SoldQuantity))
                    .ToList(),
                CountedQuantity = counted,
                SystemQuantity = line.SystemQuantity,
                SystemSource = StoreInventoryCodes.Source(line.SystemSource),
                SystemCountedAt = line.SystemCountedAt,
                Difference = line.Difference,
                IsLarge = line.IsLarge,
                PredictedQuantity = line.PredictedQuantity,
                PredictedConfidence = StoreInventoryCodes.Confidence(line.PredictedConfidence),
                SoldBefore = line.SalesBeforeOnDay,
                SoldAfter = line.SalesAfterOnDay,
                DifferenceAmount = canSeeCost && line is { Difference: { } difference, UnitCost: { } cost }
                    ? Math.Round(difference * cost, 2, MidpointRounding.AwayFromZero)
                    : null,
            };

    /// <summary>套装子项给人看的编号：货号，没录货号的用条码；不是套装为空。</summary>
    public static string? ChildItemNumber(StockProduct product, string? setCodeId) =>
        string.IsNullOrEmpty(setCodeId)
            ? null
            : product.Children.FirstOrDefault(child => string.Equals(child.SetCodeId, setCodeId, StringComparison.OrdinalIgnoreCase)) is { } child
                ? child.ItemNumber ?? child.Barcode ?? child.SetCodeId
                : setCodeId;
}

internal static class StocktakeErrors
{
    public static readonly StoreInventoryError NotAllowed =
        new(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能在这家店盘点");

    public static readonly StoreInventoryError CountBusy =
        new(409, StoreInventoryErrorCodes.Busy, "这张盘点单正在更新，请稍后再试");

    public static readonly StoreInventoryError NotReady =
        new(409, StoreInventoryErrorCodes.NotReady, "这家店刚启用库存，整店还没算完，过一会儿再核对和提交；录好的数量不会丢");

    public static StoreInventoryError NotOpen(int status) =>
        new(409, StoreInventoryErrorCodes.CountNotOpen, status == StoreStockCountStatuses.Voided ? "这张盘点单已经作废" : "这张盘点单已经提交");
}

/// <summary>接口里用的英文代码。</summary>
internal static class StocktakeCodes
{
    public static string CountStatus(int status) =>
        status switch
        {
            StoreStockCountStatuses.Submitted => "submitted",
            StoreStockCountStatuses.Voided => "voided",
            _ => "in-progress",
        };

    public static int? CountStatusValue(string? status) =>
        status?.Trim().ToLowerInvariant() switch
        {
            "in-progress" => StoreStockCountStatuses.InProgress,
            "submitted" => StoreStockCountStatuses.Submitted,
            "voided" => StoreStockCountStatuses.Voided,
            _ => null,
        };

    public static string UnclaimedStatus(int status) =>
        status switch
        {
            StoreStockUnclaimedStatuses.Claimed => "claimed",
            StoreStockUnclaimedStatuses.Dismissed => "dismissed",
            _ => "pending",
        };

    public static int? UnclaimedStatusValue(string? status) =>
        status?.Trim().ToLowerInvariant() switch
        {
            "pending" => StoreStockUnclaimedStatuses.Pending,
            "claimed" => StoreStockUnclaimedStatuses.Claimed,
            "dismissed" => StoreStockUnclaimedStatuses.Dismissed,
            _ => null,
        };

    // 扫到的码认成什么、一条录入存没存上。
    public const string Found = "found";
    public const string ChooseChild = "choose-child";
    public const string ChooseProduct = "choose-product";
    public const string NotFound = "not-found";
    public const string NotTracked = "not-tracked";
    public const string Saved = "saved";
    public const string Duplicate = "duplicate";
    public const string Closed = "closed";
    public const string Invalid = "invalid";
}
