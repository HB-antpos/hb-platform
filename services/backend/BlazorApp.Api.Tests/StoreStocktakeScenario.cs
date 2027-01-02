using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Adjustments;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 盘点、自用损耗测试共用：在 <see cref="StoreInventoryTestDatabase"/> 上搭出真实的服务和定时刷新，照员工 App 的做法一步步走。
/// 只有时钟和照片存储是替身。
/// </summary>
/// <param name="asAnotherPerson">好比另一个人的请求：主库、收银库都各开各的连接。测几个人同时点时用。</param>
internal sealed class StoreStocktakeScenario(StoreInventoryTestDatabase data, bool asAnotherPerson = false)
{
    private readonly SqlSugarContext _context = asAnotherPerson ? data.NewContext() : data.Context;
    private readonly POSMSqlSugarContext _posm = asAnotherPerson ? data.NewPosmContext() : data.PosmContext;
    private static int _sequence;

    public MemoryPhotoStore Photos { get; init; } = new();

    public IStocktakeAreaService Areas => new StocktakeAreaService(_context, data.Clock);
    public IStocktakeCountService Counts => new StocktakeCountService(_context, _posm, Photos, data.Clock);
    public IStocktakeSubmitService Submits => new StocktakeSubmitService(_context, _posm, Photos, data.Clock);
    public IStocktakeQueryService Queries => new StocktakeQueryService(_context, Photos, data.Clock);
    public IStockForecastCheckService ForecastCheck => new StockForecastCheckService(_context, data.Clock);
    public IStockAdjustmentService Adjustments => new StockAdjustmentService(_context, Photos, data.Clock);
    public IStoreStockPhotoService PhotoUploads => new StoreStockPhotoService(_context, Photos, data.Clock);
    public StoreInventoryStockService Stocks => new(_context, _posm, data.Clock);

    /// <summary>店长：自己那家店什么都能做，看得到金额。</summary>
    public static readonly StoreInventoryOperator Manager = Operator("u-lily", "Lily", StoreCode);

    /// <summary>打卡上班的店员：能盘点、能登记，看不到金额。</summary>
    public static readonly StoreInventoryOperator Staff = Operator("u-sam", "Sam", StoreCode) with { CanSeeCost = false };

    /// <summary>仓库经理：看全部分店、改设置，不能替分店盘点和登记。</summary>
    public static readonly StoreInventoryOperator HeadOffice = new("u-amy", "Amy", CanManage: true,
        [new StoreInventoryStore(StoreCode, "Orion", false), new StoreInventoryStore(OtherStoreCode, "Inala", false)]) { CanSeeCost = true };

    public static StoreInventoryOperator Operator(string userGuid, string name, params string[] storeCodes) =>
        new(userGuid, name, CanManage: false,
            storeCodes.Select(code => new StoreInventoryStore(code, code, CanReceive: true) { CanCount = true, CanAdjust = true }).ToList())
        {
            CanSeeCost = true,
        };

    // ---- 时间和销量 ----

    /// <summary>把钟拨到分店当地的某个时刻（悉尼）。</summary>
    public void SetClock(DateTime local) =>
        data.Clock.Now = new DateTimeOffset(
            TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(local, DateTimeKind.Unspecified), Sydney), TimeSpan.Zero);

    /// <summary>拨钟，再让定时任务把库存算到那天（当天的销量统计也刚更新过）。</summary>
    public async Task MoveToAsync(DateTime local)
    {
        SetClock(local);
        await RefreshAsync();
    }

    /// <summary>销量统计刚更新过，定时任务跟着跑一轮：换了天的整店重算，没换天的只跟今天的销量。</summary>
    public async Task RefreshAsync(string storeCode = StoreCode)
    {
        var now = data.Clock.Now.UtcDateTime;
        var zone = await StoreInventoryTime.GetZoneAsync(data.Db, storeCode);
        var today = StoreInventoryTime.ToLocal(now, zone).Date;
        foreach (var date in new[] { today.AddDays(-1), today })
        {
            data.Db.Deleteable<SalesStatisticRefreshState>().Where(state => state.Date == date).ExecuteCommand();
            data.Db.Insertable(new SalesStatisticRefreshState
            {
                StatisticType = SalesStatisticType.ProductStoreDaily,
                Date = date,
                Status = SalesStatisticRefreshStatus.Fresh,
                LastAggregatedAtUtc = now,
                CompletedAtUtc = now,
            }).ExecuteCommand();
        }
        await new StoreInventoryRefresher(_context, _posm, data.Clock, NullLogger<StoreInventoryRefresher>.Instance)
            .RefreshAsync(storeCode, CancellationToken.None);
    }

    /// <summary>卖出几件：收银小票和当天的销量统计都记上。</summary>
    public void Sell(string productCode, DateTime at, int quantity, string? barcode = null)
    {
        data.AddTicket(at, (productCode, barcode ?? $"9{productCode}", null, 10m, quantity));
        var day = at.Date;
        var updated = data.Db.Updateable<ProductStoreDailySalesStatistic>()
            .SetColumns(row => row.TotalQuantity == row.TotalQuantity + quantity)
            .Where(row => row.Date == day && row.BranchCode == StoreCode && row.ProductCode == productCode)
            .ExecuteCommand();
        if (updated == 0)
        {
            data.AddDailySales(productCode, day, quantity);
        }
    }

    // ---- 箱 ----

    /// <summary>一只「本店存放」的箱；给别的状态就是装箱中、运输中之类。childQuantities 是套装分到各子项的件数（打包明细列里的样子）。</summary>
    public string AddStoredCarton(
        IEnumerable<(string ProductCode, int Quantity)> items,
        int status = PackCartonStatuses.Sealed,
        string ownerCode = StoreCode,
        string? childQuantities = null)
    {
        var guid = $"stored-{Next()}";
        var now = data.Clock.Now.UtcDateTime;
        data.Db.Insertable(new PackCarton
        {
            CartonGUID = guid,
            CartonNo = guid,
            Status = status,
            OwnerCode = ownerCode,
            OriginCode = ownerCode,
            OriginName = ownerCode,
            CreatedAtUtc = now,
            UpdatedAtUtc = now,
        }).ExecuteCommand();
        foreach (var (productCode, quantity) in items)
        {
            data.Db.Insertable(new PackCartonItem
            {
                CartonGUID = guid, ProductCode = productCode, Quantity = quantity, ChildQuantities = childQuantities, UpdatedAtUtc = now,
            }).ExecuteCommand();
        }
        return guid;
    }

    // ---- 盘点 ----

    public async Task<string> AddAreaAsync(string name, string storeCode = StoreCode)
    {
        var area = await Areas.CreateAsync(Operator("u-lily", "Lily", storeCode), new SaveStocktakeAreaRequest { StoreCode = storeCode, Name = name });
        Assert.True(area.Success, area.Message);
        return area.Data!.AreaGuid;
    }

    /// <summary>开始（或接着）盘一个区域；不给区域 = 单品盘点。</summary>
    public async Task<string> StartAsync(string? areaGuid, StoreInventoryOperator? op = null)
    {
        var count = await Counts.StartAsync(op ?? Manager, new StartStocktakeRequest { StoreCode = StoreCode, AreaGuid = areaGuid });
        Assert.True(count.Success, count.Message);
        return count.Data!.Count.CountGuid;
    }

    public static StocktakeEntryRequest Add(
        string? code, decimal quantity, string? productCode = null, string? setCodeId = null, decimal? box = null,
        string mode = StoreStockCountEntryModes.Add, int secondsAgo = 0, string? entryId = null) =>
        new()
        {
            EntryId = entryId ?? $"entry-{Next()}",
            Code = code,
            ProductCode = productCode,
            SetCodeId = setCodeId,
            Mode = mode,
            Quantity = quantity,
            BoxQuantity = box,
            SecondsAgo = secondsAgo,
        };

    /// <summary>员工 App 录的：带着是哪份草稿、草稿里的第几条。</summary>
    public static StocktakeEntryRequest From(string? draftId, int sequence, StocktakeEntryRequest entry)
    {
        entry.DraftId = draftId;
        entry.Sequence = sequence;
        return entry;
    }

    public async Task<StocktakeEntriesResultDto> SaveAsync(string countGuid, params StocktakeEntryRequest[] entries)
    {
        var saved = await Counts.SaveEntriesAsync(Manager, countGuid, new SaveStocktakeEntriesRequest { Entries = [.. entries] });
        Assert.True(saved.Success, saved.Message);
        return saved.Data!;
    }

    public async Task<StocktakeReviewDto> ReviewAsync(string countGuid, StoreInventoryOperator? op = null)
    {
        var review = await Submits.ReviewAsync(op ?? Manager, countGuid);
        Assert.True(review.Success, review.Message);
        return review.Data!;
    }

    /// <summary>照页面的做法提交：先核对，再带着看到的版本和选择提交。没给选择的都当「没盘，保持不变」。</summary>
    public async Task<StocktakeCountSummaryDto> SubmitAsync(string countGuid, params string[] zeroProductCodes)
    {
        var review = await ReviewAsync(countGuid);
        var submitted = await Submits.SubmitAsync(Manager, countGuid, new SubmitStocktakeRequest
        {
            Version = review.Version,
            Missing = review.Missing
                .Select(item => new StocktakeMissingChoice
                {
                    ProductCode = item.ProductCode,
                    SetCodeId = item.SetCodeId,
                    Action = zeroProductCodes.Contains(item.ProductCode) ? "zero" : "keep",
                })
                .ToList(),
        });
        Assert.True(submitted.Success, submitted.Message);
        return submitted.Data!;
    }

    /// <summary>从头到尾盘一遍：开始 → 录 → 核对 → 提交。返回盘点单编号。</summary>
    public async Task<string> CountAsync(string? areaGuid, params (string Code, decimal Quantity)[] lines)
    {
        var count = await StartAsync(areaGuid);
        await SaveAsync(count, lines.Select(line => Add(line.Code, line.Quantity)).ToArray());
        await SubmitAsync(count);
        return count;
    }

    public StoreStockCountLine Line(string countGuid, string productCode, string setCodeId = "") =>
        data.Db.Queryable<StoreStockCountLine>()
            .First(line => line.CountGuid == countGuid && line.ProductCode == productCode && line.SetCodeId == setCodeId);

    public static int Next() => Interlocked.Increment(ref _sequence);

    private static readonly TimeZoneInfo Sydney = TimeZoneInfo.FindSystemTimeZoneById("Australia/Sydney");

    /// <summary>照片存在内存里。</summary>
    internal sealed class MemoryPhotoStore : IStoreStockPhotoStore
    {
        public Dictionary<string, byte[]> Saved { get; } = [];
        public bool Fails { get; set; }

        public Task<bool> SaveAsync(string objectKey, byte[] jpeg, CancellationToken cancellationToken)
        {
            if (!Fails)
            {
                Saved[objectKey] = jpeg;
            }
            return Task.FromResult(!Fails);
        }

        public string GetUrl(string objectKey) => $"https://photos.test/{objectKey}";
    }
}
