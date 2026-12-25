using System.Security.Claims;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.React.SupplierPreorders;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using ClosedXML.Excel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 新品图片转存 COS（SQLite 真实落库，下载与上传用替身）：有我方商品图的跳过、同一原图地址只下载一次、
/// 失败最多 3 次且间隔 1 小时、管理端「重试失败」清零、列表优先显示 COS 地址；
/// 图直接贴在原表里的（Brazco、Dats）从建表时存下的原表取，修订版换图、删图、中途换表都不能配错图。
/// </summary>
public sealed class SupplierPreorderImageCopyTests : IDisposable
{
    private readonly string _path = Path.Combine(Path.GetTempPath(), $"supplier-preorder-image-{Guid.NewGuid():N}.db");
    private readonly SqlSugarClient _db;
    private readonly ManualClock _clock = new(new DateTime(2026, 2, 20, 0, 0, 0, DateTimeKind.Utc));
    private readonly FakeFetcher _fetcher = new();
    private readonly FakeStore _store = new();

    public SupplierPreorderImageCopyTests()
    {
        _db = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"Data Source={_path}",
            DbType = DbType.Sqlite,
            InitKeyType = InitKeyType.Attribute,
            IsAutoCloseConnection = false,
        });
        _db.CodeFirst.InitTables(
            typeof(Store), typeof(User), typeof(UserStore), typeof(Product), typeof(HBLocalSupplier),
            typeof(SupplierPreorderForm), typeof(SupplierPreorderFormItem), typeof(SupplierPreorderFormStore),
            typeof(SupplierPreorderOrderer), typeof(SupplierPreorderOrdererStore), typeof(SupplierPreorderAuthLog),
            typeof(SupplierPreorderStoreOrder), typeof(SupplierPreorderStoreOrderLine),
            typeof(SupplierPreorderImportProfile), typeof(SupplierPreorderSourceFile));
        _db.Insertable(new HBLocalSupplier { Guid = "sup-257", LocalSupplierCode = "257", Name = "Uncle Bills (KFC)", Status = 1 }).ExecuteCommand();
        _db.Insertable(new Product
        {
            ProductCode = "P-A", ItemNumber = "XD0001815", Barcode = "9333527865090", ProductName = "Bauble", LocalSupplierCode = "257",
            PurchasePrice = 1.02m, IsActive = true, ProductImage = "https://hotbargain-yw.cos.ap-shanghai.myqcloud.com/YW200/XD0001815.jpg",
        }).ExecuteCommand();
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_path);
    }

    private sealed class ManualClock : TimeProvider
    {
        public ManualClock(DateTime utcNow) => UtcNow = utcNow;
        public DateTime UtcNow { get; set; }
        public override DateTimeOffset GetUtcNow() => new(UtcNow);
    }

    private sealed class FakeFetcher : IProductImageFetcher
    {
        public List<string> Calls { get; } = new();

        public Task<ProductImagePayload> FetchAsync(string imageUrl, CancellationToken cancellationToken)
        {
            Calls.Add(imageUrl);
            if (imageUrl.Contains("broken", StringComparison.Ordinal))
            {
                throw new ProductImageFetchException("图片下载失败（HTTP 404）");
            }

            return Task.FromResult(new ProductImagePayload(new byte[] { 1, 2, 3 }, "image/jpeg"));
        }
    }

    private sealed class FakeStore : ISupplierPreorderImageStore
    {
        public List<string> Keys { get; } = new();
        public Dictionary<string, byte[]> Objects { get; } = new();
        public Func<Task>? OnUpload { get; set; }
        public bool IsConfigured => true;

        public async Task<(string? Url, string? Error)> UploadAsync(string objectKey, byte[] content, string contentType, CancellationToken cancellationToken)
        {
            Keys.Add(objectKey);
            var url = $"https://img.cos.ap-shanghai.myqcloud.com/{objectKey}";
            Objects[url] = content;
            if (OnUpload is not null)
            {
                await OnUpload();
            }

            return (url, null);
        }
    }

    private SupplierPreorderImageCopyService Copier() => new(_db, _fetcher, _store, NullLogger.Instance, _clock);

    private SupplierPreorderService Admin()
    {
        var principal = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim("userId", "admin-1") }, "test"));
        var http = new Mock<IHttpContextAccessor>();
        http.SetupGet(x => x.HttpContext).Returns(new DefaultHttpContext { User = principal });
        var auth = new Mock<IAuthorizationService>();
        auth.Setup(x => x.AuthorizeAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<object?>(), It.IsAny<string>()))
            .ReturnsAsync(AuthorizationResult.Success());
        var user = new Mock<ICurrentUserService>();
        user.Setup(x => x.GetCurrentUserGuid()).Returns("admin-1");
        user.Setup(x => x.GetCurrentUsername()).Returns("admin");
        return new SupplierPreorderService(_db, user.Object, auth.Object, http.Object, new Mock<IRoleService>().Object,
            NullLogger<SupplierPreorderService>.Instance, _clock, _store);
    }

    [Fact]
    public void 对象名按原图地址哈希_同一地址同一对象_供应商代码只留字母数字()
    {
        var key = SupplierPreorderImageCopyService.BuildObjectKey("257", "https://unclebills.hosted-by-files.com/Christmas/2026/XD0001817.jpg");
        Assert.Matches("^supplier-preorder/257/[0-9a-f]{24}\\.jpg$", key);
        Assert.Equal(key, SupplierPreorderImageCopyService.BuildObjectKey(" 257 ", " https://unclebills.hosted-by-files.com/Christmas/2026/XD0001817.jpg "));
        Assert.StartsWith("supplier-preorder/unknown/", SupplierPreorderImageCopyService.BuildObjectKey("../", "x"));
    }

    [Fact]
    public async Task 转存_跳过有我方图的_同地址只下载一次_失败三次后停止_重试失败清零_列表优先COS()
    {
        var admin = Admin();
        var detail = await admin.CreateFormAsync(new SupplierPreorderCreateFormDto
        {
            LocalSupplierCode = "257",
            HolidayType = "Christmas",
            SeasonYear = 2026,
            Title = "KFC Christmas 2026",
            HeaderRowNo = 1,
            Mapping = new SupplierPreorderColumnMappingDto { ItemCode = 0, Name = 1, CartonQty = 2, Price = 3, Barcode = 4, Image = 5 },
            Rows = new List<SupplierPreorderParsedRowDto>
            {
                new() { RowNo = 2, Cells = new List<string?> { "XD0001815", "Bauble", "24", "1.10", "9333527865090", "https://unclebills.example/XD0001815.jpg" } },
                new() { RowNo = 3, Cells = new List<string?> { "XD0001817", "Lantern", "24", "1.53", null, "https://unclebills.example/XD0001817.jpg" } },
                new() { RowNo = 4, Cells = new List<string?> { "XD0001818", "Lantern Dup", "24", "1.53", null, "https://unclebills.example/XD0001817.jpg" } },
                new() { RowNo = 5, Cells = new List<string?> { "XD0001819", "Broken", "24", "1.53", null, "https://unclebills.example/broken.jpg" } },
                new() { RowNo = 6, Cells = new List<string?> { "XD0001820", "No image", "24", "1.53", null, null } },
            },
        });
        var formGuid = detail.Summary.FormGuid;
        Assert.Equal((4, 0, 0, 4), (detail.ImageCopy.Total, detail.ImageCopy.Done, detail.ImageCopy.Skipped, detail.ImageCopy.Pending));

        Assert.Equal(4, await Copier().RunBatchAsync(CancellationToken.None));
        var items = (await _db.Queryable<SupplierPreorderFormItem>().Where(i => i.FormGuid == formGuid).ToListAsync()).ToDictionary(i => i.SupplierItemCode);
        Assert.Equal(SupplierPreorderImageCopyStatuses.Skipped, items["XD0001815"].ImageCopyStatus);
        Assert.Equal(SupplierPreorderImageCopyStatuses.Done, items["XD0001817"].ImageCopyStatus);
        Assert.Equal(items["XD0001817"].ImageCosUrl, items["XD0001818"].ImageCosUrl);
        Assert.Equal(1, _fetcher.Calls.Count(c => c.EndsWith("XD0001817.jpg", StringComparison.Ordinal))); // 同一地址只下载一次
        Assert.Equal((SupplierPreorderImageCopyStatuses.Failed, 1, "图片下载失败（HTTP 404）"),
            (items["XD0001819"].ImageCopyStatus, items["XD0001819"].ImageCopyAttempts, items["XD0001819"].ImageCopyError));
        Assert.Null(items["XD0001820"].ImageCopyStatus);

        // 1 小时内不重试；过 1 小时再试，直到满 3 次
        Assert.Equal(0, await Copier().RunBatchAsync(CancellationToken.None));
        for (var attempt = 2; attempt <= 3; attempt++)
        {
            _clock.UtcNow = _clock.UtcNow.AddHours(2);
            Assert.Equal(1, await Copier().RunBatchAsync(CancellationToken.None));
        }

        _clock.UtcNow = _clock.UtcNow.AddHours(2);
        Assert.Equal(0, await Copier().RunBatchAsync(CancellationToken.None));
        var form = await admin.GetFormAsync(formGuid);
        Assert.Equal((2, 1, 1, 0), (form.ImageCopy.Done, form.ImageCopy.Skipped, form.ImageCopy.Failed, form.ImageCopy.Pending));

        // 重试失败：次数清零，后台再下载
        var retried = await admin.RetryFailedImagesAsync(formGuid);
        Assert.Equal((0, 1), (retried.ImageCopy.Failed, retried.ImageCopy.Pending));
        Assert.Equal(1, await Copier().RunBatchAsync(CancellationToken.None));

        // 列表：新品显示 COS 地址，有我方图的显示我方图，原表地址仍保留给「查看原图」
        var page = await admin.GetFormItemsAsync(formGuid, new SupplierPreorderFormItemQueryDto());
        var lantern = page.Items!.Single(i => i.SupplierItemCode == "XD0001817");
        Assert.StartsWith("https://img.cos.ap-shanghai.myqcloud.com/supplier-preorder/257/", lantern.ImageUrl);
        Assert.Equal("https://unclebills.example/XD0001817.jpg", lantern.ImageSourceUrl);
        Assert.Contains("YW200/XD0001815.jpg", page.Items!.Single(i => i.SupplierItemCode == "XD0001815").ImageUrl);
    }

    [Fact]
    public async Task 内嵌图_按行从原表取_有我方图的跳过_同图只传一次_没贴图的不计入进度_坏图只影响自己这一行()
    {
        var admin = Admin();
        var workbook = Workbook(
            ("XD0001815", "9333527865090", "red"), // 匹配到我方商品，已有商品图
            ("XM1", null, "red"),
            ("XM2", null, "red"),                  // 和上一款同一张图
            ("XM3", null, "blue"),
            ("XM4", null, null),                   // 没贴图
            ("XM5", null, "yellow"));              // 图片损坏：只剩文件头，内容被截掉
        var (parsed, detail) = await CreateFromWorkbookAsync(admin, ReplaceMedia(workbook, "yellow", Png("yellow")[..33]));
        var formGuid = detail.Summary.FormGuid;
        Assert.Contains(parsed.Warnings, w => w.StartsWith("有 5 款的图片直接贴在表格里", StringComparison.Ordinal));
        Assert.Equal((6, 6), (detail.ImageCopy.Total, detail.ImageCopy.Pending)); // 还没处理时不知道哪款没图，先都算处理中

        Assert.Equal(6, await Copier().RunBatchAsync(CancellationToken.None));
        var items = await ItemsAsync(formGuid);
        Assert.Equal(SupplierPreorderImageCopyStatuses.Skipped, items["XD0001815"].ImageCopyStatus);
        Assert.Equal(("red", "red", "blue", null), (StoredColor(items["XM1"]), StoredColor(items["XM2"]), StoredColor(items["XM3"]), StoredColor(items["XM4"])));
        Assert.Equal(SupplierPreorderImageCopyStatuses.NoImage, items["XM4"].ImageCopyStatus);
        Assert.Equal((SupplierPreorderImageCopyStatuses.Failed, 1, "原表里的图片读不出来"), (items["XM5"].ImageCopyStatus, items["XM5"].ImageCopyAttempts, items["XM5"].ImageCopyError));
        Assert.Equal(2, _store.Keys.Count);
        Assert.All(_store.Keys, key => Assert.Matches("^supplier-preorder/257/[0-9a-f]{24}\\.jpg$", key));
        Assert.Empty(_fetcher.Calls);

        var copy = (await admin.GetFormAsync(formGuid)).ImageCopy;
        Assert.Equal((5, 3, 1, 1, 0), (copy.Total, copy.Done, copy.Skipped, copy.Pending, copy.Failed));
        var page = await admin.GetFormItemsAsync(formGuid, new SupplierPreorderFormItemQueryDto());
        Assert.Equal(items["XM3"].ImageCosUrl, page.Items!.Single(i => i.SupplierItemCode == "XM3").ImageUrl);

        // 坏图照样隔 1 小时重试、满 3 次停；「重试失败」后再排队
        Assert.Equal(0, await Copier().RunBatchAsync(CancellationToken.None));
        for (var attempt = 2; attempt <= 3; attempt++)
        {
            _clock.UtcNow = _clock.UtcNow.AddHours(2);
            Assert.Equal(1, await Copier().RunBatchAsync(CancellationToken.None));
        }

        _clock.UtcNow = _clock.UtcNow.AddHours(2);
        Assert.Equal(0, await Copier().RunBatchAsync(CancellationToken.None));
        Assert.Equal(1, (await admin.GetFormAsync(formGuid)).ImageCopy.Failed);
        Assert.Equal(1, (await admin.RetryFailedImagesAsync(formGuid)).ImageCopy.Pending);
        Assert.Equal(1, await Copier().RunBatchAsync(CancellationToken.None));
    }

    [Fact]
    public async Task 内嵌图_修订版按新表重取_没换图的不重传_这行没图了就清掉_整份没图才留旧图()
    {
        var admin = Admin();
        var (_, detail) = await CreateFromWorkbookAsync(admin, Workbook(("XM1", null, "red"), ("XM2", null, "blue"), ("XM3", null, "green")));
        var formGuid = detail.Summary.FormGuid;
        await Copier().RunBatchAsync(CancellationToken.None);
        var before = await ItemsAsync(formGuid);
        Assert.Equal(3, _store.Keys.Count);

        // XM2 挪到第一行没换图，XM1 换了图，XM3 这一行没图了，XM4 新增
        await ReviseAsync(admin, formGuid, Workbook(("XM2", null, "blue"), ("XM1", null, "yellow"), ("XM3", null, null), ("XM4", null, "red")));
        var queued = await ItemsAsync(formGuid);
        Assert.Equal(before["XM1"].ImageCosUrl, queued["XM1"].ImageCosUrl); // 取到新图之前继续显示旧图
        Assert.All(queued.Values, i => Assert.Null(i.ImageCopyStatus));

        Assert.Equal(4, await Copier().RunBatchAsync(CancellationToken.None));
        var after = await ItemsAsync(formGuid);
        Assert.Equal(("yellow", "blue", null, "red"), (StoredColor(after["XM1"]), StoredColor(after["XM2"]), StoredColor(after["XM3"]), StoredColor(after["XM4"])));
        Assert.Equal(SupplierPreorderImageCopyStatuses.NoImage, after["XM3"].ImageCopyStatus);
        Assert.Equal(5, _store.Keys.Count); // XM2 没有重传

        // 供应商把图全删了再发一版：继续用上一版的图
        await ReviseAsync(admin, formGuid, Workbook(("XM1", null, null), ("XM2", null, null), ("XM3", null, null), ("XM4", null, null)));
        Assert.Equal(4, await Copier().RunBatchAsync(CancellationToken.None));
        var stripped = await ItemsAsync(formGuid);
        Assert.Equal(("yellow", "blue", null, "red"), (StoredColor(stripped["XM1"]), StoredColor(stripped["XM2"]), StoredColor(stripped["XM3"]), StoredColor(stripped["XM4"])));
        Assert.Equal(3, (await admin.GetFormAsync(formGuid)).ImageCopy.Done);
        Assert.Equal(5, _store.Keys.Count);
    }

    [Fact]
    public async Task 内嵌图_处理到一半换了修订版_旧表的图不再存_下一轮按新表取()
    {
        var admin = Admin();
        var (_, detail) = await CreateFromWorkbookAsync(admin, Workbook(("XM1", null, "red"), ("XM2", null, "blue"), ("XM3", null, "green")));
        var formGuid = detail.Summary.FormGuid;
        _store.OnUpload = async () =>
        {
            _store.OnUpload = null;
            await ReviseAsync(admin, formGuid, Workbook(("XM3", null, "yellow"), ("XM2", null, "red"), ("XM1", null, "blue")));
        };

        Assert.Equal(3, await Copier().RunBatchAsync(CancellationToken.None));
        Assert.All((await ItemsAsync(formGuid)).Values, i => Assert.Equal((null, null), (i.ImageCosUrl, i.ImageCopyStatus)));

        Assert.Equal(3, await Copier().RunBatchAsync(CancellationToken.None));
        var items = await ItemsAsync(formGuid);
        Assert.Equal(("blue", "red", "yellow"), (StoredColor(items["XM1"]), StoredColor(items["XM2"]), StoredColor(items["XM3"])));
    }

    [Fact]
    public async Task 内嵌图_原表打不开_整张表记失败并按次数重试()
    {
        var admin = Admin();
        var (parsed, detail) = await CreateFromWorkbookAsync(admin, Workbook(("XM1", null, "red"), ("XM2", null, null)));
        await _db.Updateable<SupplierPreorderSourceFile>().SetColumns(f => f.Content == new byte[] { 1, 2, 3 }).Where(f => f.FileGuid == parsed.SourceFileGuid).ExecuteCommandAsync();

        Assert.Equal(2, await Copier().RunBatchAsync(CancellationToken.None));
        Assert.All((await ItemsAsync(detail.Summary.FormGuid)).Values,
            i => Assert.Equal((SupplierPreorderImageCopyStatuses.Failed, 1, "原表里的图片读取失败"), (i.ImageCopyStatus, i.ImageCopyAttempts, i.ImageCopyError)));
        Assert.Equal(0, await Copier().RunBatchAsync(CancellationToken.None));
    }

    [Fact]
    public async Task 导入提示_图在两列没选图片列_或选的列没有图_都说清楚该选哪列()
    {
        var admin = Admin();
        // Dats 日记本的版式：去年款、今年款两列都有图，表头都认不出是图片列
        var twoColumns = await ParseAsync(admin, Workbook(new[] { "Stock Code", "CY26 Designs", "CY27 Designs", "Description", "Ctn Qty", "Price" }, sheet =>
        {
            Paste(sheet, 2, 2, "red");
            Paste(sheet, 2, 3, "blue");
        }));
        Assert.Null(twoColumns.SuggestedMapping.Image);
        Assert.Contains(twoColumns.Warnings, w => w.StartsWith("图片贴在 B 列「CY26 Designs」、C 列「CY27 Designs」，", StringComparison.Ordinal));

        var wrongColumn = await ParseAsync(admin, Workbook(new[] { "Stock Code", "Image", "Photo Paste", "Description", "Ctn Qty", "Price" }, sheet => Paste(sheet, 2, 3, "red")));
        Assert.Equal(1, wrongColumn.SuggestedMapping.Image);
        Assert.Contains(wrongColumn.Warnings, w => w.StartsWith("「图片」选的是 B 列「Image」，那一列没有图；图贴在 C 列「Photo Paste」", StringComparison.Ordinal));

        var noPictures = await ParseAsync(admin, Workbook(("XM1", null, null)));
        Assert.DoesNotContain(noPictures.Warnings, w => w.Contains('图'));
    }

    // ---------------- 造带图的原表 ----------------

    private static readonly Dictionary<string, Rgb24> Palette = new()
    {
        ["red"] = new(255, 0, 0), ["green"] = new(0, 160, 0), ["blue"] = new(0, 0, 255), ["yellow"] = new(255, 230, 0),
    };

    private static byte[] Png(string color)
    {
        using var image = new Image<Rgb24>(20, 20, Palette[color]);
        using var stream = new MemoryStream();
        image.SaveAsPng(stream);
        return stream.ToArray();
    }

    private static void Paste(IXLWorksheet sheet, int row, int column, string color) =>
        sheet.AddPicture(new MemoryStream(Png(color))).MoveTo(sheet.Cell(row, column), 4, 4).WithSize(40, 40);

    /// <summary>Brazco 的版式：图贴在 B 列，每张一个纯色；Picture 为 null 的行不贴。</summary>
    private static byte[] Workbook(params (string Code, string? Barcode, string? Picture)[] rows) =>
        Workbook(new[] { "Stock Code", "Image", "Barcode", "Description", "Ctn Qty", "Price" }, sheet =>
        {
            for (var i = 0; i < rows.Length; i++)
            {
                sheet.Cell(i + 2, 1).Value = rows[i].Code;
                sheet.Cell(i + 2, 3).Value = rows[i].Barcode;
                sheet.Cell(i + 2, 4).Value = $"Item {rows[i].Code}";
                sheet.Cell(i + 2, 5).Value = 12;
                sheet.Cell(i + 2, 6).Value = 1.5;
                if (rows[i].Picture is { } color)
                {
                    Paste(sheet, i + 2, 2, color);
                }
            }
        });

    private static byte[] Workbook(string[] headers, Action<IXLWorksheet> fill)
    {
        using var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Order Form");
        sheet.RowHeight = 60;
        for (var c = 0; c < headers.Length; c++)
        {
            sheet.Cell(1, c + 1).Value = headers[c];
        }

        sheet.Cell(2, 1).Value = "XM1";
        sheet.Cell(2, 4).Value = "Item XM1";
        sheet.Cell(2, 5).Value = 12;
        sheet.Cell(2, 6).Value = 1.5;
        fill(sheet);
        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    /// <summary>把某个颜色的图片文件换成别的内容（模拟图片损坏）。</summary>
    private static byte[] ReplaceMedia(byte[] workbook, string color, byte[] content)
    {
        using var stream = new MemoryStream();
        stream.Write(workbook);
        using (var zip = new System.IO.Compression.ZipArchive(stream, System.IO.Compression.ZipArchiveMode.Update, leaveOpen: true))
        {
            var target = zip.Entries.Single(entry =>
            {
                using var source = entry.Open();
                using var copy = new MemoryStream();
                source.CopyTo(copy);
                return copy.ToArray().AsSpan().SequenceEqual(Png(color));
            });
            var name = target.FullName;
            target.Delete();
            using var writer = zip.CreateEntry(name).Open();
            writer.Write(content);
        }

        return stream.ToArray();
    }

    private static Task<SupplierPreorderParseResultDto> ParseAsync(SupplierPreorderService admin, byte[] workbook) =>
        admin.ParseFileAsync(new MemoryStream(workbook), "Order Form.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", workbook.Length, "257");

    private static async Task<(SupplierPreorderParseResultDto Parsed, SupplierPreorderFormDetailDto Detail)> CreateFromWorkbookAsync(SupplierPreorderService admin, byte[] workbook)
    {
        var parsed = await ParseAsync(admin, workbook);
        var detail = await admin.CreateFormAsync(new SupplierPreorderCreateFormDto
        {
            LocalSupplierCode = "257",
            HolidayType = "Christmas",
            SeasonYear = 2026,
            Title = "Brazco Christmas 2026",
            SourceFileGuid = parsed.SourceFileGuid,
            SheetName = parsed.SheetName,
            HeaderRowNo = parsed.HeaderRowNo,
            HeaderSignature = parsed.HeaderSignature,
            Mapping = parsed.SuggestedMapping,
            Rows = parsed.Rows,
        });
        return (parsed, detail);
    }

    private static async Task ReviseAsync(SupplierPreorderService admin, string formGuid, byte[] workbook)
    {
        var parsed = await ParseAsync(admin, workbook);
        await admin.ApplyRevisionAsync(formGuid, new SupplierPreorderRevisionRequestDto
        {
            SourceFileGuid = parsed.SourceFileGuid,
            SheetName = parsed.SheetName,
            HeaderRowNo = parsed.HeaderRowNo,
            HeaderSignature = parsed.HeaderSignature,
            Mapping = parsed.SuggestedMapping,
            Rows = parsed.Rows,
        });
    }

    private async Task<Dictionary<string, SupplierPreorderFormItem>> ItemsAsync(string formGuid) =>
        (await _db.Queryable<SupplierPreorderFormItem>().Where(i => i.FormGuid == formGuid).ToListAsync()).ToDictionary(i => i.SupplierItemCode);

    /// <summary>这一款在 COS 里的图是什么颜色；没有图返回 null。</summary>
    private string? StoredColor(SupplierPreorderFormItem item)
    {
        if (string.IsNullOrEmpty(item.ImageCosUrl))
        {
            return null;
        }

        using var image = Image.Load<Rgb24>(_store.Objects[item.ImageCosUrl]);
        var pixel = image[image.Width / 2, image.Height / 2];
        return Palette.MinBy(p => Math.Abs(p.Value.R - pixel.R) + Math.Abs(p.Value.G - pixel.G) + Math.Abs(p.Value.B - pixel.B)).Key;
    }
}
