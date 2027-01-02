using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Packing;

/// <summary>
/// 调货联动分店库存，以及撤销发出、撤销签收（分店库存第 4 批，方案 docs/plans/2026-12-31-store-inventory.md 3.6）。
/// 发出：发出方开了库存就按箱减；签收：接收方开了库存就按箱加（箱关联的是接收方自己的订单时除外，那是按订单入库）。
/// 按订单入库到店的箱，订单还没入库就不能发出：先入库，不然货没进库存就先减一次。
/// 撤销跟着分店库存的开关走：箱 / 托盘退回上一步，库存流水补一条反向的，原来的记录不删。
/// 撤销发出：发出方是开了库存的分店。撤销签收：接收方是开了库存的分店；
/// 或者接收方是总仓、货是开了库存的分店发来的（总仓签错了，退回去分店才能撤销发出把库存补回来）。
/// 没有一家店启用库存时，这里的每一步都不写任何东西，调货的请求和结果和原来完全一样。
/// </summary>
internal sealed partial class PackingService
{
    private sealed record UndoDenial(int StatusCode, string ErrorCode, string Message);

    // ---- 库存流水：改箱之前先读好（Plan…），事务的最后一步才写（ApplyStockAsync），提交之后再重算（RefreshStockAsync） ----

    /// <summary>这个地点是不是开了库存的分店。总仓、没登记库存模块（测试里单独建的服务）都不是。</summary>
    private async Task<bool> IsStockStoreAsync(string? ownerCode) =>
        transferStock != null && await transferStock.FindEnabledStoreAsync(ownerCode) != null;

    /// <summary>
    /// 发出之前：这些箱里有没有按订单入库到店、订单却还没入库的；有就返回订单号（只有发出方开了库存才会有）。
    /// 要在改箱之前调用。
    /// </summary>
    private Task<string?> FindUnreceivedOrderAsync(IReadOnlyList<PackCarton> cartons, string originCode) =>
        transferStock == null ? Task.FromResult<string?>(null) : transferStock.FindUnreceivedOrderAsync(cartons, originCode);

    private static string DescribeUnreceivedOrder(string subject, string orderNo) =>
        $"{subject}对应的仓库订单 {orderNo} 还没入库，现在发出会让库存多减一次。请先在库存管理里把这张订单入库，再发出";

    private Task<PackingStockPlan> PlanDispatchStockAsync(IReadOnlyList<PackCarton> cartons, string originCode, PackingOperator op, DateTime now) =>
        transferStock == null ? Task.FromResult(PackingStockPlan.None) : transferStock.PlanDispatchAsync(cartons, originCode, op, now);

    /// <summary>要在签收改箱之前调用：要看箱签收前归谁。</summary>
    private Task<PackingStockPlan> PlanReceiveStockAsync(IReadOnlyList<PackCarton> cartons, string destinationCode, PackingOperator op, DateTime now) =>
        transferStock == null ? Task.FromResult(PackingStockPlan.None) : transferStock.PlanReceiveAsync(cartons, destinationCode, op, now);

    /// <summary>必须是事务里的最后一步：写下流水之后不再读任何东西，不会和拿着分店锁的库存重算互相等。</summary>
    private Task ApplyStockAsync(PackingStockPlan plan, PackingOperator op) =>
        transferStock == null || plan.IsEmpty ? Task.CompletedTask : transferStock.ApplyAsync(plan, op);

    /// <summary>打包的事务提交之后，把动过的商品的库存重算一遍；没算成不影响打包。</summary>
    private async Task RefreshStockAsync<T>(PackingResult<T> result, PackingStockPlan plan)
    {
        if (transferStock != null && result.Success && !plan.IsEmpty && !_db.Ado.IsAnyTran())
        {
            await transferStock.RefreshAsync(plan);
        }
    }

    // ---- 撤销发出 ----

    public async Task<PackingResult<PackingCartonDetailDto>> UndoDispatchCartonAsync(PackingOperator op, string cartonGuid)
    {
        var stock = PackingStockPlan.None;
        var result = await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            // 在路上的箱所属地点还是发出方：只有发出方能撤销，别人的箱按「找不到」处理。
            if (carton == null || carton.Status == PackCartonStatuses.Voided || !op.Has(carton.OwnerCode))
            {
                return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
            }

            if (carton.Status != PackCartonStatuses.InTransit)
            {
                return CartonFail(409, PackingErrorCodes.NotInTransit, "这只箱不在路上，不能撤销发出");
            }

            if (carton.PalletGUID != null)
            {
                return CartonFail(409, PackingErrorCodes.CartonOnPallet, "该箱在托盘上，请撤销整个托盘的发出");
            }

            var denied = await CheckUndoAllowedAsync(op, carton.OwnerCode, null, "撤销发出");
            if (denied != null)
            {
                return CartonFail(denied.StatusCode, denied.ErrorCode, denied.Message);
            }

            var now = UtcNow();
            var plan = await transferStock!.PlanUndoDispatchAsync([carton], carton.OwnerCode, now);
            await UndoDispatchCartonCoreAsync(carton, op, now);
            await AddEventAsync(
                PackTargetTypes.Carton,
                carton.CartonGUID,
                PackEventActions.DispatchUndone,
                $"原{await DescribeDestinationAsync(carton.DestinationCode)}",
                op,
                now
            );
            var detail = await BuildCartonDetailAsync(carton, null);
            await ApplyStockAsync(plan, op);
            stock = plan;
            return PackingResult<PackingCartonDetailDto>.Ok(detail);
        });
        await RefreshStockAsync(result, stock);
        return result;
    }

    public async Task<PackingResult<PackingPalletDetailDto>> UndoDispatchPalletAsync(PackingOperator op, string palletGuid)
    {
        var stock = PackingStockPlan.None;
        var result = await ExecuteInTransactionAsync(async () =>
        {
            var pallet = await LockPalletAsync(palletGuid);
            if (pallet == null || pallet.Status == PackPalletStatuses.Voided || !op.Has(pallet.OwnerCode))
            {
                return PalletFail(404, PackingErrorCodes.PalletNotFound, "找不到该托盘");
            }

            if (pallet.Status != PackPalletStatuses.InTransit)
            {
                return PalletFail(409, PackingErrorCodes.NotInTransit, "这个托盘不在路上，不能撤销发出");
            }

            var cartons = await LockPalletCartonsAsync(palletGuid);
            if (cartons.Count == 0 || cartons.Any(carton => carton.Status != PackCartonStatuses.InTransit))
            {
                // 对方已经签收的箱归对方了，这里不能替对方退回来。
                return PalletFail(409, PackingErrorCodes.PalletPartlyReceived, "托盘上已经有箱被签收，不能撤销发出；请收货方先撤销签收");
            }

            var denied = await CheckUndoAllowedAsync(op, pallet.OwnerCode, null, "撤销发出");
            if (denied != null)
            {
                return PalletFail(denied.StatusCode, denied.ErrorCode, denied.Message);
            }

            var now = UtcNow();
            var plan = await transferStock!.PlanUndoDispatchAsync(cartons, pallet.OwnerCode, now);
            foreach (var carton in cartons)
            {
                // 箱上的去向、怎么送是发出时从托盘抄过来的，箱还在托盘上，留着。
                await UndoDispatchCartonCoreAsync(carton, op, now);
            }

            pallet.Status = PackPalletStatuses.Sealed;
            pallet.DispatchedAtUtc = null;
            pallet.DispatchedByName = null;
            MarkUpdated(pallet, op, now);
            await _db.Updateable(pallet).ExecuteCommandAsync();
            await AddEventAsync(
                PackTargetTypes.Pallet,
                pallet.PalletGUID,
                PackEventActions.DispatchUndone,
                $"原{await DescribeDestinationAsync(pallet.DestinationCode)} · {cartons.Count} 箱",
                op,
                now
            );
            var detail = await BuildPalletDetailAsync(pallet);
            await ApplyStockAsync(plan, op);
            stock = plan;
            return PackingResult<PackingPalletDetailDto>.Ok(detail);
        });
        await RefreshStockAsync(result, stock);
        return result;
    }

    // ---- 撤销签收 ----

    public async Task<PackingResult<PackingCartonDetailDto>> UndoReceiveCartonAsync(PackingOperator op, string cartonGuid)
    {
        var stock = PackingStockPlan.None;
        var result = await ExecuteInTransactionAsync(async () =>
        {
            // 锁序和整托签收一致：先托盘、后箱。
            var palletGuid = await _db.Queryable<PackCarton>()
                .Where(item => item.CartonGUID == cartonGuid)
                .Select(item => item.PalletGUID)
                .FirstAsync();
            var pallet = string.IsNullOrEmpty(palletGuid) ? null : await LockPalletAsync(palletGuid);
            var carton = await LockCartonAsync(cartonGuid);
            // 签收后的箱归接收方：只有接收方能撤销，别人的箱按「找不到」处理。
            if (carton == null || carton.Status == PackCartonStatuses.Voided || !op.Has(carton.OwnerCode))
            {
                return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
            }

            var notReceived = ExplainNotReceivedAsIs(carton);
            if (notReceived != null)
            {
                return CartonFail(409, notReceived.ErrorCode, notReceived.Message);
            }

            // 箱在托盘上：托盘要么还在路上（部分签收），要么整托签收后原样没动；别的情况说明签收后托盘变过。
            var palletFullyReceived = false;
            var onChangedPallet = false;
            if (carton.PalletGUID != null)
            {
                if (pallet == null || !SameCode(pallet.PalletGUID, carton.PalletGUID))
                {
                    return CartonFail(409, PackingErrorCodes.ChangedAfterReceive, "这只箱刚被移动过，请刷新后重试");
                }

                var stillInTransit = pallet.Status == PackPalletStatuses.InTransit
                    && SameCode(pallet.OwnerCode, carton.OriginCode)
                    && SameCode(pallet.DestinationCode, carton.OwnerCode);
                palletFullyReceived = !stillInTransit
                    && IsReceivedAsIs(pallet)
                    && SameCode(pallet.OriginCode, carton.OriginCode)
                    && SameCode(pallet.OwnerCode, carton.OwnerCode);
                // 托盘动过（签收后才放上去的，或整托签收后重新开过托）：箱本身没变，移出托盘就能撤销。
                // 这里先记下、不急着拒绝：要先过下面「这个人能不能撤销」那一关，免得让没权限的人白去移一趟箱。
                onChangedPallet = !stillInTransit && !palletFullyReceived;
            }

            var receiverCode = carton.OwnerCode;
            var denied = await CheckUndoAllowedAsync(op, receiverCode, carton.OriginCode, "撤销签收");
            if (denied != null)
            {
                return CartonFail(denied.StatusCode, denied.ErrorCode, denied.Message);
            }

            if (onChangedPallet)
            {
                return CartonFail(409, PackingErrorCodes.CartonOnChangedPallet, "这只箱在托盘上，请先把箱移出托盘，再撤销签收");
            }

            var now = UtcNow();
            var plan = await transferStock!.PlanUndoReceiveAsync([carton], receiverCode, now);
            // 按订单入库到店、订单已经入了库的箱：先撤销入库，否则箱退回去了、库存还留着。
            if (await transferStock.HasLiveOrderReceiptAsync([carton], receiverCode))
            {
                return CartonFail(409, PackingErrorCodes.OrderReceivedInStock, "这只箱对应的仓库订单已经入库，请先在库存管理里撤销入库，再撤销签收");
            }

            await UndoReceiveCartonCoreAsync(carton, receiverCode, op, now);
            if (palletFullyReceived)
            {
                await UndoReceivePalletCoreAsync(pallet!, receiverCode, op, now, $"箱 {carton.CartonNo} 撤销签收，托盘回到部分签收");
            }
            else if (pallet != null)
            {
                await TouchPalletAsync(pallet, op, now);
            }

            var detail = await BuildCartonDetailAsync(carton, null);
            await ApplyStockAsync(plan, op);
            stock = plan;
            return PackingResult<PackingCartonDetailDto>.Ok(detail);
        });
        await RefreshStockAsync(result, stock);
        return result;
    }

    public async Task<PackingResult<PackingPalletDetailDto>> UndoReceivePalletAsync(PackingOperator op, string palletGuid)
    {
        var stock = PackingStockPlan.None;
        var result = await ExecuteInTransactionAsync(async () =>
        {
            var pallet = await LockPalletAsync(palletGuid);
            if (pallet == null || pallet.Status == PackPalletStatuses.Voided || !op.Has(pallet.OwnerCode))
            {
                return PalletFail(404, PackingErrorCodes.PalletNotFound, "找不到该托盘");
            }

            if (!IsReceivedAsIs(pallet))
            {
                return pallet.ReceivedAtUtc != null && !SameCode(pallet.OriginCode, pallet.OwnerCode) && pallet.DispatchedAtUtc <= pallet.ReceivedAtUtc
                    ? PalletFail(409, PackingErrorCodes.ChangedAfterReceive, "这个托盘签收后重新开过托，不能整托撤销签收")
                    : PalletFail(409, PackingErrorCodes.NotReceived, "这个托盘不是整托签收后原样存放的状态，不能撤销签收");
            }

            var cartons = await LockPalletCartonsAsync(palletGuid);
            if (cartons.Count == 0)
            {
                return PalletFail(409, PackingErrorCodes.PalletEmpty, "托盘上没有箱");
            }

            if (cartons.Any(carton =>
                    !IsReceivedAsIs(carton)
                    || !SameCode(carton.OriginCode, pallet.OriginCode)
                    || !SameCode(carton.OwnerCode, pallet.OwnerCode)))
            {
                return PalletFail(409, PackingErrorCodes.ChangedAfterReceive, "托盘上有的箱签收后有变动，不能整托撤销签收");
            }

            var receiverCode = pallet.OwnerCode;
            var denied = await CheckUndoAllowedAsync(op, receiverCode, pallet.OriginCode, "撤销签收");
            if (denied != null)
            {
                return PalletFail(denied.StatusCode, denied.ErrorCode, denied.Message);
            }

            var now = UtcNow();
            var plan = await transferStock!.PlanUndoReceiveAsync(cartons, receiverCode, now);
            if (await transferStock.HasLiveOrderReceiptAsync(cartons, receiverCode))
            {
                return PalletFail(409, PackingErrorCodes.OrderReceivedInStock, "托盘上的箱对应的仓库订单已经入库，请先在库存管理里撤销入库，再撤销签收");
            }

            foreach (var carton in cartons)
            {
                await UndoReceiveCartonCoreAsync(carton, receiverCode, op, now);
            }

            await UndoReceivePalletCoreAsync(pallet, receiverCode, op, now, $"整托撤销签收 · {cartons.Count} 箱");
            var detail = await BuildPalletDetailAsync(pallet);
            await ApplyStockAsync(plan, op);
            stock = plan;
            return PackingResult<PackingPalletDetailDto>.Ok(detail);
        });
        await RefreshStockAsync(result, stock);
        return result;
    }

    // ---- 公共部分 ----

    /// <summary>
    /// 撤销跟着分店库存的开关走：所属地点是开了库存的分店才有；没开库存的分店，调货流程和原来完全一样，没有撤销。
    /// 总仓没有库存开关：只有「撤销签收」、而且货是开了库存的分店发来的才有（senderCode 传发出方）。
    /// 权限和重新开箱 / 开托同一档：店长、仓库经理，或单独授了「分店重新开箱」的人。
    /// </summary>
    private async Task<UndoDenial?> CheckUndoAllowedAsync(PackingOperator op, string ownerCode, string? senderCode, string action)
    {
        if (!await CanUndoAtAsync(ownerCode, senderCode))
        {
            return new UndoDenial(
                409,
                PackingErrorCodes.UndoNotAvailable,
                PackOwners.IsWarehouse(ownerCode) ? $"总仓的这只箱 / 托盘不能{action}" : $"这家店还没有启用库存，不能{action}");
        }

        return op.CanReopenAt(ownerCode)
            ? null
            : new UndoDenial(403, PackingErrorCodes.NotAllowed, $"你没有{action}的权限，请找店长或仓库经理");
    }

    /// <summary>
    /// 「可以撤销」只给所属地点的账号看。别的地点也看得到详情的只有查看和签收前扫码这几处（在路上的箱，收货方看得到）：
    /// 撤销发出是发出方的事，收货方那边不输出，没开库存的分店看开了库存的分店发来的箱，返回内容和原来一样。
    /// 其余接口都要先是所属地点的人才能操作，不用再过这一道。
    /// </summary>
    private static PackingCartonDetailDto ForViewer(PackingOperator op, PackingCartonDetailDto detail)
    {
        if (!op.Has(detail.OwnerCode))
        {
            detail.CanUndoDispatch = null;
            detail.CanUndoReceive = null;
        }

        return detail;
    }

    /// <inheritdoc cref="ForViewer(PackingOperator, PackingCartonDetailDto)"/>
    private static PackingPalletDetailDto ForViewer(PackingOperator op, PackingPalletDetailDto detail)
    {
        if (!op.Has(detail.OwnerCode))
        {
            detail.CanUndoDispatch = null;
            detail.CanUndoReceive = null;
        }

        return detail;
    }

    /// <summary>这个地点有没有撤销：见 <see cref="CheckUndoAllowedAsync"/>。senderCode 只在撤销签收时传。</summary>
    private async Task<bool> CanUndoAtAsync(string ownerCode, string? senderCode) =>
        await IsStockStoreAsync(ownerCode)
        || (senderCode != null && PackOwners.IsWarehouse(ownerCode) && await IsStockStoreAsync(senderCode));

    /// <summary>
    /// 签收后原样存放：最近一步是签收（之后没有再发出），签收后没有重新开过箱。
    /// 发出会把来源改成自己，所以「来源就是现在的所属地点」说明最近一步不是签收。
    /// </summary>
    private static bool IsReceivedAsIs(PackCarton carton) =>
        carton.Status == PackCartonStatuses.Sealed
        && carton.ReceivedAtUtc is { } receivedAt
        && !SameCode(carton.OriginCode, carton.OwnerCode)
        && carton.DispatchedAtUtc is { } dispatchedAt
        && dispatchedAt <= receivedAt
        && (carton.SealedAtUtc is not { } sealedAt || sealedAt <= receivedAt);

    private static bool IsReceivedAsIs(PackPallet pallet) =>
        pallet.Status == PackPalletStatuses.Sealed
        && pallet.ReceivedAtUtc is { } receivedAt
        && !SameCode(pallet.OriginCode, pallet.OwnerCode)
        && pallet.DispatchedAtUtc is { } dispatchedAt
        && dispatchedAt <= receivedAt
        && (pallet.SealedAtUtc is not { } sealedAt || sealedAt <= receivedAt);

    /// <summary>这只箱为什么不能撤销签收；可以时为空。</summary>
    private static UndoDenial? ExplainNotReceivedAsIs(PackCarton carton)
    {
        if (IsReceivedAsIs(carton))
        {
            return null;
        }

        var lastStepIsReceive = carton.ReceivedAtUtc is { } receivedAt
            && !SameCode(carton.OriginCode, carton.OwnerCode)
            && carton.DispatchedAtUtc is { } dispatchedAt
            && dispatchedAt <= receivedAt;
        // 最近一步确实是签收，只是之后重新开过箱：箱里的货可能已经变了，退回去会和发出时对不上。
        return lastStepIsReceive && carton.Status != PackCartonStatuses.InTransit
            ? new UndoDenial(409, PackingErrorCodes.ChangedAfterReceive, "这只箱签收后重新开过箱，箱里的货可能已经变了，不能撤销签收")
            : new UndoDenial(409, PackingErrorCodes.NotReceived, "这只箱不是签收后原样存放的状态，不能撤销签收");
    }

    /// <summary>托盘上没作废的箱，按箱号顺序逐只加锁后返回（锁序：先托盘、后箱）。</summary>
    private async Task<List<PackCarton>> LockPalletCartonsAsync(string palletGuid)
    {
        var guids = await _db.Queryable<PackCarton>()
            .Where(carton => carton.PalletGUID == palletGuid && carton.Status != PackCartonStatuses.Voided)
            .Select(carton => carton.CartonGUID)
            .ToListAsync();
        var cartons = new List<PackCarton>();
        foreach (var guid in guids.OrderBy(guid => guid, StringComparer.Ordinal))
        {
            var carton = await LockCartonAsync(guid);
            if (carton != null && carton.Status != PackCartonStatuses.Voided && SameCode(carton.PalletGUID, palletGuid))
            {
                cartons.Add(carton);
            }
        }

        return cartons;
    }

    /// <summary>箱回到已封箱，仍归发出方。来源（标签上的 FROM）保持为发出方自己。</summary>
    private async Task UndoDispatchCartonCoreAsync(PackCarton carton, PackingOperator op, DateTime now)
    {
        carton.Status = PackCartonStatuses.Sealed;
        carton.DispatchedAtUtc = null;
        carton.DispatchedByName = null;
        MarkUpdated(carton, op, now);
        await _db.Updateable(carton).ExecuteCommandAsync();
    }

    /// <summary>
    /// 箱回到在路上：所属地点还给发出方，去向指回接收方。运输公司签收时已经清掉，找不回来。
    /// 签收人和签收时间还原成上一程的：发出方自己以前签收过这只箱的话，那一次的签收还在（发出不会清它），
    /// 订单入库就是靠「归本店、有签收时间」认这只箱到没到；清成空的话，这只箱回到发出方手里会被当成没到过。
    /// </summary>
    private async Task UndoReceiveCartonCoreAsync(PackCarton carton, string receiverCode, PackingOperator op, DateTime now)
    {
        var previous = await FindPreviousReceiptAsync(carton.CartonGUID);
        carton.OwnerCode = carton.OriginCode;
        carton.Status = PackCartonStatuses.InTransit;
        carton.DestinationType = PackOwners.IsWarehouse(receiverCode) ? PackDestinationTypes.Warehouse : PackDestinationTypes.Store;
        carton.DestinationCode = receiverCode;
        carton.LocationCode = null;
        carton.ReceivedAtUtc = previous?.CreatedAtUtc;
        carton.ReceivedByName = previous?.OperatorName;
        MarkUpdated(carton, op, now);
        await _db.Updateable(carton).ExecuteCommandAsync();
        await AddEventAsync(
            PackTargetTypes.Carton,
            carton.CartonGUID,
            PackEventActions.ReceiveUndone,
            $"退回在路上 · 来自 {carton.OriginName}",
            op,
            now
        );
    }

    /// <summary>
    /// 这只箱上一程的签收：把操作记录里的「签收」和「撤销签收」按先后配对，去掉正在撤销的这一次，剩下最近的那一次。
    /// 要在写这一次的「撤销签收」记录之前调用。没有上一程（箱是发出方自己建的）返回空。
    /// </summary>
    private async Task<PackEvent?> FindPreviousReceiptAsync(string cartonGuid)
    {
        var events = await _db.Queryable<PackEvent>()
            .Where(item =>
                item.TargetType == PackTargetTypes.Carton
                && item.TargetGUID == cartonGuid
                && (item.Action == PackEventActions.Received || item.Action == PackEventActions.ReceiveUndone))
            .ToListAsync();
        var receipts = new Stack<PackEvent>();
        // 记录编号是按时间递增的，同一时刻的两条也分得出先后。
        foreach (var item in events.OrderBy(item => item.CreatedAtUtc).ThenBy(item => item.EventGUID, StringComparer.Ordinal))
        {
            if (item.Action == PackEventActions.Received)
            {
                receipts.Push(item);
            }
            else if (receipts.Count > 0)
            {
                receipts.Pop();
            }
        }

        // 栈顶是正在撤销的这一次。
        if (receipts.Count > 0)
        {
            receipts.Pop();
        }

        return receipts.Count > 0 ? receipts.Peek() : null;
    }

    private async Task UndoReceivePalletCoreAsync(PackPallet pallet, string receiverCode, PackingOperator op, DateTime now, string detail)
    {
        pallet.OwnerCode = pallet.OriginCode;
        pallet.Status = PackPalletStatuses.InTransit;
        pallet.DestinationType = PackOwners.IsWarehouse(receiverCode) ? PackDestinationTypes.Warehouse : PackDestinationTypes.Store;
        pallet.DestinationCode = receiverCode;
        pallet.LocationCode = null;
        pallet.ReceivedAtUtc = null;
        pallet.ReceivedByName = null;
        MarkUpdated(pallet, op, now);
        await _db.Updateable(pallet).ExecuteCommandAsync();
        await AddEventAsync(PackTargetTypes.Pallet, pallet.PalletGUID, PackEventActions.ReceiveUndone, detail, op, now);
    }
}
