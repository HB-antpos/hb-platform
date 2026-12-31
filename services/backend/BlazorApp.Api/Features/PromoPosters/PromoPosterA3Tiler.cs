using iTextSharp.text;
using iTextSharp.text.pdf;

namespace BlazorApp.Api.Features.PromoPosters;

/// <summary>
/// A3 海报拆成两张 A4 连打（门店打印机只能打 A4），门店剪一刀、盖上、贴好：
/// - 整张 A3 先画进一个 PdfTemplate，两页各自裁出一半，仍是矢量；
/// - 竖版 A3 打成两张横放的 A4（上半 / 下半），横版 A3 打成两张竖放的 A4（左半 / 右半）；
/// - 第 1 张在中缝外多印 9mm 画面作粘贴区；第 2 张在中缝处画裁切虚线，线外的白条印英文说明，
///   画面在虚线外再多印 2mm，剪偏一点也不露白；
/// - 两张在中缝两端的页边都画对位箭头，剪下的边对准箭头即可；
/// - 每边留 6mm 不印内容，避开各种打印机的不可打印区。
/// 沿拼接方向：6（页边）+ 189（半张画面）+ 9（粘贴区）+ 6（页边）= 210mm，正好是 A4 短边，
/// 所以整体缩放 = (210 − 12 − 9) / 210 = 0.9，拼好后画面约 267 × 378mm。
/// 纸上的提示只用英文（海报字体只有拉丁字形），并且都在粘贴区或剪掉的白条上，拼好后看不见。
/// </summary>
internal static class PromoPosterA3Tiler
{
    public const int PagesPerPoster = 2;

    internal const float SafeMm = 6f;
    internal const float OverlapMm = 9f;
    internal const float BleedMm = 2f;
    private const float A4Short = 210f;
    private const float A4Long = 297f;

    /// <summary>A3 画面整体缩放比例（0.9）。</summary>
    internal const float Scale = (A4Short - 2 * SafeMm - OverlapMm) / A4Short;

    /// <summary>半张画面沿拼接方向的长度（189mm）。</summary>
    internal const float HalfMm = A4Short * Scale;

    /// <summary>画面另一边的长度（267.3mm）。</summary>
    internal const float CrossMm = A4Long * Scale;

    /// <summary>第 1 张上中缝距页边（195mm）。</summary>
    internal const float SeamMm = SafeMm + HalfMm;

    /// <summary>第 2 张上裁切线距页边（15mm）。</summary>
    internal const float CutMm = A4Short - SafeMm - HalfMm;

    private const float HintSize = 7f;
    private static readonly BaseColor Hint = PosterCanvas.Hex("#667085");
    private static readonly BaseColor Mark = PosterCanvas.Hex("#17181A");
    private static readonly BaseColor GlueTab = PosterCanvas.Hex("#D0D5DD");

    private static float Pt(float mm) => mm * PromoPosterPdfRenderer.MmToPt;

    /// <summary>每一页的 A4 纸：竖版 A3 用横放的 A4，横版 A3 用竖放的 A4。</summary>
    internal static Rectangle SheetRect(PromoPosterSpec spec) => PromoPosterPdfRenderer.A4Rect(landscape: !spec.Landscape);

    public static void Render(PdfWriter writer, PromoPosterSpec spec, Image? logo, Action<Rectangle> newPage)
    {
        // 拼接方向：竖版 A3 沿纵向拼（上下两半），横版 A3 沿横向拼（左右两半）
        var alongX = spec.Landscape;
        var (a3W, a3H) = PromoPosterPdfRenderer.PosterMm(PromoPosterSize.A3, spec.Orientation);
        var template = writer.DirectContent.CreateTemplate(Pt(a3W), Pt(a3H));
        PromoPosterPdfRenderer.PaintPoster(template, spec, 0, Pt(a3H), Pt(a3W), Pt(a3H), logo);

        var sheet = SheetRect(spec);
        var sheetHmm = sheet.Height / PromoPosterPdfRenderer.MmToPt;
        var crossFrom = (A4Long - CrossMm) / 2;
        var crossTo = crossFrom + CrossMm;
        var item = ItemLabel(spec);

        // 「沿拼接方向 along / 垂直方向 cross」的毫米区间换成 PDF 坐标的矩形（x, y 为左下角）
        (float X, float Y, float W, float H) Box(float a0, float a1, float c0, float c1)
        {
            var (x, top, w, h) = alongX ? (a0, c0, a1 - a0, c1 - c0) : (c0, a0, c1 - c0, a1 - a0);
            return (Pt(x), Pt(sheetHmm - top - h), Pt(w), Pt(h));
        }

        for (var part = 0; part < PagesPerPoster; part++)
        {
            newPage(sheet);
            var cb = writer.DirectContent;
            var first = part == 0;
            var artFrom = first ? SafeMm : CutMm - HalfMm;
            var visibleFrom = first ? SafeMm : CutMm - BleedMm;
            var visibleTo = first ? SeamMm + OverlapMm : A4Short - SafeMm;

            // 画面：只露出本页这一半（第 1 张多露粘贴区，第 2 张多露 2mm 出血）
            var clip = Box(visibleFrom, visibleTo, crossFrom, crossTo);
            var art = Box(artFrom, artFrom + 2 * HalfMm, crossFrom, crossTo);
            cb.SaveState();
            cb.Rectangle(clip.X, clip.Y, clip.W, clip.H);
            cb.Clip();
            cb.NewPath();
            cb.AddTemplate(template, Scale, 0, 0, Scale, art.X, art.Y);
            cb.RestoreState();

            var mark = first ? SeamMm : CutMm;
            if (first)
            {
                // 粘贴区在两侧页边各画一块灰色标签，画面里不加底色（第 2 张贴歪 1–2mm 时露出的仍是画面）
                GlueTabs(cb, Box(SeamMm, SeamMm + OverlapMm, SafeMm, crossFrom - 1.5f), Box(SeamMm, SeamMm + OverlapMm, crossTo + 1.5f, A4Long - SafeMm));
            }
            else
            {
                CutLine(cb, Box(CutMm, CutMm, SafeMm, A4Long - SafeMm));
            }
            Arrows(cb, mark, crossFrom, crossTo, Box);

            var text = first
                ? $"1/2 {(alongX ? "LEFT" : "TOP")}  ·  {item}  |  GLUE AREA - LAY SHEET 2 OVER THIS STRIP, ITS CUT EDGE ON THE ARROWS"
                : $"2/2 {(alongX ? "RIGHT" : "BOTTOM")}  ·  {item}  |  CUT ALONG THE DASHED LINE, THEN LAY THIS SHEET OVER THE GLUE AREA OF SHEET 1";
            var centerAlong = first ? SeamMm + OverlapMm / 2 : (SafeMm + CutMm - BleedMm) / 2;
            HintText(cb, text, Box(centerAlong, centerAlong, A4Long / 2, A4Long / 2), alongX);
        }
    }

    /// <summary>说明文字里用来配对两张纸的标识：有货号用货号，否则用品名（只留 ASCII，避免字体缺字）。</summary>
    private static string ItemLabel(PromoPosterSpec spec)
    {
        if (!string.IsNullOrWhiteSpace(spec.ItemNumber)) return $"Item {spec.ItemNumber}";
        var ascii = new string(spec.Title.Where(ch => ch is >= ' ' and <= '~').ToArray()).Trim();
        return ascii.Length > 32 ? ascii[..32].TrimEnd() + "..." : ascii;
    }

    private static void GlueTabs(PdfContentByte cb, (float X, float Y, float W, float H) a, (float X, float Y, float W, float H) b)
    {
        cb.SaveState();
        cb.SetColorFill(GlueTab);
        cb.Rectangle(a.X, a.Y, a.W, a.H);
        cb.Rectangle(b.X, b.Y, b.W, b.H);
        cb.Fill();
        cb.RestoreState();
    }

    private static void CutLine(PdfContentByte cb, (float X, float Y, float W, float H) line)
    {
        cb.SaveState();
        cb.SetColorStroke(Mark);
        cb.SetLineWidth(0.6f);
        cb.SetLineDash(3f, 2f, 0);
        cb.MoveTo(line.X, line.Y);
        cb.LineTo(line.X + line.W, line.Y + line.H);
        cb.Stroke();
        cb.RestoreState();
    }

    /// <summary>中缝（第 1 张）或裁切线（第 2 张）两端的页边各画一条短线和一个指向画面的三角，用来对位。</summary>
    private static void Arrows(PdfContentByte cb, float along, float crossFrom, float crossTo,
        Func<float, float, float, float, (float X, float Y, float W, float H)> box)
    {
        cb.SaveState();
        cb.SetColorStroke(Mark);
        cb.SetColorFill(Mark);
        cb.SetLineWidth(0.6f);
        foreach (var (outer, tip, dir) in new[] { (SafeMm, crossFrom - 1.2f, 1f), (A4Long - SafeMm, crossTo + 1.2f, -1f) })
        {
            var line = box(along, along, outer, tip);
            cb.MoveTo(line.X, line.Y);
            cb.LineTo(line.X + line.W, line.Y + line.H);
            cb.Stroke();
            // 三角形：尖端在 tip，底边在 tip − 3mm（朝页边），半宽 1.6mm
            var baseCross = tip - dir * 3f;
            var p1 = box(along, along, tip, tip);
            var p2 = box(along - 1.6f, along - 1.6f, baseCross, baseCross);
            var p3 = box(along + 1.6f, along + 1.6f, baseCross, baseCross);
            cb.MoveTo(p1.X, p1.Y);
            cb.LineTo(p2.X, p2.Y);
            cb.LineTo(p3.X, p3.Y);
            cb.ClosePath();
            cb.Fill();
        }
        cb.RestoreState();
    }

    /// <summary>居中的一行小字；沿横向拼接时（横版 A3）文字转 90° 竖排。</summary>
    private static void HintText(PdfContentByte cb, string text, (float X, float Y, float W, float H) center, bool rotate)
    {
        var font = PromoPosterAssets.ArchivoSemiBold;
        var capOffset = font.GetFontDescriptor(BaseFont.CAPHEIGHT, HintSize) / 2;
        cb.SaveState();
        cb.BeginText();
        cb.SetFontAndSize(font, HintSize);
        cb.SetColorFill(Hint);
        if (rotate) cb.ShowTextAligned(PdfContentByte.ALIGN_CENTER, text, center.X + capOffset, center.Y, 90);
        else cb.ShowTextAligned(PdfContentByte.ALIGN_CENTER, text, center.X, center.Y - capOffset, 0);
        cb.EndText();
        cb.RestoreState();
    }
}
