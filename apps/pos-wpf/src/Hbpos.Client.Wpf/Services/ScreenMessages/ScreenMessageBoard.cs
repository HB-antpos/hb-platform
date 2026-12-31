using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Wpf.Services;

/// <summary>收银屏消息当前在屏幕上的形态。</summary>
public enum ScreenMessageForm
{
    /// <summary>没有待确认的消息。</summary>
    None,

    /// <summary>居中的大卡片（带遮罩）。</summary>
    Card,

    /// <summary>盖在底部状态栏上的消息条。</summary>
    Strip
}

/// <summary>一次状态推进之后调用方要做的事。</summary>
public readonly record struct ScreenMessageBoardEffects(bool PlaySound);

/// <summary>
/// 收银屏消息的显示规则（纯逻辑，不依赖 WPF，时间全部由参数传入）：
/// 显示列表里最早的一条；空闲时是大卡片，收银中是消息条；这一单收完（不空闲 → 空闲）立刻弹回大卡片，
/// 没确认前每收完一单弹一次；点「先收银」之后一直没有下一单的，连续空闲满 30 秒也弹回；
/// 紧急消息没确认前每 60 秒响一次；记录每条消息被手动收起的次数。
/// 规则出处：收银屏消息三端契约第 4 节，平板收银端必须与这里一致。
/// </summary>
public sealed class ScreenMessageBoard
{
    /// <summary>点「先收银」之后一直没有下一单：连续空闲这么久就自动变回大卡片。</summary>
    public static readonly TimeSpan IdleReopenDelay = TimeSpan.FromSeconds(30);

    /// <summary>紧急消息没确认前的提示音间隔。</summary>
    public static readonly TimeSpan UrgentSoundInterval = TimeSpan.FromSeconds(60);

    private readonly List<PosScreenMessageDto> _messages = [];

    // 本次运行见过的消息 id：只有第一次见到才算「新消息」（弹出 + 响一声）。
    private readonly HashSet<string> _seenIds = new(StringComparer.Ordinal);

    // 本机已经处理完（确认成功、服务端回 404、本地判定到期）的消息 id。
    // 确认请求和轮询是两条线：确认刚成功时可能还有一个更早发出的轮询在路上，它带回来的旧列表不能把卡片再弹出来。
    private readonly HashSet<string> _dismissedIds = new(StringComparer.Ordinal);

    private readonly Dictionary<string, int> _minimizeCounts = new(StringComparer.Ordinal);

    // 消息条状态下「连续空闲」的起点；不空闲时清空。
    private DateTimeOffset? _stripIdleSince;

    // 消息条状态下收过银：这一单一结束（空闲）就弹回大卡片，不等 30 秒。
    private bool _reopenWhenSaleEnds;

    // 上一次响提示音的时间，用来算紧急消息的 60 秒间隔。
    private DateTimeOffset? _lastSoundAt;

    // 收银员在不空闲时自己点开了大卡片：这种情况不自动收回消息条，直到重新空闲为止。
    private bool _cardPinnedWhileBusy;

    public ScreenMessageForm Form { get; private set; } = ScreenMessageForm.None;

    /// <summary>本机当前要显示的全部消息，最早的在前。</summary>
    public IReadOnlyList<PosScreenMessageDto> Messages => _messages;

    /// <summary>正在显示的那一条（列表里最早的一条）。</summary>
    public PosScreenMessageDto? Current => _messages.Count > 0 ? _messages[0] : null;

    public int Count => _messages.Count;

    private bool HasUrgent => _messages.Exists(message => message.IsUrgent);

    /// <summary>这条消息在本机被手动点「先收银」收起的次数。</summary>
    public int GetMinimizeCount(string messageId) =>
        _minimizeCounts.TryGetValue(messageId, out var count) ? count : 0;

    /// <summary>
    /// 套用一次轮询拿到的完整列表：不在列表里的消息直接撤掉（撤回、过期、同店别的设备已确认），不提示。
    /// 有本次运行第一次见到的消息时：空闲 → 大卡片，不空闲 → 消息条，两种情况都响一声。
    /// </summary>
    public ScreenMessageBoardEffects ApplyServerList(
        IReadOnlyList<PosScreenMessageDto>? messages,
        DateTimeOffset now,
        bool isIdle)
    {
        var incomingIds = new HashSet<string>(StringComparer.Ordinal);
        var incoming = new List<PosScreenMessageDto>();
        foreach (var message in messages ?? [])
        {
            if (message is null ||
                string.IsNullOrWhiteSpace(message.Id) ||
                _dismissedIds.Contains(message.Id) ||
                !incomingIds.Add(message.Id))
            {
                continue;
            }

            incoming.Add(message);
        }

        var hasNew = false;
        foreach (var message in incoming)
        {
            hasNew |= _seenIds.Add(message.Id);
        }

        _messages.Clear();
        _messages.AddRange(incoming);
        foreach (var staleId in _minimizeCounts.Keys.Where(id => !incomingIds.Contains(id)).ToArray())
        {
            _minimizeCounts.Remove(staleId);
        }

        if (_messages.Count == 0)
        {
            Reset();
            return default;
        }

        if (hasNew)
        {
            _lastSoundAt = now;
            if (isIdle)
            {
                SetForm(ScreenMessageForm.Card);
            }
            else if (Form == ScreenMessageForm.None)
            {
                ShowStripUntilSaleEnds();
            }

            return new ScreenMessageBoardEffects(PlaySound: true);
        }

        if (Form == ScreenMessageForm.None)
        {
            // 列表里都是见过的消息、屏幕上却什么都没有（极少见的先后顺序问题）：按是否空闲恢复显示，不再响。
            if (isIdle)
            {
                SetForm(ScreenMessageForm.Card);
            }
            else
            {
                ShowStripUntilSaleEnds();
            }
        }

        return default;
    }

    /// <summary>
    /// 定时推进（每秒一次，购物车变化时也会立刻推进一次）。
    /// <paramref name="isIdle"/>：购物车为空、没有付款 / 刷卡 / 恢复在进行、不在付款页。
    /// <paramref name="isCardPaymentInProgress"/>：刷卡或刷卡恢复正在进行，此时不能弹大卡片，也不响紧急提示音。
    /// </summary>
    public ScreenMessageBoardEffects Tick(DateTimeOffset now, bool isIdle, bool isCardPaymentInProgress)
    {
        if (_messages.Count == 0)
        {
            return default;
        }

        // 到期的消息本机直接撤掉：断网时轮询拿不到新列表，也不能让过期消息一直留在屏幕上。
        var expiredIds = _messages
            .Where(message => message.ExpiresAtUtc != default && message.ExpiresAtUtc <= now)
            .Select(message => message.Id)
            .ToArray();
        foreach (var expiredId in expiredIds)
        {
            Remove(expiredId);
        }

        if (_messages.Count == 0)
        {
            return default;
        }

        if (isIdle)
        {
            _cardPinnedWhileBusy = false;
        }

        if (Form == ScreenMessageForm.Card &&
            (isCardPaymentInProgress || (!isIdle && !_cardPinnedWhileBusy)))
        {
            // 大卡片显示中开始收银（比如扫了第一件商品）：自动变消息条，不计入手动收起次数。
            SetForm(ScreenMessageForm.Strip);
        }

        var playSound = false;
        if (Form == ScreenMessageForm.Strip)
        {
            if (!isIdle)
            {
                _stripIdleSince = null;
                _reopenWhenSaleEnds = true;
            }
            else if (!isCardPaymentInProgress)
            {
                _stripIdleSince ??= now;
                if (_reopenWhenSaleEnds || now - _stripIdleSince.Value >= IdleReopenDelay)
                {
                    // 这一单收完了，或点「先收银」后连续空闲满 30 秒：变回大卡片。普通消息不再响，紧急消息照样响。
                    SetForm(ScreenMessageForm.Card);
                    playSound = HasUrgent;
                }
            }
        }

        if (!playSound &&
            HasUrgent &&
            !isCardPaymentInProgress &&
            (_lastSoundAt is null || now - _lastSoundAt.Value >= UrgentSoundInterval))
        {
            playSound = true;
        }

        if (playSound)
        {
            _lastSoundAt = now;
        }

        return new ScreenMessageBoardEffects(playSound);
    }

    /// <summary>点「先收银」：大卡片变消息条，这条消息的手动收起次数加 1；收完下一单再弹，没有下一单就 30 秒后弹。</summary>
    public bool Minimize(DateTimeOffset now)
    {
        if (Form != ScreenMessageForm.Card || Current is not { } current)
        {
            return false;
        }

        _minimizeCounts[current.Id] = GetMinimizeCount(current.Id) + 1;
        SetForm(ScreenMessageForm.Strip);
        _stripIdleSince = now;
        return true;
    }

    /// <summary>
    /// 点消息条：展开成大卡片。刷卡进行中不展开（大卡片会盖住刷卡终端弹窗）。
    /// 不空闲时展开的大卡片不会被自动收回，直到重新空闲。
    /// </summary>
    public bool Expand(bool isIdle, bool isCardPaymentInProgress)
    {
        if (Form != ScreenMessageForm.Strip || Current is null || isCardPaymentInProgress)
        {
            return false;
        }

        SetForm(ScreenMessageForm.Card);
        _cardPinnedWhileBusy = !isIdle;
        return true;
    }

    /// <summary>
    /// 撤掉一条消息（确认成功、服务端回 404、本地判定到期）。后面还有消息时保持当前形态，自动显示下一条。
    /// </summary>
    public void Remove(string messageId)
    {
        _dismissedIds.Add(messageId);
        _minimizeCounts.Remove(messageId);
        _messages.RemoveAll(message => string.Equals(message.Id, messageId, StringComparison.Ordinal));
        if (_messages.Count == 0)
        {
            Reset();
        }
    }

    // 收银中到的消息：先用消息条。这一单可能在下一次推进之前就结束，所以在这里就记下「收完要弹」。
    private void ShowStripUntilSaleEnds()
    {
        SetForm(ScreenMessageForm.Strip);
        _reopenWhenSaleEnds = true;
    }

    private void SetForm(ScreenMessageForm form)
    {
        Form = form;
        _stripIdleSince = null;
        _reopenWhenSaleEnds = false;
        _cardPinnedWhileBusy = false;
    }

    private void Reset()
    {
        SetForm(ScreenMessageForm.None);
        _lastSoundAt = null;
    }
}
