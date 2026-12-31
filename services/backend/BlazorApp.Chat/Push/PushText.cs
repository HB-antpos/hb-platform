using System.Text.Json;
using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Push;

/// <summary>推送正文。直接显示消息内容（用户已定），不带价格。</summary>
internal static class PushText
{
    public const int MaxLength = 100;

    public static string ForMessage(string senderName, string kind, string? body, string? payload, bool mentioned) =>
        Shorten($"{senderName}{(mentioned ? " 提到了你" : "")}：{Summarize(kind, body, payload)}");

    /// <summary>私聊：标题已经是发消息的人，正文不再写一遍名字。</summary>
    public static string ForDirect(string kind, string? body, string? payload) => Shorten(Summarize(kind, body, payload));

    public static string ForNotice(string notice) => Shorten($"群公告：{OneLine(notice)}");

    private static string Summarize(string kind, string? body, string? payload)
    {
        using var json = payload == null ? null : JsonDocument.Parse(payload);
        return kind switch
        {
            MessageKinds.Image => "[图片]",
            MessageKinds.Voice => $"[语音 {Math.Max(1, (json!.RootElement.GetProperty("durationMs").GetInt32() + 500) / 1000)} 秒]",
            MessageKinds.File => $"[文件] {OneLine(json!.RootElement.GetProperty("name").GetString()!)}",
            MessageKinds.Product => $"[商品] {OneLine(json!.RootElement.GetProperty("name").GetString()!)}",
            MessageKinds.Order => "[订货单]",
            _ => OneLine(body ?? ""),
        };
    }

    private static string OneLine(string text) =>
        string.Join(' ', text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

    private static string Shorten(string text)
    {
        if (text.Length <= MaxLength)
        {
            return text;
        }

        // 表情符号占两个 char，从中间切开会变成乱码。
        var end = MaxLength - 1;
        return (char.IsHighSurrogate(text[end - 1]) ? text[..(end - 1)] : text[..end]) + "…";
    }
}
