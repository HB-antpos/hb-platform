using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 最小订货量（方案 3.9、第 10 节第 14 条）：从全公司历史上的订货里推出来，总部可以手工改。
/// 哪些行算、哪些行不算（含 2027-01-02 定的「建档清单不算」）在这里对着单据测；「取哪个数量」的口径在 StoreReorderRulesTests。
/// </summary>
public sealed class ProductOrderInnerTests : IDisposable
{
    /// <summary>订货记录都放在半年多以前：不会被当成在路上的货，也不算「本店近半年进过」。</summary>
    private static readonly DateTime Old = new(2026, 6, 1);

    private readonly StoreReorderTestDatabase _db = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>澳洲进货单：一张单一行，订了 times 次。</summary>
    private void Invoiced(string productCode, decimal quantity, int times = 1, string storeCode = StoreCode, string supplierCode = Supplier)
    {
        for (var index = 0; index < times; index++)
        {
            Data.AddInvoice(Old, [(productCode, quantity)], storeCode, supplierCode: supplierCode);
        }
    }

    /// <summary>仓库订单：一张单一行，订了 times 次。alloc 是仓库实发的数量。</summary>
    private void Ordered(string productCode, decimal ordered, decimal? alloc = null, int times = 1, int flowStatus = 2, string storeCode = StoreCode)
    {
        for (var index = 0; index < times; index++)
        {
            Data.AddOrder(Old, [(productCode, ordered, alloc)], storeCode, flowStatus);
        }
    }

    /// <summary>建 count 个同一供应商的商品，编码是前缀加序号。</summary>
    private List<string> Products(string prefix, int count)
    {
        var codes = Enumerable.Range(1, count).Select(index => $"{prefix}{index}").ToList();
        foreach (var code in codes)
        {
            Data.AddProduct(code, supplierCode: Supplier);
        }
        return codes;
    }

    /// <summary>一张进货单：每个商品一行，数量都一样。</summary>
    private string InvoiceOf(IEnumerable<string> productCodes, decimal quantity = 1m, string storeCode = StoreCode) =>
        Data.AddInvoice(Old, productCodes.Select(code => ((string?)code, quantity)), storeCode);

    private async Task<ProductOrderInner> RecalculatedAsync(string productCode)
    {
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        return (await _db.Inners.FindAsync(productCode))!;
    }

    private Task<StoreInventoryResult<ReorderInnerDto>> SaveAsync(StoreReorderOperator op, string productCode, int? quantity) =>
        _db.Commands.SaveInnerAsync(op, new SaveReorderInnerRequest { ProductCode = productCode, Quantity = quantity }, CancellationToken.None);

    [Fact]
    public async Task A店订过24和24_B店订过12三次_最小订货量是12()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Invoiced("P1", 24m, times: 2);
        Invoiced("P1", 12m, times: 3, storeCode: OtherStoreCode);

        var result = await _db.Inners.RecalculateAsync(CancellationToken.None);

        Assert.Equal(new ProductOrderInnerRecalculation(1, 1, 0), result);
        var row = (await _db.Inners.FindAsync("P1"))!;
        Assert.Equal(12, row.HistoryQuantity);
        Assert.Equal(
            (ProductOrderInnerSources.SupplierInvoice, 5, 3, 5, 0, 12),
            (row.Source, row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount, row.EffectiveQuantity));
        Assert.Null(row.ArchiveQuantity);
        Assert.Null(row.ManualQuantity);
        Assert.Equal(12, (await _db.Inners.GetEffectiveAsync(["P1"]))["P1"]);

        // 没有新的订货记录：再算一遍什么都不写。
        Assert.Equal(new ProductOrderInnerRecalculation(1, 0, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
    }

    [Fact]
    public async Task 总部改成6_之后重算不改回_取消手工值回到算出来的()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Invoiced("P1", 24m, times: 2);
        Invoiced("P1", 12m, times: 3, storeCode: OtherStoreCode);
        await _db.Inners.RecalculateAsync(CancellationToken.None);

        // 只有总部能改。
        var denied = await SaveAsync(Manager(), "P1", 6);
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), (denied.StatusCode, denied.ErrorCode));
        var saved = Success(await SaveAsync(HeadOffice, "P1", 6));
        Assert.Equal((6, "invoice", "Amy"), (saved.EffectiveQuantity, saved.Source, saved.ManualByName));
        Assert.Equal(6, saved.ManualQuantity);
        Assert.Equal(12, saved.HistoryQuantity);

        // 又多了 3 张订货记录，夜里重算：算出来的那几列照常更新，总部改的值不动。
        Invoiced("P1", 24m, times: 3);
        var result = await _db.Inners.RecalculateAsync(CancellationToken.None);

        Assert.Equal((0, 1), (result.Inserted, result.Updated));
        var row = (await _db.Inners.FindAsync("P1"))!;
        Assert.Equal((6, 8, "Amy"), (row.EffectiveQuantity, row.OrderLineCount, row.ManualByName));
        Assert.Equal(6, row.ManualQuantity);
        Assert.Equal(12, row.HistoryQuantity);
        Assert.Equal(6, (await _db.Inners.GetEffectiveAsync(["P1"]))["P1"]);

        // 取消手工值：回到算出来的 12。
        var cleared = Success(await SaveAsync(HeadOffice, "P1", null));
        Assert.Equal(12, cleared.EffectiveQuantity);
        Assert.Null(cleared.ManualQuantity);
        Assert.Null(cleared.ManualByName);

        Assert.Equal(400, (await SaveAsync(HeadOffice, "P1", 0)).StatusCode);
        var unknown = await SaveAsync(HeadOffice, "NO-SUCH", 6);
        Assert.Equal((404, StoreInventoryErrorCodes.ProductNotFound), (unknown.StatusCode, unknown.ErrorCode));
    }

    [Fact]
    public async Task 总部改了之后_各店已经算好的建议量和首批建议量当场按新的值取整()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);
        _db.SetInner("P1", 12);
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.SetInner("X1", 12);
        Data.AddInvoice(Today.AddDays(-200), [("OLD", 5m)]);
        _db.AddSellingStores("X1");
        await _db.RunAsync();
        // P1 缺 38 → 48；X1 首批 1.5 × 1.5（本店卖得多，规模系数到了上限）× 28 = 63 → 72。
        Assert.Equal((48, 72), (_db.Suggestion("P1")!.SuggestedQuantity, _db.Opportunity("X1")!.FirstOrderQuantity));

        Success(await SaveAsync(HeadOffice, "P1", 5));
        Success(await SaveAsync(HeadOffice, "X1", 5));

        Assert.Equal((5, 40), (_db.Suggestion("P1")!.MinOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));
        Assert.Equal((5, 65), (_db.Opportunity("X1")!.MinOrderQuantity, _db.Opportunity("X1")!.FirstOrderQuantity));
    }

    [Fact]
    public async Task 配货行_总部配货单_草稿订单_供应商是公司自己的进货单_数量0或负数的行_都不算()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Invoiced("P1", 12m, times: 2);
        // 下面每一种都是 5 件、各 3 行：哪一种被算了进去，结果都会变成 5。
        // 仓库主动配的货：分店没订（订货数量 0），只有实发数量。
        Ordered("P1", 0m, alloc: 5m, times: 3);
        // 总部在「仓库配货」里生成的配货单：已经提交了，但数量是总部配的，不是分店订的。
        foreach (var allocated in Enumerable.Range(0, 3).Select(_ => Data.AddOrder(Old, [("P1", 5m, null)], StoreCode, flowStatus: 1)).ToList())
        {
            Data.Db.Updateable<WareHouseOrder>()
                .SetColumns(order => order.SourceType == WareHouseOrderSources.HqAllocation)
                .Where(order => order.OrderGUID == allocated)
                .ExecuteCommand();
        }
        // 还是草稿的仓库订单。
        Ordered("P1", 5m, times: 3, flowStatus: 0);
        // 供应商填成公司自己的旧进货单。
        Invoiced("P1", 5m, times: 3, supplierCode: Warehouse);
        // 已经删除的进货单，和进货单里已经删除的行。
        var deleted = Data.AddInvoice(Old, [("P1", 5m), ("P1", 5m), ("P1", 5m)]);
        Data.Db.Updateable<StoreLocalSupplierInvoice>().SetColumns(invoice => invoice.IsDeleted == true).Where(invoice => invoice.InvoiceGUID == deleted).ExecuteCommand();
        var emptied = Data.AddInvoice(Old, [("P1", 5m), ("P1", 5m), ("P1", 5m)]);
        Data.Db.Updateable<StoreLocalSupplierInvoiceDetails>().SetColumns(line => line.IsDeleted == true).Where(line => line.InvoiceGUID == emptied).ExecuteCommand();
        // 数量是 0、负数（退货）、带小数（按重量卖）的行。
        Invoiced("P1", 0m, times: 3);
        Invoiced("P1", -5m, times: 3);
        Invoiced("P1", 2.5m, times: 3);

        var row = await RecalculatedAsync("P1");

        Assert.Equal(12, row.HistoryQuantity);
        Assert.Equal((2, 2, 2, 0, 12), (row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount, row.EffectiveQuantity));
        // 点开看来源，也只有那两行。
        Assert.Equal([new InnerQuantityCount(12, 2, ProductOrderInnerSources.SupplierInvoice)], await _db.Inners.LoadHistoryAsync("P1", CancellationToken.None));
    }

    [Fact]
    public async Task 建档清单_整张单每行数量都是1_上面的行都不算_点开看来源和第一次手工改也一样()
    {
        Data.Db.Ado.BeginTran();
        // 供应商给的建档清单：12 个商品各一行，数量都填 1。另一家店也录过一张，10 行。
        var listed = Products("C", 12);
        InvoiceOf(listed);
        InvoiceOf(listed.Take(10), storeCode: OtherStoreCode);
        // C1 真正订货只有一次，12 个。把清单算进去是「1 两次、12 一次」：1 够得上「至少两次、占一成」，结果是 1。
        Invoiced("C1", 12m);
        // C2 按 24 个订过 5 次。把清单算进去，1 出现 2 次、占 7 行里的 2 行，也够得上，结果还是 1。
        Invoiced("C2", 24m, times: 5);
        Data.Db.Ado.CommitTran();

        var result = await _db.Inners.RecalculateAsync(CancellationToken.None);

        // 只有真正订过货的两个商品有记录。清单上其余的商品没有订货记录：不留记录，查出来按 1 算。
        Assert.Equal(new ProductOrderInnerRecalculation(2, 2, 0), result);
        var first = (await _db.Inners.FindAsync("C1"))!;
        Assert.Equal(12, first.HistoryQuantity);
        Assert.Equal(
            (ProductOrderInnerSources.SupplierInvoice, 1, 1, 1, 0, 12),
            (first.Source, first.OrderLineCount, first.MatchedLineCount, first.InvoiceLineCount, first.WarehouseOrderLineCount, first.EffectiveQuantity));
        var second = (await _db.Inners.FindAsync("C2"))!;
        Assert.Equal(24, second.HistoryQuantity);
        Assert.Equal((5, 5, 5, 0, 24), (second.OrderLineCount, second.MatchedLineCount, second.InvoiceLineCount, second.WarehouseOrderLineCount, second.EffectiveQuantity));
        Assert.Null(await _db.Inners.FindAsync("C3"));
        Assert.Null(await _db.Inners.FindAsync("C12"));
        var effective = await _db.Inners.GetEffectiveAsync(["C1", "C2", "C3", "C12"]);
        Assert.Equal((12, 24, 1, 1), (effective["C1"], effective["C2"], effective["C3"], effective["C12"]));

        // 总部点开看来源：清单上的那一行也不在里面，和夜里算的对得上。
        Assert.Equal([new InnerQuantityCount(12, 1, ProductOrderInnerSources.SupplierInvoice)], await _db.Inners.LoadHistoryAsync("C1", CancellationToken.None));
        Assert.Empty(await _db.Inners.LoadHistoryAsync("C3", CancellationToken.None));
        var detail = Success(await _db.Queries.GetInnerAsync(HeadOffice, "C2", CancellationToken.None));
        Assert.Equal([new ReorderInnerHistoryDto(24, 5, "invoice")], detail.History);
        Assert.Equal(24, detail.EffectiveQuantity);

        // 还没有记录的商品第一次手工改，会先按现有的单据算一行：清单同样不算，记下来的是「没有订货记录」。
        Success(await SaveAsync(HeadOffice, "C3", 6));
        var manual = (await _db.Inners.FindAsync("C3"))!;
        Assert.Null(manual.HistoryQuantity);
        Assert.Equal((ProductOrderInnerSources.None, 0, 6), (manual.Source, manual.OrderLineCount, manual.EffectiveQuantity));
    }

    [Fact]
    public async Task 不到10行的全1小单_有一行不是1的单_都不是建档清单_照常算()
    {
        // 每一种情况各用一批商品，头一个商品另外按 12 个订过一次。
        // 那张单上的行算进去了，是「1 一次、12 一次」，并列取小的 → 1；整张没算 → 12。
        Data.Db.Ado.BeginTran();
        // ---- 照常算的 ----
        // 9 行，都是 1：不到 10 行的全 1 小单分不出是建档还是真的只订了 1 个，照常算。
        InvoiceOf(Products("S", 9));
        // 10 行，有一行订了 2 个。
        var mixed = Products("M", 10);
        Data.AddInvoiceLine(InvoiceOf(mixed.Take(9)), mixed[9], 2m);
        // 10 行，有一行数量是 0：不是每一行都是 1。
        var withZero = Products("Z", 10);
        Data.AddInvoiceLine(InvoiceOf(withZero.Take(9)), withZero[9], 0m);
        // 10 行，有一行数量没填：同样不是每一行都是 1。
        var withBlank = Products("E", 10);
        var blank = Data.AddInvoiceLine(InvoiceOf(withBlank.Take(9)), withBlank[9], 1m);
        Data.Db.Updateable<StoreLocalSupplierInvoiceDetails>().SetColumns(line => line.Quantity == null).Where(line => line.DetailGUID == blank).ExecuteCommand();
        // 10 行都是 1，其中一行已经删除：剩下 9 行。
        var withDeleted = Products("D", 10);
        var removed = Data.AddInvoiceLine(InvoiceOf(withDeleted.Take(9)), withDeleted[9], 1m);
        Data.Db.Updateable<StoreLocalSupplierInvoiceDetails>().SetColumns(line => line.IsDeleted == true).Where(line => line.DetailGUID == removed).ExecuteCommand();
        // 8 行匹配到商品的都是 1，另外 2 行没匹配到商品、订的是 3 个：整张单看，不是每一行都是 1。
        var unmatchedOthers = InvoiceOf(Products("U", 8));
        Data.AddInvoiceLine(unmatchedOthers, null, 3m);
        Data.AddInvoiceLine(unmatchedOthers, null, 3m);
        // ---- 是建档清单的 ----
        // 正好 10 行，都是 1。
        InvoiceOf(Products("T", 10));
        // 10 行都是 1，另有一行订 5 个的已经删除：删除的行不看。
        var extraDeleted = Products("X", 11);
        var gone = Data.AddInvoiceLine(InvoiceOf(extraDeleted.Take(10)), extraDeleted[10], 5m);
        Data.Db.Updateable<StoreLocalSupplierInvoiceDetails>().SetColumns(line => line.IsDeleted == true).Where(line => line.DetailGUID == gone).ExecuteCommand();
        // 8 行匹配到商品、2 行没匹配到，10 行都是 1：没匹配到商品的行也是这张单上的行。
        var unmatchedOnes = InvoiceOf(Products("N", 8));
        Data.AddInvoiceLine(unmatchedOnes, null, 1m);
        Data.AddInvoiceLine(unmatchedOnes, null, 1m);
        var probes = new[] { "S1", "M1", "Z1", "E1", "D1", "U1", "T1", "X1", "N1" };
        foreach (var code in probes)
        {
            Invoiced(code, 12m);
        }
        Data.Db.Ado.CommitTran();

        await _db.Inners.RecalculateAsync(CancellationToken.None);

        var effective = await _db.Inners.GetEffectiveAsync(probes);
        Assert.Equal((1, 1, 1, 1, 1, 1), (effective["S1"], effective["M1"], effective["Z1"], effective["E1"], effective["D1"], effective["U1"]));
        Assert.Equal((12, 12, 12), (effective["T1"], effective["X1"], effective["N1"]));
        // 点开看来源走的是只查一个商品的那条路：每一种情况都和夜里算的对得上。
        foreach (var code in probes)
        {
            var history = await _db.Inners.LoadHistoryAsync(code, CancellationToken.None);
            Assert.Equal((await _db.Inners.FindAsync(code))!.HistoryQuantity, StoreReorderRules.InnerFromHistory(history)?.Quantity);
            Assert.Equal(effective[code] == 1 ? 2 : 1, history.Sum(count => count.Count));
        }
    }

    [Fact]
    public async Task 建档清单和候选单多到要分段查_每一段都排除_进货单和仓库订单都一样()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        // 两种单据各比一段多一张（查询里的单号每 500 个一段）。P1 在每张单上都占一行，另外几行没匹配到商品。
        var invoices = new List<StoreLocalSupplierInvoice>();
        var lines = new List<StoreLocalSupplierInvoiceDetails>();
        var orders = new List<WareHouseOrder>();
        var orderLines = new List<WareHouseOrderDetails>();
        for (var index = 0; index <= StoreInventoryReader.CodesPerQuery; index++)
        {
            var orderGuid = $"sample-{index:0000}";
            orders.Add(new WareHouseOrder
            {
                OrderGUID = orderGuid,
                StoreCode = StoreCode,
                OrderNo = $"SAMPLE{index:0000}",
                OrderDate = Old,
                OutboundDate = Old,
                FlowStatus = 2,
                CreatedAt = Old,
                UpdatedAt = Old,
            });
            for (var line = 0; line < ProductOrderInnerService.CatalogListMinLines; line++)
            {
                orderLines.Add(new WareHouseOrderDetails
                {
                    DetailGUID = $"{orderGuid}-{line}",
                    OrderGUID = orderGuid,
                    StoreCode = StoreCode,
                    ProductCode = line == 0 ? "P1" : null,
                    Quantity = 1m,
                });
            }
            var guid = $"catalog-{index:0000}";
            invoices.Add(new StoreLocalSupplierInvoice
            {
                InvoiceGUID = guid,
                StoreCode = StoreCode,
                SupplierCode = Supplier,
                InvoiceNo = $"LIST{index:0000}",
                OrderDate = Old,
                FlowStatus = 0,
                InboundStatus = 0,
                CreatedAt = Old,
                UpdatedAt = Old,
            });
            for (var line = 0; line < ProductOrderInnerService.CatalogListMinLines; line++)
            {
                lines.Add(new StoreLocalSupplierInvoiceDetails
                {
                    DetailGUID = $"{guid}-{line}",
                    InvoiceGUID = guid,
                    StoreCode = StoreCode,
                    SupplierCode = Supplier,
                    ProductCode = line == 0 ? "P1" : null,
                    Barcode = line == 0 ? "9P1" : "unknown",
                    ProductName = line == 0 ? "P1" : "没匹配到的行",
                    Quantity = 1m,
                    PurchasePrice = 2m,
                    Amount = 2m,
                });
            }
        }
        Data.Db.Ado.BeginTran();
        foreach (var chunk in invoices.Chunk(100))
        {
            Data.Db.Insertable(chunk.ToList()).ExecuteCommand();
        }
        foreach (var chunk in lines.Chunk(100))
        {
            Data.Db.Insertable(chunk.ToList()).ExecuteCommand();
        }
        foreach (var chunk in orders.Chunk(100))
        {
            Data.Db.Insertable(chunk.ToList()).ExecuteCommand();
        }
        foreach (var chunk in orderLines.Chunk(100))
        {
            Data.Db.Insertable(chunk.ToList()).ExecuteCommand();
        }
        Data.Db.Ado.CommitTran();
        // 真正订货只有两次：进货单上 12 个、仓库订单上 24 个，各一次，并列取小的 → 12。
        // 哪一种单据、哪一段的建档清单没排除掉，都会多出「1 一次」，结果变成 1。
        Invoiced("P1", 12m);
        Ordered("P1", 24m);

        var row = await RecalculatedAsync("P1");

        Assert.Equal(12, row.HistoryQuantity);
        Assert.Equal((2, 1, 1, 1), (row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount));
        // 只查一个商品的那条路：P1 按 1 个出现过的候选单同样各超过一段。
        Assert.Equal(
            [
                new InnerQuantityCount(12, 1, ProductOrderInnerSources.SupplierInvoice),
                new InnerQuantityCount(24, 1, ProductOrderInnerSources.WarehouseOrder),
            ],
            await _db.Inners.LoadHistoryAsync("P1", CancellationToken.None));
    }

    [Fact]
    public async Task 仓库订单用同一个判法_不少于10行每行都订1个的整张不算_其余照常算()
    {
        // 每一种情况各用一批商品，头一个商品另外按 12 个订过一次。
        // 那张单上的行算进去了，是「1 一次、12 一次」，并列取小的 → 1；整张没算 → 12。
        Data.Db.Ado.BeginTran();
        // ---- 整张不算的 ----
        // 10 行，每行都订 1 个（比如每样 1 个的样品单）。
        Data.AddOrder(Old, Products("W", 10).Select(code => (code, 1m, (decimal?)null)));
        // 10 行都订 1 个，另有一行订 5 个的已经删除：删除的行不看。
        var extraDeleted = Data.AddOrder(Old, Products("R", 11).Select((code, index) => (code, index == 10 ? 5m : 1m, (decimal?)null)));
        Data.Db.Updateable<WareHouseOrderDetails>().SetColumns(line => line.IsDeleted == true)
            .Where(line => line.OrderGUID == extraDeleted && line.ProductCode == "R11").ExecuteCommand();
        // ---- 照常算的 ----
        // 9 行，都订 1 个：行数不够。
        Data.AddOrder(Old, Products("V", 9).Select(code => (code, 1m, (decimal?)null)));
        // 10 行，有一行订了 2 个。
        Data.AddOrder(Old, Products("Y", 10).Select((code, index) => (code, index == 9 ? 2m : 1m, (decimal?)null)));
        // 10 行都订 1 个，另有一行是仓库主动加的（订货数量 0、实发 3）：不是每一行都是 1。
        Data.AddOrder(Old, Products("Q", 11).Select((code, index) => (code, index == 10 ? 0m : 1m, index == 10 ? 3m : (decimal?)null)));
        // 10 行，有一行订货数量没填：同样不是每一行都是 1。
        var withBlank = Data.AddOrder(Old, Products("K", 10).Select(code => (code, 1m, (decimal?)null)));
        Data.Db.Updateable<WareHouseOrderDetails>().SetColumns(line => line.Quantity == null)
            .Where(line => line.OrderGUID == withBlank && line.ProductCode == "K10").ExecuteCommand();
        // 10 行都订 1 个，其中一行已经删除：剩下 9 行。
        var withDeleted = Data.AddOrder(Old, Products("J", 10).Select(code => (code, 1m, (decimal?)null)));
        Data.Db.Updateable<WareHouseOrderDetails>().SetColumns(line => line.IsDeleted == true)
            .Where(line => line.OrderGUID == withDeleted && line.ProductCode == "J10").ExecuteCommand();
        var probes = new[] { "W1", "R1", "V1", "Y1", "Q1", "K1", "J1" };
        foreach (var code in probes)
        {
            Ordered(code, 12m);
        }
        Data.Db.Ado.CommitTran();

        await _db.Inners.RecalculateAsync(CancellationToken.None);

        var effective = await _db.Inners.GetEffectiveAsync(probes);
        Assert.Equal((12, 12), (effective["W1"], effective["R1"]));
        Assert.Equal((1, 1, 1, 1, 1), (effective["V1"], effective["Y1"], effective["Q1"], effective["K1"], effective["J1"]));
        var row = (await _db.Inners.FindAsync("W1"))!;
        Assert.Equal(
            (ProductOrderInnerSources.WarehouseOrder, 1, 1, 0, 1),
            (row.Source, row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount));
        // 样品单上其余的商品没有订货记录。
        Assert.Null(await _db.Inners.FindAsync("W2"));
        // 点开看来源走的是只查一个商品的那条路：每一种情况都和夜里算的对得上。
        foreach (var code in probes)
        {
            var history = await _db.Inners.LoadHistoryAsync(code, CancellationToken.None);
            Assert.Equal((await _db.Inners.FindAsync(code))!.HistoryQuantity, StoreReorderRules.InnerFromHistory(history)?.Quantity);
            Assert.Equal(effective[code] == 1 ? 2 : 1, history.Sum(count => count.Count));
        }
    }

    [Fact]
    public async Task 已经算进去的单后来成了建档清单_下次重算改回来_总部手工改过的不动()
    {
        Data.Db.Ado.BeginTran();
        var listed = Products("C", 10);
        // 先只有 9 行：还不是建档清单，上面的商品都算成了 1。
        var invoice = InvoiceOf(listed.Take(9));
        Invoiced("C1", 12m);
        Invoiced("C2", 12m);
        Data.Db.Ado.CommitTran();
        Assert.Equal(new ProductOrderInnerRecalculation(9, 9, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
        var before = await _db.Inners.GetEffectiveAsync(["C1", "C2", "C3"]);
        Assert.Equal((1, 1, 1), (before["C1"], before["C2"], before["C3"]));
        // 总部把 C2 手工定成 6。
        Success(await SaveAsync(HeadOffice, "C2", 6));

        // 第 10 行补上：整张单成了建档清单。
        Data.AddInvoiceLine(invoice, listed[9], 1m);
        var result = await _db.Inners.RecalculateAsync(CancellationToken.None);

        // 9 个已有记录的商品都改了：C1、C2 回到真正订过的 12，其余 7 个没有订货记录了。第 10 个商品一直没有记录。
        Assert.Equal(new ProductOrderInnerRecalculation(9, 0, 9), result);
        var first = (await _db.Inners.FindAsync("C1"))!;
        Assert.Equal(12, first.HistoryQuantity);
        Assert.Equal((1, 12), (first.OrderLineCount, first.EffectiveQuantity));
        // 手工改过的：算出来的那几列跟着变，手工值和生效值不动。
        var manual = (await _db.Inners.FindAsync("C2"))!;
        Assert.Equal(12, manual.HistoryQuantity);
        Assert.Equal(6, manual.ManualQuantity);
        Assert.Equal(6, manual.EffectiveQuantity);
        var emptied = (await _db.Inners.FindAsync("C3"))!;
        Assert.Null(emptied.HistoryQuantity);
        Assert.Equal((ProductOrderInnerSources.None, 0, 1), (emptied.Source, emptied.OrderLineCount, emptied.EffectiveQuantity));
        Assert.Null(await _db.Inners.FindAsync("C10"));
        // 再算一遍什么都不写。
        Assert.Equal(new ProductOrderInnerRecalculation(9, 0, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
    }

    [Fact]
    public async Task 仓库订单_提交过的都算_只看分店订的数量_两种单据放在一起取小的()
    {
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1", minOrderQuantity: 6);
        // 已提交、配货中、已完成各一张，都订了 24；仓库实发了多少不看。
        Ordered("W1", 24m, flowStatus: 1);
        Ordered("W1", 24m, alloc: 30m, flowStatus: 3);
        Ordered("W1", 24m, alloc: 20m);

        var row = await RecalculatedAsync("W1");

        Assert.Equal(24, row.HistoryQuantity);
        Assert.Equal(6, row.ArchiveQuantity);
        Assert.Equal(
            (ProductOrderInnerSources.WarehouseOrder, 3, 3, 0, 3, 24),
            (row.Source, row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount, row.EffectiveQuantity));

        // 另一家店从澳洲供应商那边按 12 个订过两次：两种单据放在一起，取小的。
        Invoiced("W1", 12m, times: 2, storeCode: OtherStoreCode);
        row = await RecalculatedAsync("W1");

        Assert.Equal(12, row.HistoryQuantity);
        Assert.Equal(
            (ProductOrderInnerSources.SupplierInvoice, 5, 2, 2, 3, 12),
            (row.Source, row.OrderLineCount, row.MatchedLineCount, row.InvoiceLineCount, row.WarehouseOrderLineCount, row.EffectiveQuantity));
    }

    [Fact]
    public async Task 零散数量不算_偶尔补一两件不会把最小订货量拉下来()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Data.AddProduct("P2", supplierCode: Supplier);
        Data.Db.Ado.BeginTran();
        // P1：平时按 24 订。只出现过一次的 1 件不算；出现过两次的 6 件只占 21 行里的 2 行，不到一成，也不算。
        Invoiced("P1", 24m, times: 18);
        Invoiced("P1", 1m);
        Invoiced("P1", 6m, times: 2);
        // P2：同样两次 6 件，占 20 行里的 2 行，正好一成，算。
        Invoiced("P2", 24m, times: 18);
        Invoiced("P2", 6m, times: 2);
        Data.Db.Ado.CommitTran();

        await _db.Inners.RecalculateAsync(CancellationToken.None);

        var effective = await _db.Inners.GetEffectiveAsync(["P1", "P2"]);
        Assert.Equal((24, 6), (effective["P1"], effective["P2"]));
        var first = (await _db.Inners.FindAsync("P1"))!;
        Assert.Equal((21, 18), (first.OrderLineCount, first.MatchedLineCount));
    }

    [Fact]
    public async Task 没有订货记录的仓库商品用档案里的_其余当1_全公司只订过一次的先用那一次的数量()
    {
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1", minOrderQuantity: 6);
        Data.AddProduct("W2");
        _db.AddWarehouseProduct("W2");
        Data.AddProduct("P0", supplierCode: Supplier);
        Data.AddProduct("ONCE", supplierCode: Supplier);
        Invoiced("ONCE", 36m);

        // 夜里还没算到的（今天刚建的商品）：仓库商品先用档案里的，其余当 1。
        var before = await _db.Inners.GetEffectiveAsync(["W1", "W2", "P0", "ONCE"]);
        Assert.Equal((6, 1, 1, 1), (before["W1"], before["W2"], before["P0"], before["ONCE"]));

        var result = await _db.Inners.RecalculateAsync(CancellationToken.None);

        Assert.Equal((2, 2), (result.ProductCount, result.Inserted));
        var archive = (await _db.Inners.FindAsync("W1"))!;
        Assert.Null(archive.HistoryQuantity);
        Assert.Equal((ProductOrderInnerSources.WarehouseArchive, 0, 6), (archive.Source, archive.OrderLineCount, archive.EffectiveQuantity));
        var once = (await _db.Inners.FindAsync("ONCE"))!;
        Assert.Equal(36, once.HistoryQuantity);
        Assert.Equal((1, 1, 36), (once.OrderLineCount, once.MatchedLineCount, once.EffectiveQuantity));
        // 没订过、档案里也没填的不留记录，查出来是 1。传进去的每个编码都有值，重复的只算一个。
        Assert.Null(await _db.Inners.FindAsync("W2"));
        Assert.Null(await _db.Inners.FindAsync("P0"));
        var after = await _db.Inners.GetEffectiveAsync(["W1", "W2", "P0", "ONCE", "W1"]);
        Assert.Equal((6, 1, 1, 36, 4), (after["W1"], after["W2"], after["P0"], after["ONCE"], after.Count));
    }

    [Fact]
    public async Task 和仓库档案不一样的列给总部核对_可以点开看每个数量订过几次()
    {
        foreach (var code in new[] { "W1", "W2", "W3" })
        {
            Data.AddProduct(code);
        }
        _db.AddWarehouseProduct("W1", minOrderQuantity: 6);
        _db.AddWarehouseProduct("W2", minOrderQuantity: 12);
        _db.AddWarehouseProduct("W3", minOrderQuantity: 6);
        Ordered("W1", 12m, times: 3);
        Ordered("W1", 24m);
        Ordered("W2", 12m, times: 2);
        Ordered("W3", 12m, times: 2);
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        // W3 总部已经手工定过，不用再核对。
        Success(await SaveAsync(HeadOffice, "W3", 6));

        // 历史上一直按 12 订、档案里写的是 6：只有 W1。
        var page = Success(await _db.Queries.GetInnerMismatchesAsync(HeadOffice, null, 1, 50));
        var item = Assert.Single(page.Items);
        Assert.Equal(("W1", 12, "order", 4, 3, 1), (item.ProductCode, item.EffectiveQuantity, item.Source, item.OrderLineCount, item.MatchedLineCount, page.Total));
        Assert.Equal(12, item.HistoryQuantity);
        Assert.Equal(6, item.ArchiveQuantity);
        Assert.Empty(Success(await _db.Queries.GetInnerMismatchesAsync(HeadOffice, "W2", 1, 50)).Items);
        Assert.Single(Success(await _db.Queries.GetInnerMismatchesAsync(HeadOffice, "商品 W1", 1, 50)).Items);

        var detail = Success(await _db.Queries.GetInnerAsync(HeadOffice, "W1", CancellationToken.None));
        Assert.Equal([new ReorderInnerHistoryDto(12, 3, "order"), new ReorderInnerHistoryDto(24, 1, "order")], detail.History);
        Assert.Equal("商品 W1", detail.ProductName);
        // 还没有记录的商品也能点开：显示现在用的是几。
        Data.AddProduct("P0", supplierCode: Supplier);
        var empty = Success(await _db.Queries.GetInnerAsync(HeadOffice, "P0", CancellationToken.None));
        Assert.Equal((1, "none"), (empty.EffectiveQuantity, empty.Source));
        Assert.Empty(empty.History);

        // 分店看不到来源，也进不了核对清单。
        Assert.Equal(403, (await _db.Queries.GetInnerMismatchesAsync(Manager(), null, 1, 50)).StatusCode);
        Assert.Equal(403, (await _db.Queries.GetInnerAsync(Manager(), "W1", CancellationToken.None)).StatusCode);
        Assert.Equal(404, (await _db.Queries.GetInnerAsync(HeadOffice, "NO-SUCH", CancellationToken.None)).StatusCode);
    }
}
