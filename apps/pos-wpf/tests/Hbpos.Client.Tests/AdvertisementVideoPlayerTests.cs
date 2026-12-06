using System.Windows;
using System.Xml.Linq;
using Hbpos.Client.Wpf.Views.Screens;

namespace Hbpos.Client.Tests;

public sealed class AdvertisementVideoPlayerTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("native")]
    [InlineData(" Native ")]
    [InlineData("something-else")]
    public void Native_player_is_the_default(string? value)
    {
        Assert.Equal(AdvertisementVideoPlayerPreference.Native, AdvertisementVideoPlayerFactory.ResolvePreference(value));
    }

    [Theory]
    [InlineData("mediaelement")]
    [InlineData(" MediaElement ")]
    [InlineData("MEDIAELEMENT")]
    public void Environment_variable_can_force_media_element(string value)
    {
        Assert.Equal(AdvertisementVideoPlayerPreference.MediaElement, AdvertisementVideoPlayerFactory.ResolvePreference(value));
    }

    [Fact]
    public void Single_open_failure_keeps_native_player()
    {
        var fallback = new NativeVideoPlayerFallback();

        Assert.False(fallback.RecordOpenFailure());
        Assert.False(fallback.IsDisabled);
    }

    [Fact]
    public void Successful_open_resets_the_failure_streak()
    {
        var fallback = new NativeVideoPlayerFallback();

        fallback.RecordOpenFailure();
        fallback.RecordOpened();
        Assert.False(fallback.RecordOpenFailure());
        Assert.False(fallback.IsDisabled);
    }

    [Fact]
    public void Consecutive_open_failures_switch_to_media_element_once()
    {
        var fallback = new NativeVideoPlayerFallback();

        for (var i = 1; i < NativeVideoPlayerFallback.ConsecutiveOpenFailureLimit; i++)
        {
            Assert.False(fallback.RecordOpenFailure());
        }

        // 刚达到上限这次返回 true（调用方据此记一次日志），之后保持停用、不再重复报告。
        Assert.True(fallback.RecordOpenFailure());
        Assert.True(fallback.IsDisabled);
        Assert.False(fallback.RecordOpenFailure());
        fallback.RecordOpened();
        Assert.True(fallback.IsDisabled);
    }

    [Fact]
    public void Overlay_bounds_are_scaled_to_host_pixels()
    {
        // 右上角 40x40 的按钮，宿主缩放 2.5 倍（Viewbox × DPI）。
        var hole = AdvertisementVideoAirspace.ToHostPixelRect(new Rect(500, 16, 40, 40), 2.5, 1500, 1400);

        Assert.Equal(new Int32Rect(1250, 40, 100, 100), hole);
    }

    [Fact]
    public void Overlay_bounds_are_clipped_to_the_host()
    {
        // 按钮一半伸出宿主右边、上边。
        var hole = AdvertisementVideoAirspace.ToHostPixelRect(new Rect(580, -20, 40, 40), 2, 1200, 800);

        Assert.Equal(new Int32Rect(1160, 0, 40, 40), hole);
    }

    [Theory]
    [InlineData(700, 16, 40, 40)]
    [InlineData(-60, 16, 40, 40)]
    [InlineData(100, 500, 40, 40)]
    public void Overlay_outside_the_host_digs_no_hole(double x, double y, double width, double height)
    {
        Assert.Null(AdvertisementVideoAirspace.ToHostPixelRect(new Rect(x, y, width, height), 2, 1200, 800));
    }

    [Fact]
    public void Empty_or_unscaled_overlay_digs_no_hole()
    {
        Assert.Null(AdvertisementVideoAirspace.ToHostPixelRect(Rect.Empty, 2, 1200, 800));
        Assert.Null(AdvertisementVideoAirspace.ToHostPixelRect(new Rect(10, 10, 40, 40), 0, 1200, 800));
        Assert.Null(AdvertisementVideoAirspace.ToHostPixelRect(new Rect(10, 10, 40, 40), 2, 0, 800));
    }

    [Fact]
    public void Fullscreen_swap_button_stays_above_native_video()
    {
        var xaml = File.ReadAllText(Path.Combine(
            FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Views", "Windows", "CustomerDisplayWindow.xaml"));
        var document = XDocument.Parse(xaml);
        XNamespace presentation = "http://schemas.microsoft.com/winfx/2006/xaml/presentation";
        XNamespace xamlNamespace = "http://schemas.microsoft.com/winfx/2006/xaml";
        XNamespace views = "clr-namespace:Hbpos.Client.Wpf.Views.Screens";

        var button = Assert.Single(
            document.Descendants(presentation + "Button"),
            element => element.Attribute(xamlNamespace + "Name")?.Value == "FullscreenSwapScreensButton");

        // 全屏右上角的互换按钮压在广告区上；视频由原生子窗口播放时必须挖洞，否则按钮被盖住、店员无法互换屏幕。
        Assert.Equal("True", button.Attribute(views + "AdvertisementVideoAirspace.KeepAboveVideo")?.Value);
        Assert.NotNull(button.Attribute(views + "AdvertisementVideoAirspace.CornerRadius"));
    }

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, "hb-platform.sln")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
