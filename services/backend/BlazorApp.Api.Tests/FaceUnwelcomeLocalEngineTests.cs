using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 不受欢迎人员名单：照片能不能用由门店实际使用的引擎说了算（用户 2026-12-30 决定）。
/// 生效门店全部用自建引擎时，自建引擎收下即生效，腾讯云只是尽力留一份备份；自建引擎连不上、或有门店不用自建引擎时，仍以腾讯云为准。
/// 批准与到期后续期走同一套规则。「今天」固定为 2026-10-14 02:00 UTC。
/// </summary>
public sealed class FaceUnwelcomeLocalEngineTests : IDisposable
{
    private readonly FaceMatchTestHarness _h = new();

    private static readonly FaceMatchActor Submitter = new("sub-1", "Sub Mitter", IsAdmin: true);
    private static readonly FaceMatchActor Approver = new("app-1", "App Rover", IsAdmin: true);

    public FaceUnwelcomeLocalEngineTests()
    {
        foreach (var user in new[] { Submitter, Approver })
        {
            _h.Database.AddUser(user.Id, user.Name, "s-1013");
        }

        _h.Local.Configured = true;
    }

    public void Dispose() => _h.Dispose();

    // ---------- 批准 ----------

    [Fact]
    public async Task 自建引擎收下_腾讯云嫌照片质量差_照样生效_提示并审计没有腾讯云备份()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync(photos: 2);
        RejectAtTencent();

        var dto = await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Equal([FaceUnwelcomeActivationNotices.TencentBackupMissing], dto.ActivationNotices);
        Assert.Equal(FaceUnwelcomeEntryStatus.Active, (await Load(entry)).Status);
        Assert.Equal(["uw_" + entry], LocalPersons());
        Assert.Empty(_h.Library.PersonGroup);
        Assert.Equal("active;no-tencent", Assert.Single(await Audits(FaceMatchAuditActions.EntryApprove)).Result);
    }

    [Fact]
    public async Task 管理员自批且没有腾讯云备份_审计结果两样都记_不超过列长()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        RejectAtTencent();

        await _h.Unwelcome.ApproveEntryAsync(entry, Submitter);

        var result = Assert.Single(await Audits(FaceMatchAuditActions.EntryApprove)).Result;
        Assert.Equal("active;self-approved;no-tencent", result);
        Assert.True(result.Length <= 32);
    }

    [Theory]
    [InlineData(FaceLibraryFailureKind.Unavailable)]
    [InlineData(FaceLibraryFailureKind.Auth)]
    [InlineData(FaceLibraryFailureKind.LimitExceeded)]
    public async Task 自建引擎收下后_腾讯云任何失败都不影响生效(FaceLibraryFailureKind kind)
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Library.FailOn = op => op == "EnsureGroup" ? FakeFaceLibrary.Failure(kind) : null;

        var dto = await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Contains(FaceUnwelcomeActivationNotices.TencentBackupMissing, dto.ActivationNotices);
    }

    [Fact]
    public async Task 两边都收下_没有提示_审计照旧_核对任务不再重传()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync(photos: 2);

        var dto = await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        Assert.Empty(dto.ActivationNotices);
        Assert.Equal("active", Assert.Single(await Audits(FaceMatchAuditActions.EntryApprove)).Result);
        Assert.Contains("uw_" + entry, _h.Library.PersonGroup.Keys);
        Assert.Single(_h.Local.Puts);

        await CreateSync().SyncOnceAsync();
        Assert.Single(_h.Local.Puts);   // 标签一致，不重传照片
        Assert.Equal(["uw_" + entry], LocalPersons());
    }

    [Fact]
    public async Task 自建引擎一张可用人脸都没有_报照片不可用_条目仍待批准_照片不发往腾讯云()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Local.NoUsableFace.Add("uw_" + entry);

        var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.ApproveEntryAsync(entry, Approver));

        Assert.Equal("FACE_MATCH_PHOTO_UNUSABLE", ex.Code);
        Assert.Equal(FaceUnwelcomeEntryStatus.Pending, (await Load(entry)).Status);
        Assert.Empty(_h.Library.Calls);
        Assert.Empty(await Audits(FaceMatchAuditActions.EntryApprove));
    }

    [Fact]
    public async Task 部分照片自建引擎用不了_照样生效并提示()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync(photos: 2);
        _h.Local.RejectIndexes.Add(1);

        var dto = await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Equal([FaceUnwelcomeActivationNotices.PhotosRejected], dto.ActivationNotices);
    }

    // ---------- 自建引擎连不上：退回腾讯云的规则 ----------

    [Theory]
    [InlineData("list:unwelcome")]
    [InlineData("put:unwelcome")]
    public async Task 自建引擎连不上_腾讯云收下仍可生效_恢复后由核对任务补上(string failingCall)
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Local.FailOn = call => call.StartsWith(failingCall, StringComparison.Ordinal) ? new FaceLocalLibraryException("network", null) : null;

        var dto = await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Empty(dto.ActivationNotices);
        Assert.Contains("uw_" + entry, _h.Library.PersonGroup.Keys);
        Assert.Empty(LocalPersons());

        _h.Local.FailOn = null;
        await CreateSync().SyncOnceAsync();
        Assert.Equal(["uw_" + entry], LocalPersons());
    }

    [Fact]
    public async Task 自建引擎超时_按连不上处理()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Local.FailOn = call => call.StartsWith("list:", StringComparison.Ordinal) ? new TaskCanceledException() : null;

        Assert.Equal("active", (await _h.Unwelcome.ApproveEntryAsync(entry, Approver)).StatusName);
    }

    [Fact]
    public async Task 自建引擎连不上且腾讯云不收照片_说明是服务连不上而不是照片不行_恢复后可以批准()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        RejectAtTencent();
        _h.Local.FailOn = _ => new FaceLocalLibraryException("network", null);

        var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.ApproveEntryAsync(entry, Approver));

        Assert.Equal("FACE_MATCH_LOCAL_ENGINE_OFFLINE", ex.Code);
        Assert.Equal(503, ex.StatusCode);
        Assert.Equal(FaceUnwelcomeEntryStatus.Pending, (await Load(entry)).Status);

        _h.Local.FailOn = null;
        Assert.Equal("active", (await _h.Unwelcome.ApproveEntryAsync(entry, Approver)).StatusName);
    }

    [Fact]
    public async Task 关机时批准的条目_开机核对发现照片用不了_列表标出来()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Local.FailOn = _ => new FaceLocalLibraryException("network", null);
        await _h.Unwelcome.ApproveEntryAsync(entry, Approver);
        Assert.False((await ListOne()).LocalPhotosUnusable);

        _h.Local.FailOn = null;
        _h.Local.NoUsableFace.Add("uw_" + entry);
        await CreateSync().SyncOnceAsync();

        Assert.True((await ListOne()).LocalPhotosUnusable);
        // 撤回后不再是「生效中却认不出」，标签消失。
        await _h.Unwelcome.WithdrawEntryAsync(entry, new(), Submitter);
        Assert.False((await ListOne()).LocalPhotosUnusable);
    }

    // ---------- 不是全部门店都用自建引擎：仍以腾讯云为准 ----------

    [Theory]
    [InlineData(FaceStoreEngine.Tencent)]
    [InlineData(FaceStoreEngine.Default)]
    public async Task 有一家店不用自建引擎_腾讯云不收就不生效_不碰自建库(byte otherEngine)
    {
        EnableStore("1013", FaceStoreEngine.Local);
        EnableStore("2001", otherEngine);
        var entry = await SubmitAsync(stores: ["1013", "2001"]);
        RejectAtTencent();

        var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.ApproveEntryAsync(entry, Approver));

        Assert.Equal("FACE_MATCH_PHOTO_UNUSABLE", ex.Code);
        Assert.Equal(FaceUnwelcomeEntryStatus.Pending, (await Load(entry)).Status);
        Assert.Empty(_h.Local.Calls);
    }

    [Fact]
    public async Task 另一家店没开名单_不影响按自建引擎判断()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        EnableStore("2001", FaceStoreEngine.Tencent, unwelcome: false);
        var entry = await SubmitAsync(stores: ["1013", "2001"]);
        RejectAtTencent();

        Assert.Equal("active", (await _h.Unwelcome.ApproveEntryAsync(entry, Approver)).StatusName);
    }

    // ---------- 回滚 ----------

    [Fact]
    public async Task 批准期间条目被并发撤回_两边刚建的人都回滚()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        _h.Library.FailOn = op =>
        {
            if (op == "CreatePerson")
            {
                _h.Db.Updateable<FaceUnwelcomeEntry>().SetColumns(e => e.Status == FaceUnwelcomeEntryStatus.Withdrawn)
                    .Where(e => e.EntryId == entry).ExecuteCommand();
            }

            return null;
        };

        var ex = await Assert.ThrowsAsync<FaceMatchException>(() => _h.Unwelcome.ApproveEntryAsync(entry, Approver));

        Assert.Equal("FACE_MATCH_ENTRY_CHANGED", ex.Code);
        Assert.Empty(_h.Library.PersonGroup);
        Assert.Empty(LocalPersons());
    }

    // ---------- 撤回与到期后续期 ----------

    [Fact]
    public async Task 没有腾讯云备份的条目_撤回能清干净_自建库由核对任务删人()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync();
        RejectAtTencent();
        await _h.Unwelcome.ApproveEntryAsync(entry, Approver);

        var after = await _h.Unwelcome.WithdrawEntryAsync(entry, new(), Submitter);
        await CreateSync().SyncOnceAsync();

        Assert.Equal("withdrawn", after.StatusName);
        Assert.False(after.CleanupPending);
        Assert.Empty(LocalPersons());
        Assert.Empty(_h.Store.Objects);
    }

    [Fact]
    public async Task 到期后续期_同样以自建引擎为准_腾讯云删不掉旧人员也不拦截()
    {
        EnableStore("1013", FaceStoreEngine.Local);
        var entry = await SubmitAsync(expiresInDays: 10);
        await _h.Unwelcome.ApproveEntryAsync(entry, Approver);
        _h.Time.Now = _h.Time.Now.AddDays(15);
        await _h.Maintenance.ProcessUnwelcomeEntriesAsync(default);
        await CreateSync().SyncOnceAsync();
        Assert.Empty(LocalPersons());
        _h.Library.FailOn = op => op == "DeletePerson" ? FakeFaceLibrary.Failure(FaceLibraryFailureKind.Unavailable) : null;

        var dto = await _h.Unwelcome.RenewEntryAsync(entry, new() { ExpiresAtUtc = _h.Time.Now.AddDays(90) }, Approver);

        Assert.Equal("active", dto.StatusName);
        Assert.Equal([FaceUnwelcomeActivationNotices.TencentBackupMissing], dto.ActivationNotices);
        Assert.Equal(["uw_" + entry], LocalPersons());
        Assert.Equal("reactivated;no-tencent", Assert.Single(await Audits(FaceMatchAuditActions.EntryRenew)).Result);
    }

    // ---------- 造数 ----------

    private void EnableStore(string storeCode, byte engine, bool unwelcome = true) =>
        _h.Db.Insertable(new FaceStoreProfile
        {
            StoreCode = storeCode, Mode = FaceStoreMode.Match, UnwelcomeListEnabled = unwelcome, Engine = engine, UpdatedAtUtc = FaceMatchTestDatabase.Now,
        }).ExecuteCommand();

    private async Task<string> SubmitAsync(int photos = 1, int expiresInDays = 120, string[]? stores = null) =>
        (await _h.Unwelcome.CreateEntryAsync(
            new FaceUnwelcomeEntryCreateRequest
            {
                IncidentCategory = FaceIncidentCategory.ViolenceOrThreat,
                EvidenceRef = "EVID-LOCAL",
                StoreScope = stores ?? ["1013"],
                ExpiresAtUtc = _h.At(TimeSpan.FromDays(expiresInDays)),
            },
            FaceMatchTestHarness.Photos(photos), Submitter)).EntryId;

    /// <summary>腾讯云的质量检查没过（真实案例：监控截图人脸偏小）。</summary>
    private void RejectAtTencent() =>
        _h.Library.FailOn = op => op == "CreatePerson" ? FakeFaceLibrary.Failure(FaceLibraryFailureKind.InvalidImage) : null;

    private FaceLocalLibrarySync CreateSync() =>
        new(_h.Database.Context, _h.Local, _h.Store, _h.LocalState, _h.Time, _h.Logs.CreateLogger<FaceLocalLibrarySync>());

    private List<string> LocalPersons() =>
        _h.Local.Groups.TryGetValue(FaceMatchRules.UnwelcomeGroupId, out var persons) ? [.. persons.Keys] : [];

    private async Task<FaceUnwelcomeEntryDto> ListOne() =>
        (await _h.Unwelcome.ListEntriesAsync(null, null, 1, 20, Approver, canApprove: true)).Items.Single();

    private async Task<FaceUnwelcomeEntry> Load(string entryId) =>
        await _h.Db.Queryable<FaceUnwelcomeEntry>().SingleAsync(e => e.EntryId == entryId);

    private async Task<List<FaceAuditLog>> Audits(string action) =>
        await _h.Db.Queryable<FaceAuditLog>().Where(a => a.Action == action).ToListAsync();
}
