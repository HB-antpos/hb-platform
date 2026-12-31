namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 客显广告「投放设备」（迁移 20261207.002-advertisement-device-target）：新建 dbo.AdvertisementDeviceTarget，
/// 每条限制了设备的广告一行，TargetDeviceSystems（按设备类型）与 TargetDeviceCodes（指定单台）二选一；没有行 = 全部设备。
/// 只建新表，不碰 dbo.Advertisement，也不回填：旧广告都没有行，播放范围与建表前完全一致。
/// 不加成 Advertisement 的列，是因为 POS API 启动时对该表执行 CodeFirst.InitTables，
/// 旧版 POS API 重启或回滚会把它不认识的列删掉（SchemaMigrationSqlServerIntegrationTests 有实测用例）。
/// 生产须先显式执行 --schema=migrate，再发新版主 API 与 POS API（两端都会查这张表）。
/// 回退 = 先回滚两端镜像；旧版不读这张表，留着无害（回滚期间广告只按分店投放）。
/// 实体不进 SqlSugarContext 的自动建表清单。错误号 54990–54992（54993 起留给集成测试自检）。
/// </summary>
internal static class AdvertisementDeviceTargetSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.AdvertisementDeviceTarget', N'U') IS NULL
BEGIN
    -- AdvertisementId 与 AdvertisementStore.AdvertisementId 同宽；两列恰好填一个，「全部设备」用没有行表示。
    CREATE TABLE [dbo].[AdvertisementDeviceTarget]
    (
        [AdvertisementId] nvarchar(50) NOT NULL,
        [TargetDeviceSystems] nvarchar(100) NULL,
        [TargetDeviceCodes] nvarchar(4000) NULL,
        CONSTRAINT [PK_AdvertisementDeviceTarget] PRIMARY KEY CLUSTERED ([AdvertisementId]),
        CONSTRAINT [CK_AdvertisementDeviceTarget_Mode] CHECK
        (
            ([TargetDeviceSystems] IS NOT NULL AND [TargetDeviceCodes] IS NULL)
            OR ([TargetDeviceSystems] IS NULL AND [TargetDeviceCodes] IS NOT NULL)
        )
    );
END;
""";

    // 只读门禁：列类型、长度（max_length 按字节计，nvarchar 为字符数 × 2）与可空性，以及单列主键和二选一约束。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.AdvertisementDeviceTarget', N'U') IS NULL
    THROW 54990, N'Advertisement device target table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'AdvertisementId', N'nvarchar', 100, 0),
      (N'TargetDeviceSystems', N'nvarchar', 200, 1),
      (N'TargetDeviceCodes', N'nvarchar', 8000, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.AdvertisementDeviceTarget') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54991, N'Advertisement device target column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.AdvertisementDeviceTarget') AND k.[type] = N'PK'
    GROUP BY k.[object_id]
    HAVING COUNT(*) = 1 AND MAX(c.[name]) = N'AdvertisementId'
)
   OR NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE [parent_object_id] = OBJECT_ID(N'dbo.AdvertisementDeviceTarget')
      AND [name] = N'CK_AdvertisementDeviceTarget_Mode'
      AND [is_disabled] = 0 AND [is_not_trusted] = 0
)
    THROW 54992, N'Advertisement device target key or check constraint is incompatible.', 1;
""";
}
