using System.Collections.Concurrent;
using System.Diagnostics;
using BlazorApp.Shared.Helper;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>补记套装子项的队列和后台线程：出任何问题都只影响标记，不影响收单和停机。</summary>
public sealed class OrderSetSaleBackgroundServiceTests : IDisposable
{
    private readonly OrderSetSaleTestDatabase database = new();
    private readonly RecordingLogger logger = new();
    private readonly ImmediateTimeProvider clock = new();

    public void Dispose() => database.Dispose();

    [Fact]
    public async Task 收银库一时加不上列_订单先排着_加好之后照样补记()
    {
        var columns = new StubOrderSetSaleColumns(failures: 5);
        var queue = new OrderSetSaleQueue();
        var line = Sale("SET-A", "BAR-A2", 10m);
        await EnqueueSavedAsync(queue, Order(line));
        using var service = Create(queue, columns);

        await service.StartAsync(CancellationToken.None);
        await WaitUntilAsync(() => database.SaleMark(line) != string.Empty);
        await service.StopAsync(CancellationToken.None);

        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line));
        // 隔 1 分钟起，越隔越久，最多 10 分钟。
        Assert.Equal(new[] { 1, 2, 4, 8, 10 }, clock.Delays.Select(delay => (int)delay.TotalMinutes));
        Assert.Equal(5, logger.Messages.Count(message => message.Contains("columns are not ready")));
    }

    [Fact]
    public async Task 一张单一直补记失败_试三次就跳过_后面的单照常()
    {
        var calls = 0;
        var catalog = new StubProductSetCatalog(storeCode =>
        {
            if (storeCode == "BROKEN")
            {
                calls++;
                throw new InvalidOperationException("boom");
            }

            return Sets;
        });
        var queue = new OrderSetSaleQueue();
        var broken = Order(Sale("SET-A", "BAR-A1", 8m)) with { StoreCode = "BROKEN" };
        queue.Enqueue(broken);
        var line = Sale("SET-A", "BAR-A2", 10m);
        await EnqueueSavedAsync(queue, Order(line));
        using var service = Create(queue, new StubOrderSetSaleColumns(), catalog);

        await service.StartAsync(CancellationToken.None);
        await WaitUntilAsync(() => database.SaleMark(line) != string.Empty);
        await service.StopAsync(CancellationToken.None);

        Assert.Equal(3, calls);
        Assert.Equal(new[] { 1, 10 }, clock.Delays.Select(delay => (int)delay.TotalSeconds));
        Assert.Contains(broken.OrderGuid.ToString("D"), Assert.Single(logger.Messages));
    }

    [Fact]
    public async Task 停机时把还排着的单记完()
    {
        var queue = new OrderSetSaleQueue();
        using var service = Create(queue, new StubOrderSetSaleColumns(ready: true));
        var lines = Enumerable.Range(0, 5).Select(_ => Sale("SET-A", "BAR-A2", 10m)).ToList();
        foreach (var line in lines)
        {
            await EnqueueSavedAsync(queue, Order(line));
        }

        // 没有启动过：排着的单只可能是 StopAsync 处理的。
        await service.StopAsync(CancellationToken.None);

        Assert.All(lines, line => Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line)));
    }

    [Fact]
    public async Task 停机时正卡在一张单上_这张和后面排着的都记完()
    {
        var queue = new OrderSetSaleQueue();
        var catalog = new GatedProductSetCatalog();
        using var service = Create(queue, new StubOrderSetSaleColumns(), catalog);
        var lines = Enumerable.Range(0, 6).Select(_ => Sale("SET-A", "BAR-A2", 10m)).ToList();
        foreach (var line in lines)
        {
            await EnqueueSavedAsync(queue, Order(line));
        }

        await service.StartAsync(CancellationToken.None);
        await catalog.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        var stopping = service.StopAsync(CancellationToken.None);
        catalog.Gate.SetResult();
        await stopping.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.All(lines, line => Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line)));
        Assert.Empty(logger.Messages);
    }

    [Fact]
    public async Task 一张单一直卡着_停机最多等几秒_排着的不再试()
    {
        var queue = new OrderSetSaleQueue();
        var catalog = new GatedProductSetCatalog();
        using var service = Create(queue, new StubOrderSetSaleColumns(), catalog);
        var stuck = Order(Sale("SET-A", "BAR-A1", 8m));
        queue.Enqueue(stuck);
        queue.Enqueue(Order(Sale("SET-A", "BAR-A2", 10m)));

        await service.StartAsync(CancellationToken.None);
        await catalog.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await service.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(15));

        Assert.Contains(stuck.OrderGuid.ToString("D"), Assert.Single(logger.Messages));
        Assert.Equal(1, queue.Reader.Count);
    }

    [Fact]
    public async Task 已经停掉并释放了_再停一次不报错_也不再补记()
    {
        // 网站宿主停机时可能有两路同时在停：一路先停完、把服务释放掉，另一路才轮到这个服务。
        var queue = new OrderSetSaleQueue();
        var service = Create(queue, new StubOrderSetSaleColumns(ready: true));
        await service.StartAsync(CancellationToken.None);
        await service.StopAsync(CancellationToken.None);
        service.Dispose();
        queue.Enqueue(Order(Sale("SET-A", "BAR-A2", 10m)));

        await service.StopAsync(CancellationToken.None);

        Assert.Equal(1, queue.Reader.Count);
        Assert.Empty(logger.Messages);
    }

    [Fact]
    public async Task 列没加好就停机_不去碰新列()
    {
        var queue = new OrderSetSaleQueue();
        queue.Enqueue(Order(Sale("SET-A", "BAR-A2", 10m)));
        using var service = Create(
            queue, new StubOrderSetSaleColumns(failures: int.MaxValue), new StubProductSetCatalog(_ => throw new InvalidOperationException("不该用到")));

        await service.StopAsync(CancellationToken.None);

        Assert.Empty(logger.Messages);
    }

    [Fact]
    public async Task 没配收银库连接串_直接退出()
    {
        var columns = new StubOrderSetSaleColumns();
        using var service = new OrderSetSaleBackgroundService(
            new OrderSetSaleQueue(), columns, new OrderSetSaleRecorder(database.Scopes, new StubProductSetCatalog(Sets)),
            new ConfigurationBuilder().Build(), clock, logger);

        await service.StartAsync(CancellationToken.None);
        await service.ExecuteTask!.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal(0, columns.Calls);
        Assert.Empty(logger.Messages);
    }

    [Fact]
    public async Task 数据库一直没反应_不耽误停机()
    {
        using var service = Create(new OrderSetSaleQueue(), new StubOrderSetSaleColumns(hang: true));
        await service.StartAsync(CancellationToken.None);

        await service.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(10));
    }

    [Fact]
    public void 队列满了_马上返回_丢掉的只是标记()
    {
        var queueLogger = new RecordingLogger<OrderSetSaleQueue>();
        var queue = new OrderSetSaleQueue(queueLogger);
        var order = Order(Sale("SET-A", "BAR-A2", 10m));
        var stopwatch = Stopwatch.StartNew();

        for (var i = 0; i < OrderSetSaleQueue.Capacity + 600; i++)
        {
            queue.Enqueue(order);
        }

        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(5), $"用了 {stopwatch.Elapsed}");
        Assert.Equal(OrderSetSaleQueue.Capacity, queue.Reader.Count);
        // 第 1 张和第 501 张各记一条，不刷日志。
        Assert.Equal(2, queueLogger.Messages.Count);
    }

    private async Task EnqueueSavedAsync(OrderSetSaleQueue queue, OrderSyncRequest order)
    {
        await database.SaveAsync(order);
        queue.Enqueue(order);
    }

    private OrderSetSaleBackgroundService Create(OrderSetSaleQueue queue, StubOrderSetSaleColumns columns, IProductSetCatalog? catalog = null) =>
        new(
            queue,
            columns,
            new OrderSetSaleRecorder(database.Scopes, catalog ?? new StubProductSetCatalog(Sets)),
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:PosmConnection"] = "configured" })
                .Build(),
            clock,
            logger);

    private static async Task WaitUntilAsync(Func<bool> condition)
    {
        var stopwatch = Stopwatch.StartNew();
        while (!condition())
        {
            Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(20), "等太久了");
            await Task.Delay(10);
        }
    }

    /// <summary>读套装档案时卡住，直到放行。</summary>
    private sealed class GatedProductSetCatalog : IProductSetCatalog
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Gate { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<IReadOnlyDictionary<string, ProductSetDefinition>> GetAsync(string storeCode, CancellationToken cancellationToken)
        {
            Entered.TrySetResult();
            await Gate.Task.WaitAsync(cancellationToken);
            return Sets;
        }

        public Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReloadAsync(string storeCode, CancellationToken cancellationToken) =>
            GetAsync(storeCode, cancellationToken);
    }

    /// <summary>记下等了多久，但马上到点。</summary>
    private sealed class ImmediateTimeProvider : TimeProvider
    {
        public ConcurrentQueue<TimeSpan> Delays { get; } = new();

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Delays.Enqueue(dueTime);
            return base.CreateTimer(callback, state, TimeSpan.Zero, period);
        }
    }

    private sealed class RecordingLogger : RecordingLogger<OrderSetSaleBackgroundService>;

    private class RecordingLogger<T> : ILogger<T>
    {
        public ConcurrentQueue<string> Messages { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Messages.Enqueue(formatter(state, exception));
    }
}
