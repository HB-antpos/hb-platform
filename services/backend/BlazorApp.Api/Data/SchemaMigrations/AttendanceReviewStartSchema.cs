namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店的考勤审核起算日（迁移 20261228.002-attendance-review-start）：新建一张空表 AttendanceReviewStart。
/// 一家分店最多一行，起算日之前的工作日不再生成系统待审核（缺勤、漏下班、打卡异常、补工时）。
/// 不回填：没有行 = 不限制，所以迁移本身和新版上线都不改变任何现有待审核；要等管理员在考勤审核页设了起算日才生效。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版生成待审核前会读这张表，缺表会报错）。
/// 旧版程序不认识这张表，回滚镜像不受影响，但起算日之前的待审核会重新生成；表先留着，重新上新版后继续生效。
/// 错误号 53294–53295 紧接漏打卡审核改版的 53290–53293，只出现在 VerifySql。
/// </summary>
internal static class AttendanceReviewStartSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.AttendanceReviewStart', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[AttendanceReviewStart] (
            [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_AttendanceReviewStart] PRIMARY KEY,
            [StoreCode] nvarchar(50) NOT NULL,
            [StartDate] date NOT NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(255) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(255) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_AttendanceReviewStart_IsDeleted] DEFAULT (0)
        );
    END;

    -- 一家分店只有一行：清除起算日是把这一行软删，再设时改回来，所以唯一索引不带过滤条件。
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceReviewStart') AND [name] = N'UX_AttendanceReviewStart_StoreCode'
    )
        CREATE UNIQUE NONCLUSTERED INDEX [UX_AttendanceReviewStart_StoreCode]
            ON [dbo].[AttendanceReviewStart] ([StoreCode]);

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列签名与唯一索引必须一致；缺失或漂移只能由显式迁移修复。
    // nvarchar 的 sys.columns.max_length 是字节数（50 → 100，255 → 510）；其余类型不比较长度。
    internal const string VerifySql = """
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'int', NULL, 0),
      (N'StoreCode', N'nvarchar', 100, 0),
      (N'StartDate', N'date', NULL, 0),
      (N'CreatedAt', N'datetime2', NULL, 0),
      (N'CreatedBy', N'nvarchar', 510, 1),
      (N'UpdatedAt', N'datetime2', NULL, 1),
      (N'UpdatedBy', N'nvarchar', 510, 1),
      (N'IsDeleted', N'bit', NULL, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.AttendanceReviewStart', N'U') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name] OR c.[is_nullable] <> expected.[is_nullable]
       OR (expected.[max_length] IS NOT NULL AND c.[max_length] <> expected.[max_length])
)
    THROW 53294, N'Attendance review start table is missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.AttendanceReviewStart')
      AND i.[name] = N'UX_AttendanceReviewStart_StoreCode'
      AND i.[is_unique] = 1
      AND i.[is_disabled] = 0
      AND i.[has_filter] = 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = 1
      AND EXISTS (SELECT 1 FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                  AND ic.[key_ordinal] = 1 AND COL_NAME(ic.[object_id], ic.[column_id]) = N'StoreCode')
)
    THROW 53295, N'Attendance review start unique index is missing or incompatible.', 1;
""";
}
