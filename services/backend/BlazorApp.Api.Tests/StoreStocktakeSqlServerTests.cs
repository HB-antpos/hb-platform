using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Adjustments;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 盘点和自用损耗在真实 SQL Server 上的回归，只管 SQLite 测不出来的：SQL 翻译、唯一索引兜底、几个人同时点、
/// 两家店同时提交、和整店重算、销量统计抢锁。
/// </summary>
[Trait("Category", "SQL")]
public sealed class StoreStocktakeSqlServerTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data =
        new(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));
    private readonly StoreStocktakeScenario _shop;

    public StoreStocktakeSqlServerTests()
    {
        _data.AddScheduledTaskTables();
        _shop = new StoreStocktakeScenario(_data);
        _data.Enable(calculated: false);
    }

    public void Dispose() => _data.Dispose();

    private static DateTime At(int month, int day, int hour = 0, int minute = 0) => new(month >= 7 ? 2026 : 2027, month, day, hour, minute, 0);

    private decimal Quantity(string productCode, string setCodeId = "") => _data.Stock(productCode, setCodeId)!.Quantity;

    /// <summary>几个人同时点：各用各的连接，一起出发。</summary>
    private Task<T[]> AtOnceAsync<T>(params Func<StoreStocktakeScenario, Task<T>>[] actions)
    {
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = actions.Select(action => Task.Run(async () =>
        {
            var person = new StoreStocktakeScenario(_data, asAnotherPerson: true) { Photos = _shop.Photos };
            await start.Task;
            return await action(person);
        })).ToArray();
        start.SetResult();
        return Task.WhenAll(tasks);
    }

    private static T Ok<T>(StoreInventoryResult<T> result)
    {
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    [StoreInventorySqlServerFact]
    public async Task 从建区域到提交作废_登记到撤销_每个接口在真库上都跑得通()
    {
        _data.Db.Insertable(new HBLocalSupplier { Guid = "supplier-112", LocalSupplierCode = "112", Name = "Brazco" }).ExecuteCommand();
        _data.AddProduct("P1", supplierCode: "112");
        _data.Db.Updateable<Product>().SetColumns(row => row.PurchasePrice == 2.5m).Where(row => row.ProductCode == "P1").ExecuteCommand();
        _data.AddProduct("SET", barcode: "main", productType: 1, retailPrice: 12m);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.Db.Insertable(new StoreMultiCodeProduct
        {
            UUID = "smc", StoreCode = StoreCode, ProductCode = "P1", MultiCodeProductCode = "X1", MultiBarcode = "local", IsActive = true,
        }).ExecuteCommand();
        _data.AddInvoice(At(12, 1), [("P1", 60m), ("SET", 6m)]);
        _data.AddDailySales("P1", At(12, 10), 21);
        _shop.AddStoredCarton([("P1", 12), ("SET", 3)], childQuantities: $"{{\"{children[0]}\":1}}");
        _shop.AddStoredCarton([("P1", 12)]);
        // 签收来、没拆开重新封过的箱不算。
        var arrived = _shop.AddStoredCarton([("P1", 50)]);
        var arrivedAt = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>()
            .SetColumns(row => row.ReceivedAtUtc == arrivedAt)
            .SetColumns(row => row.SealedAtUtc == arrivedAt.AddDays(-1))
            .Where(row => row.CartonGUID == arrived)
            .ExecuteCommand();
        await _shop.MoveToAsync(At(12, 28, 10));

        // 区域
        var aisle3 = await _shop.AddAreaAsync("过道 3");
        var aisle7 = await _shop.AddAreaAsync("过道 7");
        var spare = await _shop.AddAreaAsync("多余");
        Assert.True(Ok(await _shop.Areas.RemoveAsync(Manager, spare)).Deleted);
        Assert.Equal(StoreInventoryErrorCodes.AreaNameExists, (await _shop.Areas.CreateAsync(Manager, new() { StoreCode = StoreCode, Name = "过道 3" })).ErrorCode);
        Assert.Equal([aisle7, aisle3], Ok(await _shop.Areas.SortAsync(Manager, new() { StoreCode = StoreCode, AreaGuids = [aisle7] })).Select(area => area.AreaGuid));
        Ok(await _shop.Areas.SaveThresholdsAsync(HeadOffice, new() { StoreCode = StoreCode, LargeQuantity = 5 }));
        Assert.Equal(5m, Ok(await _shop.Areas.GetThresholdsAsync(Manager, StoreCode)).LargeQuantity);

        // 盘过道 3，两天后盘过道 7
        // 箱里 3 件套装：1 件是单独的 c1，2 件是整套，c1 一共 3 件。
        var first = await _shop.CountAsync(aisle3, ("local", 5m), ("c1", 2m));
        Assert.Equal(5m, Quantity("SET", children[0]));
        _shop.Sell("P1", At(12, 29, 11), 2);
        await _shop.MoveToAsync(At(12, 30, 11));
        _shop.Sell("P1", At(12, 30, 9), 1);
        var count = await _shop.StartAsync(aisle7);
        Assert.Equal(("found", 24m), Ok(await _shop.Counts.LookupAsync(Manager, count, "9P1")) is var found ? (found.Status, found.Product!.StoredQuantity) : default);
        Assert.Equal((1m, At(12, 30, 9)), Ok(await _shop.Counts.GetSalesTodayAsync(Manager, StoreCode, "P1", "")) is var sold ? (sold.Quantity, sold.LastSoldAt!.Value) : default);
        await _shop.SaveAsync(count, Add("9P1", 7), Add("9P1", 1), Add(null, 4, "SET", children[1], box: 3));
        var unclaimed = Ok(await _shop.Counts.AddUnclaimedAsync(Manager, count, new() { EntryId = "u1", Code = "???", PhotoKey = StoreStockPhotoKeys.Create(StoreCode, At(12, 30)) }));
        var review = await _shop.ReviewAsync(count);
        var line = review.Lines.Single(item => item.ProductCode == "P1").Result!;
        // 8 + 箱里 24 + 过道 3 的 5 − 2 − 1。
        Assert.Equal((34m, 2m, 26m), (line.CountedQuantity, line.OtherAreaQuantity, line.SystemQuantity!.Value));
        Assert.Equal(1, review.PendingUnclaimedCount);
        await _shop.SubmitAsync(count);
        Assert.Equal((34m, 7m), (Quantity("P1"), Quantity("SET", children[1])));

        // 列表、明细、待认领、概况、预测校验
        Assert.Equal([count, first], Ok(await _shop.Queries.GetCountsAsync(Manager, new()
        {
            StoreCode = StoreCode, Status = "submitted", From = new DateOnly(2026, 12, 28), To = new DateOnly(2026, 12, 30),
        })).Items.Select(item => item.CountGuid));
        Assert.Equal(2, Ok(await _shop.Counts.GetAsync(Manager, count)).Lines.Count);
        Assert.Equal(1, Ok(await _shop.Queries.GetUnclaimedAsync(Manager, new() { StoreCode = StoreCode, Status = "pending" })).Total);
        Ok(await _shop.Queries.ResolveUnclaimedAsync(HeadOffice, unclaimed.UnclaimedGuid, new() { Action = "claim", ProductCode = "P1" }));
        var overview = Ok(await _shop.Areas.GetOverviewAsync(Manager, StoreCode));
        Assert.Equal((2, 2, 2, 2, 2, 27m, 0), (
            overview.AreaCount, overview.CountedAreaCountThisMonth, overview.ProductCount, overview.CountedProductCount,
            overview.StoredCartonCount, overview.StoredCartonQuantity, overview.PendingUnclaimedCount));
        var check = Ok(await _shop.ForecastCheck.GetAsync(HeadOffice, new() { StoreCode = StoreCode }));
        Assert.Equal((3, "Brazco"), (check.ComparedCount, check.Suppliers.Single(supplier => supplier.SupplierCode == "112").SupplierName));
        Assert.Equal("过道 7", Ok(await _shop.Stocks.GetDetailAsync(Manager, StoreCode, "P1")).Explanations.Single().Steps[0].Count!.AreaName);

        // 登记、撤销、列表、统计
        var lost = Ok(await _shop.Adjustments.CreateAsync(Manager, WriteOff("P1", 2, "r1")));
        Assert.Equal((32m, 32m), (Quantity("P1"), lost.Stock!.Quantity!.Value));
        Assert.Equal(1, Ok(await _shop.Adjustments.GetPageAsync(Manager, new()
        {
            StoreCode = StoreCode, Kinds = "write-off,store-use", Keyword = "9P1", From = new DateOnly(2026, 12, 30), To = new DateOnly(2026, 12, 30),
        })).Total);
        Assert.Equal(5m, Ok(await _shop.Adjustments.GetSummaryAsync(HeadOffice, new())).Rows.Single().Amount);
        Ok(await _shop.Adjustments.UndoAsync(Manager, lost.Adjustments.Single().AdjustmentGuid));
        Assert.Equal(34m, Quantity("P1"));

        // 停用、启用、作废，再整店重算
        Assert.False(Ok(await _shop.Areas.RemoveAsync(Manager, aisle3)).Deleted);
        Ok(await _shop.Areas.UpdateAsync(Manager, aisle3, new() { IsActive = true, Name = "过道 3B" }));
        Ok(await _shop.Submits.VoidAsync(Manager, count, new() { Status = "submitted", Reason = "重盘" }));
        Assert.Equal(26m, Quantity("P1"));
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal((26m, 5m), (Quantity("P1"), Quantity("SET", children[0])));
    }

    private static CreateAdjustmentRequest WriteOff(string productCode, decimal quantity, string requestId, string storeCode = StoreCode) =>
        new()
        {
            StoreCode = storeCode, RequestId = requestId, Kind = "write-off", ProductCode = productCode, Reason = "damaged",
            Items = [new AdjustmentItemRequest { Quantity = quantity }],
        };

    [StoreInventorySqlServerFact]
    public async Task 几个人同时点同一个区域_都进同一张单_同时往同一行录一件不丢_同一条到几遍只算一次()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        for (var round = 0; round < 5; round++)
        {
            var area = await _shop.AddAreaAsync($"过道 {round}");
            var guids = await AtOnceAsync(Enumerable.Repeat<Func<StoreStocktakeScenario, Task<string>>>(person => person.StartAsync(area), 5).ToArray());
            var count = Assert.Single(guids.Distinct());

            // 五台手机各录各的 2 件，另有同一条录入（网络重试）同时到了三遍。
            var retried = Add("9P1", 10);
            var entries = Enumerable.Range(0, 5).Select(_ => Add("9P1", 2)).Concat([retried, retried, retried]).ToList();
            var results = await AtOnceAsync(entries
                .Select(entry => (Func<StoreStocktakeScenario, Task<StocktakeEntriesResultDto>>)(person => person.SaveAsync(count, entry))).ToArray());
            Assert.Equal(6, results.Count(result => result.Results.Single().Status == "saved"));
            Assert.Equal(2, results.Count(result => result.Results.Single().Status == "duplicate"));
            Assert.Equal(20m, _shop.Line(count, "P1").ShelfQuantity);
            Assert.Equal(1, Ok(await _shop.Counts.GetAsync(Manager, count)).Count.LineCount);

            // 单品盘点不分区域，同一个人连点几次也只有一张；同事同时开的是同事自己的。
            var singles = await AtOnceAsync(Enumerable.Range(0, 6)
                .Select(index => (Func<StoreStocktakeScenario, Task<string>>)(person => person.StartAsync(null, index < 5 ? Manager : Staff))).ToArray());
            var single = Assert.Single(singles.Take(5).Distinct());
            Assert.NotEqual(single, singles[5]);
            Ok(await _shop.Submits.VoidAsync(Manager, single, new()));
            Ok(await _shop.Submits.VoidAsync(Staff, singles[5], new()));
        }
    }

    /// <summary>断网攒下的几条在路上耽搁了，信号一回来全涌进来：谁先拿到这张单的锁说不准。</summary>
    [StoreInventorySqlServerFact]
    public async Task 同一台手机先后录的几条一起到_谁先记下都和照着序号录一样()
    {
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        for (var round = 0; round < 5; round++)
        {
            var code = _data.AddProduct($"P{round}");
            StocktakeEntryRequest[] entries =
            [
                From("emma", 1, Add($"9{code}", 10)),
                From("emma", 2, Add($"9{code}", 8, mode: StoreStockCountEntryModes.Set)),
                From("emma", 3, Add($"9{code}", 3)),
                From("emma", 4, Add($"9{code}", 0, mode: StoreStockCountEntryModes.Remove)),
                From("emma", 5, Add($"9{code}", 6)),
            ];
            await AtOnceAsync(entries
                .Select(entry => (Func<StoreStocktakeScenario, Task<StocktakeEntriesResultDto>>)(person => person.SaveAsync(count, entry))).ToArray());
            var line = _shop.Line(count, code);
            Assert.Equal((6m, false), (line.ShelfQuantity, line.IsRemoved));
            Assert.Equal([1, 2, 3, 4, 5], StocktakeEntryLog.Parse(line.EntriesJson).Select(entry => entry.Sequence));
        }
    }

    /// <summary>后到的人读到区域还开着；他真去写之前，先到的人已经停用完了。他这次再停用一遍、或者只是改名，都不能动停用时刻。</summary>
    [StoreInventorySqlServerFact]
    public async Task 正要写的时候区域被别人停用了_后到的再停用或改名_停用时刻还是先到的_重新启用后那次盘点还算数()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 9));
        var area = await _shop.AddAreaAsync("过道 3");
        var other = await _shop.AddAreaAsync("过道 7");
        var count = await _shop.CountAsync(area, ("9P1", 5m));
        async Task LateAsync(DateTime first, DateTime late, SaveStocktakeAreaRequest request)
        {
            var context = _data.NewContext();
            var crossed = false;
            context.Db.Aop.OnLogExecuting = (sql, _) =>
            {
                // 停用要先拿分店锁；只改名不拿锁，直接写区域那一行。
                if (crossed || !(sql.Contains("sp_getapplock", StringComparison.Ordinal) || IsAreaUpdate(sql)))
                {
                    return;
                }
                crossed = true;
                _shop.SetClock(first);
                Ok(new StocktakeAreaService(_data.NewContext(), _data.Clock).UpdateAsync(Manager, area, new() { IsActive = false }).GetAwaiter().GetResult());
            };
            _shop.SetClock(late);
            Ok(await new StocktakeAreaService(context, _data.Clock).UpdateAsync(Manager, area, request));
            Assert.True(crossed);
        }
        static bool IsAreaUpdate(string sql) =>
            sql.TrimStart().StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase) && sql.Contains(nameof(StoreStockArea), StringComparison.Ordinal);
        (string, bool, DateTime?, DateTime?) State()
        {
            var row = _data.Db.Queryable<StoreStockArea>().First(item => item.AreaGuid == area);
            return (row.Name, row.IsActive, row.DeactivatedAt, _shop.Line(count, "P1").AreaClosedAt);
        }

        await LateAsync(At(1, 1, 10), At(1, 1, 10, 5), new() { IsActive = false });
        Assert.Equal(("过道 3", false, At(1, 1, 10), At(1, 1, 10)), State());
        Ok(await _shop.Areas.UpdateAsync(Manager, area, new() { IsActive = true }));
        Assert.Equal(("过道 3", true, null, null), State());

        await LateAsync(At(1, 1, 11), At(1, 1, 11, 5), new() { Name = "过道 3B" });
        Assert.Equal(("过道 3B", false, At(1, 1, 11), At(1, 1, 11)), State());
        Ok(await _shop.Areas.UpdateAsync(Manager, area, new() { IsActive = true }));
        Assert.Equal(("过道 3B", true, null, null), State());

        // 停用期间没盘过别处：再盘过道 7，照样带上过道 3B 的 5 件。
        await _shop.MoveToAsync(At(1, 1, 12));
        await _shop.CountAsync(other, ("9P1", 8m));
        Assert.Equal(13m, Quantity("P1"));
    }

    [StoreInventorySqlServerFact]
    public async Task 一家店两张提交过的单同时作废_排着队来_没有谁被当成死锁的牺牲方()
    {
        var codes = Enumerable.Range(1, 60).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        _data.AddInvoice(At(12, 1), codes.Select(code => ((string?)code, 10m)));
        await _shop.MoveToAsync(At(1, 1, 14));
        var areas = new[] { await _shop.AddAreaAsync("过道 3"), await _shop.AddAreaAsync("过道 7") };
        for (var round = 0; round < 6; round++)
        {
            var counts = new List<string>();
            foreach (var area in areas)
            {
                _shop.SetClock(At(1, 1, 14, 2 * round + counts.Count + 1));
                counts.Add(await _shop.CountAsync(area, codes.Select(code => ($"9{code}", 7m)).ToArray()));
            }
            Assert.Equal(14m, Quantity("P060"));

            var locks = 0;
            var voided = await Task.WhenAll(counts
                .Select(count =>
                {
                    var context = _data.NewContext();
                    context.Db.Aop.OnLogExecuting = (sql, _) => Interlocked.Add(ref locks, sql.Contains("sp_getapplock", StringComparison.Ordinal) ? 1 : 0);
                    var submits = new StocktakeSubmitService(context, _data.NewPosmContext(), _shop.Photos, _data.Clock);
                    return Task.Run(() => submits.VoidAsync(Manager, count, new()));
                })
                .ToList());

            Assert.All(voided, result => Assert.Equal("voided", Ok(result).Status));
            // 每张单各拿一次单子的锁、一次分店锁：从头重来过的会多拿。
            Assert.Equal(4, locks);
            Assert.All(codes, code => Assert.Equal(10m, Quantity(code)));
        }
    }

    /// <summary>最常见的情形：一家店几个人各盘各的过道，同样的商品几个过道都有，一直在录。</summary>
    [StoreInventorySqlServerFact]
    public async Task 一家店四个人同时盘四个过道_各录各的_没有一条要重来()
    {
        var codes = Enumerable.Range(1, 30).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        _data.AddInvoice(At(12, 1), codes.Select(code => ((string?)code, 100m)));
        await _shop.MoveToAsync(At(1, 1, 14));
        var counts = new List<string>();
        for (var aisle = 1; aisle <= 4; aisle++)
        {
            counts.Add(await _shop.StartAsync(await _shop.AddAreaAsync($"过道 {aisle}")));
        }
        await AtOnceAsync(counts.Select(count => (Func<StoreStocktakeScenario, Task<int>>)(async person =>
        {
            // 每人分十次录，每次几个商品；第二轮起都是在已有的行上加。
            foreach (var chunk in codes.Chunk(6).Concat(codes.Chunk(6)))
            {
                var saved = await person.SaveAsync(count, chunk.Select(code => Add(null, 2, code)).ToArray());
                Assert.All(saved.Results, result => Assert.Equal("saved", result.Status));
            }
            return 0;
        })).ToArray());
        foreach (var count in counts)
        {
            await _shop.SubmitAsync(count);
        }
        // 四个过道各 4 件。
        Assert.All(codes, code => Assert.Equal(16m, Quantity(code)));
    }

    /// <summary>录一条要是去读别的单正在写的行，就得等；几个人互相等，就有人被数据库当成死锁的牺牲方、整条退回重来。</summary>
    [StoreInventorySqlServerFact]
    public async Task 同事在别的过道录的还没写完_我这边录不用等()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var mine = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        var theirs = await _shop.StartAsync(await _shop.AddAreaAsync("过道 7"));
        await _shop.SaveAsync(theirs, Add("9P1", 1));
        var colleague = _data.NewContext().Db;
        await colleague.Ado.BeginTranAsync();
        await colleague.Ado.ExecuteCommandAsync(
            "UPDATE StoreStockCountLine SET ShelfQuantity = 2, CountedAt = DATEADD(second, 1, CountedAt) WHERE CountGuid = @theirs;", new { theirs });

        // 第一条是新的一行，第二条加在已有的行上。
        await _shop.SaveAsync(mine, Add("9P1", 3)).WaitAsync(TimeSpan.FromSeconds(10));
        await _shop.SaveAsync(mine, Add("9P1", 4)).WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(7m, _shop.Line(mine, "P1").ShelfQuantity);
        await colleague.Ado.RollbackTranAsync();
    }

    [StoreInventorySqlServerFact]
    public async Task 几个人同时提交同一张单_只生效一次_提交和作废撞上_库存和单子的状态对得上()
    {
        _data.AddProduct("P1");
        _data.AddInvoice(At(12, 1), [("P1", 10m)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        for (var round = 0; round < 5; round++)
        {
            _shop.SetClock(At(1, 1, 14, 2 * round));
            var count = await _shop.StartAsync(await _shop.AddAreaAsync($"过道 {round}"));
            await _shop.SaveAsync(count, Add("9P1", 1));
            var version = (await _shop.ReviewAsync(count)).Version;
            var submitted = await AtOnceAsync(Enumerable.Repeat<Func<StoreStocktakeScenario, Task<StoreInventoryResult<StocktakeCountSummaryDto>>>>(
                person => person.Submits.SubmitAsync(Manager, count, new() { Version = version }), 4).ToArray());
            Assert.All(submitted, result => Assert.Equal("submitted", Ok(result).Status));
            Assert.Single(_data.Movements(count));

            // 一个人提交、另一个人同时把它当「没提交的」丢掉：谁先谁算数，不会两头都成。
            _shop.SetClock(At(1, 1, 14, 2 * round + 1));
            var second = await _shop.StartAsync(await _shop.AddAreaAsync($"排队区 {round}"));
            await _shop.SaveAsync(second, Add("9P1", 1));
            version = (await _shop.ReviewAsync(second)).Version;
            var before = Quantity("P1");
            await AtOnceAsync(
                person => person.Submits.SubmitAsync(Manager, second, new() { Version = version }),
                person => person.Submits.VoidAsync(Manager, second, new() { Status = "in-progress" }));
            var status = Ok(await _shop.Counts.GetAsync(Manager, second)).Count.Status;
            Assert.Equal(status == "submitted" ? before + 1 : before, Quantity("P1"));
            Assert.Equal(status == "submitted" ? 1 : 0, _data.Movements(second).Count);
        }
    }

    [StoreInventorySqlServerFact]
    public async Task 同一笔登记同时到了几遍_只记一次_同时撤销只撤一次()
    {
        _data.AddProduct("P1");
        _data.AddInvoice(At(12, 1), [("P1", 10m)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        for (var round = 0; round < 5; round++)
        {
            var requestId = $"request-{round}";
            var created = await AtOnceAsync(Enumerable.Repeat<Func<StoreStocktakeScenario, Task<StoreInventoryResult<AdjustmentResultDto>>>>(
                person => person.Adjustments.CreateAsync(Manager, WriteOff("P1", 2, requestId)), 4).ToArray());
            var guid = Assert.Single(created.Select(result => Ok(result).Adjustments.Single().AdjustmentGuid).Distinct());
            Assert.Equal(8m, Quantity("P1"));
            var undone = await AtOnceAsync(Enumerable.Repeat<Func<StoreStocktakeScenario, Task<StoreInventoryResult<AdjustmentResultDto>>>>(
                person => person.Adjustments.UndoAsync(Manager, guid), 4).ToArray());
            Assert.All(undone, result => Assert.True(Ok(result).Adjustments.Single().IsReversed));
            Assert.Equal(10m, Quantity("P1"));
        }
    }

    [StoreInventorySqlServerFact]
    public async Task 两家店同时盘同样的商品_同时提交同时作废_互不等死()
    {
        _data.Enable(storeCode: OtherStoreCode, calculated: false);
        var codes = Enumerable.Range(1, 60).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        string[] stores = [StoreCode, OtherStoreCode];
        foreach (var store in stores)
        {
            _data.AddInvoice(At(12, 1), codes.Select(code => ((string?)code, 10m)), store);
        }
        _shop.SetClock(At(1, 1, 14));
        foreach (var store in stores)
        {
            await _shop.RefreshAsync(store);
        }
        StoreInventoryOperator Person(string store) => StoreStocktakeScenario.Operator($"u-{store}", store, store);
        var areas = new Dictionary<string, string>();
        foreach (var store in stores)
        {
            areas[store] = Ok(await _shop.Areas.CreateAsync(Person(store), new() { StoreCode = store, Name = "过道 3" })).AreaGuid;
        }
        for (var round = 0; round < 6; round++)
        {
            _shop.SetClock(At(1, 1, 14, round + 1));
            var counts = new List<(string Store, string Guid, string Version)>();
            foreach (var store in stores)
            {
                var guid = Ok(await _shop.Counts.StartAsync(Person(store), new() { StoreCode = store, AreaGuid = areas[store] })).Count.CountGuid;
                foreach (var chunk in codes.Chunk(40))
                {
                    Ok(await _shop.Counts.SaveEntriesAsync(Person(store), guid, new() { Entries = [.. chunk.Select(code => Add(null, 7, code))] }));
                }
                counts.Add((store, guid, Ok(await _shop.Submits.ReviewAsync(Person(store), guid)).Version));
            }
            var submitted = await AtOnceAsync(counts
                .Select(count => (Func<StoreStocktakeScenario, Task<StoreInventoryResult<StocktakeCountSummaryDto>>>)(person =>
                    person.Submits.SubmitAsync(Person(count.Store), count.Guid, new() { Version = count.Version })))
                .ToArray());
            Assert.All(submitted, result => Assert.Equal(60, Ok(result).LineCount));
            Assert.All(stores, store => Assert.Equal(7m, _data.Stock("P060", storeCode: store)!.Quantity));
            var voided = await AtOnceAsync(counts
                .Select(count => (Func<StoreStocktakeScenario, Task<StoreInventoryResult<StocktakeCountSummaryDto>>>)(person =>
                    person.Submits.VoidAsync(Person(count.Store), count.Guid, new())))
                .ToArray());
            Assert.All(voided, result => Ok(result));
            Assert.All(stores, store => Assert.Equal(10m, _data.Stock("P001", storeCode: store)!.Quantity));
        }
    }

    /// <summary>真的造一个死锁，并让提交盘点的这一方当牺牲方：它自己从头再来一次，人不用再点。</summary>
    [StoreInventorySqlServerFact]
    public async Task 提交时被数据库挑中当死锁的牺牲方_自动重来_只生效一次()
    {
        _data.AddProduct("P1");
        _data.AddInvoice(At(12, 1), [("P1", 10m)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.SaveAsync(count, Add("9P1", 6));
        var version = (await _shop.ReviewAsync(count)).Version;

        // 提交的一方写完盘点行、正要去动库存行时，另一边抢先占住库存行，再反过来要盘点行：两边互相等。
        var other = _data.NewContext().Db;
        var context = _data.NewContext();
        Task? crossing = null;
        var attempts = 0;
        context.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (!sql.TrimStart().StartsWith("INSERT", StringComparison.OrdinalIgnoreCase)
                || !sql.Contains(nameof(StoreStockMovement), StringComparison.Ordinal))
            {
                return;
            }
            attempts++;
            if (crossing != null)
            {
                return;
            }
            other.Ado.BeginTran();
            other.Ado.ExecuteCommand("SET DEADLOCK_PRIORITY HIGH; UPDATE StoreStock SET UpdatedAtUtc = UpdatedAtUtc;");
            crossing = Task.Run(async () =>
            {
                await other.Ado.ExecuteCommandAsync("UPDATE StoreStockCountLine SET UpdatedAtUtc = UpdatedAtUtc;");
                await other.Ado.CommitTranAsync();
            });
        };

        var submitted = await new StocktakeSubmitService(context, _data.PosmContext, _shop.Photos, _data.Clock)
            .SubmitAsync(Manager, count, new() { Version = version });

        Assert.Equal("submitted", Ok(submitted).Status);
        await crossing!;
        Assert.Equal(2, attempts);
        Assert.Equal((6m, 1), (Quantity("P1"), _data.Movements(count).Count));
    }

    [StoreInventorySqlServerFact]
    public async Task 整店重算时有人提交盘点_有人停用区域_这一次盘点不会丢()
    {
        var codes = Enumerable.Range(1, 200).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        _data.AddInvoice(At(12, 1), codes.Select(code => ((string?)code, 10m)));
        await _shop.MoveToAsync(At(1, 1, 14));
        var yesterday = At(12, 31);
        for (var round = 1; round <= 4; round++)
        {
            _shop.SetClock(At(1, 1, 14, round));
            var area = await _shop.AddAreaAsync($"过道 {round}");
            var spare = await _shop.AddAreaAsync($"备用 {round}");
            await _shop.CountAsync(spare, ("9P150", 1m));
            var count = await _shop.StartAsync(area);
            await _shop.SaveAsync(count, Add("9P001", 3));
            var version = (await _shop.ReviewAsync(count)).Version;
            // 把日期拨回昨天，下一次就会整店重算。
            _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.StockDate == yesterday).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
            var refresher = new StoreInventoryRefresher(
                _data.NewContext(), _data.PosmContext, _data.Clock, NullLogger<StoreInventoryRefresher>.Instance);
            var refresh = Task.Run(() => refresher.RefreshAsync(StoreCode, CancellationToken.None));
            await AtOnceAsync<object>(
                async person => Ok(await person.Submits.SubmitAsync(Manager, count, new() { Version = version })),
                async person => Ok(await person.Areas.UpdateAsync(Manager, spare, new() { IsActive = false })));

            Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await refresh);
            Assert.Equal((StoreStockSources.Counted, 3m * round), (_data.Stock("P001")!.Source, Quantity("P001")));
            Assert.Equal(10m, Quantity("P200"));
            Assert.All(
                _data.Db.Queryable<StoreStockCountLine>().Where(line => line.AreaGuid == spare).ToList(), line => Assert.NotNull(line.AreaClosedAt));
        }
    }

    /// <summary>
    /// 订单的箱发走了，撤销那张订单的入库要拦；别的店正在入库、还没提交的流水不能让它跟着等。
    /// 端到端的各种情况在 <see cref="StoreStocktakeCartonTests"/>，这里只看那条查询在真库上跑得通、不扫别的店。
    /// </summary>
    [StoreInventorySqlServerFact]
    public async Task 订单的箱发走了_撤销入库被拦_箱收回来就放行_不用等别的店()
    {
        _data.AddProduct("P1");
        var order = _data.AddOrder(At(12, 30), [("P1", 10m, 10m)]);
        var received = await _data.ReceiveAsync("order", order);
        Assert.True(received.Success, received.Message);

        StoreStockMovement Transfer(int type, string storeCode) => new()
        {
            MovementGuid = $"move-{Next()}",
            BatchGuid = $"hop-{Next()}",
            StoreCode = storeCode,
            ProductCode = "P1",
            MovementType = type,
            Quantity = type == StoreStockMovementTypes.TransferOut ? -10m : 10m,
            OccurredAtUtc = _data.Clock.Now.UtcDateTime,
            EffectiveAt = At(1, 1, 14, 30),
            SourceGuid = "carton-1",
            SourceLineGuid = order,
            SourceNo = "BX001",
            Method = StoreStockReceiveMethods.Manual,
            OperatorName = "Lily",
        };
        Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoAsync() => _data.Receipts
            .UndoAsync(StoreInventoryTestDatabase.Operator(), "order", order, new UndoReceiptRequest { Reason = StoreStockUndoReasons.GoodsReturned })
            .WaitAsync(TimeSpan.FromSeconds(10));
        _data.Db.Insertable(Transfer(StoreStockMovementTypes.TransferOut, StoreCode)).ExecuteCommand();

        // 别的店也在收这只箱，写了流水还没提交。
        var other = _data.NewContext().Db;
        await other.Ado.BeginTranAsync();
        await other.Insertable(Transfer(StoreStockMovementTypes.TransferIn, OtherStoreCode)).ExecuteCommandAsync();

        var blocked = await UndoAsync();
        Assert.Equal((409, StoreInventoryErrorCodes.UndoDispatchFirst), (blocked.StatusCode, blocked.ErrorCode));
        Assert.Contains("BX001", blocked.Message, StringComparison.Ordinal);

        _data.Db.Insertable(Transfer(StoreStockMovementTypes.TransferIn, StoreCode)).ExecuteCommand();
        Ok(await UndoAsync());
        await other.Ado.RollbackTranAsync();
    }

    /// <summary>当天的销量统计每半小时把当天的行整个重写一遍，要跑一两分钟；这期间店里核对、提交、登记都不能跟着等。</summary>
    [StoreInventorySqlServerFact]
    public async Task 销量统计正在重写当天_核对提交和登记都不用等()
    {
        _data.AddProduct("P1");
        _data.AddInvoice(At(12, 1), [("P1", 10m)]);
        _shop.Sell("P1", At(1, 1, 9), 3);
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.SaveAsync(count, Add("9P1", 6));

        // 统计那边：当天的行删光、写回新数，就是还没提交。
        var statistics = _data.NewContext().Db;
        await statistics.Ado.BeginTranAsync();
        await statistics.Deleteable<ProductStoreDailySalesStatistic>().Where(row => row.Date == Today).ExecuteCommandAsync();
        await statistics.Insertable(new ProductStoreDailySalesStatistic
        {
            Date = Today, BranchCode = StoreCode, SupplierCode = "200", ProductCode = "P1", TotalQuantity = 5,
        }).ExecuteCommandAsync();

        var line = Assert.Single((await _shop.ReviewAsync(count).WaitAsync(TimeSpan.FromSeconds(10))).Lines).Result!;
        Assert.Equal((7m, -1m), (line.SystemQuantity!.Value, line.Difference!.Value));
        await _shop.SubmitAsync(count).WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(6m, Quantity("P1"));
        _shop.SetClock(At(1, 1, 14, 5));
        Ok(await _shop.Adjustments.CreateAsync(Manager, WriteOff("P1", 1, "r1")).WaitAsync(TimeSpan.FromSeconds(10)));
        Assert.Equal(5m, Quantity("P1"));
        await statistics.Ado.RollbackTranAsync();
    }
}
