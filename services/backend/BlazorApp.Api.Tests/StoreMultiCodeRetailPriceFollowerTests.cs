using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.ProductWarehouse;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.ProductCosts;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 一品多码分店售价必须等于本店主价。收银扫多码条码直接取分店多码行的价格，
/// 任何新增多码、改多码价、改分店主价的入口漏掉跟随，同一件商品就会卖出两个价。
/// </summary>
public sealed class StoreMultiCodeRetailPriceFollowerTests : IDisposable
{
    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;

    public StoreMultiCodeRetailPriceFollowerTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _connection = new SqliteConnection($"Data Source={_dbPath}");
        _connection.Open();
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _connection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });
        _db.CodeFirst.InitTables(
            typeof(Store),
            typeof(Product),
            typeof(WarehouseProduct),
            typeof(ProductSetCode),
            typeof(StoreRetailPrice),
            typeof(StoreMultiCodeProduct)
        );
    }

    [Fact]
    public async Task 一品多码改为各分店自己的主价且只写售价和审计列()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.99m, ("A", 3.5m));
        await SeedStoreAsync("S02", "P", 2.99m, ("A", 3.5m));
        await SeedStoreAsync("S03", "P", 3.5m, ("A", 3.5m));

        var updated = await StoreMultiCodeRetailPriceFollower.FollowProductsAsync(
            _db,
            new[] { "P" },
            storeCodes: null,
            "tester"
        );

        // S03 本来就一致，不产生无意义的写入。
        Assert.Equal(2, updated);
        var row = await ChildAsync("S01", "A");
        Assert.Equal(3.99m, row.MultiCodeRetailPrice);
        Assert.Equal("tester", row.UpdatedBy);
        Assert.Equal(1m, row.PurchasePrice);
        Assert.Equal(0.8m, row.DiscountRate);
        Assert.Equal(2.99m, await ChildPriceAsync("S02", "A"));
        Assert.Null((await ChildAsync("S03", "A")).UpdatedBy);
    }

    [Theory]
    [InlineData(1, 1)] // 正常套装子项
    [InlineData(1, 2)] // 套装子项被误标成多码（历史礼品盒）
    [InlineData(2, 1)] // 主档标成多码，但条码是套装子项
    public async Task 套装子项单独定价不跟随主价(int productType, int setType)
    {
        await SeedProductAsync("P", productType, ("A", setType, 5m));
        await SeedStoreAsync("S01", "P", 80m, ("A", 5m));

        var updated = await StoreMultiCodeRetailPriceFollower.FollowProductsAsync(
            _db,
            new[] { "P" },
            storeCodes: null,
            "tester"
        );

        Assert.Equal(0, updated);
        Assert.Equal(5m, await ChildPriceAsync("S01", "A"));
    }

    [Fact]
    public async Task 主档类型为空时仍按多码关系跟随()
    {
        await SeedProductAsync("P", productType: null, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.99m, ("A", 3.5m));

        await StoreMultiCodeRetailPriceFollower.FollowProductsAsync(_db, new[] { "P" }, null, "tester");

        Assert.Equal(3.99m, await ChildPriceAsync("S01", "A"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0)]
    public async Task 分店没有有效主价时保留原多码价(int? mainPrice)
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", mainPrice, ("A", 3.5m));

        var updated = await StoreMultiCodeRetailPriceFollower.FollowProductsAsync(
            _db,
            new[] { "P" },
            null,
            "tester"
        );

        Assert.Equal(0, updated);
        Assert.Equal(3.5m, await ChildPriceAsync("S01", "A"));
    }

    [Fact]
    public async Task 只处理传入的分店商品组和多码()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m), ("B", 2, 3.5m));
        await SeedProductAsync("Q", productType: 2, ("QA", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.99m, ("A", 3.5m), ("B", 3.5m));
        await SeedStoreAsync("S02", "P", 3.99m, ("A", 3.5m));
        await SeedStoreAsync("S02", "Q", 3.99m, ("QA", 3.5m));

        // 组是精确配对：不能扩成「S01、S02 × P、Q」。
        await StoreMultiCodeRetailPriceFollower.FollowAsync(
            _db,
            new (string? StoreCode, string? ProductCode)[] { ("S01", "P"), ("S02", "Q") },
            "tester",
            new[] { "A", "QA" }
        );

        Assert.Equal(3.99m, await ChildPriceAsync("S01", "A"));
        Assert.Equal(3.5m, await ChildPriceAsync("S01", "B"));
        Assert.Equal(3.5m, await ChildPriceAsync("S02", "A"));
        Assert.Equal(3.99m, await ChildPriceAsync("S02", "QA"));
    }

    [Fact]
    public async Task 商品管理页新增多码按各分店主价落库()
    {
        // 复现 TY022181：总部价 3.50，Orion 主价 3.99，新增条码后扫码卖成 3.50。
        await SeedProductAsync("P", productType: 2);
        await SeedStoreAsync("S01", "P", 3.99m);
        await SeedStoreAsync("S02", "P", 2.99m);

        var result = await CreateSetCodeService().BatchCreateAsync(
            new List<CreateSetCodeItemDto>
            {
                new() { ProductCode = "P", SetBarcode = "9322455001045", SetRetailPrice = 3.5m },
            },
            "admin"
        );

        Assert.True(result.Success, result.Message);
        var relation = await _db.Queryable<ProductSetCode>().SingleAsync(x => x.ProductCode == "P");
        Assert.Equal(2, relation.SetType);
        Assert.Equal(3.5m, relation.SetRetailPrice);
        Assert.Equal(3.99m, await ChildPriceAsync("S01", relation.SetProductCode));
        Assert.Equal(2.99m, await ChildPriceAsync("S02", relation.SetProductCode));
    }

    [Fact]
    public async Task 商品管理页给套装新增子项时记为套装并保留提交价()
    {
        await SeedProductAsync("P", productType: 1);
        await SeedStoreAsync("S01", "P", 80m);

        var result = await CreateSetCodeService().BatchCreateAsync(
            new List<CreateSetCodeItemDto>
            {
                new() { ProductCode = "P", SetBarcode = "SET-1", SetRetailPrice = 5m },
            },
            "admin"
        );

        Assert.True(result.Success, result.Message);
        var relation = await _db.Queryable<ProductSetCode>().SingleAsync(x => x.ProductCode == "P");
        Assert.Equal(1, relation.SetType);
        Assert.Equal(5m, await ChildPriceAsync("S01", relation.SetProductCode));
    }

    [Fact]
    public async Task 商品管理页给套装新增子项时零售价必须大于零()
    {
        await SeedProductAsync("P", productType: 1);
        await SeedStoreAsync("S01", "P", 80m);

        var result = await CreateSetCodeService().BatchCreateAsync(
            new List<CreateSetCodeItemDto>
            {
                new() { ProductCode = "P", SetBarcode = "SET-1", SetRetailPrice = 0m },
            },
            "admin"
        );

        Assert.False(result.Success);
        Assert.Empty(await _db.Queryable<ProductSetCode>().ToListAsync());
        Assert.Empty(await _db.Queryable<StoreMultiCodeProduct>().ToListAsync());
    }

    [Fact]
    public async Task 店长端改主价带动多码而直接改多码价会回到主价()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.5m, ("A", 3.5m));
        await SeedStoreAsync("S02", "P", 3.5m, ("A", 3.5m));
        var service = new StoreManagerProductReactService(
            CreateContext(),
            NullLogger<StoreManagerProductReactService>.Instance
        );

        var main = await service.UpdateStorePriceAsync(
            "PRICE-S01-P",
            new StoreManagerUpdatePriceDto { StoreRetailPriceValue = 3.99m },
            "店长"
        );
        Assert.True(main.Success, main.Message);
        Assert.Equal(3.99m, await ChildPriceAsync("S01", "A"));
        Assert.Equal(3.5m, await ChildPriceAsync("S02", "A"));

        var child = await service.UpdateMultiCodePriceAsync(
            "CHILD-S01-A",
            new StoreManagerUpdateMultiCodePriceDto { MultiCodeRetailPrice = 1m },
            "店长"
        );
        Assert.True(child.Success, child.Message);
        Assert.Equal(3.99m, await ChildPriceAsync("S01", "A"));
    }

    [Fact]
    public async Task 分店价格页批量改价只带动本店多码()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.5m, ("A", 3.5m));
        await SeedStoreAsync("S02", "P", 3.5m, ("A", 3.5m));

        var result = await CreateStorePriceService().BatchUpdateStoreRetailPricesAsync(
            new BatchUpdateStoreRetailPriceDto
            {
                StoreCode = "S01",
                ProductCodes = new List<string> { "P" },
                StoreRetailPriceValue = 4.5m,
            },
            "tester"
        );

        Assert.True(result.Success, result.Message);
        Assert.Equal(4.5m, await ChildPriceAsync("S01", "A"));
        Assert.Equal(3.5m, await ChildPriceAsync("S02", "A"));
    }

    [Fact]
    public async Task 同步到其它分店时多码跟随且只补空值不动已有价格的分店()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 4.5m, ("A", 4.5m));
        await SeedStoreAsync("S02", "P", null, ("A", 3.5m));
        // S03 的历史差价没有被这次操作写到，必须原样保留，不能顺带改掉。
        await SeedStoreAsync("S03", "P", 3.99m, ("A", 3.5m));
        var dto = new SyncToOtherStoresDto
        {
            ProductCodes = new List<string> { "P" },
            SourceStoreCode = "S01",
            TargetStoreCodes = new List<string> { "S02", "S03" },
            SyncRetailPrice = true,
            Mode = SyncModeConstants.OnlyUpdateNull,
        };

        var fillEmpty = await CreateStorePriceService().SyncToOtherStoresAsync(dto, "tester");
        Assert.True(fillEmpty.Success, fillEmpty.Message);
        Assert.Equal(4.5m, await ChildPriceAsync("S02", "A"));
        Assert.Equal(3.5m, await ChildPriceAsync("S03", "A"));

        dto.Mode = SyncModeConstants.Overwrite;
        var overwrite = await CreateStorePriceService().SyncToOtherStoresAsync(dto, "tester");
        Assert.True(overwrite.Success, overwrite.Message);
        Assert.Equal(4.5m, await ChildPriceAsync("S03", "A"));
    }

    [Fact]
    public async Task 复制分店时多码取目标分店主价而不是源分店多码价()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedProductAsync("SET", productType: 1, ("SA", 1, 5m));
        await SeedStoreAsync("S01", "P", 4.5m, ("A", 3.5m));
        await SeedStoreAsync("S01", "SET", 80m, ("SA", 6m));
        await SeedStoreAsync("S02", "P", 2.99m, ("A", 2.99m));
        var dto = new CopyStoreDataDto
        {
            SourceStoreCode = "S01",
            TargetStoreCodes = new List<string> { "S02" },
        };

        // 主价批次先写：即使不复制多码，目标分店已有的多码也要跟上。
        await InvokeCopyBatchAsync("ApplyRetailCopyBatchAsync", new List<string> { "P", "SET" }, dto);
        Assert.Equal(4.5m, await ChildPriceAsync("S02", "A"));

        await InvokeCopyBatchAsync("ApplyMultiCodeCopyBatchAsync", BuildCopyCandidates(("P", "A"), ("SET", "SA")), dto);
        Assert.Equal(4.5m, await ChildPriceAsync("S02", "A"));
        Assert.Equal(6m, await ChildPriceAsync("S02", "SA"));
    }

    [Fact]
    public async Task 仓库覆盖分店价时只带动真正改了价的分店()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedStoreAsync("S01", "P", 3.5m, ("A", 3.5m));
        await SeedStoreAsync("S02", "P", 3.99m, ("A", 3.5m));
        // 特殊商品是分店刻意定价，仓库不覆盖，多码也不能动。
        await _db.Updateable<StoreRetailPrice>()
            .SetColumns(x => x.IsSpecialProduct == true)
            .Where(x => x.StoreCode == "S02")
            .ExecuteCommandAsync();

        var changed = await new WarehouseStoreRetailPriceOverwriter(
            _db,
            priceTaskService: null,
            hqPriceSyncEnqueuer: null,
            NullLogger.Instance
        ).OverwriteAsync(
            new Dictionary<string, decimal> { ["P"] = 4.2m },
            WarehousePriceSyncPolicy.Default,
            "仓库员",
            "test"
        );

        Assert.Equal(1, changed);
        Assert.Equal(4.2m, await ChildPriceAsync("S01", "A"));
        Assert.Equal(3.5m, await ChildPriceAsync("S02", "A"));
    }

    [Fact]
    public async Task 补建缺失分店多码时多码取本店主价而套装取子项价()
    {
        await SeedProductAsync("P", productType: 2, ("A", 2, 3.5m));
        await SeedProductAsync("BOX", productType: 1, ("BA", 2, 5m));
        await SeedStoreAsync("S01", "P", 3.99m);
        await SeedStoreAsync("S01", "BOX", 80m);

        await _db.Ado.BeginTranAsync();
        var lockScope = await SetChildPurchasePriceMutationLock.AcquireProductsAsync(_db, new[] { "P", "BOX" });
        var repair = await new SetChildPurchasePriceService(_db).RepairMissingStoreRelationsLockedAsync(
            lockScope,
            new Dictionary<string, decimal> { ["P"] = 1m, ["BOX"] = 10m },
            "tester"
        );
        await _db.Ado.CommitTranAsync();

        Assert.Empty(repair.Failures);
        Assert.Equal(3.99m, await ChildPriceAsync("S01", "A"));
        // 误标成多码的礼品盒子项仍按自己的价格补建，不能变成整套价。
        Assert.Equal(5m, await ChildPriceAsync("S01", "BA"));
    }

    private async Task InvokeCopyBatchAsync(string methodName, object candidates, CopyStoreDataDto dto)
    {
        var method = typeof(StoreProductPriceReactService).GetMethod(
            methodName,
            BindingFlags.NonPublic | BindingFlags.Static
        )!;
        await _db.Ado.BeginTranAsync();
        await (Task<int>)method.Invoke(null, new object[] { _db, candidates, "S01", "S02", dto, "tester" })!;
        await _db.Ado.CommitTranAsync();
    }

    private static object BuildCopyCandidates(params (string ProductCode, string ChildCode)[] keys)
    {
        var type = typeof(StoreProductPriceReactService).GetNestedType(
            "StoreMultiCodeCopyCandidate",
            BindingFlags.NonPublic
        )!;
        var list = (System.Collections.IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(type))!;
        foreach (var (productCode, childCode) in keys)
        {
            var candidate = Activator.CreateInstance(type)!;
            type.GetProperty("ProductCode")!.SetValue(candidate, productCode);
            type.GetProperty("MultiCodeProductCode")!.SetValue(candidate, childCode);
            list.Add(candidate);
        }
        return list;
    }

    private ProductSetCodeReactService CreateSetCodeService() =>
        new(
            CreateContext(),
            Mock.Of<IStoreRetailPriceReactService>(),
            NullLogger<ProductSetCodeReactService>.Instance
        );

    private StoreProductPriceReactService CreateStorePriceService() =>
        new(CreateContext(), NullLogger<StoreProductPriceReactService>.Instance);

    private async Task SeedProductAsync(
        string productCode,
        int? productType,
        params (string ChildCode, int SetType, decimal Retail)[] children
    )
    {
        await _db.Insertable(new Product
        {
            UUID = $"UUID-{productCode}",
            ProductCode = productCode,
            ProductName = productCode,
            ItemNumber = $"ITEM-{productCode}",
            ProductType = productType,
            PurchasePrice = 1m,
            RetailPrice = 3.5m,
            IsActive = true,
            IsDeleted = false,
        }).ExecuteCommandAsync();
        if (children.Length == 0)
        {
            return;
        }
        await _db.Insertable(children.Select(child => new ProductSetCode
        {
            SetCodeId = $"SET-{child.ChildCode}",
            ProductCode = productCode,
            SetProductCode = child.ChildCode,
            SetItemNumber = child.ChildCode,
            SetBarcode = $"BAR-{child.ChildCode}",
            SetRetailPrice = child.Retail,
            SetQuantity = 1,
            SetType = child.SetType,
            IsActive = true,
            IsDeleted = false,
        }).ToList()).ExecuteCommandAsync();
    }

    private async Task SeedStoreAsync(
        string storeCode,
        string productCode,
        decimal? mainPrice,
        params (string ChildCode, decimal Retail)[] children
    )
    {
        if (!await _db.Queryable<Store>().AnyAsync(x => x.StoreCode == storeCode))
        {
            await _db.Insertable(new Store
            {
                StoreGUID = $"GUID-{storeCode}",
                StoreCode = storeCode,
                StoreName = storeCode,
                IsActive = true,
                IsDeleted = false,
            }).ExecuteCommandAsync();
        }
        await _db.Insertable(new StoreRetailPrice
        {
            UUID = $"PRICE-{storeCode}-{productCode}",
            StoreCode = storeCode,
            ProductCode = productCode,
            StoreProductCode = storeCode + productCode,
            PurchasePrice = 1m,
            StoreRetailPriceValue = mainPrice,
            IsActive = true,
            IsDeleted = false,
        }).ExecuteCommandAsync();
        if (children.Length == 0)
        {
            return;
        }
        await _db.Insertable(children.Select(child => new StoreMultiCodeProduct
        {
            UUID = $"CHILD-{storeCode}-{child.ChildCode}",
            StoreCode = storeCode,
            ProductCode = productCode,
            MultiCodeProductCode = child.ChildCode,
            StoreMultiCodeProductCode = storeCode + child.ChildCode,
            PurchasePrice = 1m,
            MultiCodeRetailPrice = child.Retail,
            DiscountRate = 0.8m,
            IsActive = true,
            IsDeleted = false,
        }).ToList()).ExecuteCommandAsync();
    }

    private Task<StoreMultiCodeProduct> ChildAsync(string storeCode, string childCode) =>
        _db.Queryable<StoreMultiCodeProduct>()
            .SingleAsync(x => x.StoreCode == storeCode && x.MultiCodeProductCode == childCode);

    private async Task<decimal?> ChildPriceAsync(string storeCode, string childCode) =>
        (await ChildAsync(storeCode, childCode)).MultiCodeRetailPrice;

    private SqlSugarContext CreateContext()
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext)
            .GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, _db);
        return context;
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }
}
