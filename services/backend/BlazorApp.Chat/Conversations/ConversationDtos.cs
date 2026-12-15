using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Conversations;

/// <param name="Kind">store 门店群、group 普通群、announcement 公司公告。</param>
/// <param name="IsMember">总部看自己不在的群时为 false。</param>
/// <param name="FirstUnreadMentionSeq">第一条还没读的 @我；没有时为空。</param>
/// <param name="AvatarNames">普通群拼头像用的前 4 个成员。</param>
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
    MessageDto? LastMessage);

/// <param name="Members">公司公告群只给总部看成员，其他人拿到的是空列表。</param>
/// <param name="MyMute">我自己被按人禁言时才有。到点不会另发通知，App 按里面的时间自己到点重取。</param>
/// <param name="Pins">置顶的消息，新置顶的在前。</param>
/// <param name="PinLimit">一个群最多置顶几条。</param>
public sealed record ConversationDetail(
    ConversationSummary Conversation,
    string? Notice,
    DateTimeOffset? NoticeUpdatedAt,
    IReadOnlyList<ConversationMember> Members,
    ConversationPermissions Permissions,
    MyMute? MyMute,
    IReadOnlyList<PinnedMessage> Pins,
    int PinLimit);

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
public sealed record ConversationPermissions(bool CanSend, bool CanManage, bool CanAddMembers, bool CanLeave, bool CanDissolve, bool CanPin);

/// <param name="UnreadCount">不含开了免打扰的群。</param>
/// <param name="MentionedConversationCount">有人 @我 还没读的群数，免打扰的群也算。</param>
public sealed record UnreadSummary(long UnreadCount, long MentionedConversationCount);

public sealed record CreateConversationRequest(string? Kind, string? StoreCode, string? Name, IReadOnlyList<string>? MemberGuids);

/// <summary>不传的项不改；群公告传空字符串表示清空。</summary>
public sealed record UpdateConversationRequest(string? Name, string? Notice, bool? MutedAll);

public sealed record AddMembersRequest(IReadOnlyList<string>? UserGuids);

/// <param name="Duration">10m、1h、24h、forever（直到有人解除）。</param>
/// <param name="Intercom">同时禁止对讲。只有门店群有对讲，其他群忽略。</param>
public sealed record MuteMemberRequest(string? Duration, bool? Intercom);

public sealed record PinMessageRequest(long? Seq);

/// <summary>不传的项不改。</summary>
public sealed record UpdateMySettingsRequest(bool? NotifyMuted, bool? Pinned);
