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
/// </summary>
internal sealed class ChatScenario : IAsyncDisposable
{
    private const string Use = "Chat.Use";
    private static readonly string[] ManagerPermissions = [Use, "Chat.ManageMembers", "Chat.ManageStoreGroup"];

    private ChatScenario(ChatTestDatabase database)
    {
        Database = database;
        App = new ChatApp(database.ConnectionString);
        App.MainApi.OnVerify = token =>
            Task.FromResult(new MainApiTokenResult(true, token.Split('.')[0], DateTimeOffset.UtcNow.AddMinutes(15), null));
    }

    public static MainApiDirectory DefaultDirectory { get; } = new(
        [new MainApiStore("1001", "Kotara"), new MainApiStore("1002", "Glendale")],
        [
            User("hq", "HQ", [], [.. ManagerPermissions, "Chat.Admin"]),
            User("mia", "Mia", ["1001"], ManagerPermissions),
            User("noah", "Noah", ["1002"], ManagerPermissions),
            User("liam", "Liam", ["1001"], [Use]),
            User("ava", "Ava", ["1001"], [Use]),
            User("zoe", "Zoe", ["1002"], [Use]),
        ]);

    public ChatTestDatabase Database { get; }

    public ChatApp App { get; }

    public static MainApiUser User(string userGuid, string name, string[] stores, string[] permissions) =>
        new(userGuid, name, stores.Select(store => new MainApiUserStore(store, true)).ToList(), permissions);

    public static async Task<ChatScenario> StartAsync()
    {
        var scenario = new ChatScenario(await ChatTestDatabase.CreateAsync());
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
    public async Task<string> CreateStoreGroupAsync(params string[] members) =>
        (await As("hq").PostAsync("conversations", new { kind = "store", storeCode = "1001", name = "Kotara 门店群", memberGuids = members }))
        .GetProperty("conversation").GetProperty("id").GetString()!;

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

    public static object PresignBody(string conversationId, string kind = "image") => kind == "image"
        ? new { conversationId, kind, contentType = "image/jpeg", sizeBytes = 1000, width = 800, height = 600 }
        : new { conversationId, kind, contentType = "audio/mp4", sizeBytes = 1000, durationMs = 8200 };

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
