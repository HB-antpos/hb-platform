using System.Runtime.InteropServices;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;

namespace Hbpos.Client.Wpf.Services;

public interface IRawScannerService : IDisposable
{
    bool IsActive { get; }

    Task InitializeAsync(CancellationToken cancellationToken = default);

    void Subscribe(string pageId, Action<RawBarcodeScannedEventArgs> handler);

    void Unsubscribe(string pageId);

    void SetActivePage(string? pageId);

    void SetGlobalBarcodeInterceptor(Func<RawBarcodeScannedEventArgs, bool>? interceptor)
    {
    }

    /// <summary>
    /// 告诉扫码服务窗口是否在前台、焦点是否在可见的文本输入框：前台输入框由键盘通道处理，后台只接受已学习的扫码枪。
    /// </summary>
    void ConfigureForegroundState(Func<bool>? isWindowActive, Func<bool>? isTextInputFocused)
    {
    }

    void Start(IntPtr hwnd);

    void Stop();

    void ClearPendingInput();

    Task ResetBindingAsync(CancellationToken cancellationToken = default);

    IntPtr ProcessWindowMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled);
}

public sealed class RawBarcodeScannedEventArgs(string barcode, string devicePath, DateTimeOffset scannedAt) : EventArgs
{
    public string Barcode { get; } = barcode;

    public string DevicePath { get; } = devicePath;

    public DateTimeOffset ScannedAt { get; } = scannedAt;
}

internal interface IScannerInputDeduplicator
{
    /// <summary>判断这份扫码是否要提交；同一次扫码的另一份拷贝返回 false。</summary>
    /// <param name="timestamp">按键的事件时间（见 <see cref="ScannerInputTiming.ResolveEventTime"/>）。</param>
    /// <param name="handledAt">程序处理到它的时刻；调用方没有事件时间、直接传当前时刻时可省略。</param>
    bool TryAcceptScanDelivery(string barcode, string source, DateTimeOffset timestamp, DateTimeOffset? handledAt = null);
}

/// <summary>
/// Raw Input 扫码页面标识，以及对输入框焦点的取舍策略。
/// </summary>
internal static class RawScannerPageIds
{
    /// <summary>收银员登录弹窗的扫码页。</summary>
    public const string CashierLogin = "CashierLogin";

    /// <summary>
    /// 输入框有焦点时仍以 Raw Input 扫码为准的页面（仅限回车收尾的纯数字条码，细则见 RawScannerService）。
    /// 登录框里的字符取决于键盘布局：扫码枪给每个数字都带 Shift 时，输入框收到的是符号串，只有 Raw Input 按键码识别出的条码才是对的；
    /// 其他页面（商品搜索框等）输入框里的字符与扫码一致，仍沿用「输入框处理、Raw Input 不重复投递」。
    /// </summary>
    public static bool IsRawPreferredOverFocusedTextInput(string? pageId) =>
        string.Equals(pageId, CashierLogin, StringComparison.Ordinal);
}

internal sealed class ScannerInputDuplicateGuard
{
    /// <summary>来源标识：Raw Input 通道；其余来源（键盘兜底、输入框回车等）都是同一次扫码的另一份拷贝。</summary>
    private const string RawSource = "raw";

    /// <summary>来源标识：窗口层键盘兜底缓冲。它和 Raw 是仅有的两条扫码枪通道，其余来源是输入框提交，可能是手输内容。</summary>
    internal const string KeyboardFallbackSource = "keyboard-fallback";

    private static readonly TimeSpan CrossSourceDuplicateWindow = TimeSpan.FromMilliseconds(200);

    // 字符间隔已按事件时间判断，这里是兜底：扫码枪或链路真的停顿时，连读的第二次读码仍可能只剩条码结尾。
    // 它与上一次条码不相等，躲过重复过滤后被当成新扫码，查不到商品就留在搜索框里（如 9525810220077 → 5810220077）。
    // 窗口与 Raw 配对额度同为 1.5 秒，不跟随设置页的重复窗口（最低可调到 100ms）。
    private static readonly TimeSpan TruncatedRepeatWindow = TimeSpan.FromMilliseconds(1500);

    // 键盘通道的 Enter 经 WPF 输入队列到达，实测比 Raw Input 晚 200～530ms（10-14 POS_1004_0613 / POS_1013_0222 日志），
    // 固定 200ms 窗口会漏掉而让同一次扫码加购两次；配对额度留 1.5 秒余量，过期未被配对的额度作废，不会吞掉之后的真实扫码。
    private static readonly TimeSpan RawPairingMaxAge = TimeSpan.FromMilliseconds(1500);

    // 扫码枪对着条码多停一会儿会连读：生产日志（10-17～10-24，同设备同商品连续自动加购的间隔）里 Raw 通道在 100～500ms 有一个
    // 明显的小峰（峰值约 250ms，7 天 242 次、集中在 11 台机器），500ms 之后才是正常的人工重扫曲线；
    // 没有 Raw 通道的键盘兜底机器 500ms 内只有 4 次。所以 Raw 通道同条码窗口内的第二次读码按重复丢弃，
    // 窗口默认 600ms，门店可在设置页的 100～1000ms 内手动调节（见 IScannerSettingsStore）。
    private readonly Func<TimeSpan> _repeatWindowProvider;

    // 只有键盘兜底通道的机器（没有 Raw 投递）同样会连读，但上限只能到 400ms，不能直接套用设置页的窗口。
    // 12-01～12-14 生产日志：POS_1003_1308 的误加集中在 400ms 以内（33 次里 17 次被店员当场减回），
    // 而 POS_1013_0239 在 500～600ms 就有 133 次、只减回 3 次，是店员真的在连扫同一件，按 600ms 过滤会少收钱。
    private static readonly TimeSpan KeyboardRepeatWindowCap = TimeSpan.FromMilliseconds(400);

    private readonly object _gate = new();
    private readonly List<(string Barcode, ScanMoment AcceptedAt)> _unpairedRawDeliveries = [];
    private string? _lastBarcode;
    private string? _lastSource;
    private ScanMoment _lastAcceptedAt;
    private string? _lastRawBarcode;
    private DateTimeOffset _lastRawAt = DateTimeOffset.MinValue;
    private string? _lastKeyboardBarcode;
    private DateTimeOffset _lastKeyboardAt = DateTimeOffset.MinValue;
    private string? _lastFullScanBarcode;
    private string? _lastFullScanSource;
    private ScanMoment _lastFullScanAt;

    public ScannerInputDuplicateGuard(Func<TimeSpan>? repeatWindowProvider = null)
    {
        _repeatWindowProvider = repeatWindowProvider ??
            (() => TimeSpan.FromMilliseconds(ScannerSettingsStore.DefaultRepeatWindowMs));
    }

    public bool TryAccept(string barcode, string source, DateTimeOffset timestamp, DateTimeOffset? handledAt = null)
    {
        var normalizedBarcode = barcode.Trim();
        if (string.IsNullOrWhiteSpace(normalizedBarcode))
        {
            return true;
        }

        var moment = new ScanMoment(timestamp, handledAt ?? timestamp);
        var isRaw = string.Equals(source, RawSource, StringComparison.OrdinalIgnoreCase);
        var isKeyboardFallback = string.Equals(source, KeyboardFallbackSource, StringComparison.OrdinalIgnoreCase);
        var isScannerChannel = isRaw || isKeyboardFallback;
        lock (_gate)
        {
            if (!isRaw && TryPairWithRawDelivery(normalizedBarcode, moment))
            {
                // 关键逻辑：按次配对——每次 Raw 投递只抵消随后到来的一份同条码拷贝，与到达延迟无关；
                // 连续快速扫同一商品时 Raw 额度逐次累积，拷贝逐个消耗，不会把真实的第二次扫码吞掉；
                // 被抵消的拷贝不是新的投递，不更新「最近一次接受」，免得下一次真实 Raw 扫码被误判成跨来源重复。
                return false;
            }

            if (isScannerChannel && IsTruncatedRepeat(normalizedBarcode, source, moment))
            {
                DropTruncatedRepeat(normalizedBarcode, source, isRaw, moment);
                return false;
            }

            if (isRaw)
            {
                var isRawRepeat =
                    string.Equals(_lastRawBarcode, normalizedBarcode, StringComparison.OrdinalIgnoreCase) &&
                    (timestamp - _lastRawAt).Duration() <= _repeatWindowProvider();
                // 无论放行与否都刷新基准：扫码枪持续对着条码连读时，每次间隔都在窗口内，整串连读只放行第一次。
                _lastRawBarcode = normalizedBarcode;
                _lastRawAt = timestamp;
                if (isRawRepeat)
                {
                    // 关键逻辑：这次重复读码在键盘通道同样会留下一份拷贝，照样登记一次配对额度让它被抵消，
                    // 否则拷贝会被当成「没有 Raw 对应的真实键盘扫码」放行，同一商品仍被加购两次。
                    PruneExpiredRawDeliveries(moment);
                    _unpairedRawDeliveries.Add((normalizedBarcode, moment));
                    RememberFullScan(normalizedBarcode, source, moment);
                    return false;
                }
            }

            if (isKeyboardFallback)
            {
                var gap = (timestamp - _lastKeyboardAt).Duration();
                var isKeyboardRepeat =
                    string.Equals(_lastKeyboardBarcode, normalizedBarcode, StringComparison.OrdinalIgnoreCase) &&
                    gap <= KeyboardRepeatWindow();
                // 走到这里的键盘提交都没有 Raw 与之配对（配上的在前面已抵消），通常是没有 Raw 投递的机器在独立扫码；
                // 与 Raw 通道同理，无论放行与否都刷新基准，整串连读只放行第一次。
                _lastKeyboardBarcode = normalizedBarcode;
                _lastKeyboardAt = timestamp;
                if (isKeyboardRepeat)
                {
                    RememberFullScan(normalizedBarcode, source, moment);
                    ConsoleLog.Write(
                        "RawScanner",
                        $"scan duplicate suppressed source={source} barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(normalizedBarcode)} gapMs={gap.TotalMilliseconds:0.###}");
                    return false;
                }
            }

            var isCrossSourceDuplicate =
                !string.Equals(_lastSource, source, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(_lastBarcode, normalizedBarcode, StringComparison.OrdinalIgnoreCase) &&
                moment.GapTo(_lastAcceptedAt) <= CrossSourceDuplicateWindow;
            if (isCrossSourceDuplicate)
            {
                return false;
            }

            // 输入框来源的连续提交必须保留（可能是手输）；两条扫码枪通道只丢各自过滤窗口内的同条码连读（见上），
            // 其余只消除 Raw Input 与键盘兜底产生的同一次跨来源提交。
            _lastBarcode = normalizedBarcode;
            _lastSource = source;
            _lastAcceptedAt = moment;
            if (isRaw)
            {
                // Raw 投递成功：登记一次待配对额度，等它的键盘 / 输入框拷贝来抵消。
                PruneExpiredRawDeliveries(moment);
                _unpairedRawDeliveries.Add((normalizedBarcode, moment));
            }

            if (isScannerChannel)
            {
                RememberFullScan(normalizedBarcode, source, moment);
            }

            return true;
        }
    }

    /// <summary>键盘兜底通道的连读窗口：跟随设置页，但不超过上限；调用方须已持有 <c>_gate</c>。</summary>
    private TimeSpan KeyboardRepeatWindow()
    {
        var configured = _repeatWindowProvider();
        return configured < KeyboardRepeatWindowCap ? configured : KeyboardRepeatWindowCap;
    }

    /// <summary>判断这次读码是否只是上一次完整条码被截断后的结尾；调用方须已持有 <c>_gate</c>。</summary>
    private bool IsTruncatedRepeat(string normalizedBarcode, string source, ScanMoment moment)
    {
        return _lastFullScanBarcode is { } fullBarcode &&
            normalizedBarcode.Length < fullBarcode.Length &&
            fullBarcode.EndsWith(normalizedBarcode, StringComparison.OrdinalIgnoreCase) &&
            GapToLastFullScan(source, moment) <= TruncatedRepeatWindow;
    }

    /// <summary>丢弃被截断的连读，并按完整条码的连读更新基准；调用方须已持有 <c>_gate</c>。</summary>
    private void DropTruncatedRepeat(string normalizedBarcode, string source, bool isRaw, ScanMoment moment)
    {
        var fullBarcode = _lastFullScanBarcode!;
        var gapMs = GapToLastFullScan(source, moment).TotalMilliseconds;
        // 与连读同理，无论放行与否都刷新基准：扫码枪还对着条码时，后面的读码继续按连读处理。
        RememberFullScan(fullBarcode, source, moment);
        if (isRaw)
        {
            _lastRawBarcode = fullBarcode;
            _lastRawAt = moment.EventAt;
            // 关键逻辑：Raw 被截断时键盘通道可能收到完整的一份，登记完整条码的额度抵消它，否则同一商品被加购两次。
            // 只有 Raw 能登记：没有 Raw 通道的机器上额度没有对应的拷贝，会吞掉之后的真实重扫。
            PruneExpiredRawDeliveries(moment);
            _unpairedRawDeliveries.Add((fullBarcode, moment));
        }
        else
        {
            _lastKeyboardBarcode = fullBarcode;
            _lastKeyboardAt = moment.EventAt;
        }

        ConsoleLog.WriteWarning(
            "RawScanner",
            $"scan tail of previous barcode suppressed source={source} barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(normalizedBarcode)} previousBarcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(fullBarcode)} gapMs={gapMs:0.###}",
            ScannerInputTiming.CreateContext("scan-tail-suppressed", source, gapMs));
    }

    private void RememberFullScan(string normalizedBarcode, string source, ScanMoment moment)
    {
        _lastFullScanBarcode = normalizedBarcode;
        _lastFullScanSource = source;
        _lastFullScanAt = moment;
    }

    /// <summary>距上一次完整读码多久：同一通道直接比事件时间，跨通道比区间（见 <see cref="ScanMoment"/>）。</summary>
    private TimeSpan GapToLastFullScan(string source, ScanMoment moment)
    {
        return string.Equals(_lastFullScanSource, source, StringComparison.OrdinalIgnoreCase)
            ? (moment.EventAt - _lastFullScanAt.EventAt).Duration()
            : moment.GapTo(_lastFullScanAt);
    }

    /// <summary>尝试用一次待配对的 Raw 投递抵消这份拷贝；调用方须已持有 <c>_gate</c>。</summary>
    private bool TryPairWithRawDelivery(string normalizedBarcode, ScanMoment moment)
    {
        PruneExpiredRawDeliveries(moment);
        // 先到先配：最早的同条码额度先消耗，对应「第 N 次 Raw 配第 N 份拷贝」。过期的额度上一步已清掉。
        var index = _unpairedRawDeliveries.FindIndex(entry =>
            string.Equals(entry.Barcode, normalizedBarcode, StringComparison.OrdinalIgnoreCase));
        if (index < 0)
        {
            return false;
        }

        _unpairedRawDeliveries.RemoveAt(index);
        return true;
    }

    private void PruneExpiredRawDeliveries(ScanMoment now)
    {
        _unpairedRawDeliveries.RemoveAll(entry => now.GapTo(entry.AcceptedAt) > RawPairingMaxAge);
    }

    /// <summary>
    /// 一份扫码的两个时刻：按键的事件时间与程序处理到它的时刻，真实发生时刻一定落在两者之间。
    /// 两条通道的事件时间不能直接相减：12-12～12-14 POS_1028_2322 的 WM_INPUT 消息时间比系统计时每天多落后约 0.4 秒，
    /// 落后 1.1 秒后，0.5 秒内到达的键盘拷贝看起来晚了 1.6 秒，配对超时，同一次扫码加购两次。
    /// 只比处理时刻也不行：界面卡顿会把两份拷贝的处理时刻拉开。所以跨通道比较区间之间的空隙，两种情况都不受影响。
    /// 同一通道内的连读仍直接比事件时间：落后量相减即抵消，用区间反而会把落后期间的真实重扫当成连读。
    /// </summary>
    private readonly record struct ScanMoment(DateTimeOffset EventAt, DateTimeOffset HandledAt)
    {
        /// <summary>两份扫码至少相隔多久；区间重叠时为 0。</summary>
        public TimeSpan GapTo(ScanMoment other)
        {
            var gap = EventAt > other.HandledAt ? EventAt - other.HandledAt : other.EventAt - HandledAt;
            return gap > TimeSpan.Zero ? gap : TimeSpan.Zero;
        }
    }
}

public sealed class RawScannerService(
    IScannerBindingService bindingService,
    RawScannerInputProcessor inputProcessor,
    IScannerSettingsStore? scannerSettings = null) : IRawScannerService, IScannerInputDeduplicator
{
    private const int RidInput = 0x10000003;
    private const int RidiDevicename = 0x20000007;
    private const int RIM_TYPEKEYBOARD = 1;
    private const int WM_INPUT = 0x00FF;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int RIDEV_INPUTSINK = 0x00000100;
    private static readonly TimeSpan DiagnosticsInterval = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan DiagnosticsSummaryInterval = TimeSpan.FromMinutes(10);

    /// <summary>登录框提交在 <see cref="IScannerInputDeduplicator.TryAcceptScanDelivery"/> 里使用的来源标识。</summary>
    internal const string LoginBoxScanSource = "login-box";

    // Raw Input 的回车与登录框的回车是同一次按键，通常相隔几毫秒；留 1 秒余量应对界面线程卡顿，
    // 且只抵消一次，超时后手输条码回车照常登录。
    private static readonly TimeSpan RawPreferredBoxSubmissionWindow = TimeSpan.FromSeconds(1);

    private readonly Dictionary<string, Action<RawBarcodeScannedEventArgs>> _handlers = new(StringComparer.Ordinal);
    private readonly DispatcherTimer _flushTimer = new() { Interval = TimeSpan.FromMilliseconds(40) };
    // 窗口每次扫码现取：设置页改完立即生效，不用重启。
    private readonly ScannerInputDuplicateGuard _duplicateGuard = new(() =>
        TimeSpan.FromMilliseconds(scannerSettings?.RepeatWindowMs ?? ScannerSettingsStore.DefaultRepeatWindowMs));
    private readonly DispatcherTimer _diagnosticsTimer = new() { Interval = DiagnosticsInterval };
    private readonly RawScannerDiagnostics _diagnostics = new();
    private readonly ScanInputLagTracker _inputLag = new();
    private IntPtr _registeredHwnd;
    private string? _activePageId;
    private Func<RawBarcodeScannedEventArgs, bool>? _globalBarcodeInterceptor;
    private Func<bool>? _isWindowActive;
    private Func<bool>? _isTextInputFocused;
    private string? _boundDevicePath;
    private string? _lastRejectedDevicePath;
    private Key? _lastUnmappedKey;
    private bool _isBinding;
    private bool _isInitialized;
    private bool _loggedEmptyDevicePath;
    // 登录页以 Raw Input 为准投递后，登录框随后到来的那次回车提交要被抵消；记录投递时刻，抵消一次后清空。所有入口都在 UI 线程。
    private DateTimeOffset? _rawPreferredBoxSubmissionArmedAt;

    public bool IsActive { get; private set; }

    bool IScannerInputDeduplicator.TryAcceptScanDelivery(
        string barcode,
        string source,
        DateTimeOffset timestamp,
        DateTimeOffset? handledAt)
    {
        if (ShouldSuppressLoginBoxSubmission(source, timestamp))
        {
            // 关键逻辑：登录页已用 Raw Input 的条码登录，登录框里的内容是同一次扫码的另一份拷贝；
            // Shift+数字的扫码枪在框里是符号串，与条码对不上，不能靠内容比对，只能按时间窗口认定并丢弃，禁止用符号串再登录一次。
            ConsoleLog.Write(
                "RawScanner",
                $"login box submission suppressed because raw scan was preferred over focused text input boxInfo={BarcodeLogFormatter.FormatBarcodeInfo(barcode)}");
            return false;
        }

        // 键盘通道收到扫码时附带一份 Raw Input 计数：两边对照能直接看出 WM_INPUT 是否送达本窗口。
        if (_diagnostics.ShouldReportNonRawDelivery(timestamp, DiagnosticsSummaryInterval))
        {
            ConsoleLog.Write("RawScanner", $"non-raw scan delivered source={source} active={IsActive} {_diagnostics.Describe()} boundDevice={!string.IsNullOrWhiteSpace(_boundDevicePath)}");
        }

        return _duplicateGuard.TryAccept(barcode, source, timestamp, handledAt);
    }

    internal RawScannerDiagnostics Diagnostics => _diagnostics;

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        _boundDevicePath = await bindingService.GetBoundDevicePathAsync(cancellationToken);
        await LoadScannerSettingsAsync(cancellationToken);
        _isInitialized = true;
        if (string.IsNullOrWhiteSpace(_boundDevicePath))
        {
            ConsoleLog.Write("RawScanner", "no scanner device is bound; first valid POS scan will be learned");
        }
        else
        {
            ConsoleLog.Write("RawScanner", $"loaded bound scanner device path={_boundDevicePath}");
        }
    }

    private async Task LoadScannerSettingsAsync(CancellationToken cancellationToken)
    {
        if (scannerSettings is null)
        {
            return;
        }

        try
        {
            await scannerSettings.LoadAsync(cancellationToken);
            ConsoleLog.Write("RawScanner", $"loaded scanner repeat window ms={scannerSettings.RepeatWindowMs}");
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 读不到就用默认窗口，扫码照常工作。
            ConsoleLog.WriteWarning("RawScanner", $"load scanner settings failed error={ex.GetType().Name}");
        }
    }

    public void Subscribe(string pageId, Action<RawBarcodeScannedEventArgs> handler)
    {
        _handlers[pageId] = handler;
        ConsoleLog.Write("RawScanner", $"handler subscribed page={pageId}");
    }

    public void Unsubscribe(string pageId)
    {
        _handlers.Remove(pageId);
        ConsoleLog.Write("RawScanner", $"handler unsubscribed page={pageId}");
    }

    public void SetActivePage(string? pageId)
    {
        if (string.Equals(_activePageId, pageId, StringComparison.Ordinal))
        {
            // 会话、联网状态变化也会刷新扫码页；页面没变时不重复记日志。
            return;
        }

        _activePageId = pageId;
        ConsoleLog.Write("RawScanner", $"active page set page={pageId ?? "<none>"}");
    }

    public void SetGlobalBarcodeInterceptor(Func<RawBarcodeScannedEventArgs, bool>? interceptor)
    {
        _globalBarcodeInterceptor = interceptor;
    }

    public void ConfigureForegroundState(Func<bool>? isWindowActive, Func<bool>? isTextInputFocused)
    {
        _isWindowActive = isWindowActive;
        _isTextInputFocused = isTextInputFocused;
    }

    public void Start(IntPtr hwnd)
    {
        if (IsActive || hwnd == IntPtr.Zero)
        {
            return;
        }

        if (!_isInitialized)
        {
            ConsoleLog.Write("RawScanner", "scanner service started before binding initialization completed");
        }

        if (!TryRegisterKeyboard(hwnd, out var registerError))
        {
            ConsoleLog.WriteWarning("RawScanner", $"RegisterRawInputDevices failed error={registerError}");
            return;
        }

        _flushTimer.Tick += OnFlushTimerTick;
        _flushTimer.Start();
        _registeredHwnd = hwnd;
        IsActive = true;
        // 线程级过滤器在窗口过程之前看到 Dispatcher 取出的每条消息：用来区分「系统没投递 WM_INPUT」与「投递了但没到窗口钩子」。
        ComponentDispatcher.ThreadFilterMessage += OnThreadFilterMessage;
        var windowThreadId = GetWindowThreadProcessId(hwnd, out _);
        var registeringThreadId = GetCurrentThreadId();
        ConsoleLog.Write(
            "RawScanner",
            $"raw input scanner service started hwnd=0x{hwnd.ToInt64():X} process64={Environment.Is64BitProcess} os64={Environment.Is64BitOperatingSystem} " +
            $"registeringThread={registeringThreadId} windowThread={windowThreadId} sameThread={registeringThreadId == windowThreadId}");
        VerifyRegistration("start");
        _diagnosticsTimer.Tick += OnDiagnosticsTimerTick;
        _diagnosticsTimer.Start();
    }

    public void Stop()
    {
        if (!IsActive)
        {
            return;
        }

        _flushTimer.Stop();
        _flushTimer.Tick -= OnFlushTimerTick;
        _diagnosticsTimer.Stop();
        _diagnosticsTimer.Tick -= OnDiagnosticsTimerTick;
        ComponentDispatcher.ThreadFilterMessage -= OnThreadFilterMessage;
        inputProcessor.Clear();
        IsActive = false;
        ConsoleLog.Write("RawScanner", "raw input scanner service stopped");
    }

    public void ClearPendingInput()
    {
        // 关键逻辑：仅丢弃尚未完成的扫码字符，不改变设备绑定和服务启停状态。
        inputProcessor.Clear();
    }

    public async Task ResetBindingAsync(CancellationToken cancellationToken = default)
    {
        inputProcessor.Clear();
        _boundDevicePath = null;
        await bindingService.ClearBoundDevicePathAsync(cancellationToken);
        ConsoleLog.Write("RawScanner", "scanner device binding cleared; next valid POS scan will be learned");
    }

    public IntPtr ProcessWindowMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        _diagnostics.RecordHookMessage();
        if (msg != WM_INPUT)
        {
            return IntPtr.Zero;
        }

        if (_diagnostics.RecordWindowMessage())
        {
            // 生产上从未见过 Raw Input 扫码记录；首条 WM_INPUT 到达即留痕，用来区分「消息没送到」与「送到但被丢弃」。
            ConsoleLog.Write("RawScanner", $"first WM_INPUT received active={IsActive} hwnd=0x{hwnd.ToInt64():X}");
        }

        if (!IsActive)
        {
            return IntPtr.Zero;
        }

        ProcessRawInput(lParam);
        return IntPtr.Zero;
    }

    public void Dispose()
    {
        Stop();
    }

    private void ProcessRawInput(IntPtr rawInputHandle)
    {
        var size = 0u;
        var headerSize = (uint)Marshal.SizeOf<RAWINPUTHEADER>();
        _ = GetRawInputData(rawInputHandle, RidInput, IntPtr.Zero, ref size, headerSize);
        if (size == 0)
        {
            _diagnostics.RecordReadFailure();
            return;
        }

        var buffer = Marshal.AllocHGlobal((int)size);
        try
        {
            if (GetRawInputData(rawInputHandle, RidInput, buffer, ref size, headerSize) != size)
            {
                _diagnostics.RecordReadFailure();
                return;
            }

            var raw = Marshal.PtrToStructure<RAWINPUT>(buffer);
            if (raw.header.dwType != RIM_TYPEKEYBOARD ||
                raw.keyboard.Message is not (WM_KEYDOWN or WM_SYSKEYDOWN))
            {
                return;
            }

            _diagnostics.RecordKeyDown();
            var devicePath = GetDevicePath(raw.header.hDevice);
            if (string.IsNullOrWhiteSpace(devicePath))
            {
                _diagnostics.RecordEmptyDevicePath();
                LogEmptyDevicePath();
                return;
            }

            var handledAt = DateTimeOffset.Now;
            // 关键逻辑：按 WM_INPUT 的消息时间判断字符间隔，界面线程卡顿时积压的按键仍算连续，条码不会被截断。
            var timestamp = ScannerInputTiming.ResolveEventTime(GetMessageTime(), Environment.TickCount, handledAt);
            var key = KeyInterop.KeyFromVirtualKey(raw.keyboard.VKey);
            var result = ProcessScannerKey(devicePath, key, timestamp, handledAt);

            if (result is not null)
            {
                DispatchResult(result with { HandledAt = handledAt });
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    internal RawScannerInputResult? ProcessScannerKeyForDiagnostics(
        string devicePath,
        Key key,
        DateTimeOffset timestamp,
        DateTimeOffset? handledAt = null)
    {
        return ProcessScannerKey(devicePath, key, timestamp, handledAt ?? timestamp);
    }

    internal void DispatchResultForDiagnostics(RawScannerInputResult result)
    {
        DispatchResult(result);
    }

    private RawScannerInputResult? ProcessScannerKey(
        string devicePath,
        Key key,
        DateTimeOffset timestamp,
        DateTimeOffset handledAt)
    {
        if (!RawScannerInputProcessor.CanAcceptDevice(devicePath, _boundDevicePath))
        {
            _diagnostics.RecordRejectedDevice();
            LogRejectedDevice(devicePath);
            return null;
        }

        _lastRejectedDevicePath = null;
        if (key == Key.Enter)
        {
            return inputProcessor.ProcessEnter(devicePath, timestamp, _boundDevicePath);
        }

        if (TryMapCharacter(key, out var character))
        {
            _lastUnmappedKey = null;
            _inputLag.RecordCharacter(timestamp, handledAt);
            return inputProcessor.ProcessCharacter(devicePath, character, timestamp, _boundDevicePath);
        }

        LogUnmappedKey(key, devicePath);
        return null;
    }

    private void OnFlushTimerTick(object? sender, EventArgs e)
    {
        foreach (var result in inputProcessor.FlushExpired(DateTimeOffset.Now, _boundDevicePath))
        {
            DispatchResult(result);
        }
    }

    private void DispatchResult(RawScannerInputResult result)
    {
        if (_activePageId is null || !_handlers.TryGetValue(_activePageId, out var handler))
        {
            ConsoleLog.Write("RawScanner", $"scan ignored because no active handler page={_activePageId ?? "<none>"} barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)}");
            return;
        }

        var dispatchAt = DateTimeOffset.Now;
        var completedAt = result.CompletedAt == default ? dispatchAt : result.CompletedAt;
        // 超时收尾等没有单独处理时刻的结果，完成时刻就是处理时刻。
        var handledAt = result.HandledAt == default ? completedAt : result.HandledAt;
        var scannedEvent = new RawBarcodeScannedEventArgs(result.Barcode, result.DevicePath, completedAt);
        if (_globalBarcodeInterceptor?.Invoke(scannedEvent) == true)
        {
            ConsoleLog.Write(
                "RawScanner",
                $"reserved scan suppressed before active handler barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} activePage={_activePageId}");
            return;
        }

        var windowActive = _isWindowActive?.Invoke() ?? true;
        if (!windowActive && string.IsNullOrWhiteSpace(_boundDevicePath))
        {
            // 后台（INPUTSINK）会收到所有键盘的输入：扫码枪未在前台学习绑定前，别的程序里的打字不能当扫码投递或被学成扫码枪。
            ConsoleLog.Write(
                "RawScanner",
                $"background raw scan ignored until scanner is learned in foreground barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} activePage={_activePageId}");
            return;
        }

        var preferredOverFocusedTextInput = false;
        if (windowActive && _isTextInputFocused?.Invoke() == true)
        {
            if (!ShouldPreferRawScanOverFocusedTextInput(result))
            {
                // 前台焦点在输入框时，同一串按键已经进了输入框（如商品搜索框回车即加购）；Raw Input 不再重复投递，也不据此学习绑定。
                ConsoleLog.Write(
                    "RawScanner",
                    $"raw scan left to focused text input barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} activePage={_activePageId}");
                return;
            }

            // 关键逻辑：登录页不看输入框里的字符，直接用 Raw Input 按键码识别出的条码登录（输入框不会被读取或写入）。
            preferredOverFocusedTextInput = true;
            ConsoleLog.Write(
                "RawScanner",
                $"raw scan preferred over focused text input barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} activePage={_activePageId}");
        }

        if (string.IsNullOrWhiteSpace(_boundDevicePath))
        {
            _boundDevicePath = result.DevicePath;
            _ = PersistBoundDevicePathAsync(result.DevicePath);
        }

        if (!_duplicateGuard.TryAccept(result.Barcode, "raw", completedAt, handledAt))
        {
            ConsoleLog.Write(
                "RawScanner",
                $"scan duplicate suppressed source=raw barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} activePage={_activePageId}");
            return;
        }

        if (preferredOverFocusedTextInput)
        {
            // 登录框里这次扫码的回车紧随其后到达（符号串或同串数字），由 TryAcceptScanDelivery 抵消一次。
            // 登录框提交只有处理时刻，这里也要记处理时刻：消息时间落后超过 1 秒时用事件时间会错过窗口，同一次扫码登录两次。
            _rawPreferredBoxSubmissionArmedAt = handledAt;
        }

        _diagnostics.RecordDispatched();
        var dispatchDelayMs = Math.Max(0, (dispatchAt - completedAt).TotalMilliseconds);
        ConsoleLog.Write(
            "RawScanner",
            $"scan accepted barcodeInfo={BarcodeLogFormatter.FormatBarcodeInfo(result.Barcode)} completion={result.CompletionKind} activePage={_activePageId} dispatchDelayMs={dispatchDelayMs:0.###}");
        if (_inputLag.TakeAbsorbedGapMs() is { } absorbedGapMs)
        {
            ScannerInputTiming.ReportStallAbsorbed("raw", result.Barcode, absorbedGapMs);
        }

        handler(scannedEvent);
    }

    private bool ShouldPreferRawScanOverFocusedTextInput(RawScannerInputResult result)
    {
        // 只认回车收尾的扫码：手输条码时按键间隔超过超时会被清掉，不会误成扫码；
        // 超时收尾（没有回车）的短串可能只是键盘上快速敲了几个键，登录页不能拿它去试登录。
        // 只认纯数字条码（收银员 EAN-13）：Raw Input 按键码映射会把字母一律变大写、丢掉多数符号，
        // 紧急登录令牌（HBPOSE2- 开头的 Base64Url，区分大小写）等含字母/符号的内容只能靠输入框里的原文，仍留给输入框。
        return RawScannerPageIds.IsRawPreferredOverFocusedTextInput(_activePageId) &&
            result.CompletionKind == RawScannerCompletionKind.Enter &&
            result.Barcode.Length > 0 &&
            result.Barcode.All(char.IsAsciiDigit);
    }

    private bool ShouldSuppressLoginBoxSubmission(string source, DateTimeOffset timestamp)
    {
        if (_rawPreferredBoxSubmissionArmedAt is not { } armedAt ||
            !string.Equals(source, LoginBoxScanSource, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        // 无论是否命中窗口，这次登录框提交都消耗掉布防：窗口外的提交是手输条码，照常登录。
        _rawPreferredBoxSubmissionArmedAt = null;
        return (timestamp - armedAt).Duration() <= RawPreferredBoxSubmissionWindow;
    }

    private void OnThreadFilterMessage(ref MSG msg, ref bool handled)
    {
        if (msg.message != WM_INPUT)
        {
            return;
        }

        if (_diagnostics.RecordThreadWmInput(msg.hwnd == _registeredHwnd))
        {
            // 只观察不处理（不改 handled）：首条线程级 WM_INPUT 留痕，带目标窗口是否为登记窗口。
            ConsoleLog.Write(
                "RawScanner",
                $"first thread-level WM_INPUT seen targetHwnd=0x{msg.hwnd.ToInt64():X} registeredHwnd=0x{_registeredHwnd.ToInt64():X} hookWmInput={_diagnostics.WindowMessages}");
        }
    }

    private void OnDiagnosticsTimerTick(object? sender, EventArgs e)
    {
        VerifyRegistration("periodic");
        if (_diagnostics.ShouldReportSummary(DateTimeOffset.Now, DiagnosticsSummaryInterval))
        {
            ConsoleLog.Write(
                "RawScanner",
                $"raw input stats {_diagnostics.Describe()} boundDevice={!string.IsNullOrWhiteSpace(_boundDevicePath)} activePage={_activePageId ?? "<none>"}");
        }
    }

    /// <summary>
    /// 核对本进程的键盘 Raw Input 注册仍指向本窗口且带 INPUTSINK；被覆盖或丢失时记 Warning 并重新注册一次。
    /// 每个进程每个 usage 只能有一个注册目标，后注册者会悄悄顶替前者。
    /// </summary>
    private void VerifyRegistration(string trigger)
    {
        if (!IsActive || _registeredHwnd == IntPtr.Zero)
        {
            return;
        }

        var registration = TryGetKeyboardRegistration(out var queryError);
        var healthy = registration is { } current &&
            current.hwndTarget == _registeredHwnd &&
            (current.dwFlags & RIDEV_INPUTSINK) != 0;
        if (!_diagnostics.RecordRegistrationState(healthy))
        {
            return;
        }

        if (healthy)
        {
            ConsoleLog.Write("RawScanner", $"raw input registration verified trigger={trigger} hwnd=0x{_registeredHwnd.ToInt64():X}");
            return;
        }

        var description = registration is { } found
            ? $"registeredTarget=0x{found.hwndTarget.ToInt64():X} flags=0x{found.dwFlags:X}"
            : queryError is null ? "registeredTarget=<none>" : $"queryError={queryError}";
        var reRegistered = TryRegisterKeyboard(_registeredHwnd, out var registerError);
        ConsoleLog.WriteWarning(
            "RawScanner",
            $"raw input registration missing or overridden trigger={trigger} expectedTarget=0x{_registeredHwnd.ToInt64():X} {description} reRegistered={reRegistered} error={registerError?.ToString() ?? "-"}",
            CreateDiagnosticsContext("registration-lost"));
    }

    private static ApplicationLogContext CreateDiagnosticsContext(string action) =>
        new(Properties: new Dictionary<string, object?> { ["action"] = action });

    private void LogEmptyDevicePath()
    {
        if (_loggedEmptyDevicePath)
        {
            return;
        }

        _loggedEmptyDevicePath = true;
        ConsoleLog.Write("RawScanner", "raw input ignored because device path is empty");
    }

    private void LogRejectedDevice(string devicePath)
    {
        if (string.Equals(_lastRejectedDevicePath, devicePath, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        _lastRejectedDevicePath = devicePath;
        ConsoleLog.Write(
            "RawScanner",
            $"raw input ignored because scanner device does not match binding currentPath={devicePath} boundPath={_boundDevicePath ?? "<none>"}; use Reset scanner binding and scan once to learn the scanner");
    }

    private void LogUnmappedKey(Key key, string devicePath)
    {
        if (_lastUnmappedKey == key)
        {
            return;
        }

        _lastUnmappedKey = key;
        ConsoleLog.Write("RawScanner", $"raw input key ignored because it cannot be mapped key={key} devicePath={devicePath}");
    }

    private async Task PersistBoundDevicePathAsync(string devicePath)
    {
        if (_isBinding)
        {
            return;
        }

        _isBinding = true;
        try
        {
            await bindingService.SetBoundDevicePathAsync(devicePath);
            ConsoleLog.Write("RawScanner", $"scanner device learned path={devicePath}");
        }
        catch (Exception ex)
        {
            ConsoleLog.Write("RawScanner", $"scanner device binding failed error={ex.Message}");
        }
        finally
        {
            _isBinding = false;
        }
    }

    private static string? GetDevicePath(IntPtr deviceHandle)
    {
        var size = 0u;
        _ = GetRawInputDeviceInfo(deviceHandle, RidiDevicename, IntPtr.Zero, ref size);
        if (size == 0)
        {
            return null;
        }

        var buffer = Marshal.AllocHGlobal((int)size * 2);
        try
        {
            return GetRawInputDeviceInfo(deviceHandle, RidiDevicename, buffer, ref size) == uint.MaxValue
                ? null
                : Marshal.PtrToStringUni(buffer);
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static bool TryRegisterKeyboard(IntPtr hwnd, out int? error)
    {
        var devices = new RAWINPUTDEVICE[]
        {
            new()
            {
                usUsagePage = 0x01,
                usUsage = 0x06,
                dwFlags = RIDEV_INPUTSINK,
                hwndTarget = hwnd
            }
        };

        if (RegisterRawInputDevices(devices, (uint)devices.Length, (uint)Marshal.SizeOf<RAWINPUTDEVICE>()))
        {
            error = null;
            return true;
        }

        error = Marshal.GetLastWin32Error();
        return false;
    }

    private static RAWINPUTDEVICE? TryGetKeyboardRegistration(out int? error)
    {
        error = null;
        var count = 0u;
        var entrySize = (uint)Marshal.SizeOf<RAWINPUTDEVICE>();
        if (GetRegisteredRawInputDevices(null, ref count, entrySize) == uint.MaxValue &&
            Marshal.GetLastWin32Error() != ErrorInsufficientBuffer)
        {
            error = Marshal.GetLastWin32Error();
            return null;
        }

        if (count == 0)
        {
            return null;
        }

        var devices = new RAWINPUTDEVICE[count];
        if (GetRegisteredRawInputDevices(devices, ref count, entrySize) == uint.MaxValue)
        {
            error = Marshal.GetLastWin32Error();
            return null;
        }

        foreach (var device in devices.Take((int)count))
        {
            if (device.usUsagePage == 0x01 && device.usUsage == 0x06)
            {
                return device;
            }
        }

        return null;
    }

    private static bool TryMapCharacter(Key key, out char character)
    {
        if (key >= Key.D0 && key <= Key.D9)
        {
            character = (char)('0' + (key - Key.D0));
            return true;
        }

        if (key >= Key.NumPad0 && key <= Key.NumPad9)
        {
            character = (char)('0' + (key - Key.NumPad0));
            return true;
        }

        if (key >= Key.A && key <= Key.Z)
        {
            character = (char)('A' + (key - Key.A));
            return true;
        }

        character = key switch
        {
            Key.OemMinus or Key.Subtract => '-',
            Key.OemPlus or Key.Add => '+',
            Key.OemPeriod or Key.Decimal => '.',
            Key.OemComma => ',',
            Key.Space => ' ',
            _ => '\0'
        };

        return character != '\0';
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTDEVICE
    {
        public ushort usUsagePage;
        public ushort usUsage;
        public int dwFlags;
        public IntPtr hwndTarget;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUTHEADER
    {
        public int dwType;
        public int dwSize;
        public IntPtr hDevice;
        public IntPtr wParam;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWKEYBOARD
    {
        public ushort MakeCode;
        public ushort Flags;
        public ushort Reserved;
        public ushort VKey;
        public uint Message;
        public uint ExtraInformation;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RAWINPUT
    {
        public RAWINPUTHEADER header;
        public RAWKEYBOARD keyboard;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterRawInputDevices(
        [In] RAWINPUTDEVICE[] pRawInputDevices,
        uint uiNumDevices,
        uint cbSize);

    private const int ErrorInsufficientBuffer = 122;

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern int GetMessageTime();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRegisteredRawInputDevices(
        [Out] RAWINPUTDEVICE[]? pRawInputDevices,
        ref uint puiNumDevices,
        uint cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint GetRawInputData(
        IntPtr hRawInput,
        int uiCommand,
        IntPtr pData,
        ref uint pcbSize,
        uint cbSizeHeader);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetRawInputDeviceInfo(
        IntPtr hDevice,
        int uiCommand,
        IntPtr pData,
        ref uint pcbSize);
}

/// <summary>
/// Raw Input 通道的进程内计数，只用于诊断日志；所有入口都在 UI 线程（WM_INPUT、DispatcherTimer、PreviewKeyDown）。
/// </summary>
internal sealed class RawScannerDiagnostics
{
    private long _windowMessages;
    private long _hookMessages;
    private long _threadWmInput;
    private long _threadWmInputOtherHwnd;
    private int _nonRawReports;
    private long _keyDowns;
    private long _readFailures;
    private long _emptyDevicePaths;
    private long _rejectedDevices;
    private long _dispatched;
    private bool? _registrationHealthy;
    private string? _lastSummary;
    private DateTimeOffset _lastSummaryAt = DateTimeOffset.MinValue;
    private DateTimeOffset _lastNonRawReportAt = DateTimeOffset.MinValue;

    public long WindowMessages => _windowMessages;

    public long Dispatched => _dispatched;

    /// <summary>返回 true 表示这是本进程收到的第一条 WM_INPUT。</summary>
    public bool RecordWindowMessage() => ++_windowMessages == 1;

    public void RecordHookMessage() => _hookMessages++;

    /// <summary>返回 true 表示这是本进程在线程消息循环里看到的第一条 WM_INPUT。</summary>
    public bool RecordThreadWmInput(bool targetsRegisteredWindow)
    {
        if (!targetsRegisteredWindow)
        {
            _threadWmInputOtherHwnd++;
        }

        return ++_threadWmInput == 1;
    }

    public long ThreadWmInput => _threadWmInput;

    public long HookMessages => _hookMessages;

    public void RecordKeyDown() => _keyDowns++;

    public void RecordReadFailure() => _readFailures++;

    public void RecordEmptyDevicePath() => _emptyDevicePaths++;

    public void RecordRejectedDevice() => _rejectedDevices++;

    public void RecordDispatched() => _dispatched++;

    /// <summary>返回 true 表示注册健康状态发生变化（含首次核对），需要记日志。</summary>
    public bool RecordRegistrationState(bool healthy)
    {
        if (_registrationHealthy == healthy)
        {
            return false;
        }

        _registrationHealthy = healthy;
        return true;
    }

    /// <summary>首次一定上报；之后计数有变化且距上次至少 interval 才上报，避免刷屏。</summary>
    public bool ShouldReportSummary(DateTimeOffset now, TimeSpan interval)
    {
        var summary = Describe();
        var isFirst = _lastSummary is null;
        if (!isFirst && (string.Equals(summary, _lastSummary, StringComparison.Ordinal) || now - _lastSummaryAt < interval))
        {
            return false;
        }

        _lastSummary = summary;
        _lastSummaryAt = now;
        return true;
    }

    public bool ShouldReportNonRawDelivery(DateTimeOffset now, TimeSpan interval)
    {
        // 现场排查时前几次扫码都要能对照，之后再按间隔限流。
        if (++_nonRawReports <= 5)
        {
            _lastNonRawReportAt = now;
            return true;
        }

        if (now - _lastNonRawReportAt < interval)
        {
            return false;
        }

        _lastNonRawReportAt = now;
        return true;
    }

    public string Describe() =>
        $"wmInput={_windowMessages} threadWmInput={_threadWmInput} threadWmInputOtherHwnd={_threadWmInputOtherHwnd} hookMessages={_hookMessages} keyDown={_keyDowns} readFailures={_readFailures} emptyDevicePath={_emptyDevicePaths} " +
        $"rejectedDevice={_rejectedDevices} dispatched={_dispatched} registrationHealthy={_registrationHealthy?.ToString() ?? "unknown"}";
}
