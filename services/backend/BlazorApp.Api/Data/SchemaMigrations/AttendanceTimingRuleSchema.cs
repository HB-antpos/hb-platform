namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 考勤时间规则「全公司默认 + 分店覆盖 + 生效日」（迁移 20261215.002-attendance-timing-rules）：新建一张空表 AttendanceTimingRule。
/// 不回填、不改 AttendanceSettings：代码在没有命中版本时沿用设置表现有的迟到 / 早退值和 15 分钟早到 / 晚走标签，
/// 所以迁移本身和新版上线都不改变任何历史或当前结果，迁移与上线之间在旧版页面改的值也不会丢。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版每次算考勤都会读这张表）。
/// 旧版程序不认识这张表，回滚镜像不受影响，但四项规则会退回设置表里的值；表先留着，重新上新版后继续生效。
/// 错误号 53230–53231 只出现在 VerifySql。
/// </summary>
internal static class AttendanceTimingRuleSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.AttendanceTimingRule', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[AttendanceTimingRule] (
            [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_AttendanceTimingRule] PRIMARY KEY,
            [RuleGuid] nvarchar(50) NOT NULL,
            [StoreCode] nvarchar(50) NOT NULL,
            [EffectiveDate] date NOT NULL,
            [LateGraceMinutes] int NULL,
            [EarlyLeaveGraceMinutes] int NULL,
            [EarlyArrivalTagMinutes] int NULL,
            [LateLeaveTagMinutes] int NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(255) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(255) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_AttendanceTimingRule_IsDeleted] DEFAULT (0),
            -- 全公司默认（StoreCode 为空串）四项必须齐全；分店行允许为空 = 跟随默认。
            CONSTRAINT [CK_AttendanceTimingRule_CompanyComplete] CHECK (
                [StoreCode] <> N''
                OR ([LateGraceMinutes] IS NOT NULL AND [EarlyLeaveGraceMinutes] IS NOT NULL
                    AND [EarlyArrivalTagMinutes] IS NOT NULL AND [LateLeaveTagMinutes] IS NOT NULL))
        );
    END;

    -- 同一范围同一生效日只能有一版有效规则；被替换、撤销的版本软删后不占用。
    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceTimingRule') AND [name] = N'UX_AttendanceTimingRule_Scope_EffectiveDate'
    )
        CREATE UNIQUE NONCLUSTERED INDEX [UX_AttendanceTimingRule_Scope_EffectiveDate]
            ON [dbo].[AttendanceTimingRule] ([StoreCode], [EffectiveDate])
            WHERE [IsDeleted] = 0;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列签名与过滤唯一索引必须一致；缺失或漂移只能由显式迁移修复。
    // nvarchar 的 sys.columns.max_length 是字节数（50 → 100，255 → 510）；其余类型不比较长度。
    internal const string VerifySql = """
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'int', NULL, 0),
      (N'RuleGuid', N'nvarchar', 100, 0),
      (N'StoreCode', N'nvarchar', 100, 0),
      (N'EffectiveDate', N'date', NULL, 0),
      (N'LateGraceMinutes', N'int', NULL, 1),
      (N'EarlyLeaveGraceMinutes', N'int', NULL, 1),
      (N'EarlyArrivalTagMinutes', N'int', NULL, 1),
      (N'LateLeaveTagMinutes', N'int', NULL, 1),
      (N'CreatedAt', N'datetime2', NULL, 0),
      (N'CreatedBy', N'nvarchar', 510, 1),
      (N'UpdatedAt', N'datetime2', NULL, 1),
      (N'UpdatedBy', N'nvarchar', 510, 1),
      (N'IsDeleted', N'bit', NULL, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.AttendanceTimingRule', N'U') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name] OR c.[is_nullable] <> expected.[is_nullable]
       OR (expected.[max_length] IS NOT NULL AND c.[max_length] <> expected.[max_length])
)
    THROW 53230, N'Attendance timing rule table is missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.AttendanceTimingRule')
      AND i.[name] = N'UX_AttendanceTimingRule_Scope_EffectiveDate'
      AND i.[is_unique] = 1
      AND i.[is_disabled] = 0
      AND REPLACE(REPLACE(REPLACE(i.[filter_definition], N'(', N''), N')', N''), N' ', N'') = N'[IsDeleted]=0'
      AND (SELECT COUNT(*) FROM sys.index_columns ic
           WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id] AND ic.[is_included_column] = 0) = 2
      AND EXISTS (SELECT 1 FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                  AND ic.[key_ordinal] = 1 AND COL_NAME(ic.[object_id], ic.[column_id]) = N'StoreCode')
      AND EXISTS (SELECT 1 FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]
                  AND ic.[key_ordinal] = 2 AND COL_NAME(ic.[object_id], ic.[column_id]) = N'EffectiveDate')
)
    THROW 53231, N'Attendance timing rule unique index is missing or incompatible.', 1;
""";
}
