using System.Text.RegularExpressions;

namespace BlazorApp.Api.Features.ProductDescriptions;

/// <summary>
/// 英文商品名清洗：模型输出常多带引号、换行或句号，这里统一收口，并按单词边界硬卡长度。
/// </summary>
public static class ProductDescriptionText
{
    private static readonly Regex ChineseRegex = new(@"[㐀-鿿]", RegexOptions.Compiled);
    private static readonly Regex WhitespaceRegex = new(@"\s+", RegexOptions.Compiled);
    private static readonly Regex LetterRegex = new(@"[A-Za-z]", RegexOptions.Compiled);

    private static readonly char[] WrappingChars = { '"', '\'', '`', '“', '”', '‘', '’', '「', '」' };
    private static readonly char[] TrailingChars = { '.', ',', ';', ':', '!', '?', '-', '–', '—', '/', '&', '、', '。', '，', ' ' };

    // 截断后落在末尾会读不通的连接词，例如 "Ceramic Mug With" -> "Ceramic Mug"。
    private static readonly HashSet<string> DanglingWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "and", "with", "for", "of", "in", "on", "or", "to", "the", "a", "an", "&", "+",
    };

    private const string CountPattern = @"(?:\d+|two|three|four|five|six|seven|eight|nine|ten|twelve)";

    // 拆开单卖的套装不能出现的字样：Set Of 3、Set Of（后面直接跟品名）、3 Pack、3-Piece Set、6pcs/pack、S/4、Set/3、SET4、Nesting。
    private static readonly Regex SetWordingRegex = new(
        $@"\b(?:(?:sets?|packs?|bundles?)\s+of\s+{CountPattern}"
            + @"|sets?\s+of"
            + $@"|{CountPattern}[\s-]*(?:packs?|pk|pcs?|pces?|pieces?|sets?)(?:\s*/\s*(?:packs?|pk|sets?))?(?:\s+sets?)?"
            + @"|s(?:et)?/\d+|sets?\d*|nesting|nested)\b",
        RegexOptions.Compiled | RegexOptions.IgnoreCase
    );
    // 空括号，或括号里只剩「数量 + 复数名词」，如 (10 BOXES)；(350ml) 这类规格不受影响。
    private static readonly Regex CountBracketsRegex = new(
        $@"\(\s*(?:{CountPattern}\s*[a-z]+s)?\s*\)|\[\s*(?:{CountPattern}\s*[a-z]+s)?\s*\]",
        RegexOptions.Compiled | RegexOptions.IgnoreCase
    );
    private static readonly Regex RepeatedCommaRegex = new(@"\s*,(?:\s*,)+", RegexOptions.Compiled);

    /// <summary>
    /// 返回清洗后的英文名；为空、含中文或没有英文字母时返回 null（视为无效结果）。
    /// <paramref name="namesSinglePiece"/> 为 true 时（拆开单卖的套装）去掉件数和套装字样。
    /// </summary>
    public static string? Normalize(string? raw, int maxLength, bool namesSinglePiece = false)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var text = WhitespaceRegex.Replace(raw, " ").Trim().Trim(WrappingChars).Trim();
        text = text.TrimEnd(TrailingChars);

        if (namesSinglePiece)
        {
            // 必须在截断之前做：先去掉没用的字样，60 个字符才能留给有用的词。
            text = RemoveSetWording(text);
        }

        if (text.Length == 0 || ChineseRegex.IsMatch(text) || !LetterRegex.IsMatch(text))
        {
            return null;
        }

        if (maxLength > 0 && text.Length > maxLength)
        {
            text = TruncateAtWordBoundary(text, maxLength);
        }

        return text.Length == 0 ? null : text;
    }

    /// <summary>模型已被要求不写件数，这里兜底；文字翻译没有这条要求，全靠这一步。</summary>
    private static string RemoveSetWording(string text)
    {
        var cleaned = SetWordingRegex.Replace(text, " ");
        if (cleaned == text)
        {
            return text;
        }

        cleaned = CountBracketsRegex.Replace(cleaned, " ");
        cleaned = RepeatedCommaRegex.Replace(cleaned, ",");
        cleaned = WhitespaceRegex.Replace(cleaned, " ").Replace(" ,", ",").TrimStart(TrailingChars);
        return TrimDanglingWords(cleaned);
    }

    private static string TruncateAtWordBoundary(string text, int maxLength)
    {
        // 优先在 maxLength 以内最后一个空格处截断；整段没有空格才硬切，保证结果不超长。
        var cut = text[..maxLength];
        var lastSpace = cut.LastIndexOf(' ');
        if (lastSpace > 0 && text[maxLength] != ' ')
        {
            cut = cut[..lastSpace];
        }

        return TrimDanglingWords(cut);
    }

    private static string TrimDanglingWords(string text)
    {
        var words = text.TrimEnd(TrailingChars).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        while (words.Count > 1 && DanglingWords.Contains(words[^1].TrimEnd(TrailingChars)))
        {
            words.RemoveAt(words.Count - 1);
        }

        return string.Join(' ', words).TrimEnd(TrailingChars);
    }
}
