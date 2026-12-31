-- SQL Server：部署前核对目标服务器、HBweb 数据库及 dbo.HbwebSysPermissions / dbo.HBwebSysRolePermissions /
-- dbo.HBwebSysUserPermissions / dbo.[Role] 表。必须在新版主 API 上线前执行（新版命中通知改发给 Notify 持有人）。
--
-- 人脸比对权限拆分（2026-11-30）：
-- 1) 登记四个新权限：
--      StoreTraffic.View               查看分店客流统计（报表，只有计数）—— 取代 FaceMatch.Traffic.View
--      FaceMatch.Settings.Manage       管理人脸比对设置（门店档案）—— 从 FaceMatch.Manage 拆出
--      FaceMatch.Unwelcome.Hits.View   查看不受欢迎命中（只读）
--      FaceMatch.Unwelcome.Notify      接收不受欢迎命中通知 —— 命中通知的接收人从 Review 改为 Notify
-- 2) 同步已有人脸权限的名称 / 分类 / 说明：分类统一从「系统管理」改为「人脸比对」；FaceMatch.Manage 改名「管理员工人脸登记」，
--    FaceMatch.Unwelcome.Review 改名「复核不受欢迎命中」。与 PermissionSeedData 保持一致。
-- 3) 复制授予，保证上线后没人突然失去能力（角色授予与用户直授都复制，只复制有效行）：
--      FaceMatch.Unwelcome.Review → FaceMatch.Unwelcome.Notify、FaceMatch.Unwelcome.Hits.View（原复核人继续收提醒）
--      FaceMatch.Manage           → FaceMatch.Settings.Manage（原管理人继续能改门店档案）
--      FaceMatch.Traffic.View     → StoreTraffic.View（生产 11-29 核对时 0 个角色持有，多半复制 0 行）
-- 4) StoreTraffic.View 默认授予有效的 StoreManager、店长 角色（与 PermissionSeedData 角色模板一致）。
-- 5) 停用旧码 FaceMatch.Traffic.View：权限定义与其角色授予、用户直授置 IsDeleted = 1（UpdatedBy 记本脚本，便于回退）。
-- 已有同名新权限保持原样；新权限如已停用则中止，由管理员核对后处理。可重复执行。
SET XACT_ABORT ON;
IF DB_NAME() <> N'HBweb'
    THROW 51000, N'目标数据库必须是 HBweb。', 1;
IF OBJECT_ID(N'dbo.HbwebSysPermissions', N'U') IS NULL
    THROW 51000, N'缺少 dbo.HbwebSysPermissions 权限表。', 1;
IF OBJECT_ID(N'dbo.HBwebSysRolePermissions', N'U') IS NULL
    THROW 51000, N'缺少 dbo.HBwebSysRolePermissions 角色权限表。', 1;
IF OBJECT_ID(N'dbo.HBwebSysUserPermissions', N'U') IS NULL
    THROW 51000, N'缺少 dbo.HBwebSysUserPermissions 用户直授权限表。', 1;

DECLARE @Actor nvarchar(100) = N'Migration_20261130_SplitFacePermissions';
DECLARE @RetiredCode nvarchar(100) = N'FaceMatch.Traffic.View';

-- 新权限。
DECLARE @NewPermissions TABLE (
    Code nvarchar(100) NOT NULL PRIMARY KEY,
    Name nvarchar(100) NOT NULL,
    Category nvarchar(100) NOT NULL,
    Description nvarchar(500) NOT NULL
);
INSERT INTO @NewPermissions (Code, Name, Category, Description) VALUES
    (N'StoreTraffic.View', N'查看分店客流统计', N'报表',
     N'Web 页面 /pos-admin/store-traffic 与移动端「分店客流」- 查看所属分店的进店人次、员工、估算访客等计数（只有计数，没有任何照片或生物信息）'),
    (N'FaceMatch.Settings.Manage', N'管理人脸比对设置', N'人脸比对',
     N'Web 页面 /system/face-match「门店档案」与移动端「人脸比对 → 设置」- 维护门店运行模式、各项开关、命中自动确认阈值、允许拍摄对象、时区与合规记录，执行启用前置检查'),
    (N'FaceMatch.Unwelcome.Hits.View', N'查看不受欢迎命中', N'人脸比对',
     N'Web 页面 /system/face-match「命中」与移动端「人脸比对 → 命中」- 只读查看所属分店的命中列表与详情（现场抓拍 + 名单参考照片，不显示姓名与事件细节；敏感生物识别信息，每次看图都会记审计）'),
    (N'FaceMatch.Unwelcome.Notify', N'接收不受欢迎命中通知', N'人脸比对',
     N'移动端推送与通知中心 - 所属分店出现疑似命中时接收提醒并显示红色数字；已包含查看不受欢迎命中');

-- 已有人脸权限的新名称 / 分类 / 说明（与 PermissionSeedData 一致）。
DECLARE @UpdatedPermissions TABLE (
    Code nvarchar(100) NOT NULL PRIMARY KEY,
    Name nvarchar(100) NOT NULL,
    Category nvarchar(100) NOT NULL,
    Description nvarchar(500) NOT NULL
);
INSERT INTO @UpdatedPermissions (Code, Name, Category, Description) VALUES
    (N'FaceCapture.Cameras.Manage', N'管理人脸抓拍摄像机', N'人脸比对',
     N'Web 页面 /system/face-cameras - 新增、编辑、停用人脸抓拍摄像机，重新生成 token，查看最近抓拍记录（仅元数据，不含图片）'),
    (N'FaceCapture.Images.View', N'查看人脸抓拍图片', N'人脸比对',
     N'Web 页面 /system/face-cameras「最近抓拍」- 查看人脸抓拍的人脸图与背景图（敏感生物识别信息，每次查看都会记审计日志；需同时拥有管理人脸抓拍摄像机权限才能进入该页面）'),
    (N'FaceMatch.Manage', N'管理员工人脸登记', N'人脸比对',
     N'Web 页面 /system/face-match - 记录员工同意、登记与撤回员工登记照、查看人脸比对审计（敏感生物识别信息）；门店档案改由「管理人脸比对设置」负责'),
    (N'FaceMatch.Unwelcome.Manage', N'管理不受欢迎人员名单', N'人脸比对',
     N'Web 页面 /system/face-match「不受欢迎人员名单」- 提交、查看、撤回不受欢迎人员名单条目并上传参考照片（敏感生物识别信息）'),
    (N'FaceMatch.Unwelcome.Approve', N'批准不受欢迎人员名单条目', N'人脸比对',
     N'Web 页面 /system/face-match「不受欢迎人员名单」- 批准条目入名单；批准人必须不同于提交人，「其他」类别需要两位不同的批准人'),
    (N'FaceMatch.Unwelcome.Review', N'复核不受欢迎命中', N'人脸比对',
     N'Web 页面 /system/face-match「复核任务」与移动端命中详情 - 并排查看现场抓拍与参考照片，判断是否为同一个人（敏感生物识别信息，每次查看都会记审计）；已包含查看不受欢迎命中');

-- 授予复制：持有 LegacyCode 的有效角色 / 用户，补上 Code。
DECLARE @GrantCopies TABLE (
    LegacyCode nvarchar(100) NOT NULL,
    Code nvarchar(100) NOT NULL,
    PRIMARY KEY (LegacyCode, Code)
);
INSERT INTO @GrantCopies (LegacyCode, Code) VALUES
    (N'FaceMatch.Unwelcome.Review', N'FaceMatch.Unwelcome.Notify'),
    (N'FaceMatch.Unwelcome.Review', N'FaceMatch.Unwelcome.Hits.View'),
    (N'FaceMatch.Manage', N'FaceMatch.Settings.Manage'),
    (N'FaceMatch.Traffic.View', N'StoreTraffic.View');

-- 默认授予 StoreTraffic.View 的角色。
DECLARE @TrafficRoleNames TABLE (RoleName nvarchar(100) NOT NULL PRIMARY KEY);
INSERT INTO @TrafficRoleNames (RoleName) VALUES (N'StoreManager'), (N'店长');

BEGIN TRY
    BEGIN TRANSACTION;

    IF EXISTS (
        SELECT p.Code
        FROM dbo.HbwebSysPermissions p WITH (UPDLOCK, HOLDLOCK)
        INNER JOIN @NewPermissions expected ON expected.Code = p.Code
        GROUP BY p.Code
        HAVING COUNT(*) > 1
    )
        THROW 51000, N'存在重复的人脸比对拆分权限，停止登记。', 1;
    IF EXISTS (
        SELECT 1
        FROM dbo.HbwebSysPermissions p
        INNER JOIN @NewPermissions expected ON expected.Code = p.Code
        WHERE p.IsDeleted = 1
    )
        THROW 51000, N'人脸比对拆分权限已停用，停止自动恢复。', 1;

    -- 1) 登记新权限。
    INSERT INTO dbo.HbwebSysPermissions
        (Id, Code, Name, Category, Description, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy, IsDeleted)
    SELECT CONVERT(nvarchar(36), NEWID()), expected.Code, expected.Name, expected.Category, expected.Description,
           SYSUTCDATETIME(), @Actor, SYSUTCDATETIME(), @Actor, 0
    FROM @NewPermissions expected
    WHERE NOT EXISTS (SELECT 1 FROM dbo.HbwebSysPermissions p WHERE p.Code = expected.Code);
    DECLARE @InsertedPermissions int = @@ROWCOUNT;

    -- 2) 同步已有人脸权限的名称 / 分类 / 说明（只改有效行、只改确有差异的行）。
    UPDATE p
    SET p.Name = expected.Name,
        p.Category = expected.Category,
        p.Description = expected.Description,
        p.UpdatedAt = SYSUTCDATETIME(),
        p.UpdatedBy = @Actor
    FROM dbo.HbwebSysPermissions p
    INNER JOIN @UpdatedPermissions expected ON expected.Code = p.Code
    WHERE p.IsDeleted = 0
      AND (p.Name <> expected.Name OR ISNULL(p.Category, N'') <> expected.Category OR ISNULL(p.Description, N'') <> expected.Description);
    DECLARE @UpdatedPermissionRows int = @@ROWCOUNT;

    -- 3a) 复制角色授予：只复制「有效角色上的有效旧授予」；已存在有效新授予的组合跳过。
    INSERT INTO dbo.HBwebSysRolePermissions
        (Id, RoleGuid, PermissionCode, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy, IsDeleted)
    SELECT CONVERT(nvarchar(36), NEWID()), source.RoleGuid, source.Code,
           SYSUTCDATETIME(), @Actor, SYSUTCDATETIME(), @Actor, 0
    FROM (
        SELECT DISTINCT legacy.RoleGuid, copies.Code
        FROM @GrantCopies copies
        INNER JOIN dbo.HBwebSysRolePermissions legacy
            ON legacy.PermissionCode = copies.LegacyCode AND legacy.IsDeleted = 0
        INNER JOIN dbo.[Role] r
            ON r.RoleGUID = legacy.RoleGuid AND r.IsDeleted = 0 AND r.IsActive = 1
    ) source
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.HBwebSysRolePermissions rp WITH (UPDLOCK, HOLDLOCK)
        WHERE rp.RoleGuid = source.RoleGuid
          AND rp.PermissionCode = source.Code
          AND rp.IsDeleted = 0
    );
    DECLARE @CopiedRoleGrants int = @@ROWCOUNT;

    -- 3b) 复制用户直授：同上，只复制有效行。
    INSERT INTO dbo.HBwebSysUserPermissions
        (Id, UserGuid, PermissionCode, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy, IsDeleted)
    SELECT CONVERT(nvarchar(36), NEWID()), source.UserGuid, source.Code,
           SYSUTCDATETIME(), @Actor, SYSUTCDATETIME(), @Actor, 0
    FROM (
        SELECT DISTINCT legacy.UserGuid, copies.Code
        FROM @GrantCopies copies
        INNER JOIN dbo.HBwebSysUserPermissions legacy
            ON legacy.PermissionCode = copies.LegacyCode AND legacy.IsDeleted = 0
    ) source
    WHERE NOT EXISTS (
        SELECT 1 FROM dbo.HBwebSysUserPermissions up WITH (UPDLOCK, HOLDLOCK)
        WHERE up.UserGuid = source.UserGuid
          AND up.PermissionCode = source.Code
          AND up.IsDeleted = 0
    );
    DECLARE @CopiedUserGrants int = @@ROWCOUNT;

    -- 4) StoreTraffic.View 默认授予有效的 StoreManager、店长。
    INSERT INTO dbo.HBwebSysRolePermissions
        (Id, RoleGuid, PermissionCode, CreatedAt, CreatedBy, UpdatedAt, UpdatedBy, IsDeleted)
    SELECT CONVERT(nvarchar(36), NEWID()), r.RoleGUID, N'StoreTraffic.View',
           SYSUTCDATETIME(), @Actor, SYSUTCDATETIME(), @Actor, 0
    FROM dbo.[Role] r
    INNER JOIN @TrafficRoleNames names ON names.RoleName = r.RoleName
    WHERE r.IsDeleted = 0
      AND r.IsActive = 1
      AND NOT EXISTS (
          SELECT 1 FROM dbo.HBwebSysRolePermissions rp WITH (UPDLOCK, HOLDLOCK)
          WHERE rp.RoleGuid = r.RoleGUID
            AND rp.PermissionCode = N'StoreTraffic.View'
            AND rp.IsDeleted = 0
      );
    DECLARE @TrafficRoleGrants int = @@ROWCOUNT;

    -- 5) 停用旧码（授予已在 3a / 3b 复制到 StoreTraffic.View）。只按精确码定位，UpdatedBy 记本脚本便于回退。
    UPDATE dbo.HBwebSysRolePermissions
    SET IsDeleted = 1, UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @Actor
    WHERE PermissionCode = @RetiredCode AND IsDeleted = 0;
    DECLARE @RetiredRoleGrants int = @@ROWCOUNT;

    UPDATE dbo.HBwebSysUserPermissions
    SET IsDeleted = 1, UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @Actor
    WHERE PermissionCode = @RetiredCode AND IsDeleted = 0;
    DECLARE @RetiredUserGrants int = @@ROWCOUNT;

    UPDATE dbo.HbwebSysPermissions
    SET IsDeleted = 1, UpdatedAt = SYSUTCDATETIME(), UpdatedBy = @Actor
    WHERE Code = @RetiredCode AND IsDeleted = 0;
    DECLARE @RetiredPermissions int = @@ROWCOUNT;

    COMMIT TRANSACTION;

    -- 回读本次涉及的权限与授予，便于核对影响行数。
    SELECT @InsertedPermissions AS InsertedPermissions,
           @UpdatedPermissionRows AS UpdatedPermissionRows,
           @CopiedRoleGrants AS CopiedRoleGrants,
           @CopiedUserGrants AS CopiedUserGrants,
           @TrafficRoleGrants AS TrafficRoleGrants,
           @RetiredRoleGrants AS RetiredRoleGrants,
           @RetiredUserGrants AS RetiredUserGrants,
           @RetiredPermissions AS RetiredPermissions;
    SELECT Id, Code, Name, Category, IsDeleted, UpdatedAt, UpdatedBy
    FROM dbo.HbwebSysPermissions
    WHERE Code IN (SELECT Code FROM @NewPermissions)
       OR Code IN (SELECT Code FROM @UpdatedPermissions)
       OR Code = @RetiredCode
    ORDER BY Category, Code;
    SELECT r.RoleName, rp.PermissionCode, rp.IsDeleted, rp.CreatedBy, rp.UpdatedBy
    FROM dbo.HBwebSysRolePermissions rp
    INNER JOIN dbo.[Role] r ON r.RoleGUID = rp.RoleGuid
    WHERE rp.PermissionCode IN (SELECT Code FROM @NewPermissions)
       OR rp.PermissionCode IN (SELECT LegacyCode FROM @GrantCopies)
    ORDER BY r.RoleName, rp.PermissionCode;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

-- 回退方式（均按 @Actor 精确定位本脚本写入或改动的行，不得按权限码批量删除，以免误删管理员手工配置的同名授予）：
-- 1) 恢复旧码：HbwebSysPermissions / HBwebSysRolePermissions / HBwebSysUserPermissions 中
--    UpdatedBy = N'Migration_20261130_SplitFacePermissions' 且 PermissionCode / Code = N'FaceMatch.Traffic.View' 的行置回 IsDeleted = 0；
-- 2) 新授予：CreatedBy = 本脚本的 HBwebSysRolePermissions / HBwebSysUserPermissions 行置 IsDeleted = 1；
-- 3) 新权限定义：CreatedBy = 本脚本的 HbwebSysPermissions 行置 IsDeleted = 1；
-- 4) 名称 / 分类 / 说明：按 20261013_*.sql、20261014_AddFaceMatchPermissions.sql 中的原文改回（分类原为「系统管理」）。
-- 回退数据后必须同时回退主 API（旧版命中通知仍发给 Review 持有人，客流接口只认旧码）。
