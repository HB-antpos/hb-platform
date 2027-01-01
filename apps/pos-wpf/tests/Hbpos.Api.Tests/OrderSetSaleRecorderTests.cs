using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Services;
using Microsoft.Extensions.DependencyInjection;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>收单后补记卖的是套装的哪个子项（方案 3.11、第 9 节「收银记录」几条）。</summary>
public sealed class OrderSetSaleRecorderTests : IDisposable
{
    private readonly OrderSetSaleTestDatabase database = new();

    public void Dispose() => database.Dispose();

    [Theory]
    [InlineData(null)]          // 没更新的收银端：不带子项编号，按扫的码认
    [InlineData("A-2")]         // 新版收银端：自己带上子项编号
    [InlineData("NOT-MINE")]    // 带的编号不属于这个套装（档案改过）：当没带
    public async Task 扫子项的码_新旧收银端记下的一样(string? uploadedSetCodeId)
    {
        var line = Sale("SET-A", "BAR-A2", 10m, setCodeId: uploadedSetCodeId);
        var plain = Sale("PLAIN", "BAR-PLAIN", 10m);
        var order = Order(line, plain);
        await database.SaveAsync(order);

        await database.RecordAsync(order);

        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line));
        Assert.Equal(string.Empty, database.SaleMark(plain));
    }

    [Theory]
    [InlineData("SET-A", "MAIN-A", 30, "2")]             // 整套价的主码：整套
    [InlineData("SET-A", "KI-A", 30, "2")]               // 手工输主货号也一样
    [InlineData("SET-A", "MAIN-A", 25, "2")]             // 收银员改过价，和哪个子项价都不一样：还是整套
    [InlineData("SET-A", "MAIN-A", 8, "1 A-1 KI-A-1")]   // 收的是某一个子项的价：卖的是它
    [InlineData("SET-A", "MAIN-A", 10, "3")]             // 两个子项都是这个价：没分出
    [InlineData("SET-B", "MAIN-B", 5, "3")]              // 同价花色扫主码：没分出
    [InlineData("SET-C", "SHARED", 4, "1 C-1 KI-C-1")]   // 共用条码，按价格筛得出来
    [InlineData("SET-C", "SHARED", 6, "3")]              // 共用条码，价格也一样：没分出
    [InlineData("SET-D", "MAIN-D", 3, "1 D-1 KI-D-1")]   // 主码同时是子项的码，收子项价
    [InlineData("SET-D", "MAIN-D", 12, "2")]             // 主码同时是子项的码，收整套价
    public async Task 扫主码或共用的条码_按收的价分(string productCode, string lookupCode, int price, string expected)
    {
        var line = Sale(productCode, lookupCode, price);
        var order = Order(line);
        await database.SaveAsync(order);

        await database.RecordAsync(order);

        Assert.Equal(expected, database.SaleMark(line));
    }

    [Theory]
    [InlineData("SET-A", "BAR-OLD", 10, "A-3", "1 A-3 KI-A-3")]  // 档案里的条码刚换过，扫的码认不出来：靠收银端带的编号
    [InlineData("SET-D", "MAIN-D", 12, "D-1", "2")]              // 扫出来是 D-1 的价，改成整套价：卖的是整套
    [InlineData("SET-C", "SHARED", 6, "C-1", "3")]               // 共用条码，改成另外两个子项的价：没分出
    [InlineData("SET-A", "BAR-A2", 7, "A-2", "1 A-2 KI-A-2")]    // 条码只属于一个子项：改成什么价都是它
    public async Task 收银端带的编号_收的是那个子项的价才作数(string productCode, string lookupCode, int price, string setCodeId, string expected)
    {
        var sold = Sale(productCode, lookupCode, price, referenceCode: $"REF-{setCodeId}", setCodeId: setCodeId);
        var returned = Return(productCode, lookupCode, price, setCodeId: setCodeId);
        var order = Order(sold, returned);
        await database.SaveAsync(order);

        await database.RecordAsync(order);

        Assert.Equal(expected, database.SaleMark(sold));
        Assert.Equal(expected, database.ReturnMark(returned));
    }

    [Fact]
    public async Task 退货_原小票记过的照抄_哪怕档案后来改了()
    {
        var sold = Sale("SET-A", "BAR-A2", 10m);
        var order = Order(sold);
        await database.SaveAsync(order);
        await database.RecordAsync(order);
        // 卖完之后 A-2 换了条码、改了货号，原来的条码给了 A-3。
        var changed = new Dictionary<string, ProductSetDefinition>(Sets, StringComparer.OrdinalIgnoreCase)
        {
            ["SET-A"] = Sets["SET-A"] with
            {
                Children =
                [
                    Sets["SET-A"].Children[0],
                    Sets["SET-A"].Children[1] with { Barcode = "BAR-NEW", ItemNumber = "KI-NEW" },
                    Sets["SET-A"].Children[2] with { Barcode = "BAR-A2" },
                ],
            },
        };
        var returned = Return("SET-A", "BAR-A2", 10m, (order, sold), setCodeId: "A-3");
        var returnOrder = Order(returned);
        await database.SaveAsync(returnOrder);

        await database.RecordAsync(returnOrder, new StubProductSetCatalog(changed));

        Assert.Equal("1 A-2 KI-A-2", database.ReturnMark(returned));
    }

    [Fact]
    public async Task 退货_原小票还没记过_按原小票那一行认()
    {
        // 原小票卖的是整套价主码；退货时收银员扫的是子项的码，退回来的仍然是整套。
        var sold = Sale("SET-A", "MAIN-A", 30m);
        var order = Order(sold);
        await database.SaveAsync(order);
        var returned = Return("SET-A", "BAR-A1", 8m, (order, sold));
        var returnOrder = Order(returned);
        await database.SaveAsync(returnOrder);

        await database.RecordAsync(returnOrder);

        Assert.Equal("2", database.ReturnMark(returned));
        Assert.Equal(string.Empty, database.SaleMark(sold));
    }

    [Fact]
    public async Task 退货_没有原小票_按退货时扫的码认()
    {
        var returned = Return("SET-A", "BAR-A3", 10m);
        var order = Order(returned);
        await database.SaveAsync(order);

        await database.RecordAsync(order);

        Assert.Equal("1 A-3 KI-A-3", database.ReturnMark(returned));
    }

    [Fact]
    public async Task 记过的不改写_上传重试补上没记的()
    {
        var first = Sale("SET-A", "BAR-A1", 8m);
        var second = Sale("SET-A", "BAR-A2", 10m);
        var order = Order(first, second);
        await database.SaveAsync(order);
        var firstId = first.OrderLineGuid.ToString("D");
        await database.Client.Updateable<SalesOrderDetailSetSale>()
            .SetColumns(row => row.SetSaleKind == (byte)ProductSetSaleKinds.Unresolved)
            .Where(row => row.OrderDetailGuid == firstId)
            .ExecuteCommandAsync();

        await database.RecordAsync(order);
        await database.RecordAsync(order);

        Assert.Equal("3", database.SaleMark(first));
        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(second));
    }

    [Fact]
    public async Task 两边都读过同一行再先后写_先写的算数()
    {
        // 收单补记和历史回填撞在一起时就是这样。
        var line = Sale("SET-A", "BAR-A2", 10m);
        await database.SaveAsync(Order(line));
        var store = new OrderSetSaleStore(database.Context);
        OrderSetSaleMark Mark(string setCodeId) =>
            new(IsReturn: false, line.OrderLineGuid.ToString("D"), ProductSetSaleKinds.Child, setCodeId, $"KI-{setCodeId}");

        Assert.Equal(1, await store.WriteAsync([Mark("A-2")], CancellationToken.None));
        Assert.Equal(0, await store.WriteAsync([Mark("A-1")], CancellationToken.None));

        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line));
    }

    [Fact]
    public async Task 拿别的店或别的设备的订单号重发_写不进去()
    {
        var line = Sale("SET-A", "BAR-A2", 10m);
        var order = Order(line);
        await database.SaveAsync(order);

        await database.RecordAsync(order with { StoreCode = "S02" });
        await database.RecordAsync(order with { DeviceCode = "POS02" });
        Assert.Equal(string.Empty, database.SaleMark(line));

        await database.RecordAsync(order with { StoreCode = " S01 ", DeviceCode = " POS01 " });
        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line));
    }

    [Fact]
    public async Task 只填三个套装列_别的列一个字不动()
    {
        // 销量统计靠更新时间、上传时间判断哪天要重算，补个标记不能让统计重跑。
        var line = Sale("SET-A", "BAR-A2", 10m);
        var order = Order(line);
        await database.SaveAsync(order);
        var before = await database.Client.Queryable<SalesOrderDetail>().SingleAsync();

        await database.RecordAsync(order);

        var after = await database.Client.Queryable<SalesOrderDetail>().SingleAsync();
        Assert.Equal(System.Text.Json.JsonSerializer.Serialize(before), System.Text.Json.JsonSerializer.Serialize(after));
    }

    [Fact]
    public async Task 没有套装的订单_不查库()
    {
        var recorder = new OrderSetSaleRecorder(new NoScopes(), new StubProductSetCatalog(Sets));

        await recorder.RecordAsync(Order(Sale("PLAIN", "BAR", 1m)), CancellationToken.None);
    }

    [Fact]
    public async Task 一张单的套装行超过一条命令的上限_分几条写全()
    {
        var lines = Enumerable.Range(0, OrderSetSaleStore.RowsPerCommand * 2 + 1).Select(_ => Sale("SET-A", "BAR-A2", 10m)).ToArray();
        var order = Order(lines);
        await database.SaveAsync(order);

        await database.RecordAsync(order);

        Assert.Equal(lines.Length, await database.Client.Queryable<SalesOrderDetailSetSale>().CountAsync(row => row.SetCodeId == "A-2"));
    }

    private sealed class NoScopes : IServiceScopeFactory
    {
        public IServiceScope CreateScope() => throw new InvalidOperationException("不该查库");
    }
}
