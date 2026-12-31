using System.Windows.Controls;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>填姓名、备注和搜索的屏幕键盘；全部状态来自 <c>BalloonTextKeyboardViewModel</c>（DataContext）。</summary>
public partial class BalloonTextKeyboard : UserControl
{
    public BalloonTextKeyboard()
    {
        InitializeComponent();
    }
}
