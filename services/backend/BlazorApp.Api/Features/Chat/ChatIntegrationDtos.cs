namespace BlazorApp.Api.Features.Chat;

// 主后台与独立群聊服务之间的内部接口契约。群聊服务不引用主后台代码，字段改名或删除都要两边一起改。

public sealed record ChatTokenVerifyRequest(string? AccessToken);

/// <summary>一个登录令牌此刻的结论。无效时只给原因代码，不带账号信息。</summary>
public sealed record ChatTokenVerifyResult(
    bool IsValid,
    string? UserGuid,
    DateTime? ExpiresAtUtc,
    string? TokenKind,
    string? Reason
);

public static class ChatTokenKinds
{
    /// <summary>员工本人账号登录得到的令牌，目前只有这一种能用群聊。</summary>
    public const string PersonalAccount = "personal-account";
}

public static class ChatTokenRejectReasons
{
    /// <summary>格式不对、验签不过或已经到期。</summary>
    public const string InvalidToken = "invalid-token";

    /// <summary>设备账号、浏览器扩展等令牌，不代表员工本人。</summary>
    public const string NotPersonalAccount = "not-personal-account";

    /// <summary>账号停用、被限制登录，或登录会话已吊销、已过期。</summary>
    public const string SessionInactive = "session-inactive";
}

public sealed record ChatDirectoryStoreDto(string StoreCode, string StoreName);

/// <param name="IsPrimary">由他管理（后台界面上的「可管理」），一个人可以有好几家。店长的范围只认它，与主后台店员管理同一口径。</param>
public sealed record ChatDirectoryUserStoreDto(string StoreCode, bool IsPrimary);

/// <param name="Level">
/// 角色等级，与主后台「不能修改等级不低于自己的账号」用的是同一个数（多个角色取最高，没有有效角色是 0）。
/// 群聊里按人禁言只能禁等级比自己低的人。
/// </param>
public sealed record ChatDirectoryUserDto(
    string UserGuid,
    string DisplayName,
    IReadOnlyList<ChatDirectoryUserStoreDto> Stores,
    IReadOnlyList<string> Permissions,
    int Level
);

public sealed record ChatDirectoryDto(
    DateTime GeneratedAtUtc,
    IReadOnlyList<ChatDirectoryStoreDto> Stores,
    IReadOnlyList<ChatDirectoryUserDto> Users
);

/// <summary>单人刷新：账号停用、删除、被限制登录或不存在时 <paramref name="IsEnabled"/> 为 false、<paramref name="User"/> 为空。</summary>
public sealed record ChatDirectoryUserLookupDto(string UserGuid, bool IsEnabled, ChatDirectoryUserDto? User);

public sealed record ChatOnShiftQueryRequest(IReadOnlyList<string>? UserGuids);

/// <summary>
/// 一个账号此刻的在班情况。<paramref name="OnShift"/> 为 false 时，分店和上班卡各字段为空，原因见 <see cref="ChatOffShiftReasons"/>。
/// </summary>
/// <param name="ClockInPunchGuid">当前这段上班的上班卡编号；「一张上班卡只提示一次」靠它。</param>
public sealed record ChatOnShiftDto(
    string UserGuid,
    bool AccountEnabled,
    bool HasIntercomPermission,
    bool OnShift,
    string? StoreCode,
    string? ClockInPunchGuid,
    DateTime? ClockedInAtUtc,
    string? Reason
);

public static class ChatOffShiftReasons
{
    public const string AccountDisabled = "accountDisabled";

    /// <summary>今天还没打过卡。</summary>
    public const string WaitingClockIn = BlazorApp.Shared.DTOs.TemporaryAccessStatuses.WaitingClockIn;

    /// <summary>最后一张有效卡是下班卡（含午休离店）。</summary>
    public const string ClockedOut = BlazorApp.Shared.DTOs.TemporaryAccessStatuses.ClockedOut;

    /// <summary>还没打下班卡，但这家店今天已经日结。</summary>
    public const string StoreClosed = BlazorApp.Shared.DTOs.TemporaryAccessStatuses.StoreClosed;
}

public sealed record ChatPushRequest(
    IReadOnlyList<string>? UserGuids,
    string? Title,
    string? Body,
    IReadOnlyDictionary<string, string>? Data,
    string? DedupeKey,
    DateTime? ExpiresAtUtc,
    bool HighPriority = false
);

/// <param name="DeviceCount">这次排进发送队列的手机数；推送总开关没开，或这些人都没有可推送的手机时为 0。</param>
public sealed record ChatPushResult(int DeviceCount, bool Deduplicated);
