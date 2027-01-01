using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>各店的库存设置：启用、启用日、新店模式、自动入库，以及改了之后要不要整店重算。</summary>
public sealed class StoreInventorySettingsTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();

    private StoreInventorySettingsService Service => new(_data.Context, _data.Clock);

    public void Dispose() => _data.Dispose();

    private static StoreInventoryOperator Manager(bool canManage = true) =>
        new("u-boss", "Boss", canManage, [new StoreInventoryStore(StoreCode, "Orion", false), new StoreInventoryStore(OtherStoreCode, "Inala", true)]);

    [Fact]
    public async Task 分店清单_没设置过的也在里面_时间是分店当地的()
    {
        _data.Enable();
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.SalesSyncedAtUtc == new DateTime(2027, 1, 1, 3, 0, 0))
            .Where(row => row.StoreCode == StoreCode)
            .ExecuteCommand();

        var result = await Service.GetStoresAsync(Manager());

        Assert.True(result.CanManage);
        Assert.Equal([StoreCode, OtherStoreCode], result.Stores.Select(store => store.StoreCode));
        var enabled = result.Stores[0];
        Assert.Equal((true, new DateOnly(2026, 12, 15), false), (enabled.IsEnabled, enabled.EnabledDate!.Value, enabled.CanReceive));
        Assert.Equal((new DateOnly(2027, 1, 1), new DateTime(2027, 1, 1, 14, 0, 0)), (enabled.StockDate!.Value, enabled.SalesSyncedAt!.Value));
        var untouched = result.Stores[1];
        Assert.Equal((false, null, null), (untouched.IsEnabled, untouched.EnabledDate, untouched.StockDate));
        // 还没启用过的，页面按默认值预填：签收自动入库、进货单 7 天没点自动入库。
        Assert.Equal((true, 7, true), (untouched.AutoReceiveOnSign, untouched.AutoReceiveInvoiceDays!.Value, untouched.CanReceive));
        Assert.Equal(new DateOnly(2027, 1, 1), untouched.Today);
    }

    [Fact]
    public async Task 启用_要选启用日_不能晚于今天_也不能太早()
    {
        async Task<(int, string?)> SaveAsync(DateOnly? enabledDate, int? days = 7)
        {
            var result = await Service.SaveAsync(
                Manager(), StoreCode, new SaveStoreInventorySettingRequest { IsEnabled = true, EnabledDate = enabledDate, AutoReceiveInvoiceDays = days });
            return (result.StatusCode, result.ErrorCode);
        }
        (int, string?) invalid = (400, StoreInventoryErrorCodes.InvalidRequest);

        Assert.Equal(invalid, await SaveAsync(null));
        Assert.Equal(invalid, await SaveAsync(new(2027, 1, 2)));
        Assert.Equal(invalid, await SaveAsync(new(2026, 7, 4)));
        Assert.Equal(invalid, await SaveAsync(new(2027, 1, 1), days: 0));
        Assert.Equal(invalid, await SaveAsync(new(2027, 1, 1), days: 61));
        Assert.Equal(0, _data.Db.Queryable<StoreStockSetting>().Count());

        // 悉尼已经是 1 月 2 号凌晨，UTC 还是 1 号：按分店当地的今天算。
        _data.Clock.Now = new DateTimeOffset(2027, 1, 1, 14, 0, 0, TimeSpan.Zero);
        Assert.Equal((200, null), await SaveAsync(new(2027, 1, 2), days: null));
        var saved = Setting();
        Assert.Equal((true, new DateTime(2027, 1, 2), null, "Boss"), (saved.IsEnabled, saved.EnabledDate, saved.AutoReceiveInvoiceDays, saved.UpdatedByName));
        // 空着 = 等定时任务整店算。
        Assert.Null(saved.StockDate);
    }

    [Fact]
    public async Task 改启用日或新店模式才重算_只改自动入库不动库存()
    {
        _data.Enable();
        var request = new SaveStoreInventorySettingRequest
        {
            IsEnabled = true, EnabledDate = new(2026, 12, 15), AutoReceiveOnSign = false, AutoReceiveInvoiceDays = 14,
        };

        var saved = (await Service.SaveAsync(Manager(), StoreCode, request)).Data!;
        Assert.Equal((false, 14, new DateOnly(2027, 1, 1)), (saved.AutoReceiveOnSign, saved.AutoReceiveInvoiceDays!.Value, saved.StockDate!.Value));

        // 启用日没变就不校验范围：启用半年以后也能改别的设置。
        _data.Clock.Now = _data.Clock.Now.AddDays(300);
        Assert.True((await Service.SaveAsync(Manager(), StoreCode, request)).Success);
        _data.Clock.Now = _data.Clock.Now.AddDays(-300);

        request.IsNewStoreMode = true;
        saved = (await Service.SaveAsync(Manager(), StoreCode, request)).Data!;
        Assert.Equal((true, null), (saved.IsNewStoreMode, saved.StockDate));
    }

    [Fact]
    public async Task 关掉只动开关_重新打开要重算_套装销量也从头补()
    {
        _data.Enable();
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.SetSalesBuiltFrom == new DateTime(2026, 7, 1))
            .Where(row => row.StoreCode == StoreCode)
            .ExecuteCommand();

        var closed = (await Service.SaveAsync(Manager(), StoreCode, new SaveStoreInventorySettingRequest { IsEnabled = false })).Data!;
        Assert.Equal((false, new DateOnly(2026, 12, 15), 7), (closed.IsEnabled, closed.EnabledDate!.Value, closed.AutoReceiveInvoiceDays!.Value));
        Assert.Equal(new DateTime(2026, 7, 1), Setting().SetSalesBuiltFrom);

        await Service.SaveAsync(Manager(), StoreCode, new SaveStoreInventorySettingRequest { IsEnabled = true, EnabledDate = new(2026, 12, 15) });
        Assert.Equal((true, null, null), (Setting().IsEnabled, Setting().StockDate, Setting().SetSalesBuiltFrom));
    }

    [Fact]
    public async Task 没有管理权限不能改_从没启用过的店点关闭不留记录()
    {
        var request = new SaveStoreInventorySettingRequest { IsEnabled = true, EnabledDate = new(2027, 1, 1) };
        Assert.Equal(403, (await Service.SaveAsync(Manager(canManage: false), StoreCode, request)).StatusCode);
        Assert.Equal(404, (await Service.SaveAsync(Manager(), "9999", request)).StatusCode);

        var result = await Service.SaveAsync(Manager(), StoreCode, new SaveStoreInventorySettingRequest { IsEnabled = false });
        Assert.False(result.Data!.IsEnabled);
        Assert.Equal(0, _data.Db.Queryable<StoreStockSetting>().Count());
    }

    private StoreStockSetting Setting() => _data.Db.Queryable<StoreStockSetting>().First(row => row.StoreCode == StoreCode);
}
