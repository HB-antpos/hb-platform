using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Hbpos.Client.Wpf.Views.Screens;

/// <summary>客显视频广告播放器：每条视频新建一个、播完 <see cref="Close"/>。</summary>
internal interface IAdvertisementVideoPlayer
{
    event EventHandler? Opened;

    event EventHandler? Ended;

    event EventHandler<Exception?>? Failed;

    /// <summary>放进广告区的界面元素。</summary>
    UIElement Element { get; }

    /// <summary>为 true 时视频不经过 WPF 合成，副屏也不需要切软件渲染。</summary>
    bool RendersOutsideWpfComposition { get; }

    TimeSpan? NaturalDuration { get; }

    TimeSpan Position { get; }

    int NaturalVideoWidth { get; }

    int NaturalVideoHeight { get; }

    void Play(Uri source);

    void Close();
}

internal enum AdvertisementVideoPlayerPreference
{
    Native,
    MediaElement,
}

/// <summary>
/// 选择客显视频播放器：默认用原生子窗口（<see cref="NativeAdvertisementVideoHost"/>），
/// 副屏不必再把整窗切成软件渲染（那会占满一个 CPU 核）。以下情况改用 MediaElement：
/// 环境变量 <see cref="PlayerEnvironmentVariable"/>=mediaelement（单机排障退路）、本机缺少 MFPlay、
/// 原生播放器连续打不开（见 <see cref="NativeVideoPlayerFallback"/>）。
/// </summary>
internal static class AdvertisementVideoPlayerFactory
{
    internal const string PlayerEnvironmentVariable = "HBPOS_CUSTOMER_DISPLAY_VIDEO_PLAYER";

    private static readonly AdvertisementVideoPlayerPreference Preference =
        ResolvePreference(Environment.GetEnvironmentVariable(PlayerEnvironmentVariable));

    // 用 static：副屏插拔会重建客显视图，回退状态要跟着进程走；客显在 UI 线程，不需要额外同步。
    internal static readonly NativeVideoPlayerFallback NativeFallback = new();

    internal static readonly AdvertisementVideoThreadProvider VideoThreads =
        new(AdvertisementVideoThreadProvider.DefaultStuckThreshold);

    internal static bool UseNativePlayer =>
        Preference == AdvertisementVideoPlayerPreference.Native
        && !NativeFallback.IsDisabled
        && !NativeAdvertisementVideoHost.IsUnavailable;

    internal static AdvertisementVideoPlayerPreference ResolvePreference(string? value)
    {
        return string.Equals(value?.Trim(), "mediaelement", StringComparison.OrdinalIgnoreCase)
            ? AdvertisementVideoPlayerPreference.MediaElement
            : AdvertisementVideoPlayerPreference.Native;
    }

    internal static IAdvertisementVideoPlayer Create(Color background, double cornerRadius)
    {
        return UseNativePlayer
            ? new NativeAdvertisementVideoHost(background, cornerRadius)
            : new MediaElementAdvertisementVideoPlayer();
    }
}

/// <summary>原生播放器连续打不开时，本进程后续改用 MediaElement，避免视频广告整轮被跳过。</summary>
internal sealed class NativeVideoPlayerFallback
{
    public const int ConsecutiveOpenFailureLimit = 2;

    private int _consecutiveOpenFailures;

    public bool IsDisabled { get; private set; }

    public void RecordOpened()
    {
        _consecutiveOpenFailures = 0;
    }

    /// <summary>记录一次没打开（失败或卡住超时）；刚好达到上限、本次起停用原生播放器时返回 true。</summary>
    public bool RecordOpenFailure()
    {
        if (IsDisabled)
        {
            return false;
        }

        _consecutiveOpenFailures++;
        if (_consecutiveOpenFailures < ConsecutiveOpenFailureLimit)
        {
            return false;
        }

        IsDisabled = true;
        return true;
    }
}

/// <summary>
/// 原生视频子窗口盖在 WPF 内容之上（airspace），压在广告区上的 WPF 元素会被挡住。
/// 给这类元素设 <c>KeepAboveVideo="True"</c>，原生播放器会把它们所在的区域从子窗口里挖掉，元素就能露出来。
/// </summary>
public static class AdvertisementVideoAirspace
{
    public static readonly DependencyProperty KeepAboveVideoProperty = DependencyProperty.RegisterAttached(
        "KeepAboveVideo",
        typeof(bool),
        typeof(AdvertisementVideoAirspace),
        new PropertyMetadata(false));

    /// <summary>挖洞时的圆角（DIP），与元素自身的圆角一致，免得洞的四角露出底色。</summary>
    public static readonly DependencyProperty CornerRadiusProperty = DependencyProperty.RegisterAttached(
        "CornerRadius",
        typeof(double),
        typeof(AdvertisementVideoAirspace),
        new PropertyMetadata(0d));

    public static bool GetKeepAboveVideo(DependencyObject element) => (bool)element.GetValue(KeepAboveVideoProperty);

    public static void SetKeepAboveVideo(DependencyObject element, bool value) => element.SetValue(KeepAboveVideoProperty, value);

    public static double GetCornerRadius(DependencyObject element) => (double)element.GetValue(CornerRadiusProperty);

    public static void SetCornerRadius(DependencyObject element, double value) => element.SetValue(CornerRadiusProperty, value);

    /// <summary>把元素在视频宿主里的范围（DIP）换算成子窗口像素坐标；与宿主不相交时返回 null。</summary>
    internal static Int32Rect? ToHostPixelRect(Rect boundsInHost, double scale, int hostPixelWidth, int hostPixelHeight)
    {
        if (boundsInHost.IsEmpty || scale <= 0 || hostPixelWidth <= 0 || hostPixelHeight <= 0)
        {
            return null;
        }

        var left = Math.Max(0, (int)Math.Floor(boundsInHost.Left * scale));
        var top = Math.Max(0, (int)Math.Floor(boundsInHost.Top * scale));
        var right = Math.Min(hostPixelWidth, (int)Math.Ceiling(boundsInHost.Right * scale));
        var bottom = Math.Min(hostPixelHeight, (int)Math.Ceiling(boundsInHost.Bottom * scale));
        return right > left && bottom > top ? new Int32Rect(left, top, right - left, bottom - top) : null;
    }
}

/// <summary>WPF 自带的 MediaElement 播放器；在副屏需要配合整窗软件渲染（见 CustomerDisplayView.ApplyVideoRenderMode）。</summary>
internal sealed class MediaElementAdvertisementVideoPlayer : IAdvertisementVideoPlayer
{
    private readonly MediaElement _player;

    public MediaElementAdvertisementVideoPlayer()
    {
        _player = new MediaElement
        {
            Stretch = Stretch.Uniform,
            LoadedBehavior = MediaState.Manual,
            UnloadedBehavior = MediaState.Manual,
            // 视频始终静音，避免干扰收银。
            IsMuted = true,
            Volume = 0,
        };
        _player.MediaOpened += (_, _) => Opened?.Invoke(this, EventArgs.Empty);
        _player.MediaEnded += (_, _) => Ended?.Invoke(this, EventArgs.Empty);
        _player.MediaFailed += (_, e) => Failed?.Invoke(this, e.ErrorException);
    }

    public event EventHandler? Opened;

    public event EventHandler? Ended;

    public event EventHandler<Exception?>? Failed;

    public UIElement Element => _player;

    public bool RendersOutsideWpfComposition => false;

    public TimeSpan? NaturalDuration => _player.NaturalDuration.HasTimeSpan ? _player.NaturalDuration.TimeSpan : null;

    public TimeSpan Position => _player.Position;

    public int NaturalVideoWidth => _player.NaturalVideoWidth;

    public int NaturalVideoHeight => _player.NaturalVideoHeight;

    public void Play(Uri source)
    {
        // 两种 Behavior 都是 Manual，Play 不依赖控件是否已 Loaded。
        _player.Source = source;
        _player.Play();
    }

    public void Close()
    {
        _player.Stop();
        // Close 释放底层媒体会话与解码器，下一条视频用全新的播放器打开。
        _player.Close();
        _player.Source = null;
    }
}
