using System.Diagnostics;
using System.Text.RegularExpressions;
using BlazorApp.Api.Data;
using BlazorApp.Chat.Translation;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Features.Mail;

public interface IMailTranslationService
{
    /// <summary>看信：把一封信里的一段翻成中文或英文。</summary>
    Task<ApiResponse<MailTranslationDto>> TranslateAsync(
        MailActor actor, string? accountId, MailTranslationRequest? request, CancellationToken ct);

    /// <summary>写信：把要说的中文写成一封完整的英文信。</summary>
    Task<ApiResponse<MailDraftTranslationDto>> TranslateDraftAsync(
        MailActor actor, string? accountId, MailDraftTranslationRequest? request, CancellationToken ct);
}

/// <summary>
/// 邮件中英翻译。只有点了翻译、或者开着「打中文，发英文」写信才会调，不自动翻收件箱。
/// 译文和原文都不进数据库；日志只记谁、哪个邮箱、字数、方向、用时和成没成功，
/// 原文、译文、主题、提醒的数字和 Claude 的报错正文都不能写进去。
/// </summary>
internal sealed partial class MailTranslationService : IMailTranslationService
{
    /// <summary>正文一次最多翻这么多字符。App 按约 2000 字符切开，这里留一点余地。</summary>
    internal const int MaxTextLength = 3_000;

    /// <summary>写信时中文最多这么多字。App 的 mail/translation.ts 里写着同一个数，要一起改。</summary>
    internal const int MaxDraftLength = 2_000;

    internal const int MaxSubjectLength = 300;

    /// <summary>原信只用来定称呼和语气，多了没用，也多花钱、多发出去。</summary>
    internal const int MaxOriginalLength = 3_000;

    private static readonly TimeSpan ViewTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan DraftTimeout = TimeSpan.FromSeconds(12);

    /// <summary>这么快就报错的才值得自动再试；等了半天才失败的，再试只会让人等更久。</summary>
    private static readonly TimeSpan FastFailure = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan RetryDelay = TimeSpan.FromMilliseconds(300);

    private readonly ISqlSugarClient _db;
    private readonly HttpClient _httpClient;
    private readonly MailOptions _options;
    private readonly TranslationLimits _limits;
    private readonly ILogger<MailTranslationService> _logger;

    public MailTranslationService(
        SqlSugarContext context, HttpClient httpClient, IOptions<MailOptions> options, TranslationLimits limits,
        ILogger<MailTranslationService> logger)
        : this(context.Db, httpClient, options, limits, logger) { }

    internal MailTranslationService(
        ISqlSugarClient db, HttpClient httpClient, IOptions<MailOptions> options, TranslationLimits limits,
        ILogger<MailTranslationService> logger)
    {
        _db = db;
        _httpClient = httpClient;
        _options = options.Value;
        _limits = limits;
        _logger = logger;
    }

    public async Task<ApiResponse<MailTranslationDto>> TranslateAsync(
        MailActor actor, string? accountId, MailTranslationRequest? request, CancellationToken ct)
    {
        var (account, error) = await FindTranslatableAsync<MailTranslationDto>(actor, accountId, ct);
        if (account is null) return error!;
        var subject = request?.Subject?.Trim() ?? string.Empty;
        var text = request?.Text?.Trim() ?? string.Empty;
        if (request?.Target is not ("zh" or "en") || text.Length is 0 or > MaxTextLength || subject.Length > MaxSubjectLength)
        {
            return Fail<MailTranslationDto>("要翻译的内容不对", MailErrorCodes.InvalidRequest);
        }

        if (!_limits.TryView(actor.UserGuid)) return TooFast<MailTranslationDto>();

        // 只有数字、货号或网址：没有东西可翻，原样返回，不花钱。
        if (!ProtectedText.Create(text, []).HasWords) return ApiResponse<MailTranslationDto>.OK(new MailTranslationDto(subject, text, []));

        // 主题和正文一起换代号，编号才不会重复。
        var source = ProtectedText.Create($"<subject>{subject}</subject>\n<email>\n{text}\n</email>", []);
        var language = request.Target == "zh" ? "Simplified Chinese" : "Australian English";
        return await AskAsync<MailTranslationDto>(
            new Job("看信", actor, account, request.Target, text.Length, ViewTimeout),
            MailPrompts.View, $"Translate into {language}:\n{source.Masked}", [MailPrompts.Subject, MailPrompts.Translation],
            fields =>
            {
                if (source.Restore(fields, out var lost) is not [var newSubject, { Length: > 0 } newText]) return null;
                var missing = Missing(source, lost, fields, newSubject, newText);
                return new Draft<MailTranslationDto>(
                    new MailTranslationDto(subject.Length == 0 ? string.Empty : newSubject, newText, missing), missing.Count);
            },
            ct);
    }

    public async Task<ApiResponse<MailDraftTranslationDto>> TranslateDraftAsync(
        MailActor actor, string? accountId, MailDraftTranslationRequest? request, CancellationToken ct)
    {
        var (account, error) = await FindTranslatableAsync<MailDraftTranslationDto>(actor, accountId, ct);
        if (account is null) return error!;
        var text = request?.Text?.Trim() ?? string.Empty;
        var subject = request?.Subject?.Trim() ?? string.Empty;
        var original = request?.Original?.Trim() ?? string.Empty;
        if (text.Length is 0 or > MaxDraftLength || subject.Length > MaxSubjectLength)
        {
            return Fail<MailDraftTranslationDto>("要翻译的内容不对", MailErrorCodes.InvalidRequest);
        }

        if (!_limits.TryDraft(actor.UserGuid)) return TooFast<MailDraftTranslationDto>();

        var source = ProtectedText.Create($"<subject>{subject}</subject>\n<notes>\n{text}\n</notes>", []);
        // 原信里的货号、账号、电话直接盖掉：只是参考，译文里不该出现。
        var reference = original.Length == 0
            ? "<original></original>"
            : $"<original>\n{ProtectedText.Redact(original.Length > MaxOriginalLength ? original[..MaxOriginalLength] : original)}\n</original>";
        var signature = await BuildSignatureAsync(actor, account, ct);
        return await AskAsync<MailDraftTranslationDto>(
            new Job("写信", actor, account, "en", text.Length, DraftTimeout),
            MailPrompts.Write, $"{source.Masked}\n{reference}",
            [MailPrompts.Subject, MailPrompts.Greeting, MailPrompts.Body, MailPrompts.Closing, MailPrompts.Signature],
            fields =>
            {
                if (source.Restore(fields, out var lost) is not [var newSubject, var greeting, { Length: > 0 } body, var closing, var ownName])
                {
                    return null;
                }

                var letter = Assemble(greeting, body, closing, ownName.Length > 0 ? ownName : signature);
                var missing = Missing(source, lost, fields, newSubject, letter);
                var extra = MailNumberCheck.NotIn(PlainText(fields), ProtectedText.WithoutMarkers(source.Masked));
                return new Draft<MailDraftTranslationDto>(
                    new MailDraftTranslationDto(subject.Length == 0 ? string.Empty : newSubject, letter, missing, extra),
                    missing.Count + extra.Count);
            },
            ct);
    }

    private async Task<(MailAccount? Account, ApiResponse<T>? Error)> FindTranslatableAsync<T>(
        MailActor actor, string? accountId, CancellationToken ct)
    {
        if (!_options.Enabled) return (null, Fail<T>("邮件功能未开启", MailErrorCodes.Disabled));
        var account = await MailService.FindAccessibleAsync(_db, actor, accountId, ct);
        if (account is null) return (null, Fail<T>("邮箱不存在", MailErrorCodes.NotFound));
        return _options.Translation.IsEnabledFor(actor, account.Address)
            ? (account, null)
            : (null, Fail<T>("翻译还没有开放", MailErrorCodes.TranslateNotAllowed));
    }

    /// <summary>名字加分店名，由程序来拼，不让 Claude 写：它可能写错，也可能抄成对方的名字。</summary>
    private async Task<string> BuildSignatureAsync(MailActor actor, MailAccount account, CancellationToken ct)
    {
        const string company = "Hot Bargain";
        var shop = company;
        if (account.StoreCode is { } storeCode
            && await _db.Queryable<Store>().FirstAsync(s => s.StoreCode == storeCode && !s.IsDeleted, ct) is { } store)
        {
            var brand = string.IsNullOrWhiteSpace(store.BrandName) ? company : store.BrandName.Trim();
            var name = store.StoreName.Trim();
            shop = name.StartsWith(brand, StringComparison.OrdinalIgnoreCase) ? name : $"{brand} {name}".Trim();
        }

        // 英文信里不落中文名，只写店名。
        var person = actor.DisplayName.Trim();
        return person.Length == 0 || Han().IsMatch(person) ? shop : $"{person}\n{shop}";
    }

    private static string Assemble(string greeting, string body, string closing, string signature) =>
        $"{(greeting.Length == 0 ? "Hi," : greeting)}\n\n{body}\n\n{(closing.Length == 0 ? "Kind regards," : closing)}\n{signature}";

    /// <summary>原文里有、译文里找不到的货号和数字。同一个货号写了两次、译文里合成一次的不算少。</summary>
    private static List<string> Missing(ProtectedText source, IReadOnlyList<string> lost, IReadOnlyList<string> fields, params string[] restored) =>
        lost.Where(word => !restored.Any(text => text.Contains(word, StringComparison.Ordinal)))
            .Concat(MailNumberCheck.NotIn(ProtectedText.WithoutMarkers(source.Masked), PlainText(fields)))
            .ToList();

    /// <summary>代号 [[1]] 里的数字不是正文里的数字，核对之前去掉。</summary>
    private static string PlainText(IReadOnlyList<string> fields) => ProtectedText.WithoutMarkers(string.Join('\n', fields));

    /// <summary>翻出来的一份。Problems 是有几处数字对不上。</summary>
    private sealed record Draft<T>(T Result, int Problems);

    private sealed record Job(string What, MailActor Actor, MailAccount Account, string Target, int Length, TimeSpan Timeout);

    /// <summary>
    /// 最多问两次：很快就报错的、格式不对的、数字对不上的，再来一次。两次加起来也不超过时限。
    /// 第二次还是对不上（或者第二次没翻成），就用错处少的那一份，由 App 标黄让人看。
    /// </summary>
    private async Task<ApiResponse<T>> AskAsync<T>(
        Job job, string system, string prompt, string[] fields, Func<IReadOnlyList<string>, Draft<T>?> read, CancellationToken ct)
    {
        if (!_limits.TryDaily(job.Actor.UserGuid))
        {
            return Fail<T>("今天的翻译次数用完了，明天再试", MailErrorCodes.TranslateLimit);
        }

        var request = new ClaudeRequest(_options.Translation.ApiKey!, _options.Translation.Model, system, prompt, fields);
        var stopwatch = Stopwatch.StartNew();
        var outcome = "已取消";
        Draft<T>? best = null;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(job.Timeout);
        try
        {
            for (var attempt = 1; attempt <= 2 && best is not { Problems: 0 }; attempt++)
            {
                // 已经有一份能用的、时间又过了一半：重翻多半来不及，别让人白等。
                if (best is not null && stopwatch.Elapsed > job.Timeout / 2) break;
                try
                {
                    var answer = await ClaudeApi.AskAsync(_httpClient, request, deadline.Token);
                    var draft = read(fields.Select(field => answer[field]).ToList());
                    if (draft is not null && (best is null || draft.Problems < best.Problems)) best = draft;
                    outcome = best is null ? "译文不完整" : best.Problems == 0 ? "成功" : $"成功，{best.Problems} 处数字对不上";
                }
                catch (TranslatorException ex) when (attempt == 1 && ex.IsTransient && stopwatch.Elapsed < FastFailure)
                {
                    await Task.Delay(RetryDelay, deadline.Token);
                }
            }
        }
        catch (TranslatorException ex)
        {
            if (best is null) outcome = ex.Message;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            if (best is null) outcome = "超时";
        }
        finally
        {
            _logger.LogInformation(
                "邮件翻译（{What}）：{User}，邮箱 {AccountId}，{Length} 字，翻成 {Target}，{Elapsed} 毫秒，{Outcome}",
                job.What, job.Actor.UserGuid, job.Account.Id, job.Length, job.Target, stopwatch.ElapsedMilliseconds, outcome);
        }

        return best is null ? Fail<T>("没翻译成，请重试", MailErrorCodes.TranslateFailed) : ApiResponse<T>.OK(best.Result);
    }

    private static ApiResponse<T> TooFast<T>() => Fail<T>("翻译得太快了，请稍等几秒", MailErrorCodes.RateLimited);

    private static ApiResponse<T> Fail<T>(string message, string code) => ApiResponse<T>.Error(message, code);

    [GeneratedRegex(@"\p{IsCJKUnifiedIdeographs}")]
    private static partial Regex Han();
}
