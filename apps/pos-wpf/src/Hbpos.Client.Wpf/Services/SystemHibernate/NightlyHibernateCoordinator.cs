using System.Globalization;
using Hbpos.Client.Wpf.Models;

namespace Hbpos.Client.Wpf.Services;

/// <summary>休眠流程的界面抽象：与重启共用同一个浮层（<see cref="WpfRestartPromptService"/>），只是文案换成「休眠」。</summary>
public interface IHibernatePromptUi
{
    /// <summary>浮层正被别的流程（例如凌晨重启倒计时）占用。</summary>
    bool IsBusy { get; }

    Task<RestartBlockedChoice> ShowHibernateBlockedAsync(RestartSafetyReport report, CancellationToken cancellationToken);

    /// <summary>进入倒计时界面；返回的任务在点「取消休眠 / 立即休眠」时完成。</summary>
    Task<RestartCountdownAction> ShowHibernateCountdown(int totalSeconds, CancellationToken cancellationToken);

    void SetCountdownRemaining(int remainingSeconds);

    void ShowHibernateWorking();

    Task ShowHibernateFailureAsync(RestartFailureInfo info, CancellationToken cancellationToken);

    void Hide();
}

public enum HibernateFlowOutcome
{
    /// <summary>不在休眠窗口、开关关着，或今晚已经处理过。</summary>
    NotDue,

    /// <summary>条件还没满足（有人登录、空闲时间不够、凌晨重启还没做、更新检查进行中），下次再看。</summary>
    Waiting,

    /// <summary>安全检查有硬性问题（购物车、付款、刷卡待恢复等）。</summary>
    Blocked,

    /// <summary>有新版本，交给夜间无人值守安装；装好重开后再判定。</summary>
    UpdatePending,

    Cancelled,

    /// <summary>本机不能休眠或不能定时唤醒：今晚不休眠（宁可整晚开着，也不能早上醒不来）。</summary>
    Unavailable,

    /// <summary>已经休眠并醒来。</summary>
    Resumed,

    Failed
}

public interface INightlyHibernateCoordinator
{
    /// <summary>
    /// 由主界面时钟每 30 秒调用：凌晨窗口内、开关开、没有收银员登录且连续空闲、安全检查通过、
    /// 当场检查确认没有新版本时，倒计时后休眠，并设好早上的唤醒定时器。醒来后在同一次调用里收尾。
    /// 任何异常都在内部消化，绝不影响收银。
    /// </summary>
    Task<HibernateFlowOutcome> RunIfDueAsync(PosSessionState session, CancellationToken cancellationToken = default);

    /// <summary>
    /// 设置页「休眠测试」：跳过时间窗口、开关、空闲与更新检查，安全检查与可取消倒计时照常，
    /// 休眠后 <see cref="NightlyHibernateOptions.TestWakeAfterSeconds"/> 秒自动唤醒，用来验证这台电脑能不能被定时叫醒。
    /// </summary>
    Task<HibernateFlowOutcome> RunTestAsync(PosSessionState session, CancellationToken cancellationToken = default);
}

public sealed class NightlyHibernateCoordinator(
    ISystemHibernateSettingsStore settingsStore,
    ICashierSessionContext cashierSessionContext,
    IRestartSafetyChecker safetyChecker,
    IAppUpdateCoordinator appUpdateCoordinator,
    IPowerManagementService power,
    IHibernatePromptUi ui,
    NightlyHibernateOptions options,
    ISystemRestartSettingsStore restartSettingsStore,
    SystemRestartOptions restartOptions,
    IRuntimeResourceSampler resourceSampler,
    ILocalSqliteCheckpointService? checkpointService = null,
    IOperationAuditLogger? auditLogger = null,
    TimeProvider? timeProvider = null) : INightlyHibernateCoordinator
{
    private const string LogCategory = "Hibernate";

    // 倒计时期间每隔几秒复查一次安全条件。
    private const int RecheckEverySeconds = 5;

    // 设置页测试的失败编号：不是 Windows 错误码，只用于界面与日志对照。
    internal const int TestErrorHibernateNotAllowed = -2;
    internal const int TestErrorWakeTimersDisabled = -3;
    internal const int TestErrorWakeTimerUnavailable = -4;

    private readonly TimeProvider _clock = timeProvider ?? TimeProvider.System;

    private int _running;
    private bool _capabilitiesLogged;
    private DateTimeOffset? _idleSinceUtc;
    private DateTimeOffset? _nextUpdateCheckUtc;
    private bool _lastUpdateCheckFailed;

    // 同一原因的等待 / 拦截只记一次日志，避免每 30 秒刷一行。
    private string? _lastWaitReason;

    // 定时唤醒后保持常亮的截止时间与唤醒时刻的输入时间戳；null 表示当前没有保持常亮。
    private DateTimeOffset? _keepAwakeUntilUtc;
    private int _resumeInputMarker;

    private enum UpdateGate
    {
        Clear,
        ClearOffline,
        Wait,
        Pending
    }

    private enum CountdownEnd
    {
        Completed,
        Cancelled,
        BecameUnsafe
    }

    private sealed record NightWindow(DateOnly Date, DateTimeOffset StartLocal, DateTimeOffset EndLocal);

    public async Task<HibernateFlowOutcome> RunIfDueAsync(
        PosSessionState session,
        CancellationToken cancellationToken = default)
    {
        if (Interlocked.Exchange(ref _running, 1) == 1)
        {
            return HibernateFlowOutcome.Waiting;
        }

        var correlation = OperationAuditEvents.CreateCorrelation();
        var log = new ApplicationLogContext(TraceId: correlation.TraceId);
        try
        {
            var nowUtc = _clock.GetUtcNow();
            ReleaseKeepAwakeIfDue(nowUtc, log);
            LogCapabilitiesOnce(log);

            var localNow = _clock.GetLocalNow();
            var window = CurrentWindow(localNow);
            if (window is null)
            {
                ResetNightState();
                return HibernateFlowOutcome.NotDue;
            }

            if (!await settingsStore.IsEnabledAsync(cancellationToken) ||
                await settingsStore.GetLastHandledNightAsync(cancellationToken) == window.Date)
            {
                ResetNightState();
                return HibernateFlowOutcome.NotDue;
            }

            // 有人登录就重新计空闲：收银员登出后至少连续空闲 IdleMinutes 才休眠。
            if (cashierSessionContext.CurrentSession is not null)
            {
                _idleSinceUtc = null;
                return Wait("CASHIER_SIGNED_IN", log);
            }

            if (ui.IsBusy)
            {
                return Wait("PROMPT_BUSY", log);
            }

            // 当晚需要每周重启：先让 03:00 的重启做完（重启后开机时长清零，POS 自动重开），再休眠。
            if (await IsOvernightRestartPendingAsync(localNow, cancellationToken))
            {
                return Wait("RESTART_PENDING", log);
            }

            _idleSinceUtc ??= nowUtc;
            if (nowUtc - _idleSinceUtc.Value < options.IdleThreshold)
            {
                return HibernateFlowOutcome.Waiting;
            }

            var report = await safetyChecker.CheckAsync(cancellationToken);
            if (!report.IsSafe)
            {
                var reason = report.HardIssues[0].ReasonCode;
                if (_lastWaitReason != reason)
                {
                    _lastWaitReason = reason;
                    LogIssues("blocked", report, log);
                    RecordAudit(session, "Skipped", reason, Describe(report), correlation);
                }

                return HibernateFlowOutcome.Blocked;
            }

            var updateGate = await CheckUpdateGateAsync(nowUtc, window.EndLocal.ToUniversalTime(), log, cancellationToken);
            if (updateGate == UpdateGate.Wait)
            {
                return HibernateFlowOutcome.Waiting;
            }

            if (updateGate == UpdateGate.Pending)
            {
                return HibernateFlowOutcome.UpdatePending;
            }

            var capabilities = power.GetCapabilities();
            if (!capabilities.HibernateAllowed || !capabilities.WakeTimersAllowed)
            {
                // 不能休眠或不能定时唤醒：今晚放弃（宁可开着，也不能早上醒不来）。记一次审计便于后台找出这类机器。
                await settingsStore.MarkNightHandledAsync(window.Date, cancellationToken);
                var code = capabilities.HibernateAllowed ? "WAKE_TIMERS_DISABLED" : "HIBERNATE_UNAVAILABLE";
                ConsoleLog.WriteWarning(LogCategory, $"overnight-skipped reason={code} {capabilities.Describe()}", log);
                RecordAudit(session, "Skipped", code, capabilities.Describe(), correlation);
                return HibernateFlowOutcome.Unavailable;
            }

            var wakeAt = WakeAtFor(window.Date);
            var note = updateGate == UpdateGate.ClearOffline ? "updateCheck=failed-in-grace" : "updateCheck=none";
            ConsoleLog.WriteInformation(LogCategory, $"overnight-due wakeAt={wakeAt:O} {note}", log);
            return await ExecuteAsync(session, wakeAt, window.Date, note, correlation, log, isTest: false, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            HideQuietly();
            return HibernateFlowOutcome.Cancelled;
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(LogCategory, $"overnight hibernate failed error={ex.GetType().Name} message={ex.Message}", log, ex);
            HideQuietly();
            return HibernateFlowOutcome.Failed;
        }
        finally
        {
            Volatile.Write(ref _running, 0);
        }
    }

    public async Task<HibernateFlowOutcome> RunTestAsync(
        PosSessionState session,
        CancellationToken cancellationToken = default)
    {
        if (Interlocked.Exchange(ref _running, 1) == 1)
        {
            return HibernateFlowOutcome.Waiting;
        }

        var correlation = OperationAuditEvents.CreateCorrelation();
        var log = new ApplicationLogContext(TraceId: correlation.TraceId);
        try
        {
            var capabilities = power.GetCapabilities();
            ConsoleLog.WriteInformation(LogCategory, $"test-started {capabilities.Describe()}", log);
            if (!capabilities.HibernateAllowed || !capabilities.WakeTimersAllowed)
            {
                var errorCode = capabilities.HibernateAllowed ? TestErrorWakeTimersDisabled : TestErrorHibernateNotAllowed;
                RecordAudit(
                    session,
                    "Skipped",
                    capabilities.HibernateAllowed ? "WAKE_TIMERS_DISABLED" : "HIBERNATE_UNAVAILABLE",
                    capabilities.Describe() + ";test=true",
                    correlation);
                await ShowFailureAsync(errorCode, capabilities.Describe(), correlation, cancellationToken);
                return HibernateFlowOutcome.Unavailable;
            }

            // 测试是有人在机器前主动点的：被拦时显示原因，处理后可以重新检查。
            while (true)
            {
                var report = await safetyChecker.CheckAsync(cancellationToken);
                if (report.IsSafe)
                {
                    break;
                }

                LogIssues("test-blocked", report, log);
                var choice = await ui.ShowHibernateBlockedAsync(report, cancellationToken);
                if (choice != RestartBlockedChoice.Recheck)
                {
                    ui.Hide();
                    return HibernateFlowOutcome.Blocked;
                }
            }

            // 唤醒时间在上传与保存做完、真正要休眠前才算（见 ExecuteAsync），上传慢也不会吃掉测试的等待时间。
            return await ExecuteAsync(session, wakeAtUtc: null, nightDate: null, "test=true", correlation, log, isTest: true, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            HideQuietly();
            return HibernateFlowOutcome.Cancelled;
        }
        catch (Exception ex)
        {
            ConsoleLog.WriteError(LogCategory, $"hibernate test failed error={ex.GetType().Name} message={ex.Message}", log, ex);
            HideQuietly();
            return HibernateFlowOutcome.Failed;
        }
        finally
        {
            Volatile.Write(ref _running, 0);
        }
    }

    /// <summary>
    /// 倒计时 → 上传与保存 → 设唤醒定时器 → 休眠 → 醒来收尾。nightDate 为 null 表示设置页测试；
    /// wakeAtUtc 为 null 时按「现在 + 测试等待秒数」计算。
    /// </summary>
    private async Task<HibernateFlowOutcome> ExecuteAsync(
        PosSessionState session,
        DateTimeOffset? wakeAtUtc,
        DateOnly? nightDate,
        string note,
        (string CorrelationId, string TraceId) correlation,
        ApplicationLogContext log,
        bool isTest,
        CancellationToken cancellationToken)
    {
        var countdown = await RunCountdownAsync(requireNoCashier: !isTest, cancellationToken);
        if (countdown == CountdownEnd.Cancelled)
        {
            // 有人在店里点了「取消休眠」：今晚不再尝试。
            ui.Hide();
            if (nightDate is { } night)
            {
                await settingsStore.MarkNightHandledAsync(night, cancellationToken);
            }

            ConsoleLog.WriteInformation(LogCategory, "countdown-cancelled", log);
            RecordAudit(session, "Skipped", "COUNTDOWN_CANCELLED", note, correlation);
            return HibernateFlowOutcome.Cancelled;
        }

        if (countdown == CountdownEnd.BecameUnsafe)
        {
            // 倒计时里有人登录或开始操作：重新计空闲，下次再看。
            ui.Hide();
            _idleSinceUtc = null;
            ConsoleLog.WriteInformation(LogCategory, "countdown-interrupted", log);
            return HibernateFlowOutcome.Blocked;
        }

        ui.ShowHibernateWorking();

        // 先冲刷上传：最多等 UploadWaitSeconds，传不完也放行（队列都在 SQLite 里，醒来后自动续传）。
        var flush = await safetyChecker.FlushUploadsAsync(TimeSpan.FromSeconds(options.UploadWaitSeconds), cancellationToken);
        ConsoleLog.WriteInformation(
            LogCategory,
            $"flush-result remaining={flush.Remaining} timedOut={flush.TimedOut} elapsedMs={flush.Elapsed.TotalMilliseconds:0}",
            log);
        await CheckpointQuietlyAsync(log, cancellationToken);

        var wakeAt = wakeAtUtc ?? _clock.GetUtcNow().AddSeconds(NightlyHibernateOptions.TestWakeAfterSeconds);
        using var timer = power.TryArmWakeTimer(wakeAt, out var timerError);
        if (timer is null)
        {
            // 定时器设不上就不休眠：宁可整晚开着，也不能早上醒不来。
            ui.Hide();
            if (nightDate is { } night)
            {
                await settingsStore.MarkNightHandledAsync(night, cancellationToken);
            }

            ConsoleLog.WriteWarning(LogCategory, $"wake-timer-unavailable detail={timerError}", log);
            RecordAudit(session, "Skipped", "WAKE_TIMER_UNAVAILABLE", $"{note};detail={timerError}", correlation);
            if (isTest)
            {
                await ShowFailureAsync(TestErrorWakeTimerUnavailable, timerError, correlation, cancellationToken);
            }

            return HibernateFlowOutcome.Unavailable;
        }

        // 休眠前就记下「今晚已处理」：醒来后（或休眠中途 POS 被重开）都不会在同一晚再来一次。
        if (nightDate is { } handledNight)
        {
            await settingsStore.MarkNightHandledAsync(handledNight, cancellationToken);
        }

        var wakeLocal = TimeZoneInfo.ConvertTime(wakeAt, _clock.LocalTimeZone);
        RecordAudit(
            session,
            "Succeeded",
            "INITIATED",
            $"{note};wakeAt={wakeLocal:yyyy-MM-ddTHH:mmzzz};uploadRemaining={flush.Remaining}",
            correlation);
        ConsoleLog.WriteInformation(LogCategory, $"hibernating wakeAt={wakeAt:O} uploadRemaining={flush.Remaining}", log);

        var sleptAtUtc = _clock.GetUtcNow();
        var result = await power.HibernateAsync(cancellationToken);
        var resumedAtUtc = _clock.GetUtcNow();

        if (!result.Succeeded)
        {
            ui.Hide();
            ConsoleLog.WriteError(LogCategory, $"hibernate-failed code={result.ErrorCode} detail={result.Message}", log);
            RecordAudit(session, "Failed", "COMMAND_FAILED", $"{note};code={result.ErrorCode}", correlation);
            if (isTest)
            {
                await ShowFailureAsync(result.ErrorCode, result.Message, correlation, cancellationToken);
            }

            return HibernateFlowOutcome.Failed;
        }

        // 醒来：定时器到点 = 定时唤醒；没到点 = 有人按了电源键 / 键盘提前叫醒。
        var byTimer = timer.HasFired;
        BeginKeepAwake(resumedAtUtc);
        ui.Hide();
        _idleSinceUtc = null;
        ResetUpdateState();

        var sleptMinutes = Math.Max(0, (resumedAtUtc - sleptAtUtc).TotalMinutes);
        ConsoleLog.WriteInformation(
            LogCategory,
            $"resumed byTimer={byTimer} sleptMinutes={sleptMinutes:0}",
            log);
        RecordAudit(
            session,
            "Succeeded",
            byTimer ? "RESUMED_BY_TIMER" : "RESUMED_MANUALLY",
            $"{note};sleptMinutes={sleptMinutes.ToString("0", CultureInfo.InvariantCulture)}",
            correlation);
        return HibernateFlowOutcome.Resumed;
    }

    private async Task<CountdownEnd> RunCountdownAsync(bool requireNoCashier, CancellationToken cancellationToken)
    {
        var total = options.CountdownSeconds;
        var userAction = ui.ShowHibernateCountdown(total, cancellationToken);

        for (var remaining = total; remaining > 0; remaining--)
        {
            ui.SetCountdownRemaining(remaining);
            var tick = Task.Delay(TimeSpan.FromSeconds(1), _clock, cancellationToken);
            var finished = await Task.WhenAny(userAction, tick);
            if (finished == userAction)
            {
                if (await userAction == RestartCountdownAction.Cancel)
                {
                    return CountdownEnd.Cancelled;
                }

                // 「立即休眠」：跳过剩余等待，但仍要过最后一次检查。
                break;
            }

            if (remaining % RecheckEverySeconds == 0 && !await IsStillSafeAsync(requireNoCashier, cancellationToken))
            {
                return CountdownEnd.BecameUnsafe;
            }
        }

        ui.SetCountdownRemaining(0);
        return await IsStillSafeAsync(requireNoCashier, cancellationToken) ? CountdownEnd.Completed : CountdownEnd.BecameUnsafe;
    }

    // 倒计时里的复查：除了收银安全检查，凌晨流程还要求一直没人登录（设置页测试本来就有人登录，不看这一项）。
    private async Task<bool> IsStillSafeAsync(bool requireNoCashier, CancellationToken cancellationToken) =>
        (!requireNoCashier || cashierSessionContext.CurrentSession is null) &&
        (await safetyChecker.CheckAsync(cancellationToken)).IsSafe;

    private async Task<UpdateGate> CheckUpdateGateAsync(
        DateTimeOffset nowUtc,
        DateTimeOffset windowEndUtc,
        ApplicationLogContext log,
        CancellationToken cancellationToken)
    {
        var inOfflineGrace = nowUtc >= windowEndUtc - options.OfflineGrace;
        if (_nextUpdateCheckUtc is { } next && nowUtc < next)
        {
            // 上一次检查失败、而且已经到了窗口最后一段：不再等，照样休眠。
            return _lastUpdateCheckFailed && inOfflineGrace ? UpdateGate.ClearOffline : UpdateGate.Wait;
        }

        // 关键逻辑：必须当场检查一次，不能依赖夜间安装调度器的内存状态（它 30 分钟才试一轮）。
        var result = await appUpdateCoordinator.CheckForUpdatesInBackgroundAsync(cancellationToken);
        switch (result.Status)
        {
            case AppUpdateCoordinatorStatus.NoUpdate:
                _lastUpdateCheckFailed = false;
                _nextUpdateCheckUtc = null;
                return UpdateGate.Clear;
            case AppUpdateCoordinatorStatus.AlreadyRunning:
                // 其他检查 / 下载 / 安装正在进行：下一拍再看。
                return UpdateGate.Wait;
            case AppUpdateCoordinatorStatus.CheckFailed or AppUpdateCoordinatorStatus.PolicyFailed:
                _lastUpdateCheckFailed = true;
                _nextUpdateCheckUtc = nowUtc + options.UpdateRetryInterval;
                LogWaitOnce("UPDATE_CHECK_FAILED", $"update-check-failed status={result.Status} errorCode={result.ErrorCode ?? "<null>"}", log);
                return inOfflineGrace ? UpdateGate.ClearOffline : UpdateGate.Wait;
            default:
                // 有新版本（可选 / 强制 / 已拒绝过都一样）：交给夜间无人值守安装，装好后 POS 重开再判定。
                _lastUpdateCheckFailed = false;
                _nextUpdateCheckUtc = nowUtc + options.UpdateRetryInterval;
                LogWaitOnce("UPDATE_PENDING", $"update-pending status={result.Status}", log);
                return UpdateGate.Pending;
        }
    }

    /// <summary>
    /// 当晚的凌晨重启是否还没做：日结已排定重启，或开机时长达到阈值、重启窗口还没过、今晚还没处理过。
    /// 这里只读重启的状态，不改它；判定口径与 <see cref="PostDailyCloseRestartCoordinator"/> 的开机时长兜底一致。
    /// </summary>
    private async Task<bool> IsOvernightRestartPendingAsync(DateTimeOffset localNow, CancellationToken cancellationToken)
    {
        if (await restartSettingsStore.GetScheduledRestartAtAsync(cancellationToken) is not null)
        {
            return true;
        }

        if (!await restartSettingsStore.IsPromptEnabledAsync(cancellationToken))
        {
            return false;
        }

        var uptimeSeconds = resourceSampler.Capture().SystemUptimeSeconds;
        if (uptimeSeconds is null || TimeSpan.FromSeconds(uptimeSeconds.Value) < restartOptions.UptimeThreshold)
        {
            return false;
        }

        var restartWindowEnd = AtLocalTime(localNow.Date, new TimeOnly(restartOptions.OvernightRestartHour, 0)) + restartOptions.OvernightWindow;
        if (localNow >= restartWindowEnd)
        {
            return false;
        }

        var today = DateOnly.FromDateTime(localNow.DateTime);
        return await restartSettingsStore.GetLastOvernightHandledDateAsync(cancellationToken) != today;
    }

    /// <summary>现在所在的休眠窗口；不在窗口内返回 null。窗口不跨午夜（选项已校验）。</summary>
    private NightWindow? CurrentWindow(DateTimeOffset localNow)
    {
        var start = AtLocalTime(localNow.Date, new TimeOnly(options.WindowStartHour, 0));
        var end = start + options.Window;
        return localNow >= start && localNow < end
            ? new NightWindow(DateOnly.FromDateTime(localNow.Date), start, end)
            : null;
    }

    private DateTimeOffset WakeAtFor(DateOnly night) =>
        AtLocalTime(night.ToDateTime(TimeOnly.MinValue), options.WakeTime).ToUniversalTime();

    private DateTimeOffset AtLocalTime(DateTime date, TimeOnly time)
    {
        var timeZone = _clock.LocalTimeZone;
        var local = DateTime.SpecifyKind(date.Date + time.ToTimeSpan(), DateTimeKind.Unspecified);
        // 夏令时跳过的那一小时不存在：顺延一小时。
        if (timeZone.IsInvalidTime(local))
        {
            local = local.AddHours(1);
        }

        return new DateTimeOffset(local, timeZone.GetUtcOffset(local));
    }

    private void BeginKeepAwake(DateTimeOffset resumedAtUtc)
    {
        power.SetKeepAwake(true);
        _resumeInputMarker = power.CaptureInputMarker();
        _keepAwakeUntilUtc = resumedAtUtc + options.KeepAwakeMax;
    }

    /// <summary>醒来后有人操作过（Windows 已不再视为无人值守），或保持够久了：交还给电源计划。</summary>
    private void ReleaseKeepAwakeIfDue(DateTimeOffset nowUtc, ApplicationLogContext log)
    {
        if (_keepAwakeUntilUtc is not { } until)
        {
            return;
        }

        var userPresent = power.HasUserInputSince(_resumeInputMarker);
        if (!userPresent && nowUtc < until)
        {
            return;
        }

        power.SetKeepAwake(false);
        _keepAwakeUntilUtc = null;
        ConsoleLog.WriteInformation(LogCategory, $"keep-awake-released userInput={userPresent}", log);
    }

    private void LogCapabilitiesOnce(ApplicationLogContext log)
    {
        if (_capabilitiesLogged)
        {
            return;
        }

        _capabilitiesLogged = true;
        try
        {
            // 启动后自检一次写进客户端日志：开开关前就能在日志中心看出哪些机器不能休眠 / 不能定时唤醒。
            ConsoleLog.WriteInformation(LogCategory, $"capabilities {power.GetCapabilities().Describe()}", log);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.WriteWarning(LogCategory, $"capabilities probe failed error={ex.GetType().Name}", log);
        }
    }

    private HibernateFlowOutcome Wait(string reason, ApplicationLogContext log)
    {
        LogWaitOnce(reason, $"waiting reason={reason}", log);
        return HibernateFlowOutcome.Waiting;
    }

    private void LogWaitOnce(string reason, string message, ApplicationLogContext log)
    {
        if (_lastWaitReason == reason)
        {
            return;
        }

        _lastWaitReason = reason;
        ConsoleLog.WriteInformation(LogCategory, message, log);
    }

    private void ResetNightState()
    {
        _idleSinceUtc = null;
        _lastWaitReason = null;
        ResetUpdateState();
    }

    private void ResetUpdateState()
    {
        _nextUpdateCheckUtc = null;
        _lastUpdateCheckFailed = false;
    }

    private async Task CheckpointQuietlyAsync(ApplicationLogContext log, CancellationToken cancellationToken)
    {
        if (checkpointService is null)
        {
            return;
        }

        try
        {
            // 把 WAL 合并回主库再休眠；失败只记日志（SQLite 本身崩溃安全）。
            await checkpointService.CheckpointWalAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.WriteWarning(LogCategory, $"checkpoint failed error={ex.GetType().Name} message={ex.Message}", log);
        }
    }

    private async Task ShowFailureAsync(
        int errorCode,
        string? detail,
        (string CorrelationId, string TraceId) correlation,
        CancellationToken cancellationToken)
    {
        var reference = $"HB-{_clock.GetUtcNow():yyyyMMdd}-{correlation.CorrelationId[..4].ToUpperInvariant()}";
        await ui.ShowHibernateFailureAsync(new RestartFailureInfo(errorCode, detail, reference, TimeSpan.Zero), cancellationToken);
        ui.Hide();
    }

    private void RecordAudit(
        PosSessionState session,
        string outcome,
        string reasonCode,
        string safeMessage,
        (string CorrelationId, string TraceId) correlation)
    {
        try
        {
            OperationAuditEvents.RecordAction(
                auditLogger,
                OperationAuditTypes.SystemHibernate,
                outcome,
                session,
                reasonCode: reasonCode,
                safeMessage: safeMessage,
                correlationId: correlation.CorrelationId,
                traceId: correlation.TraceId);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 审计写入失败不能阻断流程。
            ConsoleLog.WriteWarning(LogCategory, $"audit record failed error={ex.GetType().Name} message={ex.Message}");
        }
    }

    private static void LogIssues(string stage, RestartSafetyReport report, ApplicationLogContext log)
    {
        var issues = string.Join(',', report.Issues.Select(issue => $"{issue.Code}:{issue.Count}"));
        ConsoleLog.WriteInformation(LogCategory, $"{stage} issues={issues}", log);
    }

    private static string Describe(RestartSafetyReport report) =>
        "issues=" + string.Join('|', report.HardIssues.Select(issue => issue.Code));

    private void HideQuietly()
    {
        try
        {
            ui.Hide();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.WriteWarning(LogCategory, $"hide ui failed error={ex.GetType().Name}");
        }
    }
}
