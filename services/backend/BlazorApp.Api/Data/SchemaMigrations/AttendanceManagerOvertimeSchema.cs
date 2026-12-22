namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 加班改为店长主动创建（迁移 20261222.001-attendance-manager-overtime）：AttendanceApproval 加一列 IsManagerCreated，
/// 标记「这条加班是店长填时长创建的」。带标记的按所填时长计薪；没有标记的历史加班仍封顶到打卡候选分钟，旧周期工时不变。
/// 只加列，已有行取默认 0，不改任何数据；旧的加班待审由上线步骤另行取消，不在迁移里做。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版每次读审批都会读这一列，缺列会报错）。
/// 旧版程序不读不写这一列，插入时走默认值，回滚镜像不用改数据库。错误号 53250 只出现在 VerifySql。
/// </summary>
internal static class AttendanceManagerOvertimeSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 幂等：列和默认值都已存在就跳过，可重复执行。
IF COL_LENGTH(N'dbo.AttendanceApproval', N'IsManagerCreated') IS NULL
    ALTER TABLE [dbo].[AttendanceApproval] ADD [IsManagerCreated] bit NOT NULL
        CONSTRAINT [DF_AttendanceApproval_IsManagerCreated] DEFAULT (0);
-- 全新库由基线按实体建表，列已经在但没有默认值；补上默认值，旧版程序插入时才不会因缺值报错。
ELSE IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceApproval', N'U')
      AND [name] = N'IsManagerCreated' AND [default_object_id] = 0
)
    ALTER TABLE [dbo].[AttendanceApproval]
        ADD CONSTRAINT [DF_AttendanceApproval_IsManagerCreated] DEFAULT (0) FOR [IsManagerCreated];
""";

    internal const string VerifySql = """
IF NOT EXISTS (
    SELECT 1 FROM sys.columns c
    JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.AttendanceApproval', N'U')
      AND c.[name] = N'IsManagerCreated' AND ty.[name] = N'bit' AND c.[is_nullable] = 0
      AND c.[default_object_id] <> 0
)
    THROW 53250, N'Attendance manager overtime column is missing or incompatible.', 1;
""";
}
