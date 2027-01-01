using BlazorApp.Api.Services.Logging;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class ApplicationLogCleanupSqlServerFactAttribute : FactAttribute
{
    public const string ConnectionEnvironmentVariable = "HB_TEST_SQLSERVER_CONNECTION";

    public ApplicationLogCleanupSqlServerFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(ConnectionEnvironmentVariable)))
        {
            Skip = $"未配置 {ConnectionEnvironmentVariable}，跳过中心日志过期清理的真实 SQL Server 集成测试。";
        }
    }
}

/// <summary>
/// 中心日志过期清理在真实 SQL Server 上的回归。
/// 生产是 SQL Server，清理用的两条语句（按时间有序的分批删除、逐个取下一个级别）和 SQLite 那条分支写法完全不同，
/// SQLite 用例测不到：语法、参数类型、不区分大小写的排序规则下级别怎么归并，都要在真库上跑一遍。
/// 表按生产的列类型（nvarchar）建，并建上清理依赖的索引。每个用例创建 GUID 命名的独立数据库并在结束时删除。
/// 注意：这里只验证行为，不断言执行计划——几十行的小表上数据库怎么走都差不多，断言了也说明不了生产。
/// </summary>
[Trait("Category", "SQL")]
public sealed class ApplicationLogCleanupSqlServerTests
{
    private static readonly DateTime Now = new(2026, 12, 31, 0, 0, 0, DateTimeKind.Utc);

    [ApplicationLogCleanupSqlServerFact]
    public async Task SQLServer_多项目多级别_过期行按各自保留期清掉_未过期行和刚补传的旧日志保留()
    {
        await using var database = await IsolatedDatabase.CreateAsync();
        using var db = database.CreateClient();
        await InsertAsync(db, "HBBBackend", "Error", 3, Now.AddDays(-8), "backend-error-old");
        await InsertAsync(db, "HBBBackend", "Warning", 5, Now.AddDays(-9), "backend-warn-old");
        await InsertAsync(db, "HBBBackend", "Warning", 2, Now.AddDays(-1), "backend-warn-new");
        await InsertAsync(db, "hbpos_win", "Information", 7, Now.AddDays(-10), "win-info-old");
        await InsertAsync(db, "hbpos_win", "Information", 2, Now.AddDays(-6), "win-info-new");
        // 客户端时间很旧、服务端昨天才收到（离线后补传）：不能一入库就清掉。
        await InsertAsync(db, "hbpos_win", "Information", 2, Now.AddDays(-20), "win-info-late", createdAt: Now.AddDays(-1));
        // 30 天保留期：8 天前的留着，31 天前的清掉。
        await InsertAsync(db, "hbpos_ipad", "Information", 2, Now.AddDays(-8), "ipad-keep");
        await InsertAsync(db, "hbpos_ipad", "Information", 4, Now.AddDays(-31), "ipad-old");
        // 没配置的项目不归清理管。
        await InsertAsync(db, "other_project", "Error", 1, Now.AddDays(-400), "other");
        var service = CreateService(
            db,
            Project("HBBBackend", 7),
            Project("hbpos_win", 7),
            Project("hbpos_ipad", 30),
            // 表里一行都没有的项目：不出错、也不发删除语句。
            Project("hbpos_handheld", 30)
        );

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 3));

        Assert.Empty(result.Failures);
        Assert.False(result.HitTimeLimit);
        Assert.Equal(3 + 5 + 7 + 4, result.Deleted);
        var remaining = (await db.Queryable<ApplicationLog>().ToListAsync())
            .GroupBy(x => x.TraceId)
            .ToDictionary(g => g.Key!, g => g.Count());
        Assert.Equal(
            new Dictionary<string, int>
            {
                ["backend-warn-new"] = 2,
                ["win-info-new"] = 2,
                ["win-info-late"] = 2,
                ["ipad-keep"] = 2,
                ["other"] = 1,
            },
            remaining
        );
    }

    [ApplicationLogCleanupSqlServerFact]
    public async Task SQLServer_级别只差大小写_按数据库不区分大小写的规则一并清掉()
    {
        // 生产库排序规则不区分大小写：error / Error / ERROR 在数据库眼里是同一个级别，
        // 列级别时只会列出一个，删除时要把三种写法的行都带上，不能漏。
        await using var database = await IsolatedDatabase.CreateAsync();
        using var db = database.CreateClient();
        await InsertAsync(db, "HbwebExpo", "error", 2, Now.AddDays(-8), "lower");
        await InsertAsync(db, "HbwebExpo", "Error", 2, Now.AddDays(-9), "mixed");
        await InsertAsync(db, "HbwebExpo", "ERROR", 2, Now.AddDays(-10), "upper");
        await InsertAsync(db, "HbwebExpo", "warn", 1, Now.AddDays(-8), "warn");
        await InsertAsync(db, "HbwebExpo", "app.custom-level/1", 1, Now.AddDays(-8), "custom");
        await InsertAsync(db, "HbwebExpo", "Error", 1, Now.AddDays(-1), "fresh");
        var service = CreateService(db, Project("HbwebExpo", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 4));

        Assert.Empty(result.Failures);
        Assert.Equal(8, result.Deleted);
        var remaining = await db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal("fresh", Assert.Single(remaining).TraceId);
    }

    [ApplicationLogCleanupSqlServerFact]
    public async Task SQLServer_每批从最老的开始删_一批不超过批量大小()
    {
        await using var database = await IsolatedDatabase.CreateAsync();
        using var db = database.CreateClient();
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-8), "d8");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-11), "d11");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-9), "d9");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-10), "d10");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-12), "d12");
        var service = CreateService(db, Project("hbpos_win", 7));
        // 时长上限为 0：只跑第一轮，也就是只删一批。
        var oneBatch = Settings(batchSize: 2) with { MaxDuration = TimeSpan.Zero };

        var first = await service.CleanupExpiredLogsAsync(Now, oneBatch);

        Assert.Empty(first.Failures);
        Assert.Equal(2, first.Deleted);
        Assert.Equal(1, first.BatchCount);
        Assert.True(first.HitTimeLimit);
        var remaining = (await db.Queryable<ApplicationLog>().ToListAsync())
            .Select(x => x.TraceId)
            .OrderBy(x => x, StringComparer.Ordinal);
        Assert.Equal(["d10", "d8", "d9"], remaining);

        // 不限时长：剩下的一次清完。
        var second = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));
        Assert.Equal(3, second.Deleted);
        Assert.Equal(0, await db.Queryable<ApplicationLog>().CountAsync());
    }

    [ApplicationLogCleanupSqlServerFact]
    public async Task SQLServer_最前面是删不得的补传日志_后面的批次从上一批删到的时间点接着找()
    {
        // 2027-01-01 生产上的局面：这一段最前面是一批补传的老日志，这次运行里删不得。
        // 删除语句用 OUTPUT 把删掉的行的时间返回来当续点，这个写法只有在真库上才验得到。
        await using var database = await IsolatedDatabase.CreateAsync();
        using var db = database.CreateClient();
        await InsertAsync(db, "hbpos_win", "Information", 3, Now.AddDays(-30), "late", createdAt: Now.AddDays(-1));
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-12), "d12");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-11), "d11");
        // 同一个时间点 3 行、批量 2：跨批时续点要含这个时间点本身。
        await InsertAsync(db, "hbpos_win", "Information", 3, Now.AddDays(-10), "d10");
        // datetime 列的精度是 1/300 秒：续点从库里读出来再传回去，不能因为取整对不上而漏行或重复翻。
        await InsertAsync(db, "hbpos_win", "Information", 2, Now.AddDays(-9).AddMilliseconds(3), "d9");
        await InsertAsync(db, "hbpos_win", "Information", 1, Now.AddDays(-8), "d8");
        var resumePoints = new List<DateTime>();
        db.Aop.OnLogExecuting = (sql, parameters) =>
        {
            if (sql.Contains("DELETE FROM [expired]", StringComparison.Ordinal))
                resumePoints.Add((DateTime)parameters.Single(p => p.ParameterName == "@resumeFrom").Value);
        };
        var service = CreateService(db, Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Empty(result.Failures);
        Assert.Equal(8, result.Deleted);
        Assert.Equal(5, result.BatchCount);
        // 第一批没有续点；之后每一批都从上一批删到的时间点开始，不再回到最老的那 3 行。
        Assert.Equal(new DateTime(1753, 1, 1), resumePoints[0]);
        Assert.Equal(Now.AddDays(-11), resumePoints[1]);
        Assert.Equal(Now.AddDays(-10), resumePoints[2]);
        Assert.All(resumePoints.Skip(1), x => Assert.True(x >= Now.AddDays(-11)));
        Assert.Equal(resumePoints.OrderBy(x => x), resumePoints);
        var remaining = await db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(3, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("late", x.TraceId));

        // 七天后补传的日志也到期了：新的一次运行从头找，把它们清掉。
        var next = await service.CleanupExpiredLogsAsync(Now.AddDays(7), Settings(batchSize: 2));
        Assert.Empty(next.Failures);
        Assert.Equal(3, next.Deleted);
        Assert.Equal(0, await db.Queryable<ApplicationLog>().CountAsync());
    }

    private static ApplicationLogService CreateService(SqlSugarClient db, params ApplicationLoggingProjectOptions[] projects) =>
        new(
            db,
            Options.Create(new ApplicationLoggingOptions { Projects = projects.ToList() }),
            NullLogger<ApplicationLogService>.Instance
        );

    private static ApplicationLoggingProjectOptions Project(string code, int retentionDays) =>
        new()
        {
            ProjectCode = code,
            RetentionDays = retentionDays,
            Enabled = true,
        };

    private static ApplicationLogCleanupSettings Settings(int batchSize) =>
        new() { BatchSize = batchSize, BatchPause = TimeSpan.Zero };

    /// <summary>插入 <paramref name="count"/> 条日志；createdAt 缺省等于 timestampUtc。</summary>
    private static async Task InsertAsync(
        SqlSugarClient db,
        string projectCode,
        string level,
        int count,
        DateTime timestampUtc,
        string traceId,
        DateTime? createdAt = null
    )
    {
        var rows = Enumerable
            .Range(0, count)
            .Select(_ => new ApplicationLog
            {
                Id = Guid.NewGuid(),
                TimestampUtc = timestampUtc,
                ProjectCode = projectCode,
                Environment = "Production",
                SourceType = "test",
                Level = level,
                Message = "m",
                TraceId = traceId,
                CreatedAt = createdAt ?? timestampUtc,
                UpdatedAt = createdAt ?? timestampUtc,
            })
            .ToList();
        await db.Insertable(rows).ExecuteCommandAsync();
    }

    private sealed class IsolatedDatabase : IAsyncDisposable
    {
        private readonly string _serverConnectionString;
        private readonly string _databaseName;
        private readonly string _connectionString;

        private IsolatedDatabase(string serverConnectionString, string databaseName, string connectionString)
        {
            _serverConnectionString = serverConnectionString;
            _databaseName = databaseName;
            _connectionString = connectionString;
        }

        public static async Task<IsolatedDatabase> CreateAsync()
        {
            var server = Environment.GetEnvironmentVariable(
                ApplicationLogCleanupSqlServerFactAttribute.ConnectionEnvironmentVariable
            )!;
            var name = $"hb_applog_cleanup_{Guid.NewGuid():N}";
            // 与生产库一致的排序规则：不区分大小写。
            await ExecuteOnAsync(server, $"CREATE DATABASE [{name}] COLLATE Chinese_PRC_90_CI_AS;");
            var database = new IsolatedDatabase(
                server,
                name,
                new SqlConnectionStringBuilder(server) { InitialCatalog = name }.ConnectionString
            );
            using (var db = database.CreateClient())
            {
                db.CodeFirst.InitTables(typeof(ApplicationLog));
            }

            // 清理依赖的两个索引，建法与 SqlSugarContext 里生产用的语句一致。
            await ExecuteOnAsync(
                database._connectionString,
                "CREATE INDEX IX_ApplicationLog_TimestampUtc ON [ApplicationLog](TimestampUtc);"
                    + "CREATE INDEX IX_ApplicationLog_Project_Level_Time ON [ApplicationLog](ProjectCode, Level, TimestampUtc);"
            );
            return database;
        }

        public SqlSugarClient CreateClient() =>
            new(
                new ConnectionConfig
                {
                    ConnectionString = _connectionString,
                    DbType = DbType.SqlServer,
                    IsAutoCloseConnection = true,
                    InitKeyType = InitKeyType.Attribute,
                    // 生产库的字符串列是 nvarchar，这里保持一致，参数才不会和列类型错位。
                    MoreSettings = new ConnMoreSettings { SqlServerCodeFirstNvarchar = true },
                }
            );

        public async ValueTask DisposeAsync()
        {
            SqlConnection.ClearAllPools();
            await ExecuteOnAsync(
                _serverConnectionString,
                $"ALTER DATABASE [{_databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{_databaseName}];"
            );
        }

        private static async Task ExecuteOnAsync(string connectionString, string sql)
        {
            await using var connection = new SqlConnection(connectionString);
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = sql;
            await command.ExecuteNonQueryAsync();
        }
    }
}
