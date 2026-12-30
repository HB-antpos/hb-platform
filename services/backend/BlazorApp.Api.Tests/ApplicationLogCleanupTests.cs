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
    public async Task SqlServer方言_生成TOP加ROWLOCK分批删除并按TimestampUtc过滤()
    {
        // 生产是 SQL Server，本机 SQLite 走的是另一条分支，这里单独锁住 SQL Server 语句的关键形状。
        // 连接字符串指向不可达地址：只关心执行前捕获到的 SQL，连接失败是预期的。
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
            Options.Create(new ApplicationLoggingOptions { Projects = [Project("hbpos_win", 7)] }),
            NullLogger<ApplicationLogService>.Instance
        );

        await Assert.ThrowsAnyAsync<Exception>(
            () => service.CleanupExpiredLogsAsync(Now, Settings(batchSize: 4000))
        );

        var sql = Assert.Single(captured);
        Assert.Contains("DELETE TOP (@batchSize)", sql, StringComparison.Ordinal);
        Assert.Contains("WITH (ROWLOCK)", sql, StringComparison.Ordinal);
        Assert.Contains("[TimestampUtc] < @cutoff", sql, StringComparison.Ordinal);
        Assert.DoesNotContain("LIMIT", sql, StringComparison.Ordinal);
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

    private ApplicationLogService CreateService(ApplicationLoggingOptions options) =>
        new(_db, Options.Create(options), NullLogger<ApplicationLogService>.Instance);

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

    /// <summary>批量插入 <paramref name="count"/> 条日志；createdAt 缺省等于 timestampUtc。</summary>
    private async Task InsertAsync(
        string projectCode,
        int count,
        DateTime timestampUtc,
        DateTime? createdAt = null,
        string traceId = "t"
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
                Level = "Error",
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
