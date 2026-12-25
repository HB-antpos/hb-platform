using System.Reflection;
using System.Text.Json;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Models;
using BlazorApp.Api.Models.Planogram;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.Planogram;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 商品陈列图的图片设置（SQLite 临时库）：裁剪框、校对状态、陈列专用图，以及列表按图片状态 / 方案里用到的筛选。
/// 依据 docs/plans/2026-12-25-planogram-display-batch1-plan.md 第 3、4 节；商品与图片地址都是虚构的。
/// </summary>
public sealed class PlanogramImageTests : IDisposable
{
    private static readonly DateTime Now = new(2026, 12, 25, 3, 0, 0, DateTimeKind.Utc);
    private const string Actor = "carol";
    private const string BucketUrl = "https://image-bucket.cos.ap-shanghai.myqcloud.com/";
    private const string OriginalUrl = BucketUrl + "YW200/P100.jpg";

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"hb-planogram-image-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;
    private readonly PlanogramModelService _models;
    private readonly ProductDisplaySpecService _specs;
    private readonly PlanogramPlanService _plans;

    public PlanogramImageTests()
    {
        _db = CreateClient();
        _db.CodeFirst.InitTables(PlanogramBatchCatalog.SqliteTables);
        PlanogramBatchCatalog.Seed(_db);
        _models = new PlanogramModelService(_db, new FixedTime(Now));
        _specs = new ProductDisplaySpecService(_db, new FixedTime(Now), DisplayImages());
        _plans = new PlanogramPlanService(_db, new FixedTime(Now));
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    private SqlSugarClient CreateClient() => new(new ConnectionConfig
    {
        ConnectionString = $"Data Source={_dbPath}",
        DbType = DbType.Sqlite,
        IsAutoCloseConnection = true,
        InitKeyType = InitKeyType.Attribute,
    });

    private sealed class FixedTime(DateTime utcNow) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(utcNow, TimeSpan.Zero);
    }

    // ---------------------------------------------------------------- 辅助

    /// <summary>图片桶和主桶故意配成不同的名字和地域：写错桶时地址会直接露馅。</summary>
    internal static PlanogramDisplayImageService DisplayImages(string imageBucket = "image-bucket") =>
        new(new TencentCloudUploadService(
                Options.Create(new TencentCloudSettings
                {
                    SecretId = "secret-id",
                    SecretKey = "secret-key",
                    BucketName = "main-bucket",
                    Region = "ap-singapore",
                    ImageBucketName = imageBucket,
                    ImageRegion = "ap-shanghai",
                }),
                NullLogger<TencentCloudUploadService>.Instance,
                new HttpClient(),
                new FixedTime(Now)),
            new FixedTime(Now));

    internal static ProductImageCropDto Crop(
        string? url = OriginalUrl, string? version = "1758000000", double x = 0.25, double y = 0.1, double width = 0.2, double height = 0.7,
        int rotation = 0, int? naturalWidth = 500, int? naturalHeight = 500, string? note = null) => new()
    {
        SourceUrl = url, SourceVersion = version, NaturalWidth = naturalWidth, NaturalHeight = naturalHeight,
        X = x, Y = y, Width = width, Height = height, Rotation = rotation, Note = note,
    };

    private static ProductImageSettingsDto Confirmed(ProductImageCropDto? crop = null, string? displayImageUrl = null) => new()
    {
        ImageStatus = ProductImageStatus.Confirmed, ImageCrop = crop ?? Crop(), DisplayImageUrl = displayImageUrl,
    };

    private void SeedSpec(string code, Action<ProductDisplaySpec>? change = null)
    {
        var spec = PlanogramBatchCatalog.Spec(code);
        change?.Invoke(spec);
        _db.Insertable(spec).ExecuteCommand();
    }

    private ProductDisplaySpec LoadSpec(string code) => _db.Queryable<ProductDisplaySpec>().First(spec => spec.ProductCode == code);

    /// <summary>库里现在的图片版本标记，相当于页面刚刷新时拿到的；没有参数行时为空。</summary>
    private string? Revision(string code) => LoadSpec(code) is { } spec ? ProductDisplaySpecService.ToImageRevision(spec) : null;

    /// <summary>页面刚刷新过就保存：版本标记总是最新的。要测「别处刚改过」时直接调服务。</summary>
    private Task<ApiResponse<ProductSpecListItemDto>> SaveImage(string code, ProductImageSettingsDto input, ProductDisplaySpecService? service = null)
    {
        input.ImageRevision = Revision(code);
        return (service ?? _specs).SaveImageAsync(code, input, Actor, default);
    }

    private static string[] Fields(object? details) =>
        Assert.IsType<List<PlanogramFieldError>>(details).Select(error => error.Field).ToArray();

    // ---------------------------------------------------------------- 保存单个

    [Fact]
    public async Task 保存_已确认的裁剪框_整条往返一致_尺寸不动_审计写当前用户()
    {
        SeedSpec("P100");

        var saved = await SaveImage("P100", Confirmed(Crop(rotation: 90)));

        Assert.True(saved.Success, saved.Message);
        var spec = saved.Data!.Spec!;
        Assert.Equal(ProductImageStatus.Confirmed, spec.ImageStatus);
        Assert.Null(spec.DisplayImageUrl);
        Assert.Equal(
            (OriginalUrl, "1758000000", 500, 500, 0.25, 0.1, 0.2, 0.7, 90),
            (spec.ImageCrop!.SourceUrl, spec.ImageCrop.SourceVersion, spec.ImageCrop.NaturalWidth, spec.ImageCrop.NaturalHeight,
                spec.ImageCrop.X, spec.ImageCrop.Y, spec.ImageCrop.Width, spec.ImageCrop.Height, spec.ImageCrop.Rotation));
        Assert.Equal((120, 180, 30, 200), (spec.WidthMm, spec.HeightMm, spec.DepthMm, spec.UnitWeightG));
        Assert.Equal((Actor, Now), (saved.Data.UpdatedBy, saved.Data.UpdatedAt));

        // 重新读列表、读单个都是同一份内容。
        var listed = (await _specs.ListAsync(null, "set", 1, 20, default)).Data!.Items!.Single();
        Assert.Equal(JsonSerializer.Serialize(spec), JsonSerializer.Serialize(listed.Spec));
        // 建档人与建档时间不变。
        Assert.Equal(("seed", PlanogramBatchCatalog.SeedTime), (LoadSpec("P100").CreatedBy, LoadSpec("P100").CreatedAt));
    }

    [Fact]
    public async Task 保存_改回待校对_裁剪框一并清掉_不留半截数据()
    {
        SeedSpec("P100");
        Assert.True((await SaveImage("P100", Confirmed())).Success);

        // 请求里仍带着框：待校对不保存框，系统建议不落库。
        var saved = await SaveImage("P100", new ProductImageSettingsDto { ImageStatus = ProductImageStatus.Pending, ImageCrop = Crop() });

        Assert.True(saved.Success, saved.Message);
        Assert.Equal(ProductImageStatus.Pending, saved.Data!.Spec!.ImageStatus);
        Assert.Null(saved.Data.Spec.ImageCrop);
        Assert.Null(LoadSpec("P100").ImageCropJson);
    }

    [Fact]
    public async Task 保存_需换图_只留图片地址_修改时间和原因_没有图的商品也能标记()
    {
        SeedSpec("P100");
        SeedSpec("P101");

        var marked = await SaveImage(
            "P100", new ProductImageSettingsDto { ImageStatus = ProductImageStatus.NeedsReplacement, ImageCrop = Crop(note: "  没有包装正面  ") });
        var noImage = await SaveImage("P101", new ProductImageSettingsDto { ImageStatus = ProductImageStatus.NeedsReplacement });

        Assert.True(marked.Success, marked.Message);
        var crop = marked.Data!.Spec!.ImageCrop!;
        Assert.Equal((OriginalUrl, "1758000000", "没有包装正面"), (crop.SourceUrl, crop.SourceVersion, crop.Note));
        Assert.Null(crop.X);
        Assert.Null(crop.NaturalWidth);
        // 存库的 JSON 不转义中文、不写空字段：列长只有 2000。
        Assert.Equal(
            $$"""{"sourceUrl":"{{OriginalUrl}}","sourceVersion":"1758000000","rotation":0,"note":"没有包装正面"}""",
            LoadSpec("P100").ImageCropJson);

        Assert.True(noImage.Success, noImage.Message);
        Assert.Equal(ProductImageStatus.NeedsReplacement, noImage.Data!.Spec!.ImageStatus);
        Assert.Null(noImage.Data.Spec.ImageCrop!.SourceUrl);
    }

    [Fact]
    public async Task 保存_坐标有极小越界时收回到图片范围内_并只留6位小数()
    {
        SeedSpec("P100");

        var saved = await SaveImage("P100", Confirmed(Crop(x: -0.00001, y: 0.123456789, width: 1.00002, height: 0.87655)));

        Assert.True(saved.Success, saved.Message);
        var crop = saved.Data!.Spec!.ImageCrop!;
        Assert.Equal((0d, 0.123457, 1d, 0.876543), (crop.X, crop.Y, crop.Width, crop.Height));
    }

    public static IEnumerable<object[]> InvalidSettings()
    {
        object[] Case(string field, ProductImageSettingsDto input) => new object[] { field, input };
        yield return Case("imageStatus", new ProductImageSettingsDto { ImageStatus = 3 });
        yield return Case("imageStatus", new ProductImageSettingsDto { ImageStatus = -1 });
        yield return Case("imageCrop.sourceUrl", new ProductImageSettingsDto { ImageStatus = 1 });
        yield return Case("imageCrop.sourceUrl", Confirmed(Crop(url: " ")));
        yield return Case("imageCrop.sourceUrl", Confirmed(Crop(url: BucketUrl + new string('a', 500))));
        yield return Case("imageCrop.sourceVersion", Confirmed(Crop(version: "2026-12-25")));
        yield return Case("imageCrop.naturalWidth", Confirmed(Crop(naturalWidth: null)));
        yield return Case("imageCrop.naturalWidth", Confirmed(Crop(naturalHeight: 0)));
        yield return Case("imageCrop", Confirmed(Crop(x: 0.9, width: 0.2)));
        yield return Case("imageCrop", Confirmed(Crop(y: -0.1)));
        yield return Case("imageCrop", Confirmed(Crop(width: 0)));
        yield return Case("imageCrop", Confirmed(Crop(height: double.NaN)));
        yield return Case("imageCrop", Confirmed(Crop(width: 0.01))); // 500 像素的 1% 只有 5 像素
        yield return Case("imageCrop.rotation", Confirmed(Crop(rotation: 45)));
        yield return Case("imageCrop.note", new ProductImageSettingsDto { ImageStatus = 2, ImageCrop = Crop(note: new string('字', 201)) });
        yield return Case("displayImageUrl", Confirmed(displayImageUrl: OriginalUrl));
    }

    [Theory]
    [MemberData(nameof(InvalidSettings))]
    public async Task 保存_内容不合法_按字段报错_一个字都不写(string field, ProductImageSettingsDto input)
    {
        SeedSpec("P100");

        var result = await SaveImage("P100", input);

        Assert.False(result.Success);
        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Contains(field, Fields(result.Details));
        var spec = LoadSpec("P100");
        Assert.Equal((0, null, null, "seed"), ((int)spec.ImageStatus, spec.ImageCropJson, spec.DisplayImageUrl, spec.UpdatedBy));
    }

    [Fact]
    public async Task 保存_没有陈列参数的商品报NOT_FOUND且不建行_方案里已停用的商品照样能校对()
    {
        var missing = await SaveImage("P100", Confirmed());
        Assert.Equal(PlanogramErrorCodes.NotFound, missing.ErrorCode);
        Assert.Equal(0, await _db.Queryable<ProductDisplaySpec>().CountAsync());

        SeedSpec("P900"); // 已停用
        var inactive = await SaveImage("P900", Confirmed());
        Assert.True(inactive.Success, inactive.Message);
        Assert.Equal("P900", inactive.Data!.ProductCode);
    }

    [Fact]
    public async Task 保存_读出之后参数行被别人清除_不能当成保存成功()
    {
        SeedSpec("P100");
        var racing = new PlanogramBatchTests.RacingTime(Now)
        {
            BeforeNextRead = () => _db.Deleteable<ProductDisplaySpec>().Where(spec => spec.ProductCode == "P100").ExecuteCommand(),
        };

        var result = await SaveImage("P100", Confirmed(), new ProductDisplaySpecService(_db, racing));

        // 一行都没写进去就不能说保存成功。（同一条连接上模拟的删除会随事务一起回滚，所以行还在，内容没变。）
        Assert.Equal(PlanogramErrorCodes.NotFound, result.ErrorCode);
        Assert.Equal((0, "seed"), ((int)LoadSpec("P100").ImageStatus, LoadSpec("P100").UpdatedBy));
    }

    // ---------------------------------------------------------------- 别处刚改过

    [Fact]
    public async Task 保存_页面打开之后别处刚改过图片_不保存_也不会清掉刚上传的专用图_并带回最新内容()
    {
        SeedSpec("P100");
        var opened = Revision("P100");
        var display = DisplayImages().CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = "image/jpeg", FileSize = 1 }).Data!.ImageUrl;
        Assert.True((await SaveImage("P100", Confirmed(Crop(url: display), display))).Success);
        var latest = LoadSpec("P100");

        // 早先打开的页面还不知道有专用图，照旧内容点了确认；漏带版本标记、发个空对象也一样要拦下来。
        var old = Confirmed();
        old.ImageRevision = opened;
        foreach (var input in new[] { old, Confirmed(), new ProductImageSettingsDto() })
        {
            var result = await _specs.SaveImageAsync("P100", input, "dave", default);

            Assert.Equal(PlanogramErrorCodes.ImageStale, result.ErrorCode);
            var row = Assert.Single(Assert.IsType<List<ProductSpecListItemDto>>(result.Details));
            Assert.Equal((display, Revision("P100")), (row.Spec!.DisplayImageUrl, row.ImageRevision));
            Assert.Equal((latest.DisplayImageUrl, latest.ImageCropJson, Actor), (LoadSpec("P100").DisplayImageUrl, LoadSpec("P100").ImageCropJson, LoadSpec("P100").UpdatedBy));
        }

        // 换上带回来的内容再确认就能保存。
        old.ImageRevision = Revision("P100");
        Assert.True((await _specs.SaveImageAsync("P100", old, Actor, default)).Success);
    }

    [Fact]
    public async Task 版本标记_列表和方案里都有_只改尺寸不变_没有参数的商品为空()
    {
        SeedSpec("P100");
        var listed = (await _specs.ListAsync(null, "all", 1, 20, default)).Data!.Items!;
        var opened = listed.Single(item => item.ProductCode == "P100").ImageRevision;
        Assert.Matches("^[0-9a-f]{16}$", opened);
        Assert.Null(listed.First(item => !item.HasSpec).ImageRevision);
        Assert.Equal(opened, (await _specs.GetRowsByCodesAsync(new[] { "P100" })).Single().ImageRevision);

        // 校对图片的时候别人改了包装尺寸：互不相干，照样能保存。
        Assert.True((await _specs.SaveAsync("P100", new ProductDisplaySpecDto { WidthMm = 77, HeightMm = 180, DepthMm = 30 }, "dave", default)).Success);
        var input = Confirmed();
        input.ImageRevision = opened;
        var saved = await _specs.SaveImageAsync("P100", input, Actor, default);
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(77, saved.Data!.Spec!.WidthMm);
        Assert.NotEqual(opened, saved.Data.ImageRevision);
        Assert.Equal(Revision("P100"), saved.Data.ImageRevision);
    }

    [Fact]
    public async Task 批量保存_有一个刚在别处改过_整批不保存_只带回改过的那些_停用的商品也带()
    {
        SeedSpec("P100");
        SeedSpec("P101");
        SeedSpec("P900"); // 已停用，但方案里还在用
        var request = Batch(BatchItem("P100"), BatchItem("P101"), BatchItem("P900"));
        Assert.True((await SaveImage("P101", Confirmed(Crop(x: 0.5)))).Success);
        Assert.True((await SaveImage("P900", new ProductImageSettingsDto { ImageStatus = ProductImageStatus.NeedsReplacement })).Success);

        var result = await _specs.BatchSaveImagesAsync(request, Actor, default);

        Assert.Equal(PlanogramErrorCodes.ImageStale, result.ErrorCode);
        Assert.StartsWith("有 2 个商品", result.Message);
        var rows = Assert.IsType<List<ProductSpecListItemDto>>(result.Details);
        Assert.Equal(new[] { ("P101", 1), ("P900", 2) }, rows.Select(row => (row.ProductCode, row.Spec!.ImageStatus)));
        Assert.Equal((0, "seed"), ((int)LoadSpec("P100").ImageStatus, LoadSpec("P100").UpdatedBy));
        Assert.Contains("\"x\":0.5", LoadSpec("P101").ImageCropJson);

        // 换上最新的版本标记再来一次就能存。
        Assert.True((await _specs.BatchSaveImagesAsync(Batch(BatchItem("P100"), BatchItem("P101"), BatchItem("P900")), Actor, default)).Success);
    }

    // ---------------------------------------------------------------- 尺寸和图片设置互不覆盖

    [Fact]
    public async Task 保存尺寸_不动图片设置_请求里带的图片字段被忽略()
    {
        SeedSpec("P100");
        Assert.True((await SaveImage("P100", Confirmed())).Success);
        var before = LoadSpec("P100").ImageCropJson;

        var input = new ProductDisplaySpecDto
        {
            WidthMm = 77, HeightMm = 180, DepthMm = 30,
            ImageStatus = ProductImageStatus.NeedsReplacement, DisplayImageUrl = "https://evil.example.com/a.jpg", ImageCrop = Crop(x: 0),
        };
        var saved = await _specs.SaveAsync("P100", input, Actor, default);

        Assert.True(saved.Success, saved.Message);
        var spec = LoadSpec("P100");
        Assert.Equal((77, 1, before, null), (spec.WidthMm, (int)spec.ImageStatus, spec.ImageCropJson, spec.DisplayImageUrl));

        // 新建参数行时同样忽略：图片设置从「待校对」开始。
        Assert.True((await _specs.SaveAsync("P101", input, Actor, default)).Success);
        Assert.Equal((0, null, null), ((int)LoadSpec("P101").ImageStatus, LoadSpec("P101").ImageCropJson, LoadSpec("P101").DisplayImageUrl));
    }

    [Fact]
    public async Task 保存尺寸_读出整行之后别人刚确认了裁剪框_不会被写回旧值()
    {
        SeedSpec("P100");
        var raced = false;
        // 在「读出整行」和「写回」之间，用另一条连接模拟别人点了确认。
        _db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (raced || !sql.TrimStart().StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }

            raced = true;
            using var rival = CreateClient();
            rival.Ado.ExecuteCommand("UPDATE ProductDisplaySpec SET ImageStatus = 1, ImageCropJson = '{\"sourceUrl\":\"rival\"}' WHERE ProductCode = 'P100'");
        };

        var saved = await _specs.SaveAsync("P100", new ProductDisplaySpecDto { WidthMm = 77, HeightMm = 180, DepthMm = 30 }, Actor, default);

        Assert.True(raced);
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(77, saved.Data!.Spec!.WidthMm);
        Assert.Equal((1, "rival"), (saved.Data.Spec.ImageStatus, saved.Data.Spec.ImageCrop!.SourceUrl));
    }

    [Fact]
    public async Task 批量改尺寸_不动图片设置_改前改后明细里也不出现图片字段()
    {
        SeedSpec("P100");
        Assert.True((await SaveImage("P100", Confirmed())).Success);
        var before = LoadSpec("P100").ImageCropJson;

        var result = await _specs.BatchUpdateAsync(new ProductSpecBatchRequest
        {
            Target = new ProductSpecBatchTargetDto { ProductCodes = new List<string> { "P100" } },
            Patch = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>("""{"widthMm":77}"""),
        }, Actor, default);

        Assert.True(result.Success, result.Message);
        Assert.Equal(new[] { "widthMm" }, result.Data!.ChangedItems.Single().After.Keys);
        Assert.Equal((77, 1, before), (LoadSpec("P100").WidthMm, (int)LoadSpec("P100").ImageStatus, LoadSpec("P100").ImageCropJson));
    }

    // ---------------------------------------------------------------- 批量保存

    private static ProductImageBatchRequest Batch(params ProductImageBatchItemDto[] items) => new() { Items = items.ToList() };

    private ProductImageBatchItemDto BatchItem(string code, ProductImageCropDto? crop = null, int status = ProductImageStatus.Confirmed) =>
        new()
        {
            ProductCode = code, ImageCrop = crop ?? Crop(url: BucketUrl + $"YW200/{code.Trim()}.jpg"), ImageStatus = status,
            ImageRevision = Revision(code.Trim()),
        };

    [Fact]
    public async Task 批量保存_一次写完并返回保存后的行_陈列专用图不动()
    {
        var display = DisplayImages().CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = "image/jpeg", FileSize = 1 }).Data!.ImageUrl;
        SeedSpec("P100", spec => spec.DisplayImageUrl = display);
        SeedSpec("P101");
        SeedSpec("P102");

        var result = await _specs.BatchSaveImagesAsync(
            Batch(BatchItem("P100"), BatchItem(" P101 "), BatchItem("P102", status: ProductImageStatus.NeedsReplacement)), Actor, default);

        Assert.True(result.Success, result.Message);
        Assert.Equal(3, result.Data!.Saved);
        Assert.Equal(new[] { "P100", "P101", "P102" }, result.Data.Items.Select(item => item.ProductCode));
        Assert.Equal(new[] { 1, 1, 2 }, result.Data.Items.Select(item => item.Spec!.ImageStatus));
        Assert.Equal(BucketUrl + "YW200/P101.jpg", result.Data.Items[1].Spec!.ImageCrop!.SourceUrl);
        Assert.Equal(display, result.Data.Items[0].Spec!.DisplayImageUrl);
        Assert.All(new[] { "P100", "P101", "P102" }, code => Assert.Equal(Actor, LoadSpec(code).UpdatedBy));
    }

    [Fact]
    public async Task 批量保存_有一项不合法或重复_整批不保存_错误指到第几项()
    {
        SeedSpec("P100");
        SeedSpec("P101");

        var result = await _specs.BatchSaveImagesAsync(
            Batch(BatchItem("P100"), BatchItem("P101", Crop(width: 2)), BatchItem("P100"), BatchItem(" ")), Actor, default);

        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Equal(new[] { "items[1].imageCrop", "items[2].productCode", "items[3].productCode" }, Fields(result.Details));
        Assert.Contains("P101：裁剪框超出了图片范围", result.Message);
        Assert.Equal(0, await _db.Queryable<ProductDisplaySpec>().Where(spec => spec.ImageStatus != 0).CountAsync());
    }

    [Fact]
    public async Task 批量保存_有商品没有陈列参数_整批不保存并列出是哪几个()
    {
        SeedSpec("P100");

        var result = await _specs.BatchSaveImagesAsync(Batch(BatchItem("P100"), BatchItem("P101"), BatchItem("NOPE")), Actor, default);

        Assert.Equal(PlanogramErrorCodes.NotFound, result.ErrorCode);
        Assert.Equal(new[] { "P101", "NOPE" }, Assert.IsType<List<string>>(result.Details));
        Assert.Equal(0, LoadSpec("P100").ImageStatus);
    }

    [Fact]
    public async Task 批量保存_空清单和超过500个都拒绝()
    {
        Assert.Equal(PlanogramErrorCodes.BatchEmpty, (await _specs.BatchSaveImagesAsync(new ProductImageBatchRequest(), Actor, default)).ErrorCode);

        var tooMany = await _specs.BatchSaveImagesAsync(
            Batch(Enumerable.Range(0, 501).Select(i => BatchItem($"X{i}")).ToArray()), Actor, default);
        Assert.Equal(PlanogramErrorCodes.BatchTooMany, tooMany.ErrorCode);
        Assert.Equal(new PlanogramBatchLimitDetails(501, 500), tooMany.Details);
    }

    [Fact]
    public async Task 批量保存_写入前有参数行被别人清除_整批回滚()
    {
        SeedSpec("P100");
        SeedSpec("P101");
        var racing = new PlanogramBatchTests.RacingTime(Now)
        {
            BeforeNextRead = () => _db.Deleteable<ProductDisplaySpec>().Where(spec => spec.ProductCode == "P101").ExecuteCommand(),
        };

        var result = await new ProductDisplaySpecService(_db, racing)
            .BatchSaveImagesAsync(Batch(BatchItem("P100"), BatchItem("P101")), Actor, default);

        Assert.Equal(PlanogramErrorCodes.BatchConflict, result.ErrorCode);
        Assert.Equal((0, "seed"), ((int)LoadSpec("P100").ImageStatus, LoadSpec("P100").UpdatedBy));
    }

    [Fact]
    public async Task 批量保存_中途数据库报错_整批回滚_之后仍能正常保存()
    {
        // 151 个商品分两页写：触发器只拦最后一个，第一页必须一起回滚。
        var products = Enumerable.Range(1, 151).Select(i => new Product { ProductCode = $"Z{i:D3}", ProductName = "z" }).ToList();
        _db.Insertable(products).ExecuteCommand();
        _db.Insertable(products.Select(product => PlanogramBatchCatalog.Spec(product.ProductCode!)).ToList()).ExecuteCommand();
        _db.Ado.ExecuteCommand(
            "CREATE TRIGGER trg_image_fail BEFORE UPDATE ON ProductDisplaySpec WHEN NEW.ProductCode = 'Z151' BEGIN SELECT RAISE(ABORT, 'boom'); END;");
        var request = Batch(products.Select(product => BatchItem(product.ProductCode!)).ToArray());

        await Assert.ThrowsAnyAsync<Exception>(() => _specs.BatchSaveImagesAsync(request, Actor, default));
        Assert.Equal(0, await _db.Queryable<ProductDisplaySpec>().Where(spec => spec.ImageStatus != 0).CountAsync());

        _db.Ado.ExecuteCommand("DROP TRIGGER trg_image_fail");
        var retried = await _specs.BatchSaveImagesAsync(request, Actor, default);
        Assert.True(retried.Success, retried.Message);
        Assert.Equal(151, retried.Data!.Items.Count(item => item.Spec!.ImageStatus == 1));
    }

    // ---------------------------------------------------------------- 列表筛选

    [Fact]
    public async Task 筛选_图片状态只在有陈列参数的商品里找_方案里用到的按明细表_两个条件可以叠加()
    {
        SeedSpec("P100");
        SeedSpec("P101", spec => spec.ImageStatus = 1);
        SeedSpec("P102", spec => spec.ImageStatus = 2);
        SeedSpec("P200");
        _db.Insertable(new PlanogramItem { PlanogramGuid = "plan-1", ProductCode = "P100", HookModelGuid = "h", HoleCol = 1, HoleRow = 1 }).ExecuteCommand();
        _db.Insertable(new PlanogramItem { PlanogramGuid = "plan-1", ProductCode = "P101", HookModelGuid = "h", HoleCol = 5, HoleRow = 1 }).ExecuteCommand();

        async Task<string[]> Codes(ProductSpecFilterDto filter)
        {
            var result = await _specs.ListAsync(filter, 1, 100, default);
            Assert.True(result.Success, result.Message);
            Assert.Equal(result.Data!.Items!.Count, result.Data.Total);
            return result.Data.Items!.Select(item => item.ProductCode).ToArray();
        }

        // 没有陈列参数的商品（P103 等）不算「待校对」。
        Assert.Equal(new[] { "P100", "P200" }, await Codes(new ProductSpecFilterDto { ImageStatus = 0 }));
        Assert.Equal(new[] { "P101" }, await Codes(new ProductSpecFilterDto { ImageStatus = 1 }));
        Assert.Equal(new[] { "P102" }, await Codes(new ProductSpecFilterDto { ImageStatus = 2 }));
        Assert.Equal(new[] { "P100", "P101" }, await Codes(new ProductSpecFilterDto { UsedInPlansOnly = true }));
        Assert.Equal(new[] { "P100" }, await Codes(new ProductSpecFilterDto { UsedInPlansOnly = true, ImageStatus = 0 }));
        // false 和不传一样，不是「只看没用到的」。
        Assert.Equal(PlanogramBatchCatalog.ActiveCodes, await Codes(new ProductSpecFilterDto { UsedInPlansOnly = false }));
    }

    [Fact]
    public async Task 列表_按货号排序_同系列挨在一起_货号重复或为空时翻页不重复不漏()
    {
        foreach (var (code, itemNumber) in new[] { ("P100", "B-2"), ("P101", "A-9"), ("P102", "B-1"), ("P200", "A-9"), ("P201", (string?)null) })
        {
            SeedSpec(code);
            _db.Updateable<Product>().SetColumns(product => product.ItemNumber == itemNumber).Where(product => product.ProductCode == code).ExecuteCommand();
        }

        async Task<string[]> Page(int page, bool sortByItemNumber) =>
            (await _specs.ListAsync(new ProductSpecFilterDto { Status = "set" }, page, 2, default, sortByItemNumber))
            .Data!.Items!.Select(item => item.ProductCode).ToArray();

        Assert.Equal(new[] { "P201", "P101" }, await Page(1, true));
        Assert.Equal(new[] { "P200", "P102" }, await Page(2, true));
        Assert.Equal(new[] { "P100" }, await Page(3, true));
        // 不传还是按 ProductCode 排。
        Assert.Equal(new[] { "P100", "P101" }, await Page(1, false));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(3)]
    public async Task 筛选_图片状态取值不对_报校验错误(int status)
    {
        var result = await _specs.ListAsync(new ProductSpecFilterDto { ImageStatus = status }, 1, 20, default);

        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Equal(new[] { "imageStatus" }, Fields(result.Details));
    }

    [Fact]
    public async Task 库里的裁剪框内容坏了_按没有框返回_列表不报错()
    {
        SeedSpec("P100", spec => { spec.ImageStatus = 1; spec.ImageCropJson = "{oops"; });

        var row = await _specs.GetAsync("P100", default);

        Assert.True(row.Success, row.Message);
        Assert.Equal(1, row.Data!.Spec!.ImageStatus);
        Assert.Null(row.Data.Spec.ImageCrop);
    }

    // ---------------------------------------------------------------- 发布快照

    [Fact]
    public async Task 发布快照_固化当时的裁剪框和陈列专用图_之后再改不影响旧版本_也不触发参数已变()
    {
        var shelf = (await _models.CreateShelfModelAsync(PlanogramPublishTests.Shelf(), Actor, default)).Data!;
        var hook = (await _models.CreateHookModelAsync(PlanogramPublishTests.Hook(), Actor, default)).Data!;
        var display = DisplayImages().CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = "image/png", FileSize = 1 }).Data!.ImageUrl;
        SeedSpec("P100");
        var plan = (await _plans.CreateAsync(
            new PlanogramCreateRequest { Name = "试验方案", ShelfModelGuid = shelf.Guid, BayCount = 1 }, Actor, default)).Data!;
        plan = (await _plans.SaveAsync(
            plan.Header.Guid, PlanogramPublishTests.SaveRequest(plan, PlanogramPublishTests.TwoCleanItems(hook.Guid)), Actor, default)).Data!;
        // 保存方案之后才校对图片：裁剪框不影响几何，不能把条目标成「参数已变」。
        Assert.True((await SaveImage("P100", Confirmed(Crop(url: display, x: 0.1), display))).Success);
        var detail = (await _plans.GetAsync(plan.Header.Guid, default)).Data!;
        Assert.All(detail.Items, item => Assert.False(item.SpecChanged));
        Assert.Equal(display, detail.ProductSpecs.Single().Spec!.DisplayImageUrl);

        var published = await _plans.PublishAsync(plan.Header.Guid, PlanogramPublishTests.PublishRequest(detail), Actor, default);
        Assert.True(published.Success, published.Message);
        Assert.True((await SaveImage("P100", Confirmed(Crop(x: 0.6)))).Success);

        var snapshot = (await _plans.GetVersionAsync(plan.Header.Guid, 1, default)).Data!.Products.Single().Spec;
        Assert.Equal((1, display, display, 0.1), (snapshot.ImageStatus, snapshot.DisplayImageUrl, snapshot.ImageCrop!.SourceUrl, snapshot.ImageCrop.X));
        var current = (await _plans.GetAsync(plan.Header.Guid, default)).Data!.ProductSpecs.Single().Spec!;
        Assert.Equal((null, 0.6), (current.DisplayImageUrl, current.ImageCrop!.X));
    }

    // ---------------------------------------------------------------- 陈列专用图的上传签名

    [Theory]
    [InlineData("image/jpeg", ".jpg")]
    [InlineData("IMAGE/PNG", ".png")]
    [InlineData("image/webp", ".webp")]
    public void 上传签名_写进图片桶的专用目录_路径由服务端生成_每次都不同(string contentType, string extension)
    {
        var service = DisplayImages();
        var request = new PlanogramImageUploadRequest { ContentType = contentType, FileSize = PlanogramDisplayImageService.MaxFileSize };

        var first = service.CreateUploadSignature(request);
        var second = service.CreateUploadSignature(request);

        Assert.True(first.Success, first.Message);
        var imageUrl = first.Data!.ImageUrl;
        Assert.StartsWith(BucketUrl + "planogram/display/2026/", imageUrl);
        Assert.EndsWith(extension, imageUrl);
        // 上传地址去掉签名就是公开地址：写到哪、以后从哪取是同一个文件。
        Assert.Equal(imageUrl, first.Data.UploadUrl.Split('?')[0]);
        Assert.Contains("q-signature=", first.Data.UploadUrl);
        Assert.Equal(contentType.ToLowerInvariant(), first.Data.Headers["Content-Type"]);
        Assert.NotEqual(imageUrl, second.Data!.ImageUrl);
        Assert.True(service.IsDisplayImageUrl(imageUrl));
    }

    [Theory]
    [InlineData("image/gif", 1000L, "contentType")]
    [InlineData("application/pdf", 1000L, "contentType")]
    [InlineData(null, 1000L, "contentType")]
    [InlineData("image/jpeg", 0L, "fileSize")]
    [InlineData("image/jpeg", 8L * 1024 * 1024 + 1, "fileSize")]
    public void 上传签名_只接受8MB以内的图片(string? contentType, long fileSize, string field)
    {
        var result = DisplayImages().CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = contentType, FileSize = fileSize });

        Assert.Equal(PlanogramErrorCodes.Validation, result.ErrorCode);
        Assert.Equal(new[] { field }, Fields(result.Details));
    }

    [Fact]
    public void 上传签名_图片桶没配置时明确报错_也不认任何地址()
    {
        var service = DisplayImages(imageBucket: "");

        var result = service.CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = "image/jpeg", FileSize = 1 });

        Assert.Equal("COS_NOT_CONFIGURED", result.ErrorCode);
        Assert.False(service.IsDisplayImageUrl(BucketUrl + "planogram/display/2026/0198f3d2a1b2c3d4e5f60718293a4b5c.jpg"));
    }

    [Theory]
    [InlineData(OriginalUrl)] // 商品原图的目录
    [InlineData("https://main-bucket.cos.ap-singapore.myqcloud.com/planogram/display/2026/0198f3d2a1b2c3d4e5f60718293a4b5c.jpg")] // 主桶
    [InlineData("https://image-bucket.cos.ap-shanghai.myqcloud.com.evil.com/planogram/display/2026/0198f3d2a1b2c3d4e5f60718293a4b5c.jpg")]
    [InlineData(BucketUrl + "planogram/display/2026/../../YW200/P100.jpg")]
    [InlineData(BucketUrl + "planogram/display/2026/0198f3d2a1b2c3d4e5f60718293a4b5c.jpg?x=1")]
    [InlineData(BucketUrl + "planogram/display/2026/HB209-107.jpg")] // 不是随机编号
    [InlineData(BucketUrl + "planogram/display/2026/0198f3d2a1b2c3d4e5f60718293a4b5c.jpg\n")]
    [InlineData("javascript:alert(1)")]
    public async Task 陈列专用图_不是这里签发的地址一律拒绝保存(string url)
    {
        SeedSpec("P100");

        Assert.False(DisplayImages().IsDisplayImageUrl(url));
        // 末尾换行会先被去空白再校验，所以那一条单独看上面的判断即可。
        if (!url.EndsWith('\n'))
        {
            var result = await SaveImage("P100", Confirmed(displayImageUrl: url));
            Assert.Equal(new[] { "displayImageUrl" }, Fields(result.Details));
        }

        Assert.Null(LoadSpec("P100").DisplayImageUrl);
    }

    [Fact]
    public async Task 陈列专用图_可以保存和清掉_没改动的旧地址在换桶之后仍能保存()
    {
        SeedSpec("P100");
        var url = DisplayImages().CreateUploadSignature(new PlanogramImageUploadRequest { ContentType = "image/jpeg", FileSize = 1 }).Data!.ImageUrl;

        Assert.Equal(url, (await SaveImage("P100", Confirmed(displayImageUrl: url))).Data!.Spec!.DisplayImageUrl);

        // 换了桶：旧地址原样保留可以，换成别的旧桶地址不行。
        var moved = new ProductDisplaySpecService(_db, new FixedTime(Now), DisplayImages("another-bucket"));
        Assert.True((await SaveImage("P100", Confirmed(Crop(x: 0.3), url), moved)).Success);

        var cleared = await SaveImage("P100", Confirmed(displayImageUrl: ""));
        Assert.Null(cleared.Data!.Spec!.DisplayImageUrl);
        Assert.Null(LoadSpec("P100").DisplayImageUrl);
    }

    // ---------------------------------------------------------------- 接口契约

    public static IEnumerable<object[]> ControllerContract()
    {
        // 方法名, HTTP 方法, 路由模板, 权限策略
        yield return new object[] { nameof(PlanogramController.SaveProductImage), "PUT", "product-specs/{productCode}/image", Permissions.Planogram.Edit };
        yield return new object[] { nameof(PlanogramController.BatchSaveProductImages), "POST", "product-specs/images/batch", Permissions.Planogram.Edit };
        yield return new object[] { nameof(PlanogramController.CreateDisplayImageUpload), "POST", "display-images/upload-signature", Permissions.Planogram.Edit };
    }

    [Theory]
    [MemberData(nameof(ControllerContract))]
    public void 控制器_图片设置的路由_HTTP方法_权限(string methodName, string verb, string template, string policy)
    {
        var method = typeof(PlanogramController).GetMethod(methodName)!;
        var http = Assert.Single(method.GetCustomAttributes<HttpMethodAttribute>(inherit: false));
        Assert.Equal((verb, template), (http.HttpMethods.Single(), http.Template));
        Assert.Equal(policy, Assert.Single(method.GetCustomAttributes<AuthorizeAttribute>(inherit: false)).Policy);
    }

    [Fact]
    public void JSON契约_裁剪框与图片设置的字段名()
    {
        static string[] Keys(object value) =>
            JsonDocument.Parse(JsonSerializer.Serialize(value, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement
                .EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal).ToArray();

        Assert.Equal(
            new[] { "height", "naturalHeight", "naturalWidth", "note", "rotation", "sourceUrl", "sourceVersion", "width", "x", "y" },
            Keys(new ProductImageCropDto()));
        Assert.Equal(new[] { "displayImageUrl", "imageCrop", "imageRevision", "imageStatus" }, Keys(new ProductImageSettingsDto()));
        Assert.Equal(new[] { "imageCrop", "imageRevision", "imageStatus", "productCode" }, Keys(new ProductImageBatchItemDto()));
        Assert.Contains("imageRevision", Keys(new ProductSpecListItemDto()));
        Assert.Equal(new[] { "items", "saved" }, Keys(new ProductImageBatchResultDto()));
        Assert.Equal(new[] { "headers", "imageUrl", "uploadUrl" }, Keys(new PlanogramImageUploadSignatureDto()));
    }
}
