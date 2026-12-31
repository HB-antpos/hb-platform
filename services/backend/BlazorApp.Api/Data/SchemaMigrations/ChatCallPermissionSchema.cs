namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工 App 群聊里的视频和语音通话（迁移 20261216.001-chat-call-permission）：
/// 只把一个新权限码幂等写入 HbwebSysPermissions，不建表、不改任何既有表、不授予任何角色（先按人单独授权）。
/// 前五个群聊权限码在 <see cref="ChatPermissionSchema"/>，那个迁移已经在生产跑过，不能再改。
/// 错误号 53222：权限码缺失。生产须显式执行 --schema=migrate。
/// </summary>
internal static class ChatCallPermissionSchema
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
            (N'Chat.Call', N'视频和语音通话',
             N'员工 App「群聊」- 和同一个群里的人打视频、语音电话，也能接到别人打来的；双方都要有，需同时拥有「使用群聊」')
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

    // 只读门禁：权限码必须在库（未删除）。查询放在自己的 BEGIN…END 里，权限表不存在时不会被编译执行。
    internal const string VerifySql = """
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [IsDeleted] = 0 AND [Code] = N'Chat.Call')
        THROW 53222, N'Chat call permission code is missing.', 1;
END;
""";
}
