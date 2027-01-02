using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Roster;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

/// <summary>门店群顶上的排班：主后台发来整周内容，原地更新；有人改的才出提示、才推送。</summary>
public sealed class RosterTests
{
    private const string Key = "0123456789abcdef0123456789abcdef-test";

    /// <summary>布里斯班，全年 UTC+10。</summary>
    private const int Offset = 600;

    private static readonly DateOnly Today = DateOnly.FromDateTime(DateTime.UtcNow.AddMinutes(Offset));
    private static readonly DateOnly Monday = Today.AddDays(-(((int)Today.DayOfWeek + 6) % 7));

    [Fact]
    public async Task 整周内容原地更新_只给本周和下周_内容没变不算新的一版_对账发现的变化不出提示不推送()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        var liam = scenario.As("liam");

        // 还没发来过：没有这一行。
        var empty = await liam.GetAsync($"conversations/{group}/roster");
        Assert.Equal((JsonValueKind.Null, 0), (empty.GetProperty("today").ValueKind, empty.GetProperty("weeks").GetArrayLength()));

        // 发来的顺序是乱的，存下来按日期、时间排。
        await ApplyAsync(scenario, Week(Monday, true, Shift("liam", "Liam", 3, "09:00", "17:30"), Shift("ava", "Ava", 0, "12:00", "20:00")));
        var view = await liam.GetAsync($"conversations/{group}/roster");
        Assert.Equal(Text(Today), view.GetProperty("today").GetString());
        var week = Assert.Single(view.GetProperty("weeks").EnumerateArray());
        Assert.Equal((Text(Monday), true, 1), (
            week.GetProperty("weekStart").GetString(), week.GetProperty("published").GetBoolean(), week.GetProperty("version").GetInt32()));
        Assert.Equal(JsonValueKind.Null, week.GetProperty("changedBy").ValueKind);
        Assert.Equal(
            [("ava", "Ava", Text(Monday), "12:00", "20:00"), ("liam", "Liam", Text(Monday.AddDays(3)), "09:00", "17:30")],
            week.GetProperty("shifts").EnumerateArray().Select(shift => (
                shift.GetProperty("userGuid").GetString()!, shift.GetProperty("displayName").GetString()!,
                shift.GetProperty("date").GetString()!, shift.GetProperty("start").GetString()!, shift.GetProperty("end").GetString()!)));

        // 每 30 分钟对账会把同样的内容再发一遍：不算新的一版。
        await ApplyAsync(scenario, Week(Monday, true, Shift("ava", "Ava", 0, "12:00", "20:00"), Shift("liam", "Liam", 3, "09:00", "17:30")));
        Assert.Equal(1, await VersionAsync(Monday));

        // 内容变了才加一。下周还没发布也返回（「下周还没发布」）；上周的不给。
        await ApplyAsync(scenario, Week(Monday, true, Shift("liam", "Liam", 3, "10:00", "18:30")));
        await ApplyAsync(scenario, Week(Monday.AddDays(7), false));
        await ApplyAsync(scenario, Week(Monday.AddDays(-7), true));
        var weeks = (await liam.GetAsync($"conversations/{group}/roster")).GetProperty("weeks").EnumerateArray().ToList();
        Assert.Equal(
            [(Text(Monday), true, 2), (Text(Monday.AddDays(7)), false, 1)],
            weeks.Select(item => (
                item.GetProperty("weekStart").GetString()!, item.GetProperty("published").GetBoolean(), item.GetProperty("version").GetInt32())));

        // 这些都没有「谁改的」：只更新内容，群里不出提示，也不推送。
        Assert.Equal(["created"], await EventsAsync(liam, group));
        Assert.False(scenario.App.MainApi.Pushes.Reader.TryRead(out _));

        // 总部不在群里也能看；不在群里的普通人看不到；普通群没有这一行。
        Assert.Equal(2, (await scenario.As("hq").GetAsync($"conversations/{group}/roster")).GetProperty("weeks").GetArrayLength());
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"conversations/{group}/roster", null, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);
        var other = await scenario.CreateGroupAsync("mia", "liam");
        Assert.Equal(0, (await liam.GetAsync($"conversations/{other}/roster")).GetProperty("weeks").GetArrayLength());

        // 主后台超过 3 小时没来对账（挂了，或者开关关了）：不再显示，不留一条过期的排班挂着。
        await scenario.Database.ExecuteAsync("UPDATE store_roster SET synced_at = now() - interval '181 minutes'");
        Assert.Equal(0, (await liam.GetAsync($"conversations/{group}/roster")).GetProperty("weeks").GetArrayLength());

        // 过去很久的排班会被清掉。
        await ApplyAsync(scenario, Week(Monday.AddDays(-63), true));
        await scenario.App.Services.GetRequiredService<CleanupService>().RunAsync(CancellationToken.None);
        Assert.Equal(3L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM store_roster"));

        Task<int> VersionAsync(DateOnly weekStart) => scenario.Database.ScalarAsync<int>(
            $"SELECT version FROM store_roster WHERE store_code = '1001' AND week_start = '{Text(weekStart)}'");
    }

    [Fact]
    public async Task 有人改的才出卡片_第一次发布推全群一次_之后只推给班被改到的人_三十分钟内并进同一张卡片()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava", "noah");
        // noah 开了免打扰。
        await scenario.As("noah").PatchAsync($"conversations/{group}/me", new { notifyMuted = true });
        await using var listener = await ChatListener.ConnectAsync(scenario, "mia");
        var actor = new { userGuid = "mia", displayName = "Mia" };
        var first = new[]
        {
            Shift("liam", "Liam", 3, "09:00", "17:30"), Shift("ava", "Ava", 3, "12:00", "20:00"), Shift("noah", "Noah", 5, "09:00", "13:00"),
        };

        // 第一次发布：群里出一张卡片，推给全群一次（改的人自己、开了免打扰的不推）。
        // 卡片上有每天几人上班（周四两人、周六一人）；整周都是新的，不逐条列改动。
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, first));
        var line = await listener.NextAsync("message");
        var payload = line.GetProperty("payload");
        Assert.Equal(("roster_published", Text(Monday), "Mia"), (
            payload.GetProperty("event").GetString(), payload.GetProperty("weekStart").GetString(),
            payload.GetProperty("actor").GetProperty("displayName").GetString()));
        Assert.Equal((true, "0,0,0,2,0,1,0", 0, 0), CardOf(line));
        Assert.Equal(group, (await listener.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        var push = await NextPushAsync(scenario);
        Assert.Equal(["ava", "liam"], push.UserGuids);
        Assert.Equal(("Kotara 门店群", $"{Monday.Month}/{Monday.Day}–{Monday.AddDays(6).Month}/{Monday.AddDays(6).Day} 排班已发布"), (push.Title, push.Body));
        Assert.Equal(group, push.Data["conversationId"]);
        var changedBy = (await scenario.As("liam").GetAsync($"conversations/{group}/roster")).GetProperty("weeks")[0].GetProperty("changedBy");
        Assert.Equal("Mia", changedBy.GetProperty("displayName").GetString());

        // 改了三个人的班：只推给这三个人，开了免打扰的也推（这是他自己的上班时间）；别人不推。
        // 离上一张卡片不到 30 分钟，群里不再出新的：原来那张就地换成现在的内容，序号不变，仍然是「已发布」。
        var thursday = Monday.AddDays(3);
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor,
            Shift("liam", "Liam", 3, "10:00", "18:30"), Shift("noah", "Noah", 5, "09:00", "13:00"), Shift("noah", "Noah", 6, "09:00", "13:00")));
        var merged = await listener.NextAsync("message");
        Assert.Equal((line.GetProperty("seq").GetInt64(), "roster_published"), (
            merged.GetProperty("seq").GetInt64(), merged.GetProperty("payload").GetProperty("event").GetString()));
        Assert.Equal((true, "0,0,0,1,0,1,1", 0, 0), CardOf(merged));
        Assert.Equal(group, (await listener.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        var personal = new[] { await NextPushAsync(scenario), await NextPushAsync(scenario), await NextPushAsync(scenario) }
            .ToDictionary(item => Assert.Single(item.UserGuids), item => item.Body);
        Assert.Equal($"你周四（{thursday.Month}/{thursday.Day}）的班改成 10:00–18:30", personal["liam"]);
        Assert.Equal($"你周四（{thursday.Month}/{thursday.Day}）的班取消了", personal["ava"]);
        Assert.Equal($"你周日（{Monday.AddDays(6).Month}/{Monday.AddDays(6).Day}）排了班 09:00–13:00", personal["noah"]);
        Assert.Equal(["created", "roster_published"], await EventsAsync(scenario.As("liam"), group));

        // 过了 30 分钟再改：出一张「更新了排班」的卡片，列出改了谁、哪天、原来是几点。
        await scenario.Database.ExecuteAsync("UPDATE store_roster SET notified_at = now() - interval '31 minutes'");
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("liam", "Liam", 3, "10:00", "18:30")));
        var update = await listener.NextAsync("message");
        Assert.Equal("roster_updated", update.GetProperty("payload").GetProperty("event").GetString());
        Assert.Equal((true, "0,0,0,1,0,0,0", 2, 2), CardOf(update));
        Assert.Equal(
            [("Noah", Text(Monday.AddDays(5)), "09:00–13:00", ""), ("Noah", Text(Monday.AddDays(6)), "09:00–13:00", "")],
            ChangesOf(update));
        var removed = await NextPushAsync(scenario);
        Assert.Equal(["noah"], removed.UserGuids);
        Assert.Equal("你的排班有变化：周六、周日", removed.Body);

        // 只是同事改了名字：内容更新，不算排班变了。重复发同样的内容也什么都不做。
        await scenario.Database.ExecuteAsync("UPDATE store_roster SET notified_at = now() - interval '31 minutes'");
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("liam", "Liam B", 3, "10:00", "18:30")));
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("liam", "Liam B", 3, "10:00", "18:30")));
        Assert.Equal(
            ["created", "roster_published", "roster_updated"], await EventsAsync(scenario.As("liam"), group));
        Assert.False(scenario.App.MainApi.Pushes.Reader.TryRead(out _));
        var shift = (await scenario.As("liam").GetAsync($"conversations/{group}/roster")).GetProperty("weeks")[0].GetProperty("shifts")[0];
        Assert.Equal("Liam B", shift.GetProperty("displayName").GetString());

        // 把这一周的班全删了：算「没发布」了，被删掉班的人照样要知道。
        await ApplyAsync(scenario, WeekBy(Monday, false, actor));
        var cancelled = await NextPushAsync(scenario);
        Assert.Equal(("liam", $"你周四（{thursday.Month}/{thursday.Day}）的班取消了"), (Assert.Single(cancelled.UserGuids), cancelled.Body));

        // 重新排、重新发布：这一周已经向全群推过一次，不再推全群，只告诉排到班的人。
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("ava", "Ava", 1, "09:00", "13:00")));
        var again = await NextPushAsync(scenario);
        Assert.Equal(
            ("ava", $"你周二（{Monday.AddDays(1).Month}/{Monday.AddDays(1).Day}）排了班 09:00–13:00"), (Assert.Single(again.UserGuids), again.Body));
        await Task.Delay(200);
        Assert.False(scenario.App.MainApi.Pushes.Reader.TryRead(out _));
        Assert.Equal(
            ["created", "roster_published", "roster_updated", "roster_updated"], await EventsAsync(scenario.As("liam"), group));

        // 删光和重新发布隔了不到 30 分钟，并在同一张卡片里：和出卡片之前比，Ava 多了周二的班，Liam 周四的班没了。
        var card = await LastMessageAsync(scenario.As("liam"), group);
        Assert.Equal((true, "0,1,0,0,0,0,0", 2, 2), CardOf(card));
        Assert.Equal(
            [("Ava", Text(Monday.AddDays(1)), "", "09:00–13:00"), ("Liam B", Text(thursday), "10:00–18:30", "")], ChangesOf(card));

        // 又把 Liam 周四的班加回去：和出卡片之前一样了，卡片上不再列他。并进去不多算未读，序号也不变。
        var unread = await UnreadAsync(scenario.As("ava"), group);
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor, Shift("ava", "Ava", 1, "09:00", "13:00"), Shift("liam", "Liam B", 3, "10:00", "18:30")));
        var restored = await LastMessageAsync(scenario.As("liam"), group);
        Assert.Equal(card.GetProperty("seq").GetInt64(), restored.GetProperty("seq").GetInt64());
        Assert.Equal((true, "0,1,0,1,0,0,0", 1, 1), CardOf(restored));
        Assert.Equal([("Ava", Text(Monday.AddDays(1)), "", "09:00–13:00")], ChangesOf(restored));
        Assert.Equal(unread, await UnreadAsync(scenario.As("ava"), group));
    }

    [Fact]
    public async Task 看不到那张卡片的人收不到它的改动_旧版留下的提示没有卡片可并就另出一张()
    {
        await using var scenario = await StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        var actor = new { userGuid = "mia", displayName = "Mia" };
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("liam", "Liam", 3, "09:00", "17:30")));

        // ava 只看得到卡片之后的消息（打卡时临时进群的人就是这样）：改那张卡片时不推给她；看得到的人照样收到。
        await scenario.Database.ExecuteAsync("UPDATE conversation_member SET visible_after_seq = 1000 WHERE user_guid = 'ava'");
        await using var late = await ChatListener.ConnectAsync(scenario, "ava");
        await using var early = await ChatListener.ConnectAsync(scenario, "liam");
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor, Shift("liam", "Liam", 3, "10:00", "18:30"), Shift("mia", "Mia", 0, "09:00", "17:30")));
        var merged = await early.NextAsync("message");
        Assert.Equal("roster_published", merged.GetProperty("payload").GetProperty("event").GetString());
        Assert.Equal((true, "1,0,0,1,0,0,0", 0, 0), CardOf(merged));
        Assert.Equal(group, (await late.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        Assert.DoesNotContain("message", late.Received);

        // 只改了时间、每天几人没变：「发布」的卡片上没有要换的内容，不重推。
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor, Shift("liam", "Liam", 3, "10:30", "18:30"), Shift("mia", "Mia", 0, "09:00", "17:30")));
        Assert.Equal(group, (await early.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        Assert.DoesNotContain("message", early.Received);

        // 升级前留下的记录：半小时内出过提示，但没记是哪条消息。没有卡片可并，另出一张。
        await scenario.Database.ExecuteAsync("UPDATE store_roster SET notice_seq = NULL, notice_base = NULL");
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor, Shift("liam", "Liam", 3, "11:00", "19:30"), Shift("mia", "Mia", 0, "09:00", "17:30")));
        var card = await LastMessageAsync(scenario.As("liam"), group);
        Assert.Equal("roster_updated", card.GetProperty("payload").GetProperty("event").GetString());
        Assert.Equal([("Liam", Text(Monday.AddDays(3)), "10:30–18:30", "11:00–19:30")], ChangesOf(card));
    }

    [Fact]
    public void 卡片内容_每天几人按人算_改动按日期和姓名排_班删光的人用原来的名字_最多带一百处()
    {
        var before = new[] { Roster("liam", "Liam", 0, "09:00", "12:00"), Roster("zoe", "Zoe", 0, "09:00", "17:30"), Roster("ava", "Ava", 2, "09:00", "13:00") };
        // Liam 周一从一个班变成两个班（还是算一个人）；Zoe 周一的班没了；Ava 改了名、周三的班没变、周一新排了班。
        var after = new[]
        {
            Roster("liam", "Liam", 0, "09:00", "12:00"), Roster("liam", "Liam", 0, "13:00", "17:30"),
            Roster("ava", "Ava B", 0, "12:00", "20:00"), Roster("ava", "Ava B", 2, "09:00", "13:00"),
        };

        var card = RosterService.BuildCard(true, before, after, Monday, true);

        Assert.Equal([2, 0, 1, 0, 0, 0, 0], card.Counts);
        Assert.Equal(3, card.ChangeCount);
        Assert.Equal(
            [("Ava B", "", "12:00–20:00"), ("Liam", "09:00–12:00", "09:00–12:00|13:00–17:30"), ("Zoe", "09:00–17:30", "")],
            card.Changes.Select(change => (change.Person.DisplayName, string.Join('|', change.Before), string.Join('|', change.After))));
        Assert.All(card.Changes, change => Assert.Equal(Text(Monday), change.Date));

        // 「发布」的卡片不列改动。
        Assert.Equal((0, 0), (RosterService.BuildCard(false, [], after, Monday, true).Changes.Count, RosterService.BuildCard(false, [], after, Monday, true).ChangeCount));

        // 整周大改：只带前一百处，总数照实写。
        var many = Enumerable.Range(0, 150).Select(index => Roster($"u{index:000}", $"U{index:000}", index % 7, "09:00", "17:30")).ToArray();
        var big = RosterService.BuildCard(true, [], many, Monday, true);
        Assert.Equal((RosterCard.MaxChanges, 150), (big.Changes.Count, big.ChangeCount));

        static RosterShift Roster(string userGuid, string name, int day, string start, string end) =>
            new(userGuid, name, Text(Monday.AddDays(day)), start, end);
    }

    [Fact]
    public async Task 没有门店群的店照样收下_密钥不对当作没有这个接口_内容不对不收()
    {
        await using var scenario = await StartAsync();

        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, WeekBy(Monday, true, new { userGuid = "mia", displayName = "Mia" })));
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM store_roster"));

        Assert.Equal(HttpStatusCode.NotFound, await PostAsync(scenario, Week(Monday, true), key: "wrong"));
        Assert.Equal(HttpStatusCode.NotFound, await PostAsync(scenario, Week(Monday, true), key: null));
        // 不是周一；班不在这一周里；时间格式不对。
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(scenario, Week(Monday.AddDays(1), true)));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(scenario, Week(Monday, true, Shift("liam", "Liam", 7, "09:00", "17:30"))));
        Assert.Equal(HttpStatusCode.BadRequest, await PostAsync(scenario, Week(Monday, true, Shift("liam", "Liam", 0, "9", "17:30"))));
    }

    [Fact]
    public void 推给本人的话_一天一个班说清楚改成什么_改得多只说哪几天()
    {
        var before = new[] { Roster("liam", 0, "09:00", "17:30"), Roster("liam", 3, "09:00", "17:30"), Roster("ava", 1, "09:00", "13:00") };
        var after = new[] { Roster("liam", 0, "09:00", "17:30"), Roster("liam", 3, "10:00", "18:30"), Roster("liam", 5, "09:00", "13:00") };

        var changes = RosterService.Diff(before, after);

        Assert.Equal(["ava", "liam"], changes.Keys.Order());
        Assert.Equal("你的排班有变化：周四、周六", RosterService.DescribeChange(changes["liam"]));
        Assert.StartsWith("你周二（", RosterService.DescribeChange(changes["ava"]));
        Assert.EndsWith("的班取消了", RosterService.DescribeChange(changes["ava"]));
        // 同一天从一个班拆成两个班：说不清「改成什么」，只说是哪天。
        var split = RosterService.Diff([Roster("liam", 0, "09:00", "17:30")], [Roster("liam", 0, "09:00", "12:00"), Roster("liam", 0, "13:00", "17:30")]);
        Assert.Equal("你的排班有变化：周一", RosterService.DescribeChange(split["liam"]));

        static RosterShift Roster(string userGuid, int day, string start, string end) =>
            new(userGuid, userGuid, Text(Monday.AddDays(day)), start, end);
    }

    private static Task<ChatScenario> StartAsync() => ChatScenario.StartAsync(("Chat:Intercom:InternalKey", Key));

    private static string Text(DateOnly date) => date.ToString("yyyy-MM-dd");

    private static object Shift(string userGuid, string displayName, int day, string start, string end) =>
        new { userGuid, displayName, date = Text(Monday.AddDays(day)), start, end };

    /// <summary>定时对账发来的：没有「谁改的」。</summary>
    private static object Week(DateOnly weekStart, bool published, params object[] shifts) => WeekBy(weekStart, published, null, shifts);

    private static object WeekBy(DateOnly weekStart, bool published, object? actor, params object[] shifts) =>
        new { storeCode = "1001", weekStart = Text(weekStart), utcOffsetMinutes = Offset, published, shifts, actor };

    private static async Task<List<string?>> EventsAsync(ChatClient client, string group) =>
        (await client.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray()
        .Select(item => item.GetProperty("payload").GetProperty("event").GetString()).ToList();

    /// <summary>卡片上的：是不是发布着、周一到周日每天几人、列了几处改动、一共几处。</summary>
    private static (bool Published, string Counts, int Listed, int ChangeCount) CardOf(JsonElement message)
    {
        var card = message.GetProperty("payload").GetProperty("card");
        return (
            card.GetProperty("published").GetBoolean(),
            string.Join(',', card.GetProperty("counts").EnumerateArray().Select(count => count.GetInt32())),
            card.GetProperty("changes").GetArrayLength(),
            card.GetProperty("changeCount").GetInt32());
    }

    private static List<(string Name, string Date, string Before, string After)> ChangesOf(JsonElement message) =>
        message.GetProperty("payload").GetProperty("card").GetProperty("changes").EnumerateArray()
            .Select(change => (
                change.GetProperty("person").GetProperty("displayName").GetString()!,
                change.GetProperty("date").GetString()!,
                string.Join('|', change.GetProperty("before").EnumerateArray().Select(range => range.GetString())),
                string.Join('|', change.GetProperty("after").EnumerateArray().Select(range => range.GetString()))))
            .ToList();

    private static async Task<JsonElement> LastMessageAsync(ChatClient client, string group) =>
        (await client.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray().Last();

    private static async Task<long> UnreadAsync(ChatClient client, string group) =>
        (await client.GetAsync("conversations")).EnumerateArray()
            .Single(item => item.GetProperty("id").GetString() == group).GetProperty("unreadCount").GetInt64();

    private static async Task<MainApiPush> NextPushAsync(ChatScenario scenario)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        return await scenario.App.MainApi.Pushes.Reader.ReadAsync(timeout.Token);
    }

    private static async Task ApplyAsync(ChatScenario scenario, object week) =>
        Assert.Equal(HttpStatusCode.OK, await PostAsync(scenario, week));

    private static async Task<HttpStatusCode> PostAsync(ChatScenario scenario, object week, string? key = Key)
    {
        using var http = scenario.App.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/roster-pin") { Content = JsonContent.Create(week) };
        if (key != null)
        {
            request.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", key);
        }

        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }
}
