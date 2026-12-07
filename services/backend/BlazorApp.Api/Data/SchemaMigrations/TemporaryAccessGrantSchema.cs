namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App「上班期间临时权限」（迁移 20261207.003-temporary-access-grant）：新建 dbo.TemporaryAccessGrant，
/// 并把新权限码 Users.GrantTemporaryAccess 幂等写入 HbwebSysPermissions，不授予任何角色（生产手动授权）。
/// 只新建一张表并插入一行权限，不触碰任何既有表；没人持有这个权限码时，线上行为与迁移前完全一致。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。
/// 回退 = 先回滚主 API 镜像；旧版不读这张表，留着无害。
/// 实体不进 SqlSugarContext 的自动建表清单。索引为非过滤索引，手工用 sqlcmd 执行无需特殊开关。错误号 54995–54997。
/// </summary>
internal static class TemporaryAccessGrantSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.TemporaryAccessGrant', N'U') IS NULL
    BEGIN
        -- ValidFrom / ExpiresOn 都是门店本地日期，ExpiresOn 含当天；收回只写 Revoked*，不删行。
        CREATE TABLE [dbo].[TemporaryAccessGrant]
        (
            [GrantGuid] nvarchar(50) NOT NULL,
            [UserGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [FeatureKey] nvarchar(50) NOT NULL,
            [ValidFrom] date NOT NULL,
            [ExpiresOn] date NOT NULL,
            [GrantedAtUtc] datetime2 NOT NULL,
            [GrantedByUserGuid] nvarchar(50) NOT NULL,
            [GrantedByName] nvarchar(200) NOT NULL,
            [RevokedAtUtc] datetime2 NULL,
            [RevokedByUserGuid] nvarchar(50) NULL,
            [RevokedByName] nvarchar(200) NULL,
            CONSTRAINT [PK_TemporaryAccessGrant] PRIMARY KEY NONCLUSTERED ([GrantGuid]),
            CONSTRAINT [CK_TemporaryAccessGrant_Dates] CHECK ([ExpiresOn] >= [ValidFrom])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.TemporaryAccessGrant')
          AND [name] = N'IX_TemporaryAccessGrant_User'
    )
    BEGIN
        -- 每次拉当前用户、每次鉴权都按人查未到期的授权，用聚集索引一次读全。
        CREATE CLUSTERED INDEX [IX_TemporaryAccessGrant_User]
            ON [dbo].[TemporaryAccessGrant] ([UserGuid], [ExpiresOn]);
    END;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；默认不授予任何角色（生产手动授权）。
    -- 名称 / 描述须与 PermissionSeedData 保持一致。
    -- 「已存在就不插」写在 INSERT 里面：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译，会直接报错。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), N'Users.GrantTemporaryAccess', N'授予店员临时权限', N'用户管理',
               N'移动端「人员管理 > 人员详情」- 给所管理分店的店员授予或收回上班期间的临时功能（扫码查询、价格更新、分店打包）',
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'Users.GrantTemporaryAccess'
        );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列类型、长度（nvarchar 按字节计；0 表示不校验长度）与可空性，以及主键、日期约束和按人的索引。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.TemporaryAccessGrant', N'U') IS NULL
    THROW 54995, N'Temporary access grant table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'GrantGuid', N'nvarchar', 100, 0),
      (N'UserGuid', N'nvarchar', 100, 0),
      (N'StoreCode', N'nvarchar', 100, 0),
      (N'FeatureKey', N'nvarchar', 100, 0),
      (N'ValidFrom', N'date', 0, 0),
      (N'ExpiresOn', N'date', 0, 0),
      (N'GrantedAtUtc', N'datetime2', 0, 0),
      (N'GrantedByUserGuid', N'nvarchar', 100, 0),
      (N'GrantedByName', N'nvarchar', 400, 0),
      (N'RevokedAtUtc', N'datetime2', 0, 1),
      (N'RevokedByUserGuid', N'nvarchar', 100, 1),
      (N'RevokedByName', N'nvarchar', 400, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.TemporaryAccessGrant') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54996, N'Temporary access grant column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.TemporaryAccessGrant') AND k.[type] = N'PK'
    GROUP BY k.[object_id]
    HAVING COUNT(*) = 1 AND MAX(c.[name]) = N'GrantGuid'
)
   OR NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE [parent_object_id] = OBJECT_ID(N'dbo.TemporaryAccessGrant')
      AND [name] = N'CK_TemporaryAccessGrant_Dates'
      AND [is_disabled] = 0 AND [is_not_trusted] = 0
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.TemporaryAccessGrant')
      AND i.[name] = N'IX_TemporaryAccessGrant_User' AND i.[is_disabled] = 0 AND c.[name] = N'UserGuid'
)
    THROW 54997, N'Temporary access grant key, check constraint or index is incompatible.', 1;
""";
}
