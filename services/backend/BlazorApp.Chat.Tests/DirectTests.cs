using System.Net;
using System.Text.Json;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

namespace BlazorApp.Chat.Tests;

/// <summary>两个人之间的私聊：谁能找谁、只有两个人看得到、删除自己这边、不接收、推送、通话、调取。</summary>
public sealed class DirectTests
{
    private static readonly (string, string) Enabled = ("Chat:Direct:Enabled", "true");

    private static Task<ChatScenario> StartAsync() => ChatScenario.StartAsync(Enabled);

    // ------------------------------------------------------------------ 谁能找谁

    [Fact]
    public async Task 店员能找同店和同群的人_公告群不算_店长能找管理分店的和同群的_总部能找所有人()
    {
        await using var scenario = await StartAsync();

        // 公司公告群里大家都在，但不能因此互相找到：zoe 是别的店的。
        Assert.Equal("ava mia", await PeopleAsync(scenario, "liam"));
        Assert.Equal("ava liam", await PeopleAsync(scenario, "mia"));
        Assert.Equal("ava liam mia noah zoe", await PeopleAsync(scenario, "hq"));

        // 进了同一个群就能找，群解散了或者有一个人退了就不能。
        var group = await scenario.CreateGroupAsync("liam", "zoe", "noah");
        Assert.Equal("ava mia noah zoe", await PeopleAsync(scenario, "liam"));
        await scenario.As("noah").PostAsync($"conversations/{group}/leave");
        Assert.Equal("ava mia zoe", await PeopleAsync(scenario, "liam"));
        await scenario.As("hq").DeleteAsync($"conversations/{group}");
        Assert.Equal("ava mia", await PeopleAsync(scenario, "liam"));
    }

    [Fact]
    public async Task 店长发起私聊_管理的几家店都算_只能查看的店不算_同群的可以()
    {
        await using var scenario = await StartAsync();
        await scenario.SyncAsync(ChatScenario.MultiStoreDirectory);
        var max = scenario.As("max");

        Assert.Equal("ava eve liam mia noah zoe", await PeopleAsync(scenario, "max"));
        Assert.Equal("ava liam max", await PeopleAsync(scenario, "mia"));
        foreach (var target in new[] { "uma", "hq", "nobody" })
        {
            await max.FailAsync(HttpMethod.Post, "direct", new { userGuid = target }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        }

        Assert.Equal(0L, await CountDirectAsync(scenario));
        await OpenAsync(scenario, "max", "liam");
        await OpenAsync(scenario, "max", "zoe");

        // 同在一个群就能找，别店的人和总部也一样，但不告诉他 uma 是哪家店的；群解散了又不能。
        var group = await scenario.CreateGroupAsync("max", "uma", "hq");
        Assert.Equal("ava eve hq liam mia noah uma zoe", await PeopleAsync(scenario, "max"));
        Assert.Empty(StoreNames(await PersonAsync(scenario, "max", "uma")));
        await OpenAsync(scenario, "max", "uma");
        // 能私聊不等于能拉人：拉人还是只限自己管理的分店。
        var other = await scenario.CreateGroupAsync("max");
        await max.FailAsync(
            HttpMethod.Post, $"conversations/{other}/members", new { userGuids = new[] { "uma" } }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        Assert.Equal("eve hq max", await PeopleAsync(scenario, "uma"));
        await scenario.As("hq").DeleteAsync($"conversations/{group}");
        Assert.Equal("ava eve liam mia noah zoe", await PeopleAsync(scenario, "max"));

        // eve 还在 1003，但店长只拿得到自己管理的分店；总部照旧看得到全部。
        Assert.Equal(["Glendale"], StoreNames(await PersonAsync(scenario, "max", "eve")));
        Assert.Equal(["Bondi", "Glendale"], StoreNames(await PersonAsync(scenario, "hq", "eve")).Order());
    }

    [Fact]
    public async Task 店长不再管理那家店_就找不到那家店的人_以前聊过的照常()
    {
        await using var scenario = await StartAsync();
        await scenario.SyncAsync(ChatScenario.MultiStoreDirectory);
        var talked = await OpenAsync(scenario, "max", "zoe");
        await scenario.As("max").SayAsync(talked, "明天盘点");
        await OpenAsync(scenario, "max", "noah");

        // 1002 从「可管理」改成了「仅查看」。
        await scenario.SyncAsync(ChatScenario.MultiStoreDirectory with
        {
            Users = ChatScenario.MultiStoreDirectory.Users
                .Select(user => user.UserGuid == "max" ? user with { Stores = [new("1001", true), new("1002", false)] } : user).ToList(),
        });

        Assert.Equal("ava liam mia", await PeopleAsync(scenario, "max"));
        // 只打开过、没说过话的不算聊过。
        await scenario.As("max").FailAsync(
            HttpMethod.Post, "direct", new { userGuid = "noah" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        // 说过话的还在列表里，打得开，两边都能接着说。
        Assert.Equal(talked, Assert.Single(await DirectsOfAsync(scenario, "max")).GetProperty("id").GetString());
        Assert.Equal(talked, await OpenAsync(scenario, "max", "zoe"));
        await scenario.As("max").SayAsync(talked, "改到后天");
        await scenario.As("zoe").SayAsync(talked, "好的");
    }

    [Fact]
    public async Task 选人页带分店和身份_没开通群聊的列出来但选不了_停用的不列()
    {
        await using var scenario = await StartAsync();
        await scenario.SyncAsync(Directory(
            ChatScenario.User("bob", "Bob", ["1001"], []),
            new MainApiUser("eve", "Eve", [new("1002", false), new("1001", true)], ["Chat.Use"], 30)));
        await scenario.Database.ExecuteAsync("UPDATE chat_user SET is_enabled = false WHERE user_guid = 'ava'");

        var people = (await scenario.As("liam").GetAsync("direct/people")).EnumerateArray()
            .ToDictionary(person => person.GetProperty("userGuid").GetString()!);
        Assert.Equal(["bob", "eve", "mia"], people.Keys.Order(StringComparer.Ordinal));
        Assert.False(people["bob"].GetProperty("canMessage").GetBoolean());
        Assert.True(people["mia"].GetProperty("isManager").GetBoolean());
        Assert.False(people["mia"].GetProperty("isAdmin").GetBoolean());
        // 主分店在前。
        Assert.Equal(["Kotara", "Glendale"], StoreNames(people["eve"]));

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, "direct", new { userGuid = "bob" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
    }

    [Fact]
    public async Task 不能找自己_不能找列表外的人_不存在的人报一样的错()
    {
        await using var scenario = await StartAsync();
        var liam = scenario.As("liam");

        await liam.FailAsync(HttpMethod.Post, "direct", new { userGuid = "liam" }, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await liam.FailAsync(HttpMethod.Post, "direct", new { }, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await liam.FailAsync(HttpMethod.Post, "direct", new { userGuid = "zoe" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await liam.FailAsync(HttpMethod.Post, "direct", new { userGuid = "nobody" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        Assert.Equal(0L, await CountDirectAsync(scenario));
    }

    [Fact]
    public async Task 说过话以后不再受限_只打开过没说话的还要看规则()
    {
        await using var scenario = await StartAsync();
        // 总部找了店员，店员能回，以后也能主动打开。
        var direct = await OpenAsync(scenario, "hq", "liam");
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, "direct", new { userGuid = "hq" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await scenario.As("hq").SayAsync(direct, "借两箱彩灯");
        Assert.Equal(direct, await OpenAsync(scenario, "liam", "hq"));
        await scenario.As("liam").SayAsync(direct, "好的");
        Assert.Equal(1L, await CountDirectAsync(scenario));
    }

    [Fact]
    public async Task 两边同时点只建一个()
    {
        await using var scenario = await StartAsync();
        var opened = await Task.WhenAll(Enumerable.Range(0, 8)
            .Select(index => index % 2 == 0 ? OpenAsync(scenario, "liam", "ava") : OpenAsync(scenario, "ava", "liam")));

        Assert.Single(opened.Distinct());
        Assert.Equal(1L, await CountDirectAsync(scenario));
        Assert.Equal(2L, await scenario.Database.ScalarAsync<long>(
            $"SELECT count(*) FROM conversation_member WHERE conversation_id = '{opened[0]}'"));
    }

    // ------------------------------------------------------------------ 列表和搜索

    [Fact]
    public async Task 说了话才出现在两个人的列表里_名字是对方的_总部的列表和搜索都看不到()
    {
        await using var scenario = await StartAsync();
        var direct = await OpenAsync(scenario, "liam", "ava");
        Assert.Empty(await DirectsOfAsync(scenario, "liam"));
        Assert.Empty(await DirectsOfAsync(scenario, "ava"));

        await scenario.As("liam").SayAsync(direct, "换个班？");
        var mine = Assert.Single(await DirectsOfAsync(scenario, "liam"));
        var theirs = Assert.Single(await DirectsOfAsync(scenario, "ava"));
        Assert.Equal(("Ava", "ava"), (mine.GetProperty("name").GetString(), mine.GetProperty("peer").GetProperty("userGuid").GetString()));
        Assert.Equal(("Liam", "liam"), (theirs.GetProperty("name").GetString(), theirs.GetProperty("peer").GetProperty("userGuid").GetString()));
        Assert.Equal(["Kotara"], StoreNames(mine.GetProperty("peer")));
        Assert.Equal((0, 1), (mine.GetProperty("unreadCount").GetInt32(), theirs.GetProperty("unreadCount").GetInt32()));
        Assert.Equal("换个班？", theirs.GetProperty("lastMessage").GetProperty("body").GetString());

        // 按对方的名字搜得到；按自己的名字、按占位的名称都搜不到。
        Assert.Single(await DirectsOfAsync(scenario, "ava", "?keyword=lia"));
        Assert.Empty(await DirectsOfAsync(scenario, "ava", "?keyword=ava"));
        Assert.Empty(await DirectsOfAsync(scenario, "ava", "?keyword=direct"));

        Assert.Empty(await DirectsOfAsync(scenario, "hq"));
        Assert.Empty(await DirectsOfAsync(scenario, "hq", "?all=true"));
        Assert.Empty(await DirectsOfAsync(scenario, "hq", "?all=true&keyword=liam"));
        // 群还是照旧：总部不在里面也列得出来。
        await scenario.CreateGroupAsync("liam", "ava");
        Assert.Contains(
            (await scenario.As("hq").GetAsync("conversations?all=true")).EnumerateArray(),
            item => item.GetProperty("kind").GetString() == "group" && item.GetProperty("peer").ValueKind == JsonValueKind.Null);
    }

    [Fact]
    public async Task 总部和第三个人调任何一个会话接口都报不存在()
    {
        // 翻译也开着：不然那三个接口先回「没开放」，测不到局外人能不能拿翻译去看私聊。
        await using var scenario = await ChatScenario.StartAsync(
            Enabled, ("Chat:Translate:Enabled", "true"), ("Chat:Translate:ApiKey", FakeClaude.ApiKey), ("Chat:Translate:AdminOnly", "false"));
        var direct = await OpenAsync(scenario, "liam", "ava");
        var message = await scenario.As("liam").SayAsync(direct, "只有我们两个");
        var picture = await scenario.UploadAsync("liam", direct);
        await scenario.As("liam").PostAsync($"conversations/{direct}/messages", new
        {
            clientMessageId = "p", kind = "image", attachmentId = picture,
        });

        (HttpMethod Method, string Path, object? Body)[] calls =
        [
            (HttpMethod.Get, "", null),
            (HttpMethod.Patch, "", new { name = "x", notice = "x" }),
            (HttpMethod.Delete, "", null),
            (HttpMethod.Post, "/members", new { userGuids = new[] { "mia" } }),
            (HttpMethod.Delete, "/members/{userGuid}", null),
            (HttpMethod.Get, "/roster", null),
            (HttpMethod.Put, "/members/{userGuid}/mute", new { duration = "1h" }),
            (HttpMethod.Delete, "/members/{userGuid}/mute", null),
            (HttpMethod.Post, "/pins", new { seq = 1 }),
            (HttpMethod.Delete, "/pins/{seq:long}", null),
            (HttpMethod.Post, "/leave", null),
            (HttpMethod.Patch, "/me", new { pinned = true }),
            (HttpMethod.Delete, "/my-messages", null),
            (HttpMethod.Put, "/receiving", new { receiving = false }),
            (HttpMethod.Get, "/messages", null),
            (HttpMethod.Post, "/messages", new { clientMessageId = "x", kind = "text", body = "x" }),
            (HttpMethod.Post, "/read", new { seq = 1 }),
            (HttpMethod.Post, "/messages/{seq:long}/translation", new { target = "en" }),
            (HttpMethod.Post, "/notice/translation", new { target = "en" }),
            (HttpMethod.Post, "/draft-translation", new { text = "你好", target = "en" }),
        ];
        // 以后新加会话接口时，这里会提醒把它也补进上面的清单。
        const string prefix = "/chat-api/v1/conversations/{id:guid}";
        Assert.Equal(
            scenario.App.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
                .Where(endpoint => ("/" + endpoint.RoutePattern.RawText!.TrimStart('/')).StartsWith(prefix, StringComparison.Ordinal))
                .SelectMany(endpoint => endpoint.Metadata.GetMetadata<HttpMethodMetadata>()!.HttpMethods
                    .Select(method => $"{method} {("/" + endpoint.RoutePattern.RawText!.TrimStart('/'))[prefix.Length..].TrimEnd('/')}"))
                .Order(StringComparer.Ordinal),
            calls.Select(call => $"{call.Method} {call.Path}").Order(StringComparer.Ordinal));

        foreach (var outsider in new[] { "hq", "mia", "zoe" })
        {
            var client = scenario.As(outsider);
            foreach (var (method, path, body) in calls)
            {
                await client.FailAsync(
                    method, $"conversations/{direct}{path.Replace("{userGuid}", "ava").Replace("{seq:long}", "1")}", body,
                    HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
            }

            await client.FailAsync(
                HttpMethod.Post, $"messages/{message.GetProperty("id").GetString()}/recall", null,
                HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
            await client.FailAsync(
                HttpMethod.Get, $"attachments/{picture}/url", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
            await client.FailAsync(
                HttpMethod.Post, "attachments/presign", ChatScenario.PresignBody(direct),
                HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        }

        Assert.Empty(scenario.App.Claude.Requests);
        await scenario.As("hq").FailAsync(
            HttpMethod.Get, $"calls/people?conversationId={direct}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        // 拿私聊的编号去选人接口问「谁在里面」，也问不出来。
        Assert.DoesNotContain(
            (await scenario.As("hq").GetAsync($"directory/users?conversationId={direct}")).EnumerateArray(),
            person => person.GetProperty("inConversation").GetBoolean());
    }

    // ------------------------------------------------------------------ 能做什么

    [Fact]
    public async Task 谁都没有管理权_只能撤回自己30分钟内的_总部在里面也一样()
    {
        await using var scenario = await StartAsync();
        var direct = await OpenAsync(scenario, "hq", "liam");
        var fromLiam = (await scenario.As("liam").SayAsync(direct, "我不同意")).GetProperty("id").GetString();
        var mine = (await scenario.As("hq").SayAsync(direct, "打错了")).GetProperty("id").GetString();
        var hq = scenario.As("hq");

        var detail = await hq.GetAsync($"conversations/{direct}");
        Assert.Equal(
            "canSend",
            string.Join(' ', detail.GetProperty("permissions").EnumerateObject().Where(item => item.Value.GetBoolean()).Select(item => item.Name)));
        Assert.Equal(["HQ", "Liam"], detail.GetProperty("members").EnumerateArray().Select(member => member.GetProperty("displayName").GetString()));
        Assert.All(detail.GetProperty("members").EnumerateArray(), member =>
            Assert.False(member.GetProperty("canRemove").GetBoolean() || member.GetProperty("canMute").GetBoolean()));

        await hq.FailAsync(HttpMethod.Post, $"messages/{fromLiam}/recall", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.PostAsync($"messages/{mine}/recall");
        await scenario.Database.ExecuteAsync("UPDATE message SET created_at = now() - interval '31 minutes'");
        var late = (await hq.SayAsync(direct, "新的")).GetProperty("id").GetString();
        await scenario.Database.ExecuteAsync("UPDATE message SET created_at = now() - interval '31 minutes'");
        await hq.FailAsync(HttpMethod.Post, $"messages/{late}/recall", null, HttpStatusCode.Conflict, "CHAT_RECALL_EXPIRED");

        await hq.FailAsync(HttpMethod.Patch, $"conversations/{direct}", new { notice = "x" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(HttpMethod.Delete, $"conversations/{direct}", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(
            HttpMethod.Post, $"conversations/{direct}/members", new { userGuids = new[] { "ava" } }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(HttpMethod.Delete, $"conversations/{direct}/members/liam", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(
            HttpMethod.Put, $"conversations/{direct}/members/liam/mute", new { duration = "1h" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(HttpMethod.Post, $"conversations/{direct}/pins", new { seq = 1 }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await hq.FailAsync(HttpMethod.Post, $"conversations/{direct}/leave", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
    }

    [Fact]
    public async Task 群里被禁言不影响私聊_群里的全员禁言也不影响()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        await scenario.As("mia").PutAsync($"conversations/{group}/members/liam/mute", new { duration = "forever" });
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "g", kind = "text", body = "x" },
            HttpStatusCode.Forbidden, "CHAT_SEND_NOT_ALLOWED");

        await scenario.As("liam").SayAsync(await OpenAsync(scenario, "liam", "mia"), "店长，我想说明一下");
    }

    [Fact]
    public async Task 删除只删自己这边_对方再发来时重新出现_只有新的_引用也不带出删掉的原文()
    {
        await using var scenario = await StartAsync();
        var (liam, ava) = (scenario.As("liam"), scenario.As("ava"));
        var direct = await OpenAsync(scenario, "liam", "ava");
        await liam.SayAsync(direct, "旧的原文");
        await ava.SayAsync(direct, "收到");
        await ava.PatchAsync($"conversations/{direct}/me", new { pinned = true });
        await using var phone = await ChatListener.ConnectAsync(scenario, "ava");
        await using var other = await ChatListener.ConnectAsync(scenario, "liam");

        await ava.DeleteAsync($"conversations/{direct}/my-messages");
        // 自己的其他手机跟着删；对方什么都收不到。
        Assert.Equal(direct, (await phone.NextAsync("conversationRemoved")).GetProperty("conversationId").GetString());
        Assert.Empty(await DirectsOfAsync(scenario, "ava"));
        Assert.Empty(await BodiesAsync(ava, direct));
        Assert.Equal(0, (await ava.GetAsync("unread-summary")).GetProperty("unreadCount").GetInt32());
        Assert.Equal(["旧的原文", "收到"], await BodiesAsync(liam, direct));
        Assert.Single(await DirectsOfAsync(scenario, "liam"));

        // 重新打开还是同一个，看不到以前的。
        Assert.Equal(direct, await OpenAsync(scenario, "ava", "liam"));
        Assert.Empty(await DirectsOfAsync(scenario, "ava"));

        await liam.SayAsync(direct, "还记得吗", replyToSeq: 1);
        var pushed = await phone.NextAsync("message");
        Assert.Equal(("还记得吗", JsonValueKind.Null), (pushed.GetProperty("body").GetString(), pushed.GetProperty("replyTo").ValueKind));
        Assert.Equal("旧的原文", (await other.NextAsync("message")).GetProperty("replyTo").GetProperty("text").GetString());
        var again = Assert.Single(await DirectsOfAsync(scenario, "ava"));
        Assert.Equal((1, false), (again.GetProperty("unreadCount").GetInt32(), again.GetProperty("pinned").GetBoolean()));
        Assert.Equal(JsonValueKind.Null, again.GetProperty("lastMessage").GetProperty("replyTo").ValueKind);
        Assert.Equal(["还记得吗"], await BodiesAsync(ava, direct));
        // 删掉的图也打不开、也不能再引用。
        await ava.FailAsync(
            HttpMethod.Post, $"conversations/{direct}/messages", new { clientMessageId = "r", kind = "text", body = "x", replyToSeq = 1 },
            HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");

        // 群不能这样删。
        var group = await scenario.CreateGroupAsync("liam", "ava");
        await ava.FailAsync(
            HttpMethod.Delete, $"conversations/{group}/my-messages", null, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await ava.FailAsync(
            HttpMethod.Put, $"conversations/{group}/receiving", new { receiving = false }, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
    }

    [Fact]
    public async Task 不接收同事的消息_两边都发不了_恢复后照常_群里不受影响()
    {
        await using var scenario = await StartAsync();
        var (liam, ava) = (scenario.As("liam"), scenario.As("ava"));
        var direct = await OpenAsync(scenario, "liam", "ava");
        await liam.SayAsync(direct, "在吗");
        await using var phone = await ChatListener.ConnectAsync(scenario, "liam");

        var mine = await ava.PutAsync($"conversations/{direct}/receiving", new { receiving = false });
        Assert.Equal(("refusedByMe", false, true), Direct(mine));
        // 对方的输入栏要马上变。
        Assert.Equal(direct, (await phone.NextAsync("conversationChanged")).GetProperty("conversationId").GetString());
        Assert.Equal(("refusedByPeer", true, true), Direct(await liam.GetAsync($"conversations/{direct}")));
        foreach (var client in new[] { liam, ava })
        {
            await client.FailAsync(
                HttpMethod.Post, $"conversations/{direct}/messages", new { clientMessageId = "x", kind = "text", body = "x" },
                HttpStatusCode.Forbidden, "CHAT_SEND_NOT_ALLOWED");
            await client.FailAsync(
                HttpMethod.Post, "attachments/presign", ChatScenario.PresignBody(direct), HttpStatusCode.Forbidden, "CHAT_SEND_NOT_ALLOWED");
        }

        // 以前的还看得到，群里照常。
        Assert.Equal(["在吗"], await BodiesAsync(ava, direct));
        await liam.SayAsync(await scenario.CreateGroupAsync("liam", "ava"), "群里说");

        Assert.Equal((null, true, true), Direct(await ava.PutAsync($"conversations/{direct}/receiving", new { receiving = true })));
        await liam.SayAsync(direct, "谢谢");
    }

    [Fact]
    public async Task 挡不了店长和总部_关了以后对方升了店长也不再算数()
    {
        await using var scenario = await StartAsync();
        var liam = scenario.As("liam");
        foreach (var boss in new[] { "mia", "hq" })
        {
            var direct = await OpenAsync(scenario, boss, "liam");
            await scenario.As(boss).SayAsync(direct, "明天早点来");
            Assert.Equal((null, true, false), Direct(await liam.GetAsync($"conversations/{direct}")));
            await liam.FailAsync(
                HttpMethod.Put, $"conversations/{direct}/receiving", new { receiving = false }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        }

        var withAva = await OpenAsync(scenario, "liam", "ava");
        await liam.PutAsync($"conversations/{withAva}/receiving", new { receiving = false });
        await scenario.SyncAsync(Directory(ChatScenario.User("ava", "Ava", ["1001"], ["Chat.Use", "Chat.ManageMembers"], 70)));
        Assert.Equal((null, true, false), Direct(await liam.GetAsync($"conversations/{withAva}")));
        await scenario.As("ava").SayAsync(withAva, "我现在是店长了");
        await liam.SayAsync(withAva, "恭喜");
    }

    [Fact]
    public async Task 对方停用或者收回群聊权限_只能看_恢复后接着聊()
    {
        await using var scenario = await StartAsync();
        var liam = scenario.As("liam");
        var direct = await OpenAsync(scenario, "liam", "ava");
        await scenario.As("ava").SayAsync(direct, "以前说的");

        // 目录里没有她了 = 账号停用。
        await scenario.SyncAsync(Directory(without: "ava"));
        Assert.Equal("peerDisabled", Direct(await liam.GetAsync($"conversations/{direct}")).Block);
        Assert.Equal(direct, await OpenAsync(scenario, "liam", "ava"));
        Assert.Equal(["以前说的"], await BodiesAsync(liam, direct));
        Assert.Single(await DirectsOfAsync(scenario, "liam"));
        await liam.FailAsync(
            HttpMethod.Post, $"conversations/{direct}/messages", new { clientMessageId = "x", kind = "text", body = "x" },
            HttpStatusCode.Forbidden, "CHAT_SEND_NOT_ALLOWED");

        await scenario.SyncAsync(Directory(ChatScenario.User("ava", "Ava", ["1001"], [], 30)));
        Assert.Equal("peerNoAccess", Direct(await liam.GetAsync($"conversations/{direct}")).Block);

        await scenario.SyncAsync(ChatScenario.DefaultDirectory);
        Assert.Null(Direct(await liam.GetAsync($"conversations/{direct}")).Block);
        await scenario.As("ava").SayAsync(direct, "我回来了");
        Assert.Equal(["以前说的", "我回来了"], await BodiesAsync(scenario.As("ava"), direct));
    }

    // ------------------------------------------------------------------ 开关

    [Fact]
    public async Task 总开关关着_和没有这个功能一样_已有的记录留着()
    {
        await using var scenario = await ChatScenario.StartAsync();
        // 以前开过，留下一个说过话的私聊。
        await scenario.Database.ExecuteAsync(
            """
            WITH made AS (INSERT INTO conversation (kind, name, direct_user_a, direct_user_b, last_seq) VALUES ('direct', 'direct', 'ava', 'liam', 1) RETURNING id),
                 people AS (INSERT INTO conversation_member (conversation_id, user_guid, joined_via) SELECT id, unnest(ARRAY['ava', 'liam']), 'added' FROM made)
            INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body) SELECT id, 1, 'text', 'ava', 'a', '旧的' FROM made
            """);
        var direct = await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'direct'");
        var liam = scenario.As("liam");

        Assert.False((await liam.GetAsync("me")).GetProperty("canDirect").GetBoolean());
        Assert.Empty(await DirectsOfAsync(scenario, "liam"));
        Assert.Equal(0, (await liam.GetAsync("unread-summary")).GetProperty("unreadCount").GetInt32());
        await liam.FailAsync(HttpMethod.Get, "direct/people", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await liam.FailAsync(HttpMethod.Post, "direct", new { userGuid = "ava" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        await liam.FailAsync(
            HttpMethod.Get, $"conversations/{direct}/messages", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        // 关着的时候总部更不能看。
        await scenario.As("hq").FailAsync(
            HttpMethod.Get, $"conversations/{direct}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        Assert.Empty(await DirectsOfAsync(scenario, "hq", "?all=true"));
    }

    [Fact]
    public async Task 只在一家店试用_两个人都要是这家店的()
    {
        await using var scenario = await ChatScenario.StartAsync(Enabled, ("Chat:Direct:StoreCodes", " 1001 , "));

        Assert.True((await scenario.As("liam").GetAsync("me")).GetProperty("canDirect").GetBoolean());
        Assert.False((await scenario.As("zoe").GetAsync("me")).GetProperty("canDirect").GetBoolean());
        await scenario.As("noah").FailAsync(HttpMethod.Get, "direct/people", null, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        Assert.Equal("ava liam", await PeopleAsync(scenario, "mia"));
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, "direct", new { userGuid = "zoe" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");

        // 聊着聊着对方调去了没开放的店。
        var direct = await OpenAsync(scenario, "liam", "ava");
        await scenario.As("liam").SayAsync(direct, "在吗");
        await scenario.SyncAsync(Directory(ChatScenario.User("ava", "Ava", ["1002"], ["Chat.Use"], 30)));
        Assert.Equal("peerNoAccess", Direct(await scenario.As("liam").GetAsync($"conversations/{direct}")).Block);
        await scenario.As("ava").FailAsync(
            HttpMethod.Get, $"conversations/{direct}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
    }

    // ------------------------------------------------------------------ 推送和通话

    [Fact]
    public async Task 推送标题是对方名字_正文不重复写名字_不限两分钟一条_照样听免打扰_没有提到我()
    {
        await using var scenario = await StartAsync();
        scenario.App.MainApi.OnPush = _ => throw new MainApiUnavailableException("测试：拒绝") { IsRejected = true };
        var direct = await OpenAsync(scenario, "mia", "liam");
        var mainApi = new FakeMainApi();
        var time = new ManualTimeProvider(DateTimeOffset.UtcNow);
        var worker = new PushWorker(
            new PushQueue(time), scenario.Database.DataSource, mainApi, new OnlineUsers(), time, NullLogger<PushWorker>.Instance);
        async Task<MainApiPush?> SayAsync(string body, object? mentions = null)
        {
            var seq = (await scenario.As("mia").SayAsync(direct, body, mentions)).GetProperty("seq").GetInt64();
            Assert.True(await worker.TryPushAsync(new PushJob(Guid.Parse(direct), seq, "mia", false, time.Now), default));
            return mainApi.Pushes.Reader.TryRead(out var push) ? push : null;
        }

        var first = (await SayAsync("在吗"))!;
        Assert.Equal(("Mia", "在吗", "liam"), (first.Title, first.Body, Assert.Single(first.UserGuids)));
        Assert.Equal(direct, first.Data["conversationId"]);
        Assert.Equal("明天 10 点提前来", (await SayAsync("明天 10 点提前来"))!.Body);

        await scenario.As("liam").PatchAsync($"conversations/{direct}/me", new { notifyMuted = true });
        Assert.Null(await SayAsync("免打扰了"));
        // 私聊没有 @：带上也不当数，绕不过免打扰。
        Assert.Null(await SayAsync("@Liam 免打扰了", new[] { "liam" }));
    }

    [Fact]
    public async Task 私聊里能打电话_没有群名_最多两个人_关了接收就打不了()
    {
        await using var scenario = await StartAsync();
        await scenario.RegisterPhoneAsync("liam", "ava");
        var direct = await OpenAsync(scenario, "liam", "ava");
        var (liam, ava) = (scenario.As("liam"), scenario.As("ava"));
        object Call(string target) => new { conversationId = direct, kind = "voice", userGuids = new[] { target }, deviceId = "liam-phone" };

        Assert.Equal("ava", Assert.Single((await liam.GetAsync($"calls/people?conversationId={direct}")).EnumerateArray().ToList())
            .GetProperty("userGuid").GetString());
        var started = await liam.PostAsync("calls", Call("ava"));
        var call = started.GetProperty("call");
        Assert.Equal(("", 2), (call.GetProperty("conversationName").GetString(), call.GetProperty("maxParticipants").GetInt32()));
        Assert.Equal(("Liam", ""), (scenario.App.CallWake.Rings.Single().Call.CallerName, scenario.App.CallWake.Rings.Single().Call.ConversationName));

        // 没接到：推送只写是谁，不写占位的名称；通话记录里也没有。
        var pushed = new List<MainApiPush>();
        scenario.App.MainApi.OnPush = pushed.Add;
        await scenario.OnCall(started.GetProperty("ticket").GetString()!).PostAsync("calls/rt/leave");
        await WaitUntilAsync(() => pushed.Count > 0);
        Assert.Equal(("未接语音通话", "Liam"), (pushed[0].Title, pushed[0].Body));
        Assert.Equal("", (await ava.GetAsync("calls")).GetProperty("items")[0].GetProperty("conversationName").GetString());
        // 只打过电话、没说过话，列表里还是没有。
        Assert.Empty(await DirectsOfAsync(scenario, "ava"));

        // 私聊里加不进第三个人。
        await liam.FailAsync(HttpMethod.Post, "calls", Call("mia"), HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await ava.PutAsync($"conversations/{direct}/receiving", new { receiving = false });
        await liam.FailAsync(HttpMethod.Post, "calls", Call("ava"), HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
    }

    // ------------------------------------------------------------------ 调取

    [Fact]
    public async Task 调取_先留记录再导出_一方删掉的也在_范围按悉尼时间()
    {
        await using var scenario = await StartAsync();
        var direct = await OpenAsync(scenario, "liam", "ava");
        await scenario.As("liam").SayAsync(direct, "第一条\n第二行");
        await scenario.As("ava").SayAsync(direct, "别再发了", replyToSeq: 1);
        var recalled = await scenario.As("liam").SayAsync(direct, "撤回的原文");
        await scenario.As("liam").PostAsync($"messages/{recalled.GetProperty("id").GetString()}/recall");
        var picture = await scenario.UploadAsync("liam", direct);
        await scenario.As("liam").PostAsync($"conversations/{direct}/messages", new { clientMessageId = "p", kind = "image", attachmentId = picture });
        await scenario.As("liam").SayAsync(direct, "范围外的");
        var file = await scenario.UploadAsync("liam", direct, "file");
        await scenario.As("liam").PostAsync($"conversations/{direct}/messages", new { clientMessageId = "f", kind = "file", attachmentId = file });
        // 悉尼夏令时 UTC+11：第 1 条是 12-01 零点整，第 5 条是 12-03 零点整。
        await scenario.Database.ExecuteAsync(
            """
            UPDATE message SET created_at = CASE seq WHEN 1 THEN '2026-11-30T13:00:00Z' WHEN 5 THEN '2026-12-02T13:00:00Z'
                                                     ELSE '2026-12-01T01:30:00Z' END::timestamptz
            """);
        await scenario.As("liam").DeleteAsync($"conversations/{direct}/my-messages");

        var (code, output, errors) = await ExportAsync(scenario, "ava", "liam");
        Assert.True(code == 0, errors);
        Assert.Contains("私聊记录：Ava（Kotara） 和 Liam（Kotara）", output);
        Assert.Contains("1. [2026-12-01 00:00:00] Liam：第一条" + Environment.NewLine + "        第二行", output);
        Assert.Contains("2. [2026-12-01 12:30:00] Ava（回复第 1 条）：别再发了", output);
        Assert.Contains("3. [2026-12-01 12:30:00] Liam：[", output);
        Assert.Contains("[图片] https://", output);
        Assert.Contains("[文件] 圣诞排班表.xlsx https://", output);
        Assert.DoesNotContain("撤回的原文", output);
        Assert.DoesNotContain("范围外的", output);
        Assert.Equal("server:Sean|ava,liam|Kelvin|投诉 12-02|2026-12-01|2026-12-02", await scenario.Database.ScalarAsync<string>(
            """
            SELECT min(actor_guid) || '|' || string_agg(target_guid, ',' ORDER BY target_guid) || '|' || min(detail ->> 'approvedBy')
                   || '|' || min(detail ->> 'reason') || '|' || min(detail ->> 'from') || '|' || min(detail ->> 'to')
            FROM audit_log WHERE action = 'direct_exported'
            """));
    }

    [Fact]
    public async Task 调取_参数不全_找不到人_同名_没有私聊_都不导出也不留记录()
    {
        await using var scenario = await StartAsync();
        await scenario.SyncAsync(Directory(ChatScenario.User("ava2", "Ava", ["1002"], ["Chat.Use"], 30)));
        await scenario.As("liam").SayAsync(await OpenAsync(scenario, "liam", "ava"), "x");

        var export = new DirectExport(scenario.Database.DataSource, scenario.App.ObjectStore, TimeProvider.System);
        Assert.Equal(2, await export.RunAsync(["--direct-export", "--user-a=liam", "--user-b=ava"], TextWriter.Null, TextWriter.Null, default));
        Assert.Contains("找不到「谁谁」", (await ExportAsync(scenario, "liam", "谁谁")).Errors);
        // 同名的列出来让人挑，不替他选；写账号编号就没有歧义。
        var (code, output, errors) = await ExportAsync(scenario, "Liam", "Ava");
        Assert.Equal((2, ""), (code, output));
        Assert.Contains("ava2  Ava（Glendale）", errors);
        Assert.Contains("没有私聊", (await ExportAsync(scenario, "liam", "ava2")).Errors);
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE action = 'direct_exported'"));

        // 按姓名找得到唯一的人时也行，大小写不论。
        Assert.Equal(0, (await ExportAsync(scenario, "LIAM", "ava", "2026-01-01", "2099-01-01")).Code);
    }

    // ------------------------------------------------------------------ 工具

    /// <summary>在默认的六个人上加人、换掉同编号的人，或者去掉一个人。</summary>
    private static MainApiDirectory Directory(params MainApiUser[] changed) => Directory(null, changed);

    private static MainApiDirectory Directory(string? without, params MainApiUser[] changed) =>
        ChatScenario.DefaultDirectory with
        {
            Users = ChatScenario.DefaultDirectory.Users
                .Where(user => user.UserGuid != without && !changed.Any(other => other.UserGuid == user.UserGuid))
                .Concat(changed)
                .ToList(),
        };

    private static async Task<string> OpenAsync(ChatScenario scenario, string from, string to) =>
        (await scenario.As(from).PostAsync("direct", new { userGuid = to })).GetProperty("conversation").GetProperty("id").GetString()!;

    private static async Task<string> PeopleAsync(ChatScenario scenario, string userGuid) =>
        string.Join(' ', (await scenario.As(userGuid).GetAsync("direct/people")).EnumerateArray()
            .Select(person => person.GetProperty("userGuid").GetString()).Order(StringComparer.Ordinal));

    private static async Task<JsonElement> PersonAsync(ChatScenario scenario, string userGuid, string target) =>
        (await scenario.As(userGuid).GetAsync("direct/people")).EnumerateArray()
        .Single(person => person.GetProperty("userGuid").GetString() == target);

    private static async Task<List<JsonElement>> DirectsOfAsync(ChatScenario scenario, string userGuid, string query = "") =>
        (await scenario.As(userGuid).GetAsync($"conversations{query}")).EnumerateArray()
        .Where(item => item.GetProperty("kind").GetString() == "direct").ToList();

    private static async Task<List<string?>> BodiesAsync(ChatClient client, string conversationId) =>
        (await client.GetAsync($"conversations/{conversationId}/messages")).GetProperty("items").EnumerateArray()
        .Select(item => item.GetProperty("body").GetString()).ToList();

    private static IEnumerable<string?> StoreNames(JsonElement person) =>
        person.GetProperty("stores").EnumerateArray().Select(store => store.GetProperty("storeName").GetString());

    private static (string? Block, bool Receiving, bool CanRefuse) Direct(JsonElement detail)
    {
        var direct = detail.GetProperty("direct");
        // 能不能发和阻断原因必须一致，App 两个都看。
        Assert.Equal(
            direct.GetProperty("block").ValueKind == JsonValueKind.Null, detail.GetProperty("permissions").GetProperty("canSend").GetBoolean());
        return (direct.GetProperty("block").GetString(), direct.GetProperty("receiving").GetBoolean(), direct.GetProperty("canRefuse").GetBoolean());
    }

    private static Task<long> CountDirectAsync(ChatScenario scenario) =>
        scenario.Database.ScalarAsync<long>("SELECT count(*) FROM conversation WHERE kind = 'direct'");

    private static async Task<(int Code, string Output, string Errors)> ExportAsync(
        ChatScenario scenario, string first, string second, string from = "2026-12-01", string to = "2026-12-02")
    {
        var (output, errors) = (new StringWriter(), new StringWriter());
        var code = await new DirectExport(scenario.Database.DataSource, scenario.App.ObjectStore, TimeProvider.System).RunAsync(
            [
                DirectExport.Switch, $"--user-a={first}", $"--user-b={second}", $"--from={from}", $"--to={to}",
                "--reason=投诉 12-02", "--approved-by=Kelvin", "--operator=Sean",
            ],
            output, errors, default);
        return (code, output.ToString(), errors.ToString());
    }

    private static async Task WaitUntilAsync(Func<bool> ready)
    {
        for (var attempt = 0; attempt < 100 && !ready(); attempt++)
        {
            await Task.Delay(100);
        }

        Assert.True(ready());
    }
}
