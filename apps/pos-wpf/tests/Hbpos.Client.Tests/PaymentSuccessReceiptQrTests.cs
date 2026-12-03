using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.ViewModels;

namespace Hbpos.Client.Tests;

/// <summary>
/// 成功卡片上的「显示 / 隐藏小票二维码」按钮：状态与事件转发，以及把已完成订单转成客显内容的映射。
/// </summary>
public sealed class PaymentSuccessReceiptQrTests
{
    [Fact]
    public void Button_is_hidden_by_default_so_the_card_is_unchanged_when_the_setting_is_off()
    {
        var sale = new PaymentSuccessViewModel();

        Assert.False(sale.IsReceiptQrButtonVisible);
        Assert.False(sale.IsReceiptQrStatusVisible);
        Assert.False(sale.ToggleReceiptQrCommand.CanExecute(null));
    }

    [Fact]
    public void Button_needs_an_order_and_an_open_customer_display_and_explains_why_it_is_disabled()
    {
        var sale = new PaymentSuccessViewModel { IsReceiptQrButtonVisible = true };

        // 客显没开：按钮置灰，并提示原因。
        Assert.False(sale.ToggleReceiptQrCommand.CanExecute(null));
        Assert.Equal("success.card.receiptQrDisplayOff", sale.ReceiptQrStatusKey);
        Assert.True(sale.IsReceiptQrStatusVisible);

        sale.IsCustomerDisplayAvailable = true;
        // 客显开着但还没有订单：仍然不能点。
        Assert.False(sale.ToggleReceiptQrCommand.CanExecute(null));

        sale.TransactionId = Guid.NewGuid();
        Assert.True(sale.ToggleReceiptQrCommand.CanExecute(null));
        Assert.Equal("success.card.showReceiptQr", sale.ReceiptQrButtonTextKey);
        Assert.Null(sale.ReceiptQrStatusKey);
        Assert.False(sale.IsReceiptQrStatusVisible);
    }

    [Fact]
    public void Showing_state_switches_the_label_and_status_and_can_always_be_toggled_off()
    {
        var sale = new PaymentSuccessViewModel
        {
            IsReceiptQrButtonVisible = true,
            IsCustomerDisplayAvailable = true,
            TransactionId = Guid.NewGuid(),
            IsReceiptQrShowing = true
        };

        Assert.Equal("success.card.hideReceiptQr", sale.ReceiptQrButtonTextKey);
        Assert.Equal("success.card.receiptQrShowing", sale.ReceiptQrStatusKey);

        // 正在显示时即使客显状态变了也必须能点（收起）。
        sale.IsCustomerDisplayAvailable = false;
        Assert.True(sale.ToggleReceiptQrCommand.CanExecute(null));
    }

    [Fact]
    public void Toggle_and_hide_requests_are_forwarded_as_events()
    {
        var sale = new PaymentSuccessViewModel
        {
            IsReceiptQrButtonVisible = true,
            IsCustomerDisplayAvailable = true,
            TransactionId = Guid.NewGuid()
        };
        var toggles = 0;
        var hides = 0;
        sale.ToggleReceiptQrRequested += (_, _) => toggles++;
        sale.HideReceiptQrRequested += (_, _) => hides++;

        sale.ToggleReceiptQrCommand.Execute(null);
        // 成功卡片收起时：没在显示就不打扰任何人。
        sale.RequestHideReceiptQr();
        Assert.Equal(1, toggles);
        Assert.Equal(0, hides);

        sale.IsReceiptQrShowing = true;
        sale.RequestHideReceiptQr();
        Assert.Equal(1, hides);
    }

    [Fact]
    public void Completed_order_is_mapped_to_customer_display_lines_and_totals()
    {
        var sale = new PaymentSuccessViewModel
        {
            TransactionId = Guid.Parse("6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e"),
            TotalAmountPaid = 11.80m,
            ChangeAmount = 2.20m,
            IsCashChangeVisible = true
        };
        sale.ReceiptLines.Add(new ReceiptPreviewLine("Water Bottle", "9341234500127", 1m, 7m, 0m, 7m) { ItemNumber = "HW204518" });
        sale.ReceiptLines.Add(new ReceiptPreviewLine("Gift Wrap", "9341234509120", 2m, 3m, 1.20m, 4.80m));

        var receipt = MainViewModel.CreateCustomerDisplayReceiptQr(sale, "https://hotbargain.vip/r/PVB5A3S1KCWH");

        Assert.Equal("https://hotbargain.vip/r/PVB5A3S1KCWH", receipt.Url);
        // 短码与纸质小票顶部条码同一个 8 位码。
        Assert.Equal("#7F3A9C2E", receipt.ShortCodeDisplay);
        Assert.Equal(2.20m, receipt.ChangeAmount);
        Assert.False(receipt.IsRefund);
        // 折前合计 − 优惠 = 实付，客显上的金额与成功卡片一致。
        Assert.Equal(13m, receipt.Subtotal);
        Assert.Equal(1.20m, receipt.SavingsAmount);

        var plain = receipt.Lines[0];
        Assert.Equal("HW204518", plain.ItemNumber);
        Assert.False(plain.HasDiscount);
        Assert.Equal(string.Empty, plain.DiscountRateText);

        var discounted = receipt.Lines[1];
        Assert.True(discounted.HasDiscount);
        Assert.Equal(6m, discounted.GrossAmount);
        Assert.Equal("-20%", discounted.DiscountRateText);
    }

    [Fact]
    public void Change_is_omitted_when_the_card_does_not_show_cash_change()
    {
        var sale = new PaymentSuccessViewModel
        {
            TransactionId = Guid.NewGuid(),
            TotalAmountPaid = 7m,
            ChangeAmount = 0m,
            IsCashChangeVisible = false
        };
        sale.ReceiptLines.Add(new ReceiptPreviewLine("Water Bottle", "9341234500127", 1m, 7m, 0m, 7m));

        var receipt = MainViewModel.CreateCustomerDisplayReceiptQr(sale, "https://hotbargain.vip/r/PVB5A3S1KCWH");

        Assert.Null(receipt.ChangeAmount);
    }
}
