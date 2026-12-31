namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 充气商品清单（迁移 20261231.004-pos-balloon-inflation-item，方案 docs/plans/2026-12-31-balloon-booking.md 第 6 节）：
/// 新建一张空表 PosBalloonInflationItem，全部门店共用，主键是商品编码。不预填商品，上线后在后台「收银端设置」里添加。
/// 不加权限码（沿用 PosSettings.View / PosSettings.Manage），不碰任何既有表。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。POS 接口按列名直接读这张表，列名和类型不能改。
/// 旧版主 API 不读这张表，回滚镜像不受影响，表留着无害。实体不进 SqlSugarContext 的 tableTypes，也不进任何 InitTables。
/// 错误号 53340–53342：53340 表缺失、53341 列签名、53342 主键，只出现在 VerifySql。
/// </summary>
internal static class PosBalloonInflationItemSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 幂等：表已存在就跳过，可重复执行，不会动已经加进清单的商品。
IF OBJECT_ID(N'dbo.PosBalloonInflationItem', N'U') IS NULL
    CREATE TABLE [dbo].[PosBalloonInflationItem]
    (
        [ProductCode] nvarchar(50) NOT NULL,
        [ItemNumber] nvarchar(50) NULL,
        [ProductName] nvarchar(200) NULL,
        [IsActive] bit NOT NULL,
        [CreatedAtUtc] datetime2 NOT NULL,
        [CreatedBy] nvarchar(100) NOT NULL,
        [UpdatedAtUtc] datetime2 NOT NULL,
        [UpdatedBy] nvarchar(100) NOT NULL,
        CONSTRAINT [PK_PosBalloonInflationItem] PRIMARY KEY CLUSTERED ([ProductCode])
    );
""";

    // 只读门禁：列类型、长度（nvarchar 按字节计 = 字符数 * 2）、可空性，以及主键必须正好是 ProductCode。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.PosBalloonInflationItem', N'U') IS NULL
    THROW 53340, N'POS balloon inflation item table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'ProductCode', N'nvarchar', 100, 0),
      (N'ItemNumber', N'nvarchar', 100, 1),
      (N'ProductName', N'nvarchar', 400, 1),
      (N'IsActive', N'bit', 1, 0),
      (N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'CreatedBy', N'nvarchar', 200, 0),
      (N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'UpdatedBy', N'nvarchar', 200, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.PosBalloonInflationItem') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL
       OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53341, N'POS balloon inflation item column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.PosBalloonInflationItem') AND i.[is_primary_key] = 1
      AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
           FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = N'ProductCode'
)
    THROW 53342, N'POS balloon inflation item primary key is missing or incompatible.', 1;
""";
}
