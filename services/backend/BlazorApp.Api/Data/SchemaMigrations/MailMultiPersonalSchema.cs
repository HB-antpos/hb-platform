namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App 邮件：一个人可以接入多个工作邮箱（迁移 20261217.001-mail-multi-personal）。
/// 只把 MailAccount 的 UX_MailAccount_Owner 从「谁的」重建成「谁的 + 地址」，不改列、不动任何数据。
/// 索引名、唯一性和过滤条件都不变：20261216.002 的门禁照样通过，退回上一版主 API 时数据库不用改回去
/// （上一版遇到一个人有多个邮箱时只显示其中一个，不会出错）。
/// 错误号 53246：索引没有重建成两列。生产须显式执行 --schema=migrate，且要先于主 API 上线。
/// </summary>
internal static class MailMultiPersonalSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    JOIN sys.index_columns ic ON ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] = 2
    JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Owner' AND c.[name] = N'Address'
)
BEGIN
    -- 一条语句原地换掉旧索引：失败时旧索引还在，不会留下没有索引的空档。
    CREATE UNIQUE NONCLUSTERED INDEX [UX_MailAccount_Owner]
        ON [dbo].[MailAccount] ([OwnerUserGuid], [Address])
        WHERE [OwnerUserGuid] IS NOT NULL
        WITH (DROP_EXISTING = ON);
END;
""";

    // 只读门禁：索引必须正好是 (OwnerUserGuid, Address) 两列、唯一、带 IS NOT NULL 过滤、没有停用。
    internal const string VerifySql = """
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Owner'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0
      AND i.[has_filter] = 1 AND CHARINDEX(N'[OwnerUserGuid] IS NOT NULL', i.[filter_definition]) > 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = 2
      AND EXISTS (SELECT 1 FROM sys.index_columns ic
           JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
             AND ic.[key_ordinal] = 1 AND c.[name] = N'OwnerUserGuid')
      AND EXISTS (SELECT 1 FROM sys.index_columns ic
           JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
             AND ic.[key_ordinal] = 2 AND c.[name] = N'Address')
)
    THROW 53246, N'Mail owner index does not allow multiple personal mailboxes.', 1;
""";
}
