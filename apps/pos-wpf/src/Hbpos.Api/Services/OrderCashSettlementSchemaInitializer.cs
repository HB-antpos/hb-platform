namespace Hbpos.Api.Services;

public interface IOrderCashSettlementSchemaInitializer
{
    Task InitializeAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// 启动时幂等创建 POSM_OrderCashSettlement（订单的现金实收 / 找零）。复用日结的 SQL 执行器（同一个 POSM 库）。
/// 一张订单最多一行：数值由收银机在收款时记下、随订单上传带上来。
/// 单独建表而不是给 sales_order 加列：sales_order 是旧收银系统共用的表，这里不改它的结构。
/// 主 API 的在线小票按 OrderGuid 读这张表（与订单同库），所以表结构改动要同步主 API 的读取 SQL。
/// 同一批里还建 POSM_InstallmentPaymentCashSettlement（分期首付 / 还款的现金实收 / 找零，一笔付款最多一行）：
/// InstallmentPayment 表主后台也在维护，同样不往上加列。
/// </summary>
public sealed class SqlSugarOrderCashSettlementSchemaInitializer(
    IDailyCloseSchemaSqlExecutor sqlExecutor) : IOrderCashSettlementSchemaInitializer
{
    internal const string EnsureTableSql = """
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        -- 多实例同时启动时用应用锁串行化建表。
        DECLARE @SchemaLockResult INT;
        EXEC @SchemaLockResult = sys.sp_getapplock
            @Resource = N'Hbpos.OrderCashSettlement.Schema.v1',
            @LockMode = N'Exclusive',
            @LockOwner = N'Transaction',
            @LockTimeout = 60000;
        IF @SchemaLockResult < 0
            THROW 51000, 'Could not acquire the order cash settlement schema lock.', 1;

        IF OBJECT_ID(N'[dbo].[POSM_OrderCashSettlement]', N'U') IS NULL
        BEGIN
            CREATE TABLE [dbo].[POSM_OrderCashSettlement] (
                [OrderGuid] NVARCHAR(50) NOT NULL CONSTRAINT [PK_POSM_OrderCashSettlement] PRIMARY KEY,
                [StoreCode] NVARCHAR(32) NOT NULL,
                [DeviceCode] NVARCHAR(64) NOT NULL,
                [CashTenderedAmount] DECIMAL(18, 2) NULL,
                [CashChangeAmount] DECIMAL(18, 2) NOT NULL,
                [CreatedAtUtc] DATETIME2(7) NOT NULL CONSTRAINT [DF_POSM_OrderCashSettlement_CreatedAtUtc] DEFAULT (SYSUTCDATETIME())
            );
        END;

        IF OBJECT_ID(N'[dbo].[POSM_InstallmentPaymentCashSettlement]', N'U') IS NULL
        BEGIN
            CREATE TABLE [dbo].[POSM_InstallmentPaymentCashSettlement] (
                [PaymentGuid] NVARCHAR(36) NOT NULL CONSTRAINT [PK_POSM_InstallmentPaymentCashSettlement] PRIMARY KEY,
                [InstallmentGuid] NVARCHAR(36) NOT NULL,
                [CashTenderedAmount] DECIMAL(18, 2) NULL,
                [CashChangeAmount] DECIMAL(18, 2) NOT NULL,
                [CreatedAtUtc] DATETIME2(7) NOT NULL CONSTRAINT [DF_POSM_InstallmentPaymentCashSettlement_CreatedAtUtc] DEFAULT (SYSUTCDATETIME())
            );
            -- 分期详情按分期单号一次读出全部付款的找零。
            CREATE INDEX [IX_POSM_InstallmentPaymentCashSettlement_InstallmentGuid]
                ON [dbo].[POSM_InstallmentPaymentCashSettlement] ([InstallmentGuid]);
        END;

        COMMIT TRANSACTION;
        """;

    public Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        return sqlExecutor.ExecuteAsync(EnsureTableSql, cancellationToken);
    }
}
