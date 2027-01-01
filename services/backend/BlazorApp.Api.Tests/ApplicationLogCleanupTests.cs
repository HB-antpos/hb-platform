using BlazorApp.Api.Services.Logging;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 中心日志过期清理：分批删除（ApplicationLogService）与调度（ApplicationLogCleanupService）。
/// 背景：2026-12-02 生产 ApplicationLog 表写满磁盘，原因是清理任务先睡 24 小时、重启即重置，
/// 且单条 DELETE 按无索引的 CreatedAt 全表扫描 + 单大事务，超时后要再等 24 小时。
/// 2026-12-27 起清理又每小时都超时：删除语句只给项目和时间，数据库沿用按最大项目编出的执行计划，
/// 小项目要翻完所有项目的过期行；且任何一批失败整轮就结束。现在按「项目 + 级别」清理，失败互不连累。
/// </summary>
public class ApplicationLogCleanupTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 2, 0, 0, 0, DateTimeKind.Utc);

    private readonly string _dbPath;
    private readonly ISqlSugarClient _db;

    // 调度用例专用的轮询客户端：与 _db 指向同一个 SQLite 文件但各自持有独立连接。
    // 一个 SqlSugar 客户端实例不是线程安全的，后台清理任务（经 BuildProvider 共用 _db）
    // 与测试主线程若共用 _db 轮询，会出现「一边读结果集、另一边关连接」的
    // "No data exists for the row/column" / "reader is closed" 间歇失败。
    // 文件库允许多连接，读写冲突由驱动默认的 busy timeout 处理。
    private readonly ISqlSugarClient _pollDb;

    public ApplicationLogCleanupTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"application-log-cleanup-{Guid.NewGuid():N}.db");
        _db = CreateClient(_dbPath);
        _pollDb = CreateClient(_dbPath);
        // 测试用 SQLite 不支持实体上的 nvarchar(max)，不能用 CodeFirst 建表，沿用手写建表语句。
        _db.Ado.ExecuteCommand(
            """
            CREATE TABLE ApplicationLog (
                Id TEXT PRIMARY KEY,
                TimestampUtc TEXT NOT NULL,
                ProjectCode TEXT NOT NULL,
                ProjectName TEXT NULL,
                Environment TEXT NOT NULL,
                SourceType TEXT NOT NULL,
                ServiceName TEXT NULL,
                InstanceId TEXT NULL,
                ClientEventId TEXT NULL,
                StoreCode TEXT NULL,
                DeviceCode TEXT NULL,
                AppVersion TEXT NULL,
                Level TEXT NOT NULL,
                Category TEXT NULL,
                EventId TEXT NULL,
                Message TEXT NOT NULL,
                ExceptionType TEXT NULL,
                ExceptionMessage TEXT NULL,
                StackTrace TEXT NULL,
                RequestPath TEXT NULL,
                RequestMethod TEXT NULL,
                StatusCode INTEGER NULL,
                TraceId TEXT NULL,
                UserId TEXT NULL,
                UserName TEXT NULL,
                ClientIp TEXT NULL,
                PropertiesJson TEXT NULL,
                CreatedAt TEXT NOT NULL,
                CreatedBy TEXT NULL,
                UpdatedAt TEXT NULL,
                UpdatedBy TEXT NULL,
                IsDeleted INTEGER NOT NULL DEFAULT 0
            )
            """
        );
    }

    private static ISqlSugarClient CreateClient(string dbPath) =>
        new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = $"DataSource={dbPath}",
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            }
        );

    public void Dispose()
    {
        _pollDb.Dispose();
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ───────────────────────── 分批删除 ─────────────────────────

    [Fact]
    public async Task 跨批次删除_过期行分多批删完且未过期行保留()
    {
        await InsertAsync("hbpos_win", 10, Now.AddDays(-8));
        await InsertAsync("hbpos_win", 2, Now.AddDays(-1));
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 3));

        Assert.Equal(10, result.Deleted);
        // 3 + 3 + 3 + 1：最后一批不满，说明已清完。
        Assert.Equal(4, result.BatchCount);
        Assert.False(result.HitTimeLimit);
        Assert.Equal(2, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 过期行数恰为批量整数倍_多跑一个空批后正常结束()
    {
        await InsertAsync("hbpos_win", 6, Now.AddDays(-8));
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 3));

        Assert.Equal(6, result.Deleted);
        Assert.Equal(3, result.BatchCount);
        Assert.False(result.HitTimeLimit);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 截止时间边界_恰好等于截止保留_更早一刻删除()
    {
        var cutoff = Now.AddDays(-7);
        await InsertAsync("hbpos_win", 1, cutoff, traceId: "boundary");
        await InsertAsync("hbpos_win", 1, cutoff.AddTicks(-1), traceId: "expired");
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(1, result.Deleted);
        var remaining = Assert.Single(await _db.Queryable<ApplicationLog>().ToListAsync());
        Assert.Equal("boundary", remaining.TraceId);
    }

    [Fact]
    public async Task 客户端时间很旧但服务端刚接收_不删除()
    {
        // 离线补传：TimestampUtc 是客户端发生时间（很旧），CreatedAt 是服务端接收时间（很新）。
        await InsertAsync("hbpos_win", 3, Now.AddDays(-60), createdAt: Now.AddDays(-1));
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(0, result.Deleted);
        Assert.Equal(3, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 多项目_各按自己的保留期清理且互不影响()
    {
        await InsertAsync("hbpos_win", 5, Now.AddDays(-8), traceId: "win-old");
        await InsertAsync("hbpos_win", 2, Now.AddDays(-6), traceId: "win-new");
        await InsertAsync("hbpos_ipad", 4, Now.AddDays(-8), traceId: "ipad-kept"); // 30 天保留，不过期
        await InsertAsync("hbpos_ipad", 3, Now.AddDays(-31), traceId: "ipad-old");
        await InsertAsync("other_project", 3, Now.AddDays(-90), traceId: "other"); // 未配置的项目不碰
        var service = CreateService(Project("hbpos_win", 7), Project("hbpos_ipad", 30));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Equal(8, result.Deleted);
        var remaining = (await _db.Queryable<ApplicationLog>().ToListAsync())
            .GroupBy(x => x.TraceId)
            .ToDictionary(g => g.Key!, g => g.Count());
        Assert.Equal(
            new Dictionary<string, int> { ["win-new"] = 2, ["ipad-kept"] = 4, ["other"] = 3 },
            remaining
        );
    }

    [Fact]
    public async Task 项目未配置保留期_使用默认保留期()
    {
        await InsertAsync("HBBBackend", 2, Now.AddDays(-8), traceId: "old");
        await InsertAsync("HBBBackend", 2, Now.AddDays(-6), traceId: "new");
        var options = new ApplicationLoggingOptions
        {
            DefaultRetentionDays = 7,
            Projects = [new() { ProjectCode = "HBBBackend", Enabled = true, RetentionDays = null }],
        };

        var result = await CreateService(options).CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(2, result.Deleted);
        Assert.All(await _db.Queryable<ApplicationLog>().ToListAsync(), x => Assert.Equal("new", x.TraceId));
    }

    [Fact]
    public async Task 禁用项目照常清理_空白项目码安全跳过()
    {
        await InsertAsync("hbpos_win", 2, Now.AddDays(-31), traceId: "disabled-old");
        await InsertAsync("", 2, Now.AddDays(-400), traceId: "blank-project");
        var options = new ApplicationLoggingOptions
        {
            Projects =
            [
                new() { ProjectCode = "hbpos_win", Enabled = false, RetentionDays = 30 },
                new() { ProjectCode = "   ", Enabled = true, RetentionDays = 1 },
            ],
        };

        var result = await CreateService(options).CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(2, result.Deleted);
        var remaining = Assert.Single(
            (await _db.Queryable<ApplicationLog>().ToListAsync()).GroupBy(x => x.TraceId)
        );
        Assert.Equal("blank-project", remaining.Key);
    }

    [Fact]
    public async Task 总时长上限_超时即停_下次运行继续清完()
    {
        await InsertAsync("hbpos_win", 10, Now.AddDays(-8));
        var service = CreateService(Project("hbpos_win", 7));
        // 批间停顿 ≥ 时长上限：第一批删完、停顿后必然超时，结果与机器快慢无关。
        var limited = Settings(batchSize: 2, pause: TimeSpan.FromMilliseconds(200), max: TimeSpan.FromMilliseconds(30));

        var first = await service.CleanupExpiredLogsAsync(Now, limited);

        Assert.True(first.HitTimeLimit);
        Assert.Equal(2, first.Deleted);
        Assert.Equal(1, first.BatchCount);
        Assert.Equal(8, await _db.Queryable<ApplicationLog>().CountAsync());

        // 下一次运行不受上限影响，把剩余的清完。
        var second = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));
        Assert.False(second.HitTimeLimit);
        Assert.Equal(8, second.Deleted);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 总时长上限_多项目轮流各删一批_小项目不会被大项目饿死()
    {
        await InsertAsync("hbpos_win", 10, Now.AddDays(-8), traceId: "win");
        await InsertAsync("hbpos_ipad", 1, Now.AddDays(-31), traceId: "ipad");
        var service = CreateService(Project("hbpos_win", 7), Project("hbpos_ipad", 30));
        var limited = Settings(batchSize: 2, pause: TimeSpan.FromMilliseconds(200), max: TimeSpan.FromMilliseconds(30));

        var result = await service.CleanupExpiredLogsAsync(Now, limited);

        Assert.True(result.HitTimeLimit);
        // win 先删一批（2 行），随后轮到 ipad 把自己清完（1 行），轮次结束才检查时长上限。
        Assert.Equal(3, result.Deleted);
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(8, remaining.Count);
        Assert.DoesNotContain(remaining, x => x.TraceId == "ipad");
    }

    [Fact]
    public async Task 批量超过安全上限_被限制在4000以内()
    {
        Assert.Equal(4000, new ApplicationLogCleanupSettings { BatchSize = 100000 }.EffectiveBatchSize);
        Assert.Equal(1, new ApplicationLogCleanupSettings { BatchSize = 0 }.EffectiveBatchSize);
        Assert.Equal(4000, new ApplicationLogCleanupSettings().EffectiveBatchSize);
        Assert.Equal(TimeSpan.FromMinutes(10), new ApplicationLogCleanupSettings().MaxDuration);
        await Task.CompletedTask;
    }

    [Fact]
    public async Task 取消令牌已取消_抛出取消异常且不删除()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8));
        var service = CreateService(Project("hbpos_win", 7));
        using var cts = new CancellationTokenSource();
        cts.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10), cts.Token)
        );

        Assert.Equal(3, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public void SqlServer方言_删除语句带项目级别时间条件并按时间排序_与索引完全对齐()
    {
        // 生产是 SQL Server，本机 SQLite 走的是另一条分支，这里单独锁住 SQL Server 语句的形状。
        var sql = ApplicationLogService.BuildDeleteExpiredBatchSql(isSqlServer: true);

        Assert.Equal(
            "WITH [expired] AS ("
                + "SELECT TOP (@batchSize) [Id], [TimestampUtc] FROM [dbo].[ApplicationLog] WITH (ROWLOCK) "
                // 项目、级别等值 + 时间范围，三者缺一就没法在 (ProjectCode, Level, TimestampUtc) 索引上直接定位。
                + "WHERE [ProjectCode] = @projectCode AND [Level] = @level "
                // 时间下界 = 同一次运行里上一批删到的时间点：后面的批次不用再把前面删不得的行翻一遍。
                + "AND [TimestampUtc] >= @resumeFrom AND [TimestampUtc] < @cutoff AND [CreatedAt] < @cutoff "
                // 按时间排序 = 顺着索引从最老的开始取；去掉它，数据库就可以改成扫整张表凑够行数。
                + "ORDER BY [TimestampUtc]) "
                // 把删掉的行的时间返回来，调用方用其中最晚的一个当下一批的下界。
                + "DELETE FROM [expired] OUTPUT deleted.[TimestampUtc]",
            sql
        );
    }

    [Fact]
    public void SqlServer方言_列级别语句每次只取下一个级别_不做去重扫描()
    {
        var first = ApplicationLogService.BuildNextLevelSql(isSqlServer: true, hasLowerBound: false);
        var next = ApplicationLogService.BuildNextLevelSql(isSqlServer: true, hasLowerBound: true);

        Assert.Equal(
            "SELECT TOP (1) [Level] FROM [dbo].[ApplicationLog] WHERE [ProjectCode] = @projectCode ORDER BY [Level]",
            first
        );
        Assert.Equal(
            "SELECT TOP (1) [Level] FROM [dbo].[ApplicationLog] WHERE [ProjectCode] = @projectCode"
                + " AND [Level] > @afterLevel ORDER BY [Level]",
            next
        );
        // DISTINCT / GROUP BY 会把这个项目的整段索引扫一遍。
        Assert.DoesNotContain("DISTINCT", first + next, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("GROUP BY", first + next, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task SqlServer连不上_不抛异常_每个项目各报告一次失败()
    {
        // 连接字符串指向不可达地址：每个项目的第一条语句（列级别）都会失败。
        using var sqlServerDb = new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = "Server=127.0.0.1,1;Database=x;User Id=u;Password=p;Connect Timeout=1;Encrypt=false",
                DbType = DbType.SqlServer,
                IsAutoCloseConnection = true,
            }
        );
        var captured = new List<string>();
        sqlServerDb.Aop.OnLogExecuting = (sql, _) => captured.Add(sql);
        var service = new ApplicationLogService(
            sqlServerDb,
            Options.Create(
                new ApplicationLoggingOptions { Projects = [Project("HBBBackend", 7), Project("hbpos_win", 7)] }
            ),
            NullLogger<ApplicationLogService>.Instance
        );

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 4000));

        Assert.Equal(0, result.Deleted);
        Assert.Equal(0, result.BatchCount);
        Assert.Equal(["HBBBackend", "hbpos_win"], result.Failures.Select(x => x.ProjectCode));
        Assert.All(result.Failures, x => Assert.Null(x.Level));
        // 列不出级别就不会去发删除语句。
        Assert.Equal(2, captured.Count);
        Assert.All(captured, sql => Assert.StartsWith("SELECT TOP (1) [Level]", sql, StringComparison.Ordinal));
    }

    // ───────────────────────── 按级别清理与失败隔离 ─────────────────────────

    [Fact]
    public async Task 同一项目多个级别_各级别的过期行都清掉_未过期行保留()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8), traceId: "info-old", level: "Information");
        await InsertAsync("hbpos_win", 2, Now.AddDays(-8), traceId: "warn-old", level: "Warning");
        await InsertAsync("hbpos_win", 4, Now.AddDays(-8), traceId: "error-old", level: "Error");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-1), traceId: "info-new", level: "Information");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-1), traceId: "error-new", level: "Error");
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Equal(9, result.Deleted);
        Assert.Empty(result.Failures);
        // 三个级别轮流各删一批：Error 2 + 2 + 0，Information 2 + 1，Warning 2 + 0。
        Assert.Equal(7, result.BatchCount);
        var remaining = (await _db.Queryable<ApplicationLog>().ToListAsync())
            .Select(x => x.TraceId)
            .OrderBy(x => x, StringComparer.Ordinal);
        Assert.Equal(["error-new", "info-new"], remaining);
    }

    [Fact]
    public async Task 客户端自定义的级别_不在标准清单里也照样清理()
    {
        // 外部客户端上报的级别只做格式校验，可能是任意合法标识符；清理不能只认固定的几种。
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), level: "warn");
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), level: "Fatal");
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), level: "app.custom-level/1");
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), level: "0");
        var service = CreateService(Project("HbwebExpo", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(4, result.Deleted);
        Assert.Empty(result.Failures);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 项目没有任何日志_不执行删除语句()
    {
        await InsertAsync("hbpos_win", 1, Now.AddDays(-1));
        var executed = new List<string>();
        _db.Aop.OnLogExecuting = (sql, _) => executed.Add(sql);
        var service = CreateService(Project("hbpos_handheld", 30));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(0, result.Deleted);
        Assert.Equal(0, result.BatchCount);
        Assert.Empty(result.Failures);
        Assert.NotEmpty(executed);
        Assert.DoesNotContain(executed, IsDelete);
    }

    [Fact]
    public async Task 某个项目的删除失败_其他项目照常清理_结果里写明失败项()
    {
        // 复现 2026-12-27 的局面：排在第一的小项目一失败，以前整轮就结束，后面的大项目一行都不删。
        await InsertAsync("HBBBackend", 2, Now.AddDays(-8), traceId: "backend", level: "Warning");
        await InsertAsync("hbpos_win", 5, Now.AddDays(-8), traceId: "win", level: "Information");
        await InsertAsync("hbpos_api", 3, Now.AddDays(-8), traceId: "api", level: "Error");
        FailStatements((sql, parameters) => IsDelete(sql) && HasParameter(parameters, "@projectCode", "HBBBackend"));
        var service = CreateService(Project("HBBBackend", 7), Project("hbpos_win", 7), Project("hbpos_api", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Equal(8, result.Deleted);
        var failure = Assert.Single(result.Failures);
        Assert.Equal("HBBBackend", failure.ProjectCode);
        Assert.Equal("Warning", failure.Level);
        Assert.IsType<TimeoutException>(failure.Exception);
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(2, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("backend", x.TraceId));
    }

    [Fact]
    public async Task 同一项目某个级别失败_该项目其他级别照常清理()
    {
        await InsertAsync("hbpos_win", 2, Now.AddDays(-8), traceId: "info", level: "Information");
        await InsertAsync("hbpos_win", 2, Now.AddDays(-8), traceId: "warn", level: "Warning");
        FailStatements((sql, parameters) => IsDelete(sql) && HasParameter(parameters, "@level", "Information"));
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(2, result.Deleted);
        var failure = Assert.Single(result.Failures);
        Assert.Equal(("hbpos_win", "Information"), (failure.ProjectCode, failure.Level));
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(2, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("info", x.TraceId));
    }

    [Fact]
    public async Task 列不出级别的项目_整个项目本次跳过_其他项目照常清理()
    {
        await InsertAsync("HBBBackend", 2, Now.AddDays(-8), traceId: "backend");
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8), traceId: "win");
        FailStatements((sql, parameters) => !IsDelete(sql) && HasParameter(parameters, "@projectCode", "HBBBackend"));
        var service = CreateService(Project("HBBBackend", 7), Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(3, result.Deleted);
        var failure = Assert.Single(result.Failures);
        Assert.Equal("HBBBackend", failure.ProjectCode);
        Assert.Null(failure.Level);
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(2, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("backend", x.TraceId));
    }

    [Fact]
    public async Task 排在前面的条目全部失败_后面的大项目照样清理()
    {
        // 生产上小项目排在前面、体量最大的 hbpos_win 排第四。前面不管失败多少个，都不能让它这一次轮空。
        await InsertAsync("HBBBackend", 1, Now.AddDays(-8), traceId: "small", level: "Error");
        await InsertAsync("HBBBackend", 1, Now.AddDays(-8), traceId: "small", level: "Warning");
        await InsertAsync("hbweb_rv", 1, Now.AddDays(-8), traceId: "small", level: "Error");
        await InsertAsync("hbweb_rv", 1, Now.AddDays(-8), traceId: "small", level: "Warning");
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), traceId: "small", level: "Information");
        await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), traceId: "small", level: "Warning");
        await InsertAsync("hbpos_win", 5, Now.AddDays(-8), traceId: "big", level: "Information");
        FailStatements((sql, parameters) => IsDelete(sql) && !HasParameter(parameters, "@projectCode", "hbpos_win"));
        var service = CreateService(
            Project("HBBBackend", 7),
            Project("hbweb_rv", 7),
            Project("HbwebExpo", 7),
            Project("hbpos_win", 7)
        );

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Equal(5, result.Deleted);
        Assert.Equal(6, result.Failures.Count);
        Assert.DoesNotContain(result.Failures, x => x.ProjectCode == "hbpos_win");
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(6, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("small", x.TraceId));
    }

    [Fact]
    public async Task 每批从最老的开始删()
    {
        await InsertAsync("hbpos_win", 1, Now.AddDays(-8), traceId: "d8");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-10), traceId: "d10");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-9), traceId: "d9");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-11), traceId: "d11");
        var service = CreateService(Project("hbpos_win", 7));
        // 时长上限为 0：只跑第一轮，也就是只删一批。
        var oneBatch = Settings(batchSize: 2, max: TimeSpan.Zero);

        var result = await service.CleanupExpiredLogsAsync(Now, oneBatch);

        Assert.Equal(2, result.Deleted);
        Assert.True(result.HitTimeLimit);
        var remaining = (await _db.Queryable<ApplicationLog>().ToListAsync())
            .Select(x => x.TraceId)
            .OrderBy(x => x, StringComparer.Ordinal);
        Assert.Equal(["d8", "d9"], remaining);
    }

    [Fact]
    public async Task 同一次运行里_后面的批次从上一批删到的时间点接着找_不再从最老的一行翻起()
    {
        // 复现 2027-01-01 生产上的局面：这一段最前面是一批补传的老日志（客户端时间很旧、服务端刚收到），
        // 这次运行里删不得；以前每一批都要先把它们翻一遍才碰到第一条能删的。
        await InsertAsync("hbpos_win", 3, Now.AddDays(-30), createdAt: Now.AddDays(-1), traceId: "late");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-12), traceId: "d12");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-11), traceId: "d11");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-10), traceId: "d10");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-9), traceId: "d9");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-8), traceId: "d8");
        var resumePoints = CaptureDeleteResumePoints();
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Empty(result.Failures);
        Assert.Equal(5, result.Deleted);
        Assert.Equal(3, result.BatchCount);
        // 第一批没有续点（用数据库能表示的最早时间当下界，等于不设）；
        // 第二批从第一批删到的 11 天前接着找，第三批从 9 天前接着找。
        Assert.Equal(
            [new DateTime(1753, 1, 1), Now.AddDays(-11), Now.AddDays(-9)],
            resumePoints
        );
        var remaining = await _db.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(3, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("late", x.TraceId));
    }

    [Fact]
    public async Task 同一个时间点的行跨两批_续点含这个时间点本身_不会漏删()
    {
        // 5 行时间完全相同、批量 2：第一批只删得掉其中 2 行，剩下 3 行的时间正好等于续点。
        await InsertAsync("hbpos_win", 5, Now.AddDays(-9), traceId: "same");
        await InsertAsync("hbpos_win", 1, Now.AddDays(-8), traceId: "d8");
        var service = CreateService(Project("hbpos_win", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Empty(result.Failures);
        Assert.Equal(6, result.Deleted);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 续点不跨运行_上次删不得的补传日志到期后_下一次运行照样清掉()
    {
        // 补传的老日志排在最前面：第一次运行时服务端收到还不满 7 天，删不得；一天后到期。
        await InsertAsync("hbpos_win", 3, Now.AddDays(-30), createdAt: Now.AddDays(-6.5), traceId: "late");
        await InsertAsync("hbpos_win", 4, Now.AddDays(-9), traceId: "d9");
        var service = CreateService(Project("hbpos_win", 7));

        var first = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Equal(4, first.Deleted);
        Assert.Equal(3, await _db.Queryable<ApplicationLog>().CountAsync());

        // 下一次运行截止时间往后移了一天：续点必须从头算起，否则这 3 行永远轮不到。
        var resumePoints = CaptureDeleteResumePoints();
        var second = await service.CleanupExpiredLogsAsync(Now.AddDays(1), Settings(batchSize: 2));

        Assert.Equal(3, second.Deleted);
        Assert.Equal(new DateTime(1753, 1, 1), resumePoints[0]);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 多个条目轮流删_各自记各自的续点_互不串用()
    {
        await InsertAsync("hbpos_win", 4, Now.AddDays(-20), traceId: "win", level: "Information");
        await InsertAsync("hbpos_win", 4, Now.AddDays(-9), traceId: "win", level: "Information");
        // 这个级别的过期行比上面那个级别的续点还要老：串用了续点就会被跳过。
        await InsertAsync("hbpos_win", 4, Now.AddDays(-25), traceId: "warn", level: "Warning");
        await InsertAsync("hbpos_api", 4, Now.AddDays(-25), traceId: "api", level: "Error");
        var service = CreateService(Project("hbpos_win", 7), Project("hbpos_api", 7));

        var result = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 2));

        Assert.Empty(result.Failures);
        Assert.Equal(16, result.Deleted);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 级别种类超过上限_只清理排在前面的并记警告_下次运行接着清()
    {
        var total = ApplicationLogService.MaxLevelsPerProject + 2;
        for (var i = 0; i < total; i++)
            await InsertAsync("HbwebExpo", 1, Now.AddDays(-8), traceId: $"lv-{i:000}", level: $"L{i:000}");
        var logger = new CapturingLogger<ApplicationLogService>();
        var service = CreateService(new ApplicationLoggingOptions { Projects = [Project("HbwebExpo", 7)] }, logger);

        var first = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));

        Assert.Equal(ApplicationLogService.MaxLevelsPerProject, first.Deleted);
        Assert.Empty(first.Failures);
        var warning = Assert.Single(logger.Entries, e => e.Level == LogLevel.Warning);
        Assert.Contains("HbwebExpo", warning.Message);
        var remaining = (await _db.Queryable<ApplicationLog>().ToListAsync())
            .Select(x => x.TraceId)
            .OrderBy(x => x, StringComparer.Ordinal);
        Assert.Equal([$"lv-{total - 2:000}", $"lv-{total - 1:000}"], remaining);

        // 前面的级别清空后不再占名额，剩下的两种下一次运行就轮到了。
        var second = await service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10));
        Assert.Equal(2, second.Deleted);
        Assert.Equal(0, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 运行中途停机_抛出取消异常_不当成清理失败吞掉()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8));
        var service = CreateService(Project("hbpos_win", 7));
        using var cts = new CancellationTokenSource();
        // 第一批删除发出去的同时触发停机：这一批照常做完，之后不再继续。
        _db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (IsDelete(sql))
                cts.Cancel();
        };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 1), cts.Token)
        );

        Assert.Equal(2, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 语句因停机被取消_原样抛出取消异常()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8));
        var service = CreateService(Project("hbpos_win", 7));
        using var cts = new CancellationTokenSource();
        _db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (!IsDelete(sql))
                return;
            cts.Cancel();
            throw new OperationCanceledException(cts.Token);
        };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 10), cts.Token)
        );

        Assert.Equal(3, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    [Fact]
    public async Task 简化重载_有条目失败时抛异常_不把部分失败当成功()
    {
        await InsertAsync("hbpos_win", 2, Now.AddDays(-8));
        FailStatements((sql, _) => IsDelete(sql));
        var service = CreateService(Project("hbpos_win", 7));

        var error = await Assert.ThrowsAsync<AggregateException>(() => service.CleanupExpiredLogsAsync(Now));

        Assert.IsType<TimeoutException>(Assert.Single(error.InnerExceptions));
        Assert.Equal(2, await _db.Queryable<ApplicationLog>().CountAsync());
    }

    // ───────────────────────── 调度 ─────────────────────────

    [Fact]
    public void 调度默认值_启动延迟5分钟_间隔1小时()
    {
        Assert.Equal(TimeSpan.FromMinutes(5), ApplicationLogCleanupService.DefaultInitialDelay);
        Assert.Equal(TimeSpan.FromHours(1), ApplicationLogCleanupService.DefaultInterval);
    }

    [Fact]
    public async Task 调度_启动延迟未到不执行清理()
    {
        var factory = new CountingScopeFactory(BuildProvider(Project("hbpos_win", 7)));
        var worker = new ApplicationLogCleanupService(
            factory,
            NullLogger<ApplicationLogCleanupService>.Instance,
            initialDelay: TimeSpan.FromHours(1),
            interval: TimeSpan.FromHours(1),
            new ApplicationLogCleanupSettings()
        );

        await worker.StartAsync(CancellationToken.None);
        await Task.Delay(300); // 反向等待：被测行为自身的时间参数，不用 DefaultTimeout。
        await worker.StopAsync(CancellationToken.None);

        Assert.Equal(0, factory.CreateCount);
    }

    [Fact]
    public async Task 调度_启动延迟后立即清理一次_不必等到下一个间隔()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8));
        var logger = new CapturingLogger<ApplicationLogCleanupService>();
        var worker = new ApplicationLogCleanupService(
            new CountingScopeFactory(BuildProvider(Project("hbpos_win", 7))),
            logger,
            initialDelay: TimeSpan.FromMilliseconds(20),
            interval: TimeSpan.FromHours(1), // 若仍是「先睡一个周期」，这里永远等不到清理
            new ApplicationLogCleanupSettings()
        );

        await worker.StartAsync(CancellationToken.None);
        await WaitUntilAsync(async () => await _pollDb.Queryable<ApplicationLog>().CountAsync() == 0);
        await worker.StopAsync(CancellationToken.None);

        // 每次运行都要记录删除行数与耗时。
        var line = Assert.Single(logger.Entries, e => e.Level == LogLevel.Information);
        Assert.Contains("删除 3 条", line.Message);
        Assert.Contains("耗时", line.Message);
    }

    [Fact]
    public async Task 调度_单次异常只记录并继续_下个周期仍然清理()
    {
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8));
        var logger = new CapturingLogger<ApplicationLogCleanupService>();
        var factory = new CountingScopeFactory(BuildProvider(Project("hbpos_win", 7)), failFirst: 2);
        var worker = new ApplicationLogCleanupService(
            factory,
            logger,
            initialDelay: TimeSpan.FromMilliseconds(10),
            interval: TimeSpan.FromMilliseconds(20),
            new ApplicationLogCleanupSettings()
        );

        await worker.StartAsync(CancellationToken.None);
        await WaitUntilAsync(async () => await _pollDb.Queryable<ApplicationLog>().CountAsync() == 0);
        await worker.StopAsync(CancellationToken.None);

        // 前两次抛异常，第三次才成功：循环没有因异常退出。
        Assert.True(factory.CreateCount >= 3);
        Assert.Equal(2, logger.Entries.Count(e => e.Level == LogLevel.Warning));
        Assert.All(
            logger.Entries.Where(e => e.Level == LogLevel.Warning),
            e => Assert.IsType<InvalidOperationException>(e.Exception)
        );
    }

    [Fact]
    public async Task 调度_部分失败_记警告写明失败的项目和级别_其余照常清理()
    {
        await InsertAsync("HBBBackend", 2, Now.AddDays(-8), traceId: "backend", level: "Warning");
        await InsertAsync("hbpos_win", 3, Now.AddDays(-8), traceId: "win");
        FailStatements((sql, parameters) => IsDelete(sql) && HasParameter(parameters, "@projectCode", "HBBBackend"));
        var logger = new CapturingLogger<ApplicationLogCleanupService>();
        var worker = new ApplicationLogCleanupService(
            new CountingScopeFactory(BuildProvider(Project("HBBBackend", 7), Project("hbpos_win", 7))),
            logger,
            initialDelay: TimeSpan.FromMilliseconds(20),
            interval: TimeSpan.FromHours(1),
            new ApplicationLogCleanupSettings()
        );

        await worker.StartAsync(CancellationToken.None);
        await WaitUntilAsync(() => Task.FromResult(logger.Entries.Any(e => e.Level == LogLevel.Warning)));
        await worker.StopAsync(CancellationToken.None);

        // 一条警告里写清：几项失败、是哪个项目的哪个级别、其余删了多少。
        var warning = Assert.Single(logger.Entries, e => e.Level == LogLevel.Warning);
        Assert.Contains("1 项失败", warning.Message);
        Assert.Contains("HBBBackend/Warning", warning.Message);
        Assert.Contains("删除 3 条", warning.Message);
        Assert.IsType<TimeoutException>(warning.Exception);
        Assert.DoesNotContain(logger.Entries, e => e.Level == LogLevel.Information);
        var remaining = await _pollDb.Queryable<ApplicationLog>().ToListAsync();
        Assert.Equal(2, remaining.Count);
        Assert.All(remaining, x => Assert.Equal("backend", x.TraceId));
    }

    // ───────────────────────── 配置 ─────────────────────────

    [Fact]
    public void 生产Compose与示例配置_WPF收银保留期为7天()
    {
        var composePath = Path.GetFullPath(
            Path.Combine(AppContext.BaseDirectory, "../../../../docker-compose.yml"));
        var compose = File.ReadAllText(composePath);

        Assert.Contains("ApplicationLogging__Projects__3__ProjectCode=hbpos_win", compose, StringComparison.Ordinal);
        Assert.Contains("ApplicationLogging__Projects__3__RetentionDays=7", compose, StringComparison.Ordinal);
        Assert.DoesNotContain("ApplicationLogging__Projects__3__RetentionDays=30", compose, StringComparison.Ordinal);
    }

    // ───────────────────────── 辅助 ─────────────────────────

    private static ApplicationLogCleanupSettings Settings(
        int batchSize,
        TimeSpan? pause = null,
        TimeSpan? max = null
    ) =>
        new()
        {
            BatchSize = batchSize,
            BatchPause = pause ?? TimeSpan.Zero,
            MaxDuration = max ?? TimeSpan.FromMinutes(10),
        };

    private static ApplicationLoggingProjectOptions Project(string code, int retentionDays) =>
        new() { ProjectCode = code, Enabled = true, RetentionDays = retentionDays };

    private ApplicationLogService CreateService(params ApplicationLoggingProjectOptions[] projects) =>
        CreateService(new ApplicationLoggingOptions { Projects = projects.ToList() });

    private ApplicationLogService CreateService(
        ApplicationLoggingOptions options,
        ILogger<ApplicationLogService>? logger = null
    ) => new(_db, Options.Create(options), logger ?? NullLogger<ApplicationLogService>.Instance);

    private ServiceProvider BuildProvider(params ApplicationLoggingProjectOptions[] projects)
    {
        var services = new ServiceCollection();
        services.AddSingleton(_db);
        services.AddSingleton<IOptions<ApplicationLoggingOptions>>(
            Options.Create(new ApplicationLoggingOptions { Projects = projects.ToList() })
        );
        services.AddSingleton<ILogger<ApplicationLogService>>(NullLogger<ApplicationLogService>.Instance);
        services.AddScoped<ApplicationLogService>();
        return services.BuildServiceProvider();
    }

    /// <summary>
    /// 让命中条件的语句在执行前抛超时异常，模拟数据库语句超时。
    /// SqlSugar 在真正执行语句之前调用这个钩子，抛出的异常会原样从执行方法里抛出来。
    /// </summary>
    private void FailStatements(Func<string, SugarParameter[], bool> shouldFail) =>
        _db.Aop.OnLogExecuting = (sql, parameters) =>
        {
            if (shouldFail(sql, parameters))
                throw new TimeoutException("模拟语句超时");
        };

    /// <summary>记下每条删除语句带的续点（@resumeFrom），按执行顺序。</summary>
    private List<DateTime> CaptureDeleteResumePoints()
    {
        var resumePoints = new List<DateTime>();
        _db.Aop.OnLogExecuting = (sql, parameters) =>
        {
            if (IsDelete(sql))
                resumePoints.Add((DateTime)parameters.Single(p => p.ParameterName == "@resumeFrom").Value);
        };
        return resumePoints;
    }

    private static bool IsDelete(string sql) =>
        sql.TrimStart().StartsWith("DELETE", StringComparison.OrdinalIgnoreCase);

    private static bool HasParameter(SugarParameter[] parameters, string name, string value) =>
        parameters.Any(p => p.ParameterName == name && Equals(p.Value, value));

    /// <summary>批量插入 <paramref name="count"/> 条日志；createdAt 缺省等于 timestampUtc，级别缺省 Error。</summary>
    private async Task InsertAsync(
        string projectCode,
        int count,
        DateTime timestampUtc,
        DateTime? createdAt = null,
        string traceId = "t",
        string level = "Error"
    )
    {
        var rows = Enumerable
            .Range(0, count)
            .Select(i => new ApplicationLog
            {
                ProjectCode = projectCode,
                ProjectName = projectCode,
                Environment = "Test",
                SourceType = "POS",
                Level = level,
                Category = "Test",
                Message = $"msg-{i}",
                TraceId = traceId,
                TimestampUtc = timestampUtc,
                CreatedAt = createdAt ?? timestampUtc,
            })
            .ToList();
        await _db.Insertable(rows).ExecuteCommandAsync();
    }

    private static async Task WaitUntilAsync(Func<Task<bool>> condition)
    {
        using var cts = new CancellationTokenSource(AsyncTestWaitSupport.DefaultTimeout);
        while (!await condition())
        {
            cts.Token.ThrowIfCancellationRequested();
            await Task.Delay(20, cts.Token);
        }
    }

    /// <summary>统计创建 scope 的次数；前 failFirst 次直接抛异常，模拟数据库超时等瞬时故障。</summary>
    private sealed class CountingScopeFactory : IServiceScopeFactory
    {
        private readonly IServiceProvider _provider;
        private readonly int _failFirst;
        private int _count;

        public CountingScopeFactory(IServiceProvider provider, int failFirst = 0)
        {
            _provider = provider;
            _failFirst = failFirst;
        }

        public int CreateCount => Volatile.Read(ref _count);

        public IServiceScope CreateScope()
        {
            var n = Interlocked.Increment(ref _count);
            if (n <= _failFirst)
                throw new InvalidOperationException("模拟清理失败");
            return _provider.CreateScope();
        }
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        private readonly List<(LogLevel Level, string Message, Exception? Exception)> _entries = new();

        public IReadOnlyList<(LogLevel Level, string Message, Exception? Exception)> Entries
        {
            get
            {
                lock (_entries)
                    return _entries.ToArray();
            }
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter
        )
        {
            lock (_entries)
                _entries.Add((logLevel, formatter(state, exception), exception));
        }
    }
}
