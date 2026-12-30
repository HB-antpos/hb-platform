using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 商品管理「同步到分店」两种模式与价格任务：
/// 直接改价 → 价格变了的分店收「待换标签」；通知分店改价 → 价格不同的分店收「需改价」；
/// 未选中的分店不动、不发任务；分店没有记录照旧新建、不发任务；特殊商品默认跳过。
/// 每个场景都先跑预览，核对「预览数 = 提交后的数」。
/// </summary>
public sealed class ProductStoreSyncPriceTaskTests : IDisposable
{
    private const string ProductCode = "P001";
    private const string Actor = "tester";
    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;
    private readonly PriceNotificationSummaryAccessor _summary = new();

    // 1001 旧价待改；1002 已是新价；1003 特殊商品；1004 未选中；1005 没有记录；1006 零售价为空。
    private static readonly List<string> SelectedStores = ["1001", "1002", "1003", "1005", "1006"];

    public ProductStoreSyncPriceTaskTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = _connection.ConnectionString,
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = false,
                InitKeyType = InitKeyType.Attribute,
            }
        );
        _db.CodeFirst.InitTables(
            typeof(Product),
            typeof(WarehouseProduct),
            typeof(Store),
            typeof(StoreRetailPrice),
            typeof(ProductSetCode),
            typeof(StoreMultiCodeProduct)
        );
        StorePriceUpdateTaskSchemaMigrator.EnsureAsync(_db, NullLogger.Instance).GetAwaiter().GetResult();

        _db.Insertable(new Product
        {
            UUID = "UUID-P001",
            ProductCode = ProductCode,
            ProductName = "收纳篮",
            ItemNumber = "XP0000168",
            PurchasePrice = 6.2m,
            RetailPrice = 15.5m,
            IsAutoPricing = false,
            IsDeleted = false,
        }).ExecuteCommand();
        _db.Insertable(new WarehouseProduct { ProductCode = ProductCode, OEMPrice = 15.5m, ImportPrice = 3m })
            .ExecuteCommand();

        foreach (var store in new[] { "1001", "1002", "1003", "1004", "1005", "1006" })
        {
            _db.Insertable(new Store { StoreCode = store, StoreName = $"分店{store}", IsActive = true }).ExecuteCommand();
        }

        InsertStorePrice("1001", retail: 12.99m, purchase: 5.8m);
        InsertStorePrice("1002", retail: 15.5m, purchase: 6.2m);
        InsertStorePrice("1003", retail: 13.5m, purchase: 6m, special: true);
        InsertStorePrice("1004", retail: 14.99m, purchase: 6m);
        InsertStorePrice("1006", retail: null, purchase: 6.2m);
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteConnection.ClearAllPools();
        if (File.Exists(_dbPath))
        {
            File.Delete(_dbPath);
        }
    }

    [Fact]
    public async Task 直接改价_价格变了的选中分店收到待换标签_未选中和特殊商品不动()
    {
        var request = NewRequest(ProductStoreSyncModes.DirectUpdate, "purchasePrice", "retailPrice");
        var preview = await PreviewAsync(request);

        var response = await CreateService().SyncProductsToStoresAsync(NewRequest(ProductStoreSyncModes.DirectUpdate, "purchasePrice", "retailPrice"));

        Assert.True(response.Success, response.Message);
        var result = response.Data!;
        Assert.Equal(15.5m, await StoreRetailAsync("1001"));
        Assert.Equal(6.2m, await StorePurchaseAsync("1001"));
        Assert.Equal(15.5m, await StoreRetailAsync("1006"));
        Assert.Equal(13.5m, await StoreRetailAsync("1003")); // 特殊商品整条跳过
        Assert.Equal(14.99m, await StoreRetailAsync("1004")); // 未选中不动
        Assert.Equal(15.5m, await StoreRetailAsync("1005")); // 没有记录：照旧新建
        Assert.Equal(Actor, (await StoreRowAsync("1001")).UpdatedBy);
        Assert.Equal(1, result.SkippedSpecialCount);
        Assert.Equal(1, result.StoreRetailPriceCreatedCount);

        var tasks = await _db.Queryable<StorePriceUpdateTask>().ToListAsync();
        Assert.Equal(["1001", "1006"], tasks.Select(t => t.StoreCode).OrderBy(code => code));
        Assert.All(tasks, task =>
        {
            Assert.Equal(StorePriceUpdateTaskKinds.LabelOnly, task.Kind);
            Assert.Equal(ProductStoreSyncService.PriceTaskSource, task.InitiatorSource);
            Assert.Equal(Actor, task.InitiatorName);
            Assert.Equal("job:test", task.InitiatorReference);
        });
        Assert.Equal(12.99m, tasks.Single(t => t.StoreCode == "1001").ShelfRetailPrice);

        var summary = Assert.IsType<SyncProductsToStoresPriceTaskSummary>(result.PriceTasks);
        Assert.Equal(2, summary.LabelOnlyCreated);
        Assert.Equal(0, summary.PriceUpdateCreated);
        Assert.Equal(["1001", "1006"], summary.LabelOnlyStoreCodes.OrderBy(code => code));

        // 预览数 = 提交后的数。
        Assert.Equal(2, preview.LabelOnlyCount);
        Assert.Equal(0, preview.PriceUpdateCount);
        Assert.Equal(1, preview.UnchangedCount);
        Assert.Equal(1, preview.CreatedCount);
        Assert.Equal(1, preview.SkippedSpecialCount);
        Assert.Equal(2, preview.RetailChangedStoreCount);
        Assert.True(preview.PriceTasksAvailable);
        var row1001 = preview.Rows.Single(row => row.StoreCode == "1001");
        Assert.Equal(12.99m, row1001.RetailPriceBefore);
        Assert.Equal(15.5m, row1001.RetailPriceAfter);
        Assert.Equal("XP0000168", row1001.ItemNumber);
    }

    [Fact]
    public async Task 通知分店改价_零售价不写_价格不同的选中分店收到需改价_进货价照写()
    {
        var preview = await PreviewAsync(NewRequest(ProductStoreSyncModes.NotifyStores, "purchasePrice", "retailPrice"));

        var response = await CreateService().SyncProductsToStoresAsync(NewRequest(ProductStoreSyncModes.NotifyStores, "purchasePrice", "retailPrice"));

        Assert.True(response.Success, response.Message);
        Assert.Equal(12.99m, await StoreRetailAsync("1001"));
        Assert.Equal(6.2m, await StorePurchaseAsync("1001"));
        Assert.Null(await StoreRetailAsync("1006"));
        Assert.Equal(15.5m, await StoreRetailAsync("1005")); // 新建记录带零售价，不发任务

        var tasks = await _db.Queryable<StorePriceUpdateTask>().ToListAsync();
        Assert.Equal(["1001", "1006"], tasks.Select(t => t.StoreCode).OrderBy(code => code));
        Assert.All(tasks, task =>
        {
            Assert.Equal(StorePriceUpdateTaskKinds.PriceUpdate, task.Kind);
            Assert.Equal(15.5m, task.TargetRetailPrice);
        });
        Assert.DoesNotContain(tasks, task => task.StoreCode == "1004");

        var summary = response.Data!.PriceTasks!;
        Assert.Equal(2, summary.PriceUpdateCreated);
        Assert.Equal(0, summary.LabelOnlyCreated);
        Assert.Equal(2, preview.PriceUpdateCount);
        Assert.Equal(0, preview.LabelOnlyCount);
        Assert.Equal(1, preview.CreatedCount);
        Assert.Equal(1, preview.SkippedSpecialCount);
        Assert.Equal(0, preview.RetailChangedStoreCount);
    }

    [Fact]
    public async Task 直接改价_已有需改价任务转为待换标签()
    {
        await _db.Insertable(new StorePriceUpdateTask
        {
            StoreCode = "1001",
            ProductCode = ProductCode,
            Status = StorePriceUpdateTaskStatuses.Pending,
            Kind = StorePriceUpdateTaskKinds.PriceUpdate,
            ShelfRetailPrice = 12.99m,
            ShelfDiscountRate = 0m,
            TargetRetailPrice = 15.5m,
            StoreRetailPrice = 12.99m,
            StoreDiscountRate = 0m,
            InitiatorName = "仓库",
            InitiatorSource = "WarehouseEdit",
            InitiatedAtUtc = DateTime.UtcNow,
            ChangeCount = 1,
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow,
        }).ExecuteCommandAsync();

        var preview = await PreviewAsync(NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice"));
        var response = await CreateService().SyncProductsToStoresAsync(NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice"));

        Assert.True(response.Success, response.Message);
        var task = await _db.Queryable<StorePriceUpdateTask>().SingleAsync(t => t.StoreCode == "1001");
        Assert.Equal(StorePriceUpdateTaskStatuses.Pending, task.Status);
        Assert.Equal(StorePriceUpdateTaskKinds.LabelOnly, task.Kind);
        Assert.Equal(12.99m, task.ShelfRetailPrice);

        var summary = response.Data!.PriceTasks!;
        Assert.Equal(1, summary.Refreshed);
        Assert.Equal(1, summary.ConvertedToLabelOnly);
        Assert.Equal(1, summary.LabelOnlyCreated); // 1006

        var row = preview.Rows.Single(r => r.StoreCode == "1001");
        Assert.Equal(ProductStoreSyncPreviewOutcomes.LabelOnly, row.Outcome);
        Assert.Equal(StorePriceUpdateTaskKinds.PriceUpdate, row.ExistingTaskKind);
        Assert.Equal(2, preview.LabelOnlyCount);
    }

    [Fact]
    public async Task 只补空值_已有价格不改也不发任务_空值补上后待换标签()
    {
        var request = NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        request.OnlyFillEmpty = true;
        var previewRequest = NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        previewRequest.OnlyFillEmpty = true;
        var preview = await PreviewAsync(previewRequest);

        var response = await CreateService().SyncProductsToStoresAsync(request);

        Assert.True(response.Success, response.Message);
        Assert.Equal(12.99m, await StoreRetailAsync("1001"));
        Assert.Equal(15.5m, await StoreRetailAsync("1006"));
        var task = Assert.Single(await _db.Queryable<StorePriceUpdateTask>().ToListAsync());
        Assert.Equal("1006", task.StoreCode);
        Assert.Equal(StorePriceUpdateTaskKinds.LabelOnly, task.Kind);

        var summary = response.Data!.PriceTasks!;
        Assert.Equal(1, summary.LabelOnlyCreated);
        Assert.Equal(1, summary.NotNotified); // 1001 仍和总部价不同，但这次没改它
        Assert.Equal(1, preview.LabelOnlyCount);
        Assert.Equal(1, preview.NotNotifiedCount);
    }

    [Fact]
    public async Task 关闭任务开关_价格照改但不新建任务()
    {
        var request = NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        request.CreatePriceTasks = false;

        var response = await CreateService().SyncProductsToStoresAsync(request);

        Assert.True(response.Success, response.Message);
        Assert.Equal(15.5m, await StoreRetailAsync("1001"));
        Assert.Empty(await _db.Queryable<StorePriceUpdateTask>().ToListAsync());
        Assert.Equal(0, response.Data!.PriceTasks!.LabelOnlyCreated);
        Assert.Equal(2, response.Data!.PriceTasks!.NotNotified);
    }

    [Fact]
    public async Task 包括特殊商品时_特殊商品价格照改但不发任务()
    {
        var request = NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        request.SkipSpecialProducts = false;
        var previewRequest = NewRequest(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        previewRequest.SkipSpecialProducts = false;
        var preview = await PreviewAsync(previewRequest);

        var response = await CreateService().SyncProductsToStoresAsync(request);

        Assert.True(response.Success, response.Message);
        Assert.Equal(15.5m, await StoreRetailAsync("1003"));
        Assert.DoesNotContain(await _db.Queryable<StorePriceUpdateTask>().ToListAsync(), t => t.StoreCode == "1003");
        Assert.Equal(0, response.Data!.SkippedSpecialCount);
        Assert.Equal(0, preview.SkippedSpecialCount);
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.Unchanged,
            preview.Rows.Single(row => row.StoreCode == "1003").Outcome
        );
    }

    [Fact]
    public async Task 折扣取建议折扣_没设建议折扣就跳过()
    {
        await CreateService().SyncProductsToStoresAsync(NewRequest(ProductStoreSyncModes.DirectUpdate, "discountRate"));
        Assert.Null((await StoreRowAsync("1001")).DiscountRate);

        await CreateTaskService().SetSuggestedDiscountAsync(ProductCode, 0.1m, Actor);
        var response = await CreateService().SyncProductsToStoresAsync(NewRequest(ProductStoreSyncModes.DirectUpdate, "discountRate"));

        Assert.True(response.Success, response.Message);
        Assert.Equal(0.1m, (await StoreRowAsync("1001")).DiscountRate);
        Assert.Null((await StoreRowAsync("1004")).DiscountRate); // 未选中不动
    }

    [Fact]
    public async Task 预览不传分店时只返回主档值和各店已有记录数()
    {
        var preview = await PreviewAsync(new SyncProductsToStoresRequest
        {
            ProductCodes = [ProductCode],
            StoreCodes = [],
            Fields = ["retailPrice"],
        });

        Assert.Empty(preview.Rows);
        var product = Assert.Single(preview.Products);
        Assert.Equal(15.5m, product.RetailPrice);
        Assert.Equal(6.2m, product.PurchasePrice);
        Assert.Null(product.SuggestedDiscountRate);
        Assert.Equal(1, preview.StoreRecordCounts["1001"]);
        Assert.False(preview.StoreRecordCounts.ContainsKey("1005"));
    }

    private SyncProductsToStoresRequest NewRequest(string mode, params string[] fields) =>
        new()
        {
            ProductCodes = [ProductCode],
            StoreCodes = SelectedStores.ToList(),
            Fields = fields.ToList(),
            Mode = mode,
            RequestedBy = Actor,
            PriceTaskReference = "job:test",
        };

    private async Task<SyncProductsToStoresPreviewDto> PreviewAsync(SyncProductsToStoresRequest request)
    {
        var response = await CreateService().PreviewSyncProductsToStoresAsync(request);
        Assert.True(response.Success, response.Message);
        return response.Data!;
    }

    private ProductStoreSyncService CreateService()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(
                new Dictionary<string, string?> { ["ConnectionStrings:DefaultConnection"] = _connection.ConnectionString }
            )
            .Build();
        return new ProductStoreSyncService(
            CreateContext(),
            configuration,
            NullLogger<ProductStoreSyncService>.Instance,
            CreateTaskService()
        );
    }

    private StorePriceUpdateTaskService CreateTaskService() =>
        new(
            CreateContext(),
            NullLogger<StorePriceUpdateTaskService>.Instance,
            new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>()).Build(),
            _summary,
            new Mock<IServiceProvider>().Object
        );

    private SqlSugarContext CreateContext()
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext)
            .GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, _db);
        return context;
    }

    private void InsertStorePrice(string storeCode, decimal? retail, decimal? purchase, bool special = false) =>
        _db.Insertable(new StoreRetailPrice
        {
            UUID = $"UUID-{storeCode}-{ProductCode}",
            StoreCode = storeCode,
            ProductCode = ProductCode,
            StoreProductCode = storeCode + ProductCode,
            StoreRetailPriceValue = retail,
            PurchasePrice = purchase,
            IsSpecialProduct = special,
            IsActive = true,
        }).ExecuteCommand();

    private async Task<StoreRetailPrice> StoreRowAsync(string storeCode) =>
        await _db.Queryable<StoreRetailPrice>().FirstAsync(p => p.StoreCode == storeCode && p.ProductCode == ProductCode);

    private async Task<decimal?> StoreRetailAsync(string storeCode) => (await StoreRowAsync(storeCode)).StoreRetailPriceValue;

    private async Task<decimal?> StorePurchaseAsync(string storeCode) => (await StoreRowAsync(storeCode)).PurchasePrice;
}
