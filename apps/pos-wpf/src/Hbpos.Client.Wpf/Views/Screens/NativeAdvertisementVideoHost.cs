using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;

namespace Hbpos.Client.Wpf.Views.Screens;

/// <summary>
/// 客显视频广告的原生播放器：在 WPF 里嵌一个子窗口，由 Media Foundation（MFPlay / EVR）用显卡解码并直接呈现到子窗口。
/// 视频帧完全不经过 WPF 合成，客显窗口在副屏也能保持硬件渲染，不必为播视频把整窗切成软件渲染（那会占满一个 CPU 核）。
/// 代价是子窗口盖在 WPF 内容之上（airspace）：视频上不再叠 18% 暗色遮罩；压在广告区上、需要露出来的 WPF 元素
/// 要标记 <see cref="AdvertisementVideoAirspace"/>.KeepAboveVideo，子窗口会按它的形状挖洞。
/// 子窗口归主界面线程，播放器（<see cref="INativeVideoSession"/>）归 <see cref="AdvertisementVideoThread"/>，
/// 主界面线程不等播放器打开或关闭，切换广告不会卡住收银。
/// 每条视频新建一个实例、播完 <see cref="Close"/>，与 MediaElement 的用法一致。
/// </summary>
internal sealed class NativeAdvertisementVideoHost : HwndHost, IAdvertisementVideoPlayer
{
    private const int WmPaint = 0x000F;
    private const int WmEraseBackground = 0x0014;
    private const int WmSize = 0x0005;
    private const int WsChild = 0x40000000;
    private const int WsVisible = 0x10000000;
    private const int WsClipSiblings = 0x04000000;
    private const int WsClipChildren = 0x02000000;
    private const int RgnDiff = 4;

    private readonly AdvertisementVideoThread _videoThread;
    private readonly Func<Action<NativeVideoEvent>, INativeVideoSession> _createSession;
    private readonly uint _backgroundColorRef;
    private readonly double _cornerRadius;
    private IntPtr _hwnd;
    private IntPtr _backgroundBrush;
    private INativeVideoSession? _session;
    private Uri? _pendingSource;
    private bool _opened;
    private bool _failed;
    // 视频线程也会读，用来跳过还没来得及打开的视频。
    private volatile bool _closed;
    private Rect? _lastBounds;
    private readonly List<UIElement> _overlays = [];

    public NativeAdvertisementVideoHost(Color background, double cornerRadius)
        : this(background, cornerRadius, AdvertisementVideoPlayerFactory.VideoThreads.Current, static notify => new MfpVideoSession(notify))
    {
    }

    internal NativeAdvertisementVideoHost(
        Color background,
        double cornerRadius,
        AdvertisementVideoThread videoThread,
        Func<Action<NativeVideoEvent>, INativeVideoSession> createSession)
    {
        _videoThread = videoThread;
        _createSession = createSession;
        _backgroundColorRef = (uint)(background.R | (background.G << 8) | (background.B << 16));
        _cornerRadius = cornerRadius;
        // 媒体打开前先隐藏子窗口：新建的子窗口在第一次自绘前会被合成成黑色，切换视频时会闪一下黑。
        // 隐藏期间露出的是 WPF 广告面板本身的底色，和 MediaElement 切换时的观感一致。
        Visibility = Visibility.Hidden;
        Loaded += HostLoaded;
        Unloaded += HostUnloaded;
    }

    /// <summary>本机缺少 MFPlay（精简版系统等）时为 true，此后改用 MediaElement。</summary>
    public static bool IsUnavailable => MfpVideoSession.IsUnavailable;

    public event EventHandler? Opened;

    public event EventHandler? Ended;

    public event EventHandler<Exception?>? Failed;

    public UIElement Element => this;

    public bool RendersOutsideWpfComposition => true;

    public TimeSpan? NaturalDuration { get; private set; }

    public TimeSpan Position => _session?.Position ?? TimeSpan.Zero;

    public int NaturalVideoWidth { get; private set; }

    public int NaturalVideoHeight { get; private set; }

    public void Play(Uri source)
    {
        _pendingSource = source;
        if (_hwnd != IntPtr.Zero)
        {
            StartPlayer();
        }
    }

    /// <summary>立即返回：先隐藏子窗口，播放器在视频线程上关闭，关完再回主界面线程销毁子窗口。</summary>
    public void Close()
    {
        if (_closed)
        {
            return;
        }

        _closed = true;
        _pendingSource = null;
        // 先隐藏再关播放器：关闭过程中 EVR 同样可能把子窗口刷黑。
        Visibility = Visibility.Hidden;
        _opened = false;
        // HwndHost 移出可视树后子窗口只会被挪到隐藏的停放窗口，必须 Dispose 才会真正销毁。
        if (_session is not { } session)
        {
            Dispose();
            return;
        }

        _session = null;
        _videoThread.Post(() =>
        {
            try
            {
                session.Shutdown();
            }
            finally
            {
                // 播放器可能还在往子窗口呈现，要等它关完才能销毁窗口；销毁必须回到创建窗口的主界面线程。
                Dispatcher.BeginInvoke(new Action(Dispose));
            }
        });
    }

    protected override HandleRef BuildWindowCore(HandleRef hwndParent)
    {
        _backgroundBrush = CreateSolidBrush(_backgroundColorRef);
        _hwnd = CreateWindowEx(
            0,
            "static",
            string.Empty,
            WsChild | WsVisible | WsClipSiblings | WsClipChildren,
            0,
            0,
            0,
            0,
            hwndParent.Handle,
            IntPtr.Zero,
            IntPtr.Zero,
            IntPtr.Zero);
        if (_pendingSource is not null && !_closed)
        {
            // 布局还没把子窗口建出来时调用了 Play：等窗口建好再开播放器。
            Dispatcher.BeginInvoke(new Action(StartPlayer));
        }

        return new HandleRef(this, _hwnd);
    }

    protected override void DestroyWindowCore(HandleRef hwnd)
    {
        DetachOverlays();
        _closed = true;
        if (_session is { } session)
        {
            // 没走 Close 就销毁（主界面线程退出时 HwndHost 自行清理）：同样只投递，不等播放器收尾。
            _session = null;
            _videoThread.Post(session.Shutdown);
        }

        DestroyWindow(hwnd.Handle);
        _hwnd = IntPtr.Zero;
        if (_backgroundBrush != IntPtr.Zero)
        {
            DeleteObject(_backgroundBrush);
            _backgroundBrush = IntPtr.Zero;
        }
    }

    protected override IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        switch (msg)
        {
            case WmEraseBackground:
                // 背景统一在 WM_PAINT 里画，避免视频播放中被擦成底色闪一下。
                handled = true;
                return new IntPtr(1);
            case WmPaint:
                var dc = BeginPaint(hwnd, out var paint);
                if (!_opened)
                {
                    FillRect(dc, ref paint.rcPaint, _backgroundBrush);
                }

                EndPaint(hwnd, ref paint);
                if (_opened)
                {
                    RefreshVideo();
                }

                handled = true;
                return IntPtr.Zero;
            case WmSize:
                RefreshVideo();
                break;
        }

        return base.WndProc(hwnd, msg, wParam, lParam, ref handled);
    }

    protected override void OnWindowPositionChanged(Rect rcBoundingBox)
    {
        base.OnWindowPositionChanged(rcBoundingBox);
        _lastBounds = rcBoundingBox;
        UpdateWindowRegion();
        RefreshVideo();
    }

    private void HostLoaded(object sender, RoutedEventArgs e)
    {
        DetachOverlays();
        if (Window.GetWindow(this) is { } window)
        {
            CollectOverlays(window, _overlays);
        }

        foreach (var overlay in _overlays)
        {
            overlay.IsVisibleChanged += OverlayIsVisibleChanged;
        }

        UpdateWindowRegion();
    }

    private void HostUnloaded(object sender, RoutedEventArgs e)
    {
        DetachOverlays();
    }

    private void OverlayIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        UpdateWindowRegion();
    }

    private void DetachOverlays()
    {
        foreach (var overlay in _overlays)
        {
            overlay.IsVisibleChanged -= OverlayIsVisibleChanged;
        }

        _overlays.Clear();
    }

    private static void CollectOverlays(DependencyObject parent, List<UIElement> overlays)
    {
        var count = VisualTreeHelper.GetChildrenCount(parent);
        for (var i = 0; i < count; i++)
        {
            var child = VisualTreeHelper.GetChild(parent, i);
            if (child is UIElement element && AdvertisementVideoAirspace.GetKeepAboveVideo(element))
            {
                overlays.Add(element);
                continue;
            }

            CollectOverlays(child, overlays);
        }
    }

    /// <summary>
    /// 子窗口区域 = 广告面板圆角矩形，再挖掉压在上面、需要露出来的 WPF 元素（如全屏时右上角的互换按钮）。
    /// 像素 = DIP × 当前缩放（含客显 Viewbox 与系统 DPI）。
    /// </summary>
    private void UpdateWindowRegion()
    {
        if (_hwnd == IntPtr.Zero || _lastBounds is not { Width: > 0, Height: > 0 } bounds || ActualWidth <= 0)
        {
            return;
        }

        var scale = bounds.Width / ActualWidth;
        var diameter = (int)Math.Round(_cornerRadius * scale * 2d);
        var width = (int)Math.Round(bounds.Width);
        var height = (int)Math.Round(bounds.Height);
        var region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
        foreach (var overlay in _overlays)
        {
            if (!overlay.IsVisible)
            {
                continue;
            }

            Rect overlayBounds;
            try
            {
                overlayBounds = overlay.TransformToVisual(this).TransformBounds(new Rect(overlay.RenderSize));
            }
            catch (InvalidOperationException)
            {
                // 元素和宿主暂时不在同一棵可视树里（窗口切换中），这次不挖。
                continue;
            }

            if (AdvertisementVideoAirspace.ToHostPixelRect(overlayBounds, scale, width, height) is not { } hole)
            {
                continue;
            }

            var holeDiameter = (int)Math.Round(AdvertisementVideoAirspace.GetCornerRadius(overlay) * scale * 2d);
            var holeRegion = CreateRoundRectRgn(hole.X, hole.Y, hole.X + hole.Width + 1, hole.Y + hole.Height + 1, holeDiameter, holeDiameter);
            CombineRgn(region, region, holeRegion, RgnDiff);
            DeleteObject(holeRegion);
        }

        // 成功后区域归系统所有，不能再删。
        if (SetWindowRgn(_hwnd, region, true) == 0)
        {
            DeleteObject(region);
        }
    }

    private void StartPlayer()
    {
        if (_closed || _hwnd == IntPtr.Zero || _pendingSource is not { } source || _session is not null)
        {
            return;
        }

        var session = _createSession(PostPlayerEvent);
        _session = session;
        var url = source.IsFile ? source.LocalPath : source.AbsoluteUri;
        var hwnd = _hwnd;
        _videoThread.Post(() =>
        {
            // 排队期间已经关闭（顾客刚扫了第一件商品等），不必再打开。
            if (!_closed)
            {
                session.Start(url, hwnd, _backgroundColorRef);
            }
        });
    }

    /// <summary>重画当前帧；只投递给视频线程，不等它画完。</summary>
    private void RefreshVideo()
    {
        if (_session is { } session)
        {
            _videoThread.Post(session.Refresh);
        }
    }

    /// <summary>视频线程上触发，转回主界面线程处理；不等待，两条线程不会互相卡住。</summary>
    private void PostPlayerEvent(NativeVideoEvent playerEvent)
    {
        Dispatcher.BeginInvoke(new Action(() => HandlePlayerEvent(playerEvent)));
    }

    private void HandlePlayerEvent(NativeVideoEvent playerEvent)
    {
        if (_closed)
        {
            return;
        }

        switch (playerEvent.Kind)
        {
            case NativeVideoEventKind.Opened:
                _opened = true;
                NaturalDuration = playerEvent.Duration;
                NaturalVideoWidth = playerEvent.Width;
                NaturalVideoHeight = playerEvent.Height;
                Visibility = Visibility.Visible;
                RefreshVideo();
                Opened?.Invoke(this, EventArgs.Empty);
                break;
            case NativeVideoEventKind.Ended:
                // 播完后 EVR 会把整个子窗口刷成黑色，而调用方要等 UI 线程空闲才切下一条（忙时一两百毫秒），
                // 先隐藏子窗口，空档期间露出面板底色，避免每条视频结尾闪黑。
                Visibility = Visibility.Hidden;
                Ended?.Invoke(this, EventArgs.Empty);
                break;
            case NativeVideoEventKind.Failed when !_failed:
                _failed = true;
                Failed?.Invoke(this, playerEvent.Exception);
                break;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PaintStruct
    {
        public IntPtr hdc;
        public int fErase;
        public NativeRect rcPaint;
        public int fRestore;
        public int fIncUpdate;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)]
        public byte[] rgbReserved;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateWindowEx(int exStyle, string className, string windowName, int style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);

    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern IntPtr BeginPaint(IntPtr hwnd, out PaintStruct paint);

    [DllImport("user32.dll")]
    private static extern bool EndPaint(IntPtr hwnd, ref PaintStruct paint);

    [DllImport("user32.dll")]
    private static extern int FillRect(IntPtr dc, ref NativeRect rect, IntPtr brush);

    [DllImport("user32.dll")]
    private static extern int SetWindowRgn(IntPtr hwnd, IntPtr region, [MarshalAs(UnmanagedType.Bool)] bool redraw);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom, int widthEllipse, int heightEllipse);

    [DllImport("gdi32.dll")]
    private static extern int CombineRgn(IntPtr destination, IntPtr source1, IntPtr source2, int mode);

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateSolidBrush(uint color);

    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr handle);
}
