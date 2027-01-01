using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;

namespace BlazorApp.Api.Services.Background;

/// <summary>
/// 分店库存的定时任务（方案第 6 节）：跟销量、夜里整店重算、每小时自动入库。
/// 一家店都没启用库存时什么都不做；销量全量刷新在跑时整轮让开，不和它抢数据库。
/// 多实例下由分布式租约保证只有一个在跑，计划任务总开关关掉时也停。
/// </summary>
public sealed class StoreInventoryWorker(
    IServiceScopeFactory scopes,
    TimeProvider timeProvider,
    ILogger<StoreInventoryWorker> logger
) : BackgroundService
{
    private const string LeaseTaskType = nameof(StoreInventoryWorker);
    private const string LeaseScope = "store-stock";
    private static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(20);
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(1);

    /// <summary>当天销量统计每半小时更新一次，几分钟看一眼就跟得上。</summary>
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(3);

    /// <summary>超过这个时间不再开始下一家店，剩下的留给下一轮。</summary>
    private static readonly TimeSpan RunBudget = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan AutoReceiveInterval = TimeSpan.FromHours(1);
    private const int CommandTimeoutSeconds = 180;

    /// <summary>各店上次自动入库的时间。重启后会多跑一次，已经入过的不会重复入。</summary>
    private readonly Dictionary<string, DateTimeOffset> _autoReceivedAt = new(StringComparer.OrdinalIgnoreCase);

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
                    logger.LogError(exception, "分店库存定时任务暂不可用");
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
        var refresher = services.GetRequiredService<StoreInventoryRefresher>();
        var storeCodes = await refresher.GetEnabledStoreCodesAsync();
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
        var posm = services.GetRequiredService<POSMSqlSugarContext>().Db;
        var (dbTimeout, posmTimeout) = (db.Ado.CommandTimeOut, posm.Ado.CommandTimeOut);
        try
        {
            db.Ado.CommandTimeOut = CommandTimeoutSeconds;
            posm.Ado.CommandTimeOut = CommandTimeoutSeconds;
            var deadline = timeProvider.GetUtcNow() + RunBudget;
            foreach (var storeCode in storeCodes)
            {
                stoppingToken.ThrowIfCancellationRequested();
                // 轮到一半时全量刷新开始了，也马上让开。
                if (timeProvider.GetUtcNow() >= deadline || await refresher.IsSalesFullRefreshRunningAsync())
                {
                    break;
                }
                await leases.EnsureActiveAsync(LeaseTaskType, LeaseScope, leaseToken, LeaseDuration, "分店库存");
                await RefreshStoreAsync(services, refresher, storeCode, stoppingToken);
            }
            success = true;
        }
        finally
        {
            db.Ado.CommandTimeOut = dbTimeout;
            posm.Ado.CommandTimeOut = posmTimeout;
            await leases.CompleteAsync(LeaseTaskType, LeaseScope, leaseToken, success);
        }
    }

    /// <summary>一家店出错不影响别的店，下一轮会再试。</summary>
    private async Task RefreshStoreAsync(
        IServiceProvider services, StoreInventoryRefresher refresher, string storeCode, CancellationToken stoppingToken)
    {
        try
        {
            await refresher.RefreshAsync(storeCode, stoppingToken);
            var now = timeProvider.GetUtcNow();
            if (_autoReceivedAt.TryGetValue(storeCode, out var last) && now - last < AutoReceiveInterval)
            {
                return;
            }
            var received = await services.GetRequiredService<IStoreInventoryReceiptService>().AutoReceiveAsync(storeCode, stoppingToken);
            _autoReceivedAt[storeCode] = now;
            if (received > 0)
            {
                logger.LogInformation("分店库存自动入库: Store={StoreCode}, Documents={Count}", storeCode, received);
            }
        }
        catch (Exception exception) when (!stoppingToken.IsCancellationRequested)
        {
            logger.LogError(exception, "分店库存更新失败，下一轮再试: Store={StoreCode}", storeCode);
        }
    }
}
