using System.Collections.ObjectModel;
using System.Globalization;
using System.Windows.Media;
using System.Windows.Threading;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>一段文字；<see cref="IsEmphasis"/> 为 true 的段落在界面上加粗（收银员姓名、设备编号）。</summary>
public sealed record ScreenMessageTextSegment(string Text, bool IsEmphasis);

/// <summary>消息里的一张图片及其下载状态。</summary>
public sealed class ScreenMessageImageItem(PosScreenMessageImageDto image) : ObservableObject
{
    private ImageSource? _source;
    private bool _isLoading;
    private bool _isFailed;
    private bool _isCurrent;

    public string Id => Image.Id;

    internal PosScreenMessageImageDto Image { get; } = image;

    internal int Attempts { get; set; }

    internal DateTimeOffset LastAttemptAtUtc { get; set; }

    public ImageSource? Source
    {
        get => _source;
        internal set => SetProperty(ref _source, value);
    }

    public bool IsLoading
    {
        get => _isLoading;
        internal set => SetProperty(ref _isLoading, value);
    }

    /// <summary>没下载下来：界面显示占位和「图片没下载下来」，不影响确认。</summary>
    public bool IsFailed
    {
        get => _isFailed;
        internal set => SetProperty(ref _isFailed, value);
    }

    /// <summary>是不是卡片上正在显示的那一张（用于缩略图下面的小圆点）。</summary>
    public bool IsCurrent
    {
        get => _isCurrent;
        internal set => SetProperty(ref _isCurrent, value);
    }
}

/// <summary>
/// 收银屏消息的界面状态：大卡片（<c>ScreenMessageOverlay</c>）与底部消息条（<c>ScreenMessageStrip</c>）共用。
/// 显示规则在 <see cref="ScreenMessageBoard"/>；这里只负责把规则的结果变成绑定属性、命令和「按住 2 秒」的计时。
/// 除 <see cref="PollAsync"/> 外，所有成员都只在 UI 线程上访问。
/// </summary>
public sealed class ScreenMessageViewModel : ObservableObject, IDisposable
{
    /// <summary>确认按钮要按住这么久才算数。</summary>
    internal static readonly TimeSpan HoldDuration = TimeSpan.FromSeconds(2);

    /// <summary>图片没下载下来时，隔这么久自动再试一次。</summary>
    internal static readonly TimeSpan ImageRetryInterval = TimeSpan.FromSeconds(30);

    internal const int MaximumImageAttempts = 10;

    private static readonly TimeSpan TickInterval = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan HoldProgressInterval = TimeSpan.FromMilliseconds(50);

    private readonly ScreenMessageBoard _board = new();
    private readonly IScreenMessageService _service;
    private readonly IScreenMessageShellState _shell;
    private readonly ILocalizationService _localization;
    private readonly IUserFeedbackService _feedback;
    private readonly TimeProvider _time;
    private readonly Action<Action> _runOnUi;
    private readonly FloatingBoardCoordinator? _boards;

    private DispatcherTimer? _tickTimer;
    private DispatcherTimer? _holdTimer;
    private CancellationTokenSource? _imageLoadCancellation;

    // 服务器时间 - 本机时间：收银机时钟不准时，「N 分钟前」和到期判断仍按服务器时间算。
    private TimeSpan _serverClockOffset;
    private string? _currentMessageId;
    // 图片已经按哪条消息加载；null = 没有加载。
    private string? _imagesMessageId;
    private string? _holdMessageId;
    private long _holdStartedTimestamp;
    private int _currentImageIndex;
    private bool _disposed;

    private bool _isCardVisible;
    private bool _isStripVisible;
    private PaymentSuccessViewModel? _completedSale;
    private bool _isUrgent;
    private bool _hasQueue;
    private string _queueText = string.Empty;
    private string _subtitleText = string.Empty;
    private string _sentTimeText = string.Empty;
    private string _ageText = string.Empty;
    private string _bodyText = string.Empty;
    private IReadOnlyList<ScreenMessageTextSegment> _ackNoticeSegments = [];
    private bool _isHolding;
    private double _holdProgress;
    private bool _isAckInProgress;
    private bool _isAckFailed;
    private string _holdButtonText = string.Empty;
    private bool _hasImages;
    private bool _hasMultipleImages;
    private ScreenMessageImageItem? _currentImage;
    private string _imageCaptionText = string.Empty;
    private string _imageCounterText = string.Empty;
    private bool _isImageViewerOpen;
    private string _stripSenderText = string.Empty;
    private string _stripBodyText = string.Empty;
    private string _stripStatusText = string.Empty;
    private bool _isFaceHit;
    private string _titleText = string.Empty;
    private string _laterHintText = string.Empty;
    private string _footNoteText = string.Empty;
    private string _similarityText = string.Empty;
    private string _captureTimeText = string.Empty;
    private string _stripTitleText = string.Empty;
    private string _stripActionText = string.Empty;
    private ScreenMessageImageItem? _referencePhoto;
    private ScreenMessageImageItem? _capturePhoto;

    public ScreenMessageViewModel(
        IScreenMessageService service,
        IScreenMessageShellState shell,
        ILocalizationService localization,
        IUserFeedbackService feedback,
        TimeProvider? timeProvider = null,
        Action<Action>? runOnUi = null,
        FloatingBoardCoordinator? boards = null)
    {
        _service = service;
        _shell = shell;
        _localization = localization;
        _feedback = feedback;
        _time = timeProvider ?? TimeProvider.System;
        _runOnUi = runOnUi ?? (static action => action());
        _boards = boards;

        MinimizeCommand = new RelayCommand(Minimize);
        ExpandCommand = new RelayCommand(Expand);
        OpenImageViewerCommand = new RelayCommand(OpenImageViewer);
        OpenPhotoCommand = new RelayCommand<ScreenMessageImageItem>(OpenPhoto);
        CloseImageViewerCommand = new RelayCommand(() => IsImageViewerOpen = false);
        NextImageCommand = new RelayCommand(() => MoveImage(1));
        PreviousImageCommand = new RelayCommand(() => MoveImage(-1));

        _shell.ActivityChanged += OnShellActivityChanged;
        _localization.CultureChanged += OnCultureChanged;
        if (_boards is not null)
        {
            _boards.Changed += OnBoardChanged;
        }

        Refresh();
    }

    /// <summary>「先收银」：大卡片缩到底部状态栏。</summary>
    public IRelayCommand MinimizeCommand { get; }

    /// <summary>点消息条：展开成大卡片。</summary>
    public IRelayCommand ExpandCommand { get; }

    public IRelayCommand OpenImageViewerCommand { get; }

    /// <summary>比对提醒：点某一张照片放大；没加载出来时点一下重新取。</summary>
    public IRelayCommand<ScreenMessageImageItem> OpenPhotoCommand { get; }

    public IRelayCommand CloseImageViewerCommand { get; }

    public IRelayCommand NextImageCommand { get; }

    public IRelayCommand PreviousImageCommand { get; }

    /// <summary>当前消息的图片（最多 3 张）。</summary>
    public ObservableCollection<ScreenMessageImageItem> Images { get; } = [];

    public bool IsCardVisible
    {
        get => _isCardVisible;
        private set => SetProperty(ref _isCardVisible, value);
    }

    public bool IsStripVisible
    {
        get => _isStripVisible;
        private set => SetProperty(ref _isStripVisible, value);
    }

    /// <summary>大卡片顶部的「刚收完那一单」：金额、找零、打印小票。没有刚收完的单时为 null，这一条不显示。</summary>
    public PaymentSuccessViewModel? CompletedSale
    {
        get => _completedSale;
        private set
        {
            if (SetProperty(ref _completedSale, value))
            {
                OnPropertyChanged(nameof(HasCompletedSale));
            }
        }
    }

    public bool HasCompletedSale => _completedSale is not null;

    public bool IsUrgent
    {
        get => _isUrgent;
        private set => SetProperty(ref _isUrgent, value);
    }

    /// <summary>待确认的消息多于一条：标题旁显示「1 / N」。</summary>
    public bool HasQueue
    {
        get => _hasQueue;
        private set => SetProperty(ref _hasQueue, value);
    }

    public string QueueText
    {
        get => _queueText;
        private set => SetProperty(ref _queueText, value);
    }

    public string SubtitleText
    {
        get => _subtitleText;
        private set => SetProperty(ref _subtitleText, value);
    }

    /// <summary>发送时间（本机时区，HH:mm；不是今天发的带上日期）。</summary>
    public string SentTimeText
    {
        get => _sentTimeText;
        private set => SetProperty(ref _sentTimeText, value);
    }

    public string AgeText
    {
        get => _ageText;
        private set => SetProperty(ref _ageText, value);
    }

    public string BodyText
    {
        get => _bodyText;
        private set => SetProperty(ref _bodyText, value);
    }

    /// <summary>左下角「确认后告诉发送人：…」，姓名与设备编号是强调段。</summary>
    public IReadOnlyList<ScreenMessageTextSegment> AckNoticeSegments
    {
        get => _ackNoticeSegments;
        private set => SetProperty(ref _ackNoticeSegments, value);
    }

    public bool IsHolding
    {
        get => _isHolding;
        private set => SetProperty(ref _isHolding, value);
    }

    /// <summary>按住进度 0–1。</summary>
    public double HoldProgress
    {
        get => _holdProgress;
        private set => SetProperty(ref _holdProgress, value);
    }

    public bool IsAckInProgress
    {
        get => _isAckInProgress;
        private set => SetProperty(ref _isAckInProgress, value);
    }

    /// <summary>上一次确认没发出去：按钮下方显示「网络不通，稍后再按一次」。</summary>
    public bool IsAckFailed
    {
        get => _isAckFailed;
        private set => SetProperty(ref _isAckFailed, value);
    }

    public string HoldButtonText
    {
        get => _holdButtonText;
        private set => SetProperty(ref _holdButtonText, value);
    }

    public bool HasImages
    {
        get => _hasImages;
        private set => SetProperty(ref _hasImages, value);
    }

    public bool HasMultipleImages
    {
        get => _hasMultipleImages;
        private set => SetProperty(ref _hasMultipleImages, value);
    }

    public ScreenMessageImageItem? CurrentImage
    {
        get => _currentImage;
        private set => SetProperty(ref _currentImage, value);
    }

    /// <summary>缩略图下方的说明：「点图放大 · 1 / 2」，或下载中 / 没下载下来。</summary>
    public string ImageCaptionText
    {
        get => _imageCaptionText;
        private set => SetProperty(ref _imageCaptionText, value);
    }

    /// <summary>看大图时的「1 / 2」。</summary>
    public string ImageCounterText
    {
        get => _imageCounterText;
        private set => SetProperty(ref _imageCounterText, value);
    }

    public bool IsImageViewerOpen
    {
        get => _isImageViewerOpen;
        private set => SetProperty(ref _isImageViewerOpen, value);
    }

    /// <summary>消息条上的「发送人 HH:mm」。</summary>
    public string StripSenderText
    {
        get => _stripSenderText;
        private set => SetProperty(ref _stripSenderText, value);
    }

    public string StripBodyText
    {
        get => _stripBodyText;
        private set => SetProperty(ref _stripBodyText, value);
    }

    /// <summary>消息条右侧的「2 张图 · 12 分钟没人确认」。</summary>
    public string StripStatusText
    {
        get => _stripStatusText;
        private set => SetProperty(ref _stripStatusText, value);
    }

    /// <summary>名单比对提醒：卡片中间换成并排的两张照片，提示条只写中性文字。</summary>
    public bool IsFaceHit
    {
        get => _isFaceHit;
        private set
        {
            if (SetProperty(ref _isFaceHit, value))
            {
                OnPropertyChanged(nameof(IsPlainMessage));
            }
        }
    }

    public bool IsPlainMessage => !_isFaceHit;

    public string TitleText
    {
        get => _titleText;
        private set => SetProperty(ref _titleText, value);
    }

    /// <summary>「先收银」按钮下面那行小字。</summary>
    public string LaterHintText
    {
        get => _laterHintText;
        private set => SetProperty(ref _laterHintText, value);
    }

    /// <summary>卡片右下角的说明。</summary>
    public string FootNoteText
    {
        get => _footNoteText;
        private set => SetProperty(ref _footNoteText, value);
    }

    public string SimilarityText
    {
        get => _similarityText;
        private set => SetProperty(ref _similarityText, value);
    }

    /// <summary>抓拍时间（本机时区，MM-dd HH:mm:ss）。</summary>
    public string CaptureTimeText
    {
        get => _captureTimeText;
        private set => SetProperty(ref _captureTimeText, value);
    }

    public string StripTitleText
    {
        get => _stripTitleText;
        private set => SetProperty(ref _stripTitleText, value);
    }

    /// <summary>消息条右侧按钮：「查看」；比对提醒但没人登录时是「登录后查看」。</summary>
    public string StripActionText
    {
        get => _stripActionText;
        private set => SetProperty(ref _stripActionText, value);
    }

    /// <summary>名单原始照片。</summary>
    public ScreenMessageImageItem? ReferencePhoto
    {
        get => _referencePhoto;
        private set => SetProperty(ref _referencePhoto, value);
    }

    /// <summary>当前抓拍照片。</summary>
    public ScreenMessageImageItem? CapturePhoto
    {
        get => _capturePhoto;
        private set => SetProperty(ref _capturePhoto, value);
    }

    /// <summary>当前这条消息被手动收起的次数（随确认回执上报）。</summary>
    internal int CurrentMinimizeCount => _board.Current is { } current ? _board.GetMinimizeCount(current.Id) : 0;

    /// <summary>最近一次确认请求；测试用它等待请求结束。</summary>
    internal Task PendingAck { get; private set; } = Task.CompletedTask;

    // 按服务器时钟校正后的当前时间。
    private DateTimeOffset Now => _time.GetUtcNow() + _serverClockOffset;

    /// <summary>
    /// 组合根用：把后台线程上的回调切回界面线程。回调里的异常就地记日志，
    /// 不能逃逸到 WPF Dispatcher，否则整个收银程序会退出。
    /// </summary>
    internal static Action<Action> CreateDispatcherInvoker(Dispatcher dispatcher) => action =>
    {
        if (dispatcher.CheckAccess())
        {
            action();
            return;
        }

        _ = dispatcher.InvokeAsync(action, DispatcherPriority.DataBind);
    };

    /// <summary>
    /// 启动界面线程上的两个定时器（每秒推进规则、按住进度）。必须在界面线程上调用；
    /// 单元测试不调用它，直接调 <see cref="Tick"/> / <see cref="AdvanceHold"/>。
    /// </summary>
    public void Start()
    {
        if (_disposed || _tickTimer is not null)
        {
            return;
        }

        _tickTimer = new DispatcherTimer { Interval = TickInterval };
        _tickTimer.Tick += OnTickTimerTick;
        _holdTimer = new DispatcherTimer(DispatcherPriority.Render) { Interval = HoldProgressInterval };
        _holdTimer.Tick += OnHoldTimerTick;
        UpdateTickTimer();
    }

    /// <summary>
    /// 拉取一次本机应显示的消息（挂在连通性探测的节拍上）。请求失败时异常原样抛给调用方记日志，
    /// 屏幕上已有的消息保持不动。
    /// </summary>
    public async Task PollAsync(CancellationToken cancellationToken = default)
    {
        var result = await _service.PollAsync(cancellationToken).ConfigureAwait(false);
        if (result is null || _disposed)
        {
            return;
        }

        RunOnUi(() => ApplyPollResult(result));
    }

    /// <summary>确认按钮按下：开始 2 秒计时并显示进度。</summary>
    public void BeginHold()
    {
        if (_disposed || !IsCardVisible || IsImageViewerOpen || IsAckInProgress || IsHolding ||
            _board.Current is not { } current)
        {
            return;
        }

        _holdMessageId = current.Id;
        _holdStartedTimestamp = _time.GetTimestamp();
        HoldProgress = 0;
        IsHolding = true;
        RefreshHoldButtonText();
        _holdTimer?.Start();
    }

    /// <summary>提前松手或移出按钮：回到初始状态。已经按满、确认请求在路上时松手不受影响。</summary>
    public void CancelHold()
    {
        if (!IsHolding)
        {
            return;
        }

        ResetHold();
    }

    /// <summary>推进按住进度；满 2 秒时发确认。</summary>
    internal void AdvanceHold()
    {
        if (!IsHolding)
        {
            return;
        }

        var elapsed = _time.GetElapsedTime(_holdStartedTimestamp);
        if (elapsed < HoldDuration)
        {
            HoldProgress = Math.Clamp(elapsed / HoldDuration, 0, 1);
            return;
        }

        var messageId = _holdMessageId;
        _holdTimer?.Stop();
        _holdMessageId = null;
        IsHolding = false;
        if (messageId is null || !string.Equals(_board.Current?.Id, messageId, StringComparison.Ordinal))
        {
            // 按住期间这条消息已经被撤掉：不发确认。
            HoldProgress = 0;
            RefreshHoldButtonText();
            return;
        }

        HoldProgress = 1;
        PendingAck = AckAsync(messageId);
    }

    /// <summary>每秒推进一次显示规则，并刷新「N 分钟前」等文字。</summary>
    internal void Tick()
    {
        if (_disposed || _board.Count == 0)
        {
            return;
        }

        var effects = _board.Tick(Now, _shell.IsIdle, _shell.IsCardPaymentInProgress);
        if (effects.PlaySound)
        {
            PlaySound();
        }

        Refresh();
        RetryFailedImages();
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _shell.ActivityChanged -= OnShellActivityChanged;
        _localization.CultureChanged -= OnCultureChanged;
        if (_boards is not null)
        {
            _boards.Changed -= OnBoardChanged;
        }

        if (_tickTimer is not null)
        {
            _tickTimer.Stop();
            _tickTimer.Tick -= OnTickTimerTick;
        }

        if (_holdTimer is not null)
        {
            _holdTimer.Stop();
            _holdTimer.Tick -= OnHoldTimerTick;
        }

        CancelImageLoads();
    }

    /// <summary>把带 {0} {1} 的文案拆成普通段和强调段，界面上给参数加粗。</summary>
    internal static IReadOnlyList<ScreenMessageTextSegment> SplitFormat(string format, params string[] args)
    {
        var segments = new List<ScreenMessageTextSegment>();
        var literalStart = 0;
        for (var index = 0; index < format.Length; index++)
        {
            if (format[index] != '{')
            {
                continue;
            }

            var close = format.IndexOf('}', index + 1);
            if (close < 0 ||
                !int.TryParse(format.AsSpan(index + 1, close - index - 1), out var argIndex) ||
                argIndex < 0 ||
                argIndex >= args.Length)
            {
                continue;
            }

            if (index > literalStart)
            {
                segments.Add(new ScreenMessageTextSegment(format[literalStart..index], false));
            }

            segments.Add(new ScreenMessageTextSegment(args[argIndex], true));
            literalStart = close + 1;
            index = close;
        }

        if (literalStart < format.Length)
        {
            segments.Add(new ScreenMessageTextSegment(format[literalStart..], false));
        }

        return segments;
    }

    private void ApplyPollResult(ScreenMessagePollResult result)
    {
        if (_disposed)
        {
            return;
        }

        if (result.ServerTimeUtc is { Year: >= 2020 } serverTime)
        {
            _serverClockOffset = serverTime - _time.GetUtcNow();
        }

        if (!result.Changed)
        {
            // 指纹没变：屏幕上的消息保持原样，文字由每秒的 Tick 刷新。
            return;
        }

        // 没有任何消息时不用去读主界面状态。
        var isIdle = result.Messages.Count > 0 && _shell.IsIdle;
        var effects = _board.ApplyServerList(result.Messages, Now, isIdle);
        if (effects.PlaySound)
        {
            PlaySound();
        }

        Refresh();
    }

    private void Minimize()
    {
        if (_board.Minimize(Now))
        {
            Refresh();
        }
    }

    // 比对提醒没人登录时不显示照片：卡片不出现，只留中性的提示条。
    private bool NeedsSignIn(PosScreenMessageDto? message) =>
        IsFaceHitMessage(message) && _shell.CurrentCashier is null;

    private static bool IsFaceHitMessage(PosScreenMessageDto? message) =>
        string.Equals(message?.Kind, PosScreenMessageKinds.FaceHit, StringComparison.Ordinal);

    private void Expand()
    {
        if (_board.Count > 0 && !NeedsSignIn(_board.Current) && _board.Expand(_shell.IsIdle, _shell.IsCardPaymentInProgress))
        {
            Refresh();
        }
    }

    private void OpenImageViewer()
    {
        if (IsCardVisible && HasImages)
        {
            ResetHold();
            IsImageViewerOpen = true;
        }
    }

    private void OpenPhoto(ScreenMessageImageItem? item)
    {
        var index = item is null ? -1 : Images.IndexOf(item);
        if (index < 0)
        {
            return;
        }

        if (item!.IsFailed)
        {
            StartImageLoad(item);
            return;
        }

        if (item.Source is not null)
        {
            _currentImageIndex = index;
            RefreshImageState();
            OpenImageViewer();
        }
    }

    private void MoveImage(int delta)
    {
        if (Images.Count < 2)
        {
            return;
        }

        _currentImageIndex = ((_currentImageIndex + delta) % Images.Count + Images.Count) % Images.Count;
        RefreshImageState();
    }

    private async Task AckAsync(string messageId)
    {
        IsAckFailed = false;
        IsAckInProgress = true;
        RefreshHoldButtonText();

        ScreenMessageAckOutcome outcome;
        try
        {
            // 回执带当前登录的收银员（没人登录两项都为空）和这条消息被手动收起的次数。
            var cashier = _shell.CurrentCashier;
            outcome = await _service.AckAsync(
                messageId,
                cashier?.Id,
                cashier?.Name,
                _board.GetMinimizeCount(messageId),
                CancellationToken.None);
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("ScreenMessage", $"ack failed id={messageId} error={ex.GetType().Name}");
            outcome = ScreenMessageAckOutcome.Failed;
        }

        RunOnUi(() => CompleteAck(messageId, outcome));
    }

    private void CompleteAck(string messageId, ScreenMessageAckOutcome outcome)
    {
        IsAckInProgress = false;
        HoldProgress = 0;
        if (outcome is ScreenMessageAckOutcome.Acked or ScreenMessageAckOutcome.Gone)
        {
            // 确认成功，或服务端说这条消息已经不在了：都把它撤掉，后面还有消息就自动显示下一条。
            _board.Remove(messageId);
        }
        else if (string.Equals(_board.Current?.Id, messageId, StringComparison.Ordinal))
        {
            // 网络不通：卡片留着，提示稍后再按一次，不自动重试。
            IsAckFailed = true;
        }

        if (!_disposed)
        {
            Refresh();
        }
    }

    private void Refresh()
    {
        var current = _board.Current;
        if (!string.Equals(current?.Id, _currentMessageId, StringComparison.Ordinal))
        {
            // 换了一条消息（或没有消息了）：按住进度、失败提示、大图、图片都从头来。
            _currentMessageId = current?.Id;
            ResetHold();
            IsAckFailed = false;
            IsImageViewerOpen = false;
        }

        var isFaceHit = IsFaceHitMessage(current);
        var needsSignIn = NeedsSignIn(current);
        var form = current is null
            ? ScreenMessageForm.None
            : needsSignIn ? ScreenMessageForm.Strip : _board.Form;
        if (_boards?.Request(FloatingBoardOwner.ScreenMessage, ToBoardForm(form)) == false)
        {
            // 充气提醒正开着大弹窗：先不出来，等它处理完，不叠两张卡片。
            form = ScreenMessageForm.None;
        }

        if (form != ScreenMessageForm.Card)
        {
            // 卡片不在屏幕上时，按住计时和大图都收掉。
            ResetHold();
            IsImageViewerOpen = false;
        }

        // 比对照片只在卡片显示期间才取、才留在内存；收成提示条、确认或撤掉就立即丢弃。
        // 服务端每次读取都记一条「看过照片」，所以没显示卡片时也不能提前取。
        var imagesOwner = isFaceHit && form != ScreenMessageForm.Card ? null : current;
        if (!string.Equals(imagesOwner?.Id, _imagesMessageId, StringComparison.Ordinal))
        {
            _imagesMessageId = imagesOwner?.Id;
            ReloadImages(imagesOwner);
        }

        IsFaceHit = isFaceHit;
        IsCardVisible = form == ScreenMessageForm.Card;
        IsStripVisible = form == ScreenMessageForm.Strip;
        CompletedSale = form == ScreenMessageForm.Card ? _shell.CompletedSale : null;
        UpdateTickTimer();

        if (current is null)
        {
            IsUrgent = false;
            HasQueue = false;
            QueueText = string.Empty;
            SubtitleText = string.Empty;
            SentTimeText = string.Empty;
            AgeText = string.Empty;
            BodyText = string.Empty;
            AckNoticeSegments = [];
            StripSenderText = string.Empty;
            StripBodyText = string.Empty;
            StripStatusText = string.Empty;
            SimilarityText = string.Empty;
            CaptureTimeText = string.Empty;
            RefreshHoldButtonText();
            return;
        }

        var now = Now;
        var sender = string.IsNullOrWhiteSpace(current.SenderName)
            ? T("screenMessage.sender.fallback")
            : current.SenderName.Trim();
        var sentTime = FormatSentTime(current.CreatedAtUtc, now);
        var age = now - current.CreatedAtUtc;
        var body = current.Body ?? string.Empty;

        IsUrgent = current.IsUrgent;
        HasQueue = _board.Count > 1;
        QueueText = HasQueue ? $"1 / {_board.Count}" : string.Empty;
        SubtitleText = isFaceHit
            ? T("screenMessage.faceHit.subtitle")
            : F(
                current.TargetAllDevices ? "screenMessage.card.subtitleAll" : "screenMessage.card.subtitleThis",
                sender);
        TitleText = T(isFaceHit ? "screenMessage.faceHit.title" : "screenMessage.title");
        LaterHintText = T(isFaceHit ? "screenMessage.faceHit.laterHint" : "screenMessage.card.laterHint");
        FootNoteText = T(isFaceHit ? "screenMessage.faceHit.note" : "screenMessage.card.cannotDismiss");
        SimilarityText = isFaceHit && current.ScorePercent is { } score
            ? F("screenMessage.faceHit.similarity", score)
            : string.Empty;
        CaptureTimeText = isFaceHit && current.CapturedAtUtc is { } capturedAt
            ? TimeZoneInfo.ConvertTime(capturedAt, _time.LocalTimeZone).ToString("MM-dd HH:mm:ss", CultureInfo.InvariantCulture)
            : string.Empty;
        SentTimeText = sentTime;
        AgeText = FormatDuration("screenMessage.age", age);
        BodyText = body;

        var deviceCode = _shell.DeviceCode;
        AckNoticeSegments = _shell.CurrentCashier is { } cashier && !string.IsNullOrWhiteSpace(cashier.Name)
            ? SplitFormat(T(isFaceHit ? "screenMessage.faceHit.ackNoticeCashier" : "screenMessage.card.ackNoticeCashier"), cashier.Name.Trim(), deviceCode)
            : SplitFormat(T("screenMessage.card.ackNoticeDevice"), deviceCode);

        StripSenderText = $"{sender} {sentTime}";
        // 消息条只有一行：换行压成空格，超出部分由界面省略。
        StripBodyText = string.Join(' ', body.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries));
        var unconfirmed = FormatDuration("screenMessage.unconfirmed", age);
        var imageCount = current.Images?.Count ?? 0;
        StripStatusText = imageCount switch
        {
            <= 0 => unconfirmed,
            1 => $"{T("screenMessage.strip.imageOne")} · {unconfirmed}",
            _ => $"{F("screenMessage.strip.imageMany", imageCount)} · {unconfirmed}"
        };
        StripTitleText = T(isFaceHit ? "screenMessage.faceHit.stripTitle" : "screenMessage.title");
        StripActionText = T(needsSignIn ? "screenMessage.faceHit.signIn" : "screenMessage.strip.view");
        if (isFaceHit)
        {
            // 提示条不写原因、发送人和照片张数：旁边可能站着顾客。
            StripSenderText = sentTime;
            StripBodyText = T("screenMessage.faceHit.stripBody");
            StripStatusText = unconfirmed;
        }

        RefreshHoldButtonText();
        RefreshImageState();
    }

    private void RefreshHoldButtonText()
    {
        HoldButtonText = IsAckInProgress
            ? T("screenMessage.card.confirming")
            : IsHolding
                ? T("screenMessage.card.holding")
                : T("screenMessage.card.hold");
    }

    private void ResetHold()
    {
        _holdTimer?.Stop();
        _holdMessageId = null;
        if (IsHolding)
        {
            IsHolding = false;
        }

        if (!IsAckInProgress)
        {
            HoldProgress = 0;
        }

        RefreshHoldButtonText();
    }

    private void ReloadImages(PosScreenMessageDto? message)
    {
        // 上一条消息的图片随集合一起释放（只在内存里，不落盘）。
        CancelImageLoads();
        Images.Clear();
        _currentImageIndex = 0;
        if (message?.Images is { Count: > 0 } images)
        {
            _imageLoadCancellation = new CancellationTokenSource();
            foreach (var image in images)
            {
                if (image is null || string.IsNullOrWhiteSpace(image.Id))
                {
                    continue;
                }

                var item = new ScreenMessageImageItem(image);
                Images.Add(item);
                StartImageLoad(item);
            }
        }

        RefreshImageState();
    }

    private void StartImageLoad(ScreenMessageImageItem item)
    {
        if (_imageLoadCancellation is not { } cancellation)
        {
            return;
        }

        item.Attempts++;
        item.LastAttemptAtUtc = _time.GetUtcNow();
        item.IsFailed = false;
        item.IsLoading = true;
        _ = LoadImageAsync(item, cancellation.Token);
    }

    private async Task LoadImageAsync(ScreenMessageImageItem item, CancellationToken cancellationToken)
    {
        ImageSource? source = null;
        try
        {
            source = await _service.LoadImageAsync(item.Image, cancellationToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // 消息已经换了或撤掉了：这张图不要了。
            return;
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("ScreenMessage", $"image load failed id={item.Id} error={ex.GetType().Name}");
        }

        RunOnUi(() =>
        {
            if (cancellationToken.IsCancellationRequested)
            {
                return;
            }

            item.Source = source;
            item.IsLoading = false;
            item.IsFailed = source is null;
            RefreshImageState();
        });
    }

    private void RetryFailedImages()
    {
        if (Images.Count == 0)
        {
            return;
        }

        var nowUtc = _time.GetUtcNow();
        foreach (var item in Images)
        {
            if (item.IsFailed &&
                item.Attempts < MaximumImageAttempts &&
                nowUtc - item.LastAttemptAtUtc >= ImageRetryInterval)
            {
                StartImageLoad(item);
            }
        }

        RefreshImageState();
    }

    private void RefreshImageState()
    {
        var count = Images.Count;
        HasImages = count > 0;
        HasMultipleImages = count > 1;
        ReferencePhoto = Images.FirstOrDefault(item => item.Image.Role == PosScreenMessageImageRoles.Reference);
        CapturePhoto = Images.FirstOrDefault(item => item.Image.Role == PosScreenMessageImageRoles.Capture);
        if (count == 0)
        {
            CurrentImage = null;
            ImageCaptionText = string.Empty;
            ImageCounterText = string.Empty;
            return;
        }

        _currentImageIndex = Math.Clamp(_currentImageIndex, 0, count - 1);
        for (var index = 0; index < count; index++)
        {
            Images[index].IsCurrent = index == _currentImageIndex;
        }

        var current = Images[_currentImageIndex];
        CurrentImage = current;
        ImageCounterText = $"{_currentImageIndex + 1} / {count}";
        var caption = current.IsFailed
            ? T("screenMessage.card.imageFailed")
            : current.IsLoading
                ? T("screenMessage.card.imageLoading")
                : T("screenMessage.card.imageEnlarge");
        ImageCaptionText = count > 1 ? $"{caption} · {ImageCounterText}" : caption;
    }

    private void CancelImageLoads()
    {
        if (_imageLoadCancellation is not { } cancellation)
        {
            return;
        }

        _imageLoadCancellation = null;
        cancellation.Cancel();
        cancellation.Dispose();
    }

    private void PlaySound()
    {
        try
        {
            // 现成的短提示音；播放服务每次新开播放器，可以反复调用（紧急消息每 60 秒一次）。
            _feedback.Play(UserFeedbackCue.Download);
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("ScreenMessage", $"sound failed error={ex.GetType().Name}");
        }
    }

    private void UpdateTickTimer()
    {
        if (_tickTimer is null)
        {
            return;
        }

        // 没有消息时不空转。
        if (_board.Count > 0 && !_disposed)
        {
            if (!_tickTimer.IsEnabled)
            {
                _tickTimer.Start();
            }
        }
        else
        {
            _tickTimer.Stop();
        }
    }

    private void OnTickTimerTick(object? sender, EventArgs e) => RunGuarded(Tick);

    private void OnHoldTimerTick(object? sender, EventArgs e) => RunGuarded(AdvanceHold);

    private void OnShellActivityChanged(object? sender, EventArgs e)
    {
        if (_board.Count > 0)
        {
            RunOnUi(Tick);
        }
    }

    private void OnCultureChanged(object? sender, EventArgs e) => RunOnUi(Refresh);

    private void OnBoardChanged(FloatingBoardOwner owner)
    {
        if (owner != FloatingBoardOwner.ScreenMessage && _board.Count > 0)
        {
            RunOnUi(Refresh);
        }
    }

    private static FloatingBoardForm ToBoardForm(ScreenMessageForm form) => form switch
    {
        ScreenMessageForm.Card => FloatingBoardForm.Card,
        ScreenMessageForm.Strip => FloatingBoardForm.Strip,
        _ => FloatingBoardForm.None
    };

    private void RunOnUi(Action action) => _runOnUi(() => RunGuarded(action));

    // 定时器和跨线程回调里的异常不能逃逸到 WPF Dispatcher（会让整个收银程序退出）：记日志，下一拍再来。
    private void RunGuarded(Action action)
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            action();
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("ScreenMessage", $"ui update failed error={ex.GetType().Name}: {ex.Message}");
        }
    }

    private string FormatSentTime(DateTimeOffset createdAtUtc, DateTimeOffset now)
    {
        var zone = _time.LocalTimeZone;
        var local = TimeZoneInfo.ConvertTime(createdAtUtc, zone);
        var localNow = TimeZoneInfo.ConvertTime(now, zone);
        return local.Date == localNow.Date
            ? local.ToString("HH:mm", _localization.CurrentCulture)
            : local.ToString("dd/MM HH:mm", _localization.CurrentCulture);
    }

    // 「刚刚 / N 分钟 / N 小时 / N 天」四档；keyPrefix 决定是「…前」还是「…没人确认」。
    private string FormatDuration(string keyPrefix, TimeSpan duration)
    {
        var minutes = (long)Math.Max(0, Math.Floor(duration.TotalMinutes));
        return minutes switch
        {
            < 1 => T($"{keyPrefix}.justNow"),
            < 60 => F($"{keyPrefix}.minutes", minutes),
            < 1440 => F($"{keyPrefix}.hours", minutes / 60),
            _ => F($"{keyPrefix}.days", minutes / 1440)
        };
    }

    private string T(string key) => _localization.T(key);

    private string F(string key, params object[] args) =>
        string.Format(_localization.CurrentCulture, _localization.T(key), args);
}
