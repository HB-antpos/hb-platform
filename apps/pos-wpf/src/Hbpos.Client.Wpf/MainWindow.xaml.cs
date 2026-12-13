using System.ComponentModel;
using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Wpf;

public partial class MainWindow : Window, IDisplayMovableWindow
{
    private const int DisplayChangeMessageId = 0x007E;
    private const int RawInputMessageId = 0x00FF;
    private const string MainWindowModeSettingKey = "Shell:MainWindowMode";
    internal const string MainWindowMonitorSettingKey = "Shell:MainWindowMonitor";
    internal const string FullscreenWindowModeValue = "Fullscreen";
    internal const string NormalCenteredWindowModeValue = "NormalCentered";
    private const double NormalWindowWidth = 1366;
    private const double NormalWindowHeight = 768;

    internal delegate IntPtr WindowMessageProcessor(
        IntPtr hwnd,
        int msg,
        IntPtr wParam,
        IntPtr lParam,
        ref bool handled);

    private readonly MainViewModel _viewModel;
    private readonly AppStartupOptions _startupOptions;
    private readonly IRawScannerService _rawScannerService;
    private readonly IScannerInputSuspension? _scannerInputSuspension;
    private readonly IDisplayTopologyService _displayTopologyService;
    private readonly IUiPriorityCoordinator _uiPriorityCoordinator;
    private readonly IAppUpdateCoordinator _appUpdateCoordinator;
    private readonly ILocalAppSettingsRepository _localAppSettingsRepository;
    private readonly IAppShutdownCoordinator _appShutdownCoordinator;
    private readonly IColorThemeService? _colorThemeService;
    private readonly AppUpdateBackgroundCheckScheduler? _appUpdateBackgroundCheckScheduler;
    private readonly AppUpdateUnattendedInstallScheduler? _appUpdateUnattendedInstallScheduler;
    private readonly RemoteMaintenanceUpgradeScheduler? _remoteMaintenanceUpgradeScheduler;
    private readonly StartupProgressTracker? _startupProgress;
    private HwndSource? _hwndSource;
    private Task? _startupInitializationTask;
    private Task _windowModeSaveTask = Task.CompletedTask;
    private readonly KeyboardScannerFallbackBuffer _keyboardScannerFallback = new();
    private readonly ScanInputLagTracker _keyboardInputLag = new();
    private bool _postShowStartupStarted;
    private bool _windowModeRestored;
    private bool _isApplyingWindowMode;
    private bool _isDisplayTopologyCheckPending;
    private bool _isWaitingForWindowModeSaveBeforeClose;
    private bool _isClosingAfterWindowModeSave;
    private WindowState _lastNonMinimizedWindowState = WindowState.Maximized;
    private MonitorIdentity? _rememberedMainMonitor;
    private bool _rememberedMainMonitorPending;

    public bool IsStartupBlockedByAppUpdate { get; private set; }

    public event EventHandler? StartupCompleted;

    public MainWindow(
        MainViewModel viewModel,
        AppStartupOptions startupOptions,
        IRawScannerService rawScannerService,
        IDisplayTopologyService displayTopologyService,
        IUiPriorityCoordinator uiPriorityCoordinator,
        IAppUpdateCoordinator appUpdateCoordinator,
        ILocalAppSettingsRepository localAppSettingsRepository,
        IAppShutdownCoordinator? appShutdownCoordinator = null,
        IColorThemeService? colorThemeService = null,
        ColorThemeSwitcherViewModel? colorThemeSwitcher = null,
        AppUpdateBackgroundCheckScheduler? appUpdateBackgroundCheckScheduler = null,
        AppUpdateUnattendedInstallScheduler? appUpdateUnattendedInstallScheduler = null,
        StartupProgressTracker? startupProgress = null,
        WpfRestartPromptService? restartPrompt = null,
        ColorThemeOnboardingViewModel? colorThemeOnboarding = null,
        RemoteMaintenanceUpgradeScheduler? remoteMaintenanceUpgradeScheduler = null,
        IScannerInputSuspension? scannerInputSuspension = null)
    {
        _viewModel = viewModel;
        _scannerInputSuspension = scannerInputSuspension;
        _startupOptions = startupOptions;
        _rawScannerService = rawScannerService;
        _displayTopologyService = displayTopologyService;
        _uiPriorityCoordinator = uiPriorityCoordinator;
        _appUpdateCoordinator = appUpdateCoordinator;
        _localAppSettingsRepository = localAppSettingsRepository;
        _appShutdownCoordinator = appShutdownCoordinator ?? new AppShutdownCoordinator();
        _colorThemeService = colorThemeService;
        _appUpdateBackgroundCheckScheduler = appUpdateBackgroundCheckScheduler;
        _appUpdateUnattendedInstallScheduler = appUpdateUnattendedInstallScheduler;
        _remoteMaintenanceUpgradeScheduler = remoteMaintenanceUpgradeScheduler;
        _startupProgress = startupProgress;
#if DEBUG
        _viewModel.AppUpdate.ConfigureDebugForceUpdateDismissed(ResumeStartupAfterDebugUpdateDismissalAsync);
#endif
        _viewModel.AppUpdate.ConfigureFooterRecheck(() => _appUpdateCoordinator.CheckForUpdatesAsync(manual: true));
        DataContext = _viewModel;
        InitializeComponent();
        if (colorThemeSwitcher is null)
        {
            ColorThemeSwitcher.Visibility = Visibility.Collapsed;
        }
        else
        {
            ColorThemeSwitcher.DataContext = colorThemeSwitcher;
        }
        // 首次登录配色选择窗：未注册（例如测试里手工构造）时保持隐藏，不能继承主 VM 的 DataContext。
        if (colorThemeOnboarding is null)
        {
            ColorThemeOnboardingOverlay.Visibility = Visibility.Collapsed;
        }
        else
        {
            ColorThemeOnboardingOverlay.DataContext = colorThemeOnboarding;
        }
        // 日结后重启提示浮层：未注册（例如测试里手工构造）时 DataContext 为空，浮层保持隐藏。
        RestartPromptOverlay.DataContext = restartPrompt;
        RestartPromptOverlay.Shown += RestartPromptOverlayShown;
        SourceInitialized += MainWindowSourceInitialized;
        _rawScannerService.ConfigureForegroundState(
            () => IsActive,
            () =>
            {
                var focusedElement = Keyboard.FocusedElement;
                return IsTextInputElement(focusedElement) && IsFocusedElementVisible(focusedElement);
            });
        Loaded += MainWindowLoaded;
        ContentRendered += MainWindowContentRendered;
        PreviewKeyDown += MainWindowPreviewKeyDown;
        PreviewMouseDown += MainWindowUserInput;
        PreviewMouseMove += MainWindowUserInput;
        PreviewMouseWheel += MainWindowUserInput;
        PreviewTouchDown += MainWindowUserInput;
        StateChanged += MainWindowStateChanged;
        Activated += MainWindowActivated;
        Closing += MainWindowClosing;
        Closed += MainWindowClosed;
        if (_scannerInputSuspension is not null)
        {
            _scannerInputSuspension.Changed += OnScannerInputSuspensionChanged;
        }
    }

    private bool IsScannerInputSuspended => _scannerInputSuspension?.IsSuspended == true;

    /// <summary>暂停开始或结束时丢掉已攒的扫码输入，避免暂停前后的半截条码拼到一起。</summary>
    private void OnScannerInputSuspensionChanged(object? sender, EventArgs e)
    {
        void Clear()
        {
            _keyboardScannerFallback.Clear();
            _rawScannerService.ClearPendingInput();
        }

        if (Dispatcher.CheckAccess())
        {
            Clear();
        }
        else
        {
            Dispatcher.BeginInvoke(Clear);
        }
    }

    private void CashierLoginOverlayPasswordBoxPasswordChanged(object sender, RoutedEventArgs e)
    {
        if (sender is PasswordBox passwordBox)
        {
            _viewModel.CashierBarcodeInput = passwordBox.Password;
            // 物理键盘、扫码枪、屏幕键盘（整串赋值 Password）以及 Clear() 都会走到这里，统一在这一处刷新明文闪显。
            UpdateCashierLoginInputReveal(passwordBox.Password);
        }
    }

    // 收银员条码输入后明文闪显的时长；每次新输入都会重新计时，停手后自动恢复圆点。
    internal static readonly TimeSpan CashierLoginRevealDuration = TimeSpan.FromSeconds(2);

    private DispatcherTimer? _cashierLoginRevealTimer;

    /// <summary>
    /// 有内容就在输入框上叠一层明文并启动/重置回隐计时；内容为空则立即收回。
    /// 输入框本身（PasswordBox）始终是唯一的焦点元素，明文层只负责显示，所以不影响扫码焦点与重复登录判断。
    /// 明文只放进叠层 TextBlock，不写日志、不进 ViewModel 之外的任何地方。
    /// </summary>
    private void UpdateCashierLoginInputReveal(string password)
    {
        if (string.IsNullOrEmpty(password))
        {
            HideCashierLoginInputReveal();
            return;
        }

        CashierLoginOverlayRevealText.Text = password;
        if (CashierLoginOverlayRevealText.Visibility != Visibility.Visible)
        {
            CashierLoginOverlayRevealText.Visibility = Visibility.Visible;
            // 圆点与光标一并透明：圆点宽度和数字宽度不同，留着光标会和明文错位。
            CashierLoginOverlayPasswordBox.Foreground = Brushes.Transparent;
            CashierLoginOverlayPasswordBox.CaretBrush = Brushes.Transparent;
        }

        if (_cashierLoginRevealTimer is null)
        {
            _cashierLoginRevealTimer = new DispatcherTimer(DispatcherPriority.Background, Dispatcher)
            {
                Interval = CashierLoginRevealDuration
            };
            _cashierLoginRevealTimer.Tick += (_, _) => HideCashierLoginInputReveal();
        }

        // Stop 再 Start 才会从头计时；扫码枪一次连发多位字符时只是反复重置，开销可忽略。
        _cashierLoginRevealTimer.Stop();
        _cashierLoginRevealTimer.Start();
    }

    /// <summary>收回明文：停计时、清叠层文本、恢复 PasswordBox 原有的前景/光标样式。可重复调用。</summary>
    private void HideCashierLoginInputReveal()
    {
        _cashierLoginRevealTimer?.Stop();
        CashierLoginOverlayRevealText.Text = string.Empty;
        CashierLoginOverlayRevealText.Visibility = Visibility.Collapsed;
        // ClearValue 回到样式/主题给的值，而不是写死某个颜色，深浅色主题都适用。
        CashierLoginOverlayPasswordBox.ClearValue(Control.ForegroundProperty);
        CashierLoginOverlayPasswordBox.ClearValue(PasswordBox.CaretBrushProperty);
    }

    private void CashierLoginOverlayPasswordBoxKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key != Key.Enter)
        {
            return;
        }

        e.Handled = true;
        ExecuteCashierLoginCommandFromOverlay();
    }

    private void CashierLoginOverlayKeyboardButtonClick(object sender, RoutedEventArgs e)
    {
        var key = (sender as Button)?.Tag as string;
        var nextValue = ApplyCashierBarcodeKeyboardInput(CashierLoginOverlayPasswordBox.Password, key);

        // 关键逻辑：屏幕键盘只服务登录遮罩，扫码枪仍由同一个 PasswordBox 接收输入。
        CashierLoginOverlayPasswordBox.Password = nextValue;
        _viewModel.CashierBarcodeInput = nextValue;
        CashierLoginOverlayPasswordBox.Focus();
        Keyboard.Focus(CashierLoginOverlayPasswordBox);
        // 关键逻辑：给 Password 赋值会让 PasswordBox 把光标重置到开头，点完屏幕键盘后再用扫码枪/物理键盘输入就会插到最前面。
        MoveCaretToEnd(CashierLoginOverlayPasswordBox);
    }

    // PasswordBox 没有公开的光标 API；内部的 Select(start, length) 是社区通用做法，反射取一次缓存。
    private static readonly System.Reflection.MethodInfo? PasswordBoxSelectMethod = typeof(PasswordBox).GetMethod(
        "Select",
        System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic,
        binder: null,
        types: [typeof(int), typeof(int)],
        modifiers: null);

    private static bool _passwordBoxCaretFailureLogged;

    /// <summary>把 PasswordBox 的光标移到已输入内容的末尾；反射不可用或调用失败时只记一次日志并保持现状，不影响登录。</summary>
    internal static bool MoveCaretToEnd(PasswordBox passwordBox)
    {
        try
        {
            if (PasswordBoxSelectMethod is null)
            {
                throw new MissingMethodException(nameof(PasswordBox), "Select(int, int)");
            }

            PasswordBoxSelectMethod.Invoke(passwordBox, [passwordBox.Password.Length, 0]);
            return true;
        }
        catch (Exception ex)
        {
            if (!_passwordBoxCaretFailureLogged)
            {
                _passwordBoxCaretFailureLogged = true;
                ConsoleLog.WriteWarning("CashierLogin", $"move password box caret to end failed: {ex.GetType().Name}");
            }

            return false;
        }
    }

    internal static string ApplyCashierBarcodeKeyboardInput(string current, string? key)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            return current;
        }

        if (string.Equals(key, "Clear", StringComparison.OrdinalIgnoreCase))
        {
            return string.Empty;
        }

        if (string.Equals(key, "Back", StringComparison.OrdinalIgnoreCase))
        {
            return current.Length == 0
                ? string.Empty
                : current[..^1];
        }

        return key.Length == 1 && char.IsDigit(key[0])
            ? current + key
            : current;
    }

    private void CashierLoginOverlayButtonClick(object sender, RoutedEventArgs e)
    {
        ClearCashierLoginOverlayInputAfterLogin();
    }

    private void CashierLoginOverlayDiagnoseClick(object sender, RoutedEventArgs e)
    {
        // 连不上服务器时直接打开服务器设置面板并开始检测，现场不用再找入口。
        CashierLoginServerToggle.IsChecked = true;
        _viewModel.ApiServerSettings.Network?.DiagnoseCommand.Execute(null);
    }

    private void CashierLoginOverlayBackToLoginClick(object sender, RoutedEventArgs e)
    {
        CashierLoginServerToggle.IsChecked = false;
    }

    private void CashierLoginServerToggleUnchecked(object sender, RoutedEventArgs e)
    {
        // 回到登录栏后把焦点还给扫码输入框，扫码枪才能继续直接录入。
        FocusCashierLoginOverlayInput();
    }

    private void ExecuteCashierLoginCommandFromOverlay()
    {
        var command = _viewModel.LoginCashierCommand;
        if (!command.CanExecute(null))
        {
            return;
        }

        var input = _viewModel.CashierBarcodeInput.Trim();
        if (_rawScannerService is IScannerInputDeduplicator deduplicator &&
            !deduplicator.TryAcceptScanDelivery(input, RawScannerService.LoginBoxScanSource, DateTimeOffset.Now))
        {
            // 同一次扫码 Raw Input 已经提交过登录（扫码页切到登录弹窗，或登录页以 Raw Input 为准），
            // 登录框里的同一串字符（扫码枪带 Shift 时是符号串）不能再登录一次。
            ConsoleLog.Write("CashierLogin", "login box submission suppressed because raw scanner already delivered the same scan");
            _viewModel.CashierBarcodeInput = string.Empty;
            ClearCashierLoginOverlayInputAfterLogin();
            return;
        }

        command.Execute(null);
        ClearCashierLoginOverlayInputAfterLogin();
    }

    private void ClearCashierLoginOverlayInputAfterLogin()
    {
        // 关键逻辑：PasswordBox 不能普通绑定，登录命令清空 VM 后还要同步清掉屏幕上的敏感输入。
        // 明文闪显立即收回，不等 Background 优先级的 Clear，避免上一位收银员的条码在界面上多停留。
        HideCashierLoginInputReveal();
        _ = Dispatcher.BeginInvoke(
            DispatcherPriority.Background,
            new Action(CashierLoginOverlayPasswordBox.Clear));
    }

    private void CashierLoginOverlayIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        // 弹窗开关都回到登录栏：下一位收银员不应该看到上一次打开的服务器设置面板。
        CashierLoginServerToggle.IsChecked = false;
        // 关键逻辑：弹窗开关都清空输入框，上一次残留的半截条码不能拼进下一次扫码导致「条码无效」。
        CashierLoginOverlayPasswordBox.Clear();
        // 输入框本来就空时 Clear() 不会触发 PasswordChanged，所以这里显式收回，确保明文状态不留给下一位收银员。
        HideCashierLoginInputReveal();
        if (e.NewValue is not true)
        {
            return;
        }

        FocusCashierLoginOverlayInput();
    }

    private void MainWindowActivated(object? sender, EventArgs e)
    {
        // 收银窗口从别的程序切回前台时，WPF 会先恢复旧焦点、再处理激活时的那次鼠标点击；
        // 用 ApplicationIdle 排在它们之后再夺回登录框焦点，并记录前后焦点便于现场核对。
        FocusCashierLoginOverlayInput(DispatcherPriority.ApplicationIdle, "activated");
    }

    private void CashierLoginOverlayIsEnabledChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (e.NewValue is true && sender is UIElement { IsVisible: true })
        {
            // 服务器热切换会暂时禁用整个窗口；解冻后必须重新夺回扫码焦点。
            FocusCashierLoginOverlayInput();
        }
    }

    private void FocusCashierLoginOverlayInput(
        DispatcherPriority priority = DispatcherPriority.Input,
        string? diagnosticReason = null)
    {
        // 关键逻辑：遮盖打开或重新启用后把焦点交给扫码输入框，扫码枪可直接录入收银员条码。
        _ = Dispatcher.BeginInvoke(
            priority,
            new Action(() =>
            {
                if (!CashierLoginOverlayPasswordBox.IsVisible || !CashierLoginOverlayPasswordBox.IsEnabled)
                {
                    return;
                }

                var before = Keyboard.FocusedElement;
                CashierLoginOverlayPasswordBox.Focus();
                Keyboard.Focus(CashierLoginOverlayPasswordBox);
                if (diagnosticReason is not null)
                {
                    ConsoleLog.Write(
                        "CashierLogin",
                        $"login focus restore reason={diagnosticReason} before={DescribeFocusedElement(before)} " +
                        $"after={DescribeFocusedElement(Keyboard.FocusedElement)} windowActive={IsActive}");
                }
            }));
    }

    private static string DescribeFocusedElement(IInputElement? element) => element switch
    {
        null => "<none>",
        FrameworkElement { Name.Length: > 0 } named => $"{named.GetType().Name}#{named.Name}",
        _ => element.GetType().Name
    };

    private void OperationAuthorizationOverlayIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        // 关键逻辑：遮罩开关都清空两路未完成输入，授权条码不得泄漏到下一页面。
        _keyboardScannerFallback.Clear();
        _rawScannerService.ClearPendingInput();
        if (e.NewValue is not true)
        {
            return;
        }

        _ = Dispatcher.BeginInvoke(
            DispatcherPriority.Input,
            new Action(() =>
            {
                OperationAuthorizationCancelButton.Focus();
                Keyboard.Focus(OperationAuthorizationCancelButton);
            }));
    }

    private async void MainWindowLoaded(object sender, RoutedEventArgs e)
    {
        Loaded -= MainWindowLoaded;
        try
        {
            await InitializeForStartupAsync();
        }
        catch (Exception ex)
        {
            // Loaded 事件是 async void，初始化失败时记录并关闭窗口，避免异常脱离任务链。
            ConsoleLog.WriteError("Startup", $"main window initialization failed error={ex.GetType().Name} message={ex.Message}", exception: ex);
            _viewModel.StatusMessage = ex.Message;
            Close();
        }
    }

    public Task InitializeForStartupAsync()
    {
        _startupInitializationTask ??= InitializeForStartupCoreAsync();
        return _startupInitializationTask;
    }

    private async Task InitializeForStartupCoreAsync()
    {
        await RestoreWindowModeAsync();
        if (_colorThemeService is not null)
        {
            // 在主窗口显示前应用本机保存的配色，避免先闪一下默认配色。
            await _colorThemeService.InitializeAsync();
        }

        _startupProgress?.Enter(StartupPhase.Update);
        var updateResult = await RunStartupAppUpdateCheckAsync();
        IsStartupBlockedByAppUpdate = !ShouldContinueStartupAfterAppUpdateCheck(updateResult);
        if (IsStartupBlockedByAppUpdate)
        {
            // 更新闸门未放行前不初始化 scanner 和主 VM，避免旧版本继续进入收银流程。
            return;
        }

        await CompleteStartupInitializationAsync();
    }

    private async Task CompleteStartupInitializationAsync()
    {
        _startupProgress?.Enter(StartupPhase.Device);
        var hwnd = new WindowInteropHelper(this).EnsureHandle();
        await _rawScannerService.InitializeAsync();
        _rawScannerService.Start(hwnd);
        await _viewModel.InitializeAsync(
            _startupOptions,
            _startupProgress is null ? null : _startupProgress.Enter);
        if (!_startupOptions.PreviewMode)
        {
            // 中文注释：启动闸门放行后才开始运行期后台检查与夜间自动安装；Preview 与真实更新链完全隔离。
            _appUpdateBackgroundCheckScheduler?.Start();
            _appUpdateUnattendedInstallScheduler?.Start();
            // 中文注释：夜间空闲窗口把白天预下载的 RustDesk 构建交给 SYSTEM 代理升级；与夜间安装同在 UI 线程启动。
            _remoteMaintenanceUpgradeScheduler?.Start();
        }

        StartupCompleted?.Invoke(this, EventArgs.Empty);
    }

#if DEBUG
    private async Task ResumeStartupAfterDebugUpdateDismissalAsync()
    {
        if (!IsStartupBlockedByAppUpdate)
        {
            return;
        }

        IsStartupBlockedByAppUpdate = false;
        await CompleteStartupInitializationAsync();
        ActivateForScannerInput();
        await Dispatcher.InvokeAsync(static () => { }, DispatcherPriority.Render);
        ContinueStartupAfterShown();
    }
#endif

    public void ContinueStartupAfterShown()
    {
        if (_postShowStartupStarted)
        {
            return;
        }

        _postShowStartupStarted = true;
        _ = ContinueStartupAfterShownCoreAsync();
    }

    public void ActivateForScannerInput()
    {
        if (IsScannerInputSuspended)
        {
            // 中文注释：Zeller 配对窗口（自带置顶）打开期间不抢焦点，否则店长在里面登录时键盘焦点会被抢走。
            return;
        }

        if (WindowState == WindowState.Minimized)
        {
            ApplyWindowMode(_lastNonMinimizedWindowState, persist: false);
        }

        var wasTopmost = Topmost;
        Topmost = true;
        Activate();
        Focus();
        Topmost = wasTopmost;
    }

    private async Task ContinueStartupAfterShownCoreAsync()
    {
        try
        {
            await Dispatcher.InvokeAsync(static () => { }, DispatcherPriority.ContextIdle);
            await Task.Delay(300);
            await _viewModel.ContinueStartupAfterShownAsync(_startupOptions, this);
        }
        catch (Exception ex)
        {
            _viewModel.StatusMessage = ex.Message;
        }
    }

    private async Task<AppUpdateCoordinatorResult> RunStartupAppUpdateCheckAsync()
    {
        return await RunStartupAppUpdateCheckCoreAsync(
            _startupOptions.PreviewMode,
            () => _appUpdateCoordinator.CheckForUpdatesAtStartupAsync(),
            ReportStartupAppUpdateException,
            ReportStartupAppUpdateFailure);
    }

    private void ReportStartupAppUpdateException(Exception ex)
    {
        ConsoleLog.WriteError("Startup", $"app update startup check failed error={ex.GetType().Name} message={ex.Message}", exception: ex);
    }

    private static void ReportStartupAppUpdateFailure(AppUpdateCoordinatorResult result)
    {
        ConsoleLog.WriteError(
            "Startup",
            $"app update startup check allowed status={result.Status} errorCode={result.ErrorCode ?? "<null>"} errorMessage={result.ErrorMessage ?? "<null>"}");
    }

    internal static async Task<AppUpdateCoordinatorResult> RunStartupAppUpdateCheckCoreAsync(
        bool previewMode,
        Func<Task<AppUpdateCoordinatorResult>> checkAsync,
        Action<Exception> reportException,
        Action<AppUpdateCoordinatorResult>? reportFailure = null)
    {
        if (previewMode)
        {
            // Preview 必须与真实更新链完全隔离，避免测试下载或启动生产安装包。
            return AppUpdateCoordinatorResult.NoUpdate();
        }

        try
        {
            var result = await checkAsync();
            if (result.Status is AppUpdateCoordinatorStatus.CheckFailed or AppUpdateCoordinatorStatus.PolicyFailed)
            {
                // 启动自动检查不可用时只记录一次并静默放行；强制更新状态仍由启动闸门阻断。
                reportFailure?.Invoke(result);
            }

            return result;
        }
        catch (Exception ex)
        {
            reportException(ex);
            return AppUpdateCoordinatorResult.CheckFailed();
        }
    }

    internal static bool ShouldContinueStartupAfterAppUpdateCheck(AppUpdateCoordinatorResult result)
    {
        return result.Status switch
        {
            AppUpdateCoordinatorStatus.NoUpdate
                or AppUpdateCoordinatorStatus.OptionalDeclined
                or AppUpdateCoordinatorStatus.OptionalReady
                or AppUpdateCoordinatorStatus.InstallFailed
                or AppUpdateCoordinatorStatus.CheckFailed
                or AppUpdateCoordinatorStatus.PolicyFailed
                // 安装包没下载成功时不显示任何更新提示，也不能卡住启动；下次启动再下载。
                or AppUpdateCoordinatorStatus.DownloadFailed
                // 安装包还没下载时先放行收银，启动后在后台下载；强更下好后空闲即阻断、交易中则等交易结束。
                or AppUpdateCoordinatorStatus.DownloadDeferred => true,
            _ => false
        };
    }

    private void MainWindowSourceInitialized(object? sender, EventArgs e)
    {
        _displayTopologyService.AttachWorkAreaConstraint(this);
        // 句柄刚建好、窗口还没显示：此时挪回上次所在的屏，用户看不到跳屏。
        ApplyRememberedMainMonitor();
        WindowsShellIdentityService.ApplyWindowIdentity(this);
        WindowsShellIdentityService.ApplyWindowIcon(this);
        // 关键逻辑：启动时为扫码初始化提前 EnsureHandle，WPF 在设置 RootVisual 之前就触发 SourceInitialized，
        // 此时 PresentationSource.FromVisual(this) 恒为 null，钩子会被静默跳过（Raw Input 扫码、显示器拓扑检测一直没生效的根因）。
        // 按句柄取 HwndSource 不依赖 RootVisual。
        _hwndSource = HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);
        _hwndSource?.AddHook(MainWindowMessageHook);
        ConsoleLog.Write("Startup", $"main window message hook attached={_hwndSource is not null}");
    }

    private void MainWindowClosed(object? sender, EventArgs e)
    {
        PreviewKeyDown -= MainWindowPreviewKeyDown;
        PreviewMouseDown -= MainWindowUserInput;
        PreviewMouseMove -= MainWindowUserInput;
        PreviewMouseWheel -= MainWindowUserInput;
        PreviewTouchDown -= MainWindowUserInput;
        StateChanged -= MainWindowStateChanged;
        Activated -= MainWindowActivated;
        Closing -= MainWindowClosing;
        if (_scannerInputSuspension is not null)
        {
            _scannerInputSuspension.Changed -= OnScannerInputSuspensionChanged;
        }

        _hwndSource?.RemoveHook(MainWindowMessageHook);
    }

    private async void MainWindowClosing(object? sender, CancelEventArgs e)
    {
        _ = _appShutdownCoordinator.GetOrStartRemainingBudget();
        if (_isClosingAfterWindowModeSave)
        {
            return;
        }

        if (_isWaitingForWindowModeSaveBeforeClose)
        {
            e.Cancel = true;
            return;
        }

        e.Cancel = true;
        _isWaitingForWindowModeSaveBeforeClose = true;
        IsEnabled = false;
        _viewModel.BeginShutdown();
        _appUpdateBackgroundCheckScheduler?.Stop();
        _appUpdateUnattendedInstallScheduler?.Stop();
        _remoteMaintenanceUpgradeScheduler?.Stop();
        try
        {
            _rawScannerService.Stop();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError(
                "Shutdown",
                $"external input stop failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }

        try
        {
            await WaitForClosePreparationAsync(
                () => _windowModeSaveTask,
                _appShutdownCoordinator);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            ConsoleLog.WriteError(
                "Shutdown",
                $"main window close preparation failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }
        finally
        {
            _isWaitingForWindowModeSaveBeforeClose = false;
            _isClosingAfterWindowModeSave = true;
            Close();
        }
    }

    private IntPtr MainWindowMessageHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        QueueDisplayTopologyCheck(msg);
        return ProcessRawScannerWindowMessage(
            _viewModel.AppUpdate.IsForceUpdateBlocking,
            // 中文注释：Zeller 配对窗口打开期间同样吞掉 WM_INPUT（扫码枪在后台也会收到原始输入）。
            _viewModel.ConfirmationDialog.IsOpen || IsScannerInputSuspended,
            msg,
            hwnd,
            wParam,
            lParam,
            _rawScannerService.ProcessWindowMessage,
            ref handled);
    }

    private void QueueDisplayTopologyCheck(int messageId)
    {
        if (!ShouldQueueDisplayTopologyCheck(messageId, _isDisplayTopologyCheckPending))
        {
            return;
        }

        _isDisplayTopologyCheckPending = true;
        _ = Dispatcher.BeginInvoke(
            DispatcherPriority.Background,
            new Action(() =>
            {
                _isDisplayTopologyCheckPending = false;
                if (!IsVisible)
                {
                    return;
                }

                try
                {
                    // 关键逻辑：退出 Win32 消息回调后再读取拓扑，避免断屏过程中同步关闭 WPF 窗口造成重入。
                    var displayCount = _displayTopologyService.GetDisplays().Count;
                    if (!ShouldCloseCustomerDisplayAfterTopologyChange(
                            _viewModel.IsCustomerDisplayOpen,
                            displayCount))
                    {
                        return;
                    }

                    ConsoleLog.Write(
                        "CustomerDisplay",
                        $"display topology changed displayCount={displayCount} action=close reason=no-secondary-display");
                    _viewModel.SetCustomerDisplayWindowMode(CustomerDisplayWindowMode.Closed, this);
                    ActivateForScannerInput();
                }
                catch (Exception ex)
                {
                    ConsoleLog.WriteError(
                        "CustomerDisplay",
                        $"display topology reconciliation failed error={ex.GetType().Name} message={ex.Message}",
                        exception: ex);
                }
            }));
    }

    internal static bool ShouldQueueDisplayTopologyCheck(int messageId, bool isCheckPending)
    {
        return messageId == DisplayChangeMessageId && !isCheckPending;
    }

    internal static bool ShouldCloseCustomerDisplayAfterTopologyChange(
        bool isCustomerDisplayOpen,
        int displayCount)
    {
        return isCustomerDisplayOpen && displayCount < 2;
    }

    private void MainWindowPreviewKeyDown(object sender, KeyEventArgs e)
    {
        _uiPriorityCoordinator.NotifyUserInput();
        var isOperationAuthorizationOpen = _viewModel.OperationAuthorization?.IsPromptOpen == true;
        if (isOperationAuthorizationOpen)
        {
            if (e.Key == Key.Escape)
            {
                _keyboardScannerFallback.Clear();
                _rawScannerService.ClearPendingInput();
                _viewModel.OperationAuthorization?.Cancel();
                e.Handled = true;
                return;
            }

            if (e.Key == Key.Tab)
            {
                return;
            }
        }

        var isForceUpdateBlocking = _viewModel.AppUpdate.IsForceUpdateBlocking;
        var isConfirmationDialogOpen = _viewModel.ConfirmationDialog.IsOpen;
        if (!isForceUpdateBlocking && !isConfirmationDialogOpen && IsScannerInputSuspended)
        {
            // 中文注释：配对期间不把按键攒成扫码，也不吞掉按键（主窗口本来就不是输入焦点）。
            _keyboardScannerFallback.Clear();
            _rawScannerService.ClearPendingInput();
            return;
        }

        if (IsKeyboardScannerFallbackBlocked(isForceUpdateBlocking, isConfirmationDialogOpen))
        {
            _keyboardScannerFallback.Clear();
            if (!isForceUpdateBlocking && isConfirmationDialogOpen && IsAltF4(e))
            {
                // 关键逻辑：普通确认不改变 Alt+F4 的窗口关闭语义，强制更新遮罩仍吞掉全部按键。
                return;
            }

            if (ShouldConsumeBlockedKeyboardInput(isForceUpdateBlocking, isConfirmationDialogOpen, e.Key))
            {
                e.Handled = true;
            }

            return;
        }

        var handledAt = DateTimeOffset.Now;
        // 关键逻辑：按按键事件时间判断字符间隔并与 Raw 配对，界面线程卡顿时积压的按键仍算连续，条码不会被截断。
        var timestamp = ScannerInputTiming.ResolveEventTime(e.Timestamp, Environment.TickCount, handledAt);
        if (e.Key != Key.Enter)
        {
            _keyboardInputLag.RecordCharacter(timestamp, handledAt);
        }

        var result = _keyboardScannerFallback.Process(e.Key, timestamp, e.ImeProcessedKey);
        if (result is null)
        {
            // 授权遮罩打开时吞掉普通按键；仅 Tab 用于焦点导航，Enter 只用于完成扫码。
            e.Handled = isOperationAuthorizationOpen;
            return;
        }

        var absorbedGapMs = _keyboardInputLag.TakeAbsorbedGapMs();
        if (_rawScannerService is IScannerInputDeduplicator deduplicator &&
            !deduplicator.TryAcceptScanDelivery(result, ScannerInputDuplicateGuard.KeyboardFallbackSource, timestamp, handledAt))
        {
            // 同一把 HID 扫码枪可能同时产生 Raw Input 与普通键盘事件，只允许其中一路提交。
            e.Handled = true;
            return;
        }

        if (absorbedGapMs is { } gapMs)
        {
            ScannerInputTiming.ReportStallAbsorbed(ScannerInputDuplicateGuard.KeyboardFallbackSource, result, gapMs);
        }

        if (_viewModel.TryProcessKeyboardScannerInput(result))
        {
            e.Handled = true;
        }
    }

    private void MainWindowUserInput(object? sender, InputEventArgs e)
    {
        _uiPriorityCoordinator.NotifyUserInput();
    }

    private bool IsKeyboardScannerFallbackBlocked(bool isForceUpdateBlocking, bool isConfirmationDialogOpen)
    {
        var focusedElement = Keyboard.FocusedElement;
        return ShouldBlockKeyboardScannerFallback(
            isForceUpdateBlocking,
            isConfirmationDialogOpen,
            IsTextInputElement(focusedElement),
            IsFocusedElementVisible(focusedElement));
    }

    internal static bool ShouldBlockKeyboardScannerFallback(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        bool isTextInputFocused,
        bool isFocusedElementVisible)
    {
        return isForceUpdateBlocking || isConfirmationDialogOpen ||
            ShouldBlockKeyboardScannerFallback(isTextInputFocused, isFocusedElementVisible);
    }

    internal static bool ShouldBlockKeyboardScannerFallback(
        bool isTextInputFocused,
        bool isFocusedElementVisible)
    {
        return isTextInputFocused && isFocusedElementVisible;
    }

    internal static bool ShouldBlockRawScannerWindowMessage(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        int messageId)
    {
        return (isForceUpdateBlocking || isConfirmationDialogOpen) && messageId == RawInputMessageId;
    }

    internal static IntPtr ProcessRawScannerWindowMessage(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        int messageId,
        IntPtr hwnd,
        IntPtr wParam,
        IntPtr lParam,
        WindowMessageProcessor processWindowMessage,
        ref bool handled)
    {
        if (ShouldBlockRawScannerWindowMessage(isForceUpdateBlocking, isConfirmationDialogOpen, messageId))
        {
            // 关键逻辑：全局遮罩打开时吞掉 WM_INPUT，避免 raw scanner 绕过界面门禁修改订单。
            handled = true;
            return IntPtr.Zero;
        }

        return processWindowMessage(hwnd, messageId, wParam, lParam, ref handled);
    }

    internal static bool ShouldConsumeBlockedKeyboardInput(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        Key key)
    {
        if (isForceUpdateBlocking)
        {
            return true;
        }

        return isConfirmationDialogOpen && key is not Key.Escape and not Key.Tab and not Key.Enter;
    }

    private static bool IsAltF4(KeyEventArgs e)
    {
        return e.SystemKey == Key.F4 ||
            e.Key == Key.F4 && Keyboard.Modifiers.HasFlag(ModifierKeys.Alt);
    }

    private void RestartPromptOverlayShown(object? sender, EventArgs e)
    {
        // 关键逻辑：重启浮层出现时同样清空键盘兜底与 Raw Input 残留，避免倒计时期间的扫码被派发到购物车。
        _keyboardScannerFallback.Clear();
        _rawScannerService.ClearPendingInput();
    }

    private void ConfirmationDialogIsVisibleChanged(object sender, DependencyPropertyChangedEventArgs e)
    {
        if (e.NewValue is not true)
        {
            return;
        }

        // 关键逻辑：确认遮罩打开时同时清空键盘兜底与 Raw Input 残留，避免超时派发修改购物车。
        _keyboardScannerFallback.Clear();
        _rawScannerService.ClearPendingInput();

        // 关键逻辑：遮罩出现后默认聚焦取消按钮，Enter 默认走安全分支，Tab 仍可在两按钮间循环。
        _ = Dispatcher.BeginInvoke(
            DispatcherPriority.Input,
            new Action(() =>
            {
                ConfirmationCancelButton.Focus();
                Keyboard.Focus(ConfirmationCancelButton);
            }));
    }

    private static bool IsTextInputElement(object? focusedElement)
    {
        return focusedElement is TextBoxBase or PasswordBox or ComboBox;
    }

    private static bool IsFocusedElementVisible(object? focusedElement)
    {
        return focusedElement is not UIElement uiElement ||
            uiElement.IsVisible &&
            PresentationSource.FromDependencyObject(uiElement) is not null;
    }

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 2)
        {
            ToggleWindowState();
            return;
        }

        if (e.ButtonState == MouseButtonState.Pressed)
        {
            DragMove();
        }
    }

    private void MinimizeButton_Click(object sender, RoutedEventArgs e)
    {
        WindowState = WindowState.Minimized;
    }

    private void MaximizeButton_Click(object sender, RoutedEventArgs e)
    {
        ToggleWindowState();
    }

    private void ToggleWindowState()
    {
        var targetState = _lastNonMinimizedWindowState == WindowState.Maximized
            ? WindowState.Normal
            : WindowState.Maximized;
        ApplyWindowMode(targetState, persist: true);
    }

    private async Task RestoreWindowModeAsync()
    {
        var state = await LoadWindowStateAsync(
            _localAppSettingsRepository,
            ex => ConsoleLog.WriteError(
                "Startup",
                $"main window mode restore failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex));
        ApplyWindowMode(state, persist: false);
        _windowModeRestored = true;

        _rememberedMainMonitor = await LoadMainMonitorAsync(
            _localAppSettingsRepository,
            ex => ConsoleLog.WriteError(
                "Startup",
                $"main window monitor restore failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex));
        _rememberedMainMonitorPending = _rememberedMainMonitor is not null;
        if (PresentationSource.FromVisual(this) is not null)
        {
            ApplyRememberedMainMonitor();
        }
    }

    /// <summary>把主窗口挪回上次（互换屏幕后）所在的屏；那块屏已拔掉或分辨率变了就留在系统默认屏。</summary>
    private void ApplyRememberedMainMonitor()
    {
        if (!_rememberedMainMonitorPending || _rememberedMainMonitor is not { } remembered)
        {
            return;
        }

        _rememberedMainMonitorPending = false;
        var target = _displayTopologyService.GetDisplays().FirstOrDefault(display => display.Identity == remembered);
        if (target is null)
        {
            ConsoleLog.Write("Startup", $"main window monitor restore skipped reason=monitor-not-found remembered={remembered.Format()}");
            return;
        }

        if (_displayTopologyService.GetDisplayForWindow(this)?.Identity == remembered)
        {
            return;
        }

        MoveToDisplay(target, persist: false);
    }

    public void MoveToDisplay(DisplayBounds display) => MoveToDisplay(display, persist: true);

    private void MoveToDisplay(DisplayBounds display, bool persist)
    {
        var targetState = WindowState == WindowState.Minimized ? _lastNonMinimizedWindowState : WindowState;
        _isApplyingWindowMode = true;
        try
        {
            // 未显示前改位置要关掉 CenterScreen，否则 Show 时会被重新居中到鼠标所在的屏。
            WindowStartupLocation = WindowStartupLocation.Manual;
            if (WindowState != WindowState.Normal)
            {
                WindowState = WindowState.Normal;
            }

            DisplayTopologyService.ApplyWorkAreaLimit(this, display);
            PlaceNormalWindowInWorkArea(DisplayTopologyService.ToDipRect(
                this,
                display.WorkAreaLeft,
                display.WorkAreaTop,
                display.WorkAreaWidth,
                display.WorkAreaHeight));
            // 先在目标屏放好普通窗口位置，再恢复最大化：系统按普通位置所在的屏来最大化。
            WindowState = targetState;
        }
        finally
        {
            _isApplyingWindowMode = false;
        }

        ConsoleLog.Write(
            "WindowState",
            $"main window moved monitor={display.Identity.Format()} state={WindowState} persist={persist}");
        if (persist)
        {
            _ = PersistMainMonitorAsync(
                _localAppSettingsRepository,
                display.Identity,
                ex => ConsoleLog.WriteError(
                    "WindowState",
                    $"main window monitor save failed error={ex.GetType().Name} message={ex.Message}",
                    exception: ex));
        }
    }

    private void MainWindowStateChanged(object? sender, EventArgs e)
    {
        if (!_windowModeRestored || _isApplyingWindowMode || WindowState == WindowState.Minimized)
        {
            return;
        }

        _lastNonMinimizedWindowState = WindowState;
        if (WindowState == WindowState.Normal)
        {
            CenterNormalWindow();
        }

        QueueWindowModePersistence(WindowState);
    }

    private void ApplyWindowMode(WindowState state, bool persist)
    {
        _isApplyingWindowMode = true;
        try
        {
            WindowState = state;
            _lastNonMinimizedWindowState = state;
            if (state == WindowState.Normal)
            {
                CenterNormalWindow();
            }
        }
        finally
        {
            _isApplyingWindowMode = false;
        }

        if (persist && _windowModeRestored)
        {
            QueueWindowModePersistence(state);
        }
    }

    private void CenterNormalWindow()
    {
        // 在主窗口当前所在的屏居中（互换屏幕后可能在副屏）；句柄未建好时回落主显示器工作区。
        var display = _displayTopologyService.GetDisplayForWindow(this);
        var workArea = display is null
            ? SystemParameters.WorkArea
            : DisplayTopologyService.ToDipRect(this, display.WorkAreaLeft, display.WorkAreaTop, display.WorkAreaWidth, display.WorkAreaHeight);
        PlaceNormalWindowInWorkArea(workArea);
    }

    private void PlaceNormalWindowInWorkArea(Rect workArea)
    {
        Width = Math.Max(MinWidth, Math.Min(NormalWindowWidth, workArea.Width));
        Height = Math.Max(MinHeight, Math.Min(NormalWindowHeight, workArea.Height));

        var position = StartupSplashWindowPlacement.CenterInWorkArea(
            workArea,
            Width,
            Height);
        Left = position.X;
        Top = position.Y;
    }

    private void QueueWindowModePersistence(WindowState state)
    {
        var mode = GetPersistedWindowMode(state);
        if (mode is null)
        {
            return;
        }

        // 同一 UI 线程按触发顺序排队，避免快速切换时较早的异步写入覆盖最终状态。
        _windowModeSaveTask = PersistWindowModeAfterAsync(
            _windowModeSaveTask,
            _localAppSettingsRepository,
            mode,
            ex => ConsoleLog.WriteError(
                "WindowState",
                $"main window mode save failed mode={mode} error={ex.GetType().Name} message={ex.Message}",
                exception: ex));
    }

    internal static async Task<WindowState> LoadWindowStateAsync(
        ILocalAppSettingsRepository settingsRepository,
        Action<Exception> reportException)
    {
        try
        {
            var savedMode = await settingsRepository
                .GetValueAsync(MainWindowModeSettingKey)
                .ConfigureAwait(false);
            return ResolveWindowState(savedMode);
        }
        catch (Exception ex)
        {
            // 窗口偏好损坏不应阻断收银启动。
            reportException(ex);
            return WindowState.Maximized;
        }
    }

    internal static async Task<MonitorIdentity?> LoadMainMonitorAsync(
        ILocalAppSettingsRepository settingsRepository,
        Action<Exception> reportException)
    {
        try
        {
            var saved = await settingsRepository
                .GetValueAsync(MainWindowMonitorSettingKey)
                .ConfigureAwait(false);
            return MonitorIdentity.Parse(saved);
        }
        catch (Exception ex)
        {
            // 屏幕偏好读失败只回落默认屏，不阻断收银启动。
            reportException(ex);
            return null;
        }
    }

    internal static async Task PersistMainMonitorAsync(
        ILocalAppSettingsRepository settingsRepository,
        MonitorIdentity monitor,
        Action<Exception> reportException)
    {
        try
        {
            await settingsRepository
                .SetValueAsync(MainWindowMonitorSettingKey, monitor.Format())
                .ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            reportException(ex);
        }
    }

    internal static async Task PersistWindowModeAfterAsync(
        Task previousSave,
        ILocalAppSettingsRepository settingsRepository,
        string mode,
        Action<Exception> reportException)
    {
        try
        {
            await previousSave.ConfigureAwait(false);
            await settingsRepository
                .SetValueAsync(MainWindowModeSettingKey, mode)
                .ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            reportException(ex);
        }
    }

    internal static async Task WaitForPendingWindowModeSaveAsync(Func<Task> getPendingSave)
    {
        while (true)
        {
            var pendingSave = getPendingSave();
            await pendingSave;
            if (ReferenceEquals(pendingSave, getPendingSave()))
            {
                return;
            }
        }
    }

    internal static async Task WaitForClosePreparationAsync(
        Func<Task> getPendingWindowModeSave,
        IAppShutdownCoordinator shutdownCoordinator)
    {
        var windowSaveTask = WaitForPendingWindowModeSaveAsync(getPendingWindowModeSave);
        var remainingBudget = shutdownCoordinator.GetOrStartRemainingBudget();
        var windowSaveBudget = remainingBudget < TimeSpan.FromMilliseconds(250)
            ? remainingBudget
            : TimeSpan.FromMilliseconds(250);
        try
        {
            if (windowSaveBudget > TimeSpan.Zero)
            {
                await windowSaveTask.WaitAsync(windowSaveBudget);
            }
        }
        catch (TimeoutException)
        {
            _ = windowSaveTask.ContinueWith(
                static completedTask => _ = completedTask.Exception,
                CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
            ConsoleLog.WriteError(
                "Shutdown",
                $"window state did not finish within {windowSaveBudget.TotalMilliseconds:F0}ms; continuing bounded shutdown");
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(
                "Shutdown",
                $"window close preparation failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }

        await shutdownCoordinator.PrepareAsync();
    }

    internal static WindowState ResolveWindowState(string? savedMode)
    {
        return string.Equals(savedMode, NormalCenteredWindowModeValue, StringComparison.OrdinalIgnoreCase)
            ? WindowState.Normal
            : WindowState.Maximized;
    }

    internal static string? GetPersistedWindowMode(WindowState state)
    {
        return state switch
        {
            WindowState.Maximized => FullscreenWindowModeValue,
            WindowState.Normal => NormalCenteredWindowModeValue,
            _ => null
        };
    }

    private void MainWindowContentRendered(object? sender, EventArgs e)
    {
        ContentRendered -= MainWindowContentRendered;
        try
        {
            // 关键逻辑：首帧画完后窗口尺寸、最大化状态与界面缩放都已确定，记一次屏幕诊断，
            // 用于远程判断"底部被任务栏挡住"是缩放比例过高（内容被裁）还是任务栏自动隐藏（工作区 = 整屏）。
            ConsoleLog.Write(
                "Startup",
                BuildDisplayDiagnosticsMessage(
                    DisplayTopologyService.FindDisplayForWindow(this),
                    System.Windows.Media.VisualTreeHelper.GetDpi(this).DpiScaleX,
                    ActualWidth,
                    ActualHeight,
                    WindowState));
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(
                "Startup",
                $"main window display diagnostics failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }
    }

    internal static string BuildDisplayDiagnosticsMessage(
        DisplayBounds? display,
        double dpiScale,
        double windowWidth,
        double windowHeight,
        WindowState windowState)
    {
        var scale = AdaptiveUiScale.Calculate(windowWidth, windowHeight);
        var logicalWidth = windowWidth / scale;
        var logicalHeight = windowHeight / scale;
        // 缩放后的逻辑尺寸仍低于设计基准，说明已触到缩放下限，内容右侧或底部会被裁掉。
        var contentClipped = logicalWidth < AdaptiveUiScale.DesignWidth - 0.5d
            || logicalHeight < AdaptiveUiScale.DesignHeight - 0.5d;
        // 任务栏占用 = 整屏 − 工作区（设备像素）；为 0x0 通常表示任务栏自动隐藏或平板模式。
        var displayText = display is null
            ? "monitor=<unknown> workArea=<unknown> taskbarReserved=<unknown>"
            : string.Create(
                CultureInfo.InvariantCulture,
                $"monitor={display.MonitorWidth}x{display.MonitorHeight} workArea={display.WorkAreaWidth}x{display.WorkAreaHeight} taskbarReserved={display.MonitorWidth - display.WorkAreaWidth}x{display.MonitorHeight - display.WorkAreaHeight}");

        return string.Create(
            CultureInfo.InvariantCulture,
            $"main window display {displayText} dpiScale={dpiScale:0.##} windowDip={windowWidth:0.#}x{windowHeight:0.#} windowState={windowState} contentScale={scale:0.##} contentLogical={logicalWidth:0}x{logicalHeight:0} contentClipped={contentClipped}");
    }
}

internal sealed class KeyboardScannerFallbackBuffer
{
    private static readonly TimeSpan ScanTimeout = TimeSpan.FromMilliseconds(120);
    private const int MinBarcodeLength = RawScannerInputProcessor.DefaultMinBarcodeLength;
    private readonly System.Text.StringBuilder _buffer = new();
    private DateTimeOffset _lastInputAt = DateTimeOffset.MinValue;

    public string? Process(Key key, DateTimeOffset timestamp, Key imeProcessedKey = Key.None)
    {
        if (key == Key.ImeProcessed && imeProcessedKey != Key.None)
        {
            // 中文输入法会把扫码枪字母键标记为 ImeProcessed，必须还原物理按键后再进入扫码缓冲。
            key = imeProcessedKey;
        }

        if (key == Key.Enter)
        {
            return Complete();
        }

        if (!TryMapCharacter(key, out var character))
        {
            Clear();
            return null;
        }

        if (_buffer.Length > 0 && timestamp - _lastInputAt > ScanTimeout)
        {
            ScannerInputTiming.ReportGapReset(
                ScannerInputDuplicateGuard.KeyboardFallbackSource,
                _buffer.Length,
                (timestamp - _lastInputAt).TotalMilliseconds);
            _buffer.Clear();
        }

        _buffer.Append(character);
        _lastInputAt = timestamp;
        return null;
    }

    public void Clear()
    {
        _buffer.Clear();
        _lastInputAt = DateTimeOffset.MinValue;
    }

    private string? Complete()
    {
        var barcode = _buffer.ToString();
        Clear();
        return barcode.Length >= MinBarcodeLength ? barcode : null;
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
}
