using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>群聊推送：只排进推送队列，不进收件箱、不走实时通道；主库里的正文 7 天后删掉。</summary>
public sealed class ChatPushTests : IDisposable
{
    private readonly PushTestDatabase _database = new();
    private readonly PushTestClock _clock = new(PushTestDatabase.Start);
    private readonly PushOptionsMonitor _options = new(new ExpoPushOptions { Enabled = true });
    private readonly Mock<INotificationRealtimeDispatcher> _realtime = new(MockBehavior.Strict);

    public ChatPushTests()
    {
        _database.SeedUser("mia");
        _database.SeedUser("ava");
        _database.SeedUser("gone", active: false);
    }

    public void Dispose() => _database.Dispose();

    [Fact]
    public async Task 推送_每台手机一行_内容原样_不写收件人行_不走实时通道()
    {
        _database.SeedDevice("mia", PushTestTokens.Make("m1"));
        _database.SeedDevice("mia", PushTestTokens.Make("m2"));
        _database.SeedDevice("gone", PushTestTokens.Make("g1"));

        // 实时通道是严格桩：一旦被调用测试就失败。
        var result = await Service().SendAsync(Request(["mia", "ava", "gone"]), default);

        Assert.Equal(new ChatPushResult(2, false), result);
        Assert.Empty(_database.Db.Queryable<AppNotificationRecipient>().ToList());
        var deliveries = _database.Db.Queryable<AppPushDelivery>().ToList();
        Assert.All(deliveries, row => Assert.Equal("mia", row.UserGUID));
        var notification = Assert.Single(_database.Db.Queryable<AppNotification>().ToList());
        Assert.Equal(AppNotificationTypes.ChatMessage, notification.Type);
        Assert.Equal("chat:msg-1", notification.DedupeKey);
        Assert.Equal(new DateTime(2026, 10, 17, 3, 0, 0), notification.ExpiresAtUtc);

        // 锁屏上直接显示群名和消息内容，并带上会话编号供点开跳转。
        var message = ExpoPushContent.Build(notification, "token", new ExpoPushOptions(), _clock.Now);
        Assert.Equal(("1042 门店群", "Mia：价签打好了"), (message.Title, message.Body));
        Assert.Equal("c-1", message.Data["conversationId"]);
        Assert.Equal(AppNotificationTypes.ChatMessage, message.Data["type"]);
    }

    [Fact]
    public async Task 推送_没有手机可推或总开关没开_正文不留在主库()
    {
        Assert.Equal(new ChatPushResult(0, false), await Service().SendAsync(Request(["ava"]), default));

        _database.SeedDevice("mia", PushTestTokens.Make("m1"));
        _options.Value = new ExpoPushOptions { Enabled = false };
        Assert.Equal(new ChatPushResult(0, false), await Service().SendAsync(Request(["mia"]), default));

        Assert.Empty(_database.Db.Queryable<AppNotification>().ToList());
        Assert.Empty(_database.Db.Queryable<AppPushDelivery>().ToList());
    }

    [Fact]
    public async Task 推送_同一条消息重复请求只发一次()
    {
        _database.SeedDevice("mia", PushTestTokens.Make("m1"));

        Assert.Equal(new ChatPushResult(1, false), await Service().SendAsync(Request(["mia"]), default));
        Assert.Equal(new ChatPushResult(0, true), await Service().SendAsync(Request(["mia"]), default));

        Assert.Single(_database.Db.Queryable<AppPushDelivery>().ToList());
    }

    [Theory]
    [InlineData("", "正文")]
    [InlineData("群名", " ")]
    public async Task 推送_标题或正文为空_报参数错误(string title, string body) =>
        await Assert.ThrowsAsync<ArgumentException>(() =>
            Service().SendAsync(Request(["mia"]) with { Title = title, Body = body }, default));

    [Fact]
    public async Task 推送_外层事务没结束就调用_直接报错()
    {
        var context = _database.Context;
        await context.Db.Ado.BeginTranAsync();
        try
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => Service(context).SendAsync(Request(["mia"]), default));
        }
        finally
        {
            await context.Db.Ado.RollbackTranAsync();
        }
    }

    [Fact]
    public async Task 清理_只删7天前的群聊推送_其他通知和近期的都不动()
    {
        var device = _database.SeedDevice("mia", PushTestTokens.Make("m1"));
        var old = _clock.Now.AddDays(-7).AddMinutes(-1);
        var oldChat = _database.SeedNotification(AppNotificationTypes.ChatMessage, createdAt: old);
        var recentChat = _database.SeedNotification(AppNotificationTypes.ChatMessage, createdAt: _clock.Now.AddDays(-7).AddMinutes(1));
        var oldOther = _database.SeedNotification(AppNotificationTypes.StorePriceUpdates, createdAt: old);
        foreach (var notification in new[] { oldChat, recentChat, oldOther })
        {
            _database.SeedDelivery(notification.NotificationId, device, AppPushDeliveryStates.Delivered, notification.CreatedAtUtc);
        }

        var sender = new ExpoPushSender(
            _database.Context,
            new PushStubHttpClientFactory(new PushStubHandler(PushStubHandler.OkTicketsFor)),
            _options,
            _clock,
            NullLogger<ExpoPushSender>.Instance);

        Assert.Equal(1, await sender.CleanupChatMessagesAsync(default));
        Assert.Equal(0, await sender.CleanupChatMessagesAsync(default));

        string[] kept = [recentChat.NotificationId, oldOther.NotificationId];
        Assert.Equal(kept.Order(), _database.Db.Queryable<AppNotification>().Select(row => row.NotificationId).ToList().Order());
        Assert.Equal(kept.Order(), _database.Db.Queryable<AppPushDelivery>().Select(row => row.NotificationId).ToList().Order());
    }

    private static ChatPushRequest Request(string[] userGuids) => new(
        userGuids,
        "1042 门店群",
        "Mia：价签打好了",
        new Dictionary<string, string> { ["conversationId"] = "c-1" },
        "msg-1",
        // 没带时区标记的时间按 UTC 处理。
        new DateTime(2026, 10, 17, 3, 0, 0, DateTimeKind.Unspecified));

    private ChatPushService Service(SqlSugarContext? context = null)
    {
        context ??= _database.Context;
        return new ChatPushService(new NotificationPublisher(
            context,
            new NotificationRecipientResolver(context, Mock.Of<IRoleService>(), NullLogger<NotificationRecipientResolver>.Instance),
            _realtime.Object,
            _clock,
            NullLogger<NotificationPublisher>.Instance,
            _options));
    }
}
