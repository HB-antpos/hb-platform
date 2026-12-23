namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 外箱箱码件数表 dbo.ProductCaseCode（迁移 20261223.001-product-case-code）：一个箱码一行，记住一箱几件。
/// 只新建一张空表，不动任何已有表；回退只需换回旧版程序，表留着不影响。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（启动时只检查、不代建）。
/// 实体不进 SqlSugarContext 的 tableTypes，否则全新库会先由基线按实体建表，列类型和主键名对不上校验。
/// 错误号 53270 表缺失、53271 列签名不符、53272 主键不符，只出现在 VerifySql。
/// </summary>
internal static class ProductCaseCodeSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.ProductCaseCode', N'U') IS NULL
    CREATE TABLE [dbo].[ProductCaseCode]
    (
        [CaseCode] nvarchar(14) NOT NULL,
        [PiecesPerCase] int NOT NULL,
        [UpdatedAtUtc] datetime2 NOT NULL,
        [UpdatedBy] nvarchar(100) NULL,
        CONSTRAINT [PK_ProductCaseCode] PRIMARY KEY CLUSTERED ([CaseCode])
    );
""";

    // sys.columns.max_length 对 nvarchar 是字节数：nvarchar(14)=28、nvarchar(100)=200。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.ProductCaseCode', N'U') IS NULL
    THROW 53270, N'Product case code table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'CaseCode', N'nvarchar', 28, 0),
      (N'PiecesPerCase', N'int', 4, 0),
      (N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'UpdatedBy', N'nvarchar', 200, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.ProductCaseCode') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53271, N'Product case code column signature is incompatible.', 1;

-- 主键只有 CaseCode 一列：保证一个箱码只记一个件数。
IF NOT EXISTS (
    SELECT 1 FROM sys.key_constraints k
    JOIN sys.index_columns ic ON ic.[object_id] = k.[parent_object_id] AND ic.[index_id] = k.[unique_index_id]
    JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.ProductCaseCode') AND k.[type] = N'PK'
    GROUP BY k.[object_id]
    HAVING COUNT(*) = 1 AND MAX(c.[name]) = N'CaseCode'
)
    THROW 53272, N'Product case code primary key is missing or incompatible.', 1;
""";
}
