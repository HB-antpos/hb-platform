using System.Reflection;
using System.Runtime.CompilerServices;
using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Caching.Memory;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 月度日销售下载页的数据口径：营业额取分店日统计，刷卡/现金取 POSM 支付明细，
/// 两边对不上（旧系统来源）时只给营业额、拆分留空；缺数留空而不是 0。实点现金取收银端日结，没有日结为空。
/// </summary>
public sealed class MonthlyStoreDailySalesReactServiceTests : IDisposable
{
    private const int Cash = 1;
    private const int Card = 2;
    private const int Voucher = 3;

    private readonly string _localDbPath;
    private readonly string _posmDbPath;
    private readonly SqliteConnection _localConnection;
    private readonly SqliteConnection _posmConnection;
    private readonly SqlSugarClient _localDb;
    private readonly SqlSugarClient _posmDb;
    private readonly IMemoryCache _cache = new MemoryCache(new MemoryCacheOptions());
    private readonly FakeCloseSource _closeSource = new();

    public MonthlyStoreDailySalesReactServiceTests()
    {
        _localDbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _posmDbPath = Path.Combine(Path.GetTempPath(), $"{Guid.NewGuid():N}.db");
        _localConnection = new SqliteConnection($"Data Source={_localDbPath}");
        _posmConnection = new SqliteConnection($"Data Source={_posmDbPath}");
        _localConnection.Open();
        _posmConnection.Open();
        _localDb = new SqlSugarClient(CreateConfig(_localConnection.ConnectionString));
        _posmDb = new SqlSugarClient(CreateConfig(_posmConnection.ConnectionString));
        _localDb.CodeFirst.InitTables(
            typeof(StoreSalesStatistic),
            typeof(SalesStatisticRefreshState),
            typeof(StoreCashCloseSelection));
        _posmDb.CodeFirst.InitTables(typeof(SalesOrder), typeof(PaymentDetail), typeof(POSM_设备注册信息表));
    }

    [Fact]
    public async Task 旧POS退款单Status3的负数支付计入对应方式_与扣退款后的营业额对上()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        // 9-1：已支付单 现金100+刷卡200；旧 POS 的退款单是独立的 Status=3 订单，现金支付 -40.45。
        // 营业额统计按净额（与日结小票一致）= 259.55；退款单不参与订单数，但其支付必须进现金列，三项才对得上。
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Cash, 100m), (Card, 200m));
        await SeedOrderAsync("o2", new DateTime(2026, 9, 1, 11, 38, 44), "S1", null, 3, (Cash, -40.45m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 259.55m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var day1 = Assert.Single(result.Stores).Days[0];
        Assert.Equal(259.55m, day1.Revenue);
        Assert.Equal(200m, day1.Card);
        Assert.Equal(59.55m, day1.Cash);
        Assert.Equal(0m, day1.Other);
    }

    [Fact]
    public async Task 刷卡现金其他与营业额逐日对上_退款按净额_非支付状态订单不计入()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 3));
        // 9-1：已支付单 现金30+刷卡60+代金券10，分期付单 刷卡40，已取消单 刷卡999（不计入）
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Cash, 30m), (Card, 60m), (Voucher, 10m));
        await SeedOrderAsync("o2", new DateTime(2026, 9, 1, 10, 0, 0), "S1", null, 4, (Card, 40m));
        await SeedOrderAsync("o3", new DateTime(2026, 9, 1, 11, 0, 0), "S1", null, 2, (Card, 999m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 140m);
        // 9-2：退款支付是负数，按净额进入对应支付方式
        await SeedOrderAsync("o4", new DateTime(2026, 9, 2, 9, 0, 0), "S1", null, 1, (Card, 50m), (Cash, -20m));
        await SeedStatAsync("2026-09-02", "S1", "分店一", 30m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var store = Assert.Single(result.Stores);
        Assert.Equal("S1", store.BranchCode);
        Assert.Equal("分店一", store.BranchName);
        Assert.Equal("2026-09-30", result.CountedThroughDate);
        Assert.Equal(30, result.CountedDays);
        Assert.Equal(30, store.Days.Count);

        var day1 = store.Days[0];
        Assert.Equal("2026-09-01", day1.Date);
        Assert.Equal(140m, day1.Revenue);
        Assert.Equal(100m, day1.Card);
        Assert.Equal(30m, day1.Cash);
        Assert.Equal(10m, day1.Other);

        var day2 = store.Days[1];
        Assert.Equal(30m, day2.Revenue);
        Assert.Equal(50m, day2.Card);
        Assert.Equal(-20m, day2.Cash);
        Assert.Equal(0m, day2.Other);

        // 9-3 没有销售：状态已发布 → 休业日是 0，不是缺数
        var day3 = store.Days[2];
        Assert.Equal(0m, day3.Revenue);
        Assert.Equal(0m, day3.Card);
        Assert.Equal(0m, day3.Cash);
        Assert.Equal(0m, day3.Other);
    }

    [Fact]
    public async Task 代金券按每笔正负拆成券付款与退成券_同一天先退成券再用券不互相抵消()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 3));
        // 9-1：退货 24.99 退成券，随后拿这张券付款并补现金；券的净额是 0，两列都必须有数
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Voucher, -24.99m));
        await SeedOrderAsync("o2", new DateTime(2026, 9, 1, 9, 5, 0), "S1", null, 1, (Voucher, 24.99m), (Cash, 0.49m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 0.49m);
        // 9-2：旧 POS 的退款单（Status=3）退成券
        await SeedOrderAsync("o3", new DateTime(2026, 9, 2, 9, 0, 0), "S1", null, 1, (Card, 50m));
        await SeedOrderAsync("o4", new DateTime(2026, 9, 2, 9, 5, 0), "S1", null, 3, (Voucher, -12.5m));
        await SeedStatAsync("2026-09-02", "S1", "分店一", 37.5m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Equal(24.99m, days[0].VoucherPaid);
        Assert.Equal(-24.99m, days[0].VoucherRefunded);
        Assert.Equal(0m, days[1].VoucherPaid);
        Assert.Equal(-12.5m, days[1].VoucherRefunded);
        // 休业日是 0，不是空
        Assert.Equal(0m, days[2].VoucherPaid);
        Assert.Equal(0m, days[2].VoucherRefunded);
        Assert.All(days.Take(3), day =>
        {
            Assert.Equal(day.Revenue, day.Card + day.Cash + day.VoucherPaid + day.VoucherRefunded);
            Assert.Equal(day.Other, day.VoucherPaid + day.VoucherRefunded);
        });
    }

    [Fact]
    public async Task 出现未知支付方式的日子拆分留空_不算进代金券()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Cash, 30m), (9, 10m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 40m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var day = Assert.Single(result.Stores).Days[0];
        Assert.Equal(40m, day.Revenue);
        Assert.Null(day.Cash);
        Assert.Null(day.VoucherPaid);
        Assert.Null(day.VoucherRefunded);
    }

    [Fact]
    public async Task 营业额含旧系统来源时只给营业额_刷卡现金其他留空()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 4, 1), new DateTime(2026, 4, 1));
        // 统计营业额 500（HBSales 旧系统 300 + POSM 200），POSM 支付合计只有 200：拆分不可靠
        await SeedOrderAsync("o1", new DateTime(2026, 4, 1, 9, 0, 0), "S1", null, 1, (Cash, 50m), (Card, 150m));
        await SeedStatAsync("2026-04-01", "S1", "分店一", 500m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-04", null, false, default);

        var day = Assert.Single(result.Stores).Days[0];
        Assert.Equal(500m, day.Revenue);
        Assert.Null(day.Card);
        Assert.Null(day.Cash);
        Assert.Null(day.VoucherPaid);
        Assert.Null(day.VoucherRefunded);
        Assert.Null(day.Other);
    }

    [Fact]
    public async Task 统计未发布的日子营业额为空_已发布无销售的日子为零()
    {
        // 9-5 状态 Pending；9-6 Running 且全店没有统计行（没有上一版可展示）；9-7 状态缺失但早于最新有状态日期
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 4));
        await SeedStateAsync("2026-09-05", SalesStatisticRefreshStatus.Pending, lastAggregated: DateTime.UtcNow, completed: null);
        await SeedStateAsync("2026-09-06", SalesStatisticRefreshStatus.Running, lastAggregated: DateTime.UtcNow, completed: null);
        await SeedFreshStatesAsync(new DateTime(2026, 9, 8), new DateTime(2026, 9, 9));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 10m);
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Cash, 10m));

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Equal(10m, days[0].Revenue);
        Assert.Equal(0m, days[1].Revenue); // 9-2 已发布、无销售
        Assert.Null(days[4].Revenue);      // 9-5 Pending
        Assert.Null(days[4].Card);
        Assert.Null(days[5].Revenue);      // 9-6 Running 且没有任何统计行
        Assert.Equal(0m, days[6].Revenue); // 9-7 无状态行、早于最新状态日期 → 历史已发布
        Assert.Equal(0m, days[7].Revenue);
        // 9-10 起没有状态行、也晚于最新有状态日期（9-9）→ 尚未发布
        Assert.Null(days[9].Revenue);
        Assert.Null(days[29].Revenue);
    }

    [Fact]
    public async Task 当月进行中只计入到昨天_未来月份没有已计入日期()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 10, 1), new DateTime(2026, 10, 6));
        await SeedStatAsync("2026-10-01", "S1", "分店一", 20m);
        await SeedOrderAsync("o1", new DateTime(2026, 10, 1, 9, 0, 0), "S1", null, 1, (Card, 20m));
        var service = CreateService(); // 今天 = 2026-10-07

        var october = await service.GetMonthlyStoreDailySalesAsync("2026-10", null, false, default);
        var november = await service.GetMonthlyStoreDailySalesAsync("2026-11", null, false, default);

        Assert.Equal(31, october.DaysInMonth);
        Assert.Equal("2026-10-06", october.CountedThroughDate);
        Assert.Equal(6, october.CountedDays);
        var days = Assert.Single(october.Stores).Days;
        Assert.Equal(6, days.Count);
        Assert.Equal("2026-10-06", days[^1].Date);
        Assert.Equal(20m, days[0].Card);

        Assert.Null(november.CountedThroughDate);
        Assert.Equal(0, november.CountedDays);
        Assert.Empty(november.Stores);
    }

    [Fact]
    public async Task 只返回授权范围内的分店_空范围没有分店()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 0m);
        await SeedStatAsync("2026-09-01", "S2", "分店二", 0m);
        await SeedStatAsync("2026-09-01", "S3", "分店三", 0m);
        var service = CreateService();

        var scoped = await service.GetMonthlyStoreDailySalesAsync("2026-09", new[] { "s3", "S1" }, false, default);
        var none = await service.GetMonthlyStoreDailySalesAsync("2026-09", Array.Empty<string>(), false, default);
        var all = await service.GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        Assert.Equal(new[] { "S1", "S3" }, scoped.Stores.Select(store => store.BranchCode));
        Assert.Empty(none.Stores);
        Assert.Equal(30, none.CountedDays); // 范围为空仍给出月份信息，只是没有分店
        Assert.Equal(new[] { "S1", "S2", "S3" }, all.Stores.Select(store => store.BranchCode));
    }

    [Fact]
    public async Task 授权范围不影响某天是否已发布的判断()
    {
        // 9-1 只有 S2 有统计行；只看 S1 的用户，9-1 仍应是「已发布、无销售」而不是缺数
        await SeedStateAsync("2026-09-01", SalesStatisticRefreshStatus.Queued, lastAggregated: DateTime.UtcNow, completed: null);
        await SeedStatAsync("2026-09-01", "S2", "分店二", 5m);
        await SeedStatAsync("2026-09-02", "S1", "分店一", 0m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", new[] { "S1" }, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Equal(0m, days[0].Revenue);
    }

    [Fact]
    public async Task 订单没有分店编码时按设备注册表回填分店()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        await _posmDb.Insertable(new POSM_设备注册信息表
        {
            系统设备编号 = "D1",
            设备硬件识别码 = "D1-hardware",
            分店代码 = "S1",
            设备类型 = "POS",
            设备系统 = "Windows",
            设备状态 = 1,
            设备授权码 = "D1-auth",
        }).ExecuteCommandAsync();
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), null, "d1", 1, (Card, 80m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 80m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var day = Assert.Single(result.Stores).Days[0];
        Assert.Equal(80m, day.Revenue);
        Assert.Equal(80m, day.Card);
        Assert.Equal(0m, day.Cash);
    }

    [Fact]
    public async Task 刷卡现金汇总缓存_强制刷新才重新读取POSM()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 60m);
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", null, 1, (Card, 60m));
        var service = CreateService();

        var first = await service.GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);
        await _posmDb.Deleteable<PaymentDetail>().ExecuteCommandAsync();
        var cached = await service.GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);
        var refreshed = await service.GetMonthlyStoreDailySalesAsync("2026-09", null, true, default);

        Assert.Equal(60m, first.Stores[0].Days[0].Card);
        Assert.Equal(60m, cached.Stores[0].Days[0].Card);
        // 强制刷新后 POSM 已没有支付，与营业额 60 对不上 → 拆分留空
        Assert.Null(refreshed.Stores[0].Days[0].Card);
    }

    [Fact]
    public async Task 分店名取最近一天的名称_分店按编码排序()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 2));
        await SeedStatAsync("2026-09-01", "B2", "旧名", 0m);
        await SeedStatAsync("2026-09-02", "B2", "新名", 0m);
        await SeedStatAsync("2026-09-01", "A1", "甲店", 0m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        Assert.Equal(new[] { "A1", "B2" }, result.Stores.Select(store => store.BranchCode));
        Assert.Equal("新名", result.Stores[1].BranchName);
    }

    [Fact]
    public async Task 实点现金按营业日汇总各台收银机_没有日结的日子为空_不参与营业额拆分()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 3));
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", "D1", 1, (Cash, 100.03m), (Card, 50m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 150.03m);
        await SeedOrderAsync("o2", new DateTime(2026, 9, 2, 9, 0, 0), "S1", "D1", 1, (Cash, 20m));
        await SeedStatAsync("2026-09-02", "S1", "分店一", 20m);
        SeedClose("2026-09-01", "S1", "D1", "c1", savedHour: 8, counted: 60.05m);
        SeedClose("2026-09-01", "S1", "D2", "c2", savedHour: 9, counted: 38.50m);
        // 其他分店、其他月份的日结不能串进来
        SeedClose("2026-09-01", "S2", "D9", "c3", savedHour: 9, counted: 999m);
        SeedClose("2026-08-31", "S1", "D1", "c4", savedHour: 9, counted: 888m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Equal(98.55m, days[0].CountedCash);
        // 现金列仍是系统现金收款，各支付方式相加仍等于营业额
        Assert.Equal(100.03m, days[0].Cash);
        Assert.Equal(days[0].Revenue, days[0].Card + days[0].Cash + days[0].Other);
        // 有销售但没有日结（含老系统收银的日子）：留空，不是 0
        Assert.Equal(20m, days[1].Cash);
        Assert.Null(days[1].CountedCash);
        Assert.Null(days[2].CountedCash);
    }

    [Fact]
    public async Task 同一台机同一天多份日结_默认取最新一份_手选过按手选的_取点钱金额而不是入池金额()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 2));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 0m);
        foreach (var date in new[] { "2026-09-01", "2026-09-02" })
        {
            SeedClose(date, "S1", "D1", $"first-{date}", savedHour: 8, counted: 500m);
            // 最新一份带 30 元收银端取出：实点就是点到的 470，不把取出加回来
            SeedClose(date, "S1", "D1", $"second-{date}", savedHour: 10, counted: 470m, cashOut: 30m);
        }
        await _localDb.Insertable(new[]
        {
            Selection("2026-09-02", "S1", "D1", "first-2026-09-02", isCurrent: true),
            // 已被替换的旧手选记录不再生效
            Selection("2026-09-01", "S1", "D1", "first-2026-09-01", isCurrent: false),
        }).ExecuteCommandAsync();

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Equal(470m, days[0].CountedCash);
        Assert.Equal(500m, days[1].CountedCash);
    }

    [Fact]
    public async Task 支付方式拆分对不上的日子仍给实点现金_统计未发布的日子整行为空()
    {
        await SeedFreshStatesAsync(new DateTime(2026, 9, 1), new DateTime(2026, 9, 1));
        await SeedStateAsync("2026-09-02", SalesStatisticRefreshStatus.Pending, lastAggregated: DateTime.UtcNow, completed: null);
        // 9-1 统计 100、POSM 只有 80：刷卡现金留空，但钱是真点过的
        await SeedOrderAsync("o1", new DateTime(2026, 9, 1, 9, 0, 0), "S1", "D1", 1, (Cash, 80m));
        await SeedStatAsync("2026-09-01", "S1", "分店一", 100m);
        SeedClose("2026-09-01", "S1", "D1", "c1", savedHour: 8, counted: 79.95m);
        SeedClose("2026-09-02", "S1", "D1", "c2", savedHour: 8, counted: 10m);

        var result = await CreateService().GetMonthlyStoreDailySalesAsync("2026-09", null, false, default);

        var days = Assert.Single(result.Stores).Days;
        Assert.Null(days[0].Cash);
        Assert.Equal(79.95m, days[0].CountedCash);
        Assert.Null(days[1].Revenue);
        Assert.Null(days[1].CountedCash);
    }

    [Theory]
    [InlineData("")]
    [InlineData("2026-13")]
    [InlineData("2026-9-1")]
    [InlineData("abc")]
    [InlineData("2019-12")]
    public async Task 月份格式无效抛出参数异常(string month)
    {
        await Assert.ThrowsAsync<ArgumentException>(() =>
            CreateService().GetMonthlyStoreDailySalesAsync(month, null, false, default));
    }

    private MonthlyStoreDailySalesReactService CreateService() =>
        new(CreateContext<SqlSugarContext>(_localDb), CreateContext<POSMSqlSugarContext>(_posmDb), _cache, _closeSource)
        {
            BusinessTodayProvider = () => new DateTime(2026, 10, 7),
        };

    private void SeedClose(
        string date,
        string storeCode,
        string deviceCode,
        string closeId,
        int savedHour,
        decimal counted,
        decimal cashOut = 0m
    )
    {
        var day = DateTime.SpecifyKind(DateTime.Parse(date), DateTimeKind.Utc);
        _closeSource.Archives.Add(new CashCloseArchive(
            storeCode,
            DateOnly.FromDateTime(day),
            deviceCode,
            closeId,
            day,
            day.AddDays(1),
            day.AddHours(savedHour),
            counted,
            counted,
            0m,
            cashOut));
    }

    private static StoreCashCloseSelection Selection(
        string date,
        string storeCode,
        string deviceCode,
        string closeId,
        bool isCurrent
    ) => new()
    {
        StoreCode = storeCode,
        BusinessDate = DateTime.Parse(date),
        DeviceCode = deviceCode,
        Mode = "Manual",
        CloseIdsJson = CashCloseSelectionResolver.SerializeCloseIds(new[] { closeId }),
        IsCurrent = isCurrent,
        SelectedAtUtc = DateTime.UtcNow,
    };

    private sealed class FakeCloseSource : ICashDailyCloseSource
    {
        public bool IsConnected => true;
        public List<CashCloseArchive> Archives { get; } = new();

        public Task<IReadOnlyList<CashCloseArchive>> GetArchivesAsync(
            IReadOnlyCollection<string> storeCodes,
            DateOnly from,
            DateOnly to,
            CancellationToken cancellationToken
        ) => Task.FromResult<IReadOnlyList<CashCloseArchive>>(Archives
            .Where(item => storeCodes.Contains(item.StoreCode) && item.BusinessDate >= from && item.BusinessDate <= to)
            .ToList());
    }

    private async Task SeedStatAsync(string date, string branchCode, string branchName, decimal amount)
    {
        await _localDb.Insertable(new StoreSalesStatistic
        {
            Date = DateTime.Parse(date),
            BranchCode = branchCode,
            BranchName = branchName,
            TotalAmount = amount,
        }).ExecuteCommandAsync();
    }

    private async Task SeedFreshStatesAsync(DateTime from, DateTime to)
    {
        for (var day = from; day <= to; day = day.AddDays(1))
        {
            await SeedStateAsync(
                day.ToString("yyyy-MM-dd"),
                SalesStatisticRefreshStatus.Fresh,
                lastAggregated: DateTime.UtcNow,
                completed: DateTime.UtcNow);
        }
    }

    private async Task SeedStateAsync(string date, string status, DateTime? lastAggregated, DateTime? completed)
    {
        await _localDb.Insertable(new SalesStatisticRefreshState
        {
            StatisticType = SalesStatisticType.StoreSales,
            Date = DateTime.Parse(date),
            Status = status,
            LastAggregatedAtUtc = lastAggregated,
            CompletedAtUtc = completed,
        }).ExecuteCommandAsync();
    }

    private async Task SeedOrderAsync(
        string orderGuid,
        DateTime orderTime,
        string? branchCode,
        string? deviceCode,
        int status,
        params (int Method, decimal Amount)[] payments
    )
    {
        await _posmDb.Insertable(new SalesOrder
        {
            OrderGuid = orderGuid,
            OrderTime = orderTime,
            BranchCode = branchCode,
            DeviceCode = deviceCode,
            Status = status,
        }).ExecuteCommandAsync();
        foreach (var (method, amount) in payments)
        {
            await _posmDb.Insertable(new PaymentDetail
            {
                PaymentGuid = Guid.NewGuid().ToString(),
                OrderGuid = orderGuid,
                PaymentMethod = method,
                Amount = amount,
            }).ExecuteCommandAsync();
        }
    }

    private static ConnectionConfig CreateConfig(string connectionString) => new()
    {
        ConnectionString = connectionString,
        DbType = DbType.Sqlite,
        IsAutoCloseConnection = false,
        InitKeyType = InitKeyType.Attribute,
    };

    /// <summary>数据上下文的构造函数要真实连接串；测试直接把已建好的 SQLite 客户端写进私有字段。</summary>
    private static TContext CreateContext<TContext>(ISqlSugarClient db)
        where TContext : class
    {
        var context = (TContext)RuntimeHelpers.GetUninitializedObject(typeof(TContext));
        typeof(TContext)
            .GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(context, db);
        return context;
    }

    public void Dispose()
    {
        _cache.Dispose();
        _localConnection.Dispose();
        _posmConnection.Dispose();
        if (File.Exists(_localDbPath)) SqliteTempFileCleanup.DeleteIfExists(_localDbPath);
        if (File.Exists(_posmDbPath)) SqliteTempFileCleanup.DeleteIfExists(_posmDbPath);
    }
}
