using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.React.SupplierPreorders;

/// <summary>把一张图片写进 COS 商品图片桶（便于测试替换）。</summary>
public interface ISupplierPreorderImageStore
{
    bool IsConfigured { get; }

    /// <summary>成功返回公开地址，失败返回 (null, 原因)。</summary>
    Task<(string? Url, string? Error)> UploadAsync(string objectKey, byte[] content, string contentType, CancellationToken cancellationToken);
}

/// <summary>默认实现：TencentCloudUploadService 的商品图片桶（已开通数据万象，前端用 imageMogr2 取 WebP 缩略图）。</summary>
public sealed class SupplierPreorderCosImageStore : ISupplierPreorderImageStore
{
    private readonly TencentCloudUploadService _cos;

    public SupplierPreorderCosImageStore(TencentCloudUploadService cos)
    {
        _cos = cos;
    }

    public bool IsConfigured => _cos.HasImageBucketConfiguration();

    public async Task<(string? Url, string? Error)> UploadAsync(string objectKey, byte[] content, string contentType, CancellationToken cancellationToken)
    {
        var result = await _cos.UploadImageBucketBytesAsync(objectKey, contentType, content, cancellationToken);
        return result.Success && result.Data is not null ? (result.Data.DownloadUrl, null) : (null, result.Message ?? "上传失败");
    }
}

/// <summary>
/// 新品图片转存 COS（方案 3.2）：原表图片地址（如 unclebills.hosted-by-files.com，单张约 700KB）可能很大、防盗链或过期失效，
/// 后台逐条下载（复用 ProductImageFetcher：只连公网地址、限 10MB、防解压炸弹，统一转成长边 ≤ 1568 的 JPEG），
/// 存进商品图片桶；页面缩略图由 COS 数据万象按需生成 WebP。
/// - 有我方商品图（匹配到的商品 ProductImage 是 http 地址）的不转存，记 Skipped；
/// - 同一个原图地址只下载一次：先找已经转存过的同地址商品直接复用；对象名按地址哈希，重复上传也只是覆盖同一个对象；
/// - 失败记 Failed 与原因，最多尝试 3 次，每次间隔至少 1 小时；管理端可以「重试失败」把次数清零；
/// - 没有图片地址、图直接贴在原表里的（Brazco、Dats），从建表时存下的原表按行号取图，取不到记 NoImage。
/// </summary>
public sealed class SupplierPreorderImageCopyService
{
    internal const int MaxAttempts = 3;
    internal static readonly TimeSpan RetryAfter = TimeSpan.FromHours(1);
    private const int BatchSize = 30;
    private const string ObjectKeyPrefix = "supplier-preorder";

    private readonly ISqlSugarClient _db;
    private readonly IProductImageFetcher _fetcher;
    private readonly ISupplierPreorderImageStore _store;
    private readonly ILogger _logger;
    private readonly TimeProvider _timeProvider;

    public SupplierPreorderImageCopyService(ISqlSugarClient db, IProductImageFetcher fetcher, ISupplierPreorderImageStore store, ILogger logger, TimeProvider? timeProvider = null)
    {
        _db = db;
        _fetcher = fetcher;
        _store = store;
        _logger = logger;
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    private DateTime NowUtc => _timeProvider.GetUtcNow().UtcDateTime;

    /// <summary>对象名：supplier-preorder/{供应商}/{原图地址 SHA-256 前 24 位}.jpg —— 同一地址永远是同一个对象。</summary>
    public static string BuildObjectKey(string localSupplierCode, string sourceUrl)
    {
        var supplier = new string((localSupplierCode ?? string.Empty).Trim().Where(char.IsLetterOrDigit).ToArray());
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sourceUrl.Trim()))).ToLowerInvariant()[..24];
        return $"{ObjectKeyPrefix}/{(supplier.Length == 0 ? "unknown" : supplier)}/{hash}.jpg";
    }

    /// <summary>这一行现在要不要处理：有原图地址、没转存过、不是已跳过，失败的未满 3 次且距上次至少 1 小时。</summary>
    public static bool IsDue(SupplierPreorderFormItem item, DateTime nowUtc, DateTime? lastAttemptUtc)
    {
        if (!item.IsActive || string.IsNullOrWhiteSpace(item.ImageSourceUrl) || !string.IsNullOrEmpty(item.ImageCosUrl))
        {
            return false;
        }

        return IsAttemptDue(item, nowUtc, lastAttemptUtc);
    }

    private static bool IsAttemptDue(SupplierPreorderFormItem item, DateTime nowUtc, DateTime? lastAttemptUtc) => item.ImageCopyStatus switch
    {
        null => true,
        SupplierPreorderImageCopyStatuses.Failed => item.ImageCopyAttempts < MaxAttempts
                                                    && (lastAttemptUtc is null || nowUtc - lastAttemptUtc.Value >= RetryAfter),
        _ => false,
    };

    private static bool IsHttpImage(string? image) =>
        !string.IsNullOrWhiteSpace(image)
        && (image.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || image.StartsWith("https://", StringComparison.OrdinalIgnoreCase));

    /// <summary>后台任务入口：处理一批，返回处理了几行（0 表示没有待办，可以歇一会儿）。</summary>
    public async Task<int> RunBatchAsync(CancellationToken cancellationToken)
    {
        if (!_store.IsConfigured || !_db.DbMaintenance.IsAnyTable("SupplierPreorderFormItem", false))
        {
            return 0;
        }

        var now = NowUtc;
        var liveForms = await _db.Queryable<SupplierPreorderForm>()
            .Where(f => !f.IsDeleted)
            .Select(f => new { f.FormGuid, f.LocalSupplierCode, f.SourceFileGuid })
            .ToListAsync();
        if (liveForms.Count == 0)
        {
            return 0;
        }

        var supplierByForm = liveForms.ToDictionary(f => f.FormGuid, f => f.LocalSupplierCode, StringComparer.OrdinalIgnoreCase);
        var formGuids = liveForms.Select(f => f.FormGuid).ToList();
        // 只取候选（失败的按上次尝试时间在内存里再筛）；ImageCopiedAtUtc 对失败行记的是最近一次尝试时间
        var candidates = await _db.Queryable<SupplierPreorderFormItem>()
            .Where(i => formGuids.Contains(i.FormGuid) && i.IsActive && i.ImageSourceUrl != null && i.ImageSourceUrl != ""
                        && i.ImageCosUrl == null
                        && (i.ImageCopyStatus == null || (i.ImageCopyStatus == SupplierPreorderImageCopyStatuses.Failed && i.ImageCopyAttempts < MaxAttempts)))
            .OrderBy(i => i.FormGuid)
            .OrderBy(i => i.SortOrder)
            .Take(BatchSize * 4)
            .ToListAsync();
        var due = candidates.Where(i => IsDue(i, now, i.ImageCopiedAtUtc)).Take(BatchSize).ToList();
        if (due.Count == 0)
        {
            // 有图片地址的都处理完了，再处理图嵌在原表里的
            var sourceFiles = liveForms.Where(f => !string.IsNullOrEmpty(f.SourceFileGuid))
                .ToDictionary(f => f.FormGuid, f => f.SourceFileGuid!, StringComparer.OrdinalIgnoreCase);
            return await CopyEmbeddedAsync(sourceFiles, now, cancellationToken);
        }

        // 有我方商品图的不转存
        var ownImageCodes = await LoadCodesWithOwnImageAsync(due);
        foreach (var item in due)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (ownImageCodes.Contains(item.MatchedProductCode ?? string.Empty))
            {
                MarkSkipped(item);
            }
            else
            {
                await CopyOneAsync(item, supplierByForm.GetValueOrDefault(item.FormGuid) ?? string.Empty, cancellationToken);
            }

            await SaveAsync(item);
        }

        return due.Count;
    }

    /// <summary>匹配到的我方商品里，已经有商品图的那些。</summary>
    private async Task<HashSet<string>> LoadCodesWithOwnImageAsync(List<SupplierPreorderFormItem> items)
    {
        var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var matchedCodes = items.Select(i => i.MatchedProductCode).Where(c => !string.IsNullOrWhiteSpace(c)).Cast<string>().Distinct().ToList();
        // 分批查，避开 SQL Server 2100 参数上限
        foreach (var chunk in matchedCodes.Chunk(500))
        {
            var codes = chunk.ToList();
            var products = await _db.Queryable<Product>()
                .Where(p => codes.Contains(p.ProductCode!))
                .Select(p => new { p.ProductCode, p.ProductImage })
                .ToListAsync();
            result.UnionWith(products.Where(p => p.ProductCode is not null && IsHttpImage(p.ProductImage)).Select(p => p.ProductCode!));
        }

        return result;
    }

    /// <summary>
    /// 图嵌在原表里的：一次处理一整张订单表，因为原表可能十几 MB，按 30 行一批就要反复整份读出来解析。
    /// 每行处理完就存，中途重启下次从没处理的行接着来。
    /// </summary>
    private async Task<int> CopyEmbeddedAsync(Dictionary<string, string> sourceFiles, DateTime now, CancellationToken cancellationToken)
    {
        var formGuids = sourceFiles.Keys.ToList();
        var candidates = await _db.Queryable<SupplierPreorderFormItem>()
            .Where(i => formGuids.Contains(i.FormGuid) && i.IsActive && i.SourceRowNo > 0 && (i.ImageSourceUrl == null || i.ImageSourceUrl == "")
                        && (i.ImageCopyStatus == null || (i.ImageCopyStatus == SupplierPreorderImageCopyStatuses.Failed && i.ImageCopyAttempts < MaxAttempts)))
            .OrderBy(i => i.FormGuid)
            .OrderBy(i => i.SortOrder)
            .ToListAsync();
        var due = candidates.Where(i => IsAttemptDue(i, now, i.ImageCopiedAtUtc)).GroupBy(i => i.FormGuid).FirstOrDefault()?.ToList();
        if (due is null)
        {
            return 0;
        }

        var formGuid = due[0].FormGuid;
        var sourceFileGuid = sourceFiles[formGuid];
        var form = await _db.Queryable<SupplierPreorderForm>().FirstAsync(f => f.FormGuid == formGuid);
        SupplierPreorderEmbeddedImages images;
        try
        {
            images = await OpenSourceImagesAsync(form);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "供应商预订单原表图片读取失败：{FormGuid}", formGuid);
            foreach (var item in due)
            {
                item.ImageCopyAttempts++;
                item.ImageCopiedAtUtc = now;
                MarkFailed(item, "原表里的图片读取失败");
                await SaveAsync(item);
            }

            return due.Count;
        }

        using (images)
        {
            var ownImageCodes = await LoadCodesWithOwnImageAsync(due);
            var uploaded = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var item in due)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (ownImageCodes.Contains(item.MatchedProductCode ?? string.Empty))
                {
                    MarkSkipped(item);
                }
                else if (images.Rows.Contains(item.SourceRowNo))
                {
                    await AttemptAsync(item, () => UploadEmbeddedAsync(images, item, form.LocalSupplierCode, uploaded, cancellationToken), cancellationToken);
                }
                else if (images.Columns.Count == 0 && !string.IsNullOrEmpty(item.ImageCosUrl))
                {
                    // 修订版整份都没有图（常见于删图缩小文件）：继续用上一版的图
                    item.ImageCopyStatus = SupplierPreorderImageCopyStatuses.Done;
                    item.ImageCopyError = null;
                }
                else
                {
                    // 表里有图、只是这一行没有：旧图可能是上次选错「图片」列取来的，不能留
                    item.ImageCosUrl = null;
                    item.ImageCopyStatus = SupplierPreorderImageCopyStatuses.NoImage;
                    item.ImageCopyError = null;
                }

                // 一整张表要处理几分钟，中途可能上传了修订版：手里的行号和图都是旧表的，不能再存，下一轮按新表取
                if (!await _db.Queryable<SupplierPreorderForm>().AnyAsync(f => f.FormGuid == formGuid && f.SourceFileGuid == sourceFileGuid))
                {
                    break;
                }

                await SaveAsync(item);
            }
        }

        return due.Count;
    }

    private async Task<SupplierPreorderEmbeddedImages> OpenSourceImagesAsync(SupplierPreorderForm form)
    {
        var stored = SupplierPreorderService.ReadStoredMapping(form.ColumnMappingJson);
        var file = await _db.Queryable<SupplierPreorderSourceFile>().FirstAsync(f => f.FileGuid == form.SourceFileGuid);
        return file is null || stored is null
            ? throw new InvalidDataException("原表文件或列映射已丢失")
            : SupplierPreorderEmbeddedImages.Open(file.Content, stored.SheetName, stored.HeaderRowNo, stored.Mapping.Image);
    }

    /// <summary>对象名按图片内容哈希：几行共用一张图只传一次，修订版没换图的也不用重传。</summary>
    private async Task<(string? Url, string? Error)> UploadEmbeddedAsync(
        SupplierPreorderEmbeddedImages images, SupplierPreorderFormItem item, string localSupplierCode, Dictionary<string, string> uploaded, CancellationToken cancellationToken)
    {
        var jpeg = images.RenderJpeg(item.SourceRowNo)!;
        var objectKey = BuildObjectKey(localSupplierCode, $"embedded:{Convert.ToHexString(SHA256.HashData(jpeg))}");
        if (item.ImageCosUrl?.EndsWith("/" + objectKey, StringComparison.Ordinal) == true)
        {
            return (item.ImageCosUrl, null);
        }

        if (uploaded.TryGetValue(objectKey, out var existing))
        {
            return (existing, null);
        }

        var (url, error) = await _store.UploadAsync(objectKey, jpeg, "image/jpeg", cancellationToken);
        if (url is not null)
        {
            uploaded[objectKey] = url;
        }

        return (url, error);
    }

    private async Task CopyOneAsync(SupplierPreorderFormItem item, string localSupplierCode, CancellationToken cancellationToken)
    {
        var source = item.ImageSourceUrl!.Trim();
        // 同一原图地址别的行（往年订单表、同表重复行）已转存过：直接复用，不再下载
        var existing = await _db.Queryable<SupplierPreorderFormItem>()
            .Where(i => i.ImageSourceUrl == source && i.ImageCosUrl != null && i.ImageCopyStatus == SupplierPreorderImageCopyStatuses.Done)
            .Select(i => i.ImageCosUrl)
            .FirstAsync();
        if (!string.IsNullOrEmpty(existing))
        {
            MarkDone(item, existing, NowUtc);
            return;
        }

        await AttemptAsync(item, async () =>
        {
            var image = await _fetcher.FetchAsync(source, cancellationToken);
            return await _store.UploadAsync(BuildObjectKey(localSupplierCode, source), image.Data, image.MediaType, cancellationToken);
        }, cancellationToken);
    }

    /// <summary>记一次尝试：取图上传成功就写 COS 地址，失败写原因。</summary>
    private async Task AttemptAsync(SupplierPreorderFormItem item, Func<Task<(string? Url, string? Error)>> copy, CancellationToken cancellationToken)
    {
        var now = NowUtc;
        item.ImageCopyAttempts++;
        item.ImageCopiedAtUtc = now;
        try
        {
            var (url, error) = await copy();
            if (url is null)
            {
                MarkFailed(item, error ?? "上传失败");
            }
            else
            {
                MarkDone(item, url, now);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (ProductImageFetchException ex)
        {
            MarkFailed(item, ex.Message);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "供应商预订单图片转存失败：{ItemGuid} {Url}", item.ItemGuid, item.ImageSourceUrl);
            MarkFailed(item, "下载或上传出错");
        }
    }

    private static void MarkSkipped(SupplierPreorderFormItem item)
    {
        item.ImageCopyStatus = SupplierPreorderImageCopyStatuses.Skipped;
        item.ImageCopyError = null;
    }

    private static void MarkDone(SupplierPreorderFormItem item, string url, DateTime now)
    {
        item.ImageCosUrl = url;
        item.ImageCopyStatus = SupplierPreorderImageCopyStatuses.Done;
        item.ImageCopyError = null;
        item.ImageCopiedAtUtc = now;
    }

    private static void MarkFailed(SupplierPreorderFormItem item, string error)
    {
        item.ImageCopyStatus = SupplierPreorderImageCopyStatuses.Failed;
        item.ImageCopyError = error.Length > 300 ? error[..300] : error;
    }

    private Task<int> SaveAsync(SupplierPreorderFormItem item) =>
        _db.Updateable(item)
            .UpdateColumns(i => new { i.ImageCosUrl, i.ImageCopyStatus, i.ImageCopyAttempts, i.ImageCopyError, i.ImageCopiedAtUtc })
            .ExecuteCommandAsync();
}
