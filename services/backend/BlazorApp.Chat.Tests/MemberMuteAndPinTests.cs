using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

/// <summary>按人禁言和置顶消息。场景里的角色等级：总部 100，店长 70，店员 30。</summary>
public sealed class MemberMuteAndPinTests
{
    // ------------------------------------------------------------------ 按人禁言

    [Fact]
    public async Task 总部能禁言店长_店长能禁言店员_同级上级和别店的都不行_别人看不出()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "noah", "liam", "ava");
        var path = $"conversations/{group}";
        var (hq, mia, liam) = (scenario.As("hq"), scenario.As("mia"), scenario.As("liam"));

        // 总部不在群里也能禁言店长。
        var before = DateTimeOffset.UtcNow;
        var detail = await hq.PutAsync($"{path}/members/mia/mute", new { duration = "1h", intercom = false });
        var mute = Member(detail, "mia").GetProperty("mute");
        var until = mute.GetProperty("until").GetDateTimeOffset();
        Assert.InRange(until, before.AddMinutes(59), DateTimeOffset.UtcNow.AddMinutes(61));
        Assert.Equal("HQ", mute.GetProperty("by").GetProperty("displayName").GetString());
        Assert.True(mute.GetProperty("canLift").GetBoolean());
        Assert.False(mute.GetProperty("intercom").GetBoolean());

        // 被禁言的店长：发不了、要不了上传地址、改不了群公告；管理的事照常。
        var mine = await mia.GetAsync(path);
        Assert.Equal(until, mine.GetProperty("myMute").GetProperty("until").GetDateTimeOffset());
        Assert.False(mine.GetProperty("permissions").GetProperty("canSend").GetBoolean());
        Assert.False(mine.GetProperty("permissions").GetProperty("canPin").GetBoolean());
        Assert.True(mine.GetProperty("permissions").GetProperty("canManage").GetBoolean());
        await mia.FailAsync(
            HttpMethod.Post, $"{path}/messages", new { clientMessageId = "m1", kind = "text", body = "x" },
            HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);
        await mia.FailAsync(
            HttpMethod.Post, "attachments/presign", ChatScenario.PresignBody(group), HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);
        await mia.FailAsync(HttpMethod.Patch, path, new { notice = "借公告说话" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await mia.FailAsync(HttpMethod.Delete, $"{path}/members/mia/mute", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        // 店长照样能禁言店员。名单里自己那一行：看得到自己被禁言，但动不了。
        detail = await mia.PutAsync($"{path}/members/liam/mute", new { duration = "10m" });
        Assert.True(Member(detail, "liam").GetProperty("mute").GetProperty("canLift").GetBoolean());
        Assert.False(Member(detail, "mia").GetProperty("mute").GetProperty("canLift").GetBoolean());
        Assert.False(Member(detail, "mia").GetProperty("canMute").GetBoolean());
        Assert.True(Member(detail, "ava").GetProperty("canMute").GetBoolean());

        // 同级的另一个店长、总部、自己：都禁不了。店员不能禁言别人；别家店的店长在群里也不行。
        await hq.PostAsync($"{path}/members", new { userGuids = new[] { "hq" } });
        foreach (var target in new[] { "noah", "hq", "mia" })
        {
            await mia.FailAsync(
                HttpMethod.Put, $"{path}/members/{target}/mute", new { duration = "10m" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        }

        await liam.FailAsync(
            HttpMethod.Put, $"{path}/members/ava/mute", new { duration = "10m" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("noah").FailAsync(
            HttpMethod.Put, $"{path}/members/ava/mute", new { duration = "10m" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        // 不在群里的人禁不了；时长只有四档。
        await hq.FailAsync(
            HttpMethod.Put, $"{path}/members/zoe/mute", new { duration = "10m" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await hq.FailAsync(
            HttpMethod.Put, $"{path}/members/ava/mute", new { duration = "2h" }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);

        // 别的成员看不出谁被禁言：数据里就不带，不是只在界面上藏。被禁言的店员只知道自己的。
        foreach (var viewer in new[] { "ava", "noah", "liam" })
        {
            var seen = await scenario.As(viewer).GetAsync(path);
            Assert.All(seen.GetProperty("members").EnumerateArray(), member =>
            {
                Assert.Equal(JsonValueKind.Null, member.GetProperty("mute").ValueKind);
                Assert.False(member.GetProperty("canMute").GetBoolean());
            });
            Assert.Equal(viewer == "liam", seen.GetProperty("myMute").ValueKind != JsonValueKind.Null);
        }

        // 群里不出提示。
        Assert.Equal(["created", "members_added"], await EventsAsync(scenario.As("ava"), path));

        // 解除以后马上能发；重复解除算成功，不重复留记录。
        await hq.DeleteAsync($"{path}/members/mia/mute");
        await hq.DeleteAsync($"{path}/members/mia/mute");
        await mia.SayAsync(group, "回来了");
        Assert.Equal(
            "member_muted:mia:1h,member_muted:liam:10m,member_unmuted:mia:",
            await scenario.Database.ScalarAsync<string>(
                """
                SELECT string_agg(action || ':' || target_guid || ':' || coalesce(detail ->> 'duration', ''), ',' ORDER BY id)
                FROM audit_log WHERE action IN ('member_muted', 'member_unmuted')
                """));
    }

    [Fact]
    public async Task 总部禁的店长动不了_到点自动恢复_移出再拉回禁言还在()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");
        var path = $"conversations/{group}";
        var (hq, mia) = (scenario.As("hq"), scenario.As("mia"));

        await hq.PutAsync($"{path}/members/liam/mute", new { duration = "forever" });
        var seen = Member(await mia.GetAsync(path), "liam");
        Assert.Equal(JsonValueKind.Null, seen.GetProperty("mute").GetProperty("until").ValueKind);
        Assert.False(seen.GetProperty("mute").GetProperty("canLift").GetBoolean());
        await mia.FailAsync(HttpMethod.Delete, $"{path}/members/liam/mute", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await mia.FailAsync(
            HttpMethod.Put, $"{path}/members/liam/mute", new { duration = "10m" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        // 不能靠退群重进绕过。
        await mia.DeleteAsync($"{path}/members/liam");
        await mia.PostAsync($"{path}/members", new { userGuids = new[] { "liam" } });
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, $"{path}/messages", new { clientMessageId = "l1", kind = "text", body = "x" },
            HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);

        // 到点：不用谁去清，时间一过就算没禁言。总部设的过期以后，店长可以重新禁。
        await hq.PutAsync($"{path}/members/ava/mute", new { duration = "10m" });
        await scenario.Database.ExecuteAsync(
            """
            UPDATE conversation_member SET muted_at = now() - interval '11 minutes', muted_until = now() - interval '1 minute'
            WHERE user_guid = 'ava' AND muted_at IS NOT NULL
            """);
        await scenario.As("ava").SayAsync(group, "到点了");
        var mine = await scenario.As("ava").GetAsync(path);
        Assert.Equal(JsonValueKind.Null, mine.GetProperty("myMute").ValueKind);
        Assert.True(mine.GetProperty("permissions").GetProperty("canSend").GetBoolean());
        Assert.Equal(JsonValueKind.Null, Member(await mia.GetAsync(path), "ava").GetProperty("mute").ValueKind);
        await mia.PutAsync($"{path}/members/ava/mute", new { duration = "24h" });
    }

    [Fact]
    public async Task 主后台没给角色等级时谁也禁言不了_等级跟着目录同步()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        Assert.Equal(70, await LevelAsync("mia"));

        // 单人刷新也带等级：店长被降成和店员同级，就禁言不了店员了。
        await new DirectoryStore(scenario.Database.DataSource).ReplaceUserAsync(
            "mia", ChatScenario.DefaultDirectory.Users.Single(user => user.UserGuid == "mia") with { Level = 30 },
            DateTimeOffset.UtcNow, CancellationToken.None);
        Assert.Equal(30, await LevelAsync("mia"));
        await scenario.As("mia").FailAsync(
            HttpMethod.Put, $"conversations/{group}/members/liam/mute", new { duration = "10m" },
            HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        // 主后台还是旧版：等级全是 0，总部也禁不了。宁可用不了，也不放错。
        await scenario.SyncAsync(new MainApiDirectory(
            ChatScenario.DefaultDirectory.Stores, ChatScenario.DefaultDirectory.Users.Select(user => user with { Level = 0 }).ToList()));
        await scenario.As("hq").FailAsync(
            HttpMethod.Put, $"conversations/{group}/members/liam/mute", new { duration = "10m" },
            HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        Assert.False(Member(await scenario.As("hq").GetAsync($"conversations/{group}"), "liam").GetProperty("canMute").GetBoolean());

        Task<int> LevelAsync(string userGuid) =>
            scenario.Database.ScalarAsync<int>($"SELECT role_level FROM chat_user WHERE user_guid = '{userGuid}'");
    }

    [Fact]
    public async Task 同时禁止对讲_不能说还能听_没勾的对讲照常()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        var path = $"conversations/{group}";
        scenario.App.MainApi.ClockIn("mia", "1001");
        scenario.App.MainApi.ClockIn("liam", "1001");
        var miaPhone = await scenario.OpenIntercomAsync("mia");
        var liamPhone = await scenario.OpenIntercomAsync("liam");

        // 只禁言：群里发不了，对讲照常能说。
        await scenario.As("mia").PutAsync($"{path}/members/liam/mute", new { duration = "1h", intercom = false });
        var talk = await liamPhone.StartTalkAsync();
        await liamPhone.SendAsync(HttpMethod.Post, $"talk/{talk}/stop");

        // 连对讲一起禁：按住说话被拒绝，别人说的照样听得到。
        await scenario.As("mia").PutAsync($"{path}/members/liam/mute", new { duration = "1h", intercom = true });
        Assert.True((await scenario.As("liam").GetAsync(path)).GetProperty("myMute").GetProperty("intercom").GetBoolean());
        await liamPhone.FailAsync(HttpMethod.Post, "talk/start", null, HttpStatusCode.Forbidden, ChatErrorCodes.IntercomMuted);
        await liamPhone.FailAsync(
            HttpMethod.Post, "talk/start", new { toUserGuid = "mia" }, HttpStatusCode.Forbidden, ChatErrorCodes.IntercomMuted);
        var heard = await miaPhone.StartTalkAsync();
        await miaPhone.AudioAsync(heard, 0, 1, 2);
        await miaPhone.SendAsync(HttpMethod.Post, $"talk/{heard}/stop");
        Assert.Equal([1, 2], await liamPhone.ListenAsync(heard));

        // 解除以后马上能说。
        await scenario.As("mia").DeleteAsync($"{path}/members/liam/mute");
        await liamPhone.StartTalkAsync();

        // 普通群没有对讲，勾了也不记。
        var other = await scenario.CreateGroupAsync("mia", "liam");
        var detail = await scenario.As("hq").PutAsync($"conversations/{other}/members/mia/mute", new { duration = "10m", intercom = true });
        Assert.False(Member(detail, "mia").GetProperty("mute").GetProperty("intercom").GetBoolean());
    }

    // ------------------------------------------------------------------ 置顶消息

    [Fact]
    public async Task 店长置顶_最多五条_语音提示和撤回的不行_撤回跟着取消_被禁言时不能置顶()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "noah", "liam");
        var path = $"conversations/{group}";
        var (hq, mia, liam) = (scenario.As("hq"), scenario.As("mia"), scenario.As("liam"));
        var sent = new List<JsonElement>();
        for (var index = 0; index < 6; index++)
        {
            sent.Add(await liam.SayAsync(group, $"通知 {index}"));
        }

        var seqs = sent.Select(message => message.GetProperty("seq").GetInt64()).ToList();

        // 店员、别家店的店长不能置顶。
        foreach (var user in new[] { "liam", "noah" })
        {
            await scenario.As(user).FailAsync(
                HttpMethod.Post, $"{path}/pins", new { seq = seqs[0] }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        }

        var detail = default(JsonElement);
        foreach (var seq in seqs.Take(5))
        {
            detail = await mia.PostAsync($"{path}/pins", new { seq });
        }

        // 新置顶的在前；带消息内容和谁置顶的。
        var pins = detail.GetProperty("pins").EnumerateArray().ToList();
        Assert.Equal(seqs.Take(5).Reverse(), pins.Select(pin => pin.GetProperty("message").GetProperty("seq").GetInt64()));
        Assert.Equal("通知 4", pins[0].GetProperty("message").GetProperty("body").GetString());
        Assert.Equal("Liam", pins[0].GetProperty("message").GetProperty("sender").GetProperty("displayName").GetString());
        Assert.Equal("Mia", pins[0].GetProperty("pinnedBy").GetProperty("displayName").GetString());
        Assert.Equal(5, detail.GetProperty("pinLimit").GetInt32());
        Assert.True(detail.GetProperty("permissions").GetProperty("canPin").GetBoolean());

        // 满了不自动挤掉旧的；已经置顶的再置顶算成功，不重复出提示。
        await mia.FailAsync(HttpMethod.Post, $"{path}/pins", new { seq = seqs[5] }, HttpStatusCode.Conflict, ChatErrorCodes.PinLimit);
        await mia.PostAsync($"{path}/pins", new { seq = seqs[0] });
        var items = (await liam.GetAsync($"{path}/messages?limit=100")).GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(
            seqs.Take(5),
            items.Where(item => item.GetProperty("kind").GetString() == "system"
                    && item.GetProperty("payload").GetProperty("event").GetString() == "message_pinned")
                .Select(item => item.GetProperty("payload").GetProperty("seq").GetInt64()));
        Assert.Equal(seqs[5] + 5, items[^1].GetProperty("seq").GetInt64());

        // 店员看得到置顶，但没有置顶的权限。
        var seenByLiam = await liam.GetAsync(path);
        Assert.Equal(5, seenByLiam.GetProperty("pins").GetArrayLength());
        Assert.False(seenByLiam.GetProperty("permissions").GetProperty("canPin").GetBoolean());

        // 取消：不管是谁置顶的，总部也能取消；重复取消算成功；群里不出提示。
        await hq.DeleteAsync($"{path}/pins/{seqs[0]}");
        detail = await hq.DeleteAsync($"{path}/pins/{seqs[0]}");
        Assert.Equal(4, detail.GetProperty("pins").GetArrayLength());
        Assert.Equal(seqs[5] + 5, (await liam.GetAsync(path)).GetProperty("conversation").GetProperty("lastSeq").GetInt64());

        // 撤回的内容不能还挂在顶上。
        await mia.PostAsync($"messages/{sent[1].GetProperty("id").GetString()}/recall");
        Assert.Equal(
            [seqs[4], seqs[3], seqs[2]],
            (await liam.GetAsync(path)).GetProperty("pins").EnumerateArray()
            .Select(pin => pin.GetProperty("message").GetProperty("seq").GetInt64()));

        // 撤回了的、群提示、语音、不存在的都不能置顶。
        var voice = await scenario.UploadAsync("liam", group, "voice");
        var voiceSeq = (await liam.PostAsync($"{path}/messages", new { clientMessageId = "v", kind = "voice", attachmentId = voice }))
            .GetProperty("seq").GetInt64();
        foreach (var seq in new long?[] { seqs[1], 1, voiceSeq, 9999, null })
        {
            await mia.FailAsync(HttpMethod.Post, $"{path}/pins", new { seq }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        }

        // 被禁言的店长不能置顶，也不能取消：不然可以借置顶说话。
        await hq.PutAsync($"{path}/members/mia/mute", new { duration = "10m" });
        await mia.FailAsync(HttpMethod.Post, $"{path}/pins", new { seq = seqs[5] }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await mia.FailAsync(HttpMethod.Delete, $"{path}/pins/{seqs[2]}", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        Assert.Equal(
            "message_pinned,message_pinned,message_pinned,message_pinned,message_pinned,message_unpinned",
            await scenario.Database.ScalarAsync<string>(
                "SELECT string_agg(action, ',' ORDER BY id) FROM audit_log WHERE action IN ('message_pinned', 'message_unpinned')"));
    }

    [Fact]
    public async Task 普通群只有总部能置顶_总部看置顶留记录_图片到期跟着取消_临时进群的人看不到之前的()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var path = $"conversations/{group}";
        var (hq, mia) = (scenario.As("hq"), scenario.As("mia"));
        var image = await scenario.UploadAsync("mia", group);
        var imageSeq = (await mia.PostAsync($"{path}/messages", new { clientMessageId = "i", kind = "image", attachmentId = image }))
            .GetProperty("seq").GetInt64();
        var textSeq = (await mia.SayAsync(group, "规矩")).GetProperty("seq").GetInt64();

        // 普通群里店长不能管，也就不能置顶。
        await mia.FailAsync(HttpMethod.Post, $"{path}/pins", new { seq = textSeq }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);

        // 总部不在群里也能置顶。置顶里带着消息内容，所以和翻消息一样留一条查看记录。
        Assert.Equal(0L, await ViewsAsync());
        await hq.PostAsync($"{path}/pins", new { seq = imageSeq });
        var detail = await hq.PostAsync($"{path}/pins", new { seq = textSeq });
        Assert.Equal([textSeq, imageSeq], PinnedSeqs(detail));
        Assert.Equal(1L, await ViewsAsync());

        // 图片文件到期删掉以后，置顶跟着取消；文字的还在。
        await scenario.Database.ExecuteAsync($"UPDATE attachment SET file_deleted_at = now() WHERE id = '{image}'");
        await scenario.App.Services.GetRequiredService<CleanupService>().RunAsync(CancellationToken.None);
        Assert.Equal([textSeq], PinnedSeqs(await mia.GetAsync(path)));

        // 打卡当天临时进群的人看不到进群之前的消息，更早的置顶也不显示。
        await scenario.Database.ExecuteAsync($"UPDATE conversation_member SET visible_after_seq = {textSeq} WHERE user_guid = 'liam'");
        Assert.Empty(PinnedSeqs(await scenario.As("liam").GetAsync(path)));

        Task<long> ViewsAsync() => scenario.Database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE action = 'admin_viewed'");
    }

    private static JsonElement Member(JsonElement detail, string userGuid) =>
        detail.GetProperty("members").EnumerateArray().Single(member => member.GetProperty("userGuid").GetString() == userGuid);

    private static List<long> PinnedSeqs(JsonElement detail) =>
        detail.GetProperty("pins").EnumerateArray().Select(pin => pin.GetProperty("message").GetProperty("seq").GetInt64()).ToList();

    private static async Task<List<string?>> EventsAsync(ChatClient client, string path) =>
        (await client.GetAsync($"{path}/messages")).GetProperty("items").EnumerateArray()
        .Select(item => item.GetProperty("payload").GetProperty("event").GetString()).ToList();
}
