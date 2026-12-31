using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 外壳层读取实现：空闲判定复用 <see cref="ShellAppUpdateInstallSafetyGuard"/>（和「能不能装更新」同一口径），
/// 再加上付款页与各个刷卡弹窗。主界面用委托延迟取得，避免组合根里主界面与本类互相依赖。
/// </summary>
public sealed class ShellScreenMessageShellState : IScreenMessageShellState, IDisposable
{
    private readonly PosCartService _cart;
    private readonly Func<MainViewModel> _mainViewModelAccessor;
    private readonly DeviceAuthorizationState _deviceAuthorization;
    private MainViewModel? _mainViewModel;
    private ShellAppUpdateInstallSafetyGuard? _installSafetyGuard;

    public ShellScreenMessageShellState(
        PosCartService cart,
        Func<MainViewModel> mainViewModelAccessor,
        DeviceAuthorizationState deviceAuthorization)
    {
        _cart = cart;
        _mainViewModelAccessor = mainViewModelAccessor;
        _deviceAuthorization = deviceAuthorization;
        _cart.CartChanged += OnCartChanged;
    }

    public event EventHandler? ActivityChanged;

    private MainViewModel Main => _mainViewModel ??= _mainViewModelAccessor();

    public bool IsIdle
    {
        get
        {
            var main = Main;
            _installSafetyGuard ??= new ShellAppUpdateInstallSafetyGuard(_cart, main);
            return _installSafetyGuard.CanInstallUpdate(out _, out _) &&
                !main.IsCashPaymentScreenActive &&
                !IsCardPaymentInProgress;
        }
    }

    public bool IsSelling
    {
        get
        {
            if (IsCardPaymentInProgress)
            {
                return true;
            }

            var main = Main;
            return !main.IsCashierLoginOverlayOpen && (!_cart.IsEmpty || main.IsCashPaymentScreenActive);
        }
    }

    public bool IsCardPaymentInProgress
    {
        get
        {
            var main = Main;
            var payment = main.CachedCashPaymentScreen;
            return payment?.IsCardPaymentInProgress == true ||
                payment?.IsPaymentInteractionLocked == true ||
                // 下面几项对应主窗口里层级低于消息卡片的刷卡弹窗：终端弹窗、刷卡错误弹窗、恢复结果弹窗、恢复中心处理中。
                main.LinklyTerminalDialog?.IsOpen == true ||
                (main.IsCashPaymentScreenActive && payment?.CardPaymentErrorOverlay?.IsOpen == true) ||
                main.IsCardRecoveryResultDialogOpen ||
                main.CurrentScreen is CardRecoveryCenterViewModel { IsBusy: true };
        }
    }

    public PaymentSuccessViewModel? CompletedSale =>
        Main is { IsPosTerminalScreenActive: true, CachedPosTerminalScreen: { IsLastSaleVisible: true } terminal }
            ? terminal.LastSale
            : null;

    public ScreenMessageCashier? CurrentCashier
    {
        get
        {
            // 与登录遮罩同一口径：主界面会话里没有收银员就是「没人登录」，回执里不带确认人。
            var session = Main.Session.CashierSession;
            return session is null ? null : new ScreenMessageCashier(session.CashierId, session.CashierName);
        }
    }

    public string DeviceCode
    {
        get
        {
            var authorized = _deviceAuthorization.Current?.DeviceCode;
            return string.IsNullOrWhiteSpace(authorized) ? Main.Session.DeviceCode : authorized.Trim();
        }
    }

    public void Dispose()
    {
        _cart.CartChanged -= OnCartChanged;
    }

    private void OnCartChanged(object? sender, EventArgs e) => ActivityChanged?.Invoke(this, EventArgs.Empty);
}
