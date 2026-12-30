using System.Globalization;
using Microsoft.Extensions.Configuration;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 「凌晨自动休眠、早上自动唤醒」的数值参数，全部来自 appsettings 的 <c>Maintenance:Hibernate:*</c>，不做界面输入。
/// 开关本身是总部下发的业务开关（<c>maintenance.autoHibernate</c>），这里只管时间与等待参数。
/// 非法或越界的值整体回落到默认值：时间参数互相有约束（唤醒必须晚于休眠窗口结束），单项回落可能拼出「睡一整天」的组合。
/// </summary>
public sealed record NightlyHibernateOptions(
    int WindowStartHour,
    int WindowMinutes,
    TimeOnly WakeTime,
    int IdleMinutes,
    int CountdownSeconds,
    int UpdateRetryMinutes,
    int OfflineGraceMinutes,
    int UploadWaitSeconds,
    int KeepAwakeMaxMinutes)
{
    // 中文注释：默认凌晨 02:00 起、持续 3 小时（到 05:00）可以休眠；早上 07:30 唤醒。
    public const int DefaultWindowStartHour = 2;
    public const int DefaultWindowMinutes = 180;
    public static readonly TimeOnly DefaultWakeTime = new(7, 30);

    // 中文注释：收银员登出后至少连续空闲这么久才休眠，给关店收尾留出时间。
    public const int DefaultIdleMinutes = 5;
    public const int DefaultCountdownSeconds = 60;

    // 中文注释：检查到有新版本、或检查失败后，隔多久再查一次（夜间安装调度器同样是 30 分钟一轮）。
    public const int DefaultUpdateRetryMinutes = 30;

    // 中文注释：窗口最后这么多分钟里，如果一直连不上更新中心（例如断网），照样休眠——没联网本来也装不了更新。
    public const int DefaultOfflineGraceMinutes = 30;
    public const int DefaultUploadWaitSeconds = 30;

    // 中文注释：定时唤醒后最多保持屏幕与系统常亮这么久；有收银员登录就提前结束，交还给电源计划。
    public const int DefaultKeepAwakeMaxMinutes = 180;

    /// <summary>设置页「休眠测试」在多少秒后自动唤醒。</summary>
    public const int TestWakeAfterSeconds = 120;

    public const string SectionName = "Maintenance:Hibernate";

    public static NightlyHibernateOptions Default { get; } = new(
        DefaultWindowStartHour,
        DefaultWindowMinutes,
        DefaultWakeTime,
        DefaultIdleMinutes,
        DefaultCountdownSeconds,
        DefaultUpdateRetryMinutes,
        DefaultOfflineGraceMinutes,
        DefaultUploadWaitSeconds,
        DefaultKeepAwakeMaxMinutes);

    public TimeSpan Window => TimeSpan.FromMinutes(WindowMinutes);

    public TimeSpan IdleThreshold => TimeSpan.FromMinutes(IdleMinutes);

    public TimeSpan UpdateRetryInterval => TimeSpan.FromMinutes(UpdateRetryMinutes);

    public TimeSpan OfflineGrace => TimeSpan.FromMinutes(OfflineGraceMinutes);

    public TimeSpan KeepAwakeMax => TimeSpan.FromMinutes(KeepAwakeMaxMinutes);

    public static NightlyHibernateOptions FromConfiguration(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        var startHour = ReadInt(configuration, "WindowStartHour", DefaultWindowStartHour, min: 0, max: 6);
        var windowMinutes = ReadInt(configuration, "WindowMinutes", DefaultWindowMinutes, min: 30, max: 360);
        var wakeTime = ReadTime(configuration, "WakeTime", DefaultWakeTime);
        var options = new NightlyHibernateOptions(
            startHour,
            windowMinutes,
            wakeTime,
            ReadInt(configuration, "IdleMinutes", DefaultIdleMinutes, min: 1, max: 60),
            ReadInt(configuration, "CountdownSeconds", DefaultCountdownSeconds, min: 10, max: 300),
            ReadInt(configuration, "UpdateRetryMinutes", DefaultUpdateRetryMinutes, min: 5, max: 120),
            ReadInt(configuration, "OfflineGraceMinutes", DefaultOfflineGraceMinutes, min: 0, max: 120),
            ReadInt(configuration, "UploadWaitSeconds", DefaultUploadWaitSeconds, min: 0, max: 300),
            ReadInt(configuration, "KeepAwakeMaxMinutes", DefaultKeepAwakeMaxMinutes, min: 10, max: 600));

        // 关键约束：唤醒时间必须晚于休眠窗口结束、且不晚于中午，窗口也不能跨过午夜。
        // 否则可能「刚休眠就醒」或「一觉睡到第二天」，这种配置整体作废、回到默认值。
        var windowEndMinutes = startHour * 60 + windowMinutes;
        var wakeMinutes = wakeTime.Hour * 60 + wakeTime.Minute;
        return windowEndMinutes <= 24 * 60 && wakeMinutes > windowEndMinutes && wakeTime <= new TimeOnly(12, 0)
            ? options
            : Default with
            {
                IdleMinutes = options.IdleMinutes,
                CountdownSeconds = options.CountdownSeconds,
                UpdateRetryMinutes = options.UpdateRetryMinutes,
                OfflineGraceMinutes = options.OfflineGraceMinutes,
                UploadWaitSeconds = options.UploadWaitSeconds,
                KeepAwakeMaxMinutes = options.KeepAwakeMaxMinutes
            };
    }

    private static int ReadInt(IConfiguration configuration, string name, int fallback, int min, int max)
    {
        var raw = configuration[$"{SectionName}:{name}"]?.Trim();
        return int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value)
            && value >= min
            && value <= max
            ? value
            : fallback;
    }

    private static TimeOnly ReadTime(IConfiguration configuration, string name, TimeOnly fallback)
    {
        var raw = configuration[$"{SectionName}:{name}"]?.Trim();
        return TimeOnly.TryParseExact(raw, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var value)
            ? value
            : fallback;
    }
}
