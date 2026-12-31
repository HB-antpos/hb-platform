using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Hbpos.Api.Controllers;
using Hbpos.Api.Services;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.ScreenMessages;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;

namespace Hbpos.Api.Tests;

/// <summary>
/// 收银屏消息（设备侧）：本机该显示哪些消息、指纹没变不回内容、第一次下发才写回执、
/// 手持机永远是空列表、确认的幂等 / 找不到 / 截断，以及「设备支持本功能」登记的节流。
/// 假仓储故意不做任何筛选（别的门店、已撤回、已过期的都原样返回），筛选规则全部由服务负责。
/// </summary>
public sealed class ScreenMessageServiceTests
{
    private const string Store = "1013";
    private const string Device = "POS_1013_0256";
    private const string Peer = "POS_1013_0257";
    private const string EmptyHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

    private static readonly DateTimeOffset Now = new(2026, 12, 9, 1, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task Pending_首次拉取返回本机该显示的消息_最早的在前_带图片()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-new", createdMinutesAgo: 5, body: "新的", isUrgent: true));
        harness.Repository.Add(Message("msg-old", createdMinutesAgo: 30, body: "旧的", targetAll: false, devices: [Device]));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-b", "msg-old", "https://cos.example/b", 800, 600, 1));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-a", "msg-old", "https://cos.example/a", null, null, 0));
        // 没有签好下载地址的图片不下发（收银端拿到也下不了）。
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-unsigned", "msg-old", null, 1, 1, 2));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-other", "msg-elsewhere", "https://cos.example/x", 1, 1, 0));

        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, knownHash: null, CancellationToken.None);

        Assert.True(sync.Changed);
        Assert.Equal(Now, sync.ServerTimeUtc);
        Assert.Equal(["msg-old", "msg-new"], sync.Messages!.Select(message => message.Id));
        var old = sync.Messages![0];
        Assert.Equal("旧的", old.Body);
        Assert.False(old.TargetAllDevices);
        Assert.False(old.IsUrgent);
        Assert.Equal("总部 Amy", old.SenderName);
        Assert.Equal(Now.AddMinutes(-30), old.CreatedAtUtc);
        Assert.Equal(TimeSpan.Zero, old.CreatedAtUtc.Offset);
        Assert.Equal(Now.AddHours(6), old.ExpiresAtUtc);
        Assert.Equal(
            [new PosScreenMessageImageDto("img-a", "https://cos.example/a", null, null), new PosScreenMessageImageDto("img-b", "https://cos.example/b", 800, 600)],
            old.Images);
        var latest = sync.Messages[1];
        Assert.True(latest.TargetAllDevices);
        Assert.True(latest.IsUrgent);
        Assert.Empty(latest.Images);
        // 查询用的是认证声明里的门店与设备，时间是注入的时钟。
        Assert.Equal((Store, Device, Now.UtcDateTime), harness.Repository.LastCandidateQuery);
        Assert.Equal(["msg-old", "msg-new"], harness.Repository.LastImageQuery);
    }

    [Fact]
    public async Task Pending_别的门店_已撤回_已过期_没点名本机的都不显示()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("other-store", store: "1042"));
        harness.Repository.Add(Message("revoked", revokedMinutesAgo: 1));
        harness.Repository.Add(Message("expired", expiresInMinutes: -1));
        // 截止时间正好等于现在也算过期（规则是 ExpiresAtUtc > now）。
        harness.Repository.Add(Message("expires-now", expiresInMinutes: 0));
        harness.Repository.Add(Message("named-peer-only", targetAll: false, devices: [Peer]));
        harness.Repository.Add(Message("named-me", targetAll: false, devices: [Peer, Device]));
        harness.Repository.Add(Message("whole-store"));

        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.AndroidTablet, null, CancellationToken.None);

        Assert.Equal(["named-me", "whole-store"], sync.Messages!.Select(message => message.Id).Order());
    }

    [Fact]
    public async Task Pending_本机确认过的不再显示()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("acked-by-me", ackMode: "each"));
        harness.Repository.Add(Message("still-showing", ackMode: "each"));
        harness.Repository.SetReceipt("acked-by-me", Device, deliveredAt: Now.AddMinutes(-9), ackedAt: Now.AddMinutes(-8));

        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.IpadOs, null, CancellationToken.None);

        Assert.Equal(["still-showing"], sync.Messages!.Select(message => message.Id));
    }

    [Fact]
    public async Task Pending_一台确认即可的消息_别的设备确认后本机收起_每台都要确认的仍然显示()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("any-acked-by-peer", ackMode: "any"));
        harness.Repository.Add(Message("each-acked-by-peer", ackMode: "each"));
        harness.Repository.Add(Message("any-only-delivered-to-peer", ackMode: "any"));
        harness.Repository.SetReceipt("any-acked-by-peer", Peer, Now.AddMinutes(-9), Now.AddMinutes(-8));
        harness.Repository.SetReceipt("each-acked-by-peer", Peer, Now.AddMinutes(-9), Now.AddMinutes(-8));
        // 别的设备只是收到了、还没确认，不算「已有设备确认」。
        harness.Repository.SetReceipt("any-only-delivered-to-peer", Peer, Now.AddMinutes(-9), ackedAt: null);

        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);

        Assert.Equal(
            ["any-only-delivered-to-peer", "each-acked-by-peer"],
            sync.Messages!.Select(message => message.Id).Order());
    }

    [Fact]
    public async Task Pending_最多下发10条_取最早的()
    {
        var harness = new Harness();
        for (var index = 1; index <= 12; index++)
        {
            harness.Repository.Add(Message($"msg-{index:00}", createdMinutesAgo: index));
        }

        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);

        Assert.Equal(ScreenMessageService.MaximumMessages, sync.Messages!.Count);
        Assert.Equal("msg-12", sync.Messages[0].Id);
        Assert.Equal("msg-03", sync.Messages[^1].Id);
        // 没下发的两条不写回执，等排到了再写。
        Assert.Equal(10, harness.Repository.Deliveries.Count);
        Assert.DoesNotContain(harness.Repository.Deliveries, write => write.MessageId is "msg-01" or "msg-02");
    }

    [Fact]
    public async Task Pending_指纹没变不回内容_列表变了回完整列表()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1", createdMinutesAgo: 10));
        var first = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);

        var unchanged = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, first.Hash, CancellationToken.None);
        Assert.False(unchanged.Changed);
        Assert.Null(unchanged.Messages);
        Assert.Equal(first.Hash, unchanged.Hash);

        harness.Repository.Add(Message("msg-2", createdMinutesAgo: 1));
        var added = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, first.Hash, CancellationToken.None);
        Assert.True(added.Changed);
        Assert.NotEqual(first.Hash, added.Hash);
        Assert.Equal(["msg-1", "msg-2"], added.Messages!.Select(message => message.Id));

        // 撤回后列表变空：指纹变成空列表的指纹，收银端据此把卡片撤掉。
        harness.Repository.Revoke("msg-1", Now);
        harness.Repository.Revoke("msg-2", Now);
        var emptied = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, added.Hash, CancellationToken.None);
        Assert.True(emptied.Changed);
        Assert.Empty(emptied.Messages!);
        Assert.Equal(EmptyHash, emptied.Hash);
    }

    [Fact]
    public async Task Pending_没有消息时只跑一条查询_首次拉取回空列表_之后回没变化()
    {
        var harness = new Harness();

        var first = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, "", CancellationToken.None);
        Assert.True(first.Changed);
        Assert.Empty(first.Messages!);
        Assert.Equal(EmptyHash, first.Hash);

        var second = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, first.Hash, CancellationToken.None);
        Assert.False(second.Changed);
        Assert.Null(second.Messages);

        Assert.Equal(2, harness.Repository.CandidateQueries);
        Assert.Equal(0, harness.Repository.ImageQueries);
        Assert.Empty(harness.Repository.Deliveries);
        // 两次轮询只登记了一次「设备支持本功能」。
        Assert.Single(harness.Repository.ClientWrites);
    }

    [Fact]
    public void Hash_是消息编号和图片编号有序列表的sha256小写十六进制()
    {
        PosScreenMessageDto Dto(string id, params string[] imageIds) => new(
            id,
            "正文不参与指纹",
            false,
            "发送人不参与指纹",
            true,
            Now,
            Now,
            imageIds.Select(imageId => new PosScreenMessageImageDto(imageId, "https://cos.example/" + imageId, null, null)).ToList());

        var hash = ScreenMessageService.ComputeHash([Dto("msg-1", "img-a", "img-b"), Dto("msg-2")]);

        var expected = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("m:msg-1\ni:img-a\ni:img-b\nm:msg-2\n")));
        Assert.Equal(expected.ToLowerInvariant(), hash);
        Assert.Equal(64, hash.Length);
        Assert.Equal(EmptyHash, ScreenMessageService.ComputeHash([]));
        // 顺序变了、图片挂到另一条消息上，指纹都不同。
        Assert.NotEqual(hash, ScreenMessageService.ComputeHash([Dto("msg-2"), Dto("msg-1", "img-a", "img-b")]));
        Assert.NotEqual(hash, ScreenMessageService.ComputeHash([Dto("msg-1", "img-a"), Dto("msg-2", "img-b")]));
    }

    [Fact]
    public async Task Pending_第一次下发才写回执_之后的轮询不再写_也不覆盖下发时间()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));

        var first = await harness.Service.GetPendingAsync(Store, Device, "AndroidTablet", null, CancellationToken.None);

        var write = Assert.Single(harness.Repository.Deliveries);
        Assert.Equal(new ScreenMessageDeliveryWrite("msg-1", Device, Store, "AndroidTablet", Now.UtcDateTime), write);

        harness.Clock.Advance(TimeSpan.FromSeconds(30));
        await harness.Service.GetPendingAsync(Store, Device, "AndroidTablet", first.Hash, CancellationToken.None);
        await harness.Service.GetPendingAsync(Store, Device, "AndroidTablet", null, CancellationToken.None);

        Assert.Single(harness.Repository.Deliveries);
        Assert.Equal(Now.UtcDateTime, harness.Repository.Receipt("msg-1", Device)!.DeliveredAtUtc);
        Assert.Null(harness.Repository.Receipt("msg-1", Device)!.AckedAtUtc);

        // 同店另一台设备有自己的一行回执。
        await harness.Service.GetPendingAsync(Store, Peer, "Windows", null, CancellationToken.None);
        Assert.Equal(2, harness.Repository.Deliveries.Count);
        Assert.Equal(Now.AddSeconds(30).UtcDateTime, harness.Repository.Receipt("msg-1", Peer)!.DeliveredAtUtc);
    }

    [Fact]
    public async Task Pending_回执写失败不挡消息上屏_下一次轮询补写()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        harness.Repository.FailDelivery = true;

        var first = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);
        Assert.Equal(["msg-1"], first.Messages!.Select(message => message.Id));
        Assert.Null(harness.Repository.Receipt("msg-1", Device));

        // 指纹没变（客户端已经拿到了这条），仍然补写回执。
        harness.Repository.FailDelivery = false;
        var second = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, first.Hash, CancellationToken.None);
        Assert.False(second.Changed);
        Assert.NotNull(harness.Repository.Receipt("msg-1", Device));
    }

    [Theory]
    [InlineData(DeviceSystems.Android)]
    [InlineData(DeviceSystems.Ios)]
    public async Task Pending_手持机永远返回空列表_不读不写任何表(string deviceSystem)
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));

        var first = await harness.Service.GetPendingAsync(Store, Device, deviceSystem, null, CancellationToken.None);
        var second = await harness.Service.GetPendingAsync(Store, Device, deviceSystem, first.Hash, CancellationToken.None);

        Assert.True(first.Changed);
        Assert.Empty(first.Messages!);
        Assert.Equal(EmptyHash, first.Hash);
        Assert.False(second.Changed);
        Assert.Null(second.Messages);
        Assert.Equal(0, harness.Repository.TotalCalls);
    }

    [Theory]
    [InlineData(DeviceSystems.Windows)]
    [InlineData(DeviceSystems.IpadOs)]
    [InlineData(DeviceSystems.AndroidTablet)]
    [InlineData(null)]
    public async Task Pending_收银设备都能收到_安卓平板不会被当成手持机(string? deviceSystem)
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));

        var sync = await harness.Service.GetPendingAsync(Store, Device, deviceSystem, null, CancellationToken.None);

        Assert.Equal(["msg-1"], sync.Messages!.Select(message => message.Id));
    }

    [Fact]
    public async Task Pending_登记设备支持本功能_10分钟内只写一次库_各设备分别计时()
    {
        var harness = new Harness();

        await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        var first = Assert.Single(harness.Repository.ClientWrites);
        Assert.Equal(
            new ScreenMessageClientWrite(Device, Store, "Windows", Now.UtcDateTime, Now.AddMinutes(-10).UtcDateTime),
            first);

        // 每 15 秒轮询一次，9 分 45 秒内都不再写。
        for (var poll = 0; poll < 39; poll++)
        {
            harness.Clock.Advance(TimeSpan.FromSeconds(15));
            await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        }

        Assert.Single(harness.Repository.ClientWrites);

        // 另一台设备第一次出现，立即写它自己的那一行。
        await harness.Service.GetPendingAsync(Store, Peer, "iPadOS", null, CancellationToken.None);
        Assert.Equal(2, harness.Repository.ClientWrites.Count);
        Assert.Equal(Peer, harness.Repository.ClientWrites[1].DeviceCode);

        // 满 10 分钟再写一次。
        harness.Clock.Advance(TimeSpan.FromSeconds(15));
        await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        Assert.Equal(3, harness.Repository.ClientWrites.Count);
        Assert.Equal(Device, harness.Repository.ClientWrites[2].DeviceCode);
        Assert.Equal(Now.AddMinutes(10).UtcDateTime, harness.Repository.ClientWrites[2].NowUtc);
    }

    [Fact]
    public async Task Pending_节流表是进程内单例_换一个请求作用域的服务实例也不会重复写()
    {
        var repository = new FakeRepository();
        var clock = new MutableTime(Now);
        var throttle = new ScreenMessageClientThrottle();

        await new ScreenMessageService(repository, throttle, clock).GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(15));
        await new ScreenMessageService(repository, throttle, clock).GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);

        Assert.Single(repository.ClientWrites);
    }

    [Fact]
    public async Task Pending_登记失败不影响下发_5分钟后才重试()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        harness.Repository.FailClientTouch = true;

        var sync = await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        Assert.Equal(["msg-1"], sync.Messages!.Select(message => message.Id));
        Assert.Equal(1, harness.Repository.ClientTouchAttempts);

        harness.Clock.Advance(TimeSpan.FromMinutes(4));
        await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        Assert.Equal(1, harness.Repository.ClientTouchAttempts);

        harness.Repository.FailClientTouch = false;
        harness.Clock.Advance(TimeSpan.FromMinutes(1));
        await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        Assert.Equal(2, harness.Repository.ClientTouchAttempts);
        Assert.Single(harness.Repository.ClientWrites);
    }

    [Fact]
    public async Task Ack_已下发的消息_写确认人_保留第一次下发时间()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        harness.Clock.Advance(TimeSpan.FromMinutes(3));

        var result = await harness.Service.AckAsync(
            Store,
            Device,
            "Windows",
            "msg-1",
            new PosScreenMessageAckRequest("C007", "Lily", MinimizeCount: 2, AppVersion: "1.0.121"),
            CancellationToken.None);

        Assert.Equal(new PosScreenMessageAckResultDto("msg-1", Now.AddMinutes(3)), result.Result);
        Assert.Null(result.ErrorCode);
        var receipt = harness.Repository.Receipt("msg-1", Device)!;
        Assert.Equal(Now.UtcDateTime, receipt.DeliveredAtUtc);
        Assert.Equal(Now.AddMinutes(3).UtcDateTime, receipt.AckedAtUtc);
        Assert.Equal(("C007", "Lily", 2, "1.0.121"), (receipt.CashierId, receipt.CashierName, receipt.MinimizeCount, receipt.AppVersion));
        Assert.Equal((Store, "Windows"), (receipt.StoreCode, receipt.DeviceSystem));

        // 确认后本机不再显示。
        var sync = await harness.Service.GetPendingAsync(Store, Device, "Windows", null, CancellationToken.None);
        Assert.Empty(sync.Messages!);
    }

    [Fact]
    public async Task Ack_没有回执行时补一行_下发时间等于确认时间_登录页没人登录也能确认()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1", targetAll: false, devices: [Device]));

        var result = await harness.Service.AckAsync(
            Store,
            Device,
            "iPadOS",
            " msg-1 ",
            new PosScreenMessageAckRequest(null, null),
            CancellationToken.None);

        Assert.Equal(Now, result.Result!.AckedAtUtc);
        var receipt = harness.Repository.Receipt("msg-1", Device)!;
        Assert.Equal(Now.UtcDateTime, receipt.DeliveredAtUtc);
        Assert.Equal(Now.UtcDateTime, receipt.AckedAtUtc);
        Assert.Null(receipt.CashierId);
        Assert.Null(receipt.CashierName);
        Assert.Equal(0, receipt.MinimizeCount);
        Assert.Null(receipt.AppVersion);
    }

    [Fact]
    public async Task Ack_幂等_再确认一次返回原来的确认时间_不覆盖确认人()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        var first = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C007", "Lily", 1, "1.0.121"), CancellationToken.None);

        harness.Clock.Advance(TimeSpan.FromMinutes(5));
        var second = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C009", "Tom", 7, "1.0.122"), CancellationToken.None);

        Assert.Equal(first.Result, second.Result);
        Assert.Equal(Now, second.Result!.AckedAtUtc);
        Assert.Single(harness.Repository.Acks);
        var receipt = harness.Repository.Receipt("msg-1", Device)!;
        Assert.Equal(("C007", "Lily", 1, "1.0.121"), (receipt.CashierId, receipt.CashierName, receipt.MinimizeCount, receipt.AppVersion));

        // 确认成功之后消息被撤回，重试的确认仍然拿到原来的结果。
        harness.Repository.Revoke("msg-1", harness.Clock.GetUtcNow());
        var afterRevoke = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C009", "Tom"), CancellationToken.None);
        Assert.Equal(first.Result, afterRevoke.Result);
    }

    [Fact]
    public async Task Ack_并发下仓储已有确认时_以库里的确认时间为准()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        // 模拟：服务读状态时还没确认，写入前另一个请求先写了确认（MERGE 不会覆盖，读回的是先写的那次）。
        harness.Repository.BeforeAck = () =>
            harness.Repository.SetReceipt("msg-1", Device, Now.AddMinutes(-2), Now.AddSeconds(-1), cashierName: "先到的人");

        var result = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C009", "后到的人"), CancellationToken.None);

        Assert.Equal(Now.AddSeconds(-1), result.Result!.AckedAtUtc);
        Assert.Equal("先到的人", harness.Repository.Receipt("msg-1", Device)!.CashierName);
    }

    [Fact]
    public async Task Ack_一台确认即可的消息被别的设备先确认了_本机的确认照常记下()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1", ackMode: "any"));
        harness.Repository.SetReceipt("msg-1", Peer, Now.AddMinutes(-2), Now.AddMinutes(-1));

        var result = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C007", "Lily"), CancellationToken.None);

        Assert.Equal(Now, result.Result!.AckedAtUtc);
        Assert.Equal(Now.AddMinutes(-1).UtcDateTime, harness.Repository.Receipt("msg-1", Peer)!.AckedAtUtc);
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("other-store")]
    [InlineData("named-peer-only")]
    [InlineData("revoked")]
    [InlineData("expired")]
    [InlineData("expires-now")]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("0123456789012345678901234567890123456")]
    public async Task Ack_找不到_别的门店_没点名本机_已撤回_已过期_都返回找不到_不写库(string messageId)
    {
        var harness = new Harness();
        harness.Repository.Add(Message("other-store", store: "1042"));
        harness.Repository.Add(Message("named-peer-only", targetAll: false, devices: [Peer]));
        harness.Repository.Add(Message("revoked", revokedMinutesAgo: 1));
        harness.Repository.Add(Message("expired", expiresInMinutes: -1));
        harness.Repository.Add(Message("expires-now", expiresInMinutes: 0));
        // 37 个字符的编号超过列宽，不会去查库。
        harness.Repository.Add(Message("0123456789012345678901234567890123456"));

        var result = await harness.Service.AckAsync(Store, Device, "Windows", messageId, new PosScreenMessageAckRequest("C007", "Lily"), CancellationToken.None);

        Assert.Null(result.Result);
        Assert.Equal(ScreenMessageService.NotFoundCode, result.ErrorCode);
        Assert.Equal("SCREEN_MESSAGE_NOT_FOUND", result.ErrorCode);
        Assert.Empty(harness.Repository.Acks);
        Assert.Empty(harness.Repository.AllReceipts);
    }

    [Theory]
    [InlineData(DeviceSystems.Android)]
    [InlineData(DeviceSystems.Ios)]
    public async Task Ack_手持机一律找不到_不读不写任何表(string deviceSystem)
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));

        var result = await harness.Service.AckAsync(Store, Device, deviceSystem, "msg-1", new PosScreenMessageAckRequest("C007", "Lily"), CancellationToken.None);

        Assert.Equal(ScreenMessageService.NotFoundCode, result.ErrorCode);
        Assert.Equal(0, harness.Repository.TotalCalls);
    }

    [Fact]
    public async Task Ack_回执表不存在时按找不到处理()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        harness.Repository.ReceiptTableMissing = true;

        var result = await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest("C007", "Lily"), CancellationToken.None);

        Assert.Null(result.Result);
        Assert.Equal(ScreenMessageService.NotFoundCode, result.ErrorCode);
    }

    [Theory]
    [InlineData(-5, 0)]
    [InlineData(0, 0)]
    [InlineData(37, 37)]
    [InlineData(10_000, 10_000)]
    [InlineData(10_001, 10_000)]
    [InlineData(int.MaxValue, 10_000)]
    public async Task Ack_收起次数夹到0到10000(int reported, int stored)
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));

        await harness.Service.AckAsync(Store, Device, "Windows", "msg-1", new PosScreenMessageAckRequest(null, null, reported), CancellationToken.None);

        Assert.Equal(stored, Assert.Single(harness.Repository.Acks).MinimizeCount);
    }

    [Fact]
    public async Task Ack_收银员编号_姓名_版本号_设备系统都截断到列宽_空白当作没有()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("msg-1"));
        harness.Repository.Add(Message("msg-2"));

        await harness.Service.AckAsync(
            $" {Store} ",
            $" {Device} ",
            new string('s', 40),
            "msg-1",
            new PosScreenMessageAckRequest(new string('i', 70), "  " + new string('名', 120) + "  ", 0, new string('v', 80)),
            CancellationToken.None);
        await harness.Service.AckAsync(Store, Device, "  ", "msg-2", new PosScreenMessageAckRequest("  ", "", 0, " "), CancellationToken.None);

        var clipped = harness.Repository.Acks[0];
        Assert.Equal((Store, Device), (clipped.StoreCode, clipped.DeviceCode));
        Assert.Equal(new string('s', 32), clipped.DeviceSystem);
        Assert.Equal(new string('i', 64), clipped.CashierId);
        Assert.Equal(new string('名', 100), clipped.CashierName);
        Assert.Equal(new string('v', 64), clipped.AppVersion);
        Assert.Equal(Now.UtcDateTime, clipped.NowUtc);
        var blank = harness.Repository.Acks[1];
        Assert.Null(blank.DeviceSystem);
        Assert.Null(blank.CashierId);
        Assert.Null(blank.CashierName);
        Assert.Null(blank.AppVersion);
    }

    [Fact]
    public void Sql_每条语句都先判断表是否存在_部署顺序出错不报500()
    {
        foreach (var sql in new[] { SqlSugarScreenMessageRepository.PendingSql, SqlSugarScreenMessageRepository.FindSql })
        {
            Assert.StartsWith("IF OBJECT_ID(N'[dbo].[PosScreenMessage]', N'U') IS NOT NULL", sql, StringComparison.Ordinal);
            Assert.Contains("OBJECT_ID(N'[dbo].[PosScreenMessageDevice]', N'U') IS NOT NULL", sql, StringComparison.Ordinal);
            Assert.Contains("OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NOT NULL", sql, StringComparison.Ordinal);
            Assert.Contains("WHERE 1 = 0", sql, StringComparison.Ordinal);
        }

        Assert.StartsWith("IF OBJECT_ID(N'[dbo].[PosScreenMessageImage]', N'U') IS NOT NULL", SqlSugarScreenMessageRepository.ImagesSql, StringComparison.Ordinal);
        Assert.Contains("WHERE 1 = 0", SqlSugarScreenMessageRepository.ImagesSql, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NULL", SqlSugarScreenMessageRepository.MarkDeliveredSql, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[PosScreenMessageReceipt]', N'U') IS NULL", SqlSugarScreenMessageRepository.AckSql, StringComparison.Ordinal);
        Assert.Contains("IF OBJECT_ID(N'[dbo].[PosScreenMessageClient]', N'U') IS NULL", SqlSugarScreenMessageRepository.TouchClientSql, StringComparison.Ordinal);
    }

    [Fact]
    public void Sql_轮询查询按门店和截止时间走索引_写入都用MERGE加HOLDLOCK()
    {
        var pending = SqlSugarScreenMessageRepository.PendingSql;
        Assert.Contains("WHERE m.[StoreCode] = @StoreCode", pending, StringComparison.Ordinal);
        Assert.Contains("AND m.[ExpiresAtUtc] > @NowUtc", pending, StringComparison.Ordinal);
        Assert.Contains("AND m.[RevokedAtUtc] IS NULL", pending, StringComparison.Ordinal);
        // 本机的目标与回执都按认证声明里的设备编号取，不会读到别的设备的回执。
        Assert.Contains("d.[DeviceCode] = @DeviceCode", pending, StringComparison.Ordinal);
        Assert.Contains("r.[DeviceCode] = @DeviceCode", pending, StringComparison.Ordinal);

        // 确认前的查找限定本店，但不筛撤回 / 过期（已确认过的要能原样返回）。
        var find = SqlSugarScreenMessageRepository.FindSql;
        Assert.Contains("WHERE m.[Id] = @MessageId", find, StringComparison.Ordinal);
        Assert.Contains("AND m.[StoreCode] = @StoreCode", find, StringComparison.Ordinal);
        Assert.DoesNotContain("@NowUtc", find, StringComparison.Ordinal);

        Assert.Contains("MERGE [dbo].[PosScreenMessageReceipt] WITH (HOLDLOCK)", SqlSugarScreenMessageRepository.MarkDeliveredSql, StringComparison.Ordinal);
        // 下发回执只插不改：没有 WHEN MATCHED 分支，已有的下发时间不会被覆盖。
        Assert.DoesNotContain("WHEN MATCHED", SqlSugarScreenMessageRepository.MarkDeliveredSql, StringComparison.Ordinal);
        Assert.Contains("MERGE [dbo].[PosScreenMessageReceipt] WITH (HOLDLOCK)", SqlSugarScreenMessageRepository.AckSql, StringComparison.Ordinal);
        // 已确认过的行不更新（幂等、不覆盖确认人）。
        Assert.Contains("WHEN MATCHED AND target.[AckedAtUtc] IS NULL THEN UPDATE", SqlSugarScreenMessageRepository.AckSql, StringComparison.Ordinal);
        Assert.Contains("MERGE [dbo].[PosScreenMessageClient] WITH (HOLDLOCK)", SqlSugarScreenMessageRepository.TouchClientSql, StringComparison.Ordinal);
        Assert.Contains("target.[LastSeenAtUtc] <= @StaleBeforeUtc", SqlSugarScreenMessageRepository.TouchClientSql, StringComparison.Ordinal);
        // 主后台负责推送的列，这里不碰。
        Assert.DoesNotContain("SenderNotifiedAtUtc", SqlSugarScreenMessageRepository.AckSql + SqlSugarScreenMessageRepository.MarkDeliveredSql, StringComparison.Ordinal);
    }

    [Fact]
    public void AddHbposApiServices_注册收银屏消息服务_节流表是单例()
    {
        var services = new ServiceCollection();

        services.AddHbposApiServices();

        var service = Assert.Single(services, descriptor => descriptor.ServiceType == typeof(IScreenMessageService));
        Assert.Equal(typeof(ScreenMessageService), service.ImplementationType);
        Assert.Equal(ServiceLifetime.Scoped, service.Lifetime);
        var repository = Assert.Single(services, descriptor => descriptor.ServiceType == typeof(IScreenMessageRepository));
        Assert.Equal(typeof(SqlSugarScreenMessageRepository), repository.ImplementationType);
        Assert.Equal(ServiceLifetime.Scoped, repository.Lifetime);
        var throttle = Assert.Single(services, descriptor => descriptor.ServiceType == typeof(ScreenMessageClientThrottle));
        Assert.Equal(ServiceLifetime.Singleton, throttle.Lifetime);
    }

    [Fact]
    public async Task Controller_门店设备和设备系统只取认证声明()
    {
        var service = new RecordingService
        {
            Sync = new PosScreenMessageSyncDto(false, EmptyHash, null, Now),
            Ack = new PosScreenMessageAckLookupResult(new PosScreenMessageAckResultDto("msg-1", Now))
        };
        var controller = CreateController(service, Store, Device, DeviceSystems.AndroidTablet);

        var pending = await controller.Pending("known", CancellationToken.None);
        var request = new PosScreenMessageAckRequest("C007", "Lily", 1, "1.0.121");
        var ack = await controller.Ack("msg-1", request, CancellationToken.None);

        var pendingBody = Assert.IsType<ApiResult<PosScreenMessageSyncDto>>(Assert.IsType<OkObjectResult>(pending.Result).Value);
        Assert.True(pendingBody.Success);
        Assert.Same(service.Sync, pendingBody.Data);
        Assert.Equal((Store, Device, DeviceSystems.AndroidTablet, "known"), service.PendingCall);
        var ackBody = Assert.IsType<ApiResult<PosScreenMessageAckResultDto>>(Assert.IsType<OkObjectResult>(ack.Result).Value);
        Assert.Equal(new PosScreenMessageAckResultDto("msg-1", Now), ackBody.Data);
        Assert.Equal((Store, Device, DeviceSystems.AndroidTablet, "msg-1", request), service.AckCall);
    }

    [Fact]
    public async Task 名单比对提醒_只下发给声明支持的收银端_带相似度与两张照片各是什么_普通消息不受影响()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("hit", createdMinutesAgo: 2, isUrgent: true));
        harness.Repository.Add(Message("normal", createdMinutesAgo: 1));
        harness.Repository.FaceHits.Add(new ScreenMessageFaceHitRow("hit", 97, Now.AddMinutes(-3).UtcDateTime));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-cap", "hit", "https://hb.example/c", null, null, 1));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-ref", "hit", "https://hb.example/r", null, null, 0));
        harness.Repository.Images.Add(new ScreenMessageImageRow("img-n", "normal", "https://cos.example/n", null, null, 0));

        var old = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);
        Assert.Equal(["normal"], old.Messages!.Select(message => message.Id));
        // 没下发就不能写「已下发」回执。
        Assert.Null(harness.Repository.Receipt("hit", Device));

        var sync = await harness.Service.GetPendingAsync(
            Store, Device, DeviceSystems.Windows, null, CancellationToken.None, supportsFaceHit: true);
        var hit = sync.Messages![0];
        Assert.Equal((PosScreenMessageKinds.FaceHit, 97, Now.AddMinutes(-3)), (hit.Kind, hit.ScorePercent, hit.CapturedAtUtc));
        Assert.Equal(["reference", "capture"], hit.Images.Select(image => image.Role));
        var normal = sync.Messages[1];
        Assert.Null(normal.Kind);
        Assert.Null(normal.Images[0].Role);
    }

    [Fact]
    public async Task 名单比对提醒_不占旧版收银端的十条名额()
    {
        var harness = new Harness();
        for (var index = 0; index < ScreenMessageService.MaximumMessages; index++)
        {
            harness.Repository.Add(Message($"hit-{index}", createdMinutesAgo: 60 - index));
            harness.Repository.FaceHits.Add(new ScreenMessageFaceHitRow($"hit-{index}", 95, Now.UtcDateTime));
        }

        harness.Repository.Add(Message("normal", createdMinutesAgo: 1));
        var sync = await harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None);
        Assert.Equal(["normal"], sync.Messages!.Select(message => message.Id));
    }

    [Fact]
    public async Task 名单比对标记查不出来时_这次轮询失败_不把照片当普通消息下发()
    {
        var harness = new Harness();
        harness.Repository.Add(Message("maybe-hit"));
        harness.Repository.FailFaceHits = true;

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            harness.Service.GetPendingAsync(Store, Device, DeviceSystems.Windows, null, CancellationToken.None));
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("other", false)]
    [InlineData("other, face-hit", true)]
    public async Task Controller_只有声明了能力才算支持名单比对提醒(string? caps, bool expected)
    {
        var service = new RecordingService { Sync = new PosScreenMessageSyncDto(false, EmptyHash, null, Now) };
        await CreateController(service, Store, Device, DeviceSystems.Windows).Pending(null, CancellationToken.None, caps);
        Assert.Equal(expected, service.SupportsFaceHit);
    }

    [Fact]
    public async Task Controller_确认找不到返回404和约定的错误码()
    {
        var service = new RecordingService
        {
            Ack = new PosScreenMessageAckLookupResult(null, ScreenMessageService.NotFoundCode, "消息不存在、已撤回或已过期")
        };
        var controller = CreateController(service, Store, Device, DeviceSystems.Windows);

        var ack = await controller.Ack("gone", new PosScreenMessageAckRequest(null, null), CancellationToken.None);

        var notFound = Assert.IsType<NotFoundObjectResult>(ack.Result);
        var body = Assert.IsType<ApiResult<PosScreenMessageAckResultDto>>(notFound.Value);
        Assert.False(body.Success);
        Assert.Equal("SCREEN_MESSAGE_NOT_FOUND", body.ErrorCode);
    }

    [Theory]
    [InlineData(null, Device)]
    [InlineData(Store, null)]
    [InlineData(" ", Device)]
    public async Task Controller_缺门店或设备声明返回401_不调用服务(string? storeCode, string? deviceCode)
    {
        var service = new RecordingService();
        var controller = CreateController(service, storeCode, deviceCode, DeviceSystems.Windows);

        var pending = await controller.Pending(null, CancellationToken.None);
        var ack = await controller.Ack("msg-1", new PosScreenMessageAckRequest(null, null), CancellationToken.None);

        var pendingBody = Assert.IsType<ApiResult<PosScreenMessageSyncDto>>(Assert.IsType<UnauthorizedObjectResult>(pending.Result).Value);
        Assert.Equal("DEVICE_SCOPE_CLAIM_MISSING", pendingBody.ErrorCode);
        Assert.IsType<UnauthorizedObjectResult>(ack.Result);
        Assert.Null(service.PendingCall);
        Assert.Null(service.AckCall);
    }

    private static ScreenMessagesController CreateController(
        IScreenMessageService service,
        string? storeCode,
        string? deviceCode,
        string? deviceSystem)
    {
        var claims = new List<Claim>();
        if (storeCode is not null)
        {
            claims.Add(new Claim(DeviceAuthConstants.StoreCodeClaim, storeCode));
        }

        if (deviceCode is not null)
        {
            claims.Add(new Claim(DeviceAuthConstants.DeviceCodeClaim, deviceCode));
        }

        if (deviceSystem is not null)
        {
            claims.Add(new Claim(DeviceAuthConstants.DeviceSystemClaim, deviceSystem));
        }

        return new ScreenMessagesController(service)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = new ClaimsPrincipal(new ClaimsIdentity(claims, DeviceAuthConstants.Scheme))
                }
            }
        };
    }

    private static StoredMessage Message(
        string id,
        string store = Store,
        bool targetAll = true,
        string[]? devices = null,
        string ackMode = "any",
        int createdMinutesAgo = 10,
        int expiresInMinutes = 360,
        int? revokedMinutesAgo = null,
        string body = "请把门口的促销牌换成新的",
        bool isUrgent = false) => new(
        id,
        store,
        targetAll,
        devices ?? [],
        body,
        isUrgent,
        ackMode,
        // 数据库读出来的 datetime2 是 Kind = Unspecified 的 UTC 时间，这里照样造。
        DateTime.SpecifyKind(Now.AddMinutes(expiresInMinutes).UtcDateTime, DateTimeKind.Unspecified),
        "总部 Amy",
        DateTime.SpecifyKind(Now.AddMinutes(-createdMinutesAgo).UtcDateTime, DateTimeKind.Unspecified))
    {
        RevokedAtUtc = revokedMinutesAgo is { } minutes ? Now.AddMinutes(-minutes).UtcDateTime : null
    };

    private sealed class Harness
    {
        public FakeRepository Repository { get; } = new();
        public MutableTime Clock { get; } = new(Now);
        public ScreenMessageService Service { get; }

        public Harness()
        {
            Service = new ScreenMessageService(Repository, new ScreenMessageClientThrottle(), Clock);
        }
    }

    private sealed record StoredMessage(
        string Id,
        string StoreCode,
        bool TargetAllDevices,
        string[] DeviceCodes,
        string Body,
        bool IsUrgent,
        string AckMode,
        DateTime ExpiresAtUtc,
        string SenderName,
        DateTime CreatedAtUtc)
    {
        public DateTime? RevokedAtUtc { get; set; }
    }

    private sealed class StoredReceipt
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? DeviceSystem { get; set; }
        public DateTime DeliveredAtUtc { get; set; }
        public DateTime? AckedAtUtc { get; set; }
        public string? CashierId { get; set; }
        public string? CashierName { get; set; }
        public int MinimizeCount { get; set; }
        public string? AppVersion { get; set; }
    }

    /// <summary>
    /// 内存里的假仓储。读取不做任何筛选（所有门店、撤回、过期的消息都返回），只按设备算出每行的状态；
    /// 写入按真实 SQL 的 MERGE 语义：下发回执只插不改，确认不覆盖已有的确认。
    /// </summary>
    private sealed class FakeRepository : IScreenMessageRepository
    {
        private readonly List<StoredMessage> messages = [];
        private readonly Dictionary<(string MessageId, string DeviceCode), StoredReceipt> receipts = [];

        public List<ScreenMessageImageRow> Images { get; } = [];
        public List<ScreenMessageFaceHitRow> FaceHits { get; } = [];
        public bool FailFaceHits { get; set; }
        public List<ScreenMessageDeliveryWrite> Deliveries { get; } = [];
        public List<ScreenMessageAckWrite> Acks { get; } = [];
        public List<ScreenMessageClientWrite> ClientWrites { get; } = [];
        public int CandidateQueries { get; private set; }
        public int FindQueries { get; private set; }
        public int ImageQueries { get; private set; }
        public int ClientTouchAttempts { get; private set; }
        public (string Store, string Device, DateTime NowUtc)? LastCandidateQuery { get; private set; }
        public IReadOnlyList<string>? LastImageQuery { get; private set; }
        public bool FailDelivery { get; set; }
        public bool FailClientTouch { get; set; }
        public bool ReceiptTableMissing { get; set; }
        public Action? BeforeAck { get; set; }

        public int TotalCalls =>
            CandidateQueries + FindQueries + ImageQueries + ClientTouchAttempts + Deliveries.Count + Acks.Count;

        public IReadOnlyCollection<StoredReceipt> AllReceipts => receipts.Values;

        public void Add(StoredMessage message) => messages.Add(message);

        public void Revoke(string messageId, DateTimeOffset at) =>
            messages.Single(message => message.Id == messageId).RevokedAtUtc = at.UtcDateTime;

        public StoredReceipt? Receipt(string messageId, string deviceCode) =>
            receipts.GetValueOrDefault((messageId, deviceCode));

        public void SetReceipt(
            string messageId,
            string deviceCode,
            DateTimeOffset deliveredAt,
            DateTimeOffset? ackedAt,
            string? cashierName = null) =>
            receipts[(messageId, deviceCode)] = new StoredReceipt
            {
                StoreCode = Store,
                DeliveredAtUtc = deliveredAt.UtcDateTime,
                AckedAtUtc = ackedAt?.UtcDateTime,
                CashierName = cashierName
            };

        public Task<IReadOnlyList<ScreenMessageCandidate>> GetStoreCandidatesAsync(
            string storeCode,
            string deviceCode,
            DateTime nowUtc,
            CancellationToken cancellationToken)
        {
            CandidateQueries++;
            LastCandidateQuery = (storeCode, deviceCode, nowUtc);
            // 故意倒序返回：顺序由服务负责。
            IReadOnlyList<ScreenMessageCandidate> rows = messages
                .Select(message => Project(message, deviceCode))
                .Reverse()
                .ToList();
            return Task.FromResult(rows);
        }

        public Task<ScreenMessageCandidate?> FindAsync(
            string messageId,
            string storeCode,
            string deviceCode,
            CancellationToken cancellationToken)
        {
            FindQueries++;
            var message = messages.SingleOrDefault(item => item.Id == messageId);
            return Task.FromResult(message is null ? null : Project(message, deviceCode));
        }

        public Task<IReadOnlyList<ScreenMessageImageRow>> GetImagesAsync(
            IReadOnlyList<string> messageIds,
            CancellationToken cancellationToken)
        {
            ImageQueries++;
            LastImageQuery = messageIds;
            IReadOnlyList<ScreenMessageImageRow> rows = Images
                .Where(image => messageIds.Contains(image.MessageId))
                .ToList();
            return Task.FromResult(rows);
        }

        public Task<IReadOnlyList<ScreenMessageFaceHitRow>> GetFaceHitsAsync(
            string storeCode,
            DateTime nowUtc,
            CancellationToken cancellationToken) =>
            FailFaceHits
                ? throw new InvalidOperationException("模拟查询失败")
                : Task.FromResult<IReadOnlyList<ScreenMessageFaceHitRow>>(FaceHits);

        public Task MarkDeliveredAsync(ScreenMessageDeliveryWrite write, CancellationToken cancellationToken)
        {
            if (FailDelivery)
            {
                throw new InvalidOperationException("模拟写回执失败");
            }

            Deliveries.Add(write);
            receipts.TryAdd((write.MessageId, write.DeviceCode), new StoredReceipt
            {
                StoreCode = write.StoreCode,
                DeviceSystem = write.DeviceSystem,
                DeliveredAtUtc = write.NowUtc
            });
            return Task.CompletedTask;
        }

        public Task<DateTime?> AckAsync(ScreenMessageAckWrite write, CancellationToken cancellationToken)
        {
            BeforeAck?.Invoke();
            Acks.Add(write);
            if (ReceiptTableMissing)
            {
                return Task.FromResult<DateTime?>(null);
            }

            if (!receipts.TryGetValue((write.MessageId, write.DeviceCode), out var receipt))
            {
                receipt = new StoredReceipt
                {
                    StoreCode = write.StoreCode,
                    DeviceSystem = write.DeviceSystem,
                    DeliveredAtUtc = write.NowUtc
                };
                receipts[(write.MessageId, write.DeviceCode)] = receipt;
            }

            if (receipt.AckedAtUtc is null)
            {
                receipt.AckedAtUtc = write.NowUtc;
                receipt.CashierId = write.CashierId;
                receipt.CashierName = write.CashierName;
                receipt.MinimizeCount = write.MinimizeCount;
                receipt.AppVersion = write.AppVersion;
                receipt.DeviceSystem = write.DeviceSystem ?? receipt.DeviceSystem;
            }

            return Task.FromResult(receipt.AckedAtUtc);
        }

        public Task TouchClientAsync(ScreenMessageClientWrite write, CancellationToken cancellationToken)
        {
            ClientTouchAttempts++;
            if (FailClientTouch)
            {
                throw new InvalidOperationException("模拟登记失败");
            }

            ClientWrites.Add(write);
            return Task.CompletedTask;
        }

        private ScreenMessageCandidate Project(StoredMessage message, string deviceCode)
        {
            var own = Receipt(message.Id, deviceCode);
            return new ScreenMessageCandidate(
                message.Id,
                message.StoreCode,
                message.TargetAllDevices,
                message.Body,
                message.IsUrgent,
                message.AckMode,
                message.ExpiresAtUtc,
                message.SenderName,
                message.CreatedAtUtc,
                message.RevokedAtUtc,
                message.DeviceCodes.Contains(deviceCode),
                own?.DeliveredAtUtc,
                own?.AckedAtUtc,
                receipts.Any(item => item.Key.MessageId == message.Id && item.Value.AckedAtUtc is not null));
        }
    }

    private sealed class RecordingService : IScreenMessageService
    {
        public PosScreenMessageSyncDto? Sync { get; init; }
        public PosScreenMessageAckLookupResult? Ack { get; init; }
        public bool? SupportsFaceHit { get; private set; }
        public (string Store, string Device, string? System, string? KnownHash)? PendingCall { get; private set; }
        public (string Store, string Device, string? System, string? MessageId, PosScreenMessageAckRequest Request)? AckCall { get; private set; }

        public Task<PosScreenMessageSyncDto> GetPendingAsync(
            string storeCode,
            string deviceCode,
            string? deviceSystem,
            string? knownHash,
            CancellationToken cancellationToken,
            bool supportsFaceHit = false,
            bool supportsBalloonBooking = false)
        {
            SupportsFaceHit = supportsFaceHit;
            PendingCall = (storeCode, deviceCode, deviceSystem, knownHash);
            return Task.FromResult(Sync!);
        }

        public Task<PosScreenMessageAckLookupResult> AckAsync(
            string storeCode,
            string deviceCode,
            string? deviceSystem,
            string? messageId,
            PosScreenMessageAckRequest request,
            CancellationToken cancellationToken)
        {
            AckCall = (storeCode, deviceCode, deviceSystem, messageId, request);
            return Task.FromResult(Ack!);
        }
    }

    private sealed class MutableTime(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset now = start;

        public override DateTimeOffset GetUtcNow() => now;

        public void Advance(TimeSpan by) => now += by;
    }
}
