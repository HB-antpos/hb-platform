using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>盘点单列表，待认领的码。</summary>
public interface IStocktakeQueryService
{
    Task<StoreInventoryResult<StocktakeCountPageDto>> GetCountsAsync(StoreInventoryOperator op, StocktakeCountQuery query);

    Task<StoreInventoryResult<StocktakeUnclaimedPageDto>> GetUnclaimedAsync(StoreInventoryOperator op, StocktakeUnclaimedQuery query);

    /// <summary>认领到一个商品，或标成不用处理；处理过的可以再改。只是记下来，不改库存。</summary>
    Task<StoreInventoryResult<StocktakeUnclaimedDto>> ResolveUnclaimedAsync(
        StoreInventoryOperator op, string unclaimedGuid, ResolveStocktakeUnclaimedRequest request);
}

internal sealed class StocktakeQueryService(SqlSugarContext context, IStoreStockPhotoStore photos, TimeProvider timeProvider)
    : IStocktakeQueryService
{
    private const int MaxPageSize = 200;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StocktakeReader _reader = new(context.Db, photos);

    public async Task<StoreInventoryResult<StocktakeCountPageDto>> GetCountsAsync(StoreInventoryOperator op, StocktakeCountQuery query)
    {
        var status = StocktakeCodes.CountStatusValue(query.Status);
        if (status == null && !string.IsNullOrWhiteSpace(query.Status))
        {
            return StoreInventoryResult<StocktakeCountPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选条件不正确");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, query.StoreCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeCountPageDto>.Fail(error!);
        }
        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        var storeCode = scope.StoreCode;
        var areaGuid = string.IsNullOrWhiteSpace(query.AreaGuid) ? null : query.AreaGuid.Trim();
        var from = query.From?.ToDateTime(TimeOnly.MinValue);
        var until = query.To?.AddDays(1).ToDateTime(TimeOnly.MinValue);
        RefAsync<int> total = 0;
        var counts = await _db.Queryable<StoreStockCount>()
            .Where(count => count.StoreCode == storeCode)
            .WhereIF(areaGuid != null, count => count.AreaGuid == areaGuid)
            .WhereIF(status != null, count => count.Status == status)
            .WhereIF(from != null, count => count.StartedAt >= from)
            .WhereIF(until != null, count => count.StartedAt < until)
            .OrderByDescending(count => count.StartedAt)
            .OrderByDescending(count => count.CountGuid)
            .ToPageListAsync(page, pageSize, total);
        return StoreInventoryResult<StocktakeCountPageDto>.Ok(new StocktakeCountPageDto(
            counts.Select(count => StocktakeReader.ToSummary(count, scope.Zone)).ToList(), total.Value, page, pageSize));
    }

    public async Task<StoreInventoryResult<StocktakeUnclaimedPageDto>> GetUnclaimedAsync(
        StoreInventoryOperator op, StocktakeUnclaimedQuery query)
    {
        var status = StocktakeCodes.UnclaimedStatusValue(query.Status);
        if (status == null && !string.IsNullOrWhiteSpace(query.Status))
        {
            return StoreInventoryResult<StocktakeUnclaimedPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选条件不正确");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, query.StoreCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeUnclaimedPageDto>.Fail(error!);
        }
        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        var storeCode = scope.StoreCode;
        RefAsync<int> total = 0;
        var items = await _db.Queryable<StoreStockCountUnclaimed>()
            .Where(item => item.StoreCode == storeCode)
            .WhereIF(status != null, item => item.Status == status)
            .OrderByDescending(item => item.CreatedAtUtc)
            .OrderByDescending(item => item.UnclaimedGuid)
            .ToPageListAsync(page, pageSize, total);
        return StoreInventoryResult<StocktakeUnclaimedPageDto>.Ok(new StocktakeUnclaimedPageDto(
            await _reader.BuildUnclaimedAsync(items, scope.Zone), total.Value, page, pageSize));
    }

    public async Task<StoreInventoryResult<StocktakeUnclaimedDto>> ResolveUnclaimedAsync(
        StoreInventoryOperator op, string unclaimedGuid, ResolveStocktakeUnclaimedRequest request)
    {
        if (await _db.Queryable<StoreStockCountUnclaimed>().FirstAsync(row => row.UnclaimedGuid == unclaimedGuid) is not { } item
            || op.Find(item.StoreCode) == null)
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(
                404, StoreInventoryErrorCodes.UnclaimedNotFound, "这条待认领不存在，或不属于你的分店");
        }
        var utcNow = timeProvider.GetUtcNow();
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, item.StoreCode, utcNow);
        if (scope == null)
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(error!);
        }
        if (!scope.Store.CanCount && !op.CanManage)
        {
            return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(StocktakeErrors.NotAllowed);
        }
        switch (request.Action?.Trim().ToLowerInvariant())
        {
            case "claim":
                var product = (await new StoreInventoryReader(_db).LoadProductsAsync([request.ProductCode])).Values.SingleOrDefault();
                var slot = product?.SlotCodes.FirstOrDefault(code =>
                    !product.IsSet || string.Equals(code, request.SetCodeId?.Trim(), StringComparison.OrdinalIgnoreCase));
                if (product == null || slot == null)
                {
                    return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(
                        400, StoreInventoryErrorCodes.InvalidRequest, "请选择是哪个商品；套装要选到子项");
                }
                (item.Status, item.ClaimedProductCode, item.ClaimedSetCodeId) =
                    (StoreStockUnclaimedStatuses.Claimed, product.ProductCode, slot);
                break;
            case "dismiss":
                (item.Status, item.ClaimedProductCode, item.ClaimedSetCodeId) = (StoreStockUnclaimedStatuses.Dismissed, null, null);
                break;
            default:
                return StoreInventoryResult<StocktakeUnclaimedDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "处理方式不正确");
        }
        (item.ResolvedAtUtc, item.ResolvedByName) = (utcNow.UtcDateTime, op.Name);
        await _db.Updateable(item)
            .UpdateColumns(row => new { row.Status, row.ClaimedProductCode, row.ClaimedSetCodeId, row.ResolvedAtUtc, row.ResolvedByName })
            .ExecuteCommandAsync();
        return StoreInventoryResult<StocktakeUnclaimedDto>.Ok((await _reader.BuildUnclaimedAsync([item], scope.Zone)).Single());
    }
}
