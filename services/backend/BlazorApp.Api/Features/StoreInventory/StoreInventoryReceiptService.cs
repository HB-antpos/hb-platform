using BlazorApp.Api.Data;
using BlazorApp.Api.Features.LocalSupplierInvoices.Details.Infrastructure;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Microsoft.Data.SqlClient;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

public interface IStoreInventoryReceiptService
{
    Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, ReceiveRequest request);

    Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, UndoReceiptRequest request);

    /// <summary>
    /// 分店签收之后调用：这几箱、这一托对应的仓库订单自动入库。没启用库存、没开自动入库的店什么都不做。
    /// 入库失败只记日志：签收已经成功，不能因为库存没加上就让人再签一次；每小时的任务会补上。
    /// </summary>
    Task ReceiveSignedAsync(IReadOnlyCollection<string> orderGuids, string operatorUserGuid, string operatorName);

    /// <summary>每小时的自动入库：超过天数没点的进货单，以及签收时还没完成、后来才完成的仓库订单。返回入了几张。</summary>
    Task<int> AutoReceiveAsync(string storeCode, CancellationToken cancellationToken);
}

/// <summary>
/// 进货单和仓库订单的入库、撤销入库（方案 3.6）。
/// 一次操作 = 一个事务：流水、单据上的入库状态、库存表一起成或一起败。
/// 加锁顺序固定：进货单进程锁 → 分店锁 → 单据表头。编辑单据的入口不拿分店锁，不会互相等死。
/// </summary>
internal sealed class StoreInventoryReceiptService(
    SqlSugarContext context,
    TimeProvider timeProvider,
    ILogger<StoreInventoryReceiptService> logger
) : IStoreInventoryReceiptService
{
    private const string SystemOperatorName = "系统";
    private const int MaxNoteLength = 300;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    /// <summary>谁、用什么方式入库。</summary>
    private sealed record ReceiptActor(string? UserGuid, string Name, int Method)
    {
        public bool IsAutomatic => Method != StoreStockReceiveMethods.Manual;
    }

    /// <summary>已经拿到锁的单据，以及它现在生效的流水。</summary>
    private sealed record LockedDocument(
        StockDocument Document,
        StoreStockSetting Setting,
        IReadOnlyList<StoreStockMovement> ActiveMovements,
        DateTime UtcNow,
        DateTime LocalNow
    );

    public async Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, ReceiveRequest request)
    {
        var (document, error) = await FindForOperatorAsync(op, documentType, documentGuid);
        if (document == null)
        {
            return StoreInventoryResult<ReceiptOutcomeDto>.Fail(error!);
        }
        var actor = new ReceiptActor(op.UserGuid, op.Name, StoreStockReceiveMethods.Manual);
        return await RunLockedAsync(document, locked => ReceiveLockedAsync(locked, actor, request.Lines));
    }

    public async Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, UndoReceiptRequest request)
    {
        var reason = request.Reason?.Trim();
        var note = request.Note?.Trim();
        if (reason == null || !StoreStockUndoReasons.All.Contains(reason))
        {
            return Fail(400, StoreInventoryErrorCodes.InvalidRequest, "请选择撤销原因");
        }
        if (note?.Length > MaxNoteLength)
        {
            return Fail(400, StoreInventoryErrorCodes.InvalidRequest, $"备注最多 {MaxNoteLength} 个字");
        }
        var (document, error) = await FindForOperatorAsync(op, documentType, documentGuid);
        if (document == null)
        {
            return StoreInventoryResult<ReceiptOutcomeDto>.Fail(error!);
        }
        return await RunLockedAsync(document, locked => UndoLockedAsync(locked, op, reason, string.IsNullOrEmpty(note) ? null : note));
    }

    public async Task ReceiveSignedAsync(IReadOnlyCollection<string> orderGuids, string operatorUserGuid, string operatorName)
    {
        foreach (var orderGuid in orderGuids.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                var document = await FindDocumentAsync(StoreStockMovementTypes.WarehouseOrder, orderGuid);
                // 签收时订单还没标完成（没有实发数）：等它完成后由每小时的任务补。
                if (document == null || await GetSettingAsync(document.StoreCode) is not { IsEnabled: true, AutoReceiveOnSign: true })
                {
                    continue;
                }
                var actor = new ReceiptActor(operatorUserGuid, operatorName, StoreStockReceiveMethods.OnSign);
                var result = await RunLockedAsync(document, locked => ReceiveLockedAsync(locked, actor, null));
                if (!result.Success)
                {
                    logger.LogInformation("签收后没有自动入库: Order={OrderGuid}, Reason={ErrorCode}", orderGuid, result.ErrorCode);
                }
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "签收后自动入库失败，等每小时的任务再补: Order={OrderGuid}", orderGuid);
            }
        }
    }

    public async Task<int> AutoReceiveAsync(string storeCode, CancellationToken cancellationToken)
    {
        // 库存还没算过（刚启用）的先不动，等整店算完再说。
        if (await GetSettingAsync(storeCode) is not { IsEnabled: true, StockDate: not null } setting)
        {
            return 0;
        }
        var today = (await GetLocalNowAsync(storeCode)).Date;
        var open = (await _reader.LoadDocumentsAsync(storeCode))
            .Where(document => document.InboundStatus != InboundStatuses.Received && document.EffectiveDate >= setting.EnabledDate.Date)
            .ToList();

        var due = new List<(StockDocument Document, int Method)>();
        if (setting.AutoReceiveInvoiceDays is { } days)
        {
            // 从单据日期和录入日期里晚的那个起算：补录的旧单也给分店留足天数去核对。
            var overdue = open
                .Where(document => document.MovementType == StoreStockMovementTypes.SupplierInvoice
                    && (document.EffectiveDate > document.CreatedDate ? document.EffectiveDate : document.CreatedDate).AddDays(days) <= today)
                .ToList();
            due.AddRange((await SkipStillUnmatchedAsync(overdue)).Select(document => (document, StoreStockReceiveMethods.Overdue)));
        }
        if (setting.AutoReceiveOnSign)
        {
            var signed = await GetSignedOrderGuidsAsync(open
                .Where(document => document.MovementType == StoreStockMovementTypes.WarehouseOrder)
                .Select(document => document.DocumentGuid)
                .ToList());
            due.AddRange(open
                .Where(document => signed.Contains(document.DocumentGuid))
                .Select(document => (document, StoreStockReceiveMethods.OnSign)));
        }

        var count = 0;
        foreach (var (document, method) in due)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                var result = await RunLockedAsync(
                    document, locked => ReceiveLockedAsync(locked, new ReceiptActor(null, SystemOperatorName, method), null));
                count += result is { Success: true, Data.LineCount: > 0 } ? 1 : 0;
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "自动入库失败: Store={StoreCode}, Document={DocumentGuid}", storeCode, document.DocumentGuid);
            }
        }
        return count;
    }

    private async Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveLockedAsync(
        LockedDocument locked, ReceiptActor actor, IReadOnlyCollection<ReceiveLineRequest>? requested)
    {
        var (document, setting, active, utcNow, localNow) = locked;
        if (document.InboundStatus == InboundStatuses.Received)
        {
            return Fail(409, StoreInventoryErrorCodes.DocumentAlreadyReceived, "这张单已经入库了");
        }
        if (active.Count == 0 && document.EffectiveDate < setting.EnabledDate.Date)
        {
            return Fail(
                409, StoreInventoryErrorCodes.DocumentBeforeEnabled,
                $"这张单在启用日（{setting.EnabledDate:yyyy-MM-dd}）之前，只参与预测，不用入库");
        }
        // 人撤销过的单不再自动入库，否则刚撤掉、下一个整点又被系统加回来。
        if (actor.IsAutomatic && await HasBeenUndoneAsync(document))
        {
            return Fail(409, StoreInventoryErrorCodes.DocumentNotReceived, "这张单撤销过入库，不再自动入库");
        }

        var lines = await _reader.LoadLinesAsync([document]);
        var products = await _reader.LoadProductsAsync(lines.Select(line => line.ProductCode));
        var plans = StoreInventoryReceiptPlanner.Expand(document.MovementType, lines, products, active);
        var unmatched = plans.Count(plan => plan.State == ReceiptLineState.Unmatched && !plan.IsClosed);

        IReadOnlyList<ReceiptDraft> drafts;
        var allArrived = true;
        if (actor.Method == StoreStockReceiveMethods.OnSign)
        {
            (var signed, allArrived) = await GetSignedCartonsAsync(document.DocumentGuid);
            drafts = StoreInventoryReceiptPlanner.PlanSigned(plans, signed, allArrived);
        }
        else
        {
            (drafts, var error) = StoreInventoryReceiptPlanner.PlanAll(plans, requested);
            if (error != null)
            {
                return Fail(400, StoreInventoryErrorCodes.InvalidRequest, error);
            }
        }
        if (drafts.Count == 0 && (unmatched > 0 || !allArrived))
        {
            return Fail(409, StoreInventoryErrorCodes.NothingToReceive, "没有可以入库的行：先把没匹配到商品的行匹配好");
        }

        var status = unmatched > 0 || !allArrived ? InboundStatuses.Partial : InboundStatuses.Received;
        var first = active.MinBy(movement => movement.OccurredAtUtc);
        // 从哪一刻起算：进货单上填过入库日期的按那天，没填的就是现在；超期补的按单据日期（货其实早到了）。
        // 进货单后来才匹配好的行，货是和第一次那批一起到的，跟第一次的时间走。
        var effectiveAt = document.MovementType == StoreStockMovementTypes.SupplierInvoice && first != null
            ? first.EffectiveAt
            : actor.Method == StoreStockReceiveMethods.Overdue || document.InboundDate < localNow ? document.EffectiveDate : localNow;
        var priorInboundDate = first != null ? first.PriorInboundDate : document.InboundDate;
        var batchGuid = UuidHelper.GenerateUuid7();
        await InsertAsync(drafts
            .Select(draft => new StoreStockMovement
            {
                MovementGuid = UuidHelper.GenerateUuid7(),
                BatchGuid = batchGuid,
                StoreCode = setting.StoreCode,
                ProductCode = draft.ProductCode,
                SetCodeId = draft.SetCodeId,
                MovementType = document.MovementType,
                Quantity = draft.Quantity,
                DocumentQuantity = draft.DocumentQuantity,
                OccurredAtUtc = utcNow,
                EffectiveAt = effectiveAt,
                SourceGuid = document.DocumentGuid,
                SourceLineGuid = draft.LineGuid,
                SourceNo = document.DocumentNo,
                Method = actor.Method,
                OperatorUserGuid = actor.UserGuid,
                OperatorName = actor.Name,
                PriorInboundDate = priorInboundDate,
            })
            .ToList());

        // 单据表头放到最后改：重算要读这家店的全部单据，可能整表扫；手里先拿着改过的表头，两家店同时点就会互相等成死锁。
        await RecalculateAsync(setting, drafts.Select(draft => draft.ProductCode), utcNow);
        // 入库日期是分店当地的日期；补入库时保留第一次的。
        await UpdateInboundStatusAsync(document, status, first != null ? document.InboundDate : effectiveAt.Date);
        return StoreInventoryResult<ReceiptOutcomeDto>.Ok(new ReceiptOutcomeDto(
            StoreInventoryCodes.DocumentType(document.MovementType)!,
            document.DocumentGuid,
            StoreInventoryCodes.InboundStatus(status),
            drafts.Select(draft => draft.LineGuid).Distinct(StringComparer.OrdinalIgnoreCase).Count(),
            drafts.Sum(draft => draft.Quantity),
            unmatched));
    }

    private async Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoLockedAsync(
        LockedDocument locked, StoreInventoryOperator op, string reason, string? note)
    {
        var (document, setting, active, utcNow, localNow) = locked;
        // 一行流水都没有、但状态是已入库的：整张单都不用入库（全是无码商品之类），也允许退回待入库。
        if (active.Count == 0 && document.InboundStatus != InboundStatuses.Received)
        {
            return Fail(409, StoreInventoryErrorCodes.DocumentNotReceived, "这张单还没有入库，不用撤销");
        }

        var batchGuid = UuidHelper.GenerateUuid7();
        await InsertAsync(active
            .Select(movement => new StoreStockMovement
            {
                MovementGuid = UuidHelper.GenerateUuid7(),
                BatchGuid = batchGuid,
                StoreCode = movement.StoreCode,
                ProductCode = movement.ProductCode,
                SetCodeId = movement.SetCodeId,
                MovementType = movement.MovementType,
                Quantity = -movement.Quantity,
                OccurredAtUtc = utcNow,
                EffectiveAt = localNow,
                SourceGuid = movement.SourceGuid,
                SourceLineGuid = movement.SourceLineGuid,
                SourceNo = movement.SourceNo,
                Method = StoreStockReceiveMethods.Manual,
                Reason = reason,
                Note = note,
                OperatorUserGuid = op.UserGuid,
                OperatorName = op.Name,
                IsReversal = true,
                ReversesMovementGuid = movement.MovementGuid,
            })
            .ToList());
        foreach (var chunk in active.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.Select(movement => movement.MovementGuid).ToList();
            var storeCode = setting.StoreCode;
            await _db.Updateable<StoreStockMovement>()
                .SetColumns(movement => movement.IsReversed == true)
                .SetColumns(movement => movement.ReversedAtUtc == utcNow)
                .Where(movement => movement.StoreCode == storeCode && guids.Contains(movement.MovementGuid))
                .ExecuteCommandAsync();
        }

        // 入库日期还原成入库前的样子，单据重新变成「待入库」，改好之后可以再入一次。
        var restored = document.WithInboundDate(active.MinBy(movement => movement.OccurredAtUtc)?.PriorInboundDate);
        await RecalculateAsync(setting, active.Select(movement => movement.ProductCode), utcNow, restored);
        await UpdateInboundStatusAsync(document, InboundStatuses.NotReceived, restored.InboundDate);
        return StoreInventoryResult<ReceiptOutcomeDto>.Ok(new ReceiptOutcomeDto(
            StoreInventoryCodes.DocumentType(document.MovementType)!,
            document.DocumentGuid,
            StoreInventoryCodes.InboundStatus(InboundStatuses.NotReceived),
            active.Select(movement => movement.SourceLineGuid).Distinct(StringComparer.OrdinalIgnoreCase).Count(),
            -active.Sum(movement => movement.Quantity),
            UnmatchedCount: 0));
    }

    private async Task<StoreInventoryResult<ReceiptOutcomeDto>> RunLockedAsync(
        StockDocument document, Func<LockedDocument, Task<StoreInventoryResult<ReceiptOutcomeDto>>> action)
    {
        // 编辑进货单的入口都是先拿这把进程锁、再开事务，这里照同一个顺序。
        await using var processLock = document.MovementType == StoreStockMovementTypes.SupplierInvoice
            ? await LocalSupplierInvoiceDetailsMutationLock.AcquireProcessAsync(document.DocumentGuid)
            : null;
        await _db.Ado.BeginTranAsync();
        try
        {
            var result = await LockAsync(document) is { } locked
                ? await action(locked)
                : await ExplainLockFailureAsync(document);
            if (result.Success)
            {
                await _db.Ado.CommitTranAsync();
            }
            else
            {
                await _db.Ado.RollbackTranAsync();
            }
            return result;
        }
        catch (Exception exception)
        {
            await _db.Ado.RollbackTranAsync();
            if (FindSqlErrorNumber(exception) is 1205 or 1222)
            {
                return Busy();
            }
            throw;
        }
    }

    /// <summary>拿分店锁、锁住单据表头，并读出生效的流水。拿不到锁、分店没启用、单据没了都返回空。</summary>
    private async Task<LockedDocument?> LockAsync(StockDocument expected)
    {
        if (!await StoreInventoryLock.TryAcquireAsync(_db, expected.StoreCode)
            || await GetSettingAsync(expected.StoreCode) is not { IsEnabled: true } setting)
        {
            return null;
        }
        var document = expected.MovementType == StoreStockMovementTypes.SupplierInvoice
            ? await new LocalSupplierInvoiceDetailsLockStore(_db).LockHeaderAsync(expected.DocumentGuid) is { } invoice
                ? StoreInventoryReader.FromInvoice(invoice)
                : null
            : await StoreInventoryLock.LockOrderAsync(_db, expected.DocumentGuid) is { FlowStatus: StoreInventoryReader.CompletedOrderStatus } order
                ? StoreInventoryReader.FromOrder(order)
                : null;
        // 拿锁之前单据被改到了别的店：当作找不到，让人刷新。
        if (document == null || !string.Equals(document.StoreCode, setting.StoreCode, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }
        var active = await _db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == setting.StoreCode
                && movement.SourceGuid == document.DocumentGuid
                && movement.MovementType == document.MovementType
                && !movement.IsReversal
                && !movement.IsReversed)
            .ToListAsync();
        var utcNow = timeProvider.GetUtcNow();
        return new LockedDocument(document, setting, active, utcNow.UtcDateTime, await GetLocalNowAsync(setting.StoreCode));
    }

    private async Task<StoreInventoryResult<ReceiptOutcomeDto>> ExplainLockFailureAsync(StockDocument document)
    {
        if (await GetSettingAsync(document.StoreCode) is not { IsEnabled: true })
        {
            return Fail(409, StoreInventoryErrorCodes.NotEnabled, "这家店还没有启用库存");
        }
        var current = await FindDocumentAsync(document.MovementType, document.DocumentGuid);
        return current == null || current.StoreCode != document.StoreCode
            ? Fail(404, StoreInventoryErrorCodes.DocumentNotFound, "单据不存在或已经变更，请刷新")
            : Busy();
    }

    private async Task<(StockDocument? Document, StoreInventoryError? Error)> FindForOperatorAsync(
        StoreInventoryOperator op, string documentType, string documentGuid)
    {
        if (StoreInventoryCodes.MovementType(documentType) is not { } movementType || string.IsNullOrWhiteSpace(documentGuid))
        {
            return (null, new StoreInventoryError(400, StoreInventoryErrorCodes.InvalidRequest, "单据类型不正确"));
        }
        var document = await FindDocumentAsync(movementType, documentGuid.Trim());
        // 别的店的单据和不存在的单据回同一句，不透露别店有没有这张单。
        if (document == null || op.Find(document.StoreCode) is not { } store)
        {
            return movementType == StoreStockMovementTypes.WarehouseOrder && await IsUnfinishedOrderAsync(op, documentGuid.Trim())
                ? (null, new StoreInventoryError(409, StoreInventoryErrorCodes.OrderNotCompleted, "仓库还没有完成这张订单，没有实发数，不能入库"))
                : (null, new StoreInventoryError(404, StoreInventoryErrorCodes.DocumentNotFound, "单据不存在，或不属于你的分店"));
        }
        return store.CanReceive
            ? (document, null)
            : (null, new StoreInventoryError(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能在这家店入库"));
    }

    private async Task<StockDocument?> FindDocumentAsync(int movementType, string documentGuid) =>
        (await _reader.LoadDocumentsAsync(movementType, [documentGuid])).SingleOrDefault();

    private async Task<bool> IsUnfinishedOrderAsync(StoreInventoryOperator op, string orderGuid) =>
        await _db.Queryable<WareHouseOrder>().FirstAsync(item => item.OrderGUID == orderGuid && !item.IsDeleted) is { } order
        && order.FlowStatus != StoreInventoryReader.CompletedOrderStatus
        && op.Find(order.StoreCode) != null;

    private Task<bool> HasBeenUndoneAsync(StockDocument document) =>
        _db.Queryable<StoreStockMovement>()
            .Where(movement => movement.SourceGuid == document.DocumentGuid && movement.MovementType == document.MovementType && movement.IsReversal)
            .AnyAsync();

    /// <summary>「部分入库」的单，剩下的行要是都还没匹配到商品，再处理一遍也没用，去掉；有新匹配好的、或剩下的行已经删光的留下。</summary>
    private async Task<List<StockDocument>> SkipStillUnmatchedAsync(List<StockDocument> documents)
    {
        var partial = documents.Where(document => document.InboundStatus == InboundStatuses.Partial).ToList();
        if (partial.Count == 0)
        {
            return documents;
        }
        var received = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in partial.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.Select(document => document.DocumentGuid).ToList();
            received.UnionWith((await _db.Queryable<StoreStockMovement>()
                .Where(movement => movement.SourceGuid != null && guids.Contains(movement.SourceGuid) && !movement.IsReversal && !movement.IsReversed)
                .Select(movement => movement.SourceLineGuid)
                .ToListAsync())
                .OfType<string>());
        }
        var stillUnmatched = (await _reader.LoadLinesAsync(partial))
            .Where(line => line.Quantity != 0m && !received.Contains(line.LineGuid))
            .GroupBy(line => line.Document.DocumentGuid, StringComparer.OrdinalIgnoreCase)
            .Where(lines => lines.All(line => line.ProductCode == null))
            .Select(lines => lines.Key)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return documents.Where(document => !stillUnmatched.Contains(document.DocumentGuid)).ToList();
    }

    private async Task<HashSet<string>> GetSignedOrderGuidsAsync(IReadOnlyCollection<string> orderGuids)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in orderGuids.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            result.UnionWith((await _db.Queryable<PackCarton>()
                .Where(carton =>
                    carton.OrderGUID != null && guids.Contains(carton.OrderGUID)
                    && carton.Status != PackCartonStatuses.Voided
                    && carton.ReceivedAtUtc != null)
                .Select(carton => carton.OrderGUID)
                .Distinct()
                .ToListAsync())
                .OfType<string>());
        }
        return result;
    }

    /// <summary>
    /// 这张订单签收了的箱里各有多少，以及箱是不是都签收了。还在仓库没发出来的箱也算「没到」；
    /// 作废的、印了标还没启用的空箱不算。
    /// </summary>
    private async Task<(Dictionary<string, decimal> Quantities, bool AllSigned)> GetSignedCartonsAsync(string orderGuid)
    {
        var cartons = (await _db.Queryable<PackCarton>()
            .Where(carton => carton.OrderGUID == orderGuid && carton.Status != PackCartonStatuses.Voided)
            .ToListAsync())
            .Where(carton => StoreInventoryReceiptPlanner.IsRealCarton(carton.BatchGUID, carton.ActivatedAtUtc))
            .ToList();
        var signed = cartons.Where(carton => carton.ReceivedAtUtc != null).Select(carton => carton.CartonGUID).ToList();
        var items = signed.Count == 0
            ? []
            : await _db.Queryable<PackCartonItem>().Where(item => signed.Contains(item.CartonGUID)).ToListAsync();
        return (
            items
                .GroupBy(item => item.ProductCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => (decimal)group.Sum(item => item.Quantity), StringComparer.OrdinalIgnoreCase),
            signed.Count > 0 && signed.Count == cartons.Count);
    }

    private async Task InsertAsync(List<StoreStockMovement> movements)
    {
        foreach (var chunk in movements.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
        }
    }

    /// <summary>只动入库状态和入库日期这两列，不改「更新时间」：仓库订单列表按它排序和筛选，入库不该把旧单翻到最前面。</summary>
    private async Task UpdateInboundStatusAsync(StockDocument document, int status, DateTime? inboundDate)
    {
        var guid = document.DocumentGuid;
        if (document.MovementType == StoreStockMovementTypes.SupplierInvoice)
        {
            await _db.Updateable<StoreLocalSupplierInvoice>()
                .SetColumns(invoice => invoice.InboundStatus == status)
                .SetColumns(invoice => invoice.InboundDate == inboundDate)
                .Where(invoice => invoice.InvoiceGUID == guid)
                .ExecuteCommandAsync();
            return;
        }
        await _db.Updateable<WareHouseOrder>()
            .SetColumns(order => order.InboundStatus == status)
            .Where(order => order.OrderGUID == guid)
            .ExecuteCommandAsync();
    }

    /// <summary>刚启用、整店还没算过的店只记流水，等整店那一次一起算。</summary>
    private async Task RecalculateAsync(
        StoreStockSetting setting, IEnumerable<string> productCodes, DateTime utcNow, StockDocument? pending = null)
    {
        if (setting.StockDate is { } stockDate)
        {
            await new StoreInventoryRecalculator(_db)
                .RecalculateAsync(setting, stockDate, StoreInventoryReader.DistinctCodes(productCodes), utcNow, pending);
        }
    }

    private async Task<StoreStockSetting?> GetSettingAsync(string storeCode) =>
        await _db.Queryable<StoreStockSetting>().FirstAsync(setting => setting.StoreCode == storeCode);

    private async Task<DateTime> GetLocalNowAsync(string storeCode) =>
        TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), await StoreInventoryTime.GetZoneAsync(_db, storeCode)).DateTime;

    private static StoreInventoryResult<ReceiptOutcomeDto> Fail(int statusCode, string errorCode, string message) =>
        StoreInventoryResult<ReceiptOutcomeDto>.Fail(statusCode, errorCode, message);

    private static StoreInventoryResult<ReceiptOutcomeDto> Busy() =>
        Fail(409, StoreInventoryErrorCodes.Busy, "这家店的库存正在更新，请稍后再试");

    private static int? FindSqlErrorNumber(Exception? exception)
    {
        for (; exception != null; exception = exception.InnerException)
        {
            if (exception is SqlException sql)
            {
                return sql.Number;
            }
        }
        return null;
    }
}
