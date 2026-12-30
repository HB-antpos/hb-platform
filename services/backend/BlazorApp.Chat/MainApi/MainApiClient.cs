using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.MainApi;

/// <summary>主后台对一个登录令牌的结论。无效时只有原因代码。</summary>
/// <param name="ExpiresAt">主后台从什么时候起不再认这个令牌，已经含宽限。</param>
public sealed record MainApiTokenResult(bool IsValid, string? UserGuid, DateTimeOffset? ExpiresAt, string? Reason);

public sealed record MainApiDirectory(IReadOnlyList<MainApiStore> Stores, IReadOnlyList<MainApiUser> Users);

public sealed record MainApiStore(string StoreCode, string StoreName);

/// <param name="Level">角色等级。主后台还是旧版、没带这一项时是 0。</param>
public sealed record MainApiUser(
    string UserGuid, string DisplayName, IReadOnlyList<MainApiUserStore> Stores, IReadOnlyList<string> Permissions, int Level = 0);

/// <param name="IsPrimary">由他管理（后台界面上的「可管理」），一个人可以有好几家。店长的范围只认它，与主后台同一口径。</param>
public sealed record MainApiUserStore(string StoreCode, bool IsPrimary);

/// <summary>
/// 一个账号此刻的在班情况。不在班时分店和上班卡为空，<paramref name="Reason"/> 是主后台给的原因代码。
/// </summary>
/// <param name="HasIntercomPermission">同时有「使用群聊」和「使用对讲」。</param>
/// <param name="ClockInPunchGuid">当前这段上班的上班卡编号；「一张上班卡只提示一次」靠它。</param>
/// <param name="ClockedInAtUtc">这张上班卡的打卡时间。用来判断「是不是这段上班期间被移出群的」。</param>
public sealed record MainApiOnShift(
    string UserGuid,
    bool AccountEnabled,
    bool HasIntercomPermission,
    bool OnShift,
    string? StoreCode,
    string? ClockInPunchGuid,
    string? Reason,
    DateTime? ClockedInAtUtc = null);

/// <summary>主后台连不上、超时、报错，或不认我们的服务令牌。调用方按「暂时不知道」处理，不能当成否定答案。</summary>
public sealed class MainApiUnavailableException(string message, Exception? inner = null) : Exception(message, inner)
{
    /// <summary>主后台明确拒绝了这个请求（4xx），原样再发一次也不会成功。</summary>
    public bool IsRejected { get; init; }
}

/// <param name="DedupeKey">同一个编号主后台只推一次。</param>
public sealed record MainApiPush(
    IReadOnlyList<string> UserGuids,
    string Title,
    string Body,
    IReadOnlyDictionary<string, string> Data,
    string DedupeKey,
    DateTime ExpiresAtUtc);

public interface IMainApiClient
{
    Task<MainApiTokenResult> VerifyTokenAsync(string accessToken, CancellationToken cancellationToken);

    /// <summary>全部启用账号和启用的分店。</summary>
    Task<MainApiDirectory> GetDirectoryAsync(CancellationToken cancellationToken);

    /// <summary>单个账号；停用、删除或不存在时返回 null。</summary>
    Task<MainApiUser?> GetUserAsync(string userGuid, CancellationToken cancellationToken);

    /// <summary>请主后台发一条系统推送，不进通知收件箱。主后台的推送总开关关着时也算成功，只是没有手机会响。</summary>
    Task SendPushAsync(MainApiPush push, CancellationToken cancellationToken);

    /// <summary>查一批账号此刻是否在班、在哪家店。每个传入的账号都有一条结果，按账号编号取（不分大小写）。</summary>
    Task<IReadOnlyDictionary<string, MainApiOnShift>> QueryOnShiftAsync(
        IReadOnlyCollection<string> userGuids, CancellationToken cancellationToken);
}

/// <summary>调主后台的内部接口（InternalChatController），只带服务令牌。返回格式改动时两边要一起改。</summary>
internal sealed class MainApiClient(HttpClient httpClient) : IMainApiClient
{
    /// <summary>员工本人账号。别的种类一律不收，主后台以后加了新种类也不会自动放进来。</summary>
    private const string PersonalAccountKind = "personal-account";

    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(5);

    /// <summary>整份目录要现算每个人的权限，比其他接口慢；只有后台任务在等它。</summary>
    private static readonly TimeSpan DirectoryTimeout = TimeSpan.FromSeconds(60);

    /// <summary>
    /// 主后台验令牌时的宽限（JwtBearer 默认的 ClockSkew）：到期后 5 分钟内仍然有效，App 这时也换不到新令牌。
    /// 群聊必须用同一个截止时间；按令牌自己的到期时间算，这 5 分钟里实时通道会一连上就被断开。
    /// </summary>
    private static readonly TimeSpan TokenGracePeriod = TimeSpan.FromMinutes(5);

    private const int OnShiftBatchSize = 200;

    /// <summary>一次可能要写几百台手机的待发记录。</summary>
    private static readonly TimeSpan PushTimeout = TimeSpan.FromSeconds(15);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static void Configure(IServiceProvider services, HttpClient client)
    {
        var options = services.GetRequiredService<IOptions<ChatOptions>>().Value.MainApi;
        client.BaseAddress = new Uri(options.BaseUrl!.TrimEnd('/') + "/");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", options.Token!.Trim());
        // 每个请求自己限时（见 SendAsync）。
        client.Timeout = Timeout.InfiniteTimeSpan;
    }

    public async Task<MainApiTokenResult> VerifyTokenAsync(string accessToken, CancellationToken cancellationToken)
    {
        var result = await SendAsync<VerifyTokenResponse>(
            () => new HttpRequestMessage(HttpMethod.Post, "api/internal/v1/chat/tokens/verify")
            {
                Content = JsonContent.Create(new { accessToken }, options: Json),
            },
            RequestTimeout,
            cancellationToken);

        if (!result.IsValid)
        {
            return new MainApiTokenResult(false, null, null, result.Reason);
        }

        if (string.IsNullOrWhiteSpace(result.UserGuid) || result.ExpiresAtUtc is not { } expiresAtUtc)
        {
            throw new MainApiUnavailableException("主后台返回的令牌结论缺少账号或到期时间。");
        }

        return result.TokenKind == PersonalAccountKind
            ? new MainApiTokenResult(true, result.UserGuid, ToUtc(expiresAtUtc) + TokenGracePeriod, null)
            : new MainApiTokenResult(false, null, null, "unexpected-token-kind");
    }

    public async Task<MainApiDirectory> GetDirectoryAsync(CancellationToken cancellationToken)
    {
        var directory = await SendAsync<MainApiDirectory>(
            () => new HttpRequestMessage(HttpMethod.Get, "api/internal/v1/chat/directory"), DirectoryTimeout, cancellationToken);
        return directory is { Stores: not null, Users: not null } && directory.Users.All(IsComplete)
            ? directory
            : throw new MainApiUnavailableException("主后台返回的人员目录不完整。");
    }

    public async Task<MainApiUser?> GetUserAsync(string userGuid, CancellationToken cancellationToken)
    {
        var lookup = await SendAsync<UserLookupResponse>(
            () => new HttpRequestMessage(
                HttpMethod.Get, $"api/internal/v1/chat/directory/users/{Uri.EscapeDataString(userGuid)}"),
            RequestTimeout,
            cancellationToken);
        // 必须明确说「停用」才算停用：字段缺失当成接口出错，不能因此把人移出所有群。
        if (lookup.IsEnabled == false)
        {
            return null;
        }

        return lookup is { IsEnabled: true, User: { } user } && IsComplete(user)
            ? user
            : throw new MainApiUnavailableException("主后台返回的账号信息不完整。");
    }

    public Task SendPushAsync(MainApiPush push, CancellationToken cancellationToken) =>
        SendAsync<PushResponse>(
            () => new HttpRequestMessage(HttpMethod.Post, "api/internal/v1/chat/push") { Content = JsonContent.Create(push, options: Json) },
            PushTimeout,
            cancellationToken);

    public async Task<IReadOnlyDictionary<string, MainApiOnShift>> QueryOnShiftAsync(
        IReadOnlyCollection<string> userGuids, CancellationToken cancellationToken)
    {
        var results = new Dictionary<string, MainApiOnShift>(StringComparer.OrdinalIgnoreCase);
        // 主后台一次最多查 200 个。
        foreach (var batch in userGuids.Distinct(StringComparer.OrdinalIgnoreCase).Chunk(OnShiftBatchSize))
        {
            var rows = await SendAsync<List<MainApiOnShift>>(
                () => new HttpRequestMessage(HttpMethod.Post, "api/internal/v1/chat/on-shift/query")
                {
                    Content = JsonContent.Create(new { userGuids = batch }, options: Json),
                },
                RequestTimeout,
                cancellationToken);
            // 少了谁、或者说在班却没给分店和上班卡，都当成接口出错：不能因此把人关掉，也不能让人进错频道。
            if (rows.Count != batch.Length
                || rows.Any(row => string.IsNullOrWhiteSpace(row.UserGuid)
                    || (row.OnShift && (string.IsNullOrWhiteSpace(row.StoreCode) || string.IsNullOrWhiteSpace(row.ClockInPunchGuid)))))
            {
                throw new MainApiUnavailableException("主后台返回的在班结果不完整。");
            }

            foreach (var row in rows)
            {
                results[row.UserGuid] = row;
            }
        }

        return results;
    }

    private static bool IsComplete(MainApiUser user) =>
        !string.IsNullOrWhiteSpace(user.UserGuid) && user is { DisplayName: not null, Stores: not null, Permissions: not null };

    private async Task<T> SendAsync<T>(
        Func<HttpRequestMessage> createRequest, TimeSpan timeout, CancellationToken cancellationToken)
        where T : class
    {
        using var limited = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limited.CancelAfter(timeout);
        try
        {
            using var request = createRequest();
            using var response = await httpClient.SendAsync(request, limited.Token);
            if (response.StatusCode != HttpStatusCode.OK)
            {
                // 401 / 403 说明我们自己的服务令牌被撤销或范围不对，不是员工的令牌有问题。正文可能带内部信息，不写进异常。
                throw new MainApiUnavailableException($"主后台返回 HTTP {(int)response.StatusCode}。")
                {
                    IsRejected = (int)response.StatusCode is >= 400 and < 500 and not (408 or 429),
                };
            }

            var envelope = await response.Content.ReadFromJsonAsync<Envelope<T>>(Json, limited.Token);
            return envelope is { Success: true, Data: { } data }
                ? data
                : throw new MainApiUnavailableException("主后台返回了失败结果或空数据。");
        }
        catch (Exception ex) when (
            ex is HttpRequestException or JsonException or NotSupportedException
            || (ex is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            throw new MainApiUnavailableException($"调用主后台失败：{ex.GetType().Name}。", ex);
        }
    }

    /// <summary>主后台的时间字段都是 UTC；万一没带时区标记，也按 UTC 读，不能按本机时区。</summary>
    private static DateTimeOffset ToUtc(DateTime value) =>
        new(value.Kind == DateTimeKind.Local ? value.ToUniversalTime() : DateTime.SpecifyKind(value, DateTimeKind.Utc));

    private sealed record Envelope<T>(bool Success, T? Data);

    private sealed record PushResponse(int DeviceCount);

    private sealed record UserLookupResponse(bool? IsEnabled, MainApiUser? User);

    private sealed record VerifyTokenResponse(
        bool IsValid, string? UserGuid, DateTime? ExpiresAtUtc, string? TokenKind, string? Reason);
}
