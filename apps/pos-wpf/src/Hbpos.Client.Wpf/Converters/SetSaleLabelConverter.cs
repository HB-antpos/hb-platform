using System.Globalization;
using System.Windows.Data;
using Hbpos.Client.Wpf.Localization;
using Hbpos.Client.Wpf.Models;
using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.Converters;

/// <summary>套装标签上的字：Tag 写在标签里，Detail 跟在后面（子项是货号，其余是一句说明）。样式见 SetSaleTagStyle。</summary>
public sealed record SetSaleLabel(SetSaleKind Kind, string Tag, string? Detail)
{
    /// <summary>按当前界面语言写。不是套装返回 null，标签整个收起。</summary>
    public static SetSaleLabel? Create(SetSaleMark? mark)
    {
        var texts = LocalizationResourceProvider.Instance;
        return mark switch
        {
            { Kind: SetSaleKind.Child } =>
                new SetSaleLabel(mark.Kind, texts["pos.setSale.child"], mark.ItemNumber),
            { Kind: SetSaleKind.WholeSet } =>
                new SetSaleLabel(mark.Kind, texts["pos.setSale.wholeSet"], mark.ChildCount is { } count
                    ? string.Format(CultureInfo.InvariantCulture, texts["pos.setSale.wholeSetDetail"], count)
                    : null),
            { Kind: SetSaleKind.Unresolved } =>
                new SetSaleLabel(mark.Kind, texts["pos.setSale.unresolved"], texts["pos.setSale.unresolvedDetail"]),
            _ => null
        };
    }
}

/// <summary>交易历史明细：第一项是 <see cref="SetSaleMark"/>。其余项（当前语言）只用来在切换语言时重新取词。</summary>
public sealed class SetSaleLabelConverter : IMultiValueConverter
{
    public object? Convert(object[] values, Type targetType, object? parameter, CultureInfo culture) =>
        SetSaleLabel.Create(values[0] as SetSaleMark);

    public object[] ConvertBack(object value, Type[] targetTypes, object? parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}

/// <summary>
/// 购物车行：前五项依次是店号、扫的码、商品编码、引用号、改没改过价，当场去查套装码清单。
/// 其余项（清单换了几次、当前语言）只用来在清单换新、切换语言时重新算。
/// </summary>
public sealed class CartSetSaleLabelConverter : IMultiValueConverter
{
    public object? Convert(object[] values, Type targetType, object? parameter, CultureInfo culture) =>
        SetSaleLabel.Create(SetSaleMark.FromCode(ProductSetCodeDirectory.Shared.Find(
            values[0] as string,
            values[1] as string,
            values[2] as string,
            values[3] as string,
            values[4] is true)));

    public object[] ConvertBack(object value, Type[] targetTypes, object? parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}
