using System.Windows;
using System.Windows.Threading;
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

    [Fact]
    public async Task Video_thread_runs_actions_in_order_without_blocking_the_caller()
    {
        var thread = new AdvertisementVideoThread();
        using var release = new ManualResetEventSlim();
        var order = new List<string>();
        var threadIds = new HashSet<int>();
        var done = new TaskCompletionSource<ApartmentState>(TaskCreationOptions.RunContinuationsAsynchronously);

        thread.Post(() =>
        {
            release.Wait(AsyncTestWaitSupport.DefaultTimeout);
            threadIds.Add(Environment.CurrentManagedThreadId);
            order.Add("close-previous");
        });
        // 前一个动作还卡着时 Post 也必须立刻返回；若会等待，这里走不到 release.Set()。
        thread.Post(() => throw new InvalidOperationException("one failing advertisement must not stop the thread"));
        thread.Post(() =>
        {
            threadIds.Add(Environment.CurrentManagedThreadId);
            order.Add("open-next");
            done.SetResult(Thread.CurrentThread.GetApartmentState());
        });
        Assert.False(done.Task.IsCompleted);
        release.Set();

        Assert.Equal(ApartmentState.STA, await done.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout));
        Assert.Equal(["close-previous", "open-next"], order);
        Assert.Single(threadIds);
    }

    [Fact]
    public async Task Video_thread_does_not_start_the_next_action_while_the_current_one_pumps_messages()
    {
        var thread = new AdvertisementVideoThread();
        var order = new List<string>();
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        thread.Post(() =>
        {
            order.Add("close-begin");
            thread.Post(() =>
            {
                order.Add("open-next");
                done.SetResult();
            });
            // 模拟播放器关闭时在内部继续处理消息：优先级更低的退出请求执行到时，上面排队的动作一定已经被分发过。
            var frame = new DispatcherFrame();
            Dispatcher.CurrentDispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() => frame.Continue = false));
            Dispatcher.PushFrame(frame);
            order.Add("close-end");
        });

        await done.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        Assert.Equal(["close-begin", "close-end", "open-next"], order);
    }

    [Fact]
    public async Task Stuck_video_thread_is_replaced_and_still_cleans_up_when_it_recovers()
    {
        // 线上回归：一条视频卡死后，后面的打开、关闭全排在它后面，客显视频直到重启收银程序才恢复。
        var threads = new AdvertisementVideoThreadProvider(TimeSpan.Zero);
        var stuckThread = threads.Current;
        using var release = new ManualResetEventSlim();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cleanedUp = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        stuckThread.Post(() =>
        {
            started.SetResult();
            release.Wait(AsyncTestWaitSupport.DefaultTimeout);
        }, "stuck-open");
        stuckThread.Post(cleanedUp.SetResult, "queued-close");
        await started.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);

        var detail = threads.ReplaceIfStuck();

        Assert.NotNull(detail);
        Assert.Contains("stuckAction=stuck-open running=True", detail);
        Assert.Contains($"replacement=1/{AdvertisementVideoThreadProvider.MaxReplacements}", detail);
        Assert.NotSame(stuckThread, threads.Current);
        var openedNext = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        threads.Current.Post(openedNext.SetResult);
        await openedNext.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        Assert.False(cleanedUp.Task.IsCompleted);

        // 旧线程后来恢复了：排着的关闭动作仍要做完，否则播放器和子窗口漏清理。
        release.Set();
        await cleanedUp.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
    }

    [Fact]
    public async Task Video_thread_is_kept_while_idle_or_still_within_the_threshold()
    {
        // 收银机休眠醒来时线程是空闲的：没有没做完的动作就不算卡死，阈值为 0 也不能换。
        var idle = new AdvertisementVideoThreadProvider(TimeSpan.Zero);
        Assert.Null(idle.ReplaceIfStuck());
        var idleThread = idle.Current;
        var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        idleThread.Post(done.SetResult);
        await done.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        await AsyncTestWaitSupport.WaitUntilAsync(() => idleThread.DescribeStuckAction(TimeSpan.Zero) is null);
        Assert.Null(idle.ReplaceIfStuck());
        Assert.Same(idleThread, idle.Current);

        // 正常关闭播放器约 0.25 秒，没到阈值不能换。
        var busy = new AdvertisementVideoThreadProvider(TimeSpan.FromHours(1));
        var busyThread = busy.Current;
        using var release = new ManualResetEventSlim();
        busyThread.Post(() => release.Wait(AsyncTestWaitSupport.DefaultTimeout));
        Assert.Null(busy.ReplaceIfStuck());
        Assert.Same(busyThread, busy.Current);
        release.Set();
    }

    [Fact]
    public void Video_thread_replacements_are_capped_per_process()
    {
        // 每条弃用的线程都占着没释放的解码器，不能无限换；到上限后由原来的「连续打不开」规则回退 MediaElement。
        var threads = new AdvertisementVideoThreadProvider(TimeSpan.Zero);
        using var release = new ManualResetEventSlim();
        for (var i = 0; i < AdvertisementVideoThreadProvider.MaxReplacements; i++)
        {
            threads.Current.Post(() => release.Wait(AsyncTestWaitSupport.DefaultTimeout));
            Assert.NotNull(threads.ReplaceIfStuck());
        }

        var last = threads.Current;
        last.Post(() => release.Wait(AsyncTestWaitSupport.DefaultTimeout));
        Assert.Null(threads.ReplaceIfStuck());
        Assert.Same(last, threads.Current);
        release.Set();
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
