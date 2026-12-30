/*
  人脸接收服务「影子机」专用只读数据库账号 face_ingest_shadow（阶段 2 悉尼影子试点，docs/plans/2026-12-03-face-match-aws-self-hosted.md）。
  ---------------------------------------------------------------------------------------------
  - 影子机收的是生产抓拍的镜像副本，只用本地引擎判定、不写生产库（FaceMatch__Shadow__Enabled=true）。
    这个账号从权限上再保证一次：即使影子开关被误关，它也写不进任何一张表（写入会因权限不足失败、按退避重试，不会写成功）。
  - 只授影子机运行时要读的最小范围，全部只读：
      dbo.FaceCamera          SELECT（校验摄像机 token、取门店）
      dbo.FaceStoreProfile    SELECT（门店档案：决定这家店做哪些比对）
      dbo.FaceUnwelcomeEntry  SELECT 仅 EntryId、TencentPersonId、StoreScope、ExpiresAtUtc、Status 五列（名单命中时判断条目是否有效）
    参考照片对象键、证据编号、事件类别、申诉说明等列不授。不授任何 INSERT / UPDATE / DELETE；不加入任何数据库角色。
  - 不由任何代码执行：由用户 / DBA 在主 API 迁移建好人脸表之后手工执行一次（见 docs/runbooks/face-ingest.md「本地引擎的部署」）。
  - 密码只经 sqlcmd 变量从环境变量传入、只写进影子机 .env 的 FACE_INGEST_DB_CONNECTION，绝不写进本文件、Git、聊天或工单。
  - 可重复执行：登录 / 用户已存在时跳过创建，授权幂等。最后自检：该用户若有上面以外的任何对象权限或角色，报错中止（52762）。
  - 回退：DROP USER [face_ingest_shadow]（在主库）；DROP LOGIN [face_ingest_shadow]（在 master）。不影响 face_ingest_app。

  用法（在能连主库的机器上，以有 ALTER ANY LOGIN 权限的管理员账号执行）：
    read -rs FACE_INGEST_SHADOW_DB_PASSWORD && export FACE_INGEST_SHADOW_DB_PASSWORD   # 输入新密码（不回显、不进 shell 历史）
    export MAIN_DATABASE=HBweb                                                         # 主库名
    sqlcmd -S <server> -U <admin> -I -b -i services/backend/SqlScripts/face-ingest-shadow-db-login.sql
    unset FACE_INGEST_SHADOW_DB_PASSWORD
  sqlcmd 会把同名环境变量当作脚本变量 $(FACE_INGEST_SHADOW_DB_PASSWORD) / $(MAIN_DATABASE) 使用。
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

USE [master];

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE [name] = N'face_ingest_shadow')
BEGIN
    CREATE LOGIN [face_ingest_shadow]
        WITH PASSWORD = N'$(FACE_INGEST_SHADOW_DB_PASSWORD)',
             DEFAULT_DATABASE = [$(MAIN_DATABASE)],
             CHECK_POLICY = ON,
             CHECK_EXPIRATION = OFF;
    PRINT N'Created login face_ingest_shadow.';
END
ELSE
BEGIN
    PRINT N'Login face_ingest_shadow already exists; password not changed (rotate with ALTER LOGIN when needed).';
END;

USE [$(MAIN_DATABASE)];

IF OBJECT_ID(N'dbo.FaceCamera', N'U') IS NULL
 OR OBJECT_ID(N'dbo.FaceStoreProfile', N'U') IS NULL
 OR OBJECT_ID(N'dbo.FaceUnwelcomeEntry', N'U') IS NULL
    THROW 52760, N'Face tables are missing: run the main API with --schema=migrate first.', 1;

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE [name] = N'face_ingest_shadow')
BEGIN
    CREATE USER [face_ingest_shadow] FOR LOGIN [face_ingest_shadow] WITH DEFAULT_SCHEMA = [dbo];
    PRINT N'Created database user face_ingest_shadow.';
END;

GRANT SELECT ON OBJECT::[dbo].[FaceCamera] TO [face_ingest_shadow];
GRANT SELECT ON OBJECT::[dbo].[FaceStoreProfile] TO [face_ingest_shadow];
GRANT SELECT ([EntryId], [TencentPersonId], [StoreScope], [ExpiresAtUtc], [Status]) ON OBJECT::[dbo].[FaceUnwelcomeEntry] TO [face_ingest_shadow];

-- 自检：除了上面三条 SELECT（含名单表的五列）之外，该用户不能有任何对象权限、也不能属于任何数据库角色。
IF EXISTS (
    SELECT 1
    FROM sys.database_permissions p
    WHERE p.[grantee_principal_id] = DATABASE_PRINCIPAL_ID(N'face_ingest_shadow')
      AND p.[class] = 1
      AND NOT (
            p.[permission_name] = N'SELECT'
        AND p.[state] = 'G'
        AND (
               (p.[major_id] = OBJECT_ID(N'dbo.FaceCamera') AND p.[minor_id] = 0)
            OR (p.[major_id] = OBJECT_ID(N'dbo.FaceStoreProfile') AND p.[minor_id] = 0)
            OR (p.[major_id] = OBJECT_ID(N'dbo.FaceUnwelcomeEntry')
                AND COL_NAME(p.[major_id], p.[minor_id]) IN (N'EntryId', N'TencentPersonId', N'StoreScope', N'ExpiresAtUtc', N'Status'))
        )
      )
)
    THROW 52761, N'face_ingest_shadow has object permissions beyond the read-only set; revoke them before using this login.', 1;

IF EXISTS (
    SELECT 1 FROM sys.database_role_members m
    WHERE m.[member_principal_id] = DATABASE_PRINCIPAL_ID(N'face_ingest_shadow')
)
    THROW 52762, N'face_ingest_shadow is a member of a database role; remove it before using this login.', 1;

-- 核对：应只列出 FaceCamera SELECT、FaceStoreProfile SELECT，以及 FaceUnwelcomeEntry 五列各一行 SELECT。
SELECT OBJECT_NAME(p.[major_id]) AS [object_name],
       COL_NAME(p.[major_id], p.[minor_id]) AS [column_name],
       p.[permission_name],
       p.[state_desc]
FROM sys.database_permissions p
WHERE p.[grantee_principal_id] = DATABASE_PRINCIPAL_ID(N'face_ingest_shadow')
  AND p.[class] = 1
ORDER BY [object_name], [column_name];
