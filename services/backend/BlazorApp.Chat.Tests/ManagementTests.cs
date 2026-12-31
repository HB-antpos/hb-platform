using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Tests.Infrastructure;

namespace BlazorApp.Chat.Tests;

public sealed class ManagementTests
{
    [Fact]
    public async Task 店长管本店门店群_改公告和禁言_改名只有总部()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "noah", "liam");
        var path = $"conversations/{group}";

        var detail = await scenario.As("mia").PatchAsync(path, new { notice = " 延长营业 ", mutedAll = true });
        Assert.Equal("延长营业", detail.GetProperty("notice").GetString());
        Assert.True(detail.GetProperty("conversation").GetProperty("mutedAll").GetBoolean());
        Assert.False((await scenario.As("liam").GetAsync(path)).GetProperty("permissions").GetProperty("canSend").GetBoolean());

        // 别家店的店长在群里也管不了；店员更不行。
        foreach (var user in new[] { "noah", "liam" })
        {
            await scenario.As(user).FailAsync(
                HttpMethod.Patch, path, new { mutedAll = false }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        }

        await scenario.As("mia").FailAsync(HttpMethod.Patch, path, new { name = "新名" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("hq").PatchAsync(path, new { name = "Kotara", mutedAll = false, notice = "" });
        // 没有变化的不再写系统消息。
        await scenario.As("hq").PatchAsync(path, new { name = "Kotara", mutedAll = false, notice = "" });

        var items = (await scenario.As("liam").GetAsync($"{path}/messages")).GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(
            ["created", "muted_all_on", "notice_updated", "renamed", "muted_all_off", "notice_cleared"],
            items.Select(item => item.GetProperty("payload").GetProperty("event").GetString()));
        Assert.Equal("Kotara", items[3].GetProperty("payload").GetProperty("name").GetString());
        var current = await scenario.As("liam").GetAsync(path);
        Assert.Equal(JsonValueKind.Null, current.GetProperty("notice").ValueKind);
        Assert.Equal(
            "conversation_created,muted_all_changed,notice_updated,conversation_renamed,muted_all_changed,notice_updated",
            await scenario.Database.ScalarAsync<string>("SELECT string_agg(action, ',' ORDER BY id) FROM audit_log"));
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE detail::text LIKE '%延长营业%'"));
    }

    [Fact]
    public async Task 普通群和公告群只有总部能管_公告群不能改名和禁言()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        var announcement = await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'announcement'");
        foreach (var id in new[] { group, announcement.ToString() })
        {
            await scenario.As("mia").FailAsync(
                HttpMethod.Patch, $"conversations/{id}", new { notice = "x" }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
            await scenario.As("hq").PatchAsync($"conversations/{id}", new { notice = "x" });
        }

        await scenario.As("hq").FailAsync(
            HttpMethod.Patch, $"conversations/{announcement}", new { mutedAll = true }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
    }

    [Fact]
    public async Task 换群图标_店长能换本店的_不发系统消息_恢复默认()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "noah", "liam");
        var path = $"conversations/{group}";
        var created = await scenario.As("mia").GetAsync(path);
        Assert.Equal(JsonValueKind.Null, created.GetProperty("conversation").GetProperty("icon").ValueKind);
        Assert.True(created.GetProperty("permissions").GetProperty("canSetIcon").GetBoolean());

        await using var listener = await ChatListener.ConnectAsync(scenario, "liam");
        var detail = await scenario.As("mia").PatchAsync(path, new { icon = new { text = " 仓库 ", color = "teal" } });
        AssertIcon(detail.GetProperty("conversation"), "仓库", null, "teal");
        await listener.NextAsync("conversationChanged");
        // 列表里也带着；换成图案时文字清空。
        AssertIcon((await scenario.As("liam").GetAsync("conversations")).EnumerateArray().Single(item => item.GetProperty("id").GetString() == group), "仓库", null, "teal");
        detail = await scenario.As("hq").PatchAsync(path, new { icon = new { symbol = "truck-outline", color = "orange" } });
        AssertIcon(detail.GetProperty("conversation"), null, "truck-outline", "orange");

        // 改别的不动图标；和现在一样的不再记一笔。
        await scenario.As("mia").PatchAsync(path, new { mutedAll = false });
        detail = await scenario.As("mia").PatchAsync(path, new { icon = new { symbol = "truck-outline", color = "orange" } });
        AssertIcon(detail.GetProperty("conversation"), null, "truck-outline", "orange");

        // 别家店的店长、店员看不到入口，直接调也不行。
        foreach (var user in new[] { "noah", "liam" })
        {
            Assert.False((await scenario.As(user).GetAsync(path)).GetProperty("permissions").GetProperty("canSetIcon").GetBoolean());
            await scenario.As(user).FailAsync(
                HttpMethod.Patch, path, new { icon = new { text = "K", color = "teal" } }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        }

        detail = await scenario.As("mia").PatchAsync(path, new { icon = new { } });
        Assert.Equal(JsonValueKind.Null, detail.GetProperty("conversation").GetProperty("icon").ValueKind);
        Assert.Equal(1L, detail.GetProperty("conversation").GetProperty("lastSeq").GetInt64());
        Assert.Equal(3L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE action = 'icon_changed'"));
    }

    [Fact]
    public async Task 换群图标_普通群只有总部能换_公告和私聊不能换_不认识的不收()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var path = $"conversations/{await scenario.CreateGroupAsync("mia")}";
        var announcement = $"conversations/{await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'announcement'")}";
        var icon = new { text = "K", color = "teal" };
        await scenario.As("mia").FailAsync(HttpMethod.Patch, path, new { icon }, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("hq").FailAsync(HttpMethod.Patch, announcement, new { icon }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        Assert.False((await scenario.As("hq").GetAsync(announcement)).GetProperty("permissions").GetProperty("canSetIcon").GetBoolean());

        foreach (var bad in new object[]
        {
            new { text = "KTA", color = "teal" },
            new { text = "K-", color = "teal" },
            new { text = "🎄", color = "teal" },
            new { text = "K" },
            new { color = "teal" },
            new { text = "K", color = "pink" },
            new { symbol = "rocket", color = "teal" },
            new { text = "K", symbol = "warehouse", color = "teal" },
        })
        {
            await scenario.As("hq").FailAsync(HttpMethod.Patch, path, new { icon = bad }, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        }

        // 生僻字占两个 char，按一个字算。
        var detail = await scenario.As("hq").PatchAsync(path, new { icon = new { text = "𠮷野", color = "teal" } });
        AssertIcon(detail.GetProperty("conversation"), "𠮷野", null, "teal");
    }

    private static void AssertIcon(JsonElement conversation, string? text, string? symbol, string color)
    {
        var icon = conversation.GetProperty("icon");
        Assert.Equal(text, icon.GetProperty("text").GetString());
        Assert.Equal(symbol, icon.GetProperty("symbol").GetString());
        Assert.Equal(color, icon.GetProperty("color").GetString());
    }

    [Fact]
    public async Task 总部看自己不在的群_能看消息和图片并留记录_十分钟只记一条_不能发()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        var image = await scenario.UploadAsync("mia", group);
        await scenario.As("mia").PostAsync(
            $"conversations/{group}/messages", new { clientMessageId = "i", kind = "image", attachmentId = image });
        var hq = scenario.As("hq");

        await scenario.As("mia").FailAsync(HttpMethod.Get, "conversations?all=true", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        Assert.DoesNotContain(group, (await hq.GetAsync("conversations")).ToString());
        var listed = (await hq.GetAsync("conversations?all=true")).EnumerateArray().Single(item => item.GetProperty("id").GetString() == group);
        Assert.False(listed.GetProperty("isMember").GetBoolean());
        Assert.Equal(0, listed.GetProperty("unreadCount").GetInt64());
        Assert.Equal(JsonValueKind.Null, listed.GetProperty("lastMessage").ValueKind);
        Assert.Equal(0L, await ViewsAsync());

        Assert.Equal(2, (await hq.GetAsync($"conversations/{group}/messages")).GetProperty("items").GetArrayLength());
        // 看消息这一步自己就要留下记录，不能靠后面看图片那一步补上。
        Assert.Equal(1L, await ViewsAsync());
        await hq.GetAsync($"conversations/{group}/messages?beforeSeq=2");
        await hq.GetAsync($"attachments/{image}/url");
        Assert.Equal(1L, await ViewsAsync());
        await hq.FailAsync(
            HttpMethod.Post, $"conversations/{group}/messages", new { clientMessageId = "a", kind = "text", body = "x" },
            HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);

        // 进了群就是普通成员，不再记。
        await hq.PostAsync($"conversations/{group}/members", new { userGuids = new[] { "hq" } });
        await scenario.Database.ExecuteAsync("ALTER TABLE audit_log DISABLE TRIGGER tr_audit_log_append_only");
        await scenario.Database.ExecuteAsync("UPDATE audit_log SET occurred_at = occurred_at - interval '11 minutes'");
        await hq.GetAsync($"conversations/{group}/messages");
        Assert.Equal(1L, await ViewsAsync());

        Task<long> ViewsAsync() => scenario.Database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE action = 'admin_viewed'");
    }
}
