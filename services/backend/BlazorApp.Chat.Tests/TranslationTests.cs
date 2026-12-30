using System.Net;
using System.Text.Json;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Tests.Infrastructure;
using BlazorApp.Chat.Translation;

namespace BlazorApp.Chat.Tests;

/// <summary>中英翻译：谁能翻什么、内存里留多久、限流、失败时怎么办，以及日志里一个字都不能有。</summary>
public sealed class TranslationTests
{
    private static readonly (string, string)[] Enabled =
        [("Chat:Translate:Enabled", "true"), ("Chat:Translate:ApiKey", FakeClaude.ApiKey), ("Chat:Translate:AdminOnly", "false")];

    private static Task<ChatScenario> StartAsync(params (string, string)[] more) => ChatScenario.StartAsync([.. Enabled, .. more]);

    // ------------------------------------------------------------------ 开关

    [Fact]
    public async Task 默认关着_没填密钥也等于关着_试用名单只开给那几家店()
    {
        await using (var off = await ChatScenario.StartAsync(("Chat:Translate:ApiKey", FakeClaude.ApiKey)))
        {
            var group = await off.CreateStoreGroupAsync("liam");
            Assert.False(await CanTranslateAsync(off, "liam"));
            await off.As("liam").FailAsync(
                HttpMethod.Post, $"conversations/{group}/draft-translation", Draft("收到"),
                HttpStatusCode.Forbidden, ChatErrorCodes.TranslateNotAllowed);
            Assert.Empty(off.App.Claude.Requests);
        }

        await using (var noKey = await ChatScenario.StartAsync(("Chat:Translate:Enabled", "true")))
        {
            Assert.False(await CanTranslateAsync(noKey, "liam"));
            Assert.Contains("没有填密钥", noKey.App.Logs.Text);
        }

        await using var pilot = await StartAsync(("Chat:Translate:StoreCodes", "1002, 1099"));
        Assert.False(await CanTranslateAsync(pilot, "liam"));
        Assert.True(await CanTranslateAsync(pilot, "zoe"));
        Assert.Contains("翻译：只开 1002, 1099，模型 claude-sonnet-5-5", pilot.App.Logs.Text);
        Assert.DoesNotContain(FakeClaude.ApiKey, pilot.App.Logs.Text);
    }

    [Fact]
    public async Task 不配就只给管理员用_店长和单独授了群聊管理权限的人都不行()
    {
        await using var scenario = await ChatScenario.StartAsync(
            ("Chat:Translate:Enabled", "true"), ("Chat:Translate:ApiKey", FakeClaude.ApiKey),
            // 只给管理员时不看分店：总部的人没挂分店，也要能用。
            ("Chat:Translate:StoreCodes", "1001"));
        var chatAdmin = ChatScenario.User("wei", "Wei", ["1001"], ["Chat.Use", "Chat.Admin"], 80);
        await scenario.SyncAsync(ChatScenario.DefaultDirectory with { Users = [.. ChatScenario.DefaultDirectory.Users, chatAdmin] });
        var group = await scenario.CreateStoreGroupAsync("hq", "mia", "liam", "wei");

        Assert.True(await CanTranslateAsync(scenario, "hq"));
        await scenario.As("hq").PostAsync($"conversations/{group}/draft-translation", Draft("收到"));
        Assert.Single(scenario.App.Claude.Requests);
        foreach (var other in new[] { "mia", "liam", "wei" })
        {
            Assert.False(await CanTranslateAsync(scenario, other));
            await scenario.As(other).FailAsync(
                HttpMethod.Post, $"conversations/{group}/draft-translation", Draft("收到"),
                HttpStatusCode.Forbidden, ChatErrorCodes.TranslateNotAllowed);
        }

        Assert.Single(scenario.App.Claude.Requests);
        Assert.Contains("翻译：只给管理员用，模型 claude-sonnet-5-5", scenario.App.Logs.Text);
    }

    // ------------------------------------------------------------------ 看别人的消息

    [Fact]
    public async Task 翻译一条消息_原文由服务端取_名字和货号不发出去_翻过的不再问()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        var said = await scenario.As("mia").SayAsync(group, "@Liam HB168 的价签贴错了", mentions: new[] { "liam" });
        var path = MessagePath(group, said);

        Assert.Equal("译：@Liam HB168 的价签贴错了", await TranslateAsync(scenario, "liam", path, "en"));
        // 别人再点同一条，从内存里拿；换一个方向要重新翻。
        Assert.Equal("译：@Liam HB168 的价签贴错了", await TranslateAsync(scenario, "ava", path, "en"));
        Assert.Equal(["[[1]] [[2]] 的价签贴错了"], scenario.App.Claude.Texts);
        await TranslateAsync(scenario, "ava", path, "zh");
        Assert.Equal(2, scenario.App.Claude.Requests.Count);
    }

    [Fact]
    public async Task 看不到的翻不了_非文字和撤回的也翻不了()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var said = await scenario.As("liam").SayAsync(group, "后仓的灯坏了");
        var body = new { target = "en" };

        // 不在群里的人，和不存在的群报一样的错。
        await scenario.As("zoe").FailAsync(
            HttpMethod.Post, MessagePath(group, said), body, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages/999/translation", body, HttpStatusCode.NotFound, ChatErrorCodes.MessageNotFound);
        // 第 1 条是「某某创建了群聊」。
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages/1/translation", body,
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, MessagePath(group, said), new { target = "fr" }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        Assert.Empty(scenario.App.Claude.Requests);

        // 总部能看这个群，所以也能翻；和看消息一样留一条记录。
        await TranslateAsync(scenario, "hq", MessagePath(group, said), "en");
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>(
            "SELECT count(*) FROM audit_log WHERE action = 'admin_viewed' AND actor_guid = 'hq'"));

        await scenario.As("liam").PostAsync($"messages/{said.GetProperty("id").GetString()}/recall");
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, MessagePath(group, said), body, HttpStatusCode.NotFound, ChatErrorCodes.MessageNotFound);
    }

    [Fact]
    public async Task 打卡临时进群的人_翻不了进群之前的消息()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var before = await scenario.As("mia").SayAsync(group, "以前说的话");
        await scenario.Database.ExecuteAsync(
            $"UPDATE conversation_member SET visible_after_seq = {before.GetProperty("seq").GetInt64()} WHERE user_guid = 'liam'");
        var after = await scenario.As("mia").SayAsync(group, "后来说的话");

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, MessagePath(group, before), new { target = "en" }, HttpStatusCode.NotFound, ChatErrorCodes.MessageNotFound);
        Assert.Equal("译：后来说的话", await TranslateAsync(scenario, "liam", MessagePath(group, after), "en"));
    }

    [Fact]
    public async Task 私聊只有那两个人能翻_总部也不行()
    {
        await using var scenario = await StartAsync(("Chat:Direct:Enabled", "true"));
        var direct = (await scenario.As("liam").PostAsync("direct", new { userGuid = "ava" }))
            .GetProperty("conversation").GetProperty("id").GetString()!;
        var said = await scenario.As("liam").SayAsync(direct, "周六能换班吗？");

        Assert.Equal("译：周六能换班吗？", await TranslateAsync(scenario, "ava", MessagePath(direct, said), "en"));
        await scenario.As("hq").FailAsync(
            HttpMethod.Post, MessagePath(direct, said), new { target = "en" }, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
    }

    [Fact]
    public async Task 正在翻的时候撤回_译文不返回也不留()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var said = await scenario.As("liam").SayAsync(group, "说错话了");
        var (asked, release) = (new TaskCompletionSource(), new TaskCompletionSource());
        scenario.App.Claude.OnTranslate = async (text, _) =>
        {
            asked.SetResult();
            await release.Task;
            return FakeClaude.Reply("译：" + text);
        };

        var translating = scenario.As("mia").FailAsync(
            HttpMethod.Post, MessagePath(group, said), new { target = "en" }, HttpStatusCode.NotFound, ChatErrorCodes.MessageNotFound);
        await asked.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await scenario.As("liam").PostAsync($"messages/{said.GetProperty("id").GetString()}/recall");
        release.SetResult();
        await translating;
    }

    [Fact]
    public void 内存里的译文_24小时后作废_公告改过也作废_撤回两个方向都清()
    {
        var time = new ManualTimeProvider(DateTimeOffset.Parse("2026-12-16T00:00:00Z"));
        using var cache = new TranslationCache(time);
        var id = Guid.NewGuid();
        using var ticket = cache.Begin(id, 5);
        Assert.True(ticket.TryKeep("en", "hello"));
        Assert.True(ticket.TryKeep("zh", "你好"));

        time.Now += TimeSpan.FromHours(23);
        Assert.Equal("hello", ticket.Find("en"));
        time.Now += TimeSpan.FromHours(2);
        Assert.Null(ticket.Find("en"));

        Assert.True(ticket.TryKeep("en", "notice", time.Now));
        Assert.Equal("notice", ticket.Find("en", time.Now));
        Assert.Null(ticket.Find("en", time.Now.AddMinutes(1)));

        Assert.True(ticket.TryKeep("zh", "你好"));
        cache.Forget(id, 5);
        Assert.Null(ticket.Find("zh"));
        Assert.False(ticket.TryKeep("zh", "你好"));
        // 别的消息不受影响。
        using var other = cache.Begin(id, 6);
        Assert.True(other.TryKeep("zh", "你好"));
    }

    // ------------------------------------------------------------------ 群公告

    [Fact]
    public async Task 群公告_翻过的不再问_改过就重新翻_没有公告报错()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var path = $"conversations/{group}/notice/translation";
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, path, new { target = "en" }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);

        await scenario.As("mia").PatchAsync($"conversations/{group}", new { notice = "周五盘点\n\n请提前半小时到" });
        Assert.Equal("译：周五盘点\n\n请提前半小时到", await TranslateAsync(scenario, "liam", path, "en"));
        await TranslateAsync(scenario, "mia", path, "en");
        Assert.Single(scenario.App.Claude.Requests);

        await scenario.As("mia").PatchAsync($"conversations/{group}", new { notice = "改到周六" });
        Assert.Equal("译：改到周六", await TranslateAsync(scenario, "liam", path, "en"));
    }

    // ------------------------------------------------------------------ 自己要发的

    [Fact]
    public async Task 草稿_名字不发出去_不留在内存_不能发言的人不给翻()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var path = $"conversations/{group}/draft-translation";

        Assert.Equal("译：@Mia 我晚点到", await TextAsync(scenario, "liam", path, Draft("@Mia 我晚点到", "Mia")));
        await scenario.As("liam").PostAsync(path, Draft("@Mia 我晚点到", "Mia"));
        Assert.Equal(["[[1]] 我晚点到", "[[1]] 我晚点到"], scenario.App.Claude.Texts);

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, path, Draft(new string('长', 501)), HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        await scenario.As("mia").PutAsync($"conversations/{group}/members/liam/mute", new { duration = "1h" });
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, path, Draft("收到"), HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);
        // 总部不在群里：能看，但不能在里面发言，所以草稿不给翻。
        await scenario.As("hq").FailAsync(
            HttpMethod.Post, path, Draft("收到"), HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        Assert.Equal(2, scenario.App.Claude.Requests.Count);
    }

    [Fact]
    public async Task 没有能翻的字_原样返回_不问Claude()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("liam");

        foreach (var text in new[] { "HB168-2 176203 👍", "https://hotbargain.vip/a?b=1", "@Liam 12.50！" })
        {
            Assert.Equal(text, await TextAsync(scenario, "liam", $"conversations/{group}/draft-translation", Draft(text, "Liam")));
        }

        Assert.Empty(scenario.App.Claude.Requests);
    }

    // ------------------------------------------------------------------ 没翻成

    [Fact]
    public async Task 译文里少了货号_自动再翻一次_还不对算没翻成()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("liam");
        var path = $"conversations/{group}/draft-translation";
        var replies = new Queue<string>(["It is wrong", "[[1]] is wrong", "It is wrong", "[[1]] and [[2]] are wrong"]);
        scenario.App.Claude.OnTranslate = (_, _) => Task.FromResult(FakeClaude.Reply(replies.Dequeue()));

        Assert.Equal("HB168 is wrong", await TextAsync(scenario, "liam", path, Draft("HB168 错了")));
        await FailDraftAsync(scenario, path, "HB168 错了");
        Assert.Equal(4, scenario.App.Claude.Requests.Count);
    }

    [Fact]
    public async Task 对方太忙自动再试一次_请求不对和拒绝翻译的不试()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("liam");
        var path = $"conversations/{group}/draft-translation";
        var claude = scenario.App.Claude;

        var busy = true;
        claude.OnTranslate = (_, _) =>
        {
            var reply = busy ? FakeClaude.Error((HttpStatusCode)529, "Overloaded") : FakeClaude.Reply("Got it");
            busy = false;
            return Task.FromResult(reply);
        };
        Assert.Equal("Got it", await TextAsync(scenario, "liam", path, Draft("收到")));
        Assert.Equal(2, claude.Requests.Count);

        foreach (var reply in new Func<HttpResponseMessage>[]
        {
            () => FakeClaude.Error(HttpStatusCode.BadRequest, "bad"),
            () => FakeClaude.Error(HttpStatusCode.Unauthorized, "bad key"),
            () => FakeClaude.Reply("", "refusal"),
            () => FakeClaude.Reply("Got", "max_tokens"),
            () => FakeClaude.ReplyRaw("Got it"),
            () => FakeClaude.ReplyRaw("""{"translation":null}"""),
            () => FakeClaude.Reply("  "),
        })
        {
            claude.Requests.Clear();
            claude.OnTranslate = (_, _) => Task.FromResult(reply());
            await FailDraftAsync(scenario, path, "收到");
            Assert.Single(claude.Requests);
        }
    }

    [Fact]
    public async Task 超过6秒算没翻成()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("liam");
        scenario.App.Claude.OnTranslate = async (_, token) =>
        {
            await Task.Delay(Timeout.Infinite, token);
            return FakeClaude.Reply("");
        };

        var started = DateTime.UtcNow;
        await FailDraftAsync(scenario, $"conversations/{group}/draft-translation", "收到");
        Assert.InRange((DateTime.UtcNow - started).TotalSeconds, 5, 10);
        Assert.Contains("超时", scenario.App.Logs.Text);
    }

    /// <summary>这条守的是「日志里不能有消息内容」：成功、各种失败、Claude 把原文写在报错里，都查一遍。</summary>
    [Fact]
    public async Task 日志里没有原文_译文_名字和密钥()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var said = await scenario.As("mia").SayAsync(group, "@Liam 秘密原文甲", mentions: new[] { "liam" });
        var claude = scenario.App.Claude;
        const string secret = "SECRET-TRANSLATION";

        claude.OnTranslate = (_, _) => Task.FromResult(FakeClaude.Reply($"[[1]] {secret}"));
        await TranslateAsync(scenario, "liam", MessagePath(group, said), "en");
        foreach (var reply in new Func<string, HttpResponseMessage>[]
        {
            text => FakeClaude.Error(HttpStatusCode.BadRequest, $"cannot translate: {text}"),
            text => FakeClaude.Error(HttpStatusCode.InternalServerError, $"failed on: {text}"),
            text => FakeClaude.ReplyRaw($"{secret} {text}"),
            text => FakeClaude.Reply($"{secret} [[9]] {text}"),
            text => FakeClaude.Reply($"{secret} {text}", "refusal"),
            text => throw new HttpRequestException($"连不上 {text}"),
            text => throw new InvalidOperationException($"没想到的错 {text}"),
        })
        {
            claude.OnTranslate = (text, _) => Task.FromResult(reply(text));
            await FailDraftAsync(scenario, $"conversations/{group}/draft-translation", "秘密原文乙");
        }

        var logs = scenario.App.Logs.Text;
        Assert.Contains("翻译消息：liam，11 字，翻成 en", logs);
        Assert.Contains("Claude 返回 HTTP 400", logs);
        foreach (var forbidden in new[] { "秘密原文", secret, "Liam", FakeClaude.ApiKey })
        {
            Assert.DoesNotContain(forbidden, logs);
        }
    }

    // ------------------------------------------------------------------ 限流

    [Fact]
    public async Task 点得太快要等_每天的次数用完就停_第二天恢复()
    {
        await using var scenario = await StartAsync(("Chat:Translate:DailyLimit", "3"));
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var said = await scenario.As("mia").SayAsync(group, "补货");
        for (var i = 0; i < TranslationLimits.ViewsPerMinute; i++)
        {
            await TranslateAsync(scenario, "liam", MessagePath(group, said), "en");
        }

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, MessagePath(group, said), new { target = "en" }, HttpStatusCode.TooManyRequests, ChatErrorCodes.TooManyRequests);
        // 20 次里只有第一次真的问了 Claude，其余不算进每天的次数；打字的次数另算。
        var draft = $"conversations/{group}/draft-translation";
        await scenario.As("liam").PostAsync(draft, Draft("收到"));
        await scenario.As("mia").PostAsync(draft, Draft("收到"));
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, draft, Draft("收到"), HttpStatusCode.TooManyRequests, ChatErrorCodes.TranslateLimit);
    }

    [Fact]
    public void 每人每天有上限_不影响别人_第二天恢复()
    {
        var time = new ManualTimeProvider(DateTimeOffset.Parse("2026-12-16T00:00:00Z"));
        using var limits = new TranslationLimits(1000, time);
        for (var i = 0; i < TranslationLimits.DailyPerUser; i++)
        {
            Assert.True(limits.TryDaily("liam"));
        }

        Assert.False(limits.TryDaily("liam"));
        Assert.True(limits.TryDaily("mia"));
        time.Now = DateTimeOffset.Parse("2026-12-16T14:00:00Z");
        Assert.True(limits.TryDaily("liam"));
    }

    private static object Draft(string text, params string[] mentionNames) => new { text, target = "en", mentionNames };

    private static string MessagePath(string group, JsonElement message) =>
        $"conversations/{group}/messages/{message.GetProperty("seq").GetInt64()}/translation";

    private static Task<string> TranslateAsync(ChatScenario scenario, string userGuid, string path, string target) =>
        TextAsync(scenario, userGuid, path, new { target });

    private static async Task<string> TextAsync(ChatScenario scenario, string userGuid, string path, object body) =>
        (await scenario.As(userGuid).PostAsync(path, body)).GetProperty("text").GetString()!;

    private static Task FailDraftAsync(ChatScenario scenario, string path, string text) =>
        scenario.As("liam").FailAsync(
            HttpMethod.Post, path, Draft(text), HttpStatusCode.ServiceUnavailable, ChatErrorCodes.TranslateFailed);

    private static async Task<bool> CanTranslateAsync(ChatScenario scenario, string userGuid) =>
        (await scenario.As(userGuid).GetAsync("me")).GetProperty("canTranslate").GetBoolean();
}
