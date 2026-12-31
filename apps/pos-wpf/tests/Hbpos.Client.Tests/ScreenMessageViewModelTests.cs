using System.ComponentModel;
using System.Globalization;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.ScreenMessages;
using Microsoft.Extensions.Time.Testing;

namespace Hbpos.Client.Tests;

/// <summary>
/// 收银屏消息界面状态：轮询结果怎么变成卡片 / 消息条、卡片上的文字、按住 2 秒确认、确认回执带什么、
/// 网络失败怎么提示、图片下载状态与看大图。显示规则本身的用例在 <see cref="ScreenMessageBoardTests"/>。
/// </summary>
public sealed class ScreenMessageViewModelTests
{
    // 本机时区固定为 UTC+10：04:05 UTC 发送的消息在卡片上显示 14:05。
    private static readonly DateTimeOffset SentAt = new(2026, 12, 9, 4, 5, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Now = SentAt.AddMinutes(3);

    // ---- 拉取 ----

    [Fact]
    public async Task New_message_while_idle_shows_the_card_with_its_texts_and_plays_one_sound()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.True(vm.IsCardVisible);
        Assert.False(vm.IsStripVisible);
        Assert.Equal("Sean（总部）发给本店全部收银设备", vm.SubtitleText);
        Assert.Equal("14:05", vm.SentTimeText);
        Assert.Equal("3 分钟前", vm.AgeText);
        Assert.Equal("后门有货到，请留一个人收货。", vm.BodyText);
        Assert.Equal("按住 2 秒，确认已看到", vm.HoldButtonText);
        Assert.False(vm.IsUrgent);
        Assert.False(vm.HasQueue);
        Assert.False(vm.HasImages);
        Assert.Equal([UserFeedbackCue.Download], harness.Feedback.Cues);
    }

    [Fact]
    public async Task Message_for_selected_tills_says_it_was_sent_to_this_till()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { TargetAllDevices = false, IsUrgent = true });

        await harness.ViewModel.PollAsync();

        Assert.Equal("Sean（总部）发给这台收银设备", harness.ViewModel.SubtitleText);
        Assert.True(harness.ViewModel.IsUrgent);
    }

    [Fact]
    public async Task Several_messages_show_one_of_n_and_the_next_one_appears_after_confirming()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"), Message("m2") with { Body = "第二条" });
        await harness.ViewModel.PollAsync();
        Assert.True(harness.ViewModel.HasQueue);
        Assert.Equal("1 / 2", harness.ViewModel.QueueText);

        await harness.HoldUntilConfirmedAsync();

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.Equal("第二条", harness.ViewModel.BodyText);
        Assert.False(harness.ViewModel.HasQueue);
        Assert.Equal("m1", Assert.Single(harness.Service.AckCalls).MessageId);
    }

    [Fact]
    public async Task New_message_during_a_sale_shows_the_strip_with_sender_time_images_and_waiting_time()
    {
        var harness = new Harness();
        harness.Shell.IsIdle = false;
        harness.Service.EnqueueList(Message("m1") with
        {
            Body = "第一行\r\n第二行",
            CreatedAtUtc = Now.AddMinutes(-12),
            Images = [Image("i1"), Image("i2")]
        });

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.False(vm.IsCardVisible);
        Assert.True(vm.IsStripVisible);
        Assert.Equal("Sean（总部） 13:56", vm.StripSenderText);
        Assert.Equal("第一行 第二行", vm.StripBodyText);
        Assert.Equal("2 张图 · 12 分钟没人确认", vm.StripStatusText);
        Assert.Equal([UserFeedbackCue.Download], harness.Feedback.Cues);
    }

    [Fact]
    public async Task Failed_poll_keeps_what_is_already_on_screen()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        harness.Service.EnqueueFailure(new HttpRequestException("offline"));

        await Assert.ThrowsAsync<HttpRequestException>(() => harness.ViewModel.PollAsync());

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.Equal("后门有货到，请留一个人收货。", harness.ViewModel.BodyText);
    }

    [Fact]
    public async Task Unchanged_poll_and_unauthorised_device_leave_the_screen_alone()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.Service.EnqueueUnchanged();
        await harness.ViewModel.PollAsync();
        harness.Service.EnqueueSkipped();
        await harness.ViewModel.PollAsync();

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.Single(harness.Feedback.Cues);
    }

    [Fact]
    public async Task Message_missing_from_the_next_list_disappears_without_a_sound()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.Service.EnqueueList();
        await harness.ViewModel.PollAsync();

        Assert.False(harness.ViewModel.IsCardVisible);
        Assert.False(harness.ViewModel.IsStripVisible);
        Assert.Single(harness.Feedback.Cues);
    }

    [Fact]
    public async Task Age_follows_the_server_clock_when_the_till_clock_is_wrong()
    {
        var harness = new Harness();
        // 收银机时钟慢了 10 分钟：服务器时间才是准的。
        harness.Service.EnqueueList(serverTimeUtc: Now.AddMinutes(10), Message("m1"));

        await harness.ViewModel.PollAsync();

        Assert.Equal("13 分钟前", harness.ViewModel.AgeText);
    }

    // ---- 两种形态 ----

    [Fact]
    public async Task Serve_first_shrinks_to_the_strip_and_tapping_the_strip_expands_again()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.ViewModel.MinimizeCommand.Execute(null);
        Assert.False(harness.ViewModel.IsCardVisible);
        Assert.True(harness.ViewModel.IsStripVisible);
        Assert.Equal(1, harness.ViewModel.CurrentMinimizeCount);

        harness.ViewModel.ExpandCommand.Execute(null);
        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.False(harness.ViewModel.IsStripVisible);
    }

    [Fact]
    public async Task Strip_does_not_expand_over_a_card_payment()
    {
        var harness = new Harness();
        harness.Shell.IsIdle = false;
        harness.Shell.IsCardPaymentInProgress = true;
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.ViewModel.ExpandCommand.Execute(null);

        Assert.True(harness.ViewModel.IsStripVisible);
        Assert.False(harness.ViewModel.IsCardVisible);
    }

    [Fact]
    public async Task Scanning_the_first_item_turns_the_card_into_the_strip_at_once()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.Shell.IsIdle = false;
        harness.Shell.RaiseActivityChanged();

        Assert.True(harness.ViewModel.IsStripVisible);
        Assert.Equal(0, harness.ViewModel.CurrentMinimizeCount);
    }

    [Fact]
    public async Task When_a_sale_ends_the_card_opens_with_that_sale_on_top_and_gives_way_to_the_next_scan()
    {
        var harness = new Harness();
        harness.Shell.IsIdle = false;
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        Assert.True(harness.ViewModel.IsStripVisible);
        Assert.False(harness.ViewModel.HasCompletedSale);

        // 付款完成：收银主页显示刚收完的那一单，购物车清空触发一次推进。
        var sale = new PaymentSuccessViewModel();
        harness.Shell.CompletedSale = sale;
        harness.Shell.IsIdle = true;
        harness.Shell.RaiseActivityChanged();

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.Same(sale, harness.ViewModel.CompletedSale);
        Assert.True(harness.ViewModel.HasCompletedSale);
        Assert.Single(harness.Feedback.Cues);

        // 扫下一位顾客的第一件商品：卡片让开，刚收那单也跟着收起。
        harness.Shell.CompletedSale = null;
        harness.Shell.IsIdle = false;
        harness.Shell.RaiseActivityChanged();

        Assert.True(harness.ViewModel.IsStripVisible);
        Assert.Null(harness.ViewModel.CompletedSale);
        Assert.Equal(0, harness.ViewModel.CurrentMinimizeCount);
    }

    [Fact]
    public async Task Strip_turns_back_into_the_card_after_thirty_idle_seconds_without_a_sound()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        harness.ViewModel.MinimizeCommand.Execute(null);

        harness.Advance(TimeSpan.FromSeconds(29));
        harness.ViewModel.Tick();
        Assert.True(harness.ViewModel.IsStripVisible);

        harness.Advance(TimeSpan.FromSeconds(1));
        harness.ViewModel.Tick();

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.Single(harness.Feedback.Cues);
    }

    [Fact]
    public async Task Urgent_message_sounds_every_minute_but_not_during_a_card_payment()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { IsUrgent = true });
        await harness.ViewModel.PollAsync();
        Assert.Single(harness.Feedback.Cues);

        harness.Advance(TimeSpan.FromSeconds(60));
        harness.ViewModel.Tick();
        Assert.Equal(2, harness.Feedback.Cues.Count);

        harness.Shell.IsIdle = false;
        harness.Shell.IsCardPaymentInProgress = true;
        harness.Advance(TimeSpan.FromSeconds(60));
        harness.ViewModel.Tick();
        Assert.Equal(2, harness.Feedback.Cues.Count);

        harness.Shell.IsCardPaymentInProgress = false;
        harness.ViewModel.Tick();
        Assert.Equal(3, harness.Feedback.Cues.Count);
    }

    // ---- 按住 2 秒确认 ----

    [Fact]
    public async Task Letting_go_early_resets_the_button_and_sends_nothing()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        vm.BeginHold();
        Assert.True(vm.IsHolding);
        Assert.Equal("继续按住…", vm.HoldButtonText);

        harness.Advance(TimeSpan.FromSeconds(1));
        vm.AdvanceHold();
        Assert.Equal(0.5, vm.HoldProgress, precision: 3);

        harness.Advance(TimeSpan.FromMilliseconds(990));
        vm.AdvanceHold();
        Assert.True(vm.IsHolding);

        vm.CancelHold();

        Assert.False(vm.IsHolding);
        Assert.Equal(0, vm.HoldProgress);
        Assert.Equal("按住 2 秒，确认已看到", vm.HoldButtonText);
        Assert.Empty(harness.Service.AckCalls);

        // 松手之后时间再走也不会补发。
        harness.Advance(TimeSpan.FromSeconds(5));
        vm.AdvanceHold();
        Assert.Empty(harness.Service.AckCalls);
        Assert.True(vm.IsCardVisible);
    }

    [Fact]
    public async Task Holding_for_two_seconds_confirms_with_cashier_minimise_count_and_removes_the_card()
    {
        var harness = new Harness();
        harness.Shell.CurrentCashier = new ScreenMessageCashier("C007", "Jason");
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        harness.ViewModel.MinimizeCommand.Execute(null);
        harness.ViewModel.ExpandCommand.Execute(null);

        await harness.HoldUntilConfirmedAsync();

        var call = Assert.Single(harness.Service.AckCalls);
        Assert.Equal("m1", call.MessageId);
        Assert.Equal("C007", call.CashierId);
        Assert.Equal("Jason", call.CashierName);
        Assert.Equal(1, call.MinimizeCount);
        Assert.False(harness.ViewModel.IsCardVisible);
        Assert.False(harness.ViewModel.IsStripVisible);
        Assert.False(harness.ViewModel.IsAckFailed);
    }

    [Fact]
    public async Task Confirming_on_the_login_page_sends_no_cashier()
    {
        var harness = new Harness();
        harness.Shell.CurrentCashier = null;
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        Assert.Equal(
            [new ScreenMessageTextSegment("确认后告诉发送人：", false),
             new ScreenMessageTextSegment("POS_1013_0931", true),
             new ScreenMessageTextSegment(" 已看到", false)],
            harness.ViewModel.AckNoticeSegments);

        await harness.HoldUntilConfirmedAsync();

        var call = Assert.Single(harness.Service.AckCalls);
        Assert.Null(call.CashierId);
        Assert.Null(call.CashierName);
        Assert.Equal(0, call.MinimizeCount);
    }

    [Fact]
    public async Task Footer_tells_who_will_be_reported_when_a_cashier_is_signed_in()
    {
        var harness = new Harness();
        harness.Shell.CurrentCashier = new ScreenMessageCashier("C007", "Jason");
        harness.Service.EnqueueList(Message("m1"));

        await harness.ViewModel.PollAsync();

        Assert.Equal(
            [new ScreenMessageTextSegment("确认后告诉发送人：", false),
             new ScreenMessageTextSegment("Jason", true),
             new ScreenMessageTextSegment(" 在 ", false),
             new ScreenMessageTextSegment("POS_1013_0931", true),
             new ScreenMessageTextSegment(" 看到了", false)],
            harness.ViewModel.AckNoticeSegments);
    }

    [Fact]
    public async Task Button_shows_confirming_while_the_request_is_in_flight_and_ignores_another_press()
    {
        var harness = new Harness();
        var gate = new TaskCompletionSource<ScreenMessageAckOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        harness.Service.AckHandler = _ => gate.Task;
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        vm.BeginHold();
        harness.Advance(ScreenMessageViewModel.HoldDuration);
        vm.AdvanceHold();

        Assert.True(vm.IsAckInProgress);
        Assert.False(vm.IsHolding);
        Assert.Equal("正在确认…", vm.HoldButtonText);
        // 松手、再按都不影响已经发出的确认。
        vm.CancelHold();
        vm.BeginHold();
        Assert.False(vm.IsHolding);

        gate.SetResult(ScreenMessageAckOutcome.Acked);
        await vm.PendingAck;

        Assert.False(vm.IsAckInProgress);
        Assert.False(vm.IsCardVisible);
        Assert.Single(harness.Service.AckCalls);
    }

    [Fact]
    public async Task Not_found_from_the_server_also_removes_the_card()
    {
        var harness = new Harness();
        harness.Service.AckHandler = _ => Task.FromResult(ScreenMessageAckOutcome.Gone);
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        await harness.HoldUntilConfirmedAsync();

        Assert.False(harness.ViewModel.IsCardVisible);
        Assert.False(harness.ViewModel.IsAckFailed);
    }

    [Fact]
    public async Task Network_failure_keeps_the_card_shows_the_hint_and_never_retries_by_itself()
    {
        var harness = new Harness();
        harness.Service.AckHandler = _ => Task.FromResult(ScreenMessageAckOutcome.Failed);
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        await harness.HoldUntilConfirmedAsync();

        Assert.True(vm.IsCardVisible);
        Assert.True(vm.IsAckFailed);
        Assert.False(vm.IsAckInProgress);
        Assert.Equal(0, vm.HoldProgress);
        Assert.Equal("按住 2 秒，确认已看到", vm.HoldButtonText);

        // 过一会儿也不会自己重发。
        harness.Advance(TimeSpan.FromSeconds(20));
        vm.Tick();
        vm.AdvanceHold();
        Assert.Single(harness.Service.AckCalls);

        // 收银员再按一次，这次通了。
        harness.Service.AckHandler = _ => Task.FromResult(ScreenMessageAckOutcome.Acked);
        await harness.HoldUntilConfirmedAsync();
        Assert.Equal(2, harness.Service.AckCalls.Count);
        Assert.False(vm.IsCardVisible);
        Assert.False(vm.IsAckFailed);
    }

    [Fact]
    public async Task A_throwing_service_is_treated_as_a_network_failure()
    {
        var harness = new Harness();
        harness.Service.AckHandler = _ => throw new InvalidOperationException("boom");
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        await harness.HoldUntilConfirmedAsync();

        Assert.True(harness.ViewModel.IsCardVisible);
        Assert.True(harness.ViewModel.IsAckFailed);
    }

    [Fact]
    public async Task Hold_does_not_start_on_the_strip_and_stops_when_the_card_gives_way()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        vm.BeginHold();
        harness.Advance(TimeSpan.FromSeconds(1));
        // 按住期间扫了商品：卡片变消息条，计时作废。
        harness.Shell.IsIdle = false;
        harness.Shell.RaiseActivityChanged();
        Assert.False(vm.IsHolding);

        harness.Advance(TimeSpan.FromSeconds(5));
        vm.AdvanceHold();
        vm.BeginHold();
        vm.AdvanceHold();

        Assert.False(vm.IsHolding);
        Assert.Empty(harness.Service.AckCalls);
    }

    [Fact]
    public async Task Message_withdrawn_while_holding_is_not_confirmed_and_the_next_one_starts_fresh()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"), Message("m2"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        vm.BeginHold();
        harness.Advance(TimeSpan.FromSeconds(1.5));
        harness.Service.EnqueueList(Message("m2"));
        await vm.PollAsync();

        Assert.False(vm.IsHolding);
        Assert.Equal(0, vm.HoldProgress);
        harness.Advance(TimeSpan.FromSeconds(1));
        vm.AdvanceHold();
        Assert.Empty(harness.Service.AckCalls);
        Assert.True(vm.IsCardVisible);
    }

    // ---- 图片 ----

    [Fact]
    public async Task Images_load_for_the_current_message_and_the_caption_counts_them()
    {
        var harness = new Harness();
        var picture = CreatePicture();
        harness.Service.ImageHandler = _ => Task.FromResult<ImageSource?>(picture);
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1"), Image("i2")] });

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.True(vm.HasImages);
        Assert.True(vm.HasMultipleImages);
        Assert.Equal(["i1", "i2"], harness.Service.ImageRequests);
        Assert.Same(picture, vm.CurrentImage?.Source);
        Assert.Equal("点图放大 · 1 / 2", vm.ImageCaptionText);
        Assert.True(vm.Images[0].IsCurrent);
        Assert.False(vm.Images[1].IsCurrent);
    }

    [Fact]
    public async Task Failed_image_shows_the_placeholder_text_retries_later_and_never_blocks_confirming()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1")] });
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        Assert.True(vm.CurrentImage?.IsFailed);
        Assert.Null(vm.CurrentImage?.Source);
        Assert.Equal("图片没下载下来", vm.ImageCaptionText);

        // 30 秒内不重试，满 30 秒自动再试一次。
        harness.Advance(TimeSpan.FromSeconds(29));
        vm.Tick();
        Assert.Single(harness.Service.ImageRequests);
        var picture = CreatePicture();
        harness.Service.ImageHandler = _ => Task.FromResult<ImageSource?>(picture);
        harness.Advance(TimeSpan.FromSeconds(1));
        vm.Tick();
        Assert.Equal(2, harness.Service.ImageRequests.Count);
        Assert.Same(picture, vm.CurrentImage?.Source);
        Assert.Equal("点图放大", vm.ImageCaptionText);

        await harness.HoldUntilConfirmedAsync();
        Assert.Single(harness.Service.AckCalls);
    }

    [Fact]
    public async Task Confirming_with_a_broken_image_still_works()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1")] });
        await harness.ViewModel.PollAsync();

        await harness.HoldUntilConfirmedAsync();

        Assert.Single(harness.Service.AckCalls);
        Assert.False(harness.ViewModel.IsCardVisible);
        // 消息撤掉后图片随之释放。
        Assert.Empty(harness.ViewModel.Images);
        Assert.Null(harness.ViewModel.CurrentImage);
    }

    [Fact]
    public async Task Image_viewer_opens_cycles_through_images_and_closes_back_to_the_card()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1"), Image("i2"), Image("i3")] });
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;

        vm.OpenImageViewerCommand.Execute(null);
        Assert.True(vm.IsImageViewerOpen);
        Assert.Equal("1 / 3", vm.ImageCounterText);

        vm.NextImageCommand.Execute(null);
        Assert.Equal("i2", vm.CurrentImage?.Id);
        vm.PreviousImageCommand.Execute(null);
        vm.PreviousImageCommand.Execute(null);
        Assert.Equal("i3", vm.CurrentImage?.Id);
        Assert.Equal("3 / 3", vm.ImageCounterText);

        // 看大图时按不到确认按钮。
        vm.BeginHold();
        Assert.False(vm.IsHolding);

        vm.CloseImageViewerCommand.Execute(null);
        Assert.False(vm.IsImageViewerOpen);
        Assert.True(vm.IsCardVisible);
    }

    [Fact]
    public async Task Image_viewer_closes_when_the_card_gives_way_to_a_sale()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1")] });
        await harness.ViewModel.PollAsync();
        harness.ViewModel.OpenImageViewerCommand.Execute(null);

        harness.Shell.IsIdle = false;
        harness.Shell.RaiseActivityChanged();

        Assert.False(harness.ViewModel.IsImageViewerOpen);
        Assert.True(harness.ViewModel.IsStripVisible);
    }

    [Fact]
    public async Task Viewer_does_not_open_without_images()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.ViewModel.OpenImageViewerCommand.Execute(null);

        Assert.False(harness.ViewModel.IsImageViewerOpen);
    }

    // ---- 文案 ----

    [Fact]
    public async Task English_texts_are_available()
    {
        var harness = new Harness("en-US");
        harness.Shell.IsIdle = false;
        harness.Service.EnqueueList(Message("m1") with { Images = [Image("i1")] });

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.Equal("1 image · 3 min without confirmation", vm.StripStatusText);
        vm.ExpandCommand.Execute(null);
        Assert.Equal("Sean（总部） sent this to every till in this store", vm.SubtitleText);
        Assert.Equal("3 min ago", vm.AgeText);
        Assert.Equal("Hold 2 seconds to confirm you've seen it", vm.HoldButtonText);
    }

    [Fact]
    public async Task Older_messages_show_the_date_and_coarser_ages()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1") with { CreatedAtUtc = Now.AddHours(-26) });

        await harness.ViewModel.PollAsync();

        // 26 小时前 = 本机时间 12 月 8 日 12:08。
        Assert.Equal("08/12 12:08", harness.ViewModel.SentTimeText);
        Assert.Equal("1 天前", harness.ViewModel.AgeText);
    }

    [Theory]
    [InlineData("确认后告诉发送人：{0} 在 {1} 看到了", "确认后告诉发送人：|[Jason]| 在 |[POS_1]| 看到了")]
    [InlineData("{1} saw it ({0})", "[POS_1]| saw it (|[Jason]|)")]
    [InlineData("no placeholders {x} {9}", "no placeholders {x} {9}")]
    public void Split_format_marks_arguments_as_emphasis(string format, string expected)
    {
        var segments = ScreenMessageViewModel.SplitFormat(format, "Jason", "POS_1");

        var actual = string.Join("|", segments.Select(segment => segment.IsEmphasis ? $"[{segment.Text}]" : segment.Text));
        Assert.Equal(expected, actual);
    }

    [Fact]
    public async Task Disposed_view_model_ignores_ticks_and_shell_activity()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(Message("m1"));
        await harness.ViewModel.PollAsync();

        harness.ViewModel.Dispose();
        harness.Shell.IsIdle = false;
        harness.Shell.RaiseActivityChanged();
        harness.ViewModel.Tick();

        Assert.Equal(0, harness.Shell.ActivitySubscriberCount);
    }

    private static PosScreenMessageDto Message(string id) =>
        new(
            id,
            "后门有货到，请留一个人收货。",
            IsUrgent: false,
            SenderName: "Sean（总部）",
            TargetAllDevices: true,
            CreatedAtUtc: SentAt,
            ExpiresAtUtc: SentAt.AddDays(1),
            Images: []);

    private static PosScreenMessageImageDto Image(string id) =>
        new(id, $"https://files.example.test/pos-messages/{id}.jpg?sign=secret", 800, 600);

    private static ImageSource CreatePicture()
    {
        var bitmap = BitmapSource.Create(1, 1, 96, 96, PixelFormats.Bgra32, null, new byte[4], 4);
        bitmap.Freeze();
        return bitmap;
    }

    // ---- 名单比对提醒 ----

    [Fact]
    public async Task Face_hit_while_idle_shows_both_photos_and_never_offers_a_verdict()
    {
        var harness = new Harness();
        var picture = CreatePicture();
        harness.Service.ImageHandler = _ => Task.FromResult<ImageSource?>(picture);
        harness.Service.EnqueueList(FaceHit("f1"));

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.True(vm.IsCardVisible);
        Assert.True(vm.IsFaceHit);
        Assert.False(vm.IsPlainMessage);
        Assert.Equal("疑似匹配，请核对照片", vm.TitleText);
        Assert.Equal("发给本店全部收银设备", vm.SubtitleText);
        Assert.Equal("相似度 97%", vm.SimilarityText);
        Assert.Equal("12-09 14:07:48", vm.CaptureTimeText);
        Assert.Equal("是不是同一个人，由店长在手机上判断", vm.FootNoteText);
        Assert.Equal("确认后记录：Alice 在 POS_1013_0931 看到了", string.Concat(vm.AckNoticeSegments.Select(segment => segment.Text)));
        Assert.Equal("ref", vm.ReferencePhoto?.Id);
        Assert.Equal("cap", vm.CapturePhoto?.Id);
        Assert.Same(picture, vm.CapturePhoto?.Source);

        vm.OpenPhotoCommand.Execute(vm.CapturePhoto);
        Assert.True(vm.IsImageViewerOpen);
        Assert.Equal("cap", vm.CurrentImage?.Id);
    }

    [Fact]
    public async Task Face_hit_during_a_sale_shows_neutral_text_and_does_not_download_the_photos()
    {
        var harness = new Harness();
        harness.Shell.IsIdle = false;
        harness.Service.EnqueueList(FaceHit("f1"));

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.True(vm.IsStripVisible);
        Assert.Equal("门店提醒", vm.StripTitleText);
        Assert.Equal("14:07", vm.StripSenderText);
        Assert.Equal("有一条提醒需要核对，方便时点开", vm.StripBodyText);
        Assert.DoesNotContain("张图", vm.StripStatusText);
        Assert.Equal("查看", vm.StripActionText);
        Assert.False(vm.HasImages);
        // 服务端每次读取都记一条「看过照片」：没显示就不能取。
        Assert.Empty(harness.Service.ImageRequests);

        vm.ExpandCommand.Execute(null);
        Assert.True(vm.IsCardVisible);
        Assert.Equal(["ref", "cap"], harness.Service.ImageRequests);

        // 收起后照片立即从内存里丢掉。
        vm.MinimizeCommand.Execute(null);
        Assert.Empty(vm.Images);
        Assert.Null(vm.CapturePhoto);
        Assert.Null(vm.CurrentImage);
    }

    [Fact]
    public async Task Face_hit_without_a_cashier_stays_a_strip_until_someone_signs_in()
    {
        var harness = new Harness();
        harness.Shell.CurrentCashier = null;
        harness.Service.EnqueueList(FaceHit("f1"));

        await harness.ViewModel.PollAsync();

        var vm = harness.ViewModel;
        Assert.False(vm.IsCardVisible);
        Assert.True(vm.IsStripVisible);
        Assert.Equal("登录后查看", vm.StripActionText);
        vm.ExpandCommand.Execute(null);
        Assert.False(vm.IsCardVisible);
        Assert.Empty(harness.Service.ImageRequests);

        harness.Shell.CurrentCashier = new ScreenMessageCashier("C001", "Alice");
        vm.Tick();
        Assert.True(vm.IsCardVisible);
        Assert.False(vm.IsStripVisible);
    }

    [Fact]
    public async Task Face_hit_photo_that_failed_is_fetched_again_when_tapped()
    {
        var harness = new Harness();
        harness.Service.EnqueueList(FaceHit("f1"));
        await harness.ViewModel.PollAsync();
        var vm = harness.ViewModel;
        Assert.True(vm.ReferencePhoto?.IsFailed);

        var picture = CreatePicture();
        harness.Service.ImageHandler = _ => Task.FromResult<ImageSource?>(picture);
        vm.OpenPhotoCommand.Execute(vm.ReferencePhoto);

        Assert.Same(picture, vm.ReferencePhoto?.Source);
        Assert.False(vm.IsImageViewerOpen);
        Assert.Equal(["ref", "cap", "ref"], harness.Service.ImageRequests);
    }

    private static PosScreenMessageDto FaceHit(string id) => Message(id) with
    {
        Body = "Possible match. Please check the two photos.",
        SenderName = "HB",
        IsUrgent = true,
        CreatedAtUtc = Now.AddSeconds(-10),
        Kind = PosScreenMessageKinds.FaceHit,
        ScorePercent = 97,
        CapturedAtUtc = Now.AddSeconds(-12),
        Images =
        [
            Image("ref") with { Role = PosScreenMessageImageRoles.Reference },
            Image("cap") with { Role = PosScreenMessageImageRoles.Capture }
        ]
    };

    private sealed class Harness
    {
        public Harness(string cultureName = "zh-CN")
        {
            Time = new FakeTimeProvider(Now);
            Time.SetLocalTimeZone(TimeZoneInfo.CreateCustomTimeZone("till", TimeSpan.FromHours(10), "till", "till"));
            Service = new FakeScreenMessageService(Time);
            ViewModel = new ScreenMessageViewModel(
                Service,
                Shell,
                new ResourceLocalization(CultureInfo.GetCultureInfo(cultureName)),
                Feedback,
                Time);
        }

        public FakeTimeProvider Time { get; }

        public FakeScreenMessageService Service { get; }

        public FakeShellState Shell { get; } = new();

        public RecordingUserFeedbackService Feedback { get; } = new();

        public ScreenMessageViewModel ViewModel { get; }

        public void Advance(TimeSpan duration) => Time.Advance(duration);

        /// <summary>按下确认按钮、走满 2 秒，并等确认请求结束。</summary>
        public async Task HoldUntilConfirmedAsync()
        {
            ViewModel.BeginHold();
            Assert.True(ViewModel.IsHolding);
            Advance(ScreenMessageViewModel.HoldDuration);
            ViewModel.AdvanceHold();
            await ViewModel.PendingAck;
        }
    }

    private sealed record AckCall(string MessageId, string? CashierId, string? CashierName, int MinimizeCount);

    private sealed class FakeScreenMessageService(TimeProvider time) : IScreenMessageService
    {
        private readonly Queue<Func<ScreenMessagePollResult?>> _polls = new();

        public List<AckCall> AckCalls { get; } = [];

        public List<string> ImageRequests { get; } = [];

        public Func<AckCall, Task<ScreenMessageAckOutcome>> AckHandler { get; set; } =
            _ => Task.FromResult(ScreenMessageAckOutcome.Acked);

        // 默认下载失败：多数用例不关心图片。
        public Func<PosScreenMessageImageDto, Task<ImageSource?>> ImageHandler { get; set; } =
            _ => Task.FromResult<ImageSource?>(null);

        public void EnqueueList(params PosScreenMessageDto[] messages) =>
            _polls.Enqueue(() => new ScreenMessagePollResult(true, messages, time.GetUtcNow()));

        public void EnqueueList(DateTimeOffset serverTimeUtc, params PosScreenMessageDto[] messages) =>
            _polls.Enqueue(() => new ScreenMessagePollResult(true, messages, serverTimeUtc));

        public void EnqueueUnchanged() =>
            _polls.Enqueue(() => new ScreenMessagePollResult(false, [], time.GetUtcNow()));

        public void EnqueueSkipped() => _polls.Enqueue(() => null);

        public void EnqueueFailure(Exception exception) => _polls.Enqueue(() => throw exception);

        public Task<ScreenMessagePollResult?> PollAsync(CancellationToken cancellationToken = default)
        {
            try
            {
                return Task.FromResult(_polls.Dequeue()());
            }
            catch (Exception ex)
            {
                return Task.FromException<ScreenMessagePollResult?>(ex);
            }
        }

        public Task<ScreenMessageAckOutcome> AckAsync(
            string messageId,
            string? cashierId,
            string? cashierName,
            int minimizeCount,
            CancellationToken cancellationToken = default)
        {
            var call = new AckCall(messageId, cashierId, cashierName, minimizeCount);
            AckCalls.Add(call);
            return AckHandler(call);
        }

        public Task<ImageSource?> LoadImageAsync(
            PosScreenMessageImageDto image,
            CancellationToken cancellationToken = default)
        {
            ImageRequests.Add(image.Id);
            return ImageHandler(image);
        }
    }

    private sealed class FakeShellState : IScreenMessageShellState
    {
        private EventHandler? _activityChanged;

        public bool IsIdle { get; set; } = true;

        public bool IsSelling { get; set; }

        public bool IsCardPaymentInProgress { get; set; }

        public PaymentSuccessViewModel? CompletedSale { get; set; }

        public ScreenMessageCashier? CurrentCashier { get; set; } = new("C001", "Alice");

        public string DeviceCode { get; set; } = "POS_1013_0931";

        public int ActivitySubscriberCount => _activityChanged?.GetInvocationList().Length ?? 0;

        public event EventHandler? ActivityChanged
        {
            add => _activityChanged += value;
            remove => _activityChanged -= value;
        }

        public void RaiseActivityChanged() => _activityChanged?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>按固定文化直接读 resx 的本地化替身：不改线程文化，不影响并行测试。</summary>
    private sealed class ResourceLocalization(CultureInfo culture) : ILocalizationService
    {
        public IReadOnlyList<CultureInfo> AvailableCultures { get; } = [culture];

        public CultureInfo CurrentCulture => culture;

        public event EventHandler? CultureChanged
        {
            add { }
            remove { }
        }

        public event PropertyChangedEventHandler? PropertyChanged
        {
            add { }
            remove { }
        }

        public void SetCulture(string cultureName) => throw new NotSupportedException();

        public void SetCulture(CultureInfo culture) => throw new NotSupportedException();

        public Task SetCultureAsync(string cultureName, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public string T(string key) => LocalizationService.Translate(key, culture);
    }
}
