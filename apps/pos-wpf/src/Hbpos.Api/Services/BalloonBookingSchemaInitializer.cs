namespace Hbpos.Api.Services;

public interface IBalloonBookingSchemaInitializer
{
    Task InitializeAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// 启动时幂等创建气球充气预定的两张表（POSM 库）。复用日结的 SQL 执行器（同一个库）。
/// - POSM_BalloonBooking：预定本体，一张订单最多一个没取消的预定（筛选唯一索引兜住并发登记）；
/// - POSM_BalloonBookingEvent：每次登记 / 延后 / 改时间 / 完成 / 恢复 / 取消 / 补打各一行，不含顾客姓名和电话；
///   ActionGuid 唯一，收银机重发同一次点击时靠它识别。
/// 所有时间列都是 UTC。
/// </summary>
public sealed class SqlSugarBalloonBookingSchemaInitializer(
    IDailyCloseSchemaSqlExecutor sqlExecutor) : IBalloonBookingSchemaInitializer
{
    internal const string EnsureTableSql = """
        SET XACT_ABORT ON;
        BEGIN TRANSACTION;

        -- 多实例同时启动时用应用锁串行化建表。
        DECLARE @SchemaLockResult INT;
        EXEC @SchemaLockResult = sys.sp_getapplock
            @Resource = N'Hbpos.BalloonBooking.Schema.v1',
            @LockMode = N'Exclusive',
            @LockOwner = N'Transaction',
            @LockTimeout = 60000;
        IF @SchemaLockResult < 0
            THROW 51000, 'Could not acquire the balloon booking schema lock.', 1;

        IF OBJECT_ID(N'[dbo].[POSM_BalloonBooking]', N'U') IS NULL
        BEGIN
            CREATE TABLE [dbo].[POSM_BalloonBooking] (
                [BookingGuid] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_POSM_BalloonBooking] PRIMARY KEY NONCLUSTERED,
                [StoreCode] NVARCHAR(32) NOT NULL,
                -- 只记录、不校验订单是否存在：断网时订单可能比预定晚上传。
                [OrderGuid] UNIQUEIDENTIFIER NOT NULL,
                [OrderNo] NVARCHAR(64) NOT NULL,
                [PickupAtUtc] DATETIME2(3) NOT NULL,
                [TimeZoneId] NVARCHAR(64) NOT NULL,
                [CustomerName] NVARCHAR(40) NOT NULL,
                [CustomerPhone] NVARCHAR(16) NOT NULL,
                [Note] NVARCHAR(80) NULL,
                [ItemsJson] NVARCHAR(MAX) NOT NULL,
                [OrderTotal] DECIMAL(18,2) NULL,
                [Status] NVARCHAR(16) NOT NULL,
                [ScheduledAtUtc] DATETIME2(3) NOT NULL,
                [SnoozedUntilUtc] DATETIME2(3) NULL,
                [CancelReason] NVARCHAR(24) NULL,
                [Revision] INT NOT NULL,
                [CreatedAtUtc] DATETIME2(3) NOT NULL,
                [CreatedByDeviceCode] NVARCHAR(64) NOT NULL,
                [CreatedByCashierId] NVARCHAR(64) NOT NULL,
                [CreatedByCashierName] NVARCHAR(128) NOT NULL,
                [UpdatedAtUtc] DATETIME2(3) NOT NULL,
                [UpdatedByDeviceCode] NVARCHAR(64) NOT NULL,
                [UpdatedByCashierId] NVARCHAR(64) NULL,
                [UpdatedByCashierName] NVARCHAR(128) NULL,
                -- 取货 90 天后清空姓名、电话的时间；NULL = 还没清。
                [PersonalDataClearedAtUtc] DATETIME2(3) NULL,
                CONSTRAINT [CK_POSM_BalloonBooking_Status]
                    CHECK ([Status] IN (N'Pending', N'Completed', N'Cancelled')),
                CONSTRAINT [CK_POSM_BalloonBooking_CancelReason]
                    CHECK ([CancelReason] IS NULL OR [CancelReason] IN (N'CustomerDeclined', N'WrongEntry', N'Duplicate', N'Other'))
            );
        END;

        -- 收银机轮询：本店 + 待充气 + 取货时间范围。
        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_BalloonBooking]', N'U')
              AND [name] = N'IX_POSM_BalloonBooking_StoreStatusPickup')
        BEGIN
            CREATE CLUSTERED INDEX [IX_POSM_BalloonBooking_StoreStatusPickup]
                ON [dbo].[POSM_BalloonBooking] ([StoreCode], [Status], [PickupAtUtc]);
        END;

        -- 一张订单只能有一个没取消的预定；取消后可以重新登记。
        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_BalloonBooking]', N'U')
              AND [name] = N'UX_POSM_BalloonBooking_ActiveOrder')
        BEGIN
            CREATE UNIQUE INDEX [UX_POSM_BalloonBooking_ActiveOrder]
                ON [dbo].[POSM_BalloonBooking] ([StoreCode], [OrderGuid])
                WHERE [Status] <> N'Cancelled';
        END;

        -- 每天清理到期的姓名、电话时用；只收还没清的行。
        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_BalloonBooking]', N'U')
              AND [name] = N'IX_POSM_BalloonBooking_PersonalData')
        BEGIN
            CREATE INDEX [IX_POSM_BalloonBooking_PersonalData]
                ON [dbo].[POSM_BalloonBooking] ([PickupAtUtc])
                WHERE [PersonalDataClearedAtUtc] IS NULL;
        END;

        IF OBJECT_ID(N'[dbo].[POSM_BalloonBookingEvent]', N'U') IS NULL
        BEGIN
            CREATE TABLE [dbo].[POSM_BalloonBookingEvent] (
                [Id] BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT [PK_POSM_BalloonBookingEvent] PRIMARY KEY,
                [BookingGuid] UNIQUEIDENTIFIER NOT NULL,
                [ActionGuid] UNIQUEIDENTIFIER NOT NULL,
                [StoreCode] NVARCHAR(32) NOT NULL,
                [EventType] NVARCHAR(16) NOT NULL,
                -- 以下四列是这次操作之后的值。
                [Revision] INT NOT NULL,
                [PickupAtUtc] DATETIME2(3) NOT NULL,
                [SnoozedUntilUtc] DATETIME2(3) NULL,
                [CancelReason] NVARCHAR(24) NULL,
                [DeviceCode] NVARCHAR(64) NOT NULL,
                [CashierId] NVARCHAR(64) NULL,
                [CashierName] NVARCHAR(128) NULL,
                [CreatedAtUtc] DATETIME2(3) NOT NULL,
                CONSTRAINT [CK_POSM_BalloonBookingEvent_EventType]
                    CHECK ([EventType] IN (N'Created', N'Completed', N'Reopened', N'Snoozed', N'Rescheduled', N'Cancelled', N'Reprinted'))
            );
        END;

        IF NOT EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'[dbo].[POSM_BalloonBookingEvent]', N'U')
              AND [name] = N'UX_POSM_BalloonBookingEvent_Action')
        BEGIN
            CREATE UNIQUE INDEX [UX_POSM_BalloonBookingEvent_Action]
                ON [dbo].[POSM_BalloonBookingEvent] ([BookingGuid], [ActionGuid]);
        END;

        COMMIT TRANSACTION;
        """;

    public Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        return sqlExecutor.ExecuteAsync(EnsureTableSql, cancellationToken);
    }
}
