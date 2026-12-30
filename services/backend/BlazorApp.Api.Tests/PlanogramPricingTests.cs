using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using AutoMapper;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Mappings.Profiles.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.Planogram;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 陈列图设计器的「定价现状」（SQLite 临时库，商品和分店都是虚构的）。
/// 前半部分直接造数，核对每个数字的口径；后半部分（联动）接上原入口真正的服务——仓库商品的行内改价、价格任务的建议折扣、
/// 商品等级——跑完再读定价现状。陈列图里的三个操作调用的就是这几个原接口，所以这些用例也是页面文案的依据：
/// 「同步会把自动定价的店一起改」「不同步时分店价不动」「建议折扣不会自动下发」这几句话，对应的行为一变，用例就会红。
/// </summary>
public sealed class PlanogramPricingTests : IDisposable
{
    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"hb-planogram-pricing-{Guid.NewGuid():N}.db");
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly PriceNotificationSummaryAccessor _summary = new();
    private readonly StorePriceUpdateTaskService _priceTasks;
    private readonly PlanogramProductPricingService _pricing;

    public PlanogramPricingTests()
    {
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            // 原入口的改价在一个事务里做完，连接不能每条语句后自动关。
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(
            typeof(Product),
            typeof(WarehouseProduct),
            typeof(DomesticProduct),
            typeof(DomesticSetProduct),
            typeof(ChinaSupplier),
            typeof(StoreMultiCodeProduct),
            typeof(Store),
            typeof(StoreRetailPrice),
            typeof(ProductGrade),
            typeof(WarehouseCategory),
            typeof(ProductSetCode),
            typeof(ProductHqSyncOutbox));
        // 修改记录表的主键是 long 自增，SQLite 上不能用 InitTables，手写建表（与其它测试同一份结构）。
        _db.Ado.ExecuteCommand(
            """
            CREATE TABLE WarehouseProductChangeHistory (
                Id INTEGER PRIMARY KEY AUTOINCREMENT,
                EventGuid TEXT NOT NULL,
                ProductCode TEXT NOT NULL,
                Action TEXT NOT NULL,
                Source TEXT NOT NULL,
                SourceReference TEXT NULL,
                BatchGuid TEXT NULL,
                ActorUserGuid TEXT NULL,
                ActorName TEXT NOT NULL,
                ActorType TEXT NOT NULL,
                OccurredAtUtc TEXT NOT NULL,
                ChangesJson TEXT NOT NULL
            )
            """);
        // 价格任务表和建议折扣表走它们自己的建表脚本。
        StorePriceUpdateTaskSchemaMigrator.EnsureAsync(_db, NullLogger.Instance).GetAwaiter().GetResult();

        _priceTasks = CreatePriceTaskService();
        _pricing = new PlanogramProductPricingService(_db, _priceTasks);
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteConnection.ClearAllPools();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ---------------------------------------------------------------- 数据

    private void AddProduct(string code, decimal? retail, bool isDeleted = false) =>
        _db.Insertable(new Product
        {
            UUID = "uuid-" + code,
            ProductCode = code,
            ItemNumber = "IT-" + code,
            ProductName = "商品 " + code,
            RetailPrice = retail,
            IsActive = true,
            IsDeleted = isDeleted,
        }).ExecuteCommand();

    private void AddWarehouse(string code, decimal? retail, bool isDeleted = false) =>
        _db.Insertable(new WarehouseProduct { ProductCode = code, OEMPrice = retail, IsActive = true, IsDeleted = isDeleted })
            .ExecuteCommand();

    private void AddStore(string storeCode, bool isActive = true, bool isDeleted = false) =>
        _db.Insertable(new Store
        {
            StoreGUID = "store-" + storeCode,
            StoreCode = storeCode,
            StoreName = "分店 " + storeCode,
            IsActive = isActive,
            IsDeleted = isDeleted,
        }).ExecuteCommand();

    private void AddStorePrice(
        string storeCode,
        string code,
        decimal? retail,
        decimal? discount = null,
        bool autoPricing = false,
        bool special = false,
        bool isDeleted = false) =>
        _db.Insertable(new StoreRetailPrice
        {
            UUID = $"price-{storeCode}-{code}-{Guid.NewGuid():N}",
            StoreCode = storeCode,
            ProductCode = code,
            StoreProductCode = storeCode + code,
            StoreRetailPriceValue = retail,
            DiscountRate = discount,
            IsActive = true,
            IsAutoPricing = autoPricing,
            IsSpecialProduct = special,
            IsDeleted = isDeleted,
        }).ExecuteCommand();

    private string AddGrade(string code, string grade, bool isDeleted = false)
    {
        var row = new ProductGrade { ProductCode = code, Grade = grade, IsDeleted = isDeleted };
        _db.Insertable(row).ExecuteCommand();
        return row.Id;
    }

    private void AddSuggestedDiscount(string code, decimal? rate) =>
        _db.Insertable(new ProductSuggestedDiscount { ProductCode = code, SuggestedDiscountRate = rate, UpdatedBy = "测试" })
            .ExecuteCommand();

    private void AddTask(string storeCode, string code, string kind, string status = StorePriceUpdateTaskStatuses.Pending) =>
        _db.Insertable(new StorePriceUpdateTask
        {
            StoreCode = storeCode,
            ProductCode = code,
            Kind = kind,
            Status = status,
            InitiatorName = "测试",
            InitiatorSource = "WarehouseProducts",
        }).ExecuteCommand();

    private async Task<PlanogramProductPricingDto> GetAsync(params string[] codes)
    {
        var response = await _pricing.GetAsync(new PlanogramProductPricingRequest { ProductCodes = codes.ToList() }, default);
        Assert.True(response.Success, response.Message);
        return response.Data!;
    }

    private async Task<PlanogramProductPricingItemDto> GetOneAsync(string code) =>
        Assert.Single((await GetAsync(code)).Items);

    private static (decimal? Price, int Stores)[] PriceGroups(PlanogramProductPricingItemDto item) =>
        item.Stores.PriceGroups.Select(group => (group.RetailPrice, group.StoreCount)).ToArray();

    private static (decimal Rate, int Stores)[] DiscountGroups(PlanogramProductPricingItemDto item) =>
        item.Stores.DiscountGroups.Select(group => (group.DiscountRate, group.StoreCount)).ToArray();

    // ---------------------------------------------------------------- 价格口径

    [Fact]
    public async Task 价格口径_价签是主档零售价_任务按仓库零售价比较_没有仓库记录就退回主档价()
    {
        // 批量修改只改仓库零售价、不改主档零售价，所以两个价会不一样：价签印 10，分店任务按 12 比。
        AddProduct("BOTH", 10m);
        AddWarehouse("BOTH", 12m);
        // 不归仓库供货的商品：没有仓库记录，不能在陈列图里改价。
        AddProduct("LOCAL", 8m);
        // 仓库记录已删除，等于没有。
        AddProduct("WH-DELETED", 7m);
        AddWarehouse("WH-DELETED", 9m, isDeleted: true);
        // 有仓库记录但没填零售价：能改价，目标价退回主档价。
        AddProduct("WH-EMPTY", 6m);
        AddWarehouse("WH-EMPTY", null);

        var items = (await GetAsync("BOTH", "LOCAL", "WH-DELETED", "WH-EMPTY")).Items.ToDictionary(item => item.ProductCode);

        Assert.Equal((10m, true, 12m, 12m), (items["BOTH"].ProductRetailPrice, items["BOTH"].HasWarehouseProduct,
            items["BOTH"].WarehouseRetailPrice, items["BOTH"].TargetRetailPrice));
        Assert.Equal((8m, false, null, 8m), (items["LOCAL"].ProductRetailPrice, items["LOCAL"].HasWarehouseProduct,
            items["LOCAL"].WarehouseRetailPrice, items["LOCAL"].TargetRetailPrice));
        Assert.Equal((7m, false, null, 7m), (items["WH-DELETED"].ProductRetailPrice, items["WH-DELETED"].HasWarehouseProduct,
            items["WH-DELETED"].WarehouseRetailPrice, items["WH-DELETED"].TargetRetailPrice));
        Assert.Equal((6m, true, null, 6m), (items["WH-EMPTY"].ProductRetailPrice, items["WH-EMPTY"].HasWarehouseProduct,
            items["WH-EMPTY"].WarehouseRetailPrice, items["WH-EMPTY"].TargetRetailPrice));
    }

    [Fact]
    public async Task 建议折扣_没设是空_零是明确无折扣()
    {
        AddProduct("UNSET", 10m);
        AddProduct("ZERO", 10m);
        AddSuggestedDiscount("ZERO", 0m);
        AddProduct("OFF20", 10m);
        AddSuggestedDiscount("OFF20", 0.2m);
        // 设过又清掉的：行还在，比例是空，也算没设。
        AddProduct("CLEARED", 10m);
        AddSuggestedDiscount("CLEARED", null);

        var items = (await GetAsync("UNSET", "ZERO", "OFF20", "CLEARED")).Items.ToDictionary(item => item.ProductCode);

        Assert.Null(items["UNSET"].SuggestedDiscountRate);
        Assert.Equal(0m, items["ZERO"].SuggestedDiscountRate);
        Assert.Equal(0.2m, items["OFF20"].SuggestedDiscountRate);
        Assert.Null(items["CLEARED"].SuggestedDiscountRate);
    }

    [Fact]
    public async Task 等级_返回字母和记录Id_没分级或等级已删除的为空()
    {
        AddProduct("GRADED", 10m);
        var gradeId = AddGrade("GRADED", "B");
        AddProduct("UNGRADED", 10m);
        AddProduct("REMOVED", 10m);
        AddGrade("REMOVED", "D", isDeleted: true);

        var items = (await GetAsync("GRADED", "UNGRADED", "REMOVED")).Items.ToDictionary(item => item.ProductCode);

        Assert.Equal(("B", gradeId), (items["GRADED"].Grade, items["GRADED"].GradeId));
        Assert.Equal((null, null), (items["UNGRADED"].Grade, items["UNGRADED"].GradeId));
        Assert.Equal((null, null), (items["REMOVED"].Grade, items["REMOVED"].GradeId));
    }

    // ---------------------------------------------------------------- 分店概况

    [Fact]
    public async Task 分店概况_只算启用未删除的分店和未删除的价格行()
    {
        AddProduct("P", 10m);
        AddStore("S1");
        AddStore("S2");
        AddStore("CLOSED", isActive: false);
        AddStore("GONE", isDeleted: true);
        AddStorePrice("S1", "P", 10m);
        AddStorePrice("S2", "P", 11m, isDeleted: true);
        AddStorePrice("CLOSED", "P", 9m);
        AddStorePrice("GONE", "P", 8m);

        var dto = await GetAsync("P");
        var item = Assert.Single(dto.Items);

        // 启用分店 2 家；其中只有 S1 有这个商品的有效价格行。
        Assert.Equal(2, dto.ActiveStoreCount);
        Assert.Equal(1, item.Stores.StoreCount);
        Assert.Equal(new (decimal?, int)[] { (10m, 1) }, PriceGroups(item));
        Assert.Equal((10m, 10m), (item.Stores.MinRetailPrice, item.Stores.MaxRetailPrice));
    }

    [Fact]
    public async Task 分店概况_自动定价_特殊商品_有折扣的店数()
    {
        AddProduct("P", 10m);
        foreach (var store in new[] { "S1", "S2", "S3", "S4", "S5" })
        {
            AddStore(store);
        }

        AddStorePrice("S1", "P", 10m, autoPricing: true);
        AddStorePrice("S2", "P", 10m, special: true);
        AddStorePrice("S3", "P", 10m, discount: 0.2m);
        // 折扣写成 0 和没写折扣是一回事：都不算有折扣。
        AddStorePrice("S4", "P", 10m, discount: 0m);
        AddStorePrice("S5", "P", 10m);

        var item = await GetOneAsync("P");

        Assert.Equal(5, item.Stores.StoreCount);
        Assert.Equal(1, item.Stores.AutoPricingStoreCount);
        Assert.Equal(1, item.Stores.SpecialStoreCount);
        Assert.Equal(1, item.Stores.DiscountedStoreCount);
        Assert.Equal(new[] { (0m, 4), (0.2m, 1) }, DiscountGroups(item));
        Assert.Equal(0, item.Stores.OtherDiscountStoreCount);
    }

    [Fact]
    public async Task 分店概况_价格分组_店数多的在前_金额按两位小数归并_没填价格的排最后()
    {
        AddProduct("P", 10m);
        foreach (var store in new[] { "S1", "S2", "S3", "S4", "S5", "S6", "S7" })
        {
            AddStore(store);
        }

        AddStorePrice("S1", "P", 9.99m);
        // 9.994 四舍五入后也是 9.99：和价格任务比较价格时一样，算同一个价。
        AddStorePrice("S2", "P", 9.994m);
        AddStorePrice("S3", "P", 9.99m);
        AddStorePrice("S4", "P", 12m);
        AddStorePrice("S5", "P", 12m);
        AddStorePrice("S6", "P", null);
        AddStorePrice("S7", "P", 5m);

        var item = await GetOneAsync("P");

        Assert.Equal(new (decimal?, int)[] { (9.99m, 3), (12m, 2), (5m, 1), (null, 1) }, PriceGroups(item));
        Assert.Equal(0, item.Stores.OtherPriceStoreCount);
        Assert.Equal((5m, 12m), (item.Stores.MinRetailPrice, item.Stores.MaxRetailPrice));
    }

    [Fact]
    public async Task 分店概况_超过六组的并进其它()
    {
        AddProduct("P", 10m);
        for (var index = 1; index <= 8; index++)
        {
            var store = $"S{index}";
            AddStore(store);
            // 8 家店 8 个价、8 个折扣，各不相同。
            AddStorePrice(store, "P", index, discount: index / 100m);
        }

        var item = await GetOneAsync("P");

        Assert.Equal(PlanogramProductPricingService.MaxGroups, item.Stores.PriceGroups.Count);
        Assert.Equal(new decimal?[] { 1m, 2m, 3m, 4m, 5m, 6m }, item.Stores.PriceGroups.Select(group => group.RetailPrice));
        Assert.Equal(2, item.Stores.OtherPriceStoreCount);
        Assert.Equal(PlanogramProductPricingService.MaxGroups, item.Stores.DiscountGroups.Count);
        Assert.Equal(2, item.Stores.OtherDiscountStoreCount);
        // 分组只是为了显示，最低 / 最高价按全部分店算。
        Assert.Equal((1m, 8m), (item.Stores.MinRetailPrice, item.Stores.MaxRetailPrice));
    }

    // ---------------------------------------------------------------- 未完成的价格任务

    [Fact]
    public async Task 未完成任务_按形态数店_只算启用分店里还没完成的()
    {
        AddProduct("P", 10m);
        AddProduct("OTHER", 10m);
        AddStore("S1");
        AddStore("S2");
        AddStore("S3");
        AddStore("CLOSED", isActive: false);
        AddTask("S1", "P", StorePriceUpdateTaskKinds.PriceUpdate);
        AddTask("S2", "P", StorePriceUpdateTaskKinds.LabelOnly);
        AddTask("S3", "P", StorePriceUpdateTaskKinds.LabelOnly);
        // 已完成、已撤销的不算；停用分店的不算；别的商品的不算。
        AddTask("S1", "P", StorePriceUpdateTaskKinds.LabelOnly, StorePriceUpdateTaskStatuses.Completed);
        AddTask("S2", "P", StorePriceUpdateTaskKinds.PriceUpdate, StorePriceUpdateTaskStatuses.Cancelled);
        AddTask("CLOSED", "P", StorePriceUpdateTaskKinds.PriceUpdate);
        AddTask("S1", "OTHER", StorePriceUpdateTaskKinds.PriceUpdate);

        var item = await GetOneAsync("P");

        Assert.Equal(1, item.PendingPriceUpdateStores);
        Assert.Equal(2, item.PendingLabelOnlyStores);
    }

    // ---------------------------------------------------------------- 入参与返回范围

    [Fact]
    public async Task 查不到或已删除的商品不返回_重复编码只算一次_顺序跟请求一致()
    {
        AddProduct("B", 2m);
        AddProduct("A", 1m);
        AddProduct("DELETED", 3m, isDeleted: true);
        AddStore("S1");

        var dto = await GetAsync("B", "MISSING", "A", "B", " ", "DELETED");

        Assert.Equal(new[] { "B", "A" }, dto.Items.Select(item => item.ProductCode));
        Assert.Equal(1, dto.ActiveStoreCount);
    }

    [Fact]
    public async Task 不给商品编码_只返回启用分店数()
    {
        AddStore("S1");
        AddStore("S2");

        var response = await _pricing.GetAsync(new PlanogramProductPricingRequest(), default);

        Assert.True(response.Success, response.Message);
        Assert.Equal(2, response.Data!.ActiveStoreCount);
        Assert.Empty(response.Data.Items);
    }

    [Fact]
    public async Task 商品数量超过上限_返回校验错误()
    {
        var codes = Enumerable.Range(1, PlanogramProductPricingService.MaxProductCodes + 1).Select(index => $"X{index}").ToList();

        var response = await _pricing.GetAsync(new PlanogramProductPricingRequest { ProductCodes = codes }, default);

        Assert.False(response.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, response.ErrorCode);
        Assert.Contains(Assert.IsType<List<PlanogramFieldError>>(response.Details), error => error.Field == "productCodes");
    }

    [Fact]
    public async Task 只读_整个查询不发任何写入语句()
    {
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        AddGrade("P", "A");
        AddSuggestedDiscount("P", 0.1m);
        AddStore("S1");
        AddStorePrice("S1", "P", 9m);
        AddTask("S1", "P", StorePriceUpdateTaskKinds.PriceUpdate);

        // 记下这次查询实际发出的每一条 SQL：定价现状只许读，写入必须走原入口。
        var statements = new List<string>();
        _db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);
        try
        {
            Assert.Single((await GetAsync("P")).Items);
        }
        finally
        {
            _db.Aop.OnLogExecuting = null;
        }

        Assert.NotEmpty(statements);
        var writes = new[] { "INSERT", "UPDATE", "DELETE", "REPLACE", "CREATE", "ALTER", "DROP", "TRUNCATE", "MERGE" };
        Assert.All(statements, sql =>
        {
            var head = sql.TrimStart().Split(new[] { ' ', '\r', '\n', '\t' }, 2)[0].ToUpperInvariant();
            Assert.DoesNotContain(head, writes);
        });
    }

    // ---------------------------------------------------------------- 联动：走原入口的服务之后再读

    [Fact]
    public async Task 联动_原入口改价_默认同步并生成任务_启用分店全改成新价_连自动定价的店也改_各店收到待换标签()
    {
        SeedLinkedProduct();

        var result = await CreateWarehouseService().PatchAsync("P", new WarehouseProductPatchDto { OEMPrice = 12m }, "陈静");
        Assert.True(result?.Success, result?.Message);

        var item = await GetOneAsync("P");
        // 价签（主档价）和仓库价一起变成新价。
        Assert.Equal((12m, 12m, 12m), (item.ProductRetailPrice, item.WarehouseRetailPrice, item.TargetRetailPrice));
        // 4 家启用分店全部是 12：原价 10 的、原价 9 的、自动定价的，还有原来没有价格行、这次补建的 S4。
        Assert.Equal(4, item.Stores.StoreCount);
        Assert.Equal(new (decimal?, int)[] { (12m, 4) }, PriceGroups(item));
        // 价格已经直接改好，分店要做的只是换标签：价格变了的 3 家各一条；新补建的 S4 之前没有标签，不用换。
        Assert.Equal(0, item.PendingPriceUpdateStores);
        Assert.Equal(3, item.PendingLabelOnlyStores);
        // 停用的分店不动。
        Assert.Equal(10m, StorePrice("CLOSED"));
    }

    [Fact]
    public async Task 联动_原入口改价_不同步只生成任务_分店价不动_价格不同的店收到改价格_自动定价的店不收()
    {
        SeedLinkedProduct();

        var result = await CreateWarehouseService().PatchAsync(
            "P", new WarehouseProductPatchDto { OEMPrice = 12m, SyncStoreRetailPrices = false, GenerateTasks = true }, "陈静");
        Assert.True(result?.Success, result?.Message);

        var item = await GetOneAsync("P");
        Assert.Equal((12m, 12m, 12m), (item.ProductRetailPrice, item.WarehouseRetailPrice, item.TargetRetailPrice));
        // 分店价原样：10 的两家（其中一家自动定价）、9 的一家；没有价格行的 S4 也不补建。
        Assert.Equal(3, item.Stores.StoreCount);
        Assert.Equal(new (decimal?, int)[] { (10m, 2), (9m, 1) }, PriceGroups(item));
        // S1（10）和 S2（9）与新价不同，各收到一条「改价格」；S3 自动定价，不比较零售价，不收任务。
        Assert.Equal(2, item.PendingPriceUpdateStores);
        Assert.Equal(0, item.PendingLabelOnlyStores);
    }

    [Fact]
    public async Task 联动_原入口改价_两个开关都不勾_只改仓库价和主档价_分店价不动也没有任务()
    {
        SeedLinkedProduct();

        var result = await CreateWarehouseService().PatchAsync(
            "P", new WarehouseProductPatchDto { OEMPrice = 12m, SyncStoreRetailPrices = false, GenerateTasks = false }, "陈静");
        Assert.True(result?.Success, result?.Message);

        var item = await GetOneAsync("P");
        Assert.Equal((12m, 12m), (item.ProductRetailPrice, item.WarehouseRetailPrice));
        Assert.Equal(new (decimal?, int)[] { (10m, 2), (9m, 1) }, PriceGroups(item));
        Assert.Equal((0, 0), (item.PendingPriceUpdateStores, item.PendingLabelOnlyStores));
    }

    [Fact]
    public async Task 联动_原入口改价_特殊商品的分店_勾同步时价格照样被改但不发任务_不勾同步时价格不动也不发任务()
    {
        // 页面上那句「勾了同步会把特殊商品的店也改成新价，而且不给它们发任务」的依据。
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        AddStore("S1");
        AddStore("SPECIAL");
        AddStorePrice("S1", "P", 10m);
        AddStorePrice("SPECIAL", "P", 7m, special: true);

        var synced = await CreateWarehouseService().PatchAsync("P", new WarehouseProductPatchDto { OEMPrice = 12m }, "陈静");
        Assert.True(synced?.Success, synced?.Message);

        var afterSync = await GetOneAsync("P");
        // 特殊商品那家店自己定的 7 元也被改成了 12。
        Assert.Equal(12m, StorePrice("SPECIAL"));
        Assert.Equal(new (decimal?, int)[] { (12m, 2) }, PriceGroups(afterSync));
        Assert.Equal(1, afterSync.Stores.SpecialStoreCount);
        // 任务只有 S1 一条「待换标签」：特殊商品的店不发任务。
        Assert.Equal((0, 1), (afterSync.PendingPriceUpdateStores, afterSync.PendingLabelOnlyStores));

        // 把那家店改回它自己的价，再改一次价、这次不勾同步：它的价格不动，也不发任务。
        _db.Updateable<StoreRetailPrice>()
            .SetColumns(row => row.StoreRetailPriceValue == 7m)
            .Where(row => row.StoreCode == "SPECIAL" && row.ProductCode == "P")
            .ExecuteCommand();
        var notSynced = await CreateWarehouseService().PatchAsync(
            "P", new WarehouseProductPatchDto { OEMPrice = 15m, SyncStoreRetailPrices = false, GenerateTasks = true }, "陈静");
        Assert.True(notSynced?.Success, notSynced?.Message);

        var afterNoSync = await GetOneAsync("P");
        Assert.Equal(7m, StorePrice("SPECIAL"));
        Assert.Equal(12m, StorePrice("S1"));
        // S1 的价（12）和新价（15）不同，收到「改价格」；特殊商品的店没有任务。
        Assert.Equal(1, afterNoSync.PendingPriceUpdateStores);
    }

    [Fact]
    public async Task 联动_原入口设建议折扣_分店折扣不会自动变_折扣不同的店收到改价格_特殊商品的店不收()
    {
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        AddStore("S1");
        AddStore("S2");
        AddStore("S3");
        AddStorePrice("S1", "P", 10m);
        AddStorePrice("S2", "P", 10m, discount: 0.2m);
        AddStorePrice("S3", "P", 10m, special: true);

        var changed = await _priceTasks.SetSuggestedDiscountsWithHistoryAsync(new[] { "P" }, 0.2m, "陈静", "WarehouseProducts");
        Assert.Equal(1, changed);

        var item = await GetOneAsync("P");
        Assert.Equal(0.2m, item.SuggestedDiscountRate);
        // 建议折扣只是目标：三家店自己的折扣一个都没变。
        Assert.Equal(new[] { (0m, 2), (0.2m, 1) }, DiscountGroups(item));
        Assert.Equal(1, item.Stores.DiscountedStoreCount);
        // 只有 S1 要改（S2 本来就是 8 折，S3 是特殊商品不发任务）。
        Assert.Equal(1, item.PendingPriceUpdateStores);
        Assert.Equal(0, item.PendingLabelOnlyStores);

        // 清除建议折扣（不再比较分店折扣）：刚才那条任务跟着撤销。
        await _priceTasks.SetSuggestedDiscountsWithHistoryAsync(new[] { "P" }, null, "陈静", "WarehouseProducts");
        var cleared = await GetOneAsync("P");
        Assert.Null(cleared.SuggestedDiscountRate);
        Assert.Equal(0, cleared.PendingPriceUpdateStores);
    }

    [Fact]
    public async Task 联动_原入口改等级和清除等级_读到的等级跟着变_记录Id就是清除时要用的那个()
    {
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        var grades = CreateGradeService();

        var created = await grades.CreateOrUpdateProductGradeAsync(new CreateProductGradeDto { ProductCode = "P", Grade = "C" });
        Assert.True(created.Success, created.Message);
        var graded = await GetOneAsync("P");
        Assert.Equal("C", graded.Grade);
        Assert.False(string.IsNullOrEmpty(graded.GradeId));

        // 再改一次是更新同一条记录，Id 不变。
        var updated = await grades.CreateOrUpdateProductGradeAsync(new CreateProductGradeDto { ProductCode = "P", Grade = "A" });
        Assert.True(updated.Success, updated.Message);
        var regraded = await GetOneAsync("P");
        Assert.Equal(("A", graded.GradeId), (regraded.Grade, regraded.GradeId));

        // 改回「未分级」= 按这个 Id 删除。
        var deleted = await grades.DeleteProductGradeAsync(regraded.GradeId!);
        Assert.True(deleted.Success, deleted.Message);
        var ungraded = await GetOneAsync("P");
        Assert.Equal((null, null), (ungraded.Grade, ungraded.GradeId));
    }

    // ---------------------------------------------------------------- 审计来源：从陈列图里改的记成 Planogram

    [Fact]
    public async Task 来源_陈列图改价_只生成任务_修改记录和改价格任务的来源都是陈列图()
    {
        SeedLinkedProduct();

        // 陈列图弹窗的默认做法：不同步分店价、生成任务，请求里带上来源。
        var result = await CreateWarehouseService().PatchAsync(
            "P",
            new WarehouseProductPatchDto
            {
                OEMPrice = 12m,
                SyncStoreRetailPrices = false,
                GenerateTasks = true,
                Source = WarehouseProductPatchDto.PlanogramSource,
            },
            "陈静");
        Assert.True(result?.Success, result?.Message);

        Assert.Equal(new[] { "Planogram" }, HistorySources());
        // S1、S2 各一条「改价格」：分店在员工 App 里看到的来源是陈列图，发起人是操作人。
        Assert.Equal(
            new[]
            {
                ("S1", StorePriceUpdateTaskKinds.PriceUpdate, "Planogram", "陈静"),
                ("S2", StorePriceUpdateTaskKinds.PriceUpdate, "Planogram", "陈静"),
            },
            TaskInitiators());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("MobileWarehouse")]
    [InlineData("随手写的")]
    public async Task 来源_改价不带来源或不在名单里_仍然记成仓库商品页(string? source)
    {
        SeedLinkedProduct();

        var result = await CreateWarehouseService().PatchAsync(
            "P",
            new WarehouseProductPatchDto { OEMPrice = 12m, SyncStoreRetailPrices = false, GenerateTasks = true, Source = source },
            "陈静");
        Assert.True(result?.Success, result?.Message);

        Assert.Equal(new[] { "WarehouseProducts" }, HistorySources());
        var tasks = TaskInitiators();
        Assert.Equal(2, tasks.Length);
        Assert.All(tasks, task => Assert.Equal("WarehouseProducts", task.Source));
    }

    [Fact]
    public async Task 来源_陈列图改价并同步分店价_修改记录是陈列图_待换标签任务沿用仓库下发()
    {
        SeedLinkedProduct();

        var result = await CreateWarehouseService().PatchAsync(
            "P",
            new WarehouseProductPatchDto { OEMPrice = 12m, Source = WarehouseProductPatchDto.PlanogramSource },
            "陈静");
        Assert.True(result?.Success, result?.Message);

        Assert.Equal(new[] { "Planogram" }, HistorySources());
        // 勾了同步时分店价是仓库直接下发的：「待换标签」任务的来源沿用原入口的「仓库下发」，这一处没有改。
        Assert.Equal(
            new[]
            {
                ("S1", StorePriceUpdateTaskKinds.LabelOnly, "WarehouseAutoSync", "陈静"),
                ("S2", StorePriceUpdateTaskKinds.LabelOnly, "WarehouseAutoSync", "陈静"),
                ("S3", StorePriceUpdateTaskKinds.LabelOnly, "WarehouseAutoSync", "陈静"),
            },
            TaskInitiators());
    }

    [Fact]
    public async Task 来源_陈列图设建议折扣_修改记录和改价格任务的来源都是陈列图()
    {
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        AddStore("S1");
        AddStorePrice("S1", "P", 10m);

        // 建议折扣接口本来就带来源参数，陈列图传的是 Planogram。
        var changed = await _priceTasks.SetSuggestedDiscountsWithHistoryAsync(
            new[] { "P" }, 0.2m, "陈静", WarehouseProductPatchDto.PlanogramSource);
        Assert.Equal(1, changed);

        Assert.Equal(new[] { "Planogram" }, HistorySources());
        Assert.Equal(new[] { ("S1", StorePriceUpdateTaskKinds.PriceUpdate, "Planogram", "陈静") }, TaskInitiators());
    }

    [Theory]
    [InlineData("Planogram", "Planogram")]
    [InlineData(" planogram ", "Planogram")]
    [InlineData(null, "WarehouseProducts")]
    [InlineData("", "WarehouseProducts")]
    [InlineData("WarehouseProducts", "WarehouseProducts")]
    [InlineData("MobileWarehouse", "WarehouseProducts")]
    [InlineData("Planogram2", "WarehouseProducts")]
    public void 来源_改价请求只认名单里的来源代码(string? source, string expected) =>
        Assert.Equal(expected, WarehouseProductPatchDto.ResolveSource(source));

    [Fact]
    public void 来源_改价请求体里的Source能绑到请求对象上_不影响原有校验()
    {
        // Web 发出的请求体就是这个样子：字段名首字母大写，和另外三个字段一样。
        var dto = JsonSerializer.Deserialize<WarehouseProductPatchDto>(
            """{"OEMPrice":3.49,"SyncStoreRetailPrices":false,"GenerateTasks":true,"Source":"Planogram"}""",
            new JsonSerializerOptions(JsonSerializerDefaults.Web))!;

        Assert.Equal((3.49m, false, true), (dto.OEMPrice, dto.SyncStoreRetailPrices, dto.GenerateTasks));
        Assert.Equal("Planogram", dto.Source);
        // 来源不算「更新字段」：仍然是只带一个价格字段的合法请求。
        Assert.Null(WarehouseProductPatchDto.Validate(dto));
    }

    /// <summary>商品 P 的修改记录里出现过的来源（去重）。</summary>
    private string[] HistorySources() =>
        _db.Ado.SqlQuery<string>("SELECT Source FROM WarehouseProductChangeHistory WHERE ProductCode = 'P' ORDER BY Id")
            .Distinct()
            .ToArray();

    /// <summary>商品 P 的价格任务：分店、形态、发起来源、发起人（按分店排序）。</summary>
    private (string Store, string Kind, string Source, string Name)[] TaskInitiators() =>
        _db.Queryable<StorePriceUpdateTask>()
            .Where(task => task.ProductCode == "P")
            .ToList()
            .OrderBy(task => task.StoreCode, StringComparer.Ordinal)
            .Select(task => (task.StoreCode, task.Kind, task.InitiatorSource, task.InitiatorName))
            .ToArray();

    /// <summary>
    /// 联动用例的商品：主档价和仓库价都是 10。启用分店 4 家——S1 卖 10，S2 卖 9，S3 卖 10 且是自动定价，S4 还没有这个商品的价格行；
    /// 另有一家停用的分店卖 10。
    /// </summary>
    private void SeedLinkedProduct()
    {
        AddProduct("P", 10m);
        AddWarehouse("P", 10m);
        AddStore("S1");
        AddStore("S2");
        AddStore("S3");
        AddStore("S4");
        AddStore("CLOSED", isActive: false);
        AddStorePrice("S1", "P", 10m);
        AddStorePrice("S2", "P", 9m);
        AddStorePrice("S3", "P", 10m, autoPricing: true);
        AddStorePrice("CLOSED", "P", 10m);
    }

    private decimal? StorePrice(string storeCode) =>
        _db.Queryable<StoreRetailPrice>()
            .Where(row => row.StoreCode == storeCode && row.ProductCode == "P" && row.IsDeleted == false)
            .Select(row => row.StoreRetailPriceValue)
            .First();

    // ---------------------------------------------------------------- 原入口的真实服务

    /// <summary>价格任务服务（真实实现）。它通过容器延迟取修改记录服务，这里照生产的接法连回同一个实例。</summary>
    private StorePriceUpdateTaskService CreatePriceTaskService()
    {
        var provider = new Mock<IServiceProvider>();
        StorePriceUpdateTaskService? service = null;
        provider
            .Setup(p => p.GetService(typeof(IWarehouseProductChangeHistoryService)))
            .Returns(() => CreateChangeHistoryService(service!));
        service = new StorePriceUpdateTaskService(
            CreateContext(),
            NullLogger<StorePriceUpdateTaskService>.Instance,
            new ConfigurationBuilder().Build(),
            _summary,
            provider.Object);
        return service;
    }

    private WarehouseProductChangeHistoryService CreateChangeHistoryService(IStorePriceUpdateTaskService priceTasks) =>
        new(
            CreateContext(),
            NullLogger<WarehouseProductChangeHistoryService>.Instance,
            Mock.Of<ICurrentUserService>(),
            priceTasks);

    /// <summary>仓库商品服务（真实实现）：陈列图改价调用的 PATCH 接口背后就是它的 PatchAsync。</summary>
    private ProductWarehouseReactService CreateWarehouseService()
    {
        var configuration = new ConfigurationBuilder().Build();
        var context = CreateContext();
        return new ProductWarehouseReactService(
            context,
            CreateHqContext(),
            NullLogger<ProductWarehouseReactService>.Instance,
            configuration,
            new ItemBarcodeService(context, NullLogger<ItemBarcodeService>.Instance, configuration),
            Mock.Of<IMapper>(),
            Mock.Of<IDataSyncFullService>(),
            CreateChangeHistoryService(_priceTasks),
            priceTaskService: _priceTasks);
    }

    /// <summary>商品等级服务（真实实现）：陈列图改等级调用的就是它。</summary>
    private ProductGradeReactService CreateGradeService() =>
        new(
            CreateContext(),
            CreateHqContext(),
            new MapperConfiguration(cfg => cfg.AddProfile<ReactProductGradeProfile>(), NullLoggerFactory.Instance).CreateMapper(),
            NullLogger<ProductGradeReactService>.Instance,
            WarehouseProductChangeHistoryTestDouble.CreateNoop(),
            Mock.Of<ICurrentUserService>());

    private SqlSugarContext CreateContext()
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, _db);
        return context;
    }

    private static HqSqlSugarContext CreateHqContext()
    {
        var context = (HqSqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(HqSqlSugarContext));
        typeof(HqSqlSugarContext).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, new Mock<ISqlSugarClient>().Object);
        return context;
    }

    // ---------------------------------------------------------------- 控制器与 JSON 契约

    /// <summary>登记进陈列图控制器的总清单（PlanogramTests 里把各文件的清单拼起来，和控制器上实际的动作逐个比对）。</summary>
    public static IEnumerable<object[]> ControllerContract()
    {
        // 方法名, HTTP 方法, 路由模板, 权限策略
        yield return new object[] { nameof(PlanogramController.GetProductPricing), "POST", "product-pricing", Permissions.Planogram.View };
    }

    [Theory]
    [MemberData(nameof(ControllerContract))]
    public void 控制器_定价现状是只读的POST_权限是陈列图查看_不按角色(string methodName, string verb, string template, string policy)
    {
        var method = typeof(PlanogramController).GetMethod(methodName)!;
        var http = Assert.Single(method.GetCustomAttributes<HttpMethodAttribute>(inherit: false));
        Assert.Equal((verb, template), (http.HttpMethods.Single(), http.Template));
        var authorize = Assert.Single(method.GetCustomAttributes<AuthorizeAttribute>(inherit: false));
        Assert.Equal(policy, authorize.Policy);
        Assert.Null(authorize.Roles);
    }

    [Fact]
    public void 控制器_陈列图没有改价打折改等级的写接口_修改只能走原入口()
    {
        // 陈列图里的三个操作直接调用仓库商品、价格任务、商品等级各自的接口。
        // 以后如果有人想在这个控制器上加一条「顺手」的写路径，这条用例提醒他：那样权限和审计就和原入口分叉了。
        var routes = typeof(PlanogramController).GetMethods(BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)
            .SelectMany(method => method.GetCustomAttributes<HttpMethodAttribute>(inherit: false))
            .Select(http => http.Template ?? string.Empty)
            .ToList();

        Assert.Contains("product-pricing", routes);
        Assert.DoesNotContain(routes, route =>
            route.Contains("price", StringComparison.OrdinalIgnoreCase) && route != "product-pricing"
            || route.Contains("discount", StringComparison.OrdinalIgnoreCase)
            || route.Contains("grade", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void JSON契约_请求和响应的字段名()
    {
        static string[] Keys(object value) =>
            JsonDocument.Parse(JsonSerializer.Serialize(value, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement
                .EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal).ToArray();

        Assert.Equal(new[] { "productCodes" }, Keys(new PlanogramProductPricingRequest()));
        Assert.Equal(new[] { "activeStoreCount", "items" }, Keys(new PlanogramProductPricingDto()));
        Assert.Equal(
            new[]
            {
                "grade", "gradeId", "hasWarehouseProduct", "pendingLabelOnlyStores", "pendingPriceUpdateStores", "productCode",
                "productRetailPrice", "stores", "suggestedDiscountRate", "targetRetailPrice", "warehouseRetailPrice",
            },
            Keys(new PlanogramProductPricingItemDto()));
        Assert.Equal(
            new[]
            {
                "autoPricingStoreCount", "discountGroups", "discountedStoreCount", "maxRetailPrice", "minRetailPrice",
                "otherDiscountStoreCount", "otherPriceStoreCount", "priceGroups", "specialStoreCount", "storeCount",
            },
            Keys(new PlanogramStorePriceSummaryDto()));
        Assert.Equal(new[] { "retailPrice", "storeCount" }, Keys(new PlanogramStorePriceGroupDto()));
        Assert.Equal(new[] { "discountRate", "storeCount" }, Keys(new PlanogramStoreDiscountGroupDto()));
    }
}
