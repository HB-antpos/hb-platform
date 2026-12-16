using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Calls;

public static class CallKinds
{
    public const string Video = "video";

    /// <summary>就是不开摄像头的视频通话，打到一半可以打开。</summary>
    public const string Voice = "voice";
}

/// <summary>一个人在一通电话里的状态。</summary>
public static class CallStates
{
    public const string Ringing = "ringing";
    public const string Joined = "joined";
    public const string Left = "left";
    public const string Declined = "declined";
    public const string Missed = "missed";

    /// <summary>打来时他正在别的通话里，没有响。</summary>
    public const string Busy = "busy";
}

/// <summary>整通电话怎么结束的。App 按代码显示文案，不要显示代码本身。</summary>
public static class CallEndReasons
{
    /// <summary>接通过，最后只剩一个人或没人了。</summary>
    public const string Completed = "completed";

    public const string NoAnswer = "noAnswer";
    public const string Declined = "declined";
    public const string Busy = "busy";

    /// <summary>还没人接，打的人自己先挂了。</summary>
    public const string Cancelled = "cancelled";

    /// <summary>打满了最长时间。</summary>
    public const string TimeLimit = "timeLimit";
}

/// <summary>选人时每个人右边显示什么。</summary>
public static class CallPersonStates
{
    public const string Available = "available";

    /// <summary>正在通话。照样能选，他会收到一条未接。</summary>
    public const string InCall = "inCall";

    public const string NoPermission = "noPermission";

    /// <summary>App 太旧，或者从没登录过新版 App。</summary>
    public const string Outdated = "outdated";
}

public sealed record CallPerson(string UserGuid, string DisplayName, string State);

/// <param name="InvitedBy">谁叫他进来的；发起的人自己是空。</param>
public sealed record CallParticipant(string UserGuid, string DisplayName, string State, PersonDto? InvitedBy);

/// <param name="ConversationName">从哪个群打的；私聊是空字符串。</param>
/// <param name="MaxParticipants">最多几个人；私聊是 2。</param>
/// <param name="Participants">按进来的先后排，发起的人在最前。</param>
/// <param name="EndsAt">到这个时间服务端会结束它。App 提前一分钟提醒。</param>
/// <param name="RingUntil">最晚的那个人响到什么时候；没人在响时为空。</param>
/// <param name="ServerTime">服务端现在的时间。手机的钟可能不准，倒计时和「已经打了多久」按它算。</param>
public sealed record CallDto(
    Guid Id,
    Guid ConversationId,
    string ConversationName,
    string Kind,
    PersonDto StartedBy,
    DateTimeOffset StartedAt,
    DateTimeOffset? AnsweredAt,
    DateTimeOffset EndsAt,
    DateTimeOffset? RingUntil,
    DateTimeOffset? EndedAt,
    string? EndReason,
    int MaxParticipants,
    IReadOnlyList<CallParticipant> Participants,
    DateTimeOffset ServerTime);

/// <summary>有人打来。推送、等来电的连接和实时事件带的都是这些。</summary>
/// <param name="Ticket">只管这一通的令牌：接、拒、挂、加人。锁屏时登录令牌早已过期，靠它。</param>
public sealed record CallInvite(CallDto Call, string Ticket);

/// <summary>已经在通话里。App 拿 <paramref name="MediaUrl"/> 和 <paramref name="MediaToken"/> 连 LiveKit。</summary>
public sealed record CallJoined(CallDto Call, string Ticket, string MediaUrl, string MediaToken);

/// <param name="DeviceId">App 给这台手机生成的固定编号。</param>
/// <param name="Platform">ios 或 android。</param>
/// <param name="PushKind">apns-voip 或 fcm；没有谷歌服务的 PDA 不填。</param>
/// <param name="Sandbox">苹果开发包为 true。</param>
/// <param name="WaitToken">没有谷歌服务的 PDA 自己生成的随机令牌（至少 43 个字符），以后带着它挂连接等来电。</param>
public sealed record RegisterCallDeviceRequest(
    string? DeviceId, string? Platform, string? PushKind, string? PushToken, bool? Sandbox, string? WaitToken);

/// <param name="DeviceId">在哪台手机上打的。</param>
public sealed record StartCallRequest(Guid ConversationId, string? Kind, IReadOnlyList<string>? UserGuids, string? DeviceId);

public sealed record AnswerCallRequest(string? DeviceId);

public sealed record InviteToCallRequest(IReadOnlyList<string>? UserGuids);

public sealed record TestRingRequest(string? DeviceId);

/// <summary>等来电的结果。两项都空 = 这段时间没有来电，接着等。</summary>
/// <param name="Test">「试响一次」，不是真的来电。</param>
public sealed record CallWaitResult(CallInvite? Invite, bool Test);

/// <summary>我的一条通话记录。</summary>
/// <param name="Outgoing">我打的。</param>
/// <param name="MyState">我在里面的状态；missed 和 busy 都算未接。</param>
/// <param name="Others">除我以外的人，按进来的先后。</param>
/// <param name="TalkSeconds">我在里面待了多久；没接通是 0。</param>
/// <param name="CanJoin">还没结束，现在还能进去。</param>
public sealed record CallRecord(
    Guid Id,
    Guid ConversationId,
    string ConversationName,
    string Kind,
    bool Outgoing,
    string MyState,
    string? EndReason,
    DateTimeOffset StartedAt,
    DateTimeOffset? EndedAt,
    int TalkSeconds,
    IReadOnlyList<PersonDto> Others,
    bool CanJoin);

/// <summary>从新到旧。还没结束的排在最前，只在第一页。</summary>
public sealed record CallRecordPage(IReadOnlyList<CallRecord> Items, bool HasMore);
