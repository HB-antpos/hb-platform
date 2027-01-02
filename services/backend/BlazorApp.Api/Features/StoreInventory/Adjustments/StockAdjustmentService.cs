using BlazorApp.Api.Data;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Adjustments;

/// <summary>
/// 自用、损耗、其它入库、其它出库的登记（方案 3.6、3.7）。登记完库存立刻变，不做审批；
/// 撤销不删记录，流水里补一条反向的。
/// </summary>
public interface IStockAdjustmentService
{
    /// <summary>登记之前认商品、看现在有几件：扫码给 code，从商品页点进来的给 productCode。</summary>
    Task<StoreInventoryResult<AdjustmentLookupDto>> LookupAsync(StoreInventoryOperator op, string? storeCode, string? code, string? productCode);

    Task<StoreInventoryResult<AdjustmentResultDto>> CreateAsync(StoreInventoryOperator op, CreateAdjustmentRequest request);

    /// <summary>撤销一笔；已经撤销过的再点一次，返回同样的结果。</summary>
    Task<StoreInventoryResult<AdjustmentResultDto>> UndoAsync(StoreInventoryOperator op, string adjustmentGuid);

    Task<StoreInventoryResult<AdjustmentPageDto>> GetPageAsync(StoreInventoryOperator op, AdjustmentQuery query);

    Task<StoreInventoryResult<AdjustmentSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, AdjustmentSummaryQuery query);
}

internal sealed class StockAdjustmentService(SqlSugarContext context, IStoreStockPhotoStore photos, TimeProvider timeProvider)
    : IStockAdjustmentService
{
    private const int MaxPageSize = 500;
    private const int MaxSummaryDays = 400;
    private const int MaxIdLength = 50;
    private const int MaxNoteLength = 300;
    private const decimal MaxQuantity = 100_000m;
    private const char PhotoSeparator = '\n';

    private static readonly int[] Types =
    [
        StoreStockMovementTypes.StoreUse, StoreStockMovementTypes.WriteOff, StoreStockMovementTypes.OtherIn, StoreStockMovementTypes.OtherOut,
    ];

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    public async Task<StoreInventoryResult<AdjustmentLookupDto>> LookupAsync(
        StoreInventoryOperator op, string? storeCode, string? code, string? productCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<AdjustmentLookupDto>.Fail(error!);
        }
        IReadOnlyList<StockCodeMatch> matches;
        if (!string.IsNullOrWhiteSpace(productCode))
        {
            matches = (await _reader.LoadProductsAsync([productCode])).Values
                .Select(product => new StockCodeMatch(product, product.IsSet ? null : string.Empty))
                .ToList();
        }
        else if (!string.IsNullOrWhiteSpace(code))
        {
            matches = await new StockCodeFinder(_db).FindAsync(scope.StoreCode, code);
        }
        else
        {
            return StoreInventoryResult<AdjustmentLookupDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请扫码，或输入货号、条码");
        }

        var tracked = matches.Where(match => !match.Product.IsOpenItem).ToList();
        if (tracked is [var found])
        {
            return StoreInventoryResult<AdjustmentLookupDto>.Ok(new AdjustmentLookupDto
            {
                Status = found.SetCodeId == null ? "choose-child" : "found",
                Product = (await BuildStocksAsync(scope, [found.Product])).Single(),
                SetCodeId = found.SetCodeId,
                IsCaseCode = found.IsCaseCode,
            });
        }
        return StoreInventoryResult<AdjustmentLookupDto>.Ok(new AdjustmentLookupDto
        {
            Status = matches.Count == 0 ? "not-found" : tracked.Count == 0 ? "not-tracked" : "choose-product",
            Candidates = await BuildStocksAsync(scope, tracked.Select(match => match.Product).ToList()),
        });
    }

    public async Task<StoreInventoryResult<AdjustmentResultDto>> CreateAsync(StoreInventoryOperator op, CreateAdjustmentRequest request)
    {
        var utcNow = timeProvider.GetUtcNow();
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, request.StoreCode, utcNow);
        if (scope == null)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(error!);
        }
        if (!scope.Store.CanAdjust)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(NotAllowed);
        }
        var requestId = request.RequestId?.Trim() ?? string.Empty;
        var type = TypeOf(request.Kind);
        var reason = request.Reason?.Trim().ToLowerInvariant() ?? string.Empty;
        var note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note.Trim();
        var photoKeys = StoreInventoryReader.DistinctCodes(request.PhotoKeys ?? []);
        if (requestId.Length is 0 or > MaxIdLength
            || type == null
            || !StoreStockAdjustReasons.For(type.Value).Contains(reason)
            || note?.Length > MaxNoteLength
            || photoKeys.Count > StoreStockPhotoKeys.MaxPerRecord
            || photoKeys.Any(key => !StoreStockPhotoKeys.BelongsTo(scope.StoreCode, key)))
        {
            return Invalid("登记的类型、原因、备注或照片不正确");
        }
        if ((await _reader.LoadProductsAsync([request.ProductCode])).Values.SingleOrDefault(item => !item.IsOpenItem) is not { } product)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(
                404, StoreInventoryErrorCodes.ProductNotFound, "找不到这个商品，或者它不管库存");
        }
        var items = ResolveItems(product, request.Items ?? []);
        if (items == null)
        {
            return Invalid(product.IsSet
                ? "请选择套装的子项，数量要大于 0、最多两位小数"
                : "数量要大于 0、最多两位小数");
        }

        var cost = await new StockUnitCosts(_db).LoadAsync(scope.StoreCode, [product]);
        return await StoreInventoryTransaction.RunAsync(_db, async () =>
        {
            var (setting, lockError) = await StoreInventoryTransaction.LockStoreAsync(_db, scope.StoreCode);
            if (setting == null)
            {
                return StoreInventoryResult<AdjustmentResultDto>.Fail(lockError!);
            }
            var storeCode = scope.StoreCode;
            // 同一次登记又到了一遍（连点、断网重试）：不再记，把上次的结果原样返回。
            var existing = await _db.Queryable<StoreStockAdjustment>()
                .Where(item => item.StoreCode == storeCode && item.RequestId == requestId)
                .ToListAsync();
            if (existing.Count > 0)
            {
                return existing.Any(item => item.MovementType != type || !Same(item.ProductCode, product.ProductCode))
                    ? StoreInventoryResult<AdjustmentResultDto>.Fail(
                        409, StoreInventoryErrorCodes.AdjustmentConflict, "这个登记编号已经用过了，请重新登记")
                    : await BuildResultAsync(op, scope, product, existing);
            }

            var batchGuid = UuidHelper.GenerateUuid7();
            var localNow = scope.ToLocal(utcNow.UtcDateTime);
            var created = items
                .Select(item => new StoreStockAdjustment
                {
                    AdjustmentGuid = UuidHelper.GenerateUuid7(),
                    StoreCode = storeCode,
                    MovementType = type.Value,
                    ProductCode = product.ProductCode,
                    SetCodeId = item.SetCodeId,
                    Quantity = item.Quantity,
                    Reason = reason,
                    Note = note,
                    PhotoKeys = photoKeys.Count == 0 ? null : string.Join(PhotoSeparator, photoKeys),
                    UnitCost = cost.TryGetValue(StockSlotKey.Of(product.ProductCode, item.SetCodeId), out var value) ? value : null,
                    OccurredAtUtc = utcNow.UtcDateTime,
                    EffectiveAt = localNow,
                    OperatorUserGuid = op.UserGuid,
                    OperatorName = op.Name,
                    RequestId = requestId,
                    MovementGuid = UuidHelper.GenerateUuid7(),
                })
                .ToList();
            await _db.Insertable(created).ExecuteCommandAsync();
            await StoreStockMovementWriter.InsertAsync(_db, created
                .Select(item => new StoreStockMovement
                {
                    MovementGuid = item.MovementGuid,
                    BatchGuid = batchGuid,
                    StoreCode = storeCode,
                    ProductCode = item.ProductCode,
                    SetCodeId = item.SetCodeId,
                    MovementType = item.MovementType,
                    Quantity = item.MovementType == StoreStockMovementTypes.OtherIn ? item.Quantity : -item.Quantity,
                    OccurredAtUtc = item.OccurredAtUtc,
                    EffectiveAt = item.EffectiveAt,
                    Method = StoreStockReceiveMethods.Manual,
                    Reason = reason,
                    Note = note,
                    OperatorUserGuid = op.UserGuid,
                    OperatorName = op.Name,
                })
                .ToList());
            await RecalculateAsync(setting, product.ProductCode, utcNow.UtcDateTime);
            return await BuildResultAsync(op, scope, product, created);
        });
    }

    public async Task<StoreInventoryResult<AdjustmentResultDto>> UndoAsync(StoreInventoryOperator op, string adjustmentGuid)
    {
        var utcNow = timeProvider.GetUtcNow();
        if (await FindAsync(adjustmentGuid) is not { } adjustment || op.Find(adjustment.StoreCode) == null)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(
                404, StoreInventoryErrorCodes.AdjustmentNotFound, "这笔登记不存在，或不属于你的分店");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, adjustment.StoreCode, utcNow);
        if (scope == null)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(error!);
        }
        if (!scope.Store.CanAdjust)
        {
            return StoreInventoryResult<AdjustmentResultDto>.Fail(NotAllowed);
        }
        return await StoreInventoryTransaction.RunAsync(_db, async () =>
        {
            var (setting, lockError) = await StoreInventoryTransaction.LockStoreAsync(_db, scope.StoreCode);
            if (setting == null)
            {
                return StoreInventoryResult<AdjustmentResultDto>.Fail(lockError!);
            }
            var current = (await FindAsync(adjustmentGuid))!;
            if (!current.IsReversed)
            {
                var movementGuid = current.MovementGuid;
                var movements = await _db.Queryable<StoreStockMovement>()
                    .Where(movement => movement.MovementGuid == movementGuid && !movement.IsReversed)
                    .ToListAsync();
                await StoreStockMovementWriter.ReverseAsync(
                    _db, movements, StoreStockUndoReasons.Other, null, op, utcNow.UtcDateTime, scope.ToLocal(utcNow.UtcDateTime));
                (current.IsReversed, current.ReversedAtUtc, current.ReversedByName) = (true, utcNow.UtcDateTime, op.Name);
                await _db.Updateable(current)
                    .UpdateColumns(item => new { item.IsReversed, item.ReversedAtUtc, item.ReversedByName })
                    .ExecuteCommandAsync();
                await RecalculateAsync(setting, current.ProductCode, utcNow.UtcDateTime);
            }
            var product = (await _reader.LoadProductsAsync([current.ProductCode])).Values.SingleOrDefault();
            return await BuildResultAsync(op, scope, product, [current]);
        });
    }

    public async Task<StoreInventoryResult<AdjustmentPageDto>> GetPageAsync(StoreInventoryOperator op, AdjustmentQuery query)
    {
        var kinds = (query.Kinds ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var types = kinds.Select(TypeOf).ToList();
        if (types.Contains(null))
        {
            return StoreInventoryResult<AdjustmentPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选条件不正确");
        }
        var (scope, error) = await ResolveAsync(op, query.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<AdjustmentPageDto>.Fail(error!);
        }
        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        var storeCode = scope.StoreCode;
        var wanted = types.Select(type => type!.Value).ToList();
        var reason = string.IsNullOrWhiteSpace(query.Reason) ? null : query.Reason.Trim().ToLowerInvariant();
        var keyword = string.IsNullOrWhiteSpace(query.Keyword) ? null : query.Keyword.Trim();
        var from = query.From?.ToDateTime(TimeOnly.MinValue);
        var until = query.To?.AddDays(1).ToDateTime(TimeOnly.MinValue);
        RefAsync<int> total = 0;
        var rows = await _db.Queryable<StoreStockAdjustment>()
            .Where(item => item.StoreCode == storeCode)
            .WhereIF(wanted.Count > 0, item => wanted.Contains(item.MovementType))
            .WhereIF(reason != null, item => item.Reason == reason)
            .WhereIF(from != null, item => item.EffectiveAt >= from)
            .WhereIF(until != null, item => item.EffectiveAt < until)
            .WhereIF(
                keyword != null,
                item => SqlFunc.Subqueryable<Product>()
                    .Where(product =>
                        product.ProductCode == item.ProductCode
                        && (product.ItemNumber!.Contains(keyword!)
                            || product.Barcode!.Contains(keyword!)
                            || product.ProductName.Contains(keyword!)))
                    .Any())
            .OrderByDescending(item => item.EffectiveAt)
            .OrderByDescending(item => item.AdjustmentGuid)
            .ToPageListAsync(page, pageSize, total);
        var products = await _reader.LoadProductsAsync(rows.Select(row => row.ProductCode));
        return StoreInventoryResult<AdjustmentPageDto>.Ok(new AdjustmentPageDto(
            rows.Select(row => ToDto(op, scope.Zone, row, products.GetValueOrDefault(row.ProductCode))).ToList(), total.Value, page, pageSize));
    }

    public async Task<StoreInventoryResult<AdjustmentSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, AdjustmentSummaryQuery query)
    {
        if (!string.IsNullOrWhiteSpace(query.StoreCode))
        {
            var (scope, error) = await ResolveAsync(op, query.StoreCode);
            if (scope == null)
            {
                return StoreInventoryResult<AdjustmentSummaryDto>.Fail(error!);
            }
        }
        var enabled = (await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled)
            .Select(setting => setting.StoreCode)
            .ToListAsync())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var stores = op.Stores
            .Where(store => enabled.Contains(store.StoreCode)
                && (string.IsNullOrWhiteSpace(query.StoreCode) || Same(store.StoreCode, query.StoreCode.Trim())))
            .ToList();
        // 几家店一起看时「今天」用第一家店的钟：只是默认的日期范围，差一小时不要紧。
        var today = stores.Count == 0
            ? DateOnly.FromDateTime(timeProvider.GetUtcNow().UtcDateTime)
            : DateOnly.FromDateTime(StoreInventoryTime.ToLocal(
                timeProvider.GetUtcNow().UtcDateTime, await StoreInventoryTime.GetZoneAsync(_db, stores[0].StoreCode)));
        var to = query.To ?? today;
        var from = query.From ?? new DateOnly(to.Year, to.Month, 1);
        if (from > to || to.DayNumber - from.DayNumber > MaxSummaryDays)
        {
            return StoreInventoryResult<AdjustmentSummaryDto>.Fail(
                400, StoreInventoryErrorCodes.InvalidRequest, $"日期范围不正确，一次最多看 {MaxSummaryDays} 天");
        }
        if (stores.Count == 0)
        {
            return StoreInventoryResult<AdjustmentSummaryDto>.Ok(new AdjustmentSummaryDto(from, to, []));
        }

        var codes = stores.Select(store => store.StoreCode).ToList();
        var start = from.ToDateTime(TimeOnly.MinValue);
        var until = to.AddDays(1).ToDateTime(TimeOnly.MinValue);
        var rows = await _db.Queryable<StoreStockAdjustment>()
            .Where(item => codes.Contains(item.StoreCode) && item.EffectiveAt >= start && item.EffectiveAt < until && !item.IsReversed)
            .Select(item => new { item.StoreCode, item.MovementType, item.Reason, item.Quantity, item.UnitCost })
            .ToListAsync();
        var names = stores.ToDictionary(store => store.StoreCode, store => store.StoreName, StringComparer.OrdinalIgnoreCase);
        return StoreInventoryResult<AdjustmentSummaryDto>.Ok(new AdjustmentSummaryDto(from, to, rows
            .GroupBy(row => (StoreCode: row.StoreCode.ToUpperInvariant(), row.MovementType, row.Reason))
            .Select(group => new AdjustmentSummaryRowDto
            {
                StoreCode = group.First().StoreCode,
                StoreName = names[group.First().StoreCode],
                Kind = StoreInventoryCodes.MovementKind(group.Key.MovementType),
                Reason = group.Key.Reason,
                Count = group.Count(),
                Quantity = group.Sum(row => row.Quantity),
                Amount = op.CanSeeCost ? group.Sum(row => ToAmount(row.Quantity, row.UnitCost) ?? 0m) : null,
                MissingCostCount = group.Count(row => row.UnitCost == null),
            })
            .OrderBy(row => row.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ThenBy(row => Array.IndexOf(Types, TypeOf(row.Kind)!.Value))
            .ThenBy(row => row.Reason, StringComparer.Ordinal)
            .ToList()));
    }

    /// <summary>每一格登记几件；有一条说不清是哪个子项、数量不对、或同一个子项写了两条的，整笔不收。</summary>
    private static List<(string SetCodeId, decimal Quantity)>? ResolveItems(StockProduct product, IReadOnlyList<AdjustmentItemRequest> items)
    {
        var result = items
            .Select(item => (
                SetCodeId: product.IsSet
                    ? product.SlotCodes.FirstOrDefault(code => Same(code, item.SetCodeId?.Trim()))
                    : string.Empty,
                item.Quantity))
            .ToList();
        return result.Count == 0
            || result.Any(item => item.SetCodeId == null
                || item.Quantity is <= 0m or > MaxQuantity
                || decimal.Round(item.Quantity, 2) != item.Quantity)
            || result.Select(item => item.SetCodeId).Distinct(StringComparer.OrdinalIgnoreCase).Count() != result.Count
                ? null
                : result.Select(item => (item.SetCodeId!, item.Quantity)).ToList();
    }

    /// <summary>刚启用、整店还没算过的只记流水，等整店算的时候一起算进去。</summary>
    private async Task RecalculateAsync(StoreStockSetting setting, string productCode, DateTime utcNow)
    {
        if (setting.StockDate is { } stockDate)
        {
            await new StoreInventoryRecalculator(_db).RecalculateAsync(setting, stockDate, [productCode], utcNow);
        }
    }

    private async Task<StoreInventoryResult<AdjustmentResultDto>> BuildResultAsync(
        StoreInventoryOperator op, StoreInventoryScope scope, StockProduct? product, IReadOnlyCollection<StoreStockAdjustment> adjustments) =>
        StoreInventoryResult<AdjustmentResultDto>.Ok(new AdjustmentResultDto(
            adjustments.Select(item => ToDto(op, scope.Zone, item, product)).ToList(),
            product == null ? null : (await BuildStocksAsync(scope, [product])).Single()));

    private async Task<IReadOnlyList<StockItemDto>> BuildStocksAsync(StoreInventoryScope scope, IReadOnlyCollection<StockProduct> products)
    {
        if (products.Count == 0)
        {
            return [];
        }
        var rows = (scope.StockDate == null
                ? []
                : await _reader.LoadStocksAsync(scope.StoreCode, products.Select(product => product.ProductCode).ToList()))
            .ToLookup(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);
        var suppliers = await _reader.LoadSupplierNamesAsync(products.Select(product => product.SupplierCode));
        return products
            .Select(product => StockFigures.BuildItem(
                product, rows[product.ProductCode], suppliers.GetValueOrDefault(product.SupplierCode?.Trim() ?? string.Empty)))
            .ToList();
    }

    private AdjustmentDto ToDto(StoreInventoryOperator op, TimeZoneInfo zone, StoreStockAdjustment item, StockProduct? product) =>
        new()
        {
            AdjustmentGuid = item.AdjustmentGuid,
            StoreCode = item.StoreCode,
            Kind = StoreInventoryCodes.MovementKind(item.MovementType),
            ProductCode = item.ProductCode,
            SetCodeId = item.SetCodeId,
            ItemNumber = product?.ItemNumber,
            ChildItemNumber = product == null ? null : Stocktake.StocktakeReader.ChildItemNumber(product, item.SetCodeId),
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            ProductImage = product?.ProductImage,
            Quantity = item.Quantity,
            Reason = item.Reason,
            Note = item.Note,
            PhotoUrls = (item.PhotoKeys ?? string.Empty)
                .Split(PhotoSeparator, StringSplitOptions.RemoveEmptyEntries)
                .Select(photos.GetUrl)
                .ToList(),
            Amount = op.CanSeeCost ? ToAmount(item.Quantity, item.UnitCost) : null,
            OccurredAt = item.EffectiveAt,
            OperatorName = StoreInventoryCodes.OperatorName(item.OperatorName),
            IsReversed = item.IsReversed,
            ReversedAt = StoreInventoryTime.ToLocal(item.ReversedAtUtc, zone),
            ReversedByName = item.ReversedByName,
        };

    private async Task<StoreStockAdjustment?> FindAsync(string adjustmentGuid) =>
        await _db.Queryable<StoreStockAdjustment>().FirstAsync(item => item.AdjustmentGuid == adjustmentGuid);

    private Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveAsync(StoreInventoryOperator op, string? storeCode) =>
        StoreInventoryScope.ResolveAsync(_db, op, storeCode, timeProvider.GetUtcNow());

    private static int? TypeOf(string? kind) =>
        Types.Cast<int?>().FirstOrDefault(type => Same(StoreInventoryCodes.MovementKind(type!.Value), kind?.Trim()));

    private static decimal? ToAmount(decimal quantity, decimal? cost) =>
        cost is { } value ? Math.Round(quantity * value, 2, MidpointRounding.AwayFromZero) : null;

    private static bool Same(string? left, string? right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    private static StoreInventoryResult<AdjustmentResultDto> Invalid(string message) =>
        StoreInventoryResult<AdjustmentResultDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, message);

    private static readonly StoreInventoryError NotAllowed =
        new(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能在这家店登记自用、损耗和其它出入库");
}
