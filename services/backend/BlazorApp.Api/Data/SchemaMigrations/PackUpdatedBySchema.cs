namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 扫码打包「最新修改人」（迁移 20261215.001-pack-updated-by）：PackCarton、PackPallet 各加一个可空列 UpdatedByName。
/// 旧箱 / 旧托盘顺带补值：打包服务每次操作只取一次当前时间，箱、箱内商品、操作记录写的是同一个值，
/// 所以只按「时间完全相等」去对，对得上的就是当时的操作人；对不上的（以前删商品、改备注没记人）留空，不猜。
/// 只补 UpdatedByName 为空且建好后改过的行，不动更新时间，也不改任何其它列；可重复执行。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线（新版按整行更新箱 / 托盘，缺列会报错）。
/// 旧版程序不读不写这一列，回滚镜像不受影响；但旧版改过的箱只更新时间，修改人会停在旧值，重新上新版后下一次修改自愈。
/// 回退 = 先回滚主 API 镜像，再 DROP 两列并移除迁移账本行。
/// 错误号 53221 紧接群聊权限码的 53220，只出现在 VerifySql。
/// </summary>
internal static class PackUpdatedBySchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    -- 幂等：列已存在就跳过，可重复执行。
    IF COL_LENGTH(N'dbo.PackCarton', N'UpdatedByName') IS NULL
    BEGIN
        ALTER TABLE [dbo].[PackCarton] ADD [UpdatedByName] nvarchar(100) NULL;
    END;
    IF COL_LENGTH(N'dbo.PackPallet', N'UpdatedByName') IS NULL
    BEGIN
        ALTER TABLE [dbo].[PackPallet] ADD [UpdatedByName] nvarchar(100) NULL;
    END;

    -- 补旧数据放进动态 SQL：同一批里刚 ADD 的列在编译期还不可见。
    -- 箱：先看箱内商品行，再看操作记录，最后看发出人（整托发出时每只箱没有单独的操作记录）。
    EXEC (N'
        UPDATE carton
        SET [UpdatedByName] = source.[Name]
        FROM [dbo].[PackCarton] carton
        CROSS APPLY (
            SELECT TOP (1) candidate.[Name]
            FROM (
                SELECT item.[UpdatedByName] AS [Name], 1 AS [Priority]
                FROM [dbo].[PackCartonItem] item
                WHERE item.[CartonGUID] = carton.[CartonGUID] AND item.[UpdatedAtUtc] = carton.[UpdatedAtUtc]
                UNION ALL
                SELECT evt.[OperatorName], 2
                FROM [dbo].[PackEvent] evt
                WHERE evt.[TargetType] = 1 AND evt.[TargetGUID] = carton.[CartonGUID] AND evt.[CreatedAtUtc] = carton.[UpdatedAtUtc]
                UNION ALL
                SELECT carton.[DispatchedByName], 3
                WHERE carton.[DispatchedAtUtc] = carton.[UpdatedAtUtc]
            ) candidate
            WHERE candidate.[Name] IS NOT NULL AND candidate.[Name] <> N''''
            ORDER BY candidate.[Priority]
        ) source
        WHERE carton.[UpdatedByName] IS NULL AND carton.[UpdatedAtUtc] <> carton.[CreatedAtUtc];

        UPDATE pallet
        SET [UpdatedByName] = source.[Name]
        FROM [dbo].[PackPallet] pallet
        CROSS APPLY (
            SELECT TOP (1) evt.[OperatorName] AS [Name]
            FROM [dbo].[PackEvent] evt
            WHERE evt.[TargetType] = 2 AND evt.[TargetGUID] = pallet.[PalletGUID] AND evt.[CreatedAtUtc] = pallet.[UpdatedAtUtc]
              AND evt.[OperatorName] <> N''''
            ORDER BY evt.[EventGUID]
        ) source
        WHERE pallet.[UpdatedByName] IS NULL AND pallet.[UpdatedAtUtc] <> pallet.[CreatedAtUtc];
    ');

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：两张表的列必须存在、类型 / 长度 / 可空一致；缺失或漂移只能由显式迁移修复。
    // nvarchar 的 sys.columns.max_length 是字节数（100 → 200）。
    internal const string VerifySql = """
IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'PackCarton'),
      (N'PackPallet')
    ) expected([table_name])
    LEFT JOIN sys.tables t ON t.[name] = expected.[table_name] AND SCHEMA_NAME(t.[schema_id]) = N'dbo'
    LEFT JOIN sys.columns c ON c.[object_id] = t.[object_id] AND c.[name] = N'UpdatedByName'
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> N'nvarchar' OR c.[max_length] <> 200 OR c.[is_nullable] <> 1
)
    THROW 53221, N'Pack updated-by column is missing or incompatible.', 1;
""";
}
