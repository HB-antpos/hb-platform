using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using System.Threading;
using System.Threading.Tasks;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 贺卡填报任务。固定数据：
/// 1002 已把两家供应商都填了；1013 店长 amy；1025 和 1031 店长 ben（管两家）；1031 在布里斯班时区；1039 没有店长；1042 测试店。
/// </summary>
public sealed class SeasonalCardTaskReactServiceTests : IDisposable
{
    private const string SupplierA = "SUP-A";
    private const string SupplierB = "SUP-B";

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly SqlSugarContext _context;
    private readonly MutableClock _clock = new(new DateTimeOffset(2027, 1, 4, 1, 0, 0, TimeSpan.Zero)); // 悉尼 2027-01-04 12:00
    private readonly RecordingPublisher _publisher = new();

    public SeasonalCardTaskReactServiceTests()
    {
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(typeof(User), typeof(Store), typeof(UserStore), typeof(UserRole), typeof(Role), typeof(AppPushDevice));
        _db.CodeFirst.InitTables(
            typeof(HBLocalSupplier),
            typeof(SeasonalCardCatalog),
            typeof(SeasonalCardRemainingSubmission),
            typeof(SeasonalCardTask),
            typeof(SeasonalCardTaskSupplier),
            typeof(SeasonalCardTaskStore)
        );
        _context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(_context, _db);
        Seed();
    }

    // ---- 发送 ----

    [Fact]
    public async Task 发送_只通知没填完的店_一人管两家合并成一条_已填完的直接算完成()
    {
        var result = await Admin().CreateAsync(Request());

        Assert.True(result.Success, result.Message);
        var task = result.Data!.Task;
        Assert.Equal(2026, task.SeasonYear);
        Assert.Equal("2027-01-22", task.ClosesOn);
        Assert.Equal((4, 1, 0, 3), (task.StoreCount, task.CompletedStoreCount, task.PartialStoreCount, task.NotStartedStoreCount));
        Assert.Equal(new[] { "Bloom", "Art Wrap" }, task.Suppliers.Select(item => item.SupplierName));

        var done = task.Stores.Single(item => item.StoreCode == "1002");
        Assert.True(done.IsCompleted);
        Assert.True(done.CompletedBeforeSent);
        Assert.False(done.CompletedLate);
        Assert.Equal(done, task.Stores[^1]);

        // 1002 的店长 zoe 不收通知；amy 一条、ben 一条（合并两家）。
        Assert.Equal((3, 2, 0), (result.Data.Notify.PendingStoreCount, result.Data.Notify.NotifiedUserCount, result.Data.Notify.FailedUserCount));
        Assert.Equal(new[] { "amy", "ben" }, _publisher.Published.Select(item => item.Audience.UserGuids.Single()).Order());
        var amy = _publisher.Published.Single(item => item.Audience.UserGuids.Contains("amy"));
        Assert.Equal("seasonal-card.task", amy.Type);
        Assert.Equal("Christmas card count: due Mon 11 Jan", amy.Title);
        Assert.Equal("Orion: please count the leftover Christmas 2026 cards. Open Seasonal cards to start.", amy.Body);
        Assert.Equal("1013", amy.StoreCode);
        Assert.Equal("1013", amy.Data!["storeCode"]);
        Assert.Equal(task.TaskGuid, amy.Data["taskGuid"]);
        Assert.Equal(new DateTime(2027, 1, 22, 13, 0, 0, DateTimeKind.Utc), amy.ExpiresAtUtc);
        var ben = _publisher.Published.Single(item => item.Audience.UserGuids.Contains("ben"));
        Assert.StartsWith("Tuggerah, Southport Park:", ben.Body);
        Assert.False(ben.Data!.ContainsKey("storeCode"));
        // 正文只能有英文，且不带后台写的留言。
        Assert.All(_publisher.Published, item => Assert.All(item.Title + item.Body, letter => Assert.True(letter < 128)));
        Assert.All(_publisher.Published, item => Assert.DoesNotContain("shelf", item.Body));
    }

    [Fact]
    public async Task 发送_推送全部失败时任务照样生效_如实返回失败人数()
    {
        _publisher.FailFor.UnionWith(new[] { "amy", "ben" });

        var result = await Admin().CreateAsync(Request());

        Assert.True(result.Success, result.Message);
        Assert.Equal((0, 2), (result.Data!.Notify.NotifiedUserCount, result.Data.Notify.FailedUserCount));
        Assert.Equal(1, (await Manager("amy").GetMyTasksAsync()).Data!.PendingCount);
    }

    [Fact]
    public async Task 发送_同一节日已有进行中的任务时拒绝_结束后可以重新发()
    {
        var first = (await Admin().CreateAsync(Request())).Data!.Task;

        var second = await Admin().CreateAsync(Request());
        Assert.Equal("TASK_ALREADY_ACTIVE", second.ErrorCode);
        Assert.Equal(1, await _db.Queryable<SeasonalCardTask>().CountAsync());

        Assert.True((await Admin().CloseAsync(first.TaskGuid)).Success);
        Assert.True((await Admin().CreateAsync(Request())).Success);
    }

    [Theory]
    [InlineData("2027-01-03", "INVALID_DUE_DATE")] // 昨天
    [InlineData("2027-01-23", "INVALID_DUE_DATE")] // 窗口关闭之后
    [InlineData("11/01/2027", "INVALID_DUE_DATE")]
    public async Task 发送_截止日期要在今天到窗口最后一天之间(string dueDate, string errorCode)
    {
        var request = Request();
        request.DueDate = dueDate;

        Assert.Equal(errorCode, (await Admin().CreateAsync(request)).ErrorCode);
    }

    [Fact]
    public async Task 发送_节日没开放_没店长的店_测试店_停用供应商_没选_都拒绝且不落库()
    {
        async Task<string?> ErrorAsync(Action<SaveSeasonalCardTaskDto> change)
        {
            var request = Request();
            change(request);
            return (await Admin().CreateAsync(request)).ErrorCode;
        }

        Assert.Equal("SEASONAL_CARD_WINDOW_CLOSED", await ErrorAsync(item => item.CardType = SeasonalCardType.ValentinesDay));
        Assert.Equal("INVALID_CARD_TYPE", await ErrorAsync(item => item.CardType = 0));
        Assert.Equal("STORE_WITHOUT_MANAGER", await ErrorAsync(item => item.StoreCodes.Add("1039")));
        Assert.Equal("STORE_NOT_FOUND", await ErrorAsync(item => item.StoreCodes.Add("1042")));
        Assert.Equal("STORE_NOT_FOUND", await ErrorAsync(item => item.StoreCodes.Add("9999")));
        Assert.Equal("SUPPLIER_NOT_FOUND", await ErrorAsync(item => item.LocalSupplierCodes.Add("SUP-OFF")));
        Assert.Equal("SUPPLIER_REQUIRED", await ErrorAsync(item => item.LocalSupplierCodes.Clear()));
        Assert.Equal("STORE_REQUIRED", await ErrorAsync(item => item.StoreCodes.Clear()));
        Assert.Equal("MESSAGE_TOO_LONG", await ErrorAsync(item => item.Message = new string('a', 301)));
        Assert.Equal(0, await _db.Queryable<SeasonalCardTask>().CountAsync());
        Assert.Empty(_publisher.Published);
    }

    [Fact]
    public async Task 发送_供应商只指定给部分店_其他店不用填也不影响完成()
    {
        var request = Request();
        request.LocalSupplierCodes = [SupplierA, SupplierB, "SUP-C"];
        request.SupplierStores = [new() { LocalSupplierCode = "sup-c", StoreCodes = ["1013", "9999"] }];
        var task = (await Admin().CreateAsync(request)).Data!.Task;

        // 1002 两家都填过了，Oceana 没指定给它，照样算完成；任务以外的分店被忽略。
        Assert.Equal((1, 3), (task.CompletedStoreCount, task.NotStartedStoreCount));
        Assert.Equal(new[] { null, null, "1013" }, task.Suppliers.Select(item => item.StoreCodes == null ? null : string.Join(',', item.StoreCodes)));
        Assert.Equal(3, task.Stores.Single(item => item.StoreCode == "1013").Suppliers.Count);
        Assert.All(task.Stores.Where(item => item.StoreCode != "1013"), item => Assert.Equal(2, item.Suppliers.Count));

        // 店长 App 只看到自己店要填的。
        Assert.All((await Manager("ben").GetMyTasksAsync()).Data!.Tasks.Single().Stores, item => Assert.Equal(2, item.Suppliers.Count));
        await SubmitAsync("amy", "1013", SupplierA, 1, 0, 0, 0);
        await SubmitAsync("amy", "1013", SupplierB, 1, 0, 0, 0);
        Assert.Equal(1, (await Manager("amy").GetMyTasksAsync()).Data!.PendingCount);
        await SubmitAsync("amy", "1013", "SUP-C", 0, 0, 0, 0);
        Assert.Equal(0, (await Manager("amy").GetMyTasksAsync()).Data!.PendingCount);
    }

    [Fact]
    public async Task 发送_指定的分店一家都不在任务里_或有店没有要填的供应商_都拒绝()
    {
        var request = Request();
        request.SupplierStores = [new() { LocalSupplierCode = SupplierB, StoreCodes = [] }];
        Assert.Equal("SUPPLIER_STORE_REQUIRED", (await Admin().CreateAsync(request)).ErrorCode);
        request.SupplierStores = [new() { LocalSupplierCode = SupplierB, StoreCodes = ["1039"] }];
        Assert.Equal("SUPPLIER_STORE_REQUIRED", (await Admin().CreateAsync(request)).ErrorCode);

        request.LocalSupplierCodes = [SupplierB];
        request.SupplierStores = [new() { LocalSupplierCode = SupplierB, StoreCodes = ["1013"] }];
        var result = await Admin().CreateAsync(request);
        Assert.Equal("STORE_WITHOUT_SUPPLIER", result.ErrorCode);
        Assert.Contains("1002、1025、1031", result.Message);
        Assert.Equal(0, await _db.Queryable<SeasonalCardTask>().CountAsync());
    }

    [Fact]
    public async Task 发送抽屉_给出能发的节日_已填的店和供应商_没店长和收不到推送的店()
    {
        var active = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;

        var options = (await Admin().GetOptionsAsync()).Data!;

        Assert.Equal("2027-01-04", options.Today);
        var christmas = options.Holidays[0];
        Assert.Equal((SeasonalCardType.Christmas, 2026, true), (christmas.CardType, christmas.SeasonYear, christmas.IsOpen));
        Assert.Equal(active, christmas.ActiveTaskGuid);
        var filled = Assert.Single(christmas.FilledStores);
        Assert.Equal("1002", filled.StoreCode);
        Assert.Equal(new[] { SupplierA, SupplierB }, filled.LocalSupplierCodes);
        // 其余节日没开放，按日期先后排。
        Assert.Equal(
            new[] { SeasonalCardType.ValentinesDay, SeasonalCardType.Easter, SeasonalCardType.MothersDay, SeasonalCardType.FathersDay },
            options.Holidays.Skip(1).Select(item => item.CardType));
        Assert.All(options.Holidays.Skip(1), item => Assert.False(item.IsOpen));
        Assert.Equal(new[] { "Art Wrap", "Bloom", "Oceana" }, options.Suppliers.Select(item => item.SupplierName));

        // 测试店 1042 不出现；1039 没店长发不了；只有 amy 有推送设备（ben 的已撤销）。
        Assert.Equal(new[] { "1002", "1013", "1025", "1031", "1039" }, options.Stores.Select(item => item.StoreCode));
        Assert.Equal(new[] { "1039" }, options.Stores.Where(item => !item.CanSend).Select(item => item.StoreCode));
        Assert.Equal(new[] { "1013" }, options.Stores.Where(item => item.HasPushDevice).Select(item => item.StoreCode));
        Assert.Equal(new[] { "Amy L" }, options.Stores.Single(item => item.StoreCode == "1013").ManagerNames);
    }

    [Fact]
    public async Task 兼任管理员的店长不算店长_他管的店等于没有店长()
    {
        await AddRoleAsync("amy", "Admin");

        var request = Request();
        request.StoreCodes = ["1013"];
        Assert.Equal("STORE_WITHOUT_MANAGER", (await Admin().CreateAsync(request)).ErrorCode);
    }

    // ---- 店长 App ----

    [Fact]
    public async Task 我的任务_填完一家供应商还弹_全部填完后不再弹_旧接口填的也算数()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;

        var before = (await Manager("amy").GetMyTasksAsync()).Data!;
        Assert.Equal(1, before.PendingCount);
        var mine = Assert.Single(before.Tasks);
        Assert.Equal(("2027-01-11", "2027-01-22", "Please count the shelf."), (mine.DueDate, mine.ClosesOn, mine.Message));
        var store = Assert.Single(mine.Stores);
        Assert.Equal(("1013", "Orion", 7, false), (store.StoreCode, store.StoreName, store.DaysLeft, store.IsCompleted));
        Assert.Equal(_clock.Now.UtcDateTime, store.AlertedAt);
        Assert.Equal(DateTimeKind.Utc, store.AlertedAt.Kind);
        Assert.All(store.Suppliers, item => Assert.False(item.IsDone));

        // 走现有的整组提交接口（和旧版 App 一样，不带任务号）。
        await SubmitAsync("amy", "1013", SupplierA, 120, 245, 63, 0);
        var half = Assert.Single(Assert.Single((await Manager("amy").GetMyTasksAsync()).Data!.Tasks).Stores);
        Assert.False(half.IsCompleted);
        Assert.Equal(428, half.Suppliers.Single(item => item.LocalSupplierCode == SupplierA).TotalQuantity);
        Assert.Null(half.Suppliers.Single(item => item.LocalSupplierCode == SupplierB).TotalQuantity);

        // 没有剩余 = 提交 4 个 0，也算填了。
        await SubmitAsync("amy", "1013", SupplierB, 0, 0, 0, 0);
        var after = (await Manager("amy").GetMyTasksAsync()).Data!;
        Assert.Equal(0, after.PendingCount);
        Assert.True(Assert.Single(Assert.Single(after.Tasks).Stores).IsCompleted);

        var row = (await Admin().GetTaskAsync(taskGuid)).Data!.Stores.Single(item => item.StoreCode == "1013");
        Assert.True(row.IsCompleted);
        Assert.Equal((428, 799m), (row.TotalQuantity, row.TotalAmount));
        Assert.Equal(new int?[] { 428, 0 }, row.Suppliers.Select(item => item.TotalQuantity));
    }

    [Fact]
    public async Task 我的任务_同店另一位店长填完_我也不再弹()
    {
        await AddManagerAsync("amy2", "Amy Two", "1013");
        await Admin().CreateAsync(Request());
        Assert.Equal(1, (await Manager("amy2").GetMyTasksAsync()).Data!.PendingCount);

        await FillAsync("1013", SupplierA, _clock.Now.UtcDateTime);
        await FillAsync("1013", SupplierB, _clock.Now.UtcDateTime);

        Assert.Equal(0, (await Manager("amy2").GetMyTasksAsync()).Data!.PendingCount);
    }

    [Fact]
    public async Task 我的任务_管两家填完一家后只剩一家_管理员仓库经理和没分店的店长都是空()
    {
        await Admin().CreateAsync(Request());
        await FillAsync("1025", SupplierA, _clock.Now.UtcDateTime);
        await FillAsync("1025", SupplierB, _clock.Now.UtcDateTime);

        var ben = (await Manager("ben").GetMyTasksAsync()).Data!;
        Assert.Equal(1, ben.PendingCount);
        Assert.Equal(new[] { "1031" }, ben.Tasks.Single().Stores.Where(item => !item.IsCompleted).Select(item => item.StoreCode));

        Assert.Empty((await Service("boss", "Admin").GetMyTasksAsync()).Data!.Tasks);
        Assert.Empty((await Service("wm", "WarehouseManager").GetMyTasksAsync()).Data!.Tasks);
        var nobody = await Manager("nobody").GetMyTasksAsync();
        Assert.True(nobody.Success);
        Assert.Empty(nobody.Data!.Tasks);
    }

    [Fact]
    public async Task 我的任务_换店长后新店长自动接手_旧店长不再弹()
    {
        await Admin().CreateAsync(Request());
        await _db.Updateable<UserStore>().SetColumns(item => item.IsDeleted == true).Where(item => item.UserGUID == "amy").ExecuteCommandAsync();
        await AddManagerAsync("carl", "Carl New", "1013");

        Assert.Equal(0, (await Manager("amy").GetMyTasksAsync()).Data!.PendingCount);
        Assert.Equal(1, (await Manager("carl").GetMyTasksAsync()).Data!.PendingCount);
    }

    [Fact]
    public async Task 我的任务_超期后还能填_窗口按门店本地日期关闭后不再弹()
    {
        await Admin().CreateAsync(Request());

        _clock.Now = new DateTimeOffset(2027, 1, 13, 1, 0, 0, TimeSpan.Zero);
        Assert.Equal(-2, (await Manager("amy").GetMyTasksAsync()).Data!.Tasks.Single().Stores.Single().DaysLeft);

        // UTC 1 月 22 日 13:30：悉尼已经是 23 日 0:30，布里斯班还是 22 日 23:30。
        _clock.Now = new DateTimeOffset(2027, 1, 22, 13, 30, 0, TimeSpan.Zero);
        Assert.Empty((await Manager("amy").GetMyTasksAsync()).Data!.Tasks);
        Assert.Equal(new[] { "1031" }, (await Manager("ben").GetMyTasksAsync()).Data!.Tasks.Single().Stores.Select(item => item.StoreCode));

        _clock.Now = new DateTimeOffset(2027, 1, 22, 14, 0, 0, TimeSpan.Zero);
        Assert.Empty((await Manager("ben").GetMyTasksAsync()).Data!.Tasks);
    }

    [Fact]
    public async Task 看到弹窗_只记第一次_只记没填完的店()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        await FillAsync("1025", SupplierA, _clock.Now.UtcDateTime);
        await FillAsync("1025", SupplierB, _clock.Now.UtcDateTime);

        Assert.True((await Manager("ben").MarkSeenAsync(taskGuid)).Data);
        var firstSeen = _clock.Now.UtcDateTime;
        _clock.Now = _clock.Now.AddHours(4);
        Assert.False((await Manager("ben").MarkSeenAsync(taskGuid)).Data);
        Assert.False((await Service("boss", "Admin").MarkSeenAsync(taskGuid)).Data);

        var rows = (await Admin().GetTaskAsync(taskGuid)).Data!.Stores.ToDictionary(item => item.StoreCode);
        Assert.Equal(firstSeen, rows["1031"].FirstSeenAt);
        Assert.Equal("ben", rows["1031"].FirstSeenByName);
        Assert.Null(rows["1025"].FirstSeenAt);
        Assert.Null(rows["1013"].FirstSeenAt);
    }

    // ---- 修改、催办、结束 ----

    [Fact]
    public async Task 修改_加店减店_清空留言_只通知新加的店()
    {
        var request = Request();
        request.StoreCodes = ["1002", "1013"];
        var taskGuid = (await Admin().CreateAsync(request)).Data!.Task.TaskGuid;
        _publisher.Published.Clear();

        request.StoreCodes = ["1013", "1025"];
        request.Message = "  ";
        request.DueDate = "2027-01-15";
        var result = await Admin().UpdateAsync(taskGuid, request);

        Assert.True(result.Success, result.Message);
        Assert.Equal(new[] { "1013", "1025" }, result.Data!.Task.Stores.Select(item => item.StoreCode));
        Assert.Null(result.Data.Task.Message);
        Assert.Equal("2027-01-15", result.Data.Task.DueDate);
        Assert.Equal("ben", Assert.Single(_publisher.Published).Audience.UserGuids.Single());
    }

    [Fact]
    public async Task 修改_加供应商后已完成的店变回没完成_要重新通知并让App立刻弹()
    {
        var request = Request();
        request.StoreCodes = ["1002", "1013"];
        var taskGuid = (await Admin().CreateAsync(request)).Data!.Task.TaskGuid;
        _publisher.Published.Clear();
        _clock.Now = _clock.Now.AddHours(1);

        request.LocalSupplierCodes = [SupplierA, SupplierB, "SUP-C"];
        var result = (await Admin().UpdateAsync(taskGuid, request)).Data!;

        Assert.Equal((0, 1, 1), (result.Task.CompletedStoreCount, result.Task.PartialStoreCount, result.Task.NotStartedStoreCount));
        // 1013 本来就没填完，不重复打扰；只通知 1002 的店长。
        Assert.Equal("zoe", Assert.Single(_publisher.Published).Audience.UserGuids.Single());
        Assert.Equal(_clock.Now.UtcDateTime, (await Manager("zoe").GetMyTasksAsync()).Data!.Tasks.Single().Stores.Single().AlertedAt);

        // 去掉这家供应商又变回完成。
        request.LocalSupplierCodes = [SupplierB, SupplierA];
        Assert.Equal(1, (await Admin().UpdateAsync(taskGuid, request)).Data!.Task.CompletedStoreCount);
    }

    [Fact]
    public async Task 修改_给没填完的店单独加供应商_只通知这几家并让App立刻弹_其他店不受影响()
    {
        var request = Request();
        var taskGuid = (await Admin().CreateAsync(request)).Data!.Task.TaskGuid;
        _publisher.Published.Clear();
        _clock.Now = _clock.Now.AddHours(1);

        request.LocalSupplierCodes = [SupplierA, SupplierB, "SUP-C"];
        request.SupplierStores = [new() { LocalSupplierCode = "SUP-C", StoreCodes = ["1013"] }];
        var result = (await Admin().UpdateAsync(taskGuid, request)).Data!;

        Assert.Equal((1, 1), (result.Task.CompletedStoreCount, result.Notify.PendingStoreCount));
        Assert.Equal("amy", Assert.Single(_publisher.Published).Audience.UserGuids.Single());
        Assert.Equal(_clock.Now.UtcDateTime, (await Manager("amy").GetMyTasksAsync()).Data!.Tasks.Single().Stores.Single().AlertedAt);
        Assert.All((await Manager("ben").GetMyTasksAsync()).Data!.Tasks.Single().Stores,
            item => Assert.Equal(_clock.Now.AddHours(-1).UtcDateTime, item.AlertedAt));

        // 旧版网页不带「指定分店」：改别的内容时沿用原来的指定，也不重复通知。
        _publisher.Published.Clear();
        request.SupplierStores = null;
        request.Message = "Last call.";
        var kept = (await Admin().UpdateAsync(taskGuid, request)).Data!.Task;
        Assert.Equal(new[] { "1013" }, kept.Suppliers.Single(item => item.LocalSupplierCode == "SUP-C").StoreCodes);
        Assert.Equal(1, kept.CompletedStoreCount);
        Assert.Empty(_publisher.Published);

        // 从任务里去掉唯一指定的店：不能变成所有店都要填。
        request.StoreCodes = ["1002", "1025"];
        Assert.Equal("SUPPLIER_STORE_REQUIRED", (await Admin().UpdateAsync(taskGuid, request)).ErrorCode);

        // 明确取消指定（空列表）才是所有店都要填，已填完的 1002 变回没完成并收到通知。
        request.StoreCodes = Request().StoreCodes;
        request.SupplierStores = [];
        var opened = (await Admin().UpdateAsync(taskGuid, request)).Data!.Task;
        Assert.Equal(0, opened.CompletedStoreCount);
        Assert.All(opened.Suppliers, item => Assert.Null(item.StoreCodes));
        Assert.Equal("zoe", Assert.Single(_publisher.Published).Audience.UserGuids.Single());
    }

    [Fact]
    public async Task 修改_原有内容不变时_过了截止日_店长离职_供应商停用都不拦()
    {
        var request = Request();
        var taskGuid = (await Admin().CreateAsync(request)).Data!.Task.TaskGuid;
        _clock.Now = new DateTimeOffset(2027, 1, 14, 1, 0, 0, TimeSpan.Zero);
        await _db.Updateable<User>().SetColumns(item => item.IsActive == false).Where(item => item.UserGUID == "amy").ExecuteCommandAsync();
        await _db.Updateable<HBLocalSupplier>().SetColumns(item => item.Status == 0).Where(item => item.LocalSupplierCode == SupplierB).ExecuteCommandAsync();

        request.Message = "Last call.";
        Assert.True((await Admin().UpdateAsync(taskGuid, request)).Success);

        // 改日期就要重新合规：不能改成另一个已经过去的日子。
        request.DueDate = "2027-01-12";
        Assert.Equal("INVALID_DUE_DATE", (await Admin().UpdateAsync(taskGuid, request)).ErrorCode);
    }

    [Fact]
    public async Task 催办_只催没填完的店_同一分钟重复点不重发_换一家店照发()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        _publisher.Published.Clear();
        _clock.Now = _clock.Now.AddDays(1);

        var one = await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto { StoreCodes = ["1025"] });
        var again = await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto { StoreCodes = ["1025"] });
        var other = await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto { StoreCodes = ["1031"] });
        Assert.Equal((1, 0, 1), (one.Data!.NotifiedUserCount, again.Data!.NotifiedUserCount, other.Data!.NotifiedUserCount));
        Assert.Equal(2, _publisher.Published.Count);
        Assert.Equal("Reminder: Christmas card count, due Mon 11 Jan", _publisher.Published[0].Title);
        Assert.Equal("Tuggerah: the Christmas 2026 card count is not finished yet. Open Seasonal cards to finish it.", _publisher.Published[0].Body);

        var all = await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto());
        Assert.Equal((3, 2), (all.Data!.PendingStoreCount, all.Data.NotifiedUserCount));
        Assert.Equal(
            "NOTHING_TO_REMIND",
            (await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto { StoreCodes = ["1002"] })).ErrorCode);
    }

    [Fact]
    public async Task 催办_推送失败时App仍会立刻弹_店长都走了的店会列出来()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        await _db.Updateable<User>().SetColumns(item => item.IsActive == false).Where(item => item.UserGUID == "amy").ExecuteCommandAsync();
        _publisher.FailFor.Add("ben");
        _clock.Now = _clock.Now.AddDays(1);

        var result = (await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto())).Data!;

        Assert.Equal((3, 0, 1), (result.PendingStoreCount, result.NotifiedUserCount, result.FailedUserCount));
        Assert.Equal(new[] { "Orion" }, result.StoresWithoutManager);
        var stores = (await Manager("ben").GetMyTasksAsync()).Data!.Tasks.Single().Stores;
        Assert.All(stores, item => Assert.Equal(_clock.Now.UtcDateTime, item.AlertedAt));
    }

    [Fact]
    public async Task 结束后不弹_不能改不能催_重复结束不改第一次的时间()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        var closed = (await Admin().CloseAsync(taskGuid)).Data!;
        Assert.Equal("Closed", closed.Status);
        _clock.Now = _clock.Now.AddHours(1);

        Assert.Equal(closed.ClosedAt, (await Admin().CloseAsync(taskGuid)).Data!.ClosedAt);
        Assert.Empty((await Manager("amy").GetMyTasksAsync()).Data!.Tasks);
        Assert.Equal("TASK_CLOSED", (await Admin().UpdateAsync(taskGuid, Request())).ErrorCode);
        Assert.Equal("TASK_CLOSED", (await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto())).ErrorCode);
        Assert.Equal("TASK_NOT_FOUND", (await Admin().CloseAsync("missing")).ErrorCode);
        Assert.Equal("TASK_NOT_FOUND", (await Admin().GetTaskAsync("missing")).ErrorCode);
        var listed = Assert.Single((await Admin().GetTasksAsync()).Data!);
        Assert.Equal((4, 1), (listed.StoreCount, listed.CompletedStoreCount));
    }

    [Fact]
    public async Task 窗口关闭后_不能改不能催_进度照样能看_超期完成有标记()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        // 截止日（11 日）当天悉尼 23:30 填完不算超期，过零点 12 日 0:30 填完算超期；布里斯班的店按布里斯班日期算。
        foreach (var supplier in new[] { SupplierA, SupplierB })
        {
            await FillAsync("1013", supplier, new DateTime(2027, 1, 11, 12, 30, 0));
            await FillAsync("1025", supplier, new DateTime(2027, 1, 11, 13, 30, 0));
            await FillAsync("1031", supplier, new DateTime(2027, 1, 11, 13, 30, 0));
        }
        _clock.Now = new DateTimeOffset(2027, 1, 24, 1, 0, 0, TimeSpan.Zero);

        Assert.Equal("SEASONAL_CARD_WINDOW_CLOSED", (await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto())).ErrorCode);
        Assert.Equal("SEASONAL_CARD_WINDOW_CLOSED", (await Admin().UpdateAsync(taskGuid, Request())).ErrorCode);
        var detail = (await Admin().GetTaskAsync(taskGuid)).Data!;
        Assert.False(detail.IsWindowOpen);
        Assert.Equal(4, detail.CompletedStoreCount);
        Assert.Equal(new[] { "1025" }, detail.Stores.Where(item => item.CompletedLate).Select(item => item.StoreCode));
        Assert.Equal(new[] { "1002" }, detail.Stores.Where(item => item.CompletedBeforeSent).Select(item => item.StoreCode));
    }

    // ---- 截止前自动提醒 ----

    [Fact]
    public async Task 自动提醒_截止前3天和前1天门店本地10点_按时区分两次发_重复跑不重发()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        _publisher.Published.Clear();

        // 截止 11 日，前 3 天是 8 日。悉尼 10 点 = UTC 7 日 23:00，布里斯班 10 点 = UTC 8 日 0:00。
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 7, 22, 59, 0, TimeSpan.Zero)));
        Assert.Equal(2, await RunAutoAsync(new DateTimeOffset(2027, 1, 7, 23, 0, 0, TimeSpan.Zero)));
        Assert.Equal(new[] { "amy", "ben" }, _publisher.Published.Select(item => item.Audience.UserGuids.Single()).Order());
        Assert.StartsWith("Tuggerah:", _publisher.Published.Single(item => item.Audience.UserGuids.Contains("ben")).Body);
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 7, 23, 5, 0, TimeSpan.Zero)));

        // 同一位店长管的布里斯班那家店后到点，不能被当成重复而漏掉。
        Assert.Equal(1, await RunAutoAsync(new DateTimeOffset(2027, 1, 8, 0, 0, 0, TimeSpan.Zero)));
        Assert.StartsWith("Southport Park:", _publisher.Published[^1].Body);

        // 前 2 天不发；前 1 天再发一轮，这时已经填完的店不发。
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 9, 2, 0, 0, TimeSpan.Zero)));
        await FillAsync("1013", SupplierA, _clock.Now.UtcDateTime);
        await FillAsync("1013", SupplierB, _clock.Now.UtcDateTime);
        _publisher.Published.Clear();
        Assert.Equal(2, await RunAutoAsync(new DateTimeOffset(2027, 1, 10, 3, 0, 0, TimeSpan.Zero)));
        Assert.All(_publisher.Published, item => Assert.Equal("ben", item.Audience.UserGuids.Single()));

        // 截止当天和之后都不再自动提醒。
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 11, 3, 0, 0, TimeSpan.Zero)));
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 12, 3, 0, 0, TimeSpan.Zero)));
        Assert.NotNull((await Admin().GetTaskAsync(taskGuid)).Data!.Stores.Single(item => item.StoreCode == "1025").LastRemindedAt);
    }

    [Fact]
    public async Task 自动提醒_当天10点后才发的任务和已催办的店_这一档不再发()
    {
        // 悉尼 1 月 8 日中午发任务，截止 11 日，正好是前 3 天。
        _clock.Now = new DateTimeOffset(2027, 1, 8, 1, 0, 0, TimeSpan.Zero);
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        _publisher.Published.Clear();
        Assert.Equal(0, await RunAutoAsync(_clock.Now.AddMinutes(5)));

        // 前 1 天 10 点 05 分手动催过 1013，稍后轮到自动提醒时只发其余两家。
        _clock.Now = new DateTimeOffset(2027, 1, 9, 23, 5, 0, TimeSpan.Zero);
        await Admin().RemindAsync(taskGuid, new RemindSeasonalCardTaskDto { StoreCodes = ["1013"] });
        _publisher.Published.Clear();
        Assert.Equal(2, await RunAutoAsync(new DateTimeOffset(2027, 1, 10, 0, 6, 0, TimeSpan.Zero)));
        Assert.All(_publisher.Published, item => Assert.Equal("ben", item.Audience.UserGuids.Single()));
    }

    [Fact]
    public async Task 自动提醒_有人发送失败时下一轮重试_已收到的人不重发_结束的任务不提醒()
    {
        var taskGuid = (await Admin().CreateAsync(Request())).Data!.Task.TaskGuid;
        _publisher.Published.Clear();
        _publisher.FailFor.Add("ben");
        Assert.Equal(1, await RunAutoAsync(new DateTimeOffset(2027, 1, 7, 23, 0, 0, TimeSpan.Zero)));
        Assert.Equal("amy", Assert.Single(_publisher.Published).Audience.UserGuids.Single());

        _publisher.FailFor.Clear();
        Assert.Equal(1, await RunAutoAsync(new DateTimeOffset(2027, 1, 7, 23, 5, 0, TimeSpan.Zero)));
        Assert.Equal(new[] { "amy", "ben" }, _publisher.Published.Select(item => item.Audience.UserGuids.Single()));

        await Admin().CloseAsync(taskGuid);
        _publisher.Published.Clear();
        Assert.Equal(0, await RunAutoAsync(new DateTimeOffset(2027, 1, 9, 23, 0, 0, TimeSpan.Zero)));
        Assert.Empty(_publisher.Published);
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ---- 准备数据 ----

    private static SaveSeasonalCardTaskDto Request() => new()
    {
        CardType = SeasonalCardType.Christmas,
        DueDate = "2027-01-11",
        Message = "Please count the shelf.",
        LocalSupplierCodes = [SupplierA, SupplierB],
        StoreCodes = ["1002", "1013", "1025", "1031"],
    };

    private SeasonalCardTaskReactService Admin() => Service("boss", "Admin");

    private SeasonalCardTaskReactService Manager(string userGuid) => Service(userGuid, "StoreManager");

    private SeasonalCardTaskReactService Service(string userGuid, string role)
    {
        var (currentUser, scope) = Identity(userGuid, role);
        return new SeasonalCardTaskReactService(
            _context,
            currentUser,
            scope,
            Notifier(),
            new ConfigurationBuilder().Build(),
            NullLogger<SeasonalCardTaskReactService>.Instance,
            _clock
        );
    }

    private SeasonalCardTaskNotifier Notifier() =>
        new(_context, _publisher, NullLogger<SeasonalCardTaskNotifier>.Instance, _clock);

    private Task<int> RunAutoAsync(DateTimeOffset now)
    {
        _clock.Now = now;
        return Notifier().RunAutoAsync(CancellationToken.None);
    }

    private (CurrentUserService, CurrentUserManageableStoreScopeService) Identity(string userGuid, string role)
    {
        var accessor = new HttpContextAccessor
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(ClaimTypes.NameIdentifier, userGuid),
                        new Claim("UserGUID", userGuid),
                        new Claim(ClaimTypes.Name, userGuid),
                        new Claim(ClaimTypes.Role, role),
                    ],
                    "TestAuth")),
            },
        };
        var currentUser = new CurrentUserService(accessor);
        return (currentUser, new CurrentUserManageableStoreScopeService(_context, currentUser, accessor));
    }

    private void Seed()
    {
        foreach (var (code, name, timeZone) in new[]
        {
            ("1002", "Robinson Road", "Australia/Sydney"), ("1013", "Orion", "Australia/Sydney"), ("1025", "Tuggerah", "Australia/Sydney"),
            ("1031", "Southport Park", "Australia/Brisbane"), ("1039", "MORAYFIELD", "Australia/Brisbane"), ("1042", "TestStore", "Australia/Sydney"),
        })
        {
            _db.Insertable(new Store { StoreGUID = $"store-{code}", StoreCode = code, StoreName = name, TimeZoneId = timeZone, IsActive = true }).ExecuteCommand();
        }

        foreach (var role in new[] { "StoreManager", "StoreStaff", "Admin" })
        {
            _db.Insertable(new Role { RoleGUID = $"role-{role}", RoleName = role, IsActive = true }).ExecuteCommand();
        }

        AddManagerAsync("zoe", "Zoe Reed", "1002").GetAwaiter().GetResult();
        AddManagerAsync("amy", "Amy Lee", "1013").GetAwaiter().GetResult();
        AddManagerAsync("ben", "Ben Hart", "1025", "1031").GetAwaiter().GetResult();
        // 1039 只有普通店员，以及一位「不可管理」这家店的店长，都不算店长。
        AddUserAsync("staff", "Sam Staff", "StoreStaff", true, "1039").GetAwaiter().GetResult();
        AddUserAsync("visitor", "Vic Visitor", "StoreManager", false, "1039").GetAwaiter().GetResult();

        foreach (var (user, revokedAt) in new[] { ("amy", (DateTime?)null), ("ben", new DateTime(2026, 12, 1)) })
        {
            _db.Insertable(new AppPushDevice
            {
                PushDeviceId = $"device-{user}", UserGUID = user, Platform = "ios", ExpoPushToken = $"ExponentPushToken[{user}]",
                CreatedAtUtc = new DateTime(2026, 11, 1), LastSeenAtUtc = new DateTime(2026, 12, 1), RevokedAtUtc = revokedAt,
            }).ExecuteCommand();
        }

        foreach (var (code, name, status) in new[] { (SupplierA, "Bloom", 1), (SupplierB, "Art Wrap", 1), ("SUP-C", "Oceana", 1), ("SUP-OFF", "Old", 0) })
        {
            _db.Insertable(new HBLocalSupplier { Guid = Guid.NewGuid().ToString(), LocalSupplierCode = code, Name = name, Status = status }).ExecuteCommand();
        }

        foreach (var (option, label, price, index) in new[]
        {
            (SeasonalCardPriceOptionType.FixedOneDollar, "$1", 1m, 1), (SeasonalCardPriceOptionType.FixedTwoDollars, "$2", 2m, 2),
            (SeasonalCardPriceOptionType.FixedThreeDollars, "$3", 3m, 3), (SeasonalCardPriceOptionType.Other, "其他", 0m, 4),
        })
        {
            _db.Insertable(new SeasonalCardCatalog
            {
                CatalogGuid = $"catalog-{index}", CatalogCode = $"Christmas-{index}", CardType = SeasonalCardType.Christmas, PriceOption = option,
                PriceLabel = label, FixedUnitPrice = price > 0 ? price : null, AllowsCustomUnitPrice = price == 0, IsEnabled = true, SortOrder = index,
            }).ExecuteCommand();
        }

        FillAsync("1002", SupplierA, new DateTime(2026, 12, 28)).GetAwaiter().GetResult();
        FillAsync("1002", SupplierB, new DateTime(2026, 12, 29)).GetAwaiter().GetResult();
        // 干扰数据：去年的、批量填报之前没有供应商的，都不能让 1013 算成填过。
        FillAsync("1013", SupplierA, new DateTime(2026, 1, 5), 2025).GetAwaiter().GetResult();
        FillAsync("1013", null, new DateTime(2026, 12, 28)).GetAwaiter().GetResult();
    }

    private Task AddManagerAsync(string userGuid, string fullName, params string[] storeCodes) =>
        AddUserAsync(userGuid, fullName, "StoreManager", true, storeCodes);

    private async Task AddUserAsync(string userGuid, string fullName, string role, bool isPrimary, params string[] storeCodes)
    {
        await _db.Insertable(new User
        {
            UserGUID = userGuid, Username = userGuid, FullName = fullName, Email = $"{userGuid}@example.com", PasswordHash = "hash", IsActive = true,
        }).ExecuteCommandAsync();
        await AddRoleAsync(userGuid, role);
        foreach (var code in storeCodes)
        {
            await _db.Insertable(new UserStore
            {
                UserStoreGUID = $"{userGuid}-{code}", UserGUID = userGuid, StoreGUID = $"store-{code}", IsPrimary = isPrimary,
            }).ExecuteCommandAsync();
        }
    }

    private Task AddRoleAsync(string userGuid, string role) =>
        _db.Insertable(new UserRole { UserRoleGUID = $"{userGuid}-{role}", UserGUID = userGuid, RoleGUID = $"role-{role}" }).ExecuteCommandAsync();

    private Task FillAsync(string storeCode, string? supplierCode, DateTime submittedAt, int seasonYear = 2026) =>
        _db.Insertable(new SeasonalCardRemainingSubmission
        {
            StoreCode = storeCode, SeasonYear = seasonYear, CardType = SeasonalCardType.Christmas, CatalogGuid = "catalog-1", CatalogCode = "Christmas-1",
            PriceOption = SeasonalCardPriceOptionType.FixedOneDollar, PriceLabel = "$1", UnitPrice = 1m, RemainingQuantity = 5,
            LocalSupplierCode = supplierCode, SupplierName = supplierCode, BatchGuid = supplierCode == null ? null : Guid.NewGuid().ToString(),
            SubmittedAt = submittedAt, SubmittedByUserGuid = "seed", SubmittedByName = "seed",
        }).ExecuteCommandAsync();

    private async Task SubmitAsync(string userGuid, string storeCode, string supplierCode, params int[] quantities)
    {
        var (currentUser, scope) = Identity(userGuid, "StoreManager");
        var result = await new SeasonalCardRemainingReactService(
            _context, currentUser, scope, NullLogger<SeasonalCardRemainingReactService>.Instance, _clock
        ).CreateBatchAsync(new CreateSeasonalCardRemainingBatchDto
        {
            StoreCode = storeCode, SeasonYear = 2026, CardType = SeasonalCardType.Christmas, LocalSupplierCode = supplierCode,
            Items = quantities
                .Select((quantity, index) => new SeasonalCardBatchItemDto { CatalogGuid = $"catalog-{index + 1}", RemainingQuantity = quantity })
                .ToList(),
        });
        Assert.True(result.Success, result.Message);
    }

    private sealed class MutableClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    /// <summary>和真实发布器一样按幂等键去重；FailFor 里的人发送时抛异常（失败不占用幂等键）。</summary>
    private sealed class RecordingPublisher : INotificationPublisher
    {
        private readonly HashSet<string> _keys = new(StringComparer.Ordinal);
        public List<NotificationPublishRequest> Published { get; } = new();
        public HashSet<string> FailFor { get; } = new(StringComparer.Ordinal);

        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default)
        {
            if (request.Audience.UserGuids.Any(FailFor.Contains))
            {
                throw new InvalidOperationException("推送通道坏了");
            }

            Assert.NotNull(request.DedupeKey);
            Assert.True(request.DedupeKey.Length <= 200);
            if (!_keys.Add(request.DedupeKey))
            {
                return Task.FromResult(new NotificationPublishResult("existing", 0, Deduplicated: true));
            }

            Published.Add(request);
            return Task.FromResult(new NotificationPublishResult(Guid.NewGuid().ToString("N"), 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);
    }
}
