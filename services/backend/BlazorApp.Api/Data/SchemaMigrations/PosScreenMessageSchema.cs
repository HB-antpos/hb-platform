namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 收银屏消息（迁移 20261209.001-pos-screen-message）：总部 / 店长在员工 App 给门店收银设备发文字和图片。
/// - PosScreenMessage：消息本体，一条只发一家分店；ClientRequestId 是发送幂等键（非空时唯一，过滤唯一索引）；
/// - PosScreenMessageDevice：TargetAllDevices = 0 时的目标设备；
/// - PosScreenMessageImage：图片（先申请直传、发送时才挂到消息上并签好下载地址）；
/// - PosScreenMessageReceipt：每条消息每台设备一行的回执（由 Hbpos.Api 写，SenderNotifiedAtUtc 由主后台推送任务写）；
/// - PosScreenMessageClient：哪些设备的收银程序已支持本功能（由 Hbpos.Api 写）。
/// 同时把两个权限码 PosMessages.View / PosMessages.Send 幂等写入 HbwebSysPermissions，不授予任何角色。
/// 只新建表，不触碰任何既有表；回退只需删除五张表并移除迁移账本行。实体不进 SqlSugarContext 的 tableTypes，也不进任何 InitTables。
/// 所有时间列都是 UTC 的 datetime2。
/// 错误号 53210–53215：53210 表缺失、53211 列签名、53212 主键、53213 CHECK、53214 索引、53215 权限码缺失。
/// 生产须显式执行 --schema=migrate，且要先于 POS API 与主 API 上线。
/// 含过滤唯一索引：脚本开头已 SET QUOTED_IDENTIFIER ON，手工用 sqlcmd 执行时不要去掉这一行。
/// </summary>
internal static class PosScreenMessageSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.PosScreenMessage', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[PosScreenMessage]
        (
            [Id] nvarchar(36) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [TargetAllDevices] bit NOT NULL,
            [Body] nvarchar(1000) NOT NULL,
            [IsUrgent] bit NOT NULL,
            [AckMode] nvarchar(16) NOT NULL,
            [ExpiresAtUtc] datetime2 NOT NULL,
            [SenderUserId] nvarchar(64) NOT NULL,
            [SenderName] nvarchar(100) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [RevokedAtUtc] datetime2 NULL,
            [RevokedBy] nvarchar(100) NULL,
            [ClientRequestId] nvarchar(64) NULL,
            CONSTRAINT [PK_PosScreenMessage] PRIMARY KEY CLUSTERED ([Id]),
            CONSTRAINT [CK_PosScreenMessage_AckMode] CHECK ([AckMode] IN (N'any', N'each'))
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosScreenMessage') AND [name] = N'IX_PosScreenMessage_Store'
    )
    BEGIN
        -- 收银端按门店拉「还没过期」的消息，员工 App 按门店翻列表。
        CREATE NONCLUSTERED INDEX [IX_PosScreenMessage_Store]
            ON [dbo].[PosScreenMessage] ([StoreCode], [ExpiresAtUtc] DESC);
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosScreenMessage') AND [name] = N'UX_PosScreenMessage_ClientRequestId'
    )
    BEGIN
        -- 发送幂等：同一个 ClientRequestId 只能落一条消息，并发重复提交由数据库兜住；为空的行不参与唯一性。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_PosScreenMessage_ClientRequestId]
            ON [dbo].[PosScreenMessage] ([ClientRequestId])
            WHERE [ClientRequestId] IS NOT NULL;
    END;

    IF OBJECT_ID(N'dbo.PosScreenMessageDevice', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[PosScreenMessageDevice]
        (
            [MessageId] nvarchar(36) NOT NULL,
            [DeviceCode] nvarchar(100) NOT NULL,
            CONSTRAINT [PK_PosScreenMessageDevice] PRIMARY KEY CLUSTERED ([MessageId], [DeviceCode])
        );
    END;

    IF OBJECT_ID(N'dbo.PosScreenMessageImage', N'U') IS NULL
    BEGIN
        -- MessageId 为 NULL = 已申请直传、还没随消息发出；DownloadUrl 在发送时签好，有效期盖过消息截止时间。
        CREATE TABLE [dbo].[PosScreenMessageImage]
        (
            [Id] nvarchar(36) NOT NULL,
            [MessageId] nvarchar(36) NULL,
            [ObjectKey] nvarchar(300) NOT NULL,
            [ContentType] nvarchar(64) NOT NULL,
            [SizeBytes] bigint NOT NULL,
            [Width] int NULL,
            [Height] int NULL,
            [SortOrder] int NOT NULL,
            [UploadedBy] nvarchar(64) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [DownloadUrl] nvarchar(2000) NULL,
            [DownloadUrlExpiresAtUtc] datetime2 NULL,
            CONSTRAINT [PK_PosScreenMessageImage] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosScreenMessageImage') AND [name] = N'IX_PosScreenMessageImage_Message'
    )
    BEGIN
        CREATE NONCLUSTERED INDEX [IX_PosScreenMessageImage_Message]
            ON [dbo].[PosScreenMessageImage] ([MessageId], [SortOrder]);
    END;

    IF OBJECT_ID(N'dbo.PosScreenMessageReceipt', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[PosScreenMessageReceipt]
        (
            [MessageId] nvarchar(36) NOT NULL,
            [DeviceCode] nvarchar(100) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [DeviceSystem] nvarchar(32) NULL,
            [DeliveredAtUtc] datetime2 NOT NULL,
            [AckedAtUtc] datetime2 NULL,
            [AckedByCashierId] nvarchar(64) NULL,
            [AckedByCashierName] nvarchar(100) NULL,
            [MinimizeCount] int NOT NULL CONSTRAINT [DF_PosScreenMessageReceipt_MinimizeCount] DEFAULT (0),
            [AppVersion] nvarchar(64) NULL,
            [SenderNotifiedAtUtc] datetime2 NULL,
            CONSTRAINT [PK_PosScreenMessageReceipt] PRIMARY KEY CLUSTERED ([MessageId], [DeviceCode])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosScreenMessageReceipt') AND [name] = N'IX_PosScreenMessageReceipt_Notify'
    )
    BEGIN
        -- 主后台的推送任务每轮扫「已确认、还没告诉发送人」的回执。
        CREATE NONCLUSTERED INDEX [IX_PosScreenMessageReceipt_Notify]
            ON [dbo].[PosScreenMessageReceipt] ([SenderNotifiedAtUtc], [AckedAtUtc]);
    END;

    IF OBJECT_ID(N'dbo.PosScreenMessageClient', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[PosScreenMessageClient]
        (
            [DeviceCode] nvarchar(100) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [DeviceSystem] nvarchar(32) NULL,
            [AppVersion] nvarchar(64) NULL,
            [FirstSeenAtUtc] datetime2 NOT NULL,
            [LastSeenAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_PosScreenMessageClient] PRIMARY KEY CLUSTERED ([DeviceCode])
        );
    END;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；默认不授予任何角色（生产手动授权）。
    -- 名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'POS 管理', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'PosMessages.View', N'查看收银屏消息',
             N'员工 App「收银屏消息」- 查看发给门店收银设备的消息和每台设备的回执'),
            (N'PosMessages.Send', N'发送收银屏消息',
             N'员工 App「收银屏消息」- 给门店收银设备发送、撤回消息')
        ) AS [wanted]([Code], [Name], [Description])
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HbwebSysPermissions] AS [existing] WHERE [existing].[Code] = [wanted].[Code]
        );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：五张表的列签名（类型 / 长度 / 可空性）、主键列、AckMode CHECK、四个索引（含幂等用的过滤唯一索引）
    // 必须精确匹配，权限码必须在库；不兼容结构只能由显式迁移修复，运行时绝不自动改写。
    // sys.columns.max_length：nvarchar 为字节数（字符数 * 2），datetime2 / bigint 为 8，int 为 4，bit 为 1。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.PosScreenMessage', N'U') IS NULL
   OR OBJECT_ID(N'dbo.PosScreenMessageDevice', N'U') IS NULL
   OR OBJECT_ID(N'dbo.PosScreenMessageImage', N'U') IS NULL
   OR OBJECT_ID(N'dbo.PosScreenMessageReceipt', N'U') IS NULL
   OR OBJECT_ID(N'dbo.PosScreenMessageClient', N'U') IS NULL
    THROW 53210, N'POS screen message tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.PosScreenMessage', N'Id', N'nvarchar', 72, 0),
      (N'dbo.PosScreenMessage', N'StoreCode', N'nvarchar', 100, 0),
      (N'dbo.PosScreenMessage', N'TargetAllDevices', N'bit', 1, 0),
      (N'dbo.PosScreenMessage', N'Body', N'nvarchar', 2000, 0),
      (N'dbo.PosScreenMessage', N'IsUrgent', N'bit', 1, 0),
      (N'dbo.PosScreenMessage', N'AckMode', N'nvarchar', 32, 0),
      (N'dbo.PosScreenMessage', N'ExpiresAtUtc', N'datetime2', 8, 0),
      (N'dbo.PosScreenMessage', N'SenderUserId', N'nvarchar', 128, 0),
      (N'dbo.PosScreenMessage', N'SenderName', N'nvarchar', 200, 0),
      (N'dbo.PosScreenMessage', N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.PosScreenMessage', N'RevokedAtUtc', N'datetime2', 8, 1),
      (N'dbo.PosScreenMessage', N'RevokedBy', N'nvarchar', 200, 1),
      (N'dbo.PosScreenMessage', N'ClientRequestId', N'nvarchar', 128, 1),
      (N'dbo.PosScreenMessageDevice', N'MessageId', N'nvarchar', 72, 0),
      (N'dbo.PosScreenMessageDevice', N'DeviceCode', N'nvarchar', 200, 0),
      (N'dbo.PosScreenMessageImage', N'Id', N'nvarchar', 72, 0),
      (N'dbo.PosScreenMessageImage', N'MessageId', N'nvarchar', 72, 1),
      (N'dbo.PosScreenMessageImage', N'ObjectKey', N'nvarchar', 600, 0),
      (N'dbo.PosScreenMessageImage', N'ContentType', N'nvarchar', 128, 0),
      (N'dbo.PosScreenMessageImage', N'SizeBytes', N'bigint', 8, 0),
      (N'dbo.PosScreenMessageImage', N'Width', N'int', 4, 1),
      (N'dbo.PosScreenMessageImage', N'Height', N'int', 4, 1),
      (N'dbo.PosScreenMessageImage', N'SortOrder', N'int', 4, 0),
      (N'dbo.PosScreenMessageImage', N'UploadedBy', N'nvarchar', 128, 0),
      (N'dbo.PosScreenMessageImage', N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.PosScreenMessageImage', N'DownloadUrl', N'nvarchar', 4000, 1),
      (N'dbo.PosScreenMessageImage', N'DownloadUrlExpiresAtUtc', N'datetime2', 8, 1),
      (N'dbo.PosScreenMessageReceipt', N'MessageId', N'nvarchar', 72, 0),
      (N'dbo.PosScreenMessageReceipt', N'DeviceCode', N'nvarchar', 200, 0),
      (N'dbo.PosScreenMessageReceipt', N'StoreCode', N'nvarchar', 100, 0),
      (N'dbo.PosScreenMessageReceipt', N'DeviceSystem', N'nvarchar', 64, 1),
      (N'dbo.PosScreenMessageReceipt', N'DeliveredAtUtc', N'datetime2', 8, 0),
      (N'dbo.PosScreenMessageReceipt', N'AckedAtUtc', N'datetime2', 8, 1),
      (N'dbo.PosScreenMessageReceipt', N'AckedByCashierId', N'nvarchar', 128, 1),
      (N'dbo.PosScreenMessageReceipt', N'AckedByCashierName', N'nvarchar', 200, 1),
      (N'dbo.PosScreenMessageReceipt', N'MinimizeCount', N'int', 4, 0),
      (N'dbo.PosScreenMessageReceipt', N'AppVersion', N'nvarchar', 128, 1),
      (N'dbo.PosScreenMessageReceipt', N'SenderNotifiedAtUtc', N'datetime2', 8, 1),
      (N'dbo.PosScreenMessageClient', N'DeviceCode', N'nvarchar', 200, 0),
      (N'dbo.PosScreenMessageClient', N'StoreCode', N'nvarchar', 100, 0),
      (N'dbo.PosScreenMessageClient', N'DeviceSystem', N'nvarchar', 64, 1),
      (N'dbo.PosScreenMessageClient', N'AppVersion', N'nvarchar', 128, 1),
      (N'dbo.PosScreenMessageClient', N'FirstSeenAtUtc', N'datetime2', 8, 0),
      (N'dbo.PosScreenMessageClient', N'LastSeenAtUtc', N'datetime2', 8, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL
       OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53211, N'POS screen message column signature is incompatible.', 1;

-- 主键：每张表的键列及顺序都要对得上（回执表的 (MessageId, DeviceCode) 是 POS API 按设备 upsert 的依据）。
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.PosScreenMessage', 1, N'Id', 1),
      (N'dbo.PosScreenMessageDevice', 1, N'MessageId', 2),
      (N'dbo.PosScreenMessageDevice', 2, N'DeviceCode', 2),
      (N'dbo.PosScreenMessageImage', 1, N'Id', 1),
      (N'dbo.PosScreenMessageReceipt', 1, N'MessageId', 2),
      (N'dbo.PosScreenMessageReceipt', 2, N'DeviceCode', 2),
      (N'dbo.PosScreenMessageClient', 1, N'DeviceCode', 1)
    ) expected([table_name], [key_ordinal], [column_name], [key_count])
    LEFT JOIN sys.key_constraints k
      ON k.[parent_object_id] = OBJECT_ID(expected.[table_name]) AND k.[type] = N'PK'
    LEFT JOIN sys.index_columns ic
      ON ic.[object_id] = k.[parent_object_id] AND ic.[index_id] = k.[unique_index_id]
     AND ic.[key_ordinal] = expected.[key_ordinal]
    LEFT JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE c.[name] IS NULL
       OR c.[name] <> expected.[column_name]
       OR (SELECT COUNT(*) FROM sys.index_columns kc
           WHERE kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
             AND kc.[key_ordinal] > 0) <> expected.[key_count]
)
    THROW 53212, N'POS screen message primary keys are incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE [name] = N'CK_PosScreenMessage_AckMode'
      AND [parent_object_id] = OBJECT_ID(N'dbo.PosScreenMessage')
      AND [is_disabled] = 0)
    THROW 53213, N'POS screen message ack mode check constraint is missing or disabled.', 1;

-- 索引：名称、键列及顺序都要对得上；幂等索引还必须唯一并带 [ClientRequestId] IS NOT NULL 过滤条件。
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.PosScreenMessage', N'IX_PosScreenMessage_Store', 1, N'StoreCode'),
      (N'dbo.PosScreenMessage', N'IX_PosScreenMessage_Store', 2, N'ExpiresAtUtc'),
      (N'dbo.PosScreenMessage', N'UX_PosScreenMessage_ClientRequestId', 1, N'ClientRequestId'),
      (N'dbo.PosScreenMessageImage', N'IX_PosScreenMessageImage_Message', 1, N'MessageId'),
      (N'dbo.PosScreenMessageImage', N'IX_PosScreenMessageImage_Message', 2, N'SortOrder'),
      (N'dbo.PosScreenMessageReceipt', N'IX_PosScreenMessageReceipt_Notify', 1, N'SenderNotifiedAtUtc'),
      (N'dbo.PosScreenMessageReceipt', N'IX_PosScreenMessageReceipt_Notify', 2, N'AckedAtUtc')
    ) expected([table_name], [index_name], [key_ordinal], [column_name])
    LEFT JOIN sys.indexes i
      ON i.[object_id] = OBJECT_ID(expected.[table_name]) AND i.[name] = expected.[index_name] AND i.[is_disabled] = 0
    LEFT JOIN sys.index_columns ic
      ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = expected.[key_ordinal]
    LEFT JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE c.[name] IS NULL OR c.[name] <> expected.[column_name]
)
   OR NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.PosScreenMessage')
      AND i.[name] = N'UX_PosScreenMessage_ClientRequestId'
      AND i.[is_unique] = 1
      AND i.[has_filter] = 1
      AND CHARINDEX(N'[ClientRequestId] IS NOT NULL', i.[filter_definition]) > 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = 1
)
    THROW 53214, N'POS screen message indexes are incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译，会直接报「对象名无效」。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF (SELECT COUNT(DISTINCT [Code]) FROM [dbo].[HbwebSysPermissions]
        WHERE [IsDeleted] = 0 AND [Code] IN (N'PosMessages.View', N'PosMessages.Send')) <> 2
        THROW 53215, N'POS screen message permission codes are missing.', 1;
END;
""";
}
