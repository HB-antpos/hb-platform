namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 商品陈列图方案里的层板清单（迁移 20261228.001-planogram-decks）：
/// 给 dbo.Planogram 加一列。
/// - DecksJson nvarchar(max) NULL：方案里的层板清单（一段 JSON）；已有方案取 NULL。
/// 只加列，不改任何现有数据；可空列不带默认约束。旧版主 API 不认识新列，INSERT 省略时取 NULL，更新也不会碰它。
/// 生产须先显式执行 --schema=migrate 再部署新版主 API（新版实体会 SELECT 这一列）。
/// 回退 = 回滚主 API 与 Web 即可，这一列可以留着；要删直接 DROP 列（没有默认约束要先拆），并移除迁移账本行。
/// 错误号用掉陈列图那一段（54440–54449）最后剩下的两个：54448 前置表缺失、54449 列缺失或签名不符。
/// 54450 起是员工通知的号段，不能占用；陈列图以后再加迁移要另开号段。
/// </summary>
internal static class PlanogramDecksSchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.Planogram', N'U') IS NULL
        THROW 54448, N'Planogram tables are missing; apply the planogram migration first.', 1;

    -- 幂等：列已存在就跳过，可重复执行。COL_LENGTH 对已存在的 nvarchar(max) 列返回 -1，只有列不存在才是 NULL。
    IF COL_LENGTH(N'dbo.Planogram', N'DecksJson') IS NULL
        ALTER TABLE [dbo].[Planogram] ADD [DecksJson] nvarchar(max) NULL;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：列必须存在且类型 / 长度 / 可空一致。sys.columns.max_length 对 nvarchar(max) 是 -1（不是字节数）。
    // 列被改成定长（比如 nvarchar(4000)）会存不下长一点的层板清单，改成不可空会让旧版主 API（回滚时）不带这一列的 INSERT 整条失败，都要拦下来。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.Planogram', N'U') IS NULL
    THROW 54448, N'Planogram tables are missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DecksJson', N'nvarchar', -1, 1)
    ) expected([column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c ON c.[object_id] = OBJECT_ID(N'dbo.Planogram') AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR c.[max_length] <> expected.[max_length]
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54449, N'Planogram decks column signature is incompatible.', 1;
""";
}
