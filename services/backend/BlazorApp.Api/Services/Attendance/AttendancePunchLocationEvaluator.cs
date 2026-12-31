namespace BlazorApp.Api.Services.Attendance;

/// <summary>
/// 打卡位置异常的判断规则：打卡位置离分店超过 200 米就算异常（用户 2026-12-22 定）。
/// 只用于报告：不拦截打卡，不影响考勤状态、待审和工时。
/// </summary>
public static class AttendancePunchLocationEvaluator
{
    public const int ThresholdMeters = 200;

    private const double EarthRadiusMeters = 6_371_000;

    /// <summary>两点间的球面距离（haversine，米）；几百米的尺度上误差不到 1%。</summary>
    public static double DistanceMeters(double latitude1, double longitude1, double latitude2, double longitude2)
    {
        var deltaLatitude = double.DegreesToRadians(latitude2 - latitude1);
        var deltaLongitude = double.DegreesToRadians(longitude2 - longitude1);
        var a = Math.Pow(Math.Sin(deltaLatitude / 2), 2)
            + Math.Cos(double.DegreesToRadians(latitude1)) * Math.Cos(double.DegreesToRadians(latitude2))
            * Math.Pow(Math.Sin(deltaLongitude / 2), 2);
        return 2 * EarthRadiusMeters * Math.Asin(Math.Min(1, Math.Sqrt(a)));
    }

    /// <summary>正好 200 米不算，超过才算。</summary>
    public static bool IsAnomaly(double distanceMeters) => distanceMeters > ThresholdMeters;

    /// <summary>
    /// 超出的部分能不能用手机自报的定位误差解释。能解释的仍然列进报告、只加标记：
    /// 不列的话，员工关掉手机的「精确位置」就能躲开检查。
    /// </summary>
    public static bool IsUncertain(double distanceMeters, double? accuracyMeters) =>
        IsAnomaly(distanceMeters)
        && accuracyMeters is > 0
        && distanceMeters - accuracyMeters.Value <= ThresholdMeters;
}
