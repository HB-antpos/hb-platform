using Hbpos.Api.Data;
using Hbpos.Contracts.Installments;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Logging;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>
/// 分期付款（首付 / 还款）的现金实收与找零：收银机随收款请求带上来，这里另表存下，
/// 再补到分期详情的对应付款上，供分期小票打印找零。
/// 两个方法都是旁路：付款入账之后才调用，任何失败只记日志、绝不抛出——
/// 不能让已经入账的分期付款因为找零没存上、没读到而变成失败（收银端会重试甚至重复收款）。
/// </summary>
public interface IInstallmentPaymentCashSettlementService
{
    /// <summary>存下一笔已入账现金付款的实收 / 找零；没带找零、数值不合法、付款不是现金时什么都不做。</summary>
    Task TryRecordAsync(
        Guid installmentGuid,
        Guid paymentGuid,
        PaymentMethodKind method,
        decimal appliedAmount,
        decimal? cashTenderedAmount,
        decimal? cashChangeAmount,
        CancellationToken cancellationToken);

    /// <summary>把存过的实收 / 找零补到详情里对应的现金付款上；读失败时原样返回。</summary>
    Task<InstallmentDetailsDto> EnrichAsync(InstallmentDetailsDto details, CancellationToken cancellationToken);
}

public interface IInstallmentPaymentCashSettlementStore
{
    /// <summary>
    /// 这笔付款已入账、属于这张分期单、是现金且金额为正、还没存过时插入一行；返回是否真的插入了。
    /// </summary>
    Task<bool> InsertIfAbsentAsync(
        Guid installmentGuid,
        Guid paymentGuid,
        OrderCashSettlement settlement,
        CancellationToken cancellationToken);

    /// <summary>读一张分期单下所有存过的现金结算，按付款号索引；一笔都没有时返回空字典。</summary>
    Task<IReadOnlyDictionary<Guid, OrderCashSettlement>> FindByInstallmentAsync(
        Guid installmentGuid,
        CancellationToken cancellationToken);
}

public static class InstallmentPaymentCashSettlementRules
{
    /// <summary>
    /// 与订单同一条规则：现金付款 + 入账金额大于 0 + 找零是合法的非负金额。
    /// 实收不合法（缺失、小于找零、与入账金额对不上）时只丢掉实收，找零照存。
    /// </summary>
    public static bool TryNormalize(
        PaymentMethodKind method,
        decimal appliedAmount,
        decimal? cashTenderedAmount,
        decimal? cashChangeAmount,
        out OrderCashSettlement settlement)
    {
        settlement = new OrderCashSettlement(null, 0m);
        if (method != PaymentMethodKind.Cash || appliedAmount <= 0m)
        {
            return false;
        }

        if (cashChangeAmount is not { } change || !IsMoney(change))
        {
            return false;
        }

        decimal? tendered = cashTenderedAmount is { } value
            && IsMoney(value)
            && value >= change
            && Math.Abs(value - change - appliedAmount) <= OrderCashSettlementRules.TenderedTolerance
                ? value
                : null;
        settlement = new OrderCashSettlement(tendered, change);
        return true;
    }

    /// <summary>非负、不超过上限、最多两位小数。</summary>
    private static bool IsMoney(decimal value) =>
        value >= 0m && value <= OrderCashSettlementRules.MaxAmount && decimal.Round(value, 2) == value;
}

public sealed class InstallmentPaymentCashSettlementService(
    IInstallmentPaymentCashSettlementStore store,
    ILogger<InstallmentPaymentCashSettlementService>? logger = null) : IInstallmentPaymentCashSettlementService
{
    public async Task TryRecordAsync(
        Guid installmentGuid,
        Guid paymentGuid,
        PaymentMethodKind method,
        decimal appliedAmount,
        decimal? cashTenderedAmount,
        decimal? cashChangeAmount,
        CancellationToken cancellationToken)
    {
        // 旧收银端、刷卡和代金券付款都不带找零：直接跳过，不产生任何数据库访问。
        if (cashChangeAmount is null)
        {
            return;
        }

        if (!InstallmentPaymentCashSettlementRules.TryNormalize(
                method,
                appliedAmount,
                cashTenderedAmount,
                cashChangeAmount,
                out var settlement))
        {
            logger?.LogWarning(
                "InstallmentPaymentCashSettlement ignored installmentGuid={InstallmentGuid} paymentGuid={PaymentGuid} reason=invalid-settlement",
                installmentGuid,
                paymentGuid);
            return;
        }

        try
        {
            var inserted = await store.InsertIfAbsentAsync(installmentGuid, paymentGuid, settlement, cancellationToken);
            if (inserted)
            {
                logger?.LogInformation(
                    "InstallmentPaymentCashSettlement recorded installmentGuid={InstallmentGuid} paymentGuid={PaymentGuid}",
                    installmentGuid,
                    paymentGuid);
            }
        }
        catch (Exception ex)
        {
            // 含客户端断开引起的取消：付款已经入账，这里无论如何不能向上抛。
            logger?.LogWarning(
                ex,
                "InstallmentPaymentCashSettlement record failed installmentGuid={InstallmentGuid} paymentGuid={PaymentGuid}",
                installmentGuid,
                paymentGuid);
        }
    }

    public async Task<InstallmentDetailsDto> EnrichAsync(
        InstallmentDetailsDto details,
        CancellationToken cancellationToken)
    {
        // 没有已入账的正数现金付款就不可能有找零：不读库，其它分期单的读取路径完全不受影响。
        if (!details.Payments.Any(IsCashSettlementCandidate))
        {
            return details;
        }

        IReadOnlyDictionary<Guid, OrderCashSettlement> settlements;
        try
        {
            settlements = await store.FindByInstallmentAsync(details.InstallmentGuid, cancellationToken);
        }
        catch (Exception ex)
        {
            // 找零只是小票上的辅助信息：读不到就当没有，不能让分期详情因此打不开。
            logger?.LogWarning(
                ex,
                "InstallmentPaymentCashSettlement read failed installmentGuid={InstallmentGuid}",
                details.InstallmentGuid);
            return details;
        }

        if (settlements.Count == 0)
        {
            return details;
        }

        return details with
        {
            Payments = details.Payments
                .Select(payment =>
                    IsCashSettlementCandidate(payment) &&
                    settlements.TryGetValue(payment.PaymentGuid, out var settlement)
                        ? payment with
                        {
                            CashTenderedAmount = settlement.CashTenderedAmount,
                            CashChangeAmount = settlement.CashChangeAmount
                        }
                        : payment)
                .ToList()
        };
    }

    private static bool IsCashSettlementCandidate(InstallmentPaymentDto payment) =>
        payment.Method == PaymentMethodKind.Cash &&
        payment.Status == InstallmentPaymentStatus.Recorded &&
        payment.Amount > 0m;
}

public sealed class SqlSugarInstallmentPaymentCashSettlementStore(HbposSqlSugarContext dbContext)
    : IInstallmentPaymentCashSettlementStore
{
    // 关键逻辑：一条语句里同时完成三件事——
    // 1) 幂等：同一笔付款已存过就什么都不做（重试不会改写第一次存下的值）；
    // 2) 归属校验：付款必须已入账，属于这张分期单，而且确实是金额为正的现金付款。
    //    「付款已存在」的重试路径也会走到这里，所以不能只信请求里自称的付款方式；
    // 3) 读付款用已提交读：连接级 NOLOCK 可能读到别的事务尚未提交、随后回滚的付款行。
    internal const string InsertIfAbsentSql = """
        INSERT INTO [dbo].[POSM_InstallmentPaymentCashSettlement]
            ([PaymentGuid], [InstallmentGuid], [CashTenderedAmount], [CashChangeAmount], [CreatedAtUtc])
        SELECT @PaymentGuid, @InstallmentGuid, @CashTenderedAmount, @CashChangeAmount, SYSUTCDATETIME()
        WHERE NOT EXISTS (
                SELECT 1 FROM [dbo].[POSM_InstallmentPaymentCashSettlement] WITH (UPDLOCK, HOLDLOCK)
                WHERE [PaymentGuid] = @PaymentGuid)
          AND EXISTS (
                SELECT 1 FROM [dbo].[InstallmentPayment] WITH (READCOMMITTED)
                WHERE [PaymentGuid] = @PaymentGuid
                  AND [InstallmentGuid] = @InstallmentGuid
                  AND [Method] = @CashMethod
                  AND [Status] = @RecordedStatus
                  AND [Amount] > 0);
        """;

    internal const string FindByInstallmentSql = """
        SELECT [PaymentGuid], [CashTenderedAmount], [CashChangeAmount]
        FROM [dbo].[POSM_InstallmentPaymentCashSettlement]
        WHERE [InstallmentGuid] = @InstallmentGuid;
        """;

    public async Task<bool> InsertIfAbsentAsync(
        Guid installmentGuid,
        Guid paymentGuid,
        OrderCashSettlement settlement,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var affected = await dbContext.PosmDb.Ado.ExecuteCommandAsync(
            InsertIfAbsentSql,
            new SugarParameter("@PaymentGuid", paymentGuid.ToString("D")),
            new SugarParameter("@InstallmentGuid", installmentGuid.ToString("D")),
            // 实收可空：显式给出 Decimal 类型，值为 null 时驱动才知道按 DECIMAL NULL 传。
            new SugarParameter("@CashTenderedAmount", settlement.CashTenderedAmount, System.Data.DbType.Decimal),
            new SugarParameter("@CashChangeAmount", settlement.CashChangeAmount, System.Data.DbType.Decimal),
            new SugarParameter("@CashMethod", (int)PaymentMethodKind.Cash),
            new SugarParameter("@RecordedStatus", (int)InstallmentPaymentStatus.Recorded));
        return affected == 1;
    }

    public async Task<IReadOnlyDictionary<Guid, OrderCashSettlement>> FindByInstallmentAsync(
        Guid installmentGuid,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var table = await dbContext.PosmDb.Ado.GetDataTableAsync(
            FindByInstallmentSql,
            new SugarParameter("@InstallmentGuid", installmentGuid.ToString("D")));
        var result = new Dictionary<Guid, OrderCashSettlement>();
        foreach (System.Data.DataRow row in table.Rows)
        {
            if (!Guid.TryParse(Convert.ToString(row["PaymentGuid"]), out var paymentGuid))
            {
                continue;
            }

            result[paymentGuid] = new OrderCashSettlement(
                row["CashTenderedAmount"] is decimal tendered ? tendered : null,
                Convert.ToDecimal(row["CashChangeAmount"], System.Globalization.CultureInfo.InvariantCulture));
        }

        return result;
    }
}
