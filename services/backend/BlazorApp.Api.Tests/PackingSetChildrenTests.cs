using BlazorApp.Api.Features.Packing;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 打包明细记套装子项（分店库存第 4 批）：开了库存的分店装套装时，扫哪个子项的码就记在哪个子项上；
/// 其它地点（总仓、没开库存的分店）和不是套装的商品照旧只记主商品。
/// </summary>
public sealed class PackingSetChildrenTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly PackingOwner OrionOwner = new(Orion, "Orion", false);
    private static readonly PackingOwner InalaOwner = new(Inala, "Inala", false);
    private static readonly PackingOwner WarehouseOwner = new(PackOwners.Warehouse, "HB TEST WAREHOUSE", true);

    private static readonly PackingOperator Lily = new("u-lily", "Lily", true, false, [OrionOwner]);
    private static readonly PackingOperator Ian = new("u-ian", "Ian", true, false, [InalaOwner]);
    private static readonly PackingOperator Wendy = new("u-wendy", "Wendy", true, false, [WarehouseOwner]);

    private readonly StoreInventoryTestDatabase _data = new();
    private readonly PackingService _packing;
    private readonly IReadOnlyList<string> _children;

    public PackingSetChildrenTests()
    {
        _packing = new PackingService(
            _data.Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            _data.Clock,
            null,
            new PackingTransferStock(_data.Context, NullLogger<PackingTransferStock>.Instance, _data.Clock));
        // Orion 开了库存，Inala 没开。
        _data.Enable(new DateTime(2026, 12, 20), isNewStore: true, storeCode: Orion);
        _data.AddProduct("P1");
        _data.AddProduct("SET", productType: 1);
        _children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
    }

    public void Dispose() => _data.Dispose();

    private static T Ok<T>(PackingResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private async Task<string> NewCartonAsync(PackingOperator op, string? destinationCode = null) =>
        Ok(await _packing.CreateCartonAsync(op, new PackingCreateCartonRequestDto
        {
            DestinationType = destinationCode == null ? PackDestinationTypes.Local : PackDestinationTypes.Store,
            DestinationCode = destinationCode,
        })).CartonGuid;

    private Task<PackingResult<PackingCartonDetailDto>> ScanAsync(
        PackingOperator op, string carton, string? code, int quantity = 1, string? setCodeId = null, string? productCode = null) =>
        _packing.ScanIntoCartonAsync(op, carton, new PackingScanRequestDto
        {
            Code = code,
            ProductCode = productCode,
            Quantity = quantity,
            SetCodeId = setCodeId,
        });

    private PackCartonItem Row(string carton, string productCode = "SET") =>
        _data.Db.Queryable<PackCartonItem>().First(row => row.CartonGUID == carton && row.ProductCode == productCode);

    /// <summary>这一行的合计、没分子项的件数、各子项的件数（按子项顺序，逗号隔开）。</summary>
    private static (int Total, int? Unassigned, string Children) Shape(PackingCartonDetailDto detail, string productCode = "SET")
    {
        var line = detail.Items.Single(item => item.ProductCode == productCode);
        return (line.Quantity, line.UnassignedQuantity, string.Join(",", line.Children!.Select(child => child.Quantity)));
    }

    // ---- 纯计算 ----

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("[1,2]")]
    [InlineData("{}")]
    [InlineData("{\"a\":0}")]
    [InlineData("{\"a\":-1}")]
    [InlineData("{\"a\":1.5}")]
    [InlineData("{\"a\":3,\"b\":3}")]
    [InlineData("{\"a\":1,\"A\":1}")]
    [InlineData("{\" \":1}")]
    public void 读子项分布_为空不合法或合计超过这一行的数量_一律当作没分(string? json)
    {
        Assert.Empty(PackSetChildren.Parse(json, 5));
    }

    [Fact]
    public void 读写子项分布_去掉0_按子项编号排序_同样的内容每次写出来一样()
    {
        var parsed = PackSetChildren.Parse("{\"b\":2,\"a\":3}", 5);
        Assert.Equal((3, 2, 5), (parsed["A"], parsed["b"], PackSetChildren.Sum(parsed)));

        Assert.Equal("{\"a\":3,\"b\":2}", PackSetChildren.Serialize(parsed));
        Assert.Equal("{\"a\":1}", PackSetChildren.Serialize(new Dictionary<string, int> { ["b"] = 0, ["a"] = 1, ["c"] = -2 }));
        Assert.Null(PackSetChildren.Serialize(new Dictionary<string, int> { ["a"] = 0 }));
        // 数量是 0 的行没有分布可言。
        Assert.Empty(PackSetChildren.Parse("{\"a\":1}", 0));
    }

    [Fact]
    public void 一行货折到各格_不是套装进主商品那一格_套装每个子项等于没分的加上分给它的_分给已经不是子项的不计()
    {
        Assert.Equal([KeyValuePair.Create(string.Empty, 7)], PackSetChildren.Spread([string.Empty], 7, "{\"a\":2}"));
        // 老数据：没分子项，每个子项各一套的数量。
        Assert.Equal([KeyValuePair.Create("a", 4), KeyValuePair.Create("b", 4)], PackSetChildren.Spread(["a", "b"], 4, null));
        // 6 件 = 2 套 + a 3 件 + b 1 件。
        Assert.Equal(
            [KeyValuePair.Create("a", 5), KeyValuePair.Create("b", 3), KeyValuePair.Create("c", 2)],
            PackSetChildren.Spread(["a", "b", "c"], 6, "{\"a\":3,\"b\":1}"));
        // 全分到子项上：没分到的子项不动。
        Assert.Equal([KeyValuePair.Create("a", 2)], PackSetChildren.Spread(["a", "b"], 2, "{\"a\":2}"));
        // x 已经不是这个套装的子项：那 1 件哪一格都不进，也不当成整套。
        Assert.Equal([KeyValuePair.Create("a", 4), KeyValuePair.Create("b", 2)], PackSetChildren.Spread(["a", "b"], 5, "{\"a\":2,\"x\":1}"));
        Assert.Empty(PackSetChildren.Spread(["a", "b"], 0, null));
    }

    // ---- 装箱 ----

    [Fact]
    public async Task 开了库存的分店装套装_扫子项的码记在那个子项上_扫主码按整套_界面选的优先于扫的码()
    {
        var carton = await NewCartonAsync(Lily);

        // 扫主码：整套。
        Assert.Equal((2, 2, "0,0,0"), Shape(Ok(await ScanAsync(Lily, carton, "SET", 2))));
        Assert.Null(Row(carton).ChildQuantities);
        // 扫子项的码：记在那个子项上；再扫一次累加。
        Ok(await ScanAsync(Lily, carton, "c2", 3));
        Assert.Equal((6, 2, "0,4,0"), Shape(Ok(await ScanAsync(Lily, carton, "c2"))));
        // 子项的货号、子项自己的商品编码也认。
        Ok(await ScanAsync(Lily, carton, _children[0]));
        Assert.Equal((8, 2, "2,4,0"), Shape(Ok(await ScanAsync(Lily, carton, $"S{_children[0]}"))));
        // 界面明确选了整套：就算扫的是子项的码也按整套。
        Assert.Equal((9, 3, "2,4,0"), Shape(Ok(await ScanAsync(Lily, carton, "c3", setCodeId: string.Empty))));
        // 界面选了子项：不管扫的是什么码。
        Assert.Equal((11, 3, "2,4,2"), Shape(Ok(await ScanAsync(Lily, carton, "c1", 2, setCodeId: _children[2]))));
        // 选了商品、没带码（手工添加）：整套；带子项就记在子项上。
        Ok(await ScanAsync(Lily, carton, null, productCode: "SET"));
        Assert.Equal((13, 4, "3,4,2"), Shape(Ok(await ScanAsync(Lily, carton, null, setCodeId: _children[0], productCode: "SET"))));

        Assert.Equal($"{{\"{_children[0]}\":3,\"{_children[1]}\":4,\"{_children[2]}\":2}}", Row(carton).ChildQuantities);

        // 不是这个套装的子项：拒绝，什么都不改。
        var wrong = await ScanAsync(Lily, carton, "SET", setCodeId: "OTHER-01");
        Assert.Equal((400, PackingErrorCodes.InvalidRequest), (wrong.StatusCode, wrong.ErrorCode));
        Assert.Equal(13, Row(carton).Quantity);
    }

    [Fact]
    public async Task 主码同时也是某个子项的码_扫它算那个子项_和收银盘点的认法一致()
    {
        _data.AddProduct("MAINSET", barcode: "shared-code", productType: 1);
        var children = _data.AddSetChildren("MAINSET", 1, "shared-code", "other-code");
        var carton = await NewCartonAsync(Lily);

        var packed = Ok(await ScanAsync(Lily, carton, "shared-code", 2));

        Assert.Equal((2, 0, "2,0"), Shape(packed, "MAINSET"));
        Assert.Equal($"{{\"{children[0]}\":2}}", Row(carton, "MAINSET").ChildQuantities);
    }

    [Fact]
    public async Task 先查再装_带回这个套装的子项和箱里已经分给它的件数_以及扫到的是哪个子项()
    {
        var carton = await NewCartonAsync(Lily);
        Ok(await ScanAsync(Lily, carton, "c2", 3));

        var byChild = Ok(await _packing.LookupForCartonAsync(Lily, carton, "c2", null));
        Assert.Equal(_children[1], byChild.MatchedSetCodeId);
        Assert.Equal(
            [(_children[0], "c1", 0), (_children[1], "c2", 3), (_children[2], "c3", 0)],
            byChild.Children!.Select(child => (child.SetCodeId, child.Barcode, child.Quantity)));

        var byMain = Ok(await _packing.LookupForCartonAsync(Lily, carton, "SET", null));
        Assert.Null(byMain.MatchedSetCodeId);
        Assert.Equal(3, byMain.Children!.Count);

        // 不是套装的商品不带子项。
        var plain = Ok(await _packing.LookupForCartonAsync(Lily, carton, "P1", null));
        Assert.Null(plain.Children);
        Assert.Null(plain.MatchedSetCodeId);
    }

    // ---- 改数量 ----

    [Fact]
    public async Task 改数量_带子项只改那个子项合计跟着变_不带子项改合计_比已分到子项的还少时要先按子项减()
    {
        var carton = await NewCartonAsync(Lily);
        Ok(await ScanAsync(Lily, carton, "SET", 2));
        Ok(await ScanAsync(Lily, carton, "c1", 3));
        Ok(await ScanAsync(Lily, carton, "c2", 1));

        // 子项改多、改少，合计跟着变；整套那 2 件不动。
        Assert.Equal((8, 2, "5,1,0"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 5, _children[0]))));
        Assert.Equal((7, 2, "5,0,0"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 0, _children[1]))));
        // 没分过的子项直接给数。
        Assert.Equal((9, 2, "5,0,2"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 2, _children[2]))));

        // 改合计：装得下已经分到子项的 7 件，分布原样留着，变的是整套那部分。
        Assert.Equal((10, 3, "5,0,2"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 10))));
        Assert.Equal((7, 0, "5,0,2"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 7))));

        // 合计比分到子项的还少：不知道该减哪个子项，要人先按子项减。
        var tooFew = await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 6);
        Assert.Equal((409, PackingErrorCodes.SetChildrenExceed), (tooFew.StatusCode, tooFew.ErrorCode));
        Assert.Equal(7, Row(carton).Quantity);

        // 不是这个套装的子项、不是套装的商品带了子项：拒绝。
        Ok(await ScanAsync(Lily, carton, "P1", 4));
        Assert.Equal(PackingErrorCodes.InvalidRequest, (await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 1, "OTHER-01")).ErrorCode);
        Assert.Equal(PackingErrorCodes.InvalidRequest, (await _packing.SetCartonItemQuantityAsync(Lily, carton, "P1", 1, _children[0])).ErrorCode);
        Assert.Equal(4, Row(carton, "P1").Quantity);
        // 子项加上去超过单个商品的上限：拒绝。
        Assert.Equal(
            PackingErrorCodes.QuantityOutOfRange,
            (await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 100000, _children[1])).ErrorCode);

        // 子项都减到 0、又没有整套的：这一行从箱里移除。合计直接改成 0 也是移除。
        Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 0, _children[0]));
        var removed = Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 0, _children[2]));
        Assert.DoesNotContain(removed.Items, item => item.ProductCode == "SET");
        Ok(await ScanAsync(Lily, carton, "c1", 2));
        Assert.DoesNotContain(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 0)).Items, item => item.ProductCode == "SET");
    }

    [Fact]
    public async Task 改合计_子项停用之后_分给它的件数不卡住改合计_现有子项的分布留着_停用子项的裁到装得下()
    {
        var carton = await NewCartonAsync(Lily);
        Ok(await ScanAsync(Lily, carton, "SET", 1));
        Ok(await ScanAsync(Lily, carton, "c1", 2));
        Ok(await ScanAsync(Lily, carton, "c3", 3));
        // c3 停用：它那 3 件按子项已经改不了。
        _data.Db.Updateable<ProductSetCode>()
            .SetColumns(row => row.IsActive == false)
            .Where(row => row.SetCodeId == _children[2])
            .ExecuteCommand();

        // 现有子项只分了 2 件，合计改到 4 装得下：c1 的 2 件原样留着，停用的 c3 裁到剩下的 2 件，不当成整套。
        var reduced = Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 4));
        Assert.Equal((4, 0, "2,0"), Shape(reduced));
        Assert.Equal((4, $"{{\"{_children[0]}\":2,\"{_children[2]}\":2}}"), (Row(carton).Quantity, Row(carton).ChildQuantities));

        // 比现有子项分到的还少：照旧要人先按子项减。
        var tooFew = await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 1);
        Assert.Equal((409, PackingErrorCodes.SetChildrenExceed), (tooFew.StatusCode, tooFew.ErrorCode));

        // 正好等于现有子项的件数：停用子项的全裁掉。
        Assert.Equal((2, 0, "2,0"), Shape(Ok(await _packing.SetCartonItemQuantityAsync(Lily, carton, "SET", 2))));
        Assert.Equal($"{{\"{_children[0]}\":2}}", Row(carton).ChildQuantities);
    }

    // ---- 不记子项的地点 ----

    [Fact]
    public async Task 总仓和没开库存的分店_装套装不记子项_返回里没有子项_带子项改数量被拒绝()
    {
        foreach (var op in new[] { Ian, Wendy })
        {
            var carton = Ok(await _packing.CreateCartonAsync(op, new PackingCreateCartonRequestDto())).CartonGuid;
            // 扫子项的码、带着子项编号：都只记到主商品上。
            Ok(await ScanAsync(op, carton, "c1", 2));
            var packed = Ok(await ScanAsync(op, carton, "c2", 1, setCodeId: _children[1]));

            var line = Assert.Single(packed.Items);
            Assert.Equal((3, (int?)null), (line.Quantity, line.UnassignedQuantity));
            Assert.Null(line.Children);
            Assert.Null(Row(carton).ChildQuantities);
            var lookup = Ok(await _packing.LookupForCartonAsync(op, carton, "c1", null));
            Assert.Null(lookup.Children);
            Assert.Null(lookup.MatchedSetCodeId);

            // 带子项的改数量含义不一样（是那个子项的件数）：这里不认，也不能当成合计去改。
            var rejected = await _packing.SetCartonItemQuantityAsync(op, carton, "SET", 1, _children[0]);
            Assert.Equal((400, PackingErrorCodes.InvalidRequest), (rejected.StatusCode, rejected.ErrorCode));
            Assert.Equal(3, Row(carton).Quantity);
            // 不带子项照旧改合计。
            Assert.Equal(5, Ok(await _packing.SetCartonItemQuantityAsync(op, carton, "SET", 5)).Items.Single().Quantity);
        }
    }

    [Fact]
    public async Task 分好子项的箱到了没开库存的店_分布原样留着_那边把数量改到对不上时清掉按整套算()
    {
        var kept = await NewCartonAsync(Lily, Inala);
        var cleared = await NewCartonAsync(Lily, Inala);
        foreach (var carton in new[] { kept, cleared })
        {
            Ok(await ScanAsync(Lily, carton, "SET", 2));
            Ok(await ScanAsync(Lily, carton, "c1", 4));
            Ok(await _packing.SealCartonAsync(Lily, carton, new PackingSealRequestDto()));
            Ok(await _packing.DispatchCartonAsync(Lily, carton));
            Ok(await _packing.ReceiveCartonAsync(Ian, carton, new PackingReceiveCartonRequestDto()));
            Ok(await _packing.ReopenCartonAsync(Ian, carton));
        }

        var distribution = $"{{\"{_children[0]}\":4}}";
        // 没开库存的店看不到子项，但行上的分布还在。
        var shown = Ok(await _packing.GetCartonAsync(Ian, kept)).Items.Single();
        Assert.Null(shown.Children);
        Assert.Equal(distribution, Row(kept).ChildQuantities);

        // 合计还装得下分到子项的 4 件：留着。
        Ok(await _packing.SetCartonItemQuantityAsync(Ian, kept, "SET", 5));
        Assert.Equal(distribution, Row(kept).ChildQuantities);
        // 合计比 4 还少：这家店没有按子项减的办法，清掉分布，按整套算。
        Ok(await _packing.SetCartonItemQuantityAsync(Ian, cleared, "SET", 3));
        Assert.Null(Row(cleared).ChildQuantities);
    }

    [Fact]
    public async Task 只有一个子项的套装和一品多码_当普通商品_不记子项()
    {
        _data.AddProduct("ONE", productType: 1);
        _data.AddSetChildren("ONE", 1, "one-child");
        _data.AddProduct("MULTI", productType: 2);
        _data.AddSetChildren("MULTI", 2, "m1", "m2");
        var carton = await NewCartonAsync(Lily);

        Ok(await ScanAsync(Lily, carton, "one-child", 2));
        var packed = Ok(await ScanAsync(Lily, carton, "m1", 3));

        Assert.All(packed.Items, item =>
        {
            Assert.Null(item.Children);
            Assert.Null(item.UnassignedQuantity);
        });
        Assert.Null(Row(carton, "ONE").ChildQuantities);
        Assert.Null(Row(carton, "MULTI").ChildQuantities);
    }

    [Fact]
    public async Task 复制箱_分到子项的件数一起复制()
    {
        var carton = await NewCartonAsync(Lily);
        Ok(await ScanAsync(Lily, carton, "SET", 1));
        Ok(await ScanAsync(Lily, carton, "c3", 2));
        Ok(await _packing.SealCartonAsync(Lily, carton, new PackingSealRequestDto()));

        var copies = Ok(await _packing.CopyCartonAsync(Lily, carton, new PackingCopyCartonRequestDto
        {
            Count = 2,
            ClientRequestId = Guid.NewGuid(),
            DestinationType = PackDestinationTypes.Local,
        }));

        Assert.Equal(2, copies.Cartons.Count);
        Assert.All(copies.Cartons, copy =>
        {
            var row = Row(copy.CartonGuid);
            Assert.Equal((3, $"{{\"{_children[2]}\":2}}"), (row.Quantity, row.ChildQuantities));
        });
    }
}
