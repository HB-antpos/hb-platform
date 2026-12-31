using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
using Microsoft.Extensions.Configuration;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Hbpos.Client.Wpf.Services;

public sealed record AppUpdateUnattendedInstallOptions(
    bool IsEnabled,
    TimeOnly WindowStart,
    TimeOnly WindowEnd,
    TimeOnly? ThursdayWindowStart = null)
{
    public const string WindowConfigurationKey = "AppUpdate:UnattendedInstallWindow";

    public static readonly TimeOnly DefaultWindowStart = new(18, 0);

    public static readonly TimeOnly DefaultWindowEnd = new(8, 0);

    // 中文注释：周四晚上门店营业到更晚，当晚的窗口推迟到 20:00 开始，结束时间（次日 08:00）不变。
    public static readonly TimeOnly DefaultThursdayWindowStart = new(20, 0);

    public static AppUpdateUnattendedInstallOptions Default { get; } =
        new(true, DefaultWindowStart, DefaultWindowEnd, DefaultThursdayWindowStart);

    public static AppUpdateUnattendedInstallOptions Disabled { get; } =
        new(false, DefaultWindowStart, DefaultWindowEnd, DefaultThursdayWindowStart);

    // 中文注释：按本机时间判断，窗口含开始不含结束；支持跨零点的窗口（例如 18:00-08:00）。
    // 开始时间按当天星期取（周四可单独推迟），所以周四凌晨仍属于周三晚上开始的窗口。
    public bool IsWithinWindow(DateTime localDateTime)
    {
        if (!IsEnabled)
        {
            return false;
        }

        var localTime = TimeOnly.FromDateTime(localDateTime);
        var windowStart = localDateTime.DayOfWeek == DayOfWeek.Thursday && ThursdayWindowStart is { } thursdayStart
            ? thursdayStart
            : WindowStart;

        return windowStart < WindowEnd
            ? localTime >= windowStart && localTime < WindowEnd
            : localTime >= windowStart || localTime < WindowEnd;
    }

    public static AppUpdateUnattendedInstallOptions FromConfiguration(IConfiguration configuration, bool isDebugBuild)
    {
        var raw = configuration[WindowConfigurationKey]?.Trim();
        if (string.IsNullOrWhiteSpace(raw))
        {
            // 中文注释：Debug 构建默认关闭，避免开发机开着调试版过夜时被装上正式安装包；需要调试时显式配置窗口即可。
            return isDebugBuild ? Disabled : Default;
        }

        if (string.Equals(raw, "off", StringComparison.OrdinalIgnoreCase))
        {
            return Disabled;
        }

        // 中文注释：显式配置的窗口每天一致，不再套用周四推迟，避免与自定义时段拼出意外的区间。
        return TryParseWindow(raw, out var start, out var end)
            ? new AppUpdateUnattendedInstallOptions(true, start, end)
            : isDebugBuild ? Disabled : Default;
    }

    private static bool TryParseWindow(string raw, out TimeOnly start, out TimeOnly end)
    {
        start = default;
        end = default;
        var parts = raw.Split('-', 2, StringSplitOptions.TrimEntries);
        return parts.Length == 2 &&
            TimeOnly.TryParseExact(parts[0], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out start) &&
            TimeOnly.TryParseExact(parts[1], "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out end) &&
            start != end;
    }
}

public interface IAppUpdateElevationProbe
{
    // 中文注释：安装包需要管理员权限；返回本机直接运行安装器时能否提权而不弹 UAC 确认框（已提权、关闭 UAC 或“不提示直接提升”）。
    bool CanElevateWithoutPrompt(out string reason);

    // 中文注释：安装包是否已为这份安装目录注册管理员更新代理（SYSTEM 计划任务），更新窗口可请它免 UAC 安装。
    bool IsUpdateAgentRegistered();
}

public sealed class WindowsAppUpdateElevationProbe(Func<bool>? isUpdateAgentRegistered = null) : IAppUpdateElevationProbe
{
    private const int TokenElevationTypeInformationClass = 18;
    private const int TokenElevationTypeLimited = 3;
    private const string UacPolicyKeyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";
    private readonly Func<bool> _isUpdateAgentRegistered = isUpdateAgentRegistered ?? WindowsUpdateAgentRegistration.IsRegisteredForThisInstall;

    public bool IsUpdateAgentRegistered() => _isUpdateAgentRegistered();

    public bool CanElevateWithoutPrompt(out string reason)
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
            {
                // 中文注释：进程已持有完整管理员令牌（已提权或关闭了 UAC），子进程直接继承，不会弹框。
                reason = "administrator-token";
                return true;
            }

            if (GetElevationType(identity) != TokenElevationTypeLimited)
            {
                reason = "standard-user";
                return false;
            }

            // 中文注释：管理员账号的受限令牌：只有“不提示直接提升”(0) 才能无人值守，缺省值 5 会弹同意框。
            var consentPromptBehavior = ReadConsentPromptBehaviorAdmin();
            if (consentPromptBehavior == 0)
            {
                reason = "administrator-elevates-without-prompt";
                return true;
            }

            reason = $"uac-prompt consentPromptBehaviorAdmin={consentPromptBehavior?.ToString(CultureInfo.InvariantCulture) ?? "default"}";
            return false;
        }
        catch (Exception ex) when (ex is SecurityException or UnauthorizedAccessException or IOException or Win32Exception)
        {
            reason = $"probe-failed {ex.GetType().Name}";
            return false;
        }
    }

    private static int GetElevationType(WindowsIdentity identity)
    {
        return GetTokenInformation(
            identity.AccessToken,
            TokenElevationTypeInformationClass,
            out var elevationType,
            sizeof(int),
            out _)
            ? elevationType
            : 0;
    }

    private static int? ReadConsentPromptBehaviorAdmin()
    {
        using var key = Registry.LocalMachine.OpenSubKey(UacPolicyKeyPath);
        return key?.GetValue("ConsentPromptBehaviorAdmin") is int value ? value : null;
    }

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(
        SafeAccessTokenHandle tokenHandle,
        int tokenInformationClass,
        out int tokenInformation,
        int tokenInformationLength,
        out int returnLength);
}

// 中文注释：查询“HB POS Update Agent”计划任务是否已为当前安装目录注册。任务名与动作路径必须与更新程序里的
// WindowsUpdateAgentTaskScheduler 和安装脚本保持一致；只读查询，不需要管理员权限。
public static class WindowsUpdateAgentRegistration
{
    public const string TaskName = "HB POS Update Agent";

    public static bool IsRegisteredForThisInstall()
    {
        try
        {
            var expectedPath = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "updater", "Hbpos.Updater.exe"));
            if (!File.Exists(expectedPath))
            {
                return false;
            }

            var serviceType = Type.GetTypeFromProgID("Schedule.Service");
            if (serviceType is null)
            {
                return false;
            }

            dynamic service = Activator.CreateInstance(serviceType)!;
            service.Connect();
            dynamic task = service.GetFolder("\\").GetTask(TaskName);
            if (!(bool)task.Enabled || (int)task.Definition.Actions.Count < 1)
            {
                return false;
            }

            var registeredPath = (string)task.Definition.Actions.Item(1).Path;
            return string.Equals(Path.GetFullPath(registeredPath), expectedPath, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or FileNotFoundException
            or DirectoryNotFoundException or InvalidCastException or ArgumentException or NotSupportedException
            or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException)
        {
            return false;
        }
    }
}

// 中文注释：夜间无人值守安装：窗口内（默认本机 18:00-次日 08:00，周四 20:00-次日 08:00）只要有更新且收银机空闲，就直接拉起静默安装器，
// 不管当前是否显示强更遮罩、是否有收银员登录。白天的提示与确认流程不受影响。
// 当天日结保存后、收银员已登出时（IPostDailyCloseMaintenanceWindow）也算在窗口内，早关门的门店不必等到 18:00。
// 白天只要没有收银员登录（开机后停在登录框、收银员登出后）同样算在窗口内：没人在用就不必等到晚上；
// 照样要连续两轮空闲、能免 UAC 安装才拉起安装器。有收银员登录的白天仍然只提示、不自动安装。
public sealed class AppUpdateUnattendedInstallScheduler(
    IAppUpdateCoordinator coordinator,
    IAppUpdateInstallSafetyGuard safetyGuard,
    IAppUpdateElevationProbe elevationProbe,
    AppUpdateUnattendedInstallOptions options,
    TimeProvider? timeProvider = null,
    Func<TimeSpan, CancellationToken, Task>? delayAsync = null,
    IPostDailyCloseMaintenanceWindow? postDailyCloseWindow = null,
    ICashierSessionContext? cashierSessionContext = null) : IDisposable
{
    public static readonly TimeSpan TickInterval = TimeSpan.FromMinutes(5);

    // 中文注释：没有更新或检查、下载失败后，同一晚隔 30 分钟再试，避免整夜每 5 分钟请求一次更新中心。
    public static readonly TimeSpan RetryInterval = TimeSpan.FromMinutes(30);

    private const int RequiredIdleTicks = 2;
    private const int MaxInstallFailuresPerWindow = 3;

    private readonly TimeProvider _timeProvider = timeProvider ?? TimeProvider.System;
    private readonly Func<TimeSpan, CancellationToken, Task> _delayAsync =
        delayAsync ?? ((delay, cancellationToken) => Task.Delay(delay, cancellationToken));
    private readonly CancellationTokenSource _stopping = new();
    private int _started;
    private int _idleTicks;
    private int _installFailures;
    private bool _windowBlocked;
    private DateTimeOffset? _nextAttemptUtc;

    internal Task LoopTask { get; private set; } = Task.CompletedTask;

    // 中文注释：必须在 UI 线程启动；循环在 UI 同步上下文里恢复，协调器与安全守卫读取的界面状态不会跨线程。
    public void Start()
    {
        if (!options.IsEnabled ||
            _stopping.IsCancellationRequested ||
            Interlocked.Exchange(ref _started, 1) == 1)
        {
            return;
        }

        LoopTask = RunAsync(_stopping.Token);
    }

    public void Stop()
    {
        if (!_stopping.IsCancellationRequested)
        {
            _stopping.Cancel();
        }
    }

    public void Dispose()
    {
        Stop();
        _stopping.Dispose();
    }

    internal async Task TickAsync(CancellationToken cancellationToken)
    {
        try
        {
            var localNow = _timeProvider.GetLocalNow();
            if (!options.IsWithinWindow(localNow.DateTime) &&
                postDailyCloseWindow?.IsOpen != true &&
                !IsSignedOutRegister())
            {
                // 中文注释：白天有收银员登录即走到这里；登录会清掉空闲计数，登出后要重新累计两轮。
                ResetWindowState();
                return;
            }

            if (_windowBlocked)
            {
                return;
            }

            // 中文注释：连续两轮（至少 5 分钟）都没有进行中的交易才算空闲，给深夜仍在营业的门店留出收尾时间。
            if (!safetyGuard.CanInstallUpdate(out _, out _))
            {
                _idleTicks = 0;
                return;
            }

            if (++_idleTicks < RequiredIdleTicks)
            {
                return;
            }

            var utcNow = _timeProvider.GetUtcNow();
            if (_nextAttemptUtc is { } nextAttemptUtc && utcNow < nextAttemptUtc)
            {
                return;
            }

            // 中文注释：安装包需要管理员权限。有管理员更新代理就请它免 UAC 安装；本机直接运行安装器也不弹 UAC 时才允许直接运行。
            // 两者都没有时，弹 UAC 确认框无人点击会让 POS 卡在拉起安装器这一步，当晚跳过、留给白天手动安装。
            var agentAvailable = elevationProbe.IsUpdateAgentRegistered();
            var directInstallAvailable = elevationProbe.CanElevateWithoutPrompt(out var reason);
            if (!agentAvailable && !directInstallAvailable)
            {
                _windowBlocked = true;
                ConsoleLog.WriteError("AppUpdate", $"unattended app update install skipped: elevation would prompt reason={reason}");
                return;
            }

            var result = await coordinator.InstallUpdateUnattendedAsync(agentAvailable, directInstallAvailable, cancellationToken);
            HandleResult(result, utcNow);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 中文注释：单轮异常只记录日志，下一轮继续，不能终止循环或影响收银。
            _nextAttemptUtc = _timeProvider.GetUtcNow() + RetryInterval;
            ConsoleLog.WriteError(
                "AppUpdate",
                $"unattended app update install failed error={ex.GetType().Name} message={ex.Message}",
                exception: ex);
        }
    }

    private void HandleResult(AppUpdateCoordinatorResult result, DateTimeOffset utcNow)
    {
        switch (result.Status)
        {
            case AppUpdateCoordinatorStatus.Installed:
                ConsoleLog.Write("AppUpdate", "unattended app update installer launched; POS is exiting for the update");
                return;
            case AppUpdateCoordinatorStatus.AlreadyRunning:
                // 中文注释：其他检查或下载正在进行，下一轮再试。
                return;
            case AppUpdateCoordinatorStatus.UnattendedInstallSkipped
                when result.ErrorCode == AppUpdateCoordinator.UnattendedActiveTransactionErrorCode:
                // 中文注释：拉起前一刻有人开始交易，重新累计空闲。
                _idleTicks = 0;
                return;
            case AppUpdateCoordinatorStatus.UnattendedInstallSkipped:
                // 中文注释：安装参数不是静默参数等“当晚都不会变”的原因，本晚不再重试。
                _windowBlocked = true;
                ConsoleLog.WriteError(
                    "AppUpdate",
                    $"unattended app update install skipped errorCode={result.ErrorCode ?? "<null>"} errorMessage={result.ErrorMessage ?? "<null>"}");
                return;
            case AppUpdateCoordinatorStatus.InstallFailed:
                _installFailures++;
                _windowBlocked = _installFailures >= MaxInstallFailuresPerWindow;
                ConsoleLog.WriteError(
                    "AppUpdate",
                    $"unattended app update installer launch failed attempt={_installFailures} detail={FormatDetail(result)}");
                return;
            case AppUpdateCoordinatorStatus.CheckFailed
                or AppUpdateCoordinatorStatus.PolicyFailed
                or AppUpdateCoordinatorStatus.DownloadFailed:
                _nextAttemptUtc = utcNow + RetryInterval;
                ConsoleLog.WriteError(
                    "AppUpdate",
                    $"unattended app update check status={result.Status} errorCode={result.ErrorCode ?? "<null>"} detail={FormatDetail(result)}");
                return;
            default:
                _nextAttemptUtc = utcNow + RetryInterval;
                return;
        }
    }

    // 中文注释：没有收银员登录的收银机不分时段都可以自动安装。自动安装被配置关闭（off / Debug 构建）时不生效；
    // 没注入登录状态（旧的构造方式）时按原来只看时段的口径。
    private bool IsSignedOutRegister()
    {
        return options.IsEnabled && cashierSessionContext is { CurrentSession: null };
    }

    private void ResetWindowState()
    {
        _idleTicks = 0;
        _installFailures = 0;
        _windowBlocked = false;
        _nextAttemptUtc = null;
    }

    private async Task RunAsync(CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                await _delayAsync(TickInterval, cancellationToken);
                await TickAsync(cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // 中文注释：窗口关闭时正常结束循环。
        }
    }

    private static string FormatDetail(AppUpdateCoordinatorResult result)
    {
        return result.ErrorMessage ??
            (result.StatusArgs.Length > 0 ? Convert.ToString(result.StatusArgs[0], CultureInfo.InvariantCulture) : null) ??
            "<null>";
    }
}
