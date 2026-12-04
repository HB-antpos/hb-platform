using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>
/// 本地人脸特征库（人脸接收服务本机）的同步配置，解析自 <c>FaceMatch:Local:*</c>。
/// 两项都配对了才启用：接收服务的地址（<c>BaseUrl</c>）与签名密钥（<c>AdminKey</c>，与接收服务那边的 <c>FaceMatch:Local:AdminKey</c> 同值）。
/// ToString 被覆盖：密钥不能被日志解构带出。
/// </summary>
public sealed record FaceLocalLibrarySettings(bool Enabled, string? DisabledReason, Uri? BaseUri, string? AdminKey)
{
    public const string NotConfigured = "not-configured";
    public const string BaseUrlInvalid = "base-url-invalid";
    public const string AdminKeyInvalid = "admin-key-invalid";

    public override string ToString() => $"FaceLocalLibrarySettings {{ Enabled = {Enabled}, Reason = {DisabledReason}, *** }}";
}

public static partial class FaceLocalLibrarySettingsResolver
{
    [GeneratedRegex(@"^[\x21-\x7E]{32,256}\z", RegexOptions.CultureInvariant)]
    private static partial Regex AdminKeyPattern();

    /// <summary>
    /// 解析配置。地址与密钥都没配 = 没启用（不是错误）；只配了一半或写得不合格 = 关闭并给出原因。
    /// 地址必须是 https；只有同机 / 同一 Docker 网络里的服务名（主机名不含点）或本机回环地址才允许 http——
    /// 请求体里是名单与员工的参考照片，走公网时不能明文传。
    /// </summary>
    public static FaceLocalLibrarySettings Resolve(FaceMatchOptions options)
    {
        var baseUrl = options.Local.BaseUrl?.Trim();
        var adminKey = options.Local.AdminKey?.Trim();
        if (string.IsNullOrEmpty(baseUrl) && string.IsNullOrEmpty(adminKey))
        {
            return new FaceLocalLibrarySettings(false, FaceLocalLibrarySettings.NotConfigured, null, null);
        }

        if (string.IsNullOrEmpty(baseUrl)
            || !Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri)
            || !string.IsNullOrEmpty(uri.Query)
            || !string.IsNullOrEmpty(uri.Fragment)
            || !string.IsNullOrEmpty(uri.UserInfo)
            || !IsAllowedScheme(uri))
        {
            return new FaceLocalLibrarySettings(false, FaceLocalLibrarySettings.BaseUrlInvalid, null, null);
        }

        if (string.IsNullOrEmpty(adminKey) || !AdminKeyPattern().IsMatch(adminKey))
        {
            return new FaceLocalLibrarySettings(false, FaceLocalLibrarySettings.AdminKeyInvalid, null, null);
        }

        return new FaceLocalLibrarySettings(true, null, uri, adminKey);
    }

    private static bool IsAllowedScheme(Uri uri)
    {
        if (uri.Scheme == Uri.UriSchemeHttps)
        {
            return true;
        }

        return uri.Scheme == Uri.UriSchemeHttp && (uri.IsLoopback || !uri.Host.Contains('.', StringComparison.Ordinal));
    }
}

/// <summary>
/// 内部管理接口的请求签名（人脸接收服务 BlazorApp.FaceIngest/LocalEngine/FaceLibraryAdminEndpoints.cs 里有一份逐字相同的实现，
/// 两边的测试用同一组测试向量对照）。待签名串：<c>方法大写 \n 路径 \n 时间戳（Unix 秒）\n 请求体 SHA-256 的小写十六进制</c>；
/// 签名 = HMAC-SHA256(密钥, 待签名串) 的小写十六进制。路径是接收服务看到的路径（<c>/internal/face-library/...</c>），
/// 不含地址里可能带的前缀（Nginx 转发时会去掉），也不含查询串。
/// </summary>
public static class FaceLocalLibrarySignature
{
    public const string TimestampHeader = "X-HB-Timestamp";
    public const string ContentHashHeader = "X-HB-Content-SHA256";
    public const string SignatureHeader = "X-HB-Signature";

    public static string HashBody(ReadOnlySpan<byte> body) => Convert.ToHexStringLower(SHA256.HashData(body));

    public static string Compute(string key, string method, string path, long unixSeconds, string bodySha256Hex)
    {
        var canonical = string.Create(
            CultureInfo.InvariantCulture,
            $"{method.ToUpperInvariant()}\n{path}\n{unixSeconds}\n{bodySha256Hex}");
        return Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes(canonical)));
    }
}

/// <summary>本机库里的一个人：编号、同步标签、照片张数。</summary>
public sealed record FaceLocalLibraryPerson(string PersonId, string Tag, int Faces);

/// <summary>本机某个库的现状。<see cref="Synced"/> = 接收服务本次启动后已被核对过（没核对过的库不能用来比对）。</summary>
public sealed record FaceLocalLibraryListing(bool Exists, bool Synced, IReadOnlyList<FaceLocalLibraryPerson> Persons);

/// <summary>往本机库里放一个人的结果。<see cref="Stored"/> 为 false = 这组照片里一张可用的人脸都没有，本机没有存这个人。</summary>
public sealed record FaceLocalLibraryPutResult(bool Stored, int Faces, IReadOnlyList<int> RejectedPhotoIndexes);

/// <summary>
/// 调用本机库失败。只带分类码与 HTTP 状态，不带对端返回的正文、图片或密钥。
/// 常见码：<c>network</c>（连不上 / 超时）、<c>http-401</c>（密钥不一致或两台机器时钟偏差过大）、
/// <c>http-404</c>（接收服务没配密钥，接口未开启）、<c>http-503</c>（接收服务的本地引擎没启用）。
/// </summary>
public sealed class FaceLocalLibraryException(string code, int? statusCode = null, Exception? inner = null)
    : Exception($"Local face library call failed code={code}", inner)
{
    public string Code { get; } = code;
    public int? StatusCode { get; } = statusCode;
}

/// <summary>人脸接收服务「名单库 / 员工库内部管理接口」的客户端。</summary>
public interface IFaceLocalLibraryClient
{
    /// <summary>是否已配置（地址 + 密钥）。没配置时同步任务空转。</summary>
    bool IsConfigured { get; }

    Task<FaceLocalLibraryListing> ListAsync(string groupId, CancellationToken cancellationToken = default);

    /// <summary>用一组参考照片整体替换本机库里的这个人（没有就新建），并记下同步标签。</summary>
    Task<FaceLocalLibraryPutResult> PutPersonAsync(
        string groupId, string personId, string tag, IReadOnlyList<byte[]> images, CancellationToken cancellationToken = default);

    /// <summary>删掉本机库里的这个人；不存在视为成功。</summary>
    Task DeletePersonAsync(string groupId, string personId, CancellationToken cancellationToken = default);

    /// <summary>告诉接收服务「这个库已核对完」，从此可以用来比对。</summary>
    Task MarkSyncedAsync(string groupId, CancellationToken cancellationToken = default);
}

/// <summary>
/// <see cref="IFaceLocalLibraryClient"/> 的 HTTP 实现：每个请求带时间戳、请求体哈希与签名；不跟随重定向（在 Program.cs 登记）。
/// 日志与异常里不出现密钥、签名、图片与人员编号。
/// </summary>
public sealed class FaceLocalLibraryClient(
    IHttpClientFactory httpClientFactory,
    IFaceMatchSettingsProvider settingsProvider,
    TimeProvider timeProvider
) : IFaceLocalLibraryClient
{
    /// <summary>IHttpClientFactory 里的命名客户端。</summary>
    public const string HttpClientName = "face-match-local";

    /// <summary>
    /// 这个命名客户端的 HttpClient 默认日志类别（前缀匹配 .LogicalHandler / .ClientHandler）。Program.cs 把它过滤到 Warning：
    /// 默认按 Information 记下每个请求的完整地址，而同步请求的路径里带名单 / 员工的人员编号，核对又每分钟一轮。
    /// 请求失败由 <see cref="FaceLocalLibrarySync"/> 自己按 Warning / Error 记（不含人员编号），过滤后不丢排查信息。
    /// </summary>
    public const string HttpClientLogCategory = "System.Net.Http.HttpClient." + HttpClientName;

    /// <summary>放一个人要在对端逐张算特征（每张约半秒，最多 8 张），再加上传照片的时间，给足两分钟。</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromMinutes(2);

    private const int MaxResponseBytes = 4 * 1024 * 1024;

    private FaceLocalLibrarySettings Settings => FaceLocalLibrarySettingsResolver.Resolve(settingsProvider.Options);

    public bool IsConfigured => Settings.Enabled;

    public async Task<FaceLocalLibraryListing> ListAsync(string groupId, CancellationToken cancellationToken = default)
    {
        using var document = await SendAsync(HttpMethod.Get, GroupPath(groupId), null, [HttpStatusCode.OK], cancellationToken);
        var root = document!.RootElement;
        var persons = new List<FaceLocalLibraryPerson>();
        if (root.TryGetProperty("persons", out var array) && array.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in array.EnumerateArray())
            {
                var personId = item.TryGetProperty("personId", out var idElement) ? idElement.GetString() : null;
                if (string.IsNullOrEmpty(personId))
                {
                    continue;
                }

                persons.Add(new FaceLocalLibraryPerson(
                    personId,
                    item.TryGetProperty("tag", out var tagElement) ? tagElement.GetString() ?? string.Empty : string.Empty,
                    item.TryGetProperty("faces", out var facesElement) && facesElement.TryGetInt32(out var faces) ? faces : 0));
            }
        }

        return new FaceLocalLibraryListing(
            root.TryGetProperty("exists", out var exists) && exists.ValueKind == JsonValueKind.True,
            root.TryGetProperty("synced", out var synced) && synced.ValueKind == JsonValueKind.True,
            persons);
    }

    public async Task<FaceLocalLibraryPutResult> PutPersonAsync(
        string groupId, string personId, string tag, IReadOnlyList<byte[]> images, CancellationToken cancellationToken = default)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(new { tag, images = images.Select(Convert.ToBase64String) });
        using var document = await SendAsync(
            HttpMethod.Put,
            PersonPath(groupId, personId),
            body,
            [HttpStatusCode.OK, HttpStatusCode.UnprocessableEntity],
            cancellationToken);
        var root = document!.RootElement;
        var rejected = new List<int>();
        if (root.TryGetProperty("rejected", out var array) && array.ValueKind == JsonValueKind.Array)
        {
            rejected.AddRange(array.EnumerateArray().Where(static item => item.TryGetInt32(out _)).Select(static item => item.GetInt32()));
        }

        // 422 的响应里没有 faces 字段：这组照片一张可用的都没有，对端没有存这个人。
        var stored = root.TryGetProperty("faces", out var facesElement) && facesElement.TryGetInt32(out var faces) && faces > 0;
        return new FaceLocalLibraryPutResult(stored, stored ? facesElement.GetInt32() : 0, rejected);
    }

    public async Task DeletePersonAsync(string groupId, string personId, CancellationToken cancellationToken = default)
    {
        using var _ = await SendAsync(HttpMethod.Delete, PersonPath(groupId, personId), null, [HttpStatusCode.NoContent], cancellationToken);
    }

    public async Task MarkSyncedAsync(string groupId, CancellationToken cancellationToken = default)
    {
        using var _ = await SendAsync(HttpMethod.Post, GroupPath(groupId) + "/synced", null, [HttpStatusCode.NoContent], cancellationToken);
    }

    private static string GroupPath(string groupId) => "/internal/face-library/groups/" + Uri.EscapeDataString(groupId);

    private static string PersonPath(string groupId, string personId) => GroupPath(groupId) + "/persons/" + Uri.EscapeDataString(personId);

    private async Task<JsonDocument?> SendAsync(
        HttpMethod method, string path, byte[]? body, HttpStatusCode[] accepted, CancellationToken cancellationToken)
    {
        var settings = Settings;
        if (!settings.Enabled)
        {
            throw new FaceLocalLibraryException(settings.DisabledReason ?? FaceLocalLibrarySettings.NotConfigured);
        }

        body ??= [];
        var timestamp = timeProvider.GetUtcNow().ToUnixTimeSeconds();
        var bodyHash = FaceLocalLibrarySignature.HashBody(body);
        // 关键逻辑：签名用的是接收服务看到的路径（path），地址里的前缀（如 /face-ingest，Nginx 转发时去掉）不参与签名。
        using var request = new HttpRequestMessage(method, new Uri(settings.BaseUri!.AbsoluteUri.TrimEnd('/') + path));
        request.Headers.TryAddWithoutValidation(FaceLocalLibrarySignature.TimestampHeader, timestamp.ToString(CultureInfo.InvariantCulture));
        request.Headers.TryAddWithoutValidation(FaceLocalLibrarySignature.ContentHashHeader, bodyHash);
        request.Headers.TryAddWithoutValidation(
            FaceLocalLibrarySignature.SignatureHeader,
            FaceLocalLibrarySignature.Compute(settings.AdminKey!, method.Method, path, timestamp, bodyHash));
        if (body.Length > 0)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new("application/json");
        }

        try
        {
            var client = httpClientFactory.CreateClient(HttpClientName);
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (!accepted.Contains(response.StatusCode))
            {
                throw new FaceLocalLibraryException(
                    "http-" + ((int)response.StatusCode).ToString(CultureInfo.InvariantCulture), (int)response.StatusCode);
            }

            if (response.StatusCode == HttpStatusCode.NoContent)
            {
                return null;
            }

            var bytes = await response.Content.ReadAsByteArrayAsync(cancellationToken);
            if (bytes.Length > MaxResponseBytes)
            {
                throw new FaceLocalLibraryException("response-too-large", (int)response.StatusCode);
            }

            return JsonDocument.Parse(bytes);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or IOException)
        {
            // 连不上、超时、连接中断：只记分类，不带异常里可能含有的地址细节以外的任何内容。
            throw new FaceLocalLibraryException("network", null, ex);
        }
        catch (JsonException ex)
        {
            throw new FaceLocalLibraryException("bad-response", null, ex);
        }
    }
}
