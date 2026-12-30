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
    public async Task 有人改的才出提示_第一次发布推全群一次_之后只推给班被改到的人_三十分钟内最多一行提示()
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

        // 第一次发布：群里出一行，推给全群一次（改的人自己、开了免打扰的不推）。
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, first));
        var line = await listener.NextAsync("message");
        var payload = line.GetProperty("payload");
        Assert.Equal(("roster_published", Text(Monday), "Mia"), (
            payload.GetProperty("event").GetString(), payload.GetProperty("weekStart").GetString(),
            payload.GetProperty("actor").GetProperty("displayName").GetString()));
        Assert.Equal(group, (await listener.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        var push = await NextPushAsync(scenario);
        Assert.Equal(["ava", "liam"], push.UserGuids);
        Assert.Equal(("Kotara 门店群", $"{Monday.Month}/{Monday.Day}–{Monday.AddDays(6).Month}/{Monday.AddDays(6).Day} 排班已发布"), (push.Title, push.Body));
        Assert.Equal(group, push.Data["conversationId"]);
        var changedBy = (await scenario.As("liam").GetAsync($"conversations/{group}/roster")).GetProperty("weeks")[0].GetProperty("changedBy");
        Assert.Equal("Mia", changedBy.GetProperty("displayName").GetString());

        // 改了三个人的班：只推给这三个人，开了免打扰的也推（这是他自己的上班时间）；别人不推。
        // 离上一行提示不到 30 分钟，群里不再出提示。
        var thursday = Monday.AddDays(3);
        await ApplyAsync(scenario, WeekBy(
            Monday, true, actor,
            Shift("liam", "Liam", 3, "10:00", "18:30"), Shift("noah", "Noah", 5, "09:00", "13:00"), Shift("noah", "Noah", 6, "09:00", "13:00")));
        Assert.Equal(group, (await listener.NextAsync("rosterChanged")).GetProperty("conversationId").GetString());
        var personal = new[] { await NextPushAsync(scenario), await NextPushAsync(scenario), await NextPushAsync(scenario) }
            .ToDictionary(item => Assert.Single(item.UserGuids), item => item.Body);
        Assert.Equal($"你周四（{thursday.Month}/{thursday.Day}）的班改成 10:00–18:30", personal["liam"]);
        Assert.Equal($"你周四（{thursday.Month}/{thursday.Day}）的班取消了", personal["ava"]);
        Assert.Equal($"你周日（{Monday.AddDays(6).Month}/{Monday.AddDays(6).Day}）排了班 09:00–13:00", personal["noah"]);
        Assert.Equal(["created", "roster_published"], await EventsAsync(scenario.As("liam"), group));

        // 过了 30 分钟再改：出一行「更新了排班」。
        await scenario.Database.ExecuteAsync("UPDATE store_roster SET notified_at = now() - interval '31 minutes'");
        await ApplyAsync(scenario, WeekBy(Monday, true, actor, Shift("liam", "Liam", 3, "10:00", "18:30")));
        Assert.Equal("roster_updated", (await listener.NextAsync("message")).GetProperty("payload").GetProperty("event").GetString());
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
