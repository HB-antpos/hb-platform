using System.Diagnostics;
using System.Windows;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.ViewModels;
using Hbpos.Contracts.Advertisements;

namespace Hbpos.Client.Wpf.Services;

public interface ICustomerDisplayOrchestrator
{
    event EventHandler? Closed;

    /// <summary>客显窗口请求切到全屏（普通模式下双击标题栏）。</summary>
    event EventHandler? FullscreenRequested
    {
        add { }
        remove { }
    }

    /// <summary>客显窗口上点了互换屏幕按钮。</summary>
    event EventHandler? SwapScreensRequested
    {
        add { }
        remove { }
    }

    void LoadFromCart(
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart,
        bool forceAdvertisementRefresh = false,
        bool refreshAdvertisements = true);

    void Prewarm(CustomerDisplayViewModel customerDisplay, PosSessionState session, PosCartService cart)
    {
    }

    CustomerDisplayWindowMode GetNextMode(CustomerDisplayWindowMode currentMode);

    /// <summary>读取本机记住的上次客显模式；从未记录过时为关闭（保持原先启动不自动打开的行为）。</summary>
    Task<CustomerDisplayWindowMode> LoadRememberedModeAsync(CancellationToken cancellationToken = default) =>
        Task.FromResult(CustomerDisplayWindowMode.Closed);

    /// <summary>记住收银员手动选择的客显模式，供下次启动恢复。</summary>
    void RememberMode(CustomerDisplayWindowMode mode)
    {
    }

    /// <summary>主窗口与客显互换所在显示器。</summary>
    CustomerDisplayWindowResult SwapDisplays(CustomerDisplayViewModel customerDisplay, Window owner) =>
        new(CustomerDisplayWindowMode.Closed, null);

    /// <summary>
    /// 本机是否播放客显广告（默认播放）；关闭后客显只显示购物车，不再请求广告接口、不下载素材。
    /// 开关值来自总部下发的设置「customerDisplay.advertisements」，由设置绑定写进客显偏好，这里只读。
    /// </summary>
    bool AdvertisementsEnabled => true;

    /// <summary>
    /// 广告开关变化后让已打开的客显立即生效：关闭时清空广告，开启时重新拉取。
    /// 开关值本身已经由设置绑定写进偏好，这里不负责保存。
    /// </summary>
    void ApplyAdvertisementsSetting(
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart)
    {
    }

    CustomerDisplayWindowResult SetMode(
        CustomerDisplayWindowMode mode,
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart,
        Window? owner);

    /// <summary>
    /// 收银员点了「显示小票二维码」：客显切到「付款完成 + 二维码」画面。
    /// 默认实现为空（测试替身不关心客显内容时不用实现）。
    /// </summary>
    void ShowReceiptQr(CustomerDisplayViewModel customerDisplay, CustomerDisplayReceiptQr receipt)
    {
    }

    /// <summary>收起二维码画面，客显回到按当前购物车显示（空购物车即空闲广告）。</summary>
    void HideReceiptQr(CustomerDisplayViewModel customerDisplay, PosSessionState session, PosCartService cart)
    {
    }
}

public sealed class CustomerDisplayOrchestrator : ICustomerDisplayOrchestrator
{
    private const int AdvertisementTake = 20;
    private static readonly TimeSpan DefaultAdvertisementRefreshInterval = TimeSpan.FromMinutes(5);
    private readonly ICustomerDisplayWindowService customerDisplayWindowService;
    private readonly IAdvertisementApiClient advertisementApiClient;
    private readonly IAdvertisementMediaCache advertisementMediaCache;
    private readonly ICustomerDisplayWindowPreferenceStore? windowPreferences;
    private readonly TimeSpan advertisementRefreshInterval;
    private readonly SemaphoreSlim _advertisementRefreshGate = new(1, 1);
    private IReadOnlyList<AdvertisementPlaybackItemDto> _cachedAdvertisements = [];
    private bool _hasAdvertisementSnapshot;
    private DateTimeOffset _lastAdvertisementRefreshUtc = DateTimeOffset.MinValue;
    private string? _lastAdvertisementStoreCode;
    private CancellationTokenSource? _periodicRefreshCts;
    private CustomerDisplayViewModel? _periodicRefreshCustomerDisplay;
    private string? _periodicRefreshStoreCode;

    public CustomerDisplayOrchestrator(ICustomerDisplayWindowService customerDisplayWindowService)
        : this(customerDisplayWindowService, NullAdvertisementApiClient.Instance)
    {
    }

    public CustomerDisplayOrchestrator(
        ICustomerDisplayWindowService customerDisplayWindowService,
        IAdvertisementApiClient advertisementApiClient,
        IAdvertisementMediaCache? advertisementMediaCache = null,
        ICustomerDisplayWindowPreferenceStore? windowPreferences = null)
        : this(customerDisplayWindowService, advertisementApiClient, DefaultAdvertisementRefreshInterval, advertisementMediaCache, windowPreferences)
    {
    }

    internal CustomerDisplayOrchestrator(
        ICustomerDisplayWindowService customerDisplayWindowService,
        ICustomerDisplayWindowPreferenceStore windowPreferences)
        : this(customerDisplayWindowService, NullAdvertisementApiClient.Instance, DefaultAdvertisementRefreshInterval, advertisementMediaCache: null, windowPreferences)
    {
    }

    internal CustomerDisplayOrchestrator(
        ICustomerDisplayWindowService customerDisplayWindowService,
        IAdvertisementApiClient advertisementApiClient,
        TimeSpan advertisementRefreshInterval,
        IAdvertisementMediaCache? advertisementMediaCache = null,
        ICustomerDisplayWindowPreferenceStore? windowPreferences = null)
    {
        this.customerDisplayWindowService = customerDisplayWindowService;
        this.advertisementApiClient = advertisementApiClient;
        this.advertisementMediaCache = advertisementMediaCache ?? NullAdvertisementMediaCache.Instance;
        this.windowPreferences = windowPreferences;
        this.advertisementRefreshInterval = advertisementRefreshInterval <= TimeSpan.Zero
            ? DefaultAdvertisementRefreshInterval
            : advertisementRefreshInterval;
        customerDisplayWindowService.Closed += (_, _) => StopAdvertisementRefresh();
    }

    public event EventHandler? Closed
    {
        add => customerDisplayWindowService.Closed += value;
        remove => customerDisplayWindowService.Closed -= value;
    }

    public event EventHandler? FullscreenRequested
    {
        add => customerDisplayWindowService.FullscreenRequested += value;
        remove => customerDisplayWindowService.FullscreenRequested -= value;
    }

    public event EventHandler? SwapScreensRequested
    {
        add => customerDisplayWindowService.SwapScreensRequested += value;
        remove => customerDisplayWindowService.SwapScreensRequested -= value;
    }

    public void LoadFromCart(
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart,
        bool forceAdvertisementRefresh = false,
        bool refreshAdvertisements = true)
    {
        if (customerDisplay.IsReceiptQrVisible)
        {
            if (cart.Lines.Count == 0)
            {
                // 关键逻辑：上一单的小票二维码还在展示，而购物车是空的（付款完成后一直为空）。
                // 这时的刷新来自切换客显大小、广告设置变化、定时刷新等，不能按空购物车重装——那会把二维码画面冲回空闲广告。
                // 只同步终端与收银员信息，商品行与二维码保持不动；广告照常在后台刷新，收起二维码后直接可用。
                customerDisplay.TerminalName = session.DeviceCode;
                customerDisplay.ApplyCashier(session);
                if (refreshAdvertisements)
                {
                    StartAdvertisementRefresh(customerDisplay, session.StoreCode, forceAdvertisementRefresh);
                }

                return;
            }

            // 购物车里有商品了 = 下一单已经开始：上一位顾客的二维码必须立刻让位给新购物车。
            customerDisplay.HideReceiptQr();
        }

        var lines = cart.Lines.Select(line => new CustomerDisplayLine(
            line.DisplayName,
            line.LookupCode,
            line.Quantity,
            line.UnitPrice,
            line.ActualAmount)
        {
            ItemNumber = line.ItemNumber,
            ProductImage = line.ProductImage,
            GrossAmount = line.GrossAmount,
            HasDiscount = line.HasDiscount,
            DiscountRateText = line.DiscountRateText
        });
        customerDisplay.TerminalName = session.DeviceCode;
        customerDisplay.ApplyCashier(session);
        customerDisplay.LoadLines(lines, cart.TotalAmount, cart.DiscountAmount);
        if (!refreshAdvertisements)
        {
            return;
        }

        StartAdvertisementRefresh(customerDisplay, session.StoreCode, forceAdvertisementRefresh);
    }

    public void ShowReceiptQr(CustomerDisplayViewModel customerDisplay, CustomerDisplayReceiptQr receipt)
    {
        // 日志只记短码，不记链接：链接里的令牌等同于可以打开小票的凭据。
        ConsoleLog.Write(
            "CustomerDisplay",
            $"receipt-qr show receipt={receipt.ShortCodeDisplay} lines={receipt.Lines.Count} windowMode={customerDisplayWindowService.Mode}");
        customerDisplay.ShowReceiptQr(receipt);
    }

    public void HideReceiptQr(CustomerDisplayViewModel customerDisplay, PosSessionState session, PosCartService cart)
    {
        if (!customerDisplay.IsReceiptQrVisible)
        {
            return;
        }

        ConsoleLog.Write("CustomerDisplay", $"receipt-qr hide receipt={customerDisplay.ReceiptShortCodeDisplay}");
        customerDisplay.HideReceiptQr();
        // 回到按当前购物车显示；这里不必再触发一次广告刷新。
        LoadFromCart(customerDisplay, session, cart, refreshAdvertisements: false);
    }

    public void Prewarm(CustomerDisplayViewModel customerDisplay, PosSessionState session, PosCartService cart)
    {
        var stopwatch = Stopwatch.StartNew();
        ConsoleLog.Write(
            "CustomerDisplay",
            $"prewarm start store={session.StoreCode} device={session.DeviceCode} lines={cart.Lines.Count} windowMode={customerDisplayWindowService.Mode}");
        try
        {
            LoadFromCart(customerDisplay, session, cart);
            customerDisplayWindowService.Prewarm(customerDisplay);
            stopwatch.Stop();
            ConsoleLog.Write(
                "CustomerDisplay",
                $"prewarm completed store={session.StoreCode} device={session.DeviceCode} isOpen={customerDisplayWindowService.IsOpen} windowMode={customerDisplayWindowService.Mode} elapsedMs={stopwatch.ElapsedMilliseconds}");
        }
        catch (Exception ex)
        {
            stopwatch.Stop();
            ConsoleLog.Write(
                "CustomerDisplay",
                $"prewarm failed store={session.StoreCode} device={session.DeviceCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
            throw;
        }
    }

    public async Task<CustomerDisplayWindowMode> LoadRememberedModeAsync(CancellationToken cancellationToken = default)
    {
        if (windowPreferences is null)
        {
            return CustomerDisplayWindowMode.Closed;
        }

        var preference = await windowPreferences.LoadAsync(cancellationToken);
        return preference.Mode;
    }

    public void RememberMode(CustomerDisplayWindowMode mode)
    {
        _ = windowPreferences?.RememberModeAsync(mode);
    }

    public CustomerDisplayWindowResult SwapDisplays(CustomerDisplayViewModel customerDisplay, Window owner) =>
        customerDisplayWindowService.SwapDisplays(customerDisplay, owner);

    // 以偏好存储为唯一来源；没有存储（旧构造路径 / 测试）时一律按开启处理，保持原有行为。
    public bool AdvertisementsEnabled => windowPreferences?.Current.AdvertisementsEnabled ?? true;

    public void ApplyAdvertisementsSetting(
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart)
    {
        ConsoleLog.Write(
            "CustomerDisplay",
            $"advertisements setting applied enabled={AdvertisementsEnabled} store={session.StoreCode} device={session.DeviceCode} windowMode={customerDisplayWindowService.Mode}");

        // 客显没开着时不用处理：下次从关闭状态打开会强制刷新广告，那时会按新设置决定播不播。
        if (customerDisplayWindowService.Mode == CustomerDisplayWindowMode.Closed)
        {
            return;
        }

        // 已经开着：强制刷新一次。关闭 → 走 RefreshAdvertisementsAsync 的关闭分支立即清空广告；开启 → 重新拉取并播放。
        LoadFromCart(customerDisplay, session, cart, forceAdvertisementRefresh: true, refreshAdvertisements: true);
    }

    public CustomerDisplayWindowMode GetNextMode(CustomerDisplayWindowMode currentMode)
    {
        return currentMode switch
        {
            CustomerDisplayWindowMode.Closed => CustomerDisplayWindowMode.Normal,
            CustomerDisplayWindowMode.Normal => CustomerDisplayWindowMode.Fullscreen,
            _ => CustomerDisplayWindowMode.Closed
        };
    }

    public CustomerDisplayWindowResult SetMode(
        CustomerDisplayWindowMode mode,
        CustomerDisplayViewModel customerDisplay,
        PosSessionState session,
        PosCartService cart,
        Window? owner)
    {
        var stopwatch = Stopwatch.StartNew();
        ConsoleLog.Write(
            "CustomerDisplay",
            $"set-mode start requestedMode={mode} store={session.StoreCode} device={session.DeviceCode} ownerPresent={owner is not null} currentMode={customerDisplayWindowService.Mode}");
        var forceAdvertisementRefresh = customerDisplayWindowService.Mode == CustomerDisplayWindowMode.Closed
            && mode != CustomerDisplayWindowMode.Closed;
        if (mode == CustomerDisplayWindowMode.Closed)
        {
            StopAdvertisementRefresh();
        }
        else
        {
            // 只有从关闭状态打开客屏时触发广告刷新；大小切换只同步购物车内容。
            LoadFromCart(
                customerDisplay,
                session,
                cart,
                forceAdvertisementRefresh,
                refreshAdvertisements: forceAdvertisementRefresh);
        }

        var result = customerDisplayWindowService.SetMode(mode, customerDisplay, owner);
        stopwatch.Stop();
        ConsoleLog.Write(
            "CustomerDisplay",
            $"set-mode completed requestedMode={mode} resultMode={result.Mode} statusKey={result.StatusMessageKey ?? "<none>"} elapsedMs={stopwatch.ElapsedMilliseconds}");
        return result;
    }

    internal async Task RefreshAdvertisementsAsync(
        CustomerDisplayViewModel customerDisplay,
        string storeCode,
        CancellationToken cancellationToken = default)
    {
        await RefreshAdvertisementsAsync(customerDisplay, storeCode, force: false, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task RefreshAdvertisementsAsync(
        CustomerDisplayViewModel customerDisplay,
        string storeCode,
        bool force,
        CancellationToken cancellationToken = default)
    {
        var normalizedStoreCode = NormalizeStoreCode(storeCode);
        if (string.IsNullOrWhiteSpace(normalizedStoreCode))
        {
            return;
        }

        if (!AdvertisementsEnabled)
        {
            // 本机已关闭广告：不请求广告接口、不下载素材（省网络和磁盘），直接把播放列表清空。
            // 清空是幂等的；放在节流判断之前，保证关闭后任何一次刷新（含 5 分钟定时刷新）都不会让广告回来。
            await ApplyAdvertisementSnapshotAsync(customerDisplay, []).ConfigureAwait(false);
            return;
        }

        if (!force && !ShouldRefreshAdvertisements(normalizedStoreCode))
        {
            return;
        }

        if (!await _advertisementRefreshGate.WaitAsync(0, cancellationToken).ConfigureAwait(false))
        {
            return;
        }

        var stopwatch = Stopwatch.StartNew();
        ConsoleLog.Write("CustomerDisplay", $"advertisement refresh start store={normalizedStoreCode} force={force}");
        try
        {
            if (!force && !ShouldRefreshAdvertisements(normalizedStoreCode))
            {
                return;
            }

            AdvertisementPlaybackResponse response;
            try
            {
                response = await advertisementApiClient
                    .GetActiveAsync(normalizedStoreCode, AdvertisementTake, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                stopwatch.Stop();
                ConsoleLog.Write("CustomerDisplay", $"advertisement refresh canceled store={normalizedStoreCode} elapsedMs={stopwatch.ElapsedMilliseconds}");
                throw;
            }
            catch (Exception ex)
            {
                stopwatch.Stop();
                ConsoleLog.Write(
                    "CustomerDisplay",
                    $"advertisement refresh failed store={normalizedStoreCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
                return;
            }

            var now = DateTimeOffset.UtcNow;
            IReadOnlyList<AdvertisementPlaybackItemDto> advertisements = response.Items
                .Where(advertisement => IsCurrentlyEffective(advertisement, now))
                .ToArray();
            try
            {
                // 客显图片/视频可能较大，先落本地缓存再交给 WPF 播放控件，降低远程流式播放卡顿。
                advertisements = await advertisementMediaCache
                    .CacheAsync(advertisements, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                ConsoleLog.Write(
                    "CustomerDisplay",
                    $"advertisement media cache failed store={normalizedStoreCode} elapsedMs={stopwatch.ElapsedMilliseconds} error={ex.Message}");
            }

            _cachedAdvertisements = advertisements;
            _hasAdvertisementSnapshot = true;
            _lastAdvertisementStoreCode = normalizedStoreCode;
            _lastAdvertisementRefreshUtc = DateTimeOffset.UtcNow;

            if (!AdvertisementsEnabled)
            {
                // 这次刷新进行期间收银员刚把广告关了：结果作废，不能再把广告塞回客显。
                ConsoleLog.Write("CustomerDisplay", $"advertisement refresh discarded reason=disabled store={normalizedStoreCode}");
                return;
            }

            await ApplyAdvertisementSnapshotAsync(customerDisplay, _cachedAdvertisements).ConfigureAwait(false);
            stopwatch.Stop();
            ConsoleLog.Write(
                "CustomerDisplay",
                $"advertisement refresh completed store={normalizedStoreCode} items={_cachedAdvertisements.Count} elapsedMs={stopwatch.ElapsedMilliseconds}");
        }
        finally
        {
            _advertisementRefreshGate.Release();
        }
    }

    private void StartAdvertisementRefresh(
        CustomerDisplayViewModel customerDisplay,
        string storeCode,
        bool forceAdvertisementRefresh)
    {
        var normalizedStoreCode = NormalizeStoreCode(storeCode);
        if (string.IsNullOrWhiteSpace(normalizedStoreCode))
        {
            StopAdvertisementRefresh();
            return;
        }

        _ = RefreshAdvertisementsAsync(
            customerDisplay,
            normalizedStoreCode,
            force: forceAdvertisementRefresh);

        if (_periodicRefreshCts is not null
            && !_periodicRefreshCts.IsCancellationRequested
            && ReferenceEquals(_periodicRefreshCustomerDisplay, customerDisplay)
            && string.Equals(_periodicRefreshStoreCode, normalizedStoreCode, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        StopAdvertisementRefresh();
        var cts = new CancellationTokenSource();
        _periodicRefreshCts = cts;
        _periodicRefreshCustomerDisplay = customerDisplay;
        _periodicRefreshStoreCode = normalizedStoreCode;
        ConsoleLog.Write(
            "CustomerDisplay",
            $"advertisement periodic refresh started store={normalizedStoreCode} intervalSeconds={advertisementRefreshInterval.TotalSeconds:0}");
        _ = RunPeriodicAdvertisementRefreshAsync(customerDisplay, normalizedStoreCode, cts.Token);
    }

    private async Task RunPeriodicAdvertisementRefreshAsync(
        CustomerDisplayViewModel customerDisplay,
        string storeCode,
        CancellationToken cancellationToken)
    {
        try
        {
            using var timer = new PeriodicTimer(advertisementRefreshInterval);
            while (await timer.WaitForNextTickAsync(cancellationToken).ConfigureAwait(false))
            {
                await RefreshAdvertisementsAsync(customerDisplay, storeCode, force: true, cancellationToken)
                    .ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
    }

    private void StopAdvertisementRefresh()
    {
        var cts = _periodicRefreshCts;
        _periodicRefreshCts = null;
        _periodicRefreshCustomerDisplay = null;
        _periodicRefreshStoreCode = null;
        if (cts is null)
        {
            return;
        }

        cts.Cancel();
        cts.Dispose();
        ConsoleLog.Write("CustomerDisplay", "advertisement periodic refresh stopped");
    }

    private bool ShouldRefreshAdvertisements(string storeCode)
    {
        if (!_hasAdvertisementSnapshot)
        {
            return true;
        }

        if (!string.Equals(_lastAdvertisementStoreCode, storeCode, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return DateTimeOffset.UtcNow - _lastAdvertisementRefreshUtc >= advertisementRefreshInterval;
    }

    private static async Task ApplyAdvertisementSnapshotAsync(
        CustomerDisplayViewModel customerDisplay,
        IReadOnlyList<AdvertisementPlaybackItemDto> advertisements)
    {
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher is null || dispatcher.CheckAccess())
        {
            customerDisplay.LoadAdvertisements(advertisements);
            return;
        }

        await dispatcher.InvokeAsync(() => customerDisplay.LoadAdvertisements(advertisements));
    }

    private static string NormalizeStoreCode(string? storeCode)
    {
        return (storeCode ?? string.Empty).Trim();
    }

    private static bool IsCurrentlyEffective(AdvertisementPlaybackItemDto advertisement, DateTimeOffset now)
    {
        return advertisement.EffectiveStart <= now && advertisement.EffectiveEnd >= now;
    }

    private sealed class NullAdvertisementApiClient : IAdvertisementApiClient
    {
        public static NullAdvertisementApiClient Instance { get; } = new();

        public Task<AdvertisementPlaybackResponse> GetActiveAsync(
            string storeCode,
            int take = 20,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(new AdvertisementPlaybackResponse(
                NormalizeStoreCode(storeCode),
                DateTimeOffset.UtcNow,
                []));
        }
    }

    private sealed class NullAdvertisementMediaCache : IAdvertisementMediaCache
    {
        public static NullAdvertisementMediaCache Instance { get; } = new();

        public Task<IReadOnlyList<AdvertisementPlaybackItemDto>> CacheAsync(
            IReadOnlyList<AdvertisementPlaybackItemDto> advertisements,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(advertisements);
        }
    }
}
