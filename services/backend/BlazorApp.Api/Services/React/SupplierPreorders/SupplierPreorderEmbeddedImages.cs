using System.Globalization;
using System.IO.Compression;
using System.Xml;
using System.Xml.Linq;
using BlazorApp.Api.Features.ProductDescriptions;
using BlazorApp.Api.Security;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Formats.Jpeg;
using SixLabors.ImageSharp.Processing;

namespace BlazorApp.Api.Services.React.SupplierPreorders;

/// <summary>
/// 读原表里直接贴在表格上的图片（Brazco、Dats 的订单表没有图片地址，图都嵌在文件里），并对应到商品行。
/// 直接读 xlsx 里的 drawing 部件：ClosedXML 读不到组合图形里的图，也不给裁剪和旋转。
/// 归属宁缺毋滥（配错图会让分店订错货）：
/// - 图归它主要压着的那一行；这一格是纵向合并的，合并的几行共用；没有自己的图、但整行都被一张大图盖住的，也用那张；
/// - 列映射选了「图片」列就只取那一列的（Dats 日记本并排放着去年款和今年款两列图），没选才不分列；
/// - 同一行有多张取面积最大的；表头及以上的（logo）、隐藏的、压扁到看不见的不要。
/// </summary>
public sealed class SupplierPreorderEmbeddedImages : IDisposable
{
    private const double EmuPerPoint = 12700d;
    private const double DefaultRowHeight = 15d;
    private const double DefaultColumnWidth = 8.43d;

    /// <summary>宽或高不到 3 磅的当看不见：删列、隐藏列之后会留下压成一条线的旧图（KFC 圣诞表有近 200 张）。</summary>
    private const double MinVisiblePoints = 3d;

    /// <summary>图片有这么多压在某一列上，就算这一列的（有的图被拉宽，大半伸到了右边一列）。</summary>
    private const double ColumnShare = 1d / 3;

    /// <summary>一行被盖住这么多，才算「整行都在这张图里」。</summary>
    private const double FullCoverage = 0.9d;

    // 与下载的原图同一口径：解码前先看尺寸防解压炸弹，长边不超过 1568
    private const long MaxDecodedPixels = 50_000_000;
    private const long MaxMediaBytes = 10 * 1024 * 1024;
    private const int MaxEdge = 1568;

    private readonly ZipArchive _zip;
    private readonly Dictionary<int, Picture> _byRow = new();

    private SupplierPreorderEmbeddedImages(ZipArchive zip)
    {
        _zip = zip;
    }

    /// <summary>有图的行号（1 起，与 SourceRowNo 一致）。</summary>
    public IReadOnlyCollection<int> Rows => _byRow.Keys;

    /// <summary>表头以下出现过图片的列（0 起，与列映射一致）。</summary>
    public IReadOnlyList<int> Columns { get; private set; } = Array.Empty<int>();

    public void Dispose() => _zip.Dispose();

    /// <summary>打开原表并算好每一行用哪张图。工作表不存在或文件损坏时抛 InvalidDataException。</summary>
    public static SupplierPreorderEmbeddedImages Open(byte[] workbook, string? sheetName, int headerRowNo, int? imageColumn)
    {
        var zip = new ZipArchive(new MemoryStream(workbook, writable: false), ZipArchiveMode.Read);
        try
        {
            var images = new SupplierPreorderEmbeddedImages(zip);
            images.Load(sheetName, headerRowNo, imageColumn);
            return images;
        }
        catch
        {
            zip.Dispose();
            throw;
        }
    }

    /// <summary>按 Excel 里看到的样子（裁剪、翻转、旋转）输出 JPEG；这一行没有图时返回 null，图片读不出来抛 ProductImageFetchException。</summary>
    public byte[]? RenderJpeg(int rowNo)
    {
        if (!_byRow.TryGetValue(rowNo, out var picture))
        {
            return null;
        }

        try
        {
            return Render(ReadMedia(picture.MediaPath), picture);
        }
        catch (Exception ex) when (ex is ImageFormatException or NotSupportedException or InvalidDataException)
        {
            throw new ProductImageFetchException("原表里的图片读不出来", ex);
        }
    }

    private static byte[] Render(byte[] media, Picture picture)
    {
        // 图片是别人做的 Excel 里带进来的，读图一律走 UntrustedImage：只认 JPEG / PNG / WebP。
        // 表里嵌的 GIF、BMP、TIFF 会在下面 Load 时按「读不出来」处理（只影响那一行的图，不影响导入其它行）。
        var info = UntrustedImage.Identify(media);
        if (info is not null && (long)info.Width * info.Height > MaxDecodedPixels)
        {
            throw new NotSupportedException("图片尺寸过大");
        }

        using var image = UntrustedImage.Load(media);
        // Excel 只认图形上的旋转，不看照片自带的方向；留着方向信息浏览器会再转一次
        image.Metadata.ExifProfile = null;
        image.Mutate(context =>
        {
            var crop = picture.CropBox(image.Width, image.Height);
            if (crop.Width < image.Width || crop.Height < image.Height)
            {
                context.Crop(crop);
            }

            if (picture.FlipHorizontal)
            {
                context.Flip(FlipMode.Horizontal);
            }

            if (picture.FlipVertical)
            {
                context.Flip(FlipMode.Vertical);
            }

            if (picture.QuarterTurns != 0)
            {
                context.Rotate((RotateMode)(picture.QuarterTurns * 90));
            }

            var size = context.GetCurrentSize();
            if (size.Width > MaxEdge || size.Height > MaxEdge)
            {
                context.Resize(new ResizeOptions { Mode = ResizeMode.Max, Size = new Size(MaxEdge, MaxEdge) });
            }

            // 透明底的 PNG 先铺白再转 JPEG，否则透明处会变黑
            context.BackgroundColor(Color.White);
        });

        using var output = new MemoryStream();
        image.Save(output, new JpegEncoder { Quality = 85 });
        return output.ToArray();
    }

    // ---------------- 归属 ----------------

    private void Load(string? sheetName, int headerRowNo, int? imageColumn)
    {
        var sheetPath = FindSheetPath(sheetName);
        var drawingPaths = ReadRelationships(sheetPath).Values.Where(r => r.Type == "drawing").Select(r => r.Path).ToList();
        if (drawingPaths.Count == 0)
        {
            return;
        }

        var layout = ReadLayout(sheetPath);
        var pictures = drawingPaths
            .SelectMany(path => ReadPictures(path, layout))
            .Where(p => p.Row > headerRowNo)
            .OrderByDescending(p => p.Area)
            .ToList();
        Columns = pictures.Select(p => p.Column).Distinct().OrderBy(c => c).ToList();
        if (imageColumn is int selected)
        {
            pictures = pictures.Where(p => p.IsInColumn(selected)).ToList();
        }

        // 已按面积从大到小排好，先到先得；三轮依次是：自己这一行的 → 合并成一格共用的 → 整行都被盖住的
        foreach (var picture in pictures)
        {
            _byRow.TryAdd(picture.Row, picture);
        }

        foreach (var picture in pictures)
        {
            var merge = layout.VerticalMerges.FirstOrDefault(m => m.Contains(picture.Row, imageColumn ?? picture.Column));
            for (var row = Math.Max(merge?.Top ?? 0, headerRowNo + 1); row <= (merge?.Bottom ?? 0); row++)
            {
                _byRow.TryAdd(row, picture);
            }
        }

        foreach (var picture in pictures)
        {
            foreach (var row in picture.CoveredRows.Where(r => r > headerRowNo))
            {
                _byRow.TryAdd(row, picture);
            }
        }
    }

    private IEnumerable<Picture> ReadPictures(string drawingPath, SheetLayout layout)
    {
        var media = ReadRelationships(drawingPath);
        foreach (var anchor in LoadXml(drawingPath).Descendants().Where(e => e.Name.LocalName is "twoCellAnchor" or "oneCellAnchor"))
        {
            var from = Child(anchor, "from");
            var to = Child(anchor, "to");
            var extent = Child(anchor, "ext");
            if (from is null || (to is null && extent is null))
            {
                continue;
            }

            // 组合图形里有几张图时取最大的一张；位置用整个组合的
            var picture = anchor.Descendants()
                .Where(e => e.Name.LocalName == "pic" && !IsHidden(e))
                .Select(e => (Element: e, Media: ResolveMedia(e, media)))
                .Where(x => x.Media is not null)
                .OrderByDescending(x => ExtentArea(x.Element))
                .FirstOrDefault();
            if (picture.Media is null)
            {
                continue;
            }

            // 「随单元格移动但不改变大小」的图，遇到隐藏行时终点会落到后面的可见行，要用可见尺寸还原它原来有多高
            var keepsSize = Attribute(anchor, "editAs") is "oneCell" or "absolute";
            var vertical = layout.Rows.Locate(Marker(from, "row"), to is null ? null : Marker(to, "row"), Points(Attribute(extent, "cy")), keepsSize);
            var horizontal = layout.Columns.Locate(Marker(from, "col"), to is null ? null : Marker(to, "col"), Points(Attribute(extent, "cx")), keepsSize);
            if (vertical.Length < MinVisiblePoints || horizontal.Length < MinVisiblePoints)
            {
                continue;
            }

            var transform = Child(Child(picture.Element, "spPr"), "xfrm");
            var crop = picture.Element.Descendants().FirstOrDefault(e => e.Name.LocalName == "srcRect");
            yield return new Picture
            {
                MediaPath = picture.Media,
                Vertical = vertical,
                Horizontal = horizontal,
                CropLeft = CropRatio(crop, "l"),
                CropTop = CropRatio(crop, "t"),
                CropRight = CropRatio(crop, "r"),
                CropBottom = CropRatio(crop, "b"),
                FlipHorizontal = IsTrue(Attribute(transform, "flipH")),
                FlipVertical = IsTrue(Attribute(transform, "flipV")),
                QuarterTurns = QuarterTurns(Attribute(transform, "rot")),
            };
        }
    }

    private sealed class Picture
    {
        public required string MediaPath { get; init; }
        public required Extent Vertical { get; init; }
        public required Extent Horizontal { get; init; }
        public double CropLeft { get; init; }
        public double CropTop { get; init; }
        public double CropRight { get; init; }
        public double CropBottom { get; init; }
        public bool FlipHorizontal { get; init; }
        public bool FlipVertical { get; init; }

        /// <summary>顺时针转几个 90°；几度的小倾斜不处理。</summary>
        public int QuarterTurns { get; init; }

        /// <summary>主要压着的行（1 起）和列（0 起）。</summary>
        public int Row => Vertical.Main.Index + 1;
        public int Column => Horizontal.Main.Index;
        public double Area => Vertical.Length * Horizontal.Length;

        /// <summary>整行都在这张图里的行。矮得多的行不算：前一行的图稍微超出一点就会把它盖满，但那不是它的图。</summary>
        public IEnumerable<int> CoveredRows => Vertical.Cells
            .Where(c => c.Overlap >= c.Size * FullCoverage && c.Size * 2 >= Vertical.Main.Size)
            .Select(c => c.Index + 1);

        public bool IsInColumn(int column) => Horizontal.Cells.Any(c => c.Index == column && c.Overlap >= Horizontal.Length * ColumnShare);

        public Rectangle CropBox(int width, int height)
        {
            var left = Math.Min((int)Math.Round(width * CropLeft), width - 1);
            var top = Math.Min((int)Math.Round(height * CropTop), height - 1);
            var right = Math.Max(width - (int)Math.Round(width * CropRight), left + 1);
            var bottom = Math.Max(height - (int)Math.Round(height * CropBottom), top + 1);
            return Rectangle.FromLTRB(left, top, right, bottom);
        }
    }

    // ---------------- 版面：行高、列宽、合并 ----------------

    private sealed record Merge(int Top, int Bottom, int Left, int Right)
    {
        public bool Contains(int row, int column) => row >= Top && row <= Bottom && column >= Left && column <= Right;
    }

    private sealed class SheetLayout
    {
        public Axis Rows { get; } = new(DefaultRowHeight);
        public Axis Columns { get; } = new(ColumnPoints(DefaultColumnWidth));
        public List<Merge> VerticalMerges { get; } = new();
    }

    /// <summary>图片在一个方向上的位置：一共多长，在经过的每一格上压了多长（单位磅，下标从 0 起）。</summary>
    private sealed record Extent(double Length, IReadOnlyList<(int Index, double Size, double Overlap)> Cells)
    {
        /// <summary>压得最多的一格；一样多取靠前的。</summary>
        public (int Index, double Size, double Overlap) Main => Cells.MaxBy(c => c.Overlap);
    }

    /// <summary>一个方向（行或列）上每一格的尺寸。</summary>
    private sealed class Axis
    {
        /// <summary>一张图最多往后量这么多格，防止写坏的尺寸让循环停不下来。</summary>
        private const int MaxSpan = 10_000;

        private readonly Dictionary<int, (double Size, bool Hidden)> _cells = new();
        private double _defaultSize;

        public Axis(double defaultSize)
        {
            _defaultSize = defaultSize;
        }

        public void SetDefault(double? size)
        {
            if (size is > 0)
            {
                _defaultSize = size.Value;
            }
        }

        public void Set(int index, double? size, bool hidden) => _cells[index] = (size is > 0 ? size.Value : _defaultSize, hidden);

        private double Nominal(int index) => _cells.TryGetValue(index, out var cell) ? cell.Size : _defaultSize;

        private double Visible(int index) => _cells.TryGetValue(index, out var cell) && cell.Hidden ? 0 : Nominal(index);

        /// <summary>
        /// 从起点往后按原本的格子大小量出图片压在哪些格上。keepsSize：图片大小不随单元格变，中间的格子被隐藏后，
        /// 终点会落到后面可见的格子里，所以先按可见尺寸算出图有多长，再从起点往后量，才是它原来的位置。
        /// </summary>
        public Extent Locate((int Index, double Offset) from, (int Index, double Offset)? to, double? extent, bool keepsSize)
        {
            var length = to is null ? extent ?? 0 : keepsSize ? Span(from, to.Value, Visible) : 0;
            if (length <= 0 && to is not null)
            {
                length = Span(from, to.Value, Nominal);
            }

            var cells = new List<(int Index, double Size, double Overlap)>();
            var remaining = length;
            for (var index = from.Index; remaining > 0 && index - from.Index <= MaxSpan; index++)
            {
                var size = Nominal(index);
                // 起点偏移可能比这一格还大，Excel 按格子边缘算
                var overlap = Math.Min(index == from.Index ? size - Math.Min(from.Offset, size) : size, remaining);
                cells.Add((index, size, overlap));
                remaining -= overlap;
            }

            return new Extent(length, cells);
        }

        private static double Span((int Index, double Offset) from, (int Index, double Offset) to, Func<int, double> size)
        {
            var length = Math.Min(to.Offset, size(to.Index)) - Math.Min(from.Offset, size(from.Index));
            for (var index = from.Index; index < to.Index && index - from.Index <= MaxSpan; index++)
            {
                length += size(index);
            }

            return length;
        }
    }

    private SheetLayout ReadLayout(string sheetPath)
    {
        var layout = new SheetLayout();
        using var stream = OpenEntry(sheetPath);
        using var reader = XmlReader.Create(stream);
        while (reader.Read())
        {
            if (reader.NodeType != XmlNodeType.Element)
            {
                continue;
            }

            switch (reader.LocalName)
            {
                case "sheetFormatPr":
                    layout.Rows.SetDefault(Number(reader.GetAttribute("defaultRowHeight")));
                    layout.Columns.SetDefault(Number(reader.GetAttribute("defaultColWidth")) is double width ? ColumnPoints(width) : null);
                    break;
                case "col":
                    var columnSize = Number(reader.GetAttribute("width")) is double chars ? ColumnPoints(chars) : (double?)null;
                    var last = Math.Min((int)(Number(reader.GetAttribute("max")) ?? 0), 16_384);
                    for (var column = (int)(Number(reader.GetAttribute("min")) ?? 1); column <= last; column++)
                    {
                        layout.Columns.Set(column - 1, columnSize, IsTrue(reader.GetAttribute("hidden")));
                    }

                    break;
                case "row" when Number(reader.GetAttribute("r")) is double row:
                    layout.Rows.Set((int)row - 1, Number(reader.GetAttribute("ht")), IsTrue(reader.GetAttribute("hidden")));
                    break;
                case "mergeCell" when ParseMerge(reader.GetAttribute("ref")) is { } merge && merge.Bottom > merge.Top:
                    layout.VerticalMerges.Add(merge);
                    break;
            }
        }

        return layout;
    }

    private static Merge? ParseMerge(string? reference)
    {
        var parts = (reference ?? string.Empty).Split(':');
        if (parts.Length != 2)
        {
            return null;
        }

        var (top, left) = ParseCell(parts[0]);
        var (bottom, right) = ParseCell(parts[1]);
        return new Merge(top, bottom, left, right);

        static (int Row, int Column) ParseCell(string cell)
        {
            var letters = cell.TakeWhile(char.IsLetter).Aggregate(0, (value, letter) => value * 26 + char.ToUpperInvariant(letter) - 'A' + 1);
            return (int.TryParse(cell.AsSpan(cell.Count(char.IsLetter)), NumberStyles.None, CultureInfo.InvariantCulture, out var row) ? row : 0, letters - 1);
        }
    }

    // ---------------- 压缩包与 XML ----------------

    private string FindSheetPath(string? sheetName)
    {
        const string workbookPath = "xl/workbook.xml";
        var sheet = LoadXml(workbookPath).Descendants()
            .FirstOrDefault(e => e.Name.LocalName == "sheet" && string.Equals(Attribute(e, "name"), sheetName, StringComparison.OrdinalIgnoreCase));
        var id = sheet?.Attributes().FirstOrDefault(a => a.Name.LocalName == "id" && a.Name.Namespace != XNamespace.None)?.Value;
        return id is not null && ReadRelationships(workbookPath).TryGetValue(id, out var target)
            ? target.Path
            : throw new InvalidDataException($"原表里找不到工作表「{sheetName}」");
    }

    /// <summary>读一个部件的引用关系：Id → 部件路径与类型（外部链接不要）。</summary>
    private Dictionary<string, (string Path, string Type)> ReadRelationships(string partPath)
    {
        var slash = partPath.LastIndexOf('/');
        var folder = partPath[..(slash + 1)];
        var path = $"{folder}_rels/{partPath[(slash + 1)..]}.rels";
        return FindEntry(path) is null
            ? new Dictionary<string, (string, string)>()
            : LoadXml(path).Descendants()
                .Where(e => e.Name.LocalName == "Relationship" && Attribute(e, "TargetMode") != "External" && Attribute(e, "Id") is not null && Attribute(e, "Target") is not null)
                .GroupBy(e => Attribute(e, "Id")!)
                .ToDictionary(
                    g => g.Key,
                    // Target 可能是相对路径（../media/image1.png），也可能从根开始（/xl/media/image1.png）；借 Uri 来拼，主机名没有意义
                    g => (new Uri(new Uri($"http://xlsx/{folder}"), Attribute(g.First(), "Target")!).AbsolutePath.TrimStart('/'), Attribute(g.First(), "Type")?.Split('/')[^1] ?? string.Empty));
    }

    private ZipArchiveEntry? FindEntry(string path) =>
        _zip.GetEntry(path) ?? _zip.Entries.FirstOrDefault(e => string.Equals(e.FullName, Uri.UnescapeDataString(path), StringComparison.OrdinalIgnoreCase));

    private Stream OpenEntry(string path) => (FindEntry(path) ?? throw new InvalidDataException($"原表缺少 {path}")).Open();

    private XDocument LoadXml(string path)
    {
        using var stream = OpenEntry(path);
        using var reader = XmlReader.Create(stream);
        return XDocument.Load(reader);
    }

    private byte[] ReadMedia(string path)
    {
        var entry = FindEntry(path) ?? throw new InvalidDataException($"原表缺少 {path}");
        if (entry.Length > MaxMediaBytes)
        {
            throw new NotSupportedException("图片过大");
        }

        using var stream = entry.Open();
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }

    private static XElement? Child(XElement? parent, string name) => parent?.Elements().FirstOrDefault(e => e.Name.LocalName == name);

    private static string? Attribute(XElement? element, string name) => element?.Attribute(name)?.Value;

    private static bool IsTrue(string? value) => value is "1" or "true";

    private static double? Number(string? value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var number) ? number : null;

    private static double? Points(string? emu) => Number(emu) / EmuPerPoint;

    /// <summary>列宽（字符数）换算成磅：Excel 默认字体一个字符 7 像素，96 像素 = 72 磅。</summary>
    private static double ColumnPoints(double characters) => characters * 7 * 0.75;

    private static (int Index, double Offset) Marker(XElement marker, string axis) =>
        ((int)(Number(Child(marker, axis)?.Value) ?? 0), Math.Max(Points(Child(marker, axis + "Off")?.Value) ?? 0, 0));

    private static bool IsHidden(XElement picture) => IsTrue(Attribute(Child(Child(picture, "nvPicPr"), "cNvPr"), "hidden"));

    private static double ExtentArea(XElement picture)
    {
        var extent = Child(Child(Child(picture, "spPr"), "xfrm"), "ext");
        return (Number(Attribute(extent, "cx")) ?? 0) * (Number(Attribute(extent, "cy")) ?? 0);
    }

    private static string? ResolveMedia(XElement picture, Dictionary<string, (string Path, string Type)> relationships)
    {
        var id = picture.Descendants().FirstOrDefault(e => e.Name.LocalName == "blip")?.Attributes().FirstOrDefault(a => a.Name.LocalName == "embed")?.Value;
        return id is not null && relationships.TryGetValue(id, out var target) ? target.Path : null;
    }

    /// <summary>裁剪比例（原值是十万分比）；负数表示四周留白，按不裁处理。</summary>
    private static double CropRatio(XElement? crop, string side) => Math.Clamp((Number(Attribute(crop, side)) ?? 0) / 100_000d, 0, 1);

    private static int QuarterTurns(string? rotation)
    {
        var turns = (int)Math.Round((Number(rotation) ?? 0) / 5_400_000d) % 4;
        return turns < 0 ? turns + 4 : turns;
    }
}
