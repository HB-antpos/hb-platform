using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class SeasonalCardStatsReactServiceTests : IDisposable
{
    private static readonly DateTime BaseTime = new(2026, 10, 8, 0, 0, 0, DateTimeKind.Utc);

    private readonly string _dbPath;
    private readonly SqliteConnection _sqliteConnection;
    private readonly SqlSugarClient _db;

    public SeasonalCardStatsReactServiceTests()
    {
        _dbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _sqliteConnection = new SqliteConnection($"Data Source={_dbPath}");
        _sqliteConnection.Open();

        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = _sqliteConnection.ConnectionString,
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = false,
            InitKeyType = InitKeyType.Attribute,
        });

        _db.CodeFirst.InitTables(typeof(Store), typeof(SeasonalCardRemainingSubmission), typeof(SeasonalCardCostPrice), typeof(HBLocalSupplier));
    }

    [Fact]
    public async Task GetSummaryAsync_每个供应商取最新一批_多供应商相加_排除测试店与仓库()
    {
        await SeedStoresAsync(("1013", "Orion", true), ("1014", "Kawana", true), ("1006", "HB Warehouse", true),
            ("1042", "TestStore", true), ("1099", "Closed", false));
        // 1013：供应商 A 先报 150/96/40/12，后覆盖为 120/80/36/12；供应商 B 报 10/0/0/0。
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-old", 0, 150, 96, 40, 12);
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-new", 5, 120, 80, 36, 12);
        await SeedBatchAsync("1013", "SUP-B", "Supplier B", "b-1", 1, 10, 0, 0, 0);
        // 仓库与测试店的数据不计入统计。
        await SeedBatchAsync("1006", "SUP-A", "Supplier A", "w-1", 1, 999, 0, 0, 0);
        await SeedBatchAsync("1042", "SUP-A", "Supplier A", "t-1", 1, 999, 0, 0, 0);
        var service = CreateService();

        var result = await service.GetSummaryAsync(new SeasonalCardStatsQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        });

        Assert.True(result.Success, result.Message);
        var summary = result.Data!;
        Assert.Equal(new[] { "1013", "1014" }, summary.Stores.Select(item => item.StoreCode));
        Assert.Equal(new[] { "1006", "1042" }, summary.ExcludedStores.Select(item => item.StoreCode));
        Assert.Equal(1, summary.FilledStoreCount);
        Assert.Equal(1, summary.UnfilledStoreCount);
        Assert.Equal("1014", Assert.Single(summary.UnfilledStores).StoreCode);

        var orion = summary.Stores.Single(item => item.StoreCode == "1013");
        Assert.True(orion.IsFilled);
        Assert.Equal(130, orion.Prices.Single(item => item.PriceOption == SeasonalCardPriceOptionType.FixedOneDollar).Quantity);
        Assert.Equal(258, orion.TotalQuantity);
        Assert.Equal(130m + 160m + 108m + 54m, orion.TotalAmount);
        Assert.Equal(new[] { "Supplier A", "Supplier B" }, orion.Suppliers.Select(item => item.SupplierName));
        Assert.Equal(BaseTime.AddMinutes(5), orion.LastSubmittedAt);
        Assert.Equal(258, summary.TotalQuantity);

        var supplierA = summary.SupplierTotals.Single(item => item.LocalSupplierCode == "SUP-A");
        Assert.Equal(248, supplierA.Quantity);
        Assert.Equal(1, supplierA.StoreCount);
        Assert.Equal(4, summary.PriceTotals.Count);
    }

    [Fact]
    public async Task GetSummaryAsync_供应商与价格筛选只影响数量_不改变填报状态()
    {
        await SeedStoresAsync(("1013", "Orion", true), ("1014", "Kawana", true));
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-1", 0, 120, 80, 36, 12);
        await SeedBatchAsync("1014", "SUP-B", "Supplier B", "b-1", 0, 10, 20, 0, 0);
        var service = CreateService();

        var result = await service.GetSummaryAsync(new SeasonalCardStatsQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
            LocalSupplierCode = "SUP-A",
            PriceOption = SeasonalCardPriceOptionType.FixedTwoDollars,
        });

        var summary = result.Data!;
        // 1014 只卖供应商 B，按 A 筛选后数量为 0，但仍算已填报。
        Assert.Equal(2, summary.FilledStoreCount);
        Assert.Empty(summary.UnfilledStores);
        var kawana = summary.Stores.Single(item => item.StoreCode == "1014");
        Assert.True(kawana.IsFilled);
        Assert.Equal(0, kawana.TotalQuantity);
        Assert.Equal(80, summary.TotalQuantity);
        Assert.Equal(80, summary.PriceTotals.Single(item => item.PriceOption == SeasonalCardPriceOptionType.FixedTwoDollars).Quantity);
        Assert.Equal(0, summary.PriceTotals.Single(item => item.PriceOption == SeasonalCardPriceOptionType.FixedOneDollar).Quantity);
    }

    [Fact]
    public async Task GetSummaryAsync_批量填报前的历史行按价格各取最新_归入未指定供应商()
    {
        await SeedStoresAsync(("1013", "Orion", true));
        await SeedRowAsync("1013", null, null, null, "c-1", SeasonalCardPriceOptionType.FixedOneDollar, 1m, 30, 0);
        await SeedRowAsync("1013", null, null, null, "c-1", SeasonalCardPriceOptionType.FixedOneDollar, 1m, 25, 2);
        await SeedRowAsync("1013", null, null, null, "c-2", SeasonalCardPriceOptionType.FixedTwoDollars, 2m, 7, 1);
        var service = CreateService();

        var summary = (await service.GetSummaryAsync(new SeasonalCardStatsQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        })).Data!;

        var orion = Assert.Single(summary.Stores);
        Assert.Equal(32, orion.TotalQuantity);
        var supplier = Assert.Single(summary.SupplierTotals);
        Assert.Null(supplier.LocalSupplierCode);
        Assert.Equal("未指定供应商", supplier.SupplierName);
    }

    [Fact]
    public async Task GetSummaryAsync_配置可覆盖排除名单()
    {
        await SeedStoresAsync(("1006", "HB Warehouse", true), ("1013", "Orion", true));
        var service = CreateService(new Dictionary<string, string?>
        {
            ["SeasonalCards:StatsExcludedStoreCodes:0"] = "1013",
        });

        var summary = (await service.GetSummaryAsync(new SeasonalCardStatsQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        })).Data!;

        Assert.Equal("1006", Assert.Single(summary.Stores).StoreCode);
        Assert.Equal("1013", Assert.Single(summary.ExcludedStores).StoreCode);
    }

    [Fact]
    public async Task GetStoreDetailAsync_历史标出当前生效批次_带去年同节日合计()
    {
        await SeedStoresAsync(("1013", "Orion", true));
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-old", 0, 150, 96, 40, 12);
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-new", 5, 120, 80, 36, 12);
        await SeedBatchAsync("1013", "SUP-B", "Supplier B", "b-1", 1, 10, 0, 0, 0);
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-2025", -400, 200, 100, 40, 4, seasonYear: 2025);
        var service = CreateService();

        var result = await service.GetStoreDetailAsync("1013", new SeasonalCardStatsStoreDetailQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        });

        Assert.True(result.Success, result.Message);
        var detail = result.Data!;
        Assert.Equal(258, detail.TotalQuantity);
        Assert.Equal(new[] { "Supplier A", "Supplier B" }, detail.CurrentBatches.Select(item => item.SupplierName));
        Assert.Equal(new[] { "a-new", "b-1", "a-old" }, detail.History.Select(item => item.BatchGuid));
        Assert.Equal(new[] { true, true, false }, detail.History.Select(item => item.IsCurrent));
        Assert.Equal(4, detail.History[0].Lines.Count);
        Assert.Equal(344, detail.PreviousYearTotalQuantity);
    }

    [Fact]
    public async Task 成本_按供应商和价格档估算_没设的单独计数_各处合计一致()
    {
        await SeedStoresAsync(("1013", "Orion", true), ("1014", "Kawana", true), ("1015", "Empty", true));
        await SeedBatchAsync("1013", "SUP-A", "Supplier A", "a-1", 0, 11, 10, 0, 0);
        await SeedBatchAsync("1013", "SUP-B", "Supplier B", "b-1", 0, 5, 0, 0, 0);
        await SeedBatchAsync("1014", "SUP-A", "Supplier A", "a-2", 0, 11, 0, 3, 0);
        await SeedCostAsync("SUP-A", SeasonalCardPriceOptionType.FixedOneDollar, 0.465m);
        await SeedCostAsync("SUP-A", SeasonalCardPriceOptionType.FixedTwoDollars, 0.9m);
        // 已清除（软删）的成本价等于没设。
        await SeedCostAsync("SUP-A", SeasonalCardPriceOptionType.FixedThreeDollars, 1.2m, isDeleted: true);
        var service = CreateService();

        var summary = (await service.GetSummaryAsync(new SeasonalCardStatsQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        })).Data!;

        // 11 × 0.465 = 5.115，每行先进位到 5.12。
        var orion = summary.Stores.Single(item => item.StoreCode == "1013");
        Assert.Equal(5.12m + 9m, orion.TotalCost);
        Assert.Equal(5, orion.UncostedQuantity);
        var kawana = summary.Stores.Single(item => item.StoreCode == "1014");
        Assert.Equal(5.12m, kawana.TotalCost);
        Assert.Equal(3, kawana.UncostedQuantity);
        var supplierA = summary.SupplierTotals.Single(item => item.LocalSupplierCode == "SUP-A");
        Assert.Equal(19.24m, supplierA.Cost);
        Assert.Equal(3, supplierA.UncostedQuantity);
        // 整个供应商都没设：是 null，不是 0。
        var supplierB = summary.SupplierTotals.Single(item => item.LocalSupplierCode == "SUP-B");
        Assert.Null(supplierB.Cost);
        Assert.Equal(5, supplierB.UncostedQuantity);
        Assert.Equal(summary.Stores.Sum(item => item.TotalCost ?? 0m), summary.TotalCost);
        Assert.Equal(8, summary.UncostedQuantity);

        var detail = (await service.GetStoreDetailAsync("1013", new SeasonalCardStatsStoreDetailQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        })).Data!;
        Assert.Equal(14.12m, detail.TotalCost);
        Assert.Equal(14.12m, detail.SupplierCosts.Single(item => item.LocalSupplierCode == "SUP-A").Cost);
        Assert.Null(detail.SupplierCosts.Single(item => item.LocalSupplierCode == "SUP-B").Cost);
    }

    [Fact]
    public void 成本字段不出现在与移动端共用的批次DTO()
    {
        var names = typeof(SeasonalCardBatchDto).GetProperties()
            .Concat(typeof(SeasonalCardBatchLineDto).GetProperties())
            .Select(property => property.Name);
        Assert.DoesNotContain(names, name => name.Contains("Cost", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task SaveCostPricesAsync_新增_修改_清除后可再设_未传的不变()
    {
        await SeedSupplierAsync("SUP-A", "Supplier A");
        await SeedSupplierAsync("SUP-B", "Supplier B");
        await SeedBatchAsync("1013", "SUP-B", "Supplier B", "b-1", 0, 5, 0, 0, 0);
        await SeedCostAsync("SUP-A", SeasonalCardPriceOptionType.FixedOneDollar, 0.4m);
        await SeedCostAsync("SUP-A", SeasonalCardPriceOptionType.FixedTwoDollars, 0.9m);
        var service = CreateService();

        var saved = await service.SaveCostPricesAsync(Save(
            ("SUP-A", SeasonalCardPriceOptionType.FixedOneDollar, null),
            ("SUP-B", SeasonalCardPriceOptionType.FixedOneDollar, 0.465m)));

        Assert.True(saved.Success, saved.Message);
        Assert.Equal(new[] { "Supplier A", "Supplier B" }, saved.Data!.Select(item => item.SupplierName));
        Assert.Equal(new decimal?[] { null, 0.9m, null, null }, saved.Data![0].Prices.Select(item => item.UnitCost));
        Assert.Equal(new decimal?[] { 0.465m, null, null, null }, saved.Data![1].Prices.Select(item => item.UnitCost));
        Assert.Equal("admin-user", saved.Data![1].UpdatedBy);

        var again = await service.SaveCostPricesAsync(Save(("SUP-A", SeasonalCardPriceOptionType.FixedOneDollar, 0.5m)));
        Assert.Equal(0.5m, again.Data![0].Prices[0].UnitCost);
        // 再设是改回原行，没有另插一行。
        Assert.Equal(3, await _db.Queryable<SeasonalCardCostPrice>().CountAsync());
    }

    [Theory]
    [InlineData("SUP-A", 0, "COST_PRICE_INVALID_VALUE")]
    [InlineData("SUP-A", -1, "COST_PRICE_INVALID_VALUE")]
    [InlineData("SUP-A", 0.12345, "COST_PRICE_INVALID_VALUE")]
    [InlineData("SUP-A", 10000, "COST_PRICE_INVALID_VALUE")]
    [InlineData("NOPE", 1, "SUPPLIER_NOT_FOUND")]
    [InlineData(" ", 1, "COST_PRICE_INVALID_KEY")]
    public async Task SaveCostPricesAsync_不合法_拒绝且不写入(string supplier, double cost, string errorCode)
    {
        await SeedSupplierAsync("SUP-A", "Supplier A");

        var result = await CreateService().SaveCostPricesAsync(Save(
            ("SUP-A", SeasonalCardPriceOptionType.FixedTwoDollars, 0.9m),
            (supplier, SeasonalCardPriceOptionType.FixedOneDollar, (decimal)cost)));

        Assert.Equal(errorCode, result.ErrorCode);
        Assert.Equal(0, await _db.Queryable<SeasonalCardCostPrice>().CountAsync());
    }

    [Fact]
    public void SaveCostPrices_只允许管理员()
    {
        var method = typeof(BlazorApp.Api.Controllers.React.SeasonalCardRemainingController)
            .GetMethod(nameof(BlazorApp.Api.Controllers.React.SeasonalCardRemainingController.SaveCostPrices))!;
        var authorize = Assert.Single(method.GetCustomAttributes<Microsoft.AspNetCore.Authorization.AuthorizeAttribute>());
        Assert.Equal("Admin,管理员", authorize.Roles);
    }

    private static SaveSeasonalCardCostPricesDto Save(
        params (string Supplier, SeasonalCardPriceOptionType Option, decimal? Cost)[] items
    ) => new()
    {
        Items = items
            .Select(item => new SaveSeasonalCardCostPriceItemDto
            {
                LocalSupplierCode = item.Supplier,
                PriceOption = item.Option,
                UnitCost = item.Cost,
            })
            .ToList(),
    };

    private Task SeedCostAsync(string supplier, SeasonalCardPriceOptionType option, decimal cost, bool isDeleted = false) =>
        _db.Insertable(new SeasonalCardCostPrice
        {
            LocalSupplierCode = supplier,
            PriceOption = option,
            UnitCost = cost,
            IsDeleted = isDeleted,
        }).ExecuteCommandAsync();

    private Task SeedSupplierAsync(string code, string name) =>
        _db.Insertable(new HBLocalSupplier { Guid = $"supplier-{code}", LocalSupplierCode = code, Name = name })
            .ExecuteCommandAsync();

    [Fact]
    public async Task GetStoreDetailAsync_分店不存在_返回错误()
    {
        var service = CreateService();

        var result = await service.GetStoreDetailAsync("9999", new SeasonalCardStatsStoreDetailQueryDto
        {
            SeasonYear = 2026,
            CardType = SeasonalCardType.Christmas,
        });

        Assert.Equal("STORE_NOT_FOUND", result.ErrorCode);
    }

    public void Dispose()
    {
        _db.Dispose();
        _sqliteConnection.Dispose();

        if (File.Exists(_dbPath))
        {
            SqliteTempFileCleanup.DeleteIfExists(_dbPath);
        }
    }

    private SeasonalCardStatsReactService CreateService(Dictionary<string, string?>? settings = null)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(settings ?? new Dictionary<string, string?>())
            .Build();
        return new SeasonalCardStatsReactService(CreateSqlSugarContext(_db), configuration, new FakeCurrentUser());
    }

    private async Task SeedStoresAsync(params (string Code, string Name, bool IsActive)[] stores)
    {
        await _db.Insertable(stores
            .Select(store => new Store
            {
                StoreGUID = $"store-{store.Code}",
                StoreCode = store.Code,
                StoreName = store.Name,
                IsActive = store.IsActive,
                CreatedAt = DateTime.UtcNow,
            })
            .ToList()).ExecuteCommandAsync();
    }

    private async Task SeedBatchAsync(
        string storeCode,
        string supplierCode,
        string supplierName,
        string batchGuid,
        int minutes,
        int one,
        int two,
        int three,
        int other,
        int seasonYear = 2026
    )
    {
        await SeedRowAsync(storeCode, supplierCode, supplierName, batchGuid, "c-1", SeasonalCardPriceOptionType.FixedOneDollar, 1m, one, minutes, seasonYear);
        await SeedRowAsync(storeCode, supplierCode, supplierName, batchGuid, "c-2", SeasonalCardPriceOptionType.FixedTwoDollars, 2m, two, minutes, seasonYear);
        await SeedRowAsync(storeCode, supplierCode, supplierName, batchGuid, "c-3", SeasonalCardPriceOptionType.FixedThreeDollars, 3m, three, minutes, seasonYear);
        await SeedRowAsync(storeCode, supplierCode, supplierName, batchGuid, "c-other", SeasonalCardPriceOptionType.Other, other == 0 ? 0m : 4.5m, other, minutes, seasonYear);
    }

    private async Task SeedRowAsync(
        string storeCode,
        string? supplierCode,
        string? supplierName,
        string? batchGuid,
        string catalogGuid,
        SeasonalCardPriceOptionType priceOption,
        decimal unitPrice,
        int quantity,
        int minutes,
        int seasonYear = 2026
    )
    {
        await _db.Insertable(new SeasonalCardRemainingSubmission
        {
            SubmissionGuid = Guid.NewGuid().ToString(),
            StoreCode = storeCode,
            CatalogGuid = catalogGuid,
            CardType = SeasonalCardType.Christmas,
            PriceOption = priceOption,
            PriceLabel = priceOption.ToString(),
            UnitPrice = unitPrice,
            SeasonYear = seasonYear,
            RemainingQuantity = quantity,
            SubmittedAt = BaseTime.AddMinutes(minutes),
            SubmittedByUserGuid = "manager-user",
            SubmittedByName = "manager",
            LocalSupplierCode = supplierCode,
            SupplierName = supplierName,
            BatchGuid = batchGuid,
            CreatedAt = DateTime.UtcNow,
        }).ExecuteCommandAsync();
    }

    private sealed class FakeCurrentUser : BlazorApp.Api.Services.ICurrentUserService
    {
        public string GetCurrentUsername() => "admin-user";
        public string GetCurrentUserGuid() => "admin-guid";
    }

    private static SqlSugarContext CreateSqlSugarContext(ISqlSugarClient db)
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext)
            .GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, db);
        return context;
    }
}
