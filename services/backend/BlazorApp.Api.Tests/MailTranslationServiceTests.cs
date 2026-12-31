using System.Collections.Concurrent;
using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.Mail;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Chat.Translation;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 邮件中英翻译：谁能翻、发给 Claude 什么、英文信怎么拼、数字对不上怎么办、日志里没有邮件内容。
/// 假的 Claude 接口换在最底层，请求照样由官方 SDK 序列化，不连外网。邮件内容全是编的。
/// </summary>
public sealed partial class MailTranslationServiceTests : IDisposable
{
    private const string ApiKey = "sk-ant-test-0123456789";
    private const string StoreAddress = "kotara@example.com";

    private static readonly MailActor Mia = new("guid-mia", "mia", "Mia Chen", false, ["1042"], true, true);

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-mail-translate.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly FakeClaude _claude = new();
    private readonly LogCollector _logs = new();
    private readonly MailOptions _options = new()
    {
        Translation = new() { Enabled = true, ApiKey = ApiKey, Addresses = StoreAddress, AdminOnly = false },
    };
    private TranslationLimits _limits = new(1000, TimeProvider.System);

    public MailTranslationServiceTests()
    {
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString, DbType = DbType.Sqlite,
            IsAutoCloseConnection = false, InitKeyType = InitKeyType.Attribute,
        });
        // 只有测试库用 InitTables 建表；生产由迁移建表。
        _db.CodeFirst.InitTables<Store, MailAccount, MailAccountPreference>();
        _db.Insertable(new Store { StoreGUID = "g-1", StoreCode = "1042", StoreName = "Kotara" }).ExecuteCommand();
        _db.Insertable(new List<MailAccount>
        {
            Account("store", MailKinds.Store, StoreAddress, storeCode: "1042"),
            Account("other-store", MailKinds.Store, "other@example.com", storeCode: "1043"),
            Account("mine", MailKinds.Personal, "mia@example.com", owner: "guid-mia"),
        }).ExecuteCommand();
    }

    // ───────────────────────── 谁能翻 ─────────────────────────

    [Fact]
    public async Task 只有名单里的邮箱能翻_App靠canTranslate决定显不显示()
    {
        var accounts = new MailService(
            _db, new NoGateway(), new NoProtector(), Options.Create(_options), TimeProvider.System);
        var list = (await accounts.ListMyAccountsAsync(Mia, default)).Data!;
        Assert.Equal([("mine", false), ("store", true)], list.Select(a => (a.Id, a.CanTranslate)).OrderBy(a => a.Id));

        Assert.True((await ViewAsync("store")).Success);
        Assert.Equal(MailErrorCodes.TranslateNotAllowed, (await ViewAsync("mine")).ErrorCode);
        _options.Translation.Addresses = " Mia@Example.com , x@y.com";
        Assert.True((await ViewAsync("mine")).Success);
        _options.Translation.Addresses = "*";
        Assert.True((await ViewAsync("store")).Success);

        // 名单没填、没填密钥、总开关关着：谁都不能翻。
        foreach (var close in new Action<MailOptions.TranslationOptions>[]
        {
            translation => translation.Addresses = " ",
            translation => (translation.Addresses, translation.ApiKey) = ("*", ""),
            translation => (translation.ApiKey, translation.Enabled) = (ApiKey, false),
        })
        {
            close(_options.Translation);
            Assert.Equal(MailErrorCodes.TranslateNotAllowed, (await ViewAsync("store")).ErrorCode);
            Assert.Equal(MailErrorCodes.TranslateNotAllowed, (await WriteAsync("收到")).ErrorCode);
        }

        Assert.False(new MailOptions().Translation.Enabled);
    }

    [Fact]
    public async Task 不配就只给管理员用_邮箱不在名单里管理员也不行()
    {
        _options.Translation.AdminOnly = new MailOptions().Translation.AdminOnly;
        var boss = Mia with { IsAdmin = true, IsSuperAdmin = true };
        // 旧口径下的仓库经理：分店不受限，但不是管理员。
        var warehouse = Mia with { IsAdmin = true };
        var accounts = new MailService(
            _db, new NoGateway(), new NoProtector(), Options.Create(_options), TimeProvider.System);

        Assert.True((await ViewAsync("store", actor: boss)).Success);
        Assert.Equal(MailErrorCodes.TranslateNotAllowed, (await ViewAsync("mine", actor: boss)).ErrorCode);
        Assert.Contains((await accounts.ListMyAccountsAsync(boss, default)).Data!, a => a is { Id: "store", CanTranslate: true });
        foreach (var other in new[] { Mia, warehouse })
        {
            Assert.Equal(MailErrorCodes.TranslateNotAllowed, (await ViewAsync("store", actor: other)).ErrorCode);
            Assert.DoesNotContain((await accounts.ListMyAccountsAsync(other, default)).Data!, a => a.CanTranslate);
        }
    }

    [Theory]
    [InlineData("Admin", true)]
    [InlineData("管理员", true)]
    [InlineData("WarehouseManager", false)]
    [InlineData("StoreManager", false)]
    public async Task 接口按角色认管理员_分店不受限的仓库经理不算(string role, bool expected)
    {
        MailActor? seen = null;
        var mail = new Mock<IMailService>();
        mail.Setup(service => service.ListMyAccountsAsync(It.IsAny<MailActor>(), It.IsAny<CancellationToken>()))
            .Callback((MailActor actor, CancellationToken _) => seen = actor)
            .ReturnsAsync(ApiResponse<List<MailAccountDto>>.OK([]));
        var scope = new Mock<ICurrentUserManageableStoreScopeService>();
        scope.Setup(service => service.GetScopeAsync())
            .ReturnsAsync(new CurrentUserManageableStoreScope { IsAllowed = true, IsAdmin = true });
        var authorization = new Mock<IAuthorizationService>();
        authorization
            .Setup(service => service.AuthorizeAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<object?>(), It.IsAny<string>()))
            .ReturnsAsync(AuthorizationResult.Success());
        var controller = new MailController(
            mail.Object, Mock.Of<IMailTranslationService>(), Mock.Of<ICurrentUserService>(), scope.Object, authorization.Object)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Role, role)], "test")),
                },
            },
        };

        await controller.ListAccounts(default);
        Assert.Equal((true, expected), (seen!.IsAdmin, seen.IsSuperAdmin));
    }

    [Fact]
    public async Task 别人的邮箱当作不存在_不会去问Claude()
    {
        _options.Translation.Addresses = "*";
        var stranger = Mia with { UserGuid = "guid-x" };
        Assert.Equal(MailErrorCodes.NotFound, (await ViewAsync("other-store")).ErrorCode);
        Assert.Equal(MailErrorCodes.NotFound, (await ViewAsync("mine", actor: stranger)).ErrorCode);
        Assert.Equal(MailErrorCodes.NotFound, (await ViewAsync("store", actor: Mia with { CanUseStore = false })).ErrorCode);
        Assert.Equal(MailErrorCodes.NotFound, (await WriteAsync("收到", accountId: "other-store")).ErrorCode);
        Assert.Empty(_claude.Requests);
    }

    [Fact]
    public async Task 内容不对_太长_目标语言不对_直接拒绝()
    {
        foreach (var request in new MailTranslationRequest?[]
        {
            null,
            new() { Target = "fr", Text = "Hi" },
            new() { Target = "zh", Text = "  " },
            new() { Target = "zh", Text = new string('a', MailTranslationService.MaxTextLength + 1) },
            new() { Target = "zh", Text = "Hi", Subject = new string('a', MailTranslationService.MaxSubjectLength + 1) },
        })
        {
            Assert.Equal(MailErrorCodes.InvalidRequest, (await Service().TranslateAsync(Mia, "store", request, default)).ErrorCode);
        }

        Assert.Equal(MailErrorCodes.InvalidRequest, (await WriteAsync(new string('货', MailTranslationService.MaxDraftLength + 1))).ErrorCode);
        Assert.Empty(_claude.Requests);
    }

    // ───────────────────────── 看信 ─────────────────────────

    [Fact]
    public async Task 看信_货号网址电话账号不发出去_译文里照原样放回来()
    {
        _claude.Answer = _ => new { subject = "缺货进展 – PO 8841", translation = "[[1]] 缺货，请打 [[2]]，BSB [[3]]。" };
        var result = await ViewAsync(
            "store", "HB168 is on backorder. Please call 0412 345 678, BSB 062-000.", "Backorder update – PO 8841");

        Assert.Equal("缺货进展 – PO 8841", result.Data!.Subject);
        Assert.Equal("HB168 缺货，请打 0412 345 678，BSB 062-000。", result.Data.Text);
        Assert.Empty(result.Data.Missing);

        var request = Assert.Single(_claude.Requests);
        Assert.StartsWith("Translate into Simplified Chinese:\n<subject>Backorder update – PO 8841</subject>\n<email>\n", request.Prompt);
        Assert.Equal("claude-sonnet-5-5", request.Model);
        Assert.Contains("- 缺货 = out of stock", request.System);
        foreach (var secret in new[] { "HB168", "0412", "062-000", "Mia", StoreAddress, "Kotara" })
        {
            Assert.DoesNotContain(secret, request.Body);
        }
    }

    [Fact]
    public async Task 看信_少了数字自动重翻一次_还不对就说出少了哪个()
    {
        var answers = new Queue<string>(["可以退一笔抵扣额。", "可以退 190.80 的抵扣额。"]);
        _claude.Answer = _ => new { subject = "", translation = answers.Dequeue() };
        var fixedUp = await ViewAsync("store", "We can credit $190.80.");
        Assert.Equal(("可以退 190.80 的抵扣额。", 0), (fixedUp.Data!.Text, fixedUp.Data.Missing.Count));
        Assert.Equal(2, _claude.Requests.Count);

        _claude.Answer = _ => new { subject = "", translation = "可以退一笔抵扣额，请看。" };
        var flagged = await ViewAsync("store", "We can credit $190.80, see HB168.");
        Assert.Equal(["HB168", "$190.80"], flagged.Data!.Missing);
        Assert.Equal(4, _claude.Requests.Count);
    }

    [Fact]
    public async Task 只有货号和数字_不问Claude_原样返回()
    {
        var result = await ViewAsync("store", "HB168 x 24");
        // 「x」也是字母，会去翻；换成纯数字就不问了。
        Assert.True(result.Success);
        _claude.Requests.Clear();
        Assert.Equal("HB168 24", (await ViewAsync("store", "HB168 24")).Data!.Text);
        Assert.Empty(_claude.Requests);
    }

    // ───────────────────────── 写信 ─────────────────────────

    [Fact]
    public async Task 写信_称呼和结尾按Claude给的_名字和店名由程序拼()
    {
        _claude.Answer = _ => Letter("Hi Sophie,", "Please cancel the 2 cartons of [[1]].", "Kind regards,");
        var result = await WriteAsync("2 箱 NT-3307 取消", original: "Hi Mia,\nCall me on 0412 345 678 about NT-3307.\nSophie");

        Assert.Equal(
            "Hi Sophie,\n\nPlease cancel the 2 cartons of NT-3307.\n\nKind regards,\nMia Chen\nHot Bargain Kotara", result.Data!.Text);
        Assert.Equal((string.Empty, 0, 0), (result.Data.Subject, result.Data.Missing.Count, result.Data.Extra.Count));

        var request = Assert.Single(_claude.Requests);
        Assert.Equal(
            "<subject></subject>\n<notes>\n2 箱 [[1]] 取消\n</notes>\n"
            + "<original>\nHi Mia,\nCall me on [...] about [...].\nSophie\n</original>",
            request.Prompt);
        Assert.Contains("Never add apologies, thanks, promises", request.System);
        Assert.DoesNotContain("Mia Chen", request.Body);
    }

    [Fact]
    public async Task 写信_自己写了落款就用自己的_不出现两遍()
    {
        _claude.Answer = _ => Letter("Dear Priya Nair,", "Noted.", "Yours sincerely,", "Amy, Store Manager");
        Assert.Equal(
            "Dear Priya Nair,\n\nNoted.\n\nYours sincerely,\nAmy, Store Manager", (await WriteAsync("收到。艾米，店长")).Data!.Text);
    }

    [Fact]
    public async Task 写信_没有称呼和结尾时补上默认的_中文名不落进英文信_个人邮箱只写公司名()
    {
        _options.Translation.Addresses = "*";
        _claude.Answer = _ => Letter("", "Noted.", "");
        var chineseName = Mia with { DisplayName = "陈美" };
        Assert.Equal("Hi,\n\nNoted.\n\nKind regards,\nHot Bargain Kotara", (await WriteAsync("收到", actor: chineseName)).Data!.Text);
        Assert.Equal("Hi,\n\nNoted.\n\nKind regards,\nMia Chen\nHot Bargain", (await WriteAsync("收到", accountId: "mine")).Data!.Text);

        // 分店名里已经带了品牌，不写两遍。
        await _db.Updateable<Store>().SetColumns(s => s.StoreName == "Hot Bargain Kotara").Where(s => s.StoreCode == "1042").ExecuteCommandAsync();
        Assert.EndsWith("\nMia Chen\nHot Bargain Kotara", (await WriteAsync("收到")).Data!.Text);
    }

    [Fact]
    public async Task 写信_英文里多出中文没写的数字_要说出来()
    {
        _claude.Answer = _ => Letter("Hi Sophie,", "Please credit $190.80 by 5 pm.", "Kind regards,");
        var result = await WriteAsync("请退款，下午 5 点前", original: "We can credit $190.80.\nSophie");
        Assert.Equal(["$190.80"], result.Data!.Extra);
        Assert.Empty(result.Data.Missing);
        Assert.Equal(2, _claude.Requests.Count);
    }

    [Fact]
    public async Task 新写的信_主题一起翻_没有原信()
    {
        _claude.Answer = _ => Letter("Hi,", "The roller door is stuck.", "Kind regards,", subject: "Back roller door broken");
        var result = await WriteAsync("卷帘门卡住了", subject: "后门卷帘门坏了");
        Assert.Equal("Back roller door broken", result.Data!.Subject);
        Assert.Contains("<subject>后门卷帘门坏了</subject>", _claude.Requests.Single().Prompt);
        Assert.EndsWith("<original></original>", _claude.Requests.Single().Prompt);
    }

    // ───────────────────────── 没翻成、限次数、日志 ─────────────────────────

    [Fact]
    public async Task 对方太忙再试一次_密钥不对不再试_格式不对算没翻成()
    {
        _claude.Statuses = new([HttpStatusCode.TooManyRequests]);
        Assert.True((await ViewAsync("store")).Success);
        Assert.Equal(2, _claude.Requests.Count);

        _claude.Requests.Clear();
        _claude.Statuses = new([HttpStatusCode.Unauthorized]);
        Assert.Equal(MailErrorCodes.TranslateFailed, (await ViewAsync("store")).ErrorCode);
        Assert.Single(_claude.Requests);

        // 多出没见过的代号：两次都这样就算没翻成，不把 [[9]] 给人看。
        _claude.Answer = _ => new { subject = "", translation = "看 [[9]]" };
        Assert.Equal(MailErrorCodes.TranslateFailed, (await ViewAsync("store")).ErrorCode);
        _claude.Answer = _ => new { translation = "少了一栏" };
        Assert.Equal(MailErrorCodes.TranslateFailed, (await ViewAsync("store")).ErrorCode);
    }

    [Fact]
    public async Task App走开了就停下_不当成没翻成()
    {
        using var leave = new CancellationTokenSource();
        _claude.OnSend = () => leave.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            Service().TranslateAsync(Mia, "store", new() { Target = "zh", Text = "Hi there" }, leave.Token));
        Assert.Contains("已取消", _logs.Text);
    }

    [Fact]
    public async Task 点得太快_次数用完_各有各的提示()
    {
        _limits = new TranslationLimits(TranslationLimits.ViewsPerMinute + 1, TimeProvider.System);
        var service = Service();
        for (var i = 0; i < TranslationLimits.ViewsPerMinute; i++) Assert.True((await ViewAsync("store", service: service)).Success);
        Assert.Equal(MailErrorCodes.RateLimited, (await ViewAsync("store", service: service)).ErrorCode);
        // 写信的快慢另算，但每天的总数一起算。
        Assert.True((await WriteAsync("收到", service: service)).Success);
        Assert.Equal(MailErrorCodes.TranslateLimit, (await WriteAsync("收到", service: service)).ErrorCode);
    }

    [Fact]
    public async Task 日志里没有原文_译文_主题_数字_密钥_也没有Claude的报错正文()
    {
        _claude.Answer = _ => new { subject = "机密主题译文", translation = "机密译文" };
        await ViewAsync("store", "Secret letter about $777.", "Secret subject");
        _claude.Answer = _ => Letter("Hi Sophie,", "Secret reply 888", "Regards,");
        await WriteAsync("机密中文 999", original: "Original secret", subject: "机密主题");
        _claude.Statuses = new([HttpStatusCode.BadRequest]);
        await ViewAsync("store", "Secret letter", "Secret subject");

        Assert.Contains("处数字对不上", _logs.Text);
        Assert.Contains("Claude 返回 HTTP 400", _logs.Text);
        Assert.Contains("guid-mia", _logs.Text);
        foreach (var leak in new[] { "ecret", "机密", "777", "888", "999", "Sophie", ApiKey, StoreAddress, "Mia Chen" })
        {
            Assert.DoesNotContain(leak, _logs.Text);
        }
    }

    /// <summary>Program.cs 用 AddHttpClient 注册它，要能只凭公开的构造函数和一个 HttpClient 建出来。</summary>
    [Fact]
    public void 能由依赖注入建出来() =>
        Assert.NotNull(Microsoft.Extensions.DependencyInjection.ActivatorUtilities.CreateFactory<MailTranslationService>([typeof(HttpClient)]));

    [Fact]
    public void 错误码对应的HTTP状态()
    {
        Assert.Equal(403, MailController.MapStatusCode(MailErrorCodes.TranslateNotAllowed));
        Assert.Equal(429, MailController.MapStatusCode(MailErrorCodes.TranslateLimit));
        Assert.Equal(502, MailController.MapStatusCode(MailErrorCodes.TranslateFailed));
    }

    // ───────────────────────── 数字核对 ─────────────────────────

    [Theory]
    [InlineData("delivery on Thursday 17 December before 2 pm", "12 月 17 日星期四下午 2 点前送到")]
    [InlineData("Total $1,250.00 for 24 cartons", "24 箱一共 1250 元")]
    [InlineData("We open at 14:00 and close at 5.30pm", "下午 2 点开门，17:30 关门")]
    [InlineData("8:30 am", "早上 8 点半")]
    [InlineData("Due 16/12/26", "2026 年 12 月 16 日到期")]
    [InlineData("3 million units, 30,000 pallets", "300 万件，3 万托盘")]
    [InlineData("10% off", "打 9 折")]
    [InlineData("下午3点送 2 箱", "Deliver two cartons at 3 pm")]
    [InlineData("75折，3块5 一个", "25% off, $3.50 each")]
    [InlineData("买 2，300 个装一箱", "Buy 2, 300 per carton")]
    [InlineData("12月17号", "17 December")]
    [InlineData("还差 2 箱半", "We are still 2.5 cartons short")]
    [InlineData("打 9 折", "10% off")]
    [InlineData("下午 2 点到", "Arriving at 14:00")]
    [InlineData("A4 paper, 2nd floor", "A4 纸，二楼")]
    public void 写法不同意思一样_不算错(string from, string to) => Assert.Empty(MailNumberCheck.NotIn(from, to));

    [Theory]
    [InlineData("credit of $190.80 on 24 cartons", "24 箱退一笔抵扣额", "$190.80")]
    [InlineData("by 5 pm, 17 December", "12 月 18 日下午 5 点前", "17")]
    [InlineData("24 箱，每箱 12 个", "24 cartons of 20", "12")]
    [InlineData("$19.80", "$190.80", "$19.80")]
    public void 少了或写错了_说出是哪个(string from, string to, string expected) =>
        Assert.Equal([expected], MailNumberCheck.NotIn(from, to));

    [Theory]
    [InlineData("两箱半，三块五一个，一千二的货", "2.5 cartons at $3.50 each, $1,200 in total")]
    [InlineData("后天下午三点一刻", "3:15 pm the day after tomorrow")]
    [InlineData("三百二十五块，一万两千件", "$325 and 12,000 units")]
    [InlineData("十二月二十号", "20 December")]
    [InlineData("二零二六年", "2026")]
    public void 中文用汉字写的数_英文写成数字不算多出来(string notes, string english) =>
        Assert.Empty(MailNumberCheck.NotIn(english, notes));

    // ───────────────────────── 准备 ─────────────────────────

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        foreach (var path in new[] { _dbPath, _dbPath + "-wal", _dbPath + "-shm" })
        {
            try { File.Delete(path); } catch (IOException) { }
        }
    }

    private MailTranslationService Service() =>
        new(_db, new HttpClient(_claude), Options.Create(_options), _limits, _logs);

    private Task<ApiResponse<MailTranslationDto>> ViewAsync(
        string accountId, string text = "See you soon", string? subject = null, MailActor? actor = null, MailTranslationService? service = null) =>
        (service ?? Service()).TranslateAsync(
            actor ?? Mia, accountId, new MailTranslationRequest { Target = "zh", Text = text, Subject = subject }, default);

    private Task<ApiResponse<MailDraftTranslationDto>> WriteAsync(
        string text, string? original = null, string? subject = null, string accountId = "store", MailActor? actor = null,
        MailTranslationService? service = null) =>
        (service ?? Service()).TranslateDraftAsync(
            actor ?? Mia, accountId, new MailDraftTranslationRequest { Text = text, Original = original, Subject = subject }, default);

    private static object Letter(string greeting, string body, string closing, string signature = "", string subject = "") =>
        new { subject, greeting, body, closing, signature };

    private static MailAccount Account(string id, string kind, string address, string? storeCode = null, string? owner = null) => new()
    {
        Id = id, Kind = kind, Address = address, StoreCode = storeCode, OwnerUserGuid = owner, EncryptedPassword = "x",
        Status = MailAccountStatuses.Active, CreatedBy = "t", UpdatedBy = "t",
    };

    private sealed record ClaudeCall(string Body, string Model, string System, string Prompt);

    /// <summary>假的 Claude 接口。默认按要求的栏目随便填一句。</summary>
    private sealed class FakeClaude : HttpMessageHandler
    {
        // 中文不转成 \uXXXX：不然内容漏出去时，按原文去搜是搜不到的。
        private static readonly JsonSerializerOptions PlainText = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

        public List<ClaudeCall> Requests { get; } = [];
        public Func<string, object>? Answer { get; set; }
        public Queue<HttpStatusCode> Statuses { get; set; } = new();
        public Action? OnSend { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = JsonSerializer.Deserialize<JsonElement>(await request.Content!.ReadAsStringAsync(cancellationToken));
            Assert.Equal(ApiKey, request.Headers.GetValues("x-api-key").Single());
            var content = body.GetProperty("messages")[0].GetProperty("content");
            var prompt = content.ValueKind == JsonValueKind.String ? content.GetString()! : content[0].GetProperty("text").GetString()!;
            Requests.Add(new(
                JsonSerializer.Serialize(body, PlainText), body.GetProperty("model").GetString()!,
                body.GetProperty("system")[0].GetProperty("text").GetString()!, prompt));
            OnSend?.Invoke();
            cancellationToken.ThrowIfCancellationRequested();
            if (Statuses.TryDequeue(out var status))
            {
                return Json(status, new { type = "error", error = new { type = "invalid_request_error", message = prompt } });
            }

            var answer = Answer?.Invoke(prompt) ?? (prompt.Contains("<notes>")
                ? Letter("Hi,", "Noted.", "Kind regards,")
                : new { subject = "", translation = "回头见" });
            return Json(HttpStatusCode.OK, new
            {
                id = "msg_1", type = "message", role = "assistant", model = "claude-sonnet-5-5",
                content = new[] { new { type = "text", text = JsonSerializer.Serialize(answer, PlainText) } },
                stop_reason = "end_turn", stop_sequence = (string?)null,
                usage = new { input_tokens = 10, output_tokens = 5 },
            });
        }

        private static HttpResponseMessage Json(HttpStatusCode status, object body) =>
            new(status) { Content = new StringContent(JsonSerializer.Serialize(body, PlainText), Encoding.UTF8, "application/json") };
    }

    private sealed class LogCollector : ILogger<MailTranslationService>
    {
        private readonly ConcurrentQueue<string> _lines = new();

        public string Text => string.Join('\n', _lines);

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            _lines.Enqueue($"{formatter(state, exception)} {exception}");
    }

    private sealed class NoProtector : IMailPasswordProtector
    {
        public string Protect(string password) => throw new NotSupportedException();
        public string Unprotect(string protectedPassword) => throw new NotSupportedException();
    }

    /// <summary>这里不该去连邮件服务器。</summary>
    private sealed class NoGateway : IMailGateway
    {
        public Task CheckLoginAsync(MailCredentials c, CancellationToken ct) => throw new NotSupportedException();
        public Task<IReadOnlyList<MailFolderDto>> ListFoldersAsync(MailCredentials c, bool includeCustom, CancellationToken ct) => throw new NotSupportedException();
        public Task<MailListDto> ListAsync(MailCredentials c, string folderKey, string? search, string filter, int offset, int limit, CancellationToken ct) => throw new NotSupportedException();
        public Task<MailDetailDto> GetAsync(MailCredentials c, string folderKey, string uid, bool markRead, CancellationToken ct) => throw new NotSupportedException();
        public Task<MailAttachmentContent> GetAttachmentAsync(MailCredentials c, string folderKey, string uid, int index, CancellationToken ct) => throw new NotSupportedException();
        public Task SetReadAsync(MailCredentials c, string folderKey, IReadOnlyList<string> uids, bool read, CancellationToken ct) => throw new NotSupportedException();
        public Task MoveToTrashAsync(MailCredentials c, string folderKey, string uid, CancellationToken ct) => throw new NotSupportedException();
        public Task<MailSendOutcome> SendAsync(MailOutgoing message, CancellationToken ct) => throw new NotSupportedException();
    }
}
