namespace BlazorApp.Chat;

/// <summary>检查 App 传来的文字。</summary>
internal static class ChatInput
{
    /// <summary>必填、去掉首尾空白、限长。空字符（\0）PostgreSQL 存不了，也一起挡掉。</summary>
    public static string Required(string? value, int maxLength, string label)
    {
        var text = value?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            throw ChatException.Invalid($"{label}不能为空");
        }

        return text.Length <= maxLength && !text.Contains('\0')
            ? text
            : throw ChatException.Invalid($"{label}最长 {maxLength} 个字");
    }

    /// <summary>可以不填；空白当作没填。</summary>
    public static string? Optional(string? value, int maxLength, string label) =>
        string.IsNullOrWhiteSpace(value) ? null : Required(value, maxLength, label);

    public static string[] UserGuids(IReadOnlyList<string>? values, int max)
    {
        var guids = (values ?? []).Select(value => Required(value, 100, "账号编号")).Distinct(StringComparer.Ordinal).ToArray();
        return guids.Length <= max ? guids : throw ChatException.Invalid($"一次最多选 {max} 人");
    }
}
