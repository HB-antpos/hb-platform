namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 考勤时间规则加第五项「严重迟到」（迁移 20261215.003-attendance-severe-late）：AttendanceTimingRule 加一个可空列 SevereLateMinutes。
/// 不回填：已有的规则行（包括全公司默认）这一列为空，代码取 15 分钟，所以迁移和上线都不改变任何现有考勤结果。
/// 这一项目前只决定群聊打卡卡片的颜色和「未打卡」什么时候发，不参与迟到 / 早退判定、加班和工资。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版每次算考勤都会读这一列，缺列会报错）。
/// 旧版程序不读不写这一列，回滚镜像不受影响；旧版改规则时新插入的行这一列为空，等于退回默认 15 分钟。
/// 错误号 53232 紧接考勤时间规则表的 53231，只出现在 VerifySql。
/// </summary>
internal static class AttendanceSevereLateSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- 幂等：列已存在就跳过，可重复执行。
IF COL_LENGTH(N'dbo.AttendanceTimingRule', N'SevereLateMinutes') IS NULL
    ALTER TABLE [dbo].[AttendanceTimingRule] ADD [SevereLateMinutes] int NULL;
""";

    internal const string VerifySql = """
IF NOT EXISTS (
    SELECT 1 FROM sys.columns c
    JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.AttendanceTimingRule', N'U')
      AND c.[name] = N'SevereLateMinutes' AND ty.[name] = N'int' AND c.[is_nullable] = 1
)
    THROW 53232, N'Attendance severe late column is missing or incompatible.', 1;
""";
}
