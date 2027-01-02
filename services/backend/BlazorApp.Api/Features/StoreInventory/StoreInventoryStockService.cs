using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>分店库存的读接口（方案第 5 节「库存」那一组）。只读，不改任何数据。</summary>
public interface IStoreInventoryStockService
{
    Task<StoreInventoryResult<StockPageDto>> GetStocksAsync(StoreInventoryOperator op, StockListQuery query);

    Task<StoreInventoryResult<StockSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, string? storeCode);

    /// <summary>一个商品的库存，以及「怎么算出来的」。</summary>
    Task<StoreInventoryResult<StockDetailDto>> GetDetailAsync(StoreInventoryOperator op, string? storeCode, string? productCode);

    Task<StoreInventoryResult<StockMovementPageDto>> GetMovementsAsync(StoreInventoryOperator op, StockMovementQuery query);

    /// <summary>流水里点「销售」那一行：这天卖这个商品的小票。</summary>
    Task<StoreInventoryResult<IReadOnlyList<StockTicketDto>>> GetTicketsAsync(StoreInventoryOperator op, StockTicketQuery query);

    /// <summary>别的页面按商品取库存。没启用库存的店不算错，返回 Enabled=false。</summary>
    Task<StoreInventoryResult<StockQueryResultDto>> QueryAsync(StoreInventoryOperator op, StockQueryRequest request);
}

internal sealed class StoreInventoryStockService(
    SqlSugarContext context,
    POSMSqlSugarContext posmContext,
    TimeProvider timeProvider
) : IStoreInventoryStockService
{
    /// <summary>页面一次最多几十行，上限放宽是给导出翻页用的。</summary>
    private const int MaxPageSize = 2000;
    private const int MaxQueryProducts = 500;

    private static readonly string[] Statuses = ["low", "attention", "out"];
    private static readonly string[] Sorts = ["cover", "quantity", "sales", "received"];

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    public async Task<StoreInventoryResult<StockPageDto>> GetStocksAsync(StoreInventoryOperator op, StockListQuery query)
    {
        var source = Normalize(query.Source)?.ToLowerInvariant();
        var status = Normalize(query.Status)?.ToLowerInvariant();
        var sort = Normalize(query.Sort)?.ToLowerInvariant() ?? Sorts[0];
        if ((source != null && source != StoreInventoryCodes.NoStock && StoreInventoryCodes.SourceValue(source) == null)
            || (status != null && !Statuses.Contains(status))
            || !Sorts.Contains(sort))
        {
            return StoreInventoryResult<StockPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选或排序条件不正确");
        }
        var (scope, error) = await ResolveAsync(op, query.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<StockPageDto>.Fail(error!);
        }

        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        var supplierCode = Normalize(query.SupplierCode);
        var keyword = Normalize(query.Keyword);
        IReadOnlyList<StockItemDto> items = [];
        var total = 0;
        if (scope.StockDate != null && source != StoreInventoryCodes.NoStock)
        {
            (items, total) = await ListTrackedAsync(scope, supplierCode, keyword, source, status, sort, query.Descending, page, pageSize);
        }
        // 没有库存数据的商品谈不上低库存、卖超，带了状态筛选就是一个都没有。
        else if (scope.StockDate != null && status == null)
        {
            (items, total) = await ListUntrackedAsync(scope, supplierCode, keyword, page, pageSize);
        }
        return StoreInventoryResult<StockPageDto>.Ok(new StockPageDto(
            scope.StoreCode, ToDateOnly(scope.StockDate), scope.SalesSyncedAt, items, total, page, pageSize));
    }

    public async Task<StoreInventoryResult<StockSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, string? storeCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<StockSummaryDto>.Fail(error!);
        }
        var summary = new StockSummaryDto
        {
            StoreCode = scope.StoreCode,
            StockDate = ToDateOnly(scope.StockDate),
            SalesSyncedAt = scope.SalesSyncedAt,
        };
        if (scope.StockDate == null)
        {
            return StoreInventoryResult<StockSummaryDto>.Ok(summary);
        }

        var code = scope.StoreCode;
        var products = (await LoadRowsAsync(code, null, null))
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Select(rows => new StockFigures(rows.ToList()))
            .ToList();
        var suppliers = await _db.Queryable<StoreStock>()
            .InnerJoin<Product>((stock, product) => stock.ProductCode == product.ProductCode)
            .Where((stock, product) => stock.StoreCode == code && stock.IsActive && !product.IsDeleted && product.LocalSupplierCode != null)
            .GroupBy((stock, product) => product.LocalSupplierCode)
            .Select((stock, product) => new
            {
                SupplierCode = product.LocalSupplierCode,
                ProductCount = SqlFunc.AggregateDistinctCount(stock.ProductCode),
            })
            .ToListAsync();
        var supplierNames = await _reader.LoadSupplierNamesAsync(suppliers.Select(supplier => supplier.SupplierCode));
        return StoreInventoryResult<StockSummaryDto>.Ok(summary with
        {
            ProductCount = products.Count,
            CountedCount = products.Count(product => product.Source == StoreStockSources.Counted),
            AccumulatedCount = products.Count(product => product.Source == StoreStockSources.Accumulated),
            PredictedCount = products.Count(product => product.Source == StoreStockSources.Predicted),
            LowStockCount = products.Count(product => product.IsLow),
            LowStockPredictedCount = products.Count(product => product.IsLow && product.Source == StoreStockSources.Predicted),
            AttentionCount = products.Count(product => product.NeedsAttention),
            UntrackedCount = scope.Setting.UntrackedProductCount,
            Suppliers = suppliers
                .Where(supplier => !string.IsNullOrWhiteSpace(supplier.SupplierCode))
                .Select(supplier => new StockSupplierDto(
                    supplier.SupplierCode!, supplierNames.GetValueOrDefault(supplier.SupplierCode!.Trim()), supplier.ProductCount))
                .OrderByDescending(supplier => supplier.ProductCount)
                .ThenBy(supplier => supplier.SupplierCode, StringComparer.OrdinalIgnoreCase)
                .ToList(),
        });
    }

    public async Task<StoreInventoryResult<StockDetailDto>> GetDetailAsync(StoreInventoryOperator op, string? storeCode, string? productCode)
    {
        var (scope, error) = await ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<StockDetailDto>.Fail(error!);
        }
        if (await FindProductAsync(productCode) is not { } product)
        {
            return StoreInventoryResult<StockDetailDto>.Fail(ProductNotFound);
        }

        string[] codes = [product.ProductCode];
        var supplierNames = await _reader.LoadSupplierNamesAsync([product.SupplierCode]);
        var rows = scope.StockDate == null ? [] : await _reader.LoadStocksAsync(scope.StoreCode, codes);
        var item = StockFigures.BuildItem(product, rows, supplierNames.GetValueOrDefault(product.SupplierCode?.Trim() ?? string.Empty));
        if (item.Source == StoreInventoryCodes.NoStock)
        {
            item = (await WithSalesAsync(scope, [item])).Single();
        }
        else if (product.IsSet)
        {
            item = item with { Children = [.. item.Children, .. await LoadRetiredChildrenAsync(product, rows)] };
        }

        var calculation = scope.StockDate is { } stockDate
            ? await new StoreInventoryRecalculator(_db)
                .ExplainAsync(scope.Setting, stockDate, product.ProductCode, timeProvider.GetUtcNow().UtcDateTime)
            : null;
        var counts = await StockCountInfoReader.LoadAsync(
            _db, scope.StoreCode,
            (calculation?.Results ?? []).SelectMany(result => result.Steps).Select(step => step.Count).OfType<StockCountSnapshot>().ToList());
        return StoreInventoryResult<StockDetailDto>.Ok(new StockDetailDto
        {
            StoreCode = scope.StoreCode,
            StoreName = scope.Store.StoreName,
            StockDate = ToDateOnly(scope.StockDate),
            SalesSyncedAt = scope.SalesSyncedAt,
            EnabledDate = DateOnly.FromDateTime(scope.EnabledDate),
            IsNewStoreMode = scope.Setting.IsNewStoreMode,
            Item = item,
            Explanations = (calculation?.Results ?? [])
                .Select(result => new StockExplanationDto(
                    result.SetCodeId,
                    result.Steps
                        .Select(step => new StockStepDto(
                            step.Kind,
                            DateOnly.FromDateTime(step.Date),
                            ToDateOnly(step.Through),
                            step.Quantity,
                            step.Balance,
                            step.ResetToZero)
                        {
                            Count = step.Count == null ? null : counts[step.Count.Count.LineGuid],
                        })
                        .ToList()))
                .ToList(),
        });
    }

    public async Task<StoreInventoryResult<StockMovementPageDto>> GetMovementsAsync(StoreInventoryOperator op, StockMovementQuery query)
    {
        var (scope, error) = await ResolveAsync(op, query.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<StockMovementPageDto>.Fail(error!);
        }
        if (await FindProductAsync(query.ProductCode) is not { } product)
        {
            return StoreInventoryResult<StockMovementPageDto>.Fail(ProductNotFound);
        }

        var setCodeId = Normalize(query.SetCodeId);
        var documents = (await _reader.LoadDocumentsAsync(scope.StoreCode))
            .ToDictionary(document => document.DocumentGuid, StringComparer.OrdinalIgnoreCase);
        var movements = await LoadProductMovementsAsync(scope, product.ProductCode, setCodeId);
        var supplierNames = await _reader.LoadSupplierNamesAsync(documents.Values.Select(document => document.SupplierCode));
        string? SupplierName(StockDocument? document) => supplierNames.GetValueOrDefault(document?.SupplierCode?.Trim() ?? string.Empty);

        var items = movements
            // 一次操作一行：同一张单里同一个商品分几行写、套装的几个子项，合在一起看。
            .GroupBy(movement => (movement.BatchGuid, movement.SourceGuid, movement.MovementType, movement.IsReversal))
            .Select(group => ToDto(scope, group.ToList(), documents.GetValueOrDefault(group.Key.SourceGuid ?? string.Empty), SupplierName))
            .Concat(await LoadSalesRowsAsync(scope, product, setCodeId))
            .Concat(await LoadBeforeEnabledRowsAsync(scope, product, setCodeId, documents.Values, movements, SupplierName))
            .OrderByDescending(item => item.At.Date)
            // 销售是一整天的合计，排在当天最上面。
            .ThenBy(item => IsSale(item) ? 0 : 1)
            .ThenByDescending(item => item.At)
            .ThenBy(item => item.Id, StringComparer.Ordinal)
            .ToList();
        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        return StoreInventoryResult<StockMovementPageDto>.Ok(new StockMovementPageDto(
            items.Skip((page - 1) * pageSize).Take(pageSize).ToList(), items.Count, page, pageSize));
    }

    public async Task<StoreInventoryResult<IReadOnlyList<StockTicketDto>>> GetTicketsAsync(StoreInventoryOperator op, StockTicketQuery query)
    {
        var (scope, error) = await ResolveAsync(op, query.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<IReadOnlyList<StockTicketDto>>.Fail(error!);
        }
        if (query.Date is not { } date)
        {
            return StoreInventoryResult<IReadOnlyList<StockTicketDto>>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请选择日期");
        }
        if (await FindProductAsync(query.ProductCode) is not { } product)
        {
            return StoreInventoryResult<IReadOnlyList<StockTicketDto>>.Fail(ProductNotFound);
        }

        var code = product.ProductCode;
        var setSales = new StoreInventorySetSales(_db, posmContext.Db);
        var set = product.IsSet ? (await setSales.LoadDefinitionsAsync(scope.StoreCode, [code])).GetValueOrDefault(code) : null;
        var from = date.ToDateTime(TimeOnly.MinValue);
        var lines = await setSales.ReadTicketLinesAsync(
            scope.StoreCode, from, from.AddDays(1), item => string.Equals(item, code, StringComparison.OrdinalIgnoreCase), code);
        var setCodeId = Normalize(query.SetCodeId);
        return StoreInventoryResult<IReadOnlyList<StockTicketDto>>.Ok(lines
            .OrderByDescending(line => line.SoldAt)
            .ThenBy(line => line.OrderGuid, StringComparer.OrdinalIgnoreCase)
            .Select(line => (Line: line, Match: set == null ? null : StoreInventorySetSales.Classify(set, line)))
            .Where(item => setCodeId == null || item.Match == null || Concerns(item.Match, setCodeId))
            .Select(item => new StockTicketDto(
                item.Line.OrderGuid,
                item.Line.SoldAt,
                item.Line.Quantity,
                item.Line.LookupCode,
                item.Match?.Kind switch
                {
                    ProductSetSaleKinds.Child => "child",
                    ProductSetSaleKinds.WholeSet => "whole",
                    ProductSetSaleKinds.Unresolved => "unresolved",
                    _ => null,
                },
                item.Match?.Child?.SetCodeId,
                item.Match?.Child?.ItemNumber ?? item.Match?.Child?.Barcode))
            .ToList());
    }

    public async Task<StoreInventoryResult<StockQueryResultDto>> QueryAsync(StoreInventoryOperator op, StockQueryRequest request)
    {
        var codes = StoreInventoryReader.DistinctCodes(request.ProductCodes ?? []);
        if (codes.Count > MaxQueryProducts)
        {
            return StoreInventoryResult<StockQueryResultDto>.Fail(
                400, StoreInventoryErrorCodes.InvalidRequest, $"一次最多查 {MaxQueryProducts} 个商品");
        }
        var (scope, error) = await ResolveAsync(op, request.StoreCode);
        if (scope == null)
        {
            return error!.ErrorCode == StoreInventoryErrorCodes.NotEnabled
                ? StoreInventoryResult<StockQueryResultDto>.Ok(new StockQueryResultDto(request.StoreCode!.Trim(), false, null, null, []))
                : StoreInventoryResult<StockQueryResultDto>.Fail(error);
        }
        var items = scope.StockDate == null || codes.Count == 0
            ? []
            : await BuildItemsAsync(codes, (await _reader.LoadStocksAsync(scope.StoreCode, codes)).Where(row => row.IsActive));
        return StoreInventoryResult<StockQueryResultDto>.Ok(new StockQueryResultDto(
            scope.StoreCode, true, ToDateOnly(scope.StockDate), scope.SalesSyncedAt, items));
    }

    /// <summary>
    /// 有库存数据的商品。整店几千行一次取出来在内存里按商品合并、筛选、排序再分页：
    /// 套装要先把子项合起来才知道还能卖几天，写成 SQL 反而绕。
    /// </summary>
    private async Task<(IReadOnlyList<StockItemDto> Items, int Total)> ListTrackedAsync(
        StoreInventoryScope scope, string? supplierCode, string? keyword, string? source, string? status,
        string sort, bool descending, int page, int pageSize)
    {
        var rows = await LoadRowsAsync(scope.StoreCode, supplierCode, keyword);
        var sourceValue = source == null ? null : StoreInventoryCodes.SourceValue(source);
        var products = rows
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Select(group => (ProductCode: group.Key, Figures: new StockFigures(group.ToList())))
            .Where(product => sourceValue == null || product.Figures.Source == sourceValue)
            .Where(product => status switch
            {
                "low" => product.Figures.IsLow,
                "attention" => product.Figures.NeedsAttention,
                "out" => product.Figures.Quantity <= 0m,
                _ => true,
            })
            .ToList();

        decimal? SortValue(StockFigures figures) => sort switch
        {
            "quantity" => figures.Quantity,
            "sales" => figures.Sales28Days,
            "received" => figures.LastReceivedAt?.Ticks,
            _ => figures.DaysOfCover,
        };
        // 算不出的（近 28 天没卖过，说不出还能卖几天）不管升序降序都排在最后；一样的先看卖得多的。
        var ordered = products.OrderBy(product => SortValue(product.Figures).HasValue ? 0 : 1);
        ordered = descending
            ? ordered.ThenByDescending(product => SortValue(product.Figures))
            : ordered.ThenBy(product => SortValue(product.Figures));
        var codes = ordered
            .ThenByDescending(product => product.Figures.Sales28Days)
            .ThenBy(product => product.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(product => product.ProductCode)
            .ToList();
        return (await BuildItemsAsync(codes, rows), products.Count);
    }

    /// <summary>半年内卖过、但没有库存数据的商品，卖得多的在前。</summary>
    private async Task<(IReadOnlyList<StockItemDto> Items, int Total)> ListUntrackedAsync(
        StoreInventoryScope scope, string? supplierCode, string? keyword, int page, int pageSize)
    {
        var stockContext = scope.StockContext;
        RefAsync<int> total = 0;
        var codes = await SqlServerSnapshotRead.ExecuteAsync(_db, () => _reader
            .QueryUntracked(scope.StoreCode, stockContext.WindowStart, stockContext.Today)
            .WhereIF(supplierCode != null, (sold, product) => product.LocalSupplierCode == supplierCode)
            .WhereIF(
                keyword != null,
                (sold, product) =>
                    product.ItemNumber!.Contains(keyword!)
                    || product.Barcode!.Contains(keyword!)
                    || product.ProductName.Contains(keyword!)
                    || SqlFunc.Subqueryable<ProductSetCode>()
                        .Where(code =>
                            code.ProductCode == sold.ProductCode && code.IsActive && !code.IsDeleted
                            && ((code.SetItemNumber!.Contains(keyword!)
                                    && SqlFunc.Length(code.SetItemNumber) != ProductSetStructure.SystemItemNumberLength)
                                || code.SetBarcode!.Contains(keyword!)))
                        .Any())
            .OrderBy((sold, product) => sold.SalesQuantity, OrderByType.Desc)
            .OrderBy((sold, product) => sold.ProductCode)
            .Select((sold, product) => sold.ProductCode)
            .ToPageListAsync(page, pageSize, total));
        return (await WithSalesAsync(scope, await BuildItemsAsync(codes, [])), total.Value);
    }

    /// <summary>这家店在用的库存行，只取列表和汇总要的列。</summary>
    private Task<List<StoreStock>> LoadRowsAsync(string storeCode, string? supplierCode, string? keyword) =>
        _db.Queryable<StoreStock>()
            .InnerJoin<Product>((stock, product) => stock.ProductCode == product.ProductCode)
            .Where((stock, product) => stock.StoreCode == storeCode && stock.IsActive && !product.IsDeleted)
            .WhereIF(supplierCode != null, (stock, product) => product.LocalSupplierCode == supplierCode)
            .WhereIF(
                keyword != null,
                (stock, product) =>
                    product.ItemNumber!.Contains(keyword!)
                    || product.Barcode!.Contains(keyword!)
                    || product.ProductName.Contains(keyword!)
                    || SqlFunc.Subqueryable<ProductSetCode>()
                        .Where(code =>
                            code.ProductCode == stock.ProductCode && code.IsActive && !code.IsDeleted
                            && ((code.SetItemNumber!.Contains(keyword!)
                                    && SqlFunc.Length(code.SetItemNumber) != ProductSetStructure.SystemItemNumberLength)
                                || code.SetBarcode!.Contains(keyword!)))
                        .Any())
            .Select((stock, product) => new StoreStock
            {
                ProductCode = stock.ProductCode,
                SetCodeId = stock.SetCodeId,
                Source = stock.Source,
                PredictedConfidence = stock.PredictedConfidence,
                Quantity = stock.Quantity,
                IsOversold = stock.IsOversold,
                UnresolvedSalesQuantity = stock.UnresolvedSalesQuantity,
                SalesToday = stock.SalesToday,
                Sales28Days = stock.Sales28Days,
                AverageDailySales = stock.AverageDailySales,
                LastCountedAt = stock.LastCountedAt,
                LastReceivedAt = stock.LastReceivedAt,
                LastReceivedQuantity = stock.LastReceivedQuantity,
                IsActive = stock.IsActive,
            })
            .ToListAsync();

    /// <summary>按 productCodes 的顺序返回；主档里没有的、无码商品不返回。</summary>
    private async Task<List<StockItemDto>> BuildItemsAsync(IReadOnlyCollection<string> productCodes, IEnumerable<StoreStock> rows)
    {
        var products = await _reader.LoadProductsAsync(productCodes);
        var supplierNames = await _reader.LoadSupplierNamesAsync(products.Values.Select(product => product.SupplierCode));
        var rowsByProduct = rows.ToLookup(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);
        return productCodes
            .Select(code => products.GetValueOrDefault(code))
            .OfType<StockProduct>()
            .Where(product => !product.IsOpenItem)
            .Select(product => StockFigures.BuildItem(
                product,
                rowsByProduct[product.ProductCode],
                supplierNames.GetValueOrDefault(product.SupplierCode?.Trim() ?? string.Empty)))
            .ToList();
    }

    /// <summary>没有库存数据的商品没有库存行，近 28 天销量直接从每日销量里取。</summary>
    private async Task<IReadOnlyList<StockItemDto>> WithSalesAsync(StoreInventoryScope scope, IReadOnlyList<StockItemDto> items)
    {
        var stockContext = scope.StockContext;
        if (items.Count == 0 || stockContext.AverageDays <= 0)
        {
            return items;
        }
        var sales = (await _reader.LoadSalesAsync(
                scope.StoreCode, stockContext.AverageFrom, stockContext.Today.AddDays(-1), items.Select(item => item.ProductCode).ToList()))
            .GroupBy(sale => sale.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Sum(sale => sale.Quantity), StringComparer.OrdinalIgnoreCase);
        return items
            .Select(item => sales.GetValueOrDefault(item.ProductCode) is var sold && sold > 0m
                ? item with
                {
                    Sales28Days = sold,
                    AverageDailySales = Math.Round(sold / stockContext.AverageDays, 4, MidpointRounding.AwayFromZero),
                }
                : item)
            .ToList();
    }

    /// <summary>停用的子项：数字停在停用那天，留着给人查，不算进合计。</summary>
    private async Task<IReadOnlyList<StockChildDto>> LoadRetiredChildrenAsync(StockProduct product, IReadOnlyList<StoreStock> rows)
    {
        var retired = rows.Where(row => !row.IsActive && row.SetCodeId.Length > 0).ToList();
        if (retired.Count == 0)
        {
            return [];
        }
        var productCode = product.ProductCode;
        var codes = (await _db.Queryable<ProductSetCode>()
            .Where(code => code.ProductCode == productCode)
            .Select(code => new { code.SetCodeId, code.SetItemNumber, code.SetBarcode })
            .ToListAsync())
            .ToDictionary(code => code.SetCodeId, StringComparer.OrdinalIgnoreCase);
        return retired
            .Select(row =>
            {
                var code = codes.GetValueOrDefault(row.SetCodeId);
                return StockFigures.BuildChild(
                    row.SetCodeId, ProductSetStructure.ReadableItemNumber(code?.SetItemNumber), code?.SetBarcode, row);
            })
            .ToList();
    }

    private async Task<List<StoreStockMovement>> LoadProductMovementsAsync(StoreInventoryScope scope, string productCode, string? setCodeId)
    {
        var storeCode = scope.StoreCode;
        var from = scope.StockContext.WindowStart;
        return await _db.Queryable<StoreStockMovement>()
            .Where(movement => movement.StoreCode == storeCode && movement.ProductCode == productCode && movement.EffectiveAt >= from)
            .WhereIF(setCodeId != null, movement => movement.SetCodeId == setCodeId)
            .ToListAsync();
    }

    private static StockMovementDto ToDto(
        StoreInventoryScope scope, IReadOnlyList<StoreStockMovement> movements, StockDocument? document, Func<StockDocument?, string?> supplierName)
    {
        var first = movements[0];
        var at = scope.ToLocal(first.OccurredAtUtc);
        return new StockMovementDto
        {
            Id = first.MovementGuid,
            Kind = StoreInventoryCodes.MovementKind(first.MovementType),
            At = at,
            EffectiveDate = first.EffectiveAt.Date == at.Date ? null : DateOnly.FromDateTime(first.EffectiveAt),
            Quantity = movements.Sum(movement => movement.Quantity),
            DocumentType = StoreInventoryCodes.DocumentType(first.MovementType),
            // 单据后来删了就不给编号，页面只显示当时的单据号，不做成点不开的链接。盘点单不会删，一直给。
            DocumentGuid = first.MovementType == StoreStockMovementTypes.CountAdjustment ? first.SourceGuid : document?.DocumentGuid,
            DocumentNo = document?.DocumentNo ?? first.SourceNo,
            SupplierName = supplierName(document),
            Method = StoreInventoryCodes.Method(first.Method),
            OperatorName = StoreInventoryCodes.OperatorName(first.OperatorName),
            IsReversal = first.IsReversal,
            Reason = first.Reason,
            Note = first.Note,
            IsReversed = first.IsReversed,
        };
    }

    private async Task<IEnumerable<StockMovementDto>> LoadSalesRowsAsync(StoreInventoryScope scope, StockProduct product, string? setCodeId)
    {
        var stockContext = scope.StockContext;
        string[] codes = [product.ProductCode];
        if (!product.IsSet)
        {
            return (await _reader.LoadSalesAsync(scope.StoreCode, stockContext.WindowStart, stockContext.Today, codes))
                .Where(sale => sale.Quantity != 0m)
                .Select(sale => SalesRow(SaleKind, sale.Date, sale.Quantity));
        }

        var sales = await _reader.LoadSetSalesAsync(scope.StoreCode, stockContext.WindowStart, stockContext.Today, codes);
        var resolved = sales
            .Where(sale => sale.SetCodeId.Length > 0
                && (setCodeId == null || string.Equals(sale.SetCodeId, setCodeId, StringComparison.OrdinalIgnoreCase)))
            .GroupBy(sale => sale.SalesDate.Date)
            .Select(group => SalesRow(SaleKind, group.Key, group.Sum(sale => sale.Quantity)));
        // 没分出子项的单独一行：看某个子项时，只列它也在候选里的。
        var unresolved = sales
            .Where(sale => sale.SetCodeId.Length == 0)
            .Select(sale => (
                sale.SalesDate,
                Quantity: SetSaleCandidates.Parse(sale.CandidatesJson)
                    .Where(group => setCodeId == null || group.SetCodeIds.Contains(setCodeId, StringComparer.OrdinalIgnoreCase))
                    .Sum(group => group.Quantity)))
            .Select(sale => SalesRow(UnresolvedSaleKind, sale.SalesDate.Date, sale.Quantity));
        return resolved.Concat(unresolved).Where(row => row.Quantity != 0m);
    }

    /// <summary>启用日之前、没有入过库的单据：不在流水表里，列出来说明预测用了哪几次进货。新店模式不看它们。</summary>
    private async Task<IEnumerable<StockMovementDto>> LoadBeforeEnabledRowsAsync(
        StoreInventoryScope scope,
        StockProduct product,
        string? setCodeId,
        IEnumerable<StockDocument> documents,
        IReadOnlyList<StoreStockMovement> movements,
        Func<StockDocument?, string?> supplierName)
    {
        if (scope.Setting.IsNewStoreMode)
        {
            return [];
        }
        var received = movements
            .Where(movement => !movement.IsReversal && !movement.IsReversed && movement.SourceLineGuid != null)
            .Select(movement => movement.SourceLineGuid!)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var from = scope.StockContext.WindowStart;
        var candidates = documents.Where(document => document.EffectiveDate >= from && document.EffectiveDate < scope.EnabledDate).ToList();
        return (await _reader.LoadLinesAsync(candidates, [product.ProductCode]))
            .Where(line => line.Quantity != 0m && !received.Contains(line.LineGuid))
            .GroupBy(line => line.Document)
            .Select(group => (Document: group.Key, Quantity: group.Sum(line => line.Quantity * CountSlots(product, setCodeId, line, scope.Zone))))
            .Where(item => item.Quantity != 0m)
            .Select(item => new StockMovementDto
            {
                Id = $"document-{item.Document.DocumentGuid}",
                Kind = StoreInventoryCodes.MovementKind(item.Document.MovementType),
                At = item.Document.EffectiveDate,
                Quantity = item.Quantity,
                DocumentType = StoreInventoryCodes.DocumentType(item.Document.MovementType),
                DocumentGuid = item.Document.DocumentGuid,
                DocumentNo = item.Document.DocumentNo,
                SupplierName = supplierName(item.Document),
                IsBeforeEnabled = true,
            });
    }

    /// <summary>这一行进到几格库存里：套装一套是每个子项各一件；后来才加进套装的子项，之前到的整套货里没有它。</summary>
    private static int CountSlots(StockProduct product, string? setCodeId, StockDocumentLine line, TimeZoneInfo zone) =>
        product.ResolveSlots(line.Barcode).Count(slot =>
            (setCodeId == null || string.Equals(slot, setCodeId, StringComparison.OrdinalIgnoreCase))
            && !(product.Children.FirstOrDefault(child => string.Equals(child.SetCodeId, slot, StringComparison.OrdinalIgnoreCase))?.CountFrom(zone)
                > line.Document.EffectiveDate));

    private const string SaleKind = "sale";
    private const string UnresolvedSaleKind = "unresolved-sale";

    private static bool IsSale(StockMovementDto item) => item.Kind is SaleKind or UnresolvedSaleKind;

    private static StockMovementDto SalesRow(string kind, DateTime date, decimal soldQuantity) =>
        new() { Id = $"{kind}-{date:yyyyMMdd}", Kind = kind, At = date.Date, Quantity = -soldQuantity };

    /// <summary>这行小票和这个子项有没有关系：卖的就是它、整套卖的、或者没分出来但它在候选里。</summary>
    private static bool Concerns(ProductSetSaleMatch match, string setCodeId) =>
        match.Kind switch
        {
            ProductSetSaleKinds.WholeSet => true,
            ProductSetSaleKinds.Child => string.Equals(match.Child!.SetCodeId, setCodeId, StringComparison.OrdinalIgnoreCase),
            _ => match.Candidates.Any(child => string.Equals(child.SetCodeId, setCodeId, StringComparison.OrdinalIgnoreCase)),
        };

    private Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveAsync(StoreInventoryOperator op, string? storeCode) =>
        StoreInventoryScope.ResolveAsync(_db, op, storeCode, timeProvider.GetUtcNow());

    private async Task<StockProduct?> FindProductAsync(string? productCode) =>
        (await _reader.LoadProductsAsync([productCode])).Values.SingleOrDefault(product => !product.IsOpenItem);

    private static readonly StoreInventoryError ProductNotFound =
        new(404, StoreInventoryErrorCodes.ProductNotFound, "找不到这个商品，或者它不管库存");

    private static DateOnly? ToDateOnly(DateTime? value) => value is { } date ? DateOnly.FromDateTime(date) : null;

    private static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
