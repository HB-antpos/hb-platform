using System.ComponentModel;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 内存里的套装码清单：哪个码卖的是套装里的哪个子项，哪个码卖的是整套。
/// 购物车标签、本机历史、订单上传都当场来查，查不到就当不是套装，收银照常；和商品目录、取价没有关系。
/// 购物车标签由界面绑定直接查，所以全进程共用 <see cref="Shared"/> 这一份。
/// </summary>
public sealed class ProductSetCodeDirectory : INotifyPropertyChanged
{
    private volatile Snapshot _snapshot = new(0, null, []);

    public static ProductSetCodeDirectory Shared { get; } = new();

    public event PropertyChangedEventHandler? PropertyChanged;

    /// <summary>清单每换一份就变。界面绑定它，购物车里已有的行会跟着重新查。</summary>
    public int Revision => _snapshot.Revision;

    /// <summary>换成另一份；null 是清空。店和版本都没变就什么都不做，免得购物车白白重算。</summary>
    public void Replace(CatalogSetCodesResponse? list)
    {
        var current = _snapshot;
        if (current.List?.StoreCode == list?.StoreCode && current.List?.Version == list?.Version)
        {
            return;
        }

        var codes = new Dictionary<Key, CatalogSetCodeDto>();
        foreach (var item in list?.Items ?? [])
        {
            codes[new Key(item.LookupCode, item.ProductCode, item.ReferenceCode)] = item;
        }

        _snapshot = new Snapshot(current.Revision + 1, list, codes);
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(nameof(Revision)));
    }

    /// <summary>先找引用号和这一行一样的，没有再用不带引用号的那条。清单不是这家店的也返回 null。</summary>
    /// <param name="isManualPrice">
    /// 收银员改过价。清单是按原价算的，改了价就可能是在卖同一个码的另一种卖法（另一个子项，或者整套），
    /// 只有这个码本来就只属于一个子项的才还认得准，其余返回 null。
    /// </param>
    public CatalogSetCodeDto? Find(
        string? storeCode, string? lookupCode, string? productCode, string? referenceCode, bool isManualPrice = false)
    {
        var (_, list, codes) = _snapshot;
        if (list is null || Normalize(list.StoreCode) != Normalize(storeCode))
        {
            return null;
        }

        var withoutReference = codes.GetValueOrDefault(new Key(lookupCode, productCode, null));
        if (isManualPrice)
        {
            return withoutReference?.SetCodeId is null ? null : withoutReference;
        }

        return codes.GetValueOrDefault(new Key(lookupCode, productCode, referenceCode)) ?? withoutReference;
    }

    private static string Normalize(string? value) => value?.Trim().ToUpperInvariant() ?? string.Empty;

    private sealed record Snapshot(
        int Revision,
        CatalogSetCodesResponse? List,
        Dictionary<Key, CatalogSetCodeDto> Codes);

    private readonly record struct Key
    {
        public Key(string? lookupCode, string? productCode, string? referenceCode)
        {
            LookupCode = Normalize(lookupCode);
            ProductCode = Normalize(productCode);
            ReferenceCode = Normalize(referenceCode);
        }

        public string LookupCode { get; }

        public string ProductCode { get; }

        public string ReferenceCode { get; }
    }
}
