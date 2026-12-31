using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Attachments;

/// <summary>存图片、语音和文件的地方。App 用预签名地址直接上传下载，文件不经过本服务。</summary>
public interface IChatObjectStore
{
    /// <summary>没配置时图片、语音和文件不可用，文字聊天不受影响。</summary>
    bool IsConfigured { get; }

    /// <summary>上传时必须带同样的 Content-Type，否则签名对不上。</summary>
    string CreateUploadUrl(string objectKey, string contentType, TimeSpan validFor);

    string CreateDownloadUrl(string objectKey, TimeSpan validFor);

    /// <summary>文件的字节数；文件不存在时返回 null。</summary>
    Task<long?> GetSizeAsync(string objectKey, CancellationToken cancellationToken);

    /// <summary>文件本来就不存在也算成功。</summary>
    Task DeleteAsync(string objectKey, CancellationToken cancellationToken);
}

/// <summary>对象存储连不上、超时或拒绝。消息里不带地址、密钥和签名。</summary>
public sealed class ObjectStoreException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>腾讯云 COS 私有桶。</summary>
internal sealed class CosObjectStore(HttpClient httpClient, IOptions<ChatOptions> options, TimeProvider timeProvider) : IChatObjectStore
{
    private readonly ChatOptions.StorageOptions _options = options.Value.Storage;

    public bool IsConfigured => _options.IsConfigured;

    private string Host => $"{_options.Bucket}.cos.{_options.Region}.myqcloud.com";

    public string CreateUploadUrl(string objectKey, string contentType, TimeSpan validFor) =>
        CreateUrl("put", objectKey, validFor, [("content-type", contentType), ("host", Host)]);

    public string CreateDownloadUrl(string objectKey, TimeSpan validFor) => CreateUrl("get", objectKey, validFor, [("host", Host)]);

    public async Task<long?> GetSizeAsync(string objectKey, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(HttpMethod.Head, objectKey, cancellationToken);
        return response.StatusCode switch
        {
            HttpStatusCode.NotFound => null,
            HttpStatusCode.OK => response.Content.Headers.ContentLength ?? throw new ObjectStoreException("对象存储没有返回文件大小。"),
            _ => throw new ObjectStoreException($"对象存储返回 HTTP {(int)response.StatusCode}。"),
        };
    }

    public async Task DeleteAsync(string objectKey, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(HttpMethod.Delete, objectKey, cancellationToken);
        if (!response.IsSuccessStatusCode && response.StatusCode != HttpStatusCode.NotFound)
        {
            throw new ObjectStoreException($"对象存储返回 HTTP {(int)response.StatusCode}。");
        }
    }

    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string objectKey, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, $"https://{Host}/{objectKey}");
        // 签名放请求头，不放地址里：地址容易被日志带出去。
        request.Headers.TryAddWithoutValidation(
            "Authorization", string.Join('&', Sign(method.Method, objectKey, TimeSpan.FromMinutes(5), [("host", Host)])
                .Select(part => $"{part.Key}={part.Value}")));
        try
        {
            return await httpClient.SendAsync(request, cancellationToken);
        }
        catch (Exception ex) when (
            ex is HttpRequestException || (ex is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            throw new ObjectStoreException($"连不上对象存储：{ex.GetType().Name}。", ex);
        }
    }

    private string CreateUrl(string method, string objectKey, TimeSpan validFor, (string Key, string Value)[] headers) =>
        $"https://{Host}/{objectKey}?" + string.Join('&', Sign(method, objectKey, validFor, headers)
            .Select(part => $"{part.Key}={Uri.EscapeDataString(part.Value)}"));

    /// <summary>COS XML API 签名，与主后台 TencentCloudUploadService 同一算法（COS 只支持 sha1）。</summary>
    /// <param name="headers">参与签名的请求头，键小写、按字母排好。</param>
    private (string Key, string Value)[] Sign(
        string method, string objectKey, TimeSpan validFor, (string Key, string Value)[] headers)
    {
        var now = timeProvider.GetUtcNow();
        var keyTime = string.Create(
            CultureInfo.InvariantCulture, $"{now.ToUnixTimeSeconds()};{(now + validFor).ToUnixTimeSeconds()}");
        var headerText = string.Join('&', headers.Select(header => $"{header.Key}={Uri.EscapeDataString(header.Value)}"));
        var httpString = $"{method.ToLowerInvariant()}\n/{objectKey}\n\n{headerText}\n";
        var stringToSign = $"sha1\n{keyTime}\n{Convert.ToHexStringLower(SHA1.HashData(Encoding.UTF8.GetBytes(httpString)))}\n";
        return
        [
            ("q-sign-algorithm", "sha1"),
            ("q-ak", _options.SecretId!),
            ("q-sign-time", keyTime),
            ("q-key-time", keyTime),
            ("q-header-list", string.Join(';', headers.Select(header => header.Key))),
            ("q-url-param-list", ""),
            ("q-signature", HmacSha1(HmacSha1(_options.SecretKey!, keyTime), stringToSign)),
        ];
    }

    private static string HmacSha1(string key, string text) =>
        Convert.ToHexStringLower(HMACSHA1.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes(text)));
}
