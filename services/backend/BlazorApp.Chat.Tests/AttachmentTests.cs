using System.Net;
using System.Text.Json;
using BlazorApp.Chat.Maintenance;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

public sealed class AttachmentTests
{
    [Fact]
    public async Task 图片和语音_上传后发送_群里的人能拿到地址_群外的人不能()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var presigned = await scenario.As("mia").PostAsync("attachments/presign", ChatScenario.PresignBody(group));
        Assert.Matches(
            $"^https://cos\\.test/chat/{Guid.Parse(group):N}/{Guid.Parse(presigned.GetProperty("attachmentId").GetString()!):N}\\.jpg\\?put$",
            presigned.GetProperty("uploadUrl").GetString());
        Assert.Equal("image/jpeg", presigned.GetProperty("contentType").GetString());

        var image = await scenario.UploadAsync("mia", group);
        // 还没发出去，别人看不到。
        await scenario.As("liam").FailAsync(
            HttpMethod.Get, $"attachments/{image}/url", null, HttpStatusCode.NotFound, ChatErrorCodes.AttachmentNotFound);
        var sent = await SendAsync(scenario, "mia", group, "image", image);
        Assert.Equal((800, 600), (sent.GetProperty("payload").GetProperty("width").GetInt32(), sent.GetProperty("payload").GetProperty("height").GetInt32()));
        Assert.EndsWith(".jpg?get", (await scenario.As("liam").GetAsync($"attachments/{image}/url")).GetProperty("url").GetString());
        await scenario.As("zoe").FailAsync(
            HttpMethod.Get, $"attachments/{image}/url", null, HttpStatusCode.NotFound, ChatErrorCodes.ConversationNotFound);

        var voice = await SendAsync(scenario, "mia", group, "voice", await scenario.UploadAsync("mia", group, "voice"));
        Assert.Equal(8200, voice.GetProperty("payload").GetProperty("durationMs").GetInt32());

        var media = await scenario.As("liam").GetAsync($"conversations/{group}/messages?kinds=image&kinds=product");
        Assert.Equal("image", Assert.Single(media.GetProperty("items").EnumerateArray()).GetProperty("kind").GetString());
    }

    [Fact]
    public async Task 文件_带文件名和大小_引用和搜索认文件名_能置顶_撤回删文件()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var (hq, mia, liam) = (scenario.As("hq"), scenario.As("mia"), scenario.As("liam"));
        var path = $"conversations/{group}";
        var file = await scenario.UploadAsync("mia", group, "file");
        // 对象路径里不带文件名。
        Assert.EndsWith(".bin", Assert.Single(scenario.App.ObjectStore.Files).Key);

        var sent = await SendAsync(scenario, "mia", group, "file", file);
        var payload = sent.GetProperty("payload");
        Assert.Equal(("圣诞排班表.xlsx", 1000L), (payload.GetProperty("name").GetString(), payload.GetProperty("sizeBytes").GetInt64()));
        Assert.EndsWith(".bin?get", (await liam.GetAsync($"attachments/{file}/url")).GetProperty("url").GetString());

        // 图片的内容形状没变，不多出文件的两项。
        var image = await SendAsync(scenario, "mia", group, "image", await scenario.UploadAsync("mia", group));
        Assert.False(image.GetProperty("payload").TryGetProperty("name", out _));
        Assert.False(image.GetProperty("payload").TryGetProperty("sizeBytes", out _));

        var seq = sent.GetProperty("seq").GetInt64();
        var reply = await liam.SayAsync(group, "收到", replyToSeq: seq);
        Assert.Equal("圣诞排班表.xlsx", reply.GetProperty("replyTo").GetProperty("text").GetString());
        var found = await liam.GetAsync($"{path}/messages?keyword={Uri.EscapeDataString("排班")}");
        Assert.Equal(seq, Assert.Single(found.GetProperty("items").EnumerateArray()).GetProperty("seq").GetInt64());

        var pins = (await hq.PostAsync($"{path}/pins", new { seq })).GetProperty("pins");
        Assert.Equal(seq, Assert.Single(pins.EnumerateArray()).GetProperty("message").GetProperty("seq").GetInt64());

        await mia.PostAsync($"messages/{sent.GetProperty("id").GetString()}/recall");
        Assert.DoesNotContain(scenario.App.ObjectStore.Files.Keys, key => key.EndsWith(".bin"));
        await liam.FailAsync(HttpMethod.Get, $"attachments/{file}/url", null, HttpStatusCode.Gone, ChatErrorCodes.AttachmentGone);
    }

    [Fact]
    public async Task 能发多大的文件_没配置对象存储时是零()
    {
        await using var scenario = await ChatScenario.StartAsync();
        Assert.Equal(20 * 1024 * 1024, (await scenario.As("mia").GetAsync("me")).GetProperty("maxFileBytes").GetInt64());
        scenario.App.ObjectStore.IsConfigured = false;
        Assert.Equal(0, (await scenario.As("mia").GetAsync("me")).GetProperty("maxFileBytes").GetInt64());
    }

    [Fact]
    public async Task 同一条重试只发一次_同一个附件不能发两条_别人的附件不能用()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var other = await scenario.CreateGroupAsync("mia");
        var image = await scenario.UploadAsync("mia", group);
        var path = $"conversations/{group}/messages";
        var request = new { clientMessageId = "m1", kind = "image", attachmentId = image };

        await scenario.As("liam").FailAsync(HttpMethod.Post, path, request, HttpStatusCode.NotFound, ChatErrorCodes.AttachmentNotFound);
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, $"conversations/{other}/messages", request, HttpStatusCode.NotFound, ChatErrorCodes.AttachmentNotFound);
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, path, new { clientMessageId = "m0", kind = "voice", attachmentId = image },
            HttpStatusCode.NotFound, ChatErrorCodes.AttachmentNotFound);

        var first = await scenario.As("mia").PostAsync(path, request);
        var again = await scenario.As("mia").PostAsync(path, request);
        Assert.Equal(first.GetProperty("id").GetString(), again.GetProperty("id").GetString());
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, path, new { clientMessageId = "m2", kind = "image", attachmentId = image },
            HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        Assert.Equal(2L, await scenario.Database.ScalarAsync<long>($"SELECT last_seq FROM conversation WHERE id = '{group}'"));
    }

    [Fact]
    public async Task 没传完_放太久_存储出错_没配置_都发不出去_文字照常()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        var mia = scenario.As("mia");
        var path = $"conversations/{group}/messages";
        var store = scenario.App.ObjectStore;
        var image = await scenario.UploadAsync("mia", group);
        var request = new { clientMessageId = "m1", kind = "image", attachmentId = image };
        var key = Assert.Single(store.Files).Key;

        store.Files[key] = 999;
        await mia.FailAsync(HttpMethod.Post, path, request, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        store.Files.Clear();
        await mia.FailAsync(HttpMethod.Post, path, request, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
        store.Files[key] = 1000;
        store.IsDown = true;
        await mia.FailAsync(HttpMethod.Post, path, request, HttpStatusCode.ServiceUnavailable, ChatErrorCodes.StorageUnavailable);
        store.IsDown = false;
        await scenario.Database.ExecuteAsync("UPDATE attachment SET created_at = created_at - interval '3 hours'");
        await mia.FailAsync(HttpMethod.Post, path, request, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);

        store.IsConfigured = false;
        await mia.FailAsync(
            HttpMethod.Post, "attachments/presign", ChatScenario.PresignBody(group), HttpStatusCode.ServiceUnavailable, ChatErrorCodes.StorageUnavailable);
        await mia.SayAsync(group, "文字照常");
    }

    [Theory]
    [InlineData("""{"kind":"image","contentType":"image/png","sizeBytes":1,"width":1,"height":1}""")]
    [InlineData("""{"kind":"image","contentType":"image/jpeg","sizeBytes":5242881,"width":1,"height":1}""")]
    [InlineData("""{"kind":"image","contentType":"image/jpeg","sizeBytes":1}""")]
    [InlineData("""{"kind":"voice","contentType":"audio/mp4","sizeBytes":1,"durationMs":999}""")]
    [InlineData("""{"kind":"voice","contentType":"audio/mp4","sizeBytes":1,"durationMs":61001}""")]
    [InlineData("""{"kind":"voice","contentType":"audio/mp4","sizeBytes":0,"durationMs":5000}""")]
    [InlineData("""{"kind":"file","contentType":"application/pdf","sizeBytes":1,"name":"a.pdf"}""")]
    [InlineData("""{"kind":"file","contentType":"application/octet-stream","sizeBytes":0,"name":"a.pdf"}""")]
    [InlineData("""{"kind":"file","contentType":"application/octet-stream","sizeBytes":20971521,"name":"a.pdf"}""")]
    [InlineData("""{"kind":"file","contentType":"application/octet-stream","sizeBytes":1}""")]
    [InlineData("""{"kind":"file","contentType":"application/octet-stream","sizeBytes":1,"name":"  "}""")]
    [InlineData("""{"kind":"video","contentType":"video/mp4","sizeBytes":1}""")]
    public async Task 文件类型_大小_时长不对_不给上传地址(string body)
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.As("mia").FailAsync(
            HttpMethod.Post, "attachments/presign", body, HttpStatusCode.BadRequest, ChatErrorCodes.InvalidRequest);
    }

    [Fact]
    public async Task 禁言时不给店员上传地址()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");
        await scenario.As("mia").PatchAsync($"conversations/{group}", new { mutedAll = true });
        await scenario.As("liam").FailAsync(
            HttpMethod.Post, "attachments/presign", ChatScenario.PresignBody(group), HttpStatusCode.Forbidden, ChatErrorCodes.SendNotAllowed);
        await scenario.UploadAsync("mia", group);
    }

    [Fact]
    public async Task 撤回马上删文件_存储出错也撤回成功_清理任务接着删()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var store = scenario.App.ObjectStore;
        var ids = new List<(string Attachment, string Message)>();
        for (var i = 0; i < 2; i++)
        {
            var attachment = await scenario.UploadAsync("mia", group);
            ids.Add((attachment, (await SendAsync(scenario, "mia", group, "image", attachment)).GetProperty("id").GetString()!));
        }

        var recalled = await scenario.As("mia").PostAsync($"messages/{ids[0].Message}/recall");
        Assert.Equal(JsonValueKind.Null, recalled.GetProperty("payload").ValueKind);
        Assert.Single(store.Files);

        store.IsDown = true;
        await scenario.As("mia").PostAsync($"messages/{ids[1].Message}/recall");
        Assert.Single(store.Files);
        // 文件还在，但已经不给地址了。
        await scenario.As("liam").FailAsync(
            HttpMethod.Get, $"attachments/{ids[1].Attachment}/url", null, HttpStatusCode.Gone, ChatErrorCodes.AttachmentGone);

        var cleanup = scenario.App.Services.GetRequiredService<CleanupService>();
        await cleanup.RunAsync(CancellationToken.None);
        Assert.Single(store.Files);
        store.IsDown = false;
        await cleanup.RunAsync(CancellationToken.None);
        Assert.Empty(store.Files);
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM attachment WHERE file_deleted_at IS NULL"));
    }

    [Fact]
    public async Task 清理_文件90天_文字12个月_没发出去的1天_没到期的不动()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        var mia = scenario.As("mia");
        var ages = new[] { ("old", "91 days"), ("kept", "89 days"), ("year", "13 months") };
        foreach (var (name, age) in ages)
        {
            var attachment = await scenario.UploadAsync("mia", group);
            await SendAsync(scenario, "mia", group, "image", attachment);
            await scenario.Database.ExecuteAsync(
                $"UPDATE attachment SET created_at = now() - interval '{age}', content_type = '{name}' WHERE id = '{attachment}'");
        }

        var unsentOld = await scenario.UploadAsync("mia", group);
        await scenario.Database.ExecuteAsync(
            $"UPDATE attachment SET created_at = now() - interval '25 hours', content_type = 'unsent-old' WHERE id = '{unsentOld}'");
        var unsentNew = await scenario.UploadAsync("mia", group);
        await scenario.Database.ExecuteAsync($"UPDATE attachment SET content_type = 'unsent-new' WHERE id = '{unsentNew}'");
        // 第 2 条过了 12 个月，后面引用它的第 5 条还在。
        await scenario.Database.ExecuteAsync("UPDATE message SET created_at = now() - interval '13 months' WHERE seq <= 2");
        await mia.SayAsync(group, "@Liam 还在", new[] { "liam" }, replyToSeq: 2);

        await scenario.App.Services.GetRequiredService<CleanupService>().RunAsync(CancellationToken.None);

        Assert.Equal("kept,unsent-new", await scenario.Database.ScalarAsync<string>(
            "SELECT string_agg(content_type, ',' ORDER BY content_type) FROM attachment WHERE file_deleted_at IS NULL"));
        Assert.Equal(2, scenario.App.ObjectStore.Files.Count);
        // 满 12 个月的附件记录跟着删，91 天的只删文件、记录留着。
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM attachment WHERE content_type = 'year'"));
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM attachment WHERE content_type = 'old'"));
        var items = (await mia.GetAsync($"conversations/{group}/messages")).GetProperty("items").EnumerateArray().ToList();
        Assert.Equal([3L, 4L, 5L], items.Select(item => item.GetProperty("seq").GetInt64()));
        Assert.Equal(JsonValueKind.Null, items[2].GetProperty("replyTo").ValueKind);
    }

    [Fact]
    public async Task 对象存储坏了_过期文字照样清_附件记录要留着_不然文件再也没人删()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        await SendAsync(scenario, "mia", group, "image", await scenario.UploadAsync("mia", group));
        await scenario.Database.ExecuteAsync("UPDATE attachment SET created_at = now() - interval '13 months'");
        await scenario.Database.ExecuteAsync("UPDATE message SET created_at = now() - interval '13 months'");
        var store = scenario.App.ObjectStore;
        var cleanup = scenario.App.Services.GetRequiredService<CleanupService>();

        store.IsDown = true;
        await cleanup.RunAsync(CancellationToken.None);
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM message"));
        Assert.Equal(1L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM attachment WHERE file_deleted_at IS NULL"));

        store.IsDown = false;
        await cleanup.RunAsync(CancellationToken.None);
        Assert.Empty(store.Files);
        Assert.Equal(0L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM attachment"));
    }

    private static Task<JsonElement> SendAsync(ChatScenario scenario, string user, string group, string kind, string attachmentId) =>
        scenario.As(user).PostAsync(
            $"conversations/{group}/messages", new { clientMessageId = Guid.NewGuid().ToString(), kind, attachmentId });
}
