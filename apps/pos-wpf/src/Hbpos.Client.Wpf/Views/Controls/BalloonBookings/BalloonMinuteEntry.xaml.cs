using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>输入 0–59 分的整页小键盘；全部状态来自 <c>BalloonPickupPickerViewModel</c>（DataContext）。</summary>
public partial class BalloonMinuteEntry : UserControl
{
    public BalloonMinuteEntry()
    {
        InitializeComponent();
    }
}
