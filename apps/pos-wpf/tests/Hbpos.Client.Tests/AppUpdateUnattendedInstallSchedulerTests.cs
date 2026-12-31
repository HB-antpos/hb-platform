using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Cashiers;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Time.Testing;

namespace Hbpos.Client.Tests;

public sealed class AppUpdateUnattendedInstallSchedulerTests
{
    private static readonly TimeSpan TestTimeout = TimeSpan.FromSeconds(10);

    [Theory]
    [InlineData(null, false, true, "18:00", "08:00", "20:00")]
    [InlineData("", false, true, "18:00", "08:00", "20:00")]
    [InlineData(null, true, false, "18:00", "08:00", "20:00")]
    [InlineData("off", false, false, "18:00", "08:00", "20:00")]
    [InlineData("02:30-05:00", true, true, "02:30", "05:00", null)]
    [InlineData("23:00-05:00", false, true, "23:00", "05:00", null)]
    [InlineData("1-7", false, true, "18:00", "08:00", "20:00")]
    [InlineData("03:00-03:00", true, false, "18:00", "08:00", "20:00")]
    public void Options_read_window_from_configuration_and_default_off_in_debug(
        string? configured,
        bool isDebugBuild,
        bool expectedEnabled,
        string expectedStart,
        string expectedEnd,
        string? expectedThursdayStart)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [AppUpdateUnattendedInstallOptions.WindowConfigurationKey] = configured
            })
            .Build();

        var options = AppUpdateUnattendedInstallOptions.FromConfiguration(configuration, isDebugBuild);

        Assert.Equal(expectedEnabled, options.IsEnabled);
        Assert.Equal(TimeOnly.Parse(expectedStart), options.WindowStart);
        Assert.Equal(TimeOnly.Parse(expectedEnd), options.WindowEnd);
        Assert.Equal(expectedThursdayStart is null ? null : TimeOnly.Parse(expectedThursdayStart), options.ThursdayWindowStart);
    }

    [Theory]
    // 中文注释：2026-09-30 是周三、10-01 周四、10-02 周五、10-05 周一。
    [InlineData("2026-09-30 17:59", false)]
    [InlineData("2026-09-30 18:00", true)]
    [InlineData("2026-10-01 07:59", true)]
    [InlineData("2026-10-01 08:00", false)]
    [InlineData("2026-10-01 18:00", false)]
    [InlineData("2026-10-01 19:59", false)]
    [InlineData("2026-10-01 20:00", true)]
    [InlineData("2026-10-02 07:59", true)]
    [InlineData("2026-10-02 08:00", false)]
    [InlineData("2026-10-02 18:00", true)]
    [InlineData("2026-10-05 13:00", false)]
    public void Default_window_is_6pm_to_8am_and_8pm_on_thursday(string localDateTime, bool expected)
    {
        Assert.Equal(expected, AppUpdateUnattendedInstallOptions.Default.IsWithinWindow(ParseLocal(localDateTime)));
    }

    [Theory]
    [InlineData("2026-09-28 22:59", false)]
    [InlineData("2026-09-28 23:00", true)]
    [InlineData("2026-09-29 02:00", true)]
    [InlineData("2026-09-29 05:00", false)]
    [InlineData("2026-10-01 23:00", true)]
    public void Window_can_cross_midnight(string localDateTime, bool expected)
    {
        var options = new AppUpdateUnattendedInstallOptions(true, new TimeOnly(23, 0), new TimeOnly(5, 0));

        Assert.Equal(expected, options.IsWithinWindow(ParseLocal(localDateTime)));
    }

    [Fact]
    public async Task Thursday_waits_until_8pm_before_installing()
    {
        var harness = new Harness(localTime: new TimeOnly(18, 0), date: new DateOnly(2026, 10, 1));

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceToAsync(new TimeOnly(20, 0));
        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Post_daily_close_window_installs_before_the_evening_window()
    {
        // 中文注释：周一 16:00 还没到 18:00 窗口；当天日结并登出后照样要连续两轮空闲才安装。
        var harness = new Harness(localTime: new TimeOnly(16, 0));

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        harness.PostDailyCloseWindow.IsOpen = true;
        await harness.AdvanceAndTickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Cashier_signing_back_in_after_daily_close_restarts_the_idle_count()
    {
        var harness = new Harness(localTime: new TimeOnly(16, 0));
        harness.PostDailyCloseWindow.IsOpen = true;

        await harness.TickAsync();
        // 中文注释：收银员又登录（提前窗口暂停），空闲计数清零；再登出后要重新累计两轮。
        harness.PostDailyCloseWindow.IsOpen = false;
        await harness.AdvanceAndTickAsync();
        harness.PostDailyCloseWindow.IsOpen = true;
        await harness.AdvanceAndTickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Signed_out_register_installs_during_the_day_after_two_idle_ticks()
    {
        // 中文注释：周一 13:00 不在夜间窗口、也没做日结；没有收银员登录就照样连续两轮空闲后安装。
        var harness = new Harness(localTime: new TimeOnly(13, 0), cashier: new CashierSessionContext());

        await harness.TickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Signed_in_register_does_not_install_during_the_day()
    {
        var cashier = new CashierSessionContext();
        cashier.SetCurrent(Session());
        var harness = new Harness(localTime: new TimeOnly(13, 0), cashier: cashier);

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal(0, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Cashier_signing_in_during_the_day_restarts_the_idle_count()
    {
        var cashier = new CashierSessionContext();
        var harness = new Harness(localTime: new TimeOnly(13, 0), cashier: cashier);

        await harness.TickAsync();
        // 中文注释：收银员登录后白天不再自动安装，空闲计数清零；登出后要重新累计两轮。
        cashier.SetCurrent(Session());
        await harness.AdvanceAndTickAsync();
        cashier.Clear();
        await harness.AdvanceAndTickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Signed_in_register_still_installs_inside_the_night_window()
    {
        // 中文注释：夜间窗口原来就不看有没有人登录，加了白天的口径后不能变。
        var cashier = new CashierSessionContext();
        cashier.SetCurrent(Session());
        var harness = new Harness(localTime: new TimeOnly(1, 0), cashier: cashier);

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Signed_out_register_does_not_install_when_unattended_install_is_disabled()
    {
        // 中文注释：自动安装被配置关闭（off / Debug 构建）时，没人登录也不安装。
        var harness = new Harness(
            localTime: new TimeOnly(13, 0),
            options: AppUpdateUnattendedInstallOptions.Disabled,
            cashier: new CashierSessionContext());

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal(0, harness.Coordinator.CallCount);
    }

    [Fact]
    public void Windows_elevation_probe_reports_a_reason_without_throwing()
    {
        var canElevate = new WindowsAppUpdateElevationProbe().CanElevateWithoutPrompt(out var reason);

        // 中文注释：结果取决于本机 UAC 设置，这里只保证真实令牌与注册表读取不会抛错。
        Assert.False(string.IsNullOrWhiteSpace(reason));
        Assert.Equal(canElevate, reason is "administrator-token" or "administrator-elevates-without-prompt");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Elevation_probe_reports_agent_registration_separately_from_prompt_free_direct_install(bool registered)
    {
        var probe = new WindowsAppUpdateElevationProbe(isUpdateAgentRegistered: () => registered);

        Assert.Equal(registered, probe.IsUpdateAgentRegistered());

        // 中文注释：代理已注册不代表直接运行安装器不会弹 UAC；两件事分开判断，夜间才能在“只能走代理”时禁止直接运行安装器。
        var canElevate = probe.CanElevateWithoutPrompt(out var reason);
        Assert.NotEqual("update-agent-registered", reason);
        Assert.Equal(canElevate, reason is "administrator-token" or "administrator-elevates-without-prompt");
    }

    [Fact]
    public async Task Prompt_free_direct_install_and_agent_are_passed_to_the_coordinator_independently()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Probe.AgentRegistered = true;
        harness.Probe.CanElevate = false;

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal((true, false), Assert.Single(harness.Coordinator.Calls));
    }

    [Fact]
    public async Task Direct_install_without_agent_is_still_allowed_when_elevation_is_prompt_free()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Probe.AgentRegistered = false;
        harness.Probe.CanElevate = true;

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal((false, true), Assert.Single(harness.Coordinator.Calls));
    }

    [Fact]
    public async Task Skips_night_when_neither_agent_nor_prompt_free_direct_install_is_available()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Probe.AgentRegistered = false;
        harness.Probe.CanElevate = false;

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Empty(harness.Coordinator.Calls);
    }

    [Fact]
    public void Update_agent_registration_probe_is_false_for_the_test_host_install()
    {
        // 中文注释：测试进程不在已注册代理的安装目录里，探测必须安全返回 false，不抛异常。
        Assert.False(WindowsUpdateAgentRegistration.IsRegisteredForThisInstall());
    }

    [Fact]
    public async Task Installs_after_two_idle_ticks_inside_window_regardless_of_update_prompts()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));

        await harness.TickAsync();
        Assert.Equal(0, harness.Coordinator.CallCount);

        // 中文注释：连续两轮空闲（至少 5 分钟）才安装。
        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Does_nothing_outside_window()
    {
        var harness = new Harness(localTime: new TimeOnly(8, 0));

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();

        Assert.Equal(0, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Active_transaction_restarts_idle_count()
    {
        var harness = new Harness(localTime: new TimeOnly(2, 0));

        await harness.TickAsync();
        harness.Guard.CanInstall = false;
        await harness.AdvanceAndTickAsync();
        harness.Guard.CanInstall = true;
        await harness.AdvanceAndTickAsync();

        Assert.Equal(0, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Skips_rest_of_night_when_uac_would_prompt_and_retries_next_night()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Probe.CanElevate = false;

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        harness.Probe.CanElevate = true;
        await harness.AdvanceAndTickAsync();

        // 中文注释：会弹 UAC 时无人确认会卡住 POS，当晚不再尝试。
        Assert.Equal(0, harness.Coordinator.CallCount);
        Assert.Equal(1, harness.Probe.CallCount);

        await harness.AdvanceToNextNightAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task No_update_waits_30_minutes_before_checking_again()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Coordinator.Enqueue(AppUpdateCoordinatorResult.NoUpdate());

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);

        for (var i = 0; i < 5; i++)
        {
            await harness.AdvanceAndTickAsync();
        }

        Assert.Equal(1, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(2, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Stops_for_the_night_after_three_launch_failures()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        for (var i = 0; i < 3; i++)
        {
            harness.Coordinator.Enqueue(AppUpdateCoordinatorResult.FromStatus(
                AppUpdateCoordinatorStatus.InstallFailed,
                "launch failed"));
        }

        await harness.TickAsync();
        for (var i = 0; i < 6; i++)
        {
            await harness.AdvanceAndTickAsync();
        }

        Assert.Equal(3, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Non_silent_installer_is_skipped_for_the_night()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Coordinator.Enqueue(Skipped(AppUpdateCoordinator.UnattendedInstallerNotSilentErrorCode));

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        for (var i = 0; i < 10; i++)
        {
            await harness.AdvanceAndTickAsync();
        }

        Assert.Equal(1, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Transaction_started_before_launch_waits_for_idle_again()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        harness.Coordinator.Enqueue(Skipped(AppUpdateCoordinator.UnattendedActiveTransactionErrorCode));

        await harness.TickAsync();
        await harness.AdvanceAndTickAsync();
        await harness.AdvanceAndTickAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);

        await harness.AdvanceAndTickAsync();
        Assert.Equal(2, harness.Coordinator.CallCount);
    }

    [Fact]
    public async Task Start_ticks_every_five_minutes_until_stopped()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0));
        var delays = new ControlledDelays();
        using var scheduler = harness.CreateScheduler(delays.DelayAsync);

        scheduler.Start();
        var first = await delays.NextAsync();
        Assert.Equal(AppUpdateUnattendedInstallScheduler.TickInterval, first.Delay);

        first.Complete();
        (await delays.NextAsync()).Complete();
        await delays.NextAsync();
        Assert.Equal(1, harness.Coordinator.CallCount);

        scheduler.Stop();
        await scheduler.LoopTask.WaitAsync(TestTimeout);
    }

    [Fact]
    public async Task Disabled_options_never_start()
    {
        var harness = new Harness(localTime: new TimeOnly(1, 0), options: AppUpdateUnattendedInstallOptions.Disabled);
        var delays = new ControlledDelays();
        using var scheduler = harness.CreateScheduler(delays.DelayAsync);

        scheduler.Start();
        await scheduler.LoopTask.WaitAsync(TestTimeout);

        Assert.Equal(0, delays.RequestCount);
        Assert.Equal(0, harness.Coordinator.CallCount);
    }

    private static DateTime ParseLocal(string value)
    {
        return DateTime.ParseExact(value, "yyyy-MM-dd HH:mm", System.Globalization.CultureInfo.InvariantCulture);
    }

    private static AppUpdateCoordinatorResult Skipped(string errorCode)
    {
        return AppUpdateCoordinatorResult.FromStatus(AppUpdateCoordinatorStatus.UnattendedInstallSkipped) with
        {
            ErrorCode = errorCode
        };
    }

    private static CashierSessionDto Session()
    {
        return new CashierSessionDto(
            "C001", "U-1", "Alice", "S001", "POS-01", [], [], ["S001"], false, false, false);
    }

    private sealed class Harness
    {
        private readonly AppUpdateUnattendedInstallScheduler _scheduler;
        private readonly ICashierSessionContext? _cashier;

        // 中文注释：默认日期 2026-09-28 是周一，不受周四推迟影响。不传 cashier 时调度器只看时段，和加白天口径之前一样。
        public Harness(
            TimeOnly localTime,
            AppUpdateUnattendedInstallOptions? options = null,
            DateOnly? date = null,
            ICashierSessionContext? cashier = null)
        {
            _cashier = cashier;
            Options = options ?? AppUpdateUnattendedInstallOptions.Default;
            var day = date ?? new DateOnly(2026, 9, 28);
            Time = new FakeTimeProvider(new DateTimeOffset(day.ToDateTime(localTime), TimeSpan.Zero));
            Time.SetLocalTimeZone(TimeZoneInfo.Utc);
            _scheduler = CreateScheduler(delayAsync: null);
        }

        public AppUpdateUnattendedInstallOptions Options { get; }

        public FakeTimeProvider Time { get; }

        public RecordingCoordinator Coordinator { get; } = new();

        public ToggleGuard Guard { get; } = new();

        public ToggleElevationProbe Probe { get; } = new();

        public TogglePostDailyCloseWindow PostDailyCloseWindow { get; } = new();

        public AppUpdateUnattendedInstallScheduler CreateScheduler(Func<TimeSpan, CancellationToken, Task>? delayAsync)
        {
            return new AppUpdateUnattendedInstallScheduler(
                Coordinator, Guard, Probe, Options, Time, delayAsync, PostDailyCloseWindow, _cashier);
        }

        public Task TickAsync() => _scheduler.TickAsync(CancellationToken.None);

        public Task AdvanceAndTickAsync()
        {
            Time.Advance(AppUpdateUnattendedInstallScheduler.TickInterval);
            return TickAsync();
        }

        public Task AdvanceToAsync(TimeOnly localTime)
        {
            // 中文注释：时区固定为 UTC，向前拨到当天（已过则次日）指定时刻再跑一轮。
            var now = Time.GetUtcNow();
            var target = new DateTimeOffset(now.Date + localTime.ToTimeSpan(), TimeSpan.Zero);
            Time.SetUtcNow(target > now ? target : target.AddDays(1));
            return TickAsync();
        }

        public async Task AdvanceToNextNightAsync()
        {
            // 中文注释：先在白天走出窗口让当晚状态复位，再从下一晚窗口开始连续两轮空闲。
            await AdvanceToAsync(new TimeOnly(12, 0));
            await AdvanceToAsync(AppUpdateUnattendedInstallOptions.DefaultWindowStart);
            await AdvanceAndTickAsync();
        }
    }

    private sealed class RecordingCoordinator : IAppUpdateCoordinator
    {
        private readonly Queue<AppUpdateCoordinatorResult> _results = new();

        public int CallCount { get; private set; }

        public List<(bool AgentAvailable, bool DirectInstallAvailable)> Calls { get; } = [];

        public void Enqueue(AppUpdateCoordinatorResult result) => _results.Enqueue(result);

        public Task<AppUpdateCoordinatorResult> InstallUpdateUnattendedAsync(
            bool agentAvailable,
            bool directInstallAvailable,
            CancellationToken cancellationToken = default)
        {
            CallCount++;
            Calls.Add((agentAvailable, directInstallAvailable));
            return Task.FromResult(_results.Count > 0
                ? _results.Dequeue()
                : AppUpdateCoordinatorResult.FromStatus(AppUpdateCoordinatorStatus.AlreadyRunning));
        }

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesAsync(
            bool manual,
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Unattended scheduler must not call foreground checks.");

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesAtStartupAsync(
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Unattended scheduler must not call startup checks.");

        public Task<AppUpdateCoordinatorResult> CheckForUpdatesInBackgroundAsync(
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Unattended scheduler must not call background checks.");
    }

    private sealed class ToggleGuard : IAppUpdateInstallSafetyGuard
    {
        public bool CanInstall { get; set; } = true;

        public bool CanInstallUpdate(out string statusKey, out object[] args)
        {
            statusKey = CanInstall ? string.Empty : "appUpdate.install.activeTransaction";
            args = [];
            return CanInstall;
        }
    }

    private sealed class TogglePostDailyCloseWindow : IPostDailyCloseMaintenanceWindow
    {
        public bool IsOpen { get; set; }

        public void Open(DateTime businessDate) => IsOpen = true;
    }

    private sealed class ToggleElevationProbe : IAppUpdateElevationProbe
    {
        public bool CanElevate { get; set; } = true;

        public bool AgentRegistered { get; set; }

        public int CallCount { get; private set; }

        public bool IsUpdateAgentRegistered() => AgentRegistered;

        public bool CanElevateWithoutPrompt(out string reason)
        {
            CallCount++;
            reason = CanElevate ? "test-allows" : "test-prompts";
            return CanElevate;
        }
    }
}
