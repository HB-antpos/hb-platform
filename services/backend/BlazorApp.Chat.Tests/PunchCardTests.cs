using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using BlazorApp.Chat.Tests.Infrastructure;

namespace BlazorApp.Chat.Tests;

/// <summary>打卡卡片：进对应的门店群，只发一张，不推送、不算未读，不能被引用和撤回。</summary>
public sealed class PunchCardTests
{
    private const string Key = "0123456789abcdef0123456789abcdef-test";

    [Fact]
    public async Task 进这家店的门店群_内容照原样_马上出现在聊天页和列表里()
    {
        await using var scenario = await StartAsync();
        var kotara = await scenario.CreateStoreGroupAsync("mia", "liam");
        var glendale = await scenario.CreateStoreGroupOfAsync("1002", "Glendale 门店群", "zoe");
        await using var listener = await ChatListener.ConnectAsync(scenario, "mia");

        // 打卡的人可以不在群里，也可以不能用群聊。
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, ClockIn("punch:1", "someone", "Sophie")));

        var pushed = await listener.NextAsync("message");
        Assert.Equal((kotara, "punch"), (pushed.GetProperty("conversationId").GetString(), pushed.GetProperty("kind").GetString()));
        Assert.Equal(JsonValueKind.Null, pushed.GetProperty("sender").ValueKind);
        var last = (await FindAsync(scenario, "liam", kotara)).GetProperty("lastMessage");
        var payload = last.GetProperty("payload");
        Assert.Equal(("someone", "Sophie"), (
            payload.GetProperty("person").GetProperty("userGuid").GetString(), payload.GetProperty("person").GetProperty("displayName").GetString()));
        Assert.Equal(
            ("clock_in", "late", "09:08", "09:00", "17:30"),
            (Text(payload, "event"), Text(payload, "tone"), Text(payload, "time"), Text(payload, "rosterStart"), Text(payload, "rosterEnd")));
        Assert.Equal("system", (await FindAsync(scenario, "zoe", glendale)).GetProperty("lastMessage").GetProperty("kind").GetString());

        static string? Text(JsonElement json, string name) => json.GetProperty(name).GetString();
    }

    [Fact]
    public async Task 同一张重发只有一条_没有门店群的店不发_解散重建后也不会再发一遍()
    {
        await using var scenario = await StartAsync();
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, ClockIn("punch:0")));
        var group = await scenario.CreateStoreGroupAsync("mia");

        var statuses = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => PostAsync(scenario, ClockIn("punch:1"))));
        Assert.All(statuses, status => Assert.Equal(HttpStatusCode.OK, status));
        Assert.Equal(1L, await CountAsync());

        await scenario.As("hq").DeleteAsync($"conversations/{group}");
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, ClockIn("punch:2")));
        await scenario.CreateStoreGroupAsync("mia");
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, ClockIn("punch:1")));
        Assert.Equal(1L, await CountAsync());

        Task<long> CountAsync() => scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'punch'");
    }

    [Fact]
    public async Task 不算未读_序号照样连续_已读到中间和全部读完都算得对()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var liam = scenario.As("liam");
        await liam.PostAsync($"conversations/{group}/read", new { seq = 1 });
        var before = (await liam.GetAsync("unread-summary")).GetProperty("unreadCount").GetInt64();

        await PostAsync(scenario, ClockIn("punch:1"));
        Assert.Equal((2, 0), await StateAsync());
        await scenario.As("mia").SayAsync(group, "早");
        await PostAsync(scenario, ClockIn("punch:2"));
        Assert.Equal((4, 1), await StateAsync());
        Assert.Equal(before + 1, (await liam.GetAsync("unread-summary")).GetProperty("unreadCount").GetInt64());

        Assert.Equal((2, 1), await ReadAsync(2));
        Assert.Equal((3, 0), await ReadAsync(3));
        Assert.Equal((4, 0), await ReadAsync(4));

        async Task<(long, long)> StateAsync()
        {
            var summary = await FindAsync(scenario, "liam", group);
            return (summary.GetProperty("lastSeq").GetInt64(), summary.GetProperty("unreadCount").GetInt64());
        }

        async Task<(long, long)> ReadAsync(long seq)
        {
            var read = await liam.PostAsync($"conversations/{group}/read", new { seq });
            return (read.GetProperty("lastReadSeq").GetInt64(), read.GetProperty("unreadCount").GetInt64());
        }
    }

    [Fact]
    public async Task 前面只有打卡卡片没看_自己拉人不算自己的未读_有别人的消息没看就照旧()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var mia = scenario.As("mia");
        await mia.PostAsync($"conversations/{group}/read", new { seq = 1 });
        await PostAsync(scenario, ClockIn("punch:1"));

        await mia.PostAsync($"conversations/{group}/members", new { userGuids = new[] { "ava" } });
        Assert.Equal(0, (await FindAsync(scenario, "mia", group)).GetProperty("unreadCount").GetInt64());

        await scenario.As("liam").SayAsync(group, "早");
        await PostAsync(scenario, ClockIn("punch:2"));
        await mia.DeleteAsync($"conversations/{group}/members/ava");
        Assert.Equal(2, (await FindAsync(scenario, "mia", group)).GetProperty("unreadCount").GetInt64());
    }

    [Fact]
    public async Task 不推送_不能引用_不能撤回_员工自己发不了()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await PostAsync(scenario, ClockIn("punch:1", "liam", "Liam"));
        var id = (await FindAsync(scenario, "mia", group)).GetProperty("lastMessage").GetProperty("id").GetString();

        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "r", kind = "text", body = "x", replyToSeq = 2 },
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "p", kind = "punch", body = "x" },
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, $"messages/{id}/recall", null, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);

        // 再发一条普通消息：推出去的第一条就是它，说明前面的卡片没有推。
        await scenario.As("mia").SayAsync(group, "价签打好了");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var push = await scenario.App.MainApi.Pushes.Reader.ReadAsync(timeout.Token);
        Assert.Contains("价签打好了", push.Body);
    }

    [Theory]
    [InlineData("""{}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":" ","event":"clock_in","tone":"late","time":"09:08"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"overtime","tone":"late","time":"09:08"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"clock_in","tone":"purple","time":"09:08"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"clock_in","tone":"late","time":"9:08 am"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"clock_in","tone":"late","time":"09:08","rosterStart":"09:00"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"not_clocked_in"}""")]
    [InlineData("""{"key":"k","storeCode":"1001","userGuid":"liam","name":"Liam","event":"meal_ended","time":"12:31"}""")]
    public async Task 内容不对_回400_什么都不写(string body)
    {
        await using var scenario = await StartAsync();
        await scenario.CreateStoreGroupAsync("mia");

        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(scenario, JsonSerializer.Deserialize<JsonElement>(body)));
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'punch'"));
    }

    [Fact]
    public async Task 用餐和未打卡也收_密钥不对一律404()
    {
        await using var scenario = await StartAsync();
        await scenario.CreateStoreGroupAsync("mia");

        foreach (var card in new object[]
                 {
                     new { key = "a", storeCode = "1001", userGuid = "liam", name = "Liam", @event = "meal_started", time = "12:31" },
                     new { key = "b", storeCode = "1001", userGuid = "liam", name = "Liam", @event = "meal_ended", time = "12:31", endTime = "13:02" },
                     new { key = "c", storeCode = "1001", userGuid = "ava", name = "Ava", @event = "not_clocked_in", rosterStart = "09:00", rosterEnd = "17:30" },
                 })
        {
            Assert.Equal(HttpStatusCode.NotFound, await PostAsync(scenario, card, null));
            Assert.Equal(HttpStatusCode.NotFound, await PostAsync(scenario, card, Key + "x"));
            Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, card));
        }

        Assert.Equal(3L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'punch'"));
    }

    [Fact]
    public async Task 当天的打卡原样存进消息_同一天再来一条是新消息_不带的照收()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia");
        const string day = """{"key":"1001|liam|2026-12-26","workDate":"2026-12-26","utcOffsetMinutes":600,"shifts":[{"rosterStart":"09:00","rosterEnd":"17:30","segments":[{"in":"08:55","inTone":"on_time","out":"16:00","outTone":"early"}]},{"rosterStart":null,"rosterEnd":null,"segments":[]}],"meals":[{"start":"12:31","end":null}]}""";

        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, WithDay("punch:1", day)));
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, WithDay("punch:2", day)));

        var last = (await FindAsync(scenario, "mia", group)).GetProperty("lastMessage");
        Assert.Equal(3, last.GetProperty("seq").GetInt64());
        Assert.True(
            JsonNode.DeepEquals(JsonNode.Parse(day), JsonNode.Parse(last.GetProperty("payload").GetProperty("day").GetRawText())),
            last.GetProperty("payload").GetRawText());
        Assert.Equal("clock_in", last.GetProperty("payload").GetProperty("event").GetString());

        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, ClockIn("punch:3")));
        Assert.Equal(3L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'punch'"));
    }

    [Fact]
    public async Task 当天的打卡格式不对_回400_什么都不写()
    {
        await using var scenario = await StartAsync();
        await scenario.CreateStoreGroupAsync("mia");
        const string shift = """{"rosterStart":"09:00","rosterEnd":"17:30","segments":[{"in":"08:55","inTone":"on_time","out":null,"outTone":null}]}""";
        static string Day(string shifts, string meals = "[]", string key = "k", string date = "2026-12-26", int offset = 600) =>
            $$"""{"key":"{{key}}","workDate":"{{date}}","utcOffsetMinutes":{{offset}},"shifts":{{shifts}},"meals":{{meals}}}""";

        foreach (var bad in new[]
                 {
                     "{}",
                     Day("[]"),
                     Day("[null]"),
                     Day($"[{shift}]", key: " "),
                     Day($"[{shift}]", date: "26/12/2026"),
                     Day($"[{shift}]", offset: 9999),
                     Day($"[{shift}]", meals: "null"),
                     Day($"[{shift}]", meals: """[{"start":"中午","end":null}]"""),
                     Day($"[{string.Join(',', Enumerable.Repeat(shift, 51))}]"),
                     Day($"[{shift.Replace("\"17:30\"", "null")}]"),
                     Day($"[{shift.Replace("08:55", "8:55 am")}]"),
                     Day($"[{shift.Replace("on_time", "purple")}]"),
                     Day($"[{shift.Replace("\"in\":\"08:55\",\"inTone\":\"on_time\"", "\"in\":null,\"inTone\":null")}]"),
                 })
        {
            Assert.True(await PostAsync(scenario, WithDay("punch:bad", bad)) == HttpStatusCode.BadRequest, bad);
        }
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, WithDay("punch:ok", Day($"[{shift}]"))));
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'punch'"));
    }

    private static JsonObject WithDay(string key, string day)
    {
        var card = JsonSerializer.SerializeToNode(ClockIn(key))!.AsObject();
        card["day"] = JsonNode.Parse(day);
        return card;
    }

    private static Task<ChatScenario> StartAsync() => ChatScenario.StartAsync(("Chat:Intercom:InternalKey", Key));

    private static object ClockIn(string key, string userGuid = "liam", string name = "Liam") => new
    {
        key, storeCode = "1001", userGuid, name, @event = "clock_in", tone = "late", time = "09:08", rosterStart = "09:00", rosterEnd = "17:30",
    };

    private static async Task<JsonElement> FindAsync(ChatScenario scenario, string userGuid, string group) =>
        (await scenario.As(userGuid).GetAsync("conversations")).EnumerateArray().Single(item => item.GetProperty("id").GetString() == group);

    private static async Task<HttpStatusCode> PostAsync(ChatScenario scenario, object card, string? key = Key)
    {
        using var http = scenario.App.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/punch-card") { Content = JsonContent.Create(card) };
        if (key != null)
        {
            request.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", key);
        }

        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }
}
