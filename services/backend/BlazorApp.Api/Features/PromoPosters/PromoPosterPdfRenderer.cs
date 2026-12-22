using iTextSharp.text;
using iTextSharp.text.pdf;

namespace BlazorApp.Api.Features.PromoPosters;

/// <summary>
/// 把海报规格排成 PDF：
/// - 不拼版：每张海报单独一页，页面为该海报的实际纸张尺寸（横版页面横放，A3 即整页 A3）；
/// - 拼版：A4 每张一页；A5 两张、A6 四张、A7 八张拼到一张 A4，格子之间画虚线裁切线；横版的行列与 A4 朝向正好与竖版互换；
///   A3 拆成两张 A4 连打后拼接（见 <see cref="PromoPosterA3Tiler"/>）。
/// A 系列纸张正好对半分，拼版后没有缝隙；海报自带 4–6mm 白边，裁切线落在白边上，普通打印机的不可打印区也不会切到内容。
/// 拼版时按「尺寸 + 方向」分组（保持首次出现的顺序），不同组不会排在同一页。
/// </summary>
public static class PromoPosterPdfRenderer
{
    internal const float MmToPt = 72f / 25.4f;
    private static readonly BaseColor CutLine = PosterCanvas.Hex("#98A2B3");

    /// <summary>纸张尺寸（毫米，纵向）。</summary>
    internal static (float W, float H) PaperMm(PromoPosterSize size) => size switch
    {
        PromoPosterSize.A3 => (297, 420),
        PromoPosterSize.A4 => (210, 297),
        PromoPosterSize.A5 => (148, 210),
        PromoPosterSize.A6 => (105, 148),
        _ => (74, 105),
    };

    /// <summary>海报成品尺寸（毫米）：横版宽高互换。</summary>
    internal static (float W, float H) PosterMm(PromoPosterSize size, PromoPosterOrientation orientation)
    {
        var (w, h) = PaperMm(size);
        return orientation == PromoPosterOrientation.Landscape ? (h, w) : (w, h);
    }

    /// <summary>
    /// A4 至 A7 的拼版方式：每张 A4 几列几行、A4 是否横放。横版海报的行列与 A4 朝向和竖版正好互换
    /// （例如 A5 竖版两张并排在横放的 A4 上，A5 横版两张上下叠在竖放的 A4 上）。A3 不走这里。
    /// </summary>
    internal static (int Cols, int Rows, bool Landscape) Imposition(PromoPosterSize size, PromoPosterOrientation orientation = PromoPosterOrientation.Portrait)
    {
        var (cols, rows, landscape) = size switch
        {
            PromoPosterSize.A4 => (1, 1, false),
            PromoPosterSize.A5 => (2, 1, true),
            PromoPosterSize.A6 => (2, 2, false),
            PromoPosterSize.A7 => (4, 2, true),
            _ => throw new ArgumentOutOfRangeException(nameof(size), size, "A3 拆成两张 A4，不按格子拼版"),
        };
        return orientation == PromoPosterOrientation.Landscape ? (rows, cols, !landscape) : (cols, rows, landscape);
    }

    /// <summary>预计页数，供 App 展示与测试断言；必须与 Render 实际输出一致。</summary>
    public static int CountPages(IReadOnlyList<PromoPosterSpec> specs, bool impose)
    {
        if (!impose) return specs.Count;
        return specs.GroupBy(s => (s.Size, s.Orientation)).Sum(g =>
        {
            if (g.Key.Size == PromoPosterSize.A3) return g.Count() * PromoPosterA3Tiler.PagesPerPoster;
            var (cols, rows, _) = Imposition(g.Key.Size, g.Key.Orientation);
            return (int)Math.Ceiling(g.Count() / (double)(cols * rows));
        });
    }

    public static byte[] Render(IReadOnlyList<PromoPosterSpec> specs, bool impose, bool showLogo = true)
    {
        if (specs.Count == 0) throw new ArgumentException("没有可生成的海报", nameof(specs));

        using var stream = new MemoryStream();
        var first = FirstPageSize(specs, impose);
        using var document = new Document(first, 0, 0, 0, 0);
        var writer = PdfWriter.GetInstance(document, stream);
        document.AddTitle("Hot Bargain promo posters");
        document.AddCreator("HB Platform");
        document.Open();

        // 同一张 logo 在整份文档里只写一次（iText 按 Image 实例复用 XObject）
        var logoBytes = showLogo ? PromoPosterAssets.LogoBytes : null;
        var logo = logoBytes != null ? Image.GetInstance(logoBytes) : null;

        var firstPage = true;
        void NewPage(Rectangle size)
        {
            document.SetPageSize(size);
            // 第一页在 Open 时已按 FirstPageSize 建好；之后每次先设尺寸再换页（每页都会画内容，不会被当成空白页跳过）
            if (!firstPage) document.NewPage();
            else firstPage = false;
        }

        if (!impose)
        {
            foreach (var spec in specs)
            {
                var page = PosterPageRect(spec);
                NewPage(page);
                PaintPoster(writer.DirectContent, spec, 0, page.Height, page.Width, page.Height, logo);
            }
        }
        else
        {
            // 按「尺寸 + 方向」分组（保持首次出现的顺序），每组依次铺满拼版页
            foreach (var group in specs.GroupBy(s => (s.Size, s.Orientation)))
            {
                if (group.Key.Size == PromoPosterSize.A3)
                {
                    foreach (var spec in group) PromoPosterA3Tiler.Render(writer, spec, logo, NewPage);
                    continue;
                }

                var (cols, rows, landscape) = Imposition(group.Key.Size, group.Key.Orientation);
                var sheet = A4Rect(landscape);
                var (cellWmm, cellHmm) = PosterMm(group.Key.Size, group.Key.Orientation);
                var cellW = cellWmm * MmToPt;
                var cellH = cellHmm * MmToPt;
                var gridX = (sheet.Width - cols * cellW) / 2;
                var gridTop = sheet.Height - (sheet.Height - rows * cellH) / 2;
                var perPage = cols * rows;
                var items = group.ToList();
                for (var start = 0; start < items.Count; start += perPage)
                {
                    NewPage(sheet);
                    var cb = writer.DirectContent;
                    var pageItems = items.Skip(start).Take(perPage).ToList();
                    for (var i = 0; i < pageItems.Count; i++)
                    {
                        var col = i % cols;
                        var row = i / cols;
                        PaintPoster(cb, pageItems[i], gridX + col * cellW, gridTop - row * cellH, cellW, cellH, logo);
                    }
                    if (perPage > 1) CutLines(cb, sheet, cols, rows, gridX, gridTop, cellW, cellH);
                }
            }
        }

        document.Close();
        return stream.ToArray();
    }

    /// <summary>第一页尺寸：拼版时第一组就是第一张海报所在的组。</summary>
    private static Rectangle FirstPageSize(IReadOnlyList<PromoPosterSpec> specs, bool impose)
    {
        var spec = specs[0];
        if (!impose) return PosterPageRect(spec);
        if (spec.Size == PromoPosterSize.A3) return PromoPosterA3Tiler.SheetRect(spec);
        return A4Rect(Imposition(spec.Size, spec.Orientation).Landscape);
    }

    private static Rectangle RectMm(float wMm, float hMm) => new(wMm * MmToPt, hMm * MmToPt);

    internal static Rectangle A4Rect(bool landscape) => landscape ? RectMm(297, 210) : RectMm(210, 297);

    private static Rectangle PosterPageRect(PromoPosterSpec spec)
    {
        var (w, h) = PosterMm(spec.Size, spec.Orientation);
        return RectMm(w, h);
    }

    /// <summary>设计稿像素尺寸：A3 沿用 A4 的版式参数（整体放大），横版宽高互换。</summary>
    internal static (float W, float H) DesignSize(PromoPosterSpec spec)
    {
        switch (spec.Style)
        {
            case PromoPosterStyle.Classic:
            {
                var t = ClassicPosterPainter.For(spec.Size, spec.Landscape);
                return (t.W, t.H);
            }
            case PromoPosterStyle.Modern:
            {
                var t = ModernPosterPainter.For(spec.Size, spec.Landscape);
                return (t.W, t.H);
            }
            case PromoPosterStyle.Christmas:
            case PromoPosterStyle.Halloween:
            {
                var t = SeasonalPosterLayout.For(spec.Size, spec.Landscape);
                return (t.W, t.H);
            }
            default:
            {
                var t = LowInkPosterPainter.For(spec.Size, spec.Landscape);
                return (t.W, t.H);
            }
        }
    }

    /// <summary>在 (left, top) 起、宽高为 w×h 点的格子里画一张海报；设计像素按宽高较小比例缩放并居中。</summary>
    internal static void PaintPoster(PdfContentByte cb, PromoPosterSpec spec, float left, float top, float w, float h, Image? logo)
    {
        var (designW, designH) = DesignSize(spec);
        var scale = Math.Min(w / designW, h / designH);
        var offsetX = left + (w - designW * scale) / 2;
        var offsetTop = top - (h - designH * scale) / 2;

        cb.SaveState();
        var canvas = new PosterCanvas(cb, offsetX, offsetTop, scale, logo);
        switch (spec.Style)
        {
            case PromoPosterStyle.Classic: ClassicPosterPainter.Paint(canvas, spec); break;
            case PromoPosterStyle.Modern: ModernPosterPainter.Paint(canvas, spec); break;
            case PromoPosterStyle.Christmas: ChristmasPosterPainter.Paint(canvas, spec); break;
            case PromoPosterStyle.Halloween: HalloweenPosterPainter.Paint(canvas, spec); break;
            default: LowInkPosterPainter.Paint(canvas, spec); break;
        }
        cb.RestoreState();
    }

    private static void CutLines(PdfContentByte cb, Rectangle sheet, int cols, int rows, float gridX, float gridTop, float cellW, float cellH)
    {
        cb.SaveState();
        cb.SetColorStroke(CutLine);
        cb.SetLineWidth(0.75f);
        cb.SetLineDash(2.25f, 2.25f, 0);
        for (var c = 1; c < cols; c++)
        {
            var x = gridX + c * cellW;
            cb.MoveTo(x, 0);
            cb.LineTo(x, sheet.Height);
        }
        for (var r = 1; r < rows; r++)
        {
            var y = gridTop - r * cellH;
            cb.MoveTo(0, y);
            cb.LineTo(sheet.Width, y);
        }
        cb.Stroke();
        cb.RestoreState();
    }
}
