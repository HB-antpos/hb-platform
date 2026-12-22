using System.Text;

namespace BlazorApp.Chat.Conversations;

/// <summary>换过的群图标。没换过时整个是空的，默认图标由 App 画。</summary>
/// <param name="Text">1–2 个字；和 <paramref name="Symbol"/> 二选一。</param>
/// <param name="Symbol">图案名称，见 <see cref="Symbols"/>。</param>
/// <param name="Color">颜色名称，见 <see cref="Colors"/>。</param>
public sealed record ConversationIcon(string? Text, string? Symbol, string? Color)
{
    public const int MaxTextLength = 2;

    /// <summary>和 App 的 group-icon.ts 是同一份，App 的契约测试会核对。只能加，不能改名或删：已经存进数据库了。</summary>
    internal static readonly string[] Colors =
        ["indigo", "olive", "teal", "orange", "sky", "brown", "magenta", "green", "rose", "slate"];

    /// <summary>同上。名称就是 MaterialCommunityIcons 的图标名。</summary>
    internal static readonly string[] Symbols =
    [
        "storefront-outline", "warehouse", "truck-outline", "package-variant-closed", "cart-outline", "tag-outline",
        "cash-register", "gift-outline", "pine-tree", "balloon", "flower-outline", "home-outline",
        "lightbulb-outline", "silverware-fork-knife", "toy-brick-outline", "paw-outline", "account-group-outline", "star-outline",
        "calendar-outline", "clipboard-text-outline", "wrench-outline", "shield-check-outline", "coffee-outline", "school-outline",
    ];

    /// <summary>检查 App 传来的图标。三项都空是恢复默认，返回的三项也都是空。</summary>
    internal ConversationIcon Validate()
    {
        var icon = new ConversationIcon(Clean(Text), Clean(Symbol), Clean(Color));
        if (icon is { Text: null, Symbol: null, Color: null })
        {
            return icon;
        }

        if ((icon.Text == null) == (icon.Symbol == null))
        {
            throw ChatException.Invalid("群图标的文字和图案要选一样");
        }

        // 按字数算，不按 UTF-16 长度算：生僻字占两个 char。
        if (icon.Text != null && (icon.Text.EnumerateRunes().Count() > MaxTextLength || !icon.Text.EnumerateRunes().All(Rune.IsLetterOrDigit)))
        {
            throw ChatException.Invalid($"群图标的文字只能是 1–{MaxTextLength} 个字母、数字或汉字");
        }

        return (icon.Symbol == null || Symbols.Contains(icon.Symbol)) && Colors.Contains(icon.Color)
            ? icon
            : throw ChatException.Invalid("没有这个群图标或颜色");
    }

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
