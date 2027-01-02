using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using Microsoft.Extensions.Time.Testing;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;

namespace Hbpos.Client.Tests;

public sealed class ShellCatalogServiceTests
{
    private static readonly DateTimeOffset Timestamp = new(2026, 1, 2, 3, 4, 5, TimeSpan.Zero);

    [Fact]
    public async Task RefreshPromotionsAsync_applies_changed_rules_once_and_skips_unchanged_rules()
    {
        var cart = new PosCartService();
        var cartChanges = 0;
        cart.CartChanged += (_, _) => cartChanges++;
        var sync = new PromotionRefreshCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, cart);

        // 首次拉到新促销（PDA 刚添加）：应用到购物车并通知变化。
        sync.Rules = [CreatePromotionRule("P1")];
        Assert.True(await service.RefreshPromotionsAsync("S01"));
        var changesAfterFirstApply = cartChanges;
        Assert.True(changesAfterFirstApply > 0);

        // 规则内容完全相同（内容相等但是新的 DTO / 列表实例）：不再应用，不打扰收银。
        sync.Rules = [CreatePromotionRule("P1")];
        Assert.False(await service.RefreshPromotionsAsync("S01"));
        Assert.Equal(changesAfterFirstApply, cartChanges);

        // 规则变了（价格被改）：再次应用。
        sync.Rules = [CreatePromotionRule("P1", fixedPrice: 2.00m)];
        Assert.True(await service.RefreshPromotionsAsync("S01"));
        Assert.True(cartChanges > changesAfterFirstApply);

        // 促销被删除或停用：空规则也要应用，让旧促销失效。
        sync.Rules = [];
        Assert.True(await service.RefreshPromotionsAsync("S01"));
        Assert.Equal(["S01", "S01", "S01", "S01"], sync.RefreshStoreCodes);
    }

    [Fact]
    public async Task RefreshPromotionsAsync_does_nothing_when_the_sync_service_cannot_refresh_promotions()
    {
        var cart = new PosCartService();
        var cartChanges = 0;
        cart.CartChanged += (_, _) => cartChanges++;
        // FixedResultCatalogSyncService 没有实现 RefreshPromotionRulesAsync，走接口默认实现（返回 null）。
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            new FixedResultCatalogSyncService(),
            cart);

        Assert.False(await service.RefreshPromotionsAsync("S01"));
        Assert.Equal(0, cartChanges);
    }

    [Fact]
    public async Task RefreshPromotionsAsync_propagates_failures_and_keeps_the_applied_rules()
    {
        var cart = new PosCartService();
        var sync = new PromotionRefreshCatalogSyncService { Rules = [CreatePromotionRule("P1")] };
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, cart);
        Assert.True(await service.RefreshPromotionsAsync("S01"));

        // 网络失败：抛给调用方记日志；之后恢复且规则未变，仍按「无变化」处理，不会误重算。
        sync.Failure = new HttpRequestException("network timeout");
        await Assert.ThrowsAsync<HttpRequestException>(() => service.RefreshPromotionsAsync("S01"));

        sync.Failure = null;
        Assert.False(await service.RefreshPromotionsAsync("S01"));
    }

    [Fact]
    public async Task RefreshPromotionsAsync_skips_while_a_catalog_sync_is_running()
    {
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, new PosCartService());

        var regularTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(regularTask));
        Assert.True(service.IsCatalogSyncActive);

        // 目录同步进行中：同步自己会刷新促销，定时刷新直接跳过，不并发写库。
        Assert.False(await service.RefreshPromotionsAsync("S01"));

        sync.ReleaseRegularIfNotCanceled();
        await regularTask;
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_ResetCancelsRunningRegularSyncAndDoesNotOverlapWrites()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new FakeLocalCatalogRepository();
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());

        var regularTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(regularTask));

        var resetTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: true);
        await sync.ResetStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(regularTask, resetTask));

        sync.ReleaseRegularIfNotCanceled();
        var regularException = await Record.ExceptionAsync(() => regularTask);
        var resetItems = await resetTask;

        Assert.IsAssignableFrom<OperationCanceledException>(regularException);
        Assert.True(sync.RegularCanceled);
        Assert.Equal(1, sync.MaxActiveWrites);
        Assert.Equal(["S01:false", "S01:true"], sync.Calls);
        Assert.Single(resetItems);
        Assert.Equal("RESET-ITEM", Assert.Single(priceIndex.Items).ProductCode);
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_reuses_the_loaded_index_when_catalog_and_conflicts_are_unchanged()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new CountingCatalogRepository { Items = [CreateItem("SKU-001")] };
        var sync = new FixedResultCatalogSyncService();
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());

        sync.Result = new LocalCatalogSyncResult("S01", 0, 1, 1, 0, LocalCatalogSyncModes.Full);
        var first = await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);

        // 无变化：不重读目录（库里即使被别处改动，也等下次真正变化时再整体重载）。
        repository.Items = [CreateItem("SKU-RELOADED")];
        sync.Result = new LocalCatalogSyncResult("S01", 0, 0, 0, 0, LocalCatalogSyncModes.NoChange, CatalogChanged: false, CodeConflictsChanged: false);
        var second = await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);

        Assert.Same(first, second);
        Assert.Equal(1, repository.LoadCount);
        Assert.Equal("SKU-001", Assert.Single(priceIndex.Items).ProductCode);

        // 只有冲突候选变化也要重建扫码索引，才能把新的备选商品并进来。
        sync.Result = new LocalCatalogSyncResult("S01", 0, 0, 0, 0, LocalCatalogSyncModes.NoChange, CatalogChanged: false, CodeConflictsChanged: true);
        await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);

        Assert.Equal(2, repository.LoadCount);
        Assert.Equal("SKU-RELOADED", Assert.Single(priceIndex.Items).ProductCode);
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_reloads_when_the_unchanged_result_is_for_a_store_never_loaded()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new CountingCatalogRepository { Items = [CreateItem("SKU-001")] };
        var sync = new FixedResultCatalogSyncService
        {
            Result = new LocalCatalogSyncResult("S01", 0, 0, 0, 0, LocalCatalogSyncModes.NoChange, CatalogChanged: false, CodeConflictsChanged: false)
        };
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());

        var items = await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);

        Assert.Equal(1, repository.LoadCount);
        Assert.Equal("SKU-001", Assert.Single(items).ProductCode);
    }

    [Fact]
    public async Task IsCatalogSyncActive_IsTrueWhileBackgroundSyncIsRunning()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new FakeLocalCatalogRepository();
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());

        var regularTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        // 后台同步经 Task.Run 进入线程池后才会触发 RegularStarted，CI 线程池饥饿时这一跳耗时不可控，使用共享预算。
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(regularTask));

        // 假同步服务在 RegularStarted 之后会一直卡住直到 ReleaseRegularIfNotCanceled，
        // 所以"同步进行中"这个状态是被测试自己持有的，不是瞬时窗口。
        Assert.True(service.IsCatalogSyncActive, $"后台同步进行中应为 active：{sync.Describe(regularTask)}");

        sync.ReleaseRegularIfNotCanceled();
        await regularTask.WaitUntilCompletedAsync(() => sync.Describe(regularTask));

        Assert.False(service.IsCatalogSyncActive, $"后台同步结束后应回到 inactive：{sync.Describe(regularTask)}");
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_QueuedSyncUsesReloadedIndexCountForComparingProgress()
    {
        var priceIndex = new LocalSellableItemIndex();
        priceIndex.ReplaceAll([CreateItem("INITIAL")]);
        var repository = new FakeLocalCatalogRepository
        {
            Items = [CreateItem("SKU-001"), CreateItem("SKU-002"), CreateItem("SKU-003")]
        };
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());
        var reports = new ConcurrentQueue<CatalogSyncProgress>();

        var firstSync = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        await sync.RegularStarted.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        var secondSync = service.SyncCatalogAndReloadAsync(
            "S01",
            forceFullDownload: false,
            new RecordingProgress<CatalogSyncProgress>(reports));

        Assert.False(sync.SecondRegularStarted.Task.IsCompleted);

        sync.ReleaseRegularIfNotCanceled();
        await sync.SecondRegularStarted.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        await Task.WhenAll(firstSync, secondSync).WaitAsync(AsyncTestWaitSupport.DefaultTimeout);

        var comparing = Assert.Single(reports.Where(report =>
            report.Stage == CatalogSyncProgressStage.Comparing));
        Assert.Equal(3, comparing.TotalCount);
    }

    [Fact]
    public async Task LoadLocalCatalogAsync_LoadsAndRebuildsIndexOnBackgroundThread()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new ThreadTrackingLocalCatalogRepository();
        repository.PromotionRules = [CreatePromotionRule()];
        var cart = new PosCartService();
        var cartChangedThreadId = -1;
        cart.CartChanged += (_, _) => cartChangedThreadId = Environment.CurrentManagedThreadId;
        var service = new ShellCatalogService(priceIndex, repository, new CoordinatedCatalogSyncService(), cart);

        var callerThreadId = -1;
        var completion = new TaskCompletionSource<IReadOnlyList<SellableItemDto>>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            var context = new SingleThreadSynchronizationContext();
            SynchronizationContext.SetSynchronizationContext(context);
            callerThreadId = Environment.CurrentManagedThreadId;
            try
            {
                _ = service.LoadLocalCatalogAsync("S01").ContinueWith(loadTask =>
                {
                    try
                    {
                        if (loadTask.IsFaulted)
                        {
                            completion.TrySetException(loadTask.Exception.InnerExceptions);
                            return;
                        }

                        if (loadTask.IsCanceled)
                        {
                            completion.TrySetCanceled();
                            return;
                        }

                        completion.TrySetResult(loadTask.Result);
                    }
                    finally
                    {
                        context.Complete();
                    }
                }, TaskScheduler.FromCurrentSynchronizationContext());

                context.RunOnCurrentThread();
            }
            catch (Exception ex)
            {
                completion.TrySetException(ex);
            }
            finally
            {
                SynchronizationContext.SetSynchronizationContext(null);
            }
        });

        thread.Start();
        var loadedItems = await completion.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        thread.Join(AsyncTestWaitSupport.DefaultTimeout);

        Assert.Single(loadedItems);
        Assert.Equal("RESET-ITEM", loadedItems[0].ProductCode);
        Assert.NotEqual(callerThreadId, repository.LoadThreadId);
        Assert.Equal(callerThreadId, cartChangedThreadId);
        Assert.NotEqual(repository.LoadThreadId, cartChangedThreadId);
        Assert.Equal("RESET-ITEM", Assert.Single(priceIndex.Items).ProductCode);
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_LoadsPromotionRulesIntoCart()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new FakeLocalCatalogRepository();
        repository.PromotionRules =
        [
            CreatePromotionRule()
        ];
        var cart = new PosCartService();
        var service = new ShellCatalogService(priceIndex, repository, new CoordinatedCatalogSyncService(), cart);

        await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: true);
        var line = cart.AddItem(CreateItem("SKU-001", price: 10m));
        cart.AddItem(CreateItem("SKU-001", price: 10m));

        Assert.True(line.IsAutomaticPromotionDiscount);
        Assert.Equal(5m, line.DiscountAmount);
        Assert.Equal(15m, cart.ActualAmount);
    }

    [Fact]
    public async Task SyncCatalogAndReloadAsync_RecordsSyncStatusForSuccessFailureAndReset()
    {
        var succeededAt = new DateTimeOffset(2026, 9, 26, 4, 32, 0, TimeSpan.Zero);
        var clock = new CatalogSyncStatusServiceTests.MutableTimeProvider(succeededAt);
        var syncStatus = new CatalogSyncStatusService(
            new CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository(),
            clock);
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            sync,
            new PosCartService(),
            catalogSyncStatus: syncStatus);

        var regularTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(regularTask));
        Assert.True(syncStatus.GetStatus("S01").IsSyncing);

        // 数据重置取消的常规同步不算失败，重置完成后记为最新成功时间。
        var resetTask = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: true);
        sync.ReleaseRegularIfNotCanceled();
        await Record.ExceptionAsync(() => regularTask);
        await resetTask.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        Assert.Equal(new CatalogSyncStatus(succeededAt, false, null, null), syncStatus.GetStatus("S01"));

        var failedAt = succeededAt.AddHours(1);
        clock.UtcNow = failedAt;
        var failingService = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            new FailingCatalogSyncService(),
            new PosCartService(),
            catalogSyncStatus: syncStatus);

        var failure = await Assert.ThrowsAsync<HttpRequestException>(
            () => failingService.SyncCatalogAndReloadAsync("S01", forceFullDownload: false));

        Assert.Equal(
            new CatalogSyncStatus(succeededAt, false, failedAt, failure.Message),
            syncStatus.GetStatus("S01"));
    }

    [Fact]
    public async Task SyncCatalogInBackgroundAsync_reports_no_progress_and_passes_the_full_download_flag()
    {
        var sync = new FixedResultCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, new PosCartService());

        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
        Assert.Equal((false, false, false), sync.LastCall);

        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: true);
        Assert.Equal((false, true, false), sync.LastCall);

        // 中文注释：手动 / 启动同步照旧允许全量并上报进度。
        await service.SyncCatalogAndReloadAsync(
            "S01",
            forceFullDownload: false,
            new RecordingProgress<CatalogSyncProgress>(new ConcurrentQueue<CatalogSyncProgress>()));
        Assert.Equal((false, true, true), sync.LastCall);
    }

    [Fact]
    public async Task SyncCatalogInBackgroundAsync_records_a_deferred_full_download_as_canceled_not_failed()
    {
        var clock = new CatalogSyncStatusServiceTests.MutableTimeProvider(Timestamp);
        var syncStatus = new CatalogSyncStatusService(
            new CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository(),
            clock);
        var repository = new CountingCatalogRepository();
        var sync = new FixedResultCatalogSyncService { Failure = new CatalogFullDownloadDeferredException("S01", "plan-full") };
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            repository,
            sync,
            new PosCartService(),
            catalogSyncStatus: syncStatus);

        await Assert.ThrowsAsync<CatalogFullDownloadDeferredException>(
            () => service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false));

        // 中文注释：设置页不能显示“上次同步失败”；扫码索引也不重载。
        Assert.Equal(CatalogSyncStatus.Empty, syncStatus.GetStatus("S01"));
        Assert.Equal(0, repository.LoadCount);
        Assert.False(service.IsCatalogSyncActive);
    }

    [Fact]
    public async Task SyncCatalogInBackgroundAsync_gives_up_when_a_request_never_gets_an_answer()
    {
        // 复现线上的卡死：服务器收下请求后再也不回应（网络半路断掉时，收银机这一侧看到的就是这样），
        // 而目录接口的 HttpClient 没有超时，这个请求会一直等下去。
        await using var server = new UnresponsiveServer();
        using var httpClient = new HttpClient(ApiHttpHandlerFactory.Create(TimeSpan.FromSeconds(4)))
        {
            Timeout = Timeout.InfiniteTimeSpan
        };
        var clock = new FakeTimeProvider(Timestamp);
        var syncStatus = new CatalogSyncStatusService(
            new CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository(),
            new CatalogSyncStatusServiceTests.MutableTimeProvider(Timestamp));
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            new UnansweredRequestCatalogSyncService(httpClient, server.Address),
            new PosCartService(),
            catalogSyncStatus: syncStatus)
        {
            TimeLimitClock = clock
        };

        var stuckSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
        await server.RequestReceived.Task.WaitUntilCompletedAsync(() => $"sync={stuckSync.Status}");
        Assert.True(service.IsCatalogSyncActive);

        // 到了时限：放弃这一次，并且明确报成「超时」，而不是一直挂着。
        clock.Advance(service.BackgroundSyncTimeLimit);
        var timeout = await Assert.ThrowsAsync<TimeoutException>(
            () => stuckSync.WaitUntilCompletedAsync(() => "自动同步到时限后应当结束，而不是一直挂着"));

        // 同步锁和「同步进行中」的标记都放开了；设置页记成失败，不是「被取消」。
        Assert.False(service.IsCatalogSyncActive);
        Assert.Equal(
            new CatalogSyncStatus(null, false, Timestamp, timeout.Message),
            syncStatus.GetStatus("S01"));

        // 下一次自动同步照常进行，没有被上一次卡住。
        var items = await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false)
            .WaitUntilCompletedAsync(() => "上一次超时后同步锁应当已经释放");
        Assert.Single(items);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SyncCatalogInBackgroundAsync_lets_a_slow_sync_finish_inside_its_time_limit(bool allowFullDownload)
    {
        var clock = new FakeTimeProvider(Timestamp);
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, new PosCartService())
        {
            TimeLimitClock = clock
        };
        // 夜里允许整份下载的那次要久得多，时限也更长。
        Assert.True(service.BackgroundFullSyncTimeLimit > service.BackgroundSyncTimeLimit);
        var timeLimit = allowFullDownload ? service.BackgroundFullSyncTimeLimit : service.BackgroundSyncTimeLimit;

        var slowSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(slowSync));

        // 离时限只差一秒：还不能放弃。随后同步自己做完，结果照常返回。
        clock.Advance(timeLimit - TimeSpan.FromSeconds(1));
        sync.ReleaseRegularIfNotCanceled();
        var items = await slowSync.WaitUntilCompletedAsync(() => sync.Describe(slowSync));

        Assert.Single(items);
        Assert.False(sync.RegularCanceled);
    }

    [Fact]
    public async Task SyncCatalogInBackgroundAsync_gives_up_on_a_full_download_once_its_longer_limit_passes()
    {
        var clock = new FakeTimeProvider(Timestamp);
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, new PosCartService())
        {
            TimeLimitClock = clock
        };

        var fullSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: true);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(fullSync));

        clock.Advance(service.BackgroundFullSyncTimeLimit);
        await Assert.ThrowsAsync<TimeoutException>(
            () => fullSync.WaitUntilCompletedAsync(() => sync.Describe(fullSync)));
        Assert.True(sync.RegularCanceled);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SyncCatalogAndReloadAsync_is_never_cut_off_by_the_background_time_limit(bool forceFullDownload)
    {
        var clock = new FakeTimeProvider(Timestamp);
        var sync = new SlowToStopCatalogSyncService();
        var service = new ShellCatalogService(new LocalSellableItemIndex(), new FakeLocalCatalogRepository(), sync, new PosCartService())
        {
            TimeLimitClock = clock
        };

        // 启动、手动同步和数据重置都有人看着进度，首次整份下载也走这里：多久都不打断（与原来一致）。
        var attendedSync = service.SyncCatalogAndReloadAsync("S01", forceFullDownload);
        await sync.Started.Task.WaitUntilCompletedAsync(() => $"sync={attendedSync.Status}");
        clock.Advance(service.BackgroundFullSyncTimeLimit + TimeSpan.FromHours(1));

        // 放行之后假同步才去看令牌：如果时限也管到了这里，令牌已被取消，这一步就会抛出来。
        sync.Release();
        var items = await attendedSync.WaitUntilCompletedAsync(() => $"sync={attendedSync.Status}");

        Assert.Single(items);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SyncCatalogInBackgroundAsync_reports_a_requested_stop_as_canceled_not_as_a_timeout(bool stoppedByReset)
    {
        var syncStatus = new CatalogSyncStatusService(
            new CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository(),
            new CatalogSyncStatusServiceTests.MutableTimeProvider(Timestamp));
        var sync = new CoordinatedCatalogSyncService();
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            sync,
            new PosCartService(),
            catalogSyncStatus: syncStatus)
        {
            TimeLimitClock = new FakeTimeProvider(Timestamp)
        };
        // 每一步状态都记下来，不能只看最后：被重置抢占时，重置随后成功会把「失败」擦掉，
        // 只看最终状态的话，即使中途错记过一笔失败也看不出来。
        var statusHistory = new ConcurrentQueue<CatalogSyncStatus>();
        syncStatus.Changed += (_, _) => statusHistory.Enqueue(syncStatus.GetStatus("S01"));
        using var shutdown = new CancellationTokenSource();

        var backgroundSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false, shutdown.Token);
        await sync.RegularStarted.Task.WaitUntilCompletedAsync(() => sync.Describe(backgroundSync));

        // 关机，或者被「重置」抢占：都是外面要求停下，不是这次同步自己超时。
        Task? resetSync = null;
        if (stoppedByReset)
        {
            resetSync = service.SyncCatalogAndReloadAsync("S01", forceFullDownload: true);
        }
        else
        {
            shutdown.Cancel();
        }

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => backgroundSync.WaitUntilCompletedAsync(() => sync.Describe(backgroundSync)));
        if (resetSync is not null)
        {
            await resetSync.WaitUntilCompletedAsync(() => sync.Describe(backgroundSync, resetSync));
        }

        // 调用方据此不算失败、不退避；设置页也从头到尾没显示过「上次同步失败」。
        Assert.NotEmpty(statusHistory);
        Assert.DoesNotContain(statusHistory, status => status.IsLastAttemptFailed);
        Assert.False(service.IsCatalogSyncActive);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SyncCatalogInBackgroundAsync_reports_a_stop_requested_while_the_time_limit_passes_as_canceled(
        bool stopRequestedFirst)
    {
        var clock = new FakeTimeProvider(Timestamp);
        var syncStatus = new CatalogSyncStatusService(
            new CatalogSyncStatusServiceTests.InMemoryAppSettingsRepository(),
            new CatalogSyncStatusServiceTests.MutableTimeProvider(Timestamp));
        var sync = new SlowToStopCatalogSyncService();
        var service = new ShellCatalogService(
            new LocalSellableItemIndex(),
            new FakeLocalCatalogRepository(),
            sync,
            new PosCartService(),
            catalogSyncStatus: syncStatus)
        {
            TimeLimitClock = clock
        };
        using var shutdown = new CancellationTokenSource();

        var backgroundSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false, shutdown.Token);
        await sync.Started.Task.WaitUntilCompletedAsync(() => $"sync={backgroundSync.Status}");

        // 两件事赶在同一次收尾里：时限到了，外面也要求停下（关机）。哪个先到都一样，
        // 同步还没退出来的时候两个都已经成立。
        if (stopRequestedFirst)
        {
            shutdown.Cancel();
            clock.Advance(service.BackgroundSyncTimeLimit);
        }
        else
        {
            clock.Advance(service.BackgroundSyncTimeLimit);
            shutdown.Cancel();
        }

        sync.Release();

        // 只要是外面要求停下，就按「被取消」算：关机时不该再记一笔失败，也不该安排重试。
        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => backgroundSync.WaitUntilCompletedAsync(() => $"sync={backgroundSync.Status}"));
        Assert.False(syncStatus.GetStatus("S01").IsLastAttemptFailed);
        Assert.False(service.IsCatalogSyncActive);
    }

    [Theory]
    [InlineData("failed")]
    [InlineData("canceled")]
    [InlineData("abandoned-at-time-limit")]
    public async Task A_sync_that_stops_half_way_makes_the_next_unchanged_sync_reload_the_scan_index(string howItStopped)
    {
        var clock = new FakeTimeProvider(Timestamp);
        var priceIndex = new LocalSellableItemIndex();
        var repository = new CountingCatalogRepository { Items = [CreateItem("SKU-001")] };
        var sync = new FixedResultCatalogSyncService
        {
            Result = new LocalCatalogSyncResult("S01", 0, 1, 1, 0, LocalCatalogSyncModes.Full)
        };
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService())
        {
            TimeLimitClock = clock
        };
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
        Assert.Equal("SKU-001", Assert.Single(priceIndex.Items).ProductCode);

        // 这一次同步已经把新目录写进本地库（版本也跟着前进了），却在后面拉附属数据时停下：
        // 内存里的扫码索引没来得及重建，还是旧的。
        repository.Items = [CreateItem("SKU-NEW")];
        switch (howItStopped)
        {
            case "failed":
                sync.Failure = new HttpRequestException("connection reset");
                await Assert.ThrowsAsync<HttpRequestException>(
                    () => service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false));
                break;
            case "canceled":
                sync.Failure = new OperationCanceledException();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(
                    () => service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false));
                break;
            default:
                // 卡住不动，直到时限到点被放弃。
                sync.HangUntilCanceled = true;
                var stuckSync = service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
                await sync.Hanging.Task.WaitUntilCompletedAsync(() => $"sync={stuckSync.Status}");
                clock.Advance(service.BackgroundSyncTimeLimit);
                await Assert.ThrowsAsync<TimeoutException>(() => stuckSync.WaitUntilCompletedAsync());
                sync.HangUntilCanceled = false;
                break;
        }

        // 下一次服务端说「无变化」（本地版本已经是新的）：不能再沿用旧索引，要从本地库重读。
        sync.Failure = null;
        sync.Result = new LocalCatalogSyncResult("S01", 0, 0, 0, 0, LocalCatalogSyncModes.NoChange, CatalogChanged: false, CodeConflictsChanged: false);
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);

        Assert.Equal(2, repository.LoadCount);
        Assert.Equal("SKU-NEW", Assert.Single(priceIndex.Items).ProductCode);
    }

    [Fact]
    public async Task A_deferred_full_download_keeps_the_loaded_scan_index()
    {
        var priceIndex = new LocalSellableItemIndex();
        var repository = new CountingCatalogRepository { Items = [CreateItem("SKU-001")] };
        var sync = new FixedResultCatalogSyncService
        {
            Result = new LocalCatalogSyncResult("S01", 0, 1, 1, 0, LocalCatalogSyncModes.Full)
        };
        var service = new ShellCatalogService(priceIndex, repository, sync, new PosCartService());
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);

        // 白天推迟整份下载时什么都没写：内存索引仍然可信，之后的「无变化」照旧不重读。
        sync.Failure = new CatalogFullDownloadDeferredException("S01", "plan-full");
        await Assert.ThrowsAsync<CatalogFullDownloadDeferredException>(
            () => service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false));
        sync.Failure = null;
        sync.Result = new LocalCatalogSyncResult("S01", 0, 0, 0, 0, LocalCatalogSyncModes.NoChange, CatalogChanged: false, CodeConflictsChanged: false);
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);

        Assert.Equal(1, repository.LoadCount);
    }

    [Fact]
    public async Task Catalog_sync_reapplies_promotion_rules_only_when_they_change()
    {
        var repository = new FakeLocalCatalogRepository { PromotionRules = [CreatePromotionRule("P1")] };
        var cart = new PosCartService();
        var cartChanges = 0;
        cart.CartChanged += (_, _) => cartChanges++;
        var service = new ShellCatalogService(new LocalSellableItemIndex(), repository, new FixedResultCatalogSyncService(), cart);

        await service.SyncCatalogAndReloadAsync("S01", forceFullDownload: false);
        Assert.Equal(1, cartChanges);

        // 中文注释：每 30 分钟的自动同步规则没变，不能无故触发购物车与客显刷新。
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
        Assert.Equal(1, cartChanges);

        repository.PromotionRules = [CreatePromotionRule("P1", fixedPrice: 2.00m)];
        await service.SyncCatalogInBackgroundAsync("S01", allowFullDownload: false);
        Assert.Equal(2, cartChanges);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LoadLocalCatalogAsync_loads_the_stored_set_codes_without_depending_on_them(bool storedListIsBroken)
    {
        var priceIndex = new LocalSellableItemIndex();
        var setCodes = new StubProductSetCodeService
        {
            Exception = storedListIsBroken ? new IOException("database is locked") : null
        };
        var service = new ShellCatalogService(
            priceIndex,
            new FakeLocalCatalogRepository { Items = [CreateItem("SKU-001")] },
            new FixedResultCatalogSyncService(),
            new PosCartService(),
            productSetCodes: setCodes);

        await service.LoadLocalCatalogAsync("S01");

        Assert.Equal(["S01"], setCodes.LoadedStores);
        Assert.Equal("SKU-001", Assert.Single(priceIndex.Items).ProductCode);
    }

    [Fact]
    public async Task LoadLocalCatalogAsync_adds_code_conflict_products_to_price_index_only()
    {
        const string conflictCode = "6405090401470";
        var priceIndex = new LocalSellableItemIndex();
        var fly = CreateItem("P-FLY") with { LookupCode = conflictCode, DisplayName = "EXTENSION Fly Swatter" };
        var flower = CreateItem("P-FLOWER") with { LookupCode = conflictCode, DisplayName = "flower" };
        var repository = new FakeLocalCatalogRepository
        {
            Items = [fly],
            CodeConflictItems = [fly, flower]
        };
        var service = new ShellCatalogService(priceIndex, repository, new CoordinatedCatalogSyncService(), new PosCartService());

        var items = await service.LoadLocalCatalogAsync("S01");

        // 返回值仍是目录本身（商品数等统计口径不变），扫码索引额外带上冲突码的其它商品。
        Assert.Equal([fly], items);
        Assert.Equal(
            ["P-FLOWER", "P-FLY"],
            priceIndex.FindExactMatches("S01", conflictCode).Select(item => item.ProductCode).Order());
    }

    private static SellableItemDto CreateItem(string productCode, decimal price = 1m)
    {
        return new SellableItemDto(
            "S01",
            productCode,
            ReferenceCode: null,
            DisplayName: $"{productCode} item",
            LookupCode: productCode,
            ItemNumber: productCode,
            Barcode: productCode,
            RetailPrice: price,
            PriceSourceKind.StoreRetailPrice,
            "store-retail",
            QuantityFactor: 1m,
            UpdatedAt: Timestamp);
    }

    private static CatalogPromotionRuleDto CreatePromotionRule()
    {
        return new CatalogPromotionRuleDto(
            "PROMO-001",
            "Quantity discount",
            IsExclusive: true,
            Priority: 10,
            ApplyQuantity: 2,
            FixedPrice: 15m,
            MaxApplicationsPerOrder: null,
            DateTimeOffset.UtcNow.AddDays(-1),
            DateTimeOffset.UtcNow.AddDays(1),
            DateTimeOffset.UtcNow,
            [new CatalogPromotionProductDto("SKU-001", UnitWeight: 1)]);
    }

    private sealed class CoordinatedCatalogSyncService : ILocalCatalogSyncService
    {
        private readonly TaskCompletionSource _releaseRegular = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _activeWrites;
        private int _regularCallCount;

        public TaskCompletionSource RegularStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource SecondRegularStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource ResetStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public List<string> Calls { get; } = [];

        public int MaxActiveWrites { get; private set; }

        public bool RegularCanceled { get; private set; }

        public async Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            Calls.Add($"{storeCode}:{forceFullDownload.ToString().ToLowerInvariant()}");
            var activeWrites = Interlocked.Increment(ref _activeWrites);
            MaxActiveWrites = Math.Max(MaxActiveWrites, activeWrites);
            try
            {
                if (forceFullDownload)
                {
                    ResetStarted.SetResult();
                    return new LocalCatalogSyncResult(storeCode, 0, 1, 1, 0);
                }

                if (Interlocked.Increment(ref _regularCallCount) == 1)
                {
                    RegularStarted.SetResult();
                    try
                    {
                        await _releaseRegular.Task.WaitAsync(cancellationToken);
                    }
                    catch (OperationCanceledException)
                    {
                        RegularCanceled = true;
                        throw;
                    }
                }
                else
                {
                    SecondRegularStarted.SetResult();
                    progress?.Report(new CatalogSyncProgress(
                        storeCode,
                        CatalogSyncProgressStage.Comparing,
                        TotalCount: 0,
                        DownloadedCount: 0,
                        Percent: 0,
                        ComparePages: 1,
                        RemotePages: 0,
                        UpsertedCount: 0,
                        DeletedCount: 0,
                        ElapsedMilliseconds: 1)
                    {
                        ComparedCount = 1
                    });
                }

                return new LocalCatalogSyncResult(storeCode, 1, 1, 0, 0);
            }
            finally
            {
                Interlocked.Decrement(ref _activeWrites);
            }
        }

        public void ReleaseRegularIfNotCanceled()
        {
            _releaseRegular.TrySetResult();
        }

        /// <summary>等待超时或断言失败时输出假同步服务与相关任务的状态，便于从 CI 日志判断卡在哪一步。</summary>
        public string Describe(params Task[] tasks)
        {
            var taskStates = string.Join(", ", tasks.Select(task => task.Status));
            return $"calls=[{string.Join(", ", Calls)}] regularStarted={RegularStarted.Task.IsCompleted} " +
                   $"resetStarted={ResetStarted.Task.IsCompleted} regularCanceled={RegularCanceled} tasks=[{taskStates}]";
        }
    }

    private sealed class StubProductSetCodeService : IProductSetCodeService
    {
        public Exception? Exception { get; init; }

        public List<string> LoadedStores { get; } = [];

        public Task LoadAsync(string storeCode, CancellationToken cancellationToken = default)
        {
            LoadedStores.Add(storeCode);
            return Exception is null ? Task.CompletedTask : Task.FromException(Exception);
        }

        public Task SyncAsync(string storeCode, CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }

    private sealed class PromotionRefreshCatalogSyncService : ILocalCatalogSyncService
    {
        public IReadOnlyList<CatalogPromotionRuleDto> Rules { get; set; } = [];

        public Exception? Failure { get; set; }

        public List<string> RefreshStoreCodes { get; } = [];

        public Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            return Task.FromResult(new LocalCatalogSyncResult(storeCode, 0, 0, 0, 0));
        }

        public Task<IReadOnlyList<CatalogPromotionRuleDto>?> RefreshPromotionRulesAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            RefreshStoreCodes.Add(storeCode);
            return Failure is null
                ? Task.FromResult<IReadOnlyList<CatalogPromotionRuleDto>?>(Rules)
                : Task.FromException<IReadOnlyList<CatalogPromotionRuleDto>?>(Failure);
        }
    }

    private static CatalogPromotionRuleDto CreatePromotionRule(string promotionId, decimal fixedPrice = 2.50m)
    {
        return new CatalogPromotionRuleDto(
            promotionId,
            "Tissue 2 for $2.50",
            IsExclusive: false,
            Priority: 0,
            ApplyQuantity: 2,
            FixedPrice: fixedPrice,
            MaxApplicationsPerOrder: null,
            EffectiveStart: Timestamp,
            EffectiveEnd: Timestamp.AddDays(7),
            UpdatedAt: null,
            Products: [new CatalogPromotionProductDto("HB038-109", 1)]);
    }

    /// <summary>
    /// 收下连接和请求之后再也不回应、也不断开的本机服务器：
    /// 网络在半路断掉而两头都没收到通知时，收银机这一侧看到的就是这个样子。
    /// </summary>
    private sealed class UnresponsiveServer : IAsyncDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        private readonly CancellationTokenSource _stopped = new();
        private readonly Task _serving;

        public UnresponsiveServer()
        {
            _listener.Start();
            Address = new Uri($"http://127.0.0.1:{((IPEndPoint)_listener.LocalEndpoint).Port}/");
            _serving = ServeAsync();
        }

        public Uri Address { get; }

        public TaskCompletionSource RequestReceived { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        private async Task ServeAsync()
        {
            using var connection = await _listener.AcceptSocketAsync(_stopped.Token);
            _ = await connection.ReceiveAsync(new byte[4096].AsMemory(), SocketFlags.None, _stopped.Token);
            RequestReceived.TrySetResult();
            // 不回应也不断开，一直拿着连接到测试结束。
            await Task.Delay(Timeout.Infinite, _stopped.Token);
        }

        public async ValueTask DisposeAsync()
        {
            _stopped.Cancel();
            await Record.ExceptionAsync(() => _serving);
            _listener.Dispose();
            _stopped.Dispose();
        }
    }

    /// <summary>第一次同步发一个真实的 HTTP 请求并等它的回应（等不到就一直等）；之后的同步直接成功。</summary>
    private sealed class UnansweredRequestCatalogSyncService(HttpClient httpClient, Uri requestUri) : ILocalCatalogSyncService
    {
        private int _callCount;

        public async Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            if (Interlocked.Increment(ref _callCount) == 1)
            {
                // 与目录接口的取数方式一致：只带调用方给的令牌，请求本身没有任何时限。
                using var response = await httpClient.GetAsync(requestUri, cancellationToken);
            }

            return new LocalCatalogSyncResult(storeCode, 0, 1, 1, 0);
        }
    }

    /// <summary>
    /// 开始之后一直等测试放行，等的时候不理会取消；放行之后才看一眼令牌。
    /// 用来把「时限到了」和「外面要求停下」凑到同一刻，也用来证明某条路径上令牌根本没被取消。
    /// </summary>
    private sealed class SlowToStopCatalogSyncService : ILocalCatalogSyncService
    {
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            Started.TrySetResult();
            await _release.Task;
            cancellationToken.ThrowIfCancellationRequested();
            return new LocalCatalogSyncResult(storeCode, 0, 1, 1, 0);
        }

        public void Release()
        {
            _release.TrySetResult();
        }
    }

    private sealed class FixedResultCatalogSyncService : ILocalCatalogSyncService
    {
        public LocalCatalogSyncResult Result { get; set; } = new("S01", 0, 0, 0, 0);

        public Exception? Failure { get; set; }

        /// <summary>为 true 时同步一直不结束，直到它拿到的令牌被取消。</summary>
        public bool HangUntilCanceled { get; set; }

        public TaskCompletionSource Hanging { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public (bool ForceFullDownload, bool AllowFullDownload, bool ProgressProvided)? LastCall { get; private set; }

        public async Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            LastCall = (forceFullDownload, allowFullDownload, progress is not null);
            if (HangUntilCanceled)
            {
                Hanging.TrySetResult();
                await Task.Delay(Timeout.Infinite, cancellationToken);
            }

            return Failure is null ? Result : throw Failure;
        }
    }

    private sealed class CountingCatalogRepository : FakeLocalCatalogRepository
    {
        public int LoadCount { get; private set; }

        public override Task<IReadOnlyList<SellableItemDto>> LoadSellableItemsAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            LoadCount++;
            return base.LoadSellableItemsAsync(storeCode, cancellationToken);
        }
    }

    private sealed class FailingCatalogSyncService : ILocalCatalogSyncService
    {
        public Task<LocalCatalogSyncResult> FullSyncAsync(
            string storeCode,
            CancellationToken cancellationToken = default,
            IProgress<CatalogSyncProgress>? progress = null,
            bool forceFullDownload = false,
            bool allowFullDownload = true)
        {
            throw new HttpRequestException("network timeout");
        }
    }

    private sealed class RecordingProgress<T>(ConcurrentQueue<T> reports) : IProgress<T>
    {
        public void Report(T value)
        {
            reports.Enqueue(value);
        }
    }

    private class FakeLocalCatalogRepository : ILocalCatalogRepository
    {
        public IReadOnlyList<CatalogPromotionRuleDto> PromotionRules { get; set; } = [];

        public IReadOnlyList<SellableItemDto> Items { get; set; } = [CreateItem("RESET-ITEM")];

        public IReadOnlyList<SellableItemDto> CodeConflictItems { get; set; } = [];

        public Task<IReadOnlyList<SellableItemDto>> LoadCodeConflictItemsAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(CodeConflictItems);
        }

        public Task<ILocalCatalogStoreReplaceSession> BeginStoreReplaceSessionAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<ILocalCatalogStoreReplaceSession>(new FakeLocalCatalogStoreReplaceSession());
        }

        public Task ReplaceSellableItemsAsync(IEnumerable<SellableItemDto> items, CancellationToken cancellationToken = default)
        {
            return Task.CompletedTask;
        }

        public Task UpsertSellableItemsAsync(IEnumerable<SellableItemDto> items, CancellationToken cancellationToken = default)
        {
            return Task.CompletedTask;
        }

        public Task<int> DeleteByLookupCodesAsync(
            string storeCode,
            IEnumerable<string> lookupCodes,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(0);
        }

        public Task<SellableItemDto?> FindByLookupCodeAsync(
            string storeCode,
            string lookupCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<SellableItemDto?>(null);
        }

        public Task<IReadOnlyList<SellableItemDto>> LoadSpecialProductItemsAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<IReadOnlyList<SellableItemDto>>([]);
        }

        public Task SaveSpecialProductOrderAsync(
            string storeCode,
            IEnumerable<string> productCodes,
            CancellationToken cancellationToken = default)
        {
            return Task.CompletedTask;
        }

        public Task<int> UpdateSpecialProductFlagAsync(
            string storeCode,
            string productCode,
            bool isSpecialProduct,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(0);
        }

        public Task<int> ClearSpecialProductFlagsExceptAsync(
            string storeCode,
            IEnumerable<string> productCodesToKeep,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(0);
        }

        public Task<IReadOnlyList<LocalSellableItemCompareRow>> LoadSellableItemComparePageAsync(
            string storeCode,
            string? afterLookupCodeNormalized,
            int pageSize,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult<IReadOnlyList<LocalSellableItemCompareRow>>([]);
        }

        public virtual Task<IReadOnlyList<SellableItemDto>> LoadSellableItemsAsync(CancellationToken cancellationToken = default)
        {
            return LoadSellableItemsAsync("S01", cancellationToken);
        }

        public virtual Task<IReadOnlyList<SellableItemDto>> LoadSellableItemsAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(Items);
        }

        public Task ReplacePromotionRulesAsync(
            string storeCode,
            IEnumerable<CatalogPromotionRuleDto> rules,
            CancellationToken cancellationToken = default)
        {
            PromotionRules = rules.ToArray();
            return Task.CompletedTask;
        }

        public Task<IReadOnlyList<CatalogPromotionRuleDto>> LoadPromotionRulesAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            return Task.FromResult(PromotionRules);
        }

        private sealed class FakeLocalCatalogStoreReplaceSession : ILocalCatalogStoreReplaceSession
        {
            public Task StageAsync(IEnumerable<SellableItemDto> items, CancellationToken cancellationToken = default)
            {
                return Task.CompletedTask;
            }

            public Task<LocalCatalogStoreReplaceCommitResult> CommitAsync(CancellationToken cancellationToken = default)
            {
                return Task.FromResult(new LocalCatalogStoreReplaceCommitResult(0, 0));
            }

            public ValueTask DisposeAsync()
            {
                return ValueTask.CompletedTask;
            }
        }
    }

    private sealed class ThreadTrackingLocalCatalogRepository : FakeLocalCatalogRepository
    {
        public int LoadThreadId { get; private set; }

        public override Task<IReadOnlyList<SellableItemDto>> LoadSellableItemsAsync(
            string storeCode,
            CancellationToken cancellationToken = default)
        {
            LoadThreadId = Environment.CurrentManagedThreadId;
            return base.LoadSellableItemsAsync(storeCode, cancellationToken);
        }
    }

    private sealed class SingleThreadSynchronizationContext : SynchronizationContext
    {
        private readonly BlockingCollection<(SendOrPostCallback Callback, object? State)> _queue = [];

        public override void Post(SendOrPostCallback d, object? state)
        {
            _queue.Add((d, state));
        }

        public void RunOnCurrentThread()
        {
            foreach (var (callback, state) in _queue.GetConsumingEnumerable())
            {
                callback(state);
            }
        }

        public void Complete()
        {
            _queue.CompleteAdding();
        }
    }
}
