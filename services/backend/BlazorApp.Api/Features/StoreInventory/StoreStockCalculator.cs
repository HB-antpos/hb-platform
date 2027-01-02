using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 一格库存 = StoreStock 的一行。不是套装的商品只有一格（SetCodeId 空串，多码商品的所有码共用），套装每个子项一格。
/// </summary>
/// <param name="CountFrom">
/// 从哪天起的进货才算这一格的；空 = 都算。后来才加进套装的子项，之前到的整套货里没有它；
/// 多码和套装互相转换的商品，转换之前的进货数量也不是现在这个口径。
/// </param>
/// <param name="HasMovementHistory">有过库存流水（包括已经撤销的）。新店模式据此决定这一格要不要显示。</param>
internal sealed record StockSlot(string SetCodeId, DateTime? CountFrom = null, bool HasMovementHistory = false);

/// <summary>一笔进出，At 是分店当地时间。</summary>
/// <param name="IsReceipt">进货、调货收到、其它入库；它们是预测滚算的节点。返仓的负数行也是 true，只是数量为负。</param>
/// <param name="CountOnly">
/// 只用在实盘线上。货真的来过、后来又真的走了（入库以「货退回去了」撤销、调货撤回）的那一来一回两笔：
/// 没盘过的当成没发生过；盘过的不行，实盘数里已经有这批货，要在走的那一刻减掉。
/// </param>
internal sealed record StockFlow(string SetCodeId, DateTime At, decimal Quantity, bool IsReceipt, bool CountOnly = false);

internal sealed record StockSale(string SetCodeId, DateTime Date, decimal Quantity);

/// <summary>「没分出子项」的销量：卖的是 Candidates 里的某几个子项，不知道各是几件。</summary>
internal sealed record StockUnresolvedSale(DateTime Date, IReadOnlyList<string> Candidates, decimal Quantity);

/// <param name="Today">这家店的库存算到哪一天（StoreStockSetting.StockDate），所有计算以它为「今天」。</param>
internal sealed record StockContext(DateTime Today, DateTime EnabledDate, bool IsNewStoreMode)
{
    /// <summary>老分店预测往回看半年。</summary>
    public const int PredictionMonths = 6;

    /// <summary>日均销量看几天。</summary>
    public const int SalesAverageDays = 28;

    /// <summary>从哪天起的进出和销量参与计算（半年比 28 天长，日均用的销量也在里面）。</summary>
    public DateTime WindowStart => IsNewStoreMode ? EnabledDate.Date : Today.Date.AddMonths(-PredictionMonths);

    /// <summary>日均销量从哪天算起：截至昨天的 28 个整天；新店从启用日起，不满 28 天就按实际天数。</summary>
    public DateTime AverageFrom
    {
        get
        {
            var from = Today.Date.AddDays(-SalesAverageDays);
            return IsNewStoreMode && EnabledDate.Date > from ? EnabledDate.Date : from;
        }
    }

    /// <summary>日均销量除以几天；新店启用当天还没有整天，是 0。</summary>
    public int AverageDays => (Today.Date - AverageFrom).Days;
}

internal static class StockStepKinds
{
    /// <summary>新店模式的起点：启用日 0 件。</summary>
    public const string Start = "start";
    public const string Receipt = "receipt";
    public const string Sales = "sales";

    /// <summary>返仓、调出、自用、损耗等不是销售的减少。</summary>
    public const string Out = "out";

    /// <summary>盘点：从这一刻起以实盘数为准。</summary>
    public const string Count = "count";
}

/// <summary>「怎么算出来的」里的一步。</summary>
/// <param name="Through">卖出那一步覆盖到哪天；其它步骤为空。</param>
/// <param name="Balance">这一步之后的结余（归零之前的数，可能为负）。</param>
/// <param name="ResetToZero">这一段卖超了，从 0 接着往后算。</param>
/// <param name="Count">盘点那一步才有：实盘数是怎么加出来的。</param>
internal sealed record StockStep(
    string Kind, DateTime Date, DateTime? Through, decimal Quantity, decimal Balance, bool ResetToZero, StockCountSnapshot? Count = null);

internal sealed record StockResult(
    string SetCodeId,
    int Source,
    DateTime BaselineAt,
    decimal MovementQuantity,
    decimal SalesQuantity,
    decimal OpeningQuantity,
    decimal SalesToday,
    int? Confidence,
    decimal UnresolvedSalesQuantity,
    DateTime? LastReceivedAt,
    decimal? LastReceivedQuantity,
    decimal Sales28Days,
    decimal AverageDailySales,
    IReadOnlyList<StockStep> Steps
)
{
    /// <summary>起点数量：盘过的是实盘数，其余是 0。</summary>
    public decimal BaselineQuantity { get; init; }

    /// <summary>最近一次盘点的时刻；没盘过为空。</summary>
    public DateTime? LastCountedAt { get; init; }

    /// <summary>盘过的商品照预测口径算会是多少，只用来对比；没盘过的、新店模式、半年内没有进货的为空。</summary>
    public decimal? PredictedQuantity { get; init; }

    /// <summary>每一次盘点那一刻的情形，按时间先后；没盘过是空的。</summary>
    public IReadOnlyList<StockCountSnapshot> Counts { get; init; } = [];
}

/// <summary>
/// 库存口径（方案 docs/plans/2026-12-31-store-inventory.md 3.1–3.4、3.11），纯计算，不查库。
/// - 老分店没盘过的商品：半年内每一次进货从最早一次往后滚，每次进货前把卖超的部分归零（3.3）；没有进货就没有库存数据。
/// - 新店模式：从启用日 0 件开始累加入库、减销量，可以为负（3.4）。
/// - 套装的各子项一起按日期往前走：「没分出子项」的那几件要扣在当时库存最多的子项上，得知道每个子项当时剩多少。
/// - 盘过的商品（3.5）：从盘点那一刻起以实盘数为准，上面两条线照旧在旁边算着，给「预测校验」对比用（<see cref="StockCountTrack"/>）。
/// 同一天里先加进货、再减销量，和进货单「销量分析」的「两次进货之间的销量」同一个口径（含进货当天，不含下次进货当天）。
/// </summary>
internal static class StoreStockCalculator
{
    /// <param name="counts">
    /// 生效的盘点行。老分店可以早于半年的窗口：盘过就一直以实数为准，不会过了半年又变回预测；
    /// 这时进出和销量也要从那次盘点起给全，半年以前的只用在实盘这条线上，预测照旧只看半年。
    /// </param>
    public static IReadOnlyList<StockResult> Calculate(
        StockContext context,
        IReadOnlyList<StockSlot> slots,
        IEnumerable<StockFlow> flows,
        IEnumerable<StockSale> sales,
        IEnumerable<StockUnresolvedSale>? unresolvedSales = null,
        IEnumerable<StockCount>? counts = null
    )
    {
        var today = context.Today.Date;
        var states = slots.Select(slot => new SlotState(slot, context)).ToList();
        var byCode = states.ToDictionary(state => state.Slot.SetCodeId, StringComparer.OrdinalIgnoreCase);

        // 过了零点、夜里的重算还没跑之前，整店仍以前一天为「今天」；这段时间的入库和盘点先归到「今天」。
        var countsByDay = (counts ?? [])
            .Where(count => byCode.ContainsKey(count.SetCodeId))
            // 新店从启用日 0 件开始记，启用日改晚过的，之前盘的不算；多码和套装互相转换的商品，转换之前盘的也不是现在这一格。
            .Where(count => !context.IsNewStoreMode || count.At.Date >= context.EnabledDate.Date)
            .Where(count => byCode[count.SetCodeId].Slot.CountFrom is not { } from || count.At.Date >= from.Date)
            .OrderBy(count => count.At)
            .ThenBy(count => count.LineGuid, StringComparer.Ordinal)
            .ToLookup(count => count.At.Date > today ? today : count.At.Date);
        foreach (var count in countsByDay.SelectMany(group => group))
        {
            byCode[count.SetCodeId].TrackCounts();
        }
        var firstDay = countsByDay.Select(group => group.Key).Append(context.WindowStart).Min();

        var flowsByDay = flows
            .Where(flow => byCode.ContainsKey(flow.SetCodeId) && flow.At.Date >= firstDay)
            .Where(flow => byCode[flow.SetCodeId].Slot.CountFrom is not { } from || flow.At.Date >= from.Date)
            .ToLookup(flow => flow.At.Date > today ? today : flow.At.Date);
        var salesByDay = sales
            .Where(sale => byCode.ContainsKey(sale.SetCodeId) && sale.Date.Date >= firstDay && sale.Date.Date <= today)
            .ToLookup(sale => sale.Date.Date);
        var unresolvedByDay = (unresolvedSales ?? [])
            .Where(sale => sale.Date.Date >= firstDay && sale.Date.Date <= today)
            .ToLookup(sale => sale.Date.Date);

        var days = flowsByDay.Select(group => group.Key)
            .Concat(salesByDay.Select(group => group.Key))
            .Concat(unresolvedByDay.Select(group => group.Key))
            .Concat(countsByDay.Select(group => group.Key))
            .Distinct()
            .Order();
        foreach (var day in days)
        {
            var inAverage = day >= context.AverageFrom && day < today;
            foreach (var count in countsByDay[day])
            {
                byCode[count.SetCodeId].MarkOpening(day);
            }
            foreach (var group in flowsByDay[day].GroupBy(flow => flow.SetCodeId, StringComparer.OrdinalIgnoreCase))
            {
                byCode[group.Key].ApplyFlows(day, group.ToList());
            }
            foreach (var sale in salesByDay[day])
            {
                byCode[sale.SetCodeId].Sell(day, sale.Quantity, day == today, inAverage, unresolved: false);
            }
            foreach (var sale in unresolvedByDay[day])
            {
                AllocateUnresolved(states, sale, day, day == today, inAverage);
            }
            // 盘点排在当天最后：当天的进出和销量已经照老规矩算过一遍，盘点把实盘那条线重新定到实盘数，
            // 再只加减盘点那一刻之后的。当天分不出子项的销量不知道在盘点前还是后，不扣在当天盘过的子项上。
            foreach (var count in countsByDay[day])
            {
                byCode[count.SetCodeId].ApplyCount(day, count);
            }
        }

        return states
            .Where(state => state.HasStock)
            .Select(state => state.ToResult(context.AverageDays))
            .ToList();
    }

    /// <summary>
    /// 当前库存和由它推出来的几项。整店重算、点入库后的重算、每半小时跟销量，都只用这一处算，口径不会分叉。
    /// 实数（盘过的、新店累计）可以为负，原样显示；预测不低于 0，卖超了显示 0 并打标。
    /// 今天盘过的行不能只换今天的销量：盘点之前卖的不该再扣，要按小票时间切开，走按商品重算。
    /// </summary>
    public static void ApplySalesToday(StoreStock row, decimal salesToday)
    {
        var soldSince = salesToday - row.SalesToday;
        row.SalesQuantity += soldSince;
        row.SalesToday = salesToday;
        var balance = row.OpeningQuantity - salesToday;
        row.IsOversold = balance < 0m;
        row.Quantity = row.Source == StoreStockSources.Predicted ? Math.Max(0m, balance) : balance;
        if (row.Source == StoreStockSources.Predicted)
        {
            row.PredictedQuantity = row.Quantity;
        }
        else if (row.PredictedQuantity is { } predicted)
        {
            // 盘过的商品旁边留着的对比值，跟着一起减；夜里整店重算时会重新算准。
            row.PredictedQuantity = Math.Max(0m, predicted - soldSince);
        }
        row.DaysOfCover = CoverDays(row.Quantity, row.AverageDailySales);
    }

    /// <summary>还能卖几天：近 28 天没卖过就算不出（空）；已经没货的是 0 天。</summary>
    public static decimal? CoverDays(decimal quantity, decimal averageDailySales)
    {
        if (averageDailySales <= 0m)
        {
            return null;
        }
        return quantity <= 0m ? 0m : Math.Round(quantity / averageDailySales, 2, MidpointRounding.AwayFromZero);
    }

    /// <summary>半年内进货两次及以上的预测标「较可信」，只有一次的标「参考」（3.3）。</summary>
    internal static int ConfidenceOf(int receiptDays) =>
        receiptDays >= 2 ? StoreStockConfidences.Credible : StoreStockConfidences.Reference;

    /// <summary>哪些流水类型算「进货」节点：进货单、仓库订单、调货收到的、其它入库（3.3）。</summary>
    public static bool IsReceiptType(int movementType) =>
        movementType
            is StoreStockMovementTypes.SupplierInvoice
                or StoreStockMovementTypes.WarehouseOrder
                or StoreStockMovementTypes.TransferIn
                or StoreStockMovementTypes.OtherIn;

    /// <summary>
    /// 「没分出子项」的销量一件一件扣：每件扣在候选里当时库存最多的那个子项上，合计是对的，具体是哪个可能不对，
    /// 所以记下来列进「待核对」。退货反过来，加给库存最少的。还没有库存数据的子项不参与。
    /// </summary>
    private static void AllocateUnresolved(
        IReadOnlyList<SlotState> states,
        StockUnresolvedSale sale,
        DateTime day,
        bool isToday,
        bool inAverage
    )
    {
        var candidates = states
            .Where(state => state.HasStock && sale.Candidates.Contains(state.Slot.SetCodeId, StringComparer.OrdinalIgnoreCase))
            .ToList();
        if (candidates.Count == 0)
        {
            return;
        }
        var remaining = sale.Quantity;
        while (remaining != 0m)
        {
            var unit = Math.Abs(remaining) >= 1m ? Math.Sign(remaining) : remaining;
            // 并列时取排在前面的（按子项货号排好的顺序），同样的数据每次算出来都一样。
            var target = unit > 0m
                ? candidates.MaxBy(state => state.DisplayedBalance)!
                : candidates.MinBy(state => state.DisplayedBalance)!;
            target.Sell(day, unit, isToday, inAverage, unresolved: true);
            remaining -= unit;
        }
    }

    private sealed class SlotState
    {
        private readonly StockContext _context;
        private readonly List<StockStep> _steps = [];
        private DateTime _startedAt;
        private decimal _movementQuantity;
        private decimal _salesQuantity;
        private decimal _salesToday;
        private decimal _sales28Days;
        private decimal _unresolvedQuantity;
        private int _receiptDays;
        private DateTime? _lastReceivedAt;
        private decimal? _lastReceivedQuantity;
        private DateTime? _pendingSalesFrom;
        private DateTime _pendingSalesThrough;
        private decimal _pendingSalesQuantity;
        private StockCountTrack? _counted;
        private StockCountBase _opening = StockCountBase.None;
        private DateTime? _openingDay;
        private IReadOnlyList<StockFlow> _openingDayFlows = [];

        public SlotState(StockSlot slot, StockContext context)
        {
            Slot = slot;
            _context = context;
            if (context.IsNewStoreMode && slot.HasMovementHistory)
            {
                Start(context.EnabledDate.Date);
                _steps.Add(new StockStep(StockStepKinds.Start, context.EnabledDate.Date, null, 0m, 0m, false));
            }
        }

        public StockSlot Slot { get; }

        /// <summary>有没有起点：新店模式从启用日起，预测从半年内第一次进货起。没有起点就没有库存数据。</summary>
        public bool Started { get; private set; }

        public decimal Balance { get; private set; }

        /// <summary>有没有库存数据：有起点的，或者盘过的。</summary>
        public bool HasStock => Started || _counted is { HasCount: true };

        /// <summary>页面上显示的那个数：盘过的看实盘线。</summary>
        public decimal DisplayedBalance => _counted is { HasCount: true } counted ? counted.Balance : Balance;

        /// <summary>这一格有盘点，旁边另起一条实盘线。</summary>
        public void TrackCounts() => _counted ??= new StockCountTrack();

        /// <summary>有盘点的那天，先记下这天开始时的数：盘点那一刻系统里是多少，要从这里往后推到那一刻。</summary>
        public void MarkOpening(DateTime day)
        {
            if (_openingDay == day)
            {
                return;
            }
            _openingDay = day;
            _openingDayFlows = [];
            _opening = new StockCountBase(Started, Balance, _receiptDays);
        }

        public void ApplyCount(DateTime day, StockCount count)
        {
            var track = _counted!;
            // 盘点晚于库存算到的那天（过了零点、夜里还没重算）：那天的销量全在盘点之前。
            var soldBefore = count.SalesBeforeOnDay + (count.At.Date > day ? track.SoldOn(day) : 0m);
            // 半年以前盘的，当时的预测不在这次计算的范围里。
            var (quantity, confidence) = day < _context.WindowStart
                ? (null, null)
                : _opening.At(count.At, _openingDayFlows, soldBefore, _context.IsNewStoreMode);
            track.ApplyCount(day, count, quantity, confidence, _context.IsNewStoreMode);
        }

        public void ApplyFlows(DateTime day, IReadOnlyList<StockFlow> allFlows)
        {
            _counted?.ApplyFlows(day, allFlows);
            var flows = allFlows.Where(flow => !flow.CountOnly).ToList();
            if (_openingDay == day)
            {
                _openingDayFlows = flows;
            }
            if (day < _context.WindowStart)
            {
                // 半年以前的进出只用在实盘线上，预测照旧只看半年。
                return;
            }

            // 同一天的几张单算一次进货；整天净数为负（只有返仓）的当流出，不算一次进货。
            var received = flows.Where(flow => flow.IsReceipt).Sum(flow => flow.Quantity);
            var moved = flows.Where(flow => !flow.IsReceipt).Sum(flow => flow.Quantity);
            if (received > 0m)
            {
                if (!Started)
                {
                    Start(day);
                }
                FlushSales(beforeReceipt: true);
                Balance += received;
                _movementQuantity += received;
                _receiptDays++;
                _lastReceivedAt = flows.Where(flow => flow.IsReceipt && flow.Quantity > 0m).Max(flow => flow.At);
                _lastReceivedQuantity = received;
                _steps.Add(new StockStep(StockStepKinds.Receipt, day, null, received, Balance, false));
            }
            else
            {
                moved += received;
            }

            if (moved != 0m && Started)
            {
                FlushSales(beforeReceipt: false);
                Balance += moved;
                _movementQuantity += moved;
                _steps.Add(new StockStep(StockStepKinds.Out, day, null, moved, Balance, false));
            }
        }

        public void Sell(DateTime day, decimal quantity, bool isToday, bool inAverage, bool unresolved)
        {
            _counted?.Sell(day, quantity, unresolved);
            if (inAverage)
            {
                _sales28Days += quantity;
            }
            if (!Started || day < _startedAt)
            {
                return;
            }
            Balance -= quantity;
            _salesQuantity += quantity;
            if (isToday)
            {
                _salesToday += quantity;
            }
            if (unresolved)
            {
                _unresolvedQuantity += quantity;
            }
            _pendingSalesFrom ??= day;
            _pendingSalesThrough = day;
            _pendingSalesQuantity += quantity;
        }

        public StockResult ToResult(int averageDays)
        {
            FlushSales(beforeReceipt: false);
            var average = averageDays > 0 && _sales28Days > 0m
                ? Math.Round(_sales28Days / averageDays, 4, MidpointRounding.AwayFromZero)
                : 0m;
            if (_counted is { HasCount: true } counted)
            {
                // 今天卖了几件仍按整天的数给（页面上写「今天卖了几件」），所以「今天开门前的结余」是倒推出来的：减掉它正好等于现在的数。
                var soldToday = counted.SoldOn(_context.Today.Date);
                return new StockResult(
                    Slot.SetCodeId,
                    StoreStockSources.Counted,
                    counted.CountedAt,
                    counted.MovementQuantity,
                    counted.SalesQuantity,
                    counted.Balance + soldToday,
                    soldToday,
                    Started && !_context.IsNewStoreMode ? ConfidenceOf(_receiptDays) : null,
                    counted.UnresolvedQuantity,
                    _lastReceivedAt,
                    _lastReceivedQuantity,
                    _sales28Days,
                    average,
                    counted.BuildSteps()
                )
                {
                    BaselineQuantity = counted.CountedQuantity,
                    LastCountedAt = counted.CountedAt,
                    PredictedQuantity = Started && !_context.IsNewStoreMode ? Math.Max(0m, Balance) : null,
                    Counts = counted.Snapshots,
                };
            }
            return new StockResult(
                Slot.SetCodeId,
                _context.IsNewStoreMode ? StoreStockSources.Accumulated : StoreStockSources.Predicted,
                _startedAt,
                _movementQuantity,
                _salesQuantity,
                Balance + _salesToday,
                _salesToday,
                _context.IsNewStoreMode ? null : ConfidenceOf(_receiptDays),
                _unresolvedQuantity,
                _lastReceivedAt,
                _lastReceivedQuantity,
                _sales28Days,
                average,
                _steps
            );
        }

        private void Start(DateTime day)
        {
            Started = true;
            _startedAt = day;
        }

        /// <summary>把攒着的销量记成一步。预测在下一次进货之前把卖超的部分归零，从 0 接着往后算；新店累计不归零。</summary>
        private void FlushSales(bool beforeReceipt)
        {
            var reset = beforeReceipt && !_context.IsNewStoreMode && Balance < 0m;
            if (_pendingSalesFrom is { } from)
            {
                _steps.Add(new StockStep(StockStepKinds.Sales, from, _pendingSalesThrough, -_pendingSalesQuantity, Balance, reset));
                _pendingSalesFrom = null;
                _pendingSalesQuantity = 0m;
            }
            else if (reset && _steps.Count > 0)
            {
                // 卖超是返仓或其它出库造成的，没有新的销量：标在最后那一步上。
                _steps[^1] = _steps[^1] with { ResetToZero = true };
            }
            if (reset)
            {
                Balance = 0m;
            }
        }
    }
}
