using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>入库单据的读接口（方案第 5 节「入库」那一组）。入库和撤销在 <see cref="IStoreInventoryReceiptService"/>。</summary>
public interface IStoreInventoryReceiptQueryService
{
    Task<StoreInventoryResult<ReceiptDocumentPageDto>> GetDocumentsAsync(StoreInventoryOperator op, ReceiptListQuery query);

    Task<StoreInventoryResult<ReceiptSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, string? storeCode);

    /// <summary>「核对实收」：一张单的每一行，单据上多少、入过多少、还能入多少。</summary>
    Task<StoreInventoryResult<ReceiptDetailDto>> GetDetailAsync(StoreInventoryOperator op, string documentType, string documentGuid);

    /// <summary>现有的进货单列表、仓库订单列表按页取入库状态，可以跨分店。</summary>
    Task<StoreInventoryResult<IReadOnlyList<ReceiptStatusDto>>> GetStatusesAsync(StoreInventoryOperator op, ReceiptStatusesRequest request);
}

internal sealed class StoreInventoryReceiptQueryService(SqlSugarContext context, TimeProvider timeProvider) : IStoreInventoryReceiptQueryService
{
    private const int MaxPageSize = 200;
    private const int MaxStatusDocuments = 500;
    private const int UndoneDays = 30;
    private const string BeforeEnabled = "before-enabled";
    private const string OpenStatus = "open";

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    /// <param name="Status">现在的入库状态，见 <see cref="InboundStatuses"/>。</param>
    /// <param name="HasActiveMovements">有没有生效的入库流水（没被撤销的）。</param>
    private sealed record ListedDocument(StockDocument Document, int Status, bool HasActiveMovements);

    /// <summary>一次入库或撤销：同一批流水的时间、方式、操作人、原因都一样。</summary>
    private sealed class ReceiptBatchRow
    {
        public string SourceGuid { get; set; } = string.Empty;
        public string BatchGuid { get; set; } = string.Empty;
        public DateTime OccurredAtUtc { get; set; }
        public int Method { get; set; }
        public string OperatorName { get; set; } = string.Empty;
        public string? Reason { get; set; }
        public bool IsReversal { get; set; }
        public bool IsReversed { get; set; }
    }

    private sealed class CartonRow
    {
        public string OrderGuid { get; set; } = string.Empty;
        public string OwnerCode { get; set; } = string.Empty;
        public string? BatchGuid { get; set; }
        public DateTime? ActivatedAtUtc { get; set; }
        public DateTime? ReceivedAtUtc { get; set; }
    }

    private sealed record ReceivedTodayRow(int MovementType, string? SourceGuid, decimal Quantity);

    public async Task<StoreInventoryResult<ReceiptDocumentPageDto>> GetDocumentsAsync(StoreInventoryOperator op, ReceiptListQuery query)
    {
        var movementType = StoreInventoryCodes.MovementType(query.DocumentType);
        var isOpenOnly = string.Equals(query.Status?.Trim(), OpenStatus, StringComparison.OrdinalIgnoreCase);
        var status = StoreInventoryCodes.InboundStatusValue(query.Status);
        if ((movementType == null && !string.IsNullOrWhiteSpace(query.DocumentType))
            || (status == null && !isOpenOnly && !string.IsNullOrWhiteSpace(query.Status)))
        {
            return StoreInventoryResult<ReceiptDocumentPageDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "筛选条件不正确");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, query.StoreCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<ReceiptDocumentPageDto>.Fail(error!);
        }

        var listed = await LoadListedAsync(scope);
        var supplierNames = await _reader.LoadSupplierNamesAsync(listed.Select(item => item.Document.SupplierCode));
        var keyword = string.IsNullOrWhiteSpace(query.Keyword) ? null : query.Keyword.Trim();
        var receivedToday = query.ReceivedToday
            ? (await LoadReceivedTodayAsync(scope)).Select(row => row.SourceGuid).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : null;
        var matched = listed
            .Where(item => movementType == null || item.Document.MovementType == movementType)
            .Where(item => status == null || item.Status == status)
            .Where(item => !isOpenOnly || item.Status != InboundStatuses.Received)
            .Where(item => receivedToday == null || receivedToday.Contains(item.Document.DocumentGuid))
            .Where(item => query.From is not { } from || DateOnly.FromDateTime(item.Document.DocumentDate) >= from)
            .Where(item => query.To is not { } to || DateOnly.FromDateTime(item.Document.DocumentDate) <= to)
            .Where(item => keyword == null
                || Contains(item.Document.DocumentNo, keyword)
                || Contains(item.Document.SupplierCode, keyword)
                || Contains(SupplierName(supplierNames, item.Document), keyword))
            .OrderByDescending(item => item.Document.DocumentDate)
            .ThenByDescending(item => item.Document.CreatedDate)
            .ThenByDescending(item => item.Document.DocumentNo, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Document.DocumentGuid, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var (page, pageSize) = StoreInventoryPaging.Normalize(query.Page, query.PageSize, MaxPageSize);
        var items = await DescribeAsync(scope, matched.Skip((page - 1) * pageSize).Take(pageSize).ToList(), supplierNames);
        return StoreInventoryResult<ReceiptDocumentPageDto>.Ok(new ReceiptDocumentPageDto(
            items.Select(item => item.Dto).ToList(), matched.Count, page, pageSize));
    }

    public async Task<StoreInventoryResult<ReceiptSummaryDto>> GetSummaryAsync(StoreInventoryOperator op, string? storeCode)
    {
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, storeCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<ReceiptSummaryDto>.Fail(error!);
        }
        var listed = await LoadListedAsync(scope);

        var code = scope.StoreCode;
        var undoneFrom = StoreInventoryTime.StartOfDayUtc(scope.LocalNow.AddDays(1 - UndoneDays), scope.Zone);
        var today = await LoadReceivedTodayAsync(scope);
        var undone = await _db.Queryable<StoreStockMovement>()
            .Where(movement => movement.StoreCode == code && movement.OccurredAtUtc >= undoneFrom && movement.IsReversal)
            .GroupBy(movement => new { movement.BatchGuid, movement.Reason })
            .Select(movement => new { movement.BatchGuid, movement.Reason })
            .ToListAsync();
        return StoreInventoryResult<ReceiptSummaryDto>.Ok(new ReceiptSummaryDto(
            listed.Count(item => item.Status == InboundStatuses.NotReceived
                && item.Document.MovementType == StoreStockMovementTypes.SupplierInvoice),
            listed.Count(item => item.Status == InboundStatuses.NotReceived
                && item.Document.MovementType == StoreStockMovementTypes.WarehouseOrder),
            listed.Count(item => item.Status == InboundStatuses.Partial),
            today.Sum(row => row.Quantity),
            today.Count(row => row.MovementType == StoreStockMovementTypes.SupplierInvoice),
            today.Count(row => row.MovementType == StoreStockMovementTypes.WarehouseOrder),
            undone.Count,
            undone
                .GroupBy(row => row.Reason ?? StoreStockUndoReasons.Other)
                .ToDictionary(group => group.Key, group => group.Count())));
    }

    public async Task<StoreInventoryResult<ReceiptDetailDto>> GetDetailAsync(
        StoreInventoryOperator op, string documentType, string documentGuid)
    {
        if (StoreInventoryCodes.MovementType(documentType) is not { } movementType || string.IsNullOrWhiteSpace(documentGuid))
        {
            return StoreInventoryResult<ReceiptDetailDto>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, "单据类型不正确");
        }
        var document = (await _reader.LoadDocumentsAsync(movementType, [documentGuid.Trim()])).SingleOrDefault();
        // 别的店的、不存在的、还没完成的订单都回同一句。
        if (document == null || op.Find(document.StoreCode) == null)
        {
            return StoreInventoryResult<ReceiptDetailDto>.Fail(
                404, StoreInventoryErrorCodes.DocumentNotFound, "单据不存在、还没有完成，或不属于你的分店");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, document.StoreCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<ReceiptDetailDto>.Fail(error!);
        }
        var listed = (await ResolveStatusesAsync([document])).Single();
        if (document.EffectiveDate < scope.EnabledDate && !listed.HasActiveMovements)
        {
            return StoreInventoryResult<ReceiptDetailDto>.Fail(
                409, StoreInventoryErrorCodes.DocumentBeforeEnabled,
                $"这张单在启用日（{scope.EnabledDate:yyyy-MM-dd}）之前，只参与预测，不用入库");
        }

        var supplierNames = await _reader.LoadSupplierNamesAsync([document.SupplierCode]);
        var (dto, plans) = (await DescribeAsync(scope, [listed], supplierNames)).Single();
        return StoreInventoryResult<ReceiptDetailDto>.Ok(new ReceiptDetailDto(
            dto,
            scope.StoreCode,
            StoreInventoryReceiptPlanner.VersionOf(plans),
            plans
                .Select(ToLineDto)
                // 进货单明细没有行号，按「要处理的在前」和货号排。
                .OrderBy(line => LineOrder(line.State))
                .ThenBy(line => line.ItemNumber, StringComparer.OrdinalIgnoreCase)
                .ThenBy(line => line.LineGuid, StringComparer.OrdinalIgnoreCase)
                .ToList()));
    }

    public async Task<StoreInventoryResult<IReadOnlyList<ReceiptStatusDto>>> GetStatusesAsync(
        StoreInventoryOperator op, ReceiptStatusesRequest request)
    {
        var guids = StoreInventoryReader.DistinctCodes(request.DocumentGuids ?? []);
        if (StoreInventoryCodes.MovementType(request.DocumentType) is not { } movementType || guids.Count > MaxStatusDocuments)
        {
            return StoreInventoryResult<IReadOnlyList<ReceiptStatusDto>>.Fail(
                400, StoreInventoryErrorCodes.InvalidRequest, $"单据类型不正确，或一次超过 {MaxStatusDocuments} 张");
        }
        // 先看有没有启用库存的店：一家都没有就不去翻单据。
        var storeCodes = op.Stores.Select(store => store.StoreCode).ToList();
        var settings = (await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled && storeCodes.Contains(setting.StoreCode))
            .ToListAsync())
            .ToDictionary(setting => setting.StoreCode, StringComparer.OrdinalIgnoreCase);
        if (settings.Count == 0 || guids.Count == 0)
        {
            return StoreInventoryResult<IReadOnlyList<ReceiptStatusDto>>.Ok([]);
        }

        var documents = (await _reader.LoadDocumentsAsync(movementType, guids))
            .Where(document => settings.ContainsKey(document.StoreCode))
            .ToList();
        var listed = await ResolveStatusesAsync(documents);
        var batches = (await LoadBatchesAsync(documents.Select(document => document.DocumentGuid).ToList()))
            .ToLookup(batch => batch.SourceGuid, StringComparer.OrdinalIgnoreCase);
        var zones = new Dictionary<string, TimeZoneInfo>(StringComparer.OrdinalIgnoreCase);
        foreach (var storeCode in documents.Select(document => document.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            zones[storeCode] = await StoreInventoryTime.GetZoneAsync(_db, storeCode);
        }
        return StoreInventoryResult<IReadOnlyList<ReceiptStatusDto>>.Ok(listed
            .Select(item =>
            {
                var document = item.Document;
                var isBeforeEnabled = !item.HasActiveMovements && document.EffectiveDate < settings[document.StoreCode].EnabledDate.Date;
                var latest = LatestReceipt(batches[document.DocumentGuid]);
                var canReceive = op.Find(document.StoreCode)!.CanReceive && !isBeforeEnabled;
                return new ReceiptStatusDto
                {
                    DocumentGuid = document.DocumentGuid,
                    Status = isBeforeEnabled ? BeforeEnabled : StoreInventoryCodes.InboundStatus(item.Status),
                    ReceivedAt = StoreInventoryTime.ToLocal(latest?.OccurredAtUtc, zones[document.StoreCode]),
                    Method = latest == null ? null : StoreInventoryCodes.Method(latest.Method),
                    OperatorName = StoreInventoryCodes.OperatorName(latest?.OperatorName),
                    CanReceive = canReceive && item.Status != InboundStatuses.Received,
                    CanUndo = canReceive && (item.HasActiveMovements || item.Status == InboundStatuses.Received),
                };
            })
            .ToList());
    }

    /// <summary>这家店要管入库的单据：启用日起的，以及启用日之前但入过库的（启用日后来往后改过）。</summary>
    private async Task<List<ListedDocument>> LoadListedAsync(StoreInventoryScope scope) =>
        (await ResolveStatusesAsync(await _reader.LoadDocumentsAsync(scope.StoreCode)))
            .Where(item => item.Document.EffectiveDate >= scope.EnabledDate || item.HasActiveMovements)
            .ToList();

    /// <summary>今天（分店当地）入了库的单据和件数；今天入库又撤销的不算。</summary>
    private async Task<List<ReceivedTodayRow>> LoadReceivedTodayAsync(StoreInventoryScope scope)
    {
        var code = scope.StoreCode;
        var todayFrom = StoreInventoryTime.StartOfDayUtc(scope.LocalNow, scope.Zone);
        var rows = await _db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == code
                && movement.OccurredAtUtc >= todayFrom
                && !movement.IsReversal
                && !movement.IsReversed
                && (movement.MovementType == StoreStockMovementTypes.SupplierInvoice
                    || movement.MovementType == StoreStockMovementTypes.WarehouseOrder))
            .GroupBy(movement => new { movement.MovementType, movement.SourceGuid })
            .Select(movement => new
            {
                movement.MovementType,
                movement.SourceGuid,
                Quantity = SqlFunc.AggregateSum(movement.Quantity),
            })
            .ToListAsync();
        return rows.Select(row => new ReceivedTodayRow(row.MovementType, row.SourceGuid, row.Quantity)).ToList();
    }

    /// <summary>
    /// 单据上的「部分入库」要有入库流水才算数：旧的 HQ 同步给大量老订单写过同一个值，和这里的意思不一样。
    /// </summary>
    private async Task<List<ListedDocument>> ResolveStatusesAsync(IReadOnlyList<StockDocument> documents)
    {
        var active = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in documents
            .Where(document => document.InboundStatus != InboundStatuses.NotReceived)
            .Select(document => document.DocumentGuid)
            .Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            active.UnionWith((await _db.Queryable<StoreStockMovement>()
                .Where(movement => movement.SourceGuid != null && guids.Contains(movement.SourceGuid) && !movement.IsReversal && !movement.IsReversed)
                .Select(movement => movement.SourceGuid)
                .Distinct()
                .ToListAsync())
                .OfType<string>());
        }
        return documents
            .Select(document =>
            {
                var hasActive = active.Contains(document.DocumentGuid);
                var status = document.InboundStatus == InboundStatuses.Partial && !hasActive
                    ? InboundStatuses.NotReceived
                    : document.InboundStatus;
                return new ListedDocument(document, status, hasActive);
            })
            .ToList();
    }

    /// <summary>一页单据的行数、件数、几行没匹配、签收了几箱、谁什么时候入的库。</summary>
    private async Task<List<(ReceiptDocumentDto Dto, IReadOnlyList<ReceiptLinePlan> Plans)>> DescribeAsync(
        StoreInventoryScope scope, IReadOnlyList<ListedDocument> listed, IReadOnlyDictionary<string, string> supplierNames)
    {
        if (listed.Count == 0)
        {
            return [];
        }
        var guids = listed.Select(item => item.Document.DocumentGuid).ToList();
        var lines = await _reader.LoadLinesAsync(listed.Select(item => item.Document));
        var products = await _reader.LoadProductsAsync(lines.Select(line => line.ProductCode));
        var linesByDocument = lines.ToLookup(line => line.Document.DocumentGuid, StringComparer.OrdinalIgnoreCase);
        var active = (await _db.Queryable<StoreStockMovement>()
            .Where(movement => movement.SourceGuid != null && guids.Contains(movement.SourceGuid) && !movement.IsReversal && !movement.IsReversed)
            .ToListAsync())
            .ToLookup(movement => movement.SourceGuid!, StringComparer.OrdinalIgnoreCase);
        var batches = (await LoadBatchesAsync(guids)).ToLookup(batch => batch.SourceGuid, StringComparer.OrdinalIgnoreCase);
        var cartons = (await LoadCartonsAsync(listed
                .Where(item => item.Document.MovementType == StoreStockMovementTypes.WarehouseOrder)
                .Select(item => item.Document.DocumentGuid)
                .ToList()))
            .ToLookup(carton => carton.OrderGuid, StringComparer.OrdinalIgnoreCase);

        return listed
            .Select(item =>
            {
                var document = item.Document;
                var plans = StoreInventoryReceiptPlanner.Expand(
                    document.MovementType, linesByDocument[document.DocumentGuid], products, active[document.DocumentGuid]);
                var movements = active[document.DocumentGuid].ToList();
                var latest = LatestReceipt(batches[document.DocumentGuid]);
                // 撤销之后又重新入了库的，不再提撤销过。
                var undone = item.Status == InboundStatuses.NotReceived
                    ? batches[document.DocumentGuid].Where(batch => batch.IsReversal).MaxBy(batch => batch.OccurredAtUtc)
                    : null;
                var boxes = cartons[document.DocumentGuid].ToList();
                var dto = new ReceiptDocumentDto
                {
                    DocumentType = StoreInventoryCodes.DocumentType(document.MovementType)!,
                    DocumentGuid = document.DocumentGuid,
                    DocumentNo = document.DocumentNo,
                    SupplierCode = document.SupplierCode,
                    SupplierName = SupplierName(supplierNames, document),
                    DocumentDate = DateOnly.FromDateTime(document.DocumentDate),
                    Status = StoreInventoryCodes.InboundStatus(item.Status),
                    LineCount = plans.Count,
                    Quantity = plans.Sum(plan => plan.Line.Quantity),
                    UnmatchedCount = plans.Count(plan => plan is { State: ReceiptLineState.Unmatched, IsClosed: false }),
                    ReceivedLineCount = movements
                        .Select(movement => movement.SourceLineGuid)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .Count(),
                    ReceivedQuantity = movements.Sum(movement => movement.Quantity),
                    CartonCount = boxes.Count == 0 ? null : boxes.Count,
                    SignedCartonCount = boxes.Count == 0
                        ? null
                        : boxes.Count(box => StoreInventoryReceiptPlanner.IsSigned(box.OwnerCode, box.ReceivedAtUtc, scope.StoreCode)),
                    ReceivedAt = StoreInventoryTime.ToLocal(latest?.OccurredAtUtc, scope.Zone),
                    Method = latest == null ? null : StoreInventoryCodes.Method(latest.Method),
                    OperatorName = StoreInventoryCodes.OperatorName(latest?.OperatorName),
                    UndoneAt = StoreInventoryTime.ToLocal(undone?.OccurredAtUtc, scope.Zone),
                    UndoReason = undone?.Reason,
                    CanReceive = scope.Store.CanReceive && item.Status != InboundStatuses.Received,
                    CanUndo = scope.Store.CanReceive && (item.HasActiveMovements || item.Status == InboundStatuses.Received),
                };
                return (dto, plans);
            })
            .ToList();
    }

    private async Task<List<ReceiptBatchRow>> LoadBatchesAsync(IReadOnlyCollection<string> documentGuids)
    {
        var result = new List<ReceiptBatchRow>();
        foreach (var chunk in documentGuids.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            result.AddRange(await _db.Queryable<StoreStockMovement>()
                .Where(movement => movement.SourceGuid != null && guids.Contains(movement.SourceGuid))
                .GroupBy(movement => new
                {
                    movement.SourceGuid,
                    movement.BatchGuid,
                    movement.OccurredAtUtc,
                    movement.Method,
                    movement.OperatorName,
                    movement.Reason,
                    movement.IsReversal,
                    movement.IsReversed,
                })
                .Select(movement => new ReceiptBatchRow
                {
                    SourceGuid = movement.SourceGuid!,
                    BatchGuid = movement.BatchGuid,
                    OccurredAtUtc = movement.OccurredAtUtc,
                    Method = movement.Method,
                    OperatorName = movement.OperatorName,
                    Reason = movement.Reason,
                    IsReversal = movement.IsReversal,
                    IsReversed = movement.IsReversed,
                })
                .ToListAsync());
        }
        return result;
    }

    private async Task<List<CartonRow>> LoadCartonsAsync(IReadOnlyCollection<string> orderGuids)
    {
        if (orderGuids.Count == 0)
        {
            return [];
        }
        var guids = orderGuids.ToList();
        return (await _db.Queryable<PackCarton>()
            .Where(carton => carton.OrderGUID != null && guids.Contains(carton.OrderGUID) && carton.Status != PackCartonStatuses.Voided)
            .Select(carton => new CartonRow
            {
                OrderGuid = carton.OrderGUID!,
                OwnerCode = carton.OwnerCode,
                BatchGuid = carton.BatchGUID,
                ActivatedAtUtc = carton.ActivatedAtUtc,
                ReceivedAtUtc = carton.ReceivedAtUtc,
            })
            .ToListAsync())
            .Where(carton => StoreInventoryReceiptPlanner.IsRealCarton(carton.BatchGuid, carton.ActivatedAtUtc))
            .ToList();
    }

    private static ReceiptBatchRow? LatestReceipt(IEnumerable<ReceiptBatchRow> batches) =>
        batches.Where(batch => batch is { IsReversal: false, IsReversed: false }).MaxBy(batch => batch.OccurredAtUtc);

    private static ReceiptLineDto ToLineDto(ReceiptLinePlan plan)
    {
        var (line, product, state, isClosed, slots) = plan;
        var children = product is { IsSet: true }
            ? slots
                .Select(slot =>
                {
                    var child = product.Children.First(item => item.SetCodeId == slot.SetCodeId);
                    return new ReceiptLineChildDto(
                        child.SetCodeId, child.ItemNumber, child.Barcode,
                        slot.DocumentQuantity, slot.ReceivedQuantity, isClosed ? 0m : slot.Remaining);
                })
                .ToList()
            : [];
        return new ReceiptLineDto
        {
            LineGuid = line.LineGuid,
            State = state switch
            {
                ReceiptLineState.Ignored => "ignored",
                ReceiptLineState.Unmatched when !isClosed => "unmatched",
                _ => isClosed || slots.All(slot => slot.Remaining == 0m) ? "received" : "ready",
            },
            ProductCode = product?.ProductCode ?? line.ProductCode,
            // 认出商品的按主档显示；没认出的只能照单据上写的。
            ItemNumber = product?.ItemNumber ?? line.ItemNumber,
            Barcode = product?.Barcode ?? line.Barcode,
            ProductName = product?.ProductName ?? line.ProductName,
            ProductImage = product?.ProductImage,
            DocumentQuantity = line.Quantity,
            // 一行的各个子项总是一起入的，平均下来就是几套；改过实收的各不相同，页面看 Children。
            ReceivedQuantity = slots.Count == 0 ? 0m : Math.Round(slots.Average(slot => slot.ReceivedQuantity), 2, MidpointRounding.AwayFromZero),
            RemainingQuantity = isClosed || slots.Count == 0 ? 0m : slots[0].Remaining,
            Children = children,
        };
    }

    private static int LineOrder(string state) =>
        state switch
        {
            "ready" => 0,
            "unmatched" => 1,
            "received" => 2,
            _ => 3,
        };

    private static string? SupplierName(IReadOnlyDictionary<string, string> names, StockDocument document) =>
        names.GetValueOrDefault(document.SupplierCode?.Trim() ?? string.Empty);

    private static bool Contains(string? value, string keyword) =>
        value?.Contains(keyword, StringComparison.OrdinalIgnoreCase) == true;
}
