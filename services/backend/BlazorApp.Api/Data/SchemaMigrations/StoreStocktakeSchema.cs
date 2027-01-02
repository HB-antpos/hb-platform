namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店库存第 2 批（迁移 20270102.001-store-stocktake，方案 docs/plans/2026-12-31-store-inventory.md 3.5、3.7、第 4、5 节）：
/// 新建 StoreStockArea、StoreStockCount、StoreStockCountLine、StoreStockCountUnclaimed、StoreStockAdjustment 五张空表；
/// 给第 1 批的 StoreStockSetting 加两个可空列（盘点「差得多」的门槛，空 = 用默认的 3 件 / $20）；
/// 写入权限码 Inventory.Count / Inventory.Adjust，授给现有的 StoreManager、Order 角色（管理员自动拥有）。
/// 不碰任何既有业务表的数据：没有一家店启用库存时，跑完迁移后所有现有页面和接口与原来完全一样。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版重算已启用的店的库存时会读盘点行和盘点区域）。
/// 旧版不读新表、不读新列，回滚镜像不受影响，表和列留着无害。实体不进 SqlSugarContext 的自动建表清单。
/// 盘点单有两个带过滤条件的唯一索引，手工用 sqlcmd 写这张表要加 -I。
/// 错误号 53370–53375，只出现在 VerifySql。
/// </summary>
internal static class StoreStocktakeSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    -- 盘点区域：每家店自己建。停用的也占着名字，重新启用就行。
    IF OBJECT_ID(N'dbo.StoreStockArea', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockArea] (
            [AreaGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockArea] PRIMARY KEY,
            [StoreCode] nvarchar(50) NOT NULL,
            [Name] nvarchar(50) NOT NULL,
            [SortOrder] int NOT NULL,
            [IsActive] bit NOT NULL,
            [DeactivatedAt] datetime2 NULL,
            [LastCountedAt] datetime2 NULL,
            [LastCountGuid] nvarchar(50) NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            [UpdatedByName] nvarchar(100) NULL
        );

    -- 盘点单：一个区域的一次盘点；AreaGuid 为空 = 单品盘点。
    IF OBJECT_ID(N'dbo.StoreStockCount', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockCount] (
            [CountGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockCount] PRIMARY KEY NONCLUSTERED,
            [StoreCode] nvarchar(50) NOT NULL,
            [AreaGuid] nvarchar(50) NULL,
            [AreaName] nvarchar(50) NULL,
            [Status] int NOT NULL,
            [StartedAtUtc] datetime2 NOT NULL,
            [StartedAt] datetime2 NOT NULL,
            [CounterUserGuid] nvarchar(50) NULL,
            [CounterName] nvarchar(100) NOT NULL,
            [SubmittedAtUtc] datetime2 NULL,
            [SubmittedAt] datetime2 NULL,
            [SubmittedByName] nvarchar(100) NULL,
            [VoidedAtUtc] datetime2 NULL,
            [VoidedByName] nvarchar(100) NULL,
            [VoidReason] nvarchar(200) NULL,
            [LineCount] int NOT NULL,
            [MatchedCount] int NOT NULL,
            [OverCount] int NOT NULL,
            [OverQuantity] decimal(18,2) NOT NULL,
            [ShortCount] int NOT NULL,
            [ShortQuantity] decimal(18,2) NOT NULL,
            [NoDataCount] int NOT NULL,
            [LargeCount] int NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL
        );

    -- 盘点行按盘点单聚集存放：录入、核对、看明细都是一张单一张单读。
    IF OBJECT_ID(N'dbo.StoreStockCountLine', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockCountLine] (
            [LineGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockCountLine] PRIMARY KEY NONCLUSTERED,
            [CountGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [AreaGuid] nvarchar(50) NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SetCodeId] nvarchar(50) NOT NULL,
            [ShelfQuantity] decimal(18,2) NOT NULL,
            [BoxQuantity] decimal(18,2) NOT NULL,
            [BoxCount] int NOT NULL,
            [CountedAt] datetime2 NOT NULL,
            [CountedAtUtc] datetime2 NOT NULL,
            [CountedByName] nvarchar(100) NOT NULL,
            [IsZeroFill] bit NOT NULL,
            [IsEffective] bit NOT NULL,
            [AreaClosedAt] datetime2 NULL,
            [SalesBeforeOnDay] decimal(18,2) NOT NULL,
            [SalesAfterOnDay] decimal(18,2) NOT NULL,
            [OtherAreaQuantity] decimal(18,2) NULL,
            [OtherAreaDetail] nvarchar(2000) NULL,
            [CountedQuantity] decimal(18,2) NULL,
            [SystemQuantity] decimal(18,2) NULL,
            [SystemSource] int NULL,
            [SystemCountedAt] datetime2 NULL,
            [PredictedQuantity] decimal(18,2) NULL,
            [PredictedConfidence] int NULL,
            [IsPredictedOversold] bit NOT NULL,
            [Difference] decimal(18,2) NULL,
            [IsLarge] bit NOT NULL,
            [UnitCost] decimal(18,4) NULL,
            [EntriesJson] nvarchar(max) NULL,
            [IsRemoved] bit NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL
        );

    IF OBJECT_ID(N'dbo.StoreStockCountUnclaimed', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockCountUnclaimed] (
            [UnclaimedGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockCountUnclaimed] PRIMARY KEY,
            [CountGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [Code] nvarchar(100) NOT NULL,
            [Quantity] decimal(18,2) NULL,
            [PhotoKey] nvarchar(300) NULL,
            [Note] nvarchar(300) NULL,
            [Status] int NOT NULL,
            [ClaimedProductCode] nvarchar(50) NULL,
            [ClaimedSetCodeId] nvarchar(50) NULL,
            [ResolvedAtUtc] datetime2 NULL,
            [ResolvedByName] nvarchar(100) NULL,
            [EntryId] nvarchar(50) NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [CreatedByName] nvarchar(100) NOT NULL
        );

    -- 自用、损耗、其它出入库的登记；库存的加减在流水表，这里多记原因、照片和当时的进货价。
    IF OBJECT_ID(N'dbo.StoreStockAdjustment', N'U') IS NULL
        CREATE TABLE [dbo].[StoreStockAdjustment] (
            [AdjustmentGuid] nvarchar(50) NOT NULL CONSTRAINT [PK_StoreStockAdjustment] PRIMARY KEY,
            [StoreCode] nvarchar(50) NOT NULL,
            [MovementType] int NOT NULL,
            [ProductCode] nvarchar(50) NOT NULL,
            [SetCodeId] nvarchar(50) NOT NULL,
            [Quantity] decimal(18,2) NOT NULL,
            [Reason] nvarchar(50) NOT NULL,
            [Note] nvarchar(300) NULL,
            [PhotoKeys] nvarchar(1000) NULL,
            [UnitCost] decimal(18,4) NULL,
            [OccurredAtUtc] datetime2 NOT NULL,
            [EffectiveAt] datetime2 NOT NULL,
            [OperatorUserGuid] nvarchar(50) NULL,
            [OperatorName] nvarchar(100) NOT NULL,
            [RequestId] nvarchar(50) NOT NULL,
            [MovementGuid] nvarchar(50) NOT NULL,
            [IsReversed] bit NOT NULL,
            [ReversedAtUtc] datetime2 NULL,
            [ReversedByName] nvarchar(100) NULL
        );

    -- 盘点「差得多」的门槛按店存：空 = 用默认值（3 件 / $20）。第 1 批的表只加列，不动已有的行。
    IF OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.StoreStockSetting', N'CountLargeQuantity') IS NULL
        ALTER TABLE [dbo].[StoreStockSetting] ADD [CountLargeQuantity] decimal(18,2) NULL;
    IF OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.StoreStockSetting', N'CountLargeAmount') IS NULL
        ALTER TABLE [dbo].[StoreStockSetting] ADD [CountLargeAmount] decimal(18,2) NULL;

    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockArea') AND [name] = N'UX_StoreStockArea_Store_Name')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockArea_Store_Name]
            ON [dbo].[StoreStockArea] ([StoreCode], [Name]);
    -- 盘点单按分店聚集存放：几家店同时提交、作废时各读各的那一段，不会读到别的店还没提交的行
    -- （主库没开读已提交快照，读到就要等，互相等就是死锁）。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCount') AND [name] = N'CX_StoreStockCount_Store_Started')
        CREATE UNIQUE CLUSTERED INDEX [CX_StoreStockCount_Store_Started]
            ON [dbo].[StoreStockCount] ([StoreCode], [StartedAtUtc], [CountGuid]);
    -- 一个区域同一时间只能有一张进行中的盘点单：两个人同时点「开始」时由数据库兜底，后到的接着同一张单盘。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCount') AND [name] = N'UX_StoreStockCount_OpenArea')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCount_OpenArea]
            ON [dbo].[StoreStockCount] ([StoreCode], [AreaGuid])
            WHERE [Status] = 1 AND [AreaGuid] IS NOT NULL;
    -- 单品盘点（不分区域）每人只有一张进行中的：连点两次「开始」时兜底。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCount') AND [name] = N'UX_StoreStockCount_OpenSingle')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCount_OpenSingle]
            ON [dbo].[StoreStockCount] ([StoreCode], [CounterUserGuid])
            WHERE [Status] = 1 AND [AreaGuid] IS NULL;
    -- 一张单里一个商品（套装是一个子项）只有一行：多码扫哪个码、分几次扫都记在这一行。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCountLine') AND [name] = N'CX_StoreStockCountLine_Count_Product')
        CREATE UNIQUE CLUSTERED INDEX [CX_StoreStockCountLine_Count_Product]
            ON [dbo].[StoreStockCountLine] ([CountGuid], [ProductCode], [SetCodeId]);
    -- 重算库存：一家店某个商品生效的盘点行。要读的列都带在索引里：少一列，表小的时候就会改成扫整张表，
    -- 扫到别的店、别的单正在写的行，又是互相等。StoreInventoryReader.LoadCountsAsync 多读一列，这里要跟着加。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCountLine') AND [name] = N'IX_StoreStockCountLine_Store_Product')
        CREATE NONCLUSTERED INDEX [IX_StoreStockCountLine_Store_Product]
            ON [dbo].[StoreStockCountLine] ([StoreCode], [ProductCode], [SetCodeId], [CountedAt])
            INCLUDE ([LineGuid], [AreaGuid], [ShelfQuantity], [BoxQuantity], [IsEffective], [AreaClosedAt], [SalesBeforeOnDay], [SalesAfterOnDay]);
    -- 进入一个区域时列出上次在这里盘到的商品。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCountLine') AND [name] = N'IX_StoreStockCountLine_Store_Area')
        CREATE NONCLUSTERED INDEX [IX_StoreStockCountLine_Store_Area]
            ON [dbo].[StoreStockCountLine] ([StoreCode], [AreaGuid], [CountedAt]);
    -- 同一次录入重复提交只记一条。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCountUnclaimed') AND [name] = N'UX_StoreStockCountUnclaimed_Count_Entry')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockCountUnclaimed_Count_Entry]
            ON [dbo].[StoreStockCountUnclaimed] ([CountGuid], [EntryId]);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockCountUnclaimed') AND [name] = N'IX_StoreStockCountUnclaimed_Store_Status')
        CREATE NONCLUSTERED INDEX [IX_StoreStockCountUnclaimed_Store_Status]
            ON [dbo].[StoreStockCountUnclaimed] ([StoreCode], [Status]);
    -- 同一次登记重复提交（断网重试、连点）只记一次；套装一次登记几个子项，一个子项一行。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockAdjustment') AND [name] = N'UX_StoreStockAdjustment_Store_Request')
        CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreStockAdjustment_Store_Request]
            ON [dbo].[StoreStockAdjustment] ([StoreCode], [RequestId], [SetCodeId]);
    -- 列表和统计都按分店当地时间筛选、排序。
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.StoreStockAdjustment') AND [name] = N'IX_StoreStockAdjustment_Store_Effective')
        CREATE NONCLUSTERED INDEX [IX_StoreStockAdjustment_Store_Effective]
            ON [dbo].[StoreStockAdjustment] ([StoreCode], [EffectiveAt]);

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), seed.[Code], seed.[Name], N'分店管理', seed.[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Inventory.Count', N'分店盘点',
             N'移动端「库存管理」与 Web「分店库存」- 建盘点区域、扫码盘点、提交和作废盘点单；只能操作自己所属的分店，需同时拥有「查看分店库存」'),
            (N'Inventory.Adjust', N'分店自用损耗与其它出入库',
             N'移动端「库存管理」与 Web「分店库存」- 登记和撤销自用、损耗、其它入库和其它出库；只能操作自己所属的分店，需同时拥有「查看分店库存」')
        ) seed([Code], [Name], [Description])
        WHERE NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] existing WHERE existing.[Code] = seed.[Code]);
    END;

    -- 已经有的授权不重复插。角色管理里取消授权是直接删行，这里认不出来：靠迁移账本只跑一次，
    -- 平时再执行 --schema=migrate 不会把取消的加回来，单独手工跑这段才会。
    -- 生产角色名全是英文（店长 = StoreManager、订货账号 = Order）；中文别名只为和种子模板一致，生产里没有。
    -- 店员（StoreStaff）不在这里授：打卡上班后按角色自动可用，见 Features/StoreInventory 的在班判断。
    IF OBJECT_ID(N'[dbo].[HBwebSysRolePermissions]', N'U') IS NOT NULL AND OBJECT_ID(N'[dbo].[Role]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HBwebSysRolePermissions]
            ([Id], [RoleGuid], [PermissionCode], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), r.[RoleGUID], seed.[PermissionCode],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'StoreManager', N'Inventory.Count'), (N'StoreManager', N'Inventory.Adjust'),
            (N'店长', N'Inventory.Count'), (N'店长', N'Inventory.Adjust'),
            (N'Order', N'Inventory.Count'), (N'Order', N'Inventory.Adjust'),
            (N'订货员', N'Inventory.Count'), (N'订货员', N'Inventory.Adjust')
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

    // 只读门禁：五张表和两个新列的类型、长度（nvarchar 按字节计，max 是 -1；0 表示不校验长度）、小数位、可空性，
    // 主键和索引的键列，进行中盘点单的过滤唯一索引，以及两个权限码。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.StoreStockArea', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockCount', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockCountLine', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockCountUnclaimed', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockAdjustment', N'U') IS NULL
    OR OBJECT_ID(N'dbo.StoreStockSetting', N'U') IS NULL
    THROW 53370, N'Store stocktake tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStockArea', N'AreaGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockArea', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockArea', N'Name', N'nvarchar', 100, 0, 0),
      (N'StoreStockArea', N'SortOrder', N'int', 0, 0, 0),
      (N'StoreStockArea', N'IsActive', N'bit', 0, 0, 0),
      (N'StoreStockArea', N'DeactivatedAt', N'datetime2', 0, 0, 1),
      (N'StoreStockArea', N'LastCountedAt', N'datetime2', 0, 0, 1),
      (N'StoreStockArea', N'LastCountGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockArea', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockArea', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockArea', N'UpdatedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockCount', N'CountGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockCount', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockCount', N'AreaGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockCount', N'AreaName', N'nvarchar', 100, 0, 1),
      (N'StoreStockCount', N'Status', N'int', 0, 0, 0),
      (N'StoreStockCount', N'StartedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCount', N'StartedAt', N'datetime2', 0, 0, 0),
      (N'StoreStockCount', N'CounterUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockCount', N'CounterName', N'nvarchar', 200, 0, 0),
      (N'StoreStockCount', N'SubmittedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockCount', N'SubmittedAt', N'datetime2', 0, 0, 1),
      (N'StoreStockCount', N'SubmittedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockCount', N'VoidedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockCount', N'VoidedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockCount', N'VoidReason', N'nvarchar', 400, 0, 1),
      (N'StoreStockCount', N'LineCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'MatchedCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'OverCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'OverQuantity', N'decimal', 0, 2, 0),
      (N'StoreStockCount', N'ShortCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'ShortQuantity', N'decimal', 0, 2, 0),
      (N'StoreStockCount', N'NoDataCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'LargeCount', N'int', 0, 0, 0),
      (N'StoreStockCount', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCountLine', N'LineGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountLine', N'CountGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountLine', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountLine', N'AreaGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockCountLine', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountLine', N'SetCodeId', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountLine', N'ShelfQuantity', N'decimal', 0, 2, 0),
      (N'StoreStockCountLine', N'BoxQuantity', N'decimal', 0, 2, 0),
      (N'StoreStockCountLine', N'BoxCount', N'int', 0, 0, 0),
      (N'StoreStockCountLine', N'CountedAt', N'datetime2', 0, 0, 0),
      (N'StoreStockCountLine', N'CountedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCountLine', N'CountedByName', N'nvarchar', 200, 0, 0),
      (N'StoreStockCountLine', N'IsZeroFill', N'bit', 0, 0, 0),
      (N'StoreStockCountLine', N'IsEffective', N'bit', 0, 0, 0),
      (N'StoreStockCountLine', N'AreaClosedAt', N'datetime2', 0, 0, 1),
      (N'StoreStockCountLine', N'SalesBeforeOnDay', N'decimal', 0, 2, 0),
      (N'StoreStockCountLine', N'SalesAfterOnDay', N'decimal', 0, 2, 0),
      (N'StoreStockCountLine', N'OtherAreaQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockCountLine', N'OtherAreaDetail', N'nvarchar', 4000, 0, 1),
      (N'StoreStockCountLine', N'CountedQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockCountLine', N'SystemQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockCountLine', N'SystemSource', N'int', 0, 0, 1),
      (N'StoreStockCountLine', N'SystemCountedAt', N'datetime2', 0, 0, 1),
      (N'StoreStockCountLine', N'PredictedQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockCountLine', N'PredictedConfidence', N'int', 0, 0, 1),
      (N'StoreStockCountLine', N'IsPredictedOversold', N'bit', 0, 0, 0),
      (N'StoreStockCountLine', N'Difference', N'decimal', 0, 2, 1),
      (N'StoreStockCountLine', N'IsLarge', N'bit', 0, 0, 0),
      (N'StoreStockCountLine', N'UnitCost', N'decimal', 0, 4, 1),
      (N'StoreStockCountLine', N'EntriesJson', N'nvarchar', -1, 0, 1),
      (N'StoreStockCountLine', N'IsRemoved', N'bit', 0, 0, 0),
      (N'StoreStockCountLine', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCountLine', N'UpdatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCountUnclaimed', N'UnclaimedGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountUnclaimed', N'CountGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountUnclaimed', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountUnclaimed', N'Code', N'nvarchar', 200, 0, 0),
      (N'StoreStockCountUnclaimed', N'Quantity', N'decimal', 0, 2, 1),
      (N'StoreStockCountUnclaimed', N'PhotoKey', N'nvarchar', 600, 0, 1),
      (N'StoreStockCountUnclaimed', N'Note', N'nvarchar', 600, 0, 1),
      (N'StoreStockCountUnclaimed', N'Status', N'int', 0, 0, 0),
      (N'StoreStockCountUnclaimed', N'ClaimedProductCode', N'nvarchar', 100, 0, 1),
      (N'StoreStockCountUnclaimed', N'ClaimedSetCodeId', N'nvarchar', 100, 0, 1),
      (N'StoreStockCountUnclaimed', N'ResolvedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockCountUnclaimed', N'ResolvedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockCountUnclaimed', N'EntryId', N'nvarchar', 100, 0, 0),
      (N'StoreStockCountUnclaimed', N'CreatedAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockCountUnclaimed', N'CreatedByName', N'nvarchar', 200, 0, 0),
      (N'StoreStockAdjustment', N'AdjustmentGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'StoreCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'MovementType', N'int', 0, 0, 0),
      (N'StoreStockAdjustment', N'ProductCode', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'SetCodeId', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'Quantity', N'decimal', 0, 2, 0),
      (N'StoreStockAdjustment', N'Reason', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'Note', N'nvarchar', 600, 0, 1),
      (N'StoreStockAdjustment', N'PhotoKeys', N'nvarchar', 2000, 0, 1),
      (N'StoreStockAdjustment', N'UnitCost', N'decimal', 0, 4, 1),
      (N'StoreStockAdjustment', N'OccurredAtUtc', N'datetime2', 0, 0, 0),
      (N'StoreStockAdjustment', N'EffectiveAt', N'datetime2', 0, 0, 0),
      (N'StoreStockAdjustment', N'OperatorUserGuid', N'nvarchar', 100, 0, 1),
      (N'StoreStockAdjustment', N'OperatorName', N'nvarchar', 200, 0, 0),
      (N'StoreStockAdjustment', N'RequestId', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'MovementGuid', N'nvarchar', 100, 0, 0),
      (N'StoreStockAdjustment', N'IsReversed', N'bit', 0, 0, 0),
      (N'StoreStockAdjustment', N'ReversedAtUtc', N'datetime2', 0, 0, 1),
      (N'StoreStockAdjustment', N'ReversedByName', N'nvarchar', 200, 0, 1),
      (N'StoreStockSetting', N'CountLargeQuantity', N'decimal', 0, 2, 1),
      (N'StoreStockSetting', N'CountLargeAmount', N'decimal', 0, 2, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [scale], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR (expected.[type_name] = N'decimal' AND (c.[precision] <> 18 OR c.[scale] <> expected.[scale]))
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53371, N'Store stocktake column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStockArea', N'PK_StoreStockArea', N'AreaGuid'),
      (N'StoreStockCount', N'PK_StoreStockCount', N'CountGuid'),
      (N'StoreStockCountLine', N'PK_StoreStockCountLine', N'LineGuid'),
      (N'StoreStockCountUnclaimed', N'PK_StoreStockCountUnclaimed', N'UnclaimedGuid'),
      (N'StoreStockAdjustment', N'PK_StoreStockAdjustment', N'AdjustmentGuid')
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
    THROW 53372, N'Store stocktake primary key is incompatible.', 1;

-- index_type：1 = 聚集，2 = 非聚集；is_unique、带在索引里的列（按建的顺序）一并核对。
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreStockArea', N'UX_StoreStockArea_Store_Name', N'StoreCode,Name', 2, 1, N''),
      (N'StoreStockCount', N'CX_StoreStockCount_Store_Started', N'StoreCode,StartedAtUtc,CountGuid', 1, 1, N''),
      (N'StoreStockCountLine', N'CX_StoreStockCountLine_Count_Product', N'CountGuid,ProductCode,SetCodeId', 1, 1, N''),
      (N'StoreStockCountLine', N'IX_StoreStockCountLine_Store_Product', N'StoreCode,ProductCode,SetCodeId,CountedAt', 2, 0,
       N'LineGuid,AreaGuid,ShelfQuantity,BoxQuantity,IsEffective,AreaClosedAt,SalesBeforeOnDay,SalesAfterOnDay'),
      (N'StoreStockCountLine', N'IX_StoreStockCountLine_Store_Area', N'StoreCode,AreaGuid,CountedAt', 2, 0, N''),
      (N'StoreStockCountUnclaimed', N'UX_StoreStockCountUnclaimed_Count_Entry', N'CountGuid,EntryId', 2, 1, N''),
      (N'StoreStockCountUnclaimed', N'IX_StoreStockCountUnclaimed_Store_Status', N'StoreCode,Status', 2, 0, N''),
      (N'StoreStockAdjustment', N'UX_StoreStockAdjustment_Store_Request', N'StoreCode,RequestId,SetCodeId', 2, 1, N''),
      (N'StoreStockAdjustment', N'IX_StoreStockAdjustment_Store_Effective', N'StoreCode,EffectiveAt', 2, 0, N'')
    ) expected([table_name], [index_name], [keys], [index_type], [is_unique], [includes])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[name] = expected.[index_name]
          AND i.[type] = expected.[index_type] AND i.[is_unique] = expected.[is_unique]
          AND i.[is_disabled] = 0 AND i.[has_filter] = 0
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[keys]
          AND ISNULL((SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[index_column_id])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 1), N'') = expected.[includes]
    )
)
    THROW 53373, N'Store stocktake index is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'UX_StoreStockCount_OpenArea', N'StoreCode,AreaGuid', N'%AreaGuid%IS NOT NULL%'),
      (N'UX_StoreStockCount_OpenSingle', N'StoreCode,CounterUserGuid', N'%AreaGuid%IS NULL%')
    ) expected([index_name], [keys], [area_filter])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.StoreStockCount') AND i.[name] = expected.[index_name]
          AND i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 1
          AND i.[filter_definition] LIKE N'%Status%=(1)%' AND i.[filter_definition] LIKE expected.[area_filter]
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = expected.[keys]
    )
)
    THROW 53374, N'Store stocktake open count unique index is incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF (SELECT COUNT(DISTINCT [Code]) FROM [dbo].[HbwebSysPermissions]
        WHERE [Code] IN (N'Inventory.Count', N'Inventory.Adjust')) <> 2
        THROW 53375, N'Store stocktake permissions are missing.', 1;
END;
""";
}
