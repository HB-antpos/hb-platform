using BlazorApp.Shared.Helper;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Orders;

namespace Hbpos.Client.Wpf.Models;

public enum SetSaleKind
{
    /// <summary>卖的是套装里的一个子项。</summary>
    Child,

    /// <summary>卖的是整套，每个子项各 1 件。</summary>
    WholeSet,

    /// <summary>卖的是一件，但分不出是哪个子项。只有服务端认过的小票才有。</summary>
    Unresolved
}

/// <summary>商品名下面那个套装标签的内容。不是套装的行没有（null）。</summary>
/// <param name="ItemNumber">子项货号，卖子项时才有。</param>
/// <param name="ChildCount">一套有几个子项，卖整套时才有。</param>
public sealed record SetSaleMark(SetSaleKind Kind, string? ItemNumber = null, int? ChildCount = null)
{
    /// <summary>本机清单里的一条。分不出是哪个子项的也返回 null：收银时不显示，不打扰收银员。</summary>
    public static SetSaleMark? FromCode(CatalogSetCodeDto? code) => code switch
    {
        { SetCodeId: not null } => new SetSaleMark(SetSaleKind.Child, ItemNumber: code.SetItemNumber),
        { SetChildCount: not null } => new SetSaleMark(SetSaleKind.WholeSet, ChildCount: code.SetChildCount),
        _ => null
    };

    /// <summary>服务端认过的小票行。还没认的（刚上传、旧订单没回填）返回 null。</summary>
    public static SetSaleMark? FromHistory(OrderHistoryLineDto line) => line.SetSaleKind switch
    {
        ProductSetSaleKinds.Child => new SetSaleMark(SetSaleKind.Child, ItemNumber: line.SetItemNumber),
        ProductSetSaleKinds.WholeSet => new SetSaleMark(SetSaleKind.WholeSet, ChildCount: line.SetChildCount),
        ProductSetSaleKinds.Unresolved => new SetSaleMark(SetSaleKind.Unresolved),
        _ => null
    };
}
