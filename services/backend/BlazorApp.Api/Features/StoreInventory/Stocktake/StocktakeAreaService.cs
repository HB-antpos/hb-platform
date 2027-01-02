using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>盘点首页，盘点区域的增删改，「差得多」的门槛。</summary>
public interface IStocktakeAreaService
{
    Task<StoreInventoryResult<StocktakeOverviewDto>> GetOverviewAsync(StoreInventoryOperator op, string? storeCode);

    Task<StoreInventoryResult<StocktakeAreaDto>> CreateAsync(StoreInventoryOperator op, SaveStocktakeAreaRequest request);

    /// <summary>改名、停用、重新启用。</summary>
    Task<StoreInventoryResult<StocktakeAreaDto>> UpdateAsync(StoreInventoryOperator op, string areaGuid, SaveStocktakeAreaRequest request);

    /// <summary>从来没开过盘点单的直接删掉；盘过的改成停用，旧盘点单还要看得到它。</summary>
    Task<StoreInventoryResult<StocktakeAreaRemovedDto>> RemoveAsync(StoreInventoryOperator op, string areaGuid);

    Task<StoreInventoryResult<IReadOnlyList<StocktakeAreaDto>>> SortAsync(StoreInventoryOperator op, SortStocktakeAreasRequest request);

    Task<StoreInventoryResult<StocktakeThresholdsDto>> GetThresholdsAsync(StoreInventoryOperator op, string? storeCode);

    Task<StoreInventoryResult<StocktakeThresholdsDto>> SaveThresholdsAsync(StoreInventoryOperator op, SaveStocktakeThresholdsRequest request);
}

/// <param name="Deleted">true = 删掉了；false = 盘过，改成了停用。</param>
public sealed record StocktakeAreaRemovedDto(bool Deleted);

internal sealed class StocktakeAreaService(SqlSugarContext context, TimeProvider timeProvider) : IStocktakeAreaService
{
    /// <summary>隔了多少天没盘要提醒。</summary>
    private const int OverdueDays = 14;
    private const int MaxNameLength = 50;
    private const decimal MaxThreshold = 100_000m;

    private readonly ISqlSugarClient _db = context.Db;

    public async Task<StoreInventoryResult<StocktakeOverviewDto>> GetOverviewAsync(StoreInventoryOperator op, string? storeCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeOverviewDto>.Fail(error!);
        }
        var code = scope.StoreCode;
        var today = scope.LocalNow.Date;
        var monthStart = new DateTime(today.Year, today.Month, 1);
        var areas = await LoadAreasAsync(code, today);
        var active = areas.Where(area => area.IsActive).ToList();
        var submitted = await _db.Queryable<StoreStockCount>()
            .Where(count => count.StoreCode == code && count.Status == StoreStockCountStatuses.Submitted && count.SubmittedAt >= monthStart)
            .Select(count => new { count.OverQuantity, count.ShortQuantity })
            .ToListAsync();
        var products = scope.StockDate == null
            ? []
            : await _db.Queryable<StoreStock>()
                .Where(stock => stock.StoreCode == code && stock.IsActive)
                .GroupBy(stock => stock.ProductCode)
                .Select(stock => new { stock.ProductCode, LastCountedAt = SqlFunc.AggregateMax(stock.LastCountedAt) })
                .ToListAsync();
        var userGuid = op.UserGuid;
        var openProductCount = await _db.Queryable<StoreStockCount>()
            .Where(count => count.StoreCode == code && count.Status == StoreStockCountStatuses.InProgress
                && count.AreaGuid == null && count.CounterUserGuid == userGuid)
            .OrderByDescending(count => count.StartedAtUtc)
            .FirstAsync();
        var stored = await new StoreStockCartonReader(_db).SummarizeAsync(code);
        return StoreInventoryResult<StocktakeOverviewDto>.Ok(new StocktakeOverviewDto
        {
            StoreCode = code,
            StoreName = scope.Store.StoreName,
            Today = DateOnly.FromDateTime(today),
            StockDate = scope.StockDate is { } stockDate ? DateOnly.FromDateTime(stockDate) : null,
            CanCount = scope.Store.CanCount,
            CanEditAreas = CanEdit(op, scope.Store),
            CanEditThresholds = op.CanManage,
            Areas = areas,
            AreaCount = active.Count,
            CountedAreaCountThisMonth = active.Count(area => area.LastCountedAt >= monthStart),
            OverdueAreaCount = active.Count(area => area.DaysSinceCounted > OverdueDays),
            NeverCountedAreaCount = active.Count(area => area.LastCountedAt == null),
            ProductCount = products.Count,
            CountedProductCount = products.Count(product => product.LastCountedAt != null),
            OverQuantityThisMonth = submitted.Sum(count => count.OverQuantity),
            ShortQuantityThisMonth = submitted.Sum(count => count.ShortQuantity),
            StoredCartonCount = stored.CartonCount,
            StoredCartonQuantity = stored.Quantity,
            PendingUnclaimedCount = await _db.Queryable<StoreStockCountUnclaimed>()
                .Where(item => item.StoreCode == code && item.Status == StoreStockUnclaimedStatuses.Pending)
                .CountAsync(),
            UntrackedProductCount = scope.StockDate == null ? 0 : scope.Setting.UntrackedProductCount,
            OpenProductCount = openProductCount == null ? null : ToOpenCount(openProductCount),
        });
    }

    public async Task<StoreInventoryResult<StocktakeAreaDto>> CreateAsync(StoreInventoryOperator op, SaveStocktakeAreaRequest request)
    {
        var (scope, error) = await ResolveForEditAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeAreaDto>.Fail(error!);
        }
        var code = scope.StoreCode;
        var name = request.Name?.Trim() ?? string.Empty;
        if (await ValidateNameAsync(code, name, null) is { } invalid)
        {
            return StoreInventoryResult<StocktakeAreaDto>.Fail(invalid);
        }
        var now = timeProvider.GetUtcNow().UtcDateTime;
        var area = new StoreStockArea
        {
            AreaGuid = UuidHelper.GenerateUuid7(),
            StoreCode = code,
            Name = name,
            SortOrder = await NextSortOrderAsync(code),
            IsActive = true,
            CreatedAtUtc = now,
            UpdatedAtUtc = now,
            UpdatedByName = op.Name,
        };
        try
        {
            await _db.Insertable(area).ExecuteCommandAsync();
        }
        catch (Exception exception) when (SqlErrorClassifier.IsUniqueViolation(exception))
        {
            return StoreInventoryResult<StocktakeAreaDto>.Fail(NameExists);
        }
        return await GetAreaAsync(scope, area.AreaGuid);
    }

    public async Task<StoreInventoryResult<StocktakeAreaDto>> UpdateAsync(
        StoreInventoryOperator op, string areaGuid, SaveStocktakeAreaRequest request)
    {
        var (scope, area, error) = await ResolveAreaAsync(op, areaGuid);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeAreaDto>.Fail(error!);
        }
        if (request.Name != null)
        {
            var name = request.Name.Trim();
            if (await ValidateNameAsync(scope.StoreCode, name, area!.AreaGuid) is { } invalid)
            {
                return StoreInventoryResult<StocktakeAreaDto>.Fail(invalid);
            }
            area.Name = name;
        }
        var isActive = request.IsActive == area!.IsActive ? null : request.IsActive;
        if (isActive == false && await HasOpenCountAsync(area.AreaGuid))
        {
            return StoreInventoryResult<StocktakeAreaDto>.Fail(AreaInUse);
        }
        return await SaveAsync(op, scope, area, renamed: request.Name != null, isActive) is { } failed
            ? StoreInventoryResult<StocktakeAreaDto>.Fail(failed)
            : await GetAreaAsync(scope, area.AreaGuid);
    }

    public async Task<StoreInventoryResult<StocktakeAreaRemovedDto>> RemoveAsync(StoreInventoryOperator op, string areaGuid)
    {
        var (scope, area, error) = await ResolveAreaAsync(op, areaGuid);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeAreaRemovedDto>.Fail(error!);
        }
        var guid = area!.AreaGuid;
        if (await HasOpenCountAsync(guid))
        {
            return StoreInventoryResult<StocktakeAreaRemovedDto>.Fail(AreaInUse);
        }
        // 没开过盘点单的才真删。条件写进语句里：刚查完就有人在这个区域开始盘点的，删不掉，改走停用。
        var deleted = await _db.Deleteable<StoreStockArea>()
            .Where(item => item.AreaGuid == guid
                && !SqlFunc.Subqueryable<StoreStockCount>().Where(count => count.AreaGuid == guid).Any())
            .ExecuteCommandAsync();
        if (deleted > 0)
        {
            return StoreInventoryResult<StocktakeAreaRemovedDto>.Ok(new StocktakeAreaRemovedDto(true));
        }
        return area.IsActive && await SaveAsync(op, scope, area, renamed: false, isActive: false) is { } failed
            ? StoreInventoryResult<StocktakeAreaRemovedDto>.Fail(failed)
            : StoreInventoryResult<StocktakeAreaRemovedDto>.Ok(new StocktakeAreaRemovedDto(false));
    }

    public async Task<StoreInventoryResult<IReadOnlyList<StocktakeAreaDto>>> SortAsync(StoreInventoryOperator op, SortStocktakeAreasRequest request)
    {
        var (scope, error) = await ResolveForEditAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<IReadOnlyList<StocktakeAreaDto>>.Fail(error!);
        }
        var code = scope.StoreCode;
        var order = StoreInventoryReader.DistinctCodes(request.AreaGuids ?? []);
        var areas = await _db.Queryable<StoreStockArea>().Where(area => area.StoreCode == code).ToListAsync();
        var sorted = areas
            .OrderBy(area => order.FindIndex(guid => string.Equals(guid, area.AreaGuid, StringComparison.OrdinalIgnoreCase)) is var index and >= 0
                ? index
                : int.MaxValue)
            .ThenBy(area => area.SortOrder)
            .ThenBy(area => area.Name, StringComparer.OrdinalIgnoreCase)
            .ToList();
        for (var index = 0; index < sorted.Count; index++)
        {
            sorted[index].SortOrder = index + 1;
        }
        if (sorted.Count > 0)
        {
            await _db.Updateable(sorted).UpdateColumns(area => new { area.SortOrder }).ExecuteCommandAsync();
        }
        return StoreInventoryResult<IReadOnlyList<StocktakeAreaDto>>.Ok(await LoadAreasAsync(code, scope.LocalNow.Date));
    }

    public async Task<StoreInventoryResult<StocktakeThresholdsDto>> GetThresholdsAsync(StoreInventoryOperator op, string? storeCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        return scope == null
            ? StoreInventoryResult<StocktakeThresholdsDto>.Fail(error!)
            : StoreInventoryResult<StocktakeThresholdsDto>.Ok(await LoadThresholdsAsync(_db, scope.StoreCode));
    }

    public async Task<StoreInventoryResult<StocktakeThresholdsDto>> SaveThresholdsAsync(
        StoreInventoryOperator op, SaveStocktakeThresholdsRequest request)
    {
        if (!op.CanManage)
        {
            return StoreInventoryResult<StocktakeThresholdsDto>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能改盘点设置");
        }
        var (scope, error) = await ResolveAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeThresholdsDto>.Fail(error!);
        }
        if (request.LargeQuantity is <= 0m or > MaxThreshold || request.LargeAmount is <= 0m or > MaxThreshold)
        {
            return StoreInventoryResult<StocktakeThresholdsDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "门槛要大于 0");
        }
        var code = scope.StoreCode;
        var (quantity, amount) = (request.LargeQuantity, request.LargeAmount);
        await _db.Updateable<StoreStockCountThreshold>()
            .SetColumns(setting => setting.CountLargeQuantity == quantity)
            .SetColumns(setting => setting.CountLargeAmount == amount)
            .Where(setting => setting.StoreCode == code)
            .ExecuteCommandAsync();
        return StoreInventoryResult<StocktakeThresholdsDto>.Ok(await LoadThresholdsAsync(_db, code));
    }

    /// <summary>这家店「差得多」的门槛；没改过的用默认值。</summary>
    internal static async Task<StocktakeThresholdsDto> LoadThresholdsAsync(ISqlSugarClient db, string storeCode)
    {
        var saved = await db.Queryable<StoreStockCountThreshold>().FirstAsync(setting => setting.StoreCode == storeCode);
        return new StocktakeThresholdsDto(
            storeCode,
            saved?.CountLargeQuantity ?? StoreStockCountDefaults.LargeQuantity,
            saved?.CountLargeAmount ?? StoreStockCountDefaults.LargeAmount,
            saved?.CountLargeQuantity == null && saved?.CountLargeAmount == null);
    }

    /// <summary>改名、停用、启用写在一个事务里。停用和启用要动盘点行，先拿分店锁，和提交、作废、重算排队。</summary>
    /// <param name="isActive">要停用还是启用；空 = 不改。</param>
    private async Task<StoreInventoryError?> SaveAsync(
        StoreInventoryOperator op, StoreInventoryScope scope, StoreStockArea area, bool renamed, bool? isActive)
    {
        area.UpdatedAtUtc = timeProvider.GetUtcNow().UtcDateTime;
        area.UpdatedByName = op.Name;
        try
        {
            var saved = await StoreInventoryTransaction.RunAsync(_db, async () =>
            {
                if (isActive is { } active)
                {
                    var (setting, lockError) = await StoreInventoryTransaction.LockStoreAsync(_db, scope.StoreCode);
                    if (setting == null)
                    {
                        return StoreInventoryResult<bool>.Fail(lockError!);
                    }
                    await SwitchAsync(scope, area.AreaGuid, active);
                }
                // 手上这份是拿锁之前读的，别人可能刚改过：改名的才写名字；启用状态只在 SwitchAsync 里写。
                string[] columns = [nameof(StoreStockArea.UpdatedAtUtc), nameof(StoreStockArea.UpdatedByName)];
                await _db.Updateable(area)
                    .UpdateColumns(renamed ? [nameof(StoreStockArea.Name), .. columns] : columns)
                    .ExecuteCommandAsync();
                return StoreInventoryResult<bool>.Ok(true);
            });
            return saved.Success ? null : new StoreInventoryError(saved.StatusCode, saved.ErrorCode!, saved.Message!);
        }
        catch (Exception exception) when (SqlErrorClassifier.IsUniqueViolation(exception))
        {
            return NameExists;
        }
    }

    /// <summary>
    /// 停用：把时刻记在这个区域已有的盘点行上，以后再盘别处就不再带上它们，见 <see cref="StoreStockCountLine.AreaClosedAt"/>。
    /// 重新启用：停用期间没盘过别处的当成没停用过；盘过的，旧的那几行仍旧不作数，要重新盘。
    /// </summary>
    private async Task SwitchAsync(StoreInventoryScope scope, string areaGuid, bool isActive)
    {
        // 拿到分店锁之后重读：「停用」连点了两次的，第二次不能把停用时刻改晚，不然重新启用时和盘点行上记的对不上。
        var area = await _db.Queryable<StoreStockArea>().FirstAsync(item => item.AreaGuid == areaGuid);
        if (area == null || area.IsActive == isActive)
        {
            return;
        }
        var code = scope.StoreCode;
        if (!isActive)
        {
            DateTime? now = scope.LocalNow;
            area.DeactivatedAt = now;
            await _db.Updateable<StoreStockCountLine>()
                .SetColumns(line => line.AreaClosedAt == now)
                .Where(line => line.StoreCode == code && line.AreaGuid == areaGuid && line.AreaClosedAt == null)
                .ExecuteCommandAsync();
        }
        else if (area.DeactivatedAt is { } closedAt
            && !await _db.Queryable<StoreStockCountLine>()
                .Where(line => line.StoreCode == code && line.IsEffective && line.CountedAt >= closedAt)
                .AnyAsync())
        {
            DateTime? open = null;
            area.DeactivatedAt = null;
            await _db.Updateable<StoreStockCountLine>()
                .SetColumns(line => line.AreaClosedAt == open)
                .Where(line => line.StoreCode == code && line.AreaGuid == areaGuid && line.AreaClosedAt >= closedAt)
                .ExecuteCommandAsync();
        }
        area.IsActive = isActive;
        await _db.Updateable(area).UpdateColumns(item => new { item.IsActive, item.DeactivatedAt }).ExecuteCommandAsync();
    }

    private async Task<StoreInventoryError?> ValidateNameAsync(string storeCode, string name, string? exceptGuid)
    {
        if (name.Length is 0 or > MaxNameLength)
        {
            return new StoreInventoryError(400, StoreInventoryErrorCodes.InvalidRequest, $"区域名称要填，最多 {MaxNameLength} 个字");
        }
        var exists = await _db.Queryable<StoreStockArea>()
            .Where(area => area.StoreCode == storeCode && area.Name == name)
            .WhereIF(exceptGuid != null, area => area.AreaGuid != exceptGuid)
            .AnyAsync();
        return exists ? NameExists : null;
    }

    private async Task<int> NextSortOrderAsync(string storeCode) =>
        (await _db.Queryable<StoreStockArea>()
            .Where(area => area.StoreCode == storeCode)
            .OrderByDescending(area => area.SortOrder)
            .Select(area => (int?)area.SortOrder)
            .FirstAsync() ?? 0) + 1;

    private Task<bool> HasOpenCountAsync(string areaGuid) =>
        _db.Queryable<StoreStockCount>()
            .Where(count => count.AreaGuid == areaGuid && count.Status == StoreStockCountStatuses.InProgress)
            .AnyAsync();

    private async Task<StoreInventoryResult<StocktakeAreaDto>> GetAreaAsync(StoreInventoryScope scope, string areaGuid) =>
        StoreInventoryResult<StocktakeAreaDto>.Ok(
            (await LoadAreasAsync(scope.StoreCode, scope.LocalNow.Date)).Single(area => area.AreaGuid == areaGuid));

    private async Task<IReadOnlyList<StocktakeAreaDto>> LoadAreasAsync(string storeCode, DateTime today)
    {
        var areas = await _db.Queryable<StoreStockArea>().Where(area => area.StoreCode == storeCode).ToListAsync();
        if (areas.Count == 0)
        {
            return [];
        }
        var lastGuids = areas.Where(area => area.LastCountGuid != null).Select(area => area.LastCountGuid!).ToList();
        var counts = await _db.Queryable<StoreStockCount>()
            .Where(count => count.StoreCode == storeCode && count.AreaGuid != null
                && (count.Status == StoreStockCountStatuses.InProgress || lastGuids.Contains(count.CountGuid)))
            .ToListAsync();
        var byGuid = counts.ToDictionary(count => count.CountGuid, StringComparer.OrdinalIgnoreCase);
        var open = counts
            .Where(count => count.Status == StoreStockCountStatuses.InProgress)
            .ToDictionary(count => count.AreaGuid!, StringComparer.OrdinalIgnoreCase);
        return areas
            .OrderByDescending(area => area.IsActive)
            .ThenBy(area => area.SortOrder)
            .ThenBy(area => area.Name, StringComparer.OrdinalIgnoreCase)
            .Select(area => new StocktakeAreaDto
            {
                AreaGuid = area.AreaGuid,
                Name = area.Name,
                SortOrder = area.SortOrder,
                IsActive = area.IsActive,
                LastCountedAt = area.LastCountedAt,
                LastLineCount = area.LastCountGuid == null ? null : byGuid.GetValueOrDefault(area.LastCountGuid)?.LineCount,
                DaysSinceCounted = area.LastCountedAt is { } at ? Math.Max(0, (today - at.Date).Days) : null,
                OpenCount = open.GetValueOrDefault(area.AreaGuid) is { } count ? ToOpenCount(count) : null,
            })
            .ToList();
    }

    private static StocktakeOpenCountDto ToOpenCount(StoreStockCount count) =>
        new(count.CountGuid, count.StartedAt, count.CounterName, count.LineCount);

    private Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveAsync(StoreInventoryOperator op, string? storeCode) =>
        StoreInventoryScope.ResolveAsync(_db, op, storeCode, timeProvider.GetUtcNow());

    private async Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveForEditAsync(StoreInventoryOperator op, string? storeCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        return scope == null || CanEdit(op, scope.Store)
            ? (scope, error)
            : (null, new StoreInventoryError(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能改这家店的盘点区域"));
    }

    private async Task<(StoreInventoryScope? Scope, StoreStockArea? Area, StoreInventoryError? Error)> ResolveAreaAsync(
        StoreInventoryOperator op, string areaGuid)
    {
        // 别的店的区域和不存在的区域回同一句。
        if (await _db.Queryable<StoreStockArea>().FirstAsync(area => area.AreaGuid == areaGuid) is not { } found
            || op.Find(found.StoreCode) == null)
        {
            return (null, null, new StoreInventoryError(404, StoreInventoryErrorCodes.AreaNotFound, "区域不存在，或不属于你的分店"));
        }
        var (scope, error) = await ResolveForEditAsync(op, found.StoreCode);
        return (scope, found, error);
    }

    /// <summary>每家店自己建区域：能盘点的人都能建；管理分店库存的人也能帮着建。</summary>
    private static bool CanEdit(StoreInventoryOperator op, StoreInventoryStore store) => store.CanCount || op.CanManage;

    private static readonly StoreInventoryError NameExists =
        new(409, StoreInventoryErrorCodes.AreaNameExists, "已经有叫这个名字的区域；停用了的重新启用就行");

    private static readonly StoreInventoryError AreaInUse =
        new(409, StoreInventoryErrorCodes.AreaInUse, "这个区域有一张没提交的盘点单，先提交或作废");
}
