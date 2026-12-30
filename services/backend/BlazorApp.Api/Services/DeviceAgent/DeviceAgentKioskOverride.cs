namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 单台平板的锁机设置。字符串会出现在库里、接口里和前端，改名等于改接口。
/// 只在策略里锁机总开关（kiosk.enabled）打开时起作用：总开关是全局的「一键全解」，任何本机设置都不能越过它。
/// </summary>
public static class DeviceAgentKioskOverrideModes
{
    /// <summary>跟随策略：按策略里的门店范围决定（默认；库里为 null 也按这个算）。</summary>
    public const string Follow = "follow";

    /// <summary>强制锁机：门店不在范围内也锁，锁机内容沿用策略里 kiosk 那一节。</summary>
    public const string Lock = "lock";

    /// <summary>强制不锁：门店在范围内也不锁。</summary>
    public const string Unlock = "unlock";

    public static readonly string[] All = [Follow, Lock, Unlock];

    /// <summary>库里的值规范成三种之一：null、空白、不认识的（手改过的库）都按跟随策略。</summary>
    public static string Normalize(string? value) =>
        value?.Trim().ToLowerInvariant() switch
        {
            Lock => Lock,
            Unlock => Unlock,
            _ => Follow,
        };
}

/// <summary>「总部要求这台平板锁不锁」的来源。</summary>
public static class DeviceAgentKioskEffectiveSources
{
    /// <summary>策略里锁机总开关关着（或还没存过策略）：一律不锁，本机设置不起作用。</summary>
    public const string PolicyOff = "policyOff";

    /// <summary>跟随策略，按门店范围算。</summary>
    public const string Store = "store";

    /// <summary>本机设置了强制锁机 / 强制不锁。</summary>
    public const string Device = "device";
}

/// <summary>总部对一台平板的锁机要求：锁不锁，以及来源。</summary>
public sealed record DeviceAgentKioskDecision(bool Locked, string Source);

/// <summary>PUT devices/{deviceId}/kiosk-override 的请求体。</summary>
public sealed class DeviceAgentSetKioskOverrideRequest
{
    /// <summary>follow / lock / unlock。</summary>
    public string? Mode { get; set; }

    /// <summary>为什么这么设（可空，最多 200 字），例如「测试机」「屏幕坏了待修」。</summary>
    public string? Note { get; set; }
}

/// <summary>一次锁机设置的修改记录。</summary>
public sealed class DeviceAgentKioskOverrideChangeDto
{
    public long Id { get; init; }
    public string StoreCode { get; init; } = string.Empty;
    public string FromMode { get; init; } = DeviceAgentKioskOverrideModes.Follow;
    public string ToMode { get; init; } = DeviceAgentKioskOverrideModes.Follow;
    public string? Note { get; init; }
    public string ChangedBy { get; init; } = string.Empty;
    public DateTime ChangedAtUtc { get; init; }
}
