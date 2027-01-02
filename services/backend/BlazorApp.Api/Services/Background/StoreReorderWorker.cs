using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.Background;

/// <summary>
/// 供应商订货推荐的定时任务（方案 3.9、第 6 节）：每天悉尼 05:00 之后，给启用了库存的分店逐店重算一遍。
/// 排在销量全量刷新和夜里的整店库存重算之后：一家店今天的库存算好了才轮到它；全量刷新在跑时整轮让开。
/// 一家店一个事务，算到一半停机不会留下半截结果，重启后接着算没算完的店。
/// 一家店都没启用库存时什么都不做，不读任何大表。多实例下由分布式租约保证只有一个在跑，计划任务总开关关掉时也停。
/// </summary>
public sealed class StoreReorderWorker(
    IServiceScopeFactory scopes,
    TimeProvider timeProvider,
    ILogger<StoreReorderWorker> logger
) : BackgroundService
{
    private const string LeaseTaskType = nameof(StoreReorderWorker);
    private const string LeaseScope = "store-reorder";
    private static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(20);

    /// <summary>比库存任务晚一点起步，启动时不和它挤在一起。</summary>
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(5);

    /// <summary>超过这个时间不再开始下一家店，剩下的留给下一轮。</summary>
    private static readonly TimeSpan RunBudget = TimeSpan.FromMinutes(10);
    private const int CommandTimeoutSeconds = 180;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
            while (true)
            {
                try
                {
                    await RunOnceAsync(stoppingToken);
                }
                catch (Exception exception) when (!stoppingToken.IsCancellationRequested)
                {
                    logger.LogError(exception, "订货推荐定时任务暂不可用");
                }
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 服务停止。
        }
    }

    internal async Task RunOnceAsync(CancellationToken stoppingToken)
    {
        using var scope = scopes.CreateScope();
        var services = scope.ServiceProvider;
        if (!await services.GetRequiredService<ScheduledTaskRuntimeControlService>().IsLeaseManagedWorkerEnabledAsync())
        {
            return;
        }
        var schedule = services.GetRequiredService<StoreReorderSchedule>();
        var storeCodes = await schedule.GetDueStoreCodesAsync();
        var refresher = services.GetRequiredService<StoreInventoryRefresher>();
        if (storeCodes.Count == 0 || await refresher.IsSalesFullRefreshRunningAsync())
        {
            return;
        }
        var leases = services.GetRequiredService<ScheduledTaskLeaseService>();
        var lease = await leases.TryAcquireAsync(LeaseTaskType, LeaseScope, LeaseDuration);
        if (!lease.Acquired || lease.Lease?.LeaseToken is not { Length: > 0 } leaseToken)
        {
            return;
        }

        var success = false;
        var db = services.GetRequiredService<SqlSugarContext>().Db;
        var timeout = db.Ado.CommandTimeOut;
        try
        {
            db.Ado.CommandTimeOut = CommandTimeoutSeconds;
            var deadline = timeProvider.GetUtcNow() + RunBudget;
            await schedule.EnsureInnersAsync(stoppingToken);
            var calculator = services.GetRequiredService<StoreReorderCalculator>();
            foreach (var storeCode in storeCodes)
            {
                stoppingToken.ThrowIfCancellationRequested();
                // 轮到一半时全量刷新开始了，也马上让开。
                if (timeProvider.GetUtcNow() >= deadline || await refresher.IsSalesFullRefreshRunningAsync())
                {
                    break;
                }
                await leases.EnsureActiveAsync(LeaseTaskType, LeaseScope, leaseToken, LeaseDuration, "订货推荐");
                await RunStoreAsync(calculator, storeCode, stoppingToken);
            }
            success = true;
        }
        finally
        {
            db.Ado.CommandTimeOut = timeout;
            await leases.CompleteAsync(LeaseTaskType, LeaseScope, leaseToken, success);
        }
    }

    /// <summary>一家店出错不影响别的店；失败和次数记在重算记录里，下一轮再试，一天最多试几次。</summary>
    private async Task RunStoreAsync(StoreReorderCalculator calculator, string storeCode, CancellationToken stoppingToken)
    {
        try
        {
            await calculator.RunAsync(storeCode, StoreReorderRunTriggers.Scheduled, null, stoppingToken);
        }
        catch (Exception exception) when (!stoppingToken.IsCancellationRequested)
        {
            logger.LogError(exception, "订货推荐重算失败，下一轮再试: Store={StoreCode}", storeCode);
        }
    }
}
