using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>盘点的后半段：提交前核对、提交、作废。</summary>
public interface IStocktakeSubmitService
{
    /// <summary>和系统比一遍给盘点人看：差多少，哪些上次盘到、这次没盘到。只读，不写库。</summary>
    Task<StoreInventoryResult<StocktakeReviewDto>> ReviewAsync(StoreInventoryOperator op, string countGuid);

    /// <summary>提交，库存立刻按实盘数改。已经提交过的再点一次，返回同样的结果。</summary>
    Task<StoreInventoryResult<StocktakeCountSummaryDto>> SubmitAsync(StoreInventoryOperator op, string countGuid, SubmitStocktakeRequest request);

    /// <summary>作废：没提交的直接丢掉；提交过的撤回，库存恢复成没盘过这一次的样子。</summary>
    Task<StoreInventoryResult<StocktakeCountSummaryDto>> VoidAsync(StoreInventoryOperator op, string countGuid, VoidStocktakeRequest request);
}

internal sealed class StocktakeSubmitService(
    SqlSugarContext context,
    POSMSqlSugarContext posmContext,
    IStoreStockPhotoStore photos,
    TimeProvider timeProvider
) : IStocktakeSubmitService
{
    internal const int RowsPerWrite = 200;
    private const int MaxReasonLength = 200;
    private const string ZeroAction = "zero";
    private const string KeepAction = "keep";

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StocktakeReader _reader = new(context.Db, photos);
    private readonly StoreInventoryReader _products = new(context.Db);
    private readonly StockCountSales _sales = new(context.Db, posmContext.Db);

    public async Task<StoreInventoryResult<StocktakeReviewDto>> ReviewAsync(StoreInventoryOperator op, string countGuid)
    {
        var utcNow = timeProvider.GetUtcNow();
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, utcNow, forCounting: true);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeReviewDto>.Fail(error!);
        }
        if (count!.Status != StoreStockCountStatuses.InProgress)
        {
            return StoreInventoryResult<StocktakeReviewDto>.Fail(StocktakeErrors.NotOpen(count.Status));
        }
        if (scope.StockDate == null)
        {
            return StoreInventoryResult<StocktakeReviewDto>.Fail(StocktakeErrors.NotReady);
        }

        var draft = await LoadDraftAsync(count);
        var invalid = await new StocktakeEvaluator(_db, _reader).EvaluateAsync(
            scope.Setting, draft.Lines, await _sales.SplitAsync(scope.StoreCode, draft.Lines), utcNow.UtcDateTime);
        var products = await _products.LoadProductsAsync(
            draft.Lines.Select(line => line.ProductCode).Concat(draft.Missing.Select(line => line.ProductCode)));
        var totals = new StoreStockCount();
        StocktakeEvaluator.Summarize(totals, draft.Lines.Where(line => !invalid.Contains(line.LineGuid)).ToList());
        var guid = count.CountGuid;
        return StoreInventoryResult<StocktakeReviewDto>.Ok(new StocktakeReviewDto
        {
            Count = StocktakeReader.ToSummary(count, scope.Zone),
            Version = draft.Version,
            Totals = StocktakeReader.ToTotals(totals),
            Lines = StocktakeReader.SortByDifference(draft.Lines
                .Select(line => StocktakeReader.ToLine(line, products.GetValueOrDefault(line.ProductCode), isOpen: false, op.CanSeeCost) with
                {
                    IsInvalid = invalid.Contains(line.LineGuid),
                })),
            Missing = draft.Missing
                .Select(line =>
                {
                    var product = products[line.ProductCode];
                    return new StocktakeMissingDto
                    {
                        ProductCode = line.ProductCode,
                        SetCodeId = line.SetCodeId,
                        ItemNumber = product.ItemNumber,
                        ChildItemNumber = StocktakeReader.ChildItemNumber(product, line.SetCodeId),
                        Barcode = product.Barcode,
                        ProductName = product.ProductName,
                        ProductImage = product.ProductImage,
                        LastCountedAt = line.CountedAt,
                        LastQuantity = line.ShelfQuantity,
                    };
                })
                .ToList(),
            PendingUnclaimedCount = await _db.Queryable<StoreStockCountUnclaimed>()
                .Where(item => item.CountGuid == guid && item.Status == StoreStockUnclaimedStatuses.Pending)
                .CountAsync(),
        });
    }

    public async Task<StoreInventoryResult<StocktakeCountSummaryDto>> SubmitAsync(
        StoreInventoryOperator op, string countGuid, SubmitStocktakeRequest request)
    {
        var utcNow = timeProvider.GetUtcNow();
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, utcNow, forCounting: true);
        if (scope == null)
        {
            return Fail(error!);
        }
        if (count!.Status != StoreStockCountStatuses.InProgress)
        {
            return AfterClosed(count, scope.Zone);
        }
        if (scope.StockDate == null)
        {
            return Fail(StocktakeErrors.NotReady);
        }

        var draft = await LoadDraftAsync(count);
        if (!string.Equals(draft.Version, request.Version, StringComparison.Ordinal))
        {
            return Fail(CountChanged);
        }
        var choices = (request.Missing ?? [])
            .GroupBy(item => StockSlotKey.Of(item.ProductCode?.Trim() ?? string.Empty, item.SetCodeId?.Trim() ?? string.Empty), StockSlotKey.Comparer)
            .ToDictionary(item => item.Key, item => item.Last().Action?.Trim().ToLowerInvariant(), StockSlotKey.Comparer);
        var undecided = draft.Missing.Count(line => choices.GetValueOrDefault(KeyOf(line)) is not (ZeroAction or KeepAction));
        if (undecided > 0)
        {
            // 系统不替人清零：没选的一个都不放过。
            return Fail(new StoreInventoryError(
                400, StoreInventoryErrorCodes.CountMissingUndecided, $"还有 {undecided} 个上次盘到、这次没盘到的商品没有选"));
        }
        var cleared = draft.Missing.Where(line => choices[KeyOf(line)] == ZeroAction).ToList();
        if (draft.Lines.Count + cleared.Count == 0)
        {
            return Fail(new StoreInventoryError(400, StoreInventoryErrorCodes.CountEmpty, "还没有录商品，没有东西可以提交"));
        }

        var zeroFills = await BuildZeroFillsAsync(op, scope, count, cleared, draft.Removed, utcNow.UtcDateTime);
        var lines = draft.Lines.Concat(zeroFills).ToList();
        // 小票在锁外面读：收银库慢的时候不能占着锁。这之后才传上来的小票，由每半小时的刷新补上。
        var sales = await _sales.SplitAsync(scope.StoreCode, lines);
        return await StoreInventoryTransaction.RunAsync(_db, async () =>
        {
            if (!await StoreInventoryLock.TryAcquireCountAsync(_db, count.CountGuid))
            {
                return Fail(StocktakeErrors.CountBusy);
            }
            var (setting, lockError) = await StoreInventoryTransaction.LockStoreAsync(_db, scope.StoreCode);
            if (setting == null)
            {
                return Fail(lockError!);
            }
            var current = (await _reader.FindCountAsync(count.CountGuid))!;
            if (current.Status != StoreStockCountStatuses.InProgress)
            {
                return AfterClosed(current, scope.Zone);
            }
            if (setting.StockDate is not { } stockDate)
            {
                return Fail(StocktakeErrors.NotReady);
            }
            if (!await IsAreaActiveAsync(current.AreaGuid))
            {
                return Fail(AreaClosed);
            }
            if ((await LoadDraftAsync(current)).Version != draft.Version)
            {
                return Fail(CountChanged);
            }
            var evaluator = new StocktakeEvaluator(_db, _reader);
            var invalid = await evaluator.EvaluateAsync(setting, lines, sales, utcNow.UtcDateTime);
            if (invalid.Count > 0)
            {
                return Fail(new StoreInventoryError(
                    409, StoreInventoryErrorCodes.CountLineInvalid, $"有 {invalid.Count} 个商品已经删除或改过套装，先把它们从单子里删掉"));
            }
            await SaveSubmittedAsync(op, scope, current, lines, zeroFills, utcNow.UtcDateTime);
            await evaluator.RefreshLaterAsync(setting, lines, utcNow.UtcDateTime);
            await new StoreInventoryRecalculator(_db).RecalculateAsync(
                setting, stockDate, StoreInventoryReader.DistinctCodes(lines.Select(line => line.ProductCode)), utcNow.UtcDateTime);
            return StoreInventoryResult<StocktakeCountSummaryDto>.Ok(StocktakeReader.ToSummary(current, scope.Zone));
        });
    }

    public async Task<StoreInventoryResult<StocktakeCountSummaryDto>> VoidAsync(
        StoreInventoryOperator op, string countGuid, VoidStocktakeRequest request)
    {
        var utcNow = timeProvider.GetUtcNow();
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, utcNow, forCounting: true);
        if (scope == null)
        {
            return Fail(error!);
        }
        var reason = string.IsNullOrWhiteSpace(request.Reason) ? null : request.Reason.Trim();
        if (reason?.Length > MaxReasonLength)
        {
            return Fail(new StoreInventoryError(400, StoreInventoryErrorCodes.InvalidRequest, $"作废原因最多 {MaxReasonLength} 个字"));
        }
        return await StoreInventoryTransaction.RunAsync(_db, async () =>
        {
            if (!await StoreInventoryLock.TryAcquireCountAsync(_db, count!.CountGuid))
            {
                return Fail(StocktakeErrors.CountBusy);
            }
            var current = (await _reader.FindCountAsync(count.CountGuid))!;
            if (current.Status == StoreStockCountStatuses.Voided)
            {
                return StoreInventoryResult<StocktakeCountSummaryDto>.Ok(StocktakeReader.ToSummary(current, scope.Zone));
            }
            if (request.Status != null && StocktakeCodes.CountStatusValue(request.Status) != current.Status)
            {
                return Fail(new StoreInventoryError(
                    409, StoreInventoryErrorCodes.CountChanged, "这张盘点单刚刚被提交了，刷新看一下再决定要不要作废"));
            }
            StoreStockSetting? setting = null;
            if (current.Status == StoreStockCountStatuses.Submitted)
            {
                // 和提交同一个顺序：先拿分店锁再动行。反过来的话，一家店两张单同时作废会互相等死。
                (setting, var lockError) = await StoreInventoryTransaction.LockStoreAsync(_db, scope.StoreCode);
                if (setting == null)
                {
                    return Fail(lockError!);
                }
            }
            current.Status = StoreStockCountStatuses.Voided;
            current.VoidedAtUtc = current.UpdatedAtUtc = utcNow.UtcDateTime;
            current.VoidedByName = op.Name;
            current.VoidReason = reason;
            await _db.Updateable(current)
                .UpdateColumns(item => new { item.Status, item.VoidedAtUtc, item.VoidedByName, item.VoidReason, item.UpdatedAtUtc })
                .ExecuteCommandAsync();
            if (setting != null)
            {
                await RevertAsync(op, scope, current, setting, reason, utcNow.UtcDateTime);
            }
            return StoreInventoryResult<StocktakeCountSummaryDto>.Ok(StocktakeReader.ToSummary(current, scope.Zone));
        });
    }

    /// <summary>一张没提交的单现在的样子。</summary>
    /// <param name="Missing">上次在这个区域盘到、这次没盘到的（上次那一行）。</param>
    /// <param name="Removed">删掉的行：同一格要补「记 0」时接着用，一张单里一格只能有一行。</param>
    /// <param name="Version">单子的内容和缺的清单都没变，它就不变；其间又卖了几件不算变。</param>
    private sealed record Draft(
        List<StoreStockCountLine> Lines, List<StoreStockCountLine> Missing, List<StoreStockCountLine> Removed, string Version);

    private async Task<Draft> LoadDraftAsync(StoreStockCount count)
    {
        var all = await _reader.LoadLinesAsync(count.CountGuid, includeRemoved: true);
        var lines = all.Where(line => !line.IsRemoved).ToList();
        var removed = all.Where(line => line.IsRemoved).ToList();
        var counted = lines.Select(KeyOf).ToHashSet(StockSlotKey.Comparer);
        var missing = count.AreaGuid == null
            ? []
            : (await _reader.LoadExpectedAsync(count.StoreCode, count.AreaGuid)).Where(line => !counted.Contains(KeyOf(line))).ToList();
        var content = new StringBuilder();
        foreach (var line in lines.OrderBy(line => line.LineGuid, StringComparer.Ordinal))
        {
            content.Append(CultureInfo.InvariantCulture, $"{line.LineGuid}|{line.ShelfQuantity:0.##}|{line.BoxQuantity:0.##}|{line.CountedAtUtc.Ticks}\n");
        }
        foreach (var line in missing.OrderBy(line => line.LineGuid, StringComparer.Ordinal))
        {
            content.Append(CultureInfo.InvariantCulture, $"missing|{line.LineGuid}\n");
        }
        // 删掉的行也占着位置（一张单里一格只能有一行），核对之后才加上又删掉的，「记 0」要接着用它，不能再插一行。
        foreach (var line in removed.OrderBy(line => line.LineGuid, StringComparer.Ordinal))
        {
            content.Append(CultureInfo.InvariantCulture, $"removed|{line.LineGuid}\n");
        }
        return new Draft(lines, missing, removed, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(content.ToString()))));
    }

    /// <summary>选了「没货了，记 0」的，各补一行：货架 0 件，盘点时刻就是提交的这一刻；箱里有的照样算进去。</summary>
    private async Task<List<StoreStockCountLine>> BuildZeroFillsAsync(
        StoreInventoryOperator op,
        StoreInventoryScope scope,
        StoreStockCount count,
        IReadOnlyCollection<StoreStockCountLine> cleared,
        IReadOnlyCollection<StoreStockCountLine> removed,
        DateTime utcNow)
    {
        if (cleared.Count == 0)
        {
            return [];
        }
        var codes = StoreInventoryReader.DistinctCodes(cleared.Select(line => line.ProductCode));
        var products = await _products.LoadProductsAsync(codes);
        var cartons = await new StoreStockCartonReader(_db).LoadAsync(scope.StoreCode, codes);
        var removedBySlot = removed.ToDictionary(KeyOf, StockSlotKey.Comparer);
        return cleared
            .Select(last =>
            {
                var line = removedBySlot.GetValueOrDefault(KeyOf(last)) ?? new StoreStockCountLine
                {
                    LineGuid = UuidHelper.GenerateUuid7(),
                    CountGuid = count.CountGuid,
                    StoreCode = scope.StoreCode,
                    AreaGuid = count.AreaGuid,
                    ProductCode = last.ProductCode,
                    SetCodeId = last.SetCodeId,
                    CreatedAtUtc = utcNow,
                };
                var stored = products.GetValueOrDefault(last.ProductCode) is { } product
                    ? cartons.ForSlot(product, last.SetCodeId)
                    : default;
                line.ShelfQuantity = 0m;
                line.BoxQuantity = stored.Quantity;
                line.BoxCount = stored.CartonCount;
                line.CountedAtUtc = utcNow;
                line.CountedAt = scope.ToLocal(utcNow);
                line.CountedByName = op.Name;
                line.IsZeroFill = true;
                line.IsRemoved = false;
                return line;
            })
            .ToList();
    }

    private async Task SaveSubmittedAsync(
        StoreInventoryOperator op,
        StoreInventoryScope scope,
        StoreStockCount count,
        IReadOnlyList<StoreStockCountLine> lines,
        IReadOnlyCollection<StoreStockCountLine> zeroFills,
        DateTime utcNow)
    {
        // 「记 0」的行里，接着用删掉那一行的已经在库里（录入记录不为空），其余是新的。
        var inserts = zeroFills.Where(line => line.EntriesJson == null).ToList();
        foreach (var line in lines)
        {
            line.IsEffective = true;
            line.UpdatedAtUtc = utcNow;
        }
        foreach (var chunk in inserts.Chunk(RowsPerWrite))
        {
            await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
        }
        foreach (var chunk in lines.Except(inserts).Chunk(RowsPerWrite))
        {
            await _db.Updateable(chunk.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .IgnoreColumns(line => new { line.EntriesJson, line.CreatedAtUtc })
                .ExecuteCommandAsync();
        }

        StocktakeEvaluator.Summarize(count, lines);
        count.Status = StoreStockCountStatuses.Submitted;
        count.SubmittedAtUtc = count.UpdatedAtUtc = utcNow;
        count.SubmittedAt = scope.ToLocal(utcNow);
        count.SubmittedByName = op.Name;
        await _db.Updateable(count).ExecuteCommandAsync();
        if (count.AreaGuid is { } areaGuid)
        {
            await SetAreaLastCountAsync(areaGuid, count);
        }

        // 流水里每个商品一行「盘点 −4」。只给人看：算库存时从盘点行重新推，不加这几条。
        var batchGuid = UuidHelper.GenerateUuid7();
        await StoreStockMovementWriter.InsertAsync(_db, lines
            .Select(line => new StoreStockMovement
            {
                MovementGuid = UuidHelper.GenerateUuid7(),
                BatchGuid = batchGuid,
                StoreCode = line.StoreCode,
                ProductCode = line.ProductCode,
                SetCodeId = line.SetCodeId,
                MovementType = StoreStockMovementTypes.CountAdjustment,
                Quantity = StocktakeEvaluator.MovementQuantity(line),
                OccurredAtUtc = line.CountedAtUtc,
                EffectiveAt = line.CountedAt,
                SourceGuid = count.CountGuid,
                SourceLineGuid = line.LineGuid,
                SourceNo = count.AreaName,
                Method = StoreStockReceiveMethods.Manual,
                OperatorUserGuid = op.UserGuid,
                OperatorName = op.Name,
            })
            .ToList());
    }

    /// <summary>撤回一张提交过的单：行不再生效，流水补反向的，区域的「上次盘点」退回再上一次。</summary>
    private async Task RevertAsync(
        StoreInventoryOperator op,
        StoreInventoryScope scope,
        StoreStockCount count,
        StoreStockSetting setting,
        string? reason,
        DateTime utcNow)
    {
        // 下面按单号、按区域找的，条件里都带上分店：只在自己店那一段里找，不去碰别的店正在写的行。
        var (guid, storeCode) = (count.CountGuid, scope.StoreCode);
        var lines = await _db.Queryable<StoreStockCountLine>()
            .Where(line => line.StoreCode == storeCode && line.CountGuid == guid && line.IsEffective)
            .Select(line => new StoreStockCountLine
            {
                LineGuid = line.LineGuid,
                ProductCode = line.ProductCode,
                SetCodeId = line.SetCodeId,
                CountedAt = line.CountedAt,
                UpdatedAtUtc = utcNow,
            })
            .ToListAsync();
        foreach (var chunk in lines.Chunk(RowsPerWrite))
        {
            // 这几个对象的 IsEffective 本来就是 false。
            await _db.Updateable(chunk.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .UpdateColumns(line => new { line.IsEffective, line.UpdatedAtUtc })
                .ExecuteCommandAsync();
        }
        var movements = await _db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == storeCode
                && movement.SourceGuid == guid
                && movement.MovementType == StoreStockMovementTypes.CountAdjustment
                && !movement.IsReversal
                && !movement.IsReversed)
            .ToListAsync();
        await StoreStockMovementWriter.ReverseAsync(
            _db, movements, StoreStockUndoReasons.Other, reason, op, utcNow, scope.ToLocal(utcNow));
        if (count.AreaGuid is { } areaGuid)
        {
            await SetAreaLastCountAsync(areaGuid, await _db.Queryable<StoreStockCount>()
                .Where(item => item.StoreCode == storeCode && item.AreaGuid == areaGuid && item.Status == StoreStockCountStatuses.Submitted)
                .OrderByDescending(item => item.SubmittedAt)
                .FirstAsync());
        }
        if (setting.StockDate is { } stockDate)
        {
            await new StocktakeEvaluator(_db, _reader).RefreshLaterAsync(setting, lines, utcNow);
            await new StoreInventoryRecalculator(_db).RecalculateAsync(
                setting, stockDate, StoreInventoryReader.DistinctCodes(lines.Select(line => line.ProductCode)), utcNow);
        }
    }

    /// <summary>
    /// 有没提交的单，区域就不能停用、不能删；只有一个人点「停用」的同时另一个人点「开始盘点」才会漏过去。
    /// 那样的单提交了，它的数会一直被别的区域带上，所以到这里再看一眼。
    /// </summary>
    private async Task<bool> IsAreaActiveAsync(string? areaGuid) =>
        areaGuid == null || await _db.Queryable<StoreStockArea>().Where(area => area.AreaGuid == areaGuid && area.IsActive).AnyAsync();

    private Task SetAreaLastCountAsync(string areaGuid, StoreStockCount? count)
    {
        var (at, guid) = (count?.SubmittedAt, count?.CountGuid);
        return _db.Updateable<StoreStockArea>()
            .SetColumns(area => area.LastCountedAt == at)
            .SetColumns(area => area.LastCountGuid == guid)
            .Where(area => area.AreaGuid == areaGuid)
            .ExecuteCommandAsync();
    }

    /// <summary>已经提交过的再提交一次（连点、超时重试），返回同样的结果；作废了的不行。</summary>
    private static StoreInventoryResult<StocktakeCountSummaryDto> AfterClosed(StoreStockCount count, TimeZoneInfo zone) =>
        count.Status == StoreStockCountStatuses.Submitted
            ? StoreInventoryResult<StocktakeCountSummaryDto>.Ok(StocktakeReader.ToSummary(count, zone))
            : Fail(StocktakeErrors.NotOpen(count.Status));

    private static string KeyOf(StoreStockCountLine line) => StockSlotKey.Of(line.ProductCode, line.SetCodeId);

    private static StoreInventoryResult<StocktakeCountSummaryDto> Fail(StoreInventoryError error) =>
        StoreInventoryResult<StocktakeCountSummaryDto>.Fail(error);

    private static readonly StoreInventoryError AreaClosed =
        new(409, StoreInventoryErrorCodes.AreaNotFound, "这个区域已经停用或删除了：重新启用它再提交，或者作废这张单");

    private static readonly StoreInventoryError CountChanged =
        new(409, StoreInventoryErrorCodes.CountChanged, "核对之后这张单又有改动，请重新核对一遍再提交");
}
