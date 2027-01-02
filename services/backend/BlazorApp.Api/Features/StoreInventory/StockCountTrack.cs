using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>一条生效的盘点行（方案 3.5）。时间都是分店当地时间。</summary>
/// <param name="AreaGuid">在哪个区域盘的；空 = 单品盘点：这个商品在店里的货架全数了，之前各区域盘的不再作数。</param>
/// <param name="SalesBeforeOnDay">盘点当天、盘点那一刻之前卖的：已经不在货架上，不用管。</param>
/// <param name="SalesAfterOnDay">盘点当天、盘点那一刻之后卖的：从实盘数里扣。</param>
/// <param name="AreaClosedAt">
/// 盘完这一次之后，这个区域什么时候停用的；没停用过的为空。停用之后再盘别处，这次盘到的不再算成「其它区域」；
/// 区域后来重新启用也一样，要重新盘过才算。
/// </param>
internal sealed record StockCount(
    string SetCodeId,
    string LineGuid,
    string? AreaGuid,
    DateTime At,
    decimal ShelfQuantity,
    decimal BoxQuantity,
    decimal SalesBeforeOnDay,
    decimal SalesAfterOnDay,
    DateTime? AreaClosedAt = null
);

/// <summary>盘一个区域时，这个商品在另一个区域上次盘到的还剩多少。</summary>
/// <param name="SoldQuantity">
/// 从它里面扣掉的销量：盘它之后、到这次盘点之前卖的，最少剩 0。几个区域都有的，卖一件只扣一次（先扣盘得最早的），
/// 不然区域越多少估得越厉害。
/// </param>
/// <param name="MovedQuantity">
/// 同一段时间里另外进出库了几件。不知道货放在哪个区域，没有算进来，只用来提醒把那个区域也盘一下。
/// </param>
internal sealed record StockOtherArea(
    string AreaGuid, DateTime CountedAt, decimal CountedQuantity, decimal SoldQuantity, decimal MovedQuantity)
{
    public decimal Remaining => CountedQuantity - SoldQuantity;
}

/// <summary>一次盘点那一刻的情形：实盘库存怎么加出来的，系统里当时是多少，照预测算当时是多少。</summary>
/// <param name="SystemQuantity">盘点那一刻系统里的库存（页面上会显示的那个数）；当时没有库存数据为空。</param>
/// <param name="SystemCountedAt">系统里当时就是实盘数的话，是哪一次盘的。</param>
/// <param name="IsPredictedOversold">预测当时已经卖超（显示 0）：卖的比记录到的进货多，多半是有进货没录进系统。</param>
internal sealed record StockCountSnapshot(
    StockCount Count,
    IReadOnlyList<StockOtherArea> OtherAreas,
    decimal? SystemQuantity,
    int? SystemSource,
    DateTime? SystemCountedAt,
    decimal? PredictedQuantity,
    int? PredictedConfidence,
    bool IsPredictedOversold
)
{
    public decimal OtherAreaQuantity => OtherAreas.Sum(area => area.Remaining);

    /// <summary>实盘库存 = 货架上盘的 + 「本店存放」箱里的 + 其它区域结余。</summary>
    public decimal CountedQuantity => Count.ShelfQuantity + Count.BoxQuantity + OtherAreaQuantity;

    /// <summary>盘点差异；原来没有库存数据的没有可比的数，为空。</summary>
    public decimal? Difference => CountedQuantity - SystemQuantity;
}

/// <summary>原来那条线（预测 / 入库累计）在盘点那天开始时的样子。</summary>
internal readonly record struct StockCountBase(bool Started, decimal Balance, int ReceiptDays)
{
    public static readonly StockCountBase None = new(false, 0m, 0);

    /// <summary>推到盘点那一刻：加上当天在它之前的进出，减掉在它之前卖的。归零之前的数，可能为负；那一刻还没有库存数据的为空。</summary>
    public (decimal? Quantity, int? Confidence) At(
        DateTime at, IReadOnlyList<StockFlow> flowsOfDay, decimal soldBefore, bool isNewStoreMode)
    {
        var before = flowsOfDay.Where(flow => flow.At < at).ToList();
        var received = before.Where(flow => flow.IsReceipt).Sum(flow => flow.Quantity);
        if (!Started && received <= 0m)
        {
            return (null, null);
        }
        // 预测在每次进货之前把卖超的归零，和整店重算同一个规矩。
        var balance = !isNewStoreMode && received > 0m ? Math.Max(0m, Balance) : Balance;
        return (
            balance + before.Sum(flow => flow.Quantity) - soldBefore,
            isNewStoreMode ? null : StoreStockCalculator.ConfidenceOf(ReceiptDays + (received > 0m ? 1 : 0)));
    }
}

/// <summary>
/// 一格库存的「实盘线」（方案 3.5 不停业怎么算）：从最近一次盘点那一刻起以实盘数为准，只加减那一刻之后的进出和销量，可以为负。
/// 盘点当天的销量按小票时间切成盘点前、后两段（盘点行上带着），之后的整天用每日销量。
/// 和预测、入库累计那条线并排算，互不影响：没有盘点行的商品根本不会建它。
/// </summary>
internal sealed class StockCountTrack
{
    private readonly List<StockCountSnapshot> _snapshots = [];
    private readonly List<StockFlow> _flows = [];
    private readonly Dictionary<DateTime, decimal> _soldByDay = [];
    private readonly Dictionary<DateTime, decimal> _unresolvedByDay = [];
    private readonly List<StockStep> _steps = [];
    private DateTime? _pendingSalesFrom;
    private DateTime _pendingSalesThrough;
    private decimal _pendingSalesQuantity;

    /// <summary>走到今天这一步时盘过没有。</summary>
    public bool HasCount => _snapshots.Count > 0;

    public IReadOnlyList<StockCountSnapshot> Snapshots => _snapshots;
    public DateTime CountedAt => _snapshots[^1].Count.At;
    public decimal CountedQuantity => _snapshots[^1].CountedQuantity;
    public decimal Balance { get; private set; }
    public decimal MovementQuantity { get; private set; }
    public decimal SalesQuantity { get; private set; }
    public decimal UnresolvedQuantity { get; private set; }

    /// <summary>某一整天卖了几件（每日销量统计，盘没盘过都记）。</summary>
    public decimal SoldOn(DateTime day) => _soldByDay.GetValueOrDefault(day);

    public void ApplyFlows(DateTime day, IReadOnlyList<StockFlow> flows)
    {
        _flows.AddRange(flows);
        if (HasCount)
        {
            AddFlows(day, flows);
        }
    }

    public void Sell(DateTime day, decimal quantity, bool unresolved)
    {
        _soldByDay[day] = SoldOn(day) + quantity;
        if (unresolved)
        {
            _unresolvedByDay[day] = _unresolvedByDay.GetValueOrDefault(day) + quantity;
        }
        if (!HasCount)
        {
            return;
        }
        Deduct(day, quantity);
        if (unresolved)
        {
            UnresolvedQuantity += quantity;
        }
    }

    /// <summary>盘点：记下那一刻的情形，再把这条线重新定到实盘数上。</summary>
    /// <param name="baseQuantity">预测 / 入库累计那条线在盘点那一刻的数（归零之前）。</param>
    public void ApplyCount(DateTime day, StockCount count, decimal? baseQuantity, int? baseConfidence, bool isNewStoreMode)
    {
        var previous = _snapshots.LastOrDefault();
        decimal? counted = previous == null
            ? null
            : previous.CountedQuantity + MovedBetween(previous.Count, count) - SoldBetween(previous.Count, count);
        decimal? predicted = isNewStoreMode || baseQuantity == null ? null : Math.Max(0m, baseQuantity.Value);
        var snapshot = new StockCountSnapshot(
            count,
            FindOtherAreas(count),
            counted ?? (isNewStoreMode ? baseQuantity : predicted),
            counted != null
                ? StoreStockSources.Counted
                : baseQuantity == null ? null : isNewStoreMode ? StoreStockSources.Accumulated : StoreStockSources.Predicted,
            previous?.Count.At,
            predicted,
            predicted == null ? null : baseConfidence,
            predicted != null && baseQuantity < 0m);
        _snapshots.Add(snapshot);

        Balance = snapshot.CountedQuantity;
        MovementQuantity = 0m;
        SalesQuantity = 0m;
        // 盘点当天分不出子项的那几件：不知道是不是这个子项、也不知道在盘点前还是后，不扣，只列进「待核对」让人看一眼。
        UnresolvedQuantity = count.At.Date == day ? _unresolvedByDay.GetValueOrDefault(day) : 0m;
        _pendingSalesFrom = null;
        _pendingSalesQuantity = 0m;
        _steps.Clear();
        _steps.Add(new StockStep(StockStepKinds.Count, count.At, null, Balance, Balance, false, snapshot));
        // 盘点那一刻及之后的进出照常加减；之前的货已经在货架上数到了。
        AddFlows(day, _flows.Where(flow => flow.At >= count.At).ToList());
        // 盘点晚于库存算到的那天时，那天之后的销量还不归库存管，等换了天重算再扣。
        if (count.At.Date == day)
        {
            Deduct(day, count.SalesAfterOnDay);
        }
    }

    public IReadOnlyList<StockStep> BuildSteps()
    {
        FlushSales();
        return _steps;
    }

    /// <summary>
    /// 最近一次单品盘点之后，别的区域各自最近一次盘到的，按盘的先后往后推：每一段里卖掉的从当时已经盘过的区域里扣，
    /// 先扣盘得最早的，最少剩 0。正在盘的这个区域自己上次的数量已经被这次取代，不在里面。
    /// </summary>
    private List<StockOtherArea> FindOtherAreas(StockCount count)
    {
        if (count.AreaGuid == null)
        {
            return [];
        }
        var areas = _snapshots
            .Select(snapshot => snapshot.Count)
            .Reverse()
            .TakeWhile(item => item.AreaGuid != null)
            .DistinctBy(item => item.AreaGuid, StringComparer.OrdinalIgnoreCase)
            .Where(item => !string.Equals(item.AreaGuid, count.AreaGuid, StringComparison.OrdinalIgnoreCase)
                && !(item.AreaClosedAt <= count.At))
            .Reverse()
            .ToList();
        var remaining = areas.Select(area => area.ShelfQuantity).ToArray();
        for (var index = 0; index < areas.Count; index++)
        {
            var sold = SoldBetween(areas[index], index + 1 < areas.Count ? areas[index + 1] : count);
            for (var earlier = 0; earlier <= index && sold > 0m; earlier++)
            {
                var taken = Math.Min(remaining[earlier], sold);
                remaining[earlier] -= taken;
                sold -= taken;
            }
        }
        return areas
            .Select((area, index) => new StockOtherArea(
                area.AreaGuid!, area.At, area.ShelfQuantity, area.ShelfQuantity - remaining[index], MovedBetween(area, count)))
            .ToList();
    }

    /// <summary>两次盘点之间卖了几件：同一天的按小票时间切；隔天的 = 前一次当天盘完之后卖的 + 中间的整天 + 后一次当天盘之前卖的。</summary>
    private decimal SoldBetween(StockCount from, StockCount to) =>
        from.At.Date == to.At.Date
            ? to.SalesBeforeOnDay - from.SalesBeforeOnDay
            : from.SalesAfterOnDay
                + _soldByDay.Where(sold => sold.Key > from.At.Date && sold.Key < to.At.Date).Sum(sold => sold.Value)
                + to.SalesBeforeOnDay;

    private decimal MovedBetween(StockCount from, StockCount to) =>
        _flows.Where(flow => flow.At >= from.At && flow.At < to.At).Sum(flow => flow.Quantity);

    /// <summary>「怎么算出来的」和预测同一个写法：当天的进货合成一步；净数为负（只有返仓）的当流出。</summary>
    private void AddFlows(DateTime day, IReadOnlyList<StockFlow> flows)
    {
        var received = flows.Where(flow => flow.IsReceipt).Sum(flow => flow.Quantity);
        var moved = flows.Where(flow => !flow.IsReceipt).Sum(flow => flow.Quantity);
        AddFlow(StockStepKinds.Receipt, day, Math.Max(0m, received));
        AddFlow(StockStepKinds.Out, day, moved + Math.Min(0m, received));
    }

    private void AddFlow(string kind, DateTime day, decimal quantity)
    {
        if (quantity == 0m)
        {
            return;
        }
        FlushSales();
        Balance += quantity;
        MovementQuantity += quantity;
        _steps.Add(new StockStep(kind, day, null, quantity, Balance, false));
    }

    private void Deduct(DateTime day, decimal quantity)
    {
        if (quantity == 0m)
        {
            return;
        }
        Balance -= quantity;
        SalesQuantity += quantity;
        _pendingSalesFrom ??= day;
        _pendingSalesThrough = day;
        _pendingSalesQuantity += quantity;
    }

    private void FlushSales()
    {
        if (_pendingSalesFrom is not { } from)
        {
            return;
        }
        _steps.Add(new StockStep(StockStepKinds.Sales, from, _pendingSalesThrough, -_pendingSalesQuantity, Balance, false));
        _pendingSalesFrom = null;
        _pendingSalesQuantity = 0m;
    }

    /// <summary>
    /// 推算现在的库存用得上的盘点行：每格库存最近一次单品盘点（含）之后，各区域最近一次盘的。更早的已经被取代，
    /// 不用为它们多读销量。再盘一次时要的「那一刻系统里是多少」「其它区域还剩多少」也只取决于这几行。
    /// </summary>
    /// <param name="since">
    /// 要看的不是现在，是这一刻起每一次盘点的情形：这一刻及之后的全留，只在它之前的里面取还作数的。
    /// 晚盘的先提交了、早盘的后提交时，早盘那一刻还作数的行，不能因为后来被取代就丢掉。
    /// </param>
    public static IEnumerable<StockCount> Relevant(IEnumerable<StockCount> counts, DateTime? since = null)
    {
        foreach (var slot in counts.GroupBy(count => count.SetCodeId, StringComparer.OrdinalIgnoreCase))
        {
            var areas = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var count in slot.OrderByDescending(count => count.At).ThenByDescending(count => count.LineGuid, StringComparer.Ordinal))
            {
                if (count.At >= since)
                {
                    yield return count;
                    continue;
                }
                if (count.AreaGuid == null)
                {
                    yield return count;
                    break;
                }
                if (areas.Add(count.AreaGuid))
                {
                    yield return count;
                }
            }
        }
    }
}
