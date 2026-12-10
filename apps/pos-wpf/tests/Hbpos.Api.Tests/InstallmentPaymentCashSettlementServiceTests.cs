using Hbpos.Api.Services;
using Hbpos.Contracts.Installments;
using Hbpos.Contracts.Orders;

namespace Hbpos.Api.Tests;

public sealed class InstallmentPaymentCashSettlementServiceTests
{
    private static readonly Guid InstallmentGuid = Guid.Parse("11111111-2222-3333-4444-555555555555");
    private static readonly Guid CashPaymentGuid = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000001");
    private static readonly Guid CardPaymentGuid = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000002");

    [Theory]
    // 正常：实收 50、找零 30、入账 20。
    [InlineData("20", "50", "30", true, "50", "30")]
    // 刚好付清：找零 0 也要存。
    [InlineData("20", "20", "0", true, "20", "0")]
    // 没带实收：只存找零。
    [InlineData("20", null, "30", true, null, "30")]
    // 实收比找零还少：丢掉实收，找零照存。
    [InlineData("20", "10", "30", true, null, "30")]
    // 实收 − 找零 与入账金额差太多：丢掉实收。
    [InlineData("20", "60", "30", true, null, "30")]
    // 现金取整造成的几分钱差异仍然信实收。
    [InlineData("19.98", "50", "30", true, "50", "30")]
    public void 现金付款按订单同一条规则整理实收和找零(
        string applied,
        string? tendered,
        string? change,
        bool expected,
        string? expectedTendered,
        string expectedChange)
    {
        var ok = InstallmentPaymentCashSettlementRules.TryNormalize(
            PaymentMethodKind.Cash,
            Money(applied)!.Value,
            Money(tendered),
            Money(change),
            out var settlement);

        Assert.Equal(expected, ok);
        Assert.Equal(Money(expectedTendered), settlement.CashTenderedAmount);
        Assert.Equal(Money(expectedChange), settlement.CashChangeAmount);
    }

    [Theory]
    // 找零缺失、为负、超过上限、超过两位小数都不存。
    [InlineData("1", "20", "50", null)]
    [InlineData("1", "20", "50", "-0.01")]
    [InlineData("1", "20", "50", "1000000.01")]
    [InlineData("1", "20", "50", "30.001")]
    // 刷卡、代金券付款不存找零。
    [InlineData("2", "20", "50", "30")]
    [InlineData("3", "20", "50", "30")]
    // 入账金额不是正数（退款行）不存。
    [InlineData("1", "0", "50", "30")]
    [InlineData("1", "-20", "50", "30")]
    public void 不是合法的现金找零时不入库(string method, string applied, string? tendered, string? change)
    {
        var ok = InstallmentPaymentCashSettlementRules.TryNormalize(
            (PaymentMethodKind)int.Parse(method, System.Globalization.CultureInfo.InvariantCulture),
            Money(applied)!.Value,
            Money(tendered),
            Money(change),
            out _);

        Assert.False(ok);
    }

    [Fact]
    public async Task 没带找零时完全不访问数据库()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore { ThrowOnAccess = true };
        var service = new InstallmentPaymentCashSettlementService(store);

        await service.TryRecordAsync(
            InstallmentGuid,
            CashPaymentGuid,
            PaymentMethodKind.Cash,
            20m,
            cashTenderedAmount: 50m,
            cashChangeAmount: null,
            CancellationToken.None);

        Assert.Equal(0, store.InsertCalls);
    }

    [Fact]
    public async Task 存找零失败不向上抛()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore { ThrowOnAccess = true };
        var service = new InstallmentPaymentCashSettlementService(store);

        // 付款已经入账：这里抛出去会让收银端以为收款失败。
        await service.TryRecordAsync(
            InstallmentGuid,
            CashPaymentGuid,
            PaymentMethodKind.Cash,
            20m,
            50m,
            30m,
            CancellationToken.None);

        Assert.Equal(1, store.InsertCalls);
    }

    [Fact]
    public async Task 同一笔付款只存第一次的值()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore();
        var service = new InstallmentPaymentCashSettlementService(store);

        await service.TryRecordAsync(InstallmentGuid, CashPaymentGuid, PaymentMethodKind.Cash, 20m, 50m, 30m, CancellationToken.None);
        await service.TryRecordAsync(InstallmentGuid, CashPaymentGuid, PaymentMethodKind.Cash, 20m, 100m, 80m, CancellationToken.None);

        var stored = Assert.Single(store.Rows);
        Assert.Equal(CashPaymentGuid, stored.Key);
        Assert.Equal(new OrderCashSettlement(50m, 30m), stored.Value);
    }

    [Fact]
    public async Task 详情里只给已入账的现金付款补上找零()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore();
        store.Rows[CashPaymentGuid] = new OrderCashSettlement(50m, 30m);
        // 即使表里混进了刷卡付款的行，也不能补到刷卡付款上。
        store.Rows[CardPaymentGuid] = new OrderCashSettlement(99m, 9m);
        var service = new InstallmentPaymentCashSettlementService(store);

        var enriched = await service.EnrichAsync(
            CreateDetails(
                Payment(CashPaymentGuid, PaymentMethodKind.Cash, 20m),
                Payment(CardPaymentGuid, PaymentMethodKind.Card, 10m)),
            CancellationToken.None);

        var cash = enriched.Payments.Single(payment => payment.PaymentGuid == CashPaymentGuid);
        Assert.Equal(50m, cash.CashTenderedAmount);
        Assert.Equal(30m, cash.CashChangeAmount);
        var card = enriched.Payments.Single(payment => payment.PaymentGuid == CardPaymentGuid);
        Assert.Null(card.CashTenderedAmount);
        Assert.Null(card.CashChangeAmount);
    }

    [Fact]
    public async Task 没有现金付款的分期单不读找零表()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore { ThrowOnAccess = true };
        var service = new InstallmentPaymentCashSettlementService(store);
        var details = CreateDetails(Payment(CardPaymentGuid, PaymentMethodKind.Card, 20m));

        var enriched = await service.EnrichAsync(details, CancellationToken.None);

        Assert.Same(details, enriched);
        Assert.Equal(0, store.FindCalls);
    }

    [Fact]
    public async Task 读找零失败时原样返回详情()
    {
        var store = new InMemoryInstallmentPaymentCashSettlementStore { ThrowOnAccess = true };
        var service = new InstallmentPaymentCashSettlementService(store);
        var details = CreateDetails(Payment(CashPaymentGuid, PaymentMethodKind.Cash, 20m));

        var enriched = await service.EnrichAsync(details, CancellationToken.None);

        Assert.Same(details, enriched);
        Assert.Equal(1, store.FindCalls);
    }

    [Fact]
    public void 插入语句_幂等并核对付款属于这张分期单且是已入账的现金付款()
    {
        var sql = SqlSugarInstallmentPaymentCashSettlementStore.InsertIfAbsentSql;

        Assert.Contains("WHERE NOT EXISTS", sql);
        Assert.Contains("WITH (UPDLOCK, HOLDLOCK)", sql);
        Assert.Contains("FROM [dbo].[InstallmentPayment] WITH (READCOMMITTED)", sql);
        Assert.Contains("[InstallmentGuid] = @InstallmentGuid", sql);
        Assert.Contains("[Method] = @CashMethod", sql);
        Assert.Contains("[Status] = @RecordedStatus", sql);
        Assert.Contains("[Amount] > 0", sql);
    }

    [Fact]
    public void 建表语句_付款号为主键_并按分期单号建索引()
    {
        var sql = SqlSugarOrderCashSettlementSchemaInitializer.EnsureTableSql;

        Assert.Contains("IF OBJECT_ID(N'[dbo].[POSM_InstallmentPaymentCashSettlement]', N'U') IS NULL", sql);
        Assert.Contains(
            "[PaymentGuid] NVARCHAR(36) NOT NULL CONSTRAINT [PK_POSM_InstallmentPaymentCashSettlement] PRIMARY KEY",
            sql);
        Assert.Contains("[IX_POSM_InstallmentPaymentCashSettlement_InstallmentGuid]", sql);
        // 分期付款表主后台也在维护：这里不往上加列。
        Assert.DoesNotContain("ALTER TABLE", sql);
    }

    private static decimal? Money(string? text) =>
        text is null ? null : decimal.Parse(text, System.Globalization.CultureInfo.InvariantCulture);

    private static InstallmentPaymentDto Payment(Guid paymentGuid, PaymentMethodKind method, decimal amount) =>
        new(
            paymentGuid,
            method,
            amount,
            null,
            InstallmentPaymentStatus.Recorded,
            DateTimeOffset.Parse("2026-12-10T01:00:00Z"),
            "C01",
            "POS01");

    private static InstallmentDetailsDto CreateDetails(params InstallmentPaymentDto[] payments) =>
        new(
            InstallmentGuid,
            "L-S01-0001",
            "S01",
            "POS01",
            "C01",
            "Cashier",
            "Alice",
            "0400000000",
            DateTimeOffset.Parse("2026-12-10T01:00:00Z"),
            100m,
            20m,
            20m,
            payments.Sum(payment => payment.Amount),
            100m - payments.Sum(payment => payment.Amount),
            InstallmentStatus.Active,
            [],
            payments,
            PickupInfo: null,
            CancellationInfo: null);
}

/// <summary>测试替身：内存里的分期付款现金结算表，行为与真实存储一致（同一笔付款只存第一次）。</summary>
internal sealed class InMemoryInstallmentPaymentCashSettlementStore : IInstallmentPaymentCashSettlementStore
{
    public Dictionary<Guid, OrderCashSettlement> Rows { get; } = [];

    public bool ThrowOnAccess { get; set; }

    public int InsertCalls { get; private set; }

    public int FindCalls { get; private set; }

    public Task<bool> InsertIfAbsentAsync(
        Guid installmentGuid,
        Guid paymentGuid,
        OrderCashSettlement settlement,
        CancellationToken cancellationToken)
    {
        InsertCalls++;
        if (ThrowOnAccess)
        {
            throw new InvalidOperationException("settlement store is unavailable");
        }

        return Task.FromResult(Rows.TryAdd(paymentGuid, settlement));
    }

    public Task<IReadOnlyDictionary<Guid, OrderCashSettlement>> FindByInstallmentAsync(
        Guid installmentGuid,
        CancellationToken cancellationToken)
    {
        FindCalls++;
        if (ThrowOnAccess)
        {
            throw new InvalidOperationException("settlement store is unavailable");
        }

        return Task.FromResult<IReadOnlyDictionary<Guid, OrderCashSettlement>>(
            new Dictionary<Guid, OrderCashSettlement>(Rows));
    }
}
