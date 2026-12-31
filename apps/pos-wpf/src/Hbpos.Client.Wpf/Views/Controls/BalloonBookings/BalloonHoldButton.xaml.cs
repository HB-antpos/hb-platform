using System.Windows;
using System.Windows.Controls;
using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>「已充好（按住 2 秒）」；计时和进度都在 <see cref="HoldToConfirmViewModel"/>（DataContext）里。</summary>
public partial class BalloonHoldButton : UserControl
{
    public BalloonHoldButton()
    {
        InitializeComponent();
        IsVisibleChanged += OnIsVisibleChanged;
        DataContextChanged += OnDataContextChanged;
    }

    private HoldToConfirmViewModel? ViewModel => DataContext as HoldToConfirmViewModel;

    private void OnHoldPressed(object sender, RoutedEventArgs e) => ViewModel?.BeginHold();

    // 松开、移出按钮、触点丢失：没按满就回到初始状态；已经按满时会被忽略。
    private void OnHoldReleased(object sender, RoutedEventArgs e) => ViewModel?.CancelHold();

    // 界面收起时可能收不到松开事件，兜底复位。
    private void OnIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (e.NewValue is false)
        {
            ViewModel?.CancelHold();
        }
    }

    // 按住时换成了另一个预定：不能把已经按的时间算到新的那一个头上。
    private void OnDataContextChanged(object sender, DependencyPropertyChangedEventArgs e) =>
        (e.OldValue as HoldToConfirmViewModel)?.CancelHold();
}
