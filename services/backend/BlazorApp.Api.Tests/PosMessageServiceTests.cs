using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.PosMessages;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 收银屏消息（员工 App 管理侧）服务（SQLite，主库与 POSM 库各一个文件，与生产两库分离一致）：
/// 分店越权、设备校验、幂等发送、截止时间、状态与计数推导、撤回、图片校验、列表筛选与分页。
/// 固定时钟 2026-12-09 03:00 UTC = 悉尼夏令时 14:00（UTC+11），S001 在悉尼、S002 在布里斯班（UTC+10）。
/// </summary>
public sealed class PosMessageServiceTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 9, 3, 0, 0, DateTimeKind.Utc);

    private readonly string _mainDbPath;
    private readonly string _posmDbPath;
    private readonly SqliteConnection _mainConnection;
    private readonly SqliteConnection _posmConnection;
    private readonly SqlSugarClient _mainDb;
    private readonly SqlSugarClient _posmDb;
    private readonly MutableTime _time = new(Now);
    private readonly FakeStorage _storage;
    private int _requestSequence;

    private static readonly PosMessageActor Admin = new("guid-admin", "admin", "Head Office", true, [], true);

    private static PosMessageActor Manager(params string[] stores) =>
        new("guid-manager", "manager", "Amy Chen", false, stores, true);

    public PosMessageServiceTests()
    {
        _mainDbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-pos-messages-main.db");
        _posmDbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-pos-messages-posm.db");
        _mainConnection = new SqliteConnection($"Data Source={_mainDbPath}");
        _posmConnection = new SqliteConnection($"Data Source={_posmDbPath}");
        _mainConnection.Open();
        _posmConnection.Open();
        _mainDb = CreateClient(_mainConnection.ConnectionString);
        _posmDb = CreateClient(_posmConnection.ConnectionString);
        // 只有测试库用 InitTables 建表；生产由迁移 20261209.001-pos-screen-message 建表，实体不进任何 InitTables。
        _mainDb.CodeFirst.InitTables<Store, PosScreenMessage, PosScreenMessageDevice>();
        _mainDb.CodeFirst.InitTables<PosScreenMessageImage, PosScreenMessageReceipt, PosScreenMessageClient>();
        // 与生产一致的幂等唯一索引。
        _mainDb.Ado.ExecuteCommand(
            "CREATE UNIQUE INDEX UX_PosScreenMessage_ClientRequestId ON PosScreenMessage (ClientRequestId) WHERE ClientRequestId IS NOT NULL");
        _posmDb.CodeFirst.InitTables<POSM_设备注册信息表>();
        _mainDb.Insertable(new List<Store>
        {
            new() { StoreGUID = "g-1", StoreCode = "S001", StoreName = "一号店", TimeZoneId = "Australia/Sydney" },
            new() { StoreGUID = "g-2", StoreCode = "S002", StoreName = "二号店", TimeZoneId = "Australia/Brisbane" },
            new() { StoreGUID = "g-3", StoreCode = "S003", StoreName = "三号店", TimeZoneId = "Australia/Sydney" },
        }).ExecuteCommand();
        _storage = new FakeStorage(_time);
    }

    private PosMessageService CreateService() =>
        new(_mainDb, _posmDb, _storage, _time, NullLogger<PosMessageService>.Instance);

    private SendPosMessageRequest Request(
        string storeCode = "S001",
        string body = "今天下班前把促销牌换掉",
        string ackMode = PosMessageAckModes.Any,
        string expiry = PosMessageExpiries.Today,
        string[]? deviceCodes = null,
        string[]? imageIds = null,
        string? clientRequestId = null) =>
        new()
        {
            ClientRequestId = clientRequestId ?? $"req-{++_requestSequence:D4}",
            StoreCode = storeCode,
            TargetAllDevices = deviceCodes is null,
            DeviceCodes = deviceCodes?.ToList(),
            Body = body,
            AckMode = ackMode,
            Expiry = expiry,
            ImageIds = imageIds?.ToList(),
        };

    /// <summary>S001 三台收银设备：Windows、安卓平板、iPad。</summary>
    private async Task SeedThreeDevicesAsync()
    {
        await SeedDeviceAsync("POS_S001_0001", "S001", "Windows");
        await SeedDeviceAsync("POS_S001_0002", "S001", "AndroidTablet");
        await SeedDeviceAsync("POS_S001_0003", "S001", "iPadOS");
    }

    // ───────────────────────── 分店范围 ─────────────────────────

    [Fact]
    public async Task 店长只能操作自己关联的分店_越权一律403_不存在的分店404()
    {
        await SeedThreeDevicesAsync();
        await SeedDeviceAsync("POS_S002_0001", "S002", "Windows");
        var service = CreateService();
        var manager = Manager("S001");
        var other = (await service.SendAsync(Admin, Request("S002"), default)).Data!;
        var own = (await service.SendAsync(Admin, Request("S001"), default)).Data!;

        Assert.Equal(["S001"], (await service.ListStoresAsync(manager, default)).Data!.Select(item => item.StoreCode));
        Assert.Equal(["S001", "S002", "S003"], (await service.ListStoresAsync(Admin, default)).Data!.Select(item => item.StoreCode));

        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.ListDevicesAsync(manager, "S002", default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.SendAsync(manager, Request("S002"), default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.GetAsync(manager, other.Id, default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.RevokeAsync(manager, other.Id, default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.ListAsync(manager, null, "S002", 1, 20, default)).ErrorCode);
        // 越权的分店不去探测它是否存在。
        Assert.Equal(PosMessageErrorCodes.Forbidden, (await service.ListDevicesAsync(manager, "NOPE", default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.NotFound, (await service.ListDevicesAsync(Admin, "NOPE", default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.NotFound, (await service.GetAsync(Admin, "no-such-message", default)).ErrorCode);
        Assert.Equal(PosMessageErrorCodes.InvalidRequest, (await service.ListDevicesAsync(Admin, " ", default)).ErrorCode);

        // 被拒绝的发送和撤回没有留下任何改动。
        Assert.Equal(2, await _mainDb.Queryable<PosScreenMessage>().CountAsync());
        Assert.Null((await service.GetAsync(Admin, other.Id, default)).Data!.RevokedAtUtc);

        // 列表：店长只看到自己分店的；管理员看到全部；没有关联分店的账号拿到空列表而不是报错。
        Assert.Equal([own.Id], (await service.ListAsync(manager, null, null, 1, 20, default)).Data!.Items.Select(item => item.Id));
        Assert.Equal(2, (await service.ListAsync(Admin, null, null, 1, 20, default)).Data!.Total);
        var nobody = await service.ListAsync(Manager(), null, null, 1, 20, default);
        Assert.True(nobody.Success);
        Assert.Empty(nobody.Data!.Items);
        Assert.Empty((await service.ListStoresAsync(Manager(), default)).Data!);
    }

    // ───────────────────────── 设备列表 ─────────────────────────

    [Fact]
    public async Task 设备列表_只含收银设备_在线看心跳_离线不显示收银员_七天内轮询过才算支持()
    {
        await SeedDeviceAsync("POS_S001_0001", "S001", "Windows", online: true, heartbeat: Now.AddSeconds(-10), cashier: "Amy", version: "1.0.121");
        // 在线标记还是 true，但心跳早就停了（断电）：按离线算，也不显示收银员。
        await SeedDeviceAsync("POS_S001_0002", "S001", "AndroidTablet", online: true, heartbeat: Now.AddHours(-3), cashier: "Bob");
        await SeedDeviceAsync("POS_S001_0003", "S001", "iPadOS");
        // 下面四台都不是收银设备：手持机、员工 App（同一张登记表，iPad 上系统也是 iPadOS）、已停用、别的分店。
        await SeedDeviceAsync("PDA_S001_0009", "S001", "Android");
        await SeedDeviceAsync("APP_S001_0010", "S001", "iPadOS", deviceType: "Mobile");
        await SeedDeviceAsync("POS_S001_0011", "S001", "Windows", status: 0);
        await SeedDeviceAsync("POS_S002_0001", "S002", "Windows");
        await SeedClientAsync("POS_S001_0001", "S001", Now.AddMinutes(-1), "1.0.121");
        await SeedClientAsync("POS_S001_0002", "S001", Now.AddDays(-8), "1.0.100");
        var service = CreateService();

        var devices = (await service.ListDevicesAsync(Manager("S001"), "S001", default)).Data!;

        Assert.Equal(["POS_S001_0001", "POS_S001_0002", "POS_S001_0003"], devices.Select(item => item.DeviceCode));
        var windows = devices[0];
        Assert.Equal("Windows", windows.DeviceSystem);
        Assert.True(windows.IsOnline);
        Assert.Equal("Amy", windows.CurrentCashierName);
        Assert.Equal("1.0.121", windows.AppVersion);
        Assert.True(windows.Supported);
        Assert.Equal(DateTimeKind.Utc, windows.LastHeartbeatAt!.Value.Kind);
        var tablet = devices[1];
        Assert.False(tablet.IsOnline);
        Assert.Null(tablet.CurrentCashierName);
        // 登记表没有版本时退回收银程序轮询时上报的版本；8 天前轮询过不算支持。
        Assert.Equal("1.0.100", tablet.AppVersion);
        Assert.False(tablet.Supported);
        var ipad = devices[2];
        Assert.Equal("iPadOS", ipad.DeviceSystem);
        Assert.False(ipad.IsOnline);
        Assert.Null(ipad.LastHeartbeatAt);
        Assert.Null(ipad.AppVersion);
        Assert.False(ipad.Supported);
    }

    [Fact]
    public void 可为空的字段值为null时仍然输出_不受全局省略null设置影响()
    {
        // 与 Program.cs 的全局 JSON 设置相同：camelCase + 省略 null。
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        };

        var device = JsonSerializer.Serialize(new PosMessageDeviceDto { DeviceCode = "POS_S001_0001" }, options);
        var detail = JsonSerializer.Serialize(
            new PosMessageDetailDto
            {
                Images = [new PosMessageImageDto { Id = "i" }],
                Receipts = [new PosMessageReceiptDto { DeviceCode = "POS_S001_0001" }],
            },
            options);

        Assert.Contains("\"lastHeartbeatAt\":null", device);
        Assert.Contains("\"currentCashierName\":null", device);
        Assert.Contains("\"appVersion\":null", device);
        Assert.Contains("\"revokedAtUtc\":null", detail);
        Assert.Contains("\"width\":null", detail);
        Assert.Contains("\"deviceSystem\":null", detail);
        Assert.Contains("\"deliveredAtUtc\":null", detail);
        Assert.Contains("\"ackedAtUtc\":null", detail);
        Assert.Contains("\"ackedByCashierName\":null", detail);
        Assert.Contains("\"canRevoke\":false", detail);
    }

    // ───────────────────────── 发送：校验 ─────────────────────────

    [Fact]
    public async Task 发送_内容_确认方式_时长_幂等键不合法一律400_且不落库()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();

        var results = new[]
        {
            await service.SendAsync(Admin, null, default),
            await service.SendAsync(Admin, Request(clientRequestId: " "), default),
            await service.SendAsync(Admin, Request(clientRequestId: "has space"), default),
            await service.SendAsync(Admin, Request(clientRequestId: new string('a', 65)), default),
            await service.SendAsync(Admin, Request(body: "   "), default),
            await service.SendAsync(Admin, Request(body: new string('字', 301)), default),
            await service.SendAsync(Admin, Request(ackMode: "all"), default),
            await service.SendAsync(Admin, Request(expiry: "forever"), default),
            await service.SendAsync(Admin, Request(storeCode: ""), default),
            await service.SendAsync(Admin, Request(imageIds: ["a", "b", "c", "d"]), default),
            await service.SendAsync(Admin, Request(imageIds: ["a", "a"]), default),
        };

        Assert.All(results, result =>
        {
            Assert.False(result.Success);
            Assert.Equal(PosMessageErrorCodes.InvalidRequest, result.ErrorCode);
        });
        Assert.Equal(0, await _mainDb.Queryable<PosScreenMessage>().CountAsync());

        // 正好 300 个字可以发；首尾空白不算字数，也不存。
        var longest = await service.SendAsync(Admin, Request(body: $"  {new string('字', 300)}\n"), default);
        Assert.True(longest.Success, longest.Message);
        Assert.Equal(new string('字', 300), longest.Data!.Body);
    }

    [Fact]
    public async Task 发送_指定设备必须都是该店的收银设备_手持机_别的店_停用设备都拒绝()
    {
        await SeedThreeDevicesAsync();
        await SeedDeviceAsync("PDA_S001_0009", "S001", "Android");
        await SeedDeviceAsync("POS_S001_0011", "S001", "Windows", status: 0);
        await SeedDeviceAsync("POS_S002_0001", "S002", "Windows");
        var service = CreateService();

        var none = await service.SendAsync(Admin, Request(deviceCodes: []), default);
        var tooMany = await service.SendAsync(
            Admin,
            Request(deviceCodes: Enumerable.Range(1, 51).Select(index => $"POS_S001_{index:D4}").ToArray()),
            default);
        var handheld = await service.SendAsync(Admin, Request(deviceCodes: ["POS_S001_0001", "PDA_S001_0009"]), default);
        var disabled = await service.SendAsync(Admin, Request(deviceCodes: ["POS_S001_0011"]), default);
        var otherStore = await service.SendAsync(Admin, Request(deviceCodes: ["POS_S002_0001"]), default);
        var unknown = await service.SendAsync(Admin, Request(deviceCodes: ["POS_S001_9999"]), default);
        // S003 一台收银设备都没有：发给全部设备也拒绝，免得发出一条谁也收不到的消息。
        var emptyStore = await service.SendAsync(Admin, Request("S003"), default);

        Assert.All(
            new[] { none, tooMany, handheld, disabled, otherStore, unknown, emptyStore },
            result => Assert.Equal(PosMessageErrorCodes.InvalidRequest, result.ErrorCode));
        Assert.Equal(0, await _mainDb.Queryable<PosScreenMessage>().CountAsync());
        Assert.Equal(0, await _mainDb.Queryable<PosScreenMessageDevice>().CountAsync());

        // 合法的：大小写、空白、重复都规整成登记表里的编号。
        var sent = await service.SendAsync(
            Admin,
            Request(deviceCodes: [" pos_s001_0002 ", "POS_S001_0001", "POS_S001_0002"]),
            default);
        Assert.True(sent.Success, sent.Message);
        Assert.False(sent.Data!.TargetAllDevices);
        Assert.Equal(["POS_S001_0001", "POS_S001_0002"], sent.Data.DeviceCodes);
        Assert.Equal(2, sent.Data.Counts.Total);
        Assert.Equal(
            ["POS_S001_0001", "POS_S001_0002"],
            (await _mainDb.Queryable<PosScreenMessageDevice>().ToListAsync()).Select(item => item.DeviceCode).Order());
    }

    [Fact]
    public async Task 发送_成功后落库_发送人取显示名_全店消息不存设备行()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var request = Request(ackMode: PosMessageAckModes.Each);
        request.IsUrgent = true;

        var sent = (await service.SendAsync(Manager("S001"), request, default)).Data!;

        var row = await _mainDb.Queryable<PosScreenMessage>().SingleAsync();
        Assert.Equal(sent.Id, row.Id);
        Assert.Equal("S001", row.StoreCode);
        Assert.True(row.TargetAllDevices);
        Assert.True(row.IsUrgent);
        Assert.Equal(PosMessageAckModes.Each, row.AckMode);
        Assert.Equal("guid-manager", row.SenderUserId);
        Assert.Equal("Amy Chen", row.SenderName);
        Assert.Equal(Now, row.CreatedAtUtc);
        Assert.Null(row.RevokedAtUtc);
        Assert.Equal(0, await _mainDb.Queryable<PosScreenMessageDevice>().CountAsync());

        Assert.Equal("一号店", sent.StoreName);
        Assert.Empty(sent.DeviceCodes);
        Assert.Equal(PosMessageStatuses.Active, sent.Status);
        Assert.True(sent.CanRevoke);
        Assert.Equal(DateTimeKind.Utc, sent.CreatedAtUtc.Kind);
        Assert.Equal(DateTimeKind.Utc, sent.ExpiresAtUtc.Kind);
        Assert.Equal(new PosMessageCountsDto { Total = 3, Undelivered = 3 }, sent.Counts, new CountsComparer());
        Assert.All(sent.Receipts, item => Assert.Equal(PosMessageReceiptStates.Undelivered, item.State));
    }

    // ───────────────────────── 发送：幂等 ─────────────────────────

    [Fact]
    public async Task 发送_同一个clientRequestId重复提交返回同一条_不重复落库_别人用过的键被拒绝()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var manager = Manager("S001");

        var first = await service.SendAsync(manager, Request(clientRequestId: "req-same", body: "第一次"), default);
        _time.Now = Now.AddMinutes(5);
        // 重试时内容即使不一样也不再校验、不再新建：返回第一次发出的那条。
        var retry = await service.SendAsync(manager, Request(clientRequestId: "req-same", body: "", ackMode: "bad"), default);
        var stolen = await service.SendAsync(Admin, Request(clientRequestId: "req-same"), default);

        Assert.True(first.Success, first.Message);
        Assert.True(retry.Success, retry.Message);
        Assert.Equal(first.Data!.Id, retry.Data!.Id);
        Assert.Equal("第一次", retry.Data.Body);
        Assert.Equal(first.Data.CreatedAtUtc, retry.Data.CreatedAtUtc);
        Assert.Equal(first.Data.ExpiresAtUtc, retry.Data.ExpiresAtUtc);
        Assert.Equal(PosMessageErrorCodes.InvalidRequest, stolen.ErrorCode);
        Assert.Equal(1, await _mainDb.Queryable<PosScreenMessage>().CountAsync());
    }

    // ───────────────────────── 截止时间 ─────────────────────────

    [Fact]
    public async Task 截止时间_today按分店当地时间_24小时_撤回前一直显示封顶七天()
    {
        await SeedThreeDevicesAsync();
        await SeedDeviceAsync("POS_S002_0001", "S002", "Windows");
        var service = CreateService();

        var sydney = (await service.SendAsync(Admin, Request("S001", expiry: PosMessageExpiries.Today), default)).Data!;
        var brisbane = (await service.SendAsync(Admin, Request("S002", expiry: PosMessageExpiries.Today), default)).Data!;
        var day = (await service.SendAsync(Admin, Request(expiry: PosMessageExpiries.Hours24), default)).Data!;
        var untilRevoked = (await service.SendAsync(Admin, Request(expiry: PosMessageExpiries.UntilRevoked), default)).Data!;

        // 悉尼夏令时 UTC+11：当地 12-09 23:59:59 = 12:59:59 UTC；布里斯班 UTC+10：13:59:59 UTC。
        Assert.Equal(new DateTime(2026, 12, 9, 12, 59, 59, DateTimeKind.Utc), sydney.ExpiresAtUtc);
        Assert.Equal(new DateTime(2026, 12, 9, 13, 59, 59, DateTimeKind.Utc), brisbane.ExpiresAtUtc);
        Assert.Equal(Now.AddHours(24), day.ExpiresAtUtc);
        Assert.Equal(Now.AddDays(7), untilRevoked.ExpiresAtUtc);
    }

    [Fact]
    public void 截止时间规则_当地日期与UTC日期不同也按当地算_卡在最后一秒算到第二天_冬令时偏移不同()
    {
        var sydney = TimeZoneInfo.FindSystemTimeZoneById("Australia/Sydney");

        // UTC 还是 12-09 的 20:00，悉尼已经是 12-10 07:00：今天结束 = 12-10 23:59:59 当地 = 12-10 12:59:59 UTC。
        Assert.Equal(
            new DateTime(2026, 12, 10, 12, 59, 59, DateTimeKind.Utc),
            PosMessageRules.ComputeExpiresAtUtc("today", new DateTime(2026, 12, 9, 20, 0, 0, DateTimeKind.Utc), sydney));
        // 当地 23:59:58 发：还剩 1 秒。
        Assert.Equal(
            new DateTime(2026, 12, 9, 12, 59, 59, DateTimeKind.Utc),
            PosMessageRules.ComputeExpiresAtUtc("today", new DateTime(2026, 12, 9, 12, 59, 58, DateTimeKind.Utc), sydney));
        // 当地 23:59:59 整发：不能发出一条一出生就过期的消息，算到第二天结束。
        Assert.Equal(
            new DateTime(2026, 12, 10, 12, 59, 59, DateTimeKind.Utc),
            PosMessageRules.ComputeExpiresAtUtc("today", new DateTime(2026, 12, 9, 12, 59, 59, DateTimeKind.Utc), sydney));
        // 冬令时 UTC+10。
        Assert.Equal(
            new DateTime(2026, 6, 15, 13, 59, 59, DateTimeKind.Utc),
            PosMessageRules.ComputeExpiresAtUtc("today", new DateTime(2026, 6, 15, 3, 0, 0, DateTimeKind.Utc), sydney));
        Assert.Null(PosMessageRules.ComputeExpiresAtUtc("tomorrow", Now, sydney));
        Assert.Null(PosMessageRules.ComputeExpiresAtUtc(null, Now, sydney));
    }

    // ───────────────────────── 状态与计数 ─────────────────────────

    [Fact]
    public async Task 一台确认即可_有一台确认就完成_已送达的随同店收起_没送达的仍算没送达()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var sent = (await service.SendAsync(Admin, Request(ackMode: PosMessageAckModes.Any), default)).Data!;

        // 两台送达、都没确认：还在显示。
        await SeedReceiptAsync(sent.Id, "POS_S001_0001", delivered: Now.AddMinutes(5), minimizeCount: 1);
        await SeedReceiptAsync(sent.Id, "POS_S001_0002", delivered: Now.AddMinutes(6));
        _time.Now = Now.AddMinutes(10);
        var showing = (await service.GetAsync(Admin, sent.Id, default)).Data!;
        Assert.Equal(PosMessageStatuses.Active, showing.Status);
        Assert.Equal(new PosMessageCountsDto { Total = 3, Showing = 2, Undelivered = 1 }, showing.Counts, new CountsComparer());
        Assert.True(showing.CanRevoke);

        // 第一台确认。
        await AckAsync(sent.Id, "POS_S001_0001", Now.AddMinutes(12), "Amy");
        _time.Now = Now.AddMinutes(13);
        var acked = (await service.GetAsync(Admin, sent.Id, default)).Data!;

        Assert.Equal(PosMessageStatuses.Acked, acked.Status);
        Assert.False(acked.CanRevoke);
        Assert.Equal(new PosMessageCountsDto { Total = 3, Acked = 1, Undelivered = 1 }, acked.Counts, new CountsComparer());
        Assert.Equal(["POS_S001_0001", "POS_S001_0002", "POS_S001_0003"], acked.Receipts.Select(item => item.DeviceCode));
        var first = acked.Receipts[0];
        Assert.Equal(PosMessageReceiptStates.Acked, first.State);
        Assert.Equal("Amy", first.AckedByCashierName);
        Assert.Equal(Now.AddMinutes(12), first.AckedAtUtc);
        Assert.Equal(DateTimeKind.Utc, first.AckedAtUtc!.Value.Kind);
        Assert.Equal(Now.AddMinutes(5), first.DeliveredAtUtc);
        Assert.Equal(1, first.MinimizeCount);
        Assert.Equal("Windows", first.DeviceSystem);
        Assert.Equal(PosMessageReceiptStates.DismissedByPeer, acked.Receipts[1].State);
        Assert.Null(acked.Receipts[1].AckedAtUtc);
        Assert.Equal(PosMessageReceiptStates.Undelivered, acked.Receipts[2].State);
        Assert.Null(acked.Receipts[2].DeliveredAtUtc);
        Assert.Equal("iPadOS", acked.Receipts[2].DeviceSystem);

        // 已完成的消息过了截止时间仍然是「已确认」，不变成「已过期」。
        _time.Now = Now.AddDays(2);
        Assert.Equal(PosMessageStatuses.Acked, (await service.GetAsync(Admin, sent.Id, default)).Data!.Status);
    }

    [Fact]
    public async Task 每台都要确认_全部目标设备确认才完成_没确认完到期算过期()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var sent = (await service.SendAsync(
            Admin,
            Request(ackMode: PosMessageAckModes.Each, deviceCodes: ["POS_S001_0001", "POS_S001_0002"]),
            default)).Data!;
        await SeedReceiptAsync(sent.Id, "POS_S001_0001", delivered: Now.AddMinutes(1), acked: Now.AddMinutes(2), cashier: "Amy");
        await SeedReceiptAsync(sent.Id, "POS_S001_0002", delivered: Now.AddMinutes(1));
        // 不在目标里的设备即使有回执（不应该出现）也不计入。
        await SeedReceiptAsync(sent.Id, "POS_S001_0003", delivered: Now.AddMinutes(1), acked: Now.AddMinutes(2));
        _time.Now = Now.AddMinutes(5);

        var partial = (await service.GetAsync(Admin, sent.Id, default)).Data!;
        Assert.Equal(PosMessageStatuses.Active, partial.Status);
        Assert.Equal(new PosMessageCountsDto { Total = 2, Acked = 1, Showing = 1 }, partial.Counts, new CountsComparer());
        // each 模式下别的设备确认不会把这台带走：仍然在显示。
        Assert.Equal(
            [PosMessageReceiptStates.Acked, PosMessageReceiptStates.Showing],
            partial.Receipts.Select(item => item.State));

        // 截止时间这一刻就算过期（收银端是 ExpiresAtUtc > now 才显示）。
        _time.Now = sent.ExpiresAtUtc;
        var expired = (await service.GetAsync(Admin, sent.Id, default)).Data!;
        Assert.Equal(PosMessageStatuses.Expired, expired.Status);
        Assert.False(expired.CanRevoke);

        await AckAsync(sent.Id, "POS_S001_0002", Now.AddMinutes(30), "Bob");
        var completed = (await service.GetAsync(Admin, sent.Id, default)).Data!;
        Assert.Equal(PosMessageStatuses.Acked, completed.Status);
        Assert.Equal(new PosMessageCountsDto { Total = 2, Acked = 2 }, completed.Counts, new CountsComparer());
    }

    [Fact]
    public async Task 发给全部设备_目标是该店现在的收银设备并上已有回执的设备_后来停用的设备记录仍然保留()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var sent = (await service.SendAsync(Admin, Request(ackMode: PosMessageAckModes.Each), default)).Data!;
        await SeedReceiptAsync(sent.Id, "POS_S001_0003", delivered: Now.AddMinutes(1), acked: Now.AddMinutes(2), cashier: "Cat", deviceSystem: "iPadOS");

        // 确认之后这台 iPad 被停用，又新登记了一台。
        await _posmDb.Updateable<POSM_设备注册信息表>()
            .SetColumns(item => new POSM_设备注册信息表 { 设备状态 = 0 })
            .Where(item => item.系统设备编号 == "POS_S001_0003")
            .ExecuteCommandAsync();
        await SeedDeviceAsync("POS_S001_0004", "S001", "Windows");
        _time.Now = Now.AddMinutes(10);

        var detail = (await service.GetAsync(Admin, sent.Id, default)).Data!;

        Assert.Equal(
            ["POS_S001_0001", "POS_S001_0002", "POS_S001_0003", "POS_S001_0004"],
            detail.Receipts.Select(item => item.DeviceCode));
        Assert.Equal(new PosMessageCountsDto { Total = 4, Acked = 1, Undelivered = 3 }, detail.Counts, new CountsComparer());
        var retired = detail.Receipts[2];
        Assert.Equal(PosMessageReceiptStates.Acked, retired.State);
        Assert.Equal("iPadOS", retired.DeviceSystem);
        Assert.False(retired.IsOnline);
        Assert.Empty(detail.DeviceCodes);
    }

    // ───────────────────────── 撤回 ─────────────────────────

    [Fact]
    public async Task 撤回_显示中的消息可以撤_重复撤回幂等_只记第一个撤回人()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var sent = (await service.SendAsync(Admin, Request(), default)).Data!;
        _time.Now = Now.AddMinutes(10);

        var revoked = await service.RevokeAsync(Manager("S001"), sent.Id, default);
        _time.Now = Now.AddMinutes(20);
        var again = await service.RevokeAsync(Admin, sent.Id, default);

        Assert.True(revoked.Success, revoked.Message);
        Assert.Equal(PosMessageStatuses.Revoked, revoked.Data!.Status);
        Assert.Equal(Now.AddMinutes(10), revoked.Data.RevokedAtUtc);
        Assert.False(revoked.Data.CanRevoke);
        Assert.True(again.Success, again.Message);
        Assert.Equal(Now.AddMinutes(10), again.Data!.RevokedAtUtc);
        var row = await _mainDb.Queryable<PosScreenMessage>().SingleAsync();
        Assert.Equal("manager", row.RevokedBy);
        Assert.Equal(Now.AddMinutes(10), row.RevokedAtUtc);

        // 撤回优先于其他状态：撤回后即使有人确认过、过了截止时间，仍然是「已撤回」。
        await SeedReceiptAsync(sent.Id, "POS_S001_0001", delivered: Now.AddMinutes(1), acked: Now.AddMinutes(2));
        _time.Now = Now.AddDays(3);
        Assert.Equal(PosMessageStatuses.Revoked, (await service.GetAsync(Admin, sent.Id, default)).Data!.Status);
    }

    [Fact]
    public async Task 撤回_已确认完成或已过期的消息不能撤_没有发送权限时详情不给撤回按钮()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var acked = (await service.SendAsync(Admin, Request(), default)).Data!;
        var expiring = (await service.SendAsync(Admin, Request(expiry: PosMessageExpiries.Hours24), default)).Data!;
        var viewer = Manager("S001") with { CanSend = false };
        Assert.False((await service.GetAsync(viewer, expiring.Id, default)).Data!.CanRevoke);
        Assert.True((await service.GetAsync(Manager("S001"), expiring.Id, default)).Data!.CanRevoke);

        await SeedReceiptAsync(acked.Id, "POS_S001_0001", delivered: Now.AddMinutes(1), acked: Now.AddMinutes(2));
        _time.Now = Now.AddHours(25);

        var ackedResult = await service.RevokeAsync(Admin, acked.Id, default);
        var expiredResult = await service.RevokeAsync(Admin, expiring.Id, default);

        Assert.Equal(PosMessageErrorCodes.NotRevocable, ackedResult.ErrorCode);
        Assert.Equal(PosMessageErrorCodes.NotRevocable, expiredResult.ErrorCode);
        Assert.All(await _mainDb.Queryable<PosScreenMessage>().ToListAsync(), row => Assert.Null(row.RevokedAtUtc));
        Assert.Equal(PosMessageErrorCodes.NotFound, (await service.RevokeAsync(Admin, "missing", default)).ErrorCode);
    }

    // ───────────────────────── 列表 ─────────────────────────

    [Fact]
    public async Task 列表_新的在前_active只含显示中_ended含已确认已过期已撤回_分页与总数正确()
    {
        await SeedThreeDevicesAsync();
        await SeedDeviceAsync("POS_S002_0001", "S002", "Windows");
        var service = CreateService();
        // 依次相隔 1 分钟发 6 条：m1 过期、m2 撤回、m3 已确认（没过期）、m4/m5 显示中、m6 是别的分店的显示中。
        var m1 = await SendAtAsync(service, 0, Request(expiry: PosMessageExpiries.Hours24));
        var m2 = await SendAtAsync(service, 1, Request(expiry: PosMessageExpiries.UntilRevoked));
        var m3 = await SendAtAsync(service, 2, Request(expiry: PosMessageExpiries.UntilRevoked));
        var m4 = await SendAtAsync(service, 3, Request(expiry: PosMessageExpiries.UntilRevoked));
        var m5 = await SendAtAsync(service, 4, Request(expiry: PosMessageExpiries.UntilRevoked, ackMode: PosMessageAckModes.Each));
        var m6 = await SendAtAsync(service, 5, Request("S002", expiry: PosMessageExpiries.UntilRevoked));
        await service.RevokeAsync(Admin, m2, default);
        await SeedReceiptAsync(m3, "POS_S001_0001", delivered: Now.AddMinutes(6), acked: Now.AddMinutes(7), cashier: "Amy");
        // each 模式只确认了一台：还算显示中。
        await SeedReceiptAsync(m5, "POS_S001_0001", delivered: Now.AddMinutes(6), acked: Now.AddMinutes(7));
        _time.Now = Now.AddHours(25);

        var all = (await service.ListAsync(Admin, null, null, 1, 20, default)).Data!;
        var active = (await service.ListAsync(Admin, "active", null, 1, 20, default)).Data!;
        var ended = (await service.ListAsync(Admin, " ENDED ", null, 1, 20, default)).Data!;
        var storeOnly = (await service.ListAsync(Admin, "active", "S001", 1, 20, default)).Data!;
        var managerEnded = (await service.ListAsync(Manager("S002"), "ended", null, 1, 20, default)).Data!;

        Assert.Equal([m6, m5, m4, m3, m2, m1], all.Items.Select(item => item.Id));
        Assert.Equal(6, all.Total);
        Assert.Equal([m6, m5, m4], active.Items.Select(item => item.Id));
        Assert.Equal(3, active.Total);
        Assert.Equal([m3, m2, m1], ended.Items.Select(item => item.Id));
        Assert.Equal(3, ended.Total);
        Assert.Equal(
            [PosMessageStatuses.Acked, PosMessageStatuses.Revoked, PosMessageStatuses.Expired],
            ended.Items.Select(item => item.Status));
        Assert.Equal([m5, m4], storeOnly.Items.Select(item => item.Id));
        Assert.Empty(managerEnded.Items);
        Assert.Equal(0, managerEnded.Total);

        // 列表项带计数与分店名；已结束的那几条（不在「开着的」集合里）也补算了回执统计。
        var ackedItem = ended.Items[0];
        Assert.Equal("一号店", ackedItem.StoreName);
        Assert.Equal(new PosMessageCountsDto { Total = 3, Acked = 1, Undelivered = 2 }, ackedItem.Counts, new CountsComparer());
        Assert.Equal(new PosMessageCountsDto { Total = 3, Undelivered = 3 }, ended.Items[2].Counts, new CountsComparer());
        Assert.Equal(new PosMessageCountsDto { Total = 3, Acked = 1, Undelivered = 2 }, active.Items[1].Counts, new CountsComparer());

        // 分页：每页 2 条，三页正好取完，跨「显示中 / 已结束」两堆时顺序不乱。
        var pages = new List<string>();
        for (var page = 1; page <= 4; page++)
        {
            var result = (await service.ListAsync(Admin, null, null, page, 2, default)).Data!;
            Assert.Equal(6, result.Total);
            Assert.Equal(page, result.Page);
            Assert.Equal(2, result.PageSize);
            pages.AddRange(result.Items.Select(item => item.Id));
        }

        Assert.Equal([m6, m5, m4, m3, m2, m1], pages);
        // 已结束共 3 条（m3 已确认、m2 撤回、m1 过期）：第二页只剩最老的 m1。
        Assert.Equal([m3, m2], (await service.ListAsync(Admin, "ended", null, 1, 2, default)).Data!.Items.Select(item => item.Id));
        Assert.Equal([m1], (await service.ListAsync(Admin, "ended", null, 2, 2, default)).Data!.Items.Select(item => item.Id));

        // 参数兜底：页码和页大小不合法时用默认值，页大小封顶 50；status 写错报 400。
        var defaults = (await service.ListAsync(Admin, null, null, 0, 0, default)).Data!;
        Assert.Equal(1, defaults.Page);
        Assert.Equal(20, defaults.PageSize);
        Assert.Equal(50, (await service.ListAsync(Admin, null, null, 1, 999, default)).Data!.PageSize);
        Assert.Equal(PosMessageErrorCodes.InvalidRequest, (await service.ListAsync(Admin, "acked", null, 1, 20, default)).ErrorCode);
    }

    // ───────────────────────── 图片 ─────────────────────────

    [Fact]
    public async Task 申请直传_只收5MiB以内的JPEG_PNG_WebP_私有桶_对象键按年月归档()
    {
        var service = CreateService();
        var manager = Manager("S001");

        var ok = await service.CreateUploadSignatureAsync(
            manager,
            new PosMessageUploadSignatureRequest { FileName = "a.jpg", ContentType = " IMAGE/JPEG ", SizeBytes = 1234, Width = 800, Height = 600 },
            default);
        var gif = await service.CreateUploadSignatureAsync(manager, new() { ContentType = "image/gif", SizeBytes = 10 }, default);
        var huge = await service.CreateUploadSignatureAsync(manager, new() { ContentType = "image/png", SizeBytes = 5 * 1024 * 1024 + 1 }, default);
        var empty = await service.CreateUploadSignatureAsync(manager, new() { ContentType = "image/png", SizeBytes = 0 }, default);
        var badSize = await service.CreateUploadSignatureAsync(manager, new() { ContentType = "image/png", SizeBytes = 10, Width = 0 }, default);
        var missing = await service.CreateUploadSignatureAsync(manager, null, default);
        var anonymous = await service.CreateUploadSignatureAsync(manager with { UserGuid = "" }, new() { ContentType = "image/png", SizeBytes = 10 }, default);

        Assert.True(ok.Success, ok.Message);
        Assert.Equal("PUT", ok.Data!.Method);
        Assert.Equal(Now.AddMinutes(15), ok.Data.ExpiresAtUtc);
        Assert.Equal("image/jpeg", ok.Data.Headers["Content-Type"]);
        Assert.Equal("private", ok.Data.Headers["x-cos-acl"]);
        Assert.Equal("guid-manager", ok.Data.Headers["x-cos-meta-owner"]);
        Assert.Equal("pos-message", ok.Data.Headers["x-cos-meta-kind"]);
        Assert.Equal("1234", ok.Data.Headers["x-cos-meta-file-size"]);
        var row = await _mainDb.Queryable<PosScreenMessageImage>().SingleAsync();
        Assert.Equal(ok.Data.ImageId, row.Id);
        Assert.Null(row.MessageId);
        Assert.Equal($"pos-messages/202612/{row.Id.Replace("-", string.Empty)}.jpg", row.ObjectKey);
        Assert.Contains(row.ObjectKey, ok.Data.UploadUrl);
        Assert.Equal("guid-manager", row.UploadedBy);
        Assert.Null(row.DownloadUrl);

        Assert.All(
            new[] { gif, huge, empty, badSize, missing },
            result => Assert.Equal(PosMessageErrorCodes.ImageInvalid, result.ErrorCode));
        Assert.Equal(PosMessageErrorCodes.Forbidden, anonymous.ErrorCode);
        Assert.Equal(1, await _mainDb.Queryable<PosScreenMessageImage>().CountAsync());
    }

    [Fact]
    public async Task 带图发送_按顺序挂到消息上_给收银端的地址有效到截止后一小时_给App的地址每次现签()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var manager = Manager("S001");
        var first = await UploadAsync(service, manager, 40, 30);
        var second = await UploadAsync(service, manager, 16, 8);
        _time.Now = Now.AddMinutes(30);

        // 发送顺序与上传顺序相反：以发送时的顺序为准。
        var sent = await service.SendAsync(manager, Request(expiry: PosMessageExpiries.Hours24, imageIds: [second, first]), default);

        Assert.True(sent.Success, sent.Message);
        Assert.Equal([second, first], sent.Data!.Images.Select(item => item.Id));
        // 宽高以实际解码为准，不信申请时报的数。
        Assert.Equal((16, 8), (sent.Data.Images[0].Width, sent.Data.Images[0].Height));
        Assert.Equal((40, 30), (sent.Data.Images[1].Width, sent.Data.Images[1].Height));
        var rows = (await _mainDb.Queryable<PosScreenMessageImage>().ToListAsync()).OrderBy(item => item.SortOrder).ToList();
        Assert.Equal([second, first], rows.Select(item => item.Id));
        Assert.All(rows, row =>
        {
            Assert.Equal(sent.Data.Id, row.MessageId);
            Assert.Contains(row.ObjectKey, row.DownloadUrl);
            // 消息 24 小时后截止，下载地址再多留 1 小时。
            Assert.Equal(Now.AddMinutes(30).AddHours(25), row.DownloadUrlExpiresAtUtc);
            Assert.Equal(25 * 3600, FakeStorage.SignedSeconds(row.DownloadUrl!));
        });
        // 给 App 的是短时效地址，不是存库的那条长时效地址。
        Assert.All(sent.Data.Images, image =>
        {
            Assert.Equal(PosMessageRules.AppImageUrlLifetimeSeconds, FakeStorage.SignedSeconds(image.Url));
            Assert.DoesNotContain(rows, row => row.DownloadUrl == image.Url);
        });

        // 「撤回前一直显示」= 7 天 + 1 小时：一次签这么长没有上限问题。
        var third = await UploadAsync(service, manager, 8, 8);
        var week = await service.SendAsync(manager, Request(expiry: PosMessageExpiries.UntilRevoked, imageIds: [third]), default);
        Assert.True(week.Success, week.Message);
        var weekRow = await _mainDb.Queryable<PosScreenMessageImage>().Where(item => item.Id == third).SingleAsync();
        Assert.Equal(7 * 24 * 3600 + 3600, FakeStorage.SignedSeconds(weekRow.DownloadUrl!));
        Assert.Equal(week.Data!.ExpiresAtUtc.AddHours(1), DateTime.SpecifyKind(weekRow.DownloadUrlExpiresAtUtc!.Value, DateTimeKind.Utc));
    }

    [Fact]
    public async Task 带图发送_别人的图_用过的图_过期的图_没传成功或内容不对的图一律拒绝_且不留下消息()
    {
        await SeedThreeDevicesAsync();
        var service = CreateService();
        var manager = Manager("S001");
        var used = await UploadAsync(service, manager, 8, 8);
        Assert.True((await service.SendAsync(manager, Request(imageIds: [used]), default)).Success);

        var others = await UploadAsync(service, Admin, 8, 8);
        var notUploaded = (await service.CreateUploadSignatureAsync(
            manager,
            new PosMessageUploadSignatureRequest { ContentType = "image/jpeg", SizeBytes = 100 },
            default)).Data!.ImageId;
        var wrongSize = await UploadAsync(service, manager, 8, 8, tamper: metadata => metadata.ContentLength += 1);
        var wrongOwner = await UploadAsync(service, manager, 8, 8, tamper: metadata => metadata.Owner = "someone-else");
        var wrongKind = await UploadAsync(service, manager, 8, 8, tamper: metadata => metadata.Kind = "store-cash");
        var notImage = await UploadAsync(service, manager, 8, 8, replaceBytes: bytes => new byte[bytes.Length]);
        var good = await UploadAsync(service, manager, 8, 8);

        var results = new[]
        {
            await service.SendAsync(manager, Request(imageIds: [others]), default),
            await service.SendAsync(manager, Request(imageIds: [used]), default),
            await service.SendAsync(manager, Request(imageIds: ["no-such-image"]), default),
            await service.SendAsync(manager, Request(imageIds: [notUploaded]), default),
            await service.SendAsync(manager, Request(imageIds: [wrongSize]), default),
            await service.SendAsync(manager, Request(imageIds: [wrongOwner]), default),
            await service.SendAsync(manager, Request(imageIds: [wrongKind]), default),
            await service.SendAsync(manager, Request(imageIds: [notImage]), default),
            // 一张好图配一张坏图：整条不发，好图也不被占用。
            await service.SendAsync(manager, Request(imageIds: [good, notImage]), default),
        };

        Assert.All(results, result =>
        {
            Assert.False(result.Success);
            Assert.Equal(PosMessageErrorCodes.ImageInvalid, result.ErrorCode);
        });
        Assert.Equal(1, await _mainDb.Queryable<PosScreenMessage>().CountAsync());
        Assert.Null((await _mainDb.Queryable<PosScreenMessageImage>().Where(item => item.Id == good).SingleAsync()).MessageId);

        // 申请后超过 2 小时没发出去：要重新上传。
        _time.Now = Now.AddHours(2);
        var expired = await service.SendAsync(manager, Request(imageIds: [good]), default);
        Assert.Equal(PosMessageErrorCodes.ImageInvalid, expired.ErrorCode);
        Assert.Equal(1, await _mainDb.Queryable<PosScreenMessage>().CountAsync());
    }

    // ───────────────────────── 控制器的状态码映射 ─────────────────────────

    [Fact]
    public void 错误码映射_无权403_不存在404_其余400()
    {
        Assert.Equal(StatusCodes.Status403Forbidden, PosMessagesController.MapStatusCode(PosMessageErrorCodes.Forbidden));
        Assert.Equal(StatusCodes.Status404NotFound, PosMessagesController.MapStatusCode(PosMessageErrorCodes.NotFound));
        Assert.Equal(StatusCodes.Status400BadRequest, PosMessagesController.MapStatusCode(PosMessageErrorCodes.InvalidRequest));
        Assert.Equal(StatusCodes.Status400BadRequest, PosMessagesController.MapStatusCode(PosMessageErrorCodes.ImageInvalid));
        Assert.Equal(StatusCodes.Status400BadRequest, PosMessagesController.MapStatusCode(PosMessageErrorCodes.NotRevocable));
        Assert.Equal(StatusCodes.Status400BadRequest, PosMessagesController.MapStatusCode(null));
    }

    // ───────────────────────── 测试辅助 ─────────────────────────

    private async Task<string> SendAtAsync(PosMessageService service, int minutesAfterStart, SendPosMessageRequest request)
    {
        _time.Now = Now.AddMinutes(minutesAfterStart);
        var result = await service.SendAsync(Admin, request, default);
        Assert.True(result.Success, result.Message);
        return result.Data!.Id;
    }

    /// <summary>申请直传并把一张真实的 JPEG「传」到假的对象存储里，返回图片 id。</summary>
    private async Task<string> UploadAsync(
        PosMessageService service,
        PosMessageActor actor,
        int width,
        int height,
        Action<TencentCloudUploadService.CosObjectMetadata>? tamper = null,
        Func<byte[], byte[]>? replaceBytes = null)
    {
        using var image = new Image<Rgba32>(width, height);
        using var stream = new MemoryStream();
        image.SaveAsJpeg(stream);
        var bytes = stream.ToArray();
        var signature = await service.CreateUploadSignatureAsync(
            actor,
            // 申请时故意报错的宽高：发送时要以实际解码为准。
            new PosMessageUploadSignatureRequest { ContentType = "image/jpeg", SizeBytes = bytes.Length, Width = 1, Height = 1 },
            default);
        Assert.True(signature.Success, signature.Message);
        var row = await _mainDb.Queryable<PosScreenMessageImage>().Where(item => item.Id == signature.Data!.ImageId).SingleAsync();
        var metadata = new TencentCloudUploadService.CosObjectMetadata
        {
            ContentLength = bytes.Length,
            ContentType = signature.Data!.Headers["Content-Type"],
            Owner = signature.Data.Headers["x-cos-meta-owner"],
            Kind = signature.Data.Headers["x-cos-meta-kind"],
            DeclaredContentType = signature.Data.Headers["x-cos-meta-content-type"],
            DeclaredFileSize = long.Parse(signature.Data.Headers["x-cos-meta-file-size"]),
        };
        tamper?.Invoke(metadata);
        _storage.Objects[row.ObjectKey] = (metadata, replaceBytes?.Invoke(bytes) ?? bytes);
        return signature.Data.ImageId;
    }

    private Task SeedDeviceAsync(
        string deviceCode,
        string storeCode,
        string deviceSystem,
        string deviceType = "POS",
        int status = 1,
        bool online = false,
        DateTime? heartbeat = null,
        string? cashier = null,
        string? version = null) =>
        _posmDb.Insertable(new POSM_设备注册信息表
        {
            设备硬件识别码 = $"hw-{deviceCode}",
            系统设备编号 = deviceCode,
            分店代码 = storeCode,
            设备类型 = deviceType,
            设备系统 = deviceSystem,
            设备状态 = status,
            设备授权码 = "auth",
            是否在线 = online,
            最后心跳时间 = heartbeat,
            当前收银员姓名 = cashier,
            应用版本 = version,
        }).ExecuteCommandAsync();

    private Task SeedClientAsync(string deviceCode, string storeCode, DateTime lastSeen, string? version) =>
        _mainDb.Insertable(new PosScreenMessageClient
        {
            DeviceCode = deviceCode,
            StoreCode = storeCode,
            AppVersion = version,
            FirstSeenAtUtc = lastSeen,
            LastSeenAtUtc = lastSeen,
        }).ExecuteCommandAsync();

    /// <summary>回执由 POS API 写；测试里直接往表里放。</summary>
    private Task SeedReceiptAsync(
        string messageId,
        string deviceCode,
        DateTime delivered,
        DateTime? acked = null,
        string? cashier = null,
        int minimizeCount = 0,
        string? deviceSystem = null) =>
        _mainDb.Insertable(new PosScreenMessageReceipt
        {
            MessageId = messageId,
            DeviceCode = deviceCode,
            StoreCode = "S001",
            DeviceSystem = deviceSystem,
            DeliveredAtUtc = delivered,
            AckedAtUtc = acked,
            AckedByCashierName = cashier,
            MinimizeCount = minimizeCount,
        }).ExecuteCommandAsync();

    private Task AckAsync(string messageId, string deviceCode, DateTime ackedAt, string cashier)
    {
        DateTime? ackedAtUtc = ackedAt;
        return _mainDb.Updateable<PosScreenMessageReceipt>()
            .SetColumns(item => new PosScreenMessageReceipt { AckedAtUtc = ackedAtUtc, AckedByCashierName = cashier })
            .Where(item => item.MessageId == messageId && item.DeviceCode == deviceCode)
            .ExecuteCommandAsync();
    }

    private static SqlSugarClient CreateClient(string connectionString) =>
        new(new ConnectionConfig
        {
            ConnectionString = connectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });

    public void Dispose()
    {
        _mainDb.Dispose();
        _posmDb.Dispose();
        _mainConnection.Dispose();
        _posmConnection.Dispose();
        SqliteConnection.ClearAllPools();
        foreach (var path in new[] { _mainDbPath, _posmDbPath })
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
    }

    private sealed class MutableTime(DateTime now) : TimeProvider
    {
        public DateTime Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => new(DateTime.SpecifyKind(Now, DateTimeKind.Utc));
    }

    private sealed class CountsComparer : IEqualityComparer<PosMessageCountsDto>
    {
        public bool Equals(PosMessageCountsDto? x, PosMessageCountsDto? y) =>
            x is not null
            && y is not null
            && x.Total == y.Total
            && x.Acked == y.Acked
            && x.Showing == y.Showing
            && x.Undelivered == y.Undelivered;

        public int GetHashCode(PosMessageCountsDto obj) =>
            HashCode.Combine(obj.Total, obj.Acked, obj.Showing, obj.Undelivered);
    }

    /// <summary>假的对象存储：签名照常在本地算（不联网），对象的元数据与内容从内存里取；没「传」过的对象按不存在处理。</summary>
    private sealed class FakeStorage(TimeProvider time) : TencentCloudUploadService(
        Options.Create(new TencentCloudSettings
        {
            SecretId = "id",
            SecretKey = "key",
            BucketName = "bucket",
            Region = "region",
        }),
        NullLogger<TencentCloudUploadService>.Instance,
        new HttpClient(),
        time)
    {
        public Dictionary<string, (CosObjectMetadata Metadata, byte[] Bytes)> Objects { get; } = new(StringComparer.Ordinal);

        public override Task<ApiResponse<CosObjectMetadata>> GetObjectMetadataAsync(
            string objectKey,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(
                Objects.TryGetValue(objectKey, out var item)
                    ? ApiResponse<CosObjectMetadata>.OK(item.Metadata)
                    : ApiResponse<CosObjectMetadata>.Error("对象不存在", "COS_OBJECT_NOT_FOUND"));

        public override Task<ApiResponse<byte[]>> DownloadObjectBytesAsync(
            string objectKey,
            int maximumBytes,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(
                Objects.TryGetValue(objectKey, out var item)
                    ? ApiResponse<byte[]>.OK(item.Bytes)
                    : ApiResponse<byte[]>.Error("对象不存在", "COS_OBJECT_NOT_FOUND"));

        /// <summary>从签名地址的 q-sign-time=开始;结束 里读出有效期（秒）。</summary>
        public static int SignedSeconds(string url)
        {
            var decoded = Uri.UnescapeDataString(url);
            var marker = "q-sign-time=";
            var start = decoded.IndexOf(marker, StringComparison.Ordinal) + marker.Length;
            var end = decoded.IndexOf('&', start);
            var range = (end < 0 ? decoded[start..] : decoded[start..end]).Split(';');
            return (int)(long.Parse(range[1]) - long.Parse(range[0]));
        }
    }
}
