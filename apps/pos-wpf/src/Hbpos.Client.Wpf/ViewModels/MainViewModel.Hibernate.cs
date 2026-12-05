using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 凌晨自动休眠、早上自动唤醒：主界面时钟每 30 秒问一次协调器（判定、安全检查、倒计时、唤醒、审计都在协调器里）。
/// 在 UI 线程上执行：倒计时浮层直接显示，「保持常亮」也必须始终在同一个线程上设置与撤销。
/// </summary>
public sealed partial class MainViewModel
{
    private static readonly TimeSpan NightlyHibernateCheckInterval = TimeSpan.FromSeconds(30);

    // 启动后先等 1 分钟再开始检查，避开启动期间的同步与更新检查。
    private DateTimeOffset _nextNightlyHibernateCheckUtc = DateTimeOffset.UtcNow.AddMinutes(1);
    private int _nightlyHibernateCheckRunning;
    private Func<INightlyHibernateCoordinator?>? _hibernateCoordinatorProvider;

    /// <summary>配置凌晨休眠协调器（设置页「休眠测试」也用它）；与重启协调器一样延迟解析，避免与 MainViewModel 循环依赖。</summary>
    internal void ConfigureNightlyHibernate(Func<INightlyHibernateCoordinator?> coordinatorProvider)
    {
        _hibernateCoordinatorProvider = coordinatorProvider;
        _mainChildViewModelFactory.HibernateCoordinatorProvider = coordinatorProvider;
    }

    private async Task RunNightlyHibernateIfDueSafeAsync(DateTimeOffset nowUtc)
    {
        if (IsLifetimeEnding ||
            _hibernateCoordinatorProvider is null ||
            nowUtc < _nextNightlyHibernateCheckUtc ||
            Interlocked.Exchange(ref _nightlyHibernateCheckRunning, 1) != 0)
        {
            return;
        }

        _nextNightlyHibernateCheckUtc = nowUtc + NightlyHibernateCheckInterval;
        try
        {
            var coordinator = _hibernateCoordinatorProvider();
            if (coordinator is not null)
            {
                await coordinator.RunIfDueAsync(Session);
            }
        }
        catch (Exception ex)
        {
            // 时钟回调不得把异常逃逸到 WPF Dispatcher。
            ConsoleLog.WriteError("Hibernate", "nightly hibernate check failed", exception: ex);
        }
        finally
        {
            Volatile.Write(ref _nightlyHibernateCheckRunning, 0);
        }
    }
}
