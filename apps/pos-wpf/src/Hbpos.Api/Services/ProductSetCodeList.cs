using System.Security.Cryptography;
using System.Text.Json;
using BlazorApp.Shared.Helper;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Api.Services;

/// <summary>
/// 算出一家店的套装码清单。规则和收单后认子项是同一份（<see cref="ProductSetSaleClassifier"/>），
/// 收银端显示的、带回来的，才和服务端自己记的一样。
/// 清货码、本店另外加的多码不在清单里（全部分店加起来十几个）：收银端不显示，收单后服务端照样认。
/// </summary>
internal static class ProductSetCodeList
{
    /// <param name="knownVersion">收银端手上那份的版本；一样就不重发。</param>
    public static CatalogSetCodesResponse Create(
        string storeCode,
        IReadOnlyDictionary<string, ProductSetDefinition> sets,
        string? knownVersion)
    {
        var items = sets.Values
            .SelectMany(CodesOf)
            .OrderBy(item => item.LookupCode, StringComparer.Ordinal)
            .ThenBy(item => item.ProductCode, StringComparer.Ordinal)
            .ThenBy(item => item.ReferenceCode, StringComparer.Ordinal)
            .ToArray();
        // 版本就是内容的摘要：改了价但认出来的结果没变，收银端不用重下。
        var version = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(items)))[..32];
        return version == knownVersion
            ? new CatalogSetCodesResponse(storeCode, version, Changed: false, [])
            : new CatalogSetCodesResponse(storeCode, version, Changed: true, items);
    }

    private static IEnumerable<CatalogSetCodeDto> CodesOf(ProductSetDefinition set)
    {
        // 主条码、主货号卖整套价，子项的条码卖子项自己的价：和商品目录里这几行一样。
        var main = new[] { set.Barcode, set.ItemNumber }
            .Where(HasText)
            .Select(code => new Sale(code!.Trim(), [], MarkOf(set, null, code, set.RetailPrice)));
        var children = set.Children
            .Where(child => HasText(child.Barcode))
            .Select(child => new Sale(
                child.Barcode!.Trim(),
                [child.SetCodeId, .. child.ReferenceCodes ?? []],
                MarkOf(set, child.SetCodeId, child.Barcode, child.RetailPrice)));

        return main.Concat(children)
            .GroupBy(sale => sale.Code, StringComparer.OrdinalIgnoreCase)
            .SelectMany(sales => ToItems(set.ProductCode, sales.ToArray()))
            .Distinct();
    }

    private static IEnumerable<CatalogSetCodeDto> ToItems(string productCode, Sale[] sales)
    {
        if (sales.Select(sale => sale.Mark).Distinct().Count() == 1)
        {
            return sales[0].Mark == default ? [] : [ToItem(productCode, sales[0], null)];
        }

        // 同一个码有几种卖法，靠引用号区分。分不出的也要列：不列的话，收银端会拿不带引用号的那条（整套）顶上。
        return sales.SelectMany(sale => sale.References.Length == 0
            ? [ToItem(productCode, sale, null)]
            : sale.References.Where(HasText).Select(reference => ToItem(productCode, sale, reference.Trim())));
    }

    private static CatalogSetCodeDto ToItem(string productCode, Sale sale, string? reference) =>
        new(sale.Code, productCode, reference, sale.Mark.SetCodeId, sale.Mark.ItemNumber, sale.Mark.ChildCount);

    private static Mark MarkOf(ProductSetDefinition set, string? reference, string? code, decimal price)
    {
        var match = ProductSetSaleClassifier.Classify(set, new ProductSetSaleLine(null, reference, code, price));
        return match.Kind switch
        {
            ProductSetSaleKinds.Child => new Mark(match.Child!.SetCodeId, match.Child.ItemNumber, null),
            ProductSetSaleKinds.WholeSet => new Mark(null, null, set.Children.Count),
            _ => default,
        };
    }

    private static bool HasText(string? value) => !string.IsNullOrWhiteSpace(value);

    private readonly record struct Mark(string? SetCodeId, string? ItemNumber, int? ChildCount);

    private sealed record Sale(string Code, string[] References, Mark Mark);
}
