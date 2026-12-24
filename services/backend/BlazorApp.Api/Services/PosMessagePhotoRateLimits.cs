using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;

namespace BlazorApp.Api.Services;

/// <summary>
/// 收银端照片匿名接口按可信 IP 限流。一家店的收银设备共用一个出口 IP，一条提醒每台读两张，
/// 所以上限要够十几台同时弹出再加重试；令牌有 256 位，枚举本来就不可行，这里只挡异常流量。
/// </summary>
public static class PosMessagePhotoRateLimits
{
    public const string PolicyName = "PosMessagePhotoPublic";

    public static void Configure(RateLimiterOptions options) =>
        options.AddPolicy(PolicyName, context => RateLimitPartition.GetFixedWindowLimiter(
            context.RequestServices.GetService<IClientIpResolver>()?.Resolve(context)
                ?? context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
            _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 120, Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0, AutoReplenishment = true,
            }));
}
