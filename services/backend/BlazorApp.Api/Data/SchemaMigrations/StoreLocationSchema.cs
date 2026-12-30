namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店位置表 dbo.StoreLocation（迁移 20261222.002-store-location）：一家店一行经纬度，用来判断打卡离分店多远。
/// 只新建一张空表，不动任何已有表，也不写入任何坐标；回退只需换回旧版程序，表留着不影响。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（启动时只检查、不代建）。
/// 实体不进 SqlSugarContext 的 tableTypes，否则全新库会先由基线按实体建表，列类型和主键名对不上校验。
/// 错误号 53260 表缺失、53261 列签名不符、53262 主键不符，只出现在 VerifySql。
/// </summary>
internal static class StoreLocationSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.StoreLocation', N'U') IS NULL
    CREATE TABLE [dbo].[StoreLocation]
    (
        [StoreGUID] nvarchar(50) NOT NULL,
        [Latitude] float NOT NULL,
        [Longitude] float NOT NULL,
        [UpdatedAtUtc] datetime2 NOT NULL,
        [UpdatedBy] nvarchar(100) NULL,
        CONSTRAINT [PK_StoreLocation] PRIMARY KEY CLUSTERED ([StoreGUID])
    );
""";

    // sys.columns.max_length 对 nvarchar 是字节数：nvarchar(50)=100、nvarchar(100)=200。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.StoreLocation', N'U') IS NULL
    THROW 53260, N'Store location table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'StoreGUID', N'nvarchar', 100, 0),
      (N'Latitude', N'float', 8, 0),
      (N'Longitude', N'float', 8, 0),
      (N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'UpdatedBy', N'nvarchar', 200, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.StoreLocation') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53261, N'Store location column signature is incompatible.', 1;

-- 主键只有 StoreGUID 一列：保证一家店只有一个位置。
IF NOT EXISTS (
    SELECT 1 FROM sys.key_constraints k
    JOIN sys.index_columns ic ON ic.[object_id] = k.[parent_object_id] AND ic.[index_id] = k.[unique_index_id]
    JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.StoreLocation') AND k.[type] = N'PK'
    GROUP BY k.[object_id]
    HAVING COUNT(*) = 1 AND MAX(c.[name]) = N'StoreGUID'
)
    THROW 53262, N'Store location primary key is missing or incompatible.', 1;
""";
}
