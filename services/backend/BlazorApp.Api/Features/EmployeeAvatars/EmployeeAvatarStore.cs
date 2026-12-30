using System.Net.Http.Headers;
using BlazorApp.Api.Services;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>头像照片的存放：私有对象，只能凭有时限的签名地址读。</summary>
public interface IEmployeeAvatarStore
{
    Task<bool> SaveAsync(string objectKey, byte[] jpeg, CancellationToken cancellationToken);

    Task<bool> DeleteAsync(string objectKey, CancellationToken cancellationToken);

    /// <summary>小图地址：同一天内给出的地址不变，手机才能用缓存，不必每次打开列表都重新下载。</summary>
    string GetThumbUrl(string objectKey);

    /// <summary>半身大图地址：10 分钟有效。</summary>
    string GetPhotoUrl(string objectKey);
}

internal sealed class CosEmployeeAvatarStore(
    TencentCloudUploadService storage, IHttpClientFactory clients, ILogger<CosEmployeeAvatarStore> logger) : IEmployeeAvatarStore
{
    internal const string HttpClientName = "employee-avatars";

    public async Task<bool> SaveAsync(string objectKey, byte[] jpeg, CancellationToken cancellationToken)
    {
        if (!storage.HasRequiredConfiguration())
        {
            return false;
        }

        // 明确写成私有并参与签名，不依赖存储桶的默认可见性。
        var headers = new Dictionary<string, string> { ["x-cos-acl"] = "private", ["Cache-Control"] = "private, max-age=86400" };
        var signature = storage.GetDirectUploadSignature(objectKey, "image/jpeg", 300, headers);
        using var request = new HttpRequestMessage(HttpMethod.Put, signature.Url) { Content = new ByteArrayContent(jpeg) };
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
        foreach (var header in headers)
        {
            request.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }

        try
        {
            using var client = clients.CreateClient(HttpClientName);
            using var response = await client.SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("头像照片保存失败: Status={Status}", (int)response.StatusCode);
            }

            return response.IsSuccessStatusCode;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            // 只记异常类型：异常内容可能带签名地址。
            logger.LogWarning("头像照片保存失败: {ErrorType}", ex.GetType().Name);
            return false;
        }
    }

    public async Task<bool> DeleteAsync(string objectKey, CancellationToken cancellationToken) =>
        (await storage.DeleteObjectAsync(objectKey, cancellationToken)).Success;

    public string GetThumbUrl(string objectKey) => storage.GetStableSignedDownloadUrl(objectKey, TimeSpan.FromDays(1));

    public string GetPhotoUrl(string objectKey) => storage.GetSignedDownload(objectKey, 600).Url;
}
