namespace Hbpos.Client.Wpf.Services;

/// <summary>确认回执里带的当前登录收银员。</summary>
public sealed record ScreenMessageCashier(string Id, string Name);

/// <summary>收银屏消息需要从收银主界面读的状态（只读）。全部成员只在 UI 线程上访问。</summary>
public interface IScreenMessageShellState
{
    /// <summary>空闲：可以安全装更新（购物车为空、没有付款 / 刷卡在进行），并且不在付款页、没有刷卡 / 恢复弹窗。</summary>
    bool IsIdle { get; }

    /// <summary>刷卡或刷卡恢复正在进行：此时绝不弹大卡片（会盖住刷卡终端弹窗），也不响紧急提示音。</summary>
    bool IsCardPaymentInProgress { get; }

    /// <summary>当前登录的收银员；没人登录（停在登录页）时为 null。</summary>
    ScreenMessageCashier? CurrentCashier { get; }

    /// <summary>本机设备编号，如 POS_1013_0931。</summary>
    string DeviceCode { get; }

    /// <summary>购物车有变化：让消息界面立刻重新判断空闲，不用等下一秒（扫第一件商品时大卡片马上让开）。</summary>
    event EventHandler? ActivityChanged;
}
