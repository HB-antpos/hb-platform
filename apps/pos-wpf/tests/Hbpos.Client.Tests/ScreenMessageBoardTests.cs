using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Tests;

/// <summary>
/// 收银屏消息显示规则（三端契约第 4 节）逐条对应的用例：显示哪一条、两种形态之间怎么切换、
/// 提示音什么时候响、手动收起次数怎么算、什么时候消失。时间全部由参数传入，不依赖墙钟。
/// </summary>
public sealed class ScreenMessageBoardTests
{
    private static readonly DateTimeOffset T0 = new(2026, 12, 9, 4, 5, 0, TimeSpan.Zero);

    // ---- 显示哪一条 ----

    [Fact]
    public void Shows_the_earliest_message_and_reports_how_many_are_waiting()
    {
        var board = new ScreenMessageBoard();

        board.ApplyServerList([Message("m1"), Message("m2"), Message("m3")], T0, isIdle: true);

        Assert.Equal("m1", board.Current?.Id);
        Assert.Equal(3, board.Count);
    }

    [Fact]
    public void Empty_list_shows_nothing()
    {
        var board = new ScreenMessageBoard();

        var effects = board.ApplyServerList([], T0, isIdle: true);

        Assert.Equal(ScreenMessageForm.None, board.Form);
        Assert.Null(board.Current);
        Assert.False(effects.PlaySound);
    }

    // ---- 新消息到达 ----

    [Fact]
    public void New_message_while_idle_opens_the_card_and_plays_one_sound()
    {
        var board = new ScreenMessageBoard();

        var effects = board.ApplyServerList([Message("m1")], T0, isIdle: true);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.True(effects.PlaySound);
    }

    [Fact]
    public void New_message_while_busy_shows_the_strip_and_plays_one_sound()
    {
        var board = new ScreenMessageBoard();

        var effects = board.ApplyServerList([Message("m1")], T0, isIdle: false);

        Assert.Equal(ScreenMessageForm.Strip, board.Form);
        Assert.True(effects.PlaySound);
    }

    [Fact]
    public void The_same_list_again_is_not_new_so_it_neither_sounds_nor_changes_form()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        // 第二次拿到同一条消息时已经空闲：不是新消息，不能因此直接弹成大卡片，也不再响。
        var effects = board.ApplyServerList([Message("m1")], T0.AddSeconds(15), isIdle: true);

        Assert.False(effects.PlaySound);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);
    }

    [Fact]
    public void A_later_new_message_while_idle_reopens_the_card_but_still_shows_the_earliest_one()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);
        board.Minimize(T0.AddSeconds(1));

        var effects = board.ApplyServerList([Message("m1"), Message("m2")], T0.AddSeconds(5), isIdle: true);

        Assert.True(effects.PlaySound);
        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.Equal("m1", board.Current?.Id);
        Assert.Equal(2, board.Count);
    }

    [Fact]
    public void A_later_new_message_while_busy_keeps_the_strip_and_sounds()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        var effects = board.ApplyServerList([Message("m1"), Message("m2")], T0.AddSeconds(15), isIdle: false);

        Assert.True(effects.PlaySound);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);
    }

    // ---- 大卡片 → 消息条 ----

    [Fact]
    public void Card_turns_into_the_strip_when_the_till_gets_busy_without_counting_as_a_minimise()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);

        // 扫了第一件商品：不再空闲。
        board.Tick(T0.AddSeconds(3), isIdle: false, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Strip, board.Form);
        Assert.Equal(0, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void Serve_first_turns_the_card_into_the_strip_and_counts_each_time()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);

        Assert.True(board.Minimize(T0.AddSeconds(2)));
        Assert.Equal(ScreenMessageForm.Strip, board.Form);
        Assert.Equal(1, board.GetMinimizeCount("m1"));

        Assert.True(board.Expand(isIdle: true, isCardPaymentInProgress: false));
        Assert.True(board.Minimize(T0.AddSeconds(4)));
        Assert.Equal(2, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void Minimise_does_nothing_when_the_card_is_not_showing()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        Assert.False(board.Minimize(T0));
        Assert.Equal(0, board.GetMinimizeCount("m1"));
    }

    // ---- 消息条 → 大卡片 ----

    [Fact]
    public void Tapping_the_strip_expands_the_card()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        Assert.True(board.Expand(isIdle: false, isCardPaymentInProgress: false));

        Assert.Equal(ScreenMessageForm.Card, board.Form);
    }

    [Fact]
    public void A_card_the_cashier_opened_during_a_sale_stays_until_the_till_was_idle_again()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);
        board.Expand(isIdle: false, isCardPaymentInProgress: false);

        // 收银员自己点开的：继续扫商品不自动收回。
        board.Tick(T0.AddSeconds(1), isIdle: false, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Card, board.Form);

        // 这笔收完（空闲）之后再开始下一笔：按普通规则自动变回消息条。
        board.Tick(T0.AddSeconds(20), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Card, board.Form);
        board.Tick(T0.AddSeconds(25), isIdle: false, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);
    }

    [Fact]
    public void Strip_does_not_expand_while_a_card_payment_is_in_progress()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        Assert.False(board.Expand(isIdle: false, isCardPaymentInProgress: true));

        Assert.Equal(ScreenMessageForm.Strip, board.Form);
    }

    [Fact]
    public void Card_always_gives_way_to_a_card_payment_even_when_the_cashier_opened_it()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);
        board.Expand(isIdle: false, isCardPaymentInProgress: false);

        board.Tick(T0.AddSeconds(1), isIdle: false, isCardPaymentInProgress: true);

        Assert.Equal(ScreenMessageForm.Strip, board.Form);
        Assert.Equal(0, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void A_message_that_arrived_during_a_sale_opens_the_moment_the_sale_ends_without_another_sound()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);
        board.Tick(T0.AddSeconds(1), isIdle: false, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);

        var effects = board.Tick(T0.AddSeconds(2), isIdle: true, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.False(effects.PlaySound);
        Assert.Equal(0, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void A_sale_that_ends_before_the_first_tick_after_the_message_arrived_still_opens_it_at_once()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        board.Tick(T0.AddMilliseconds(300), isIdle: true, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
    }

    [Fact]
    public void An_unconfirmed_message_comes_back_after_every_sale()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);

        for (var sale = 0; sale < 3; sale++)
        {
            // 扫第一件商品：让开；收完：马上回来。
            board.Tick(T0.AddMinutes(sale).AddSeconds(5), isIdle: false, isCardPaymentInProgress: false);
            Assert.Equal(ScreenMessageForm.Strip, board.Form);
            board.Tick(T0.AddMinutes(sale).AddSeconds(30), isIdle: true, isCardPaymentInProgress: false);
            Assert.Equal(ScreenMessageForm.Card, board.Form);
        }

        Assert.Equal(0, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void Serve_first_then_a_sale_opens_the_card_as_soon_as_that_sale_ends()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);
        board.Minimize(T0.AddSeconds(1));

        // 点了「先收银」、还没开始扫：不马上弹回来。
        board.Tick(T0.AddSeconds(5), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);

        board.Tick(T0.AddSeconds(10), isIdle: false, isCardPaymentInProgress: false);
        board.Tick(T0.AddSeconds(18), isIdle: true, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.Equal(1, board.GetMinimizeCount("m1"));
    }

    [Fact]
    public void Nothing_opens_over_a_card_payment_that_is_still_in_progress()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: false);

        board.Tick(T0.AddSeconds(60), isIdle: true, isCardPaymentInProgress: true);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);

        board.Tick(T0.AddSeconds(61), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Card, board.Form);
    }

    [Fact]
    public void Serve_first_gives_thirty_seconds_before_the_card_comes_back()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);
        board.Minimize(T0.AddSeconds(5));

        board.Tick(T0.AddSeconds(34), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Strip, board.Form);

        board.Tick(T0.AddSeconds(35), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.Card, board.Form);
        // 自动回弹不算手动收起。
        Assert.Equal(1, board.GetMinimizeCount("m1"));
    }

    // ---- 紧急消息 ----

    [Fact]
    public void Urgent_message_sounds_when_the_card_reopens_after_idle()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1", urgent: true)], T0, isIdle: true);
        board.Minimize(T0.AddSeconds(1));

        var effects = board.Tick(T0.AddSeconds(31), isIdle: true, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.True(effects.PlaySound);
    }

    [Fact]
    public void Urgent_message_sounds_when_the_card_opens_after_a_sale()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1", urgent: true)], T0, isIdle: false);

        var effects = board.Tick(T0.AddSeconds(20), isIdle: true, isCardPaymentInProgress: false);

        Assert.Equal(ScreenMessageForm.Card, board.Form);
        Assert.True(effects.PlaySound);
    }

    [Fact]
    public void Urgent_message_sounds_every_sixty_seconds_until_confirmed()
    {
        var board = new ScreenMessageBoard();
        Assert.True(board.ApplyServerList([Message("m1", urgent: true)], T0, isIdle: true).PlaySound);

        Assert.False(board.Tick(T0.AddSeconds(59), isIdle: true, isCardPaymentInProgress: false).PlaySound);
        Assert.True(board.Tick(T0.AddSeconds(60), isIdle: true, isCardPaymentInProgress: false).PlaySound);
        Assert.False(board.Tick(T0.AddSeconds(61), isIdle: true, isCardPaymentInProgress: false).PlaySound);
        Assert.True(board.Tick(T0.AddSeconds(120), isIdle: true, isCardPaymentInProgress: false).PlaySound);

        board.Remove("m1");
        Assert.False(board.Tick(T0.AddSeconds(180), isIdle: true, isCardPaymentInProgress: false).PlaySound);
    }

    [Fact]
    public void Urgent_sound_is_held_back_while_a_card_payment_is_in_progress()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1", urgent: true)], T0, isIdle: false);

        Assert.False(board.Tick(T0.AddSeconds(60), isIdle: false, isCardPaymentInProgress: true).PlaySound);
        Assert.False(board.Tick(T0.AddSeconds(75), isIdle: false, isCardPaymentInProgress: true).PlaySound);

        // 刷卡结束后的下一拍补响，之后重新按 60 秒计。
        Assert.True(board.Tick(T0.AddSeconds(76), isIdle: false, isCardPaymentInProgress: false).PlaySound);
        Assert.False(board.Tick(T0.AddSeconds(135), isIdle: false, isCardPaymentInProgress: false).PlaySound);
        Assert.True(board.Tick(T0.AddSeconds(136), isIdle: false, isCardPaymentInProgress: false).PlaySound);
    }

    [Fact]
    public void Ordinary_message_never_repeats_the_sound()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);

        for (var second = 1; second <= 600; second += 7)
        {
            Assert.False(board.Tick(T0.AddSeconds(second), isIdle: true, isCardPaymentInProgress: false).PlaySound);
        }
    }

    [Fact]
    public void An_urgent_message_waiting_behind_an_ordinary_one_still_sounds_every_sixty_seconds()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1"), Message("m2", urgent: true)], T0, isIdle: true);

        Assert.True(board.Tick(T0.AddSeconds(60), isIdle: true, isCardPaymentInProgress: false).PlaySound);
    }

    // ---- 确认与消失 ----

    [Fact]
    public void Confirming_one_message_shows_the_next_in_the_same_form()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1"), Message("m2")], T0, isIdle: true);

        board.Remove("m1");

        Assert.Equal("m2", board.Current?.Id);
        Assert.Equal(1, board.Count);
        Assert.Equal(ScreenMessageForm.Card, board.Form);
    }

    [Fact]
    public void Confirming_the_last_message_clears_the_screen()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);

        board.Remove("m1");

        Assert.Equal(ScreenMessageForm.None, board.Form);
        Assert.Null(board.Current);
    }

    [Fact]
    public void A_message_missing_from_the_next_list_is_withdrawn_silently()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1"), Message("m2")], T0, isIdle: true);

        // m1 被撤回 / 过期 / 同店另一台已确认：下一次列表里没有它了。
        var effects = board.ApplyServerList([Message("m2")], T0.AddSeconds(15), isIdle: true);

        Assert.False(effects.PlaySound);
        Assert.Equal("m2", board.Current?.Id);
        Assert.Equal(ScreenMessageForm.Card, board.Form);

        var cleared = board.ApplyServerList([], T0.AddSeconds(30), isIdle: true);
        Assert.False(cleared.PlaySound);
        Assert.Equal(ScreenMessageForm.None, board.Form);
    }

    [Fact]
    public void A_stale_list_cannot_bring_back_a_message_this_till_already_confirmed()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1")], T0, isIdle: true);
        board.Remove("m1");

        // 确认之前发出的轮询晚到，里面还带着 m1。
        var effects = board.ApplyServerList([Message("m1")], T0.AddSeconds(1), isIdle: true);

        Assert.False(effects.PlaySound);
        Assert.Equal(ScreenMessageForm.None, board.Form);
    }

    [Fact]
    public void Minimise_counts_are_kept_per_message()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList([Message("m1"), Message("m2")], T0, isIdle: true);
        board.Minimize(T0.AddSeconds(1));
        board.Expand(isIdle: true, isCardPaymentInProgress: false);

        board.Remove("m1");

        Assert.Equal("m2", board.Current?.Id);
        Assert.Equal(0, board.GetMinimizeCount("m2"));
    }

    [Fact]
    public void An_expired_message_is_dropped_locally_even_when_polling_is_failing()
    {
        var board = new ScreenMessageBoard();
        board.ApplyServerList(
            [Message("m1", expiresAt: T0.AddMinutes(10)), Message("m2", expiresAt: T0.AddHours(1))],
            T0,
            isIdle: true);

        board.Tick(T0.AddMinutes(9), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal("m1", board.Current?.Id);

        board.Tick(T0.AddMinutes(10), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal("m2", board.Current?.Id);

        board.Tick(T0.AddHours(1), isIdle: true, isCardPaymentInProgress: false);
        Assert.Equal(ScreenMessageForm.None, board.Form);
    }

    [Fact]
    public void Duplicate_and_blank_ids_in_the_list_are_ignored()
    {
        var board = new ScreenMessageBoard();

        board.ApplyServerList([Message("m1"), Message("m1"), Message(" ")], T0, isIdle: true);

        Assert.Equal(1, board.Count);
    }

    private static PosScreenMessageDto Message(
        string id,
        bool urgent = false,
        DateTimeOffset? expiresAt = null) =>
        new(
            id,
            $"body {id}",
            urgent,
            "Sean",
            TargetAllDevices: true,
            CreatedAtUtc: T0.AddMinutes(-3),
            ExpiresAtUtc: expiresAt ?? T0.AddDays(1),
            Images: []);
}
