namespace BlazorApp.Chat.Intercom;

/// <summary>叫醒一台手机用的推送地址。</summary>
/// <param name="Kind"><see cref="IntercomPushKinds"/>。</param>
public sealed record IntercomPushTarget(string Kind, string Token, bool Sandbox);

public static class IntercomPushKinds
{
    /// <summary>苹果的对讲推送（pushtotalk）。令牌是加入频道后拿到的临时令牌，不是普通推送令牌。</summary>
    public const string ApnsPtt = "apns-ptt";

    /// <summary>安卓的 FCM 数据消息，高优先级、不带通知栏内容，由 App 的原生层接收后起前台服务。</summary>
    public const string Fcm = "fcm";
}

/// <summary>推送里带的内容：够原生层显示「谁在说」并去取声音，不带任何聊天内容。</summary>
/// <param name="Directed">点名只对收到推送的这个人说，锁屏上的名字后面要注明。</param>
public sealed record IntercomTalkPush(Guid TalkId, Guid ConversationId, string SpeakerGuid, string SpeakerName, bool Directed, DateTimeOffset EndsAt);

/// <summary>
/// 锁屏或在后台的手机没有实时通道，靠推送叫醒：有人开始说话时叫它来取声音，对讲被关时叫它退出频道。
/// 都不等结果、不抛异常：推送发不出去，不能拖住说话的人。
/// </summary>
public interface IIntercomWake
{
    void TalkStarted(IReadOnlyList<IntercomPushTarget> targets, IntercomTalkPush talk);

    /// <param name="sessionId">被关的是哪一次。推送可能晚到，手机只在它是本机当前这一次时才退出。</param>
    void SessionClosed(IntercomPushTarget target, Guid sessionId, string reason);
}

/// <summary>按令牌种类分给苹果或谷歌。哪一边没配置，就只是那一种手机叫不醒（App 开着时不受影响）。</summary>
internal sealed class IntercomWake(ApnsPttClient apns, FcmClient fcm, ILogger<IntercomWake> logger) : IIntercomWake
{
    public void TalkStarted(IReadOnlyList<IntercomPushTarget> targets, IntercomTalkPush talk)
    {
        var data = new Dictionary<string, string>
        {
            ["hbIntercom"] = "talk",
            ["talkId"] = talk.TalkId.ToString(),
            ["conversationId"] = talk.ConversationId.ToString(),
            ["speakerGuid"] = talk.SpeakerGuid,
            ["speakerName"] = talk.SpeakerName,
            ["directed"] = talk.Directed ? "true" : "false",
            ["endsAt"] = talk.EndsAt.ToUnixTimeMilliseconds().ToString(),
        };
        foreach (var target in targets)
        {
            // 过时的对讲不补放：说完了手机才连上网，就不用再响。
            _ = SendAsync(target, data, TalkFloor.MaxDuration);
        }
    }

    public void SessionClosed(IntercomPushTarget target, Guid sessionId, string reason) =>
        _ = SendAsync(
            target,
            new Dictionary<string, string> { ["hbIntercom"] = "closed", ["sessionId"] = sessionId.ToString(), ["reason"] = reason },
            // 关闭通知晚到也有用：手机上线后要退出频道、撤掉常驻通知。
            TimeSpan.FromHours(1));

    private async Task SendAsync(IntercomPushTarget target, IReadOnlyDictionary<string, string> data, TimeSpan timeToLive)
    {
        try
        {
            var sent = target.Kind == IntercomPushKinds.ApnsPtt
                ? await apns.SendAsync(target.Token, target.Sandbox, data, timeToLive, CancellationToken.None)
                : await fcm.SendAsync(target.Token, data, timeToLive, CancellationToken.None);
            if (!sent)
            {
                logger.LogWarning("对讲推送没发出去：{Kind} {Type}", target.Kind, data["hbIntercom"]);
            }
        }
        catch (Exception ex)
        {
            // 只记异常类型：内容里可能带推送令牌。
            logger.LogWarning("对讲推送出错：{Kind} {Error}", target.Kind, ex.GetType().Name);
        }
    }
}
