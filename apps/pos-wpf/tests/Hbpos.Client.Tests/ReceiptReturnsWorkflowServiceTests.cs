using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Tests;

public sealed class ReceiptReturnsWorkflowServiceTests
{
    [Fact]
    public async Task LookupOrderAsync_UsesRemoteReturnContextAndCalculatesAvailableQuantity()
    {
        var orderGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult(
            [
                new RemoteOrderHistorySummary(orderGuid, "S001", "POS-01", "Alice", DateTimeOffset.UtcNow, 20m, 0m, 20m, 1, "Cash", "Completed")
            ]),
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(orderGuid, lineGuid, quantity: 2m, actualAmount: 20m),
                [
                    new OrderReturnRecordDto(
                        Guid.NewGuid(),
                        Guid.NewGuid(),
                        orderGuid,
                        lineGuid,
                        "SKU-001",
                        "REF-001",
                        1m,
                        10m,
                        "C01",
                        DateTimeOffset.UtcNow)
                ])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), orderGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.True(result.IsRemote);
        Assert.False(result.ReturnRecordsMayBeStale);
        var line = Assert.Single(result.Order.Lines);
        Assert.Equal(1m, line.ReturnedQuantity);
        Assert.Equal(1m, line.AvailableQuantity);
        Assert.Equal(10m, line.ReturnUnitAmount);
        Assert.Equal(0, remote.QueryCallCount);
        Assert.Equal(1, remote.ReturnContextCallCount);
        Assert.True(remote.LastReturnContextCancellationToken.CanBeCanceled);
    }

    [Fact]
    public void RemoteLookupTimeout_IsTwoSeconds()
    {
        Assert.Equal(TimeSpan.FromSeconds(2), ReceiptReturnsWorkflowService.RemoteLookupTimeout);
    }

    [Fact]
    public async Task LookupOrderAsync_CancelsSlowRemoteAtDedicatedDeadline()
    {
        var cancellationObserved = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContextAsync = async (_, cancellationToken) =>
            {
                // 在取消异常里记录，而不是另注册回调：Cancel() 先执行 Task.Delay 的回调，其续延若被空闲线程
                // 立刻执行，using 会在观察回调运行前注销它，导致取消已发生却永远观察不到。
                try
                {
                    await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
                }
                catch (OperationCanceledException)
                {
                    cancellationObserved.TrySetResult();
                    throw;
                }

                return null;
            }
        };
        var service = CreateService(remote);

        // 外层只负责检测真正挂死；共享 Windows CI 高负载下定时器调度可能明显晚于业务的 2 秒 deadline。
        var result = await service
            .LookupOrderAsync(CreateOnlineSession(), Guid.NewGuid().ToString("D"))
            .WaitAsync(TimeSpan.FromSeconds(30));

        await cancellationObserved.Task.WaitAsync(AsyncTestWaitSupport.DefaultTimeout);
        Assert.Null(result.Order);
        Assert.Equal("Online order lookup timed out. Please retry.", result.StatusMessage);
    }

    [Fact]
    public async Task LookupOrderAsync_HoldsUiPriorityUntilRemoteLookupCompletes()
    {
        var orderGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var lookupStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseLookup = new TaskCompletionSource<OrderReturnContextDto?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContextAsync = (_, _) =>
            {
                lookupStarted.TrySetResult();
                // 本测试用闸门单独验证 UI 优先级的持有范围，避免与 2 秒业务 deadline 竞争。
                // 超时取消由 CancelsSlowRemoteAtDedicatedDeadline 测试独立覆盖。
                return releaseLookup.Task;
            }
        };
        var uiPriority = new UiPriorityCoordinator(
            TimeSpan.FromMilliseconds(1),
            TimeSpan.FromMilliseconds(1));
        var service = CreateService(remote, uiPriorityCoordinator: uiPriority);

        var lookupTask = service.LookupOrderAsync(CreateOnlineSession(), orderGuid.ToString("D"));
        await lookupStarted.Task.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.True(uiPriority.IsUiActive);
        var waitForIdleTask = uiPriority.WaitForUiIdleAsync();
        Assert.False(waitForIdleTask.IsCompleted);

        releaseLookup.SetResult(new OrderReturnContextDto(
            CreateRemoteOrder(orderGuid, lineGuid, quantity: 1m, actualAmount: 10m),
            []));
        var result = await lookupTask.WaitAsync(TimeSpan.FromSeconds(30));
        await waitForIdleTask.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.NotNull(result.Order);
        Assert.False(uiPriority.IsUiActive);
    }

    [Fact]
    public async Task LookupOrderAsync_FallsBackToLocalOrderWhenRemoteFails()
    {
        var order = CreateLocalOrder(Guid.NewGuid());
        var localRepository = new FakeLocalOrderRepository([order]);
        var service = CreateService(new ThrowingRemoteOrderHistoryService(), localRepository);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), order.OrderGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.False(result.IsRemote);
        Assert.True(result.ReturnRecordsMayBeStale);
        Assert.Equal(order.OrderGuid, result.Order.OrderGuid);
    }

    [Fact]
    public async Task LookupOrderAsync_RemoteTimeoutReturnsVisibleFailureWithoutLocalFallback()
    {
        var order = CreateLocalOrder(Guid.NewGuid());
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContextException = new TaskCanceledException("The request timed out.")
        };
        var service = CreateService(
            remote,
            new FakeLocalOrderRepository([order]));

        var result = await service.LookupOrderAsync(
            CreateOnlineSession(),
            order.OrderGuid.ToString("D"));

        Assert.Null(result.Order);
        Assert.False(result.IsRemote);
        Assert.False(result.ReturnRecordsMayBeStale);
        Assert.Equal("Online order lookup timed out. Please retry.", result.StatusMessage);
        Assert.Equal(1, remote.ReturnContextCallCount);
    }

    [Fact]
    public async Task LookupOrderAsync_ExplicitCancellationStillPropagates()
    {
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContextException = new OperationCanceledException(cancellation.Token)
        };
        var service = CreateService(remote);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            service.LookupOrderAsync(
                CreateOnlineSession(),
                Guid.NewGuid().ToString("D"),
                cancellation.Token));
    }

    [Theory]
    [InlineData("en-US", "Loaded local order; online lookup failed. Remote unavailable.")]
    [InlineData("zh-CN", "已加载本地订单；线上查询失败。Remote unavailable.")]
    public async Task LookupOrderAsync_RemoteFailureWithLocalOrderFormatsLocalizedStatus(string cultureName, string expectedStatus)
    {
        var order = CreateLocalOrder(Guid.NewGuid());
        var localRepository = new FakeLocalOrderRepository([order]);
        var service = CreateService(
            new ThrowingRemoteOrderHistoryService(),
            localRepository,
            localization: CreateLocalization(cultureName));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), order.OrderGuid.ToString("D"));

        Assert.Equal(expectedStatus, result.StatusMessage);
        Assert.DoesNotContain("{0}", result.StatusMessage, StringComparison.Ordinal);
        Assert.DoesNotContain("{1}", result.StatusMessage, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("en-US", "Loaded online order and return records.")]
    [InlineData("zh-CN", "已从线上订单历史加载订单和退货记录。")]
    public async Task LookupOrderAsync_RemoteOrderStatusDoesNotExposePlaceholder(string cultureName, string expectedStatus)
    {
        var orderGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(orderGuid, lineGuid, quantity: 1m, actualAmount: 10m),
                [])
        };
        var service = CreateService(remote, localization: CreateLocalization(cultureName));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), orderGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.Equal(expectedStatus, result.StatusMessage);
        Assert.DoesNotContain("{0}", result.StatusMessage, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("en-US", "Order was not found.")]
    [InlineData("zh-CN", "未找到订单。")]
    public async Task LookupOrderAsync_MissingOrderStatusDoesNotExposePlaceholder(string cultureName, string expectedStatus)
    {
        var service = CreateService(localization: CreateLocalization(cultureName));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), Guid.NewGuid().ToString("D"));

        Assert.Null(result.Order);
        Assert.Equal(expectedStatus, result.StatusMessage);
        Assert.DoesNotContain("{0}", result.StatusMessage, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("en-US", "Loaded local order; online order history is not available.")]
    [InlineData("zh-CN", "已加载本地订单；线上订单历史不可用。")]
    public async Task LookupOrderAsync_LocalOrderStatusDoesNotExposePlaceholder(string cultureName, string expectedStatus)
    {
        var order = CreateLocalOrder(Guid.NewGuid());
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([order]),
            localization: CreateLocalization(cultureName));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), order.OrderGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.Equal(expectedStatus, result.StatusMessage);
        Assert.DoesNotContain("{0}", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_LocalCardPaymentCapacitiesCarryOriginalOrderGuid()
    {
        var orderGuid = Guid.NewGuid();
        var order = new LocalOrder(
            orderGuid,
            "S001",
            "POS-01",
            "C01",
            "Alice",
            DateTimeOffset.UtcNow,
            10m,
            0m,
            10m,
            [
                new LocalOrderLine(Guid.NewGuid(), "SKU-001", "REF-001", "Milk", "690001", "ITEM-001", 1m, 10m, 0m, 10m, PriceSourceKind.StoreRetailPrice)
            ],
            [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Card, 10m, "SQ:local-payment-1")]);
        var service = CreateService(localRepository: new FakeLocalOrderRepository([order]));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), orderGuid.ToString("D"));

        Assert.NotNull(result.Order);
        var capacity = Assert.Single(result.Order.PaymentCapacities);
        Assert.Equal(PaymentMethodKind.Card, capacity.Method);
        Assert.Equal("SQ:local-payment-1", capacity.Reference);
        Assert.Equal(orderGuid, capacity.OriginalOrderGuid);
    }

    [Fact]
    public async Task LookupOrderAsync_LocalFallbackCountsLocalReturnsAndDisablesOriginalCardRefund()
    {
        var originalGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var original = CreateCardSaleOrder(originalGuid, lineGuid, quantity: 3m, cardReference: "SQ:card-1");
        var pendingReturn = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 10m, originalReference: "SQ:card-1");
        var syncedReturn = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 10m, originalReference: "SQ:card-1");
        var repository = new FakeLocalOrderRepository([original, pendingReturn, syncedReturn]);
        repository.SyncedOrders.Add(syncedReturn.OrderGuid);
        var service = CreateService(new ThrowingRemoteOrderHistoryService(), repository);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), originalGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.True(result.ReturnRecordsMayBeStale);
        // 降级到本地时服务端记录不可见，本机保存的退货单（含已同步的）都要计入已退数量。
        var line = Assert.Single(result.Order.Lines);
        Assert.Equal(2m, line.ReturnedQuantity);
        Assert.Equal(1m, line.AvailableQuantity);
        Assert.Equal(2, result.Order.ReturnRecords.Count);
        // 陈旧状态下禁止原路退卡：卡付款可退额度清零，不再进入购物车的退款额度。
        var capacity = Assert.Single(result.Order.PaymentCapacities, c => c.Method == PaymentMethodKind.Card);
        Assert.Equal(0m, capacity.RemainingAmount);
        Assert.Equal(capacity.OriginalAmount, capacity.RefundedAmount);
        Assert.Contains("Refund to the original card is disabled", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_OfflineLocalLookupDisablesOriginalCardRefundWithLocalizedNotice()
    {
        var originalGuid = Guid.NewGuid();
        var original = CreateCardSaleOrder(originalGuid, Guid.NewGuid(), quantity: 1m, cardReference: "SQ:card-1");
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([original]),
            localization: CreateLocalization("zh-CN"));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), originalGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.All(
            result.Order.PaymentCapacities.Where(c => c.Method == PaymentMethodKind.Card),
            capacity => Assert.Equal(0m, capacity.RemainingAmount));
        Assert.Contains("不能原路退回银行卡", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_RemoteContextMergesUnsyncedLocalReturnsIntoQuantityAndCardCapacity()
    {
        var originalGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var serverReturnOrderGuid = Guid.NewGuid();
        var pendingReturn = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 10m, originalReference: "SQ:card-1");
        var syncedReturn = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 10m, originalReference: "SQ:card-1");
        // 服务端已记录、但本机状态尚未回写为 Synced 的退货单：以服务端为准，不能重复计数。
        var alreadyOnServer = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 10m, originalReference: "SQ:card-1") with
        {
            OrderGuid = serverReturnOrderGuid
        };
        var repository = new FakeLocalOrderRepository([pendingReturn, syncedReturn, alreadyOnServer]);
        repository.SyncedOrders.Add(syncedReturn.OrderGuid);
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(originalGuid, lineGuid, quantity: 5m, actualAmount: 50m),
                [
                    new OrderReturnRecordDto(Guid.NewGuid(), serverReturnOrderGuid, originalGuid, lineGuid, "SKU-001", "REF-001", 1m, 10m, "C01", DateTimeOffset.UtcNow),
                    new OrderReturnRecordDto(Guid.NewGuid(), syncedReturn.OrderGuid, originalGuid, lineGuid, "SKU-001", "REF-001", 1m, 10m, "C01", DateTimeOffset.UtcNow)
                ],
                PaymentCapacities:
                [
                    new OrderReturnPaymentCapacityDto(PaymentMethodKind.Card, 50m, 20m, 30m, "SQ:card-1", null, originalGuid)
                ])
        };
        var service = CreateService(remote, repository);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), originalGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.True(result.IsRemote);
        Assert.False(result.ReturnRecordsMayBeStale);
        var line = Assert.Single(result.Order.Lines);
        // 服务端 2 件 + 本机未同步的 1 件。
        Assert.Equal(3m, line.ReturnedQuantity);
        Assert.Equal(3, result.Order.ReturnRecords.Count);
        var capacity = Assert.Single(result.Order.PaymentCapacities);
        Assert.Equal(20m, capacity.RemainingAmount);
        Assert.Equal(30m, capacity.RefundedAmount);
    }

    [Fact]
    public async Task LookupOrderAsync_RemoteContextWithUnreadableLocalReturnsFailsClosedOnCardRefund()
    {
        var originalGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var repository = new FakeLocalOrderRepository([]) { ReturnOrdersException = new InvalidOperationException("sqlite busy") };
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(originalGuid, lineGuid, quantity: 2m, actualAmount: 20m),
                [],
                PaymentCapacities:
                [
                    new OrderReturnPaymentCapacityDto(PaymentMethodKind.Card, 20m, 0m, 20m, "SQ:card-1", null, originalGuid)
                ])
        };
        var service = CreateService(remote, repository);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), originalGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.True(result.ReturnRecordsMayBeStale);
        Assert.Equal(0m, Assert.Single(result.Order.PaymentCapacities).RemainingAmount);
    }

    [Fact]
    public async Task LookupOrderAsync_UnmatchedLocalCardRefundBlocksEveryCardPaymentWhenOriginalIsAmbiguous()
    {
        var originalGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        // 退款引用没有 original 部分，且原单有两笔卡付款：无法归属，全部占满。
        var returnOrder = CreateReturnOrder(originalGuid, lineGuid, quantity: 1m, cardRefund: 5m, originalReference: null);
        var repository = new FakeLocalOrderRepository([returnOrder]);
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(originalGuid, lineGuid, quantity: 4m, actualAmount: 40m),
                [],
                PaymentCapacities:
                [
                    new OrderReturnPaymentCapacityDto(PaymentMethodKind.Card, 20m, 0m, 20m, "SQ:card-1", null, originalGuid),
                    new OrderReturnPaymentCapacityDto(PaymentMethodKind.Card, 20m, 0m, 20m, "SQ:card-2", null, originalGuid)
                ])
        };
        var service = CreateService(remote, repository);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), originalGuid.ToString("D"));

        Assert.NotNull(result.Order);
        Assert.All(result.Order.PaymentCapacities, capacity => Assert.Equal(0m, capacity.RemainingAmount));
    }

    [Fact]
    public async Task LookupNoReceiptProductAsync_ReturnsCurrentLocalCatalogItem()
    {
        var priceIndex = new LocalSellableItemIndex();
        priceIndex.ReplaceAll([CreateItem()]);
        var service = CreateService(priceIndex: priceIndex);

        var result = await service.LookupNoReceiptProductAsync(CreateOnlineSession(), "690001");

        Assert.NotNull(result.Item);
        Assert.Equal("SKU-001", result.Item.ProductCode);
    }

    [Fact]
    public async Task LookupNoReceiptProductAsync_searches_after_exact_miss()
    {
        var priceIndex = new LocalSellableItemIndex();
        priceIndex.ReplaceAll([CreateItem("SKU-001", "Green Tea", "690001", 2m)]);
        var service = CreateService(priceIndex: priceIndex);

        var result = await service.LookupNoReceiptProductAsync(CreateOnlineSession(), "tea");

        Assert.NotNull(result.Item);
        Assert.Equal("SKU-001", result.Item.ProductCode);
    }

    [Theory]
    [InlineData("en-US", "Product was not found in the local catalog.")]
    [InlineData("zh-CN", "未在本地目录中找到商品。")]
    public void LookupNoReceiptProduct_MissingProductStatusDoesNotExposePlaceholder(string cultureName, string expectedStatus)
    {
        var service = CreateService(localization: CreateLocalization(cultureName));

        var result = service.LookupNoReceiptProduct(CreateOnlineSession(), "MISSING-SKU");

        Assert.Null(result.Item);
        Assert.Equal(expectedStatus, result.StatusMessage);
        Assert.DoesNotContain("{0}", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public void CreateNoReceiptOpenItem_UsesOpenItemWithEnteredNameAndPrice()
    {
        var priceIndex = new LocalSellableItemIndex();
        priceIndex.ReplaceAll([CreateItem("OPEN-SKU", "Open Item", "OPENITEM", 0m)]);
        var service = CreateService(priceIndex: priceIndex);

        var first = service.CreateNoReceiptOpenItem(CreateOnlineSession(), "Manual Refund", 12.34m);
        var second = service.CreateNoReceiptOpenItem(CreateOnlineSession(), "Manual Refund", 12.34m);

        Assert.NotNull(first.Line);
        Assert.NotNull(second.Line);
        Assert.Equal("OPEN-SKU", first.Line.ProductCode);
        Assert.Equal("Manual Refund", first.Line.DisplayName);
        Assert.Equal("OPENITEM", first.Line.LookupCode);
        Assert.Equal(12.34m, first.Line.UnitPrice);
        Assert.Null(first.Line.OriginalOrderGuid);
        Assert.Null(first.Line.OriginalOrderLineGuid);
        Assert.NotEqual(first.Line.ReturnSourceKey, second.Line.ReturnSourceKey);
    }

    [Fact]
    public void CreateNoReceiptOpenItem_ReturnsErrorWhenOpenItemIsMissingOrDuplicated()
    {
        var missingService = CreateService(priceIndex: new LocalSellableItemIndex());

        var missing = missingService.CreateNoReceiptOpenItem(CreateOnlineSession(), "Manual Refund", 12.34m);

        Assert.Null(missing.Line);
        Assert.Equal("OPENITEM was not found in the local catalog.", missing.StatusMessage);

        var duplicateIndex = new LocalSellableItemIndex();
        duplicateIndex.ReplaceAll([
            CreateItem("OPEN-SKU-1", "Open Item 1", "OPENITEM", 0m),
            CreateItem("OPEN-SKU-2", "Open Item 2", "OPENITEM", 0m)
        ]);
        var duplicateService = CreateService(priceIndex: duplicateIndex);

        var duplicate = duplicateService.CreateNoReceiptOpenItem(CreateOnlineSession(), "Manual Refund", 12.34m);

        Assert.Null(duplicate.Line);
        Assert.Equal("Multiple OPENITEM records were found in the local catalog.", duplicate.StatusMessage);
    }

    // ---- 小票单号条码（GUID 末 8 位）扫码查单 ----

    private const string AmbiguousStatus = "Several orders share this number. Pick the one that matches the date and amount on the receipt.";

    // 7e4c91d2-…-5c8d6e0f13ab 的小票单号是 6E0F13AB。
    private static readonly Guid ShortCodeOrderGuid = Guid.Parse("7e4c91d2-0b5a-4f3e-9a21-5c8d6e0f13ab");

    private static RemoteOrderHistorySummary RemoteSummary(Guid orderGuid)
    {
        return new RemoteOrderHistorySummary(orderGuid, "S001", "POS-01", "Alice", DateTimeOffset.UtcNow, 20m, 0m, 20m, 1, "Cash", "Completed");
    }

    [Theory]
    [InlineData("6E0F13AB")]
    [InlineData("6e0f13ab")]
    [InlineData("  6E0F13AB  ")]
    public async Task LookupOrderAsync_ShortCodeOnlyAcceptsOrderWhoseGuidEndsWithIt(string scanned)
    {
        var lineGuid = Guid.NewGuid();
        // 服务端是子串匹配，会带回「GUID 里碰巧含有这 8 位」的噪音订单；只有末 8 位相等的才算。
        var noiseContains = Guid.Parse("6e0f13ab-0000-0000-0000-000000000000");
        var noiseOther = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult(
                [RemoteSummary(noiseContains), RemoteSummary(ShortCodeOrderGuid), RemoteSummary(noiseOther)]),
            ReturnContext = new OrderReturnContextDto(CreateRemoteOrder(ShortCodeOrderGuid, lineGuid, 1m, 10m), [])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), scanned);

        Assert.NotNull(result.Order);
        Assert.Equal(ShortCodeOrderGuid, result.Order.OrderGuid);
        Assert.True(result.IsRemote);
        // 只查一次候选（规范化后的大写短码、多取一批），命中唯一订单后直接取退货上下文。
        var query = Assert.Single(remote.Queries);
        Assert.Equal("6E0F13AB", query.Keyword);
        Assert.Equal("S001", query.StoreCode);
        Assert.Equal(20, query.Take);
        Assert.Equal(1, remote.ReturnContextCallCount);
    }

    [Fact]
    public async Task LookupOrderAsync_ShortCodeMatchingSeveralOrdersListsCandidatesInsteadOfGuessing()
    {
        var other = Guid.Parse("ffffffff-0000-0000-0000-5c8d6e0f13ab");
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult([RemoteSummary(ShortCodeOrderGuid), RemoteSummary(other)]),
            ReturnContext = new OrderReturnContextDto(CreateRemoteOrder(ShortCodeOrderGuid, Guid.NewGuid(), 1m, 10m), [])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), "6E0F13AB");

        Assert.Null(result.Order);
        Assert.Equal(AmbiguousStatus, result.StatusMessage);
        Assert.False(result.IsRemote);
        // 候选单交给收银员对照小票挑选，两张都要列出来。
        Assert.NotNull(result.Candidates);
        Assert.Equal(
            new[] { ShortCodeOrderGuid, other }.OrderBy(guid => guid),
            result.Candidates!.Select(candidate => candidate.OrderGuid).OrderBy(guid => guid));
        // 绝不能猜一条去取退货上下文，也不能落回关键字路径再取第一条。
        Assert.Equal(0, remote.ReturnContextCallCount);
        Assert.Single(remote.Queries);
    }

    [Fact]
    public async Task LookupOrderAsync_ShortCodeAmbiguousMessageIsLocalized()
    {
        var other = Guid.Parse("ffffffff-0000-0000-0000-5c8d6e0f13ab");
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult([RemoteSummary(ShortCodeOrderGuid), RemoteSummary(other)])
        };
        var service = CreateService(remote, localization: CreateLocalization("zh-CN"));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), "6E0F13AB");

        Assert.Equal("多张订单是同一个单号，请按小票上的日期和金额选择。", result.StatusMessage);
    }

    [Fact]
    public async Task LookupOrderAsync_ShortCodeWithNoMatchingOrderFallsBackToTheOriginalKeywordPath()
    {
        // 候选里没有末 8 位相等的订单：走原有「关键字取第 1 条」路径，行为与改动前一致。
        var fallbackGuid = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult([RemoteSummary(fallbackGuid)]),
            ReturnContext = new OrderReturnContextDto(CreateRemoteOrder(fallbackGuid, Guid.NewGuid(), 1m, 10m), [])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), "6E0F13AB");

        Assert.Equal(fallbackGuid, result.Order?.OrderGuid);
        Assert.Equal(2, remote.Queries.Count);
        Assert.Equal(20, remote.Queries[0].Take);
        Assert.Equal(1, remote.Queries[1].Take);
        Assert.Equal("6E0F13AB", remote.Queries[1].Keyword);
    }

    [Theory]
    [InlineData("ORDER-001")]   // 普通关键字
    [InlineData("6E0F13A")]     // 7 位
    [InlineData("6E0F13ABC")]   // 9 位
    [InlineData("6E0F13AG")]    // 非十六进制
    public async Task LookupOrderAsync_NonShortCodeKeywordsKeepTheSingleResultQuery(string keyword)
    {
        var orderGuid = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            QueryResult = new RemoteOrderHistoryResult([RemoteSummary(orderGuid)]),
            ReturnContext = new OrderReturnContextDto(CreateRemoteOrder(orderGuid, Guid.NewGuid(), 1m, 10m), [])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), keyword);

        Assert.Equal(orderGuid, result.Order?.OrderGuid);
        var query = Assert.Single(remote.Queries);
        Assert.Equal(1, query.Take);
        Assert.Equal(keyword, query.Keyword);
    }

    [Fact]
    public async Task LookupOrderAsync_LocalShortCodeFindsTheOrderByGuidSuffix()
    {
        var order = CreateLocalOrder(ShortCodeOrderGuid);
        var noise = CreateLocalOrder(Guid.Parse("6e0f13ab-0000-0000-0000-000000000000"));
        var service = CreateService(localRepository: new FakeLocalOrderRepository([noise, order]));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "6e0f13ab");

        Assert.Equal(ShortCodeOrderGuid, result.Order?.OrderGuid);
    }

    [Fact]
    public async Task LookupOrderAsync_LocalShortCodeCollisionListsCandidatesNewestFirst()
    {
        var first = CreateLocalOrder(ShortCodeOrderGuid);
        var second = CreateLocalOrder(Guid.Parse("ffffffff-0000-0000-0000-5c8d6e0f13ab")) with { SoldAt = first.SoldAt.AddDays(1) };
        var service = CreateService(localRepository: new FakeLocalOrderRepository([first, second]));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "6E0F13AB");

        Assert.Null(result.Order);
        Assert.Equal(AmbiguousStatus, result.StatusMessage);
        Assert.Equal(
            new[] { second.OrderGuid, first.OrderGuid },
            result.Candidates!.Select(candidate => candidate.OrderGuid));
    }

    [Fact]
    public async Task LookupOrderAsync_LocalShortCodeCollisionAcrossStoresPrefersTheCurrentStore()
    {
        var mine = CreateLocalOrder(ShortCodeOrderGuid);
        var otherStore = CreateLocalOrder(Guid.Parse("ffffffff-0000-0000-0000-5c8d6e0f13ab")) with { StoreCode = "S002" };
        var service = CreateService(localRepository: new FakeLocalOrderRepository([mine, otherStore]));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "6E0F13AB");

        Assert.Equal(ShortCodeOrderGuid, result.Order?.OrderGuid);
    }

    [Fact]
    public async Task LookupOrderAsync_ShortCodeOnlineRemoteFailureFallsBackToLocalSuffixMatch()
    {
        var order = CreateLocalOrder(ShortCodeOrderGuid);
        var service = CreateService(new ThrowingRemoteOrderHistoryService(), new FakeLocalOrderRepository([order]));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), "6E0F13AB");

        Assert.Equal(ShortCodeOrderGuid, result.Order?.OrderGuid);
        Assert.True(result.ReturnRecordsMayBeStale);
    }

    // 本机时间固定为 2026-11-02 01:00 UTC（本机时区按 UTC）：最早可退日期 = 2025-11-02。
    private static readonly DateTimeOffset WindowNow = new(2026, 11, 2, 1, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task LookupOrderAsync_ServerOrderWindowRejectionIsShownWithoutLocalFallback()
    {
        // 服务端按「最早 1 年」拒绝是确定结论：即使本机有这张单（本机订单永久保留），也不能退回本机加载。
        var order = CreateLocalOrder(Guid.NewGuid()) with { SoldAt = WindowNow.AddDays(-2) };
        const string serverMessage = "原单日期 2025-10-01 早于 2025-11-02，超过可退货期限，不能按原单退货。 / The original order (2025-10-01) is older than 2025-11-02 and can no longer be returned against.";
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContextException = new CatalogApiException(
                serverMessage,
                System.Net.HttpStatusCode.BadRequest,
                OrderQueryWindowRules.ErrorTooOldForReturn)
        };
        var service = CreateService(remote, new FakeLocalOrderRepository([order]), timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), order.OrderGuid.ToString("D"));

        Assert.Null(result.Order);
        Assert.False(result.IsRemote);
        Assert.Equal(serverMessage, result.StatusMessage);
    }

    [Theory]
    [InlineData("en-US", "This order was sold on 2025-11-01, more than one year ago")]
    [InlineData("zh-CN", "原单日期 2025-11-01，已超过 1 年")]
    public async Task LookupOrderAsync_OfflineLocalOrderOlderThanOneYearIsRejected(string cultureName, string expectedStatus)
    {
        var order = CreateLocalOrder(Guid.NewGuid()) with { SoldAt = new DateTimeOffset(2025, 11, 1, 18, 0, 0, TimeSpan.Zero) };
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([order]),
            localization: CreateLocalization(cultureName),
            timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), order.OrderGuid.ToString("D"));

        Assert.Null(result.Order);
        Assert.StartsWith(expectedStatus, result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_OfflineLocalOrderSoldOnTheEarliestDayIsAllowed()
    {
        var order = CreateLocalOrder(Guid.NewGuid()) with { SoldAt = new DateTimeOffset(2025, 11, 2, 0, 30, 0, TimeSpan.Zero) };
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([order]),
            timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), order.OrderGuid.ToString("D"));

        Assert.Equal(order.OrderGuid, result.Order?.OrderGuid);
    }

    [Fact]
    public async Task LookupOrderAsync_ServerNotFoundDoesNotLoadLocalOrderOlderThanOneYear()
    {
        // 线上按 1 年下限查不到旧单 → 退回本机：本机那张旧单也必须被挡住（这是此前的绕过口）。
        var order = CreateLocalOrder(Guid.NewGuid()) with { SoldAt = new DateTimeOffset(2025, 6, 1, 3, 0, 0, TimeSpan.Zero) };
        var remote = new FakeRemoteOrderHistoryService { ReturnContext = null };
        var service = CreateService(remote, new FakeLocalOrderRepository([order]), timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOnlineSession(), order.OrderGuid.ToString("D"));

        Assert.Null(result.Order);
        Assert.Contains("2025-06-01", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_OfflineShortCodeIgnoresOrdersOlderThanOneYear()
    {
        // 两张单末 8 位相同：一年前的不进候选，只剩近期那张时直接加载，不弹「多张订单同一单号」。
        var old = CreateLocalOrder(Guid.Parse("11111111-0000-0000-0000-0000a1b2c3d4")) with { SoldAt = new DateTimeOffset(2025, 6, 1, 3, 0, 0, TimeSpan.Zero) };
        var recent = CreateLocalOrder(Guid.Parse("22222222-0000-0000-0000-0000a1b2c3d4")) with { SoldAt = WindowNow.AddDays(-3) };
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([old, recent]),
            timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "A1B2C3D4");

        Assert.Equal(recent.OrderGuid, result.Order?.OrderGuid);
        Assert.Null(result.Candidates);
    }

    [Fact]
    public async Task LookupOrderAsync_OfflineShortCodeMatchingOnlyAnOldOrderSaysItIsTooOld()
    {
        var old = CreateLocalOrder(Guid.Parse("11111111-0000-0000-0000-0000a1b2c3d4")) with { SoldAt = new DateTimeOffset(2025, 6, 1, 3, 0, 0, TimeSpan.Zero) };
        var service = CreateService(
            localRepository: new FakeLocalOrderRepository([old]),
            timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "A1B2C3D4");

        Assert.Null(result.Order);
        Assert.Contains("2025-06-01", result.StatusMessage, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LookupOrderAsync_OfflineKeywordLookupOnlySearchesTheLastYear()
    {
        var order = CreateLocalOrder(Guid.NewGuid()) with { SoldAt = WindowNow.AddDays(-1) };
        var localRepository = new FakeLocalOrderRepository([order]);
        var service = CreateService(localRepository: localRepository, timeProvider: new FixedLocalTimeProvider(WindowNow));

        var result = await service.LookupOrderAsync(CreateOfflineSession(), "690001");

        Assert.Equal(order.OrderGuid, result.Order?.OrderGuid);
        var keywordQuery = Assert.Single(localRepository.Queries, query => query.Keyword == "690001");
        Assert.Equal(new DateTimeOffset(2025, 11, 2, 0, 0, 0, TimeSpan.Zero), keywordQuery.SoldFrom);
    }

    // ---- 退货金额取整对齐（W2-1）：退货单价四舍五入后 × 数量不能超过原行实收，否则服务端永久拒收 ----

    [Fact]
    public void ReconcileWithRemainingAmount_WhenRoundedUnitPriceOvershoots_SplitsRemainderSoTotalEqualsOriginal()
    {
        // 3 件 $5.00 的促销行：单价 round(5/3, 2) = 1.67，3 × 1.67 = 5.01 > 5.00。
        var pending = CreatePendingReturn(quantity: 3m, unitPrice: 1.67m, remainingAmount: 5.00m, remainingQuantity: 3m);

        var segments = ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(pending);

        Assert.Equal(2, segments.Count);
        Assert.Equal((2m, 1.67m), (segments[0].Quantity, segments[0].UnitPrice));
        Assert.Equal((1m, 1.66m), (segments[1].Quantity, segments[1].UnitPrice));
        Assert.Equal(pending.ReturnSourceKey, segments[0].ReturnSourceKey);
        Assert.Equal(pending.ReturnSourceKey + ReceiptReturnsWorkflowService.RoundingRemainderKeySuffix, segments[1].ReturnSourceKey);
        Assert.Equal(5.00m, SumAmount(segments));
    }

    [Fact]
    public void ReconcileWithRemainingAmount_WhenRoundedUnitPriceUndershoots_RefundsTheFullRemainder()
    {
        // 3 件 $4.96：单价 1.65，3 × 1.65 = 4.95，整行退完要把最后 1 分也退给顾客。
        var pending = CreatePendingReturn(quantity: 3m, unitPrice: 1.65m, remainingAmount: 4.96m, remainingQuantity: 3m);

        var segments = ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(pending);

        Assert.Equal(4.96m, SumAmount(segments));
        Assert.Equal(3m, segments.Sum(segment => segment.Quantity));
    }

    [Fact]
    public void ReconcileWithRemainingAmount_WhenPartialReturnStaysWithinRemainder_IsUnchanged()
    {
        // 3 件里只退 1 件：1.67 ≤ 剩余 5.00，不需要调整。
        var pending = CreatePendingReturn(quantity: 1m, unitPrice: 1.67m, remainingAmount: 5.00m, remainingQuantity: 3m);

        var segments = ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(pending);

        Assert.Same(pending, Assert.Single(segments));
    }

    [Fact]
    public void ReconcileWithRemainingAmount_WhenLastUnitWouldExceedRemainder_LowersItsPrice()
    {
        // 此前已分两次各退 1 件 1.67（共 3.34），最后 1 件只剩 1.66 可退。
        var pending = CreatePendingReturn(quantity: 1m, unitPrice: 1.67m, remainingAmount: 1.66m, remainingQuantity: 1m);

        var segment = Assert.Single(ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(pending));

        Assert.Equal(1m, segment.Quantity);
        Assert.Equal(1.66m, segment.UnitPrice);
    }

    [Fact]
    public void ReconcileWithRemainingAmount_WhenDivisibleOrNoReceiptInfo_IsUnchanged()
    {
        var divisible = CreatePendingReturn(quantity: 2m, unitPrice: 5m, remainingAmount: 10m, remainingQuantity: 2m);
        var noReceipt = CreatePendingReturn(quantity: 3m, unitPrice: 1.67m, remainingAmount: null, remainingQuantity: null);

        Assert.Same(divisible, Assert.Single(ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(divisible)));
        Assert.Same(noReceipt, Assert.Single(ReceiptReturnsWorkflowService.ReconcileWithRemainingAmount(noReceipt)));
    }

    [Fact]
    public void AddReturnLinesToCart_WhenWholePromotionLineIsReturned_CartTotalEqualsOriginalLineAmount()
    {
        var cart = new PosCartService();
        var localRepository = new FakeLocalOrderRepository([]);
        var service = new ReceiptReturnsWorkflowService(
            new FakeReceiptQueryService(localRepository),
            localRepository,
            null,
            new LocalSellableItemIndex(),
            cart);

        service.AddReturnLinesToCart(
            [CreatePendingReturn(quantity: 3m, unitPrice: 1.67m, remainingAmount: 5.00m, remainingQuantity: 3m)]);

        Assert.Equal(2, cart.Lines.Count);
        Assert.Equal(-5.00m, cart.Lines.Sum(line => line.ActualAmount));
        Assert.Equal(3m, cart.Lines.Sum(line => line.Quantity));
    }

    [Fact]
    public async Task LookupOrderAsync_CalculatesRemainingAmountFromPreviousReturnRecords()
    {
        var orderGuid = Guid.NewGuid();
        var lineGuid = Guid.NewGuid();
        var remote = new FakeRemoteOrderHistoryService
        {
            ReturnContext = new OrderReturnContextDto(
                CreateRemoteOrder(orderGuid, lineGuid, quantity: 3m, actualAmount: 5.00m),
                [
                    new OrderReturnRecordDto(
                        Guid.NewGuid(), Guid.NewGuid(), orderGuid, lineGuid, "SKU-001", "REF-001",
                        1m, 1.67m, "C01", DateTimeOffset.UtcNow)
                ])
        };
        var service = CreateService(remote);

        var result = await service.LookupOrderAsync(CreateOnlineSession(), orderGuid.ToString("D"));

        var line = Assert.Single(Assert.IsType<ReceiptReturnOrder>(result.Order).Lines);
        Assert.Equal(1.67m, line.ReturnedAmount);
        Assert.Equal(3.33m, line.RemainingAmount);
        Assert.Equal(2m, line.AvailableQuantity);
    }

    // ---- 分次退同一小票行（W2-1 续）：合并后总额不超过、整行退完精确等于原行实收减已退 ----

    [Theory]
    // 3 件实收 $5.00，单价取整 round(5/3)=1.67，分三/两次退：合并后整行必须精确等于 5.00，不是 3×1.67=5.01。
    [InlineData(new[] { 1.0, 1.0, 1.0 })]
    [InlineData(new[] { 1.0, 2.0 })]
    [InlineData(new[] { 2.0, 1.0 })]
    [InlineData(new[] { 3.0 })]
    public void IncrementalReturns_WholeLineAcrossConfirms_CartTotalEqualsOriginalLineAmount(double[] confirmQuantities)
    {
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        foreach (var quantity in confirmQuantities)
        {
            ConfirmReturn(service, cart, orderGuid, lineGuid, (decimal)quantity, 1.67m, remainingAmount: 5.00m, remainingQuantity: 3m);
        }

        Assert.Equal(5.00m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.Equal(3m, CartReturnQuantity(cart, orderGuid, lineGuid));
        // 任一中间步骤都不得超过剩余；整行退完必须精确等于剩余。
        Assert.True(CartReturnAmount(cart, orderGuid, lineGuid) <= 5.00m);
    }

    [Fact]
    public void IncrementalReturns_PartialStepNeverExceedsRemaining()
    {
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        // 先退 1 件：1.67 ≤ 5.00，不超。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        Assert.Equal(1.67m, CartReturnAmount(cart, orderGuid, lineGuid));

        // 再退 1 件：累计 2 件 3.34 ≤ 5.00，仍不超（还没退完，不强行对齐到 5.00）。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        Assert.Equal(3.34m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.Equal(2m, CartReturnQuantity(cart, orderGuid, lineGuid));
    }

    [Fact]
    public void IncrementalReturns_WithExistingServerReturns_StopsAtRemainingAmount()
    {
        // 服务端已退 1 件（原行 3 件 $5.00，已退 1.67，剩余 2 件 3.33）；再分两次各退 1 件。
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, remainingAmount: 3.33m, remainingQuantity: 2m);
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, remainingAmount: 3.33m, remainingQuantity: 2m);

        Assert.Equal(3.33m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.Equal(2m, CartReturnQuantity(cart, orderGuid, lineGuid));
    }

    [Fact]
    public void IncrementalReturns_AfterRemovingASplitLine_RebuildsToExactTotal()
    {
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        // 退 2 件（3.34），再退 1 件 → 整行退完重算成 2×1.67 + 1×1.66 = 5.00。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 2m, 1.67m, 5.00m, 3m);
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        Assert.Equal(5.00m, CartReturnAmount(cart, orderGuid, lineGuid));

        // 移除拆出来的余数行（1×1.66），购物车只剩 2×1.67 = 3.34。
        var remainder = cart.Lines.Single(line => line.IsReturnLine && line.Quantity == 1m && line.UnitPrice == 1.66m);
        Assert.True(cart.RemoveLine(remainder));
        Assert.Equal(3.34m, CartReturnAmount(cart, orderGuid, lineGuid));

        // 再退 1 件：按当前购物车（2 件 3.34）重算累计 3 件，整行退完仍精确回到 5.00。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        Assert.Equal(5.00m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.Equal(3m, CartReturnQuantity(cart, orderGuid, lineGuid));
    }

    [Fact]
    public void IncrementalReturns_AfterManuallyDecreasingLine_NeverOvershootsAndHealsOnReconfirm()
    {
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        // 整行一次退完：2×1.67 + 1×1.66 = 5.00。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 3m, 1.67m, 5.00m, 3m);
        var mainSegment = cart.Lines.Single(line => line.IsReturnLine && line.Quantity == 2m && line.UnitPrice == 1.67m);

        // 收银员用减号把 2×1.67 减成 1×1.67：总额降到 3.33，永远不会超过剩余 5.00。
        Assert.True(cart.DecreaseLine(mainSegment));
        Assert.Equal(3.33m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.True(CartReturnAmount(cart, orderGuid, lineGuid) <= 5.00m);

        // 再确认 1 件，按当前购物车重算累计 3 件，整行退完精确回到 5.00。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        Assert.Equal(5.00m, CartReturnAmount(cart, orderGuid, lineGuid));
        Assert.Equal(3m, CartReturnQuantity(cart, orderGuid, lineGuid));
    }

    [Fact]
    public void IncrementalReturns_SurviveSuspendAndRestore()
    {
        var (service, cart, orderGuid, lineGuid) = CreateReturnCartFixture();

        // 先退 1 件后挂单。
        ConfirmReturn(service, cart, orderGuid, lineGuid, 1m, 1.67m, 5.00m, 3m);
        var snapshot = cart.CreateSnapshot();

        // 在新的购物车上恢复挂单：退货行（数量/单价/来源键/原单行）应原样还原。
        var restoredCart = new PosCartService();
        restoredCart.RestoreSnapshot(snapshot);
        Assert.Equal(1.67m, CartReturnAmount(restoredCart, orderGuid, lineGuid));

        // 恢复后继续退剩下 2 件，整行退完仍精确等于 5.00。
        var restoredService = CreateServiceBoundToCart(restoredCart);
        ConfirmReturn(restoredService, restoredCart, orderGuid, lineGuid, 2m, 1.67m, 5.00m, 3m);
        Assert.Equal(5.00m, CartReturnAmount(restoredCart, orderGuid, lineGuid));
        Assert.Equal(3m, CartReturnQuantity(restoredCart, orderGuid, lineGuid));
    }

    private static (ReceiptReturnsWorkflowService service, PosCartService cart, Guid orderGuid, Guid lineGuid) CreateReturnCartFixture()
    {
        var cart = new PosCartService();
        return (CreateServiceBoundToCart(cart), cart, Guid.NewGuid(), Guid.NewGuid());
    }

    private static ReceiptReturnsWorkflowService CreateServiceBoundToCart(PosCartService cart)
    {
        var localRepository = new FakeLocalOrderRepository([]);
        return new ReceiptReturnsWorkflowService(
            new FakeReceiptQueryService(localRepository),
            localRepository,
            null,
            new LocalSellableItemIndex(),
            cart);
    }

    // 模拟一次「确认加入购物车」：InCart 数量/金额按当前购物车里该原单行已有的退货实时统计，
    // 口径与 ReceiptReturnsViewModel.CountReturnQuantityInCart / CountReturnAmountInCart 一致。
    private static void ConfirmReturn(
        ReceiptReturnsWorkflowService service,
        PosCartService cart,
        Guid orderGuid,
        Guid lineGuid,
        decimal quantity,
        decimal unitPrice,
        decimal remainingAmount,
        decimal remainingQuantity)
    {
        var inCartQuantity = CartReturnQuantity(cart, orderGuid, lineGuid);
        var inCartAmount = CartReturnAmount(cart, orderGuid, lineGuid);
        service.AddReturnLinesToCart(
        [
            new PendingReturnLine(
                "S001", "SKU-001", "REF-001", "Milk", "690001", "ITEM-001", null,
                quantity, unitPrice, PriceSourceKind.ProductBase, "Base", "receipt:order:line",
                orderGuid, lineGuid, remainingAmount, remainingQuantity, inCartQuantity, inCartAmount),
        ]);
    }

    private static decimal CartReturnAmount(PosCartService cart, Guid orderGuid, Guid lineGuid) =>
        cart.Lines
            .Where(line => line.IsReturnLine && line.OriginalOrderGuid == orderGuid && line.OriginalOrderLineGuid == lineGuid)
            .Sum(line => Math.Abs(line.ActualAmount));

    private static decimal CartReturnQuantity(PosCartService cart, Guid orderGuid, Guid lineGuid) =>
        cart.Lines
            .Where(line => line.IsReturnLine && line.OriginalOrderGuid == orderGuid && line.OriginalOrderLineGuid == lineGuid)
            .Sum(line => line.Quantity);

    private static PendingReturnLine CreatePendingReturn(
        decimal quantity,
        decimal unitPrice,
        decimal? remainingAmount,
        decimal? remainingQuantity)
    {
        return new PendingReturnLine(
            "S001",
            "SKU-001",
            "REF-001",
            "Milk",
            "690001",
            "ITEM-001",
            null,
            quantity,
            unitPrice,
            PriceSourceKind.ProductBase,
            "Base",
            "receipt:order:line",
            Guid.NewGuid(),
            Guid.NewGuid(),
            remainingAmount,
            remainingQuantity);
    }

    private static decimal SumAmount(IEnumerable<PendingReturnLine> lines) =>
        lines.Sum(line => decimal.Round(line.Quantity * line.UnitPrice, 2, MidpointRounding.AwayFromZero));

    private static ReceiptReturnsWorkflowService CreateService(
        IRemoteOrderHistoryService? remote = null,
        FakeLocalOrderRepository? localRepository = null,
        LocalSellableItemIndex? priceIndex = null,
        ILocalizationService? localization = null,
        IUiPriorityCoordinator? uiPriorityCoordinator = null,
        TimeProvider? timeProvider = null)
    {
        localRepository ??= new FakeLocalOrderRepository([]);
        return new ReceiptReturnsWorkflowService(
            new FakeReceiptQueryService(localRepository),
            localRepository,
            remote,
            priceIndex ?? new LocalSellableItemIndex(),
            new PosCartService(),
            localization,
            uiPriorityCoordinator,
            timeProvider);
    }

    private static PosSessionState CreateOnlineSession()
    {
        return new PosSessionState("HB POS", "S001", "Main Store", "POS-01", "C01", "Alice", true, 0);
    }

    private static PosSessionState CreateOfflineSession()
    {
        return new PosSessionState("HB POS", "S001", "Main Store", "POS-01", "C01", "Alice", false, 0);
    }

    private static LocalizationService CreateLocalization(string cultureName)
    {
        var localization = new LocalizationService();
        localization.SetCulture(cultureName);
        return localization;
    }

    private static OrderHistoryDetailsDto CreateRemoteOrder(Guid orderGuid, Guid lineGuid, decimal quantity, decimal actualAmount)
    {
        return new OrderHistoryDetailsDto(
            orderGuid,
            "S001",
            "POS-01",
            "Alice",
            DateTimeOffset.UtcNow,
            actualAmount,
            0m,
            actualAmount,
            [
                new OrderHistoryLineDto(lineGuid, "SKU-001", "REF-001", "Milk", "690001", "ITEM-001", quantity, 10m, 0m, actualAmount)
            ],
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Cash, actualAmount, null)]);
    }

    private static LocalOrder CreateCardSaleOrder(Guid orderGuid, Guid lineGuid, decimal quantity, string cardReference)
    {
        var amount = quantity * 10m;
        return new LocalOrder(
            orderGuid,
            "S001",
            "POS-01",
            "C01",
            "Alice",
            DateTimeOffset.UtcNow,
            amount,
            0m,
            amount,
            [
                new LocalOrderLine(lineGuid, "SKU-001", "REF-001", "Milk", "690001", "ITEM-001", quantity, 10m, 0m, amount, PriceSourceKind.StoreRetailPrice)
            ],
            [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Card, amount, cardReference)]);
    }

    private static LocalOrder CreateReturnOrder(
        Guid originalOrderGuid,
        Guid originalLineGuid,
        decimal quantity,
        decimal cardRefund,
        string? originalReference)
    {
        var refundReference = originalReference is null
            ? "SQ:refund-1"
            : CardRefundReference.Format("SQ:refund-1", originalReference);
        return new LocalOrder(
            Guid.NewGuid(),
            "S001",
            "POS-01",
            "C01",
            "Alice",
            DateTimeOffset.UtcNow,
            -quantity * 10m,
            0m,
            -quantity * 10m,
            [
                new LocalOrderLine(
                    Guid.NewGuid(),
                    "SKU-001",
                    "REF-001",
                    "Milk",
                    "690001",
                    "ITEM-001",
                    quantity,
                    10m,
                    0m,
                    -quantity * 10m,
                    PriceSourceKind.StoreRetailPrice,
                    OrderLineKind.Return,
                    $"RETURN:{Guid.NewGuid():N}",
                    originalOrderGuid,
                    originalLineGuid)
            ],
            [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Card, -cardRefund, refundReference)]);
    }

    private static LocalOrder CreateLocalOrder(Guid orderGuid)
    {
        return new LocalOrder(
            orderGuid,
            "S001",
            "POS-01",
            "C01",
            "Alice",
            DateTimeOffset.UtcNow,
            10m,
            0m,
            10m,
            [
                new LocalOrderLine(Guid.NewGuid(), "SKU-001", "REF-001", "Milk", "690001", "ITEM-001", 1m, 10m, 0m, 10m, PriceSourceKind.StoreRetailPrice)
            ],
            [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Cash, 10m, null)]);
    }

    private static SellableItemDto CreateItem(
        string productCode = "SKU-001",
        string displayName = "Milk",
        string lookupCode = "690001",
        decimal retailPrice = 10m)
    {
        return new SellableItemDto(
            "S001",
            productCode,
            "REF-001",
            displayName,
            lookupCode,
            lookupCode,
            lookupCode,
            retailPrice,
            PriceSourceKind.StoreRetailPrice,
            PriceSourceKind.StoreRetailPrice.ToString(),
            1m,
            DateTimeOffset.UtcNow);
    }

    private sealed class FakeReceiptQueryService(FakeLocalOrderRepository repository) : IReceiptQueryService
    {
        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(int take = 50, CancellationToken cancellationToken = default)
        {
            return repository.GetRecentOrdersAsync(take, cancellationToken);
        }

        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(
            LocalOrderHistoryQuery query,
            int take = 50,
            CancellationToken cancellationToken = default)
        {
            return repository.GetRecentOrdersAsync(query, take, cancellationToken);
        }

        public Task<ReceiptDetails?> GetReceiptAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            return Task.FromResult<ReceiptDetails?>(null);
        }

        public Task<ReceiptDetails?> GetLatestReceiptAsync(CancellationToken cancellationToken = default)
        {
            return Task.FromResult<ReceiptDetails?>(null);
        }
    }

    private sealed class FakeLocalOrderRepository(IEnumerable<LocalOrder> orders) : ILocalOrderRepository
    {
        private readonly Dictionary<Guid, LocalOrder> _orders = orders.ToDictionary(order => order.OrderGuid);

        public HashSet<Guid> SyncedOrders { get; } = [];

        public Exception? ReturnOrdersException { get; init; }

        public Task<IReadOnlyList<LocalOrder>> GetReturnOrdersForOriginalAsync(
            Guid originalOrderGuid,
            bool unsyncedOnly,
            CancellationToken cancellationToken = default)
        {
            if (ReturnOrdersException is not null)
            {
                return Task.FromException<IReadOnlyList<LocalOrder>>(ReturnOrdersException);
            }

            return Task.FromResult<IReadOnlyList<LocalOrder>>(_orders.Values
                .Where(order => order.Lines.Any(line =>
                    line.Kind == OrderLineKind.Return && line.OriginalOrderGuid == originalOrderGuid))
                .Where(order => !unsyncedOnly || !SyncedOrders.Contains(order.OrderGuid))
                .ToList());
        }

        public Task SavePendingOrderAsync(LocalOrder order, CancellationToken cancellationToken = default)
        {
            _orders[order.OrderGuid] = order;
            return Task.CompletedTask;
        }

        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(int take = 50, CancellationToken cancellationToken = default)
        {
            return GetRecentOrdersAsync(new LocalOrderHistoryQuery(), take, cancellationToken);
        }

        public List<LocalOrderHistoryQuery> Queries { get; } = [];

        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(
            LocalOrderHistoryQuery query,
            int take = 50,
            CancellationToken cancellationToken = default)
        {
            Queries.Add(query);
            return Task.FromResult<IReadOnlyList<LocalOrderSummary>>(_orders.Values
                .OrderByDescending(order => order.SoldAt)
                .Take(take)
                .Select(order => new LocalOrderSummary(order.OrderGuid, order.StoreCode, order.DeviceCode, order.CashierName, order.SoldAt, order.TotalAmount, order.DiscountAmount, order.ActualAmount, "Pending", order.Lines.Count, "Cash"))
                .ToList());
        }

        public Task<LocalOrder?> GetOrderAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            return Task.FromResult(_orders.TryGetValue(orderGuid, out var order) ? order : null);
        }
    }

    private sealed class FakeRemoteOrderHistoryService : IRemoteOrderHistoryService
    {
        public RemoteOrderHistoryResult QueryResult { get; init; } = new([]);

        public OrderReturnContextDto? ReturnContext { get; init; }

        public Exception? ReturnContextException { get; init; }

        public Func<Guid, CancellationToken, Task<OrderReturnContextDto?>>? ReturnContextAsync { get; init; }

        public int QueryCallCount { get; private set; }

        public List<RemoteOrderHistoryQuery> Queries { get; } = [];

        public int ReturnContextCallCount { get; private set; }

        public CancellationToken LastReturnContextCancellationToken { get; private set; }

        public Task<RemoteOrderHistoryResult> QueryAsync(RemoteOrderHistoryQuery query, CancellationToken cancellationToken = default)
        {
            QueryCallCount++;
            Queries.Add(query);
            return Task.FromResult(QueryResult);
        }

        public Task<ReceiptDetails?> GetDetailsAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            return Task.FromResult<ReceiptDetails?>(null);
        }

        public Task<OrderReturnContextDto?> GetReturnContextAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            ReturnContextCallCount++;
            LastReturnContextCancellationToken = cancellationToken;
            if (ReturnContextException is not null)
            {
                return Task.FromException<OrderReturnContextDto?>(ReturnContextException);
            }

            if (ReturnContextAsync is not null)
            {
                return ReturnContextAsync(orderGuid, cancellationToken);
            }

            return Task.FromResult(ReturnContext);
        }

        public Task<OrderReturnRecordCreateResponse> CreateReturnRecordsAsync(OrderReturnRecordCreateRequest request, CancellationToken cancellationToken = default)
        {
            return Task.FromResult(new OrderReturnRecordCreateResponse(request.ReturnOrderGuid, []));
        }
    }

    private sealed class FixedLocalTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;

        public override DateTimeOffset GetUtcNow() => utcNow;
    }

    private sealed class ThrowingRemoteOrderHistoryService : IRemoteOrderHistoryService
    {
        public Task<RemoteOrderHistoryResult> QueryAsync(RemoteOrderHistoryQuery query, CancellationToken cancellationToken = default)
        {
            throw new InvalidOperationException("Remote unavailable.");
        }

        public Task<ReceiptDetails?> GetDetailsAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            throw new InvalidOperationException("Remote unavailable.");
        }

        public Task<OrderReturnContextDto?> GetReturnContextAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            throw new InvalidOperationException("Remote unavailable.");
        }

        public Task<OrderReturnRecordCreateResponse> CreateReturnRecordsAsync(OrderReturnRecordCreateRequest request, CancellationToken cancellationToken = default)
        {
            throw new InvalidOperationException("Remote unavailable.");
        }
    }
}
