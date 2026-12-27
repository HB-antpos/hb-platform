namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 员工真实头像（迁移 20261227.001-employee-avatar-submission，方案 docs/plans/2026-12-27-mobile-real-avatar.md）：
/// 新建 dbo.EmployeeAvatarSubmission，写入权限码 EmployeeProfiles.ReviewAvatarManagedStore，并授给现有的 StoreManager、店长角色。
/// 不碰任何既有业务表。功能开关 EmployeeAvatar:Enabled 默认关，迁移后线上行为不变。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。回退 = 先回滚主 API 镜像；旧版不读这张表，留着无害。
/// 实体不进 SqlSugarContext 的自动建表清单。两个唯一索引带过滤条件，手工用 sqlcmd 写这张表要加 -I。错误号 53300–53303。
/// </summary>
internal static class EmployeeAvatarSubmissionSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.EmployeeAvatarSubmission', N'U') IS NULL
    BEGIN
        CREATE TABLE [dbo].[EmployeeAvatarSubmission]
        (
            [Id] nvarchar(50) NOT NULL,
            [UserGUID] nvarchar(50) NOT NULL,
            [Status] nvarchar(20) NOT NULL,
            [PhotoKey] nvarchar(300) NOT NULL,
            [ThumbKey] nvarchar(300) NOT NULL,
            [AutoChecked] bit NOT NULL,
            [CheckIssues] nvarchar(300) NULL,
            [SubmittedAtUtc] datetime2 NOT NULL,
            [DecidedAtUtc] datetime2 NULL,
            [DecidedByUserGuid] nvarchar(50) NULL,
            [DecidedByName] nvarchar(200) NULL,
            [RejectReason] nvarchar(30) NULL,
            [RejectNote] nvarchar(300) NULL,
            [EndedAtUtc] datetime2 NULL,
            [PhotosDeletedAtUtc] datetime2 NULL,
            CONSTRAINT [PK_EmployeeAvatarSubmission] PRIMARY KEY NONCLUSTERED ([Id])
        );
        -- 都是按人查：我的头像、同事的小图、审核时看他现在用哪张。
        CREATE CLUSTERED INDEX [IX_EmployeeAvatarSubmission_User]
            ON [dbo].[EmployeeAvatarSubmission] ([UserGUID], [SubmittedAtUtc]);
        -- 每人最多一条待审、一条现行：两台手机同时提交、两个人同时审核时由数据库兜底。
        CREATE UNIQUE NONCLUSTERED INDEX [UX_EmployeeAvatarSubmission_Pending]
            ON [dbo].[EmployeeAvatarSubmission] ([UserGUID]) WHERE [Status] = N'Pending';
        CREATE UNIQUE NONCLUSTERED INDEX [UX_EmployeeAvatarSubmission_Approved]
            ON [dbo].[EmployeeAvatarSubmission] ([UserGUID]) WHERE [Status] = N'Approved';
    END;

    -- 启动流程不跑权限种子，新权限码随本迁移幂等入库；名称 / 描述须与 PermissionSeedData 保持一致。
    IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HbwebSysPermissions]
            ([Id], [Code], [Name], [Category], [Description], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), N'EmployeeProfiles.ReviewAvatarManagedStore', N'审核员工头像（管理分店）', N'用户管理',
               N'移动端「人员管理」与 Web 员工个人信息维护 - 审核员工提交的真实头像；管理员审全部，店长限管理分店的普通员工',
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        WHERE NOT EXISTS (
            SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'EmployeeProfiles.ReviewAvatarManagedStore'
        );
    END;

    -- 只授给 StoreManager、店长。只要这个角色有过这条授权（包括后来被管理员取消的）就不再插，重跑不会把取消的加回来。
    IF OBJECT_ID(N'[dbo].[HBwebSysRolePermissions]', N'U') IS NOT NULL AND OBJECT_ID(N'[dbo].[Role]', N'U') IS NOT NULL
    BEGIN
        INSERT INTO [dbo].[HBwebSysRolePermissions]
            ([Id], [RoleGuid], [PermissionCode], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
        SELECT LOWER(CONVERT(nvarchar(36), NEWID())), r.[RoleGUID], N'EmployeeProfiles.ReviewAvatarManagedStore',
               SYSUTCDATETIME(), N'SchemaMigration', SYSUTCDATETIME(), N'SchemaMigration', 0
        FROM [dbo].[Role] r
        WHERE r.[RoleName] IN (N'StoreManager', N'店长') AND r.[IsDeleted] = 0 AND r.[IsActive] = 1
          AND NOT EXISTS (
              SELECT 1 FROM [dbo].[HBwebSysRolePermissions] rp
              WHERE rp.[RoleGuid] = r.[RoleGUID] AND rp.[PermissionCode] = N'EmployeeProfiles.ReviewAvatarManagedStore'
          );
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列类型、长度（nvarchar 按字节计；0 表示不校验长度）、可空性，以及两个唯一索引和权限码。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.EmployeeAvatarSubmission', N'U') IS NULL
    THROW 53300, N'Employee avatar submission table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'Id', N'nvarchar', 100, 0),
      (N'UserGUID', N'nvarchar', 100, 0),
      (N'Status', N'nvarchar', 40, 0),
      (N'PhotoKey', N'nvarchar', 600, 0),
      (N'ThumbKey', N'nvarchar', 600, 0),
      (N'AutoChecked', N'bit', 0, 0),
      (N'CheckIssues', N'nvarchar', 600, 1),
      (N'SubmittedAtUtc', N'datetime2', 0, 0),
      (N'DecidedAtUtc', N'datetime2', 0, 1),
      (N'DecidedByUserGuid', N'nvarchar', 100, 1),
      (N'DecidedByName', N'nvarchar', 400, 1),
      (N'RejectReason', N'nvarchar', 60, 1),
      (N'RejectNote', N'nvarchar', 600, 1),
      (N'EndedAtUtc', N'datetime2', 0, 1),
      (N'PhotosDeletedAtUtc', N'datetime2', 0, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
      ON c.[object_id] = OBJECT_ID(N'dbo.EmployeeAvatarSubmission') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53301, N'Employee avatar submission column signature is incompatible.', 1;

IF (
    SELECT COUNT(*)
    FROM sys.indexes i
    WHERE i.[object_id] = OBJECT_ID(N'dbo.EmployeeAvatarSubmission')
      AND i.[is_unique] = 1 AND i.[is_disabled] = 0 AND i.[has_filter] = 1
      AND ((i.[name] = N'UX_EmployeeAvatarSubmission_Pending' AND i.[filter_definition] LIKE N'%Pending%')
        OR (i.[name] = N'UX_EmployeeAvatarSubmission_Approved' AND i.[filter_definition] LIKE N'%Approved%'))
) <> 2
    THROW 53302, N'Employee avatar submission unique indexes are incompatible.', 1;

-- 查权限表的语句单独放进 BEGIN…END：和 OBJECT_ID 写进同一个 IF 的话，权限表不存在时整句无法编译。
IF OBJECT_ID(N'[dbo].[HbwebSysPermissions]', N'U') IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM [dbo].[HbwebSysPermissions] WHERE [Code] = N'EmployeeProfiles.ReviewAvatarManagedStore')
        THROW 53303, N'Employee avatar review permission is missing.', 1;
END;
""";
}
