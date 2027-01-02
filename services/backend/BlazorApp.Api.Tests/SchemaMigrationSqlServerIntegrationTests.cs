using BlazorApp.Api.Data;
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.HelpFaq;
using MyobModels = BlazorApp.Api.Models.Myob;
using MyobSvc = BlazorApp.Api.Services.Myob;
using BlazorApp.Api.Services.StoreReceiptProfiles;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using System.Diagnostics;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 显式迁移的真实 SQL Server 回归测试。
///
/// 只接受专用测试连接，且每个用例均创建 GUID 命名的两个隔离数据库；绝不读取
/// appsettings 或现有 HBWeb 数据库连接。默认环境未配置时在发现阶段跳过。
/// </summary>
public sealed class SchemaMigrationSqlServerFactAttribute : FactAttribute
{
    private const string ConnectionEnvironmentVariable =
        "HBWEB_SCHEMA_SQLSERVER_TEST_CONNECTION";

    public SchemaMigrationSqlServerFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(ConnectionEnvironmentVariable)))
        {
            Skip = $"未配置 {ConnectionEnvironmentVariable}，跳过完全隔离的 HBWeb schema SQL Server 集成测试。";
        }
    }
}

[CollectionDefinition(nameof(SchemaMigrationSqlServerCollection), DisableParallelization = true)]
public sealed class SchemaMigrationSqlServerCollection { }

[Collection(nameof(SchemaMigrationSqlServerCollection))]
[Trait("Category", "SQL")]
public sealed class SchemaMigrationSqlServerIntegrationTests
{
    private const string ConnectionEnvironmentVariable =
        "HBWEB_SCHEMA_SQLSERVER_TEST_CONNECTION";

    [SchemaMigrationSqlServerFact]
    public async Task 定价曲线新增列_保留旧数据且可重复执行并识别签名漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "CREATE TABLE dbo.PricingStrategyDetail (Id int NOT NULL); INSERT dbo.PricingStrategyDetail VALUES (1);");
        await ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
IF (SELECT COUNT(*) FROM dbo.PricingStrategyDetail WHERE Id = 1 AND StartRetailPrice IS NULL AND EndRetailPrice IS NULL AND CurveBend IS NULL) <> 1
    THROW 51712, 'Existing row was changed.', 1;
ALTER TABLE dbo.PricingStrategyDetail ALTER COLUMN CurveBend decimal(18,5) NULL;
""");
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.VerifySql));
        Assert.Equal(51711, mismatch.Number);
        var repeated = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.ApplySql));
        Assert.Equal(51711, repeated.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 定价曲线已有错误列_迁移在新增其他列之前拒绝()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "CREATE TABLE dbo.PricingStrategyDetail (Id int NOT NULL, CurveBend int NULL);");
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, PricingCurveSchema.ApplySql));
        Assert.Equal(51711, mismatch.Number);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
IF COL_LENGTH(N'dbo.PricingStrategyDetail', N'StartRetailPrice') IS NOT NULL
    OR COL_LENGTH(N'dbo.PricingStrategyDetail', N'EndRetailPrice') IS NOT NULL
    THROW 51712, 'Preflight allowed a partial migration.', 1;
""");
    }

    [SchemaMigrationSqlServerFact]
    public async Task 空隔离库_迁移检查并重复迁移_两个账本均保持正确()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();

        var emptyDatabaseCheck = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(emptyDatabaseCheck.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, emptyDatabaseCheck.ExitCode);

        var migrated = await coordinator.MigrateAsync(CancellationToken.None);
        Assert.True(migrated.Success, migrated.DiagnosticCode);
        Assert.Equal(SchemaExitCodes.Success, migrated.ExitCode);

        var checkedResult = await coordinator.CheckAsync(CancellationToken.None);
        Assert.True(checkedResult.Success);
        Assert.Equal(SchemaExitCodes.Success, checkedResult.ExitCode);

        var repeatedMigration = await coordinator.MigrateAsync(CancellationToken.None);
        Assert.True(repeatedMigration.Success);
        Assert.Equal(SchemaExitCodes.Success, repeatedMigration.ExitCode);

        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.MainMigrationId
        );
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.BrowserExtensionSessionGrantMigrationId
        );
        await AssertHistoryTableAsync(
            databases.PosmConnectionString,
            SqlServerSchemaMigrationRuntime.PosmHistoryTable,
            SchemaMigrationCoordinator.PosmMigrationId
        );
        // 班中定位批量上传的两列与过滤唯一索引：全新库经真实基线 + 独立版本步骤登记账本，且启动门禁签名通过。
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.AttendanceLocationSampleBatchMigrationId
        );
        // iPad OTA 覆盖层新表：全新库经显式迁移建表并登记账本。
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.PosIpadOtaAssignmentMigrationId
        );
        // 工资表公假 / 带薪假现金金额手填新表：全新库经显式迁移建表并登记账本。
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.AttendancePayCashOverrideMigrationId
        );
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.AttendanceOvertimeThresholdMigrationId
        );
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.AttendanceNoShowApprovalMigrationId
        );
    }

    [SchemaMigrationSqlServerFact]
    public async Task 主库未启用SnapshotIsolation_迁移退出22且不登记Baseline()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync(
            enableMainSnapshotIsolation: false
        );

        var result = await databases.CreateCoordinator().MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.DatabaseFailure, result.ExitCode);
        Assert.False(
            await TableExistsAsync(
                databases.MainConnectionString,
                SqlServerSchemaMigrationRuntime.MainHistoryTable
            )
        );
        Assert.False(
            await TableExistsAsync(
                databases.MainConnectionString,
                "WarehouseProductChangeHistory"
            )
        );
    }

    [SchemaMigrationSqlServerFact]
    public async Task 已登记Baseline后_生产Runtime仍可执行并登记后续版本步骤()
    {
        const string appendedMigrationId = "20260828.002-main-versioned-step-contract";
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        Assert.True((await databases.CreateCoordinator().MigrateAsync(CancellationToken.None)).Success);

        var coordinator = new SchemaMigrationCoordinator(
            databases.CreateRuntime(),
            NullLogger<SchemaMigrationCoordinator>.Instance,
            [
                SchemaMigrationCoordinator.MainMigrationSteps[0],
                new SchemaMigrationStep(
                    appendedMigrationId,
                    static (runtime, cancellationToken) =>
                        runtime.ApplyMainBaselineAsync(cancellationToken)
                ),
            ],
            SchemaMigrationCoordinator.PosmMigrationSteps
        );

        var appended = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.True(appended.Success);
        Assert.True(
            await IsMigrationAppliedAsync(
                databases.MainConnectionString,
                SqlServerSchemaMigrationRuntime.MainHistoryTable,
                appendedMigrationId
            )
        );
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 旧POSM账本缺少Linkly步骤_迁移只补齐多终端结构并登记新版本()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            $"""
            DELETE FROM [dbo].[{SqlServerSchemaMigrationRuntime.PosmHistoryTable}]
            WHERE [MigrationId] = N'{SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId}';

            DROP TABLE [dbo].[POSM_LinklyCloudDeviceSelection];
            DROP TABLE [dbo].[POSM_LinklyCloudConfigurationMode];
            DROP TABLE [dbo].[POSM_LinklyCloudTerminal];
            DROP INDEX [UX_POSM_LinklyCloudBackendSession_ActiveCloudTerminal]
                ON [dbo].[POSM_LinklyCloudBackendSession];
            DROP INDEX [IX_POSM_LinklyCloudBackendSession_TerminalRecovery]
                ON [dbo].[POSM_LinklyCloudBackendSession];
            ALTER TABLE [dbo].[POSM_LinklyCloudBackendSession]
                DROP COLUMN [TerminalId];
            """
        );

        var missing = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(missing.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, missing.ExitCode);
        Assert.Equal(SchemaDiagnosticCodes.PosmMigrationMissing, missing.DiagnosticCode);

        var migrated = await coordinator.MigrateAsync(CancellationToken.None);

        Assert.True(migrated.Success, migrated.DiagnosticCode);
        Assert.True(
            await IsMigrationAppliedAsync(
                databases.PosmConnectionString,
                SqlServerSchemaMigrationRuntime.PosmHistoryTable,
                SchemaMigrationCoordinator.LinklyMultiTerminalMigrationId
            )
        );
        Assert.True(
            await TableExistsAsync(databases.PosmConnectionString, "POSM_LinklyCloudTerminal")
        );
        Assert.True(
            await TableExistsAsync(
                databases.PosmConnectionString,
                "POSM_LinklyCloudDeviceSelection"
            )
        );
        Assert.True(
            await TableExistsAsync(
                databases.PosmConnectionString,
                "POSM_LinklyCloudConfigurationMode"
            )
        );
        Assert.True(
            await ColumnExistsAsync(
                databases.PosmConnectionString,
                "POSM_LinklyCloudBackendSession",
                "TerminalId"
            )
        );
        Assert.True(
            await IndexExistsAsync(
                databases.PosmConnectionString,
                "POSM_LinklyCloudBackendSession",
                "UX_POSM_LinklyCloudBackendSession_ActiveCloudTerminal"
            )
        );
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);
    }

    [SchemaMigrationSqlServerFact]
    public async Task Linkly同名错误Check或Cascade外键_检查返回稳定不兼容诊断()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            """
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                DROP CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode] WITH CHECK
                ADD CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode]
                CHECK ([Mode] IN (N'Legacy'));
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                CHECK CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];
            """
        );

        var wrongCheck = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(wrongCheck.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, wrongCheck.ExitCode);
        Assert.Equal(
            SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible,
            wrongCheck.DiagnosticCode
        );

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            """
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                DROP CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode] WITH CHECK
                ADD CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode]
                CHECK ([Mode] IN (N'Legacy', N'Draft', N'Active') OR N'Active' = N'Active');
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                CHECK CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];
            """
        );

        var tautologicalCheck = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(tautologicalCheck.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, tautologicalCheck.ExitCode);
        Assert.Equal(
            SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible,
            tautologicalCheck.DiagnosticCode
        );

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            """
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                DROP CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode] WITH CHECK
                ADD CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode]
                CHECK ([Mode] IN (N'Legacy', N'Draft', N'Active'));
            ALTER TABLE [dbo].[POSM_LinklyCloudConfigurationMode]
                CHECK CONSTRAINT [CK_POSM_LinklyCloudConfigurationMode_Mode];

            ALTER TABLE [dbo].[POSM_LinklyCloudDeviceSelection]
                DROP CONSTRAINT [FK_POSM_LinklyCloudDeviceSelection_Terminal];
            ALTER TABLE [dbo].[POSM_LinklyCloudDeviceSelection] WITH CHECK
                ADD CONSTRAINT [FK_POSM_LinklyCloudDeviceSelection_Terminal]
                FOREIGN KEY ([TerminalId])
                REFERENCES [dbo].[POSM_LinklyCloudTerminal]([TerminalId])
                ON DELETE CASCADE;
            ALTER TABLE [dbo].[POSM_LinklyCloudDeviceSelection]
                CHECK CONSTRAINT [FK_POSM_LinklyCloudDeviceSelection_Terminal];
            """
        );

        var cascadeForeignKey = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(cascadeForeignKey.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, cascadeForeignKey.ExitCode);
        Assert.Equal(
            SchemaDiagnosticCodes.LinklyMultiTerminalIncompatible,
            cascadeForeignKey.DiagnosticCode
        );
    }

    [SchemaMigrationSqlServerFact]
    public async Task 真实API进程_显式命令不监听且普通启动通过门禁后才监听()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        Assert.True((await databases.CreateCoordinator().MigrateAsync(CancellationToken.None)).Success);

        foreach (var argument in new[] { "--schema=check", "--schema=migrate" })
        {
            var explicitResult = await RunApiToExitAsync(databases, [argument]);
            Assert.Equal(SchemaExitCodes.Success, explicitResult.ExitCode);
            Assert.DoesNotContain(
                "Now listening on:",
                explicitResult.CombinedOutput,
                StringComparison.Ordinal
            );
        }

        var serverOutput = await RunApiUntilListeningAsync(databases);
        Assert.Contains("Now listening on:", serverOutput, StringComparison.Ordinal);
    }

    [SchemaMigrationSqlServerFact]
    public async Task POSM激活表不兼容_主库账本保留且修复后只续跑POSM()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "CREATE TABLE [dbo].[POSM_DeviceActivationGrant] ([GrantId] int NOT NULL);"
        );

        var first = await databases.CreateCoordinator().MigrateAsync(CancellationToken.None);

        Assert.False(first.Success);
        Assert.Equal(SchemaExitCodes.DatabaseFailure, first.ExitCode);
        Assert.True(
            await IsMigrationAppliedAsync(
                databases.MainConnectionString,
                SqlServerSchemaMigrationRuntime.MainHistoryTable,
                SchemaMigrationCoordinator.MainMigrationId
            )
        );
        Assert.False(
            await IsMigrationAppliedAsync(
                databases.PosmConnectionString,
                SqlServerSchemaMigrationRuntime.PosmHistoryTable,
                SchemaMigrationCoordinator.PosmMigrationId
            )
        );

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "DROP TABLE [dbo].[POSM_DeviceActivationGrant];"
        );

        var rerun = await databases.CreateCoordinator().MigrateAsync(CancellationToken.None);
        Assert.True(rerun.Success);
        Assert.Equal(SchemaExitCodes.Success, rerun.ExitCode);
        Assert.True(
            await IsMigrationAppliedAsync(
                databases.PosmConnectionString,
                SqlServerSchemaMigrationRuntime.PosmHistoryTable,
                SchemaMigrationCoordinator.PosmMigrationId
            )
        );
    }

    [SchemaMigrationSqlServerFact]
    public async Task POSM激活表主键为Nonclustered_严格门禁失败且不得登记Baseline()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        Assert.True((await databases.CreateCoordinator().MigrateAsync(CancellationToken.None)).Success);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            $"""
            DELETE FROM [dbo].[{SqlServerSchemaMigrationRuntime.PosmHistoryTable}]
            WHERE [MigrationId] = N'{SchemaMigrationCoordinator.PosmMigrationId}';

            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                DROP CONSTRAINT [PK_POSM_DeviceActivationGrant];
            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                ADD CONSTRAINT [PK_POSM_DeviceActivationGrant]
                PRIMARY KEY NONCLUSTERED ([GrantId]);
            """
        );

        var result = await databases.CreateCoordinator().MigrateAsync(CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, result.ExitCode);
        Assert.False(
            await IsMigrationAppliedAsync(
                databases.PosmConnectionString,
                SqlServerSchemaMigrationRuntime.PosmHistoryTable,
                SchemaMigrationCoordinator.PosmMigrationId
            )
        );
    }

    [SchemaMigrationSqlServerFact]
    public async Task 同库并发迁移锁_第二个Session立即不可用()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var lockResource = $"HBWeb:SchemaMigration:Integration:{Guid.NewGuid():N}";

        await using var first = await SqlServerSchemaMigrationLock.AcquireAsync(
            databases.MainConnectionString,
            lockResource,
            commandTimeoutSeconds: 30,
            CancellationToken.None
        );

        var exception = await Assert.ThrowsAsync<SchemaMigrationLockUnavailableException>(
            () =>
                SqlServerSchemaMigrationLock.AcquireAsync(
                    databases.MainConnectionString,
                    lockResource,
                    commandTimeoutSeconds: 30,
                    CancellationToken.None
                )
        );

        Assert.True(exception.ResultCode < 0);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 旧迁移器吞掉SQL异常_严格baseline仍失败且不输出原始细节()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var database = databases.CreateMainContext().Db;
        using var capturedOutput = new StringWriter();
        var previousOut = Console.Out;
        const string SensitiveMarker = "SENSITIVE_SCHEMA_SQL_DETAIL";
        Console.SetOut(capturedOutput);

        try
        {
            var exception = await Assert.ThrowsAsync<SchemaBaselineSqlFailureException>(
                () =>
                    SqlServerSchemaMigrationRuntime.RunStrictBaselineAsync(
                        database,
                        () =>
                        {
                            try
                            {
                                database.Ado.ExecuteCommand(
                                    "SELECT 1 FROM [dbo].[__HBWebMissingSchemaObject];"
                                );
                            }
                            catch
                            {
                                // 模拟旧迁移器捕获异常后继续执行的历史行为。
                            }

                            Console.WriteLine(SensitiveMarker);
                            return Task.CompletedTask;
                        },
                        CancellationToken.None,
                        "strict-baseline-test"
                    )
            );
            Assert.Equal("strict-baseline-test", exception.StepId);
        }
        finally
        {
            Console.SetOut(previousOut);
        }

        Assert.DoesNotContain(SensitiveMarker, capturedOutput.ToString(), StringComparison.Ordinal);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 已迁移库_激活码索引或CHECK漂移_检查返回20且恢复后就绪()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();
        var migrated = await coordinator.MigrateAsync(CancellationToken.None);
        Assert.True(migrated.Success);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "ALTER INDEX [UX_POSM_DeviceActivationGrant_SecretHash] ON [dbo].[POSM_DeviceActivationGrant] DISABLE;"
        );
        var disabledIndex = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(disabledIndex.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, disabledIndex.ExitCode);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "ALTER INDEX [UX_POSM_DeviceActivationGrant_SecretHash] ON [dbo].[POSM_DeviceActivationGrant] REBUILD;"
        );
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "ALTER TABLE [dbo].[POSM_DeviceActivationGrant] NOCHECK CONSTRAINT [CK_POSM_DeviceActivationGrant_Expiry];"
        );
        var untrustedCheck = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(untrustedCheck.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, untrustedCheck.ExitCode);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "ALTER TABLE [dbo].[POSM_DeviceActivationGrant] WITH CHECK CHECK CONSTRAINT [CK_POSM_DeviceActivationGrant_Expiry];"
        );
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 已迁移库_主键名称或Clustered类型漂移_门禁返回20且恢复后Ready()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);

        // 主键名称也属于安全签名，避免误把其他主键当成受管结构。
        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "EXEC sys.sp_rename N'dbo.PK_POSM_DeviceActivationGrant', N'PK_POSM_DeviceActivationGrant_Renamed', N'OBJECT';"
        );

        var checkedResult = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(checkedResult.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, checkedResult.ExitCode);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            "EXEC sys.sp_rename N'dbo.PK_POSM_DeviceActivationGrant_Renamed', N'PK_POSM_DeviceActivationGrant', N'OBJECT';"
        );

        var restoredResult = await coordinator.CheckAsync(CancellationToken.None);
        Assert.True(restoredResult.Success);
        Assert.Equal(SchemaExitCodes.Success, restoredResult.ExitCode);

        // 同名、同列但改为 NONCLUSTERED 仍属于物理结构漂移，不能被只读门禁接受。
        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            """
            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                DROP CONSTRAINT [PK_POSM_DeviceActivationGrant];
            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                ADD CONSTRAINT [PK_POSM_DeviceActivationGrant]
                PRIMARY KEY NONCLUSTERED ([GrantId] ASC);
            """
        );

        var nonClusteredResult = await coordinator.CheckAsync(CancellationToken.None);
        Assert.False(nonClusteredResult.Success);
        Assert.Equal(SchemaExitCodes.SchemaNotReady, nonClusteredResult.ExitCode);

        await ExecuteNonQueryAsync(
            databases.PosmConnectionString,
            """
            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                DROP CONSTRAINT [PK_POSM_DeviceActivationGrant];
            ALTER TABLE [dbo].[POSM_DeviceActivationGrant]
                ADD CONSTRAINT [PK_POSM_DeviceActivationGrant]
                PRIMARY KEY CLUSTERED ([GrantId] ASC);
            """
        );
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);
    }

    private static async Task AssertHistoryTableAsync(
        string connectionString,
        string tableName,
        string migrationId
    )
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = $"""
            SELECT [MigrationId], [AppliedAtUtc], [ApplicationVersion]
            FROM [dbo].[{tableName}]
            WHERE [MigrationId] = @MigrationId;
            """;
        command.Parameters.AddWithValue("@MigrationId", migrationId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync(), $"账本 {tableName} 缺少 migration {migrationId}。");
        Assert.Equal(migrationId, reader.GetString(0));
        Assert.NotEqual(default, reader.GetDateTime(1));
        Assert.InRange(reader.GetString(2).Length, 1, 64);

        await reader.CloseAsync();
        command.Parameters.Clear();
        command.CommandText = $"""
            SELECT [name], TYPE_NAME([system_type_id]), [max_length], [is_nullable]
            FROM sys.columns
            WHERE [object_id] = OBJECT_ID(N'[dbo].[{tableName}]', N'U');
            """;
        await using var shapeReader = await command.ExecuteReaderAsync();
        var columns = new Dictionary<string, (string TypeName, short Length, bool Nullable)>(
            StringComparer.Ordinal
        );
        while (await shapeReader.ReadAsync())
        {
            columns.Add(
                shapeReader.GetString(0),
                (shapeReader.GetString(1), shapeReader.GetInt16(2), shapeReader.GetBoolean(3))
            );
        }

        Assert.Equal(
            new Dictionary<string, (string TypeName, short Length, bool Nullable)>(
                StringComparer.Ordinal
            )
            {
                ["MigrationId"] = ("nvarchar", 320, false),
                ["AppliedAtUtc"] = ("datetime2", 8, false),
                ["ApplicationVersion"] = ("nvarchar", 128, false),
            },
            columns
        );
    }

    private static async Task<bool> IsMigrationAppliedAsync(
        string connectionString,
        string tableName,
        string migrationId
    )
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = $"""
            SELECT CAST(CASE WHEN EXISTS (
                SELECT 1 FROM [dbo].[{tableName}] WHERE [MigrationId] = @MigrationId
            ) THEN 1 ELSE 0 END AS bit);
            """;
        command.Parameters.AddWithValue("@MigrationId", migrationId);
        return Convert.ToBoolean(await command.ExecuteScalarAsync());
    }

    private static async Task<bool> TableExistsAsync(string connectionString, string tableName)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            "SELECT CAST(CASE WHEN EXISTS (SELECT 1 FROM sys.tables WHERE [schema_id] = SCHEMA_ID(N'dbo') AND [name] = @TableName) THEN 1 ELSE 0 END AS bit);";
        command.Parameters.AddWithValue("@TableName", tableName);
        return Convert.ToBoolean(await command.ExecuteScalarAsync());
    }

    private static async Task<bool> ColumnExistsAsync(
        string connectionString,
        string tableName,
        string columnName
    )
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT CAST(CASE WHEN EXISTS (
                SELECT 1
                FROM sys.columns
                WHERE [object_id] = OBJECT_ID(N'[dbo].[' + @TableName + N']', N'U')
                  AND [name] = @ColumnName
            ) THEN 1 ELSE 0 END AS bit);
            """;
        command.Parameters.AddWithValue("@TableName", tableName);
        command.Parameters.AddWithValue("@ColumnName", columnName);
        return Convert.ToBoolean(await command.ExecuteScalarAsync());
    }

    private static async Task<bool> IndexExistsAsync(
        string connectionString,
        string tableName,
        string indexName
    )
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT CAST(CASE WHEN EXISTS (
                SELECT 1
                FROM sys.indexes AS i
                JOIN sys.tables AS t ON t.[object_id] = i.[object_id]
                WHERE t.[schema_id] = SCHEMA_ID(N'dbo')
                  AND t.[name] = @TableName
                  AND i.[name] = @IndexName
            ) THEN 1 ELSE 0 END AS bit);
            """;
        command.Parameters.AddWithValue("@TableName", tableName);
        command.Parameters.AddWithValue("@IndexName", indexName);
        return Convert.ToBoolean(await command.ExecuteScalarAsync());
    }

    private static async Task<int> ScalarIntAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection) { CommandTimeout = 300 };
        return Convert.ToInt32(await command.ExecuteScalarAsync());
    }

    private static async Task ExecuteNonQueryAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection) { CommandTimeout = 300 };
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<ProcessResult> RunApiToExitAsync(
        IsolatedSchemaDatabases databases,
        IReadOnlyList<string> arguments
    )
    {
        var temporaryRoot = CreateProcessTemporaryRoot();
        try
        {
            using var process = CreateApiProcess(databases, arguments, temporaryRoot);
            Assert.True(process.Start());
            var standardOutput = process.StandardOutput.ReadToEndAsync();
            var standardError = process.StandardError.ReadToEndAsync();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(120));
            try
            {
                await process.WaitForExitAsync(timeout.Token);
            }
            catch (OperationCanceledException)
            {
                if (!process.HasExited)
                {
                    process.Kill(entireProcessTree: true);
                    await process.WaitForExitAsync();
                }

                throw new TimeoutException("API schema SQL 进程未在 120 秒内退出。");
            }
            return new ProcessResult(
                process.ExitCode,
                $"{await standardOutput}\n{await standardError}"
            );
        }
        finally
        {
            Directory.Delete(temporaryRoot, recursive: true);
        }
    }

    [SchemaMigrationSqlServerFact]
    public async Task 移动OTA并行目标列_保留旧策略行且可重复执行()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            CREATE TABLE dbo.MobileOtaPolicy (
                Id uniqueidentifier NOT NULL,
                Environment nvarchar(32) NOT NULL,
                Platform nvarchar(32) NOT NULL,
                PolicyVersion int NOT NULL,
                TargetRuntimeVersion nvarchar(64) NULL
            );
            INSERT dbo.MobileOtaPolicy (Id, Environment, Platform, PolicyVersion, TargetRuntimeVersion)
            VALUES ('11111111-1111-1111-1111-111111111111', N'production', N'Android', 29, N'1.0.5');
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            MobileOtaRuntimeTargetsSchema.ApplySql
        );
        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            MobileOtaRuntimeTargetsSchema.VerifySql
        );
        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            MobileOtaRuntimeTargetsSchema.ApplySql
        );

        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.MobileOtaPolicy
                WHERE Id = '11111111-1111-1111-1111-111111111111'
                  AND Environment = N'production'
                  AND Platform = N'Android'
                  AND PolicyVersion = 29
                  AND TargetRuntimeVersion = N'1.0.5'
                  AND AdditionalTargetsJson IS NULL) <> 1
                THROW 51913, 'Existing MobileOtaPolicy row was changed.', 1;
            IF (SELECT COUNT(*) FROM sys.columns
                WHERE object_id = OBJECT_ID(N'dbo.MobileOtaPolicy')
                  AND name = N'AdditionalTargetsJson'
                  AND system_type_id = TYPE_ID(N'nvarchar')
                  AND max_length = -1
                  AND is_nullable = 1) <> 1
                THROW 51914, 'AdditionalTargetsJson signature is invalid.', 1;
            """);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 移动OTA并行目标列_已有错误签名时拒绝且不修正()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            CREATE TABLE dbo.MobileOtaPolicy (
                Id uniqueidentifier NOT NULL,
                AdditionalTargetsJson nvarchar(4000) NULL
            );
            """);

        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(
                databases.MainConnectionString,
                MobileOtaRuntimeTargetsSchema.ApplySql
            )
        );

        Assert.Equal(51911, mismatch.Number);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT max_length FROM sys.columns
                WHERE object_id = OBJECT_ID(N'dbo.MobileOtaPolicy')
                  AND name = N'AdditionalTargetsJson') <> 8000
                THROW 51915, 'Migration changed the incompatible column.', 1;
            """);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 敏感申请生日列_保留历史申请可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            CREATE TABLE dbo.EmployeeProfileSensitiveChangeRequest (
                RequestId int IDENTITY(1,1) NOT NULL PRIMARY KEY,
                UserGUID nvarchar(50) NOT NULL,
                BankAccountNumber nvarchar(50) NULL
            );
            INSERT dbo.EmployeeProfileSensitiveChangeRequest (UserGUID, BankAccountNumber)
            VALUES (N'user-legacy', N'legacy-account');
            """);

        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeProfileSensitiveBirthdaySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeProfileSensitiveBirthdaySchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeProfileSensitiveBirthdaySchema.ApplySql);

        // 历史申请不回填生日，审批侧据此不改动正式生日。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.EmployeeProfileSensitiveChangeRequest
                WHERE UserGUID = N'user-legacy'
                  AND BankAccountNumber = N'legacy-account'
                  AND Birthday IS NULL) <> 1
                THROW 51863, 'Existing sensitive change request row was changed.', 1;
            """);

        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            ALTER TABLE dbo.EmployeeProfileSensitiveChangeRequest DROP COLUMN Birthday;
            ALTER TABLE dbo.EmployeeProfileSensitiveChangeRequest ADD Birthday datetime NULL;
            """);
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeProfileSensitiveBirthdaySchema.VerifySql));
        Assert.Equal(51862, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task iPadOTA覆盖层表_可重复执行_约束与过滤唯一索引生效_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var conn = databases.MainConnectionString;

        // 表不存在：Verify 抛 54700；Apply 建表后 Verify 通过，重复 Apply 不报错也不丢数据。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql));
        Assert.Equal(54700, missing.Number);
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql);

        const string insertPrefix = """
            INSERT dbo.PosIpadOtaAssignment
                (Id, Environment, TargetType, StoreGuid, DeviceRegistrationId, ReleaseId, ForceUpdate, Enabled, PolicyVersion, CreatedAt)
            VALUES
            """;
        await ExecuteNonQueryAsync(conn, insertPrefix + " (NEWID(), N'production', N'store', N'store-1', NULL, NEWID(), 0, 1, 1, SYSUTCDATETIME());");
        await ExecuteNonQueryAsync(conn, insertPrefix + " (NEWID(), N'production', N'device', NULL, 7, NEWID(), 0, 1, 2, SYSUTCDATETIME());");
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, """
            IF (SELECT COUNT(*) FROM dbo.PosIpadOtaAssignment) <> 2
                THROW 54790, 'Existing assignment rows were lost.', 1;
            """);

        // CHECK：目标类型非法 / 分店行带设备号 / 设备行缺设备号都被拒绝。
        foreach (var bad in new[]
        {
            " (NEWID(), N'production', N'other', N'store-9', NULL, NEWID(), 0, 1, 11, SYSUTCDATETIME());",
            " (NEWID(), N'production', N'store', N'store-9', 9, NEWID(), 0, 1, 12, SYSUTCDATETIME());",
            " (NEWID(), N'production', N'device', NULL, NULL, NEWID(), 0, 1, 13, SYSUTCDATETIME());",
            " (NEWID(), N'production', N'device', N'store-9', 9, NEWID(), 0, 1, 14, SYSUTCDATETIME());",
        })
        {
            await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, insertPrefix + bad));
        }

        // 过滤唯一索引：同分店 / 同设备第二条启用行被拒绝；停用或已删除行不占位；PolicyVersion 同环境唯一。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn,
            insertPrefix + " (NEWID(), N'production', N'store', N'store-1', NULL, NEWID(), 0, 1, 21, SYSUTCDATETIME());"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn,
            insertPrefix + " (NEWID(), N'production', N'device', NULL, 7, NEWID(), 0, 1, 22, SYSUTCDATETIME());"));
        await ExecuteNonQueryAsync(conn,
            insertPrefix + " (NEWID(), N'production', N'store', N'store-1', NULL, NEWID(), 0, 0, 23, SYSUTCDATETIME());");
        await ExecuteNonQueryAsync(conn,
            insertPrefix + " (NEWID(), N'staging', N'store', N'store-1', NULL, NEWID(), 0, 1, 1, SYSUTCDATETIME());");
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn,
            insertPrefix + " (NEWID(), N'production', N'store', N'store-2', NULL, NEWID(), 0, 1, 1, SYSUTCDATETIME());"));

        // 漂移：列签名 → 54701；缺 CHECK → 54703；缺索引 → 54704。每次修复后 Verify 须恢复通过。
        await ExecuteNonQueryAsync(conn, "ALTER TABLE dbo.PosIpadOtaAssignment ALTER COLUMN Note nvarchar(100) NULL;");
        var column = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql));
        Assert.Equal(54701, column.Number);
        await ExecuteNonQueryAsync(conn, "ALTER TABLE dbo.PosIpadOtaAssignment ALTER COLUMN Note nvarchar(200) NULL;");
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql);

        await ExecuteNonQueryAsync(conn, "ALTER TABLE dbo.PosIpadOtaAssignment DROP CONSTRAINT CK_PosIpadOtaAssignment_Target;");
        var check = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql));
        Assert.Equal(54703, check.Number);

        await ExecuteNonQueryAsync(conn, "DROP INDEX UX_PosIpadOtaAssignment_Store ON dbo.PosIpadOtaAssignment;");
        await ExecuteNonQueryAsync(conn, """
            ALTER TABLE dbo.PosIpadOtaAssignment ADD CONSTRAINT CK_PosIpadOtaAssignment_Target
                CHECK (([TargetType] = N'store' AND [StoreGuid] IS NOT NULL AND [DeviceRegistrationId] IS NULL)
                    OR ([TargetType] = N'device' AND [StoreGuid] IS NULL AND [DeviceRegistrationId] IS NOT NULL));
            """);
        var index = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql));
        Assert.Equal(54704, index.Number);

        // 同名但过滤条件不对的索引同样判不兼容；重新 Apply 补回缺失索引。
        await ExecuteNonQueryAsync(conn, """
            CREATE UNIQUE NONCLUSTERED INDEX UX_PosIpadOtaAssignment_Store
                ON dbo.PosIpadOtaAssignment (Environment, StoreGuid) WHERE [Enabled] = 1 AND [IsDeleted] = 0;
            """);
        var filter = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql));
        Assert.Equal(54704, filter.Number);
        await ExecuteNonQueryAsync(conn, "DROP INDEX UX_PosIpadOtaAssignment_Store ON dbo.PosIpadOtaAssignment;");
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, PosIpadOtaAssignmentSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 工资手填现金金额表_缺前置表报54800_可重复执行不丢数据_唯一索引拦重复_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var conn = databases.MainConnectionString;

        // 前置：工资周期表（由考勤工资迁移创建）不存在时，Apply 明确报 54800，而不是建出一张孤立的表。
        var noPrerequisite = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.ApplySql));
        Assert.Equal(54800, noPrerequisite.Number);
        await ExecuteNonQueryAsync(conn, "CREATE TABLE dbo.AttendancePayPeriod (PeriodGuid nvarchar(50) NOT NULL PRIMARY KEY);");

        // 表不存在：Verify 抛 54801；Apply 建表后 Verify 通过。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql));
        Assert.Equal(54801, missing.Number);
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql);

        const string insertPrefix = """
            INSERT dbo.AttendancePayPeriodCashOverride
                (OverrideGuid, StoreCode, PeriodStart, Weeks, UserGuid, Bucket, Amount, SystemAmount, UpdatedAt)
            VALUES
            """;
        await ExecuteNonQueryAsync(conn, insertPrefix + " (N'o-1', N'1002', '2026-11-16', 1, N'u-1', N'PublicHoliday', 240.00, 212.80, SYSUTCDATETIME());");

        // 重复执行不得丢失已有手填记录。
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, """
            IF (SELECT COUNT(*) FROM dbo.AttendancePayPeriodCashOverride) <> 1
                THROW 51880, 'Existing cash override row was lost.', 1;
            """);

        // 同一人同一期同一档只能有一条；换一档（Leave）可以。
        await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(conn, insertPrefix + " (N'o-2', N'1002', '2026-11-16', 1, N'u-1', N'PublicHoliday', 1.00, 1.00, SYSUTCDATETIME());"));
        await ExecuteNonQueryAsync(conn, insertPrefix + " (N'o-3', N'1002', '2026-11-16', 1, N'u-1', N'Leave', 250.00, 224.00, SYSUTCDATETIME());");

        // 签名门禁：金额列精度漂移 → 54802；还原后通过。
        await ExecuteNonQueryAsync(conn, "ALTER TABLE dbo.AttendancePayPeriodCashOverride ALTER COLUMN Amount decimal(8,2) NOT NULL;");
        var column = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql));
        Assert.Equal(54802, column.Number);
        await ExecuteNonQueryAsync(conn, "ALTER TABLE dbo.AttendancePayPeriodCashOverride ALTER COLUMN Amount decimal(10,2) NOT NULL;");
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql);

        // 签名门禁：唯一索引被删 → 54803；Apply 补回后通过。
        await ExecuteNonQueryAsync(conn, "DROP INDEX UX_AttendancePayPeriodCashOverride_Store_Period_User_Bucket ON dbo.AttendancePayPeriodCashOverride;");
        var index = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql));
        Assert.Equal(54803, index.Number);
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(conn, AttendancePayCashOverrideSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 须改密标记表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordChangeRequirementSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordChangeRequirementSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.UserPasswordChangeRequirement (UserGUID, Reason, RequiredAtUtc, RequiredBy)
            VALUES (N'user-1', N'created', SYSUTCDATETIME(), N'manager-1');
            """);
        // 重复执行不得丢失已有标记。
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordChangeRequirementSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.UserPasswordChangeRequirement WHERE UserGUID = N'user-1') <> 1
                THROW 51873, 'Existing password change requirement row was lost.', 1;
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.UserPasswordChangeRequirement ALTER COLUMN Reason nvarchar(64) NOT NULL;"
        );
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordChangeRequirementSchema.VerifySql));
        Assert.Equal(51871, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 不允许登录标记表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserLoginRestrictionSchema.VerifySql));
        Assert.Equal(53600, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, UserLoginRestrictionSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserLoginRestrictionSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.UserLoginRestriction (UserGUID, RestrictedAtUtc, RestrictedBy)
            VALUES (N'user-1', SYSUTCDATETIME(), N'manager-1');
            """);
        // 重复执行不得丢失已有标记（否则会让被禁止登录的账号重新可登录）。
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserLoginRestrictionSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.UserLoginRestriction WHERE UserGUID = N'user-1') <> 1
                THROW 53609, 'Existing login restriction row was lost.', 1;
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.UserLoginRestriction ALTER COLUMN RestrictedBy nvarchar(200) NULL;"
        );
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserLoginRestrictionSchema.VerifySql));
        Assert.Equal(53601, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 价格变更任务设置表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, StorePriceUpdateSettingSchema.VerifySql));
        Assert.Equal(53700, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, StorePriceUpdateSettingSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, StorePriceUpdateSettingSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.StorePriceUpdateSetting (Id, OverdueDays, UpdatedAtUtc, UpdatedBy)
            VALUES (1, 10, SYSUTCDATETIME(), N'manager-1');
            """);
        // 重复执行不得丢失已保存的设置（否则超期天数会悄悄回到默认值）。
        await ExecuteNonQueryAsync(databases.MainConnectionString, StorePriceUpdateSettingSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.StorePriceUpdateSetting WHERE Id = 1 AND OverdueDays = 10) <> 1
                THROW 53709, 'Existing price update setting row was lost.', 1;
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.StorePriceUpdateSetting ALTER COLUMN UpdatedBy nvarchar(200) NULL;"
        );
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, StorePriceUpdateSettingSchema.VerifySql));
        Assert.Equal(53701, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 用户姓名拆分四列_依赖原表_可重复执行_不丢存量数据且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 原表不存在：拒绝执行，提示先跑基线。
        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserNamePartsSchema.ApplySql));
        Assert.Equal(53800, missingTable.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql));
        Assert.Equal(53800, missingVerify.Number);

        // 迁移前形态：只含 FullName 的旧 User 表与一行存量账号。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.[User]
            (
                UserGUID nvarchar(200) NOT NULL PRIMARY KEY,
                Username nvarchar(200) NOT NULL,
                FullName nvarchar(200) NULL
            );
            INSERT dbo.[User] (UserGUID, Username, FullName) VALUES (N'u-1', N'alice', N'Alice Smith');
            """);
        // 缺列时门禁报 53801。
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql));
        Assert.Equal(53801, beforeApply.Number);

        await ExecuteNonQueryAsync(main, UserNamePartsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql);
        // 写入一行拆分数据后重复执行：不得丢数据；存量账号四列为 NULL（迁移不回填）。
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.[User] SET Nickname = N'Ali' WHERE UserGUID = N'u-1';
            """);
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.[User] WHERE UserGUID = N'u-1' AND FullName = N'Alice Smith'
                AND Nickname = N'Ali' AND GivenName IS NULL AND MiddleName IS NULL AND FamilyName IS NULL) <> 1
                THROW 53810, 'Existing user row should keep its data after re-running the migration.', 1;
            """);

        // 长度漂移（nvarchar(100)）与不可空漂移都要被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.[User] ALTER COLUMN Nickname nvarchar(100) NULL;");
        var lengthMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql));
        Assert.Equal(53801, lengthMismatch.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.[User] ALTER COLUMN Nickname nvarchar(50) NULL;");
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql);

        // 存量行 GivenName 为 NULL，先补一个值才能把列改成 NOT NULL 来模拟可空性漂移。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.[User] SET GivenName = N'Alice' WHERE UserGUID = N'u-1';");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.[User] ALTER COLUMN GivenName nvarchar(50) NOT NULL;");
        var nullabilityMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql));
        Assert.Equal(53801, nullabilityMismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤审核与午夜自动下班七列_旧表补列带默认值_权限码入库_可重复执行且识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.ApplySql));
        Assert.Equal(54300, missingTable.Number);

        // 迁移前形态：四张考勤表各有一行存量数据，权限表存在但没有新权限码。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.AttendancePunch (Id int IDENTITY(1,1) PRIMARY KEY, PunchGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceSchedule (Id int IDENTITY(1,1) PRIMARY KEY, ScheduleGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceApproval (Id int IDENTITY(1,1) PRIMARY KEY, ApprovalGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceSettings (Id int IDENTITY(1,1) PRIMARY KEY, LateGraceMinutes int NOT NULL);
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL, IsDeleted bit NOT NULL);
            INSERT dbo.AttendancePunch (PunchGuid) VALUES (N'p-1');
            INSERT dbo.AttendanceSchedule (ScheduleGuid) VALUES (N's-1');
            INSERT dbo.AttendanceApproval (ApprovalGuid) VALUES (N'a-1');
            INSERT dbo.AttendanceSettings (LateGraceMinutes) VALUES (5);
            """);
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql));
        Assert.Equal(54301, beforeApply.Number);

        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql);

        // 存量行按默认值补齐：不是自动下班、不是本人审批、员工 4 段、店长 6 段、自动下班开启。
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendancePunch WHERE IsSystemAutoClockOut = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendanceApproval WHERE IsSelfReview = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendanceSchedule WHERE DeletedAt IS NULL AND DeletedBy IS NULL"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendanceSettings WHERE EmployeeSegmentLimit = 4 AND ManagerSegmentLimit = 6 AND AutoClockOutAtMidnight = 1"));
        // 重复执行只入库一次新权限码。
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Attendance.Approval.ReviewSelf' AND Category = N'排班考勤'"));

        // 可空性漂移要被门禁识别（存量行先补值，才能把列改成 NOT NULL 来模拟漂移）。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.AttendanceSchedule SET DeletedBy = N'manager';");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceSchedule ALTER COLUMN DeletedBy nvarchar(100) NOT NULL;");
        var nullabilityMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql));
        Assert.Equal(54301, nullabilityMismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤审核与午夜自动下班七列_实体CodeFirst建出的列与迁移签名一致()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 全新库由 CodeFirst 按实体建表（DateTime? 落成 datetime）；门禁必须接受，迁移是空操作。
        mainDb.CodeFirst.InitTables(
            typeof(BlazorApp.Shared.Models.AttendancePunch),
            typeof(BlazorApp.Shared.Models.AttendanceSchedule),
            typeof(BlazorApp.Shared.Models.AttendanceApproval),
            typeof(BlazorApp.Shared.Models.AttendanceSettings));
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceReviewAutoClockOutSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤带薪假与工资_五张新表与旧表补列_权限码入库_可重复执行且识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.ApplySql));
        Assert.Equal(54310, missingTable.Number);

        // 迁移前形态：三张旧考勤表各有一行存量数据，权限表存在但没有新权限码。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.AttendanceLeaveRequest (Id int IDENTITY(1,1) PRIMARY KEY, LeaveGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceAvailability (Id int IDENTITY(1,1) PRIMARY KEY, AvailabilityGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceSettings (Id int IDENTITY(1,1) PRIMARY KEY, LateGraceMinutes int NOT NULL);
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL, IsDeleted bit NOT NULL);
            INSERT dbo.AttendanceLeaveRequest (LeaveGuid) VALUES (N'l-1');
            INSERT dbo.AttendanceAvailability (AvailabilityGuid) VALUES (N'a-1');
            INSERT dbo.AttendanceSettings (LateGraceMinutes) VALUES (5);
            """);
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.VerifySql));
        Assert.Equal(54310, beforeApply.Number);

        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.VerifySql);

        // 存量设置行按默认值补齐；存量请假 / 可上班行新列为空。
        Assert.Equal(1, await ScalarIntAsync(main, """
            SELECT COUNT(*) FROM dbo.AttendanceSettings
            WHERE DefaultPeriodWeeks = 1 AND FortnightAnchorDate IS NULL AND PublicHolidayLookbackWeeks = 10
              AND PublicHolidayMinCount = 7 AND SickLeaveSubmitDays = 4 AND AnnualLeaveLeadWeeks = 4
              AND AnnualLeaveMaxWeeks = 2 AND AnnualCashOutLeadDays = 2 AND AnnualCashOutMaxWeeks = 4
              AND BirthdayRemindDays = 3
            """));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendanceLeaveRequest WHERE PaidHours IS NULL AND AttachmentUrls IS NULL AND ScheduleGuids IS NULL"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.AttendanceAvailability WHERE SourceLeaveGuid IS NULL"));
        // 重复执行只入库一次三个新权限码。
        Assert.Equal(3, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code LIKE N'Attendance.Payroll.%' AND Category = N'排班考勤'"));

        // 唯一索引真正防重复：同一人同一生效日期的时薪只能有一条。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.EmployeePayRate (RateGuid, UserGuid, PayMode, EffectiveFrom, CreatedAt)
            VALUES (N'r-1', N'u-1', N'Transfer', '2026-10-05', SYSUTCDATETIME());
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.EmployeePayRate (RateGuid, UserGuid, PayMode, EffectiveFrom, CreatedAt)
            VALUES (N'r-2', N'u-1', N'Cash', '2026-10-05', SYSUTCDATETIME());
            """));
        Assert.Equal(2601, duplicate.Number);

        // 精度漂移要被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceLeaveRequest ALTER COLUMN PaidHours decimal(8,2) NULL;");
        var precisionMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.VerifySql));
        Assert.Equal(54311, precisionMismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤带薪假与工资_旧表实体CodeFirst建出的新列与迁移签名一致()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 全新库三张旧考勤表由 CodeFirst 按实体建出（含新列）；迁移只建五张新表，门禁必须接受。
        mainDb.CodeFirst.InitTables(
            typeof(BlazorApp.Shared.Models.AttendanceLeaveRequest),
            typeof(BlazorApp.Shared.Models.AttendanceAvailability),
            typeof(BlazorApp.Shared.Models.AttendanceSettings));
        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendancePayrollLeaveSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 用户姓名拆分四列_实体CodeFirst建出的列与迁移签名一致且迁移空操作()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 关键约束：CheckCoreAsync 只查账本、不比较实体与库列，实体 [SugarColumn(Length = 50)] 必须与迁移 SQL 的
        // nvarchar(50) NULL 一致。这里让 SqlSugar 按实体直接建出 User 表，再用迁移门禁验证两边没有漂移。
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.User>();
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql);

        // CodeFirst 抢先建列后，迁移 ApplySql 是空操作且门禁仍然通过。
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, UserNamePartsSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店订单退货三列_依赖原表_可重复执行_不丢存量数据且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 原表不存在：拒绝执行，提示先跑基线。
        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.ApplySql));
        Assert.Equal(53900, missingTable.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql));
        Assert.Equal(53900, missingVerify.Number);

        // 迁移前形态：没有退货三列的订单明细表与一行存量明细（含一条负发货的历史脏数据也不应被改动）。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.WareHouseOrderDetails
            (
                DetailGUID nvarchar(200) NOT NULL PRIMARY KEY,
                OrderGUID nvarchar(50) NULL,
                AllocQuantity decimal(18,2) NULL
            );
            INSERT dbo.WareHouseOrderDetails (DetailGUID, OrderGUID, AllocQuantity) VALUES (N'd-1', N'o-1', 5);
            """);
        // 缺列时门禁报 53901。
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql));
        Assert.Equal(53901, beforeApply.Number);

        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql);
        // 写入退货字段后重复执行：不得丢数据；存量明细三列为 NULL（迁移不回填）。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.WareHouseOrderDetails (DetailGUID, OrderGUID, AllocQuantity, ReturnReason, ReturnDisposition, ReturnNote)
            VALUES (N'd-2', N'o-1', -3, N'damaged', 1, N'box crushed');
            """);
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.WareHouseOrderDetails WHERE DetailGUID = N'd-1' AND AllocQuantity = 5
                AND ReturnReason IS NULL AND ReturnDisposition IS NULL AND ReturnNote IS NULL) <> 1
                THROW 53910, 'Existing detail row should keep its data after the migration.', 1;
            IF (SELECT COUNT(*) FROM dbo.WareHouseOrderDetails WHERE DetailGUID = N'd-2' AND ReturnReason = N'damaged'
                AND ReturnDisposition = 1 AND ReturnNote = N'box crushed') <> 1
                THROW 53911, 'Return line should keep its return fields after re-running the migration.', 1;
            """);

        // 长度漂移与类型漂移都要被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WareHouseOrderDetails ALTER COLUMN ReturnReason nvarchar(64) NULL;");
        var lengthMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql));
        Assert.Equal(53901, lengthMismatch.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WareHouseOrderDetails ALTER COLUMN ReturnReason nvarchar(32) NULL;");
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WareHouseOrderDetails ALTER COLUMN ReturnDisposition bigint NULL;");
        var typeMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql));
        Assert.Equal(53901, typeMismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商节日预订单十张表_可重复执行_保留数据且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql));
        Assert.Equal(54000, missing.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderOrderer (UserGuid, CanViewOtherStores, CreatedAtUtc, UpdatedAtUtc)
            VALUES (N'u-1', 1, SYSUTCDATETIME(), SYSUTCDATETIME());
            """);
        // 重复执行是空操作，不丢已有数据
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.SupplierPreorderOrderer WHERE UserGuid = N'u-1' AND CanViewOtherStores = 1) <> 1
                THROW 54010, 'Existing orderer row should survive re-running the migration.', 1;
            """);

        // 列长度漂移
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderFormItem ALTER COLUMN SupplierItemCode nvarchar(50) NOT NULL;");
        var lengthMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql));
        Assert.Equal(54001, lengthMismatch.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderFormItem ALTER COLUMN SupplierItemCode nvarchar(100) NOT NULL;");
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql);

        // 唯一索引被删（会导致同一分店重复建单）
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_SupplierPreorderStoreOrder_FormStore ON dbo.SupplierPreorderStoreOrder;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql));
        Assert.Equal(54002, indexMissing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商预订单修订版七列_依赖原表_可重复执行_旧行默认值与签名门禁()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var noTable = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.ApplySql));
        Assert.Equal(54008, noTable.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderForm (FormGuid, LocalSupplierCode, SupplierName, HolidayType, SeasonYear, Title, Status, ExportQtyUnit, ItemCount, CreatedAtUtc, UpdatedAtUtc, IsDeleted)
            VALUES (N'f-1', N'257', N'KFC', N'Christmas', 2026, N'KFC 2026', N'Open', N'Cartons', 1, SYSUTCDATETIME(), SYSUTCDATETIME(), 0);
            INSERT dbo.SupplierPreorderFormItem (ItemGuid, FormGuid, Seq, SourceRowNo, SortOrder, SupplierItemCode, Name, CartonQty, Price, MatchMethod, IsActive)
            VALUES (N'i-1', N'f-1', 1, 2, 1, N'XD1', N'Bauble', 24, 1.10, N'None', 1);
            """);
        var missing = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.VerifySql));
        Assert.Equal(54009, missing.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF NOT EXISTS (SELECT 1 FROM dbo.SupplierPreorderForm WHERE FormGuid = N'f-1' AND Revision = 0 AND RevisedAtUtc IS NULL)
               OR NOT EXISTS (SELECT 1 FROM dbo.SupplierPreorderFormItem WHERE ItemGuid = N'i-1' AND RevisionNo = 0 AND RevisionChange IS NULL AND PrevPrice IS NULL)
                THROW 54012, 'Existing rows should get default revision columns.', 1;
            """);
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderFormItem ALTER COLUMN RevisionChange nvarchar(20) NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderRevisionSchema.VerifySql));
        Assert.Equal(54009, drift.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商预订单图片转存五列_依赖原表_可重复执行_旧行默认值与签名门禁()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 原表还没建：Apply 直接报 54006，Verify 报 54007
        var noTable = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.ApplySql));
        Assert.Equal(54006, noTable.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderFormItem (ItemGuid, FormGuid, Seq, SourceRowNo, SortOrder, SupplierItemCode, Name, CartonQty, Price, MatchMethod, IsActive)
            VALUES (N'i-1', N'f-1', 1, 2, 1, N'XD1', N'Bauble', 24, 1.10, N'None', 1);
            """);
        var missing = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.VerifySql));
        Assert.Equal(54007, missing.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.VerifySql);
        // 旧行：次数默认 0，其余为空
        await ExecuteNonQueryAsync(main, """
            IF NOT EXISTS (SELECT 1 FROM dbo.SupplierPreorderFormItem WHERE ItemGuid = N'i-1' AND ImageCopyAttempts = 0 AND ImageCosUrl IS NULL AND ImageCopyStatus IS NULL)
                THROW 54011, 'Existing item should get default image copy columns.', 1;
            """);
        // 原有签名门禁不受新增列影响
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderFormItem ALTER COLUMN ImageCopyError nvarchar(100) NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, SupplierPreorderItemImageSchema.VerifySql));
        Assert.Equal(54007, drift.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商预订单去年历史快照表_可重复执行_保留数据且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.VerifySql));
        Assert.Equal(54003, missing.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderHistorySnapshot (SnapshotGuid, FormGuid, StoreCode, ProductCode, PayloadJson, ComputedAtUtc, RuleVersion)
            VALUES (N's-1', N'f-1', N'*', N'*', N'{}', SYSUTCDATETIME(), N'v1');
            """);
        // 重复执行是空操作，不丢已有数据
        await ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.SupplierPreorderHistorySnapshot WHERE SnapshotGuid = N's-1') <> 1
                THROW 54010, 'Existing history snapshot row should survive re-running the migration.', 1;
            """);
        // (订单表, 分店, 商品) 唯一
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderHistorySnapshot (SnapshotGuid, FormGuid, StoreCode, ProductCode, PayloadJson, ComputedAtUtc, RuleVersion)
            VALUES (N's-2', N'f-1', N'*', N'*', N'{}', SYSUTCDATETIME(), N'v1');
            """));
        Assert.Equal(2601, duplicate.Number);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderHistorySnapshot ALTER COLUMN RuleVersion nvarchar(20) NOT NULL;");
        var lengthMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.VerifySql));
        Assert.Equal(54004, lengthMismatch.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderHistorySnapshot ALTER COLUMN RuleVersion nvarchar(50) NOT NULL;");
        await ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.VerifySql);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_SupplierPreorderHistorySnapshot_FormStoreProduct ON dbo.SupplierPreorderHistorySnapshot;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHistorySchema.VerifySql));
        Assert.Equal(54005, indexMissing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店订单退货三列_实体CodeFirst建出的列与迁移签名一致且迁移空操作()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 关键约束：CheckCoreAsync 只查账本、不比较实体与库列，实体 [SugarColumn(Length = 32/200)] 必须与迁移 SQL 的
        // nvarchar(32) / int / nvarchar(200) NULL 一致。这里让 SqlSugar 按实体直接建表，再用迁移门禁验证两边没有漂移。
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.WareHouseOrderDetails>();
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql);

        // CodeFirst 抢先建列后，迁移 ApplySql 是空操作且门禁仍然通过。
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderReturnFieldsSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店小票资料下发两张表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreReceiptProfileRelease (StoreCode, Version, StoreName, PublishedAtUtc, PublishedBy)
            VALUES (N'S001', 1, N'Store 1', SYSUTCDATETIME(), N'alice');
            INSERT dbo.PosReceiptProfileAck (DeviceCode, StoreCode, AppliedVersion, AppliedAtUtc, ClientKind)
            VALUES (N'DEV-1', N'S001', 1, SYSUTCDATETIME(), N'wpf');
            """);
        // 重复执行不得丢失已有快照与回执。
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.StoreReceiptProfileRelease WHERE StoreCode = N'S001' AND Version = 1) <> 1
                THROW 52010, 'Existing release row was lost.', 1;
            IF (SELECT COUNT(*) FROM dbo.PosReceiptProfileAck WHERE DeviceCode = N'DEV-1') <> 1
                THROW 52011, 'Existing ack row was lost.', 1;
            """);
        // 主键 (StoreCode, Version)：同店同版本不能重复，不同版本可以并存。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreReceiptProfileRelease (StoreCode, Version, StoreName, PublishedAtUtc)
            VALUES (N'S001', 1, N'dup', SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreReceiptProfileRelease (StoreCode, Version, StoreName, PublishedAtUtc)
            VALUES (N'S001', 2, N'Store 1b', SYSUTCDATETIME());
            """);

        // 快照表列宽漂移（ABN nvarchar(20) → 40）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN ABN nvarchar(40) NULL;");
        var releaseColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52001, releaseColumns.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN ABN nvarchar(20) NULL;");
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);

        // 快照表主键被改成非聚集。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.StoreReceiptProfileRelease DROP CONSTRAINT PK_StoreReceiptProfileRelease;
            ALTER TABLE dbo.StoreReceiptProfileRelease ADD CONSTRAINT PK_StoreReceiptProfileRelease
                PRIMARY KEY NONCLUSTERED (StoreCode, Version);
            """);
        var releaseKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52002, releaseKey.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.StoreReceiptProfileRelease DROP CONSTRAINT PK_StoreReceiptProfileRelease;
            ALTER TABLE dbo.StoreReceiptProfileRelease ADD CONSTRAINT PK_StoreReceiptProfileRelease
                PRIMARY KEY CLUSTERED (StoreCode, Version);
            """);
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);

        // 快照表主键列序颠倒（Version, StoreCode）。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.StoreReceiptProfileRelease DROP CONSTRAINT PK_StoreReceiptProfileRelease;
            ALTER TABLE dbo.StoreReceiptProfileRelease ADD CONSTRAINT PK_StoreReceiptProfileRelease
                PRIMARY KEY CLUSTERED (Version, StoreCode);
            """);
        var reversedKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52002, reversedKey.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.StoreReceiptProfileRelease DROP CONSTRAINT PK_StoreReceiptProfileRelease;
            ALTER TABLE dbo.StoreReceiptProfileRelease ADD CONSTRAINT PK_StoreReceiptProfileRelease
                PRIMARY KEY CLUSTERED (StoreCode, Version);
            """);

        // 回执表列可空性漂移。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosReceiptProfileAck ALTER COLUMN ClientKind nvarchar(16) NULL;");
        var ackColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52003, ackColumns.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosReceiptProfileAck ALTER COLUMN ClientKind nvarchar(16) NOT NULL;");
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);

        // 回执门店索引缺失：Verify 报错，重新 Apply 后补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX [IX_PosReceiptProfileAck_StoreCode] ON dbo.PosReceiptProfileAck;");
        var ackIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52005, ackIndex.Number);
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);

        // 任一张表缺失：门禁报 52000。
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.PosReceiptProfileAck;");
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql));
        Assert.Equal(52000, missing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤用餐休息两张表_可重复执行且过滤唯一索引与签名门禁生效()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.AttendanceMealBreak (BreakGuid, UserGuid, StoreCode, WorkDate, ScheduleGuid, StartUtc, EndUtc, CreatedAtUtc)
            VALUES (N'b1', N'u1', N'S001', '2026-05-18', N'sch-1', SYSUTCDATETIME(), NULL, SYSUTCDATETIME());
            INSERT dbo.AttendanceMealClaim
                (ClaimGuid, ScheduleGuid, UserGuid, StoreCode, WorkDate, ClockOutPunchGuid,
                 ExpectedCount, RecordedCount, MissingCount, NotTakenCount, ClaimedMinutes, Status, CreatedAtUtc)
            VALUES (N'c1', N'sch-1', N'u1', N'S001', '2026-05-18', N'out-1', 1, 0, 1, 1, 30, N'Pending', SYSUTCDATETIME());
            """);
        // 重复执行不得丢失已有休息记录与声明。
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.AttendanceMealBreak WHERE BreakGuid = N'b1') <> 1
                THROW 52110, 'Existing meal break row was lost.', 1;
            IF (SELECT COUNT(*) FROM dbo.AttendanceMealClaim WHERE ClaimGuid = N'c1') <> 1
                THROW 52111, 'Existing meal claim row was lost.', 1;
            """);

        // 每个员工同一时刻最多一条进行中的休息：第二条被过滤唯一索引拒绝，结束后可以再开，其他员工互不影响。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.AttendanceMealBreak (BreakGuid, UserGuid, StoreCode, WorkDate, ScheduleGuid, StartUtc, EndUtc, CreatedAtUtc)
            VALUES (N'b2', N'u1', N'S001', '2026-05-18', N'sch-1', SYSUTCDATETIME(), NULL, SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.AttendanceMealBreak SET EndUtc = SYSUTCDATETIME() WHERE BreakGuid = N'b1';
            INSERT dbo.AttendanceMealBreak (BreakGuid, UserGuid, StoreCode, WorkDate, ScheduleGuid, StartUtc, EndUtc, CreatedAtUtc)
            VALUES (N'b2', N'u1', N'S001', '2026-05-18', N'sch-1', SYSUTCDATETIME(), NULL, SYSUTCDATETIME());
            INSERT dbo.AttendanceMealBreak (BreakGuid, UserGuid, StoreCode, WorkDate, ScheduleGuid, StartUtc, EndUtc, CreatedAtUtc)
            VALUES (N'b3', N'u2', N'S001', '2026-05-18', N'sch-2', SYSUTCDATETIME(), NULL, SYSUTCDATETIME());
            """);
        // 一次下班打卡最多一条声明（也是重复提交的幂等键）。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.AttendanceMealClaim
                (ClaimGuid, ScheduleGuid, UserGuid, StoreCode, WorkDate, ClockOutPunchGuid,
                 ExpectedCount, RecordedCount, MissingCount, NotTakenCount, ClaimedMinutes, Status, CreatedAtUtc)
            VALUES (N'c2', N'sch-1', N'u1', N'S001', '2026-05-18', N'out-1', 1, 0, 1, 0, 0, N'None', SYSUTCDATETIME());
            """));

        // 休息表列宽漂移。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceMealBreak ALTER COLUMN StoreCode nvarchar(60) NOT NULL;");
        var breakColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52101, breakColumns.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceMealBreak ALTER COLUMN StoreCode nvarchar(50) NOT NULL;");
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);

        // 进行中休息的过滤唯一索引缺失：Verify 报错，重新 Apply 后补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX [UX_AttendanceMealBreak_OpenPerUser] ON dbo.AttendanceMealBreak;");
        var openIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52103, openIndex.Number);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);

        // 过滤唯一索引被改成不带过滤条件：同样识别为不兼容。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [UX_AttendanceMealBreak_OpenPerUser] ON dbo.AttendanceMealBreak;
            CREATE UNIQUE NONCLUSTERED INDEX [UX_AttendanceMealBreak_OpenPerUser]
                ON dbo.AttendanceMealBreak ([UserGuid], [BreakGuid]);
            """);
        var unfilteredIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52103, unfilteredIndex.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [UX_AttendanceMealBreak_OpenPerUser] ON dbo.AttendanceMealBreak;
            CREATE UNIQUE NONCLUSTERED INDEX [UX_AttendanceMealBreak_OpenPerUser]
                ON dbo.AttendanceMealBreak ([UserGuid]) WHERE [EndUtc] IS NULL;
            """);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);

        // 声明表列宽漂移。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceMealClaim ALTER COLUMN Reason nvarchar(600) NULL;");
        var claimColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52105, claimColumns.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceMealClaim ALTER COLUMN Reason nvarchar(500) NULL;");
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);

        // 声明的下班打卡唯一索引缺失。
        await ExecuteNonQueryAsync(main, "DROP INDEX [UX_AttendanceMealClaim_ClockOutPunch] ON dbo.AttendanceMealClaim;");
        var claimIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52107, claimIndex.Number);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql);

        // 任一张表缺失：门禁报 52100。
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.AttendanceMealClaim;");
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceMealBreakSchema.VerifySql));
        Assert.Equal(52100, missing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店现金管理六张表_可重复执行_权限码幂等入库且唯一索引与签名门禁生效()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 隔离库里没有基线建出的权限表，放一张同列的最小桩表，验证迁移内的权限码入库。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(50) NOT NULL PRIMARY KEY,
                Code nvarchar(100) NOT NULL,
                Name nvarchar(100) NOT NULL,
                Category nvarchar(100) NOT NULL,
                Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL,
                UpdatedAt datetime2 NULL,
                UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL
            );
            """);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);
        // 重复执行：权限码不重复入库，也不丢已有数据。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e1', N'S001', N'Opening', '2026-10-08', 100.00, N'Active', N'r1', N'u1', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code LIKE N'Cash.%') <> 5
                THROW 52210, 'Cash permissions should be inserted exactly once.', 1;
            IF (SELECT COUNT(*) FROM dbo.StoreCashBalanceEntry WHERE EntryGuid = N'e1') <> 1
                THROW 52211, 'Existing balance entry row was lost.', 1;
            """);

        // 每店至多一条有效期初：第二条有效期初被过滤唯一索引拒绝；作废后可以重录；盘点不受限。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e2', N'S001', N'Opening', '2026-10-08', 50.00, N'Active', N'r2', N'u1', SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e3', N'S001', N'Count', '2026-10-08', 80.00, N'Active', N'r3', N'u1', SYSUTCDATETIME());
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e4', N'S002', N'Opening', '2026-10-08', 60.00, N'Active', N'r4', N'u1', SYSUTCDATETIME());
            UPDATE dbo.StoreCashBalanceEntry SET Status = N'Voided' WHERE EntryGuid = N'e1';
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e5', N'S001', N'Opening', '2026-10-08', 90.00, N'Active', N'r5', N'u1', SYSUTCDATETIME());
            """);
        // 客户端请求号全局唯一，是幂等键。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashBalanceEntry
                (EntryGuid, StoreCode, EntryType, EntryDate, Amount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'e6', N'S003', N'Count', '2026-10-08', 1.00, N'Active', N'r3', N'u1', SYSUTCDATETIME());
            """));

        // 每个（分店、营业日、设备）至多一条当前的日结选择记录；历史（非当前）记录不受限。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashCloseSelection
                (SelectionGuid, StoreCode, BusinessDate, DeviceCode, Mode, CloseIdsJson, OverlapWarning, Reason, IsCurrent, SelectedByUserGuid, SelectedAtUtc)
            VALUES (N's1', N'S001', '2026-10-07', N'POS_1', N'Manual', N'["c1","c2"]', 1, N'两次班结', 1, N'u1', SYSUTCDATETIME());
            """);
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashCloseSelection
                (SelectionGuid, StoreCode, BusinessDate, DeviceCode, Mode, CloseIdsJson, OverlapWarning, Reason, IsCurrent, SelectedByUserGuid, SelectedAtUtc)
            VALUES (N's2', N'S001', '2026-10-07', N'POS_1', N'Manual', N'["c1"]', 0, N'重复', 1, N'u1', SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.StoreCashCloseSelection SET IsCurrent = 0 WHERE SelectionGuid = N's1';
            INSERT dbo.StoreCashCloseSelection
                (SelectionGuid, StoreCode, BusinessDate, DeviceCode, Mode, CloseIdsJson, OverlapWarning, Reason, IsCurrent, SelectedByUserGuid, SelectedAtUtc)
            VALUES (N's2', N'S001', '2026-10-07', N'POS_1', N'Default', N'[]', 0, N'恢复默认', 1, N'u1', SYSUTCDATETIME());
            """);

        // 存款与支出的客户端请求号同样是幂等键。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashDeposit
                (DepositGuid, StoreCode, DepositDate, TotalAmount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'd1', N'S001', '2026-10-08', 120.50, N'Active', N'dep-1', N'u1', SYSUTCDATETIME());
            """);
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreCashDeposit
                (DepositGuid, StoreCode, DepositDate, TotalAmount, Status, ClientRequestId, CreatedByUserGuid, CreatedAtUtc)
            VALUES (N'd2', N'S001', '2026-10-08', 10.00, N'Active', N'dep-1', N'u1', SYSUTCDATETIME());
            """));

        // 金额列漂移成别的精度：签名门禁报 52201；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreCashDeposit ALTER COLUMN TotalAmount decimal(18,4) NOT NULL;");
        var amountColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52201, amountColumn.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreCashDeposit ALTER COLUMN TotalAmount decimal(18,2) NOT NULL;");
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);

        // 列宽漂移（选未建索引的列，建了索引的列 SQL Server 不允许直接改宽）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreCashExpense ALTER COLUMN PayeeName nvarchar(120) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52201, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreCashExpense ALTER COLUMN PayeeName nvarchar(100) NULL;");
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);

        // 期初的过滤唯一索引缺失：Verify 报 52203，重新 Apply 后补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX [UX_StoreCashBalanceEntry_Opening] ON dbo.StoreCashBalanceEntry;");
        var openingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52203, openingIndex.Number);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);

        // 当前选择的过滤唯一索引被换成同名的普通索引（不唯一、不带过滤；表里已有同键的历史行，建不出无过滤的唯一索引）：
        // 同样识别为不兼容。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [UX_StoreCashCloseSelection_Current] ON dbo.StoreCashCloseSelection;
            CREATE NONCLUSTERED INDEX [UX_StoreCashCloseSelection_Current]
                ON dbo.StoreCashCloseSelection ([StoreCode], [BusinessDate], [DeviceCode]);
            """);
        var unfiltered = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52203, unfiltered.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [UX_StoreCashCloseSelection_Current] ON dbo.StoreCashCloseSelection;
            CREATE UNIQUE NONCLUSTERED INDEX [UX_StoreCashCloseSelection_Current]
                ON dbo.StoreCashCloseSelection ([StoreCode], [BusinessDate], [DeviceCode]) WHERE [IsCurrent] = 1;
            """);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);

        // 复合索引键列顺序颠倒：报 52204。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [IX_StoreCashDeposit_Store_Date] ON dbo.StoreCashDeposit;
            CREATE NONCLUSTERED INDEX [IX_StoreCashDeposit_Store_Date]
                ON dbo.StoreCashDeposit ([DepositDate], [StoreCode]);
            """);
        var keyOrder = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52204, keyOrder.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [IX_StoreCashDeposit_Store_Date] ON dbo.StoreCashDeposit;
            CREATE NONCLUSTERED INDEX [IX_StoreCashDeposit_Store_Date]
                ON dbo.StoreCashDeposit ([StoreCode], [DepositDate]);
            """);
        await ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql);

        // 任一张表缺失：门禁报 52200。
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.StoreCashAttachment;");
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreCashManagementSchema.VerifySql));
        Assert.Equal(52200, missing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店小票资料代金券说明与分期条款两列_依赖原表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 两张表都不存在：拒绝执行，提示先跑 20261007.001。
        var missingTables = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.ApplySql));
        Assert.Equal(52300, missingTables.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql));
        Assert.Equal(52300, missingVerify.Number);

        // 迁移前形态：Store 只有旧列（桩表，含已有数据），Release 由 20261007.001 建出（无新列）。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.Store
            (
                StoreGUID nvarchar(50) NOT NULL PRIMARY KEY,
                StoreCode nvarchar(50) NOT NULL,
                ReturnPolicy nvarchar(500) NULL
            );
            INSERT dbo.Store (StoreGUID, StoreCode, ReturnPolicy) VALUES (N'g-1', N'S001', N'7 days');
            """);
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreReceiptProfileRelease (StoreCode, Version, StoreName, PublishedAtUtc, PublishedBy)
            VALUES (N'S001', 1, N'Store 1', SYSUTCDATETIME(), N'alice');
            """);
        // 缺列时门禁报 52301。
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql));
        Assert.Equal(52301, beforeApply.Number);

        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql);
        // 重复执行是空操作；旧数据保留，四个新列对旧行是 NULL（旧快照因此仍与未定制的门店一致）。
        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.Store WHERE StoreGUID = N'g-1' AND ReturnPolicy = N'7 days'
                AND VoucherTerms IS NULL AND InstallmentTerms IS NULL) <> 1
                THROW 52310, 'Existing store row was changed.', 1;
            IF (SELECT COUNT(*) FROM dbo.StoreReceiptProfileRelease WHERE StoreCode = N'S001' AND Version = 1
                AND VoucherTerms IS NULL AND InstallmentTerms IS NULL) <> 1
                THROW 52311, 'Existing release row was changed.', 1;
            """);
        // 600 个字符能写入、601 个会被列宽截断拦下（UTF-16 码元口径）。
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.Store SET VoucherTerms = REPLICATE(N'v', 600), InstallmentTerms = REPLICATE(N'i', 600) WHERE StoreGUID = N'g-1';
            INSERT dbo.StoreReceiptProfileRelease (StoreCode, Version, StoreName, PublishedAtUtc, VoucherTerms, InstallmentTerms)
            VALUES (N'S001', 2, N'Store 1', SYSUTCDATETIME(), REPLICATE(N'v', 600), REPLICATE(N'i', 600));
            """);
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(
            main, "UPDATE dbo.Store SET VoucherTerms = REPLICATE(N'v', 601) WHERE StoreGUID = N'g-1';"));

        // 列宽漂移（Store.VoucherTerms 600 → 500）、类型漂移（Release.InstallmentTerms → varchar）、
        // 可空性漂移（Release.VoucherTerms → NOT NULL）都被门禁识别；改回后通过。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.Store SET VoucherTerms = NULL; ALTER TABLE dbo.Store ALTER COLUMN VoucherTerms nvarchar(500) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql));
        Assert.Equal(52301, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store ALTER COLUMN VoucherTerms nvarchar(600) NULL;");
        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "UPDATE dbo.StoreReceiptProfileRelease SET InstallmentTerms = NULL; ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN InstallmentTerms varchar(600) NULL;");
        var type = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql));
        Assert.Equal(52301, type.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN InstallmentTerms nvarchar(600) NULL;");
        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "UPDATE dbo.StoreReceiptProfileRelease SET VoucherTerms = N'x' WHERE VoucherTerms IS NULL; ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN VoucherTerms nvarchar(600) NOT NULL;");
        var nullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql));
        Assert.Equal(52301, nullable.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReceiptProfileRelease ALTER COLUMN VoucherTerms nvarchar(600) NULL;");
        await ExecuteNonQueryAsync(main, StoreReceiptTermsSchema.VerifySql);

        // 20261007.001 的门禁只查「期望列存在」，多出的两列不影响它。
        await ExecuteNonQueryAsync(main, StoreReceiptProfileReleaseSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 贺卡填报供应商与批次三列_依赖原表_可重复执行_权限码只入库一次且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 原表不存在：拒绝执行，提示先跑基线。
        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.ApplySql));
        Assert.Equal(52400, missingTable.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql));
        Assert.Equal(52400, missingVerify.Number);

        // 迁移前形态：基线建出的旧表（含一行历史数据）与同列的权限表桩。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.SeasonalCardRemainingSubmission
            (
                SubmissionGuid nvarchar(50) NOT NULL PRIMARY KEY,
                StoreCode nvarchar(50) NOT NULL,
                CatalogGuid nvarchar(50) NOT NULL,
                CardType int NOT NULL,
                PriceOption int NOT NULL,
                UnitPrice decimal(18,2) NOT NULL,
                SeasonYear int NOT NULL,
                RemainingQuantity int NOT NULL,
                SubmittedAt datetime2 NOT NULL,
                IsDeleted bit NOT NULL
            );
            INSERT dbo.SeasonalCardRemainingSubmission
                (SubmissionGuid, StoreCode, CatalogGuid, CardType, PriceOption, UnitPrice, SeasonYear, RemainingQuantity, SubmittedAt, IsDeleted)
            VALUES (N's-1', N'1013', N'c-1', 1, 1, 1.00, 2026, 30, SYSUTCDATETIME(), 0);
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(50) NOT NULL PRIMARY KEY,
                Code nvarchar(100) NOT NULL,
                Name nvarchar(100) NOT NULL,
                Category nvarchar(100) NOT NULL,
                Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL,
                UpdatedAt datetime2 NULL,
                UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL
            );
            """);
        // 缺列时门禁报 52401。
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql));
        Assert.Equal(52401, beforeApply.Number);

        await ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql);
        // 重复执行是空操作：权限码只入库一次，历史行保留且新列为 NULL。
        await ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'SeasonalCards.Remaining.ViewAllStores') <> 1
                THROW 52410, 'ViewAllStores permission should be inserted exactly once.', 1;
            IF (SELECT COUNT(*) FROM dbo.SeasonalCardRemainingSubmission WHERE SubmissionGuid = N's-1' AND RemainingQuantity = 30
                AND LocalSupplierCode IS NULL AND SupplierName IS NULL AND BatchGuid IS NULL) <> 1
                THROW 52411, 'Existing submission row was changed.', 1;
            """);

        // 索引缺失被门禁识别（被索引覆盖的列也只有先删索引才能改，下面的漂移用例依赖这一步）。
        await ExecuteNonQueryAsync(main,
            "DROP INDEX IX_SeasonalCardRemainingSubmission_Year_Type_Store ON dbo.SeasonalCardRemainingSubmission;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql));
        Assert.Equal(52401, missingIndex.Number);

        // 列宽漂移（LocalSupplierCode 64 → 50）与可空性漂移（BatchGuid → NOT NULL）都被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardRemainingSubmission ALTER COLUMN LocalSupplierCode nvarchar(50) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql));
        Assert.Equal(52401, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardRemainingSubmission ALTER COLUMN LocalSupplierCode nvarchar(64) NULL;");

        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.SeasonalCardRemainingSubmission SET BatchGuid = N'b' WHERE BatchGuid IS NULL;
            ALTER TABLE dbo.SeasonalCardRemainingSubmission ALTER COLUMN BatchGuid nvarchar(50) NOT NULL;
            """);
        var nullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql));
        Assert.Equal(52401, nullable.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardRemainingSubmission ALTER COLUMN BatchGuid nvarchar(50) NULL;");

        // 列改回后重跑迁移把索引补回来，门禁通过。
        await ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SeasonalCardSupplierBatchSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 贺卡成本价表_预填五个进价_重复执行不覆盖改动_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.VerifySql));
        Assert.Equal(53320, missing.Number);

        await ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.SeasonalCardCostPrice WHERE IsDeleted = 0) <> 5
                THROW 53390, 'Five confirmed costs should be seeded.', 1;
            IF NOT EXISTS (SELECT 1 FROM dbo.SeasonalCardCostPrice WHERE LocalSupplierCode = N'244' AND PriceOption = 1 AND UnitCost = 0.465)
                THROW 53391, 'Cost should keep three decimals.', 1;
            UPDATE dbo.SeasonalCardCostPrice SET UnitCost = 1.13 WHERE LocalSupplierCode = N'220' AND PriceOption = 3;
            DELETE FROM dbo.SeasonalCardCostPrice WHERE LocalSupplierCode = N'250';
            """);

        // 表已存在：重复执行不改回用户改过的值，也不补回删掉的行。
        await ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.SeasonalCardCostPrice) <> 4
                THROW 53392, 'Re-run should not seed again.', 1;
            IF NOT EXISTS (SELECT 1 FROM dbo.SeasonalCardCostPrice WHERE LocalSupplierCode = N'220' AND PriceOption = 3 AND UnitCost = 1.13)
                THROW 53393, 'Re-run should not overwrite edited cost.', 1;
            """);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_SeasonalCardCostPrice_Supplier_Price ON dbo.SeasonalCardCostPrice;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.VerifySql));
        Assert.Equal(53321, missingIndex.Number);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardCostPrice ALTER COLUMN UnitCost decimal(18,2) NOT NULL;");
        var scale = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SeasonalCardCostPriceSchema.VerifySql));
        Assert.Equal(53320, scale.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 客显广告版式三列_依赖原表_可重复执行_旧广告回填Any_约束生效且InitTables空操作并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 原表不存在：拒绝执行，提示先跑基线。
        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql));
        Assert.Equal(52402, missingTable.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52402, missingVerify.Number);

        // 迁移前形态：基线建出的旧广告表（与加列前实体一致）与一行历史广告。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.Advertisement
            (
                Id nvarchar(200) NOT NULL PRIMARY KEY,
                Title nvarchar(200) NOT NULL,
                Description nvarchar(1000) NULL,
                MediaType nvarchar(20) NOT NULL,
                MediaUrl nvarchar(1000) NOT NULL,
                ThumbnailUrl nvarchar(1000) NULL,
                ObjectKey nvarchar(500) NOT NULL,
                OriginalFileName nvarchar(255) NOT NULL,
                ContentType nvarchar(100) NOT NULL,
                FileSize bigint NOT NULL,
                EffectiveStart datetime NOT NULL,
                EffectiveEnd datetime NOT NULL,
                IsEnabled bit NOT NULL,
                SortOrder int NOT NULL,
                CreatedAt datetime NOT NULL,
                CreatedBy nvarchar(200) NULL,
                UpdatedAt datetime NULL,
                UpdatedBy nvarchar(200) NULL,
                IsDeleted bit NOT NULL
            );
            INSERT dbo.Advertisement
                (Id, Title, MediaType, MediaUrl, ObjectKey, OriginalFileName, ContentType, FileSize,
                 EffectiveStart, EffectiveEnd, IsEnabled, SortOrder, CreatedAt, IsDeleted)
            VALUES (N'ad-1', N'Old', N'Image', N'https://cdn/ad-1.jpg', N'ads/2026/ad-1.jpg', N'ad-1.jpg', N'image/jpeg', 100,
                    '2026-01-01', '2026-12-31', 1, 1, '2026-01-01', 0);
            """);
        // 缺列时门禁报 52403。
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, beforeApply.Number);

        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);
        // 重复执行是空操作；历史广告按默认值回填 Any，宽高为 NULL。
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.Advertisement WHERE Id = N'ad-1' AND Orientation = N'Any'
                AND MediaWidth IS NULL AND MediaHeight IS NULL) <> 1
                THROW 52410, 'Existing advertisement should be backfilled as Any.', 1;
            IF (SELECT COUNT(*) FROM sys.default_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.Advertisement')
                AND parent_column_id = COLUMNPROPERTY(OBJECT_ID(N'dbo.Advertisement'), N'Orientation', 'ColumnId')) <> 1
                THROW 52411, 'Orientation should have exactly one default constraint.', 1;
            """);

        // CHECK 约束只放行三种取值；不写版式的新行取默认值 Any。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.Advertisement
                (Id, Title, MediaType, MediaUrl, ObjectKey, OriginalFileName, ContentType, FileSize,
                 EffectiveStart, EffectiveEnd, IsEnabled, SortOrder, CreatedAt, IsDeleted, Orientation, MediaWidth, MediaHeight)
            VALUES (N'ad-2', N'Portrait', N'Image', N'https://cdn/ad-2.jpg', N'ads/2026/ad-2.jpg', N'ad-2.jpg', N'image/jpeg', 100,
                    '2026-01-01', '2026-12-31', 1, 1, '2026-01-01', 0, N'Portrait', 1080, 1920);
            INSERT dbo.Advertisement
                (Id, Title, MediaType, MediaUrl, ObjectKey, OriginalFileName, ContentType, FileSize,
                 EffectiveStart, EffectiveEnd, IsEnabled, SortOrder, CreatedAt, IsDeleted)
            VALUES (N'ad-3', N'Default', N'Image', N'https://cdn/ad-3.jpg', N'ads/2026/ad-3.jpg', N'ad-3.jpg', N'image/jpeg', 100,
                    '2026-01-01', '2026-12-31', 1, 1, '2026-01-01', 0);
            IF (SELECT Orientation FROM dbo.Advertisement WHERE Id = N'ad-3') <> N'Any'
                THROW 52412, 'New advertisement without orientation should default to Any.', 1;
            """);
        var invalidOrientation = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main,
            "UPDATE dbo.Advertisement SET Orientation = N'Square' WHERE Id = N'ad-1';"));
        Assert.Equal(547, invalidOrientation.Number);

        // POS API 启动对广告表执行 CodeFirst.InitTables：列与约束已与实体一致时必须是空操作，
        // 不得新增/替换默认约束、改列定义或动到 CHECK，门禁仍然通过。
        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.HBweb.Advertisement, BlazorApp.Shared.Models.HBweb.AdvertisementStore>();
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.HBweb.Advertisement, BlazorApp.Shared.Models.HBweb.AdvertisementStore>();
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM sys.default_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.Advertisement')
                AND parent_column_id = COLUMNPROPERTY(OBJECT_ID(N'dbo.Advertisement'), N'Orientation', 'ColumnId')) <> 1
                THROW 52413, 'InitTables should not add another default constraint.', 1;
            IF (SELECT COUNT(*) FROM sys.check_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.Advertisement')) <> 1
                THROW 52414, 'InitTables should not touch check constraints.', 1;
            IF (SELECT COUNT(*) FROM dbo.Advertisement) <> 3
                THROW 52415, 'InitTables should not touch existing rows.', 1;
            """);
        // 用实体读写：未赋值的新广告按实体默认值写入 Any，宽高可空。
        await mainDb.Insertable(new BlazorApp.Shared.Models.HBweb.Advertisement
        {
            Id = "ad-4",
            Title = "Entity",
            MediaType = "Image",
            MediaUrl = "https://cdn/ad-4.jpg",
            ObjectKey = "ads/2026/ad-4.jpg",
            OriginalFileName = "ad-4.jpg",
            ContentType = "image/jpeg",
            FileSize = 100,
            EffectiveStart = new DateTime(2026, 1, 1),
            EffectiveEnd = new DateTime(2026, 12, 31),
            CreatedAt = new DateTime(2026, 1, 1),
        }).ExecuteCommandAsync();
        var portrait = await mainDb.Queryable<BlazorApp.Shared.Models.HBweb.Advertisement>()
            .FirstAsync(item => item.Id == "ad-2");
        Assert.Equal("Portrait", portrait.Orientation);
        Assert.Equal(1080, portrait.MediaWidth);
        Assert.Equal(1920, portrait.MediaHeight);
        var entityDefault = await mainDb.Queryable<BlazorApp.Shared.Models.HBweb.Advertisement>()
            .FirstAsync(item => item.Id == "ad-4");
        Assert.Equal("Any", entityDefault.Orientation);
        Assert.Null(entityDefault.MediaWidth);

        // CHECK 约束缺失被门禁识别，重跑迁移补回。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Advertisement DROP CONSTRAINT CK_Advertisement_Orientation;");
        var missingCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, missingCheck.Number);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);

        // 未受信任的 CHECK（NOCHECK 重新启用）同样被门禁识别。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement NOCHECK CONSTRAINT CK_Advertisement_Orientation;
            ALTER TABLE dbo.Advertisement CHECK CONSTRAINT CK_Advertisement_Orientation;
            """);
        var untrustedCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, untrustedCheck.Number);
        await ExecuteNonQueryAsync(main,
            "ALTER TABLE dbo.Advertisement WITH CHECK CHECK CONSTRAINT CK_Advertisement_Orientation;");
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);

        // 同名 CHECK 但放宽了取值范围：门禁按规范化定义精确比对识别；迁移不改写已有同名约束。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement DROP CONSTRAINT CK_Advertisement_Orientation;
            ALTER TABLE dbo.Advertisement WITH CHECK ADD CONSTRAINT CK_Advertisement_Orientation
                CHECK (Orientation IN (N'Landscape', N'Portrait', N'Any', N'Square'));
            """);
        var widenedCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, widenedCheck.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement DROP CONSTRAINT CK_Advertisement_Orientation;
            """);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);

        // 默认约束被换成匿名约束或默认值漂移：门禁识别；重跑迁移只把匿名约束换回具名约束。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement DROP CONSTRAINT DF_Advertisement_Orientation;
            ALTER TABLE dbo.Advertisement ADD DEFAULT (N'Any') FOR Orientation;
            """);
        var anonymousDefault = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, anonymousDefault.Number);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);

        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement DROP CONSTRAINT DF_Advertisement_Orientation;
            ALTER TABLE dbo.Advertisement ADD CONSTRAINT DF_Advertisement_Orientation DEFAULT (N'Landscape') FOR Orientation;
            """);
        var wrongDefault = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, wrongDefault.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.Advertisement DROP CONSTRAINT DF_Advertisement_Orientation;
            ALTER TABLE dbo.Advertisement ADD CONSTRAINT DF_Advertisement_Orientation DEFAULT (N'Any') FOR Orientation;
            """);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);

        // 宽高列类型漂移（int → bigint）与可空性漂移（→ NOT NULL）都被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Advertisement ALTER COLUMN MediaWidth bigint NULL;");
        var widthType = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, widthType.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Advertisement ALTER COLUMN MediaWidth int NULL;");

        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.Advertisement SET MediaHeight = 1 WHERE MediaHeight IS NULL;
            ALTER TABLE dbo.Advertisement ALTER COLUMN MediaHeight int NOT NULL;
            """);
        var heightNullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, heightNullable.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Advertisement ALTER COLUMN MediaHeight int NULL;");
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 临时权限授权表_可重复执行不丢数据_权限码只入库一次_到期不能早于授予_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync(int expectedNumber) => Assert.Equal(expectedNumber, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.VerifySql))).Number);

        await AssertVerifyFailsAsync(54995);
        // 权限表不存在时迁移照样能跑（只是不插权限）。
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);

        // 实体与表对得上：用 SqlSugar 真写一行再读回来。
        var mainDb = databases.CreateMainContext().Db;
        await mainDb.Insertable(new BlazorApp.Shared.Models.TemporaryAccessGrant
        {
            GrantGuid = "grant-1",
            UserGuid = "user-1",
            StoreCode = "1042",
            FeatureKey = "product-query",
            ValidFrom = new DateTime(2026, 12, 7),
            ExpiresOn = new DateTime(2026, 12, 9),
            GrantedAtUtc = new DateTime(2026, 12, 7, 1, 2, 3),
            GrantedByUserGuid = "manager-1",
            GrantedByName = "Manager",
        }).ExecuteCommandAsync();
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.ApplySql);
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.ApplySql);
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.VerifySql);
        var stored = Assert.Single(await mainDb.Queryable<BlazorApp.Shared.Models.TemporaryAccessGrant>()
            .Where(grant => grant.UserGuid == "user-1" && grant.ExpiresOn >= new DateTime(2026, 12, 9))
            .ToListAsync());
        Assert.Equal(new DateTime(2026, 12, 9), stored.ExpiresOn);
        Assert.Null(stored.RevokedAtUtc);
        Assert.Equal(1, await mainDb.Ado.GetIntAsync(
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Users.GrantTemporaryAccess' AND IsDeleted = 0"));

        // 到期早于授予写不进去（547 = 违反约束）。
        Assert.Equal(547, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.TemporaryAccessGrant (GrantGuid, UserGuid, StoreCode, FeatureKey, ValidFrom, ExpiresOn, GrantedAtUtc, GrantedByUserGuid, GrantedByName)
            VALUES (N'grant-2', N'user-1', N'1042', N'packing', '2026-12-07', '2026-12-06', SYSUTCDATETIME(), N'm', N'm');
            """))).Number);

        // 索引、约束和列宽漂移都被门禁识别；索引丢了重跑迁移能补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_TemporaryAccessGrant_User ON dbo.TemporaryAccessGrant;");
        await AssertVerifyFailsAsync(54997);
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.ApplySql);
        await ExecuteNonQueryAsync(main, TemporaryAccessGrantSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.TemporaryAccessGrant DROP CONSTRAINT CK_TemporaryAccessGrant_Dates;");
        await AssertVerifyFailsAsync(54997);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.TemporaryAccessGrant ALTER COLUMN FeatureKey nvarchar(20) NOT NULL;");
        await AssertVerifyFailsAsync(54996);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 充气商品清单新表_可重复执行不丢数据_真实服务加入移除再加入_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync(int expectedNumber) => Assert.Equal(expectedNumber, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, PosBalloonInflationItemSchema.VerifySql))).Number);

        await AssertVerifyFailsAsync(53340);
        await ExecuteNonQueryAsync(main, PosBalloonInflationItemSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosBalloonInflationItemSchema.VerifySql);

        var db = databases.CreateMainContext().Db;
        db.CodeFirst.InitTables<Product, HBLocalSupplier>();
        await db.Insertable(new Product { ProductCode = "P-1", ItemNumber = "L307+", ProductName = "Balloon bunch" }).ExecuteCommandAsync();
        var service = new BlazorApp.Api.Services.PosSettings.PosBalloonItemService(db, TimeProvider.System);
        var admin = new BlazorApp.Api.Services.PosSettings.PosSettingsActor("admin", true, []);

        // 查找用到的去空格、转大写在真实 SQL Server 上能翻译；L307 查不到 L307+。
        var lookup = (await service.LookupAsync(admin, new() { ItemNumbers = [" l307+ ", "L307"] }, default)).Data!;
        Assert.Equal("P-1", Assert.Single(lookup[0].Matches).ProductCode);
        Assert.Empty(lookup[1].Matches);

        Assert.Equal(1, (await service.AddAsync(admin, new() { ProductCodes = ["P-1"] }, default)).Data!.AddedCount);
        Assert.True((await service.RemoveAsync(admin, new() { ProductCode = "P-1" }, default)).Success);
        Assert.Empty((await service.ListAsync(default)).Data!);
        Assert.Equal(1, (await service.AddAsync(admin, new() { ProductCodes = ["P-1"] }, default)).Data!.AddedCount);
        await ExecuteNonQueryAsync(main, PosBalloonInflationItemSchema.ApplySql);
        Assert.Equal("L307+", Assert.Single((await service.ListAsync(default)).Data!).ItemNumber);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosBalloonInflationItem DROP CONSTRAINT PK_PosBalloonInflationItem;");
        await AssertVerifyFailsAsync(53342);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosBalloonInflationItem ALTER COLUMN ProductName nvarchar(50) NULL;");
        await AssertVerifyFailsAsync(53341);
    }

    [SchemaMigrationSqlServerFact]
    public async Task WPF推送规则两张表_可重复执行不丢数据_真实服务保存匹配删除_唯一索引兜底_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync(int expectedNumber) => Assert.Equal(expectedNumber, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.VerifySql))).Number);

        await AssertVerifyFailsAsync(53350);
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.VerifySql);

        var mainContext = databases.CreateMainContext();
        var posmContext = databases.CreatePosmContext();
        var db = mainContext.Db;
        db.CodeFirst.InitTables<
            BlazorApp.Shared.Models.HBweb.WpfAppRelease,
            BlazorApp.Shared.Models.HBweb.WpfUpdatePolicy,
            BlazorApp.Shared.Models.HBweb.WpfUpdatePolicyTarget,
            Store>();
        posmContext.Db.CodeFirst.InitTables<POSM_设备注册信息表>();
        var releaseService = new WpfAppReleaseService(
            db, NullLogger<WpfAppReleaseService>.Instance, posmDb: posmContext.Db);
        var service = new WpfAppReleaseTargetingService(releaseService, mainContext, posmContext);
        foreach (var version in new[] { "1.0.0", "1.1.0", "1.2.0" })
        {
            Assert.True((await releaseService.CreateReleaseAsync(new()
            {
                Channel = "production",
                Version = version,
                FileName = $"hbpos-{version}.exe",
                FileSize = 100,
                Sha256 = new string('a', 64),
                DownloadUrl = $"https://example.test/wpf/hbpos-{version}.exe",
                InstallerType = "exe",
            }, "tester")).Success);
        }
        await db.Insertable(new Store { StoreGUID = "store-bri", StoreCode = "BRI", StoreName = "Brisbane", IsActive = true, CreatedAt = DateTime.UtcNow }).ExecuteCommandAsync();
        async Task<int> AddDeviceAsync(string hardwareId, string? appVersion) => await posmContext.Db.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = hardwareId,
            系统设备编号 = $"POS-{hardwareId}",
            分店代码 = "BRI",
            设备类型 = "POS",
            设备系统 = "Windows",
            设备状态 = (int)DeviceStatus.启用,
            设备授权码 = $"auth-{hardwareId}",
            应用版本 = appVersion,
            创建时间 = DateTime.UtcNow,
        }).ExecuteReturnIdentityAsync();
        var pinned = await AddDeviceAsync("a1", "1.0.0");
        await AddDeviceAsync("a2", "1.2.0");
        Assert.True((await service.SetPolicyAsync(new()
        {
            Channel = "production", TargetVersion = "1.1.0", MinimumSupportedVersion = "1.0.0",
        }, "admin")).Success);

        // 真实 SQL Server 上保存、列表（含机器名单的子查询）、匹配都能跑通。
        var storeRule = await service.SaveRuleAsync("production", null, new()
        {
            Name = "Brisbane", TargetVersion = "1.2.0", MinimumSupportedVersion = "1.0.0",
            TargetScope = "stores", TargetStoreGuids = ["STORE-BRI"],
        }, "admin");
        Assert.True(storeRule.Success, storeRule.Message);
        var deviceRule = await service.SaveRuleAsync("production", null, new()
        {
            Name = "钉住一台", TargetVersion = "1.0.0", MinimumSupportedVersion = "1.0.0",
            TargetScope = "devices", TargetDeviceRegistrationIds = [pinned],
        }, "admin");
        Assert.True(deviceRule.Success, deviceRule.Message);
        var list = (await service.GetRulesAsync("production")).Data!;
        Assert.Equal(new[] { "钉住一台", "Brisbane" }, list.Rules.Select(rule => rule.Name).ToArray());
        Assert.Equal(1, list.Rules[0].Stats!.Latest);
        Assert.Equal(1, list.Rules[1].Stats!.Latest);
        Assert.Equal(0, list.DefaultPolicyStats!.Total);
        Assert.False((await service.CheckUpdateAsync("production", "1.0.0", "a1", "auth-a1")).Data!.UpdateAvailable);
        Assert.Equal("1.2.0", (await service.CheckUpdateAsync("production", "1.0.0", "a2", "auth-a2")).Data!.TargetVersion);
        var conflict = await service.SaveRuleAsync("production", null, new()
        {
            Name = "重复", TargetVersion = "1.1.0", MinimumSupportedVersion = "1.0.0",
            TargetScope = "stores", TargetStoreGuids = ["store-bri"],
        }, "admin");
        Assert.Equal("WPF_RULE_TARGET_CONFLICT", conflict.Code);

        // 绕过服务直接写：同一渠道同一家分店 / 同一台机器的第二条目标被唯一索引拦住；二选一约束拦住两头都空。
        var otherRuleId = Guid.NewGuid();
        Assert.Equal(2601, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main,
            $"INSERT INTO dbo.WpfUpdateRuleTarget (Id, RuleId, Channel, StoreGuid, DeviceRegistrationId, CreatedAtUtc) VALUES (NEWID(), '{otherRuleId}', N'production', N'store-bri', NULL, SYSUTCDATETIME());"))).Number);
        Assert.Equal(2601, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main,
            $"INSERT INTO dbo.WpfUpdateRuleTarget (Id, RuleId, Channel, StoreGuid, DeviceRegistrationId, CreatedAtUtc) VALUES (NEWID(), '{otherRuleId}', N'production', NULL, {pinned}, SYSUTCDATETIME());"))).Number);
        Assert.Equal(547, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main,
            $"INSERT INTO dbo.WpfUpdateRuleTarget (Id, RuleId, Channel, StoreGuid, DeviceRegistrationId, CreatedAtUtc) VALUES (NEWID(), '{otherRuleId}', N'production', NULL, NULL, SYSUTCDATETIME());"))).Number);
        // 另一个渠道不受影响。
        await ExecuteNonQueryAsync(main,
            $"INSERT INTO dbo.WpfUpdateRuleTarget (Id, RuleId, Channel, StoreGuid, DeviceRegistrationId, CreatedAtUtc) VALUES (NEWID(), '{otherRuleId}', N'preview', N'store-bri', NULL, SYSUTCDATETIME());");

        // 重复执行迁移不丢已有规则。
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.VerifySql);
        Assert.Equal(2, (await service.GetRulesAsync("production")).Data!.Rules.Count);
        Assert.True((await service.DeleteRuleAsync("production", deviceRule.Data!.Id, false, "admin")).Success);
        Assert.Equal("1.2.0", (await service.CheckUpdateAsync("production", "1.0.0", "a1", "auth-a1")).Data!.TargetVersion);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_WpfUpdateRuleTarget_Channel_StoreGuid ON dbo.WpfUpdateRuleTarget;");
        await AssertVerifyFailsAsync(53353);
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WpfUpdateRuleSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WpfUpdateRule ALTER COLUMN Name nvarchar(50) NOT NULL;");
        await AssertVerifyFailsAsync(53351);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店库存四张表_可重复执行不丢数据_重复入库和重复撤销写不进去_取消过的授权不加回_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) =>
            (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, sql))).Number;
        Assert.Equal(53360, await ErrorAsync(StoreInventorySchema.VerifySql));
        // 权限表不存在时也能跑，补建以后门禁要拦住缺码。
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreInventorySchema.VerifySql);

        var db = databases.CreateMainContext().Db;
        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53366, await ErrorAsync(StoreInventorySchema.VerifySql));
        foreach (var name in new[] { "StoreManager", "Order", "WarehouseManager", "StoreStaff", "Admin" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        async Task<string[]> GrantsAsync() =>
            (await db.Queryable<SysRolePermission>().Where(grant => grant.PermissionCode.StartsWith("Inventory.")).ToListAsync())
                .Select(grant => $"{grant.RoleGuid}:{grant.PermissionCode}:{grant.IsDeleted}")
                .Order(StringComparer.Ordinal)
                .ToArray();
        // 店员不授：打卡上班后按角色自动可用，下班就收回。
        Assert.Equal(
            [
                "Order:Inventory.Receive:False", "Order:Inventory.View:False",
                "StoreManager:Inventory.Receive:False", "StoreManager:Inventory.View:False",
                "WarehouseManager:Inventory.Manage:False",
            ],
            await GrantsAsync());
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1 WHERE RoleGuid = N'Order';");

        // 四个实体都真写一行，再重复执行两遍迁移。
        var at = new DateTime(2027, 1, 1, 3, 30, 0);
        await db.Insertable(new StoreStock
        {
            StoreCode = "1013", ProductCode = "P1", SetCodeId = "", Source = StoreStockSources.Predicted, Quantity = 16m,
            PredictedQuantity = 16m, PredictedConfidence = StoreStockConfidences.Credible, AverageDailySales = 1.1429m, DaysOfCover = 14m,
            LastReceivedAt = at, LastReceivedQuantity = 24m, IsActive = true, CreatedAtUtc = at, UpdatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreStockSetting
        {
            StoreCode = "1013", IsEnabled = true, EnabledDate = new DateTime(2026, 12, 15), AutoReceiveOnSign = true,
            AutoReceiveInvoiceDays = 7, CreatedAtUtc = at, UpdatedAtUtc = at, UpdatedByName = "Amy",
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreStockSetChildDailySales
        {
            StoreCode = "1013", SalesDate = new DateTime(2026, 12, 20), ProductCode = "SET", SetCodeId = "", Quantity = 2m,
            CandidatesJson = "[{\"c\":[\"SET-01\",\"SET-02\"],\"q\":2}]",
        }).ExecuteCommandAsync();
        StoreStockMovement Movement(string guid, int type = StoreStockMovementTypes.SupplierInvoice, string line = "line-1", string? reverses = null) => new()
        {
            MovementGuid = guid, BatchGuid = "batch-1", StoreCode = "1013", ProductCode = "P1", SetCodeId = "", MovementType = type,
            Quantity = reverses == null ? 24m : -24m, OccurredAtUtc = at, EffectiveAt = at, SourceGuid = "doc-1", SourceLineGuid = line,
            Method = StoreStockReceiveMethods.Manual, OperatorName = "Amy", IsReversal = reverses != null, ReversesMovementGuid = reverses,
        };
        await db.Insertable(Movement("m-1")).ExecuteCommandAsync();
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreInventorySchema.VerifySql);

        var stock = await db.Queryable<StoreStock>().SingleAsync();
        Assert.Equal((16m, 1.1429m, 14m, at), (stock.Quantity, stock.AverageDailySales, stock.DaysOfCover, stock.LastReceivedAt!.Value));
        Assert.Equal(new DateTime(2026, 12, 15), (await db.Queryable<StoreStockSetting>().SingleAsync()).EnabledDate);
        Assert.Contains("SET-02", (await db.Queryable<StoreStockSetChildDailySales>().SingleAsync()).CandidatesJson);
        // 管理员取消过的授权，重跑迁移不会加回来；权限码也只有一份。
        Assert.Equal(
            [
                "Order:Inventory.Receive:True", "Order:Inventory.View:True",
                "StoreManager:Inventory.Receive:False", "StoreManager:Inventory.View:False",
                "WarehouseManager:Inventory.Manage:False",
            ],
            await GrantsAsync());
        Assert.Equal(3, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code LIKE N'Inventory.%';"));

        // 进货单同一行第二笔生效的入库写不进去；仓库订单可以分几次签收，不受限制。
        async Task<int> DuplicateAsync(StoreStockMovement movement) =>
            Assert.IsType<SqlException>((await Assert.ThrowsAnyAsync<Exception>(
                () => db.Insertable(movement).ExecuteCommandAsync())).GetBaseException()).Number;
        Assert.Equal(2601, await DuplicateAsync(Movement("m-2")));
        await db.Insertable(Movement("m-3", StoreStockMovementTypes.WarehouseOrder, "line-9")).ExecuteCommandAsync();
        await db.Insertable(Movement("m-4", StoreStockMovementTypes.WarehouseOrder, "line-9")).ExecuteCommandAsync();
        // 撤销之后可以再入一次；同一笔第二条反向记录写不进去。
        await db.Insertable(Movement("m-5", reverses: "m-1")).ExecuteCommandAsync();
        Assert.Equal(2601, await DuplicateAsync(Movement("m-6", reverses: "m-1")));
        await ExecuteNonQueryAsync(main, "SET QUOTED_IDENTIFIER ON; UPDATE dbo.StoreStockMovement SET IsReversed = 1 WHERE MovementGuid = N'm-1';");
        await db.Insertable(Movement("m-7")).ExecuteCommandAsync();

        foreach (var (drift, error) in new[]
        {
            ("DROP INDEX UX_StoreStockMovement_ActiveInvoiceLine ON dbo.StoreStockMovement;", 53364),
            ("DROP INDEX UX_StoreStockMovement_Reverses ON dbo.StoreStockMovement;", 53365),
            ("DROP INDEX CX_StoreStockMovement_Store_Product ON dbo.StoreStockMovement;", 53363),
            ("DROP INDEX IX_StoreStockSetChildDailySales_Product ON dbo.StoreStockSetChildDailySales;", 53363),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            Assert.Equal(error, await ErrorAsync(StoreInventorySchema.VerifySql));
            await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
            await ExecuteNonQueryAsync(main, StoreInventorySchema.VerifySql);
        }
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockMovement ALTER COLUMN Note nvarchar(50) NULL;");
        Assert.Equal(53361, await ErrorAsync(StoreInventorySchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockMovement ALTER COLUMN Note nvarchar(300) NULL;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockSetting DROP CONSTRAINT PK_StoreStockSetting;");
        Assert.Equal(53362, await ErrorAsync(StoreInventorySchema.VerifySql));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店盘点五张表_可重复执行不丢数据_一个区域一张进行中的单_重复录入和登记写不进去_取消过的授权不加回_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) =>
            (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, sql))).Number;
        Assert.Equal(53370, await ErrorAsync(StoreStocktakeSchema.VerifySql));

        // 生产的顺序：第 1 批的表先在，里面已经有启用过的店；再跑这一条。
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        var db = databases.CreateMainContext().Db;
        var at = new DateTime(2027, 1, 1, 3, 30, 0);
        await db.Insertable(new StoreStockSetting
        {
            StoreCode = "1013", IsEnabled = true, EnabledDate = new DateTime(2026, 12, 15), AutoReceiveInvoiceDays = 7,
            CreatedAtUtc = at, UpdatedAtUtc = at, UpdatedByName = "Amy",
        }).ExecuteCommandAsync();
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.VerifySql);

        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53375, await ErrorAsync(StoreStocktakeSchema.VerifySql));
        foreach (var name in new[] { "StoreManager", "Order", "WarehouseManager", "StoreStaff", "Admin" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
        async Task<string[]> GrantsAsync() =>
            (await db.Queryable<SysRolePermission>().Where(grant => grant.PermissionCode.StartsWith("Inventory.")).ToListAsync())
                .Select(grant => $"{grant.RoleGuid}:{grant.PermissionCode}:{grant.IsDeleted}")
                .Order(StringComparer.Ordinal)
                .ToArray();
        // 仓库经理不授（不替分店盘点）；店员不授：打卡上班后按角色自动可用，下班就收回。
        Assert.Equal(
            [
                "Order:Inventory.Adjust:False", "Order:Inventory.Count:False",
                "StoreManager:Inventory.Adjust:False", "StoreManager:Inventory.Count:False",
            ],
            await GrantsAsync());
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1 WHERE RoleGuid = N'Order';");

        // 五个实体都真写一行，再重复执行两遍迁移。
        await db.Insertable(new StoreStockArea
        {
            AreaGuid = "area-1", StoreCode = "1013", Name = "过道 3", SortOrder = 1, IsActive = true, DeactivatedAt = at, LastCountedAt = at,
            LastCountGuid = "count-1", CreatedAtUtc = at, UpdatedAtUtc = at, UpdatedByName = "Lily",
        }).ExecuteCommandAsync();
        StoreStockCount Count(
            string guid, string? area = "area-1", int status = StoreStockCountStatuses.InProgress, string counter = "u-lily") => new()
        {
            CountGuid = guid, StoreCode = "1013", AreaGuid = area, AreaName = "过道 3", Status = status, StartedAtUtc = at, StartedAt = at,
            CounterUserGuid = counter, CounterName = "Lily", OverQuantity = 1.25m, UpdatedAtUtc = at,
        };
        await db.Insertable(Count("count-1")).ExecuteCommandAsync();
        StoreStockCountLine Line(string guid, string setCodeId = "") => new()
        {
            LineGuid = guid, CountGuid = "count-1", StoreCode = "1013", AreaGuid = "area-1", ProductCode = "P1", SetCodeId = setCodeId,
            ShelfQuantity = 10m, BoxQuantity = 24m, BoxCount = 2, CountedAt = at, CountedAtUtc = at, CountedByName = "Lily", AreaClosedAt = at,
            SalesBeforeOnDay = 1m, SalesAfterOnDay = 2m, OtherAreaQuantity = 3m, OtherAreaDetail = "[]", CountedQuantity = 37m,
            SystemQuantity = 38m, SystemSource = StoreStockSources.Predicted, SystemCountedAt = at, PredictedQuantity = 38m,
            PredictedConfidence = StoreStockConfidences.Credible, Difference = -1m, UnitCost = 2.1234m,
            EntriesJson = new string('x', 9000), CreatedAtUtc = at, UpdatedAtUtc = at,
        };
        await db.Insertable(Line("line-1")).ExecuteCommandAsync();
        StoreStockCountUnclaimed Unclaimed(string guid, string entryId) => new()
        {
            UnclaimedGuid = guid, CountGuid = "count-1", StoreCode = "1013", Code = "9300000000000", Quantity = 3m, PhotoKey = "k", Note = "n",
            Status = StoreStockUnclaimedStatuses.Pending, EntryId = entryId, CreatedAtUtc = at, CreatedByName = "Lily",
        };
        await db.Insertable(Unclaimed("u-1", "entry-1")).ExecuteCommandAsync();
        StoreStockAdjustment Adjustment(string guid, string requestId, string setCodeId = "") => new()
        {
            AdjustmentGuid = guid, StoreCode = "1013", MovementType = StoreStockMovementTypes.WriteOff, ProductCode = "P1", SetCodeId = setCodeId,
            Quantity = 2m, Reason = StoreStockAdjustReasons.Damaged, Note = "n", PhotoKeys = "a\nb", UnitCost = 1.2345m, OccurredAtUtc = at,
            EffectiveAt = at, OperatorUserGuid = "u-lily", OperatorName = "Lily", RequestId = requestId, MovementGuid = "m-1",
        };
        await db.Insertable(Adjustment("a-1", "request-1")).ExecuteCommandAsync();
        await db.Updateable<StoreStockCountThreshold>().SetColumns(row => row.CountLargeQuantity == 5m).Where(row => row.StoreCode == "1013").ExecuteCommandAsync();
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.VerifySql);

        Assert.Equal("过道 3", (await db.Queryable<StoreStockArea>().SingleAsync()).Name);
        Assert.Equal(1.25m, (await db.Queryable<StoreStockCount>().SingleAsync()).OverQuantity);
        var line = await db.Queryable<StoreStockCountLine>().SingleAsync();
        Assert.Equal((9000, 2.1234m, at), (line.EntriesJson!.Length, line.UnitCost!.Value, line.AreaClosedAt!.Value));
        Assert.Equal("9300000000000", (await db.Queryable<StoreStockCountUnclaimed>().SingleAsync()).Code);
        Assert.Equal(1.2345m, (await db.Queryable<StoreStockAdjustment>().SingleAsync()).UnitCost);
        // 第 1 批的设置行原样还在，新列改过的值也没丢；第 1 批的门禁照样过。
        Assert.Equal(new DateTime(2026, 12, 15), (await db.Queryable<StoreStockSetting>().SingleAsync()).EnabledDate);
        var threshold = await db.Queryable<StoreStockCountThreshold>().SingleAsync();
        Assert.Equal((5m, null), (threshold.CountLargeQuantity, threshold.CountLargeAmount));
        await ExecuteNonQueryAsync(main, StoreInventorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreInventorySchema.VerifySql);
        // 标了删除的授权行，重跑迁移不会再插一条；权限码也只有一份。
        Assert.Contains("Order:Inventory.Count:True", await GrantsAsync());
        Assert.Equal(2, await ScalarIntAsync(
            main, "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code IN (N'Inventory.Count', N'Inventory.Adjust');"));

        async Task<int> DuplicateAsync<T>(T row) where T : class, new() =>
            Assert.IsType<SqlException>((await Assert.ThrowsAnyAsync<Exception>(
                () => db.Insertable(row).ExecuteCommandAsync())).GetBaseException()).Number;
        // 一个区域第二张进行中的单写不进去，提交过的不受限制；单品盘点（不分区域）是每人一张。
        Assert.Equal(2601, await DuplicateAsync(Count("count-2")));
        await db.Insertable(Count("count-3", status: StoreStockCountStatuses.Submitted)).ExecuteCommandAsync();
        await db.Insertable(Count("count-4", area: null)).ExecuteCommandAsync();
        Assert.Equal(2601, await DuplicateAsync(Count("count-5", area: null)));
        await db.Insertable(Count("count-5", area: null, status: StoreStockCountStatuses.Submitted)).ExecuteCommandAsync();
        await db.Insertable(Count("count-6", area: null, counter: "u-sam")).ExecuteCommandAsync();
        // 一张单里一格只有一行，套装不同子项各一行；同一次录入、同一次登记只有一条。
        Assert.Equal(2601, await DuplicateAsync(Line("line-2")));
        await db.Insertable(Line("line-3", "SET-01")).ExecuteCommandAsync();
        Assert.Equal(2601, await DuplicateAsync(Unclaimed("u-2", "entry-1")));
        Assert.Equal(2601, await DuplicateAsync(Adjustment("a-2", "request-1")));
        await db.Insertable(Adjustment("a-3", "request-1", "SET-01")).ExecuteCommandAsync();
        Assert.Equal(2601, await DuplicateAsync(new StoreStockArea { AreaGuid = "area-2", StoreCode = "1013", Name = "过道 3", CreatedAtUtc = at, UpdatedAtUtc = at }));

        foreach (var (drift, error) in new[]
        {
            ("DROP INDEX UX_StoreStockCount_OpenArea ON dbo.StoreStockCount;", 53374),
            ("DROP INDEX UX_StoreStockCount_OpenSingle ON dbo.StoreStockCount;", 53374),
            ("DROP INDEX CX_StoreStockCountLine_Count_Product ON dbo.StoreStockCountLine;", 53373),
            ("DROP INDEX IX_StoreStockCountLine_Store_Product ON dbo.StoreStockCountLine;", 53373),
            ("DROP INDEX CX_StoreStockCount_Store_Started ON dbo.StoreStockCount;", 53373),
            ("DROP INDEX UX_StoreStockAdjustment_Store_Request ON dbo.StoreStockAdjustment;", 53373),
            ("ALTER TABLE dbo.StoreStockSetting DROP COLUMN CountLargeAmount;", 53371),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            Assert.Equal(error, await ErrorAsync(StoreStocktakeSchema.VerifySql));
            await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, StoreStocktakeSchema.VerifySql);
        }
        // 重算要读的列没带在索引里：几家店同时提交会互相等死，门禁要拦住。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX IX_StoreStockCountLine_Store_Product ON dbo.StoreStockCountLine;
            CREATE INDEX IX_StoreStockCountLine_Store_Product ON dbo.StoreStockCountLine (StoreCode, ProductCode, SetCodeId, CountedAt) INCLUDE (LineGuid);
            """);
        Assert.Equal(53373, await ErrorAsync(StoreStocktakeSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_StoreStockCountLine_Store_Product ON dbo.StoreStockCountLine;");
        await ExecuteNonQueryAsync(main, StoreStocktakeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockAdjustment ALTER COLUMN Note nvarchar(50) NULL;");
        Assert.Equal(53371, await ErrorAsync(StoreStocktakeSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockAdjustment ALTER COLUMN Note nvarchar(300) NULL;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreStockCount DROP CONSTRAINT PK_StoreStockCount;");
        Assert.Equal(53372, await ErrorAsync(StoreStocktakeSchema.VerifySql));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 订货推荐八张表_可重复执行不丢数据_取消过的授权不加回_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) =>
            (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, sql))).Number;
        Assert.Equal(53380, await ErrorAsync(StoreReorderSchema.VerifySql));
        // 权限表不存在时也能跑，补建以后门禁要拦住缺码。
        await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReorderSchema.VerifySql);

        var db = databases.CreateMainContext().Db;
        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53384, await ErrorAsync(StoreReorderSchema.VerifySql));
        foreach (var name in new[] { "StoreManager", "Order", "WarehouseManager", "StoreStaff", "Admin" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
        async Task<string[]> GrantsAsync() =>
            (await db.Queryable<SysRolePermission>().Where(grant => grant.PermissionCode == "Inventory.Reorder").ToListAsync())
                .Select(grant => $"{grant.RoleGuid}:{grant.IsDeleted}")
                .Order(StringComparer.Ordinal)
                .ToArray();
        // 只授店长和订货账号：店员靠打卡上班，总部靠「管理分店库存」。
        Assert.Equal(["Order:False", "StoreManager:False"], await GrantsAsync());
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1 WHERE RoleGuid = N'Order';");

        // 八个实体都真写一行（四位小数、日期列、两个空串的联合主键都用上），再重复执行两遍迁移。
        var at = new DateTime(2027, 1, 2, 18, 0, 0);
        var day = new DateTime(2027, 1, 3);
        await db.Insertable(new StoreReorderSuggestion
        {
            StoreCode = "1013", ProductCode = "P1", SupplierCode = "112", RunDate = day, Status = StoreReorderStatuses.Due,
            StockQuantity = 4m, StockSource = StoreStockSources.Counted, LastCountedAt = at, Sales28Days = 42m, LastYearSales28Days = 56m,
            RecentDailySales = 1.5m, LastYearDailySales = 2m, YearOverYearRatio = 0.8333m, ForecastDailySales = 1.5833m,
            CoverDays = 28, LeadSafetyDays = 14, DaysOfCover = 2.53m, OnOrderQuantity = 0m, OnOrderDate = day.AddDays(-3),
            TargetQuantity = 44.33m, MinOrderQuantity = 12, SuggestedQuantity = 48, PurchasePrice = 2.5125m, RetailPrice = 9.99m, CreatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreReorderRun
        {
            StoreCode = "1013", RunDate = day, Status = StoreReorderRunStatuses.Succeeded, Trigger = StoreReorderRunTriggers.Scheduled,
            AttemptCount = 1, StartedAtUtc = at, CompletedAtUtc = at.AddSeconds(3), DurationMs = 3000, SuggestionCount = 1, OpportunityCount = 1,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreReorderPlacedOrder
        {
            PlacedOrderGuid = "po-1", StoreCode = "1013", SupplierCode = "112", PlacedDate = day, ExpiresDate = day.AddDays(30),
            Status = StoreReorderPlacedOrderStatuses.Open, LineCount = 1, TotalQuantity = 48m, Note = "电话下的单",
            CreatedByUserGuid = "u-lily", CreatedByName = "Lily", CreatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreReorderPlacedOrderLine
        {
            LineGuid = "pol-1", PlacedOrderGuid = "po-1", StoreCode = "1013", ProductCode = "P1", Quantity = 48m, IsOpen = true,
        }).ExecuteCommandAsync();
        await db.Insertable(new LocalSupplierReorderSetting
        {
            SupplierCode = "112", StoreCode = "", OrderCycleDays = 14, LeadTimeDays = 7, SafetyDays = 7, MinOrderAmount = 500m,
            UpdatedByName = "Amy", UpdatedAtUtc = at,
        }).ExecuteCommandAsync();
        // 供应商和分店都是空串的那一行放「别店好卖」的门槛。
        await db.Insertable(new LocalSupplierReorderSetting
        {
            SupplierCode = "", StoreCode = "", OpportunityMinStores = 8, OpportunityMinAverageSales = 14m, OpportunityDismissDays = 90,
            UpdatedByName = "Amy", UpdatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreReorderOpportunity
        {
            StoreCode = "1013", ProductCode = "X1", SupplierCode = "112", RunDate = day, Status = StoreReorderOpportunityStatuses.Recommended,
            SellingStoreCount = 8, AverageStoreSales28Days = 42m, AverageStoreDailySales = 1.5m, StoreScaleFactor = 1.2m, CoverDays = 28,
            MinOrderQuantity = 12, FirstOrderQuantity = 60, LastYearForwardRatio = 0.9512m, PurchasePrice = 2.5m, RetailPrice = 9.99m,
            Rank = 1, CreatedAtUtc = at, UpdatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new StoreReorderDismissal
        {
            DismissalGuid = "d-1", StoreCode = "1013", ProductCode = "X2", Reason = "卖不动", ExpiresDate = day.AddDays(90), IsActive = true,
            CreatedByUserGuid = "u-lily", CreatedByName = "Lily", CreatedAtUtc = at,
        }).ExecuteCommandAsync();
        await db.Insertable(new ProductOrderInner
        {
            ProductCode = "P1", HistoryQuantity = 12, Source = ProductOrderInnerSources.SupplierInvoice, OrderLineCount = 5, MatchedLineCount = 3,
            InvoiceLineCount = 5, ManualQuantity = 6, ManualByName = "Amy", ManualAtUtc = at, EffectiveQuantity = 6, UpdatedAtUtc = at,
        }).ExecuteCommandAsync();
        await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReorderSchema.VerifySql);

        var suggestion = await db.Queryable<StoreReorderSuggestion>().SingleAsync();
        Assert.Equal(
            (day, 0.8333m, 1.5833m, 2.5125m, 44.33m, 48, at),
            (suggestion.RunDate, suggestion.YearOverYearRatio!.Value, suggestion.ForecastDailySales, suggestion.PurchasePrice!.Value,
                suggestion.TargetQuantity, suggestion.SuggestedQuantity, suggestion.LastCountedAt!.Value));
        Assert.Equal(day.AddDays(-3), suggestion.OnOrderDate);
        Assert.Equal(3000, (await db.Queryable<StoreReorderRun>().SingleAsync()).DurationMs);
        Assert.Equal(day.AddDays(30), (await db.Queryable<StoreReorderPlacedOrder>().SingleAsync()).ExpiresDate);
        Assert.True((await db.Queryable<StoreReorderPlacedOrderLine>().SingleAsync()).IsOpen);
        Assert.Equal(2, await db.Queryable<LocalSupplierReorderSetting>().CountAsync());
        var opportunity = await db.Queryable<StoreReorderOpportunity>().SingleAsync();
        Assert.Equal((1.2m, 0.9512m, 60), (opportunity.StoreScaleFactor, opportunity.LastYearForwardRatio!.Value, opportunity.FirstOrderQuantity));
        Assert.Equal(day.AddDays(90), (await db.Queryable<StoreReorderDismissal>().SingleAsync()).ExpiresDate);
        Assert.Equal(6, (await db.Queryable<ProductOrderInner>().SingleAsync()).EffectiveQuantity);
        // 管理员取消过的授权，重跑迁移不会加回来；权限码也只有一份。
        Assert.Equal(["Order:True", "StoreManager:False"], await GrantsAsync());
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Inventory.Reorder';"));

        // 一家店一个商品只有一行建议、一天只有一行重算记录。
        async Task<int> DuplicateAsync(Func<Task> insert) =>
            Assert.IsType<SqlException>((await Assert.ThrowsAnyAsync<Exception>(insert)).GetBaseException()).Number;
        Assert.Equal(2627, await DuplicateAsync(() => db.Insertable(new StoreReorderSuggestion
        {
            StoreCode = "1013", ProductCode = "P1", SupplierCode = "112", RunDate = day, Status = StoreReorderStatuses.CanWait, CreatedAtUtc = at,
        }).ExecuteCommandAsync()));
        Assert.Equal(2627, await DuplicateAsync(() => db.Insertable(new StoreReorderRun
        {
            StoreCode = "1013", RunDate = day, Status = StoreReorderRunStatuses.Failed, Trigger = StoreReorderRunTriggers.Manual,
            StartedAtUtc = at, CompletedAtUtc = at,
        }).ExecuteCommandAsync()));

        foreach (var drift in new[]
        {
            "DROP INDEX IX_StoreReorderSuggestion_Supplier ON dbo.StoreReorderSuggestion;",
            "DROP INDEX IX_StoreReorderOpportunity_Supplier ON dbo.StoreReorderOpportunity;",
            "DROP INDEX IX_StoreReorderPlacedOrder_Store ON dbo.StoreReorderPlacedOrder;",
            "DROP INDEX IX_StoreReorderPlacedOrderLine_Order ON dbo.StoreReorderPlacedOrderLine;",
            "DROP INDEX IX_StoreReorderPlacedOrderLine_Open ON dbo.StoreReorderPlacedOrderLine;",
            "DROP INDEX IX_StoreReorderDismissal_Store_Product ON dbo.StoreReorderDismissal;",
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            Assert.Equal(53383, await ErrorAsync(StoreReorderSchema.VerifySql));
            await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
            await ExecuteNonQueryAsync(main, StoreReorderSchema.VerifySql);
        }
        await ExecuteNonQueryAsync(main, "DELETE FROM dbo.HbwebSysPermissions WHERE Code = N'Inventory.Reorder';");
        Assert.Equal(53384, await ErrorAsync(StoreReorderSchema.VerifySql));
        await ExecuteNonQueryAsync(main, StoreReorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreReorderSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReorderRun ALTER COLUMN ErrorMessage nvarchar(50) NULL;");
        Assert.Equal(53381, await ErrorAsync(StoreReorderSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReorderRun ALTER COLUMN ErrorMessage nvarchar(1000) NULL;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReorderOpportunity ALTER COLUMN StoreScaleFactor decimal(18, 2) NOT NULL;");
        Assert.Equal(53381, await ErrorAsync(StoreReorderSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreReorderOpportunity ALTER COLUMN StoreScaleFactor decimal(18, 4) NOT NULL;");
        await ExecuteNonQueryAsync(main, StoreReorderSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ProductOrderInner DROP CONSTRAINT PK_ProductOrderInner;");
        Assert.Equal(53382, await ErrorAsync(StoreReorderSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.StoreReorderDismissal;");
        Assert.Equal(53380, await ErrorAsync(StoreReorderSchema.VerifySql));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 收银屏消息五张表_可重复执行不丢数据_幂等键过滤唯一_权限码只入库一次_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync(int expectedNumber) => Assert.Equal(expectedNumber, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql))).Number);

        await AssertVerifyFailsAsync(53210);
        // 权限表不存在时迁移照样能跑（只是不插权限）。
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);
        // 权限表在、权限码还没入库：门禁拦住。
        await AssertVerifyFailsAsync(53215);

        // 实体与表对得上：五个实体都用 SqlSugar 真写一行再读回来。
        var mainDb = databases.CreateMainContext().Db;
        var sentAt = new DateTime(2026, 12, 9, 3, 0, 0);
        await mainDb.Insertable(new BlazorApp.Shared.Models.PosScreenMessage
        {
            Id = "m-1",
            StoreCode = "1042",
            TargetAllDevices = false,
            Body = "今天下班前把促销牌换掉",
            IsUrgent = true,
            AckMode = "any",
            ExpiresAtUtc = sentAt.AddHours(10),
            SenderUserId = "user-1",
            SenderName = "Amy",
            CreatedAtUtc = sentAt,
            ClientRequestId = "req-1",
        }).ExecuteCommandAsync();
        await mainDb.Insertable(new BlazorApp.Shared.Models.PosScreenMessageDevice { MessageId = "m-1", DeviceCode = "POS_1042_0001" })
            .ExecuteCommandAsync();
        await mainDb.Insertable(new BlazorApp.Shared.Models.PosScreenMessageImage
        {
            Id = "i-1",
            ObjectKey = "pos-messages/202612/i1.jpg",
            ContentType = "image/jpeg",
            SizeBytes = 5L * 1024 * 1024,
            SortOrder = 0,
            UploadedBy = "user-1",
            CreatedAtUtc = sentAt,
        }).ExecuteCommandAsync();
        // 回执由 POS API 写：不带 MinimizeCount / SenderNotifiedAtUtc 也能插入，默认 0 / NULL。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PosScreenMessageReceipt (MessageId, DeviceCode, StoreCode, DeviceSystem, DeliveredAtUtc)
            VALUES (N'm-1', N'POS_1042_0001', N'1042', N'Windows', '2026-12-09T03:05:00');
            """);
        await mainDb.Insertable(new BlazorApp.Shared.Models.PosScreenMessageClient
        {
            DeviceCode = "POS_1042_0001",
            StoreCode = "1042",
            DeviceSystem = "Windows",
            AppVersion = "1.0.121",
            FirstSeenAtUtc = sentAt,
            LastSeenAtUtc = sentAt,
        }).ExecuteCommandAsync();

        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql);

        var message = await mainDb.Queryable<BlazorApp.Shared.Models.PosScreenMessage>().SingleAsync();
        Assert.Equal(sentAt.AddHours(10), message.ExpiresAtUtc);
        Assert.Null(message.RevokedAtUtc);
        Assert.True(message.IsUrgent);
        var receipt = await mainDb.Queryable<BlazorApp.Shared.Models.PosScreenMessageReceipt>().SingleAsync();
        Assert.Equal(0, receipt.MinimizeCount);
        Assert.Null(receipt.AckedAtUtc);
        Assert.Null(receipt.SenderNotifiedAtUtc);
        Assert.Equal(5L * 1024 * 1024, (await mainDb.Queryable<BlazorApp.Shared.Models.PosScreenMessageImage>().SingleAsync()).SizeBytes);
        Assert.Equal("POS_1042_0001", (await mainDb.Queryable<BlazorApp.Shared.Models.PosScreenMessageDevice>().SingleAsync()).DeviceCode);
        Assert.Equal("1.0.121", (await mainDb.Queryable<BlazorApp.Shared.Models.PosScreenMessageClient>().SingleAsync()).AppVersion);
        Assert.Equal(2, await mainDb.Ado.GetIntAsync(
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code IN (N'PosMessages.View', N'PosMessages.Send') AND IsDeleted = 0"));
        Assert.Equal(1, await mainDb.Ado.GetIntAsync(
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'PosMessages.Send' AND Category = N'POS 管理' AND Name = N'发送收银屏消息'"));

        // 服务里的两种条件更新在真 SQL Server 上也成立：认领图片（MessageId IS NULL 才能挂）、撤回（只记第一次）。
        DateTime? expiresAt = sentAt.AddHours(11);
        Assert.Equal(1, await mainDb.Updateable<BlazorApp.Shared.Models.PosScreenMessageImage>()
            .SetColumns(item => new BlazorApp.Shared.Models.PosScreenMessageImage
            {
                MessageId = "m-1",
                DownloadUrl = "https://example.invalid/i1.jpg",
                DownloadUrlExpiresAtUtc = expiresAt,
            })
            .Where(item => item.Id == "i-1" && item.MessageId == null)
            .ExecuteCommandAsync());
        Assert.Equal(0, await mainDb.Updateable<BlazorApp.Shared.Models.PosScreenMessageImage>()
            .SetColumns(item => new BlazorApp.Shared.Models.PosScreenMessageImage { MessageId = "m-2" })
            .Where(item => item.Id == "i-1" && item.MessageId == null)
            .ExecuteCommandAsync());

        // 发送幂等：同一个 ClientRequestId 第二条写不进去（2601 = 唯一索引冲突）；为空的可以有多条。
        const string insertMessage = """
            INSERT dbo.PosScreenMessage (Id, StoreCode, TargetAllDevices, Body, IsUrgent, AckMode, ExpiresAtUtc, SenderUserId, SenderName, CreatedAtUtc, ClientRequestId)
            VALUES (N'{0}', N'1042', 1, N'x', 0, N'{1}', SYSUTCDATETIME(), N'u', N'u', SYSUTCDATETIME(), {2});
            """;
        Assert.Equal(2601, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, string.Format(insertMessage, "m-2", "each", "N'req-1'")))).Number);
        await ExecuteNonQueryAsync(main, string.Format(insertMessage, "m-3", "each", "NULL"));
        await ExecuteNonQueryAsync(main, string.Format(insertMessage, "m-4", "any", "NULL"));
        // 确认方式只能是 any / each（547 = 违反约束）。
        Assert.Equal(547, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, string.Format(insertMessage, "m-5", "all", "NULL")))).Number);
        // 同一条消息同一台设备只有一行回执（2627 = 主键冲突）。
        Assert.Equal(2627, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PosScreenMessageReceipt (MessageId, DeviceCode, StoreCode, DeliveredAtUtc)
            VALUES (N'm-1', N'POS_1042_0001', N'1042', SYSUTCDATETIME());
            """))).Number);

        // 索引、约束、列宽、权限码漂移都被门禁识别；索引丢了重跑迁移能补回，数据不丢。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_PosScreenMessageReceipt_Notify ON dbo.PosScreenMessageReceipt;");
        await AssertVerifyFailsAsync(53214);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql);
        // 幂等索引被换成不带过滤条件的普通索引：同样拦住。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_PosScreenMessage_ClientRequestId ON dbo.PosScreenMessage;
            CREATE NONCLUSTERED INDEX UX_PosScreenMessage_ClientRequestId ON dbo.PosScreenMessage (ClientRequestId);
            """);
        await AssertVerifyFailsAsync(53214);
        await ExecuteNonQueryAsync(main, """
            SET QUOTED_IDENTIFIER ON;
            DROP INDEX UX_PosScreenMessage_ClientRequestId ON dbo.PosScreenMessage;
            CREATE UNIQUE NONCLUSTERED INDEX UX_PosScreenMessage_ClientRequestId ON dbo.PosScreenMessage (ClientRequestId) WHERE ClientRequestId IS NOT NULL;
            """);
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 1 WHERE Code = N'PosMessages.View';");
        await AssertVerifyFailsAsync(53215);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 0 WHERE Code = N'PosMessages.View';");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosScreenMessage DROP CONSTRAINT CK_PosScreenMessage_AckMode;");
        await AssertVerifyFailsAsync(53213);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosScreenMessage ADD CONSTRAINT CK_PosScreenMessage_AckMode CHECK (AckMode IN (N'any', N'each'));");
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.PosScreenMessageClient DROP CONSTRAINT PK_PosScreenMessageClient;
            ALTER TABLE dbo.PosScreenMessageClient ADD CONSTRAINT PK_PosScreenMessageClient PRIMARY KEY CLUSTERED (DeviceCode, StoreCode);
            """);
        await AssertVerifyFailsAsync(53212);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosScreenMessageImage ALTER COLUMN DownloadUrl nvarchar(500) NULL;");
        await AssertVerifyFailsAsync(53211);
        Assert.Equal(3, await mainDb.Ado.GetIntAsync("SELECT COUNT(*) FROM dbo.PosScreenMessage"));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 群聊权限码_权限表不存在也能跑_只入库一次_缺码或被软删都会被门禁拦住()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync() => Assert.Equal(53220, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, ChatPermissionSchema.VerifySql))).Number);

        await ExecuteNonQueryAsync(main, ChatPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatPermissionSchema.VerifySql);

        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<SysPermission>();
        await AssertVerifyFailsAsync();

        await ExecuteNonQueryAsync(main, ChatPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatPermissionSchema.VerifySql);
        var rows = await mainDb.Queryable<SysPermission>().ToListAsync();
        Assert.Equal(
            ["Chat.Admin", "Chat.Intercom", "Chat.ManageMembers", "Chat.ManageStoreGroup", "Chat.Use"],
            rows.Select(row => row.Code).Order(StringComparer.Ordinal));
        Assert.All(rows, row => Assert.Equal("群聊", row.Category));

        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 1 WHERE Code = N'Chat.Intercom';");
        await AssertVerifyFailsAsync();
    }

    [SchemaMigrationSqlServerFact]
    public async Task 群聊通话权限码_权限表不存在也能跑_只入库一次_缺码或被软删都会被门禁拦住()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync() => Assert.Equal(53222, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, ChatCallPermissionSchema.VerifySql))).Number);

        await ExecuteNonQueryAsync(main, ChatCallPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatCallPermissionSchema.VerifySql);

        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<SysPermission>();
        await AssertVerifyFailsAsync();

        await ExecuteNonQueryAsync(main, ChatCallPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatCallPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ChatCallPermissionSchema.VerifySql);
        var row = Assert.Single(await mainDb.Queryable<SysPermission>().ToListAsync());
        Assert.Equal(("Chat.Call", "群聊"), (row.Code, row.Category));

        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 1 WHERE Code = N'Chat.Call';");
        await AssertVerifyFailsAsync();
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店重新开箱权限码_权限表不存在也能跑_只入库一次_缺码或被软删都会被门禁拦住()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync() => Assert.Equal(53310, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.VerifySql))).Number);

        await ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.VerifySql);

        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<SysPermission>();
        await AssertVerifyFailsAsync();

        await ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePackingReopenPermissionSchema.VerifySql);
        var row = Assert.Single(await mainDb.Queryable<SysPermission>().ToListAsync());
        Assert.Equal(("StorePacking.Reopen", "分店管理"), (row.Code, row.Category));

        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 1 WHERE Code = N'StorePacking.Reopen';");
        await AssertVerifyFailsAsync();
    }

    [SchemaMigrationSqlServerFact]
    public async Task 邮件迁移_三张表约束与索引真实生效_可重复执行_权限码补齐_结构漂移被门禁拦住()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> VerifyErrorAsync() => (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql))).Number;
        async Task<int> InsertErrorAsync(string sql) => (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, sql))).Number;

        Assert.Equal(53240, await VerifyErrorAsync());

        // 权限表不存在时迁移也能跑（权限码部分跳过），再补建权限表后门禁要拦住缺码。
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql);
        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<SysPermission>();
        Assert.Equal(53245, await VerifyErrorAsync());
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql);
        var rows = await mainDb.Queryable<SysPermission>().ToListAsync();
        Assert.Equal(["Mail.Manage", "Mail.PersonalUse", "Mail.StoreUse"], rows.Select(r => r.Code).Order(StringComparer.Ordinal));
        Assert.All(rows, row => Assert.Equal("邮件", row.Category));

        const string columns = "[Id],[Kind],[StoreCode],[OwnerUserGuid],[Address],[EncryptedPassword],[Status],[CreatedAtUtc],[CreatedBy],[UpdatedAtUtc],[UpdatedBy]";
        string Insert(string id, string kind, string? store, string? owner, string address, string status = "active") =>
            $"INSERT INTO dbo.MailAccount ({columns}) VALUES (N'{id}',N'{kind}',{(store is null ? "NULL" : $"N'{store}'")}," +
            $"{(owner is null ? "NULL" : $"N'{owner}'")},N'{address}',N'enc',N'{status}',SYSUTCDATETIME(),N't',SYSUTCDATETIME(),N't');";
        await ExecuteNonQueryAsync(main, Insert("a1", "store", "S001", null, "s001@x.com"));
        await ExecuteNonQueryAsync(main, Insert("a2", "personal", null, "u1", "amy@x.com"));
        // 唯一：同一家店 / 同一个人 / 同一个地址（不区分大小写）都只能一条；kind 与归属字段必须对得上；状态只能是三值之一。
        Assert.Equal(2601, await InsertErrorAsync(Insert("a3", "store", "S001", null, "other@x.com")));
        Assert.Equal(2601, await InsertErrorAsync(Insert("a4", "personal", null, "u1", "other@x.com")));
        Assert.Equal(2601, await InsertErrorAsync(Insert("a5", "store", "S002", null, "S001@X.com")));
        Assert.Equal(547, await InsertErrorAsync(Insert("a6", "store", null, "u2", "n1@x.com")));
        Assert.Equal(547, await InsertErrorAsync(Insert("a7", "personal", "S009", null, "n2@x.com")));
        Assert.Equal(547, await InsertErrorAsync(Insert("a8", "store", "S003", null, "n3@x.com", "weird")));

        string Job(string id, string request) =>
            "INSERT INTO dbo.MailSendJob ([Id],[AccountId],[ClientRequestId],[SenderUserGuid],[SenderName],[ToAddresses],[Subject]," +
            "[AttachmentCount],[Status],[SentCopySaved],[CreatedAtUtc]) " +
            $"VALUES (N'{id}',N'a1',N'{request}',N'u1',N'Amy',N'b@x.com',N'Hi',0,N'sending',0,SYSUTCDATETIME());";
        await ExecuteNonQueryAsync(main, Job("j1", "req-1"));
        Assert.Equal(2601, await InsertErrorAsync(Job("j2", "req-1"))); // 发送幂等由数据库兜底
        await ExecuteNonQueryAsync(main, Job("j3", "req-2"));

        // 结构漂移：丢掉发送幂等索引 / 少一列，门禁都要拦住。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_MailSendJob_Request ON dbo.MailSendJob;");
        Assert.Equal(53244, await VerifyErrorAsync());
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MailAccountPreference DROP COLUMN [Signature];");
        Assert.Equal(53241, await VerifyErrorAsync());
    }

    [SchemaMigrationSqlServerFact]
    public async Task 邮件一人多邮箱迁移_已有数据不动_可重复执行_旧版门禁照样通过()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) => (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, sql))).Number;
        string Insert(string id, string owner, string address) =>
            "INSERT INTO dbo.MailAccount ([Id],[Kind],[OwnerUserGuid],[Address],[EncryptedPassword],[Status],[CreatedAtUtc],[CreatedBy],[UpdatedAtUtc],[UpdatedBy]) " +
            $"VALUES (N'{id}',N'personal',N'{owner}',N'{address}',N'enc',N'active',SYSUTCDATETIME(),N't',SYSUTCDATETIME(),N't');";

        // 生产现状：先只有旧迁移，一个人只能有一条。
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, Insert("a1", "u1", "amy@x.com"));
        Assert.Equal(2601, await ErrorAsync(Insert("a2", "u1", "amy2@x.com")));
        Assert.Equal(53246, await ErrorAsync(MailMultiPersonalSchema.VerifySql));

        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.VerifySql);

        // 同一个人可以接第二个；同一个地址仍然只能接一次，换个人也不行。
        await ExecuteNonQueryAsync(main, Insert("a2", "u1", "amy2@x.com"));
        Assert.Equal(2601, await ErrorAsync(Insert("a3", "u1", "amy@x.com")));
        Assert.Equal(2601, await ErrorAsync(Insert("a4", "u2", "amy@x.com")));

        // 有人接了两个以后，上一版主 API 的启动门禁仍然通过；旧迁移重跑也不会把索引改回去。
        await ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 邮件分店共用邮箱迁移_已有数据不动_可重复执行_旧版门禁照样通过()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) => (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, sql))).Number;
        string Store(string id, string store, string address) =>
            "INSERT INTO dbo.MailAccount ([Id],[Kind],[StoreCode],[Address],[EncryptedPassword],[Status],[CreatedAtUtc],[CreatedBy],[UpdatedAtUtc],[UpdatedBy]) " +
            $"VALUES (N'{id}',N'store',N'{store}',N'{address}',N'enc',N'active',SYSUTCDATETIME(),N't',SYSUTCDATETIME(),N't');";
        string Personal(string id, string owner, string address) =>
            "INSERT INTO dbo.MailAccount ([Id],[Kind],[OwnerUserGuid],[Address],[EncryptedPassword],[Status],[CreatedAtUtc],[CreatedBy],[UpdatedAtUtc],[UpdatedBy]) " +
            $"VALUES (N'{id}',N'personal',N'{owner}',N'{address}',N'enc',N'active',SYSUTCDATETIME(),N't',SYSUTCDATETIME(),N't');";

        // 生产现状：前两个邮件迁移都跑过，同一个地址只能有一条。
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.ApplySql);
        await ExecuteNonQueryAsync(main, Store("s1", "1013", "orion@x.com"));
        Assert.Equal(2601, await ErrorAsync(Store("s2", "1042", "orion@x.com")));
        Assert.Equal(53247, await ErrorAsync(MailStoreSharedAddressSchema.VerifySql));

        await ExecuteNonQueryAsync(main, MailStoreSharedAddressSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailStoreSharedAddressSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailStoreSharedAddressSchema.VerifySql);

        // 两家店可以共用一个地址，个人邮箱也可以和分店同地址；同一家店、同一个人仍然只能有一条。
        await ExecuteNonQueryAsync(main, Store("s2", "1042", "orion@x.com"));
        await ExecuteNonQueryAsync(main, Personal("p1", "u1", "orion@x.com"));
        Assert.Equal(2601, await ErrorAsync(Store("s3", "1013", "other@x.com")));
        Assert.Equal(2601, await ErrorAsync(Personal("p2", "u1", "orion@x.com")));

        // 有共用地址以后，旧迁移的门禁照样通过；旧迁移重跑也不会把索引改回去。
        await ExecuteNonQueryAsync(main, MailAccountSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MailMultiPersonalSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MailAccountSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MailStoreSharedAddressSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 群聊内部接口_真实SQLServer_目录_权限_在班_推送清理的查询都能执行()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var context = databases.CreateMainContext();
        var mainDb = context.Db;
        // 这些表不归本次迁移管，测试库里用 InitTables 现建。
        mainDb.CodeFirst.InitTables<User, Store, UserStore, Role>();
        mainDb.CodeFirst.InitTables<UserRole, SysRolePermission, SysUserPermission>();
        // 「在不在班」还要看店长录的计入工时，所以修改记录表也要有。
        mainDb.CodeFirst.InitTables<AttendancePunch, AttendancePunchAdjustment, UserLoginRestriction>();
        mainDb.CodeFirst.InitTables<AppNotification, AppPushDelivery>();
        var now = new DateTimeOffset(2026, 12, 7, 2, 0, 0, TimeSpan.Zero);
        await mainDb.Insertable(new Store { StoreGUID = "g-1042", StoreCode = "1042", StoreName = "Glendale", TimeZoneId = "Australia/Sydney" })
            .ExecuteCommandAsync();
        foreach (var id in new[] { "mia", "boss", "blocked" })
        {
            await mainDb.Insertable(new User { UserGUID = id, Username = id, FullName = id.ToUpperInvariant() }).ExecuteCommandAsync();
            await mainDb.Insertable(new UserStore { UserGUID = id, StoreGUID = "g-1042", IsPrimary = id == "boss" }).ExecuteCommandAsync();
        }

        await mainDb.Insertable(new UserLoginRestriction { UserGUID = "blocked", RestrictedAtUtc = now.UtcDateTime }).ExecuteCommandAsync();
        await mainDb.Insertable(new Role { RoleGUID = "r-1", RoleName = "StoreManager" }).ExecuteCommandAsync();
        await mainDb.Insertable(new UserRole { UserGUID = "boss", RoleGUID = "r-1" }).ExecuteCommandAsync();
        await mainDb.Insertable(new SysRolePermission { RoleGuid = "r-1", PermissionCode = "Chat.ManageMembers" }).ExecuteCommandAsync();
        foreach (var code in new[] { "chat.use", "Chat.Intercom" })
        {
            await mainDb.Insertable(new SysUserPermission { UserGuid = "mia", PermissionCode = code }).ExecuteCommandAsync();
        }

        await mainDb.Insertable(new AttendancePunch
        {
            PunchGuid = "in-1",
            UserGuid = "mia",
            StoreCode = "1042",
            WorkDate = new DateTime(2026, 12, 7),
            PunchType = "ClockIn",
            PunchTimeLocal = new DateTime(2026, 12, 7, 9, 0, 0),
            PunchTimeUtc = new DateTime(2026, 12, 6, 22, 0, 0),
        }).ExecuteCommandAsync();

        var accounts = new BlazorApp.Api.Features.Chat.ChatAccountReader(context);
        var clock = new PushTestClock(now.UtcDateTime);
        var directory = await new BlazorApp.Api.Features.Chat.ChatDirectoryService(context, accounts, clock).GetDirectoryAsync(default);
        Assert.Equal(["boss", "mia"], directory.Users.Select(user => user.UserGuid));
        Assert.Equal(["Chat.ManageMembers"], directory.Users[0].Permissions);
        Assert.True(Assert.Single(directory.Users[0].Stores).IsPrimary);
        Assert.Equal(["Chat.Use"], directory.Users[1].Permissions);

        // 收银库是空库、读不到订单表时按「没闭店」处理，正好一起验证。
        var closing = new BlazorApp.Api.Features.TemporaryAccess.StoreClosingStatusReader(
            databases.CreatePosmContext(),
            new Microsoft.Extensions.Caching.Memory.MemoryCache(new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions()),
            NullLogger<BlazorApp.Api.Features.TemporaryAccess.StoreClosingStatusReader>.Instance);
        var onShift = await new BlazorApp.Api.Features.Chat.ChatOnShiftService(context, accounts, closing, clock)
            .QueryAsync(["mia", "boss", "blocked"], default);
        Assert.Equal([true, false, false], onShift.Select(row => row.OnShift));
        Assert.Equal(("1042", "in-1", true), (onShift[0].StoreCode, onShift[0].ClockInPunchGuid, onShift[0].HasIntercomPermission));
        Assert.False(onShift[2].AccountEnabled);

        foreach (var (id, type, days) in new[] { ("old", AppNotificationTypes.ChatMessage, -8), ("new", AppNotificationTypes.ChatMessage, -6), ("other", AppNotificationTypes.Test, -8) })
        {
            var createdAt = now.UtcDateTime.AddDays(days);
            await mainDb.Insertable(new AppNotification { NotificationId = id, Type = type, Title = "t", Body = "b", CreatedAtUtc = createdAt, CreatedBy = "test" })
                .ExecuteCommandAsync();
            await mainDb.Insertable(new AppPushDelivery { DeliveryId = $"d-{id}", NotificationId = id, PushDeviceId = "p", UserGUID = "mia", NextAttemptAtUtc = createdAt, CreatedAtUtc = createdAt })
                .ExecuteCommandAsync();
        }

        var sender = new BlazorApp.Api.Features.Notifications.ExpoPushSender(
            context,
            new PushStubHttpClientFactory(new PushStubHandler(PushStubHandler.OkTicketsFor)),
            new PushOptionsMonitor(new BlazorApp.Api.Features.Notifications.ExpoPushOptions()),
            clock,
            NullLogger<BlazorApp.Api.Features.Notifications.ExpoPushSender>.Instance);
        Assert.Equal(1, await sender.CleanupChatMessagesAsync(default));
        Assert.Equal(["new", "other"], (await mainDb.Queryable<AppNotification>().Select(row => row.NotificationId).ToListAsync()).Order());
        Assert.Equal(["d-new", "d-other"], (await mainDb.Queryable<AppPushDelivery>().Select(row => row.DeliveryId).ToListAsync()).Order());
    }

    [SchemaMigrationSqlServerFact]
    public async Task 收银屏消息服务_真实SQLServer_并发重复提交只落一条_列表筛选_撤回_确认后只推一次()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, PosScreenMessageSchema.ApplySql);
        var mainDb = databases.CreateMainContext().Db;
        var posmDb = databases.CreatePosmContext().Db;
        // 分店表和设备登记表不归这次迁移管，测试库里用 InitTables 现建。
        mainDb.CodeFirst.InitTables<Store>();
        posmDb.CodeFirst.InitTables<POSM_设备注册信息表>();
        await mainDb.Insertable(new Store { StoreGUID = "g-1042", StoreCode = "1042", StoreName = "Glendale", TimeZoneId = "Australia/Sydney" })
            .ExecuteCommandAsync();
        foreach (var (code, system) in new[] { ("POS_1042_0001", "Windows"), ("POS_1042_0002", "AndroidTablet") })
        {
            await posmDb.Insertable(new POSM_设备注册信息表
            {
                设备硬件识别码 = $"hw-{code}",
                系统设备编号 = code,
                分店代码 = "1042",
                设备类型 = "POS",
                设备系统 = system,
                设备状态 = 1,
                设备授权码 = "auth",
            }).ExecuteCommandAsync();
        }

        var storage = new TencentCloudUploadService(
            Microsoft.Extensions.Options.Options.Create(new BlazorApp.Api.Models.TencentCloudSettings
            {
                SecretId = "id",
                SecretKey = "key",
                BucketName = "bucket",
                Region = "region",
            }),
            NullLogger<TencentCloudUploadService>.Instance,
            new HttpClient());
        // 每次新建一套上下文 = 各用各的数据库连接，和线上每个请求一个作用域一样。
        BlazorApp.Api.Services.PosMessages.PosMessageService CreateService() => new(
            databases.CreateMainContext(),
            databases.CreatePosmContext(),
            storage,
            TimeProvider.System,
            NullLogger<BlazorApp.Api.Services.PosMessages.PosMessageService>.Instance);
        var manager = new BlazorApp.Api.Services.PosMessages.PosMessageActor("user-1", "amy", "Amy Chen", false, ["1042"], true);
        BlazorApp.Shared.DTOs.SendPosMessageRequest Request(string clientRequestId, string ackMode) => new()
        {
            ClientRequestId = clientRequestId,
            StoreCode = "1042",
            TargetAllDevices = true,
            Body = "今天下班前把促销牌换掉",
            AckMode = ackMode,
            Expiry = "24h",
        };

        // 同一个 clientRequestId 六路并发提交：过滤唯一索引只放进一条，其余五路都拿到同一条消息，没有一路报错。
        // 主库连接默认带 WITH (NOLOCK)：幂等检查如果脏读，会读到别的请求还没提交、马上被唯一索引拒掉的行，
        // 把一条不存在的消息当成功返回——这里专门防它（服务里这几张表一律读已提交）。
        var results = await Task.WhenAll(Enumerable.Range(0, 6)
            .Select(_ => Task.Run(() => CreateService().SendAsync(manager, Request("req-race", "any"), default))));
        Assert.All(results, result => Assert.True(result.Success, result.Message));
        var messageId = Assert.Single(results.Select(result => result.Data!.Id).Distinct());
        Assert.Equal(1, await mainDb.Ado.GetIntAsync("SELECT COUNT(*) FROM dbo.PosScreenMessage"));
        Assert.Equal(2, results[0].Data!.Counts.Total);
        Assert.Equal("active", results[0].Data!.Status);

        var second = await CreateService().SendAsync(manager, Request("req-2", "each"), default);
        Assert.True(second.Success, second.Message);

        // POS API 写回执：第一条消息在一台设备上被确认。
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.PosScreenMessageReceipt (MessageId, DeviceCode, StoreCode, DeviceSystem, DeliveredAtUtc, AckedAtUtc, AckedByCashierName)
            VALUES (N'{messageId}', N'POS_1042_0001', N'1042', N'Windows', SYSUTCDATETIME(), SYSUTCDATETIME(), N'Bob');
            INSERT dbo.PosScreenMessageReceipt (MessageId, DeviceCode, StoreCode, DeviceSystem, DeliveredAtUtc)
            VALUES (N'{messageId}', N'POS_1042_0002', N'1042', N'AndroidTablet', SYSUTCDATETIME());
            """);
        var detail = (await CreateService().GetAsync(manager, messageId, default)).Data!;
        Assert.Equal("acked", detail.Status);
        Assert.Equal(["acked", "dismissedByPeer"], detail.Receipts.Select(item => item.State));
        Assert.Equal("Bob", detail.Receipts[0].AckedByCashierName);
        Assert.Equal("Glendale", detail.StoreName);

        // 列表：显示中 / 已结束在真 SQL Server 上的筛选与计数；撤回后进「已结束」。
        var active = (await CreateService().ListAsync(manager, "active", null, 1, 20, default)).Data!;
        Assert.Equal([second.Data!.Id], active.Items.Select(item => item.Id));
        var revoked = await CreateService().RevokeAsync(manager, second.Data.Id, default);
        Assert.True(revoked.Success, revoked.Message);
        Assert.Equal("revoked", revoked.Data!.Status);
        var ended = (await CreateService().ListAsync(manager, "ended", null, 1, 20, default)).Data!;
        Assert.Equal(2, ended.Total);
        Assert.Equal(
            new[] { messageId, second.Data.Id }.Order(),
            ended.Items.Select(item => item.Id).Order());
        Assert.Empty((await CreateService().ListAsync(manager, "active", null, 1, 20, default)).Data!.Items);
        Assert.Equal(2, (await CreateService().ListAsync(manager, null, "1042", 1, 1, default)).Data!.Total);
        Assert.Equal(
            BlazorApp.Api.Services.PosMessages.PosMessageErrorCodes.Forbidden,
            (await CreateService().GetAsync(manager with { StoreCodes = ["9999"] }, messageId, default)).ErrorCode);

        // 确认后推送给发送人：any 模式只推一次，推完写标记，再跑不重复。
        var publisher = new PosMessageRecordingPublisher();
        BlazorApp.Api.Services.PosMessages.PosMessageAckNotifier CreateNotifier() => new(
            databases.CreateMainContext(),
            publisher,
            TimeProvider.System,
            NullLogger<BlazorApp.Api.Services.PosMessages.PosMessageAckNotifier>.Instance);
        Assert.Equal(1, await CreateNotifier().RunOnceAsync(default));
        Assert.Equal(0, await CreateNotifier().RunOnceAsync(default));
        var notification = Assert.Single(publisher.Requests);
        Assert.Equal($"pos-message:ack:{messageId}", notification.DedupeKey);
        Assert.Equal(["user-1"], notification.Audience.UserGuids);
        Assert.Equal("POS_1042_0001", notification.Data!["deviceCode"]);
        Assert.Equal(1, await mainDb.Ado.GetIntAsync(
            "SELECT COUNT(*) FROM dbo.PosScreenMessageReceipt WHERE SenderNotifiedAtUtc IS NOT NULL"));
    }

    private sealed class PosMessageRecordingPublisher : BlazorApp.Api.Features.Notifications.INotificationPublisher
    {
        public List<BlazorApp.Api.Features.Notifications.NotificationPublishRequest> Requests { get; } = new();

        public Task<BlazorApp.Api.Features.Notifications.NotificationPublishResult> PublishAsync(
            BlazorApp.Api.Features.Notifications.NotificationPublishRequest request,
            CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            return Task.FromResult(new BlazorApp.Api.Features.Notifications.NotificationPublishResult(
                Guid.NewGuid().ToString("N"), 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(false);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 客显广告投放设备表_可重复执行_旧版POS的InitTables不影响_二选一约束_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task AssertVerifyFailsAsync(int expectedNumber) => Assert.Equal(expectedNumber, (await Assert.ThrowsAsync<SqlException>(
            () => ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.VerifySql))).Number);

        await AssertVerifyFailsAsync(54990);
        await ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.VerifySql);

        var mainDb = databases.CreateMainContext().Db;
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.HBweb.Advertisement, BlazorApp.Shared.Models.HBweb.AdvertisementStore>();
        await mainDb.Insertable(new BlazorApp.Shared.Models.HBweb.AdvertisementDeviceTarget
        {
            AdvertisementId = "ad-1",
            TargetDeviceSystems = ",AndroidTablet,",
        }).ExecuteCommandAsync();

        // 这就是投放设备不能做成广告表列的原因：SqlSugar 的 InitTables 会删掉实体里没有的列。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Advertisement ADD UnknownToPosApi nvarchar(100) NULL;");
        // 旧版 POS API 重启或回滚时只对这两张表跑 InitTables，独立表与已存的投放设备都不受影响。
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.HBweb.Advertisement, BlazorApp.Shared.Models.HBweb.AdvertisementStore>();
        await ExecuteNonQueryAsync(main, """
            IF COL_LENGTH(N'dbo.Advertisement', N'UnknownToPosApi') IS NOT NULL
                THROW 54993, 'InitTables no longer drops unknown columns; revisit why device targets live in their own table.', 1;
            IF (SELECT TargetDeviceSystems FROM dbo.AdvertisementDeviceTarget WHERE AdvertisementId = N'ad-1') <> N',AndroidTablet,'
                THROW 54994, 'POS API InitTables must not touch device targets.', 1;
            """);
        await ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.VerifySql);

        // 类型与单台恰好填一个：都填或都空都写不进去（547 = 违反约束）。
        foreach (var values in new[] { "N',Windows,', N',POS_1,'", "NULL, NULL" })
        {
            Assert.Equal(547, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(
                main,
                $"INSERT INTO dbo.AdvertisementDeviceTarget VALUES (N'ad-2', {values});"))).Number);
        }

        // 列宽、约束与主键漂移都被门禁识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AdvertisementDeviceTarget DROP CONSTRAINT CK_AdvertisementDeviceTarget_Mode;");
        await AssertVerifyFailsAsync(54992);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AdvertisementDeviceTarget ALTER COLUMN TargetDeviceCodes nvarchar(2000) NULL;");
        await AssertVerifyFailsAsync(54991);
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.AdvertisementDeviceTarget;");
        await ExecuteNonQueryAsync(main, AdvertisementDeviceTargetSchema.ApplySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AdvertisementDeviceTarget DROP CONSTRAINT PK_AdvertisementDeviceTarget;");
        await AssertVerifyFailsAsync(54992);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 通知平台两张表_可重复执行_幂等键唯一且允许多个空值_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql));
        Assert.Equal(52500, missing.Number);

        await ExecuteNonQueryAsync(main, AppNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AppNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql);

        // 没有幂等键的通知可以有多条；同一幂等键第二次写入被唯一索引拒绝。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.AppNotification (NotificationId, Type, Priority, Title, Body, CreatedAtUtc, CreatedBy)
            VALUES (N'n1', N'system.test', 0, N'T', N'B', SYSUTCDATETIME(), N'test'),
                   (N'n2', N'system.test', 0, N'T', N'B', SYSUTCDATETIME(), N'test');
            INSERT dbo.AppNotification (NotificationId, Type, Priority, Title, Body, DedupeKey, CreatedAtUtc, CreatedBy)
            VALUES (N'n3', N'system.test', 0, N'T', N'B', N'k1', SYSUTCDATETIME(), N'test');
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.AppNotification (NotificationId, Type, Priority, Title, Body, DedupeKey, CreatedAtUtc, CreatedBy)
                VALUES (N'n4', N'system.test', 0, N'T', N'B', N'k1', SYSUTCDATETIME(), N'test');
                """));
        Assert.Equal(2601, duplicate.Number);

        // 列被改窄报 52501；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AppNotification ALTER COLUMN Title nvarchar(100) NOT NULL;");
        var narrowed = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql));
        Assert.Equal(52501, narrowed.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AppNotification ALTER COLUMN Title nvarchar(200) NOT NULL;");
        await ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql);

        // 收件箱索引被删报 52502；重跑迁移补回后通过。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_AppNotificationRecipient_User_Created ON dbo.AppNotificationRecipient;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql));
        Assert.Equal(52502, indexMissing.Number);
        await ExecuteNonQueryAsync(main, AppNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppNotificationSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 人脸抓拍三张表_可重复执行_token哈希唯一_图片随事件级联删除_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql));
        Assert.Equal(52600, missing.Number);

        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql);
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql);

        // 摄像机登记只填必填列即可（Enabled / 创建与更新时间有默认值）；同一 token 哈希第二次登记被唯一索引拒绝。
        var tokenHash = new string('a', 64);
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.FaceCamera (CameraId, StoreCode, TokenSha256) VALUES (N'cam-test-01', N'S0001', '{tokenHash}');
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, $"""
                INSERT dbo.FaceCamera (CameraId, StoreCode, TokenSha256) VALUES (N'cam-test-02', N'S0001', '{tokenHash}');
                """));
        Assert.Equal(2601, duplicate.Number);

        // 事件 + 两张图；删除事件时图片行随外键级联删除。
        var captureId = new string('1', 32);
        var bodyHash = new string('b', 64);
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.FaceCaptureEvent (CaptureId, CameraId, StoreCode, ReceivedAtUtc, BodySha256, BodyBytes, ParseStatus, RawStorage, CreatedAtUtc)
            VALUES ('{captureId}', N'cam-test-01', N'S0001', SYSUTCDATETIME(), '{bodyHash}', 10, 0, N'local', SYSUTCDATETIME());
            INSERT dbo.FaceCaptureImage (ImageId, CaptureId, Kind, PartIndex, Storage, ObjectKey, ByteSize, Sha256, RectX, FaceScore, CreatedAtUtc)
            VALUES ('{new string('c', 32)}', '{captureId}', 0, 1, N'local', N'images/x_1.jpg', 3, '{bodyHash}', 0.1234, 87.5, SYSUTCDATETIME()),
                   ('{new string('d', 32)}', '{captureId}', 1, 2, N'local', N'images/x_2.jpg', 3, '{bodyHash}', NULL, NULL, SYSUTCDATETIME());
            DELETE dbo.FaceCaptureEvent WHERE CaptureId = '{captureId}';
            IF EXISTS (SELECT 1 FROM dbo.FaceCaptureImage WHERE CaptureId = '{captureId}')
                THROW 50001, N'Images were not cascade-deleted.', 1;
            """);

        // 列被改窄报 52601；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceCaptureEvent ALTER COLUMN ParseNote nvarchar(100) NULL;");
        var narrowed = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql));
        Assert.Equal(52601, narrowed.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceCaptureEvent ALTER COLUMN ParseNote nvarchar(500) NULL;");
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql);

        // 待比对过滤索引被删报 52602；重跑迁移补回后通过。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_FaceCaptureEvent_MatchPending ON dbo.FaceCaptureEvent;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql));
        Assert.Equal(52602, indexMissing.Number);
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 人脸比对九张表_可重复执行_每人仅一条有效登记_命中任务待提示索引_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql));
        Assert.Equal(52700, missing.Number);

        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql);

        // 门店档案只填主键即可：模式与各开关默认关闭（Off），接收端读不到档案或默认值都按 Off 处理。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.FaceStoreProfile (StoreCode) VALUES (N'1013');
            IF NOT EXISTS (
                SELECT 1 FROM dbo.FaceStoreProfile
                WHERE StoreCode = N'1013' AND Mode = 0 AND EvaluateMatch = 0 AND StaffExclusionEnabled = 0
                  AND TrafficDedupEnabled = 0 AND UnwelcomeListEnabled = 0)
                THROW 50001, N'Profile defaults are not all off.', 1;
            """);

        // 同一员工同时只能有一条有效登记；撤回后可以再登记，已撤回的行不限条数。
        var consent = new string('a', 32);
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.FaceEnrollment (EnrollmentId, UserGuid, ConsentId, TencentPersonId, PhotoObjectKeysJson, Status, EnrolledAtUtc, EnrolledBy)
            VALUES ('{new string('1', 32)}', N'user-1', '{consent}', N'p1', N'[]', 1, SYSUTCDATETIME(), N'tester');
            INSERT dbo.FaceEnrollment (EnrollmentId, UserGuid, ConsentId, TencentPersonId, PhotoObjectKeysJson, Status, EnrolledAtUtc, EnrolledBy)
            VALUES ('{new string('2', 32)}', N'user-1', '{consent}', N'p0', N'[]', 2, SYSUTCDATETIME(), N'tester'),
                   ('{new string('3', 32)}', N'user-1', '{consent}', N'p00', N'[]', 2, SYSUTCDATETIME(), N'tester');
            """);
        var duplicateActive = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, $"""
                INSERT dbo.FaceEnrollment (EnrollmentId, UserGuid, ConsentId, TencentPersonId, PhotoObjectKeysJson, Status, EnrolledAtUtc, EnrolledBy)
                VALUES ('{new string('4', 32)}', N'user-1', '{consent}', N'p2', N'[]', 1, SYSUTCDATETIME(), N'tester');
                """));
        Assert.Equal(2601, duplicateActive.Number);

        // 客流计数桶：联合主键（门店 + 整点），计数列默认 0。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.FaceTrafficBucket (StoreCode, BucketStartUtc) VALUES (N'1013', '2026-10-14T01:00:00');
            """);
        var duplicateBucket = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.FaceTrafficBucket (StoreCode, BucketStartUtc) VALUES (N'1013', '2026-10-14T01:00:00');
                """));
        Assert.Equal(2627, duplicateBucket.Number);

        // 命中任务：接收端只写设计列（NotifiedAtUtc 留空）；审计表自增主键。
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.FaceMatchTask (TaskId, StoreCode, CameraId, CapturedAtUtc, EntryId, Score, ImageObjectKey, ReviewStatus, ImageDeleteAtUtc)
            VALUES ('{new string('5', 32)}', N'1013', N'cam-1', SYSUTCDATETIME(), '{new string('6', 32)}', 91.2345, N'face-match/hit/x.jpg', 0, SYSUTCDATETIME());
            IF (SELECT COUNT(*) FROM dbo.FaceMatchTask WHERE NotifiedAtUtc IS NULL) <> 1
                THROW 50002, N'New task should be un-notified.', 1;
            INSERT dbo.FaceAuditLog (AtUtc, ActorId, ActorName, Action, Result)
            VALUES (SYSUTCDATETIME(), N'u1', N'tester', N'profile.update', N'ok'),
                   (SYSUTCDATETIME(), N'u1', N'tester', N'profile.update', N'ok');
            IF (SELECT MAX(AuditId) - MIN(AuditId) FROM dbo.FaceAuditLog) <> 1
                THROW 50003, N'AuditId should auto increment.', 1;
            """);

        // 列被改窄报 52701；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN PiaReference nvarchar(50) NULL;");
        var narrowed = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql));
        Assert.Equal(52701, narrowed.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN PiaReference nvarchar(100) NULL;");
        await ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql);

        // 有效登记唯一过滤索引被删报 52702；重跑迁移补回后通过。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_FaceEnrollment_UserGuid_Active ON dbo.FaceEnrollment;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql));
        Assert.Equal(52702, indexMissing.Number);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店价格更新已通知记录表_可重复执行_任务编号主键唯一_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql));
        Assert.Equal(52800, missing.Number);

        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql);
        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql);

        // 每个任务至多一行：同一任务编号第二次写入被主键拒绝；TaskId=0 是首次启用基线标记，合法。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StorePriceUpdateNotice (TaskId, ChangeCount, NotifiedAtUtc)
            VALUES (0, 0, SYSUTCDATETIME()), (1, 1, SYSUTCDATETIME());
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.StorePriceUpdateNotice (TaskId, ChangeCount, NotifiedAtUtc)
                VALUES (1, 2, SYSUTCDATETIME());
                """));
        Assert.Equal(2627, duplicate.Number);

        // 列类型被改（ChangeCount 改成 bigint）报 52801；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StorePriceUpdateNotice ALTER COLUMN ChangeCount bigint NOT NULL;");
        var wrongType = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql));
        Assert.Equal(52801, wrongType.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StorePriceUpdateNotice ALTER COLUMN ChangeCount int NOT NULL;");
        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql);

        // 主键被删报 52802；补回主键后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StorePriceUpdateNotice DROP CONSTRAINT PK_StorePriceUpdateNotice;");
        var pkMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql));
        Assert.Equal(52802, pkMissing.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StorePriceUpdateNotice ADD CONSTRAINT PK_StorePriceUpdateNotice PRIMARY KEY CLUSTERED (TaskId);");
        await ExecuteNonQueryAsync(main, StorePriceUpdateNoticeSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 新品到店推送两张表_可重复执行_主键兜底并发重复_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql));
        Assert.Equal(52810, missing.Number);

        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql);
        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql);

        // 已见集合主键 (门店, 商品)：同店同商品重复写入报 2627，不同门店的同一商品可以共存。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.ContainerNewProductSeen (StoreCode, ProductCode, FirstLocalDate, ContainerCode, CreatedAtUtc)
            VALUES (N'1013', N'P-1', '2026-10-15', N'C-1', SYSUTCDATETIME()),
                   (N'1014', N'P-1', '2026-10-15', N'C-1', SYSUTCDATETIME());
            """);
        var duplicateSeen = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.ContainerNewProductSeen (StoreCode, ProductCode, FirstLocalDate, ContainerCode, CreatedAtUtc)
                VALUES (N'1013', N'P-1', '2026-10-16', N'C-2', SYSUTCDATETIME());
                """));
        Assert.Equal(2627, duplicateSeen.Number);

        // 处理记录主键 (门店, 本地日期)：同店同日重复报 2627，通知编号可空。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.ContainerNewProductRun (StoreCode, LocalDate, ProcessedAtUtc, NewCount, IsBaseline)
            VALUES (N'1013', '2026-10-15', SYSUTCDATETIME(), 0, 1);
            """);
        var duplicateRun = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.ContainerNewProductRun (StoreCode, LocalDate, ProcessedAtUtc, NewCount, IsBaseline)
                VALUES (N'1013', '2026-10-15', SYSUTCDATETIME(), 3, 0);
                """));
        Assert.Equal(2627, duplicateRun.Number);

        // 列被改窄报 52811；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ContainerNewProductSeen ALTER COLUMN ContainerCode nvarchar(20) NOT NULL;");
        var narrowed = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql));
        Assert.Equal(52811, narrowed.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ContainerNewProductSeen ALTER COLUMN ContainerCode nvarchar(50) NOT NULL;");
        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql);

        // 主键列顺序被换掉报 52812；改回后通过。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.ContainerNewProductRun DROP CONSTRAINT PK_ContainerNewProductRun;
            ALTER TABLE dbo.ContainerNewProductRun ADD CONSTRAINT PK_ContainerNewProductRun PRIMARY KEY CLUSTERED (LocalDate, StoreCode);
            """);
        var wrongKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql));
        Assert.Equal(52812, wrongKey.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.ContainerNewProductRun DROP CONSTRAINT PK_ContainerNewProductRun;
            ALTER TABLE dbo.ContainerNewProductRun ADD CONSTRAINT PK_ContainerNewProductRun PRIMARY KEY CLUSTERED (StoreCode, LocalDate);
            """);
        await ExecuteNonQueryAsync(main, ContainerNewProductNoticeSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 班中定位批量上传_旧表加两列与过滤唯一索引_可重复执行_历史行不受约束_并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 旧结构：与 StartupSchemaMigrator / 生产基线一致的定位样本表（没有 ClientSampleId / IsMocked），并带两条历史行。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.AttendanceLocationSample (
                [Id] int IDENTITY(1,1) NOT NULL CONSTRAINT [PK_AttendanceLocationSample] PRIMARY KEY,
                [SampleGuid] nvarchar(50) NOT NULL,
                [UserGuid] nvarchar(50) NOT NULL,
                [StoreCode] nvarchar(50) NULL,
                [HardwareId] nvarchar(100) NULL,
                [SystemDeviceNumber] nvarchar(100) NULL,
                [DeviceSystem] nvarchar(30) NULL,
                [EventType] nvarchar(30) NOT NULL,
                [LocationLatitude] float NOT NULL,
                [LocationLongitude] float NOT NULL,
                [LocationAccuracyMeters] float NULL,
                [LocationPermissionStatus] nvarchar(30) NULL,
                [LocationCapturedAtUtc] datetime2 NOT NULL,
                [CreatedAt] datetime2 NOT NULL,
                [CreatedBy] nvarchar(max) NULL,
                [UpdatedAt] datetime2 NULL,
                [UpdatedBy] nvarchar(max) NULL,
                [IsDeleted] bit NULL
            );
            INSERT dbo.AttendanceLocationSample
                (SampleGuid, UserGuid, StoreCode, EventType, LocationLatitude, LocationLongitude, LocationCapturedAtUtc, CreatedAt)
            VALUES (N'legacy-1', N'u-1', N'S0001', N'ShiftInterval', -27.1, 153.1, SYSUTCDATETIME(), SYSUTCDATETIME()),
                   (N'legacy-2', N'u-1', N'S0001', N'ShiftInterval', -27.2, 153.2, SYSUTCDATETIME(), SYSUTCDATETIME());
            """);

        // 旧表缺两列：门禁报 52901（不是 52900）。
        var beforeMigration = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52901, beforeMigration.Number);

        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);
        // 幂等：重复执行是空操作且签名仍通过。
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);

        // 历史行与旧版单条上传（ClientSampleId 为 NULL）不受唯一性约束：同一用户可以有任意多条 NULL。
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.AttendanceLocationSample WHERE ClientSampleId IS NULL AND IsMocked IS NULL) <> 2
                THROW 50001, N'Legacy rows should keep NULL in the new columns.', 1;
            INSERT dbo.AttendanceLocationSample
                (SampleGuid, UserGuid, StoreCode, EventType, LocationLatitude, LocationLongitude, LocationCapturedAtUtc, CreatedAt)
            VALUES (N'legacy-3', N'u-1', N'S0001', N'ShiftInterval', -27.3, 153.3, SYSUTCDATETIME(), SYSUTCDATETIME());
            """);

        // 同一用户同一客户端 ID 第二次入库被过滤唯一索引拒绝（2601）；不同用户可以使用同一个 ID。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.AttendanceLocationSample
                (SampleGuid, UserGuid, StoreCode, EventType, LocationLatitude, LocationLongitude, LocationCapturedAtUtc, CreatedAt, ClientSampleId, IsMocked)
            VALUES (N's-1', N'u-1', N'S0001', N'ShiftSample', -27.1, 153.1, SYSUTCDATETIME(), SYSUTCDATETIME(), N'client-1', 0),
                   (N's-2', N'u-2', N'S0001', N'ShiftSample', -27.1, 153.1, SYSUTCDATETIME(), SYSUTCDATETIME(), N'client-1', 1);
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.AttendanceLocationSample
                    (SampleGuid, UserGuid, StoreCode, EventType, LocationLatitude, LocationLongitude, LocationCapturedAtUtc, CreatedAt, ClientSampleId)
                VALUES (N's-3', N'u-1', N'S0001', N'ShiftSample', -27.1, 153.1, SYSUTCDATETIME(), SYSUTCDATETIME(), N'client-1');
                """));
        Assert.Equal(2601, duplicate.Number);

        // IsMocked 列类型被改（bit 改 tinyint）报 52901；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceLocationSample ALTER COLUMN IsMocked tinyint NULL;");
        var wrongType = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52901, wrongType.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceLocationSample ALTER COLUMN IsMocked bit NULL;");
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);

        // 过滤唯一索引被删报 52902；重跑迁移补回后通过。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_AttendanceLocationSample_User_ClientSample ON dbo.AttendanceLocationSample;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52902, indexMissing.Number);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);

        // 同名但没有过滤条件的唯一索引（会把历史 NULL 行也算重复）同样不合格报 52902；
        // 此时 ApplySql 因同名索引已存在而跳过建索引，随后的签名校验把它拦下（不会被误标为完成）。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AttendanceLocationSample_User_ClientSample ON dbo.AttendanceLocationSample;
            DELETE dbo.AttendanceLocationSample WHERE ClientSampleId IS NULL AND SampleGuid <> N'legacy-1';
            CREATE UNIQUE NONCLUSTERED INDEX UX_AttendanceLocationSample_User_ClientSample
                ON dbo.AttendanceLocationSample (UserGuid, ClientSampleId);
            """);
        var noFilter = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52902, noFilter.Number);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        var stillWrong = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52902, stillWrong.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 班中定位批量上传_全新库CodeFirst先建表_两列类型与迁移签名一致且迁移只补索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 全新库基线由 SqlSugarContext 的 CodeFirst 按实体属性建表：新列类型必须与迁移 VerifySql 的精确签名一致。
        mainDb.CodeFirst.InitTables<AttendanceLocationSample>();

        // 此时只缺过滤唯一索引（CodeFirst 不会建它）：门禁报 52902，而不是列签名 52901。
        var beforeMigration = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql));
        Assert.Equal(52902, beforeMigration.Number);

        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceLocationSampleBatchSchema.VerifySql);

        // 经实体（SqlSugar）插入同一用户同一 ClientSampleId 两次，第二次被唯一索引拒绝为 2601。
        await mainDb.Insertable(new AttendanceLocationSample
        {
            UserGuid = "u-1",
            StoreCode = "S0001",
            EventType = "ShiftSample",
            LocationLatitude = -27.1,
            LocationLongitude = 153.1,
            LocationCapturedAtUtc = DateTime.UtcNow,
            CreatedAt = DateTime.UtcNow,
            ClientSampleId = "client-1",
            IsMocked = false,
        }).ExecuteCommandAsync();
        var duplicate = await Assert.ThrowsAnyAsync<Exception>(() =>
            mainDb.Insertable(new AttendanceLocationSample
            {
                UserGuid = "u-1",
                StoreCode = "S0001",
                EventType = "ShiftSample",
                LocationLatitude = -27.1,
                LocationLongitude = 153.1,
                LocationCapturedAtUtc = DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow,
                ClientSampleId = "client-1",
            }).ExecuteCommandAsync());
        Assert.True(BlazorApp.Api.Services.React.AttendancePunchPersistenceException.IsUniqueConstraintViolation(duplicate));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店分时客流报表表_可重复执行_三列主键兜底重复_并识别列与主键漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52820, missing.Number);

        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 主键 (门店, 本地日期, 本地小时)：同店同日同小时重复写入报 2627；不同门店 / 不同小时可以共存；计数列默认 0。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.FaceTrafficHourly (StoreCode, StatDate, StatHour, TimeZoneId, ComputedAtUtc)
            VALUES (N'1013', '2026-10-15', 9, N'Australia/Brisbane', SYSUTCDATETIME()),
                   (N'1013', '2026-10-15', 10, N'Australia/Brisbane', SYSUTCDATETIME()),
                   (N'2001', '2026-10-15', 9, N'Australia/Sydney', SYSUTCDATETIME());
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.FaceTrafficHourly (StoreCode, StatDate, StatHour, TimeZoneId, ComputedAtUtc)
                VALUES (N'1013', '2026-10-15', 9, N'Australia/Brisbane', SYSUTCDATETIME());
                """));
        Assert.Equal(2627, duplicate.Number);
        await ExecuteNonQueryAsync(main, """
            IF EXISTS (SELECT 1 FROM dbo.FaceTrafficHourly
                       WHERE CaptureCount <> 0 OR StaffMatchCount <> 0 OR UniqueVisitorCount <> 0 OR RepeatCount <> 0
                          OR LowQualityCount <> 0 OR ApiFailureCount <> 0 OR VisitCount <> 0)
                THROW 52829, 'Count defaults are not zero.', 1;
            """);

        // 小时只允许 0–23（CHECK 约束兜底投影缺陷）。
        var badHour = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, """
                INSERT dbo.FaceTrafficHourly (StoreCode, StatDate, StatHour, TimeZoneId, ComputedAtUtc)
                VALUES (N'1013', '2026-10-15', 24, N'Australia/Brisbane', SYSUTCDATETIME());
                """));
        Assert.Equal(547, badHour.Number);

        // 列被改窄（TimeZoneId nvarchar(64)→(32)）报 52821；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceTrafficHourly ALTER COLUMN TimeZoneId nvarchar(32) NOT NULL;");
        var narrowed = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52821, narrowed.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceTrafficHourly ALTER COLUMN TimeZoneId nvarchar(64) NOT NULL;");
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 计数列类型被改（VisitCount int→bigint）同样报 52821；改回后通过。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly DROP CONSTRAINT DF_FaceTrafficHourly_VisitCount;
            ALTER TABLE dbo.FaceTrafficHourly ALTER COLUMN VisitCount bigint NOT NULL;
            """);
        var wrongType = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52821, wrongType.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly ALTER COLUMN VisitCount int NOT NULL;
            ALTER TABLE dbo.FaceTrafficHourly ADD CONSTRAINT DF_FaceTrafficHourly_VisitCount DEFAULT (0) FOR VisitCount;
            """);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 主键列顺序被换掉报 52822；改回后通过。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly DROP CONSTRAINT PK_FaceTrafficHourly;
            ALTER TABLE dbo.FaceTrafficHourly ADD CONSTRAINT PK_FaceTrafficHourly PRIMARY KEY CLUSTERED (StatDate, StoreCode, StatHour);
            """);
        var wrongKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52822, wrongKey.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly DROP CONSTRAINT PK_FaceTrafficHourly;
            ALTER TABLE dbo.FaceTrafficHourly ADD CONSTRAINT PK_FaceTrafficHourly PRIMARY KEY CLUSTERED (StoreCode, StatDate, StatHour);
            """);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 主键多出一列也算漂移（52822）；改回后通过。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly DROP CONSTRAINT PK_FaceTrafficHourly;
            ALTER TABLE dbo.FaceTrafficHourly ADD CONSTRAINT PK_FaceTrafficHourly PRIMARY KEY CLUSTERED (StoreCode, StatDate, StatHour, TimeZoneId);
            """);
        var extraKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52822, extraKey.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceTrafficHourly DROP CONSTRAINT PK_FaceTrafficHourly;
            ALTER TABLE dbo.FaceTrafficHourly ADD CONSTRAINT PK_FaceTrafficHourly PRIMARY KEY CLUSTERED (StoreCode, StatDate, StatHour);
            """);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 日期索引被删报 52822；重跑迁移补回后通过。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_FaceTrafficHourly_StatDate_Store ON dbo.FaceTrafficHourly;");
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52822, indexMissing.Number);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);

        // 日期索引键列顺序被换掉也报 52822；改回后通过。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX IX_FaceTrafficHourly_StatDate_Store ON dbo.FaceTrafficHourly;
            CREATE NONCLUSTERED INDEX IX_FaceTrafficHourly_StatDate_Store ON dbo.FaceTrafficHourly (StoreCode, StatDate);
            """);
        var wrongIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql));
        Assert.Equal(52822, wrongIndex.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX IX_FaceTrafficHourly_StatDate_Store ON dbo.FaceTrafficHourly;
            CREATE NONCLUSTERED INDEX IX_FaceTrafficHourly_StatDate_Store ON dbo.FaceTrafficHourly (StatDate, StoreCode);
            """);
        await ExecuteNonQueryAsync(main, FaceTrafficHourlySchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 名单命中自动确认阈值列_缺档案表报52830_可重复执行_已有档案行得到默认90_CHECK兜底_并识别列漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 档案表还没建（face-match 迁移未执行）：迁移与门禁都明确报 52830，而不是静默跳过。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.ApplySql));
        Assert.Equal(52830, noTable.Number);
        var noTableVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql));
        Assert.Equal(52830, noTableVerify.Number);

        // 先建档案表，放一行「迁移前就存在」的档案；列还不存在时门禁报 52831。
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, "INSERT dbo.FaceStoreProfile (StoreCode) VALUES (N'1042');");
        var noColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql));
        Assert.Equal(52831, noColumn.Number);

        // 执行迁移：旧行得到默认 90；可重复执行，不改已有值。
        await ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT UnwelcomeAutoConfirmScore FROM dbo.FaceStoreProfile WHERE StoreCode = N'1042') <> 90
                THROW 52839, 'Existing row did not get the default 90.', 1;
            UPDATE dbo.FaceStoreProfile SET UnwelcomeAutoConfirmScore = 77.5 WHERE StoreCode = N'1042';
            """);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT UnwelcomeAutoConfirmScore FROM dbo.FaceStoreProfile WHERE StoreCode = N'1042') <> 77.5
                THROW 52839, 'Re-running the migration changed an existing value.', 1;
            """);

        // 新插入的行（不带该列，旧版 API / 接收端的写法）取默认 90。
        await ExecuteNonQueryAsync(main, "INSERT dbo.FaceStoreProfile (StoreCode) VALUES (N'1013');");
        await ExecuteNonQueryAsync(main, """
            IF (SELECT UnwelcomeAutoConfirmScore FROM dbo.FaceStoreProfile WHERE StoreCode = N'1013') <> 90
                THROW 52839, 'New row without the column did not get the default 90.', 1;
            """);

        // CHECK 兜底：0 与 50–100 合法；49.99、100.01、负数被拒（547）。
        foreach (var ok in new[] { "0", "50", "100" })
        {
            await ExecuteNonQueryAsync(main, $"UPDATE dbo.FaceStoreProfile SET UnwelcomeAutoConfirmScore = {ok} WHERE StoreCode = N'1013';");
        }

        foreach (var bad in new[] { "49.99", "100.01", "-1" })
        {
            var violation = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, $"UPDATE dbo.FaceStoreProfile SET UnwelcomeAutoConfirmScore = {bad} WHERE StoreCode = N'1013';"));
            Assert.Equal(547, violation.Number);
        }

        // 列被改类型（decimal(5,2)→decimal(9,4)）报 52831；改回后通过。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceStoreProfile DROP CONSTRAINT CK_FaceStoreProfile_UnwelcomeAutoConfirmScore;
            ALTER TABLE dbo.FaceStoreProfile DROP CONSTRAINT DF_FaceStoreProfile_UnwelcomeAutoConfirmScore;
            ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN UnwelcomeAutoConfirmScore decimal(9, 4) NOT NULL;
            """);
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql));
        Assert.Equal(52831, drift.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN UnwelcomeAutoConfirmScore decimal(5, 2) NOT NULL;
            """);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql);

        // 列变成可空同样不兼容。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN UnwelcomeAutoConfirmScore decimal(5, 2) NULL;");
        var nullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeAutoConfirmSchema.VerifySql));
        Assert.Equal(52831, nullable.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 名单续期两列_缺条目表报52840_可重复执行_存量条目两列为空且不丢数据_并识别列漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 条目表还没建（face-match 迁移未执行）：迁移与门禁都明确报 52840，而不是静默跳过。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.ApplySql));
        Assert.Equal(52840, noTable.Number);
        var noTableVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql));
        Assert.Equal(52840, noTableVerify.Number);

        // 先建条目表，放一条「迁移前就存在」的生效条目；列还不存在时门禁报 52841。
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.FaceUnwelcomeEntry
                (EntryId, TencentPersonId, IncidentCategory, EvidenceRef, StoreScope, SubmittedBy, SubmittedAtUtc,
                 ReviewDueAtUtc, ExpiresAtUtc, Status, PhotoObjectKeysJson)
            VALUES
                ('0123456789abcdef0123456789abcdef', 'uw_0123456789abcdef0123456789abcdef', 0, N'INC-1', N'1042', N'u1',
                 SYSUTCDATETIME(), SYSUTCDATETIME(), DATEADD(DAY, 60, SYSUTCDATETIME()), 1,
                 N'["face-match/unwelcome/0123456789abcdef0123456789abcdef/0.jpg"]');
            """);
        var noColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql));
        Assert.Equal(52841, noColumn.Number);

        // 执行迁移：存量条目两列都是 NULL、其它列原样；可重复执行，不改已写入的值。
        await ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.FaceUnwelcomeEntry
                WHERE EntryId = '0123456789abcdef0123456789abcdef' AND Status = 1 AND EvidenceRef = N'INC-1'
                  AND ActivatedAtUtc IS NULL AND PersonDeletedAtUtc IS NULL) <> 1
                THROW 52849, 'Existing entry was lost or the new columns are not NULL.', 1;
            UPDATE dbo.FaceUnwelcomeEntry SET ActivatedAtUtc = '2026-12-01T00:00:00'
            WHERE EntryId = '0123456789abcdef0123456789abcdef';
            """);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.FaceUnwelcomeEntry
                WHERE EntryId = '0123456789abcdef0123456789abcdef' AND ActivatedAtUtc = '2026-12-01T00:00:00') <> 1
                THROW 52849, 'Re-running the migration changed an existing value.', 1;
            """);

        // 列被改类型（datetime2 → datetime）报 52841；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceUnwelcomeEntry ALTER COLUMN PersonDeletedAtUtc datetime NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql));
        Assert.Equal(52841, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceUnwelcomeEntry ALTER COLUMN PersonDeletedAtUtc datetime2 NULL;");
        await ExecuteNonQueryAsync(main, FaceUnwelcomeRenewalSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店档案引擎列_缺档案表报52850_旧行得到默认0_可重复执行不改已有值_只接受0到2_并识别列漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 档案表还没建（face-match 迁移未执行）：迁移与门禁都明确报 52850，而不是静默跳过。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.ApplySql));
        Assert.Equal(52850, noTable.Number);
        var noTableVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql));
        Assert.Equal(52850, noTableVerify.Number);

        // 先建档案表，放一行「迁移前就存在」的档案；列还不存在时门禁报 52851。
        await ExecuteNonQueryAsync(main, FaceCaptureSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceMatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, "INSERT dbo.FaceStoreProfile (StoreCode, Mode) VALUES (N'1013', 2);");
        var noColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql));
        Assert.Equal(52851, noColumn.Number);

        // 执行迁移：旧行得到默认 0（跟随接收服务配置）、其它列原样；可重复执行，不改已有值。
        await ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.FaceStoreProfile WHERE StoreCode = N'1013' AND Mode = 2 AND Engine = 0) <> 1
                THROW 52859, 'Existing row was lost or did not get the default 0.', 1;
            UPDATE dbo.FaceStoreProfile SET Engine = 2 WHERE StoreCode = N'1013';
            """);
        await ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.ApplySql);
        await ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT Engine FROM dbo.FaceStoreProfile WHERE StoreCode = N'1013') <> 2
                THROW 52859, 'Re-running the migration changed an existing value.', 1;
            """);

        // 不带这一列的插入（旧版主后台的写法）取默认 0；约束只接受 0 / 1 / 2。
        await ExecuteNonQueryAsync(main, "INSERT dbo.FaceStoreProfile (StoreCode) VALUES (N'1042');");
        await ExecuteNonQueryAsync(main, """
            IF (SELECT Engine FROM dbo.FaceStoreProfile WHERE StoreCode = N'1042') <> 0
                THROW 52859, 'Insert without the column did not get the default 0.', 1;
            """);
        var outOfRange = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, "UPDATE dbo.FaceStoreProfile SET Engine = 3 WHERE StoreCode = N'1042';"));
        Assert.Equal(547, outOfRange.Number);

        // 列变成可空报 52851；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN Engine tinyint NULL;");
        var nullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql));
        Assert.Equal(52851, nullable.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.FaceStoreProfile ALTER COLUMN Engine tinyint NOT NULL;");
        await ExecuteNonQueryAsync(main, FaceStoreProfileEngineSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家三张表_缺表报54930_可重复执行不丢数据_未删除行唯一_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 迁移没执行：只读门禁明确报 54930。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql));
        Assert.Equal(54930, missing.Number);

        await ExecuteNonQueryAsync(main, DeviceAgentSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql);

        // 各放一行（不带 IsDeleted，取默认 0），重复执行迁移不丢数据。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentPolicy (Id, PolicyKey, PolicyVersion, DocumentJson, CreatedAt)
            VALUES (NEWID(), N'android-pad', 1, N'{}', SYSUTCDATETIME());
            INSERT dbo.DeviceAgentEnrollmentToken (Id, TokenHash, StoreCode, ExpiresAtUtc, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'a', 64), N'1042', SYSUTCDATETIME(), SYSUTCDATETIME());
            INSERT dbo.DeviceAgentDevice (Id, DeviceId, KeyHash, StoreCode, EnrolledAtUtc, EnrollmentTokenId, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'0', 32), REPLICATE(N'b', 64), N'1042', SYSUTCDATETIME(), NEWID(), SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentPolicy WHERE IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentEnrollmentToken WHERE IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentDevice WHERE IsDeleted = 0) <> 1
                THROW 54939, 'Re-running the migration lost rows or IsDeleted did not default to 0.', 1;
            """);

        // 未删除的行按键唯一：同一个策略键、同一个开通码哈希、同一个设备编号都插不进第二行。
        foreach (var duplicateInsert in new[]
        {
            "INSERT dbo.DeviceAgentPolicy (Id, PolicyKey, PolicyVersion, DocumentJson, CreatedAt) VALUES (NEWID(), N'android-pad', 1, N'{}', SYSUTCDATETIME());",
            "INSERT dbo.DeviceAgentEnrollmentToken (Id, TokenHash, StoreCode, ExpiresAtUtc, CreatedAt) VALUES (NEWID(), REPLICATE(N'a', 64), N'1012', SYSUTCDATETIME(), SYSUTCDATETIME());",
            "INSERT dbo.DeviceAgentDevice (Id, DeviceId, KeyHash, StoreCode, EnrolledAtUtc, EnrollmentTokenId, CreatedAt) VALUES (NEWID(), REPLICATE(N'0', 32), REPLICATE(N'c', 64), N'1012', SYSUTCDATETIME(), NEWID(), SYSUTCDATETIME());",
        })
        {
            var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, duplicateInsert));
            Assert.Equal(2601, duplicate.Number);
        }

        // 列被改短报 54931；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentDevice ALTER COLUMN RevokedBy nvarchar(50) NULL;");
        var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql));
        Assert.Equal(54931, columnDrift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentDevice ALTER COLUMN RevokedBy nvarchar(100) NULL;");
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql);

        // 唯一索引被删报 54932；重新执行迁移会补回来。
        await ExecuteNonQueryAsync(main, "DROP INDEX [UX_DeviceAgentEnrollmentToken_TokenHash] ON dbo.DeviceAgentEnrollmentToken;");
        var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql));
        Assert.Equal(54932, indexDrift.Number);
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家指令表_缺表报54933_可重复执行不丢数据_编号自增_权限码只入库一次_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql));
        Assert.Equal(54933, missing.Number);

        // 权限表不存在时迁移照样能跑（只是不插权限）。
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql);

        // 放一张与生产同形的权限表（只含迁移要写的列），再跑两遍：权限行只有一条，名称与种子一致。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);
        const string insertCommand = """
            INSERT dbo.DeviceAgentCommand
                (DeviceRowId, DeviceId, StoreCode, CommandType, Status, RequestedBy, RequestedAtUtc, ExpiresAtUtc, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'a', 32), N'1042', N'reset_lock_password', N'Pending', N'admin',
                    SYSUTCDATETIME(), DATEADD(hour, 24, SYSUTCDATETIME()), SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, insertCommand);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.ApplySql);
        await ExecuteNonQueryAsync(main, insertCommand);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentCommand WHERE IsDeleted = 0) <> 2
               OR (SELECT MIN(CommandId) FROM dbo.DeviceAgentCommand) <> 1
               OR (SELECT MAX(CommandId) FROM dbo.DeviceAgentCommand) <> 2
                THROW 54939, 'Re-running the migration lost rows, IsDeleted did not default to 0, or CommandId is not increasing.', 1;
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.ResetLockPassword'
                  AND Name = N'重置受管平板锁屏密码' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
                THROW 54939, 'The permission row is missing or duplicated.', 1;
            """);

        // 列被改窄：只读门禁报 54934。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentCommand ALTER COLUMN ResultDetail nvarchar(50) NULL;");
        var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql));
        Assert.Equal(54934, columnDrift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentCommand ALTER COLUMN ResultDetail nvarchar(200) NULL;");
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql);

        // 索引被删：只读门禁报 54935，重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX [IX_DeviceAgentCommand_Device] ON dbo.DeviceAgentCommand;");
        var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql));
        Assert.Equal(54935, indexDrift.Number);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家位置表_缺表报54936_可重复执行不丢数据_编号自增_两个权限码只入库一次_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql));
        Assert.Equal(54936, missing.Number);

        // 权限表不存在时迁移照样能跑（只是不插权限）。
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);
        const string insertLocation = """
            INSERT dbo.DeviceAgentLocation (DeviceRowId, DeviceId, StoreCode, Reason, ReceivedAtUtc, Latitude, Longitude, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'a', 32), N'1042', N'periodic', SYSUTCDATETIME(), -33.8688, 151.2093, SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, insertLocation);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, insertLocation);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentLocation WHERE IsDeleted = 0 AND IsStale = 0) <> 2
               OR (SELECT MIN(Id) FROM dbo.DeviceAgentLocation) <> 1
               OR (SELECT MAX(Id) FROM dbo.DeviceAgentLocation) <> 2
                THROW 54939, 'Re-running the migration lost rows, defaults are wrong, or Id is not increasing.', 1;
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.ViewLocation'
                  AND Name = N'查看受管平板位置' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.FindDevice'
                  AND Name = N'查找受管平板' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
                THROW 54939, 'A permission row is missing or duplicated.', 1;
            """);

        // 列被改窄：只读门禁报 54937。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentLocation ALTER COLUMN WifiSsid nvarchar(32) NULL;");
        var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql));
        Assert.Equal(54937, columnDrift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.DeviceAgentLocation ALTER COLUMN WifiSsid nvarchar(64) NULL;");
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);

        // 索引被删：只读门禁报 54938，重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX [IX_DeviceAgentLocation_Device] ON dbo.DeviceAgentLocation;");
        var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql));
        Assert.Equal(54938, indexDrift.Number);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家电池三张表_缺表报54940_可重复执行不丢数据_复合主键去重_告警编号自增_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql));
        Assert.Equal(54940, missing.Number);

        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql);
        const string insertRows = """
            DECLARE @device uniqueidentifier = '7a0c1d1e-0000-4000-8000-000000000001';
            INSERT dbo.DeviceAgentBatterySample (DeviceRowId, Seq, SampledAtUtc, ReceivedAtUtc, Level, TemperatureDeciC)
            SELECT @device, ISNULL(MAX(Seq), 0) + 1, SYSUTCDATETIME(), SYSUTCDATETIME(), 87, 345
            FROM dbo.DeviceAgentBatterySample WHERE DeviceRowId = @device;
            INSERT dbo.DeviceAgentBatteryAlert (DeviceRowId, DeviceId, StoreCode, AlertType, Severity, OpenedAtUtc, LastSeenAtUtc, CreatedAt)
            VALUES (@device, REPLICATE(N'a', 32), N'1042', N'OVERHEAT', 2, SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, insertRows);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.ApplySql);
        await ExecuteNonQueryAsync(main, insertRows);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentBatteryDaily (DeviceRowId, StatDate, SampleCount, PluggedMinutes, MinutesAtOrAbove42C,
                MinutesAtOrAbove45C, PluggedNotChargingMinutes, ComputedAtUtc)
            VALUES ('7a0c1d1e-0000-4000-8000-000000000001', '2026-12-04', 288, 1440, 0, 0, 0, SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentBatterySample) <> 2
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentBatteryAlert WHERE IsDeleted = 0 AND ClosedAtUtc IS NULL) <> 2
               OR (SELECT MIN(Id) FROM dbo.DeviceAgentBatteryAlert) <> 1
               OR (SELECT MAX(Id) FROM dbo.DeviceAgentBatteryAlert) <> 2
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentBatteryDaily) <> 1
                THROW 54949, 'Re-running the migration lost rows, defaults are wrong, or Id is not increasing.', 1;
            """);

        // 同一台同一个 seq 只能有一行：管家重发样本时靠主键去重。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentBatterySample (DeviceRowId, Seq, SampledAtUtc, ReceivedAtUtc)
            VALUES ('7a0c1d1e-0000-4000-8000-000000000001', 1, SYSUTCDATETIME(), SYSUTCDATETIME());
            """));
        Assert.Equal(2627, duplicate.Number);

        // 列被改：三张表各自报 54941 / 54944 / 54947；改回后门禁通过。
        foreach (var (drift, restore, code) in new[]
        {
            ("ALTER TABLE dbo.DeviceAgentBatterySample ALTER COLUMN TemperatureDeciC int NULL;",
                "ALTER TABLE dbo.DeviceAgentBatterySample ALTER COLUMN TemperatureDeciC smallint NULL;", 54941),
            ("ALTER TABLE dbo.DeviceAgentBatteryDaily ALTER COLUMN LastCycleCount bigint NULL;",
                "ALTER TABLE dbo.DeviceAgentBatteryDaily ALTER COLUMN LastCycleCount int NULL;", 54944),
            ("ALTER TABLE dbo.DeviceAgentBatteryAlert ALTER COLUMN Detail nvarchar(200) NULL;",
                "ALTER TABLE dbo.DeviceAgentBatteryAlert ALTER COLUMN Detail nvarchar(400) NULL;", 54947),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql));
            Assert.Equal(code, columnDrift.Number);
            await ExecuteNonQueryAsync(main, restore);
            await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql);
        }

        // 索引被删：报 54942 / 54948，重跑迁移补回。
        foreach (var (drop, code) in new[]
        {
            ("DROP INDEX [IX_DeviceAgentBatterySample_Time] ON dbo.DeviceAgentBatterySample;", 54942),
            ("DROP INDEX [IX_DeviceAgentBatteryAlert_Device] ON dbo.DeviceAgentBatteryAlert;", 54948),
        })
        {
            await ExecuteNonQueryAsync(main, drop);
            var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql));
            Assert.Equal(code, indexDrift.Number);
            await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.ApplySql);
            await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql);
        }
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家远程照片两张表_缺表报54950_可重复执行不丢数据_同一指令同一镜头只收一张_两个权限码只入库一次_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql));
        Assert.Equal(54950, missing.Number);

        // 权限表不存在时迁移照样能跑（只是不插权限）。
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);
        const string insertRows = """
            DECLARE @device uniqueidentifier = '7a0c1d1e-0000-4000-8000-0000000000aa';
            DECLARE @next bigint = (SELECT COUNT(*) + 1 FROM dbo.DeviceAgentPhoto);
            INSERT dbo.DeviceAgentPhoto (PhotoGuid, CommandId, DeviceRowId, DeviceId, StoreCode, Lens, ReceivedAtUtc,
                Width, Height, Bytes, Sha256, ObjectKey, ExpiresAtUtc, CreatedAt)
            VALUES (NEWID(), @next, @device, REPLICATE(N'a', 32), N'1042', N'front', SYSUTCDATETIME(),
                1600, 1200, 234567, REPLICATE(N'0', 64), N'device-agent/photos/x.jpg', DATEADD(day, 30, SYSUTCDATETIME()), SYSUTCDATETIME());
            INSERT dbo.DeviceAgentPhotoEvent (AtUtc, EventType, Actor, CommandId, PhotoId, DeviceRowId, StoreCode)
            VALUES (SYSUTCDATETIME(), N'UPLOADED', N'device-agent', @next, SCOPE_IDENTITY(), @device, N'1042');
            """;
        await ExecuteNonQueryAsync(main, insertRows);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.ApplySql);
        await ExecuteNonQueryAsync(main, insertRows);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentPhoto WHERE IsDeleted = 0 AND IsDark = 0) <> 2
               OR (SELECT MIN(Id) FROM dbo.DeviceAgentPhoto) <> 1
               OR (SELECT MAX(Id) FROM dbo.DeviceAgentPhoto) <> 2
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentPhotoEvent) <> 2
                THROW 54959, 'Re-running the migration lost rows, defaults are wrong, or Id is not increasing.', 1;
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.TakePhoto'
                  AND Name = N'远程拍照（受管平板）' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.ViewPhoto'
                  AND Name = N'查看受管平板远程照片' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
                THROW 54959, 'A permission row is missing or duplicated.', 1;
            """);

        // 同一指令同一镜头的第二张被唯一索引拒绝（平板重传并发时靠它兜底）。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentPhoto (PhotoGuid, CommandId, DeviceRowId, DeviceId, StoreCode, Lens, ReceivedAtUtc,
                Width, Height, Bytes, Sha256, ObjectKey, ExpiresAtUtc, CreatedAt)
            VALUES (NEWID(), 1, NEWID(), REPLICATE(N'a', 32), N'1042', N'front', SYSUTCDATETIME(),
                1, 1, 1, REPLICATE(N'0', 64), N'k', SYSUTCDATETIME(), SYSUTCDATETIME());
            """));
        Assert.Equal(2601, duplicate.Number);

        // 列被改：两张表各自报 54951 / 54954；改回后门禁通过。
        foreach (var (drift, restore, code) in new[]
        {
            ("ALTER TABLE dbo.DeviceAgentPhoto ALTER COLUMN ObjectKey nvarchar(200) NOT NULL;",
                "ALTER TABLE dbo.DeviceAgentPhoto ALTER COLUMN ObjectKey nvarchar(300) NOT NULL;", 54951),
            ("ALTER TABLE dbo.DeviceAgentPhotoEvent ALTER COLUMN Detail nvarchar(100) NULL;",
                "ALTER TABLE dbo.DeviceAgentPhotoEvent ALTER COLUMN Detail nvarchar(200) NULL;", 54954),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql));
            Assert.Equal(code, columnDrift.Number);
            await ExecuteNonQueryAsync(main, restore);
            await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql);
        }

        // 索引被删：报 54952 / 54955，重跑迁移补回。
        foreach (var (drop, code) in new[]
        {
            ("DROP INDEX [UX_DeviceAgentPhoto_Command] ON dbo.DeviceAgentPhoto;", 54952),
            ("DROP INDEX [IX_DeviceAgentPhotoEvent_Command] ON dbo.DeviceAgentPhotoEvent;", 54955),
        })
        {
            await ExecuteNonQueryAsync(main, drop);
            var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql));
            Assert.Equal(code, indexDrift.Number);
            await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.ApplySql);
            await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql);
        }

        // 唯一索引被改成非唯一：同样报 54952，重跑迁移不会自动修（索引名还在），要人工处理。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX [UX_DeviceAgentPhoto_PhotoGuid] ON dbo.DeviceAgentPhoto;
            CREATE NONCLUSTERED INDEX [UX_DeviceAgentPhoto_PhotoGuid] ON dbo.DeviceAgentPhoto ([PhotoGuid]);
            """);
        var notUnique = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql));
        Assert.Equal(54952, notUnique.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家电池提醒权限码_缺行报54960_可重复执行只入库一次_不授予任何角色_软删除也不重复插入()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 权限表不存在时：迁移照样能跑（只是不插），门禁也不拦（没有可校验的表）。
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.VerifySql);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            CREATE TABLE dbo.HbwebSysRolePermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, RoleGuid nvarchar(36) NOT NULL, PermissionCode nvarchar(200) NOT NULL,
                IsDeleted bit NOT NULL
            );
            """);

        // 权限表在、行不在：只读门禁报 54960。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.VerifySql));
        Assert.Equal(54960, missing.Number);

        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.BatteryAlert'
                  AND Name = N'接收受管平板电池提醒' AND Category = N'系统管理' AND IsDeleted = 0
                  AND CreatedBy = N'SchemaMigration') <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysPermissions) <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysRolePermissions) <> 0
                THROW 54961, 'The permission row is missing, duplicated, or was granted to a role.', 1;
            """);

        // 有人软删除了这一行：重跑迁移不会再插一行（按 Code 判断），门禁也照样通过（与 ApplySql 同一口径）。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HbwebSysPermissions SET IsDeleted = 1;");
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatteryAlertSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions) <> 1
                THROW 54961, 'Re-running the migration inserted a duplicate permission row.', 1;
            """);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家单台锁机设置_缺设备表报54970_四列可重复加且不动存量行_修改记录表可重复建_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missingDevice = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql));
        Assert.Equal(54970, missingDevice.Number);

        await ExecuteNonQueryAsync(main, DeviceAgentSchema.ApplySql);
        var missingTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql));
        Assert.Equal(54971, missingTable.Number);

        // 加列前就登记好的平板：迁移只加可空列，这一行照旧，四列为空（= 跟随策略）。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentDevice (Id, DeviceId, KeyHash, StoreCode, EnrolledAtUtc, EnrollmentTokenId, CreatedAt, IsDeleted)
            VALUES ('7a0c1d1e-0000-4000-8000-0000000000bb', REPLICATE(N'b', 32), REPLICATE(N'0', 64), N'1042',
                    SYSUTCDATETIME(), NEWID(), SYSUTCDATETIME(), 0);
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentDevice
                WHERE KioskOverride IS NULL AND KioskOverrideNote IS NULL
                  AND KioskOverrideChangedAtUtc IS NULL AND KioskOverrideChangedBy IS NULL) <> 1
                THROW 54979, N'existing device row changed', 1;
            INSERT dbo.DeviceAgentKioskOverrideChange (DeviceRowId, DeviceId, StoreCode, FromMode, ToMode, ChangedBy, ChangedAtUtc, CreatedAt)
            VALUES ('7a0c1d1e-0000-4000-8000-0000000000bb', REPLICATE(N'b', 32), N'1042', N'follow', N'lock', N'admin',
                    SYSUTCDATETIME(), SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentKioskOverrideChange) <> 1
                THROW 54979, N'change rows lost', 1;
            """);

        foreach (var (drift, code) in new (string, int)[]
        {
            ("ALTER TABLE dbo.DeviceAgentDevice ALTER COLUMN KioskOverride nvarchar(20) NULL;", 54972),
            ("ALTER TABLE dbo.DeviceAgentKioskOverrideChange ALTER COLUMN Note nvarchar(100) NULL;", 54972),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql));
            Assert.Equal(code, columnDrift.Number);
        }

        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.DeviceAgentDevice ALTER COLUMN KioskOverride nvarchar(10) NULL;
            ALTER TABLE dbo.DeviceAgentKioskOverrideChange ALTER COLUMN Note nvarchar(200) NULL;
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "DROP INDEX [IX_DeviceAgentKioskOverrideChange_Device] ON dbo.DeviceAgentKioskOverrideChange;");
        var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql));
        Assert.Equal(54973, indexDrift.Number);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家丢失模式_缺位置表报54980_可重复执行不动存量行_一台只能一个开着的案件_两个权限码只入库一次_并识别列与索引漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missingLocation = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql));
        Assert.Equal(54980, missingLocation.Number);

        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        var missingCase = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql));
        Assert.Equal(54981, missingCase.Number);

        // 加列前就有的位置行：迁移只加可空列，这一行照旧，不属于任何案件。权限表不存在时迁移照样能跑。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.DeviceAgentLocation (DeviceRowId, DeviceId, StoreCode, Reason, ReceivedAtUtc, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'b', 32), N'1042', N'periodic', SYSUTCDATETIME(), SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql);
        // 位置表自己的门禁不受新列影响（老迁移的校验在新库上仍要通过）。
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions
            (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(max) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(max) NULL, IsDeleted bit NOT NULL
            );
            """);
        const string insertOpenCase = """
            INSERT dbo.DeviceAgentLostCase (DeviceRowId, DeviceId, StoreCode, IsOpen, Status, ReasonCode, ContactPhone, Message, Rev, MarkedBy, MarkedAtUtc, CreatedAt)
            VALUES ('7a0c1d1e-0000-4000-8000-0000000000cc', REPLICATE(N'c', 32), N'1042', 1, N'OPEN', N'STOLEN', N'1300 123 456', N'Lost', 1,
                    N'admin', SYSUTCDATETIME(), SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, insertOpenCase);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentLostCase
                WHERE AutoPhoto = 0 AND ReconnectCount = 0 AND ReconnectUnacknowledged = 0 AND LastLocationSeq = 0 AND IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.DeviceAgentLocation WHERE LostCaseId IS NULL) <> 1
                THROW 54989, 'Re-running the migration lost rows, or defaults are wrong.', 1;
            IF (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.LostMode'
                  AND Name = N'丢失模式（受管平板）' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysPermissions
                WHERE Code = N'DeviceRegistration.DeviceAgent.ViewLostPin'
                  AND Name = N'查看丢失平板解锁 PIN' AND Category = N'系统管理' AND IsDeleted = 0) <> 1
               OR (SELECT COUNT(*) FROM dbo.HbwebSysPermissions) <> 2
                THROW 54989, 'A permission row is missing or duplicated.', 1;
            """);

        // 同一台平板第二个开着的案件被过滤唯一索引拒绝；前一个结案之后可以再开。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, insertOpenCase));
        Assert.Equal(2601, duplicate.Number);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.DeviceAgentLostCase SET IsOpen = 0, Status = N'CLOSED';");
        await ExecuteNonQueryAsync(main, insertOpenCase);

        foreach (var (drift, restore, code) in new[]
        {
            ("ALTER TABLE dbo.DeviceAgentLostCase ALTER COLUMN Message nvarchar(100) NOT NULL;",
                "ALTER TABLE dbo.DeviceAgentLostCase ALTER COLUMN Message nvarchar(200) NOT NULL;", 54982),
            ("ALTER TABLE dbo.DeviceAgentLostEvent ALTER COLUMN Detail nvarchar(200) NULL;",
                "ALTER TABLE dbo.DeviceAgentLostEvent ALTER COLUMN Detail nvarchar(400) NULL;", 54985),
            ("DROP INDEX [IX_DeviceAgentLocation_LostCase] ON dbo.DeviceAgentLocation; ALTER TABLE dbo.DeviceAgentLocation ALTER COLUMN LostCaseId int NULL;",
                "ALTER TABLE dbo.DeviceAgentLocation ALTER COLUMN LostCaseId bigint NULL;", 54987),
        })
        {
            await ExecuteNonQueryAsync(main, drift);
            var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql));
            Assert.Equal(code, columnDrift.Number);
            await ExecuteNonQueryAsync(main, restore);
            // 位置表那一项连索引也删了，重跑迁移补回。
            await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql);
        }

        foreach (var (drop, code) in new[]
        {
            ("DROP INDEX [UX_DeviceAgentLostCase_OpenDevice] ON dbo.DeviceAgentLostCase;", 54983),
            ("DROP INDEX [IX_DeviceAgentLostEvent_Case] ON dbo.DeviceAgentLostEvent;", 54986),
            ("DROP INDEX [IX_DeviceAgentLocation_LostCase] ON dbo.DeviceAgentLocation;", 54988),
        })
        {
            await ExecuteNonQueryAsync(main, drop);
            var indexDrift = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql));
            Assert.Equal(code, indexDrift.Number);
            await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql);
        }

        // 唯一索引的过滤条件丢了：「一台最多一个开着的案件」会变成「一台一辈子只能丢一次」，门禁要拦。
        await ExecuteNonQueryAsync(main, """
            DELETE dbo.DeviceAgentLostCase WHERE IsOpen = 0;
            DROP INDEX [UX_DeviceAgentLostCase_OpenDevice] ON dbo.DeviceAgentLostCase;
            CREATE UNIQUE NONCLUSTERED INDEX [UX_DeviceAgentLostCase_OpenDevice] ON dbo.DeviceAgentLostCase ([DeviceRowId]);
            """);
        var notFiltered = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql));
        Assert.Equal(54983, notFiltered.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备管家服务_在迁移建出的真表上走通登记_认证_保存策略_心跳_远程拍照_丢失模式_吊销()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.ApplySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.ApplySql);

        // 三张设备管家表用迁移脚本建（与生产一致），实体映射对不上真表时这里就会报错；门店表按现有做法由 CodeFirst 建。
        using var db = new SqlSugar.SqlSugarClient(
            new SqlSugar.ConnectionConfig
            {
                ConnectionString = main,
                DbType = SqlSugar.DbType.SqlServer,
                IsAutoCloseConnection = true,
                InitKeyType = SqlSugar.InitKeyType.Attribute,
            });
        db.CodeFirst.InitTables(typeof(BlazorApp.Shared.Models.Store), typeof(BlazorApp.Shared.Models.HBweb.MobileAppBuild));
        await db.Insertable(new BlazorApp.Shared.Models.Store { StoreCode = "1042", StoreName = "Test Store" }).ExecuteCommandAsync();
        var service = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentService(
            db,
            new NoRustdeskArtifact(),
            new NoAgentArtifact(),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<BlazorApp.Api.Services.DeviceAgent.DeviceAgentService>.Instance);

        var token = await service.CreateEnrollmentTokenAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentCreateEnrollmentTokenRequest { StoreCode = "1042" },
            "admin");
        Assert.True(token.Success, token.Message);
        using var snapshot = System.Text.Json.JsonDocument.Parse(
            """{"manufacturer":"LENOVO","model":"TB375FC","sdkInt":36,"agentVersionCode":3,"isDeviceOwner":true}""");
        var enrolled = await service.EnrollAsync(new BlazorApp.Api.Services.DeviceAgent.DeviceAgentEnrollRequest
        {
            Token = token.Data!.Token,
            Device = snapshot.RootElement.Clone(),
        });
        Assert.True(enrolled.Success, enrolled.Message);
        // 开通码的原子占用在 SQL Server 上同样只成功一次。
        var again = await service.EnrollAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentEnrollRequest { Token = token.Data.Token });
        Assert.Equal(BlazorApp.Api.Services.DeviceAgent.DeviceAgentErrorCodes.EnrollTokenUsed, again.ErrorCode);

        var device = await service.AuthenticateAsync(enrolled.Data!.DeviceId, enrolled.Data.DeviceKey);
        Assert.NotNull(device);
        Assert.Equal("1042", device!.StoreCode);
        Assert.Null(await service.AuthenticateAsync(enrolled.Data.DeviceId, enrolled.Data.DeviceKey + "x"));

        // 保存策略会在事务里取应用锁（sp_getapplock），只有真 SQL Server 走得到这条路径。
        var document = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPolicyDocument
        {
            SystemUpdate = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSystemUpdatePolicy { Type = "windowed", StartMinutes = 120, EndMinutes = 300 },
            Restrictions = ["no_safe_boot"],
        };
        var saved = await service.SavePolicyAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = document },
            "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(1, saved.Data!.PolicyVersion);
        var stale = await service.SavePolicyAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = document },
            "admin");
        Assert.Equal(BlazorApp.Api.Services.DeviceAgent.DeviceAgentErrorCodes.PolicyVersionConflict, stale.ErrorCode);
        document.Restrictions = ["no_safe_boot", "no_add_user"];
        var changed = await service.SavePolicyAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = document },
            "admin");
        Assert.Equal(2, changed.Data!.PolicyVersion);

        var policy = await service.GetDevicePolicyAsync(device);
        Assert.True(policy.Success, policy.Message);
        Assert.Equal(2, policy.Data!.PolicyVersion);
        Assert.Empty(policy.Data.Apps);
        Assert.Equal(120, policy.Data.SystemUpdate.StartMinutes);

        using var heartbeat = System.Text.Json.JsonDocument.Parse(
            """{"agentVersionCode":4,"appliedPolicyVersion":2,"apps":[],"policyProblems":[],"sentAtMs":1}""");
        Assert.True((await service.RecordHeartbeatAsync(device, heartbeat.RootElement.Clone())).Success);
        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(2, listed.AppliedPolicyVersion);
        Assert.Equal(4, listed.AgentVersionCode);
        Assert.Equal("LENOVO", listed.Manufacturer);
        Assert.NotNull(listed.LastHeartbeatAtUtc);
        Assert.NotNull(listed.LastHeartbeat);

        // 重置锁屏密码在真表上走一遍：下达（自增编号由数据库分配）→ 随策略下发 → 心跳回报 → 结案。
        Assert.False(listed.CanResetLockPassword);
        using var tokenActive = System.Text.Json.JsonDocument.Parse(
            """{"lockReset":{"tokenRegistered":true,"tokenActive":true}}""");
        Assert.True((await service.RecordHeartbeatAsync(device, tokenActive.RootElement.Clone())).Success);
        var requested = await service.RequestLockPasswordResetAsync(enrolled.Data.DeviceId, "admin");
        Assert.True(requested.Success, requested.Message);
        var commandId = requested.Data!.LatestLockResetCommand!.CommandId;
        Assert.Equal(1, commandId);
        var delivered = Assert.Single((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        Assert.Equal(commandId, delivered.Id);
        using var done = System.Text.Json.JsonDocument.Parse(
            $$"""{"lockReset":{"tokenRegistered":true,"tokenActive":true},"lastCommandId":{{commandId}},"commandResults":[{"id":{{commandId}},"outcome":"DONE"}]}""");
        Assert.True((await service.RecordHeartbeatAsync(device, done.RootElement.Clone())).Success);
        var afterReset = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandStatuses.Done, afterReset.LatestLockResetCommand!.Status);
        Assert.NotNull(afterReset.LatestLockResetCommand.DeliveredAtUtc);
        Assert.NotNull(afterReset.LatestLockResetCommand.FinishedAtUtc);
        Assert.Empty((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        var second = await service.RequestLockPasswordResetAsync(enrolled.Data.DeviceId, "admin");
        Assert.Equal(2, second.Data!.LatestLockResetCommand!.CommandId);

        // 查找设备在真表上走一遍：打开策略 → 心跳带位置（写一行）→ 下定位 / 响铃 → 停止响铃撤回没送到的响铃 → 查位置历史。
        document.FindDevice = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentFindDevicePolicy
        {
            Enabled = true,
            StoreCodes = ["1042"],
        };
        Assert.True((await service.SavePolicyAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 2, Document = document },
            "admin")).Success);
        Assert.True((await service.GetDevicePolicyAsync(device)).Data!.FindDevice.Enabled);
        using var located = System.Text.Json.JsonDocument.Parse("""
            {"location":{"reason":"periodic","latitude":-33.8688,"longitude":151.2093,"accuracyMeters":35,"provider":"fused",
             "capturedAtMs":1796000000000,"stale":false,"error":null,"wifi":{"ssid":"HB-Store","bssid":"aa:bb:cc:dd:ee:01"},
             "battery":{"percent":87,"charging":true}}}
            """);
        Assert.True((await service.RecordHeartbeatAsync(device, located.RootElement.Clone(), "203.0.113.9")).Success);
        var locate = await service.RequestFindDeviceCommandAsync(
            enrolled.Data.DeviceId, BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandTypes.Locate, "admin");
        Assert.True(locate.Success, locate.Message);
        Assert.Equal(3, locate.Data!.LatestFindCommand!.CommandId);
        Assert.True((await service.RequestFindDeviceCommandAsync(
            enrolled.Data.DeviceId, BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandTypes.Ring, "admin")).Success);
        Assert.True((await service.RequestFindDeviceCommandAsync(
            enrolled.Data.DeviceId, BlazorApp.Api.Services.DeviceAgent.DeviceAgentCommandTypes.StopRing, "admin")).Success);
        Assert.Equal(
            new[] { "reset_lock_password", "locate", "stop_ring" },
            (await service.GetDevicePolicyAsync(device)).Data!.Commands.Select(command => command.Type));
        var history = await service.GetLocationHistoryAsync(enrolled.Data.DeviceId, 7);
        var row = Assert.Single(history.Data!.Items);
        Assert.Equal(-33.8688, row.Latitude);
        Assert.Equal("aa:bb:cc:dd:ee:01", row.WifiBssid);
        Assert.Equal("203.0.113.9", row.ClientIp);
        var findListed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.True(findListed.CanFindDevice);
        Assert.False(findListed.LastHeartbeat!.Value.TryGetProperty("location", out _));

        // 电池监控在真表上走一遍：心跳带样本（两次 ≥ 50 ℃ 开过热告警）→ 列表带告警 → 曲线接口 → 每日任务
        // （SQL Server 上清理走 DELETE TOP 分批，只有真库走得到）→ 30 天前的样本、90 天前的位置被清掉。
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using var battery = System.Text.Json.JsonDocument.Parse($$"""
            {"sentAtMs":{{nowMs}},"battery":{"schema":1,"current":{"level":80,"cycleCount":850},"unavailable":{},
             "samples":{"fields":["seq","atMs","level","status","plugged","temperatureDeciC","voltageMv","health","chargingState","thermalStatus"],
             "rows":[[1,{{nowMs - 300_000}},80,2,1,510,4100,2,1,0],[2,{{nowMs}},80,2,1,520,4100,2,1,0]],"dropped":0} } }
            """);
        Assert.True((await service.RecordHeartbeatAsync(device, battery.RootElement.Clone())).Success);
        Assert.True((await service.RecordHeartbeatAsync(device, battery.RootElement.Clone())).Success);
        var batteryListed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.True(batteryListed.BatteryReporting);
        Assert.Equal(
            BlazorApp.Api.Services.DeviceAgent.DeviceAgentBatteryAlertTypes.Overheat,
            Assert.Single(batteryListed.BatteryAlerts).AlertType);
        var batteryHistory = await service.GetBatteryHistoryAsync(enrolled.Data.DeviceId, 1);
        Assert.True(batteryHistory.Success, batteryHistory.Message);
        Assert.Equal(2, batteryHistory.Data!.Samples.Count);
        await ExecuteNonQueryAsync(main, $"""
            INSERT dbo.DeviceAgentBatterySample (DeviceRowId, Seq, SampledAtUtc, ReceivedAtUtc)
            VALUES ('{device.Id}', 999, DATEADD(day, -31, SYSUTCDATETIME()), DATEADD(day, -31, SYSUTCDATETIME()));
            INSERT dbo.DeviceAgentLocation (DeviceRowId, DeviceId, StoreCode, Reason, ReceivedAtUtc, CreatedAt)
            VALUES (NEWID(), REPLICATE(N'b', 32), N'1042', N'periodic', DATEADD(day, -91, SYSUTCDATETIME()), SYSUTCDATETIME());
            """);
        var daily = await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Equal(1, daily.SamplesPurged);
        Assert.Equal(1, daily.LocationsPurged);
        Assert.Equal(1, daily.AlertsOpenedOrUpdated);
        Assert.Equal(2, (await service.GetBatteryHistoryAsync(enrolled.Data.DeviceId, 7)).Data!.Samples.Count);
        Assert.Single((await service.GetLocationHistoryAsync(enrolled.Data.DeviceId, 7)).Data!.Items);

        // 远程拍照在真表上走一遍：打开拍照子开关 → 心跳带 camera → 下指令（指令与 REQUESTED 审计同一事务）→ 上传两次
        // （第二次回原编号）→ 预检（次数、在不在门店）→ 列表 / 取图 / 保全 / 删除 → 到期清理；PhotoGuid、bigint 编号都走真类型。
        document.FindDevice.Photo = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentFindDevicePhotoPolicy
        {
            Enabled = true,
            StoreCodes = ["1042"],
        };
        Assert.True((await service.SavePolicyAsync(
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 3, Document = document },
            "admin")).Success);
        var photoStore = new InMemoryDeviceAgentPhotoStore();
        var photoService = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentService(
            db,
            new NoRustdeskArtifact(),
            new NoAgentArtifact(),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<BlazorApp.Api.Services.DeviceAgent.DeviceAgentService>.Instance,
            photoStore: photoStore);
        Assert.True((await photoService.GetDevicePolicyAsync(device)).Data!.FindDevice.Photo.Enabled);
        using var camera = System.Text.Json.JsonDocument.Parse("""
            {"camera":{"permission":"GRANTED","lenses":{"front":true,"back":true},"disabledByPolicy":false,
             "toggleLocked":true,"pendingUploads":0,"lastCapture":null}}
            """);
        Assert.True((await photoService.RecordHeartbeatAsync(device, camera.RootElement.Clone())).Success);
        var photoRequested = await photoService.RequestPhotoCommandAsync(
            enrolled.Data.DeviceId,
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoRequest { ReasonCode = "NOT_FOUND_IN_STORE", Acknowledged = true },
            "admin",
            "203.0.113.9");
        Assert.True(photoRequested.Success, photoRequested.Message);
        var photoCommandId = photoRequested.Data!.LatestPhotoCommand!.CommandId;
        Assert.Equal(
            BlazorApp.Api.Services.DeviceAgent.DeviceAgentErrorCodes.CommandPending,
            (await photoService.RequestPhotoCommandAsync(
                enrolled.Data.DeviceId,
                new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoRequest { ReasonCode = "SUSPECTED_STOLEN", Acknowledged = true },
                "admin")).ErrorCode);
        byte[] jpeg =
        [
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x04, 0xB0, 0x06, 0x40, 0x03,
            0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9,
        ];
        var uploaded = await photoService.RecordPhotoUploadAsync(device, photoCommandId, "front", jpeg, null, "false");
        Assert.True(uploaded.Success, uploaded.Message);
        var reupload = await photoService.RecordPhotoUploadAsync(device, photoCommandId, "front", jpeg, null, "false");
        Assert.True(reupload.Data!.Duplicate);
        Assert.Equal(uploaded.Data!.PhotoId, reupload.Data.PhotoId);
        var precheck = (await photoService.GetPhotoPrecheckAsync(enrolled.Data.DeviceId)).Data!;
        Assert.Equal(2, precheck.QuotaRemaining);
        Assert.True(precheck.CommandPending);
        Assert.Equal("STORE", precheck.Network);
        var photoListed = Assert.Single((await photoService.ListDevicesAsync()).Data!);
        Assert.True(photoListed.CanTakePhoto);
        Assert.Equal(1, photoListed.LatestPhotoUploadedCount);
        var photoGroup = Assert.Single((await photoService.GetPhotoListAsync(enrolled.Data.DeviceId, 30)).Data!.Groups);
        Assert.Equal("NOT_FOUND_IN_STORE", photoGroup.ReasonCode);
        var listedPhoto = Assert.Single(photoGroup.Photos);
        Assert.Equal((1600, 1200), (listedPhoto.Width, listedPhoto.Height));
        var photoId = listedPhoto.PhotoId.ToString();
        Assert.Equal(jpeg, (await photoService.GetPhotoContentAsync(photoId, download: false, "admin")).Data!.Bytes);
        var reason = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoActionRequest { Reason = "交给警方备案" };
        Assert.True((await photoService.SetPhotoHoldAsync(photoId, true, reason, "admin")).Data!.Held);
        Assert.Equal(
            BlazorApp.Api.Services.DeviceAgent.DeviceAgentErrorCodes.PhotoHeld,
            (await photoService.DeletePhotoAsync(photoId, reason, "admin")).ErrorCode);
        Assert.False((await photoService.SetPhotoHoldAsync(photoId, false, reason, "admin")).Data!.Held);
        Assert.Equal("DELETED", (await photoService.DeletePhotoAsync(photoId, reason, "admin")).Data!.State);
        Assert.Empty(photoStore.Objects);
        Assert.Equal(new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoPurgeResult(0, 0), await photoService.PurgeExpiredPhotosAsync(CancellationToken.None));
        Assert.Equal(1, (await photoService.GetPhotoListAsync(enrolled.Data.DeviceId, 30)).Data!.Groups[0].ViewCount);

        // 第 2 期拍照审计明细：在 SQL Server 上分页（OFFSET/FETCH + COUNT）、操作人 LOWER() 比较、
        // 平板「编号或序列号」的 OR 条件、按平板 IN 筛都能正确翻译（编号故意传大写，走按小写比的那一支）。
        // admin 的事件：REQUESTED / VIEWED / HELD / UNHELD / DELETED 共 5 条（被拒的删除不记）。
        var auditPage = await photoService.GetPhotoEventsAsync(new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoEventQuery
        {
            DeviceId = enrolled.Data.DeviceId.ToUpperInvariant(),
            Actor = "ADMIN",
            Page = 2,
            PageSize = 2,
        });
        Assert.True(auditPage.Success, auditPage.Message);
        Assert.Equal(5, auditPage.Data!.Total);
        Assert.Equal(2, auditPage.Data.Items.Count);
        Assert.All(auditPage.Data.Items, item => Assert.Equal(("admin", enrolled.Data.DeviceId), (item.Actor, item.DeviceId)));
        var uploadedEvent = Assert.Single((await photoService.GetPhotoEventsAsync(new BlazorApp.Api.Services.DeviceAgent.DeviceAgentPhotoEventQuery
        {
            EventType = "uploaded",
            CommandId = photoCommandId,
        })).Data!.Items);
        Assert.Equal(("device-agent", uploaded.Data.PhotoId, "front"), (uploadedEvent.Actor, uploadedEvent.PhotoId!.Value, uploadedEvent.Lens));

        // 设备级锁机在真表上走一遍：设成强制锁机（更新四列 + 自增编号的修改记录，同一个事务）→ 列表与记录都读得回来。
        var forced = await service.SetKioskOverrideAsync(
            enrolled.Data.DeviceId,
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentSetKioskOverrideRequest { Mode = "lock", Note = "测试机" },
            "admin");
        Assert.True(forced.Success, forced.Message);
        Assert.Equal("lock", Assert.Single((await service.ListDevicesAsync()).Data!).KioskOverride);
        var overrideHistory = Assert.Single((await service.GetKioskOverrideHistoryAsync(enrolled.Data.DeviceId)).Data!);
        Assert.Equal(1, overrideHistory.Id);
        Assert.Equal(("follow", "lock", "测试机"), (overrideHistory.FromMode, overrideHistory.ToMode, overrideHistory.Note));

        // 丢失模式在真表上走一遍：两人同时标记只成一个（过滤唯一索引 2601）→ 策略带 PIN → 平板确认 → 补传位置并去重 →
        // 断线重连（条件 UPDATE 抢占）→ 已找回 → 平板确认结案、清 PIN → 到期清理（DELETE TOP 分批）。
        var lostClock = new AdjustableTimeProvider();
        var lostService = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentService(
            db,
            new NoRustdeskArtifact(),
            new NoAgentArtifact(),
            Microsoft.Extensions.Logging.Abstractions.NullLogger<BlazorApp.Api.Services.DeviceAgent.DeviceAgentService>.Instance,
            lostClock,
            photoStore: photoStore,
            lostPinProtector: BlazorApp.Api.Security.DeviceAgentLostPinProtector.Create(
                new Microsoft.AspNetCore.DataProtection.EphemeralDataProtectionProvider()));
        static System.Text.Json.JsonElement LostHeartbeat(string lostMode)
        {
            using var parsed = System.Text.Json.JsonDocument.Parse(
                $$"""{"lockReset":{"tokenRegistered":true,"tokenActive":true},"lostMode":{{lostMode}} }""");
            return parsed.RootElement.Clone();
        }

        Assert.True((await lostService.RecordHeartbeatAsync(device, LostHeartbeat("""{"state":"NONE","userUnlocked":true}"""), "203.0.113.9")).Success);
        var markRequest = new BlazorApp.Api.Services.DeviceAgent.DeviceAgentMarkLostRequest
        {
            ReasonCode = "STOLEN",
            ContactPhone = "1300 123 456",
            Message = "This tablet has been reported lost.",
            SerialLast4 = enrolled.Data.DeviceId[^4..],
            Acknowledged = true,
            AcknowledgedInStore = true,
        };
        lostClock.BeforeRead = () =>
        {
            lostClock.BeforeRead = null;
            db.Ado.ExecuteCommand($"""
                INSERT dbo.DeviceAgentLostCase (DeviceRowId, DeviceId, StoreCode, IsOpen, Status, ReasonCode, ContactPhone, Message, Rev, MarkedBy, MarkedAtUtc, CreatedAt)
                VALUES ('{device.Id}', '{device.DeviceId}', N'1042', 1, N'OPEN', N'STOLEN', N'1300 123 456', N'Lost', 1, N'other', SYSUTCDATETIME(), SYSUTCDATETIME());
                """);
        };
        Assert.Equal(
            BlazorApp.Api.Services.DeviceAgent.DeviceAgentErrorCodes.LostModeActive,
            (await lostService.MarkLostAsync(enrolled.Data.DeviceId, markRequest, "admin")).ErrorCode);
        await ExecuteNonQueryAsync(main, "DELETE dbo.DeviceAgentLostCase;");

        var marked = await lostService.MarkLostAsync(enrolled.Data.DeviceId, markRequest, "admin", "203.0.113.20");
        Assert.True(marked.Success, marked.Message);
        var lostCaseId = marked.Data!.CaseId;
        var lostWire = (await lostService.GetDevicePolicyAsync(device, "198.51.100.7")).Data!.LostMode;
        Assert.True(lostWire.Active);
        Assert.Matches("^[0-9]{8}$", lostWire.Pin);
        Assert.Equal(lostWire.Pin, (await lostService.GetLostCasePinAsync(lostCaseId, "admin")).Data!.Pin);
        Assert.True((await lostService.RecordHeartbeatAsync(
            device,
            LostHeartbeat($$"""{"state":"ACTIVE","caseId":{{lostCaseId}},"rev":1,"userUnlocked":true,"pinApplied":true,"lockedAtMs":{{nowMs}} }"""),
            "198.51.100.7")).Success);
        Assert.Null((await lostService.GetDevicePolicyAsync(device, "198.51.100.7")).Data!.LostMode.Pin);
        using var lostPoints = System.Text.Json.JsonDocument.Parse($$"""
            {"caseId":{{lostCaseId}},"points":[
              {"seq":1,"capturedAtMs":{{nowMs - 3_600_000}},"latitude":-33.86,"longitude":151.2,"accuracyMeters":12.5,"provider":"fused","stale":false},
              {"seq":2,"capturedAtMs":{{nowMs}},"errorCode":"NO_FIX","wifiSsid":"x","wifiBssid":"bb:bb:bb:bb:bb:02"}]}
            """);
        Assert.Equal(2, (await lostService.RecordLostLocationsAsync(device, lostPoints.RootElement.Clone(), "198.51.100.7")).Data!.AckSeq);
        Assert.Equal(2, (await lostService.RecordLostLocationsAsync(device, lostPoints.RootElement.Clone(), "198.51.100.7")).Data!.AckSeq);
        Assert.Equal(2, (await lostService.GetLostCaseLocationsAsync(lostCaseId)).Data!.Items.Count);

        lostClock.Offset = TimeSpan.FromMinutes(30);
        Assert.True((await lostService.GetDevicePolicyAsync(device, "198.51.100.7")).Success);
        var reconnectedCase = Assert.Single((await lostService.GetLostCasesAsync(null, null)).Data!);
        Assert.Equal((1, true), (reconnectedCase.ReconnectCount, reconnectedCase.ReconnectUnacknowledged));
        Assert.True((await lostService.AcknowledgeLostCaseAsync(lostCaseId, "admin")).Success);
        Assert.True((await lostService.EditLostCaseAsync(
            lostCaseId,
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentEditLostCaseRequest { ContactPhone = "1300 123 456", Message = "Reward offered" },
            "admin")).Success);
        Assert.Equal(2, (await lostService.GetLostCaseAsync(lostCaseId)).Data!.Rev);
        Assert.Equal(lostCaseId, Assert.Single((await lostService.ListDevicesAsync()).Data!).LostCase!.CaseId);

        Assert.True((await lostService.MarkLostCaseFoundAsync(
            lostCaseId,
            new BlazorApp.Api.Services.DeviceAgent.DeviceAgentLostFoundRequest { ReasonCode = "FOUND", Note = "在仓库找到" },
            "admin")).Success);
        Assert.False((await lostService.GetDevicePolicyAsync(device, "198.51.100.7")).Data!.LostMode.Active);
        Assert.True((await lostService.RecordHeartbeatAsync(
            device,
            LostHeartbeat($$"""{"state":"NONE","userUnlocked":true,"releasedCaseId":{{lostCaseId}},"pinCleared":true}"""),
            "203.0.113.9")).Success);
        var closedCase = (await lostService.GetLostCaseAsync(lostCaseId)).Data!;
        Assert.Equal(("CLOSED", false), (closedCase.Status, closedCase.PinAvailable));
        Assert.Contains(closedCase.Events, item => item.EventType == "PIN_VIEWED");
        await ExecuteNonQueryAsync(main, $"""
            IF (SELECT COUNT(*) FROM dbo.DeviceAgentLostCase WHERE Id = {lostCaseId} AND PinCipher IS NULL AND IsOpen = 0) <> 1
                THROW 54989, 'The PIN was not erased on close.', 1;
            """);
        lostClock.Offset = TimeSpan.FromDays(89);
        await lostService.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Equal(2, (await lostService.GetLostCaseLocationsAsync(lostCaseId)).Data!.Items.Count);
        lostClock.Offset = TimeSpan.FromDays(92);
        await lostService.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Empty((await lostService.GetLostCaseLocationsAsync(lostCaseId)).Data!.Items);

        var revoked = await service.RevokeDeviceAsync(enrolled.Data.DeviceId, "admin");
        Assert.NotNull(revoked.Data!.RevokedAtUtc);
        Assert.Null(await service.AuthenticateAsync(enrolled.Data.DeviceId, enrolled.Data.DeviceKey));

        // 服务写完之后表结构仍与迁移一致（SqlSugar 没有偷偷改列）。
        await ExecuteNonQueryAsync(main, DeviceAgentSchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentCommandSchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLocationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentBatterySchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentPhotoSchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentKioskOverrideSchema.VerifySql);
        await ExecuteNonQueryAsync(main, DeviceAgentLostModeSchema.VerifySql);
    }

    /// <summary>系统时间加一个可调的偏移；读时间之前可以先插进一步，模拟另一个人抢在前面。</summary>
    private sealed class AdjustableTimeProvider : TimeProvider
    {
        public TimeSpan Offset { get; set; }

        public Action? BeforeRead { get; set; }

        public override DateTimeOffset GetUtcNow()
        {
            BeforeRead?.Invoke();
            return DateTimeOffset.UtcNow + Offset;
        }
    }

    private sealed class NoRustdeskArtifact : BlazorApp.Api.Services.DeviceAgent.IDeviceAgentRustdeskArtifactProvider
    {
        public BlazorApp.Api.Services.DeviceAgent.DeviceAgentRustdeskArtifact? Get() => null;
    }

    private sealed class NoAgentArtifact : BlazorApp.Api.Services.DeviceAgent.IDeviceAgentSelfArtifactProvider
    {
        public BlazorApp.Api.Services.DeviceAgent.DeviceAgentSelfArtifact? Get() => null;
    }

    /// <summary>远程照片的内存存储：集成测试只验真表，不连 COS。</summary>
    private sealed class InMemoryDeviceAgentPhotoStore : BlazorApp.Api.Services.DeviceAgent.IDeviceAgentPhotoStore
    {
        public Dictionary<string, byte[]> Objects { get; } = new(StringComparer.Ordinal);

        public bool IsConfigured => true;

        public Task<BlazorApp.Shared.DTOs.ApiResponse<string>> SaveAsync(string objectKey, byte[] bytes, CancellationToken cancellationToken = default)
        {
            Objects[objectKey] = bytes;
            return Task.FromResult(BlazorApp.Shared.DTOs.ApiResponse<string>.OK(objectKey));
        }

        public Task<BlazorApp.Shared.DTOs.ApiResponse<byte[]>> ReadAsync(string objectKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(BlazorApp.Shared.DTOs.ApiResponse<byte[]>.OK(Objects[objectKey]));

        public Task<BlazorApp.Shared.DTOs.ApiResponse<bool>> DeleteAsync(string objectKey, CancellationToken cancellationToken = default)
        {
            Objects.Remove(objectKey);
            return Task.FromResult(BlazorApp.Shared.DTOs.ApiResponse<bool>.OK(true));
        }
    }

    [SchemaMigrationSqlServerFact]
    public async Task App推送设备与发件箱_可重复执行_活动令牌过滤唯一_同通知同设备只入箱一次_并识别列键与过滤条件漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53500, missing.Number);

        await ExecuteNonQueryAsync(main, AppPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AppPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 活动令牌唯一：同一令牌第二个活动行报 2601（唯一索引冲突）；已撤销的历史行不占用唯一性，
        // 所以换人登录 = 撤销旧行 + 新建一行，这一序列必须能成功，同一令牌可以有任意多条历史行。
        const string token = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
        static string InsertDevice(string id, string user, string? revokeReason) => $"""
            INSERT dbo.AppPushDevice (PushDeviceId, UserGUID, Platform, ExpoPushToken, CreatedAtUtc, LastSeenAtUtc, RevokedAtUtc, RevokeReason)
            VALUES (N'{id}', N'{user}', N'ios', N'{token}', SYSUTCDATETIME(), SYSUTCDATETIME(), {(revokeReason == null ? "NULL" : "SYSUTCDATETIME()")}, {(revokeReason == null ? "NULL" : $"N'{revokeReason}'")});
            """;
        await ExecuteNonQueryAsync(main, InsertDevice("d1", "user-a", null));
        var duplicateActive = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, InsertDevice("d2", "user-b", null)));
        Assert.Equal(2601, duplicateActive.Number);
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.AppPushDevice SET RevokedAtUtc = SYSUTCDATETIME(), RevokeReason = N'reassigned' WHERE PushDeviceId = N'd1';
            """);
        await ExecuteNonQueryAsync(main, InsertDevice("d2", "user-b", null));
        await ExecuteNonQueryAsync(main, InsertDevice("d3", "user-c", "logout"));
        await ExecuteNonQueryAsync(main, InsertDevice("d4", "user-d", "logout"));

        // 发件箱：(通知, 设备) 唯一；同一通知对不同设备、同一设备的不同通知可以共存。
        static string InsertDelivery(string id, string notification, string device) => $"""
            INSERT dbo.AppPushDelivery (DeliveryId, NotificationId, PushDeviceId, UserGUID, State, Attempts, NextAttemptAtUtc, CreatedAtUtc)
            VALUES (N'{id}', N'{notification}', N'{device}', N'user-b', 0, 0, SYSUTCDATETIME(), SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, InsertDelivery("x1", "n1", "d2"));
        await ExecuteNonQueryAsync(main, InsertDelivery("x2", "n1", "d3"));
        await ExecuteNonQueryAsync(main, InsertDelivery("x3", "n2", "d2"));
        var duplicateDelivery = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, InsertDelivery("x4", "n1", "d2")));
        Assert.Equal(2601, duplicateDelivery.Number);

        // 列漂移：令牌列变短报 53501；改回后通过。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice;
            ALTER TABLE dbo.AppPushDevice ALTER COLUMN ExpoPushToken nvarchar(100) NOT NULL;
            """);
        var columnDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53501, columnDrift.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.AppPushDevice ALTER COLUMN ExpoPushToken nvarchar(200) NOT NULL;
            """);
        // 索引还没重建：门禁报 53502（索引缺失）；ApplySql 补建后通过（迁移可修复缺失的索引）。
        var indexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, indexMissing.Number);
        await ExecuteNonQueryAsync(main, AppPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 列可空性漂移同样不兼容。
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.AppPushDelivery SET LockedUntilUtc = SYSUTCDATETIME() WHERE LockedUntilUtc IS NULL;
            ALTER TABLE dbo.AppPushDelivery ALTER COLUMN LockedUntilUtc datetime2 NOT NULL;
            """);
        var nullableDrift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53501, nullableDrift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AppPushDelivery ALTER COLUMN LockedUntilUtc datetime2 NULL;");
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 活动令牌索引去掉过滤条件（变成令牌永久唯一）：53503；这会让换人登录撞唯一键，必须被门禁拦下。
        // 历史撤销行里同一令牌有多行，无过滤的唯一索引建不出来，先清掉历史行再模拟漂移。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice;
            DELETE FROM dbo.AppPushDevice WHERE RevokedAtUtc IS NOT NULL;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice (ExpoPushToken);
            """);
        var noFilter = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53503, noFilter.Number);
        // 过滤条件写错（RevokedAtUtc IS NOT NULL）同样不兼容。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice (ExpoPushToken) WHERE RevokedAtUtc IS NOT NULL;
            """);
        var wrongFilter = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53503, wrongFilter.Number);
        // 活动令牌索引不唯一：53502。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice;
            CREATE NONCLUSTERED INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice (ExpoPushToken) WHERE RevokedAtUtc IS NULL;
            """);
        var notUnique = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, notUnique.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDevice_ActiveToken ON dbo.AppPushDevice (ExpoPushToken) WHERE RevokedAtUtc IS NULL;
            """);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 发件箱唯一索引键列换序 / 多一列：53502；改回后通过。
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery (PushDeviceId, NotificationId);
            """);
        var reordered = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, reordered.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery (NotificationId, PushDeviceId, UserGUID);
            """);
        var extraKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, extraKey.Number);
        await ExecuteNonQueryAsync(main, """
            DROP INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery;
            CREATE UNIQUE NONCLUSTERED INDEX UX_AppPushDelivery_Notification_Device ON dbo.AppPushDelivery (NotificationId, PushDeviceId);
            """);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 状态/到期索引缺失 → 53502；ApplySql 补建。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_AppPushDelivery_State_NextAttempt ON dbo.AppPushDelivery;");
        var stateIndexMissing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, stateIndexMissing.Number);
        await ExecuteNonQueryAsync(main, AppPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 发件箱主键变成复合键：53502。
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.AppPushDelivery DROP CONSTRAINT PK_AppPushDelivery;
            ALTER TABLE dbo.AppPushDelivery ADD CONSTRAINT PK_AppPushDelivery PRIMARY KEY CLUSTERED (DeliveryId, NotificationId);
            """);
        var compositePk = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AppPushSchema.VerifySql));
        Assert.Equal(53502, compositePk.Number);
        await ExecuteNonQueryAsync(main, """
            ALTER TABLE dbo.AppPushDelivery DROP CONSTRAINT PK_AppPushDelivery;
            ALTER TABLE dbo.AppPushDelivery ADD CONSTRAINT PK_AppPushDelivery PRIMARY KEY CLUSTERED (DeliveryId);
            """);
        await ExecuteNonQueryAsync(main, AppPushSchema.VerifySql);

        // 迁移只新建这两张表，不碰任何别的表。
        await using var connection = new SqlConnection(main);
        await connection.OpenAsync();
        await using var command = new SqlCommand(
            "SELECT COUNT(*) FROM sys.tables WHERE [name] NOT IN (N'AppPushDevice', N'AppPushDelivery')", connection);
        Assert.Equal(0, Convert.ToInt32(await command.ExecuteScalarAsync()));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 客显广告版式_POSAPI抢先InitTables补列后_迁移仍收敛到同一签名()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        var mainDb = databases.CreateMainContext().Db;

        // 模拟部署顺序出错：旧广告表（含历史行）上先由新版 POS API 启动执行 InitTables 自行补列。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.Advertisement
            (
                Id nvarchar(200) NOT NULL PRIMARY KEY,
                Title nvarchar(200) NOT NULL,
                Description nvarchar(1000) NULL,
                MediaType nvarchar(20) NOT NULL,
                MediaUrl nvarchar(1000) NOT NULL,
                ThumbnailUrl nvarchar(1000) NULL,
                ObjectKey nvarchar(500) NOT NULL,
                OriginalFileName nvarchar(255) NOT NULL,
                ContentType nvarchar(100) NOT NULL,
                FileSize bigint NOT NULL,
                EffectiveStart datetime NOT NULL,
                EffectiveEnd datetime NOT NULL,
                IsEnabled bit NOT NULL,
                SortOrder int NOT NULL,
                CreatedAt datetime NOT NULL,
                CreatedBy nvarchar(200) NULL,
                UpdatedAt datetime NULL,
                UpdatedBy nvarchar(200) NULL,
                IsDeleted bit NOT NULL
            );
            INSERT dbo.Advertisement
                (Id, Title, MediaType, MediaUrl, ObjectKey, OriginalFileName, ContentType, FileSize,
                 EffectiveStart, EffectiveEnd, IsEnabled, SortOrder, CreatedAt, IsDeleted)
            VALUES (N'ad-1', N'Old', N'Image', N'https://cdn/ad-1.jpg', N'ads/2026/ad-1.jpg', N'ad-1.jpg', N'image/jpeg', 100,
                    '2026-01-01', '2026-12-31', 1, 1, '2026-01-01', 0);
            """);
        mainDb.CodeFirst.InitTables<BlazorApp.Shared.Models.HBweb.Advertisement, BlazorApp.Shared.Models.HBweb.AdvertisementStore>();

        // SqlSugar 补出的列没有具名默认约束与 CHECK：门禁拒绝，必须显式跑迁移。
        var beforeMigration = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql));
        Assert.Equal(52403, beforeMigration.Number);

        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AdvertisementOrientationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.Advertisement WHERE Id = N'ad-1' AND Orientation = N'Any') <> 1
                THROW 52416, 'Existing advertisement should be Any after convergence.', 1;
            """);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 门店小票资料下发服务_真实SQLServer下发_并发同店只产生一个版本且冲突映射409()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var mainContext = databases.CreateMainContext();
        var posmContext = databases.CreatePosmContext();
        // Store / 设备表只为本用例准备；两张新表走迁移 SQL，与生产建表方式一致。
        mainContext.Db.CodeFirst.InitTables<Store>();
        posmContext.Db.CodeFirst.InitTables<POSM_设备注册信息表>();
        await ExecuteNonQueryAsync(databases.MainConnectionString, StoreReceiptProfileReleaseSchema.ApplySql);
        // 快照表的 VoucherTerms / InstallmentTerms 两列由 20261008.002 迁移补上（Store 表由 CodeFirst 直接带出）。
        await ExecuteNonQueryAsync(databases.MainConnectionString, StoreReceiptTermsSchema.ApplySql);
        foreach (var (guid, code, name) in new[]
        {
            ("g-1", "S001", "Store 1"), ("g-2", "S002", "Store 2"), ("g-3", "S003", "Store 3"),
            ("g-4", "S004", "Store 4"), ("g-5", "S005", "Store 5"), ("g-6", "S006", "Store 6"),
        })
        {
            await mainContext.Db.Insertable(new Store { StoreGUID = guid, StoreCode = code, StoreName = name }).ExecuteCommandAsync();
        }
        await posmContext.Db.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = "hw-1", 系统设备编号 = "DEV-1", 分店代码 = "S001", 设备类型 = "POS", 设备系统 = "Windows", 设备状态 = 1, 设备授权码 = "a",
        }).ExecuteCommandAsync();
        await posmContext.Db.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = "hw-2", 系统设备编号 = "DEV-2", 分店代码 = "S001", 设备类型 = "pos", 设备系统 = "Android", 设备状态 = 1, 设备授权码 = "b",
        }).ExecuteCommandAsync();
        var service = new StoreReceiptProfileService(
            mainContext, posmContext, NullLogger<StoreReceiptProfileService>.Instance, TimeProvider.System);

        // 首次下发 v1，重复下发 unchanged，改资料后只有改过的店升到 v2（真实执行 UPDLOCK, HOLDLOCK 读取）。
        var first = await service.PublishAsync(new[] { "g-1", "g-2" }, "alice");
        Assert.True(first.Success, first.Message);
        Assert.All(first.Data!.Items, item => Assert.Equal(("published", 1), (item.Outcome, item.Version)));
        var again = await service.PublishAsync(new[] { "g-1", "g-2" }, "alice");
        Assert.Equal(2, again.Data!.UnchangedCount);
        await ExecuteNonQueryAsync(databases.MainConnectionString, "UPDATE dbo.Store SET Phone = N'0400' WHERE StoreGUID = N'g-1';");
        var third = await service.PublishAsync(new[] { "g-1", "g-2" }, "alice");
        Assert.Equal(
            new[] { ("g-1", "published", 2), ("g-2", "unchanged", 1) },
            third.Data!.Items.Select(item => (item.StoreGuid, item.Outcome, item.Version)).ToArray());

        // 设备应用情况：设备类型大小写不敏感，回执按设备当前门店隔离。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.PosReceiptProfileAck (DeviceCode, StoreCode, AppliedVersion, AppliedAtUtc, ClientKind)
            VALUES (N'DEV-1', N'S001', 2, SYSUTCDATETIME(), N'wpf'),
                   (N'DEV-2', N'S999', 9, SYSUTCDATETIME(), N'handheld');
            """);
        var status = (await service.GetStatusAsync(new[] { "g-1" })).Data!.Single();
        Assert.Equal("synced", status.Status);
        Assert.Equal(2, status.LatestVersion);
        Assert.Equal(DateTimeKind.Utc, status.PublishedAtUtc!.Value.Kind);
        Assert.Equal(2, status.DeviceTotal);
        Assert.Equal(1, status.DeviceApplied);
        var devices = (await service.GetDevicesAsync("g-1")).Data!.Devices;
        Assert.Equal(new[] { "DEV-1", "DEV-2" }, devices.Select(device => device.DeviceCode).ToArray());
        Assert.Equal(new int?[] { 2, null }, devices.Select(device => device.AppliedVersion).ToArray());
        Assert.Equal(new[] { true, false }, devices.Select(device => device.UpToDate).ToArray());

        // 并发下发同一家从未下发的店：HOLDLOCK 串行化，只会有一个事务写出 v1，其余读到后判为 unchanged，没有主键冲突。
        var sameStore = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ =>
            PublishWithFreshContextsAsync(databases, new[] { "g-3" })));
        Assert.All(sameStore, result => Assert.True(result.Success, result.Message));
        Assert.Equal(1, sameStore.Sum(result => result.Data!.PublishedCount));
        Assert.Equal(7, sameStore.Sum(result => result.Data!.UnchangedCount));
        Assert.Equal(1, await CountReleasesAsync(databases.MainConnectionString, "S003"));

        // 请求顺序相反的并发批量下发（g-4、g-5 互为逆序）：IN 列表按固定顺序申请锁，不死锁，每家店恰好一个 v1。
        var crossed = await Task.WhenAll(Enumerable.Range(0, 8).Select(index =>
            PublishWithFreshContextsAsync(databases, index % 2 == 0 ? new[] { "g-4", "g-5" } : new[] { "g-5", "g-4" })));
        Assert.All(crossed, result => Assert.True(result.Success, $"{result.ErrorCode}: {result.Message}"));
        Assert.Equal(2, crossed.Sum(result => result.Data!.PublishedCount));
        Assert.Equal(1, await CountReleasesAsync(databases.MainConnectionString, "S004"));
        Assert.Equal(1, await CountReleasesAsync(databases.MainConnectionString, "S005"));

        // 主键冲突（兜底路径）：钩子在同一事务里先写入 (S006, 1)，真实 SQL Server 报 2627，映射为 409 语义并整批回滚。
        var conflictMain = databases.CreateMainContext();
        var conflicting = new StoreReceiptProfileService(
            conflictMain.Db,
            databases.CreatePosmContext().Db,
            NullLogger<StoreReceiptProfileService>.Instance,
            TimeProvider.System,
            async () => await conflictMain.Db.Insertable(new StoreReceiptProfileRelease
            {
                StoreCode = "S006",
                Version = 1,
                StoreName = "抢先写入",
                PublishedAtUtc = DateTime.UtcNow,
            }).ExecuteCommandAsync());
        var conflict = await conflicting.PublishAsync(new[] { "g-6" }, "alice");
        Assert.False(conflict.Success);
        Assert.Equal("RECEIPT_PROFILE_PUBLISH_CONFLICT", conflict.ErrorCode);
        Assert.Equal(0, await CountReleasesAsync(databases.MainConnectionString, "S006"));
        var retried = await service.PublishAsync(new[] { "g-6" }, "alice");
        Assert.Equal(1, retried.Data!.Items.Single().Version);
    }

    private static Task<BlazorApp.Shared.DTOs.ApiResponse<StoreReceiptProfilePublishResultDto>> PublishWithFreshContextsAsync(
        IsolatedSchemaDatabases databases,
        string[] storeGuids) =>
        Task.Run(() => new StoreReceiptProfileService(
            databases.CreateMainContext(),
            databases.CreatePosmContext(),
            NullLogger<StoreReceiptProfileService>.Instance,
            TimeProvider.System).PublishAsync(storeGuids, "alice"));

    private static async Task<int> CountReleasesAsync(string connectionString, string storeCode)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT COUNT(*) FROM dbo.StoreReceiptProfileRelease WHERE StoreCode = @code";
        command.Parameters.AddWithValue("@code", storeCode);
        return (int)(await command.ExecuteScalarAsync())!;
    }

    [SchemaMigrationSqlServerFact]
    public async Task 找回密码验证码表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.UserPasswordResetCode (Id, UserGUID, Purpose, CodeHash, ExpiresAtUtc, CreatedAtUtc)
            VALUES (N'code-1', N'user-1', N'invite', REPLICATE(N'a', 64), DATEADD(HOUR, 72, SYSUTCDATETIME()), SYSUTCDATETIME());
            """);
        // 重复执行不得丢失已有验证码记录；FailedAttempts 默认 0。
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.UserPasswordResetCode WHERE Id = N'code-1' AND FailedAttempts = 0) <> 1
                THROW 51878, 'Existing password reset code row was lost.', 1;
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "DROP INDEX [IX_UserPasswordResetCode_User_Created] ON dbo.UserPasswordResetCode;"
        );
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.VerifySql));
        Assert.Equal(51877, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 验证码表新邮箱列_依赖原表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        // 原表不存在时拒绝执行，提示先跑 20261004.004。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeTargetEmailSchema.ApplySql));
        Assert.Equal(51880, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.UserPasswordResetCode (Id, UserGUID, Purpose, CodeHash, ExpiresAtUtc, CreatedAtUtc)
            VALUES (N'code-1', N'user-1', N'invite', REPLICATE(N'a', 64), DATEADD(HOUR, 72, SYSUTCDATETIME()), SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeTargetEmailSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeTargetEmailSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeTargetEmailSchema.VerifySql);
        // 原表门禁不受新增列影响；历史行保留且新列为空。
        await ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.UserPasswordResetCode WHERE Id = N'code-1' AND TargetEmail IS NULL) <> 1
                THROW 51879, 'Existing password reset code row was lost.', 1;
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.UserPasswordResetCode ALTER COLUMN TargetEmail nvarchar(100) NULL;"
        );
        var mismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, UserPasswordResetCodeTargetEmailSchema.VerifySql));
        Assert.Equal(51881, mismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 安卓原生最低构建号策略表_可重复执行_唯一过滤索引生效且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.VerifySql));
        Assert.Equal(51890, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.MobileAndroidNativeUpdatePolicy
                (Id, PolicyKey, Enabled, MinimumSupportedBuildNumber, ReleaseMessage, PolicyVersion, CreatedAt, CreatedBy)
            VALUES (NEWID(), N'mobile-android', 1, 63, N'msg', 1, SYSUTCDATETIME(), N'admin');
            """);
        // 重复执行不得丢失已有策略行；IsDeleted 默认 0。
        await ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.MobileAndroidNativeUpdatePolicy
                WHERE PolicyKey = N'mobile-android' AND MinimumSupportedBuildNumber = 63 AND IsDeleted = 0) <> 1
                THROW 51893, 'Existing mobile android policy row was lost.', 1;
            """);

        // 未删除行按 PolicyKey 唯一；软删除行不占唯一键。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, """
                INSERT dbo.MobileAndroidNativeUpdatePolicy (Id, PolicyKey, Enabled, PolicyVersion, CreatedAt)
                VALUES (NEWID(), N'mobile-android', 0, 1, SYSUTCDATETIME());
                """));
        Assert.Contains(duplicate.Number, new[] { 2601, 2627 });
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.MobileAndroidNativeUpdatePolicy (Id, PolicyKey, Enabled, PolicyVersion, CreatedAt, IsDeleted)
            VALUES (NEWID(), N'mobile-android', 0, 1, SYSUTCDATETIME(), 1);
            """);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.MobileAndroidNativeUpdatePolicy ALTER COLUMN ReleaseMessage nvarchar(500) NULL;"
        );
        var columnMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.VerifySql));
        Assert.Equal(51891, columnMismatch.Number);

        await ExecuteNonQueryAsync(
            databases.MainConnectionString,
            "ALTER TABLE dbo.MobileAndroidNativeUpdatePolicy ALTER COLUMN ReleaseMessage nvarchar(1000) NULL;"
        );
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            DROP INDEX [UX_MobileAndroidNativeUpdatePolicy_PolicyKey] ON dbo.MobileAndroidNativeUpdatePolicy;
            CREATE UNIQUE INDEX [UX_MobileAndroidNativeUpdatePolicy_PolicyKey]
                ON dbo.MobileAndroidNativeUpdatePolicy (PolicyKey) WHERE IsDeleted = 1;
            """);
        var indexMismatch = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.VerifySql));
        Assert.Equal(51892, indexMismatch.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 安卓原生策略作用域_可重复执行_存量行默认all_目标二选一约束生效且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        // 前置表（20261005.002）不存在时：迁移与门禁都报错，不会建出悬空的目标表。
        var noPolicyTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.ApplySql));
        Assert.Equal(51894, noPolicyTable.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, MobileAndroidNativeUpdatePolicySchema.ApplySql);
        // 先有一行存量策略：加列后它必须是 all，行为不变。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.MobileAndroidNativeUpdatePolicy
                (Id, PolicyKey, Enabled, MinimumSupportedBuildNumber, PolicyVersion, CreatedAt)
            VALUES (NEWID(), N'pos-ipad-android', 1, 11, 1, SYSUTCDATETIME());
            """);

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.VerifySql));
        Assert.Equal(51894, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.VerifySql);
        // 重复执行是空操作，且不丢存量行。
        await ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            IF (SELECT COUNT(*) FROM dbo.MobileAndroidNativeUpdatePolicy
                WHERE PolicyKey = N'pos-ipad-android' AND TargetScope = N'all' AND MinimumSupportedBuildNumber = 11) <> 1
                THROW 51898, 'Existing android policy row was lost or not defaulted to all.', 1;
            """);

        // 作用域只允许 all / stores / devices。
        var badScope = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, """
                UPDATE dbo.MobileAndroidNativeUpdatePolicy SET TargetScope = N'everyone';
                """));
        Assert.Equal(547, badScope.Number);

        // 目标行：门店与设备二选一，缺一或两者都有都被 CHECK 拒绝。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            DECLARE @p uniqueidentifier = (SELECT TOP 1 Id FROM dbo.MobileAndroidNativeUpdatePolicy);
            INSERT dbo.MobileAndroidNativeUpdatePolicyTarget (Id, PolicyId, TargetType, StoreGuid, CreatedAt)
                VALUES (NEWID(), @p, N'store', N'3c3f9d3a-0000-4000-8000-000000000001', SYSUTCDATETIME());
            INSERT dbo.MobileAndroidNativeUpdatePolicyTarget (Id, PolicyId, TargetType, DeviceRegistrationId, CreatedAt)
                VALUES (NEWID(), @p, N'device', 42, SYSUTCDATETIME());
            """);
        // 每个元组列顺序：Id, PolicyId, TargetType, StoreGuid, DeviceRegistrationId, CreatedAt。
        foreach (var invalid in new[]
        {
            "(NEWID(), @p, N'store', NULL, NULL, SYSUTCDATETIME())",
            "(NEWID(), @p, N'device', NULL, NULL, SYSUTCDATETIME())",
            "(NEWID(), @p, N'store', N'g', 7, SYSUTCDATETIME())",
            "(NEWID(), @p, N'other', N'g', NULL, SYSUTCDATETIME())",
        })
        {
            var rejected = await Assert.ThrowsAsync<SqlException>(() =>
                ExecuteNonQueryAsync(databases.MainConnectionString, $"""
                    DECLARE @p uniqueidentifier = (SELECT TOP 1 Id FROM dbo.MobileAndroidNativeUpdatePolicy);
                    INSERT dbo.MobileAndroidNativeUpdatePolicyTarget
                        (Id, PolicyId, TargetType, StoreGuid, DeviceRegistrationId, CreatedAt)
                    VALUES {invalid};
                    """));
            Assert.Equal(547, rejected.Number);
        }

        // 签名漂移：目标表列长度 → 51896；目标表 CHECK / PolicyId 过滤索引缺失 → 51897。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            ALTER TABLE dbo.MobileAndroidNativeUpdatePolicyTarget DROP CONSTRAINT CK_MobileAndroidNativeUpdatePolicyTarget_Target;
            ALTER TABLE dbo.MobileAndroidNativeUpdatePolicyTarget ALTER COLUMN StoreGuid nvarchar(50) NULL;
            """);
        var targetColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.VerifySql));
        Assert.Equal(51896, targetColumn.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            ALTER TABLE dbo.MobileAndroidNativeUpdatePolicyTarget ALTER COLUMN StoreGuid nvarchar(100) NULL;
            DROP INDEX [IX_MobileAndroidNativeUpdatePolicyTarget_PolicyId] ON dbo.MobileAndroidNativeUpdatePolicyTarget;
            """);
        var constraintOrIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, AndroidNativeUpdatePolicyScopeSchema.VerifySql));
        Assert.Equal(51897, constraintOrIndex.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商分类三表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql);

        // 唯一索引保证同一供应商同一站点键只有一行，重复插入必须被数据库拒绝。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, """
                INSERT dbo.LocalSupplierCategory
                    (CategoryGUID, LocalSupplierCode, CategoryName, ExternalKey, FullPath, Depth,
                     IsPromotional, PromotionalSource, IsActive, FirstSeenAt, LastSeenAt, CreatedAt)
                VALUES
                    (N'a', N'240', N'Office', N'/office', N'Office', 0, 0, N'pattern', 1, SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME()),
                    (N'b', N'240', N'Office', N'/office', N'Office', 0, 0, N'pattern', 1, SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME());
                """));
        Assert.Contains(duplicate.Number, new[] { 2601, 2627 });

        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "DROP INDEX [UX_LocalSupplierCategory_Supplier_ExternalKey] ON dbo.LocalSupplierCategory;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql));
        Assert.Equal(51933, missingIndex.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql);

        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "ALTER TABLE dbo.LocalSupplierCategoryProductAssignment ALTER COLUMN Source nvarchar(64) NOT NULL;");
        var driftedColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql));
        Assert.Equal(51931, driftedColumn.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 使用帮助FAQ两表_建表灌种子可重复执行且公开读取与签名门禁正确()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var runtime = databases.CreateRuntime();

        var missing = await Assert.ThrowsAsync<HelpFaqSchemaMismatchException>(() =>
            runtime.VerifyHelpFaqAsync(CancellationToken.None));
        Assert.NotNull(missing);

        // 首次：建表 + 灌入 19 组 / 82 问（收银端 29 + 大屏平板 29 + 移动端 24），全部已发布。
        await runtime.ApplyHelpFaqAsync(CancellationToken.None);
        await runtime.VerifyHelpFaqAsync(CancellationToken.None);
        Assert.Equal(19, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqGroup"));
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqQuestion"));
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString,
            "SELECT COUNT(*) FROM dbo.HelpFaqQuestion WHERE Status = N'Published' AND Version = 1 AND PublishedAt IS NOT NULL AND DraftJson IS NULL AND IsDeleted = 0 AND CreatedBy = N'system-seed' AND UpdatedBy = N'system-seed'"));
        Assert.Equal(29, await ScalarIntAsync(databases.MainConnectionString,
            "SELECT COUNT(*) FROM dbo.HelpFaqQuestion q JOIN dbo.HelpFaqGroup g ON g.GroupGUID = q.GroupGUID WHERE g.Tab = N'pos'"));

        // 重复执行：表非空直接跳过，行数不变（不重复灌入）。
        await runtime.ApplyHelpFaqAsync(CancellationToken.None);
        Assert.Equal(19, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqGroup"));
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqQuestion"));

        // 管理员删掉某题后再次执行迁移也不会补回（只要两表任一非空就跳过，绝不覆盖线上编辑）。
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "UPDATE dbo.HelpFaqQuestion SET IsDeleted = 1 WHERE Code = N'remove'");
        await runtime.ApplyHelpFaqAsync(CancellationToken.None);
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqQuestion"));
        Assert.Equal(1, await ScalarIntAsync(databases.MainConnectionString,
            "SELECT COUNT(*) FROM dbo.HelpFaqQuestion WHERE Code = N'remove' AND IsDeleted = 1"));
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "UPDATE dbo.HelpFaqQuestion SET IsDeleted = 0 WHERE Code = N'remove'");

        // 公开读服务在真实 SQL Server 方言下读出同样的树，且不含草稿。
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "UPDATE dbo.HelpFaqQuestion SET DraftJson = N'{\"secret\":true}'");
        var service = new HelpFaqPublicService(
            databases.CreateMainContext(),
            new Microsoft.Extensions.Caching.Memory.MemoryCache(
                new Microsoft.Extensions.Caching.Memory.MemoryCacheOptions()),
            NullLogger<HelpFaqPublicService>.Instance);
        var snapshot = await service.GetPublishedAsync();
        Assert.Equal(29, snapshot.Data.Tabs.Pos.Sum(g => g.Questions.Count));
        Assert.Equal(29, snapshot.Data.Tabs.Tablet.Sum(g => g.Questions.Count));
        Assert.Equal(24, snapshot.Data.Tabs.Mobile.Sum(g => g.Questions.Count));
        Assert.DoesNotContain("secret", System.Text.Json.JsonSerializer.Serialize(snapshot.Data), StringComparison.Ordinal);

        // Code 全局唯一：重复锚点必须被数据库拒绝。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, """
                INSERT dbo.HelpFaqQuestion
                    (QuestionGUID, GroupGUID, Code, TitleZh, TitleEn, WhereZh, WhereEn, StepsZh, StepsEn, SortOrder, CreatedAt)
                SELECT TOP 1 N'dup-guid', GroupGUID, Code, TitleZh, TitleEn, WhereZh, WhereEn, StepsZh, StepsEn, 999, SYSUTCDATETIME()
                FROM dbo.HelpFaqQuestion;
                """));
        Assert.Contains(duplicate.Number, new[] { 2601, 2627 });

        // 签名漂移：索引缺失 → 54203；列类型变化 → 54201；二者都被映射成专用异常。
        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "DROP INDEX [UX_HelpFaqQuestion_Code] ON dbo.HelpFaqQuestion;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, HelpFaqSchema.VerifySql));
        Assert.Equal(54203, missingIndex.Number);
        await Assert.ThrowsAsync<HelpFaqSchemaMismatchException>(() =>
            runtime.VerifyHelpFaqAsync(CancellationToken.None));

        // 重新 Apply 补回索引（建表 SQL 幂等），签名恢复。
        await ExecuteNonQueryAsync(databases.MainConnectionString, HelpFaqSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, HelpFaqSchema.VerifySql);

        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "ALTER TABLE dbo.HelpFaqGroup ALTER COLUMN TitleZh nvarchar(100) NOT NULL;");
        var driftedColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, HelpFaqSchema.VerifySql));
        Assert.Equal(54201, driftedColumn.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 使用帮助FAQ_协调器迁移登记账本且启动门禁通过()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var coordinator = databases.CreateCoordinator();

        var migrated = await coordinator.MigrateAsync(CancellationToken.None);
        Assert.True(migrated.Success, migrated.DiagnosticCode);
        await AssertHistoryTableAsync(
            databases.MainConnectionString,
            SqlServerSchemaMigrationRuntime.MainHistoryTable,
            SchemaMigrationCoordinator.HelpFaqMigrationId
        );
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqQuestion"));
        Assert.True((await coordinator.CheckAsync(CancellationToken.None)).Success);

        // 再次迁移：账本已登记，整步跳过，不重复灌入。
        Assert.True((await coordinator.MigrateAsync(CancellationToken.None)).Success);
        Assert.Equal(82, await ScalarIntAsync(databases.MainConnectionString, "SELECT COUNT(*) FROM dbo.HelpFaqQuestion"));

        // 实体不在 tableTypes：全新库基线不会抢先用 CodeFirst 建出签名不符的 FAQ 表（迁移成功即证明）。
    }

    [SchemaMigrationSqlServerFact]
    public async Task 未成年用工六表_可重复执行且未完成请求唯一并识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql));
        Assert.Equal(51980, missing.Number);

        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql);

        // 同一员工只能有一条 open 请求；已完成的历史请求不受限制。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.EmployeeMinorComplianceRequest (UserGUID, Status, CreatedAt) VALUES
                (N'u1', N'open', SYSUTCDATETIME()),
                (N'u1', N'completed', SYSUTCDATETIME()),
                (N'u1', N'cancelled', SYSUTCDATETIME());
            """);
        var duplicateOpen = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString,
                "INSERT dbo.EmployeeMinorComplianceRequest (UserGUID, Status, CreatedAt) VALUES (N'u1', N'open', SYSUTCDATETIME());"));
        Assert.Contains(duplicateOpen.Number, new[] { 2601, 2627 });

        // 验证码计数列有默认值，旧代码插入不带这些列也不会失败。
        await ExecuteNonQueryAsync(databases.MainConnectionString, """
            INSERT dbo.EmployeeMinorCompliance (UserGUID, Version, Status, StateCode, FormType, GuardianName, CreatedAt)
            VALUES (N'u1', 1, N'draft', N'QLD', N'QLD_CE1', N'Parent', SYSUTCDATETIME());
            """);

        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "DROP INDEX [UX_MinorRequest_OpenPerUser] ON dbo.EmployeeMinorComplianceRequest;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql));
        Assert.Equal(51984, missingIndex.Number);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.ApplySql);
        await ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql);

        await ExecuteNonQueryAsync(databases.MainConnectionString,
            "ALTER TABLE dbo.EmployeeMinorCompliance ALTER COLUMN GuardianOtpHash nvarchar(32) NULL;");
        var drifted = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, EmployeeMinorComplianceSchema.VerifySql));
        Assert.Equal(51981, drifted.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 供应商分类签名门禁_缺表时报缺失()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(databases.MainConnectionString, LocalSupplierCategorySchema.VerifySql));

        Assert.Equal(51930, missing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 老系统日志风险四表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var posm = databases.PosmConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql));
        Assert.Equal(51950, missing.Number);

        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql);

        // 非聚集索引被删后门禁必须报索引漂移，重跑 ApplySql 可补回。
        await ExecuteNonQueryAsync(posm,
            "DROP INDEX [IX_LegacyEmployeeLogReviewHistory_LogId] ON dbo.LegacyEmployeeLogReviewHistory;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql));
        Assert.Equal(51954, missingIndex.Number);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql);

        // 金额精度漂移由 precision/scale 段识别（Amount 在索引 INCLUDE 中，改列前须先删索引，校验先于索引段报错）。
        await ExecuteNonQueryAsync(posm, """
            DROP INDEX [IX_LegacyEmployeeLogImpacts_StoreCode_OperationTime] ON dbo.LegacyEmployeeLogImpacts;
            ALTER TABLE dbo.LegacyEmployeeLogImpacts ALTER COLUMN Amount decimal(18,4) NOT NULL;
            """);
        var driftedDecimal = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql));
        Assert.Equal(51952, driftedDecimal.Number);
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.LegacyEmployeeLogImpacts ALTER COLUMN Amount decimal(18,2) NOT NULL;");
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql);

        // nvarchar 长度按字节核对：nvarchar(500) 改成 nvarchar(250) 必须被识别。
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.LegacyEmployeeLogReviews ALTER COLUMN Note nvarchar(250) NULL;");
        var driftedColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, LegacyEmployeeLogRiskSchema.VerifySql));
        Assert.Equal(51951, driftedColumn.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 新收银审计风险三表_可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var posm = databases.PosmConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql));
        Assert.Equal(51970, missing.Number);

        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql);
        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql);

        // 非聚集索引被删后门禁必须报索引漂移，重跑 ApplySql 可补回。
        await ExecuteNonQueryAsync(posm,
            "DROP INDEX [IX_PosOperationAuditReviewHistory_EventId] ON dbo.PosOperationAuditReviewHistory;");
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql));
        Assert.Equal(51974, missingIndex.Number);
        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql);

        // nvarchar 长度按字节核对：nvarchar(500) 改成 nvarchar(250) 必须被识别。
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.PosOperationAuditReviews ALTER COLUMN Note nvarchar(250) NULL;");
        var driftedColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosOperationAuditRiskSchema.VerifySql));
        Assert.Equal(51971, driftedColumn.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店收银入口首选三列加约束_依赖Store表_可重复执行且签名与约束门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // Store 表不存在：拒绝执行与校验。
        var missingApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.ApplySql));
        Assert.Equal(54100, missingApply.Number);
        var missingVerify = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54100, missingVerify.Number);

        // 迁移前形态：Store 只有旧列（桩表，含已有数据）。缺列时门禁报 54101。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.Store
            (
                StoreGUID nvarchar(50) NOT NULL PRIMARY KEY,
                StoreCode nvarchar(50) NOT NULL
            );
            INSERT dbo.Store (StoreGUID, StoreCode) VALUES (N'g-1', N'S001');
            """);
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54101, beforeApply.Number);

        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql);
        // 重复执行是空操作；旧行保留，三个新列对旧行是 NULL（= 未设置，收银端按 edge 处理）。
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.Store WHERE StoreGUID = N'g-1' AND StoreCode = N'S001'
                AND PosApiEntryMode IS NULL AND PosApiEntryUpdatedAt IS NULL AND PosApiEntryUpdatedBy IS NULL) <> 1
                THROW 54190, 'Existing store row was changed.', 1;
            """);

        // CHECK 约束：NULL 与三个白名单值能写入，其它值（含大小写不同、空串）被拒。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.Store SET PosApiEntryMode = N'aws' WHERE StoreGUID = N'g-1';");
        await ExecuteNonQueryAsync(main, "UPDATE dbo.Store SET PosApiEntryMode = N'direct' WHERE StoreGUID = N'g-1';");
        await ExecuteNonQueryAsync(main, "UPDATE dbo.Store SET PosApiEntryMode = N'edge' WHERE StoreGUID = N'g-1';");
        await ExecuteNonQueryAsync(main, "UPDATE dbo.Store SET PosApiEntryMode = NULL WHERE StoreGUID = N'g-1';");
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(
            main, "UPDATE dbo.Store SET PosApiEntryMode = N'tencent' WHERE StoreGUID = N'g-1';"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(
            main, "UPDATE dbo.Store SET PosApiEntryMode = N'' WHERE StoreGUID = N'g-1';"));

        // 约束被删或被禁用都必须被门禁识别；重跑 ApplySql 可补回被删的约束。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store NOCHECK CONSTRAINT CK_Store_PosApiEntryMode;");
        var disabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54101, disabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store DROP CONSTRAINT CK_Store_PosApiEntryMode;");
        var dropped = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54101, dropped.Number);
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql);

        // 列宽漂移（nvarchar(16) → nvarchar(8)）与类型漂移（datetime2 → datetime）都被门禁识别；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store DROP CONSTRAINT CK_Store_PosApiEntryMode; ALTER TABLE dbo.Store ALTER COLUMN PosApiEntryMode nvarchar(8) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54101, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store ALTER COLUMN PosApiEntryMode nvarchar(16) NULL;");
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store ALTER COLUMN PosApiEntryUpdatedAt datetime NULL;");
        var type = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql));
        Assert.Equal(54101, type.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.Store ALTER COLUMN PosApiEntryUpdatedAt datetime2 NULL;");
        await ExecuteNonQueryAsync(main, StorePosApiEntrySchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 设备入口回显两列_设备表不存在时空操作_存在时可重复执行且签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var posm = databases.PosmConnectionString;

        // 空 POSM 库没有设备表（基线不创建它，生产库里早已存在）：Apply / Verify 都是空操作，迁移链不会因此中断。
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql);

        // 迁移前形态：设备表只有旧列（桩表，含已有数据）。
        await ExecuteNonQueryAsync(posm, """
            CREATE TABLE dbo.[POSM_设备注册信息表]
            (
                ID int IDENTITY(1,1) NOT NULL PRIMARY KEY,
                [系统设备编号] nvarchar(50) NOT NULL
            );
            INSERT dbo.[POSM_设备注册信息表] ([系统设备编号]) VALUES (N'POS-01');
            """);
        var beforeApply = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql));
        Assert.Equal(54111, beforeApply.Number);

        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql);
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.ApplySql);
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql);
        await ExecuteNonQueryAsync(posm, """
            IF (SELECT COUNT(*) FROM dbo.[POSM_设备注册信息表] WHERE [系统设备编号] = N'POS-01'
                AND LastApiEntry IS NULL AND LastApiEntryAt IS NULL) <> 1
                THROW 54190, 'Existing device row was changed.', 1;
            """);

        // 列宽漂移与类型漂移被识别。
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.[POSM_设备注册信息表] ALTER COLUMN LastApiEntry nvarchar(8) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql));
        Assert.Equal(54111, width.Number);
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.[POSM_设备注册信息表] ALTER COLUMN LastApiEntry nvarchar(16) NULL;");
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.[POSM_设备注册信息表] ALTER COLUMN LastApiEntryAt datetime NULL;");
        var type = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql));
        Assert.Equal(54111, type.Number);
        await ExecuteNonQueryAsync(posm, "ALTER TABLE dbo.[POSM_设备注册信息表] ALTER COLUMN LastApiEntryAt datetime2 NULL;");
        await ExecuteNonQueryAsync(posm, PosDeviceApiEntrySchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 收银入口按日用量表_可重复执行_主键与入口约束生效_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表不存在：校验报 54300。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54300, missing.Number);

        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql);
        // 重复执行是空操作：已写入的数据不受影响。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PosApiEntryUsageDaily (UsageDate, StoreCode, Entry, RequestCount, Status4xxCount, Status5xxCount, UpdatedAt)
            VALUES ('2026-10-25', N'S001', N'edge', 10, 2, 1, SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.PosApiEntryUsageDaily WHERE RequestCount = 10 AND Status4xxCount = 2 AND Status5xxCount = 1) <> 1
                THROW 54390, 'Existing usage row was changed.', 1;
            """);

        // 主键：同一 (日期, 分店, 入口) 不能重复；未鉴权请求的分店为空串，是合法键值。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PosApiEntryUsageDaily (UsageDate, StoreCode, Entry, UpdatedAt)
            VALUES ('2026-10-25', N'S001', N'edge', SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PosApiEntryUsageDaily (UsageDate, StoreCode, Entry, UpdatedAt)
            VALUES ('2026-10-25', N'', N'unknown', SYSUTCDATETIME());
            """);

        // 入口 CHECK 白名单：只允许 edge / aws / direct / unknown。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PosApiEntryUsageDaily (UsageDate, StoreCode, Entry, UpdatedAt)
            VALUES ('2026-10-25', N'S001', N'tencent', SYSUTCDATETIME());
            """));

        // 约束被禁用 / 删除都必须被门禁识别（54303）；重跑 ApplySql 不会补回约束（只建表），需显式修复后再通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily NOCHECK CONSTRAINT CK_PosApiEntryUsageDaily_Entry;");
        var disabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54303, disabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily WITH CHECK CHECK CONSTRAINT CK_PosApiEntryUsageDaily_Entry;");
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql);

        // 列宽漂移（nvarchar(16) → nvarchar(8)）与类型漂移（datetime2 → datetime，二者 max_length 都是 8，只能靠类型名识别）被识别（54301）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily DROP CONSTRAINT CK_PosApiEntryUsageDaily_Entry;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily DROP CONSTRAINT PK_PosApiEntryUsageDaily;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ALTER COLUMN Entry nvarchar(8) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54301, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ALTER COLUMN Entry nvarchar(16) NOT NULL;");

        // 主键缺失 → 54302；补回主键后再缺约束 → 54303。
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54302, noPrimaryKey.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ADD CONSTRAINT PK_PosApiEntryUsageDaily PRIMARY KEY CLUSTERED (UsageDate, StoreCode, Entry);");
        var noCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54303, noCheck.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ADD CONSTRAINT CK_PosApiEntryUsageDaily_Entry CHECK (Entry IN (N'edge', N'aws', N'direct', N'unknown'));");
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ALTER COLUMN UpdatedAt datetime NOT NULL;");
        var type = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql));
        Assert.Equal(54301, type.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosApiEntryUsageDaily ALTER COLUMN UpdatedAt datetime2 NOT NULL;");
        await ExecuteNonQueryAsync(main, PosApiEntryUsageSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 主API入口按日用量表_可重复执行_主键与两个约束生效_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表不存在：校验报 54320。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54320, missing.Number);

        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql);
        // 重复执行是空操作：已写入的数据不受影响。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MainApiEntryUsageDaily (UsageDate, Entry, ClientKind, RequestCount, Status4xxCount, Status5xxCount, UpdatedAt)
            VALUES ('2026-10-27', N'direct', N'web', 10, 2, 1, SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            IF (SELECT COUNT(*) FROM dbo.MainApiEntryUsageDaily WHERE RequestCount = 10 AND Status4xxCount = 2 AND Status5xxCount = 1) <> 1
                THROW 54390, 'Existing usage row was changed.', 1;
            """);

        // 主键：同一 (日期, 入口, 类别) 不能重复。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MainApiEntryUsageDaily (UsageDate, Entry, ClientKind, UpdatedAt)
            VALUES ('2026-10-27', N'direct', N'web', SYSUTCDATETIME());
            """));

        // 两个 CHECK 白名单：入口只允许 edge / aws / direct / unknown，类别只允许 web / app / other。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MainApiEntryUsageDaily (UsageDate, Entry, ClientKind, UpdatedAt)
            VALUES ('2026-10-27', N'tencent', N'web', SYSUTCDATETIME());
            """));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MainApiEntryUsageDaily (UsageDate, Entry, ClientKind, UpdatedAt)
            VALUES ('2026-10-27', N'edge', N'Mozilla/5.0', SYSUTCDATETIME());
            """));

        // 约束被禁用 → 54323 / 54324；修复后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily NOCHECK CONSTRAINT CK_MainApiEntryUsageDaily_Entry;");
        var entryDisabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54323, entryDisabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily WITH CHECK CHECK CONSTRAINT CK_MainApiEntryUsageDaily_Entry;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily NOCHECK CONSTRAINT CK_MainApiEntryUsageDaily_ClientKind;");
        var kindDisabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54324, kindDisabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily WITH CHECK CHECK CONSTRAINT CK_MainApiEntryUsageDaily_ClientKind;");
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql);

        // 列宽漂移（nvarchar(16) → nvarchar(8)）与类型漂移（datetime2 → datetime）被识别（54321）；主键缺失 → 54322。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily DROP CONSTRAINT CK_MainApiEntryUsageDaily_ClientKind;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily DROP CONSTRAINT CK_MainApiEntryUsageDaily_Entry;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily DROP CONSTRAINT PK_MainApiEntryUsageDaily;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ALTER COLUMN ClientKind nvarchar(8) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54321, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ALTER COLUMN ClientKind nvarchar(16) NOT NULL;");

        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54322, noPrimaryKey.Number);
        // 键列顺序不对（Entry 在前）同样被识别。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ADD CONSTRAINT PK_MainApiEntryUsageDaily PRIMARY KEY CLUSTERED (Entry, UsageDate, ClientKind);");
        var wrongOrder = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54322, wrongOrder.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily DROP CONSTRAINT PK_MainApiEntryUsageDaily;");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ADD CONSTRAINT PK_MainApiEntryUsageDaily PRIMARY KEY CLUSTERED (UsageDate, Entry, ClientKind);");

        var noEntryCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54323, noEntryCheck.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ADD CONSTRAINT CK_MainApiEntryUsageDaily_Entry CHECK (Entry IN (N'edge', N'aws', N'direct', N'unknown'));");
        var noKindCheck = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54324, noKindCheck.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ADD CONSTRAINT CK_MainApiEntryUsageDaily_ClientKind CHECK (ClientKind IN (N'web', N'app', N'other'));");
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ALTER COLUMN UpdatedAt datetime NOT NULL;");
        var type = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql));
        Assert.Equal(54321, type.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MainApiEntryUsageDaily ALTER COLUMN UpdatedAt datetime2 NOT NULL;");
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB连接与分店映射_两张新表_权限码入库不授权_可重复执行且识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表不存在：校验报 54330。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql));
        Assert.Equal(54330, missing.Number);

        // 迁移前形态：权限表存在，且已有一条别的权限码与一个角色授权（迁移不得动它们）。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL, IsDeleted bit NOT NULL);
            INSERT dbo.HbwebSysPermissions (Id, Code, Name, Category, CreatedAt, IsDeleted)
            VALUES (N'p-1', N'Orders.View', N'查看订单', N'分店订货', SYSUTCDATETIME(), 0);
            """);

        await ExecuteNonQueryAsync(main, MyobConnectionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);
        // 权限码幂等入库，类别用既有的「系统管理」；重复执行不产生第二行，已有权限码不变。
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Myob.Connection.Manage' AND Category = N'系统管理' AND IsDeleted = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Orders.View' AND Category = N'分店订货'"));

        // 重复执行不影响已写入的连接。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobConnection (ConnectionGuid, BusinessId, BusinessName, Abn, Status, AuthorizedAt, CreatedAt)
            VALUES (N'c-1', N'biz-1', N'Hot Bargain Pty Ltd', N'51824753556', N'Active', SYSUTCDATETIME(), SYSUTCDATETIME());
            INSERT dbo.MyobStoreMapping (StoreCode, ConnectionGuid, MappedAt) VALUES (N'1001', N'c-1', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.MyobConnection WHERE ConnectionGuid = N'c-1' AND BusinessName = N'Hot Bargain Pty Ltd'"));

        // 同一个公司文件只能有一条连接（BusinessId 唯一）；一个分店只能映射一个连接（StoreCode 主键）。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobConnection (ConnectionGuid, BusinessId, BusinessName, Status, AuthorizedAt, CreatedAt)
            VALUES (N'c-2', N'biz-1', N'Duplicate', N'Active', SYSUTCDATETIME(), SYSUTCDATETIME());
            """));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobStoreMapping (StoreCode, ConnectionGuid, MappedAt) VALUES (N'1001', N'c-1', SYSUTCDATETIME());
            """));
        // Status 白名单。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobConnection (ConnectionGuid, BusinessId, BusinessName, Status, AuthorizedAt, CreatedAt)
            VALUES (N'c-3', N'biz-3', N'Bad status', N'Revoked', SYSUTCDATETIME(), SYSUTCDATETIME());
            """));

        // 约束被禁用 → 54334；修复后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobConnection NOCHECK CONSTRAINT CK_MyobConnection_Status;");
        var checkDisabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql));
        Assert.Equal(54334, checkDisabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobConnection WITH CHECK CHECK CONSTRAINT CK_MyobConnection_Status;");
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);

        // 唯一索引被换成非唯一 → 54333。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_MyobConnection_BusinessId ON dbo.MyobConnection;");
        await ExecuteNonQueryAsync(main, "CREATE NONCLUSTERED INDEX UX_MyobConnection_BusinessId ON dbo.MyobConnection (BusinessId);");
        var notUnique = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql));
        Assert.Equal(54333, notUnique.Number);
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_MyobConnection_BusinessId ON dbo.MyobConnection;");
        await ExecuteNonQueryAsync(main, "CREATE UNIQUE NONCLUSTERED INDEX UX_MyobConnection_BusinessId ON dbo.MyobConnection (BusinessId);");
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);

        // 列类型 / 宽度漂移 → 54331。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobConnection ALTER COLUMN LastError nvarchar(100) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql));
        Assert.Equal(54331, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobConnection ALTER COLUMN LastError nvarchar(500) NULL;");
        await ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql);

        // 主键缺失 → 54332。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobStoreMapping DROP CONSTRAINT PK_MyobStoreMapping;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobConnectionSchema.VerifySql));
        Assert.Equal(54332, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB员工绑定_三张新表_过滤唯一索引允许解绑后重绑_权限码入库不授权_可重复执行且识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54340, missing.Number);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(36) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NULL,
                Category nvarchar(100) NULL, Description nvarchar(1000) NULL, CreatedAt datetime2 NOT NULL,
                CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL, IsDeleted bit NOT NULL);
            INSERT dbo.HbwebSysPermissions (Id, Code, Name, Category, CreatedAt, IsDeleted)
            VALUES (N'p-1', N'Orders.View', N'查看订单', N'分店订货', SYSUTCDATETIME(), 0);
            """);

        // 过滤索引要求 QUOTED_IDENTIFIER ON：迁移 SQL 自己设置，所以直接执行即可。
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Myob.Employee.Bind' AND Category = N'系统管理' AND IsDeleted = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Orders.View' AND Category = N'分店订货'"));

        // 绑定：一个员工在一个公司文件里只有一张有效卡；一张卡只绑一个员工。
        const string insertLink = """
            SET QUOTED_IDENTIFIER ON;
            INSERT dbo.EmployeeMyobLink (LinkGuid, UserGuid, ConnectionGuid, MyobEmployeeUid, MatchMethod, BoundAt, UnboundAt)
            VALUES (N'{0}', N'{1}', N'c-1', N'{2}', N'Manual', SYSUTCDATETIME(), {3});
            """;
        string Link(string link, string user, string card, bool unbound = false) =>
            string.Format(insertLink, link, user, card, unbound ? "SYSUTCDATETIME()" : "NULL");

        await ExecuteNonQueryAsync(main, Link("l-1", "u-1", "card-1"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, Link("l-2", "u-1", "card-2")));  // 同员工第二张有效卡
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, Link("l-3", "u-2", "card-1")));  // 同一张卡给第二个人
        await ExecuteNonQueryAsync(main, "UPDATE dbo.EmployeeMyobLink SET UnboundAt = SYSUTCDATETIME() WHERE LinkGuid = N'l-1';");
        // 软解绑后：历史行不再占用名额，原员工可以重新绑定，原卡也可以绑给别人；历史行可以有多条。
        await ExecuteNonQueryAsync(main, Link("l-4", "u-1", "card-1"));
        await ExecuteNonQueryAsync(main, Link("l-5", "u-9", "card-9", unbound: true));
        await ExecuteNonQueryAsync(main, Link("l-6", "u-9", "card-9", unbound: true));
        Assert.Equal(4, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.EmployeeMyobLink"));
        // MatchMethod 白名单。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            SET QUOTED_IDENTIFIER ON;
            INSERT dbo.EmployeeMyobLink (LinkGuid, UserGuid, ConnectionGuid, MyobEmployeeUid, MatchMethod, BoundAt)
            VALUES (N'l-x', N'u-7', N'c-1', N'card-7', N'Guess', SYSUTCDATETIME());
            """));

        // 发薪公司：(员工, 分店, 生效日) 唯一；忽略名单：(连接, 员工卡) 主键。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.EmployeePayrollEmployer (EmployerGuid, UserGuid, StoreCode, ConnectionGuid, EffectiveFrom, CreatedAt)
            VALUES (N'e-1', N'u-1', N'1013', N'c-1', '2026-10-26', SYSUTCDATETIME());
            INSERT dbo.MyobEmployeeIgnore (ConnectionGuid, MyobEmployeeUid, IgnoredAt) VALUES (N'c-1', N'card-5', SYSUTCDATETIME());
            """);
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.EmployeePayrollEmployer (EmployerGuid, UserGuid, StoreCode, ConnectionGuid, EffectiveFrom, CreatedAt)
            VALUES (N'e-2', N'u-1', N'1013', NULL, '2026-10-26', SYSUTCDATETIME());
            """));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobEmployeeIgnore (ConnectionGuid, MyobEmployeeUid, IgnoredAt) VALUES (N'c-1', N'card-5', SYSUTCDATETIME());
            """));
        // 重复执行迁移不影响已有数据。
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.EmployeePayrollEmployer"));

        // 过滤唯一索引被换成无过滤的唯一索引 → 54343（否则解绑后无法重绑）。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_EmployeeMyobLink_Connection_Uid_Active ON dbo.EmployeeMyobLink;");
        await ExecuteNonQueryAsync(main, "DELETE dbo.EmployeeMyobLink WHERE UnboundAt IS NOT NULL;");
        await ExecuteNonQueryAsync(main, "CREATE UNIQUE NONCLUSTERED INDEX UX_EmployeeMyobLink_Connection_Uid_Active ON dbo.EmployeeMyobLink (ConnectionGuid, MyobEmployeeUid);");
        var noFilter = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54343, noFilter.Number);
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_EmployeeMyobLink_Connection_Uid_Active ON dbo.EmployeeMyobLink;");
        await ExecuteNonQueryAsync(main, "SET QUOTED_IDENTIFIER ON; CREATE UNIQUE NONCLUSTERED INDEX UX_EmployeeMyobLink_Connection_Uid_Active ON dbo.EmployeeMyobLink (ConnectionGuid, MyobEmployeeUid) WHERE [UnboundAt] IS NULL;");
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql);

        // 发薪公司唯一索引缺失 → 54344。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_EmployeePayrollEmployer_User_Store_From ON dbo.EmployeePayrollEmployer;");
        var noEmployerIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54344, noEmployerIndex.Number);
        await ExecuteNonQueryAsync(main, "CREATE UNIQUE NONCLUSTERED INDEX UX_EmployeePayrollEmployer_User_Store_From ON dbo.EmployeePayrollEmployer (UserGuid, StoreCode, EffectiveFrom);");
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql);

        // CHECK 被禁用 → 54345。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.EmployeeMyobLink NOCHECK CONSTRAINT CK_EmployeeMyobLink_MatchMethod;");
        var checkDisabled = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54345, checkDisabled.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.EmployeeMyobLink WITH CHECK CHECK CONSTRAINT CK_EmployeeMyobLink_MatchMethod;");

        // 列宽漂移 → 54341；主键缺失 → 54342。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.EmployeeMyobLink ALTER COLUMN MyobName nvarchar(100) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54341, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.EmployeeMyobLink ALTER COLUMN MyobName nvarchar(200) NULL;");
        await ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobEmployeeIgnore DROP CONSTRAINT PK_MyobEmployeeIgnore;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeBindingSchema.VerifySql));
        Assert.Equal(54342, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资类别映射_新表_可重复执行_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategorySchema.VerifySql));
        Assert.Equal(54350, missing.Number);

        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayCategoryMapping (ConnectionGuid, WeekdayUid, UpdatedAt)
            VALUES (N'c-1', N'cat-weekday', SYSUTCDATETIME());
            """);
        // 重复执行不影响已写入的映射；一个公司文件只能有一行。
        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobPayCategoryMapping WHERE WeekdayUid = N'cat-weekday'"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayCategoryMapping (ConnectionGuid, UpdatedAt) VALUES (N'c-1', SYSUTCDATETIME());
            """));

        // 列宽漂移 → 54351；主键缺失 → 54352。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayCategoryMapping ALTER COLUMN SundayUid nvarchar(20) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategorySchema.VerifySql));
        Assert.Equal(54351, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayCategoryMapping ALTER COLUMN SundayUid nvarchar(50) NULL;");
        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.VerifySql);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayCategoryMapping DROP CONSTRAINT PK_MyobPayCategoryMapping;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategorySchema.VerifySql));
        Assert.Equal(54352, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 员工界面偏好表_可重复执行_主键生效_签名门禁识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表不存在：校验报 54380。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserPreferenceSchema.VerifySql));
        Assert.Equal(54380, missing.Number);

        await ExecuteNonQueryAsync(main, UserPreferenceSchema.ApplySql);
        await ExecuteNonQueryAsync(main, UserPreferenceSchema.VerifySql);
        // 重复执行是空操作：员工已保存的偏好不受影响。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.UserPreference (UserGUID, PreferenceKey, PreferenceValue, UpdatedAtUtc)
            VALUES (N'user-1', N'pos-wpf.colorTheme', N'Graphite', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, UserPreferenceSchema.ApplySql);
        await ExecuteNonQueryAsync(main, UserPreferenceSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.UserPreference WHERE UserGUID = N'user-1' AND PreferenceValue = N'Graphite'"));

        // 主键：同一员工同一偏好键只能一行；不同偏好键可并存。
        // 只认主键冲突（2627），避免语句本身写错也被当成「主键生效」。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.UserPreference (UserGUID, PreferenceKey, PreferenceValue, UpdatedAtUtc)
            VALUES (N'user-1', N'pos-wpf.colorTheme', N'Paper', SYSUTCDATETIME());
            """));
        Assert.Equal(2627, duplicate.Number);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.UserPreference (UserGUID, PreferenceKey, PreferenceValue, UpdatedAtUtc)
            VALUES (N'user-1', N'pos-ipad.colorTheme', N'Paper', SYSUTCDATETIME());
            """);

        // 主键被删 → 54382；列宽漂移 → 54381。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.UserPreference DROP CONSTRAINT PK_UserPreference;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserPreferenceSchema.VerifySql));
        Assert.Equal(54382, noPrimaryKey.Number);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.UserPreference ALTER COLUMN PreferenceValue nvarchar(50) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, UserPreferenceSchema.VerifySql));
        Assert.Equal(54381, width.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资类别映射_临时工周末两列_旧表加列_可重复执行_保留既有映射_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54353。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.VerifySql));
        Assert.Equal(54353, noTable.Number);

        // 旧表（20261027.004）已有一行映射，加列后映射原样保留，新列为 NULL。
        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayCategoryMapping (ConnectionGuid, WeekdayUid, SaturdayUid, UpdatedAt)
            VALUES (N'c-1', N'cat-weekday', N'cat-sat', SYSUTCDATETIME());
            """);
        var lacksColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.VerifySql));
        Assert.Equal(54354, lacksColumns.Number);

        await ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.MyobPayCategoryMapping WHERE SaturdayUid = N'cat-sat' AND SaturdayCasualUid IS NULL AND SundayCasualUid IS NULL"));

        // 重复执行不报错、不影响已写入的新列值。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.MyobPayCategoryMapping SET SaturdayCasualUid = N'cat-sat-casual' WHERE ConnectionGuid = N'c-1';");
        await ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobPayCategoryMapping WHERE SaturdayCasualUid = N'cat-sat-casual'"));

        // 列宽漂移 → 54354。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayCategoryMapping ALTER COLUMN SundayCasualUid nvarchar(20) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryCasualSchema.VerifySql));
        Assert.Equal(54354, width.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资类别映射_公共假期两列_旧表加列_可重复执行_保留既有映射_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54355。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.VerifySql));
        Assert.Equal(54355, noTable.Number);

        // 旧表（20261027.004）已有一行映射，加列后映射原样保留，新列为 NULL。
        await ExecuteNonQueryAsync(main, MyobPayCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayCategoryMapping (ConnectionGuid, WeekdayUid, SaturdayUid, UpdatedAt)
            VALUES (N'c-1', N'cat-weekday', N'cat-sat', SYSUTCDATETIME());
            """);
        var lacksColumns = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.VerifySql));
        Assert.Equal(54356, lacksColumns.Number);

        await ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.MyobPayCategoryMapping WHERE SaturdayUid = N'cat-sat' AND PublicHolidayUid IS NULL AND PublicHolidayCasualUid IS NULL"));

        // 重复执行不报错、不影响已写入的新列值。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.MyobPayCategoryMapping SET PublicHolidayUid = N'cat-ph' WHERE ConnectionGuid = N'c-1';");
        await ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobPayCategoryMapping WHERE PublicHolidayUid = N'cat-ph'"));

        // 列宽漂移 → 54356。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayCategoryMapping ALTER COLUMN PublicHolidayCasualUid nvarchar(20) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayCategoryPublicHolidaySchema.VerifySql));
        Assert.Equal(54356, width.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 短信发送记录表_新表_可重复执行_识别列漂移和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54410。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql));
        Assert.Equal(54410, noTable.Number);

        await ExecuteNonQueryAsync(main, SmsSendLogSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql);

        // 重复执行不报错、不丢已写入的行。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SmsSendLog (Id, Purpose, PhoneHash, PhoneMask, Segments, Status, CreatedAtUtc)
            VALUES (N'log-1', N'GuardianVerificationCode', N'hash', N'x', 1, N'Sent', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SmsSendLog"));

        // 列宽漂移 → 54411。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SmsSendLog ALTER COLUMN PhoneMask nvarchar(10) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql));
        Assert.Equal(54411, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SmsSendLog ALTER COLUMN PhoneMask nvarchar(20) NOT NULL;");
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql);

        // 号码索引缺失 → 54413；重新执行迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_SmsSendLog_Phone ON dbo.SmsSendLog;");
        var noPhoneIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql));
        Assert.Equal(54413, noPhoneIndex.Number);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql);

        // 时间索引缺失 → 54414；重新执行迁移补回，行仍在。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_SmsSendLog_Created ON dbo.SmsSendLog;");
        var noCreatedIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql));
        Assert.Equal(54414, noCreatedIndex.Number);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SmsSendLogSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SmsSendLog"));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 员工通知批次表加发件名列_依赖批次表_保留已有行_可重复执行_识别缺列和签名漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 批次表还没建（20261106.001 未执行）：Apply 与 Verify 都是 54462，不会顺手建表。
        var applyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.ApplySql));
        Assert.Equal(54462, applyNoTable.Number);
        var verifyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql));
        Assert.Equal(54462, verifyNoTable.Number);

        // 加列之前就存在的「老批次」：迁移后必须原样保留，新列为 NULL（= 按默认发件名处理）。
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StaffNotificationBatch (Id, TemplateKey, TemplateName, CreatedBy, CreatedByUserGuid, SendEmail, SendSms, Status, TotalCount, CreatedAtUtc)
            VALUES (N'b-old', N'account-activated', N'x', N'admin', N'u-1', 1, 1, N'completed', 1, SYSUTCDATETIME());
            """);

        // 列还没加：只读门禁报 54463。
        var noColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql));
        Assert.Equal(54463, noColumn.Number);

        await ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationBatch WHERE Id = N'b-old' AND SmsSenderId IS NULL"));

        // 加了列之后，原来的员工通知只读门禁仍然通过（它只校验自己列出的列，不拒绝多出来的列）。
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 可重复执行：不报错、不重复加列、不丢数据；新列能写入发件名。
        await ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.StaffNotificationBatch SET SmsSenderId = N'ANTPOS' WHERE Id = N'b-old';");
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationBatch WHERE SmsSenderId = N'ANTPOS'"));

        // 列宽漂移 → 54463；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationBatch ALTER COLUMN SmsSenderId nvarchar(16) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql));
        Assert.Equal(54463, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationBatch ALTER COLUMN SmsSenderId nvarchar(32) NULL;");
        await ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql);

        // 可空性漂移（历史批次没有发件名，列必须可空）→ 54463。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationBatch ALTER COLUMN SmsSenderId nvarchar(32) NOT NULL;");
        var nullable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSmsSenderSchema.VerifySql));
        Assert.Equal(54463, nullable.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 预订单总部调整标记三列_依赖订货行表_保留已有行_可重复执行_识别缺列和签名漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 订货行表还没建（20261023.001 未执行）：Apply 与 Verify 都是 54010，不会顺手建表。
        var applyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.ApplySql));
        Assert.Equal(54010, applyNoTable.Number);
        var verifyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql));
        Assert.Equal(54010, verifyNoTable.Number);

        // 加列之前就存在的订货行：迁移后必须原样保留，新列全部为 NULL（= 没被总部改过）。
        await ExecuteNonQueryAsync(main, SupplierPreorderSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.SupplierPreorderStoreOrderLine (LineGuid, OrderGuid, FormGuid, ItemGuid, Cartons, UpdatedAtUtc)
            VALUES (N'l-old', N'o-1', N'f-1', N'i-1', 3, SYSUTCDATETIME());
            """);

        // 列还没加：只读门禁报 54011。
        var noColumn = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql));
        Assert.Equal(54011, noColumn.Number);

        await ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SupplierPreorderStoreOrderLine WHERE LineGuid = N'l-old' AND Cartons = 3 AND HqOriginalCartons IS NULL AND HqAdjustedAtUtc IS NULL AND HqAdjustedBy IS NULL"));

        // 可重复执行：不报错、不重复加列、不丢数据；新列能写入。
        await ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.SupplierPreorderStoreOrderLine SET HqOriginalCartons = 3, HqAdjustedAtUtc = SYSUTCDATETIME(), HqAdjustedBy = N'sean' WHERE LineGuid = N'l-old';");
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SupplierPreorderStoreOrderLine WHERE HqOriginalCartons = 3 AND HqAdjustedBy = N'sean'"));

        // 列宽漂移 → 54011；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderStoreOrderLine ALTER COLUMN HqAdjustedBy nvarchar(50) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql));
        Assert.Equal(54011, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderStoreOrderLine ALTER COLUMN HqAdjustedBy nvarchar(100) NULL;");
        await ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql);

        // 缺一列 → 54011。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SupplierPreorderStoreOrderLine DROP COLUMN HqAdjustedAtUtc;");
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, SupplierPreorderHqAdjustSchema.VerifySql));
        Assert.Equal(54011, missing.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 扫码打包七张表_新表_可重复执行_箱号唯一_权限码只入库一次_识别列漂移和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54480。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackingSchema.VerifySql));
        Assert.Equal(54480, missing.Number);

        // 新建、可重复执行；重复执行不丢数据。
        await ExecuteNonQueryAsync(main, PackingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PackCarton
                (CartonGUID, CartonNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc)
            VALUES (N'c-1', N'BX2611130001', 1, N'1013', N'1013', N'Sunnybank', 0, SYSUTCDATETIME(), N'u-1', N'Lily', SYSUTCDATETIME());
            INSERT dbo.PackCartonItem (CartonGUID, ProductCode, Quantity, UpdatedAtUtc, UpdatedByName)
            VALUES (N'c-1', N'P-1', 24, SYSUTCDATETIME(), N'Lily');
            """);
        await ExecuteNonQueryAsync(main, PackingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonNo = N'BX2611130001'"));
        Assert.Equal(24, await ScalarIntAsync(main, "SELECT Quantity FROM dbo.PackCartonItem WHERE CartonGUID = N'c-1' AND ProductCode = N'P-1'"));

        // 箱号是标签上的条码内容：重号必须被唯一索引挡住。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PackCarton
                (CartonGUID, CartonNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc)
            VALUES (N'c-2', N'BX2611130001', 1, N'1013', N'1013', N'Sunnybank', 0, SYSUTCDATETIME(), N'u-1', N'Lily', SYSUTCDATETIME());
            """));
        Assert.Equal(2601, duplicate.Number);

        // 列类型漂移 → 54481；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackPallet ALTER COLUMN ConsignmentNo nvarchar(50) NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackingSchema.VerifySql));
        Assert.Equal(54481, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackPallet ALTER COLUMN ConsignmentNo nvarchar(100) NULL;");
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);

        // 缺唯一索引 → 54482；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_PackPallet_PalletNo ON dbo.PackPallet;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackingSchema.VerifySql));
        Assert.Equal(54482, noIndex.Number);
        await ExecuteNonQueryAsync(main, PackingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 拣货记录所装箱列_只加一个可空列_可重复执行_不动既有记录_识别缺列和类型漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 先有拣货记录表（拣货建表迁移）：此时还没有所装箱列 → 54483。
        await ExecuteNonQueryAsync(main, WarehouseOrderPickingSchema.ApplySql);
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql));
        Assert.Equal(54483, missing.Number);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.WarehouseOrderPickRecord
                (RecordGUID, OrderGUID, DetailGUID, ProductCode, QuantityDelta, Source, PickerUserGuid, PickerName, ClientRequestId, CreatedAtUtc)
            VALUES (N'r-old', N'o-1', N'd-1', N'P-1', 12, 1, N'u-1', N'Alex', NEWID(), SYSUTCDATETIME());
            """);

        // 新增列、可重复执行；旧记录的新列为 NULL，数据不丢。
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.WarehouseOrderPickRecord WHERE RecordGUID = N'r-old' AND QuantityDelta = 12 AND CartonGUID IS NULL"));
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.WarehouseOrderPickRecord
                (RecordGUID, OrderGUID, DetailGUID, ProductCode, QuantityDelta, Source, PickerUserGuid, PickerName, ClientRequestId, CreatedAtUtc, CartonGUID)
            VALUES (N'r-new', N'o-1', N'd-1', N'P-1', 12, 1, N'u-1', N'Alex', NEWID(), SYSUTCDATETIME(), N'0194c0de0000000000000000000000aa');
            """);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.WarehouseOrderPickRecord WHERE CartonGUID = N'0194c0de0000000000000000000000aa'"));

        // 拣货建表迁移的校验不受新增列影响（只校验既有列的签名）。
        await ExecuteNonQueryAsync(main, WarehouseOrderPickingSchema.VerifySql);

        // 类型 / 长度漂移 → 54483；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WarehouseOrderPickRecord ALTER COLUMN CartonGUID nvarchar(32) NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql));
        Assert.Equal(54483, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WarehouseOrderPickRecord ALTER COLUMN CartonGUID nvarchar(50) NULL;");
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql);

        // 缺列 → 54483；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.WarehouseOrderPickRecord DROP COLUMN CartonGUID;");
        var dropped = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql));
        Assert.Equal(54483, dropped.Number);
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.ApplySql);
        await ExecuteNonQueryAsync(main, WarehouseOrderPickRecordCartonSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 空箱标批次表与箱新增五列_可重复执行_不动既有箱_请求编号唯一_识别缺表缺列漂移和缺索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 扫码打包六张表先建好，此时还没有批次表 → 54484。
        await ExecuteNonQueryAsync(main, PackingSchema.ApplySql);
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql));
        Assert.Equal(54484, missing.Number);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PackCarton
                (CartonGUID, CartonNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc)
            VALUES (N'c-old', N'BX2611140001', 1, N'1013', N'1013', N'Sunnybank', 0, SYSUTCDATETIME(), N'u-1', N'Lily', SYSUTCDATETIME());
            """);

        // 新建、可重复执行；旧箱的新列全部为 NULL，数据不丢。
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID = N'c-old' AND BatchGUID IS NULL AND BatchSeq IS NULL AND ActivatedAtUtc IS NULL AND LabelPrintCount IS NULL AND LabelPrintedAtUtc IS NULL"));
        // 扫码打包迁移的校验不受新增列影响。
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);

        // 批次可写；同一请求编号只能有一个批次（幂等重放靠它）。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PackCartonBatch
                (BatchGUID, OwnerCode, [Count], FirstCartonNo, LastCartonNo, DestinationType, ClientRequestId, CreatedAtUtc, CreatedByUserGuid, CreatedByName)
            VALUES (N'b-1', N'WAREHOUSE', 2, N'BX2611150001', N'BX2611150002', 0, '5f0f5f0f-0000-4000-8000-000000000001', SYSUTCDATETIME(), N'u-1', N'Lily');
            INSERT dbo.PackCarton
                (CartonGUID, CartonNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc, BatchGUID, BatchSeq)
            VALUES (N'c-b1', N'BX2611150001', 1, N'WAREHOUSE', N'WAREHOUSE', N'HB WAREHOUSE', 0, SYSUTCDATETIME(), N'u-1', N'Lily', SYSUTCDATETIME(), N'b-1', 1);
            """);
        var duplicateRequest = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PackCartonBatch
                (BatchGUID, OwnerCode, [Count], FirstCartonNo, LastCartonNo, DestinationType, ClientRequestId, CreatedAtUtc, CreatedByUserGuid, CreatedByName)
            VALUES (N'b-2', N'WAREHOUSE', 1, N'BX2611150003', N'BX2611150003', 0, '5f0f5f0f-0000-4000-8000-000000000001', SYSUTCDATETIME(), N'u-1', N'Lily');
            """));
        Assert.Equal(2601, duplicateRequest.Number);

        // 列类型漂移 → 54485；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackCarton ALTER COLUMN LabelPrintCount bigint NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql));
        Assert.Equal(54485, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackCarton ALTER COLUMN LabelPrintCount int NULL;");
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);

        // 缺过滤索引 → 54486；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_PackCarton_Batch ON dbo.PackCarton;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql));
        Assert.Equal(54486, noIndex.Number);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);

        // 缺列 → 54485；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackCarton DROP COLUMN LabelPrintedAtUtc;");
        var dropped = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql));
        Assert.Equal(54485, dropped.Number);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 箱和托盘加最新修改人_可重复执行_旧数据只按时间完全相等补人_对不上留空_识别缺列和漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, PackingSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.ApplySql);
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackUpdatedBySchema.VerifySql));
        Assert.Equal(53221, missing.Number);

        // c-new 没改过；c-item 最后一次是扫商品；c-event 最后一次是封箱；c-ship 随整托发出；c-unknown 查不出是谁。
        await ExecuteNonQueryAsync(main, """
            DECLARE @created datetime2 = '2026-12-01T01:00:00.1234567', @updated datetime2 = '2026-12-02T02:00:00.7654321';
            INSERT dbo.PackCarton
                (CartonGUID, CartonNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc, DispatchedAtUtc, DispatchedByName)
            VALUES
                (N'c-new', N'BX2612010001', 1, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @created, NULL, NULL),
                (N'c-item', N'BX2612010002', 1, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @updated, NULL, NULL),
                (N'c-event', N'BX2612010003', 2, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @updated, NULL, NULL),
                (N'c-ship', N'BX2612010004', 3, N'1013', N'1013', N'Sunnybank', 2, @created, N'u-1', N'Lily', @updated, @updated, N'Dan'),
                (N'c-unknown', N'BX2612010005', 1, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @updated, NULL, NULL);
            INSERT dbo.PackCartonItem (CartonGUID, ProductCode, Quantity, UpdatedAtUtc, UpdatedByName)
            VALUES (N'c-item', N'P-1', 1, @created, N'Lily'), (N'c-item', N'P-2', 1, @updated, N'Tom'), (N'c-unknown', N'P-1', 1, @created, N'Lily');
            INSERT dbo.PackPallet
                (PalletGUID, PalletNo, Status, OwnerCode, OriginCode, OriginName, DestinationType, CreatedAtUtc, CreatedByUserGuid, CreatedByName, UpdatedAtUtc)
            VALUES
                (N'p-new', N'PL261201001', 1, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @created),
                (N'p-event', N'PL261201002', 2, N'1013', N'1013', N'Sunnybank', 0, @created, N'u-1', N'Lily', @updated);
            INSERT dbo.PackEvent (EventGUID, TargetType, TargetGUID, [Action], Detail, OperatorUserGuid, OperatorName, CreatedAtUtc)
            VALUES
                (N'e-1', 1, N'c-new', 1, NULL, N'u-1', N'Lily', @created),
                (N'e-2', 1, N'c-event', 4, NULL, N'u-2', N'Tom', @updated),
                (N'e-3', 2, N'p-event', 4, NULL, N'u-3', N'Morgan', @updated);
            """);

        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID = N'c-item' AND UpdatedByName = N'Tom'"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID = N'c-event' AND UpdatedByName = N'Tom'"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID = N'c-ship' AND UpdatedByName = N'Dan'"));
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID IN (N'c-new', N'c-unknown') AND UpdatedByName IS NULL"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackPallet WHERE PalletGUID = N'p-event' AND UpdatedByName = N'Morgan'"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackPallet WHERE PalletGUID = N'p-new' AND UpdatedByName IS NULL"));
        // 更新时间没被碰过。
        Assert.Equal(4, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE UpdatedAtUtc = '2026-12-02T02:00:00.7654321'"));

        // 重跑不覆盖已有的修改人。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.PackCarton SET UpdatedByName = N'Keep' WHERE CartonGUID = N'c-item';");
        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PackCarton WHERE CartonGUID = N'c-item' AND UpdatedByName = N'Keep'"));
        // 更早的两个打包迁移的校验不受新增列影响。
        await ExecuteNonQueryAsync(main, PackingSchema.VerifySql);
        await ExecuteNonQueryAsync(main, PackBlankCartonsSchema.VerifySql);

        // 列长漂移、缺列都识别得出；重跑迁移补回缺列。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackPallet ALTER COLUMN UpdatedByName nvarchar(50) NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PackUpdatedBySchema.VerifySql));
        Assert.Equal(53221, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PackPallet DROP COLUMN UpdatedByName;");
        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.ApplySql);
        await ExecuteNonQueryAsync(main, PackUpdatedBySchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 店长创建加班标记列_已有行默认0_可重复执行_旧版插入不带该列也能写()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.AttendanceApproval (Id int IDENTITY(1,1) PRIMARY KEY, ApprovalGuid nvarchar(50) NOT NULL);
            INSERT dbo.AttendanceApproval (ApprovalGuid) VALUES (N'old-1');
            """);
        Assert.Equal(53250, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.VerifySql);
        }
        // 回滚到旧版主 API 时，插入语句不带这一列，走默认值。
        await ExecuteNonQueryAsync(main, "INSERT dbo.AttendanceApproval (ApprovalGuid) VALUES (N'old-2');");
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceApproval WHERE IsManagerCreated = 0"));

        // 全新库由基线按实体建表：列已经在、但没有默认值，迁移要把默认值补上。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.AttendanceApproval DROP CONSTRAINT DF_AttendanceApproval_IsManagerCreated;");
        Assert.Equal(53250, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, AttendanceManagerOvertimeSchema.VerifySql);
        }
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店位置新表_可重复执行_真实实体可存可改_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        Assert.Equal(53260, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreLocationSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, StoreLocationSchema.ApplySql);
            await ExecuteNonQueryAsync(main, StoreLocationSchema.VerifySql);
        }
        Assert.Equal(0, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StoreLocation"));

        // 用真实服务写两次：同一家店只有一行，经纬度精度不丢。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.Store (StoreGUID nvarchar(50) NOT NULL PRIMARY KEY, IsDeleted bit NOT NULL);
            INSERT dbo.Store (StoreGUID, IsDeleted) VALUES (N's-1', 0);
            """);
        using var db = new SqlSugar.SqlSugarClient(new SqlSugar.ConnectionConfig
        {
            ConnectionString = main,
            DbType = SqlSugar.DbType.SqlServer,
            IsAutoCloseConnection = true,
            InitKeyType = SqlSugar.InitKeyType.Attribute,
        });
        var service = new BlazorApp.Api.Services.StoreLocations.StoreLocationService(db, TimeProvider.System);
        foreach (var latitude in new[] { -27.4, -27.4697707 })
        {
            var saved = await service.SetAsync(
                "s-1", new BlazorApp.Shared.DTOs.SetStoreLocationDto { Latitude = latitude, Longitude = 153.0251235 }, "alice");
            Assert.True(saved.Success, saved.Message);
        }
        var row = Assert.Single((await service.GetAllAsync()).Data!);
        Assert.Equal((-27.4697707, 153.0251235, "alice"), (row.Latitude, row.Longitude, row.UpdatedBy));

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreLocation ALTER COLUMN Latitude real NOT NULL;");
        Assert.Equal(53261, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreLocationSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreLocation ALTER COLUMN Latitude float NOT NULL; ALTER TABLE dbo.StoreLocation DROP CONSTRAINT PK_StoreLocation;");
        Assert.Equal(53262, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreLocationSchema.VerifySql))).Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 漏打卡审核改版_可重复执行_旧记录默认已插过修正卡_补工时一周一张_迟到记录一班一条()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.AttendancePunchAdjustment (Id int IDENTITY(1,1) PRIMARY KEY, AdjustmentGuid nvarchar(50) NOT NULL);
            CREATE TABLE dbo.AttendanceApproval (Id int IDENTITY(1,1) PRIMARY KEY, ApprovalGuid nvarchar(50) NOT NULL,
                ApplicantUserGuid nvarchar(50) NOT NULL, StoreCode nvarchar(50) NOT NULL);
            INSERT dbo.AttendancePunchAdjustment (AdjustmentGuid) VALUES (N'old-1');
            INSERT dbo.AttendanceApproval (ApprovalGuid, ApplicantUserGuid, StoreCode) VALUES (N'a-1', N'u', N's'), (N'a-2', N'u', N's');
            """);
        Assert.Equal(53290, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceWorkTimeReviewSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, AttendanceWorkTimeReviewSchema.ApplySql);
            await ExecuteNonQueryAsync(main, AttendanceWorkTimeReviewSchema.VerifySql);
        }
        // 旧版主 API 插入时不带新列。
        await ExecuteNonQueryAsync(main, "INSERT dbo.AttendancePunchAdjustment (AdjustmentGuid) VALUES (N'old-2');");
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendancePunchAdjustment WHERE IsWorkTimeOnly = 0"));

        // 其他类型的审核没有周，互不影响；同一员工、分店、周只能有一张补工时。
        await ExecuteNonQueryAsync(main, "UPDATE dbo.AttendanceApproval SET MakeupWeekStart = '2026-12-14' WHERE ApprovalGuid = N'a-1';");
        Assert.Equal(2601, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(
            main, "UPDATE dbo.AttendanceApproval SET MakeupWeekStart = '2026-12-14' WHERE ApprovalGuid = N'a-2';"))).Number);

        using var db = new SqlSugar.SqlSugarClient(new SqlSugar.ConnectionConfig
        {
            ConnectionString = main,
            DbType = SqlSugar.DbType.SqlServer,
            IsAutoCloseConnection = true,
            InitKeyType = SqlSugar.InitKeyType.Attribute,
        });
        BlazorApp.Shared.Models.AttendanceLatenessRecord Record(bool earlyLeave) => new()
        {
            StoreCode = "s", UserGuid = "u", ScheduleGuid = "sched", PunchGuid = "p", Minutes = 18, IsEarlyLeave = earlyLeave,
            WorkDate = new DateTime(2026, 12, 15), ScheduleStartLocal = new DateTime(2026, 12, 15, 10, 0, 0),
            ScheduleEndLocal = new DateTime(2026, 12, 15, 16, 0, 0), PunchTimeLocal = new DateTime(2026, 12, 15, 10, 18, 0),
            CreatedAtUtc = new DateTime(2026, 12, 15, 14, 0, 0),
        };
        await db.Insertable(Record(false)).ExecuteCommandAsync();
        await db.Insertable(Record(true)).ExecuteCommandAsync();
        await Assert.ThrowsAnyAsync<Exception>(() => db.Insertable(Record(false)).ExecuteCommandAsync());
        Assert.Equal(2, await db.Queryable<BlazorApp.Shared.Models.AttendanceLatenessRecord>().CountAsync());

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_AttendanceLatenessRecord_Schedule ON dbo.AttendanceLatenessRecord;");
        Assert.Equal(53293, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceWorkTimeReviewSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_AttendanceApproval_MakeupWeek ON dbo.AttendanceApproval;");
        Assert.Equal(53291, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceWorkTimeReviewSchema.VerifySql))).Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 员工头像新表_可重复执行_每人一条待审一条现行_只授店长_取消过的授权不加回_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) =>
            (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, sql))).Number;
        Assert.Equal(53300, await ErrorAsync(EmployeeAvatarSubmissionSchema.VerifySql));
        // 权限表不存在时也能跑，补建以后门禁要拦住缺码。
        await ExecuteNonQueryAsync(main, EmployeeAvatarSubmissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, EmployeeAvatarSubmissionSchema.VerifySql);

        var db = databases.CreateMainContext().Db;
        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53303, await ErrorAsync(EmployeeAvatarSubmissionSchema.VerifySql));
        foreach (var name in new[] { "StoreManager", "店长", "StoreStaff" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await ExecuteNonQueryAsync(main, EmployeeAvatarSubmissionSchema.ApplySql);
        const string grants = "SELECT COUNT(*) FROM dbo.HBwebSysRolePermissions WHERE PermissionCode = N'EmployeeProfiles.ReviewAvatarManagedStore'";
        Assert.Equal(2, await ScalarIntAsync(main, grants));
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1;");
        await ExecuteNonQueryAsync(main, EmployeeAvatarSubmissionSchema.ApplySql);
        await ExecuteNonQueryAsync(main, EmployeeAvatarSubmissionSchema.VerifySql);
        Assert.Equal(2, await ScalarIntAsync(main, grants));

        // 实体和真实表对得上；同一个人第二条待审、第二条现行都写不进去，退回的不限。
        EmployeeAvatarSubmission Row(string status) => new()
        {
            Id = Guid.NewGuid().ToString(), UserGUID = "u", Status = status, PhotoKey = "p", ThumbKey = "t",
            AutoChecked = true, SubmittedAtUtc = new DateTime(2026, 12, 27),
        };
        foreach (var status in new[] { "Pending", "Approved", "Rejected", "Rejected" })
        {
            await db.Insertable(Row(status)).ExecuteCommandAsync();
        }
        await Assert.ThrowsAnyAsync<Exception>(() => db.Insertable(Row("Pending")).ExecuteCommandAsync());
        await Assert.ThrowsAnyAsync<Exception>(() => db.Insertable(Row("Approved")).ExecuteCommandAsync());

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_EmployeeAvatarSubmission_Pending ON dbo.EmployeeAvatarSubmission;");
        Assert.Equal(53302, await ErrorAsync(EmployeeAvatarSubmissionSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.EmployeeAvatarSubmission ALTER COLUMN RejectNote nvarchar(50) NULL;");
        Assert.Equal(53301, await ErrorAsync(EmployeeAvatarSubmissionSchema.VerifySql));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 贺卡填报任务新表_可重复执行_只授仓库经理_取消过的授权不加回_真实服务并发发送只成功一个_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        async Task<int> ErrorAsync(string sql) =>
            (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, sql))).Number;
        Assert.Equal(53330, await ErrorAsync(SeasonalCardTaskSchema.VerifySql));
        // 权限表不存在时也能跑，补建以后门禁要拦住缺码。
        await ExecuteNonQueryAsync(main, SeasonalCardTaskSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SeasonalCardTaskSchema.VerifySql);

        var db = databases.CreateMainContext().Db;
        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53334, await ErrorAsync(SeasonalCardTaskSchema.VerifySql));
        foreach (var name in new[] { "WarehouseManager", "StoreManager", "Admin" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await ExecuteNonQueryAsync(main, SeasonalCardTaskSchema.ApplySql);
        const string grants = "SELECT COUNT(*) FROM dbo.HBwebSysRolePermissions WHERE PermissionCode = N'SeasonalCards.Tasks.Manage'";
        Assert.Equal(1, await ScalarIntAsync(main, grants + " AND RoleGuid = N'WarehouseManager'"));
        await ExecuteNonQueryAsync(main, "UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1;");
        await ExecuteNonQueryAsync(main, SeasonalCardTaskSchema.ApplySql);
        await ExecuteNonQueryAsync(main, SeasonalCardTaskSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, grants));

        // 供应商指定分店的列是后一条迁移加的：缺列时门禁要拦住，重复执行不报错。
        Assert.Equal(53335, await ErrorAsync(SeasonalCardTaskSupplierStoreSchema.VerifySql));
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, SeasonalCardTaskSupplierStoreSchema.ApplySql);
            await ExecuteNonQueryAsync(main, SeasonalCardTaskSupplierStoreSchema.VerifySql);
        }

        // 真实服务跑在真实表上：两个人同时点发送，每一轮都只成功一个，另一个拿到明确提示。
        db.CodeFirst.InitTables(typeof(User), typeof(Store), typeof(UserStore), typeof(UserRole), typeof(AppPushDevice));
        db.CodeFirst.InitTables(typeof(HBLocalSupplier), typeof(SeasonalCardRemainingSubmission));
        await db.Insertable(new Store { StoreGUID = "s1", StoreCode = "1013", StoreName = "Orion", IsActive = true }).ExecuteCommandAsync();
        await db.Insertable(new User { UserGUID = "amy", Username = "amy", FullName = "Amy Lee", Email = "amy@example.com", PasswordHash = "h", IsActive = true }).ExecuteCommandAsync();
        await db.Insertable(new UserRole { UserGUID = "amy", RoleGUID = "StoreManager" }).ExecuteCommandAsync();
        await db.Insertable(new UserStore { UserStoreGUID = "us1", UserGUID = "amy", StoreGUID = "s1", IsPrimary = true }).ExecuteCommandAsync();
        await db.Insertable(new HBLocalSupplier { Guid = "sup", LocalSupplierCode = "SUP-A", Name = "Bloom", Status = 1 }).ExecuteCommandAsync();
        var publisher = new PosMessageRecordingPublisher();
        var clock = new SeasonalCardTaskClock(new DateTimeOffset(2027, 1, 4, 1, 0, 0, TimeSpan.Zero));
        BlazorApp.Api.Services.React.SeasonalCardTaskNotifier Notifier(SqlSugarContext context) =>
            new(context, publisher, NullLogger<BlazorApp.Api.Services.React.SeasonalCardTaskNotifier>.Instance, clock);
        BlazorApp.Api.Services.React.SeasonalCardTaskReactService Service()
        {
            var context = databases.CreateMainContext();
            return new(context, new IsolatedMigrationCurrentUserService(), null!, Notifier(context), new ConfigurationBuilder().Build(),
                NullLogger<BlazorApp.Api.Services.React.SeasonalCardTaskReactService>.Instance, clock);
        }
        var request = new BlazorApp.Shared.DTOs.SaveSeasonalCardTaskDto
        {
            CardType = BlazorApp.Shared.DTOs.SeasonalCardType.Christmas, DueDate = "2027-01-11", Message = "Please count the shelf.",
            LocalSupplierCodes = ["SUP-A"], StoreCodes = ["1013"],
        };
        var taskGuid = string.Empty;
        for (var round = 0; round < 5; round++)
        {
            var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => Service().CreateAsync(request))));
            taskGuid = Assert.Single(results, item => item.Success).Data!.Task.TaskGuid;
            Assert.All(results.Where(item => !item.Success), item => Assert.Equal("TASK_ALREADY_ACTIVE", item.ErrorCode));
            if (round < 4)
            {
                Assert.True((await Service().CloseAsync(taskGuid)).Success);
            }
        }
        Assert.Equal(5, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SeasonalCardTask"));
        // 没成功的那几个整笔回滚，没有留下孤儿行。
        Assert.Equal(5, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SeasonalCardTaskStore"));
        Assert.Equal(5, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SeasonalCardTaskSupplier"));

        // 上面的并发也可能被发送前的查询先拦住；这里绕过查询直接写第二条进行中的任务，确认数据库自己会挡，且能被认成「重复」。
        var duplicate = await Assert.ThrowsAnyAsync<Exception>(() => db.Insertable(new SeasonalCardTask
        {
            TaskGuid = "dup", SeasonYear = 2026, CardType = BlazorApp.Shared.DTOs.SeasonalCardType.Christmas, DueDate = new DateTime(2027, 1, 11),
            SentAtUtc = new DateTime(2027, 1, 4), SentByUserGuid = "u", SentByName = "u",
        }).ExecuteCommandAsync());
        Assert.True(BlazorApp.Api.Features.Notifications.SqlErrorClassifier.IsUniqueViolation(duplicate));

        // 清空留言、催办、自动提醒在真实列类型（date、datetime2、可空）上都写得进去。
        request.Message = null;
        request.DueDate = "2027-01-12";
        var updated = await Service().UpdateAsync(taskGuid, request);
        Assert.True(updated.Success, updated.Message);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.SeasonalCardTask WHERE Status = N'Active' AND Message IS NULL AND DueDate = '20270112'"));
        // 指定分店、再取消指定，在真实的可空列上都写得进去。
        const string assignedRows = "SELECT COUNT(*) FROM dbo.SeasonalCardTaskSupplier WHERE StoreCodes = N'1013'";
        request.SupplierStores = [new() { LocalSupplierCode = "SUP-A", StoreCodes = ["1013"] }];
        Assert.True((await Service().UpdateAsync(taskGuid, request)).Success);
        Assert.Equal(1, await ScalarIntAsync(main, assignedRows));
        request.SupplierStores = [];
        Assert.True((await Service().UpdateAsync(taskGuid, request)).Success);
        Assert.Equal(0, await ScalarIntAsync(main, assignedRows));
        clock.Now = new DateTimeOffset(2027, 1, 8, 23, 1, 0, TimeSpan.Zero);
        Assert.Equal(1, await Notifier(databases.CreateMainContext()).RunAutoAsync(CancellationToken.None));
        Assert.Equal(0, await Notifier(databases.CreateMainContext()).RunAutoAsync(CancellationToken.None));
        Assert.Equal(1, (await Service().RemindAsync(taskGuid, new BlazorApp.Shared.DTOs.RemindSeasonalCardTaskDto())).Data!.PendingStoreCount);
        var options = (await Service().GetOptionsAsync()).Data!;
        Assert.Equal(taskGuid, options.Holidays[0].ActiveTaskGuid);
        Assert.True(Assert.Single(options.Stores).CanSend);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_SeasonalCardTaskStore_Task_Store ON dbo.SeasonalCardTaskStore;");
        Assert.Equal(53333, await ErrorAsync(SeasonalCardTaskSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_SeasonalCardTask_Active ON dbo.SeasonalCardTask;");
        Assert.Equal(53332, await ErrorAsync(SeasonalCardTaskSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardTask ALTER COLUMN Message nvarchar(50) NULL;");
        Assert.Equal(53331, await ErrorAsync(SeasonalCardTaskSchema.VerifySql));
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.SeasonalCardTaskSupplier ALTER COLUMN StoreCodes nvarchar(50) NULL;");
        Assert.Equal(53335, await ErrorAsync(SeasonalCardTaskSupplierStoreSchema.VerifySql));
    }

    private sealed class SeasonalCardTaskClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [SchemaMigrationSqlServerFact]
    public async Task 外箱箱码件数新表_可重复执行_真实服务可记可改_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        Assert.Equal(53270, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ProductCaseCodeSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, ProductCaseCodeSchema.ApplySql);
            await ExecuteNonQueryAsync(main, ProductCaseCodeSchema.VerifySql);
        }

        using var db = new SqlSugar.SqlSugarClient(new SqlSugar.ConnectionConfig
        {
            ConnectionString = main,
            DbType = SqlSugar.DbType.SqlServer,
            IsAutoCloseConnection = true,
            InitKeyType = SqlSugar.InitKeyType.Attribute,
        });
        var service = new BlazorApp.Api.Services.ProductCaseCodes.ProductCaseCodeService(db, TimeProvider.System);
        foreach (var pieces in new[] { 24, 48 })
        {
            var saved = await service.SetAsync(
                "19333527854091", new BlazorApp.Shared.DTOs.SetProductCaseCodeDto { PiecesPerCase = pieces }, "alice");
            Assert.True(saved.Success, saved.Message);
        }
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.ProductCaseCode"));
        var row = (await service.GetAsync("19333527854091")).Data!;
        Assert.Equal((48, "alice"), (row.PiecesPerCase!.Value, row.UpdatedBy));

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ProductCaseCode ALTER COLUMN PiecesPerCase bigint NOT NULL;");
        Assert.Equal(53271, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ProductCaseCodeSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ProductCaseCode ALTER COLUMN PiecesPerCase int NOT NULL; ALTER TABLE dbo.ProductCaseCode DROP CONSTRAINT PK_ProductCaseCode;");
        Assert.Equal(53272, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, ProductCaseCodeSchema.VerifySql))).Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤时间规则新表_可重复执行_同店同日只有一版有效_公司默认四项必填_实体读写一致_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        Assert.Equal(53230, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.ApplySql);
            await ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.VerifySql);
        }
        // 「严重迟到」是后加的列：没加之前要报错，加完可重复执行；下面的实体读写要用到它。
        Assert.Equal(53232, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSevereLateSchema.VerifySql))).Number);
        for (var round = 0; round < 2; round++)
        {
            await ExecuteNonQueryAsync(main, AttendanceSevereLateSchema.ApplySql);
            await ExecuteNonQueryAsync(main, AttendanceSevereLateSchema.VerifySql);
        }
        Assert.Equal(0, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceTimingRule"));

        // 用真实实体写读一次：列名、类型、软删过滤都要对得上。
        using var db = new SqlSugar.SqlSugarClient(new SqlSugar.ConnectionConfig
        {
            ConnectionString = main,
            DbType = SqlSugar.DbType.SqlServer,
            IsAutoCloseConnection = true,
            InitKeyType = SqlSugar.InitKeyType.Attribute,
        });
        var effectiveDate = new DateTime(2026, 12, 20);
        BlazorApp.Shared.Models.AttendanceTimingRule Rule(string store) => new()
        {
            StoreCode = store,
            EffectiveDate = effectiveDate,
            LateGraceMinutes = 8,
            SevereLateMinutes = 25,
            UpdatedAt = null,
        };
        await db.Insertable(Rule("1013")).ExecuteCommandAsync();
        var saved = await db.Queryable<BlazorApp.Shared.Models.AttendanceTimingRule>()
            .Where(item => !item.IsDeleted && item.EffectiveDate == effectiveDate)
            .SingleAsync();
        Assert.Equal((8, 25), (saved.LateGraceMinutes, saved.SevereLateMinutes));
        Assert.Null(saved.EarlyLeaveGraceMinutes);

        Assert.Equal(2601, (await Assert.ThrowsAsync<SqlException>(() =>
            db.Insertable(Rule("1013")).ExecuteCommandAsync())).Number);
        await ExecuteNonQueryAsync(main, "UPDATE dbo.AttendanceTimingRule SET IsDeleted = 1;");
        await db.Insertable(Rule("1013")).ExecuteCommandAsync();
        // 公司默认缺项 → CHECK 约束 547。
        Assert.Equal(547, (await Assert.ThrowsAsync<SqlException>(() =>
            db.Insertable(Rule(string.Empty)).ExecuteCommandAsync())).Number);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_AttendanceTimingRule_Scope_EffectiveDate ON dbo.AttendanceTimingRule;");
        Assert.Equal(53231, (await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceTimingRuleSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资单本地快照两张表_新表_可重复执行_公司加工资单键唯一_识别缺表列漂移和缺索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 什么都没建：缺快照表 → 54500。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql));
        Assert.Equal(54500, missing.Number);

        // 新建、可重复执行。
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql);

        // 同一公司的同一张单（SlipKey 相同）只能有一行；另一家公司可以有同样的 SlipKey。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayslipSnapshot
                (SnapshotGuid, ConnectionGuid, SlipKey, EmployeeUid, PaymentDate, LinesJson, ContentHash, FirstSeenAt, UpdatedAt)
            VALUES (N's-1', N'conn-a', N'key-1', N'card-1', '2026-11-13', N'[]', N'hash-1', SYSUTCDATETIME(), SYSUTCDATETIME());
            INSERT dbo.MyobPayslipSnapshot
                (SnapshotGuid, ConnectionGuid, SlipKey, EmployeeUid, PaymentDate, LinesJson, ContentHash, FirstSeenAt, UpdatedAt)
            VALUES (N's-2', N'conn-b', N'key-1', N'card-1', '2026-11-13', N'[]', N'hash-1', SYSUTCDATETIME(), SYSUTCDATETIME());
            """);
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayslipSnapshot
                (SnapshotGuid, ConnectionGuid, SlipKey, EmployeeUid, PaymentDate, LinesJson, ContentHash, FirstSeenAt, UpdatedAt)
            VALUES (N's-3', N'conn-a', N'key-1', N'card-1', '2026-11-13', N'[]', N'hash-1', SYSUTCDATETIME(), SYSUTCDATETIME());
            """));
        Assert.Equal(2601, duplicate.Number);

        // 同步状态一家公司一行（主键）。
        await ExecuteNonQueryAsync(main, "INSERT dbo.MyobPayslipSyncState (ConnectionGuid) VALUES (N'conn-a');");
        var duplicateState = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, "INSERT dbo.MyobPayslipSyncState (ConnectionGuid) VALUES (N'conn-a');"));
        Assert.Equal(2627, duplicateState.Number);

        // 列类型漂移 → 54501；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayslipSnapshot ALTER COLUMN GrossPay float NULL;");
        var drift = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql));
        Assert.Equal(54501, drift.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayslipSnapshot ALTER COLUMN GrossPay decimal(18,2) NULL;");
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql);

        // 缺区间索引 → 54503；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_MyobPayslipSnapshot_Connection_PaymentDate ON dbo.MyobPayslipSnapshot;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql));
        Assert.Equal(54503, noIndex.Number);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql);

        // 缺同步状态表 → 54504；重跑迁移补回。
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.MyobPayslipSyncState;");
        var noState = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql));
        Assert.Equal(54504, noState.Number);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资单同步_真实SQLServer_批量落库不超参数上限_类型往返_对账_并发同步只有一个拿到租约()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, MyobPayslipSnapshotSchema.ApplySql);

        static SqlSugar.SqlSugarClient NewClient(string connectionString) =>
            new(new SqlSugar.ConnectionConfig
            {
                ConnectionString = connectionString,
                DbType = SqlSugar.DbType.SqlServer,
                IsAutoCloseConnection = true,
                InitKeyType = SqlSugar.InitKeyType.Attribute,
            });
        static string Card(int index) => $"00000000-0000-0000-0000-{index:D12}";

        var paymentDate = new DateTime(2026, 11, 13);
        MyobSvc.MyobPayrollAdviceRecord Slip(int index, string? name = null) => new(
            "Integration Pty Ltd", "12345678901", Card(index), name ?? $"Employee {index}", $"E{index}",
            paymentDate.AddDays(-13), paymentDate.AddDays(-7), paymentDate, "Weekly", 1000.50m + index, 800.25m + index, "Sample Super", 24.5678m, $"R{index}",
            [
                new MyobSvc.MyobPayrollAdviceLine("Base Hourly", "Wage", 40.5m, 25.1234m, 1000.50m + index, 10005m),
                new MyobSvc.MyobPayrollAdviceLine("PAYG Withholding", "Tax", null, null, -200.25m, -2002.5m),
            ]);

        var connection = new MyobModels.MyobConnection
        {
            ConnectionGuid = "conn-it", BusinessId = "biz-it", BusinessName = "Integration Pty Ltd", Status = MyobSvc.MyobConnectionStatuses.Active,
        };
        var api = new PayslipSyncApi { Records = Enumerable.Range(1, 130).Select(index => Slip(index)).ToList() }; // 130 条 = 3 个 50 行批次
        var time = new PayslipSyncTime(new DateTime(2026, 11, 16, 2, 0, 0, DateTimeKind.Utc)); // 悉尼本地 2026-11-16
        MyobSvc.MyobPayslipSyncService NewService() => new(NewClient(main), api, new PayslipSyncTokens(), time);

        // 首次同步：整段回填，130 行一个事务落库。
        var first = Assert.Single(await NewService().SyncAsync([connection], MyobSvc.MyobPayslipSyncTrigger.Scheduled, CancellationToken.None));
        Assert.Equal(MyobSvc.MyobPayslipSyncStatuses.Synced, first.Status);
        Assert.True(first.Backfilled);
        Assert.Equal(130, first.Inserted);

        var db = NewClient(main);
        var rows = await db.Queryable<MyobModels.MyobPayslipSnapshot>().Where(row => row.ConnectionGuid == "conn-it").ToListAsync();
        Assert.Equal(130, rows.Count);
        var row7 = rows.Single(row => row.EmployeeUid == Card(7));
        Assert.Equal(paymentDate, row7.PaymentDate); // date 列往返
        Assert.Equal(1007.50m, row7.GrossPay);
        Assert.Equal(807.25m, row7.NetPay);
        Assert.Equal(24.5678m, row7.HourlyRate); // decimal(18,4)
        Assert.Equal("R7", row7.ChequeNumber);
        Assert.Equal(64, row7.SlipKey.Length);
        Assert.Equal(Slip(7).Lines, MyobSvc.MyobPayslipSnapshotRules.ToRecord(row7).Lines); // nvarchar(max) 明细往返
        var state = await db.Queryable<MyobModels.MyobPayslipSyncState>().Where(item => item.ConnectionGuid == "conn-it").FirstAsync();
        Assert.Equal(new DateTime(2026, 11, 16).AddDays(-730), state.CoveredFrom);
        Assert.NotNull(state.LastSuccessAt);
        Assert.Null(state.LeaseUntil);

        // 对账：第 1 张被撤销、第 5 张改名、新增第 131 张。
        api.Records = [.. api.Records.Skip(1).Select((record, offset) => offset == 3 ? Slip(5, "Employee Five Renamed") : record), Slip(131)];
        var second = Assert.Single(await NewService().SyncAsync([connection], MyobSvc.MyobPayslipSyncTrigger.Scheduled, CancellationToken.None));
        Assert.False(second.Backfilled);
        Assert.Equal((1, 1, 1), (second.Inserted, second.Updated, second.Removed));
        var card1 = Card(1);
        var card5 = Card(5); // 表达式树里不能直接调用局部函数
        Assert.NotNull((await db.Queryable<MyobModels.MyobPayslipSnapshot>().Where(row => row.EmployeeUid == card1).FirstAsync()).RemovedAt);
        Assert.Equal("Employee Five Renamed", (await db.Queryable<MyobModels.MyobPayslipSnapshot>().Where(row => row.EmployeeUid == card5).FirstAsync()).EmployeeName);
        Assert.Equal(130, await db.Queryable<MyobModels.MyobPayslipSnapshot>().CountAsync(row => row.ConnectionGuid == "conn-it" && row.RemovedAt == null));

        // 两个实例（模拟新旧容器重叠）同时同步同一家公司：原子租约保证只有一个真的去同步。
        api.Delay = TimeSpan.FromMilliseconds(600);
        var both = await Task.WhenAll(
            NewService().SyncAsync([connection], MyobSvc.MyobPayslipSyncTrigger.Scheduled, CancellationToken.None),
            NewService().SyncAsync([connection], MyobSvc.MyobPayslipSyncTrigger.Scheduled, CancellationToken.None));
        var statuses = both.Select(result => result.Single().Status).OrderBy(status => status, StringComparer.Ordinal).ToArray();
        Assert.Equal([MyobSvc.MyobPayslipSyncStatuses.Busy, MyobSvc.MyobPayslipSyncStatuses.Synced], statuses);
        state = await db.Queryable<MyobModels.MyobPayslipSyncState>().Where(item => item.ConnectionGuid == "conn-it").FirstAsync();
        Assert.Null(state.LeaseUntil);
        Assert.Null(state.LeaseOwner);
    }

    private sealed class PayslipSyncTime(DateTime utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(utcNow, TimeSpan.Zero);
    }

    private sealed class PayslipSyncTokens : MyobSvc.IMyobTokenProvider
    {
        public Task<string> GetAccessTokenAsync(string connectionGuid, CancellationToken cancellationToken) => Task.FromResult("token");

        public void Invalidate(string connectionGuid) { }
    }

    private sealed class PayslipSyncApi : MyobSvc.IMyobApiClient
    {
        public IReadOnlyList<MyobSvc.MyobPayrollAdviceRecord> Records { get; set; } = [];
        public TimeSpan Delay { get; set; }

        public async Task<IReadOnlyList<MyobSvc.MyobPayrollAdviceRecord>> GetPayrollAdvicesAsync(
            string businessId, string accessToken, MyobSvc.MyobPayrollAdviceQuery query, CancellationToken cancellationToken)
        {
            if (Delay > TimeSpan.Zero)
            {
                await Task.Delay(Delay, cancellationToken);
            }

            return Records.Where(record => record.PaymentDate >= query.PaymentFrom && record.PaymentDate < query.PaymentToExclusive).ToList();
        }

        public Task<MyobSvc.MyobTokenResponse> ExchangeCodeAsync(string code, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobSvc.MyobTokenResponse> RefreshAsync(string refreshToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobSvc.MyobCompanyInfo> GetCompanyAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobSvc.MyobEmployeeRecord>> GetEmployeesAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobSvc.MyobEmployeePayrollRecord>> GetEmployeePayrollDetailsAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobSvc.MyobEmployeePaymentRecord>> GetEmployeePaymentDetailsAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobSvc.MyobWageCategoryRecord>> GetWageCategoriesAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobSvc.MyobTimesheetStatus> GetTimesheetStatusAsync(string businessId, string accessToken, string employeeUid, DateTime startDate, DateTime endDate, CancellationToken cancellationToken) => throw new NotSupportedException();
    }

    [SchemaMigrationSqlServerFact]
    public async Task 分店特殊商品分类两张表_新表_同店名称唯一_归属主键_可重复执行_识别漂移和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54470。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql));
        Assert.Equal(54470, missing.Number);

        // 新建、可重复执行；审计列 IsDeleted 默认 0、SortOrder 默认 0。
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreSpecialProductCategory (Guid, StoreCode, Name, Color, SortOrder, CreatedAt)
            VALUES (N'c-1', N'1042', N'Toys', N'#E65A2F', 0, SYSUTCDATETIME());
            INSERT dbo.StoreSpecialProductCategoryItem (StoreCode, ProductCode, CategoryGuid, CreatedAt)
            VALUES (N'1042', N'P-1', N'c-1', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.StoreSpecialProductCategory WHERE Guid = N'c-1' AND IsDeleted = 0 AND SortOrder = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.StoreSpecialProductCategoryItem WHERE ProductCode = N'P-1' AND CategoryGuid = N'c-1' AND SortOrder = 0 AND IsDeleted = 0"));

        // 同店名称唯一（不区分大小写）；换一家店可以重名。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreSpecialProductCategory (Guid, StoreCode, Name, SortOrder, CreatedAt)
            VALUES (N'c-2', N'1042', N'TOYS', 1, SYSUTCDATETIME());
            """));
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreSpecialProductCategory (Guid, StoreCode, Name, SortOrder, CreatedAt)
            VALUES (N'c-3', N'1043', N'Toys', 0, SYSUTCDATETIME());
            """);

        // 一个商品在一家店只属于一个分类：同 (StoreCode, ProductCode) 第二次插入被主键拒绝。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StoreSpecialProductCategoryItem (StoreCode, ProductCode, CategoryGuid, CreatedAt)
            VALUES (N'1042', N'P-1', N'c-3', SYSUTCDATETIME());
            """));

        // 列宽漂移 → 54471（选没有索引依赖的 Color 列）；改回后通过。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreSpecialProductCategory ALTER COLUMN Color nvarchar(20) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql));
        Assert.Equal(54471, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreSpecialProductCategory ALTER COLUMN Color nvarchar(16) NULL;");
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql);

        // 同店名称唯一索引缺失 → 54473；重新执行迁移补回，数据仍在。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_StoreSpecialProductCategory_Store_Name ON dbo.StoreSpecialProductCategory;");
        var noUnique = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql));
        Assert.Equal(54473, noUnique.Number);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql);

        // 归属表分类内顺序索引缺失 → 54474；重新执行迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_StoreSpecialProductCategoryItem_Store_Category_Sort ON dbo.StoreSpecialProductCategoryItem;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql));
        Assert.Equal(54474, noIndex.Number);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.ApplySql);
        await ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql);
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StoreSpecialProductCategory"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StoreSpecialProductCategoryItem"));

        // 归属表主键缺失 → 54472。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StoreSpecialProductCategoryItem DROP CONSTRAINT PK_StoreSpecialProductCategoryItem;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StoreSpecialProductCategorySchema.VerifySql));
        Assert.Equal(54472, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 员工通知三张表_新表_可重复执行_模板键唯一_识别列漂移缺表和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54450。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54450, noTable.Number);

        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 重复执行不报错、不丢已写入的行。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.StaffNotificationTemplate (Id, TemplateKey, Name, Kind, IsEnabled, EmailSubject, EmailBody, SmsBody, CreatedBy, CreatedAtUtc, UpdatedBy, UpdatedAtUtc)
            VALUES (N't-1', N'account-activated', N'x', N'system', 1, N's', N'b', N'', N'admin', SYSUTCDATETIME(), N'admin', SYSUTCDATETIME());
            INSERT dbo.StaffNotificationBatch (Id, TemplateKey, TemplateName, CreatedBy, CreatedByUserGuid, SendEmail, SendSms, Status, TotalCount, CreatedAtUtc)
            VALUES (N'b-1', N'account-activated', N'x', N'admin', N'u-1', 1, 0, N'queued', 1, SYSUTCDATETIME());
            INSERT dbo.StaffNotificationRecipient (Id, BatchId, UserGuid, DisplayName, EmailStatus, SmsStatus, SmsSegments, Note, SortOrder, UpdatedAtUtc)
            VALUES (N'r-1', N'b-1', N'u-1', N'Mia', N'pending', N'none', 0, N'', 0, SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationTemplate"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationBatch"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationRecipient"));

        // 模板键唯一：同一个键不能出现两行（系统模板只会有一行被改动的记录）。
        var duplicate = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.StaffNotificationTemplate (Id, TemplateKey, Name, Kind, IsEnabled, EmailSubject, EmailBody, SmsBody, CreatedBy, CreatedAtUtc, UpdatedBy, UpdatedAtUtc)
            VALUES (N't-2', N'account-activated', N'y', N'system', 1, N's', N'b', N'', N'admin', SYSUTCDATETIME(), N'admin', SYSUTCDATETIME());
            """));
        Assert.Equal(2601, duplicate.Number);

        // 模板表列宽漂移 → 54451。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationTemplate ALTER COLUMN Name nvarchar(50) NOT NULL;");
        var templateWidth = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54451, templateWidth.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationTemplate ALTER COLUMN Name nvarchar(100) NOT NULL;");
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 模板键唯一索引缺失 → 54453；重新执行迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_StaffNotificationTemplate_Key ON dbo.StaffNotificationTemplate;");
        var noKeyIndex = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54453, noKeyIndex.Number);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 批次表：列可空性漂移 → 54455；创建时间索引缺失 → 54457。
        // 已有行的 FinishedAtUtc 是 NULL，要先填值才能改成 NOT NULL。
        await ExecuteNonQueryAsync(main, """
            UPDATE dbo.StaffNotificationBatch SET FinishedAtUtc = SYSUTCDATETIME() WHERE FinishedAtUtc IS NULL;
            ALTER TABLE dbo.StaffNotificationBatch ALTER COLUMN FinishedAtUtc datetime2 NOT NULL;
            """);
        var batchNullable = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54455, batchNullable.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationBatch ALTER COLUMN FinishedAtUtc datetime2 NULL;");
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_StaffNotificationBatch_Created ON dbo.StaffNotificationBatch;");
        var noBatchIndex = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54457, noBatchIndex.Number);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 收件人表：打码邮箱列宽漂移 → 54459；批次索引缺失 → 54461。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationRecipient ALTER COLUMN EmailMask nvarchar(50) NULL;");
        var recipientWidth = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54459, recipientWidth.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.StaffNotificationRecipient ALTER COLUMN EmailMask nvarchar(200) NULL;");
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_StaffNotificationRecipient_Batch ON dbo.StaffNotificationRecipient;");
        var noRecipientIndex = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54461, noRecipientIndex.Number);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);

        // 收件人表被删：54458；批次表被删：54454；重新执行迁移补回，其余表的行仍在。
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.StaffNotificationRecipient;");
        var noRecipientTable = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54458, noRecipientTable.Number);
        await ExecuteNonQueryAsync(main, "DROP TABLE dbo.StaffNotificationBatch;");
        var noBatchTable = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql));
        Assert.Equal(54454, noBatchTable.Number);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.ApplySql);
        await ExecuteNonQueryAsync(main, StaffNotificationSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationTemplate"));
        Assert.Equal(0, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.StaffNotificationBatch"));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 在线小票分享链接表_新表_可重复执行_令牌哈希唯一_识别列漂移和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54430。
        var noTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql));
        Assert.Equal(54430, noTable.Number);

        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql);

        // 重复执行不报错、不丢已写入的行；OpenCount 有默认值 0。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PosReceiptShareLink (Id, OrderGuid, TokenHash, TokenProtected, CreatedAtUtc, ExpiresAtUtc)
            VALUES (N'link-1', N'7e4c91d2-0b5a-4f3e-9a21-5c8d6e0f13ab', N'hash-1', N'protected-1', SYSUTCDATETIME(), DATEADD(day, 90, SYSUTCDATETIME()));
            """);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PosReceiptShareLink WHERE OpenCount = 0"));

        // 令牌哈希唯一：同一哈希第二次插入必须被拒绝（公开接口按哈希查到至多一行的前提）。
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PosReceiptShareLink (Id, OrderGuid, TokenHash, TokenProtected, CreatedAtUtc, ExpiresAtUtc)
            VALUES (N'link-2', N'other-order', N'hash-1', N'protected-2', SYSUTCDATETIME(), DATEADD(day, 90, SYSUTCDATETIME()));
            """));

        // 列宽漂移 → 54431。用没有索引依赖的 BranchCode 列模拟（TokenHash 上有唯一索引，SQL Server 不允许直接改它的宽度）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosReceiptShareLink ALTER COLUMN BranchCode nvarchar(10) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql));
        Assert.Equal(54431, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PosReceiptShareLink ALTER COLUMN BranchCode nvarchar(20) NULL;");
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql);

        // 令牌唯一索引缺失 → 54433；重新执行迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_PosReceiptShareLink_TokenHash ON dbo.PosReceiptShareLink;");
        var noTokenIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql));
        Assert.Equal(54433, noTokenIndex.Number);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql);

        // 订单索引缺失 → 54434；重新执行迁移补回，行仍在。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_PosReceiptShareLink_Order ON dbo.PosReceiptShareLink;");
        var noOrderIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql));
        Assert.Equal(54434, noOrderIndex.Number);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PosReceiptShareLinkSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PosReceiptShareLink"));
    }

    [SchemaMigrationSqlServerFact]
    public async Task 商品陈列图六张表与权限码_新表_权限入库不授权_型号编码唯一_可重复执行_识别漂移和缺失索引()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：54440。
        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54440, missing.Number);

        // 权限表存在时：三个权限码幂等写入，重复执行不重复插入；不创建也不触碰任何角色权限表。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(450) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL, CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL);
            INSERT dbo.HbwebSysPermissions (Id, Code, Name, Category, CreatedAt, IsDeleted)
            VALUES (N'p-1', N'Orders.View', N'查看订单', N'分店订货', SYSUTCDATETIME(), 0);
            """);
        await ExecuteNonQueryAsync(main, PlanogramSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);
        Assert.Equal(3, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code IN (N'Planogram.View', N'Planogram.Edit', N'Planogram.Manage') AND Category = N'商品陈列图' AND IsDeleted = 0"));
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Orders.View' AND Category = N'分店订货'"));

        // 既有数据不被重复执行改动；货架型号编码唯一：同编码第二次插入必须被拒绝。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PlanogramShelfModel
                (Guid, Code, Name, BayWidthMm, TotalHeightMm, BaseDepthMm, BaseTopHeightMm, UprightWidthMm,
                 HolePitchXMm, HolePitchYMm, HoleDiameterMm, FirstHoleLeftMm, FirstHoleTopMm, HoleCols, HoleRows, CreatedAt)
            VALUES (N'shelf-1', N'G-S-PEG-90x30x120', N'单面洞洞板', 900, 1200, 300, 150, 30, 25.4, 25, 6, 25, 25, 33, 41, SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, PlanogramSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.PlanogramShelfModel WHERE Guid = N'shelf-1' AND HolePitchXMm = 25.4 AND SideType = 1 AND IsActive = 1 AND RowNumberingFrom = 1"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PlanogramShelfModel
                (Guid, Code, Name, BayWidthMm, TotalHeightMm, BaseDepthMm, BaseTopHeightMm, UprightWidthMm,
                 HolePitchXMm, HolePitchYMm, HoleDiameterMm, FirstHoleLeftMm, FirstHoleTopMm, HoleCols, HoleRows, CreatedAt)
            VALUES (N'shelf-2', N'G-S-PEG-90x30x120', N'重复编码', 900, 1200, 300, 150, 30, 25, 25, 6, 25, 25, 33, 41, SYSUTCDATETIME());
            """));

        // 挂钩型号：价签底边高度默认 10；编码同样唯一。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.PlanogramHookModel (Guid, Code, Name, ArmLengthMm, DropMm, WireDiameterMm, CreatedAt)
            VALUES (N'hook-1', N'HK-D-PT-200', N'双钩带价签 200', 200, 50, 5, SYSUTCDATETIME());
            """);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.PlanogramHookModel WHERE Guid = N'hook-1' AND TagBottomAboveArmMm = 10 AND ProngCount = 2 AND HoleSpanX = 2 AND HoleSpanY = 1"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PlanogramHookModel (Guid, Code, Name, ArmLengthMm, DropMm, WireDiameterMm, CreatedAt)
            VALUES (N'hook-2', N'HK-D-PT-200', N'重复编码', 200, 50, 5, SYSUTCDATETIME());
            """));

        // 方案头：间距默认 10 / 10，没有 StoreCode；同一方案同一版本号只能有一份快照。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.Planogram (Guid, Name, ShelfModelGuid, CreatedAt) VALUES (N'plan-1', N'试验方案', N'shelf-1', SYSUTCDATETIME());
            INSERT dbo.PlanogramVersion (Guid, PlanogramGuid, Version, LayoutJson, PublishedAt)
            VALUES (N'ver-1', N'plan-1', 1, N'{}', SYSUTCDATETIME());
            """);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.Planogram WHERE Guid = N'plan-1' AND GapXMm = 10 AND GapYMm = 10 AND Status = 0 AND Version = 1"));
        Assert.Equal(0, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.Planogram') AND name = N'StoreCode'"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.PlanogramVersion (Guid, PlanogramGuid, Version, LayoutJson, PublishedAt)
            VALUES (N'ver-2', N'plan-1', 1, N'{}', SYSUTCDATETIME());
            """));

        // 列宽漂移 → 54441（选没有索引依赖的 Color 列：SQL Server 不允许修改索引依赖列的宽度）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PlanogramShelfModel ALTER COLUMN Color nvarchar(20) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54441, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PlanogramShelfModel ALTER COLUMN Color nvarchar(50) NULL;");
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);

        // decimal 精度漂移 → 54441。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PlanogramShelfModel ALTER COLUMN HoleDiameterMm decimal(8,3) NOT NULL;");
        var precision = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54441, precision.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.PlanogramShelfModel ALTER COLUMN HoleDiameterMm decimal(6,2) NOT NULL;");
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);

        // 货架型号编码唯一索引缺失 → 54443；重新执行迁移补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_PlanogramShelfModel_Code ON dbo.PlanogramShelfModel;");
        var noUnique = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54443, noUnique.Number);
        await ExecuteNonQueryAsync(main, PlanogramSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);

        // 明细方案索引缺失 → 54444；重新执行迁移补回，行仍在。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_PlanogramItem_Plan ON dbo.PlanogramItem;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54444, noIndex.Number);
        await ExecuteNonQueryAsync(main, PlanogramSchema.ApplySql);
        await ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PlanogramShelfModel"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.PlanogramHookModel"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.Planogram"));

        // 主键缺失 → 54442（商品陈列参数表以 ProductCode 为主键）。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.ProductDisplaySpec DROP CONSTRAINT PK_ProductDisplaySpec;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, PlanogramSchema.VerifySql));
        Assert.Equal(54442, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 考勤设置唯一索引_建索引前先查重不动数据_可重复执行_只约束未删除行_识别定义漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        // 表还没建：Apply 报 54420，Verify 报 54422。
        var applyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql));
        Assert.Equal(54420, applyNoTable.Number);
        var verifyNoTable = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql));
        Assert.Equal(54422, verifyNoTable.Number);

        // 表由 SqlSugar CodeFirst 建出（与生产启动建表一致）；先塞两条未删除行模拟历史重复。
        using (var setup = CreateAttendanceSettingsClient(main))
        {
            setup.CodeFirst.InitTables(typeof(BlazorApp.Shared.Models.AttendanceSettings));
            setup.Insertable(new BlazorApp.Shared.Models.AttendanceSettings { CreatedBy = "dup-1" }).ExecuteCommand();
            setup.Insertable(new BlazorApp.Shared.Models.AttendanceSettings { CreatedBy = "dup-2" }).ExecuteCommand();
        }

        // 有重复：Apply 报 54421，两行原样保留，索引没建；Verify 报 54423（索引缺失）。
        var duplicates = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql));
        Assert.Equal(54421, duplicates.Number);
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings WHERE IsDeleted = 0"));
        Assert.Equal(0, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM sys.indexes WHERE [object_id] = OBJECT_ID(N'dbo.AttendanceSettings') AND [name] = N'UX_AttendanceSettings_SingleActive'"));
        var missingIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql));
        Assert.Equal(54423, missingIndex.Number);

        // 人工处理重复（这里把其中一条软删除）后重跑：建索引成功，可重复执行。
        await ExecuteNonQueryAsync(main,
            "UPDATE dbo.AttendanceSettings SET IsDeleted = 1 WHERE CreatedBy = N'dup-2';");
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql);
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql);
        Assert.Equal(2, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings"));

        // 约束生效：第二条未删除行被拒（2601 / 2627）；已删除行与 IsDeleted 为 NULL 的行不受约束，可以并存。
        using (var db = CreateAttendanceSettingsClient(main))
        {
            var rejected = await Assert.ThrowsAnyAsync<Exception>(() =>
                db.Insertable(new BlazorApp.Shared.Models.AttendanceSettings { CreatedBy = "third-live" })
                    .ExecuteCommandAsync());
            Assert.True(BlazorApp.Api.Services.React.AttendancePunchPersistenceException.IsUniqueConstraintViolation(rejected));
            db.Insertable(new BlazorApp.Shared.Models.AttendanceSettings { CreatedBy = "third-deleted", IsDeleted = true })
                .ExecuteCommand();
        }
        await ExecuteNonQueryAsync(main,
            "UPDATE dbo.AttendanceSettings SET IsDeleted = NULL WHERE CreatedBy = N'third-deleted';");
        Assert.Equal(3, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings WHERE IsDeleted = 0"));

        // 定义漂移：同名但非唯一的索引 → Verify 报 54423；Apply 遇同名索引不会改写，Verify 仍报 54423。
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_AttendanceSettings_SingleActive ON dbo.AttendanceSettings;");
        await ExecuteNonQueryAsync(main,
            "CREATE NONCLUSTERED INDEX UX_AttendanceSettings_SingleActive ON dbo.AttendanceSettings (IsDeleted);");
        var drifted = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql));
        Assert.Equal(54423, drifted.Number);
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql);
        var stillDrifted = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql));
        Assert.Equal(54423, stillDrifted.Number);
    }

    // 真实 SQL Server 上的并发首建：16 个各自独立连接的请求同时发现“没有设置行”并抢着创建，
    // 其中一半放在事务里（模拟事务内调用方）。数据库唯一索引只放行一条，输家重读赢家，所有人拿到同一个 Id。
    [SchemaMigrationSqlServerFact]
    public async Task 考勤设置首次创建_十六路并发只留下一行_输家重读赢家且Id已回填()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        using (var setup = CreateAttendanceSettingsClient(main))
        {
            setup.CodeFirst.InitTables(typeof(BlazorApp.Shared.Models.AttendanceSettings));
        }
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql);
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.VerifySql);

        const int workers = 16;
        using var startLine = new ManualResetEventSlim(false);
        var tasks = Enumerable.Range(0, workers).Select(index => Task.Run(() => RetryOnDeadlockAsync(async () =>
        {
            using var db = CreateAttendanceSettingsClient(main);
            startLine.Wait();
            if (index % 2 == 0)
            {
                return (await BlazorApp.Api.Services.React.AttendanceReactService.GetOrCreateSettingsAsync(db)).Id;
            }

            await db.Ado.BeginTranAsync();
            try
            {
                var settings = await BlazorApp.Api.Services.React.AttendanceReactService.GetOrCreateSettingsAsync(db);
                await db.Ado.CommitTranAsync();
                return settings.Id;
            }
            catch (Exception exception)
            {
                try
                {
                    await db.Ado.RollbackTranAsync();
                }
                catch when (IsDeadlockVictim(exception))
                {
                    // 死锁时服务器已回滚整个事务，这里再回滚可能报错；不能让它盖住原始的 1205。
                }

                throw;
            }
        }))).ToArray();
        startLine.Set();
        var ids = await Task.WhenAll(tasks);

        Assert.All(ids, id => Assert.True(id > 0));
        Assert.Single(ids.Distinct());
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings WHERE IsDeleted = 0"));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings"));
    }

    // 十六路同时插入时 SQL Server 偶尔会选一路作死锁牺牲品（1205），这不是本用例要验证的内容。
    // 死锁会回滚整个事务，所以必须换新连接整段重做，不能只重试里面的一步；其它错误和用完次数后的死锁照常抛出。
    private static async Task<T> RetryOnDeadlockAsync<T>(Func<Task<T>> action)
    {
        const int maxAttempts = 5;
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await action();
            }
            catch (Exception exception) when (attempt < maxAttempts && IsDeadlockVictim(exception))
            {
                await Task.Delay(50 * attempt);
            }
        }
    }

    private static bool IsDeadlockVictim(Exception? exception)
    {
        for (var current = exception; current != null; current = current.InnerException)
        {
            if (current is SqlException { Number: 1205 })
            {
                return true;
            }
        }

        return false;
    }

    // 把上面那条偶发的死锁交错固定下来：两个事务内的输家自增 Id 都比赢家小，并且都在等赢家的唯一索引键。
    // 赢家提交后，先拿到索引键锁的输家报唯一冲突并重读；重读若去等另一个输家未回滚的行，两边就会互等成死锁。
    [SchemaMigrationSqlServerFact]
    public async Task 考勤设置首次创建_事务内两个输家的Id都比赢家小_重读不互等()
    {
        const int winnerId = 1000;
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        using (var setup = CreateAttendanceSettingsClient(main))
        {
            setup.CodeFirst.InitTables(typeof(BlazorApp.Shared.Models.AttendanceSettings));
            // 赢家行先以“已删除”占住大 Id，再把自增种子拨回去，让输家拿到更小的 Id。
            await ExecuteNonQueryAsync(main, $"DBCC CHECKIDENT (N'dbo.AttendanceSettings', RESEED, {winnerId}) WITH NO_INFOMSGS;");
            setup.Insertable(new BlazorApp.Shared.Models.AttendanceSettings { CreatedBy = "winner", IsDeleted = true })
                .ExecuteCommand();
            await ExecuteNonQueryAsync(main, "DBCC CHECKIDENT (N'dbo.AttendanceSettings', RESEED, 1) WITH NO_INFOMSGS;");
        }
        Assert.Equal(winnerId, await ScalarIntAsync(main, "SELECT MAX(Id) FROM dbo.AttendanceSettings"));
        await ExecuteNonQueryAsync(main, AttendanceSettingsSingleActiveSchema.ApplySql);

        using var losersReadyToInsert = new CountdownEvent(2);
        using var winnerHoldsKey = new ManualResetEventSlim(false);
        var losers = Enumerable.Range(0, 2).Select(_ => Task.Run(async () =>
        {
            using var db = CreateAttendanceSettingsClient(main);
            db.Aop.OnLogExecuting = (sql, _) =>
            {
                if (sql.StartsWith("INSERT", StringComparison.OrdinalIgnoreCase))
                {
                    // 两个输家都已查过“没有设置行”，停在插入前，等赢家先占住唯一索引键。
                    losersReadyToInsert.Signal();
                    Assert.True(winnerHoldsKey.Wait(TimeSpan.FromSeconds(60)));
                }
            };
            await db.Ado.BeginTranAsync();
            try
            {
                var settings = await BlazorApp.Api.Services.React.AttendanceReactService.GetOrCreateSettingsAsync(db);
                await db.Ado.CommitTranAsync();
                return settings.Id;
            }
            catch
            {
                await db.Ado.RollbackTranAsync();
                throw;
            }
        })).ToArray();

        try
        {
            Assert.True(losersReadyToInsert.Wait(TimeSpan.FromSeconds(60)));
            await using var winner = new SqlConnection(main);
            await winner.OpenAsync();
            await using var transaction = (SqlTransaction)await winner.BeginTransactionAsync();
            await using (var activate = new SqlCommand(
                $"UPDATE dbo.AttendanceSettings SET IsDeleted = 0 WHERE Id = {winnerId};", winner, transaction))
            {
                Assert.Equal(1, await activate.ExecuteNonQueryAsync());
            }
            winnerHoldsKey.Set();

            // 等两个输家都插好自己的行、排在唯一索引键上，再提交赢家。
            var deadline = DateTime.UtcNow.AddSeconds(60);
            while (await ScalarIntAsync(main,
                "SELECT COUNT(*) FROM sys.dm_tran_locks WHERE resource_database_id = DB_ID() AND resource_type = 'KEY' AND request_status = 'WAIT'") < 2)
            {
                Assert.True(DateTime.UtcNow < deadline, "两个输家没有同时等在唯一索引键上。");
                await Task.Delay(50);
            }
            await transaction.CommitAsync();
        }
        finally
        {
            winnerHoldsKey.Set();
        }

        var ids = await Task.WhenAll(losers);
        Assert.All(ids, id => Assert.Equal(winnerId, id));
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.AttendanceSettings"));
    }

    private static SqlSugar.SqlSugarClient CreateAttendanceSettingsClient(string connectionString) =>
        new(new SqlSugar.ConnectionConfig
        {
            ConnectionString = connectionString,
            DbType = SqlSugar.DbType.SqlServer,
            IsAutoCloseConnection = true,
            InitKeyType = SqlSugar.InitKeyType.Attribute,
        });

    [SchemaMigrationSqlServerFact]
    public async Task MYOB同步批次撤销快照表_新表_可重复执行_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql));
        Assert.Equal(54360, missing.Number);

        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobEmployeeSyncBatch
                (BatchGuid, ConnectionGuid, CreatedAt, EmployeeCount, ChangeCount, SensitiveCount, ChangesJson)
            VALUES (N'b-1', N'c-1', SYSUTCDATETIME(), 1, 2, 0, N'[{"userGuid":"u-1","field":"Phone","before":"1","after":"2"}]');
            """);
        // 重复执行不影响已写入的批次；批次号唯一。
        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobEmployeeSyncBatch WHERE BatchGuid = N'b-1'"));
        await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobEmployeeSyncBatch
                (BatchGuid, ConnectionGuid, CreatedAt, EmployeeCount, ChangeCount, SensitiveCount, ChangesJson)
            VALUES (N'b-1', N'c-1', SYSUTCDATETIME(), 0, 0, 0, N'[]');
            """));
        // ChangesJson 是 nvarchar(max)：超过 4000 字符的快照必须能存下。
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobEmployeeSyncBatch
                (BatchGuid, ConnectionGuid, CreatedAt, EmployeeCount, ChangeCount, SensitiveCount, ChangesJson)
            VALUES (N'b-big', N'c-1', SYSUTCDATETIME(), 1, 1, 0, REPLICATE(CAST(N'x' AS nvarchar(max)), 10000));
            """);
        Assert.Equal(10000, await ScalarIntAsync(main, "SELECT CAST(LEN(ChangesJson) AS int) FROM dbo.MyobEmployeeSyncBatch WHERE BatchGuid = N'b-big'"));

        // 列宽漂移 → 54361（ChangesJson 被改成 nvarchar(4000)）；还原后通过。
        await ExecuteNonQueryAsync(main, "DELETE dbo.MyobEmployeeSyncBatch WHERE BatchGuid = N'b-big';");
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobEmployeeSyncBatch ALTER COLUMN ChangesJson nvarchar(4000) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql));
        Assert.Equal(54361, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobEmployeeSyncBatch ALTER COLUMN ChangesJson nvarchar(max) NOT NULL;");
        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql);

        // 查询索引缺失 → 54363；重跑 Apply 可补回。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_MyobEmployeeSyncBatch_Connection_CreatedAt ON dbo.MyobEmployeeSyncBatch;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql));
        Assert.Equal(54363, noIndex.Number);
        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql);

        // 主键缺失 → 54362。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobEmployeeSyncBatch DROP CONSTRAINT PK_MyobEmployeeSyncBatch;");
        var noPrimaryKey = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobEmployeeSyncBatchSchema.VerifySql));
        Assert.Equal(54362, noPrimaryKey.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资单查看记录表与权限码_新表_权限入库不授权_可重复执行_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSchema.VerifySql));
        Assert.Equal(54370, missing.Number);

        // 权限表存在时：两个新权限码幂等写入，重复执行不重复插入；不触碰角色权限表。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(450) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL, CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL);
            """);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.ApplySql);
        Assert.Equal(2, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code IN (N'Myob.Payslip.ViewManagedStore', N'Myob.Payslip.ViewAllStores') AND IsDeleted = 0"));

        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayslipViewLog (LogGuid, ActorUserGuid, ConnectionGuid, TargetUserGuid, MyobEmployeeUid, PaymentDate, ViewedAt)
            VALUES (N'l-1', N'u-actor', N'c-1', NULL, N'uid-1', '2026-10-23', SYSUTCDATETIME());
            """);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobPayslipViewLog WHERE LogGuid = N'l-1'"));

        // 查询索引缺失 → 54373；列宽漂移 → 54371（选不在索引里的 ActorUserGuid：SQL Server 不允许修改索引依赖的列）。
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_MyobPayslipViewLog_Connection_Employee_ViewedAt ON dbo.MyobPayslipViewLog;");
        var noIndex = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSchema.VerifySql));
        Assert.Equal(54373, noIndex.Number);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayslipViewLog ALTER COLUMN ActorUserGuid nvarchar(20) NOT NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipSchema.VerifySql));
        Assert.Equal(54371, width.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOB工资单导出_查看记录加列与权限码_既有行默认View_可重复执行_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipExportSchema.VerifySql));
        Assert.Equal(54390, missing.Number);

        // 先建上一版（20261029.003）的表与权限表，再放入一条旧查看记录，验证加列不破坏既有行。
        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(450) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL, CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL);
            """);
        await ExecuteNonQueryAsync(main, MyobPayslipSchema.ApplySql);
        await ExecuteNonQueryAsync(main, """
            INSERT dbo.MyobPayslipViewLog (LogGuid, ActorUserGuid, ConnectionGuid, TargetUserGuid, MyobEmployeeUid, PaymentDate, ViewedAt)
            VALUES (N'l-old', N'u-actor', N'c-1', NULL, N'uid-1', '2026-10-23', SYSUTCDATETIME());
            """);

        // 列缺失 → 54391；Apply 后通过；重复执行不重复插入权限。
        var noAction = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipExportSchema.VerifySql));
        Assert.Equal(54391, noAction.Number);
        await ExecuteNonQueryAsync(main, MyobPayslipExportSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobPayslipExportSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MyobPayslipExportSchema.ApplySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.MyobPayslipViewLog WHERE LogGuid = N'l-old' AND [Action] = N'View' AND Recipient IS NULL"));
        Assert.Equal(2, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code IN (N'Myob.Payslip.Download', N'Myob.Payslip.Email') AND IsDeleted = 0"));

        // Recipient 列宽漂移 → 54392。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobPayslipViewLog ALTER COLUMN Recipient nvarchar(50) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobPayslipExportSchema.VerifySql));
        Assert.Equal(54392, width.Number);
    }

    [SchemaMigrationSqlServerFact]
    public async Task MYOBTimesheet推送_建表与权限码_可重复执行_Running过滤唯一索引拦并发_识别漂移()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;

        var missing = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql));
        Assert.Equal(54400, missing.Number);

        await ExecuteNonQueryAsync(main, """
            CREATE TABLE dbo.HbwebSysPermissions (
                Id nvarchar(450) NOT NULL PRIMARY KEY, Code nvarchar(200) NOT NULL, Name nvarchar(200) NOT NULL,
                Category nvarchar(100) NULL, Description nvarchar(500) NULL,
                CreatedAt datetime2 NOT NULL, CreatedBy nvarchar(100) NULL, UpdatedAt datetime2 NULL, UpdatedBy nvarchar(100) NULL,
                IsDeleted bit NOT NULL);
            """);

        // Apply 两次幂等；权限码只插入一行。
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql);
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql);
        Assert.Equal(1, await ScalarIntAsync(main,
            "SELECT COUNT(*) FROM dbo.HbwebSysPermissions WHERE Code = N'Myob.Timesheet.Push' AND IsDeleted = 0"));

        // 并发保险：同一 (公司文件, 周期) 第二个 Running 插入失败（2601 唯一索引冲突），不同周期 / 非 Running 不受影响。
        const string insert = """
            INSERT dbo.MyobTimesheetPush (PushGuid, BatchGuid, ConnectionGuid, PeriodStart, Weeks, UserGuid, MyobEmployeeUid, Status, PushedMinutes, StartedAt)
            VALUES (N'{0}', N'b-1', N'c-1', '{1}', 1, N'{2}', N'uid-{2}', N'{3}', 0, SYSUTCDATETIME());
            """;
        await ExecuteNonQueryAsync(main, string.Format(insert, "p-1", "2026-10-26", "u1", "Running"));
        var duplicate = await Assert.ThrowsAsync<SqlException>(() =>
            ExecuteNonQueryAsync(main, string.Format(insert, "p-2", "2026-10-26", "u2", "Running")));
        Assert.Equal(2601, duplicate.Number);
        await ExecuteNonQueryAsync(main, string.Format(insert, "p-3", "2026-11-02", "u2", "Running"));
        await ExecuteNonQueryAsync(main, string.Format(insert, "p-4", "2026-10-26", "u2", "Pushed"));
        await ExecuteNonQueryAsync(main, string.Format(insert, "p-5", "2026-10-26", "u3", "Failed"));
        Assert.Equal(4, await ScalarIntAsync(main, "SELECT COUNT(*) FROM dbo.MyobTimesheetPush")); // p-2 没进去

        // 漂移：列宽 → 54401；Running 索引被删 → 54405；批次索引被删 → 54404；最近一次索引被删 → 54403。
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobTimesheetPush ALTER COLUMN ErrorCode nvarchar(40) NULL;");
        var width = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql));
        Assert.Equal(54401, width.Number);
        await ExecuteNonQueryAsync(main, "ALTER TABLE dbo.MyobTimesheetPush ALTER COLUMN ErrorCode nvarchar(80) NULL;");
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "DROP INDEX UX_MyobTimesheetPush_Running ON dbo.MyobTimesheetPush;");
        var noRunning = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql));
        Assert.Equal(54405, noRunning.Number);
        // 不带过滤条件的同名唯一索引也不接受。
        await ExecuteNonQueryAsync(main, "CREATE UNIQUE INDEX UX_MyobTimesheetPush_Running ON dbo.MyobTimesheetPush (ConnectionGuid, PeriodStart, UserGuid);");
        var wrongShape = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql));
        Assert.Equal(54405, wrongShape.Number);
        await ExecuteNonQueryAsync(main, "DROP INDEX UX_MyobTimesheetPush_Running ON dbo.MyobTimesheetPush;");
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.ApplySql); // 只补缺的索引
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql);

        await ExecuteNonQueryAsync(main, "DROP INDEX IX_MyobTimesheetPush_Batch ON dbo.MyobTimesheetPush;");
        Assert.Equal(54404, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, "DROP INDEX IX_MyobTimesheetPush_Latest ON dbo.MyobTimesheetPush;");
        Assert.Equal(54403, (await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql))).Number);
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.ApplySql);
        await ExecuteNonQueryAsync(main, MyobTimesheetPushSchema.VerifySql);
    }

    [SchemaMigrationSqlServerFact]
    public async Task 主API入口用量写入器_新行插入_旧行累加_分批_并发不丢数_失败整批回滚()
    {
        await using var databases = await IsolatedSchemaDatabases.CreateAsync();
        var main = databases.MainConnectionString;
        await ExecuteNonQueryAsync(main, MainApiEntryUsageSchema.ApplySql);

        static SqlSugar.SqlSugarClient NewClient(string connectionString) =>
            new(new SqlSugar.ConnectionConfig
            {
                ConnectionString = connectionString,
                DbType = SqlSugar.DbType.SqlServer,
                IsAutoCloseConnection = true,
                InitKeyType = SqlSugar.InitKeyType.Attribute,
            });
        static KeyValuePair<BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageKey, BlazorApp.Api.Services.MainApiEntry.MainApiEntryUsageDelta> Row(
            DateOnly date, string entry, string kind, long requests, long s4xx = 0, long s5xx = 0) =>
            new(new(date, entry, kind), new(requests, s4xx, s5xx));

        var day1 = new DateOnly(2026, 10, 27);
        var day2 = new DateOnly(2026, 10, 28);
        var now = new DateTime(2026, 10, 27, 5, 0, 0, DateTimeKind.Utc);
        var writer = new BlazorApp.Api.Services.MainApiEntry.SqlSugarMainApiEntryUsageWriter(NewClient(main));

        async Task<string> ReadAsync(DateOnly date, string entry, string kind)
        {
            await using var connection = new SqlConnection(main);
            await connection.OpenAsync();
            await using var command = new SqlCommand(
                "SELECT CONCAT(RequestCount, '/', Status4xxCount, '/', Status5xxCount) FROM dbo.MainApiEntryUsageDaily WHERE UsageDate = @D AND Entry = @E AND ClientKind = @K",
                connection);
            command.Parameters.Add(new SqlParameter("@D", System.Data.SqlDbType.Date) { Value = date.ToDateTime(TimeOnly.MinValue) });
            command.Parameters.AddWithValue("@E", entry);
            command.Parameters.AddWithValue("@K", kind);
            return Convert.ToString(await command.ExecuteScalarAsync()) ?? "";
        }

        // 新行插入，再来一批同键增量是累加而不是覆盖。
        await writer.UpsertAsync([Row(day1, "direct", "web", 10, 2, 1), Row(day1, "unknown", "other", 3, 3, 0)], now, CancellationToken.None);
        Assert.Equal("10/2/1", await ReadAsync(day1, "direct", "web"));
        await writer.UpsertAsync([Row(day1, "direct", "web", 5, 0, 4), Row(day2, "edge", "app", 1)], now.AddMinutes(1), CancellationToken.None);
        Assert.Equal("15/2/5", await ReadAsync(day1, "direct", "web"));
        Assert.Equal("1/0/0", await ReadAsync(day2, "edge", "app"));
        Assert.Equal("3/3/0", await ReadAsync(day1, "unknown", "other"));

        // 多个写入方同时写同一批键：不丢数、不撞主键。
        var tasks = Enumerable.Range(0, 6).Select(_ => Task.Run(async () =>
        {
            var concurrentWriter = new BlazorApp.Api.Services.MainApiEntry.SqlSugarMainApiEntryUsageWriter(NewClient(main));
            for (var round = 0; round < 5; round++)
            {
                await concurrentWriter.UpsertAsync(
                    [Row(day2, "aws", "web", 1, 1, 0), Row(day2, "aws", "app", 2, 0, 1)], now, CancellationToken.None);
            }
        })).ToArray();
        await Task.WhenAll(tasks);
        Assert.Equal("30/30/0", await ReadAsync(day2, "aws", "web"));
        Assert.Equal("60/0/30", await ReadAsync(day2, "aws", "app"));

        // 失败整批回滚：第二行违反 CHECK，第一行的累加也不能留下。
        await Assert.ThrowsAnyAsync<Exception>(() => writer.UpsertAsync(
            [Row(day1, "direct", "web", 5), Row(day1, "tencent", "web", 1)], now, CancellationToken.None));
        Assert.Equal("15/2/5", await ReadAsync(day1, "direct", "web"));
    }

    private static async Task<string> RunApiUntilListeningAsync(
        IsolatedSchemaDatabases databases
    )
    {
        var temporaryRoot = CreateProcessTemporaryRoot();
        using var process = CreateApiProcess(databases, [], temporaryRoot);
        var output = new List<string>();
        var listening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        void CaptureLine(object sender, DataReceivedEventArgs eventArgs)
        {
            if (eventArgs.Data is null)
            {
                return;
            }

            lock (output)
            {
                output.Add(eventArgs.Data);
            }
            if (eventArgs.Data.Contains("Now listening on:", StringComparison.Ordinal))
            {
                listening.TrySetResult();
            }
        }

        process.OutputDataReceived += CaptureLine;
        process.ErrorDataReceived += CaptureLine;
        try
        {
            Assert.True(process.Start());
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(120));
            await listening.Task.WaitAsync(timeout.Token);
            Assert.False(process.HasExited, "API 在报告监听后不应立即退出。");
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                await process.WaitForExitAsync();
            }
            process.CancelOutputRead();
            process.CancelErrorRead();
            Directory.Delete(temporaryRoot, recursive: true);
        }

        lock (output)
        {
            return string.Join(Environment.NewLine, output);
        }
    }

    private static Process CreateApiProcess(
        IsolatedSchemaDatabases databases,
        IReadOnlyList<string> arguments,
        string temporaryRoot
    )
    {
        var apiAssemblyPath = Path.Combine(AppContext.BaseDirectory, "BlazorApp.Api.dll");
        Assert.True(File.Exists(apiAssemblyPath), $"缺少 API 构建产物: {apiAssemblyPath}");
        var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = "dotnet",
                WorkingDirectory = AppContext.BaseDirectory,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
            },
        };
        KeepOnlyRequiredProcessEnvironment(process.StartInfo);
        process.StartInfo.ArgumentList.Add(apiAssemblyPath);
        foreach (var argument in arguments)
        {
            process.StartInfo.ArgumentList.Add(argument);
        }

        process.StartInfo.Environment["ASPNETCORE_ENVIRONMENT"] = "Development";
        process.StartInfo.Environment["ASPNETCORE_URLS"] = "http://127.0.0.1:0";
        process.StartInfo.Environment["Database__InitializeOnStartup"] = "false";
        process.StartInfo.Environment["Database__CommandTimeoutSeconds"] = "30";
        process.StartInfo.Environment["Cache__EnableStoreOrderWarmUp"] = "false";
        process.StartInfo.Environment["ApplicationLogging__Enabled"] = "false";
        process.StartInfo.Environment["PerformanceMetrics__Enabled"] = "false";
        process.StartInfo.Environment["PerformanceMetrics__SentryReleaseHealth__Enabled"] =
            "false";
        process.StartInfo.Environment["ScheduledTasks__Enabled"] = "false";
        process.StartInfo.Environment["ConnectionStrings__DefaultConnection"] =
            databases.MainConnectionString;
        process.StartInfo.Environment["ConnectionStrings__HBPOSMConnection"] =
            databases.PosmConnectionString;
        process.StartInfo.Environment["DataProtection__KeysPath"] =
            Path.Combine(temporaryRoot, "data-protection");
        process.StartInfo.Environment["AttendanceQrDataProtection__KeysPath"] =
            Path.Combine(temporaryRoot, "attendance-qr");
        process.StartInfo.Environment["Jwt__Key"] =
            "SchemaProcessTestsOnly-Key-With-At-Least-32-Bytes";
        process.StartInfo.Environment["Jwt__Issuer"] = "SchemaProcessTests";
        process.StartInfo.Environment["Jwt__Audience"] = "SchemaProcessTests";
        return process;
    }

    private static void KeepOnlyRequiredProcessEnvironment(ProcessStartInfo startInfo)
    {
        var requiredEnvironment = new[]
        {
            "PATH",
            "DOTNET_ROOT",
            "DOTNET_ROOT_X64",
            "TMPDIR",
            "LANG",
            "LC_ALL",
        }
            .Select(name => (Name: name, Value: Environment.GetEnvironmentVariable(name)))
            .Where(item => !string.IsNullOrWhiteSpace(item.Value))
            .ToArray();

        // 关键位置：SQL 集成测试只能看见隔离数据库和最小运行时环境。
        startInfo.Environment.Clear();
        foreach (var item in requiredEnvironment)
        {
            startInfo.Environment[item.Name] = item.Value!;
        }
    }

    private static string CreateProcessTemporaryRoot()
    {
        var path = Path.Combine(
            Path.GetTempPath(),
            $"hb-schema-sql-process-{Guid.NewGuid():N}"
        );
        Directory.CreateDirectory(path);
        return path;
    }

    private sealed record ProcessResult(int ExitCode, string CombinedOutput);

    private sealed class IsolatedSchemaDatabases : IAsyncDisposable
    {
        private readonly string _masterConnectionString;
        private readonly string _mainDatabaseName;
        private readonly string _posmDatabaseName;

        private IsolatedSchemaDatabases(
            string masterConnectionString,
            string mainConnectionString,
            string posmConnectionString,
            string mainDatabaseName,
            string posmDatabaseName
        )
        {
            _masterConnectionString = masterConnectionString;
            MainConnectionString = mainConnectionString;
            PosmConnectionString = posmConnectionString;
            _mainDatabaseName = mainDatabaseName;
            _posmDatabaseName = posmDatabaseName;
        }

        public string MainConnectionString { get; }

        public string PosmConnectionString { get; }

        public static async Task<IsolatedSchemaDatabases> CreateAsync(
            bool enableMainSnapshotIsolation = true
        )
        {
            var suppliedConnectionString = Environment.GetEnvironmentVariable(
                ConnectionEnvironmentVariable
            );
            Assert.False(string.IsNullOrWhiteSpace(suppliedConnectionString));

            var masterConnectionString = BuildConnectionString(suppliedConnectionString!, "master");
            var suffix = Guid.NewGuid().ToString("N");
            var mainDatabaseName = $"HbWebSchemaMain_{suffix}";
            var posmDatabaseName = $"HbWebSchemaPosm_{suffix}";
            await ExecuteNonQueryAsync(
                masterConnectionString,
                $"CREATE DATABASE {QuoteSqlServerName(mainDatabaseName)};"
            );
            try
            {
                if (enableMainSnapshotIsolation)
                {
                    await ExecuteNonQueryAsync(
                        masterConnectionString,
                        $"ALTER DATABASE {QuoteSqlServerName(mainDatabaseName)} SET ALLOW_SNAPSHOT_ISOLATION ON;"
                    );
                }
                await ExecuteNonQueryAsync(
                    masterConnectionString,
                    $"CREATE DATABASE {QuoteSqlServerName(posmDatabaseName)};"
                );
                return new IsolatedSchemaDatabases(
                    masterConnectionString,
                    BuildConnectionString(suppliedConnectionString, mainDatabaseName),
                    BuildConnectionString(suppliedConnectionString, posmDatabaseName),
                    mainDatabaseName,
                    posmDatabaseName
                );
            }
            catch
            {
                SqlConnection.ClearAllPools();
                await DropDatabaseAsync(masterConnectionString, mainDatabaseName);
                SqlConnection.ClearAllPools();
                throw;
            }
        }

        public SchemaMigrationCoordinator CreateCoordinator()
        {
            var configuration = CreateConfiguration();
            var currentUser = new IsolatedMigrationCurrentUserService();
            return new SchemaMigrationCoordinator(
                configuration,
                new SqlSugarContext(
                    configuration,
                    NullLogger<SqlSugarContext>.Instance,
                    currentUser
                ),
                new POSMSqlSugarContext(
                    configuration,
                    currentUser,
                    NullLogger<POSMSqlSugarContext>.Instance
                ),
                NullLogger<SchemaMigrationCoordinator>.Instance
            );
        }

        public SqlServerSchemaMigrationRuntime CreateRuntime()
        {
            var configuration = CreateConfiguration();
            var currentUser = new IsolatedMigrationCurrentUserService();
            return new SqlServerSchemaMigrationRuntime(
                configuration,
                new SqlSugarContext(
                    configuration,
                    NullLogger<SqlSugarContext>.Instance,
                    currentUser
                ),
                new POSMSqlSugarContext(
                    configuration,
                    currentUser,
                    NullLogger<POSMSqlSugarContext>.Instance
                )
            );
        }

        public POSMSqlSugarContext CreatePosmContext()
        {
            var configuration = CreateConfiguration();
            return new POSMSqlSugarContext(
                configuration,
                new IsolatedMigrationCurrentUserService(),
                NullLogger<POSMSqlSugarContext>.Instance
            );
        }

        public SqlSugarContext CreateMainContext()
        {
            var configuration = CreateConfiguration();
            return new SqlSugarContext(
                configuration,
                NullLogger<SqlSugarContext>.Instance,
                new IsolatedMigrationCurrentUserService()
            );
        }

        private IConfigurationRoot CreateConfiguration() =>
            new ConfigurationBuilder()
                .AddInMemoryCollection(
                    new Dictionary<string, string?>
                    {
                        ["ConnectionStrings:DefaultConnection"] = MainConnectionString,
                        ["ConnectionStrings:HBPOSMConnection"] = PosmConnectionString,
                        ["Database:CommandTimeoutSeconds"] = "300",
                        ["Database:InitializeOnStartup"] = "false",
                        ["Database:EnableSqlLogging"] = "false",
                    }
                )
                .Build();

        public async ValueTask DisposeAsync()
        {
            SqlConnection.ClearAllPools();
            try
            {
                await DropDatabaseAsync(_masterConnectionString, _posmDatabaseName);
                await DropDatabaseAsync(_masterConnectionString, _mainDatabaseName);
            }
            finally
            {
                SqlConnection.ClearAllPools();
            }
        }

        private static string BuildConnectionString(string connectionString, string databaseName)
        {
            var builder = new SqlConnectionStringBuilder(connectionString)
            {
                InitialCatalog = databaseName,
            };
            return builder.ConnectionString;
        }

        private static async Task DropDatabaseAsync(string masterConnectionString, string databaseName)
        {
            var quotedName = QuoteSqlServerName(databaseName);
            await ExecuteNonQueryAsync(
                masterConnectionString,
                $"""
                IF DB_ID(N'{databaseName}') IS NOT NULL
                BEGIN
                    ALTER DATABASE {quotedName} SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
                    DROP DATABASE {quotedName};
                END;
                """
            );
        }

        private static string QuoteSqlServerName(string name) =>
            $"[{name.Replace("]", "]]", StringComparison.Ordinal)}]";
    }

    private sealed class IsolatedMigrationCurrentUserService : ICurrentUserService
    {
        public string GetCurrentUsername() => "SchemaIntegrationTest";

        public string GetCurrentUserGuid() => string.Empty;
    }
}
