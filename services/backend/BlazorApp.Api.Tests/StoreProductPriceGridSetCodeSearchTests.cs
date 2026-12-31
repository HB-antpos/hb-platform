using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 分店商品价格网格：查询关键字按子项条码（多码条码 / 套装子项）匹配主商品，并返回子码数量与命中信息。
/// </summary>
public sealed class StoreProductPriceGridSetCodeSearchTests : IDisposable
{
    private readonly string _dbPath;
    private readonly SqliteConnection _connection;
    private readonly SqlSugarClient _db;

    public StoreProductPriceGridSetCodeSearchTests()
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
            typeof(Product),
            typeof(StoreRetailPrice),
            typeof(HBLocalSupplier),
            typeof(ProductSetCode)
        );
    }

    public void Dispose()
    {
        _db.Dispose();
        _connection.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    [Fact]
    public async Task 单店_完整子项条码能搜到主商品_并带出命中子项与子码数量()
    {
        await SeedProductAsync("SET1", "XP0000168", "9333527857026", productType: 1);
        await SeedPriceAsync("1012", "SET1");
        await SeedSetCodeAsync("SET1", "9333527857033", setType: 1);
        await SeedSetCodeAsync("SET1", "9333527857040", setType: 1);
        // 无关商品不应被带出
        await SeedProductAsync("OTHER", "XP0000999", "9300000000001");
        await SeedPriceAsync("1012", "OTHER");

        var result = await QueryAsync("1012", "9333527857040");

        Assert.True(result.Success, result.Message);
        var row = Assert.Single(result.Items!);
        Assert.Equal("SET1", row.ProductCode);
        Assert.Equal(2, row.SetCodeCount);
        Assert.Equal("9333527857040", row.MatchedSetBarcode);
        Assert.Equal(1, row.MatchedSetType);
        Assert.True(row.MatchedSetActive);
        Assert.Equal(1, row.MatchedSetCount);
    }

    [Fact]
    public async Task 部分条码命中多个子项时_完整匹配优先_其次启用的_并给出命中总数()
    {
        await SeedProductAsync("MULTI1", "XP0000200", "9300000000200", productType: 2);
        await SeedPriceAsync("1012", "MULTI1");
        await SeedSetCodeAsync("MULTI1", "880001", setType: 2, isActive: false);
        await SeedSetCodeAsync("MULTI1", "88000", setType: 2, isActive: false);
        await SeedSetCodeAsync("MULTI1", "880002", setType: 2);
        await SeedSetCodeAsync("MULTI1", "770001", setType: 2);

        var exact = await QueryAsync("1012", "88000");
        var exactRow = Assert.Single(exact.Items!);
        Assert.Equal("88000", exactRow.MatchedSetBarcode);
        Assert.False(exactRow.MatchedSetActive);
        Assert.Equal(3, exactRow.MatchedSetCount);
        Assert.Equal(4, exactRow.SetCodeCount);

        var partial = await QueryAsync("1012", "8800");
        var partialRow = Assert.Single(partial.Items!);
        Assert.Equal("880002", partialRow.MatchedSetBarcode);
        Assert.True(partialRow.MatchedSetActive);
        Assert.Equal(2, partialRow.MatchedSetType);
        Assert.Equal(3, partialRow.MatchedSetCount);
    }

    [Fact]
    public async Task 已删除的子码搜不到_停用的子码能搜到()
    {
        await SeedProductAsync("P1", "XP0000301", "9300000000301", productType: 2);
        await SeedPriceAsync("1012", "P1");
        await SeedSetCodeAsync("P1", "DELETED-CODE", setType: 2, isDeleted: true);
        await SeedSetCodeAsync("P1", "INACTIVE-CODE", setType: 2, isActive: false);

        var deleted = await QueryAsync("1012", "DELETED-CODE");
        Assert.True(deleted.Success, deleted.Message);
        Assert.Empty(deleted.Items!);

        var inactive = await QueryAsync("1012", "INACTIVE-CODE");
        var row = Assert.Single(inactive.Items!);
        Assert.Equal("INACTIVE-CODE", row.MatchedSetBarcode);
        Assert.False(row.MatchedSetActive);
        Assert.Equal(1, row.SetCodeCount);
    }

    [Fact]
    public async Task 按货号或主条码命中时不带命中子项_但仍返回子码数量()
    {
        await SeedProductAsync("P1", "XP0000400", "9300000000400", productType: 2);
        await SeedPriceAsync("1012", "P1");
        // 子项条码里也含 0400，但商品本身已经命中，不应提示「通过子项条码匹配」
        await SeedSetCodeAsync("P1", "9300000000400-B", setType: 2);
        await SeedProductAsync("P2", "XP0000401", "9300000000401");
        await SeedPriceAsync("1012", "P2");

        var byItemNumber = await QueryAsync("1012", "XP0000400");
        var itemRow = Assert.Single(byItemNumber.Items!);
        Assert.Null(itemRow.MatchedSetBarcode);
        Assert.Equal(0, itemRow.MatchedSetCount);
        Assert.Equal(1, itemRow.SetCodeCount);

        var byBarcode = await QueryAsync("1012", "9300000000400");
        var barcodeRow = Assert.Single(byBarcode.Items!);
        Assert.Null(barcodeRow.MatchedSetBarcode);

        // 不带关键字：子码数量照常返回，没有子码的商品为 0
        var all = await QueryAsync("1012", null);
        Assert.Equal(
            new[] { ("P1", 1), ("P2", 0) },
            all.Items!.OrderBy(r => r.ProductCode).Select(r => (r.ProductCode, r.SetCodeCount))
        );
        Assert.All(all.Items!, r => Assert.Null(r.MatchedSetBarcode));
    }

    [Fact]
    public async Task 多分店模式_子项条码命中_每个分店行都带命中信息()
    {
        await SeedProductAsync("SET1", "XP0000500", "9300000000500", productType: 1);
        await SeedPriceAsync("1012", "SET1");
        await SeedPriceAsync("1013", "SET1");
        await SeedSetCodeAsync("SET1", "CHILD-500-A", setType: 1);
        await SeedProductAsync("P2", "XP0000501", "9300000000501");
        await SeedPriceAsync("1012", "P2");

        var result = await CreateService().GetGridDataAsync(new StoreProductPriceQueryDto
        {
            StoreCodes = new List<string> { "1012", "1013" },
            Search = "child-500",
            PageNumber = 1,
            PageSize = 50,
        });

        Assert.True(result.Success, result.Message);
        Assert.Equal(2, result.Total);
        Assert.Equal(new[] { "1012", "1013" }, result.Items!.Select(r => r.StoreCode));
        Assert.All(result.Items!, row =>
        {
            Assert.Equal("SET1", row.ProductCode);
            Assert.Equal("CHILD-500-A", row.MatchedSetBarcode);
            Assert.Equal(1, row.MatchedSetType);
            Assert.Equal(1, row.SetCodeCount);
        });
    }

    [Fact]
    public async Task 命中子项条码的商品超过IN列表上限时_改走子查询_结果与分页不变()
    {
        // 上限是 500 个商品：这里 501 个商品各有一个含 BULK 的子项条码，走 EXISTS 子查询那条路
        const int productCount = 501;
        var products = new List<Product>();
        var prices = new List<StoreRetailPrice>();
        var setCodes = new List<ProductSetCode>();
        for (var i = 0; i < productCount; i++)
        {
            var code = $"BULKP{i:D4}";
            products.Add(new Product
            {
                UUID = $"product-{code}",
                ProductCode = code,
                ProductName = $"商品 {code}",
                ItemNumber = $"XB{i:D6}",
                Barcode = $"94{i:D10}",
                ProductType = 2,
                IsActive = true,
                IsDeleted = false,
                UpdatedAt = DateTime.Now,
            });
            prices.Add(new StoreRetailPrice
            {
                StoreCode = "1012",
                ProductCode = code,
                PurchasePrice = 2m,
                StoreRetailPriceValue = 5m,
                IsDeleted = false,
            });
            setCodes.Add(new ProductSetCode
            {
                ProductCode = code,
                SetProductCode = $"{code}-CHILD",
                SetItemNumber = $"BULK-CHILD-{i:D4}",
                SetBarcode = $"BULK-CHILD-{i:D4}",
                SetType = 2,
                IsActive = true,
                IsDeleted = false,
            });
        }
        await _db.Insertable(products).ExecuteCommandAsync();
        await _db.Insertable(prices).ExecuteCommandAsync();
        await _db.Insertable(setCodes).ExecuteCommandAsync();
        // 只靠商品自身字段命中的商品、以及完全不相干的商品
        await SeedProductAsync("OWNHIT", "BULK-CHILD-OWN", "9300000000901");
        await SeedPriceAsync("1012", "OWNHIT");
        await SeedProductAsync("OTHER", "XP0000999", "9300000000999");
        await SeedPriceAsync("1012", "OTHER");

        var result = await QueryAsync("1012", "bulk-child");

        Assert.True(result.Success, result.Message);
        Assert.Equal(productCount + 1, result.Total);
        Assert.Equal(50, result.Items!.Count);
        Assert.DoesNotContain(result.Items!, row => row.ProductCode == "OTHER");
        Assert.All(
            result.Items!.Where(row => row.ProductCode != "OWNHIT"),
            row =>
            {
                Assert.StartsWith("BULK-CHILD-", row.MatchedSetBarcode);
                Assert.Equal(1, row.SetCodeCount);
            }
        );
    }

    [Fact]
    public async Task 命中子项条码的商品刚好在IN列表上限内_与只按自身字段命中的商品一起返回()
    {
        await SeedProductAsync("SET1", "XP0000600", "9300000000600", productType: 1);
        await SeedPriceAsync("1012", "SET1");
        await SeedSetCodeAsync("SET1", "MIX-600-CHILD", setType: 1);
        // 货号里含关键字：靠商品自身字段命中，没有子码
        await SeedProductAsync("OWNHIT", "MIX-600-OWN", "9300000000601");
        await SeedPriceAsync("1012", "OWNHIT");
        await SeedProductAsync("OTHER", "XP0000602", "9300000000602");
        await SeedPriceAsync("1012", "OTHER");

        var result = await QueryAsync("1012", "mix-600");

        Assert.True(result.Success, result.Message);
        Assert.Equal(2, result.Total);
        var rows = result.Items!.OrderBy(row => row.ProductCode).ToList();
        Assert.Equal(new[] { "OWNHIT", "SET1" }, rows.Select(row => row.ProductCode));
        Assert.Null(rows[0].MatchedSetBarcode);
        Assert.Equal("MIX-600-CHILD", rows[1].MatchedSetBarcode);
    }

    private Task<GridResponseDto<StoreProductPriceListDto>> QueryAsync(string storeCode, string? search) =>
        CreateService().GetGridDataAsync(new StoreProductPriceQueryDto
        {
            StoreCode = storeCode,
            Search = search,
            PageNumber = 1,
            PageSize = 50,
        });

    private StoreProductPriceReactService CreateService() =>
        new(CreateSqlSugarContext(_db), NullLogger<StoreProductPriceReactService>.Instance);

    private async Task SeedProductAsync(string productCode, string itemNumber, string barcode, int productType = 0)
    {
        await _db.Insertable(new Product
        {
            UUID = $"product-{productCode}",
            ProductCode = productCode,
            ProductName = $"商品 {productCode}",
            ItemNumber = itemNumber,
            Barcode = barcode,
            ProductType = productType,
            IsActive = true,
            IsDeleted = false,
            UpdatedAt = DateTime.Now,
        }).ExecuteCommandAsync();
    }

    private async Task SeedPriceAsync(string storeCode, string productCode)
    {
        await _db.Insertable(new StoreRetailPrice
        {
            StoreCode = storeCode,
            ProductCode = productCode,
            PurchasePrice = 2m,
            StoreRetailPriceValue = 5m,
            IsDeleted = false,
        }).ExecuteCommandAsync();
    }

    private async Task SeedSetCodeAsync(
        string productCode,
        string barcode,
        int setType,
        bool isActive = true,
        bool isDeleted = false
    )
    {
        await _db.Insertable(new ProductSetCode
        {
            ProductCode = productCode,
            SetProductCode = $"{productCode}-{barcode}",
            SetItemNumber = barcode,
            SetBarcode = barcode,
            SetType = setType,
            IsActive = isActive,
            IsDeleted = isDeleted,
        }).ExecuteCommandAsync();
    }

    private static SqlSugarContext CreateSqlSugarContext(ISqlSugarClient db)
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        var field = typeof(SqlSugarContext).GetField(
            "_db",
            BindingFlags.Instance | BindingFlags.NonPublic
        );
        field!.SetValue(context, db);
        return context;
    }
}
