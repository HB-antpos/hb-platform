using System.Windows.Input;
using Hbpos.Client.Wpf;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Tests;

public sealed class KeyboardScannerFallbackBufferTests
{
    [Fact]
    public void Process_CompletesFastScannerInputOnEnter()
    {
        var buffer = new KeyboardScannerFallbackBuffer();
        var now = DateTimeOffset.UtcNow;

        Assert.Null(buffer.Process(Key.D9, now));
        Assert.Null(buffer.Process(Key.D3, now.AddMilliseconds(10)));
        Assert.Null(buffer.Process(Key.D0, now.AddMilliseconds(20)));
        Assert.Null(buffer.Process(Key.D1, now.AddMilliseconds(30)));
        Assert.Null(buffer.Process(Key.D0, now.AddMilliseconds(40)));
        var barcode = buffer.Process(Key.Enter, now.AddMilliseconds(50));

        Assert.Equal("93010", barcode);
    }

    [Fact]
    public void Process_DropsInputShorterThanTheSharedMinimumLength()
    {
        // 与 Raw Input 路径共用 RawScannerInputProcessor.DefaultMinBarcodeLength（5）：4 位及以下视为误触。
        Assert.Equal(5, RawScannerInputProcessor.DefaultMinBarcodeLength);
        var buffer = new KeyboardScannerFallbackBuffer();
        var now = DateTimeOffset.UtcNow;

        Assert.Null(buffer.Process(Key.D9, now));
        Assert.Null(buffer.Process(Key.D3, now.AddMilliseconds(10)));
        Assert.Null(buffer.Process(Key.D0, now.AddMilliseconds(20)));
        Assert.Null(buffer.Process(Key.D1, now.AddMilliseconds(30)));
        var barcode = buffer.Process(Key.Enter, now.AddMilliseconds(40));

        Assert.Null(barcode);
    }

    [Fact]
    public void Process_DropsSlowInputBeforeEnter()
    {
        var buffer = new KeyboardScannerFallbackBuffer();
        var now = DateTimeOffset.UtcNow;

        Assert.Null(buffer.Process(Key.D9, now));
        Assert.Null(buffer.Process(Key.D3, now.AddMilliseconds(150)));
        var barcode = buffer.Process(Key.Enter, now.AddMilliseconds(160));

        Assert.Null(barcode);
    }

    [Fact]
    public void Process_UsesImeProcessedKeyForScannerCharacters()
    {
        var buffer = new KeyboardScannerFallbackBuffer();
        var now = DateTimeOffset.UtcNow;

        Assert.Null(buffer.Process(Key.ImeProcessed, now, Key.A));
        Assert.Null(buffer.Process(Key.ImeProcessed, now.AddMilliseconds(10), Key.B));
        Assert.Null(buffer.Process(Key.ImeProcessed, now.AddMilliseconds(20), Key.C));
        Assert.Null(buffer.Process(Key.ImeProcessed, now.AddMilliseconds(30), Key.D));
        Assert.Null(buffer.Process(Key.ImeProcessed, now.AddMilliseconds(40), Key.E));
        var barcode = buffer.Process(Key.Enter, now.AddMilliseconds(50));

        Assert.Equal("ABCDE", barcode);
    }

    [Fact]
    public void DuplicateGuard_suppresses_same_barcode_from_different_input_sources()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(10)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(180)));
    }

    [Theory]
    [InlineData(240)]
    [InlineData(277)]
    [InlineData(534)]
    [InlineData(1400)]
    public void DuplicateGuard_pairs_late_keyboard_copy_with_the_raw_delivery_once(int keyboardLagMs)
    {
        // 回归：POS_1004_0613 的键盘拷贝晚到 240～277ms，固定 200ms 窗口漏掉，同一次扫码加购两次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9351972009975", "raw", now));
        Assert.False(guard.TryAccept("9351972009975", "keyboard-fallback", now.AddMilliseconds(keyboardLagMs)));
        // 额度只抵消一次：同条码再来一份键盘提交（没有对应的 Raw 投递）是真实扫码，必须放行。
        Assert.True(guard.TryAccept("9351972009975", "keyboard-fallback", now.AddMilliseconds(keyboardLagMs + 10)));
    }

    [Fact]
    public void DuplicateGuard_pairs_each_rapid_raw_scan_with_its_own_late_keyboard_copy()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        // 连续快扫同一商品（间隔超过 600ms 的真实重扫），键盘拷贝都落后 ~300ms：第二次 Raw 先于第一份拷贝到达。
        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(700)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(750)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(1000)));
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(1300)));
    }

    [Fact]
    public void DuplicateGuard_keeps_unrelated_and_expired_deliveries()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        // 不同条码不受配对额度影响。
        Assert.True(guard.TryAccept("XYZ789", "keyboard-fallback", now.AddMilliseconds(300)));
        // 额度超过 1.5 秒没等到拷贝就作废，之后的键盘提交按真实扫码处理。
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(2000)));
    }

    [Fact]
    public void DuplicateGuard_suppressed_copy_does_not_turn_the_next_raw_scan_into_a_duplicate()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(100)));
        // 拷贝被抵消后，超过 Raw 重复窗口（默认 600ms）的下一次真实 Raw 扫码仍要接受。
        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(700)));
    }

    [Theory]
    [InlineData(10)]
    [InlineData(250)]
    [InlineData(600)]
    public void DuplicateGuard_drops_same_barcode_raw_repeat_within_window(int repeatLagMs)
    {
        // 扫码枪对着条码多停一会儿会连读，生产日志里集中在 100～500ms：只放行第一次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(repeatLagMs)));
    }

    [Fact]
    public void DuplicateGuard_keeps_real_rescan_after_window_and_different_barcodes()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        // 不同条码紧接着扫不受影响。
        Assert.True(guard.TryAccept("XYZ789", "raw", now.AddMilliseconds(100)));
        // 同条码超过 600ms 是真实重扫（人工最快也要 500ms 以上）。
        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(700)));
    }

    [Fact]
    public void DuplicateGuard_collapses_a_held_over_burst_into_one_scan()
    {
        // 持续对着条码连读：每次间隔 250ms 都在窗口内，整串只放行第一次；窗口随最近一次读码顺延。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(250)));
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(500)));
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(750)));
        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(1400)));
    }

    [Fact]
    public void DuplicateGuard_follows_a_changing_window_provider()
    {
        // 设置页改了过滤窗口，下一次读码立即按新窗口判断。
        var windowMs = 200;
        var guard = new ScannerInputDuplicateGuard(() => TimeSpan.FromMilliseconds(windowMs));
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(350)));

        windowMs = 1000;
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(700)));
    }

    [Fact]
    public void DuplicateGuard_absorbs_keyboard_copy_of_a_dropped_raw_repeat()
    {
        // 连读的两次读码在键盘通道各有一份拷贝：两份都要被抵消，否则第二份会被当成真实键盘扫码加购第二次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "raw", now));
        Assert.False(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(250)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(300)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(550)));
        // 额度用完后的键盘提交才是新的真实扫码。
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(1000)));
    }

    [Fact]
    public void DuplicateGuard_allows_repeated_keyboard_only_scans()
    {
        var now = DateTimeOffset.UtcNow;

        // 没有 Raw 通道的机器（如 POS_1013_0239）：店员连扫同一商品最快约 500ms 一次，必须逐次放行，
        // 哪怕设置页的过滤窗口（默认 600ms，最大 1000ms）比这更长，否则会少收钱。
        foreach (var windowMs in new[] { 600, 1000 })
        {
            var keyboardOnly = new ScannerInputDuplicateGuard(() => TimeSpan.FromMilliseconds(windowMs));
            Assert.True(keyboardOnly.TryAccept("ABC123", "keyboard-fallback", now));
            Assert.True(keyboardOnly.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(500)));
            Assert.True(keyboardOnly.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(1000)));
        }
    }

    [Theory]
    [InlineData(10)]
    [InlineData(220)]
    [InlineData(400)]
    public void DuplicateGuard_drops_keyboard_only_repeat_read(int repeatLagMs)
    {
        // 回归：POS_1003_1308 只有键盘通道，扫码枪隔 100～400ms 重读同一条码，扫一次加购两次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now));
        // 不同条码紧接着扫不受影响。
        Assert.True(guard.TryAccept("XYZ789", "keyboard-fallback", now.AddMilliseconds(5000)));
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(5100)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(5100 + repeatLagMs)));
    }

    [Fact]
    public void DuplicateGuard_collapses_a_keyboard_only_burst_into_one_scan()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(250)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(500)));
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(1000)));
    }

    [Fact]
    public void DuplicateGuard_keyboard_only_window_follows_a_smaller_setting()
    {
        // 设置页调得比上限更小时跟着变小，门店仍能放宽过滤。
        var guard = new ScannerInputDuplicateGuard(() => TimeSpan.FromMilliseconds(200));
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now));
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(300)));
        Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", now.AddMilliseconds(450)));
    }

    // ---------- WM_INPUT 消息时间落后于系统计时（POS_1028_2322，12-12～12-14） ----------

    [Theory]
    [InlineData(1141, 411)]
    [InlineData(1141, 1400)]
    [InlineData(2600, 394)]
    [InlineData(30_000, 400)]
    public void DuplicateGuard_pairs_keyboard_copy_when_raw_message_clock_runs_behind(int clockLagMs, int keyboardLagMs)
    {
        // 两份拷贝实际只差几百毫秒，但 Raw 的事件时间落后一秒多，只比事件时间会超过 1.5 秒而加购两次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var keyboardAt = now.AddMilliseconds(keyboardLagMs);

        Assert.True(guard.TryAccept("9347864019849", "raw", now.AddMilliseconds(-clockLagMs), now));
        Assert.False(guard.TryAccept("9347864019849", "keyboard-fallback", keyboardAt, keyboardAt));
        // 额度仍然只抵消一次，紧接着的键盘提交按真实扫码处理。
        Assert.True(guard.TryAccept("9347864019849", "keyboard-fallback", keyboardAt.AddMilliseconds(10), keyboardAt.AddMilliseconds(10)));
    }

    [Fact]
    public void DuplicateGuard_keeps_real_rescans_when_raw_message_clock_runs_behind()
    {
        // 落后量在同一通道内相减即抵消：隔 1 秒的真实重扫不能因为落后 1.1 秒被当成连读吞掉。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        const int clockLagMs = 1141;

        for (var index = 0; index < 4; index++)
        {
            var rawAt = now.AddMilliseconds(index * 1000);
            var keyboardAt = rawAt.AddMilliseconds(400);
            Assert.True(guard.TryAccept("ABC123", "raw", rawAt.AddMilliseconds(-clockLagMs), rawAt));
            Assert.False(guard.TryAccept("ABC123", "keyboard-fallback", keyboardAt, keyboardAt));
        }
    }

    [Fact]
    public void DuplicateGuard_clock_lag_does_not_extend_the_pairing_allowance()
    {
        // 额度从处理时刻起仍只保留 1.5 秒，落后的消息时间不会让它更久，之后的键盘提交按真实扫码处理。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var keyboardAt = now.AddMilliseconds(1600);

        Assert.True(guard.TryAccept("ABC123", "raw", now.AddMilliseconds(-1141), now));
        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", keyboardAt, keyboardAt));
    }

    [Fact]
    public void DuplicateGuard_drops_lagging_raw_copy_that_arrives_after_the_keyboard_scan()
    {
        // 键盘那份先到时走 200ms 的跨来源窗口，同样不能被落后的消息时间拉开。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var rawAt = now.AddMilliseconds(20);

        Assert.True(guard.TryAccept("ABC123", "keyboard-fallback", now, now));
        Assert.False(guard.TryAccept("ABC123", "raw", rawAt.AddMilliseconds(-1141), rawAt));
    }

    [Fact]
    public void DuplicateGuard_drops_keyboard_tail_when_raw_message_clock_runs_behind()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var keyboardAt = now.AddMilliseconds(530);

        Assert.True(guard.TryAccept("9525810220077", "raw", now.AddMilliseconds(-1141), now));
        Assert.False(guard.TryAccept("5810220077", "keyboard-fallback", keyboardAt, keyboardAt));
    }

    [Fact]
    public void DuplicateGuard_keeps_tail_shaped_raw_scan_when_raw_message_clock_runs_behind()
    {
        // 同一通道的截尾判断也按事件时间相减：隔 2 秒扫到的短条码是另一件商品，不能因落后被丢弃。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var nextAt = now.AddMilliseconds(2000);

        Assert.True(guard.TryAccept("9525810220077", "raw", now.AddMilliseconds(-1141), now));
        Assert.True(guard.TryAccept("5810220077", "raw", nextAt.AddMilliseconds(-1141), nextAt));
    }

    [Theory]
    [InlineData(10)]
    [InlineData(250)]
    [InlineData(1500)]
    public void DuplicateGuard_drops_tail_of_previous_barcode_within_window(int lagMs)
    {
        // 回归：连读的第二次读码被界面卡顿截掉开头，只剩结尾，不能再当成新扫码写进搜索框。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.False(guard.TryAccept("5810220077", "raw", now.AddMilliseconds(lagMs)));
    }

    [Fact]
    public void DuplicateGuard_keeps_tail_shaped_barcode_after_window()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.True(guard.TryAccept("5810220077", "raw", now.AddMilliseconds(1501)));
    }

    [Fact]
    public void DuplicateGuard_drops_keyboard_tail_of_a_full_raw_scan()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.False(guard.TryAccept("5810220077", "keyboard-fallback", now.AddMilliseconds(530)));
    }

    [Theory]
    [InlineData(1000, 1000, 0)]
    [InlineData(1000, 1300, 300)]
    [InlineData(int.MaxValue - 10, int.MinValue + 10, 21)]
    public void ResolveEventTime_steps_back_by_event_age(int eventTick, int nowTick, int expectedAgeMs)
    {
        var now = DateTimeOffset.UtcNow;

        Assert.Equal(now.AddMilliseconds(-expectedAgeMs), ScannerInputTiming.ResolveEventTime(eventTick, nowTick, now));
    }

    [Theory]
    [InlineData(2000, 1000)]
    [InlineData(0, 100_000)]
    public void ResolveEventTime_falls_back_to_now_for_invalid_event_ticks(int eventTick, int nowTick)
    {
        var now = DateTimeOffset.UtcNow;

        Assert.Equal(now, ScannerInputTiming.ResolveEventTime(eventTick, nowTick, now));
    }

    [Fact]
    public void Buffer_keeps_full_barcode_when_a_stall_delays_handling_but_not_the_key_events()
    {
        // 回归：实测扫码中途卡顿 200ms，按处理时刻算只剩 5810220077；按事件时间算才是完整条码。
        var buffer = new KeyboardScannerFallbackBuffer();
        var scanStart = DateTimeOffset.UtcNow;
        const int startTick = 1_000_000;
        Key[] keys = [Key.D9, Key.D5, Key.D2, Key.D5, Key.D8, Key.D1, Key.D0, Key.D2, Key.D2, Key.D0, Key.D0, Key.D7, Key.D7];

        for (var index = 0; index < keys.Length; index++)
        {
            var eventOffsetMs = index * 15;
            var handledOffsetMs = index < 3 ? eventOffsetMs : 300 + index;
            var timestamp = ScannerInputTiming.ResolveEventTime(
                startTick + eventOffsetMs,
                startTick + handledOffsetMs,
                scanStart.AddMilliseconds(handledOffsetMs));
            Assert.Null(buffer.Process(keys[index], timestamp));
        }

        Assert.Equal("9525810220077", buffer.Process(Key.Enter, scanStart.AddMilliseconds(400)));
    }

    [Fact]
    public void DuplicateGuard_pairs_keyboard_copy_by_event_time_after_a_long_stall()
    {
        // 卡顿超过配对额度的 1.5 秒时，键盘拷贝按事件时间仍与 Raw 配对，同一次扫码不会加购两次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;
        var keyboardHandledAt = now.AddMilliseconds(2020);
        var keyboardEventTime = ScannerInputTiming.ResolveEventTime(5_000, 7_000, keyboardHandledAt);

        Assert.True(guard.TryAccept("9525810220077", "raw", now, now));
        Assert.False(guard.TryAccept("9525810220077", "keyboard-fallback", keyboardEventTime, keyboardHandledAt));
    }

    [Fact]
    public void ScanInputLagTracker_reports_stall_only_when_key_events_stayed_continuous()
    {
        var tracker = new ScanInputLagTracker();
        var now = DateTimeOffset.UtcNow;

        tracker.RecordCharacter(now, now);
        tracker.RecordCharacter(now.AddMilliseconds(15), now.AddMilliseconds(215));
        Assert.Equal(215, tracker.TakeAbsorbedGapMs());
        Assert.Null(tracker.TakeAbsorbedGapMs());

        // 事件时间本身就有停顿：这是真实间隔，不算被吸收的卡顿。
        tracker.RecordCharacter(now, now);
        tracker.RecordCharacter(now.AddMilliseconds(200), now.AddMilliseconds(200));
        Assert.Null(tracker.TakeAbsorbedGapMs());
    }

    [Fact]
    public void DuplicateGuard_drops_tail_on_keyboard_only_machine_without_eating_the_next_rescan()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "keyboard-fallback", now));
        Assert.False(guard.TryAccept("5810220077", "keyboard-fallback", now.AddMilliseconds(250)));
        // 枪还对着条码：截断的读码照样顺延连读窗口，后面的完整读码仍算同一串连读。
        Assert.False(guard.TryAccept("9525810220077", "keyboard-fallback", now.AddMilliseconds(600)));
        // 没有 Raw 通道就不登记配对额度，窗口外的真实重扫必须放行。
        Assert.True(guard.TryAccept("9525810220077", "keyboard-fallback", now.AddMilliseconds(1100)));
    }

    [Fact]
    public void DuplicateGuard_absorbs_full_keyboard_copy_of_a_truncated_raw_read()
    {
        // Raw 被截断而键盘通道收到完整的一份：这份也属于被丢弃的连读，不能加购第二次。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.False(guard.TryAccept("9525810220077", "keyboard-fallback", now.AddMilliseconds(100)));
        Assert.False(guard.TryAccept("5810220077", "raw", now.AddMilliseconds(250)));
        Assert.False(guard.TryAccept("9525810220077", "keyboard-fallback", now.AddMilliseconds(300)));
        // 额度用完后的键盘提交才是新的真实扫码。
        Assert.True(guard.TryAccept("9525810220077", "keyboard-fallback", now.AddMilliseconds(1000)));
    }

    [Fact]
    public void DuplicateGuard_treats_truncated_read_as_part_of_a_held_over_burst()
    {
        // 连读中间夹一次被截断的读码：窗口照样顺延，后面的完整读码仍算同一串连读。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.False(guard.TryAccept("5810220077", "raw", now.AddMilliseconds(250)));
        Assert.False(guard.TryAccept("9525810220077", "raw", now.AddMilliseconds(700)));
        Assert.True(guard.TryAccept("9525810220077", "raw", now.AddMilliseconds(1400)));
    }

    [Theory]
    [InlineData("95258")]
    [InlineData("1234510220077")]
    public void DuplicateGuard_keeps_barcodes_that_are_not_a_shorter_tail(string barcode)
    {
        // 只认比上一次短、且正好是其结尾的读码；开头相同或结尾相同但等长的都是别的条码。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.True(guard.TryAccept(barcode, "raw", now.AddMilliseconds(100)));
    }

    [Fact]
    public void DuplicateGuard_compares_tail_only_with_the_most_recent_barcode()
    {
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.True(guard.TryAccept("9351972009975", "raw", now.AddMilliseconds(100)));
        Assert.True(guard.TryAccept("5810220077", "raw", now.AddMilliseconds(200)));
    }

    [Theory]
    [InlineData("history-amend-search")]
    [InlineData("login-box")]
    public void DuplicateGuard_does_not_filter_tail_from_text_box_sources(string source)
    {
        // 输入框提交可能是手输内容，只有扫码枪通道才会被截断。
        var guard = new ScannerInputDuplicateGuard();
        var now = DateTimeOffset.UtcNow;

        Assert.True(guard.TryAccept("9525810220077", "raw", now));
        Assert.True(guard.TryAccept("5810220077", source, now.AddMilliseconds(100)));
    }

    [Theory]
    [InlineData(true, true, true)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, false)]
    public void ShouldBlockKeyboardScannerFallback_blocks_only_visible_text_input_focus(
        bool isTextInputFocused,
        bool isFocusedElementVisible,
        bool expected)
    {
        Assert.Equal(
            expected,
            MainWindow.ShouldBlockKeyboardScannerFallback(isTextInputFocused, isFocusedElementVisible));
    }

    [Theory]
    [InlineData(true, false, false, false, true)]
    [InlineData(false, true, false, false, true)]
    [InlineData(false, false, false, false, false)]
    public void ShouldBlockKeyboardScannerFallback_blocks_when_global_overlay_is_active(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        bool isTextInputFocused,
        bool isFocusedElementVisible,
        bool expected)
    {
        Assert.Equal(
            expected,
            MainWindow.ShouldBlockKeyboardScannerFallback(
                isForceUpdateBlocking,
                isConfirmationDialogOpen,
                isTextInputFocused,
                isFocusedElementVisible));
    }

    [Theory]
    [InlineData(true, false, 0x00FF, true)]
    [InlineData(false, true, 0x00FF, true)]
    [InlineData(true, true, 0x0100, false)]
    [InlineData(false, false, 0x00FF, false)]
    public void ShouldBlockRawScannerWindowMessage_blocks_when_global_overlay_is_active(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        int messageId,
        bool expected)
    {
        Assert.Equal(
            expected,
            MainWindow.ShouldBlockRawScannerWindowMessage(isForceUpdateBlocking, isConfirmationDialogOpen, messageId));
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void ProcessRawScannerWindowMessage_marks_handled_and_skips_dispatch_when_global_overlay_is_active(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen)
    {
        var handled = false;
        var dispatchCalled = false;

        var result = MainWindow.ProcessRawScannerWindowMessage(
            isForceUpdateBlocking,
            isConfirmationDialogOpen,
            messageId: 0x00FF,
            hwnd: IntPtr.Zero,
            wParam: IntPtr.Zero,
            lParam: IntPtr.Zero,
            processWindowMessage: (IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool nextHandled) =>
            {
                dispatchCalled = true;
                return new IntPtr(42);
            },
            handled: ref handled);

        Assert.Equal(IntPtr.Zero, result);
        Assert.True(handled);
        Assert.False(dispatchCalled);
    }

    [Fact]
    public void ProcessRawScannerWindowMessage_dispatches_non_blocked_messages_to_raw_scanner()
    {
        var handled = false;
        var dispatchCalled = false;

        var result = MainWindow.ProcessRawScannerWindowMessage(
            isForceUpdateBlocking: false,
            isConfirmationDialogOpen: false,
            messageId: 0x00FF,
            hwnd: IntPtr.Zero,
            wParam: IntPtr.Zero,
            lParam: IntPtr.Zero,
            processWindowMessage: (IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool nextHandled) =>
            {
                dispatchCalled = true;
                nextHandled = true;
                return new IntPtr(42);
            },
            handled: ref handled);

        Assert.Equal(new IntPtr(42), result);
        Assert.True(handled);
        Assert.True(dispatchCalled);
    }

    [Fact]
    public void Confirmation_dialog_opening_clears_keyboard_and_raw_scanner_pending_input()
    {
        var sourcePath = Path.Combine(
            FindRepoRoot(),
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "MainWindow.xaml.cs");
        var source = File.ReadAllText(sourcePath);
        var handlerStart = source.IndexOf(
            "private void ConfirmationDialogIsVisibleChanged",
            StringComparison.Ordinal);
        var handlerEnd = source.IndexOf(
            "private static bool IsTextInputElement",
            handlerStart,
            StringComparison.Ordinal);

        Assert.True(handlerStart >= 0);
        Assert.True(handlerEnd > handlerStart);
        var handlerSource = source[handlerStart..handlerEnd];
        Assert.Contains("_keyboardScannerFallback.Clear();", handlerSource, StringComparison.Ordinal);
        Assert.Contains("_rawScannerService.ClearPendingInput();", handlerSource, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(true, true, Key.Escape, true)]
    [InlineData(true, true, Key.Tab, true)]
    [InlineData(true, true, Key.Enter, true)]
    [InlineData(false, true, Key.Escape, false)]
    [InlineData(false, true, Key.Tab, false)]
    [InlineData(false, true, Key.Enter, false)]
    [InlineData(false, true, Key.A, true)]
    public void ShouldConsumeBlockedKeyboardInput_preserves_confirmation_keys_only(
        bool isForceUpdateBlocking,
        bool isConfirmationDialogOpen,
        Key key,
        bool expected)
    {
        Assert.Equal(
            expected,
            MainWindow.ShouldConsumeBlockedKeyboardInput(
                isForceUpdateBlocking,
                isConfirmationDialogOpen,
                key));
    }

    [Theory]
    [InlineData("", "1", "1")]
    [InlineData("12", "3", "123")]
    [InlineData("123", "Back", "12")]
    [InlineData("", "Back", "")]
    [InlineData("123", "Clear", "")]
    [InlineData("123", "A", "123")]
    [InlineData("123", null, "123")]
    public void ApplyCashierBarcodeKeyboardInput_updates_cashier_barcode_buffer(
        string current,
        string? key,
        string expected)
    {
        Assert.Equal(expected, MainWindow.ApplyCashierBarcodeKeyboardInput(current, key));
    }

    [Fact]
    public void VoucherEntryTextBox_disables_ime_for_scanner_input()
    {
        var xamlPath = Path.Combine(
            FindRepoRoot(),
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "Views",
            "Screens",
            "PaymentView.xaml");
        var xaml = File.ReadAllText(xamlPath);
        var textBoxStart = xaml.IndexOf("<TextBox x:Name=\"VoucherEntryTextBox\"", StringComparison.Ordinal);

        Assert.True(textBoxStart >= 0);
        var textBoxEnd = xaml.IndexOf("/>", textBoxStart, StringComparison.Ordinal);
        Assert.True(textBoxEnd > textBoxStart);
        var textBoxMarkup = xaml[textBoxStart..textBoxEnd];
        Assert.Contains("InputMethod.IsInputMethodEnabled=\"False\"", textBoxMarkup, StringComparison.Ordinal);
        Assert.Contains("InputMethod.PreferredImeState=\"Off\"", textBoxMarkup, StringComparison.Ordinal);
    }

    [Fact]
    public void OperationAuthorization_read_only_run_bindings_are_one_way()
    {
        var xamlPath = Path.Combine(
            FindRepoRoot(),
            "apps",
            "pos-wpf",
            "src",
            "Hbpos.Client.Wpf",
            "MainWindow.xaml");
        var xaml = File.ReadAllText(xamlPath);

        Assert.Contains(
            "<Run Text=\"{Binding OperationAuthorization.Screen, Mode=OneWay}\" />",
            xaml,
            StringComparison.Ordinal);
        Assert.Contains(
            "<Run Text=\"{Binding OperationAuthorization.PermissionCode, Mode=OneWay}\" />",
            xaml,
            StringComparison.Ordinal);
    }

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, "hb-platform.sln")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
