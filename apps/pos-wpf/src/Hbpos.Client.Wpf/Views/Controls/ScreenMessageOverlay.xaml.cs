using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Wpf.Views.Controls;

/// <summary>
/// 收银屏消息大卡片；全部展示状态来自 <see cref="ScreenMessageViewModel"/>（DataContext）。
/// 这里只做两件纯界面的事：把确认按钮的按下 / 松开转发给 ViewModel 计时；把「确认后告诉发送人」拆成普通段与加粗段。
/// 卡片出现时不抢键盘焦点，扫码照常进购物车。
/// </summary>
public partial class ScreenMessageOverlay : UserControl
{
    /// <summary>把一组文字段落写进 TextBlock：强调段（姓名、设备编号）加粗并用正文色。</summary>
    public static readonly DependencyProperty SegmentsProperty = DependencyProperty.RegisterAttached(
        "Segments",
        typeof(IEnumerable<ScreenMessageTextSegment>),
        typeof(ScreenMessageOverlay),
        new PropertyMetadata(null, OnSegmentsChanged));

    public ScreenMessageOverlay()
    {
        InitializeComponent();
        IsVisibleChanged += OnIsVisibleChanged;
    }

    private ScreenMessageViewModel? ViewModel => DataContext as ScreenMessageViewModel;

    public static void SetSegments(TextBlock element, IEnumerable<ScreenMessageTextSegment>? value) =>
        element.SetValue(SegmentsProperty, value);

    public static IEnumerable<ScreenMessageTextSegment>? GetSegments(TextBlock element) =>
        (IEnumerable<ScreenMessageTextSegment>?)element.GetValue(SegmentsProperty);

    private static void OnSegmentsChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is not TextBlock textBlock)
        {
            return;
        }

        textBlock.Inlines.Clear();
        if (e.NewValue is not IEnumerable<ScreenMessageTextSegment> segments)
        {
            return;
        }

        foreach (var segment in segments)
        {
            var run = new Run(segment.Text);
            if (segment.IsEmphasis)
            {
                run.FontWeight = FontWeights.SemiBold;
                // 跟随当前配色的正文色，切换配色时自动更新。
                run.SetResourceReference(TextElement.ForegroundProperty, "PosTextBrush");
            }

            textBlock.Inlines.Add(run);
        }
    }

    // 鼠标左键 / 手指按下：开始 2 秒计时（计时和进度都在 ViewModel 里）。
    private void OnHoldPressed(object sender, RoutedEventArgs e) => ViewModel?.BeginHold();

    // 松开、移出按钮、触点丢失：没按满就回到初始状态；已经按满时 ViewModel 会忽略。
    private void OnHoldReleased(object sender, RoutedEventArgs e) => ViewModel?.CancelHold();

    private void OnIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (e.NewValue is false)
        {
            // 卡片收起时按钮可能收不到松开事件，这里兜底复位。
            ViewModel?.CancelHold();
        }
    }
}
