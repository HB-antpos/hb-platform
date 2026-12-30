using BlazorApp.Shared.DTOs;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Cashiers;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Time.Testing;

namespace Hbpos.Client.Tests;

/// <summary>
/// 凌晨自动休眠协调器：窗口 / 开关 / 登录 / 空闲 / 凌晨重启 / 安全检查 / 更新检查各道闸门，
/// 本机能力不足时放弃、倒计时取消与中途有人登录、休眠成功醒来（定时 / 手动）与保持常亮的释放、休眠失败，
/// 以及设置页「休眠测试」。全部用虚拟时间（本地时区固定为 UTC）与假电源服务驱动，不会真的让机器休眠。
/// </summary>
public sealed class NightlyHibernateCoordinatorTests
{
    // 默认「现在」是 2026-12-06 02:30（本地 = UTC），落在 02:00–05:00 的休眠窗口里。
    private static readonly DateTimeOffset InWindow = new(2026, 12, 6, 2, 30, 0, TimeSpan.Zero);
    private static readonly DateOnly Night = new(2026, 12, 6);
    private static readonly DateTimeOffset ExpectedWake = new(2026, 12, 6, 7, 30, 0, TimeSpan.Zero);

    // ---------- 闸门：不到时候 ----------

    [Fact]
    public async Task Outside_window_is_not_due_and_touches_nothing()
    {
        var harness = await Harness.CreateAsync(new DateTimeOffset(2026, 12, 6, 1, 59, 0, TimeSpan.Zero));

        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
        Assert.Equal(0, harness.Checker.CheckCalls);
        Assert.Equal(0, harness.Updates.Calls);
    }

    [Fact]
    public async Task Window_end_is_exclusive()
    {
        var harness = await Harness.CreateAsync(new DateTimeOffset(2026, 12, 6, 5, 0, 0, TimeSpan.Zero));

        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
    }

    [Fact]
    public async Task Switch_off_by_default_is_not_due()
    {
        var harness = await Harness.CreateAsync(enabled: false);

        Assert.False(await harness.HibernateStore.IsEnabledAsync());
        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
        Assert.Equal(0, harness.Checker.CheckCalls);
    }

    [Fact]
    public async Task Cashier_signed_in_waits_without_any_check()
    {
        var harness = await Harness.CreateAsync();
        harness.SignIn();

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(0, harness.Checker.CheckCalls);
        Assert.Equal(0, harness.Updates.Calls);
    }

    [Fact]
    public async Task Idle_time_restarts_after_cashier_signs_out()
    {
        var harness = await Harness.CreateAsync();

        // 先空闲 4 分钟，期间有人登录又登出：空闲重新计时，再过 4 分钟仍不够 5 分钟。
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        harness.Advance(TimeSpan.FromMinutes(4));
        harness.SignIn();
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        harness.SignOut();
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        harness.Advance(TimeSpan.FromMinutes(4));
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());

        Assert.Equal(0, harness.Checker.CheckCalls);
    }

    [Fact]
    public async Task Prompt_overlay_busy_waits()
    {
        var harness = await Harness.CreateAsync();
        harness.Ui.IsBusy = true;

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(0, harness.Checker.CheckCalls);
    }

    [Fact]
    public async Task Waits_for_scheduled_overnight_restart_first()
    {
        var harness = await Harness.CreateAsync();
        await harness.RestartStore.SetScheduledRestartAtAsync(new DateTimeOffset(2026, 12, 6, 3, 0, 0, TimeSpan.Zero));
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(0, harness.Checker.CheckCalls);
    }

    [Fact]
    public async Task Waits_for_uptime_based_restart_until_its_window_ends()
    {
        // 开机 9 天、重启开关开、今晚还没处理：03:00–05:00 的重启窗口结束前先等重启。
        var harness = await Harness.CreateAsync();
        harness.UptimeSeconds = (long)TimeSpan.FromDays(9).TotalSeconds;
        await harness.RestartStore.SetPromptEnabledAsync(true);
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());

        // 今晚的重启已经处理过（例如被拦下作废）：不再等。
        await harness.RestartStore.MarkOvernightHandledAsync(Night);
        // 等重启期间不计空闲：重启的事了结后重新计 5 分钟。
        await harness.PassIdleAsync();
        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());
    }

    // ---------- 安全检查与更新检查 ----------

    [Fact]
    public async Task Unsafe_is_blocked_and_audited_once_per_reason()
    {
        var harness = await Harness.CreateAsync();
        var report = Report(Hard(RestartSafetyIssueCode.CartNotEmpty, 2));
        harness.Checker.Report = report;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Blocked, await harness.RunAsync());
        Assert.Equal(HibernateFlowOutcome.Blocked, await harness.RunAsync());

        var audit = Assert.Single(harness.Audit.Events);
        Assert.Equal(OperationAuditTypes.SystemHibernate, audit.OperationType);
        Assert.Equal("Skipped", audit.Outcome);
        Assert.Equal(report.HardIssues[0].ReasonCode, audit.ReasonCode);
        Assert.Equal(0, harness.Updates.Calls);
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    [Theory]
    [InlineData(AppUpdateCoordinatorStatus.OptionalReady)]
    [InlineData(AppUpdateCoordinatorStatus.OptionalDeclined)]
    [InlineData(AppUpdateCoordinatorStatus.ForceReady)]
    [InlineData(AppUpdateCoordinatorStatus.DownloadFailed)]
    public async Task Pending_update_defers_hibernate_and_rechecks_after_retry_interval(AppUpdateCoordinatorStatus status)
    {
        var harness = await Harness.CreateAsync();
        harness.Updates.Statuses.Enqueue(status);
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.UpdatePending, await harness.RunAsync());
        Assert.Equal(1, harness.Updates.Calls);
        Assert.Equal(0, harness.Power.HibernateCalls);

        // 30 分钟内不重复检查。
        harness.Advance(TimeSpan.FromMinutes(10));
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(1, harness.Updates.Calls);

        // 到点再查一次：已经没有更新（例如夜间已装好）就照常休眠。
        harness.Advance(TimeSpan.FromMinutes(21));
        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());
        Assert.Equal(2, harness.Updates.Calls);
    }

    [Fact]
    public async Task Update_check_in_progress_waits()
    {
        var harness = await Harness.CreateAsync();
        harness.Updates.Statuses.Enqueue(AppUpdateCoordinatorStatus.AlreadyRunning);
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Failed_update_check_waits_before_offline_grace()
    {
        var harness = await Harness.CreateAsync();
        harness.Updates.Default = AppUpdateCoordinatorStatus.CheckFailed;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Failed_update_check_hibernates_in_offline_grace()
    {
        // 04:35：窗口最后 30 分钟里，一直连不上更新中心也照样休眠（断网本来也装不了更新）。
        var harness = await Harness.CreateAsync(new DateTimeOffset(2026, 12, 6, 4, 35, 0, TimeSpan.Zero));
        harness.Updates.Default = AppUpdateCoordinatorStatus.CheckFailed;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());
        var initiated = harness.Audit.Events.Single(e => e.ReasonCode == "INITIATED");
        Assert.Contains("updateCheck=failed-in-grace", initiated.SafeMessage);
    }

    [Fact]
    public async Task Failed_check_earlier_then_grace_reached_hibernates_without_rechecking()
    {
        var harness = await Harness.CreateAsync(new DateTimeOffset(2026, 12, 6, 4, 20, 0, TimeSpan.Zero));
        harness.Updates.Default = AppUpdateCoordinatorStatus.CheckFailed;
        await harness.PassIdleAsync();
        Assert.Equal(HibernateFlowOutcome.Waiting, await harness.RunAsync());
        var calls = harness.Updates.Calls;

        // 04:31 进入宽限段，但离下次重试还早：不再等重试，直接休眠。
        harness.Advance(TimeSpan.FromMinutes(6));
        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());
        Assert.Equal(calls, harness.Updates.Calls);
    }

    // ---------- 本机能力不足 ----------

    [Theory]
    [InlineData(false, 1, "HIBERNATE_UNAVAILABLE")]
    [InlineData(true, 2, "WAKE_TIMERS_DISABLED")]
    [InlineData(true, null, "WAKE_TIMERS_DISABLED")]
    public async Task Missing_capability_skips_tonight(bool hibernateAllowed, int? wakeTimers, string reason)
    {
        var harness = await Harness.CreateAsync();
        harness.Power.Capabilities = new HibernateCapabilities(hibernateAllowed, wakeTimers);
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Unavailable, await harness.RunAsync());
        Assert.Equal(Night, await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.Equal(reason, Assert.Single(harness.Audit.Events).ReasonCode);
        Assert.Equal(0, harness.Ui.CountdownShown);

        // 今晚已处理：不再反复尝试与审计。
        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
        Assert.Single(harness.Audit.Events);
    }

    [Fact]
    public async Task Wake_timer_unavailable_does_not_hibernate()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.TimerAvailable = false;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Unavailable, await harness.RunWithClockAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
        Assert.Equal(Night, await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.Equal("WAKE_TIMER_UNAVAILABLE", Assert.Single(harness.Audit.Events).ReasonCode);
        Assert.Empty(harness.Ui.Failures); // 凌晨无人值守：不弹失败框
    }

    // ---------- 倒计时 ----------

    [Fact]
    public async Task Countdown_cancel_skips_tonight()
    {
        var harness = await Harness.CreateAsync();
        harness.Ui.CountdownAction = RestartCountdownAction.Cancel;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Cancelled, await harness.RunWithClockAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
        Assert.Equal(Night, await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.Equal("COUNTDOWN_CANCELLED", Assert.Single(harness.Audit.Events).ReasonCode);
        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
    }

    [Fact]
    public async Task Cashier_signing_in_during_countdown_interrupts_without_marking_night()
    {
        var harness = await Harness.CreateAsync();
        harness.Ui.OnCountdownShown = harness.SignIn;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Blocked, await harness.RunWithClockAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
        Assert.Null(await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.True(harness.Ui.Hidden > 0);
    }

    [Fact]
    public async Task Becoming_unsafe_during_countdown_interrupts()
    {
        var harness = await Harness.CreateAsync();
        // 第 1 次是倒计时前的检查（安全），倒计时里的复查发现购物车有商品。
        harness.Checker.Sequence.Enqueue(RestartSafetyReport.Safe);
        harness.Checker.Sequence.Enqueue(Report(Hard(RestartSafetyIssueCode.CartNotEmpty, 1)));
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Blocked, await harness.RunWithClockAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    // ---------- 休眠与醒来 ----------

    [Fact]
    public async Task Hibernates_with_morning_wake_timer_and_resumes_by_timer()
    {
        var harness = await Harness.CreateAsync();
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());

        Assert.Equal(1, harness.Power.HibernateCalls);
        Assert.Equal(ExpectedWake, harness.Power.ArmedWakeAt);
        Assert.True(harness.Power.TimerDisposed); // 醒来后释放定时器
        Assert.Equal(TimeSpan.FromSeconds(NightlyHibernateOptions.DefaultUploadWaitSeconds), harness.Checker.LastFlushWait);
        Assert.Equal(1, harness.Checkpoint.Calls);
        Assert.Equal(Night, await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.Equal([true], harness.Power.KeepAwakeCalls);

        Assert.Collection(
            harness.Audit.Events,
            initiated =>
            {
                Assert.Equal("Succeeded", initiated.Outcome);
                Assert.Equal("INITIATED", initiated.ReasonCode);
                Assert.Contains("wakeAt=2026-12-06T07:30+00:00", initiated.SafeMessage);
                Assert.Contains("updateCheck=none", initiated.SafeMessage);
            },
            resumed =>
            {
                Assert.Equal("Succeeded", resumed.Outcome);
                Assert.Equal("RESUMED_BY_TIMER", resumed.ReasonCode);
                Assert.Contains("sleptMinutes=300", resumed.SafeMessage);
            });
    }

    [Fact]
    public async Task Same_night_is_not_hibernated_twice()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.SleepFor = TimeSpan.FromMinutes(20); // 有人提前按电源键叫醒，仍在窗口内
        await harness.PassIdleAsync();
        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());

        harness.Advance(TimeSpan.FromMinutes(10));
        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
        Assert.Equal(1, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Manual_wake_is_recorded_as_resumed_manually()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.TimerFires = false;
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunWithClockAsync());
        Assert.Equal("RESUMED_MANUALLY", harness.Audit.Events[^1].ReasonCode);
    }

    [Fact]
    public async Task Keep_awake_is_released_once_someone_uses_the_pos()
    {
        var harness = await Harness.CreateAsync();
        await harness.PassIdleAsync();
        await harness.RunWithClockAsync();

        // 醒来后还没人碰过：保持常亮。
        Assert.Equal(HibernateFlowOutcome.NotDue, await harness.RunAsync());
        Assert.Equal([true], harness.Power.KeepAwakeCalls);

        harness.Power.UserInput = true;
        await harness.RunAsync();
        Assert.Equal([true, false], harness.Power.KeepAwakeCalls);

        // 只释放一次。
        await harness.RunAsync();
        Assert.Equal([true, false], harness.Power.KeepAwakeCalls);
    }

    [Fact]
    public async Task Keep_awake_is_released_after_max_duration_without_input()
    {
        var harness = await Harness.CreateAsync();
        await harness.PassIdleAsync();
        await harness.RunWithClockAsync();

        harness.Advance(TimeSpan.FromMinutes(NightlyHibernateOptions.DefaultKeepAwakeMaxMinutes - 1));
        await harness.RunAsync();
        Assert.Equal([true], harness.Power.KeepAwakeCalls);

        harness.Advance(TimeSpan.FromMinutes(2));
        await harness.RunAsync();
        Assert.Equal([true, false], harness.Power.KeepAwakeCalls);
    }

    [Fact]
    public async Task Hibernate_failure_is_audited_and_does_not_keep_awake()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.HibernateResult = new SystemHibernateResult(false, 5, "access denied");
        await harness.PassIdleAsync();

        Assert.Equal(HibernateFlowOutcome.Failed, await harness.RunWithClockAsync());
        var failed = harness.Audit.Events[^1];
        Assert.Equal("Failed", failed.Outcome);
        Assert.Equal("COMMAND_FAILED", failed.ReasonCode);
        Assert.Empty(harness.Power.KeepAwakeCalls);
        Assert.Empty(harness.Ui.Failures); // 凌晨无人值守：不弹失败框
        Assert.True(harness.Power.TimerDisposed);
    }

    // ---------- 设置页测试 ----------

    [Fact]
    public async Task Test_ignores_window_switch_and_login_and_wakes_after_flush()
    {
        // 下午 14:00、开关关着、收银员登录中：测试照样能跑。
        var harness = await Harness.CreateAsync(new DateTimeOffset(2026, 12, 6, 14, 0, 0, TimeSpan.Zero), enabled: false);
        harness.SignIn();
        harness.Checker.FlushDelay = TimeSpan.FromSeconds(20);

        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunTestWithClockAsync());

        // 唤醒时间从上传做完、真正设定时器那一刻起算，不被上传耗时吃掉。
        Assert.Equal(harness.Power.ArmedAtUtc + TimeSpan.FromSeconds(NightlyHibernateOptions.TestWakeAfterSeconds), harness.Power.ArmedWakeAt);
        Assert.Equal(0, harness.Updates.Calls);
        Assert.Null(await harness.HibernateStore.GetLastHandledNightAsync());
        Assert.All(harness.Audit.Events, e => Assert.Contains("test=true", e.SafeMessage));
    }

    [Theory]
    [InlineData(false, 1, -2)]
    [InlineData(true, 2, -3)]
    public async Task Test_shows_failure_when_capability_missing(bool hibernateAllowed, int? wakeTimers, int errorCode)
    {
        var harness = await Harness.CreateAsync();
        harness.Power.Capabilities = new HibernateCapabilities(hibernateAllowed, wakeTimers);

        Assert.Equal(HibernateFlowOutcome.Unavailable, await harness.RunTestWithClockAsync());
        Assert.Equal(errorCode, Assert.Single(harness.Ui.Failures).ExitCode);
        Assert.Equal(0, harness.Ui.CountdownShown);
    }

    [Fact]
    public async Task Test_shows_failure_when_wake_timer_cannot_be_armed()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.TimerAvailable = false;

        Assert.Equal(HibernateFlowOutcome.Unavailable, await harness.RunTestWithClockAsync());
        Assert.Equal(-4, Assert.Single(harness.Ui.Failures).ExitCode);
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Test_blocked_shows_reasons_and_can_recheck()
    {
        var harness = await Harness.CreateAsync();
        harness.Checker.Sequence.Enqueue(Report(Hard(RestartSafetyIssueCode.CartNotEmpty, 1)));
        harness.Ui.BlockedChoices.Enqueue(RestartBlockedChoice.Recheck);

        Assert.Equal(HibernateFlowOutcome.Resumed, await harness.RunTestWithClockAsync());
        Assert.Equal(1, harness.Ui.BlockedShown);
        Assert.Equal(1, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Test_blocked_and_dismissed_does_not_hibernate()
    {
        var harness = await Harness.CreateAsync();
        harness.Checker.Report = Report(Hard(RestartSafetyIssueCode.CartNotEmpty, 1));

        Assert.Equal(HibernateFlowOutcome.Blocked, await harness.RunTestWithClockAsync());
        Assert.Equal(0, harness.Power.HibernateCalls);
    }

    [Fact]
    public async Task Test_hibernate_failure_shows_windows_error_code()
    {
        var harness = await Harness.CreateAsync();
        harness.Power.HibernateResult = new SystemHibernateResult(false, 1314, "privilege not held");

        Assert.Equal(HibernateFlowOutcome.Failed, await harness.RunTestWithClockAsync());
        var failure = Assert.Single(harness.Ui.Failures);
        Assert.Equal(1314, failure.ExitCode);
        Assert.StartsWith("HB-20261206-", failure.ReferenceCode);
    }

    // ---------- 参数 ----------

    [Fact]
    public void Options_read_valid_configuration()
    {
        var options = NightlyHibernateOptions.FromConfiguration(Config(new()
        {
            ["Maintenance:Hibernate:WindowStartHour"] = "1",
            ["Maintenance:Hibernate:WindowMinutes"] = "240",
            ["Maintenance:Hibernate:WakeTime"] = "06:45",
            ["Maintenance:Hibernate:IdleMinutes"] = "10"
        }));

        Assert.Equal(1, options.WindowStartHour);
        Assert.Equal(240, options.WindowMinutes);
        Assert.Equal(new TimeOnly(6, 45), options.WakeTime);
        Assert.Equal(10, options.IdleMinutes);
    }

    [Theory]
    [InlineData("4", "180", "07:30")] // 窗口 04:00–07:00，唤醒 07:30：合法
    [InlineData("2", "180", "04:00")] // 唤醒早于窗口结束
    [InlineData("2", "180", "13:00")] // 唤醒晚于中午
    [InlineData("6", "360", "07:30")] // 窗口结束 12:00 晚于唤醒
    public void Options_reject_inconsistent_times_as_a_whole(string startHour, string windowMinutes, string wakeTime)
    {
        var options = NightlyHibernateOptions.FromConfiguration(Config(new()
        {
            ["Maintenance:Hibernate:WindowStartHour"] = startHour,
            ["Maintenance:Hibernate:WindowMinutes"] = windowMinutes,
            ["Maintenance:Hibernate:WakeTime"] = wakeTime,
            ["Maintenance:Hibernate:IdleMinutes"] = "8"
        }));

        var valid = startHour == "4";
        Assert.Equal(valid ? 4 : NightlyHibernateOptions.DefaultWindowStartHour, options.WindowStartHour);
        Assert.Equal(valid ? 180 : NightlyHibernateOptions.DefaultWindowMinutes, options.WindowMinutes);
        Assert.Equal(valid ? new TimeOnly(7, 30) : NightlyHibernateOptions.DefaultWakeTime, options.WakeTime);
        Assert.Equal(8, options.IdleMinutes); // 与时间无关的参数保留配置值
    }

    [Fact]
    public void Options_fall_back_for_out_of_range_values()
    {
        var options = NightlyHibernateOptions.FromConfiguration(Config(new()
        {
            ["Maintenance:Hibernate:WindowStartHour"] = "9",
            ["Maintenance:Hibernate:CountdownSeconds"] = "1",
            ["Maintenance:Hibernate:WakeTime"] = "7:30am"
        }));

        Assert.Equal(NightlyHibernateOptions.Default, options);
    }

    private static IConfiguration Config(Dictionary<string, string?> values) =>
        new ConfigurationBuilder().AddInMemoryCollection(values).Build();

    private static RestartSafetyIssue Hard(RestartSafetyIssueCode code, int count = 0) =>
        new(code, RestartSafetySeverity.Hard, count);

    private static RestartSafetyReport Report(params RestartSafetyIssue[] issues) => new(issues);

    private sealed class Harness
    {
        private readonly FakeTimeProvider _time;
        private readonly CashierSessionContext _cashier = new();
        private NightlyHibernateCoordinator? _coordinator;

        private Harness(DateTimeOffset now)
        {
            _time = new FakeTimeProvider(now);
            // 本地时区固定为 UTC：休眠窗口与唤醒时间与机器所在时区无关。
            _time.SetLocalTimeZone(TimeZoneInfo.Utc);
            HibernateStore = new SystemHibernateSettingsStore(Settings);
            RestartStore = new SystemRestartSettingsStore(Settings);
            Power = new FakePower(_time);
            Checker = new FakeChecker(_time);
        }

        public static async Task<Harness> CreateAsync(DateTimeOffset? now = null, bool enabled = true)
        {
            var harness = new Harness(now ?? InWindow);
            if (enabled)
            {
                await harness.HibernateStore.SetEnabledAsync(true);
            }

            // 凌晨重启默认关掉，避免干扰休眠的判定；需要时由用例自己打开。
            await harness.RestartStore.SetPromptEnabledAsync(false);
            return harness;
        }

        /// <summary>开机时长；默认 1 天，低于凌晨重启的阈值。</summary>
        public long? UptimeSeconds { get; set; } = (long)TimeSpan.FromDays(1).TotalSeconds;

        public InMemorySettings Settings { get; } = new();

        public SystemHibernateSettingsStore HibernateStore { get; }

        public SystemRestartSettingsStore RestartStore { get; }

        public FakeChecker Checker { get; }

        public FakeUpdates Updates { get; } = new();

        public FakePower Power { get; }

        public FakeUi Ui { get; } = new();

        public FakeCheckpoint Checkpoint { get; } = new();

        public FakeAudit Audit { get; } = new();

        public void Advance(TimeSpan delta) => _time.Advance(delta);

        public void SignIn() => _cashier.SetCurrent(new CashierSessionDto(
            "C001", "U-1", "Alice", "S001", "POS-01", [], [], ["S001"], false, false, false));

        public void SignOut() => _cashier.Clear();

        public Task<HibernateFlowOutcome> RunAsync() => Coordinator.RunIfDueAsync(Session());

        /// <summary>第一次调用开始计空闲，推进到满足空闲门槛。</summary>
        public async Task PassIdleAsync()
        {
            Assert.Equal(HibernateFlowOutcome.Waiting, await RunAsync());
            Advance(TimeSpan.FromMinutes(NightlyHibernateOptions.DefaultIdleMinutes));
        }

        public async Task<HibernateFlowOutcome> RunWithClockAsync()
        {
            var task = Coordinator.RunIfDueAsync(Session());
            await SystemRestartFoundationTests.AdvanceUntilCompletedAsync(task, _time);
            return await task;
        }

        public async Task<HibernateFlowOutcome> RunTestWithClockAsync()
        {
            var task = Coordinator.RunTestAsync(Session());
            await SystemRestartFoundationTests.AdvanceUntilCompletedAsync(task, _time);
            return await task;
        }

        // 同一个实例贯穿整个测试：生产里协调器是单例（空闲计时、「同一原因只审计一次」都依赖它）。
        // 倒计时缩短到 10 秒，加快虚拟时间推进；其余参数用默认值。
        private NightlyHibernateCoordinator Coordinator => _coordinator ??= new(
            HibernateStore,
            _cashier,
            Checker,
            Updates,
            Power,
            Ui,
            NightlyHibernateOptions.Default with { CountdownSeconds = 10 },
            RestartStore,
            SystemRestartOptions.Default,
            new FakeSampler(() => UptimeSeconds),
            Checkpoint,
            Audit,
            _time);

        private static PosSessionState Session() =>
            new("HB POS", "S001", "Main Store", "POS-01", string.Empty, string.Empty, true, 0);
    }

    private sealed class FakeSampler(Func<long?> uptimeSeconds) : IRuntimeResourceSampler
    {
        public RuntimeResourceSnapshot Capture() => new(uptimeSeconds(), null, null);
    }

    private sealed class FakeChecker(FakeTimeProvider time) : IRestartSafetyChecker
    {
        public RestartSafetyReport Report { get; set; } = RestartSafetyReport.Safe;

        /// <summary>按顺序逐次返回；用完后回落到 <see cref="Report"/>。</summary>
        public Queue<RestartSafetyReport> Sequence { get; } = new();

        public int CheckCalls { get; private set; }

        public TimeSpan LastFlushWait { get; private set; }

        /// <summary>模拟上传耗时：冲刷时把虚拟时钟往前推这么久。</summary>
        public TimeSpan FlushDelay { get; set; }

        public Task<RestartSafetyReport> CheckAsync(CancellationToken cancellationToken = default)
        {
            CheckCalls++;
            return Task.FromResult(Sequence.Count > 0 ? Sequence.Dequeue() : Report);
        }

        public Task<RestartUploadFlushResult> FlushUploadsAsync(TimeSpan maxWait, CancellationToken cancellationToken = default)
        {
            LastFlushWait = maxWait;
            time.Advance(FlushDelay);
            return Task.FromResult(new RestartUploadFlushResult(0, false, FlushDelay));
        }
    }

    private sealed class FakeUpdates : IAppUpdateCoordinator
    {
        /// <summary>按顺序逐次返回；用完后回落到 <see cref="Default"/>。</summary>
        public Queue<AppUpdateCoordinatorStatus> Statuses { get; } = new();

        public AppUpdateCoordinatorStatus Default { get; set; } = AppUpdateCoordinatorStatus.NoUpdate;

        public int Calls { get; private set; }

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesInBackgroundAsync(CancellationToken cancellationToken = default)
        {
            Calls++;
            var status = Statuses.Count > 0 ? Statuses.Dequeue() : Default;
            return Task.FromResult(AppUpdateCoordinatorResult.FromStatus(status));
        }

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesAsync(bool manual, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesAtStartupAsync(CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<AppUpdateCoordinatorResult> InstallUpdateUnattendedAsync(
            bool agentAvailable,
            bool directInstallAvailable,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakePower(FakeTimeProvider time) : IPowerManagementService
    {
        public HibernateCapabilities Capabilities { get; set; } = new(true, 1);

        public bool TimerAvailable { get; set; } = true;

        /// <summary>醒来时定时器是否已到点（false = 有人提前按电源键叫醒）。</summary>
        public bool TimerFires { get; set; } = true;

        /// <summary>「睡」多久：休眠调用里把虚拟时钟往前推这么久。</summary>
        public TimeSpan SleepFor { get; set; } = TimeSpan.FromHours(5);

        public SystemHibernateResult HibernateResult { get; set; } = new(true, 0);

        public bool UserInput { get; set; }

        public int HibernateCalls { get; private set; }

        public DateTimeOffset? ArmedWakeAt { get; private set; }

        public DateTimeOffset? ArmedAtUtc { get; private set; }

        public bool TimerDisposed { get; private set; }

        public List<bool> KeepAwakeCalls { get; } = [];

        public HibernateCapabilities GetCapabilities() => Capabilities;

        public IWakeTimer? TryArmWakeTimer(DateTimeOffset wakeAtUtc, out string? error)
        {
            if (!TimerAvailable)
            {
                error = "SetWaitableTimer:50";
                return null;
            }

            error = null;
            ArmedWakeAt = wakeAtUtc;
            ArmedAtUtc = time.GetUtcNow();
            return new FakeTimer(this, wakeAtUtc);
        }

        public Task<SystemHibernateResult> HibernateAsync(CancellationToken cancellationToken = default)
        {
            HibernateCalls++;
            if (HibernateResult.Succeeded)
            {
                time.Advance(SleepFor);
            }

            return Task.FromResult(HibernateResult);
        }

        public void SetKeepAwake(bool enabled) => KeepAwakeCalls.Add(enabled);

        public int CaptureInputMarker() => 42;

        public bool HasUserInputSince(int marker) => UserInput;

        private sealed class FakeTimer(FakePower owner, DateTimeOffset wakeAtUtc) : IWakeTimer
        {
            public DateTimeOffset WakeAtUtc { get; } = wakeAtUtc;

            public bool HasFired => owner.TimerFires;

            public void Dispose() => owner.TimerDisposed = true;
        }
    }

    private sealed class FakeCheckpoint : ILocalSqliteCheckpointService
    {
        public int Calls { get; private set; }

        public Task CheckpointWalAsync(CancellationToken cancellationToken = default)
        {
            Calls++;
            return Task.CompletedTask;
        }
    }

    private sealed class FakeAudit : IOperationAuditLogger
    {
        public List<OperationAuditEventDto> Events { get; } = [];

        public void Record(OperationAuditEventDto auditEvent) => Events.Add(auditEvent);
    }

    private sealed class FakeUi : IHibernatePromptUi
    {
        public bool IsBusy { get; set; }

        public Queue<RestartBlockedChoice> BlockedChoices { get; } = new();

        /// <summary>倒计时界面的用户动作：null 表示不点任何按钮、让倒计时自然走完。</summary>
        public RestartCountdownAction? CountdownAction { get; set; }

        /// <summary>倒计时界面出现时触发（模拟此时有人走过来登录）。</summary>
        public Action? OnCountdownShown { get; set; }

        public int BlockedShown { get; private set; }

        public int CountdownShown { get; private set; }

        public int WorkingShown { get; private set; }

        public int Hidden { get; private set; }

        public List<RestartFailureInfo> Failures { get; } = [];

        public Task<RestartBlockedChoice> ShowHibernateBlockedAsync(RestartSafetyReport report, CancellationToken cancellationToken)
        {
            BlockedShown++;
            return Task.FromResult(BlockedChoices.Count > 0 ? BlockedChoices.Dequeue() : RestartBlockedChoice.Dismiss);
        }

        public Task<RestartCountdownAction> ShowHibernateCountdown(int totalSeconds, CancellationToken cancellationToken)
        {
            CountdownShown++;
            OnCountdownShown?.Invoke();
            return CountdownAction is { } action
                ? Task.FromResult(action)
                : new TaskCompletionSource<RestartCountdownAction>().Task;
        }

        public void SetCountdownRemaining(int remainingSeconds)
        {
        }

        public void ShowHibernateWorking() => WorkingShown++;

        public Task ShowHibernateFailureAsync(RestartFailureInfo info, CancellationToken cancellationToken)
        {
            Failures.Add(info);
            return Task.CompletedTask;
        }

        public void Hide() => Hidden++;
    }

    private sealed class InMemorySettings : ILocalAppSettingsRepository
    {
        private readonly Dictionary<string, string> _values = [];

        public Task<string?> GetValueAsync(string key, CancellationToken cancellationToken = default) =>
            Task.FromResult(_values.TryGetValue(key, out var value) ? value : null);

        public Task SetValueAsync(string key, string value, CancellationToken cancellationToken = default)
        {
            _values[key] = value;
            return Task.CompletedTask;
        }

        public Task SetValuesAsync(IReadOnlyDictionary<string, string> values, CancellationToken cancellationToken = default)
        {
            foreach (var pair in values)
            {
                _values[pair.Key] = pair.Value;
            }

            return Task.CompletedTask;
        }

        public Task DeleteValueAsync(string key, CancellationToken cancellationToken = default)
        {
            _values.Remove(key);
            return Task.CompletedTask;
        }
    }
}
