namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// HB POS 大屏收银 OTA 平台维度（迁移 20261130.001-pos-ipad-ota-platform）：同一个 hb-pos-ipad 项目
/// 既出 iPad（ios）也出安卓平板（android），EAS Update 按平台分别产出更新，所以发布、基线、覆盖都要按平台隔离。
/// - PosIpadOtaRelease / PosIpadOtaRollout / PosIpadOtaAssignment 各加 Platform nvarchar(16) NOT NULL DEFAULT 'ios'
///   （带默认值的 NOT NULL 列只改元数据，存量行即为 ios，行为不变）；
/// - PosIpadOtaRelease 加 AndroidUpdateId，IosUpdateId 改可空，CHECK 保证「一条发布只有本平台的 update ID」；
/// - 唯一索引按平台拆开：iOS / 安卓 update ID 各自非空才唯一；基线每平台一条启用；分店覆盖每平台每店一条启用。
/// 索引沿用原名重建：基线迁移器 AppUpdatePolicySchemaMigrator 与覆盖层迁移都按名字「不存在才建」，
/// 换新名会让它们在下次运行时把旧的单平台索引重新建回来。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（实体会读写新列）。错误号区间 54920–54923。
/// </summary>
internal static class PosIpadOtaPlatformSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.PosIpadOtaRelease', N'U') IS NULL
        OR OBJECT_ID(N'dbo.PosIpadOtaRollout', N'U') IS NULL
        OR OBJECT_ID(N'dbo.PosIpadOtaAssignment', N'U') IS NULL
        THROW 54920, N'POS iPad OTA tables are missing.', 1;

    -- ① 三张表加 Platform；COL_LENGTH 判断保证重复执行是空操作。
    IF COL_LENGTH(N'dbo.PosIpadOtaRelease', N'Platform') IS NULL
        ALTER TABLE [dbo].[PosIpadOtaRelease] ADD [Platform] nvarchar(16) NOT NULL
            CONSTRAINT [DF_PosIpadOtaRelease_Platform] DEFAULT (N'ios');
    IF COL_LENGTH(N'dbo.PosIpadOtaRollout', N'Platform') IS NULL
        ALTER TABLE [dbo].[PosIpadOtaRollout] ADD [Platform] nvarchar(16) NOT NULL
            CONSTRAINT [DF_PosIpadOtaRollout_Platform] DEFAULT (N'ios');
    IF COL_LENGTH(N'dbo.PosIpadOtaAssignment', N'Platform') IS NULL
        ALTER TABLE [dbo].[PosIpadOtaAssignment] ADD [Platform] nvarchar(16) NOT NULL
            CONSTRAINT [DF_PosIpadOtaAssignment_Platform] DEFAULT (N'ios');
    IF COL_LENGTH(N'dbo.PosIpadOtaRelease', N'AndroidUpdateId') IS NULL
        ALTER TABLE [dbo].[PosIpadOtaRelease] ADD [AndroidUpdateId] nvarchar(120) NULL;

    -- ② IosUpdateId 改可空：依赖它的唯一索引必须先拆，改完再按「非空才唯一」同名重建。
    IF EXISTS (
        SELECT 1 FROM sys.columns
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
          AND [name] = N'IosUpdateId'
          AND [is_nullable] = 0
    )
    BEGIN
        IF EXISTS (
            SELECT 1 FROM sys.indexes
            WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
              AND [name] = N'UX_PosIpadOtaRelease_Environment_IosUpdate'
        )
            DROP INDEX [UX_PosIpadOtaRelease_Environment_IosUpdate] ON [dbo].[PosIpadOtaRelease];
        ALTER TABLE [dbo].[PosIpadOtaRelease] ALTER COLUMN [IosUpdateId] nvarchar(120) NULL;
    END;

    -- 唯一索引把多个 NULL 也当成重复，所以必须带 IS NOT NULL 过滤，否则第二条安卓发布就会撞索引。
    IF EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
          AND [name] = N'UX_PosIpadOtaRelease_Environment_IosUpdate'
          AND ([filter_definition] IS NULL OR [filter_definition] NOT LIKE N'%IosUpdateId%IS NOT NULL%')
    )
        DROP INDEX [UX_PosIpadOtaRelease_Environment_IosUpdate] ON [dbo].[PosIpadOtaRelease];
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
          AND [name] = N'UX_PosIpadOtaRelease_Environment_IosUpdate'
    )
        CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaRelease_Environment_IosUpdate]
            ON [dbo].[PosIpadOtaRelease]([Environment], [IosUpdateId])
            WHERE [IsDeleted] = 0 AND [IosUpdateId] IS NOT NULL;

    -- 以下语句引用本批次新加的列，必须放进 EXEC，否则整批编译时就会报列名无效。
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
          AND [name] = N'UX_PosIpadOtaRelease_Environment_AndroidUpdate'
    )
        EXEC(N'CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaRelease_Environment_AndroidUpdate]
            ON [dbo].[PosIpadOtaRelease]([Environment], [AndroidUpdateId])
            WHERE [IsDeleted] = 0 AND [AndroidUpdateId] IS NOT NULL;');

    -- ③ CHECK：平台只认 ios / android；发布行只带本平台的 updateId。存量 iOS 行 IosUpdateId 非空、AndroidUpdateId 为空，天然满足。
    IF NOT EXISTS (
        SELECT 1 FROM sys.check_constraints
        WHERE [parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease')
          AND [name] = N'CK_PosIpadOtaRelease_PlatformUpdate'
    )
        EXEC(N'ALTER TABLE [dbo].[PosIpadOtaRelease] WITH CHECK
            ADD CONSTRAINT [CK_PosIpadOtaRelease_PlatformUpdate] CHECK (
                ([Platform] = N''ios'' AND [IosUpdateId] IS NOT NULL AND [AndroidUpdateId] IS NULL)
                OR ([Platform] = N''android'' AND [AndroidUpdateId] IS NOT NULL AND [IosUpdateId] IS NULL)
            );');
    IF NOT EXISTS (
        SELECT 1 FROM sys.check_constraints
        WHERE [parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaRollout')
          AND [name] = N'CK_PosIpadOtaRollout_Platform'
    )
        EXEC(N'ALTER TABLE [dbo].[PosIpadOtaRollout] WITH CHECK
            ADD CONSTRAINT [CK_PosIpadOtaRollout_Platform] CHECK ([Platform] IN (N''ios'', N''android''));');
    IF NOT EXISTS (
        SELECT 1 FROM sys.check_constraints
        WHERE [parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaAssignment')
          AND [name] = N'CK_PosIpadOtaAssignment_Platform'
    )
        EXEC(N'ALTER TABLE [dbo].[PosIpadOtaAssignment] WITH CHECK
            ADD CONSTRAINT [CK_PosIpadOtaAssignment_Platform] CHECK ([Platform] IN (N''ios'', N''android''));');

    -- ④ 全局基线：从「每环境一条启用」改成「每环境每平台一条启用」。键里还没有 Platform 的旧索引先拆。
    IF EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.PosIpadOtaRollout')
          AND i.[name] = N'UX_PosIpadOtaRollout_Environment_Active'
          AND NOT EXISTS (
              SELECT 1 FROM sys.index_columns ic
              INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
              WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                AND ic.[key_ordinal] > 0 AND c.[name] = N'Platform'
          )
    )
        DROP INDEX [UX_PosIpadOtaRollout_Environment_Active] ON [dbo].[PosIpadOtaRollout];
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaRollout')
          AND [name] = N'UX_PosIpadOtaRollout_Environment_Active'
    )
        EXEC(N'CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaRollout_Environment_Active]
            ON [dbo].[PosIpadOtaRollout]([Environment], [Platform])
            WHERE [Enabled] = 1 AND [IsDeleted] = 0;');

    -- ⑤ 分店覆盖：同一分店 iPad 与安卓平板可以各有一条启用覆盖。设备覆盖不动（一台设备只有一个系统）。
    IF EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.PosIpadOtaAssignment')
          AND i.[name] = N'UX_PosIpadOtaAssignment_Store'
          AND NOT EXISTS (
              SELECT 1 FROM sys.index_columns ic
              INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
              WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                AND ic.[key_ordinal] > 0 AND c.[name] = N'Platform'
          )
    )
        DROP INDEX [UX_PosIpadOtaAssignment_Store] ON [dbo].[PosIpadOtaAssignment];
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.PosIpadOtaAssignment')
          AND [name] = N'UX_PosIpadOtaAssignment_Store'
    )
        EXEC(N'CREATE UNIQUE NONCLUSTERED INDEX [UX_PosIpadOtaAssignment_Store]
            ON [dbo].[PosIpadOtaAssignment]([Environment], [Platform], [StoreGuid])
            WHERE [Enabled] = 1 AND [IsDeleted] = 0 AND [TargetType] = N''store'';');

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：新列签名、IosUpdateId 可空、三个 CHECK 启用、四个按平台拆开的唯一索引（键列顺序 + 过滤条件）。
    // 过滤条件用 LIKE 比对关键片段，不依赖 SQL Server 规范化后的完整文本。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.PosIpadOtaRelease', N'U') IS NULL
    OR OBJECT_ID(N'dbo.PosIpadOtaRollout', N'U') IS NULL
    OR OBJECT_ID(N'dbo.PosIpadOtaAssignment', N'U') IS NULL
    THROW 54920, N'POS iPad OTA tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.PosIpadOtaRelease', N'Platform', 32, 0),
      (N'dbo.PosIpadOtaRelease', N'IosUpdateId', 240, 1),
      (N'dbo.PosIpadOtaRelease', N'AndroidUpdateId', 240, 1),
      (N'dbo.PosIpadOtaRollout', N'Platform', 32, 0),
      (N'dbo.PosIpadOtaAssignment', N'Platform', 32, 0)
    ) expected([table_name], [column_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL
       OR ty.[name] <> N'nvarchar'
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54921, N'POS iPad OTA platform column signature is incompatible.', 1;

IF 3 <> (
    SELECT COUNT(*) FROM sys.check_constraints
    WHERE [is_disabled] = 0
      AND (
          ([parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaRelease') AND [name] = N'CK_PosIpadOtaRelease_PlatformUpdate')
          OR ([parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaRollout') AND [name] = N'CK_PosIpadOtaRollout_Platform')
          OR ([parent_object_id] = OBJECT_ID(N'dbo.PosIpadOtaAssignment') AND [name] = N'CK_PosIpadOtaAssignment_Platform')
      )
)
    THROW 54922, N'POS iPad OTA platform check constraint is missing or disabled.', 1;

IF 4 <> (
    SELECT COUNT(*)
    FROM (VALUES
      (N'dbo.PosIpadOtaRelease', N'UX_PosIpadOtaRelease_Environment_IosUpdate', N'Environment', N'IosUpdateId', NULL, 2, N'%IosUpdateId%IS NOT NULL%'),
      (N'dbo.PosIpadOtaRelease', N'UX_PosIpadOtaRelease_Environment_AndroidUpdate', N'Environment', N'AndroidUpdateId', NULL, 2, N'%AndroidUpdateId%IS NOT NULL%'),
      (N'dbo.PosIpadOtaRollout', N'UX_PosIpadOtaRollout_Environment_Active', N'Environment', N'Platform', NULL, 2, N'%Enabled%IsDeleted%'),
      (N'dbo.PosIpadOtaAssignment', N'UX_PosIpadOtaAssignment_Store', N'Environment', N'Platform', N'StoreGuid', 3, N'%TargetType%store%')
    ) expected([table_name], [index_name], [key1], [key2], [key3], [key_count], [filter_pattern])
    INNER JOIN sys.indexes i
        ON i.[object_id] = OBJECT_ID(expected.[table_name]) AND i.[name] = expected.[index_name]
    WHERE i.[is_unique] = 1
      AND i.[has_filter] = 1
      AND i.[filter_definition] LIKE N'%IsDeleted%'
      AND i.[filter_definition] LIKE expected.[filter_pattern]
      AND (
          SELECT COUNT(*) FROM sys.index_columns ic
          WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0
      ) = expected.[key_count]
      AND EXISTS (
          SELECT 1 FROM sys.index_columns ic
          INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
          WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
            AND ic.[key_ordinal] = 1 AND c.[name] = expected.[key1]
      )
      AND EXISTS (
          SELECT 1 FROM sys.index_columns ic
          INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
          WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
            AND ic.[key_ordinal] = 2 AND c.[name] = expected.[key2]
      )
      AND (
          expected.[key3] IS NULL
          OR EXISTS (
              SELECT 1 FROM sys.index_columns ic
              INNER JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
              WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                AND ic.[key_ordinal] = 3 AND c.[name] = expected.[key3]
          )
      )
)
    THROW 54923, N'POS iPad OTA platform index signature is incompatible.', 1;
""";
}
