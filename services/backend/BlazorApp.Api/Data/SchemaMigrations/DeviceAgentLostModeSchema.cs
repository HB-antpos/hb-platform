namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「查找设备 · 丢失模式」（迁移 20261207.001-device-agent-lost-mode）：
/// 1. 新建 dbo.DeviceAgentLostCase（丢失案件，一台平板最多一个开着的，靠过滤唯一索引兜住并发标记）
///    与 dbo.DeviceAgentLostEvent（案件事件流水，只增不改）。
/// 2. dbo.DeviceAgentLocation 加一个可空列 LostCaseId bigint 和一个过滤索引。只加可空列、不回填：
///    存量位置行为空，等于「不属于任何丢失案件」，保留 90 天的规则不变。
/// 3. 新权限码 DeviceRegistration.DeviceAgent.LostMode（标记 / 解除丢失）与 DeviceRegistration.DeviceAgent.ViewLostPin（看解锁 PIN）
///    幂等写入 HbwebSysPermissions，不授予任何角色（生产手动授权；超级管理员按现有设计自动拥有）。
/// 解锁 PIN 只以 DataProtection 密文存在 DeviceAgentLostCase.PinCipher，结案时清空；密钥环沿用主后台现有配置，库里从不出现明文。
/// 回退 = 先回滚主 API 镜像，再 DROP 过滤索引与 LostCaseId 列、DROP 两张新表、删除两条权限行并移除迁移账本行
/// （旧版主 API 不读这一列，留着也无害；但有开着的案件时别回退：旧版不下发 lostMode，平板会维持丢失状态、总部没有入口解除）。
/// DeviceAgentLocation 缺列时心跳写位置会失败，所以生产须先显式执行 --schema=migrate，再发新版主 API。
/// 实体不进 SqlSugarContext 的自动建表清单。含过滤索引：手工用 sqlcmd 执行必须加 -I（QUOTED_IDENTIFIER ON）。
/// 错误号区间 54980–54989：54980 前置表缺失、54981–54983 案件表、54984–54986 事件表、54987–54988 位置表新列与索引、54989 集成测试自检。
/// </summary>
internal static class DeviceAgentLostModeSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

IF OBJECT_ID(N'dbo.DeviceAgentLocation', N'U') IS NULL
    THROW 54980, N'Device agent location table is missing; apply 20261206.002-device-agent-location first.', 1;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentLostCase', N'U') IS NULL
    BEGIN
        -- 一个丢失案件一行。Status：OPEN 丢失中 / RELEASING 已点「已找回」、等平板确认 / CLOSED 已结案；IsOpen 在前两种状态都是 1。
        -- PinCipher 是解锁 PIN 的密文，平板确认清掉 PIN、案件结案时置空。
        CREATE TABLE [dbo].[DeviceAgentLostCase]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [IsOpen] bit NOT NULL,
            [Status] nvarchar(12) NOT NULL,
            [ReasonCode] nvarchar(20) NOT NULL,
            [ReasonNote] nvarchar(200) NULL,
            [ContactPhone] nvarchar(30) NOT NULL,
            [Message] nvarchar(200) NOT NULL,
            [Rev] int NOT NULL,
            [PinCipher] nvarchar(max) NULL,
            [PinAppliedAtUtc] datetime2 NULL,
            [LockedAtUtc] datetime2 NULL,
            [AutoPhoto] bit NOT NULL CONSTRAINT [DF_DeviceAgentLostCase_AutoPhoto] DEFAULT(0),
            [AutoPhotoUntilUtc] datetime2 NULL,
            [LastAutoPhotoAtUtc] datetime2 NULL,
            [AutoPhotoCheckedAtUtc] datetime2 NULL,
            [LastContactAtUtc] datetime2 NULL,
            [LastReconnectAtUtc] datetime2 NULL,
            [ReconnectCount] int NOT NULL CONSTRAINT [DF_DeviceAgentLostCase_ReconnectCount] DEFAULT(0),
            [ReconnectUnacknowledged] bit NOT NULL CONSTRAINT [DF_DeviceAgentLostCase_ReconnectUnacknowledged] DEFAULT(0),
            [LastLocationSeq] bigint NOT NULL CONSTRAINT [DF_DeviceAgentLostCase_LastLocationSeq] DEFAULT(0),
            [MarkedBy] nvarchar(100) NOT NULL,
            [MarkedAtUtc] datetime2 NOT NULL,
            [FoundBy] nvarchar(100) NULL,
            [FoundAtUtc] datetime2 NULL,
            [FoundReason] nvarchar(20) NULL,
            [FoundNote] nvarchar(200) NULL,
            [ClosedAtUtc] datetime2 NULL,
            [RetainUntilUtc] datetime2 NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentLostCase_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentLostCase] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentLostCase')
          AND [name] = N'UX_DeviceAgentLostCase_OpenDevice'
    )
    BEGIN
        -- 一台平板最多一个开着的案件：两个人同时点「标记丢失」时，靠它挡住第二个。取「这台平板开着的案件」也走它。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentLostCase_OpenDevice]
            ON [dbo].[DeviceAgentLostCase] ([DeviceRowId])
            WHERE [IsOpen] = 1;
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentLostEvent', N'U') IS NULL
    BEGIN
        -- 案件事件流水，只增不改：谁、什么时候做了什么（标记、改留言、看 PIN、重新联网、自动拍照、已找回、结案……）。
        -- CommandId 只有自动拍照、解除重置密码这类事件有值，用来从指令找回案件。
        CREATE TABLE [dbo].[DeviceAgentLostEvent]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [CaseId] bigint NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [EventType] nvarchar(30) NOT NULL,
            [Actor] nvarchar(100) NOT NULL,
            [ClientIp] nvarchar(50) NULL,
            [CommandId] bigint NULL,
            [Detail] nvarchar(400) NULL,
            [AtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_DeviceAgentLostEvent] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentLostEvent')
          AND [name] = N'IX_DeviceAgentLostEvent_Case'
    )
    BEGIN
        -- 案件详情按案件取事件时间线。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentLostEvent_Case]
            ON [dbo].[DeviceAgentLostEvent] ([CaseId], [AtUtc]);
    END;

    -- COL_LENGTH 判断保证重复执行是空操作；同名列已存在时保持原列不动，由 VerifySql 校验签名。
    IF COL_LENGTH(N'dbo.DeviceAgentLocation', N'LostCaseId') IS NULL
        ALTER TABLE [dbo].[DeviceAgentLocation] ADD [LostCaseId] bigint NULL;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation')
          AND [name] = N'IX_DeviceAgentLocation_LostCase'
    )
    BEGIN
        -- 丢失期间的轨迹按案件取、按案件清。过滤掉平时的位置行，索引只有丢失期间那几行。
        -- 新列与索引在同一批里，用 EXEC 推迟到加列之后再编译。
        EXEC(N'CREATE NONCLUSTERED INDEX [IX_DeviceAgentLocation_LostCase]
            ON [dbo].[DeviceAgentLocation] ([LostCaseId], [CapturedAtUtc])
            WHERE [LostCaseId] IS NOT NULL;');
    END;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；默认不授予任何角色（生产手动授权）。
    -- 名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'系统管理', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'DeviceRegistration.DeviceAgent.LostMode', N'丢失模式（受管平板）',
             N'Web 页面 /system/device-agent - 把受管安卓平板标记为丢失（锁屏、留言、高频定位）、查看丢失案件、标记已找回'),
            (N'DeviceRegistration.DeviceAgent.ViewLostPin', N'查看丢失平板解锁 PIN',
             N'Web 页面 /system/device-agent - 查看丢失案件的平板解锁 PIN，每次查看都会记录')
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

    // 只读门禁：两张表与位置表新列的列名、类型、长度（nvarchar 按字节计，max 为 -1；0 表示不校验长度）、可空性，
    // 自增主键，以及索引的列、唯一性和过滤条件（过滤条件丢了，「一台最多一个开着的案件」就会变成「一台最多一个案件」）。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentLocation', N'U') IS NULL
    THROW 54980, N'Device agent location table is missing.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentLostCase', N'U') IS NULL
    THROW 54981, N'Device agent lost case table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentLostCase', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentLostCase', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentLostCase', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentLostCase', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentLostCase', N'IsOpen', N'bit', 0, 0),
      (N'DeviceAgentLostCase', N'Status', N'nvarchar', 24, 0),
      (N'DeviceAgentLostCase', N'ReasonCode', N'nvarchar', 40, 0),
      (N'DeviceAgentLostCase', N'ReasonNote', N'nvarchar', 400, 1),
      (N'DeviceAgentLostCase', N'ContactPhone', N'nvarchar', 60, 0),
      (N'DeviceAgentLostCase', N'Message', N'nvarchar', 400, 0),
      (N'DeviceAgentLostCase', N'Rev', N'int', 0, 0),
      (N'DeviceAgentLostCase', N'PinCipher', N'nvarchar', -1, 1),
      (N'DeviceAgentLostCase', N'PinAppliedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'LockedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'AutoPhoto', N'bit', 0, 0),
      (N'DeviceAgentLostCase', N'AutoPhotoUntilUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'LastAutoPhotoAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'AutoPhotoCheckedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'LastContactAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'LastReconnectAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'ReconnectCount', N'int', 0, 0),
      (N'DeviceAgentLostCase', N'ReconnectUnacknowledged', N'bit', 0, 0),
      (N'DeviceAgentLostCase', N'LastLocationSeq', N'bigint', 0, 0),
      (N'DeviceAgentLostCase', N'MarkedBy', N'nvarchar', 200, 0),
      (N'DeviceAgentLostCase', N'MarkedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentLostCase', N'FoundBy', N'nvarchar', 200, 1),
      (N'DeviceAgentLostCase', N'FoundAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'FoundReason', N'nvarchar', 40, 1),
      (N'DeviceAgentLostCase', N'FoundNote', N'nvarchar', 400, 1),
      (N'DeviceAgentLostCase', N'ClosedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'RetainUntilUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentLostCase', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentLostCase', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentLostCase', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentLostCase', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54982, N'Device agent lost case column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLostCase') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentLostCase') AND k.[type] = N'PK' AND c.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLostCase')
      AND i.[name] = N'UX_DeviceAgentLostCase_OpenDevice' AND i.[is_unique] = 1
      AND i.[has_filter] = 1 AND REPLACE(REPLACE(REPLACE(i.[filter_definition], N'(', N''), N')', N''), N' ', N'') = N'[IsOpen]=1'
      AND c1.[name] = N'DeviceRowId'
      AND NOT EXISTS (
          SELECT 1 FROM sys.index_columns extra
          WHERE extra.[object_id] = i.[object_id] AND extra.[index_id] = i.[index_id] AND extra.[key_ordinal] > 1
      )
)
    THROW 54983, N'Device agent lost case key or index signature is incompatible.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentLostEvent', N'U') IS NULL
    THROW 54984, N'Device agent lost event table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentLostEvent', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentLostEvent', N'CaseId', N'bigint', 0, 0),
      (N'DeviceAgentLostEvent', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentLostEvent', N'EventType', N'nvarchar', 60, 0),
      (N'DeviceAgentLostEvent', N'Actor', N'nvarchar', 200, 0),
      (N'DeviceAgentLostEvent', N'ClientIp', N'nvarchar', 100, 1),
      (N'DeviceAgentLostEvent', N'CommandId', N'bigint', 0, 1),
      (N'DeviceAgentLostEvent', N'Detail', N'nvarchar', 800, 1),
      (N'DeviceAgentLostEvent', N'AtUtc', N'datetime2', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54985, N'Device agent lost event column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLostEvent') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentLostEvent') AND k.[type] = N'PK' AND c.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    INNER JOIN sys.index_columns ic2
        ON ic2.[object_id] = i.[object_id] AND ic2.[index_id] = i.[index_id] AND ic2.[key_ordinal] = 2
    INNER JOIN sys.columns c2 ON c2.[object_id] = ic2.[object_id] AND c2.[column_id] = ic2.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLostEvent')
      AND i.[name] = N'IX_DeviceAgentLostEvent_Case'
      AND c1.[name] = N'CaseId' AND c2.[name] = N'AtUtc'
)
    THROW 54986, N'Device agent lost event key or index signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1
    FROM sys.columns c
    INNER JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation') AND c.[name] = N'LostCaseId'
      AND ty.[name] = N'bigint' AND c.[is_nullable] = 1
)
    THROW 54987, N'Device agent location lost case column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    INNER JOIN sys.index_columns ic2
        ON ic2.[object_id] = i.[object_id] AND ic2.[index_id] = i.[index_id] AND ic2.[key_ordinal] = 2
    INNER JOIN sys.columns c2 ON c2.[object_id] = ic2.[object_id] AND c2.[column_id] = ic2.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation')
      AND i.[name] = N'IX_DeviceAgentLocation_LostCase' AND i.[has_filter] = 1
      AND c1.[name] = N'LostCaseId' AND c2.[name] = N'CapturedAtUtc'
)
    THROW 54988, N'Device agent location lost case index signature is incompatible.', 1;
""";
}
