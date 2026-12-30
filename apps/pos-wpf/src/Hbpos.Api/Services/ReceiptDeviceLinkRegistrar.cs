using BlazorApp.Shared.Constants;
using Hbpos.Api.Data;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Logging;
using SqlSugar;

namespace Hbpos.Api.Services;

/// <summary>
/// 登记收银机随订单上传带来的顾客在线小票令牌。
/// 这是订单同步的旁路：订单入库后才调用，任何失败都只记日志、绝不抛出，
/// 不能让已入库的订单因为小票令牌变成同步失败（客户端会无限重试）。最坏结果只是这一张单的二维码打不开。
/// </summary>
public interface IReceiptDeviceLinkRegistrar
{
    Task TryRegisterAsync(OrderSyncRequest request, CancellationToken cancellationToken);
}

public interface IReceiptDeviceLinkStore
{
    /// <summary>
    /// 订单存在、属于这家店这台设备、且还没有登记过令牌时插入一行；返回是否真的插入了。
    /// </summary>
    Task<bool> InsertIfAbsentAsync(
        Guid orderGuid,
        string tokenHash,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken);
}

public sealed class ReceiptDeviceLinkRegistrar(
    IReceiptDeviceLinkStore store,
    ILogger<ReceiptDeviceLinkRegistrar>? logger = null) : IReceiptDeviceLinkRegistrar
{
    public async Task TryRegisterAsync(OrderSyncRequest request, CancellationToken cancellationToken)
    {
        // 旧收银端、没开功能的收银端都不带令牌：直接跳过，不产生任何数据库访问。
        if (string.IsNullOrWhiteSpace(request.ReceiptShareToken))
        {
            return;
        }

        // 令牌是可以打开小票的凭据：日志里只写订单号，永远不写令牌本身。
        if (!PosReceiptTokenFormat.TryNormalize(request.ReceiptShareToken, out var token))
        {
            logger?.LogWarning(
                "ReceiptDeviceLink token ignored orderGuid={OrderGuid} reason=invalid-format",
                request.OrderGuid);
            return;
        }

        try
        {
            var inserted = await store.InsertIfAbsentAsync(
                request.OrderGuid,
                PosReceiptTokenFormat.Hash(token),
                request.StoreCode.Trim(),
                request.DeviceCode.Trim(),
                cancellationToken);
            if (inserted)
            {
                logger?.LogInformation(
                    "ReceiptDeviceLink registered orderGuid={OrderGuid} store={StoreCode} device={DeviceCode}",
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
                "ReceiptDeviceLink register failed orderGuid={OrderGuid}",
                request.OrderGuid);
        }
    }
}

public sealed class SqlSugarReceiptDeviceLinkStore(HbposSqlSugarContext dbContext) : IReceiptDeviceLinkStore
{
    // 关键逻辑：一条语句里同时完成三件事——
    // 1) 幂等：同一订单已登记过就什么都不做（重试上传不会换令牌）；
    // 2) 归属校验：订单必须已入库，且就是这家店这台设备的单。「订单已存在」的重试路径也会走到这里，
    //    没有这个条件的话，一台设备拿着别店的订单号重发一次同步请求，就能给别人的订单挂上自己的令牌；
    // 3) 读订单用已提交读：连接级 NOLOCK 可能读到别的事务尚未提交、随后回滚的订单行。
    internal const string InsertIfAbsentSql = """
        INSERT INTO [dbo].[POSM_ReceiptDeviceLink] ([OrderGuid], [TokenHash], [StoreCode], [DeviceCode], [CreatedAtUtc])
        SELECT @OrderGuid, @TokenHash, @StoreCode, @DeviceCode, SYSUTCDATETIME()
        WHERE NOT EXISTS (
                SELECT 1 FROM [dbo].[POSM_ReceiptDeviceLink] WITH (UPDLOCK, HOLDLOCK)
                WHERE [OrderGuid] = @OrderGuid)
          AND EXISTS (
                SELECT 1 FROM [dbo].[sales_order] WITH (READCOMMITTED)
                WHERE [OrderGuid] = @OrderGuid
                  AND [BranchCode] = @StoreCode
                  AND [DeviceCode] = @DeviceCode);
        """;

    public async Task<bool> InsertIfAbsentAsync(
        Guid orderGuid,
        string tokenHash,
        string storeCode,
        string deviceCode,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var affected = await dbContext.PosmDb.Ado.ExecuteCommandAsync(
            InsertIfAbsentSql,
            new SugarParameter("@OrderGuid", orderGuid.ToString("D")),
            new SugarParameter("@TokenHash", tokenHash),
            new SugarParameter("@StoreCode", storeCode),
            new SugarParameter("@DeviceCode", deviceCode));
        return affected == 1;
    }
}
