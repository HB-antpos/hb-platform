namespace BlazorApp.Api.Data.SchemaMigrations;

/// <summary>
/// 设备管家「电池与发热监控」第 1 期：原始样本、每日汇总、告警三张表。
/// 只新建三张表，不触碰任何既有表，也不加权限码（第 1 期沿用「设备注册 · 看」）；
/// 回退 = 先回滚主 API 镜像，再 DROP 这三张表并移除迁移账本行。
/// 实体不进 SqlSugarContext 的自动建表清单。索引都是非过滤索引，手工用 sqlcmd 执行无需特殊开关。
/// 生产须显式执行 --schema=migrate，且要先于新版主 API 上线。
/// 错误号区间 54940–54949：54940–54942 样本表、54943–54945 每日汇总表、54946–54948 告警表、54949 集成测试自检。
/// </summary>
internal static class DeviceAgentBatterySchema
{
    internal const string ApplySql = """
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;

BEGIN TRANSACTION;
BEGIN TRY
    IF OBJECT_ID(N'dbo.DeviceAgentBatterySample', N'U') IS NULL
    BEGIN
        -- 一行一个采样点（管家插电 5 分钟、没插电 15 分钟采一次，随心跳补报）。量最大，所以不带审计列；
        -- 主键 (DeviceRowId, Seq) 兼做去重：管家重发同一批样本不会重复入库。按 SampledAtUtc 保留 30 天。
        CREATE TABLE [dbo].[DeviceAgentBatterySample]
        (
            [DeviceRowId] uniqueidentifier NOT NULL,
            [Seq] bigint NOT NULL,
            [SampledAtUtc] datetime2 NOT NULL,
            [ReceivedAtUtc] datetime2 NOT NULL,
            [Level] tinyint NULL,
            [Status] tinyint NULL,
            [Plugged] tinyint NULL,
            [Health] tinyint NULL,
            [ChargingState] tinyint NULL,
            [ThermalStatus] tinyint NULL,
            [TemperatureDeciC] smallint NULL,
            [VoltageMv] smallint NULL,
            CONSTRAINT [PK_DeviceAgentBatterySample] PRIMARY KEY CLUSTERED ([DeviceRowId], [Seq])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentBatterySample')
          AND [name] = N'IX_DeviceAgentBatterySample_Time'
    )
    BEGIN
        -- 实时规则取这台平板最近 4 小时、曲线按时间段取、每日汇总按悉尼日取、清理按时间删，都走这个索引。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentBatterySample_Time]
            ON [dbo].[DeviceAgentBatterySample] ([DeviceRowId], [SampledAtUtc]);
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentBatteryDaily', N'U') IS NULL
    BEGIN
        -- 一台平板一个悉尼日的汇总（每日任务写，同一天重算覆盖）。保留 400 天。
        CREATE TABLE [dbo].[DeviceAgentBatteryDaily]
        (
            [DeviceRowId] uniqueidentifier NOT NULL,
            [StatDate] date NOT NULL,
            [SampleCount] int NOT NULL,
            [PluggedMinutes] int NOT NULL,
            [MinLevel] tinyint NULL,
            [MaxLevel] tinyint NULL,
            [MaxTemperatureDeciC] smallint NULL,
            [AvgTemperatureDeciC] smallint NULL,
            [MinutesAtOrAbove42C] int NOT NULL,
            [MinutesAtOrAbove45C] int NOT NULL,
            [PluggedNotChargingMinutes] int NOT NULL,
            [MaxPluggedDropIn60Min] tinyint NULL,
            [LastHealth] tinyint NULL,
            [LastCycleCount] int NULL,
            [EstimatedCapacityMah] int NULL,
            [MaxThermalStatus] tinyint NULL,
            [ComputedAtUtc] datetime2 NOT NULL,
            CONSTRAINT [PK_DeviceAgentBatteryDaily] PRIMARY KEY CLUSTERED ([DeviceRowId], [StatDate])
        );
    END;

    IF OBJECT_ID(N'dbo.DeviceAgentBatteryAlert', N'U') IS NULL
    BEGIN
        -- 一次电池异常（开 → 持续中更新 LastSeenAtUtc → 结案）。同一台同一类同时只开一条。结案后保留 1 年。
        CREATE TABLE [dbo].[DeviceAgentBatteryAlert]
        (
            [Id] bigint IDENTITY(1,1) NOT NULL,
            [DeviceRowId] uniqueidentifier NOT NULL,
            [DeviceId] nvarchar(40) NOT NULL,
            [StoreCode] nvarchar(40) NOT NULL,
            [AlertType] nvarchar(40) NOT NULL,
            [Severity] tinyint NOT NULL,
            [OpenedAtUtc] datetime2 NOT NULL,
            [LastSeenAtUtc] datetime2 NOT NULL,
            [ClosedAtUtc] datetime2 NULL,
            [Detail] nvarchar(400) NULL,
            [NotifiedAtUtc] datetime2 NULL,
            [CreatedAt] datetime2 NOT NULL,
            [CreatedBy] nvarchar(max) NULL,
            [UpdatedAt] datetime2 NULL,
            [UpdatedBy] nvarchar(max) NULL,
            [IsDeleted] bit NOT NULL CONSTRAINT [DF_DeviceAgentBatteryAlert_IsDeleted] DEFAULT(0),
            CONSTRAINT [PK_DeviceAgentBatteryAlert] PRIMARY KEY CLUSTERED ([Id])
        );
    END;

    IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE [object_id] = OBJECT_ID(N'dbo.DeviceAgentBatteryAlert')
          AND [name] = N'IX_DeviceAgentBatteryAlert_Device'
    )
    BEGIN
        -- 心跳时取这台平板的未结告警、列表一次取所有未结告警、详情取最近 30 天，都走这个索引。
        CREATE NONCLUSTERED INDEX [IX_DeviceAgentBatteryAlert_Device]
            ON [dbo].[DeviceAgentBatteryAlert] ([DeviceRowId], [ClosedAtUtc]);
    END;

    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
""";

    // 只读门禁：三张表各自的列名、类型、长度（nvarchar 按字节计，max 为 -1；0 表示不校验长度）、可空性，主键列与索引。
    internal const string VerifySql = """
IF OBJECT_ID(N'dbo.DeviceAgentBatterySample', N'U') IS NULL
    THROW 54940, N'Device agent battery sample table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentBatterySample', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentBatterySample', N'Seq', N'bigint', 0, 0),
      (N'DeviceAgentBatterySample', N'SampledAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentBatterySample', N'ReceivedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentBatterySample', N'Level', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'Status', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'Plugged', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'Health', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'ChargingState', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'ThermalStatus', N'tinyint', 0, 1),
      (N'DeviceAgentBatterySample', N'TemperatureDeciC', N'smallint', 0, 1),
      (N'DeviceAgentBatterySample', N'VoltageMv', N'smallint', 0, 1)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54941, N'Device agent battery sample column signature is incompatible.', 1;

IF (
    SELECT COUNT(*)
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentBatterySample') AND k.[type] = N'PK'
      AND ((kc.[key_ordinal] = 1 AND c.[name] = N'DeviceRowId') OR (kc.[key_ordinal] = 2 AND c.[name] = N'Seq'))
) <> 2
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    INNER JOIN sys.index_columns ic2
        ON ic2.[object_id] = i.[object_id] AND ic2.[index_id] = i.[index_id] AND ic2.[key_ordinal] = 2
    INNER JOIN sys.columns c2 ON c2.[object_id] = ic2.[object_id] AND c2.[column_id] = ic2.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentBatterySample')
      AND i.[name] = N'IX_DeviceAgentBatterySample_Time'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'SampledAtUtc'
)
    THROW 54942, N'Device agent battery sample key or index signature is incompatible.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentBatteryDaily', N'U') IS NULL
    THROW 54943, N'Device agent battery daily table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentBatteryDaily', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentBatteryDaily', N'StatDate', N'date', 0, 0),
      (N'DeviceAgentBatteryDaily', N'SampleCount', N'int', 0, 0),
      (N'DeviceAgentBatteryDaily', N'PluggedMinutes', N'int', 0, 0),
      (N'DeviceAgentBatteryDaily', N'MinLevel', N'tinyint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'MaxLevel', N'tinyint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'MaxTemperatureDeciC', N'smallint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'AvgTemperatureDeciC', N'smallint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'MinutesAtOrAbove42C', N'int', 0, 0),
      (N'DeviceAgentBatteryDaily', N'MinutesAtOrAbove45C', N'int', 0, 0),
      (N'DeviceAgentBatteryDaily', N'PluggedNotChargingMinutes', N'int', 0, 0),
      (N'DeviceAgentBatteryDaily', N'MaxPluggedDropIn60Min', N'tinyint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'LastHealth', N'tinyint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'LastCycleCount', N'int', 0, 1),
      (N'DeviceAgentBatteryDaily', N'EstimatedCapacityMah', N'int', 0, 1),
      (N'DeviceAgentBatteryDaily', N'MaxThermalStatus', N'tinyint', 0, 1),
      (N'DeviceAgentBatteryDaily', N'ComputedAtUtc', N'datetime2', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54944, N'Device agent battery daily column signature is incompatible.', 1;

IF (
    SELECT COUNT(*)
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id]
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentBatteryDaily') AND k.[type] = N'PK'
      AND ((kc.[key_ordinal] = 1 AND c.[name] = N'DeviceRowId') OR (kc.[key_ordinal] = 2 AND c.[name] = N'StatDate'))
) <> 2
    THROW 54945, N'Device agent battery daily key signature is incompatible.', 1;

IF OBJECT_ID(N'dbo.DeviceAgentBatteryAlert', N'U') IS NULL
    THROW 54946, N'Device agent battery alert table is missing.', 1;

IF EXISTS (
    SELECT 1 FROM (VALUES
      (N'DeviceAgentBatteryAlert', N'Id', N'bigint', 0, 0),
      (N'DeviceAgentBatteryAlert', N'DeviceRowId', N'uniqueidentifier', 0, 0),
      (N'DeviceAgentBatteryAlert', N'DeviceId', N'nvarchar', 80, 0),
      (N'DeviceAgentBatteryAlert', N'StoreCode', N'nvarchar', 80, 0),
      (N'DeviceAgentBatteryAlert', N'AlertType', N'nvarchar', 80, 0),
      (N'DeviceAgentBatteryAlert', N'Severity', N'tinyint', 0, 0),
      (N'DeviceAgentBatteryAlert', N'OpenedAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentBatteryAlert', N'LastSeenAtUtc', N'datetime2', 0, 0),
      (N'DeviceAgentBatteryAlert', N'ClosedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentBatteryAlert', N'Detail', N'nvarchar', 800, 1),
      (N'DeviceAgentBatteryAlert', N'NotifiedAtUtc', N'datetime2', 0, 1),
      (N'DeviceAgentBatteryAlert', N'CreatedAt', N'datetime2', 0, 0),
      (N'DeviceAgentBatteryAlert', N'CreatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentBatteryAlert', N'UpdatedAt', N'datetime2', 0, 1),
      (N'DeviceAgentBatteryAlert', N'UpdatedBy', N'nvarchar', -1, 1),
      (N'DeviceAgentBatteryAlert', N'IsDeleted', N'bit', 0, 0)
    ) expected([table_name], [column_name], [type_name], [max_length], [is_nullable])
    LEFT JOIN sys.columns c
        ON c.[object_id] = OBJECT_ID(N'dbo.' + expected.[table_name]) AND c.[name] = expected.[column_name]
    LEFT JOIN sys.types ty ON ty.[user_type_id] = c.[user_type_id]
    WHERE c.[column_id] IS NULL OR ty.[name] <> expected.[type_name]
       OR (expected.[max_length] <> 0 AND c.[max_length] <> expected.[max_length])
       OR c.[is_nullable] <> expected.[is_nullable]
)
    THROW 54947, N'Device agent battery alert column signature is incompatible.', 1;

IF NOT EXISTS (
    SELECT 1 FROM sys.identity_columns ic
    WHERE ic.[object_id] = OBJECT_ID(N'dbo.DeviceAgentBatteryAlert') AND ic.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.key_constraints k
    INNER JOIN sys.index_columns kc
        ON kc.[object_id] = k.[parent_object_id] AND kc.[index_id] = k.[unique_index_id] AND kc.[key_ordinal] = 1
    INNER JOIN sys.columns c ON c.[object_id] = kc.[object_id] AND c.[column_id] = kc.[column_id]
    WHERE k.[parent_object_id] = OBJECT_ID(N'dbo.DeviceAgentBatteryAlert') AND k.[type] = N'PK' AND c.[name] = N'Id'
)
   OR NOT EXISTS (
    SELECT 1
    FROM sys.indexes i
    INNER JOIN sys.index_columns ic1
        ON ic1.[object_id] = i.[object_id] AND ic1.[index_id] = i.[index_id] AND ic1.[key_ordinal] = 1
    INNER JOIN sys.columns c1 ON c1.[object_id] = ic1.[object_id] AND c1.[column_id] = ic1.[column_id]
    INNER JOIN sys.index_columns ic2
        ON ic2.[object_id] = i.[object_id] AND ic2.[index_id] = i.[index_id] AND ic2.[key_ordinal] = 2
    INNER JOIN sys.columns c2 ON c2.[object_id] = ic2.[object_id] AND c2.[column_id] = ic2.[column_id]
    WHERE i.[object_id] = OBJECT_ID(N'dbo.DeviceAgentBatteryAlert')
      AND i.[name] = N'IX_DeviceAgentBatteryAlert_Device'
      AND c1.[name] = N'DeviceRowId' AND c2.[name] = N'ClosedAtUtc'
)
    THROW 54948, N'Device agent battery alert key or index signature is incompatible.', 1;
""";
}
