using System.IO;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.BalloonBookings;
using Microsoft.Extensions.Time.Testing;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>两个入口、登记、选订单和预定列表：从总入口开始走真实的页面跳转，只替换存储、打印和主界面导航。</summary>
public sealed class BalloonBookingsViewModelTests
{
    // 布里斯班 2027-01-02 14:33。
    private static readonly DateTimeOffset Now = At("2027-01-02T04:33:00Z");

    private readonly FakeTimeProvider _clock = new(Now);
    private readonly ManualUiTimers _timers = new();
    private readonly FakeBalloonShell _shell = new();
    private readonly FakeBalloonPrinter _printer = new();
    private readonly FakeBalloonOrders _orders = new();
    private readonly RecordingUserFeedbackService _feedback = new();
    private readonly ResxLocalization _localization = new();
    private readonly PaymentSuccessViewModel _sale = new();
    private readonly Navigation _navigation = new();
    private readonly FakeBalloonBookingService _service;
    private readonly BalloonBookingsViewModel _root;

    public BalloonBookingsViewModelTests()
    {
        _service = new FakeBalloonBookingService(_clock);
        _root = new BalloonBookingsViewModel(
            _service,
            _orders,
            _printer,
            _shell,
            _localization,
            _feedback,
            new FloatingBoardCoordinator(),
            timers: _timers,
            timeProvider: _clock);
        _root.Attach(_navigation, _sale);
    }

    // —— 入口 ——

    [Fact]
    public async Task Paid_card_offers_booking_only_for_sales_with_balloons_and_then_shows_the_booking()
    {
        var plates = _orders.Add(Order(Now) with { Items = [SampleItems[1]] });
        await FinishSaleAsync(plates.OrderGuid);
        Assert.False(_root.IsSaleEntryVisible);

        var order = _orders.Add(Order(Now));
        await FinishSaleAsync(order.OrderGuid);
        Assert.True(_root.IsSaleEntryVisible);
        Assert.False(_root.IsSaleBooked);
        Assert.Equal("这一单有 2 件要充气，要预约取货时间吗？", _root.SaleMessageText);
        Assert.Equal("充气预定", _root.SaleButtonText);

        _root.SaleEntryCommand.Execute(null);
        var page = Assert.IsType<BalloonBookingRegisterViewModel>(_navigation.CurrentScreen);
        Fill(page);
        await page.ConfirmCommand.ExecuteAsync(null);
        // 从付款完成进来的，登记完回到那张卡片，接着收下一单。
        Assert.Equal("pos", _navigation.CurrentScreen);
        Assert.True(_root.IsSaleBooked);
        Assert.Equal("已预定充气：今天 5:07 PM · Tom", _root.SaleMessageText);
        Assert.Equal("查看预定", _root.SaleButtonText);

        _root.SaleEntryCommand.Execute(null);
        var list = Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen);
        Assert.Equal("Tom", list.Detail?.NameText);
        list.BackCommand.Execute(null);
        Assert.Equal("pos", _navigation.CurrentScreen);
    }

    [Fact]
    public async Task Refund_instalment_or_unreadable_sale_shows_no_button()
    {
        // 退货单、分期单在订单服务里就查不到。
        await FinishSaleAsync(Guid.NewGuid());
        Assert.False(_root.IsSaleEntryVisible);
        await FinishSaleAsync(null);
        Assert.False(_root.IsSaleEntryVisible);
    }

    [Fact]
    public async Task Button_appears_when_the_item_list_arrives_after_the_sale()
    {
        _service.InflationItems.Clear();
        var order = _orders.Add(Order(Now));
        await FinishSaleAsync(order.OrderGuid);
        Assert.False(_root.IsSaleEntryVisible);
        _service.InflationItems.Add("P-BALLOON");
        _service.Publish();
        await _root.PendingSaleLoad;
        Assert.True(_root.IsSaleEntryVisible);
    }

    [Fact]
    public void Special_products_badge_counts_today_and_anything_left_over()
    {
        _service.Add(Booking(Now.AddHours(1)));
        _service.Add(Booking(Now.AddDays(-1)));
        _service.Add(Booking(Now.AddDays(1)));
        _service.Add(Booking(Now.AddHours(2)) with { Status = BalloonBookingStatuses.Completed });
        Assert.True(_root.IsEntryVisible);
        Assert.Equal("2", _root.TodayPendingText);
        Assert.Equal("充气预定, 今天还有 2 个待充气", _root.EntryAccessibleText);
        for (var index = 0; index < 100; index++)
        {
            _service.Add(Booking(Now.AddMinutes(index)));
        }

        Assert.Equal("99+", _root.TodayPendingText);
    }

    [Fact]
    public async Task Switched_off_hides_both_entries_and_leaves_an_open_page()
    {
        var order = _orders.Add(Order(Now));
        await FinishSaleAsync(order.OrderGuid);
        _root.OpenListCommand.Execute(null);
        Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen);

        _service.SetEnabled(false);

        Assert.False(_root.IsEntryVisible);
        Assert.False(_root.IsSaleEntryVisible);
        Assert.Equal("pos", _navigation.CurrentScreen);
        _root.OpenListCommand.Execute(null);
        Assert.Equal("pos", _navigation.CurrentScreen);
        // 总部又打开：不用重启就回来。
        _service.SetEnabled(true);
        await _root.PendingSaleLoad;
        Assert.True(_root is { IsEntryVisible: true, IsSaleEntryVisible: true });
    }

    [Fact]
    public async Task Returning_a_sale_with_balloons_still_to_inflate_shows_one_line()
    {
        var booking = _service.Add(Booking(Now.AddHours(1)) with { CustomerName = "Tom" });
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        Assert.True(_root.HasReturnNotice);
        Assert.Equal("这张单有还没充的预定：今天 3:33 PM · Tom。退掉气球的话，记得把预定也取消。", _root.ReturnNoticeText);
        // 本机就有的不用再问服务器。
        Assert.Empty(_service.Searches);

        // 换了没有预定的单、离开退货页，都不再提醒。
        ShowReturn(Guid.NewGuid());
        _root.Tick();
        await _root.PendingReturnLookup;
        Assert.False(_root.HasReturnNotice);
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        Assert.True(_root.HasReturnNotice);
        _navigation.ShowPos();
        _root.Tick();
        Assert.False(_root.HasReturnNotice);

        ShowReturn(booking.OrderGuid);
        _root.Tick();
        _service.Add(booking with { Status = BalloonBookingStatuses.Completed });
        _root.Tick();
        Assert.False(_root.HasReturnNotice);
    }

    [Fact]
    public async Task Return_notice_asks_the_server_for_far_off_bookings_but_trusts_a_cancellation_made_here()
    {
        // 10 天后才取：本机只存 48 小时内的，要问服务器。
        var booking = Booking(Now.AddDays(10)) with { CustomerName = "Tom" };
        _service.SearchHandler = request =>
        {
            Assert.Equal((BalloonBookingStatuses.Pending, booking.OrderGuid), (request.Status, request.OrderGuid));
            return Task.FromResult(new BalloonBookingListDto([booking], false, Now));
        };
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        await _root.PendingReturnLookup;
        Assert.Contains("Tom", _root.ReturnNoticeText, StringComparison.Ordinal);
        _root.Tick();
        Assert.Single(_service.Searches);

        // 在这台刚取消、还没传上去：服务器仍当它待充气，以本机为准。
        _service.Add(booking with { Status = BalloonBookingStatuses.Cancelled }, BalloonBookingSyncState.Pending);
        _root.Tick();
        Assert.False(_root.HasReturnNotice);
    }

    [Fact]
    public async Task Return_notice_stays_quiet_when_offline_switched_off_or_the_answer_comes_too_late()
    {
        var booking = Booking(Now.AddDays(10));
        _service.SearchHandler = _ => Task.FromException<BalloonBookingListDto>(new IOException("offline"));
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        await _root.PendingReturnLookup;
        Assert.False(_root.HasReturnNotice);

        // 查到之前已经换了一张单：旧结果不能贴到新单上。
        var answer = new TaskCompletionSource<BalloonBookingListDto>();
        _service.SearchHandler = _ => answer.Task;
        ShowReturn(booking.OrderGuid);
        _navigation.ShowPos();
        _root.Tick();
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        var late = _root.PendingReturnLookup;
        _navigation.ShowPos();
        _root.Tick();
        answer.SetResult(new BalloonBookingListDto([booking], false, Now));
        await late;
        Assert.False(_root.HasReturnNotice);

        _service.Searches.Clear();
        _service.SetEnabled(false);
        ShowReturn(booking.OrderGuid);
        _root.Tick();
        await _root.PendingReturnLookup;
        Assert.False(_root.HasReturnNotice);
        Assert.Empty(_service.Searches);
    }

    // —— 登记 ——

    [Fact]
    public async Task Registration_needs_time_name_and_phone_and_prints_after_saving()
    {
        var order = _orders.Add(Order(Now));
        var page = await OpenRegisterAsync(order);
        Assert.False(page.ConfirmCommand.CanExecute(null));
        Assert.False(page.NextCommand.CanExecute(null));
        Assert.Equal(BalloonRegisterField.Pickup, page.ActiveField);

        Fill(page);
        Assert.Equal("0412 345 678", page.PhoneDisplayText);
        Assert.Equal(BalloonPillTone.Good, page.PhonePill?.Tone);
        page.NextCommand.Execute(null);
        Assert.Equal(BalloonRegisterField.Note, page.ActiveField);
        Assert.Single(page.NotePhrases, phrase => phrase.Label == "Pink ribbon").PressCommand.Execute(null);
        await page.ConfirmCommand.ExecuteAsync(null);

        var input = Assert.Single(_service.Registered);
        Assert.Equal(("Tom", "0412345678", "Pink ribbon"), (input.CustomerName, input.CustomerPhone, input.Note));
        // 精确到分钟：布里斯班 17:07。
        Assert.Equal(At("2027-01-02T07:07:00Z"), input.PickupAt);
        Assert.Equal(Amy, input.Cashier);
        Assert.Same(order, input.Order);
        var job = Assert.Single(_printer.Jobs);
        Assert.Equal((order.SoldAt, false), (job.SoldAt, job.IsReprint));
        Assert.Equal("pos", _navigation.CurrentScreen);
    }

    [Fact]
    public async Task Minute_entry_takes_zero_to_fifty_nine_and_ten_minute_steps_move_it()
    {
        var page = await OpenRegisterAsync();
        var picker = page.Picker;
        // 3 PM 以前的都不到 30 分钟。
        Assert.False(Hour(picker, "2 PM").IsEnabled);
        Hour(picker, "3 PM").PressCommand.Execute(null);
        // 最早 3:03，先选中 5 分一格里最早能选的。
        Assert.Equal("今天 3:05 PM", picker.ValueText);
        Assert.False(picker.EarlierCommand.CanExecute(null));
        picker.LaterCommand.Execute(null);
        Assert.Equal("今天 3:15 PM", picker.ValueText);
        Assert.Equal(("其他", false), (picker.OtherMinute.Label, picker.OtherMinute.IsSelected));

        picker.OtherMinute.PressCommand.Execute(null);
        Assert.Equal(("3:", "15", "PM"), (picker.MinuteEntryHourText, picker.MinuteEntryText, picker.MinuteEntryPeriodText));
        // 第一次按数字从头输入；超过 59 的按键不收。
        PressMinute(picker, "0", "2");
        Assert.Equal("02", picker.MinuteEntryText);
        Assert.True(picker.IsMinuteEntryInvalid);
        Assert.False(picker.ConfirmMinuteCommand.CanExecute(null));
        PressMinute(picker, "clear", "5", "9", "9");
        Assert.Equal("59", picker.MinuteEntryText);
        PressMinute(picker, "clear", "7", "5");
        Assert.Equal("7", picker.MinuteEntryText);
        picker.ConfirmMinuteCommand.Execute(null);
        Assert.False(picker.IsEnteringMinute);
        Assert.Equal("今天 3:07 PM", picker.ValueText);
        Assert.Equal("34 分钟后", picker.AfterText);
        // 不在 5 分格上的分钟写在「其他」上。
        Assert.Equal(("07", true), (picker.OtherMinute.Label, picker.OtherMinute.IsSelected));
        picker.LaterCommand.Execute(null);
        Assert.Equal(("今天 3:17 PM", "17"), (picker.ValueText, picker.OtherMinute.Label));
    }

    [Fact]
    public async Task Failed_print_keeps_the_page_and_says_the_booking_is_saved()
    {
        _printer.Succeeds = false;
        _service.RegisterHandler = input => Task.FromResult(
            new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.Saved, _service.Save(input), Synced: false));
        var page = await OpenRegisterAsync();
        Fill(page);
        await page.ConfirmCommand.ExecuteAsync(null);
        Assert.Same(page, _navigation.CurrentScreen);
        Assert.True(page is { IsNotPrinted: true, IsSavedOfflineVisible: true, IsEditable: false, IsBusy: false });
        Assert.Equal("今天 5:07 PM · Tom", page.SavedBookingText);
        // 已经存好了：不能退回去改，也不能再存一次。
        Assert.False(page.BackCommand.CanExecute(null));
        Assert.False(page.ConfirmCommand.CanExecute(null));

        _printer.Succeeds = true;
        await page.PrintAgainCommand.ExecuteAsync(null);
        Assert.Equal("pos", _navigation.CurrentScreen);
        Assert.Single(_service.Registered);
        Assert.Equal(2, _printer.Jobs.Count);
    }

    [Fact]
    public async Task Refusals_stay_on_the_page_with_the_form_intact()
    {
        var page = await OpenRegisterAsync();
        Fill(page);
        var existing = Booking(Now.AddMinutes(57));
        var answers = new Queue<Func<Task<BalloonBookingRegisterResult>>>(
        [
            () => Task.FromResult(new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.AlreadyBooked, existing)),
            () => Task.FromResult(new BalloonBookingRegisterResult(BalloonBookingRegisterStatus.Rejected, null)),
            () => Task.FromException<BalloonBookingRegisterResult>(new IOException("disk"))
        ]);
        _service.RegisterHandler = _ => answers.Dequeue()();
        foreach (var expected in new[]
                 {
                     "这一单已经登记过了：今天 3:30 PM · Sarah Chen",
                     "服务器没有收下这个预定，请核对取货时间和电话后再试。",
                     "没有存上，请再试一次。"
                 })
        {
            await page.ConfirmCommand.ExecuteAsync(null);
            Assert.Equal(expected, page.ErrorText);
            Assert.True(page.IsEditable);
        }

        _shell.CurrentCashier = null;
        await page.ConfirmCommand.ExecuteAsync(null);
        Assert.Equal("要先登录收银员才能操作。", page.ErrorText);
        Assert.Equal("Tom", page.NameKeyboard.Value);
        Assert.Empty(_printer.Jobs);
        Assert.Same(page, _navigation.CurrentScreen);
    }

    [Fact]
    public async Task Taking_too_long_goes_back_to_choosing_the_time()
    {
        var page = await OpenRegisterAsync();
        Fill(page);
        _clock.Advance(TimeSpan.FromHours(3));
        await page.ConfirmCommand.ExecuteAsync(null);
        Assert.Empty(_service.Registered);
        Assert.Equal(BalloonRegisterField.Pickup, page.ActiveField);
        Assert.Equal("刚才选的时间已经不到 30 分钟了，请重新选。", page.ErrorText);
        Assert.False(page.Picker.HasValue);
        Assert.Equal("Tom", page.NameKeyboard.Value);
    }

    [Fact]
    public async Task Leaving_the_page_while_printing_does_not_pull_the_cashier_back()
    {
        var gate = new TaskCompletionSource();
        _printer.Gate = gate.Task;
        var page = await OpenRegisterAsync();
        Fill(page);
        var confirming = page.ConfirmCommand.ExecuteAsync(null);
        Assert.True(page.IsBusy);
        _navigation.Show("returns");
        gate.SetResult();
        await confirming;
        Assert.Equal("returns", _navigation.CurrentScreen);
    }

    [Fact]
    public async Task Reminder_waits_as_a_strip_while_registering_and_opens_when_done()
    {
        var page = await OpenRegisterAsync();
        _service.Add(Booking(Now.AddMinutes(57)));
        _root.Tick();
        Assert.True(_root.Reminder is { IsStripVisible: true, IsCardVisible: false });
        Fill(page);
        await page.ConfirmCommand.ExecuteAsync(null);
        _root.Tick();
        Assert.True(_root.Reminder.IsCardVisible);
    }

    [Fact]
    public async Task Signed_out_till_shows_the_card_even_over_a_half_filled_form()
    {
        await OpenRegisterAsync();
        _shell.CurrentCashier = null;
        _service.Add(Booking(Now.AddMinutes(57)));
        _root.Tick();
        Assert.True(_root.Reminder.IsCardVisible);
    }

    // —— 选订单 ——

    [Fact]
    public async Task Picker_opens_a_sale_by_tap_or_receipt_and_explains_every_miss()
    {
        var booked = _orders.Add(Order(Now.AddHours(-2)));
        _service.Add(Booking(Now.AddMinutes(57)) with { OrderGuid = booked.OrderGuid });
        var free = _orders.Add(Order(Now.AddHours(-1)));
        var picker = await OpenPickerAsync();
        Assert.Equal([free.OrderNo, booked.OrderNo], picker.Orders.Select(row => row.OrderNo));
        Assert.Equal([false, true], picker.Orders.Select(row => row.IsBooked));
        Assert.False(picker.Orders[1].PickCommand.CanExecute(null));
        Assert.Equal(("Bouquet ×2", "$44.97", "1:33 PM"), (picker.Orders[0].ItemsText, picker.Orders[0].AmountText, picker.Orders[0].TimeText));

        var answers = new Queue<BalloonBookingOrderLookup>(
        [
            new(BalloonBookingOrderLookupStatus.NotFound),
            new(BalloonBookingOrderLookupStatus.Offline),
            new(BalloonBookingOrderLookupStatus.Found, booked),
            new(BalloonBookingOrderLookupStatus.Found, free)
        ]);
        _orders.Lookup = _ => Task.FromResult(answers.Dequeue());
        foreach (var expected in new[]
                 {
                     "没找到这张小票。请确认是本店的小票，再扫一次。",
                     "这台机器上没有这张单，又连不上服务器。请到收这一单的收银机上登记。",
                     "这一单已经登记过了：今天 3:30 PM · Sarah Chen"
                 })
        {
            await ScanAsync(picker, "6E0F13AB");
            Assert.Equal(expected, picker.MessageText);
        }

        Assert.Same(picker, _navigation.CurrentScreen);
        await ScanAsync(picker, "6E0F13AB");
        var page = Assert.IsType<BalloonBookingRegisterViewModel>(_navigation.CurrentScreen);
        // 返回回到选订单，登记完回到列表并选中刚登记的那一个。
        page.BackCommand.Execute(null);
        var again = Assert.IsType<BalloonBookingOrderPickerViewModel>(_navigation.CurrentScreen);
        await again.PendingLoad;
        again.Orders[0].PickCommand.Execute(null);
        page = Assert.IsType<BalloonBookingRegisterViewModel>(_navigation.CurrentScreen);
        Fill(page);
        await page.ConfirmCommand.ExecuteAsync(null);
        Assert.Equal("Tom", Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen).Detail?.NameText);
    }

    [Fact]
    public async Task Only_the_last_of_two_quick_scans_counts_and_login_codes_are_never_looked_up()
    {
        var first = new TaskCompletionSource<BalloonBookingOrderLookup>();
        var wanted = _orders.Add(Order(Now));
        var codes = new List<string>();
        _orders.Lookup = code =>
        {
            codes.Add(code);
            return code == "AAAAAAAA"
                ? first.Task
                : Task.FromResult(new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.NotFound));
        };
        var picker = await OpenPickerAsync();
        picker.ProcessScannerBarcode("AAAAAAAA", string.Empty, "test");
        var slow = picker.PendingLookup;
        Assert.True(picker.IsSearching);
        await ScanAsync(picker, "BBBBBBBB");
        first.SetResult(new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.Found, wanted));
        await slow;
        // 先扫的那张结果回来得晚：不能突然跳到另一张单。
        Assert.Same(picker, _navigation.CurrentScreen);
        Assert.False(picker.IsSearching);
        Assert.Equal(["AAAAAAAA", "BBBBBBBB"], codes);
        Assert.True(picker.ProcessScannerBarcode("  ", string.Empty, "test"));
        Assert.Equal(2, codes.Count);
    }

    [Fact]
    public async Task Picker_result_that_arrives_after_leaving_does_not_navigate()
    {
        var pending = new TaskCompletionSource<BalloonBookingOrderLookup>();
        _orders.Lookup = _ => pending.Task;
        var picker = await OpenPickerAsync();
        picker.ProcessScannerBarcode("6E0F13AB", string.Empty, "test");
        _navigation.Show("returns");
        pending.SetResult(new BalloonBookingOrderLookup(BalloonBookingOrderLookupStatus.Found, Order(Now)));
        await picker.PendingLookup;
        Assert.Equal("returns", _navigation.CurrentScreen);
    }

    // —— 预定列表 ——

    [Fact]
    public async Task List_groups_by_day_and_shows_the_selected_booking()
    {
        var today = _service.Add(Booking(Now.AddMinutes(57)));
        var later = _service.Add(Booking(Now.AddDays(1)) with { CustomerName = "Emma Wilson" });
        var list = await OpenListAsync();
        Assert.Equal(
            ["今天 1月2日 周六 · 1", "以后 · 1"],
            list.ListItems.OfType<BalloonListHeader>().Select(header => header.Text));
        Assert.Equal(("待充气", "2"), (list.Tabs[0].Label, list.Tabs[0].Note));
        Assert.Equal("Sarah Chen", list.Detail?.NameText);
        Assert.Contains(list.Detail!.Facts, fact => fact is { Label: "下次提醒", Value: "今天 3:00 PM" });
        Assert.Contains(list.Detail.Facts, fact => fact is { Label: "订单", Value: "6E0F13AB · $44.97" });
        Row(list, "Emma Wilson").SelectCommand.Execute(null);
        Assert.Equal("Emma Wilson", list.Detail?.NameText);
        Assert.True(Row(list, "Emma Wilson").IsSelected);
        Assert.False(Row(list, "Sarah Chen").IsSelected);
        // 别的收银机处理掉选中的那个：换成剩下的，不留着旧明细。
        _service.Remove(later);
        await list.PendingSearch;
        Assert.Equal(today.BookingGuid, list.Detail?.Record.Booking.BookingGuid);
        list.NewCommand.Execute(null);
        Assert.IsType<BalloonBookingOrderPickerViewModel>(_navigation.CurrentScreen);
    }

    [Fact]
    public async Task Search_waits_for_typing_to_pause_and_offline_shows_this_tills_copy()
    {
        _service.Add(Booking(Now.AddMinutes(57)));
        _service.Add(Booking(Now.AddDays(1)) with { CustomerName = "Emma Wilson" });
        _service.SearchHandler = _ => Task.FromException<BalloonBookingListDto>(new IOException("offline"));
        var list = await OpenListAsync();
        Assert.True(list.IsOffline);
        Assert.Equal(2, Rows(list).Count);

        foreach (var key in "emma")
        {
            list.Keyboard.KeyCommand.Execute(key.ToString());
        }

        Assert.Equal("Emma", list.Keyword, ignoreCase: true);
        _timers.Advance(BalloonBookingListViewModel.SearchDelay - TimeSpan.FromMilliseconds(50));
        Assert.Single(_service.Searches);
        _timers.Advance(TimeSpan.FromMilliseconds(50));
        await list.PendingSearch;
        Assert.Equal(2, _service.Searches.Count);
        Assert.Equal("emma", _service.Searches[^1].Keyword, ignoreCase: true);
        Assert.Equal("Emma Wilson", Assert.Single(Rows(list)).NameText);

        _service.SearchHandler = _ => Task.FromResult(new BalloonBookingListDto([], false, Now));
        list.RetryCommand.Execute(null);
        await list.PendingSearch;
        Assert.False(list.IsOffline);
        Assert.Equal("没有找到。", list.EmptyText);
        list.ClearKeywordCommand.Execute(null);
        Assert.Equal(string.Empty, list.Keyboard.Value);
    }

    [Fact]
    public async Task Slow_search_from_another_tab_never_replaces_the_current_one()
    {
        var pending = new TaskCompletionSource<BalloonBookingListDto>();
        var done = Booking(Now.AddHours(-1)) with { Status = BalloonBookingStatuses.Completed, CustomerName = "Done" };
        _service.SearchHandler = request => request.Status == BalloonBookingStatuses.Pending
            ? pending.Task
            : Task.FromResult(new BalloonBookingListDto([done], true, Now));
        _root.OpenListCommand.Execute(null);
        var list = Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen);
        var slow = list.PendingSearch;
        Assert.Equal("正在读取…", list.EmptyText);
        list.Tabs[1].PressCommand.Execute(null);
        await list.PendingSearch;
        pending.SetResult(new BalloonBookingListDto([Booking(Now.AddMinutes(57))], false, Now));
        await slow;
        Assert.Equal("Done", Assert.Single(Rows(list)).NameText);
        Assert.Equal("只显示前 1 条，用搜索找其他的。", list.MoreText);
    }

    [Fact]
    public async Task Done_reopen_and_reprint_work_from_the_detail_pane()
    {
        _service.Add(Booking(Now.AddMinutes(57)));
        var list = await OpenListAsync();
        var detail = list.Detail!;
        _printer.Succeeds = false;
        detail.ReprintCommand.Execute(null);
        await detail.PendingWork;
        Assert.Equal(("没有打印出来，请看一下打印机再试。", true), (detail.FeedbackText, detail.IsFeedbackBad));
        Assert.True(Assert.Single(_printer.Jobs).IsReprint);
        _printer.Succeeds = true;
        detail.ReprintCommand.Execute(null);
        await detail.PendingWork;
        Assert.Equal(("已打印 2 联。", false), (detail.FeedbackText, detail.IsFeedbackBad));

        detail.Done.BeginHold();
        AdvanceTimers(HoldToConfirmViewModel.HoldDuration);
        await detail.PendingWork;
        await list.PendingSearch;
        Assert.Equal("没有待充气的预定。", list.EmptyText);
        Assert.Null(list.Detail);
        Assert.Equal(["reprint:Amy", "reprint:Amy", "complete:Amy"], _service.Actions);

        var completed = Booking(Now.AddHours(-1)) with { Status = BalloonBookingStatuses.Completed };
        _service.SearchHandler = request => Task.FromResult(new BalloonBookingListDto(
            request.Status == BalloonBookingStatuses.Completed && !_service.Actions.Contains("reopen:Amy") ? [completed] : [],
            false,
            Now));
        list.Tabs[1].PressCommand.Execute(null);
        await list.PendingSearch;
        Assert.True(list.Detail is { IsCompleted: true, IsPending: false, CanReprint: true });
        list.Detail!.ReopenCommand.Execute(null);
        await list.PendingSearch;
        Assert.Contains("reopen:Amy", _service.Actions);
        Assert.Equal("最近没有已充好的预定。", list.EmptyText);
    }

    [Fact]
    public async Task Open_cancel_or_change_panel_keeps_the_reminder_down_to_a_strip()
    {
        _service.Add(Booking(Now.AddMinutes(57)));
        var list = await OpenListAsync();
        list.Detail!.CancelBookingCommand.Execute(null);
        _root.Tick();
        Assert.True(_root.Reminder is { IsStripVisible: true, IsCardVisible: false });
        list.Action!.CloseCommand.Execute(null);
        _root.Tick();
        Assert.True(_root.Reminder.IsCardVisible);

        list.Detail.ChangeTimeCommand.Execute(null);
        var action = list.Action!;
        Assert.True(action.IsReschedule);
        action.Picker!.LaterCommand.Execute(null);
        await action.ConfirmRescheduleCommand.ExecuteAsync(null);
        Assert.Null(list.Action);
        Assert.Equal("3:40 PM", list.Detail?.PickupClockText);
        Assert.False(Assert.Single(_printer.Jobs).IsReprint);
    }

    [Fact]
    public async Task View_booking_opens_the_tab_the_booking_is_in()
    {
        var order = _orders.Add(Order(Now));
        _service.Add(Booking(Now.AddMinutes(57)));
        _service.Add(Booking(Now.AddHours(3)) with
        {
            OrderGuid = order.OrderGuid,
            CustomerName = "Emma Wilson",
            Status = BalloonBookingStatuses.Completed
        });
        await FinishSaleAsync(order.OrderGuid);
        _root.SaleEntryCommand.Execute(null);
        var list = Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen);
        await list.PendingSearch;
        Assert.True(list.Tabs[1].IsSelected);
        Assert.Equal("Emma Wilson", list.Detail?.NameText);
    }

    [Fact]
    public async Task Unsent_and_refused_bookings_are_marked_and_purged_ones_have_no_blank_name()
    {
        _service.Add(Booking(Now.AddMinutes(57)) with { CustomerName = "Ann" }, BalloonBookingSyncState.Pending);
        _service.Add(Booking(Now.AddMinutes(58)) with { CustomerName = "Ben" }, BalloonBookingSyncState.Rejected);
        _service.Add(Booking(Now.AddMinutes(-9)) with { CustomerName = string.Empty });
        var list = await OpenListAsync();
        Assert.Equal(new BalloonPill("未同步", BalloonPillTone.Warning), Row(list, "Ann").State);
        Assert.Equal(new BalloonPill("没传上去", BalloonPillTone.Danger), Row(list, "Ben").State);
        Assert.Equal(
            new BalloonPill("已过 9 分钟", BalloonPillTone.Danger),
            Row(list, "已过 90 天，姓名和电话已清除").State);
    }

    // —— 节拍和语言 ——

    [Fact]
    public void Fault_in_one_tick_is_logged_and_the_next_tick_carries_on()
    {
        _root.Start();
        _service.Add(Booking(Now.AddMinutes(57)));
        _localization.SetCulture("en-US");
        _clock.Advance(TimeSpan.FromSeconds(1));
        _timers.Advance(TimeSpan.FromSeconds(1));
        Assert.True(_root.Reminder.IsCardVisible);
        Assert.StartsWith("Balloon", _root.Reminder.TitleText, StringComparison.Ordinal);
        Assert.Equal(1, _service.LoadCount);
        _root.Dispose();
        Assert.Equal(0, _timers.Running);
        // 收银程序关闭以后，后台还在补传也不会再碰界面。
        _service.Remove(_service.Snapshot.Records[0].Booking);
        Assert.True(_root.Reminder.IsCardVisible);
    }

    private static void Fill(BalloonBookingRegisterViewModel page)
    {
        // 今天 5 点 07 分：5 分一格的没有，用「其他」。
        Hour(page.Picker, "5 PM").PressCommand.Execute(null);
        page.Picker.OtherMinute.PressCommand.Execute(null);
        PressMinute(page.Picker, "0", "7");
        page.Picker.ConfirmMinuteCommand.Execute(null);
        page.NextCommand.Execute(null);
        foreach (var letter in "TOM")
        {
            // 首字母自动大写，后面自动小写：按的是同一排键。
            page.NameKeyboard.TopRow.Concat(page.NameKeyboard.MiddleRow).Concat(page.NameKeyboard.BottomRow)
                .Single(key => char.ToUpperInvariant(key.Label[0]) == letter)
                .PressCommand.Execute(null);
        }

        page.NextCommand.Execute(null);
        foreach (var digit in "0412345678")
        {
            page.PhoneKeyCommand.Execute(digit.ToString());
        }
    }

    private static BalloonOptionItem Hour(BalloonPickupPickerViewModel picker, string label) =>
        Assert.Single(picker.Hours, hour => hour.Label == label);

    private static void PressMinute(BalloonPickupPickerViewModel picker, params string[] keys)
    {
        foreach (var key in keys)
        {
            picker.MinuteKeyCommand.Execute(key);
        }
    }

    private static IReadOnlyList<BalloonListRow> Rows(BalloonBookingListViewModel list) =>
        list.ListItems.OfType<BalloonListRow>().ToList();

    private static BalloonListRow Row(BalloonBookingListViewModel list, string name) =>
        Assert.Single(Rows(list), row => row.NameText == name);

    /// <summary>退货页上查到了这张单。</summary>
    private void ShowReturn(Guid orderGuid)
    {
        // 查单走不到这里：只往页面上放一行查到的商品。
        var page = new ReceiptReturnsViewModel(
            null!,
            new PosSessionState("HB POS", "S001", "Main Store", "POS-01", "C01", "Alice", true, 0),
            () => { });
        var line = new ReceiptReturnOrderLine(Guid.NewGuid(), "foil", null, "86CM NUMBER FOIL", "B86", "B86", 2m, 8m, 16m, 0m);
        page.OrderLines.Add(new ReceiptReturnOrderLineViewModel(
            new ReceiptReturnOrder(orderGuid, "S001", "POS-01", "Alice", Now, 16m, [line], [], []),
            line,
            string.Empty));
        _navigation.Show(page);
    }

    private Task FinishSaleAsync(Guid? orderGuid)
    {
        _sale.TransactionId = orderGuid;
        return _root.PendingSaleLoad;
    }

    private async Task<BalloonBookingRegisterViewModel> OpenRegisterAsync(BalloonBookingOrder? order = null)
    {
        order ??= _orders.Add(Order(Now));
        await FinishSaleAsync(order.OrderGuid);
        _root.SaleEntryCommand.Execute(null);
        return Assert.IsType<BalloonBookingRegisterViewModel>(_navigation.CurrentScreen);
    }

    private async Task<BalloonBookingListViewModel> OpenListAsync()
    {
        _root.OpenListCommand.Execute(null);
        var list = Assert.IsType<BalloonBookingListViewModel>(_navigation.CurrentScreen);
        await list.PendingSearch;
        return list;
    }

    private async Task<BalloonBookingOrderPickerViewModel> OpenPickerAsync()
    {
        (await OpenListAsync()).NewCommand.Execute(null);
        var picker = Assert.IsType<BalloonBookingOrderPickerViewModel>(_navigation.CurrentScreen);
        await picker.PendingLoad;
        return picker;
    }

    private static Task ScanAsync(BalloonBookingOrderPickerViewModel picker, string code)
    {
        picker.ProcessScannerBarcode(code, string.Empty, "test");
        return picker.PendingLookup;
    }

    private void AdvanceTimers(TimeSpan elapsed)
    {
        for (var step = TimeSpan.Zero; step < elapsed; step += TimeSpan.FromMilliseconds(50))
        {
            _clock.Advance(TimeSpan.FromMilliseconds(50));
            _timers.Advance(TimeSpan.FromMilliseconds(50));
        }
    }

    private sealed class Navigation : IBalloonBookingNavigation
    {
        public object? CurrentScreen { get; private set; } = "pos";

        public void Show(object screen) => CurrentScreen = screen;

        public void ShowPos() => CurrentScreen = "pos";

        public void ShowSpecialProducts() => CurrentScreen = "special-products";
    }
}
