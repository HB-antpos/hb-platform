namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 安卓平板「设备管家」第 1 期的三张表：受管平板、一次性开通码、全局策略。
/// 新表走独立版本号迁移，生产须显式执行 --schema=migrate；实体不进 SqlSugarContext 的自动建表清单。
/// 错误号区间 54930–54932。
/// </summary>
internal static class DeviceAgentSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentDevice', N'U') IS NULL
    BEGIN
        -- 一行一台登记过的平板。KeyHash 是本机凭据的 SHA-256，明文不落库。
        CREATE TABLE [dbo].[DeviceAgentDevice]
        (
            [Id] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [KeyHash] nvarchar(64) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [SerialNumber] nvarchar(80) NULL,
            [Manufacturer] nvarchar(80) NULL,
            [Model] nvarchar(80) NULL,
            [AndroidRelease] nvarchar(40) NULL,
            [SdkInt] int NULL,
            [SecurityPatch] nvarchar(40) NULL,
            [AgentVersionCode] bigint NULL,
            [AgentVersionName] nvarchar(40) NULL,
            [IsDeviceOwner] bit NULL,
            [AppliedPolicyVersion] bigint NULL,
            [EnrolledAtUtc] datetime2 NOT NULL,
            [EnrollmentTokenId] uniqueidentifier NOT NULL,
            [LastHeartbeatAtUtc] datetime2 NULL,
            [LastHeartbeatJson] nvarchar(max) NULL,
            [RevokedAtUtc] datetime2 NULL,
            [RevokedBy] nvarchar(100) NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentDevice_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentDevice] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentDevice')
          AND [name] = N'UX_DeviceAgentDevice_DeviceId'
    )
    BEGIN
        -- 管家每次请求都按 DeviceId 查这一行做认证。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentDevice_DeviceId]
            ON [dbo].[DeviceAgentDevice] ([DeviceId])
            WHERE [IsDeleted] = 0;
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentEnrollmentToken', N'U') IS NULL
    BEGIN
        -- 一次性开通码，只存哈希；UsedAtUtc 非空即已被某台平板用掉。
        CREATE TABLE [dbo].[DeviceAgentEnrollmentToken]
        (
            [Id] uniqueidentifier NOT NULL,
            [TokenHash] nvarchar(64) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [ExpiresAtUtc] datetime2 NOT NULL,
            [UsedAtUtc] datetime2 NULL,
            [UsedByDeviceId] nvarchar(40) NULL,
            [Note] nvarchar(200) NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentEnrollmentToken_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentEnrollmentToken] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentEnrollmentToken')
          AND [name] = N'UX_DeviceAgentEnrollmentToken_TokenHash'
    )
    BEGIN
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentEnrollmentToken_TokenHash]
            ON [dbo].[DeviceAgentEnrollmentToken] ([TokenHash])
            WHERE [IsDeleted] = 0;
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentPolicy', N'U') IS NULL
    BEGIN
        -- 全局只有一行（PolicyKey = android-pad）；正文是 JSON，每保存一次 PolicyVersion 加一。
        CREATE TABLE [dbo].[DeviceAgentPolicy]
        (
            [Id] uniqueidentifier NOT NULL,
            [PolicyKey] nvarchar(40) NOT NULL,
            [PolicyVersion] bigint NOT NULL,
            [DocumentJson] nvarchar(max) NOT NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentPolicy_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentPolicy] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentPolicy')
          AND [name] = N'UX_DeviceAgentPolicy_PolicyKey'
    )
    BEGIN
        -- 未删除行按 PolicyKey 唯一，跨实例并发首次保存由唯一索引兜底。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentPolicy_PolicyKey]
            ON [dbo].[DeviceAgentPolicy] ([PolicyKey])
            WHERE [IsDeleted] = 0;
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁锁定三张表的列名、类型、长度（nvarchar 按字节计，max 为 -1）、可空性，以及主键与唯一过滤索引。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentDevice', N'U') IS NULL
   OR OBJECT_ID(N'dbo.DeviceAgentEnrollmentToken', N'U') IS NULL
   OR OBJECT_ID(N'dbo.DeviceAgentPolicy', N'U') IS NULL
    THROW 54930, N'Device agent tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentDevice', N'Id', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentDevice', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentDevice', N'KeyHash', N'nvarchar', 128, 0),
      (N'DeviceAgentDevice', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentDevice', N'SerialNumber', N'nvarchar', 160, 1),
      (N'DeviceAgentDevice', N'Manufacturer', N'nvarchar', 160, 1),
      (N'DeviceAgentDevice', N'Model', N'nvarchar', 160, 1),
      (N'DeviceAgentDevice', N'AndroidRelease', N'nvarchar', 80, 1),
      (N'DeviceAgentDevice', N'SdkInt', N'int', 0, 1),
      (N'DeviceAgentDevice', N'SecurityPatch', N'nvarchar', 80, 1),
      (N'DeviceAgentDevice', N'AgentVersionCode', N'bigint', 0, 1),
      (N'DeviceAgentDevice', N'AgentVersionName', N'nvarchar', 80, 1),
      (N'DeviceAgentDevice', N'IsDeviceOwner', N'bit', 0, 1),
      (N'DeviceAgentDevice', N'AppliedPolicyVersion', N'bigint', 0, 1),
      (N'DeviceAgentDevice', N'EnrolledAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentDevice', N'EnrollmentTokenId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentDevice', N'LastHeartbeatAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentDevice', N'LastHeartbeatJson', N'nvarchar', -1, 1),
      (N'DeviceAgentDevice', N'RevokedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentDevice', N'RevokedBy', N'nvarchar', 200, 1),
      (N'DeviceAgentDevice', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentDevice', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentDevice', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentDevice', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentDevice', N'IsDeleted', N'bit', 0, 0),
      (N'DeviceAgentEnrollmentToken', N'Id', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentEnrollmentToken', N'TokenHash', N'nvarchar', 128, 0),
      (N'DeviceAgentEnrollmentToken', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentEnrollmentToken', N'ExpiresAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentEnrollmentToken', N'UsedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentEnrollmentToken', N'UsedByDeviceId', N'nvarchar', 80, 1),
      (N'DeviceAgentEnrollmentToken', N'Note', N'nvarchar', 400, 1),
      (N'DeviceAgentEnrollmentToken', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentEnrollmentToken', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentEnrollmentToken', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentEnrollmentToken', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentEnrollmentToken', N'IsDeleted', N'bit', 0, 0),
      (N'DeviceAgentPolicy', N'Id', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentPolicy', N'PolicyKey', N'nvarchar', 80, 0),
      (N'DeviceAgentPolicy', N'PolicyVersion', N'bigint', 0, 0),
      (N'DeviceAgentPolicy', N'DocumentJson', N'nvarchar', -1, 0),
      (N'DeviceAgentPolicy', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentPolicy', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentPolicy', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentPolicy', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentPolicy', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54931, N'Device agent column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentDevice', N'UX_DeviceAgentDevice_DeviceId', N'DeviceId'),
      (N'DeviceAgentEnrollmentToken', N'UX_DeviceAgentEnrollmentToken_TokenHash', N'TokenHash'),
      (N'DeviceAgentPolicy', N'UX_DeviceAgentPolicy_PolicyKey', N'PolicyKey')
    ) expected([table_name], [index_name], [column_name])
    WHERE NOT EXISTS (
        SELECT 1 FROM sys.key_constraints k
        WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND k.[type] = N'PK'
    )
       OR NOT EXISTS (
        SELECT 1
        FROM sys.indexes i
        INNER JOIN sys.index_columns ic
            ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = 1
        INNER JOIN sys.columns c
            ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
        WHERE i.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name])
          AND i.[name] = expected.[index_name]
          AND i.[is_unique] = 1
          AND i.[has_filter] = 1
          AND i.[filter_definition] = N'([IsDeleted]=(0))'
          AND c.[name] = expected.[column_name]
          AND (
              SELECT COUNT(*) FROM sys.index_columns ic2
              WHERE ic2.[object_id] = i.[object_id] AND ic2.[index_id] = i.[index_id] AND ic2.[key_ordinal] > 0
          ) = 1
    )
)
    THROW 54932, N'Device agent index signature is incompatible.', 1;
""";
}
