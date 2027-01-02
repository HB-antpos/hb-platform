using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>盘点的前半段：开始、扫码认商品、录数量、不认识的码。这一段一律不返回系统里的库存（方案第 10 节第 9 条）。</summary>
public interface IStocktakeCountService
{
    /// <summary>开始盘一个区域；已经有没提交的就接着那张盘。不带区域 = 单品盘点，每个人各用各的单。</summary>
    Task<StoreInventoryResult<StocktakeCountDto>> StartAsync(StoreInventoryOperator op, StartStocktakeRequest request);

    Task<StoreInventoryResult<StocktakeCountDto>> GetAsync(StoreInventoryOperator op, string countGuid);

    Task<StoreInventoryResult<StocktakeLookupDto>> LookupAsync(StoreInventoryOperator op, string countGuid, string? code);

    Task<StoreInventoryResult<StocktakeSalesTodayDto>> GetSalesTodayAsync(
        StoreInventoryOperator op, string? storeCode, string? productCode, string? setCodeId);

    /// <summary>录数量。一条一个结果：断网攒下的一批里有认不出的，不影响其余的存上。</summary>
    Task<StoreInventoryResult<StocktakeEntriesResultDto>> SaveEntriesAsync(
        StoreInventoryOperator op, string countGuid, SaveStocktakeEntriesRequest request);

    Task<StoreInventoryResult<StocktakeUnclaimedDto>> AddUnclaimedAsync(
        StoreInventoryOperator op, string countGuid, CreateStocktakeUnclaimedRequest request);
}

internal sealed class StocktakeCountService(
    SqlSugarContext context,
    POSMSqlSugarContext posmContext,
    IStoreStockPhotoStore photos,
    TimeProvider timeProvider
) : IStocktakeCountService
{
    private const int MaxEntriesPerRequest = 100;
    private const int MaxIdLength = 50;
    private const int MaxCodeLength = 100;
    private const int MaxNoteLength = 300;
    private const decimal MaxQuantity = 100_000m;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StocktakeReader _reader = new(context.Db, photos);
    private readonly StoreInventoryReader _products = new(context.Db);
    private readonly StockCodeFinder _codes = new(context.Db);

    public async Task<StoreInventoryResult<StocktakeCountDto>> StartAsync(StoreInventoryOperator op, StartStocktakeRequest request)
    {
        var utcNow = timeProvider.GetUtcNow();
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, request.StoreCode, utcNow);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeCountDto>.Fail(error!);
        }
        if (!scope.Store.CanCount)
        {
            return StoreInventoryResult<StocktakeCountDto>.Fail(StocktakeErrors.NotAllowed);
        }
        var storeCode = scope.StoreCode;
        StoreStockArea? area = null;
        if (!string.IsNullOrWhiteSpace(request.AreaGuid))
        {
            var areaGuid = request.AreaGuid.Trim();
            area = await _db.Queryable<StoreStockArea>()
                .FirstAsync(item => item.AreaGuid == areaGuid && item.StoreCode == storeCode && item.IsActive);
            if (area == null)
            {
                return StoreInventoryResult<StocktakeCountDto>.Fail(
                    404, StoreInventoryErrorCodes.AreaNotFound, "这个区域不存在，或者已经停用");
            }
        }

        if (await FindOpenAsync(storeCode, area?.AreaGuid, op.UserGuid) is not { } count)
        {
            count = new StoreStockCount
            {
                CountGuid = UuidHelper.GenerateUuid7(),
                StoreCode = storeCode,
                AreaGuid = area?.AreaGuid,
                AreaName = area?.Name,
                Status = StoreStockCountStatuses.InProgress,
                StartedAtUtc = utcNow.UtcDateTime,
                StartedAt = scope.LocalNow,
                CounterUserGuid = op.UserGuid,
                CounterName = op.Name,
                UpdatedAtUtc = utcNow.UtcDateTime,
            };
            try
            {
                await _db.Insertable(count).ExecuteCommandAsync();
            }
            catch (Exception exception) when (SqlErrorClassifier.IsUniqueViolation(exception))
            {
                // 两个人同时点了同一个区域的「开始」，或一个人连点了两次单品盘点：
                // 库里每个区域、每个人的单品盘点都只许有一张没提交的，后到的接着先到的那张盘。
                count = await FindOpenAsync(storeCode, area?.AreaGuid, op.UserGuid);
                if (count == null)
                {
                    return StoreInventoryResult<StocktakeCountDto>.Fail(StocktakeErrors.CountBusy);
                }
            }
        }
        return StoreInventoryResult<StocktakeCountDto>.Ok(await _reader.BuildCountAsync(op, count, scope.Zone));
    }

    public async Task<StoreInventoryResult<StocktakeCountDto>> GetAsync(StoreInventoryOperator op, string countGuid)
    {
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, timeProvider.GetUtcNow(), forCounting: false);
        return scope == null
            ? StoreInventoryResult<StocktakeCountDto>.Fail(error!)
            : StoreInventoryResult<StocktakeCountDto>.Ok(await _reader.BuildCountAsync(op, count!, scope.Zone));
    }

    public async Task<StoreInventoryResult<StocktakeLookupDto>> LookupAsync(StoreInventoryOperator op, string countGuid, string? code)
    {
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, timeProvider.GetUtcNow(), forCounting: true);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeLookupDto>.Fail(error!);
        }
        if (string.IsNullOrWhiteSpace(code))
        {
            return StoreInventoryResult<StocktakeLookupDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请扫码，或输入货号、条码");
        }
        var target = Resolve(await _codes.FindAsync(scope.StoreCode, code));
        if (target.Product == null)
        {
            return StoreInventoryResult<StocktakeLookupDto>.Ok(new StocktakeLookupDto
            {
                Status = target.Status,
                Candidates = await _reader.BuildProductsAsync(scope.StoreCode, target.Candidates),
            });
        }
        var lines = await _reader.LoadLinesAsync(count!.CountGuid, productCodes: [target.Product.ProductCode]);
        return StoreInventoryResult<StocktakeLookupDto>.Ok(new StocktakeLookupDto
        {
            Status = target.Status,
            Product = (await _reader.BuildProductsAsync(scope.StoreCode, [target.Product])).Single(),
            SetCodeId = target.SetCodeId,
            IsCaseCode = target.IsCaseCode,
            Lines = lines.Select(line => StocktakeReader.ToLine(line, target.Product, isOpen: true, canSeeCost: false)).ToList(),
        });
    }

    public async Task<StoreInventoryResult<StocktakeSalesTodayDto>> GetSalesTodayAsync(
        StoreInventoryOperator op, string? storeCode, string? productCode, string? setCodeId)
    {
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, storeCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeSalesTodayDto>.Fail(error!);
        }
        if (string.IsNullOrWhiteSpace(productCode))
        {
            return StoreInventoryResult<StocktakeSalesTodayDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请选择商品");
        }
        var (quantity, lastSoldAt) = await new StockCountSales(_db, posmContext.Db)
            .ReadDayAsync(scope.StoreCode, scope.LocalNow, productCode.Trim(), setCodeId?.Trim() ?? string.Empty);
        return StoreInventoryResult<StocktakeSalesTodayDto>.Ok(new StocktakeSalesTodayDto(quantity, lastSoldAt));
    }

    public async Task<StoreInventoryResult<StocktakeEntriesResultDto>> SaveEntriesAsync(
        StoreInventoryOperator op, string countGuid, SaveStocktakeEntriesRequest request)
    {
        var entries = request.Entries ?? [];
        if (entries.Count is 0 or > MaxEntriesPerRequest
            || entries.Any(entry => string.IsNullOrWhiteSpace(entry.EntryId) || entry.EntryId.Trim().Length > MaxIdLength
                || entry.DraftId is { Length: 0 or > MaxIdLength }))
        {
            return StoreInventoryResult<StocktakeEntriesResultDto>.Fail(
                400, StoreInventoryErrorCodes.InvalidRequest,
                $"一次要录 1 到 {MaxEntriesPerRequest} 条，每条要有录入编号，编号最长 {MaxIdLength} 个字符");
        }
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, timeProvider.GetUtcNow(), forCounting: true);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeEntriesResultDto>.Fail(error!);
        }

        // 认码只读主档，放在锁外面；锁里只做「读这几行、重放、写回」。
        var results = new StocktakeEntryResultDto[entries.Count];
        var accepted = new List<AcceptedEntry>();
        var products = await _products.LoadProductsAsync(entries.Select(entry => entry.ProductCode));
        var removable = await LoadRemovableAsync(count!.CountGuid, entries);
        for (var index = 0; index < entries.Count; index++)
        {
            var entry = entries[index];
            var entryId = entry.EntryId!.Trim();
            if (Validate(entry) is { } message)
            {
                results[index] = new StocktakeEntryResultDto { EntryId = entryId, Status = StocktakeCodes.Invalid, Message = message };
                continue;
            }
            if (IsRemove(entry)
                && removable.GetValueOrDefault(StockSlotKey.Of(entry.ProductCode?.Trim() ?? "", entry.SetCodeId?.Trim() ?? "")) is { } line)
            {
                accepted.Add(new AcceptedEntry(
                    index, entryId, entry, line.ProductCode, line.SetCodeId, products.GetValueOrDefault(line.ProductCode)));
                continue;
            }
            var target = string.IsNullOrWhiteSpace(entry.ProductCode)
                ? Resolve(await _codes.FindAsync(scope.StoreCode, entry.Code))
                : ResolveChosen(products.GetValueOrDefault(entry.ProductCode.Trim()), entry.SetCodeId?.Trim());
            if (target.Status == StocktakeCodes.Found)
            {
                accepted.Add(new AcceptedEntry(
                    index, entryId, entry, target.Product!.ProductCode, target.SetCodeId!, target.Product));
                continue;
            }
            results[index] = new StocktakeEntryResultDto
            {
                EntryId = entryId,
                Status = target.Status,
                Product = target.Product == null
                    ? null
                    : (await _reader.BuildProductsAsync(scope.StoreCode, [target.Product])).Single(),
                Candidates = await _reader.BuildProductsAsync(scope.StoreCode, target.Candidates),
            };
        }
        if (accepted.Count == 0)
        {
            return Ok(count);
        }

        var cartons = await new StoreStockCartonReader(_db)
            .LoadAsync(scope.StoreCode, accepted.Select(entry => entry.ProductCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList());
        var saved = await StoreInventoryTransaction.RunAsync(
            _db, () => ApplyAsync(op, scope, count.CountGuid, accepted, cartons, results));
        return saved.Success ? Ok(saved.Data!) : StoreInventoryResult<StocktakeEntriesResultDto>.Fail(ToError(saved));

        StoreInventoryResult<StocktakeEntriesResultDto> Ok(StoreStockCount current) =>
            StoreInventoryResult<StocktakeEntriesResultDto>.Ok(
                new StocktakeEntriesResultDto(StocktakeReader.ToSummary(current, scope.Zone), results));
    }

    public async Task<StoreInventoryResult<StocktakeUnclaimedDto>> AddUnclaimedAsync(
        StoreInventoryOperator op, string countGuid, CreateStocktakeUnclaimedRequest request)
    {
        var (scope, count, error) = await _reader.ResolveCountAsync(op, countGuid, timeProvider.GetUtcNow(), forCounting: true);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(error!);
        }
        var entryId = request.EntryId?.Trim() ?? string.Empty;
        var code = request.Code?.Trim() ?? string.Empty;
        var note = string.IsNullOrWhiteSpace(request.Note) ? null : request.Note.Trim();
        var photoKey = string.IsNullOrWhiteSpace(request.PhotoKey) ? null : request.PhotoKey.Trim();
        if (entryId.Length is 0 or > MaxIdLength
            || code.Length is 0 or > MaxCodeLength
            || note?.Length > MaxNoteLength
            || (request.Quantity is { } quantity && !IsQuantity(quantity))
            || (photoKey != null && !StoreStockPhotoKeys.BelongsTo(scope.StoreCode, photoKey)))
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "待认领的内容不正确");
        }
        if (await FindAsync() is { } existing)
        {
            return await OkAsync(existing);
        }
        // 已提交的单照样收：断网时拍的，联网补传上来时单子可能已经由别人提交了；它不影响库存。
        if (count!.Status == StoreStockCountStatuses.Voided)
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(StocktakeErrors.NotOpen(count.Status));
        }
        var item = new StoreStockCountUnclaimed
        {
            UnclaimedGuid = UuidHelper.GenerateUuid7(),
            CountGuid = count.CountGuid,
            StoreCode = scope.StoreCode,
            Code = code,
            Quantity = request.Quantity,
            PhotoKey = photoKey,
            Note = note,
            Status = StoreStockUnclaimedStatuses.Pending,
            EntryId = entryId,
            CreatedAtUtc = timeProvider.GetUtcNow().UtcDateTime,
            CreatedByName = op.Name,
        };
        try
        {
            await _db.Insertable(item).ExecuteCommandAsync();
        }
        catch (Exception exception) when (SqlErrorClassifier.IsUniqueViolation(exception))
        {
            item = await FindAsync() ?? item;
        }
        return await OkAsync(item);

        async Task<StoreStockCountUnclaimed?> FindAsync()
        {
            var guid = count!.CountGuid;
            // 只读提交了的，原因见 FindOpenAsync：别把正要退回的那条当成已经记下了。
            return await _db.Queryable<StoreStockCountUnclaimed>().With(SqlWith.Null)
                .FirstAsync(row => row.CountGuid == guid && row.EntryId == entryId);
        }

        async Task<StoreInventoryResult<StocktakeUnclaimedDto>> OkAsync(StoreStockCountUnclaimed row) =>
            StoreInventoryResult<StocktakeUnclaimedDto>.Ok((await _reader.BuildUnclaimedAsync([row], scope.Zone)).Single());
    }

    /// <summary>
    /// 要删的行，按行上存的编号取。商品盘到一半被删掉、改成套装或不再是套装的，照它现在的样子认就对不上原来那一行了，
    /// 而这种行不删掉整张单都提交不了。
    /// </summary>
    private async Task<Dictionary<string, StoreStockCountLine>> LoadRemovableAsync(
        string countGuid, IReadOnlyCollection<StocktakeEntryRequest> entries)
    {
        var codes = StoreInventoryReader.DistinctCodes(entries.Where(IsRemove).Select(entry => entry.ProductCode));
        return codes.Count == 0
            ? []
            : (await _reader.LoadLinesAsync(countGuid, includeRemoved: true, codes))
                .ToDictionary(line => StockSlotKey.Of(line.ProductCode, line.SetCodeId), StockSlotKey.Comparer);
    }

    private static bool IsRemove(StocktakeEntryRequest entry) =>
        string.Equals(entry.Mode?.Trim(), StoreStockCountEntryModes.Remove, StringComparison.OrdinalIgnoreCase);

    /// <summary>认出了商品、可以记进盘点单的一条录入。</summary>
    /// <param name="Product">只有删行时可能为空：商品已经被删掉了。</param>
    private sealed record AcceptedEntry(
        int Index, string EntryId, StocktakeEntryRequest Request, string ProductCode, string SetCodeId, StockProduct? Product);

    /// <summary>扫到的码或选中的商品，认成什么。</summary>
    private sealed record Target(string Status, StockProduct? Product = null, string? SetCodeId = null, bool IsCaseCode = false)
    {
        public IReadOnlyList<StockProduct> Candidates { get; init; } = [];
    }

    /// <summary>拿着这张单的锁，把录入并进各自的行。</summary>
    private async Task<StoreInventoryResult<StoreStockCount>> ApplyAsync(
        StoreInventoryOperator op,
        StoreInventoryScope scope,
        string countGuid,
        IReadOnlyList<AcceptedEntry> accepted,
        StoredCartons cartons,
        StocktakeEntryResultDto[] results)
    {
        if (!await StoreInventoryLock.TryAcquireCountAsync(_db, countGuid))
        {
            return StoreInventoryResult<StoreStockCount>.Fail(StocktakeErrors.CountBusy);
        }
        var count = (await _reader.FindCountAsync(countGuid))!;
        var lines = (await _reader.LoadLinesAsync(
                countGuid, includeRemoved: true, accepted.Select(entry => entry.ProductCode).Distinct().ToList()))
            .ToDictionary(line => StockSlotKey.Of(line.ProductCode, line.SetCodeId), StockSlotKey.Comparer);
        // 等锁的时候钟在走，锁到手再取现在几点。
        var utcNow = timeProvider.GetUtcNow().UtcDateTime;
        var inserts = new Dictionary<string, StoreStockCountLine>(StockSlotKey.Comparer);
        var updates = new Dictionary<string, StoreStockCountLine>(StockSlotKey.Comparer);
        foreach (var entry in accepted)
        {
            var key = StockSlotKey.Of(entry.ProductCode, entry.SetCodeId);
            var line = lines.GetValueOrDefault(key);
            var history = StocktakeEntryLog.Parse(line?.EntriesJson);
            if (StocktakeEntryLog.Contains(history, entry.EntryId))
            {
                results[entry.Index] = ToResult(entry, StocktakeCodes.Duplicate, line!);
                continue;
            }
            if (count.Status != StoreStockCountStatuses.InProgress)
            {
                results[entry.Index] = new StocktakeEntryResultDto
                {
                    EntryId = entry.EntryId,
                    Status = StocktakeCodes.Closed,
                    Message = StocktakeErrors.NotOpen(count.Status).Message,
                };
                continue;
            }
            if (line == null)
            {
                lines[key] = inserts[key] = line = new StoreStockCountLine
                {
                    LineGuid = UuidHelper.GenerateUuid7(),
                    CountGuid = countGuid,
                    StoreCode = scope.StoreCode,
                    AreaGuid = count.AreaGuid,
                    ProductCode = entry.ProductCode,
                    SetCodeId = entry.SetCodeId,
                    CreatedAtUtc = utcNow,
                };
            }
            else if (!inserts.ContainsKey(key))
            {
                updates[key] = line;
            }
            StocktakeEntryLog.Add(history, new StoreStockCountEntry(
                entry.EntryId,
                entry.Request.Mode!.Trim().ToLowerInvariant(),
                entry.Request.Quantity,
                entry.Request.BoxQuantity,
                EnteredAt(count, entry.Request.SecondsAgo, utcNow),
                op.Name,
                entry.Request.DraftId,
                entry.Request.Sequence));
            Rebuild(line, history, entry.Product, cartons, scope.Zone, utcNow);
            results[entry.Index] = ToResult(entry, StocktakeCodes.Saved, line);
        }

        if (inserts.Count > 0)
        {
            await _db.Insertable(inserts.Values.ToList()).ExecuteCommandAsync();
        }
        if (updates.Count > 0)
        {
            await _db.Updateable(updates.Values.ToList())
                .With(StoreInventoryTransaction.SeekOnly)
                .UpdateColumns(line => new
                {
                    line.ShelfQuantity,
                    line.BoxQuantity,
                    line.BoxCount,
                    line.CountedAt,
                    line.CountedAtUtc,
                    line.CountedByName,
                    line.EntriesJson,
                    line.IsRemoved,
                    line.UpdatedAtUtc,
                })
                .ExecuteCommandAsync();
        }
        if (inserts.Count + updates.Count > 0)
        {
            // 自己的行还锁着，这里再去扫别的单的行，几个人同时录就会互相等死。只拿单号找，用得上的索引就只有按单排的那个。
            count.LineCount = await _db.Queryable<StoreStockCountLine>()
                .With(StoreInventoryTransaction.SeekOnly)
                .Where(line => line.CountGuid == countGuid && !line.IsRemoved)
                .CountAsync();
            count.UpdatedAtUtc = utcNow;
            await _db.Updateable(count).UpdateColumns(item => new { item.LineCount, item.UpdatedAtUtc }).ExecuteCommandAsync();
        }
        return StoreInventoryResult<StoreStockCount>.Ok(count);

        static StocktakeEntryResultDto ToResult(AcceptedEntry entry, string status, StoreStockCountLine line) =>
            new()
            {
                EntryId = entry.EntryId,
                Status = status,
                Line = line.IsRemoved ? null : StocktakeReader.ToLine(line, entry.Product, isOpen: true, canSeeCost: false),
            };
    }

    /// <summary>按录入记录重新得出这一行：货架数量、盘点时刻、箱里几件。</summary>
    private static void Rebuild(
        StoreStockCountLine line,
        IReadOnlyList<StoreStockCountEntry> history,
        StockProduct? product,
        StoredCartons cartons,
        TimeZoneInfo zone,
        DateTime utcNow)
    {
        var replayed = StocktakeEntryLog.Replay(history);
        var stored = product == null ? default : cartons.ForSlot(product, line.SetCodeId);
        line.ShelfQuantity = replayed.ShelfQuantity;
        // 箱里的数按录这一行时的打包记录取：之后再封箱、发出去的，是盘点之后的事。人填过的以人填的为准。
        line.BoxQuantity = replayed.IsRemoved ? 0m : replayed.BoxQuantity ?? stored.Quantity;
        line.BoxCount = line.BoxQuantity == 0m ? 0 : stored.CartonCount;
        line.CountedAtUtc = replayed.CountedAtUtc;
        line.CountedAt = StoreInventoryTime.ToLocal(replayed.CountedAtUtc, zone);
        line.CountedByName = replayed.CountedByName ?? string.Empty;
        line.EntriesJson = StocktakeEntryLog.Serialize(history);
        line.IsRemoved = replayed.IsRemoved;
        line.UpdatedAtUtc = utcNow;
    }

    /// <summary>手机只报「多少秒之前录的」，由服务器的钟倒推；不会早于开始盘点，也不会晚于现在。</summary>
    private static DateTime EnteredAt(StoreStockCount count, int secondsAgo, DateTime utcNow)
    {
        var at = utcNow.AddSeconds(-Math.Max(0, secondsAgo));
        return at < count.StartedAtUtc ? DateTime.SpecifyKind(count.StartedAtUtc, DateTimeKind.Utc) : at;
    }

    private static Target Resolve(IReadOnlyList<StockCodeMatch> matches)
    {
        if (matches.Count == 0)
        {
            return new Target(StocktakeCodes.NotFound);
        }
        var tracked = matches.Where(match => !match.Product.IsOpenItem).ToList();
        return tracked switch
        {
            [] => new Target(StocktakeCodes.NotTracked),
            [var match] => match.SetCodeId == null
                ? new Target(StocktakeCodes.ChooseChild, match.Product, IsCaseCode: match.IsCaseCode)
                : new Target(StocktakeCodes.Found, match.Product, match.SetCodeId, match.IsCaseCode),
            _ => new Target(StocktakeCodes.ChooseProduct) { Candidates = tracked.Select(match => match.Product).ToList() },
        };
    }

    /// <summary>App 已经认出来的：商品编码，套装再加子项。</summary>
    private static Target ResolveChosen(StockProduct? product, string? setCodeId)
    {
        if (product == null)
        {
            return new Target(StocktakeCodes.NotFound);
        }
        if (product.IsOpenItem)
        {
            return new Target(StocktakeCodes.NotTracked);
        }
        // 不是套装的只有一格，带没带子项编号都记在那一格；套装没说是哪个子项、或者那个子项已经没了，由人重新选。
        var slot = product.IsSet
            ? product.SlotCodes.FirstOrDefault(code => string.Equals(code, setCodeId, StringComparison.OrdinalIgnoreCase))
            : string.Empty;
        return slot == null ? new Target(StocktakeCodes.ChooseChild, product) : new Target(StocktakeCodes.Found, product, slot);
    }

    private static string? Validate(StocktakeEntryRequest entry)
    {
        if (entry.Mode?.Trim().ToLowerInvariant()
            is not (StoreStockCountEntryModes.Add or StoreStockCountEntryModes.Set or StoreStockCountEntryModes.Remove))
        {
            return "录入方式不正确";
        }
        return IsQuantity(entry.Quantity) && (entry.BoxQuantity is not { } box || IsQuantity(box))
            ? null
            : $"数量要在 0 到 {MaxQuantity:0} 之间，最多两位小数";
    }

    private static bool IsQuantity(decimal quantity) =>
        quantity is >= 0m and <= MaxQuantity && decimal.Round(quantity, 2) == quantity;

    /// <summary>
    /// 已经开着的那一张。只读提交了的（查询默认带 NOLOCK，这里关掉）：几个人同时点「开始」时，
    /// 后到的那张正要因为重复被退回，读到它就会拿着一个不存在的单号去录。
    /// </summary>
    private async Task<StoreStockCount?> FindOpenAsync(string storeCode, string? areaGuid, string userGuid) =>
        await _db.Queryable<StoreStockCount>().With(SqlWith.Null)
            .Where(count => count.StoreCode == storeCode && count.Status == StoreStockCountStatuses.InProgress)
            .WhereIF(areaGuid != null, count => count.AreaGuid == areaGuid)
            .WhereIF(areaGuid == null, count => count.AreaGuid == null && count.CounterUserGuid == userGuid)
            .OrderByDescending(count => count.StartedAtUtc)
            .FirstAsync();

    private static StoreInventoryError ToError<T>(StoreInventoryResult<T> result) =>
        new(result.StatusCode, result.ErrorCode!, result.Message!);
}
