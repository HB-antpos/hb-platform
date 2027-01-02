using System.Net.Http.Headers;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Helper;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>盘点「待认领」和自用损耗的照片放在哪：私有对象，只能凭有时限的签名地址看。</summary>
public interface IStoreStockPhotoStore
{
    /// <returns>false = 没存上（没配置，或对象存储不通）。</returns>
    Task<bool> SaveAsync(string objectKey, byte[] jpeg, CancellationToken cancellationToken);

    string GetUrl(string objectKey);
}

/// <param name="PhotoKey">登记时原样带回来。</param>
/// <param name="PhotoUrl">看图的地址，一两天内有效。</param>
public sealed record StockPhotoDto(string PhotoKey, string PhotoUrl);

public interface IStoreStockPhotoService
{
    /// <summary>先传照片、拿到编号，再随登记或待认领一起提交。能盘点或能登记自用损耗的人才能传。</summary>
    Task<StoreInventoryResult<StockPhotoDto>> UploadAsync(
        StoreInventoryOperator op, string? storeCode, byte[] content, CancellationToken cancellationToken);
}

internal static class StoreStockPhotoKeys
{
    private const string Prefix = "store-inventory/";
    private const int MaxLength = 200;

    /// <summary>一次登记最多几张。</summary>
    public const int MaxPerRecord = 3;

    public static string Create(string storeCode, DateTime localNow) =>
        $"{Prefix}{storeCode}/{localNow:yyyyMM}/{UuidHelper.GenerateUuid7()}.jpg";

    /// <summary>提交上来的编号只认这家店自己传的，免得拿别的对象的地址冒充。</summary>
    public static bool BelongsTo(string storeCode, string photoKey) =>
        photoKey.Length <= MaxLength
        && photoKey.StartsWith($"{Prefix}{storeCode}/", StringComparison.OrdinalIgnoreCase)
        && photoKey.EndsWith(".jpg", StringComparison.Ordinal)
        && photoKey.All(character => char.IsAsciiLetterOrDigit(character) || character is '/' or '-' or '_' or '.')
        && !photoKey.Contains("..", StringComparison.Ordinal);
}

internal sealed class StoreStockPhotoService(Data.SqlSugarContext context, IStoreStockPhotoStore store, TimeProvider timeProvider)
    : IStoreStockPhotoService
{
    public const int MaxUploadBytes = 8 * 1024 * 1024;
    private const int MaxSourceEdge = 12_000;
    private const long MaxSourcePixels = 60_000_000;
    private const int SavedEdge = 1600;

    public async Task<StoreInventoryResult<StockPhotoDto>> UploadAsync(
        StoreInventoryOperator op, string? storeCode, byte[] content, CancellationToken cancellationToken)
    {
        var (scope, error) = await StoreInventoryScope.ResolveAsync(context.Db, op, storeCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<StockPhotoDto>.Fail(error!);
        }
        if (!scope.Store.CanCount && !scope.Store.CanAdjust)
        {
            return StoreInventoryResult<StockPhotoDto>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能在这家店传照片");
        }
        if (Normalize(content) is not { } jpeg)
        {
            return StoreInventoryResult<StockPhotoDto>.Fail(400, StoreInventoryErrorCodes.PhotoInvalid, "照片打不开，请重拍");
        }
        var key = StoreStockPhotoKeys.Create(scope.StoreCode, scope.LocalNow);
        return await store.SaveAsync(key, jpeg, cancellationToken)
            ? StoreInventoryResult<StockPhotoDto>.Ok(new StockPhotoDto(key, store.GetUrl(key)))
            : StoreInventoryResult<StockPhotoDto>.Fail(503, StoreInventoryErrorCodes.PhotoStorageFailed, "照片没有存上，请稍后再试");
    }

    /// <summary>转正、缩小、重新编码。重新编码顺带去掉手机写在照片里的拍摄地点。打不开的返回空。</summary>
    internal static byte[]? Normalize(byte[] content)
    {
        try
        {
            // 先只看文件头：几百 KB 的文件也可能声明极大的尺寸，超过上限的不解码。
            if (content.Length == 0
                || UntrustedImage.Identify(content) is not { } info
                || Math.Max(info.Width, info.Height) > MaxSourceEdge
                || (long)info.Width * info.Height > MaxSourcePixels)
            {
                return null;
            }
            using var image = UntrustedImage.Load<Rgb24>(content);
            image.Mutate(static picture => picture.AutoOrient());
            if (Math.Max(image.Width, image.Height) > SavedEdge)
            {
                image.Mutate(static picture => picture.Resize(new ResizeOptions
                {
                    Mode = ResizeMode.Max,
                    Size = new Size(SavedEdge, SavedEdge),
                }));
            }
            image.Metadata.ExifProfile = null;
            image.Metadata.IptcProfile = null;
            image.Metadata.XmpProfile = null;
            using var output = new MemoryStream();
            image.SaveAsJpeg(output, new JpegEncoder { Quality = 82 });
            return output.ToArray();
        }
        catch (Exception exception) when (exception is ImageFormatException or NotSupportedException)
        {
            return null;
        }
    }
}

internal sealed class CosStoreStockPhotoStore(
    TencentCloudUploadService storage, IHttpClientFactory clients, ILogger<CosStoreStockPhotoStore> logger) : IStoreStockPhotoStore
{
    internal const string HttpClientName = "store-stock-photos";
    private static readonly TimeSpan UrlWindow = TimeSpan.FromDays(1);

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
                logger.LogWarning("库存照片保存失败: Status={Status}", (int)response.StatusCode);
            }
            return response.IsSuccessStatusCode;
        }
        catch (Exception exception) when (exception is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            // 只记异常类型：异常内容可能带签名地址。
            logger.LogWarning("库存照片保存失败: {ErrorType}", exception.GetType().Name);
            return false;
        }
    }

    /// <summary>同一天里地址不变，手机和浏览器才缓存得住。</summary>
    public string GetUrl(string objectKey) => storage.GetStableSignedDownloadUrl(objectKey, UrlWindow);
}
