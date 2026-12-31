namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「单台平板锁机设置」（迁移 20261206.006-device-agent-kiosk-override）：
/// 1. dbo.DeviceAgentDevice 加四个可空列：KioskOverride nvarchar(10)（null / follow = 跟随策略，lock = 强制锁机，unlock = 强制不锁）、
///    KioskOverrideNote nvarchar(200)、KioskOverrideChangedAtUtc datetime2、KioskOverrideChangedBy nvarchar(100)。
///    只加可空列、不回填：存量平板四列为空，等于「跟随策略」，下发结果与加列前完全一样。
/// 2. 新建 dbo.DeviceAgentKioskOverrideChange：每改一次设置写一行（谁、什么时候、从什么改成什么、备注），只用来追溯。
/// 不新增权限码（沿用 DeviceRegistration.Manage / View），不改任何既有数据。
/// 回退 = 先回滚主 API 镜像，再 DROP 新表、删掉四列并移除迁移账本行（旧版主 API 不读这四列，留着也无害）。
/// DeviceAgentDevice 只有主 API 用（POS API 不引用），缺列时设备管家的所有接口都会失败，
/// 所以生产须先显式执行 --schema=migrate，再发新版主 API（启动门禁查账本，没跑迁移新版起不来）。
/// 实体不进 SqlSugarContext 的自动建表清单。索引为非过滤索引，手工用 sqlcmd 执行无需特殊开关。错误号区间 54970–54973。
/// </summary>
internal static class DeviceAgentKioskOverrideSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

IF OBJECT_ID(N'dbo.DeviceAgentDevice', N'U') IS NULL
    THROW 54970, N'Device agent device table is missing; apply 20261205.001-device-agent first.', 1;

BEGIN TRANSACTION;
BEGIN TRY
    -- COL_LENGTH 判断保证重复执行是空操作；同名列已存在时保持原列不动，由 VerifySql 校验签名。
    IF COL_LENGTH(N'dbo.DeviceAgentDevice', N'KioskOverride') IS NULL
        ALTER TABLE [dbo].[DeviceAgentDevice] ADD [KioskOverride] nvarchar(10) NULL;
    IF COL_LENGTH(N'dbo.DeviceAgentDevice', N'KioskOverrideNote') IS NULL
        ALTER TABLE [dbo].[DeviceAgentDevice] ADD [KioskOverrideNote] nvarchar(200) NULL;
    IF COL_LENGTH(N'dbo.DeviceAgentDevice', N'KioskOverrideChangedAtUtc') IS NULL
        ALTER TABLE [dbo].[DeviceAgentDevice] ADD [KioskOverrideChangedAtUtc] datetime2 NULL;
    IF COL_LENGTH(N'dbo.DeviceAgentDevice', N'KioskOverrideChangedBy') IS NULL
        ALTER TABLE [dbo].[DeviceAgentDevice] ADD [KioskOverrideChangedBy] nvarchar(100) NULL;

    IF OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange', N'U') IS NULL
    BEGIN
        -- 一行一次修改。FromMode / ToMode 取值 follow / lock / unlock。
        CREATE TABLE [dbo].[DeviceAgentKioskOverrideChange]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [FromMode] nvarchar(10) NOT NULL,
            [ToMode] nvarchar(10) NOT NULL,
            [Note] nvarchar(200) NULL,
            [ChangedBy] nvarchar(100) NOT NULL,
            [ChangedAtUtc] datetime2 NOT NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentKioskOverrideChange_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentKioskOverrideChange] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange')
          AND [name] = N'IX_DeviceAgentKioskOverrideChange_Device'
    )
    BEGIN
        -- 详情抽屉按设备取最近几次修改。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentKioskOverrideChange_Device]
            ON [dbo].[DeviceAgentKioskOverrideChange] ([DeviceRowId], [Id]);
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：四个新列与记录表的列名、类型、长度（nvarchar 按字节计，max 为 -1；0 表示不校验长度）、可空性，
    // 以及记录表的自增主键与按设备的索引。签名不符只能通过显式迁移修复，运行时绝不自动改写。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentDevice', N'U') IS NULL
    THROW 54970, N'Device agent device table is missing.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange', N'U') IS NULL
    THROW 54971, N'Device agent kiosk override change table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentDevice', N'KioskOverride', N'nvarchar', 20, 1),
      (N'DeviceAgentDevice', N'KioskOverrideNote', N'nvarchar', 400, 1),
      (N'DeviceAgentDevice', N'KioskOverrideChangedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentDevice', N'KioskOverrideChangedBy', N'nvarchar', 200, 1),
      (N'DeviceAgentKioskOverrideChange', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentKioskOverrideChange', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentKioskOverrideChange', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentKioskOverrideChange', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentKioskOverrideChange', N'FromMode', N'nvarchar', 20, 0),
      (N'DeviceAgentKioskOverrideChange', N'ToMode', N'nvarchar', 20, 0),
      (N'DeviceAgentKioskOverrideChange', N'Note', N'nvarchar', 400, 1),
      (N'DeviceAgentKioskOverrideChange', N'ChangedBy', N'nvarchar', 200, 0),
      (N'DeviceAgentKioskOverrideChange', N'ChangedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentKioskOverrideChange', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentKioskOverrideChange', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentKioskOverrideChange', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentKioskOverrideChange', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentKioskOverrideChange', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54972, N'Device agent kiosk override column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange') AND k.[type] = N'PK' AND c.[name] = N'Id'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentKioskOverrideChange')
      AND i.[name] = N'IX_DeviceAgentKioskOverrideChange_Device'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'Id'
)
    THROW 54973, N'Device agent kiosk override change key or index signature is incompatible.', 1;
""";
}
