using BlazorApp.Shared.DTOs;
using Xunit;

namespace BlazorApp.Api.Tests;

public class SyncProductsToStoresRequestTests
{
    [Fact]
    public void NormalizeFieldSelection_前端只传Fields时只同步勾选字段()
    {
        var request = new SyncProductsToStoresRequest
        {
            ProductCodes = ["P001"],
            StoreCodes = ["S01"],
            Fields = ["retailPrice"],
        };

        request.NormalizeFieldSelection();

        Assert.False(request.SyncPurchasePrice);
        Assert.True(request.SyncRetailPrice);
        Assert.False(request.SyncIsAutoPricing);
        Assert.False(request.SyncIsSpecialProduct);
        Assert.False(request.SyncDiscountRate);
    }

    [Fact]
    public void NormalizeFieldSelection_Fields勾选折扣时同步建议折扣()
    {
        var request = new SyncProductsToStoresRequest
        {
            ProductCodes = ["P001"],
            StoreCodes = ["S01"],
            Fields = ["discountRate"],
        };

        request.NormalizeFieldSelection();

        Assert.False(request.SyncPurchasePrice);
        Assert.False(request.SyncRetailPrice);
        Assert.False(request.SyncIsAutoPricing);
        Assert.False(request.SyncIsSpecialProduct);
        Assert.True(request.SyncDiscountRate);
    }

    [Fact]
    public void NormalizeFieldSelection_旧调用不传Fields时不同步折扣_默认直接改价并跳过特殊商品()
    {
        var request = new SyncProductsToStoresRequest
        {
            ProductCodes = ["P001"],
            StoreCodes = ["S01"],
            Mode = "unknown",
        };

        request.NormalizeFieldSelection();

        Assert.False(request.SyncDiscountRate);
        Assert.Equal(ProductStoreSyncModes.DirectUpdate, request.Mode);
        Assert.True(request.SkipSpecialProducts);
        Assert.True(request.CreatePriceTasks);
    }

    [Fact]
    public void NormalizeFieldSelection_通知分店改价时只补空值不生效()
    {
        var request = new SyncProductsToStoresRequest
        {
            ProductCodes = ["P001"],
            StoreCodes = ["S01"],
            Fields = ["retailPrice"],
            Mode = "notifystores",
            OnlyFillEmpty = true,
        };

        request.NormalizeFieldSelection();

        Assert.Equal(ProductStoreSyncModes.NotifyStores, request.Mode);
        Assert.False(request.OnlyFillEmpty);
    }
}
