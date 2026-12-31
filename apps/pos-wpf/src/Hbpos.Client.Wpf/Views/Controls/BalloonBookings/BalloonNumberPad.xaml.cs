using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>充气预定的数字键盘；只把按键转给 <see cref="KeyCommand"/>，不保存输入内容。</summary>
public partial class BalloonNumberPad : UserControl
{
    public static readonly DependencyProperty KeyCommandProperty = DependencyProperty.Register(
        nameof(KeyCommand),
        typeof(ICommand),
        typeof(BalloonNumberPad));

    public BalloonNumberPad()
    {
        InitializeComponent();
    }

    public ICommand? KeyCommand
    {
        get => (ICommand?)GetValue(KeyCommandProperty);
        set => SetValue(KeyCommandProperty, value);
    }
}
