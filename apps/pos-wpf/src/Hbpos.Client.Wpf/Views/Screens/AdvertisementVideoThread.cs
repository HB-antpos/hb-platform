using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.Views.Screens;

/// <summary>
/// 客显原生视频专用的 STA 线程：播放器的创建、回调、关闭全部在这里，收银主界面线程只投递、从不等待。
/// 关闭播放器要同步等显卡解码链路收尾，实测约 0.25 秒；以前放在主界面线程，购物车空 ↔ 非空切换广告时，
/// 每单首件扫码和付款收尾都会卡住这么久。
/// 播放器是 COM 对象，从别的线程调用会被封送回创建它的线程，所以不能只把关闭丢给线程池，必须整个生命周期都在同一条线程上。
/// 平时整个进程共用一条（见 <see cref="AdvertisementVideoThreadProvider"/>）：前一条视频关完才会开下一条，不会有两个硬解码器同时抢显卡。
/// </summary>
internal sealed class AdvertisementVideoThread
{
    // 正在执行的动作也留在队首，做完才移出：队首等了多久没做完，就是这条线程卡了多久。
    private readonly ConcurrentQueue<PendingAction> _pending = new();
    private readonly Dispatcher _dispatcher;
    // 主界面线程写卡死日志时会读。
    private volatile bool _draining;

    internal AdvertisementVideoThread()
    {
        var ready = new TaskCompletionSource<Dispatcher>();
        var thread = new Thread(() =>
        {
            ready.SetResult(Dispatcher.CurrentDispatcher);
            // MFPlay 通过创建线程的消息循环回调，这条线程必须一直有消息循环。
            Dispatcher.Run();
        })
        {
            // 后台线程：退出收银时不等播放器收尾。
            IsBackground = true,
            Name = "HBPOS customer display video"
        };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        // 只在进程内第一次播视频时等线程起来；这条线程此时还没有任何播放器，不会长时间占用。
        _dispatcher = ready.Task.GetAwaiter().GetResult();
    }

    /// <summary>排队执行，立即返回；可从任意线程调用。</summary>
    /// <param name="name">只用于卡死日志，默认取调用方法名。</param>
    public void Post(Action action, [CallerMemberName] string name = "")
    {
        _pending.Enqueue(new PendingAction(name, action, Stopwatch.GetTimestamp()));
        _dispatcher.BeginInvoke(new Action(Drain));
    }

    /// <summary>
    /// 有动作超过 <paramref name="threshold"/> 还没做完时返回说明，否则返回 null；可从任意线程调用，不等待。
    /// 只看没做完的动作，不用心跳：收银机休眠醒来时心跳必然过期，会把空闲的线程误判成卡死。
    /// </summary>
    public string? DescribeStuckAction(TimeSpan threshold)
    {
        if (!_pending.TryPeek(out var head))
        {
            return null;
        }

        var waited = Stopwatch.GetElapsedTime(head.PostedTimestamp);
        if (waited < threshold)
        {
            return null;
        }

        // running=False 表示动作还没轮到执行，卡住的是播放器回调等队列之外的代码。
        return $"stuckAction={head.Name} running={_draining} stuckMs={waited.TotalMilliseconds:0}";
    }

    private void Drain()
    {
        // 关闭播放器时可能在内部继续处理消息，从而重入到这里；直接返回，由外层循环按顺序接着执行。
        if (_draining)
        {
            return;
        }

        _draining = true;
        try
        {
            while (_pending.TryPeek(out var next))
            {
                try
                {
                    next.Run();
                }
                catch (Exception ex)
                {
                    // 广告出任何问题都不能让收银进程退出。
                    ConsoleLog.WriteWarning("CustomerDisplay", "advertisement video thread action failed", exception: ex);
                }
                finally
                {
                    _pending.TryDequeue(out _);
                }
            }
        }
        finally
        {
            _draining = false;
        }
    }

    private sealed record PendingAction(string Name, Action Run, long PostedTimestamp);
}

/// <summary>
/// 提供进程内当前使用的视频线程，卡死时换一条新的。只在主界面线程使用。
/// 所有视频的打开和关闭在一条线程上排队，播放器有一个调用不返回，后面的视频就全都打不开。
/// 2026-12-31 生产上出现过一次「连续几条都打不开」，推断就是这样（当时的日志看不出卡在哪个调用）。
/// 卡在系统调用里的线程无法安全终止，只能弃用；它万一恢复，仍会把排着的关闭动作做完。
/// </summary>
internal sealed class AdvertisementVideoThreadProvider(TimeSpan stuckThreshold)
{
    /// <summary>每条弃用的线程都可能占着解码器和子窗口，一个进程最多换这么多次，之后交给「连续打不开」规则回退 MediaElement。</summary>
    public const int MaxReplacements = 5;

    /// <summary>正常关闭播放器约 0.25 秒，慢机器也远不到这个值。</summary>
    public static readonly TimeSpan DefaultStuckThreshold = TimeSpan.FromSeconds(10);

    private AdvertisementVideoThread? _current;
    private int _replacements;

    public AdvertisementVideoThread Current => _current ??= new AdvertisementVideoThread();

    /// <summary>当前线程卡死就弃用，下次取 <see cref="Current"/> 时新建；返回写日志用的说明，没换返回 null。</summary>
    public string? ReplaceIfStuck()
    {
        if (_replacements >= MaxReplacements || _current?.DescribeStuckAction(stuckThreshold) is not { } detail)
        {
            return null;
        }

        _current = null;
        _replacements++;
        return $"{detail} replacement={_replacements}/{MaxReplacements}";
    }
}
