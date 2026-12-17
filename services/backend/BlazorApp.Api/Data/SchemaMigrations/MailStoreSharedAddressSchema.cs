namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App 邮件：几家分店可以共用一个邮箱地址（迁移 20261217.002-mail-store-shared-address）。
/// 只把 MailAccount 的 UX_MailAccount_Address 从「地址」重建成「地址 + 分店 + 本人」三列，不改列、不动任何数据。
/// 唯一索引把 NULL 当成相同的值，所以新索引只拦「同一家店 / 同一个人重复接同一个地址」，
/// 这两种 UX_MailAccount_Store、UX_MailAccount_Owner 本来就拦着；不同分店、不同人之间可以共用地址。
/// 索引名、唯一性和第一列都不变：20261216.002 的门禁照样通过，退回上一版主 API 时数据库不用改回去
/// （上一版遇到共用地址的分店，接入和换密码会提示「已经接入过了」，已接好的照常收发）。
/// 错误号 53247：索引没有重建成三列。生产须显式执行 --schema=migrate，且要先于主 API 上线。
/// </summary>
internal static class MailStoreSharedAddressSchema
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
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Address' AND c.[name] = N'StoreCode'
)
BEGIN
    -- 一条语句原地换掉旧索引：失败时旧索引还在，不会留下没有索引的空档。
    CREATE UNIQUE NONCLUSTERED INDEX [UX_MailAccount_Address]
        ON [dbo].[MailAccount] ([Address], [StoreCode], [OwnerUserGuid])
        WITH (DROP_EXISTING = ON);
END;
""";

    // 只读门禁：索引必须正好是 (Address, StoreCode, OwnerUserGuid) 三列、唯一、没有停用。
    internal const string VerifySql = """
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.MailAccount') AND i.[name] = N'UX_MailAccount_Address'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[key_ordinal] > 0) = 3
      AND EXISTS (SELECT 1 FROM sys.index_columns ic
           JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
             AND ic.[key_ordinal] = 1 AND c.[name] = N'Address')
      AND EXISTS (SELECT 1 FROM sys.index_columns ic
           JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
             AND ic.[key_ordinal] = 2 AND c.[name] = N'StoreCode')
      AND EXISTS (SELECT 1 FROM sys.index_columns ic
           JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
             AND ic.[key_ordinal] = 3 AND c.[name] = N'OwnerUserGuid')
)
    THROW 53247, N'Mail address index does not allow stores to share a mailbox.', 1;
""";
}
