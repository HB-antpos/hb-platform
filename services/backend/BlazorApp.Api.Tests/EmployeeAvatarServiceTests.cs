using System.Security.Claims;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.EmployeeAvatars;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>员工真实头像：谁要交、谁能审、换照片时同事看到什么、照片什么时候删。</summary>
public sealed class EmployeeAvatarServiceTests : IDisposable
{
    private static readonly DateTimeOffset Now = new(2027, 1, 10, 0, 0, 0, TimeSpan.Zero);

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly FakeStore _store = new();
    private readonly FakeNotifier _notifier = new();
    private readonly FakeInspector _inspector = new();
    private readonly HashSet<(string, string)> _chatPairs = [];
    private int _ticks;
    private EmployeeAvatarOptions _options = new()
    {
        Enabled = true, StoreCodes = "1042", StartsAt = new DateTimeOffset(2027, 1, 4, 0, 0, 0, TimeSpan.Zero),
    };

    public EmployeeAvatarServiceTests()
    {
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString, DbType = DbType.Sqlite,
            IsAutoCloseConnection = false, InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(typeof(User), typeof(Store), typeof(UserStore), typeof(Role), typeof(UserRole), typeof(EmployeeAvatarSubmission));
        _db.Ado.ExecuteCommand("CREATE UNIQUE INDEX UX_P ON EmployeeAvatarSubmission(UserGUID) WHERE Status='Pending'");
        _db.Ado.ExecuteCommand("CREATE UNIQUE INDEX UX_A ON EmployeeAvatarSubmission(UserGUID) WHERE Status='Approved'");
        foreach (var role in new[] { "Admin", "StoreManager", "StoreStaff", "Order", "WarehouseManager" })
        {
            _db.Insertable(new Role { RoleGUID = $"r-{role}", RoleName = role, IsActive = true }).ExecuteCommand();
        }

        foreach (var code in new[] { "1042", "1013" })
        {
            _db.Insertable(new Store { StoreGUID = $"s-{code}", StoreCode = code, StoreName = $"Store {code}" }).ExecuteCommand();
        }

        AddUser("boss", "Admin", "1042");
        AddUser("boss2", "Admin");
        AddUser("mgr", "StoreManager", "1042");
        AddUser("mgr2", "StoreManager", "1042");
        AddUser("amy", "StoreStaff", "1042");
        AddUser("ben", "StoreStaff", "1042", "1013");
        AddUser("far", "StoreStaff", "1013");
        AddUser("shop", "Order", "1042");
        AddUser("gone", "StoreStaff", "1042");
        _db.Updateable<User>().SetColumns(user => user.IsActive == false).Where(user => user.UserGUID == "gone").ExecuteCommand();
    }

    [Fact]
    public async Task 只对关联试用分店的个人账号开放_共用订货账号_停用的_别的店的_开关关着都不开放()
    {
        foreach (var guid in new[] { "amy", "ben", "mgr", "boss" })
        {
            Assert.True((await As(guid).GetMineAsync(default)).Data!.Enabled, guid);
        }

        foreach (var guid in new[] { "shop", "far", "gone", "boss2" })
        {
            Assert.False((await As(guid).GetMineAsync(default)).Data!.Enabled, guid);
            Assert.Equal(EmployeeAvatarService.NotOpenCode, (await As(guid).SubmitAsync([1], false, default)).ErrorCode);
        }

        _options = new EmployeeAvatarOptions { Enabled = true };
        Assert.True((await As("far").GetMineAsync(default)).Data!.Enabled);
        Assert.False((await As("shop").GetMineAsync(default)).Data!.Enabled);
        _options = new EmployeeAvatarOptions { StoreCodes = "1042" };
        Assert.False((await As("amy").GetMineAsync(default)).Data!.Enabled);
        Assert.Empty(_store.Objects);
    }

    [Fact]
    public async Task 期限从开始日和开通日里晚的算起_没配开始日就没有期限_有了头像不再有期限()
    {
        Assert.Equal(new DateTime(2027, 1, 18), (await As("amy").GetMineAsync(default)).Data!.DueAtUtc);
        await _db.Updateable<User>().SetColumns(user => user.CreatedAt == new DateTime(2027, 1, 9)).Where(user => user.UserGUID == "ben").ExecuteCommandAsync();
        Assert.Equal(new DateTime(2027, 1, 23), (await As("ben").GetMineAsync(default)).Data!.DueAtUtc);
        await SubmitAndApproveAsync("amy");
        Assert.Null((await As("amy").GetMineAsync(default)).Data!.DueAtUtc);
        _options = new EmployeeAvatarOptions { Enabled = true };
        Assert.Null((await As("ben").GetMineAsync(default)).Data!.DueAtUtc);
    }

    [Fact]
    public async Task 检查不过不保存_连续不过可以交人工并留下原因_检查坏了放行并标明()
    {
        _inspector.Result = new EmployeeAvatarInspection(true, [EmployeeAvatarIssues.TooDark], [1], [2]);
        var check = await As("amy").CheckAsync([9], default);
        Assert.False(check.Data!.Passed);
        Assert.Equal([EmployeeAvatarIssues.TooDark], check.Data.Issues);
        Assert.Equal(EmployeeAvatarService.CheckFailedCode, (await As("amy").SubmitAsync([9], false, default)).ErrorCode);
        Assert.Empty(_store.Objects);
        Assert.Equal(0, await _db.Queryable<EmployeeAvatarSubmission>().CountAsync());

        Assert.True((await As("amy").SubmitAsync([9], true, default)).Success);
        var item = Assert.Single((await As("mgr", "StoreManager").GetPendingAsync(default)).Data!);
        Assert.Equal([EmployeeAvatarIssues.TooDark], item.CheckIssues);

        _inspector.Result = new EmployeeAvatarInspection(false, [], [1], [2]);
        Assert.True((await As("ben").SubmitAsync([9], false, default)).Success);
        Assert.False((await As("mgr", "StoreManager").GetPendingAsync(default)).Data!.Single(row => row.UserGuid == "ben").AutoChecked);

        _inspector.Result = null;
        Assert.Equal(EmployeeAvatarService.InvalidImageCode, (await As("amy").SubmitAsync([9], true, default)).ErrorCode);
    }

    [Fact]
    public async Task 存储失败不留记录_第二张没存上时第一张也删掉()
    {
        _store.FailSaveContaining = "thumb";
        Assert.Equal(EmployeeAvatarService.StorageCode, (await As("amy").SubmitAsync([9], false, default)).ErrorCode);
        Assert.Empty(_store.Objects);
        Assert.Equal(0, await _db.Queryable<EmployeeAvatarSubmission>().CountAsync());
        Assert.Empty(_notifier.Events);
    }

    [Fact]
    public async Task 上传出异常也删干净_当场删不掉的登记下来由后台清理接着删()
    {
        _store.ThrowSaveContaining = "thumb";
        await Assert.ThrowsAsync<OperationCanceledException>(() => As("amy").SubmitAsync([9], false, default));
        Assert.Empty(_store.Objects);

        _store.FailDelete = true;
        await Assert.ThrowsAsync<OperationCanceledException>(() => As("amy").SubmitAsync([9], false, default));
        Assert.Single(_store.Objects);
        Assert.Equal("None", (await As("amy").GetMineAsync(default)).Data!.Status);
        _store.FailDelete = false;
        await RunCleanupAsync(1);
        Assert.Empty(_store.Objects);
        Assert.Empty(_notifier.Events);
    }

    [Fact]
    public async Task 试用范围外的店长和仓库经理不能审_管理员不受限()
    {
        AddUser("mgr3", "StoreManager", "1013");
        AddUser("depot", "WarehouseManager", "1042");
        await As("ben").SubmitAsync([9], false, default);
        var id = (await _db.Queryable<EmployeeAvatarSubmission>().FirstAsync()).Id;
        foreach (var (guid, role) in new[] { ("mgr3", "StoreManager"), ("depot", "WarehouseManager") })
        {
            Assert.Equal(EmployeeAvatarService.NotFoundCode, (await As(guid, role).GetReviewAsync(id, default)).ErrorCode);
            Assert.Equal(EmployeeAvatarService.NotFoundCode, (await As(guid, role).ApproveAsync(id)).ErrorCode);
        }

        // 全部开放以后，他管理的店里的人就归他审。
        _options.StoreCodes = null;
        Assert.True((await As("mgr3", "StoreManager").GetReviewAsync(id, default)).Success);
        Assert.False((await As("depot", "WarehouseManager").GetReviewAsync(id, default)).Success);
        Assert.True((await As("boss2", "Admin").ApproveAsync(id)).Success);
    }

    [Fact]
    public async Task 换照片时旧的一直用到新的通过_退回时旧的不受影响_审核前再交一张只留最新()
    {
        var first = await SubmitAndApproveAsync("amy");
        var old = await ThumbAsync("ben", "amy");
        Assert.NotNull(old);

        await As("amy").SubmitAsync([9], false, default);
        Assert.Equal(old, await ThumbAsync("ben", "amy"));
        await As("amy").SubmitAsync([9], false, default);
        var pending = Assert.Single((await As("mgr", "StoreManager").GetPendingAsync(default)).Data!);
        Assert.NotNull(pending.CurrentPhotoUrl);
        Assert.True((await As("mgr", "StoreManager").RejectAsync(pending.Id, new() { Reason = "FaceCovered", Note = " 摘掉墨镜 " })).Success);

        var mine = (await As("amy").GetMineAsync(default)).Data!;
        Assert.Equal(("Rejected", "FaceCovered", "摘掉墨镜", true), (mine.Status, mine.RejectReason, mine.RejectNote, mine.HasCurrent));
        Assert.Equal(old, await ThumbAsync("ben", "amy"));

        await SubmitAndApproveAsync("amy");
        Assert.NotEqual(old, await ThumbAsync("ben", "amy"));
        Assert.Equal(EmployeeAvatarStatuses.Superseded, (await RowAsync(first)).Status);
        Assert.Equal("Approved", (await As("amy").GetMineAsync(default)).Data!.Status);
        // 每条待审通知最后都撤回了，本人收到两次通过、一次退回。
        Assert.Equal(_notifier.Events.Count(item => item.StartsWith("submitted")), _notifier.Events.Count(item => item.StartsWith("revoked")));
        Assert.Equal(["decided:True", "decided:False", "decided:True"], _notifier.Events.Where(item => item.StartsWith("decided")));
    }

    [Fact]
    public async Task 店长只审自己管理的店里的普通员工_店长和管理员的归管理员_谁都不能审自己()
    {
        foreach (var guid in new[] { "amy", "ben", "mgr", "mgr2", "boss" })
        {
            Assert.True((await As(guid).SubmitAsync([9], false, default)).Success);
        }

        var manager = (await As("mgr", "StoreManager").GetPendingAsync(default)).Data!;
        Assert.Equal(["amy", "ben"], manager.Select(item => item.UserGuid).Order());
        // 店长看不到这个人还在别的店。
        Assert.Equal(["Store 1042"], manager.Single(item => item.UserGuid == "ben").StoreNames);
        Assert.Equal(["amy", "ben", "mgr", "mgr2"], (await As("boss", "Admin").GetPendingAsync(default)).Data!.Select(item => item.UserGuid).Order());
        Assert.Equal(["amy", "ben", "boss", "mgr", "mgr2"], (await As("boss2", "Admin").GetPendingAsync(default)).Data!.Select(item => item.UserGuid).Order());
        Assert.Equal(5, (await As("boss2", "Admin").GetReviewSummaryAsync(default)).Data!.PendingCount);

        foreach (var (reviewer, role, target) in new[]
                 { ("mgr", "StoreManager", "mgr2"), ("mgr", "StoreManager", "mgr"), ("boss", "Admin", "boss"), ("amy", "StoreStaff", "ben") })
        {
            var id = (await _db.Queryable<EmployeeAvatarSubmission>().FirstAsync(item => item.UserGUID == target)).Id;
            Assert.Equal(EmployeeAvatarService.NotFoundCode, (await As(reviewer, role).ApproveAsync(id)).ErrorCode);
            Assert.Equal(EmployeeAvatarService.NotFoundCode, (await As(reviewer, role).GetReviewAsync(id, default)).ErrorCode);
        }
    }

    [Fact]
    public async Task 两个人先后审同一张_后一个得到冲突_原因乱填不收()
    {
        await As("amy").SubmitAsync([9], false, default);
        var id = (await As("mgr", "StoreManager").GetPendingAsync(default)).Data!.Single().Id;
        Assert.Equal(EmployeeAvatarService.InvalidReasonCode, (await As("mgr", "StoreManager").RejectAsync(id, new() { Reason = "Ugly" })).ErrorCode);
        Assert.True((await As("mgr", "StoreManager").ApproveAsync(id)).Success);
        Assert.Equal(EmployeeAvatarService.ConflictCode, (await As("boss", "Admin").RejectAsync(id, new() { Reason = "Other" })).ErrorCode);
        Assert.Equal(EmployeeAvatarService.ConflictCode, (await As("boss", "Admin").ApproveAsync(id)).ErrorCode);
        Assert.Equal(EmployeeAvatarStatuses.Approved, (await RowAsync(id)).Status);
    }

    [Fact]
    public async Task 缺头像名单_交了或有了的不在_最近被退回的标出来()
    {
        await SubmitAndApproveAsync("amy");
        await As("ben").SubmitAsync([9], false, default);
        Assert.Empty((await As("mgr", "StoreManager").GetMissingAsync(default)).Data!);
        var id = (await As("mgr", "StoreManager").GetPendingAsync(default)).Data!.Single().Id;
        await As("mgr", "StoreManager").RejectAsync(id, new() { Reason = "Other" });
        var missing = Assert.Single((await As("mgr", "StoreManager").GetMissingAsync(default)).Data!);
        Assert.Equal(("ben", true), (missing.UserGuid, missing.LastRejected));
        Assert.Equal(["ben", "mgr", "mgr2"], (await As("boss", "Admin").GetMissingAsync(default)).Data!.Select(item => item.UserGuid).Order());
    }

    [Fact]
    public async Task 小头像只给试用范围的人_只有通过的_关掉开关全部回到字母()
    {
        await SubmitAndApproveAsync("amy");
        await As("ben").SubmitAsync([9], false, default);
        var request = new EmployeeAvatarThumbnailsRequest { UserGuids = ["amy", "ben", "far", "nobody", ""] };
        Assert.Equal(["amy"], (await As("mgr").GetThumbnailsAsync(request, default)).Data!.Items.Select(item => item.UserGuid));
        Assert.False((await As("far").GetThumbnailsAsync(request, default)).Data!.Enabled);
        _options = new EmployeeAvatarOptions();
        var closed = (await As("mgr").GetThumbnailsAsync(request, default)).Data!;
        Assert.False(closed.Enabled);
        Assert.Empty(closed.Items);
    }

    [Fact]
    public async Task 半身大图_同店可以看_不同店要群聊服务说能私聊()
    {
        _options = new EmployeeAvatarOptions { Enabled = true };
        await SubmitAndApproveAsync("amy");
        Assert.NotNull((await As("mgr").GetPhotoAsync("amy", default)).Data!.Url);
        Assert.NotNull((await As("boss2", "Admin").GetPhotoAsync("amy", default)).Data!.Url);
        Assert.Equal(EmployeeAvatarService.ForbiddenCode, (await As("far").GetPhotoAsync("amy", default)).ErrorCode);
        _chatPairs.Add(("far", "amy"));
        Assert.NotNull((await As("far").GetPhotoAsync("amy", default)).Data!.Url);
        Assert.Null((await As("amy").GetPhotoAsync("ben", default)).Data!.Url);
    }

    [Fact]
    public async Task 本人撤回和撤下_照片马上删_开关关了也能删()
    {
        await SubmitAndApproveAsync("amy");
        await As("amy").SubmitAsync([9], false, default);
        Assert.Equal("Approved", (await As("amy").RemoveMineAsync(false, default)).Data!.Status);
        Assert.Equal(2, _store.Objects.Count);
        _options = new EmployeeAvatarOptions();
        await As("amy").RemoveMineAsync(true, default);
        Assert.Empty(_store.Objects);
        Assert.False(await _db.Queryable<EmployeeAvatarSubmission>().AnyAsync(item => item.PhotosDeletedAtUtc == null));
    }

    [Fact]
    public async Task 到期清理_退回换下满7天删_不到的留着_离职30天删_删失败下轮再删()
    {
        var superseded = await SubmitAndApproveAsync("amy");
        var current = await SubmitAndApproveAsync("amy");
        var leaver = await SubmitAndApproveAsync("ben");
        await RunCleanupAsync(6);
        Assert.Equal(6, _store.Objects.Count);

        _store.FailDelete = true;
        await RunCleanupAsync(8);
        Assert.Null((await RowAsync(superseded)).PhotosDeletedAtUtc);
        _store.FailDelete = false;
        await RunCleanupAsync(8);
        Assert.NotNull((await RowAsync(superseded)).PhotosDeletedAtUtc);
        Assert.Equal(4, _store.Objects.Count);

        var leftAt = Now.UtcDateTime;
        await _db.Updateable<User>().SetColumns(user => user.IsActive == false)
            .SetColumns(user => user.UpdatedAt == leftAt).Where(user => user.UserGUID == "ben").ExecuteCommandAsync();
        await RunCleanupAsync(29);
        Assert.Equal(EmployeeAvatarStatuses.Approved, (await RowAsync(leaver)).Status);
        await RunCleanupAsync(31);
        Assert.Equal(EmployeeAvatarStatuses.Removed, (await RowAsync(leaver)).Status);
        Assert.NotNull((await RowAsync(leaver)).PhotosDeletedAtUtc);
        Assert.Null((await RowAsync(current)).PhotosDeletedAtUtc);
        Assert.Equal(2, _store.Objects.Count);
    }

    [Fact]
    public async Task 通知发给谁_普通员工给店长_店长给管理员_店长都没权限时给管理员()
    {
        var allowed = new HashSet<string> { "mgr" };
        var roles = new Mock<IRoleService>();
        roles.Setup(item => item.UserHasPermissionAsync(It.IsAny<string>(), Permissions.EmployeeProfiles.ReviewAvatarManagedStore))
            .ReturnsAsync((string guid, string _) => ApiResponse<bool>.OK(allowed.Contains(guid)));
        var notifier = new EmployeeAvatarNotifier(
            CreateContext(), Mock.Of<BlazorApp.Api.Features.Notifications.INotificationPublisher>(), roles.Object, Monitor(),
            NullLogger<EmployeeAvatarNotifier>.Instance);
        Assert.Equal(["mgr"], await notifier.FindReviewersAsync("amy"));
        // ben 也在 1013：那边的店长不在试用范围，不通知。
        AddUser("mgr3", "StoreManager", "1013");
        allowed.Add("mgr3");
        Assert.Equal(["mgr"], await notifier.FindReviewersAsync("ben"));
        _options.StoreCodes = null;
        Assert.Equal(["mgr", "mgr3"], (await notifier.FindReviewersAsync("ben")).Order());
        _options.StoreCodes = "1042";
        Assert.Equal(["boss", "boss2"], (await notifier.FindReviewersAsync("mgr")).Order());
        Assert.Equal(["boss2"], await notifier.FindReviewersAsync("boss"));
        allowed.Clear();
        Assert.Equal(["boss", "boss2"], (await notifier.FindReviewersAsync("amy")).Order());
    }

    [Fact]
    public async Task 要求真实头像的账号_旧上传入口不再给签名_其他人和证件照不受影响()
    {
        var media = (string guid) => new EmployeeProfileMediaService(
            CreateContext(), Mock.Of<ICurrentUserService>(item => item.GetCurrentUserGuid() == guid), null!,
            NullLogger<EmployeeProfileMediaService>.Instance, null, Monitor());
        var result = await media("amy").CreateUploadSignatureAsync(new() { Kind = "avatar", ContentType = "image/jpeg", FileSize = 1000 });
        Assert.Equal("AVATAR_CAPTURE_REQUIRED", result.ErrorCode);
        _db.CodeFirst.InitTables(typeof(EmployeeImageUploadTicket));
        // 走到取签名那一步（这里没有给存储）说明没有被拦。
        await Assert.ThrowsAsync<NullReferenceException>(() =>
            media("far").CreateUploadSignatureAsync(new() { Kind = "avatar", ContentType = "image/jpeg", FileSize = 1000 }));
        await Assert.ThrowsAsync<NullReferenceException>(() =>
            media("amy").CreateUploadSignatureAsync(new() { Kind = "identity", ContentType = "image/jpeg", FileSize = 1000 }));
    }

    [Fact]
    public void 控制器_本人接口只要求登录_审核接口都要审核权限()
    {
        foreach (var method in typeof(EmployeeAvatarsController).GetMethods().Where(item => item.DeclaringType == typeof(EmployeeAvatarsController)))
        {
            var policies = method.GetCustomAttributes(typeof(AuthorizeAttribute), false).Cast<AuthorizeAttribute>().Select(item => item.Policy).ToArray();
            var route = method.GetCustomAttributes(false).OfType<Microsoft.AspNetCore.Mvc.Routing.HttpMethodAttribute>().Single().Template!;
            Assert.Equal(route.StartsWith("reviews") ? [Permissions.EmployeeProfiles.ReviewAvatarManagedStore] : [], policies);
        }
    }

    // ------------------------------------------------------------------ 工具

    private async Task<string> SubmitAndApproveAsync(string guid)
    {
        Assert.True((await As(guid).SubmitAsync([9], false, default)).Success);
        var id = (await _db.Queryable<EmployeeAvatarSubmission>().FirstAsync(item => item.UserGUID == guid && item.Status == "Pending")).Id;
        Assert.True((await As("boss", "Admin").ApproveAsync(id)).Success);
        return id;
    }

    private async Task<string?> ThumbAsync(string viewer, string target) =>
        (await As(viewer).GetThumbnailsAsync(new() { UserGuids = [target] }, default)).Data!.Items.SingleOrDefault()?.Url;

    private Task<EmployeeAvatarSubmission> RowAsync(string id) => _db.Queryable<EmployeeAvatarSubmission>().FirstAsync(item => item.Id == id);

    private Task RunCleanupAsync(int daysLater) => EmployeeAvatarCleanup.RunAsync(_db, _store, Now.UtcDateTime.AddDays(daysLater), default);

    private void AddUser(string guid, string role, params string[] stores)
    {
        _db.Insertable(new User { UserGUID = guid, Username = guid, Email = $"{guid}@x", IsActive = true, CreatedAt = new DateTime(2026, 1, 1) }).ExecuteCommand();
        _db.Insertable(new UserRole { UserRoleGUID = $"ur-{guid}", UserGUID = guid, RoleGUID = $"r-{role}" }).ExecuteCommand();
        foreach (var code in stores)
        {
            _db.Insertable(new UserStore { UserStoreGUID = $"us-{guid}-{code}", UserGUID = guid, StoreGUID = $"s-{code}", IsPrimary = true }).ExecuteCommand();
        }
    }

    private IOptionsMonitor<EmployeeAvatarOptions> Monitor()
    {
        var monitor = new Mock<IOptionsMonitor<EmployeeAvatarOptions>>();
        monitor.Setup(item => item.CurrentValue).Returns(() => _options);
        return monitor.Object;
    }

    private EmployeeAvatarService As(string guid, string role = "StoreStaff")
    {
        var identity = new ClaimsIdentity([new Claim(ClaimTypes.Role, role)], "test");
        var http = new HttpContextAccessor { HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(identity) } };
        var stores = _db.Queryable<UserStore>().Where(item => item.UserGUID == guid && item.IsPrimary).Select(item => item.StoreGUID).ToList();
        var scope = new Mock<ICurrentUserManageableStoreScopeService>();
        scope.Setup(item => item.GetScopeAsync()).ReturnsAsync(new CurrentUserManageableStoreScope
        {
            IsAuthenticated = true, IsAllowed = role is "StoreManager" or "WarehouseManager", UserGuid = guid, StoreGuids = stores,
        });
        var chat = new Mock<IChatReachChecker>();
        chat.Setup(item => item.CanReachAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((string from, string to, CancellationToken _) => _chatPairs.Contains((from, to)));
        var clock = new Mock<TimeProvider>();
        // 每次取时间都往后走一秒，和真实情况一样分得出先后。
        clock.Setup(item => item.GetUtcNow()).Returns(() => Now.AddSeconds(_ticks++));
        return new EmployeeAvatarService(
            CreateContext(), Mock.Of<ICurrentUserService>(item => item.GetCurrentUserGuid() == guid), scope.Object, http,
            _inspector, _store, chat.Object, _notifier, Monitor(), clock.Object, NullLogger<EmployeeAvatarService>.Instance);
    }

    private SqlSugarContext CreateContext()
    {
        var context = (SqlSugarContext)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext).GetField("_db", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!.SetValue(context, _db);
        return context;
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        File.Delete(_dbPath);
    }

    private sealed class FakeInspector : IEmployeeAvatarPhotoInspector
    {
        public EmployeeAvatarInspection? Result { get; set; } = new(true, [], [1], [2]);

        public EmployeeAvatarInspection? Inspect(byte[] content) => Result;
    }

    private sealed class FakeStore : IEmployeeAvatarStore
    {
        public HashSet<string> Objects { get; } = [];
        public string? FailSaveContaining { get; set; }
        public string? ThrowSaveContaining { get; set; }
        public bool FailDelete { get; set; }

        public Task<bool> SaveAsync(string objectKey, byte[] jpeg, CancellationToken cancellationToken) =>
            ThrowSaveContaining != null && objectKey.Contains(ThrowSaveContaining) ? throw new OperationCanceledException() : Task.FromResult((FailSaveContaining == null || !objectKey.Contains(FailSaveContaining)) && Objects.Add(objectKey));

        public Task<bool> DeleteAsync(string objectKey, CancellationToken cancellationToken)
        {
            if (!FailDelete)
            {
                Objects.Remove(objectKey);
            }

            return Task.FromResult(!FailDelete);
        }

        public string GetThumbUrl(string objectKey) => $"signed:{objectKey}";

        public string GetPhotoUrl(string objectKey) => $"signed:{objectKey}";
    }

    private sealed class FakeNotifier : IEmployeeAvatarNotifier
    {
        public List<string> Events { get; } = [];

        public Task NotifySubmittedAsync(EmployeeAvatarSubmission submission, User user) => Add($"submitted:{submission.Id}");

        public Task RevokeSubmittedAsync(string submissionId) => Add($"revoked:{submissionId}");

        public Task NotifyDecidedAsync(EmployeeAvatarSubmission submission, bool approved) => Add($"decided:{approved}");

        private Task Add(string item)
        {
            Events.Add(item);
            return Task.CompletedTask;
        }
    }
}
