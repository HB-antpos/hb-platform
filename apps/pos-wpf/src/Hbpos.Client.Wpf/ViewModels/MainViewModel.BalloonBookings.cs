namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>气球充气预定：主界面只提供导航和刚收完的那一单，其余都在 <see cref="BalloonBookingsViewModel"/>。</summary>
public sealed partial class MainViewModel
{
    private BalloonBookingsViewModel? _balloonBookings;

    /// <summary>两个入口按钮、到点弹窗和提示条的数据来源；未配置（部分测试）时为 null，都不显示。</summary>
    public BalloonBookingsViewModel? BalloonBookings => _balloonBookings;

    /// <summary>与 ConfigureScreenMessages 一样由组合根在创建后调用。</summary>
    internal void ConfigureBalloonBookings(BalloonBookingsViewModel balloonBookings)
    {
        _balloonBookings = balloonBookings;
        balloonBookings.Attach(new BalloonBookingNavigation(this), PaymentSuccess);
        OnPropertyChanged(nameof(BalloonBookings));
    }

    private sealed class BalloonBookingNavigation(MainViewModel main) : IBalloonBookingNavigation
    {
        public object? CurrentScreen => main.CurrentScreen;

        public void Show(object screen) => main._screenNavigator.SetCurrentScreen(screen);

        public void ShowPos() => main._screenNavigator.ShowPos();

        public void ShowSpecialProducts() => _ = main._screenNavigator.ShowSpecialProductsAsync();
    }
}
