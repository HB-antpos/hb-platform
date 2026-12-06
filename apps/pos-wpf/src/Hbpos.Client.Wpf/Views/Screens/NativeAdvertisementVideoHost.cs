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
    private const int MfpEventTypeMediaItemSet = 6;
    private const int MfpEventTypeError = 10;
    private const int MfpEventTypePlaybackEnded = 11;
    private const int RgnDiff = 4;

    private static bool s_unavailable;

    private readonly uint _backgroundColorRef;
    private readonly double _cornerRadius;
    private IntPtr _hwnd;
    private IntPtr _backgroundBrush;
    private IMFPMediaPlayer? _player;
    private MfpMediaPlayerCallback? _callback;
    private IntPtr _callbackPointer;
    private Uri? _pendingSource;
    private bool _opened;
    private bool _failed;
    private bool _closed;
    private Rect? _lastBounds;
    private readonly List<UIElement> _overlays = [];

    public NativeAdvertisementVideoHost(Color background, double cornerRadius)
    {
        _backgroundColorRef = (uint)(background.R | (background.G << 8) | (background.B << 16));
        _cornerRadius = cornerRadius;
        // 媒体打开前先隐藏子窗口：新建的子窗口在第一次自绘前会被合成成黑色，切换视频时会闪一下黑。
        // 隐藏期间露出的是 WPF 广告面板本身的底色，和 MediaElement 切换时的观感一致。
        Visibility = Visibility.Hidden;
        Loaded += HostLoaded;
        Unloaded += HostUnloaded;
    }

    /// <summary>本机缺少 MFPlay（精简版系统等）时为 true，此后改用 MediaElement。</summary>
    public static bool IsUnavailable => s_unavailable;

    public event EventHandler? Opened;

    public event EventHandler? Ended;

    public event EventHandler<Exception?>? Failed;

    public UIElement Element => this;

    public bool RendersOutsideWpfComposition => true;

    public TimeSpan? NaturalDuration => ReadTime(static (IMFPMediaPlayer p, ref Guid type, IntPtr value) => p.GetDuration(ref type, value));

    public TimeSpan Position => ReadTime(static (IMFPMediaPlayer p, ref Guid type, IntPtr value) => p.GetPosition(ref type, value)) ?? TimeSpan.Zero;

    public int NaturalVideoWidth => ReadNativeSize().Width;

    public int NaturalVideoHeight => ReadNativeSize().Height;

    public void Play(Uri source)
    {
        _pendingSource = source;
        if (_hwnd != IntPtr.Zero)
        {
            StartPlayer();
        }
    }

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
        ShutdownPlayer();
        // HwndHost 移出可视树后子窗口只会被挪到隐藏的停放窗口，必须 Dispose 才会真正销毁。
        Dispose();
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
            // 布局还没把子窗口建出来时调用了 Play：等窗口建好再开播放器，失败照常走 Failed 事件。
            Dispatcher.BeginInvoke(new Action(StartPlayer));
        }

        return new HandleRef(this, _hwnd);
    }

    protected override void DestroyWindowCore(HandleRef hwnd)
    {
        DetachOverlays();
        ShutdownPlayer();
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
                if (_player is { } player && _opened)
                {
                    player.UpdateVideo();
                }
                else
                {
                    FillRect(dc, ref paint.rcPaint, _backgroundBrush);
                }

                EndPaint(hwnd, ref paint);
                handled = true;
                return IntPtr.Zero;
            case WmSize:
                _player?.UpdateVideo();
                break;
        }

        return base.WndProc(hwnd, msg, wParam, lParam, ref handled);
    }

    protected override void OnWindowPositionChanged(Rect rcBoundingBox)
    {
        base.OnWindowPositionChanged(rcBoundingBox);
        _lastBounds = rcBoundingBox;
        UpdateWindowRegion();
        _player?.UpdateVideo();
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
        if (_closed || _hwnd == IntPtr.Zero || _pendingSource is not { } source || _player is not null)
        {
            return;
        }

        try
        {
            _callback = new MfpMediaPlayerCallback(Dispatcher, HandlePlayerEvent);
            _callbackPointer = Marshal.GetComInterfaceForObject(_callback, typeof(IMFPMediaPlayerCallback));
            var url = source.IsFile ? source.LocalPath : source.AbsoluteUri;
            var hr = MFPCreateMediaPlayer(url, true, 0, _callbackPointer, _hwnd, out var player);
            Marshal.ThrowExceptionForHR(hr);
            _player = player;
            player.SetMute(true);
        }
        catch (Exception ex)
        {
            if (ex is DllNotFoundException or EntryPointNotFoundException)
            {
                s_unavailable = true;
            }

            ShutdownPlayer();
            RaiseFailed(ex);
        }
    }

    private void ShutdownPlayer()
    {
        _opened = false;
        if (_callback is { } callback)
        {
            callback.Detach();
            _callback = null;
        }

        if (_player is { } player)
        {
            _player = null;
            try
            {
                player.Shutdown();
            }
            catch (COMException)
            {
                // 播放器已异常结束时 Shutdown 可能报错，释放引用即可。
            }

            Marshal.ReleaseComObject(player);
        }

        if (_callbackPointer != IntPtr.Zero)
        {
            Marshal.Release(_callbackPointer);
            _callbackPointer = IntPtr.Zero;
        }

        if (_hwnd != IntPtr.Zero)
        {
            InvalidateRect(_hwnd, IntPtr.Zero, true);
        }
    }

    private void HandlePlayerEvent(int eventType, int hr)
    {
        if (_closed || _player is null)
        {
            return;
        }

        if (hr < 0 || eventType == MfpEventTypeError)
        {
            RaiseFailed(Marshal.GetExceptionForHR(hr < 0 ? hr : unchecked((int)0x80004005)));
            return;
        }

        switch (eventType)
        {
            case MfpEventTypeMediaItemSet:
                _opened = true;
                // 边框色（视频按比例留边处）在媒体设好后才生效；与广告面板底色一致。
                _player.SetBorderColor(_backgroundColorRef);
                Visibility = Visibility.Visible;
                _player.UpdateVideo();
                Opened?.Invoke(this, EventArgs.Empty);
                break;
            case MfpEventTypePlaybackEnded:
                // 播完后 EVR 会把整个子窗口刷成黑色，而调用方要等 UI 线程空闲才切下一条（忙时一两百毫秒），
                // 先隐藏子窗口，空档期间露出面板底色，避免每条视频结尾闪黑。
                Visibility = Visibility.Hidden;
                Ended?.Invoke(this, EventArgs.Empty);
                break;
        }
    }

    private void RaiseFailed(Exception? exception)
    {
        if (_failed)
        {
            return;
        }

        _failed = true;
        // 和 MediaElement 的 MediaFailed 一样异步通知，调用方可以在 Play 返回后再处理。
        Dispatcher.BeginInvoke(new Action(() =>
        {
            if (!_closed)
            {
                Failed?.Invoke(this, exception);
            }
        }));
    }

    private delegate int TimeReader(IMFPMediaPlayer player, ref Guid positionType, IntPtr value);

    private TimeSpan? ReadTime(TimeReader reader)
    {
        if (_player is not { } player)
        {
            return null;
        }

        // PROPVARIANT：位置是 VT_I8（20）、时长是 VT_UI8（21），8 字节偏移处是 100ns 单位的值。
        var value = Marshal.AllocCoTaskMem(32);
        try
        {
            for (var offset = 0; offset < 32; offset += 8)
            {
                Marshal.WriteInt64(value, offset, 0);
            }

            var positionType = Guid.Empty;
            if (reader(player, ref positionType, value) < 0 || Marshal.ReadInt16(value) is not (20 or 21))
            {
                return null;
            }

            return TimeSpan.FromTicks(Marshal.ReadInt64(value, 8));
        }
        finally
        {
            PropVariantClear(value);
            Marshal.FreeCoTaskMem(value);
        }
    }

    private (int Width, int Height) ReadNativeSize()
    {
        if (_player is not { } player || player.GetNativeVideoSize(out var size, out _) < 0)
        {
            return (0, 0);
        }

        return (size.Width, size.Height);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeSize
    {
        public int Width;
        public int Height;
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

    [ComImport]
    [Guid("A714590A-58AF-430a-85BF-44F5EC838D85")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMFPMediaPlayer
    {
        [PreserveSig] int Play();
        [PreserveSig] int Pause();
        [PreserveSig] int Stop();
        [PreserveSig] int FrameStep();
        [PreserveSig] int SetPosition(ref Guid positionType, IntPtr value);
        [PreserveSig] int GetPosition(ref Guid positionType, IntPtr value);
        [PreserveSig] int GetDuration(ref Guid positionType, IntPtr value);
        [PreserveSig] int SetRate(float rate);
        [PreserveSig] int GetRate(out float rate);
        [PreserveSig] int GetSupportedRates([MarshalAs(UnmanagedType.Bool)] bool forward, out float slowest, out float fastest);
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int CreateMediaItemFromURL(IntPtr url, [MarshalAs(UnmanagedType.Bool)] bool sync, IntPtr userData, out IntPtr item);
        [PreserveSig] int CreateMediaItemFromObject(IntPtr source, [MarshalAs(UnmanagedType.Bool)] bool sync, IntPtr userData, out IntPtr item);
        [PreserveSig] int SetMediaItem(IntPtr item);
        [PreserveSig] int ClearMediaItem();
        [PreserveSig] int GetMediaItem(out IntPtr item);
        [PreserveSig] int GetVolume(out float volume);
        [PreserveSig] int SetVolume(float volume);
        [PreserveSig] int GetBalance(out float balance);
        [PreserveSig] int SetBalance(float balance);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute);
        [PreserveSig] int GetNativeVideoSize(out NativeSize video, out NativeSize aspectRatio);
        [PreserveSig] int GetIdealVideoSize(out NativeSize min, out NativeSize max);
        [PreserveSig] int SetVideoSourceRect(IntPtr rect);
        [PreserveSig] int GetVideoSourceRect(IntPtr rect);
        [PreserveSig] int SetAspectRatioMode(int mode);
        [PreserveSig] int GetAspectRatioMode(out int mode);
        [PreserveSig] int GetVideoWindow(out IntPtr hwnd);
        [PreserveSig] int UpdateVideo();
        [PreserveSig] int SetBorderColor(uint color);
        [PreserveSig] int GetBorderColor(out uint color);
        [PreserveSig] int InsertEffect(IntPtr effect, [MarshalAs(UnmanagedType.Bool)] bool optional);
        [PreserveSig] int RemoveEffect(IntPtr effect);
        [PreserveSig] int RemoveAllEffects();
        [PreserveSig] int Shutdown();
    }

    [DllImport("mfplay.dll", CharSet = CharSet.Unicode)]
    private static extern int MFPCreateMediaPlayer(
        string url,
        [MarshalAs(UnmanagedType.Bool)] bool startPlayback,
        int creationOptions,
        IntPtr callback,
        IntPtr hwnd,
        out IMFPMediaPlayer player);

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(IntPtr value);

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
    private static extern bool InvalidateRect(IntPtr hwnd, IntPtr rect, [MarshalAs(UnmanagedType.Bool)] bool erase);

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

/// <summary>MFPlay 播放器事件回调。经 COM 暴露给 mfplay.dll，接口和类都必须是 public（.NET 不允许非公开类型对 COM 可见）。</summary>
[ComVisible(true)]
[Guid("766C8FFB-5FDB-4fea-A28D-B912996F51BD")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMFPMediaPlayerCallback
{
    [PreserveSig]
    void OnMediaPlayerEvent(IntPtr eventHeader);
}

[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
public sealed class MfpMediaPlayerCallback : IMFPMediaPlayerCallback
{
    private readonly System.Windows.Threading.Dispatcher _dispatcher;
    private Action<int, int>? _handler;

    internal MfpMediaPlayerCallback(System.Windows.Threading.Dispatcher dispatcher, Action<int, int> handler)
    {
        _dispatcher = dispatcher;
        _handler = handler;
    }

    internal void Detach()
    {
        _handler = null;
    }

    public void OnMediaPlayerEvent(IntPtr eventHeader)
    {
        if (_handler is not { } handler || eventHeader == IntPtr.Zero)
        {
            return;
        }

        // MFP_EVENT_HEADER：eEventType（int）、hrEvent（HRESULT）……
        var eventType = Marshal.ReadInt32(eventHeader, 0);
        var hr = Marshal.ReadInt32(eventHeader, 4);
        // MFPlay 通过创建线程的消息循环回调，正常就在 UI 线程；保险起见不在时转回去。
        if (_dispatcher.CheckAccess())
        {
            handler(eventType, hr);
        }
        else
        {
            _dispatcher.BeginInvoke(new Action(() => handler(eventType, hr)));
        }
    }
}
