using Microsoft.Extensions.Time.Testing;

namespace Hbpos.Client.Tests;

/// <summary>
/// 能回答「被测代码现在是不是正停在虚拟时钟上等」的假时钟。
///
/// 为什么需要：一边推进虚拟时间、一边等被测流程结束的测试循环，如果按真实时间的节拍去拨（每隔几毫秒拨一秒），
/// 两个时钟之间没有任何同步。被测流程有些步骤不在「拨钟」那个调用里同步跑完，而是落到别的线程上
/// （xUnit 会为测试线程上启动的异步方法的后续另开线程），这一步多花几十毫秒真实时间，虚拟时间就多走几十秒，
/// 断言「虚拟时间不超过多少」的用例在繁忙的 CI 机器上就会偶发越界。
///
/// 用 <see cref="HasPendingWait"/> 判断：只有被测流程挂着一个等待时才拨钟，否则只让出真实时间等它把这一步跑完。
/// 这样虚拟时间走到哪里由流程的逻辑决定，和机器快慢无关。
/// </summary>
internal sealed class WaitTrackingFakeTimeProvider : FakeTimeProvider
{
    private int _pendingWaits;

    /// <summary>
    /// 是否有「等待型」计时器还没到点、也没被取消，典型就是 <c>Task.Delay(时长, 这个时钟, 令牌)</c>：
    /// 被测流程正停在它上面，只有推进虚拟时间（或取消）才会继续。
    /// </summary>
    public bool HasPendingWait => Volatile.Read(ref _pendingWaits) > 0;

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        // 「截止时间」不算等待：new CancellationTokenSource(时长, 时钟) 建的计时器从流程一开始挂到到点或流程结束
        // （总预算、清理上限），它挂着不代表流程停下来了。运行时建这种计时器时把 CancellationTokenSource 自己
        // 作为 state 传进来，据此分辨；这个约定由 WaitTrackingFakeTimeProviderTests 守着，运行时变了会先在那里报错。
        // 周期计时器同理：到点后还会再来，不是「等一次」。
        if (state is CancellationTokenSource || period != Timeout.InfiniteTimeSpan)
        {
            return base.CreateTimer(callback, state, dueTime, period);
        }

        return new TrackedWait(this, callback, state, dueTime);
    }

    private ITimer CreateUnderlyingTimer(TimerCallback callback, object? state, TimeSpan dueTime) =>
        base.CreateTimer(callback, state, dueTime, Timeout.InfiniteTimeSpan);

    /// <summary>包住一个单次计时器，记下它「还在等」还是「已经到点 / 已取消」。</summary>
    private sealed class TrackedWait : ITimer
    {
        private readonly WaitTrackingFakeTimeProvider _owner;
        private readonly TimerCallback _callback;
        private readonly ITimer _inner;

        // 1 = 还在等；0 = 已到点、已取消或没有安排。用原子交换保证每个计时器对总数只加一次、只减一次。
        private int _pending;

        public TrackedWait(WaitTrackingFakeTimeProvider owner, TimerCallback callback, object? state, TimeSpan dueTime)
        {
            _owner = owner;
            _callback = callback;
            if (dueTime != Timeout.InfiniteTimeSpan)
            {
                // 先记账再建底层计时器：到期时间为零时底层会当场回调，回调里要能把这笔账销掉。
                MarkPending();
            }

            _inner = owner.CreateUnderlyingTimer(OnFired, state, dueTime);
        }

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            // 改期同样先记账、后交给底层，理由同构造函数。改成周期计时器或取消安排就不再算等待。
            if (dueTime != Timeout.InfiniteTimeSpan && period == Timeout.InfiniteTimeSpan)
            {
                MarkPending();
            }
            else
            {
                MarkSettled();
            }

            var changed = _inner.Change(dueTime, period);
            if (!changed)
            {
                // 已经释放的计时器改不了，它也就不在等了。
                MarkSettled();
            }

            return changed;
        }

        public void Dispose()
        {
            MarkSettled();
            _inner.Dispose();
        }

        public ValueTask DisposeAsync()
        {
            MarkSettled();
            return _inner.DisposeAsync();
        }

        private void OnFired(object? state)
        {
            // 先销账再回调：回调会叫醒被测流程，它接下来无论是当场挂上下一个等待，还是跳到别的线程继续跑，
            // 「这个等待已经结束」都必须先成立，测试循环才不会在流程跑这一步的时候继续拨钟。
            MarkSettled();
            _callback(state);
        }

        private void MarkPending()
        {
            if (Interlocked.Exchange(ref _pending, 1) == 0)
            {
                Interlocked.Increment(ref _owner._pendingWaits);
            }
        }

        private void MarkSettled()
        {
            if (Interlocked.Exchange(ref _pending, 0) == 1)
            {
                Interlocked.Decrement(ref _owner._pendingWaits);
            }
        }
    }
}
