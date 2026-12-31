namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 贺卡填报任务的供应商可以只指定给部分分店（迁移 20261231.003-seasonal-card-task-supplier-store）：
/// SeasonalCardTaskSupplier 加一个可空列 StoreCodes，存逗号分隔的分店编码，空 = 任务里的所有分店都要填。
/// 不回填：已有任务的供应商这一列为空，含义和以前一样，迁移和上线都不改变进行中的任务。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版每次读任务都会读这一列，缺列会报错）。
/// 旧版程序不读不写这一列，迁移先跑不影响它；但回滚到旧版后，指定了分店的供应商会变成所有分店都要填，
/// 所以回滚镜像前要先在任务里去掉这些供应商。
/// 错误号 53335 紧接贺卡填报任务的 53334，只出现在 VerifySql。
/// </summary>
internal static class SeasonalCardTaskSupplierStoreSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 幂等：列已存在就跳过，可重复执行。
IF COL_LENGTH(N'dbo.SeasonalCardTaskSupplier', N'StoreCodes') IS NULL
    ALTER TABLE [dbo].[SeasonalCardTaskSupplier] ADD [StoreCodes] nvarchar(2000) NULL;
""";

    // max_length 按字节计：nvarchar(2000) = 4000。
    internal const string VerifySql = """
IF NOT EXISTS (
    SELECT 1 FROM sys.columns c
    JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.SeasonalCardTaskSupplier', N'U')
      AND c.[name] = N'StoreCodes' AND ty.[name] = N'nvarchar' AND c.[max_length] = 4000 AND c.[is_nullable] = 1
)
    THROW 53335, N'Seasonal card task supplier store column is missing or incompatible.', 1;
""";
}
