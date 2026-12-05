namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「总部指令」表：总部给某一台受管平板下的一次性指令（目前只有「重置锁屏密码」），以及执行结果。
/// CommandId 是自增列——管家只执行比「已处理到的编号」大的指令，所以编号必须只增不减；
/// 这也意味着这张表不能从旧备份单独恢复（编号倒退后，平板会把新指令当成已处理过的）。
/// 新权限码 DeviceRegistration.DeviceAgent.ResetLockPassword 幂等写入 HbwebSysPermissions，不授予任何角色（生产手动授权）。
/// 只新建一张表并插入一行权限，不触碰任何既有表；回退 = 先回滚主 API 镜像，再 DROP 这张表、删除那条权限行并移除迁移账本行。
/// 实体不进 SqlSugarContext 的自动建表清单。索引为非过滤索引，手工用 sqlcmd 执行无需特殊开关。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。错误号区间 54933–54935。
/// </summary>
internal static class DeviceAgentCommandSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentCommand', N'U') IS NULL
    BEGIN
        -- 一行一条指令。Status：Pending → Done / Failed / Unsupported / Unknown；过期不改状态，由 ExpiresAtUtc 判断。
        CREATE TABLE [dbo].[DeviceAgentCommand]
        (
            [CommandId] bigint IDENTITY(1,1) NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [CommandType] nvarchar(64) NOT NULL,
            [Status] nvarchar(20) NOT NULL,
            [RequestedBy] nvarchar(100) NOT NULL,
            [RequestedAtUtc] datetime2 NOT NULL,
            [ExpiresAtUtc] datetime2 NOT NULL,
            [DeliveredAtUtc] datetime2 NULL,
            [FinishedAtUtc] datetime2 NULL,
            [ResultDetail] nvarchar(200) NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentCommand_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentCommand] PRIMARY KEY CLUSTERED ([CommandId])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentCommand')
          AND [name] = N'IX_DeviceAgentCommand_Device'
    )
    BEGIN
        -- 管家每次取策略、每次心跳都按设备查这台平板的指令。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentCommand_Device]
            ON [dbo].[DeviceAgentCommand] ([DeviceRowId], [CommandId]);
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
            (N'DeviceRegistration.DeviceAgent.ResetLockPassword', N'重置受管平板锁屏密码',
             N'Web 页面 /system/device-agent - 远程清空受管安卓平板的锁屏密码（店员忘记密码时使用）')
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
IF OBJECT_ID(N'dbo.DeviceAgentCommand', N'U') IS NULL
    THROW 54933, N'Device agent command table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentCommand', N'CommandId', N'bigint', 0, 0),
      (N'DeviceAgentCommand', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentCommand', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentCommand', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentCommand', N'CommandType', N'nvarchar', 128, 0),
      (N'DeviceAgentCommand', N'Status', N'nvarchar', 40, 0),
      (N'DeviceAgentCommand', N'RequestedBy', N'nvarchar', 200, 0),
      (N'DeviceAgentCommand', N'RequestedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentCommand', N'ExpiresAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentCommand', N'DeliveredAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentCommand', N'FinishedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentCommand', N'ResultDetail', N'nvarchar', 400, 1),
      (N'DeviceAgentCommand', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentCommand', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentCommand', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentCommand', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentCommand', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54934, N'Device agent command column signature is incompatible.', 1;

-- 编号必须由数据库自增分配：管家靠「编号只增不减」防重复执行与重放。
IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentCommand') AND ic.[name] = N'CommandId'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentCommand') AND k.[type] = N'PK' AND c.[name] = N'CommandId'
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentCommand')
      AND i.[name] = N'IX_DeviceAgentCommand_Device'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'CommandId'
)
    THROW 54935, N'Device agent command key or index signature is incompatible.', 1;
""";
}
