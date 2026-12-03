namespace Hbpos.Api.Services;

public interface IReceiptDeviceLinkSchemaInitializer
{
    Task InitializeAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// 启动时幂等创建 POSM_ReceiptDeviceLink（收银机登记的顾客在线小票令牌）。复用日结的 SQL 执行器（同一个 POSM 库）。
/// 一张订单最多一行：令牌由收银机本机派生、随订单上传带上来，这里只存它的 SHA-256 哈希，库泄露也还原不出可用链接。
/// 主 API 的公开小票接口按 TokenHash 查这张表（与订单同库），所以表结构改动要同步主 API 的读取 SQL。
/// </summary>
public sealed class SqlSugarReceiptDeviceLinkSchemaInitializer(
    IDailyCloseSchemaSqlExecutor sqlExecutor) : IReceiptDeviceLinkSchemaInitializer
{
    internal const string EnsureTableSql = """
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        -- 多实例同时启动时用应用锁串行化建表。
        DECLARE @SchemaLockResult INT;
        EXEC @SchemaLockResult = sys.sp_getapplock
            @Resource = N'Hbpos.ReceiptDeviceLink.Schema.v1',
            @LockMode = N'Exclusive',
            @LockOwner = N'Transaction',
            @LockTimeout = 60000;
        IF @SchemaLockResult < 0
            THROW 51000, 'Could not acquire the receipt device link schema lock.', 1;

        IF OBJECT_ID(N'[dbo].[POSM_ReceiptDeviceLink]', N'U') IS NULL
        BEGIN
            CREATE TABLE [dbo].[POSM_ReceiptDeviceLink] (
                [OrderGuid] NVARCHAR(50) NOT NULL CONSTRAINT [PK_POSM_ReceiptDeviceLink] PRIMARY KEY,
                [TokenHash] NVARCHAR(64) NOT NULL,
                [StoreCode] NVARCHAR(32) NOT NULL,
                [DeviceCode] NVARCHAR(64) NOT NULL,
                [CreatedAtUtc] DATETIME2(7) NOT NULL CONSTRAINT [DF_POSM_ReceiptDeviceLink_CreatedAtUtc] DEFAULT (SYSUTCDATETIME()),
                [RevokedAtUtc] DATETIME2(7) NULL
            );
        END;

        -- 公开接口按哈希查到至多一行。
        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_ReceiptDeviceLink]', N'U')
              AND [name] = N'UX_POSM_ReceiptDeviceLink_TokenHash')
        BEGIN
            CREATE UNIQUE INDEX [UX_POSM_ReceiptDeviceLink_TokenHash]
                ON [dbo].[POSM_ReceiptDeviceLink] ([TokenHash]);
        END;

        COMMIT TRANSACTION;
        """;

    public Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        return sqlExecutor.ExecuteAsync(EnsureTableSql, cancellationToken);
    }
}
