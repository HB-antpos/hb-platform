using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

namespace BlazorApp.Chat.Tests;

public sealed class PushTests
{
    [Theory]
    [InlineData("text", "价签打好了\n\n 明天  换", null, false, "Mia：价签打好了 明天 换")]
    [InlineData("text", "@Liam 好的", null, true, "Mia 提到了你：@Liam 好的")]
    [InlineData("image", null, """{"width":1}""", false, "Mia：[图片]")]
    [InlineData("voice", null, """{"durationMs":8200}""", false, "Mia：[语音 8 秒]")]
    [InlineData("voice", null, """{"durationMs":1000}""", false, "Mia：[语音 1 秒]")]
    [InlineData("file", null, """{"name":"排班表.xlsx","sizeBytes":1000}""", false, "Mia：[文件] 排班表.xlsx")]
    [InlineData("product", null, """{"name":"圣诞彩灯 20m"}""", false, "Mia：[商品] 圣诞彩灯 20m")]
    [InlineData("order", null, """{"orderNo":"1"}""", false, "Mia：[订货单]")]
    public void 正文(string kind, string? body, string? payload, bool mentioned, string expected) =>
        Assert.Equal(expected, PushText.ForMessage("Mia", kind, body, payload, mentioned));

    [Fact]
    public void 正文最长100字_不切开表情符号()
    {
        Assert.Equal("Mia：" + new string('字', 95) + "…", PushText.ForMessage("Mia", "text", new string('字', 200), null, false));
        // 第 98、99 个 char 是同一个表情，整个去掉。
        Assert.Equal("Mia：" + new string('字', 94) + "…", PushText.ForMessage("Mia", "text", new string('字', 94) + "😀😀😀", null, false));
        Assert.Equal("群公告：12 月 15 日起", PushText.ForNotice("12 月 15 日起"));
    }

    [Fact]
    public async Task 发消息后推给不在线的人_带群名和会话编号_不推给自己_免打扰_已读_停用的人()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava", "zoe", "noah");
        await scenario.As("ava").PatchAsync($"conversations/{group}/me", new { notifyMuted = true });
        scenario.App.Services.GetRequiredService<OnlineUsers>().Add("noah");
        await scenario.Database.ExecuteAsync("UPDATE chat_user SET can_use = false WHERE user_guid = 'zoe'");

        await scenario.As("mia").SayAsync(group, "价签打好了");

        var push = await NextAsync(scenario);
        Assert.Equal(["liam"], push.UserGuids);
        Assert.Equal(("圣诞陈列小组", "Mia：价签打好了"), (push.Title, push.Body));
        Assert.Equal(group, push.Data["conversationId"]);
        Assert.InRange(push.ExpiresAtUtc, DateTime.UtcNow.AddHours(11), DateTime.UtcNow.AddHours(13));
        Assert.Equal(DateTimeKind.Utc, push.ExpiresAtUtc.Kind);
    }

    [Fact]
    public async Task 两分钟内最多一条_提到我不受限也不管免打扰()
    {
        await using var world = await World.StartAsync();
        var (scenario, group) = (world.Scenario, world.Group);

        Assert.Equal(["ava", "liam"], await world.SendAndPushAsync("一"));
        Assert.Empty(await world.SendAndPushAsync("二"));
        await scenario.As("ava").PatchAsync($"conversations/{group}/me", new { notifyMuted = true });
        Assert.Equal(["ava"], await world.SendAndPushAsync("@Ava 三", "ava"));
        Assert.Equal("Mia 提到了你：@Ava 三", world.Pushes[^1].Body);

        world.Time.Now += TimeSpan.FromMinutes(2);
        Assert.Equal(["liam"], await world.SendAndPushAsync("四"));
        // 提到我的也算推过一次，紧接着的普通消息不再响。
        await scenario.As("ava").PatchAsync($"conversations/{group}/me", new { notifyMuted = false });
        world.Time.Now += TimeSpan.FromMinutes(2);
        Assert.Equal(["liam", "ava"], (await world.SendAndPushAsync("@Liam 五", "liam")).OrderByDescending(guid => guid));
        Assert.Equal(2, world.Pushes.TakeLast(2).Select(push => push.DedupeKey).Distinct().Count());
    }

    [Fact]
    public async Task 已撤回_已读过_群解散了都不推()
    {
        await using var world = await World.StartAsync();
        var scenario = world.Scenario;
        var message = await scenario.As("mia").SayAsync(world.Group, "发错了");
        await scenario.As("mia").PostAsync($"messages/{message.GetProperty("id").GetString()}/recall");
        Assert.Empty(await world.PushAsync(2));

        await scenario.As("mia").SayAsync(world.Group, "看过了");
        await scenario.As("liam").PostAsync($"conversations/{world.Group}/read", new { seq = 3 });
        Assert.Equal(["ava"], await world.PushAsync(3));

        world.Time.Now += TimeSpan.FromMinutes(5);
        await scenario.As("mia").SayAsync(world.Group, "x");
        await scenario.As("hq").DeleteAsync($"conversations/{world.Group}");
        Assert.Empty(await world.PushAsync(4));
    }

    [Fact]
    public async Task 群公告_免打扰和限频都不管_清空不推()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.As("liam").PatchAsync($"conversations/{group}/me", new { notifyMuted = true });

        await scenario.As("mia").PatchAsync($"conversations/{group}", new { notice = "12 月 15 日起延长营业到 21:00" });
        var push = await NextAsync(scenario);
        Assert.Equal(("Kotara 门店群", "群公告：12 月 15 日起延长营业到 21:00"), (push.Title, push.Body));
        Assert.Equal(["liam"], push.UserGuids);

        await scenario.As("mia").PatchAsync($"conversations/{group}", new { notice = "" });
        await scenario.As("mia").PatchAsync($"conversations/{group}", new { notice = "改到 20:00" });
        // 中间清空那次没有推，下一条直接就是新公告。
        Assert.Equal("群公告：改到 20:00", (await NextAsync(scenario)).Body);
    }

    [Fact]
    public async Task 主后台连不上稍后再试_被拒绝就放弃_超过两分钟不再推_部分成功后不重复推()
    {
        await using var world = await World.StartAsync();
        await world.Scenario.As("mia").SayAsync(world.Group, "@Liam x", new[] { "liam" });
        var job = new PushJob(Guid.Parse(world.Group), 2, "mia", false, world.Time.Now);

        world.MainApi.OnPush = push =>
        {
            if (push.UserGuids.Contains("liam"))
            {
                throw new MainApiUnavailableException("测试：连不上");
            }
        };
        Assert.False(await world.Worker.TryPushAsync(job, default));
        world.MainApi.OnPush = _ => { };
        Assert.True(await world.Worker.TryPushAsync(job, default));
        world.Drain();
        Assert.Equal(["ava", "liam"], world.Pushes.SelectMany(push => push.UserGuids).Order());

        await world.Scenario.As("mia").SayAsync(world.Group, "@Liam y", new[] { "liam" });
        job = new PushJob(Guid.Parse(world.Group), 3, "mia", false, world.Time.Now);
        world.MainApi.OnPush = _ => throw new MainApiUnavailableException("测试：400") { IsRejected = true };
        Assert.True(await world.Worker.TryPushAsync(job, default));
        world.MainApi.OnPush = _ => throw new MainApiUnavailableException("测试：连不上");
        Assert.False(await world.Worker.TryPushAsync(job, default));
        world.Time.Now += TimeSpan.FromMinutes(2.1);
        Assert.True(await world.Worker.TryPushAsync(job, default));
    }

    private static async Task<MainApiPush> NextAsync(ChatScenario scenario)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        return await scenario.App.MainApi.Pushes.Reader.ReadAsync(timeout.Token);
    }

    /// <summary>自己控制时间、一条一条推的环境。服务里的后台推送照常跑，但用的是另一个假主后台，互不影响。</summary>
    private sealed class World : IAsyncDisposable
    {
        private World(ChatScenario scenario, string group)
        {
            Scenario = scenario;
            Group = group;
            MainApi = new FakeMainApi();
            Worker = new PushWorker(
                new PushQueue(Time), scenario.Database.DataSource, MainApi, new OnlineUsers(), Time, NullLogger<PushWorker>.Instance);
        }

        public ChatScenario Scenario { get; }

        public string Group { get; }

        public ManualTimeProvider Time { get; } = new(DateTimeOffset.UtcNow);

        public FakeMainApi MainApi { get; }

        public PushWorker Worker { get; }

        public List<MainApiPush> Pushes { get; } = [];

        public static async Task<World> StartAsync()
        {
            var scenario = await ChatScenario.StartAsync();
            var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
            // 后台那个推送一律不成功，免得它写限频记录干扰这里。
            scenario.App.MainApi.OnPush = _ => throw new MainApiUnavailableException("测试：拒绝") { IsRejected = true };
            return new World(scenario, group);
        }

        public async Task<List<string>> SendAndPushAsync(string body, params string[] mentions) =>
            await PushAsync((await Scenario.As("mia").SayAsync(Group, body, mentions)).GetProperty("seq").GetInt64());

        /// <summary>返回这一次推给了谁。</summary>
        public async Task<List<string>> PushAsync(long seq)
        {
            var before = Pushes.Count;
            Assert.True(await Worker.TryPushAsync(new PushJob(Guid.Parse(Group), seq, "mia", false, Time.Now), default));
            Drain();
            return Pushes.Skip(before).SelectMany(push => push.UserGuids).ToList();
        }

        public void Drain()
        {
            while (MainApi.Pushes.Reader.TryRead(out var push))
            {
                Pushes.Add(push);
            }
        }

        public ValueTask DisposeAsync() => Scenario.DisposeAsync();
    }
}
