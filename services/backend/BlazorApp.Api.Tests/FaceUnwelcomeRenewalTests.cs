using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 不受欢迎人员名单的续期与条目缩略图（2026-12-03 用户决定）：
/// 生效中续期只延长到期日；到期后参考照片保留一个宽限期（默认 30 天），期内可以续期（重新在腾讯云建人）、可以看照片、也可以撤回提前清理；
/// 从未生效就过期的条目与已撤回的条目没有宽限期。条目缩略图批量读取的权限范围、状态口径与审计。
/// 「今天」固定为 2026-10-14 02:00 UTC。
/// </summary>
public sealed class FaceUnwelcomeRenewalTests : IDisposable
{
    private readonly FaceMatchTestHarness _h = new();

    private static readonly FaceMatchActor Submitter = new("sub-1", "Sub Mitter", IsAdmin: true);
    private static readonly FaceMatchActor Approver = new("app-1", "App Rover", IsAdmin: true);
    // 非管理员，只关联 1013：用来验证门店范围。
    private static readonly FaceMatchActor StoreManager = new("mgr-1", "Store Manager");

    public FaceUnwelcomeRenewalTests()
    {
        foreach (var user in new[] { Submitter, Approver, StoreManager })
        {
            _h.Database.AddUser(user.Id, user.Name, "s-1013");
        }

        _h.Db.Insertable(new FaceStoreProfile
        {
            StoreCode = "1013", Mode = FaceStoreMode.Capture, UnwelcomeListEnabled = true, UpdatedAtUtc = FaceMatchTestDatabase.Now,
        }).ExecuteCommand();
    }

    public void Dispose() => _h.Dispose();

    // ---------- 生效中续期 ----------

    [Fact]
    public async Task 批准生效_记下生效时间()
    {
        var entry = await SubmitAndApproveAsync();

        var row = await Load(entry);
        Assert.Equal(FaceMatchTestDatabase.Now, row.ActivatedAtUtc);
        Assert.Null(row.PersonDeletedAtUtc);
    }

    [Fact]
    public async Task 生效中续期_只延长到期日_提醒日重算_不动腾讯云人员_审计extended()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 20);
        var calls = _h.Library.Calls.Count;
        var newExpiry = _h.At(TimeSpan.FromDays(200));

        var dto = await _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = newExpiry }, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Equal(newExpiry, dto.ExpiresAtUtc);
        Assert.Equal(newExpiry.AddDays(-30), dto.ReviewDueAtUtc);
        Assert.False(dto.ExpiringSoon);
        Assert.True(dto.CanRenew);
        Assert.Null(dto.RenewableUntilUtc);
        var row = await Load(entry);
        Assert.Equal(FaceUnwelcomeEntryStatus.Active, row.Status);
        Assert.Equal(newExpiry, row.ExpiresAtUtc);
        Assert.Equal(calls, _h.Library.Calls.Count);   // 腾讯云人员原样留着，不重复建人
        Assert.Contains($"uw_{entry}", _h.Library.PersonGroup.Keys);
        var audit = Assert.Single(await Audits(FaceMatchAuditActions.EntryRenew));
        Assert.Equal(entry, audit.TargetRef);
        Assert.Equal("extended", audit.Result);
        Assert.Equal("app-1", audit.ActorId);
    }

    [Fact]
    public async Task 续期校验_到期日必填_晚于现在与原到期日_距今不超过12个月()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 120);

        foreach (var expires in new DateTime?[]
                 {
                     null,                                   // 必填
                     _h.At(TimeSpan.FromDays(-1)),           // 已经过去
                     _h.At(TimeSpan.FromDays(120)),          // 没有晚于原到期日
                     _h.At(TimeSpan.FromDays(100)),          // 比原到期日还早（续期只能往后延）
                     FaceMatchTestDatabase.Now.AddMonths(12).AddDays(1),   // 超过 12 个月
                 })
        {
            var ex = await Assert.ThrowsAsync<FaceMatchException>(
                () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = expires }, Approver));
            Assert.Equal(400, ex.StatusCode);
        }

        Assert.Equal(_h.At(TimeSpan.FromDays(120)), (await Load(entry)).ExpiresAtUtc);
        Assert.Empty(await Audits(FaceMatchAuditActions.EntryRenew));
        // 正好 12 个月可以。
        var ok = await _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = FaceMatchTestDatabase.Now.AddMonths(12) }, Approver);
        Assert.Equal(FaceMatchTestDatabase.Now.AddMonths(12), ok.ExpiresAtUtc);
    }

    [Fact]
    public async Task 待批准与已撤回的条目不能续期_陌生编号与门店范围外同为404()
    {
        var pending = (await SubmitAsync()).EntryId;
        var withdrawn = await SubmitAndApproveAsync();
        await _h.Unwelcome.WithdrawEntryAsync(withdrawn, new(), Submitter);
        var otherStore = await SubmitAndApproveAsync();
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => e.StoreScope == "2001")
            .Where(e => e.EntryId == otherStore)
            .ExecuteCommandAsync();
        var request = new FaceUnwelcomeRenewRequest { ExpiresAtUtc = _h.At(TimeSpan.FromDays(300)) };

        foreach (var id in new[] { pending, withdrawn })
        {
            var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.RenewEntryAsync(id, request, Approver));
            Assert.Equal(409, ex.StatusCode);
            Assert.Equal("FACE_MATCH_ENTRY_NOT_RENEWABLE", ex.Code);
        }

        var unknown = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(FaceMatchRules.NewId(), request, StoreManager));
        var outOfScope = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(otherStore, request, StoreManager));
        Assert.Equal(404, unknown.StatusCode);
        Assert.Equal(unknown.Code, outOfScope.Code);   // 不泄露编号是否存在
        Assert.Empty(await Audits(FaceMatchAuditActions.EntryRenew));
    }

    // ---------- 到期后的宽限期 ----------

    [Fact]
    public async Task 到期后宽限期内_列表标出可续期与截止时间_照片仍可查看_续期后重新建人并恢复生效()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10, photos: 2);
        var expiredAt = _h.At(TimeSpan.FromDays(10));
        await ExpireAsync(daysAfterNow: 15);

        // 到期当轮：状态 Expired、腾讯云人员已删（停止比对），参考照片留着。
        var row = await Load(entry);
        Assert.Equal(FaceUnwelcomeEntryStatus.Expired, row.Status);
        Assert.NotNull(row.PersonDeletedAtUtc);
        Assert.DoesNotContain($"uw_{entry}", _h.Library.PersonGroup.Keys);
        Assert.Equal(2, _h.Store.Objects.Count);

        var listed = (await _h.Unwelcome.ListEntriesAsync("expired", null, 1, 20, Approver, canApprove: true)).Items.Single();
        Assert.True(listed.CanRenew);
        Assert.Equal(expiredAt.AddDays(30), listed.RenewableUntilUtc);
        Assert.False(listed.CleanupPending);   // 照片是按规则保留，不是没清完
        Assert.Equal(2, listed.PhotoCount);
        Assert.False(listed.CanApprove);
        // 没有批准权限的人看得到截止时间，但不能续期。
        var noApprove = (await _h.Unwelcome.ListEntriesAsync("expired", null, 1, 20, Approver, canApprove: false)).Items.Single();
        Assert.False(noApprove.CanRenew);
        Assert.Equal(expiredAt.AddDays(30), noApprove.RenewableUntilUtc);

        // 续期前要能核对是谁：照片还能看。
        var photo = await _h.Unwelcome.GetEntryPhotoAsync(entry, 1, Approver);
        Assert.Equal("image/png", photo.ContentType);

        var newExpiry = _h.Time.Now.AddDays(180);
        var dto = await _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = newExpiry }, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Equal(newExpiry, dto.ExpiresAtUtc);
        Assert.Null(dto.RenewableUntilUtc);
        Assert.True(dto.CanRenew);
        Assert.False(dto.CleanupPending);
        var renewed = await Load(entry);
        Assert.Equal(FaceUnwelcomeEntryStatus.Active, renewed.Status);
        Assert.Null(renewed.PersonDeletedAtUtc);
        Assert.Equal(_h.Time.Now, renewed.ActivatedAtUtc);
        Assert.Equal(newExpiry.AddDays(-30), renewed.ReviewDueAtUtc);
        // 用留存的两张参考照片重新建人：第 1 张建人，第 2 张追加人脸。
        Assert.Equal("unwelcome", _h.Library.PersonGroup[$"uw_{entry}"]);
        Assert.Equal(2, _h.Library.PersonFaceCount[$"uw_{entry}"]);
        Assert.Equal(2, _h.Store.Objects.Count);
        var audit = Assert.Single(await Audits(FaceMatchAuditActions.EntryRenew));
        Assert.Equal("reactivated", audit.Result);

        // 续期后后台任务不再动它。
        Assert.Equal(0, await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default));
        Assert.Equal(2, _h.Store.Objects.Count);
        Assert.Contains($"uw_{entry}", _h.Library.PersonGroup.Keys);
    }

    [Fact]
    public async Task 刚到期腾讯云人员还没删完_暂时不能续期_不会抢在删除前重新建人()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10);
        _h.Time.Now = FaceMatchTestDatabase.Now.AddDays(11);
        _h.Library.Available = false;   // 后台任务这一轮删不了人
        await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default);
        _h.Library.Available = true;
        var calls = _h.Library.Calls.Count;

        var listed = (await _h.Unwelcome.ListEntriesAsync("expired", null, 1, 20, Approver, canApprove: true)).Items.Single();
        Assert.False(listed.CanRenew);
        Assert.True(listed.CleanupPending);
        Assert.NotNull(listed.RenewableUntilUtc);
        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));
        Assert.Equal(409, ex.StatusCode);
        Assert.Equal("FACE_MATCH_ENTRY_CLEANUP_IN_PROGRESS", ex.Code);
        Assert.Equal(calls, _h.Library.Calls.Count);

        // 后台任务把人员删完之后就能续期了。
        await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default);
        var dto = await _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver);
        Assert.Equal("active", dto.StatusName);
    }

    [Fact]
    public async Task 过了宽限期_不能续期_照片不再提供_后台删照片()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10);
        await ExpireAsync(daysAfterNow: 15);
        // 到期日 + 30 天正好是截止时间：这一刻起不再接受续期。
        _h.Time.Now = FaceMatchTestDatabase.Now.AddDays(40);

        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));
        Assert.Equal("FACE_MATCH_ENTRY_NOT_RENEWABLE", ex.Code);
        var gone = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.GetEntryPhotoAsync(entry, 0, Approver));
        Assert.Equal("FACE_MATCH_IMAGE_GONE", gone.Code);
        var listed = (await _h.Unwelcome.ListEntriesAsync("expired", null, 1, 20, Approver, canApprove: true)).Items.Single();
        Assert.False(listed.CanRenew);
        Assert.Null(listed.RenewableUntilUtc);

        _h.Time.Now = FaceMatchTestDatabase.Now.AddDays(40).AddMinutes(11);
        Assert.Equal(1, await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default));
        Assert.Equal("[]", (await Load(entry)).PhotoObjectKeysJson);
        Assert.Empty(_h.Store.Objects);
    }

    [Fact]
    public async Task 从未生效就过期的条目_没有宽限期_不能续期()
    {
        var entry = (await SubmitAsync(expiresInDays: 10)).EntryId;
        await ExpireAsync(daysAfterNow: 11);

        var row = await Load(entry);
        Assert.Equal(FaceUnwelcomeEntryStatus.Expired, row.Status);
        Assert.Equal("[]", row.PhotoObjectKeysJson);   // 立即清理
        Assert.Empty(_h.Store.Objects);
        var listed = (await _h.Unwelcome.ListEntriesAsync("expired", null, 1, 20, Approver, canApprove: true)).Items.Single();
        Assert.False(listed.CanRenew);
        Assert.Null(listed.RenewableUntilUtc);
        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));
        Assert.Equal("FACE_MATCH_ENTRY_NOT_RENEWABLE", ex.Code);
    }

    [Fact]
    public async Task 到期后续期时腾讯云建人失败_条目保持已到期_没有残留人员_之后可以重试()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10, photos: 2);
        await ExpireAsync(daysAfterNow: 15);
        var request = new FaceUnwelcomeRenewRequest { ExpiresAtUtc = _h.Time.Now.AddDays(90) };
        // 第 2 张照片没通过人脸检测：整体失败，刚建的人员要回滚。
        _h.Library.CreateFacesDrop = 1;

        var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.RenewEntryAsync(entry, request, Approver));

        Assert.Equal("FACE_MATCH_PHOTO_UNUSABLE", ex.Code);
        var row = await Load(entry);
        Assert.Equal(FaceUnwelcomeEntryStatus.Expired, row.Status);
        Assert.NotNull(row.PersonDeletedAtUtc);
        Assert.Empty(_h.Library.PersonGroup);
        Assert.Empty(await Audits(FaceMatchAuditActions.EntryRenew));

        _h.Library.CreateFacesDrop = 0;
        var dto = await _h.Unwelcome.RenewEntryAsync(entry, request, Approver);
        Assert.Equal("active", dto.StatusName);
        Assert.Contains($"uw_{entry}", _h.Library.PersonGroup.Keys);
    }

    [Fact]
    public async Task 到期后续期期间条目被并发撤回_本次续期失败_腾讯云人员被回滚()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10);
        await ExpireAsync(daysAfterNow: 15);
        _h.Library.FailOn = op =>
        {
            if (op == "CreatePerson")
            {
                _h.Db.Updateable<FaceUnwelcomeEntry>().SetColumns(e => e.Status == FaceUnwelcomeEntryStatus.Withdrawn)
                    .Where(e => e.EntryId == entry).ExecuteCommand();
            }

            return null;
        };

        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));

        Assert.Equal("FACE_MATCH_ENTRY_CHANGED", ex.Code);
        Assert.Empty(_h.Library.PersonGroup);
        Assert.Equal(FaceUnwelcomeEntryStatus.Withdrawn, (await Load(entry)).Status);
    }

    [Fact]
    public async Task 生效门店都关掉了名单_到期后的条目不能续期_照片不会再发往腾讯云()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10);
        await ExpireAsync(daysAfterNow: 15);
        await _h.Db.Updateable<FaceStoreProfile>()
            .SetColumns(p => p.UnwelcomeListEnabled == false)
            .Where(p => p.StoreCode == "1013")
            .ExecuteCommandAsync();
        var calls = _h.Library.Calls.Count;

        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));

        Assert.Equal("FACE_MATCH_UNWELCOME_NOT_ENABLED", ex.Code);
        Assert.Equal(calls, _h.Library.Calls.Count);
        Assert.Equal(FaceUnwelcomeEntryStatus.Expired, (await Load(entry)).Status);
    }

    [Fact]
    public async Task 宽限期内可以撤回_参考照片立即删除_之后不能续期()
    {
        var entry = await SubmitAndApproveAsync(expiresInDays: 10, photos: 2);
        await ExpireAsync(daysAfterNow: 15);
        Assert.Equal(2, _h.Store.Objects.Count);

        var dto = await _h.Unwelcome.WithdrawEntryAsync(entry, new() { Reason = "本人要求删除" }, Submitter);

        Assert.Equal("withdrawn", dto.StatusName);
        Assert.Equal(0, dto.PhotoCount);
        Assert.False(dto.CleanupPending);
        Assert.False(dto.CanRenew);
        Assert.Empty(_h.Store.Objects);
        Assert.Equal("[]", (await Load(entry)).PhotoObjectKeysJson);
        var ex = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver));
        Assert.Equal("FACE_MATCH_ENTRY_NOT_RENEWABLE", ex.Code);
    }

    // ---------- 条目缩略图 ----------

    [Fact]
    public async Task 条目缩略图_每个条目第1张参考照片_与请求同序_一次请求一条审计_不逐张记()
    {
        var pending = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Pending);
        var active = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        var withdrawn = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Withdrawn);
        var unknown = FaceMatchRules.NewId();

        var response = await _h.Unwelcome.GetEntryThumbnailsAsync(
            new() { EntryIds = [active, "not-an-id", withdrawn, pending, unknown, null, active] }, Approver);

        Assert.Equal(
            [
                (active, "ok"), ("not-an-id", "denied"), (withdrawn, "gone"), (pending, "ok"),
                (unknown, "denied"), (string.Empty, "denied"), (active, "ok"),
            ],
            response.Items.Select(i => (i.Id, i.Status)));
        Assert.All(response.Items, i => Assert.Equal(FaceThumbnailKinds.Entry, i.Kind));
        // 只有 ok 的项带图片，是缩小后的 JPEG（原图 400x200，最长边不超过 128）。
        Assert.All(response.Items.Where(i => i.Status != "ok"), i => Assert.Null(i.ImageBase64));
        var thumbnail = Convert.FromBase64String(response.Items[0].ImageBase64!);
        var info = SixLabors.ImageSharp.Image.Identify(thumbnail);
        Assert.Equal((128, 64), (info.Width, info.Height));
        // 只读每个条目的第 1 张；同一个条目重复出现也只读一次；已撤回 / 不存在的不去读。
        Assert.Equal(
            new[] { FaceMatchObjectKeys.Unwelcome(active, 0, "jpg"), FaceMatchObjectKeys.Unwelcome(pending, 0, "jpg") }.Order(),
            _h.Store.Reads.Order());

        // 一次请求恰好一条审计：不含条目编号，结果是成功张数；本批条目都属于同一家店，带上门店。
        var audit = Assert.Single(await Audits(FaceMatchAuditActions.EntryThumbnailsView));
        Assert.Null(audit.TargetRef);
        Assert.Equal("n=2", audit.Result);
        Assert.Equal("1013", audit.StoreCode);
        Assert.Empty(await Audits(FaceMatchAuditActions.EntryViewPhoto));
    }

    [Fact]
    public async Task 条目缩略图_到期后宽限期内仍返回_过了宽限期为gone()
    {
        var inGrace = await SeedEntryAsync(
            FaceUnwelcomeEntryStatus.Expired, expiresInDays: -5,
            activatedAt: FaceMatchTestDatabase.Now.AddDays(-100), personDeletedAt: FaceMatchTestDatabase.Now.AddDays(-5));
        var pastGrace = await SeedEntryAsync(
            FaceUnwelcomeEntryStatus.Expired, expiresInDays: -31,
            activatedAt: FaceMatchTestDatabase.Now.AddDays(-100), personDeletedAt: FaceMatchTestDatabase.Now.AddDays(-31));
        var neverActive = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Expired, expiresInDays: -5);

        var response = await _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = [inGrace, pastGrace, neverActive] }, Approver);

        Assert.Equal(["ok", "gone", "gone"], response.Items.Select(i => i.Status));
        Assert.Equal([FaceMatchObjectKeys.Unwelcome(inGrace, 0, "jpg")], _h.Store.Reads);
    }

    [Fact]
    public async Task 条目缩略图_非管理员拿不到别的门店的条目_与不存在同为denied_多店时审计不填门店()
    {
        var mine = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        var otherStore = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active, storeScope: "2001");
        var shared = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active, storeScope: "1013,2001");

        var forManager = await _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = [mine, otherStore, shared] }, StoreManager);

        Assert.Equal(["ok", "denied", "ok"], forManager.Items.Select(i => i.Status));
        Assert.DoesNotContain(_h.Store.Reads, key => key.Contains(otherStore));
        // 管理员不受门店范围限制。
        var forAdmin = await _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = [otherStore] }, Approver);
        Assert.Equal("ok", forAdmin.Items.Single().Status);

        var audits = (await Audits(FaceMatchAuditActions.EntryThumbnailsView)).OrderBy(a => a.AuditId).ToList();
        Assert.Null(audits[0].StoreCode);            // 本批涉及 1013 与 2001 两家店
        Assert.Equal("n=2", audits[0].Result);
        Assert.Equal("2001", audits[1].StoreCode);
    }

    [Fact]
    public async Task 条目缩略图_单项读取失败或不是图片只让该项gone_日志只有计数没有编号与对象键()
    {
        var ok = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        var missing = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        var broken = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        var unsafeKey = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);
        _h.Store.Objects.Remove(FaceMatchObjectKeys.Unwelcome(missing, 0, "jpg"));
        _h.Store.Objects[FaceMatchObjectKeys.Unwelcome(broken, 0, "jpg")] = FaceImageTestData.Jpeg;   // 只有 JPEG 文件头，解不出图
        // 库里的键被改成别的目录：不去读。
        await _h.Db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => e.PhotoObjectKeysJson == "[\"../secrets/key.pem\"]")
            .Where(e => e.EntryId == unsafeKey)
            .ExecuteCommandAsync();

        var response = await _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = [ok, missing, broken, unsafeKey] }, Approver);

        Assert.Equal(["ok", "gone", "gone", "gone"], response.Items.Select(i => i.Status));
        Assert.DoesNotContain(_h.Store.Reads, key => key.Contains("secrets"));
        Assert.Equal("n=1", Assert.Single(await Audits(FaceMatchAuditActions.EntryThumbnailsView)).Result);
        var warning = Assert.Single(_h.Logs.Entries, e => e.Level == LogLevel.Warning);
        var dump = _h.Logs.Dump();
        Assert.Contains("2", warning.Message);   // 两项读取失败（对象不存在、解不出图）
        foreach (var secret in new[] { ok, missing, broken, unsafeKey, "face-match/unwelcome" })
        {
            Assert.DoesNotContain(secret, dump);
        }
    }

    [Fact]
    public async Task 条目缩略图_一次1到30个编号_审计写不进去就不返回任何图片()
    {
        var entry = await SeedEntryAsync(FaceUnwelcomeEntryStatus.Active);

        foreach (var ids in new IReadOnlyList<string?>?[]
                 {
                     null, [], Enumerable.Repeat<string?>(entry, FaceThumbnailService.MaxItems + 1).ToList(),
                 })
        {
            var ex = await Assert.ThrowsAsync<FaceMatchException>(
                () => _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = ids }, Approver));
            Assert.Equal(400, ex.StatusCode);
        }

        Assert.Empty(await Audits(FaceMatchAuditActions.EntryThumbnailsView));
        var full = await _h.Unwelcome.GetEntryThumbnailsAsync(
            new() { EntryIds = Enumerable.Repeat<string?>(entry, FaceThumbnailService.MaxItems).ToList() }, Approver);
        Assert.Equal(FaceThumbnailService.MaxItems, full.Items.Count);

        // 审计是合规控制：写不进去整个请求失败。
        _h.Db.Ado.ExecuteCommand("DROP TABLE FaceAuditLog");
        var failed = await Assert.ThrowsAsync<FaceMatchException>(
            () => _h.Unwelcome.GetEntryThumbnailsAsync(new() { EntryIds = [entry] }, Approver));
        Assert.Equal("FACE_MATCH_AUDIT_FAILED", failed.Code);
    }

    // ---------- 辅助 ----------

    private async Task<FaceUnwelcomeEntryDto> SubmitAsync(int expiresInDays = 120, int photos = 1) =>
        await _h.Unwelcome.CreateEntryAsync(
            new FaceUnwelcomeEntryCreateRequest
            {
                IncidentCategory = FaceIncidentCategory.ViolenceOrThreat,
                EvidenceRef = "EVID-2026-0001",
                StoreScope = ["1013"],
                ExpiresAtUtc = _h.At(TimeSpan.FromDays(expiresInDays)),
            },
            _h.PhotoSet(photos), Submitter);

    /// <summary>走真实的提交 + 批准流程，返回条目编号（已生效、腾讯云已建人）。</summary>
    private async Task<string> SubmitAndApproveAsync(int expiresInDays = 120, int photos = 1)
    {
        var entry = await SubmitAsync(expiresInDays, photos);
        await _h.Unwelcome.ApproveEntryAsync(entry.EntryId, Approver);
        return entry.EntryId;
    }

    /// <summary>把时间拨到「今天 + N 天」并跑一轮后台任务（到期条目停用、腾讯云删人）。</summary>
    private async Task ExpireAsync(int daysAfterNow)
    {
        _h.Time.Now = FaceMatchTestDatabase.Now.AddDays(daysAfterNow);
        await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default);
    }

    /// <summary>直接写库种一条带一张真实 JPEG（400x200）参考照片的条目，缩略图用例专注读图逻辑。</summary>
    private async Task<string> SeedEntryAsync(
        byte status, int expiresInDays = 90, string storeScope = "1013",
        DateTime? activatedAt = null, DateTime? personDeletedAt = null)
    {
        var id = FaceMatchRules.NewId();
        var key = FaceMatchObjectKeys.Unwelcome(id, 0, "jpg");
        _h.Store.Objects[key] = FaceCaptureThumbnailServiceTests.MakeJpeg(400, 200, withExif: true);
        await _h.Db.Insertable(new FaceUnwelcomeEntry
        {
            EntryId = id,
            TencentPersonId = $"uw_{id}",
            IncidentCategory = FaceIncidentCategory.ViolenceOrThreat,
            EvidenceRef = "EVID-SEED",
            StoreScope = storeScope,
            SubmittedBy = "sub-1",
            SubmittedAtUtc = FaceMatchTestDatabase.Now.AddDays(-120),
            ReviewDueAtUtc = FaceMatchTestDatabase.Now.AddDays(expiresInDays - 30),
            ExpiresAtUtc = FaceMatchTestDatabase.Now.AddDays(expiresInDays),
            Status = status,
            PhotoObjectKeysJson = FaceMatchRules.SerializeKeys([key]),
            ActivatedAtUtc = activatedAt,
            PersonDeletedAtUtc = personDeletedAt,
        }).ExecuteCommandAsync();
        return id;
    }

    private async Task<FaceUnwelcomeEntry> Load(string entryId) =>
        await _h.Db.Queryable<FaceUnwelcomeEntry>().SingleAsync(e => e.EntryId == entryId);

    private async Task<List<FaceAuditLog>> Audits(string action) =>
        await _h.Db.Queryable<FaceAuditLog>().Where(a => a.Action == action).ToListAsync();
}
