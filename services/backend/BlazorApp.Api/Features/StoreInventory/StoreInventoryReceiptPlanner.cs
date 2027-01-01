using System.Security.Cryptography;
using System.Text;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

internal enum ReceiptLineState
{
    /// <summary>不用入库：数量是 0，或者是无码商品。</summary>
    Ignored,

    /// <summary>还没匹配到商品，不能入库；匹配好之后再点一次补上。</summary>
    Unmatched,

    /// <summary>可以入库（包括已经入过的）。</summary>
    Matched,
}

/// <summary>单据的一行落到一格库存上。DocumentQuantity 是单据数量，ReceivedQuantity 是已经入过多少。</summary>
internal sealed record ReceiptSlotPlan(string SetCodeId, decimal DocumentQuantity, decimal ReceivedQuantity)
{
    public decimal Remaining => DocumentQuantity - ReceivedQuantity;
}

/// <summary>
/// 单据的一行。IsClosed = 这一行已经处理完，不再加：进货单行入过一次就算完；
/// 仓库订单行可以随分批签收一点点加，但人点过之后以人核对的实收为准，后面再签收也不补差额。
/// </summary>
internal sealed record ReceiptLinePlan(
    StockDocumentLine Line,
    StockProduct? Product,
    ReceiptLineState State,
    bool IsClosed,
    IReadOnlyList<ReceiptSlotPlan> Slots
);

/// <summary>准备写进流水的一笔。</summary>
internal sealed record ReceiptDraft(string LineGuid, string ProductCode, string SetCodeId, decimal Quantity, decimal DocumentQuantity);

/// <summary>收货人改过的实收。Quantity 是这次实收，不是累计；套装可以整行给一个数（每个子项都是这个数），也可以逐个子项给。</summary>
public sealed class ReceiveLineRequest
{
    public string LineGuid { get; set; } = string.Empty;
    public decimal? Quantity { get; set; }
    public List<ReceiveChildRequest>? Children { get; set; }
}

public sealed class ReceiveChildRequest
{
    public string SetCodeId { get; set; } = string.Empty;
    public decimal Quantity { get; set; }
}

/// <summary>
/// 一张单据这次要入哪些、各多少（方案 3.6），纯计算。点入库、签收自动入库、超期自动入库都从这里出数，
/// 「核对实收」页面显示的待入数量也是它算的，看到的和点下去的是同一个数。
/// </summary>
internal static class StoreInventoryReceiptPlanner
{
    public static IReadOnlyList<ReceiptLinePlan> Expand(
        int movementType,
        IEnumerable<StockDocumentLine> lines,
        IReadOnlyDictionary<string, StockProduct> products,
        IEnumerable<StoreStockMovement> activeMovements
    )
    {
        var received = activeMovements.ToLookup(movement => movement.SourceLineGuid ?? string.Empty, StringComparer.OrdinalIgnoreCase);
        return lines
            .Select(line =>
            {
                var movements = received[line.LineGuid].ToList();
                var product = line.ProductCode == null ? null : products.GetValueOrDefault(line.ProductCode);
                if (movements.Count == 0 && (line.Quantity == 0m || IsOpenItem(line, product)))
                {
                    return new ReceiptLinePlan(line, product, ReceiptLineState.Ignored, IsClosed: true, []);
                }
                if (product == null)
                {
                    return new ReceiptLinePlan(line, null, ReceiptLineState.Unmatched, IsClosed: movements.Count > 0, []);
                }

                var slots = product.ResolveSlots(line.Barcode);
                // 入库之后商品从套装改成一个库存（或反过来），旧流水对不上现在的格子：当作处理完，别再加一遍。
                var isClosed = movements.Count > 0
                    && (movementType == StoreStockMovementTypes.SupplierInvoice
                        || movements.Any(movement => movement.Method == StoreStockReceiveMethods.Manual)
                        || movements.Any(movement => !slots.Contains(movement.SetCodeId, StringComparer.OrdinalIgnoreCase)));
                return new ReceiptLinePlan(
                    line,
                    product,
                    ReceiptLineState.Matched,
                    isClosed,
                    slots
                        .Select(slot => new ReceiptSlotPlan(
                            slot,
                            line.Quantity,
                            movements
                                .Where(movement => string.Equals(movement.SetCodeId, slot, StringComparison.OrdinalIgnoreCase))
                                .Sum(movement => movement.Quantity)))
                        .ToList());
            })
            .ToList();
    }

    /// <summary>
    /// 这张单要入的内容的版本：哪几行、是什么商品、单据上多少、入过多少，有一样变了版本就变；改价、改备注不算。
    /// 「核对实收」拿到它，点入库时原样带回来。没改过的行不提交、按单据入，单据在核对之后变过的话，入进去的就不是人看到的数。
    /// </summary>
    public static string VersionOf(IEnumerable<ReceiptLinePlan> plans)
    {
        var rows = plans
            .SelectMany(plan => plan.Slots.DefaultIfEmpty(), (plan, slot) => FormattableString.Invariant(
                $"{plan.Line.LineGuid}|{plan.Product?.ProductCode}|{plan.State}|{plan.IsClosed}|{slot?.SetCodeId}|{slot?.DocumentQuantity:0.####}|{slot?.ReceivedQuantity:0.####}"))
            .Order(StringComparer.Ordinal);
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', rows))))[..32];
    }

    /// <summary>
    /// 人点的入库、超期自动入库：没处理过的行一次全部处理掉，没改实收的按剩余数量。
    /// 实收改成 0 也记一笔 0：表示核对过、确实没到，以后补入库时不会再把它加上。
    /// </summary>
    /// <returns>Error 不为空时 Drafts 没有意义。</returns>
    public static (IReadOnlyList<ReceiptDraft> Drafts, string? Error) PlanAll(
        IReadOnlyList<ReceiptLinePlan> plans,
        IReadOnlyCollection<ReceiveLineRequest>? requested = null
    )
    {
        var byLine = new Dictionary<string, ReceiveLineRequest>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in requested ?? [])
        {
            if (!byLine.TryAdd(line.LineGuid?.Trim() ?? string.Empty, line))
            {
                return ([], "同一行提交了两次，请刷新后重试");
            }
        }

        var drafts = new List<ReceiptDraft>();
        foreach (var plan in plans)
        {
            byLine.Remove(plan.Line.LineGuid, out var request);
            if (plan.State != ReceiptLineState.Matched || plan.IsClosed)
            {
                continue;
            }
            foreach (var slot in plan.Slots.Where(slot => slot.Remaining != 0m))
            {
                var quantity = request?.Children?
                        .FirstOrDefault(child => string.Equals(child.SetCodeId?.Trim(), slot.SetCodeId, StringComparison.OrdinalIgnoreCase))?.Quantity
                    ?? request?.Quantity
                    ?? slot.Remaining;
                if (Validate(quantity, slot.Remaining) is { } error)
                {
                    return ([], error);
                }
                drafts.Add(ToDraft(plan, slot, quantity));
            }
        }
        return byLine.Count > 0 ? ([], "单据的行已经变了，请刷新后重试") : (drafts, null);
    }

    /// <summary>
    /// 仓库订单签收：已签收的箱里有多少就先加多少，同一商品合计不超过实发数；
    /// 整张订单的箱都签完，补到实发数（没进箱的行、退货行都在这时一起算）。
    /// </summary>
    /// <param name="signedQuantities">已签收的箱里各商品多少件（套装按套数）。</param>
    public static IReadOnlyList<ReceiptDraft> PlanSigned(
        IReadOnlyList<ReceiptLinePlan> plans,
        IReadOnlyDictionary<string, decimal> signedQuantities,
        bool allSigned
    )
    {
        var available = new Dictionary<string, decimal>(signedQuantities, StringComparer.OrdinalIgnoreCase);
        var drafts = new List<ReceiptDraft>();
        foreach (var plan in plans.Where(plan => plan.State == ReceiptLineState.Matched))
        {
            var target = plan.Line.Quantity;
            if (!allSigned)
            {
                // 同一商品在订单里分成几行时，依次分给每一行，人工处理过的行也要先占掉它那一份。
                target = Math.Clamp(available.GetValueOrDefault(plan.Line.ProductCode!), 0m, Math.Max(0m, plan.Line.Quantity));
                available[plan.Line.ProductCode!] = available.GetValueOrDefault(plan.Line.ProductCode!) - target;
            }
            if (plan.IsClosed)
            {
                continue;
            }
            foreach (var slot in plan.Slots)
            {
                var difference = target - slot.ReceivedQuantity;
                if (difference != 0m && (allSigned || difference > 0m))
                {
                    drafts.Add(ToDraft(plan, slot, difference));
                }
            }
        }
        return drafts;
    }

    /// <summary>这一箱算不算数：批量印了箱标、还没启用的空箱不算。</summary>
    public static bool IsRealCarton(string? batchGuid, DateTime? activatedAtUtc) =>
        string.IsNullOrEmpty(batchGuid) || activatedAtUtc != null;

    /// <summary>
    /// 这一箱分店签收了没有：签收过，而且现在归这家店。只看签收时间不够：签收过的旧箱退回总仓、改装别的订单时，
    /// 签收时间不会清掉，还没发出就会被当成到货。和打包那边「按订单签收」同一个口径。
    /// </summary>
    public static bool IsSigned(string ownerCode, DateTime? receivedAtUtc, string storeCode) =>
        receivedAtUtc != null && string.Equals(ownerCode, storeCode, StringComparison.OrdinalIgnoreCase);

    private static ReceiptDraft ToDraft(ReceiptLinePlan plan, ReceiptSlotPlan slot, decimal quantity) =>
        new(plan.Line.LineGuid, plan.Product!.ProductCode, slot.SetCodeId, quantity, slot.DocumentQuantity);

    private static string? Validate(decimal quantity, decimal remaining)
    {
        if (decimal.Round(quantity, 2) != quantity || Math.Abs(quantity) > 1_000_000m)
        {
            return "实收数量不正确：最多两位小数";
        }
        // 进货行只能加、退货行只能减，正负不能反过来。
        return quantity != 0m && Math.Sign(quantity) != Math.Sign(remaining)
            ? remaining > 0m ? "实收数量不能是负数" : "退货行的数量只能是 0 或负数"
            : null;
    }

    private static bool IsOpenItem(StockDocumentLine line, StockProduct? product) =>
        product?.IsOpenItem == true
        || StoreInventoryReader.IsOpenItem(line.Barcode)
        || StoreInventoryReader.IsOpenItem(line.ItemNumber)
        || StoreInventoryReader.IsOpenItem(line.ProductName);
}
