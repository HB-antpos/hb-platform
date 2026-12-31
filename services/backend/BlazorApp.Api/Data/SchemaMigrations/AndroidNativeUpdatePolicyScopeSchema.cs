namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 安卓原生「最低支持构建号」强制策略的投放作用域（迁移 20261202.001-android-native-update-policy-scope）：
/// - MobileAndroidNativeUpdatePolicy 加 TargetScope nvarchar(16) NOT NULL DEFAULT 'all'（all / stores / devices），
///   带默认值的 NOT NULL 列只改元数据，存量行即为 all，行为不变；
/// - 新建 MobileAndroidNativeUpdatePolicyTarget：一行一个目标，门店用 StoreGuid、设备用 POSM 设备注册 ID，
///   由 CHECK 保证两者二选一；
/// - 只新增列与新表，不拆旧索引、不动存量数据。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（实体会读写新列与新表）。错误号区间 51894–51897。
/// </summary>
internal static class AndroidNativeUpdatePolicyScopeSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicy', N'U') IS NULL
        THROW 51894, N'Android native update policy table is missing; apply 20261005.002 first.', 1;

    -- ① 策略表加作用域列；COL_LENGTH 判断保证重复执行是空操作，CHECK 与列同句创建避免同批次列未生效。
    IF COL_LENGTH(N'dbo.MobileAndroidNativeUpdatePolicy', N'TargetScope') IS NULL
        ALTER TABLE [dbo].[MobileAndroidNativeUpdatePolicy] ADD [TargetScope] nvarchar(16) NOT NULL
            CONSTRAINT [DF_MobileAndroidNativeUpdatePolicy_TargetScope] DEFAULT (N'all')
            CONSTRAINT [CK_MobileAndroidNativeUpdatePolicy_TargetScope]
                CHECK ([TargetScope] IN (N'all', N'stores', N'devices'));

    -- ② 目标表：一行一个门店或一台设备，随策略整体替换（保存时先删后插，不留软删历史）。
    IF OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[MobileAndroidNativeUpdatePolicyTarget]
        (
            [Id] uniqueidentifier NOT NULL,
            [PolicyId] uniqueidentifier NOT NULL,
            [TargetType] nvarchar(16) NOT NULL,
            [StoreGuid] nvarchar(100) NULL,
            [DeviceRegistrationId] int NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_MobileAndroidNativeUpdatePolicyTarget_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_MobileAndroidNativeUpdatePolicyTarget] PRIMARY KEY CLUSTERED ([Id]),
            CONSTRAINT [CK_MobileAndroidNativeUpdatePolicyTarget_Target] CHECK (
                ([TargetType] = N'store' AND [StoreGuid] IS NOT NULL AND [DeviceRegistrationId] IS NULL)
                OR ([TargetType] = N'device' AND [DeviceRegistrationId] IS NOT NULL AND [StoreGuid] IS NULL)
            )
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget')
          AND [name] = N'IX_MobileAndroidNativeUpdatePolicyTarget_PolicyId'
    )
    BEGIN
        -- 判定与保存都按 PolicyId 取目标。
        CREATE NONCLUSTERED INDEX [IX_MobileAndroidNativeUpdatePolicyTarget_PolicyId]
            ON [dbo].[MobileAndroidNativeUpdatePolicyTarget] ([PolicyId])
            WHERE [IsDeleted] = 0;
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁锁定新列与目标表的列名、类型、长度（nvarchar 按字节计，max 为 -1）、可空性，以及主键、CHECK 与 PolicyId 索引。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicy', N'U') IS NULL
   OR OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget', N'U') IS NULL
   OR COL_LENGTH(N'dbo.MobileAndroidNativeUpdatePolicy', N'TargetScope') IS NULL
    THROW 51894, N'Android native update policy scope schema is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'MobileAndroidNativeUpdatePolicy', N'TargetScope', N'nvarchar', 32, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
   OR NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE [parent_object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicy')
      AND [name] = N'CK_MobileAndroidNativeUpdatePolicy_TargetScope'
)
    THROW 51895, N'Android native update policy TargetScope column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'uniqueidentifier', 0, 0),
      (N'PolicyId', N'uniqueidentifier', 0, 0),
      (N'TargetType', N'nvarchar', 32, 0),
      (N'StoreGuid', N'nvarchar', 200, 1),
      (N'DeviceRegistrationId', N'int', 0, 1),
      (N'CreatedAt', N'datetime2', 0, 0),
      (N'CreatedBy', N'nvarchar', -1, 1),
      (N'UpdatedAt', N'datetime2', 0, 1),
      (N'UpdatedBy', N'nvarchar', -1, 1),
      (N'IsDeleted', N'bit', 0, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 51896, N'Android native update policy target table column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.key_constraints
    WHERE [parent_object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget') AND [type] = N'PK'
)
 OR NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE [parent_object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget')
      AND [name] = N'CK_MobileAndroidNativeUpdatePolicyTarget_Target'
)
 OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic
        ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = 1
    INNER JOIN sys.columns c
        ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MobileAndroidNativeUpdatePolicyTarget')
      AND i.[name] = N'IX_MobileAndroidNativeUpdatePolicyTarget_PolicyId'
      AND i.[has_filter] = 1
      AND i.[filter_definition] = N'([IsDeleted]=(0))'
      AND c.[name] = N'PolicyId'
 )
    THROW 51897, N'Android native update policy target table constraint or index signature is incompatible.', 1;
""";
}
