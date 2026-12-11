using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 付款页按联网状态放开或禁用付款方式（规则见 <see cref="PaymentLinkRules"/>）。
/// 只管「新收一笔款」：退款模式不在这里改（退现金、退回原卡照旧，退代金券原来就有离线拦截）；
/// 已经开始的刷卡、未知结果恢复、已确认待保存的手动刷卡都不受影响。
/// </summary>
public partial class PaymentViewModel
{
    // 进付款页时随刷卡配置一起读入；读到之前按「不受限制」处理，不凭空禁用刷卡。
    private CardLinkDependency _cardLinkDependency = CardLinkDependency.None;
    private int _cardLinkDependencyLoadVersion;
    private PosLinkState _appliedLinkState = PosLinkState.Online;

    // 这次手动刷卡窗口是不是因为刷卡机连不上才放出来的；窗口开着（或已确认待保存）期间入口不能被收回。
    private bool _manualCardOpenedAsLinkFallback;

    /// <summary>设置里用的是集成刷卡（没开「使用手动刷卡」）。只看设置，不看联网状态。</summary>
    private bool IsIntegratedCardConfigured => !_paymentMethodSettings.UseManualCard;

    private bool IsCardBlockedByLink =>
        IsPaymentMode && IsIntegratedCardConfigured &&
        PaymentLinkRules.IsCardBlocked(_cardLinkDependency, Session.LinkState);

    private bool IsVoucherBlockedByLink =>
        IsPaymentMode && PaymentLinkRules.IsVoucherBlocked(Session.LinkState);

    /// <summary>
    /// 刷卡机因联网状态刷不了时，原来的刷卡按钮位置换成手动刷卡（设置里没开也放出）。
    /// 收银员正在独立刷卡机上收款时网络恢复，窗口没关之前入口保持不变，确认不会失败。
    /// </summary>
    private bool IsManualCardLinkFallbackActive =>
        IsIntegratedCardConfigured &&
        (IsCardBlockedByLink ||
         (_manualCardOpenedAsLinkFallback && (IsManualCardDialogOpen || IsManualCardSavePending)));

    /// <summary>付款方式上方的提示：哪些方式因为联网状态暂时不能用、该改用什么。在线或非收款模式时为空。</summary>
    public string PaymentLinkNoticeText
    {
        get
        {
            if (!IsPaymentMode) return string.Empty;
            return Session.LinkState switch
            {
                // 刷卡机走门店局域网（或没配置刷卡机）时刷卡按钮不动，提示里就不能写「只能收现金或手动刷卡」。
                PosLinkState.NoNetwork when IsIntegratedCardConfigured && !IsCardBlockedByLink =>
                    T("payment.link.notice.noNetworkCardKept"),
                PosLinkState.NoNetwork => T("payment.link.notice.noNetwork"),
                PosLinkState.ServerUnreachable when IsCardBlockedByLink => string.Format(
                    _localization?.CurrentCulture,
                    T("payment.link.notice.serverUnreachableCard"),
                    string.IsNullOrEmpty(CardProviderBadgeText) ? CardMethodText : CardProviderBadgeText),
                PosLinkState.ServerUnreachable => T("payment.link.notice.serverUnreachable"),
                _ => string.Empty
            };
        }
    }

    public bool IsPaymentLinkNoticeVisible => PaymentLinkNoticeText.Length > 0;

    private bool IsPaymentMethodBlockedByLink(PaymentMethodKind method) => method switch
    {
        PaymentMethodKind.Card => IsCardBlockedByLink,
        PaymentMethodKind.Voucher => IsVoucherBlockedByLink,
        _ => false
    };

    private string PaymentLinkBlockedStatusKey => Session.LinkState == PosLinkState.NoNetwork
        ? "payment.link.status.noNetwork"
        : "payment.link.status.serverUnreachable";

    /// <summary>
    /// 重新读刷卡通道的联网依赖。全部是本机读取（配置、直连 Square 的开关和令牌），不联网。
    /// </summary>
    private async Task RefreshCardLinkDependencyAsync(CardTerminalConfiguration? loadedConfiguration = null)
    {
        if (_cardTerminalSetupService is null || _disposed) return;
        var version = ++_cardLinkDependencyLoadVersion;
        try
        {
            var configuration = loadedConfiguration
                ?? await _cardTerminalSetupService.LoadConfigurationWithoutTokenStatusAsync();
            var squareDirectReady = configuration.Processor == CardProcessorKind.Square &&
                PaymentLinkRules.IsSquareDirectReady(
                    await _cardTerminalSetupService.GetSquareDirectStatusAsync(configuration.Environment));
            if (_disposed || version != _cardLinkDependencyLoadVersion) return;
            _cardLinkDependency = PaymentLinkRules.ResolveCardDependency(
                configuration.Processor,
                configuration.LinklyConnectionMode,
                squareDirectReady);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 读不到就沿用上一次的结论，不因为一次本机读取失败改变按钮状态。
            ConsoleLog.Write("Payment", $"card link dependency refresh failed error={ex.GetType().Name}");
            return;
        }

        ApplyPaymentLinkState();
    }

    /// <summary>联网状态或刷卡通道依赖变了之后，刷新按钮、提示，并把已经不能用的选择退回现金。</summary>
    private void ApplyPaymentLinkState()
    {
        if (_disposed) return;
        _appliedLinkState = Session.LinkState;
        // 与设置变更同一条规则：只改之后的入口，正在进行的交易和恢复 / 保存身份保持原状。
        if (!IsPaymentInteractionLocked && !_cardSession.IsActive && !IsManualCardSavePending)
        {
            if (IsVoucherBlockedByLink && IsVoucherEntryDialogOpen) CancelVoucherEntry();
            // 只在「被联网状态挡住」时退回现金；设置没读完、设置里关掉等情况仍由原有逻辑处理。
            if (IsPaymentMethodBlockedByLink(SelectedPaymentMethod)) SelectedPaymentMethod = PaymentMethodKind.Cash;
        }

        RaisePaymentLinkProperties();
        NotifyPaymentCommandStates();
    }

    private void RaisePaymentLinkProperties()
    {
        OnPropertyChanged(nameof(IsIntegratedCardPaymentVisible));
        OnPropertyChanged(nameof(IsManualCardPaymentVisible));
        OnPropertyChanged(nameof(IsLinklyCloudTerminalSelectorVisible));
        OnPropertyChanged(nameof(CanSwitchLinklyCloudTerminal));
        OnPropertyChanged(nameof(PaymentLinkNoticeText));
        OnPropertyChanged(nameof(IsPaymentLinkNoticeVisible));
    }

    /// <summary>会话变化时调用：联网状态真的变了才重读直连 Square 的状态（令牌可能刚过期或刚领到）。</summary>
    private void OnSessionLinkStateMayHaveChanged()
    {
        if (Session.LinkState != _appliedLinkState && Session.LinkState != PosLinkState.Online)
        {
            _ = RefreshCardLinkDependencyAsync();
        }

        ApplyPaymentLinkState();
    }
}
