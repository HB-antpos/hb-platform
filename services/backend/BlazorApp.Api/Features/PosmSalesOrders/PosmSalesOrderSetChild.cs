using BlazorApp.Shared.Helper;

namespace BlazorApp.Api.Features.PosmSalesOrders;

/// <summary>关键词对上的一个套装子项。小票明细里的商品编码是整个套装的，卖的是不是这个子项要逐行看。</summary>
public sealed record PosmSalesOrderSetChild(string ProductCode, string SetCodeId, string? Barcode)
{
    /// <summary>
    /// 这个套装的一行明细卖的是不是这个子项：收单时记过子项的以记的为准，没记过的看扫的码。
    /// 整套卖的不算：主码和某个子项的码相同时，光看条码会认错。
    /// SQL Server 上同样的判断见 <see cref="PosmSalesOrderSqlServerListQuery"/> 的 AppendSetChildInsert，两处要一起改。
    /// </summary>
    public bool IsSoldBy(int? recordedKind, string? recordedSetCodeId, string? barcode) =>
        string.IsNullOrEmpty(recordedSetCodeId)
            ? recordedKind != ProductSetSaleKinds.WholeSet
                && !string.IsNullOrEmpty(Barcode)
                && string.Equals(barcode?.Trim(), Barcode, StringComparison.OrdinalIgnoreCase)
            : string.Equals(recordedSetCodeId, SetCodeId, StringComparison.OrdinalIgnoreCase);
}
