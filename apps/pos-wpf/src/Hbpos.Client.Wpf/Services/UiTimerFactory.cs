using System.Windows.Threading;

namespace Hbpos.Client.Wpf.Services;

/// <summary>界面线程上的定时器；单元测试换成手动推进的。</summary>
public interface IUiTimerFactory
{
    /// <summary>开始按间隔回调；释放返回值就停下。</summary>
    IDisposable Start(TimeSpan interval, Action tick);
}

/// <summary>必须在界面线程上调用 <see cref="Start"/>：定时器绑定到调用时所在的线程。</summary>
public sealed class DispatcherUiTimerFactory : IUiTimerFactory
{
    public IDisposable Start(TimeSpan interval, Action tick)
    {
        var timer = new DispatcherTimer { Interval = interval };
        timer.Tick += (_, _) => tick();
        timer.Start();
        return new RunningTimer(timer);
    }

    private sealed class RunningTimer(DispatcherTimer timer) : IDisposable
    {
        public void Dispose() => timer.Stop();
    }
}
