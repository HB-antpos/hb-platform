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
public sealed record ConversationDetail(
    ConversationSummary Conversation,
    string? Notice,
    DateTimeOffset? NoticeUpdatedAt,
    IReadOnlyList<ConversationMember> Members,
    ConversationPermissions Permissions);

/// <param name="IsManager">能管这个群的人，显示「店长」标记用。</param>
/// <param name="NotInStore">门店群里已经不属于这家店的人。</param>
/// <param name="CanRemove">我能不能把他移出去。</param>
public sealed record ConversationMember(string UserGuid, string DisplayName, bool IsManager, bool NotInStore, bool CanRemove);

public sealed record ConversationPermissions(bool CanSend, bool CanManage, bool CanAddMembers, bool CanLeave, bool CanDissolve);

/// <param name="UnreadCount">不含开了免打扰的群。</param>
/// <param name="MentionedConversationCount">有人 @我 还没读的群数，免打扰的群也算。</param>
public sealed record UnreadSummary(long UnreadCount, long MentionedConversationCount);

public sealed record CreateConversationRequest(string? Kind, string? StoreCode, string? Name, IReadOnlyList<string>? MemberGuids);

/// <summary>不传的项不改；群公告传空字符串表示清空。</summary>
public sealed record UpdateConversationRequest(string? Name, string? Notice, bool? MutedAll);

public sealed record AddMembersRequest(IReadOnlyList<string>? UserGuids);

/// <summary>不传的项不改。</summary>
public sealed record UpdateMySettingsRequest(bool? NotifyMuted, bool? Pinned);
