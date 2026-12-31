using System.Collections.Concurrent;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.Views.Screens;

/// <summary>
/// 客显原生视频专用的 STA 线程：播放器的创建、回调、关闭全部在这里，收银主界面线程只投递、从不等待。
/// 关闭播放器要同步等显卡解码链路收尾，实测约 0.25 秒；以前放在主界面线程，购物车空 ↔ 非空切换广告时，
/// 每单首件扫码和付款收尾都会卡住这么久。
/// 播放器是 COM 对象，从别的线程调用会被封送回创建它的线程，所以不能只把关闭丢给线程池，必须整个生命周期都在同一条线程上。
/// </summary>
internal sealed class AdvertisementVideoThread
{
    private static readonly Lazy<AdvertisementVideoThread> LazyShared = new(() => new AdvertisementVideoThread());

    private readonly ConcurrentQueue<Action> _pending = new();
    private readonly Dispatcher _dispatcher;
    private bool _draining;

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

    /// <summary>整个进程共用一条：前一条视频关完才会开下一条，不会有两个硬解码器同时抢显卡。</summary>
    public static AdvertisementVideoThread Shared => LazyShared.Value;

    /// <summary>排队执行，立即返回；可从任意线程调用。</summary>
    public void Post(Action action)
    {
        _pending.Enqueue(action);
        _dispatcher.BeginInvoke(new Action(Drain));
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
            while (_pending.TryDequeue(out var action))
            {
                try
                {
                    action();
                }
                catch (Exception ex)
                {
                    // 广告出任何问题都不能让收银进程退出。
                    ConsoleLog.WriteWarning("CustomerDisplay", "advertisement video thread action failed", exception: ex);
                }
            }
        }
        finally
        {
            _draining = false;
        }
    }
}
