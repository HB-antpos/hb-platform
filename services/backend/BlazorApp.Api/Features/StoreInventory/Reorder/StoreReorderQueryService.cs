using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>订货推荐的读接口。只读每天算好存下来的结果，不在请求里现算销量和单据。</summary>
public interface IStoreReorderQueryService
{
    /// <summary>当前账号能看哪几家店的订货推荐、各店启用了库存没有。</summary>
    Task<ReorderStoresDto> GetStoresAsync(StoreReorderOperator op);

    /// <summary>一家店的总览：什么时候算的、各供应商该订几个。</summary>
    Task<StoreInventoryResult<ReorderOverviewDto>> GetOverviewAsync(StoreReorderOperator op, string? storeCode);

    Task<StoreInventoryResult<ReorderItemPageDto>> GetItemsAsync(StoreReorderOperator op, ReorderItemQuery query);

    /// <summary>一个供应商下面「别店好卖、本店没有」的商品，按店均销量从高到低。</summary>
    /// <param name="limit">先列几个；不传 = 30。已加入订货的不受这个限制。</param>
    Task<StoreInventoryResult<ReorderOpportunityListDto>> GetOpportunitiesAsync(
        StoreReorderOperator op, string? storeCode, string? supplierCode, int? limit);

    /// <summary>还在等到货的「已下单」，和近 60 天已经结掉的。</summary>
    Task<StoreInventoryResult<IReadOnlyList<ReorderPlacedOrderDto>>> GetPlacedOrdersAsync(
        StoreReorderOperator op, string? storeCode, string? supplierCode);

    /// <summary>一个供应商的订货参数：供应商的默认、这家店单独设的、实际生效的。</summary>
    Task<StoreInventoryResult<ReorderSettingDto>> GetSettingAsync(StoreReorderOperator op, string? storeCode, string? supplierCode);

    Task<ReorderThresholdsDto> GetThresholdsAsync();

    /// <summary>storeCode 为空 = 总部排除的（要能改参数）；给了分店 = 这家店点过「不要」还没到期的。</summary>
    Task<StoreInventoryResult<IReadOnlyList<ReorderExclusionDto>>> GetExclusionsAsync(StoreReorderOperator op, string? storeCode);

    /// <summary>一个商品的最小订货量是怎么来的（总部）。</summary>
    Task<StoreInventoryResult<ReorderInnerDto>> GetInnerAsync(StoreReorderOperator op, string? productCode, CancellationToken cancellationToken);

    /// <summary>历史上订的最小数量和仓库档案里填的不一样、总部还没定的商品，订货行多的在前（总部）。</summary>
    Task<StoreInventoryResult<ReorderInnerMismatchPageDto>> GetInnerMismatchesAsync(
        StoreReorderOperator op, string? keyword, int page, int pageSize);
}

internal sealed class StoreReorderQueryService(
    SqlSugarContext context,
    ProductOrderInnerService inners,
    TimeProvider timeProvider
) : IStoreReorderQueryService
{
    /// <summary>页面一次几十行；上限放宽是给翻页导出用的，整张表一次取用 All。</summary>
    private const int MaxPageSize = 500;

    /// <summary>页码收个上限：再大也翻不到数据，还会让偏移量（页码 × 每页行数）溢出。</summary>
    private const int MaxPage = 100_000;
    private const int DefaultOpportunityLimit = 30;
    private const int MaxPlacedOrders = 100;
    private const int PlacedOrderHistoryDays = 60;
    private const int MaxExclusions = 500;
    private const int GuidsPerQuery = 300;
    private const int CompletedOrderStatus = 2;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    /// <summary>
    /// 读建议和机会这两张清单都走这里。重算是在一个事务里「整店先删、再一批批插」，而事务外的查询默认带 NOLOCK：
    /// 正好撞上的话会读到删了一半、插了一半的清单，导出也会拿到不全的表。
    /// 放进快照里读，拿到的要么是上一版、要么是新一版，也不用等重算放锁。已经在事务里（拿着分店锁）时按调用方的来。
    /// </summary>
    private Task<T> ReadVersionAsync<T>(Func<Task<T>> read) => SqlServerSnapshotRead.ExecuteAsync(_db, read);

    private sealed class OverviewRow
    {
        public string SupplierCode { get; set; } = string.Empty;
        public int Status { get; set; }
        public int SuggestedQuantity { get; set; }
        public decimal? PurchasePrice { get; set; }
        public decimal? DaysOfCover { get; set; }
    }

    public async Task<ReorderStoresDto> GetStoresAsync(StoreReorderOperator op)
    {
        var codes = op.Inventory.Stores.Select(store => store.StoreCode).ToList();
        var enabled = (await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled && codes.Contains(setting.StoreCode))
            .Select(setting => setting.StoreCode)
            .ToListAsync())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return new ReorderStoresDto(
            op.CanManage,
            op.CanSeeCost,
            op.Inventory.Stores
                .Select(store => new ReorderStoreDto(store.StoreCode, store.StoreName, enabled.Contains(store.StoreCode)))
                .ToList());
    }

    public async Task<StoreInventoryResult<ReorderOverviewDto>> GetOverviewAsync(StoreReorderOperator op, string? storeCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        return scope == null
            ? StoreInventoryResult<ReorderOverviewDto>.Fail(error!)
            : StoreInventoryResult<ReorderOverviewDto>.Ok(await BuildOverviewAsync(op, scope));
    }

    internal async Task<ReorderOverviewDto> BuildOverviewAsync(StoreReorderOperator op, StoreInventoryScope scope)
    {
        var code = scope.StoreCode;
        var succeeded = StoreReorderRunStatuses.Succeeded;
        // 这几样是重算在一个事务里一起换掉的，一起在快照里读：看到的要么都是上一版，要么都是新一版。
        var version = await ReadVersionAsync(async () => (
            LastSuccess: await _db.Queryable<StoreReorderRun>().With(SqlWith.Null)
                .Where(run => run.StoreCode == code && run.Status == succeeded)
                .OrderBy(run => run.RunDate, OrderByType.Desc)
                .FirstAsync(),
            Latest: await _db.Queryable<StoreReorderRun>().With(SqlWith.Null)
                .Where(run => run.StoreCode == code)
                .OrderBy(run => run.RunDate, OrderByType.Desc)
                .FirstAsync(),
            Suggestions: await _db.Queryable<StoreReorderSuggestion>().With(SqlWith.Null)
                .Where(row => row.StoreCode == code)
                .Select(row => new OverviewRow
                {
                    SupplierCode = row.SupplierCode,
                    Status = row.Status,
                    SuggestedQuantity = row.SuggestedQuantity,
                    PurchasePrice = row.PurchasePrice,
                    DaysOfCover = row.DaysOfCover,
                })
                .ToListAsync(),
            Opportunities: await _db.Queryable<StoreReorderOpportunity>().With(SqlWith.Null)
                .Where(row => row.StoreCode == code)
                .Select(row => row.SupplierCode)
                .ToListAsync()));
        var lastSuccess = version.LastSuccess;
        var latest = version.Latest;
        var suggestions = version.Suggestions.ToLookup(row => row.SupplierCode.Trim(), StringComparer.OrdinalIgnoreCase);
        var opportunities = version.Opportunities.ToLookup(supplierCode => supplierCode.Trim(), StringComparer.OrdinalIgnoreCase);
        var open = StoreReorderPlacedOrderStatuses.Open;
        var placed = (await _db.Queryable<StoreReorderPlacedOrder>()
            .Where(order => order.StoreCode == code && order.Status == open)
            .Select(order => new { order.SupplierCode, order.PlacedDate })
            .ToListAsync())
            .ToLookup(order => order.SupplierCode.Trim(), StringComparer.OrdinalIgnoreCase);

        var supplierCodes = StoreInventoryReader.DistinctCodes(
            suggestions.Select(group => group.Key).Concat(opportunities.Select(group => group.Key)).Concat(placed.Select(group => group.Key)));
        var names = await _reader.LoadSupplierNamesAsync(supplierCodes);
        var settings = await new StoreReorderSettingsReader(_db).LoadAsync(code);
        var lastReceived = await LoadLastReceivedAsync(code, scope.LocalNow.Date);

        var suppliers = supplierCodes
            .Select(supplierCode =>
            {
                var rows = suggestions[supplierCode].ToList();
                var due = rows.Where(row => row.Status == StoreReorderStatuses.Due).ToList();
                var orderable = rows.Where(row => row.Status is StoreReorderStatuses.Due or StoreReorderStatuses.CanWait).ToList();
                var parameters = settings.For(supplierCode);
                var waiting = placed[supplierCode].ToList();
                return new ReorderSupplierDto
                {
                    SupplierCode = supplierCode,
                    SupplierName = names.GetValueOrDefault(supplierCode),
                    IsWarehouse = StoreReorderRules.IsWarehouse(supplierCode),
                    DueCount = due.Count,
                    CanWaitCount = orderable.Count - due.Count,
                    OrderedCount = rows.Count(row => row.Status == StoreReorderStatuses.Ordered),
                    NoStockDataCount = rows.Count(row => row.Status == StoreReorderStatuses.NoStockData),
                    OpportunityCount = opportunities[supplierCode].Count(),
                    DueQuantity = due.Sum(row => row.SuggestedQuantity),
                    DueAmount = op.CanSeeCost ? Round2(due.Sum(row => row.SuggestedQuantity * (row.PurchasePrice ?? 0m))) : null,
                    SuggestedQuantity = orderable.Sum(row => row.SuggestedQuantity),
                    SuggestedAmount = op.CanSeeCost
                        ? Round2(orderable.Sum(row => row.SuggestedQuantity * (row.PurchasePrice ?? 0m)))
                        : null,
                    MinDaysOfCover = orderable.Min(row => row.DaysOfCover),
                    LastReceivedDate = lastReceived.TryGetValue(supplierCode, out var received) ? DateOnly.FromDateTime(received) : null,
                    OpenPlacedOrderCount = waiting.Count,
                    OpenPlacedOrderDate = waiting.Count > 0 ? DateOnly.FromDateTime(waiting.Max(order => order.PlacedDate)) : null,
                    OrderCycleDays = parameters.OrderCycleDays,
                    LeadTimeDays = parameters.LeadTimeDays,
                    SafetyDays = parameters.SafetyDays,
                    CoverDays = parameters.CoverDays,
                    // 起订金额要和订货金额比着看，看不到进货价的人拿到它也没用。
                    MinOrderAmount = op.CanSeeCost ? parameters.MinOrderAmount : null,
                    HasStoreOverride = settings.StoreOverride(supplierCode) != null,
                };
            })
            // 有「该订了」的在前，其中最紧的在最前。
            .OrderByDescending(supplier => supplier.DueCount > 0)
            .ThenBy(supplier => supplier.MinDaysOfCover ?? decimal.MaxValue)
            .ThenBy(supplier => supplier.SupplierName ?? supplier.SupplierCode, StringComparer.OrdinalIgnoreCase)
            .ToList();

        return new ReorderOverviewDto
        {
            StoreCode = code,
            StoreName = scope.Store.StoreName,
            RunDate = ToDateOnly(lastSuccess?.RunDate),
            CalculatedAt = lastSuccess == null ? null : scope.ToLocal(lastSuccess.CompletedAtUtc),
            Today = DateOnly.FromDateTime(scope.LocalNow),
            // 只给大类：报错原文可能带表名、键值，留在重算记录和日志里，不给页面。
            LastError = op.CanManage && latest is { Status: StoreReorderRunStatuses.Failed }
                ? StoreReorderFailureKinds.Classify(latest.ErrorMessage)
                : null,
            LastFailedAt = op.CanManage && latest is { Status: StoreReorderRunStatuses.Failed }
                ? scope.ToLocal(latest.CompletedAtUtc)
                : null,
            CanSeeCost = op.CanSeeCost,
            CanManage = op.CanManage,
            DueCount = suppliers.Sum(supplier => supplier.DueCount),
            CanWaitCount = suppliers.Sum(supplier => supplier.CanWaitCount),
            OrderedCount = suppliers.Sum(supplier => supplier.OrderedCount),
            NoStockDataCount = suppliers.Sum(supplier => supplier.NoStockDataCount),
            OpportunityCount = suppliers.Sum(supplier => supplier.OpportunityCount),
            Suppliers = suppliers,
        };
    }

    public async Task<StoreInventoryResult<ReorderItemPageDto>> GetItemsAsync(StoreReorderOperator op, ReorderItemQuery query)
    {
        var status = Normalize(query.Status);
        var statusValue = StoreReorderCodes.StatusValue(status);
        if (status != null && statusValue == null)
        {
            return StoreInventoryResult<ReorderItemPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选条件不正确");
        }
        var (scope, error) = await ResolveAsync(op, query.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderItemPageDto>.Fail(error!);
        }
        var code = scope.StoreCode;
        var supplierCode = Normalize(query.SupplierCode);
        var keyword = Normalize(query.Keyword);
        var orderableOnly = query.OrderableOnly;
        var rows = await ReadVersionAsync(async () =>
        {
            var found = await _db.Queryable<StoreReorderSuggestion>().With(SqlWith.Null)
                .Where(row => row.StoreCode == code)
                .WhereIF(supplierCode != null, row => row.SupplierCode == supplierCode)
                .WhereIF(statusValue != null, row => row.Status == statusValue)
                .WhereIF(orderableOnly, row => row.SuggestedQuantity > 0)
                .ToListAsync();
            if (keyword == null)
            {
                return found;
            }
            var matched = (await _db.Queryable<StoreReorderSuggestion>().With(SqlWith.Null)
                .InnerJoin<Product>((row, product) => row.ProductCode == product.ProductCode)
                .Where((row, product) => row.StoreCode == code && !product.IsDeleted
                    && (row.ProductCode.Contains(keyword)
                        || product.ItemNumber!.Contains(keyword)
                        || product.Barcode!.Contains(keyword)
                        || product.ProductName!.Contains(keyword)))
                .Select((row, product) => row.ProductCode)
                .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            return found.Where(row => matched.Contains(row.ProductCode)).ToList();
        });

        // 该订了的在最前、最紧的排第一；已订够了的跟在后面（也是缺货，只是货在路上），然后是可以等、库存没数。
        var ordered = rows
            .OrderBy(row => StatusOrder(row.Status))
            .ThenBy(row => row.DaysOfCover ?? decimal.MaxValue)
            .ThenByDescending(row => row.ForecastDailySales)
            .ThenBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var (page, pageSize) = query.All
            ? (1, Math.Max(1, ordered.Count))
            : Paging(query.Page, query.PageSize);
        var shown = ordered.Skip((page - 1) * pageSize).Take(pageSize).ToList();
        var products = await _reader.LoadProductsAsync(shown.Select(row => row.ProductCode));
        var supplierName = supplierCode == null
            ? null
            : (await _reader.LoadSupplierNamesAsync([supplierCode])).GetValueOrDefault(supplierCode);
        return StoreInventoryResult<ReorderItemPageDto>.Ok(new ReorderItemPageDto(
            code,
            supplierCode,
            supplierName,
            shown.Select(row => ToItem(row, products.GetValueOrDefault(row.ProductCode), op.CanSeeCost)).ToList(),
            ordered.Count,
            page,
            pageSize));
    }

    public async Task<StoreInventoryResult<ReorderOpportunityListDto>> GetOpportunitiesAsync(
        StoreReorderOperator op, string? storeCode, string? supplierCode, int? limit)
    {
        if (Normalize(supplierCode) is not { } supplier)
        {
            return StoreInventoryResult<ReorderOpportunityListDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请选择供应商");
        }
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderOpportunityListDto>.Fail(error!);
        }
        var code = scope.StoreCode;
        var rows = await ReadVersionAsync(() => _db.Queryable<StoreReorderOpportunity>().With(SqlWith.Null)
            .Where(row => row.StoreCode == code && row.SupplierCode == supplier)
            .OrderBy(row => row.Rank)
            .ToListAsync());
        var take = Math.Clamp(limit ?? DefaultOpportunityLimit, 1, StoreReorderOpportunityFinder.MaxPerSupplier);
        // 已加入订货的一定带上：不然加进去的商品排在后面就看不到、也撤不回来了。
        var shown = rows
            .Where((row, index) => index < take || row.Status == StoreReorderOpportunityStatuses.Added)
            .ToList();
        var products = await _reader.LoadProductsAsync(shown.Select(row => row.ProductCode));
        return StoreInventoryResult<ReorderOpportunityListDto>.Ok(new ReorderOpportunityListDto(
            code,
            supplier,
            shown.Select(row => ToOpportunity(row, products.GetValueOrDefault(row.ProductCode), op.CanSeeCost)).ToList(),
            rows.Count));
    }

    internal async Task<ReorderOpportunityDto> BuildOpportunityAsync(StoreReorderOpportunity row, bool canSeeCost) =>
        ToOpportunity(row, (await _reader.LoadProductsAsync([row.ProductCode])).GetValueOrDefault(row.ProductCode), canSeeCost);

    public async Task<StoreInventoryResult<IReadOnlyList<ReorderPlacedOrderDto>>> GetPlacedOrdersAsync(
        StoreReorderOperator op, string? storeCode, string? supplierCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<IReadOnlyList<ReorderPlacedOrderDto>>.Fail(error!);
        }
        var code = scope.StoreCode;
        var supplier = Normalize(supplierCode);
        var open = StoreReorderPlacedOrderStatuses.Open;
        var since = scope.LocalNow.Date.AddDays(-PlacedOrderHistoryDays);
        var orders = await _db.Queryable<StoreReorderPlacedOrder>()
            .Where(order => order.StoreCode == code && (order.Status == open || order.PlacedDate >= since))
            .WhereIF(supplier != null, order => order.SupplierCode == supplier)
            .OrderBy(order => order.PlacedDate, OrderByType.Desc)
            .OrderBy(order => order.CreatedAtUtc, OrderByType.Desc)
            .Take(MaxPlacedOrders)
            .ToListAsync();
        return StoreInventoryResult<IReadOnlyList<ReorderPlacedOrderDto>>.Ok(await BuildPlacedOrdersAsync(scope, orders));
    }

    internal async Task<List<ReorderPlacedOrderDto>> BuildPlacedOrdersAsync(
        StoreInventoryScope scope, IReadOnlyCollection<StoreReorderPlacedOrder> orders)
    {
        var lines = new List<StoreReorderPlacedOrderLine>();
        foreach (var chunk in orders.Select(order => order.PlacedOrderGuid).Chunk(GuidsPerQuery))
        {
            var guids = chunk.ToList();
            lines.AddRange(await _db.Queryable<StoreReorderPlacedOrderLine>().Where(line => guids.Contains(line.PlacedOrderGuid)).ToListAsync());
        }
        var products = await _reader.LoadProductsAsync(lines.Select(line => line.ProductCode));
        var names = await _reader.LoadSupplierNamesAsync(orders.Select(order => order.SupplierCode));
        var linesByOrder = lines.ToLookup(line => line.PlacedOrderGuid, StringComparer.OrdinalIgnoreCase);
        return orders
            .Select(order => new ReorderPlacedOrderDto
            {
                PlacedOrderGuid = order.PlacedOrderGuid,
                SupplierCode = order.SupplierCode,
                SupplierName = names.GetValueOrDefault(order.SupplierCode.Trim()),
                PlacedDate = DateOnly.FromDateTime(order.PlacedDate),
                ExpiresDate = DateOnly.FromDateTime(order.ExpiresDate),
                Status = StoreReorderCodes.PlacedOrderStatus(order.Status),
                LineCount = order.LineCount,
                TotalQuantity = order.TotalQuantity,
                Note = order.Note,
                CreatedByName = order.CreatedByName,
                CreatedAt = scope.ToLocal(order.CreatedAtUtc),
                Lines = linesByOrder[order.PlacedOrderGuid]
                    .OrderBy(line => line.ProductCode, StringComparer.OrdinalIgnoreCase)
                    .Select(line =>
                    {
                        var product = products.GetValueOrDefault(line.ProductCode);
                        return new ReorderPlacedOrderLineDto(
                            line.ProductCode, product?.ItemNumber, product?.Barcode, product?.ProductName,
                            line.Quantity, line.ArrivedQuantity, line.IsOpen);
                    })
                    .ToList(),
            })
            .ToList();
    }

    public async Task<StoreInventoryResult<ReorderSettingDto>> GetSettingAsync(StoreReorderOperator op, string? storeCode, string? supplierCode)
    {
        if (Normalize(supplierCode) is not { } supplier)
        {
            return StoreInventoryResult<ReorderSettingDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请选择供应商");
        }
        var (scope, error) = await ResolveAsync(op, storeCode);
        return scope == null
            ? StoreInventoryResult<ReorderSettingDto>.Fail(error!)
            : StoreInventoryResult<ReorderSettingDto>.Ok(await BuildSettingAsync(supplier, scope.StoreCode, op.CanSeeCost));
    }

    /// <param name="storeCode">空 = 只看供应商的默认。</param>
    internal async Task<ReorderSettingDto> BuildSettingAsync(string supplierCode, string? storeCode, bool canSeeCost)
    {
        var settings = await new StoreReorderSettingsReader(_db).LoadAsync(storeCode ?? string.Empty);
        var names = await _reader.LoadSupplierNamesAsync([supplierCode]);
        var effective = settings.For(supplierCode);
        return new ReorderSettingDto(
            supplierCode,
            names.GetValueOrDefault(supplierCode),
            storeCode,
            ToParameter(settings.SupplierDefault(supplierCode), canSeeCost) ?? new ReorderParameterDto(null, null, null, null),
            storeCode == null ? null : ToParameter(settings.StoreOverride(supplierCode), canSeeCost),
            new ReorderParameterDto(
                effective.OrderCycleDays, effective.LeadTimeDays, effective.SafetyDays, canSeeCost ? effective.MinOrderAmount : null));
    }

    public async Task<ReorderThresholdsDto> GetThresholdsAsync()
    {
        var thresholds = await new StoreReorderSettingsReader(_db).LoadThresholdsAsync();
        return new ReorderThresholdsDto(thresholds.MinStores, thresholds.MinAverageSales, thresholds.DismissDays);
    }

    public async Task<StoreInventoryResult<IReadOnlyList<ReorderExclusionDto>>> GetExclusionsAsync(StoreReorderOperator op, string? storeCode)
    {
        var key = string.Empty;
        var zone = StoreInventoryTime.ZoneOf(null);
        var today = TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), zone).Date;
        if (Normalize(storeCode) != null)
        {
            var (scope, error) = await ResolveAsync(op, storeCode);
            if (scope == null)
            {
                return StoreInventoryResult<IReadOnlyList<ReorderExclusionDto>>.Fail(error!);
            }
            (key, zone, today) = (scope.StoreCode, scope.Zone, scope.LocalNow.Date);
        }
        else if (!op.CanManage)
        {
            return StoreInventoryResult<IReadOnlyList<ReorderExclusionDto>>.Fail(
                403, StoreInventoryErrorCodes.NotAllowed, "只有总部能看全部分店的排除清单");
        }
        var rows = await _db.Queryable<StoreReorderDismissal>()
            .Where(row => row.IsActive && row.StoreCode == key && (row.ExpiresDate == null || row.ExpiresDate >= today))
            .OrderBy(row => row.CreatedAtUtc, OrderByType.Desc)
            .Take(MaxExclusions)
            .ToListAsync();
        var products = await _reader.LoadProductsAsync(rows.Select(row => row.ProductCode));
        return StoreInventoryResult<IReadOnlyList<ReorderExclusionDto>>.Ok(
            rows.Select(row => ToExclusion(row, products.GetValueOrDefault(row.ProductCode), zone)).ToList());
    }

    internal async Task<ReorderExclusionDto> BuildExclusionAsync(StoreReorderDismissal row, TimeZoneInfo zone) =>
        ToExclusion(row, (await _reader.LoadProductsAsync([row.ProductCode])).GetValueOrDefault(row.ProductCode), zone);

    public async Task<StoreInventoryResult<ReorderInnerDto>> GetInnerAsync(
        StoreReorderOperator op, string? productCode, CancellationToken cancellationToken)
    {
        if (!op.CanManage)
        {
            return StoreInventoryResult<ReorderInnerDto>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "只有总部能看最小订货量的来源");
        }
        if (Normalize(productCode) is not { } code
            || (await _reader.LoadProductsAsync([code])).GetValueOrDefault(code) is not { } product)
        {
            return StoreInventoryResult<ReorderInnerDto>.Fail(404, StoreInventoryErrorCodes.ProductNotFound, "没有找到这个商品");
        }
        return StoreInventoryResult<ReorderInnerDto>.Ok(await BuildInnerAsync(product, await inners.FindAsync(product.ProductCode), cancellationToken));
    }

    /// <param name="row">空 = 这个商品还没有记录（没订过、也不是仓库商品）。</param>
    internal async Task<ReorderInnerDto> BuildInnerAsync(StockProduct product, ProductOrderInner? row, CancellationToken cancellationToken)
    {
        var history = await inners.LoadHistoryAsync(product.ProductCode, cancellationToken);
        var effective = row?.EffectiveQuantity
            ?? (await inners.GetEffectiveAsync([product.ProductCode], cancellationToken)).GetValueOrDefault(product.ProductCode, 1);
        return ToInner(product.ProductCode, product, row, effective) with
        {
            History = history
                .Select(item => new ReorderInnerHistoryDto(item.Quantity, item.Count, StoreReorderCodes.InnerSource(item.Source)))
                .ToList(),
        };
    }

    public async Task<StoreInventoryResult<ReorderInnerMismatchPageDto>> GetInnerMismatchesAsync(
        StoreReorderOperator op, string? keyword, int page, int pageSize)
    {
        if (!op.CanManage)
        {
            return StoreInventoryResult<ReorderInnerMismatchPageDto>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "只有总部能核对最小订货量");
        }
        var (pageNumber, size) = Paging(page, pageSize);
        var word = Normalize(keyword);
        RefAsync<int> total = 0;
        var rows = await _db.Queryable<ProductOrderInner>()
            .InnerJoin<Product>((inner, product) => inner.ProductCode == product.ProductCode)
            // 总部手工定过的不用再核对。
            .Where((inner, product) => !product.IsDeleted
                && inner.ManualQuantity == null
                && inner.HistoryQuantity != null
                && inner.ArchiveQuantity != null
                && inner.ArchiveQuantity > 0
                && inner.HistoryQuantity != inner.ArchiveQuantity)
            .WhereIF(word != null, (inner, product) =>
                inner.ProductCode.Contains(word!)
                || product.ItemNumber!.Contains(word!)
                || product.Barcode!.Contains(word!)
                || product.ProductName!.Contains(word!))
            .OrderBy((inner, product) => inner.OrderLineCount, OrderByType.Desc)
            .OrderBy((inner, product) => inner.ProductCode)
            .Select((inner, product) => inner)
            .ToPageListAsync(pageNumber, size, total);
        var products = await _reader.LoadProductsAsync(rows.Select(row => row.ProductCode));
        return StoreInventoryResult<ReorderInnerMismatchPageDto>.Ok(new ReorderInnerMismatchPageDto(
            rows.Select(row => ToInner(row.ProductCode, products.GetValueOrDefault(row.ProductCode), row, row.EffectiveQuantity)).ToList(),
            total.Value,
            pageNumber,
            size));
    }

    /// <summary>订货推荐和库存过同一道关：账号能看这家店，这家店启用了库存。</summary>
    internal Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveAsync(StoreReorderOperator op, string? storeCode) =>
        StoreInventoryScope.ResolveAsync(_db, op.Inventory, storeCode, timeProvider.GetUtcNow());

    /// <summary>各供应商上次进货是哪天：进货单看单据日期，仓库看已完成订单的出库日期。只往回看一年。</summary>
    private async Task<Dictionary<string, DateTime>> LoadLastReceivedAsync(string storeCode, DateTime today)
    {
        var since = StoreReorderRules.OneYearAgo(today);
        var result = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        var invoices = await _db.Queryable<StoreLocalSupplierInvoice>()
            .Where(invoice => invoice.StoreCode == storeCode && !invoice.IsDeleted && invoice.SupplierCode != null
                && invoice.OrderDate >= since && invoice.OrderDate <= today)
            .Select(invoice => new { invoice.SupplierCode, invoice.OrderDate })
            .ToListAsync();
        foreach (var invoice in invoices)
        {
            if (invoice.OrderDate is not { } date || string.IsNullOrWhiteSpace(invoice.SupplierCode))
            {
                continue;
            }
            var supplierCode = invoice.SupplierCode.Trim();
            if (!result.TryGetValue(supplierCode, out var known) || known < date.Date)
            {
                result[supplierCode] = date.Date;
            }
        }
        var completed = CompletedOrderStatus;
        var outbound = await _db.Queryable<WareHouseOrder>()
            .Where(order => order.StoreCode == storeCode && !order.IsDeleted && order.FlowStatus == completed
                && order.OutboundDate >= since && order.OutboundDate <= today)
            .Select(order => order.OutboundDate)
            .ToListAsync();
        if (outbound.Max() is { } lastOutbound)
        {
            result[StoreReorderRules.WarehouseSupplierCode] = lastOutbound.Date;
        }
        return result;
    }

    private static int StatusOrder(int status) =>
        status switch
        {
            StoreReorderStatuses.Due => 0,
            StoreReorderStatuses.Ordered => 1,
            StoreReorderStatuses.CanWait => 2,
            _ => 3,
        };

    private static ReorderItemDto ToItem(StoreReorderSuggestion row, StockProduct? product, bool canSeeCost) =>
        new()
        {
            ProductCode = row.ProductCode,
            ItemNumber = product?.ItemNumber,
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            ProductImage = product?.ProductImage,
            SupplierCode = row.SupplierCode,
            Status = StoreReorderCodes.Status(row.Status),
            StockQuantity = row.StockQuantity,
            StockSource = StoreInventoryCodes.Source(row.StockSource),
            StockConfidence = StoreInventoryCodes.Confidence(row.StockConfidence),
            LastCountedAt = row.LastCountedAt,
            ChildCount = row.ChildCount,
            OutOfStockChildCount = row.OutOfStockChildCount,
            Sales28Days = row.Sales28Days,
            LastYearSales28Days = row.LastYearSales28Days,
            RecentDailySales = row.RecentDailySales,
            LastYearDailySales = row.LastYearDailySales,
            YearOverYearRatio = row.YearOverYearRatio,
            ForecastDailySales = row.ForecastDailySales,
            CoverDays = row.CoverDays,
            DaysOfCover = row.DaysOfCover,
            OnOrderQuantity = row.OnOrderQuantity,
            OnOrderDate = ToDateOnly(row.OnOrderDate),
            TargetQuantity = row.TargetQuantity,
            MinOrderQuantity = row.MinOrderQuantity,
            SuggestedQuantity = row.SuggestedQuantity,
            PurchasePrice = canSeeCost ? row.PurchasePrice : null,
            SuggestedAmount = canSeeCost && row.PurchasePrice is { } price ? Round2(row.SuggestedQuantity * price) : null,
            RetailPrice = row.RetailPrice,
        };

    private static ReorderOpportunityDto ToOpportunity(StoreReorderOpportunity row, StockProduct? product, bool canSeeCost) =>
        new()
        {
            ProductCode = row.ProductCode,
            ItemNumber = product?.ItemNumber,
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            ProductImage = product?.ProductImage,
            SupplierCode = row.SupplierCode,
            Status = StoreReorderCodes.OpportunityStatus(row.Status),
            SellingStoreCount = row.SellingStoreCount,
            AverageStoreSales28Days = row.AverageStoreSales28Days,
            AverageStoreDailySales = row.AverageStoreDailySales,
            StoreScaleFactor = row.StoreScaleFactor,
            CoverDays = row.CoverDays,
            MinOrderQuantity = row.MinOrderQuantity,
            FirstOrderQuantity = row.FirstOrderQuantity,
            AddedQuantity = row.AddedQuantity,
            IsNewProduct = row.IsNewProduct,
            LastYearForwardRatio = row.LastYearForwardRatio,
            PurchasePrice = canSeeCost ? row.PurchasePrice : null,
            FirstOrderAmount = canSeeCost && row.PurchasePrice is { } price ? Round2(row.FirstOrderQuantity * price) : null,
            RetailPrice = row.RetailPrice,
        };

    private static ReorderExclusionDto ToExclusion(StoreReorderDismissal row, StockProduct? product, TimeZoneInfo zone) =>
        new()
        {
            ExclusionGuid = row.DismissalGuid,
            StoreCode = row.StoreCode.Length == 0 ? null : row.StoreCode,
            ProductCode = row.ProductCode,
            ItemNumber = product?.ItemNumber,
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            Reason = row.Reason,
            ExpiresDate = ToDateOnly(row.ExpiresDate),
            CreatedByName = row.CreatedByName,
            CreatedAt = StoreInventoryTime.ToLocal(row.CreatedAtUtc, zone),
        };

    private static ReorderInnerDto ToInner(string productCode, StockProduct? product, ProductOrderInner? row, int effective) =>
        new()
        {
            ProductCode = productCode,
            ItemNumber = product?.ItemNumber,
            Barcode = product?.Barcode,
            ProductName = product?.ProductName,
            EffectiveQuantity = Math.Max(1, effective),
            HistoryQuantity = row?.HistoryQuantity,
            Source = StoreReorderCodes.InnerSource(row?.Source ?? ProductOrderInnerSources.None),
            OrderLineCount = row?.OrderLineCount ?? 0,
            MatchedLineCount = row?.MatchedLineCount ?? 0,
            ArchiveQuantity = row?.ArchiveQuantity,
            ManualQuantity = row?.ManualQuantity,
            ManualByName = row?.ManualByName,
            // 最小订货量是全公司的，没有哪家店的钟可用，按公司所在的时区。
            ManualAt = StoreInventoryTime.ToLocal(row?.ManualAtUtc, StoreInventoryTime.ZoneOf(null)),
        };

    private static ReorderParameterDto? ToParameter(LocalSupplierReorderSetting? row, bool canSeeCost) =>
        row == null
            ? null
            : new ReorderParameterDto(row.OrderCycleDays, row.LeadTimeDays, row.SafetyDays, canSeeCost ? row.MinOrderAmount : null);

    private static decimal Round2(decimal value) => Math.Round(value, 2, MidpointRounding.AwayFromZero);

    private static DateOnly? ToDateOnly(DateTime? value) => value is { } date ? DateOnly.FromDateTime(date) : null;

    private static (int Page, int PageSize) Paging(int page, int pageSize)
    {
        var (number, size) = StoreInventoryPaging.Normalize(page, pageSize, MaxPageSize);
        return (Math.Min(number, MaxPage), size);
    }

    internal static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
