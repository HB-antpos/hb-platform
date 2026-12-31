using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.MainApi;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>
/// 一个跑起来的群聊服务，已经有两家店和六个人。令牌写成「账号.x.y」，假的主后台据此认人。
/// 1001 = Kotara，1002 = Glendale。hq 是总部；mia 是 1001 店长；noah 是 1002 店长；liam、ava 是 1001 店员；zoe 是 1002 店员。
/// 角色等级照主后台的默认值：总部 100，店长 70，店员 30。除了 zoe 都有通话权限。
/// </summary>
internal sealed class ChatScenario : IAsyncDisposable
{
    private const string Use = "Chat.Use";
    private const string Call = "Chat.Call";
    private static readonly string[] ManagerPermissions = [Use, Call, "Chat.ManageMembers", "Chat.ManageStoreGroup"];

    private ChatScenario(ChatTestDatabase database, (string Key, string Value)[] settings)
    {
        Database = database;
        App = new ChatApp(database.ConnectionString, settings);
        App.MainApi.OnVerify = token =>
            Task.FromResult(new MainApiTokenResult(true, token.Split('.')[0], DateTimeOffset.UtcNow.AddMinutes(15), null));
    }

    public static MainApiDirectory DefaultDirectory { get; } = new(
        [new MainApiStore("1001", "Kotara"), new MainApiStore("1002", "Glendale")],
        [
            User("hq", "HQ", [], [.. ManagerPermissions, "Chat.Admin"], 100),
            User("mia", "Mia", ["1001"], ManagerPermissions, 70),
            User("noah", "Noah", ["1002"], ManagerPermissions, 70),
            User("liam", "Liam", ["1001"], [Use, Call], 30),
            User("ava", "Ava", ["1001"], [Use, Call], 30),
            User("zoe", "Zoe", ["1002"], [Use], 30),
        ]);

    /// <summary>
    /// 默认的六个人，加上第三家店 1003 = Bondi 和三个人：max 管理 1001、1002 两家店，1003 只能查看；
    /// uma 只在 1003；eve 是 1002、1003 两家店的店员。
    /// </summary>
    public static MainApiDirectory MultiStoreDirectory { get; } = new(
        [.. DefaultDirectory.Stores, new MainApiStore("1003", "Bondi")],
        [
            .. DefaultDirectory.Users,
            new MainApiUser("max", "Max", [new("1001", true), new("1002", true), new("1003", false)], ManagerPermissions, 70),
            new MainApiUser("uma", "Uma", [new("1003", false)], [Use, Call], 30),
            new MainApiUser("eve", "Eve", [new("1002", false), new("1003", false)], [Use, Call], 30),
        ]);

    public ChatTestDatabase Database { get; }

    public ChatApp App { get; }

    public static MainApiUser User(string userGuid, string name, string[] stores, string[] permissions, int level = 0) =>
        new(userGuid, name, stores.Select(store => new MainApiUserStore(store, true)).ToList(), permissions, level);

    /// <param name="settings">这次要多加的配置。</param>
    public static async Task<ChatScenario> StartAsync(params (string Key, string Value)[] settings)
    {
        var scenario = new ChatScenario(await ChatTestDatabase.CreateAsync(), settings);
        await scenario.SyncAsync(DefaultDirectory);
        return scenario;
    }

    public Task SyncAsync(MainApiDirectory directory) =>
        new DirectoryStore(Database.DataSource).ReplaceAllAsync(directory, DateTimeOffset.UtcNow, CancellationToken.None);

    public ChatClient As(string userGuid)
    {
        var http = App.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", $"{userGuid}.x.y");
        return new ChatClient(http);
    }

    /// <summary>总部建一个 Kotara 门店群，返回编号。</summary>
    public Task<string> CreateStoreGroupAsync(params string[] members) => CreateStoreGroupOfAsync("1001", "Kotara 门店群", members);

    public async Task<string> CreateStoreGroupOfAsync(string storeCode, string name, params string[] members) =>
        (await As("hq").PostAsync("conversations", new { kind = "store", storeCode, name, memberGuids = members }))
        .GetProperty("conversation").GetProperty("id").GetString()!;

    /// <summary>开启对讲，返回这台手机的原生层（带对讲令牌）。</summary>
    public async Task<IntercomDevice> OpenIntercomAsync(string userGuid, string deviceId = "phone", string platform = "ios")
    {
        var opened = await As(userGuid).PostAsync("intercom/open", new { deviceId, platform });
        return new IntercomDevice(App.CreateClient(), opened.GetProperty("sessionToken").GetString()!, opened.GetProperty("state"));
    }

    /// <summary>登记一台能响的手机，像新版 App 登录后那样。</summary>
    public async Task RegisterPhoneAsync(params string[] userGuids)
    {
        foreach (var userGuid in userGuids)
        {
            await As(userGuid).PutAsync("calls/device", new
            {
                deviceId = $"{userGuid}-phone", platform = "android", pushKind = "fcm", pushToken = $"fcm-token-0123456789-{userGuid}",
            });
        }
    }

    /// <summary>锁屏时的原生层：带着通话令牌（或等来电令牌）调 <c>calls/rt</c> 下的接口。</summary>
    public ChatClient OnCall(string token, string scheme = "Call")
    {
        var http = App.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(scheme, token);
        return new ChatClient(http);
    }

    public async Task<string> CreateGroupAsync(params string[] members) =>
        (await As("hq").PostAsync("conversations", new { kind = "group", name = "圣诞陈列小组", memberGuids = members }))
        .GetProperty("conversation").GetProperty("id").GetString()!;

    /// <summary>要上传地址，再假装 App 已经把文件传了上去。返回附件编号。</summary>
    public async Task<string> UploadAsync(string userGuid, string conversationId, string kind = "image")
    {
        var id = (await As(userGuid).PostAsync("attachments/presign", PresignBody(conversationId, kind))).GetProperty("attachmentId").GetString()!;
        App.ObjectStore.Files[await Database.ScalarAsync<string>($"SELECT object_key FROM attachment WHERE id = '{id}'")] = 1000;
        return id;
    }

    public static object PresignBody(string conversationId, string kind = "image") => kind switch
    {
        "image" => new { conversationId, kind, contentType = "image/jpeg", sizeBytes = 1000, width = 800, height = 600 },
        "file" => new { conversationId, kind, contentType = "application/octet-stream", sizeBytes = 1000, name = " 圣诞排班表.xlsx " },
        _ => new { conversationId, kind, contentType = "audio/mp4", sizeBytes = 1000, durationMs = 8200 },
    };

    public async ValueTask DisposeAsync()
    {
        await App.DisposeAsync();
        await Database.DisposeAsync();
    }
}

/// <summary>以某个人的身份调接口。成功的返回 data；失败的用 <see cref="FailAsync"/> 核对状态码和错误码。</summary>
internal sealed class ChatClient(HttpClient http)
{
    public Task<JsonElement> GetAsync(string path) => SendAsync(HttpMethod.Get, path, null);

    public Task<JsonElement> PostAsync(string path, object? body = null) => SendAsync(HttpMethod.Post, path, body);

    public Task<JsonElement> PatchAsync(string path, object body) => SendAsync(HttpMethod.Patch, path, body);

    public Task<JsonElement> PutAsync(string path, object body) => SendAsync(HttpMethod.Put, path, body);

    public Task<JsonElement> DeleteAsync(string path) => SendAsync(HttpMethod.Delete, path, null);

    public Task<JsonElement> SayAsync(string conversationId, string body, object? mentions = null, long? replyToSeq = null) =>
        PostAsync($"conversations/{conversationId}/messages", new
        {
            clientMessageId = Guid.NewGuid().ToString(), kind = "text", body, mentions, replyToSeq,
        });

    public async Task FailAsync(HttpMethod method, string path, object? body, HttpStatusCode status, string errorCode)
    {
        var (actual, json) = await SendRawAsync(method, path, body);
        Assert.True(actual == status, $"{method} {path} 期望 {status}，实际 {actual}：{json}");
        Assert.Equal(errorCode, json.GetProperty("errorCode").GetString());
        Assert.NotEmpty(json.GetProperty("message").GetString()!);
    }

    private async Task<JsonElement> SendAsync(HttpMethod method, string path, object? body)
    {
        var (status, json) = await SendRawAsync(method, path, body);
        Assert.True(status == HttpStatusCode.OK, $"{method} {path} 返回 {status}：{json}");
        return json.GetProperty("data");
    }

    private async Task<(HttpStatusCode Status, JsonElement Json)> SendRawAsync(HttpMethod method, string path, object? body)
    {
        using var request = new HttpRequestMessage(method, $"/chat-api/v1/{path}");
        if (body != null)
        {
            request.Content = body is string raw
                ? new StringContent(raw, System.Text.Encoding.UTF8, "application/json")
                : JsonContent.Create(body);
        }

        using var response = await http.SendAsync(request);
        return (response.StatusCode, await response.Content.ReadFromJsonAsync<JsonElement>());
    }
}

/// <summary>手机的原生层：带着对讲令牌调 <c>intercom/rt</c> 下的接口。</summary>
internal sealed class IntercomDevice(HttpClient http, string sessionToken, JsonElement openedState)
{
    public string SessionToken => sessionToken;

    /// <summary>开启时返回的状态。</summary>
    public JsonElement OpenedState => openedState;

    public async Task<JsonElement> SendAsync(HttpMethod method, string path, object? body = null)
    {
        var (status, json) = await SendRawAsync(method, path, body);
        Assert.True(status == HttpStatusCode.OK, $"{method} {path} 返回 {status}：{json}");
        return json.GetProperty("data");
    }

    public async Task FailAsync(HttpMethod method, string path, object? body, HttpStatusCode status, string errorCode)
    {
        var (actual, json) = await SendRawAsync(method, path, body);
        Assert.True(actual == status, $"{method} {path} 期望 {status}，实际 {actual}：{json}");
        Assert.Equal(errorCode, json.GetProperty("errorCode").GetString());
    }

    /// <summary>按住说话。返回这次说话的编号。</summary>
    public async Task<string> StartTalkAsync() =>
        (await SendAsync(HttpMethod.Post, "talk/start")).GetProperty("talkId").GetString()!;

    /// <summary>传一小段声音，返回服务端等着收的下一段序号。</summary>
    public async Task<int> AudioAsync(string talkId, int seq, params byte[] chunk) =>
        (await SendAsync(HttpMethod.Post, $"talk/{talkId}/audio?seq={seq}", chunk)).GetProperty("nextSeq").GetInt32();

    /// <summary>从第 <paramref name="from"/> 段听到说完。</summary>
    public async Task<byte[]> ListenAsync(string talkId, int from = 0)
    {
        using var request = Create(HttpMethod.Get, $"talk/{talkId}/audio?from={from}", null);
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return await response.Content.ReadAsByteArrayAsync().WaitAsync(TimeSpan.FromSeconds(10));
    }

    /// <summary>分次取：返回这次拿到的声音、下一段的序号、是否说完。</summary>
    public async Task<(byte[] Audio, int NextSeq, bool Ended)> PollAsync(string talkId, int from)
    {
        using var request = Create(HttpMethod.Get, $"talk/{talkId}/audio?from={from}&poll=true", null);
        using var response = await http.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (
            await response.Content.ReadAsByteArrayAsync(),
            int.Parse(response.Headers.GetValues("X-Intercom-Next-Seq").Single()),
            bool.Parse(response.Headers.GetValues("X-Intercom-Ended").Single()));
    }

    private async Task<(HttpStatusCode Status, JsonElement Json)> SendRawAsync(HttpMethod method, string path, object? body)
    {
        using var request = Create(method, path, body);
        using var response = await http.SendAsync(request);
        return (response.StatusCode, await response.Content.ReadFromJsonAsync<JsonElement>());
    }

    private HttpRequestMessage Create(HttpMethod method, string path, object? body)
    {
        var request = new HttpRequestMessage(method, $"/chat-api/v1/intercom/rt/{path}");
        request.Headers.Authorization = new AuthenticationHeaderValue("Intercom", sessionToken);
        request.Content = body switch
        {
            null => null,
            byte[] bytes => new ByteArrayContent(bytes),
            _ => JsonContent.Create(body),
        };
        return request;
    }
}
