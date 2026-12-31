namespace Hbpos.Client.Wpf.Services.Zeller;

public enum ZellerPairingState
{
    /// <summary>这次打开设置页还没有检查过。</summary>
    NotChecked,

    Paired,

    /// <summary>SDK 说这台收银机还没有和刷卡机配对。</summary>
    NotPaired,

    /// <summary>店长关掉了 Zeller 的配对窗口，或者取消了配对。</summary>
    Cancelled,

    /// <summary>检查或配对没能完成：Zeller 组件启动失败、连不上网、SDK 没有应答等。</summary>
    Failed
}

/// <summary>一次配对检查的结论。Detail 是 SDK 或网关给的原因，只用于显示和日志。</summary>
public sealed record ZellerPairingCheck(ZellerPairingState State, ZellerErrorType? ErrorType = null, string? Detail = null)
{
    public static ZellerPairingCheck NotChecked { get; } = new(ZellerPairingState.NotChecked);

    public bool IsPaired => State == ZellerPairingState.Paired;

    /// <summary>
    /// 失败原因提到 WebView2：Zeller SDK 的配对窗口要用的 WebView2 运行时缺失或起不来（多见于没装运行时的 Windows 10）。
    /// 设置页据此显示能照着做的提示，而不是 SDK 的英文原文。
    /// </summary>
    public bool IsWebView2RuntimeProblem =>
        State == ZellerPairingState.Failed
        && Detail?.Contains("WebView2", StringComparison.OrdinalIgnoreCase) == true;
}

/// <summary>
/// 设置页的 Zeller 部分：检查配对、配对刷卡机、启用 Zeller。
/// </summary>
/// <remarks>
/// 中文注释：配对在现场做：刷卡机和收银机各自登录 Zeller 账号，在收银机上由 SDK 自己的窗口选择对应的刷卡机，
/// 不经过我们的服务端，也不上报。配对信息由 SDK 保存在本机（DPAPI），我们只存「启用了 Zeller」这一个设置，
/// 所以启用时不动 Square / Linkly 的任何字段，换回去时它们还在。
/// 配对窗口是 SDK 的 WinForms 窗口，自带置顶：配对期间暂停主窗口的扫码输入和抢焦点。
/// </remarks>
public sealed class ZellerSettingsCoordinator
{
    private readonly IZellerTerminalGateway _gateway;
    private readonly Func<CardTerminalConfiguration, CancellationToken, Task> _saveConfigurationAsync;
    private readonly IScannerInputSuspension? _scannerSuspension;
    private readonly Action<string>? _log;
    private readonly Func<bool, CancellationToken, Task>? _saveUnmatchedRefundOptionAsync;

    public ZellerSettingsCoordinator(
        IZellerTerminalGateway gateway,
        Func<CardTerminalConfiguration, CancellationToken, Task> saveConfigurationAsync,
        IScannerInputSuspension? scannerSuspension = null,
        Action<string>? log = null,
        Func<bool, CancellationToken, Task>? saveUnmatchedRefundOptionAsync = null)
    {
        _gateway = gateway ?? throw new ArgumentNullException(nameof(gateway));
        _saveConfigurationAsync = saveConfigurationAsync ?? throw new ArgumentNullException(nameof(saveConfigurationAsync));
        _scannerSuspension = scannerSuspension;
        _log = log;
        _saveUnmatchedRefundOptionAsync = saveUnmatchedRefundOptionAsync;
    }

    /// <summary>
    /// 保存「允许无关联退款」开关（默认关闭）。只写这一个设置，不改处理器，也不要求已配对。
    /// 打开后，Zeller 收银机遇到没有交易号的 Zeller 原付款（主管确认已付款的未核实付款）时，
    /// 可以在刷卡机上刷一张卡退款，钱退到刷的那张卡，不一定是原卡。
    /// </summary>
    public async Task SetAllowUnmatchedRefundAsync(bool allow, CancellationToken cancellationToken = default)
    {
        if (_saveUnmatchedRefundOptionAsync is null)
        {
            throw new InvalidOperationException("Saving the Zeller unmatched refund option is not configured.");
        }

        await _saveUnmatchedRefundOptionAsync(allow, cancellationToken).ConfigureAwait(false);
        Log($"unmatched refund {(allow ? "enabled" : "disabled")}");
    }

    /// <summary>检查是否已配对：不弹窗，已配对约几秒返回。</summary>
    public async Task<ZellerPairingCheck> CheckAsync(CancellationToken cancellationToken = default)
    {
        Log("checking pairing");
        var check = Classify(await _gateway.InitialiseAsync(cancellationToken).ConfigureAwait(false));
        Log($"pairing check finished state={check.State} error={check.ErrorType}");
        return check;
    }

    /// <summary>
    /// 配对：弹出 SDK 自己的窗口，店长在里面登录并选择刷卡机。没有总时长，只响应取消。
    /// 窗口打开期间暂停扫码输入；已经配对过时窗口不出现，几秒后直接返回成功。
    /// </summary>
    public async Task<ZellerPairingCheck> PairAsync(CancellationToken cancellationToken = default)
    {
        Log("pairing started");
        using var suspension = _scannerSuspension?.Suspend("zeller pairing");
        var check = Classify(await _gateway.SetupAsync(cancellationToken).ConfigureAwait(false));
        Log($"pairing finished state={check.State} error={check.ErrorType}");
        return check;
    }

    /// <summary>
    /// 启用 Zeller：把处理器存成 Zeller，其余设置原样保留。必须是刚检查或配对成功之后，否则抛出异常。
    /// 返回保存后的配置，调用方据此刷新界面。
    /// </summary>
    public async Task<CardTerminalConfiguration> EnableAsync(
        CardTerminalConfiguration current,
        ZellerPairingCheck pairing,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(current);
        ArgumentNullException.ThrowIfNull(pairing);
        if (!pairing.IsPaired)
        {
            throw new InvalidOperationException("Zeller can only be enabled after the terminal is paired.");
        }

        var configuration = current with { Processor = CardProcessorKind.Zeller };
        await _saveConfigurationAsync(configuration, cancellationToken).ConfigureAwait(false);
        Log("zeller enabled");
        return configuration;
    }

    internal static ZellerPairingCheck Classify(ZellerPairingResult result)
    {
        ArgumentNullException.ThrowIfNull(result);
        if (result.IsPaired)
        {
            return new ZellerPairingCheck(ZellerPairingState.Paired);
        }

        return result.ErrorType switch
        {
            ZellerErrorType.SetupRequired => new ZellerPairingCheck(ZellerPairingState.NotPaired, result.ErrorType, result.Message),
            ZellerErrorType.Cancelled => new ZellerPairingCheck(ZellerPairingState.Cancelled, result.ErrorType, result.Message),
            _ => new ZellerPairingCheck(ZellerPairingState.Failed, result.ErrorType, result.Message)
        };
    }

    private void Log(string message) => _log?.Invoke(message);
}
