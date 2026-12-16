using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>
/// 假的 Claude 接口，换在最底层：请求照样由官方 SDK 序列化、报错照样由 SDK 转换，不连外网。
/// 默认把收到的文字前面加上「译：」原样退回。
/// </summary>
internal sealed class FakeClaude : HttpMessageHandler
{
    public const string ApiKey = "sk-ant-test-0123456789";

    // 中文不转成 \uXXXX：不然报错正文漏进日志时，按原文去搜是搜不到的，那条测试就白写了。
    private static readonly JsonSerializerOptions PlainText = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>收到的请求：请求体、密钥、beta 开关。</summary>
    public ConcurrentQueue<(JsonElement Body, string? Key, string? Beta)> Requests { get; } = new();

    /// <summary>收到要翻的文字，返回什么。测试可以换成报错或者卡住。</summary>
    public Func<string, CancellationToken, Task<HttpResponseMessage>> OnTranslate { get; set; } =
        (text, _) => Task.FromResult(Reply("译：" + text));

    /// <summary>收到过的文字，已经去掉外面那层标签。</summary>
    public IReadOnlyList<string> Texts => Requests.Select(request => TextOf(request.Body)).ToList();

    public static HttpResponseMessage Reply(string translation, string stopReason = "end_turn") =>
        ReplyRaw(JsonSerializer.Serialize(new { translation }, PlainText), stopReason);

    public static HttpResponseMessage ReplyRaw(string content, string stopReason = "end_turn") => Json(HttpStatusCode.OK, new
    {
        id = "msg_1", type = "message", role = "assistant", model = "claude-sonnet-5-5",
        content = new[] { new { type = "text", text = content } },
        stop_reason = stopReason, stop_sequence = (string?)null,
        usage = new { input_tokens = 10, output_tokens = 5 },
    });

    public static HttpResponseMessage Error(HttpStatusCode status, string message) =>
        Json(status, new { type = "error", error = new { type = "invalid_request_error", message } });

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = JsonSerializer.Deserialize<JsonElement>(await request.Content!.ReadAsStringAsync(cancellationToken));
        Requests.Enqueue((body, Header(request, "x-api-key"), Header(request, "anthropic-beta")));
        return await OnTranslate(TextOf(body), cancellationToken);
    }

    private static string TextOf(JsonElement body)
    {
        var content = body.GetProperty("messages")[0].GetProperty("content");
        var text = content.ValueKind == JsonValueKind.String ? content.GetString()! : content[0].GetProperty("text").GetString()!;
        const string open = "<message>\n";
        return text[(text.IndexOf(open, StringComparison.Ordinal) + open.Length)..text.LastIndexOf("\n</message>", StringComparison.Ordinal)];
    }

    private static string? Header(HttpRequestMessage request, string name) =>
        request.Headers.TryGetValues(name, out var values) ? string.Join(',', values) : null;

    private static HttpResponseMessage Json(HttpStatusCode status, object body) =>
        new(status) { Content = new StringContent(JsonSerializer.Serialize(body, PlainText), Encoding.UTF8, "application/json") };
}

/// <summary>收下服务写的全部日志，不分类别和级别，用来核对里面没有聊天内容。</summary>
internal sealed class LogCollector : ILoggerProvider
{
    private readonly ConcurrentQueue<string> _lines = new();

    public string Text => string.Join('\n', _lines);

    public ILogger CreateLogger(string categoryName) => new Collector(_lines, categoryName);

    public void Dispose()
    {
    }

    private sealed class Collector(ConcurrentQueue<string> lines, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            lines.Enqueue($"{logLevel} {category} {formatter(state, exception)} {exception}");
    }
}
