using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>当前账号能碰哪几家店，各店启用了库存没有。App 和网页的入口、别的页面要不要去取库存，都先看它。</summary>
public sealed record StoreInventoryStoresDto(bool CanManage, IReadOnlyList<StoreInventorySettingDto> Stores);

/// <summary>一家店的库存设置。时间都是分店当地的。</summary>
public sealed record StoreInventorySettingDto
{
    public required string StoreCode { get; init; }
    public required string StoreName { get; init; }

    /// <summary>能不能在这家店入库和撤销；false = 只能看。</summary>
    public bool CanReceive { get; init; }

    /// <summary>能不能在这家店盘点。</summary>
    public bool CanCount { get; init; }

    /// <summary>能不能在这家店登记自用、损耗、其它出入库。</summary>
    public bool CanAdjust { get; init; }
    public bool IsEnabled { get; init; }
    public DateOnly? EnabledDate { get; init; }
    public bool IsNewStoreMode { get; init; }
    public bool AutoReceiveOnSign { get; init; }
    public int? AutoReceiveInvoiceDays { get; init; }

    /// <summary>库存算到哪一天；启用了但还是空 = 正在算。</summary>
    public DateOnly? StockDate { get; init; }
    public DateTime? SalesSyncedAt { get; init; }
    public DateTime? LastRecalculatedAt { get; init; }
    public DateTime? UpdatedAt { get; init; }
    public string? UpdatedByName { get; init; }

    /// <summary>这家店当地的今天；启用日最晚只能选到这天。</summary>
    public required DateOnly Today { get; init; }
}

public sealed class SaveStoreInventorySettingRequest
{
    public bool IsEnabled { get; set; }

    /// <summary>启用时必填。</summary>
    public DateOnly? EnabledDate { get; set; }
    public bool IsNewStoreMode { get; set; }
    public bool AutoReceiveOnSign { get; set; } = true;

    /// <summary>进货单超过几天没点就自动入库；空 = 不自动。</summary>
    public int? AutoReceiveInvoiceDays { get; set; }
}

public interface IStoreInventorySettingsService
{
    Task<StoreInventoryStoresDto> GetStoresAsync(StoreInventoryOperator op);

    Task<StoreInventoryResult<StoreInventorySettingDto>> SaveAsync(
        StoreInventoryOperator op, string storeCode, SaveStoreInventorySettingRequest request);
}

internal sealed class StoreInventorySettingsService(SqlSugarContext context, TimeProvider timeProvider) : IStoreInventorySettingsService
{
    /// <summary>启用日最多往前选几天：再早就超出预测往回看的半年了。</summary>
    private const int MaxEnabledDaysAgo = 180;
    private const int MaxAutoReceiveDays = 60;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);

    public async Task<StoreInventoryStoresDto> GetStoresAsync(StoreInventoryOperator op)
    {
        var codes = op.Stores.Select(store => store.StoreCode).ToList();
        var settings = (await _db.Queryable<StoreStockSetting>().Where(setting => codes.Contains(setting.StoreCode)).ToListAsync())
            .ToDictionary(setting => setting.StoreCode, StringComparer.OrdinalIgnoreCase);
        var stores = (await _db.Queryable<Store>().Where(store => !store.IsDeleted && codes.Contains(store.StoreCode)).ToListAsync())
            .DistinctBy(store => store.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(store => store.StoreCode, StringComparer.OrdinalIgnoreCase);
        return new StoreInventoryStoresDto(
            op.CanManage,
            op.Stores
                .Select(store => ToDto(
                    store, settings.GetValueOrDefault(store.StoreCode), StoreInventoryTime.ZoneOf(stores.GetValueOrDefault(store.StoreCode))))
                .ToList());
    }

    public async Task<StoreInventoryResult<StoreInventorySettingDto>> SaveAsync(
        StoreInventoryOperator op, string storeCode, SaveStoreInventorySettingRequest request)
    {
        if (!op.CanManage)
        {
            return Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能改库存设置");
        }
        if (op.Find(storeCode) is not { } store)
        {
            return Fail(404, StoreInventoryErrorCodes.StoreNotAllowed, "分店不存在或已停用");
        }
        if (request.AutoReceiveInvoiceDays is < 1 or > MaxAutoReceiveDays)
        {
            return Fail(400, StoreInventoryErrorCodes.InvalidRequest, $"自动入库的天数只能是 1 到 {MaxAutoReceiveDays}");
        }

        var zone = await StoreInventoryTime.GetZoneAsync(_db, store.StoreCode);
        await _db.Ado.BeginTranAsync();
        try
        {
            // 和整店重算、入库用同一把锁：重算到一半改了启用日，算出来的就是一半旧一半新。
            if (!await StoreInventoryLock.TryAcquireAsync(_db, store.StoreCode))
            {
                await _db.Ado.RollbackTranAsync();
                return Fail(409, StoreInventoryErrorCodes.Busy, "这家店的库存正在更新，请稍后再试");
            }
            var error = await SaveLockedAsync(op, store.StoreCode, request, zone);
            if (error != null)
            {
                await _db.Ado.RollbackTranAsync();
                return StoreInventoryResult<StoreInventorySettingDto>.Fail(error);
            }
            await _db.Ado.CommitTranAsync();
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
        return StoreInventoryResult<StoreInventorySettingDto>.Ok(ToDto(store, await FindAsync(store.StoreCode), zone));
    }

    private async Task<StoreInventoryError?> SaveLockedAsync(
        StoreInventoryOperator op, string storeCode, SaveStoreInventorySettingRequest request, TimeZoneInfo zone)
    {
        var utcNow = timeProvider.GetUtcNow();
        var now = utcNow.UtcDateTime;
        var existing = await FindAsync(storeCode);
        if (!request.IsEnabled)
        {
            // 关掉只动开关，其余设置留着，以后再打开时还在。从来没启用过的不用留一行。
            await _db.Updateable<StoreStockSetting>()
                .SetColumns(setting => setting.IsEnabled == false)
                .SetColumns(setting => setting.UpdatedAtUtc == now)
                .SetColumns(setting => setting.UpdatedByName == op.Name)
                .Where(setting => setting.StoreCode == storeCode)
                .ExecuteCommandAsync();
            return null;
        }

        if (request.EnabledDate is not { } requestedDate)
        {
            return new StoreInventoryError(400, StoreInventoryErrorCodes.InvalidRequest, "请选择启用日");
        }
        var enabledDate = requestedDate.ToDateTime(TimeOnly.MinValue);
        var isReopening = existing is not { IsEnabled: true };
        var today = TimeZoneInfo.ConvertTime(utcNow, zone).Date;
        // 只在启用日变了、或重新打开时才校验：否则启用半年之后，想改别的设置也存不了。
        if ((isReopening || existing!.EnabledDate.Date != enabledDate)
            && (enabledDate > today || enabledDate < today.AddDays(-MaxEnabledDaysAgo)))
        {
            return new StoreInventoryError(
                400, StoreInventoryErrorCodes.InvalidRequest, $"启用日不能晚于今天，也不能早于 {MaxEnabledDaysAgo} 天前");
        }

        if (existing == null)
        {
            await _db.Insertable(new StoreStockSetting
            {
                StoreCode = storeCode,
                IsEnabled = true,
                EnabledDate = enabledDate,
                IsNewStoreMode = request.IsNewStoreMode,
                AutoReceiveOnSign = request.AutoReceiveOnSign,
                AutoReceiveInvoiceDays = request.AutoReceiveInvoiceDays,
                CreatedAtUtc = now,
                UpdatedAtUtc = now,
                UpdatedByName = op.Name,
            }).ExecuteCommandAsync();
            return null;
        }

        await _db.Updateable<StoreStockSetting>()
            .SetColumns(setting => setting.IsEnabled == true)
            .SetColumns(setting => setting.EnabledDate == enabledDate)
            .SetColumns(setting => setting.IsNewStoreMode == request.IsNewStoreMode)
            .SetColumns(setting => setting.AutoReceiveOnSign == request.AutoReceiveOnSign)
            .SetColumns(setting => setting.AutoReceiveInvoiceDays == request.AutoReceiveInvoiceDays)
            .SetColumns(setting => setting.UpdatedAtUtc == now)
            .SetColumns(setting => setting.UpdatedByName == op.Name)
            .Where(setting => setting.StoreCode == storeCode)
            .ExecuteCommandAsync();
        if (isReopening || existing.EnabledDate.Date != enabledDate || existing.IsNewStoreMode != request.IsNewStoreMode)
        {
            // 口径变了，旧数不能再用：清掉「算到哪天」，几分钟内后台任务会整店重算。
            DateTime? none = null;
            await _db.Updateable<StoreStockSetting>()
                .SetColumns(setting => setting.StockDate == none)
                // 关着的这段时间套装子项的销量没人汇总，重新打开时从头补。
                .SetColumnsIF(isReopening, setting => setting.SetSalesBuiltFrom == none)
                .Where(setting => setting.StoreCode == storeCode)
                .ExecuteCommandAsync();
        }
        if (isReopening)
        {
            await ReverseOrphanedReceiptsAsync(op, storeCode, now, StoreInventoryTime.ToLocal(now, zone));
        }
        return null;
    }

    /// <summary>
    /// 库存关着的时候，已入库的单据照常能删、能改分店，订单也能退回。这些单的流水没人撤，重新打开后会一直算在库存里，
    /// 而单据已经不在这家店了，想点撤销也找不到：打开的时候替它们撤掉。要在把开关改成打开之后调用，
    /// 从这时起再来删已入库的单就会被拦住，不会一边补撤销一边又多出新的。
    /// </summary>
    private async Task ReverseOrphanedReceiptsAsync(StoreInventoryOperator op, string storeCode, DateTime utcNow, DateTime localNow)
    {
        var documents = (await _reader.LoadDocumentsAsync(storeCode))
            .Select(document => document.DocumentGuid)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var orphaned = (await _db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == storeCode
                && movement.SourceGuid != null
                && (movement.MovementType == StoreStockMovementTypes.SupplierInvoice || movement.MovementType == StoreStockMovementTypes.WarehouseOrder)
                && !movement.IsReversal
                && !movement.IsReversed)
            .Select(movement => movement.SourceGuid!)
            .Distinct()
            .ToListAsync())
            .Where(guid => !documents.Contains(guid))
            .ToList();
        foreach (var chunk in orphaned.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            var movements = await _db.Queryable<StoreStockMovement>()
                .Where(movement =>
                    movement.StoreCode == storeCode
                    && movement.SourceGuid != null
                    && guids.Contains(movement.SourceGuid)
                    && !movement.IsReversal
                    && !movement.IsReversed)
                .ToListAsync();
            await StoreStockMovementWriter.ReverseAsync(
                _db, movements, StoreStockUndoReasons.DocumentRemoved, null, op, utcNow, localNow);
            // 退回的订单以后还会完成，那时要能重新入库。
            await _db.Updateable<WareHouseOrder>()
                .SetColumns(order => order.InboundStatus == InboundStatuses.NotReceived)
                .Where(order => guids.Contains(order.OrderGUID))
                .ExecuteCommandAsync();
        }
    }

    private async Task<StoreStockSetting?> FindAsync(string storeCode) =>
        await _db.Queryable<StoreStockSetting>().FirstAsync(setting => setting.StoreCode == storeCode);

    private StoreInventorySettingDto ToDto(StoreInventoryStore store, StoreStockSetting? setting, TimeZoneInfo zone) =>
        new()
        {
            StoreCode = store.StoreCode,
            StoreName = store.StoreName,
            CanReceive = store.CanReceive,
            CanCount = store.CanCount,
            CanAdjust = store.CanAdjust,
            IsEnabled = setting?.IsEnabled ?? false,
            EnabledDate = setting == null ? null : DateOnly.FromDateTime(setting.EnabledDate),
            IsNewStoreMode = setting?.IsNewStoreMode ?? false,
            AutoReceiveOnSign = setting?.AutoReceiveOnSign ?? true,
            AutoReceiveInvoiceDays = setting == null ? DefaultAutoReceiveDays : setting.AutoReceiveInvoiceDays,
            StockDate = setting?.StockDate is { } stockDate ? DateOnly.FromDateTime(stockDate) : null,
            SalesSyncedAt = StoreInventoryTime.ToLocal(setting?.SalesSyncedAtUtc, zone),
            LastRecalculatedAt = StoreInventoryTime.ToLocal(setting?.LastRecalculatedAtUtc, zone),
            UpdatedAt = StoreInventoryTime.ToLocal(setting?.UpdatedAtUtc, zone),
            UpdatedByName = setting?.UpdatedByName,
            Today = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), zone).DateTime),
        };

    /// <summary>还没启用过的店，设置页面上预填的天数（方案 3.6：7 天没点自动入库）。</summary>
    private const int DefaultAutoReceiveDays = 7;

    private static StoreInventoryResult<StoreInventorySettingDto> Fail(int statusCode, string errorCode, string message) =>
        StoreInventoryResult<StoreInventorySettingDto>.Fail(statusCode, errorCode, message);
}
