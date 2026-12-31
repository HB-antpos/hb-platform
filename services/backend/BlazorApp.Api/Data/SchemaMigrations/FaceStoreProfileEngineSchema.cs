namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 门店档案的比对引擎列 dbo.FaceStoreProfile.Engine（迁移 20261204.001-face-store-profile-engine，用户 2026-12-04 决定）：
/// 后台门店档案页可以按门店选人脸比对引擎。tinyint NOT NULL，默认 0；0 = 跟随接收服务的配置，1 = 腾讯云，2 = 本地引擎，
/// CHECK 限制为这三个值。只给现有表加一列，不改任何现有数据（已有门店档案行得到默认值 0，行为与迁移前完全一样）。
/// 生产须先显式执行 --schema=migrate 再部署新版主 API（新实体会 SELECT 这一列）。错误号区间 52850–52851。
/// 旧版 API 不认识这一列：INSERT 省略它时取默认值，UPDATE 只写自己认识的列，所以迁移先于部署执行对旧版是无害的。
/// 人脸接收服务读这一列时做了兼容：列还不存在时按 0（跟随配置）处理，所以接收服务先于迁移部署也不会出问题。
/// 回退：回退主 API / 接收服务版本即可，列留着不影响旧版（旧版接收服务不读它，等同全部跟随配置）。
/// </summary>
internal static class FaceStoreProfileEngineSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.FaceStoreProfile', N'U') IS NULL
        THROW 52850, N'Face store profile table is missing; apply the face-match migration first.', 1;

    IF COL_LENGTH(N'dbo.FaceStoreProfile', N'Engine') IS NULL
    BEGIN
        -- 列级约束可以引用正在添加的列；已有行取默认值 0（跟随接收服务的配置）。
        ALTER TABLE [dbo].[FaceStoreProfile] ADD
            [Engine] tinyint NOT NULL
                CONSTRAINT [DF_FaceStoreProfile_Engine] DEFAULT (0)
                CONSTRAINT [CK_FaceStoreProfile_Engine] CHECK ([Engine] IN (0, 1, 2));
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁锁定列的类型与可空性；不兼容结构只能通过显式迁移修复。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.FaceStoreProfile', N'U') IS NULL
    THROW 52850, N'Face store profile table is missing.', 1;

IF NOT EXISTS (
    SELECT 1
    FROM sys.columns c
    JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[object_id] = OBJECT_ID(N'dbo.FaceStoreProfile')
      AND c.[name] = N'Engine'
      AND ty.[name] = N'tinyint'
      AND c.[is_nullable] = 0
)
    THROW 52851, N'Face store profile engine column signature is incompatible.', 1;
""";
}
