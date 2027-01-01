namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店库存第 1 批（迁移 20270101.002-store-inventory，方案 docs/plans/2026-12-31-store-inventory.md 第 4、5 节）：
/// 新建 StoreStock、StoreStockMovement、StoreStockSetting、StoreStockSetChildDailySales 四张空表；
/// 写入权限码 Inventory.View / Inventory.Receive / Inventory.Manage，前两个授给现有的 StoreManager、Order 角色，
/// 后一个授给 WarehouseManager（管理员自动拥有）。不碰任何既有业务表：没有分店设置行 = 没有一家店启用，
/// 跑完迁移后所有现有页面和接口与原来完全一样。盘点、订货推荐、配货的表跟着各自的批次建。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。旧版不读这几张表，回滚镜像不受影响，表留着无害。
/// 实体不进 SqlSugarContext 的自动建表清单。流水表有两个带过滤条件的唯一索引，手工用 sqlcmd 写这张表要加 -I。
/// 错误号 53360–53366，只出现在 VerifySql。
/// </summary>
internal static class StoreInventorySchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    -- 一家店的一个商品一行；套装一行 = 一个子项，不是套装的 SetCodeId 存空串（主键列不能为 NULL）。
    IF OBJECT_ID(N'dbo.StoreStock', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[StoreStock] (
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SetCodeId] nvarchar(50) NOT NULL,
            [Source] int NOT NULL,
            [BaselineQuantity] decimal(18,2) NOT NULL,
            [BaselineAt] datetime2 NULL,
            [MovementQuantity] decimal(18,2) NOT NULL,
            [SalesQuantity] decimal(18,2) NOT NULL,
            [OpeningQuantity] decimal(18,2) NOT NULL,
            [SalesToday] decimal(18,2) NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            [PredictedQuantity] decimal(18,2) NULL,
            [PredictedConfidence] int NULL,
            [IsOversold] bit NOT NULL,
            [UnresolvedSalesQuantity] decimal(18,2) NOT NULL,
            [LastCountedAt] datetime2 NULL,
            [LastReceivedAt] datetime2 NULL,
            [LastReceivedQuantity] decimal(18,2) NULL,
            [Sales28Days] decimal(18,2) NOT NULL,
            [AverageDailySales] decimal(18,4) NOT NULL,
            [DaysOfCover] decimal(18,2) NULL,
            [IsActive] bit NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_StoreStock] PRIMARY KEY CLUSTERED ([StoreCode], [ProductCode], [SetCodeId])
        );
        -- 整店重算一次会改上万行；不让行锁升级成表锁，免得一家店重算时别的店点入库要等。
        ALTER TABLE [dbo].[StoreStock] SET (LOCK_ESCALATION = DISABLE);
    END;

    IF OBJECT_ID(N'dbo.StoreStockMovement', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockMovement] (
            [MovementGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockMovement] PRIMARY KEY NONCLUSTERED,
            [BatchGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SetCodeId] nvarchar(50) NOT NULL,
            [MovementType] int NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            [DocumentQuantity] decimal(18,2) NULL,
            [OccurredAtUtc] datetime2 NOT NULL,
            [EffectiveAt] datetime2 NOT NULL,
            [SourceGuid] nvarchar(255) NULL,
            [SourceLineGuid] nvarchar(255) NULL,
            [SourceNo] nvarchar(100) NULL,
            [Method] int NOT NULL,
            [Reason] nvarchar(50) NULL,
            [Note] nvarchar(300) NULL,
            [OperatorUserGuid] nvarchar(50) NULL,
            [OperatorName] nvarchar(100) NOT NULL,
            [IsReversal] bit NOT NULL,
            [ReversesMovementGuid] nvarchar(50) NULL,
            [IsReversed] bit NOT NULL,
            [ReversedAtUtc] datetime2 NULL,
            [PriorInboundDate] datetime2 NULL
        );

    IF OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockSetting] (
            [StoreCode] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockSetting] PRIMARY KEY,
            [IsEnabled] bit NOT NULL,
            [EnabledDate] date NOT NULL,
            [IsNewStoreMode] bit NOT NULL,
            [AutoReceiveOnSign] bit NOT NULL,
            [AutoReceiveInvoiceDays] int NULL,
            [StockDate] date NULL,
            [SalesSyncedAtUtc] datetime2 NULL,
            [LastRecalculatedAtUtc] datetime2 NULL,
            [UntrackedProductCount] int NOT NULL,
            [SetSalesBuiltFrom] date NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            [UpdatedByName] nvarchar(100) NULL
        );

    -- SetCodeId 为空串的那一行 = 「没分出子项」，候选子项在 CandidatesJson。
    IF OBJECT_ID(N'dbo.StoreStockSetChildDailySales', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockSetChildDailySales] (
            [StoreCode] nvarchar(50) NOT NULL,
            [SalesDate] date NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SetCodeId] nvarchar(50) NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            [CandidatesJson] nvarchar(max) NULL,
            CONSTRAINT [PK_StoreStockSetChildDailySales] PRIMARY KEY CLUSTERED ([StoreCode], [SalesDate], [ProductCode], [SetCodeId])
        );

    -- 流水按「分店 + 商品」聚集存放：重算、看流水都是按店按商品读。几家店同时点入库时各读各的那一段，
    -- 不会读到别的店还没提交的行（主库没开读已提交快照，读到就要等，互相等就是死锁）。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND [name] = N'CX_StoreStockMovement_Store_Product')
        CREATE UNIQUE CLUSTERED INDEX [CX_StoreStockMovement_Store_Product]
            ON [dbo].[StoreStockMovement] ([StoreCode], [ProductCode], [SetCodeId], [EffectiveAt], [MovementGuid]);
    -- 一张单据入过多少、撤销过没有。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND [name] = N'IX_StoreStockMovement_Source')
        CREATE NONCLUSTERED INDEX [IX_StoreStockMovement_Source]
            ON [dbo].[StoreStockMovement] ([SourceGuid], [SourceLineGuid]);
    -- 今天入库多少、近 30 天撤销几次。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND [name] = N'IX_StoreStockMovement_Store_Occurred')
        CREATE NONCLUSTERED INDEX [IX_StoreStockMovement_Store_Occurred]
            ON [dbo].[StoreStockMovement] ([StoreCode], [OccurredAtUtc]);
    -- 进货单的一行（套装是一行 × 一个子项）同一时间只能有一笔生效的入库：两个人同时点、或手动和自动撞上时由数据库兜底。
    -- 仓库订单可以分几次签收，同一行会有几笔，不在这条约束里（入库前先锁订单行再算差额）。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND [name] = N'UX_StoreStockMovement_ActiveInvoiceLine')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockMovement_ActiveInvoiceLine]
            ON [dbo].[StoreStockMovement] ([SourceLineGuid], [SetCodeId])
            WHERE [MovementType] = 1 AND [IsReversed] = 0 AND [IsReversal] = 0;
    -- 一笔流水只能被撤销一次。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND [name] = N'UX_StoreStockMovement_Reverses')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockMovement_Reverses]
            ON [dbo].[StoreStockMovement] ([ReversesMovementGuid])
            WHERE [ReversesMovementGuid] IS NOT NULL;
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockSetChildDailySales') AND [name] = N'IX_StoreStockSetChildDailySales_Product')
        CREATE NONCLUSTERED INDEX [IX_StoreStockSetChildDailySales_Product]
            ON [dbo].[StoreStockSetChildDailySales] ([StoreCode], [ProductCode], [SalesDate]) INCLUDE ([Quantity]);

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), seed.[Code], seed.[Name], N'分店管理', seed.[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Inventory.View', N'查看分店库存',
             N'移动端「库存管理」与 Web「分店库存」- 查看每个商品的当前库存、来源和库存流水；只能看自己所属的分店，不显示进货价和金额'),
            (N'Inventory.Receive', N'分店入库与撤销入库',
             N'移动端「库存管理」与 Web「分店库存」- 供应商进货单和仓库订单入库、逐行改实收、撤销入库；只能操作自己所属的分店，需同时拥有「查看分店库存」'),
            (N'Inventory.Manage', N'管理分店库存',
             N'移动端「库存管理」与 Web「分店库存」- 查看全部分店的库存；在 Web 上按分店启用或关闭库存，设置启用日、新店模式和自动入库规则')
        ) seed([Code], [Name], [Description])
        WHERE NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] existing WHERE existing.[Code] = seed.[Code]);
    END;

    -- 角色有过这条授权（包括后来被管理员取消的）就不再插，重跑不会把取消的加回来。
    -- 生产角色名全是英文（店长 = StoreManager、订货账号 = Order）；中文别名只为和种子模板一致，生产里没有。
    -- 店员（StoreStaff）不在这里授：打卡上班后按角色自动可用，见 Features/StoreInventory 的在班判断。
    IF OBJECT_ID(N'[dbo].[HBwebSysRolePermissions]', N'U') IS NOT NULL AND OBJECT_ID(N'[dbo].[Role]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HBwebSysRolePermissions]
            ([Id], [RoleGuid], [PermissionCode], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), r.[RoleGUID], seed.[PermissionCode],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'StoreManager', N'Inventory.View'), (N'StoreManager', N'Inventory.Receive'),
            (N'店长', N'Inventory.View'), (N'店长', N'Inventory.Receive'),
            (N'Order', N'Inventory.View'), (N'Order', N'Inventory.Receive'),
            (N'订货员', N'Inventory.View'), (N'订货员', N'Inventory.Receive'),
            (N'WarehouseManager', N'Inventory.Manage')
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

    // 只读门禁：四张表的列类型、长度（nvarchar 按字节计，max 是 -1；0 表示不校验长度）、小数位、可空性，
    // 主键和索引的键列，两个过滤唯一索引，以及三个权限码。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.StoreStock', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockMovement', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockSetChildDailySales', N'U') IS NULL
    THROW 53360, N'Store inventory tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStock', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStock', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreStock', N'SetCodeId', N'nvarchar', 100, 0, 0),
      (N'StoreStock', N'Source', N'int', 0, 0, 0),
      (N'StoreStock', N'BaselineQuantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'BaselineAt', N'datetime2', 0, 0, 1),
      (N'StoreStock', N'MovementQuantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'SalesQuantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'OpeningQuantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'SalesToday', N'decimal', 0, 2, 0),
      (N'StoreStock', N'Quantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'PredictedQuantity', N'decimal', 0, 2, 1),
      (N'StoreStock', N'PredictedConfidence', N'int', 0, 0, 1),
      (N'StoreStock', N'IsOversold', N'bit', 0, 0, 0),
      (N'StoreStock', N'UnresolvedSalesQuantity', N'decimal', 0, 2, 0),
      (N'StoreStock', N'LastCountedAt', N'datetime2', 0, 0, 1),
      (N'StoreStock', N'LastReceivedAt', N'datetime2', 0, 0, 1),
      (N'StoreStock', N'LastReceivedQuantity', N'decimal', 0, 2, 1),
      (N'StoreStock', N'Sales28Days', N'decimal', 0, 2, 0),
      (N'StoreStock', N'AverageDailySales', N'decimal', 0, 4, 0),
      (N'StoreStock', N'DaysOfCover', N'decimal', 0, 2, 1),
      (N'StoreStock', N'IsActive', N'bit', 0, 0, 0),
      (N'StoreStock', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStock', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockMovement', N'MovementGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockMovement', N'BatchGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockMovement', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockMovement', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockMovement', N'SetCodeId', N'nvarchar', 100, 0, 0),
      (N'StoreStockMovement', N'MovementType', N'int', 0, 0, 0),
      (N'StoreStockMovement', N'Quantity', N'decimal', 0, 2, 0),
      (N'StoreStockMovement', N'DocumentQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockMovement', N'OccurredAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockMovement', N'EffectiveAt', N'datetime2', 0, 0, 0),
      (N'StoreStockMovement', N'SourceGuid', N'nvarchar', 510, 0, 1),
      (N'StoreStockMovement', N'SourceLineGuid', N'nvarchar', 510, 0, 1),
      (N'StoreStockMovement', N'SourceNo', N'nvarchar', 200, 0, 1),
      (N'StoreStockMovement', N'Method', N'int', 0, 0, 0),
      (N'StoreStockMovement', N'Reason', N'nvarchar', 100, 0, 1),
      (N'StoreStockMovement', N'Note', N'nvarchar', 600, 0, 1),
      (N'StoreStockMovement', N'OperatorUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockMovement', N'OperatorName', N'nvarchar', 200, 0, 0),
      (N'StoreStockMovement', N'IsReversal', N'bit', 0, 0, 0),
      (N'StoreStockMovement', N'ReversesMovementGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockMovement', N'IsReversed', N'bit', 0, 0, 0),
      (N'StoreStockMovement', N'ReversedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockMovement', N'PriorInboundDate', N'datetime2', 0, 0, 1),
      (N'StoreStockSetting', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockSetting', N'IsEnabled', N'bit', 0, 0, 0),
      (N'StoreStockSetting', N'EnabledDate', N'date', 0, 0, 0),
      (N'StoreStockSetting', N'IsNewStoreMode', N'bit', 0, 0, 0),
      (N'StoreStockSetting', N'AutoReceiveOnSign', N'bit', 0, 0, 0),
      (N'StoreStockSetting', N'AutoReceiveInvoiceDays', N'int', 0, 0, 1),
      (N'StoreStockSetting', N'StockDate', N'date', 0, 0, 1),
      (N'StoreStockSetting', N'SalesSyncedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockSetting', N'LastRecalculatedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockSetting', N'UntrackedProductCount', N'int', 0, 0, 0),
      (N'StoreStockSetting', N'SetSalesBuiltFrom', N'date', 0, 0, 1),
      (N'StoreStockSetting', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockSetting', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockSetting', N'UpdatedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockSetChildDailySales', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockSetChildDailySales', N'SalesDate', N'date', 0, 0, 0),
      (N'StoreStockSetChildDailySales', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockSetChildDailySales', N'SetCodeId', N'nvarchar', 100, 0, 0),
      (N'StoreStockSetChildDailySales', N'Quantity', N'decimal', 0, 2, 0),
      (N'StoreStockSetChildDailySales', N'CandidatesJson', N'nvarchar', -1, 0, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [scale], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR (expected.[type_name] = N'decimal' AND (c.[precision] <> 18 OR c.[scale] <> expected.[scale]))
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53361, N'Store inventory column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStock', N'PK_StoreStock', N'StoreCode,ProductCode,SetCodeId'),
      (N'StoreStockMovement', N'PK_StoreStockMovement', N'MovementGuid'),
      (N'StoreStockSetting', N'PK_StoreStockSetting', N'StoreCode'),
      (N'StoreStockSetChildDailySales', N'PK_StoreStockSetChildDailySales', N'StoreCode,SalesDate,ProductCode,SetCodeId')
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
    THROW 53362, N'Store inventory primary key is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStockMovement', N'CX_StoreStockMovement_Store_Product', N'StoreCode,ProductCode,SetCodeId,EffectiveAt,MovementGuid', 1),
      (N'StoreStockMovement', N'IX_StoreStockMovement_Source', N'SourceGuid,SourceLineGuid', 2),
      (N'StoreStockMovement', N'IX_StoreStockMovement_Store_Occurred', N'StoreCode,OccurredAtUtc', 2),
      (N'StoreStockSetChildDailySales', N'IX_StoreStockSetChildDailySales_Product', N'StoreCode,ProductCode,SalesDate', 2)
    ) expected([table_name], [index_name], [keys], [index_type])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[name] = expected.[index_name]
          AND i.[type] = expected.[index_type] AND i.[is_disabled] = 0 AND i.[has_filter] = 0
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[keys]
    )
)
    THROW 53363, N'Store inventory index is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND i.[name] = N'UX_StoreStockMovement_ActiveInvoiceLine'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 1
      AND i.[filter_definition] LIKE N'%MovementType%=(1)%' AND i.[filter_definition] LIKE N'%IsReversed%=(0)%'
      AND i.[filter_definition] LIKE N'%IsReversal%=(0)%'
      AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
           FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = N'SourceLineGuid,SetCodeId'
)
    THROW 53364, N'Store inventory active invoice line unique index is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.StoreStockMovement') AND i.[name] = N'UX_StoreStockMovement_Reverses'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 1
      AND i.[filter_definition] LIKE N'%ReversesMovementGuid%IS NOT NULL%'
      AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
           FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = N'ReversesMovementGuid'
)
    THROW 53365, N'Store inventory reversal unique index is incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF (SELECT COUNT(DISTINCT [Code]) FROM [dbo].[HbwebSysPermissions]
        WHERE [Code] IN (N'Inventory.View', N'Inventory.Receive', N'Inventory.Manage')) <> 3
        THROW 53366, N'Store inventory permissions are missing.', 1;
END;
""";
}
