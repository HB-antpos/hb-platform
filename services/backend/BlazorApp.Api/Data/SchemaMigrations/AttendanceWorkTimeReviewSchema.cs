namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 漏打卡审核改版（迁移 20261226.001-attendance-work-time-review，方案 docs/plans/2026-12-24-attendance-missing-punch-review.md 第 6 节）：
/// 1. AttendancePunchAdjustment 加「只影响计入工时」标记等五列。以前的修改会往打卡表插一张修正卡，改版后不再插；
///    两种存法必须靠 IsWorkTimeOnly 明确区分——线上有 41 条旧记录没有回写 AppliedPunchGuid，靠它是否为空判断会把工时算两遍。
/// 2. AttendanceApproval 加「下班后才扫码的时间」和「补工时是哪一周、补多少分钟」三列；同一员工、分店、周只能有一张补工时卡。
/// 3. 新建迟到早退记录表 AttendanceLatenessRecord：只新增，不修改、不删除。
/// 只加列和建空表，不改任何已有数据。生产须显式执行 --schema=migrate，且要先于新版主 API 上线。
/// 旧版程序不读不写新列，插入走默认值，回滚镜像不用改数据库。
/// 错误号 53290 列缺失或类型不符、53291 补工时唯一索引、53292 记录表、53293 记录表唯一索引，只出现在 VerifySql。
/// </summary>
internal static class AttendanceWorkTimeReviewSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF COL_LENGTH(N'dbo.AttendancePunchAdjustment', N'IsWorkTimeOnly') IS NULL
    ALTER TABLE [dbo].[AttendancePunchAdjustment] ADD [IsWorkTimeOnly] bit NOT NULL
        CONSTRAINT [DF_AttendancePunchAdjustment_IsWorkTimeOnly] DEFAULT (0);
-- 全新库由基线按实体建表，列已经在但没有默认值；补上默认值，旧版程序插入时才不会因缺值报错。
ELSE IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE [object_id] = OBJECT_ID(N'dbo.AttendancePunchAdjustment', N'U')
      AND [name] = N'IsWorkTimeOnly' AND [default_object_id] = 0
)
    ALTER TABLE [dbo].[AttendancePunchAdjustment]
        ADD CONSTRAINT [DF_AttendancePunchAdjustment_IsWorkTimeOnly] DEFAULT (0) FOR [IsWorkTimeOnly];

IF COL_LENGTH(N'dbo.AttendancePunchAdjustment', N'WorkDate') IS NULL
    ALTER TABLE [dbo].[AttendancePunchAdjustment] ADD [WorkDate] date NULL;
IF COL_LENGTH(N'dbo.AttendancePunchAdjustment', N'EntrySource') IS NULL
    ALTER TABLE [dbo].[AttendancePunchAdjustment] ADD [EntrySource] nvarchar(30) NULL;
IF COL_LENGTH(N'dbo.AttendancePunchAdjustment', N'ApprovalGuid') IS NULL
    ALTER TABLE [dbo].[AttendancePunchAdjustment] ADD [ApprovalGuid] nvarchar(50) NULL;
IF COL_LENGTH(N'dbo.AttendancePunchAdjustment', N'ReplacedByAdjustmentGuid') IS NULL
    ALTER TABLE [dbo].[AttendancePunchAdjustment] ADD [ReplacedByAdjustmentGuid] nvarchar(50) NULL;

IF COL_LENGTH(N'dbo.AttendanceApproval', N'RejectedScanAtUtc') IS NULL
    ALTER TABLE [dbo].[AttendanceApproval] ADD [RejectedScanAtUtc] datetime NULL;
IF COL_LENGTH(N'dbo.AttendanceApproval', N'MakeupWeekStart') IS NULL
    ALTER TABLE [dbo].[AttendanceApproval] ADD [MakeupWeekStart] date NULL;
IF COL_LENGTH(N'dbo.AttendanceApproval', N'MakeupMinutes') IS NULL
    ALTER TABLE [dbo].[AttendanceApproval] ADD [MakeupMinutes] int NULL;

-- 刚加的列在同一批里还解析不到，建索引放进动态 SQL。
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceApproval', N'U') AND [name] = N'UX_AttendanceApproval_MakeupWeek'
)
    EXEC sys.sp_executesql N'CREATE UNIQUE INDEX [UX_AttendanceApproval_MakeupWeek]
        ON [dbo].[AttendanceApproval] ([ApplicantUserGuid], [StoreCode], [MakeupWeekStart])
        WHERE [MakeupWeekStart] IS NOT NULL;';

IF OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') IS NULL
    CREATE TABLE [dbo].[AttendanceLatenessRecord]
    (
        [Id] int IDENTITY(1,1) NOT NULL,
        [RecordGuid] nvarchar(50) NOT NULL,
        [StoreCode] nvarchar(50) NOT NULL,
        [UserGuid] nvarchar(50) NOT NULL,
        [ScheduleGuid] nvarchar(50) NOT NULL,
        [WorkDate] date NOT NULL,
        [ScheduleStartLocal] datetime NOT NULL,
        [ScheduleEndLocal] datetime NOT NULL,
        [PunchGuid] nvarchar(50) NOT NULL,
        [PunchTimeLocal] datetime NOT NULL,
        [Minutes] int NOT NULL,
        [IsEarlyLeave] bit NOT NULL,
        [IsMinor] bit NOT NULL,
        [IsBackfilled] bit NOT NULL,
        [CreatedAtUtc] datetime NOT NULL,
        CONSTRAINT [PK_AttendanceLatenessRecord] PRIMARY KEY CLUSTERED ([Id])
    );

-- 一个班最多一条迟到、一条早退：后台任务和打开工时统计同时生成时由数据库兜底。
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') AND [name] = N'UX_AttendanceLatenessRecord_Schedule'
)
    CREATE UNIQUE INDEX [UX_AttendanceLatenessRecord_Schedule]
        ON [dbo].[AttendanceLatenessRecord] ([ScheduleGuid], [IsEarlyLeave]);
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') AND [name] = N'IX_AttendanceLatenessRecord_StoreDate'
)
    CREATE INDEX [IX_AttendanceLatenessRecord_StoreDate]
        ON [dbo].[AttendanceLatenessRecord] ([StoreCode], [WorkDate], [UserGuid]);
""";

    // sys.columns.max_length 对 nvarchar 是字节数：nvarchar(30)=60、nvarchar(50)=100。
    internal const string VerifySql = """
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'AttendancePunchAdjustment', N'IsWorkTimeOnly', N'bit', 1, 0),
      (N'AttendancePunchAdjustment', N'WorkDate', N'date', 3, 1),
      (N'AttendancePunchAdjustment', N'EntrySource', N'nvarchar', 60, 1),
      (N'AttendancePunchAdjustment', N'ApprovalGuid', N'nvarchar', 100, 1),
      (N'AttendancePunchAdjustment', N'ReplacedByAdjustmentGuid', N'nvarchar', 100, 1),
      (N'AttendanceApproval', N'RejectedScanAtUtc', N'datetime', 8, 1),
      (N'AttendanceApproval', N'MakeupWeekStart', N'date', 3, 1),
      (N'AttendanceApproval', N'MakeupMinutes', N'int', 4, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name], N'U') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
       OR (expected.[column_name] = N'IsWorkTimeOnly' AND c.[default_object_id] = 0)
)
    THROW 53290, N'Attendance work time review columns are missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.AttendanceApproval', N'U') AND i.[name] = N'UX_AttendanceApproval_MakeupWeek'
      AND i.[is_unique] = 1 AND i.[has_filter] = 1 AND i.[is_disabled] = 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]) = 3
)
    THROW 53291, N'Attendance weekly makeup unique index is missing or incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'int', 4), (N'RecordGuid', N'nvarchar', 100), (N'StoreCode', N'nvarchar', 100),
      (N'UserGuid', N'nvarchar', 100), (N'ScheduleGuid', N'nvarchar', 100), (N'WorkDate', N'date', 3),
      (N'ScheduleStartLocal', N'datetime', 8), (N'ScheduleEndLocal', N'datetime', 8),
      (N'PunchGuid', N'nvarchar', 100), (N'PunchTimeLocal', N'datetime', 8), (N'Minutes', N'int', 4),
      (N'IsEarlyLeave', N'bit', 1), (N'IsMinor', N'bit', 1), (N'IsBackfilled', N'bit', 1),
      (N'CreatedAtUtc', N'datetime', 8)
    ) expected([column_name], [type_name], [max_length])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length] OR c.[is_nullable] <> 0
)
    THROW 53292, N'Attendance lateness record table is missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.AttendanceLatenessRecord', N'U') AND i.[name] = N'UX_AttendanceLatenessRecord_Schedule'
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0
      AND (SELECT COUNT(*) FROM sys.index_columns ic WHERE ic.[object_id] = i.[object_id] AND ic.[index_id] = i.[index_id]) = 2
)
    THROW 53293, N'Attendance lateness record unique index is missing or incompatible.', 1;
""";
}
