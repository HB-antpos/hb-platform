using System.Security.Cryptography;
using System.Text;

namespace BlazorApp.Shared.Constants;

/// <summary>
/// 在线小票令牌的格式约定，主 API、收银后端、WPF 收银端共用这一份：
/// 12 位 Crockford Base32（去掉易混的 I L O U），共 60 位熵；库里只存 SHA-256 哈希。
/// 大屏平板（TypeScript）按同一规则独立实现，两边用同一组测试向量对齐，改这里必须同步改平板端。
/// </summary>
public static class PosReceiptTokenFormat
{
    public const int Length = 12;
    public const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    /// <summary>收银机本机密钥的最小字节数（256 位）。</summary>
    public const int MinDeviceSecretBytes = 32;

    /// <summary>派生消息的用途前缀：同一把本机密钥以后挪作他用时，算出来的值也不会与小票令牌相同。</summary>
    private const string DerivationPurpose = "hb.pos.receipt.v1:";

    /// <summary>
    /// 把字节映射成令牌：每个字节取低 5 位查字母表（32 个符号恰好 5 位，无取模偏差），只用前 12 个字节。
    /// </summary>
    public static string FromBytes(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < Length)
        {
            throw new ArgumentException($"At least {Length} bytes are required.", nameof(bytes));
        }

        return string.Create(Length, bytes[..Length].ToArray(), static (chars, source) =>
        {
            for (var index = 0; index < chars.Length; index++)
            {
                chars[index] = Alphabet[source[index] & 0x1F];
            }
        });
    }

    /// <summary>
    /// 规范化外部传来的令牌：去空白、转大写，必须恰好 12 位且全在字母表内；不合法直接当作不存在，不去查库。
    /// </summary>
    public static bool TryNormalize(string? raw, out string token)
    {
        token = string.Empty;
        var trimmed = raw?.Trim().ToUpperInvariant();
        if (trimmed is null || trimmed.Length != Length)
        {
            return false;
        }

        foreach (var character in trimmed)
        {
            if (!Alphabet.Contains(character))
            {
                return false;
            }
        }

        token = trimmed;
        return true;
    }

    /// <summary>SHA-256(令牌) 的小写十六进制，64 字符。</summary>
    public static string Hash(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();

    /// <summary>
    /// 收银机本机派生令牌：HMAC-SHA256(本机密钥, 用途前缀 + 订单 GUID 小写带横杠文本)，取前 12 个字节映射成令牌。
    /// 同一台设备对同一张订单永远算出同一个令牌，所以上传重试、事后再显示二维码都不需要把令牌另存一份；
    /// 没有本机密钥的人即使知道订单 GUID 也算不出令牌。
    /// </summary>
    public static string DeriveForOrder(ReadOnlySpan<byte> deviceSecret, Guid orderGuid)
    {
        if (deviceSecret.Length < MinDeviceSecretBytes)
        {
            throw new ArgumentException($"Device secret must be at least {MinDeviceSecretBytes} bytes.", nameof(deviceSecret));
        }

        var message = Encoding.ASCII.GetBytes(DerivationPurpose + orderGuid.ToString("D"));
        Span<byte> mac = stackalloc byte[HMACSHA256.HashSizeInBytes];
        HMACSHA256.HashData(deviceSecret, message, mac);
        return FromBytes(mac);
    }
}
