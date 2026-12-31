using BlazorApp.Api.Data;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class AppUpdatePolicySqlServerFactAttribute : FactAttribute
{
    private const string ConnectionEnvironmentVariable =
        "PREORDER_SQLSERVER_TEST_CONNECTION";

    public AppUpdatePolicySqlServerFactAttribute()
    {
        if (
            string.IsNullOrWhiteSpace(
                Environment.GetEnvironmentVariable(ConnectionEnvironmentVariable)
            )
        )
        {
            Skip = $"未配置 {ConnectionEnvironmentVariable}，跳过真实 SQL Server 更新策略迁移验证。";
        }
    }
}

[Trait("Category", "SQL")]
public sealed class AppUpdatePolicySchemaMigratorSqlServerIntegrationTests
{
    private const string ConnectionEnvironmentVariable =
        "PREORDER_SQLSERVER_TEST_CONNECTION";

    [AppUpdatePolicySqlServerFact]
    public async Task 空库首次执行_创建Mobile最低支持Build列()
    {
        await WithIsolatedDatabaseAsync(async connectionString =>
        {
            using var db = CreateClient(connectionString);

            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);

            Assert.Equal(1, await CountMobileBuildColumnsAsync(db));
        });
    }

    [AppUpdatePolicySqlServerFact]
    public async Task 空库重复执行_最低支持Build列仍只有一个()
    {
        await WithIsolatedDatabaseAsync(async connectionString =>
        {
            using var db = CreateClient(connectionString);

            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);
            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);

            Assert.Equal(1, await CountMobileBuildColumnsAsync(db));
        });
    }

    [AppUpdatePolicySqlServerFact]
    public async Task 旧表已有策略行_执行两次仅追加Nullable列且不改写行()
    {
        await WithIsolatedDatabaseAsync(async connectionString =>
        {
            using var db = CreateClient(connectionString);
            var policyId = Guid.NewGuid();
            var releaseId = Guid.NewGuid();
            var createdAt = new DateTime(2026, 8, 1, 2, 3, 4, DateTimeKind.Utc);
            var updatedAt = new DateTime(2026, 8, 2, 3, 4, 5, DateTimeKind.Utc);
            await db.Ado.ExecuteCommandAsync(
                """
CREATE TABLE [dbo].[MobileIosNativeUpdatePolicy] (
    [Id] uniqueidentifier NOT NULL CONSTRAINT [PK_MobileIosNativeUpdatePolicy] PRIMARY KEY,
    [PolicyKey] nvarchar(40) NOT NULL,
    [ReleaseId] uniqueidentifier NULL,
    [MinimumSupportedVersion] nvarchar(64) NULL,
    [ReleaseMessage] nvarchar(1000) NULL,
    [Enabled] bit NOT NULL,
    [PolicyVersion] bigint NOT NULL,
    [CreatedAt] datetime2 NOT NULL,
    [CreatedBy] nvarchar(max) NULL,
    [UpdatedAt] datetime2 NULL,
    [UpdatedBy] nvarchar(max) NULL,
    [IsDeleted] bit NOT NULL CONSTRAINT [DF_MobileIosNativeUpdatePolicy_IsDeleted] DEFAULT(0)
);
INSERT INTO [dbo].[MobileIosNativeUpdatePolicy]
    ([Id], [PolicyKey], [ReleaseId], [MinimumSupportedVersion], [ReleaseMessage],
     [Enabled], [PolicyVersion], [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted])
VALUES
    (@Id, N'mobile-ios', @ReleaseId, N'1.0.1', N'保留原策略',
     1, 7, @CreatedAt, N'legacy-admin', @UpdatedAt, N'legacy-publisher', 0);
""",
                new SugarParameter("@Id", policyId),
                new SugarParameter("@ReleaseId", releaseId),
                new SugarParameter("@CreatedAt", createdAt),
                new SugarParameter("@UpdatedAt", updatedAt)
            );

            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);
            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);

            Assert.Equal(1, await CountMobileBuildColumnsAsync(db));
            var row = await db.Ado.SqlQuerySingleAsync<LegacyPolicySnapshot>(
                """
SELECT [Id], [PolicyKey], [ReleaseId], [MinimumSupportedVersion],
       [MinimumSupportedBuildNumber], [ReleaseMessage], [Enabled], [PolicyVersion],
       [CreatedAt], [CreatedBy], [UpdatedAt], [UpdatedBy], [IsDeleted]
FROM [dbo].[MobileIosNativeUpdatePolicy]
WHERE [Id] = @Id;
""",
                new SugarParameter("@Id", policyId)
            );

            Assert.NotNull(row);
            Assert.Equal(policyId, row.Id);
            Assert.Equal("mobile-ios", row.PolicyKey);
            Assert.Equal(releaseId, row.ReleaseId);
            Assert.Equal("1.0.1", row.MinimumSupportedVersion);
            Assert.Null(row.MinimumSupportedBuildNumber);
            Assert.Equal("保留原策略", row.ReleaseMessage);
            Assert.True(row.Enabled);
            Assert.Equal(7, row.PolicyVersion);
            Assert.Equal(createdAt, row.CreatedAt);
            Assert.Equal("legacy-admin", row.CreatedBy);
            Assert.Equal(updatedAt, row.UpdatedAt);
            Assert.Equal("legacy-publisher", row.UpdatedBy);
            Assert.False(row.IsDeleted);
        });
    }

    [AppUpdatePolicySqlServerFact]
    public async Task OTA平台迁移_存量iPad行回填ios_按平台拆唯一索引_启动基线迁移重跑不回退_签名门禁识别漂移()
    {
        await WithIsolatedDatabaseAsync(async connectionString =>
        {
            using var db = CreateClient(connectionString);
            // 生产现状：启动基线迁移 + 覆盖层迁移已执行，库里有 iPad 的发布 / 基线 / 分店覆盖。
            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);
            await ExecuteNonQueryAsync(connectionString, BlazorApp.Api.Data.SchemaMigrations.PosIpadOtaAssignmentSchema.ApplySql);
            await ExecuteNonQueryAsync(connectionString, """
                INSERT dbo.PosIpadOtaRelease
                    (Id, Environment, UpdateGroupId, IosUpdateId, Channel, RuntimeVersion, PublishedAtUtc, IsRollback, CreatedAt, IsDeleted)
                VALUES
                    ('11111111-1111-4111-8111-111111111111', N'production', N'g-ios-1', N'u-ios-1', N'pos-ipad-release-a', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);
                INSERT dbo.PosIpadOtaRollout
                    (Id, Environment, ReleaseId, ForceUpdate, TargetScope, Enabled, PolicyVersion, CreatedAt, IsDeleted)
                VALUES
                    (NEWID(), N'production', '11111111-1111-4111-8111-111111111111', 0, N'all', 1, 1, SYSUTCDATETIME(), 0);
                INSERT dbo.PosIpadOtaAssignment
                    (Id, Environment, TargetType, StoreGuid, DeviceRegistrationId, ReleaseId, ForceUpdate, Enabled, PolicyVersion, CreatedAt)
                VALUES
                    (NEWID(), N'production', N'store', N'store-1', NULL, '11111111-1111-4111-8111-111111111111', 0, 1, 1, SYSUTCDATETIME());
                """);

            var platform = BlazorApp.Api.Data.SchemaMigrations.PosIpadOtaPlatformSchema.ApplySql;
            var verify = BlazorApp.Api.Data.SchemaMigrations.PosIpadOtaPlatformSchema.VerifySql;
            await ExecuteNonQueryAsync(connectionString, platform);
            await ExecuteNonQueryAsync(connectionString, verify);
            // 幂等：重复执行不报错；启动基线迁移按索引名跳过，不会把单平台索引建回来。
            await ExecuteNonQueryAsync(connectionString, platform);
            await AppUpdatePolicySchemaMigrator.EnsureAsync(db, NullLogger.Instance);
            await ExecuteNonQueryAsync(connectionString, verify);

            // 存量行由默认值回填为 ios，原数据不变。
            Assert.Equal(1, await db.Ado.SqlQuerySingleAsync<int>(
                "SELECT COUNT(*) FROM dbo.PosIpadOtaRelease WHERE Platform = N'ios' AND IosUpdateId = N'u-ios-1' AND AndroidUpdateId IS NULL;"));
            Assert.Equal(1, await db.Ado.SqlQuerySingleAsync<int>(
                "SELECT COUNT(*) FROM dbo.PosIpadOtaRollout WHERE Platform = N'ios' AND Enabled = 1;"));
            Assert.Equal(1, await db.Ado.SqlQuerySingleAsync<int>(
                "SELECT COUNT(*) FROM dbo.PosIpadOtaAssignment WHERE Platform = N'ios' AND StoreGuid = N'store-1';"));

            const string releasePrefix = """
                INSERT dbo.PosIpadOtaRelease
                    (Id, Environment, Platform, UpdateGroupId, IosUpdateId, AndroidUpdateId, Channel, RuntimeVersion, PublishedAtUtc, IsRollback, CreatedAt, IsDeleted)
                VALUES
                """;
            // 两条安卓发布 IosUpdateId 都为 NULL：过滤唯一索引不把多个 NULL 当重复。
            await ExecuteNonQueryAsync(connectionString, releasePrefix +
                " ('22222222-2222-4222-8222-222222222222', N'production', N'android', N'g-and-1', NULL, N'u-and-1', N'pos-ipad-release-android-a', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);");
            await ExecuteNonQueryAsync(connectionString, releasePrefix +
                " (NEWID(), N'production', N'android', N'g-and-2', NULL, N'u-and-2', N'pos-ipad-release-android-b', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);");
            foreach (var bad in new[]
            {
                // 安卓发布带 iOS update ID / iOS 发布缺 iOS update ID / 平台非法 / 安卓 update ID 重复
                " (NEWID(), N'production', N'android', N'g-bad-1', N'u-x-1', N'u-and-9', N'pos-ipad-release-android-c', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);",
                " (NEWID(), N'production', N'ios', N'g-bad-2', NULL, NULL, N'pos-ipad-release-d', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);",
                " (NEWID(), N'production', N'web', N'g-bad-3', N'u-x-3', NULL, N'pos-ipad-release-e', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);",
                " (NEWID(), N'production', N'android', N'g-bad-4', NULL, N'u-and-1', N'pos-ipad-release-android-f', N'0.2.0', SYSUTCDATETIME(), 0, SYSUTCDATETIME(), 0);",
            })
            {
                await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(connectionString, releasePrefix + bad));
            }

            // 基线：iPad 与安卓各一条启用；同平台第二条启用被拒绝。
            const string rolloutPrefix = """
                INSERT dbo.PosIpadOtaRollout
                    (Id, Environment, Platform, ReleaseId, ForceUpdate, TargetScope, Enabled, PolicyVersion, CreatedAt, IsDeleted)
                VALUES
                """;
            await ExecuteNonQueryAsync(connectionString, rolloutPrefix +
                " (NEWID(), N'production', N'android', '22222222-2222-4222-8222-222222222222', 0, N'all', 1, 2, SYSUTCDATETIME(), 0);");
            await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(connectionString, rolloutPrefix +
                " (NEWID(), N'production', N'android', '22222222-2222-4222-8222-222222222222', 0, N'all', 1, 3, SYSUTCDATETIME(), 0);"));

            // 分店覆盖：同店 iPad 已有一条，安卓还能再有一条；安卓第二条被拒绝。
            const string assignmentPrefix = """
                INSERT dbo.PosIpadOtaAssignment
                    (Id, Environment, Platform, TargetType, StoreGuid, DeviceRegistrationId, ReleaseId, ForceUpdate, Enabled, PolicyVersion, CreatedAt)
                VALUES
                """;
            await ExecuteNonQueryAsync(connectionString, assignmentPrefix +
                " (NEWID(), N'production', N'android', N'store', N'store-1', NULL, '22222222-2222-4222-8222-222222222222', 0, 1, 2, SYSUTCDATETIME());");
            await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(connectionString, assignmentPrefix +
                " (NEWID(), N'production', N'android', N'store', N'store-1', NULL, '22222222-2222-4222-8222-222222222222', 0, 1, 3, SYSUTCDATETIME());"));

            // 漂移：缺 CHECK → 54922；缺按平台拆开的索引 → 54923。
            await ExecuteNonQueryAsync(connectionString, "ALTER TABLE dbo.PosIpadOtaRollout DROP CONSTRAINT CK_PosIpadOtaRollout_Platform;");
            var check = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(connectionString, verify));
            Assert.Equal(54922, check.Number);
            await ExecuteNonQueryAsync(connectionString, platform);
            await ExecuteNonQueryAsync(connectionString, verify);

            await ExecuteNonQueryAsync(connectionString, "DROP INDEX UX_PosIpadOtaRelease_Environment_AndroidUpdate ON dbo.PosIpadOtaRelease;");
            var index = await Assert.ThrowsAsync<SqlException>(() => ExecuteNonQueryAsync(connectionString, verify));
            Assert.Equal(54923, index.Number);
            await ExecuteNonQueryAsync(connectionString, platform);
            await ExecuteNonQueryAsync(connectionString, verify);
        });
    }

    private static async Task<int> CountMobileBuildColumnsAsync(ISqlSugarClient db) =>
        await db.Ado.SqlQuerySingleAsync<int>(
            """
SELECT COUNT(*)
FROM sys.columns
WHERE [object_id] = OBJECT_ID(N'[dbo].[MobileIosNativeUpdatePolicy]')
  AND [name] = N'MinimumSupportedBuildNumber';
"""
        );

    private static async Task WithIsolatedDatabaseAsync(Func<string, Task> action)
    {
        var baseConnectionString = Environment.GetEnvironmentVariable(
            ConnectionEnvironmentVariable
        );
        Assert.False(string.IsNullOrWhiteSpace(baseConnectionString));

        var databaseName = $"HbAppUpdatePolicy_{Guid.NewGuid():N}";
        var masterConnectionString = BuildConnectionString(baseConnectionString!, "master");
        var databaseConnectionString = BuildConnectionString(
            baseConnectionString!,
            databaseName
        );
        await ExecuteNonQueryAsync(
            masterConnectionString,
            $"CREATE DATABASE {QuoteSqlServerName(databaseName)};"
        );

        try
        {
            await action(databaseConnectionString);
        }
        finally
        {
            await DropDatabaseAsync(masterConnectionString, databaseName);
        }
    }

    private static SqlSugarClient CreateClient(string connectionString) =>
        new(
            new ConnectionConfig
            {
                ConnectionString = connectionString,
                DbType = DbType.SqlServer,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            }
        );

    private static string BuildConnectionString(
        string connectionString,
        string databaseName
    )
    {
        var builder = new SqlConnectionStringBuilder(connectionString)
        {
            InitialCatalog = databaseName,
        };
        return builder.ConnectionString;
    }

    private static async Task ExecuteNonQueryAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection)
        {
            CommandTimeout = 60,
        };
        await command.ExecuteNonQueryAsync();
    }

    private static async Task DropDatabaseAsync(
        string masterConnectionString,
        string databaseName
    )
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

    private sealed class LegacyPolicySnapshot
    {
        public Guid Id { get; init; }
        public string PolicyKey { get; init; } = string.Empty;
        public Guid? ReleaseId { get; init; }
        public string? MinimumSupportedVersion { get; init; }
        public int? MinimumSupportedBuildNumber { get; init; }
        public string? ReleaseMessage { get; init; }
        public bool Enabled { get; init; }
        public long PolicyVersion { get; init; }
        public DateTime CreatedAt { get; init; }
        public string? CreatedBy { get; init; }
        public DateTime? UpdatedAt { get; init; }
        public string? UpdatedBy { get; init; }
        public bool IsDeleted { get; init; }
    }
}
