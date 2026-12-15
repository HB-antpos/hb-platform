using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Intercom;

/// <summary>对讲为什么用不了、为什么被关。App 按代码显示文案，不要显示代码本身。</summary>
public static class IntercomEndReasons
{
    // ---- 用不了（主后台给的在班原因原样透传：waitingClockIn、clockedOut、storeClosed、accountDisabled）

    /// <summary>没有「使用对讲」权限。</summary>
    public const string NoPermission = "noPermission";

    /// <summary>这家店还没建门店群。</summary>
    public const string NoStoreGroup = "noStoreGroup";

    // ---- 被关

    /// <summary>员工自己关的：App 里的开关、「这次不开」、苹果锁屏上的「离开」、安卓通知上的「关闭对讲」。</summary>
    public const string ByUser = "user";

    /// <summary>同一个账号在另一台手机上开了。</summary>
    public const string Replaced = "replaced";

    /// <summary>换了一张上班卡或换了店：旧的这次结束，新的要重新开。</summary>
    public const string ShiftChanged = "shiftChanged";

    /// <summary>门店群解散了，或者被移出了群。</summary>
    public const string GroupUnavailable = "groupUnavailable";

    /// <summary>主后台连续 10 分钟连不上，没法确认还在不在班。</summary>
    public const string Unverified = "unverified";

    /// <summary>没打卡手动开的，开满 12 小时自动关。还要用就再开一次。</summary>
    public const string ManualExpired = "manualExpired";

    // ---- 一次说话怎么结束的

    public const string TalkReleased = "released";

    /// <summary>说满 30 秒，服务端收回。</summary>
    public const string TalkTimeLimit = "timeLimit";

    /// <summary>说话的人 3 秒没传来声音，当作断线。</summary>
    public const string TalkSpeakerLost = "speakerLost";

    /// <summary>说话的人的对讲被关了。</summary>
    public const string TalkSessionClosed = "sessionClosed";
}

/// <param name="Available">
/// 有一家店的对讲现在归我用：在班的那家（有权限、有门店群），或者管理员 / 店长没打卡手动开着的那家。
/// 为 false 时看 <paramref name="Reason"/>，除 <paramref name="OtherGroups"/> 外各项为空。
/// </param>
/// <param name="IsOpen">这个账号现在开着对讲（可能在另一台手机上，看 <paramref name="DeviceId"/>）。</param>
/// <param name="ShouldPrompt">这张上班卡还没问过，App 弹一次「开启对讲」。</param>
/// <param name="OnlineCount">这家店现在开着对讲的人数。</param>
/// <param name="Manual">这一家是没打卡手动开着的：不会因为下班关，开满 12 小时自动关。</param>
/// <param name="OtherGroups">
/// 除了上面这一家，我在的其它门店群：谁都能看里面有几个人开着对讲、是谁（没有对讲权限的人是空的）。
/// 能不能在里面开看 <see cref="IntercomGroup.CanOpen"/>。
/// </param>
public sealed record IntercomState(
    bool Available,
    string? Reason,
    string? StoreCode,
    string? StoreName,
    Guid? ConversationId,
    bool IsOpen,
    Guid? SessionId,
    string? DeviceId,
    bool ShouldPrompt,
    int OnlineCount,
    IntercomTalkDto? Talk,
    bool Manual,
    IReadOnlyList<IntercomGroup> OtherGroups);

/// <param name="OnlineCount">这家店现在开着对讲的人数。</param>
/// <param name="CanOpen">
/// 我能在这个群里开对讲：管理员（自己在的所有门店群）和店长（主分店的门店群）不用打卡就能开；
/// 另外，手动开着别的店时，在班的那家店也算。开启时把群编号带上。
/// </param>
public sealed record IntercomGroup(Guid ConversationId, string StoreName, int OnlineCount, bool CanOpen);

/// <param name="Recipient">点名只对谁说；对全店说时为空。</param>
/// <param name="MaxChunkBytes">说话时每一小段声音的上限。</param>
public sealed record IntercomTalkDto(
    Guid TalkId, Guid ConversationId, PersonDto Speaker, PersonDto? Recipient, DateTimeOffset StartedAt, DateTimeOffset EndsAt,
    int MaxChunkBytes);

/// <summary>
/// 按住说话时说给谁听。两项都没给（苹果锁屏上的「对话」、安卓通知上的「说话」，那里选不了人）时由服务端定：
/// 刚有人点名对我说过，就只回给他，否则对全店说。
/// </summary>
/// <param name="ToUserGuid">只对这个人说。</param>
/// <param name="ToEveryone">明确对全店说，不按「刚点名过我的人」回。</param>
public sealed record StartTalkRequest(string? ToUserGuid, bool? ToEveryone);

/// <param name="DeviceId">App 给这台手机生成的固定编号，用来认出「在另一台手机上开着」。</param>
/// <param name="Platform">ios 或 android。</param>
/// <param name="ConversationId">
/// 在哪个门店群里点的开启。不带就是开在班的那家店。管理员和店长带上自己管的门店群，没打卡也能开。
/// </param>
public sealed record OpenIntercomRequest(string? DeviceId, string? Platform, Guid? ConversationId = null);

/// <param name="SessionToken">对讲令牌，只返回这一次。手机原生层用它收听和说话，登录令牌过期了也能用；对讲一关就作废。</param>
public sealed record IntercomOpened(IntercomState State, string SessionToken);

/// <param name="IntercomOn">开着对讲。false 表示在班但没开。</param>
public sealed record IntercomMember(string UserGuid, string DisplayName, bool IntercomOn, bool IsSpeaking);

/// <param name="Kind">apns-ptt（苹果加入频道后拿到的临时对讲令牌）或 fcm。</param>
/// <param name="Sandbox">苹果开发包为 true。</param>
public sealed record IntercomPushTokenRequest(string? Kind, string? Token, bool? Sandbox);

/// <summary>原生层问「现在有没有人在说」。会话已经结束时接口直接回 401。</summary>
public sealed record IntercomCurrent(IntercomTalkDto? Talk);

/// <param name="NextSeq">服务端等着收的下一段序号。</param>
public sealed record IntercomAudioAccepted(int NextSeq);

// ---- 实时事件

/// <summary>我的对讲状态变了（被关、打卡变化、换了手机），App 重新取状态。</summary>
/// <param name="SessionId">被关掉的那一次；App 只在它是本机那一次时提示原因。</param>
public sealed record IntercomChangedEvent(Guid? SessionId, string? Reason);

public sealed record IntercomPresenceEvent(Guid ConversationId, int OnlineCount);

public sealed record IntercomTalkEndedEvent(Guid ConversationId, Guid TalkId, string Reason, int DurationMs);
