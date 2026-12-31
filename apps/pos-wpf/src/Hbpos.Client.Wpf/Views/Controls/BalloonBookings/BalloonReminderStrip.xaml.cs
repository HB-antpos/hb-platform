using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>正在收银时底部的充气预定提示条；全部状态来自 <c>BalloonReminderViewModel</c>（DataContext）。</summary>
public partial class BalloonReminderStrip : UserControl
{
    public BalloonReminderStrip()
    {
        InitializeComponent();
    }
}
