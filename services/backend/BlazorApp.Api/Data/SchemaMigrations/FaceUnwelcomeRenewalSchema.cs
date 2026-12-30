namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 不受欢迎人员名单「到期后宽限期 + 续期」用的两列（迁移 20261203.001-face-unwelcome-renewal，用户 2026-12-03 决定）：
/// - dbo.FaceUnwelcomeEntry.ActivatedAtUtc datetime2 NULL：最近一次变成生效的时间（批准生效或到期后续期）；
///   只有生效过的条目到期后才保留参考照片、允许续期；
/// - dbo.FaceUnwelcomeEntry.PersonDeletedAtUtc datetime2 NULL：条目失效后腾讯云人员删除完成的时间，续期成功后清空。
/// 只给现有表加两个可空列，不改任何现有数据、不回填：存量的生效条目由后台任务在它到期时按批准时间补上 ActivatedAtUtc，
/// 存量的已过期 / 已撤回条目两列都为空，沿用原来的「立即清理」规则。
/// 生产须先显式执行 --schema=migrate 再部署新版主 API（新实体会 SELECT 这两列）。错误号区间 52840–52841。
/// 旧版 API / 接收端不认识这两列：INSERT 省略它们时为 NULL，UPDATE 只写自己认识的列，所以迁移先于部署执行对旧版是无害的。
/// 回退：两列可空且没有约束 / 索引依赖，回退主 API 版本即可，列留着不影响旧版。
/// </summary>
internal static class FaceUnwelcomeRenewalSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.FaceUnwelcomeEntry', N'U') IS NULL
        THROW 52840, N'Face unwelcome entry table is missing; apply the face-match migration first.', 1;

    -- 可空列、没有默认值：只改元数据，存量行即为 NULL。COL_LENGTH 判断保证重复执行是空操作。
    IF COL_LENGTH(N'dbo.FaceUnwelcomeEntry', N'ActivatedAtUtc') IS NULL
        ALTER TABLE [dbo].[FaceUnwelcomeEntry] ADD [ActivatedAtUtc] datetime2 NULL;

    IF COL_LENGTH(N'dbo.FaceUnwelcomeEntry', N'PersonDeletedAtUtc') IS NULL
        ALTER TABLE [dbo].[FaceUnwelcomeEntry] ADD [PersonDeletedAtUtc] datetime2 NULL;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁锁定两列的类型与可空性；不兼容结构只能通过显式迁移修复。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.FaceUnwelcomeEntry', N'U') IS NULL
    THROW 52840, N'Face unwelcome entry table is missing.', 1;

IF (
    SELECT COUNT(*)
    FROM sys.columns c
    JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.FaceUnwelcomeEntry')
      AND c.[name] IN (N'ActivatedAtUtc', N'PersonDeletedAtUtc')
      AND ty.[name] = N'datetime2'
      AND c.[is_nullable] = 1
) <> 2
    THROW 52841, N'Face unwelcome entry renewal column signature is incompatible.', 1;
""";
}
