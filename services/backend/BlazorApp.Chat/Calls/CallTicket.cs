using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace BlazorApp.Chat.Calls;

/// <summary>认出来的是「谁的哪一通电话」。</summary>
internal sealed record CallLeg(Guid CallId, string UserGuid);

/// <summary>
/// 一个人一通电话的令牌，只能接、拒、挂、加人。由通话编号和账号签出来，不用存：
/// 几台手机一起响、PDA 断线重连、服务重启以后，给出的都是同一个。电话一结束就没用了，能做什么以库里的状态为准。
/// </summary>
internal static class CallTicket
{
    /// <summary>签名用的密钥从 LiveKit 的密钥换算出来，两边的签名不会互相通用。</summary>
    private static byte[] KeyOf(string apiSecret) =>
        HMACSHA256.HashData(Encoding.UTF8.GetBytes(apiSecret), "hb-chat-call-ticket-v1"u8);

    public static string Create(string apiSecret, Guid callId, string userGuid)
    {
        var user = Base64Url.EncodeToString(Encoding.UTF8.GetBytes(userGuid));
        var body = $"{callId:N}.{user}";
        return $"{body}.{Sign(apiSecret, body)}";
    }

    /// <summary>签名不对、格式不对都返回 null。</summary>
    public static CallLeg? Read(string apiSecret, string? ticket)
    {
        if (ticket is not { Length: > 40 and <= 400 } || ticket.Split('.') is not [var id, var user, var signature]
            || !Guid.TryParseExact(id, "N", out var callId)
            || !CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(Sign(apiSecret, $"{id}.{user}")), Encoding.UTF8.GetBytes(signature)))
        {
            return null;
        }

        // 签名对得上，说明就是我们自己编的，解码不会失败。
        return new CallLeg(callId, Encoding.UTF8.GetString(Base64Url.DecodeFromChars(user)));
    }

    private static string Sign(string apiSecret, string body) =>
        Base64Url.EncodeToString(HMACSHA256.HashData(KeyOf(apiSecret), Encoding.UTF8.GetBytes(body)));
}
