using System.Globalization;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Tests;

/// <summary>
/// 整单折扣跳过清仓行：清仓行（扫清仓码加入、价格来源是门店清仓价的销售行）不进整单折扣的基数、
/// 上限和分摊，保持自己的折扣状态；单行手工折扣照旧可用。
/// 购物车里除清仓行外没有可打折的商品时，整单折扣被拒绝并给出明确提示，且在弹授权之前就拦下。
/// </summary>
public sealed class OrderDiscountClearanceLinesTests
{
    private const string StoreCode = "S001";
    private const string ClearanceExcludedKey = "pos.status.orderDiscountClearanceExcluded";
    private const string OrderDiscountNoSaleLinesKey = "pos.status.orderDiscountNoSaleLines";

    // ===================================================================================
    // 一、购物车层：基数、上限、分摊都不含清仓行
    // ===================================================================================

    [Fact]
    public void Order_discount_percent_skips_clearance_line_and_uses_other_lines_as_base()
    {
        // 普通 A(10) + 清仓 C(5) + 普通 B(30)：10% 的基数是 40，不是 45。
        var cart = new PosCartService();
        var a = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        var b = cart.AddItem(Item("B", 30m));

        Assert.Equal(40m, cart.OrderDiscountableAmount);
        Assert.True(cart.SetOrderDiscountPercent(10m));

        Assert.Equal(1m, a.DiscountAmount);
        Assert.Equal(3m, b.DiscountAmount);
        AssertNoDiscount(clearance);
        Assert.Equal(4m, cart.DiscountAmount);
        Assert.Equal(41m, cart.ActualAmount);
    }

    [Fact]
    public void Order_discount_amount_cap_and_allocation_exclude_clearance_line()
    {
        var cart = new PosCartService();
        var a = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        var b = cart.AddItem(Item("B", 30m));

        // 上限是非清仓商品的毛额合计 40，不是整车 45。
        Assert.False(cart.SetOrderDiscountAmount(40.01m));
        Assert.Equal(0m, cart.DiscountAmount);

        // 8 元只在 A、B 之间按 10:30 分摊；若清仓行进了分母（合计 45），A 只会分到 1.78。
        Assert.True(cart.SetOrderDiscountAmount(8m));
        Assert.Equal(2m, a.DiscountAmount);
        Assert.Equal(6m, b.DiscountAmount);
        AssertNoDiscount(clearance);

        Assert.True(cart.SetOrderDiscountAmount(40m));
        Assert.Equal(10m, a.DiscountAmount);
        Assert.Equal(30m, b.DiscountAmount);
        AssertNoDiscount(clearance);
        Assert.Equal(5m, cart.ActualAmount);
    }

    [Fact]
    public void Order_discount_keeps_the_clearance_lines_own_line_discount_when_applied_and_when_cleared()
    {
        var cart = new PosCartService();
        var normal = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        Assert.True(cart.SetLineDiscountPercent(clearance, 20m));

        Assert.True(cart.SetOrderDiscountPercent(50m));
        Assert.Equal(5m, normal.DiscountAmount);
        Assert.Equal(1m, clearance.DiscountAmount);
        Assert.Equal(20m, clearance.DiscountPercent);

        // 清除整单折扣（0%）只清其他行，清仓行自己的单行折扣保留。
        Assert.True(cart.SetOrderDiscountPercent(0m));
        Assert.Equal(0m, normal.DiscountAmount);
        Assert.Equal(1m, clearance.DiscountAmount);
        Assert.Equal(20m, clearance.DiscountPercent);
    }

    [Fact]
    public void Clearance_line_stays_excluded_after_a_manual_price_change()
    {
        // 手工改价不改价格来源：改价后的清仓行仍不参与整单折扣。
        var cart = new PosCartService();
        var normal = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        Assert.True(cart.SetLineUnitPrice(clearance, 8m));
        Assert.Equal(PriceSourceKind.StoreClearancePrice, clearance.PriceSource);

        Assert.True(cart.SetOrderDiscountPercent(10m));
        Assert.Equal(1m, normal.DiscountAmount);
        AssertNoDiscount(clearance);
    }

    [Fact]
    public void Cart_with_only_clearance_lines_rejects_order_discount_but_allows_line_discount()
    {
        var cart = new PosCartService();
        var first = cart.AddItem(ClearanceItem("C1", 5m));
        var second = cart.AddItem(ClearanceItem("C2", 7m));

        Assert.True(cart.HasClearanceSaleLine);
        Assert.True(cart.HasNoOrderDiscountableSaleLine);
        Assert.Equal(0m, cart.OrderDiscountableAmount);
        Assert.False(cart.SetOrderDiscountPercent(10m));
        Assert.False(cart.SetOrderDiscountAmount(1m));
        AssertNoDiscount(first);
        AssertNoDiscount(second);

        // 单行手工折扣不受影响。
        Assert.True(cart.SetLineDiscountPercent(first, 10m));
        Assert.Equal(0.5m, first.DiscountAmount);
        AssertNoDiscount(second);
    }

    [Fact]
    public void Carts_without_clearance_lines_keep_their_existing_order_discount_behaviour()
    {
        // 特征化：没有清仓行时整单折扣照旧按全部销售行分摊。
        var cart = new PosCartService();
        var a = cart.AddItem(Item("A", 10m));
        var b = cart.AddItem(Item("B", 30m));

        Assert.False(cart.HasClearanceSaleLine);
        Assert.False(cart.HasNoOrderDiscountableSaleLine);
        Assert.Equal(cart.TotalAmount, cart.OrderDiscountableAmount);
        Assert.True(cart.SetOrderDiscountPercent(10m));
        Assert.Equal(1m, a.DiscountAmount);
        Assert.Equal(3m, b.DiscountAmount);
    }

    // ===================================================================================
    // 二、工作流层：提示文案与拦截时机
    // ===================================================================================

    [Fact]
    public void Workflow_rejects_whole_order_discount_with_clearance_notice_when_nothing_else_is_discountable()
    {
        var cart = new PosCartService();
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        var service = new PosTerminalWorkflowService(new LocalSellableItemIndex(), cart);

        // 授权前的门禁、金额、百分比、快速折扣四个入口给同一条提示，购物车不变。
        Assert.Equal(ClearanceExcludedKey, service.GetDiscountRejection(clearance, isWholeOrderOperation: true)?.StatusKey);
        Assert.Equal(ClearanceExcludedKey, service.GetDiscountRejection(null, isWholeOrderOperation: true)?.StatusKey);
        Assert.Equal(
            ClearanceExcludedKey,
            service.ApplySelectedLineDiscountAmount(clearance, "1", isWholeOrderOperation: true).StatusKey);
        Assert.Equal(
            ClearanceExcludedKey,
            service.ApplySelectedLineDiscountPercent(clearance, "10", isWholeOrderOperation: true).StatusKey);
        Assert.Equal(
            ClearanceExcludedKey,
            service.ApplyQuickDiscountPercent(clearance, "10", isWholeOrderOperation: true).StatusKey);
        AssertNoDiscount(clearance);

        // 行模式不受影响：清仓行可以单独打折。
        Assert.Null(service.GetDiscountRejection(clearance, isWholeOrderOperation: false));
        Assert.Equal(
            "pos.status.lineDiscountUpdated",
            service.ApplySelectedLineDiscountPercent(clearance, "10", isWholeOrderOperation: false).StatusKey);
        Assert.Equal(0.5m, clearance.DiscountAmount);
    }

    [Fact]
    public void Workflow_lets_whole_order_discount_through_when_cart_mixes_clearance_and_normal_lines()
    {
        var cart = new PosCartService();
        var normal = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        var service = new PosTerminalWorkflowService(new LocalSellableItemIndex(), cart);

        Assert.Null(service.GetDiscountRejection(clearance, isWholeOrderOperation: true));

        // 金额超过非清仓商品的毛额合计（10）时按「折扣金额过高」拒绝，哪怕没超过整车合计（15）。
        Assert.Equal(
            "pos.status.discountAmountTooHigh",
            service.ApplySelectedLineDiscountAmount(clearance, "12", isWholeOrderOperation: true).StatusKey);
        Assert.Equal(0m, cart.DiscountAmount);

        Assert.Equal(
            "pos.status.orderDiscountUpdated",
            service.ApplySelectedLineDiscountPercent(clearance, "10", isWholeOrderOperation: true).StatusKey);
        Assert.Equal(1m, normal.DiscountAmount);
        AssertNoDiscount(clearance);
    }

    [Fact]
    public void Workflow_notice_depends_on_whether_a_clearance_line_is_the_reason()
    {
        // 退货行 + 清仓行：没有其他可打折的商品，原因里有清仓行，给清仓提示。
        var withClearance = new PosCartService();
        withClearance.AddItem(ClearanceItem("C", 5m));
        withClearance.AddReturnLine(ReturnRequest("RET-1"));
        var clearanceService = new PosTerminalWorkflowService(new LocalSellableItemIndex(), withClearance);
        Assert.Equal(
            ClearanceExcludedKey,
            clearanceService.GetDiscountRejection(null, isWholeOrderOperation: true)?.StatusKey);

        // 只有退货行：沿用原来的「没有可打折的销售商品」。
        var returnOnly = new PosCartService();
        returnOnly.AddReturnLine(ReturnRequest("RET-2"));
        var returnService = new PosTerminalWorkflowService(new LocalSellableItemIndex(), returnOnly);
        Assert.Equal(
            OrderDiscountNoSaleLinesKey,
            returnService.GetDiscountRejection(null, isWholeOrderOperation: true)?.StatusKey);
    }

    [Fact]
    public void Resource_text_for_clearance_notice_exists_in_both_languages()
    {
        Assert.Equal(
            "Clearance items are not included in order discounts. There is nothing else in the cart to discount.",
            LocalizationService.Translate(ClearanceExcludedKey, CultureInfo.GetCultureInfo("en-US")));
        Assert.Equal(
            "清仓商品不参与整单折扣，购物车里没有其他可打折的商品。",
            LocalizationService.Translate(ClearanceExcludedKey, CultureInfo.GetCultureInfo("zh-CN")));
    }

    // ===================================================================================
    // 三、购物车「清仓」标记：和整单折扣用同一个判定
    // ===================================================================================

    [Fact]
    public void Clearance_tag_shows_only_on_clearance_sale_lines_and_survives_manual_price_change()
    {
        var cart = new PosCartService();
        var normal = cart.AddItem(Item("A", 10m));
        var clearance = cart.AddItem(ClearanceItem("C", 5m));
        var clearanceReturn = cart.AddReturnLine(
            ReturnRequest("RET-1") with { PriceSource = PriceSourceKind.StoreClearancePrice });

        Assert.False(normal.IsClearanceLine);
        Assert.True(clearance.IsClearanceLine);
        Assert.False(clearanceReturn.IsClearanceLine);

        Assert.True(cart.SetLineUnitPrice(clearance, 4m));
        Assert.True(clearance.IsClearanceLine);
    }

    [Fact]
    public void Clearance_tag_is_notified_when_the_price_source_of_an_existing_line_changes()
    {
        // 标记靠绑定刷新：同一行被目录刷新成清仓价（或改回普通价）时必须发出属性变更通知。
        var cart = new PosCartService();
        var line = cart.AddItem(Item("A", 10m));
        var notifications = 0;
        line.PropertyChanged += (_, args) =>
        {
            if (args.PropertyName == nameof(CartLine.IsClearanceLine))
            {
                notifications++;
            }
        };

        line.UpdateFrom(ClearanceItem("A", 5m));
        Assert.True(line.IsClearanceLine);
        Assert.Equal(1, notifications);

        line.UpdateFrom(Item("A", 10m));
        Assert.False(line.IsClearanceLine);
        Assert.Equal(2, notifications);
    }

    [Fact]
    public void Resource_text_for_clearance_tag_exists_in_both_languages()
    {
        const string key = "pos.terminal.cart.clearanceTag";
        Assert.Equal("Clearance", LocalizationService.Translate(key, CultureInfo.GetCultureInfo("en-US")));
        Assert.Equal("清仓", LocalizationService.Translate(key, CultureInfo.GetCultureInfo("zh-CN")));
    }

    // ----- 数据构造 -----

    private static void AssertNoDiscount(CartLine line)
    {
        Assert.Equal(0m, line.DiscountAmount);
        Assert.False(line.HasManualDiscount);
        Assert.Equal(line.GrossAmount, line.ActualAmount);
    }

    private static SellableItemDto Item(string sku, decimal price)
    {
        return CreateItem(sku, price, PriceSourceKind.StoreRetailPrice);
    }

    private static SellableItemDto ClearanceItem(string sku, decimal price)
    {
        return CreateItem(sku, price, PriceSourceKind.StoreClearancePrice);
    }

    private static SellableItemDto CreateItem(string sku, decimal price, PriceSourceKind priceSource)
    {
        return new SellableItemDto(
            StoreCode: StoreCode,
            ProductCode: $"SKU-{sku}",
            ReferenceCode: null,
            DisplayName: $"Item {sku}",
            LookupCode: $"LK-{sku}",
            ItemNumber: sku,
            Barcode: $"LK-{sku}",
            RetailPrice: price,
            PriceSource: priceSource,
            PriceSourceLabel: priceSource.ToString(),
            QuantityFactor: 1m,
            UpdatedAt: DateTimeOffset.UtcNow,
            ProductImage: null,
            DiscountRate: null);
    }

    private static ReturnCartLineRequest ReturnRequest(string sourceKey)
    {
        return new ReturnCartLineRequest(
            StoreCode,
            "SKU-RET",
            null,
            "Item SKU-RET",
            "LK-R",
            "SKU-RET",
            null,
            1m,
            8m,
            PriceSourceKind.StoreRetailPrice,
            PriceSourceKind.StoreRetailPrice.ToString(),
            sourceKey,
            Guid.NewGuid(),
            Guid.NewGuid());
    }
}
