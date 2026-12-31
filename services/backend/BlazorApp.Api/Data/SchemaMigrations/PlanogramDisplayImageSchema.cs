namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 商品陈列图的图片设置（迁移 20261225.001-planogram-display-image，方案 docs/plans/2026-12-25-planogram-display-batch1-plan.md 第 4.1 节）：
/// 给 dbo.ProductDisplaySpec 加三列。
/// - DisplayImageUrl nvarchar(500) NULL：陈列专用图地址，空 = 用商品原图；
/// - ImageCropJson nvarchar(2000) NULL：裁剪框（照着哪张图画的、那张图的修改时间、像素宽高、相对坐标、旋转角度），或需换图的原因；
/// - ImageStatus tinyint NOT NULL 默认 0：0 待校对 / 1 已确认 / 2 需换图。
/// 只加列，不改任何现有数据；旧版主 API 不认识新列，INSERT 省略时取 NULL 或默认值，更新也不会碰它们。
/// 生产须先显式执行 --schema=migrate 再部署新版主 API（新实体会 SELECT 这三列）。
/// 回退 = 回滚主 API 与 Web 即可，三列可以留着；要删须先 DROP 默认约束再 DROP 列，并移除迁移账本行。
/// 错误号接着陈列图那一段（54440–54449）：54445 前置表缺失、54446 列签名不符、54447 缺默认值。
/// </summary>
internal static class PlanogramDisplayImageSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.ProductDisplaySpec', N'U') IS NULL
        THROW 54445, N'Planogram tables are missing; apply the planogram migration first.', 1;

    -- 幂等：列已存在就跳过，可重复执行。
    IF COL_LENGTH(N'dbo.ProductDisplaySpec', N'DisplayImageUrl') IS NULL
        ALTER TABLE [dbo].[ProductDisplaySpec] ADD [DisplayImageUrl] nvarchar(500) NULL;

    IF COL_LENGTH(N'dbo.ProductDisplaySpec', N'ImageCropJson') IS NULL
        ALTER TABLE [dbo].[ProductDisplaySpec] ADD [ImageCropJson] nvarchar(2000) NULL;

    IF COL_LENGTH(N'dbo.ProductDisplaySpec', N'ImageStatus') IS NULL
        ALTER TABLE [dbo].[ProductDisplaySpec] ADD [ImageStatus] tinyint NOT NULL
            CONSTRAINT [DF_ProductDisplaySpec_ImageStatus] DEFAULT (0);

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列必须存在且类型 / 长度 / 可空一致。sys.columns.max_length 对 nvarchar 是字节数：500 → 1000、2000 → 4000。
    // ImageStatus 还必须带默认值：旧版主 API（回滚时）INSERT 不带这一列，没有默认值会整条失败。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.ProductDisplaySpec', N'U') IS NULL
    THROW 54445, N'Planogram tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DisplayImageUrl', N'nvarchar', 1000, 1),
      (N'ImageCropJson', N'nvarchar', 4000, 1),
      (N'ImageStatus', N'tinyint', 1, 0)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.ProductDisplaySpec') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54446, N'Planogram display image column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.columns c
    WHERE c.[object_id] = OBJECT_ID(N'dbo.ProductDisplaySpec') AND c.[name] = N'ImageStatus' AND c.[default_object_id] <> 0
)
    THROW 54447, N'Planogram display image status default is missing.', 1;
""";
}
