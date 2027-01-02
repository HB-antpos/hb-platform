namespace Hbpos.Client.Tests;

// WaitTrackingFakeTimeProvider 的判断依据：哪些计时器算「被测代码正在等」，哪些不算。
// 「截止时间不算等待」靠的是运行时的一个实现细节（见被测类里的注释），这里把它钉住：
// 运行时换了做法，先在这里报错，而不是让依赖它的刷卡用例悄悄变回看机器快慢。
public sealed class WaitTrackingFakeTimeProviderTests
{
    [Fact]
    public async Task Task_delay_is_a_pending_wait_until_the_clock_reaches_it()
    {
        var time = new WaitTrackingFakeTimeProvider();
        Assert.False(time.HasPendingWait);

        var shortDelay = Task.Delay(TimeSpan.FromSeconds(3), time, CancellationToken.None);
        var longDelay = Task.Delay(TimeSpan.FromSeconds(5), time, CancellationToken.None);
        Assert.True(time.HasPendingWait);

        time.Advance(TimeSpan.FromSeconds(3));
        await shortDelay.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        // 还有一个没到点，仍然算在等。
        Assert.True(time.HasPendingWait);

        time.Advance(TimeSpan.FromSeconds(2));
        await longDelay.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        Assert.False(time.HasPendingWait);
    }

    [Fact]
    public async Task Cancelling_a_delay_ends_the_pending_wait()
    {
        var time = new WaitTrackingFakeTimeProvider();
        using var cancellation = new CancellationTokenSource();
        var delay = Task.Delay(TimeSpan.FromSeconds(3), time, cancellation.Token);
        Assert.True(time.HasPendingWait);

        cancellation.Cancel();

        // 取消当场生效：测试循环紧接着来看时，已经不该再拨钟了。
        Assert.False(time.HasPendingWait);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => delay);
    }

    [Fact]
    public async Task Deadline_is_not_a_wait_and_ends_the_wait_it_cancels()
    {
        // 总预算、清理上限这类截止时间从流程开始一直挂着。把它算成等待，测试循环就会在流程还在跑的时候继续拨钟。
        var time = new WaitTrackingFakeTimeProvider();
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5), time);
        Assert.False(time.HasPendingWait);

        var delay = Task.Delay(TimeSpan.FromSeconds(30), time, deadline.Token);
        Assert.True(time.HasPendingWait);

        time.Advance(TimeSpan.FromSeconds(5));

        Assert.True(deadline.IsCancellationRequested);
        Assert.False(time.HasPendingWait);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => delay);
    }

    [Fact]
    public void Periodic_timer_is_not_a_wait()
    {
        var time = new WaitTrackingFakeTimeProvider();
        var ticks = 0;
        using var timer = time.CreateTimer(_ => ticks++, null, TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(1));

        Assert.False(time.HasPendingWait);
        time.Advance(TimeSpan.FromSeconds(3));
        Assert.Equal(3, ticks);
        Assert.False(time.HasPendingWait);
    }

    [Fact]
    public void One_shot_timer_is_counted_once_across_rearm_fire_and_dispose()
    {
        var time = new WaitTrackingFakeTimeProvider();
        var fired = 0;
        var timer = time.CreateTimer(_ => fired++, null, Timeout.InfiniteTimeSpan, Timeout.InfiniteTimeSpan);
        // 还没安排到期时间，不算在等。
        Assert.False(time.HasPendingWait);

        Assert.True(timer.Change(TimeSpan.FromSeconds(2), Timeout.InfiniteTimeSpan));
        Assert.True(time.HasPendingWait);

        // 改期不重复计数：到点一次就清零。
        Assert.True(timer.Change(TimeSpan.FromSeconds(4), Timeout.InfiniteTimeSpan));
        time.Advance(TimeSpan.FromSeconds(4));
        Assert.Equal(1, fired);
        Assert.False(time.HasPendingWait);

        // 到点后重新安排，又算在等；释放后不再算，也改不了期。
        Assert.True(timer.Change(TimeSpan.FromSeconds(1), Timeout.InfiniteTimeSpan));
        Assert.True(time.HasPendingWait);
        timer.Dispose();
        Assert.False(time.HasPendingWait);
        Assert.False(timer.Change(TimeSpan.FromSeconds(1), Timeout.InfiniteTimeSpan));
        Assert.False(time.HasPendingWait);
    }
}
