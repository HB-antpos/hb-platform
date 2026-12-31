using BlazorApp.Api.Models.Planogram;

namespace BlazorApp.Api.Services.Planogram;

/// <summary>
/// 方案列表的缩略图。整节货架缩到列表行里，商品只剩几个像素，认不出来；
/// 所以只取其中一块：商品最密、又至少看得到几件的地方。
/// </summary>
public sealed partial class PlanogramPlanService
{
    // 宽高比与前端缩略图（96 × 64 像素）一致
    private const double CoverRatio = 1.5;

    // 至少看得到这么多件（露出一半以上才算）才停止放大范围；商品很大时到上限为止
    private const int CoverMinItems = 6;
    private const double CoverMinWidthMm = 240;
    private const double CoverMaxWidthMm = 720;
    private const double CoverWidthStepMm = 60;

    // 一节货架实际挂不下这么多；防止几千个条目叠在同一处时算太久、返回太多
    private const int CoverMaxCandidates = 300;
    private const int CoverMaxItems = 40;

    private readonly record struct CoverBox(PlanogramItem Item, double Left, double Top, double Width, double Height)
    {
        /// <summary>落在取景范围里的面积（mm²）。</summary>
        public double VisibleArea(double x, double y, double width, double height) =>
            Math.Max(0, Math.Min(Left + Width, x + width) - Math.Max(Left, x))
            * Math.Max(0, Math.Min(Top + Height, y + height) - Math.Max(Top, y));
    }

    /// <summary>从第一个有商品的节里取一块；没有能画的商品时返回 null。</summary>
    private static PlanogramCoverDto? BuildCover(
        IReadOnlyList<PlanogramItem> items, IReadOnlyList<LayoutPackageBox> packageBoxes, LayoutLookups lookups)
    {
        if (packageBoxes.Count == 0)
        {
            return null;
        }

        var bay = packageBoxes.Min(box => items[box.ItemIndex].BayIndex);
        var boxes = packageBoxes
            .Where(box => items[box.ItemIndex].BayIndex == bay)
            .Select(box => new CoverBox(items[box.ItemIndex], (double)box.Left, (double)box.Top, (double)box.Width, (double)box.Height))
            .OrderBy(box => box.Top).ThenBy(box => box.Left)
            .Take(CoverMaxCandidates)
            .ToList();

        var (x, y, width, height) = PickCoverWindow(boxes);
        return new PlanogramCoverDto
        {
            WidthMm = width,
            HeightMm = height,
            Items = boxes
                .Where(box => box.VisibleArea(x, y, width, height) > 0)
                .Take(CoverMaxItems)
                .Select(box =>
                {
                    // 有位置的商品一定有陈列参数（没有参数就算不出位置）
                    var spec = lookups.Specs[box.Item.ProductCode];
                    return new PlanogramCoverItemDto
                    {
                        X = Math.Round(box.Left - x, 1),
                        Y = Math.Round(box.Top - y, 1),
                        Width = box.Width,
                        Height = box.Height,
                        Flat = box.Item.ItemType == PlanogramItemTypes.DeckFlat,
                        ProductImage = lookups.ProductImages.GetValueOrDefault(box.Item.ProductCode),
                        DisplayImageUrl = spec.DisplayImageUrl,
                        ImageCrop = ProductDisplaySpecService.ParseImageCrop(spec.ImageCropJson),
                        ImageStatus = spec.ImageStatus,
                    };
                })
                .ToList(),
        };
    }

    /// <summary>每件商品的左上角都当一次起点，从小到大放到看得到足够多件，再在这些范围里挑商品占得最满的。</summary>
    private static (double X, double Y, double Width, double Height) PickCoverWindow(List<CoverBox> boxes)
    {
        var left = boxes.Min(box => box.Left);
        var right = boxes.Max(box => box.Left + box.Width);
        var top = boxes.Min(box => box.Top);
        var bottom = boxes.Max(box => box.Top + box.Height);
        var wanted = Math.Min(CoverMinItems, boxes.Count);

        (double X, double Y, double Width, double Height) best = default;
        var bestFill = -1d;
        foreach (var anchor in boxes)
        {
            for (var width = CoverMinWidthMm; ; width += CoverWidthStepMm)
            {
                var height = width / CoverRatio;
                var x = Align(anchor.Left, left, right, width);
                var y = Align(anchor.Top, top, bottom, height);
                var seen = 0;
                var filled = 0d;
                foreach (var box in boxes)
                {
                    var visible = box.VisibleArea(x, y, width, height);
                    filled += visible;
                    if (visible >= box.Width * box.Height / 2)
                    {
                        seen++;
                    }
                }

                if (seen < wanted && width < CoverMaxWidthMm)
                {
                    continue;
                }

                var fill = filled / (width * height);
                if (fill > bestFill + 0.001)
                {
                    bestFill = fill;
                    best = (x, y, width, height);
                }

                break;
            }
        }

        return best;
    }

    /// <summary>起点尽量用 start，但不取到商品外面的空处；商品还没有取景范围大时居中。</summary>
    private static double Align(double start, double min, double max, double size) =>
        max - min <= size ? (min + max - size) / 2 : Math.Clamp(start, min, max - size);
}
