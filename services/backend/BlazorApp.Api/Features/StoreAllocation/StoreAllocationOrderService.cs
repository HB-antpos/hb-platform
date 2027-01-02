using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreAllocation;

public interface IStoreAllocationOrderService
{
    /// <summary>
    /// 生成配货单：一次请求里每家店一张已提交的仓库订单，来源标「总部配货」，整批在一个事务里。
    /// 同一个防重复提交号再来一次，返回第一次生成的那一批，不会建第二遍。
    /// </summary>
    Task<StoreAllocationResult<StoreAllocationBatchDto>> CreateOrdersAsync(StoreAllocationActor actor, CreateStoreAllocationRequest? request);

    /// <summary>最近生成过的配货单，新的在前。</summary>
    Task<StoreAllocationResult<StoreAllocationBatchPageDto>> GetBatchesAsync(int page, int pageSize);
}

/// <summary>校验过、整理好的一次提交。</summary>
internal sealed record StoreAllocationSubmission(
    string ClientRequestId,
    string RequestHash,
    string? Remarks,
    IReadOnlyList<StoreAllocationSubmissionStore> Stores
);

internal sealed record StoreAllocationSubmissionStore(string StoreCode, IReadOnlyList<StoreAllocationSubmissionLine> Lines);

/// <summary>一格：RetailPrice 是仓库商品档案里的零售价（订单行的 OEMPrice），ImportPrice 是档案里的进口价。</summary>
internal sealed record StoreAllocationSubmissionLine(string ProductCode, decimal Quantity, decimal RetailPrice, decimal ImportPrice);

/// <summary>
/// 生成配货单（方案 3.10）。配货单就是一张普通的已提交仓库订单，只多一个来源标记：
/// 行上「订货数量」是总部配的数量、「配货数量」留空，和分店自己下的单同形，之后照常拣货、打包、签收，分店签收后入库。
/// 不走分店下单的那几道闸门（购物车、Preorder 必须先完成、暂停供货不能订）：那些管的是分店自己订货，总部配货不受限。
/// </summary>
internal sealed class StoreAllocationOrderService(
    SqlSugarContext context,
    IStoreAllocationGate gate,
    IOrderNumberGenerator orderNumbers,
    TimeProvider timeProvider,
    ILogger<StoreAllocationOrderService> logger
) : IStoreAllocationOrderService
{
    /// <summary>一次最多多少格（一个商品一家店算一格）。</summary>
    internal const int MaxLines = 5000;

    /// <summary>一格最多配多少。</summary>
    internal const decimal MaxQuantity = 99999m;
    private const int MaxRemarksLength = 500;
    private const int MaxBatchPageSize = 50;
    private const int CodesPerQuery = 500;

    /// <summary>仓库订单「已提交」：拣货列表从这个状态开始能看到。</summary>
    private const int SubmittedFlowStatus = 1;

    /// <summary>
    /// 写在每张配货单备注最前面。分店的订单列表、员工 App、拣货端都还不认来源标记，靠这句话看出这张单是总部配的；
    /// 中英文都写：门店和仓库两种语言的人都会看到。
    /// </summary>
    internal const string RemarksPrefix = "HQ allocation 总部配货";

    private readonly ISqlSugarClient _db = context.Db;

    public async Task<StoreAllocationResult<StoreAllocationBatchDto>> CreateOrdersAsync(
        StoreAllocationActor actor, CreateStoreAllocationRequest? request)
    {
        if (!await gate.IsAvailableAsync())
        {
            return Fail(409, StoreAllocationErrorCodes.NotAvailable, "还没有分店启用库存，仓库配货暂时不能用");
        }

        var parsed = Parse(request);
        if (parsed.Error != null)
        {
            return parsed.Error;
        }

        // 同一个提交号已经生成过：直接拿回那一批。放在查分店、查商品之前：重试时哪怕商品后来被删了，也要能拿回第一次的结果。
        if (await ReplayAsync(parsed.ClientRequestId, parsed.RequestHash) is { } replayed)
        {
            return replayed;
        }

        var resolved = await ResolveAsync(parsed);
        if (resolved.Error != null)
        {
            return resolved.Error;
        }

        return await InsertAsync(actor, resolved.Submission!);
    }

    /// <summary>
    /// 把整批订单写进去。批次行最先插：提交号上有唯一索引，两个一样的请求同时到时，后到的那个在这里就会撞上，
    /// 整个事务回滚，再把先到的那一批读出来返回——不会出现两边都检查过「没有」、然后各建一遍。
    /// </summary>
    internal async Task<StoreAllocationResult<StoreAllocationBatchDto>> InsertAsync(
        StoreAllocationActor actor, StoreAllocationSubmission submission)
    {
        var utcNow = timeProvider.GetUtcNow().UtcDateTime;
        // 订单日期沿用仓库订单现有的口径：服务器本地时间。
        var orderDate = timeProvider.GetLocalNow().DateTime;
        var actorName = string.IsNullOrWhiteSpace(actor.Name) ? "System" : actor.Name.Trim();
        var loginName = string.IsNullOrWhiteSpace(actor.LoginName) ? "System" : actor.LoginName.Trim();
        var batch = new StoreAllocationBatch
        {
            BatchGuid = UuidHelper.GenerateUuid7(),
            ClientRequestId = submission.ClientRequestId,
            RequestHash = submission.RequestHash,
            StoreCount = submission.Stores.Count,
            LineCount = submission.Stores.Sum(store => store.Lines.Count),
            TotalQuantity = submission.Stores.Sum(store => store.Lines.Sum(line => line.Quantity)),
            CreatedByUserGuid = actor.UserGuid,
            CreatedByName = actorName,
            CreatedAtUtc = utcNow,
        };
        var remarks = submission.Remarks == null ? RemarksPrefix : $"{RemarksPrefix}: {submission.Remarks}";

        await _db.Ado.BeginTranAsync();
        try
        {
            await _db.Insertable(batch).ExecuteCommandAsync();

            var batchOrders = new List<StoreAllocationBatchOrder>(submission.Stores.Count);
            foreach (var store in submission.Stores)
            {
                var order = new WareHouseOrder
                {
                    OrderGUID = UuidHelper.GenerateUuid7(),
                    StoreCode = store.StoreCode,
                    OrderNo = await orderNumbers.GetNextOrderNoAsync(),
                    OrderDate = orderDate,
                    FlowStatus = SubmittedFlowStatus,
                    SourceType = WareHouseOrderSources.HqAllocation,
                    ShippingFee = 0,
                    Remarks = remarks,
                    IsDeleted = false,
                    CreatedAt = orderDate,
                    UpdatedAt = orderDate,
                    CreatedBy = loginName,
                    UpdatedBy = loginName,
                };
                // 和分店下单同形：订货数量 = 配的数量，配货数量留空，等拣货提交时再写；金额按档案价 × 数量。
                var details = store.Lines
                    .Select(line => new WareHouseOrderDetails
                    {
                        DetailGUID = UuidHelper.GenerateUuid7(),
                        OrderGUID = order.OrderGUID,
                        StoreCode = store.StoreCode,
                        ProductCode = line.ProductCode,
                        Quantity = line.Quantity,
                        OEMPrice = line.RetailPrice,
                        OEMAmount = line.RetailPrice * line.Quantity,
                        ImportPrice = line.ImportPrice,
                        ImportAmount = line.ImportPrice * line.Quantity,
                        IsDeleted = false,
                        CreatedAt = orderDate,
                        UpdatedAt = orderDate,
                        CreatedBy = loginName,
                        UpdatedBy = loginName,
                    })
                    .ToList();
                order.OEMTotalAmount = details.Sum(detail => detail.OEMAmount ?? 0m);
                order.ImportTotalAmount = details.Sum(detail => detail.ImportAmount ?? 0m);

                await _db.Insertable(order).ExecuteCommandAsync();
                await _db.Insertable(details).ExecuteCommandAsync();
                batchOrders.Add(new StoreAllocationBatchOrder
                {
                    BatchGuid = batch.BatchGuid,
                    StoreCode = store.StoreCode,
                    OrderGUID = order.OrderGUID,
                    OrderNo = order.OrderNo,
                    LineCount = details.Count,
                    Quantity = store.Lines.Sum(line => line.Quantity),
                });
            }

            await _db.Insertable(batchOrders).ExecuteCommandAsync();
            await _db.Ado.CommitTranAsync();
        }
        catch (Exception exception)
        {
            await _db.Ado.RollbackTranAsync();
            if (SqlErrorClassifier.IsUniqueViolation(exception)
                && await ReplayAsync(submission.ClientRequestId, submission.RequestHash) is { } replayed)
            {
                return replayed;
            }
            throw;
        }

        logger.LogInformation(
            "生成配货单: Batch={BatchGuid}, Stores={StoreCount}, Lines={LineCount}, Quantity={TotalQuantity}, By={UserGuid}",
            batch.BatchGuid, batch.StoreCount, batch.LineCount, batch.TotalQuantity, actor.UserGuid);
        var created = (await ToDtosAsync([batch], duplicate: false))[0];
        // 走到这里整批已经提交、事务已经结束，要返回的结果也取好了。把这几家店订货推荐里这批商品当场刷新：
        // 它们从现在起算已订未到，分店当天不会照着推荐把总部已经配的货再订一遍。
        // 这一步自己不抛异常、不改上面的结果；没启用库存的店只读一下开关；整批一个总时限，到点就收手。
        // 重复提交拿回第一次结果的那两条路不走这里，重放保持只读：第一次生成时已经刷过；
        // 没刷上的、上面取返回值失败而没来得及刷的，都等第二天清晨整店重算。
        await new StoreReorderOrderSubmittedListener(_db, timeProvider, logger)
            .OrdersSubmittedAsync(created.Orders.Select(order => ((string?)order.StoreCode, (string?)order.OrderGuid)).ToList());
        return StoreAllocationResult<StoreAllocationBatchDto>.Ok(created);
    }

    public async Task<StoreAllocationResult<StoreAllocationBatchPageDto>> GetBatchesAsync(int page, int pageSize)
    {
        if (!await gate.IsAvailableAsync())
        {
            return StoreAllocationResult<StoreAllocationBatchPageDto>.Fail(
                409, StoreAllocationErrorCodes.NotAvailable, "还没有分店启用库存，仓库配货暂时不能用");
        }

        page = Math.Max(1, page);
        pageSize = pageSize <= 0 ? 20 : Math.Min(pageSize, MaxBatchPageSize);
        // 只列已经提交的批次：正在生成、还没提交的那一批不该带着一半的订单出现在记录里。
        var (items, count) = await SqlServerSnapshotRead.ExecuteAsync(_db, async () =>
        {
            RefAsync<int> total = 0;
            var batches = await _db.Queryable<StoreAllocationBatch>().With(SqlWith.Null)
                .OrderBy(batch => batch.CreatedAtUtc, OrderByType.Desc)
                .OrderBy(batch => batch.BatchGuid, OrderByType.Desc)
                .ToPageListAsync(page, pageSize, total);
            return (await ToDtosAsync(batches, duplicate: false), total.Value);
        });
        return StoreAllocationResult<StoreAllocationBatchPageDto>.Ok(new StoreAllocationBatchPageDto(items, count, page, pageSize));
    }

    // ---- 校验 ----

    private sealed record ParsedRequest(
        StoreAllocationResult<StoreAllocationBatchDto>? Error,
        string ClientRequestId,
        string RequestHash,
        string? Remarks,
        IReadOnlyList<(string StoreCode, string ProductCode, decimal Quantity)> Lines
    );

    /// <summary>只看请求本身对不对，不查库。</summary>
    private static ParsedRequest Parse(CreateStoreAllocationRequest? request)
    {
        ParsedRequest Invalid(string message) =>
            new(Fail(400, StoreAllocationErrorCodes.InvalidRequest, message), string.Empty, string.Empty, null, []);

        var requestId = request?.ClientRequestId?.Trim();
        if (string.IsNullOrEmpty(requestId) || !Guid.TryParse(requestId, out var parsedId))
        {
            return Invalid("缺少防重复提交号");
        }
        var remarks = string.IsNullOrWhiteSpace(request!.Remarks) ? null : request.Remarks.Trim();
        if (remarks is { Length: > MaxRemarksLength })
        {
            return Invalid($"备注最多 {MaxRemarksLength} 字");
        }
        if (request.Lines is not { Count: > 0 })
        {
            return Invalid("还没有填配货数量");
        }
        if (request.Lines.Count > MaxLines)
        {
            return Invalid($"一次最多配 {MaxLines} 格，请分几次生成");
        }

        var lines = new List<(string StoreCode, string ProductCode, decimal Quantity)>(request.Lines.Count);
        var seen = new HashSet<(string, string)>();
        foreach (var line in request.Lines)
        {
            var storeCode = line?.StoreCode?.Trim();
            var productCode = line?.ProductCode?.Trim();
            if (string.IsNullOrEmpty(storeCode) || string.IsNullOrEmpty(productCode))
            {
                return Invalid("有一格没有分店或商品");
            }
            var quantity = line!.Quantity;
            if (quantity <= 0m || quantity > MaxQuantity || decimal.Truncate(quantity) != quantity)
            {
                return Invalid($"配货数量要是 1 到 {MaxQuantity:0} 之间的整数");
            }
            if (!seen.Add((storeCode.ToUpperInvariant(), productCode.ToUpperInvariant())))
            {
                return Invalid("同一家店同一个商品出现了两次");
            }
            lines.Add((storeCode, productCode, decimal.Truncate(quantity)));
        }

        return new ParsedRequest(null, parsedId.ToString("D"), Hash(remarks, lines), remarks, lines);
    }

    /// <summary>这次提交内容的指纹：和顺序、大小写无关，数量或备注变了就不一样。</summary>
    private static string Hash(string? remarks, IReadOnlyList<(string StoreCode, string ProductCode, decimal Quantity)> lines)
    {
        var text = new StringBuilder(remarks ?? string.Empty).Append('\n');
        foreach (var line in lines
            .Select(line => (Store: line.StoreCode.ToUpperInvariant(), Product: line.ProductCode.ToUpperInvariant(), line.Quantity))
            .OrderBy(line => line.Store, StringComparer.Ordinal)
            .ThenBy(line => line.Product, StringComparer.Ordinal))
        {
            text.Append(line.Store).Append('\t').Append(line.Product).Append('\t')
                .Append(line.Quantity.ToString("0", CultureInfo.InvariantCulture)).Append('\n');
        }
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())));
    }

    /// <summary>对上分店和仓库商品：分店要在营业，商品要在仓库商品档案和主档里都有。编码用库里存的写法。</summary>
    private async Task<(StoreAllocationResult<StoreAllocationBatchDto>? Error, StoreAllocationSubmission? Submission)> ResolveAsync(
        ParsedRequest parsed)
    {
        var storeCodes = parsed.Lines.Select(line => line.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var stores = (await _db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted && storeCodes.Contains(store.StoreCode))
            .Select(store => store.StoreCode)
            .ToListAsync())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToDictionary(code => code, StringComparer.OrdinalIgnoreCase);
        var missingStores = storeCodes.Where(code => !stores.ContainsKey(code)).ToList();
        if (missingStores.Count > 0)
        {
            return (Fail(404, StoreAllocationErrorCodes.StoreNotFound, $"分店不存在或已停用：{Preview(missingStores)}"), null);
        }

        var productCodes = parsed.Lines.Select(line => line.ProductCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var products = new Dictionary<string, ProductPrice>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in productCodes.Chunk(CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await _db.Queryable<WarehouseProduct>()
                .InnerJoin<Product>((warehouse, product) => warehouse.ProductCode == product.ProductCode)
                .Where((warehouse, product) => !warehouse.IsDeleted && !product.IsDeleted && codes.Contains(warehouse.ProductCode))
                .Select((warehouse, product) => new ProductPrice
                {
                    ProductCode = warehouse.ProductCode,
                    RetailPrice = warehouse.OEMPrice,
                    ImportPrice = warehouse.ImportPrice,
                })
                .ToListAsync();
            foreach (var row in rows)
            {
                products[row.ProductCode] = row;
            }
        }
        var missingProducts = productCodes.Where(code => !products.ContainsKey(code)).ToList();
        if (missingProducts.Count > 0)
        {
            return (Fail(404, StoreAllocationErrorCodes.ProductNotFound, $"仓库商品里找不到：{Preview(missingProducts)}"), null);
        }

        var submissionStores = parsed.Lines
            .GroupBy(line => stores[line.StoreCode], StringComparer.OrdinalIgnoreCase)
            .OrderBy(group => group.Key, StringComparer.OrdinalIgnoreCase)
            .Select(group => new StoreAllocationSubmissionStore(
                group.Key,
                group
                    .Select(line =>
                    {
                        var product = products[line.ProductCode];
                        return new StoreAllocationSubmissionLine(
                            product.ProductCode, line.Quantity, product.RetailPrice ?? 0m, product.ImportPrice ?? 0m);
                    })
                    .OrderBy(line => line.ProductCode, StringComparer.OrdinalIgnoreCase)
                    .ToList()))
            .ToList();
        return (null, new StoreAllocationSubmission(parsed.ClientRequestId, parsed.RequestHash, parsed.Remarks, submissionStores));
    }

    // ---- 重复提交 ----

    /// <summary>
    /// 这个提交号生成过没有：内容一样就返回那一批（标成重复），内容不一样就拒绝；没生成过返回空。
    /// 只认已经提交的批次。生产上事务外的查询默认带 NOLOCK：另一个一样的请求正写到一半时，会读到它还没提交的批次行，
    /// 那一批可能只写了几家店，也可能随后整批回滚。所以放进快照事务里读、并去掉 NOLOCK；
    /// 读不到就照常往下走去插批次行，在提交号的唯一索引上等先到的那个请求提交或回滚。
    /// </summary>
    private async Task<StoreAllocationResult<StoreAllocationBatchDto>?> ReplayAsync(string clientRequestId, string requestHash)
    {
        var (existing, dto) = await SqlServerSnapshotRead.ExecuteAsync(_db, async () =>
        {
            var batch = await _db.Queryable<StoreAllocationBatch>().With(SqlWith.Null)
                .FirstAsync(item => item.ClientRequestId == clientRequestId);
            return batch == null
                ? ((StoreAllocationBatch?)null, (StoreAllocationBatchDto?)null)
                : (batch, (await ToDtosAsync([batch], duplicate: true))[0]);
        });
        if (existing == null)
        {
            return null;
        }
        return string.Equals(existing.RequestHash, requestHash, StringComparison.OrdinalIgnoreCase)
            ? StoreAllocationResult<StoreAllocationBatchDto>.Ok(dto!)
            : Fail(409, StoreAllocationErrorCodes.RequestIdReused, "这次提交和上一次用了同一个提交号、内容却不一样，请刷新页面后重新生成");
    }

    private async Task<List<StoreAllocationBatchDto>> ToDtosAsync(IReadOnlyList<StoreAllocationBatch> batches, bool duplicate)
    {
        if (batches.Count == 0)
        {
            return [];
        }
        var batchGuids = batches.Select(batch => batch.BatchGuid).ToList();
        var orders = (await _db.Queryable<StoreAllocationBatchOrder>().With(SqlWith.Null)
            .Where(order => batchGuids.Contains(order.BatchGuid))
            .ToListAsync())
            .ToLookup(order => order.BatchGuid, StringComparer.OrdinalIgnoreCase);
        var storeCodes = orders.SelectMany(group => group).Select(order => order.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var storeNames = storeCodes.Count == 0
            ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            : (await _db.Queryable<Store>()
                .Where(store => !store.IsDeleted && storeCodes.Contains(store.StoreCode))
                .Select(store => new { store.StoreCode, store.StoreName })
                .ToListAsync())
                .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(store => store.StoreCode, store => store.StoreName, StringComparer.OrdinalIgnoreCase);

        return batches
            .Select(batch => new StoreAllocationBatchDto(
                batch.BatchGuid,
                duplicate,
                batch.StoreCount,
                batch.LineCount,
                batch.TotalQuantity,
                batch.CreatedByName,
                DateTime.SpecifyKind(batch.CreatedAtUtc, DateTimeKind.Utc),
                orders[batch.BatchGuid]
                    .OrderBy(order => order.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .Select(order => new StoreAllocationOrderDto(
                        order.StoreCode,
                        storeNames.GetValueOrDefault(order.StoreCode),
                        order.OrderGUID,
                        order.OrderNo,
                        order.LineCount,
                        order.Quantity))
                    .ToList()))
            .ToList();
    }

    private static string Preview(IReadOnlyList<string> codes) =>
        codes.Count <= 5 ? string.Join("、", codes) : $"{string.Join("、", codes.Take(5))} 等 {codes.Count} 个";

    private static StoreAllocationResult<StoreAllocationBatchDto> Fail(int statusCode, string errorCode, string message) =>
        StoreAllocationResult<StoreAllocationBatchDto>.Fail(statusCode, errorCode, message);

    private sealed class ProductPrice
    {
        public string ProductCode { get; set; } = string.Empty;
        public decimal? RetailPrice { get; set; }
        public decimal? ImportPrice { get; set; }
    }
}
