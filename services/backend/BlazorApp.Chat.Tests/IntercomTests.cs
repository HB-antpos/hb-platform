using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

/// <summary>对讲：打卡上班后才能用、员工自己开关、服务端自动关、抢话和声音转发。</summary>
public sealed class IntercomTests
{
    private const string InternalKey = "0123456789abcdef0123456789abcdef-test";
    private const string ApnsToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private const string FcmToken = "fcm-token_0123456789:ABCDEFGHIJ";

    [Fact]
    public async Task 没打卡_没门店群_没权限都用不了_原因写明()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var liam = scenario.As("liam");

        Assert.Equal((false, "waitingClockIn"), Availability(await liam.GetAsync("intercom/state")));

        scenario.App.MainApi.ClockIn("liam", "1001");
        Assert.Equal((false, "noStoreGroup"), Availability(await liam.GetAsync("intercom/state")));
        await liam.FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios" }, HttpStatusCode.Conflict,
            "CHAT_INTERCOM_NOT_AVAILABLE");

        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var state = await liam.GetAsync("intercom/state");
        Assert.Equal((true, null), Availability(state));
        Assert.Equal(("1001", "Kotara", group), (
            state.GetProperty("storeCode").GetString(), state.GetProperty("storeName").GetString(),
            state.GetProperty("conversationId").GetString()));
        Assert.True(state.GetProperty("shouldPrompt").GetBoolean());
        Assert.False(state.GetProperty("isOpen").GetBoolean());

        scenario.App.MainApi.OffShift("liam", permitted: false);
        Assert.Equal((false, "noPermission"), Availability(await liam.GetAsync("intercom/state")));
        scenario.App.MainApi.OffShift("liam", "storeClosed");
        Assert.Equal((false, "storeClosed"), Availability(await liam.GetAsync("intercom/state")));

        // 主后台连不上不能当成「不在班」。
        scenario.App.MainApi.OnShiftDown = true;
        await liam.FailAsync(HttpMethod.Get, "intercom/state", null, HttpStatusCode.ServiceUnavailable, "CHAT_INTERCOM_UNCONFIRMED");
        await liam.FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "pc" }, HttpStatusCode.BadRequest,
            "CHAT_INVALID_REQUEST");
    }

    [Fact]
    public async Task 开启和关闭都记在这张上班卡上_同一张卡不再提示_换一张卡再提示()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var liam = scenario.As("liam");

        var device = await scenario.OpenIntercomAsync("liam");
        Assert.True(device.SessionToken.Length >= 40);
        Assert.Equal((true, 1, false), OpenCountPrompt(device.OpenedState));
        var state = await liam.GetAsync("intercom/state");
        Assert.Equal((true, 1, false), OpenCountPrompt(state));
        Assert.Equal("phone", state.GetProperty("deviceId").GetString());
        // 库里只有令牌的摘要，没有原文。
        Assert.Equal(0, await scenario.Database.ScalarAsync<long>(
            $"SELECT count(*) FROM intercom_session WHERE token_hash = convert_to('{device.SessionToken}', 'UTF8')"));

        await liam.PostAsync("intercom/close");
        Assert.Equal((false, 0, false), OpenCountPrompt(await liam.GetAsync("intercom/state")));
        await device.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");

        // 午休回来是一张新的上班卡：再提示一次；点「这次不开」也记住。
        scenario.App.MainApi.ClockIn("liam", "1001", "punch-2");
        Assert.Equal((false, 0, true), OpenCountPrompt(await liam.GetAsync("intercom/state")));
        await liam.PostAsync("intercom/close");
        Assert.Equal((false, 0, false), OpenCountPrompt(await liam.GetAsync("intercom/state")));
    }

    [Fact]
    public async Task 另一台手机开启_先开的被顶掉并收到原因()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var first = await scenario.OpenIntercomAsync("liam", "phone-a");
        await first.SendAsync(HttpMethod.Put, "push-token", new { kind = "apns-ptt", token = ApnsToken, sandbox = true });
        var firstId = first.OpenedState.GetProperty("sessionId").GetString();
        await using var listener = await ChatListener.ConnectAsync(scenario, "liam");

        var second = await scenario.OpenIntercomAsync("liam", "phone-b", "android");

        var changed = await listener.NextAsync("intercomChanged");
        Assert.Equal((firstId, "replaced"), (changed.GetProperty("sessionId").GetString(), changed.GetProperty("reason").GetString()));
        await first.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        // 先开的那台可能锁着屏：推送叫它退出频道。令牌作废后库里也不再留着。
        Assert.Equal((new IntercomPushTarget("apns-ptt", ApnsToken, true), "replaced"), Assert.Single(scenario.App.Wake.Closed));
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>(
            "SELECT count(*) FROM intercom_session WHERE end_reason = 'replaced' AND push_token IS NULL"));
        // 推送里写明关的是哪一次：晚到的推送不会把之后新开的那次关掉。
        Assert.Equal(firstId, Assert.Single(scenario.App.Wake.ClosedSessionIds).ToString());
        Assert.Equal("phone-b", second.OpenedState.GetProperty("deviceId").GetString());
        Assert.Equal(1, second.OpenedState.GetProperty("onlineCount").GetInt32());

        // 同一台手机没关就重开（App 被系统清掉后丢了令牌）：旧的那次作废，但不用推送叫自己退出。
        await second.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = FcmToken });
        var again = await scenario.OpenIntercomAsync("liam", "phone-b", "android");
        await second.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        await again.SendAsync(HttpMethod.Get, "current");
        Assert.Single(scenario.App.Wake.Closed);
    }

    [Fact]
    public async Task 借调的人打卡后临时进群_只看得到之后的消息_第二天自动退出()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.As("mia").SayAsync(group, "进群之前");
        var zoe = scenario.As("zoe");
        await zoe.FailAsync(HttpMethod.Get, $"conversations/{group}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");

        // Zoe 是 Glendale 的人，今天在 Kotara 打了上班卡。
        scenario.App.MainApi.ClockIn("zoe", "1001");
        Assert.Equal((true, null), Availability(await zoe.GetAsync("intercom/state")));

        var listed = Assert.Single((await zoe.GetAsync("conversations")).EnumerateArray(), item => item.GetProperty("id").GetString() == group);
        Assert.Equal(JsonValueKind.Null, listed.GetProperty("lastMessage").ValueKind);
        Assert.Equal(0, listed.GetProperty("unreadCount").GetInt64());
        Assert.Empty((await zoe.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray());
        // 进出都不发系统消息：群里还是「建群」和那一条文字。
        Assert.Equal(2, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message"));

        await scenario.As("mia").SayAsync(group, "进群之后");
        Assert.Equal(
            ["进群之后"],
            (await zoe.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray()
            .Select(message => message.GetProperty("body").GetString()));
        Assert.Empty((await zoe.GetAsync($"conversations/{group}/messages?keyword=之前")).GetProperty("items").EnumerateArray());

        // 午休、下班都不退群；到第二天（今天还没打过卡）才退。
        var intercom = scenario.App.Services.GetRequiredService<IntercomService>();
        scenario.App.MainApi.OffShift("zoe", "clockedOut");
        await intercom.ExpireShiftMembersAsync(DateTimeOffset.UtcNow, CancellationToken.None);
        await zoe.GetAsync($"conversations/{group}");
        scenario.App.MainApi.OffShift("zoe", "waitingClockIn");
        await intercom.ExpireShiftMembersAsync(DateTimeOffset.UtcNow, CancellationToken.None);
        await zoe.FailAsync(HttpMethod.Get, $"conversations/{group}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind = 'system'"));
    }

    [Fact]
    public async Task 临时进群的人被正式拉进群_看得到全部消息_第二天不退()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.As("mia").SayAsync(group, "进群之前");
        var image = await scenario.UploadAsync("mia", group);
        await scenario.As("mia").PostAsync(
            $"conversations/{group}/messages", new { clientMessageId = "old-image", kind = "image", attachmentId = image });
        scenario.App.MainApi.ClockIn("zoe", "1001");
        await scenario.As("zoe").GetAsync("intercom/state");

        // 临时成员引用不了进群之前的消息（回复里会带出那条的开头），也拿不到那时候的图片。
        await scenario.As("zoe").FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages",
            new { clientMessageId = "peek", kind = "text", body = "引用一下", replyToSeq = 2 }, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"attachments/{image}/url", null, HttpStatusCode.NotFound, "CHAT_ATTACHMENT_NOT_FOUND");

        await scenario.As("hq").PostAsync($"conversations/{group}/members", new { userGuids = new[] { "zoe" } });
        await scenario.As("zoe").GetAsync($"attachments/{image}/url");

        Assert.Contains(
            "进群之前",
            (await scenario.As("zoe").GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray()
            .Select(message => message.GetProperty("body").GetString()));
        scenario.App.MainApi.OffShift("zoe", "waitingClockIn");
        await scenario.App.Services.GetRequiredService<IntercomService>().ExpireShiftMembersAsync(DateTimeOffset.UtcNow, CancellationToken.None);
        await scenario.As("zoe").GetAsync($"conversations/{group}");
    }

    [Fact]
    public async Task 抢话先到先得_声音从头转发给同店的人_别的店听不到()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        await scenario.CreateStoreGroupOfAsync("1002", "Glendale 门店群", "noah", "zoe");
        foreach (var user in new[] { "mia", "liam", "ava" })
        {
            scenario.App.MainApi.ClockIn(user, "1001");
        }

        scenario.App.MainApi.ClockIn("zoe", "1002");
        var mia = await scenario.OpenIntercomAsync("mia");
        var liam = await scenario.OpenIntercomAsync("liam");
        var ava = await scenario.OpenIntercomAsync("ava", platform: "android");
        var zoe = await scenario.OpenIntercomAsync("zoe");
        await liam.SendAsync(HttpMethod.Put, "push-token", new { kind = "apns-ptt", token = ApnsToken });
        await ava.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = FcmToken });
        await using var listener = await ChatListener.ConnectAsync(scenario, "liam");

        var talkId = await mia.StartTalkAsync();

        // App 开着的从实时通道知道谁在说；锁屏的靠推送叫醒。说话的人自己和别的店都不推。
        var started = await listener.NextAsync("intercomTalk");
        Assert.Equal((talkId, "Mia"), (
            started.GetProperty("talkId").GetString(), started.GetProperty("speaker").GetProperty("displayName").GetString()));
        Assert.Equal(
            [new IntercomPushTarget("fcm", FcmToken, false), new IntercomPushTarget("apns-ptt", ApnsToken, false)],
            scenario.App.Wake.Talks.Select(push => push.Target).OrderByDescending(target => target.Kind));
        Assert.All(scenario.App.Wake.Talks, push => Assert.Equal((talkId, "Mia"), (push.Talk.TalkId.ToString(), push.Talk.SpeakerName)));

        // 有人在说时抢不到，写明是谁；同一台手机重发「开始」还是原来那一次，也不重复推送。
        var (status, busy) = await RawAsync(scenario, liam.SessionToken, "talk/start");
        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal("CHAT_INTERCOM_BUSY", busy.GetProperty("errorCode").GetString());
        Assert.Contains("Mia", busy.GetProperty("message").GetString());
        Assert.Equal(talkId, await mia.StartTalkAsync());
        Assert.Equal(2, scenario.App.Wake.Talks.Count);
        Assert.Equal(talkId, (await liam.SendAsync(HttpMethod.Get, "current")).GetProperty("talk").GetProperty("talkId").GetString());

        // 重发的段不重复，缺了一段就不收后面的；不是说话的人传不上来。
        Assert.Equal(1, await mia.AudioAsync(talkId, 0, 1, 2, 3));
        Assert.Equal(1, await mia.AudioAsync(talkId, 0, 1, 2, 3));
        Assert.Equal(1, await mia.AudioAsync(talkId, 2, 9));
        Assert.Equal(2, await mia.AudioAsync(talkId, 1, 4, 5));
        await liam.FailAsync(
            HttpMethod.Post, $"talk/{talkId}/audio?seq=2", new byte[] { 7 }, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_SPEAKING");
        await mia.FailAsync(
            HttpMethod.Post, $"talk/{talkId}/audio?seq=2", new byte[TalkFloor.MaxChunkBytes + 1], HttpStatusCode.BadRequest,
            "CHAT_INVALID_REQUEST");

        // 分次取：每次回现有的几段，写明下一段的序号；还没有新声音时等一会儿，新的一来马上回。
        Assert.Equal(("1,2,3,4,5", 2, false), Polled(await ava.PollAsync(talkId, 0)));
        var waiting = ava.PollAsync(talkId, 2);

        // Liam 在说的过程中开始听，一直收到说完。
        var hearing = liam.ListenAsync(talkId);
        Assert.Equal(3, await mia.AudioAsync(talkId, 2, 6));
        Assert.Equal(("6", 3, false), Polled(await waiting));
        await mia.SendAsync(HttpMethod.Post, $"talk/{talkId}/stop");
        Assert.Equal([1, 2, 3, 4, 5, 6], await hearing);
        var ended = await listener.NextAsync("intercomTalkEnded");
        Assert.Equal((talkId, "released"), (ended.GetProperty("talkId").GetString(), ended.GetProperty("reason").GetString()));

        // Ava 是被推送叫醒的，说完才连上：照样从头听得到，也可以从中间接着听。别的店的人取不到。
        Assert.Equal([1, 2, 3, 4, 5, 6], await ava.ListenAsync(talkId));
        Assert.Equal([4, 5, 6], await ava.ListenAsync(talkId, 1));
        Assert.Equal(("", 3, true), Polled(await ava.PollAsync(talkId, 3)));
        await zoe.FailAsync(HttpMethod.Get, $"talk/{talkId}/audio", null, HttpStatusCode.NotFound, "CHAT_INTERCOM_TALK_NOT_FOUND");
        await mia.FailAsync(
            HttpMethod.Post, $"talk/{talkId}/audio?seq=3", new byte[] { 7 }, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_SPEAKING");

        // 只记「谁说了几秒、几个人听」，不存声音。晚到的人也算听到了，所以人数在声音丢掉时再补记一次。
        await scenario.App.Services.GetRequiredService<IntercomService>().SweepTalksAsync(DateTimeOffset.UtcNow.AddMinutes(1), CancellationToken.None);
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>(
            """
            SELECT count(*) FROM intercom_talk_log
            WHERE user_guid = 'mia' AND store_code = '1001' AND listener_count = 2 AND heard_count = 2 AND end_reason = 'released'
            """));
        Assert.Equal(JsonValueKind.Null, (await liam.SendAsync(HttpMethod.Get, "current")).GetProperty("talk").ValueKind);
        await liam.StartTalkAsync();
    }

    [Fact]
    public async Task 点名只有那个人知道也只有他听得到_没选人时30秒内只回给对方()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        foreach (var user in new[] { "mia", "liam", "ava" })
        {
            scenario.App.MainApi.ClockIn(user, "1001");
        }

        var mia = await scenario.OpenIntercomAsync("mia");
        var liam = await scenario.OpenIntercomAsync("liam");
        var ava = await scenario.OpenIntercomAsync("ava", platform: "android");
        await liam.SendAsync(HttpMethod.Put, "push-token", new { kind = "apns-ptt", token = ApnsToken });
        await ava.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = FcmToken });
        await using var liamHears = await ChatListener.ConnectAsync(scenario, "liam");
        await using var avaHears = await ChatListener.ConnectAsync(scenario, "ava");

        // 账号编号大小写不一样也认得出。
        var talk = await mia.SendAsync(HttpMethod.Post, "talk/start", new { toUserGuid = "LIAM" });
        var talkId = talk.GetProperty("talkId").GetString()!;
        Assert.Equal("Liam", talk.GetProperty("recipient").GetProperty("displayName").GetString());
        Assert.Equal("liam", (await liamHears.NextAsync("intercomTalk")).GetProperty("recipient").GetProperty("userGuid").GetString());

        // 只叫醒被点名的那台手机，并注明是只对他说。
        var push = Assert.Single(scenario.App.Wake.Talks);
        Assert.Equal((new IntercomPushTarget("apns-ptt", ApnsToken, false), true), (push.Target, push.Talk.Directed));

        // 别的同事：查不到、拿着编号也取不到声音；想说话时仍然要等。
        await mia.AudioAsync(talkId, 0, 1, 2);
        Assert.Equal(JsonValueKind.Null, (await ava.SendAsync(HttpMethod.Get, "current")).GetProperty("talk").ValueKind);
        Assert.Equal(JsonValueKind.Null, (await scenario.As("ava").GetAsync("intercom/state")).GetProperty("talk").ValueKind);
        await ava.FailAsync(HttpMethod.Get, $"talk/{talkId}/audio", null, HttpStatusCode.NotFound, "CHAT_INTERCOM_TALK_NOT_FOUND");
        await ava.FailAsync(HttpMethod.Post, "talk/start", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_BUSY");
        Assert.Equal(talkId, (await liam.SendAsync(HttpMethod.Get, "current")).GetProperty("talk").GetProperty("talkId").GetString());

        // 还没说完就换成对全店说：不能沿用点名的那一次。
        await mia.FailAsync(HttpMethod.Post, "talk/start", new { toEveryone = true }, HttpStatusCode.Conflict, "CHAT_INTERCOM_BUSY");
        await mia.SendAsync(HttpMethod.Post, $"talk/{talkId}/stop");
        Assert.Equal([1, 2], await liam.ListenAsync(talkId));
        Assert.Equal(talkId, (await liamHears.NextAsync("intercomTalkEnded")).GetProperty("talkId").GetString());

        // Liam 在锁屏上按「对话」（请求里没有说给谁）：只回给 Mia。
        var reply = await liam.SendAsync(HttpMethod.Post, "talk/start");
        Assert.Equal("mia", reply.GetProperty("recipient").GetProperty("userGuid").GetString());
        await liam.SendAsync(HttpMethod.Post, $"talk/{reply.GetProperty("talkId").GetString()}/stop");

        // 在 App 里明确选了全店，就对全店说。前面点名的两次 Ava 一次都没收到，她收到的第一次就是这次。
        var everyone = await liam.SendAsync(HttpMethod.Post, "talk/start", new { toEveryone = true });
        Assert.Equal(JsonValueKind.Null, everyone.GetProperty("recipient").ValueKind);
        Assert.Equal(
            everyone.GetProperty("talkId").GetString(), (await avaHears.NextAsync("intercomTalk")).GetProperty("talkId").GetString());
        await liam.SendAsync(HttpMethod.Post, $"talk/{everyone.GetProperty("talkId").GetString()}/stop");

        // 对方关了对讲：报错，不会退成对全店说。点自己也一样。
        await scenario.As("mia").PostAsync("intercom/close");
        await liam.FailAsync(HttpMethod.Post, "talk/start", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_TARGET_OFFLINE");
        await liam.FailAsync(
            HttpMethod.Post, "talk/start", new { toUserGuid = "liam" }, HttpStatusCode.Conflict, "CHAT_INTERCOM_TARGET_OFFLINE");
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>(
            $"SELECT count(*) FROM intercom_talk_log WHERE id = '{talkId}' AND listener_count = 1"));
    }

    [Fact]
    public void 点名说完超过30秒_没选人就恢复对全店说()
    {
        var floor = new TalkFloor();
        var now = DateTimeOffset.UtcNow;
        var mia = Guid.NewGuid();
        var (talk, _, _) = floor.TryStart("1001", Guid.NewGuid(), mia, "mia", "Mia", new PersonDto("liam", "Liam"), 1, now);
        Assert.Null(floor.ReplyTo("1001", "liam", now));
        // 从说完的时候算起，不是从开始说。
        floor.Stop(talk.Id, mia, now.AddSeconds(20));

        Assert.Equal("mia", floor.ReplyTo("1001", "liam", now.AddSeconds(49)));
        Assert.Null(floor.ReplyTo("1001", "liam", now.AddSeconds(50)));
        Assert.Null(floor.ReplyTo("1001", "mia", now.AddSeconds(21)));
        Assert.Null(floor.ReplyTo("1002", "liam", now.AddSeconds(21)));
    }

    [Fact]
    public async Task 说满30秒或3秒没声音_由服务端收回_声音过一会儿就丢掉()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("mia", "1001");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var mia = await scenario.OpenIntercomAsync("mia");
        var liam = await scenario.OpenIntercomAsync("liam");
        var intercom = scenario.App.Services.GetRequiredService<IntercomService>();
        var now = DateTimeOffset.UtcNow;

        // Mia 按下以后没有声音传上来（断线）：3 秒后让出。
        var lost = await mia.StartTalkAsync();
        await intercom.SweepTalksAsync(now.AddSeconds(2), CancellationToken.None);
        await liam.FailAsync(HttpMethod.Post, "talk/start", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_BUSY");
        await intercom.SweepTalksAsync(now.AddSeconds(10), CancellationToken.None);

        // Liam 一直在说：到 30 秒强制收回，之后再传就被拒。
        var tooLong = await liam.StartTalkAsync();
        await liam.AudioAsync(tooLong, 0, 1);
        await intercom.SweepTalksAsync(now.AddSeconds(45), CancellationToken.None);
        await liam.FailAsync(
            HttpMethod.Post, $"talk/{tooLong}/audio?seq=1", new byte[] { 2 }, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_SPEAKING");
        Assert.Equal([1], await mia.ListenAsync(tooLong));

        Assert.Equal(
            ["speakerLost", "timeLimit"],
            await ReasonsAsync(scenario, "SELECT end_reason FROM intercom_talk_log ORDER BY started_at"));
        Assert.Equal(lost, (await scenario.Database.ScalarAsync<Guid>("SELECT id FROM intercom_talk_log WHERE end_reason = 'speakerLost'")).ToString());

        // 说完十几秒后内存里的声音就没了。
        await intercom.SweepTalksAsync(now.AddSeconds(120), CancellationToken.None);
        await mia.FailAsync(HttpMethod.Get, $"talk/{tooLong}/audio", null, HttpStatusCode.NotFound, "CHAT_INTERCOM_TALK_NOT_FOUND");
    }

    [Fact]
    public async Task 传得太多会被当场收回_按得太快会被拦住()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("mia", "1001");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var mia = await scenario.OpenIntercomAsync("mia");
        var liam = await scenario.OpenIntercomAsync("liam");
        await using var listener = await ChatListener.ConnectAsync(scenario, "liam");

        // 一次说话的声音有上限。超过就收回，和别的结束一样留记录、通知听的人。
        var talkId = await mia.StartTalkAsync();
        var full = new byte[TalkFloor.MaxChunkBytes];
        var chunks = (int)(TalkFloor.MaxTalkBytes / TalkFloor.MaxChunkBytes);
        for (var seq = 0; seq < chunks; seq++)
        {
            await mia.AudioAsync(talkId, seq, full);
        }

        await mia.FailAsync(
            HttpMethod.Post, $"talk/{talkId}/audio?seq={chunks}", new byte[] { 1 }, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_SPEAKING");
        Assert.Equal(talkId, (await listener.NextAsync("intercomTalkEnded")).GetProperty("talkId").GetString());
        Assert.Equal("timeLimit", await scenario.Database.ScalarAsync<string>($"SELECT end_reason FROM intercom_talk_log WHERE id = '{talkId}'"));
        await liam.SendAsync(HttpMethod.Post, $"talk/{await liam.StartTalkAsync()}/stop");

        // 每次抢话都会给全店发推送：同一台手机 10 秒内最多 6 次。
        for (var i = 0; i < 5; i++)
        {
            await mia.SendAsync(HttpMethod.Post, $"talk/{await mia.StartTalkAsync()}/stop");
        }

        await mia.FailAsync(HttpMethod.Post, "talk/start", null, HttpStatusCode.TooManyRequests, "CHAT_TOO_MANY_REQUESTS");
        await liam.StartTalkAsync();
    }

    [Fact]
    public async Task 下班_换卡_收回权限都会自动关闭_主后台连不上先沿用十分钟()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava", "zoe");
        foreach (var user in new[] { "mia", "liam", "ava", "zoe" })
        {
            scenario.App.MainApi.ClockIn(user, "1001");
        }

        var mia = await scenario.OpenIntercomAsync("mia");
        var liam = await scenario.OpenIntercomAsync("liam", platform: "android");
        await liam.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = FcmToken });
        var ava = await scenario.OpenIntercomAsync("ava");
        await scenario.OpenIntercomAsync("zoe");
        var intercom = scenario.App.Services.GetRequiredService<IntercomService>();
        var now = DateTimeOffset.UtcNow;

        // Liam 正在说话时打了下班卡；Ava 换了一张上班卡；Zoe 被店长移出了群。
        var talkId = await liam.StartTalkAsync();
        scenario.App.MainApi.OffShift("liam", "clockedOut");
        scenario.App.MainApi.ClockIn("ava", "1001", "punch-2");
        await scenario.As("mia").DeleteAsync($"conversations/{group}/members/zoe");
        await intercom.RecheckAllAsync(now, CancellationToken.None);

        Assert.Equal(
            ["ava:shiftChanged", "liam:clockedOut", "zoe:groupUnavailable"],
            await ReasonsAsync(
                scenario, "SELECT user_guid || ':' || end_reason FROM intercom_session WHERE ended_at IS NOT NULL ORDER BY user_guid"));
        await liam.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal((new IntercomPushTarget("fcm", FcmToken, false), "clockedOut"), Assert.Single(scenario.App.Wake.Closed));

        // 这张上班卡期间被移出群的人，刷新也不会被自动拉回来；换一张上班卡（比如第二天）才重新临时进群。
        Assert.Equal((false, "groupUnavailable"), Availability(await scenario.As("zoe").GetAsync("intercom/state")));
        await scenario.As("zoe").FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios" }, HttpStatusCode.Conflict,
            "CHAT_INTERCOM_NOT_AVAILABLE");
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"conversations/{group}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");
        scenario.App.MainApi.ClockIn("zoe", "1001", "punch-3");
        Assert.Equal((true, null), Availability(await scenario.As("zoe").GetAsync("intercom/state")));
        // 他没说完的那句也立刻收回。
        Assert.Equal("sessionClosed", await scenario.Database.ScalarAsync<string>($"SELECT end_reason FROM intercom_talk_log WHERE id = '{talkId}'"));
        Assert.Equal(1, (await scenario.As("mia").GetAsync("intercom/state")).GetProperty("onlineCount").GetInt32());

        // 主后台连不上：先照旧，10 分钟还没恢复就全部关掉。
        scenario.App.MainApi.OnShiftDown = true;
        await intercom.RecheckAllAsync(now.AddMinutes(9), CancellationToken.None);
        Assert.True((await scenario.As("mia").GetAsync("intercom/state")).GetProperty("isOpen").GetBoolean());
        await mia.SendAsync(HttpMethod.Get, "current");
        await intercom.RecheckAllAsync(now.AddMinutes(11), CancellationToken.None);
        await mia.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal("unverified", await scenario.Database.ScalarAsync<string>("SELECT end_reason FROM intercom_session WHERE user_guid = 'mia'"));

        // 账号停用、收回权限也是同一条路。
        scenario.App.MainApi.OnShiftDown = false;
        var again = await scenario.OpenIntercomAsync("mia");
        scenario.App.MainApi.OffShift("mia", permitted: false);
        await intercom.RecheckAllAsync(now, CancellationToken.None);
        await again.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
    }

    [Fact]
    public async Task 主后台通知打卡变化_马上重查这个人_密钥不对一律404()
    {
        await using var scenario = await ChatScenario.StartAsync(("Chat:Intercom:InternalKey", InternalKey));
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var liam = await scenario.OpenIntercomAsync("liam");
        await using var listener = await ChatListener.ConnectAsync(scenario, "zoe");

        scenario.App.MainApi.OffShift("liam");
        Assert.Equal(HttpStatusCode.NotFound, await NotifyAsync(scenario, "liam", null));
        Assert.Equal(HttpStatusCode.NotFound, await NotifyAsync(scenario, "liam", InternalKey + "x"));
        // 没带密钥时，连正文都没有的请求也是 404，不会因为正文不对先回 400。
        using (var http = scenario.App.CreateClient())
        {
            Assert.Equal(HttpStatusCode.NotFound, (await http.PostAsync("/internal/on-shift-changed", null)).StatusCode);
            using var empty = new HttpRequestMessage(HttpMethod.Post, "/internal/on-shift-changed");
            empty.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", InternalKey);
            Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(empty)).StatusCode);
        }

        await liam.SendAsync(HttpMethod.Get, "current");

        // 主后台传来的账号编号大小写可能和这边存的不一样。
        Assert.Equal(HttpStatusCode.OK, await NotifyAsync(scenario, "LIAM", InternalKey));
        await liam.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");

        // 借调的人打完上班卡：马上临时进群，App 开着的话收到通知去取状态、弹提示。
        scenario.App.MainApi.ClockIn("zoe", "1001");
        Assert.Equal(HttpStatusCode.OK, await NotifyAsync(scenario, "zoe", InternalKey));
        Assert.Equal(group, (await listener.NextAsync("conversationChanged")).GetProperty("conversationId").GetString());
        await listener.NextAsync("intercomChanged");
        await scenario.As("zoe").GetAsync($"conversations/{group}");

        scenario.App.MainApi.OnShiftDown = true;
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await NotifyAsync(scenario, "zoe", InternalKey));
    }

    [Fact]
    public async Task 没配密钥时通知接口不存在()
    {
        await using var scenario = await ChatScenario.StartAsync();
        Assert.Equal(HttpStatusCode.NotFound, await NotifyAsync(scenario, "liam", ""));
        Assert.Equal(HttpStatusCode.NotFound, await NotifyAsync(scenario, "liam", InternalKey));
    }

    [Fact]
    public async Task 锁屏上点离开_算主动关闭_不再推送给这台手机()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var liam = await scenario.OpenIntercomAsync("liam");
        await liam.SendAsync(HttpMethod.Put, "push-token", new { kind = "apns-ptt", token = ApnsToken });

        await liam.SendAsync(HttpMethod.Post, "leave");

        Assert.Equal((false, 0, false), OpenCountPrompt(await scenario.As("liam").GetAsync("intercom/state")));
        Assert.Empty(scenario.App.Wake.Closed);
        await liam.FailAsync(HttpMethod.Post, "leave", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal("user", await scenario.Database.ScalarAsync<string>("SELECT end_reason FROM intercom_session"));
    }

    [Theory]
    [InlineData("apns-ptt", "not-hex-token-not-hex-token-not-hex-token")]
    [InlineData("apns-ptt", "abcd")]
    [InlineData("fcm", "有/斜杠和中文的令牌-0123456789")]
    [InlineData("expo", ApnsToken)]
    [InlineData(null, ApnsToken)]
    public async Task 推送令牌格式不对不收(string? kind, string token)
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var liam = await scenario.OpenIntercomAsync("liam");

        await liam.FailAsync(HttpMethod.Put, "push-token", new { kind, token }, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        Assert.Equal(1, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_session WHERE push_token IS NULL"));
    }

    [Fact]
    public async Task 对讲令牌和登录令牌不能混用()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.CreateStoreGroupAsync("mia", "liam");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var liam = await scenario.OpenIntercomAsync("liam");
        using var http = scenario.App.CreateClient();

        // 对讲令牌当登录令牌用：不认。
        using var asLogin = new HttpRequestMessage(HttpMethod.Get, "/chat-api/v1/me");
        asLogin.Headers.TryAddWithoutValidation("Authorization", $"Bearer {liam.SessionToken}");
        scenario.App.MainApi.OnVerify = _ => Task.FromResult(new MainApiTokenResult(false, null, null, "invalid-token"));
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.SendAsync(asLogin)).StatusCode);

        // 登录令牌、空令牌当对讲令牌用：也不认。
        foreach (var header in new[] { "Bearer liam.x.y", "Intercom liam.x.y", "Intercom ", "" })
        {
            using var asDevice = new HttpRequestMessage(HttpMethod.Post, "/chat-api/v1/intercom/rt/talk/start");
            asDevice.Headers.TryAddWithoutValidation("Authorization", header);
            Assert.Equal(HttpStatusCode.Unauthorized, (await http.SendAsync(asDevice)).StatusCode);
        }
    }

    [Fact]
    public async Task 谁在线_在班的都列出来_没开对讲的也列_不在班的不列()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava", "hq");
        scenario.App.MainApi.ClockIn("mia", "1001");
        scenario.App.MainApi.ClockIn("liam", "1001");
        // 总部的人在群里，但今天在别的店上班。
        scenario.App.MainApi.ClockIn("hq", "1002");
        var mia = await scenario.OpenIntercomAsync("mia");
        await mia.StartTalkAsync();

        var members = (await scenario.As("liam").GetAsync("intercom/members")).EnumerateArray()
            .Select(member => (
                member.GetProperty("displayName").GetString(), member.GetProperty("intercomOn").GetBoolean(),
                member.GetProperty("isSpeaking").GetBoolean()))
            .ToList();
        Assert.Equal([("Mia", true, true), ("Liam", false, false)], members);

        // 没打卡的人不带群编号问不出来（不知道问哪家店）；带上自己在的门店群就能看，不用打卡，也不用自己开着。
        var ava = scenario.As("ava");
        await ava.FailAsync(HttpMethod.Get, "intercom/members", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");
        Assert.Equal(["Mia:True", "Liam:False"], await MembersAsync(ava, group));
        var state = await ava.GetAsync("intercom/state");
        Assert.Equal((false, "waitingClockIn"), Availability(state));
        Assert.Equal([(group, "Kotara", 1, false)], OtherGroups(state));
        // 在别的店上班的人（总部在 1002 打的卡）也能看这个群的。
        Assert.Equal(["Mia:True", "Liam:False"], await MembersAsync(scenario.As("hq"), group));

        // 不在这个群里的、没有对讲权限的、不是门店群的都不行。
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"intercom/members?conversationId={group}", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");
        scenario.App.MainApi.OffShift("ava", "waitingClockIn", permitted: false);
        await ava.FailAsync(
            HttpMethod.Get, $"intercom/members?conversationId={group}", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");
        Assert.Empty(OtherGroups(await ava.GetAsync("intercom/state")));
        var plain = await scenario.CreateGroupAsync("liam");
        await scenario.As("liam").FailAsync(
            HttpMethod.Get, $"intercom/members?conversationId={plain}", null, HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");
    }

    [Fact]
    public async Task 管理员和店长不打卡也能手动开_店员不行_店长只能开主分店()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var kotara = await scenario.CreateStoreGroupAsync("mia", "liam", "hq", "noah");
        var glendale = await scenario.CreateStoreGroupOfAsync("1002", "Glendale 门店群", "noah", "zoe");
        scenario.App.MainApi.ClockIn("liam", "1001");
        await scenario.OpenIntercomAsync("liam");
        await using var listener = await ChatListener.ConnectAsync(scenario, "mia");

        // 店长没打卡：状态还是「没打卡」，不弹提示，但主分店的门店群能开。
        var mia = scenario.As("mia");
        var state = await mia.GetAsync("intercom/state");
        Assert.Equal((false, "waitingClockIn"), Availability(state));
        Assert.Equal([(kotara, "Kotara", 1, true)], OtherGroups(state));
        // 不带群编号 = 开在班的那家店，没打卡就开不了。
        await mia.FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios" }, HttpStatusCode.Conflict,
            "CHAT_INTERCOM_NOT_AVAILABLE");

        var device = await OpenInAsync(scenario, "mia", kotara);
        Assert.Equal((true, 2, false), OpenCountPrompt(device.OpenedState));
        Assert.True(device.OpenedState.GetProperty("manual").GetBoolean());
        Assert.Equal(("1001", "Kotara", kotara), (
            device.OpenedState.GetProperty("storeCode").GetString(), device.OpenedState.GetProperty("storeName").GetString(),
            device.OpenedState.GetProperty("conversationId").GetString()));
        Assert.Equal("manual", await scenario.Database.ScalarAsync<string>(
            "SELECT clock_in_punch_guid FROM intercom_session WHERE user_guid = 'mia' AND ended_at IS NULL"));
        Assert.Equal(0, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_choice WHERE user_guid = 'mia'"));
        Assert.Equal(2, (await listener.NextAsync("intercomPresence")).GetProperty("onlineCount").GetInt32());

        // 手动开的和打卡开的在同一个频道里：互相听得到，名单里也都有。
        var talkId = await device.StartTalkAsync();
        await device.AudioAsync(talkId, 0, 1, 2, 3);
        await device.SendAsync(HttpMethod.Post, $"talk/{talkId}/stop");
        Assert.Equal(["Liam:True", "Mia:True"], await MembersAsync(scenario.As("liam"), null));
        Assert.Equal(["Liam:True", "Mia:True"], await MembersAsync(mia, null));

        // 自己关：没有上班卡可记，关了以后还能再开。
        await mia.PostAsync("intercom/close");
        Assert.Equal("user", await scenario.Database.ScalarAsync<string>("SELECT end_reason FROM intercom_session WHERE user_guid = 'mia'"));
        Assert.Equal(0, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_choice WHERE user_guid = 'mia'"));
        Assert.Equal([(kotara, "Kotara", 1, true)], OtherGroups(await mia.GetAsync("intercom/state")));

        // 店员没打卡：看得到几个人开着，但开不了。
        var ava = scenario.As("ava");
        await scenario.As("hq").PostAsync($"conversations/{kotara}/members", new { userGuids = new[] { "ava" } });
        Assert.Equal([(kotara, "Kotara", 1, false)], OtherGroups(await ava.GetAsync("intercom/state")));
        await ava.FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios", conversationId = kotara },
            HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");

        // 别的店的店长在这个群里也只能看：店长只管自己的主分店。
        Assert.Equal(
            [(kotara, "Kotara", 1, false), (glendale, "Glendale", 0, true)],
            OtherGroups(await scenario.As("noah").GetAsync("intercom/state")).OrderByDescending(group => group.Store).ToList());
        await scenario.As("noah").FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios", conversationId = kotara },
            HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");

        // 管理员：自己在的门店群都能开，不在群里的要先进群；一个账号同时只在一家店，开另一家时前一家自动关。
        await scenario.As("hq").FailAsync(
            HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios", conversationId = glendale },
            HttpStatusCode.Conflict, "CHAT_INTERCOM_NOT_AVAILABLE");
        await scenario.As("hq").PostAsync($"conversations/{glendale}/members", new { userGuids = new[] { "hq" } });
        var hqKotara = await OpenInAsync(scenario, "hq", kotara);
        var hqGlendale = await OpenInAsync(scenario, "hq", glendale);
        await hqKotara.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal(("1002", 1), (
            hqGlendale.OpenedState.GetProperty("storeCode").GetString(), hqGlendale.OpenedState.GetProperty("onlineCount").GetInt32()));
        Assert.Equal([(kotara, "Kotara", 1, true)], OtherGroups(await scenario.As("hq").GetAsync("intercom/state")));

        // 没有对讲权限的店长、普通群、不存在的群都开不了。
        scenario.App.MainApi.OffShift("mia", "waitingClockIn", permitted: false);
        Assert.Empty(OtherGroups(await mia.GetAsync("intercom/state")));
        var plain = await scenario.CreateGroupAsync("mia");
        foreach (var (user, conversationId) in new[] { ("mia", kotara), ("noah", plain), ("hq", Guid.NewGuid().ToString()) })
        {
            await scenario.As(user).FailAsync(
                HttpMethod.Post, "intercom/open", new { deviceId = "phone", platform = "ios", conversationId }, HttpStatusCode.Conflict,
                "CHAT_INTERCOM_NOT_AVAILABLE");
        }
    }

    [Fact]
    public async Task 手动开的不跟上班卡关_打了卡改记到那张卡_满12小时_不再管这家店_被移出群才关()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var kotara = await scenario.CreateStoreGroupAsync("mia", "liam", "hq");
        var glendale = await scenario.CreateStoreGroupOfAsync("1002", "Glendale 门店群", "noah", "hq", "mia");
        var intercom = scenario.App.Services.GetRequiredService<IntercomService>();
        var now = DateTimeOffset.UtcNow;
        var mia = scenario.As("mia");

        // 没打卡、主后台说「已下班」「已日结」都不关手动开的。
        var device = await OpenInAsync(scenario, "mia", kotara);
        foreach (var reason in new[] { "waitingClockIn", "clockedOut", "storeClosed" })
        {
            scenario.App.MainApi.OffShift("mia", reason);
            await intercom.RecheckAllAsync(now, CancellationToken.None);
            Assert.True(await intercom.RecheckUserAsync("mia", CancellationToken.None));
        }

        await device.SendAsync(HttpMethod.Get, "current");
        Assert.Equal((true, 1, false), OpenCountPrompt(await mia.GetAsync("intercom/state")));

        // 在这家店打了上班卡：这一次改记到那张卡上，不弹「开启对讲」，对讲令牌照旧能用；之后和店员一样，下班自动关。
        scenario.App.MainApi.ClockIn("mia", "1001", "punch-9");
        Assert.True(await intercom.RecheckUserAsync("mia", CancellationToken.None));
        var state = await mia.GetAsync("intercom/state");
        Assert.Equal((true, 1, false), OpenCountPrompt(state));
        Assert.False(state.GetProperty("manual").GetBoolean());
        Assert.Equal("punch-9", await scenario.Database.ScalarAsync<string>(
            "SELECT clock_in_punch_guid FROM intercom_session WHERE user_guid = 'mia' AND ended_at IS NULL"));
        await device.SendAsync(HttpMethod.Get, "current");
        scenario.App.MainApi.OffShift("mia", "clockedOut");
        Assert.True(await intercom.RecheckUserAsync("mia", CancellationToken.None));
        await device.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal("clockedOut", await scenario.Database.ScalarAsync<string>(
            "SELECT end_reason FROM intercom_session WHERE user_guid = 'mia'"));

        // 下班以后还能再手动开。开满 12 小时自动关，差一分钟不关。
        device = await OpenInAsync(scenario, "mia", kotara);
        await device.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = FcmToken });
        await intercom.RecheckAllAsync(now.Add(IntercomService.ManualLimit).AddMinutes(-1), CancellationToken.None);
        await device.SendAsync(HttpMethod.Get, "current");
        await intercom.RecheckAllAsync(now.Add(IntercomService.ManualLimit).AddMinutes(1), CancellationToken.None);
        await device.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.Equal((new IntercomPushTarget("fcm", FcmToken, false), "manualExpired"), Assert.Single(scenario.App.Wake.Closed));

        // 管理员手动开着 Glendale，又在 Kotara 打了卡：开着的不动（没人替他换店），在班的那家排在「还能开的」里，带上群编号就切过去。
        var hq = await OpenInAsync(scenario, "hq", glendale);
        scenario.App.MainApi.ClockIn("hq", "1001");
        Assert.True(await intercom.RecheckUserAsync("hq", CancellationToken.None));
        state = await scenario.As("hq").GetAsync("intercom/state");
        Assert.Equal((glendale, true, false), (
            state.GetProperty("conversationId").GetString(), state.GetProperty("manual").GetBoolean(),
            state.GetProperty("shouldPrompt").GetBoolean()));
        Assert.Equal([(kotara, "Kotara", 0, true)], OtherGroups(state));
        var switched = await OpenInAsync(scenario, "hq", kotara);
        await hq.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        Assert.False(switched.OpenedState.GetProperty("manual").GetBoolean());
        scenario.App.MainApi.OffShift("hq", "clockedOut");
        await intercom.RecheckAllAsync(now, CancellationToken.None);
        await switched.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");

        // 收回对讲权限、被移出群、不再是这家店的店长：都会关，原因各不相同。
        var again = await OpenInAsync(scenario, "mia", kotara);
        scenario.App.MainApi.OffShift("mia", "waitingClockIn", permitted: false);
        await intercom.RecheckAllAsync(now, CancellationToken.None);
        await again.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");

        scenario.App.MainApi.OffShift("mia", "waitingClockIn");
        hq = await OpenInAsync(scenario, "hq", kotara);
        again = await OpenInAsync(scenario, "mia", kotara);
        await scenario.As("hq").DeleteAsync($"conversations/{kotara}/members/mia");
        await intercom.RecheckAllAsync(now, CancellationToken.None);
        await again.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");
        await hq.SendAsync(HttpMethod.Get, "current");

        // Noah 在 Glendale 手动开着；目录同步后他的主分店换成了 Kotara，Glendale 那一次要关。
        var noah = await OpenInAsync(scenario, "noah", glendale);
        await scenario.SyncAsync(ChatScenario.DefaultDirectory with
        {
            Users = [.. ChatScenario.DefaultDirectory.Users.Select(user => user.UserGuid == "noah"
                ? ChatScenario.User("noah", "Noah", ["1001"], ["Chat.Use", "Chat.ManageMembers", "Chat.ManageStoreGroup"])
                : user)],
        });
        Assert.Equal((false, "waitingClockIn"), Availability(await scenario.As("noah").GetAsync("intercom/state")));
        await noah.FailAsync(HttpMethod.Get, "current", null, HttpStatusCode.Unauthorized, "CHAT_INTERCOM_SESSION_ENDED");

        Assert.Equal(
            ["mia:groupUnavailable", "mia:manualExpired", "mia:noPermission", "noah:noPermission"],
            await ReasonsAsync(
                scenario,
                "SELECT DISTINCT user_guid || ':' || end_reason FROM intercom_session "
                + "WHERE end_reason IN ('groupUnavailable', 'manualExpired', 'noPermission') ORDER BY 1"));
    }

    [Fact]
    public async Task 超过30天的对讲记录会清掉()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.Database.ExecuteAsync(
            $"""
            INSERT INTO intercom_talk_log (id, store_code, user_guid, started_at, duration_ms, listener_count, heard_count, end_reason)
            VALUES (gen_random_uuid(), '1001', 'mia', now() - interval '31 days', 1, 1, 1, 'released'),
                   (gen_random_uuid(), '1001', 'mia', now() - interval '29 days', 1, 1, 1, 'released');
            INSERT INTO intercom_choice (user_guid, clock_in_punch_guid, is_open, updated_at)
            VALUES ('mia', 'old', true, now() - interval '31 days'), ('mia', 'new', true, now());
            INSERT INTO intercom_session
                (user_guid, store_code, conversation_id, clock_in_punch_guid, device_id, platform, token_hash, started_at, verified_at, ended_at, end_reason)
            VALUES ('mia', '1001', '{group}', 'old', 'phone', 'ios', '\x01', now() - interval '32 days', now() - interval '32 days', now() - interval '31 days', 'user'),
                   ('mia', '1001', '{group}', 'new', 'phone', 'ios', '\x02', now(), now(), NULL, NULL);
            """);

        await scenario.App.Services.GetRequiredService<CleanupService>().RunAsync(CancellationToken.None);

        Assert.Equal((1, 1, 1), (
            await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_talk_log"),
            await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_choice"),
            await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM intercom_session")));
    }

    // 元组里的字节数组按引用比较，先转成文字再比。
    private static (string Audio, int NextSeq, bool Ended) Polled((byte[] Audio, int NextSeq, bool Ended) polled) =>
        (string.Join(',', polled.Audio), polled.NextSeq, polled.Ended);

    private static (bool Available, string? Reason) Availability(JsonElement state) =>
        (state.GetProperty("available").GetBoolean(), state.GetProperty("reason").GetString());

    private static (bool IsOpen, int OnlineCount, bool ShouldPrompt) OpenCountPrompt(JsonElement state) =>
        (state.GetProperty("isOpen").GetBoolean(), state.GetProperty("onlineCount").GetInt32(), state.GetProperty("shouldPrompt").GetBoolean());

    /// <summary>在某个门店群里点开启（带群编号）：管理员、店长没打卡时走这条。</summary>
    private static async Task<IntercomDevice> OpenInAsync(ChatScenario scenario, string userGuid, string conversationId)
    {
        var opened = await scenario.As(userGuid).PostAsync("intercom/open", new { deviceId = "phone", platform = "ios", conversationId });
        return new IntercomDevice(scenario.App.CreateClient(), opened.GetProperty("sessionToken").GetString()!, opened.GetProperty("state"));
    }

    private static List<(string Id, string Store, int Online, bool CanOpen)> OtherGroups(JsonElement state) =>
        state.GetProperty("otherGroups").EnumerateArray()
            .Select(group => (
                group.GetProperty("conversationId").GetString()!, group.GetProperty("storeName").GetString()!,
                group.GetProperty("onlineCount").GetInt32(), group.GetProperty("canOpen").GetBoolean()))
            .ToList();

    /// <summary>「谁开着对讲」的名单，写成「名字:开没开」。</summary>
    private static async Task<List<string>> MembersAsync(ChatClient client, string? conversationId) =>
        (await client.GetAsync(conversationId == null ? "intercom/members" : $"intercom/members?conversationId={conversationId}"))
        .EnumerateArray()
        .Select(member => $"{member.GetProperty("displayName").GetString()}:{member.GetProperty("intercomOn").GetBoolean()}")
        .ToList();

    private static async Task<List<string>> ReasonsAsync(ChatScenario scenario, string sql)
    {
        var reasons = new List<string>();
        await using var command = scenario.Database.DataSource.CreateCommand(sql);
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            reasons.Add(reader.GetString(0));
        }

        return reasons;
    }

    private static async Task<(HttpStatusCode Status, JsonElement Json)> RawAsync(ChatScenario scenario, string sessionToken, string path)
    {
        using var http = scenario.App.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/chat-api/v1/intercom/rt/{path}");
        request.Headers.TryAddWithoutValidation("Authorization", $"Intercom {sessionToken}");
        using var response = await http.SendAsync(request);
        return (response.StatusCode, await response.Content.ReadFromJsonAsync<JsonElement>());
    }

    [Fact]
    public async Task 主后台问能不能私聊_和选人页一致_密钥不对404()
    {
        await using var scenario = await ChatScenario.StartAsync(("Chat:Intercom:InternalKey", InternalKey), ("Chat:Direct:Enabled", "true"));
        async Task<(HttpStatusCode, bool?)> AskAsync(string user, string target, string key = InternalKey)
        {
            using var http = scenario.App.CreateClient();
            using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/can-reach")
            {
                Content = JsonContent.Create(new { userGuid = user, targetUserGuid = target }),
            };
            request.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", key);
            using var response = await http.SendAsync(request);
            return (response.StatusCode, response.IsSuccessStatusCode
                ? (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("allowed").GetBoolean() : null);
        }

        Assert.Equal((HttpStatusCode.OK, true), await AskAsync("liam", "mia"));
        Assert.Equal((HttpStatusCode.OK, false), await AskAsync("liam", "zoe"));
        Assert.Equal((HttpStatusCode.OK, true), await AskAsync("hq", "zoe"));
        // 本地没有这个人、主后台又问不到：回 503，主后台按「不能」处理。
        Assert.Equal((HttpStatusCode.ServiceUnavailable, null), await AskAsync("nobody", "mia"));
        Assert.Equal((HttpStatusCode.NotFound, null), await AskAsync("liam", "mia", InternalKey + "x"));
        Assert.Equal((HttpStatusCode.BadRequest, null), await AskAsync("liam", ""));
        await scenario.CreateGroupAsync("liam", "zoe");
        Assert.Equal((HttpStatusCode.OK, true), await AskAsync("liam", "zoe"));
    }

    private static async Task<HttpStatusCode> NotifyAsync(ChatScenario scenario, string userGuid, string? key)
    {
        using var http = scenario.App.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/on-shift-changed")
        {
            Content = JsonContent.Create(new { userGuid }),
        };
        if (key != null)
        {
            request.Headers.TryAddWithoutValidation("X-Chat-Internal-Key", key);
        }

        using var response = await http.SendAsync(request);
        return response.StatusCode;
    }
}
