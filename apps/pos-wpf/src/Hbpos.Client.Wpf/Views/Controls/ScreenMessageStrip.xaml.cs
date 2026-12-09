using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>底部状态栏上的收银屏消息条；全部展示状态来自 <c>ScreenMessageViewModel</c>（DataContext）。</summary>
public partial class ScreenMessageStrip : UserControl
{
    public ScreenMessageStrip()
    {
        InitializeComponent();
    }
}
