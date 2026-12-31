using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Views.Screens;

namespace Hbpos.Client.Tests;

/// <summary>用真实子窗口和假播放器验证客显原生视频的线程分工；会创建窗口，放进串行的 WPF 集合。</summary>
[Collection(WpfViewLifecycleTestCollection.Name)]
public sealed class AdvertisementVideoHostTests
{
    [Fact]
    public void Closing_native_player_does_not_wait_for_a_slow_shutdown()
    {
        RunInSta(() =>
        {
            var session = new FakeVideoSession();
            var host = new NativeAdvertisementVideoHost(Colors.White, 0, new AdvertisementVideoThread(), notify =>
            {
                session.Notify = notify;
                return session;
            });
            var opened = 0;
            host.Opened += (_, _) => opened++;
            using var source = new HwndSource(new HwndSourceParameters("advertisement-video-test", 200, 100) { WindowStyle = 0 });
            var container = new Border { Child = host };
            source.RootVisual = container;
            host.Play(new Uri("https://example.test/ad.mp4"));
            PumpUntil(() => session.Hwnd != IntPtr.Zero);

            session.Notify!(new NativeVideoEvent(NativeVideoEventKind.Opened, TimeSpan.FromSeconds(11), 1080, 1920));
            PumpUntil(() => opened == 1);
            Assert.Equal(TimeSpan.FromSeconds(11), host.NaturalDuration);
            Assert.Equal((1080, 1920), (host.NaturalVideoWidth, host.NaturalVideoHeight));
            Assert.Equal(Visibility.Visible, host.Visibility);

            // 收银回归：以前 Close 在主界面线程等播放器收尾，每单首件扫码和付款收尾都卡约 0.25 秒。
            // 假播放器在放行前永远关不完；Close 若会等待，这里会一直卡到超时失败。
            host.Close();
            container.Child = null;
            Assert.Equal(Visibility.Hidden, host.Visibility);
            Assert.True(session.ShutdownStarted.Wait(AsyncTestWaitSupport.DefaultTimeout));
            Assert.NotEqual(Environment.CurrentManagedThreadId, session.ShutdownThreadId);
            // 播放器没关完之前子窗口必须还在，否则它会往已销毁的窗口呈现。
            Assert.True(IsWindow(session.Hwnd));

            // 关闭后才到的事件已经过时，不能再触发。
            session.Notify(new NativeVideoEvent(NativeVideoEventKind.Opened));
            session.AllowShutdown.Set();
            PumpUntil(() => !IsWindow(session.Hwnd));
            Assert.Equal(1, opened);
            Assert.False(session.ShutdownTimedOut);
        });
    }

    [Fact]
    public void Video_closed_before_it_opens_is_never_started()
    {
        RunInSta(() =>
        {
            var videoThread = new AdvertisementVideoThread();
            using var previousStillClosing = new ManualResetEventSlim();
            videoThread.Post(() => previousStillClosing.Wait(AsyncTestWaitSupport.DefaultTimeout));
            var session = new FakeVideoSession();
            session.AllowShutdown.Set();
            var created = false;
            var host = new NativeAdvertisementVideoHost(Colors.White, 0, videoThread, _ =>
            {
                created = true;
                return session;
            });
            using var source = new HwndSource(new HwndSourceParameters("advertisement-video-test", 200, 100) { WindowStyle = 0 });
            source.RootVisual = new Border { Child = host };
            host.Play(new Uri("https://example.test/ad.mp4"));
            PumpUntil(() => created);

            host.Close();
            previousStillClosing.Set();
            PumpUntil(() => session.ShutdownStarted.IsSet);

            Assert.Equal(IntPtr.Zero, session.Hwnd);
        });
    }

    [Fact]
    public void Next_video_opens_after_the_previous_player_never_finishes_closing()
    {
        RunInSta(() =>
        {
            var threads = new AdvertisementVideoThreadProvider(TimeSpan.Zero);
            using var source = new HwndSource(new HwndSourceParameters("advertisement-video-test", 200, 100) { WindowStyle = 0 });
            var container = new Border();
            source.RootVisual = container;
            var stuck = new FakeVideoSession();
            var stuckHost = new NativeAdvertisementVideoHost(Colors.White, 0, threads.Current, _ => stuck);
            container.Child = stuckHost;
            stuckHost.Play(new Uri("https://example.test/stuck.mp4"));
            PumpUntil(() => stuck.Hwnd != IntPtr.Zero);
            stuckHost.Close();
            container.Child = null;
            Assert.True(stuck.ShutdownStarted.Wait(AsyncTestWaitSupport.DefaultTimeout));

            Assert.Contains($"stuckAction={nameof(NativeAdvertisementVideoHost.Close)} running=True", threads.ReplaceIfStuck());
            var next = new FakeVideoSession();
            next.AllowShutdown.Set();
            var nextHost = new NativeAdvertisementVideoHost(Colors.White, 0, threads.Current, _ => next);
            container.Child = nextHost;
            nextHost.Play(new Uri("https://example.test/next.mp4"));

            // 上一个播放器仍卡在关闭里，下一条也必须能开始。
            PumpUntil(() => next.Hwnd != IntPtr.Zero);
            Assert.True(IsWindow(stuck.Hwnd));

            stuck.AllowShutdown.Set();
            PumpUntil(() => !IsWindow(stuck.Hwnd));
            nextHost.Close();
            container.Child = null;
            PumpUntil(() => !IsWindow(next.Hwnd));
        });
    }

    private sealed class FakeVideoSession : INativeVideoSession
    {
        private long _hwnd;

        public Action<NativeVideoEvent>? Notify { get; set; }

        public ManualResetEventSlim ShutdownStarted { get; } = new();

        public ManualResetEventSlim AllowShutdown { get; } = new();

        public int ShutdownThreadId { get; private set; }

        public bool ShutdownTimedOut { get; private set; }

        public IntPtr Hwnd => new(Interlocked.Read(ref _hwnd));

        public TimeSpan Position => TimeSpan.Zero;

        public void Start(string url, IntPtr hwnd, uint borderColorRef) => Interlocked.Exchange(ref _hwnd, hwnd.ToInt64());

        public void Refresh()
        {
        }

        public void Shutdown()
        {
            ShutdownThreadId = Environment.CurrentManagedThreadId;
            ShutdownStarted.Set();
            ShutdownTimedOut = !AllowShutdown.Wait(AsyncTestWaitSupport.DefaultTimeout);
        }
    }

    private static void PumpUntil(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow + AsyncTestWaitSupport.DefaultTimeout;
        while (!condition())
        {
            Assert.True(DateTime.UtcNow < deadline, "等待客显视频状态超时。");
            Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.Background);
            Thread.Sleep(5);
        }
    }

    private static void RunInSta(Action action)
    {
        Exception? failure = null;
        var thread = new Thread(() =>
        {
            try
            {
                action();
            }
            catch (Exception ex)
            {
                failure = ex;
            }
            finally
            {
                Dispatcher.CurrentDispatcher.InvokeShutdown();
            }
        })
        {
            IsBackground = true
        };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        Assert.True(thread.Join(AsyncTestWaitSupport.DefaultTimeout * 3), "STA 测试线程没有按时结束。");
        if (failure is not null)
        {
            ExceptionDispatchInfo.Capture(failure).Throw();
        }
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindow(IntPtr hwnd);
}
