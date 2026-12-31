using Hbpos.Api.Data;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Logging;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>
/// 一张订单的现金实收与找零（收银机收款时记下、随订单上传带来）。
/// CashTenderedAmount 证明不了时为 null：小票只印找零、不印实收。
/// </summary>
public sealed record OrderCashSettlement(decimal? CashTenderedAmount, decimal CashChangeAmount);

/// <summary>
/// 把收银机随订单上传带来的现金实收 / 找零另存一张表，供异地重打与顾客在线小票打印找零。
/// 这是订单同步的旁路：订单入库后才调用，任何失败都只记日志、绝不抛出，
/// 不能让已入库的订单因为找零没存上变成同步失败（客户端会无限重试）。最坏结果只是这张单异地重打时不印找零。
/// </summary>
public interface IOrderCashSettlementRecorder
{
    Task TryRecordAsync(OrderSyncRequest request, CancellationToken cancellationToken);
}

public interface IOrderCashSettlementStore
{
    /// <summary>
    /// 订单存在、属于这家店这台设备、且还没有存过现金结算时插入一行；返回是否真的插入了。
    /// </summary>
    Task<bool> InsertIfAbsentAsync(
        Guid orderGuid,
        string storeCode,
        string deviceCode,
        OrderCashSettlement settlement,
        CancellationToken cancellationToken);

    /// <summary>按订单号读现金结算；没有存过返回 null。</summary>
    Task<OrderCashSettlement?> FindAsync(Guid orderGuid, CancellationToken cancellationToken);
}

public static class OrderCashSettlementRules
{
    /// <summary>单笔现金金额上限：超过即视为脏数据，不入库。</summary>
    public const decimal MaxAmount = 1_000_000m;

    /// <summary>
    /// 现金取整（5 分）最多让「实收 − 找零」与现金付款行相差 2 分；留到 4 分的余量，超出就不信实收。
    /// </summary>
    public const decimal TenderedTolerance = 0.04m;

    /// <summary>
    /// 从上传请求里取出可以入库的现金结算；与收银机票面同一条规则：
    /// 销售单（实收金额大于 0）+ 有金额大于 0 的现金付款 + 找零是合法的非负金额。
    /// 实收不合法（缺失、小于找零、与现金付款对不上）时只丢掉实收，找零照存。
    /// </summary>
    public static bool TryNormalize(OrderSyncRequest request, out OrderCashSettlement settlement)
    {
        settlement = new OrderCashSettlement(null, 0m);
        if (request.CashChangeAmount is not { } change || !IsMoney(change))
        {
            return false;
        }

        if (request.ActualAmount <= 0m)
        {
            return false;
        }

        var cashPaid = request.Payments
            .Where(payment => payment.Method == PaymentMethodKind.Cash && payment.Amount > 0m)
            .Sum(payment => payment.Amount);
        if (cashPaid <= 0m)
        {
            return false;
        }

        decimal? tendered = request.CashTenderedAmount is { } value
            && IsMoney(value)
            && value >= change
            && Math.Abs(value - change - cashPaid) <= TenderedTolerance
                ? value
                : null;
        settlement = new OrderCashSettlement(tendered, change);
        return true;
    }

    /// <summary>非负、不超过上限、最多两位小数。</summary>
    private static bool IsMoney(decimal value) =>
        value >= 0m && value <= MaxAmount && decimal.Round(value, 2) == value;
}

public sealed class OrderCashSettlementRecorder(
    IOrderCashSettlementStore store,
    ILogger<OrderCashSettlementRecorder>? logger = null) : IOrderCashSettlementRecorder
{
    public async Task TryRecordAsync(OrderSyncRequest request, CancellationToken cancellationToken)
    {
        // 旧收银端、非现金单都不带找零：直接跳过，不产生任何数据库访问。
        if (request.CashChangeAmount is null)
        {
            return;
        }

        if (!OrderCashSettlementRules.TryNormalize(request, out var settlement))
        {
            logger?.LogWarning(
                "OrderCashSettlement ignored orderGuid={OrderGuid} reason=invalid-settlement",
                request.OrderGuid);
            return;
        }

        try
        {
            var inserted = await store.InsertIfAbsentAsync(
                request.OrderGuid,
                request.StoreCode.Trim(),
                request.DeviceCode.Trim(),
                settlement,
                cancellationToken);
            if (inserted)
            {
                logger?.LogInformation(
                    "OrderCashSettlement recorded orderGuid={OrderGuid} store={StoreCode} device={DeviceCode}",
                    request.OrderGuid,
                    request.StoreCode,
                    request.DeviceCode);
            }
        }
        catch (Exception ex)
        {
            // 含客户端断开引起的取消：订单已经提交，这里无论如何不能向上抛。
            logger?.LogWarning(
                ex,
                "OrderCashSettlement record failed orderGuid={OrderGuid}",
                request.OrderGuid);
        }
    }
}

public sealed class SqlSugarOrderCashSettlementStore(HbposSqlSugarContext dbContext) : IOrderCashSettlementStore
{
    // 关键逻辑：与小票令牌登记同一套写法，一条语句里同时完成三件事——
    // 1) 幂等：同一订单已存过就什么都不做（重试上传不会改写第一次存下的值）；
    // 2) 归属校验：订单必须已入库，且就是这家店这台设备的单。「订单已存在」的重试路径也会走到这里，
    //    没有这个条件的话，一台设备拿着别店的订单号重发一次同步请求，就能给别人的订单写上假的找零；
    // 3) 读订单用已提交读：连接级 NOLOCK 可能读到别的事务尚未提交、随后回滚的订单行。
    internal const string InsertIfAbsentSql = """
        INSERT INTO [dbo].[POSM_OrderCashSettlement]
            ([OrderGuid], [StoreCode], [DeviceCode], [CashTenderedAmount], [CashChangeAmount], [CreatedAtUtc])
        SELECT @OrderGuid, @StoreCode, @DeviceCode, @CashTenderedAmount, @CashChangeAmount, SYSUTCDATETIME()
        WHERE NOT EXISTS (
                SELECT 1 FROM [dbo].[POSM_OrderCashSettlement] WITH (UPDLOCK, HOLDLOCK)
                WHERE [OrderGuid] = @OrderGuid)
          AND EXISTS (
                SELECT 1 FROM [dbo].[sales_order] WITH (READCOMMITTED)
                WHERE [OrderGuid] = @OrderGuid
                  AND [BranchCode] = @StoreCode
                  AND [DeviceCode] = @DeviceCode);
        """;

    internal const string FindSql = """
        SELECT TOP (1) [CashTenderedAmount], [CashChangeAmount]
        FROM [dbo].[POSM_OrderCashSettlement]
        WHERE [OrderGuid] = @OrderGuid;
        """;

    public async Task<bool> InsertIfAbsentAsync(
        Guid orderGuid,
        string storeCode,
        string deviceCode,
        OrderCashSettlement settlement,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var affected = await dbContext.PosmDb.Ado.ExecuteCommandAsync(
            InsertIfAbsentSql,
            new SugarParameter("@OrderGuid", orderGuid.ToString("D")),
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@DeviceCode", deviceCode),
            // 实收可空：显式给出 Decimal 类型，值为 null 时驱动才知道按 DECIMAL NULL 传。
            new SugarParameter("@CashTenderedAmount", settlement.CashTenderedAmount, System.Data.DbType.Decimal),
            new SugarParameter("@CashChangeAmount", settlement.CashChangeAmount, System.Data.DbType.Decimal));
        return affected == 1;
    }

    public async Task<OrderCashSettlement?> FindAsync(Guid orderGuid, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var table = await dbContext.PosmDb.Ado.GetDataTableAsync(
            FindSql,
            new SugarParameter("@OrderGuid", orderGuid.ToString("D")));
        if (table.Rows.Count == 0)
        {
            return null;
        }

        var row = table.Rows[0];
        return new OrderCashSettlement(
            row["CashTenderedAmount"] is decimal tendered ? tendered : null,
            Convert.ToDecimal(row["CashChangeAmount"], System.Globalization.CultureInfo.InvariantCulture));
    }
}
