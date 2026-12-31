namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 节日贺卡估算成本价（迁移 20261231.001-seasonal-card-cost-price）：新建 dbo.SeasonalCardCostPrice，
/// 一个供应商的一个价格档一行，并预填 2026-12-31 用户确认的 5 个进价（244 Bloomsdae、250 Art Wrap、220 Oceana）。
/// 预填只在建表的同一次执行里做：表已存在就不再写，重复执行不会盖掉后台改过或清除过的成本价。
/// 不动任何已有表。生产须显式执行 --schema=migrate，且要先于新版主 API 上线（统计接口会读这张表）。
/// 旧版程序不认识这张表，回滚镜像不受影响。实体不进 SqlSugarContext 的 tableTypes，否则全新库会先按实体建出空表。
/// 错误号 53320 列签名不符或缺表、53321 唯一索引不符，只出现在 VerifySql。
/// </summary>
internal static class SeasonalCardCostPriceSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.SeasonalCardCostPrice', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[SeasonalCardCostPrice] (
            [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_SeasonalCardCostPrice] PRIMARY KEY,
            [LocalSupplierCode] nvarchar(64) NOT NULL,
            [PriceOption] int NOT NULL,
            [UnitCost] decimal(18,4) NOT NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(255) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(255) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_SeasonalCardCostPrice_IsDeleted] DEFAULT (0)
        );

        -- PriceOption：1 = $1、2 = $2、3 = $3（SeasonalCardPriceOptionType）。
        INSERT INTO [dbo].[SeasonalCardCostPrice]
            ([LocalSupplierCode], [PriceOption], [UnitCost], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy])
        SELECT [seed].[Code], [seed].[PriceOption], [seed].[UnitCost],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration'
        FROM (VALUES
            (N'244', 1, 0.4650),
            (N'244', 2, 0.9000),
            (N'250', 3, 1.2000),
            (N'220', 2, 0.8500),
            (N'220', 3, 1.2500)
        ) AS [seed]([Code], [PriceOption], [UnitCost]);
    END;

    -- 清除成本价是把这一行软删，再设时改回来，所以唯一索引不带过滤条件。
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.SeasonalCardCostPrice') AND [name] = N'UX_SeasonalCardCostPrice_Supplier_Price'
    )
        CREATE UNIQUE NONCLUSTERED INDEX [UX_SeasonalCardCostPrice_Supplier_Price]
            ON [dbo].[SeasonalCardCostPrice] ([LocalSupplierCode], [PriceOption]);

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：nvarchar 的 max_length 是字节数（64 → 128，255 → 510）；decimal 另核对精度与小数位。
    internal const string VerifySql = """
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'int', NULL, NULL, NULL, 0),
      (N'LocalSupplierCode', N'nvarchar', 128, NULL, NULL, 0),
      (N'PriceOption', N'int', NULL, NULL, NULL, 0),
      (N'UnitCost', N'decimal', NULL, 18, 4, 0),
      (N'CreatedAt', N'datetime2', NULL, NULL, NULL, 0),
      (N'CreatedBy', N'nvarchar', 510, NULL, NULL, 1),
      (N'UpdatedAt', N'datetime2', NULL, NULL, NULL, 1),
      (N'UpdatedBy', N'nvarchar', 510, NULL, NULL, 1),
      (N'IsDeleted', N'bit', NULL, NULL, NULL, 0)
    ) expected([column_name], [type_name], [max_length], [precision], [scale], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.SeasonalCardCostPrice', N'U') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name] OR c.[is_nullable] <> expected.[is_nullable]
       OR (expected.[max_length] IS NOT NULL AND c.[max_length] <> expected.[max_length])
       OR (expected.[precision] IS NOT NULL AND (c.[precision] <> expected.[precision] OR c.[scale] <> expected.[scale]))
)
    THROW 53320, N'Seasonal card cost price table is missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.SeasonalCardCostPrice')
      AND i.[name] = N'UX_SeasonalCardCostPrice_Supplier_Price'
      AND i.[is_unique] = 1
      AND i.[is_disabled] = 0
      AND i.[has_filter] = 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = 2
      AND EXISTS (SELECT 1 FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                  AND ic.[key_ordinal] = 1 AND COL_NAME(ic.[object_id], ic.[column_id]) = N'LocalSupplierCode')
      AND EXISTS (SELECT 1 FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                  AND ic.[key_ordinal] = 2 AND COL_NAME(ic.[object_id], ic.[column_id]) = N'PriceOption')
)
    THROW 53321, N'Seasonal card cost price unique index is missing or incompatible.', 1;
""";
}
