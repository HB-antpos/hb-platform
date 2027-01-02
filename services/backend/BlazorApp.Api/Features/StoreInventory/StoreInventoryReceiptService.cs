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
    private const int MaxNoteLength = 300;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    /// <summary>谁、用什么方式入库；定时任务自动入的没有人，编号和姓名都空着。</summary>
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
        TimeZoneInfo Zone
    )
    {
        public DateTime LocalNow => StoreInventoryTime.ToLocal(UtcNow, Zone);
    }

    /// <summary>一张订单签收了的箱。</summary>
    /// <param name="Quantities">这些箱里各商品多少件（套装按套数）。</param>
    /// <param name="AllSigned">箱是不是都签收了。</param>
    /// <param name="ArrivedAtUtc">这次要入的货是什么时候签收的；一箱都没签收时为空。</param>
    private sealed record SignedCartons(IReadOnlyDictionary<string, decimal> Quantities, bool AllSigned, DateTime? ArrivedAtUtc);

    public async Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, ReceiveRequest request)
    {
        var (document, error) = await FindForOperatorAsync(op, documentType, documentGuid);
        if (document == null)
        {
            return StoreInventoryResult<ReceiptOutcomeDto>.Fail(error!);
        }
        var actor = new ReceiptActor(op.UserGuid, op.Name, StoreStockReceiveMethods.Manual);
        return await RunLockedAsync(document, locked => ReceiveLockedAsync(locked, actor, request));
    }

    public async Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoAsync(
        StoreInventoryOperator op, string documentType, string documentGuid, UndoReceiptRequest request)
    {
        var reason = request.Reason?.Trim();
        var note = request.Note?.Trim();
        if (reason == null || !StoreStockUndoReasons.Selectable.Contains(reason))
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
        var today = StoreInventoryTime.ToLocal(
            timeProvider.GetUtcNow().UtcDateTime, await StoreInventoryTime.GetZoneAsync(_db, storeCode)).Date;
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
            var signed = await GetSignedOrderGuidsAsync(storeCode, open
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
                    document, locked => ReceiveLockedAsync(locked, new ReceiptActor(null, string.Empty, method), null));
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
        LockedDocument locked, ReceiptActor actor, ReceiveRequest? request)
    {
        var (document, setting, active, utcNow, zone) = locked;
        var localNow = locked.LocalNow;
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
        // 人是对着页面上的数点的：单据已经不是那一版了，就一行都不入。自动入库没有人核对，直接按现在的单据。
        if (!actor.IsAutomatic && request?.Version != StoreInventoryReceiptPlanner.VersionOf(plans))
        {
            return Fail(
                409, StoreInventoryErrorCodes.DocumentChanged,
                "核对之后这张单有变化（改了单、签收了箱，或有人先入了一部分），请再核对一遍");
        }

        IReadOnlyList<ReceiptDraft> drafts;
        var allArrived = true;
        DateTime? signedAt = null;
        if (actor.Method == StoreStockReceiveMethods.OnSign)
        {
            var signed = await GetSignedCartonsAsync(document, active);
            drafts = StoreInventoryReceiptPlanner.PlanSigned(plans, signed.Quantities, signed.AllSigned);
            allArrived = signed.AllSigned;
            signedAt = StoreInventoryTime.ToLocal(signed.ArrivedAtUtc, zone);
            // 新店从启用日 0 件起算，再早的进出都不看：启用前一天签收、启用之后才完成的单，算在启用日，不然这批货就丢了。
            if (signedAt < setting.EnabledDate.Date)
            {
                signedAt = setting.EnabledDate.Date;
            }
        }
        else
        {
            (drafts, var error) = StoreInventoryReceiptPlanner.PlanAll(plans, request?.Lines);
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
        // 从哪一刻起算：进货单上填过以前某天的入库日期的按那天，没填的、填的就是今天的是现在；超期补的按单据日期（货其实早到了）。
        // 进货单后来才匹配好的行，货是和第一次那批一起到的，跟第一次的时间走。
        // 签收自动入库的按签收那一刻：订单隔天才标完成、由每小时的任务补的，这中间卖掉的才减得对。
        // 因为「数量不对」撤过、改好再入的，照原来那次的时刻。
        var redone = active.Count == 0 && !actor.IsAutomatic ? await FindRedoneArrivalAsync(document, setting.StoreCode, localNow) : null;
        var effectiveAt = document.MovementType == StoreStockMovementTypes.SupplierInvoice && first != null
            ? first.EffectiveAt
            : signedAt
                ?? redone?.Earliest
                ?? (actor.Method == StoreStockReceiveMethods.Overdue || document.InboundDate < localNow.Date ? document.EffectiveDate : localNow);
        var priorInboundDate = first != null ? first.PriorInboundDate : document.InboundDate;
        var batchGuid = UuidHelper.GenerateUuid7();
        await StoreStockMovementWriter.InsertAsync(_db, drafts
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
                EffectiveAt = redone?.Of(draft) ?? effectiveAt,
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
        // 入库日期是分店当地的日期；补入库时保留第一次的。一行都不用入的单不写：原来的日期只记在流水上，没有流水撤销时就还原不了。
        await UpdateInboundStatusAsync(document, status, first != null || drafts.Count == 0 ? document.InboundDate : effectiveAt.Date);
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
        var (document, setting, active, utcNow, _) = locked;
        // 一行流水都没有、但状态是已入库的：整张单都不用入库（全是无码商品之类），也允许退回待入库。
        if (active.Count == 0 && document.InboundStatus != InboundStatuses.Received)
        {
            return Fail(409, StoreInventoryErrorCodes.DocumentNotReceived, "这张单还没有入库，不用撤销");
        }
        // 「数量不对，要重录」放行：改好会再入一次，数最后是平的；而且总部要改已入库的订单只有先撤销入库这一条路，
        // 箱又可能已经被对方签收、撤不回来，连它也拦，这张单就再也改不了。
        if (document.MovementType == StoreStockMovementTypes.WarehouseOrder
            && reason != StoreStockUndoReasons.WrongQuantity
            && await FindCartonStillOutAsync(document.DocumentGuid, setting.StoreCode) is { } cartonNo)
        {
            return Fail(
                409, StoreInventoryErrorCodes.UndoDispatchFirst,
                $"这张订单的箱 {cartonNo} 已经从本店发出去，发出时库存减过了，再撤销入库会多减一次。"
                + "发错了就先在打包里撤销发出；只是数量不对，原因选「数量不对，要重录」");
        }

        await StoreStockMovementWriter.ReverseAsync(_db, active, reason, note, op, utcNow, locked.LocalNow);

        // 入库日期还原成入库前的样子，单据重新变成「待入库」，改好之后可以再入一次。没有流水的单入库时就没改过日期。
        var restored = active.MinBy(movement => movement.OccurredAtUtc) is { } first
            ? document.WithInboundDate(first.PriorInboundDate)
            : document;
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

    /// <summary>
    /// 这张订单的货里，从本店按箱发出去、还没回来的一只箱的箱号；没有就是空。发出时已经按箱减过，再撤掉订单的入库就多减一次。
    /// 和发出那头的「先入库再发出」是一对（<see cref="PackingTransferStock"/>）：调货流水的来源行记着那一程箱关联的订单，
    /// 一只箱一程一个批次号，发出比收回多就是还在外面。不看箱现在关联哪张订单：旧箱会改装成别的订单。
    /// </summary>
    private async Task<string?> FindCartonStillOutAsync(string orderGuid, string storeCode)
    {
        var trips = await _db.Queryable<StoreStockMovement>()
            .With(StoreInventoryTransaction.SeekOnly)
            .Where(movement =>
                movement.StoreCode == storeCode
                && movement.SourceLineGuid == orderGuid
                && (movement.MovementType == StoreStockMovementTypes.TransferOut
                    || movement.MovementType == StoreStockMovementTypes.TransferIn)
                && !movement.IsReversal
                && !movement.IsReversed)
            .Select(movement => new { movement.SourceGuid, movement.SourceNo, movement.BatchGuid, movement.MovementType })
            .Distinct()
            .ToListAsync();
        return trips
            .GroupBy(trip => trip.SourceGuid, StringComparer.OrdinalIgnoreCase)
            .Where(carton => carton.Sum(trip => trip.MovementType == StoreStockMovementTypes.TransferOut ? 1 : -1) > 0)
            .Select(carton => carton.First().SourceNo)
            .Order(StringComparer.Ordinal)
            .FirstOrDefault();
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
        return new LockedDocument(
            document, setting, active, timeProvider.GetUtcNow().UtcDateTime, await StoreInventoryTime.GetZoneAsync(_db, setting.StoreCode));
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

    /// <summary>
    /// 这张单上次是因为「数量不对，要重录」撤的：那时货已经到了，只是数录错了。改好再入，要照原来那一刻算；
    /// 按现在算的话，中间盘过的商品，这批货已经在实盘数里，会再加一遍。
    /// 别的原因撤的不沿用：点错单是货还没到，货退回去了是要等它再来。
    /// </summary>
    private async Task<RedoneArrival?> FindRedoneArrivalAsync(StockDocument document, string storeCode, DateTime localNow)
    {
        var history = await _db.Queryable<StoreStockMovement>()
            .Where(movement => movement.SourceGuid == document.DocumentGuid && movement.MovementType == document.MovementType && movement.StoreCode == storeCode)
            .ToListAsync();
        if (history.Where(movement => movement.IsReversal).MaxBy(movement => movement.OccurredAtUtc)
            is not { Reason: StoreStockUndoReasons.WrongQuantity } last)
        {
            return null;
        }
        var undone = history
            .Where(movement => movement.IsReversal && movement.BatchGuid == last.BatchGuid)
            .Select(movement => movement.ReversesMovementGuid)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var arrival = new RedoneArrival(history.Where(movement => undone.Contains(movement.MovementGuid)).ToList());
        // 撤销之后人又另填了入库日期的，以填的为准。这两种不算另填：还是入库之前那一天的，是撤销时还原的，没人动过
        // （预填的是以后某天、货提前到了的，和入库那一刻本来就对不上）；填的是以后某天的，货早就到过了，那不是到货的日子。
        var refilled = document.InboundDate is { } filled
            && filled.Date <= localNow.Date
            && filled.Date != arrival.Earliest.Date
            && filled.Date != arrival.PriorInboundDate?.Date;
        return refilled ? null : arrival;
    }

    /// <summary>被撤掉的那一次入库，各行原来是从哪一刻起算的。分几次签收的订单，每一行的时刻不一样。</summary>
    private sealed class RedoneArrival(IReadOnlyCollection<StoreStockMovement> undone)
    {
        private readonly Dictionary<(string Line, string Slot), DateTime> _byLine = undone
            .GroupBy(movement => Key(movement.SourceLineGuid, movement.SetCodeId))
            .ToDictionary(line => line.Key, line => line.Min(movement => movement.EffectiveAt));

        public DateTime Earliest { get; } = undone.Min(movement => movement.EffectiveAt);

        /// <summary>那一次入库之前，单据上填的入库日期。</summary>
        public DateTime? PriorInboundDate { get; } = undone.First().PriorInboundDate;

        /// <summary>改单时新加的行，货也是和那一批一起到的。</summary>
        public DateTime Of(ReceiptDraft draft) => _byLine.GetValueOrDefault(Key(draft.LineGuid, draft.SetCodeId), Earliest);

        private static (string, string) Key(string? lineGuid, string setCodeId) =>
            ((lineGuid ?? string.Empty).ToUpperInvariant(), setCodeId.ToUpperInvariant());
    }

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

    /// <summary>这些订单里，哪些有分店签收了的箱（口径见 <see cref="StoreInventoryReceiptPlanner.IsSigned"/>）。</summary>
    private async Task<HashSet<string>> GetSignedOrderGuidsAsync(string storeCode, IReadOnlyCollection<string> orderGuids)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in orderGuids.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            result.UnionWith((await _db.Queryable<PackCarton>()
                .Where(carton =>
                    carton.OrderGUID != null && guids.Contains(carton.OrderGUID)
                    && carton.Status != PackCartonStatuses.Voided
                    && carton.OwnerCode == storeCode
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
    private async Task<SignedCartons> GetSignedCartonsAsync(StockDocument document, IReadOnlyList<StoreStockMovement> active)
    {
        var orderGuid = document.DocumentGuid;
        var cartons = (await _db.Queryable<PackCarton>()
            .Where(carton => carton.OrderGUID == orderGuid && carton.Status != PackCartonStatuses.Voided)
            .ToListAsync())
            .Where(carton => StoreInventoryReceiptPlanner.IsRealCarton(carton.BatchGUID, carton.ActivatedAtUtc))
            .ToList();
        var signed = cartons
            .Where(carton => StoreInventoryReceiptPlanner.IsSigned(carton.OwnerCode, carton.ReceivedAtUtc, document.StoreCode))
            .OrderBy(carton => carton.ReceivedAtUtc)
            .ToList();
        var signedGuids = signed.Select(carton => carton.CartonGUID).ToList();
        var items = signedGuids.Count == 0
            ? []
            : await _db.Queryable<PackCartonItem>().Where(item => signedGuids.Contains(item.CartonGUID)).ToListAsync();
        // 这次入的是上一批之后才签收的箱，按其中最早的一只算；没有新签收的（比如没到的那箱作废了，把余数补齐）按最后一只。
        var lastReceivedAt = active.Count == 0 ? DateTime.MinValue : active.Max(movement => movement.OccurredAtUtc);
        var arrived = signed.FirstOrDefault(carton => carton.ReceivedAtUtc > lastReceivedAt) ?? signed.LastOrDefault();
        return new SignedCartons(
            items
                .GroupBy(item => item.ProductCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => (decimal)group.Sum(item => item.Quantity), StringComparer.OrdinalIgnoreCase),
            signed.Count > 0 && signed.Count == cartons.Count,
            arrived?.ReceivedAtUtc);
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
