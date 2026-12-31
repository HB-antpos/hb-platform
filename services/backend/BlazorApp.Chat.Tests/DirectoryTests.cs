using System.Diagnostics;
using System.Net;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.Logging.Abstractions;

namespace BlazorApp.Chat.Tests;

public sealed class DirectoryTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 14, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task 整份同步_更新权限和分店_停用的人移出所有群_调店的人留在群里()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam", "ava");

        await scenario.SyncAsync(new MainApiDirectory(
            [new MainApiStore("1001", "Kotara 新店名")],
            [
                .. ChatScenario.DefaultDirectory.Users.Where(user => user.UserGuid is not ("ava" or "liam")),
                ChatScenario.User("liam", "Liam B", ["1002"], ["Chat.Use"]),
            ]));

        var detail = await scenario.As("mia").GetAsync($"conversations/{group}");
        Assert.Equal("Kotara 新店名", detail.GetProperty("conversation").GetProperty("storeName").GetString());
        var members = detail.GetProperty("members").EnumerateArray().ToList();
        Assert.Equal(["Liam B", "Mia"], members.Select(member => member.GetProperty("displayName").GetString()));
        Assert.True(members[0].GetProperty("notInStore").GetBoolean());
        // 调走的人已经不属于本店，本店店长也要移得掉。
        Assert.True(members[0].GetProperty("canRemove").GetBoolean());
        Assert.False(members[1].GetProperty("notInStore").GetBoolean());
        Assert.True(members[1].GetProperty("isManager").GetBoolean());

        await scenario.As("ava").FailAsync(HttpMethod.Get, "me", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
    }

    [Fact]
    public async Task 名单是空的_或者要停用一大半人_不采用()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var many = new MainApiDirectory(
            ChatScenario.DefaultDirectory.Stores,
            [
                .. ChatScenario.DefaultDirectory.Users,
                .. Enumerable.Range(1, 14).Select(i => ChatScenario.User($"staff{i}", $"Staff {i}", ["1002"], ["Chat.Use"])),
            ]);
        await scenario.SyncAsync(many);

        await Assert.ThrowsAsync<InvalidOperationException>(() => scenario.SyncAsync(new MainApiDirectory([], [])));
        await Assert.ThrowsAsync<InvalidOperationException>(() => scenario.SyncAsync(ChatScenario.DefaultDirectory));

        Assert.Equal(20L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM chat_user WHERE is_enabled"));
        Assert.Equal(2L, await scenario.Database.ScalarAsync<long>("SELECT count(*) FROM chat_store"));
    }

    [Fact]
    public async Task 公告群自动包含能用群聊的人_收回权限就退出_恢复后从最新一条算已读()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var liam = scenario.As("liam");
        var announcement = Assert.Single((await liam.GetAsync("conversations")).EnumerateArray());
        Assert.Equal("announcement", announcement.GetProperty("kind").GetString());
        Assert.True(announcement.GetProperty("pinned").GetBoolean());

        var directory = ChatScenario.DefaultDirectory;
        await scenario.SyncAsync(directory with
        {
            Users = [.. directory.Users.Where(user => user.UserGuid != "liam"), ChatScenario.User("liam", "Liam", ["1001"], [])],
        });
        await liam.FailAsync(HttpMethod.Get, "conversations", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        await scenario.As("hq").SayAsync(announcement.GetProperty("id").GetString()!, "圣诞营业时间");

        await scenario.SyncAsync(directory);
        var again = Assert.Single((await liam.GetAsync("conversations")).EnumerateArray());
        Assert.Equal(0, again.GetProperty("unreadCount").GetInt64());
        Assert.Equal("圣诞营业时间", again.GetProperty("lastMessage").GetProperty("body").GetString());
    }

    [Fact]
    public async Task 单人刷新_超过5分钟才问主后台_停用立刻失效_主后台连不上沿用旧的()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        var store = new DirectoryStore(database.DataSource);
        await store.ReplaceAllAsync(ChatScenario.DefaultDirectory, Start, CancellationToken.None);
        var time = new ManualTimeProvider(Start);
        var asked = 0;
        var mainApi = new FakeMainApi { OnUser = _ => throw new MainApiUnavailableException("测试：连不上") };
        var provider = new ChatUserProvider(store, mainApi, time, NullLogger<ChatUserProvider>.Instance);

        time.Now = Start.AddMinutes(4);
        Assert.Equal("Mia", (await provider.GetActiveUserAsync("mia", CancellationToken.None))!.DisplayName);

        // 到期了但主后台连不上：沿用；本地没有的人没法判断，报稍后重试。
        time.Now = Start.AddMinutes(6);
        Assert.NotNull(await provider.GetActiveUserAsync("mia", CancellationToken.None));
        var unknown = await Assert.ThrowsAsync<ChatException>(() => provider.GetActiveUserAsync("new", CancellationToken.None));
        Assert.Equal(ChatErrorCodes.AuthUnavailable, unknown.ErrorCode);

        // 刚失败过，30 秒内不再问。
        mainApi.OnUser = _ =>
        {
            asked++;
            return Task.FromResult<MainApiUser?>(null);
        };
        Assert.NotNull(await provider.GetActiveUserAsync("mia", CancellationToken.None));
        Assert.Equal(0, asked);

        time.Now = Start.AddMinutes(7);
        Assert.Null(await provider.GetActiveUserAsync("mia", CancellationToken.None));
        Assert.Equal(1, asked);
        Assert.Equal(0L, await database.ScalarAsync<long>(
            "SELECT count(*) FROM conversation_member WHERE user_guid = 'mia' AND left_at IS NULL"));

        // 主后台也没有的账号：不能用，本地也不留记录。
        Assert.Null(await provider.GetActiveUserAsync("new", CancellationToken.None));
        Assert.Equal(0L, await database.ScalarAsync<long>("SELECT count(*) FROM chat_user WHERE user_guid = 'new'"));
    }

    [Fact]
    public async Task 同步任务失败不抛异常_成功写入()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        var mainApi = new FakeMainApi();
        using var sync = new DirectorySyncService(
            mainApi, new DirectoryStore(database.DataSource), TimeProvider.System, NullLogger<DirectorySyncService>.Instance);

        Assert.False(await sync.SyncAsync(CancellationToken.None));
        mainApi.OnDirectory = () => Task.FromResult(ChatScenario.DefaultDirectory);
        Assert.True(await sync.SyncAsync(CancellationToken.None));
        Assert.Equal(6L, await database.ScalarAsync<long>("SELECT count(*) FROM chat_user"));
    }

    [Fact]
    public async Task 选人页补同步_半分钟内只问一次_失败下次再问_主后台慢就先用现有名单()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        var time = new ManualTimeProvider(Start);
        var asked = 0;
        var mainApi = new FakeMainApi();
        using var sync = new DirectorySyncService(
            mainApi, new DirectoryStore(database.DataSource), time, NullLogger<DirectorySyncService>.Instance);

        // 连不上：沿用旧名单，也不记时间，紧接着再打开还会问。
        mainApi.OnDirectory = () =>
        {
            asked++;
            throw new MainApiUnavailableException("测试：连不上");
        };
        await sync.RefreshIfStaleAsync(CancellationToken.None);
        mainApi.OnDirectory = () =>
        {
            asked++;
            return Task.FromResult(ChatScenario.DefaultDirectory);
        };
        await sync.RefreshIfStaleAsync(CancellationToken.None);
        await sync.RefreshIfStaleAsync(CancellationToken.None);
        Assert.Equal(2, asked);
        Assert.Equal(6L, await database.ScalarAsync<long>("SELECT count(*) FROM chat_user WHERE can_use"));

        // 半分钟后再打开：主后台迟迟不回，最多等 OnDemandWait，先用现有名单；回了以后照样写进去。
        time.Now = Start + DirectorySyncService.OnDemandFreshFor + TimeSpan.FromSeconds(1);
        var slow = new TaskCompletionSource<MainApiDirectory>(TaskCreationOptions.RunContinuationsAsynchronously);
        mainApi.OnDirectory = () =>
        {
            asked++;
            return slow.Task;
        };
        var watch = Stopwatch.StartNew();
        await sync.RefreshIfStaleAsync(CancellationToken.None);
        Assert.InRange(watch.Elapsed, DirectorySyncService.OnDemandWait - TimeSpan.FromMilliseconds(500), TimeSpan.FromSeconds(30));
        Assert.Equal(3, asked);

        var directory = ChatScenario.DefaultDirectory;
        slow.SetResult(directory with { Users = [.. directory.Users, ChatScenario.User("emma", "Emma", ["1001"], ["Chat.Use"])] });
        for (var i = 0; i < 100 && await database.ScalarAsync<long>("SELECT count(*) FROM chat_user WHERE user_guid = 'emma'") == 0; i++)
        {
            await Task.Delay(50);
        }

        Assert.Equal(7L, await database.ScalarAsync<long>("SELECT count(*) FROM chat_user WHERE can_use"));
        await sync.RefreshIfStaleAsync(CancellationToken.None);
        Assert.Equal(3, asked);
    }

    [Fact]
    public async Task 打开选人页先补同步_后台刚授权的人马上选得到_店员打开不触发()
    {
        await using var scenario = await ChatScenario.StartAsync();

        // 服务一启动会自己同步一次人员目录（这里的主后台默认连不上，所以这一次是失败的）。
        // .NET 10 起后台服务整段在后台线程上跑，这一次不保证在 CreateClient 返回前问完主后台：
        // 先等它问完，再换上计数器，下面数到的才只是「打开选人页」触发的同步。
        var offline = scenario.App.MainApi.OnDirectory;
        var startupSyncAsked = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        scenario.App.MainApi.OnDirectory = () =>
        {
            startupSyncAsked.TrySetResult();
            return offline();
        };
        var hq = scenario.As("hq");
        await startupSyncAsked.Task.WaitAsync(TimeSpan.FromSeconds(30));

        var asked = 0;
        var directory = ChatScenario.DefaultDirectory;
        scenario.App.MainApi.OnDirectory = () =>
        {
            Interlocked.Increment(ref asked);
            return Task.FromResult(directory with { Users = [.. directory.Users, ChatScenario.User("emma", "Emma", ["1001"], ["Chat.Use"])] });
        };

        await scenario.As("liam").FailAsync(HttpMethod.Get, "directory/users", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
        Assert.Equal(0, asked);

        var users = (await hq.GetAsync("directory/users")).EnumerateArray().Select(user => user.GetProperty("displayName").GetString());
        Assert.Contains("Emma", users);
        await hq.GetAsync("directory/users");
        Assert.Equal(1, asked);
    }

    [Fact]
    public async Task 选人_总部看全部_店长只看自己分店_店员不能用()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateStoreGroupAsync("mia", "liam");

        static List<string> Names(System.Text.Json.JsonElement users) =>
            users.EnumerateArray().Select(user => user.GetProperty("displayName").GetString()!).ToList();
        Assert.Equal(["Ava", "HQ", "Liam", "Mia", "Noah", "Zoe"], Names(await scenario.As("hq").GetAsync("directory/users")));
        Assert.Equal(["Noah", "Zoe"], Names(await scenario.As("hq").GetAsync("directory/users?storeCode=1002")));
        Assert.Equal(["Ava", "Liam", "Mia"], Names(await scenario.As("mia").GetAsync("directory/users")));
        Assert.Empty(Names(await scenario.As("mia").GetAsync("directory/users?storeCode=1002")));
        // 通配符按普通字符搜。
        Assert.Empty(Names(await scenario.As("hq").GetAsync("directory/users?keyword=%25")));
        var found = Assert.Single((await scenario.As("mia").GetAsync($"directory/users?keyword=LIA&conversationId={group}")).EnumerateArray());
        Assert.True(found.GetProperty("inConversation").GetBoolean());

        var stores = (await scenario.As("hq").GetAsync("directory/stores")).EnumerateArray().ToList();
        Assert.Equal([("1002", false), ("1001", true)],
            stores.Select(store => (store.GetProperty("storeCode").GetString()!, store.GetProperty("hasStoreGroup").GetBoolean())));
        await scenario.As("liam").FailAsync(HttpMethod.Get, "directory/users", null, HttpStatusCode.Forbidden, ChatErrorCodes.Forbidden);
    }

    [Fact]
    public async Task 选人_店长管理几家店就包含几家_只能查看的店不算_不告诉他别的分店()
    {
        await using var scenario = await ChatScenario.StartAsync();
        await scenario.SyncAsync(ChatScenario.MultiStoreDirectory);
        var max = scenario.As("max");

        async Task<string> FindAsync(string query = "") => string.Join(' ', (await max.GetAsync($"directory/users{query}")).EnumerateArray()
            .Select(user => user.GetProperty("userGuid").GetString()));
        Assert.Equal("ava eve liam max mia noah zoe", await FindAsync());
        Assert.Equal("eve max noah zoe", await FindAsync("?storeCode=1002"));
        // 1003 他只能查看：按分店筛、按姓名搜都不出来，连同时在 1002 的 Eve 也不透露。
        Assert.Equal("", await FindAsync("?storeCode=1003"));
        Assert.Equal("", await FindAsync("?keyword=Uma"));
        Assert.Equal("", await FindAsync("?keyword=HQ"));

        static IEnumerable<string?> Codes(System.Text.Json.JsonElement users) =>
            users.EnumerateArray().Single().GetProperty("storeCodes").EnumerateArray().Select(code => code.GetString());
        Assert.Equal(["1002"], Codes(await max.GetAsync("directory/users?keyword=Eve")));
        Assert.Equal(["1002", "1003"], Codes(await scenario.As("hq").GetAsync("directory/users?keyword=Eve")));
        Assert.Equal(["1001", "1002"], (await max.GetAsync("directory/stores")).EnumerateArray()
            .Select(store => store.GetProperty("storeCode").GetString()!).Order(StringComparer.Ordinal));
    }
}
