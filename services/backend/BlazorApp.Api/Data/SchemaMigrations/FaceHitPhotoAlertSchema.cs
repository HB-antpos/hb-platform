namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 名单比对成功后弹照片提醒（迁移 20261224.001-face-hit-photo-alert，docs/plans/2026-12-24-face-hit-photo-alert.md）：
/// 1. dbo.FaceMatchTask.MergedIntoTaskId char(32) NULL：30 分钟内又拍到同一个人时，并入哪一条命中；
/// 2. dbo.FaceStoreProfile 两个按店开关 HitPhotoPhoneEnabled / HitPhotoPosEnabled：bit NOT NULL，默认 0（关）；
/// 3. 新表 dbo.PosScreenMessageFaceHit：标明哪条收银屏消息是比对提醒，以及对应的命中与相似度。
/// 收银屏消息的五张旧表一列都不加：Hbpos.Api 用原生 SQL 读它们，缺列会让整个轮询报错，缺表则能安静跳过，
/// 所以两个服务谁先部署都不会影响普通的收银屏消息。
/// 只加列和一张空表，不改任何现有数据；旧版主 API / 接收端不认识新列，INSERT 省略时取 NULL 或默认值。
/// 生产须先显式执行 --schema=migrate 再部署新版主 API（新实体会 SELECT 这些列）。
/// 错误号 53280 前置表缺失、53281 列签名不符、53282 新表列签名不符、53283 新表主键不符。
/// </summary>
internal static class FaceHitPhotoAlertSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.FaceMatchTask', N'U') IS NULL OR OBJECT_ID(N'dbo.FaceStoreProfile', N'U') IS NULL
        THROW 53280, N'Face match tables are missing; apply the face-match migration first.', 1;

    IF COL_LENGTH(N'dbo.FaceMatchTask', N'MergedIntoTaskId') IS NULL
        ALTER TABLE [dbo].[FaceMatchTask] ADD [MergedIntoTaskId] char(32) NULL;

    IF COL_LENGTH(N'dbo.FaceStoreProfile', N'HitPhotoPhoneEnabled') IS NULL
        ALTER TABLE [dbo].[FaceStoreProfile] ADD [HitPhotoPhoneEnabled] bit NOT NULL
            CONSTRAINT [DF_FaceStoreProfile_HitPhotoPhoneEnabled] DEFAULT (0);

    IF COL_LENGTH(N'dbo.FaceStoreProfile', N'HitPhotoPosEnabled') IS NULL
        ALTER TABLE [dbo].[FaceStoreProfile] ADD [HitPhotoPosEnabled] bit NOT NULL
            CONSTRAINT [DF_FaceStoreProfile_HitPhotoPosEnabled] DEFAULT (0);

    IF OBJECT_ID(N'dbo.PosScreenMessageFaceHit', N'U') IS NULL
        CREATE TABLE [dbo].[PosScreenMessageFaceHit]
        (
            [MessageId] nvarchar(36) NOT NULL,
            [TaskId] char(32) NOT NULL,
            [ScorePercent] int NOT NULL,
            [CapturedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_PosScreenMessageFaceHit] PRIMARY KEY CLUSTERED ([MessageId])
        );

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // sys.columns.max_length 对 nvarchar 是字节数：nvarchar(36)=72。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.FaceMatchTask', N'U') IS NULL OR OBJECT_ID(N'dbo.FaceStoreProfile', N'U') IS NULL
    THROW 53280, N'Face match tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'dbo.FaceMatchTask', N'MergedIntoTaskId', N'char', 32, 1),
      (N'dbo.FaceStoreProfile', N'HitPhotoPhoneEnabled', N'bit', 1, 0),
      (N'dbo.FaceStoreProfile', N'HitPhotoPosEnabled', N'bit', 1, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53281, N'Face hit photo alert column signature is incompatible.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'MessageId', N'nvarchar', 72, 0),
      (N'TaskId', N'char', 32, 0),
      (N'ScorePercent', N'int', 4, 0),
      (N'CapturedAtUtc', N'datetime2', 8, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.PosScreenMessageFaceHit') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 53282, N'Pos screen message face hit table is missing or incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.key_constraints k
    JOIN sys.index_columns ic ON ic.[object_id] = k.[parent_object_id] AND ic.[index_id] = k.[unique_index_id]
    JOIN sys.columns c ON c.[object_id] = ic.[object_id] AND c.[column_id] = ic.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.PosScreenMessageFaceHit') AND k.[type] = N'PK'
    GROUP BY k.[object_id]
    HAVING COUNT(*) = 1 AND MAX(c.[name]) = N'MessageId'
)
    THROW 53283, N'Pos screen message face hit primary key is missing or incompatible.', 1;
""";
}
