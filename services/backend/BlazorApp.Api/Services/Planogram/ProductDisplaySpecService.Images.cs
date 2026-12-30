using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Api.Models.Planogram;
using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Api.Services.Planogram;

/// <summary>
/// 商品陈列参数里的图片设置（方案 docs/plans/2026-12-25-planogram-display-batch1-plan.md 第 4 节）：陈列专用图、裁剪框、校对状态。
/// 与尺寸等参数同一行，但各写各的列：保存尺寸不会冲掉刚确认的裁剪框，确认裁剪框也不会把尺寸写回旧值。
/// 这里只把人工确认过的框记进数据库，不向存储桶写任何东西；裁剪在取图时由存储桶临时完成。
/// 同一个商品可以在校对页、设计器、同系列弹窗里改，也可能两个人同时在校对，所以保存时要带读取时的版本标记，对不上就不保存。
/// </summary>
public sealed partial class ProductDisplaySpecService
{
    /// <summary>一次批量保存最多的商品数。</summary>
    internal const int MaxImageBatchItems = 500;

    private const int MaxImageUrlLength = 500;
    private const int MaxImageCropJsonLength = 2000;
    private const int MaxImageNoteLength = 200;
    private const int MaxImagePixels = 30_000;

    // 框的坐标由浏览器算，可能有极小的越界；在这个误差内收回到图片范围里，再大就是框画错了。
    private const double CropTolerance = 1e-4;

    // 裁剪框至少 8 × 8 像素：再小取不出能看的图，多半是误点了一下。
    private const double MinCropPixels = 8;

    // 存库的 JSON：空字段不写，中文和 & 不转义（列长有限，转义后一个汉字占 6 个字符）。它只会被本服务解析，不会直接输出到网页。
    private static readonly JsonSerializerOptions CropJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public async Task<ApiResponse<ProductSpecListItemDto>> SaveImageAsync(
        string productCode, ProductImageSettingsDto input, string actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var code = (productCode ?? string.Empty).Trim();
        var errors = new PlanogramFieldErrors();
        var stale = false;
        var affected = 0;

        // 判定顺序：没有参数行 → 别处刚改过 → 内容不合法 → 写入。
        await _db.Ado.BeginTranAsync();
        try
        {
            var existing = await LockedSpecs().FirstAsync(spec => spec.ProductCode == code);
            stale = existing is not null && !ImageRevisionMatches(input.ImageRevision, existing);
            if (existing is not null && !stale)
            {
                var cropJson = ValidateImageSettings(input.ImageStatus, input.ImageCrop, string.Empty, string.Empty, errors);
                var displayImageUrl = ValidateDisplayImageUrl(input.DisplayImageUrl, existing.DisplayImageUrl, errors);
                if (!errors.Any)
                {
                    existing.DisplayImageUrl = displayImageUrl;
                    existing.ImageCropJson = cropJson;
                    existing.ImageStatus = (byte)input.ImageStatus;
                    existing.UpdatedAt = _time.GetUtcNow().UtcDateTime;
                    existing.UpdatedBy = actor;
                    affected = await _db.Updateable(existing)
                        .UpdateColumns(spec => new { spec.DisplayImageUrl, spec.ImageCropJson, spec.ImageStatus, spec.UpdatedAt, spec.UpdatedBy })
                        .ExecuteCommandAsync();
                }
            }

            if (affected == 0)
            {
                await TryRollbackAsync();
            }
            else
            {
                await _db.Ado.CommitTranAsync();
            }
        }
        catch
        {
            await TryRollbackAsync();
            throw;
        }

        if (stale)
        {
            return await ImageStaleFailureAsync<ProductSpecListItemDto>(
                new[] { code }, "这个商品的图片刚在别处改过，没有保存，请看过最新的内容再确认");
        }

        if (errors.Any)
        {
            return errors.ToFailure<ProductSpecListItemDto>();
        }

        // 本来就没有参数行，或者一行都没写进去：都不能当成保存成功。
        if (affected == 0)
        {
            return SpecMissingFailure<ProductSpecListItemDto>();
        }

        // 方案里的商品可能已停用，设计器里照样能打开裁剪弹窗，所以这里不要求商品启用。
        var rows = await GetRowsByCodesAsync(new[] { code });
        return rows.Count == 0
            ? ApiResponse<ProductSpecListItemDto>.Error("商品不存在", PlanogramErrorCodes.NotFound)
            : ApiResponse<ProductSpecListItemDto>.OK(rows[0], "已保存");
    }

    public async Task<ApiResponse<ProductImageBatchResultDto>> BatchSaveImagesAsync(
        ProductImageBatchRequest request, string actor, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var items = request?.Items ?? new List<ProductImageBatchItemDto>();
        if (items.Count == 0)
        {
            return ApiResponse<ProductImageBatchResultDto>.Error("没有要保存的商品", PlanogramErrorCodes.BatchEmpty);
        }

        if (items.Count > MaxImageBatchItems)
        {
            return ApiResponse<ProductImageBatchResultDto>.Error(
                $"一次最多保存 {MaxImageBatchItems} 个商品的图片设置，现在有 {items.Count} 个",
                PlanogramErrorCodes.BatchTooMany,
                new PlanogramBatchLimitDetails(items.Count, MaxImageBatchItems));
        }

        // 1) 每一项都先校验完，一次报出全部问题；有一项不合法就整批不保存。
        var errors = new PlanogramFieldErrors();
        // 数据库比较商品编号不分大小写，这里用同样的规则，否则大小写不同的写法查得到、对不上。
        var prepared = new Dictionary<string, (string? CropJson, byte Status, string? Revision)>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < items.Count; i++)
        {
            var item = items[i];
            var code = item?.ProductCode?.Trim() ?? string.Empty;
            var field = $"items[{i}].";
            if (code.Length == 0)
            {
                errors.Add(field + "productCode", $"第 {i + 1} 项没有商品编号");
                continue;
            }

            var cropJson = ValidateImageSettings(item!.ImageStatus, item.ImageCrop, field, $"{code}：", errors);
            if (!prepared.TryAdd(code, (cropJson, (byte)Math.Clamp(item.ImageStatus, 0, 255), item.ImageRevision)))
            {
                errors.Add(field + "productCode", $"{code} 重复出现");
            }
        }

        if (errors.Any)
        {
            return errors.ToFailure<ProductImageBatchResultDto>();
        }

        // 2) 一个事务里核对并写完：有商品没有参数行，或有一个的图片刚在别处改过，就整批不写。
        var codes = prepared.Keys.ToList();
        List<ProductDisplaySpec> specs;
        List<string> stale;
        var affected = 0;
        await _db.Ado.BeginTranAsync();
        try
        {
            specs = await LockedSpecs().Where(spec => codes.Contains(spec.ProductCode)).ToListAsync();
            stale = specs
                .Where(spec => !ImageRevisionMatches(prepared[spec.ProductCode].Revision, spec))
                .Select(spec => spec.ProductCode)
                .ToList();
            if (specs.Count == codes.Count && stale.Count == 0)
            {
                var now = _time.GetUtcNow().UtcDateTime;
                foreach (var spec in specs)
                {
                    (spec.ImageCropJson, spec.ImageStatus, _) = prepared[spec.ProductCode];
                    spec.UpdatedAt = now;
                    spec.UpdatedBy = actor;
                }

                affected = await _db.Updateable(specs)
                    .UpdateColumns(spec => new { spec.ImageCropJson, spec.ImageStatus, spec.UpdatedAt, spec.UpdatedBy })
                    .PageSize(BatchWritePageSize)
                    .ExecuteCommandAsync();
            }

            if (affected < codes.Count)
            {
                await TryRollbackAsync();
            }
            else
            {
                await _db.Ado.CommitTranAsync();
            }
        }
        catch
        {
            await TryRollbackAsync();
            throw;
        }

        // 图片设置和尺寸存在同一行，没有尺寸也就谈不上按包装比例校对。
        if (specs.Count < codes.Count)
        {
            var found = specs.Select(spec => spec.ProductCode).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var missing = codes.Where(code => !found.Contains(code)).ToList();
            return ApiResponse<ProductImageBatchResultDto>.Error(
                $"{missing.Count} 个商品没有陈列参数，整批没有保存：{string.Join("、", missing.Take(10))}{(missing.Count > 10 ? " 等" : string.Empty)}",
                PlanogramErrorCodes.NotFound,
                missing);
        }

        if (stale.Count > 0)
        {
            return await ImageStaleFailureAsync<ProductImageBatchResultDto>(
                stale, $"有 {stale.Count} 个商品的图片刚在别处改过，整批没有保存，请看过最新的内容再确认");
        }

        if (affected < codes.Count)
        {
            return ApiResponse<ProductImageBatchResultDto>.Error(
                "有其他人同时修改了这些商品，整批没有保存，请刷新后重试", PlanogramErrorCodes.BatchConflict);
        }

        return ApiResponse<ProductImageBatchResultDto>.OK(
            new ProductImageBatchResultDto { Saved = specs.Count, Items = await GetRowsByCodesAsync(codes) },
            $"已保存 {specs.Count} 个商品");
    }

    private static ApiResponse<T> SpecMissingFailure<T>() =>
        ApiResponse<T>.Error("该商品还没有陈列参数，请先填写包装尺寸再校对图片", PlanogramErrorCodes.NotFound);

    /// <summary>
    /// 把这些商品现在的内容一并带回去，页面不用再查一次就能换掉旧的。
    /// 在事务结束之后才读：里面要联商品、分类等好几张表，不能让参数行一直锁着等。
    /// </summary>
    private async Task<ApiResponse<T>> ImageStaleFailureAsync<T>(IReadOnlyCollection<string> codes, string message) =>
        ApiResponse<T>.Error(message, PlanogramErrorCodes.ImageStale, await GetRowsByCodesAsync(codes));

    /// <summary>
    /// 加更新锁读参数行，只在事务里用：两个人同时保存时，后到的要等前一个写完才读得到，读到的是最新内容，才比得出「别处刚改过」。
    /// 不加锁的话两边会读到同一份旧内容，都以为没人改过，后写的悄悄盖掉先写的。
    /// </summary>
    private ISugarQueryable<ProductDisplaySpec> LockedSpecs() =>
        _db.Queryable<ProductDisplaySpec>().With(SqlWith.UpdLock);

    /// <summary>
    /// 图片设置的版本标记：状态、陈列专用图、裁剪框三样的指纹。
    /// 不用 UpdatedAt：别人改了包装尺寸也会让它变，不该因此拦住正在校对图片的人。
    /// </summary>
    internal static string ToImageRevision(ProductDisplaySpec spec)
    {
        var content = $"{spec.ImageStatus}\n{spec.DisplayImageUrl}\n{spec.ImageCropJson}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(content)), 0, 8).ToLowerInvariant();
    }

    private static bool ImageRevisionMatches(string? revision, ProductDisplaySpec spec) =>
        string.Equals(revision?.Trim(), ToImageRevision(spec), StringComparison.Ordinal);

    /// <summary>
    /// 校验状态和裁剪框，返回要存库的 JSON：待校对 → null；已确认 → 完整的框；需换图 → 图片地址、修改时间和原因。
    /// 系统建议的框不走这里：只有人点了确认才会来保存。
    /// </summary>
    private static string? ValidateImageSettings(
        int status, ProductImageCropDto? crop, string fieldPrefix, string messagePrefix, PlanogramFieldErrors errors)
    {
        void Fail(string field, string message) => errors.Add(fieldPrefix + field, messagePrefix + message);

        if (status is not (ProductImageStatus.Pending or ProductImageStatus.Confirmed or ProductImageStatus.NeedsReplacement))
        {
            Fail("imageStatus", "图片状态只能是 0（待校对）、1（已确认）或 2（需换图）");
            return null;
        }

        if (status == ProductImageStatus.Pending)
        {
            return null;
        }

        var url = crop?.SourceUrl?.Trim();
        var version = crop?.SourceVersion?.Trim();
        if (url is { Length: > MaxImageUrlLength })
        {
            Fail("imageCrop.sourceUrl", $"图片地址不能超过 {MaxImageUrlLength} 个字符");
            return null;
        }

        if (!string.IsNullOrEmpty(version) && (version.Length > 20 || !version.All(char.IsAsciiDigit)))
        {
            Fail("imageCrop.sourceVersion", "图片修改时间格式不对");
            return null;
        }

        var stored = new ProductImageCropDto
        {
            SourceUrl = string.IsNullOrEmpty(url) ? null : url,
            SourceVersion = string.IsNullOrEmpty(version) ? null : version,
        };

        if (status == ProductImageStatus.NeedsReplacement)
        {
            // 商品可能根本没有图，所以地址可以为空；以后补了图，地址对不上，就会回到待校对。
            var note = crop?.Note?.Trim();
            if (note is { Length: > MaxImageNoteLength })
            {
                Fail("imageCrop.note", $"需换图的原因不能超过 {MaxImageNoteLength} 个字符");
                return null;
            }

            stored.Note = string.IsNullOrEmpty(note) ? null : note;
        }
        else if (!FillConfirmedCrop(stored, crop, Fail))
        {
            return null;
        }

        var json = JsonSerializer.Serialize(stored, CropJsonOptions);
        if (json.Length > MaxImageCropJsonLength)
        {
            Fail("imageCrop", "裁剪信息太长，保存不下");
        }

        return json;
    }

    /// <summary>已确认的框：图片地址、像素宽高、位置大小缺一不可，且必须落在图片范围里。合法时把规整后的值填进 <paramref name="stored"/>。</summary>
    private static bool FillConfirmedCrop(ProductImageCropDto stored, ProductImageCropDto? crop, Action<string, string> fail)
    {
        if (crop is null || stored.SourceUrl is null)
        {
            fail("imageCrop.sourceUrl", "确认裁剪框时必须带上图片地址");
            return false;
        }

        if (crop.NaturalWidth is not (>= 1 and <= MaxImagePixels) || crop.NaturalHeight is not (>= 1 and <= MaxImagePixels))
        {
            fail("imageCrop.naturalWidth", "确认裁剪框时必须带上图片的像素宽高");
            return false;
        }

        if (crop.X is not { } x || crop.Y is not { } y || crop.Width is not { } width || crop.Height is not { } height
            || !double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(width) || !double.IsFinite(height)
            || x < -CropTolerance || y < -CropTolerance || width <= 0 || height <= 0
            || x + width > 1 + CropTolerance || y + height > 1 + CropTolerance)
        {
            fail("imageCrop", "裁剪框超出了图片范围");
            return false;
        }

        if (width * crop.NaturalWidth.Value < MinCropPixels || height * crop.NaturalHeight.Value < MinCropPixels)
        {
            fail("imageCrop", "裁剪框太小");
            return false;
        }

        if (crop.Rotation is not (0 or 90 or 180 or 270))
        {
            fail("imageCrop.rotation", "旋转角度只能是 0、90、180 或 270");
            return false;
        }

        // 6 位小数足够：最大 30000 像素的图上误差也不到 0.02 像素。
        stored.NaturalWidth = crop.NaturalWidth;
        stored.NaturalHeight = crop.NaturalHeight;
        stored.X = Math.Round(Math.Clamp(x, 0, 1), 6);
        stored.Y = Math.Round(Math.Clamp(y, 0, 1), 6);
        stored.Width = Math.Round(Math.Min(width, 1 - stored.X.Value), 6);
        stored.Height = Math.Round(Math.Min(height, 1 - stored.Y.Value), 6);
        stored.Rotation = crop.Rotation;
        return true;
    }

    /// <summary>
    /// 陈列专用图只接受上传签名接口给出的地址（图片桶的专用目录）。
    /// 否则任何地址都能填进来：别人的网站、商品原图的目录、主桶里的其他文件。没改动的旧值直接放行。
    /// </summary>
    private string? ValidateDisplayImageUrl(string? value, string? current, PlanogramFieldErrors errors)
    {
        var url = value?.Trim();
        if (string.IsNullOrEmpty(url))
        {
            return null;
        }

        if (!string.Equals(url, current, StringComparison.Ordinal) && _displayImages?.IsDisplayImageUrl(url) != true)
        {
            errors.Add("displayImageUrl", "陈列专用图只能用在这里上传的图片");
        }

        return url;
    }

    /// <summary>解析库里的裁剪框；内容坏了按没有框处理（前端会当成待校对），不让列表接口 500。</summary>
    internal static ProductImageCropDto? ParseImageCrop(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<ProductImageCropDto>(json, CropJsonOptions);
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
