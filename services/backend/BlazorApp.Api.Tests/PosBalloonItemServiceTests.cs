using System.Reflection;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.PosSettings;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.Sqlite;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 充气商品清单（SQLite）：按货号查找（一个货号多家供应商、大小写与空格、L307 与 L307+ 不混）、
/// 添加 / 跳过 / 无效 / 重新加入、移除、上限、只有管理员能改。
/// </summary>
public sealed class PosBalloonItemServiceTests : IDisposable
{
    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly MutableTime _time = new(new DateTimeOffset(2026, 12, 31, 1, 0, 0, TimeSpan.Zero));

    private static readonly PosSettingsActor Admin = new("admin", true, []);
    private static readonly PosSettingsActor Manager = new("manager", false, ["S001"]);

    public PosBalloonItemServiceTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}-pos-balloon.db");
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables<Product, HBLocalSupplier, PosBalloonInflationItem>();
        _db.Insertable(new List<HBLocalSupplier>
        {
            new() { Guid = "s-1", LocalSupplierCode = "101", Name = "Balloon Co" },
            new() { Guid = "s-2", LocalSupplierCode = "102", Name = "Party House" },
        }).ExecuteCommand();
        _db.Insertable(new List<Product>
        {
            NewProduct("P-L307", "L307", "Balloon with weight", "101"),
            NewProduct("P-L307P", "L307+", "Balloon with weight large", "101"),
            NewProduct("P-F45", " f45 ", "Foil inflation 45cm", "101"),
            NewProduct("P-2A", "2", "Helium gas", "101"),
            NewProduct("P-2B", "2", "Notebook", "102"),
            NewProduct("P-2C", "2", "Mug", "999"),
            NewProduct("P-2D", "2", "Deleted product", "102", deleted: true),
        }).ExecuteCommand();
    }

    private PosBalloonItemService CreateService() => new(_db, _time);

    private Task<ApiResponse<AddPosBalloonItemsResultDto>> AddAsync(params string[] codes) =>
        CreateService().AddAsync(Admin, new AddPosBalloonItemsRequest { ProductCodes = [.. codes] }, default);

    private async Task<List<PosBalloonItemLookupDto>> LookupAsync(params string[] itemNumbers)
    {
        var result = await CreateService().LookupAsync(Admin, new PosBalloonItemLookupRequest { ItemNumbers = [.. itemNumbers] }, default);
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    // ───────────────────────── 查找 ─────────────────────────

    [Fact]
    public async Task 查找_一个货号多家供应商时全部返回并带供应商名称_已删除的不算()
    {
        var item = Assert.Single(await LookupAsync("2"));

        Assert.Equal("2", item.ItemNumber);
        Assert.Equal(["P-2C", "P-2A", "P-2B"], item.Matches.Select(match => match.ProductCode));
        // 供应商没登记时名称为空，不拿编号顶替。
        Assert.Equal([null, "Balloon Co", "Party House"], item.Matches.Select(match => match.SupplierName));
        Assert.All(item.Matches, match => Assert.False(match.AlreadyAdded));
    }

    [Fact]
    public async Task 查找_忽略首尾空格和大小写_重复录入只查一次_找不到的也返回()
    {
        var result = await LookupAsync("  F45 ", "f45", "l307", "", "NOPE");

        Assert.Equal(["F45", "l307", "NOPE"], result.Select(item => item.ItemNumber));
        Assert.Equal("P-F45", Assert.Single(result[0].Matches).ProductCode);
        Assert.Equal("f45", result[0].Matches[0].ItemNumber);
        Assert.Equal("P-L307", Assert.Single(result[1].Matches).ProductCode);
        Assert.Empty(result[2].Matches);
    }

    [Fact]
    public async Task 查找_L307和L307加号是两个货号_互不混淆()
    {
        var result = await LookupAsync("L307", "L307+");

        Assert.Equal("P-L307", Assert.Single(result[0].Matches).ProductCode);
        Assert.Equal("P-L307P", Assert.Single(result[1].Matches).ProductCode);
    }

    [Fact]
    public async Task 查找_已在清单里的标出来_移除后不再标()
    {
        await AddAsync("P-2A");
        Assert.Equal(["P-2A"], (await LookupAsync("2"))[0].Matches.Where(match => match.AlreadyAdded).Select(match => match.ProductCode));

        await CreateService().RemoveAsync(Admin, new RemovePosBalloonItemRequest { ProductCode = "P-2A" }, default);
        Assert.DoesNotContain((await LookupAsync("2"))[0].Matches, match => match.AlreadyAdded);
    }

    // ───────────────────────── 添加与移除 ─────────────────────────

    [Fact]
    public async Task 添加_返回加入跳过无效各几个_同一批重复只算一次()
    {
        await AddAsync("P-L307");

        var result = await AddAsync("P-L307", "P-2A", " p-2a ", "P-2D", "missing");

        Assert.Equal(1, result.Data!.AddedCount);
        Assert.Equal(1, result.Data.SkippedCount);
        // 已删除的商品和不存在的编码都算无效。
        Assert.Equal(["P-2D", "missing"], result.Data.InvalidProductCodes);

        var list = (await CreateService().ListAsync(default)).Data!;
        Assert.Equal(["P-2A", "P-L307"], list.Select(item => item.ProductCode));
        Assert.Equal("Balloon Co", list[0].SupplierName);
        Assert.Equal("admin", list[0].AddedByName);
        Assert.Equal(DateTimeKind.Utc, list[0].AddedAtUtc.Kind);
        Assert.Equal(_time.Now.UtcDateTime, list[0].AddedAtUtc);
    }

    [Fact]
    public async Task 移除只停用不删行_重新加入刷新快照和操作人_保留最初加入的记录()
    {
        await AddAsync("P-F45");
        var firstAt = _time.Now.UtcDateTime;

        _time.Now = _time.Now.AddHours(1);
        var removed = await CreateService().RemoveAsync(Admin with { UserName = "boss" }, new RemovePosBalloonItemRequest { ProductCode = " P-F45 " }, default);
        Assert.True(removed.Success);
        Assert.Empty((await CreateService().ListAsync(default)).Data!);
        var row = await _db.Queryable<PosBalloonInflationItem>().SingleAsync();
        Assert.False(row.IsActive);
        Assert.Equal("boss", row.UpdatedBy);

        _time.Now = _time.Now.AddHours(1);
        await _db.Updateable<Product>().SetColumns(product => product.ProductName == "Foil inflation new")
            .Where(product => product.ProductCode == "P-F45").ExecuteCommandAsync();
        Assert.Equal(1, (await AddAsync("P-F45")).Data!.AddedCount);
        row = await _db.Queryable<PosBalloonInflationItem>().SingleAsync();
        Assert.True(row.IsActive);
        Assert.Equal("Foil inflation new", row.ProductName);
        Assert.Equal("f45", row.ItemNumber);
        Assert.Equal((firstAt, "admin"), (row.CreatedAtUtc, row.CreatedBy));
        Assert.Equal((_time.Now.UtcDateTime, "admin"), (row.UpdatedAtUtc, row.UpdatedBy));
    }

    [Fact]
    public async Task 移除不在清单里的商品_返回不存在()
    {
        var result = await CreateService().RemoveAsync(Admin, new RemovePosBalloonItemRequest { ProductCode = "P-2A" }, default);

        Assert.False(result.Success);
        Assert.Equal(PosSettingsErrorCodes.NotFound, result.ErrorCode);
    }

    [Fact]
    public async Task 列表_优先显示主档当前值_主档查不到时用快照()
    {
        await AddAsync("P-L307", "P-2A");
        await _db.Updateable<Product>().SetColumns(product => product.ProductName == "Renamed")
            .Where(product => product.ProductCode == "P-L307").ExecuteCommandAsync();
        await _db.Deleteable<Product>().Where(product => product.ProductCode == "P-2A").ExecuteCommandAsync();

        var list = (await CreateService().ListAsync(default)).Data!;

        Assert.Equal(("2", "Helium gas", null), (list[0].ItemNumber, list[0].ProductName, list[0].SupplierName));
        Assert.Equal(("L307", "Renamed", "Balloon Co"), (list[1].ItemNumber, list[1].ProductName, list[1].SupplierName));
    }

    [Fact]
    public async Task 上限200个_去重后再算_空请求报错()
    {
        var tooMany = Enumerable.Range(1, 201).Select(index => $"X{index}").ToArray();
        var service = CreateService();

        var lookup = await service.LookupAsync(Admin, new PosBalloonItemLookupRequest { ItemNumbers = [.. tooMany] }, default);
        Assert.Equal(PosSettingsErrorCodes.InvalidRequest, lookup.ErrorCode);
        Assert.Contains("200", lookup.Message);
        Assert.Equal(PosSettingsErrorCodes.InvalidRequest, (await AddAsync(tooMany)).ErrorCode);
        Assert.Equal(200, (await LookupAsync([.. tooMany.Take(200), " x1 "])).Count);

        Assert.Equal(PosSettingsErrorCodes.InvalidRequest, (await service.LookupAsync(Admin, new PosBalloonItemLookupRequest { ItemNumbers = [" "] }, default)).ErrorCode);
        Assert.Equal(PosSettingsErrorCodes.InvalidRequest, (await AddAsync()).ErrorCode);
        Assert.Equal(PosSettingsErrorCodes.InvalidRequest, (await service.RemoveAsync(Admin, new RemovePosBalloonItemRequest(), default)).ErrorCode);
    }

    // ───────────────────────── 权限 ─────────────────────────

    [Fact]
    public async Task 不是管理员_查找添加移除都被拒绝_清单不变()
    {
        await AddAsync("P-L307");
        var service = CreateService();

        var lookup = await service.LookupAsync(Manager, new PosBalloonItemLookupRequest { ItemNumbers = ["2"] }, default);
        var add = await service.AddAsync(Manager, new AddPosBalloonItemsRequest { ProductCodes = ["P-2A"] }, default);
        var remove = await service.RemoveAsync(Manager, new RemovePosBalloonItemRequest { ProductCode = "P-L307" }, default);

        Assert.Equal(PosSettingsErrorCodes.Forbidden, lookup.ErrorCode);
        Assert.Equal(PosSettingsErrorCodes.Forbidden, add.ErrorCode);
        Assert.Equal(PosSettingsErrorCodes.Forbidden, remove.ErrorCode);
        Assert.Equal(["P-L307"], (await service.ListAsync(default)).Data!.Select(item => item.ProductCode));
    }

    [Theory]
    [InlineData(nameof(PosBalloonItemsController.List), Permissions.PosSettings.View)]
    [InlineData(nameof(PosBalloonItemsController.Lookup), Permissions.PosSettings.Manage)]
    [InlineData(nameof(PosBalloonItemsController.Add), Permissions.PosSettings.Manage)]
    [InlineData(nameof(PosBalloonItemsController.Remove), Permissions.PosSettings.Manage)]
    public void 控制器_只读权限只能看清单_其余接口都要管理权限(string methodName, string expectedPolicy)
    {
        var method = typeof(PosBalloonItemsController).GetMethod(methodName, BindingFlags.Instance | BindingFlags.Public)!;

        Assert.Equal(expectedPolicy, method.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        Assert.Equal(
            "api/react/v1/pos-settings/balloon-items",
            typeof(PosBalloonItemsController).GetCustomAttribute<RouteAttribute>()!.Template);
    }

    [Theory]
    [InlineData(true, false, StatusCodes.Status403Forbidden)]
    [InlineData(false, true, StatusCodes.Status403Forbidden)]
    [InlineData(true, true, StatusCodes.Status200OK)]
    public async Task 控制器_有管理权限但不是管理员时返回403(bool isAllowed, bool isAdmin, int expectedStatus)
    {
        var scope = new Mock<ICurrentUserManageableStoreScopeService>();
        scope.Setup(item => item.GetAssignedStoreScopeAsync())
            .ReturnsAsync(new CurrentUserManageableStoreScope { IsAllowed = isAllowed, IsAdmin = isAdmin, StoreCodes = ["S001"] });
        var user = new Mock<ICurrentUserService>();
        user.Setup(item => item.GetCurrentUsername()).Returns("someone");
        var controller = new PosBalloonItemsController(CreateService(), user.Object, scope.Object);

        var result = Assert.IsAssignableFrom<ObjectResult>(
            await controller.Add(new AddPosBalloonItemsRequest { ProductCodes = ["P-2A"] }, default));

        Assert.Equal(expectedStatus, result.StatusCode);
        Assert.Equal(expectedStatus == StatusCodes.Status200OK ? 1 : 0, await _db.Queryable<PosBalloonInflationItem>().CountAsync());
    }

    private static Product NewProduct(string code, string itemNumber, string name, string supplierCode, bool deleted = false) =>
        new() { ProductCode = code, ItemNumber = itemNumber, ProductName = name, LocalSupplierCode = supplierCode, IsDeleted = deleted };

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteConnection.ClearAllPools();
        try
        {
            File.Delete(_dbPath);
        }
        catch (IOException)
        {
            // 临时库删不掉不影响断言。
        }
    }

    private sealed class MutableTime(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }
}
