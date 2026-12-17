using System.Reflection;
using System.Text.Json;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Models.Myob;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Services.Myob;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// MYOB 历史工资单：工资单 ↔ 员工 ↔ 分店 的归类规则、权限范围、缓存、查看记录与控制器。
/// SQLite 临时库 + 假 MYOB + 假考勤源；姓名与金额都是虚构的。
/// </summary>
public sealed partial class MyobPayslipTests : IDisposable
{
    // 悉尼本地 2026-10-29（UTC+10）：UTC 2026-10-28 20:00。
    private static readonly DateTime Now = new(2026, 10, 28, 20, 0, 0, DateTimeKind.Utc);
    private const string Inv = "conn-inv";
    private const string Aus = "conn-aus";

    // 两个公司文件里各自的员工卡 UID（必须是合法 Guid：详情接口会把它拼进 OData 表达式）。
    private const string CardJane = "aaaaaaaa-0000-0000-0000-000000000001"; // 绑定 u-jane
    private const string CardTom = "aaaaaaaa-0000-0000-0000-000000000002"; // 绑定 u-tom
    private const string CardStranger = "aaaaaaaa-0000-0000-0000-000000000003"; // 没绑定
    private const string CardIgnored = "aaaaaaaa-0000-0000-0000-000000000004"; // 在忽略名单
    private const string CardJaneAus = "bbbbbbbb-0000-0000-0000-000000000001"; // Jane 在 Australian 的卡

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"hb-myob-payslip-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;
    private readonly FakeApi _api = new();
    private readonly FakeScope _scope = new();
    private readonly FakePermissions _permissions = new();
    private readonly FakeSource _source = new();

    public MyobPayslipTests()
    {
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"Data Source={_dbPath}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(
            typeof(MyobConnection), typeof(MyobStoreMapping), typeof(EmployeeMyobLink), typeof(EmployeePayrollEmployer),
            typeof(MyobEmployeeIgnore), typeof(Store), typeof(UserStore), typeof(MyobPayslipViewLog), typeof(User),
            typeof(MyobPayslipSnapshot), typeof(MyobPayslipSyncState));
        Seed();
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    /// <summary>
    /// 数据：1002 Wallsend → Investment；1003 Bankstown → Australian；1005 Newcastle → Investment。
    /// Jane：Wallsend + Bankstown 两店，两个公司各有一张卡（跨公司）；Tom：只在 Newcastle（Investment）；
    /// Stranger：Investment 里有卡但没绑定；Ignored：在忽略名单。
    /// </summary>
    private void Seed()
    {
        foreach (var (guid, name) in new[] { (Inv, "Hot Bargain Investment Pty Ltd"), (Aus, "Hot Bargain Australian Pty Ltd") })
        {
            _db.Insertable(new MyobConnection
            {
                ConnectionGuid = guid, BusinessId = $"biz-{guid}", BusinessName = name,
                Status = MyobConnectionStatuses.Active, AuthorizedAt = Now, CreatedAt = Now,
            }).ExecuteCommand();
        }

        _db.Insertable(new MyobConnection
        {
            ConnectionGuid = "conn-off", BusinessId = "biz-off", BusinessName = "Disconnected Pty Ltd",
            Status = "Disconnected", AuthorizedAt = Now, CreatedAt = Now,
        }).ExecuteCommand();

        foreach (var (code, name, conn) in new[] { ("1002", "Wallsend", Inv), ("1003", "Bankstown", Aus), ("1005", "Newcastle", Inv) })
        {
            _db.Insertable(new Store { StoreGUID = $"g-{code}", StoreCode = code, StoreName = name, IsActive = true }).ExecuteCommand();
            _db.Insertable(new MyobStoreMapping { StoreCode = code, ConnectionGuid = conn, MappedAt = Now }).ExecuteCommand();
        }

        foreach (var (user, store) in new[] { ("u-jane", "1002"), ("u-jane", "1003"), ("u-tom", "1005") })
        {
            _db.Insertable(new UserStore { UserStoreGUID = Guid.NewGuid().ToString(), UserGUID = user, StoreGUID = $"g-{store}" }).ExecuteCommand();
        }

        Bind("u-jane", Inv, CardJane);
        Bind("u-jane", Aus, CardJaneAus);
        Bind("u-tom", Inv, CardTom);
        _db.Insertable(new MyobEmployeeIgnore { ConnectionGuid = Inv, MyobEmployeeUid = CardIgnored, IgnoredAt = Now }).ExecuteCommand();
    }

    private void Bind(string user, string connection, string card, DateTime? unboundAt = null) =>
        _db.Insertable(new EmployeeMyobLink
        {
            UserGuid = user, ConnectionGuid = connection, MyobEmployeeUid = card, BoundAt = Now.AddDays(-100), UnboundAt = unboundAt,
        }).ExecuteCommand();

    private static MyobPayrollAdviceRecord Slip(
        string card, string name, string paymentDate, decimal gross = 1000m, decimal net = 800m, string? periodStart = null,
        params MyobPayrollAdviceLine[] lines) =>
        new("Hot Bargain Pty Ltd", "12345678901", card, name, "E-" + name[..2],
            DateTime.Parse(periodStart ?? DateTime.Parse(paymentDate).AddDays(-13).ToString("yyyy-MM-dd")),
            DateTime.Parse(paymentDate).AddDays(-4), DateTime.Parse(paymentDate), "Fortnightly", gross, net, "Sample Super", 24m, "1263",
            lines.Length > 0
                ? lines
                :
                [
                    new MyobPayrollAdviceLine("Base Hourly", "Wage", 40m, 25m, gross, gross * 10),
                    new MyobPayrollAdviceLine("PAYG Withholding", "Tax", null, null, -(gross - net), -(gross - net) * 10),
                    new MyobPayrollAdviceLine("Superannuation Guarantee", "Superannuation", null, null, 115m, 1150m),
                ]);

    private readonly FakeEmailSender _email = new();

    private MyobPayslipSyncService SyncService(TimeProvider? time = null) =>
        new(_db, _api, new FakeTokens(), time ?? new FakeTime(Now));

    private MyobPayslipService Service(TimeProvider? time = null) =>
        new(_db, SyncService(time), _scope, _permissions, _source, time ?? new FakeTime(Now), _email);

    private static MyobPayslipQuery Q(string? storeCode = null, string? connection = null, string? keyword = null,
        bool unassigned = false, string? from = "2026-08-01", string? to = "2026-10-29") =>
        new() { StoreCode = storeCode, ConnectionGuid = connection, Keyword = keyword, OnlyUnassigned = unassigned, From = from, To = to };

    // 读取路径只读本地快照：改过假 MYOB（_api）的用例，在读之前必须先同步一次。
    private int _callsAtSync;

    private async Task<IReadOnlyList<MyobPayslipSyncOutcome>> SyncAllAsync(TimeProvider? time = null)
    {
        var connections = await _db.Queryable<MyobConnection>().Where(item => item.Status == MyobConnectionStatuses.Active).ToListAsync();
        var outcomes = await SyncService(time).SyncAsync(connections, MyobPayslipSyncTrigger.Scheduled, CancellationToken.None);
        _callsAtSync = _api.Calls;
        return outcomes;
    }

    private async Task GivenSyncedSlipsAsync()
    {
        GivenSlips();
        await SyncAllAsync();
    }

    /// <summary>同步之后读取（列表 / 明细 / 工时 / PDF / 邮件）一次都不请求 MYOB。</summary>
    private void AssertNoMyobRequestsSinceSync() => Assert.Equal(_callsAtSync, _api.Calls);

    private void GivenSlips()
    {
        _api.Slips[Inv] =
        [
            Slip(CardJane, "Jane Sample", "2026-10-23"),
            Slip(CardTom, "Tom Sample", "2026-10-23"),
            Slip(CardStranger, "Stan Stranger", "2026-10-23"),
            Slip(CardIgnored, "Ivy Ignored", "2026-10-23"),
        ];
        _api.Slips[Aus] = [Slip(CardJaneAus, "Jane Sample", "2026-10-23", 500m, 450m)];
        // Jane 本期在 Wallsend、Bankstown 都有考勤；Tom 在 Newcastle。
        _source.Pairs.AddRange([("u-jane", "1002"), ("u-jane", "1003"), ("u-tom", "1005")]);
    }

    private void AsAdmin() => _permissions.Granted.Add(Permissions.Myob.Payslip.ViewAllStores);

    private void AsManager(params string[] stores)
    {
        _permissions.Granted.Add(Permissions.Myob.Payslip.ViewManagedStore);
        _scope.Scope = new CurrentUserManageableStoreScope
        {
            IsAllowed = true, IsAuthenticated = true, IsStoreManager = true, UserGuid = "u-mgr", StoreCodes = stores,
        };
    }

    /// <summary>普通员工：已登录、没有任何工资单权限、不是店长 / 管理员（范围服务返回 IsAllowed=false）。</summary>
    private void AsEmployee(string userGuid) =>
        _scope.Scope = new CurrentUserManageableStoreScope
        {
            IsAuthenticated = true, IsAllowed = false, UserGuid = userGuid, Message = "当前账号没有店员管理权限",
        };

    // ───────────────────────── 归类规则（纯函数） ─────────────────────────

    private static EmployeePayrollEmployer Override(string store, string? connection, string from) =>
        new() { UserGuid = "u", StoreCode = store, ConnectionGuid = connection, EffectiveFrom = DateTime.Parse(from) };

    private static readonly IReadOnlyDictionary<string, string?> Mappings = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
    {
        ["1002"] = Inv, ["1003"] = Aus, ["1005"] = Inv,
    };

    [Fact]
    public void 归类_考勤分店且支付日由本公司发薪_归为Attendance_同公司多店一张单同时出现在多个分店下()
    {
        var placement = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), ["1005", "1002"], ["1002"], Mappings, []);
        Assert.Equal(MyobPayslipPlacements.Attendance, placement.Kind);
        Assert.Equal(["1002", "1005"], placement.StoreCodes.ToArray()); // 排序、不拆分金额
    }

    [Fact]
    public void 归类_跨公司_每家公司的工资单只归到由该公司发薪的分店()
    {
        // Jane 在 Wallsend（Investment）和 Bankstown（Australian）都有考勤。
        var inv = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), ["1002", "1003"], ["1002", "1003"], Mappings, []);
        var aus = MyobPayslipMatcher.Place(Aus, new DateTime(2026, 10, 23), ["1002", "1003"], ["1002", "1003"], Mappings, []);
        Assert.Equal(["1002"], inv.StoreCodes.ToArray());
        Assert.Equal(["1003"], aus.StoreCodes.ToArray());
    }

    [Fact]
    public void 归类_员工覆盖按支付日当天生效_老工资单仍归到当时的分店()
    {
        // 1003 Bankstown 默认 Australian；员工自 2026-10-01 起改由 Investment 发薪。
        var rows = new[] { Override("1003", Inv, "2026-10-01") };
        var before = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 9, 24), ["1003"], [], Mappings, rows);
        var after = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), ["1003"], [], Mappings, rows);
        Assert.Equal(MyobPayslipPlacements.Unknown, before.Kind); // 9 月还是 Australian 发薪：Investment 的单不归它
        Assert.Equal(["1003"], after.StoreCodes.ToArray());
        Assert.Equal(MyobPayslipPlacements.Attendance, after.Kind);
    }

    [Fact]
    public void 归类_覆盖改回按分店_回到分店映射的公司()
    {
        var rows = new[] { Override("1003", Inv, "2026-10-01"), Override("1003", null, "2026-10-15") };
        var placement = MyobPayslipMatcher.Place(Aus, new DateTime(2026, 10, 23), ["1003"], [], Mappings, rows);
        Assert.Equal(["1003"], placement.StoreCodes.ToArray());
    }

    [Fact]
    public void 归类_周期内没有考勤数据_回退到员工当前分店_标为Inferred()
    {
        var placement = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), [], ["1002", "1003"], Mappings, []);
        Assert.Equal(MyobPayslipPlacements.Inferred, placement.Kind);
        Assert.Equal(["1002"], placement.StoreCodes.ToArray()); // 1003 由 Australian 发薪，不属于这张 Investment 的单
    }

    [Fact]
    public void 归类_考勤分店不由本公司发薪_不会因此进入分店集合_仍可回退当前分店()
    {
        var placement = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), ["1003"], ["1005"], Mappings, []);
        Assert.Equal(MyobPayslipPlacements.Inferred, placement.Kind);
        Assert.Equal(["1005"], placement.StoreCodes.ToArray());
    }

    [Fact]
    public void 归类_考勤和当前分店都对不上_Unknown()
    {
        var placement = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), [], ["1003"], Mappings, []);
        Assert.Equal(MyobPayslipPlacements.Unknown, placement.Kind);
        Assert.Empty(placement.StoreCodes);
    }

    [Fact]
    public void 归类_分店还没映射公司_不会被当作任何公司发薪()
    {
        var mappings = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase) { ["9999"] = null };
        var placement = MyobPayslipMatcher.Place(Inv, new DateTime(2026, 10, 23), ["9999"], ["9999"], mappings, []);
        Assert.Equal(MyobPayslipPlacements.Unknown, placement.Kind);
    }

    [Fact]
    public void 找绑定_优先有效绑定_否则取最近解除的_解绑后历史工资单不消失_找不到为空()
    {
        var old = new EmployeeMyobLink { UserGuid = "u-old", ConnectionGuid = Inv, MyobEmployeeUid = CardJane, BoundAt = Now.AddDays(-300), UnboundAt = Now.AddDays(-200) };
        var older = new EmployeeMyobLink { UserGuid = "u-older", ConnectionGuid = Inv, MyobEmployeeUid = CardJane, BoundAt = Now.AddDays(-500), UnboundAt = Now.AddDays(-400) };
        var active = new EmployeeMyobLink { UserGuid = "u-now", ConnectionGuid = Inv, MyobEmployeeUid = CardJane, BoundAt = Now.AddDays(-100) };
        var otherCompany = new EmployeeMyobLink { UserGuid = "u-x", ConnectionGuid = Aus, MyobEmployeeUid = CardJane, BoundAt = Now };

        Assert.Equal("u-now", MyobPayslipMatcher.ResolveLink([old, older, active, otherCompany], Inv, CardJane)!.UserGuid);
        Assert.Equal("u-old", MyobPayslipMatcher.ResolveLink([older, old, otherCompany], Inv, CardJane)!.UserGuid);
        Assert.Null(MyobPayslipMatcher.ResolveLink([otherCompany], Inv, CardJane));
        Assert.Equal("u-now", MyobPayslipMatcher.ResolveLink([active], Inv, CardJane.ToUpperInvariant())!.UserGuid); // UID 大小写不敏感
    }

    [Fact]
    public void 可见性_全部分店什么都看得到_管辖分店只看已绑定且有交集的_本人绑定的不看分店归属()
    {
        var attendance = new MyobPayslipPlacement(MyobPayslipPlacements.Attendance, ["1002", "1005"]);
        var unknown = new MyobPayslipPlacement(MyobPayslipPlacements.Unknown, []);
        var unbound = new MyobPayslipPlacement(MyobPayslipPlacements.Unbound, []);

        Assert.True(MyobPayslipMatcher.IsVisible(MyobPayslipAccess.Everything, null, unbound));
        Assert.True(MyobPayslipMatcher.IsVisible(MyobPayslipAccess.Everything, "u-tom", unknown));

        var manager = MyobPayslipAccess.Stores(["1005"], "u-mgr");
        Assert.True(MyobPayslipMatcher.IsVisible(manager, "u-tom", attendance)); // 有交集：整张都能看
        Assert.False(MyobPayslipMatcher.IsVisible(manager, null, attendance)); // 未绑定：不可见
        Assert.False(MyobPayslipMatcher.IsVisible(manager, "u-tom", unknown));
        Assert.False(MyobPayslipMatcher.IsVisible(MyobPayslipAccess.Stores(["1003"]), "u-tom", attendance));
        Assert.True(MyobPayslipMatcher.IsVisible(MyobPayslipAccess.Stores(["1002"]), "u-tom", attendance));
        // 店长本人的工资单：归到非管辖分店、甚至无法确定分店，也能看（GUID 比较不分大小写）。
        Assert.True(MyobPayslipMatcher.IsVisible(manager, "u-mgr", new MyobPayslipPlacement(MyobPayslipPlacements.Attendance, ["1003"])));
        Assert.True(MyobPayslipMatcher.IsVisible(manager, "U-MGR", unknown));
        Assert.False(manager.SelfOnly);
        Assert.False(MyobPayslipAccess.Everything.SelfOnly);

        // 仅本人（没有任何查看权限的普通员工）：只看绑定到自己的；别人的、未绑定的都不可见。
        var self = MyobPayslipAccess.Self("u-jane");
        Assert.True(self.SelfOnly);
        Assert.True(MyobPayslipMatcher.IsVisible(self, "u-jane", attendance));
        Assert.True(MyobPayslipMatcher.IsVisible(self, "u-jane", unknown));
        Assert.False(MyobPayslipMatcher.IsVisible(self, "u-tom", attendance));
        Assert.False(MyobPayslipMatcher.IsVisible(self, null, unbound));

        Assert.True(MyobPayslipMatcher.IsUnassigned(MyobPayslipPlacements.Unbound));
        Assert.True(MyobPayslipMatcher.IsUnassigned(MyobPayslipPlacements.Unknown));
        Assert.False(MyobPayslipMatcher.IsUnassigned(MyobPayslipPlacements.Inferred));
    }

    // ───────────────────────── 列表 ─────────────────────────

    [Fact]
    public async Task 列表_全部分店权限_看到所有已绑定行加未绑定行_忽略名单不展示_合计与分店标签正确()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();

        var response = await Service().ListAsync(Q(), CancellationToken.None);

        Assert.True(response.Success);
        var list = response.Data!;
        Assert.True(list.CanViewAllStores);
        Assert.All(list.Companies, status => Assert.True(status.Ok));
        // Inv：Jane、Tom、Stranger（Ignored 被排除）；Aus：Jane → 共 4 张。
        Assert.Equal(4, list.TotalCount);
        Assert.DoesNotContain(list.Rows, row => row.EmployeeUid == CardIgnored);
        Assert.Equal(1, list.UnassignedCount);
        Assert.Equal(1000m * 3 + 500m, list.GrossTotal);
        Assert.Equal(800m * 3 + 450m, list.NetTotal);
        Assert.Equal(4, list.EmployeeCount); // 以（公司，员工卡）计：Jane 在两家公司各算一张卡

        var janeInv = list.Rows.Single(row => row.ConnectionGuid == Inv && row.EmployeeUid == CardJane);
        Assert.Equal("u-jane", janeInv.UserGuid);
        Assert.Equal(["1002"], janeInv.Stores.Select(s => s.StoreCode).ToArray());
        Assert.Equal("1002 Wallsend", janeInv.Stores[0].StoreLabel);
        Assert.Equal(MyobPayslipPlacements.Attendance, janeInv.Placement);
        Assert.Equal(-200m, janeInv.TaxTotal); // 税行合计（负数）
        var janeAus = list.Rows.Single(row => row.ConnectionGuid == Aus);
        Assert.Equal(["1003"], janeAus.Stores.Select(s => s.StoreCode).ToArray());

        var stranger = list.Rows.Single(row => row.EmployeeUid == CardStranger);
        Assert.Equal(MyobPayslipPlacements.Unbound, stranger.Placement);
        Assert.Null(stranger.UserGuid);
        Assert.Empty(stranger.Stores);
    }

    [Fact]
    public async Task 列表_按分店过滤_跨公司员工在各自公司的分店下出现_未归属行不出现()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();

        var wallsend = (await Service().ListAsync(Q("1002"), CancellationToken.None)).Data!;
        Assert.Equal([(Inv, CardJane)], wallsend.Rows.Select(row => (row.ConnectionGuid, row.EmployeeUid)).ToArray());

        var bankstown = (await Service().ListAsync(Q("1003"), CancellationToken.None)).Data!;
        Assert.Equal([(Aus, CardJaneAus)], bankstown.Rows.Select(row => (row.ConnectionGuid, row.EmployeeUid)).ToArray());

        var newcastle = (await Service().ListAsync(Q("1005"), CancellationToken.None)).Data!;
        Assert.Equal([CardTom], newcastle.Rows.Select(row => row.EmployeeUid).ToArray());
        Assert.Equal(1, newcastle.UnassignedCount); // 未归属数量不受分店过滤影响
    }

    [Fact]
    public async Task 列表_同公司多店员工_一张单同时出现在两个分店下_金额不拆分()
    {
        _api.Slips[Inv] = [Slip(CardTom, "Tom Sample", "2026-10-23")];
        await SyncAllAsync();
        _source.Pairs.AddRange([("u-tom", "1005"), ("u-tom", "1002")]);
        AsAdmin();

        var atNewcastle = (await Service().ListAsync(Q("1005"), CancellationToken.None)).Data!;
        var atWallsend = (await Service().ListAsync(Q("1002"), CancellationToken.None)).Data!;
        Assert.Single(atNewcastle.Rows);
        Assert.Single(atWallsend.Rows);
        Assert.Equal(1000m, atNewcastle.Rows[0].GrossPay);
        Assert.Equal(1000m, atWallsend.Rows[0].GrossPay);
    }

    [Fact]
    public async Task 列表_没有考勤数据_按当前分店推断并标Inferred()
    {
        _api.Slips[Inv] = [Slip(CardTom, "Tom Sample", "2026-10-23")]; // 不加 Pairs
        await SyncAllAsync();
        AsAdmin();

        var row = Assert.Single((await Service().ListAsync(Q(), CancellationToken.None)).Data!.Rows);
        Assert.Equal(MyobPayslipPlacements.Inferred, row.Placement);
        Assert.Equal(["1005"], row.Stores.Select(s => s.StoreCode).ToArray());
    }

    [Fact]
    public async Task 列表_已绑定但分店对不上_归为无法确定_计入未归属并可单独筛选()
    {
        // Tom 没有考勤数据，当前分店 Newcastle 由 Investment 发薪；换成一张 Australian 的单则对不上。
        _db.Insertable(new EmployeeMyobLink { UserGuid = "u-tom", ConnectionGuid = Aus, MyobEmployeeUid = "bbbbbbbb-0000-0000-0000-000000000009", BoundAt = Now }).ExecuteCommand();
        _api.Slips[Aus] = [Slip("bbbbbbbb-0000-0000-0000-000000000009", "Tom Sample", "2026-10-23")];
        await SyncAllAsync();
        AsAdmin();

        var all = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        var row = Assert.Single(all.Rows);
        Assert.Equal(MyobPayslipPlacements.Unknown, row.Placement);
        Assert.Equal(1, all.UnassignedCount);

        var only = (await Service().ListAsync(Q(unassigned: true), CancellationToken.None)).Data!;
        Assert.Single(only.Rows);
    }

    [Fact]
    public async Task 列表_只看未归属_只包含未绑定与无法确定的行()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var only = (await Service().ListAsync(Q(unassigned: true), CancellationToken.None)).Data!;
        Assert.Equal([CardStranger], only.Rows.Select(row => row.EmployeeUid).ToArray());
    }

    [Fact]
    public async Task 列表_关键字匹配员工姓名或MYOB编号_不区分大小写()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var byName = (await Service().ListAsync(Q(keyword: "tom"), CancellationToken.None)).Data!;
        Assert.Equal([CardTom], byName.Rows.Select(row => row.EmployeeUid).ToArray());
        var byId = (await Service().ListAsync(Q(keyword: "E-Ja"), CancellationToken.None)).Data!;
        Assert.Equal(2, byId.Rows.Count); // Jane 在两家公司
    }

    [Fact]
    public async Task 列表_一家公司从没同步成功_标SyncPending且不当作没有工资单_另一家的数据照常返回()
    {
        GivenSlips();
        _api.Errors[Aus] = new MyobApiException(MyobErrorCodes.ApiCallFailed, "MYOB 工资单报表接口返回 401", System.Net.HttpStatusCode.Unauthorized);
        AsAdmin();
        var outcomes = await SyncAllAsync();
        Assert.Equal(MyobPayslipSyncStatuses.Failed, outcomes.Single(item => item.ConnectionGuid == Aus).Status);

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        var pending = list.Companies.Single(status => status.ConnectionGuid == Aus);
        Assert.False(pending.Ok); // 本地没有这家公司的任何数据
        Assert.Equal(MyobPayslipErrorCodes.SyncPending, pending.ErrorCode);
        Assert.Contains("401", pending.SyncError, StringComparison.Ordinal); // 带出同步失败的原因（只含状态码）
        Assert.Null(pending.LastSyncedAt);
        Assert.True(list.Companies.Single(status => status.ConnectionGuid == Inv).Ok);
        Assert.Equal(3, list.TotalCount); // 只有 Investment 的 Jane、Tom、Stranger
        Assert.Equal(list.Companies.Single(status => status.ConnectionGuid == Inv).LastSyncedAt, list.FetchedAt); // 取已同步公司的时间

        // 全部公司都没同步成功：没有「最近同步时间」，不能用当前时间冒充。
        var onlyPending = (await Service().ListAsync(Q(connection: Aus), CancellationToken.None)).Data!;
        Assert.Equal(string.Empty, onlyPending.FetchedAt);
    }

    [Fact]
    public async Task 列表_同步失败后保留上次成功的数据_状态带出失败原因_恢复后清空()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        _api.Errors[Inv] = new MyobApiException(MyobErrorCodes.ApiCallFailed, "MYOB 工资单报表接口返回 503");
        var failed = await SyncAllAsync();
        Assert.Equal(MyobPayslipSyncStatuses.Failed, failed.Single(item => item.ConnectionGuid == Inv).Status);

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        var inv = list.Companies.Single(status => status.ConnectionGuid == Inv);
        Assert.True(inv.Ok); // 仍是上次成功的数据
        Assert.Equal(4, inv.Count); // 未按员工过滤前的张数（含忽略名单里的卡，读取时才排除）
        Assert.Contains("503", inv.SyncError, StringComparison.Ordinal);
        Assert.NotNull(inv.LastSyncedAt);
        Assert.Equal(4, list.TotalCount);

        _api.Errors.Remove(Inv);
        await SyncAllAsync();
        var recovered = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.Null(recovered.Companies.Single(status => status.ConnectionGuid == Inv).SyncError);
    }

    [Fact]
    public async Task 列表_只列状态Active的连接_可按公司过滤()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var all = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.DoesNotContain(all.Companies, status => status.ConnectionGuid == "conn-off");

        var onlyAus = (await Service().ListAsync(Q(connection: Aus), CancellationToken.None)).Data!;
        Assert.Single(onlyAus.Companies);
        Assert.Equal(1, onlyAus.TotalCount);
    }

    // ───────────────────────── 本地快照与区间 ─────────────────────────

    [Fact]
    public async Task 列表_只读本地快照_读取一次都不请求MYOB_同步之后才看到MYOB里的新变化()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var service = Service();
        Assert.Equal(4, (await service.ListAsync(Q(), CancellationToken.None)).Data!.TotalCount);
        await service.ListAsync(Q(storeCode: "1002", keyword: "jane"), CancellationToken.None);
        await service.ListAsync(Q(from: "2026-09-01"), CancellationToken.None);
        AssertNoMyobRequestsSinceSync();

        // MYOB 里新增了一张：同步之前本地看不到，同步之后才出现。
        _api.Slips[Inv] = [.. _api.Slips[Inv], Slip(CardTom, "Tom Sample", "2026-10-09")];
        Assert.Equal(4, (await service.ListAsync(Q(), CancellationToken.None)).Data!.TotalCount);
        AssertNoMyobRequestsSinceSync();
        await SyncAllAsync();
        Assert.Equal(5, (await service.ListAsync(Q(), CancellationToken.None)).Data!.TotalCount);
    }

    [Fact]
    public async Task 列表_默认最近90天_区间含首尾_边界日期按支付日期取舍()
    {
        _api.Slips[Inv] =
        [
            Slip(CardTom, "Tom Sample", "2026-07-30"), // 区间前一天：不含
            Slip(CardTom, "Tom Sample", "2026-07-31"), // 起点：含
            Slip(CardTom, "Tom Sample", "2026-10-29"), // 终点（今天）：含
            Slip(CardTom, "Tom Sample", "2026-10-30"), // 终点后一天：不含（已同步进本地，只是这次区间不取）
        ];
        await SyncAllAsync();
        AsAdmin();

        var list = (await Service().ListAsync(new MyobPayslipQuery { ConnectionGuid = Inv }, CancellationToken.None)).Data!;
        Assert.Equal("2026-07-31", list.From);
        Assert.Equal("2026-10-29", list.To);
        Assert.Equal(["2026-10-29", "2026-07-31"], list.Rows.Select(row => row.PaymentDate).ToArray());
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 列表_按上班日期_工资周期与区间有重叠就显示_不看发薪日()
    {
        // Slip 的周期结束日 = 发薪日 − 4 天。
        _api.Slips[Inv] =
        [
            Slip(CardTom, "Tom Sample", "2026-10-08", periodStart: "2026-09-28"), // 周期 09-28 ~ 10-04：区间前一天结束，不含
            Slip(CardTom, "Tom Sample", "2026-10-09", periodStart: "2026-09-29"), // 周期 09-29 ~ 10-05：只有最后一天落在区间起点，含
            Slip(CardTom, "Tom Sample", "2026-10-22", periodStart: "2026-10-12"), // 周期 10-12 ~ 10-18：发薪日在区间之后，含
            Slip(CardTom, "Tom Sample", "2026-10-23", periodStart: "2026-10-18"), // 周期 10-18 ~ 10-19：第一天就是区间终点，含
            Slip(CardTom, "Tom Sample", "2026-10-29", periodStart: "2026-10-19"), // 周期 10-19 ~ 10-25：区间后一天才开始，不含
        ];
        await SyncAllAsync();
        AsAdmin();

        var query = Q(connection: Inv, from: "2026-10-05", to: "2026-10-18");
        query.DateBasis = "period";
        var byPeriod = (await Service().ListAsync(query, CancellationToken.None)).Data!;
        Assert.Equal(["2026-10-18", "2026-10-12", "2026-09-29"], byPeriod.Rows.Select(row => row.PeriodStart).ToArray());
        Assert.Equal(3, byPeriod.Companies.Single().Count);
        Assert.Equal(byPeriod.Rows.Sum(row => row.GrossPay ?? 0m), byPeriod.GrossTotal);

        // 同一区间：不传（旧版 App）与 payment 都按发薪日期，结果相同。
        foreach (var basis in new[] { null, "", "payment", "PAYMENT" })
        {
            query.DateBasis = basis;
            var byPayment = (await Service().ListAsync(query, CancellationToken.None)).Data!;
            Assert.Equal(["2026-10-09", "2026-10-08"], byPayment.Rows.Select(row => row.PaymentDate).ToArray());
        }

        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 列表_按上班日期_周期缺日期时_按起始日或发薪日兜底_不会消失()
    {
        _api.Slips[Inv] =
        [
            Slip(CardTom, "Tom Sample", "2026-10-15") with { PeriodStart = null, PeriodEnd = null },           // 没有周期：按发薪日，含
            Slip(CardTom, "Tom Sample", "2026-10-22") with { PeriodStart = null, PeriodEnd = null },           // 没有周期：发薪日在区间外，不含
            Slip(CardJane, "Jane Sample", "2026-10-22", periodStart: "2026-10-12") with { PeriodEnd = null },  // 只有起始日：在区间内，含
            Slip(CardJane, "Jane Sample", "2026-10-08", periodStart: "2026-09-28") with { PeriodEnd = null },  // 只有起始日：在区间前，不含
        ];
        await SyncAllAsync();
        AsAdmin();

        var query = Q(connection: Inv, from: "2026-10-05", to: "2026-10-18");
        query.DateBasis = "period";
        var list = (await Service().ListAsync(query, CancellationToken.None)).Data!;
        Assert.Equal(["2026-10-22", "2026-10-15"], list.Rows.Select(row => row.PaymentDate).ToArray());
    }

    [Fact]
    public async Task 列表_日期口径不认识_返回InvalidRange()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var query = Q();
        query.DateBasis = "worked";
        var response = await Service().ListAsync(query, CancellationToken.None);
        Assert.False(response.Success);
        Assert.Equal(MyobPayslipErrorCodes.InvalidRange, response.ErrorCode);
    }

    [Theory]
    [InlineData("2026-10-30", "2026-10-01")]   // 开始晚于结束
    [InlineData("2024-01-01", "2026-10-29")]   // 超过 24 个月
    [InlineData("10/01/2026", "2026-10-29")]   // 格式不对
    [InlineData("2026-10-01", "not-a-date")]
    public async Task 列表_区间不合法_返回InvalidRange_不请求MYOB(string from, string to)
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().ListAsync(Q(from: from, to: to), CancellationToken.None);
        Assert.False(response.Success);
        Assert.Equal(MyobPayslipErrorCodes.InvalidRange, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public void 区间_恰好24个月通过_多一天不通过()
    {
        var today = new DateTime(2026, 10, 29);
        Assert.True(MyobPayslipService.TryResolveRange("2024-10-29", "2026-10-29", today, out _, out _, out _)); // 731 天
        Assert.False(MyobPayslipService.TryResolveRange("2024-10-28", "2026-10-29", today, out _, out _, out _)); // 732 天
        Assert.True(MyobPayslipService.TryResolveRange(null, null, today, out var from, out var to, out _));
        Assert.Equal(today.AddDays(-90), from);
        Assert.Equal(today, to);
    }

    // ───────────────────────── 权限范围 ─────────────────────────

    [Fact]
    public async Task 权限_没有任何查看权限_仅本人_只看绑定到自己的工资单_他人明细视为不存在()
    {
        await GivenSyncedSlipsAsync();
        AsEmployee("u-jane");

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.True(list.SelfOnly);
        Assert.False(list.SelfUnbound);
        Assert.False(list.CanViewAllStores);
        Assert.Equal(0, list.UnassignedCount);
        // Jane 在两家公司各有一张卡，两张都看得到；Tom / 未绑定 / 忽略名单的都看不到。
        Assert.Equal([CardJane, CardJaneAus], list.Rows.Select(row => row.EmployeeUid).OrderBy(uid => uid).ToArray());
        Assert.All(list.Rows, row => Assert.Equal("u-jane", row.UserGuid));
        // 只读取本人绑定过的公司文件（这里两家都有）。
        Assert.Equal([Aus, Inv], list.Companies.Select(status => status.ConnectionGuid).OrderBy(guid => guid).ToArray());
        Assert.Equal([Aus, Inv], (await Service().GetCompaniesAsync(CancellationToken.None)).Data!.Select(company => company.ConnectionGuid).OrderBy(guid => guid).ToArray());

        // 自己的明细能开；别人的、未绑定的统一 NotFound（不暴露是否存在）。
        var mine = await Service().GetDetailAsync(new MyobPayslipDetailRequest { ConnectionGuid = Inv, EmployeeUid = CardJane, PaymentDate = "2026-10-23" }, CancellationToken.None);
        Assert.True(mine.Success);
        Assert.Equal("u-jane", mine.Data!.UserGuid);
        var tom = await Service().GetDetailAsync(new MyobPayslipDetailRequest { ConnectionGuid = Inv, EmployeeUid = CardTom, PaymentDate = "2026-10-23" }, CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, tom.ErrorCode);
        var stranger = await Service().GetDetailAsync(new MyobPayslipDetailRequest { ConnectionGuid = Inv, EmployeeUid = CardStranger, PaymentDate = "2026-10-23" }, CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, stranger.ErrorCode);

        // 仅本人没有分店范围：按分店筛选、只看未归属都拒绝。
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, (await Service().ListAsync(Q("1002"), CancellationToken.None)).ErrorCode);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, (await Service().ListAsync(Q(unassigned: true), CancellationToken.None)).ErrorCode);
    }

    [Fact]
    public async Task 权限_仅本人且没有绑定过MYOB员工卡_空列表并标记未绑定_不请求MYOB()
    {
        await GivenSyncedSlipsAsync();
        AsEmployee("u-nobody");

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.True(list.SelfOnly);
        Assert.True(list.SelfUnbound);
        Assert.Empty(list.Rows);
        Assert.Empty(list.Companies);
        Assert.Empty((await Service().GetCompaniesAsync(CancellationToken.None)).Data!);
        var detail = await Service().GetDetailAsync(new MyobPayslipDetailRequest { ConnectionGuid = Inv, EmployeeUid = CardJane, PaymentDate = "2026-10-23" }, CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, detail.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 权限_仅本人_已解绑的历史绑定仍能看到历史工资单()
    {
        await GivenSyncedSlipsAsync();
        Bind("u-ex", Inv, CardStranger, unboundAt: Now.AddDays(-1));
        AsEmployee("u-ex");

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.False(list.SelfUnbound);
        Assert.Equal([CardStranger], list.Rows.Select(row => row.EmployeeUid).ToArray());
    }

    [Fact]
    public async Task 权限_店长本人的工资单归到非管辖分店也能看到_公司列表随之包含该公司()
    {
        await GivenSyncedSlipsAsync();
        const string cardMgr = "bbbbbbbb-0000-0000-0000-000000000002";
        _api.Slips[Aus] = [.. _api.Slips[Aus], Slip(cardMgr, "Mia Manager", "2026-10-23")];
        await SyncAllAsync();
        Bind("u-mgr", Aus, cardMgr);
        _source.Pairs.Add(("u-mgr", "1003")); // 店长本人在 Bankstown（Australian 发薪）打卡，不在其管辖的 Newcastle
        AsManager("1005");

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.False(list.SelfOnly);
        Assert.Equal([CardTom, cardMgr], list.Rows.Select(row => row.EmployeeUid).OrderBy(uid => uid).ToArray());
        Assert.Equal([Aus, Inv], list.Companies.Select(status => status.ConnectionGuid).OrderBy(guid => guid).ToArray());
    }

    [Fact]
    public async Task 权限_未登录_拒绝()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = false, Message = "当前账号未登录" };
        var response = await Service().ListAsync(Q(), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 权限_有管辖分店权限但范围服务不给任何分店_退回仅本人()
    {
        await GivenSyncedSlipsAsync();
        _permissions.Granted.Add(Permissions.Myob.Payslip.ViewManagedStore);
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = false, UserGuid = "u-tom", Message = "当前账号没有店员管理权限" };
        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.True(list.SelfOnly);
        Assert.Equal([CardTom], list.Rows.Select(row => row.EmployeeUid).ToArray());
    }

    [Fact]
    public async Task 权限_店长只看到与管辖分店有交集的已绑定员工_看不到未绑定和无法确定_未归属数量恒为0()
    {
        await GivenSyncedSlipsAsync();
        AsManager("1005"); // 只管 Newcastle

        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.False(list.CanViewAllStores);
        Assert.Equal([CardTom], list.Rows.Select(row => row.EmployeeUid).ToArray());
        Assert.Equal(0, list.UnassignedCount);
        Assert.DoesNotContain(list.Rows, row => row.Placement is MyobPayslipPlacements.Unbound or MyobPayslipPlacements.Unknown);
        // 店长不是所有公司都看得到：Newcastle 由 Investment 发薪，Australian 不相关，不读取。
        Assert.Equal([Inv], list.Companies.Select(status => status.ConnectionGuid).ToArray());
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 权限_店长看到员工的整张工资单_包括别的分店标签_这是约定的取舍()
    {
        _api.Slips[Inv] = [Slip(CardTom, "Tom Sample", "2026-10-23")];
        await SyncAllAsync();
        _source.Pairs.AddRange([("u-tom", "1005"), ("u-tom", "1002")]);
        AsManager("1005");

        var row = Assert.Single((await Service().ListAsync(Q(), CancellationToken.None)).Data!.Rows);
        Assert.Equal(["1002", "1005"], row.Stores.Select(s => s.StoreCode).ToArray());
        Assert.Equal(1000m, row.GrossPay);
    }

    [Fact]
    public async Task 权限_店长按管辖范围以外的分店过滤_或只看未归属_拒绝()
    {
        await GivenSyncedSlipsAsync();
        AsManager("1005");

        var otherStore = await Service().ListAsync(Q("1002"), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, otherStore.ErrorCode);
        var unassigned = await Service().ListAsync(Q(unassigned: true), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, unassigned.ErrorCode);
        AssertNoMyobRequestsSinceSync();

        var own = await Service().ListAsync(Q("1005"), CancellationToken.None);
        Assert.True(own.Success);
    }

    [Fact]
    public async Task 权限_全部分店权限优先于管辖分店权限_管理员口径不受店长范围限制()
    {
        await GivenSyncedSlipsAsync();
        _permissions.Granted.Add(Permissions.Myob.Payslip.ViewManagedStore);
        AsAdmin();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, UserGuid = "u-boss", StoreCodes = ["1005"] };
        var list = (await Service().ListAsync(Q(), CancellationToken.None)).Data!;
        Assert.True(list.CanViewAllStores);
        Assert.Equal(4, list.TotalCount);
    }

    [Fact]
    public async Task 公司下拉_管理员看到全部Active公司_店长只看到与管辖分店有关的公司()
    {
        AsAdmin();
        var all = (await Service().GetCompaniesAsync(CancellationToken.None)).Data!;
        Assert.Equal([Aus, Inv], all.Select(c => c.ConnectionGuid).OrderBy(x => x).ToArray());

        _permissions.Granted.Clear();
        AsManager("1003"); // Bankstown → Australian
        var scoped = (await Service().GetCompaniesAsync(CancellationToken.None)).Data!;
        Assert.Equal([Aus], scoped.Select(c => c.ConnectionGuid).ToArray());
    }

    [Fact]
    public async Task 公司下拉_店长管辖分店的员工被覆盖到别的公司_该公司也算相关()
    {
        // 1005 Newcastle 默认 Investment；其员工 u-tom 自 2026-10-01 起改由 Australian 发薪。
        _db.Insertable(new EmployeePayrollEmployer { UserGuid = "u-tom", StoreCode = "1005", ConnectionGuid = Aus, EffectiveFrom = new DateTime(2026, 10, 1) }).ExecuteCommand();
        AsManager("1005");
        var scoped = (await Service().GetCompaniesAsync(CancellationToken.None)).Data!;
        Assert.Equal([Aus, Inv], scoped.Select(c => c.ConnectionGuid).OrderBy(x => x).ToArray());
    }

    // ───────────────────────── 明细 + 查看记录 ─────────────────────────

    private static MyobPayslipDetailRequest D(string connection, string card, string date = "2026-10-23", string? periodStart = null) =>
        new() { ConnectionGuid = connection, EmployeeUid = card, PaymentDate = date, PeriodStart = periodStart };

    [Fact]
    public async Task 明细_成功_分区块展示_写一条查看记录_记录里没有金额和姓名()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-finance" };

        var response = await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None);

        Assert.True(response.Success);
        var detail = response.Data!;
        Assert.Equal("Jane Sample", detail.EmployeeName);
        Assert.Equal("Fortnightly", detail.PayFrequency);
        Assert.Equal(1000m, detail.GrossPay);
        Assert.Equal(800m, detail.NetPay);
        Assert.Equal("Base Hourly", Assert.Single(detail.Wages).Description);
        Assert.Equal(-200m, Assert.Single(detail.Taxes).Amount);
        Assert.Equal(115m, Assert.Single(detail.Superannuation).Amount);
        Assert.Equal("Sample Super", detail.SuperFundName);
        Assert.Empty(detail.Entitlements);
        Assert.Equal(["1002"], detail.Stores.Select(s => s.StoreCode).ToArray());

        // 明细读本地快照：打开一张单不再请求 MYOB。
        AssertNoMyobRequestsSinceSync();

        var log = Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        Assert.Equal("u-finance", log.ActorUserGuid);
        Assert.Equal(Inv, log.ConnectionGuid);
        Assert.Equal("u-jane", log.TargetUserGuid);
        Assert.Equal(CardJane, log.MyobEmployeeUid);
        Assert.Equal(new DateTime(2026, 10, 23), log.PaymentDate);
        Assert.Equal(Now, log.ViewedAt);
        // 查看记录实体只有这些列：没有金额、姓名等工资内容。
        Assert.Equal(
            ["Action", "ActorUserGuid", "ConnectionGuid", "LogGuid", "MyobEmployeeUid", "PaymentDate", "Recipient", "TargetUserGuid", "ViewedAt"],
            typeof(MyobPayslipViewLog).GetProperties().Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task 明细_未知类型和Expense的行放进其它_Entitlement单独成块()
    {
        _api.Slips[Inv] =
        [
            Slip(CardJane, "Jane Sample", "2026-10-23", 1000m, 800m, null,
                new MyobPayrollAdviceLine("Annual Leave Accrual", "Entitlement", 4.35m, null, 4.35m, 51.7m),
                new MyobPayrollAdviceLine("Phone allowance", "Expense", null, null, 20m, 200m),
                new MyobPayrollAdviceLine("Mystery", "SomethingNew", null, null, 1m, 1m),
                new MyobPayrollAdviceLine("Union fee", "Deduction", null, null, -5m, -50m),
                new MyobPayrollAdviceLine("No type", null, null, null, 1m, 1m)),
        ];
        await SyncAllAsync();
        AsAdmin();
        var detail = (await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None)).Data!;
        Assert.Equal("Annual Leave Accrual", Assert.Single(detail.Entitlements).Description);
        Assert.Equal("Union fee", Assert.Single(detail.Deductions).Description);
        Assert.Equal(["Phone allowance", "Mystery", "No type"], detail.Others.Select(l => l.Description).ToArray());
    }

    [Fact]
    public async Task 明细_店长看管辖外员工_找不到_不暴露存在_不写查看记录()
    {
        await GivenSyncedSlipsAsync();
        AsManager("1005");

        var other = await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, other.ErrorCode);
        var stranger = await Service().GetDetailAsync(D(Inv, CardStranger), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, stranger.ErrorCode);
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());

        // 管辖内的员工可以看，并留下记录。
        var own = await Service().GetDetailAsync(D(Inv, CardTom), CancellationToken.None);
        Assert.True(own.Success);
        Assert.Equal("u-mgr", Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync()).ActorUserGuid);
    }

    [Fact]
    public async Task 明细_未绑定员工_只有全部分店权限能看_记录里目标员工为空但留MYOB员工卡UID()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().GetDetailAsync(D(Inv, CardStranger), CancellationToken.None);
        Assert.True(response.Success);
        Assert.Equal(MyobPayslipPlacements.Unbound, response.Data!.Placement);
        Assert.Null(response.Data.UserGuid);
        var log = Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        Assert.Null(log.TargetUserGuid);
        Assert.Equal(CardStranger, log.MyobEmployeeUid);
    }

    [Theory]
    [InlineData("not-a-guid", "2026-10-23")]
    [InlineData("aaaaaaaa-0000-0000-0000-000000000001", "23/10/2026")]
    [InlineData("x' or 1 eq 1 or 'a' eq 'a", "2026-10-23")]
    public async Task 明细_参数不合法_找不到_不请求MYOB(string card, string date)
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().GetDetailAsync(D(Inv, card, date), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 明细_公司未启用或不存在_找不到()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        Assert.Equal(MyobPayslipErrorCodes.NotFound, (await Service().GetDetailAsync(D("conn-off", CardJane), CancellationToken.None)).ErrorCode);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, (await Service().GetDetailAsync(D("nope", CardJane), CancellationToken.None)).ErrorCode);
    }

    [Fact]
    public async Task 明细_同一支付日有多张_用周期起始日区分_并提示张数()
    {
        _api.Slips[Inv] =
        [
            Slip(CardJane, "Jane Sample", "2026-10-23", 1000m, 800m, "2026-10-06"),
            Slip(CardJane, "Jane Sample", "2026-10-23", 300m, 250m, "2026-09-29"),
        ];
        await SyncAllAsync();
        AsAdmin();
        var first = (await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None)).Data!;
        Assert.Equal(2, first.SamePaymentDateCount);
        var second = (await Service().GetDetailAsync(D(Inv, CardJane, periodStart: "2026-09-29"), CancellationToken.None)).Data!;
        Assert.Equal(300m, second.GrossPay);
        var none = await Service().GetDetailAsync(D(Inv, CardJane, periodStart: "2026-01-01"), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, none.ErrorCode);
    }

    [Fact]
    public async Task 明细_本地没有这张单_找不到_不请求MYOB_不写查看记录()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().GetDetailAsync(D(Inv, CardJane, "2026-10-09"), CancellationToken.None);
        Assert.False(response.Success);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, response.ErrorCode);
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 明细_记不下查看记录_拒绝显示_宁可不给看也不无痕地看()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        _db.Ado.ExecuteCommand("DROP TABLE MyobPayslipViewLog");
        var response = await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None);
        Assert.False(response.Success);
        Assert.Equal(MyobPayslipErrorCodes.ViewLogFailed, response.ErrorCode);
        Assert.Null(response.Data);
    }

    // ───────────────────────── 我方考勤工时（按需加载） ─────────────────────────

    [Fact]
    public async Task 工时_按分店汇总计薪工时和带薪假_周期取自工资单_只取这一名员工_不写查看记录()
    {
        _api.Slips[Inv] = [Slip(CardTom, "Tom Sample", "2026-10-23")];
        await SyncAllAsync();
        _source.Pairs.AddRange([("u-tom", "1005"), ("u-tom", "1002")]);
        _source.Hours[("1005", "u-tom")] = (WorkMinutes: 38 * 60 + 30, Sick: 2m, Annual: 4m, Holiday: 1.5m);
        _source.Hours[("1002", "u-tom")] = (WorkMinutes: 24 * 60, Sick: 0m, Annual: 0m, Holiday: 0m);
        AsAdmin();

        var response = await Service().GetHoursAsync(D(Inv, CardTom), CancellationToken.None);

        Assert.True(response.Success);
        var hours = response.Data!;
        Assert.Equal(["1002", "1005"], hours.Stores.Select(s => s.StoreCode).ToArray());
        var newcastle = hours.Stores.Single(s => s.StoreCode == "1005");
        Assert.Equal(38.5m, newcastle.WorkHours);
        Assert.Equal(7.5m, newcastle.LeaveHours); // 病假 2 + 年假 4 + 公假 1.5
        Assert.Equal("1005 Newcastle", newcastle.StoreLabel);
        Assert.Equal(24m, hours.Stores.Single(s => s.StoreCode == "1002").WorkHours);
        Assert.Equal(62.5m, hours.TotalWorkHours);
        Assert.Equal(7.5m, hours.TotalLeaveHours);

        // 周期取自 MYOB 工资单（10-10 ~ 10-19 共 10 天 → 2 周），不是客户端传的；只查这一名员工。
        Assert.All(_source.StoreCalls, call => Assert.Equal(["u-tom"], call.Users));
        Assert.All(_source.StoreCalls, call => Assert.Equal(new DateTime(2026, 10, 10), call.Start));
        Assert.All(_source.StoreCalls, call => Assert.Equal(2, call.Weeks));
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync()); // 与明细同一次查看，不重复记
    }

    [Fact]
    public async Task 工时_单个分店读取失败_只标这一行_其它分店照常_不回显异常内容()
    {
        _api.Slips[Inv] = [Slip(CardTom, "Tom Sample", "2026-10-23")];
        await SyncAllAsync();
        _source.Pairs.AddRange([("u-tom", "1005"), ("u-tom", "1002")]);
        _source.Hours[("1005", "u-tom")] = (600, 0m, 0m, 0m);
        _source.FailStores.Add("1002");
        AsAdmin();

        var response = await Service().GetHoursAsync(D(Inv, CardTom), CancellationToken.None);

        Assert.True(response.Success);
        Assert.True(response.Data!.Stores.Single(s => s.StoreCode == "1002").Failed);
        Assert.False(response.Data.Stores.Single(s => s.StoreCode == "1005").Failed);
        Assert.Equal(10m, response.Data.TotalWorkHours);
        var json = JsonSerializer.Serialize(response);
        Assert.DoesNotContain("secret", json, StringComparison.Ordinal);
        Assert.DoesNotContain("1812", json, StringComparison.Ordinal);
    }

    [Fact]
    public async Task 工时_未绑定或无法确定分店_返回空列表_不是错误_不调用考勤()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var unbound = await Service().GetHoursAsync(D(Inv, CardStranger), CancellationToken.None);
        Assert.True(unbound.Success);
        Assert.Empty(unbound.Data!.Stores);
        Assert.Empty(_source.StoreCalls);
    }

    [Fact]
    public async Task 工时_权限与明细一致_无权限只能看本人则他人404_店长看管辖外员工404_管辖内可看()
    {
        await GivenSyncedSlipsAsync();
        _source.Hours[("1005", "u-tom")] = (480, 0m, 0m, 0m);

        AsEmployee("u-jane"); // 没有任何查看权限：别人的工资单一律视为不存在
        var denied = await Service().GetHoursAsync(D(Inv, CardTom), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, denied.ErrorCode);

        AsManager("1002"); // 只管 Wallsend：Tom 在 Newcastle，不在管辖内
        var outOfScope = await Service().GetHoursAsync(D(Inv, CardTom), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, outOfScope.ErrorCode);
        Assert.Empty(_source.StoreCalls); // 越权时一次考勤都不查

        _permissions.Granted.Clear();
        AsManager("1005");
        var own = await Service().GetHoursAsync(D(Inv, CardTom), CancellationToken.None);
        Assert.True(own.Success);
        Assert.Equal(8m, own.Data!.TotalWorkHours);
    }

    [Theory]
    [InlineData("not-a-guid", "2026-10-23")]
    [InlineData("aaaaaaaa-0000-0000-0000-000000000002", "bad-date")]
    public async Task 工时_参数不合法_找不到_不请求MYOB(string card, string date)
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().GetHoursAsync(D(Inv, card, date), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 工时_本地没有这张单_找不到_不请求MYOB()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var response = await Service().GetHoursAsync(D(Inv, CardTom, "2026-10-09"), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
    }

    [Fact]
    public async Task 展示对象_序列化后不含年薪时薪生日支票号银行等字段()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        var list = JsonSerializer.Serialize((await Service().ListAsync(Q(), CancellationToken.None)).Data);
        var detail = JsonSerializer.Serialize((await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None)).Data);
        foreach (var json in new[] { list, detail })
        {
            foreach (var banned in new[] { "annualSalary", "dateOfBirth", "chequeNumber", "bsb", "accountNumber", "tfn" })
            {
                Assert.DoesNotContain(banned, json, StringComparison.OrdinalIgnoreCase);
            }
        }

        // 时薪与支票号（Reference Number）只在明细里出现，列表行里没有。
        Assert.DoesNotContain("hourlyRate", list, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("referenceNumber", list, StringComparison.OrdinalIgnoreCase);
    }

    // ───────────────────────── 控制器 ─────────────────────────

    [Fact]
    public void 控制器_只要求已登录_权限在服务里按范围判断_三个动作都是只读GET且都不缓存()
    {
        var type = typeof(MyobPayslipController);
        var authorize = type.GetCustomAttribute<AuthorizeAttribute>()!;
        Assert.Null(authorize.Policy); // 不能写死单个权限码：两个权限码范围不同、任一满足即可
        Assert.Equal("api/react/v1/myob/payslips", type.GetCustomAttribute<RouteAttribute>()!.Template);

        var actions = type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly).ToList();
        // 8 个动作：6 个只读 GET + 2 个 POST：邮件发送（有外部副作用，需要 Myob.Payslip.Email）与手动同步（只读 MYOB、写我方本地快照，服务里再判权限与冷却）。
        Assert.Equal(8, actions.Count);
        var gets = actions.Where(method => method.GetCustomAttribute<HttpGetAttribute>() is not null).ToList();
        var posts = actions.Where(method => method.GetCustomAttribute<HttpPostAttribute>() is not null).ToList();
        Assert.Equal(6, gets.Count);
        Assert.Equal(
            ["email", "sync"],
            posts.Select(method => method.GetCustomAttribute<HttpPostAttribute>()!.Template ?? string.Empty).OrderBy(t => t, StringComparer.Ordinal).ToArray());
        Assert.DoesNotContain(actions, method => method.GetCustomAttributes().Any(a =>
            a is HttpPutAttribute or HttpDeleteAttribute or HttpPatchAttribute));
        Assert.Equal(
            ["", "companies", "detail", "email-target", "hours", "pdf"],
            gets.Select(method => method.GetCustomAttribute<HttpGetAttribute>()!.Template ?? string.Empty).OrderBy(t => t, StringComparer.Ordinal).ToArray());
    }

    [Fact]
    public async Task 控制器_错误码映射_无权限403_找不到404_其余400_成功200_响应不缓存()
    {
        async Task<(int Status, string? CacheControl)> Call(ApiResponse<MyobPayslipListDto> result)
        {
            var controller = new MyobPayslipController(new StubPayslipService(result))
            {
                ControllerContext = new ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() },
            };
            var action = await controller.List(new MyobPayslipQuery(), CancellationToken.None);
            var status = action switch
            {
                OkObjectResult => 200,
                NotFoundObjectResult => 404,
                BadRequestObjectResult => 400,
                ObjectResult obj => obj.StatusCode ?? 0,
                _ => 0,
            };
            return (status, controller.Response.Headers.CacheControl.ToString());
        }

        Assert.Equal((200, "no-store"), await Call(ApiResponse<MyobPayslipListDto>.OK(new MyobPayslipListDto())));
        Assert.Equal((403, "no-store"), await Call(ApiResponse<MyobPayslipListDto>.Error("x", MyobPayslipErrorCodes.Forbidden)));
        Assert.Equal((404, "no-store"), await Call(ApiResponse<MyobPayslipListDto>.Error("x", MyobPayslipErrorCodes.NotFound)));
        Assert.Equal((400, "no-store"), await Call(ApiResponse<MyobPayslipListDto>.Error("x", MyobPayslipErrorCodes.InvalidRange)));
    }

    // ───────────────────────── 下载 PDF / 邮件发送（2026-10-29） ─────────────────────────

    private void GivenUsers()
    {
        foreach (var (guid, email) in new[] { ("u-jane", "jane@example.com"), ("u-admin", "boss@example.com"), ("u-finance", "fin@example.com") })
        {
            _db.Insertable(new User { UserGUID = guid, Username = guid, Email = email, PasswordHash = "x" }).ExecuteCommand();
        }
    }

    private void GrantExport(bool download = true, bool email = true)
    {
        if (download)
        {
            _permissions.Granted.Add(Permissions.Myob.Payslip.Download);
        }

        if (email)
        {
            _permissions.Granted.Add(Permissions.Myob.Payslip.Email);
        }
    }

    private static MyobPayslipEmailRequest E(string to, bool copy = false, bool confirmed = false, string? note = null) =>
        new() { ConnectionGuid = Inv, EmployeeUid = CardJane, PaymentDate = "2026-10-23", To = to, CopyToMe = copy, RecipientChangeConfirmed = confirmed, Note = note };

    [Fact]
    public async Task 明细_还原MYOB页头_时薪支票号扁平明细带Type_假期累计小时放Hours列_并带导出权限标志()
    {
        _api.Slips[Inv] =
        [
            Slip(CardJane, "Jane Sample", "2026-10-23", 1000m, 800m, null,
                new MyobPayrollAdviceLine("Base Hourly", "Wage", 40m, 25m, 1000m, 10000m),
                new MyobPayrollAdviceLine("PAYG Withholding", "Tax", null, null, -200m, -2000m),
                new MyobPayrollAdviceLine("Annual Leave Accrual", "Entitlement", null, null, 4.35m, 51.7m)),
        ];
        await SyncAllAsync();
        _source.Pairs.Add(("u-jane", "1002"));
        AsAdmin();

        var without = (await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None)).Data!;
        Assert.False(without.CanDownloadPdf);
        Assert.False(without.CanSendEmail);

        GrantExport(download: true, email: false);
        var detail = (await Service().GetDetailAsync(D(Inv, CardJane), CancellationToken.None)).Data!;
        Assert.True(detail.CanDownloadPdf);
        Assert.False(detail.CanSendEmail);
        Assert.Equal(24m, detail.HourlyRate);
        Assert.Equal("1263", detail.ReferenceNumber);
        Assert.Equal(["Base Hourly", "PAYG Withholding", "Annual Leave Accrual"], detail.Lines.Select(l => l.Description).ToArray());
        Assert.Equal(["Wages", "Tax", "Entitlement"], detail.Lines.Select(l => l.TypeLabel).ToArray());
        var leave = detail.Lines[2];
        Assert.Equal(4.35m, leave.Hours);
        Assert.Null(leave.Amount);
        // 分区数组保持原样（Entitlement 的 Amount 仍是小时数），兼容旧前端。
        Assert.Equal(4.35m, Assert.Single(detail.Entitlements).Amount);
    }

    [Fact]
    public async Task 下载PDF_没有Download权限_403_且不去请求MYOB_不写记录()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        GrantExport(download: false);

        var response = await Service().DownloadPdfAsync(D(Inv, CardJane), CancellationToken.None);

        Assert.Equal(MyobPayslipErrorCodes.Forbidden, response.ErrorCode);
        AssertNoMyobRequestsSinceSync();
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
    }

    [Fact]
    public async Task 下载PDF_成功_是PDF_文件名按姓名与支付日_写Download记录_内容含MYOB页头字段()
    {
        await GivenSyncedSlipsAsync();
        AsAdmin();
        GrantExport();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-finance" };

        var response = await Service().DownloadPdfAsync(D(Inv, CardJane), CancellationToken.None);

        Assert.True(response.Success);
        var file = response.Data!;
        Assert.Equal("Payslip_JANE-SAMPLE_2026-10-23.pdf", file.Filename);
        Assert.Equal("%PDF", System.Text.Encoding.ASCII.GetString(file.Content, 0, 4));

        using var pdf = UglyToad.PdfPig.PdfDocument.Open(file.Content);
        var text = string.Join(" ", pdf.GetPages().SelectMany(page => page.GetWords()).Select(word => word.Text));
        foreach (var expected in new[]
        {
            "HOT", "BARGAIN", "Pay", "Slip", "For:", "Jane", "Reference", "Number:", "1263", "Payment", "Date:", "23/10/2026",
            "Hourly", "Rate:", "$24.0000", "GROSS", "PAY:", "$1,000.00", "NET", "$800.00", "Memo/payslip", "DESCRIPTION",
            "Wages", "Tax", "-$200.00", "Page", "of",
        })
        {
            Assert.Contains(expected, text);
        }

        var log = Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        Assert.Equal(MyobPayslipLogActions.Download, log.Action);
        Assert.Equal("u-finance", log.ActorUserGuid);
        Assert.Null(log.Recipient);
    }

    [Fact]
    public async Task 下载PDF_店长只能下载管辖范围内的_越权找不到_且记录里没有金额()
    {
        await GivenSyncedSlipsAsync();
        AsManager("1005");
        GrantExport();

        var other = await Service().DownloadPdfAsync(D(Inv, CardJane), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.NotFound, other.ErrorCode);
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());

        var mine = await Service().DownloadPdfAsync(D(Inv, CardTom), CancellationToken.None);
        Assert.True(mine.Success);
    }

    [Fact]
    public async Task PDF_行数多时续页_每页都有页码()
    {
        var lines = Enumerable.Range(1, 100)
            .Select(i => new MyobPayrollAdviceLine($"Category {i}", "Wage", 1m, 10m, 10m, 100m))
            .ToArray();
        _api.Slips[Inv] = [Slip(CardJane, "Jane Sample", "2026-10-23", 1000m, 800m, null, lines)];
        await SyncAllAsync();
        AsAdmin();
        GrantExport();

        var file = (await Service().DownloadPdfAsync(D(Inv, CardJane), CancellationToken.None)).Data!;

        using var pdf = UglyToad.PdfPig.PdfDocument.Open(file.Content);
        Assert.Equal(3, pdf.NumberOfPages);
        var lastPage = string.Join(" ", pdf.GetPage(3).GetWords().Select(word => word.Text));
        Assert.Contains("Category 100", lastPage);
        Assert.Contains("Page 3 of 3", lastPage);
    }

    [Fact]
    public async Task 邮件目标_档案邮箱与当前登录人邮箱_需要Email权限()
    {
        await GivenSyncedSlipsAsync();
        GivenUsers();
        AsAdmin();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-finance" };

        var denied = await Service().GetEmailTargetAsync(D(Inv, CardJane), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, denied.ErrorCode);

        GrantExport();
        var target = (await Service().GetEmailTargetAsync(D(Inv, CardJane), CancellationToken.None)).Data!;
        Assert.Equal("jane@example.com", target.Email);
        Assert.Equal("j***@example.com", target.MaskedEmail);
        Assert.Equal("profile", target.Source);
        Assert.Equal("fin@example.com", target.MyEmail);
        Assert.Equal("Payslip_JANE-SAMPLE_2026-10-23.pdf", target.Filename);
        Assert.StartsWith("Your payslip", target.Subject);

        // 档案里没有邮箱（Tom 没有用户邮箱行）：source = none。
        var none = (await Service().GetEmailTargetAsync(D(Inv, CardTom), CancellationToken.None)).Data!;
        Assert.Null(none.Email);
        Assert.Equal("none", none.Source);
        // 邮件目标只是弹窗预填，不写查看记录。
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
    }

    [Fact]
    public async Task 发邮件_收件人与档案一致_直接发_带PDF附件_正文不含金额_写Email记录含收件邮箱()
    {
        await GivenSyncedSlipsAsync();
        GivenUsers();
        AsAdmin();
        GrantExport();
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-finance" };

        var response = await Service().SendEmailAsync(E("jane@example.com", copy: true, note: "Thanks Jane"), CancellationToken.None);

        Assert.True(response.Success);
        Assert.Equal("j***@example.com", response.Data!.SentTo);
        Assert.True(response.Data.CopiedToMe);
        var mail = Assert.Single(_email.Sent);
        Assert.Equal("jane@example.com", mail.ToEmail);
        Assert.Equal("fin@example.com", mail.CcEmail);
        Assert.Equal("Thanks Jane", mail.Note);
        Assert.Equal("Payslip_JANE-SAMPLE_2026-10-23.pdf", mail.Filename);
        Assert.Equal("%PDF", System.Text.Encoding.ASCII.GetString(mail.PdfBytes, 0, 4));
        Assert.Equal("Hot Bargain Pty Ltd", mail.CompanyName);

        var log = Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        Assert.Equal(MyobPayslipLogActions.Email, log.Action);
        Assert.Equal("jane@example.com", log.Recipient);
        Assert.Equal("u-finance", log.ActorUserGuid);
    }

    [Fact]
    public async Task 发邮件_收件人与档案不同_未确认拒绝_确认后发送_档案没有邮箱时手填无需确认()
    {
        await GivenSyncedSlipsAsync();
        GivenUsers();
        AsAdmin();
        GrantExport();

        var unconfirmed = await Service().SendEmailAsync(E("other@example.org"), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.RecipientUnconfirmed, unconfirmed.ErrorCode);
        Assert.Empty(_email.Sent);
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());

        var confirmed = await Service().SendEmailAsync(E("other@example.org", confirmed: true), CancellationToken.None);
        Assert.True(confirmed.Success);
        Assert.Equal("other@example.org", Assert.Single(_email.Sent).ToEmail);

        // Tom 的档案没有邮箱：手填地址不需要确认。
        _email.Sent.Clear();
        var manual = await Service().SendEmailAsync(
            new MyobPayslipEmailRequest { ConnectionGuid = Inv, EmployeeUid = CardTom, PaymentDate = "2026-10-23", To = "tom.private@example.net" },
            CancellationToken.None);
        Assert.True(manual.Success);
        Assert.Equal("tom.private@example.net", Assert.Single(_email.Sent).ToEmail);
    }

    [Fact]
    public async Task 发邮件_没有Email权限_邮箱格式不对_附言过长_抄送但自己没邮箱_都不会发送()
    {
        await GivenSyncedSlipsAsync();
        GivenUsers();
        AsAdmin();

        var denied = await Service().SendEmailAsync(E("jane@example.com"), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.Forbidden, denied.ErrorCode);
        AssertNoMyobRequestsSinceSync();

        GrantExport();
        foreach (var bad in new[] { "", "not-an-email", "a@b.com, c@d.com", "a@b.com;c@d.com", "Jane <jane@example.com>" })
        {
            var invalid = await Service().SendEmailAsync(E(bad, confirmed: true), CancellationToken.None);
            Assert.Equal(MyobPayslipErrorCodes.EmailInvalid, invalid.ErrorCode);
        }

        var longNote = await Service().SendEmailAsync(E("jane@example.com", note: new string('x', 501)), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.EmailInvalid, longNote.ErrorCode);

        // 默认管理员 u-admin 有邮箱；换成没有邮箱的账号再要求抄送。
        _scope.Scope = new CurrentUserManageableStoreScope { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-noemail" };
        var noCc = await Service().SendEmailAsync(E("jane@example.com", copy: true), CancellationToken.None);
        Assert.Equal(MyobPayslipErrorCodes.EmailInvalid, noCc.ErrorCode);

        Assert.Empty(_email.Sent);
        Assert.Empty(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
    }

    [Fact]
    public async Task 发邮件_发送失败_返回发送器的错误码_并把这条记录标成EmailFailed()
    {
        await GivenSyncedSlipsAsync();
        GivenUsers();
        AsAdmin();
        GrantExport();
        _email.Result = ApiResponse<bool>.Error("smtp down", MyobPayslipErrorCodes.EmailSendFailed);

        var response = await Service().SendEmailAsync(E("jane@example.com"), CancellationToken.None);

        Assert.False(response.Success);
        Assert.Equal(MyobPayslipErrorCodes.EmailSendFailed, response.ErrorCode);
        var log = Assert.Single(await _db.Queryable<MyobPayslipViewLog>().ToListAsync());
        Assert.Equal(MyobPayslipLogActions.EmailFailed, log.Action);
        Assert.Equal("jane@example.com", log.Recipient);
    }

    [Fact]
    public void 展示小工具_文件名_邮箱脱敏_日期金额格式_单邮箱校验()
    {
        Assert.Equal("Payslip_ALEX-MORGAN_2026-10-29.pdf", MyobPayslipPresentation.Filename("  Alex  Morgan ", new DateTime(2026, 10, 29)));
        Assert.Equal("Payslip_EMPLOYEE_2026-10-29.pdf", MyobPayslipPresentation.Filename("张三", new DateTime(2026, 10, 29)));
        Assert.Equal("Payslip_OBRIEN-J_2026-01-02.pdf", MyobPayslipPresentation.Filename("O'Brien, J", new DateTime(2026, 1, 2)));
        Assert.Equal("a***@example.com", MyobPayslipPresentation.MaskEmail("alex@example.com"));
        Assert.Equal(string.Empty, MyobPayslipPresentation.MaskEmail("nope"));
        Assert.Equal("5/10/2026", MyobPayslipPresentation.Date(new DateTime(2026, 10, 5)));
        Assert.Equal("$1,234.50", MyobPayslipPresentation.Money(1234.5m));
        Assert.Equal("-$138.00", MyobPayslipPresentation.Money(-138m));
        Assert.Equal("$24.0000", MyobPayslipPresentation.Money(24m, 4));
        Assert.Equal(string.Empty, MyobPayslipPresentation.Money(null));
        Assert.Equal("Wages", MyobPayslipPresentation.TypeLabel("Wage"));
        Assert.Equal("Tax", MyobPayslipPresentation.TypeLabel(" Tax "));
        Assert.Null(MyobPayslipPresentation.TypeLabel(null));
        Assert.True(MyobPayslipService.TryParseSingleEmail(" jane@example.com ", out var email));
        Assert.Equal("jane@example.com", email);
        Assert.False(MyobPayslipService.TryParseSingleEmail("a@b.com,c@d.com", out _));
        Assert.Equal("Alex", MyobPayslipEmailSender.FirstName("ALEX MORGAN"));
        Assert.Equal(string.Empty, MyobPayslipEmailSender.FirstName(null));
    }

    [Fact]
    public async Task 控制器_pdf成功返回文件流_失败返回JSON错误码_都不缓存()
    {
        var ok = new StubPayslipService(ApiResponse<MyobPayslipListDto>.OK(new MyobPayslipListDto()))
        {
            pdf = ApiResponse<MyobPayslipPdfFile>.OK(new MyobPayslipPdfFile([1, 2, 3], "Payslip_X_2026-10-23.pdf")),
        };
        var controller = new MyobPayslipController(ok)
        {
            ControllerContext = new ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() },
        };
        var file = Assert.IsType<FileContentResult>(await controller.DownloadPdf(new MyobPayslipDetailRequest(), CancellationToken.None));
        Assert.Equal("application/pdf", file.ContentType);
        Assert.Equal("Payslip_X_2026-10-23.pdf", file.FileDownloadName);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());

        var denied = new StubPayslipService(ApiResponse<MyobPayslipListDto>.OK(new MyobPayslipListDto()))
        {
            pdf = ApiResponse<MyobPayslipPdfFile>.Error("x", MyobPayslipErrorCodes.Forbidden),
        };
        var deniedController = new MyobPayslipController(denied)
        {
            ControllerContext = new ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() },
        };
        var result = Assert.IsAssignableFrom<ObjectResult>(await deniedController.DownloadPdf(new MyobPayslipDetailRequest(), CancellationToken.None));
        Assert.Equal(403, result.StatusCode);
    }

    [Fact]
    public void 两个导出权限码_已登记_Web和移动端都生效_种子有说明()
    {
        foreach (var code in new[] { Permissions.Myob.Payslip.Download, Permissions.Myob.Payslip.Email })
        {
            Assert.Equal(PermissionSurface.Web | PermissionSurface.Mobile, PermissionSurfaceCatalog.Resolve(code));
        }
    }

    // ───────────────────────── 假对象 ─────────────────────────

    private sealed class StubPayslipService(ApiResponse<MyobPayslipListDto> list) : IMyobPayslipService
    {
        public Task<ApiResponse<List<MyobPayslipCompanyDto>>> GetCompaniesAsync(CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ApiResponse<MyobPayslipListDto>> ListAsync(MyobPayslipQuery query, CancellationToken cancellationToken) => Task.FromResult(list);
        public Task<ApiResponse<MyobPayslipSyncResultDto>> SyncAsync(MyobPayslipSyncRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ApiResponse<MyobPayslipDetailDto>> GetDetailAsync(MyobPayslipDetailRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ApiResponse<MyobPayslipHoursDto>> GetHoursAsync(MyobPayslipDetailRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ApiResponse<MyobPayslipPdfFile>> DownloadPdfAsync(MyobPayslipDetailRequest request, CancellationToken cancellationToken) => Task.FromResult(pdf);
        public Task<ApiResponse<MyobPayslipEmailTargetDto>> GetEmailTargetAsync(MyobPayslipDetailRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<ApiResponse<MyobPayslipEmailResultDto>> SendEmailAsync(MyobPayslipEmailRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public ApiResponse<MyobPayslipPdfFile> pdf { get; set; } = ApiResponse<MyobPayslipPdfFile>.Error("x", MyobPayslipErrorCodes.NotFound);
    }

    private sealed class FakeApi : IMyobApiClient
    {
        public Dictionary<string, IReadOnlyList<MyobPayrollAdviceRecord>> Slips { get; } = new();
        public Dictionary<string, MyobApiException> Errors { get; } = new();
        public List<MyobPayrollAdviceQuery> Queries { get; } = [];
        public HashSet<string> Queried { get; } = [];
        public int Calls => Queries.Count;

        public Task<IReadOnlyList<MyobPayrollAdviceRecord>> GetPayrollAdvicesAsync(
            string businessId, string accessToken, MyobPayrollAdviceQuery query, CancellationToken cancellationToken)
        {
            Queries.Add(query);
            var connection = businessId["biz-".Length..];
            Queried.Add(connection);
            if (Errors.TryGetValue(connection, out var error))
            {
                return Task.FromException<IReadOnlyList<MyobPayrollAdviceRecord>>(error);
            }

            // 像真实 MYOB 一样在服务端按区间与员工筛选。
            IEnumerable<MyobPayrollAdviceRecord> rows = Slips.GetValueOrDefault(connection) ?? [];
            rows = rows.Where(row => row.PaymentDate >= query.PaymentFrom && row.PaymentDate < query.PaymentToExclusive);
            if (!string.IsNullOrWhiteSpace(query.EmployeeUid))
            {
                rows = rows.Where(row => row.EmployeeUid.Equals(query.EmployeeUid, StringComparison.OrdinalIgnoreCase));
            }

            return Task.FromResult<IReadOnlyList<MyobPayrollAdviceRecord>>(rows.OrderByDescending(row => row.PaymentDate).ToList());
        }

        public Task<MyobTokenResponse> ExchangeCodeAsync(string code, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobTokenResponse> RefreshAsync(string refreshToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobCompanyInfo> GetCompanyAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobEmployeeRecord>> GetEmployeesAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobEmployeePayrollRecord>> GetEmployeePayrollDetailsAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobEmployeePaymentRecord>> GetEmployeePaymentDetailsAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<IReadOnlyList<MyobWageCategoryRecord>> GetWageCategoriesAsync(string businessId, string accessToken, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<MyobTimesheetStatus> GetTimesheetStatusAsync(string businessId, string accessToken, string employeeUid, DateTime startDate, DateTime endDate, CancellationToken cancellationToken) => throw new NotSupportedException();
    }

    private sealed class FakeEmailSender : IMyobPayslipEmailSender
    {
        public List<MyobPayslipEmail> Sent { get; } = [];
        public ApiResponse<bool> Result { get; set; } = ApiResponse<bool>.OK(true);

        public Task<ApiResponse<bool>> SendAsync(MyobPayslipEmail email, CancellationToken cancellationToken = default)
        {
            Sent.Add(email);
            return Task.FromResult(Result);
        }
    }

    private sealed class FakeTokens : IMyobTokenProvider
    {
        public Task<string> GetAccessTokenAsync(string connectionGuid, CancellationToken cancellationToken) => Task.FromResult("access-token");
        public void Invalidate(string connectionGuid) { }
    }

    private sealed class FakePermissions : IMyobPayslipPermissionChecker
    {
        public HashSet<string> Granted { get; } = new(StringComparer.Ordinal);
        public Task<bool> HasAsync(string userGuid, string permission) => Task.FromResult(Granted.Contains(permission));
    }

    private sealed class FakeSource : IAttendancePayrollPushSource
    {
        public List<(string UserGuid, string StoreCode)> Pairs { get; } = [];

        public Task<PayrollPushSettings> GetSettingsAsync() => Task.FromResult(new PayrollPushSettings(1, null));

        public Task<IReadOnlyList<(string UserGuid, string StoreCode)>> FindDataPairsAsync(
            IReadOnlyCollection<string> userGuids, DateTime periodStart, int weeks) =>
            Task.FromResult<IReadOnlyList<(string, string)>>(
                Pairs.Where(pair => userGuids.Contains(pair.UserGuid, StringComparer.OrdinalIgnoreCase)).ToList());

        // 每个 (店, 员工) 的工时分钟与带薪假小时；Fail 里的店模拟读取失败。
        public Dictionary<(string Store, string User), (int WorkMinutes, decimal Sick, decimal Annual, decimal Holiday)> Hours { get; } = new();
        public HashSet<string> FailStores { get; } = new(StringComparer.OrdinalIgnoreCase);
        public List<(string Store, DateTime Start, int Weeks, string[] Users)> StoreCalls { get; } = [];

        public Task<PayrollPushStoreData> GetStoreDataAsync(string storeCode, DateTime periodStart, int weeks, IReadOnlyCollection<string> onlyUsers)
        {
            StoreCalls.Add((storeCode, periodStart, weeks, onlyUsers.ToArray()));
            if (FailStores.Contains(storeCode))
            {
                throw new InvalidOperationException("secret failure detail 1812.40");
            }

            var employees = onlyUsers
                .Where(user => Hours.ContainsKey((storeCode, user)))
                .Select(user =>
                {
                    var h = Hours[(storeCode, user)];
                    return new PayrollPushEmployee(
                        user, user, null, null, [],
                        [new PayrollWorkItem(periodStart, PayrollBucket.Weekday, h.WorkMinutes)],
                        [new PayrollLeaveItem(periodStart, h.Sick)],
                        [new PayrollLeaveItem(periodStart, h.Holiday)],
                        [new PayrollLeaveItem(periodStart, h.Annual)],
                        []);
                })
                .ToList();
            return Task.FromResult(new PayrollPushStoreData(storeCode, storeCode, false, employees));
        }
    }

    private sealed class FakeScope : ICurrentUserManageableStoreScopeService
    {
        // 默认已登录；管理员用 AsAdmin() 授权，店长用 AsManager() 设置范围。
        public CurrentUserManageableStoreScope Scope { get; set; } = new() { IsAuthenticated = true, IsAllowed = true, IsAdmin = true, UserGuid = "u-admin" };

        public Task<CurrentUserManageableStoreScope> GetScopeAsync() => Task.FromResult(Scope);
        public Task<IReadOnlyList<string>> GetAccessibleStoreCodesAsync() => throw new NotSupportedException();
        public Task<bool> CanAccessStoreCodeAsync(string storeCode) => throw new NotSupportedException();
        public Task<bool> CanAccessOrderAsync(string orderGuid) => throw new NotSupportedException();
        public Task<bool> CanManageStoreAsync(string storeGuid) => throw new NotSupportedException();
        public Task<bool> CanManageUserAsync(string userGuid) => throw new NotSupportedException();
    }

    private sealed class FakeTime(DateTime utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(utcNow, TimeSpan.Zero);
    }
}
