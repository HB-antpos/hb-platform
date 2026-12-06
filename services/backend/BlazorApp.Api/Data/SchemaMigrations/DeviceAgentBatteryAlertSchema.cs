namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家电池监控第 2 期：新权限码 DeviceRegistration.DeviceAgent.BatteryAlert（接收受管平板电池提醒）
/// 幂等写入 HbwebSysPermissions，不授予任何角色（只发总部，生产按人手动授权；超级管理员角色自动拥有）。
/// 不建表、不改表；回退 = 先回滚主 API 镜像，再删除这条权限行（及其授权行）并移除迁移账本行。
/// 生产须显式执行 --schema=migrate（启动不跑权限种子）。错误号 54960（54961 留给集成测试自检）。
/// </summary>
internal static class DeviceAgentBatteryAlertSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    -- 名称 / 描述须与 PermissionSeedData 保持一致。按 Code 判断是否已存在（不看 IsDeleted），重复执行不会多插。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'系统管理', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'DeviceRegistration.DeviceAgent.BatteryAlert', N'接收受管平板电池提醒',
             N'移动端推送与通知中心 - 接收受管安卓平板的电池异常每日汇总与告警推送（只发总部，默认不授给任何角色）')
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

    // 只读门禁：权限表在而这条权限码不在（不论是否软删除，与 ApplySql 的判断一致）就报错，账本不登记。
    // 必须嵌套 IF：写成「表在 AND NOT EXISTS (查这张表)」时，表不存在的库里整条语句会因对象不存在直接报错。
    internal const string VerifySql = """
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM [dbo].[HbwebSysPermissions]
        WHERE [Code] = N'DeviceRegistration.DeviceAgent.BatteryAlert'
    )
        THROW 54960, N'Device agent battery alert permission row is missing.', 1;
END;
""";
}
