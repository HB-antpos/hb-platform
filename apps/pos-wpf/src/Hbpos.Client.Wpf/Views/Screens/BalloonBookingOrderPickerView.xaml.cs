using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Screens;

/// <summary>选一张已付款的订单来登记充气预定；全部状态来自 <c>BalloonBookingOrderPickerViewModel</c>（DataContext）。</summary>
public partial class BalloonBookingOrderPickerView : UserControl
{
    public BalloonBookingOrderPickerView()
    {
        InitializeComponent();
    }
}
