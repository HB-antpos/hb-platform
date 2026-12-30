using System.Text.RegularExpressions;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;

namespace BlazorApp.Api.Services.Planogram;

/// <summary>
/// 陈列专用图的存放：商品原图实在没法裁（没有包装正面、打不开）时，另传一张只给陈列图用的照片。
/// 存到商品图片桶的专用目录 <c>planogram/display/{年}/{随机编号}</c>，路径完全由服务端生成，页面不能指定。
/// 不能复用现有的两个上传接口：<c>batch-presigned-urls</c> 存成 <c>YW200/{文件名}.jpg</c>，文件名是货号时会直接盖掉商品原图；
/// <c>direct-upload-signature</c> 允许页面自己指定路径，而且写的是主桶。
/// 每次上传都是新地址，旧文件不删：已发布的版本还要用当时那张图。
/// </summary>
public sealed partial class PlanogramDisplayImageService(TencentCloudUploadService uploads, TimeProvider? timeProvider = null)
{
    internal const string Directory = "planogram/display/";
    internal const long MaxFileSize = 8L * 1024 * 1024;

    // 签名只够传完这一张：弹窗里选好文件就上传，10 分钟足够慢网重试。
    private const long SignatureSeconds = 600;

    private static readonly Dictionary<string, string> Extensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ["image/jpeg"] = ".jpg",
        ["image/png"] = ".png",
        ["image/webp"] = ".webp",
    };

    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;

    public ApiResponse<PlanogramImageUploadSignatureDto> CreateUploadSignature(PlanogramImageUploadRequest request)
    {
        var errors = new PlanogramFieldErrors();
        var contentType = request.ContentType?.Trim() ?? string.Empty;
        if (!Extensions.TryGetValue(contentType, out var extension))
        {
            errors.Add("contentType", "只能上传 JPG、PNG 或 WebP 图片");
        }

        if (request.FileSize is <= 0 or > MaxFileSize)
        {
            errors.Add("fileSize", $"图片大小必须在 {MaxFileSize / 1024 / 1024} MB 以内");
        }

        if (errors.Any)
        {
            return errors.ToFailure<PlanogramImageUploadSignatureDto>();
        }

        if (uploads.ImageBucketBaseUrl is not { } baseUrl)
        {
            return ApiResponse<PlanogramImageUploadSignatureDto>.Error("腾讯云图片桶配置不完整", "COS_NOT_CONFIGURED");
        }

        var objectKey = $"{Directory}{_time.GetUtcNow():yyyy}/{UuidHelper.GenerateUuid7()}{extension}";
        var signature = uploads.GetImageBucketUploadSignature(objectKey, contentType.ToLowerInvariant(), SignatureSeconds);
        return ApiResponse<PlanogramImageUploadSignatureDto>.OK(new PlanogramImageUploadSignatureDto
        {
            UploadUrl = signature.Url,
            ImageUrl = baseUrl + objectKey,
            Headers = signature.Headers,
        });
    }

    /// <summary>是不是这里签发过的那种地址：图片桶 + 专用目录 + 年份 + 随机编号。带查询串、换目录、换桶的都不算。</summary>
    public bool IsDisplayImageUrl(string url) =>
        uploads.ImageBucketBaseUrl is { } baseUrl
        && url.StartsWith(baseUrl + Directory, StringComparison.Ordinal)
        && DisplayImagePath().IsMatch(url[(baseUrl.Length + Directory.Length)..]);

    [GeneratedRegex(@"\A[0-9]{4}/[0-9a-fA-F-]{32,36}\.(jpg|png|webp)\z", RegexOptions.CultureInvariant)]
    private static partial Regex DisplayImagePath();
}
