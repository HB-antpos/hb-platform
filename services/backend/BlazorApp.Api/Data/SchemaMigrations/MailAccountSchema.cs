namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App 邮件（迁移 20261216.002-mail-accounts）：
/// - MailAccount：接入的邮箱。Kind = store 是分店邮箱（StoreCode 必填，一家店一个），Kind = personal 是员工自己的工作邮箱
///   （OwnerUserGuid 必填；本迁移限一个人一个，20261217.001 放开成多个）；同一个邮箱地址只能接入一次（20261217.002 放开成几家分店可以共用）。密码用 DataProtection 加密后存 EncryptedPassword。
/// - MailAccountPreference：每人每个邮箱的推送开关和签名。
/// - MailSendJob：每封从 App 发出的信一行（谁、从哪个邮箱、发给谁、主题、结果）；不存正文和附件。
///   (AccountId, ClientRequestId) 唯一，网络重试同一次发送不会发两遍。
/// 同时把三个权限码 Mail.StoreUse / Mail.PersonalUse / Mail.Manage 幂等写入 HbwebSysPermissions，不授予任何角色。
/// 只新建表，不触碰任何既有表；回退只需删除三张表并移除迁移账本行。实体不进 SqlSugarContext 的 tableTypes，也不进任何 InitTables。
/// 所有时间列都是 UTC 的 datetime2。
/// 错误号 53240–53245：53240 表缺失、53241 列签名、53242 主键、53243 CHECK、53244 索引、53245 权限码缺失。
/// 生产须显式执行 --schema=migrate，且要先于主 API 上线。
/// 含过滤唯一索引：脚本开头已 SET QUOTED_IDENTIFIER ON，手工用 sqlcmd 执行时不要去掉这一行。
/// </summary>
internal static class MailAccountSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.MailAccount', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[MailAccount]
        (
            [Id] nvarchar(36) NOT NULL,
            [Kind] nvarchar(16) NOT NULL,
            [StoreCode] nvarchar(50) NULL,
            [OwnerUserGuid] nvarchar(64) NULL,
            [Address] nvarchar(254) NOT NULL,
            [EncryptedPassword] nvarchar(2000) NOT NULL,
            [Status] nvarchar(16) NOT NULL,
            [LastSuccessAtUtc] datetime2 NULL,
            [LastFailureAtUtc] datetime2 NULL,
            [LastFailureReason] nvarchar(200) NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [CreatedBy] nvarchar(100) NOT NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            [UpdatedBy] nvarchar(100) NOT NULL,
            CONSTRAINT [PK_MailAccount] PRIMARY KEY CLUSTERED ([Id]),
            CONSTRAINT [CK_MailAccount_Kind] CHECK (
                ([Kind] = N'store' AND [StoreCode] IS NOT NULL AND [OwnerUserGuid] IS NULL)
                OR ([Kind] = N'personal' AND [OwnerUserGuid] IS NOT NULL AND [StoreCode] IS NULL)),
            CONSTRAINT [CK_MailAccount_Status] CHECK ([Status] IN (N'active', N'disabled', N'auth_failed'))
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MailAccount') AND [name] = N'UX_MailAccount_Address'
    )
    BEGIN
        -- 同一个邮箱地址只能接入一次（默认排序规则不区分大小写）。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_MailAccount_Address] ON [dbo].[MailAccount] ([Address]);
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MailAccount') AND [name] = N'UX_MailAccount_Store'
    )
    BEGIN
        -- 一家分店只有一个分店邮箱记录（停用的也占着，改密码 / 重新启用都改这一条）。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_MailAccount_Store]
            ON [dbo].[MailAccount] ([StoreCode])
            WHERE [StoreCode] IS NOT NULL;
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MailAccount') AND [name] = N'UX_MailAccount_Owner'
    )
    BEGIN
        -- 一个人只有一个个人工作邮箱。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_MailAccount_Owner]
            ON [dbo].[MailAccount] ([OwnerUserGuid])
            WHERE [OwnerUserGuid] IS NOT NULL;
    END;

    IF OBJECT_ID(N'dbo.MailAccountPreference', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[MailAccountPreference]
        (
            [AccountId] nvarchar(36) NOT NULL,
            [UserGuid] nvarchar(64) NOT NULL,
            [PushEnabled] bit NOT NULL,
            [Signature] nvarchar(1000) NULL,
            [UpdatedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_MailAccountPreference] PRIMARY KEY CLUSTERED ([AccountId], [UserGuid])
        );
    END;

    IF OBJECT_ID(N'dbo.MailSendJob', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[MailSendJob]
        (
            [Id] nvarchar(36) NOT NULL,
            [AccountId] nvarchar(36) NOT NULL,
            [ClientRequestId] nvarchar(64) NOT NULL,
            [SenderUserGuid] nvarchar(64) NOT NULL,
            [SenderName] nvarchar(100) NOT NULL,
            [ToAddresses] nvarchar(2000) NOT NULL,
            [Subject] nvarchar(500) NOT NULL,
            [AttachmentCount] int NOT NULL,
            [Status] nvarchar(16) NOT NULL,
            [FailureReason] nvarchar(500) NULL,
            [MessageIdHeader] nvarchar(300) NULL,
            [SentCopySaved] bit NOT NULL,
            [CreatedAtUtc] datetime2 NOT NULL,
            [FinishedAtUtc] datetime2 NULL,
            CONSTRAINT [PK_MailSendJob] PRIMARY KEY CLUSTERED ([Id]),
            CONSTRAINT [CK_MailSendJob_Status] CHECK ([Status] IN (N'sending', N'sent', N'failed', N'bounced'))
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MailSendJob') AND [name] = N'UX_MailSendJob_Request'
    )
    BEGIN
        -- 发送幂等：同一个邮箱里同一个 ClientRequestId 只能落一条，并发重复提交由数据库兜住。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_MailSendJob_Request]
            ON [dbo].[MailSendJob] ([AccountId], [ClientRequestId]);
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.MailSendJob') AND [name] = N'IX_MailSendJob_Account'
    )
    BEGIN
        -- 网页后台按邮箱翻发信记录，新的在前；限额也按这个索引数最近一小时。
        CREATE NONCLUSTERED INDEX [IX_MailSendJob_Account]
            ON [dbo].[MailSendJob] ([AccountId], [CreatedAtUtc] DESC);
    END;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；默认不授予任何角色（生产手动授权）。
    -- 名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'邮件', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Mail.StoreUse', N'使用分店邮箱',
             N'员工 App「邮件」- 查看、回复、发送自己所管分店的分店邮箱；店长只限主分店'),
            (N'Mail.PersonalUse', N'使用个人工作邮箱',
             N'员工 App「邮件」- 接入并使用自己的公司工作邮箱，只有本人看得到'),
            (N'Mail.Manage', N'管理分店邮箱',
             N'网页后台「分店邮箱」- 接入、停用分店邮箱，查看发信记录；看不到邮件正文和个人邮箱')
        ) AS [wanted]([Code], [Name], [Description])
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HbwebSysPermissions] AS [existing] WHERE [existing].[Code] = [wanted].[Code]
        );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：三张表的列签名（类型 / 长度 / 可空性）、主键列、两个 CHECK 以上、索引（含过滤唯一索引）必须精确匹配，
    // 权限码必须在库；不兼容结构只能由显式迁移修复，运行时绝不自动改写。
    // sys.columns.max_length：nvarchar 为字节数（字符数 * 2），datetime2 为 8，int 为 4，bit 为 1。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.MailAccount', N'U') IS NULL
   OR OBJECT_ID(N'dbo.MailAccountPreference', N'U') IS NULL
   OR OBJECT_ID(N'dbo.MailSendJob', N'U') IS NULL
    THROW 53240, N'Mail tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.MailAccount', N'Id', N'nvarchar', 72, 0),
      (N'dbo.MailAccount', N'Kind', N'nvarchar', 32, 0),
      (N'dbo.MailAccount', N'StoreCode', N'nvarchar', 100, 1),
      (N'dbo.MailAccount', N'OwnerUserGuid', N'nvarchar', 128, 1),
      (N'dbo.MailAccount', N'Address', N'nvarchar', 508, 0),
      (N'dbo.MailAccount', N'EncryptedPassword', N'nvarchar', 4000, 0),
      (N'dbo.MailAccount', N'Status', N'nvarchar', 32, 0),
      (N'dbo.MailAccount', N'LastSuccessAtUtc', N'datetime2', 8, 1),
      (N'dbo.MailAccount', N'LastFailureAtUtc', N'datetime2', 8, 1),
      (N'dbo.MailAccount', N'LastFailureReason', N'nvarchar', 400, 1),
      (N'dbo.MailAccount', N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.MailAccount', N'CreatedBy', N'nvarchar', 200, 0),
      (N'dbo.MailAccount', N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.MailAccount', N'UpdatedBy', N'nvarchar', 200, 0),
      (N'dbo.MailAccountPreference', N'AccountId', N'nvarchar', 72, 0),
      (N'dbo.MailAccountPreference', N'UserGuid', N'nvarchar', 128, 0),
      (N'dbo.MailAccountPreference', N'PushEnabled', N'bit', 1, 0),
      (N'dbo.MailAccountPreference', N'Signature', N'nvarchar', 2000, 1),
      (N'dbo.MailAccountPreference', N'UpdatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.MailSendJob', N'Id', N'nvarchar', 72, 0),
      (N'dbo.MailSendJob', N'AccountId', N'nvarchar', 72, 0),
      (N'dbo.MailSendJob', N'ClientRequestId', N'nvarchar', 128, 0),
      (N'dbo.MailSendJob', N'SenderUserGuid', N'nvarchar', 128, 0),
      (N'dbo.MailSendJob', N'SenderName', N'nvarchar', 200, 0),
      (N'dbo.MailSendJob', N'ToAddresses', N'nvarchar', 4000, 0),
      (N'dbo.MailSendJob', N'Subject', N'nvarchar', 1000, 0),
      (N'dbo.MailSendJob', N'AttachmentCount', N'int', 4, 0),
      (N'dbo.MailSendJob', N'Status', N'nvarchar', 32, 0),
      (N'dbo.MailSendJob', N'FailureReason', N'nvarchar', 1000, 1),
      (N'dbo.MailSendJob', N'MessageIdHeader', N'nvarchar', 600, 1),
      (N'dbo.MailSendJob', N'SentCopySaved', N'bit', 1, 0),
      (N'dbo.MailSendJob', N'CreatedAtUtc', N'datetime2', 8, 0),
      (N'dbo.MailSendJob', N'FinishedAtUtc', N'datetime2', 8, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL
       OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53241, N'Mail column signature is incompatible.', 1;

-- 主键：每张表的键列及顺序都要对得上。
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.MailAccount', 1, N'Id', 1),
      (N'dbo.MailAccountPreference', 1, N'AccountId', 2),
      (N'dbo.MailAccountPreference', 2, N'UserGuid', 2),
      (N'dbo.MailSendJob', 1, N'Id', 1)
    ) expected([table_name], [key_ordinal], [column_name], [key_count])
    LEFT JOIN sys.key_constraints k
      ON k.[parent_object_id] = OBJECT_ID(expected.[table_name]) AND k.[type] = N'PK'
    LEFT JOIN sys.index_columns ic
      ON ic.[object_id] = k.[parent_object_id] AND ic.[index_id] = k.[unique_index_id]
     AND ic.[key_ordinal] = expected.[key_ordinal]
    LEFT JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE c.[name] IS NULL
       OR c.[name] <> expected.[column_name]
       OR (SELECT COUNT(*) FROM sys.index_columns kc
           WHERE kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
             AND kc.[key_ordinal] > 0) <> expected.[key_count]
)
    THROW 53242, N'Mail primary keys are incompatible.', 1;

IF (SELECT COUNT(*) FROM sys.check_constraints
    WHERE [is_disabled] = 0
      AND (([name] = N'CK_MailAccount_Kind' AND [parent_object_id] = OBJECT_ID(N'dbo.MailAccount'))
        OR ([name] = N'CK_MailAccount_Status' AND [parent_object_id] = OBJECT_ID(N'dbo.MailAccount'))
        OR ([name] = N'CK_MailSendJob_Status' AND [parent_object_id] = OBJECT_ID(N'dbo.MailSendJob')))) <> 3
    THROW 53243, N'Mail check constraints are missing or disabled.', 1;

-- 索引：名称、键列及顺序都要对得上；三个过滤 / 唯一索引还必须带唯一性（分店、个人两个还要带 IS NOT NULL 过滤条件）。
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.MailAccount', N'UX_MailAccount_Address', 1, N'Address'),
      (N'dbo.MailAccount', N'UX_MailAccount_Store', 1, N'StoreCode'),
      (N'dbo.MailAccount', N'UX_MailAccount_Owner', 1, N'OwnerUserGuid'),
      (N'dbo.MailSendJob', N'UX_MailSendJob_Request', 1, N'AccountId'),
      (N'dbo.MailSendJob', N'UX_MailSendJob_Request', 2, N'ClientRequestId'),
      (N'dbo.MailSendJob', N'IX_MailSendJob_Account', 1, N'AccountId'),
      (N'dbo.MailSendJob', N'IX_MailSendJob_Account', 2, N'CreatedAtUtc')
    ) expected([table_name], [index_name], [key_ordinal], [column_name])
    LEFT JOIN sys.indexes i
      ON i.[object_id] = OBJECT_ID(expected.[table_name]) AND i.[name] = expected.[index_name] AND i.[is_disabled] = 0
    LEFT JOIN sys.index_columns ic
      ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = expected.[key_ordinal]
    LEFT JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE c.[name] IS NULL OR c.[name] <> expected.[column_name]
)
   OR (SELECT COUNT(*) FROM sys.indexes i
       WHERE i.[is_unique] = 1
         AND ((i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Address')
           OR (i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Store')
           OR (i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Owner')
           OR (i.[object_id] = OBJECT_ID(N'dbo.MailSendJob') AND i.[name] = N'UX_MailSendJob_Request'))) <> 4
   OR NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Store'
      AND i.[has_filter] = 1 AND CHARINDEX(N'[StoreCode] IS NOT NULL', i.[filter_definition]) > 0)
   OR NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Owner'
      AND i.[has_filter] = 1 AND CHARINDEX(N'[OwnerUserGuid] IS NOT NULL', i.[filter_definition]) > 0)
    THROW 53244, N'Mail indexes are incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译，会直接报「对象名无效」。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF (SELECT COUNT(DISTINCT [Code]) FROM [dbo].[HbwebSysPermissions]
        WHERE [IsDeleted] = 0 AND [Code] IN (N'Mail.StoreUse', N'Mail.PersonalUse', N'Mail.Manage')) <> 3
        THROW 53245, N'Mail permission codes are missing.', 1;
END;
""";
}
