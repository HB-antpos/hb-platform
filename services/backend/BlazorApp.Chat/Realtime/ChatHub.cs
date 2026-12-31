using BlazorApp.Chat.Messages;
using Microsoft.AspNetCore.SignalR;

namespace BlazorApp.Chat.Realtime;

/// <summary>
/// 实时通道，只由服务端往 App 推，没有给 App 调用的方法：发消息、标已读都走普通接口，重试和去重只写一处。
/// </summary>
public sealed class ChatHub(OnlineUsers online) : Hub
{
    public const string PathPrefix = "/chat-api/hubs";

    public override Task OnConnectedAsync()
    {
        online.Add(Context.UserIdentifier!);
        return Task.CompletedTask;
    }

    public override Task OnDisconnectedAsync(Exception? exception)
    {
        online.Remove(Context.UserIdentifier!);
        return Task.CompletedTask;
    }
}

/// <summary>推给 App 的事件名。事件可能丢，也可能先后颠倒：App 按消息序号排，断线重连后重新取列表和最近一页消息。</summary>
public static class ChatEvents
{
    /// <summary>新消息，内容与取消息接口的一条相同。改了排班时打卡卡片会用原来的序号再推一次，App 按序号换掉。</summary>
    public const string Message = "message";

    public const string MessageRecalled = "messageRecalled";

    /// <summary>有人读到了新位置。</summary>
    public const string Read = "read";

    /// <summary>群资料或成员变了，App 重新取这个群。</summary>
    public const string ConversationChanged = "conversationChanged";

    /// <summary>我已经不在这个群里，或者群解散了。</summary>
    public const string ConversationRemoved = "conversationRemoved";

    /// <summary>门店群顶上的排班变了，App 重新取这个群的排班。</summary>
    public const string RosterChanged = "rosterChanged";

    /// <summary>我的对讲状态变了（被关、打卡有变化、在另一台手机上开了），App 重新取对讲状态。</summary>
    public const string IntercomChanged = "intercomChanged";

    /// <summary>门店群里开着对讲的人数变了。</summary>
    public const string IntercomPresence = "intercomPresence";

    /// <summary>本店有人开始说话，只发给开着对讲的人。内容与抢话接口的返回相同。</summary>
    public const string IntercomTalk = "intercomTalk";

    public const string IntercomTalkEnded = "intercomTalkEnded";

    /// <summary>有人打给我。内容是通话和只管这一通的令牌。锁屏时另走推送，App 按通话编号去重。</summary>
    public const string CallIncoming = "callIncoming";

    /// <summary>我参加或被叫过的通话有变化：有人接了、走了、拒接、整通结束。内容是这通电话现在的样子。</summary>
    public const string CallChanged = "callChanged";
}

public sealed record ConversationEvent(Guid ConversationId);

public sealed record MessageRecalledEvent(Guid ConversationId, long Seq, Guid MessageId, PersonDto RecalledBy, DateTimeOffset RecalledAt);

/// <summary>自己发的、序号在 (FromSeq, ToSeq] 之间的消息，已读人数各加一。</summary>
public sealed record ReadEvent(Guid ConversationId, string UserGuid, long FromSeq, long ToSeq);
