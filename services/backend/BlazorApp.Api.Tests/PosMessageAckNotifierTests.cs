using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Services.PosMessages;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 收银屏消息「确认后推送给发送人」的一轮处理（SQLite）：
/// any 模式一条消息只推一次、each 模式每台各推一次、发布失败下轮重试且不重复推、表不存在时安静跳过。
/// </summary>
public sealed class PosMessageAckNotifierTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 9, 3, 0, 0, DateTimeKind.Utc);

    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly FixedTime _time = new(Now);
    private readonly RecordingPublisher _publisher = new();

    public PosMessageAckNotifierTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-pos-message-ack.db");
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
    }

    private void InitTables() => _db.CodeFirst.InitTables<PosScreenMessage, PosScreenMessageReceipt>();

    private PosMessageAckNotifier CreateNotifier(INotificationPublisher? publisher = null) =>
        new(_db, publisher ?? _publisher, _time, NullLogger<PosMessageAckNotifier>.Instance);

    [Fact]
    public async Task 表还没建_安静跳过_不报错也不推送()
    {
        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(0, published);
        Assert.Empty(_publisher.Requests);
    }

    [Fact]
    public async Task 只有消息表没有回执表_同样安静跳过()
    {
        _db.CodeFirst.InitTables<PosScreenMessage>();

        Assert.Equal(0, await CreateNotifier().RunOnceAsync(default));
        Assert.Empty(_publisher.Requests);
    }

    [Fact]
    public async Task 一台确认即可_两台几乎同时确认只推一次_推的是最早确认的那台_两条回执都标记()
    {
        InitTables();
        await SeedMessageAsync("m-any", PosMessageAckModes.Any, "guid-sender");
        await SeedReceiptAsync("m-any", "POS_S001_0002", acked: Now.AddSeconds(-29), cashier: "Bob");
        await SeedReceiptAsync("m-any", "POS_S001_0001", acked: Now.AddSeconds(-30), cashier: "Amy");
        // 只送达没确认的不推。
        await SeedReceiptAsync("m-any", "POS_S001_0003", acked: null);

        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(1, published);
        var request = Assert.Single(_publisher.Published);
        Assert.Equal(AppNotificationTypes.PosMessageAcknowledged, request.Type);
        Assert.Equal("pos-message.acknowledged", request.Type);
        Assert.Equal("pos-message:ack:m-any", request.DedupeKey);
        Assert.Equal(["guid-sender"], request.Audience.UserGuids);
        Assert.Equal("S001", request.StoreCode);
        Assert.Equal("m-any", request.Data!["messageId"]);
        Assert.Equal("S001", request.Data["storeCode"]);
        Assert.Equal("POS_S001_0001", request.Data["deviceCode"]);
        Assert.Equal("Amy confirmed your message on POS_S001_0001 (store S001).", request.Body);
        Assert.Equal(PosMessageAckNotifier.NotificationTitle, request.Title);
        Assert.Equal(PosMessageAckNotifier.SystemCreatedBy, request.CreatedBy);
        // 通知里不带消息正文。
        Assert.DoesNotContain("消息正文", request.Body);
        Assert.DoesNotContain(request.Data.Values, value => value.Contains("消息正文", StringComparison.Ordinal));

        var receipts = await _db.Queryable<PosScreenMessageReceipt>().ToListAsync();
        Assert.Equal(Now, receipts.Single(item => item.DeviceCode == "POS_S001_0001").SenderNotifiedAtUtc);
        Assert.Equal(Now, receipts.Single(item => item.DeviceCode == "POS_S001_0002").SenderNotifiedAtUtc);
        Assert.Null(receipts.Single(item => item.DeviceCode == "POS_S001_0003").SenderNotifiedAtUtc);

        // 再跑一轮：没有待处理的，不再调用发布器。
        _publisher.Requests.Clear();
        Assert.Equal(0, await CreateNotifier().RunOnceAsync(default));
        Assert.Empty(_publisher.Requests);
    }

    [Fact]
    public async Task 一台确认即可_已经推过之后别的设备又确认_不推第二次_只标记()
    {
        InitTables();
        await SeedMessageAsync("m-any", PosMessageAckModes.Any, "guid-sender");
        await SeedReceiptAsync("m-any", "POS_S001_0001", acked: Now.AddMinutes(-5), cashier: "Amy");
        Assert.Equal(1, await CreateNotifier().RunOnceAsync(default));

        // 另一台离线时也按了确认，回执晚到（POS API 仍然会记下来）。
        await SeedReceiptAsync("m-any", "POS_S001_0002", acked: Now.AddMinutes(-1), cashier: "Bob");
        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(0, published);
        Assert.Single(_publisher.Published);
        // 第二轮仍然用同一个幂等键去发，由通知平台判重。
        Assert.Equal(["pos-message:ack:m-any", "pos-message:ack:m-any"], _publisher.Requests.Select(item => item.DedupeKey));
        Assert.All(await _db.Queryable<PosScreenMessageReceipt>().ToListAsync(), item => Assert.NotNull(item.SenderNotifiedAtUtc));
    }

    [Fact]
    public async Task 每台都要确认_每台各推一次_幂等键带设备编号_没人登录时正文只写设备()
    {
        InitTables();
        await SeedMessageAsync("m-each", PosMessageAckModes.Each, "guid-sender");
        await SeedReceiptAsync("m-each", "POS_S001_0001", acked: Now.AddMinutes(-3), cashier: "Amy");
        await SeedReceiptAsync("m-each", "POS_S001_0002", acked: Now.AddMinutes(-2), cashier: null);
        await SeedReceiptAsync("m-each", "POS_S001_0003", acked: null);

        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(2, published);
        Assert.Equal(
            ["pos-message:ack:m-each:POS_S001_0001", "pos-message:ack:m-each:POS_S001_0002"],
            _publisher.Published.Select(item => item.DedupeKey));
        Assert.Equal(
            [
                "Amy confirmed your message on POS_S001_0001 (store S001).",
                "Your message was confirmed on POS_S001_0002 (store S001).",
            ],
            _publisher.Published.Select(item => item.Body));
        Assert.Equal(["POS_S001_0001", "POS_S001_0002"], _publisher.Published.Select(item => item.Data!["deviceCode"]));

        // 第三台后来也确认了：只为它再推一次。
        DateTime? ackedAt = Now;
        await _db.Updateable<PosScreenMessageReceipt>()
            .SetColumns(item => new PosScreenMessageReceipt { AckedAtUtc = ackedAt, AckedByCashierName = "Cat" })
            .Where(item => item.DeviceCode == "POS_S001_0003")
            .ExecuteCommandAsync();
        Assert.Equal(1, await CreateNotifier().RunOnceAsync(default));
        Assert.Equal(3, _publisher.Published.Count);
        Assert.Equal("pos-message:ack:m-each:POS_S001_0003", _publisher.Published[^1].DedupeKey);
    }

    [Fact]
    public async Task 发布失败_不写标记_下一轮重试_成功后只推一次()
    {
        InitTables();
        await SeedMessageAsync("m-any", PosMessageAckModes.Any, "guid-a");
        await SeedMessageAsync("m-each", PosMessageAckModes.Each, "guid-b");
        await SeedReceiptAsync("m-any", "POS_S001_0001", acked: Now.AddMinutes(-3), cashier: "Amy");
        await SeedReceiptAsync("m-each", "POS_S001_0001", acked: Now.AddMinutes(-2), cashier: "Amy");
        await SeedReceiptAsync("m-each", "POS_S001_0002", acked: Now.AddMinutes(-1), cashier: "Bob");

        // 推送通道坏了：整轮不抛异常，一条也没标记。
        var failed = await CreateNotifier(new ThrowingPublisher()).RunOnceAsync(default);
        Assert.Equal(0, failed);
        Assert.All(await _db.Queryable<PosScreenMessageReceipt>().ToListAsync(), item => Assert.Null(item.SenderNotifiedAtUtc));

        // 通道恢复：三条都补上。
        var recovered = await CreateNotifier().RunOnceAsync(default);
        Assert.Equal(3, recovered);
        Assert.All(await _db.Queryable<PosScreenMessageReceipt>().ToListAsync(), item => Assert.Equal(Now, item.SenderNotifiedAtUtc));

        // 再跑不重复。
        Assert.Equal(0, await CreateNotifier().RunOnceAsync(default));
        Assert.Equal(3, _publisher.Published.Count);
    }

    [Fact]
    public async Task 上一轮发出去了但没来得及写标记_这一轮被通知平台判重_不重复推_补上标记()
    {
        InitTables();
        await SeedMessageAsync("m-each", PosMessageAckModes.Each, "guid-sender");
        await SeedReceiptAsync("m-each", "POS_S001_0001", acked: Now.AddMinutes(-3), cashier: "Amy");
        // 模拟「发布成功、写标记前进程被杀」：通知平台里已经有这个幂等键了。
        _publisher.SeedExistingKey(PosMessageAckNotifier.BuildEachDedupeKey("m-each", "POS_S001_0001"));

        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(0, published);
        Assert.Empty(_publisher.Published);
        Assert.Equal(Now, (await _db.Queryable<PosScreenMessageReceipt>().SingleAsync()).SenderNotifiedAtUtc);
    }

    [Fact]
    public async Task 一条消息失败不影响别的消息_找不到消息的回执直接标记掉()
    {
        InitTables();
        await SeedMessageAsync("m-bad", PosMessageAckModes.Any, "guid-a");
        await SeedMessageAsync("m-good", PosMessageAckModes.Any, "guid-b");
        await SeedReceiptAsync("m-bad", "POS_S001_0001", acked: Now.AddMinutes(-3), cashier: "Amy");
        await SeedReceiptAsync("m-good", "POS_S001_0001", acked: Now.AddMinutes(-2), cashier: "Bob");
        await SeedReceiptAsync("m-orphan", "POS_S001_0001", acked: Now.AddMinutes(-1), cashier: "Cat");
        _publisher.FailForUser = "guid-a";

        var published = await CreateNotifier().RunOnceAsync(default);

        Assert.Equal(1, published);
        Assert.Equal("pos-message:ack:m-good", Assert.Single(_publisher.Published).DedupeKey);
        var receipts = await _db.Queryable<PosScreenMessageReceipt>().ToListAsync();
        Assert.Null(receipts.Single(item => item.MessageId == "m-bad").SenderNotifiedAtUtc);
        Assert.NotNull(receipts.Single(item => item.MessageId == "m-good").SenderNotifiedAtUtc);
        // 消息行找不到（不应该发生）：没有人可推，标记掉免得每轮重扫。
        Assert.NotNull(receipts.Single(item => item.MessageId == "m-orphan").SenderNotifiedAtUtc);
    }

    [Fact]
    public void 幂等键长度不超过通知表的200列宽()
    {
        var messageId = Guid.NewGuid().ToString("D");
        var longestDeviceCode = new string('D', 100);

        Assert.True(PosMessageAckNotifier.BuildAnyDedupeKey(messageId).Length <= 200);
        Assert.True(PosMessageAckNotifier.BuildEachDedupeKey(messageId, longestDeviceCode).Length <= 200);
    }

    private Task SeedMessageAsync(string id, string ackMode, string senderUserId) =>
        _db.Insertable(new PosScreenMessage
        {
            Id = id,
            StoreCode = "S001",
            TargetAllDevices = true,
            Body = "消息正文",
            AckMode = ackMode,
            ExpiresAtUtc = Now.AddDays(1),
            SenderUserId = senderUserId,
            SenderName = "Sender",
            CreatedAtUtc = Now.AddHours(-1),
        }).ExecuteCommandAsync();

    private Task SeedReceiptAsync(string messageId, string deviceCode, DateTime? acked, string? cashier = null) =>
        _db.Insertable(new PosScreenMessageReceipt
        {
            MessageId = messageId,
            DeviceCode = deviceCode,
            StoreCode = "S001",
            DeliveredAtUtc = Now.AddMinutes(-10),
            AckedAtUtc = acked,
            AckedByCashierName = cashier,
        }).ExecuteCommandAsync();

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteConnection.ClearAllPools();
        if (File.Exists(_dbPath))
        {
            File.Delete(_dbPath);
        }
    }

    private sealed class FixedTime(DateTime now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(now);
    }

    /// <summary>与通知平台同样的幂等语义：同一个 DedupeKey 第二次发布返回「已发过」，不再产生通知。</summary>
    private sealed class RecordingPublisher : INotificationPublisher
    {
        private readonly HashSet<string> _keys = new(StringComparer.Ordinal);

        public List<NotificationPublishRequest> Requests { get; } = new();
        public List<NotificationPublishRequest> Published { get; } = new();
        public string? FailForUser { get; set; }

        public void SeedExistingKey(string key) => _keys.Add(key);

        public Task<NotificationPublishResult> PublishAsync(
            NotificationPublishRequest request,
            CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            if (FailForUser is not null && request.Audience.UserGuids.Contains(FailForUser))
            {
                throw new InvalidOperationException("推送通道坏了");
            }

            if (request.DedupeKey is not null && !_keys.Add(request.DedupeKey))
            {
                return Task.FromResult(new NotificationPublishResult("existing", 0, Deduplicated: true));
            }

            Published.Add(request);
            return Task.FromResult(new NotificationPublishResult(Guid.NewGuid().ToString("N"), 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(false);
    }

    private sealed class ThrowingPublisher : INotificationPublisher
    {
        public Task<NotificationPublishResult> PublishAsync(
            NotificationPublishRequest request,
            CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("推送通道坏了");

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(false);
    }
}
