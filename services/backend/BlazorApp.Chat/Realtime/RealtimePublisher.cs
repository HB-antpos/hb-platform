using Microsoft.AspNetCore.SignalR;

namespace BlazorApp.Chat.Realtime;

/// <summary>
/// 按人推送实时事件。收件人由业务代码在事务里现查，所以被移出群或停用的人立刻收不到，不用维护「连接属于哪些群」。
/// 一定要在事务提交以后再调。
/// </summary>
public sealed class RealtimePublisher(IHubContext<ChatHub> hub, ILogger<RealtimePublisher> logger)
{
    /// <summary>不等发完：某台手机网络慢，不能拖住发消息的人。</summary>
    public void Publish(IReadOnlyList<string> userGuids, string eventName, object payload)
    {
        if (userGuids.Count > 0)
        {
            _ = SendAsync(userGuids, eventName, payload);
        }
    }

    private async Task SendAsync(IReadOnlyList<string> userGuids, string eventName, object payload)
    {
        try
        {
            await hub.Clients.Users(userGuids).SendAsync(eventName, payload);
        }
        catch (Exception ex)
        {
            // 消息已经存好，App 重连后会补齐。日志不带消息内容。
            logger.LogWarning(ex, "实时事件没发出去：{Event}", eventName);
        }
    }
}
