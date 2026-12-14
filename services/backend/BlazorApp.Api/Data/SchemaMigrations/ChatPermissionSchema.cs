namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App 群聊与对讲（迁移 20261214.001-chat-permissions）：
/// 只把五个新权限码幂等写入 HbwebSysPermissions，不建表、不改任何既有表、不授予任何角色（先给测试店的账号单独授权）。
/// 群、成员、消息都在群聊服务自己的 PostgreSQL 里，不在主库。
/// 错误号 53220：权限码缺失。生产须显式执行 --schema=migrate。
/// </summary>
internal static class ChatPermissionSchema
{
    internal const string ApplySql = """
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；默认不授予任何角色。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'群聊', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'Chat.Use', N'使用群聊',
             N'员工 App「群聊」- 查看自己所在的群，收发消息'),
            (N'Chat.ManageMembers', N'管理群聊成员',
             N'员工 App「群聊」- 在自己所在的群里拉人、移人；店长只能拉自己管理的分店的人'),
            (N'Chat.ManageStoreGroup', N'管理本店门店群',
             N'员工 App「群聊」- 管理本店的门店群：发群公告、设置全员禁言、撤回别人的消息'),
            (N'Chat.Admin', N'管理全部群聊',
             N'员工 App「群聊」- 建群、解散群，在公告群发言，查看和管理所有群；不能远程听门店对讲'),
            (N'Chat.Intercom', N'使用门店对讲',
             N'员工 App「群聊」- 打卡上班后在本店门店群里使用对讲，需同时拥有「使用群聊」')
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

    // 只读门禁：五个权限码都必须在库（未删除）。查询放在自己的 BEGIN…END 里，权限表不存在时不会被编译执行。
    internal const string VerifySql = """
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF (SELECT COUNT(DISTINCT [Code]) FROM [dbo].[HbwebSysPermissions]
        WHERE [IsDeleted] = 0
          AND [Code] IN (
              N'Chat.Use',
              N'Chat.ManageMembers',
              N'Chat.ManageStoreGroup',
              N'Chat.Admin',
              N'Chat.Intercom')) <> 5
        THROW 53220, N'Chat permission codes are missing.', 1;
END;
""";
}
