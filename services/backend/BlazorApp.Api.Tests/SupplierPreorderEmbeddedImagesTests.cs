using System.IO.Compression;
using System.Text;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Api.Services.React.SupplierPreorders;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Metadata.Profiles.Exif;
using SixLabors.ImageSharp.PixelFormats;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 原表里直接贴的图归到哪一行：手写最小 xlsx，版面都是 2026 年 Brazco / Dats / KFC 原表里真实出现过的情况。
/// 每张图一个纯色，看取出来的颜色就知道拿的是哪一张。
/// </summary>
public sealed class SupplierPreorderEmbeddedImagesTests
{
    // 默认行高 100 磅、列宽 20 字符（105 磅），下面用小数表示图在格子里的位置
    private const double RowHeight = 100;
    private const double ColumnWidth = 105;

    private static readonly Dictionary<string, Rgb24> Palette = new()
    {
        ["red"] = new(255, 0, 0), ["green"] = new(0, 160, 0), ["blue"] = new(0, 0, 255), ["yellow"] = new(255, 230, 0), ["white"] = new(255, 255, 255),
    };

    [Fact]
    public void 一行一张图_归压得最多的那一行_表头上的logo不要_没图的行返回空()
    {
        using var images = Open(
            Picture("green", 1.1, 1.9),
            Picture("red", 2.1, 2.9),
            Picture("blue", 2.9, 3.8)); // 顶边压到上一行一点

        Assert.Equal(new[] { 2, 3 }, images.Rows.Order());
        Assert.Equal(new[] { 1 }, images.Columns);
        Assert.Equal(("red", "blue", null), (ColorOf(images, 2), ColorOf(images, 3), ColorOf(images, 4)));
    }

    [Fact]
    public void 同一行有几张图_取最大的_组合图形也一样()
    {
        var group = Picture("green", 3.1, 3.9)
            .Replace("<xdr:pic>", "<xdr:grpSp><xdr:pic>")
            .Replace("</xdr:pic>", "</xdr:pic>" + Shape("yellow", size: 900) + "</xdr:grpSp>");
        using var images = Open(Picture("red", 2.1, 2.4), Picture("blue", 2.2, 2.9), group);

        Assert.Equal(("blue", "yellow"), (ColorOf(images, 2), ColorOf(images, 3)));
    }

    /// <summary>「随单元格移动但不改变大小」的图在隐藏行里时，Excel 把终点记到后面第一个可见行。</summary>
    [Fact]
    public void 筛选隐藏了几行_图仍归原来那一行()
    {
        using var images = OpenSheet(
            rows: """<row r="3" hidden="1"/><row r="4" hidden="1"/>""",
            drawings: new[]
            {
                Picture("red", 3.1, 5.8, editAs: "oneCell"),
                Picture("blue", 4.1, 5.8, editAs: "oneCell"),
                Picture("green", 5.1, 5.9),
            });

        Assert.Equal(("red", "blue", "green"), (ColorOf(images, 3), ColorOf(images, 4), ColorOf(images, 5)));
        Assert.Equal(3, images.Rows.Count);
    }

    [Fact]
    public void 起点偏移比行高还大_图其实在下一行()
    {
        using var images = OpenSheet(rows: """<row r="2" ht="50"/>""", drawings: new[] { Picture("red", 2.8, 3.9) });

        Assert.Equal((null, "red"), (ColorOf(images, 2), ColorOf(images, 3)));
    }

    [Fact]
    public void 几行合并成一格的共用一张图_没合并但整行被盖住的也用_矮得多的行不算()
    {
        using var images = OpenSheet(
            rows: """<row r="9" ht="20"/>""",
            merges: """<mergeCells><mergeCell ref="B2:B4"/><mergeCell ref="B8:C8"/></mergeCells>""",
            drawings: new[]
            {
                Picture("red", 3.1, 3.9),      // 合并格 B2:B4 里只贴了一张
                Picture("blue", 5.05, 7.95),   // 没合并，一张大图从第 5 行盖到第 7 行
                Picture("yellow", 8.1, 10.05), // 第 8 行的图往下多出一点，正好盖满很矮的第 9 行
            });

        Assert.Equal(("red", "red", "red"), (ColorOf(images, 2), ColorOf(images, 3), ColorOf(images, 4)));
        Assert.Equal(("blue", "blue", "blue"), (ColorOf(images, 5), ColorOf(images, 6), ColorOf(images, 7)));
        Assert.Equal(("yellow", null, null), (ColorOf(images, 8), ColorOf(images, 9), ColorOf(images, 10)));
    }

    /// <summary>Dats 日记本：B 列是去年款，C 列是今年款。</summary>
    [Fact]
    public void 两列都有图_选了图片列就只取那一列_没选取大的()
    {
        var drawings = new[]
        {
            Picture("red", 2.05, 2.95), Picture("blue", 2.2, 2.8, left: 2.1, right: 2.9),
            Picture("green", 3.1, 3.9), // 第 3 行只有去年款
        };

        using var thisYear = OpenSheet(imageColumn: 2, drawings: drawings);
        Assert.Equal(("blue", null), (ColorOf(thisYear, 2), ColorOf(thisYear, 3)));
        Assert.Equal(new[] { 1, 2 }, thisYear.Columns);

        using var any = OpenSheet(imageColumn: null, drawings: drawings);
        Assert.Equal(("red", "green"), (ColorOf(any, 2), ColorOf(any, 3)));

        using var wrong = OpenSheet(imageColumn: 5, drawings: drawings);
        Assert.Empty(wrong.Rows);
        Assert.Equal(new[] { 1, 2 }, wrong.Columns);
    }

    [Fact]
    public void 图被拉宽到右边一列_仍算图片列的_只蹭到一点的不算()
    {
        using var images = Open(Picture("red", 2.1, 2.9, left: 1.5, right: 2.9), Picture("blue", 3.1, 3.9, left: 1.9, right: 2.9));

        Assert.Equal(("red", null), (ColorOf(images, 2), ColorOf(images, 3)));
    }

    [Fact]
    public void 压成一条线的和隐藏的图不要()
    {
        using var images = OpenSheet(imageColumn: null, drawings: new[]
        {
            Picture("red", 2.1, 2.9, left: 1.5, right: 1.501),
            Picture("blue", 3.1, 3.9).Replace("name=\"p\"", "name=\"p\" hidden=\"1\""),
        });

        Assert.Empty(images.Rows);
        Assert.Empty(images.Columns);
    }

    [Fact]
    public void 裁剪翻转旋转后_和Excel里看到的一样()
    {
        using var halves = new Image<Rgb24>(40, 20, Palette["red"]);
        for (var x = 20; x < 40; x++) for (var y = 0; y < 20; y++) halves[x, y] = Palette["blue"]; // 左红右蓝
        using var images = OpenSheet(media: ("halves", Png(halves)), drawings: new[]
        {
            Picture("halves", 2.1, 2.9, fill: """<a:srcRect r="50000"/>"""),
            Picture("halves", 3.1, 3.9, transform: """flipH="1" """),
            Picture("halves", 4.1, 4.9, transform: """rot="5400000" """),
            Picture("halves", 5.1, 5.9, transform: """rot="-5400000" """),
        });

        // 每组依次是：宽、高、左上角颜色、右下角颜色
        Assert.Equal((20, 20, "red", "red"), Corners(images, 2));
        Assert.Equal((40, 20, "blue", "red"), Corners(images, 3));
        Assert.Equal((20, 40, "red", "blue"), Corners(images, 4));
        Assert.Equal((20, 40, "blue", "red"), Corners(images, 5));
    }

    [Fact]
    public void 透明底铺白_长边不超过1568_去掉照片自带的方向()
    {
        using var transparent = new Image<Rgba32>(2000, 100, new Rgba32(0, 0, 0, 0));
        transparent.Metadata.ExifProfile = new ExifProfile();
        transparent.Metadata.ExifProfile.SetValue(ExifTag.Orientation, (ushort)6);
        using var images = OpenSheet(media: ("wide", Png(transparent)), drawings: new[] { Picture("wide", 2.1, 2.9) });

        Assert.Equal((1568, 78, "white", "white"), Corners(images, 2));
        using var result = Image.Load(images.RenderJpeg(2)!);
        Assert.Null(result.Metadata.ExifProfile);
    }

    [Fact]
    public void 图片坏了抛转存认得的异常_工作表不存在直接报错_没有图的表也能打开()
    {
        using var broken = OpenSheet(media: ("broken", new byte[] { 1, 2, 3, 4 }), drawings: new[] { Picture("broken", 2.1, 2.9), Picture("red", 3.1, 3.9) });
        Assert.Throws<ProductImageFetchException>(() => broken.RenderJpeg(2));
        Assert.Equal("red", ColorOf(broken, 3));

        Assert.Throws<InvalidDataException>(() => SupplierPreorderEmbeddedImages.Open(Workbook("", "", Array.Empty<string>(), null), "别的表", 1, null));

        using var plain = SupplierPreorderEmbeddedImages.Open(Workbook("", "", null, null), "Order Form", 1, null);
        Assert.Empty(plain.Rows);
    }

    [Fact]
    public async Task 表里嵌的其它格式和畸形图片_按读不出来处理_不卡住_好的那几行照常出图()
    {
        // 只认 JPEG / PNG / WebP（见 UntrustedImage）：嵌在表里的 GIF、BMP、TIFF 这一行按「读不出来」记失败，
        // 不再把文件交给已停止维护的解码器；同一张表里别的行不受影响。
        foreach (var (name, bytes) in UntrustedImageTestSupport.OtherFormats(20, 20))
        {
            using var other = OpenSheet(media: ("other", bytes), drawings: new[] { Picture("other", 2.1, 2.9), Picture("red", 3.1, 3.9) });
            var ex = Assert.Throws<ProductImageFetchException>(() => other.RenderJpeg(2));
            Assert.True(ex.Message == "原表里的图片读不出来", $"{name}: {ex.Message}");
            Assert.Equal("red", ColorOf(other, 3));
        }

        // 公告里的 BigTIFF（24 字节）：以前在识别阶段就空转不返回。
        using var stalling = OpenSheet(media: ("stall", UntrustedImageTestSupport.BigTiffWithHugeEntryCount()), drawings: new[] { Picture("stall", 2.1, 2.9) });
        await Assert.ThrowsAsync<ProductImageFetchException>(() => UntrustedImageTestSupport.WithinBudgetAsync(() => stalling.RenderJpeg(2)));

        // 带畸形文字块的 PNG：图片本身是好的，照常出图，只是不能再卡住。
        using var blue = new Image<Rgb24>(20, 20, Palette["blue"]);
        var media = UntrustedImageTestSupport.PngWithStallingLegacyExif(Png(blue));
        using var legacy = OpenSheet(media: ("legacy", media), drawings: new[] { Picture("legacy", 2.1, 2.9) });
        Assert.NotNull(await UntrustedImageTestSupport.WithinBudgetAsync(() => legacy.RenderJpeg(2)));
        Assert.Equal("blue", ColorOf(legacy, 2));
    }

    // ---------------- 造表 ----------------

    private static SupplierPreorderEmbeddedImages Open(params string[] drawings) => OpenSheet(drawings: drawings);

    /// <summary>默认第 1 行是表头，图片列是 B。</summary>
    private static SupplierPreorderEmbeddedImages OpenSheet(string[] drawings, int? imageColumn = 1, string rows = "", string merges = "", (string Name, byte[] Content)? media = null) =>
        SupplierPreorderEmbeddedImages.Open(Workbook(rows, merges, drawings, media), "Order Form", 1, imageColumn);

    /// <summary>一张图。行号从 1 起、列从 0 起（与 SourceRowNo、列映射一致），小数部分是在这一格里的位置：2.1 = 第 2 行往下 10%。</summary>
    private static string Picture(string media, double top, double bottom, double left = 1.1, double right = 1.9, string editAs = "twoCell", string fill = "", string transform = "") =>
        $"""
        <xdr:twoCellAnchor editAs="{editAs}">
          <xdr:from>{Marker("col", left, ColumnWidth)}{Marker("row", top - 1, RowHeight)}</xdr:from>
          <xdr:to>{Marker("col", right, ColumnWidth)}{Marker("row", bottom - 1, RowHeight)}</xdr:to>
          {Shape(media, 100, fill, transform)}
        </xdr:twoCellAnchor>
        """;

    private static string Shape(string media, int size, string fill = "", string transform = "") =>
        $"""<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="p"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="{media}"/>{fill}</xdr:blipFill><xdr:spPr><a:xfrm {transform}><a:ext cx="{size}" cy="{size}"/></a:xfrm></xdr:spPr></xdr:pic>""";

    private static string Marker(string axis, double position, double size)
    {
        var index = (int)Math.Floor(position);
        return $"<xdr:{axis}>{index}</xdr:{axis}><xdr:{axis}Off>{(long)Math.Round((position - index) * size * 12700)}</xdr:{axis}Off>";
    }

    /// <summary>drawings 为 null 时工作表不带绘图部件。</summary>
    private static byte[] Workbook(string rows, string merges, string[]? drawings, (string Name, byte[] Content)? media)
    {
        const string officeRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        var files = Palette.ToDictionary(p => p.Key, p => { using var image = new Image<Rgb24>(20, 20, p.Value); return Png(image); });
        if (media is { } extra)
        {
            files[extra.Name] = extra.Content;
        }

        using var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string path, byte[] content)
            {
                using var entry = zip.CreateEntry(path).Open();
                entry.Write(content);
            }

            void AddXml(string path, string xml) => Add(path, Encoding.UTF8.GetBytes(xml));
            void AddRels(string path, IEnumerable<(string Id, string Type, string Target)> rels) => AddXml(path,
                $"""<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{string.Concat(rels.Select(r => $"""<Relationship Id="{r.Id}" Type="{officeRel}/{r.Type}" Target="{r.Target}"/>"""))}</Relationships>""");

            AddXml("xl/workbook.xml", $"""<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="{officeRel}"><sheets><sheet name="Order Form" sheetId="1" r:id="rId1"/></sheets></workbook>""");
            AddRels("xl/_rels/workbook.xml.rels", new[] { ("rId1", "worksheet", "worksheets/sheet1.xml") });
            AddXml("xl/worksheets/sheet1.xml", $"""<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetFormatPr defaultRowHeight="100" defaultColWidth="20"/><sheetData>{rows}</sheetData>{merges}</worksheet>""");
            if (drawings is not null)
            {
                AddRels("xl/worksheets/_rels/sheet1.xml.rels", new[] { ("rId1", "drawing", "../drawings/drawing1.xml") });
                AddXml("xl/drawings/drawing1.xml", $"""<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{officeRel}">{string.Concat(drawings)}</xdr:wsDr>""");
                // 相对路径和从根开始的路径，两种写法都真实存在
                AddRels("xl/drawings/_rels/drawing1.xml.rels", files.Keys.Select((name, index) => (name, "image", index % 2 == 0 ? $"../media/{name}.png" : $"/xl/media/{name}.png")));
            }

            foreach (var (name, content) in files)
            {
                Add($"xl/media/{name}.png", content);
            }
        }

        return stream.ToArray();
    }

    private static byte[] Png(Image image)
    {
        using var stream = new MemoryStream();
        image.SaveAsPng(stream);
        return stream.ToArray();
    }

    private static string? ColorOf(SupplierPreorderEmbeddedImages images, int rowNo)
    {
        if (images.RenderJpeg(rowNo) is not { } jpeg)
        {
            return null;
        }

        using var image = Image.Load<Rgb24>(jpeg);
        return Name(image[image.Width / 2, image.Height / 2]);
    }

    private static (int Width, int Height, string TopLeft, string BottomRight) Corners(SupplierPreorderEmbeddedImages images, int rowNo)
    {
        using var image = Image.Load<Rgb24>(images.RenderJpeg(rowNo)!);
        return (image.Width, image.Height, Name(image[2, 2]), Name(image[image.Width - 3, image.Height - 3]));
    }

    private static string Name(Rgb24 pixel) =>
        Palette.MinBy(p => Math.Abs(p.Value.R - pixel.R) + Math.Abs(p.Value.G - pixel.G) + Math.Abs(p.Value.B - pixel.B)).Key;
}
