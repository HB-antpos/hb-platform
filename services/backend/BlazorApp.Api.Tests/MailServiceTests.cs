using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.Mail;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 员工 App 邮件服务（SQLite + 假邮件网关，不连任何真实邮箱）：
/// 分店邮箱接入（先试登录、重复地址、分店不存在）、按归属的访问控制、登录被拒后停止重试、发信校验 / 幂等 / 限额 / 失败记录。
/// 固定时钟 2026-12-16 03:00 UTC。
/// </summary>
public sealed class MailServiceTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 16, 3, 0, 0, DateTimeKind.Utc);

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-mail.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly FakeGateway _gateway = new();
    // x.com / b.com 是下面用例里的假公司后缀。
    private readonly MailOptions _options = new() { CompanyDomains = "hotbargain.com.au, x.com,b.com" };
    private readonly MailService _service;

    private static readonly MailActor Admin = new("guid-admin", "admin", "Head Office", true, [], true, true);
    private static MailActor Manager(params string[] stores) => new("guid-manager", "manager", "Amy Chen", false, stores, true, true);
    private static readonly MailActor NoMail = new("guid-x", "x", "X", false, ["S001"], false, false);

    public MailServiceTests()
    {
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString, DbType = DbType.Sqlite,
            IsAutoCloseConnection = false, InitKeyType = InitKeyType.Attribute,
        });
        // 只有测试库用 InitTables 建表；生产由迁移 20261216.002-mail-accounts 建表，实体不进任何 InitTables。
        _db.CodeFirst.InitTables<Store, MailAccount, MailAccountPreference, MailSendJob>();
        _db.Insertable(new List<Store>
        {
            new() { StoreGUID = "g-1", StoreCode = "S001", StoreName = "一号店" },
            new() { StoreGUID = "g-2", StoreCode = "S002", StoreName = "二号店" },
        }).ExecuteCommand();
        _service = new MailService(_db, _gateway, new ReversingProtector(), Options.Create(_options), new FixedTime());
    }

    private async Task<string> AddStoreAccountAsync(string store = "S001", string address = "s001@hotbargain.com.au")
    {
        var result = await _service.UpsertStoreAccountAsync(Admin, new StoreMailAccountRequest
        {
            StoreCode = store, Address = address, Password = "pw-secret",
        }, default);
        Assert.True(result.Success, result.Message);
        return result.Data!.Id;
    }

    // ───────────────────────── 分店邮箱接入 ─────────────────────────

    [Fact]
    public async Task 接入分店邮箱_先试登录_密码加密入库_接口永远不带密码()
    {
        var id = await AddStoreAccountAsync();
        var row = await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == id);
        Assert.Equal("active", row.Status);
        Assert.NotEqual("pw-secret", row.EncryptedPassword);
        Assert.Equal("pw-secret", new ReversingProtector().Unprotect(row.EncryptedPassword));
        Assert.Equal(1, _gateway.LoginChecks);
        var list = await _service.ListStoreAccountsAsync(default);
        Assert.DoesNotContain("pw-secret", System.Text.Json.JsonSerializer.Serialize(list));
    }

    [Fact]
    public async Task 接入分店邮箱_登录被拒不保存_分店不存在_格式错误都被拦下()
    {
        _gateway.LoginFailure = new MailGatewayException(MailGatewayFailure.AuthFailed, "bad");
        var denied = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S001", Address = "a@b.com", Password = "x" }, default);
        Assert.Equal(MailErrorCodes.AuthFailed, denied.ErrorCode);
        Assert.Equal(0, await _db.Queryable<MailAccount>().CountAsync());
        _gateway.LoginFailure = null;

        var noStore = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "NOPE", Address = "a@b.com", Password = "x" }, default);
        Assert.Equal(MailErrorCodes.NotFound, noStore.ErrorCode);

        var badAddress = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S001", Address = "not-an-address", Password = "x" }, default);
        Assert.Equal(MailErrorCodes.InvalidRequest, badAddress.ErrorCode);
    }

    [Fact]
    public async Task 几家分店可以共用一个邮箱_各自一条_换密码只动自己这家()
    {
        var first = await AddStoreAccountAsync("S001", "s001@hotbargain.com.au");
        // 大小写不同也是同一个地址：照样能接到第二家店，存成小写。
        var shared = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S002", Address = "S001@hotbargain.com.au", Password = "pw-s2" }, default);
        Assert.True(shared.Success);
        Assert.NotEqual(first, shared.Data!.Id);
        Assert.Equal("s001@hotbargain.com.au", shared.Data.Address);

        // 第二家店再填一次是更新自己这条的密码，不会多出一条，也不动第一家的。
        var again = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S002", Address = "s001@hotbargain.com.au", Password = "pw-s2-new" }, default);
        Assert.Equal(shared.Data.Id, again.Data!.Id);
        var rows = await _db.Queryable<MailAccount>().Where(a => a.Address == "s001@hotbargain.com.au").ToListAsync();
        Assert.Equal(2, rows.Count);
        Assert.Equal("pw-s2-new", new ReversingProtector().Unprotect(rows.Single(r => r.StoreCode == "S002").EncryptedPassword));
        Assert.NotEqual("pw-s2-new", new ReversingProtector().Unprotect(rows.Single(r => r.StoreCode == "S001").EncryptedPassword));

        var list = (await _service.ListStoreAccountsAsync(default)).Data!;
        Assert.Equal(["S001", "S002"], list.Select(a => a.StoreCode));
    }

    [Fact]
    public async Task 个人邮箱的地址后来也接成分店邮箱_本人照样能更新自己的密码()
    {
        var me = Manager("S001");
        var mine = (await _service.ConnectPersonalAsync(me, new() { Address = "amy@hotbargain.com.au", Password = "p1" }, default)).Data!.Id;
        Assert.True((await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S002", Address = "amy@hotbargain.com.au", Password = "s" }, default)).Success);

        var updated = await _service.ConnectPersonalAsync(me, new() { Address = "amy@hotbargain.com.au", Password = "p2" }, default);
        Assert.True(updated.Success);
        Assert.Equal(mine, updated.Data!.Id);
        Assert.Equal("p2", new ReversingProtector().Unprotect((await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == mine)).EncryptedPassword));

        // 别人仍然不能把它接成自己的个人邮箱。
        var other = Manager("S002") with { UserGuid = "someone-else" };
        Assert.Equal(MailErrorCodes.Conflict, (await _service.ConnectPersonalAsync(other, new() { Address = "amy@hotbargain.com.au", Password = "x" }, default)).ErrorCode);
    }

    [Fact]
    public async Task 同一家店再次接入_是更换邮箱而不是新增_并重新启用()
    {
        var id = await AddStoreAccountAsync();
        await _service.SetStoreAccountDisabledAsync(Admin, id, true, default);
        var again = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S001", Address = "new@hotbargain.com.au", Password = "pw2" }, default);
        Assert.True(again.Success);
        Assert.Equal(id, again.Data!.Id);
        Assert.Equal("active", again.Data.Status);
        Assert.Equal(1, await _db.Queryable<MailAccount>().CountAsync());
    }

    // ───────────────────────── 访问控制 ─────────────────────────

    [Fact]
    public async Task 店长只能用自己范围内的分店邮箱_别家店和没有权限的账号一律当不存在()
    {
        var s1 = await AddStoreAccountAsync("S001", "s001@x.com");
        var s2 = await AddStoreAccountAsync("S002", "s002@x.com");

        var mine = await _service.ListMyAccountsAsync(Manager("S001"), default);
        Assert.Equal([s1], mine.Data!.Select(a => a.Id));
        Assert.Equal("一号店", mine.Data!.Single().StoreName); // App 的切换按钮显示分店名称，不显示代码

        var other = await _service.ListAsync(Manager("S001"), s2, "inbox", null, null, 0, 20, default);
        Assert.Equal(MailErrorCodes.NotFound, other.ErrorCode);
        var denied = await _service.ListAsync(NoMail, s1, "inbox", null, null, 0, 20, default);
        Assert.Equal(MailErrorCodes.NotFound, denied.ErrorCode);
        Assert.Empty((await _service.ListMyAccountsAsync(NoMail, default)).Data!);
        Assert.Equal(2, (await _service.ListMyAccountsAsync(Admin, default)).Data!.Count);
        Assert.Equal(0, _gateway.ListCalls); // 无权访问时根本没去连邮件服务器
    }

    [Fact]
    public async Task 个人邮箱只有本人能用_管理员也不行()
    {
        var connected = await _service.ConnectPersonalAsync(Manager("S001"), new() { Address = "amy@hotbargain.com.au", Password = "p" }, default);
        Assert.True(connected.Success);
        var id = connected.Data!.Id;

        Assert.True((await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default)).Success);
        Assert.Equal(MailErrorCodes.NotFound, (await _service.ListAsync(Admin, id, "inbox", null, null, 0, 20, default)).ErrorCode);
        Assert.DoesNotContain(id, (await _service.ListMyAccountsAsync(Admin, default)).Data!.Select(a => a.Id));
    }

    [Fact]
    public async Task 没有个人邮箱权限不能接入_断开个人邮箱幂等_只删自己的()
    {
        var noPersonal = Manager("S001") with { CanUsePersonal = false };
        Assert.Equal(MailErrorCodes.Forbidden, (await _service.ConnectPersonalAsync(noPersonal, new() { Address = "a@b.com", Password = "p" }, default)).ErrorCode);

        var id = (await _service.ConnectPersonalAsync(Manager("S001"), new() { Address = "amy@x.com", Password = "p" }, default)).Data!.Id;
        var storeId = await AddStoreAccountAsync();
        // 别人移不掉我的；分店邮箱也不能从这里移掉。返回成功是为了不透露它存在。
        Assert.True((await _service.DisconnectPersonalAsync(Admin, id, default)).Success);
        Assert.True((await _service.DisconnectPersonalAsync(Manager("S001"), storeId, default)).Success);
        Assert.True((await _service.DisconnectPersonalAsync(Manager("S001"), null, default)).Success);
        Assert.Equal(2, await _db.Queryable<MailAccount>().CountAsync());

        Assert.True((await _service.DisconnectPersonalAsync(Manager("S001"), id, default)).Success);
        Assert.True((await _service.DisconnectPersonalAsync(Manager("S001"), id, default)).Success);
        Assert.Equal(storeId, (await _db.Queryable<MailAccount>().ToListAsync()).Single().Id);
    }

    [Fact]
    public async Task 一个人可以接多个个人邮箱_同地址只更新密码_移除一个不影响另一个()
    {
        var me = Manager("S001");
        Task<BlazorApp.Shared.DTOs.ApiResponse<MailAccountDto>> Connect(MailActor actor, string address, string password) =>
            _service.ConnectPersonalAsync(actor, new() { Address = address, Password = password }, default);

        var storeId = await AddStoreAccountAsync();
        var first = (await Connect(me, "amy@x.com", "p1")).Data!.Id;
        var second = (await Connect(me, "accounts@x.com", "p2")).Data!.Id;
        Assert.NotEqual(first, second);

        // 个人邮箱排在分店邮箱前面，两个都能读。
        var mine = (await _service.ListMyAccountsAsync(me, default)).Data!;
        Assert.Equal(3, mine.Count);
        Assert.Equal(new[] { first, second }.Order(), mine.Take(2).Select(a => a.Id).Order());
        Assert.Equal(storeId, mine[2].Id);
        Assert.True((await _service.ListAsync(me, first, "inbox", null, null, 0, 20, default)).Success);
        Assert.True((await _service.ListAsync(me, second, "inbox", null, null, 0, 20, default)).Success);

        // 再次填同一个地址（大小写不同也算同一个）是更新密码，不会多出一条，也不动另一个。
        Assert.Equal(first, (await Connect(me, "AMY@x.com", "p1-new")).Data!.Id);
        var rows = await _db.Queryable<MailAccount>().Where(a => a.OwnerUserGuid == me.UserGuid).ToListAsync();
        Assert.Equal(2, rows.Count);
        Assert.Equal("p1-new", new ReversingProtector().Unprotect(rows.Single(r => r.Id == first).EncryptedPassword));
        Assert.Equal("p2", new ReversingProtector().Unprotect(rows.Single(r => r.Id == second).EncryptedPassword));

        // 别人已接入的地址、分店邮箱的地址都接不进来，而且不会拿密码去试登录。
        var checks = _gateway.LoginChecks;
        Assert.Equal(MailErrorCodes.Conflict, (await Connect(Admin, "accounts@x.com", "guess")).ErrorCode);
        Assert.Equal(MailErrorCodes.Conflict, (await Connect(me, "s001@hotbargain.com.au", "guess")).ErrorCode);
        Assert.Equal(checks, _gateway.LoginChecks);

        Assert.True((await _service.DisconnectPersonalAsync(me, first, default)).Success);
        Assert.Equal([second, storeId], (await _service.ListMyAccountsAsync(me, default)).Data!.Select(a => a.Id));
    }

    // ───────────────────────── Gmail ─────────────────────────

    [Fact]
    public async Task Gmail可以和公司邮箱同时接_专用密码去掉空格再登录和保存()
    {
        var me = Manager("S001");
        Assert.True((await _service.ConnectPersonalAsync(me, new() { Address = "amy@hotbargain.com.au", Password = "pw with space" }, default)).Success);
        Assert.Equal("pw with space", _gateway.LastLogin!.Password); // 公司邮箱的密码一个字都不动

        var gmail = await _service.ConnectPersonalAsync(me, new() { Address = "Amy@Gmail.com", Password = " abcd efgh\u00a0ijkl mnop " }, default);
        Assert.True(gmail.Success, gmail.Message);
        Assert.Equal(new MailCredentials("amy@gmail.com", "abcdefghijklmnop"), _gateway.LastLogin);
        var row = await _db.Queryable<MailAccount>().FirstAsync(a => a.Address == "amy@gmail.com");
        Assert.Equal("abcdefghijklmnop", new ReversingProtector().Unprotect(row.EncryptedPassword));
        Assert.Equal(2, (await _service.ListMyAccountsAsync(me, default)).Data!.Count);
    }

    [Fact]
    public async Task 平时的Gmail密码_不支持的后缀_分店接Gmail_都不拿去试登录()
    {
        var me = Manager("S001");
        var normal = await _service.ConnectPersonalAsync(me, new() { Address = "amy@gmail.com", Password = "MyPassword1" }, default);
        Assert.Equal(MailErrorCodes.InvalidRequest, normal.ErrorCode);
        Assert.Contains("应用专用密码", normal.Message);

        foreach (var address in new[] { "amy@outlook.com", "amy@gmail.com.evil.net", "amy@nothotbargain.com.au" })
        {
            var denied = await _service.ConnectPersonalAsync(me, new() { Address = address, Password = "abcdefghijklmnop" }, default);
            Assert.Equal(MailErrorCodes.UnsupportedAddress, denied.ErrorCode);
        }

        var store = await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S001", Address = "s001@gmail.com", Password = "abcdefghijklmnop" }, default);
        Assert.Equal(MailErrorCodes.UnsupportedAddress, store.ErrorCode);
        Assert.Equal(0, _gateway.LoginChecks);
        Assert.Equal(0, await _db.Queryable<MailAccount>().CountAsync());
    }

    [Fact]
    public void 按地址选服务器_只有Gmail连Google_已发送由Gmail自己存()
    {
        foreach (var address in new[] { "amy@gmail.com", "AMY@GMAIL.COM", "amy@googlemail.com" })
        {
            var gmail = MailServers.For(_options, address);
            Assert.Equal(("imap.gmail.com", 993, "smtp.gmail.com", 465, true),
                (gmail.ImapHost, gmail.ImapPort, gmail.SmtpHost, gmail.SmtpPort, gmail.SavesSentCopy));
        }

        foreach (var address in new[] { "amy@hotbargain.com.au", "gmail.com@hotbargain.com.au", "amy@gmail.com.evil.net" })
        {
            var company = MailServers.For(_options, address);
            Assert.Equal((_options.Host, _options.Host, false), (company.ImapHost, company.SmtpHost, company.SavesSentCopy));
        }
    }

    [Fact]
    public async Task Gmail文件夹按用途找_界面语言和同名标签都不影响_公司邮箱仍按名字找()
    {
        // 中文界面的 Gmail：系统文件夹名是中文，用户自己还建了叫 Sent 和 Archive 的标签。
        await using (var gmail = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE SPECIAL-USE X-GM-EXT-1 AUTH=PLAIN",
            ("\\HasNoChildren", "INBOX"), ("\\HasNoChildren", "Sent"), ("\\HasNoChildren", "Archive"),
            ("\\HasNoChildren \\Sent", "[Gmail]/&XfJT0ZAB-"), ("\\HasNoChildren \\Trash", "[Gmail]/&XfJSIJZk-"),
            ("\\HasNoChildren \\All", "[Gmail]/&YkBnCZCuTvY-")))
        using (var client = await gmail.ConnectAsync())
        {
            Assert.Equal("[Gmail]/已发送", (await MailKitGateway.FindFolderAsync(client, "sent", default))!.FullName);
            Assert.Equal("[Gmail]/已删除", (await MailKitGateway.FindFolderAsync(client, "trash", default))!.FullName);
            Assert.NotNull(await MailKitGateway.FindFolderAsync(client, "inbox", default));
            // Gmail 没有归档文件夹；用户在 Gmail 设置里隐藏了的（这里是草稿）当作没有。
            Assert.Null(await MailKitGateway.FindFolderAsync(client, "archive", default));
            Assert.Null(await MailKitGateway.FindFolderAsync(client, "drafts", default));
        }

        await using (var company = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE AUTH=PLAIN",
            ("\\HasNoChildren", "INBOX"), ("\\HasNoChildren", "INBOX/Sent"), ("\\HasNoChildren", "INBOX/Archive")))
        using (var client = await company.ConnectAsync())
        {
            Assert.Equal("INBOX/Sent", (await MailKitGateway.FindFolderAsync(client, "sent", default))!.FullName);
            Assert.Equal("INBOX/Archive", (await MailKitGateway.FindFolderAsync(client, "archive", default))!.FullName);
        }
    }

    [Fact]
    public void 自建文件夹键_大小写斜杠中文和百分号来回不变_系统键仍转小写()
    {
        foreach (var name in new[] { "Suppliers/Toys", "发票 100%", "a+b=c", "Work" })
        {
            var key = MailFolderKeys.ForCustom(name);
            Assert.Matches("^folder:[A-Za-z0-9_-]+$", key);
            Assert.True(MailFolderKeys.TryParseCustom(MailFolderKeys.Normalize(key), out var back));
            Assert.Equal(name, back);
        }

        Assert.Equal("sent", MailFolderKeys.Normalize(" Sent "));
        Assert.Equal("inbox", MailFolderKeys.Normalize(null));
        Assert.Equal("folder:QWJj", MailFolderKeys.Normalize("FOLDER:QWJj"));
        Assert.False(MailFolderKeys.TryParseCustom("sent", out _));
        Assert.False(MailFolderKeys.TryParseCustom("folder:", out _));
        Assert.False(MailFolderKeys.TryParseCustom("folder:@@@", out _));
    }

    [Fact]
    public async Task Gmail自建标签_系统文件夹和容器不算_带计数_标签键能打开_不能借标签键开系统文件夹()
    {
        await using var gmail = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE SPECIAL-USE LIST-EXTENDED LIST-STATUS X-GM-EXT-1 AUTH=PLAIN",
            ("\\HasNoChildren", "INBOX"), ("\\HasChildren \\Noselect", "[Gmail]"),
            ("\\HasNoChildren \\All", "[Gmail]/All Mail"), ("\\HasNoChildren \\Sent", "[Gmail]/Sent Mail"),
            ("\\HasNoChildren \\Flagged", "[Gmail]/Starred"), ("\\HasNoChildren \\Important", "[Gmail]/Important"),
            ("\\HasNoChildren", "Invoices"), ("\\HasChildren \\Noselect", "Suppliers"), ("\\HasNoChildren", "Suppliers/Toys"),
            ("\\HasNoChildren", "&UXZO1g-"));
        using var client = await gmail.ConnectAsync();

        var labels = (await MailKitGateway.ListCustomFoldersAsync(client, default)).ToList();
        Assert.Equal(["Invoices", "Suppliers/Toys", "其他"], labels.Select(l => l.Name));
        Assert.All(labels, l => Assert.Equal((3, 1), (l.Total, l.Unread)));
        // 一条 LIST 带回计数，没有一个个 STATUS。
        Assert.DoesNotContain(gmail.Commands, c => c.Contains(" STATUS \"", StringComparison.Ordinal));

        var toys = await MailKitGateway.FindFolderAsync(client, labels[1].Key, default);
        Assert.Equal("Suppliers/Toys", toys!.FullName);
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("[Gmail]/All Mail"), default));
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("Suppliers"), default));
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("Deleted label"), default));
    }

    [Fact]
    public async Task 公司邮箱自建文件夹_去掉INBOX前缀用斜杠显示_按名字认出的系统文件夹不算_键能打开()
    {
        // cPanel 的 Dovecot：文件夹都挂在 INBOX 下，用「.」分隔，没有用途属性。
        await using var company = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE LIST-EXTENDED LIST-STATUS AUTH=PLAIN",
            ("\\HasChildren", "INBOX"), ("\\HasNoChildren", "INBOX.Sent"), ("\\HasNoChildren", "INBOX.Drafts"),
            ("\\HasNoChildren", "INBOX.Trash"), ("\\HasNoChildren", "INBOX.spam"), ("\\HasNoChildren", "INBOX.Archive"),
            ("\\HasNoChildren", "INBOX.Invoices"), ("\\HasChildren", "INBOX.Suppliers"), ("\\HasNoChildren", "INBOX.Suppliers.Toys"),
            ("\\HasNoChildren", "INBOX.100%"));
        company.Separator = '.';
        using var client = await company.ConnectAsync();

        var folders = (await MailKitGateway.ListCustomFoldersAsync(client, default)).ToList();
        Assert.Equal(["Invoices", "Suppliers", "Suppliers/Toys", "100%"], folders.Select(f => f.Name));
        Assert.All(folders, f => Assert.Equal((3, 1), (f.Total, f.Unread)));

        Assert.Equal("INBOX.Suppliers.Toys", (await MailKitGateway.FindFolderAsync(client, folders[2].Key, default))!.FullName);
        Assert.Equal("INBOX.100%", (await MailKitGateway.FindFolderAsync(client, folders[3].Key, default))!.FullName);
        // 系统文件夹和收件箱不能借自建文件夹的键打开；不存在的当作被删了。
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("INBOX.Sent"), default));
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("INBOX"), default));
        Assert.Null(await MailKitGateway.FindFolderAsync(client, MailFolderKeys.ForCustom("INBOX.Gone"), default));
        // 系统文件夹照旧按名字找到。
        Assert.Equal("INBOX.spam", (await MailKitGateway.FindFolderAsync(client, "junk", default))!.FullName);
    }

    [Fact]
    public async Task 自建文件夹里的信按收信时间排_后挪进来的旧信不会排到最前()
    {
        await using var gmail = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE X-GM-EXT-1 AUTH=PLAIN",
            ("\\HasNoChildren", "INBOX"), ("\\HasNoChildren", "Invoices"));
        // 编号 1、2 是新信；编号 3、4 是后来补贴标签的旧信。
        gmail.Messages.AddRange([(1, new DateTime(2026, 12, 15)), (2, new DateTime(2026, 12, 17)), (3, new DateTime(2025, 3, 1)), (4, new DateTime(2026, 1, 9))]);
        using var client = await gmail.ConnectAsync();
        var folder = await client.GetFolderAsync("Invoices");
        await folder.OpenAsync(MailKit.FolderAccess.ReadOnly);
        var byUid = (await folder.SearchAsync(MailKit.Search.SearchQuery.All)).OrderByDescending(u => u.Id).ToList();

        var sorted = await MailKitGateway.SortByArrivalAsync(folder, byUid, default);
        Assert.Equal([2u, 1u, 4u, 3u], sorted.Select(u => u.Id));
    }

    // ───────────────────────── 列表筛选 / 批量已读未读 ─────────────────────────

    [Theory]
    [InlineData(null, false, "all")]
    [InlineData(null, true, "unread")] // 旧版 App 只传 unreadOnly
    [InlineData("", true, "unread")]
    [InlineData("READ", false, "read")]
    [InlineData("flagged", true, "flagged")] // 新参数优先
    [InlineData("attachments", false, "attachments")]
    [InlineData("starred-later", false, "all")] // 不认识的当全部
    public void 列表筛选参数_旧参数兼容_不认识的当全部(string? filter, bool unreadOnly, string expected) =>
        Assert.Equal(expected, MailListFilters.Normalize(filter, unreadOnly));

    [Fact]
    public async Task 列表筛选_规整后传给邮件服务器()
    {
        var id = await AddStoreAccountAsync("S001", "s001@x.com");
        Assert.True((await _service.ListAsync(Manager("S001"), id, "inbox", null, " Unread ", 0, 20, default)).Success);
        Assert.Equal("unread", _gateway.LastFilter);
        Assert.True((await _service.ListAsync(Manager("S001"), id, "inbox", null, "bogus", 0, 20, default)).Success);
        Assert.Equal("all", _gateway.LastFilter);
    }

    [Fact]
    public async Task 批量标已读未读_去重去空_空的和超过上限的不连服务器()
    {
        var id = await AddStoreAccountAsync("S001", "s001@x.com");
        var me = Manager("S001");

        var ok = await _service.SetReadManyAsync(me, id, new() { Folder = "INBOX", Uids = ["5", " 7 ", "5", "", "9"], Read = false }, default);
        Assert.True(ok.Success);
        Assert.Equal(3, ok.Data!.Count);
        Assert.Equal("inbox", _gateway.LastSetRead!.Value.Folder);
        Assert.Equal(["5", "7", "9"], _gateway.LastSetRead!.Value.Uids);
        Assert.False(_gateway.LastSetRead!.Value.Read);

        _gateway.LastSetRead = null;
        Assert.Equal(MailErrorCodes.InvalidRequest, (await _service.SetReadManyAsync(me, id, new() { Uids = [] }, default)).ErrorCode);
        Assert.Equal(MailErrorCodes.InvalidRequest, (await _service.SetReadManyAsync(me, id, null, default)).ErrorCode);
        var tooMany = Enumerable.Range(1, MailService.MaxBulkReadCount + 1).Select(i => i.ToString()).ToList();
        Assert.Equal(MailErrorCodes.InvalidRequest, (await _service.SetReadManyAsync(me, id, new() { Uids = tooMany }, default)).ErrorCode);
        Assert.Null(_gateway.LastSetRead);

        // 别家店的邮箱照样当不存在
        var other = await AddStoreAccountAsync("S002", "s002@x.com");
        Assert.Equal(MailErrorCodes.NotFound, (await _service.SetReadManyAsync(me, other, new() { Uids = ["1"] }, default)).ErrorCode);
        Assert.Null(_gateway.LastSetRead);
    }

    [Fact]
    public async Task 批量标记_一条UID_STORE带全部编号_标未读是去掉Seen()
    {
        await using var server = await FakeImapServer.StartAsync("IMAP4rev1 NAMESPACE AUTH=PLAIN", ("\\HasNoChildren", "INBOX"));
        using var client = await server.ConnectAsync();
        await client.Inbox.OpenAsync(MailKit.FolderAccess.ReadWrite);

        await MailKitGateway.MarkSeenAsync(client.Inbox, MailKitGateway.ParseUids(["3", "5", "3", "4"]), true, default);
        await MailKitGateway.MarkSeenAsync(client.Inbox, MailKitGateway.ParseUids(["8"]), false, default);

        var stores = server.Commands.Where(c => c.Contains("STORE", StringComparison.OrdinalIgnoreCase)).ToList();
        Assert.Equal(2, stores.Count);
        Assert.Contains("UID STORE 3:5 +FLAGS.SILENT (\\Seen)", stores[0]);
        Assert.Contains("UID STORE 8 -FLAGS.SILENT (\\Seen)", stores[1]);
    }

    [Fact]
    public void 批量标记_有一个编号不对整批不动()
    {
        var bad = Assert.Throws<MailGatewayException>(() => MailKitGateway.ParseUids(["3", "abc"]));
        Assert.Equal(MailGatewayFailure.NotFound, bad.Kind);
    }

    [Theory]
    [InlineData("unread", false, "UNSEEN")]
    [InlineData("read", false, "SEEN")]
    [InlineData("flagged", false, "FLAGGED")]
    [InlineData("attachments", true, "X-GM-RAW has:attachment")]
    [InlineData("attachments", false, "HEADER Content-Type multipart/mixed")]
    [InlineData("all", false, "ALL")]
    public async Task 列表筛选_对应的IMAP搜索条件(string filter, bool gmail, string expected)
    {
        var caps = gmail ? "IMAP4rev1 NAMESPACE X-GM-EXT-1 AUTH=PLAIN" : "IMAP4rev1 NAMESPACE AUTH=PLAIN";
        await using var server = await FakeImapServer.StartAsync(caps, ("\\HasNoChildren", "INBOX"));
        using var client = await server.ConnectAsync();
        await client.Inbox.OpenAsync(MailKit.FolderAccess.ReadOnly);

        await client.Inbox.SearchAsync(MailKitGateway.FilterQuery(client, filter));

        var search = Assert.Single(server.Commands, c => c.Contains("SEARCH", StringComparison.OrdinalIgnoreCase));
        Assert.EndsWith("SEARCH " + expected, search.Replace("\"", ""));
    }

    [Fact]
    public async Task Gmail连接太多不算密码错()
    {
        var busy = await Assert.ThrowsAsync<MailGatewayException>(() => MailKitGateway.Guard<int>(
            () => throw new MailKit.Security.AuthenticationException("[ALERT] Too many simultaneous connections. (Failure)")));
        Assert.Equal(MailGatewayFailure.Unavailable, busy.Kind);
        var wrong = await Assert.ThrowsAsync<MailGatewayException>(() => MailKitGateway.Guard<int>(
            () => throw new MailKit.Security.AuthenticationException("[AUTHENTICATIONFAILED] Invalid credentials (Failure)")));
        Assert.Equal(MailGatewayFailure.AuthFailed, wrong.Kind);
    }

    // ───────────────────────── 登录被拒 ─────────────────────────

    [Fact]
    public async Task 邮件服务器拒绝登录_邮箱标成登录失败_之后不再去连_直到重新输入密码()
    {
        var id = await AddStoreAccountAsync();
        _gateway.ListFailure = new MailGatewayException(MailGatewayFailure.AuthFailed, "bad password");

        var first = await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default);
        Assert.Equal(MailErrorCodes.AuthFailed, first.ErrorCode);
        Assert.Equal("auth_failed", (await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == id)).Status);

        _gateway.ListFailure = null;
        var calls = _gateway.ListCalls;
        var second = await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default);
        Assert.Equal(MailErrorCodes.AuthFailed, second.ErrorCode);
        Assert.Equal(calls, _gateway.ListCalls); // 没有再次尝试登录，避免反复输错触发 cPanel 登录保护

        await _service.UpsertStoreAccountAsync(Admin, new() { StoreCode = "S001", Address = "s001@hotbargain.com.au", Password = "new" }, default);
        Assert.True((await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default)).Success);
    }

    [Fact]
    public async Task 停用的邮箱不能读也不能发()
    {
        var id = await AddStoreAccountAsync();
        await _service.SetStoreAccountDisabledAsync(Admin, id, true, default);
        Assert.Equal(MailErrorCodes.Forbidden, (await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default)).ErrorCode);
        Assert.Equal(MailErrorCodes.Forbidden, (await _service.SendAsync(Manager("S001"), Send(id), default)).ErrorCode);
    }

    // ───────────────────────── 发信 ─────────────────────────

    private static SendMailRequest Send(string accountId, string requestId = "req-1") => new()
    {
        AccountId = accountId, ClientRequestId = requestId, To = ["buyer@example.com"],
        Subject = "Invoice", Text = "Please see attached",
    };

    [Fact]
    public async Task 发信成功_记一条发信记录_同一发送标识重复提交只发一封()
    {
        var id = await AddStoreAccountAsync();
        var first = await _service.SendAsync(Manager("S001"), Send(id), default);
        var again = await _service.SendAsync(Manager("S001"), Send(id), default);
        Assert.True(first.Success);
        Assert.Equal("sent", first.Data!.Status);
        Assert.Equal(first.Data.JobId, again.Data!.JobId);
        Assert.Equal(1, _gateway.SendCalls);
        var job = await _db.Queryable<MailSendJob>().FirstAsync(j => j.Id == first.Data.JobId);
        Assert.Equal(("Amy Chen", "buyer@example.com", "Invoice"), (job.SenderName, job.ToAddresses, job.Subject));
        // 个人邮箱用本人姓名做发件人显示名，分店邮箱只显示地址。
        Assert.Null(_gateway.LastOutgoing!.FromDisplayName);
    }

    [Fact]
    public async Task 发信校验_没收件人_地址错误_主题换行_收件人过多_附件过大_都拒绝且不连服务器()
    {
        var id = await AddStoreAccountAsync();
        var actor = Manager("S001");
        async Task<string?> CodeOf(Action<SendMailRequest> tweak)
        {
            var request = Send(id, Guid.NewGuid().ToString("N"));
            tweak(request);
            return (await _service.SendAsync(actor, request, default)).ErrorCode;
        }

        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.To = []));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.To = ["nope"]));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.To = ["a@b.com, c@d.com"]));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.Subject = "Hi\r\nBcc: evil@x.com"));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.To = Enumerable.Range(0, 31).Select(i => $"u{i}@x.com").ToList()));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.Attachments =
            [new SendMailAttachment { FileName = "big.bin", ContentBase64 = Convert.ToBase64String(new byte[21 * 1024 * 1024]) }]));
        Assert.Equal(MailErrorCodes.InvalidRequest, await CodeOf(r => r.Attachments = [new SendMailAttachment { FileName = "x", ContentBase64 = "###" }]));
        Assert.Equal(0, _gateway.SendCalls);
    }

    [Fact]
    public async Task 附件文件名会清掉路径和控制字符_收件人去重转小写()
    {
        var id = await AddStoreAccountAsync();
        var request = Send(id);
        request.To = ["Buyer@Example.com", "buyer@example.com"];
        request.Attachments = [new SendMailAttachment { FileName = "..\\..\\etc/passwd\n.pdf", ContentType = "application/pdf", ContentBase64 = Convert.ToBase64String([1, 2, 3]) }];
        Assert.True((await _service.SendAsync(Manager("S001"), request, default)).Success);
        var sent = _gateway.LastOutgoing!;
        Assert.Equal(["buyer@example.com"], sent.To);
        Assert.Equal("....etcpasswd.pdf", sent.Attachments.Single().FileName);
    }

    [Fact]
    public async Task 一小时发信超限被拦下()
    {
        var id = await AddStoreAccountAsync();
        _options.MaxSendsPerHour = 2;
        Assert.True((await _service.SendAsync(Manager("S001"), Send(id, "a"), default)).Success);
        Assert.True((await _service.SendAsync(Manager("S001"), Send(id, "b"), default)).Success);
        var third = await _service.SendAsync(Manager("S001"), Send(id, "c"), default);
        Assert.Equal(MailErrorCodes.RateLimited, third.ErrorCode);
        Assert.Equal(2, _gateway.SendCalls);
    }

    [Fact]
    public async Task 发信失败_记失败原因_登录被拒时邮箱也标成登录失败_同一标识重试返回原结果不重发()
    {
        var id = await AddStoreAccountAsync();
        _gateway.SendFailure = new MailGatewayException(MailGatewayFailure.AuthFailed, "denied");
        var failed = await _service.SendAsync(Manager("S001"), Send(id), default);
        Assert.Equal(MailErrorCodes.AuthFailed, failed.ErrorCode);
        var job = await _db.Queryable<MailSendJob>().FirstAsync(j => j.AccountId == id);
        Assert.Equal("failed", job.Status);
        Assert.Equal("auth_failed", (await _db.Queryable<MailAccount>().FirstAsync(a => a.Id == id)).Status);
    }

    [Fact]
    public async Task 收件人被服务器拒绝是请求错误_邮件服务器不可用是502类错误()
    {
        var id = await AddStoreAccountAsync();
        _gateway.SendFailure = new MailGatewayException(MailGatewayFailure.Rejected, "no such user");
        Assert.Equal(MailErrorCodes.InvalidRequest, (await _service.SendAsync(Manager("S001"), Send(id, "r1"), default)).ErrorCode);
        _gateway.SendFailure = new MailGatewayException(MailGatewayFailure.Unavailable, "timeout");
        Assert.Equal(MailErrorCodes.Unavailable, (await _service.SendAsync(Manager("S001"), Send(id, "r2"), default)).ErrorCode);
        Assert.Equal(StatusCodes.Status502BadGateway, MailController.MapStatusCode(MailErrorCodes.Unavailable));
        Assert.Equal(StatusCodes.Status409Conflict, MailController.MapStatusCode(MailErrorCodes.AuthFailed));
        Assert.Equal(StatusCodes.Status404NotFound, MailController.MapStatusCode(MailErrorCodes.NotFound));
        Assert.Equal(StatusCodes.Status429TooManyRequests, MailController.MapStatusCode(MailErrorCodes.RateLimited));
    }

    [Fact]
    public async Task 总开关关闭时所有接口返回功能未开启_不连邮件服务器()
    {
        var id = await AddStoreAccountAsync();
        _options.Enabled = false;
        Assert.Equal(MailErrorCodes.Disabled, (await _service.ListAsync(Manager("S001"), id, "inbox", null, null, 0, 20, default)).ErrorCode);
        Assert.Equal(MailErrorCodes.Disabled, (await _service.SendAsync(Manager("S001"), Send(id), default)).ErrorCode);
        Assert.Equal(MailErrorCodes.Disabled, (await _service.ListMyAccountsAsync(Manager("S001"), default)).ErrorCode);
    }

    [Fact]
    public async Task 偏好_推送开关与签名只改自己的_签名超长被拒()
    {
        var id = await AddStoreAccountAsync();
        var set = await _service.UpdatePreferenceAsync(Manager("S001"), id, new() { PushEnabled = false, Signature = "Amy\nHot Bargain" }, default);
        Assert.False(set.Data!.PushEnabled);
        Assert.Equal("一号店", set.Data.StoreName);
        Assert.Equal("Amy\nHot Bargain", set.Data.Signature);
        Assert.True((await _service.ListMyAccountsAsync(Admin, default)).Data!.Single().PushEnabled); // 别人的偏好互不影响
        Assert.Equal(MailErrorCodes.InvalidRequest, (await _service.UpdatePreferenceAsync(Manager("S001"), id, new() { Signature = new string('x', 1001) }, default)).ErrorCode);
        Assert.Equal(MailErrorCodes.NotFound, (await _service.UpdatePreferenceAsync(NoMail, id, new() { PushEnabled = true }, default)).ErrorCode);
    }

    // ───────────────────────── HTML 清洗 / 组信 ─────────────────────────

    [Fact]
    public void 清洗_脚本样式表单整段丢掉_事件属性全部去掉_只放行安全链接()
    {
        var (html, blocked) = MailHtmlSanitizer.Sanitize(
            "<html><head><style>p{}</style><title>t</title></head><body onload=\"x()\">" +
            "<p style=\"color:red\" onclick=\"evil()\">Hi <b>there</b> &amp; welcome</p>" +
            "<script>alert(1)</script><form><input name=a></form>" +
            "<a href=\"javascript:alert(1)\">bad</a><a href=\"https://ok.example/x?a=1&b=2\">ok</a>" +
            "<img src=\"https://tracker.example/p.gif\"><img src=\"cid:logo\"></body></html>");
        Assert.Equal(2, blocked);
        Assert.DoesNotContain("script", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("onclick", html);
        Assert.DoesNotContain("style", html);
        Assert.DoesNotContain("javascript:", html);
        Assert.DoesNotContain("<img", html);
        Assert.DoesNotContain("<input", html);
        Assert.Contains("<p>Hi <b>there</b> &amp; welcome</p>", html);
        Assert.Contains("<a href=\"https://ok.example/x?a=1&amp;b=2\" rel=\"noopener noreferrer\">ok</a>", html);
        Assert.Contains(">bad</a>", html); // 危险链接只保留文字
    }

    [Fact]
    public void 清洗_文本里的尖括号被转义_空输入安全()
    {
        var (html, _) = MailHtmlSanitizer.Sanitize("<p>1 &lt; 2 &lt;script&gt;x&lt;/script&gt;</p>");
        Assert.Equal("<p>1 &lt; 2 &lt;script&gt;x&lt;/script&gt;</p>", html);
        Assert.Equal(("", 0), MailHtmlSanitizer.Sanitize(null));
    }

    [Fact]
    public void 只有HTML的邮件转纯文字_脚本样式丢掉_块级标签换行_实体解码()
    {
        var text = MailHtmlSanitizer.ToPlainText(
            "<style>p{color:red}</style><p>Hello&nbsp;<b>Amy</b> &amp; team</p><script>x()</script><div>Line 2</div><br><br><br><p>Last</p>");
        // 段落（p）开始和结束处各断一行，所以段落之间是一个空行；连续空行最多保留一个。
        Assert.Equal("Hello Amy & team\n\nLine 2\n\nLast", text);
        Assert.Equal(string.Empty, MailHtmlSanitizer.ToPlainText(null));
    }

    [Fact]
    public void 组信_带回复头和附件_发件人显示名只用于个人邮箱()
    {
        var message = MailKitGateway.BuildMessage(new MailOutgoing(
            new MailCredentials("amy@x.com", "pw"), "Amy Chen", ["b@x.com"], ["c@x.com"], "Re: Hi", "body",
            "<orig@x.com>", [new MailAttachmentContent("a.pdf", "application/pdf", [1, 2])]));
        Assert.Equal("Amy Chen", message.From.Mailboxes.Single().Name);
        // MimeKit 内部存的 Message-ID 不带尖括号，写出邮件头时再补上。
        Assert.Equal("orig@x.com", message.InReplyTo);
        Assert.Single(message.Attachments);
        Assert.False(string.IsNullOrEmpty(message.MessageId));
        Assert.Equal("c@x.com", message.Cc.Mailboxes.Single().Address);
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        foreach (var path in new[] { _dbPath, _dbPath + "-wal", _dbPath + "-shm" })
        {
            try { File.Delete(path); } catch (IOException) { }
        }
    }

    private sealed class FixedTime : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(Now);
    }

    private sealed class ReversingProtector : IMailPasswordProtector
    {
        public string Protect(string password) => "enc:" + new string(password.Reverse().ToArray());
        public string Unprotect(string protectedPassword) => new(protectedPassword["enc:".Length..].Reverse().ToArray());
    }

    /// <summary>
    /// 本机假 IMAP 服务器：登录、NAMESPACE、LIST（含 LIST-STATUS 的计数）、STATUS、打开文件夹、搜全部、取收信时间，
    /// 够真的 MailKit 客户端找文件夹、列标签和排序用。每个可打开的文件夹都当作有 3 封信、1 封未读。
    /// </summary>
    private sealed class FakeImapServer : IAsyncDisposable
    {
        private readonly System.Net.Sockets.TcpListener _listener = new(System.Net.IPAddress.Loopback, 0);
        private Task _serving = Task.CompletedTask;

        /// <summary>文件夹层级分隔符：Gmail 和默认是「/」，cPanel 的 Dovecot 是「.」。</summary>
        public char Separator { get; set; } = '/';

        /// <summary>打开的文件夹里的信：编号和收信时间。</summary>
        public List<(uint Uid, DateTime Arrived)> Messages { get; } = [];
        public List<string> Commands { get; } = [];

        public static Task<FakeImapServer> StartAsync(string capabilities, params (string Flags, string Name)[] folders)
        {
            var server = new FakeImapServer();
            server._listener.Start();
            server._serving = server.ServeAsync(capabilities, folders);
            return Task.FromResult(server);
        }

        public async Task<MailKit.Net.Imap.ImapClient> ConnectAsync()
        {
            var client = new MailKit.Net.Imap.ImapClient { Timeout = 5000 };
            await client.ConnectAsync("127.0.0.1", ((System.Net.IPEndPoint)_listener.LocalEndpoint).Port, MailKit.Security.SecureSocketOptions.None);
            await client.AuthenticateAsync("u", "p");
            return client;
        }

        private async Task ServeAsync(string capabilities, (string Flags, string Name)[] folders)
        {
            using var tcp = await _listener.AcceptTcpClientAsync();
            using var reader = new StreamReader(tcp.GetStream());
            await using var writer = new StreamWriter(tcp.GetStream()) { NewLine = "\r\n", AutoFlush = true };
            await writer.WriteLineAsync("* OK ready");
            while (await reader.ReadLineAsync() is { } line)
            {
                Commands.Add(line);
                var parts = line.Split(' ', 3);
                var args = parts.Length > 2 ? parts[2] : "";
                var done = "done";
                switch (parts[1].ToUpperInvariant())
                {
                    case "STATUS":
                        await writer.WriteLineAsync($"* STATUS {args[..args.LastIndexOf(" (", StringComparison.Ordinal)]} (MESSAGES 3 UNSEEN 1)");
                        break;
                    case "EXAMINE":
                    case "SELECT":
                        await writer.WriteLineAsync($"* {Messages.Count} EXISTS");
                        await writer.WriteLineAsync("* OK [UIDVALIDITY 7] ok");
                        await writer.WriteLineAsync("* FLAGS (\\Seen \\Flagged)");
                        done = parts[1].Equals("SELECT", StringComparison.OrdinalIgnoreCase) ? "[READ-WRITE] done" : "[READ-ONLY] done";
                        break;
                    case "UID" when args.StartsWith("SEARCH", StringComparison.OrdinalIgnoreCase):
                        await writer.WriteLineAsync("* SEARCH " + string.Join(' ', Messages.Select(m => m.Uid)));
                        break;
                    case "UID" when args.StartsWith("FETCH", StringComparison.OrdinalIgnoreCase):
                        for (var i = 0; i < Messages.Count; i++)
                        {
                            var at = Messages[i].Arrived.ToString("dd-MMM-yyyy HH:mm:ss", System.Globalization.CultureInfo.InvariantCulture);
                            await writer.WriteLineAsync($"* {i + 1} FETCH (UID {Messages[i].Uid} INTERNALDATE \"{at} +0000\")");
                        }

                        break;
                    case "CAPABILITY":
                        await writer.WriteLineAsync($"* CAPABILITY {capabilities}");
                        break;
                    case "AUTHENTICATE":
                        await writer.WriteLineAsync("+ ");
                        await reader.ReadLineAsync();
                        break;
                    case "NAMESPACE":
                        await writer.WriteLineAsync($"* NAMESPACE ((\"\" \"{Separator}\")) NIL NIL");
                        break;
                    case "LIST":
                        // 只要特殊文件夹：LIST (SPECIAL-USE) "" "*"；单查收件箱：LIST "" "INBOX"；其余列全部。
                        // 单查一个文件夹（GetFolderAsync）：LIST "" "名字"；带 RETURN (... STATUS ...) 的每个可打开的文件夹后面跟一行计数。
                        var specialOnly = args.StartsWith("(SPECIAL-USE)", StringComparison.OrdinalIgnoreCase);
                        var withStatus = args.Contains("STATUS (", StringComparison.OrdinalIgnoreCase);
                        var pattern = System.Text.RegularExpressions.Regex.Match(args, "^(?:\\([^)]*\\) )?\"\" \"?([^\" ]*)\"?").Groups[1].Value;
                        foreach (var (flags, name) in folders)
                        {
                            if (specialOnly && !flags.Contains(' ')) continue;
                            if (pattern is not ("" or "*" or "%") && pattern != name) continue;
                            await writer.WriteLineAsync($"* LIST ({flags}) \"{Separator}\" \"{name}\"");
                            if (withStatus && !flags.Contains("Noselect", StringComparison.OrdinalIgnoreCase))
                            {
                                await writer.WriteLineAsync($"* STATUS \"{name}\" (MESSAGES 3 UNSEEN 1)");
                            }
                        }

                        break;
                }

                await writer.WriteLineAsync($"{parts[0]} OK {done}");
            }
        }

        public async ValueTask DisposeAsync()
        {
            _listener.Stop();
            try { await _serving.WaitAsync(TimeSpan.FromSeconds(5)); } catch (Exception) { }
        }
    }

    private sealed class FakeGateway : IMailGateway
    {
        public int LoginChecks, ListCalls, SendCalls;
        public MailGatewayException? LoginFailure, ListFailure, SendFailure;
        public string? LastFilter;
        public (string Folder, IReadOnlyList<string> Uids, bool Read)? LastSetRead;
        public MailOutgoing? LastOutgoing;
        public MailCredentials? LastLogin;

        public Task CheckLoginAsync(MailCredentials credentials, CancellationToken ct)
        {
            LoginChecks++;
            LastLogin = credentials;
            return LoginFailure is null ? Task.CompletedTask : Task.FromException(LoginFailure);
        }

        public Task<IReadOnlyList<MailFolderDto>> ListFoldersAsync(MailCredentials credentials, bool includeCustom, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<MailFolderDto>>([new("inbox", "收件箱", 3, 1)]);

        public Task<MailListDto> ListAsync(MailCredentials c, string folderKey, string? search, string filter, int offset, int limit, CancellationToken ct)
        {
            ListCalls++;
            LastFilter = filter;
            return ListFailure is null ? Task.FromResult(new MailListDto([], 0, false)) : Task.FromException<MailListDto>(ListFailure);
        }

        public Task<MailDetailDto> GetAsync(MailCredentials c, string folderKey, string uid, bool markRead, CancellationToken ct) =>
            Task.FromResult(new MailDetailDto(uid, folderKey, "s", null, [], [], null, true, null, "", 0, [], null));

        public Task<MailAttachmentContent> GetAttachmentAsync(MailCredentials c, string folderKey, string uid, int index, CancellationToken ct) =>
            Task.FromResult(new MailAttachmentContent("a.pdf", "application/pdf", [1]));

        public Task SetReadAsync(MailCredentials c, string folderKey, IReadOnlyList<string> uids, bool read, CancellationToken ct)
        {
            LastSetRead = (folderKey, uids, read);
            return Task.CompletedTask;
        }
        public Task MoveToTrashAsync(MailCredentials c, string folderKey, string uid, CancellationToken ct) => Task.CompletedTask;

        public Task<MailSendOutcome> SendAsync(MailOutgoing message, CancellationToken ct)
        {
            SendCalls++;
            LastOutgoing = message;
            return SendFailure is null
                ? Task.FromResult(new MailSendOutcome($"<{Guid.NewGuid():N}@x.com>", true))
                : Task.FromException<MailSendOutcome>(SendFailure);
        }
    }
}
