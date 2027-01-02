using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 订货推荐测试共用：在分店库存的测试库上加订货推荐的八张表，和造数据、搭服务的办法。
/// 时钟停在悉尼 2027-01-01 14:30；本店是 1013，澳洲供应商是 112，仓库是 200。
/// </summary>
internal sealed class StoreReorderTestDatabase : IDisposable
{
    /// <summary>澳洲供应商；分店库存测试里进货单默认的也是它。</summary>
    public const string Supplier = "112";
    public const string Warehouse = StoreReorderRules.WarehouseSupplierCode;

    /// <param name="sqlServer">给了就在那台 SQL Server 上建临时库，八张表用迁移脚本建；不给用 SQLite。</param>
    public StoreReorderTestDatabase(string? sqlServer = null)
    {
        Data = new StoreInventoryTestDatabase(sqlServer, "reorder_");
        if (sqlServer == null)
        {
            Db.CodeFirst.InitTables(
                typeof(StoreReorderSuggestion),
                typeof(StoreReorderRun),
                typeof(StoreReorderPlacedOrder),
                typeof(StoreReorderPlacedOrderLine),
                typeof(LocalSupplierReorderSetting),
                typeof(StoreReorderOpportunity),
                typeof(StoreReorderDismissal),
                typeof(ProductOrderInner));
        }
        else
        {
            Db.Ado.ExecuteCommand(StoreReorderSchema.ApplySql);
            Db.Ado.ExecuteCommand(StoreReorderSchema.VerifySql);
        }
        Db.CodeFirst.InitTables(typeof(HolidayProduct));
        // 定时任务的几张表：任务要用租约；页面上手工「重新计算」也要先看销量全量刷新是不是在跑（读任务日志）。
        Data.AddScheduledTaskTables();
        Db.Insertable(new HBLocalSupplier { Guid = "supplier-112", LocalSupplierCode = Supplier, Name = "Aussie Supplier" }).ExecuteCommand();
    }

    public StoreInventoryTestDatabase Data { get; }
    public SqlSugarClient Db => Data.Db;

    public StoreSalesForecastService Forecasts => new(Data.Context);
    public ProductOrderInnerService Inners => new(Data.Context, Data.Clock);
    public StoreReorderOpportunityFinder Finder => new(Data.Context, Inners);

    public StoreReorderCalculator Calculator =>
        new(Data.Context, Forecasts, Inners, Finder, Data.Clock, NullLogger<StoreReorderCalculator>.Instance);

    public StoreReorderQueryService Queries => new(Data.Context, Inners, Data.Clock);
    /// <summary>一个测试库一把闸，好比一个进程：各测试类并行跑，互不相干。</summary>
    public StoreReorderRefreshGate RefreshGate { get; } = new();

    public StoreInventoryRefresher Refresher =>
        new(Data.Context, Data.PosmContext, Data.Clock, NullLogger<StoreInventoryRefresher>.Instance);

    public StoreReorderCommandService Commands => new(Data.Context, Queries, Calculator, Inners, Refresher, RefreshGate, Data.Clock);

    /// <summary>店长：自己的店，能看进货价。</summary>
    public static StoreReorderOperator Manager(string storeCode = StoreCode) => new(Operator(storeCode, canReceive: false), CanSeeCost: true);

    /// <summary>打卡上班的店员：只有打卡的那家店，看不到进货价。</summary>
    public static StoreReorderOperator Staff(string storeCode = StoreCode) => new(Operator(storeCode, canReceive: false), CanSeeCost: false);

    /// <summary>总部：全部分店，能改参数。</summary>
    public static StoreReorderOperator HeadOffice { get; } = new(
        new StoreInventoryOperator(
            "u-amy", "Amy", CanManage: true,
            [new StoreInventoryStore(StoreCode, "Orion", CanReceive: false), new StoreInventoryStore(OtherStoreCode, "Inala", CanReceive: false)]),
        CanSeeCost: true);

    public void Dispose() => Data.Dispose();

    // ---- 造数据 ----

    /// <summary>本店现在有几件（默认是盘过的数）。套装的子项各一行，setCodeId 是子项编号。</summary>
    public void SetStock(
        string productCode, decimal quantity, string setCodeId = "", int source = StoreStockSources.Counted, string storeCode = StoreCode)
    {
        var now = Data.Clock.GetUtcNow().UtcDateTime;
        Db.Insertable(new StoreStock
        {
            StoreCode = storeCode,
            ProductCode = productCode,
            SetCodeId = setCodeId,
            Source = source,
            BaselineQuantity = quantity,
            OpeningQuantity = quantity,
            Quantity = quantity,
            PredictedQuantity = source == StoreStockSources.Predicted ? quantity : null,
            PredictedConfidence = source == StoreStockSources.Predicted ? StoreStockConfidences.Credible : null,
            IsActive = true,
            CreatedAtUtc = now,
            UpdatedAtUtc = now,
        }).ExecuteCommand();
    }

    /// <summary>近 28 天一共卖了 total 件：都记在 28 天前那一天，日均正好是 total ÷ 28。只看当天的测试用。</summary>
    public void AddRecentSales(string productCode, int total, string storeCode = StoreCode, DateTime? today = null) =>
        Data.AddDailySales(productCode, (today ?? Today).AddDays(-StoreReorderRules.SalesWindowDays), total, storeCode);

    /// <summary>从 from 到 through（含头含尾）每天的销量。</summary>
    public void AddSales(string productCode, DateTime from, DateTime through, Func<DateTime, int> quantity, string storeCode = StoreCode)
    {
        // 一天一行、几百上千行：放进一个事务里写，不然每行各落一次盘。
        Db.Ado.BeginTran();
        for (var date = from.Date; date <= through.Date; date = date.AddDays(1))
        {
            if (quantity(date) != 0)
            {
                Data.AddDailySales(productCode, date, quantity(date), storeCode);
            }
        }
        Db.Ado.CommitTran();
    }

    private static int DayIndex(DateTime date) => (date.Date - new DateTime(2020, 1, 1)).Days;

    /// <summary>一天 1 件、一天 2 件轮着来：任意连着的 28 天都是 42 件，日均 1.5。</summary>
    public static int OneAndAHalf(DateTime date) => DayIndex(date) % 2 == 0 ? 1 : 2;

    /// <summary>任意连着的 28 天都是 58 件。</summary>
    private static int Daily58(DateTime date) => DayIndex(date) % 14 == 0 ? 3 : 2;

    /// <summary>任意连着的 28 天都是 120 件。</summary>
    private static int Daily120(DateTime date) => DayIndex(date) % 14 < 4 ? 5 : 4;

    public void SetInner(string productCode, int quantity) =>
        Db.Insertable(new ProductOrderInner
        {
            ProductCode = productCode,
            HistoryQuantity = quantity,
            Source = ProductOrderInnerSources.SupplierInvoice,
            OrderLineCount = 2,
            MatchedLineCount = 2,
            InvoiceLineCount = 2,
            EffectiveQuantity = quantity,
            UpdatedAtUtc = Data.Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommand();

    /// <summary>仓库商品档案里的一行；isActive = false 是仓库下架。</summary>
    public void AddWarehouseProduct(string productCode, int? minOrderQuantity = null, bool isActive = true) =>
        Db.Insertable(new WarehouseProduct { ProductCode = productCode, MinOrderQuantity = minOrderQuantity, IsActive = isActive }).ExecuteCommand();

    /// <summary>本店价表里的一行；isActive = false 是本店下架。</summary>
    public void AddStorePrice(
        string productCode, decimal? purchasePrice, decimal? retailPrice = null, bool isActive = true, string storeCode = StoreCode) =>
        Db.Insertable(new StoreRetailPrice
        {
            UUID = Guid.NewGuid().ToString("N"),
            StoreCode = storeCode,
            ProductCode = productCode,
            PurchasePrice = purchasePrice,
            StoreRetailPriceValue = retailPrice,
            IsActive = isActive,
        }).ExecuteCommand();

    public void AddHoliday(string productCode, HolidayType type) =>
        Db.Insertable(new HolidayProduct
        {
            GUID = Guid.NewGuid().ToString("N"),
            ProductCode = productCode,
            ItemNumber = productCode,
            SupplierCode = Supplier,
            HolidayType = (int)type,
            Year = Today.Year - 1,
            ImportDate = Today.AddMonths(-4),
        }).ExecuteCommand();

    /// <summary>另外开几家店（2001、2002……）；已经有的不重复开。返回它们的编码。</summary>
    public List<string> AddStores(int count)
    {
        var codes = Enumerable.Range(1, count).Select(index => (2000 + index).ToString()).ToList();
        var known = Db.Queryable<Store>().Select(store => store.StoreCode).ToList();
        foreach (var code in codes.Except(known))
        {
            Data.AddStore(code, $"Store {code}");
        }
        return codes;
    }

    /// <summary>
    /// 「别店好卖」的基本场景：8 家别的店每天卖这个商品 1.5 件（任意 28 天 42 件），
    /// 每家店任意 28 天总共卖 100 件、本店卖 120 件（规模系数 1.2）。
    /// 总销量用一个主档里没有的编码凑数，它自己不会被推荐。
    /// </summary>
    /// <param name="through">销量铺到哪天；默认到昨天，要往后翻日子的测试给远一点。</param>
    public List<string> AddSellingStores(string productCode, int stores = 8, DateTime? through = null, Func<DateTime, int>? quantity = null)
    {
        var from = Today.AddDays(-StoreReorderRules.SalesWindowDays);
        var last = through ?? Today.AddDays(-1);
        var codes = AddStores(stores);
        var first = !Db.Queryable<ProductStoreDailySalesStatistic>().Any(row => row.ProductCode == Filler);
        foreach (var code in codes)
        {
            AddSales(productCode, from, last, quantity ?? OneAndAHalf, code);
            if (first)
            {
                AddSales(Filler, from, last, Daily58, code);
            }
        }
        if (first)
        {
            AddSales(Filler, from, last, Daily120);
        }
        return codes;
    }

    /// <summary>凑各店总销量用的编码，主档里没有。</summary>
    public const string Filler = "FILLER";

    // ---- 跑和看 ----

    public Task<StoreReorderRunResult> RunAsync(string storeCode = StoreCode) =>
        Calculator.RunAsync(storeCode, StoreReorderRunTriggers.Scheduled, null, CancellationToken.None);

    /// <summary>
    /// 整店重算分两段跑，中间插一件事：第一段（不拿锁）读完数之后、第二段拿锁写入之前，店里或总部又做了点什么。
    /// 用来测重算读数的那几十秒里别人的操作会不会被旧数盖掉。
    /// </summary>
    public async Task<StoreReorderRunResult> RunWithAsync(Func<Task> meanwhile, string storeCode = StoreCode)
    {
        var calculator = Calculator;
        var setting = Db.Queryable<StoreStockSetting>().Single(row => row.StoreCode == storeCode);
        var plan = await calculator.PrepareAsync(setting, CancellationToken.None);
        await meanwhile();
        return await calculator.ApplyAsync(
            plan, StoreReorderRunTriggers.Scheduled, null, Data.Clock.GetUtcNow().UtcDateTime, System.Diagnostics.Stopwatch.StartNew());
    }

    /// <summary>过了几分钟（默认够过手工重算的冷却期）。</summary>
    public void Wait(int minutes = 3) => Data.Clock.Now = Data.Clock.Now.AddMinutes(minutes);

    /// <summary>到了另一天：时钟拨到那天悉尼 14:30，库存也算到了那天。</summary>
    public void GoTo(DateTime date)
    {
        Data.Clock.Now = new DateTimeOffset(date.Date.AddHours(14).AddMinutes(30), TimeSpan.FromHours(11));
        Db.Updateable<StoreStockSetting>().SetColumns(row => row.StockDate == date.Date).Where(row => row.IsEnabled).ExecuteCommand();
    }

    public StoreReorderSuggestion? Suggestion(string productCode, string storeCode = StoreCode) =>
        Db.Queryable<StoreReorderSuggestion>().First(row => row.StoreCode == storeCode && row.ProductCode == productCode);

    public StoreReorderOpportunity? Opportunity(string productCode, string storeCode = StoreCode) =>
        Db.Queryable<StoreReorderOpportunity>().First(row => row.StoreCode == storeCode && row.ProductCode == productCode);

    public static T Success<T>(StoreInventoryResult<T> result)
    {
        Xunit.Assert.True(result.Success, $"{result.StatusCode} {result.ErrorCode} {result.Message}");
        return result.Data!;
    }
}
