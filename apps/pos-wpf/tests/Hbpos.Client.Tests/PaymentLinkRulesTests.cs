using System.Xml.Linq;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Tests;

/// <summary>
/// 联网状态与付款方式的对应规则：
/// 有网络但服务器断开——Zeller、Square 直连照常，代金券和经服务器的刷卡不能用；没有网络——只剩现金和手动刷卡。
/// </summary>
public sealed class PaymentLinkRulesTests
{
    private static PosSessionState Session => new("HB POS", "S001", "Main Store", "POS-01", "C001", "Alice", true, 0);

    [Theory]
    // Zeller 刷卡机自己连外网，不经我们的服务器。
    [InlineData(CardProcessorKind.Zeller, LinklyConnectionMode.LocalIp, false, CardLinkDependency.Internet)]
    // Square：直连就绪时只要外网；没开直连或令牌过期就要经我们的服务器。
    [InlineData(CardProcessorKind.Square, LinklyConnectionMode.LocalIp, true, CardLinkDependency.Internet)]
    [InlineData(CardProcessorKind.Square, LinklyConnectionMode.LocalIp, false, CardLinkDependency.Server)]
    // Linkly：门店局域网直连不受联网状态限制；云端直连要外网；云端后台模式要经我们的服务器。
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.LocalIp, false, CardLinkDependency.None)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.CloudDirectSync, false, CardLinkDependency.Internet)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.CloudBackendAsync, false, CardLinkDependency.Server)]
    [InlineData(CardProcessorKind.None, LinklyConnectionMode.LocalIp, false, CardLinkDependency.None)]
    public void Card_dependency_follows_how_the_terminal_is_reached(
        CardProcessorKind processor,
        LinklyConnectionMode linklyMode,
        bool squareDirectReady,
        CardLinkDependency expected)
    {
        Assert.Equal(expected, PaymentLinkRules.ResolveCardDependency(processor, linklyMode, squareDirectReady));
    }

    [Theory]
    [InlineData(CardLinkDependency.None, PosLinkState.Online, false)]
    [InlineData(CardLinkDependency.None, PosLinkState.ServerUnreachable, false)]
    [InlineData(CardLinkDependency.None, PosLinkState.NoNetwork, false)]
    [InlineData(CardLinkDependency.Internet, PosLinkState.Online, false)]
    // 有网络、服务器断开：直连的刷卡机照常可用。
    [InlineData(CardLinkDependency.Internet, PosLinkState.ServerUnreachable, false)]
    [InlineData(CardLinkDependency.Internet, PosLinkState.NoNetwork, true)]
    [InlineData(CardLinkDependency.Server, PosLinkState.Online, false)]
    [InlineData(CardLinkDependency.Server, PosLinkState.ServerUnreachable, true)]
    [InlineData(CardLinkDependency.Server, PosLinkState.NoNetwork, true)]
    public void Card_is_blocked_only_when_its_dependency_is_missing(
        CardLinkDependency dependency,
        PosLinkState linkState,
        bool expectedBlocked)
    {
        Assert.Equal(expectedBlocked, PaymentLinkRules.IsCardBlocked(dependency, linkState));
    }

    [Theory]
    [InlineData(PosLinkState.Online, false)]
    [InlineData(PosLinkState.ServerUnreachable, true)]
    [InlineData(PosLinkState.NoNetwork, true)]
    public void Voucher_needs_our_server_in_both_offline_states(PosLinkState linkState, bool expectedBlocked)
    {
        Assert.Equal(expectedBlocked, PaymentLinkRules.IsVoucherBlocked(linkState));
    }

    [Fact]
    public void Square_direct_is_ready_only_with_both_switches_on_and_an_unexpired_token()
    {
        var validUntil = DateTimeOffset.UtcNow.AddHours(1);
        var ready = new SquareDirectStatus(true, SquareDirectServerState.Enabled, true, validUntil, TimeSpan.FromHours(1));

        Assert.True(PaymentLinkRules.IsSquareDirectReady(ready));
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { LocalEnabled = false }));
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { ServerState = SquareDirectServerState.Disabled }));
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { HasCredential = false }));
        // 令牌已过期或读不到剩余时间：下一笔不会走直连，按「要经服务器」算。
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { Remaining = TimeSpan.Zero }));
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { Remaining = TimeSpan.FromMinutes(-1) }));
        Assert.False(PaymentLinkRules.IsSquareDirectReady(ready with { Remaining = null }));
    }

    [Fact]
    public void Session_link_state_separates_server_down_from_no_network()
    {
        Assert.Equal(PosLinkState.Online, Session.LinkState);
        // 没有单独探测过设备网络时按「有网络」算，不凭空说没有网络。
        Assert.Equal(PosLinkState.ServerUnreachable, (Session with { IsOnline = false }).LinkState);
        Assert.Equal(
            PosLinkState.NoNetwork,
            (Session with { IsOnline = false, IsNetworkAvailable = false }).LinkState);
        // 服务器连得上就是在线，不管设备网络那一位是什么。
        Assert.Equal(PosLinkState.Online, (Session with { IsNetworkAvailable = false }).LinkState);
    }

    [Fact]
    public void Status_text_keys_differ_for_the_two_offline_states_and_default_value_is_never_online()
    {
        Assert.Equal("pos.status.online", PosLinkState.Online.ToStatusTextKey());
        Assert.Equal("pos.status.serverUnreachable", PosLinkState.ServerUnreachable.ToStatusTextKey());
        Assert.Equal("pos.status.noNetwork", PosLinkState.NoNetwork.ToStatusTextKey());
        // 没赋值的默认值（测试里的空实现会返回它）不能被当成在线。
        Assert.NotEqual(PosLinkState.Online, default(PosLinkState));
        Assert.Equal("pos.status.serverUnreachable", default(PosLinkState).ToStatusTextKey());
    }

    [Fact]
    public void Link_state_texts_exist_in_both_languages()
    {
        var resourceRoot = Path.Combine(FindRepoRoot(), "apps", "pos-wpf", "src", "Hbpos.Client.Wpf", "Resources");
        string[] keys =
        [
            "pos.status.serverUnreachable",
            "pos.status.noNetwork",
            "payment.link.notice.noNetwork",
            "payment.link.notice.noNetworkCardKept",
            "payment.link.notice.serverUnreachable",
            "payment.link.notice.serverUnreachableCard",
            "payment.link.status.noNetwork",
            "payment.link.status.serverUnreachable"
        ];

        foreach (var file in new[] { "Strings.resx", "Strings.zh-CN.resx" })
        {
            var values = XDocument.Load(Path.Combine(resourceRoot, file)).Root!
                .Elements("data")
                .ToDictionary(
                    element => (string)element.Attribute("name")!,
                    element => (string?)element.Element("value") ?? string.Empty,
                    StringComparer.Ordinal);
            foreach (var key in keys)
            {
                Assert.True(values.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value), $"{file} 缺少 {key}");
            }

            // 这一条要填入刷卡机名称（Zeller / Square / Linkly）。
            Assert.Contains("{0}", values["payment.link.notice.serverUnreachableCard"], StringComparison.Ordinal);
        }
    }

    private static string FindRepoRoot()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        while (current is not null)
        {
            // worktree 里 .git 是文件，主检出里是目录。
            if (Directory.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, ".git")) ||
                File.Exists(Path.Combine(current.FullName, "hb-platform.sln")))
            {
                return current.FullName;
            }

            current = current.Parent;
        }

        throw new DirectoryNotFoundException("Unable to find repository root.");
    }
}
