using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>延后、取消、改取货时间和「没打印出来」共用的卡片；全部状态来自 <c>BalloonBookingActionViewModel</c>（DataContext）。</summary>
public partial class BalloonBookingActionCard : UserControl
{
    public BalloonBookingActionCard()
    {
        InitializeComponent();
    }
}
