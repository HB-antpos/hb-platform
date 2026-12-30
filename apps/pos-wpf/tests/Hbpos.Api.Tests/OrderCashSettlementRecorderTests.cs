using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;

namespace Hbpos.Api.Tests;

public sealed class OrderCashSettlementRecorderTests
{
    [Fact]
    public async Task 现金单带实收与找零_原样交给存储层_门店与设备编码去掉首尾空白()
    {
        var store = new RecordingStore();
        var recorder = new OrderCashSettlementRecorder(store);
        // 照片里那张单：应收 2.50，顾客给 5.00，找零 2.50。
        var request = CreateRequest(2.50m, cash: 2.50m, tendered: 5.00m, change: 2.50m, storeCode: " S01 ", deviceCode: " POS01 ");

        await recorder.TryRecordAsync(request, CancellationToken.None);

        var call = Assert.Single(store.Calls);
        Assert.Equal(request.OrderGuid, call.OrderGuid);
        Assert.Equal("S01", call.StoreCode);
        Assert.Equal("POS01", call.DeviceCode);
        Assert.Equal(new OrderCashSettlement(5.00m, 2.50m), call.Settlement);
    }

    [Fact]
    public async Task 刚好付清_找零为零也要存()
    {
        var store = new RecordingStore();

        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(2.50m, cash: 2.50m, tendered: 2.50m, change: 0m),
            CancellationToken.None);

        Assert.Equal(new OrderCashSettlement(2.50m, 0m), Assert.Single(store.Calls).Settlement);
    }

    [Fact]
    public async Task 现金取整让实收减找零与现金付款差两分_实收照存()
    {
        var store = new RecordingStore();

        // 应收 2.52，现金按 5 分取整收 2.50：实收 5.00 − 找零 2.50 = 2.50，与付款行 2.52 差 2 分。
        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(2.52m, cash: 2.52m, tendered: 5.00m, change: 2.50m),
            CancellationToken.None);

        Assert.Equal(new OrderCashSettlement(5.00m, 2.50m), Assert.Single(store.Calls).Settlement);
    }

    [Theory]
    [InlineData(null)]       // 没带实收
    [InlineData(1.00)]       // 实收小于找零
    [InlineData(-5.00)]      // 负数
    [InlineData(5.001)]      // 超过两位小数
    [InlineData(9.00)]       // 实收 − 找零与现金付款对不上
    public async Task 实收不可信_只丢掉实收_找零照存(double? tendered)
    {
        var store = new RecordingStore();

        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(2.50m, cash: 2.50m, tendered: tendered is null ? null : (decimal)tendered.Value, change: 2.50m),
            CancellationToken.None);

        Assert.Equal(new OrderCashSettlement(null, 2.50m), Assert.Single(store.Calls).Settlement);
    }

    [Fact]
    public async Task 没带找零_不访问存储层()
    {
        var store = new RecordingStore();

        // 旧收银端、非现金单：两个字段都不带；只带实收不带找零也不存。
        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(2.50m, cash: 2.50m, tendered: null, change: null), CancellationToken.None);
        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(2.50m, cash: 2.50m, tendered: 5.00m, change: null), CancellationToken.None);

        Assert.Empty(store.Calls);
    }

    [Fact]
    public async Task 找零不合法_退款单_没有现金付款_都不存()
    {
        var store = new RecordingStore();
        var recorder = new OrderCashSettlementRecorder(store);

        // 找零为负、超过两位小数、超过上限。
        await recorder.TryRecordAsync(CreateRequest(2.50m, cash: 2.50m, tendered: 5.00m, change: -0.50m), CancellationToken.None);
        await recorder.TryRecordAsync(CreateRequest(2.50m, cash: 2.50m, tendered: 5.00m, change: 2.505m), CancellationToken.None);
        await recorder.TryRecordAsync(
            CreateRequest(2.50m, cash: 2.50m, tendered: null, change: OrderCashSettlementRules.MaxAmount + 0.01m),
            CancellationToken.None);
        // 退款单（实收金额为负）不存在找零。
        await recorder.TryRecordAsync(CreateRequest(-2.50m, cash: -2.50m, tendered: 0m, change: 0m), CancellationToken.None);
        // 纯刷卡单即使带了找零也不存。
        await recorder.TryRecordAsync(CreateRequest(2.50m, cash: null, tendered: 5.00m, change: 2.50m), CancellationToken.None);

        Assert.Empty(store.Calls);
    }

    [Fact]
    public async Task 现金加刷卡的混合单_按现金那一部分核对实收()
    {
        var store = new RecordingStore();

        // 应收 10.00：现金付 4.00（给 5.00 找 1.00），其余 6.00 刷卡。
        await new OrderCashSettlementRecorder(store).TryRecordAsync(
            CreateRequest(10.00m, cash: 4.00m, tendered: 5.00m, change: 1.00m, card: 6.00m),
            CancellationToken.None);

        Assert.Equal(new OrderCashSettlement(5.00m, 1.00m), Assert.Single(store.Calls).Settlement);
    }

    [Fact]
    public async Task 存储层抛异常或请求被取消_记录器都不向上抛()
    {
        var failing = new OrderCashSettlementRecorder(new RecordingStore(new InvalidOperationException("db down")));
        var cancelled = new OrderCashSettlementRecorder(new RecordingStore(new OperationCanceledException()));
        var request = CreateRequest(2.50m, cash: 2.50m, tendered: 5.00m, change: 2.50m);

        // 两次调用都必须正常返回：订单此时已经入库，旁路失败不能变成同步失败。
        await failing.TryRecordAsync(request, CancellationToken.None);
        await cancelled.TryRecordAsync(request, CancellationToken.None);
    }

    [Fact]
    public void 入库语句同时带幂等条件与订单归属校验()
    {
        var sql = SqlSugarOrderCashSettlementStore.InsertIfAbsentSql;

        // 幂等：同一订单已存过就不再插入（重试上传不会改写第一次存下的值）。
        Assert.Contains("NOT EXISTS", sql);
        Assert.Contains("[POSM_OrderCashSettlement] WITH (UPDLOCK, HOLDLOCK)", sql);
        // 归属：订单必须已入库且属于这家店这台设备，否则拿别店订单号重发同步请求就能给别人的订单写上假的找零。
        Assert.Contains("FROM [dbo].[sales_order] WITH (READCOMMITTED)", sql);
        Assert.Contains("[BranchCode] = @StoreCode", sql);
        Assert.Contains("[DeviceCode] = @DeviceCode", sql);
    }

    [Fact]
    public void 建表语句_订单号为主键_实收可空_找零必填()
    {
        var sql = SqlSugarOrderCashSettlementSchemaInitializer.EnsureTableSql;

        Assert.Contains("[OrderGuid] NVARCHAR(50) NOT NULL CONSTRAINT [PK_POSM_OrderCashSettlement] PRIMARY KEY", sql);
        Assert.Contains("[CashTenderedAmount] DECIMAL(18, 2) NULL", sql);
        Assert.Contains("[CashChangeAmount] DECIMAL(18, 2) NOT NULL", sql);
        // 建表前先判断是否已存在：重复启动不会报错。
        Assert.Contains("IF OBJECT_ID(N'[dbo].[POSM_OrderCashSettlement]', N'U') IS NULL", sql);
        // 不碰旧收银系统共用的订单表结构。
        Assert.DoesNotContain("ALTER TABLE", sql);
    }

    private static OrderSyncRequest CreateRequest(
        decimal actualAmount,
        decimal? cash,
        decimal? tendered,
        decimal? change,
        decimal? card = null,
        string storeCode = "S01",
        string deviceCode = "POS01")
    {
        var payments = new List<PaymentSyncDto>();
        if (cash is { } cashAmount)
        {
            payments.Add(new PaymentSyncDto(Guid.NewGuid(), PaymentMethodKind.Cash, cashAmount, null));
        }

        if (card is { } cardAmount)
        {
            payments.Add(new PaymentSyncDto(Guid.NewGuid(), PaymentMethodKind.Card, cardAmount, "REF"));
        }

        return new OrderSyncRequest(
            Guid.NewGuid(),
            storeCode,
            deviceCode,
            "C01",
            "Cashier",
            DateTimeOffset.Parse("2026-12-10T10:00:00Z"),
            actualAmount,
            0m,
            actualAmount,
            [],
            payments,
            CashTenderedAmount: tendered,
            CashChangeAmount: change);
    }

    private sealed record StoreCall(Guid OrderGuid, string StoreCode, string DeviceCode, OrderCashSettlement Settlement);

    private sealed class RecordingStore(Exception? failure = null) : IOrderCashSettlementStore
    {
        public List<StoreCall> Calls { get; } = [];

        public Task<bool> InsertIfAbsentAsync(
            Guid orderGuid,
            string storeCode,
            string deviceCode,
            OrderCashSettlement settlement,
            CancellationToken cancellationToken)
        {
            if (failure is not null)
            {
                throw failure;
            }

            Calls.Add(new StoreCall(orderGuid, storeCode, deviceCode, settlement));
            return Task.FromResult(true);
        }

        public Task<OrderCashSettlement?> FindAsync(Guid orderGuid, CancellationToken cancellationToken) =>
            Task.FromResult<OrderCashSettlement?>(null);
    }
}
