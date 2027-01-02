using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.Packing;

public interface IPackingService
{
    // 箱
    /// <summary>take：最多取几只，不传为 200，上限 1000（「加载更多」用）；空箱标筛选不受它影响。</summary>
    Task<PackingResult<PackingCartonListDto>> ListCartonsAsync(PackingOperator op, string? ownerCode, string? filter, string? keyword, bool mine, int? take = null);

    Task<PackingResult<PackingCartonDetailDto>> CreateCartonAsync(PackingOperator op, PackingCreateCartonRequestDto request);

    Task<PackingResult<PackingCartonDetailDto>> GetCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingCartonDetailDto>> ScanIntoCartonAsync(PackingOperator op, string cartonGuid, PackingScanRequestDto request);

    /// <summary>
    /// 不带 setCodeId：该商品在本箱的总数量，0 = 从箱里移除。
    /// 带 setCodeId（只有开了库存的分店、套装才认）：把这个子项的件数改成 quantity，没分子项的那部分不动。
    /// </summary>
    Task<PackingResult<PackingCartonDetailDto>> SetCartonItemQuantityAsync(PackingOperator op, string cartonGuid, string productCode, int quantity, string? setCodeId = null);

    /// <summary>只查不装：认出扫到的商品，带回它在这只箱里已有多少件（「自动添加」关闭时先给人看数量再决定）。</summary>
    Task<PackingResult<PackingCartonLookupDto>> LookupForCartonAsync(PackingOperator op, string cartonGuid, string? code, string? productCode);

    /// <summary>清空箱内全部商品；箱号、去向、备注都保留，箱仍在装箱中。</summary>
    Task<PackingResult<PackingCartonDetailDto>> ClearCartonItemsAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingCartonDetailDto>> UpdateCartonHeaderAsync(PackingOperator op, string cartonGuid, PackingCartonHeaderRequestDto request);

    /// <summary>只改备注，不碰去向 / 订货单 / 重量；传空表示删掉备注。</summary>
    Task<PackingResult<PackingCartonDetailDto>> SetCartonRemarkAsync(PackingOperator op, string cartonGuid, string? remark);

    Task<PackingResult<PackingCartonDetailDto>> SealCartonAsync(PackingOperator op, string cartonGuid, PackingSealRequestDto request);

    Task<PackingResult<PackingCartonDetailDto>> ReopenCartonAsync(PackingOperator op, string cartonGuid);

    /// <summary>照一只已封箱的箱建若干只一样的新箱，直接已封箱（见 PackingService.CopyCarton.cs）。</summary>
    Task<PackingResult<PackingCopyCartonsDto>> CopyCartonAsync(PackingOperator op, string cartonGuid, PackingCopyCartonRequestDto request);

    Task<PackingResult<PackingCartonDetailDto>> VoidCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingCartonDetailDto>> SetCartonLocationAsync(PackingOperator op, string cartonGuid, string? locationCode);

    // 空箱标（批量预打印，见 PackingService.BlankCartons.cs）
    Task<PackingResult<PackingBatchCreateDto>> CreateCartonBatchAsync(PackingOperator op, PackingCreateBatchRequestDto request);

    Task<PackingResult<PackingBatchListDto>> ListBatchesAsync(PackingOperator op, string? ownerCode, int? limit);

    Task<PackingResult<PackingBatchDetailDto>> GetBatchAsync(PackingOperator op, string batchGuid);

    Task<PackingResult<PackingLabelsPrintedDto>> MarkLabelsPrintedAsync(PackingOperator op, IReadOnlyList<string>? cartonGuids);

    Task<PackingResult<PackingCartonDetailDto>> ActivateCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingVoidBlankDto>> VoidBlankCartonsAsync(PackingOperator op, IReadOnlyList<string>? cartonGuids);

    Task<PackingResult<PackingCartonDetailDto>> DispatchCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingCartonDetailDto>> ReceiveCartonAsync(PackingOperator op, string cartonGuid, PackingReceiveCartonRequestDto request);

    // 撤销发出 / 撤销签收（分店库存第 4 批，见 PackingService.Undo.cs）：只对开了库存的分店开放，写反向库存流水，不删记录。
    Task<PackingResult<PackingCartonDetailDto>> UndoDispatchCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingCartonDetailDto>> UndoReceiveCartonAsync(PackingOperator op, string cartonGuid);

    Task<PackingResult<PackingPalletDetailDto>> UndoDispatchPalletAsync(PackingOperator op, string palletGuid);

    Task<PackingResult<PackingPalletDetailDto>> UndoReceivePalletAsync(PackingOperator op, string palletGuid);

    // 托盘
    Task<PackingResult<PackingPalletListDto>> ListPalletsAsync(PackingOperator op, string? ownerCode, string? filter, string? keyword);

    Task<PackingResult<PackingPalletDetailDto>> CreatePalletAsync(PackingOperator op, PackingCreatePalletRequestDto request);

    Task<PackingResult<PackingPalletDetailDto>> GetPalletAsync(PackingOperator op, string palletGuid);

    Task<PackingResult<PackingPalletDetailDto>> AddCartonToPalletAsync(PackingOperator op, string palletGuid, PackingAddCartonRequestDto request);

    Task<PackingResult<PackingPalletDetailDto>> RemoveCartonFromPalletAsync(PackingOperator op, string palletGuid, string cartonGuid);

    Task<PackingResult<PackingPalletDetailDto>> UpdatePalletHeaderAsync(PackingOperator op, string palletGuid, PackingPalletHeaderRequestDto request);

    /// <summary>只改备注，不碰去向 / 运单号 / 重量；传空表示删掉备注。</summary>
    Task<PackingResult<PackingPalletDetailDto>> SetPalletRemarkAsync(PackingOperator op, string palletGuid, string? remark);

    Task<PackingResult<PackingPalletDetailDto>> SealPalletAsync(PackingOperator op, string palletGuid, PackingSealRequestDto request);

    Task<PackingResult<PackingPalletDetailDto>> ReopenPalletAsync(PackingOperator op, string palletGuid);

    Task<PackingResult<PackingPalletDetailDto>> VoidPalletAsync(PackingOperator op, string palletGuid);

    Task<PackingResult<PackingPalletDetailDto>> SetPalletLocationAsync(PackingOperator op, string palletGuid, string? locationCode);

    Task<PackingResult<PackingPalletDetailDto>> DispatchPalletAsync(PackingOperator op, string palletGuid);

    Task<PackingResult<PackingPalletDetailDto>> ReceivePalletAsync(PackingOperator op, string palletGuid, PackingReceivePalletRequestDto request);

    // 签收
    Task<PackingResult<PackingIncomingDto>> ListIncomingAsync(PackingOperator op, string? ownerCode);

    Task<PackingResult<PackingReceiveLookupDto>> LookupForReceiveAsync(PackingOperator op, string? code);

    // 识别、查询、主数据
    Task<PackingResult<PackingResolveDto>> ResolveCodeAsync(PackingOperator op, string? code);

    /// <summary>productCode：一码多品时界面选定的商品，不传时按码识别并取第一个。</summary>
    Task<PackingResult<PackingLocateDto>> LocateProductAsync(PackingOperator op, string? ownerCode, string? code, bool allStores, string? productCode = null);

    Task<PackingResult<List<PackingEventDto>>> ListEventsAsync(PackingOperator op, int targetType, string targetGuid);

    Task<PackingResult<List<PackingCarrierDto>>> ListCarriersAsync(bool includeInactive);

    Task<PackingResult<PackingCarrierDto>> SaveCarrierAsync(PackingOperator op, string? carrierGuid, PackingCarrierSaveRequestDto request);

    Task<PackingResult<List<PackingLocationDto>>> ListLocationsAsync(PackingOperator op, string? ownerCode, bool includeInactive);

    Task<PackingResult<PackingLocationDto>> SaveLocationAsync(PackingOperator op, string? locationGuid, PackingLocationSaveRequestDto request);

    Task<PackingResult<List<PackingOwnerDto>>> ListDestinationsAsync(PackingOperator op, string? ownerCode);

    Task<PackingResult<List<PackingOrderOptionDto>>> SearchOrdersAsync(PackingOperator op, string? keyword);

    // 按订货单装箱（二期：总仓拣货端边拣边装 / 先拣后装）。箱必须属于该订货单、归总仓、还在装箱中；
    // 在调用方已开的事务里执行时加入该事务（见 PackingService.ExecuteInTransactionAsync）。
    /// <summary>该商品在箱里加 / 减 delta 件（可为负）；减到负数返回 409 CARTON_QTY_INSUFFICIENT，什么都不改。</summary>
    Task<PackingResult<PackingCartonDetailDto>> AdjustOrderCartonItemAsync(PackingOperator op, string orderGuid, string cartonGuid, string productCode, int delta);

    /// <summary>
    /// 拣货端扫到空箱标：把「总仓持有、未启用、没商品、没关联订单」的空箱标关联到订货单并启用（去向未指定时默认订货单的分店）。
    /// cartonRef 是箱号或箱 GUID（忽略大小写）。订货单的存在 / 可拣校验由调用方（拣货服务）负责。
    /// </summary>
    Task<PackingResult<PackingCartonDetailDto>> AttachBlankCartonToOrderAsync(PackingOperator op, string orderGuid, string? cartonRef);

    /// <summary>把该商品在箱里的件数设为绝对值（0 = 移除；箱里原本没有也可以直接设），同一请求重复提交结果相同。</summary>
    Task<PackingResult<PackingCartonDetailDto>> SetOrderCartonItemQuantityAsync(PackingOperator op, string orderGuid, string cartonGuid, string productCode, int quantity);

    /// <summary>封箱；传了 palletGuid 时同一事务里再放上托盘，任一步失败整体回滚。</summary>
    Task<PackingResult<PackingCartonDetailDto>> SealOrderCartonAsync(PackingOperator op, string orderGuid, string cartonGuid, PackingSealRequestDto request, string? palletGuid);

    /// <summary>订货单名下全部非作废箱与各商品装箱合计（只读）。</summary>
    Task<PackingOrderSnapshot> GetOrderSnapshotAsync(string orderGuid);

    /// <summary>把订货单名下「装箱中且没有任何商品」的空箱作废（写操作记录），返回作废的箱数。</summary>
    Task<PackingResult<int>> VoidEmptyOrderCartonsAsync(PackingOperator op, string orderGuid);

    // 分店按订单签收（二期）。orderRef 可以是 OrderGUID 或订单号（订单条码 HBSO: 后面是订单号）；
    // 订货单的分店必须在操作人的地点范围内，否则按「找不到订单」处理。
    Task<PackingResult<PackingOrderReceiveDto>> GetOrderReceiveAsync(PackingOperator op, string orderRef);

    Task<PackingResult<PackingOrderReceiveDto>> ReceiveOrderAsync(PackingOperator op, string orderRef, int? expectedCartonCount);
}

/// <summary>
/// 扫码打包：商品 → 箱 →（可选）托盘。每只箱 / 托盘有所属地点（分店或总仓），位置挂在箱 / 托盘上，商品位置由箱明细推导。
/// 店间调货：发出方「发出」后箱变成在路上（所属地点仍是发出方），接收方扫码「签收」后所属地点才换成接收方。
/// 同一只箱 / 同一个托盘的写入先对该行加更新锁再执行，多台设备同时操作时串行化。
/// 装箱不改库存，也不回写订货单。分店启用了库存才有下面两件事（没启用的店，这里和原来完全一样）：
/// 签收会触发分店库存给对应的仓库订单自动入库（见 ReceiveOrdersIntoStockAsync）；
/// 调货发出时发出方减、签收时接收方加，并可以撤销发出、撤销签收（见 PackingService.TransferStock.cs、PackingService.Undo.cs）。
/// </summary>
internal sealed partial class PackingService(
    SqlSugarContext context,
    IConfiguration configuration,
    ILogger<PackingService> logger,
    TimeProvider? timeProvider = null,
    IStoreInventoryReceiptService? inventoryReceipts = null,
    IPackingTransferStock? transferStock = null
) : IPackingService
{
    internal const string CartonPrefix = "BX";
    internal const string PalletPrefix = "PL";
    internal const string LocationPrefix = "LC";
    private const int MaxListItems = 200;

    /// <summary>箱列表「加载更多」的上限：再多该用搜索，不该一直往下翻。</summary>
    private const int MaxCartonListTake = 1000;
    private const int MaxPiecesPerItem = 100000;

    /// <summary>箱 / 托盘备注的最大长度，与数据库列宽一致。</summary>
    private const int MaxRemarkLength = 200;

    /// <summary>待签收 / 最近签收列表里每个托盘最多带多少个订货单。</summary>
    private const int MaxIncomingPalletOrders = 20;
    private const string DefaultTimeZoneId = "Australia/Brisbane";

    private readonly ISqlSugarClient _db = context.Db;
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    // ---- 箱列表与新建 ----

    public async Task<PackingResult<PackingCartonListDto>> ListCartonsAsync(
        PackingOperator op,
        string? ownerCode,
        string? filter,
        string? keyword,
        bool mine,
        int? take = null
    )
    {
        var owner = RequireOwner(op, ownerCode);
        if (owner.Error != null)
        {
            return PackingResult<PackingCartonListDto>.Fail(owner.StatusCode, owner.ErrorCode!, owner.Error);
        }

        var code = owner.Code!;
        var normalizedFilter = (filter ?? "all").Trim();
        var normalizedKeyword = keyword?.Trim();

        // 本地点能看到的箱：自己持有的，加上自己发出、已经不在手上（在路上或对方已签收）的。
        // 「装箱中」不含未启用的空箱标（BatchGUID 不为空且 ActivatedAtUtc 为空），它们单独计 blankCount。
        var packingCount = await _db.Queryable<PackCarton>()
            .Where(carton =>
                carton.OwnerCode == code
                && carton.Status == PackCartonStatuses.Packing
                && (carton.BatchGUID == null || carton.ActivatedAtUtc != null)
            )
            .CountAsync();
        var blankCount = await CountUnactivatedBlankAsync(code);
        var storedCount = await _db.Queryable<PackCarton>()
            .Where(carton => carton.OwnerCode == code && carton.Status == PackCartonStatuses.Sealed)
            .CountAsync();
        var outgoingCount = await _db.Queryable<PackCarton>()
            .Where(carton =>
                carton.OriginCode == code
                && carton.Status != PackCartonStatuses.Voided
                && (carton.Status == PackCartonStatuses.InTransit || carton.OwnerCode != code)
            )
            .CountAsync();

        var query = _db.Queryable<PackCarton>()
            .Where(carton =>
                carton.Status != PackCartonStatuses.Voided
                && (carton.OwnerCode == code
                    || (carton.OriginCode == code
                        && (carton.Status == PackCartonStatuses.InTransit || carton.OwnerCode != code)))
            );
        var isBlankFilter = normalizedFilter == "blank";
        if (isBlankFilter)
        {
            // 空箱标单独成类；其它筛选（含「全部」）都排除未启用的空箱标，免得列表被批量建的箱撑满。
            query = query.Where(carton =>
                carton.OwnerCode == code
                && carton.Status == PackCartonStatuses.Packing
                && carton.BatchGUID != null
                && carton.ActivatedAtUtc == null
            );
        }
        else
        {
            query = query.Where(carton => carton.BatchGUID == null || carton.ActivatedAtUtc != null);
        }

        if (normalizedFilter == "packing")
        {
            query = query.Where(carton => carton.OwnerCode == code && carton.Status == PackCartonStatuses.Packing);
        }
        else if (normalizedFilter == "stored")
        {
            query = query.Where(carton => carton.OwnerCode == code && carton.Status == PackCartonStatuses.Sealed);
        }
        else if (normalizedFilter == "outgoing")
        {
            query = query.Where(carton =>
                carton.OriginCode == code
                && (carton.Status == PackCartonStatuses.InTransit || carton.OwnerCode != code)
            );
        }

        if (mine)
        {
            var creator = op.UserGuid;
            query = query.Where(carton => carton.CreatedByUserGuid == creator);
        }

        if (!string.IsNullOrEmpty(normalizedKeyword))
        {
            // 关键字既可以是箱号片段，也可以是商品的条码 / 货号：后者先换成商品编码，再找装着它的箱。
            var productCodes = (await FindProductsByCodeAsync(normalizedKeyword, code)).Select(product => product.ProductCode).ToList();
            if (productCodes.Count == 0)
            {
                query = query.Where(carton => carton.CartonNo.Contains(normalizedKeyword));
            }
            else
            {
                var cartonGuids = await _db.Queryable<PackCartonItem>()
                    .Where(item => productCodes.Contains(item.ProductCode))
                    .Select(item => item.CartonGUID)
                    .Distinct()
                    .ToListAsync();
                query = query.Where(carton => carton.CartonNo.Contains(normalizedKeyword) || cartonGuids.Contains(carton.CartonGUID));
            }
        }

        // 空箱标按箱号升序（同批连续、好对照打印的标签），一次最多 BlankLimit 只；其它筛选按最近更新排，默认取 MaxListItems 只。
        // 批量复制的箱更新时间完全相同，再按箱号排，保证每次刷新顺序不变。
        var limit = isBlankFilter ? BlankLimit : Math.Clamp(take ?? MaxListItems, 1, MaxCartonListTake);
        var countQuery = query.Clone();
        var cartons = isBlankFilter
            ? await query.OrderBy(carton => carton.CartonNo, OrderByType.Asc).Take(limit).ToListAsync()
            : await query
                .OrderBy(carton => carton.UpdatedAtUtc, OrderByType.Desc)
                .OrderBy(carton => carton.CartonNo, OrderByType.Desc)
                .Take(limit)
                .ToListAsync();
        // 没取满就是全部了，不用再数一遍。
        var totalCount = cartons.Count < limit ? cartons.Count : await countQuery.CountAsync();
        return PackingResult<PackingCartonListDto>.Ok(new PackingCartonListDto
        {
            Items = await BuildCartonSummariesAsync(cartons, withCover: true),
            TotalCount = totalCount,
            BlankCount = blankCount,
            PackingCount = packingCount,
            StoredCount = storedCount,
            OutgoingCount = outgoingCount,
            IncomingCount = await CountIncomingAsync(code),
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> CreateCartonAsync(PackingOperator op, PackingCreateCartonRequestDto request)
    {
        var owner = RequireOwner(op, request.OwnerCode);
        if (owner.Error != null)
        {
            return CartonFail(owner.StatusCode, owner.ErrorCode!, owner.Error);
        }

        var ownerCode = owner.Code!;
        string? orderGuid = null;
        string? orderStoreCode = null;
        if (!string.IsNullOrWhiteSpace(request.OrderGuid))
        {
            // 按订货单装箱是总仓的事（二期边拣边装）；分店一期不用。
            if (!PackOwners.IsWarehouse(ownerCode))
            {
                return CartonFail(400, PackingErrorCodes.InvalidRequest, "只有总仓可以按订货单装箱");
            }

            var order = await LoadOrderAsync(request.OrderGuid.Trim());
            if (order == null)
            {
                return CartonFail(404, PackingErrorCodes.OrderNotFound, "找不到该订货单");
            }

            orderGuid = order.OrderGUID;
            orderStoreCode = order.StoreCode;
        }

        // 关联了订货单又没单独指定去向时，去向默认就是订货单的分店。
        var destinationRequest = request.DestinationType == PackDestinationTypes.Unassigned && !string.IsNullOrWhiteSpace(orderStoreCode)
            ? new PackingDestinationRequestDto { DestinationType = PackDestinationTypes.Store, DestinationCode = orderStoreCode, CarrierGuid = request.CarrierGuid }
            : request;
        var destination = await ResolveDestinationAsync(ownerCode, destinationRequest);
        if (destination.Error != null)
        {
            return CartonFail(400, PackingErrorCodes.DestinationInvalid, destination.Error);
        }

        var originName = await OwnerNameAsync(ownerCode);
        return await ExecuteInTransactionAsync(async () =>
        {
            var now = UtcNow();
            var carton = new PackCarton
            {
                CartonGUID = NewGuid(),
                CartonNo = await NextNumberAsync(CartonPrefix, 4, ownerCode),
                Status = PackCartonStatuses.Packing,
                OwnerCode = ownerCode,
                OriginCode = ownerCode,
                OriginName = originName,
                DestinationType = destination.Type,
                DestinationCode = destination.Code,
                CarrierGUID = destination.CarrierGuid,
                OrderGUID = orderGuid,
                Remark = Truncate(request.Remark, MaxRemarkLength),
                CreatedAtUtc = now,
                CreatedByUserGuid = op.UserGuid,
                CreatedByName = op.Name,
                UpdatedAtUtc = now,
            };
            await _db.Insertable(carton).ExecuteCommandAsync();
            await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.Created, null, op, now);
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> GetCartonAsync(PackingOperator op, string cartonGuid)
    {
        var carton = await _db.Queryable<PackCarton>().Where(item => item.CartonGUID == cartonGuid).FirstAsync();
        if (carton == null || !await CanViewCartonAsync(op, carton))
        {
            return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
        }

        return PackingResult<PackingCartonDetailDto>.Ok(ForViewer(op, await BuildCartonDetailAsync(carton, null)));
    }

    // ---- 装箱 ----

    public async Task<PackingResult<PackingCartonDetailDto>> ScanIntoCartonAsync(
        PackingOperator op,
        string cartonGuid,
        PackingScanRequestDto request
    )
    {
        var requestedQuantity = request.Quantity ?? 1;
        if (requestedQuantity <= 0 || requestedQuantity > MaxPiecesPerItem)
        {
            return CartonFail(400, PackingErrorCodes.QuantityOutOfRange, "数量必须大于 0");
        }

        var ownerCode = await _db.Queryable<PackCarton>()
            .Where(item => item.CartonGUID == cartonGuid)
            .Select(item => item.OwnerCode)
            .FirstAsync();
        if (string.IsNullOrEmpty(ownerCode) || !op.Has(ownerCode))
        {
            return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
        }

        var scanned = await ResolveScannedProductAsync(request.Code, request.ProductCode, ownerCode);
        if (string.IsNullOrWhiteSpace(request.ProductCode) && scanned.IsCaseCode)
        {
            // 还没更新的旧版 App 扫到箱码会直接按 1 件或一个中包提交：拦下来，不能把一箱记成 1 件。
            // 新版 App 先查、让人输件数，再带 productCode 提交，不会走到这里。
            return CartonFail(409, PackingErrorCodes.CaseCodeNeedsQuantity, "这是外箱箱码，请扫单件条码，或更新 App 后输入件数");
        }

        if (scanned.ErrorCode != null)
        {
            return PackingResult<PackingCartonDetailDto>.Fail(
                scanned.StatusCode,
                scanned.ErrorCode,
                scanned.Message!,
                scanned.Candidates == null ? null : new PackingCartonDetailDto { CartonGuid = cartonGuid, Candidates = scanned.Candidates }
            );
        }

        var productCode = scanned.Product!.ProductCode;
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: true, "该箱已封箱，不能再加商品；需要先重新开箱");
            if (denied != null)
            {
                return denied;
            }

            var now = UtcNow();
            var existing = await _db.Queryable<PackCartonItem>()
                .Where(item => item.CartonGUID == cartonGuid && item.ProductCode == productCode)
                .FirstAsync();
            // long 运算避免两数相加溢出后绕过上限。
            var total = (long)(existing?.Quantity ?? 0) + requestedQuantity;
            if (total > MaxPiecesPerItem)
            {
                return CartonFail(400, PackingErrorCodes.QuantityOutOfRange, "单个商品数量超出上限");
            }

            // 开了库存的分店装套装：扫到的是哪个子项的码（或界面选了哪个子项），这几件就记在那个子项上。
            var children = await ResolveScannedChildrenAsync(carton!, existing, productCode, request, requestedQuantity);
            if (children.Error != null)
            {
                return children.Error;
            }

            await UpsertItemAsync(carton!, existing, productCode, (int)total, op, now, children.Change);
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton!, productCode));
        });
    }

    public async Task<PackingResult<PackingCartonLookupDto>> LookupForCartonAsync(
        PackingOperator op,
        string cartonGuid,
        string? code,
        string? productCode
    )
    {
        // 只读，不加锁：确认装入时走扫码 / 改数量接口，数量以那时锁住的箱为准。
        var carton = await _db.Queryable<PackCarton>().Where(item => item.CartonGUID == cartonGuid).FirstAsync();
        var denied = CheckEditable(op, carton, requirePacking: true, "该箱已封箱，不能再加商品；需要先重新开箱");
        if (denied != null)
        {
            return PackingResult<PackingCartonLookupDto>.Fail(denied.StatusCode, denied.ErrorCode!, denied.Message!);
        }

        var scanned = await ResolveScannedProductAsync(code, productCode, carton.OwnerCode);
        if (scanned.ErrorCode != null)
        {
            return PackingResult<PackingCartonLookupDto>.Fail(
                scanned.StatusCode,
                scanned.ErrorCode,
                scanned.Message!,
                scanned.Candidates == null ? null : new PackingCartonLookupDto { CartonGuid = cartonGuid, Candidates = scanned.Candidates }
            );
        }

        var product = scanned.Product!;
        var matchedCode = product.ProductCode;
        var existing = await _db.Queryable<PackCartonItem>()
            .Where(item => item.CartonGUID == cartonGuid && item.ProductCode == matchedCode)
            .FirstAsync();
        var trackedChildren = await LoadTrackedChildrenAsync(carton.OwnerCode, matchedCode);
        return PackingResult<PackingCartonLookupDto>.Ok(new PackingCartonLookupDto
        {
            CartonGuid = cartonGuid,
            Product = product.ToCandidate(),
            MiddlePackageQuantity = product.MiddlePackageQuantity,
            QuantityInCarton = existing?.Quantity ?? 0,
            IsCaseCode = scanned.IsCaseCode,
            // 没开库存的店、不是套装的商品，这两项都为空，返回内容和原来一样。
            Children = trackedChildren.Count == 0 ? null : BuildChildDtos(trackedChildren, existing),
            MatchedSetCodeId = MatchScannedChild(trackedChildren, code)?.SetCodeId,
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> ClearCartonItemsAsync(PackingOperator op, string cartonGuid)
    {
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: true, "该箱已封箱，不能清空；需要先重新开箱");
            if (denied != null)
            {
                return denied;
            }

            var items = await _db.Queryable<PackCartonItem>().Where(item => item.CartonGUID == cartonGuid).ToListAsync();
            if (items.Count == 0)
            {
                // 本来就是空的（重复点 / 网络重试）：什么都不写，结果相同。
                return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton!, null));
            }

            // 清空不能撤销：把清掉的货号和件数写进操作记录，误操作时还能照着补回来。
            var cleared = await DescribeItemsAsync(items);
            var now = UtcNow();
            await _db.Deleteable<PackCartonItem>().Where(item => item.CartonGUID == cartonGuid).ExecuteCommandAsync();
            await TouchCartonAsync(carton!, op, now);
            await AddEventAsync(
                PackTargetTypes.Carton,
                cartonGuid,
                PackEventActions.ItemChanged,
                $"清空箱内商品 {cleared}",
                op,
                now
            );
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton!, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> SetCartonItemQuantityAsync(
        PackingOperator op,
        string cartonGuid,
        string productCode,
        int quantity,
        string? setCodeId = null
    )
    {
        if (quantity < 0 || quantity > MaxPiecesPerItem)
        {
            return CartonFail(400, PackingErrorCodes.QuantityOutOfRange, "数量超出范围");
        }

        var normalizedProductCode = productCode.Trim();
        var childCode = string.IsNullOrWhiteSpace(setCodeId) ? null : setCodeId.Trim();
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: true, "该箱已封箱，不能再改数量；需要先重新开箱");
            if (denied != null)
            {
                return denied;
            }

            var existing = await _db.Queryable<PackCartonItem>()
                .Where(item => item.CartonGUID == cartonGuid && item.ProductCode == normalizedProductCode)
                .FirstAsync();
            if (existing == null)
            {
                return CartonFail(404, PackingErrorCodes.CodeNotFound, "箱里没有这个商品");
            }

            // 套装分到子项的件数跟着一起改；不是套装、没分过子项的箱，这一步算出来就是原来的数量、不带子项。
            var change = await ResolveQuantityChangeAsync(carton!, existing, quantity, childCode);
            if (change.Error != null)
            {
                return change.Error;
            }

            var now = UtcNow();
            if (change.Total == 0)
            {
                await _db.Deleteable<PackCartonItem>()
                    .Where(item => item.CartonGUID == cartonGuid && item.ProductCode == normalizedProductCode)
                    .ExecuteCommandAsync();
                await TouchCartonAsync(carton!, op, now);
            }
            else
            {
                await UpsertItemAsync(carton!, existing, normalizedProductCode, change.Total, op, now, change.Change);
            }

            return PackingResult<PackingCartonDetailDto>.Ok(
                await BuildCartonDetailAsync(carton!, change.Total == 0 ? null : normalizedProductCode)
            );
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> UpdateCartonHeaderAsync(
        PackingOperator op,
        string cartonGuid,
        PackingCartonHeaderRequestDto request
    )
    {
        var ownerCode = await _db.Queryable<PackCarton>()
            .Where(item => item.CartonGUID == cartonGuid)
            .Select(item => item.OwnerCode)
            .FirstAsync();
        if (string.IsNullOrEmpty(ownerCode) || !op.Has(ownerCode))
        {
            return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
        }

        var destination = await ResolveDestinationAsync(ownerCode, request);
        if (destination.Error != null)
        {
            return CartonFail(400, PackingErrorCodes.DestinationInvalid, destination.Error);
        }

        if (!IsValidWeight(request.WeightKg))
        {
            return CartonFail(400, PackingErrorCodes.InvalidRequest, "重量超出范围");
        }

        string? orderGuid = null;
        if (!string.IsNullOrWhiteSpace(request.OrderGuid))
        {
            var order = await LoadOrderAsync(request.OrderGuid.Trim());
            if (order == null)
            {
                return CartonFail(404, PackingErrorCodes.OrderNotFound, "找不到该订货单");
            }

            orderGuid = order.OrderGUID;
        }

        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: false, null);
            if (denied != null)
            {
                return denied;
            }

            var destinationChanged = carton!.DestinationType != destination.Type
                || !SameCode(carton.DestinationCode, destination.Code)
                || !SameCode(carton.CarrierGUID, destination.CarrierGuid);
            if (destinationChanged && carton.PalletGUID != null)
            {
                // 上了托盘的箱跟着托盘走：单独改箱的去向会让标签和托盘对不上。
                return CartonFail(409, PackingErrorCodes.CartonOnPallet, "该箱已在托盘上，去向跟随托盘；请先把箱移出托盘");
            }

            if (!SameCode(carton.OrderGUID, orderGuid) && carton.Status != PackCartonStatuses.Packing)
            {
                return CartonFail(409, PackingErrorCodes.CartonNotPacking, "已封箱的箱不能更换关联订货单；需要先重新开箱");
            }

            var now = UtcNow();
            if (orderGuid != null && IsUnactivatedBlank(carton))
            {
                // 关联了订货单就是用上了：未启用的空箱标不能带订货单（拣货对账只看关联订货单的箱）。
                carton.ActivatedAtUtc = now;
            }

            carton.DestinationType = destination.Type;
            carton.DestinationCode = destination.Code;
            carton.CarrierGUID = destination.CarrierGuid;
            carton.OrderGUID = orderGuid;
            carton.WeightKg = request.WeightKg;
            carton.Remark = Truncate(request.Remark, MaxRemarkLength);
            MarkUpdated(carton, op, now);
            await _db.Updateable(carton).ExecuteCommandAsync();
            if (destinationChanged)
            {
                await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.HeaderChanged, "去向已更改", op, now);
            }

            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> SetCartonRemarkAsync(PackingOperator op, string cartonGuid, string? remark)
    {
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            // 封箱后、上托盘后都还能补备注；发出后不能改。
            var denied = CheckEditable(op, carton, requirePacking: false, null);
            if (denied != null)
            {
                return denied;
            }

            var normalized = Truncate(remark, MaxRemarkLength);
            if (!string.Equals(carton!.Remark, normalized, StringComparison.Ordinal))
            {
                var now = UtcNow();
                carton.Remark = normalized;
                MarkUpdated(carton, op, now);
                await _db.Updateable(carton).ExecuteCommandAsync();
                await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.HeaderChanged, normalized == null ? "备注已删除" : "备注已更改", op, now);
            }

            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> SealCartonAsync(
        PackingOperator op,
        string cartonGuid,
        PackingSealRequestDto request
    )
    {
        if (!IsValidWeight(request.WeightKg))
        {
            return CartonFail(400, PackingErrorCodes.InvalidRequest, "重量超出范围");
        }

        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            if (carton != null && op.Has(carton.OwnerCode) && carton.Status == PackCartonStatuses.Sealed)
            {
                // 重复点「封箱」或网络重试：已封箱直接返回，客户端可以照常打印标签。
                return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
            }

            var denied = CheckEditable(op, carton, requirePacking: true, "该箱当前不能封箱");
            if (denied != null)
            {
                return denied;
            }

            var hasItems = await _db.Queryable<PackCartonItem>().Where(item => item.CartonGUID == cartonGuid).AnyAsync();
            if (!hasItems)
            {
                return CartonFail(409, PackingErrorCodes.CartonEmpty, "空箱不能封箱");
            }

            var now = UtcNow();
            carton!.Status = PackCartonStatuses.Sealed;
            carton.SealedAtUtc = now;
            carton.SealedByUserGuid = op.UserGuid;
            carton.SealedByName = op.Name;
            if (request.WeightKg != null)
            {
                carton.WeightKg = request.WeightKg;
            }

            MarkUpdated(carton, op, now);
            await _db.Updateable(carton).ExecuteCommandAsync();
            await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.Sealed, null, op, now);
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> ReopenCartonAsync(PackingOperator op, string cartonGuid)
    {
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: false, null);
            if (denied != null)
            {
                return denied;
            }

            // 能不能开按箱所属地点判断：分店看店长或单独授的重新开箱权限，总仓只看仓库主管。
            if (!op.CanReopenAt(carton!.OwnerCode))
            {
                return CartonFail(403, PackingErrorCodes.NotAllowed, "你没有重新开箱的权限，请找店长或仓库经理");
            }

            if (carton.Status != PackCartonStatuses.Sealed)
            {
                return CartonFail(409, PackingErrorCodes.CartonNotSealed, "只有已封箱的箱可以重新开箱");
            }

            if (carton.PalletGUID != null)
            {
                return CartonFail(409, PackingErrorCodes.CartonOnPallet, "该箱已在托盘上，请先把箱移出托盘");
            }

            // 箱号不变：贴在纸箱上的标签继续有效，改动留在操作记录里。
            var now = UtcNow();
            carton.Status = PackCartonStatuses.Packing;
            carton.SealedAtUtc = null;
            carton.SealedByUserGuid = null;
            carton.SealedByName = null;
            MarkUpdated(carton, op, now);
            await _db.Updateable(carton).ExecuteCommandAsync();
            // 开箱后可以随意增减：把开箱前的商品数量记下来，事后能对出改了什么。
            var items = await _db.Queryable<PackCartonItem>().Where(item => item.CartonGUID == cartonGuid).ToListAsync();
            await AddEventAsync(
                PackTargetTypes.Carton,
                carton.CartonGUID,
                PackEventActions.Reopened,
                items.Count == 0 ? null : $"开箱前 {await DescribeItemsAsync(items)}",
                op,
                now
            );
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> VoidCartonAsync(PackingOperator op, string cartonGuid)
    {
        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: true, "只有装箱中的箱可以作废；已封箱的箱请先重新开箱");
            if (denied != null)
            {
                return denied;
            }

            // 作废只改状态，箱号不复用；箱内明细保留，位置查询会排除作废的箱。
            var now = UtcNow();
            carton!.Status = PackCartonStatuses.Voided;
            MarkUpdated(carton, op, now);
            await _db.Updateable(carton).ExecuteCommandAsync();
            await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.Voided, null, op, now);
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    public async Task<PackingResult<PackingCartonDetailDto>> SetCartonLocationAsync(PackingOperator op, string cartonGuid, string? locationCode)
    {
        var ownerCode = await _db.Queryable<PackCarton>()
            .Where(item => item.CartonGUID == cartonGuid)
            .Select(item => item.OwnerCode)
            .FirstAsync();
        if (string.IsNullOrEmpty(ownerCode) || !op.Has(ownerCode))
        {
            return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
        }

        var location = await ResolveLocationAsync(ownerCode, locationCode);
        if (location.Error != null)
        {
            return CartonFail(404, PackingErrorCodes.LocationNotFound, location.Error);
        }

        return await ExecuteInTransactionAsync(async () =>
        {
            var carton = await LockCartonAsync(cartonGuid);
            var denied = CheckEditable(op, carton, requirePacking: false, null);
            if (denied != null)
            {
                return denied;
            }

            if (carton!.Status == PackCartonStatuses.Voided)
            {
                return CartonFail(404, PackingErrorCodes.CartonNotFound, "找不到该箱");
            }

            if (carton.PalletGUID != null)
            {
                return CartonFail(409, PackingErrorCodes.CartonOnPallet, "该箱已在托盘上，位置跟随托盘");
            }

            var now = UtcNow();
            carton.LocationCode = location.Code;
            MarkUpdated(carton, op, now);
            await _db.Updateable(carton).ExecuteCommandAsync();
            await AddEventAsync(PackTargetTypes.Carton, carton.CartonGUID, PackEventActions.LocationChanged, location.Code ?? "清除位置", op, now);
            return PackingResult<PackingCartonDetailDto>.Ok(await BuildCartonDetailAsync(carton, null));
        });
    }

    /// <summary>
    /// 写一行箱内明细。children 是套装分到各子项的件数要改成什么（PackCartonItem.ChildQuantities）；
    /// 不传 = 调用方不管子项（边拣边装、先拣后装、只改总数）：原来的分布还对得上新数量就留着，
    /// 对不上（各子项之和超过了新数量）就清掉，按整套算。
    /// </summary>
    private async Task UpsertItemAsync(
        PackCarton carton,
        PackCartonItem? existing,
        string productCode,
        int quantity,
        PackingOperator op,
        DateTime now,
        ChildChange? children = null
    )
    {
        if (existing == null)
        {
            await _db.Insertable(new PackCartonItem
            {
                CartonGUID = carton.CartonGUID,
                ProductCode = productCode,
                Quantity = quantity,
                UpdatedAtUtc = now,
                UpdatedByName = op.Name,
                ChildQuantities = children?.Json,
            }).ExecuteCommandAsync();
        }
        else
        {
            existing.ChildQuantities = children is { } change
                ? change.Json
                : PackSetChildren.Parse(existing.ChildQuantities, quantity).Count == 0 ? null : existing.ChildQuantities;
            existing.Quantity = quantity;
            existing.UpdatedAtUtc = now;
            existing.UpdatedByName = op.Name;
            await _db.Updateable(existing).ExecuteCommandAsync();
        }

        await TouchCartonAsync(carton, op, now);

        // 空箱标第一次装进商品：同一事务内启用（之后它就算「装箱中」）。
        // 所有「某商品件数从 0 变正」的写入（扫码、改数量、边拣边装、先拣后装）最终都走到这里。
        if (IsUnactivatedBlank(carton))
        {
            carton.ActivatedAtUtc = now;
            await _db.Updateable<PackCarton>()
                .SetColumns(item => item.ActivatedAtUtc == now)
                .Where(item => item.CartonGUID == carton.CartonGUID && item.ActivatedAtUtc == null)
                .ExecuteCommandAsync();
        }
    }

    /// <summary>把箱内商品写成一句话留在操作记录里：「2 品 16 件：HB1 × 10、HB2 × 6」，件数多的在前。</summary>
    private async Task<string> DescribeItemsAsync(List<PackCartonItem> items)
    {
        var itemNumbers = (await LoadProductsAsync(items.Select(item => item.ProductCode).ToList()))
            .ToDictionary(product => product.ProductCode, product => product.ItemNumber);
        var lines = items
            .OrderByDescending(item => item.Quantity)
            .ThenBy(item => item.ProductCode, StringComparer.Ordinal)
            .Select(item => $"{itemNumbers.GetValueOrDefault(item.ProductCode) ?? item.ProductCode} × {item.Quantity}");
        return $"{items.Count} 品 {items.Sum(item => (long)item.Quantity)} 件：{string.Join("、", lines)}";
    }

    private async Task TouchCartonAsync(PackCarton carton, PackingOperator op, DateTime now)
    {
        MarkUpdated(carton, op, now);
        var updatedBy = op.Name;
        await _db.Updateable<PackCarton>()
            .SetColumns(item => new PackCarton { UpdatedAtUtc = now, UpdatedByName = updatedBy })
            .Where(item => item.CartonGUID == carton.CartonGUID)
            .ExecuteCommandAsync();
    }
}
