using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Tests.Infrastructure;

namespace BlazorApp.Chat.Tests;

public sealed class ConversationTests
{
    [Fact]
    public async Task 只有总部能建群_一家店一个门店群_解散后可以重建()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var request = new { kind = "store", storeCode = "1001", name = " Kotara 门店群 ", memberGuids = new[] { "mia", "liam", "mia" } };
        await scenario.As("mia").FailAsync(HttpMethod.Post, "conversations", request, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        var created = await scenario.As("hq").PostAsync("conversations", request);
        var conversation = created.GetProperty("conversation");
        Assert.Equal("Kotara 门店群", conversation.GetProperty("name").GetString());
        Assert.Equal(2, conversation.GetProperty("memberCount").GetInt64());
        // 建的人没选自己，就不在群里。
        Assert.False(conversation.GetProperty("isMember").GetBoolean());
        Assert.Equal(JsonValueKind.Null, conversation.GetProperty("lastMessage").ValueKind);

        await scenario.As("hq").FailAsync(
            HttpMethod.Post, "conversations", request, HttpStatusCode.Conflict, ChatErrorCodes.StoreGroupExists);

        var id = conversation.GetProperty("id").GetString();
        await scenario.As("mia").FailAsync(HttpMethod.Delete, $"conversations/{id}", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("hq").DeleteAsync($"conversations/{id}");
        await scenario.As("mia").FailAsync(
            HttpMethod.Get, $"conversations/{id}", null, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        await scenario.As("hq").PostAsync("conversations", request);
        Assert.Equal(
            "conversation_created,conversation_dissolved,conversation_created",
            await scenario.Database.ScalarAsync<string>("SELECT string_agg(action, ',' ORDER BY id) FROM audit_log"));
    }

    [Fact]
    public async Task 内部接口建门店群_和App里建的是同一份规则_建的人必须是管理员_密钥不对404()
    {
        // 服务要求内部密钥至少 32 个字符。
        const string key = "store-groups-internal-key-0123456789";
        await using var scenario = await ChatScenario.StartAsync(("Chat:Intercom:InternalKey", key));
        async Task<(HttpStatusCode Status, JsonElement Json)> CreateAsync(object body, string with = key)
        {
            using var http = scenario.App.CreateClient();
            using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/store-groups")
            {
                Content = System.Net.Http.Json.JsonContent.Create(body),
            };
            request.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", with);
            using var response = await http.SendAsync(request);
            var text = await response.Content.ReadAsStringAsync();
            return (response.StatusCode, text.Length == 0 ? default : JsonSerializer.Deserialize<JsonElement>(text));
        }

        var body = new { actorGuid = "hq", storeCode = "1002", name = " Glendale ", memberGuids = new[] { "noah", "zoe" } };
        // 密钥不对：和别的内部接口一样回 404，不透露有这个接口。
        Assert.Equal(HttpStatusCode.NotFound, (await CreateAsync(body, key + "x")).Status);
        // 没说是谁建的。
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateAsync(new { storeCode = "1002", name = "Glendale", memberGuids = new[] { "noah" } })).Status);
        // 店长不行，必须是管理员。
        var (status, json) = await CreateAsync(body with { actorGuid = "noah" });
        Assert.Equal(HttpStatusCode.Forbidden, status);
        Assert.Equal(ChatErrorCodes.Forbidden, json.GetProperty("errorCode").GetString());
        // 一个人都没选、分店不存在：由建群那份规则拦下。
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateAsync(body with { memberGuids = [] })).Status);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateAsync(body with { storeCode = "9999" })).Status);
        Assert.Equal(0, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM conversation WHERE kind = 'store'"));

        (status, json) = await CreateAsync(body);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(2, json.GetProperty("memberCount").GetInt64());
        var id = json.GetProperty("id").GetString();

        // 群里的人在 App 里看到的和管理员亲手建的一样：群名去掉首尾空格、本店的人默认置顶、建的人没选自己就不在群里。
        var mine = (await scenario.As("noah").GetAsync($"conversations/{id}")).GetProperty("conversation");
        Assert.Equal("Glendale", mine.GetProperty("name").GetString());
        Assert.Equal("1002", mine.GetProperty("storeCode").GetString());
        Assert.True(mine.GetProperty("pinned").GetBoolean());
        Assert.False((await scenario.As("hq").GetAsync($"conversations/{id}")).GetProperty("conversation").GetProperty("isMember").GetBoolean());
        Assert.Equal(
            "hq|created|2",
            await scenario.Database.ScalarAsync<string>(
                "SELECT (payload -> 'actor' ->> 'userGuid') || '|' || (payload ->> 'event') || '|' || jsonb_array_length(payload -> 'targets') "
                + $"FROM message WHERE conversation_id = '{id}' AND kind = 'system'"));
        Assert.Equal(
            "hq|conversation_created",
            await scenario.Database.ScalarAsync<string>("SELECT actor_guid || '|' || action FROM audit_log"));

        // 这家店已经有群了：再建一次回 409，不会多出一个。
        (status, json) = await CreateAsync(body);
        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal(ChatErrorCodes.StoreGroupExists, json.GetProperty("errorCode").GetString());
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM conversation WHERE kind = 'store'"));
    }

    [Fact]
    public async Task 两个人同时建同一家店的群_只成功一个()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(async _ =>
        {
            try
            {
                await scenario.CreateStoreGroupAsync("mia");
                return true;
            }
            catch (Xunit.Sdk.XunitException)
            {
                return false;
            }
        }));
        Assert.Single(results, succeeded => succeeded);
    }

    [Theory]
    [InlineData("""{"kind":"store","storeCode":"9999","name":"x","memberGuids":["mia"]}""")]
    [InlineData("""{"kind":"store","name":"x","memberGuids":["mia"]}""")]
    [InlineData("""{"kind":"announcement","name":"x","memberGuids":["mia"]}""")]
    [InlineData("""{"kind":"group","name":"  ","memberGuids":["mia"]}""")]
    [InlineData("""{"kind":"group","name":"x","memberGuids":[]}""")]
    [InlineData("""{"kind":"group","name":"x","memberGuids":["mia","nobody"]}""")]
    [InlineData("""{"kind":"group","name":"a\u0000b","memberGuids":["mia"]}""")]
    [InlineData("""{"kind":"group","name":"x","memberGuids":"mia"}""")]
    [InlineData("""not json""")]
    public async Task 建群参数不对_400_什么都没建(string body)
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.As("hq").FailAsync(HttpMethod.Post, "conversations", body, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM conversation"));
    }

    [Fact]
    public async Task 店长拉人_管理的几家店都能拉_混进一个别店的就整批不拉()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.SyncAsync(ChatScenario.MultiStoreDirectory);
        var group = await scenario.CreateGroupAsync("max", "hq");
        var path = $"conversations/{group}/members";

        // uma 在 1003，max 对那家店只能查看。
        await scenario.As("max").FailAsync(
            HttpMethod.Post, path, new { userGuids = new[] { "liam", "uma" } }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        var detail = await scenario.As("max").PostAsync(path, new { userGuids = new[] { "liam", "zoe" } });
        Assert.Equal(["HQ", "Liam", "Max", "Zoe"], detail.GetProperty("members").EnumerateArray()
            .Select(member => member.GetProperty("displayName").GetString()!).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task 店长拉人_只能拉自己分店的_而且自己要在群里()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var path = $"conversations/{group}/members";

        var detail = await scenario.As("mia").PostAsync(path, new { userGuids = new[] { "ava", "liam" } });
        Assert.Equal(3, detail.GetProperty("members").GetArrayLength());
        // 已经在群里的 Liam 不算新拉的。
        var system = (await scenario.As("liam").GetAsync($"conversations/{group}")).GetProperty("conversation").GetProperty("lastMessage");
        Assert.Equal("members_added", system.GetProperty("payload").GetProperty("event").GetString());
        Assert.Equal("Mia", system.GetProperty("payload").GetProperty("actor").GetProperty("displayName").GetString());
        Assert.Equal("Ava", Assert.Single(system.GetProperty("payload").GetProperty("targets").EnumerateArray()).GetProperty("displayName").GetString());

        await scenario.As("mia").FailAsync(
            HttpMethod.Post, path, new { userGuids = new[] { "zoe" } }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, path, new { userGuids = new[] { "ava" } }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("noah").FailAsync(
            HttpMethod.Post, path, new { userGuids = new[] { "zoe" } }, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        // 总部不在群里也能拉任何人。
        await scenario.As("hq").PostAsync(path, new { userGuids = new[] { "zoe", "hq" } });
        Assert.Equal(5L, await scenario.Database.ScalarAsync<long>(
            $"SELECT count(*) FROM conversation_member WHERE conversation_id = '{group}' AND left_at IS NULL"));
    }

    [Fact]
    public async Task 移人和退群()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var storeGroup = await scenario.CreateStoreGroupAsync("mia", "liam", "ava", "zoe", "hq");
        var mia = scenario.As("mia");

        // 门店群：本店店长能移走别家店来的人，不能移走总部和自己；店员谁也移不了。
        await mia.DeleteAsync($"conversations/{storeGroup}/members/zoe");
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"conversations/{storeGroup}/messages", null, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        foreach (var target in new[] { "hq", "mia", "nobody" })
        {
            await mia.FailAsync(
                HttpMethod.Delete, $"conversations/{storeGroup}/members/{target}", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        }

        await scenario.As("liam").FailAsync(
            HttpMethod.Delete, $"conversations/{storeGroup}/members/ava", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{storeGroup}/leave", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        // 重复移同一个人也算成功，但不会多一条系统消息。
        var before = await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message");
        await mia.DeleteAsync($"conversations/{storeGroup}/members/zoe");
        Assert.Equal(before, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message"));

        // 普通群：店长只能移自己分店的人；谁都可以自己退。
        var group = await scenario.CreateGroupAsync("mia", "noah", "liam", "zoe");
        await mia.FailAsync(
            HttpMethod.Delete, $"conversations/{group}/members/zoe", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await mia.DeleteAsync($"conversations/{group}/members/liam");
        await scenario.As("noah").PostAsync($"conversations/{group}/leave");
        var detail = await mia.GetAsync($"conversations/{group}");
        Assert.Equal(["Mia", "Zoe"], detail.GetProperty("members").EnumerateArray().Select(m => m.GetProperty("displayName").GetString()));
        Assert.Equal(
            "member_left",
            detail.GetProperty("conversation").GetProperty("lastMessage").GetProperty("payload").GetProperty("event").GetString());

        // 再拉回来，前面的消息不算未读，只有「拉进群」这一条。
        await mia.PostAsync($"conversations/{group}/members", new { userGuids = new[] { "liam" } });
        Assert.Equal(1, Find(await scenario.As("liam").GetAsync("conversations"), group).GetProperty("unreadCount").GetInt64());
    }

    [Fact]
    public async Task 公告群_只有总部能发_不能退出解散拉人_普通员工看不到名单()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var id = await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'announcement'");
        var message = new { clientMessageId = "a", kind = "text", body = "x" };

        await scenario.As("hq").SayAsync(id.ToString(), "圣诞季营业时间");
        foreach (var (method, path, body, code) in new (HttpMethod, string, object?, string)[]
                 {
                     (HttpMethod.Post, "messages", message, ChatErrorCodes.SendNotAllowed),
                     (HttpMethod.Post, "leave", null, ChatErrorCodes.Forbidden),
                     (HttpMethod.Post, "members", new { userGuids = new[] { "liam" } }, ChatErrorCodes.Forbidden),
                     (HttpMethod.Delete, "members/liam", null, ChatErrorCodes.Forbidden),
                 })
        {
            await scenario.As("mia").FailAsync(method, $"conversations/{id}/{path}", body, HttpStatusCode.Forbidden, code);
        }

        await scenario.As("hq").FailAsync(HttpMethod.Delete, $"conversations/{id}", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        Assert.Equal(0, (await scenario.As("mia").GetAsync($"conversations/{id}")).GetProperty("members").GetArrayLength());
        Assert.Equal(6, (await scenario.As("hq").GetAsync($"conversations/{id}")).GetProperty("members").GetArrayLength());
    }

    [Fact]
    public async Task 列表_置顶在前_按最后消息排_可以按群名和成员搜_免打扰不进汇总()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "zoe");
        var storeGroup = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.As("mia").SayAsync(group, "@Liam 看一下", new[] { "liam" });
        await scenario.As("mia").SayAsync(storeGroup, "早");
        var liam = scenario.As("liam");

        var list = (await liam.GetAsync("conversations")).EnumerateArray().ToList();
        // 本店门店群和公告默认置顶。
        Assert.Equal(["store", "announcement", "group"], list.Select(item => item.GetProperty("kind").GetString()));
        Assert.Equal(["Liam", "Mia", "Zoe"], list[2].GetProperty("avatarNames").EnumerateArray().Select(name => name.GetString()));
        Assert.Equal(2, list[2].GetProperty("firstUnreadMentionSeq").GetInt64());
        Assert.Equal(group, Assert.Single((await liam.GetAsync("conversations?keyword=zoe")).EnumerateArray()).GetProperty("id").GetString());
        Assert.Equal(storeGroup, Assert.Single((await liam.GetAsync("conversations?keyword=kotara")).EnumerateArray()).GetProperty("id").GetString());

        Assert.Equal((4, 1), Summary(await liam.GetAsync("unread-summary")));
        await liam.PatchAsync($"conversations/{group}/me", new { notifyMuted = true });
        Assert.Equal((2, 1), Summary(await liam.GetAsync("unread-summary")));
        await liam.PatchAsync($"conversations/{group}/me", new { pinned = true });
        var updated = Find(await liam.GetAsync("conversations"), group);
        Assert.True(updated.GetProperty("pinned").GetBoolean());
        Assert.True(updated.GetProperty("notifyMuted").GetBoolean());

        static (long, long) Summary(JsonElement json) =>
            (json.GetProperty("unreadCount").GetInt64(), json.GetProperty("mentionedConversationCount").GetInt64());
    }

    private static JsonElement Find(JsonElement list, string id) =>
        list.EnumerateArray().Single(item => item.GetProperty("id").GetString() == id);
}
