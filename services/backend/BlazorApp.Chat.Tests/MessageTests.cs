using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Tests.Infrastructure;

namespace BlazorApp.Chat.Tests;

public sealed class MessageTests
{
    [Fact]
    public async Task 并发发送_序号不重不漏()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava", "zoe");
        var clients = new[] { "mia", "liam", "ava", "zoe" }.Select(scenario.As).ToList();

        var sent = await Task.WhenAll(Enumerable.Range(0, 40).Select(i => clients[i % 4].SayAsync(group, $"第 {i} 条")));

        // 第 1 条是建群的系统消息。
        Assert.Equal(
            Enumerable.Range(2, 40).Select(seq => (long)seq), sent.Select(message => message.GetProperty("seq").GetInt64()).Order());
    }

    [Fact]
    public async Task 同一个编号重发_只存一条_返回原来的()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var other = await scenario.CreateGroupAsync("liam");
        var liam = scenario.As("liam");
        var request = new { clientMessageId = "m1", kind = "text", body = "价签打好了" };

        var results = await Task.WhenAll(
            Enumerable.Range(0, 5).Select(_ => liam.PostAsync($"conversations/{group}/messages", request)));
        Assert.Single(results.Select(message => message.GetProperty("id").GetString()).Distinct());
        Assert.Equal(2L, await scenario.Database.ScalarAsync<long>($"SELECT last_seq FROM conversation WHERE id = '{group}'"));

        // 重试时刚好开了禁言，也算发成功。
        await scenario.Database.ExecuteAsync("UPDATE conversation SET muted_all = true WHERE kind = 'store'");
        await liam.PostAsync($"conversations/{group}/messages", request);
        await liam.FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "m2", kind = "text", body = "x" },
            HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);
        // 店长在禁言时照样能发。
        await scenario.As("mia").SayAsync(group, "禁言中");

        await liam.FailAsync(
            HttpMethod.Post, $"conversations/{other}/messages", request, HttpStatusCode.Conflict, ChatErrorCodes.DuplicateClientMessage);
    }

    [Fact]
    public async Task 不在群里的人看不到也发不了_总部不在群里也发不了()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var id = (await scenario.As("liam").SayAsync(group, "x")).GetProperty("id").GetString();

        // 总部不在群里时能看消息（留记录，见 ManagementTests），其他的一样不行。
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"conversations/{group}/messages", null, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        foreach (var user in new[] { "zoe", "hq" })
        {
            var client = scenario.As(user);
            foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
                     {
                         (HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "a", kind = "text", body = "x" }),
                         (HttpMethod.Post, $"conversations/{group}/read", new { seq = 1 }),
                         (HttpMethod.Patch, $"conversations/{group}/me", new { pinned = true }),
                         (HttpMethod.Post, $"messages/{id}/recall", null),
                     })
            {
                await client.FailAsync(method, path, body, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
            }
        }

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"messages/{Guid.NewGuid()}/recall", null, HttpStatusCode.NotFound, ChatErrorCodes.MessageNotFound);
    }

    [Fact]
    public async Task 未读和已读人数_发消息算读过前面的_已读位置不后退也不超前()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
        var (mia, liam, ava) = (scenario.As("mia"), scenario.As("liam"), scenario.As("ava"));
        await mia.SayAsync(group, "一");
        await mia.SayAsync(group, "二");
        Assert.Equal(3, await UnreadAsync(liam, group));
        Assert.Equal(0, await UnreadAsync(mia, group));

        var read = await liam.PostAsync($"conversations/{group}/read", new { seq = 2 });
        Assert.Equal((2, 1), (read.GetProperty("lastReadSeq").GetInt64(), read.GetProperty("unreadCount").GetInt64()));
        await liam.PostAsync($"conversations/{group}/read", new { seq = 1 });
        Assert.Equal(1, await UnreadAsync(liam, group));

        // 报一个还不存在的序号，以后的新消息仍然算未读。
        await liam.PostAsync($"conversations/{group}/read", new { seq = 999 });
        await ava.SayAsync(group, "三");
        Assert.Equal(1, await UnreadAsync(liam, group));

        // 后来才进群的人不算已读。
        await scenario.As("hq").PostAsync($"conversations/{group}/members", new { userGuids = new[] { "zoe" } });
        var items = (await mia.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray().ToList();
        Assert.Equal([null, 2L, 2L, null, null], items.Select(item => item.GetProperty("readCount") is { ValueKind: JsonValueKind.Number } count ? count.GetInt64() : (long?)null));
    }

    [Fact]
    public async Task 翻页_补缺口_群内搜索()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        var mia = scenario.As("mia");
        foreach (var i in Enumerable.Range(2, 8))
        {
            await mia.SayAsync(group, $"第 {i} 条{(i % 4 == 0 ? " 100%棉" : "")}");
        }

        await mia.PostAsync($"conversations/{group}/messages", new
        {
            clientMessageId = "p", kind = "product",
            product = new { productCode = "P1", itemNumber = "XM-20418", name = "圣诞彩灯 20m", storeCode = "1001", price = 12.99 },
        });

        Assert.Equal(("7,8,9,10", true), await PageAsync("?limit=4"));
        Assert.Equal(("1,2,3", false), await PageAsync("?limit=4&beforeSeq=4"));
        Assert.Equal(("4,5,6", true), await PageAsync("?limit=3&afterSeq=3"));
        Assert.Equal(("", false), await PageAsync("?afterSeq=10"));
        Assert.Equal(("4,8", false), await PageAsync("?keyword=0%25"));
        Assert.Equal(("10", false), await PageAsync("?keyword=xm-204"));
        await mia.FailAsync(
            HttpMethod.Get, $"conversations/{group}/messages?beforeSeq=1&afterSeq=1", null, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);

        // App 多传的价格不存。
        Assert.DoesNotContain("12.99", await scenario.Database.ScalarAsync<string>("SELECT payload::text FROM message WHERE kind = 'product'"));

        async Task<(string, bool)> PageAsync(string query)
        {
            var page = await mia.GetAsync($"conversations/{group}/messages{query}");
            return (string.Join(',', page.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("seq").GetInt64())),
                page.GetProperty("hasMore").GetBoolean());
        }
    }

    [Fact]
    public async Task 按日期_说话人_类型找聊天记录_可以一起用_能往前翻()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var (mia, liam) = (scenario.As("mia"), scenario.As("liam"));
        // 第 1 条是建群的系统消息；2、4、6 是 mia 说的，3、5、7 是 liam 说的。
        foreach (var seq in Enumerable.Range(2, 6))
        {
            await (seq % 2 == 0 ? mia : liam).SayAsync(group, $"第 {seq} 条");
        }

        // 悉尼 12-20 是 UTC 12-19 13:00 到 12-20 13:00：3 刚好在 0 点，6 刚好是第二天 0 点。
        foreach (var (seq, at) in new[]
                 {
                     (1, "2026-12-18 00:00Z"), (2, "2026-12-19 12:59:59Z"), (3, "2026-12-19 13:00Z"), (4, "2026-12-20 01:00Z"),
                     (5, "2026-12-20 12:59:59Z"), (6, "2026-12-20 13:00Z"), (7, "2026-12-21 01:00Z"),
                 })
        {
            await scenario.Database.ExecuteAsync($"UPDATE message SET created_at = '{at}' WHERE conversation_id = '{group}' AND seq = {seq}");
        }

        const string day = "from=2026-12-20T00:00:00%2B11:00&to=2026-12-20T13:00:00.000Z";
        Assert.Equal(("3,4,5", false), await FindAsync(day));
        Assert.Equal(("3,5,7", false), await FindAsync("senderGuid=liam"));
        Assert.Equal(("3,5", false), await FindAsync($"{day}&senderGuid=liam"));
        Assert.Equal(("5,7", true), await FindAsync("senderGuid=liam&limit=2"));
        Assert.Equal(("3", false), await FindAsync("senderGuid=liam&limit=2&beforeSeq=5"));
        Assert.Equal(("", false), await FindAsync("senderGuid=zoe"));

        // 只看图片：和说话人、日期一起用；撤回了的不再出现。
        await scenario.Database.ExecuteAsync(
            $"UPDATE message SET kind = 'image', body = NULL, payload = '{{}}' WHERE conversation_id = '{group}' AND seq IN (4, 5, 7)");
        Assert.Equal(("4,5,7", false), await FindAsync("kinds=image"));
        Assert.Equal(("5", false), await FindAsync($"kinds=image&senderGuid=liam&{day}"));
        await scenario.Database.ExecuteAsync(
            $"UPDATE message SET recalled_at = now(), payload = NULL WHERE conversation_id = '{group}' AND seq = 5");
        Assert.Equal(("4,7", false), await FindAsync("kinds=image"));
        // App 不选「图片」时传的是全部说话的类型，系统消息不在里面。
        Assert.Equal(("2,3,4,6,7", false), await FindAsync("kinds=text&kinds=image"));

        async Task<(string, bool)> FindAsync(string query)
        {
            var page = await mia.GetAsync($"conversations/{group}/messages?{query}");
            return (string.Join(',', page.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("seq").GetInt64())),
                page.GetProperty("hasMore").GetBoolean());
        }
    }

    [Fact]
    public async Task 引用和提到_撤回后内容_引用_提醒都看不到()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var (mia, liam) = (scenario.As("mia"), scenario.As("liam"));
        // 不在群里的 zoe 和自己不会被记成提到。
        var first = await mia.SayAsync(group, "@Liam 仓库还有 240", new[] { "liam", "zoe", "mia" });
        Assert.Equal("liam", Assert.Single(first.GetProperty("mentions").EnumerateArray()).GetProperty("userGuid").GetString());
        var reply = await liam.SayAsync(group, "好的", replyToSeq: 2);
        Assert.Equal("@Liam 仓库还有 240", reply.GetProperty("replyTo").GetProperty("text").GetString());
        Assert.Equal("Mia", reply.GetProperty("replyTo").GetProperty("sender").GetProperty("displayName").GetString());
        await mia.SayAsync(group, "@Liam 再看一下", new[] { "liam" });

        var id = first.GetProperty("id").GetString();
        await mia.PostAsync($"messages/{id}/recall");
        var again = await mia.PostAsync($"messages/{id}/recall");
        Assert.Equal(JsonValueKind.Null, again.GetProperty("body").ValueKind);
        Assert.Equal("Mia", again.GetProperty("recalledBy").GetProperty("displayName").GetString());
        Assert.Empty(again.GetProperty("mentions").EnumerateArray());

        var items = (await liam.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray().ToList();
        Assert.True(items[2].GetProperty("replyTo").GetProperty("recalled").GetBoolean());
        Assert.Equal(JsonValueKind.Null, items[2].GetProperty("replyTo").GetProperty("text").ValueKind);
        await liam.FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "r", kind = "text", body = "x", replyToSeq = 2 },
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
    }

    [Fact]
    public async Task 看不到进群以前消息的人_别人引用那条时也看不到原文()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
        await scenario.As("mia").SayAsync(group, "他来之前说的");
        // 对讲里临时进群的人就是这样：只看得到某个序号以后的。
        await scenario.Database.ExecuteAsync(
            $"UPDATE conversation_member SET visible_after_seq = 2 WHERE conversation_id = '{group}' AND user_guid = 'liam'");
        await using var late = await ChatListener.ConnectAsync(scenario, "liam");
        await using var early = await ChatListener.ConnectAsync(scenario, "ava");
        await scenario.As("mia").SayAsync(group, "就是这条", replyToSeq: 2);
        // 实时推过去的也一样：App 会把它存在手机上。
        Assert.Equal(JsonValueKind.Null, (await late.NextAsync("message")).GetProperty("replyTo").ValueKind);
        Assert.Equal("他来之前说的", (await early.NextAsync("message")).GetProperty("replyTo").GetProperty("text").GetString());

        async Task<JsonElement> ReplyAsync(string userGuid) =>
            (await scenario.As(userGuid).GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray().Last()
            .GetProperty("replyTo");
        Assert.Equal(JsonValueKind.Null, (await ReplyAsync("liam")).ValueKind);
        Assert.Equal("他来之前说的", (await ReplyAsync("ava")).GetProperty("text").GetString());
    }

    [Fact]
    public async Task 离开期间的变化_只有自己在的会话_带撤回和看得到的起点()
    {
        await using var scenario = await ChatScenario.StartAsync(("Chat:Direct:Enabled", "true"));
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var others = await scenario.CreateGroupAsync("mia", "ava");
        var (mia, liam) = (scenario.As("mia"), scenario.As("liam"));
        var early = await mia.SayAsync(group, "很早撤回的");
        var late = await mia.SayAsync(group, "刚撤回的");
        var hidden = await mia.SayAsync(others, "别的群撤回的");
        foreach (var message in new[] { early, late, hidden })
        {
            await mia.PostAsync($"messages/{message.GetProperty("id").GetString()}/recall");
        }

        await scenario.Database.ExecuteAsync("UPDATE message SET recalled_at = recalled_at - interval '2 days' WHERE seq = 2");

        // 第一次只拿起点。起点要比现在早：撤回时间是开始处理时取的，提交晚一点也不能漏。
        var first = await liam.GetAsync("message-changes");
        Assert.True(first.GetProperty("cursor").GetDateTimeOffset() < DateTimeOffset.UtcNow.AddMinutes(-9));
        Assert.Empty(ChangesOf(first, group).GetProperty("recalled").EnumerateArray());

        var changes = await liam.GetAsync($"message-changes?since={DateTimeOffset.UtcNow.AddDays(-1):yyyy-MM-ddTHH:mm:ssZ}");
        var recalled = Assert.Single(ChangesOf(changes, group).GetProperty("recalled").EnumerateArray());
        Assert.Equal((3L, "mia"), (recalled.GetProperty("seq").GetInt64(), recalled.GetProperty("recalledBy").GetProperty("userGuid").GetString()));
        Assert.DoesNotContain(others, changes.ToString());
        // 总部能看所有群，但自己不在的也不列：App 不往手机上存。
        Assert.DoesNotContain(group, (await scenario.As("hq").GetAsync("message-changes")).ToString());

        // 看不到的那一段，连「撤回过」也不带。
        await scenario.Database.ExecuteAsync(
            $"UPDATE conversation_member SET visible_after_seq = 3 WHERE conversation_id = '{group}' AND user_guid = 'liam'");
        var partly = ChangesOf(await liam.GetAsync("message-changes?since=2026-01-01T00:00:00Z"), group);
        Assert.Equal(3L, partly.GetProperty("visibleAfterSeq").GetInt64());
        Assert.Empty(partly.GetProperty("recalled").EnumerateArray());

        // 私聊也在里面；退了群、群解散了就不在了，App 据此删掉手机上的。
        var direct = (await liam.PostAsync("direct", new { userGuid = "mia" })).GetProperty("conversation").GetProperty("id").GetString()!;
        await liam.PostAsync($"conversations/{group}/leave");
        var after = (await liam.GetAsync("message-changes")).ToString();
        Assert.Contains(direct, after);
        Assert.DoesNotContain(group, after);
        await scenario.As("hq").DeleteAsync($"conversations/{others}");
        Assert.DoesNotContain(others, (await mia.GetAsync("message-changes")).ToString());
    }

    [Fact]
    public async Task 撤回权限_自己三十分钟内_店长不限时间并留记录()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var storeGroup = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var liam = scenario.As("liam");
        var recent = (await liam.SayAsync(storeGroup, "还没到时限")).GetProperty("id").GetString();
        var old = (await liam.SayAsync(storeGroup, "旧消息")).GetProperty("id").GetString();
        var inGroup = (await liam.SayAsync(group, "普通群")).GetProperty("id").GetString();
        // 都从发出的时间往前挪：加上跑测试用掉的一点时间，挪 30 分钟的刚好过时限；没到的那条留半分钟，免得机器慢时误报。
        await scenario.Database.ExecuteAsync(
            $"UPDATE message SET created_at = created_at - CASE WHEN id = '{recent}' THEN interval '29 minutes 30 seconds' ELSE interval '30 minutes' END");

        // 自己撤回自己的不进管理操作记录，下面查记录时只有店长那一条。
        var recalled = await liam.PostAsync($"messages/{recent}/recall");
        Assert.Equal(JsonValueKind.Null, recalled.GetProperty("body").ValueKind);
        Assert.Equal("Liam", recalled.GetProperty("recalledBy").GetProperty("displayName").GetString());
        await liam.FailAsync(HttpMethod.Post, $"messages/{old}/recall", null, HttpStatusCode.Conflict, ChatErrorCodes.RecallExpired);
        await scenario.As("ava").FailAsync(HttpMethod.Post, $"messages/{old}/recall", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        // 店长只管自己店的门店群，普通群里不能撤别人的。
        await scenario.As("mia").FailAsync(HttpMethod.Post, $"messages/{inGroup}/recall", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        await scenario.As("mia").PostAsync($"messages/{old}/recall");
        Assert.Equal("mia/liam", await scenario.Database.ScalarAsync<string>(
            "SELECT actor_guid || '/' || target_guid FROM audit_log WHERE action = 'message_recalled'"));
        var system = await scenario.Database.ScalarAsync<Guid>("SELECT id FROM message WHERE kind = 'system' LIMIT 1");
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, $"messages/{system}/recall", null, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
    }

    [Fact]
    public async Task 十秒内第21条被拒_别人不受影响()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var liam = scenario.As("liam");
        await Task.WhenAll(Enumerable.Range(0, 20).Select(i => liam.SayAsync(group, $"{i}")));

        await liam.FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "x", kind = "text", body = "x" },
            HttpStatusCode.TooManyRequests, ChatErrorCodes.TooManyRequests);
        await scenario.As("mia").SayAsync(group, "我可以");
    }

    [Theory]
    [InlineData("""{"kind":"text","body":"x"}""")]
    [InlineData("""{"clientMessageId":"a","kind":"text","body":"   "}""")]
    [InlineData("""{"clientMessageId":"a","kind":"system","body":"x"}""")]
    [InlineData("""{"clientMessageId":"a","kind":"product"}""")]
    [InlineData("""{"clientMessageId":"a","kind":"order","order":{"orderNo":"1"}}""")]
    [InlineData("""{"clientMessageId":"a","kind":"text","body":"x","replyToSeq":99}""")]
    [InlineData("""{"clientMessageId":"a","kind":"text","body":"x","replyToSeq":1}""")]
    public async Task 消息内容不对_400_不占序号(string body)
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", body, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>($"SELECT last_seq FROM conversation WHERE id = '{group}'"));
    }

    [Fact]
    public async Task 文字最长2000字()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        await scenario.As("mia").SayAsync(group, new string('字', 2000));
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "a", kind = "text", body = new string('字', 2001) },
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
    }

    private static async Task<long> UnreadAsync(ChatClient client, string conversationId) =>
        (await client.GetAsync($"conversations/{conversationId}")).GetProperty("conversation").GetProperty("unreadCount").GetInt64();

    private static JsonElement ChangesOf(JsonElement changes, string conversationId) =>
        changes.GetProperty("conversations").EnumerateArray()
            .Single(item => item.GetProperty("conversationId").GetString() == conversationId);
}
