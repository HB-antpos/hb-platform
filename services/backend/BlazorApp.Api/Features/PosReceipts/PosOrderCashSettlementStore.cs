using BlazorApp.Api.Data;
using Microsoft.Data.SqlClient;
using SqlSugar;

namespace BlazorApp.Api.Features.PosReceipts;

/// <summary>
/// 一张订单的现金实收与找零（POSM 库 dbo.POSM_OrderCashSettlement，一张订单最多一行）。
/// 表由收银后端启动时建、也只由收银后端在订单上传时写入；主 API 只读它，用来在在线小票上打印找零。
/// CashTenderedAmount 证明不了时为 null：小票只印找零、不印实收。
/// </summary>
public sealed record PosOrderCashSettlement(decimal? CashTenderedAmount, decimal CashChangeAmount);

public interface IPosOrderCashSettlementStore
{
    /// <summary>按订单号读现金结算；没有存过、表不存在或读取出错都返回 null（小票照常打开，只是不印找零）。</summary>
    Task<PosOrderCashSettlement?> FindAsync(string orderGuid, CancellationToken cancellationToken);
}

internal sealed class PosmOrderCashSettlementStore : IPosOrderCashSettlementStore
{
    internal const string FindSql = """
        SELECT TOP (1) [CashTenderedAmount], [CashChangeAmount]
        FROM [dbo].[POSM_OrderCashSettlement]
        WHERE [OrderGuid] = @OrderGuid;
        """;

    /// <summary>SQL Server「对象名无效」：收银后端尚未部署新版本、表还没建出来。</summary>
    private const int InvalidObjectNameError = 208;

    private readonly POSMSqlSugarContext _posm;
    private readonly ILogger<PosmOrderCashSettlementStore> _logger;

    public PosmOrderCashSettlementStore(POSMSqlSugarContext posm, ILogger<PosmOrderCashSettlementStore> logger)
    {
        _posm = posm;
        _logger = logger;
    }

    public async Task<PosOrderCashSettlement?> FindAsync(string orderGuid, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            // 只取两列一行，直接读 DataTable：不经实体映射，也不让 CodeFirst 接触这张表。
            var table = await _posm.Db.Ado.GetDataTableAsync(
                FindSql, new SugarParameter("@OrderGuid", orderGuid));
            if (table.Rows.Count == 0)
            {
                return null;
            }

            var row = table.Rows[0];
            return new PosOrderCashSettlement(
                row["CashTenderedAmount"] is decimal tendered ? tendered : null,
                Convert.ToDecimal(row["CashChangeAmount"], System.Globalization.CultureInfo.InvariantCulture));
        }
        catch (Exception ex) when (IsTableMissing(ex))
        {
            // 主 API 先于收银后端上线时表还不存在：按没有找零处理，不记异常堆栈。
            _logger.LogWarning("POS order cash settlement table is missing; receipts are rendered without change");
            return null;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 找零只是小票上的两行，读失败不能让整张小票打不开。
            _logger.LogWarning(ex, "Loading POS order cash settlement failed for {OrderGuid}", orderGuid);
            return null;
        }
    }

    private static bool IsTableMissing(Exception exception)
    {
        for (var current = exception; current is not null; current = current.InnerException)
        {
            if (current is SqlException { Number: InvalidObjectNameError })
            {
                return true;
            }
        }

        return false;
    }
}
