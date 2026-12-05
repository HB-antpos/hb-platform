using BlazorApp.Shared.Constants;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 设置页「业务开关」里的「休眠测试」：验证这台电脑能不能休眠、能不能被定时叫醒，再决定要不要在后台给它开凌晨休眠。
/// 开关本身是总部下发的业务开关（maintenance.autoHibernate），在同一页的开关列表里，不在这里。
/// </summary>
public sealed partial class SettingsViewModel
{
    private readonly Func<INightlyHibernateCoordinator?>? _hibernateCoordinatorProvider;

    /// <summary>没有协调器（例如测试里不注入）时隐藏测试卡片。</summary>
    public bool IsHibernateTestVisible => _hibernateCoordinatorProvider is not null;

    /// <summary>
    /// 走与凌晨休眠相同的安全检查与可取消倒计时，通过后真的让本机休眠，约 2 分钟后自动唤醒。
    /// 需要设备管理权限（与「重启电脑」测试相同），避免收银员随手让收银机休眠。
    /// </summary>
    public IAsyncRelayCommand HibernateTestCommand { get; }

    private bool CanRunHibernateTest() => !IsBusy && _hibernateCoordinatorProvider is not null;

    private async Task RunHibernateTestAsync(CancellationToken cancellationToken)
    {
        var coordinator = _hibernateCoordinatorProvider?.Invoke();
        if (coordinator is null)
        {
            return;
        }

        using var permissionGrant = await AuthorizeAsync(
            Permissions.PosTerminal.Settings.DeviceRegistration, "hibernate-test");
        if (permissionGrant is null)
        {
            return;
        }

        using var authorizationActivation = permissionGrant.Activate();
        // 流程自己用浮层展示倒计时与失败原因；醒来后回到设置页，结果写在日志与审计里。
        await coordinator.RunTestAsync(Session, cancellationToken);
    }
}
