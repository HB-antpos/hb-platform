namespace BlazorApp.Api.Services.Logging
{
    /// <summary>
    /// 中心日志过期清理后台任务：启动后短延迟即执行一次，之后每小时一次。
    /// 旧实现先睡 24 小时再清理，进程每次重启（部署）都会重置计时，实际几乎从不执行，
    /// 最终让 ApplicationLog 表膨胀到 70GB 写满磁盘。
    /// </summary>
    public class ApplicationLogCleanupService : BackgroundService
    {
        /// <summary>启动后首次清理前的等待时间：避开启动期的迁移与预热高峰。</summary>
        public static readonly TimeSpan DefaultInitialDelay = TimeSpan.FromMinutes(5);

        /// <summary>两次清理之间的间隔：每次运行有总时长上限，小步高频比一天一次的大事务稳。</summary>
        public static readonly TimeSpan DefaultInterval = TimeSpan.FromHours(1);

        private readonly IServiceScopeFactory _scopeFactory;
        private readonly ILogger<ApplicationLogCleanupService> _logger;
        private readonly TimeSpan _initialDelay;
        private readonly TimeSpan _interval;
        private readonly ApplicationLogCleanupSettings _settings;

        public ApplicationLogCleanupService(
            IServiceScopeFactory scopeFactory,
            ILogger<ApplicationLogCleanupService> logger
        )
            : this(scopeFactory, logger, DefaultInitialDelay, DefaultInterval, new ApplicationLogCleanupSettings())
        {
        }

        // 供测试注入更短的延迟 / 间隔；生产使用上面的默认构造。
        internal ApplicationLogCleanupService(
            IServiceScopeFactory scopeFactory,
            ILogger<ApplicationLogCleanupService> logger,
            TimeSpan initialDelay,
            TimeSpan interval,
            ApplicationLogCleanupSettings settings
        )
        {
            _scopeFactory = scopeFactory;
            _logger = logger;
            _initialDelay = initialDelay;
            _interval = interval;
            _settings = settings;
        }

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            try
            {
                await Task.Delay(_initialDelay, stoppingToken);

                while (!stoppingToken.IsCancellationRequested)
                {
                    await RunOnceAsync(stoppingToken);
                    await Task.Delay(_interval, stoppingToken);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // 正常停机。
            }
        }

        /// <summary>单次运行：任何异常都只记录，不能让循环退出，否则要等到下次部署才会恢复清理。</summary>
        private async Task RunOnceAsync(CancellationToken stoppingToken)
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var service = scope.ServiceProvider.GetRequiredService<ApplicationLogService>();
                var result = await service.CleanupExpiredLogsAsync(DateTime.UtcNow, _settings, stoppingToken);
                if (result.Failures.Count == 0)
                {
                    _logger.LogInformation(
                        "中心日志过期清理完成，删除 {Count} 条，批次 {Batches}，耗时 {ElapsedMs} ms{LimitNote}",
                        result.Deleted,
                        result.BatchCount,
                        (long)result.Elapsed.TotalMilliseconds,
                        result.HitTimeLimit ? "，已达单次时长上限，剩余留待下次继续" : string.Empty
                    );
                    return;
                }

                // 部分失败：写清楚是哪些项目 / 级别没清掉（附第一条的异常），其余条目已照常清理。
                _logger.LogWarning(
                    result.Failures[0].Exception,
                    "中心日志过期清理有 {FailureCount} 项失败：{FailedItems}；其余照常清理，删除 {Count} 条，批次 {Batches}，耗时 {ElapsedMs} ms；失败的将在下个周期重试",
                    result.Failures.Count,
                    string.Join("、", result.Failures.Select(DescribeFailure)),
                    result.Deleted,
                    result.BatchCount,
                    (long)result.Elapsed.TotalMilliseconds
                );
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "中心日志过期清理失败，将在下个周期重试");
            }
        }

        /// <summary>失败条目的简短描述：项目/级别（异常类型）。级别为空表示整个项目本次都没清理。</summary>
        private static string DescribeFailure(ApplicationLogCleanupFailure failure)
        {
            var target = failure.Level == null ? failure.ProjectCode : $"{failure.ProjectCode}/{failure.Level}";
            return $"{target}（{failure.Exception.GetType().Name}）";
        }
    }
}
