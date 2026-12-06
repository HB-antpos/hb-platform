using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.RegularExpressions;
using BlazorApp.Api.Models;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 进程内的「这台平板有新指令了」信号。下指令时按设备触发，唤醒通道（长轮询）在这里等。
/// 主后台只有一个实例；就算信号没送到（例如以后多实例），等待到点时还会再查一次库，最坏退化成一轮 25 秒。
/// 单例；每台平板最多挂一个 TaskCompletionSource，数量以受管平板数为上限。
/// </summary>
public sealed class DeviceAgentCommandSignal
{
    private readonly ConcurrentDictionary<Guid, TaskCompletionSource> _waiters = new();

    /// <summary>
    /// 先登记再查库：登记之后才下的指令一定能把这次等待叫醒；
    /// 登记之前就下了的指令，调用方紧接着查库能看到。两步顺序反过来会漏掉中间那一下。
    /// </summary>
    public Task Register(Guid deviceRowId) =>
        _waiters.GetOrAdd(deviceRowId, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously)).Task;

    public void Notify(Guid deviceRowId)
    {
        if (_waiters.TryRemove(deviceRowId, out var waiter))
        {
            waiter.TrySetResult();
        }
    }
}

/// <summary>心跳里 location 一节解析后的结果。平板报上来的东西一律当不可信输入，取不到或不合法的字段为 null。</summary>
internal sealed record DeviceAgentReportedLocation(
    string Reason,
    DateTime? CapturedAtUtc,
    double? Latitude,
    double? Longitude,
    double? AccuracyMeters,
    string? Provider,
    bool IsStale,
    string? ErrorCode,
    string? WifiSsid,
    string? WifiBssid,
    int? BatteryPercent,
    bool? Charging)
{
    public bool HasCoordinates => Latitude is not null && Longitude is not null;
}

/// <summary>位置一节的解析与「要不要写一行」的规则（方案「上报与存储」）。纯函数，便于单测。</summary>
internal static partial class DeviceAgentLocationRules
{
    public const string ReasonPeriodic = "periodic";
    public const string ReasonLocate = "locate";

    /// <summary>离上一条超过这个距离（米）才算「位置变了」。室内网络定位本身就有几十米的漂移。</summary>
    public const double MovedThresholdMeters = 100;

    /// <summary>位置什么都没变时，也至少每隔这么久写一行，作为「这段时间一直在这里」的证据。</summary>
    public static readonly TimeSpan HeartbeatRecordInterval = TimeSpan.FromMinutes(60);

    /// <summary>位置记录保留天数（按主后台收到的时间）。</summary>
    public const int RetentionDays = 90;

    public const int MaxHistoryDays = 90;
    public const int DefaultHistoryDays = 7;
    public const int MaxHistoryItems = 2000;

    [GeneratedRegex("^[0-9a-f]{2}(:[0-9a-f]{2}){5}$")]
    private static partial Regex BssidPattern();

    [GeneratedRegex("^[A-Z][A-Z_]{0,39}$")]
    private static partial Regex ErrorCodePattern();

    /// <summary>心跳里没有 location 对象（旧版管家，或查找设备在平板上没开）时返回 null。</summary>
    public static DeviceAgentReportedLocation? Parse(JsonElement heartbeat)
    {
        if (heartbeat.ValueKind != JsonValueKind.Object
            || !heartbeat.TryGetProperty("location", out var location)
            || location.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var latitude = ReadDouble(location, "latitude");
        var longitude = ReadDouble(location, "longitude");
        // 经纬度必须成对且在合法范围内，否则两项都不要：半个坐标画不到地图上，也不能拿来算距离。
        if (latitude is not (>= -90 and <= 90) || longitude is not (>= -180 and <= 180))
        {
            latitude = null;
            longitude = null;
        }

        var accuracy = ReadDouble(location, "accuracyMeters");
        if (accuracy is not (>= 0 and < 1_000_000) || latitude is null)
        {
            accuracy = null;
        }

        var wifi = location.TryGetProperty("wifi", out var wifiElement) && wifiElement.ValueKind == JsonValueKind.Object
            ? wifiElement
            : (JsonElement?)null;
        var bssid = wifi is { } w ? ReadString(w, "bssid", 17)?.ToLowerInvariant() : null;
        if (bssid is not null && !BssidPattern().IsMatch(bssid))
        {
            bssid = null;
        }

        var battery = location.TryGetProperty("battery", out var batteryElement) && batteryElement.ValueKind == JsonValueKind.Object
            ? batteryElement
            : (JsonElement?)null;
        int? batteryPercent = battery is { } b && ReadDouble(b, "percent") is double percent and >= 0 and <= 100
            ? (int)Math.Round(percent)
            : null;
        bool? charging = battery is { } c && c.TryGetProperty("charging", out var chargingElement)
            && chargingElement.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? chargingElement.GetBoolean()
            : null;

        var error = ReadString(location, "error", 40);
        if (error is not null && !ErrorCodePattern().IsMatch(error))
        {
            error = "INVALID";
        }

        return new DeviceAgentReportedLocation(
            Reason: ReadString(location, "reason", 20) == ReasonLocate ? ReasonLocate : ReasonPeriodic,
            CapturedAtUtc: latitude is null ? null : ReadEpochMs(location, "capturedAtMs"),
            Latitude: latitude,
            Longitude: longitude,
            AccuracyMeters: accuracy,
            Provider: latitude is null ? null : ReadString(location, "provider", 20),
            IsStale: latitude is not null
                && location.TryGetProperty("stale", out var stale)
                && stale.ValueKind == JsonValueKind.True,
            ErrorCode: error,
            WifiSsid: wifi is { } s ? ReadString(s, "ssid", 64) : null,
            WifiBssid: bssid,
            BatteryPercent: batteryPercent,
            Charging: charging);
    }

    /// <summary>
    /// 这一次要不要写一行。规则（任一成立就写）：还没有记录；总部「立即定位」的结果；与上一条都有坐标且相距 ≥ 100 米；
    /// 坐标有无变了；Wi-Fi（BSSID）变了；公网 IP 变了；错误变了；离上一条已满一小时。
    /// </summary>
    public static bool ShouldRecord(
        DeviceAgentReportedLocation current,
        string? clientIp,
        DeviceAgentLocation? previous,
        DateTime nowUtc)
    {
        if (previous is null || current.Reason == ReasonLocate)
        {
            return true;
        }

        if (current.HasCoordinates != (previous.Latitude is not null && previous.Longitude is not null))
        {
            return true;
        }

        if (current.HasCoordinates
            && DistanceMeters(current.Latitude!.Value, current.Longitude!.Value, previous.Latitude!.Value, previous.Longitude!.Value)
                >= MovedThresholdMeters)
        {
            return true;
        }

        return !string.Equals(current.WifiBssid, previous.WifiBssid, StringComparison.Ordinal)
            || !string.Equals(clientIp, previous.ClientIp, StringComparison.Ordinal)
            || !string.Equals(current.ErrorCode, previous.ErrorCode, StringComparison.Ordinal)
            || nowUtc - previous.ReceivedAtUtc >= HeartbeatRecordInterval;
    }

    /// <summary>两点之间的地面距离（米），半正矢公式；对门店尺度足够准。</summary>
    public static double DistanceMeters(double lat1, double lon1, double lat2, double lon2)
    {
        const double earthRadiusMeters = 6_371_000;
        static double Radians(double degrees) => degrees * Math.PI / 180;
        var dLat = Radians(lat2 - lat1);
        var dLon = Radians(lon2 - lon1);
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
            + Math.Cos(Radians(lat1)) * Math.Cos(Radians(lat2)) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return 2 * earthRadiusMeters * Math.Asin(Math.Min(1, Math.Sqrt(a)));
    }

    public static DeviceAgentLocation ToRow(
        DeviceAgentDevice device,
        DeviceAgentReportedLocation location,
        string? clientIp,
        DateTime nowUtc) => new()
    {
        DeviceRowId = device.Id,
        DeviceId = device.DeviceId,
        StoreCode = device.StoreCode,
        Reason = location.Reason,
        CapturedAtUtc = location.CapturedAtUtc,
        ReceivedAtUtc = nowUtc,
        Latitude = location.Latitude,
        Longitude = location.Longitude,
        AccuracyMeters = location.AccuracyMeters,
        Provider = location.Provider,
        IsStale = location.IsStale,
        WifiSsid = location.WifiSsid,
        WifiBssid = location.WifiBssid,
        ClientIp = string.IsNullOrWhiteSpace(clientIp) ? null : clientIp.Length <= 50 ? clientIp : clientIp[..50],
        BatteryPercent = location.BatteryPercent,
        Charging = location.Charging,
        ErrorCode = location.ErrorCode,
        CreatedAt = nowUtc,
        CreatedBy = "device-agent",
    };

    private static double? ReadDouble(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value)
        && value.ValueKind == JsonValueKind.Number
        && value.TryGetDouble(out var number)
        && double.IsFinite(number)
            ? number
            : null;

    private static string? ReadString(JsonElement source, string name, int maxLength)
    {
        if (!source.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String)
        {
            return null;
        }

        var text = value.GetString()?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            return null;
        }

        return text.Length <= maxLength ? text : text[..maxLength];
    }

    /// <summary>平板时钟可能不准，这里只做粗筛：2020–2100 年之外的值当没有。</summary>
    private static DateTime? ReadEpochMs(JsonElement source, string name)
    {
        if (!source.TryGetProperty(name, out var value)
            || value.ValueKind != JsonValueKind.Number
            || !value.TryGetInt64(out var ms))
        {
            return null;
        }

        var min = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var max = new DateTimeOffset(2100, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        return ms >= min && ms < max ? DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime : null;
    }
}
