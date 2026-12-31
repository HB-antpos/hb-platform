using BlazorApp.Chat.Intercom;

namespace BlazorApp.Chat.Calls;

public static class CallPushKinds
{
    /// <summary>苹果的来电推送（VoIP）。收到后 App 必须马上报一个来电，所以只能用在真的来电和「试响一次」上。</summary>
    public const string ApnsVoip = "apns-voip";

    /// <summary>安卓的 FCM 数据消息，由 App 的原生层接收后响铃。</summary>
    public const string Fcm = "fcm";
}

/// <param name="Kind"><see cref="CallPushKinds"/>。</param>
public sealed record CallPushTarget(string Kind, string Token, bool Sandbox);

/// <summary>来电推送里带的内容：锁着屏、App 没在跑时，原生层靠它画出来电界面、接听和拒接，不用先问服务端。</summary>
/// <param name="OtherNames">还叫了谁，最多三个。</param>
/// <param name="PeopleCount">连打的人和我一共几个人。苹果的来电界面只有一行字，写成「Mia 等 4 人」。</param>
public sealed record CallPush(
    Guid CallId,
    string Ticket,
    string Kind,
    string CallerGuid,
    string CallerName,
    string ConversationName,
    IReadOnlyList<string> OtherNames,
    int PeopleCount,
    DateTimeOffset RingUntil);

/// <summary>
/// 叫醒锁屏或在后台的手机。都不等结果、不抛异常：一台手机推不到，不能影响其他人。
/// 没有「停止响铃」的推送：苹果每收到一条来电推送都必须再报一个来电。手机响着的时候自己每两秒来问一次。
/// </summary>
public interface ICallWake
{
    void Ring(IReadOnlyList<CallPushTarget> targets, CallPush call);

    void Test(CallPushTarget target);
}

internal sealed class CallWake(ApnsPttClient apns, FcmClient fcm, TimeProvider timeProvider, ILogger<CallWake> logger) : ICallWake
{
    public void Ring(IReadOnlyList<CallPushTarget> targets, CallPush call)
    {
        // 谷歌的数据消息只收字符串，苹果那边也用同一份。
        var data = new Dictionary<string, string>
        {
            ["hbCall"] = "incoming",
            ["callId"] = call.CallId.ToString(),
            ["ticket"] = call.Ticket,
            ["kind"] = call.Kind,
            ["callerGuid"] = call.CallerGuid,
            ["callerName"] = call.CallerName,
            ["conversationName"] = call.ConversationName,
            ["otherNames"] = string.Join('\n', call.OtherNames),
            ["peopleCount"] = call.PeopleCount.ToString(),
            ["ringUntil"] = call.RingUntil.ToUnixTimeMilliseconds().ToString(),
        };
        foreach (var target in targets)
        {
            _ = SendAsync(target, data, call.RingUntil);
        }
    }

    public void Test(CallPushTarget target)
    {
        var until = timeProvider.GetUtcNow() + CallService.RingFor;
        _ = SendAsync(
            target,
            new Dictionary<string, string> { ["hbCall"] = "test", ["ringUntil"] = until.ToUnixTimeMilliseconds().ToString() },
            until);
    }

    /// <param name="until">手机这时正好没网的话，在这之前连上还会响；过了就不用再送。</param>
    private async Task SendAsync(CallPushTarget target, IReadOnlyDictionary<string, string> data, DateTimeOffset until)
    {
        try
        {
            var sent = target.Kind == CallPushKinds.ApnsVoip
                ? await apns.SendVoipAsync(target.Token, target.Sandbox, data, until, CancellationToken.None)
                : await fcm.SendAsync(target.Token, data, until - timeProvider.GetUtcNow(), CancellationToken.None);
            if (!sent)
            {
                logger.LogWarning("来电推送没发出去：{Kind} {Type}", target.Kind, data["hbCall"]);
            }
        }
        catch (Exception ex)
        {
            // 只记异常类型：内容里可能带推送令牌。
            logger.LogWarning("来电推送出错：{Kind} {Error}", target.Kind, ex.GetType().Name);
        }
    }
}
