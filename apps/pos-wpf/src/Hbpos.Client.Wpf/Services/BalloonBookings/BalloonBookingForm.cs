using System.Text.RegularExpressions;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

/// <summary>姓名、电话、备注的校验、排版和屏幕键盘规则（纯逻辑，与大屏和服务端同一口径）。</summary>
public static partial class BalloonBookingForm
{
    public const int PhoneLength = 10;

    /// <summary>备注的常用短语：打印单是英文，所以不随界面语言变。</summary>
    public static IReadOnlyList<string> NotePhrases { get; } =
        ["Tie together", "Separate bunches", "Add weight", "Pink ribbon", "Blue ribbon", "Call when ready"];

    /// <summary>去掉首尾和连续空格，存成一行。</summary>
    public static string NormalizeSingleLine(string? value) =>
        Whitespace().Replace(value ?? string.Empty, " ").Trim();

    public static bool IsCustomerNameValid(string? value) =>
        NormalizeSingleLine(value).Length is > 0 and <= BalloonBookingContractConstants.MaximumCustomerNameLength;

    /// <summary>04 开头的 10 位手机号，或 02 / 03 / 07 / 08 开头的座机号。</summary>
    public static bool IsPhoneValid(string? value) => AustralianPhone().IsMatch(NormalizePhone(value));

    /// <summary>去空格、横线、括号、点，+61 换成 0。</summary>
    public static string NormalizePhone(string? value)
    {
        var compact = PhoneSeparators().Replace(value ?? string.Empty, string.Empty);
        return compact.StartsWith("+61", StringComparison.Ordinal) ? $"0{compact[3..]}" : compact;
    }

    /// <summary>显示和打印：0412 345 678 / 07 3456 7890。没填满时也按这个分段，边输边看得清。</summary>
    public static string FormatPhone(string? value)
    {
        var digits = NormalizePhone(value);
        var (first, second) = digits.StartsWith("04", StringComparison.Ordinal) ? (4, 7) : (2, 6);
        var parts = new[] { Slice(digits, 0, first), Slice(digits, first, second), Slice(digits, second, digits.Length) };
        return string.Join(' ', parts.Where(part => part.Length > 0));
    }

    /// <summary>键盘加一个字符：到长度上限就不再加；不允许开头空格和连续空格。</summary>
    public static string Append(string value, char character, int maximumLength)
    {
        if (value.Length >= maximumLength ||
            (character == ' ' && (value.Length == 0 || value[^1] == ' ')))
        {
            return value;
        }

        return value + character;
    }

    public static string Backspace(string value) => value.Length == 0 ? value : value[..^1];

    /// <summary>自动大写：姓名每个词首字母，备注只有句首。店员不用每次都点 Shift。</summary>
    public static bool ShouldCapitalizeNext(string value, bool isName) =>
        value.Length == 0 || (isName && value[^1] is (' ' or '\'' or '-'));

    /// <summary>点一下常用短语：加在后面，用逗号隔开；已经有了就不重复加，放不下就不加。</summary>
    public static string AppendNotePhrase(string note, string phrase)
    {
        var current = note.Trim().TrimEnd(',', '，').TrimEnd();
        if (current.Split(',').Any(part => string.Equals(part.Trim(), phrase, StringComparison.OrdinalIgnoreCase)))
        {
            return note;
        }

        var next = current.Length == 0 ? phrase : $"{current}, {phrase}";
        return next.Length <= BalloonBookingContractConstants.MaximumNoteLength ? next : note;
    }

    private static string Slice(string value, int start, int end) =>
        start >= value.Length ? string.Empty : value[start..Math.Min(end, value.Length)];

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();

    [GeneratedRegex(@"[\s\-().]")]
    private static partial Regex PhoneSeparators();

    [GeneratedRegex(@"^0[23478][0-9]{8}\z")]
    private static partial Regex AustralianPhone();
}
