using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Adjustments;
using BlazorApp.Shared.Models;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Metadata.Profiles.Exif;
using SixLabors.ImageSharp.PixelFormats;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>自用、损耗、其它入库、其它出库的登记、撤销、列表、统计和照片（方案 3.6、3.7）。现在是悉尼 2027-01-01 14:30。</summary>
public sealed class StoreStockAdjustmentTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();
    private readonly StoreStocktakeScenario _shop;

    public StoreStockAdjustmentTests()
    {
        _data.AddScheduledTaskTables();
        _shop = new StoreStocktakeScenario(_data);
        _data.Enable(calculated: false);
    }

    public void Dispose() => _data.Dispose();

    private static DateTime At(int month, int day, int hour = 0, int minute = 0) => new(month >= 7 ? 2026 : 2027, month, day, hour, minute, 0);

    private decimal Quantity(string productCode, string setCodeId = "") => _data.Stock(productCode, setCodeId)!.Quantity;

    private static CreateAdjustmentRequest Request(
        string kind, string reason, decimal quantity, string productCode = "P1", string? setCodeId = null, string? requestId = null) =>
        new()
        {
            StoreCode = StoreCode,
            RequestId = requestId ?? $"request-{Next()}",
            Kind = kind,
            ProductCode = productCode,
            Items = [new AdjustmentItemRequest { SetCodeId = setCodeId, Quantity = quantity }],
            Reason = reason,
        };

    private async Task<AdjustmentResultDto> CreateAsync(CreateAdjustmentRequest request, StoreInventoryOperator? op = null)
    {
        var created = await _shop.Adjustments.CreateAsync(op ?? Manager, request);
        Assert.True(created.Success, created.Message);
        return created.Data!;
    }

    private async Task AddProductWithStockAsync(decimal received = 14m, decimal cost = 2.5m)
    {
        _data.AddProduct("P1", itemNumber: "KI102233");
        _data.Db.Updateable<Product>().SetColumns(row => row.PurchasePrice == cost).Where(row => row.ProductCode == "P1").ExecuteCommand();
        _data.AddInvoice(At(12, 1), [("P1", received)]);
        await _shop.RefreshAsync();
    }

    [Fact]
    public async Task 登记损耗2件立刻减2_撤销后恢复_统计里有这一笔_撤销后没有()
    {
        await AddProductWithStockAsync();
        Assert.Equal(14m, Quantity("P1"));

        var request = Request("write-off", "damaged", 2);
        request.Note = " 摔坏了 ";
        var created = await CreateAsync(request);
        Assert.Equal((12m, 12m), (Quantity("P1"), created.Stock!.Quantity!.Value));
        var adjustment = Assert.Single(created.Adjustments);
        Assert.Equal(("write-off", "damaged", "摔坏了", 2m, 5m, "Lily", At(1, 1, 14, 30)), (
            adjustment.Kind, adjustment.Reason, adjustment.Note, adjustment.Quantity, adjustment.Amount!.Value,
            adjustment.OperatorName, adjustment.OccurredAt));
        var summary = (await _shop.Adjustments.GetSummaryAsync(Manager, new() { StoreCode = StoreCode })).Data!;
        Assert.Equal((new DateOnly(2027, 1, 1), new DateOnly(2027, 1, 1)), (summary.From, summary.To));
        var row = Assert.Single(summary.Rows);
        Assert.Equal((StoreCode, "write-off", "damaged", 1, 2m, 5m, 0), (
            row.StoreCode, row.Kind, row.Reason, row.Count, row.Quantity, row.Amount!.Value, row.MissingCostCount));

        // 流水和「怎么算出来的」都看得到。
        var movement = (await _shop.Stocks.GetMovementsAsync(
            Manager, new StockMovementQuery { StoreCode = StoreCode, ProductCode = "P1" })).Data!.Items[0];
        Assert.Equal(("write-off", -2m, "damaged", "摔坏了"), (movement.Kind, movement.Quantity, movement.Reason, movement.Note));

        var undone = (await _shop.Adjustments.UndoAsync(Manager, adjustment.AdjustmentGuid)).Data!;
        Assert.Equal((14m, 14m, true), (Quantity("P1"), undone.Stock!.Quantity!.Value, Assert.Single(undone.Adjustments).IsReversed));
        Assert.Empty((await _shop.Adjustments.GetSummaryAsync(Manager, new() { StoreCode = StoreCode })).Data!.Rows);
        // 记录不删：列表里还在、标了已撤销，流水里多一条 +2。
        var listed = Assert.Single((await _shop.Adjustments.GetPageAsync(Manager, new() { StoreCode = StoreCode })).Data!.Items);
        Assert.Equal((true, "Lily", At(1, 1, 14, 30)), (listed.IsReversed, listed.ReversedByName, listed.ReversedAt!.Value));
        Assert.Equal([(-2m, true), (2m, false)], _data.Db.Queryable<StoreStockMovement>()
            .Where(item => item.ProductCode == "P1").OrderBy(item => item.Quantity).ToList().Select(item => (item.Quantity, item.IsReversed)));
        // 再撤销一次，不会多退。
        Assert.True((await _shop.Adjustments.UndoAsync(Manager, adjustment.AdjustmentGuid)).Success);
        Assert.Equal(14m, Quantity("P1"));
        // 第二天整店重算，还是对的。
        await _shop.MoveToAsync(At(1, 2, 7));
        Assert.Equal(14m, Quantity("P1"));
    }

    [Fact]
    public async Task 其它入库加_其它出库和自用减_整店重算后一样()
    {
        await AddProductWithStockAsync(received: 10m);
        await CreateAsync(Request("other-in", "gift", 6));
        await CreateAsync(Request("other-out", "return-to-supplier", 1.5m));
        await CreateAsync(Request("store-use", "cleaning", 1));
        Assert.Equal(13.5m, Quantity("P1"));

        await _shop.MoveToAsync(At(1, 2, 7));
        Assert.Equal(13.5m, Quantity("P1"));
        Assert.Equal(
            [("store-use", "cleaning"), ("other-in", "gift"), ("other-out", "return-to-supplier")],
            (await _shop.Adjustments.GetSummaryAsync(Manager, new() { StoreCode = StoreCode })).Data!.Rows.Select(row => (row.Kind, row.Reason)));
    }

    [Fact]
    public async Task 同一次登记到了几遍只记一次_编号拿去登记别的不收()
    {
        await AddProductWithStockAsync();
        var request = Request("store-use", "cleaning", 3, requestId: "r1");
        var first = await CreateAsync(request);
        // 库存期间又变了，再到一遍的还是那一笔。
        await CreateAsync(Request("write-off", "stolen", 1));
        var again = await CreateAsync(request);

        Assert.Equal(first.Adjustments.Single(), again.Adjustments.Single() with { PhotoUrls = first.Adjustments.Single().PhotoUrls });
        Assert.Equal((10m, 10m), (Quantity("P1"), again.Stock!.Quantity!.Value));
        var conflict = await _shop.Adjustments.CreateAsync(Manager, Request("write-off", "damaged", 3, requestId: "r1"));
        Assert.Equal((409, StoreInventoryErrorCodes.AdjustmentConflict), (conflict.StatusCode, conflict.ErrorCode));
    }

    [Fact]
    public async Task 套装一次登记几个子项_各扣各的_没说子项的不收()
    {
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "small", "big");
        _data.AddInvoice(At(12, 1), [("SET", 5m)]);
        await _shop.RefreshAsync();
        var lookup = (await _shop.Adjustments.LookupAsync(Manager, StoreCode, "main", null)).Data!;
        Assert.Equal(("choose-child", 2), (lookup.Status, lookup.Product!.Children.Count));
        var scanned = (await _shop.Adjustments.LookupAsync(Manager, StoreCode, "big", null)).Data!;
        Assert.Equal(("found", children[1]), (scanned.Status, scanned.SetCodeId));

        var request = Request("write-off", "damaged", 2, "SET", children[0]);
        request.Items!.Add(new AdjustmentItemRequest { SetCodeId = children[1], Quantity = 1 });
        var created = await CreateAsync(request);
        Assert.Equal((2, 3m, 4m), (created.Adjustments.Count, Quantity("SET", children[0]), Quantity("SET", children[1])));
        Assert.Equal(2, (await CreateAsync(request)).Adjustments.Count);
        Assert.Equal(3m, Quantity("SET", children[0]));

        foreach (var items in new List<AdjustmentItemRequest>[]
        {
            [], [new() { Quantity = 1 }], [new() { SetCodeId = "???", Quantity = 1 }],
            [new() { SetCodeId = children[0], Quantity = 1 }, new() { SetCodeId = children[0], Quantity = 1 }],
        })
        {
            var invalid = Request("write-off", "damaged", 1, "SET");
            invalid.Items = items;
            Assert.Equal(400, (await _shop.Adjustments.CreateAsync(Manager, invalid)).StatusCode);
        }
        // 撤销其中一个子项，另一个不动。
        await _shop.Adjustments.UndoAsync(Manager, created.Adjustments.Single(item => item.SetCodeId == children[0]).AdjustmentGuid);
        Assert.Equal((5m, 4m), (Quantity("SET", children[0]), Quantity("SET", children[1])));
    }

    [Fact]
    public async Task 没有库存数据的商品_损耗也能登记_只进统计_其它入库让它从此有数()
    {
        _data.AddProduct("P1");
        await _shop.RefreshAsync();
        Assert.Equal(("found", "none"), ((await _shop.Adjustments.LookupAsync(Manager, StoreCode, "9P1", null)).Data is { } found
            ? (found.Status, found.Product!.Source) : default));

        var lost = await CreateAsync(Request("write-off", "expired", 2));
        Assert.Null(lost.Adjustments.Single().Amount); // 没录进货价
        Assert.Equal("none", lost.Stock!.Source);
        Assert.Equal((1, 2m, 0m, 1), (await _shop.Adjustments.GetSummaryAsync(Manager, new())).Data!.Rows.Single() is var row
            ? (row.Count, row.Quantity, row.Amount!.Value, row.MissingCostCount) : default);

        // 第二天收到 5 件没单据的：从此有数，之前那笔损耗发生在有数之前，不扣。
        await _shop.MoveToAsync(At(1, 2, 10));
        var received = await CreateAsync(Request("other-in", "no-document", 5));
        Assert.Equal(("predicted", 5m, 5m), (received.Stock!.Source, received.Stock.Quantity!.Value, Quantity("P1")));
        await CreateAsync(Request("write-off", "damaged", 1));
        Assert.Equal(4m, Quantity("P1"));
    }

    [Fact]
    public async Task 登记超过现有库存的也收_盘过的商品照实数减()
    {
        await AddProductWithStockAsync(received: 3m);
        await CreateAsync(Request("write-off", "damaged", 5));
        // 预测口径不显示负数，标成卖超；盘过之后是实数，该是几就是几。
        Assert.True(_data.Stock("P1")!.IsOversold);
        _shop.SetClock(At(1, 1, 14, 35));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 4m));
        Assert.Equal(4m, Quantity("P1"));
        _shop.SetClock(At(1, 1, 14, 40));
        await CreateAsync(Request("store-use", "display", 1));
        Assert.Equal(3m, Quantity("P1"));
    }

    [Fact]
    public async Task 类型原因数量备注照片不对的不收_无码商品不管库存()
    {
        await AddProductWithStockAsync();
        _data.AddProduct("OPEN", itemNumber: "OpenItem");
        CreateAdjustmentRequest With(Action<CreateAdjustmentRequest> change)
        {
            var request = Request("write-off", "damaged", 1);
            change(request);
            return request;
        }
        foreach (var request in new[]
        {
            With(item => item.Kind = "transfer-in"), With(item => item.Kind = null), With(item => item.Reason = "gift"), With(item => item.Reason = null),
            With(item => item.Items![0].Quantity = 0), With(item => item.Items![0].Quantity = -1), With(item => item.Items![0].Quantity = 1.234m),
            With(item => item.Items![0].Quantity = 100_001), With(item => item.Items = null), With(item => item.RequestId = " "),
            With(item => item.Note = new string('字', 301)),
            With(item => item.PhotoKeys = [StoreStockPhotoKeys.Create(OtherStoreCode, At(1, 1))]),
            With(item => item.PhotoKeys = ["store-inventory/1013/../secrets.jpg"]),
            With(item => item.PhotoKeys = [.. Enumerable.Range(0, 4).Select(_ => StoreStockPhotoKeys.Create(StoreCode, At(1, 1)))]),
        })
        {
            Assert.Equal(400, (await _shop.Adjustments.CreateAsync(Manager, request)).StatusCode);
        }
        Assert.Equal(404, (await _shop.Adjustments.CreateAsync(Manager, With(item => item.ProductCode = "OPEN"))).StatusCode);
        Assert.Equal(404, (await _shop.Adjustments.CreateAsync(Manager, With(item => item.ProductCode = "???"))).StatusCode);
        Assert.Equal("not-tracked", (await _shop.Adjustments.LookupAsync(Manager, StoreCode, "OpenItem", null)).Data!.Status);
        Assert.Equal("not-found", (await _shop.Adjustments.LookupAsync(Manager, StoreCode, "???", null)).Data!.Status);
        Assert.Equal(400, (await _shop.Adjustments.LookupAsync(Manager, StoreCode, " ", null)).StatusCode);
        Assert.Equal(14m, Quantity("P1"));
        Assert.Empty(_data.Db.Queryable<StoreStockAdjustment>().ToList());
    }

    [Fact]
    public async Task 店员能登记能撤销_看不到金额_只有管理权限的和别的店的不行()
    {
        await AddProductWithStockAsync();
        var created = await CreateAsync(Request("write-off", "damaged", 2), Staff);
        Assert.Null(created.Adjustments.Single().Amount);
        Assert.Null((await _shop.Adjustments.GetPageAsync(Staff, new() { StoreCode = StoreCode })).Data!.Items.Single().Amount);
        Assert.Null((await _shop.Adjustments.GetSummaryAsync(Staff, new())).Data!.Rows.Single().Amount);
        Assert.Equal(5m, (await _shop.Adjustments.GetSummaryAsync(HeadOffice, new())).Data!.Rows.Single().Amount);

        var guid = created.Adjustments.Single().AdjustmentGuid;
        foreach (var op in new[] { HeadOffice, StoreInventoryTestDatabase.Operator() })
        {
            Assert.Equal(403, (await _shop.Adjustments.CreateAsync(op, Request("write-off", "damaged", 1))).StatusCode);
            Assert.Equal(403, (await _shop.Adjustments.UndoAsync(op, guid)).StatusCode);
        }
        var outsider = StoreStocktakeScenario.Operator("u-bob", "Bob", OtherStoreCode);
        Assert.Equal(403, (await _shop.Adjustments.CreateAsync(outsider, Request("write-off", "damaged", 1))).StatusCode);
        Assert.Equal((404, StoreInventoryErrorCodes.AdjustmentNotFound), (await _shop.Adjustments.UndoAsync(outsider, guid)) is var hidden
            ? (hidden.StatusCode, hidden.ErrorCode) : default);
        Assert.Equal(404, (await _shop.Adjustments.UndoAsync(Manager, "???")).StatusCode);
        Assert.Equal(12m, Quantity("P1"));
        Assert.True((await _shop.Adjustments.UndoAsync(Staff, guid)).Success);
    }

    [Fact]
    public async Task 列表按类型原因日期关键字筛_统计能看几家店_日期范围有上限()
    {
        await AddProductWithStockAsync();
        _data.AddProduct("P2", itemNumber: "ZZ9");
        _data.Enable(storeCode: OtherStoreCode);
        _shop.SetClock(At(12, 20, 10));
        await CreateAsync(Request("write-off", "damaged", 1));
        _shop.SetClock(At(1, 1, 23, 30));
        await CreateAsync(Request("store-use", "office", 2));
        _shop.SetClock(At(1, 1, 23, 31));
        await CreateAsync(Request("other-in", "gift", 3, "P2"));
        var both = StoreStocktakeScenario.Operator("u-lily", "Lily", StoreCode, OtherStoreCode);
        var other = Request("write-off", "stolen", 4);
        other.StoreCode = OtherStoreCode;
        await CreateAsync(other, both);

        async Task<string[]> ListAsync(AdjustmentQuery query)
        {
            query.StoreCode = StoreCode;
            return (await _shop.Adjustments.GetPageAsync(Manager, query)).Data!.Items.Select(item => item.Reason).ToArray();
        }
        Assert.Equal(["gift", "office", "damaged"], await ListAsync(new()));
        Assert.Equal(["office", "damaged"], await ListAsync(new() { Kinds = "store-use, write-off" }));
        Assert.Equal(["damaged"], await ListAsync(new() { Reason = "damaged" }));
        // 23:30 登记的算当天（分店当地日期）。
        Assert.Equal(["gift", "office"], await ListAsync(new() { From = new DateOnly(2027, 1, 1), To = new DateOnly(2027, 1, 1) }));
        Assert.Equal(["gift"], await ListAsync(new() { Keyword = "ZZ9" }));
        Assert.Equal(["damaged"], await ListAsync(new() { Page = 3, PageSize = 1 }));
        Assert.Equal(400, (await _shop.Adjustments.GetPageAsync(Manager, new() { StoreCode = StoreCode, Kinds = "count" })).StatusCode);

        Task<StoreInventoryResult<AdjustmentSummaryDto>> SummaryAsync(DateOnly from, DateOnly to) =>
            _shop.Adjustments.GetSummaryAsync(both, new() { From = from, To = to });
        Assert.Equal(
            [(StoreCode, "office", 2m), (StoreCode, "damaged", 1m), (StoreCode, "gift", 3m), (OtherStoreCode, "stolen", 4m)],
            (await SummaryAsync(new(2026, 12, 1), new(2027, 1, 1))).Data!.Rows.Select(row => (row.StoreCode, row.Reason, row.Quantity)));
        Assert.Equal(400, (await SummaryAsync(new(2025, 1, 1), new(2027, 1, 1))).StatusCode);
        Assert.Equal(400, (await SummaryAsync(new(2027, 1, 2), new(2027, 1, 1))).StatusCode);
    }

    // ---- 照片 ----

    [Fact]
    public async Task 照片_转正缩小去掉拍摄地点再存_只认自己店的编号_坏图和没权限的不收()
    {
        using var picture = new Image<Rgb24>(2400, 1200);
        picture.Metadata.ExifProfile = new ExifProfile();
        picture.Metadata.ExifProfile.SetValue(ExifTag.Orientation, (ushort)6); // 竖着拍的
        picture.Metadata.ExifProfile.SetValue(ExifTag.GPSLatitudeRef, "S");
        using var file = new MemoryStream();
        picture.SaveAsJpeg(file);

        var uploaded = (await _shop.PhotoUploads.UploadAsync(Staff, StoreCode, file.ToArray(), CancellationToken.None)).Data!;
        Assert.StartsWith($"store-inventory/{StoreCode}/202701/", uploaded.PhotoKey);
        Assert.Equal($"https://photos.test/{uploaded.PhotoKey}", uploaded.PhotoUrl);
        using var saved = Image.Load(_shop.Photos.Saved[uploaded.PhotoKey]);
        Assert.Equal((800, 1600), (saved.Width, saved.Height));
        Assert.Null(saved.Metadata.ExifProfile);

        await AddProductWithStockAsync();
        var request = Request("write-off", "damaged", 1);
        request.PhotoKeys = [uploaded.PhotoKey];
        Assert.Equal([uploaded.PhotoUrl], (await CreateAsync(request)).Adjustments.Single().PhotoUrls);

        async Task<(int, string?)> UploadAsync(StoreInventoryOperator op, byte[] content)
        {
            var result = await _shop.PhotoUploads.UploadAsync(op, StoreCode, content, CancellationToken.None);
            return (result.StatusCode, result.ErrorCode);
        }
        Assert.Equal((400, StoreInventoryErrorCodes.PhotoInvalid), await UploadAsync(Manager, []));
        Assert.Equal((400, StoreInventoryErrorCodes.PhotoInvalid), await UploadAsync(Manager, [1, 2, 3, 4]));
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), await UploadAsync(HeadOffice, file.ToArray()));
        _shop.Photos.Fails = true;
        Assert.Equal((503, StoreInventoryErrorCodes.PhotoStorageFailed), await UploadAsync(Manager, file.ToArray()));
    }
}
