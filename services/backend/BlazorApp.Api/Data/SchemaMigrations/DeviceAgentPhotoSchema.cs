namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「查找设备 · 远程拍照」第 1 期：照片索引表、照片审计流水表，以及两个新权限码。
/// 新权限码 DeviceRegistration.DeviceAgent.TakePhoto（下拍照指令）与 DeviceRegistration.DeviceAgent.ViewPhoto（看 / 下载 / 保全 / 删除照片）
/// 幂等写入 HbwebSysPermissions，不授予任何角色（生产手动授权；超级管理员按现有设计自动拥有）。
/// 照片字节不进数据库：放腾讯云 COS 私有对象，库里只记对象键、尺寸、哈希与保留期限。
/// 只新建两张表并插入两行权限，不触碰任何既有表；回退 = 先回滚主 API 镜像，再 DROP 这两张表、删除这两条权限行并移除迁移账本行
/// （COS 上已经传上去的照片对象要另行按前缀 device-agent/photos/ 清掉）。
/// 实体不进 SqlSugarContext 的自动建表清单。索引都是非过滤索引，手工用 sqlcmd 执行无需特殊开关。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。
/// 错误号区间 54950–54959：54950–54952 照片表、54953–54955 审计流水表、54956–54958 预留、54959 集成测试自检。
/// </summary>
internal static class DeviceAgentPhotoSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentPhoto', N'U') IS NULL
    BEGIN
        -- 一张远程照片一行（一条 photo 指令最多前后两张）。对外只用 PhotoGuid，不暴露自增号。
        -- 默认收到后 30 天到期，由每日任务删 COS 对象并写 PurgedAtUtc；保全（HeldAtUtc 非空）的不自动删。
        CREATE TABLE [dbo].[DeviceAgentPhoto]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [PhotoGuid] uniqueidentifier NOT NULL,
            [CommandId] bigint NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [Lens] nvarchar(10) NOT NULL,
            [CapturedAtUtc] datetime2 NULL,
            [ReceivedAtUtc] datetime2 NOT NULL,
            [Width] int NOT NULL,
            [Height] int NOT NULL,
            [Bytes] int NOT NULL,
            [Sha256] nvarchar(64) NOT NULL,
            [IsDark] bit NOT NULL CONSTRAINT [DF_DeviceAgentPhoto_IsDark] DEFAULT(0),
            [ObjectKey] nvarchar(300) NOT NULL,
            [ExpiresAtUtc] datetime2 NOT NULL,
            [HeldBy] nvarchar(100) NULL,
            [HeldAtUtc] datetime2 NULL,
            [HoldReason] nvarchar(200) NULL,
            [PurgedAtUtc] datetime2 NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentPhoto_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentPhoto] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
          AND [name] = N'UX_DeviceAgentPhoto_Command'
    )
    BEGIN
        -- 同一条指令、同一只镜头只收第一张：平板没收到响应重传时，靠这个唯一索引兜住并发的第二次写入。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentPhoto_Command]
            ON [dbo].[DeviceAgentPhoto] ([CommandId], [Lens]);
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
          AND [name] = N'UX_DeviceAgentPhoto_PhotoGuid'
    )
    BEGIN
        -- 管理端取图、保全、删除都按 PhotoGuid 找。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentPhoto_PhotoGuid]
            ON [dbo].[DeviceAgentPhoto] ([PhotoGuid]);
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
          AND [name] = N'IX_DeviceAgentPhoto_Device'
    )
    BEGIN
        -- 按设备看最近的照片、按设备统计都走这个索引。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentPhoto_Device]
            ON [dbo].[DeviceAgentPhoto] ([DeviceRowId], [ReceivedAtUtc]);
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentPhotoEvent', N'U') IS NULL
    BEGIN
        -- 远程照片的审计流水，只增不改：谁、什么时候、对哪台平板做了什么（下指令、上传、看、下载、保全、取消保全、删除、到期清理）。
        -- 只是文字行，量很小；保留年限待法务定，第 1 期不自动清。
        CREATE TABLE [dbo].[DeviceAgentPhotoEvent]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [AtUtc] datetime2 NOT NULL,
            [EventType] nvarchar(20) NOT NULL,
            [Actor] nvarchar(100) NOT NULL,
            [ClientIp] nvarchar(50) NULL,
            [CommandId] bigint NOT NULL,
            [PhotoId] bigint NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [ReasonCode] nvarchar(40) NULL,
            [Detail] nvarchar(200) NULL,
            CONSTRAINT [PK_DeviceAgentPhotoEvent] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentPhotoEvent')
          AND [name] = N'IX_DeviceAgentPhotoEvent_Command'
    )
    BEGIN
        -- 照片列表按指令取理由与「谁看过几次」都走这个索引。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentPhotoEvent_Command]
            ON [dbo].[DeviceAgentPhotoEvent] ([CommandId], [AtUtc]);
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
            (N'DeviceRegistration.DeviceAgent.TakePhoto', N'远程拍照（受管平板）',
             N'Web 页面 /system/device-agent - 让受管安卓平板前后摄像头各拍一张照片（查找设备，须填理由，每台每 24 小时最多 3 次）'),
            (N'DeviceRegistration.DeviceAgent.ViewPhoto', N'查看受管平板远程照片',
             N'Web 页面 /system/device-agent - 查看、下载、保全或删除受管安卓平板的远程照片（查找设备）')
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

    // 只读门禁：两张表各自的列名、类型、长度（nvarchar 按字节计，max 为 -1；0 表示不校验长度）、可空性，自增主键与索引（含唯一性）。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentPhoto', N'U') IS NULL
    THROW 54950, N'Device agent photo table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentPhoto', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentPhoto', N'PhotoGuid', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentPhoto', N'CommandId', N'bigint', 0, 0),
      (N'DeviceAgentPhoto', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentPhoto', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentPhoto', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentPhoto', N'Lens', N'nvarchar', 20, 0),
      (N'DeviceAgentPhoto', N'CapturedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentPhoto', N'ReceivedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentPhoto', N'Width', N'int', 0, 0),
      (N'DeviceAgentPhoto', N'Height', N'int', 0, 0),
      (N'DeviceAgentPhoto', N'Bytes', N'int', 0, 0),
      (N'DeviceAgentPhoto', N'Sha256', N'nvarchar', 128, 0),
      (N'DeviceAgentPhoto', N'IsDark', N'bit', 0, 0),
      (N'DeviceAgentPhoto', N'ObjectKey', N'nvarchar', 600, 0),
      (N'DeviceAgentPhoto', N'ExpiresAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentPhoto', N'HeldBy', N'nvarchar', 200, 1),
      (N'DeviceAgentPhoto', N'HeldAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentPhoto', N'HoldReason', N'nvarchar', 400, 1),
      (N'DeviceAgentPhoto', N'PurgedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentPhoto', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentPhoto', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentPhoto', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentPhoto', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentPhoto', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54951, N'Device agent photo column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto') AND k.[type] = N'PK' AND c.[name] = N'Id'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
      AND i.[name] = N'UX_DeviceAgentPhoto_Command' AND i.[is_unique] = 1
      AND c1.[name] = N'CommandId' AND c2.[name] = N'Lens'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
      AND i.[name] = N'UX_DeviceAgentPhoto_PhotoGuid' AND i.[is_unique] = 1
      AND c1.[name] = N'PhotoGuid'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhoto')
      AND i.[name] = N'IX_DeviceAgentPhoto_Device'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'ReceivedAtUtc'
)
    THROW 54952, N'Device agent photo key or index signature is incompatible.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentPhotoEvent', N'U') IS NULL
    THROW 54953, N'Device agent photo event table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentPhotoEvent', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentPhotoEvent', N'AtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentPhotoEvent', N'EventType', N'nvarchar', 40, 0),
      (N'DeviceAgentPhotoEvent', N'Actor', N'nvarchar', 200, 0),
      (N'DeviceAgentPhotoEvent', N'ClientIp', N'nvarchar', 100, 1),
      (N'DeviceAgentPhotoEvent', N'CommandId', N'bigint', 0, 0),
      (N'DeviceAgentPhotoEvent', N'PhotoId', N'bigint', 0, 1),
      (N'DeviceAgentPhotoEvent', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentPhotoEvent', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentPhotoEvent', N'ReasonCode', N'nvarchar', 80, 1),
      (N'DeviceAgentPhotoEvent', N'Detail', N'nvarchar', 400, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54954, N'Device agent photo event column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhotoEvent') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentPhotoEvent') AND k.[type] = N'PK' AND c.[name] = N'Id'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentPhotoEvent')
      AND i.[name] = N'IX_DeviceAgentPhotoEvent_Command'
      AND c1.[name] = N'CommandId' AND c2.[name] = N'AtUtc'
)
    THROW 54955, N'Device agent photo event key or index signature is incompatible.', 1;
""";
}
