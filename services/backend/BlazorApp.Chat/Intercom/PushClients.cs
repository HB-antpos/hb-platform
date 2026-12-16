using System.Buffers.Text;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Intercom;

/// <summary>苹果推送密钥和谷歌服务账号在环境变量里是一整行 base64（原文件带换行，放不进 .env）；也认原文。</summary>
internal static class IntercomSecrets
{
    public static string DecodeText(string value)
    {
        var text = value.Trim();
        return text.StartsWith('-') || text.StartsWith('{') ? text : Encoding.UTF8.GetString(Convert.FromBase64String(text));
    }

    /// <summary>解析失败返回 null，不抛异常：错误信息里不能带密钥内容。</summary>
    public static FcmAccount? ParseFcmAccount(string? value)
    {
        try
        {
            var account = JsonSerializer.Deserialize<FcmAccount>(DecodeText(value ?? ""), FcmAccount.Json);
            if (account is { ProjectId.Length: > 0, ClientEmail.Length: > 0, PrivateKey.Length: > 0 })
            {
                using var key = RSA.Create();
                key.ImportFromPem(account.PrivateKey);
                return account;
            }
        }
        catch (Exception ex) when (ex is FormatException or JsonException or ArgumentException or CryptographicException)
        {
            // 落到下面返回 null。
        }

        return null;
    }

    public static bool IsApnsKey(string? value)
    {
        try
        {
            using var key = ECDsa.Create();
            key.ImportFromPem(DecodeText(value ?? ""));
            return true;
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or CryptographicException)
        {
            return false;
        }
    }

    /// <summary>服务端到服务端的签名令牌（JWT）。两家推送都用它证明「我是谁」。</summary>
    public static string Jwt(object header, object claims, Func<byte[], byte[]> sign)
    {
        var unsigned = $"{Base64Url.EncodeToString(JsonSerializer.SerializeToUtf8Bytes(header))}"
            + $".{Base64Url.EncodeToString(JsonSerializer.SerializeToUtf8Bytes(claims))}";
        return $"{unsigned}.{Base64Url.EncodeToString(sign(Encoding.ASCII.GetBytes(unsigned)))}";
    }
}

/// <summary>谷歌服务账号文件里用到的三项。</summary>
internal sealed record FcmAccount(string ProjectId, string ClientEmail, string PrivateKey)
{
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
}

/// <summary>
/// 直连苹果发对讲推送和来电推送。Expo 的推送接口没有这两种类型，也用不了它们各自的令牌，所以不经过主后台。
/// 没配置密钥时什么都不发：苹果手机锁屏后叫不醒，App 开着时不受影响。
/// </summary>
internal sealed class ApnsPttClient(HttpClient http, IOptions<ChatOptions> options, TimeProvider timeProvider, ILogger<ApnsPttClient> logger)
{
    // 苹果要求签名令牌不超过 1 小时，也不能换得太勤（20 分钟内重复换会被拒）。
    private static readonly TimeSpan JwtLifetime = TimeSpan.FromMinutes(40);

    private readonly ChatOptions.ApnsOptions _options = options.Value.Intercom.Apns;
    private readonly object _gate = new();
    private string? _jwt;
    private DateTimeOffset _jwtIssuedAt;

    /// <summary>对讲推送。0 = 现在送不到就丢掉：「有人在说话」过时了没有意义；「对讲已关」晚到也要送。</summary>
    public Task<bool> SendAsync(
        string deviceToken, bool sandbox, IReadOnlyDictionary<string, string> data, TimeSpan timeToLive,
        CancellationToken cancellationToken) =>
        PostAsync(
            deviceToken, sandbox, "voip-ptt", "pushtotalk", data,
            timeToLive <= TalkFloor.MaxDuration ? null : timeProvider.GetUtcNow() + timeToLive, cancellationToken);

    /// <summary>来电推送。和对讲用同一个密钥，只是类型、主题和手机上的令牌不同。</summary>
    /// <param name="until">响到什么时候；手机在这之前连上网还会响。</param>
    public Task<bool> SendVoipAsync(
        string deviceToken, bool sandbox, IReadOnlyDictionary<string, string> data, DateTimeOffset until,
        CancellationToken cancellationToken) =>
        PostAsync(deviceToken, sandbox, "voip", "voip", data, until, cancellationToken);

    private async Task<bool> PostAsync(
        string deviceToken, bool sandbox, string topicSuffix, string pushType, IReadOnlyDictionary<string, string> data,
        DateTimeOffset? expiresAt, CancellationToken cancellationToken)
    {
        if (!_options.IsConfigured)
        {
            return false;
        }

        var payload = new Dictionary<string, object>(data.Count + 1) { ["aps"] = new { } };
        foreach (var (key, value) in data)
        {
            payload[key] = value;
        }

        var now = timeProvider.GetUtcNow();
        using var request = new HttpRequestMessage(
            HttpMethod.Post, $"https://{(sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com")}/3/device/{deviceToken}")
        {
            // 苹果只收 HTTP/2。
            Version = HttpVersion.Version20,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
            Content = JsonContent.Create(payload),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("bearer", GetJwt(now));
        request.Headers.TryAddWithoutValidation("apns-topic", $"{_options.BundleId}.{topicSuffix}");
        request.Headers.TryAddWithoutValidation("apns-push-type", pushType);
        request.Headers.TryAddWithoutValidation("apns-priority", "10");
        request.Headers.TryAddWithoutValidation("apns-expiration", expiresAt?.ToUnixTimeSeconds().ToString() ?? "0");

        using var response = await http.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            // 苹果的原因是固定的英文代码（BadDeviceToken、Unregistered…），不含令牌。
            logger.LogWarning(
                "苹果没收下 {Type} 推送：HTTP {Status} {Reason}",
                pushType,
                (int)response.StatusCode,
                await ReadReasonAsync(response, cancellationToken));
        }

        return response.IsSuccessStatusCode;
    }

    private string GetJwt(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_jwt == null || now - _jwtIssuedAt >= JwtLifetime)
            {
                using var key = ECDsa.Create();
                key.ImportFromPem(IntercomSecrets.DecodeText(_options.PrivateKey!));
                _jwt = IntercomSecrets.Jwt(
                    new { alg = "ES256", kid = _options.KeyId },
                    new { iss = _options.TeamId, iat = now.ToUnixTimeSeconds() },
                    data => key.SignData(data, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation));
                _jwtIssuedAt = now;
            }

            return _jwt;
        }
    }

    private static async Task<string> ReadReasonAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        try
        {
            var body = await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
            return body.TryGetProperty("reason", out var reason) && reason.GetString() is { Length: <= 60 } text ? text : "";
        }
        catch (Exception ex) when (ex is JsonException or NotSupportedException or HttpRequestException)
        {
            return "";
        }
    }
}

/// <summary>
/// 直连谷歌发 FCM 数据消息：高优先级、不带通知栏内容，由 App 的原生层收到后放对讲的声音，或者响铃。
/// 没配置服务账号时什么都不发。没有谷歌服务的手持机本来就收不到。
/// </summary>
internal sealed class FcmClient(HttpClient http, IOptions<ChatOptions> options, TimeProvider timeProvider, ILogger<FcmClient> logger)
{
    private const string TokenUrl = "https://oauth2.googleapis.com/token";

    private readonly FcmAccount? _account = options.Value.Intercom.Fcm.IsConfigured
        ? IntercomSecrets.ParseFcmAccount(options.Value.Intercom.Fcm.ServiceAccount)
        : null;

    private readonly SemaphoreSlim _gate = new(1, 1);
    private string? _accessToken;
    private DateTimeOffset _accessTokenExpiresAt;

    public async Task<bool> SendAsync(
        string deviceToken, IReadOnlyDictionary<string, string> data, TimeSpan timeToLive, CancellationToken cancellationToken)
    {
        if (_account == null || await GetAccessTokenAsync(cancellationToken) is not { } accessToken)
        {
            return false;
        }

        using var request = new HttpRequestMessage(
            HttpMethod.Post, $"https://fcm.googleapis.com/v1/projects/{Uri.EscapeDataString(_account.ProjectId)}/messages:send")
        {
            Content = JsonContent.Create(new
            {
                message = new
                {
                    token = deviceToken,
                    data,
                    // 高优先级才能在锁屏、省电状态下马上送达并允许起前台服务。
                    android = new { priority = "HIGH", ttl = $"{(int)timeToLive.TotalSeconds}s" },
                },
            }),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        using var response = await http.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            logger.LogWarning("谷歌没收下推送：HTTP {Status}", (int)response.StatusCode);
        }

        return response.IsSuccessStatusCode;
    }

    /// <summary>用服务账号换一个小时有效的访问令牌，快到期时再换。</summary>
    private async Task<string?> GetAccessTokenAsync(CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var now = timeProvider.GetUtcNow();
            if (_accessToken != null && now < _accessTokenExpiresAt)
            {
                return _accessToken;
            }

            using var key = RSA.Create();
            key.ImportFromPem(_account!.PrivateKey);
            var assertion = IntercomSecrets.Jwt(
                new { alg = "RS256", typ = "JWT" },
                new
                {
                    iss = _account.ClientEmail,
                    scope = "https://www.googleapis.com/auth/firebase.messaging",
                    aud = TokenUrl,
                    iat = now.ToUnixTimeSeconds(),
                    exp = now.AddMinutes(60).ToUnixTimeSeconds(),
                },
                data => key.SignData(data, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
            using var response = await http.PostAsync(
                TokenUrl,
                new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["grant_type"] = "urn:ietf:params:oauth:grant-type:jwt-bearer",
                    ["assertion"] = assertion,
                }),
                cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("谷歌没给访问令牌：HTTP {Status}", (int)response.StatusCode);
                return null;
            }

            var granted = await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
            _accessToken = granted.GetProperty("access_token").GetString();
            // 提前 5 分钟换，不卡在到期那一刻。
            _accessTokenExpiresAt = now.AddSeconds(granted.GetProperty("expires_in").GetInt32()) - TimeSpan.FromMinutes(5);
            return _accessToken;
        }
        finally
        {
            _gate.Release();
        }
    }
}
