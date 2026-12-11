using Hbpos.Client.Wpf.Models;

namespace Hbpos.Client.Wpf.Services;

/// <summary>集成刷卡这条通道要靠什么才能刷。</summary>
public enum CardLinkDependency
{
    /// <summary>不受联网状态限制：没配置刷卡机，或刷卡机走门店局域网（Linkly 本地 IP）。</summary>
    None,

    /// <summary>要有网络，但不经我们的服务器：Zeller、已开直连的 Square、Linkly 云端直连。</summary>
    Internet,

    /// <summary>要经我们的服务器：Linkly 云端后台模式、没开直连（或令牌过期）的 Square。</summary>
    Server
}

/// <summary>
/// 联网状态与付款方式的对应规则（与大屏收银一致）：
/// 有网络但服务器断开——Zeller、Square 直连照常，代金券和经服务器的刷卡不能用；
/// 没有网络——只剩现金和手动刷卡。走门店局域网的 Linkly 不在这里管。
/// </summary>
public static class PaymentLinkRules
{
    public static CardLinkDependency ResolveCardDependency(
        CardProcessorKind processor,
        LinklyConnectionMode linklyConnectionMode,
        bool squareDirectReady) => processor switch
    {
        CardProcessorKind.Zeller => CardLinkDependency.Internet,
        CardProcessorKind.Square => squareDirectReady ? CardLinkDependency.Internet : CardLinkDependency.Server,
        CardProcessorKind.Linkly => CardTerminalSettings.NormalizeLinklyConnectionMode(linklyConnectionMode) switch
        {
            LinklyConnectionMode.CloudBackendAsync => CardLinkDependency.Server,
            LinklyConnectionMode.CloudDirectSync => CardLinkDependency.Internet,
            _ => CardLinkDependency.None
        },
        _ => CardLinkDependency.None
    };

    /// <summary>直连 Square 现在能不能用：本机开关开着、总部没关、手里的令牌还没过期。</summary>
    public static bool IsSquareDirectReady(SquareDirectStatus status) =>
        status.IsActive && status.Remaining is { } remaining && remaining > TimeSpan.Zero;

    public static bool IsCardBlocked(CardLinkDependency dependency, PosLinkState linkState) => linkState switch
    {
        PosLinkState.ServerUnreachable => dependency == CardLinkDependency.Server,
        PosLinkState.NoNetwork => dependency != CardLinkDependency.None,
        _ => false
    };

    /// <summary>代金券的查询、锁定、核销都经我们的服务器，两种离线都不能用。</summary>
    public static bool IsVoucherBlocked(PosLinkState linkState) => linkState != PosLinkState.Online;
}
