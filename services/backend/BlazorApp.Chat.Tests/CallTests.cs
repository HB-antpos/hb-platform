using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

/// <summary>视频和语音通话：谁能打给谁、响铃、接听、加人、怎么算结束。</summary>
public sealed class CallTests
{
    [Fact]
    public async Task 一对一_打_响_接_挂断_两边都收到()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");
        await using var mia = await ChatListener.ConnectAsync(scenario, "mia");
        await using var liam = await ChatListener.ConnectAsync(scenario, "liam");

        var started = await StartAsync(scenario, "mia", group, "video", "liam");
        var call = started.GetProperty("call");
        var callId = call.GetProperty("id").GetGuid();
        Assert.Equal(("wss://rtc.invalid", $"join:{callId}:mia:Mia"), (
            started.GetProperty("mediaUrl").GetString(), started.GetProperty("mediaToken").GetString()));
        Assert.Equal(("video", "Kotara 门店群", "Mia"), (
            call.GetProperty("kind").GetString(), call.GetProperty("conversationName").GetString(),
            call.GetProperty("startedBy").GetProperty("displayName").GetString()));
        Assert.Equal("mia:joined liam:ringing", States(call));
        Assert.Equal(6, scenario.App.CallMedia.Rooms[callId]);
        Assert.Equal(JsonValueKind.Null, call.GetProperty("answeredAt").ValueKind);

        // 锁屏的手机靠推送响，内容够画出来电界面。
        var ring = Assert.Single(scenario.App.CallWake.Rings);
        Assert.Equal((CallPushKinds.Fcm, "fcm-token-0123456789-liam"), (ring.Target.Kind, ring.Target.Token));
        Assert.Equal(("video", "Mia", "Kotara 门店群", 2), (
            ring.Call.Kind, ring.Call.CallerName, ring.Call.ConversationName, ring.Call.PeopleCount));
        Assert.Empty(ring.Call.OtherNames);

        // 开着 App 的走实时通道，令牌和推送里的是同一个。
        var incoming = await liam.NextAsync("callIncoming");
        var ticket = incoming.GetProperty("ticket").GetString()!;
        Assert.Equal((callId, ring.Call.Ticket), (incoming.GetProperty("call").GetProperty("id").GetGuid(), ticket));

        var answered = await scenario.OnCall(ticket).PostAsync("calls/rt/answer", new { deviceId = "liam-phone" });
        Assert.Equal($"join:{callId}:liam:Liam", answered.GetProperty("mediaToken").GetString());
        Assert.Equal("mia:joined liam:joined", States(answered.GetProperty("call")));
        Assert.NotEqual(JsonValueKind.Null, answered.GetProperty("call").GetProperty("answeredAt").ValueKind);
        // 不知道上次成没成功时再发一次，结果一样。
        await scenario.OnCall(ticket).PostAsync("calls/rt/answer", new { deviceId = "liam-phone" });
        Assert.Equal("mia:joined liam:joined", States(await UntilAsync(mia, "mia:joined liam:joined")));

        // 一个人走了，通话就结束。
        await scenario.OnCall(ticket).PostAsync("calls/rt/leave");
        var ended = await UntilAsync(mia, "mia:left liam:left");
        Assert.Equal("completed", ended.GetProperty("endReason").GetString());
        Assert.Empty(scenario.App.CallMedia.Rooms);
        // 再挂一次也算成功；再接就说结束了。
        await scenario.OnCall(ticket).PostAsync("calls/rt/leave");
        await scenario.OnCall(ticket).FailAsync(
            HttpMethod.Post, "calls/rt/answer", new { deviceId = "liam-phone" }, HttpStatusCode.Conflict, "CHAT_CALL_ENDED");
        Assert.Equal("completed", (await scenario.OnCall(ticket).GetAsync("calls/rt/current")).GetProperty("endReason").GetString());
    }

    [Fact]
    public async Task 谁能打给谁_没权限_太旧_公告群_不在群里()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava", "zoe");
        await scenario.RegisterPhoneAsync("mia", "liam", "noah");
        var mia = scenario.As("mia");

        Assert.Equal(
            "ava:outdated liam:available zoe:noPermission",
            string.Join(' ', (await mia.GetAsync($"calls/people?conversationId={group}")).EnumerateArray()
                .Select(person => $"{person.GetProperty("userGuid").GetString()}:{person.GetProperty("state").GetString()}")
                .Order(StringComparer.Ordinal)));

        await StartFailsAsync(mia, group, ["ava"], HttpStatusCode.Conflict, "CHAT_CALL_TARGET_OUTDATED");
        await StartFailsAsync(mia, group, ["zoe"], HttpStatusCode.Conflict, "CHAT_CALL_TARGET_NOT_ALLOWED");
        // 不在这个群里的人、只有自己、超过六个人。
        await StartFailsAsync(mia, group, ["noah"], HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await StartFailsAsync(mia, group, ["mia"], HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        await StartFailsAsync(mia, group, ["a", "b", "c", "d", "e", "f"], HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call"));

        // 自己没权限、不在群里。
        await StartFailsAsync(scenario.As("zoe"), group, ["liam"], HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
        Assert.False((await scenario.As("zoe").GetAsync("me")).GetProperty("canCall").GetBoolean());
        Assert.True((await mia.GetAsync("me")).GetProperty("canCall").GetBoolean());
        await scenario.As("noah").FailAsync(
            HttpMethod.Get, $"calls/people?conversationId={group}", null, HttpStatusCode.NotFound, "CHAT_CONVERSATION_NOT_FOUND");

        var announcement = (await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'announcement'")).ToString();
        await StartFailsAsync(mia, announcement, ["liam"], HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");

        // 几个人里有响不了的，照常打给其他人。
        var call = (await StartAsync(scenario, "mia", group, "voice", "liam", "ava", "zoe")).GetProperty("call");
        Assert.Equal("mia:joined liam:ringing", States(call));
    }

    [Fact]
    public async Task 没人接_推未接_双方都能看到记录()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");
        var call = (await StartAsync(scenario, "mia", group, "video", "liam")).GetProperty("call");

        // 还没到 45 秒不动。
        await SweepAsync(scenario);
        Assert.Equal("ringing", await StateAsync(scenario, "liam"));
        await scenario.Database.ExecuteAsync("UPDATE call_participant SET ring_until = now() - interval '1 second' WHERE state = 'ringing'");
        await SweepAsync(scenario);

        Assert.Equal("missed", await StateAsync(scenario, "liam"));
        var push = await NextPushAsync(scenario);
        Assert.Equal(("未接视频通话", "Mia · Kotara 门店群", "liam"), (push.Title, push.Body, Assert.Single(push.UserGuids)));
        Assert.Equal(call.GetProperty("id").GetString(), push.Data!["missedCallId"]);

        var missed = Assert.Single((await scenario.As("liam").GetAsync("calls?missed=true")).GetProperty("items").EnumerateArray());
        Assert.Equal(("missed", "noAnswer", false, "Mia", 0, false), (
            missed.GetProperty("myState").GetString(), missed.GetProperty("endReason").GetString(),
            missed.GetProperty("outgoing").GetBoolean(), missed.GetProperty("others")[0].GetProperty("displayName").GetString(),
            missed.GetProperty("talkSeconds").GetInt32(), missed.GetProperty("canJoin").GetBoolean()));
        Assert.Empty((await scenario.As("mia").GetAsync("calls?missed=true")).GetProperty("items").EnumerateArray());
        Assert.True((await scenario.As("mia").GetAsync("calls")).GetProperty("items")[0].GetProperty("outgoing").GetBoolean());
        // 群里不留消息。
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message WHERE kind <> 'system'"));
    }

    [Fact]
    public async Task 打的人先挂了_对方停响并收到未接_拒接不推()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");

        var cancelled = await StartAsync(scenario, "mia", group, "voice", "liam");
        await scenario.OnCall(Ticket(cancelled)).PostAsync("calls/rt/leave");
        Assert.Equal("missed", await StateAsync(scenario, "liam"));
        Assert.Equal("未接语音通话", (await NextPushAsync(scenario)).Title);

        await StartAsync(scenario, "mia", group, "voice", "liam");
        await scenario.OnCall(scenario.App.CallWake.Rings.Last().Call.Ticket).PostAsync("calls/rt/leave");
        Assert.Equal(["cancelled", "declined"], (await scenario.As("liam").GetAsync("calls")).GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("endReason").GetString()).Order());
        await Task.Delay(300);
        Assert.False(scenario.App.MainApi.Pushes.Reader.TryRead(out _));
    }

    [Fact]
    public async Task 对方占线_马上知道_对方收到未接_不影响正在打的()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava");
        var talking = await StartAsync(scenario, "mia", group, "video", "liam");

        await StartFailsAsync(scenario.As("ava"), group, ["liam"], HttpStatusCode.Conflict, "CHAT_CALL_TARGET_BUSY", "ava-phone");

        Assert.Equal(["liam"], (await NextPushAsync(scenario)).UserGuids);
        Assert.Equal("mia:joined liam:ringing", States((await scenario.OnCall(Ticket(talking)).GetAsync("calls/rt/current"))));
        var record = (await scenario.As("liam").GetAsync("calls?missed=true")).GetProperty("items")[0];
        Assert.Equal(("busy", "busy"), (record.GetProperty("myState").GetString(), record.GetProperty("endReason").GetString()));
        Assert.Equal("inCall", (await scenario.As("ava").GetAsync($"calls/people?conversationId={group}")).EnumerateArray()
            .Single(person => person.GetProperty("userGuid").GetString() == "liam").GetProperty("state").GetString());
        // 正响着的人不能又打给别人；占线只开了一个房间。
        await StartFailsAsync(scenario.As("liam"), group, ["ava"], HttpStatusCode.Conflict, "CHAT_CALL_ALREADY_IN_CALL", "liam-phone");
        Assert.Single(scenario.App.CallMedia.Rooms);
    }

    [Fact]
    public async Task 多人_同时响_有人走不结束_通话中加人_没接到的能从记录进来()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava", "noah");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava", "noah");
        var started = await StartAsync(scenario, "mia", group, "video", "liam", "ava");
        var callId = started.GetProperty("call").GetProperty("id").GetString()!;
        var ring = scenario.App.CallWake.Rings.Single(item => item.Target.Token.EndsWith("liam")).Call;
        Assert.Equal((3, "Ava"), (ring.PeopleCount, Assert.Single(ring.OtherNames)));
        await scenario.OnCall(ring.Ticket).PostAsync("calls/rt/answer", new { deviceId = "liam-phone" });

        // 一个没接到，另外两个接着聊；推送写明还没结束。
        await scenario.Database.ExecuteAsync("UPDATE call_participant SET ring_until = now() - interval '1 second' WHERE state = 'ringing'");
        await SweepAsync(scenario);
        var push = await NextPushAsync(scenario);
        Assert.Equal(("ava", true), (Assert.Single(push.UserGuids), push.Body.Contains("点开可以加入")));
        var record = (await scenario.As("ava").GetAsync("calls")).GetProperty("items")[0];
        Assert.True(record.GetProperty("canJoin").GetBoolean());

        await scenario.As("ava").PostAsync($"calls/{callId}/join", new { deviceId = "ava-phone" });
        var invited = await scenario.OnCall(ring.Ticket).PostAsync("calls/rt/invite", new { userGuids = new[] { "noah", "ava" } });
        Assert.Equal("mia:joined ava:joined liam:joined noah:ringing", States(invited));
        Assert.Equal("Liam", scenario.App.CallWake.Rings.Last().Call.CallerName);

        // 没被叫过的人进不去。
        await scenario.As("hq").FailAsync(
            HttpMethod.Post, $"calls/{callId}/join", new { deviceId = "x" }, HttpStatusCode.Conflict, "CHAT_CALL_ENDED");
        // 发起的人走了，其他人不受影响；走了还能再进来。
        await scenario.OnCall(Ticket(started)).PostAsync("calls/rt/leave");
        Assert.Equal("mia:left ava:joined liam:joined noah:ringing", States(await scenario.OnCall(ring.Ticket).GetAsync("calls/rt/current")));
        await scenario.As("mia").PostAsync($"calls/{callId}/join", new { deviceId = "mia-phone" });
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call WHERE ended_at IS NULL"));
    }

    [Fact]
    public async Task 最多六个人_满了加不进也叫不了()
    {
        await using var scenario = await ChatScenario.StartAsync(("Chat:Call:MaxParticipants", "3"));
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava", "noah");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava", "noah");
        Assert.Equal(3, (await scenario.As("mia").GetAsync("me")).GetProperty("callMaxParticipants").GetInt32());
        var started = await StartAsync(scenario, "mia", group, "video", "liam", "ava");

        await scenario.OnCall(Ticket(started)).FailAsync(
            HttpMethod.Post, "calls/rt/invite", new { userGuids = new[] { "noah" } }, HttpStatusCode.Conflict, "CHAT_CALL_FULL");
        // 拒接空出一个位置，叫了别人以后，拒接的人就进不来了。
        var ava = scenario.App.CallWake.Rings.Single(item => item.Target.Token.EndsWith("ava")).Call;
        await scenario.OnCall(ava.Ticket).PostAsync("calls/rt/leave");
        await scenario.OnCall(Ticket(started)).PostAsync("calls/rt/invite", new { userGuids = new[] { "noah" } });
        await scenario.OnCall(ava.Ticket).FailAsync(
            HttpMethod.Post, "calls/rt/answer", new { deviceId = "ava-phone" }, HttpStatusCode.Conflict, "CHAT_CALL_FULL");
        Assert.False((await scenario.As("ava").GetAsync("calls")).GetProperty("items")[0].GetProperty("canJoin").GetBoolean());
    }

    [Fact]
    public async Task 几台手机一起响_一台接了别的接不了_正在打的手机重开后能接着打新的()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava");
        await scenario.As("liam").PutAsync("calls/device", new { deviceId = "liam-pda", platform = "android" });
        await StartAsync(scenario, "mia", group, "video", "liam");
        var ticket = scenario.App.CallWake.Rings.Single().Call.Ticket;
        await scenario.OnCall(ticket).PostAsync("calls/rt/answer", new { deviceId = "liam-pda" });

        await scenario.OnCall(ticket).FailAsync(
            HttpMethod.Post, "calls/rt/answer", new { deviceId = "liam-phone" }, HttpStatusCode.Conflict, "CHAT_CALL_ANSWERED_ELSEWHERE");
        await StartFailsAsync(scenario.As("liam"), group, ["ava"], HttpStatusCode.Conflict, "CHAT_CALL_ALREADY_IN_CALL", "liam-phone");

        // App 闪退后重开：问得到还在哪通里，同一台手机打新的会先替他挂掉旧的。
        Assert.Equal("mia:joined liam:joined", States((await scenario.As("mia").GetAsync("calls/active")).GetProperty("call")));
        var next = await StartAsync(scenario, "mia", group, "voice", "ava");
        Assert.Equal("mia:joined ava:ringing", States(next.GetProperty("call")));
        Assert.Equal(JsonValueKind.Null, (await scenario.As("liam").GetAsync("calls/active")).ValueKind);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call WHERE end_reason = 'completed'"));
    }

    [Fact]
    public async Task 两个人同时打给对方_只有一通打得出去_不会互相卡住()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");

        var results = await Task.WhenAll(new[] { ("mia", "liam"), ("liam", "mia") }.Select(async pair =>
        {
            try
            {
                await StartAsync(scenario, pair.Item1, group, "video", pair.Item2);
                return true;
            }
            catch (Xunit.Sdk.XunitException)
            {
                return false;
            }
        }));

        Assert.Single(results, true);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call WHERE ended_at IS NULL"));
    }

    [Fact]
    public async Task 通话中被移出群或收回权限_请出去_打满60分钟结束()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam", "ava");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava");
        var started = await StartAsync(scenario, "mia", group, "video", "liam", "ava");
        var callId = started.GetProperty("call").GetProperty("id").GetGuid();
        foreach (var ring in scenario.App.CallWake.Rings.ToList())
        {
            await scenario.OnCall(ring.Call.Ticket).PostAsync("calls/rt/answer", new { deviceId = ring.Target.Token[^4..] });
        }

        await scenario.As("hq").DeleteAsync($"conversations/{group}/members/ava");
        await SweepAsync(scenario);
        Assert.Equal("left", await StateAsync(scenario, "ava"));
        Assert.Contains((callId, "ava"), scenario.App.CallMedia.Removed);
        var avaTicket = scenario.App.CallWake.Rings.Single(item => item.Target.Token.EndsWith("ava")).Call.Ticket;
        await scenario.OnCall(avaTicket).FailAsync(
            HttpMethod.Post, "calls/rt/answer", new { deviceId = "ava-phone" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");

        // 进房令牌还没过期，又连回 LiveKit：下一轮再请出去。
        scenario.App.CallMedia.Removed.Clear();
        scenario.App.CallMedia.Connected[callId] = ["mia", "liam", "ava"];
        await ReconcileAsync(scenario);
        Assert.Contains((callId, "ava"), scenario.App.CallMedia.Removed);

        await scenario.Database.ExecuteAsync("UPDATE call SET started_at = now() - interval '61 minutes'");
        await SweepAsync(scenario);
        Assert.Equal("timeLimit", await scenario.Database.ScalarAsync<string>("SELECT end_reason FROM call"));
        Assert.Empty(scenario.App.CallMedia.Rooms);

        // 停用账号：响着的也停，只剩一个人就结束。
        await scenario.Database.ExecuteAsync("DELETE FROM call");
        await StartAsync(scenario, "mia", group, "video", "liam");
        await scenario.Database.ExecuteAsync("UPDATE chat_user SET can_call = false WHERE user_guid = 'liam'");
        await SweepAsync(scenario);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call WHERE end_reason = 'noAnswer'"));
    }

    [Fact]
    public async Task 断线超过30秒算离开_连不上LiveKit时不动()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");
        var callId = (await StartAsync(scenario, "mia", group, "video", "liam")).GetProperty("call").GetProperty("id").GetGuid();
        await scenario.OnCall(scenario.App.CallWake.Rings.Single().Call.Ticket).PostAsync("calls/rt/answer", new { deviceId = "liam-phone" });
        const string LongAgo = "UPDATE call_participant SET last_seen_at = now() - interval '31 seconds'";

        scenario.App.CallMedia.IsDown = true;
        await scenario.Database.ExecuteAsync(LongAgo);
        await ReconcileAsync(scenario);
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call WHERE ended_at IS NULL"));

        scenario.App.CallMedia.Connected[callId] = ["mia", "liam"];
        scenario.App.CallMedia.IsDown = false;
        await ReconcileAsync(scenario);
        Assert.Equal("joined", await StateAsync(scenario, "liam"));

        scenario.App.CallMedia.Connected[callId] = ["mia"];
        await scenario.Database.ExecuteAsync(LongAgo);
        await ReconcileAsync(scenario);
        Assert.Equal("left", await StateAsync(scenario, "liam"));
        Assert.Equal("completed", await scenario.Database.ScalarAsync<string>("SELECT end_reason FROM call"));
    }

    [Fact]
    public async Task LiveKit坏了_马上报错_对方不响_不留记录()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");
        scenario.App.CallMedia.IsDown = true;

        await StartFailsAsync(scenario.As("mia"), group, ["liam"], HttpStatusCode.ServiceUnavailable, "CHAT_CALL_UNAVAILABLE");

        Assert.Empty(scenario.App.CallWake.Rings);
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call"));
    }

    [Fact]
    public async Task 总开关关着_按钮不出现_也打不了()
    {
        await using var scenario = await ChatScenario.StartAsync(("Chat:Call:Enabled", "false"));
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");

        Assert.False((await scenario.As("mia").GetAsync("me")).GetProperty("canCall").GetBoolean());
        await StartFailsAsync(scenario.As("mia"), group, ["liam"], HttpStatusCode.ServiceUnavailable, "CHAT_CALL_UNAVAILABLE");
        Assert.Empty((await scenario.As("mia").GetAsync("calls")).GetProperty("items").EnumerateArray());
        // 退出登录照样能删掉这台手机。
        await scenario.As("mia").DeleteAsync("calls/device/phone");
    }

    [Fact]
    public async Task 没有谷歌服务的PDA_挂着连接等来电_退出登录后令牌作废()
    {
        const string token = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL";
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia");
        await scenario.As("liam").PutAsync("calls/device", new { deviceId = "pda", platform = "android", waitToken = token });
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>(
            $"SELECT count(*) FROM call_device WHERE wait_token_hash = convert_to('{token}', 'UTF8')"));
        var pda = scenario.OnCall(token, "CallDevice");

        // 先挂着，来电时马上回来，带着通话令牌。
        var waiting = pda.GetAsync("calls/rt/wait");
        await Task.Delay(300);
        Assert.False(waiting.IsCompleted);
        var started = await StartAsync(scenario, "mia", group, "video", "liam");
        var invite = (await waiting.WaitAsync(TimeSpan.FromSeconds(5))).GetProperty("invite");
        Assert.Equal("Mia", invite.GetProperty("call").GetProperty("startedBy").GetProperty("displayName").GetString());
        var callId = invite.GetProperty("call").GetProperty("id").GetString();

        // 已经在响的这一通不再报；连接刚好断开时打来的，重连后马上补上。
        var skipped = pda.GetAsync($"calls/rt/wait?skip={callId}");
        Assert.Equal(callId, (await pda.GetAsync("calls/rt/wait")).GetProperty("invite").GetProperty("call").GetProperty("id").GetString());
        Assert.False(skipped.IsCompleted);
        await scenario.OnCall(invite.GetProperty("ticket").GetString()!).PostAsync("calls/rt/answer", new { deviceId = "pda" });

        // 退出登录：挂着的连接马上回来，令牌不能再用。
        await scenario.As("liam").DeleteAsync("calls/device/pda");
        await Assert.ThrowsAnyAsync<Xunit.Sdk.XunitException>(() => skipped.WaitAsync(TimeSpan.FromSeconds(5)));
        await pda.FailAsync(HttpMethod.Get, "calls/rt/wait", null, HttpStatusCode.Unauthorized, "CHAT_CALL_WAIT_REJECTED");
        Assert.NotNull(Ticket(started));
    }

    [Fact]
    public async Task 登记手机_换人登录归新的人_同一个推送令牌只留一台_填错的不收()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var liam = scenario.As("liam");
        await liam.PutAsync("calls/device", new { deviceId = "shared", platform = "android", pushKind = "fcm", pushToken = "fcm-token-0123456789-a" });
        await scenario.As("ava").PutAsync("calls/device", new { deviceId = "shared", platform = "android", pushKind = "fcm", pushToken = "fcm-token-0123456789-a" });
        Assert.Equal("ava", await scenario.Database.ScalarAsync<string>("SELECT string_agg(user_guid, ',') FROM call_device"));
        // 别人的手机删不掉。
        await liam.DeleteAsync("calls/device/shared");
        // 重装后设备编号变了、推送令牌没变。
        await liam.PutAsync("calls/device", new { deviceId = "reinstalled", platform = "android", pushKind = "fcm", pushToken = "fcm-token-0123456789-a" });
        Assert.Equal("liam:reinstalled", await scenario.Database.ScalarAsync<string>("SELECT string_agg(user_guid || ':' || device_id, ',') FROM call_device"));

        foreach (var body in new object[]
        {
            new { deviceId = "x", platform = "windows" },
            new { deviceId = "x", platform = "ios", pushKind = "apns-voip", pushToken = "not/hex/../../../etc/passwd/aaaaaaaaaaaa" },
            new { deviceId = "x", platform = "ios", pushKind = "fcm", pushToken = "fcm-token-0123456789-a" },
            new { deviceId = "x", platform = "android", pushKind = "fcm" },
            new { deviceId = "x", platform = "android", waitToken = "short" },
        })
        {
            await liam.FailAsync(HttpMethod.Put, "calls/device", body, HttpStatusCode.BadRequest, "CHAT_INVALID_REQUEST");
        }

        // 没有通话权限的人登记不了：登记了也不会响。
        await scenario.As("zoe").FailAsync(
            HttpMethod.Put, "calls/device", new { deviceId = "z", platform = "android" }, HttpStatusCode.Forbidden, "CHAT_FORBIDDEN");
    }

    [Fact]
    public async Task 通话令牌改过的不认_一分钟最多打十次()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        await scenario.RegisterPhoneAsync("mia", "liam");
        var ticket = Ticket(await StartAsync(scenario, "mia", group, "video", "liam"));
        var parts = ticket.Split('.');
        foreach (var forged in new[]
        {
            $"{parts[0]}.{Convert.ToBase64String("liam"u8).TrimEnd('=')}.{parts[2]}", $"{Guid.NewGuid():N}.{parts[1]}.{parts[2]}", "x",
        })
        {
            await scenario.OnCall(forged).FailAsync(
                HttpMethod.Get, "calls/rt/current", null, HttpStatusCode.Unauthorized, "CHAT_CALL_ENDED");
        }

        for (var i = 0; i < 9; i++)
        {
            await StartFailsAsync(scenario.As("mia"), group, ["ava"], HttpStatusCode.Conflict, "CHAT_CALL_TARGET_OUTDATED");
        }

        await StartFailsAsync(scenario.As("mia"), group, ["ava"], HttpStatusCode.TooManyRequests, "CHAT_TOO_MANY_REQUESTS");
    }

    [Fact]
    public async Task 对讲_点名正在通话的人会告诉你_对全店说不叫醒他()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        await scenario.RegisterPhoneAsync("mia", "liam", "ava");
        foreach (var userGuid in new[] { "mia", "liam", "ava" })
        {
            scenario.App.MainApi.ClockIn(userGuid, "1001", $"punch-{userGuid}");
        }

        var mia = await scenario.OpenIntercomAsync("mia");
        foreach (var userGuid in new[] { "liam", "ava" })
        {
            var device = await scenario.OpenIntercomAsync(userGuid);
            await device.SendAsync(HttpMethod.Put, "push-token", new { kind = "fcm", token = $"fcm-token-0123456789-{userGuid}" });
        }

        await StartAsync(scenario, "liam", group, "voice", "ava");

        await mia.FailAsync(
            HttpMethod.Post, "talk/start", new { toUserGuid = "liam" }, HttpStatusCode.Conflict, "CHAT_INTERCOM_TARGET_IN_CALL");
        await mia.StartTalkAsync();
        // ava 还只是响着，没接，照样听得到。
        Assert.Equal("fcm-token-0123456789-ava", Assert.Single(scenario.App.Wake.Talks).Target.Token);
    }

    [Fact]
    public async Task 记录按时间翻页_保留30天_很久没登记的手机也清掉()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.RegisterPhoneAsync("mia", "liam");
        await scenario.Database.ExecuteAsync(
            $"""
            WITH c AS (
                INSERT INTO call (conversation_id, kind, started_by, started_at, answered_at, ended_at, end_reason)
                SELECT '{group}', 'video', 'mia', now() - n * interval '10 days', now() - n * interval '10 days' + interval '5 seconds',
                       now() - n * interval '10 days' + interval '65 seconds', 'completed'
                FROM generate_series(1, 4) n RETURNING id, started_at)
            INSERT INTO call_participant (call_id, user_guid, state, invited_at, joined_at, left_at)
            SELECT c.id, guid, 'left', c.started_at, c.started_at, c.started_at + interval '65 seconds'
            FROM c CROSS JOIN unnest(ARRAY['mia', 'liam']) AS guid;
            UPDATE call_device SET updated_at = now() - interval '61 days' WHERE user_guid = 'liam';
            """);

        var first = await scenario.As("mia").GetAsync("calls?limit=3");
        Assert.Equal((3, true, 60), (
            first.GetProperty("items").GetArrayLength(), first.GetProperty("hasMore").GetBoolean(),
            first.GetProperty("items")[0].GetProperty("talkSeconds").GetInt32()));
        var before = first.GetProperty("items")[2].GetProperty("startedAt").GetString()!;
        var second = await scenario.As("mia").GetAsync($"calls?limit=3&before={Uri.EscapeDataString(before)}");
        Assert.Equal((1, false), (second.GetProperty("items").GetArrayLength(), second.GetProperty("hasMore").GetBoolean()));

        await scenario.App.Services.GetRequiredService<CleanupService>().RunAsync(CancellationToken.None);
        // 三十天前结束的两条没了（第三条正好 30 天减 65 秒）。
        Assert.Equal(3L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM call"));
        Assert.Equal("mia", await scenario.Database.ScalarAsync<string>("SELECT string_agg(user_guid, ',') FROM call_device"));
    }

    private static Task<JsonElement> StartAsync(
        ChatScenario scenario, string caller, string conversationId, string kind, params string[] userGuids) =>
        scenario.As(caller).PostAsync("calls", new { conversationId, kind, userGuids, deviceId = $"{caller}-phone" });

    private static Task StartFailsAsync(
        ChatClient client, string conversationId, string[] userGuids, HttpStatusCode status, string errorCode,
        string deviceId = "mia-phone") =>
        client.FailAsync(HttpMethod.Post, "calls", new { conversationId, kind = "video", userGuids, deviceId }, status, errorCode);

    private static string Ticket(JsonElement joined) => joined.GetProperty("ticket").GetString()!;

    private static string States(JsonElement call) => string.Join(' ', call.GetProperty("participants").EnumerateArray()
        .Select(person => $"{person.GetProperty("userGuid").GetString()}:{person.GetProperty("state").GetString()}"));

    /// <summary>等到通话变成这个样子。</summary>
    private static async Task<JsonElement> UntilAsync(ChatListener listener, string states)
    {
        while (true)
        {
            var call = await listener.NextAsync("callChanged");
            if (States(call) == states)
            {
                return call;
            }
        }
    }

    private static Task SweepAsync(ChatScenario scenario) =>
        scenario.App.Services.GetRequiredService<CallService>().SweepAsync(CancellationToken.None);

    private static Task ReconcileAsync(ChatScenario scenario) =>
        scenario.App.Services.GetRequiredService<CallService>().ReconcileAsync(CancellationToken.None);

    private static async Task<string> StateAsync(ChatScenario scenario, string userGuid) => await scenario.Database.ScalarAsync<string>(
        $"SELECT state FROM call_participant WHERE user_guid = '{userGuid}' ORDER BY invited_at DESC LIMIT 1");

    private static async Task<MainApiPush> NextPushAsync(ChatScenario scenario)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        return await scenario.App.MainApi.Pushes.Reader.ReadAsync(timeout.Token);
    }
}
