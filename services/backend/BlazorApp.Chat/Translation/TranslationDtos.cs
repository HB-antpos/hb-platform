namespace BlazorApp.Chat.Translation;

/// <summary>翻成哪种语言。只有中英两种。</summary>
public static class TranslationTargets
{
    public const string Chinese = "zh";
    public const string English = "en";

    public static string Require(string? value) =>
        value is Chinese or English ? value : throw ChatException.Invalid("翻译的目标语言不对");
}

/// <param name="Target">见 <see cref="TranslationTargets"/>。</param>
public sealed record TranslateRequest(string? Target);

/// <param name="Text">正在打的字，还没发出去。</param>
/// <param name="Target">见 <see cref="TranslationTargets"/>。</param>
/// <param name="MentionNames">文字里 @ 了哪些人（不带 @）。名字不翻，也不发给外部。</param>
public sealed record TranslateDraftRequest(string? Text, string? Target, IReadOnlyList<string>? MentionNames);

public sealed record TranslationResult(string Text);
