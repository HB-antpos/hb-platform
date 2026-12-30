using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using BlazorApp.Api.Features.EmployeeAvatars;
using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.PosMessages;
using BlazorApp.Api.Services.StoreCash;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.Formats.Png;
using SixLabors.ImageSharp.Formats.Webp;
using SixLabors.ImageSharp.Metadata.Profiles.Exif;
using SixLabors.ImageSharp.PixelFormats;
using Xunit;
using static BlazorApp.Api.Tests.UntrustedImageTestSupport;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 外来图片只能经 <see cref="UntrustedImage"/> 读：只认 JPEG / PNG / WebP，PNG 不读附带信息。
/// 背景：ImageSharp 2.1.13 已停止维护，公告里几十字节的畸形文件能让线程空转、一次申请近 2GB 内存、甚至让整个进程崩溃。
/// 这里验证三件事：入口的配置没被放宽；公告里的样本不再卡住、不再吃内存；主后台没有代码绕开这个入口。
/// 预订单内嵌图和按网址下载这两个入口要搭的东西多，用例分别放在
/// SupplierPreorderEmbeddedImagesTests、ProductImageDescriptionTests 里。
/// </summary>
public sealed class UntrustedImageDecodingTests
{
    // ───────────────────────── 入口本身 ─────────────────────────

    [Fact]
    public void 只登记JPEG_PNG_WebP三种格式()
    {
        AssertOnlyThreeFormats();
    }

    [Fact]
    public void 其它格式一律当成不是图片_哪怕文件本身没问题()
    {
        foreach (var (name, bytes) in OtherFormats())
        {
            // 先确认样本没造错：ImageSharp 的默认配置是认得它的。
            Assert.True(Image.DetectFormat(bytes) is not null, $"{name} 样本应该是一张默认配置能读的正常图片");

            var info = UntrustedImage.Identify(bytes, out var format);

            Assert.True(info is null && format is null, $"{name} 不该被识别成图片");
            Assert.Throws<UnknownImageFormatException>(() => UntrustedImage.Load(bytes).Dispose());
            Assert.Throws<UnknownImageFormatException>(() => UntrustedImage.Load<Rgba32>(bytes).Dispose());
        }
    }

    [Fact]
    public async Task 公告里的TIFF和BMP样本_识别阶段就被拒绝_不卡住也不吃内存()
    {
        // 必须先确认 TIFF / BMP 的解码器没登记，再喂样本：万一有人把它们加回来，
        // 自引用 TIFF 会让测试进程直接崩溃，BMP 会一次申请约 1.8GB。这一步先失败，后面就不会执行。
        AssertOnlyThreeFormats();

        (string Name, byte[] Bytes)[] samples =
        [
            ("BigTIFF 条目数 50 亿", BigTiffWithHugeEntryCount()),
            ("自引用 TIFF", SelfReferencingTiff()),
            ("自引用 TIFF 640x640", SelfReferencingTiff(640)),
            ("BMP 超大调色板", BmpWithHugePalette()),
        ];
        foreach (var (name, bytes) in samples)
        {
            var identified = true;
            var allocated = await AllocatedByAsync(() =>
            {
                identified = UntrustedImage.Identify(bytes, out var format) is not null || format is not null;
                Assert.Throws<UnknownImageFormatException>(() => UntrustedImage.Load(bytes).Dispose());
            });

            Assert.False(identified, $"{name} 不该被识别成图片");
            Assert.True(allocated < AllocationLimitBytes, $"{name} 申请了 {allocated >> 20} MB 内存");
        }
    }

    [Fact]
    public async Task PNG里的旧式EXIF文字块_数据比声明的短_不卡住_图片照常能读()
    {
        var png = PngWithStallingLegacyExif(ValidPng(8, 6));

        var info = await WithinBudgetAsync(() => UntrustedImage.Identify(png, out _));
        var decoded = await WithinBudgetAsync(() =>
        {
            using var image = UntrustedImage.Load<Rgba32>(png);
            return (image.Width, image.Height, image[7, 5]);
        });

        Assert.Equal((8, 6), (info!.Width, info.Height));
        Assert.Equal((8, 6, new Rgba32(255, 255, 90, 255)), decoded);
    }

    [Fact]
    public async Task PNG里的旧式EXIF文字块_声明长度20亿_不申请大内存()
    {
        var png = PngWithHugeLegacyExif(ValidPng(8, 6));

        var allocated = await AllocatedByAsync(() =>
        {
            Assert.NotNull(UntrustedImage.Identify(png));
            UntrustedImage.Load(png).Dispose();
        });

        Assert.True(allocated < AllocationLimitBytes, $"申请了 {allocated >> 20} MB 内存");
    }

    [Fact]
    public void 正常图片不受影响_JPEG的拍摄方向照常读_PNG只是不读附带信息()
    {
        // JPEG：手机照片靠 EXIF 标方向，各入口的「转正」都依赖它，必须照常读到。
        using var photo = new Image<Rgb24>(40, 20, new Rgb24(200, 80, 40));
        photo.Metadata.ExifProfile = new ExifProfile();
        photo.Metadata.ExifProfile.SetValue(ExifTag.Orientation, (ushort)6);
        using (var jpeg = UntrustedImage.Load(Save(photo, new JpegEncoder()), out var jpegFormat))
        {
            Assert.Equal("image/jpeg", jpegFormat.DefaultMimeType);
            Assert.Equal((ushort)6, jpeg.Metadata.ExifProfile?.GetValue(ExifTag.Orientation)?.Value);
        }

        // PNG：像素（含半透明）原样；附带信息不读是已知的取舍，PNG 自带的方向因此不再生效。
        using var drawing = new Image<Rgba32>(4, 2, new Rgba32(10, 120, 200, 128));
        drawing[0, 0] = new Rgba32(0, 0, 0, 0);
        drawing.Metadata.ExifProfile = new ExifProfile();
        drawing.Metadata.ExifProfile.SetValue(ExifTag.Orientation, (ushort)6);
        using (var png = UntrustedImage.Load<Rgba32>(Save(drawing, new PngEncoder())))
        {
            Assert.Equal((4, 2), (png.Width, png.Height));
            Assert.Equal(new Rgba32(0, 0, 0, 0), png[0, 0]);
            Assert.Equal(new Rgba32(10, 120, 200, 128), png[3, 1]);
            Assert.Null(png.Metadata.ExifProfile);
        }

        // PNG 调色板模式的透明色记在单独的数据块里，不属于「附带信息」，不能跟着丢。
        using var sticker = new Image<Rgba32>(4, 2, new Rgba32(255, 0, 0, 255));
        sticker[0, 0] = new Rgba32(0, 0, 0, 0);
        using (var palette = UntrustedImage.Load<Rgba32>(Save(sticker, new PngEncoder { ColorType = PngColorType.Palette })))
        {
            Assert.Equal(0, palette[0, 0].A);
            Assert.Equal((255, 255), (palette[3, 1].R, palette[3, 1].A));
        }

        // WebP：员工资料、现金存单、收银屏消息都允许上传。
        var webp = Encode(8, 6, new WebpEncoder());
        var webpInfo = UntrustedImage.Identify(webp, out var webpFormat);
        Assert.Equal(("image/webp", 8, 6), (webpFormat?.DefaultMimeType, webpInfo!.Width, webpInfo.Height));
        UntrustedImage.Load(webp).Dispose();
    }

    // ───────────────────────── 各业务入口 ─────────────────────────

    [Fact]
    public async Task 现金存单_员工资料照片_收银屏消息图片_其它格式不收_畸形文件不卡住()
    {
        // 文件没问题、声明的类型也和内容对得上：以前内容校验会放行，现在一律不收。
        foreach (var (name, bytes) in OtherFormats())
        {
            var declared = Image.DetectFormat(bytes).DefaultMimeType;
            Assert.False(StoreCashImageRules.MatchesImageContent(bytes, declared), $"现金存单不该收 {name}");
            Assert.False(EmployeeProfileImageRules.MatchesImageContent(bytes, declared, "identity"), $"员工资料不该收 {name}");
            Assert.True(PosMessageRules.ReadImageSize(bytes, declared) is null, $"收银屏消息不该收 {name}");
        }

        var bigTiff = BigTiffWithHugeEntryCount();
        Assert.False(await WithinBudgetAsync(() => StoreCashImageRules.MatchesImageContent(bigTiff, "image/tiff")));
        Assert.False(await WithinBudgetAsync(() => EmployeeProfileImageRules.MatchesImageContent(bigTiff, "image/tiff", "identity")));
        Assert.Null(await WithinBudgetAsync(() => PosMessageRules.ReadImageSize(bigTiff, "image/tiff")));

        // 带畸形文字块的 PNG：图片本身是好的，校验照常通过，只是不能再卡住。
        var png = PngWithStallingLegacyExif(ValidPng(8, 6));
        Assert.True(await WithinBudgetAsync(() => StoreCashImageRules.MatchesImageContent(png, "image/png")));
        Assert.True(await WithinBudgetAsync(() => EmployeeProfileImageRules.MatchesImageContent(png, "image/png", "avatar")));
        Assert.Equal((8, 6), await WithinBudgetAsync(() => PosMessageRules.ReadImageSize(png, "image/png")));
    }

    [Fact]
    public async Task 监护人签名_不用登录的入口_畸形PNG不卡住()
    {
        const string prefix = "data:image/png;base64,";
        var signature = Convert.FromBase64String(EmployeeMinorComplianceDocumentTests.Signature()[prefix.Length..]);
        var data = prefix + Convert.ToBase64String(PngWithStallingLegacyExif(signature));

        var accepted = await WithinBudgetAsync(() => EmployeeMinorComplianceDocumentBuilder.DecodeSignature(data));

        Assert.NotEmpty(accepted);
    }

    [Fact]
    public async Task 抓拍和名单缩略图_其它格式不收_畸形文件不卡住()
    {
        foreach (var (name, bytes) in OtherFormats())
        {
            Assert.True(FaceThumbnailService.MakeThumbnail(bytes) is null, $"缩略图不该读 {name}");
        }

        Assert.Null(await WithinBudgetAsync(() => FaceThumbnailService.MakeThumbnail(BigTiffWithHugeEntryCount())));

        var thumbnail = await WithinBudgetAsync(() => FaceThumbnailService.MakeThumbnail(PngWithStallingLegacyExif(ValidPng(300, 600))));
        var info = Image.Identify(thumbnail!);
        Assert.Equal((64, 128), (info.Width, info.Height));
    }

    [Fact]
    public async Task 员工头像_其它格式不收_畸形文件不卡住()
    {
        using var inspector = new EmployeeAvatarPhotoInspector(
            Mock.Of<IOptionsMonitor<EmployeeAvatarOptions>>(item => item.CurrentValue == new EmployeeAvatarOptions()),
            NullLogger<EmployeeAvatarPhotoInspector>.Instance);

        // 尺寸够大、文件也没问题，以前会被当成照片处理；现在不是三种格式就不收。
        foreach (var (name, bytes) in OtherFormats(600, 800))
        {
            Assert.True(inspector.Inspect(bytes) is null, $"头像不该收 {name}");
        }

        Assert.Null(await WithinBudgetAsync(() => inspector.Inspect(BigTiffWithHugeEntryCount())));

        var inspection = await WithinBudgetAsync(() => inspector.Inspect(PngWithStallingLegacyExif(ValidPng(600, 800))));
        Assert.NotNull(inspection);
        Assert.NotEmpty(inspection.Photo);
    }

    // ───────────────────────── 不许绕开 ─────────────────────────

    [Fact]
    public void 主后台不能绕开受限入口直接读图()
    {
        var projectRoot = Path.Combine(FindRepoRoot(), "services", "backend", "BlazorApp.Api");
        var entry = Path.Combine("Security", "UntrustedImage.cs");
        // Image.Load / Image.Identify / Image.DetectFormat（含异步和 Image<TPixel>. 写法）；LoadPixelData 读的是现成像素，不经过解码器，不算。
        var direct = new Regex(@"\bImage(<[^>]+>)?\.(Identify|IdentifyAsync|Load|LoadAsync|DetectFormat|DetectFormatAsync)\b", RegexOptions.CultureInvariant);
        var separator = Path.DirectorySeparatorChar;

        var violations = Directory
            .EnumerateFiles(projectRoot, "*.cs", SearchOption.AllDirectories)
            .Select(path => (Path: path, Relative: Path.GetRelativePath(projectRoot, path)))
            .Where(file => !file.Relative.StartsWith($"bin{separator}", StringComparison.Ordinal)
                && !file.Relative.StartsWith($"obj{separator}", StringComparison.Ordinal)
                && !string.Equals(file.Relative, entry, StringComparison.Ordinal))
            .SelectMany(file => File.ReadLines(file.Path)
                .Select((line, index) => (Line: line, Number: index + 1))
                // 整行都是注释的不算：说明文字里提到这几个方法名是正常的。
                .Where(item => !item.Line.TrimStart().StartsWith("//", StringComparison.Ordinal) && direct.IsMatch(item.Line))
                .Select(item => $"{file.Relative}:{item.Number}: {item.Line.Trim()}"))
            .ToArray();

        Assert.True(
            violations.Length == 0,
            "外来图片必须用 BlazorApp.Api.Security.UntrustedImage 读，不能直接调 ImageSharp 的 Image.Load / Image.Identify"
            + "（默认配置会把畸形文件交给已停止维护的解码器）：\n" + string.Join("\n", violations));
    }

    // ───────────────────────── 工具 ─────────────────────────

    private static void AssertOnlyThreeFormats() =>
        Assert.Equal(new[] { "image/jpeg", "image/png", "image/webp" }, UntrustedImage.AllowedMimeTypes);

    private static byte[] Save(Image image, SixLabors.ImageSharp.Formats.IImageEncoder encoder)
    {
        using var stream = new MemoryStream();
        image.Save(stream, encoder);
        return stream.ToArray();
    }

    private static string FindRepoRoot([CallerFilePath] string sourcePath = "")
    {
        var directory = new DirectoryInfo(Path.GetDirectoryName(sourcePath)!);
        while (directory != null)
        {
            var gitPath = Path.Combine(directory.FullName, ".git");
            if (Directory.Exists(gitPath) || File.Exists(gitPath))
            {
                return directory.FullName;
            }

            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("Unable to locate repository root.");
    }
}
