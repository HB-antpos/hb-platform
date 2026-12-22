using BlazorApp.Api.Services.Attendance;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>打卡位置异常的纯规则：距离计算、200 米边界、定位误差标记。</summary>
public sealed class AttendancePunchLocationEvaluatorTests
{
    [Fact]
    public void DistanceMeters_与已知距离一致()
    {
        // 悉尼市政厅 → 悉尼歌剧院，约 1.9 公里。
        var distance = AttendancePunchLocationEvaluator.DistanceMeters(-33.8732, 151.2061, -33.8568, 151.2153);
        Assert.InRange(distance, 1980, 2030);
        Assert.Equal(0, AttendancePunchLocationEvaluator.DistanceMeters(-27.47, 153.02, -27.47, 153.02), 6);
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(199.99, false)]
    [InlineData(200, false)]
    [InlineData(200.01, true)]
    [InlineData(5000, true)]
    public void IsAnomaly_正好200米不算_超过才算(double distance, bool expected) =>
        Assert.Equal(expected, AttendancePunchLocationEvaluator.IsAnomaly(distance));

    [Theory]
    // 没超过门槛的本来就不是异常，误差再大也不标。
    [InlineData(150, 500.0, false)]
    // 260 米、误差 60 米：真实距离可能刚好 200 米，标记。
    [InlineData(260, 60.0, true)]
    [InlineData(261, 60.0, false)]
    // 没上报误差、误差为 0 或负数：没有依据说它不准。
    [InlineData(260, null, false)]
    [InlineData(260, 0.0, false)]
    [InlineData(260, -1.0, false)]
    public void IsUncertain_超出的部分能用定位误差解释才标记(double distance, double? accuracy, bool expected) =>
        Assert.Equal(expected, AttendancePunchLocationEvaluator.IsUncertain(distance, accuracy));
}
