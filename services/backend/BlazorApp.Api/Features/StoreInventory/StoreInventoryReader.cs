using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>套装的一个子项。</summary>
/// <param name="AddedAtUtc">比主商品晚建的子项是什么时候加的；和主商品一起建的为空。</param>
internal sealed record StockProductChild(
    string SetCodeId,
    string SetProductCode,
    string? ItemNumber,
    string? Barcode,
    decimal? RetailPrice,
    DateTime? AddedAtUtc
)
{
    /// <summary>后来才加的子项，从分店当地的哪天起，到的整套货里才有它。按日期算，不按时刻：新套装常常当天建档当天出库。</summary>
    public DateTime? CountFrom(TimeZoneInfo zone) => StoreInventoryTime.ToLocal(AddedAtUtc, zone)?.Date;
}

/// <param name="Children">2 个及以上子项的套装才有；一品多码、只有 1 个子项的套装是空。</param>
/// <param name="IsOpenItem">无码商品（收银时手工输价的那种），不管库存。</param>
/// <param name="BarcodeCount">几个不同的条码共用这一个库存；套装的码归各子项，恒为 1。</param>
internal sealed record StockProduct(
    string ProductCode,
    string? ItemNumber,
    string? Barcode,
    string ProductName,
    string? ProductImage,
    string? SupplierCode,
    int? ProductType,
    decimal? RetailPrice,
    bool IsOpenItem,
    int BarcodeCount,
    IReadOnlyList<StockProductChild> Children
)
{
    public bool IsSet => Children.Count > 0;

    /// <summary>这个商品的库存分成哪几格：套装一个子项一格，其余只有空串那一格。</summary>
    public IReadOnlyList<string> SlotCodes { get; } =
        Children.Count > 0 ? Children.Select(child => child.SetCodeId).ToList() : [string.Empty];

    /// <summary>
    /// 单据上的一行进到哪几格。套装默认每个子项各加单据上的数量；行上的条码是某个子项的码、又不是主码的，只加那个子项。
    /// 主码同时也是某个子项码的按整套算：查过生产里这种行，进价绝大多数等于整套价。
    /// </summary>
    public IReadOnlyList<string> ResolveSlots(string? lineBarcode)
    {
        if (!IsSet || string.IsNullOrWhiteSpace(lineBarcode) || SameCode(Barcode, lineBarcode) || SameCode(ItemNumber, lineBarcode))
        {
            return SlotCodes;
        }
        var matched = Children
            .Where(child => SameCode(child.Barcode, lineBarcode) || SameCode(child.ItemNumber, lineBarcode))
            .Select(child => child.SetCodeId)
            .ToList();
        return matched.Count > 0 ? matched : SlotCodes;
    }

    private static bool SameCode(string? left, string? right) =>
        !string.IsNullOrWhiteSpace(left)
        && !string.IsNullOrWhiteSpace(right)
        && string.Equals(left.Trim(), right.Trim(), StringComparison.OrdinalIgnoreCase);
}

/// <summary>一张进货单，或一张已完成的仓库订单。</summary>
/// <param name="MovementType">见 <see cref="StoreStockMovementTypes"/>，只会是进货单或仓库订单。</param>
/// <param name="DocumentDate">页面上显示的单据日期：进货单的单据日期 / 仓库订单的出库日期。</param>
/// <param name="EffectiveDate">参与预测、和启用日比较用的日期：进货单填过入库日期的以它为准。</param>
/// <param name="CreatedDate">什么时候录进系统的。</param>
internal sealed record StockDocument(
    int MovementType,
    string DocumentGuid,
    string StoreCode,
    string? DocumentNo,
    string? SupplierCode,
    DateTime DocumentDate,
    DateTime EffectiveDate,
    int InboundStatus,
    DateTime? InboundDate,
    DateTime CreatedDate
)
{
    /// <summary>换一个入库日期之后的样子；没填入库日期的，有效日期就是单据日期。</summary>
    public StockDocument WithInboundDate(DateTime? inboundDate) =>
        this with { InboundDate = inboundDate, EffectiveDate = (inboundDate ?? DocumentDate).Date };
}

internal sealed record StockDocumentLine(
    StockDocument Document,
    string LineGuid,
    string? ProductCode,
    string? ItemNumber,
    string? Barcode,
    string? ProductName,
    decimal Quantity
);

internal sealed record StockDailySales(string ProductCode, DateTime Date, decimal Quantity);

/// <summary>「没分出子项」那一行的候选，存在 StoreStockSetChildDailySales.CandidatesJson。</summary>
internal sealed record SetSaleCandidates(
    [property: JsonPropertyName("c")] IReadOnlyList<string> SetCodeIds,
    [property: JsonPropertyName("q")] decimal Quantity
)
{
    public static string Serialize(IReadOnlyList<SetSaleCandidates> groups) => JsonSerializer.Serialize(groups);

    public static IReadOnlyList<SetSaleCandidates> Parse(string? json) =>
        string.IsNullOrWhiteSpace(json) ? [] : JsonSerializer.Deserialize<List<SetSaleCandidates>>(json) ?? [];
}

/// <summary>算库存要读的东西都从这里取；整店和只算几个商品走同一组查询，只是多一个商品条件。</summary>
internal sealed class StoreInventoryReader(ISqlSugarClient db)
{
    internal const int CodesPerQuery = 500;
    private const int DocumentsPerQuery = 300;
    private const string OpenItemCode = "OPENITEM";

    /// <summary>子项比主商品晚建多久才算「后来加的」；同一次建档的前后几分钟不算。</summary>
    private static readonly TimeSpan AddedLaterThreshold = TimeSpan.FromHours(24);

    /// <summary>主档里没有（或已删除）的商品编码不会出现在结果里。</summary>
    public async Task<Dictionary<string, StockProduct>> LoadProductsAsync(IEnumerable<string?> productCodes)
    {
        var result = new Dictionary<string, StockProduct>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in DistinctCodes(productCodes).Chunk(CodesPerQuery))
        {
            var codes = chunk.ToList();
            var products = await db.Queryable<Product>()
                .Where(product => !product.IsDeleted && product.ProductCode != null && codes.Contains(product.ProductCode))
                .Select(product => new
                {
                    product.ProductCode,
                    product.ItemNumber,
                    product.Barcode,
                    product.ProductName,
                    product.ProductImage,
                    product.LocalSupplierCode,
                    product.ProductType,
                    product.RetailPrice,
                    product.CreatedAt,
                })
                .ToListAsync();
            var setCodes = (await db.Queryable<ProductSetCode>()
                .Where(code => !code.IsDeleted && code.IsActive && codes.Contains(code.ProductCode))
                .ToListAsync())
                .ToLookup(code => code.ProductCode, StringComparer.OrdinalIgnoreCase);

            foreach (var product in products)
            {
                var children = ProductSetStructure.ResolveChildren(
                    product.ProductType,
                    setCodes[product.ProductCode!],
                    code => code.SetType,
                    code => ProductSetStructure.ReadableItemNumber(code.SetItemNumber) ?? code.SetBarcode,
                    code => code.SetCodeId
                );
                result[product.ProductCode!] = new StockProduct(
                    product.ProductCode!,
                    product.ItemNumber,
                    product.Barcode,
                    product.ProductName,
                    product.ProductImage,
                    product.LocalSupplierCode,
                    product.ProductType,
                    product.RetailPrice,
                    IsOpenItem(product.Barcode) || IsOpenItem(product.ItemNumber) || IsOpenItem(product.ProductName),
                    children.Count > 0
                        ? 1
                        : Math.Max(1, DistinctCodes(setCodes[product.ProductCode!].Select(code => code.SetBarcode).Append(product.Barcode)).Count),
                    children
                        .Select(child => new StockProductChild(
                            child.SetCodeId,
                            child.SetProductCode,
                            ProductSetStructure.ReadableItemNumber(child.SetItemNumber),
                            child.SetBarcode,
                            child.SetRetailPrice,
                            child.CreatedAt - product.CreatedAt > AddedLaterThreshold ? child.CreatedAt : null
                        ))
                        .ToList()
                );
            }
        }
        return result;
    }

    /// <summary>
    /// 一家店的进货单和已完成的仓库订单（只有表头）。按分店取全部再在内存里按日期筛：一家店一年只有几百张，
    /// 而进货单的有效日期要按「入库日期 → 单据日期 → 建单时间」逐级取，写进条件反而用不上索引。
    /// 不看进货单的流程状态：现在的进货单一直停在草稿。
    /// </summary>
    public async Task<List<StockDocument>> LoadDocumentsAsync(string storeCode)
    {
        var invoices = await db.Queryable<StoreLocalSupplierInvoice>()
            .Where(invoice => invoice.StoreCode == storeCode && !invoice.IsDeleted)
            .Select(invoice => new
            {
                invoice.InvoiceGUID,
                invoice.InvoiceNo,
                invoice.SupplierCode,
                invoice.OrderDate,
                invoice.InboundDate,
                invoice.InboundStatus,
                invoice.CreatedAt,
            })
            .ToListAsync();
        var orders = await db.Queryable<WareHouseOrder>()
            .Where(order => order.StoreCode == storeCode && order.FlowStatus == CompletedOrderStatus && !order.IsDeleted)
            .Select(order => new
            {
                order.OrderGUID,
                order.OrderNo,
                order.OrderDate,
                order.OutboundDate,
                order.InboundStatus,
                order.CreatedAt,
            })
            .ToListAsync();

        return invoices
            .Select(invoice => FromInvoice(
                invoice.InvoiceGUID, storeCode, invoice.InvoiceNo, invoice.SupplierCode,
                invoice.OrderDate, invoice.InboundDate, invoice.InboundStatus, invoice.CreatedAt))
            .Concat(orders.Select(order => FromOrder(
                order.OrderGUID, storeCode, order.OrderNo, order.OrderDate, order.OutboundDate, order.InboundStatus, order.CreatedAt)))
            .ToList();
    }

    /// <summary>按编号取单据，不限分店：没删除的进货单，或已完成的仓库订单。</summary>
    public async Task<List<StockDocument>> LoadDocumentsAsync(int movementType, IReadOnlyCollection<string> documentGuids)
    {
        var result = new List<StockDocument>();
        foreach (var chunk in documentGuids.Chunk(DocumentsPerQuery))
        {
            var guids = chunk.ToList();
            result.AddRange(movementType == StoreStockMovementTypes.SupplierInvoice
                ? (await db.Queryable<StoreLocalSupplierInvoice>()
                    .Where(invoice => guids.Contains(invoice.InvoiceGUID) && !invoice.IsDeleted)
                    .ToListAsync())
                    .Select(FromInvoice)
                : (await db.Queryable<WareHouseOrder>()
                    .Where(order => guids.Contains(order.OrderGUID) && order.FlowStatus == CompletedOrderStatus && !order.IsDeleted)
                    .ToListAsync())
                    .Select(FromOrder));
        }
        return result;
    }

    /// <summary>仓库订单「已完成」，只有这时才有实发数。</summary>
    internal const int CompletedOrderStatus = 2;

    public static StockDocument FromInvoice(StoreLocalSupplierInvoice invoice) =>
        FromInvoice(
            invoice.InvoiceGUID, invoice.StoreCode ?? string.Empty, invoice.InvoiceNo, invoice.SupplierCode,
            invoice.OrderDate, invoice.InboundDate, invoice.InboundStatus, invoice.CreatedAt);

    public static StockDocument FromOrder(WareHouseOrder order) =>
        FromOrder(
            order.OrderGUID, order.StoreCode ?? string.Empty, order.OrderNo,
            order.OrderDate, order.OutboundDate, order.InboundStatus, order.CreatedAt);

    private static StockDocument FromInvoice(
        string guid, string storeCode, string? no, string? supplierCode,
        DateTime? orderDate, DateTime? inboundDate, int? inboundStatus, DateTime createdAt) =>
        new(
            StoreStockMovementTypes.SupplierInvoice, guid, storeCode, no, supplierCode,
            (orderDate ?? createdAt).Date, (inboundDate ?? orderDate ?? createdAt).Date, inboundStatus ?? 0, inboundDate, createdAt.Date);

    private static StockDocument FromOrder(
        string guid, string storeCode, string? no,
        DateTime? orderDate, DateTime? outboundDate, int? inboundStatus, DateTime createdAt)
    {
        var date = (outboundDate ?? orderDate ?? createdAt).Date;
        return new(
            StoreStockMovementTypes.WarehouseOrder, guid, storeCode, no, null, date, date, inboundStatus ?? 0, null, createdAt.Date);
    }

    public async Task<List<StockDocumentLine>> LoadLinesAsync(
        IEnumerable<StockDocument> documents,
        IReadOnlyCollection<string>? productCodes = null
    )
    {
        var result = new List<StockDocumentLine>();
        foreach (var group in documents.GroupBy(document => document.MovementType))
        {
            foreach (var chunk in group.Chunk(DocumentsPerQuery))
            {
                var byGuid = chunk.ToDictionary(document => document.DocumentGuid, StringComparer.OrdinalIgnoreCase);
                var guids = byGuid.Keys.ToList();
                foreach (var codes in CodeChunks(productCodes))
                {
                    result.AddRange(group.Key == StoreStockMovementTypes.SupplierInvoice
                        ? await LoadInvoiceLinesAsync(byGuid, guids, codes)
                        : await LoadOrderLinesAsync(byGuid, guids, codes));
                }
            }
        }
        return result;
    }

    private async Task<IEnumerable<StockDocumentLine>> LoadInvoiceLinesAsync(
        Dictionary<string, StockDocument> byGuid, List<string> guids, List<string>? codes)
    {
        var rows = await db.Queryable<StoreLocalSupplierInvoiceDetails>()
            .Where(line => !line.IsDeleted && line.InvoiceGUID != null && guids.Contains(line.InvoiceGUID))
            .WhereIF(codes != null, line => line.ProductCode != null && codes!.Contains(line.ProductCode))
            .Select(line => new
            {
                line.DetailGUID,
                line.InvoiceGUID,
                line.ProductCode,
                line.ItemNumber,
                line.Barcode,
                line.ProductName,
                line.Quantity,
            })
            .ToListAsync();
        // 进货单上能存四位小数，库存只记两位：读进来就统一，入库、预测、页面上看到的才是同一个数。
        return rows.Select(line => new StockDocumentLine(
            byGuid[line.InvoiceGUID!], line.DetailGUID, Normalize(line.ProductCode), line.ItemNumber, line.Barcode, line.ProductName,
            Math.Round(line.Quantity ?? 0m, 2, MidpointRounding.AwayFromZero)));
    }

    private async Task<IEnumerable<StockDocumentLine>> LoadOrderLinesAsync(
        Dictionary<string, StockDocument> byGuid, List<string> guids, List<string>? codes)
    {
        var rows = await db.Queryable<WareHouseOrderDetails>()
            .Where(line => !line.IsDeleted && line.OrderGUID != null && guids.Contains(line.OrderGUID))
            .WhereIF(codes != null, line => line.ProductCode != null && codes!.Contains(line.ProductCode))
            .Select(line => new { line.DetailGUID, line.OrderGUID, line.ProductCode, line.Quantity, line.AllocQuantity })
            .ToListAsync();
        // 实发数；没有实发数的按订货数。退货行的实发数是负的。
        return rows.Select(line => new StockDocumentLine(
            byGuid[line.OrderGUID!], line.DetailGUID, Normalize(line.ProductCode), null, null, null,
            line.AllocQuantity ?? line.Quantity ?? 0m));
    }

    /// <summary>流水：已经被撤销的（看 IsReversed）、撤销产生的反向记录（看 IsReversal）都在里面，由算库存的那边挑。</summary>
    public async Task<List<StoreStockMovement>> LoadMovementsAsync(
        string storeCode, DateTime from, IReadOnlyCollection<string>? productCodes = null)
    {
        var result = new List<StoreStockMovement>();
        foreach (var codes in CodeChunks(productCodes))
        {
            result.AddRange(await db.Queryable<StoreStockMovement>()
                .Where(movement => movement.StoreCode == storeCode && movement.EffectiveAt >= from)
                .WhereIF(codes != null, movement => codes!.Contains(movement.ProductCode))
                .ToListAsync());
        }
        return result;
    }

    /// <summary>
    /// 生效的盘点行（盘点单已提交、没作废），按商品编码。只留推算现在的库存用得上的（<see cref="StockCountTrack.Relevant"/>）；
    /// 要看从前某一刻起每次盘点的情形，给 since。
    /// </summary>
    public async Task<Dictionary<string, List<StockCount>>> LoadCountsAsync(
        string storeCode, IReadOnlyCollection<string>? productCodes = null, DateTime? since = null)
    {
        var result = new Dictionary<string, List<StockCount>>(StringComparer.OrdinalIgnoreCase);
        foreach (var codes in CodeChunks(productCodes))
        {
            var lines = await db.Queryable<StoreStockCountLine>()
                .Where(line => line.StoreCode == storeCode && line.IsEffective)
                .WhereIF(codes != null, line => codes!.Contains(line.ProductCode))
                .Select(line => new StoreStockCountLine
                {
                    LineGuid = line.LineGuid,
                    AreaGuid = line.AreaGuid,
                    ProductCode = line.ProductCode,
                    SetCodeId = line.SetCodeId,
                    ShelfQuantity = line.ShelfQuantity,
                    BoxQuantity = line.BoxQuantity,
                    CountedAt = line.CountedAt,
                    SalesBeforeOnDay = line.SalesBeforeOnDay,
                    SalesAfterOnDay = line.SalesAfterOnDay,
                    AreaClosedAt = line.AreaClosedAt,
                })
                .ToListAsync();
            foreach (var product in lines.GroupBy(line => line.ProductCode, StringComparer.OrdinalIgnoreCase))
            {
                result[product.Key] = StockCountTrack.Relevant(product.Select(ToStockCount), since).ToList();
            }
        }
        return result;
    }

    public static StockCount ToStockCount(StoreStockCountLine line) =>
        new(
            line.SetCodeId,
            line.LineGuid,
            line.AreaGuid,
            line.CountedAt,
            line.ShelfQuantity,
            line.BoxQuantity,
            line.SalesBeforeOnDay,
            line.SalesAfterOnDay,
            line.AreaClosedAt);

    /// <summary>每日销量统计。同一个商品一天可能按供应商拆成几行，要加总。</summary>
    public async Task<List<StockDailySales>> LoadSalesAsync(
        string storeCode, DateTime from, DateTime through, IReadOnlyCollection<string>? productCodes = null)
    {
        // 已经在写库存的事务里时，当前连接改不了隔离级别，另开一条连接读。
        if (db.Ado.Transaction == null || db.CurrentConnectionConfig.DbType != DbType.SqlServer)
        {
            return await ReadAsync(db);
        }
        using var separate = db.CopyNew();
        separate.Ado.CommandTimeOut = db.Ado.CommandTimeOut;
        return await ReadAsync(separate);

        Task<List<StockDailySales>> ReadAsync(ISqlSugarClient client) =>
            SqlServerSnapshotRead.ExecuteAsync(client, async () =>
            {
                var result = new List<StockDailySales>();
                foreach (var codes in CodeChunks(productCodes))
                {
                    var rows = await client.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                        .Where(sale => sale.BranchCode == storeCode && sale.Date >= from && sale.Date <= through)
                        .WhereIF(codes != null, sale => codes!.Contains(sale.ProductCode))
                        .GroupBy(sale => new { sale.ProductCode, sale.Date })
                        .Select(sale => new { sale.ProductCode, sale.Date, Quantity = SqlFunc.AggregateSum(sale.TotalQuantity) })
                        .ToListAsync();
                    result.AddRange(rows.Select(row => new StockDailySales(row.ProductCode, row.Date.Date, row.Quantity)));
                }
                return result;
            });
    }

    /// <summary>套装子项的每日销量；SetCodeId 为空串的是「没分出子项」。</summary>
    public async Task<List<StoreStockSetChildDailySales>> LoadSetSalesAsync(
        string storeCode, DateTime from, DateTime through, IReadOnlyCollection<string>? productCodes = null)
    {
        var result = new List<StoreStockSetChildDailySales>();
        foreach (var codes in CodeChunks(productCodes))
        {
            result.AddRange(await db.Queryable<StoreStockSetChildDailySales>()
                .Where(sale => sale.StoreCode == storeCode && sale.SalesDate >= from && sale.SalesDate <= through)
                .WhereIF(codes != null, sale => codes!.Contains(sale.ProductCode))
                .ToListAsync());
        }
        return result;
    }

    public async Task<List<StoreStock>> LoadStocksAsync(string storeCode, IReadOnlyCollection<string>? productCodes = null)
    {
        var result = new List<StoreStock>();
        foreach (var codes in CodeChunks(productCodes))
        {
            result.AddRange(await db.Queryable<StoreStock>()
                .Where(stock => stock.StoreCode == storeCode)
                .WhereIF(codes != null, stock => codes!.Contains(stock.ProductCode))
                .ToListAsync());
        }
        return result;
    }

    /// <summary>半年内卖过、但没有库存数据的商品（没有进货记录，也没盘过）。整店重算数个数、库存页列明细，用同一个查询。</summary>
    public ISugarQueryable<UntrackedStockRow, Product> QueryUntracked(string storeCode, DateTime from, DateTime through) =>
        db.Queryable<ProductStoreDailySalesStatistic>()
            .Where(sale => sale.BranchCode == storeCode && sale.Date >= from && sale.Date <= through)
            .GroupBy(sale => sale.ProductCode)
            .Having(sale => SqlFunc.AggregateSum(sale.TotalQuantity) > 0)
            .Select(sale => new UntrackedStockRow
            {
                ProductCode = sale.ProductCode,
                SalesQuantity = SqlFunc.AggregateSum(sale.TotalQuantity),
            })
            .MergeTable()
            .InnerJoin<Product>((sold, product) => sold.ProductCode == product.ProductCode)
            .Where((sold, product) =>
                !product.IsDeleted
                && !SqlFunc.Subqueryable<StoreStock>()
                    .Where(stock => stock.StoreCode == storeCode && stock.ProductCode == sold.ProductCode && stock.IsActive)
                    .Any()
                && SqlFunc.ToUpper(SqlFunc.Replace(SqlFunc.IsNull(product.Barcode, ""), " ", "")) != OpenItemCode
                && SqlFunc.ToUpper(SqlFunc.Replace(SqlFunc.IsNull(product.ItemNumber, ""), " ", "")) != OpenItemCode
                && SqlFunc.ToUpper(SqlFunc.Replace(SqlFunc.IsNull(product.ProductName, ""), " ", "")) != OpenItemCode);

    /// <summary>供应商编码 → 名称；没有名称的不在结果里。</summary>
    public async Task<Dictionary<string, string>> LoadSupplierNamesAsync(IEnumerable<string?> supplierCodes)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in DistinctCodes(supplierCodes).Chunk(CodesPerQuery))
        {
            var codes = chunk.ToList();
            var suppliers = await db.Queryable<HBLocalSupplier>()
                .Where(supplier => !supplier.IsDeleted && codes.Contains(supplier.LocalSupplierCode))
                .Select(supplier => new { supplier.LocalSupplierCode, supplier.Name })
                .ToListAsync();
            foreach (var supplier in suppliers.Where(supplier => !string.IsNullOrWhiteSpace(supplier.Name)))
            {
                result[supplier.LocalSupplierCode.Trim()] = supplier.Name.Trim();
            }
        }
        return result;
    }

    internal static bool IsOpenItem(string? value) =>
        string.Equals(value?.Replace(" ", string.Empty), OpenItemCode, StringComparison.OrdinalIgnoreCase);

    internal static List<string> DistinctCodes(IEnumerable<string?> codes) =>
        codes
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Select(code => code!.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

    /// <summary>空 = 不按商品筛，只查一次；否则每 500 个商品一批。</summary>
    private static IEnumerable<List<string>?> CodeChunks(IReadOnlyCollection<string>? productCodes) =>
        productCodes?.Chunk(CodesPerQuery).Select(chunk => (List<string>?)chunk.ToList()) ?? new List<string>?[] { null };

    private static string? Normalize(string? code) => string.IsNullOrWhiteSpace(code) ? null : code.Trim();
}

public sealed class UntrackedStockRow
{
    public string ProductCode { get; set; } = string.Empty;
    public int SalesQuantity { get; set; }
}
