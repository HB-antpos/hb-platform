using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Chat.MainApi;
using Microsoft.Extensions.Caching.Memory;

namespace BlazorApp.Chat.Auth;

public enum TokenVerdict
{
    Valid,
    Rejected,

    /// <summary>主后台连不上，而且这个令牌从没确认过。</summary>
    Unavailable,
}

public readonly record struct TokenValidation(TokenVerdict Verdict, string? UserGuid, DateTimeOffset? ExpiresAt)
{
    public static readonly TokenValidation Rejected = new(TokenVerdict.Rejected, null, null);
    public static readonly TokenValidation Unavailable = new(TokenVerdict.Unavailable, null, null);
}

/// <summary>
/// 确认登录令牌。群聊服务不持有签名密钥，结论都来自主后台，并缓存一小段时间：
/// 有效的缓存 5 分钟（账号停用、改密后最多 5 分钟失效），无效的缓存 30 秒。
/// 主后台连不上时，确认过的令牌沿用到它自己到期；没确认过的返回 <see cref="TokenVerdict.Unavailable"/>。
/// </summary>
public sealed class ChatTokenValidator(
    IMainApiClient mainApi,
    TimeProvider timeProvider,
    ILogger<ChatTokenValidator> logger) : IDisposable
{
    public static readonly TimeSpan ValidFor = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan RejectedFor = TimeSpan.FromSeconds(30);

    /// <summary>主后台连不上时隔这么久再试一次，避免每个请求都等一次超时。</summary>
    public static readonly TimeSpan RetryUnavailableAfter = TimeSpan.FromSeconds(30);

    private const int MaxTokenLength = 8 * 1024;

    // 条数有上限：随手编的令牌也会占一条（30 秒），不能让它把内存撑大。
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 50_000 });
    private readonly ConcurrentDictionary<string, Lazy<Task<TokenValidation>>> _inFlight = new();

    public async Task<TokenValidation> ValidateAsync(string? accessToken, CancellationToken cancellationToken)
    {
        // 先挡掉明显不是 JWT 的内容，不为它去问主后台。
        if (string.IsNullOrWhiteSpace(accessToken)
            || accessToken.Length > MaxTokenLength
            || accessToken.AsSpan().Count('.') != 2)
        {
            return TokenValidation.Rejected;
        }

        // 只用哈希当键：内存里不留可以直接拿去用的令牌。
        var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(accessToken)));
        var now = timeProvider.GetUtcNow();
        if (_cache.TryGetValue(key, out Entry? cached) && now < cached!.RecheckAt && cached.IsUsable(now))
        {
            return cached.Validation;
        }

        // App 打开时会同时发好几个请求，同一个令牌只问一次。共用的这次查询不跟某个请求的取消绑在一起。
        var pending = _inFlight.GetOrAdd(key, _ => new Lazy<Task<TokenValidation>>(() => ConfirmAsync(key, accessToken)));
        return await pending.Value.WaitAsync(cancellationToken);
    }

    public void Dispose() => _cache.Dispose();

    private async Task<TokenValidation> ConfirmAsync(string key, string accessToken)
    {
        try
        {
            var result = await mainApi.VerifyTokenAsync(accessToken, CancellationToken.None);
            var now = timeProvider.GetUtcNow();
            if (!result.IsValid)
            {
                Store(key, new Entry(TokenValidation.Rejected, now + RejectedFor), RejectedFor);
                return TokenValidation.Rejected;
            }

            var validation = new TokenValidation(TokenVerdict.Valid, result.UserGuid, result.ExpiresAt);
            var remaining = result.ExpiresAt!.Value - now;
            if (remaining > TimeSpan.Zero)
            {
                Store(key, new Entry(validation, now + ValidFor), remaining);
            }

            return validation;
        }
        catch (MainApiUnavailableException ex)
        {
            var now = timeProvider.GetUtcNow();
            if (_cache.TryGetValue(key, out Entry? known)
                && known!.Validation.Verdict == TokenVerdict.Valid
                && known.IsUsable(now))
            {
                logger.LogWarning("主后台暂时连不上，沿用已确认过的登录：{Reason}", ex.Message);
                Store(key, known with { RecheckAt = now + RetryUnavailableAfter }, known.Validation.ExpiresAt!.Value - now);
                return known.Validation;
            }

            logger.LogError("主后台暂时连不上，没法确认新的登录：{Reason}", ex.Message);
            return TokenValidation.Unavailable;
        }
        finally
        {
            // 由查询自己清理，不靠等结果的请求：它们可能全都取消了，留下来的旧结论以后会被当成新的用。
            _inFlight.TryRemove(key, out _);
        }
    }

    private void Store(string key, Entry entry, TimeSpan lifetime) =>
        _cache.Set(key, entry, new MemoryCacheEntryOptions { AbsoluteExpirationRelativeToNow = lifetime, Size = 1 });

    private sealed record Entry(TokenValidation Validation, DateTimeOffset RecheckAt)
    {
        public bool IsUsable(DateTimeOffset now) => Validation.ExpiresAt is not { } expiresAt || now < expiresAt;
    }
}
