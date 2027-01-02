using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>订货推荐里不碰数据库的口径（方案 3.9 和第 10 节第 6、13、14 条）。</summary>
public sealed class StoreReorderRulesTests
{
    private const int Invoice = ProductOrderInnerSources.SupplierInvoice;
    private const int Order = ProductOrderInnerSources.WarehouseOrder;

    // ---- 建议订货量和状态 ----

    [Fact]
    public void 建议订货量_库存4日均1点5覆盖28天最小订货量12_建议48_该订了()
    {
        // 目标库存 1.5 × 28 = 42，缺 38，按 12 向上取整是 48；库存只够卖 2.67 天，撑不到「到货 + 安全」14 天。
        var decision = StoreReorderRules.Decide(4m, 1.5m, 28, 14, 0m, 12);

        Assert.NotNull(decision);
        Assert.Equal(42m, decision.TargetQuantity);
        Assert.Equal(48, decision.SuggestedQuantity);
        Assert.Equal(StoreReorderStatuses.Due, decision.Status);
        Assert.Equal(2.67m, decision.DaysOfCover);
    }

    [Fact]
    public void 建议订货量_库存够到目标_不用列出来()
    {
        Assert.Null(StoreReorderRules.Decide(42m, 1.5m, 28, 14, 0m, 12));
        Assert.Null(StoreReorderRules.Decide(50m, 1.5m, 28, 14, 0m, 12));
        // 不卖的商品目标库存是 0，库存是 0 也不用订。
        Assert.Null(StoreReorderRules.Decide(0m, 0m, 28, 14, 0m, 12));
    }

    [Fact]
    public void 建议订货量_库存撑得到到货加安全天数_可以等()
    {
        // 库存 30 够卖 20 天，过了 14 天的线；离目标 42 还差 12。
        var decision = StoreReorderRules.Decide(30m, 1.5m, 28, 14, 0m, 12);

        Assert.NotNull(decision);
        Assert.Equal(StoreReorderStatuses.CanWait, decision.Status);
        Assert.Equal(12, decision.SuggestedQuantity);
        Assert.Equal(20m, decision.DaysOfCover);
    }

    [Fact]
    public void 建议订货量_刚好撑到到货加安全天数_可以等()
    {
        // 库存 21 正好够卖 14 天：撑得到，不算「该订了」。
        var decision = StoreReorderRules.Decide(21m, 1.5m, 28, 14, 0m, 1);

        Assert.NotNull(decision);
        Assert.Equal(StoreReorderStatuses.CanWait, decision.Status);
        Assert.Equal(21, decision.SuggestedQuantity);
    }

    [Fact]
    public void 建议订货量_已订未到把缺的补够了_已订够了不给建议量()
    {
        var decision = StoreReorderRules.Decide(4m, 1.5m, 28, 14, 48m, 12);

        Assert.NotNull(decision);
        Assert.Equal(StoreReorderStatuses.Ordered, decision.Status);
        Assert.Equal(0, decision.SuggestedQuantity);
        Assert.Equal(42m, decision.TargetQuantity);
    }

    [Fact]
    public void 建议订货量_已订未到只补上一部分_剩下的照样取整()
    {
        // 缺 38，路上有 12，还差 26 → 36。
        var decision = StoreReorderRules.Decide(4m, 1.5m, 28, 14, 12m, 12);

        Assert.NotNull(decision);
        Assert.Equal(StoreReorderStatuses.Due, decision.Status);
        Assert.Equal(36, decision.SuggestedQuantity);
    }

    [Fact]
    public void 建议订货量_无库存数据_不给建议量只提示()
    {
        var decision = StoreReorderRules.Decide(null, 1.5m, 28, 14, 0m, 12);

        Assert.NotNull(decision);
        Assert.Equal(StoreReorderStatuses.NoStockData, decision.Status);
        Assert.Equal(0, decision.SuggestedQuantity);
        Assert.Null(decision.DaysOfCover);
        Assert.Equal(42m, decision.TargetQuantity);
    }

    [Fact]
    public void 建议订货量_卖超了库存是负数_按0算不多订()
    {
        var decision = StoreReorderRules.Decide(-5m, 1.5m, 28, 14, 0m, 12);

        Assert.NotNull(decision);
        Assert.Equal(48, decision.SuggestedQuantity);
        Assert.Equal(0m, decision.DaysOfCover);
    }

    [Theory]
    [InlineData(0, 12, 0)]
    [InlineData(-3, 12, 0)]
    [InlineData(1, 12, 12)]
    [InlineData(12, 12, 12)]
    [InlineData(12.01, 12, 24)]
    [InlineData(38, 12, 48)]
    [InlineData(50.4, 12, 60)]
    [InlineData(2.1, 1, 3)]
    // 最小订货量填成 0 或负数的当 1。
    [InlineData(2.1, 0, 3)]
    [InlineData(5, -4, 5)]
    public void 按最小订货量向上取整(double quantity, int inner, int expected) =>
        Assert.Equal(expected, StoreReorderRules.RoundUp((decimal)quantity, inner));

    // ---- 预计日均销量 ----

    [Fact]
    public void 预计日均_没有去年同期数据_只用近28天()
    {
        var forecast = StoreReorderRules.Forecast(42m, 28, null, 0, null);

        Assert.Equal(1.5m, forecast.RecentDaily);
        Assert.Equal(1.5m, forecast.ForecastDaily);
        Assert.Null(forecast.LastYearQuantity);
        Assert.Null(forecast.YearOverYear);
    }

    [Fact]
    public void 预计日均_有去年同期_近28天和去年乘同比各占一半()
    {
        // 近 28 天日均 1.5；去年同期往后 28 天日均 3，今年同比 0.8 → (1.5 + 3 × 0.8) ÷ 2 = 1.95。
        var forecast = StoreReorderRules.Forecast(42m, 28, 84m, 28, 0.8m);

        Assert.Equal(1.5m, forecast.RecentDaily);
        Assert.Equal(3m, forecast.LastYearDaily);
        Assert.Equal(0.8m, forecast.YearOverYear);
        Assert.Equal(1.95m, forecast.ForecastDaily);
        Assert.Equal(84m, forecast.LastYearQuantity);
    }

    [Fact]
    public void 预计日均_去年那段缺了一半以上的天数_当没有去年数据()
    {
        // 去年那 28 天只有 13 天有销量统计：样本太少，不用它，也不把缺的天数当成 0。
        var forecast = StoreReorderRules.Forecast(42m, 28, 39m, 13, 1m);

        Assert.Equal(1.5m, forecast.ForecastDaily);
        Assert.Null(forecast.LastYearQuantity);
        Assert.Null(forecast.YearOverYear);
    }

    [Fact]
    public void 预计日均_去年那段缺了几天_只按有数的天数求日均()
    {
        // 14 天有数、卖了 42：日均是 3，不是 42 ÷ 28 = 1.5。
        var forecast = StoreReorderRules.Forecast(42m, 28, 42m, 14, 1m);

        Assert.Equal(3m, forecast.LastYearDaily);
        Assert.Equal(2.25m, forecast.ForecastDaily);
    }

    [Fact]
    public void 预计日均_退货比卖的多_日均按0()
    {
        var forecast = StoreReorderRules.Forecast(-3m, 28, null, 0, null);

        Assert.Equal(0m, forecast.RecentDaily);
        Assert.Equal(0m, forecast.ForecastDaily);
        Assert.Equal(-3m, forecast.RecentQuantity);
    }

    [Fact]
    public void 预计日均_新开的店_按实际有数的天数算()
    {
        // 开业 7 天卖了 21：日均 3，不是 21 ÷ 28。
        Assert.Equal(3m, StoreReorderRules.Forecast(21m, 7, null, 0, null).ForecastDaily);
    }

    [Theory]
    [InlineData(1.2, 1.0, 1.2)]
    // 限制在 0.5–2 倍。
    [InlineData(3.0, 1.0, 2.0)]
    [InlineData(0.2, 1.0, 0.5)]
    [InlineData(0.0, 1.0, 0.5)]
    public void 今年同比_限制在0点5到2倍(double recentDaily, double lastYearDaily, double expected) =>
        Assert.Equal((decimal)expected, StoreReorderRules.YearOverYear((decimal)recentDaily, (decimal)lastYearDaily));

    [Fact]
    public void 今年同比_去年没卖或没有数_为空()
    {
        Assert.Null(StoreReorderRules.YearOverYear(1.5m, null));
        Assert.Null(StoreReorderRules.YearOverYear(1.5m, 0m));
    }

    // ---- 别店好卖 ----

    [Fact]
    public void 首批建议量_店均日销1点5规模系数1点2覆盖28天最小订货量12_首批60()
    {
        // 店均近 28 天 42 件（日销 1.5）：1.5 × 1.2 × 28 = 50.4，按 12 向上取整是 60。
        Assert.Equal(1.2m, StoreReorderRules.StoreScale(120m, 100m));
        Assert.Equal(60, StoreReorderRules.FirstOrder(42m, 1.2m, 28, 12));
        Assert.Equal(51, StoreReorderRules.FirstOrder(42m, 1.2m, 28, 1));
    }

    [Theory]
    // 正好是最小订货量的整数倍：÷28 除不尽的那点尾数不能让它多出一个最小订货量。
    [InlineData(24, 0.5, 28, 12, 12)]
    [InlineData(18, 1, 28, 6, 18)]
    [InlineData(20, 1, 28, 10, 20)]
    [InlineData(36, 1.5, 28, 6, 54)]
    [InlineData(20, 1, 42, 10, 30)]
    [InlineData(18, 1, 14, 3, 9)]
    [InlineData(17, 1.3, 35, 1, 28)]
    // 真的多出一点的照常向上取整；没销量的不订。
    [InlineData(20.01, 1, 28, 10, 30)]
    [InlineData(18.5, 1, 28, 6, 24)]
    [InlineData(0, 1, 28, 12, 0)]
    public void 首批建议量_正好是整数倍时不多订一个最小订货量(double averageSales, double scale, int coverDays, int inner, int expected)
    {
        Assert.Equal(expected, StoreReorderRules.FirstOrder((decimal)averageSales, (decimal)scale, coverDays, inner));
    }

    [Theory]
    [InlineData(300, 100, 1.5)]
    [InlineData(150, 100, 1.5)]
    [InlineData(10, 100, 0.5)]
    [InlineData(0, 100, 0.5)]
    [InlineData(80, 100, 0.8)]
    // 在卖的店都没有总销量时不放大也不缩小。
    [InlineData(80, 0, 1.0)]
    public void 本店规模系数_限制在0点5到1点5(double storeSales, double averageSales, double expected) =>
        Assert.Equal((decimal)expected, StoreReorderRules.StoreScale((decimal)storeSales, (decimal)averageSales));

    [Fact]
    public void 节日商品_不在节期里的不推_没有固定节期的交给季节货规则()
    {
        // 圣诞节期是 9-01 到 12-25，复活节是 3-01 到 4-30。
        Assert.True(StoreReorderRules.IsPastHoliday((int)HolidayType.Christmas, new DateTime(2027, 1, 1)));
        Assert.False(StoreReorderRules.IsPastHoliday((int)HolidayType.Christmas, new DateTime(2027, 12, 25)));
        Assert.True(StoreReorderRules.IsPastHoliday((int)HolidayType.Christmas, new DateTime(2027, 12, 26)));
        Assert.False(StoreReorderRules.IsPastHoliday((int)HolidayType.Easter, new DateTime(2027, 3, 15)));
        Assert.True(StoreReorderRules.IsPastHoliday((int)HolidayType.Halloween, new DateTime(2027, 11, 2)));

        Assert.False(StoreReorderRules.IsPastHoliday((int)HolidayType.Custom, new DateTime(2027, 1, 1)));
        Assert.False(StoreReorderRules.IsPastHoliday((int)HolidayType.Diaries, new DateTime(2027, 1, 1)));
        Assert.False(StoreReorderRules.HasFixedSeason(99));
        Assert.False(StoreReorderRules.IsPastHoliday(99, new DateTime(2027, 1, 1)));
    }

    [Fact]
    public void 季节货_去年同期往后28天不到近28天三成()
    {
        Assert.Equal(0.2m, StoreReorderRules.LastYearForwardRatio(10m, 2m));
        Assert.True(StoreReorderRules.IsSeasonal(0.2m));
        Assert.True(StoreReorderRules.IsSeasonal(0m));
        // 正好三成不算。
        Assert.False(StoreReorderRules.IsSeasonal(0.3m));
        Assert.False(StoreReorderRules.IsSeasonal(0.86m));

        // 近 28 天没卖、或者去年没有数：算不出比例，不当季节货。
        Assert.Null(StoreReorderRules.LastYearForwardRatio(0m, 2m));
        Assert.Null(StoreReorderRules.LastYearForwardRatio(10m, null));
        Assert.False(StoreReorderRules.IsSeasonal(null));
    }

    // ---- 最小订货量 ----

    [Fact]
    public void 最小订货量_A店订过24和24_B店订过12和12和12_取12()
    {
        var history = StoreReorderRules.InnerFromHistory([new(24, 2, Invoice), new(12, 3, Invoice)]);

        Assert.NotNull(history);
        Assert.Equal(12, history.Quantity);
        Assert.Equal(3, history.MatchedLineCount);
        Assert.Equal(5, history.OrderLineCount);
        Assert.Equal(Invoice, history.Source);
    }

    [Fact]
    public void 最小订货量_只出现过一次的零散数量不算()
    {
        // 30 次 12、1 次 1（补货时顺手多拿了一件）。
        var history = StoreReorderRules.InnerFromHistory([new(12, 30, Order), new(1, 1, Order)]);

        Assert.Equal(12, history!.Quantity);
        Assert.Equal(31, history.OrderLineCount);
    }

    [Fact]
    public void 最小订货量_出现过两次但不到全部订货行一成的不算()
    {
        // 6 出现 2 次、只占 40 行的 5%。
        var history = StoreReorderRules.InnerFromHistory([new(12, 38, Order), new(6, 2, Order)]);

        Assert.Equal(12, history!.Quantity);

        // 占到一成就算：20 行里 2 次。
        Assert.Equal(6, StoreReorderRules.InnerFromHistory([new(12, 18, Order), new(6, 2, Order)])!.Quantity);
    }

    [Fact]
    public void 最小订货量_全公司只有一条订货记录_先用那一次的数量()
    {
        var history = StoreReorderRules.InnerFromHistory([new(36, 1, Invoice)]);

        Assert.Equal(36, history!.Quantity);
        Assert.Equal(1, history.MatchedLineCount);
    }

    [Fact]
    public void 最小订货量_每次订的都不一样_用出现最多的_并列取小的()
    {
        Assert.Equal(10, StoreReorderRules.InnerFromHistory([new(30, 1, Invoice), new(10, 1, Invoice), new(20, 1, Invoice)])!.Quantity);
    }

    [Fact]
    public void 最小订货量_两种单据合起来看_取小的()
    {
        // 进货单按 24 订过 3 次，仓库订单按 12 订过 2 次。
        var history = StoreReorderRules.InnerFromHistory([new(24, 3, Invoice), new(12, 2, Order)]);

        Assert.Equal(12, history!.Quantity);
        Assert.Equal(Order, history.Source);
        Assert.Equal(3, history.InvoiceLineCount);
        Assert.Equal(2, history.WarehouseOrderLineCount);

        // 同一个数量两种单据里各出现一次，合起来是两次，算数。
        Assert.Equal(24, StoreReorderRules.InnerFromHistory([new(24, 1, Invoice), new(24, 1, Order), new(48, 1, Order)])!.Quantity);
    }

    [Fact]
    public void 最小订货量_没有订货记录_为空()
    {
        Assert.Null(StoreReorderRules.InnerFromHistory([]));
        // 数量 0 或负数的行不算订货记录。
        Assert.Null(StoreReorderRules.InnerFromHistory([new(0, 5, Invoice), new(-12, 2, Order)]));
    }

    [Theory]
    // 总部手工改的 → 历史上订的最小数量 → 仓库档案 → 1。
    [InlineData(6, 12, 24, 6)]
    [InlineData(null, 12, 24, 12)]
    [InlineData(null, null, 24, 24)]
    [InlineData(null, null, null, 1)]
    [InlineData(0, 0, 0, 1)]
    public void 生效的最小订货量_手工改的优先(int? manual, int? history, int? archive, int expected) =>
        Assert.Equal(expected, StoreReorderRules.EffectiveInner(manual, history, archive));

    [Fact]
    public void 仓库供应商_只认编码200()
    {
        Assert.True(StoreReorderRules.IsWarehouse("200"));
        Assert.True(StoreReorderRules.IsWarehouse(" 200 "));
        Assert.False(StoreReorderRules.IsWarehouse("112"));
        Assert.False(StoreReorderRules.IsWarehouse(null));
    }

    [Theory]
    [InlineData("Execution Timeout Expired. The timeout period elapsed prior to completion of the operation.", StoreReorderFailureKinds.Timeout)]
    [InlineData("The wait operation timed out.", StoreReorderFailureKinds.Timeout)]
    [InlineData("查询超时", StoreReorderFailureKinds.Timeout)]
    [InlineData("Violation of PRIMARY KEY constraint 'PK_StoreReorderSuggestion'. Cannot insert duplicate key in object 'dbo.StoreReorderSuggestion'.", StoreReorderFailureKinds.Other)]
    [InlineData(null, StoreReorderFailureKinds.Other)]
    public void 重算没成功_页面只拿到大类_不带报错原文(string? message, string expected)
    {
        Assert.Equal(expected, StoreReorderFailureKinds.Classify(message));
    }
}
