namespace Hbpos.Client.Wpf.Services;

/// <summary>盖在所有页面之上的两块浮层；枚举顺序就是同时要时的先后。</summary>
public enum FloatingBoardOwner
{
    ScreenMessage,
    BalloonBooking
}

public enum FloatingBoardForm
{
    None,
    Strip,
    Card
}

/// <summary>
/// 收银屏消息和充气提醒同一时间只显示一块。只在界面线程上访问。
/// - 大卡片：谁先弹谁占着，直到它自己不再要大卡片；同时要时消息优先。
///   被挡住的那一块什么都不显示，等前一块处理完再出来，不会两张卡片叠在一起；
/// - 都只要提示条：底部只有一行，先显示消息那条。
/// </summary>
public sealed class FloatingBoardCoordinator
{
    private static readonly FloatingBoardOwner[] Owners = Enum.GetValues<FloatingBoardOwner>();
    private readonly FloatingBoardForm[] _wanted = new FloatingBoardForm[Owners.Length];
    private FloatingBoardOwner? _cardHolder;

    /// <summary>某一块换了形态；参数是换的那一块，它自己不用再处理。</summary>
    public event Action<FloatingBoardOwner>? Changed;

    /// <summary>报上自己现在想要的形态，返回能不能显示。</summary>
    public bool Request(FloatingBoardOwner owner, FloatingBoardForm form)
    {
        if (_wanted[(int)owner] != form)
        {
            _wanted[(int)owner] = form;
            if (_cardHolder is not { } holder || _wanted[(int)holder] != FloatingBoardForm.Card)
            {
                _cardHolder = First(FloatingBoardForm.Card);
            }

            Changed?.Invoke(owner);
        }

        return _cardHolder is { } current ? current == owner : First(FloatingBoardForm.Strip) == owner;
    }

    private FloatingBoardOwner? First(FloatingBoardForm form)
    {
        foreach (var owner in Owners)
        {
            if (_wanted[(int)owner] == form)
            {
                return owner;
            }
        }

        return null;
    }
}
