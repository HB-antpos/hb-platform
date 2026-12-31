using System.Diagnostics;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Messages;
using Microsoft.Extensions.Options;
using Npgsql;

namespace BlazorApp.Chat.Translation;

/// <summary>
/// 中英翻译：看别人的消息、看群公告、翻自己正在打的字。只有员工点了翻译（或开着翻译打字）才会调，不自动翻全部消息。
/// 日志只记谁、字数、方向、用时和成没成功；原文、译文和 Claude 的报错正文都不能写进去。
/// </summary>
internal sealed class TranslationService(
    NpgsqlDataSource dataSource, ITranslator translator, TranslationCache cache, IOptions<ChatOptions> options,
    TimeProvider timeProvider, ILogger<TranslationService> logger)
    : IDisposable
{
    /// <summary>开着翻译时一次最多打这么多中文。App 的 translation.ts 里写着同一个数，要一起改。</summary>
    public const int MaxDraftLength = 500;

    /// <summary>边打字边等的人等不了太久。</summary>
    private static readonly TimeSpan DraftTimeout = TimeSpan.FromSeconds(6);

    /// <summary>别人的消息和公告最长 2000 字，翻出来要的时间也长。App 的请求 20 秒超时，这里要比它短。</summary>
    private static readonly TimeSpan ViewTimeout = TimeSpan.FromSeconds(15);

    /// <summary>这么快就报错的才值得自动再试；等了半天才失败的，再试只会让人等更久。</summary>
    private static readonly TimeSpan FastFailure = TimeSpan.FromSeconds(2);

    private static readonly TimeSpan RetryDelay = TimeSpan.FromMilliseconds(300);

    private readonly ChatOptions.TranslateOptions _options = options.Value.Translate;
    private readonly TranslationLimits _limits = new(options.Value.Translate.DailyLimit, timeProvider);

    public void Dispose() => _limits.Dispose();

    /// <summary>这个人能不能用翻译：总开关开着、填了密钥，并且他的店在试用名单里。</summary>
    public bool CanTranslate(ChatUser user) => _options.IsEnabledFor(user);

    /// <summary>翻译一条消息。原文由服务端自己取，App 只说哪个聊天、第几条：看不到的人就翻不到。</summary>
    public async Task<TranslationResult> TranslateMessageAsync(
        ChatUser user, Guid conversationId, long seq, TranslateRequest request, CancellationToken cancellationToken)
    {
        var target = RequireAllowed(user, request.Target);
        RequireNotTooFast(_limits.TryView(user.UserGuid));

        using var ticket = cache.Begin(conversationId, seq);
        MessageDto message;
        // 取完马上还掉数据库连接：等 Claude 的这几秒不能占着，连接一共只有 30 条。
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
            message = (await MessageStore.QueryAsync(
                    connection, user.UserGuid, "WHERE msg.conversation_id = $2 AND msg.seq = $3 AND msg.seq > $4",
                    // 打卡临时进群的人看不到进群之前的消息；私聊里自己删掉的也看不到。
                    [conversationId, seq, access.VisibleAfterSeq], cancellationToken))
                .SingleOrDefault() ?? throw ChatException.MessageNotFound();
            await access.RecordAdminViewAsync(connection, timeProvider.GetUtcNow(), cancellationToken);
        }

        if (message.RecalledAt != null)
        {
            throw ChatException.MessageNotFound();
        }

        if (message.Kind != MessageKinds.Text || message.Body is not { } body)
        {
            throw ChatException.Invalid("只能翻译文字消息");
        }

        if (ticket.Find(target) is { } kept)
        {
            return new TranslationResult(kept);
        }

        var text = await TranslateAsync(
            user, "消息", body, (message.Mentions ?? []).Select(person => person.DisplayName), target, ViewTimeout, cancellationToken);
        // 翻的时候消息被撤回了：和撤回以后再点一样，当作不存在。
        return ticket.TryKeep(target, text) ? new TranslationResult(text) : throw ChatException.MessageNotFound();
    }

    public async Task<TranslationResult> TranslateNoticeAsync(
        ChatUser user, Guid conversationId, TranslateRequest request, CancellationToken cancellationToken)
    {
        var target = RequireAllowed(user, request.Target);
        RequireNotTooFast(_limits.TryView(user.UserGuid));

        using var ticket = cache.Begin(conversationId, TranslationCache.NoticeSeq);
        Notice notice;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
            notice = (await connection.QueryAsync(
                    "SELECT notice, notice_updated_at FROM conversation WHERE id = $1 AND notice IS NOT NULL",
                    [conversationId],
                    reader => new Notice(reader.GetString(0), reader.GetNullable<DateTimeOffset>(1)),
                    cancellationToken))
                .SingleOrDefault() ?? throw ChatException.Invalid("这个群没有公告");
        }

        if (ticket.Find(target, notice.UpdatedAt) is { } kept)
        {
            return new TranslationResult(kept);
        }

        var text = await TranslateAsync(user, "群公告", notice.Text, [], target, ViewTimeout, cancellationToken);
        ticket.TryKeep(target, text, notice.UpdatedAt);
        return new TranslationResult(text);
    }

    /// <summary>翻译正在打的字。结果不留。不能在这个聊天里发言的人不给翻，不然被禁言的人还能拿它当翻译软件用。</summary>
    public async Task<TranslationResult> TranslateDraftAsync(
        ChatUser user, Guid conversationId, TranslateDraftRequest request, CancellationToken cancellationToken)
    {
        var target = RequireAllowed(user, request.Target);
        var text = ChatInput.Required(request.Text, MaxDraftLength, "要翻译的文字");
        var names = (request.MentionNames ?? []).Take(50).Select(name => ChatInput.Required(name, 100, "名字")).ToList();
        RequireNotTooFast(_limits.TryDraft(user.UserGuid));

        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
            access.RequireCanSend(timeProvider.GetUtcNow());
        }

        return new TranslationResult(await TranslateAsync(user, "草稿", text, names, target, DraftTimeout, cancellationToken));
    }

    private string RequireAllowed(ChatUser user, string? target) =>
        CanTranslate(user)
            ? TranslationTargets.Require(target)
            : throw new ChatException(StatusCodes.Status403Forbidden, ChatErrorCodes.TranslateNotAllowed, "翻译还没有开放");

    private static void RequireNotTooFast(bool allowed)
    {
        if (!allowed)
        {
            throw new ChatException(StatusCodes.Status429TooManyRequests, ChatErrorCodes.TooManyRequests, "翻译得太快了，请稍等几秒");
        }
    }

    /// <summary>最多问两次：很快就报错的、或者译文里少了 @名字和货号的，再来一次。两次加起来也不超过时限。</summary>
    private async Task<string> TranslateAsync(
        ChatUser user, string what, string text, IEnumerable<string> mentionNames, string target, TimeSpan timeout,
        CancellationToken cancellationToken)
    {
        var source = ProtectedText.Create(text, mentionNames);
        if (!source.HasWords)
        {
            // 只有货号、网址、数字或表情：没有东西可翻，原样返回，不花钱。
            return text;
        }

        if (!_limits.TryDaily(user.UserGuid))
        {
            throw new ChatException(
                StatusCodes.Status429TooManyRequests, ChatErrorCodes.TranslateLimit, "今天的翻译次数用完了，明天再试");
        }

        var stopwatch = Stopwatch.StartNew();
        var outcome = "已取消";
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        try
        {
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    if (source.Restore(await translator.TranslateAsync(source.Masked, target, deadline.Token)) is { } translated)
                    {
                        outcome = "成功";
                        return translated;
                    }

                    if (attempt > 1)
                    {
                        outcome = "译文里少了名字或货号";
                        throw Failed();
                    }
                }
                catch (TranslatorException ex) when (attempt == 1 && ex.IsTransient && stopwatch.Elapsed < FastFailure)
                {
                    await Task.Delay(RetryDelay, deadline.Token);
                }
            }
        }
        catch (TranslatorException ex)
        {
            outcome = ex.Message;
            throw Failed();
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            outcome = "超时";
            throw Failed();
        }
        finally
        {
            logger.LogInformation(
                "翻译{What}：{User}，{Length} 字，翻成 {Target}，{Elapsed} 毫秒，{Outcome}",
                what, user.UserGuid, text.Length, target, stopwatch.ElapsedMilliseconds, outcome);
        }
    }

    private static ChatException Failed() =>
        new(StatusCodes.Status503ServiceUnavailable, ChatErrorCodes.TranslateFailed, "没翻译成，请重试");

    private sealed record Notice(string Text, DateTimeOffset? UpdatedAt);
}
