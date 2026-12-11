using System.Reflection;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.Linkly;

namespace Hbpos.Client.Tests;

/// <summary>
/// 付款页按联网状态放开或禁用付款方式：
/// 有网络、服务器断开——直连的刷卡机照常，代金券不能用；没有网络——刷卡位置换成手动刷卡，只剩现金和手动刷卡。
/// 退款模式不受这套规则影响（见 PosTerminalCashPaymentViewModelTests 里离线退代金券的用例）。
/// </summary>
public sealed class PaymentLinkStateViewModelTests
{
    [Fact]
    public async Task Server_down_keeps_a_direct_terminal_and_blocks_voucher()
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        using var vm = await CreateAsync(fixture, Configuration(CardProcessorKind.Zeller), Online(fixture));
        // 在线时没有提示，代金券输入窗能打开。
        Assert.False(vm.IsPaymentLinkNoticeVisible);
        Assert.Equal(string.Empty, vm.PaymentLinkNoticeText);
        vm.OpenVoucherEntryCommand.Execute(null);
        Assert.True(vm.IsVoucherEntryDialogOpen);

        vm.Session = ServerDown(fixture);

        // 开着的代金券输入窗被收起，付款方式退回现金；Zeller 刷卡机不经我们的服务器，照常显示。
        Assert.False(vm.IsVoucherEntryDialogOpen);
        Assert.True(vm.IsCashSelected);
        Assert.False(vm.OpenVoucherEntryCommand.CanExecute(null));
        Assert.False(vm.SelectVoucherCommand.CanExecute(null));
        Assert.True(vm.IsIntegratedCardPaymentVisible);
        Assert.False(vm.IsManualCardPaymentVisible);
        Assert.True(vm.IsPaymentLinkNoticeVisible);
        Assert.Equal("payment.link.notice.serverUnreachable", vm.PaymentLinkNoticeText);

        // 直接执行被禁用按钮的命令也进不了工作流，并说明是联网原因而不是「设置里关了」。
        vm.VoucherCodeText = "VOUCHER-TEST";
        await vm.SelectVoucherCommand.ExecuteAsync(null);
        Assert.Empty(vm.PaymentTenders);
        Assert.Equal("payment.link.status.serverUnreachable", vm.StatusMessage);
    }

    [Fact]
    public async Task No_network_replaces_the_card_button_with_manual_card()
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        // 设置里没开「使用手动刷卡」，也没开代金券。
        using var vm = await CreateAsync(
            fixture,
            Configuration(CardProcessorKind.Zeller),
            NoNetwork(fixture),
            new PaymentMethodSettings());

        Assert.False(vm.IsIntegratedCardPaymentVisible);
        Assert.True(vm.IsManualCardPaymentVisible);
        Assert.False(vm.SelectCardCommand.CanExecute(null));
        Assert.True(vm.OpenManualCardCommand.CanExecute(null));
        Assert.Equal("payment.link.notice.noNetwork", vm.PaymentLinkNoticeText);

        await vm.SelectCardCommand.ExecuteAsync(null);
        Assert.Empty(vm.PaymentTenders);
        Assert.Equal(0, fixture.CloudApi.SendCount);
        Assert.Equal("payment.link.status.noNetwork", vm.StatusMessage);

        vm.OpenManualCardCommand.Execute(null);
        Assert.True(vm.IsManualCardDialogOpen);
    }

    [Theory]
    // Zeller：服务器断开照常，没有网络才换成手动刷卡。
    [InlineData(CardProcessorKind.Zeller, LinklyConnectionMode.LocalIp, false, false, false)]
    [InlineData(CardProcessorKind.Zeller, LinklyConnectionMode.LocalIp, false, true, true)]
    // Square：直连就绪时与 Zeller 一样；没开直连（或令牌过期）时服务器一断就刷不了。
    [InlineData(CardProcessorKind.Square, LinklyConnectionMode.LocalIp, true, false, false)]
    [InlineData(CardProcessorKind.Square, LinklyConnectionMode.LocalIp, true, true, true)]
    [InlineData(CardProcessorKind.Square, LinklyConnectionMode.LocalIp, false, false, true)]
    // Linkly：经我们服务器的云端后台模式服务器一断就刷不了；云端直连只要外网；门店局域网直连两种离线都不动。
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.CloudBackendAsync, false, false, true)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.CloudDirectSync, false, false, false)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.CloudDirectSync, false, true, true)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.LocalIp, false, false, false)]
    [InlineData(CardProcessorKind.Linkly, LinklyConnectionMode.LocalIp, false, true, false)]
    public async Task Card_button_follows_the_terminal_channel_and_link_state(
        CardProcessorKind processor,
        LinklyConnectionMode linklyMode,
        bool squareDirectReady,
        bool noNetwork,
        bool expectManualCardFallback)
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        using var vm = await CreateAsync(
            fixture,
            Configuration(processor, linklyMode),
            noNetwork ? NoNetwork(fixture) : ServerDown(fixture),
            squareDirect: squareDirectReady
                ? new SquareDirectStatus(
                    true,
                    SquareDirectServerState.Enabled,
                    true,
                    DateTimeOffset.UtcNow.AddHours(1),
                    TimeSpan.FromHours(1))
                : null);

        Assert.Equal(expectManualCardFallback, vm.IsManualCardPaymentVisible);
        Assert.Equal(!expectManualCardFallback, vm.IsIntegratedCardPaymentVisible);
        // 没有本地化服务时文案取值就是资源键，可直接比对用了哪一条提示。
        Assert.Equal(
            noNetwork
                // 刷卡按钮没被换掉（走门店局域网的 Linkly）时，不说「只能收现金或手动刷卡」。
                ? expectManualCardFallback
                    ? "payment.link.notice.noNetwork"
                    : "payment.link.notice.noNetworkCardKept"
                : expectManualCardFallback
                    ? "payment.link.notice.serverUnreachableCard"
                    : "payment.link.notice.serverUnreachable",
            vm.PaymentLinkNoticeText);
    }

    [Fact]
    public async Task Manual_card_fallback_stays_until_the_open_dialog_is_closed_after_the_link_recovers()
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        using var vm = await CreateAsync(fixture, Configuration(CardProcessorKind.Zeller), NoNetwork(fixture));
        vm.OpenManualCardCommand.Execute(null);
        Assert.True(vm.IsManualCardDialogOpen);

        // 收银员正在独立刷卡机上收款时网络恢复：窗口不关、入口不收回，确认不会失败。
        vm.Session = Online(fixture);
        Assert.True(vm.IsManualCardDialogOpen);
        Assert.True(vm.IsManualCardPaymentVisible);
        Assert.False(vm.IsIntegratedCardPaymentVisible);

        vm.CancelManualCardCommand.Execute(null);
        Assert.False(vm.IsManualCardDialogOpen);
        Assert.False(vm.IsManualCardPaymentVisible);
        Assert.True(vm.IsIntegratedCardPaymentVisible);
    }

    [Fact]
    public async Task Link_state_changes_refresh_the_open_payment_page()
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        using var vm = await CreateAsync(fixture, Configuration(CardProcessorKind.Zeller), Online(fixture));
        var changed = new List<string?>();
        vm.PropertyChanged += (_, e) => changed.Add(e.PropertyName);
        var cardCommandChanges = 0;
        vm.SelectCardCommand.CanExecuteChanged += (_, _) => cardCommandChanges++;

        vm.Session = NoNetwork(fixture);

        Assert.Contains(nameof(PaymentViewModel.IsIntegratedCardPaymentVisible), changed);
        Assert.Contains(nameof(PaymentViewModel.IsManualCardPaymentVisible), changed);
        Assert.Contains(nameof(PaymentViewModel.PaymentLinkNoticeText), changed);
        Assert.Contains(nameof(PaymentViewModel.IsPaymentLinkNoticeVisible), changed);
        Assert.True(cardCommandChanges > 0);
        Assert.True(vm.IsManualCardPaymentVisible);

        vm.Session = Online(fixture);

        Assert.False(vm.IsPaymentLinkNoticeVisible);
        Assert.False(vm.IsManualCardPaymentVisible);
        Assert.True(vm.IsIntegratedCardPaymentVisible);
    }

    [Fact]
    public async Task Manual_card_setting_is_untouched_and_gets_the_plain_server_down_notice()
    {
        await using var fixture = await PaymentFlowTestFixture.CreateAsync(new ScriptedLinklyCloudApi(false));
        // 设置里本来就用手动刷卡：没有集成刷卡可禁用，提示里不点名刷卡机。
        using var vm = await CreateAsync(
            fixture,
            Configuration(CardProcessorKind.Linkly, LinklyConnectionMode.CloudBackendAsync),
            ServerDown(fixture),
            new PaymentMethodSettings(UseManualCard: true, VoucherEnabled: true));

        Assert.True(vm.IsManualCardPaymentVisible);
        Assert.False(vm.IsIntegratedCardPaymentVisible);
        Assert.Equal("payment.link.notice.serverUnreachable", vm.PaymentLinkNoticeText);
    }

    private static PosSessionState Online(PaymentFlowTestFixture fixture) =>
        fixture.Session with { IsOnline = true, IsNetworkAvailable = true };

    private static PosSessionState ServerDown(PaymentFlowTestFixture fixture) =>
        fixture.Session with { IsOnline = false, IsNetworkAvailable = true };

    private static PosSessionState NoNetwork(PaymentFlowTestFixture fixture) =>
        fixture.Session with { IsOnline = false, IsNetworkAvailable = false };

    private static CardTerminalConfiguration Configuration(
        CardProcessorKind processor,
        LinklyConnectionMode linklyMode = LinklyConnectionMode.LocalIp) =>
        CardTerminalConfiguration.Default with { Processor = processor, LinklyConnectionMode = linklyMode };

    private static async Task<PaymentViewModel> CreateAsync(
        PaymentFlowTestFixture fixture,
        CardTerminalConfiguration configuration,
        PosSessionState session,
        PaymentMethodSettings? settings = null,
        SquareDirectStatus? squareDirect = null)
    {
        var setup = DispatchProxy.Create<ICardTerminalSetupService, LinkSetupFake>();
        var script = (LinkSetupFake)(object)setup;
        script.Configuration = configuration;
        if (squareDirect is not null)
        {
            script.SquareDirect = squareDirect;
        }

        var vm = new PaymentViewModel(
            fixture.CreateSaleCart(),
            fixture.Workflow,
            session,
            cardTerminalSetupService: setup,
            paymentMethodSettingsService: new MutablePaymentMethodSettingsService(
                settings ?? new PaymentMethodSettings(VoucherEnabled: true)));
        // 与进付款页时一样：先读付款方式设置，再读刷卡配置（这里才知道这条刷卡通道靠什么才能刷）。
        await vm.RefreshPaymentMethodSettingsAsync();
        await vm.RefreshLinklyCloudTerminalsAsync();
        return vm;
    }

    // 付款页只会读配置、读直连 Square 的本机状态、列 Linkly 云端终端；DispatchProxy 不走接口默认实现，都要显式给。
    public class LinkSetupFake : DispatchProxy
    {
        public CardTerminalConfiguration Configuration { get; set; } = CardTerminalConfiguration.Default;

        public SquareDirectStatus SquareDirect { get; set; } =
            new(false, SquareDirectServerState.Unknown, false, null, null);

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            return targetMethod?.Name switch
            {
                nameof(ICardTerminalSetupService.LoadConfigurationAsync) or
                nameof(ICardTerminalSetupService.LoadConfigurationWithoutTokenStatusAsync) =>
                    Task.FromResult(Configuration),
                nameof(ICardTerminalSetupService.GetSquareDirectStatusAsync) =>
                    Task.FromResult(SquareDirect),
                // 非 Active 目录：付款页沿用共享凭据流程，不启用一对一终端选择。
                nameof(ICardTerminalSetupService.ListLinklyCloudBackendTerminalsAsync) =>
                    Task.FromResult(new LinklyCloudTerminalListResponse("Production", null, null, [])),
                _ => throw new NotSupportedException(
                    $"Payment link state test does not use {targetMethod?.Name}.")
            };
        }
    }
}
