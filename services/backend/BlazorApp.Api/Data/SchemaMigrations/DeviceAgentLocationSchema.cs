namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「查找设备」：受管平板的位置记录表，以及两个新权限码。
/// 新权限码 DeviceRegistration.DeviceAgent.ViewLocation（看位置）与 DeviceRegistration.DeviceAgent.FindDevice（立即定位 / 响铃）
/// 幂等写入 HbwebSysPermissions，不授予任何角色（生产手动授权）。
/// 只新建一张表并插入两行权限，不触碰任何既有表；回退 = 先回滚主 API 镜像，再 DROP 这张表、删除这两条权限行并移除迁移账本行。
/// 实体不进 SqlSugarContext 的自动建表清单。索引为非过滤索引，手工用 sqlcmd 执行无需特殊开关。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。错误号区间 54936–54938。
/// </summary>
internal static class DeviceAgentLocationSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentLocation', N'U') IS NULL
    BEGIN
        -- 一行一条位置记录。不是每次心跳都写（位置 / Wi-Fi / 公网 IP / 错误变了，或满一小时才写），按 ReceivedAtUtc 保留 90 天。
        CREATE TABLE [dbo].[DeviceAgentLocation]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [Reason] nvarchar(20) NOT NULL,
            [CapturedAtUtc] datetime2 NULL,
            [ReceivedAtUtc] datetime2 NOT NULL,
            [Latitude] float NULL,
            [Longitude] float NULL,
            [AccuracyMeters] float NULL,
            [Provider] nvarchar(20) NULL,
            [IsStale] bit NOT NULL CONSTRAINT [DF_DeviceAgentLocation_IsStale] DEFAULT(0),
            [WifiSsid] nvarchar(64) NULL,
            [WifiBssid] nvarchar(17) NULL,
            [ClientIp] nvarchar(50) NULL,
            [BatteryPercent] int NULL,
            [Charging] bit NULL,
            [ErrorCode] nvarchar(40) NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentLocation_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentLocation] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation')
          AND [name] = N'IX_DeviceAgentLocation_Device'
    )
    BEGIN
        -- 每次心跳取这台平板的上一条、管理端按设备查最近几天、清理按设备删过期行，都走这个索引。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentLocation_Device]
            ON [dbo].[DeviceAgentLocation] ([DeviceRowId], [ReceivedAtUtc]);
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
            (N'DeviceRegistration.DeviceAgent.ViewLocation', N'查看受管平板位置',
             N'Web 页面 /system/device-agent - 查看受管安卓平板上报的位置、所连 Wi-Fi 与公网 IP（查找设备）'),
            (N'DeviceRegistration.DeviceAgent.FindDevice', N'查找受管平板',
             N'Web 页面 /system/device-agent - 让受管安卓平板立即定位、远程响铃或停止响铃（查找设备）')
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

    // 只读门禁：列名、类型、长度（nvarchar 按字节计，max 为 -1；0 表示不校验长度）、可空性，以及自增主键与按设备的索引。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentLocation', N'U') IS NULL
    THROW 54936, N'Device agent location table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentLocation', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentLocation', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentLocation', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentLocation', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentLocation', N'Reason', N'nvarchar', 40, 0),
      (N'DeviceAgentLocation', N'CapturedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentLocation', N'ReceivedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentLocation', N'Latitude', N'float', 0, 1),
      (N'DeviceAgentLocation', N'Longitude', N'float', 0, 1),
      (N'DeviceAgentLocation', N'AccuracyMeters', N'float', 0, 1),
      (N'DeviceAgentLocation', N'Provider', N'nvarchar', 40, 1),
      (N'DeviceAgentLocation', N'IsStale', N'bit', 0, 0),
      (N'DeviceAgentLocation', N'WifiSsid', N'nvarchar', 128, 1),
      (N'DeviceAgentLocation', N'WifiBssid', N'nvarchar', 34, 1),
      (N'DeviceAgentLocation', N'ClientIp', N'nvarchar', 100, 1),
      (N'DeviceAgentLocation', N'BatteryPercent', N'int', 0, 1),
      (N'DeviceAgentLocation', N'Charging', N'bit', 0, 1),
      (N'DeviceAgentLocation', N'ErrorCode', N'nvarchar', 80, 1),
      (N'DeviceAgentLocation', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentLocation', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentLocation', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentLocation', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentLocation', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54937, N'Device agent location column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation') AND k.[type] = N'PK' AND c.[name] = N'Id'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentLocation')
      AND i.[name] = N'IX_DeviceAgentLocation_Device'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'ReceivedAtUtc'
)
    THROW 54938, N'Device agent location key or index signature is incompatible.', 1;
""";
}
