using System.IO;
using System.Net.Http;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;
using Microsoft.Extensions.Time.Testing;
using static Hbpos.Client.Tests.BalloonBookingTestData;

namespace Hbpos.Client.Tests;

/// <summary>哪些订单可以登记充气：用真实的订单仓储存进去，再按这里的条件查出来。</summary>
public sealed class BalloonBookingOrderServiceTests : IAsyncLifetime
{
    // 布里斯班 2027-01-02 10:00。
    private static readonly DateTimeOffset Now = At("2027-01-02T00:00:00Z");

    private readonly string _path = Path.Combine(Path.GetTempPath(), $"hbpos-balloon-orders-{Guid.NewGuid():N}.db");
    private readonly FakeRemoteOrders _remote = new();
    private readonly FakeBalloonBookingService _bookings = new(new FakeTimeProvider(Now));
    private readonly DeviceAuthorizationState _authorization = new();
    private LocalSqliteStore _store = null!;
    private LocalOrderRepository _repository = null!;
    private BalloonBookingOrderService _service = null!;

    public async Task InitializeAsync()
    {
        _authorization.Set(new DeviceAuthorizationContext("POS_1", "1042", "HW", "AUTH"));
        _store = new LocalSqliteStore(_path);
        await new LocalSchemaService(_store).InitializeAsync();
        _repository = new LocalOrderRepository(_store);
        _service = new BalloonBookingOrderService(_store, _remote, _bookings, _authorization);
    }

    public Task DisposeAsync() => SqliteTestDatabaseCleanup.DeleteDatabaseFilesAsync(_path);

    [Fact]
    public async Task Paid_sale_is_loaded_with_its_lines_and_receipt_number()
    {
        var order = await SaveAsync(CreateOrder());

        var loaded = await _service.LoadOrderAsync(order.OrderGuid);

        Assert.NotNull(loaded);
        Assert.Equal(ReceiptOrderShortCode.Create(order.OrderGuid), loaded.OrderNo);
        Assert.Equal((order.SoldAt, 44.97m), (loaded.SoldAt, loaded.Total));
        Assert.Equal(
            [new BalloonBookingItemKey("P-BALLOON", "L301", 2m, 39.98m), new BalloonBookingItemKey("P-PLATES", null, 1m, 4.99m)],
            loaded.Items.Select(item => new BalloonBookingItemKey(item.ProductCode, item.ItemNumber, item.Quantity, item.LineTotal)));
        Assert.Null(await _service.LoadOrderAsync(Guid.NewGuid()));
    }

    [Fact]
    public async Task Returns_and_instalment_sales_cannot_be_booked()
    {
        var refund = await SaveAsync(CreateOrder(lines: [Line("P-BALLOON", 1m, -19.99m, OrderLineKind.Return)], total: -19.99m));
        // 换货：退的比买的多，等于没付钱。
        var exchange = await SaveAsync(CreateOrder(
            lines: [Line("P-BALLOON", 1m, 19.99m), Line("P-PLATES", 6m, -29.94m, OrderLineKind.Return)],
            total: -9.95m));
        var instalment = await SaveAsync(CreateOrder());
        await MarkAsInstalmentAsync(instalment.OrderGuid);

        foreach (var order in new[] { refund, exchange, instalment })
        {
            Assert.Null(await _service.LoadOrderAsync(order.OrderGuid));
        }

        Assert.Empty(await _service.ListTodayOrdersAsync());
    }

    [Fact]
    public async Task Exchange_that_was_paid_for_only_offers_the_items_bought()
    {
        var exchange = await SaveAsync(CreateOrder(
            lines: [Line("P-BALLOON", 2m, 39.98m), Line("P-PLATES", 1m, -4.99m, OrderLineKind.Return)],
            total: 34.99m));

        var loaded = await _service.LoadOrderAsync(exchange.OrderGuid);

        Assert.Equal("P-BALLOON", Assert.Single(loaded!.Items).ProductCode);
    }

    [Fact]
    public async Task Today_follows_the_store_calendar_and_only_lists_this_tills_balloon_sales()
    {
        // 布里斯班的今天从 UTC 前一天 14:00 开始；存的时间带 +10:00 偏移，要按时刻比较而不是按文字。
        var early = await SaveAsync(CreateOrder(At("2027-01-02T00:05:00+10:00")));
        var late = await SaveAsync(CreateOrder(At("2027-01-02T09:30:00+10:00")));
        await SaveAsync(CreateOrder(At("2027-01-01T23:55:00+10:00")));
        await SaveAsync(CreateOrder(deviceCode: "POS_2"));
        await SaveAsync(CreateOrder(lines: [Line("P-PLATES", 1m, 4.99m)], total: 4.99m));

        var orders = await _service.ListTodayOrdersAsync();

        Assert.Equal([late.OrderGuid, early.OrderGuid], orders.Select(order => order.OrderGuid));
    }

    [Fact]
    public async Task Receipt_barcode_finds_a_sale_on_this_till_without_asking_the_server()
    {
        var order = await SaveAsync(CreateOrder(At("2026-12-20T02:00:00Z"), deviceCode: "POS_2"));

        var lookup = await _service.FindByReceiptCodeAsync(ReceiptOrderShortCode.Create(order.OrderGuid));

        Assert.Equal(BalloonBookingOrderLookupStatus.Found, lookup.Status);
        Assert.Equal(order.OrderGuid, lookup.Order!.OrderGuid);
        Assert.Empty(_remote.Queries);
    }

    [Fact]
    public async Task Receipt_from_another_till_is_looked_up_in_the_whole_store()
    {
        var wanted = Guid.NewGuid();
        var code = ReceiptOrderShortCode.Create(wanted);
        // 服务端按「包含」找，可能带回号码相近的别的单。
        _remote.Orders.Add(Remote(Guid.NewGuid(), 10m));
        _remote.Orders.Add(Remote(wanted, 44.97m));

        var lookup = await _service.FindByReceiptCodeAsync(code);

        Assert.Equal(BalloonBookingOrderLookupStatus.Found, lookup.Status);
        Assert.Equal((wanted, code, 44.97m), (lookup.Order!.OrderGuid, lookup.Order.OrderNo, lookup.Order.Total));
        // 退回去的那一行不算。
        Assert.Equal("P-BALLOON", Assert.Single(lookup.Order.Items).ProductCode);
        var query = Assert.Single(_remote.Queries);
        Assert.Equal(("1042", code), (query.StoreCode, query.Keyword));
    }

    [Fact]
    public async Task Lookup_tells_not_found_and_offline_apart()
    {
        Assert.Equal(BalloonBookingOrderLookupStatus.NotFound, (await _service.FindByReceiptCodeAsync("6E0F13AB")).Status);
        // 扫到的是商品条码：不是小票号，连问都不用问。
        _remote.Queries.Clear();
        Assert.Equal(BalloonBookingOrderLookupStatus.NotFound, (await _service.FindByReceiptCodeAsync("9300000001239")).Status);
        Assert.Empty(_remote.Queries);

        var refund = Guid.NewGuid();
        _remote.Orders.Add(Remote(refund, -5m));
        Assert.Equal(
            BalloonBookingOrderLookupStatus.NotFound,
            (await _service.FindByReceiptCodeAsync(ReceiptOrderShortCode.Create(refund))).Status);

        _remote.IsOffline = true;
        Assert.Equal(BalloonBookingOrderLookupStatus.Offline, (await _service.FindByReceiptCodeAsync("6E0F13AB")).Status);
    }

    [Fact]
    public async Task Unregistered_till_finds_nothing()
    {
        await SaveAsync(CreateOrder());
        _authorization.Clear();

        Assert.Empty(await _service.ListTodayOrdersAsync());
        Assert.Equal(BalloonBookingOrderLookupStatus.NotFound, (await _service.FindByReceiptCodeAsync("6E0F13AB")).Status);
    }

    private static LocalOrder CreateOrder(
        DateTimeOffset? soldAt = null,
        string deviceCode = "POS_1",
        IReadOnlyList<LocalOrderLine>? lines = null,
        decimal total = 44.97m) => new(
        Guid.NewGuid(),
        "1042",
        deviceCode,
        "c1",
        "Amy",
        soldAt ?? Now.AddMinutes(-20),
        total,
        0m,
        total,
        lines ?? [Line("P-BALLOON", 2m, 39.98m, itemNumber: "L301"), Line("P-PLATES", 1m, 4.99m)],
        [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Cash, total, null)]);

    private static LocalOrderLine Line(
        string productCode,
        decimal quantity,
        decimal amount,
        OrderLineKind kind = OrderLineKind.Sale,
        string? itemNumber = null) => new(
        Guid.NewGuid(),
        productCode,
        null,
        productCode,
        productCode,
        itemNumber,
        quantity,
        Math.Abs(amount / quantity),
        0m,
        amount,
        PriceSourceKind.StoreRetailPrice,
        kind);

    private static ReceiptDetails Remote(Guid orderGuid, decimal total) => new(
        orderGuid,
        "1042",
        "POS_2",
        "Ben",
        Now.AddHours(-2),
        total,
        0m,
        total,
        [
            new ReceiptPreviewLine("Bouquet", "L301", 2m, 19.99m, 0m, 39.98m) { ProductCode = "P-BALLOON" },
            new ReceiptPreviewLine("Plates", "N120", -1m, 4.99m, 0m, -4.99m) { ProductCode = "P-PLATES" }
        ],
        []);

    private async Task<LocalOrder> SaveAsync(LocalOrder order)
    {
        await _repository.SavePendingOrderAsync(order);
        return order;
    }

    private async Task MarkAsInstalmentAsync(Guid orderGuid)
    {
        await using var connection = await _store.OpenConnectionAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            """
            INSERT INTO LocalOrderInstallments (
                OrderGuid, InstallmentGuid, InstallmentNumber, StoreCode, DeviceCode, CashierId, CashierName,
                CustomerName, CustomerPhone, CreatedAt, UpdatedAt, TotalAmount, MinimumDownPayment,
                DownPaymentAmount, PaidAmount, BalanceAmount, Status, LinesJson, PaymentsJson)
            VALUES ($OrderGuid, $OrderGuid, 'I1', '1042', 'POS_1', 'c1', 'Amy', 'N', 'P', '', '', '1', '1', '1', '1', '0', 0, '[]', '[]');
            """;
        command.Parameters.AddWithValue("$OrderGuid", orderGuid.ToString());
        await command.ExecuteNonQueryAsync();
    }

    private sealed record BalloonBookingItemKey(string ProductCode, string? ItemNumber, decimal Quantity, decimal? LineTotal);

    private sealed class FakeRemoteOrders : IRemoteOrderHistoryService
    {
        public List<ReceiptDetails> Orders { get; } = [];

        public List<RemoteOrderHistoryQuery> Queries { get; } = [];

        public bool IsOffline { get; set; }

        public Task<RemoteOrderHistoryResult> QueryAsync(RemoteOrderHistoryQuery query, CancellationToken cancellationToken = default)
        {
            Queries.Add(query);
            return IsOffline
                ? Task.FromException<RemoteOrderHistoryResult>(new HttpRequestException("offline"))
                : Task.FromResult(new RemoteOrderHistoryResult(Orders
                    .Select(order => new RemoteOrderHistorySummary(
                        order.OrderGuid,
                        order.StoreCode,
                        order.DeviceCode,
                        order.CashierName,
                        order.SoldAt,
                        order.TotalAmount,
                        order.DiscountAmount,
                        order.ActualAmount,
                        order.Lines.Count,
                        string.Empty,
                        string.Empty))
                    .ToList()));
        }

        public Task<ReceiptDetails?> GetDetailsAsync(Guid orderGuid, CancellationToken cancellationToken = default) =>
            Task.FromResult(Orders.FirstOrDefault(order => order.OrderGuid == orderGuid));

        public Task<OrderReturnContextDto?> GetReturnContextAsync(Guid orderGuid, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<OrderReturnRecordCreateResponse> CreateReturnRecordsAsync(
            OrderReturnRecordCreateRequest request,
            CancellationToken cancellationToken = default) => throw new NotSupportedException();
    }
}
