using System.Text.Json;
using Anthropic;
using Anthropic.Exceptions;
using Anthropic.Models.Beta.Messages;

namespace BlazorApp.Chat.Translation;

// 这个文件、ProtectedText、TranslationGlossary、TranslationLimits 和 glossary.txt 也编进主后台，给邮件翻译用
// （见 BlazorApp.Api.csproj）。里面不能用到聊天的类型。

/// <summary>
/// 没翻成。<see cref="Exception.Message"/> 只写是哪一类问题，可以进日志；
/// 故意不带原来的异常：Claude 返回的报错正文里可能有聊天或邮件内容。
/// </summary>
internal sealed class TranslatorException(string reason, bool isTransient = false) : Exception(reason)
{
    /// <summary>对方太忙或网络断了一下，马上再试一次可能就好。</summary>
    public bool IsTransient { get; } = isTransient;
}

/// <summary>
/// 问 Claude 一次。System 是一直不变的要求，Claude 能缓存它；Prompt 是这一次要翻的东西；
/// Fields 是要 Claude 填哪几栏，每栏都是文字。
/// </summary>
internal sealed record ClaudeRequest(string ApiKey, string Model, string System, string Prompt, params string[] Fields);

/// <summary>
/// 通过官方 Anthropic SDK 问 Claude 一次，和主后台的看图翻译是同一个接口、同一个程序包。
/// 这里一行日志都不写：经过的全是聊天和邮件内容。
/// </summary>
internal static class ClaudeApi
{
    // 拒答兜底：被安全分类器误拦时由服务端换一个模型重跑。Haiku 没有这个功能，带上会报错。
    private const string ServerSideFallbackBeta = "server-side-fallback-2026-07-01";

    // 最长的是 2000 字的群公告和邮件，翻出来约 2000 token。撞到上限按没翻成处理，不返回半截。
    private const int MaxTokens = 4096;

    /// <returns>每一栏填了什么。</returns>
    /// <exception cref="TranslatorException">没问成，或者答得不完整。</exception>
    public static async Task<IReadOnlyDictionary<string, string>> AskAsync(
        HttpClient httpClient, ClaudeRequest request, CancellationToken cancellationToken)
    {
        // 重试由外面统一管，SDK 自己不重试，免得超过答应的时间。
        var client = new AnthropicClient { ApiKey = request.ApiKey, HttpClient = httpClient, MaxRetries = 0 };
        var parameters = new MessageCreateParams
        {
            Model = request.Model,
            MaxTokens = MaxTokens,
            Thinking = BuildThinking(request.Model),
            OutputConfig = new BetaOutputConfig
            {
                Effort = Effort.Low,
                Format = new BetaJsonOutputFormat { Schema = BuildSchema(request.Fields) },
            },
            System = new List<BetaTextBlockParam>
            {
                new() { Text = request.System, CacheControl = new BetaCacheControlEphemeral() },
            },
            Messages = [new BetaMessageParam { Role = Role.User, Content = request.Prompt }],
        };
        if (IsSonnet(request.Model))
        {
            parameters = parameters with { Betas = [ServerSideFallbackBeta], Fallbacks = new Default() };
        }

        try
        {
            return ReadResult(await client.Beta.Messages.Create(parameters, cancellationToken), request.Fields);
        }
        catch (Exception) when (cancellationToken.IsCancellationRequested)
        {
            throw new OperationCanceledException(cancellationToken);
        }
        catch (TranslatorException)
        {
            throw;
        }
        catch (AnthropicApiException ex)
        {
            var status = (int)ex.StatusCode;
            throw new TranslatorException($"Claude 返回 HTTP {status}", isTransient: status is 429 or >= 500);
        }
        catch (Exception ex)
        {
            throw new TranslatorException(
                $"连不上 Claude（{ex.GetType().Name}）", isTransient: ex is AnthropicIOException or HttpRequestException);
        }
    }

    /// <summary>
    /// 翻一句话不需要思考，按模型选「关思考」的写法（模型名是配置项，写错会 400），和主后台看图那段一致：
    /// Sonnet 5.5 用 between_tools；Haiku 5.5 用 disabled；其他模型不传，由 effort=low 控制。
    /// </summary>
    private static BetaThinkingConfigParam? BuildThinking(string model)
    {
        // 分开写，不合成一个条件表达式：那样 null 也会去走隐式转换，运行时报空引用。
        if (IsSonnet(model))
        {
            return new BetaThinkingConfigBetweenTools();
        }

        if (model.Contains("haiku", StringComparison.Ordinal))
        {
            return new BetaThinkingConfigDisabled();
        }

        return null;
    }

    private static bool IsSonnet(string model) => model.Contains("sonnet-5-5", StringComparison.Ordinal);

    private static Dictionary<string, JsonElement> BuildSchema(string[] fields) => new()
    {
        ["type"] = JsonSerializer.SerializeToElement("object"),
        ["properties"] = JsonSerializer.SerializeToElement(fields.ToDictionary(field => field, _ => new { type = "string" })),
        ["required"] = JsonSerializer.SerializeToElement(fields),
        ["additionalProperties"] = JsonSerializer.SerializeToElement(false),
    };

    private static Dictionary<string, string> ReadResult(BetaMessage response, string[] fields)
    {
        // 先看为什么停下：拒答或被截断时，内容不能当译文用。
        var stopReason = response.StopReason?.Raw();
        if (stopReason != "end_turn")
        {
            throw new TranslatorException(stopReason switch
            {
                "refusal" => "Claude 拒绝翻译",
                "max_tokens" => "译文太长被截断",
                _ => "Claude 没有正常结束",
            });
        }

        var json = string.Concat(response.Content.Select(block => block.TryPickText(out var content) ? content.Text : ""));
        try
        {
            using var document = JsonDocument.Parse(json);
            return fields.ToDictionary(field => field, field => document.RootElement.GetProperty(field).GetString() ?? "");
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or KeyNotFoundException)
        {
            // 解析失败的异常里可能带着译文的片段，不往外带。
            throw new TranslatorException("Claude 返回的格式不对");
        }
    }
}
