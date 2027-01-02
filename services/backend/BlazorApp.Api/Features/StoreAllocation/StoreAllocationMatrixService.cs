using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreAllocation;

public interface IStoreAllocationMatrixService
{
    /// <summary>页面打开时要的：分店（矩阵的列）、仓库类别、可选的货柜。</summary>
    Task<StoreAllocationResult<StoreAllocationOptionsDto>> GetOptionsAsync();

    /// <summary>一页仓库商品，和它们在各店的库存、来源、可卖天数。</summary>
    Task<StoreAllocationResult<StoreAllocationMatrixDto>> GetMatrixAsync(StoreAllocationMatrixQuery query);

    /// <summary>展开一行套装：各店每个子项还剩多少。</summary>
    Task<StoreAllocationResult<StoreAllocationChildrenDto>> GetChildrenAsync(string? productCode);
}

/// <summary>
/// 配货矩阵（方案 3.10）：行是仓库商品，列是在营业的分店，每格是这家店的库存、来源和可卖天数。
/// 库存数字不在这里算：读第 1 批算好的 StoreStock，再交给 StockFigures 合成（套装折合套数、几个子项没货、可卖天数），
/// 和「分店库存」页是同一套口径。只读，不写任何东西。
/// 总仓自己的库存没人维护，这一页不校验「仓库够不够发」，只把货柜的到仓日期和数量列出来作参考。
/// </summary>
internal sealed class StoreAllocationMatrixService(
    SqlSugarContext context,
    IStoreAllocationGate gate,
    IConfiguration configuration,
    TimeProvider timeProvider
) : IStoreAllocationMatrixService
{
    private const int DefaultPageSize = 50;

    /// <summary>一页最多多少个商品；建议配货量一次也最多算这么多个。</summary>
    internal const int MaxPageSize = 100;

    /// <summary>货柜下拉里列多久以内到仓的，和多久以内预计到仓的。</summary>
    private const int ContainerLookbackDays = 90;
    private const int ContainerLookaheadDays = 30;
    private const int MaxArrivedWithinDays = 365;
    private const int CancelledContainerStatus = 7;

    /// <summary>总仓所在的时区：和打包共用一个配置，没配时同样按布里斯班。</summary>
    private const string DefaultTimeZoneId = "Australia/Brisbane";

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    public async Task<StoreAllocationResult<StoreAllocationOptionsDto>> GetOptionsAsync()
    {
        if (await NotAvailableAsync<StoreAllocationOptionsDto>() is { } closed)
        {
            return closed;
        }

        var today = WarehouseToday();
        var containers = (await LoadContainersAsync())
            .Where(container => container.ArrivalDate >= today.AddDays(-ContainerLookbackDays)
                && container.ArrivalDate <= today.AddDays(ContainerLookaheadDays))
            .OrderByDescending(container => container.ArrivalDate)
            .ThenBy(container => container.ContainerNumber, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var containerCodes = containers.Select(container => container.ContainerCode).ToList();
        var productCounts = containerCodes.Count == 0
            ? []
            : (await _db.Queryable<ContainerDetail>()
                .Where(detail => !detail.IsDeleted && detail.ProductCode != null && containerCodes.Contains(detail.ContainerCode))
                .GroupBy(detail => detail.ContainerCode)
                .Select(detail => new ContainerProductCount
                {
                    ContainerCode = detail.ContainerCode,
                    ProductCount = SqlFunc.AggregateDistinctCount(detail.ProductCode),
                })
                .ToListAsync())
                .ToDictionary(row => row.ContainerCode, row => row.ProductCount, StringComparer.OrdinalIgnoreCase);

        return StoreAllocationResult<StoreAllocationOptionsDto>.Ok(new StoreAllocationOptionsDto(
            await LoadStoresAsync(_db),
            (await LoadCategoriesAsync())
                .Select(category => new StoreAllocationCategoryDto(category.CategoryGUID, category.CategoryName, category.ChineseName, category.ParentGUID))
                .ToList(),
            containers
                .Select(container => new StoreAllocationContainerDto(
                    container.ContainerCode,
                    container.ContainerNumber,
                    DateOnly.FromDateTime(container.ArrivalDate),
                    container.Arrived,
                    productCounts.GetValueOrDefault(container.ContainerCode)))
                .ToList(),
            DateOnly.FromDateTime(today)));
    }

    public async Task<StoreAllocationResult<StoreAllocationMatrixDto>> GetMatrixAsync(StoreAllocationMatrixQuery query)
    {
        if (await NotAvailableAsync<StoreAllocationMatrixDto>() is { } closed)
        {
            return closed;
        }

        var page = Math.Max(1, query.Page);
        var pageSize = query.PageSize <= 0 ? DefaultPageSize : Math.Min(query.PageSize, MaxPageSize);
        var stores = await LoadStoresAsync(_db);
        var today = WarehouseToday();
        var containers = await LoadContainersAsync();

        // 货柜条件：指定了货柜就只看它；否则看近 N 天到仓的；两个都没传就不按货柜筛。
        List<string>? containerCodes = null;
        if (Normalize(query.ContainerCode) is { } containerCode)
        {
            // 只认下拉里会出现的那种货柜（没删、没取消、填了日期）；别的编号当成「这个货柜里没有商品」。
            containerCodes = containers
                .Where(container => string.Equals(container.ContainerCode, containerCode, StringComparison.OrdinalIgnoreCase))
                .Select(container => container.ContainerCode)
                .ToList();
        }
        else if (query.ArrivedWithinDays is { } days)
        {
            var from = today.AddDays(-Math.Clamp(days, 1, MaxArrivedWithinDays));
            containerCodes = containers
                .Where(container => container.ArrivalDate >= from && container.ArrivalDate <= today)
                .Select(container => container.ContainerCode)
                .ToList();
        }

        List<string>? categoryGuids = null;
        if (Normalize(query.CategoryGuid) is { } categoryGuid)
        {
            categoryGuids = WithDescendants(categoryGuid, await LoadCategoriesAsync());
        }

        var empty = new StoreAllocationMatrixDto(stores, [], 0, page, pageSize);
        if (containerCodes is { Count: 0 })
        {
            // 这段时间没有货柜到仓：没有商品可列。
            return StoreAllocationResult<StoreAllocationMatrixDto>.Ok(empty);
        }

        var keyword = Normalize(query.Keyword);
        RefAsync<int> total = 0;
        var rows = await _db.Queryable<WarehouseProduct>()
            .InnerJoin<Product>((warehouse, product) => warehouse.ProductCode == product.ProductCode)
            .Where((warehouse, product) => !warehouse.IsDeleted && !product.IsDeleted)
            .WhereIF(!query.IncludePaused, (warehouse, product) => warehouse.IsActive)
            .WhereIF(categoryGuids != null, (warehouse, product) => categoryGuids!.Contains(product.WarehouseCategoryGUID!))
            .WhereIF(
                containerCodes != null,
                (warehouse, product) => SqlFunc.Subqueryable<ContainerDetail>()
                    .Where(detail => detail.ProductCode == warehouse.ProductCode
                        && !detail.IsDeleted
                        && containerCodes!.Contains(detail.ContainerCode))
                    .Any())
            .WhereIF(
                keyword != null,
                (warehouse, product) =>
                    product.ItemNumber!.Contains(keyword!)
                    || product.Barcode!.Contains(keyword!)
                    || product.ProductName.Contains(keyword!)
                    || SqlFunc.Subqueryable<ProductSetCode>()
                        .Where(code =>
                            code.ProductCode == warehouse.ProductCode && code.IsActive && !code.IsDeleted
                            && ((code.SetItemNumber!.Contains(keyword!)
                                    && SqlFunc.Length(code.SetItemNumber) != ProductSetStructure.SystemItemNumberLength)
                                || code.SetBarcode!.Contains(keyword!)))
                        .Any())
            .OrderBy((warehouse, product) => product.ItemNumber)
            .OrderBy((warehouse, product) => warehouse.ProductCode)
            .Select((warehouse, product) => new WarehouseRow
            {
                ProductCode = warehouse.ProductCode,
                IsActive = warehouse.IsActive,
                MinOrderQuantity = warehouse.MinOrderQuantity,
            })
            .ToPageListAsync(page, pageSize, total);
        if (rows.Count == 0)
        {
            return StoreAllocationResult<StoreAllocationMatrixDto>.Ok(empty with { Total = total.Value });
        }

        var codes = rows.Select(row => row.ProductCode).ToList();
        var products = await _reader.LoadProductsAsync(codes);
        var stocks = (await LoadStocksAsync(_db, stores, codes)).ToLookup(stock => stock.ProductCode, StringComparer.OrdinalIgnoreCase);
        var arrivals = await LoadArrivalsAsync(codes, containers, containerCodes, today);

        var items = new List<StoreAllocationItemDto>(rows.Count);
        foreach (var row in rows)
        {
            if (!products.TryGetValue(row.ProductCode, out var product))
            {
                continue;
            }
            items.Add(new StoreAllocationItemDto
            {
                ProductCode = product.ProductCode,
                ItemNumber = product.ItemNumber,
                Barcode = product.Barcode,
                ProductName = product.ProductName,
                ProductImage = product.ProductImage,
                IsSet = product.IsSet ? true : null,
                ChildCount = product.IsSet ? product.Children.Count : null,
                IsPaused = row.IsActive ? null : true,
                MinOrderQuantity = row.MinOrderQuantity is > 0 ? row.MinOrderQuantity : null,
                Arrival = arrivals.GetValueOrDefault(product.ProductCode),
                Cells = stocks[product.ProductCode]
                    .GroupBy(stock => stock.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .Select(group => BuildCell(product, group.Key, group))
                    .OfType<StoreAllocationCellDto>()
                    .OrderBy(cell => cell.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToList(),
            });
        }

        return StoreAllocationResult<StoreAllocationMatrixDto>.Ok(new StoreAllocationMatrixDto(stores, items, total.Value, page, pageSize));
    }

    public async Task<StoreAllocationResult<StoreAllocationChildrenDto>> GetChildrenAsync(string? productCode)
    {
        if (await NotAvailableAsync<StoreAllocationChildrenDto>() is { } closed)
        {
            return closed;
        }
        if (Normalize(productCode) is not { } code)
        {
            return StoreAllocationResult<StoreAllocationChildrenDto>.Fail(400, StoreAllocationErrorCodes.InvalidRequest, "请选择商品");
        }
        if (!(await _reader.LoadProductsAsync([code])).TryGetValue(code, out var product))
        {
            return StoreAllocationResult<StoreAllocationChildrenDto>.Fail(404, StoreAllocationErrorCodes.ProductNotFound, "找不到这个商品");
        }

        var stocks = product.IsSet ? await LoadStocksAsync(_db, await LoadStoresAsync(_db), [product.ProductCode]) : [];
        var children = product.Children
            .Select(child => new StoreAllocationChildDto(
                child.SetCodeId,
                child.ItemNumber,
                child.Barcode,
                stocks
                    .Where(stock => string.Equals(stock.SetCodeId, child.SetCodeId, StringComparison.OrdinalIgnoreCase))
                    .Select(stock => (stock.StoreCode, Figures: StockFigures.BuildChild(child.SetCodeId, child.ItemNumber, child.Barcode, stock)))
                    .OrderBy(cell => cell.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .Select(cell => new StoreAllocationChildCellDto(
                        cell.StoreCode,
                        cell.Figures.Source,
                        cell.Figures.Quantity ?? 0m,
                        cell.Figures.DaysOfCover,
                        cell.Figures.AverageDailySales))
                    .ToList()))
            .ToList();
        return StoreAllocationResult<StoreAllocationChildrenDto>.Ok(new StoreAllocationChildrenDto(product.ProductCode, children));
    }

    /// <summary>一个商品在一家店的那一格；没有在用的库存行就是「无库存数据」，不返回。</summary>
    private static StoreAllocationCellDto? BuildCell(StockProduct product, string storeCode, IEnumerable<StoreStock> rows)
    {
        var figures = StockFigures.BuildItem(product, rows, null);
        if (figures.Source == StoreInventoryCodes.NoStock)
        {
            return null;
        }
        // 订货和配货的单位是整套：库存折合套数，日均也折成每套（各子项合计 ÷ 子项个数），可卖天数两种算法结果一样。
        var childCount = product.Children.Count;
        return new StoreAllocationCellDto
        {
            StoreCode = storeCode,
            Source = figures.Source,
            Quantity = product.IsSet ? figures.SetQuantity ?? 0m : figures.Quantity ?? 0m,
            DaysOfCover = figures.DaysOfCover,
            AverageDailySales = product.IsSet
                ? Math.Round(figures.AverageDailySales / childCount, 4, MidpointRounding.AwayFromZero)
                : figures.AverageDailySales,
            IsOversold = figures.IsOversold ? true : null,
            OutOfStockChildCount = product.IsSet && figures.OutOfStockChildCount > 0 ? figures.OutOfStockChildCount : null,
        };
    }

    private async Task<StoreAllocationResult<T>?> NotAvailableAsync<T>() =>
        await gate.IsAvailableAsync()
            ? null
            : StoreAllocationResult<T>.Fail(409, StoreAllocationErrorCodes.NotAvailable, "还没有分店启用库存，仓库配货暂时不能用");

    /// <summary>
    /// 在营业的分店，按编码排。启用了库存的带上新店模式和库存算到哪天。
    /// 算建议配货量的地方也从这里取：哪些店算数只有这一份。
    /// </summary>
    internal static async Task<List<StoreAllocationStoreDto>> LoadStoresAsync(ISqlSugarClient db)
    {
        var stores = (await db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .Select(store => new { store.StoreCode, store.StoreName })
            .ToListAsync())
            .Where(store => !string.IsNullOrWhiteSpace(store.StoreCode))
            .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .OrderBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var settings = (await db.Queryable<StoreStockSetting>().Where(setting => setting.IsEnabled).ToListAsync())
            .ToDictionary(setting => setting.StoreCode, StringComparer.OrdinalIgnoreCase);
        return stores
            .Select(store =>
            {
                var setting = settings.GetValueOrDefault(store.StoreCode);
                return new StoreAllocationStoreDto(
                    store.StoreCode,
                    store.StoreName,
                    setting != null,
                    setting?.IsNewStoreMode ?? false,
                    setting?.StockDate is { } stockDate ? DateOnly.FromDateTime(stockDate) : null);
            })
            .ToList();
    }

    /// <summary>
    /// 这些商品在各店的库存行。只读启用了库存、而且已经算过的店：
    /// 关掉库存的店旧行还留着，刚启用还没算完的店行是空的或者是上一轮的，都不能拿出来当数。
    /// 建议配货量用的也是这一份：格子上显示多少，建议量就按多少算。
    /// </summary>
    internal static async Task<List<StoreStock>> LoadStocksAsync(
        ISqlSugarClient db, IReadOnlyList<StoreAllocationStoreDto> stores, IReadOnlyCollection<string> productCodes)
    {
        var storeCodes = stores.Where(store => store.StockEnabled && store.StockDate != null).Select(store => store.StoreCode).ToList();
        if (storeCodes.Count == 0 || productCodes.Count == 0)
        {
            return [];
        }
        var codes = productCodes.ToList();
        // 放进快照读：整店重算正在改这张表时不等它，也不读到算了一半的数。
        return await SqlServerSnapshotRead.ExecuteAsync(db, () => db.Queryable<StoreStock>()
            .Where(stock => stock.IsActive && codes.Contains(stock.ProductCode) && storeCodes.Contains(stock.StoreCode))
            .ToListAsync());
    }

    private Task<List<WarehouseCategory>> LoadCategoriesAsync() =>
        _db.Queryable<WarehouseCategory>()
            .Where(category => !category.IsDeleted && category.IsActive)
            .OrderBy(category => category.SortOrder)
            .OrderBy(category => category.CategoryName)
            .ToListAsync();

    /// <summary>选中的类别连同它下面的所有类别。</summary>
    private static List<string> WithDescendants(string categoryGuid, IReadOnlyList<WarehouseCategory> categories)
    {
        var byParent = categories
            .Where(category => !string.IsNullOrWhiteSpace(category.ParentGUID))
            .ToLookup(category => category.ParentGUID!, StringComparer.OrdinalIgnoreCase);
        var result = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var pending = new Stack<string>();
        pending.Push(categoryGuid);
        while (pending.Count > 0)
        {
            var current = pending.Pop();
            // 类别表里万一有环，不会转不出来。
            if (!seen.Add(current))
            {
                continue;
            }
            result.Add(current);
            foreach (var child in byParent[current])
            {
                pending.Push(child.CategoryGUID);
            }
        }
        return result;
    }

    /// <summary>没取消、填了到仓日期的货柜。到仓日期取实际的，没填实际的取预计的。整张表只有几百行，全取出来在内存里筛。</summary>
    private async Task<List<ContainerArrival>> LoadContainersAsync() =>
        (await _db.Queryable<Container>()
            .Where(container => !container.IsDeleted
                && (container.Status == null || container.Status != CancelledContainerStatus)
                && (container.ActualArrivalDate != null || container.EstimatedArrivalDate != null))
            .Select(container => new
            {
                container.ContainerCode,
                container.ContainerNumber,
                container.ActualArrivalDate,
                container.EstimatedArrivalDate,
            })
            .ToListAsync())
        .Select(container => new ContainerArrival(
            container.ContainerCode,
            container.ContainerNumber,
            (container.ActualArrivalDate ?? container.EstimatedArrivalDate)!.Value.Date,
            container.ActualArrivalDate != null))
        .ToList();

    /// <summary>
    /// 每个商品拿哪个货柜作参考：按货柜筛的时候先在筛出来的货柜里找；
    /// 优先最近一个已经到的（日期不晚于今天），一个都没到就取最早要到的那个。
    /// </summary>
    private async Task<Dictionary<string, StoreAllocationArrivalDto>> LoadArrivalsAsync(
        IReadOnlyCollection<string> productCodes,
        IReadOnlyList<ContainerArrival> containers,
        IReadOnlyCollection<string>? filteredContainerCodes,
        DateTime today)
    {
        var result = new Dictionary<string, StoreAllocationArrivalDto>(StringComparer.OrdinalIgnoreCase);
        var byCode = containers.ToDictionary(container => container.ContainerCode, StringComparer.OrdinalIgnoreCase);
        if (byCode.Count == 0)
        {
            return result;
        }

        var codes = productCodes.ToList();
        var details = await _db.Queryable<ContainerDetail>()
            .Where(detail => !detail.IsDeleted && detail.ProductCode != null && codes.Contains(detail.ProductCode))
            .Select(detail => new { detail.ProductCode, detail.ContainerCode, detail.LoadingQuantity })
            .ToListAsync();
        var filtered = filteredContainerCodes?.ToHashSet(StringComparer.OrdinalIgnoreCase);

        foreach (var product in details.GroupBy(detail => detail.ProductCode!, StringComparer.OrdinalIgnoreCase))
        {
            var candidates = product
                .Where(detail => byCode.ContainsKey(detail.ContainerCode))
                .GroupBy(detail => detail.ContainerCode, StringComparer.OrdinalIgnoreCase)
                .Select(group => (Container: byCode[group.Key], Quantity: group.Sum(detail => detail.LoadingQuantity ?? 0m)))
                .ToList();
            if (filtered != null && candidates.Any(candidate => filtered.Contains(candidate.Container.ContainerCode)))
            {
                candidates = candidates.Where(candidate => filtered.Contains(candidate.Container.ContainerCode)).ToList();
            }
            if (candidates.Count == 0)
            {
                continue;
            }

            var arrived = candidates.Where(candidate => candidate.Container.ArrivalDate <= today).ToList();
            var chosen = arrived.Count > 0
                ? arrived.MaxBy(candidate => candidate.Container.ArrivalDate)
                : candidates.MinBy(candidate => candidate.Container.ArrivalDate);
            result[product.Key] = new StoreAllocationArrivalDto(
                chosen.Container.ContainerNumber,
                DateOnly.FromDateTime(chosen.Container.ArrivalDate),
                chosen.Container.Arrived,
                chosen.Quantity);
        }
        return result;
    }

    /// <summary>总仓当地的今天。</summary>
    private DateTime WarehouseToday()
    {
        var zoneId = configuration["Packing:TimeZoneId"];
        TimeZoneInfo zone;
        try
        {
            zone = TimeZoneInfo.FindSystemTimeZoneById(string.IsNullOrWhiteSpace(zoneId) ? DefaultTimeZoneId : zoneId.Trim());
        }
        catch (Exception exception) when (exception is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            zone = TimeZoneInfo.Utc;
        }
        return TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), zone).Date;
    }

    private static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private sealed record ContainerArrival(string ContainerCode, string? ContainerNumber, DateTime ArrivalDate, bool Arrived);

    private sealed class ContainerProductCount
    {
        public string ContainerCode { get; set; } = string.Empty;
        public int ProductCount { get; set; }
    }

    private sealed class WarehouseRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public bool IsActive { get; set; }
        public int? MinOrderQuantity { get; set; }
    }
}
