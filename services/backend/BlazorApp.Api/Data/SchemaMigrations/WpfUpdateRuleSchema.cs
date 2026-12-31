namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// WPF 收银端推送的额外规则（迁移 20270101.001-wpf-update-rule）：
/// 新建两张空表 WpfUpdateRule（规则）和 WpfUpdateRuleTarget（规则指定的分店或机器）。
/// 现有的 WpfUpdatePolicy / WpfUpdatePolicyTarget 一行不动，继续当「默认策略」用；
/// 收银机查更新时先找机器规则、再找分店规则，都没命中才走默认策略。
/// 两个带过滤条件的唯一索引保证同一渠道里一家分店只属于一条分店规则、一台机器只属于一条机器规则，
/// 两个人同时保存也存不出冲突数据。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版每次更新检查都会读这两张表，缺表会报错，
/// 报错时收银机当作「检查失败」不更新）。
/// 旧版主 API 不读这两张表，回滚镜像后自动退回「只有默认策略」，表留着无害。
/// 实体不进 SqlSugarContext 的 tableTypes，也不进任何 InitTables。
/// 错误号 53350–53353：53350 表缺失、53351 列签名、53352 主键、53353 索引或约束，只出现在 VerifySql。
/// </summary>
internal static class WpfUpdateRuleSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 幂等：表和索引已存在就跳过，可重复执行，不会动已经建好的规则。
IF OBJECT_ID(N'dbo.WpfUpdateRule', N'U') IS NULL
    CREATE TABLE [dbo].[WpfUpdateRule]
    (
        [Id] uniqueidentifier NOT NULL,
        [Channel] nvarchar(80) NOT NULL,
        [Name] nvarchar(100) NOT NULL,
        [TargetVersion] nvarchar(80) NOT NULL,
        [MinimumSupportedVersion] nvarchar(80) NULL,
        [ForceUpdate] bit NOT NULL,
        [TargetScope] nvarchar(16) NOT NULL,
        [CreatedAtUtc] datetime2 NOT NULL,
        [CreatedBy] nvarchar(100) NOT NULL,
        [UpdatedAtUtc] datetime2 NOT NULL,
        [UpdatedBy] nvarchar(100) NOT NULL,
        CONSTRAINT [PK_WpfUpdateRule] PRIMARY KEY CLUSTERED ([Id])
    );

IF OBJECT_ID(N'dbo.WpfUpdateRuleTarget', N'U') IS NULL
    CREATE TABLE [dbo].[WpfUpdateRuleTarget]
    (
        [Id] uniqueidentifier NOT NULL,
        [RuleId] uniqueidentifier NOT NULL,
        [Channel] nvarchar(80) NOT NULL,
        [StoreGuid] nvarchar(100) NULL,
        [DeviceRegistrationId] int NULL,
        [CreatedAtUtc] datetime2 NOT NULL,
        CONSTRAINT [PK_WpfUpdateRuleTarget] PRIMARY KEY CLUSTERED ([Id]),
        -- 每条目标只能是一家分店或一台机器，二选一。
        CONSTRAINT [CK_WpfUpdateRuleTarget_OneTarget] CHECK (
            ([StoreGuid] IS NOT NULL AND [DeviceRegistrationId] IS NULL)
            OR ([StoreGuid] IS NULL AND [DeviceRegistrationId] IS NOT NULL)
        )
    );

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.WpfUpdateRuleTarget') AND [name] = N'IX_WpfUpdateRuleTarget_RuleId'
)
    CREATE INDEX [IX_WpfUpdateRuleTarget_RuleId] ON [dbo].[WpfUpdateRuleTarget] ([RuleId]);

-- 同一渠道里一家分店只能出现在一条分店规则里。
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.WpfUpdateRuleTarget') AND [name] = N'UX_WpfUpdateRuleTarget_Channel_StoreGuid'
)
    CREATE UNIQUE INDEX [UX_WpfUpdateRuleTarget_Channel_StoreGuid]
        ON [dbo].[WpfUpdateRuleTarget] ([Channel], [StoreGuid])
        WHERE [StoreGuid] IS NOT NULL;

-- 同一渠道里一台机器只能出现在一条机器规则里。
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.WpfUpdateRuleTarget') AND [name] = N'UX_WpfUpdateRuleTarget_Channel_Device'
)
    CREATE UNIQUE INDEX [UX_WpfUpdateRuleTarget_Channel_Device]
        ON [dbo].[WpfUpdateRuleTarget] ([Channel], [DeviceRegistrationId])
        WHERE [DeviceRegistrationId] IS NOT NULL;
""";

    // 只读门禁：列类型、长度（nvarchar 按字节计 = 字符数 * 2）、可空性、主键，以及两个唯一索引和二选一约束。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.WpfUpdateRule', N'U') IS NULL OR OBJECT_ID(N'dbo.WpfUpdateRuleTarget', N'U') IS NULL
    THROW 53350, N'WPF update rule tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'WpfUpdateRule', N'Id', N'uniqueidentifier', 16, 0),
      (N'WpfUpdateRule', N'Channel', N'nvarchar', 160, 0),
      (N'WpfUpdateRule', N'Name', N'nvarchar', 200, 0),
      (N'WpfUpdateRule', N'TargetVersion', N'nvarchar', 160, 0),
      (N'WpfUpdateRule', N'MinimumSupportedVersion', N'nvarchar', 160, 1),
      (N'WpfUpdateRule', N'ForceUpdate', N'bit', 1, 0),
      (N'WpfUpdateRule', N'TargetScope', N'nvarchar', 32, 0),
      (N'WpfUpdateRule', N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'WpfUpdateRule', N'CreatedBy', N'nvarchar', 200, 0),
      (N'WpfUpdateRule', N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'WpfUpdateRule', N'UpdatedBy', N'nvarchar', 200, 0),
      (N'WpfUpdateRuleTarget', N'Id', N'uniqueidentifier', 16, 0),
      (N'WpfUpdateRuleTarget', N'RuleId', N'uniqueidentifier', 16, 0),
      (N'WpfUpdateRuleTarget', N'Channel', N'nvarchar', 160, 0),
      (N'WpfUpdateRuleTarget', N'StoreGuid', N'nvarchar', 200, 1),
      (N'WpfUpdateRuleTarget', N'DeviceRegistrationId', N'int', 4, 1),
      (N'WpfUpdateRuleTarget', N'CreatedAtUtc', N'datetime2', 8, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL
       OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53351, N'WPF update rule column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES (N'WpfUpdateRule'), (N'WpfUpdateRuleTarget')) expected([table_name])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND i.[is_primary_key] = 1
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = N'Id'
    )
)
    THROW 53352, N'WPF update rule primary key is missing or incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'UX_WpfUpdateRuleTarget_Channel_StoreGuid', N'Channel,StoreGuid'),
      (N'UX_WpfUpdateRuleTarget_Channel_Device', N'Channel,DeviceRegistrationId')
    ) expected([index_name], [key_columns])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.indexes i
        WHERE i.[object_id] = OBJECT_ID(N'dbo.WpfUpdateRuleTarget') AND i.[name] = expected.[index_name]
          AND i.[is_unique] = 1 AND i.[has_filter] = 1
          AND (SELECT STRING_AGG(COL_NAME(ic.[object_id], ic.[column_id]), N',') WITHIN GROUP (ORDER BY ic.[key_ordinal])
               FROM sys.index_columns ic
               WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = expected.[key_columns]
    )
)
   OR NOT EXISTS (
        SELECT 1 FROM sys.check_constraints
        WHERE [parent_object_id] = OBJECT_ID(N'dbo.WpfUpdateRuleTarget') AND [name] = N'CK_WpfUpdateRuleTarget_OneTarget'
    )
    THROW 53353, N'WPF update rule target indexes or constraint are missing or incompatible.', 1;
""";
}
