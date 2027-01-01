using System.Threading.Channels;
using Hbpos.Contracts.Orders;

namespace Hbpos.Api.Services;

/// <summary>
/// 订单落库之后调用：记下这张单，由后台去认卖的是套装的哪个子项。
/// 立刻返回，不查库、不抛异常：上传订单是收银的关键路径，不能因为认子项变慢或失败。
/// </summary>
public interface IOrderSetSaleQueue
{
    void Enqueue(OrderSyncRequest request);
}

internal sealed class OrderSetSaleQueue(ILogger<OrderSetSaleQueue>? logger = null) : IOrderSetSaleQueue
{
    internal const int Capacity = 2_000;
    private const int DropsPerLog = 500;

    private readonly Channel<OrderSyncRequest> channel = Channel.CreateBounded<OrderSyncRequest>(Capacity);
    private long dropped;

    public ChannelReader<OrderSyncRequest> Reader => channel.Reader;

    public void Enqueue(OrderSyncRequest request)
    {
        if (channel.Writer.TryWrite(request))
        {
            return;
        }

        // 排满了多半是收银库一直加不上列。丢掉的只是子项标记，以后用回填命令补，不能让上传等。
        var count = Interlocked.Increment(ref dropped);
        if (count % DropsPerLog == 1)
        {
            logger?.LogWarning(
                "Order set-sale queue is full, {Dropped} orders skipped so far. Run --set-sales=backfill once it recovers.",
                count);
        }
    }
}

/// <summary>给一张已经落库的订单补记套装子项。</summary>
internal sealed class OrderSetSaleRecorder(IServiceScopeFactory scopeFactory, IProductSetCatalog productSetCatalog)
{
    public async Task RecordAsync(OrderSyncRequest request, CancellationToken cancellationToken)
    {
        var storeCode = request.StoreCode.Trim();
        var sets = await productSetCatalog.GetAsync(storeCode, cancellationToken);
        if (!request.Lines.Any(line => sets.ContainsKey(line.ProductCode?.Trim() ?? string.Empty)))
        {
            // 大多数订单没有套装，看一眼内存就结束，不查库。
            return;
        }

        using var scope = scopeFactory.CreateScope();
        var store = scope.ServiceProvider.GetRequiredService<OrderSetSaleStore>();
        var rows = await store.ReadOrderAsync(request.OrderGuid.ToString("D"), storeCode, request.DeviceCode.Trim());
        var uploaded = new Dictionary<string, OrderLineSyncDto>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in request.Lines)
        {
            uploaded.TryAdd(line.OrderLineGuid.ToString("D"), line);
        }

        await store.WriteAsync(OrderSetSaleStore.Classify(rows, sets, uploaded), cancellationToken);
    }
}

/// <summary>先把收银库的三个套装列加好，再逐单补记。任何一步失败都只记日志，不影响网站启动和收单。</summary>
internal sealed class OrderSetSaleBackgroundService(
    OrderSetSaleQueue queue,
    IOrderSetSaleColumns columns,
    OrderSetSaleRecorder recorder,
    IConfiguration configuration,
    TimeProvider timeProvider,
    ILogger<OrderSetSaleBackgroundService> logger) : BackgroundService
{
    private static readonly TimeSpan FirstColumnRetryDelay = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan MaxColumnRetryDelay = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan[] RecordRetryDelays = [TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(10)];
    private static readonly TimeSpan ShutdownDrainTimeout = TimeSpan.FromSeconds(5);

    // 补记认的是它，不是停机信号：停机时手上这张、还排着的都要记完，从开始停机算起一共给 5 秒。
    private readonly CancellationTokenSource recording = new();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (string.IsNullOrWhiteSpace(configuration.GetConnectionString("PosmConnection"))
            && string.IsNullOrWhiteSpace(configuration.GetConnectionString("HBPOSMConnection")))
        {
            return;
        }

        try
        {
            await EnsureColumnsAsync(stoppingToken);
            while (await queue.Reader.WaitToReadAsync(stoppingToken))
            {
                // 停机后不再往下取，剩下的留给 StopAsync。
                while (!stoppingToken.IsCancellationRequested && queue.Reader.TryRead(out var request))
                {
                    await RecordAsync(request, stoppingToken);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。还排着的单在 StopAsync 里处理。
        }
    }

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        recording.CancelAfter(ShutdownDrainTimeout);
        await base.StopAsync(cancellationToken);

        // 换版本时把还排着的几张单记完再退出；来不及的以后用回填命令补。
        while (columns.IsReady && !recording.IsCancellationRequested && queue.Reader.TryRead(out var request))
        {
            await RecordAsync(request, new CancellationToken(canceled: true));
        }
    }

    public override void Dispose()
    {
        // 只取消、不释放（基类也是这样）：宿主停机时可能有两路同时在停，一路把服务释放了，另一路才调到 StopAsync。
        recording.Cancel();
        base.Dispose();
    }

    private async Task EnsureColumnsAsync(CancellationToken stoppingToken)
    {
        var retryDelay = FirstColumnRetryDelay;
        while (true)
        {
            try
            {
                // 数据库调用不认取消：停机时不等它，免得连不上库的时候拖住退出。
                await columns.EnsureAsync().WaitAsync(stoppingToken);
                return;
            }
            catch (Exception exception) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning(
                    exception,
                    "POSM set-sale columns are not ready, retrying in {RetryDelay}. Orders are saved as usual.",
                    retryDelay);
            }

            await Task.Delay(retryDelay, timeProvider, stoppingToken);
            retryDelay = retryDelay * 2 < MaxColumnRetryDelay ? retryDelay * 2 : MaxColumnRetryDelay;
        }
    }

    private async Task RecordAsync(OrderSyncRequest request, CancellationToken stoppingToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                await recorder.RecordAsync(request, recording.Token);
                return;
            }
            catch (Exception exception)
            {
                if (attempt >= RecordRetryDelays.Length || recording.IsCancellationRequested)
                {
                    logger.LogWarning(
                        exception,
                        "Set-sale record failed orderGuid={OrderGuid} storeCode={StoreCode}. Run --set-sales=backfill to fill it.",
                        request.OrderGuid,
                        request.StoreCode);
                    return;
                }
            }

            // 停机时不再等，马上再试。
            await Task.Delay(RecordRetryDelays[attempt], timeProvider, stoppingToken)
                .ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
    }
}
