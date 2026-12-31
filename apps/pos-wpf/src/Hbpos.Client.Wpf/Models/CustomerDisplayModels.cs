namespace Hbpos.Client.Wpf.Models;

public sealed record CustomerDisplayLine(
    string DisplayName,
    string LookupCode,
    decimal Quantity,
    decimal UnitPrice,
    decimal ActualAmount)
{
    public string QuantityDisplay => Quantity.ToString("0.##");

    public string? ItemNumber { get; init; }

    public string? ProductImage { get; init; }

    public bool HasItemNumber => !string.IsNullOrWhiteSpace(ItemNumber);

    public decimal GrossAmount { get; init; } = ActualAmount;

    public bool HasDiscount { get; init; }

    public string DiscountRateText { get; init; } = string.Empty;
}

/// <summary>
/// 客显「付款完成 + 小票二维码」画面要展示的一张已完成订单：顾客扫 <paramref name="Url"/> 在手机上看 / 保存电子小票。
/// 购物车在付款完成时已经清空，所以商品行与金额都取自这张订单本身，而不是当前购物车。
/// </summary>
/// <param name="Url">顾客扫码打开的链接。</param>
/// <param name="ShortCodeDisplay">小票短码（带 # 前缀），与纸质小票顶部条码同一个 8 位码，方便顾客核对。</param>
/// <param name="Subtotal">折前合计（各行原价之和）。</param>
/// <param name="SavingsAmount">优惠合计。</param>
/// <param name="ChangeAmount">现金找零；没有找零（刷卡、刚好付清）时为 null。</param>
/// <param name="IsRefund">退款单：客显上的标题与合计标签改用退款措辞。</param>
public sealed record CustomerDisplayReceiptQr(
    string Url,
    string ShortCodeDisplay,
    IReadOnlyList<CustomerDisplayLine> Lines,
    decimal Subtotal,
    decimal SavingsAmount,
    decimal? ChangeAmount,
    bool IsRefund);
