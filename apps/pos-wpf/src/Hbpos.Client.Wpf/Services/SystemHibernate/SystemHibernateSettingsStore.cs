using System.Globalization;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 「凌晨自动休眠」的设备级本地状态：开关（默认关，由总部下发写穿到这里），
/// 以及「哪一晚的休眠已经处理过」（倒计时被取消 / 已休眠 / 本机不支持唤醒），同一晚不再重复尝试。
/// 存在本机 SQLite 的 AppSettings 键值表，不涉及表结构变更。
/// </summary>
public interface ISystemHibernateSettingsStore
{
    Task<bool> IsEnabledAsync(CancellationToken cancellationToken = default);

    Task SetEnabledAsync(bool enabled, CancellationToken cancellationToken = default);

    /// <summary>最近一次已处理的休眠窗口所在的本地日期；从未处理或值无法解析时返回 null。</summary>
    Task<DateOnly?> GetLastHandledNightAsync(CancellationToken cancellationToken = default);

    Task MarkNightHandledAsync(DateOnly windowDate, CancellationToken cancellationToken = default);
}

public sealed class SystemHibernateSettingsStore(ILocalAppSettingsRepository settings) : ISystemHibernateSettingsStore
{
    internal const string EnabledKey = "Maintenance:AutoHibernate";
    internal const string LastHandledNightKey = "Maintenance:Hibernate:LastHandledNight";

    public async Task<bool> IsEnabledAsync(CancellationToken cancellationToken = default)
    {
        var raw = await settings.GetValueAsync(EnabledKey, cancellationToken);
        // 默认关闭：只有明确存成 true 才算开，升级后不会有收银机凭空开始休眠。
        return bool.TryParse(raw?.Trim(), out var enabled) && enabled;
    }

    public Task SetEnabledAsync(bool enabled, CancellationToken cancellationToken = default)
    {
        return settings.SetValueAsync(EnabledKey, enabled ? bool.TrueString : bool.FalseString, cancellationToken);
    }

    public async Task<DateOnly?> GetLastHandledNightAsync(CancellationToken cancellationToken = default)
    {
        var raw = await settings.GetValueAsync(LastHandledNightKey, cancellationToken);
        return DateOnly.TryParseExact(raw, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            ? date
            : null;
    }

    public Task MarkNightHandledAsync(DateOnly windowDate, CancellationToken cancellationToken = default)
    {
        return settings.SetValueAsync(
            LastHandledNightKey,
            windowDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            cancellationToken);
    }
}
