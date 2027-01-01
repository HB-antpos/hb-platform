using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 进货单已经入库的部分，撤销入库之前不能改：改数量、换商品、删行、整单替换、改分店、删除（方案 3.6）。
/// 否则库存里加的是旧数，单据上是新数，谁也对不上。还没入库的行照常改，匹配好商品再点一次入库就补上。
/// 只管启用了库存的分店：单据的入库状态没动过就不再查库，没启用库存的店每个判断都放行，和原来一样。
/// </summary>
internal sealed class InvoiceReceiptGuard
{
    public const string ErrorCode = StoreInventoryErrorCodes.UndoReceiptFirst;
    public const string Message = "这张单已经入库，要先撤销入库才能改";

    private readonly ISqlSugarClient _db;
    private readonly StoreLocalSupplierInvoice _invoice;
    private readonly HashSet<string> _receivedLines;
    private readonly Dictionary<string, (string? ProductCode, decimal Quantity)> _before;

    private InvoiceReceiptGuard(
        ISqlSugarClient db,
        StoreLocalSupplierInvoice invoice,
        bool isReceived,
        HashSet<string> receivedLines,
        IEnumerable<StoreLocalSupplierInvoiceDetails> lines)
    {
        _db = db;
        _invoice = invoice;
        _receivedLines = receivedLines;
        IsReceived = isReceived;
        _before = isReceived
            ? lines.ToDictionary(line => line.DetailGUID, StockFacts, StringComparer.OrdinalIgnoreCase)
            : new Dictionary<string, (string?, decimal)>(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>入过库、还没撤销（包括只入了一部分的）。</summary>
    public bool IsReceived { get; }

    /// <param name="lockedInvoice">在当前事务里锁住之后读到的表头，入库和撤销改它之前也要拿同一把锁。</param>
    /// <param name="lines">这次要改的行，传改之前的样子；之后用 <see cref="IsViolatedBy"/> 比对。</param>
    public static async Task<InvoiceReceiptGuard> LoadAsync(
        ISqlSugarClient db,
        StoreLocalSupplierInvoice lockedInvoice,
        IEnumerable<StoreLocalSupplierInvoiceDetails>? lines = null)
    {
        var received = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (!IsStarted(lockedInvoice.InboundStatus) || !await ReceiptGuardQueries.IsEnabledAsync(db, lockedInvoice.StoreCode))
        {
            return new InvoiceReceiptGuard(db, lockedInvoice, isReceived: false, received, []);
        }
        received.UnionWith(await db.Queryable<StoreStockMovement>()
            .Where(movement =>
                movement.StoreCode == lockedInvoice.StoreCode
                && movement.SourceGuid == lockedInvoice.InvoiceGUID
                && movement.MovementType == StoreStockMovementTypes.SupplierInvoice
                && movement.SourceLineGuid != null
                && !movement.IsReversal
                && !movement.IsReversed)
            .Select(movement => movement.SourceLineGuid!)
            .Distinct()
            .ToListAsync());
        return new InvoiceReceiptGuard(db, lockedInvoice, isReceived: true, received, lines ?? []);
    }

    /// <summary>这些行里有没有已经入库的（删行之前问）。</summary>
    public bool ContainsReceived(IEnumerable<StoreLocalSupplierInvoiceDetails> lines) =>
        lines.Any(line => _receivedLines.Contains(line.DetailGUID));

    /// <summary>改完之后的行，有没有动到已入库那几行的商品或数量。</summary>
    public bool IsViolatedBy(IEnumerable<StoreLocalSupplierInvoiceDetails> edited) =>
        edited.Any(line => _receivedLines.Contains(line.DetailGUID) && IsStockChanged(line));

    /// <summary>
    /// 单据已经是「已入库」，又加了行、或者给没入库的行补了数量：退回「部分入库」，不然这几行再也没有机会入库。
    /// </summary>
    public async Task ReopenForAsync(IEnumerable<StoreLocalSupplierInvoiceDetails> written)
    {
        if (!IsReceived
            || _invoice.InboundStatus != InboundStatuses.Received
            || !written.Any(line => !_receivedLines.Contains(line.DetailGUID) && (line.Quantity ?? 0m) != 0m && IsStockChanged(line)))
        {
            return;
        }
        var invoiceGuid = _invoice.InvoiceGUID;
        await _db.Updateable<StoreLocalSupplierInvoice>()
            .SetColumns(invoice => invoice.InboundStatus == InboundStatuses.Partial)
            .Where(invoice => invoice.InvoiceGUID == invoiceGuid)
            .ExecuteCommandAsync();
    }

    /// <summary>
    /// 改表头：启用了库存的店，入库状态只能由「入库」「撤销入库」改；已经入库的单不能改分店，也不能改入库日期。
    /// 页面保存时会把原来的入库日期一起提交回来，和库里一样的不算改。
    /// </summary>
    /// <returns>不能改时返回原因。</returns>
    public static async Task<string?> ExplainHeaderViolationAsync(
        ISqlSugarClient db,
        StoreLocalSupplierInvoice current,
        bool storeChanged,
        int? requestedInboundStatus,
        DateTime? requestedInboundDate)
    {
        var statusChanged = requestedInboundStatus != null
            && requestedInboundStatus != (current.InboundStatus ?? InboundStatuses.NotReceived);
        var inboundDateChanged = requestedInboundDate != null && requestedInboundDate.Value.Date != current.InboundDate?.Date;
        if (!statusChanged && !(IsStarted(current.InboundStatus) && (storeChanged || inboundDateChanged))
            || !await ReceiptGuardQueries.IsEnabledAsync(db, current.StoreCode))
        {
            return null;
        }
        return statusChanged ? "这家店启用了库存，入库状态要用「入库」「撤销入库」来改" : Message;
    }

    private bool IsStockChanged(StoreLocalSupplierInvoiceDetails line) =>
        !_before.TryGetValue(line.DetailGUID, out var before) || before != StockFacts(line);

    private static (string? ProductCode, decimal Quantity) StockFacts(StoreLocalSupplierInvoiceDetails line) =>
        (string.IsNullOrWhiteSpace(line.ProductCode) ? null : line.ProductCode.Trim().ToUpperInvariant(), line.Quantity ?? 0m);

    private static bool IsStarted(int? inboundStatus) => inboundStatus is InboundStatuses.Partial or InboundStatuses.Received;
}

/// <summary>已入库的仓库订单，撤销入库之前不能退回「已提交」，也不能删除。已完成的订单本来就不能改行和分店，不用另外拦。</summary>
internal static class OrderReceiptGuard
{
    public const string ErrorCode = StoreInventoryErrorCodes.UndoReceiptFirst;
    public const string Message = "分店已经按这张订单入库，要先撤销入库才能退回或删除";

    /// <summary>给出的订单里，哪些已经入库、还没撤销。</summary>
    public static async Task<HashSet<string>> GetReceivedAsync(ISqlSugarClient db, IEnumerable<WareHouseOrder> orders)
    {
        var received = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var candidates = orders
            .Where(order => order.FlowStatus == StoreInventoryReader.CompletedOrderStatus
                && order.InboundStatus is InboundStatuses.Partial or InboundStatuses.Received)
            .ToList();
        foreach (var store in candidates.GroupBy(order => order.StoreCode, StringComparer.OrdinalIgnoreCase))
        {
            if (!await ReceiptGuardQueries.IsEnabledAsync(db, store.Key))
            {
                continue;
            }
            received.UnionWith(store
                .Where(order => order.InboundStatus == InboundStatuses.Received)
                .Select(order => order.OrderGUID));
            // 「部分入库」以前是旧系统同步过来的，真按订单入过库的才有流水。
            foreach (var chunk in store.Where(order => !received.Contains(order.OrderGUID)).Chunk(StoreInventoryReader.CodesPerQuery))
            {
                var guids = chunk.Select(order => order.OrderGUID).ToList();
                var storeCode = store.Key;
                received.UnionWith(await db.Queryable<StoreStockMovement>()
                    .Where(movement =>
                        movement.StoreCode == storeCode
                        && movement.SourceGuid != null
                        && guids.Contains(movement.SourceGuid)
                        && movement.MovementType == StoreStockMovementTypes.WarehouseOrder
                        && !movement.IsReversal
                        && !movement.IsReversed)
                    .Select(movement => movement.SourceGuid!)
                    .Distinct()
                    .ToListAsync());
            }
        }
        return received;
    }

    public static async Task<bool> IsReceivedAsync(ISqlSugarClient db, WareHouseOrder order) =>
        (await GetReceivedAsync(db, [order])).Count > 0;
}

internal static class ReceiptGuardQueries
{
    public static async Task<bool> IsEnabledAsync(ISqlSugarClient db, string? storeCode) =>
        !string.IsNullOrWhiteSpace(storeCode)
        && await db.Queryable<StoreStockSetting>().AnyAsync(setting => setting.StoreCode == storeCode && setting.IsEnabled);
}
