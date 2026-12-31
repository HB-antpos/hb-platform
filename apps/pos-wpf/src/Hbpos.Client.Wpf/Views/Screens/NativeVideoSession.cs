using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.Views.Screens;

internal enum NativeVideoEventKind
{
    Opened,
    Ended,
    Failed,
}

/// <summary>播放器事件；时长和尺寸在视频线程上随 Opened 一次读好，主界面线程不必再跨线程查询。</summary>
internal sealed record NativeVideoEvent(
    NativeVideoEventKind Kind,
    TimeSpan? Duration = null,
    int Width = 0,
    int Height = 0,
    Exception? Exception = null);

/// <summary>一条视频对应的原生播放器。除 <see cref="Position"/> 外都只能在 <see cref="AdvertisementVideoThread"/> 上调用。</summary>
internal interface INativeVideoSession
{
    /// <summary>最近一次读到的播放进度（每秒更新），可从任意线程读取。</summary>
    TimeSpan Position { get; }

    void Start(string url, IntPtr hwnd, uint borderColorRef);

    void Refresh();

    void Shutdown();
}

/// <summary>用 Media Foundation（MFPlay / EVR）播放一条视频，直接呈现到给定的子窗口。</summary>
internal sealed class MfpVideoSession : INativeVideoSession
{
    private const int MfpEventTypeMediaItemSet = 6;
    private const int MfpEventTypeError = 10;
    private const int MfpEventTypePlaybackEnded = 11;
    private static readonly TimeSpan PositionRefreshInterval = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan SlowShutdownThreshold = TimeSpan.FromSeconds(3);

    private static volatile bool s_unavailable;
    // 只在视频线程读写；换过线程后新旧两条可能同时写，最多多记一条日志。
    private static bool s_shutdownLogged;

    private readonly Action<NativeVideoEvent> _notify;
    private IMFPMediaPlayer? _player;
    private MfpMediaPlayerCallback? _callback;
    private IntPtr _callbackPointer;
    private DispatcherTimer? _positionTimer;
    private uint _borderColorRef;
    private long _positionTicks;

    /// <param name="notify">在视频线程上调用，接收方自行转回自己的线程。</param>
    public MfpVideoSession(Action<NativeVideoEvent> notify)
    {
        _notify = notify;
    }

    /// <summary>本机缺少 MFPlay（精简版系统等）时为 true。</summary>
    public static bool IsUnavailable => s_unavailable;

    public TimeSpan Position => TimeSpan.FromTicks(Interlocked.Read(ref _positionTicks));

    public void Start(string url, IntPtr hwnd, uint borderColorRef)
    {
        _borderColorRef = borderColorRef;
        try
        {
            _callback = new MfpMediaPlayerCallback(Dispatcher.CurrentDispatcher, HandlePlayerEvent);
            _callbackPointer = Marshal.GetComInterfaceForObject(_callback, typeof(IMFPMediaPlayerCallback));
            var hr = MFPCreateMediaPlayer(url, true, 0, _callbackPointer, hwnd, out var player);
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

            Shutdown();
            _notify(new NativeVideoEvent(NativeVideoEventKind.Failed, Exception: ex));
        }
    }

    public void Refresh()
    {
        _player?.UpdateVideo();
    }

    public void Shutdown()
    {
        _positionTimer?.Stop();
        _positionTimer = null;
        if (_callback is { } callback)
        {
            callback.Detach();
            _callback = null;
        }

        if (_player is { } player)
        {
            _player = null;
            var startTimestamp = Stopwatch.GetTimestamp();
            try
            {
                player.Shutdown();
            }
            catch (COMException)
            {
                // 播放器已异常结束时 Shutdown 可能报错，释放引用即可。
            }

            Marshal.ReleaseComObject(player);
            LogShutdown(Stopwatch.GetElapsedTime(startTimestamp));
        }

        if (_callbackPointer != IntPtr.Zero)
        {
            Marshal.Release(_callbackPointer);
            _callbackPointer = IntPtr.Zero;
        }
    }

    /// <summary>每几秒就关一条，只记进程内第一次和特别慢的，用来核对各机型关闭播放器的真实耗时。</summary>
    private static void LogShutdown(TimeSpan elapsed)
    {
        if (s_shutdownLogged && elapsed < SlowShutdownThreshold)
        {
            return;
        }

        s_shutdownLogged = true;
        ConsoleLog.Write("CustomerDisplay", $"advertisement video native player closed shutdownMs={elapsed.TotalMilliseconds:0}");
    }

    private void HandlePlayerEvent(int eventType, int hr)
    {
        if (_player is not { } player)
        {
            return;
        }

        if (hr < 0 || eventType == MfpEventTypeError)
        {
            var exception = Marshal.GetExceptionForHR(hr < 0 ? hr : unchecked((int)0x80004005));
            _notify(new NativeVideoEvent(NativeVideoEventKind.Failed, Exception: exception));
            return;
        }

        switch (eventType)
        {
            case MfpEventTypeMediaItemSet:
                // 边框色（视频按比例留边处）在媒体设好后才生效；与广告面板底色一致。
                player.SetBorderColor(_borderColorRef);
                StartPositionTimer();
                var (width, height) = ReadNativeSize(player);
                _notify(new NativeVideoEvent(
                    NativeVideoEventKind.Opened,
                    ReadTime(player, static (IMFPMediaPlayer p, ref Guid type, IntPtr value) => p.GetDuration(ref type, value)),
                    width,
                    height));
                break;
            case MfpEventTypePlaybackEnded:
                _positionTimer?.Stop();
                _notify(new NativeVideoEvent(NativeVideoEventKind.Ended));
                break;
        }
    }

    /// <summary>播放超时时主界面线程要记录停在哪里，那时视频线程可能正卡着，所以平时就把进度存好。</summary>
    private void StartPositionTimer()
    {
        _positionTimer = new DispatcherTimer { Interval = PositionRefreshInterval };
        _positionTimer.Tick += (_, _) =>
        {
            if (_player is { } player
                && ReadTime(player, static (IMFPMediaPlayer p, ref Guid type, IntPtr value) => p.GetPosition(ref type, value)) is { } position)
            {
                Interlocked.Exchange(ref _positionTicks, position.Ticks);
            }
        };
        _positionTimer.Start();
    }

    private delegate int TimeReader(IMFPMediaPlayer player, ref Guid positionType, IntPtr value);

    private static TimeSpan? ReadTime(IMFPMediaPlayer player, TimeReader reader)
    {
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

    private static (int Width, int Height) ReadNativeSize(IMFPMediaPlayer player)
    {
        return player.GetNativeVideoSize(out var size, out _) < 0 ? (0, 0) : (size.Width, size.Height);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeSize
    {
        public int Width;
        public int Height;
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
    private readonly Dispatcher _dispatcher;
    private Action<int, int>? _handler;

    internal MfpMediaPlayerCallback(Dispatcher dispatcher, Action<int, int> handler)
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
        // MFPlay 通过创建线程的消息循环回调，正常就在视频线程；保险起见不在时转回去。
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
