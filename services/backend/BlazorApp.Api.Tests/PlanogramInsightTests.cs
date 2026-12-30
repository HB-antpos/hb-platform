using System.Reflection;
using System.Text.Json;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services.Planogram;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 陈列图价签的附加信息（SQLite 临时库）：供货状态（下架 / 断货）与区间销量。商品、分店和销量都是虚构的。
/// </summary>
public sealed class PlanogramInsightTests : IDisposable
{
    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"hb-planogram-insight-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;
    private readonly PlanogramProductInsightService _insights;

    public PlanogramInsightTests()
    {
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"Data Source={_dbPath}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(typeof(Product), typeof(WarehouseProduct), typeof(ProductStoreDailySalesStatistic));
        // 供货说明表的主键是 long 自增，SQLite 上不能用 InitTables，走它自己的建表脚本。
        WarehouseProductSupplyNoticeSchemaMigrator.EnsureAsync(_db, NullLogger.Instance).GetAwaiter().GetResult();
        _insights = new PlanogramProductInsightService(_db);
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ---------------------------------------------------------------- 数据

    private void AddProduct(string code, bool isActive = true, bool isDeleted = false) =>
        _db.Insertable(new Product
        {
            ProductCode = code, ItemNumber = "IT-" + code, ProductName = "商品 " + code, IsActive = isActive, IsDeleted = isDeleted,
        }).ExecuteCommand();

    private void AddWarehouse(string code, bool isActive, bool isDeleted = false, int? stock = 100) =>
        _db.Insertable(new WarehouseProduct { ProductCode = code, IsActive = isActive, IsDeleted = isDeleted, StockQuantity = stock })
            .ExecuteCommand();

    private void AddNotice(string code, string plan, bool closed = false) =>
        _db.Insertable(new WarehouseProductSupplyNotice
        {
            ProductCode = code,
            SupplyPlan = plan,
            CreatedAtUtc = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc),
            UpdatedAtUtc = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc),
            ClosedAtUtc = closed ? new DateTime(2026, 12, 10, 0, 0, 0, DateTimeKind.Utc) : null,
        }).ExecuteCommand();

    /// <summary>逐行插入：SQLite 上批量插入的日期字面量格式和单行不同，日期边界的用例会比错。</summary>
    private void AddSale(string code, string date, int quantity, string branch = "1001", string supplier = "200") =>
        _db.Insertable(new ProductStoreDailySalesStatistic
        {
            Date = DateTime.Parse(date),
            BranchCode = branch,
            SupplierCode = supplier,
            ProductCode = code,
            TotalQuantity = quantity,
            TotalAmount = quantity * 2m,
            OrderCount = 1,
        }).ExecuteCommand();

    private async Task<PlanogramProductInsightsDto> GetAsync(string[] codes, string? from = null, string? to = null)
    {
        var response = await _insights.GetAsync(
            new PlanogramProductInsightsRequest { ProductCodes = codes.ToList(), SalesFrom = from, SalesTo = to }, default);
        Assert.True(response.Success, response.Message);
        return response.Data!;
    }

    private static Dictionary<string, PlanogramProductInsightItemDto> ByCode(PlanogramProductInsightsDto dto) =>
        dto.Items.ToDictionary(item => item.ProductCode, StringComparer.Ordinal);

    // ---------------------------------------------------------------- 供货状态

    [Theory]
    // 主档可用, 仓库（null = 没有仓库记录）, 有效的供货说明, 期望
    [InlineData(true, null, null, PlanogramSupplyStatus.Normal)]
    [InlineData(true, true, null, PlanogramSupplyStatus.Normal)]
    [InlineData(true, true, WarehouseProductSupplyPlans.WillRestock, PlanogramSupplyStatus.Normal)]
    [InlineData(true, false, null, PlanogramSupplyStatus.Delisted)]
    [InlineData(true, false, WarehouseProductSupplyPlans.Undecided, PlanogramSupplyStatus.Delisted)]
    [InlineData(true, false, WarehouseProductSupplyPlans.Seasonal, PlanogramSupplyStatus.Delisted)]
    [InlineData(true, false, WarehouseProductSupplyPlans.Discontinued, PlanogramSupplyStatus.Delisted)]
    [InlineData(true, false, WarehouseProductSupplyPlans.WillRestock, PlanogramSupplyStatus.OutOfStock)]
    [InlineData(false, true, null, PlanogramSupplyStatus.Delisted)]
    [InlineData(false, false, WarehouseProductSupplyPlans.WillRestock, PlanogramSupplyStatus.Delisted)]
    [InlineData(false, null, null, PlanogramSupplyStatus.Delisted)]
    public void 供货状态_口径(bool productAvailable, bool? warehouseActive, string? openPlan, string expected)
    {
        Assert.Equal(expected, PlanogramProductInsightService.ResolveSupplyStatus(productAvailable, warehouseActive, openPlan));
    }

    [Fact]
    public async Task 供货状态_仓库上架正常_下架标下架_登记会补货的标断货()
    {
        AddProduct("ON");
        AddWarehouse("ON", isActive: true);
        AddProduct("OFF");
        AddWarehouse("OFF", isActive: false);
        AddProduct("GONE");
        AddWarehouse("GONE", isActive: false);
        AddNotice("GONE", WarehouseProductSupplyPlans.Discontinued);
        AddProduct("SOON");
        AddWarehouse("SOON", isActive: false);
        AddNotice("SOON", WarehouseProductSupplyPlans.WillRestock);

        var items = ByCode(await GetAsync(new[] { "ON", "OFF", "GONE", "SOON" }));

        Assert.Equal(PlanogramSupplyStatus.Normal, items["ON"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Delisted, items["OFF"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Delisted, items["GONE"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.OutOfStock, items["SOON"].SupplyStatus);
        // 没给销量区间：只有状态，不查销量。
        Assert.All(items.Values, item => Assert.Null(item.SalesQuantity));
    }

    [Fact]
    public async Task 供货状态_只看还没关闭的那条说明()
    {
        // 上一次下架登记过「会补货」，恢复上架时已关闭；这次下架没登记说明：按下架算。
        AddProduct("A");
        AddWarehouse("A", isActive: false);
        AddNotice("A", WarehouseProductSupplyPlans.WillRestock, closed: true);
        // 以前登记的「不再供应」已关闭，这次下架登记的是「会补货」：按断货算。
        AddProduct("B");
        AddWarehouse("B", isActive: false);
        AddNotice("B", WarehouseProductSupplyPlans.Discontinued, closed: true);
        AddNotice("B", WarehouseProductSupplyPlans.WillRestock);
        // 反过来：以前的「会补货」已关闭，这次登记的是「不再供应」：按下架算。
        AddProduct("C");
        AddWarehouse("C", isActive: false);
        AddNotice("C", WarehouseProductSupplyPlans.WillRestock, closed: true);
        AddNotice("C", WarehouseProductSupplyPlans.Discontinued);

        var items = ByCode(await GetAsync(new[] { "A", "B", "C" }));

        Assert.Equal(PlanogramSupplyStatus.Delisted, items["A"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.OutOfStock, items["B"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Delisted, items["C"].SupplyStatus);
    }

    [Fact]
    public async Task 供货状态_没有仓库记录或仓库记录已删除的不标色_主档停用或删除的标下架()
    {
        AddProduct("LOCAL");
        AddProduct("WH-DELETED");
        AddWarehouse("WH-DELETED", isActive: false, isDeleted: true);
        AddProduct("DISABLED", isActive: false);
        AddWarehouse("DISABLED", isActive: true);
        AddProduct("REMOVED", isDeleted: true);

        var items = ByCode(await GetAsync(new[] { "LOCAL", "WH-DELETED", "DISABLED", "REMOVED" }));

        Assert.Equal(PlanogramSupplyStatus.Normal, items["LOCAL"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Normal, items["WH-DELETED"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Delisted, items["DISABLED"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Delisted, items["REMOVED"].SupplyStatus);
    }

    [Fact]
    public async Task 供货状态_不看库存数量_上架但库存为零的仍是正常()
    {
        // 新建的仓库商品库存默认写 0，没有人维护这个数：不能据此标断货。
        AddProduct("NEW");
        AddWarehouse("NEW", isActive: true, stock: 0);
        AddProduct("UNKNOWN");
        AddWarehouse("UNKNOWN", isActive: true, stock: null);

        var items = ByCode(await GetAsync(new[] { "NEW", "UNKNOWN" }));

        Assert.Equal(PlanogramSupplyStatus.Normal, items["NEW"].SupplyStatus);
        Assert.Equal(PlanogramSupplyStatus.Normal, items["UNKNOWN"].SupplyStatus);
    }

    [Fact]
    public async Task 主档里查不到的编码不返回_空值和重复被忽略()
    {
        AddProduct("P1");

        var dto = await GetAsync(new[] { "P1", "", "  ", "P1", "NOPE" }, "2026-01-01", "2026-01-31");

        var item = Assert.Single(dto.Items);
        Assert.Equal("P1", item.ProductCode);
        Assert.Equal(0, item.SalesQuantity);
    }

    [Fact]
    public async Task 编码里带引号或拼接语句_只当成普通文字_不会多查出别的商品()
    {
        // 商品编码来自请求体，会进到 IN (...) 里：带单引号的编码必须被转义，不能把后面的内容变成语句的一部分。
        AddProduct("P1");
        AddWarehouse("P1", isActive: false);
        AddSale("P1", "2026-01-10", 7);
        AddProduct("O'Neil");
        AddSale("O'Neil", "2026-01-10", 3);

        var dto = await GetAsync(
            new[] { "O'Neil", "x') OR 1=1 --", "'; DROP TABLE Product; --", "P9' OR ProductCode = 'P1" },
            "2026-01-01", "2026-01-31");

        var item = Assert.Single(dto.Items);
        Assert.Equal("O'Neil", item.ProductCode);
        Assert.Equal(PlanogramSupplyStatus.Normal, item.SupplyStatus);
        Assert.Equal(3, item.SalesQuantity);
        // 表还在，P1 没被带出来也没被改动
        var untouched = ByCode(await GetAsync(new[] { "P1" }, "2026-01-01", "2026-01-31"))["P1"];
        Assert.Equal(PlanogramSupplyStatus.Delisted, untouched.SupplyStatus);
        Assert.Equal(7, untouched.SalesQuantity);
    }

    [Fact]
    public async Task 没有商品编码时返回空列表_不报错()
    {
        var dto = await GetAsync(Array.Empty<string>(), "2026-01-01", "2026-01-31");

        Assert.Empty(dto.Items);
        Assert.Equal("2026-01-01", dto.SalesFrom);
        Assert.Equal("2026-01-31", dto.SalesTo);

        var missingBody = await _insights.GetAsync(new PlanogramProductInsightsRequest(), default);
        Assert.True(missingBody.Success, missingBody.Message);
        Assert.Empty(missingBody.Data!.Items);
        Assert.Null(missingBody.Data.SalesFrom);
    }

    // ---------------------------------------------------------------- 销量

    [Fact]
    public async Task 销量_全部门店和供应商的件数合计_退货已扣_没卖过是零()
    {
        AddProduct("P1");
        AddProduct("P2");
        AddProduct("P3");
        AddSale("P1", "2026-03-01", 5, branch: "1001");
        AddSale("P1", "2026-03-01", 7, branch: "1002");
        // 同一天同一分店的另一个供应商也是一行，要一起算。
        AddSale("P1", "2026-03-01", 2, branch: "1001", supplier: "250");
        AddSale("P1", "2026-06-15", 10);
        // 退货多于销售的那天是负数。
        AddSale("P2", "2026-04-02", -3);
        AddSale("P2", "2026-04-03", 1);

        var dto = await GetAsync(new[] { "P1", "P2", "P3" }, "2026-01-01", "2026-12-31");
        var items = ByCode(dto);

        Assert.Equal(24, items["P1"].SalesQuantity);
        Assert.Equal(-2, items["P2"].SalesQuantity);
        Assert.Equal(0, items["P3"].SalesQuantity);
        Assert.Equal(("2026-01-01", "2026-12-31"), (dto.SalesFrom, dto.SalesTo));
    }

    [Fact]
    public async Task 销量_区间含两端_区间外的不算_带时间的旧数据也算进当天()
    {
        AddProduct("P1");
        AddSale("P1", "2026-02-28", 100);          // 区间前一天
        AddSale("P1", "2026-03-01", 1);            // 开始日
        AddSale("P1", "2026-03-31", 2);            // 结束日
        AddSale("P1", "2026-03-31 18:30:00", 4, branch: "1002");   // 历史数据可能带时间部分
        AddSale("P1", "2026-04-01", 100);          // 区间后一天

        var items = ByCode(await GetAsync(new[] { "P1" }, "2026-03-01", "2026-03-31"));

        Assert.Equal(7, items["P1"].SalesQuantity);
    }

    [Fact]
    public async Task 销量_只算请求里的商品_超过一批也都查到()
    {
        // 600 个商品，跨过 500 一批的分批边界；第 1 个和第 600 个各有销量。
        var codes = Enumerable.Range(1, 600).Select(index => $"B{index:0000}").ToArray();
        foreach (var code in codes)
        {
            AddProduct(code);
        }

        AddProduct("OTHER");
        AddSale("B0001", "2026-05-01", 3);
        AddSale("B0600", "2026-05-02", 9);
        AddSale("OTHER", "2026-05-03", 50);

        var items = ByCode(await GetAsync(codes, "2026-05-01", "2026-05-31"));

        Assert.Equal(600, items.Count);
        Assert.Equal(3, items["B0001"].SalesQuantity);
        Assert.Equal(9, items["B0600"].SalesQuantity);
        Assert.Equal(0, items["B0300"].SalesQuantity);
        Assert.DoesNotContain("OTHER", items.Keys);
    }

    // ---------------------------------------------------------------- 入参校验

    [Theory]
    [InlineData("2026-01-01", null, "salesTo")]
    [InlineData(null, "2026-01-31", "salesFrom")]
    [InlineData("2026/01/01", "2026-01-31", "salesFrom")]
    [InlineData("2026-01-01", "31-01-2026", "salesTo")]
    [InlineData("2026-02-01", "2026-01-31", "salesTo")]
    // 2023-01-01 到 2026-01-01 是 1097 天，超过上限 1096 天
    [InlineData("2023-01-01", "2026-01-01", "salesTo")]
    public async Task 销量区间不合法_返回校验错误并指出字段(string? from, string? to, string field)
    {
        AddProduct("P1");

        var response = await _insights.GetAsync(
            new PlanogramProductInsightsRequest { ProductCodes = new List<string> { "P1" }, SalesFrom = from, SalesTo = to }, default);

        Assert.False(response.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, response.ErrorCode);
        var errors = Assert.IsType<List<PlanogramFieldError>>(response.Details);
        Assert.Contains(errors, error => error.Field == field);
    }

    [Fact]
    public async Task 销量区间_正好三年可以查()
    {
        AddProduct("P1");
        AddSale("P1", "2023-01-01", 1);
        AddSale("P1", "2025-12-31", 2);

        // 2023-01-01 到 2025-12-31 是 1096 天（含 2024 闰年）。
        var items = ByCode(await GetAsync(new[] { "P1" }, "2023-01-01", "2025-12-31"));

        Assert.Equal(3, items["P1"].SalesQuantity);
    }

    [Fact]
    public async Task 商品数量超过上限_返回校验错误()
    {
        var codes = Enumerable.Range(1, PlanogramProductInsightService.MaxProductCodes + 1).Select(index => $"X{index}").ToList();

        var response = await _insights.GetAsync(new PlanogramProductInsightsRequest { ProductCodes = codes }, default);

        Assert.False(response.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, response.ErrorCode);
        Assert.Contains(Assert.IsType<List<PlanogramFieldError>>(response.Details), error => error.Field == "productCodes");
    }

    // ---------------------------------------------------------------- 控制器与 JSON 契约

    public static IEnumerable<object[]> ControllerContract()
    {
        // 方法名, HTTP 方法, 路由模板, 权限策略
        yield return new object[] { nameof(PlanogramController.GetProductInsights), "POST", "product-insights", Permissions.Planogram.View };
    }

    [Theory]
    [MemberData(nameof(ControllerContract))]
    public void 控制器_价签附加信息的路由_HTTP方法_权限(string methodName, string verb, string template, string policy)
    {
        var method = typeof(PlanogramController).GetMethod(methodName)!;
        var http = Assert.Single(method.GetCustomAttributes<HttpMethodAttribute>(inherit: false));
        Assert.Equal((verb, template), (http.HttpMethods.Single(), http.Template));
        var authorize = Assert.Single(method.GetCustomAttributes<AuthorizeAttribute>(inherit: false));
        Assert.Equal(policy, authorize.Policy);
        Assert.Null(authorize.Roles);
    }

    [Fact]
    public void JSON契约_请求和响应的字段名与状态取值()
    {
        static string[] Keys(object value) =>
            JsonDocument.Parse(JsonSerializer.Serialize(value, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement
                .EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal).ToArray();

        Assert.Equal(new[] { "productCodes", "salesFrom", "salesTo" }, Keys(new PlanogramProductInsightsRequest()));
        Assert.Equal(new[] { "items", "salesFrom", "salesTo" }, Keys(new PlanogramProductInsightsDto()));
        Assert.Equal(new[] { "productCode", "salesQuantity", "supplyStatus" }, Keys(new PlanogramProductInsightItemDto()));
        // 页面按这三个字面量上色，改名要两边一起改。
        Assert.Equal(
            ("normal", "delisted", "outOfStock"),
            (PlanogramSupplyStatus.Normal, PlanogramSupplyStatus.Delisted, PlanogramSupplyStatus.OutOfStock));
    }
}
