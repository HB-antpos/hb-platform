using System.Security.Cryptography;
using BlazorApp.Shared.Constants;

namespace BlazorApp.Api.Features.PosReceipts;

/// <summary>
/// 在线小票分享令牌：12 位 Crockford Base32（去掉易混的 I L O U），共 60 位随机熵，二维码里链接短、扫得快。
/// 防猜靠三层：随机熵、按 IP 限流、库里只存哈希；令牌无效 / 过期 / 撤销对外一律同一种 404。
/// 字母表、规范化与哈希的规则在 <see cref="PosReceiptTokenFormat"/>（收银后端、收银端共用同一份），这里只保留主 API 自己的生成与拼链接。
/// </summary>
public static class PosReceiptShareTokens
{
    public const int Length = PosReceiptTokenFormat.Length;

    public static string Generate()
    {
        Span<byte> bytes = stackalloc byte[Length];
        RandomNumberGenerator.Fill(bytes);
        return PosReceiptTokenFormat.FromBytes(bytes);
    }

    /// <summary>
    /// 规范化访客传来的令牌：去空白、转大写、必须恰好 12 位且全在字母表内；不合法直接当作不存在，不去查库。
    /// </summary>
    public static bool TryNormalize(string? raw, out string token) =>
        PosReceiptTokenFormat.TryNormalize(raw, out token);

    /// <summary>SHA-256(令牌) 的小写十六进制，64 字符。</summary>
    public static string Hash(string token) => PosReceiptTokenFormat.Hash(token);

    /// <summary>公开链接：基址 + /r/ + 令牌。基址已由 <see cref="PosReceiptOptions.ResolveBaseUrl"/> 规范化。</summary>
    public static string BuildUrl(string baseUrl, string token) => $"{baseUrl.TrimEnd('/')}/r/{token}";
}
