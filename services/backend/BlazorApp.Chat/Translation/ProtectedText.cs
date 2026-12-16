using System.Globalization;
using System.Text.RegularExpressions;

namespace BlazorApp.Chat.Translation;

/// <summary>
/// 翻译前把不该翻的词（@名字、网址、邮箱、货号、条码、电话、银行账号）换成 [[1]] 这样的代号，翻完再换回来。
/// 外部服务因此也看不到 @ 的是谁。账号和电话只认得出常见写法，不能当成「一定不会发出去」。
/// </summary>
internal sealed partial class ProtectedText
{
    // 依次是：原文里本来就写着的 [[9]]、网址（中文里网址后面常常直接接汉字和中文标点）、邮箱、
    // 澳洲电话、1300 / 1800 电话、中国手机、银行卡号、BSB（两种写法）、写在「账号」后面分开写的号码、货号和条码。
    // 货号：字母开头带两位以上数字（HB168、XD0001513），或者五位以上数字（176203）。「100ml」「3pm」不算。
    private const string FixedPattern =
        """
        \[\[\s*\d+\s*\]\]
        |(?:https?://|www\.)[^\s　-〿一-鿿＀-￯]+
        |[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+
        |(?<![\d.,$])(?:\+61[ -]?|\(?0)[2-478]\)?(?:[ -]?\d){8}(?!\d)
        |(?<!\d)1[38]00[ -]\d{3}[ -]\d{3}(?!\d)
        |(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]\d{4}[ -]\d{4}(?!\d)
        |(?<!\d)\d{4}(?:[ -]\d{4}){3}(?!\d)
        |(?<![A-Za-z0-9-])\d{3}-\d{3}(?![A-Za-z0-9-])
        |(?<=\b(?i:bsb)\b[^\d\n]{0,12})\d{3}[ ]\d{3}(?!\d)
        |(?<=(?:\b(?i:account|acct|acc|a/c)\b|账号|帐号|账户|卡号)[^\d\n]{0,12})\d{2,}(?:[ -]\d{2,})+(?!\d)
        |(?<![A-Za-z0-9])(?:[A-Za-z]{1,6}-?\d{2,}|\d{5,})[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*(?![A-Za-z0-9])
        """;

    private readonly List<string> _originals = [];

    private ProtectedText(string text, IEnumerable<string> mentionNames)
    {
        // 名字长的排前面：有「Mary」和「Mary Ann」时，不能先把「@Mary」换掉。Escape 会连空格一起转义。
        var parts = mentionNames
            .Select(name => name.Trim()).Where(name => name.Length > 0).Distinct(StringComparer.Ordinal)
            .OrderByDescending(name => name.Length)
            .Select(name => Regex.Escape("@" + name))
            .Append(FixedPattern);
        // 一遍换完。分两遍的话，原文里本来就有的 [[1]] 会和第一遍换上去的代号混在一起。
        Masked = Regex.Replace(text, string.Join('|', parts), Hide, RegexOptions.IgnorePatternWhitespace);
    }

    /// <summary>发给外部的文字。</summary>
    public string Masked { get; }

    /// <summary>除了代号、数字、标点和表情，还有没有能翻的字。</summary>
    public bool HasWords => WithoutMarkers(Masked).Any(char.IsLetter);

    public static ProtectedText Create(string text, IEnumerable<string> mentionNames) => new(text, mentionNames);

    /// <summary>去掉代号，只留下能翻的文字。</summary>
    public static string WithoutMarkers(string masked) => TokenPattern().Replace(masked, " ");

    /// <summary>给 Claude 参考、但不用翻的文字：不该翻的词直接盖掉，译文里就抄不到。</summary>
    public static string Redact(string text) => TokenPattern().Replace(Create(text, []).Masked, "[...]");

    /// <summary>把代号换回原来的词。少了任何一个，或者多出没见过的，说明没翻好，返回空。</summary>
    public string? Restore(string translated) =>
        Restore([translated], out var missing) is [{ Length: > 0 } restored] && missing.Count == 0 ? restored : null;

    /// <summary>
    /// 分几栏译的一起换回来，一个词落在哪一栏都算；哪一栏都没有的原词放进 missing。
    /// 多出没见过的代号，说明没翻好，返回空。
    /// </summary>
    public string[]? Restore(IReadOnlyList<string> parts, out IReadOnlyList<string> missing)
    {
        var seen = new HashSet<int>();
        var unknown = false;
        var restored = parts.Select(part => TokenPattern().Replace(part, match => Reveal(part, match)).Trim()).ToArray();
        missing = _originals.Where((_, index) => !seen.Contains(index + 1)).Distinct(StringComparer.Ordinal).ToList();
        return unknown ? null : restored;

        string Reveal(string translated, Match match)
        {
            if (!int.TryParse(match.Groups[1].ValueSpan, NumberStyles.None, CultureInfo.InvariantCulture, out var number)
                || number < 1 || number > _originals.Count)
            {
                unknown = true;
                return "";
            }

            seen.Add(number);
            var original = _originals[number - 1];
            // @名字后面紧跟着字，App 就认不出提到了谁，也不会变蓝。
            var next = match.Index + match.Length;
            return original.StartsWith('@') && next < translated.Length && char.IsLetterOrDigit(translated[next])
                ? original + " "
                : original;
        }
    }

    private string Hide(Match match)
    {
        _originals.Add(match.Value);
        return $"[[{_originals.Count}]]";
    }

    [GeneratedRegex(@"\[\[\s*(\d+)\s*\]\]")]
    private static partial Regex TokenPattern();
}
