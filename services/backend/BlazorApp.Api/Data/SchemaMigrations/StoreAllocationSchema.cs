namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店库存第 4 批「仓库配货和调货」（迁移 20270102.003-store-allocation，方案 docs/plans/2026-12-31-store-inventory.md 3.10、第 4 节）：
/// 1. dbo.WareHouseOrder 加一个可空列 SourceType int（空 = 分店自己下的单；1 = 总部配货），不回填；
/// 2. dbo.PackCartonItem 加一个可空列 ChildQuantities nvarchar(4000)（套装分到各子项的件数，JSON），不回填；
/// 3. 新建两张空表 StoreAllocationBatch / StoreAllocationBatchOrder（「生成配货单」的防重复提交记录）；
/// 4. 写入权限码 Warehouse.StoreAllocation，授给现有的 WarehouseManager 角色（管理员自动拥有）。
/// 只加可空列和空表：存量订单、存量箱明细两列都是空，拣货、打包、签收、入库的行为和加列前完全一样。
/// WareHouseOrder 在 SqlSugarContext 的自动建表清单里，实体上对应属性写的是 [SugarColumn(IsNullable = true)]；
/// 两张新表的实体不进自动建表清单。旧版主 API 不读这两列，回滚镜像不受影响
/// （前提是没有打开「启动时同步已有表结构」，那个开关会删掉实体里没有的列）。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。错误号 53390–53394。
/// </summary>
internal static class StoreAllocationSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

IF OBJECT_ID(N'dbo.WareHouseOrder', N'U') IS NULL OR OBJECT_ID(N'dbo.PackCartonItem', N'U') IS NULL
    THROW 53390, N'WareHouseOrder or PackCartonItem table is missing; apply the earlier migrations first.', 1;

BEGIN TRANSACTION;
BEGIN TRY
    -- COL_LENGTH 判断保证重复执行是空操作；列已经存在就保持原样，类型对不对由 VerifySql 把关。
    IF COL_LENGTH(N'dbo.WareHouseOrder', N'SourceType') IS NULL
        ALTER TABLE [dbo].[WareHouseOrder] ADD [SourceType] int NULL;
    IF COL_LENGTH(N'dbo.PackCartonItem', N'ChildQuantities') IS NULL
        ALTER TABLE [dbo].[PackCartonItem] ADD [ChildQuantities] nvarchar(4000) NULL;

    -- 一次「生成配货单」一行；防重复提交号全表唯一，两个请求同时到时由唯一索引兜底。
    IF OBJECT_ID(N'dbo.StoreAllocationBatch', N'U') IS NULL
        CREATE TABLE [dbo].[StoreAllocationBatch] (
            [BatchGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreAllocationBatch] PRIMARY KEY CLUSTERED,
            [ClientRequestId] nvarchar(64) NOT NULL,
            [RequestHash] nvarchar(64) NOT NULL,
            [StoreCount] int NOT NULL,
            [LineCount] int NOT NULL,
            [TotalQuantity] decimal(18,2) NOT NULL,
            [CreatedByUserGuid] nvarchar(50) NULL,
            [CreatedByName] nvarchar(100) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL
        );

    -- 这一次给每家店建的那张仓库订单。
    IF OBJECT_ID(N'dbo.StoreAllocationBatchOrder', N'U') IS NULL
        CREATE TABLE [dbo].[StoreAllocationBatchOrder] (
            [BatchGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [OrderGUID] nvarchar(64) NOT NULL,
            [OrderNo] nvarchar(50) NULL,
            [LineCount] int NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            CONSTRAINT [PK_StoreAllocationBatchOrder] PRIMARY KEY CLUSTERED ([BatchGuid], [StoreCode])
        );

    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreAllocationBatch') AND [name] = N'UX_StoreAllocationBatch_ClientRequestId')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreAllocationBatch_ClientRequestId]
            ON [dbo].[StoreAllocationBatch] ([ClientRequestId]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreAllocationBatchOrder') AND [name] = N'IX_StoreAllocationBatchOrder_Order')
        CREATE NONCLUSTERED INDEX [IX_StoreAllocationBatchOrder_Order]
            ON [dbo].[StoreAllocationBatchOrder] ([OrderGUID]);

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), seed.[Code], seed.[Name], N'仓库管理', seed.[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Warehouse.StoreAllocation', N'仓库配货',
             N'Web「仓库配货」- 查看仓库商品在各分店的库存、来源和可卖天数，填配货数量后给每家分店生成一张已提交的仓库订单（来源标「总部配货」）')
        ) seed([Code], [Name], [Description])
        WHERE NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] existing WHERE existing.[Code] = seed.[Code]);
    END;

    -- 角色有过这条授权（包括后来被管理员取消的）就不再插，重跑不会把取消的加回来。生产角色名全是英文。
    IF OBJECT_ID(N'[dbo].[HBwebSysRolePermissions]', N'U') IS NOT NULL AND OBJECT_ID(N'[dbo].[Role]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HBwebSysRolePermissions]
            ([Id], [RoleGuid], [PermissionCode], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), r.[RoleGUID], seed.[PermissionCode],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'WarehouseManager', N'Warehouse.StoreAllocation')
        ) seed([RoleName], [PermissionCode])
        INNER JOIN [dbo].[Role] r ON r.[RoleName] = seed.[RoleName] AND r.[IsDeleted] = 0 AND r.[IsActive] = 1
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HBwebSysRolePermissions] rp
            WHERE rp.[RoleGuid] = r.[RoleGUID] AND rp.[PermissionCode] = seed.[PermissionCode]
        );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：两个新列和两张新表的列类型、长度（nvarchar 按字节计；0 表示不校验长度）、小数位、可空性，
    // 主键和索引的键列，以及权限码。签名不符只能通过显式迁移修复，运行时绝不自动改写。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.WareHouseOrder', N'U') IS NULL
    OR OBJECT_ID(N'dbo.PackCartonItem', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreAllocationBatch', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreAllocationBatchOrder', N'U') IS NULL
    THROW 53390, N'Store allocation tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'WareHouseOrder', N'SourceType', N'int', 0, 0, 1),
      (N'PackCartonItem', N'ChildQuantities', N'nvarchar', 8000, 0, 1),
      (N'StoreAllocationBatch', N'BatchGuid', N'nvarchar', 100, 0, 0),
      (N'StoreAllocationBatch', N'ClientRequestId', N'nvarchar', 128, 0, 0),
      (N'StoreAllocationBatch', N'RequestHash', N'nvarchar', 128, 0, 0),
      (N'StoreAllocationBatch', N'StoreCount', N'int', 0, 0, 0),
      (N'StoreAllocationBatch', N'LineCount', N'int', 0, 0, 0),
      (N'StoreAllocationBatch', N'TotalQuantity', N'decimal', 0, 2, 0),
      (N'StoreAllocationBatch', N'CreatedByUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreAllocationBatch', N'CreatedByName', N'nvarchar', 200, 0, 0),
      (N'StoreAllocationBatch', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreAllocationBatchOrder', N'BatchGuid', N'nvarchar', 100, 0, 0),
      (N'StoreAllocationBatchOrder', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreAllocationBatchOrder', N'OrderGUID', N'nvarchar', 128, 0, 0),
      (N'StoreAllocationBatchOrder', N'OrderNo', N'nvarchar', 100, 0, 1),
      (N'StoreAllocationBatchOrder', N'LineCount', N'int', 0, 0, 0),
      (N'StoreAllocationBatchOrder', N'Quantity', N'decimal', 0, 2, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [scale], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR (expected.[type_name] = N'decimal' AND (c.[precision] <> 18 OR c.[scale] <> expected.[scale]))
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53391, N'Store allocation column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreAllocationBatch', N'PK_StoreAllocationBatch', N'BatchGuid'),
      (N'StoreAllocationBatchOrder', N'PK_StoreAllocationBatchOrder', N'BatchGuid,StoreCode')
    ) expected([table_name], [index_name], [keys])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[name] = expected.[index_name]
          AND i.[is_primary_key] = 1 AND i.[is_disabled] = 0
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[keys]
    )
)
    THROW 53392, N'Store allocation primary key is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreAllocationBatch', N'UX_StoreAllocationBatch_ClientRequestId', N'ClientRequestId', 1),
      (N'StoreAllocationBatchOrder', N'IX_StoreAllocationBatchOrder_Order', N'OrderGUID', 0)
    ) expected([table_name], [index_name], [keys], [is_unique])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[name] = expected.[index_name]
          AND i.[is_unique] = expected.[is_unique] AND i.[is_disabled] = 0 AND i.[has_filter] = 0
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[keys]
    )
)
    THROW 53393, N'Store allocation index is incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'Warehouse.StoreAllocation')
        THROW 53394, N'Store allocation permission is missing.', 1;
END;
""";
}
