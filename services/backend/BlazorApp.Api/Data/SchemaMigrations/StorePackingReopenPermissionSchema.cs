namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 分店打包「重新开箱 / 开托」单独成一个权限码（迁移 20261230.001-store-packing-reopen-permission）：
/// 只把一个新权限码幂等写入 HbwebSysPermissions，不建表、不改任何既有表、不授予任何角色
/// （店长和管理员按角色本来就能开，要给店员或订货角色由管理员在角色管理里授）。
/// 错误号 53310：权限码缺失。生产须显式执行 --schema=migrate。
/// </summary>
internal static class StorePackingReopenPermissionSchema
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
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), [wanted].[Code], [wanted].[Name], N'分店管理', [wanted].[Description],
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM (VALUES
            (N'StorePacking.Reopen', N'分店重新开箱',
             N'移动端与 Web「分店打包」- 把已封箱的箱重新打开增减商品，把已封托的托盘重新打开；箱号、托盘号不变，记下操作人和时间。只能操作自己所属的分店，需同时拥有「分店扫码打包」；店长和管理员自动具备')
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
        SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [IsDeleted] = 0 AND [Code] = N'StorePacking.Reopen')
        THROW 53310, N'Store packing reopen permission code is missing.', 1;
END;
""";
}
