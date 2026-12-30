using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Shared.Models;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>哪些商品算「拆开单卖的套装」（SQLite 真实落库）：类型是套装，且至少两个不同的子条码。</summary>
public sealed class SeparatelySoldSetLookupTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"separately-sold-set-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;

    public SeparatelySoldSetLookupTests()
    {
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"Data Source={_path}",
            DbType = DbType.Sqlite,
            InitKeyType = InitKeyType.Attribute,
            IsAutoCloseConnection = false,
        });
        _db.CodeFirst.InitTables(
            typeof(DomesticProduct), typeof(DomesticSetProduct), typeof(Product), typeof(ProductSetCode));
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_path);
    }

    [Fact]
    public async Task 货柜新商品_还没进收银库_按国内套装子条码判断()
    {
        // 对应 HB137-644：三个子件各有条码，另有一行是主条码自己。
        AddDomestic("D-SET", productType: 1, mainBarcode: "9000", "9000", "9001", "9002", "9003");

        Assert.Equal(new[] { "D-SET" }, await FindAsync("D-SET"));
    }

    [Fact]
    public async Task 收银库套装_两个以上子条码才算()
    {
        AddPos("P-SET", productType: 1, mainBarcode: "8000", "8001", "8002");
        AddPos("P-PACK", productType: 1, mainBarcode: "7000", "7001");

        Assert.Equal(new[] { "P-SET" }, await FindAsync("P-SET", "P-PACK"));
    }

    [Fact]
    public async Task 主条码自己和重复登记的子条码_不重复计数()
    {
        AddPos("P-DUP", productType: 1, mainBarcode: "8000", "8000", "8001", "8001");

        Assert.Empty(await FindAsync("P-DUP"));
    }

    [Fact]
    public async Task 普通商品和多码商品_有多个条码也不算套装()
    {
        AddPos("P-NORMAL", productType: 0, mainBarcode: "8000", "8001", "8002");
        AddPos("P-MULTI", productType: 2, mainBarcode: "7000", "7001", "7002");
        AddDomestic("D-MULTI", productType: 2, mainBarcode: "6000", "6001", "6002");

        Assert.Empty(await FindAsync("P-NORMAL", "P-MULTI", "D-MULTI"));
    }

    [Fact]
    public async Task 停用和已删除的子条码_不计数()
    {
        AddPos("P-OFF", productType: 1, mainBarcode: "8000", "8001", "8002", "8003");
        _db.Updateable<ProductSetCode>().SetColumns(row => row.IsActive == false).Where(row => row.SetBarcode == "8002").ExecuteCommand();
        _db.Updateable<ProductSetCode>().SetColumns(row => row.IsDeleted == true).Where(row => row.SetBarcode == "8003").ExecuteCommand();

        Assert.Empty(await FindAsync("P-OFF"));
    }

    [Fact]
    public async Task 子条码和主条码同价_是同款不同花色_不算拆开单卖()
    {
        // 对应 LANGRRU「Grey Rustic Lanterns (Set of 2)」：主条码和两个子条码都是 94.99，买到的就是一对。
        AddPos("P-STYLE", productType: 1, mainBarcode: "8000", "8001", "8002");
        SetPosPrices("P-STYLE", mainPrice: 94.99m, childPrice: 94.99m);
        // 子件之间同价、但和整套价不同，仍是拆开单卖。
        AddPos("P-SPLIT", productType: 1, mainBarcode: "7000", "7001", "7002");
        SetPosPrices("P-SPLIT", mainPrice: 125.5m, childPrice: 35.99m);

        Assert.Equal(new[] { "P-SPLIT" }, await FindAsync("P-STYLE", "P-SPLIT"));
    }

    [Fact]
    public async Task 空编码_返回空集合()
    {
        Assert.Empty(await FindAsync());
        Assert.Empty(await FindAsync(" "));
    }

    private async Task<IEnumerable<string>> FindAsync(params string[] productCodes) =>
        (await new SeparatelySoldSetLookup(CreateContext(_db)).FindAsync(productCodes, CancellationToken.None)).OrderBy(code => code);

    private void AddDomestic(string productCode, int productType, string mainBarcode, params string[] childBarcodes)
    {
        _db.Insertable(new DomesticProduct
        {
            ProductCode = productCode,
            ProductName = "收纳筐",
            ProductType = productType,
            Barcode = mainBarcode,
        }).ExecuteCommand();
        _db.Insertable(childBarcodes.Select((barcode, index) => new DomesticSetProduct
        {
            ProductCode = productCode,
            SetProductNo = $"{productCode}-{index:00}",
            SetBarcode = barcode,
        }).ToList()).ExecuteCommand();
    }

    private void AddPos(string productCode, int productType, string mainBarcode, params string[] childBarcodes)
    {
        _db.Insertable(new Product
        {
            ProductCode = productCode,
            ProductName = "Storage Basket",
            ProductType = productType,
            Barcode = mainBarcode,
        }).ExecuteCommand();
        _db.Insertable(childBarcodes.Select((barcode, index) => new ProductSetCode
        {
            ProductCode = productCode,
            SetProductCode = $"{productCode}-{index:00}",
            SetItemNumber = $"{productCode}-{index:00}",
            SetBarcode = barcode,
        }).ToList()).ExecuteCommand();
    }

    private void SetPosPrices(string productCode, decimal mainPrice, decimal childPrice)
    {
        _db.Updateable<Product>().SetColumns(row => row.RetailPrice == mainPrice).Where(row => row.ProductCode == productCode).ExecuteCommand();
        _db.Updateable<ProductSetCode>().SetColumns(row => row.SetRetailPrice == childPrice).Where(row => row.ProductCode == productCode).ExecuteCommand();
    }

    private static SqlSugarContext CreateContext(ISqlSugarClient db)
    {
        var context = (SqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(SqlSugarContext));
        typeof(SqlSugarContext).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(context, db);
        return context;
    }
}
