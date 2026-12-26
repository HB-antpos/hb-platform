using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 「上班期间临时权限」什么时候生效：授权、到期日期、打卡、闭店四个条件缺一不可。
/// 店 1002 在悉尼时区，默认时刻是 2026-12-07 13:00（夏令时 UTC+11）。
/// </summary>
public sealed class TemporaryAccessServiceTests : IDisposable
{
    private readonly TemporaryAccessTestHost _host = new();

    [Fact]
    public async Task 打卡上班后可用_下班收回_午休回来再打卡自动恢复()
    {
        _host.AddGrant("packing");
        Assert.Equal(TemporaryAccessStatuses.WaitingClockIn, await _host.StatusAsync());

        _host.AddPunch("ClockIn", "09:00");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        _host.AddPunch("ClockOut", "12:00");
        Assert.Equal(TemporaryAccessStatuses.ClockedOut, await _host.StatusAsync());

        _host.AddPunch("ClockIn", "12:30");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());
    }

    [Fact]
    public async Task 店长补卡改卡后_按改后的卡判断()
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        // 店员误打了下班卡，店长把它改成更早的一张上班卡：被替换的原卡不算，现在仍在班。
        var mistaken = _host.AddPunch("ClockOut", "11:00");
        Assert.Equal(TemporaryAccessStatuses.ClockedOut, await _host.StatusAsync());

        _host.AddPunch("ClockIn", "10:59", supersedes: mistaken);
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());
    }

    [Fact]
    public async Task 昨天忘打下班卡_今天没打卡_不生效()
    {
        _host.AddGrant("packing", validFrom: "2026-12-06", expiresOn: "2026-12-10");
        _host.AddPunch("ClockIn", "09:00", workDate: "2026-12-06");

        Assert.Equal(TemporaryAccessStatuses.WaitingClockIn, await _host.StatusAsync());
    }

    [Fact]
    public async Task 在别的店上班_授权不生效()
    {
        _host.AddGrant("packing", storeCode: "1002");
        _host.AddPunch("ClockIn", "09:00", storeCode: "1003");

        Assert.Equal(TemporaryAccessStatuses.WaitingClockIn, await _host.StatusAsync());
    }

    [Fact]
    public async Task 到期日当天仍可用_过了门店零点就失效_设了日期的每天都要重新打卡()
    {
        _host.AddGrant("packing", expiresOn: "2026-12-07");
        _host.AddGrant("price-updates", expiresOn: "2026-12-08");
        _host.AddPunch("ClockIn", "09:00");

        // 悉尼 23:59，仍是 12-07。
        _host.Now = new DateTimeOffset(2026, 12, 7, 12, 59, 0, TimeSpan.Zero);
        var lastMinute = await _host.Service().GetItemsAsync("staff");
        Assert.Equal(["packing", "price-updates"], lastMinute.Select(item => item.FeatureKey).Order());
        Assert.All(lastMinute, item => Assert.Equal(TemporaryAccessStatuses.Active, item.Status));
        Assert.True(lastMinute.Single(item => item.FeatureKey == "packing").ExpiresToday);

        // 悉尼 00:00 整，UTC 还是 12-07：「仅今天」失效，另一条换成等待打卡。
        _host.Now = new DateTimeOffset(2026, 12, 7, 13, 0, 0, TimeSpan.Zero);
        var nextDay = Assert.Single(await _host.Service().GetItemsAsync("staff"));
        Assert.Equal("price-updates", nextDay.FeatureKey);
        Assert.Equal("2026-12-08", nextDay.ExpiresOn);
        Assert.True(nextDay.ExpiresToday);
        Assert.Equal(TemporaryAccessStatuses.WaitingClockIn, nextDay.Status);

        _host.Now = new DateTimeOffset(2026, 12, 8, 13, 0, 0, TimeSpan.Zero);
        Assert.Empty(await _host.Service().GetItemsAsync("staff"));
    }

    [Fact]
    public async Task 已收回_功能撤出清单_总开关关闭_都没有临时权限()
    {
        _host.AddPunch("ClockIn", "09:00");
        _host.AddGrant("packing", revoked: true);
        _host.AddGrant("removed-feature");
        Assert.Empty(await _host.Service().GetItemsAsync("staff"));

        _host.AddGrant("packing");
        Assert.Single(await _host.Service().GetItemsAsync("staff"));
        Assert.Empty(await _host.Service(enabled: false).GetItemsAsync("staff"));
    }

    [Theory]
    [InlineData("UPDATE User SET IsActive = 0 WHERE UserGUID = 'staff'")]
    [InlineData("UPDATE UserStore SET IsDeleted = 1 WHERE UserGUID = 'staff'")]
    [InlineData("UPDATE Store SET IsActive = 0 WHERE StoreCode = '1002'")]
    public async Task 账号停用_调离分店_分店停用_没到期的授权也不生效(string sql)
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        await _host.Main.Ado.ExecuteCommandAsync(sql);
        Assert.Empty(await _host.Service().GetItemsAsync("staff"));
    }

    [Fact]
    public async Task 闭店_每台开过单的收银机都日结才算_日结后又开单就恢复()
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        _host.AddOrder("POS1", "12:10");
        _host.AddOrder("POS2", "12:20");
        // POS3 今天没开过单，不用日结；POS4 的单已取消，不算开过单。
        _host.AddOrder("POS4", "12:30", status: 2);

        _host.AddDailyClose("POS1", "12:40");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        _host.AddDailyClose("POS2", "12:45");
        Assert.Equal(TemporaryAccessStatuses.StoreClosed, await _host.StatusAsync());

        _host.AddOrder("POS1", "12:50");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        _host.AddDailyClose("POS1", "12:55");
        Assert.Equal(TemporaryAccessStatuses.StoreClosed, await _host.StatusAsync());
    }

    [Fact]
    public async Task 今天没有订单_或只有昨天的日结_都不算闭店()
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        _host.AddOrder("POS1", "17:00", date: "2026-12-06");
        _host.AddDailyClose("POS1", "17:30", date: "2026-12-06");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());

        _host.AddOrder("POS1", "09:05");
        Assert.Equal(TemporaryAccessStatuses.Active, await _host.StatusAsync());
    }

    [Fact]
    public async Task 收银库读不到_按没闭店处理_一分钟内不重复去查()
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        await _host.Posm.Ado.ExecuteCommandAsync("DROP TABLE sales_order");
        var attempts = 0;
        _host.Posm.Aop.OnLogExecuting = (_, _) => attempts++;
        var service = _host.Service();

        Assert.Equal(TemporaryAccessStatuses.Active, Assert.Single(await service.GetItemsAsync("staff")).Status);
        Assert.Equal(TemporaryAccessStatuses.Active, Assert.Single(await service.GetItemsAsync("staff")).Status);
        Assert.Equal(1, attempts);
    }

    [Fact]
    public async Task 下班不受闭店缓存影响_打完下班卡立即失效()
    {
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        var service = _host.Service();
        Assert.Equal(TemporaryAccessStatuses.Active, Assert.Single(await service.GetItemsAsync("staff")).Status);

        _host.AddPunch("ClockOut", "12:59");
        Assert.Equal(TemporaryAccessStatuses.ClockedOut, Assert.Single(await service.GetItemsAsync("staff")).Status);
    }

    [Theory]
    [InlineData(Permissions.StorePacking.Use, "/api/react/v1/packing/cartons", true)]
    [InlineData(Permissions.StoreProducts.PriceUpdates, "/api/react/v1/store-product-maintenance/price-update-tasks/apply", true)]
    [InlineData(Permissions.SeasonalProductInsights.View, "/api/react/v1/seasonal-product-insights/lookup", true)]
    // 同前缀但不是同一段路径、别的功能的接口、没授的功能，都不放行。
    [InlineData(Permissions.StorePacking.Use, "/api/react/v1/packing-reports", false)]
    [InlineData(Permissions.StorePacking.Use, "/api/react/v1/store-product-maintenance/price-update-tasks", false)]
    [InlineData(Permissions.StoreProducts.PriceUpdates, "/api/react/v1/store-product-maintenance/lookup", false)]
    [InlineData(Permissions.StoreProducts.Edit, "/api/react/v1/store-product-maintenance/price-update-tasks", false)]
    [InlineData(Permissions.SeasonalProductInsights.View, "/api/react/v1/product-insights/store", false)]
    // 扫码查询和商品进销只让页面出现，StoreProducts.View 在任何接口上都不放行（它还管分店价格）；
    // 「各分店销量」要的是报表权限，也不会被打开。
    [InlineData(Permissions.StoreProducts.View, "/api/react/v1/product-insights/store", false)]
    [InlineData(Permissions.Reports.ProductMovementView, "/api/react/v1/product-insights/branches", false)]
    [InlineData(Permissions.StoreProducts.View, "/api/react/v1/store-product-maintenance/lookup", false)]
    [InlineData(Permissions.StoreProducts.View, "/api/react/v1/store-product-prices/grid", false)]
    public async Task 只在对应功能的接口上放行(string permission, string path, bool expected)
    {
        _host.AddGrant("product-query");
        _host.AddGrant("product-insights");
        _host.AddGrant("seasonal-product-insights");
        _host.AddGrant("price-updates");
        _host.AddGrant("packing");
        _host.AddPunch("ClockIn", "09:00");
        var httpContext = new DefaultHttpContext();
        httpContext.Request.Path = path;

        Assert.Equal(expected, await _host.Service(httpContext: httpContext).TryAuthorizeRequestAsync("staff", permission));
        Assert.Equal(
            expected ? ["1002"] : null,
            TemporaryAccessRequest.FindStoreCodes(httpContext, permission));
    }

    [Fact]
    public async Task 放行时只记下正在上班的那家店_没打卡或没有请求上下文都不放行()
    {
        _host.AddGrant("packing", storeCode: "1002");
        _host.AddGrant("packing", storeCode: "1003");
        var httpContext = new DefaultHttpContext();
        httpContext.Request.Path = "/api/react/v1/packing/scope";
        Assert.False(await _host.Service(httpContext: httpContext).TryAuthorizeRequestAsync("staff", Permissions.StorePacking.Use));

        _host.AddPunch("ClockIn", "09:00", storeCode: "1003");
        Assert.True(await _host.Service(httpContext: httpContext).TryAuthorizeRequestAsync("staff", Permissions.StorePacking.Use));
        Assert.Equal(["1003"], TemporaryAccessRequest.FindStoreCodes(httpContext, Permissions.StorePacking.Use));
        Assert.False(await _host.Service().TryAuthorizeRequestAsync("staff", Permissions.StorePacking.Use));
    }

    public void Dispose() => _host.Dispose();
}

/// <summary>临时权限测试共用的两个内存库（HBweb + 收银库）、造数和服务装配。</summary>
internal sealed class TemporaryAccessTestHost : IDisposable
{
    private readonly SqliteConnection _mainConnection = new("Data Source=:memory:");
    private readonly SqliteConnection _posmConnection = new("Data Source=:memory:");

    public TemporaryAccessTestHost()
    {
        Main = Open(_mainConnection);
        Main.CodeFirst.InitTables<User, Store, UserStore, Role>();
        Main.CodeFirst.InitTables<UserRole, SysRolePermission, SysUserPermission>();
        Main.CodeFirst.InitTables<AttendancePunch, AttendancePunchAdjustment, TemporaryAccessGrant>();
        Posm = Open(_posmConnection);
        Posm.CodeFirst.InitTables<SalesOrder>();
        // 日结表由 Hbpos.Api 建，实体的自增主键在 SQLite 上建不出来；这里只建闭店判断会读的列。
        Posm.Ado.ExecuteCommand("""
            CREATE TABLE POSM_DailyClose (
                StoreCode TEXT NOT NULL,
                DeviceCode TEXT NOT NULL,
                BusinessDate TEXT NOT NULL,
                SavedAtUtc TEXT NOT NULL
            );
            """);

        Main.Insertable(new List<Store>
        {
            new() { StoreGUID = "s-1002", StoreCode = "1002", StoreName = "Sydney A", TimeZoneId = "Australia/Sydney", IsActive = true },
            new() { StoreGUID = "s-1003", StoreCode = "1003", StoreName = "Sydney B", TimeZoneId = "Australia/Sydney", IsActive = true },
        }).ExecuteCommand();
        AddUser("staff", "Staff One", "s-1002", "s-1003");
    }

    public SqlSugarClient Main { get; }
    public SqlSugarClient Posm { get; }

    /// <summary>悉尼 2026-12-07 13:00。</summary>
    public DateTimeOffset Now { get; set; } = new(2026, 12, 7, 2, 0, 0, TimeSpan.Zero);

    public TimeProvider TimeProvider => new FixedTimeProvider(Now);

    public SqlSugarContext MainContext => Context<SqlSugarContext>(Main);

    public void AddUser(string userGuid, string fullName, params string[] storeGuids)
    {
        Main.Insertable(new User { UserGUID = userGuid, Username = userGuid, FullName = fullName, IsActive = true }).ExecuteCommand();
        foreach (var storeGuid in storeGuids)
        {
            Main.Insertable(new UserStore
            {
                UserStoreGUID = $"{userGuid}-{storeGuid}",
                UserGUID = userGuid,
                StoreGUID = storeGuid,
            }).ExecuteCommand();
        }
    }

    public void AddGrant(
        string featureKey,
        string storeCode = "1002",
        string validFrom = "2026-12-07",
        string expiresOn = "2026-12-07",
        bool revoked = false
    ) =>
        Main.Insertable(new TemporaryAccessGrant
        {
            GrantGuid = Guid.NewGuid().ToString(),
            UserGuid = "staff",
            StoreCode = storeCode,
            FeatureKey = featureKey,
            ValidFrom = DateTime.Parse(validFrom),
            ExpiresOn = DateTime.Parse(expiresOn),
            GrantedAtUtc = Now.UtcDateTime,
            GrantedByUserGuid = "manager",
            GrantedByName = "Manager",
            RevokedAtUtc = revoked ? Now.UtcDateTime : null,
        }).ExecuteCommand();

    public string AddPunch(
        string type,
        string localTime,
        string storeCode = "1002",
        string workDate = "2026-12-07",
        string? supersedes = null
    )
    {
        var local = DateTime.Parse($"{workDate} {localTime}");
        var punch = new AttendancePunch
        {
            PunchGuid = Guid.NewGuid().ToString(),
            UserGuid = "staff",
            StoreCode = storeCode,
            WorkDate = DateTime.Parse(workDate),
            PunchType = type,
            PunchTimeLocal = local,
            PunchTimeUtc = local.AddHours(-11),
            SupersedesPunchGuid = supersedes,
        };
        Main.Insertable(punch).ExecuteCommand();
        return punch.PunchGuid;
    }

    public void AddOrder(string deviceCode, string localTime, string date = "2026-12-07", int status = 1) =>
        Posm.Insertable(new SalesOrder
        {
            OrderGuid = Guid.NewGuid().ToString(),
            BranchCode = "1002",
            DeviceCode = deviceCode,
            OrderTime = DateTime.Parse($"{date} {localTime}"),
            Status = status,
        }).ExecuteCommand();

    public void AddDailyClose(string deviceCode, string localTime, string date = "2026-12-07") =>
        Posm.Ado.ExecuteCommand(
            "INSERT INTO POSM_DailyClose (StoreCode, DeviceCode, BusinessDate, SavedAtUtc) VALUES ('1002', @deviceCode, @businessDate, @savedAtUtc)",
            new
            {
                deviceCode,
                businessDate = DateTime.Parse(date),
                savedAtUtc = DateTime.Parse($"{date} {localTime}").AddHours(-11),
            });

    /// <summary>每次新建服务和缓存，读到的都是最新数据；要测缓存就自己留住同一个实例。</summary>
    public TemporaryAccessService Service(bool enabled = true, HttpContext? httpContext = null) =>
        new(
            MainContext,
            ClosingReader(),
            new HttpContextAccessor { HttpContext = httpContext },
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    [TemporaryAccessService.EnabledConfigurationKey] = enabled ? null : "false",
                })
                .Build(),
            TimeProvider
        );

    public StoreClosingStatusReader ClosingReader() =>
        new(
            Context<POSMSqlSugarContext>(Posm),
            new MemoryCache(new MemoryCacheOptions()),
            NullLogger<StoreClosingStatusReader>.Instance
        );

    public async Task<string> StatusAsync() => Assert.Single(await Service().GetItemsAsync("staff")).Status;

    public void Dispose()
    {
        Main.Dispose();
        Posm.Dispose();
        _mainConnection.Dispose();
        _posmConnection.Dispose();
    }

    private static SqlSugarClient Open(SqliteConnection connection)
    {
        connection.Open();
        var db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        // 内存库只在这一条连接里存在，必须让 SqlSugar 复用它。
        db.Ado.Connection = connection;
        return db;
    }

    private static T Context<T>(SqlSugarClient db)
        where T : class
    {
        var context = (T)RuntimeHelpers.GetUninitializedObject(typeof(T));
        typeof(T).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, db);
        return context;
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
