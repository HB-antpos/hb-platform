namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店库存第 3 批：供应商订货推荐（迁移 20270102.002-store-reorder，方案 docs/plans/2026-12-31-store-inventory.md 3.9、第 4、5 节）。
/// 新建 StoreReorderSuggestion、StoreReorderRun、StoreReorderPlacedOrder（和明细 StoreReorderPlacedOrderLine）、
/// LocalSupplierReorderSetting、StoreReorderOpportunity、StoreReorderDismissal、ProductOrderInner，都是空表；
/// 写入权限码 Inventory.Reorder，授给现有的 StoreManager、Order 角色（管理员自动拥有，仓库经理经 Inventory.Manage 具备）。
/// 不碰任何既有业务表：没有一家店启用库存时，订货推荐的任务不跑、入口不出现、接口返回「还没有启用库存」。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。旧版不读这几张表，回滚镜像不受影响，表留着无害。
/// 实体不进 SqlSugarContext 的自动建表清单。错误号 53380–53384，只出现在 VerifySql。
/// </summary>
internal static class StoreReorderSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    -- 一家店一个要留意的商品一行，每天开门前整店换一遍，只留最新一版。
    IF OBJECT_ID(N'dbo.StoreReorderSuggestion', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[StoreReorderSuggestion] (
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SupplierCode] nvarchar(50) NOT NULL,
            [RunDate] date NOT NULL,
            [Status] int NOT NULL,
            [StockQuantity] decimal(18,2) NULL,
            [StockSource] int NOT NULL,
            [StockConfidence] int NULL,
            [LastCountedAt] datetime2 NULL,
            [ChildCount] int NOT NULL,
            [OutOfStockChildCount] int NOT NULL,
            [Sales28Days] decimal(18,2) NOT NULL,
            [LastYearSales28Days] decimal(18,2) NULL,
            [RecentDailySales] decimal(18,4) NOT NULL,
            [LastYearDailySales] decimal(18,4) NULL,
            [YearOverYearRatio] decimal(18,4) NULL,
            [ForecastDailySales] decimal(18,4) NOT NULL,
            [CoverDays] int NOT NULL,
            [LeadSafetyDays] int NOT NULL,
            [DaysOfCover] decimal(18,2) NULL,
            [OnOrderQuantity] decimal(18,2) NOT NULL,
            [OnOrderDate] date NULL,
            [TargetQuantity] decimal(18,2) NOT NULL,
            [MinOrderQuantity] int NOT NULL,
            [SuggestedQuantity] int NOT NULL,
            [PurchasePrice] decimal(18,4) NULL,
            [RetailPrice] decimal(18,2) NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_StoreReorderSuggestion] PRIMARY KEY CLUSTERED ([StoreCode], [ProductCode])
        );
        -- 一家店重算一次要换掉几千行；不让行锁升级成表锁，免得别的店这时打开推荐表要等。
        ALTER TABLE [dbo].[StoreReorderSuggestion] SET (LOCK_ESCALATION = DISABLE);
    END;

    -- StoreCode 为空串的那一行 = 全公司的最小订货量那天算过了。
    IF OBJECT_ID(N'dbo.StoreReorderRun', N'U') IS NULL
        CREATE TABLE [dbo].[StoreReorderRun] (
            [StoreCode] nvarchar(50) NOT NULL,
            [RunDate] date NOT NULL,
            [Status] int NOT NULL,
            [Trigger] int NOT NULL,
            [AttemptCount] int NOT NULL,
            [StartedAtUtc] datetime2 NOT NULL,
            [CompletedAtUtc] datetime2 NOT NULL,
            [DurationMs] int NOT NULL,
            [SuggestionCount] int NOT NULL,
            [OpportunityCount] int NOT NULL,
            [ErrorMessage] nvarchar(1000) NULL,
            [TriggeredByName] nvarchar(100) NULL,
            CONSTRAINT [PK_StoreReorderRun] PRIMARY KEY CLUSTERED ([StoreCode], [RunDate])
        );

    IF OBJECT_ID(N'dbo.StoreReorderPlacedOrder', N'U') IS NULL
        CREATE TABLE [dbo].[StoreReorderPlacedOrder] (
            [PlacedOrderGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreReorderPlacedOrder] PRIMARY KEY CLUSTERED,
            [StoreCode] nvarchar(50) NOT NULL,
            [SupplierCode] nvarchar(50) NOT NULL,
            [PlacedDate] date NOT NULL,
            [ExpiresDate] date NOT NULL,
            [Status] int NOT NULL,
            [LineCount] int NOT NULL,
            [TotalQuantity] decimal(18,2) NOT NULL,
            [Note] nvarchar(300) NULL,
            [CreatedByUserGuid] nvarchar(50) NULL,
            [CreatedByName] nvarchar(100) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [ClosedAtUtc] datetime2 NULL
        );

    IF OBJECT_ID(N'dbo.StoreReorderPlacedOrderLine', N'U') IS NULL
        CREATE TABLE [dbo].[StoreReorderPlacedOrderLine] (
            [LineGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreReorderPlacedOrderLine] PRIMARY KEY CLUSTERED,
            [PlacedOrderGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            [ArrivedQuantity] decimal(18,2) NOT NULL,
            [IsOpen] bit NOT NULL
        );

    -- 空着的列 = 用上一级的值。两个编码都是空串的那一行放「别店好卖」的门槛。
    IF OBJECT_ID(N'dbo.LocalSupplierReorderSetting', N'U') IS NULL
        CREATE TABLE [dbo].[LocalSupplierReorderSetting] (
            [SupplierCode] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [OrderCycleDays] int NULL,
            [LeadTimeDays] int NULL,
            [SafetyDays] int NULL,
            [MinOrderAmount] decimal(18,2) NULL,
            [OpportunityMinStores] int NULL,
            [OpportunityMinAverageSales] decimal(18,2) NULL,
            [OpportunityDismissDays] int NULL,
            [UpdatedByName] nvarchar(100) NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_LocalSupplierReorderSetting] PRIMARY KEY CLUSTERED ([SupplierCode], [StoreCode])
        );

    IF OBJECT_ID(N'dbo.StoreReorderOpportunity', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[StoreReorderOpportunity] (
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SupplierCode] nvarchar(50) NOT NULL,
            [RunDate] date NOT NULL,
            [Status] int NOT NULL,
            [SellingStoreCount] int NOT NULL,
            [AverageStoreSales28Days] decimal(18,2) NOT NULL,
            [AverageStoreDailySales] decimal(18,4) NOT NULL,
            [StoreScaleFactor] decimal(18,4) NOT NULL,
            [CoverDays] int NOT NULL,
            [MinOrderQuantity] int NOT NULL,
            [FirstOrderQuantity] int NOT NULL,
            [AddedQuantity] int NULL,
            [IsNewProduct] bit NOT NULL,
            [LastYearForwardRatio] decimal(18,4) NULL,
            [PurchasePrice] decimal(18,4) NULL,
            [RetailPrice] decimal(18,2) NULL,
            [Rank] int NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_StoreReorderOpportunity] PRIMARY KEY CLUSTERED ([StoreCode], [ProductCode])
        );
        ALTER TABLE [dbo].[StoreReorderOpportunity] SET (LOCK_ESCALATION = DISABLE);
    END;

    -- StoreCode 为空串 = 总部排除（全部分店）；只增不删，取消时把 IsActive 关掉。
    IF OBJECT_ID(N'dbo.StoreReorderDismissal', N'U') IS NULL
        CREATE TABLE [dbo].[StoreReorderDismissal] (
            [DismissalGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreReorderDismissal] PRIMARY KEY CLUSTERED,
            [StoreCode] nvarchar(50) NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [Reason] nvarchar(200) NULL,
            [ExpiresDate] date NULL,
            [IsActive] bit NOT NULL,
            [CreatedByUserGuid] nvarchar(50) NULL,
            [CreatedByName] nvarchar(100) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [RevokedByName] nvarchar(100) NULL,
            [RevokedAtUtc] datetime2 NULL
        );

    -- 全公司一个商品一行，所有分店共用。
    IF OBJECT_ID(N'dbo.ProductOrderInner', N'U') IS NULL
        CREATE TABLE [dbo].[ProductOrderInner] (
            [ProductCode] nvarchar(50) NOT NULL CONSTRAINT [PK_ProductOrderInner] PRIMARY KEY CLUSTERED,
            [HistoryQuantity] int NULL,
            [Source] int NOT NULL,
            [OrderLineCount] int NOT NULL,
            [MatchedLineCount] int NOT NULL,
            [InvoiceLineCount] int NOT NULL,
            [WarehouseOrderLineCount] int NOT NULL,
            [ArchiveQuantity] int NULL,
            [ManualQuantity] int NULL,
            [ManualByName] nvarchar(100) NULL,
            [ManualAtUtc] datetime2 NULL,
            [EffectiveQuantity] int NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL
        );

    -- 推荐表按「分店 + 供应商」看。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderSuggestion') AND [name] = N'IX_StoreReorderSuggestion_Supplier')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderSuggestion_Supplier]
            ON [dbo].[StoreReorderSuggestion] ([StoreCode], [SupplierCode], [Status]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderOpportunity') AND [name] = N'IX_StoreReorderOpportunity_Supplier')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderOpportunity_Supplier]
            ON [dbo].[StoreReorderOpportunity] ([StoreCode], [SupplierCode], [Rank]);
    -- 一家店还在等到货的「已下单」。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderPlacedOrder') AND [name] = N'IX_StoreReorderPlacedOrder_Store')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderPlacedOrder_Store]
            ON [dbo].[StoreReorderPlacedOrder] ([StoreCode], [Status], [PlacedDate]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderPlacedOrderLine') AND [name] = N'IX_StoreReorderPlacedOrderLine_Order')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderPlacedOrderLine_Order]
            ON [dbo].[StoreReorderPlacedOrderLine] ([PlacedOrderGuid]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderPlacedOrderLine') AND [name] = N'IX_StoreReorderPlacedOrderLine_Open')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderPlacedOrderLine_Open]
            ON [dbo].[StoreReorderPlacedOrderLine] ([StoreCode], [IsOpen], [ProductCode]) INCLUDE ([Quantity]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreReorderDismissal') AND [name] = N'IX_StoreReorderDismissal_Store_Product')
        CREATE NONCLUSTERED INDEX [IX_StoreReorderDismissal_Store_Product]
            ON [dbo].[StoreReorderDismissal] ([StoreCode], [ProductCode]);

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), seed.[Code], seed.[Name], N'分店管理', seed.[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Inventory.Reorder', N'分店订货推荐',
             N'移动端「订货推荐」与 Web「供应商订货推荐」- 查看本店各供应商的订货推荐（含进货价和订货金额）、标记已下单；把别店好卖的商品加入订货或点「不要」；只能操作自己所属的分店。店员打卡上班后自动可用，那时不显示进货价和金额')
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
            (N'StoreManager', N'Inventory.Reorder'),
            (N'店长', N'Inventory.Reorder'),
            (N'Order', N'Inventory.Reorder'),
            (N'订货员', N'Inventory.Reorder')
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

    // 只读门禁：八张表的列类型、长度（nvarchar 按字节计；0 表示不校验长度）、小数位、可空性，
    // 主键和索引的键列，以及权限码。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.StoreReorderSuggestion', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreReorderRun', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreReorderPlacedOrder', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreReorderPlacedOrderLine', N'U') IS NULL
    OR OBJECT_ID(N'dbo.LocalSupplierReorderSetting', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreReorderOpportunity', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreReorderDismissal', N'U') IS NULL
    OR OBJECT_ID(N'dbo.ProductOrderInner', N'U') IS NULL
    THROW 53380, N'Store reorder tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreReorderSuggestion', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderSuggestion', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderSuggestion', N'SupplierCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderSuggestion', N'RunDate', N'date', 0, 0, 0),
      (N'StoreReorderSuggestion', N'Status', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'StockQuantity', N'decimal', 0, 2, 1),
      (N'StoreReorderSuggestion', N'StockSource', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'StockConfidence', N'int', 0, 0, 1),
      (N'StoreReorderSuggestion', N'LastCountedAt', N'datetime2', 0, 0, 1),
      (N'StoreReorderSuggestion', N'ChildCount', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'OutOfStockChildCount', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'Sales28Days', N'decimal', 0, 2, 0),
      (N'StoreReorderSuggestion', N'LastYearSales28Days', N'decimal', 0, 2, 1),
      (N'StoreReorderSuggestion', N'RecentDailySales', N'decimal', 0, 4, 0),
      (N'StoreReorderSuggestion', N'LastYearDailySales', N'decimal', 0, 4, 1),
      (N'StoreReorderSuggestion', N'YearOverYearRatio', N'decimal', 0, 4, 1),
      (N'StoreReorderSuggestion', N'ForecastDailySales', N'decimal', 0, 4, 0),
      (N'StoreReorderSuggestion', N'CoverDays', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'LeadSafetyDays', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'DaysOfCover', N'decimal', 0, 2, 1),
      (N'StoreReorderSuggestion', N'OnOrderQuantity', N'decimal', 0, 2, 0),
      (N'StoreReorderSuggestion', N'OnOrderDate', N'date', 0, 0, 1),
      (N'StoreReorderSuggestion', N'TargetQuantity', N'decimal', 0, 2, 0),
      (N'StoreReorderSuggestion', N'MinOrderQuantity', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'SuggestedQuantity', N'int', 0, 0, 0),
      (N'StoreReorderSuggestion', N'PurchasePrice', N'decimal', 0, 4, 1),
      (N'StoreReorderSuggestion', N'RetailPrice', N'decimal', 0, 2, 1),
      (N'StoreReorderSuggestion', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderRun', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderRun', N'RunDate', N'date', 0, 0, 0),
      (N'StoreReorderRun', N'Status', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'Trigger', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'AttemptCount', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'StartedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderRun', N'CompletedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderRun', N'DurationMs', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'SuggestionCount', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'OpportunityCount', N'int', 0, 0, 0),
      (N'StoreReorderRun', N'ErrorMessage', N'nvarchar', 2000, 0, 1),
      (N'StoreReorderRun', N'TriggeredByName', N'nvarchar', 200, 0, 1),
      (N'StoreReorderPlacedOrder', N'PlacedOrderGuid', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrder', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrder', N'SupplierCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrder', N'PlacedDate', N'date', 0, 0, 0),
      (N'StoreReorderPlacedOrder', N'ExpiresDate', N'date', 0, 0, 0),
      (N'StoreReorderPlacedOrder', N'Status', N'int', 0, 0, 0),
      (N'StoreReorderPlacedOrder', N'LineCount', N'int', 0, 0, 0),
      (N'StoreReorderPlacedOrder', N'TotalQuantity', N'decimal', 0, 2, 0),
      (N'StoreReorderPlacedOrder', N'Note', N'nvarchar', 600, 0, 1),
      (N'StoreReorderPlacedOrder', N'CreatedByUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreReorderPlacedOrder', N'CreatedByName', N'nvarchar', 200, 0, 0),
      (N'StoreReorderPlacedOrder', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderPlacedOrder', N'ClosedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreReorderPlacedOrderLine', N'LineGuid', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrderLine', N'PlacedOrderGuid', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrderLine', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrderLine', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderPlacedOrderLine', N'Quantity', N'decimal', 0, 2, 0),
      (N'StoreReorderPlacedOrderLine', N'ArrivedQuantity', N'decimal', 0, 2, 0),
      (N'StoreReorderPlacedOrderLine', N'IsOpen', N'bit', 0, 0, 0),
      (N'LocalSupplierReorderSetting', N'SupplierCode', N'nvarchar', 100, 0, 0),
      (N'LocalSupplierReorderSetting', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'LocalSupplierReorderSetting', N'OrderCycleDays', N'int', 0, 0, 1),
      (N'LocalSupplierReorderSetting', N'LeadTimeDays', N'int', 0, 0, 1),
      (N'LocalSupplierReorderSetting', N'SafetyDays', N'int', 0, 0, 1),
      (N'LocalSupplierReorderSetting', N'MinOrderAmount', N'decimal', 0, 2, 1),
      (N'LocalSupplierReorderSetting', N'OpportunityMinStores', N'int', 0, 0, 1),
      (N'LocalSupplierReorderSetting', N'OpportunityMinAverageSales', N'decimal', 0, 2, 1),
      (N'LocalSupplierReorderSetting', N'OpportunityDismissDays', N'int', 0, 0, 1),
      (N'LocalSupplierReorderSetting', N'UpdatedByName', N'nvarchar', 200, 0, 1),
      (N'LocalSupplierReorderSetting', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderOpportunity', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderOpportunity', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderOpportunity', N'SupplierCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderOpportunity', N'RunDate', N'date', 0, 0, 0),
      (N'StoreReorderOpportunity', N'Status', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'SellingStoreCount', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'AverageStoreSales28Days', N'decimal', 0, 2, 0),
      (N'StoreReorderOpportunity', N'AverageStoreDailySales', N'decimal', 0, 4, 0),
      (N'StoreReorderOpportunity', N'StoreScaleFactor', N'decimal', 0, 4, 0),
      (N'StoreReorderOpportunity', N'CoverDays', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'MinOrderQuantity', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'FirstOrderQuantity', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'AddedQuantity', N'int', 0, 0, 1),
      (N'StoreReorderOpportunity', N'IsNewProduct', N'bit', 0, 0, 0),
      (N'StoreReorderOpportunity', N'LastYearForwardRatio', N'decimal', 0, 4, 1),
      (N'StoreReorderOpportunity', N'PurchasePrice', N'decimal', 0, 4, 1),
      (N'StoreReorderOpportunity', N'RetailPrice', N'decimal', 0, 2, 1),
      (N'StoreReorderOpportunity', N'Rank', N'int', 0, 0, 0),
      (N'StoreReorderOpportunity', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderOpportunity', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderDismissal', N'DismissalGuid', N'nvarchar', 100, 0, 0),
      (N'StoreReorderDismissal', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderDismissal', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreReorderDismissal', N'Reason', N'nvarchar', 400, 0, 1),
      (N'StoreReorderDismissal', N'ExpiresDate', N'date', 0, 0, 1),
      (N'StoreReorderDismissal', N'IsActive', N'bit', 0, 0, 0),
      (N'StoreReorderDismissal', N'CreatedByUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreReorderDismissal', N'CreatedByName', N'nvarchar', 200, 0, 0),
      (N'StoreReorderDismissal', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreReorderDismissal', N'RevokedByName', N'nvarchar', 200, 0, 1),
      (N'StoreReorderDismissal', N'RevokedAtUtc', N'datetime2', 0, 0, 1),
      (N'ProductOrderInner', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'ProductOrderInner', N'HistoryQuantity', N'int', 0, 0, 1),
      (N'ProductOrderInner', N'Source', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'OrderLineCount', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'MatchedLineCount', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'InvoiceLineCount', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'WarehouseOrderLineCount', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'ArchiveQuantity', N'int', 0, 0, 1),
      (N'ProductOrderInner', N'ManualQuantity', N'int', 0, 0, 1),
      (N'ProductOrderInner', N'ManualByName', N'nvarchar', 200, 0, 1),
      (N'ProductOrderInner', N'ManualAtUtc', N'datetime2', 0, 0, 1),
      (N'ProductOrderInner', N'EffectiveQuantity', N'int', 0, 0, 0),
      (N'ProductOrderInner', N'UpdatedAtUtc', N'datetime2', 0, 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [scale], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR (expected.[type_name] = N'decimal' AND (c.[precision] <> 18 OR c.[scale] <> expected.[scale]))
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53381, N'Store reorder column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreReorderSuggestion', N'PK_StoreReorderSuggestion', N'StoreCode,ProductCode'),
      (N'StoreReorderRun', N'PK_StoreReorderRun', N'StoreCode,RunDate'),
      (N'StoreReorderPlacedOrder', N'PK_StoreReorderPlacedOrder', N'PlacedOrderGuid'),
      (N'StoreReorderPlacedOrderLine', N'PK_StoreReorderPlacedOrderLine', N'LineGuid'),
      (N'LocalSupplierReorderSetting', N'PK_LocalSupplierReorderSetting', N'SupplierCode,StoreCode'),
      (N'StoreReorderOpportunity', N'PK_StoreReorderOpportunity', N'StoreCode,ProductCode'),
      (N'StoreReorderDismissal', N'PK_StoreReorderDismissal', N'DismissalGuid'),
      (N'ProductOrderInner', N'PK_ProductOrderInner', N'ProductCode')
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
    THROW 53382, N'Store reorder primary key is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreReorderSuggestion', N'IX_StoreReorderSuggestion_Supplier', N'StoreCode,SupplierCode,Status'),
      (N'StoreReorderOpportunity', N'IX_StoreReorderOpportunity_Supplier', N'StoreCode,SupplierCode,Rank'),
      (N'StoreReorderPlacedOrder', N'IX_StoreReorderPlacedOrder_Store', N'StoreCode,Status,PlacedDate'),
      (N'StoreReorderPlacedOrderLine', N'IX_StoreReorderPlacedOrderLine_Order', N'PlacedOrderGuid'),
      (N'StoreReorderPlacedOrderLine', N'IX_StoreReorderPlacedOrderLine_Open', N'StoreCode,IsOpen,ProductCode'),
      (N'StoreReorderDismissal', N'IX_StoreReorderDismissal_Store_Product', N'StoreCode,ProductCode')
    ) expected([table_name], [index_name], [keys])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[name] = expected.[index_name]
          AND i.[type] = 2 AND i.[is_disabled] = 0 AND i.[has_filter] = 0
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[keys]
    )
)
    THROW 53383, N'Store reorder index is incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'Inventory.Reorder')
        THROW 53384, N'Store reorder permission is missing.', 1;
END;
""";
}
