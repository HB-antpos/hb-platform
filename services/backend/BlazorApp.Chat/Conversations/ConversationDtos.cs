using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Conversations;

/// <param name="Kind">store 门店群、group 普通群、announcement 公司公告、direct 私聊。</param>
/// <param name="Name">私聊时是对方的名字，按看的人现取。</param>
/// <param name="IsMember">总部看自己不在的群时为 false。</param>
/// <param name="FirstUnreadMentionSeq">第一条还没读的 @我；没有时为空。</param>
/// <param name="AvatarNames">普通群的前 4 个成员。旧版 App 拼头像用，新版改用群图标。</param>
/// <param name="Peer">只有私聊才有：对方是谁。</param>
/// <param name="Icon">换过的群图标；空 = 默认，由 App 按分店名称或群名的首字画。</param>
public sealed record ConversationSummary(
    Guid Id,
    string Kind,
    string? StoreCode,
    string? StoreName,
    string Name,
    bool MutedAll,
    bool IsMember,
    long LastSeq,
    long LastReadSeq,
    long UnreadCount,
    long? FirstUnreadMentionSeq,
    bool NotifyMuted,
    bool Pinned,
    long MemberCount,
    IReadOnlyList<string> AvatarNames,
    DateTimeOffset LastActivityAt,
    MessageDto? LastMessage,
    DirectPeer? Peer,
    ConversationIcon? Icon);

public sealed record DirectStore(string StoreCode, string StoreName);

/// <param name="IsAdmin">总部。分店可能很多，App 写「总部」不列店名。</param>
/// <param name="IsManager">店长及以上。</param>
/// <param name="Stores">主分店在前。</param>
public sealed record DirectPeer(
    string UserGuid, string DisplayName, bool IsAdmin, bool IsManager, IReadOnlyList<DirectStore> Stores);

/// <summary>私聊选人页上的一个人。前几项同 <see cref="DirectPeer"/>，但店长拿到的分店只有自己管理的那几家。</summary>
/// <param name="CanMessage">false = 没开通群聊，列出来但选不了。</param>
public sealed record DirectPerson(
    string UserGuid, string DisplayName, bool IsAdmin, bool IsManager, IReadOnlyList<DirectStore> Stores, bool CanMessage);

/// <param name="Block">现在为什么不能发，见 <see cref="DirectBlocks"/>；空 = 能发。</param>
/// <param name="Receiving">我接不接收对方的消息。</param>
/// <param name="CanRefuse">能不能关掉接收：对方是店长或总部时不能，App 不显示这个开关。</param>
public sealed record DirectInfo(string? Block, bool Receiving, bool CanRefuse);

/// <param name="Members">公司公告群只给总部看成员，其他人拿到的是空列表。</param>
/// <param name="MyMute">我自己被按人禁言时才有。到点不会另发通知，App 按里面的时间自己到点重取。</param>
/// <param name="Pins">置顶的消息，新置顶的在前。</param>
/// <param name="PinLimit">一个群最多置顶几条。</param>
/// <param name="Direct">只有私聊才有。</param>
public sealed record ConversationDetail(
    ConversationSummary Conversation,
    string? Notice,
    DateTimeOffset? NoticeUpdatedAt,
    IReadOnlyList<ConversationMember> Members,
    ConversationPermissions Permissions,
    MyMute? MyMute,
    IReadOnlyList<PinnedMessage> Pins,
    int PinLimit,
    DirectInfo? Direct);

/// <param name="IsManager">能管这个群的人，显示「店长」标记用。</param>
/// <param name="NotInStore">门店群里已经不属于这家店的人。</param>
/// <param name="CanRemove">我能不能把他移出去。</param>
/// <param name="CanMute">我能不能禁言他。</param>
/// <param name="Mute">他正被禁言。只给能管这个群的人（总部、本店店长），别人拿到的是空：其他成员看不出谁被禁言。</param>
public sealed record ConversationMember(
    string UserGuid, string DisplayName, bool IsManager, bool NotInStore, bool CanRemove, bool CanMute, MemberMute? Mute);

/// <param name="Until">禁到什么时候；空 = 直到有人解除。</param>
/// <param name="Intercom">对讲也不能说。</param>
/// <param name="CanLift">我能不能解除、改时长。总部禁的，店长不能动。</param>
public sealed record MemberMute(DateTimeOffset? Until, bool Intercom, PersonDto By, DateTimeOffset At, bool CanLift);

public sealed record MyMute(DateTimeOffset? Until, bool Intercom);

public sealed record PinnedMessage(MessageDto Message, PersonDto PinnedBy, DateTimeOffset PinnedAt);

/// <param name="CanPin">能不能置顶、取消置顶。</param>
/// <param name="CanSetIcon">能不能换群图标。</param>
public sealed record ConversationPermissions(
    bool CanSend, bool CanManage, bool CanAddMembers, bool CanLeave, bool CanDissolve, bool CanPin, bool CanSetIcon);

/// <param name="UnreadCount">不含开了免打扰的群。</param>
/// <param name="MentionedConversationCount">有人 @我 还没读的群数，免打扰的群也算。</param>
public sealed record UnreadSummary(long UnreadCount, long MentionedConversationCount);

public sealed record CreateConversationRequest(string? Kind, string? StoreCode, string? Name, IReadOnlyList<string>? MemberGuids);

/// <summary>不传的项不改；群公告传空字符串表示清空，群图标三项都空表示恢复默认。</summary>
public sealed record UpdateConversationRequest(string? Name, string? Notice, bool? MutedAll, ConversationIcon? Icon);

public sealed record AddMembersRequest(IReadOnlyList<string>? UserGuids);

/// <param name="Duration">10m、1h、24h、forever（直到有人解除）。</param>
/// <param name="Intercom">同时禁止对讲。只有门店群有对讲，其他群忽略。</param>
public sealed record MuteMemberRequest(string? Duration, bool? Intercom);

public sealed record PinMessageRequest(long? Seq);

/// <summary>不传的项不改。</summary>
public sealed record UpdateMySettingsRequest(bool? NotifyMuted, bool? Pinned);

public sealed record OpenDirectRequest(string? UserGuid);

public sealed record SetReceivingRequest(bool? Receiving);
