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

        return await SyncCatalogAndReloadCoreAsync(storeCode, allowFullDownload: true, progress, cancellationToken);
    }

    public Task<IReadOnlyList<SellableItemDto>> SyncCatalogInBackgroundAsync(
        string storeCode,
        bool allowFullDownload,
        CancellationToken cancellationToken = default)
    {
        // 中文注释：与手动同步共用同一把同步锁与重置抢占规则，只是不报进度、可禁止全量。
        return SyncCatalogAndReloadCoreAsync(storeCode, allowFullDownload, progress: null, cancellationToken);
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

            return await RunSyncAndReloadOnBackgroundAsync(
                storeCode,
                forceFullDownload: false,
                allowFullDownload,
                progress,
                regularSyncCts.Token);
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
        CancellationToken cancellationToken)
    {
        // 此方法仅在同步锁内调用，排队任务必须使用上一轮重载后的目录数量计算核对进度。
        var syncProgress = progress is null
            ? null
            : new CatalogSyncProgressSink(progress, priceIndex.Count);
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
                            cancellationToken,
                            syncProgress,
                            forceFullDownload,
                            allowFullDownload)
                        .ConfigureAwait(false);
                    if (syncResult is { CatalogChanged: false, CodeConflictsChanged: false } &&
                        TryGetLoadedCatalog(storeCode, out var loadedItems))
                    {
                        // 中文注释：目录与冲突候选都没写库时沿用内存扫码索引，省掉整表重读与排序；促销规则仍按库里最新的应用。
                        var promotionRules = await catalogRepository.LoadPromotionRulesAsync(storeCode, cancellationToken)
                            .ConfigureAwait(false);
                        return new LocalCatalogReloadResult(loadedItems, promotionRules);
                    }

                    return await LoadAndReplaceLocalCatalogAsync(storeCode, cancellationToken)
                        .ConfigureAwait(false);
                }
                finally
                {
                    Interlocked.Decrement(ref _activeSyncCount);
                }
            }, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            catalogSyncStatus?.MarkCanceled(storeCode);
            throw;
        }
        catch (CatalogFullDownloadDeferredException)
        {
            // 中文注释：推迟全量没有写库，也不算失败，设置页不能显示“上次同步失败”。
            catalogSyncStatus?.MarkCanceled(storeCode);
            throw;
        }
        catch (Exception ex)
        {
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
