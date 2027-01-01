using System.Globalization;
using BlazorApp.Shared.Helper;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Tests;

[Collection(CultureSensitiveTestCollection.Name)]
public sealed class ReceiptQueryServiceTests
{
    [Fact]
    public async Task Receipt_query_service_maps_receipt_preview_from_order()
    {
        using var culture = new CultureScope(CultureInfo.GetCultureInfo("en-US"));
        var order = CreateOrder(
            Guid.NewGuid(),
            soldAt: new DateTimeOffset(2026, 5, 24, 9, 30, 0, TimeSpan.Zero),
            actualAmount: 8.4m);
        var service = new ReceiptQueryService(new StubOrderRepository([order]));

        var receipt = await service.GetReceiptAsync(order.OrderGuid);

        Assert.NotNull(receipt);
        Assert.Equal(order.OrderGuid, receipt.OrderGuid);
        Assert.Equal(order.StoreCode, receipt.StoreCode);
        Assert.Equal(order.DeviceCode, receipt.DeviceCode);
        Assert.Equal(order.CashierName, receipt.CashierName);
        Assert.Equal(order.TotalAmount, receipt.TotalAmount);
        Assert.Equal(order.DiscountAmount, receipt.DiscountAmount);
        Assert.Equal(order.ActualAmount, receipt.ActualAmount);
        Assert.Equal(order.TenderedAmount, receipt.TenderedAmount);
        Assert.Equal(order.ChangeAmount, receipt.ChangeAmount);
        Assert.Equal("#" + ReceiptOrderShortCode.Create(order.OrderGuid), receipt.TransactionIdDisplay);
        Assert.Equal(order.SoldAt.ToLocalTime().ToString("MMM dd, yyyy HH:mm"), receipt.SoldAtDisplay);
        Assert.Equal(2, receipt.Lines.Count);
        Assert.Equal("SKU-401", receipt.Lines[0].ProductCode);
        Assert.Equal("ITEM-401", receipt.Lines[0].ItemNumber);
        Assert.Equal("SKU-402", receipt.Lines[1].ProductCode);
        Assert.Equal("ITEM-402", receipt.Lines[1].ItemNumber);
        Assert.Equal(PaymentMethodKind.Cash, Assert.Single(receipt.Payments).Method);
    }

    [Fact]
    public async Task Local_receipt_marks_set_lines_from_the_set_code_list()
    {
        var productSetCodes = new ProductSetCodeDirectory();
        productSetCodes.Replace(new CatalogSetCodesResponse("S001", "v1", Changed: true,
        [
            new CatalogSetCodeDto("930401", "SKU-401", SetCodeId: "set-1", SetItemNumber: "NOODLE-A"),
            new CatalogSetCodeDto("930402", "SKU-402", SetChildCount: 3),
            // 主条码同时是蓝色的条码，靠引用号分开；930403 是几个子项共用的码，清单里分不出来。
            new CatalogSetCodeDto("930402", "SKU-402", ReferenceCode: "BLUE", SetCodeId: "set-2", SetItemNumber: "JUICE-BLUE"),
            new CatalogSetCodeDto("930403", "SKU-403")
        ]));
        var order = CreateOrder(Guid.NewGuid(), DateTimeOffset.UtcNow, actualAmount: 8.4m);
        order = order with
        {
            Lines =
            [
                .. order.Lines,
                new LocalOrderLine(Guid.NewGuid(), "SKU-402", "BLUE", "Receipt Juice", "930402", "ITEM-402", 1m, 1m, 0m, 1m, PriceSourceKind.StoreRetailPrice),
                new LocalOrderLine(Guid.NewGuid(), "SKU-403", null, "Receipt Tea", "930403", "ITEM-403", 1m, 1m, 0m, 1m, PriceSourceKind.StoreRetailPrice)
            ]
        };

        var receipt = await new ReceiptQueryService(new StubOrderRepository([order]), productSetCodes, CatalogWith(order.Lines))
            .GetReceiptAsync(order.OrderGuid);

        Assert.NotNull(receipt);
        Assert.Equal(
            [
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "NOODLE-A"),
                new SetSaleMark(SetSaleKind.WholeSet, ChildCount: 3),
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "JUICE-BLUE"),
                null
            ],
            receipt.Lines.Select(line => line.SetSale));
        // 只给交易历史显示，打出来的小票一个字都不变。
        var unmarked = ReceiptQueryService.CreateReceipt(order);
        Assert.All(unmarked.Lines, line => Assert.Null(line.SetSale));
        Assert.Equal(
            new ReceiptTextFormatter().Build(unmarked, ReceiptPrinterSettings.Default, unmarked.SoldAt).PlainText,
            new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt).PlainText);
    }

    [Fact]
    public async Task Local_receipt_marks_a_changed_price_line_only_when_its_code_belongs_to_one_set_item()
    {
        // 本机订单没存收银员改没改过价，靠单价和目录现价比。930500 是整套的主条码，也是红色的条码，另一个商品碰巧也用它。
        var productSetCodes = new ProductSetCodeDirectory();
        productSetCodes.Replace(new CatalogSetCodesResponse("S001", "v1", Changed: true,
        [
            new CatalogSetCodeDto("930500", "SKU-500", SetChildCount: 3),
            new CatalogSetCodeDto("930500", "SKU-500", ReferenceCode: "RED", SetCodeId: "set-red", SetItemNumber: "S-RED"),
            new CatalogSetCodeDto("930501", "SKU-500", SetCodeId: "set-blue", SetItemNumber: "S-BLUE")
        ]));
        var whole = new LocalOrderLine(Guid.NewGuid(), "SKU-500", null, "Gift Set", "930500", "SET-500", 1m, 10m, 0m, 10m, PriceSourceKind.StoreRetailPrice);
        var red = whole with { ReferenceCode = "RED", UnitPrice = 4m };
        var blue = red with { LookupCode = "930501", ReferenceCode = "BLUE" };
        var otherProduct = whole with { ProductCode = "SKU-900", UnitPrice = 4m };
        var order = CreateOrder(Guid.NewGuid(), DateTimeOffset.UtcNow, actualAmount: 8.4m) with
        {
            Lines =
            [
                whole,
                // 扫主条码、改成单件的价：不是整套，也说不准是哪个子项。
                whole with { UnitPrice = 4m },
                red,
                // 扫出来是红色、改成整套价：卖的是整套，不能还说是红色。
                red with { UnitPrice = 10m },
                blue with { UnitPrice = 3m }
            ]
        };

        var receipt = await new ReceiptQueryService(
            new StubOrderRepository([order]), productSetCodes, CatalogWith([whole, red, blue, otherProduct])).GetReceiptAsync(order.OrderGuid);

        Assert.NotNull(receipt);
        Assert.Equal(
            [
                new SetSaleMark(SetSaleKind.WholeSet, ChildCount: 3),
                null,
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "S-RED"),
                null,
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "S-BLUE")
            ],
            receipt.Lines.Select(line => line.SetSale));
    }

    [Fact]
    public async Task Remote_order_history_marks_set_lines_the_server_has_identified()
    {
        var orderGuid = Guid.NewGuid();
        var line = new OrderHistoryLineDto(Guid.NewGuid(), "SKU-SET", null, "Gift Set", "930500", "SET-500", 1m, 4m, 0m, 4m);
        var details = CreateRemoteDetails(
            orderGuid,
            20m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Cash, 20m, null)],
            [
                line with { SetSaleKind = ProductSetSaleKinds.Child, SetCodeId = "set-1", SetItemNumber = "S-RED" },
                line with { SetSaleKind = ProductSetSaleKinds.WholeSet, SetChildCount = 3 },
                line with { SetSaleKind = ProductSetSaleKinds.Unresolved },
                // 不是套装，或者旧服务端没有这几个字段。
                line,
                // 以后服务端加了这版不认识的种类：不显示，别乱猜。
                line with { SetSaleKind = 99 }
            ]);

        var receipt = await new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details)).GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Equal(
            [
                new SetSaleMark(SetSaleKind.Child, ItemNumber: "S-RED"),
                new SetSaleMark(SetSaleKind.WholeSet, ChildCount: 3),
                new SetSaleMark(SetSaleKind.Unresolved),
                null,
                null
            ],
            receipt.Lines.Select(item => item.SetSale));
    }

    [Fact]
    public async Task Remote_order_history_carries_cash_tendered_and_change_into_receipt()
    {
        // 别的收银机收的现金单：服务端存有实收 / 找零时带进小票，重打才印得出找零。
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            2.50m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Cash, 2.50m, null)]) with
        {
            CashTenderedAmount = 5.00m,
            CashChangeAmount = 2.50m
        };
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Equal(5.00m, receipt.TenderedAmount);
        Assert.Equal(2.50m, receipt.ChangeAmount);
        Assert.True(ReceiptTextFormatter.ShouldPrintCashChange(receipt));
    }

    [Fact]
    public async Task Remote_order_history_without_stored_cash_settlement_prints_no_change()
    {
        // 旧订单或旧服务端：没有实收 / 找零，小票按原样不印找零。
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            2.50m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Cash, 2.50m, null)]);
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Null(receipt.TenderedAmount);
        Assert.Null(receipt.ChangeAmount);
        Assert.False(ReceiptTextFormatter.ShouldPrintCashChange(receipt));
    }

    [Fact]
    public async Task Remote_order_history_preserves_product_identity_for_order_details()
    {
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            12m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Card, 12m, "MASKED-REF")],
            [
                new OrderHistoryLineDto(
                    Guid.NewGuid(),
                    "SKU-REMOTE",
                    null,
                    "Remote Tea",
                    "9300001234567",
                    "ITEM-REMOTE",
                    1m,
                    12m,
                    0m,
                    12m)
            ]);
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        var line = Assert.Single(receipt.Lines);
        Assert.Equal("SKU-REMOTE", line.ProductCode);
        Assert.Equal("ITEM-REMOTE", line.ItemNumber);
        Assert.Equal("9300001234567", line.LookupCode);
        Assert.Null(line.ProductImage);
    }

    [Fact]
    public void Receipt_query_service_maps_pure_voucher_refund_to_ordinary_refund_receipt_with_separate_voucher_face()
    {
        var order = CreateOrder(Guid.NewGuid(), DateTimeOffset.UtcNow, actualAmount: 8m) with
        {
            TotalAmount = -8m,
            DiscountAmount = 0m,
            ActualAmount = -8m,
            Payments = [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Voucher, -8m, " VOUCHER_REFUND:RF-LOCAL ")]
        };

        var receipt = ReceiptQueryService.CreateReceipt(order);

        // 普通小票不再带券面：打出来是带商品明细的退款小票。
        Assert.Null(receipt.RefundVoucher);
        var document = new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt);
        Assert.Contains("TAX INVOICE", document.PlainText, StringComparison.Ordinal);
        Assert.Contains("*** Refund ***", document.PlainText, StringComparison.Ordinal);
        Assert.DoesNotContain("REFUND VOUCHER", document.PlainText, StringComparison.Ordinal);
        Assert.All(receipt.Lines, line => Assert.Contains(line.DisplayName, document.PlainText, StringComparison.Ordinal));

        // 券面另由 ReceiptRefundVoucherDocuments 生成。
        var voucherDocument = Assert.Single(ReceiptRefundVoucherDocuments.Create(receipt));
        Assert.Equal(new RefundVoucherReceipt("RF-LOCAL", 8m), voucherDocument.RefundVoucher);
    }

    [Fact]
    public async Task Remote_order_history_maps_pure_voucher_refund_to_ordinary_refund_receipt()
    {
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            -8m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Voucher, -8m, " VOUCHER_REFUND:RF-REMOTE ")]);
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Null(receipt.RefundVoucher);
        var document = new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt);
        Assert.Contains("TAX INVOICE", document.PlainText, StringComparison.Ordinal);
        Assert.DoesNotContain("REFUND VOUCHER", document.PlainText, StringComparison.Ordinal);

        var voucherDocument = Assert.Single(ReceiptRefundVoucherDocuments.Create(receipt));
        Assert.Equal(new RefundVoucherReceipt("RF-REMOTE", 8m), voucherDocument.RefundVoucher);
    }

    [Fact]
    public void Receipt_formatter_prints_refund_status_instead_of_paid_for_negative_net_order()
    {
        var order = CreateOrder(Guid.NewGuid(), DateTimeOffset.UtcNow, actualAmount: 8m) with
        {
            TotalAmount = -8m,
            DiscountAmount = 0m,
            ActualAmount = -8m,
            Payments = [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Cash, -8m, null)]
        };

        var receipt = ReceiptQueryService.CreateReceipt(order);
        var document = new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt);

        Assert.Contains("*** Refund ***", document.PlainText, StringComparison.Ordinal);
        Assert.DoesNotContain("Paid", document.PlainText, StringComparison.Ordinal);
    }

    [Fact]
    public void Receipt_formatter_keeps_paid_status_for_ordinary_sale()
    {
        var order = CreateOrder(Guid.NewGuid(), DateTimeOffset.UtcNow, actualAmount: 8m);

        var receipt = ReceiptQueryService.CreateReceipt(order);
        var document = new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt);

        Assert.Contains("*** Paid ***", document.PlainText, StringComparison.Ordinal);
        Assert.DoesNotContain("Refund", document.PlainText, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Remote_order_history_does_not_mark_ordinary_receipt_as_refund_voucher()
    {
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            8m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Cash, 8m, null)]);
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Null(receipt.RefundVoucher);

        var document = new ReceiptTextFormatter().Build(receipt, ReceiptPrinterSettings.Default, receipt.SoldAt);
        Assert.Contains("TAX INVOICE", document.PlainText, StringComparison.Ordinal);
        Assert.DoesNotContain("REFUND VOUCHER", document.PlainText, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("VOUCHER_REFUND_PENDING")]
    [InlineData("VOUCHER:SALE-001")]
    [InlineData(null)]
    public async Task Remote_order_history_does_not_mark_non_refund_voucher_reference_as_refund_voucher(
        string? reference)
    {
        var orderGuid = Guid.NewGuid();
        var details = CreateRemoteDetails(
            orderGuid,
            -8m,
            [new OrderHistoryPaymentDto(Guid.NewGuid(), PaymentMethodKind.Voucher, -8m, reference)]);
        var service = new RemoteOrderHistoryService(new StubOrderHistoryApiClient(details));

        var receipt = await service.GetDetailsAsync(orderGuid);

        Assert.NotNull(receipt);
        Assert.Null(receipt.RefundVoucher);
    }

    [Fact]
    public async Task Receipt_query_service_returns_latest_receipt()
    {
        var olderOrder = CreateOrder(
            Guid.NewGuid(),
            soldAt: new DateTimeOffset(2026, 5, 24, 8, 0, 0, TimeSpan.Zero),
            actualAmount: 5m);
        var latestOrder = CreateOrder(
            Guid.NewGuid(),
            soldAt: new DateTimeOffset(2026, 5, 24, 10, 0, 0, TimeSpan.Zero),
            actualAmount: 9m);
        var service = new ReceiptQueryService(new StubOrderRepository([olderOrder, latestOrder]));

        var receipt = await service.GetLatestReceiptAsync();

        Assert.NotNull(receipt);
        Assert.Equal(latestOrder.OrderGuid, receipt.OrderGuid);
        Assert.Equal(latestOrder.ActualAmount, receipt.ActualAmount);
    }

    /// <summary>目录里这几个码的现价就是这些行上的单价。</summary>
    private static LocalSellableItemIndex CatalogWith(IEnumerable<LocalOrderLine> lines)
    {
        var catalogIndex = new LocalSellableItemIndex();
        catalogIndex.ReplaceAll(lines.Select(line => new SellableItemDto(
            "S001", line.ProductCode, line.ReferenceCode, line.DisplayName, line.LookupCode, line.ItemNumber, line.LookupCode,
            line.UnitPrice, line.PriceSource, line.PriceSource.ToString(), 1m, UpdatedAt: null)));
        return catalogIndex;
    }

    private static LocalOrder CreateOrder(Guid orderGuid, DateTimeOffset soldAt, decimal actualAmount)
    {
        var totalAmount = actualAmount + 0.2m;
        var discountAmount = totalAmount - actualAmount;
        var firstLineActual = decimal.Round(actualAmount - 4m, 2, MidpointRounding.AwayFromZero);
        var secondLineActual = decimal.Round(actualAmount - firstLineActual, 2, MidpointRounding.AwayFromZero);

        return new LocalOrder(
            orderGuid,
            "S001",
            "POS-01",
            "C001",
            "Alice",
            soldAt,
            totalAmount,
            discountAmount,
            actualAmount,
            [
                new LocalOrderLine(Guid.NewGuid(), "SKU-401", null, "Receipt Noodles", "930401", "ITEM-401", 1m, firstLineActual, 0m, firstLineActual, PriceSourceKind.StoreRetailPrice),
                new LocalOrderLine(Guid.NewGuid(), "SKU-402", null, "Receipt Juice", "930402", "ITEM-402", 1m, 4.2m, discountAmount, secondLineActual, PriceSourceKind.ProductBase)
            ],
            [new LocalPayment(Guid.NewGuid(), PaymentMethodKind.Cash, actualAmount, null)],
            actualAmount + 1m,
            1m);
    }

    private static OrderHistoryDetailsDto CreateRemoteDetails(
        Guid orderGuid,
        decimal actualAmount,
        IReadOnlyList<OrderHistoryPaymentDto> payments,
        IReadOnlyList<OrderHistoryLineDto>? lines = null)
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
            lines ?? [],
            payments);
    }

    private sealed class StubOrderRepository(IEnumerable<LocalOrder> orders) : ILocalOrderRepository
    {
        private readonly Dictionary<Guid, LocalOrder> _orders = orders.ToDictionary(order => order.OrderGuid);
        private readonly IReadOnlyList<LocalOrderSummary> _summaries = orders
            .OrderByDescending(order => order.SoldAt)
            .Select(order => new LocalOrderSummary(
                order.OrderGuid,
                order.StoreCode,
                order.DeviceCode,
                order.CashierName,
                order.SoldAt,
                order.TotalAmount,
                order.DiscountAmount,
                order.ActualAmount,
                "Pending",
                order.Lines.Count,
                "Cash"))
            .ToList();

        public Task SavePendingOrderAsync(LocalOrder order, CancellationToken cancellationToken = default)
        {
            _orders[order.OrderGuid] = order;
            return Task.CompletedTask;
        }

        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(int take = 50, CancellationToken cancellationToken = default)
        {
            return Task.FromResult<IReadOnlyList<LocalOrderSummary>>(_summaries.Take(take).ToList());
        }

        public Task<IReadOnlyList<LocalOrderSummary>> GetRecentOrdersAsync(
            LocalOrderHistoryQuery query,
            int take = 50,
            CancellationToken cancellationToken = default)
        {
            return GetRecentOrdersAsync(take, cancellationToken);
        }

        public Task<LocalOrder?> GetOrderAsync(Guid orderGuid, CancellationToken cancellationToken = default)
        {
            return Task.FromResult(_orders.TryGetValue(orderGuid, out var order) ? order : null);
        }
    }

    private sealed class StubOrderHistoryApiClient(OrderHistoryDetailsDto? details) : IOrderHistoryApiClient
    {
        public Task<OrderHistoryQueryResponse> QueryAsync(
            OrderHistoryQueryRequest request,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<OrderHistoryDetailsDto?> GetDetailsAsync(
            Guid orderGuid,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(details);

        public Task<OrderReturnContextDto?> GetReturnContextAsync(
            Guid orderGuid,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<OrderReturnRecordCreateResponse> CreateReturnRecordsAsync(
            OrderReturnRecordCreateRequest request,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class CultureScope : IDisposable
    {
        private readonly CultureInfo _originalCulture = CultureInfo.CurrentCulture;
        private readonly CultureInfo _originalUiCulture = CultureInfo.CurrentUICulture;
        private readonly CultureInfo? _originalDefaultCulture = CultureInfo.DefaultThreadCurrentCulture;
        private readonly CultureInfo? _originalDefaultUiCulture = CultureInfo.DefaultThreadCurrentUICulture;

        public CultureScope(CultureInfo culture)
        {
            CultureInfo.CurrentCulture = culture;
            CultureInfo.CurrentUICulture = culture;
            CultureInfo.DefaultThreadCurrentCulture = culture;
            CultureInfo.DefaultThreadCurrentUICulture = culture;
        }

        public void Dispose()
        {
            CultureInfo.CurrentCulture = _originalCulture;
            CultureInfo.CurrentUICulture = _originalUiCulture;
            CultureInfo.DefaultThreadCurrentCulture = _originalDefaultCulture;
            CultureInfo.DefaultThreadCurrentUICulture = _originalDefaultUiCulture;
        }
    }
}
