using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>同步规划纯函数：执行与预览共用，这里锁住每条规则。</summary>
public class ProductStoreSyncPlannerTests
{
    private static readonly ProductStoreSyncPlanner.SourceValues Source = new(
        "P001",
        "200",
        PurchasePrice: 6.2m,
        RetailPrice: 15.5m,
        IsAutoPricing: true,
        IsSpecialProduct: false,
        SuggestedDiscountRate: null
    );

    private static readonly StorePriceTarget Target = new(15.5m, null);

    [Fact]
    public void 直接改价_零售价不同时写入并允许新建待换标签()
    {
        var request = Request(ProductStoreSyncModes.DirectUpdate, "retailPrice", "purchasePrice");
        var plan = ProductStoreSyncPlanner.Plan(request, Source, Existing(retail: 12.99m, purchase: 5.8m));

        Assert.True(plan.WriteRetail);
        Assert.Equal(15.5m, plan.RetailPrice);
        Assert.True(plan.WritePurchase);
        Assert.True(plan.RetailOrDiscountChanged);
        Assert.Equal(12.99m, plan.OldRetailPrice);
        Assert.True(ProductStoreSyncPlanner.CanCreatePriceTask(request, plan));
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.LabelOnly,
            ProductStoreSyncPlanner.Classify(request, plan, Target, null, pendingTasksAvailable: true)
        );
    }

    [Fact]
    public void 通知分店改价_零售价折扣不写_进货价和自动定价照写()
    {
        var request = Request(ProductStoreSyncModes.NotifyStores, "retailPrice", "discountRate", "purchasePrice", "isAutoPricing");
        var source = Source with { SuggestedDiscountRate = 0.1m };
        var plan = ProductStoreSyncPlanner.Plan(request, source, Existing(retail: 12.99m, purchase: 5.8m));

        Assert.False(plan.WriteRetail);
        Assert.False(plan.WriteDiscount);
        Assert.True(plan.WritePurchase);
        Assert.True(plan.WriteAutoPricing);
        Assert.False(plan.RetailOrDiscountChanged);
        Assert.True(ProductStoreSyncPlanner.CanCreatePriceTask(request, plan));
        // 自动定价写成「是」后引擎不比零售价，只剩折扣差异 → 仍是需改价。
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.PriceUpdate,
            ProductStoreSyncPlanner.Classify(request, plan, Target with { DiscountRate = 0.1m }, null, true)
        );
    }

    [Fact]
    public void 只补空值_已有值不写_空值才写()
    {
        var request = Request(ProductStoreSyncModes.DirectUpdate, "retailPrice", "purchasePrice");
        request.OnlyFillEmpty = true;

        var filled = ProductStoreSyncPlanner.Plan(request, Source, Existing(retail: 12.99m, purchase: 5.8m));
        var empty = ProductStoreSyncPlanner.Plan(request, Source, Existing(retail: null, purchase: 0m));

        Assert.False(filled.WriteRetail);
        Assert.False(filled.WritePurchase);
        Assert.False(filled.HasWrites);
        Assert.True(empty.WriteRetail);
        Assert.True(empty.WritePurchase);
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.NotNotified,
            ProductStoreSyncPlanner.Classify(request, filled, Target, null, true)
        );
    }

    [Fact]
    public void 特殊商品默认整条跳过_不允许建任务()
    {
        var request = Request(ProductStoreSyncModes.DirectUpdate, "retailPrice", "purchasePrice");
        var plan = ProductStoreSyncPlanner.Plan(request, Source, Existing(retail: 13.5m, purchase: 6m, special: true));

        Assert.True(plan.SkippedSpecial);
        Assert.False(plan.HasWrites);
        Assert.False(ProductStoreSyncPlanner.CanCreatePriceTask(request, plan));
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.SkippedSpecial,
            ProductStoreSyncPlanner.Classify(request, plan, Target, null, true)
        );
    }

    [Fact]
    public void 分店没有记录_新建且不发任务()
    {
        var request = Request(ProductStoreSyncModes.NotifyStores, "retailPrice");
        var plan = ProductStoreSyncPlanner.Plan(request, Source, null);

        Assert.True(plan.IsNew);
        Assert.Equal(15.5m, plan.RetailPrice);
        Assert.False(ProductStoreSyncPlanner.CanCreatePriceTask(request, plan));
        Assert.Equal(
            ProductStoreSyncPreviewOutcomes.Created,
            ProductStoreSyncPlanner.Classify(request, plan, Target, null, true)
        );
    }

    [Fact]
    public void 没设建议折扣_折扣不写()
    {
        var request = Request(ProductStoreSyncModes.DirectUpdate, "discountRate");
        var plan = ProductStoreSyncPlanner.Plan(request, Source, Existing(retail: 15.5m, purchase: 6.2m, discount: 0.2m));

        Assert.False(plan.WriteDiscount);
        Assert.Equal(0.2m, plan.DiscountRate);
    }

    [Fact]
    public void 主档没有零售价时不清空分店价()
    {
        var request = Request(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        var plan = ProductStoreSyncPlanner.Plan(request, Source with { RetailPrice = null }, Existing(retail: 12.99m, purchase: 5m));

        Assert.False(plan.WriteRetail);
        Assert.Equal(12.99m, plan.RetailPrice);
    }

    [Fact]
    public void 套装子项零售价_通知模式和父商品跳过时都不写()
    {
        var direct = Request(ProductStoreSyncModes.DirectUpdate, "retailPrice");
        var notify = Request(ProductStoreSyncModes.NotifyStores, "retailPrice");

        Assert.True(ProductStoreSyncPlanner.ShouldWriteMultiCodeRetail(direct, 10m, 12m, parentSkipped: false));
        Assert.False(ProductStoreSyncPlanner.ShouldWriteMultiCodeRetail(direct, 10m, 12m, parentSkipped: true));
        Assert.False(ProductStoreSyncPlanner.ShouldWriteMultiCodeRetail(notify, 10m, 12m, parentSkipped: false));
    }

    private static SyncProductsToStoresRequest Request(string mode, params string[] fields)
    {
        var request = new SyncProductsToStoresRequest
        {
            ProductCodes = ["P001"],
            StoreCodes = ["1001"],
            Fields = fields.ToList(),
            Mode = mode,
        };
        return request.NormalizeFieldSelection();
    }

    private static StoreRetailPrice Existing(decimal? retail, decimal? purchase, bool special = false, decimal? discount = null) =>
        new()
        {
            UUID = "U1",
            StoreCode = "1001",
            ProductCode = "P001",
            StoreRetailPriceValue = retail,
            PurchasePrice = purchase,
            DiscountRate = discount,
            IsSpecialProduct = special,
            IsAutoPricing = false,
            IsActive = true,
        };
}
