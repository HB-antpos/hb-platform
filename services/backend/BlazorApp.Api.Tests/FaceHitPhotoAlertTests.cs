using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 名单比对成功后的照片提醒（docs/plans/2026-12-24-face-hit-photo-alert.md）：
/// 30 分钟合并、结论联动、收银端消息、照片一次性地址、收银端开关的合规闸门。
/// </summary>
public sealed class FaceHitPhotoAlertTests : IDisposable
{
    private const string Store = FaceMatchTestDatabase.QldStore;
    private static readonly string Person = new('1', 32);
    private const string ReferenceKey = "face-match/unwelcome/1/a.jpg";
    private readonly FaceMatchTestHarness _h = new();

    public void Dispose() => _h.Dispose();

    // ---------- 合并 ----------

    [Fact]
    public async Task 离上一次拍到不超过30分钟就并入同一条_窗口随每次拍到往后滑_只提醒一次()
    {
        var first = await HitAsync(minute: 0);
        var second = await HitAsync(minute: 29);
        var third = await HitAsync(minute: 58);    // 离第一次 58 分钟，但离上一次只有 29 分钟

        Assert.Single(_h.Publisher.Requests);
        Assert.Null((await LoadAsync(first)).MergedIntoTaskId);
        // 都指向最早那条，不形成链。
        Assert.Equal(first, (await LoadAsync(second)).MergedIntoTaskId);
        Assert.Equal(first, (await LoadAsync(third)).MergedIntoTaskId);

        var later = await HitAsync(minute: 89);    // 离上一次 31 分钟：重新提醒
        Assert.Equal(2, _h.Publisher.Requests.Count);
        Assert.Null((await LoadAsync(later)).MergedIntoTaskId);
    }

    [Fact]
    public async Task 不同的人或不同的店不合并()
    {
        await HitAsync(minute: 0);
        await HitAsync(minute: 1, entryId: new string('2', 32));
        await HitAsync(minute: 2, storeCode: FaceMatchTestDatabase.NswStore);

        Assert.Equal(3, _h.Publisher.Requests.Count);
    }

    [Fact]
    public async Task 上一条还没有提醒成功时不并进去_否则两条都没人收到()
    {
        _h.Publisher.Failure = new InvalidOperationException("暂时发不出去");
        var first = await HitAsync(minute: 0);
        var second = await HitAsync(minute: 1);
        Assert.Null((await LoadAsync(first)).NotifiedAtUtc);
        Assert.Null((await LoadAsync(second)).MergedIntoTaskId);

        // 恢复以后：先补发第一条，第二条并进去。
        _h.Publisher.Failure = null;
        await _h.Notifier.PublishPendingAsync(default);
        Assert.NotNull((await LoadAsync(first)).NotifiedAtUtc);
        Assert.Equal(first, (await LoadAsync(second)).MergedIntoTaskId);
    }

    // ---------- 结论联动 ----------

    [Fact]
    public async Task 判断为不是同一个人_合并进来的抓拍一起提前删_之后30分钟内再拍到只留记录()
    {
        var first = await HitAsync(minute: 0);
        var second = await HitAsync(minute: 5);

        // 从合并进来的那条点进去判断，结论也记在主任务上。
        var dto = await _h.Unwelcome.ReviewTaskAsync(second, new FaceUnwelcomeReviewRequest { Verdict = "notMatch" }, FaceMatchTestHarness.Admin);
        Assert.Equal(first, dto.TaskId);

        var nowUtc = _h.Time.Now;
        foreach (var id in new[] { first, second })
        {
            var row = await LoadAsync(id);
            Assert.Equal(FaceMatchReviewStatus.Dismissed, row.ReviewStatus);
            Assert.Equal(FaceMatchTestHarness.Admin.Id, row.FirstReviewerId);
            Assert.True(row.ImageDeleteAtUtc <= nowUtc);
        }

        var third = await HitAsync(minute: 10);
        Assert.Single(_h.Publisher.Requests);
        Assert.Equal(FaceMatchReviewStatus.Dismissed, (await LoadAsync(third)).ReviewStatus);
        Assert.True((await LoadAsync(third)).ImageDeleteAtUtc <= _h.Time.Now);
    }

    [Fact]
    public async Task 没人处理满30分钟_系统确认主任务_合并进来的跟随_不单独确认()
    {
        await SeedProfileAsync(pos: false);
        var first = await HitAsync(minute: 0);
        var second = await HitAsync(minute: 20);

        SetMinute(29);
        Assert.Equal(0, await _h.Maintenance.AutoConfirmHitsAsync(default));
        SetMinute(30);
        Assert.Equal(1, await _h.Maintenance.AutoConfirmHitsAsync(default));

        foreach (var id in new[] { first, second })
        {
            Assert.Equal(FaceMatchReviewStatus.Confirmed, (await LoadAsync(id)).ReviewStatus);
            Assert.Equal(FaceMatchAuditActions.SystemActorId, (await LoadAsync(id)).FirstReviewerId);
        }
    }

    // ---------- 收银端消息 ----------

    [Fact]
    public async Task 收银端开关关着_不生成收银端消息_手机通知照发()
    {
        await SeedProfileAsync(pos: false);
        await HitAsync(minute: 0);

        Assert.Single(_h.Publisher.Requests);
        Assert.Equal(0, await _h.Db.Queryable<PosScreenMessage>().CountAsync());
    }

    [Fact]
    public async Task 收银端开关开着_生成一条全店紧急消息_左名单右抓拍_合并的不再生成()
    {
        await SeedProfileAsync(pos: true);
        var task = await HitAsync(minute: 0, score: 97.6m);
        await HitAsync(minute: 3);

        var message = Assert.Single(await _h.Db.Queryable<PosScreenMessage>().ToListAsync());
        Assert.Equal(Store, message.StoreCode);
        Assert.True(message.TargetAllDevices);
        Assert.True(message.IsUrgent);
        Assert.Equal("any", message.AckMode);
        Assert.Equal(FaceMatchTestDatabase.Now.AddMinutes(30), message.ExpiresAtUtc);
        Assert.Equal("face-hit:" + task, message.ClientRequestId);

        var marker = Assert.Single(await _h.Db.Queryable<PosScreenMessageFaceHit>().ToListAsync());
        Assert.Equal((message.Id, task, 98), (marker.MessageId, marker.TaskId, marker.ScorePercent));

        var images = await ImagesAsync();
        Assert.Equal([0, 1], images.Select(i => i.SortOrder));
        // 不抄对象键；地址是主后台自己的，令牌各不相同。
        Assert.All(images, i => Assert.Equal(string.Empty, i.ObjectKey));
        Assert.All(images, i => Assert.Matches("^https://hotbargain\\.vip/api/public/pos-message-photos/[0-9a-f-]{36}/[0-9a-f]{64}$", i.DownloadUrl!));
        Assert.NotEqual(TokenOf(images[0]), TokenOf(images[1]));
    }

    [Fact]
    public async Task 抓拍已过30分钟或名单条目没有照片_不弹收银端_手机通知照发()
    {
        await SeedProfileAsync(pos: true);
        SetMinute(31);
        await SeedTaskAsync(minute: 0);
        await _h.Notifier.PublishPendingAsync(default);
        await HitAsync(minute: 40, entryId: new string('9', 32));   // 条目不存在

        Assert.Equal(2, _h.Publisher.Requests.Count);
        Assert.Equal(0, await _h.Db.Queryable<PosScreenMessage>().CountAsync());
    }

    [Fact]
    public async Task 收银端消息写不进去_不留半条数据_手机通知照发()
    {
        await SeedProfileAsync(pos: true);
        _h.Db.Ado.ExecuteCommand("DROP TABLE PosScreenMessageImage");

        await HitAsync(minute: 0);

        Assert.Single(_h.Publisher.Requests);
        Assert.Equal(0, await _h.Db.Queryable<PosScreenMessage>().CountAsync());
        Assert.Equal(0, await _h.Db.Queryable<PosScreenMessageFaceHit>().CountAsync());
        Assert.Contains("收银端照片提醒生成失败", _h.Logs.Dump());
    }

    // ---------- 收银端照片 ----------

    [Fact]
    public async Task 凭地址能读到两张照片_每次读取都写审计_不对的令牌读不到()
    {
        await SeedProfileAsync(pos: true);
        var task = await HitAsync(minute: 0);
        var images = await ImagesAsync();

        Assert.Equal(FaceImageTestData.Png, (await ReadAsync(images[0]))!.Bytes);     // 名单照片
        Assert.Equal(FaceImageTestData.Jpeg, (await ReadAsync(images[1]))!.Bytes);    // 抓拍照片

        var audits = await _h.Db.Queryable<FaceAuditLog>().Where(a => a.ActorId == "pos-screen:" + Store).OrderBy(a => a.AuditId).ToListAsync();
        Assert.Equal(
            [(FaceMatchAuditActions.TaskViewReference, task + ":0"), (FaceMatchAuditActions.TaskViewCapture, task)],
            audits.Select(a => (a.Action, a.TargetRef!)));

        Assert.Null(await _h.Alerts.ReadPosPhotoAsync(images[0].Id, TokenOf(images[1]), default));   // 两张的令牌不能互换
        Assert.Null(await _h.Alerts.ReadPosPhotoAsync(images[0].Id, new string('0', 64), default));
        Assert.Null(await _h.Alerts.ReadPosPhotoAsync("../x", TokenOf(images[0]), default));
    }

    [Fact]
    public async Task 照片地址到30分钟失效()
    {
        await SeedProfileAsync(pos: true);
        await HitAsync(minute: 0);
        var images = await ImagesAsync();

        SetMinute(29);
        Assert.NotNull(await ReadAsync(images[1]));
        SetMinute(30);
        Assert.Null(await ReadAsync(images[1]));
    }

    [Theory]
    [InlineData("match")]
    [InlineData("notMatch")]
    public async Task 有人判断后_收银端消息撤回_照片地址立即失效(string verdict)
    {
        await SeedProfileAsync(pos: true);
        var task = await HitAsync(minute: 0);
        var images = await ImagesAsync();

        await _h.Unwelcome.ReviewTaskAsync(task, new FaceUnwelcomeReviewRequest { Verdict = verdict }, FaceMatchTestHarness.Admin);

        var message = await _h.Db.Queryable<PosScreenMessage>().SingleAsync();
        Assert.Equal(_h.Time.Now, message.RevokedAtUtc);
        Assert.All(await ImagesAsync(), i => Assert.Null(i.DownloadUrl));
        Assert.Null(await ReadAsync(images[0]));
        Assert.Null(await ReadAsync(images[1]));
    }

    [Fact]
    public async Task 名单条目撤回后_名单照片立即读不到()
    {
        await SeedProfileAsync(pos: true);
        await HitAsync(minute: 0);
        var images = await ImagesAsync();
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => new FaceUnwelcomeEntry { Status = FaceUnwelcomeEntryStatus.Withdrawn })
            .Where(e => e.Status == FaceUnwelcomeEntryStatus.Active)
            .ExecuteCommandAsync();

        Assert.Null(await ReadAsync(images[0]));
    }

    // ---------- 命中详情 ----------

    [Fact]
    public async Task 命中详情带出合并次数_收银端谁看到了_判断人()
    {
        _h.Database.AddUser("rev-1", "Amy Chen", "s-1013");
        await SeedProfileAsync(pos: true, phone: true);
        var task = await HitAsync(minute: 0);
        var merged = await HitAsync(minute: 7);
        var messageId = (await _h.Db.Queryable<PosScreenMessage>().SingleAsync()).Id;
        await _h.Db.Insertable(new PosScreenMessageReceipt
        {
            MessageId = messageId, DeviceCode = "POS_1013_0256", StoreCode = Store,
            DeliveredAtUtc = _h.Time.Now, AckedAtUtc = _h.Time.Now, AckedByCashierName = "Ben",
        }).ExecuteCommandAsync();
        var service = new FaceHitResultService(
            _h.Database.Context, _h.Settings,
            new BlazorApp.Api.Features.Notifications.NotificationInboxService(_h.Database.Context, _h.Time), _h.Time);

        var before = await service.GetDetailAsync(task, FaceMatchTestHarness.Admin);
        Assert.True(before.PhotoAlertEnabled);
        Assert.Equal((1, 1), (before.MergedCount, before.TargetPhotoCount));
        Assert.Equal(FaceMatchTestDatabase.Now.AddMinutes(7), before.LastCapturedAtUtc);
        Assert.Null(before.ReviewedByName);
        var ack = Assert.Single(before.PosAcks);
        Assert.Equal(("POS_1013_0256", "Ben"), (ack.DeviceCode, ack.CashierName));

        await _h.Unwelcome.ReviewTaskAsync(
            task, new FaceUnwelcomeReviewRequest { Verdict = "match" }, new FaceMatchActor("rev-1", "amy", IsAdmin: true));
        Assert.Equal("Amy Chen", (await service.GetDetailAsync(task, FaceMatchTestHarness.Admin)).ReviewedByName);
        var child = await service.GetDetailAsync(merged, FaceMatchTestHarness.Admin);
        Assert.Equal(task, child.MergedIntoTaskId);
        Assert.Single(child.PosAcks);
    }

    // ---------- 收银端开关的合规闸门 ----------

    [Fact]
    public async Task 收银端开关_四项合规记录缺一不可_手机开关不拦()
    {
        var bare = new FaceStoreProfileUpdateRequest { Mode = FaceStoreMode.Match, UnwelcomeListEnabled = true };

        var saved = await _h.Profiles.UpdateAsync(Store, bare with { HitPhotoPhoneEnabled = true }, FaceMatchTestHarness.Admin);
        Assert.True(saved.HitPhotoPhoneEnabled);
        Assert.False(saved.HitPhotoPosEnabled);

        var error = await Assert.ThrowsAsync<FaceMatchException>(() =>
            _h.Profiles.UpdateAsync(Store, bare with { HitPhotoPosEnabled = true }, FaceMatchTestHarness.Admin));
        Assert.Equal("FACE_MATCH_GATE_NOT_MET", error.Code);
        var facet = ((FaceGateReportDto)error.Details!).Facets.Single(f => f.Facet == "posPhoto");
        Assert.Equal(
            ["unwelcomeLegalSignoffBy", "unwelcomeLegalSignoffAt", "signageInstalledOn", "piaReference", "staffTrainingDate"],
            facet.Missing);

        var full = Complete(bare) with { HitPhotoPosEnabled = true };
        Assert.True((await _h.Profiles.UpdateAsync(Store, full, FaceMatchTestHarness.Admin)).HitPhotoPosEnabled);

        // 旧版页面的保存不带开关：保持原值；同时把记录清空则拦下，不能绕过闸门。
        Assert.True((await _h.Profiles.UpdateAsync(Store, Complete(bare), FaceMatchTestHarness.Admin)).HitPhotoPosEnabled);
        await Assert.ThrowsAsync<FaceMatchException>(() => _h.Profiles.UpdateAsync(Store, bare, FaceMatchTestHarness.Admin));

        var results = await _h.Db.Queryable<FaceAuditLog>().Select(a => a.Result).ToListAsync();
        Assert.Contains("photo:phone=1;pos=1", results);
    }

    [Fact]
    public async Task 只拍内部人员的模式_员工自测收银端照片不要求合规记录()
    {
        var saved = await _h.Profiles.UpdateAsync(
            Store,
            new FaceStoreProfileUpdateRequest { Mode = FaceStoreMode.Capture, AllowedSubjects = "同意参与的员工", HitPhotoPosEnabled = true },
            FaceMatchTestHarness.Admin);

        Assert.True(saved.HitPhotoPosEnabled);
        Assert.Empty(saved.Gates.Facets.Single(f => f.Facet == "posPhoto").Missing);
    }

    // ---------- 辅助 ----------

    private static FaceStoreProfileUpdateRequest Complete(FaceStoreProfileUpdateRequest request) => request with
    {
        UnwelcomeLegalSignoffBy = "Counsel",
        UnwelcomeLegalSignoffAt = FaceMatchTestDatabase.Now.AddDays(-1),
        SignageInstalledOn = "2026-10-01",
        PiaReference = "PIA-1",
        StaffTrainingDate = "2026-10-02",
    };

    private void SetMinute(int minute) => _h.Time.Now = FaceMatchTestDatabase.Now.AddMinutes(minute);

    /// <summary>在第 N 分钟拍到，并立刻跑一轮提醒。</summary>
    private async Task<string> HitAsync(int minute, string? entryId = null, string storeCode = Store, decimal score = 95m)
    {
        SetMinute(minute);
        var id = await SeedTaskAsync(minute, entryId, storeCode, score);
        await _h.Notifier.PublishPendingAsync(default);
        return id;
    }

    private async Task<string> SeedTaskAsync(int minute, string? entryId = null, string storeCode = Store, decimal score = 95m)
    {
        var id = FaceMatchRules.NewId();
        var key = $"face-match/hit/{storeCode}/{id}.jpg";
        _h.Store.Objects[key] = FaceImageTestData.Jpeg;
        await _h.Db.Insertable(new FaceMatchTask
        {
            TaskId = id,
            StoreCode = storeCode,
            CameraId = "cam-1",
            CapturedAtUtc = FaceMatchTestDatabase.Now.AddMinutes(minute),
            EntryId = entryId ?? Person,
            Score = score,
            ImageObjectKey = key,
            ImageDeleteAtUtc = FaceMatchTestDatabase.Now.AddDays(7),
        }).ExecuteCommandAsync();
        return id;
    }

    private async Task SeedProfileAsync(bool pos, bool phone = false)
    {
        await _h.Db.Insertable(new FaceStoreProfile
        {
            StoreCode = Store, Mode = FaceStoreMode.Match, UnwelcomeListEnabled = true,
            HitPhotoPosEnabled = pos, HitPhotoPhoneEnabled = phone, UpdatedAtUtc = FaceMatchTestDatabase.Now,
        }).ExecuteCommandAsync();
        _h.Store.Objects[ReferenceKey] = FaceImageTestData.Png;
        await _h.Db.Insertable(new FaceUnwelcomeEntry
        {
            EntryId = Person,
            StoreScope = Store,
            Status = FaceUnwelcomeEntryStatus.Active,
            PhotoObjectKeysJson = $"[\"{ReferenceKey}\"]",
            ExpiresAtUtc = FaceMatchTestDatabase.Now.AddDays(30),
        }).ExecuteCommandAsync();
    }

    private Task<FaceMatchTask> LoadAsync(string id) => _h.Db.Queryable<FaceMatchTask>().SingleAsync(t => t.TaskId == id);

    private Task<List<PosScreenMessageImage>> ImagesAsync() =>
        _h.Db.Queryable<PosScreenMessageImage>().OrderBy(i => i.SortOrder).ToListAsync();

    private Task<FaceMatchImageContent?> ReadAsync(PosScreenMessageImage image) =>
        _h.Alerts.ReadPosPhotoAsync(image.Id, TokenOf(image), default);

    private static string TokenOf(PosScreenMessageImage image) => image.DownloadUrl![(image.DownloadUrl!.LastIndexOf('/') + 1)..];
}
