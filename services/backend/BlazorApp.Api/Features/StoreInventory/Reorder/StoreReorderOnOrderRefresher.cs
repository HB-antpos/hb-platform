using System.Diagnostics;
using BlazorApp.Api.Features.StoreOrders.OrderPlacement.Application.Ports;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 一个商品现在的库存里，订货推荐要存的那几样（订货单位：套装是套）。
/// 整店重算和当场刷新都从这里拿：两边读的是同一个入口，算出来的库存才是同一个数。
/// </summary>
/// <param name="Quantity">当前库存；空 = 无库存数据，不给建议量。</param>
/// <param name="Source">见 <see cref="StoreStockSources"/>；0 = 无库存数据。</param>
/// <param name="Confidence">预测数的可信度；不是预测数时为空。</param>
/// <param name="LastCountedAt">最近一次盘点的时间；没盘过为空。</param>
/// <param name="ChildCount">套装有几个子项；普通商品是 0。</param>
/// <param name="OutOfStockChildCount">套装里现在没货的子项有几个。</param>
internal sealed record ReorderStock(
    decimal? Quantity, int Source, int? Confidence, DateTime? LastCountedAt, int ChildCount, int OutOfStockChildCount)
{
    /// <param name="product">商品主档里的这个商品（套装带着子项）。</param>
    /// <param name="rows">这个商品在这家店的库存行；没有库存数据时为空。</param>
    public static ReorderStock Read(StockProduct product, IEnumerable<StoreStock> rows)
    {
        // 当前库存和来源只从库存的读取入口拿：套装是各子项合计折成套，来源取子项里最不可信的那种。
        var stock = StockFigures.BuildItem(product, rows, null);
        var hasStock = stock.Source != StoreInventoryCodes.NoStock;
        return new ReorderStock(
            hasStock ? (product.IsSet ? stock.SetQuantity : stock.Quantity) ?? 0m : null,
            StoreInventoryCodes.SourceValue(stock.Source) ?? 0,
            StoreReorderCodes.ConfidenceValue(stock.Confidence),
            stock.LastCountedAt,
            product.Children.Count,
            stock.OutOfStockChildCount);
    }
}

/// <summary>
/// 订货推荐的当场刷新（方案 3.9）：标了「已下单」、取消了、分店提交了仓库订单之后，
/// 把这几个商品已经在清单上的那几行按现在的情况重算，不用等明天整店重算。
/// 和整店重算是同一个口径、同一个顺序：先结「已下单」的到货，再现读已订未到，最后现读库存。
/// 三样要一起现读，同一批货才不会算两次或者两头都漏：
/// - 早上到的货点了入库，单据已经不算在路上；库存还用清晨存下的数，这批货就凭空没了，建议量会多出一整批。
/// - 「已下单」的货到了、入了库，不先结掉它，这批货就既在库存里、又还算已订未到。
/// 预计日均、覆盖天数、最小订货量沿用清晨那次算的：销量一天只算一次。
/// 只改已经在清单上的行；清晨不缺、现在缺了的（比如刚盘点盘少了）等明天整店重算。
/// 要在拿着这家店的订货锁的事务里调。
/// </summary>
internal sealed class StoreReorderOnOrderRefresher(ISqlSugarClient db)
{
    private readonly StoreInventoryReader _reader = new(db);
    private readonly StoreReorderOnOrderReader _onOrder = new(db);

    /// <summary>
    /// today 是已订未到按哪一天算（单据超过 60 天、「已下单」过了 30 天的不算），utcNow 是结「已下单」时记下的时刻。
    /// </summary>
    /// <returns>清单上这次改了、或者不再列出来的行数；和清晨算的一样、没写的不算。</returns>
    public async Task<int> RefreshAsync(
        StoreStockSetting setting, DateTime today, DateTime utcNow, IReadOnlyCollection<string> productCodes)
    {
        var storeCode = setting.StoreCode;
        var codes = StoreInventoryReader.DistinctCodes(productCodes);
        if (codes.Count == 0)
        {
            return 0;
        }
        // 先结「已下单」：货到了的那几笔不再算在路上，它们已经在下面现读的库存里了。
        await new StoreReorderPlacedOrderSettler(db).SettleAsync(storeCode, today, utcNow);
        var products = await _reader.LoadProductsAsync(codes);
        // 单据先读、库存后读，和整店重算一个顺序：这中间再有人点入库，顶多这批货算重一次（少订一点，
        // 明天整店重算就对了），不会两头落空。
        var onOrder = await _onOrder.LoadAsync(
            storeCode, today, setting.EnabledDate.Date, await _reader.LoadDocumentsAsync(storeCode), products, codes);
        var stocks = (await _reader.LoadStocksAsync(storeCode, codes))
            .Where(row => row.IsActive)
            .ToLookup(row => row.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase);

        var changed = 0;
        foreach (var chunk in codes.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var part = chunk.ToList();
            var rows = await db.Queryable<StoreReorderSuggestion>()
                .Where(row => row.StoreCode == storeCode && part.Contains(row.ProductCode))
                .ToListAsync();
            foreach (var row in rows)
            {
                // 主档里已经找不到的商品读不出库存：这一行不动，留给明天整店重算去清。
                if (products.GetValueOrDefault(row.ProductCode.Trim()) is { } product
                    && await RefreshRowAsync(
                        row, ReorderStock.Read(product, stocks[row.ProductCode.Trim()]), onOrder.GetValueOrDefault(row.ProductCode.Trim()) ?? OnOrder.None))
                {
                    changed++;
                }
            }
            // 在等货的商品已经算「本店有」，别店好卖里不再列。
            var ordered = part.Where(onOrder.ContainsKey).ToList();
            if (ordered.Count > 0)
            {
                await db.Deleteable<StoreReorderOpportunity>()
                    .Where(row => row.StoreCode == storeCode && ordered.Contains(row.ProductCode))
                    .ExecuteCommandAsync();
            }
        }
        return changed;
    }

    /// <returns>这一行写没写：改了、或者不再列出来是 true；和原来一样、没写是 false。</returns>
    private async Task<bool> RefreshRowAsync(StoreReorderSuggestion row, ReorderStock stock, OnOrder pending)
    {
        var decision = StoreReorderRules.Decide(
            stock.Quantity, row.ForecastDailySales, row.CoverDays, row.LeadSafetyDays, pending.Quantity, row.MinOrderQuantity);
        // 和整店重算一样不再列出来的两种：库存自己就够卖到目标天数了（货到了、盘点盘多了）；
        // 没有库存数据、近 28 天也没卖过（入库被撤销之后）。
        if (decision == null || (stock.Quantity == null && row.Sales28Days <= 0))
        {
            await db.Deleteable<StoreReorderSuggestion>()
                .Where(item => item.StoreCode == row.StoreCode && item.ProductCode == row.ProductCode)
                .ExecuteCommandAsync();
            return true;
        }
        var before = Snapshot(row);
        row.StockQuantity = stock.Quantity.HasValue ? Math.Round(stock.Quantity.Value, 2, MidpointRounding.AwayFromZero) : null;
        row.StockSource = stock.Source;
        row.StockConfidence = stock.Confidence;
        row.LastCountedAt = stock.LastCountedAt;
        row.ChildCount = stock.ChildCount;
        row.OutOfStockChildCount = stock.OutOfStockChildCount;
        row.DaysOfCover = decision.DaysOfCover;
        row.OnOrderQuantity = pending.Quantity;
        row.OnOrderDate = pending.Quantity > 0 ? pending.Since : null;
        row.Status = decision.Status;
        row.SuggestedQuantity = decision.SuggestedQuantity;
        // 一张单常常有几百行，其中多数和清晨算的一样：没变的不写。
        if (Snapshot(row) == before)
        {
            return false;
        }
        await db.Updateable(row)
            .UpdateColumns(item => new
            {
                item.StockQuantity,
                item.StockSource,
                item.StockConfidence,
                item.LastCountedAt,
                item.ChildCount,
                item.OutOfStockChildCount,
                item.DaysOfCover,
                item.OnOrderQuantity,
                item.OnOrderDate,
                item.Status,
                item.SuggestedQuantity,
            })
            .ExecuteCommandAsync();
        return true;
    }

    /// <summary>这一行里会被刷新改到的那几样，用来看这次有没有变。</summary>
    private static (decimal?, int, int?, DateTime?, int, int, decimal?, decimal, DateTime?, int, int) Snapshot(StoreReorderSuggestion row) =>
        (row.StockQuantity, row.StockSource, row.StockConfidence, row.LastCountedAt, row.ChildCount, row.OutOfStockChildCount,
            row.DaysOfCover, row.OnOrderQuantity, row.OnOrderDate, row.Status, row.SuggestedQuantity);
}

/// <summary>
/// 分店提交了仓库订单之后（Web 和员工 App 的购物车提交、PDA 提交），把订货推荐里这张单上的商品当场刷新：
/// 它们从这一刻起算已订未到，页面上马上不再催。不这样做的话要等第二天清晨整店重算才减，
/// 当天照着推荐再加一遍、再提交一次，就是把同一批货订了两遍。
/// 总部在「仓库配货」里给分店生成的配货单也一样（<see cref="OrdersSubmittedAsync"/>，一次好几家店）：
/// 配货单一生成就是已提交的仓库订单，分店当天不该照着推荐把总部已经配的货再订一遍。
/// 订单这时已经提交成功，这一步是事后补的：
/// - 没启用库存（或库存还没算出来）的店没有订货推荐，只读一下开关就返回，不写任何东西。
/// - 出了任何错都只记日志、不往外抛：不能让已经成功的提交变成失败。没刷新上的，第二天清晨整店重算会补上，
///   页面上也可以手工「重新计算」。
/// - 提交的响应在等这一步，所以有时限：单张订单连等锁带刷新最多 <see cref="DefaultTimeLimit"/>，
///   一批配货单整批最多 <see cref="DefaultBatchTimeLimit"/>，到点就不刷了。
/// - 用了多久记在日志里（Information）：单张订单刷上了记一条，一批配货单刷新结束记一条，
///   上线后从它看这一步让响应多等了多久、离时限还有多远。没启用库存的店不记。
///   日志记在传进来的那个 logger 名下，三条路各不相同，查的时候按消息里的字搜，别按类别。
/// </summary>
/// <param name="db">提交订单用的那条连接：提交的事务结束之后，在它上面另开一个事务。</param>
/// <param name="timeProvider">结「已下单」时记下的时刻从这里取。</param>
/// <param name="logger">没刷新上的时候记一条警告；刷上了记一条用了多久。</param>
/// <param name="timeLimit">
/// 这一步最多用多久；不传时单张订单用 <see cref="DefaultTimeLimit"/>，一批配货单用 <see cref="DefaultBatchTimeLimit"/>。
/// </param>
/// <param name="lockWaitMs">整店重算正在写这家店时，最多等它多少毫秒。</param>
internal sealed class StoreReorderOrderSubmittedListener(
    ISqlSugarClient db,
    TimeProvider timeProvider,
    ILogger logger,
    TimeSpan? timeLimit = null,
    int lockWaitMs = StoreReorderOrderSubmittedListener.DefaultLockWaitMs)
    : IStoreOrderSubmittedListener
{
    /// <summary>等整店重算放锁的时间。比总时限短：等到了之后还要留出刷新的时间。</summary>
    internal const int DefaultLockWaitMs = 5_000;

    /// <summary>这一步的总时限。数据库被别的事挡住时，不让提交的响应跟着一直等（不设的话要等到命令超时）。</summary>
    internal static readonly TimeSpan DefaultTimeLimit = TimeSpan.FromSeconds(10);

    /// <summary>
    /// 一批配货单的总时限：整批一个数，不是每家店一个。按每家店各等一个时限算，三十家店能等上几分钟，
    /// 「生成配货单」的响应早就被反向代理掐断了（nginx 默认等 60 秒）。
    /// 正常情况用不到这么久：一家店的刷新是十来条查询加上清单里这几行的更新。被别的事挡住、或者一次配的店和商品特别多时，
    /// 到点就收手，刷到哪家算哪家，剩下的等第二天清晨整店重算。
    /// </summary>
    internal static readonly TimeSpan DefaultBatchTimeLimit = TimeSpan.FromSeconds(20);

    public async Task OrderSubmittedAsync(string? storeCode, string? orderGuid)
    {
        // 这条连接上通常还挂着请求的取消令牌：认证阶段的 ToListAsync(RequestAborted) 把它留在了 SqlSugar 上，
        // 之后不带令牌的语句也跟着它取消。不换掉的话，客户端没等到响应就断开（切后台、断网、超时），
        // 这里的刷新跟着取消：订单提交了，推荐却没减。所以这一步换成自己的限时令牌，做完再换回去：
        // 不跟着客户端断开取消，也不会让提交的响应无限等下去。
        var requestToken = db.Ado.CancellationToken;
        using var deadline = new CancellationTokenSource(timeLimit ?? DefaultTimeLimit);
        db.Ado.CancellationToken = deadline.Token;
        var elapsed = Stopwatch.StartNew();
        try
        {
            // 刷上了记一条：提交的响应在等这一步，上线后从这里看它多等了多久。
            // 没启用库存的店、没刷上的（另有警告）都不记这一条。Changed 是清单上改了或不再列出来的行数。
            if (await RefreshAsync(storeCode, orderGuid) is { } changed)
            {
                logger.LogInformation(
                    "仓库订单提交后订货推荐已刷新: Store={StoreCode}, Order={OrderGuid}, Changed={Changed}, ElapsedMs={ElapsedMs}",
                    storeCode, orderGuid, changed, elapsed.ElapsedMilliseconds);
            }
        }
        catch (Exception exception)
        {
            logger.LogWarning(
                exception, "仓库订单提交后订货推荐没刷新上，等下次整店重算: Store={StoreCode}, Order={OrderGuid}", storeCode, orderGuid);
        }
        finally
        {
            if (requestToken.HasValue)
            {
                db.Ado.CancellationToken = requestToken.Value;
            }
            else
            {
                db.Ado.RemoveCancellationToken();
            }
        }
    }

    /// <summary>
    /// 总部一次给几家店生成了配货单之后，逐店刷新。和单张订单的那一步同一个做法，不一样的只有两处：
    /// - 这几家店的库存开关一条查询读完。没启用库存（或库存还没算出来）的店到此为止，之后不读不写。
    /// - 时限是整批一个数：连读开关、等锁、逐店刷新都算在里面，到点就收手，剩下的店等第二天清晨整店重算。
    /// 一家店出了错只记一条警告，接着刷下一家。
    /// </summary>
    /// <param name="orders">这一批里每家店的那张配货单。</param>
    public async Task OrdersSubmittedAsync(IReadOnlyCollection<(string? StoreCode, string? OrderGuid)>? orders)
    {
        // 和单张订单一样：换成自己的限时令牌，不跟着客户端断开取消，做完把请求的令牌原样换回去。
        var requestToken = db.Ado.CancellationToken;
        using var deadline = new CancellationTokenSource(timeLimit ?? DefaultBatchTimeLimit);
        db.Ado.CancellationToken = deadline.Token;
        try
        {
            await RefreshBatchAsync(orders, deadline.Token);
        }
        catch (Exception exception)
        {
            logger.LogWarning(exception, "配货单生成后订货推荐没刷新上，等下次整店重算: Orders={OrderCount}", orders?.Count ?? 0);
        }
        finally
        {
            if (requestToken.HasValue)
            {
                db.Ado.CancellationToken = requestToken.Value;
            }
            else
            {
                db.Ado.RemoveCancellationToken();
            }
        }
    }

    /// <param name="orders">这一批里每家店的那张配货单。</param>
    /// <param name="deadline">整批的限时令牌：到点它会取消正在执行的语句（包括正在等锁的那一条）。</param>
    private async Task RefreshBatchAsync(IReadOnlyCollection<(string? StoreCode, string? OrderGuid)>? orders, CancellationToken deadline)
    {
        var elapsed = Stopwatch.StartNew();
        var submitted = (orders ?? [])
            .Where(order => !string.IsNullOrWhiteSpace(order.StoreCode) && !string.IsNullOrWhiteSpace(order.OrderGuid))
            .Select(order => (StoreCode: order.StoreCode!.Trim(), OrderGuid: order.OrderGuid!))
            .ToList();
        if (submitted.Count == 0)
        {
            return;
        }
        // 这几家店的库存开关一条查询读完。没启用的店到这里为止：整批只为它们读了这一条。
        var storeCodes = submitted.Select(order => order.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var settings = (await db.Queryable<StoreStockSetting>().Where(item => storeCodes.Contains(item.StoreCode)).ToListAsync())
            .Where(item => item is { IsEnabled: true, StockDate: not null })
            .GroupBy(item => item.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);
        var pending = submitted.Where(order => settings.ContainsKey(order.StoreCode)).ToList();
        if (pending.Count == 0)
        {
            return;
        }
        // 生成配货单的事务这时应该已经结束。万一还在别人的事务里，一家都不刷：不在里面再开事务、再拿锁。
        if (db.Ado.IsAnyTran())
        {
            logger.LogWarning("配货单生成后订货推荐没刷新：生成的事务还没结束: Stores={StoreCount}", pending.Count);
            return;
        }
        var refreshed = 0;
        var changed = 0;
        for (var index = 0; index < pending.Count; index++)
        {
            // 到时限了：收手，后面的店不再开始。Started 是已经轮到过的店数，其中没刷成的各自另有一条警告。
            if (deadline.IsCancellationRequested)
            {
                logger.LogWarning(
                    "配货单生成后订货推荐没刷完：到时限了，剩下的店等下次整店重算: Started={StartedCount}, Left={LeftCount}",
                    index, pending.Count - index);
                break;
            }
            var (storeCode, orderGuid) = pending[index];
            // 上一家店出错回滚时，连接上的限时令牌被摘掉了（见 RollbackAsync）：每家店开始前重新挂上，
            // 不然后面的店就不受时限管了。
            db.Ado.CancellationToken = deadline;
            try
            {
                if (await RefreshStoreAsync(settings[storeCode], orderGuid) is { } rows)
                {
                    refreshed++;
                    changed += rows;
                }
            }
            catch (Exception exception)
            {
                logger.LogWarning(
                    exception, "配货单生成后这家店的订货推荐没刷新上，等下次整店重算: Store={StoreCode}, Order={OrderGuid}", storeCode, orderGuid);
            }
        }
        // 这一批刷了多久、离时限还有多远，上线后从这一条看（正常刷完时没有别的日志）。
        // Orders 是这一批里启用了库存的店的配货单数（一家店一张），Refreshed 是其中刷成的，
        // Changed 是清单上改了或不再列出来的行数：每一行是一条单独的更新，用时主要看它。
        // 一家启用库存的店都没有时走不到这里，不记。
        logger.LogInformation(
            "配货单生成后订货推荐刷新结束: Orders={OrderCount}, Refreshed={RefreshedCount}, Changed={Changed}, ElapsedMs={ElapsedMs}",
            pending.Count, refreshed, changed, elapsed.ElapsedMilliseconds);
    }

    /// <returns>清单上改了几行；没刷（没启用库存、没等到锁等）为空。</returns>
    private async Task<int?> RefreshAsync(string? storeCode, string? orderGuid)
    {
        if (string.IsNullOrWhiteSpace(storeCode) || string.IsNullOrWhiteSpace(orderGuid))
        {
            return null;
        }
        var code = storeCode.Trim();
        // 没启用库存的店到这里为止：只读了这一条。库存还没算出来（刚启用）的店也还没有订货推荐。
        if (await db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == code)
            is not { IsEnabled: true, StockDate: not null } setting)
        {
            return null;
        }
        return await RefreshStoreAsync(setting, orderGuid);
    }

    /// <summary>一家已经启用库存、库存也算出来了的店：把这张单上的商品刷新一遍。</summary>
    /// <returns>清单上改了或不再列出来的行数；这家店没刷（单上没有商品、还在事务里、没等到锁、拿到锁后发现不该刷）为空。</returns>
    private async Task<int?> RefreshStoreAsync(StoreStockSetting setting, string orderGuid)
    {
        var storeCode = setting.StoreCode;
        var productCodes = StoreInventoryReader.DistinctCodes(await db.Queryable<WareHouseOrderDetails>()
            .Where(line => line.OrderGUID == orderGuid && !line.IsDeleted && line.ProductCode != null)
            .Select(line => line.ProductCode)
            .ToListAsync());
        if (productCodes.Count == 0)
        {
            return null;
        }
        // 提交订单的事务这时应该已经结束。万一还在别人的事务里，不能在里面再开事务、再拿一把锁：不刷了，等整店重算。
        if (db.Ado.IsAnyTran())
        {
            logger.LogWarning(
                "仓库订单提交（或配货单生成）后订货推荐没刷新：提交的事务还没结束: Store={StoreCode}, Order={OrderGuid}", storeCode, orderGuid);
            return null;
        }
        await db.Ado.BeginTranAsync();
        try
        {
            // 整店重算正在写这家店时等它写完：它读已订未到的时候这张单可能还没提交，轮到这里再补上。
            if (!await StoreReorderLock.TryAcquireAsync(db, storeCode, lockWaitMs))
            {
                await RollbackAsync();
                logger.LogWarning(
                    "仓库订单提交（或配货单生成）后订货推荐没刷新：这家店的订货推荐一直在重算，没等到: Store={StoreCode}, Order={OrderGuid}",
                    storeCode, orderGuid);
                return null;
            }
            // 读开关到拿到锁之间可能隔了一阵（等别人的锁；一批配货单里排在后面的店，最多隔到整批的时限）：
            // 这期间总部可能关了这家店的库存、改了启用日，库存也可能又往后算了一天。
            // 拿着锁重读一遍、以这时候的为准，和整店重算一样；关了、库存要重新算的不刷。
            if (await db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode)
                is not { IsEnabled: true, StockDate: { } stockDate } current)
            {
                await RollbackAsync();
                return null;
            }
            // 按库存算到的那一天算，和整店重算用的是同一天。
            var changed = await new StoreReorderOnOrderRefresher(db).RefreshAsync(
                current, stockDate.Date, timeProvider.GetUtcNow().UtcDateTime, productCodes);
            await db.Ado.CommitTranAsync();
            // 提交了才算刷成：提交失败的走下面回滚、往外抛。
            return changed;
        }
        catch
        {
            await RollbackAsync();
            throw;
        }
    }

    /// <summary>限时令牌这时可能已经触发：先摘掉再回滚。回滚跟着被取消的话，事务会留在这个请求的连接上。</summary>
    private async Task RollbackAsync()
    {
        db.Ado.RemoveCancellationToken();
        await db.Ado.RollbackTranAsync();
    }
}
