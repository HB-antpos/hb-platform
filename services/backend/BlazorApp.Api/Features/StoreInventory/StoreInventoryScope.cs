using BlazorApp.Api.Services.StoreCash;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 分店当地时间。库里的时刻存 UTC，接口一律返回分店当地时间：页面写「今天 09:52」指的是店里的钟，不能跟着看的人的手机时区变。
/// </summary>
internal static class StoreInventoryTime
{
    public static TimeZoneInfo ZoneOf(Store? store) => StoreCashClock.FindTimeZone(StoreCashClock.ResolveTimeZoneId(store));

    public static async Task<TimeZoneInfo> GetZoneAsync(ISqlSugarClient db, string storeCode) =>
        ZoneOf(await db.Queryable<Store>().FirstAsync(store => store.StoreCode == storeCode && !store.IsDeleted));

    public static DateTime ToLocal(DateTime utc, TimeZoneInfo zone) =>
        // 换算到本机时区时 Kind 会变成 Local，序列化出来就带了时差；统一成不带时区的。
        DateTime.SpecifyKind(TimeZoneInfo.ConvertTimeFromUtc(StoreCashClock.AsUtc(utc), zone), DateTimeKind.Unspecified);

    public static DateTime? ToLocal(DateTime? utc, TimeZoneInfo zone) => utc.HasValue ? ToLocal(utc.Value, zone) : null;

    /// <summary>分店当地某天零点是 UTC 的哪一刻。</summary>
    public static DateTime StartOfDayUtc(DateTime localDate, TimeZoneInfo zone) =>
        TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(localDate.Date, DateTimeKind.Unspecified), zone);
}

/// <summary>看一家店的库存要先过两关：账号能看这家店，这家店启用了库存。库存和入库单据的读接口都从这里进。</summary>
internal sealed record StoreInventoryScope(StoreInventoryStore Store, StoreStockSetting Setting, TimeZoneInfo Zone, DateTime LocalNow)
{
    /// <summary>用库里存的编码：请求里传来的大小写可能不一样。</summary>
    public string StoreCode => Setting.StoreCode;

    public DateTime EnabledDate => Setting.EnabledDate.Date;

    /// <summary>库存算到哪一天；空 = 刚启用，整店还没算完，这时一律当没有数，不拿旧数出来。</summary>
    public DateTime? StockDate => Setting.StockDate?.Date;

    public DateTime? SalesSyncedAt => StoreInventoryTime.ToLocal(Setting.SalesSyncedAtUtc, Zone);

    public StockContext StockContext => new(StockDate ?? LocalNow.Date, EnabledDate, Setting.IsNewStoreMode);

    public DateTime ToLocal(DateTime utc) => StoreInventoryTime.ToLocal(utc, Zone);

    public static async Task<(StoreInventoryScope? Scope, StoreInventoryError? Error)> ResolveAsync(
        ISqlSugarClient db, StoreInventoryOperator op, string? storeCode, DateTimeOffset utcNow)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return (null, new StoreInventoryError(400, StoreInventoryErrorCodes.InvalidRequest, "请选择分店"));
        }
        if (op.Find(storeCode) is not { } store)
        {
            return (null, new StoreInventoryError(403, StoreInventoryErrorCodes.StoreNotAllowed, "当前账号不能查看这家店的库存"));
        }
        var code = store.StoreCode;
        if (await db.Queryable<StoreStockSetting>().FirstAsync(setting => setting.StoreCode == code) is not { IsEnabled: true } setting)
        {
            return (null, new StoreInventoryError(409, StoreInventoryErrorCodes.NotEnabled, "这家店还没有启用库存"));
        }
        var zone = await StoreInventoryTime.GetZoneAsync(db, code);
        return (new StoreInventoryScope(store, setting, zone, TimeZoneInfo.ConvertTime(utcNow, zone).DateTime), null);
    }
}

/// <summary>列表接口的页码，越界的收回到合理范围。</summary>
internal static class StoreInventoryPaging
{
    private const int DefaultPageSize = 20;

    public static (int Page, int PageSize) Normalize(int page, int pageSize, int maxPageSize) =>
        (Math.Max(1, page), pageSize <= 0 ? DefaultPageSize : Math.Min(pageSize, maxPageSize));
}
