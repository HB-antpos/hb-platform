using BlazorApp.Api.Interfaces.React;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Api.Services.Background;

/// <summary>
/// 每天过完后收尾的定时触发器：每隔几分钟检查一次，门店时区过了 00:00 就由服务生成漏下班审核、
/// 迟到早退记录和整周补工时。具体规则在 AttendanceReactService.RunDayCloseReconcileAsync。
/// 类名和配置节沿用「午夜自动下班」时的名字（现在不再补下班卡）；配置节只用于运维临时停掉后台任务。
/// </summary>
public sealed class AttendanceAutoClockOutWorker : BackgroundService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IConfiguration _configuration;
    private readonly ILogger<AttendanceAutoClockOutWorker> _logger;

    public AttendanceAutoClockOutWorker(
        IServiceScopeFactory scopeFactory,
        IConfiguration configuration,
        ILogger<AttendanceAutoClockOutWorker> logger
    )
    {
        _scopeFactory = scopeFactory;
        _configuration = configuration;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_configuration.GetValue("AttendanceAutoClockOut:Enabled", true))
        {
            return;
        }

        var intervalMinutes = Math.Max(1, _configuration.GetValue("AttendanceAutoClockOut:IntervalMinutes", 5));
        // 启动后稍等，避开启动迁移检查与缓存预热的高峰。
        await DelayAsync(TimeSpan.FromMinutes(1), stoppingToken);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var service = scope.ServiceProvider.GetRequiredService<IAttendanceReactService>();
                var processed = await service.RunDayCloseReconcileAsync(stoppingToken);
                if (processed > 0)
                {
                    _logger.LogInformation("本轮考勤日收尾处理排班 {Count} 个", processed);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "考勤日收尾定时任务失败");
            }

            // 缺勤待审检测与日收尾同一节拍，但各自独立：一边失败不影响另一边。开关在考勤设置 NoShowApprovalEnabled。
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var service = scope.ServiceProvider.GetRequiredService<IAttendanceReactService>();
                var candidates = await service.RunNoShowDetectionAsync(stoppingToken);
                if (candidates > 0)
                {
                    _logger.LogInformation("本轮缺勤待审对账排班 {Count} 个", candidates);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "缺勤待审检测定时任务失败");
            }

            await DelayAsync(TimeSpan.FromMinutes(intervalMinutes), stoppingToken);
        }
    }

    private static async Task DelayAsync(TimeSpan delay, CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(delay, stoppingToken);
        }
        catch (OperationCanceledException)
        {
            // 停机信号：由外层循环条件退出。
        }
    }
}
