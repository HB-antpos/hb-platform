using BlazorApp.Api.Data;
using Microsoft.Data.SqlClient;
using SqlSugar;

namespace BlazorApp.Api.Features.PosReceipts;

/// <summary>
/// 收银机随订单上传登记的顾客在线小票令牌（POSM 库 dbo.POSM_ReceiptDeviceLink，一张订单最多一行）。
/// 表由收银后端启动时建、也只由收银后端写入；主 API 只读它，外加员工「重新生成链接」时把它一并撤销。
/// </summary>
public sealed record PosReceiptDeviceLink(string OrderGuid, DateTime CreatedAtUtc, DateTime? RevokedAtUtc);

public interface IPosReceiptDeviceLinkStore
{
    /// <summary>按令牌哈希找登记行；没有（或收银后端还没部署、表不存在）返回 null。</summary>
    Task<PosReceiptDeviceLink?> FindByTokenHashAsync(string tokenHash, CancellationToken cancellationToken);

    /// <summary>撤销某张订单的收银机令牌；没有登记行或表不存在时什么都不做。</summary>
    Task RevokeForOrderAsync(string orderGuid, DateTime revokedAtUtc, CancellationToken cancellationToken);
}

public static class PosReceiptDeviceLinkRules
{
    /// <summary>
    /// 收银机令牌是否仍可打开小票：未撤销，且登记至今不超过链接有效天数。
    /// 有效期与员工生成的链接同一个配置（PosReceipt:LinkLifetimeDays），登记表里不另存到期时间，
    /// 这样调整配置对存量令牌同样生效。
    /// </summary>
    public static bool IsUsable(PosReceiptDeviceLink link, DateTime nowUtc, int lifetimeDays) =>
        link.RevokedAtUtc is null && link.CreatedAtUtc.AddDays(lifetimeDays) > nowUtc;
}

internal sealed class PosmReceiptDeviceLinkStore : IPosReceiptDeviceLinkStore
{
    internal const string FindSql = """
        SELECT TOP (1) [OrderGuid], [CreatedAtUtc], [RevokedAtUtc]
        FROM [dbo].[POSM_ReceiptDeviceLink]
        WHERE [TokenHash] = @TokenHash;
        """;

    internal const string RevokeSql = """
        UPDATE [dbo].[POSM_ReceiptDeviceLink]
        SET [RevokedAtUtc] = @RevokedAtUtc
        WHERE [OrderGuid] = @OrderGuid AND [RevokedAtUtc] IS NULL;
        """;

    /// <summary>SQL Server「对象名无效」：收银后端尚未部署新版本、表还没建出来。</summary>
    private const int InvalidObjectNameError = 208;

    private readonly POSMSqlSugarContext _posm;
    private readonly ILogger<PosmReceiptDeviceLinkStore> _logger;

    public PosmReceiptDeviceLinkStore(POSMSqlSugarContext posm, ILogger<PosmReceiptDeviceLinkStore> logger)
    {
        _posm = posm;
        _logger = logger;
    }

    public async Task<PosReceiptDeviceLink?> FindByTokenHashAsync(string tokenHash, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            // 只取三列一行，直接读 DataTable：不经实体映射，列类型对不上时也是在这里明确报错。
            var table = await _posm.Db.Ado.GetDataTableAsync(
                FindSql, new SugarParameter("@TokenHash", tokenHash));
            if (table.Rows.Count == 0)
            {
                return null;
            }

            var row = table.Rows[0];
            return row["OrderGuid"] is string { Length: > 0 } orderGuid
                ? new PosReceiptDeviceLink(
                    orderGuid,
                    Convert.ToDateTime(row["CreatedAtUtc"], System.Globalization.CultureInfo.InvariantCulture),
                    row["RevokedAtUtc"] is DateTime revokedAtUtc ? revokedAtUtc : null)
                : null;
        }
        catch (Exception ex) when (IsTableMissing(ex))
        {
            // 只吞「表不存在」这一种：主 API 先于收银后端上线时公开接口不能因此 500。
            // 其余数据库错误照常上抛，客人页面会提示稍后重试，而不是误报「链接已失效」。
            _logger.LogWarning("POS receipt device link table is missing; device tokens are treated as not found");
            return null;
        }
    }

    public async Task RevokeForOrderAsync(string orderGuid, DateTime revokedAtUtc, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            await _posm.Db.Ado.ExecuteCommandAsync(
                RevokeSql,
                new SugarParameter("@OrderGuid", orderGuid),
                new SugarParameter("@RevokedAtUtc", revokedAtUtc));
        }
        catch (Exception ex) when (IsTableMissing(ex))
        {
            _logger.LogWarning("POS receipt device link table is missing; nothing to revoke for {OrderGuid}", orderGuid);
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
