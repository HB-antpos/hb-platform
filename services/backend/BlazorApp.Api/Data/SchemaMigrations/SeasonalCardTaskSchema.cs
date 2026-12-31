namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 贺卡填报任务（迁移 20261231.002-seasonal-card-task，方案 docs/plans/2026-12-31-seasonal-card-tasks.md）：
/// 新建 SeasonalCardTask、SeasonalCardTaskSupplier、SeasonalCardTaskStore 三张空表，
/// 写入权限码 SeasonalCards.Tasks.Manage，并授给现有的 WarehouseManager 角色（管理员自动拥有）。不碰任何既有业务表。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。旧版不读这三张表，回滚镜像不受影响，表留着无害。
/// 实体不进 SqlSugarContext 的自动建表清单。「进行中」唯一索引带过滤条件，手工用 sqlcmd 写这张表要加 -I。
/// 错误号 53330–53334，只出现在 VerifySql。
/// </summary>
internal static class SeasonalCardTaskSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.SeasonalCardTask', N'U') IS NULL
        CREATE TABLE [dbo].[SeasonalCardTask] (
            [TaskGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_SeasonalCardTask] PRIMARY KEY,
            [SeasonYear] int NOT NULL,
            [CardType] int NOT NULL,
            [DueDate] date NOT NULL,
            [Message] nvarchar(300) NULL,
            [Status] nvarchar(20) NOT NULL,
            [SentAtUtc] datetime2 NOT NULL,
            [SentByUserGuid] nvarchar(50) NOT NULL,
            [SentByName] nvarchar(100) NOT NULL,
            [UpdatedAtUtc] datetime2 NULL,
            [UpdatedByName] nvarchar(100) NULL,
            [ClosedAtUtc] datetime2 NULL,
            [ClosedByName] nvarchar(100) NULL
        );

    IF OBJECT_ID(N'dbo.SeasonalCardTaskSupplier', N'U') IS NULL
        CREATE TABLE [dbo].[SeasonalCardTaskSupplier] (
            [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_SeasonalCardTaskSupplier] PRIMARY KEY,
            [TaskGuid] nvarchar(50) NOT NULL,
            [LocalSupplierCode] nvarchar(64) NOT NULL,
            [SupplierName] nvarchar(128) NOT NULL
        );

    IF OBJECT_ID(N'dbo.SeasonalCardTaskStore', N'U') IS NULL
        CREATE TABLE [dbo].[SeasonalCardTaskStore] (
            [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_SeasonalCardTaskStore] PRIMARY KEY,
            [TaskGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [AddedAtUtc] datetime2 NOT NULL,
            [FirstSeenAtUtc] datetime2 NULL,
            [FirstSeenByName] nvarchar(100) NULL,
            [LastRemindedAtUtc] datetime2 NULL
        );

    -- 同一年份 + 节日只能有一个进行中的任务：两个人同时点发送时由数据库兜底，只成功一个。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.SeasonalCardTask') AND [name] = N'UX_SeasonalCardTask_Active')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_SeasonalCardTask_Active]
            ON [dbo].[SeasonalCardTask] ([SeasonYear], [CardType]) WHERE [Status] = N'Active';
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.SeasonalCardTaskSupplier') AND [name] = N'UX_SeasonalCardTaskSupplier_Task_Supplier')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_SeasonalCardTaskSupplier_Task_Supplier]
            ON [dbo].[SeasonalCardTaskSupplier] ([TaskGuid], [LocalSupplierCode]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.SeasonalCardTaskStore') AND [name] = N'UX_SeasonalCardTaskStore_Task_Store')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_SeasonalCardTaskStore_Task_Store]
            ON [dbo].[SeasonalCardTaskStore] ([TaskGuid], [StoreCode]);

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), N'SeasonalCards.Tasks.Manage', N'发送季节卡填报任务', N'季节卡片',
               N'Web 后台「节日贺卡填报统计」- 给分店店长发送贺卡填报任务，修改、催办和结束任务',
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'SeasonalCards.Tasks.Manage'
        );
    END;

    -- 只授给 WarehouseManager。这个角色有过这条授权（包括后来被管理员取消的）就不再插，重跑不会把取消的加回来。
    IF OBJECT_ID(N'[dbo].[HBwebSysRolePermissions]', N'U') IS NOT NULL AND OBJECT_ID(N'[dbo].[Role]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HBwebSysRolePermissions]
            ([Id], [RoleGuid], [PermissionCode], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), r.[RoleGUID], N'SeasonalCards.Tasks.Manage',
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM [dbo].[Role] r
        WHERE r.[RoleName] = N'WarehouseManager' AND r.[IsDeleted] = 0 AND r.[IsActive] = 1
          AND NOT EXISTS (
              SELECT 1 FROM [dbo].[HBwebSysRolePermissions] rp
              WHERE rp.[RoleGuid] = r.[RoleGUID] AND rp.[PermissionCode] = N'SeasonalCards.Tasks.Manage'
          );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：三张表的列类型、长度（nvarchar 按字节计；0 表示不校验长度）、可空性，三个唯一索引和权限码。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.SeasonalCardTask', N'U') IS NULL
    OR OBJECT_ID(N'dbo.SeasonalCardTaskSupplier', N'U') IS NULL
    OR OBJECT_ID(N'dbo.SeasonalCardTaskStore', N'U') IS NULL
    THROW 53330, N'Seasonal card task tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'SeasonalCardTask', N'TaskGuid', N'nvarchar', 100, 0),
      (N'SeasonalCardTask', N'SeasonYear', N'int', 0, 0),
      (N'SeasonalCardTask', N'CardType', N'int', 0, 0),
      (N'SeasonalCardTask', N'DueDate', N'date', 0, 0),
      (N'SeasonalCardTask', N'Message', N'nvarchar', 600, 1),
      (N'SeasonalCardTask', N'Status', N'nvarchar', 40, 0),
      (N'SeasonalCardTask', N'SentAtUtc', N'datetime2', 0, 0),
      (N'SeasonalCardTask', N'SentByUserGuid', N'nvarchar', 100, 0),
      (N'SeasonalCardTask', N'SentByName', N'nvarchar', 200, 0),
      (N'SeasonalCardTask', N'UpdatedAtUtc', N'datetime2', 0, 1),
      (N'SeasonalCardTask', N'UpdatedByName', N'nvarchar', 200, 1),
      (N'SeasonalCardTask', N'ClosedAtUtc', N'datetime2', 0, 1),
      (N'SeasonalCardTask', N'ClosedByName', N'nvarchar', 200, 1),
      (N'SeasonalCardTaskSupplier', N'Id', N'int', 0, 0),
      (N'SeasonalCardTaskSupplier', N'TaskGuid', N'nvarchar', 100, 0),
      (N'SeasonalCardTaskSupplier', N'LocalSupplierCode', N'nvarchar', 128, 0),
      (N'SeasonalCardTaskSupplier', N'SupplierName', N'nvarchar', 256, 0),
      (N'SeasonalCardTaskStore', N'Id', N'int', 0, 0),
      (N'SeasonalCardTaskStore', N'TaskGuid', N'nvarchar', 100, 0),
      (N'SeasonalCardTaskStore', N'StoreCode', N'nvarchar', 100, 0),
      (N'SeasonalCardTaskStore', N'AddedAtUtc', N'datetime2', 0, 0),
      (N'SeasonalCardTaskStore', N'FirstSeenAtUtc', N'datetime2', 0, 1),
      (N'SeasonalCardTaskStore', N'FirstSeenByName', N'nvarchar', 200, 1),
      (N'SeasonalCardTaskStore', N'LastRemindedAtUtc', N'datetime2', 0, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53331, N'Seasonal card task column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.SeasonalCardTask') AND i.[name] = N'UX_SeasonalCardTask_Active'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 1 AND i.[filter_definition] LIKE N'%Active%'
      AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
           FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = N'SeasonYear,CardType'
)
    THROW 53332, N'Seasonal card task active unique index is incompatible.', 1;

IF (
    SELECT COUNT(*) FROM sys.indexes i
    CROSS APPLY (
        SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal]) AS [keys]
        FROM sys.index_columns ic
        WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0
    ) k
    WHERE i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 0
      AND ((i.[object_id] = OBJECT_ID(N'dbo.SeasonalCardTaskSupplier') AND i.[name] = N'UX_SeasonalCardTaskSupplier_Task_Supplier' AND k.[keys] = N'TaskGuid,LocalSupplierCode')
        OR (i.[object_id] = OBJECT_ID(N'dbo.SeasonalCardTaskStore') AND i.[name] = N'UX_SeasonalCardTaskStore_Task_Store' AND k.[keys] = N'TaskGuid,StoreCode'))
) <> 2
    THROW 53333, N'Seasonal card task supplier or store unique index is incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'SeasonalCards.Tasks.Manage')
        THROW 53334, N'Seasonal card task permission is missing.', 1;
END;
""";
}
