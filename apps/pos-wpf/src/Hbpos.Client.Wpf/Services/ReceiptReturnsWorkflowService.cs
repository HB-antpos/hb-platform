using System.Diagnostics;
using System.Globalization;
using System.Net.Http;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Linkly;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Wpf.Services;

public interface IReceiptReturnsWorkflowService
{
    Task<ReceiptReturnLookupResult> LookupOrderAsync(
        PosSessionState session,
        string orderQuery,
        CancellationToken cancellationToken = default);

    ReceiptReturnProductLookupResult LookupNoReceiptProduct(
        PosSessionState session,
        string productQuery);

    Task<ReceiptReturnProductLookupResult> LookupNoReceiptProductAsync(
        PosSessionState session,
        string productQuery,
        CancellationToken cancellationToken = default);

    ReceiptReturnPendingLineResult CreateNoReceiptOpenItem(
        PosSessionState session,
        string displayName,
        decimal unitPrice);

    IReadOnlyList<CartLine> AddReturnLinesToCart(
        IEnumerable<PendingReturnLine> lines,
        IReadOnlyList<OrderReturnPaymentCapacityDto>? paymentCapacities = null);
}

/// <summary>
/// 查单结果。8 位单号命中多张订单时 <see cref="Order"/> 为空、<see cref="Candidates"/> 列出候选单，
/// 由收银员对照小票上的日期和金额点选，再按完整 GUID 重新查单——绝不替收银员猜。
/// </summary>
public sealed record ReceiptReturnLookupResult(
    ReceiptReturnOrder? Order,
    bool IsRemote,
    bool ReturnRecordsMayBeStale,
    string StatusMessage,
    IReadOnlyList<ReceiptReturnOrderCandidate>? Candidates = null);

/// <summary>8 位单号撞号时给收银员挑选的候选订单（只含核对小票所需的摘要）。</summary>
public sealed record ReceiptReturnOrderCandidate(
    Guid OrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierName,
    DateTimeOffset SoldAt,
    decimal ActualAmount);

public sealed record ReceiptReturnProductLookupResult(
    SellableItemDto? Item,
    string StatusMessage);

public sealed record ReceiptReturnPendingLineResult(
    PendingReturnLine? Line,
    string StatusMessage);

public sealed record ReceiptReturnOrder(
    Guid OrderGuid,
    string StoreCode,
    string DeviceCode,
    string CashierName,
    DateTimeOffset SoldAt,
    decimal ActualAmount,
    IReadOnlyList<ReceiptReturnOrderLine> Lines,
    IReadOnlyList<OrderReturnRecordDto> ReturnRecords,
    IReadOnlyList<OrderReturnPaymentCapacityDto> PaymentCapacities);

public sealed record ReceiptReturnOrderLine(
    Guid OrderLineGuid,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    string? ItemNumber,
    decimal OriginalQuantity,
    decimal UnitPrice,
    decimal OriginalActualAmount,
    decimal ReturnedQuantity,
    decimal ReturnedAmount = 0m)
{
    public decimal AvailableQuantity => Math.Max(0m, OriginalQuantity - ReturnedQuantity);

    /// <summary>原行实收金额里还没退出去的部分；服务端按「已退金额 + 本次 ≤ 原行实收」逐行校验。</summary>
    public decimal RemainingAmount => Math.Max(0m, OriginalActualAmount - ReturnedAmount);

    public decimal ReturnUnitAmount => OriginalQuantity <= 0m
        ? UnitPrice
        : decimal.Round(OriginalActualAmount / OriginalQuantity, 2, MidpointRounding.AwayFromZero);
}

public sealed record PendingReturnLine(
    string StoreCode,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    string? ItemNumber,
    string? ProductImage,
    decimal Quantity,
    decimal UnitPrice,
    PriceSourceKind PriceSource,
    string PriceSourceLabel,
    string ReturnSourceKey,
    Guid? OriginalOrderGuid,
    Guid? OriginalOrderLineGuid,
    // 按小票退货时才有：原行还可退的金额与数量，用来保证本次退款不超过原行实收（无小票/开放价退货为 null）。
    decimal? RemainingReturnAmount = null,
    decimal? RemainingReturnQuantity = null,
    // 同一原单行此前已「确认加入购物车」但尚未上传的退货数量与金额（服务端退货记录里还没有）。
    // 分多次退同一行时，取整要按累计数量重算，否则按来源键合并后沿用首行单价会把总额多算几分。
    decimal InCartReturnQuantity = 0m,
    decimal InCartReturnAmount = 0m);

public sealed class ReceiptReturnsWorkflowService(
    IReceiptQueryService receiptQueryService,
    ILocalOrderRepository localOrderRepository,
    IRemoteOrderHistoryService? remoteOrderHistoryService,
    LocalSellableItemIndex priceIndex,
    PosCartService cart,
    ILocalizationService? localization = null,
    IUiPriorityCoordinator? uiPriorityCoordinator = null,
    TimeProvider? timeProvider = null) : IReceiptReturnsWorkflowService
{
    private const string OpenItemLookupCode = "OPENITEM";
    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;
    // 中文注释：8 位单号短码查单时多取的候选条数；够覆盖「子串碰巧命中其它订单」的噪音，又不至于拖慢 2 秒超时内的查询。
    private const int ShortCodeCandidateTake = 20;
    internal static readonly TimeSpan RemoteLookupTimeout = TimeSpan.FromSeconds(2);
    private readonly IUiPriorityCoordinator _uiPriorityCoordinator = uiPriorityCoordinator ?? UiPriorityCoordinator.Noop;

    public async Task<ReceiptReturnLookupResult> LookupOrderAsync(
        PosSessionState session,
        string orderQuery,
        CancellationToken cancellationToken = default)
    {
        var query = NormalizeQuery(orderQuery);
        if (string.IsNullOrWhiteSpace(query))
        {
            return new ReceiptReturnLookupResult(null, false, false, T("returns.status.lookupPrompt", "Scan or enter an order number."));
        }

        // 退货订单查询是收银员正在等待的前台操作；查询期间让目录同步在分页边界暂停，避免争抢同一 API/数据库。
        using var uiOperation = _uiPriorityCoordinator.BeginUiOperation("receipt-return-order-lookup");
        var stopwatch = Stopwatch.StartNew();
        var queryType = TryParseOrderGuid(query, out _)
            ? "guid"
            : ReceiptOrderShortCode.TryNormalize(query, out _) ? "short-code" : "keyword";
        ConsoleLog.Write(
            "ReceiptReturns",
            $"lookup started store={session.StoreCode} online={session.IsOnline} " +
            $"queryType={queryType} queryLength={query.Length}");

        if (session.IsOnline && remoteOrderHistoryService is not null)
        {
            using var remoteLookupCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            remoteLookupCancellation.CancelAfter(RemoteLookupTimeout);
            var remoteCancellationToken = remoteLookupCancellation.Token;
            try
            {
                var remoteResolution = await ResolveRemoteOrderGuidAsync(session, query, remoteCancellationToken);
                if (remoteResolution.IsAmbiguous)
                {
                    var ambiguous = CreateAmbiguousShortCodeResult(remoteResolution.Candidates!);
                    LogLookupCompleted(ambiguous, queryType, query.Length, stopwatch.ElapsedMilliseconds);
                    return ambiguous;
                }

                var remoteOrderGuid = remoteResolution.OrderGuid;
                if (remoteOrderGuid is not null)
                {
                    var context = await remoteOrderHistoryService.GetReturnContextAsync(remoteOrderGuid.Value, remoteCancellationToken);
                    if (context is not null)
                    {
                        // 服务端的退货记录只覆盖已同步的退货单；本机还没上传成功的退货单要补进来，
                        // 否则同一张小票的同一件商品/同一笔卡付款可以在同步窗口内被重复退掉。
                        var (remoteOrder, localReturnsMerged) = await MergeLocalReturnsOrFailClosedAsync(
                            MapRemote(context),
                            includeSynced: false,
                            cancellationToken);
                        var result = new ReceiptReturnLookupResult(
                            remoteOrder,
                            true,
                            !localReturnsMerged,
                            T("returns.status.loadedOnline", "Loaded online order and return records.") +
                                (localReturnsMerged ? string.Empty : CardRefundDisabledNotice(remoteOrder)));
                        LogLookupCompleted(result, queryType, query.Length, stopwatch.ElapsedMilliseconds);
                        return result;
                    }
                }
            }
            catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested)
            {
                var result = new ReceiptReturnLookupResult(
                    null,
                    false,
                    false,
                    T("returns.status.lookupTimedOut", "Online order lookup timed out. Please retry."));
                // 自建 2 秒超时触发（收银员未取消）：Warning 并写明 reason=timeout。
                ConsoleLog.WriteWarning(
                    "ReceiptReturns",
                    $"lookup timed-out queryType={queryType} queryLength={query.Length} reason=timeout " +
                    $"elapsedMs={stopwatch.ElapsedMilliseconds}",
                    new ApplicationLogContext(Properties: new Dictionary<string, object?>
                    {
                        ["storeCode"] = session.StoreCode,
                        ["deviceCode"] = session.DeviceCode,
                        ["reason"] = "timeout",
                        ["elapsedMs"] = stopwatch.ElapsedMilliseconds
                    }),
                    ex);
                return result;
            }
            catch (CatalogApiException ex) when (IsOrderWindowRejection(ex))
            {
                // 服务端按「最早 1 年」拒绝（ORDER_TOO_OLD_FOR_RETURN 等）是确定的业务结论，不是联网故障：
                // 不能再退回本机订单库（本机订单永久保留，退回去就绕过了期限），直接把服务端的中英提示给收银员。
                var rejected = new ReceiptReturnLookupResult(null, false, false, ex.Message);
                ConsoleLog.WriteInformation(
                    "ReceiptReturns",
                    $"lookup rejected by order window code={ex.ErrorCode} queryType={queryType} queryLength={query.Length} " +
                    $"elapsedMs={stopwatch.ElapsedMilliseconds}",
                    new ApplicationLogContext(Properties: new Dictionary<string, object?>
                    {
                        ["storeCode"] = session.StoreCode,
                        ["deviceCode"] = session.DeviceCode,
                        ["errorCode"] = ex.ErrorCode
                    }));
                return rejected;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                var fallback = await LookupLocalOrderAsync(session, query, cancellationToken);
                var result = fallback.Order is null
                    ? new ReceiptReturnLookupResult(null, false, true, Format("returns.status.lookupFailed", "Online order lookup failed: {0}", ex.Message))
                    : fallback with
                    {
                        ReturnRecordsMayBeStale = true,
                        StatusMessage = Format("returns.status.loadedLocalStaleWithError", "Loaded local order; online return records may be stale. {0}", ex.Message) +
                            CardRefundDisabledNotice(fallback.Order)
                    };
                // 联网失败（API/断网）已由订单历史客户端记 Warning，这里只记明走了本地降级路径（Information）；
                // 其它异常（映射、本地故障）客户端看不到，升级为 Warning 并带异常。
                var fallbackMessage =
                    $"lookup remote-failed fallback=local queryType={queryType} queryLength={query.Length} " +
                    $"fallbackFound={result.Order is not null} error={ex.GetType().Name} message={ex.Message} " +
                    $"elapsedMs={stopwatch.ElapsedMilliseconds}";
                var fallbackContext = new ApplicationLogContext(
                        StatusCode: ex is CatalogApiException { StatusCode: { } status } ? (int)status : null,
                        Properties: new Dictionary<string, object?>
                        {
                            ["storeCode"] = session.StoreCode,
                            ["deviceCode"] = session.DeviceCode,
                            ["mode"] = "local-fallback",
                            ["errorCode"] = (ex as CatalogApiException)?.ErrorCode,
                            ["elapsedMs"] = stopwatch.ElapsedMilliseconds
                        });
                if (ex is CatalogApiException or HttpRequestException)
                {
                    ConsoleLog.WriteInformation("ReceiptReturns", fallbackMessage, fallbackContext);
                }
                else
                {
                    ConsoleLog.WriteWarning("ReceiptReturns", fallbackMessage, fallbackContext, ex);
                }

                return result;
            }
        }

        var localResult = await LookupLocalOrderAsync(session, query, cancellationToken);
        LogLookupCompleted(localResult, queryType, query.Length, stopwatch.ElapsedMilliseconds);
        return localResult;
    }

    public ReceiptReturnProductLookupResult LookupNoReceiptProduct(
        PosSessionState session,
        string productQuery)
    {
        var query = NormalizeQuery(productQuery);
        if (string.IsNullOrWhiteSpace(query))
        {
            return new ReceiptReturnProductLookupResult(null, T("returns.status.scanProduct", "Scan a product barcode."));
        }

        var exactMatches = priceIndex.FindExactMatches(session.StoreCode, query);
        var matches = exactMatches.Count > 0 ? exactMatches : priceIndex.Search(session.StoreCode, query, 8);
        return CreateNoReceiptProductLookupResult(matches);
    }

    public async Task<ReceiptReturnProductLookupResult> LookupNoReceiptProductAsync(
        PosSessionState session,
        string productQuery,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var query = NormalizeQuery(productQuery);
        if (string.IsNullOrWhiteSpace(query))
        {
            return new ReceiptReturnProductLookupResult(null, T("returns.status.scanProduct", "Scan a product barcode."));
        }

        // 无小票退货从 UI 线程进入时，精确命中也必须可取消并在后台完成。
        var exactMatches = await priceIndex.FindExactMatchesAsync(session.StoreCode, query, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        var matches = exactMatches.Count > 0
            ? exactMatches
            : await priceIndex.SearchAsync(session.StoreCode, query, cancellationToken, 8);
        cancellationToken.ThrowIfCancellationRequested();
        return CreateNoReceiptProductLookupResult(matches);
    }

    private ReceiptReturnProductLookupResult CreateNoReceiptProductLookupResult(
        IReadOnlyList<SellableItemDto> matches)
    {
        var item = matches.FirstOrDefault();
        return item is null
            ? new ReceiptReturnProductLookupResult(null, T("returns.status.productNotFound", "Product was not found."))
            : new ReceiptReturnProductLookupResult(item, Format("returns.status.addedNoReceipt", "Added no-receipt return item: {0}", item.DisplayName));
    }

    public ReceiptReturnPendingLineResult CreateNoReceiptOpenItem(
        PosSessionState session,
        string displayName,
        decimal unitPrice)
    {
        var normalizedName = NormalizeQuery(displayName);
        if (string.IsNullOrWhiteSpace(normalizedName))
        {
            return new ReceiptReturnPendingLineResult(null, T("returns.status.openItemNameRequired", "Enter an item name."));
        }

        if (unitPrice <= 0m)
        {
            return new ReceiptReturnPendingLineResult(null, T("returns.status.openItemPriceRequired", "Enter a retail price greater than zero."));
        }

        var matches = priceIndex.FindExactMatches(session.StoreCode, OpenItemLookupCode);
        if (matches.Count == 0)
        {
            return new ReceiptReturnPendingLineResult(null, T("returns.status.openItemMissing", "OPENITEM was not found in the local catalog."));
        }

        if (matches.Count > 1)
        {
            return new ReceiptReturnPendingLineResult(null, T("returns.status.openItemDuplicate", "Multiple OPENITEM records were found in the local catalog."));
        }

        var item = matches[0];
        var line = new PendingReturnLine(
            item.StoreCode,
            item.ProductCode,
            item.ReferenceCode,
            normalizedName,
            item.LookupCode,
            item.ItemNumber,
            item.ProductImage,
            1m,
            unitPrice,
            item.PriceSource,
            item.PriceSourceLabel,
            $"noreceipt-open:{item.StoreCode}:{Guid.NewGuid():N}",
            null,
            null);

        return new ReceiptReturnPendingLineResult(
            line,
            Format("returns.status.addedNoReceiptOpenItem", "Added no-barcode return item: {0}", normalizedName));
    }

    public IReadOnlyList<CartLine> AddReturnLinesToCart(
        IEnumerable<PendingReturnLine> lines,
        IReadOnlyList<OrderReturnPaymentCapacityDto>? paymentCapacities = null)
    {
        var added = new List<CartLine>();
        foreach (var pending in lines)
        {
            // 按累计数量（已入车 + 本次）算出该原单行应有的退货拆行。
            var segments = ReconcileWithRemainingAmount(pending);
            var requests = segments.Select(ToReturnCartLineRequest).ToList();

            if (pending.RemainingReturnAmount is > 0m &&
                pending.InCartReturnQuantity > 0m &&
                pending.OriginalOrderGuid is not null &&
                pending.OriginalOrderLineGuid is not null)
            {
                // 分次退同一原单行：此前已有确认入车的退货行，按来源键合并会沿用首行单价
                // （3 件 $5 分三次退会并成 3×1.67 = 5.01，上传被服务端整单拒收），
                // 这里按累计数量整体重建该行的退货拆行，总额精确等于目标金额。
                added.AddRange(cart.ReplaceReturnLinesForOriginalLine(
                    pending.OriginalOrderGuid,
                    pending.OriginalOrderLineGuid,
                    requests));
            }
            else
            {
                foreach (var request in requests)
                {
                    added.Add(cart.AddReturnLine(request));
                }
            }
        }

        cart.AddReturnPaymentCapacities(paymentCapacities ?? []);
        LogReturnPaymentCapacities("return cart capacities added", paymentCapacities ?? []);
        return added;
    }

    private static ReturnCartLineRequest ToReturnCartLineRequest(PendingReturnLine pending) =>
        new(
            pending.StoreCode,
            pending.ProductCode,
            pending.ReferenceCode,
            pending.DisplayName,
            pending.LookupCode,
            pending.ItemNumber,
            pending.ProductImage,
            pending.Quantity,
            pending.UnitPrice,
            pending.PriceSource,
            pending.PriceSourceLabel,
            pending.ReturnSourceKey,
            pending.OriginalOrderGuid,
            pending.OriginalOrderLineGuid);

    /// <summary>余数行的来源键后缀：与主行区分开，避免购物车按来源键把两行合并回去。</summary>
    internal const string RoundingRemainderKeySuffix = "#remainder";

    /// <summary>
    /// 退货单价是「原行实收 ÷ 原数量」四舍五入到分，乘回数量后可能比原行实收多 1~几分
    /// （例：3 件 $5 的促销行，1.67 × 3 = 5.01）。服务端逐行校验「已退金额 + 本次 ≤ 原行实收」，
    /// 多出的一分会让整张退货单被永久拒收，而钱已经退给顾客了。
    /// 这里按「累计数量（此前已确认入车 + 本次）」对齐金额：
    /// 1) 一次退完剩余数量 → 正好退回剩余金额（既不多退，也不因取整少退）；
    /// 2) 只退一部分 → 累计金额不得超过剩余金额。
    /// 做法是把目标金额按「分」均摊到每件：total 分 ÷ 数量，商 = 每件基础分，余数 = 多收 1 分的件数，
    /// 于是最多拆成「余数件 × (基础+1 分)」+「其余件 × 基础分」两行，总额精确等于目标金额。
    /// 数量和单价是挂单/恢复/落库都会保留的字段，不依赖折扣字段（快照恢复退货行时不还原折扣），
    /// 所以拆行比用一分钱折扣补差更稳。
    /// 分多次退同一行时，入购物车前必须按累计数量整体重建该行的退货拆行（见 AddReturnLinesToCart），
    /// 否则按来源键合并会沿用首行单价，分三次各退 1 件仍会并成 3×1.67 = 5.01。
    /// 无小票退货、开放价退货没有 Remaining 信息，原样返回。
    /// </summary>
    internal static IReadOnlyList<PendingReturnLine> ReconcileWithRemainingAmount(PendingReturnLine pending)
    {
        if (pending.RemainingReturnAmount is not { } remainingAmount ||
            remainingAmount <= 0m ||
            pending.Quantity <= 0m ||
            pending.UnitPrice <= 0m)
        {
            return [pending];
        }

        var inCartQuantity = Math.Max(0m, pending.InCartReturnQuantity);
        var cumulativeQuantity = inCartQuantity + pending.Quantity;
        var targetAmount = ComputeReturnTargetAmount(
            pending.UnitPrice,
            cumulativeQuantity,
            pending.RemainingReturnQuantity,
            remainingAmount);

        // 没有已入车的退货、且本次金额本就对得上（含可整除）：保持原样，不做无谓拆行，行为与旧版一致。
        if (inCartQuantity == 0m && targetAmount == RoundCurrency(pending.Quantity * pending.UnitPrice))
        {
            return [pending];
        }

        return BuildReturnSegments(pending, cumulativeQuantity, targetAmount);
    }

    /// <summary>
    /// 给定累计退货数量，算出该原单行在购物车里应有的退货总额：
    /// 一次退完剩余数量 → 剩余金额；否则取「单价乘回累计数量」与剩余金额的较小值（不超过剩余）。
    /// </summary>
    internal static decimal ComputeReturnTargetAmount(
        decimal unitPrice,
        decimal cumulativeQuantity,
        decimal? remainingQuantity,
        decimal remainingAmount)
    {
        var grossAmount = RoundCurrency(cumulativeQuantity * unitPrice);
        var returnsEverythingLeft = remainingQuantity is { } quantityLeft && cumulativeQuantity >= quantityLeft;
        return returnsEverythingLeft ? remainingAmount : Math.Min(grossAmount, remainingAmount);
    }

    /// <summary>
    /// 把 totalQuantity 件按「分」均摊到目标金额 targetAmount，最多拆成两段：
    /// 「余数件 ×（基础+1 分）」+「其余件 × 基础分」，两段总额精确等于 targetAmount。
    /// 第一段沿用原来源键，第二段加 #remainder 后缀，避免购物车按来源键把两段合并回去。
    /// </summary>
    internal static IReadOnlyList<PendingReturnLine> BuildReturnSegments(
        PendingReturnLine pending,
        decimal totalQuantity,
        decimal targetAmount)
    {
        // 购物车数量必须是正整数、金额必须为正；非整数（不应出现）或金额非正时不拆，交给服务端校验。
        if (totalQuantity <= 0m ||
            totalQuantity != decimal.Truncate(totalQuantity) ||
            targetAmount <= 0m)
        {
            return [pending with { Quantity = totalQuantity }];
        }

        var quantity = decimal.ToInt64(totalQuantity);
        var targetCents = decimal.ToInt64(RoundCurrency(targetAmount) * 100m);
        var baseCents = targetCents / quantity;
        if (baseCents <= 0)
        {
            // 目标金额不足每件 1 分：无法用 2 位小数的单价表达，保持原样，不在这里编造金额。
            return [pending with { Quantity = totalQuantity }];
        }

        var extraCentUnits = targetCents % quantity;
        var segments = new List<PendingReturnLine>(2);
        if (extraCentUnits > 0)
        {
            segments.Add(pending with { Quantity = extraCentUnits, UnitPrice = (baseCents + 1) / 100m });
        }

        var baseUnits = quantity - extraCentUnits;
        if (baseUnits > 0)
        {
            // 第一段沿用原来源键；第二段加后缀，防止购物车按来源键把两行合并回去。
            segments.Add(pending with
            {
                Quantity = baseUnits,
                UnitPrice = baseCents / 100m,
                ReturnSourceKey = segments.Count == 0
                    ? pending.ReturnSourceKey
                    : pending.ReturnSourceKey + RoundingRemainderKeySuffix
            });
        }

        return segments;
    }

    private static decimal RoundCurrency(decimal amount) =>
        decimal.Round(amount, 2, MidpointRounding.AwayFromZero);

    /// <summary>订单解析结果：要么得到唯一订单（或没找到），要么 8 位短码命中多条订单（Candidates 非空）。</summary>
    private readonly record struct OrderResolution(Guid? OrderGuid, IReadOnlyList<ReceiptReturnOrderCandidate>? Candidates = null)
    {
        public bool IsAmbiguous => Candidates is { Count: > 1 };
    }

    private async Task<OrderResolution> ResolveRemoteOrderGuidAsync(
        PosSessionState session,
        string query,
        CancellationToken cancellationToken)
    {
        if (TryParseOrderGuid(query, out var orderGuid))
        {
            return new OrderResolution(orderGuid);
        }

        if (remoteOrderHistoryService is null)
        {
            return new OrderResolution(null);
        }

        // 中文注释：小票条码是订单 GUID 末 8 位。POS API 的关键字搜索本来就对 OrderGuid 做子串匹配且限定本店，
        // 所以这里不改 API，只多取一批候选，在客户端按「GUID 末 8 位严格相等」过滤——
        // 只认订单号，不让 8 位十六进制的商品条码/货号误命中订单。
        if (ReceiptOrderShortCode.TryNormalize(query, out var shortCode))
        {
            var candidates = await remoteOrderHistoryService.QueryAsync(
                new RemoteOrderHistoryQuery(
                    session.StoreCode,
                    SoldFrom: null,
                    SoldTo: null,
                    DeviceCode: null,
                    Keyword: shortCode,
                    Take: ShortCodeCandidateTake),
                cancellationToken);
            var matched = candidates.Orders
                .Where(order => ReceiptOrderShortCode.Matches(order.OrderGuid, shortCode))
                .DistinctBy(order => order.OrderGuid)
                .ToList();
            if (matched.Count == 1)
            {
                return new OrderResolution(matched[0].OrderGuid);
            }

            if (matched.Count > 1)
            {
                // 末 8 位撞车极少见，但一旦撞了绝不能猜——退错订单会退错钱；列出候选单让收银员对照小票点选。
                return new OrderResolution(null, SortCandidates(matched.Select(order => new ReceiptReturnOrderCandidate(
                    order.OrderGuid,
                    order.StoreCode,
                    order.DeviceCode,
                    order.CashierName,
                    order.SoldAt,
                    order.ActualAmount))));
            }

            // 0 条命中：落回下面原有的关键字路径，行为与改动前一致。
        }

        var result = await remoteOrderHistoryService.QueryAsync(
            new RemoteOrderHistoryQuery(
                session.StoreCode,
                SoldFrom: null,
                SoldTo: null,
                DeviceCode: null,
                Keyword: query,
                Take: 1),
            cancellationToken);
        return new OrderResolution(result.Orders.FirstOrDefault()?.OrderGuid);
    }

    private ReceiptReturnLookupResult CreateAmbiguousShortCodeResult(IReadOnlyList<ReceiptReturnOrderCandidate> candidates)
    {
        return new ReceiptReturnLookupResult(
            null,
            false,
            false,
            T("returns.status.orderAmbiguous", "Several orders share this number. Pick the one that matches the date and amount on the receipt."),
            candidates);
    }

    // 中文注释：最近的订单排前面——拿小票来退货的通常是近期订单。
    private static IReadOnlyList<ReceiptReturnOrderCandidate> SortCandidates(IEnumerable<ReceiptReturnOrderCandidate> candidates) =>
        candidates.OrderByDescending(candidate => candidate.SoldAt).ToList();

    private async Task<ReceiptReturnLookupResult> LookupLocalOrderAsync(
        PosSessionState session,
        string query,
        CancellationToken cancellationToken)
    {
        LocalOrder? order = null;
        if (TryParseOrderGuid(query, out var orderGuid))
        {
            order = await localOrderRepository.GetOrderAsync(orderGuid, cancellationToken);
        }

        if (order is null && ReceiptOrderShortCode.TryNormalize(query, out var shortCode))
        {
            // 中文注释：本地 LocalOrderRepository 的关键字也是 LIKE 子串匹配；与线上同样取一批候选后按末 8 位严格过滤。
            // 优先本店；本店没有才看其它店（与下面原路径「本店优先、否则取第一条」的取舍一致）。
            var candidates = (await receiptQueryService.GetRecentOrdersAsync(
                    new LocalOrderHistoryQuery(
                        DeviceCode: null,
                        Keyword: shortCode),
                    ShortCodeCandidateTake,
                    cancellationToken))
                .Where(summary => ReceiptOrderShortCode.Matches(summary.OrderGuid, shortCode))
                .ToList();
            // 本机订单库永久保留：超过 1 年的原单不进候选；只剩它们时明确告诉收银员超期，而不是「找不到」。
            var tooOldCandidates = candidates.Where(summary => IsTooOldForReturn(summary.SoldAt)).ToList();
            candidates = candidates.Where(summary => !IsTooOldForReturn(summary.SoldAt)).ToList();
            if (candidates.Count == 0 && tooOldCandidates.Count > 0)
            {
                return CreateTooOldForReturnResult(tooOldCandidates.Max(summary => summary.SoldAt));
            }

            var sameStore = candidates
                .Where(summary => string.Equals(summary.StoreCode, session.StoreCode, StringComparison.OrdinalIgnoreCase))
                .ToList();
            var pool = sameStore.Count > 0 ? sameStore : candidates;
            if (pool.Count > 1)
            {
                return CreateAmbiguousShortCodeResult(SortCandidates(pool.Select(summary => new ReceiptReturnOrderCandidate(
                    summary.OrderGuid,
                    summary.StoreCode,
                    summary.DeviceCode,
                    summary.CashierName,
                    summary.SoldAt,
                    summary.ActualAmount))));
            }

            if (pool.Count == 1)
            {
                order = await localOrderRepository.GetOrderAsync(pool[0].OrderGuid, cancellationToken);
            }
        }

        if (order is null)
        {
            // 按商品条码等关键字找「最近一张含它的原单」：只在可退期限（近 1 年）内找。
            var summaries = await receiptQueryService.GetRecentOrdersAsync(
                new LocalOrderHistoryQuery(
                    SoldFrom: EarliestReturnableStart(),
                    DeviceCode: null,
                    Keyword: query),
                1,
                cancellationToken);
            var summary = summaries.FirstOrDefault(summary => string.Equals(summary.StoreCode, session.StoreCode, StringComparison.OrdinalIgnoreCase))
                ?? summaries.FirstOrDefault();
            if (summary is not null)
            {
                order = await localOrderRepository.GetOrderAsync(summary.OrderGuid, cancellationToken);
            }
        }

        if (order is null)
        {
            return new ReceiptReturnLookupResult(null, false, false, T("returns.status.orderNotFound", "Order was not found."));
        }

        // 按完整订单号直接拿到的本机原单也要过「最早 1 年」这一关：离线查单、联网查不到退回本机两条路都经过这里。
        if (IsTooOldForReturn(order.SoldAt))
        {
            return CreateTooOldForReturnResult(order.SoldAt);
        }

        // 本地降级拿不到服务端的任何退货记录：把本机保存的全部退货单（含已同步的）都算上；
        // 其它设备的退货仍然看不到，所以同时禁止原路退卡（见 DisableCardRefunds）。
        var (mergedOrder, _) = await MergeLocalReturnsOrFailClosedAsync(
            MapLocal(order),
            includeSynced: true,
            cancellationToken);
        var localOrder = DisableCardRefunds(mergedOrder);
        return new ReceiptReturnLookupResult(
            localOrder,
            false,
            true,
            T("returns.status.loadedLocalStale", "Loaded local order; return records may be stale.") +
                CardRefundDisabledNotice(localOrder));
    }

    private async Task<(ReceiptReturnOrder Order, bool Merged)> MergeLocalReturnsOrFailClosedAsync(
        ReceiptReturnOrder order,
        bool includeSynced,
        CancellationToken cancellationToken)
    {
        try
        {
            return (await MergeLocalReturnsAsync(order, includeSynced, cancellationToken), true);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 读不到本机退货单就无法保证额度准确：保留已有数据，但按过期处理并禁止原路退卡。
            ConsoleLog.WriteWarning(
                "ReceiptReturns",
                $"merge local returns failed order={order.OrderGuid:D} includeSynced={includeSynced} error={ex.GetType().Name}",
                new ApplicationLogContext(),
                ex);
            return (DisableCardRefunds(order), false);
        }
    }

    private async Task<ReceiptReturnOrder> MergeLocalReturnsAsync(
        ReceiptReturnOrder order,
        bool includeSynced,
        CancellationToken cancellationToken)
    {
        var localReturnOrders = await localOrderRepository.GetReturnOrdersForOriginalAsync(
            order.OrderGuid,
            unsyncedOnly: !includeSynced,
            cancellationToken);
        // 服务端已经有记录的退货单（例如上传成功但本机状态还没回写）以服务端为准，避免重复计数。
        var knownReturnOrderGuids = order.ReturnRecords
            .Where(record => record.ReturnOrderGuid is not null)
            .Select(record => record.ReturnOrderGuid!.Value)
            .ToHashSet();
        var extraReturnOrders = localReturnOrders
            .Where(returnOrder => returnOrder.OrderGuid != order.OrderGuid &&
                !knownReturnOrderGuids.Contains(returnOrder.OrderGuid))
            .ToList();
        if (extraReturnOrders.Count == 0)
        {
            return order;
        }

        var extraRecords = extraReturnOrders
            .SelectMany(returnOrder => returnOrder.Lines
                .Where(line => line.Kind == OrderLineKind.Return && line.OriginalOrderGuid == order.OrderGuid)
                .Select(line => new OrderReturnRecordDto(
                    line.OrderLineGuid,
                    returnOrder.OrderGuid,
                    line.OriginalOrderGuid,
                    line.OriginalOrderDetailGuid,
                    line.ProductCode,
                    line.ReferenceCode,
                    Math.Abs(line.Quantity),
                    Math.Abs(line.ActualAmount),
                    returnOrder.CashierId,
                    returnOrder.SoldAt)))
            .ToList();
        var extraQuantityByLine = extraRecords
            .Where(record => record.OriginalOrderDetailGuid is not null)
            .GroupBy(record => record.OriginalOrderDetailGuid!.Value)
            .ToDictionary(group => group.Key, group => group.Sum(record => record.ReturnQuantity));
        var extraAmountByLine = extraRecords
            .Where(record => record.OriginalOrderDetailGuid is not null)
            .GroupBy(record => record.OriginalOrderDetailGuid!.Value)
            .ToDictionary(group => group.Key, group => group.Sum(record => record.ReturnAmount));
        var lines = order.Lines
            .Select(line => extraQuantityByLine.TryGetValue(line.OrderLineGuid, out var extraQuantity)
                ? line with
                {
                    ReturnedQuantity = line.ReturnedQuantity + extraQuantity,
                    ReturnedAmount = line.ReturnedAmount + extraAmountByLine.GetValueOrDefault(line.OrderLineGuid)
                }
                : line)
            .ToList();
        ConsoleLog.Write(
            "ReceiptReturns",
            $"merged local returns order={order.OrderGuid:D} localReturnOrders={extraReturnOrders.Count} " +
            $"records={extraRecords.Count} includeSynced={includeSynced}");
        return order with
        {
            Lines = lines,
            ReturnRecords = order.ReturnRecords.Concat(extraRecords).ToList(),
            PaymentCapacities = ApplyLocalCardRefunds(order.PaymentCapacities, extraReturnOrders)
        };
    }

    // 把本机尚未被服务端记录的原路退卡金额从对应卡付款的可退额度里扣掉。
    // 匹配口径与服务端校验一致：退款引用里的 original 部分对上原卡付款；对不上时只有单一卡付款才能归属，
    // 否则保守地视为全部卡付款都已被占满。
    private static IReadOnlyList<OrderReturnPaymentCapacityDto> ApplyLocalCardRefunds(
        IReadOnlyList<OrderReturnPaymentCapacityDto> capacities,
        IReadOnlyList<LocalOrder> returnOrders)
    {
        var result = capacities.ToList();
        var cardIndexes = result
            .Select((capacity, index) => (capacity, index))
            .Where(item => item.capacity.Method == PaymentMethodKind.Card)
            .Select(item => item.index)
            .ToList();
        if (cardIndexes.Count == 0)
        {
            return capacities;
        }

        foreach (var payment in returnOrders
            .SelectMany(returnOrder => returnOrder.Payments)
            .Where(payment => payment.Method == PaymentMethodKind.Card && payment.Amount < 0m))
        {
            var amount = Math.Abs(payment.Amount);
            var original = CardRefundReference.TryGetOriginalReference(payment.Reference, out var originalReference)
                ? NormalizeReference(originalReference)
                : null;
            var matched = original is null
                ? []
                : cardIndexes.Where(index => MatchesOriginalCardReference(result[index], original)).ToList();
            if (matched.Count == 0 && cardIndexes.Count > 1)
            {
                // 无法确定退的是哪一笔卡付款：全部占满，宁可拒绝也不放行。
                foreach (var index in cardIndexes)
                {
                    result[index] = result[index] with { RefundedAmount = result[index].OriginalAmount, RemainingAmount = 0m };
                }

                continue;
            }

            var target = matched.Count > 0 ? matched[0] : cardIndexes[0];
            var capacity = result[target];
            result[target] = capacity with
            {
                RefundedAmount = Math.Min(capacity.OriginalAmount, capacity.RefundedAmount + amount),
                RemainingAmount = Math.Max(0m, capacity.RemainingAmount - amount)
            };
        }

        return result;
    }

    private static bool MatchesOriginalCardReference(OrderReturnPaymentCapacityDto capacity, string original)
    {
        if (string.Equals(NormalizeReference(capacity.Reference), original, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        // 收银台为 Linkly 退款可能把原引用换成 ANZCLOUD:{TxnRef}:{RFN} 形式（与 PaymentViewModel 的拼法一致）。
        foreach (var transaction in capacity.CardTransactions ?? [])
        {
            var refundReference = NormalizeReference(transaction.RefundReference);
            if (refundReference is null)
            {
                continue;
            }

            var txnRef = NormalizeReference(transaction.TxnRef) ?? TryGetLinklyTxnRef(capacity.Reference) ?? "RFN";
            if (string.Equals($"ANZCLOUD:{txnRef}:{refundReference}", original, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(refundReference, original, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static string? TryGetLinklyTxnRef(string? reference)
    {
        var parts = reference?.Trim().Split(':', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries) ?? [];
        return parts.Length >= 2 &&
            (string.Equals(parts[0], "ANZCLOUD", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(parts[0], LinklyBackendPaymentReference.Prefix, StringComparison.OrdinalIgnoreCase))
                ? parts[1]
                : null;
    }

    private static string? NormalizeReference(string? reference)
    {
        return string.IsNullOrWhiteSpace(reference) ? null : reference.Trim();
    }

    // 退货记录可能过期（本地降级、读不到本机退货单）时，原路退卡额度一律清零：
    // 其它设备的退货、服务端已记录的退货此时都不可见，继续退卡会在同步窗口里重复退款。
    private static ReceiptReturnOrder DisableCardRefunds(ReceiptReturnOrder order)
    {
        if (!order.PaymentCapacities.Any(capacity => capacity.Method == PaymentMethodKind.Card && capacity.RemainingAmount > 0m))
        {
            return order;
        }

        return order with
        {
            PaymentCapacities = order.PaymentCapacities
                .Select(capacity => capacity.Method == PaymentMethodKind.Card
                    ? capacity with { RefundedAmount = capacity.OriginalAmount, RemainingAmount = 0m }
                    : capacity)
                .ToList()
        };
    }

    private string CardRefundDisabledNotice(ReceiptReturnOrder? order)
    {
        return order is not null &&
            order.PaymentCapacities.Any(capacity => capacity.Method == PaymentMethodKind.Card && capacity.OriginalAmount > 0m)
                ? " " + T("returns.status.cardRefundDisabledStale", "Refund to the original card is disabled until the order's return records can be loaded online.")
                : string.Empty;
    }

    // 服务端按订单查询时间窗口拒绝的错误码（POS API #1119）；这些是确定的业务结论，不能退回本机订单库重试。
    private static bool IsOrderWindowRejection(CatalogApiException ex) =>
        ex.ErrorCode is OrderQueryWindowRules.ErrorTooOldForReturn
            or OrderQueryWindowRules.ErrorTooOld
            or OrderQueryWindowRules.ErrorRangeTooLong
            or OrderQueryWindowRules.ErrorRangeInvalid;

    /// <summary>可退货的最早日期：本机今天往前推 1 年的同一天（收银机时区即门店时区；与 POS API 同一套规则）。</summary>
    private DateTime EarliestReturnableDate() =>
        OrderQueryWindowRules.EarliestDate(_timeProvider.GetLocalNow().Date, OrderQueryWindowRules.DefaultEarliestMonths);

    private DateTimeOffset EarliestReturnableStart()
    {
        var earliest = EarliestReturnableDate();
        return new DateTimeOffset(earliest, _timeProvider.LocalTimeZone.GetUtcOffset(earliest));
    }

    private bool IsTooOldForReturn(DateTimeOffset soldAt) =>
        TimeZoneInfo.ConvertTime(soldAt, _timeProvider.LocalTimeZone).Date < EarliestReturnableDate();

    private ReceiptReturnLookupResult CreateTooOldForReturnResult(DateTimeOffset soldAt) =>
        new(
            null,
            false,
            false,
            Format(
                "returns.status.orderTooOld",
                "This order was sold on {0}, more than one year ago, and can no longer be returned against.",
                TimeZoneInfo.ConvertTime(soldAt, _timeProvider.LocalTimeZone).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)));

    private string T(string key, string fallback)
    {
        return localization?.T(key) ?? fallback;
    }

    private string Format(string key, string fallback, params object[] args)
    {
        return string.Format(
            localization?.CurrentCulture ?? CultureInfo.CurrentCulture,
            localization?.T(key) ?? fallback,
            args);
    }

    private static ReceiptReturnOrder MapRemote(OrderReturnContextDto context)
    {
        var returnedByLine = context.ReturnRecords
            .Where(record => record.OriginalOrderDetailGuid is not null)
            .GroupBy(record => record.OriginalOrderDetailGuid!.Value)
            .ToDictionary(group => group.Key, group => group.Sum(record => record.ReturnQuantity));
        var returnedAmountByLine = context.ReturnRecords
            .Where(record => record.OriginalOrderDetailGuid is not null)
            .GroupBy(record => record.OriginalOrderDetailGuid!.Value)
            .ToDictionary(group => group.Key, group => group.Sum(record => Math.Abs(record.ReturnAmount)));

        return new ReceiptReturnOrder(
            context.Order.OrderGuid,
            context.Order.StoreCode,
            context.Order.DeviceCode,
            context.Order.CashierName,
            context.Order.SoldAt,
            context.Order.ActualAmount,
            context.Order.Lines.Select(line => new ReceiptReturnOrderLine(
                line.OrderLineGuid,
                line.ProductCode,
                line.ReferenceCode,
                line.DisplayName,
                line.LookupCode,
                line.ItemNumber,
                line.Quantity,
                line.UnitPrice,
                line.ActualAmount,
                returnedByLine.TryGetValue(line.OrderLineGuid, out var returnedQuantity) ? returnedQuantity : 0m,
                returnedAmountByLine.TryGetValue(line.OrderLineGuid, out var returnedAmount) ? returnedAmount : 0m)).ToList(),
            context.ReturnRecords,
            context.PaymentCapacities ?? []);
    }

    private static ReceiptReturnOrder MapLocal(LocalOrder order)
    {
        return new ReceiptReturnOrder(
            order.OrderGuid,
            order.StoreCode,
            order.DeviceCode,
            order.CashierName,
            order.SoldAt,
            order.ActualAmount,
            order.Lines.Select(line => new ReceiptReturnOrderLine(
                line.OrderLineGuid,
                line.ProductCode,
                line.ReferenceCode,
                line.DisplayName,
                line.LookupCode,
                line.ItemNumber,
                line.Quantity,
                line.UnitPrice,
                line.ActualAmount,
                0m)).ToList(),
            [],
            BuildPaymentCapacities(order));
    }

    private static IReadOnlyList<OrderReturnPaymentCapacityDto> BuildPaymentCapacities(LocalOrder order)
    {
        return order.Payments
            .Where(payment => payment.Amount > 0m)
            .GroupBy(payment => new
            {
                payment.Method,
                payment.Reference
            })
            .Select(group => new OrderReturnPaymentCapacityDto(
                group.Key.Method,
                group.Sum(payment => payment.Amount),
                0m,
                group.Sum(payment => payment.Amount),
                group.Key.Reference,
                group.Key.Method == PaymentMethodKind.Card
                    ? group.SelectMany(payment => payment.CardTransactions ?? []).ToList()
                    : null,
                OriginalOrderGuid: order.OrderGuid))
            .ToList();
    }

    private static void LogReturnPaymentCapacities(
        string prefix,
        IReadOnlyList<OrderReturnPaymentCapacityDto> capacities)
    {
        foreach (var capacity in capacities.Where(capacity => capacity.Method == PaymentMethodKind.Card))
        {
            var refundReferences = string.Join(
                ',',
                (capacity.CardTransactions ?? [])
                    .Select(transaction => transaction.RefundReference)
                    .Where(reference => !string.IsNullOrWhiteSpace(reference))
                    .Select(reference => reference!.Trim())
                    .Distinct(StringComparer.OrdinalIgnoreCase));
            ConsoleLog.Write(
                "CardRefund",
                $"{prefix} method={capacity.Method} originalOrder={capacity.OriginalOrderGuid?.ToString() ?? "<null>"} " +
                $"remaining={capacity.RemainingAmount:0.00} reference={LogValue(capacity.Reference)} " +
                $"cardTxCount={capacity.CardTransactions?.Count ?? 0} refundReferences={LogValue(refundReferences)}");
        }
    }

    private static void LogLookupCompleted(
        ReceiptReturnLookupResult result,
        string queryType,
        int queryLength,
        long elapsedMilliseconds)
    {
        ConsoleLog.Write(
            "ReceiptReturns",
            $"lookup completed queryType={queryType} queryLength={queryLength} " +
            $"source={(result.IsRemote ? "remote" : "local")} found={result.Order is not null} " +
            $"stale={result.ReturnRecordsMayBeStale} elapsedMs={elapsedMilliseconds}");
    }

    private static string LogValue(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ? "<null>" : value.Trim();
    }

    private static string NormalizeQuery(string? query)
    {
        return query?.Trim() ?? string.Empty;
    }

    private static bool TryParseOrderGuid(string query, out Guid orderGuid)
    {
        return Guid.TryParse(query, out orderGuid);
    }
}
