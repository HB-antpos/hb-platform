using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using Hbpos.Client.Wpf.Views.Controls;

namespace Hbpos.Client.Tests;

/// <summary>
/// 收银屏消息条真实排版一遍：点得到的区域要盖满整条底部状态栏，文字再长也不能把「查看」挤出去。
/// 只能在 Windows 上运行。
/// </summary>
[Collection(WpfViewLifecycleTestCollection.Name)]
public sealed class ScreenMessageStripRuntimeTests(PaymentViewRuntimeStaTestHost host)
{
    // 主窗口底部状态栏的高度。
    private const double StatusBarHeight = 42;

    [Theory]
    [InlineData(1080)]
    [InlineData(1366)]
    public Task Strip_fills_the_whole_status_bar_and_keeps_the_view_button_visible(double width) => host.RunAsync(_ =>
    {
        var texts = new StripTexts(
            StripTitleText: "Message",
            StripSenderText: "Alexandria Montgomery-Fitzgerald 14:05",
            StripBodyText: string.Join(' ', Enumerable.Repeat("Please keep one person at the back door for the delivery.", 6)),
            StripStatusText: "3 images · not confirmed for 12 minutes",
            StripActionText: "View",
            HasImages: true);
        var strip = new ScreenMessageStrip { DataContext = texts };
        // 字体和模板第二次排版才稳定。
        PaymentViewRuntimeStaTestHost.Realize(strip, width, StatusBarHeight);
        PaymentViewRuntimeStaTestHost.Realize(strip, width, StatusBarHeight);

        var button = Assert.Single(
            PaymentViewRuntimeStaTestHost.FindVisualDescendants<Button>(strip),
            element => AutomationProperties.GetAutomationId(element) == "ScreenMessageStripButton");
        var bounds = BoundsIn(strip, button);
        Assert.Equal(0, bounds.Top, 0.5);
        Assert.Equal(StatusBarHeight, bounds.Height, 0.5);
        Assert.Equal(width, bounds.Width, 0.5);

        var action = Assert.Single(
            PaymentViewRuntimeStaTestHost.FindVisualDescendants<TextBlock>(strip),
            element => element.Text == texts.StripActionText);
        var actionBounds = BoundsIn(strip, action);
        Assert.True(actionBounds.Width > 0 && actionBounds.Right <= width, $"「查看」{actionBounds} 被挤出了屏幕。");
        return Task.CompletedTask;
    });

    private static Rect BoundsIn(FrameworkElement root, FrameworkElement element) =>
        element.TransformToAncestor(root).TransformBounds(new Rect(element.RenderSize));

    /// <summary>消息条只读这几个文字；点击命令与高度无关，不需要整个 ViewModel。</summary>
    private sealed record StripTexts(
        string StripTitleText,
        string StripSenderText,
        string StripBodyText,
        string StripStatusText,
        string StripActionText,
        bool HasImages);
}
