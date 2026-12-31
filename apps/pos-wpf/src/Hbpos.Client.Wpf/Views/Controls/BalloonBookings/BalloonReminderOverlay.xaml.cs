using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>充气预定到点的大弹窗；全部状态来自 <c>BalloonReminderViewModel</c>（DataContext）。</summary>
public partial class BalloonReminderOverlay : UserControl
{
    public BalloonReminderOverlay()
    {
        InitializeComponent();
    }
}
