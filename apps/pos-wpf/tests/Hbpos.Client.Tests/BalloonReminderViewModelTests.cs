using System.IO;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.BalloonBookings;
using Microsoft.Extensions.Time.Testing;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>到点提醒的弹窗和提示条：什么时候弹、弹出来写什么、点了以后怎样。重点是「收完就弹」。</summary>
public sealed class BalloonReminderViewModelTests
{
    // 布里斯班 2027-01-02 14:33；57 分钟后是 3:30 PM。
    private static readonly DateTimeOffset Now = At("2027-01-02T04:33:00Z");

    private readonly FakeTimeProvider _clock = new(Now);
    private readonly ManualUiTimers _timers = new();
    private readonly FakeBalloonShell _shell = new();
    private readonly FakeBalloonPrinter _printer = new();
    private readonly RecordingUserFeedbackService _feedback = new();
    private readonly ResxLocalization _localization = new();
    private readonly FloatingBoardCoordinator _boards = new();
    private readonly FakeBalloonBookingService _service;
    private bool _isEditing;

    public BalloonReminderViewModelTests() => _service = new FakeBalloonBookingService(_clock);

    [Fact]
    public async Task Idle_till_shows_the_card_with_who_when_and_what_and_holding_done_closes_it()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(121)) with { Note = "Tie together" });
        reminder.Tick();
        Assert.False(reminder.IsCardVisible);

        Advance(reminder, TimeSpan.FromMinutes(1));

        Assert.True(reminder.IsCardVisible);
        Assert.Equal("充气预定 · 还有 2 小时", reminder.TitleText);
        Assert.Equal(("Sarah Chen", "0412 345 678", "Tie together"), (reminder.NameText, reminder.PhoneText, reminder.NoteText));
        Assert.Equal("4:34 PM", reminder.PickupClockText);
        // 只数要充气的；纸盘照样列出来，但不算进去。
        Assert.Equal("要充气 2 件", reminder.ItemsTitleText);
        Assert.Equal([true, false], reminder.Items.Select(item => item.IsInflation));
        Assert.Equal(("Amy", "POS_1"), (reminder.CashierText, reminder.DeviceText));
        Assert.False(reminder.HasQueue);
        Assert.Equal([UserFeedbackCue.Download], _feedback.Cues);

        reminder.Done.BeginHold();
        AdvanceTimers(TimeSpan.FromMilliseconds(1900));
        Assert.Empty(_service.Actions);
        AdvanceTimers(TimeSpan.FromMilliseconds(200));
        await reminder.PendingWork;

        Assert.Equal(["complete:Amy"], _service.Actions);
        Assert.False(reminder.IsCardVisible);
        Assert.False(reminder.IsStripVisible);
    }

    [Fact]
    public async Task Releasing_early_or_the_card_giving_way_cancels_the_hold()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.Done.BeginHold();
        AdvanceTimers(TimeSpan.FromSeconds(1));
        Assert.True(reminder.Done.Progress is > 0.4 and < 0.6);
        reminder.Done.CancelHold();
        AdvanceTimers(TimeSpan.FromSeconds(3));
        Assert.Empty(_service.Actions);

        reminder.Done.BeginHold();
        AdvanceTimers(TimeSpan.FromSeconds(1));
        _shell.IsSelling = true;
        reminder.Tick();
        AdvanceTimers(TimeSpan.FromSeconds(3));
        await reminder.PendingWork;
        Assert.Empty(_service.Actions);
        Assert.Equal(0, _timers.Running);
    }

    [Fact]
    public void Nobody_signed_in_can_still_mark_it_done()
    {
        _shell.CurrentCashier = null;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();

        HoldDone(reminder);

        Assert.Equal(["complete:-"], _service.Actions);
    }

    [Fact]
    public void Failed_save_keeps_the_card_and_says_so()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        _service.NextFailure = new IOException("disk");

        HoldDone(reminder);

        Assert.True(reminder.IsCardVisible);
        Assert.Equal("没有存上，请再试一次。", reminder.ErrorText);
        Assert.False(reminder.Done.IsBusy);
        HoldDone(reminder);
        Assert.False(reminder.IsCardVisible);
    }

    // —— 收完就弹 ——

    [Fact]
    public void Selling_till_gets_a_strip_then_the_card_within_a_second_of_finishing_with_that_sales_change()
    {
        _shell.IsSelling = true;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        Assert.True(reminder.IsStripVisible);
        Assert.False(reminder.IsCardVisible);
        Assert.Equal("收完这单就弹窗", reminder.StripStatusText);
        Assert.Contains("还有 57 分钟", reminder.StripBodyText, StringComparison.Ordinal);
        Assert.Equal("Sarah Chen · 3:30 PM", reminder.StripWhoText);
        // 一直没收完：不弹，也不反复响。
        Advance(reminder, TimeSpan.FromMinutes(2));
        Assert.False(reminder.IsCardVisible);
        Assert.Single(_feedback.Cues);

        // 付款完成：最迟下一秒的节拍就弹。
        var sale = new PaymentSuccessViewModel { TransactionId = Guid.NewGuid() };
        _shell.IsSelling = false;
        _shell.CompletedSale = sale;
        Advance(reminder, TimeSpan.FromSeconds(1));

        Assert.True(reminder.IsCardVisible);
        Assert.False(reminder.IsStripVisible);
        // 弹窗盖住了付款完成卡片：顶部显示的就是刚收的那一单。
        Assert.Same(sale, reminder.CompletedSale);
        Assert.True(reminder.HasCompletedSale);
        Assert.Equal(2, _feedback.Cues.Count);
    }

    [Fact]
    public void Card_comes_back_after_every_sale_until_somebody_handles_it()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        for (var sale = 0; sale < 3; sale++)
        {
            // 弹窗开着时扫下一件商品：马上让出屏幕，不用等下一秒。
            _shell.IsSelling = true;
            reminder.Tick();
            Assert.True(reminder.IsStripVisible);
            Assert.False(reminder.IsCardVisible);
            Assert.Null(reminder.CompletedSale);
            _shell.IsSelling = false;
            reminder.Tick();
            Assert.True(reminder.IsCardVisible);
        }
    }

    [Fact]
    public void Checkout_first_hides_it_for_one_sale_or_thirty_idle_seconds()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.CheckoutFirstCommand.Execute(null);
        Assert.True(reminder.IsStripVisible);
        Assert.Equal(string.Empty, reminder.StripStatusText);
        Advance(reminder, TimeSpan.FromSeconds(29));
        Assert.False(reminder.IsCardVisible);
        Advance(reminder, TimeSpan.FromSeconds(1));
        Assert.True(reminder.IsCardVisible);

        reminder.CheckoutFirstCommand.Execute(null);
        _shell.IsSelling = true;
        reminder.Tick();
        _shell.IsSelling = false;
        reminder.Tick();
        Assert.True(reminder.IsCardVisible);
        // 只收起这一台：预定没有被动过。
        Assert.Empty(_service.Actions);
    }

    [Fact]
    public void Tapping_the_strip_while_selling_opens_the_card_and_it_stays()
    {
        _shell.IsSelling = true;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.StripCommand.Execute(null);
        Advance(reminder, TimeSpan.FromSeconds(5));
        Assert.True(reminder.IsCardVisible);
    }

    [Fact]
    public void Registering_a_booking_only_gets_the_strip_until_it_is_finished()
    {
        _isEditing = true;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        Assert.True(reminder.IsStripVisible);
        _isEditing = false;
        Advance(reminder, TimeSpan.FromSeconds(1));
        Assert.True(reminder.IsCardVisible);
    }

    [Fact]
    public void Overdue_booking_turns_red()
    {
        _shell.IsSelling = true;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(-10)));
        reminder.Tick();
        Assert.True(reminder.IsStripUrgent);
        _shell.IsSelling = false;
        reminder.Tick();
        Assert.True(reminder.IsOverdue);
        Assert.Equal("充气预定 · 已过 10 分钟", reminder.TitleText);
    }

    // —— 多个同时到点 ——

    [Fact]
    public void Several_due_bookings_are_paged_in_pickup_order_and_handled_ones_drop_out()
    {
        var reminder = Create();
        var second = _service.Add(Booking(Now.AddMinutes(90)) with { CustomerName = "Ben" });
        var first = _service.Add(Booking(Now.AddMinutes(57)) with { CustomerName = "Ann" });
        reminder.Tick();
        Assert.Equal(("Ann", "1 / 2", true), (reminder.NameText, reminder.PositionText, reminder.HasQueue));
        Assert.False(reminder.PreviousCommand.CanExecute(null));
        reminder.NextCommand.Execute(null);
        Assert.Equal(("Ben", "2 / 2"), (reminder.NameText, reminder.PositionText));
        Assert.False(reminder.NextCommand.CanExecute(null));

        // 正看着的那个被别的收银机处理掉：接着显示剩下的。
        _service.Remove(second);
        reminder.Tick();
        Assert.Equal(("Ann", false), (reminder.NameText, reminder.HasQueue));
        _service.Remove(first);
        reminder.Tick();
        Assert.False(reminder.IsCardVisible);
    }

    // —— 延后、取消、改时间 ——

    [Fact]
    public async Task Snoozing_to_the_next_reminder_hides_it_until_then()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);
        var action = reminder.Action!;
        Assert.False(reminder.IsReminderVisible);
        Assert.Equal(("延后 · Sarah Chen", "3:00 PM"), (action.TitleText, action.SnoozeNext.Note));

        action.SnoozeNext.PressCommand.Execute(null);
        await action.PendingSubmit;

        Assert.Equal(["snooze 27:Amy"], _service.Actions);
        Assert.Null(reminder.Action);
        reminder.Tick();
        Assert.False(reminder.IsCardVisible);
        Advance(reminder, TimeSpan.FromMinutes(27));
        Assert.True(reminder.IsCardVisible);
        Assert.True(reminder.IsReminderVisible);
    }

    [Fact]
    public void Snooze_choices_past_the_pickup_time_are_disabled()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(12)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);

        var options = reminder.Action!.SnoozeOptions;

        Assert.Equal(["5 分钟后", "10 分钟后", "15 分钟后", "30 分钟后"], options.Select(option => option.Label));
        Assert.Equal([true, true, false, false], options.Select(option => option.IsEnabled));
        // 三次提醒都过了，「下一次提醒」就是取货时间。
        Assert.Equal((true, "2:45 PM"), (reminder.Action.SnoozeNext.IsVisible, reminder.Action.SnoozeNext.Note));

        // 过了取货时间就没有下一次，四个时长都能选。
        Advance(reminder, TimeSpan.FromMinutes(13));
        Assert.False(reminder.Action.SnoozeNext.IsVisible);
        Assert.All(options, option => Assert.True(option.IsEnabled));
    }

    [Fact]
    public async Task Cancelling_needs_a_reason_and_a_signed_in_cashier()
    {
        _shell.CurrentCashier = null;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.CancelBookingCommand.Execute(null);
        var action = reminder.Action!;
        Pick(action, BalloonBookingCancelReasons.WrongEntry);
        Assert.False(action.ConfirmCancelCommand.CanExecute(null));
        Assert.Equal("要先登录收银员才能操作。", action.ErrorText);

        _shell.CurrentCashier = new ScreenMessageCashier("c1", "Amy");
        reminder.Tick();
        Assert.True(action.ConfirmCancelCommand.CanExecute(null));
        Assert.False(action.HasError);
        await action.ConfirmCancelCommand.ExecuteAsync(null);
        reminder.Tick();

        Assert.Equal(["cancel WrongEntry:Amy"], _service.Actions);
        Assert.False(reminder.IsCardVisible);
    }

    [Fact]
    public async Task Cancel_waits_for_a_reason_and_a_failed_save_keeps_the_choice()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.CancelBookingCommand.Execute(null);
        var action = reminder.Action!;
        Assert.False(action.ConfirmCancelCommand.CanExecute(null));
        Pick(action, BalloonBookingCancelReasons.Duplicate);
        _service.NextFailure = new IOException("disk");
        await action.ConfirmCancelCommand.ExecuteAsync(null);
        Assert.Same(action, reminder.Action);
        Assert.Equal("没有存上，请再试一次。", action.ErrorText);
        Assert.True(action.ConfirmCancelCommand.CanExecute(null));
        action.CloseCommand.Execute(null);
        Assert.True(reminder.IsReminderVisible);
        Assert.True(reminder.IsCardVisible);
    }

    [Fact]
    public async Task Rescheduled_but_not_printed_keeps_the_panel_open_for_another_try()
    {
        _printer.Succeeds = false;
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);
        var action = reminder.Action!;
        action.ChangeTimeCommand.Execute(null);
        // 时间没变之前不能确认。
        Assert.False(action.ConfirmRescheduleCommand.CanExecute(null));
        // 改到 5:30 PM。
        Hour(action.Picker!, "5 PM").PressCommand.Execute(null);
        await action.ConfirmRescheduleCommand.ExecuteAsync(null);

        // 已经不到点了，提醒本身该收起，但还差打印。
        Advance(reminder, TimeSpan.FromSeconds(2));
        Assert.Equal(["reschedule 120:Amy"], _service.Actions);
        Assert.True(reminder.IsCardVisible);
        Assert.Equal("预定已登记，但没有打印出来", reminder.Action!.TitleText);
        _printer.Succeeds = true;
        await action.PrintAgainCommand.ExecuteAsync(null);
        reminder.Tick();
        Assert.False(reminder.IsCardVisible);
        Assert.Equal(2, _printer.Jobs.Count);
        // 印的是新的取货时间，不是补打。
        Assert.All(_printer.Jobs, job => Assert.Equal((Now.AddMinutes(177), false), (job.Booking.PickupAtUtc, job.IsReprint)));
    }

    [Theory]
    [InlineData(BalloonBookingRescheduleStatus.Offline, "改取货时间要连上服务器才行，请检查网络后再试。")]
    [InlineData(BalloonBookingRescheduleStatus.Conflict, "这个预定刚刚被别的收银机改过了，已换成最新的，请再看一眼。")]
    [InlineData(BalloonBookingRescheduleStatus.Rejected, "刚才选的时间已经不到 30 分钟了，请重新选。")]
    public async Task Failed_reschedule_explains_why_and_prints_nothing(BalloonBookingRescheduleStatus status, string expected)
    {
        _service.RescheduleHandler = (booking, _) => new BalloonBookingRescheduleResult(status, booking);
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);
        var action = reminder.Action!;
        action.ChangeTimeCommand.Execute(null);
        action.Picker!.LaterCommand.Execute(null);
        await action.ConfirmRescheduleCommand.ExecuteAsync(null);
        Assert.Equal(expected, action.ErrorText);
        Assert.True(action.IsReschedule);
        Assert.Empty(_printer.Jobs);
    }

    [Fact]
    public void Open_panel_gives_way_to_a_sale_and_closes_when_another_till_handled_the_booking()
    {
        var reminder = Create();
        var booking = _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);
        _shell.IsSelling = true;
        reminder.Tick();
        Assert.Null(reminder.Action);
        Assert.True(reminder.IsStripVisible);
        _shell.IsSelling = false;
        reminder.Tick();
        // 弹回来的是提醒本身，不是上次开到一半的面板。
        Assert.True(reminder is { IsCardVisible: true, IsReminderVisible: true });

        reminder.CancelBookingCommand.Execute(null);
        _service.Add(booking with { Status = BalloonBookingStatuses.Completed, Revision = 2 });
        reminder.Tick();
        Assert.Null(reminder.Action);
        Assert.False(reminder.IsCardVisible);
    }

    // —— 和收银屏消息共处、开关、提示 ——

    [Fact]
    public void Waits_behind_an_open_store_message_and_appears_as_soon_as_it_closes()
    {
        _boards.Request(FloatingBoardOwner.ScreenMessage, FloatingBoardForm.Card);
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        Assert.False(reminder.IsCardVisible);
        Assert.False(reminder.IsStripVisible);
        _boards.Request(FloatingBoardOwner.ScreenMessage, FloatingBoardForm.None);
        Assert.True(reminder.IsCardVisible);
    }

    [Fact]
    public void Tells_which_till_acted_first_until_dismissed()
    {
        var reminder = Create();
        _service.Notice = new BalloonBookingNotice(
            1,
            BalloonBookingNoticeKind.Conflict,
            Booking(Now.AddHours(5)) with { UpdatedByDeviceCode = "POS_2" });
        reminder.Tick();
        Assert.True(reminder is { IsStripVisible: true, IsNotice: true, IsCardVisible: false });
        Assert.Equal("「Sarah Chen」的预定已经由 POS_2 先处理了，这台的操作没有生效。", reminder.StripBodyText);
        reminder.StripCommand.Execute(null);
        Assert.False(reminder.IsStripVisible);
    }

    [Fact]
    public void Switched_off_hides_everything_and_switching_on_shows_it_again()
    {
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        reminder.SnoozeCommand.Execute(null);
        _service.SetEnabled(false);
        reminder.Tick();
        Assert.True(reminder is { IsCardVisible: false, IsStripVisible: false, Action: null });
        _service.SetEnabled(true);
        reminder.Tick();
        Assert.True(reminder.IsCardVisible);
    }

    [Fact]
    public void English_till_uses_english_words()
    {
        _localization.SetCulture("en-US");
        var reminder = Create();
        _service.Add(Booking(Now.AddMinutes(57)));
        reminder.Tick();
        foreach (var text in new[] { reminder.TitleText, reminder.SubtitleText, reminder.PickupDayText, reminder.BookedByText, reminder.ItemsTitleText, reminder.Done.ButtonText })
        {
            Assert.DoesNotContain(text, character => character is >= '\u4e00' and <= '\u9fff');
            Assert.DoesNotContain("balloonBooking.", text, StringComparison.Ordinal);
        }
    }

    private BalloonReminderViewModel Create() => new(
        new BalloonBookingUiContext(
            _service,
            new FakeBalloonOrders(),
            _printer,
            _shell,
            new BalloonBookingText(_localization),
            _feedback,
            _clock,
            _timers),
        _boards,
        () => _isEditing);

    private void Advance(BalloonReminderViewModel reminder, TimeSpan elapsed)
    {
        _clock.Advance(elapsed);
        reminder.Tick();
    }

    private void AdvanceTimers(TimeSpan elapsed)
    {
        for (var step = TimeSpan.Zero; step < elapsed; step += TimeSpan.FromMilliseconds(50))
        {
            _clock.Advance(TimeSpan.FromMilliseconds(50));
            _timers.Advance(TimeSpan.FromMilliseconds(50));
        }
    }

    private void HoldDone(BalloonReminderViewModel reminder)
    {
        reminder.Done.BeginHold();
        AdvanceTimers(HoldToConfirmViewModel.HoldDuration);
        Assert.True(reminder.PendingWork.IsCompleted);
    }

    private static void Pick(BalloonBookingActionViewModel action, string reason) =>
        action.CancelReasons[BalloonBookingCancelReasons.All.ToList().IndexOf(reason)].PressCommand.Execute(null);

    private static BalloonOptionItem Hour(BalloonPickupPickerViewModel picker, string label) =>
        Assert.Single(picker.Hours, hour => hour.Label == label);
}
