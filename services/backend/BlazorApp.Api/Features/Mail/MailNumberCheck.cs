using System.Globalization;
using System.Text.RegularExpressions;

namespace BlazorApp.Api.Features.Mail;

/// <summary>
/// 核对译文里的数字：邮件里最怕错的是金额、日期和数量。由程序来比，不让 Claude 自己查自己。
/// 只能发现数字丢了或多了，发现不了意思翻反。
/// 写法不同但意思一样的不算错：12 月 = December、1,250 = 1250、下午 2 点 = 14:00、3 万 = 30,000、9 折 = 10% off、两箱 = 2 cartons。
/// 宁可放过，不乱报：报错多了，人就不看了。
/// </summary>
internal static partial class MailNumberCheck
{
    /// <summary><paramref name="from"/> 里写着、<paramref name="to"/> 里找不到的数字，照原来的写法列出来。</summary>
    public static IReadOnlyList<string> NotIn(string from, string to)
    {
        // 换算只在 from 这边做：两边都换的话，译文里的「下午 5 点」会把漏掉的「17 日」也盖过去。
        var known = Digits(to, convert: false).SelectMany(number => number.Values).Concat(Words(to)).ToHashSet();
        return Digits(from, convert: true)
            .Where(number => !number.Values.Any(known.Contains))
            .Select(number => number.Text).Distinct(StringComparer.Ordinal).ToList();
    }

    /// <summary>写成数字的数。一个数可能有几种读法，有一种对得上就算对；convert：把 24 小时制、年份简写、折扣也换算出来。</summary>
    private static IEnumerable<(string Text, HashSet<decimal> Values)> Digits(string text, bool convert)
    {
        text = Normalize(text);
        foreach (Match match in NumberPattern().Matches(text))
        {
            if (!decimal.TryParse(match.Groups["n"].Value.Replace(",", ""), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value))
            {
                continue;
            }

            var before = text[..match.Index];
            var after = text[(match.Index + match.Length)..];
            var hour = value is >= 0 and <= 24 && value == decimal.Truncate(value);
            // 几点整的「:00」译文里常常不写。
            if (value == 0 && before.EndsWith(':'))
            {
                continue;
            }

            var values = new HashSet<decimal> { value };
            if (UnitAfter().Match(after) is { Success: true } unit)
            {
                values.Add(value * UnitValue(unit.Value.Trim().ToLowerInvariant()));
            }

            // 2 箱半 = 2.5 箱。
            if (HalfAfter().IsMatch(after))
            {
                values.Add(value + 0.5m);
            }

            if (!convert)
            {
                yield return (match.Value.Trim(), values);
                continue;
            }

            // 24 小时制和上午下午互换。
            if (hour && (HourAfter().IsMatch(after) || HourBefore().IsMatch(before)))
            {
                values.Add(value >= 12 ? value - 12 : value + 12);
            }

            // 16/12/26 的 26 是 2026 年；2026 也可能写成 26。
            if (ShortDateBefore().IsMatch(before) && value < 100)
            {
                values.Add(2000 + value);
            }
            else if (value is > 2000 and < 2100)
            {
                values.Add(value - 2000);
            }

            // 9 折 = 10% off，75 折 = 25% off。
            if (after.TrimStart().StartsWith('折'))
            {
                values.Add(100 - (value < 10 ? value * 10 : value));
            }

            if (PercentOffAfter().IsMatch(after))
            {
                values.Add(100 - value);
                values.Add((100 - value) / 10);
            }

            yield return (match.Value.Trim(), values);
        }
    }

    /// <summary>没写成数字、但说的是数的词：两箱、半、December、half past、dozen。</summary>
    private static IEnumerable<decimal> Words(string text)
    {
        text = Normalize(text);
        foreach (Match match in ChineseNumber().Matches(text))
        {
            foreach (var value in ParseChinese(match.Value))
            {
                yield return value;
            }
        }

        // 两箱半 = 2.5。
        foreach (Match match in ChineseHalf().Matches(text))
        {
            yield return ParseChinese(match.Groups[1].Value).Last() + 0.5m;
        }

        // 三块五 = 3.5。
        foreach (Match match in ChinesePrice().Matches(text))
        {
            yield return ParseChinese(match.Groups[1].Value).Last() + Digit(match.Groups[2].Value[0]) / 10m;
        }

        foreach (Match match in EnglishWord().Matches(text))
        {
            if (EnglishNumbers.TryGetValue(match.Value.ToLowerInvariant(), out var values))
            {
                foreach (var value in values)
                {
                    yield return value;
                }
            }
        }
    }

    /// <summary>
    /// 全角数字换成半角（中文逗号先换成空格，不然「2，300 个」会变成 2,300）；
    /// 8.30am 换成 8:30am，不当成小数；3块5 换成 3.5块。
    /// </summary>
    private static string Normalize(string text)
    {
        var half = text.Replace('，', ' ').Normalize(System.Text.NormalizationForm.FormKC);
        return ShortPrice().Replace(DotTime().Replace(half, "$1:$2"), "$1.$2块");
    }

    private static decimal UnitValue(string unit) => unit switch
    {
        "万" => 10_000,
        "千" or "k" or "thousand" => 1_000,
        "百" or "hundred" => 100,
        "十" => 10,
        "打" or "dozen" => 12,
        "亿" => 100_000_000,
        _ => 1_000_000,
    };

    /// <summary>「十二」读成 12；「二零二六」这样一位一位念的读成 2026；「三万五千」读成 35000。</summary>
    private static IEnumerable<decimal> ParseChinese(string text)
    {
        // 「半」是 0.5，也是 30 分；「一刻」「三刻」是 15 分、45 分。
        if (text == "半")
        {
            return [0.5m, 30];
        }

        if (text.EndsWith('刻'))
        {
            return [text[0] == '三' ? 45 : 15];
        }

        if (!text.Any(UnitDigits.ContainsKey))
        {
            // 一位一位念，同时每一位也单独算：「一两箱」里的 1 和 2 都算说过。
            return text.Select(c => (decimal)Digit(c))
                .Append(decimal.Parse(string.Concat(text.Select(c => (char)('0' + Digit(c)))), CultureInfo.InvariantCulture));
        }

        decimal total = 0, section = 0, digit = 0;
        foreach (var c in text)
        {
            if (!UnitDigits.TryGetValue(c, out var unit))
            {
                digit = Digit(c);
            }
            else if (unit >= 10_000)
            {
                total += (section + digit) * unit;
                (section, digit) = (0, 0);
            }
            else
            {
                section += (digit == 0 ? 1 : digit) * unit;
                digit = 0;
            }
        }

        // 「一千二」说的是 1200，不是 1002；两种读法都算。
        var colloquial = text.Length > 1 && digit > 0 && UnitDigits.TryGetValue(text[^2], out var last) && last >= 100
            ? digit * last / 10
            : digit;
        return [total + section + digit, total + section + colloquial];
    }

    private static int Digit(char c) => c == '两' ? 2 : "零一二三四五六七八九".IndexOf(c) is >= 0 and var value ? value : 0;

    private static readonly Dictionary<char, decimal> UnitDigits = new() { ['十'] = 10, ['百'] = 100, ['千'] = 1_000, ['万'] = 10_000 };

    private static readonly Dictionary<string, decimal[]> EnglishNumbers = BuildEnglishNumbers();

    private static Dictionary<string, decimal[]> BuildEnglishNumbers()
    {
        var numbers = new Dictionary<string, decimal[]>(StringComparer.Ordinal);
        string[] ones =
        [
            "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
            "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
        ];
        for (var i = 0; i < ones.Length; i++) numbers[ones[i]] = [i];
        string[] tens = ["thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred"];
        for (var i = 0; i < tens.Length; i++) numbers[tens[i]] = [(i + 3) * 10];
        string[] ordinals = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
        for (var i = 0; i < ordinals.Length; i++) numbers[ordinals[i]] = [i + 1];
        string[] months =
        [
            "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
        ];
        for (var i = 0; i < months.Length; i++)
        {
            numbers[months[i]] = [i + 1];
            numbers.TryAdd(months[i][..3], [i + 1]);
        }

        numbers["sept"] = [9];
        // a / an / single 常常就是「1 箱」里的 1。
        foreach (var word in new[] { "a", "an", "single", "once" }) numbers[word] = [1];
        foreach (var word in new[] { "pair", "couple", "twice", "both", "double" }) numbers[word] = [2];
        numbers["half"] = [0.5m, 30, 50];
        numbers["quarter"] = [0.25m, 15, 45, 25];
        numbers["dozen"] = [12];
        numbers["thousand"] = [1_000];
        numbers["noon"] = numbers["midday"] = numbers["midnight"] = [12, 0, 24];
        return numbers;
    }

    // 前面可以带货币符号，后面可以带百分号，提醒时照样写出来。字母后面的数字（A4、NT3）也算。
    [GeneratedRegex(@"[$€£¥]?\s?(?<n>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)%?")]
    private static partial Regex NumberPattern();

    [GeneratedRegex(@"(?<![\d.])(\d{1,2})\.(\d{2})(?=\s*[ap]\.?m\b)", RegexOptions.IgnoreCase)]
    private static partial Regex DotTime();

    [GeneratedRegex(@"(\d+)\s*块\s*(\d)(?![\d.])")]
    private static partial Regex ShortPrice();

    [GeneratedRegex(@"([一二两三四五六七八九十百]+)[^\s，。一二两三四五六七八九十百]?半")]
    private static partial Regex ChineseHalf();

    [GeneratedRegex(@"^\s*[^\d\s，。,.]?半")]
    private static partial Regex HalfAfter();

    [GeneratedRegex(@"([一二两三四五六七八九十百]+)块([一二三四五六七八九])")]
    private static partial Regex ChinesePrice();

    [GeneratedRegex(@"^\s*(?::\d{2}|点|时|[ap]\.?m\b|o'?clock)", RegexOptions.IgnoreCase)]
    private static partial Regex HourAfter();

    [GeneratedRegex(@"(?:上午|中午|下午|傍晚|晚上|夜里|凌晨|早上)\s*$")]
    private static partial Regex HourBefore();

    [GeneratedRegex(@"\d{1,2}[/.-]\d{1,2}[/.-]$")]
    private static partial Regex ShortDateBefore();

    [GeneratedRegex(@"^\s*(?:万|千|百|十|打|亿|k\b|thousand\b|hundred\b|dozen\b|million\b|m\b)", RegexOptions.IgnoreCase)]
    private static partial Regex UnitAfter();

    [GeneratedRegex(@"^\s*(?:off|discount)\b", RegexOptions.IgnoreCase)]
    private static partial Regex PercentOffAfter();

    [GeneratedRegex(@"[一三]刻|半|[零一二两三四五六七八九十百千万]+")]
    private static partial Regex ChineseNumber();

    [GeneratedRegex(@"[A-Za-z]+")]
    private static partial Regex EnglishWord();
}
