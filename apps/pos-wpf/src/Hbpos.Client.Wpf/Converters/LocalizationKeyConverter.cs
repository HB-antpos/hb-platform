using System.Globalization;
using System.Windows.Data;
using Hbpos.Client.Wpf.Localization;

namespace Hbpos.Client.Wpf.Converters;

/// <summary>
/// 将本地化键（resx key）解析为本地化文本。
/// 通过 LocalizationResourceProvider.Instance 索引器按当前文化查找翻译。
/// 注意：单值绑定只在绑定源（如 TitleKey）变化时重新执行，切换语言后会停在旧语言。
/// 界面上需要跟随语言切换的文字请改用 {loc:LocKey 属性名}，它走下面的多值入口。
/// </summary>
public sealed class LocalizationKeyConverter : IValueConverter, IMultiValueConverter
{
    public object? Convert(object? value, Type targetType, object? parameter, CultureInfo culture)
    {
        if (value is not string key || string.IsNullOrWhiteSpace(key))
            return string.Empty;

        return LocalizationResourceProvider.Instance[key];
    }

    public object ConvertBack(object? value, Type targetType, object? parameter, CultureInfo culture)
    {
        throw new NotSupportedException();
    }

    // 多值入口：第一项是资源键；其余项（当前语言）只用来在切换语言时触发重新取词。
    public object Convert(object[] values, Type targetType, object parameter, CultureInfo culture)
    {
        return Convert(values.Length > 0 ? values[0] : null, targetType, parameter, culture)!;
    }

    public object[] ConvertBack(object value, Type[] targetTypes, object parameter, CultureInfo culture)
    {
        throw new NotSupportedException();
    }
}
