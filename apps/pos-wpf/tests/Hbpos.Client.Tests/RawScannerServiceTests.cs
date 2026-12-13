using System.Windows.Input;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Tests;

public sealed class RawScannerServiceTests
{
    [Fact]
    public void DispatchResultForDiagnostics_DispatchesToActiveHandler()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        RawBarcodeScannedEventArgs? received = null;
        service.Subscribe("pos", args => received = args);
        service.SetActivePage("pos");

        service.DispatchResultForDiagnostics(new RawScannerInputResult("930110", "scanner-device", RawScannerCompletionKind.Enter));

        Assert.NotNull(received);
        Assert.Equal("930110", received.Barcode);
        Assert.Contains(logs.Lines, line => line.Contains("scan accepted barcodeInfo=length=6", StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, line => line.Contains("barcode=930110", StringComparison.Ordinal));
    }

    [Fact]
    public void DispatchResultForDiagnostics_uses_the_configured_repeat_window_and_picks_up_changes_immediately()
    {
        using var logs = new ConsoleLogCapture();
        var settings = new FakeScannerSettingsStore { RepeatWindowMs = 200 };
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor(), settings);
        var delivered = 0;
        service.Subscribe("pos", _ => delivered++);
        service.SetActivePage("pos");
        var t0 = DateTimeOffset.UtcNow;

        // 窗口 200ms：350ms 后的同条码是真实重扫。
        service.DispatchResultForDiagnostics(new RawScannerInputResult("ABC123", "scanner-device", RawScannerCompletionKind.Enter, t0));
        service.DispatchResultForDiagnostics(new RawScannerInputResult("ABC123", "scanner-device", RawScannerCompletionKind.Enter, t0.AddMilliseconds(350)));
        Assert.Equal(2, delivered);

        // 调到 1000ms 后立即生效（不用重启）：同样 350ms 间隔的第二次读码被当成重复。
        settings.RepeatWindowMs = 1000;
        var t1 = t0.AddSeconds(5);
        service.DispatchResultForDiagnostics(new RawScannerInputResult("XYZ789", "scanner-device", RawScannerCompletionKind.Enter, t1));
        service.DispatchResultForDiagnostics(new RawScannerInputResult("XYZ789", "scanner-device", RawScannerCompletionKind.Enter, t1.AddMilliseconds(350)));
        Assert.Equal(3, delivered);
        Assert.Contains(logs.Lines, line => line.Contains("scan duplicate suppressed source=raw", StringComparison.Ordinal));
    }

    [Fact]
    public void DispatchResultForDiagnostics_does_not_deliver_tail_of_previous_barcode()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var delivered = new List<string>();
        service.Subscribe("pos", e => delivered.Add(e.Barcode));
        service.SetActivePage("pos");
        var now = DateTimeOffset.UtcNow;

        service.DispatchResultForDiagnostics(new RawScannerInputResult("9525810220077", "scanner-device", RawScannerCompletionKind.Enter, now));
        service.DispatchResultForDiagnostics(new RawScannerInputResult("5810220077", "scanner-device", RawScannerCompletionKind.Enter, now.AddMilliseconds(250)));

        Assert.Equal(["9525810220077"], delivered);
        Assert.Contains(logs.Lines, line =>
            line.Contains("scan tail of previous barcode suppressed source=raw barcodeInfo=length=10 previousBarcodeInfo=length=13", StringComparison.Ordinal));
    }

    [Fact]
    public void ProcessScannerKey_keeps_full_barcode_through_a_stall_and_reports_it()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var delivered = new List<string>();
        service.Subscribe("pos", e => delivered.Add(e.Barcode));
        service.SetActivePage("pos");
        var now = DateTimeOffset.UtcNow;
        Key[] keys = [Key.D9, Key.D5, Key.D2, Key.D5, Key.D8, Key.D1];

        for (var index = 0; index < keys.Length; index++)
        {
            var eventAt = now.AddMilliseconds(index * 15);
            // 第 4 个键起积压：处理时刻比事件时间晚 200ms。
            var handledAt = index < 3 ? eventAt : eventAt.AddMilliseconds(200);
            Assert.Null(service.ProcessScannerKeyForDiagnostics("scanner-device", keys[index], eventAt, handledAt));
        }

        var result = service.ProcessScannerKeyForDiagnostics("scanner-device", Key.Enter, now.AddMilliseconds(90));
        Assert.NotNull(result);
        service.DispatchResultForDiagnostics(result);

        Assert.Equal(["952581"], delivered);
        Assert.Contains(logs.Lines, line =>
            line.Contains("scan input stall absorbed source=raw barcodeInfo=length=6 handledGapMs=215", StringComparison.Ordinal));
    }

    [Fact]
    public void ProcessScannerKey_reports_a_real_gap_between_key_events()
    {
        // 事件时间本身就断开：这不是界面卡顿，上报后用来判断扫码枪或链路是否有问题。
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var now = DateTimeOffset.UtcNow;

        service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D9, now);
        service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D5, now.AddMilliseconds(10));
        service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D2, now.AddMilliseconds(20));
        service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D5, now.AddMilliseconds(220));

        Assert.Contains(logs.Lines, line =>
            line.Contains("scan input gap reset source=raw discardedLength=3 gapMs=200", StringComparison.Ordinal));
    }

    [Fact]
    public async Task InitializeAsync_loads_scanner_settings_and_survives_a_load_failure()
    {
        var settings = new FakeScannerSettingsStore();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor(), settings);

        await service.InitializeAsync();
        Assert.Equal(1, settings.LoadCalls);

        // 读本机设置失败时扫码服务照常初始化，窗口保持当前值。
        settings.FailLoad = true;
        await service.InitializeAsync();
        Assert.Equal(2, settings.LoadCalls);
        Assert.Equal(600, settings.RepeatWindowMs);
    }

    [Fact]
    public void DispatchResultForDiagnostics_suppresses_raw_delivery_after_matching_keyboard_fallback()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var deliveryCount = 0;
        var now = DateTimeOffset.UtcNow;
        service.Subscribe("returns", _ => deliveryCount++);
        service.SetActivePage("returns");

        var keyboardAccepted = ((IScannerInputDeduplicator)service).TryAcceptScanDelivery(
            "ABC123",
            "keyboard-fallback",
            now);
        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "ABC123",
            "scanner-device",
            RawScannerCompletionKind.Enter,
            now.AddMilliseconds(10)));

        Assert.True(keyboardAccepted);
        Assert.Equal(0, deliveryCount);
        Assert.Contains(logs.Lines, line => line.Contains("scan duplicate suppressed source=raw", StringComparison.Ordinal));
    }

    [Fact]
    public void DispatchResultForDiagnostics_suppresses_keyboard_copy_arriving_after_the_old_200ms_window()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var deliveryCount = 0;
        var now = DateTimeOffset.UtcNow;
        service.Subscribe("pos", _ => deliveryCount++);
        service.SetActivePage("pos");

        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "9351972009975",
            "scanner-device",
            RawScannerCompletionKind.Enter,
            now));
        var keyboardAccepted = ((IScannerInputDeduplicator)service).TryAcceptScanDelivery(
            "9351972009975",
            "keyboard-fallback",
            now.AddMilliseconds(277));

        Assert.Equal(1, deliveryCount);
        Assert.False(keyboardAccepted);
    }

    [Fact]
    public void DispatchResultForDiagnostics_suppresses_keyboard_copy_when_wm_input_clock_runs_behind()
    {
        // 回归：POS_1028_2322 的 WM_INPUT 消息时间落后 1.1 秒，0.4 秒后到的键盘拷贝配对超时，扫一次加购两件。
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var deliveryCount = 0;
        var now = DateTimeOffset.UtcNow;
        service.Subscribe("pos", _ => deliveryCount++);
        service.SetActivePage("pos");

        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "9347864019849",
            "scanner-device",
            RawScannerCompletionKind.Enter,
            now.AddMilliseconds(-1141),
            now));
        var keyboardAccepted = ((IScannerInputDeduplicator)service).TryAcceptScanDelivery(
            "9347864019849",
            "keyboard-fallback",
            now.AddMilliseconds(411),
            now.AddMilliseconds(411));

        Assert.Equal(1, deliveryCount);
        Assert.False(keyboardAccepted);
    }

    [Fact]
    public void DispatchResultForDiagnostics_suppresses_raw_copy_when_keyboard_clock_runs_behind()
    {
        // 反过来键盘事件时间落后、键盘那份又先到时，同样只提交一次。
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var deliveryCount = 0;
        var now = DateTimeOffset.UtcNow;
        service.Subscribe("pos", _ => deliveryCount++);
        service.SetActivePage("pos");

        var keyboardAccepted = ((IScannerInputDeduplicator)service).TryAcceptScanDelivery(
            "9347864019849",
            "keyboard-fallback",
            now.AddMilliseconds(-1141),
            now);
        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "9347864019849",
            "scanner-device",
            RawScannerCompletionKind.Enter,
            now.AddMilliseconds(20),
            now.AddMilliseconds(20)));

        Assert.True(keyboardAccepted);
        Assert.Equal(0, deliveryCount);
    }

    [Fact]
    public void Keyboard_and_raw_entry_points_pass_the_handled_time_to_the_duplicate_guard()
    {
        // 少传处理时刻时编译仍通过，但去重会退回只比事件时间，消息时间落后的机器又会加购两次。
        var window = ReadClientSource("MainWindow.xaml.cs");
        var service = ReadClientSource("Services", "RawScannerService.cs");

        Assert.Contains(
            "TryAcceptScanDelivery(result, ScannerInputDuplicateGuard.KeyboardFallbackSource, timestamp, handledAt)",
            window,
            StringComparison.Ordinal);
        Assert.Contains("DispatchResult(result with { HandledAt = handledAt })", service, StringComparison.Ordinal);
    }

    [Fact]
    public void DispatchResultForDiagnostics_global_interceptor_suppresses_before_page_delivery_or_binding()
    {
        using var logs = new ConsoleLogCapture();
        var binding = new FakeScannerBindingService();
        var service = new RawScannerService(binding, new RawScannerInputProcessor());
        var deliveryCount = 0;
        service.Subscribe("pos", _ => deliveryCount++);
        service.SetActivePage("pos");
        service.SetGlobalBarcodeInterceptor(args =>
            args.Barcode.StartsWith("HBDEV1-", StringComparison.OrdinalIgnoreCase));

        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "hBdEv1-product-like-barcode",
            "scanner-device",
            RawScannerCompletionKind.Enter));

        Assert.Equal(0, deliveryCount);
        Assert.Null(binding.BoundDevicePath);
        Assert.Contains(logs.Lines, line =>
            line.Contains("reserved scan suppressed before active handler", StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, line =>
            line.Contains("hBdEv1-product-like-barcode", StringComparison.Ordinal));
    }

    [Fact]
    public void DispatchResultForDiagnostics_LogsWhenNoActiveHandler()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var called = false;
        service.Subscribe("pos", _ => called = true);

        service.DispatchResultForDiagnostics(new RawScannerInputResult("930111", "scanner-device", RawScannerCompletionKind.Enter));

        Assert.False(called);
        Assert.Contains(logs.Lines, line => line.Contains("scan ignored because no active handler page=<none> barcodeInfo=length=6", StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, line => line.Contains("barcode=930111", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ProcessScannerKeyForDiagnostics_LogsBoundDeviceMismatchOnce()
    {
        using var logs = new ConsoleLogCapture();
        var binding = new FakeScannerBindingService { BoundDevicePath = "bound-scanner" };
        var service = new RawScannerService(binding, new RawScannerInputProcessor());
        await service.InitializeAsync();

        var first = service.ProcessScannerKeyForDiagnostics("other-keyboard", Key.D9, DateTimeOffset.UtcNow);
        var second = service.ProcessScannerKeyForDiagnostics("other-keyboard", Key.D3, DateTimeOffset.UtcNow);

        Assert.Null(first);
        Assert.Null(second);
        var mismatchLogs = logs.Lines
            .Where(line => line.Contains("scanner device does not match binding currentPath=other-keyboard boundPath=bound-scanner", StringComparison.Ordinal))
            .ToArray();
        Assert.Single(mismatchLogs);
    }

    [Fact]
    public void ProcessScannerKeyForDiagnostics_LogsUnmappedKey()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());

        var result = service.ProcessScannerKeyForDiagnostics("scanner-device", Key.LeftCtrl, DateTimeOffset.UtcNow);

        Assert.Null(result);
        Assert.Contains(logs.Lines, line => line.Contains("raw input key ignored because it cannot be mapped key=LeftCtrl", StringComparison.Ordinal));
    }

    [Fact]
    public void ClearPendingInput_prevents_timeout_flush_from_dispatching_buffered_barcode()
    {
        var processor = new RawScannerInputProcessor(TimeSpan.FromMilliseconds(120), minBarcodeLength: 3);
        var service = new RawScannerService(new FakeScannerBindingService(), processor);
        var now = DateTimeOffset.UtcNow;
        var deliveryCount = 0;
        service.Subscribe("pos", _ => deliveryCount++);
        service.SetActivePage("pos");

        Assert.Null(service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D9, now));
        Assert.Null(service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D3, now.AddMilliseconds(10)));
        Assert.Null(service.ProcessScannerKeyForDiagnostics("scanner-device", Key.D0, now.AddMilliseconds(20)));

        service.ClearPendingInput();
        var expiredResults = processor.FlushExpired(now.AddMilliseconds(200), boundDevicePath: null);
        foreach (var result in expiredResults)
        {
            service.DispatchResultForDiagnostics(result);
        }

        Assert.Empty(expiredResults);
        Assert.Equal(0, deliveryCount);
    }

    [Fact]
    public void SetActivePage_logs_only_when_the_page_actually_changes()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());

        service.SetActivePage("dedupe-page-a");
        service.SetActivePage("dedupe-page-a");
        service.SetActivePage("dedupe-page-b");

        Assert.Single(logs.Lines, line => line.Contains("active page set page=dedupe-page-a", StringComparison.Ordinal));
        Assert.Single(logs.Lines, line => line.Contains("active page set page=dedupe-page-b", StringComparison.Ordinal));
    }

    [Fact]
    public void ProcessWindowMessage_counts_wm_input_even_before_start_and_logs_first_message_once()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var handled = false;

        service.ProcessWindowMessage(IntPtr.Zero, 0x0100, IntPtr.Zero, IntPtr.Zero, ref handled);
        service.ProcessWindowMessage(IntPtr.Zero, 0x00FF, IntPtr.Zero, IntPtr.Zero, ref handled);
        service.ProcessWindowMessage(IntPtr.Zero, 0x00FF, IntPtr.Zero, IntPtr.Zero, ref handled);

        // 只统计 WM_INPUT；服务未启动时不解析原始输入，但计数照样增加，便于区分「消息没送到」与「送到被丢弃」。
        Assert.Equal(2, service.Diagnostics.WindowMessages);
        Assert.Equal(0, service.Diagnostics.Dispatched);
        Assert.Single(logs.Lines, line => line.Contains("first WM_INPUT received active=False", StringComparison.Ordinal));
        Assert.False(handled);
    }

    [Fact]
    public void Non_raw_delivery_reports_first_five_scans_then_at_most_once_per_interval()
    {
        using var logs = new ConsoleLogCapture();
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var deduplicator = (IScannerInputDeduplicator)service;
        var now = DateTimeOffset.UtcNow;

        // 现场排查：前 5 次键盘通道扫码都附带 Raw Input 计数，之后按 10 分钟限流。
        for (var index = 0; index < 5; index++)
        {
            Assert.True(deduplicator.TryAcceptScanDelivery($"EMP-{index}", "diagnostics-test-source", now.AddSeconds(index)));
        }

        Assert.True(deduplicator.TryAcceptScanDelivery("EMP-5", "diagnostics-test-source", now.AddSeconds(10)));
        Assert.True(deduplicator.TryAcceptScanDelivery("EMP-6", "diagnostics-test-source", now.AddMinutes(11)));

        var reports = logs.Lines
            .Where(line => line.Contains("non-raw scan delivered source=diagnostics-test-source", StringComparison.Ordinal))
            .ToArray();
        Assert.Equal(6, reports.Length);
        Assert.All(reports, line => Assert.Contains("threadWmInput=0", line, StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, line => line.Contains("EMP-1", StringComparison.Ordinal));
    }

    [Fact]
    public void ProcessWindowMessage_counts_every_hook_message_for_liveness()
    {
        var service = new RawScannerService(new FakeScannerBindingService(), new RawScannerInputProcessor());
        var handled = false;

        service.ProcessWindowMessage(IntPtr.Zero, 0x0100, IntPtr.Zero, IntPtr.Zero, ref handled);
        service.ProcessWindowMessage(IntPtr.Zero, 0x0200, IntPtr.Zero, IntPtr.Zero, ref handled);
        service.ProcessWindowMessage(IntPtr.Zero, 0x00FF, IntPtr.Zero, IntPtr.Zero, ref handled);

        // 钩子总消息数证明窗口过程活着；WM_INPUT 单独计数。
        Assert.Equal(3, service.Diagnostics.HookMessages);
        Assert.Equal(1, service.Diagnostics.WindowMessages);
    }

    [Fact]
    public void Diagnostics_thread_level_wm_input_reports_first_and_counts_foreign_targets()
    {
        var diagnostics = new RawScannerDiagnostics();

        Assert.True(diagnostics.RecordThreadWmInput(targetsRegisteredWindow: false));
        Assert.False(diagnostics.RecordThreadWmInput(targetsRegisteredWindow: true));

        Assert.Equal(2, diagnostics.ThreadWmInput);
        Assert.Contains("threadWmInput=2 threadWmInputOtherHwnd=1", diagnostics.Describe(), StringComparison.Ordinal);
    }

    [Fact]
    public void Diagnostics_summary_reports_first_then_only_changed_counters_after_interval()
    {
        var diagnostics = new RawScannerDiagnostics();
        var now = DateTimeOffset.UtcNow;
        var interval = TimeSpan.FromMinutes(10);

        Assert.True(diagnostics.ShouldReportSummary(now, interval));
        Assert.False(diagnostics.ShouldReportSummary(now.AddMinutes(20), interval));

        diagnostics.RecordWindowMessage();
        Assert.False(diagnostics.ShouldReportSummary(now.AddMinutes(5), interval));
        Assert.True(diagnostics.ShouldReportSummary(now.AddMinutes(10), interval));
        Assert.Contains("wmInput=1", diagnostics.Describe(), StringComparison.Ordinal);
    }

    [Fact]
    public void Diagnostics_registration_state_reports_only_transitions()
    {
        var diagnostics = new RawScannerDiagnostics();

        Assert.True(diagnostics.RecordRegistrationState(true));
        Assert.False(diagnostics.RecordRegistrationState(true));
        Assert.True(diagnostics.RecordRegistrationState(false));
        Assert.False(diagnostics.RecordRegistrationState(false));
        Assert.True(diagnostics.RecordRegistrationState(true));
    }

    [Fact]
    public void Foreground_scan_with_focused_text_input_is_left_to_the_input_and_not_learned()
    {
        using var logs = new ConsoleLogCapture();
        var binding = new FakeScannerBindingService();
        var service = new RawScannerService(binding, new RawScannerInputProcessor());
        var deliveries = 0;
        service.Subscribe("pos", _ => deliveries++);
        service.SetActivePage("pos");
        service.ConfigureForegroundState(() => true, () => true);

        service.DispatchResultForDiagnostics(new RawScannerInputResult("930110", "scanner-device", RawScannerCompletionKind.Enter));

        // 同一串按键已经进了输入框（商品搜索框回车即加购），Raw Input 再投递会重复加购物车。
        Assert.Equal(0, deliveries);
        Assert.Null(binding.BoundDevicePath);
        Assert.Contains(logs.Lines, line => line.Contains("raw scan left to focused text input", StringComparison.Ordinal));
    }

    [Fact]
    public void Background_scan_is_ignored_until_scanner_is_learned_then_delivered_from_bound_device()
    {
        using var logs = new ConsoleLogCapture();
        var binding = new FakeScannerBindingService();
        var service = new RawScannerService(binding, new RawScannerInputProcessor());
        var delivered = new List<string>();
        var active = false;
        service.Subscribe("login", args => delivered.Add(args.Barcode));
        service.SetActivePage("login");
        service.ConfigureForegroundState(() => active, () => false);

        // 后台且尚未学习扫码枪：别的程序里的打字不能投递，也不能被学成扫码枪。
        service.DispatchResultForDiagnostics(new RawScannerInputResult("TYPED-TEXT", "keyboard-device", RawScannerCompletionKind.Enter));
        Assert.Empty(delivered);
        Assert.Null(binding.BoundDevicePath);
        Assert.Contains(logs.Lines, line => line.Contains("background raw scan ignored until scanner is learned", StringComparison.Ordinal));

        // 前台焦点不在输入框时学习绑定并投递。
        active = true;
        service.DispatchResultForDiagnostics(new RawScannerInputResult("EMP-0001", "scanner-device", RawScannerCompletionKind.Enter));
        Assert.Equal("scanner-device", binding.BoundDevicePath);

        // 学习后切到后台，来自已绑定扫码枪的扫码照常投递（窗口不在前台也能扫码登录）。
        active = false;
        service.DispatchResultForDiagnostics(new RawScannerInputResult(
            "EMP-0002",
            "scanner-device",
            RawScannerCompletionKind.Enter,
            DateTimeOffset.Now.AddSeconds(1)));
        Assert.Equal(["EMP-0001", "EMP-0002"], delivered);
    }

    private static string ReadClientSource(params string[] relativePath)
    {
        for (var current = new DirectoryInfo(AppContext.BaseDirectory); current is not null; current = current.Parent)
        {
            var path = Path.Combine([current.FullName, "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", .. relativePath]);
            if (File.Exists(path))
            {
                return File.ReadAllText(path);
            }
        }

        throw new DirectoryNotFoundException($"Unable to locate {string.Join('/', relativePath)}.");
    }

    private sealed class FakeScannerBindingService : IScannerBindingService
    {
        public string? BoundDevicePath { get; set; }

        public Task<string?> GetBoundDevicePathAsync(CancellationToken cancellationToken = default)
        {
            return Task.FromResult(BoundDevicePath);
        }

        public Task SetBoundDevicePathAsync(string devicePath, CancellationToken cancellationToken = default)
        {
            BoundDevicePath = devicePath;
            return Task.CompletedTask;
        }

        public Task ClearBoundDevicePathAsync(CancellationToken cancellationToken = default)
        {
            BoundDevicePath = null;
            return Task.CompletedTask;
        }
    }

    private sealed class ConsoleLogCapture : IDisposable
    {
        private readonly List<string> _lines = [];

        public ConsoleLogCapture()
        {
            ConsoleLog.LineWritten += OnLineWritten;
        }

        public IReadOnlyList<string> Lines
        {
            get
            {
                lock (_lines)
                {
                    return _lines.ToArray();
                }
            }
        }

        public void Dispose()
        {
            ConsoleLog.LineWritten -= OnLineWritten;
        }

        private void OnLineWritten(string line)
        {
            lock (_lines)
            {
                _lines.Add(line);
            }
        }
    }

    private sealed class FakeScannerSettingsStore : IScannerSettingsStore
    {
        public int RepeatWindowMs { get; set; } = 600;

        public int LoadCalls { get; private set; }

        public bool FailLoad { get; set; }

        public Task LoadAsync(CancellationToken cancellationToken = default)
        {
            LoadCalls++;
            return FailLoad ? Task.FromException(new IOException("disk is locked")) : Task.CompletedTask;
        }

        public Task SetRepeatWindowMsAsync(int milliseconds, CancellationToken cancellationToken = default)
        {
            RepeatWindowMs = milliseconds;
            return Task.CompletedTask;
        }
    }
}
