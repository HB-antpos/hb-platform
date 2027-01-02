using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.Packing;

/// <summary>调货撤销写进库存流水的原因代码（StoreStockMovement.Reason）。</summary>
internal static class PackingTransferUndoReasons
{
    public const string DispatchUndone = "transfer-dispatch-undone";
    public const string ReceiveUndone = "transfer-receive-undone";
}

/// <summary>
/// 一次打包操作要写的库存流水。分两步：改箱之前先把要读的都读好（Plan…），事务的最后一步才写（ApplyAsync），
/// 这样写下流水之后事务里不再读任何东西，不会和拿着分店锁的库存重算互相等。
/// </summary>
internal sealed class PackingStockPlan
{
    public static readonly PackingStockPlan None = new();

    /// <summary>开了库存、这次要动库存的那家分店；None 时为空。</summary>
    public string? StoreCode { get; init; }

    public DateTime UtcNow { get; init; }

    /// <summary>分店当地时间。</summary>
    public DateTime LocalNow { get; init; }

    /// <summary>要新写的流水（调货出 / 调货入）。</summary>
    public List<StoreStockMovement> Inserts { get; } = [];

    /// <summary>要撤销的原流水：各补一条反向的，原来那条标成已撤销。</summary>
    public List<StoreStockMovement> Reversals { get; } = [];

    public string? ReversalReason { get; init; }

    public bool IsEmpty => Inserts.Count == 0 && Reversals.Count == 0;

    public IReadOnlyCollection<string> ProductCodes =>
        StoreInventoryReader.DistinctCodes(Inserts.Concat(Reversals).Select(movement => movement.ProductCode));
}

/// <summary>套装的一个子项，打包界面选子项、按扫到的码认子项用。</summary>
internal sealed record PackSetChild(string SetCodeId, string? ItemNumber, string? Barcode, string? SetProductCode);

/// <summary>
/// 调货联动分店库存（方案 docs/plans/2026-12-31-store-inventory.md 3.6「调货」一行）：
/// 发出时发出方减、签收时接收方加，数量是箱里那一刻的数量；撤销发出、撤销签收各写一条反向的，不删记录。
/// 只有开了库存的分店才记；总仓没有库存开关，永远不记。没有一家店启用时，这里的每个方法都不写任何东西。
/// </summary>
internal interface IPackingTransferStock
{
    /// <summary>这个地点是不是开了库存的分店；是的话返回库里存的分店编码，否则为空。总仓永远为空。</summary>
    Task<string?> FindEnabledStoreAsync(string? ownerCode);

    /// <summary>这些商品里是套装（2 个及以上子项）的，各有哪些子项；不是套装的商品不在结果里。</summary>
    Task<IReadOnlyDictionary<string, IReadOnlyList<PackSetChild>>> LoadSetChildrenAsync(IEnumerable<string> productCodes);

    /// <summary>
    /// 发出之前：发出方是开了库存的分店时，这些箱里有没有「按订单入库的那一程到的店、订单却一行都还没入库」的。
    /// 有就返回其中一张订单的单号：货还没进库存就按箱减，会多减一次，要先入库再发出。没有返回空。
    /// 只拦现在就能入库的单（已完成、在启用日之后）；订单还没完成、启用日之前的单不拦。要在改箱之前调用。
    /// </summary>
    Task<string?> FindUnreceivedOrderAsync(IReadOnlyList<PackCarton> cartons, string originCode);

    /// <summary>发出：发出方开了库存就按箱写「调货出」。</summary>
    Task<PackingStockPlan> PlanDispatchAsync(IReadOnlyList<PackCarton> cartons, string originCode, PackingOperator op, DateTime utcNow);

    /// <summary>
    /// 签收：接收方开了库存就按箱写「调货入」。要在改箱之前调用。
    /// 一批货只入一次：箱关联的是接收方自己的订单，就按订单入库（第 1 批），这里不再按箱加；
    /// 例外是这只箱在这张订单下被本店按箱发出过、还没按箱收回来（退回总仓又发来、转给别的店又转回来），那是把减掉的加回来，按箱加。
    /// </summary>
    Task<PackingStockPlan> PlanReceiveAsync(IReadOnlyList<PackCarton> cartons, string destinationCode, PackingOperator op, DateTime utcNow);

    /// <summary>撤销发出：把这一次发出写的「调货出」撤掉。已经生效的流水一律撤，不看现在开没开库存。</summary>
    Task<PackingStockPlan> PlanUndoDispatchAsync(IReadOnlyList<PackCarton> cartons, string originCode, DateTime utcNow);

    /// <summary>撤销签收：把这一次签收写的「调货入」撤掉。要在改箱之前调用。</summary>
    Task<PackingStockPlan> PlanUndoReceiveAsync(IReadOnlyList<PackCarton> cartons, string receiverCode, DateTime utcNow);

    /// <summary>
    /// 撤销签收之前：这些箱里，这一次签收是「按订单入库」的那几只（关联的是接收方自己的订单、这一次没有按箱记调货入），
    /// 对应的订单在这家店还有没有生效的入库流水。有的话要先撤销入库：箱退回去了，库存不能还留着。
    /// 会锁住订单表头，和入库串行：不会出现这边刚查完没入库、那边就入了。要在改箱之前调用。
    /// </summary>
    Task<bool> HasLiveOrderReceiptAsync(IReadOnlyList<PackCarton> cartons, string receiverCode);

    /// <summary>把计划好的流水写下去。必须是事务里的最后一步。</summary>
    Task ApplyAsync(PackingStockPlan plan, PackingOperator op);

    /// <summary>事务提交之后，把动过的那几个商品的库存重算一遍。没算成只记日志，夜里整店重算会补上。</summary>
    Task RefreshAsync(PackingStockPlan plan);
}

internal sealed class PackingTransferStock(
    SqlSugarContext context,
    ILogger<PackingTransferStock> logger,
    TimeProvider? timeProvider = null
) : IPackingTransferStock
{
    /// <summary>流水和箱上的时间是同一个值；留一点余量，只为不依赖数据库往返后的精度。</summary>
    private static readonly TimeSpan SameHopTolerance = TimeSpan.FromSeconds(1);

    /// <summary>
    /// 打包提交之后重算库存，最多等这么久分店库存锁。这家店正在整店重算时拿不到：不让发出、签收的请求陪着等，
    /// 流水已经记下，下一次重算会算进去。
    /// </summary>
    private const int RefreshLockTimeoutMs = 2_000;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public async Task<string?> FindEnabledStoreAsync(string? ownerCode)
    {
        var code = ownerCode?.Trim();
        if (string.IsNullOrEmpty(code) || PackOwners.IsWarehouse(code))
        {
            return null;
        }

        return await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.StoreCode == code && setting.IsEnabled)
            .Select(setting => setting.StoreCode)
            .FirstAsync();
    }

    public async Task<IReadOnlyDictionary<string, IReadOnlyList<PackSetChild>>> LoadSetChildrenAsync(IEnumerable<string> productCodes)
    {
        var products = await new StoreInventoryReader(_db).LoadProductsAsync(productCodes);
        return products.Values
            .Where(product => product.IsSet && !product.IsOpenItem)
            .ToDictionary(
                product => product.ProductCode,
                product => (IReadOnlyList<PackSetChild>)product.Children
                    .Select(child => new PackSetChild(child.SetCodeId, child.ItemNumber, child.Barcode, child.SetProductCode))
                    .ToList(),
                StringComparer.OrdinalIgnoreCase);
    }

    public async Task<string?> FindUnreceivedOrderAsync(IReadOnlyList<PackCarton> cartons, string originCode)
    {
        // 关联了订单、签收过的箱才可能是「按订单入库」到店的；本店自己建的箱没有签收时间。先在内存里筛，绝大多数发出不用查库。
        var arrived = cartons.Where(carton => !string.IsNullOrEmpty(carton.OrderGUID) && carton.ReceivedAtUtc != null).ToList();
        if (arrived.Count == 0)
        {
            return null;
        }

        var storeCode = await FindEnabledStoreAsync(originCode);
        if (storeCode == null)
        {
            return null;
        }

        var setting = await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode);
        if (setting == null)
        {
            return null;
        }

        // 和第 1 批「待入库」同一个口径：本店的、已完成的、在启用日之后的、一行都还没入的单。
        // 启用日之前的单只参与预测、永远不入库；还没完成的单现在入不了。这两种拦下来只会让人走不通，不拦。
        var pending = (await new StoreInventoryReader(_db).LoadDocumentsAsync(
                StoreStockMovementTypes.WarehouseOrder, StoreInventoryReader.DistinctCodes(arrived.Select(carton => carton.OrderGUID))))
            .Where(document =>
                SameCode(document.StoreCode, storeCode)
                && document.InboundStatus == InboundStatuses.NotReceived
                && document.EffectiveDate >= setting.EnabledDate.Date)
            .Select(document => document.DocumentGuid)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var candidates = arrived.Where(carton => pending.Contains(carton.OrderGUID!)).ToList();
        if (candidates.Count == 0)
        {
            return null;
        }

        // 这一次到店按箱记过调货入的（按箱收回来的）不算：货已经按箱进了库存。
        var live = await LoadLiveTransfersAsync(candidates.Select(carton => carton.CartonGUID).ToList(), storeCode);
        var orderGuids = candidates
            .Where(carton => !ArrivedByCarton(live, carton))
            .Select(carton => carton.OrderGUID);
        foreach (var orderGuid in StoreInventoryReader.DistinctCodes(orderGuids).Order(StringComparer.Ordinal))
        {
            // 锁住订单表头再看一遍：和入库、撤销入库串行。
            var order = await StoreInventoryLock.LockOrderAsync(_db, orderGuid);
            if (order == null
                || !SameCode(order.StoreCode, storeCode)
                || order.FlowStatus != StoreInventoryReader.CompletedOrderStatus
                || (order.InboundStatus ?? InboundStatuses.NotReceived) != InboundStatuses.NotReceived)
            {
                continue;
            }

            if (!await HasLiveOrderReceiptAsync(orderGuid, storeCode))
            {
                return string.IsNullOrWhiteSpace(order.OrderNo) ? orderGuid : order.OrderNo.Trim();
            }
        }

        return null;
    }

    public async Task<PackingStockPlan> PlanDispatchAsync(
        IReadOnlyList<PackCarton> cartons, string originCode, PackingOperator op, DateTime utcNow)
    {
        var storeCode = await FindEnabledStoreAsync(originCode);
        return storeCode == null
            ? PackingStockPlan.None
            : await BuildTransferAsync(cartons, storeCode, StoreStockMovementTypes.TransferOut, op, utcNow);
    }

    public async Task<PackingStockPlan> PlanReceiveAsync(
        IReadOnlyList<PackCarton> cartons, string destinationCode, PackingOperator op, DateTime utcNow)
    {
        var storeCode = await FindEnabledStoreAsync(destinationCode);
        if (storeCode == null)
        {
            return PackingStockPlan.None;
        }

        // 箱关联的是这家店自己的订单：这批货由订单入库来加（签收之后触发，或之后人工点入库），这里不按箱加。
        // 不看箱是谁发来的：本店订单的箱绕到别的店再转过来，到本店也还是这张订单的货第一次到。
        // 关联别家店订单的箱、没关联订单的箱，订单入库加不到这家店头上，按箱加。
        var own = await FindOwnOrderCartonsAsync(cartons, storeCode);
        // 例外：这只箱在这张订单下被本店按箱发出过、还没按箱收回来。发出时按箱减过一次，这次按箱加回来才平；
        // 订单那边是「补到应有的数」，同一只箱再到一次不会再加。
        var owedBack = await FindCartonsOwedBackAsync(own, storeCode);
        var byOrder = own
            .Where(carton => !owedBack.Contains(carton.CartonGUID))
            .Select(carton => carton.CartonGUID)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var byCarton = cartons.Where(carton => !byOrder.Contains(carton.CartonGUID)).ToList();
        return await BuildTransferAsync(byCarton, storeCode, StoreStockMovementTypes.TransferIn, op, utcNow);
    }

    /// <summary>这些箱里，关联的订单是这家店自己的（订单没删除）的那几只。</summary>
    private async Task<List<PackCarton>> FindOwnOrderCartonsAsync(IReadOnlyList<PackCarton> cartons, string storeCode)
    {
        var withOrder = cartons.Where(carton => !string.IsNullOrEmpty(carton.OrderGUID)).ToList();
        var ownOrders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(withOrder.Select(carton => carton.OrderGUID))
            .Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            ownOrders.UnionWith(await _db.Queryable<WareHouseOrder>()
                .Where(order => guids.Contains(order.OrderGUID) && !order.IsDeleted && order.StoreCode == storeCode)
                .Select(order => order.OrderGUID)
                .ToListAsync());
        }

        return withOrder.Where(carton => ownOrders.Contains(carton.OrderGUID!)).ToList();
    }

    /// <summary>
    /// 这些箱里，在现在关联的这张订单下，被这家店按箱发出的次数比按箱收回的次数多的那几只。
    /// 流水的来源行记着那一程箱关联的订单（见 <see cref="BuildTransferAsync"/>）：旧箱改装到别的订单之后，
    /// 以前那张订单下的进出不算在这里，新订单的货第一次到店照样按订单入库。撤销掉的流水不算。
    /// </summary>
    private async Task<HashSet<string>> FindCartonsOwedBackAsync(IReadOnlyList<PackCarton> cartons, string storeCode)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (cartons.Count == 0)
        {
            return result;
        }

        var live = await LoadLiveTransfersAsync(cartons.Select(carton => carton.CartonGUID).ToList(), storeCode);
        foreach (var carton in cartons)
        {
            // 一只箱一程一个批次号。
            var hops = live
                .Where(movement => SameCode(movement.SourceGuid, carton.CartonGUID) && SameCode(movement.SourceLineGuid, carton.OrderGUID))
                .GroupBy(movement => movement.BatchGuid, StringComparer.OrdinalIgnoreCase)
                .Select(hop => hop.First().MovementType)
                .ToList();
            if (hops.Count(type => type == StoreStockMovementTypes.TransferOut) > hops.Count(type => type == StoreStockMovementTypes.TransferIn))
            {
                result.Add(carton.CartonGUID);
            }
        }

        return result;
    }

    /// <summary>这家店给这些箱记过的、还生效的调货流水（调货出和调货入）。</summary>
    private async Task<List<StoreStockMovement>> LoadLiveTransfersAsync(IReadOnlyList<string> cartonGuids, string storeCode)
    {
        var result = new List<StoreStockMovement>();
        foreach (var chunk in cartonGuids.Distinct(StringComparer.OrdinalIgnoreCase).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            result.AddRange(await _db.Queryable<StoreStockMovement>()
                .Where(movement =>
                    movement.SourceGuid != null
                    && guids.Contains(movement.SourceGuid)
                    && movement.StoreCode == storeCode
                    && (movement.MovementType == StoreStockMovementTypes.TransferOut
                        || movement.MovementType == StoreStockMovementTypes.TransferIn)
                    && !movement.IsReversal
                    && !movement.IsReversed)
                .ToListAsync());
        }

        return result;
    }

    /// <summary>这只箱最近一次到店有没有按箱记调货入。流水和箱上的签收时间是同一个值。</summary>
    private static bool ArrivedByCarton(IReadOnlyList<StoreStockMovement> liveTransfers, PackCarton carton) =>
        carton.ReceivedAtUtc is { } receivedAt
        && liveTransfers.Any(movement =>
            movement.MovementType == StoreStockMovementTypes.TransferIn
            && SameCode(movement.SourceGuid, carton.CartonGUID)
            && movement.OccurredAtUtc >= receivedAt - SameHopTolerance);

    /// <summary>这家店、这张订单还有没有生效的入库流水（实收是 0 的也算：核对过了）。</summary>
    private Task<bool> HasLiveOrderReceiptAsync(string orderGuid, string storeCode) =>
        _db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.SourceGuid == orderGuid
                && movement.StoreCode == storeCode
                && movement.MovementType == StoreStockMovementTypes.WarehouseOrder
                && !movement.IsReversal
                && !movement.IsReversed)
            .AnyAsync();

    private static bool SameCode(string? left, string? right) =>
        string.Equals(left?.Trim(), right?.Trim(), StringComparison.OrdinalIgnoreCase);

    public Task<PackingStockPlan> PlanUndoDispatchAsync(IReadOnlyList<PackCarton> cartons, string originCode, DateTime utcNow) =>
        BuildReversalAsync(
            cartons,
            originCode,
            StoreStockMovementTypes.TransferOut,
            carton => carton.DispatchedAtUtc,
            PackingTransferUndoReasons.DispatchUndone,
            utcNow);

    public Task<PackingStockPlan> PlanUndoReceiveAsync(IReadOnlyList<PackCarton> cartons, string receiverCode, DateTime utcNow) =>
        BuildReversalAsync(
            cartons,
            receiverCode,
            StoreStockMovementTypes.TransferIn,
            carton => carton.ReceivedAtUtc,
            PackingTransferUndoReasons.ReceiveUndone,
            utcNow);

    public async Task<bool> HasLiveOrderReceiptAsync(IReadOnlyList<PackCarton> cartons, string receiverCode)
    {
        var storeCode = receiverCode.Trim();
        // 总仓不记库存，也不会有订单入到它头上。
        if (PackOwners.IsWarehouse(storeCode))
        {
            return false;
        }

        var withOrder = cartons.Where(carton => !string.IsNullOrEmpty(carton.OrderGUID)).ToList();
        if (withOrder.Count == 0)
        {
            return false;
        }

        // 这一次签收按箱记过调货入的，撤销时把那笔调货入冲掉就平了，和订单入库无关。
        var live = await LoadLiveTransfersAsync(withOrder.Select(carton => carton.CartonGUID).ToList(), storeCode);
        var orderGuids = withOrder
            .Where(carton => !ArrivedByCarton(live, carton))
            .Select(carton => carton.OrderGUID);
        foreach (var orderGuid in StoreInventoryReader.DistinctCodes(orderGuids).Order(StringComparer.Ordinal))
        {
            // 先锁订单表头：入库（签收后自动入、每小时补入、人工入）也是先拿这把行锁，两边串行。
            // 这时手里只有箱 / 托盘的更新锁，箱还没改，入库那边读箱不会被挡住，不会互相等。
            var order = await StoreInventoryLock.LockOrderAsync(_db, orderGuid);
            if (order != null && SameCode(order.StoreCode, storeCode) && await HasLiveOrderReceiptAsync(orderGuid, storeCode))
            {
                return true;
            }
        }

        return false;
    }

    public async Task ApplyAsync(PackingStockPlan plan, PackingOperator op)
    {
        if (plan.IsEmpty)
        {
            return;
        }

        if (plan.Inserts.Count > 0)
        {
            await StoreStockMovementWriter.InsertAsync(_db, plan.Inserts);
        }

        if (plan.Reversals.Count > 0)
        {
            await StoreStockMovementWriter.ReverseAsync(
                _db,
                plan.Reversals,
                plan.ReversalReason ?? StoreStockUndoReasons.Other,
                null,
                new StoreInventoryOperator(op.UserGuid, op.Name, false, []),
                plan.UtcNow,
                plan.LocalNow);
        }
    }

    public async Task RefreshAsync(PackingStockPlan plan)
    {
        if (plan.IsEmpty || plan.StoreCode == null)
        {
            return;
        }

        // 打包的事务已经提交，流水在库里了；这里只是把库存表跟上。拿不到分店锁、出错都不影响打包，
        // 流水不会丢：下一次这几个商品被重算（最晚是夜里的整店重算）时会算进去。
        var storeCode = plan.StoreCode;
        try
        {
            if (_db.Ado.IsAnyTran())
            {
                logger.LogWarning("调货后的库存重算被跳过：还在事务里。Store={StoreCode}", storeCode);
                return;
            }

            await _db.Ado.BeginTranAsync();
            try
            {
                if (!await StoreInventoryLock.TryAcquireAsync(_db, storeCode, RefreshLockTimeoutMs))
                {
                    await _db.Ado.RollbackTranAsync();
                    logger.LogInformation(
                        "调货后的库存重算没拿到分店库存锁（这家店正在重算），流水已记下，等下一次重算补上。Store={StoreCode}", storeCode);
                    return;
                }

                // 刚启用、整店还没算过（StockDate 为空）的不用算：后台任务马上会整店重算。
                if (await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode)
                        is { IsEnabled: true, StockDate: { } stockDate } setting)
                {
                    await new StoreInventoryRecalculator(_db).RecalculateAsync(
                        setting, stockDate, plan.ProductCodes, _time.GetUtcNow().UtcDateTime);
                    await _db.Ado.CommitTranAsync();
                }
                else
                {
                    await _db.Ado.RollbackTranAsync();
                }
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
        }
        catch (Exception exception)
        {
            logger.LogWarning(exception, "调货后的库存重算没成功，流水已记下，等下一次重算补上。Store={StoreCode}", storeCode);
        }
    }

    private async Task<PackingStockPlan> BuildTransferAsync(
        IReadOnlyList<PackCarton> cartons, string storeCode, int movementType, PackingOperator op, DateTime utcNow)
    {
        if (cartons.Count == 0)
        {
            return PackingStockPlan.None;
        }

        var items = new List<PackCartonItem>();
        foreach (var chunk in cartons.Select(carton => carton.CartonGUID).Distinct().Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            items.AddRange(await _db.Queryable<PackCartonItem>()
                .Where(item => guids.Contains(item.CartonGUID) && item.Quantity > 0)
                .ToListAsync());
        }

        if (items.Count == 0)
        {
            return PackingStockPlan.None;
        }

        var products = await new StoreInventoryReader(_db).LoadProductsAsync(items.Select(item => item.ProductCode));
        var zone = await StoreInventoryTime.GetZoneAsync(_db, storeCode);
        var plan = new PackingStockPlan
        {
            StoreCode = storeCode,
            UtcNow = utcNow,
            LocalNow = StoreInventoryTime.ToLocal(utcNow, zone),
        };
        var isOut = movementType == StoreStockMovementTypes.TransferOut;
        var itemsByCarton = items.ToLookup(item => item.CartonGUID);
        foreach (var carton in cartons)
        {
            // 一只箱一个批次：流水页上同一只箱的几行归在一起。
            var batchGuid = UuidHelper.GenerateUuid7();
            foreach (var item in itemsByCarton[carton.CartonGUID])
            {
                // 主档里已经没有的商品、无码商品不管库存。
                if (!products.TryGetValue(item.ProductCode, out var product) || product.IsOpenItem)
                {
                    continue;
                }

                // 套装一个子项一格：分到子项的按子项，没分的按整套（每个子项各这么多）。
                foreach (var slot in PackSetChildren.Spread(product.SlotCodes, item.Quantity, item.ChildQuantities))
                {
                    plan.Inserts.Add(new StoreStockMovement
                    {
                        MovementGuid = UuidHelper.GenerateUuid7(),
                        BatchGuid = batchGuid,
                        StoreCode = storeCode,
                        ProductCode = product.ProductCode,
                        SetCodeId = slot.Key,
                        MovementType = movementType,
                        Quantity = isOut ? -slot.Value : slot.Value,
                        OccurredAtUtc = utcNow,
                        EffectiveAt = plan.LocalNow,
                        SourceGuid = carton.CartonGUID,
                        // 调货流水的来源行记这一程箱关联的仓库订单（没关联的为空），只给 FindCartonsOwedBackAsync 用。
                        // 第 1 批拿来源行和单据行的编号比（哪一行入过库），订单编号不会和任何一行的编号相同，互不影响。
                        SourceLineGuid = string.IsNullOrWhiteSpace(carton.OrderGUID) ? null : carton.OrderGUID.Trim(),
                        SourceNo = carton.CartonNo,
                        Method = isOut ? StoreStockReceiveMethods.Manual : StoreStockReceiveMethods.OnSign,
                        OperatorUserGuid = op.UserGuid,
                        OperatorName = op.Name,
                    });
                }
            }
        }

        return plan.Inserts.Count == 0 ? PackingStockPlan.None : plan;
    }

    /// <summary>
    /// 找出这一次发出 / 签收写下的、还生效的流水。同一只箱可以在同一家店进出好几次，以前几次的流水是真的，不能动：
    /// 只取发生在这一次发出 / 签收那一刻及之后的。
    /// </summary>
    private async Task<PackingStockPlan> BuildReversalAsync(
        IReadOnlyList<PackCarton> cartons,
        string storeCode,
        int movementType,
        Func<PackCarton, DateTime?> hopAtUtc,
        string reason,
        DateTime utcNow)
    {
        var code = storeCode.Trim();
        if (cartons.Count == 0 || PackOwners.IsWarehouse(code))
        {
            return PackingStockPlan.None;
        }

        var hops = cartons
            .Where(carton => hopAtUtc(carton) != null)
            .ToDictionary(carton => carton.CartonGUID, carton => hopAtUtc(carton)!.Value - SameHopTolerance, StringComparer.OrdinalIgnoreCase);
        var live = new List<StoreStockMovement>();
        foreach (var chunk in hops.Keys.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var guids = chunk.ToList();
            live.AddRange(await _db.Queryable<StoreStockMovement>()
                .Where(movement =>
                    movement.SourceGuid != null
                    && guids.Contains(movement.SourceGuid)
                    && movement.StoreCode == code
                    && movement.MovementType == movementType
                    && !movement.IsReversal
                    && !movement.IsReversed)
                .ToListAsync());
        }

        var reversals = live.Where(movement => movement.OccurredAtUtc >= hops[movement.SourceGuid!]).ToList();
        if (reversals.Count == 0)
        {
            return PackingStockPlan.None;
        }

        var actualStoreCode = reversals[0].StoreCode;
        var zone = await StoreInventoryTime.GetZoneAsync(_db, actualStoreCode);
        var plan = new PackingStockPlan
        {
            StoreCode = actualStoreCode,
            UtcNow = utcNow,
            LocalNow = StoreInventoryTime.ToLocal(utcNow, zone),
            ReversalReason = reason,
        };
        plan.Reversals.AddRange(reversals);
        return plan;
    }
}
