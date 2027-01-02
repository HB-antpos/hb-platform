using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Wpf.Services;

public delegate IPosTerminalWorkflowService PosTerminalWorkflowFactory(
    Func<string, string, CancellationToken, Task<RemoteLookupRefreshResult>> remoteLookupRefreshAsync,
    Func<CancellationToken, Task<IReadOnlyList<SellableItemDto>>> reloadCatalogAsync);

public interface IShellCatalogService
{
    bool IsCatalogSyncActive { get; }

    Task ReplacePreviewCatalogAsync(IEnumerable<SellableItemDto> items, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<SellableItemDto>> LoadLocalCatalogAsync(
        string storeCode,
        CancellationToken cancellationToken = default);

    Task<IReadOnlyList<SellableItemDto>> SyncCatalogAndReloadAsync(
        string storeCode,
        bool forceFullDownload,
        IProgress<CatalogSyncProgress>? progress = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 收银端运行中的定时自动同步：增量同步并重载扫码索引，不上报下载进度。
    /// allowFullDownload=false 时服务端要求全量就抛 <see cref="CatalogFullDownloadDeferredException"/>，本地目录与内存索引都不变。
    /// </summary>
    Task<IReadOnlyList<SellableItemDto>> SyncCatalogInBackgroundAsync(
        string storeCode,
        bool allowFullDownload,
        CancellationToken cancellationToken = default)
    {
        return SyncCatalogAndReloadAsync(storeCode, forceFullDownload: false, progress: null, cancellationToken);
    }

    /// <summary>
    /// 轻量刷新本店促销规则（不碰商品目录），供收银端定时调用。规则有变化并已应用到购物车时返回 true；
    /// 目录同步进行中、规则无变化或不支持时返回 false（目录同步自己会刷新促销）。
    /// </summary>
    Task<bool> RefreshPromotionsAsync(string storeCode, CancellationToken cancellationToken = default)
    {
        return Task.FromResult(false);
    }
}

public sealed class ShellCatalogService(
    LocalSellableItemIndex priceIndex,
    ILocalCatalogRepository catalogRepository,
    ILocalCatalogSyncService catalogSync,
    PosCartService cart,
    IUiPriorityCoordinator? uiPriorityCoordinator = null,
    ICatalogSyncStatusService? catalogSyncStatus = null,
    IProductSetCodeService? productSetCodes = null) : IShellCatalogService
{
    public ShellCatalogService(
        LocalSellableItemIndex priceIndex,
        ILocalCatalogRepository catalogRepository,
        ILocalCatalogSyncService catalogSync)
        : this(priceIndex, catalogRepository, catalogSync, new PosCartService(), null)
    {
    }

    private readonly object _syncStateGate = new();
    private readonly SemaphoreSlim _syncLock = new(1, 1);
    private readonly List<CancellationTokenSource> _regularSyncCts = [];
    private readonly IUiPriorityCoordinator _uiPriorityCoordinator = uiPriorityCoordinator ?? UiPriorityCoordinator.Noop;
    private int _resetRequestCount;
    private int _activeSyncCount;
    // 上一次整表加载进扫码索引的目录；同步结果无变化时直接复用，避免重读几十万行。
    private LoadedCatalog? _loadedCatalog;
    // 最近一次应用到购物车的促销规则指纹；定时刷新据此判断规则是否真的变了，没变就不触发购物车重算。
    private string? _appliedPromotionRulesSignature;

    public bool IsCatalogSyncActive => Volatile.Read(ref _activeSyncCount) > 0;

    /// <summary>
    /// 自动同步（没人盯着的那种）一次最多跑多久。到点还没结束就放弃这一次、按失败处理，由调用方退避后重来。
    /// 为什么必须有：目录接口的请求本身不设超时（冷缓存、首次整份下载都可能很久），一旦某一步再也不返回，
    /// 同步锁和「同步进行中」的标记就永远不释放，之后的自动同步、促销刷新全部停摆，只能重启程序。
    /// 取值：正常的自动同步在两分钟内结束，这里留了数倍余量。
    /// </summary>
    internal TimeSpan BackgroundSyncTimeLimit { get; init; } = TimeSpan.FromMinutes(15);

    /// <summary>
    /// 允许整份下载（夜间静默时段）时的时限：慢线路上整份下载加写库要久得多，放宽到一小时。
    /// 静默时段里的自动同步不管最后有没有整份下载，用的都是这个时限。
    /// 被时限打断之后：整份文件已经下到的部分，下一次接着下；文件下完之后写本地库的那一段，
    /// 以及退回分页协议的整份下载，下一次要从头来。所以这个时限必须明显长于一次完整的下载加写库。
    /// </summary>
    internal TimeSpan BackgroundFullSyncTimeLimit { get; init; } = TimeSpan.FromMinutes(60);

    /// <summary>给时限计时用的时钟。测试里换成可以直接拨动的假时钟，不用真的等上十几分钟。</summary>
    internal TimeProvider TimeLimitClock { get; init; } = TimeProvider.System;

    public async Task ReplacePreviewCatalogAsync(
        IEnumerable<SellableItemDto> items,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(items);

        var itemList = items as IReadOnlyList<SellableItemDto> ?? items.ToArray();
        await catalogRepository.ReplaceSellableItemsAsync(itemList, cancellationToken);
        priceIndex.ReplaceAll(itemList);
        SetLoadedCatalog(storeCode: null, items: null);
    }

    public async Task<IReadOnlyList<SellableItemDto>> LoadLocalCatalogAsync(
        string storeCode,
        CancellationToken cancellationToken = default)
    {
        var result = await LoadAndReplaceLocalCatalogOnBackgroundAsync(storeCode, cancellationToken);
        ApplyPromotionRules(result.PromotionRules);
        return result.Items;
    }

    public async Task<bool> RefreshPromotionsAsync(string storeCode, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(storeCode);
        // 目录同步（含重置）进行中时由它自己刷新促销，这里不抢同步锁也不并发写库。
        if (IsCatalogSyncActive)
        {
            return false;
        }

        var rules = await Task.Run(
            () => catalogSync.RefreshPromotionRulesAsync(storeCode, cancellationToken),
            cancellationToken);
        if (rules is null)
        {
            return false;
        }

        // 中文注释：与目录同步一致，在调用方上下文（UI 线程）上应用，因为规则变化会触发购物车事件。
        return ApplyPromotionRulesIfChanged(rules);
    }

    public async Task<IReadOnlyList<SellableItemDto>> SyncCatalogAndReloadAsync(
        string storeCode,
        bool forceFullDownload,
        IProgress<CatalogSyncProgress>? progress = null,
        CancellationToken cancellationToken = default)
    {
        if (forceFullDownload)
        {
            return await ResetCatalogAndReloadAsync(storeCode, progress, cancellationToken);
        }

        // 启动和手动同步不设时限：首次整份下载可能很久，而且有人看着进度；断掉的连接由保活探测发现。
        return await SyncCatalogAndReloadCoreAsync(
            storeCode,
            allowFullDownload: true,
            progress,
            timeLimit: null,
            cancellationToken);
    }

    public Task<IReadOnlyList<SellableItemDto>> SyncCatalogInBackgroundAsync(
        string storeCode,
        bool allowFullDownload,
        CancellationToken cancellationToken = default)
    {
        // 中文注释：与手动同步共用同一把同步锁与重置抢占规则，只是不报进度、可禁止全量，并且有时限。
        return SyncCatalogAndReloadCoreAsync(
            storeCode,
            allowFullDownload,
            progress: null,
            timeLimit: allowFullDownload ? BackgroundFullSyncTimeLimit : BackgroundSyncTimeLimit,
            cancellationToken);
    }

    private async Task<IReadOnlyList<SellableItemDto>> ResetCatalogAndReloadAsync(
        string storeCode,
        IProgress<CatalogSyncProgress>? progress,
        CancellationToken cancellationToken)
    {
        lock (_syncStateGate)
        {
            _resetRequestCount++;
            foreach (var regularSyncCts in _regularSyncCts)
            {
                regularSyncCts.Cancel();
            }
        }
        try
        {
            await _syncLock.WaitAsync(cancellationToken);
            try
            {
                return await RunSyncAndReloadOnBackgroundAsync(
                    storeCode,
                    forceFullDownload: true,
                    allowFullDownload: true,
                    progress,
                    cancellationToken);
            }
            finally
            {
                _syncLock.Release();
            }
        }
        finally
        {
            lock (_syncStateGate)
            {
                _resetRequestCount--;
            }
        }
    }

    private async Task<IReadOnlyList<SellableItemDto>> SyncCatalogAndReloadCoreAsync(
        string storeCode,
        bool allowFullDownload,
        IProgress<CatalogSyncProgress>? progress,
        TimeSpan? timeLimit,
        CancellationToken cancellationToken)
    {
        using var regularSyncCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        lock (_syncStateGate)
        {
            if (_resetRequestCount > 0)
            {
                throw new OperationCanceledException("Catalog sync canceled because catalog reset is pending.");
            }

            _regularSyncCts.Add(regularSyncCts);
        }

        var lockAcquired = false;
        try
        {
            await _syncLock.WaitAsync(regularSyncCts.Token);
            lockAcquired = true;
            lock (_syncStateGate)
            {
                if (_resetRequestCount > 0)
                {
                    throw new OperationCanceledException("Catalog sync canceled because catalog reset is pending.");
                }
            }

            // 时限从拿到同步锁、真正开始干活时起算，排队等锁的时间不算在内。
            return await RunSyncAndReloadOnBackgroundAsync(
                storeCode,
                forceFullDownload: false,
                allowFullDownload,
                progress,
                regularSyncCts.Token,
                timeLimit);
        }
        finally
        {
            if (lockAcquired)
            {
                _syncLock.Release();
            }

            lock (_syncStateGate)
            {
                _regularSyncCts.Remove(regularSyncCts);
            }
        }
    }

    private async Task<IReadOnlyList<SellableItemDto>> RunSyncAndReloadOnBackgroundAsync(
        string storeCode,
        bool forceFullDownload,
        bool allowFullDownload,
        IProgress<CatalogSyncProgress>? progress,
        CancellationToken cancellationToken,
        TimeSpan? timeLimit = null)
    {
        // 此方法仅在同步锁内调用，排队任务必须使用上一轮重载后的目录数量计算核对进度。
        var syncProgress = progress is null
            ? null
            : new CatalogSyncProgressSink(progress, priceIndex.Count);
        // 时限到点就取消这一次同步里的所有步骤；没有时限（启动、手动、重置）时这个令牌源永远不会触发。
        using var timeLimitCts = timeLimit is { } limit
            ? new CancellationTokenSource(limit, TimeLimitClock)
            : new CancellationTokenSource();
        using var syncCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, timeLimitCts.Token);
        var syncToken = syncCts.Token;
        // 启动、手动下载和数据重置都经过这里，统一记录设置页展示的同步时间。
        catalogSyncStatus?.MarkStarted(storeCode);
        LocalCatalogReloadResult result;
        try
        {
            result = await Task.Run(async () =>
            {
                Interlocked.Increment(ref _activeSyncCount);
                try
                {
                    var syncResult = await catalogSync.FullSyncAsync(
                            storeCode,
                            syncToken,
                            syncProgress,
                            forceFullDownload,
                            allowFullDownload)
                        .ConfigureAwait(false);
                    if (syncResult is { CatalogChanged: false, CodeConflictsChanged: false } &&
                        TryGetLoadedCatalog(storeCode, out var loadedItems))
                    {
                        // 中文注释：目录与冲突候选都没写库时沿用内存扫码索引，省掉整表重读与排序；促销规则仍按库里最新的应用。
                        var promotionRules = await catalogRepository.LoadPromotionRulesAsync(storeCode, syncToken)
                            .ConfigureAwait(false);
                        return new LocalCatalogReloadResult(loadedItems, promotionRules);
                    }

                    return await LoadAndReplaceLocalCatalogAsync(storeCode, syncToken)
                        .ConfigureAwait(false);
                }
                finally
                {
                    Interlocked.Decrement(ref _activeSyncCount);
                }
            }, syncToken);
        }
        catch (CatalogFullDownloadDeferredException)
        {
            // 中文注释：推迟全量没有写库，也不算失败，设置页不能显示“上次同步失败”。
            catalogSyncStatus?.MarkCanceled(storeCode);
            throw;
        }
        catch (OperationCanceledException) when (
            timeLimit is not null &&
            timeLimitCts.IsCancellationRequested &&
            !cancellationToken.IsCancellationRequested)
        {
            // 是这次同步自己超时，不是外面要求停下（关机、被数据重置抢占）。
            // 必须换成「失败」往外报：调用方对「被取消」既不退避重试，日志里也看不出是卡住了。
            // 状态只标一次：先标取消再标失败会把「进行中」的计数多减一次。
            ForgetLoadedCatalog();
            var message =
                $"Catalog background sync did not finish within {timeLimit.Value.TotalMinutes:0.##} minutes and was abandoned.";
            catalogSyncStatus?.MarkFailed(storeCode, message);
            throw new TimeoutException(message);
        }
        catch (OperationCanceledException)
        {
            ForgetLoadedCatalog();
            catalogSyncStatus?.MarkCanceled(storeCode);
            throw;
        }
        catch (Exception ex)
        {
            ForgetLoadedCatalog();
            catalogSyncStatus?.MarkFailed(storeCode, ex.Message);
            throw;
        }

        var markSucceeded = catalogSyncStatus?.MarkSucceededAsync(storeCode) ?? Task.CompletedTask;
        ApplyPromotionRulesIfChanged(result.PromotionRules);
        await markSucceeded;
        return result.Items;
    }

    private Task<LocalCatalogReloadResult> LoadAndReplaceLocalCatalogOnBackgroundAsync(
        string storeCode,
        CancellationToken cancellationToken)
    {
        return Task.Run(
            async () =>
            {
                var result = await LoadAndReplaceLocalCatalogAsync(storeCode, cancellationToken)
                    .ConfigureAwait(false);
                await LoadProductSetCodesAsync(storeCode, cancellationToken)
                    .ConfigureAwait(false);
                return result;
            },
            cancellationToken);
    }

    /// <summary>套装码清单只用来显示子项货号：本机那份读不出来就不显示，不能影响目录载入。之后每次目录同步会更新它。</summary>
    private async Task LoadProductSetCodesAsync(string storeCode, CancellationToken cancellationToken)
    {
        if (productSetCodes is null)
        {
            return;
        }

        try
        {
            await productSetCodes.LoadAsync(storeCode, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            ConsoleLog.Write("CatalogSync", $"product set codes load failed store={storeCode} error={ex.Message}");
        }
    }

    private async Task<LocalCatalogReloadResult> LoadAndReplaceLocalCatalogAsync(
        string storeCode,
        CancellationToken cancellationToken)
    {
        await _uiPriorityCoordinator.WaitForUiIdleAsync(cancellationToken)
            .ConfigureAwait(false);
        var cachedItems = await catalogRepository.LoadSellableItemsAsync(storeCode, cancellationToken)
            .ConfigureAwait(false);
        var codeConflictItems = await catalogRepository.LoadCodeConflictItemsAsync(storeCode, cancellationToken)
            .ConfigureAwait(false);
        await _uiPriorityCoordinator.WaitForUiIdleAsync(cancellationToken)
            .ConfigureAwait(false);
        // 内存索引额外带上码冲突的其它商品，扫码命中多条时弹窗选择；返回值仍是目录本身，不影响商品数等统计。
        priceIndex.ReplaceAll(CatalogCodeConflictMerger.Merge(cachedItems, codeConflictItems));
        SetLoadedCatalog(storeCode, cachedItems);
        var promotionRules = await catalogRepository.LoadPromotionRulesAsync(storeCode, cancellationToken)
            .ConfigureAwait(false);
        return new LocalCatalogReloadResult(cachedItems, promotionRules);
    }

    private void SetLoadedCatalog(string? storeCode, IReadOnlyList<SellableItemDto>? items)
    {
        lock (_syncStateGate)
        {
            _loadedCatalog = storeCode is null || items is null
                ? null
                : new LoadedCatalog(storeCode.Trim(), items);
        }
    }

    /// <summary>
    /// 同步半途停下（失败、被取消、超时）后作废「已加载目录」的标记。
    /// 原因：同步在写库那一步就把本地目录版本往前推了，扫码索引却要等后面的步骤都做完才重建。
    /// 如果停在两者之间，下一次同步会被告知「无变化」，不作废标记的话它会沿用旧索引，
    /// 新价格和新商品要等到下一次目录真的变化或重启程序才扫得出来。
    /// 代价只是下一次成功的同步多从本地库重读一遍。推迟整份下载不算半途停下：那时什么都还没写。
    /// </summary>
    private void ForgetLoadedCatalog()
    {
        SetLoadedCatalog(storeCode: null, items: null);
    }

    private bool TryGetLoadedCatalog(string storeCode, out IReadOnlyList<SellableItemDto> items)
    {
        lock (_syncStateGate)
        {
            if (_loadedCatalog is { } loaded &&
                string.Equals(loaded.StoreCode, storeCode.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                items = loaded.Items;
                return true;
            }
        }

        items = [];
        return false;
    }

    private void ApplyPromotionRules(IReadOnlyList<CatalogPromotionRuleDto> promotionRules)
    {
        // 满减规则会触发购物车事件，必须回到调用方上下文后再应用，避免后台线程更新 WPF 绑定集合。
        cart.SetAutomaticPromotionRules(promotionRules);
        _appliedPromotionRulesSignature = ComputePromotionRulesSignature(promotionRules);
    }

    /// <summary>
    /// 规则没变就不应用：SetAutomaticPromotionRules 每次都会通知购物车与客显刷新，
    /// 每分钟的促销刷新、每 30 分钟的目录自动同步都会无谓打扰收银。
    /// </summary>
    private bool ApplyPromotionRulesIfChanged(IReadOnlyList<CatalogPromotionRuleDto> promotionRules)
    {
        var signature = ComputePromotionRulesSignature(promotionRules);
        if (string.Equals(signature, _appliedPromotionRulesSignature, StringComparison.Ordinal))
        {
            return false;
        }

        ApplyPromotionRules(promotionRules);
        return true;
    }

    /// <summary>规则内容指纹：DTO 里的商品列表按引用比较，不能直接用 record 相等，改用 JSON 序列化后比较。</summary>
    private static string ComputePromotionRulesSignature(IReadOnlyList<CatalogPromotionRuleDto> rules)
    {
        return System.Text.Json.JsonSerializer.Serialize(rules);
    }

    private sealed class CatalogSyncProgressSink(
        IProgress<CatalogSyncProgress> target,
        int compareTotalCount) : IProgress<CatalogSyncProgress>
    {
        public void Report(CatalogSyncProgress value)
        {
            target.Report(value.Stage == CatalogSyncProgressStage.Comparing
                ? value with { TotalCount = compareTotalCount }
                : value);
        }
    }

    private sealed record LocalCatalogReloadResult(
        IReadOnlyList<SellableItemDto> Items,
        IReadOnlyList<CatalogPromotionRuleDto> PromotionRules);

    private sealed record LoadedCatalog(
        string StoreCode,
        IReadOnlyList<SellableItemDto> Items);
}
