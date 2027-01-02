using System.Collections.Concurrent;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>订货推荐里会改数据的操作。分店范围内的写入都先拿这家店的订货锁，和每日重算排队。</summary>
public interface IStoreReorderCommandService
{
    /// <summary>
    /// 现在就把这家店重算一遍（页面上的「重新计算」）。每次都要读一遍全公司近 28 天的销量，所以有三道闸：
    /// 销量全量刷新在跑时不算；同一家店已有一次在算时不再开第二次；刚算过（不管成没成）要隔几分钟才能再点。
    /// </summary>
    Task<StoreInventoryResult<ReorderOverviewDto>> RefreshAsync(StoreReorderOperator op, string? storeCode, CancellationToken cancellationToken);

    /// <summary>澳洲供应商：标「已下单」，这些数量从今天起算已订未到，到货入库后自动冲掉，30 天没到自动失效。</summary>
    Task<StoreInventoryResult<ReorderPlacedOrderDto>> PlaceOrderAsync(StoreReorderOperator op, PlaceReorderRequest request);

    Task<StoreInventoryResult<ReorderPlacedOrderDto>> CancelPlacedOrderAsync(StoreReorderOperator op, string? placedOrderGuid);

    /// <summary>别店好卖：加入这次的订货清单。</summary>
    Task<StoreInventoryResult<ReorderOpportunityDto>> AddOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request);

    /// <summary>别店好卖：从订货清单里拿出来，回到推荐。</summary>
    Task<StoreInventoryResult<ReorderOpportunityDto>> RemoveOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request);

    /// <summary>别店好卖：本店点「不要」，之后 90 天（总部可改）不再推荐。</summary>
    Task<StoreInventoryResult<ReorderExclusionDto>> DismissOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request);

    /// <summary>总部：改一个供应商的订货参数（默认，或只对一家店）。下次重算起生效。</summary>
    Task<StoreInventoryResult<ReorderSettingDto>> SaveSettingAsync(StoreReorderOperator op, SaveReorderSettingRequest request);

    /// <summary>总部：改「别店好卖」的门槛。下次重算起生效。</summary>
    Task<StoreInventoryResult<ReorderThresholdsDto>> SaveThresholdsAsync(StoreReorderOperator op, SaveReorderThresholdsRequest request);

    /// <summary>总部：排除一个商品，所有分店都不再推荐。</summary>
    Task<StoreInventoryResult<ReorderExclusionDto>> AddExclusionAsync(StoreReorderOperator op, AddReorderExclusionRequest request);

    /// <summary>撤销排除或「不要」；下次重算后商品可能重新出现。</summary>
    Task<StoreInventoryResult<bool>> RevokeExclusionAsync(StoreReorderOperator op, string? exclusionGuid);

    /// <summary>总部：手工改一个商品的最小订货量，夜里重算不会改回去。</summary>
    Task<StoreInventoryResult<ReorderInnerDto>> SaveInnerAsync(
        StoreReorderOperator op, SaveReorderInnerRequest request, CancellationToken cancellationToken);
}

internal sealed class StoreReorderCommandService(
    SqlSugarContext context,
    StoreReorderQueryService queries,
    StoreReorderCalculator calculator,
    ProductOrderInnerService inners,
    StoreInventoryRefresher refresher,
    StoreReorderRefreshGate refreshGate,
    TimeProvider timeProvider
) : IStoreReorderCommandService
{
    /// <summary>手工「重新计算」两次之间至少隔这么久，不管上一次成没成，也不管上一次是任务跑的还是人点的。</summary>
    internal static readonly TimeSpan ManualRefreshCooldown = TimeSpan.FromMinutes(2);

    private const int MaxLines = 2000;
    private const int RowsPerWrite = 200;
    private const decimal MaxLineQuantity = 100_000m;
    private const int MaxNoteLength = 300;
    private const int MaxReasonLength = 200;
    private const int MaxParameterDays = 180;
    private const decimal MaxOrderAmount = 1_000_000m;
    private const int MaxThresholdStores = 500;
    private const decimal MaxThresholdSales = 100_000m;
    private const int MaxDismissDays = 3650;

    /// <summary>这么短的时间里同一个人给同一家供应商标了一模一样的一笔，当成重复提交。</summary>
    internal static readonly TimeSpan DuplicateOrderWindow = TimeSpan.FromMinutes(2);

    /// <summary>整店重算要读一家店近 28 天和去年同期的销量，给足时间；和夜里的任务用同一个数。</summary>
    private const int RecalculationTimeoutSeconds = 180;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);
    private readonly StoreReorderProductReader _products = new(context.Db);

    public async Task<StoreInventoryResult<ReorderOverviewDto>> RefreshAsync(
        StoreReorderOperator op, string? storeCode, CancellationToken cancellationToken)
    {
        var (scope, error) = await queries.ResolveAsync(op, storeCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderOverviewDto>.Fail(error!);
        }
        // 每晚的销量全量刷新在跑时不算：销量正在变，也不去抢数据库。每天的定时重算同样让开。
        if (await refresher.IsSalesFullRefreshRunningAsync())
        {
            return StoreInventoryResult<ReorderOverviewDto>.Fail(
                409, StoreReorderErrorCodes.SalesRefreshing, "销量统计正在更新，请过一会儿再重新计算");
        }
        var code = scope.StoreCode;
        // 重的读在拿分店锁之前（不让几秒钟的读占着锁），所以要在这里先挡：同一家店并发点几次，只算一遍。
        if (!refreshGate.TryEnter(code))
        {
            return Busy<ReorderOverviewDto>();
        }
        var previousTimeout = _db.Ado.CommandTimeOut;
        StoreReorderRunResult result;
        try
        {
            // 进了闸再看是不是刚算过：先看再进闸的话，两个请求会先后各算一遍。
            if (await GetCooldownMinutesAsync(code) is { } minutes)
            {
                return StoreInventoryResult<ReorderOverviewDto>.Fail(
                    409, StoreReorderErrorCodes.JustRefreshed, $"这家店刚重新计算过，请 {minutes} 分钟后再试");
            }
            _db.Ado.CommandTimeOut = Math.Max(previousTimeout, RecalculationTimeoutSeconds);
            result = await calculator.RunAsync(code, StoreReorderRunTriggers.Manual, op.Name, cancellationToken);
        }
        finally
        {
            _db.Ado.CommandTimeOut = previousTimeout;
            refreshGate.Exit(code);
        }
        return result.Outcome switch
        {
            StoreReorderRunOutcome.NotReady => StoreInventoryResult<ReorderOverviewDto>.Fail(
                409, StoreReorderErrorCodes.StockNotReady, "这家店的库存还没算出来，订货推荐要等它算完"),
            StoreReorderRunOutcome.Busy => Busy<ReorderOverviewDto>(),
            _ => StoreInventoryResult<ReorderOverviewDto>.Ok(await queries.BuildOverviewAsync(op, scope)),
        };
    }

    /// <summary>这家店上一次重算（成没成都算）还在冷却期里时，返回还要等几分钟；否则为空。</summary>
    private async Task<int?> GetCooldownMinutesAsync(string storeCode)
    {
        var completed = await _db.Queryable<StoreReorderRun>()
            .Where(run => run.StoreCode == storeCode)
            .OrderBy(run => run.CompletedAtUtc, OrderByType.Desc)
            .Take(1)
            .Select(run => run.CompletedAtUtc)
            .ToListAsync();
        if (completed.Count == 0)
        {
            return null;
        }
        var remaining = ManualRefreshCooldown - (timeProvider.GetUtcNow().UtcDateTime - completed[0]);
        // 时钟往回拨过（记录在「将来」）的不算，免得一直点不了。
        return remaining > TimeSpan.Zero && remaining <= ManualRefreshCooldown
            ? (int)Math.Ceiling(remaining.TotalMinutes)
            : null;
    }

    public async Task<StoreInventoryResult<ReorderPlacedOrderDto>> PlaceOrderAsync(StoreReorderOperator op, PlaceReorderRequest request)
    {
        if (Normalize(request.SupplierCode) is not { } supplierCode)
        {
            return Invalid<ReorderPlacedOrderDto>("请选择供应商");
        }
        if (StoreReorderRules.IsWarehouse(supplierCode))
        {
            return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(
                400, StoreReorderErrorCodes.WarehouseSupplier, "仓库商品请加进订货购物车：提交的订单会自动算进已订未到");
        }
        var note = Normalize(request.Note);
        if (note is { Length: > MaxNoteLength })
        {
            return Invalid<ReorderPlacedOrderDto>($"备注最多 {MaxNoteLength} 个字");
        }
        var lines = request.Lines ?? [];
        // 先按原始行数拦：合并之后再数的话，同一个商品拆成几万行也进得来。
        if (lines.Count is 0 or > MaxLines)
        {
            return Invalid<ReorderPlacedOrderDto>(lines.Count == 0 ? "请至少选一个商品" : $"一次最多 {MaxLines} 个商品");
        }
        // 同一个商品填了两行的合成一行；合起来的数量也不能超过单行上限。
        var quantities = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines)
        {
            if (line == null
                || Normalize(line.ProductCode) is not { } productCode
                || line.Quantity <= 0
                || line.Quantity != Math.Round(line.Quantity, 2)
                || quantities.GetValueOrDefault(productCode) + line.Quantity > MaxLineQuantity)
            {
                return Invalid<ReorderPlacedOrderDto>("订货数量要大于 0，最多两位小数");
            }
            quantities[productCode] = quantities.GetValueOrDefault(productCode) + line.Quantity;
        }
        var (scope, error) = await queries.ResolveAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(error!);
        }
        if (!await SupplierExistsAsync(supplierCode))
        {
            return Invalid<ReorderPlacedOrderDto>("没有找到这个供应商");
        }
        var known = await _products.LoadAsync(quantities.Keys);
        if (quantities.Keys.FirstOrDefault(code => !known.ContainsKey(code)) is { } missing)
        {
            return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(
                404, StoreInventoryErrorCodes.ProductNotFound, $"没有找到商品 {missing}");
        }

        var storeCode = scope.StoreCode;
        var today = scope.LocalNow.Date;
        var now = timeProvider.GetUtcNow().UtcDateTime;
        return await WithStoreLockAsync(storeCode, async () =>
        {
            // 连点了两下、网络不好又发了一遍：同一个人刚给这家供应商标过一模一样的一笔，就当是同一笔，把那一笔还给他。
            // 记成两笔的话，货到只冲掉先下的那笔，另一笔要挂满 30 天，这些商品的已订未到一直多算一份。
            if (await FindJustPlacedAsync(storeCode, supplierCode, op.UserGuid, quantities, now) is { } duplicate)
            {
                return StoreInventoryResult<ReorderPlacedOrderDto>.Ok((await queries.BuildPlacedOrdersAsync(scope, [duplicate])).Single());
            }
            var order = new StoreReorderPlacedOrder
            {
                PlacedOrderGuid = Guid.NewGuid().ToString("N"),
                StoreCode = storeCode,
                SupplierCode = supplierCode,
                PlacedDate = today,
                ExpiresDate = today.AddDays(StoreReorderRules.PlacedOrderExpiryDays),
                Status = StoreReorderPlacedOrderStatuses.Open,
                LineCount = quantities.Count,
                TotalQuantity = quantities.Values.Sum(),
                Note = note,
                CreatedByUserGuid = op.UserGuid,
                CreatedByName = op.Name,
                CreatedAtUtc = now,
            };
            var lines = quantities
                .Select(item => new StoreReorderPlacedOrderLine
                {
                    LineGuid = Guid.NewGuid().ToString("N"),
                    PlacedOrderGuid = order.PlacedOrderGuid,
                    StoreCode = storeCode,
                    // 用主档里的写法：请求里的大小写可能不一样。
                    ProductCode = known[item.Key].ProductCode,
                    Quantity = item.Value,
                    ArrivedQuantity = 0m,
                    IsOpen = true,
                })
                .ToList();
            await _db.Insertable(order).ExecuteCommandAsync();
            foreach (var chunk in lines.Chunk(RowsPerWrite))
            {
                await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
            }
            // 当场把这些商品的已订未到改过来：不用等明天，页面上马上不再催这几个。
            await new StoreReorderOnOrderRefresher(_db).RefreshAsync(
                scope.Setting, today, now, lines.Select(line => line.ProductCode).ToList());
            return StoreInventoryResult<ReorderPlacedOrderDto>.Ok((await queries.BuildPlacedOrdersAsync(scope, [order])).Single());
        });
    }

    /// <summary>这个人在这家店刚标过的、还在等货的、和这次一模一样的一笔（供应商、商品、数量都一样）；没有为空。要在拿着分店锁时查。</summary>
    private async Task<StoreReorderPlacedOrder?> FindJustPlacedAsync(
        string storeCode, string supplierCode, string? userGuid, IReadOnlyDictionary<string, decimal> quantities, DateTime now)
    {
        var since = now - DuplicateOrderWindow;
        var open = StoreReorderPlacedOrderStatuses.Open;
        var lineCount = quantities.Count;
        var recent = await _db.Queryable<StoreReorderPlacedOrder>()
            .Where(order => order.StoreCode == storeCode && order.SupplierCode == supplierCode && order.Status == open
                && order.CreatedByUserGuid == userGuid && order.CreatedAtUtc >= since && order.LineCount == lineCount)
            .OrderBy(order => order.CreatedAtUtc, OrderByType.Desc)
            .ToListAsync();
        foreach (var order in recent)
        {
            var guid = order.PlacedOrderGuid;
            var lines = await _db.Queryable<StoreReorderPlacedOrderLine>().Where(line => line.PlacedOrderGuid == guid).ToListAsync();
            if (lines.Count == lineCount
                && lines.All(line => quantities.TryGetValue(line.ProductCode.Trim(), out var quantity) && quantity == line.Quantity))
            {
                return order;
            }
        }
        return null;
    }

    public async Task<StoreInventoryResult<ReorderPlacedOrderDto>> CancelPlacedOrderAsync(StoreReorderOperator op, string? placedOrderGuid)
    {
        if (Normalize(placedOrderGuid) is not { } guid
            || await _db.Queryable<StoreReorderPlacedOrder>().FirstAsync(row => row.PlacedOrderGuid == guid) is not { } found)
        {
            return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(404, StoreReorderErrorCodes.OrderNotFound, "没有找到这笔订货记录");
        }
        var (scope, error) = await queries.ResolveAsync(op, found.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(error!);
        }
        var now = timeProvider.GetUtcNow().UtcDateTime;
        return await WithStoreLockAsync(scope.StoreCode, async () =>
        {
            // 拿到锁之后再读一遍：等锁的时候可能正好被每日重算结成到货或失效了。
            var order = await _db.Queryable<StoreReorderPlacedOrder>().FirstAsync(row => row.PlacedOrderGuid == guid);
            if (order is not { Status: StoreReorderPlacedOrderStatuses.Open })
            {
                return StoreInventoryResult<ReorderPlacedOrderDto>.Fail(
                    409, StoreReorderErrorCodes.OrderClosed, "这笔订货已经到货、失效或取消了");
            }
            order.Status = StoreReorderPlacedOrderStatuses.Cancelled;
            order.ClosedAtUtc = now;
            await _db.Updateable(order).UpdateColumns(item => new { item.Status, item.ClosedAtUtc }).ExecuteCommandAsync();
            var productCodes = await _db.Queryable<StoreReorderPlacedOrderLine>()
                .Where(line => line.PlacedOrderGuid == guid)
                .Select(line => line.ProductCode)
                .ToListAsync();
            await _db.Updateable<StoreReorderPlacedOrderLine>()
                .SetColumns(line => line.IsOpen == false)
                .Where(line => line.PlacedOrderGuid == guid)
                .ExecuteCommandAsync();
            await new StoreReorderOnOrderRefresher(_db).RefreshAsync(scope.Setting, scope.LocalNow.Date, now, productCodes);
            return StoreInventoryResult<ReorderPlacedOrderDto>.Ok((await queries.BuildPlacedOrdersAsync(scope, [order])).Single());
        });
    }

    public Task<StoreInventoryResult<ReorderOpportunityDto>> AddOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request) =>
        ChangeOpportunityAsync(op, request, row =>
        {
            var quantity = request.Quantity ?? row.FirstOrderQuantity;
            if (quantity < 1 || quantity > MaxLineQuantity)
            {
                return "订货数量要大于 0";
            }
            row.Status = StoreReorderOpportunityStatuses.Added;
            row.AddedQuantity = quantity;
            return null;
        });

    public Task<StoreInventoryResult<ReorderOpportunityDto>> RemoveOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request) =>
        ChangeOpportunityAsync(op, request, row =>
        {
            row.Status = StoreReorderOpportunityStatuses.Recommended;
            row.AddedQuantity = null;
            return null;
        });

    /// <param name="change">改这一行；返回的文字是拒绝的原因，空 = 可以保存。</param>
    private async Task<StoreInventoryResult<ReorderOpportunityDto>> ChangeOpportunityAsync(
        StoreReorderOperator op, ReorderOpportunityRequest request, Func<StoreReorderOpportunity, string?> change)
    {
        if (Normalize(request.ProductCode) is not { } productCode)
        {
            return Invalid<ReorderOpportunityDto>("请选择商品");
        }
        var (scope, error) = await queries.ResolveAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderOpportunityDto>.Fail(error!);
        }
        var storeCode = scope.StoreCode;
        var now = timeProvider.GetUtcNow().UtcDateTime;
        return await WithStoreLockAsync(storeCode, async () =>
        {
            var row = await _db.Queryable<StoreReorderOpportunity>()
                .FirstAsync(item => item.StoreCode == storeCode && item.ProductCode == productCode);
            if (row == null)
            {
                return OpportunityGone<ReorderOpportunityDto>();
            }
            if (change(row) is { } message)
            {
                return Invalid<ReorderOpportunityDto>(message);
            }
            row.UpdatedAtUtc = now;
            await _db.Updateable(row)
                .UpdateColumns(item => new { item.Status, item.AddedQuantity, item.UpdatedAtUtc })
                .ExecuteCommandAsync();
            return StoreInventoryResult<ReorderOpportunityDto>.Ok(await queries.BuildOpportunityAsync(row, op.CanSeeCost));
        });
    }

    public async Task<StoreInventoryResult<ReorderExclusionDto>> DismissOpportunityAsync(StoreReorderOperator op, ReorderOpportunityRequest request)
    {
        var reason = Normalize(request.Reason);
        if (Normalize(request.ProductCode) is not { } productCode || reason is { Length: > MaxReasonLength })
        {
            return Invalid<ReorderExclusionDto>(reason is { Length: > MaxReasonLength } ? $"原因最多 {MaxReasonLength} 个字" : "请选择商品");
        }
        var (scope, error) = await queries.ResolveAsync(op, request.StoreCode);
        if (scope == null)
        {
            return StoreInventoryResult<ReorderExclusionDto>.Fail(error!);
        }
        if ((await _products.LoadAsync([productCode])).Values.FirstOrDefault() is not { } product)
        {
            return ProductNotFound<ReorderExclusionDto>();
        }
        var storeCode = scope.StoreCode;
        var thresholds = await new StoreReorderSettingsReader(_db).LoadThresholdsAsync();
        var expires = scope.LocalNow.Date.AddDays(thresholds.DismissDays);
        return await WithStoreLockAsync(storeCode, async () =>
        {
            var row = await SaveDismissalAsync(storeCode, product.ProductCode, reason, expires, op);
            await _db.Deleteable<StoreReorderOpportunity>()
                .Where(item => item.StoreCode == storeCode && item.ProductCode == product.ProductCode)
                .ExecuteCommandAsync();
            return StoreInventoryResult<ReorderExclusionDto>.Ok(await queries.BuildExclusionAsync(row, scope.Zone));
        });
    }

    public async Task<StoreInventoryResult<ReorderSettingDto>> SaveSettingAsync(StoreReorderOperator op, SaveReorderSettingRequest request)
    {
        if (!op.CanManage)
        {
            return Denied<ReorderSettingDto>("只有总部能改订货参数");
        }
        if (Normalize(request.SupplierCode) is not { } supplierCode || !await SupplierExistsAsync(supplierCode))
        {
            return Invalid<ReorderSettingDto>("没有找到这个供应商");
        }
        string? storeCode = null;
        if (Normalize(request.StoreCode) is { } requested)
        {
            if (op.Inventory.Find(requested) is not { } store)
            {
                return StoreInventoryResult<ReorderSettingDto>.Fail(403, StoreInventoryErrorCodes.StoreNotAllowed, "当前账号不能设置这家店");
            }
            storeCode = store.StoreCode;
        }
        if (request.OrderCycleDays is < 1 or > MaxParameterDays
            || request.LeadTimeDays is < 0 or > MaxParameterDays
            || request.SafetyDays is < 0 or > MaxParameterDays
            || request.MinOrderAmount is < 0 or > MaxOrderAmount)
        {
            return Invalid<ReorderSettingDto>($"订货周期填 1–{MaxParameterDays} 天，到货和安全天数填 0–{MaxParameterDays} 天，起订金额不能是负数");
        }

        var key = storeCode ?? string.Empty;
        // 起订金额填 0 就是没有要求。
        var minOrderAmount = request.MinOrderAmount is > 0 ? Math.Round(request.MinOrderAmount.Value, 2) : (decimal?)null;
        var existing = await _db.Queryable<LocalSupplierReorderSetting>()
            .FirstAsync(row => row.SupplierCode == supplierCode && row.StoreCode == key);
        if (request.OrderCycleDays == null && request.LeadTimeDays == null && request.SafetyDays == null && minOrderAmount == null)
        {
            // 四项都清空 = 不再单独设，回到上一级；留一行全空的没有意义。
            if (existing != null)
            {
                await _db.Deleteable<LocalSupplierReorderSetting>()
                    .Where(row => row.SupplierCode == supplierCode && row.StoreCode == key)
                    .ExecuteCommandAsync();
            }
        }
        else
        {
            var row = existing ?? new LocalSupplierReorderSetting { SupplierCode = supplierCode, StoreCode = key };
            row.OrderCycleDays = request.OrderCycleDays;
            row.LeadTimeDays = request.LeadTimeDays;
            row.SafetyDays = request.SafetyDays;
            row.MinOrderAmount = minOrderAmount;
            row.UpdatedByName = op.Name;
            row.UpdatedAtUtc = timeProvider.GetUtcNow().UtcDateTime;
            if (existing == null)
            {
                await _db.Insertable(row).ExecuteCommandAsync();
            }
            else
            {
                await _db.Updateable(row)
                    .UpdateColumns(item => new
                    {
                        item.OrderCycleDays,
                        item.LeadTimeDays,
                        item.SafetyDays,
                        item.MinOrderAmount,
                        item.UpdatedByName,
                        item.UpdatedAtUtc,
                    })
                    .ExecuteCommandAsync();
            }
        }
        return StoreInventoryResult<ReorderSettingDto>.Ok(await queries.BuildSettingAsync(supplierCode, storeCode, canSeeCost: true));
    }

    public async Task<StoreInventoryResult<ReorderThresholdsDto>> SaveThresholdsAsync(StoreReorderOperator op, SaveReorderThresholdsRequest request)
    {
        if (!op.CanManage)
        {
            return Denied<ReorderThresholdsDto>("只有总部能改别店好卖的门槛");
        }
        if (request.MinStores is < 1 or > MaxThresholdStores
            || request.MinAverageSales <= 0
            || request.MinAverageSales > MaxThresholdSales
            || request.DismissDays is < 1 or > MaxDismissDays)
        {
            return Invalid<ReorderThresholdsDto>("门槛要大于 0");
        }
        // 门槛放在供应商、分店两个编码都为空的那一行。
        var existing = await _db.Queryable<LocalSupplierReorderSetting>().FirstAsync(item => item.SupplierCode == "" && item.StoreCode == "");
        var row = existing ?? new LocalSupplierReorderSetting { SupplierCode = string.Empty, StoreCode = string.Empty };
        row.OpportunityMinStores = request.MinStores;
        row.OpportunityMinAverageSales = Math.Round(request.MinAverageSales, 2);
        row.OpportunityDismissDays = request.DismissDays;
        row.UpdatedByName = op.Name;
        row.UpdatedAtUtc = timeProvider.GetUtcNow().UtcDateTime;
        if (existing == null)
        {
            await _db.Insertable(row).ExecuteCommandAsync();
        }
        else
        {
            await _db.Updateable(row)
                .UpdateColumns(item => new
                {
                    item.OpportunityMinStores,
                    item.OpportunityMinAverageSales,
                    item.OpportunityDismissDays,
                    item.UpdatedByName,
                    item.UpdatedAtUtc,
                })
                .ExecuteCommandAsync();
        }
        return StoreInventoryResult<ReorderThresholdsDto>.Ok(await queries.GetThresholdsAsync());
    }

    public async Task<StoreInventoryResult<ReorderExclusionDto>> AddExclusionAsync(StoreReorderOperator op, AddReorderExclusionRequest request)
    {
        if (!op.CanManage)
        {
            return Denied<ReorderExclusionDto>("只有总部能排除商品");
        }
        var reason = Normalize(request.Reason);
        if (Normalize(request.ProductCode) is not { } productCode || reason is { Length: > MaxReasonLength })
        {
            return Invalid<ReorderExclusionDto>(reason is { Length: > MaxReasonLength } ? $"原因最多 {MaxReasonLength} 个字" : "请选择商品");
        }
        if ((await _products.LoadAsync([productCode])).Values.FirstOrDefault() is not { } product)
        {
            return ProductNotFound<ReorderExclusionDto>();
        }
        await _db.Ado.BeginTranAsync();
        try
        {
            // 总部排除的没有到期日，对所有分店生效；各店已经列出来的当场拿掉。
            var row = await SaveDismissalAsync(string.Empty, product.ProductCode, reason, null, op);
            await _db.Deleteable<StoreReorderOpportunity>().Where(item => item.ProductCode == product.ProductCode).ExecuteCommandAsync();
            await _db.Ado.CommitTranAsync();
            return StoreInventoryResult<ReorderExclusionDto>.Ok(await queries.BuildExclusionAsync(row, StoreInventoryTime.ZoneOf(null)));
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
    }

    public async Task<StoreInventoryResult<bool>> RevokeExclusionAsync(StoreReorderOperator op, string? exclusionGuid)
    {
        if (Normalize(exclusionGuid) is not { } guid
            || await _db.Queryable<StoreReorderDismissal>().FirstAsync(item => item.DismissalGuid == guid) is not { } row)
        {
            return StoreInventoryResult<bool>.Fail(404, StoreReorderErrorCodes.ExclusionNotFound, "没有找到这条记录");
        }
        // 总部排除的只有总部能撤；分店点的「不要」，这家店的人和总部都能撤。
        if (row.StoreCode.Length == 0)
        {
            if (!op.CanManage)
            {
                return Denied<bool>("当前账号不能撤销这条记录");
            }
        }
        else
        {
            // 分店的记录和这家店别的操作一样，先过账号范围和启用开关：库存关掉之后，这家店的订货推荐什么都不能动。
            var (scope, error) = await queries.ResolveAsync(op, row.StoreCode);
            if (scope == null)
            {
                return StoreInventoryResult<bool>.Fail(error!);
            }
        }
        if (row.IsActive)
        {
            // 这家店（或总部）对这个商品生效的记录一起撤。正常只有一条；总部那边没有分店锁，
            // 两个人同时排除同一个商品会各留一条，只撤点到的这一条的话，另一条还在悄悄生效。
            var owner = row.StoreCode;
            var productCode = row.ProductCode;
            var name = op.Name;
            var now = timeProvider.GetUtcNow().UtcDateTime;
            await _db.Updateable<StoreReorderDismissal>()
                .SetColumns(item => new StoreReorderDismissal { IsActive = false, RevokedByName = name, RevokedAtUtc = now })
                .Where(item => item.IsActive && item.StoreCode == owner && item.ProductCode == productCode)
                .ExecuteCommandAsync();
        }
        return StoreInventoryResult<bool>.Ok(true);
    }

    public async Task<StoreInventoryResult<ReorderInnerDto>> SaveInnerAsync(
        StoreReorderOperator op, SaveReorderInnerRequest request, CancellationToken cancellationToken)
    {
        if (!op.CanManage)
        {
            return Denied<ReorderInnerDto>("只有总部能改最小订货量");
        }
        if (request.Quantity is < 1 or > (int)MaxLineQuantity)
        {
            return Invalid<ReorderInnerDto>("最小订货量要大于 0");
        }
        if (Normalize(request.ProductCode) is not { } code
            || (await _reader.LoadProductsAsync([code])).GetValueOrDefault(code) is not { } product)
        {
            return ProductNotFound<ReorderInnerDto>();
        }
        var row = await inners.SetManualAsync(product.ProductCode, request.Quantity, op.Name, cancellationToken);
        await ApplyInnerAsync(product.ProductCode, row.EffectiveQuantity);
        return StoreInventoryResult<ReorderInnerDto>.Ok(await queries.BuildInnerAsync(product, row, cancellationToken));
    }

    /// <summary>
    /// 最小订货量改了之后，各店已经算好的建议量按新的值重新取整，不用等明天：
    /// 不然总部改完，页面上的数还是按旧的取整的。库存、预计日均这些都用重算时存下的数。
    /// </summary>
    private async Task ApplyInnerAsync(string productCode, int inner)
    {
        var suggestions = await _db.Queryable<StoreReorderSuggestion>()
            .Where(row => row.ProductCode == productCode && row.MinOrderQuantity != inner)
            .ToListAsync();
        foreach (var row in suggestions)
        {
            var decision = StoreReorderRules.Decide(
                row.Status == StoreReorderStatuses.NoStockData ? null : row.StockQuantity ?? 0m,
                row.ForecastDailySales, row.CoverDays, row.LeadSafetyDays, row.OnOrderQuantity, inner);
            row.MinOrderQuantity = inner;
            row.SuggestedQuantity = decision?.SuggestedQuantity ?? 0;
            await _db.Updateable(row).UpdateColumns(item => new { item.MinOrderQuantity, item.SuggestedQuantity }).ExecuteCommandAsync();
        }
        var opportunities = await _db.Queryable<StoreReorderOpportunity>()
            .Where(row => row.ProductCode == productCode && row.MinOrderQuantity != inner)
            .ToListAsync();
        foreach (var row in opportunities)
        {
            row.MinOrderQuantity = inner;
            row.FirstOrderQuantity = StoreReorderRules.FirstOrder(row.AverageStoreSales28Days, row.StoreScaleFactor, row.CoverDays, inner);
            await _db.Updateable(row).UpdateColumns(item => new { item.MinOrderQuantity, item.FirstOrderQuantity }).ExecuteCommandAsync();
        }
    }

    /// <summary>同一家店（或总部）对同一个商品只留一条生效的记录：再点一次就是续期。</summary>
    private async Task<StoreReorderDismissal> SaveDismissalAsync(
        string storeCode, string productCode, string? reason, DateTime? expiresDate, StoreReorderOperator op)
    {
        var now = timeProvider.GetUtcNow().UtcDateTime;
        var existing = await _db.Queryable<StoreReorderDismissal>()
            .FirstAsync(row => row.IsActive && row.StoreCode == storeCode && row.ProductCode == productCode);
        if (existing != null)
        {
            existing.Reason = reason ?? existing.Reason;
            existing.ExpiresDate = expiresDate;
            existing.CreatedByUserGuid = op.UserGuid;
            existing.CreatedByName = op.Name;
            existing.CreatedAtUtc = now;
            await _db.Updateable(existing)
                .UpdateColumns(row => new { row.Reason, row.ExpiresDate, row.CreatedByUserGuid, row.CreatedByName, row.CreatedAtUtc })
                .ExecuteCommandAsync();
            return existing;
        }
        var created = new StoreReorderDismissal
        {
            DismissalGuid = Guid.NewGuid().ToString("N"),
            StoreCode = storeCode,
            ProductCode = productCode,
            Reason = reason,
            ExpiresDate = expiresDate,
            IsActive = true,
            CreatedByUserGuid = op.UserGuid,
            CreatedByName = op.Name,
            CreatedAtUtc = now,
        };
        await _db.Insertable(created).ExecuteCommandAsync();
        return created;
    }

    /// <summary>仓库在供应商表里不一定有一行（它是公司自己），不查。</summary>
    private async Task<bool> SupplierExistsAsync(string supplierCode) =>
        StoreReorderRules.IsWarehouse(supplierCode)
        || await _db.Queryable<HBLocalSupplier>().AnyAsync(supplier => !supplier.IsDeleted && supplier.LocalSupplierCode == supplierCode);

    /// <summary>在事务里拿着这家店的订货锁做；不成功就整个回滚。</summary>
    private async Task<StoreInventoryResult<T>> WithStoreLockAsync<T>(string storeCode, Func<Task<StoreInventoryResult<T>>> action)
    {
        await _db.Ado.BeginTranAsync();
        try
        {
            if (!await StoreReorderLock.TryAcquireAsync(_db, storeCode))
            {
                await _db.Ado.RollbackTranAsync();
                return Busy<T>();
            }
            var result = await action();
            if (result.Success)
            {
                await _db.Ado.CommitTranAsync();
            }
            else
            {
                await _db.Ado.RollbackTranAsync();
            }
            return result;
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
    }

    private static StoreInventoryResult<T> Busy<T>() =>
        StoreInventoryResult<T>.Fail(409, StoreInventoryErrorCodes.Busy, "这家店的订货推荐正在重算，请稍后再试");

    private static StoreInventoryResult<T> Invalid<T>(string message) =>
        StoreInventoryResult<T>.Fail(400, StoreInventoryErrorCodes.InvalidRequest, message);

    private static StoreInventoryResult<T> Denied<T>(string message) =>
        StoreInventoryResult<T>.Fail(403, StoreInventoryErrorCodes.NotAllowed, message);

    private static StoreInventoryResult<T> ProductNotFound<T>() =>
        StoreInventoryResult<T>.Fail(404, StoreInventoryErrorCodes.ProductNotFound, "没有找到这个商品");

    private static StoreInventoryResult<T> OpportunityGone<T>() =>
        StoreInventoryResult<T>.Fail(404, StoreReorderErrorCodes.OpportunityNotFound, "这个商品已经不在推荐里了，刷新后再看");

    private static string? Normalize(string? value) => StoreReorderQueryService.Normalize(value);
}

/// <summary>
/// 本进程里哪几家店正在手工重算（单例）。只挡重复的读：写的先后仍由数据库里的分店锁排队，多实例时各实例各挡各的。
/// </summary>
internal sealed class StoreReorderRefreshGate
{
    private readonly ConcurrentDictionary<string, byte> _running = new(StringComparer.OrdinalIgnoreCase);

    public bool TryEnter(string storeCode) => _running.TryAdd(storeCode, 0);

    public void Exit(string storeCode) => _running.TryRemove(storeCode, out _);
}
