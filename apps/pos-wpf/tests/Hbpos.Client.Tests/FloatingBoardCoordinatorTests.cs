using Hbpos.Client.Wpf.Services;
using static Hbpos.Client.Wpf.Services.FloatingBoardForm;
using static Hbpos.Client.Wpf.Services.FloatingBoardOwner;

namespace Hbpos.Client.Tests;

/// <summary>收银屏消息和充气提醒同一时间只显示一块。</summary>
public sealed class FloatingBoardCoordinatorTests
{
    private readonly FloatingBoardCoordinator _boards = new();

    [Fact]
    public void Whoever_opened_first_keeps_the_screen_until_it_is_done()
    {
        Assert.True(_boards.Request(BalloonBooking, Card));
        // 消息后到：不能把正在处理的充气弹窗换掉。
        Assert.False(_boards.Request(ScreenMessage, Card));
        Assert.True(_boards.Request(BalloonBooking, Card));
        Assert.False(_boards.Request(BalloonBooking, None));
        Assert.True(_boards.Request(ScreenMessage, Card));
    }

    [Fact]
    public void Message_goes_first_when_both_wait_for_the_same_moment()
    {
        // 收银中两边都是提示条：底部只有一行，先显示消息。
        Assert.True(_boards.Request(BalloonBooking, Strip));
        Assert.True(_boards.Request(ScreenMessage, Strip));
        Assert.False(_boards.Request(BalloonBooking, Strip));
        // 消息的大卡片盖住充气的提示条。
        Assert.True(_boards.Request(ScreenMessage, Card));
        Assert.False(_boards.Request(BalloonBooking, Card));
        Assert.False(_boards.Request(ScreenMessage, None));
        Assert.True(_boards.Request(BalloonBooking, Card));
    }

    [Fact]
    public void A_card_beats_the_other_boards_strip()
    {
        Assert.True(_boards.Request(ScreenMessage, Strip));
        Assert.True(_boards.Request(BalloonBooking, Card));
        Assert.False(_boards.Request(ScreenMessage, Strip));
    }

    [Fact]
    public void Changed_is_raised_only_when_the_wanted_form_really_changes()
    {
        var changes = new List<FloatingBoardOwner>();
        _boards.Changed += changes.Add;
        _boards.Request(ScreenMessage, Strip);
        _boards.Request(ScreenMessage, Strip);
        _boards.Request(BalloonBooking, None);
        _boards.Request(ScreenMessage, None);
        Assert.Equal([ScreenMessage, ScreenMessage], changes);
    }
}
