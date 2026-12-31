namespace Hbpos.Api.Services;

/// <summary>
/// 每天把取货超过 90 天的预定里的顾客姓名和电话清空，其余内容保留供统计。
/// 启动后先等一会儿再跑第一次，避开发布时的高峰；失败只记日志，第二天再来。
/// </summary>
public sealed class BalloonBookingPersonalDataCleanupService(
    IServiceScopeFactory scopeFactory,
    TimeProvider timeProvider,
    ILogger<BalloonBookingPersonalDataCleanupService> logger) : BackgroundService
{
    internal const int RetentionDays = 90;
    internal const int BatchSize = 500;

    private static readonly TimeSpan InitialDelay = TimeSpan.FromMinutes(20);
    private static readonly TimeSpan Interval = TimeSpan.FromHours(24);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(InitialDelay, timeProvider, stoppingToken);
            while (true)
            {
                await RunOnceAsync(stoppingToken);
                await Task.Delay(Interval, timeProvider, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。
        }
    }

    internal async Task<int> RunOnceAsync(CancellationToken cancellationToken)
    {
        var cleared = 0;
        try
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            var repository = scope.ServiceProvider.GetRequiredService<IBalloonBookingRepository>();
            var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
            int batch;
            do
            {
                // 分批清，每批最多 500 行，不长时间占锁。
                batch = await repository.ClearPersonalDataAsync(
                    nowUtc.AddDays(-RetentionDays), nowUtc, BatchSize, cancellationToken);
                cleared += batch;
            }
            while (batch >= BatchSize);

            if (cleared > 0)
            {
                logger.LogInformation("Balloon booking personal data cleared rows={Rows}", cleared);
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            logger.LogWarning(exception, "Balloon booking personal data cleanup failed after rows={Rows}", cleared);
        }

        return cleared;
    }
}
