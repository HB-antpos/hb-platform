using BlazorApp.Api.Data;
using BlazorApp.Api.Models.DailyClose;
using BlazorApp.Shared.Models.POSM;
using Microsoft.Extensions.Caching.Memory;
using SqlSugar;

namespace BlazorApp.Api.Features.TemporaryAccess;

internal interface IStoreClosingStatusReader
{
    /// <summary>门店今天是否已闭店。</summary>
    Task<bool> IsClosedAsync(string storeCode, DateOnly storeToday, TimeZoneInfo timeZone);
}

/// <summary>
/// 用收银机日结判断闭店：系统里没有分店营业时间，日结是现有数据里最准的信号。
/// 规则：今天开过单的每一台收银机，都在自己最后一单之后保存过日结。
/// 今天一单都没有 = 没闭店（刚开门、或当天没营业），由下班卡和次日零点兜底；日结后又开单 = 重新营业。
/// </summary>
internal sealed class StoreClosingStatusReader(
    POSMSqlSugarContext posmContext,
    IMemoryCache cache,
    ILogger<StoreClosingStatusReader> logger
) : IStoreClosingStatusReader
{
    private static readonly TimeSpan CacheDuration = TimeSpan.FromSeconds(60);

    public async Task<bool> IsClosedAsync(string storeCode, DateOnly storeToday, TimeZoneInfo timeZone)
    {
        var key = $"temporary-access:store-closed:{storeCode.ToUpperInvariant()}:{storeToday:yyyyMMdd}";
        if (cache.TryGetValue(key, out bool cached))
        {
            return cached;
        }

        bool closed;
        try
        {
            closed = await ReadAsync(posmContext.Db, storeCode, storeToday, timeZone);
        }
        catch (Exception ex)
        {
            // 收银库读不到时按「没闭店」处理：店员不会因为收银库抖动被踢出，收回由下班卡和次日零点兜底。
            // 同样缓存一分钟，避免收银库故障期间每个请求都去等一次超时。
            logger.LogWarning(ex, "判断门店是否闭店失败，按没闭店处理: Store={StoreCode}, Date={Date}", storeCode, storeToday);
            closed = false;
        }

        cache.Set(key, closed, CacheDuration);
        return closed;
    }

    internal static async Task<bool> ReadAsync(
        ISqlSugarClient posmDb,
        string storeCode,
        DateOnly storeToday,
        TimeZoneInfo timeZone
    )
    {
        var dayStart = storeToday.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var dayEnd = dayStart.AddDays(1);

        // OrderTime 是门店本地墙钟，直接按本地日期取；只算已支付和已退款的单，与销售统计口径一致。
        var lastOrders = await posmDb.Queryable<SalesOrder>()
            .Where(order =>
                order.BranchCode == storeCode
                && order.OrderTime >= dayStart
                && order.OrderTime < dayEnd
                && (order.Status == 1 || order.Status == 3)
            )
            .GroupBy(order => order.DeviceCode)
            .Select(order => new DeviceTime
            {
                DeviceCode = order.DeviceCode,
                Time = SqlFunc.AggregateMax(order.OrderTime),
            })
            .ToListAsync();
        if (lastOrders.Count == 0)
        {
            return false;
        }

        var lastCloses = await posmDb.Queryable<PosmDailyClose>()
            .Where(close => close.StoreCode == storeCode && close.BusinessDate == dayStart)
            .GroupBy(close => close.DeviceCode)
            .Select(close => new DeviceTime
            {
                DeviceCode = close.DeviceCode,
                Time = SqlFunc.AggregateMax(close.SavedAtUtc),
            })
            .ToListAsync();
        var closedAtUtc = lastCloses
            .Where(close => close.Time.HasValue)
            .GroupBy(close => close.DeviceCode?.Trim() ?? string.Empty, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Max(close => close.Time!.Value), StringComparer.OrdinalIgnoreCase);

        return lastOrders.All(order =>
            order.Time.HasValue
            && closedAtUtc.TryGetValue(order.DeviceCode?.Trim() ?? string.Empty, out var closedAt)
            && closedAt >= ToUtc(order.Time.Value, timeZone));
    }

    /// <summary>订单的门店墙钟换成 UTC 再和日结比较；夏令时开始时不存在的那一小时顺延一小时。</summary>
    private static DateTime ToUtc(DateTime local, TimeZoneInfo timeZone)
    {
        var value = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
        return TimeZoneInfo.ConvertTimeToUtc(timeZone.IsInvalidTime(value) ? value.AddHours(1) : value, timeZone);
    }

    private sealed class DeviceTime
    {
        public string? DeviceCode { get; set; }
        public DateTime? Time { get; set; }
    }
}
