using System.Globalization;

namespace BlazorApp.Api.Services.Planogram;

// ---------------------------------------------------------------------------------------------------------------
// 校验器的输入模型：只含几何 / 统计需要的字段，不依赖数据库实体，纯函数便于和前端共用同一份夹具测试。
// 单位一律 mm；孔距 / 首孔边距 / 挂钩尺寸是 decimal（允许 25.4 这类英寸换算值）。
// ---------------------------------------------------------------------------------------------------------------

/// <summary>货架型号里与几何有关的字段。板面宽 = 节宽 − 立柱宽，板面高 = 总高 − 底板面离地高。</summary>
public sealed record LayoutShelfInput(
    int BayWidthMm,
    int TotalHeightMm,
    int UprightWidthMm,
    int BaseTopHeightMm,
    decimal HolePitchXMm,
    decimal HolePitchYMm,
    decimal FirstHoleLeftMm,
    decimal FirstHoleTopMm,
    int HoleCols,
    int HoleRows)
{
    public decimal BoardWidthMm => BayWidthMm - UprightWidthMm;

    public decimal BoardHeightMm => TotalHeightMm - BaseTopHeightMm;
}

/// <summary>挂钩型号里与几何 / 承重有关的字段。</summary>
public sealed record LayoutHookInput(
    bool HasPriceTagArm,
    decimal ArmLengthMm,
    decimal DropMm,
    decimal TipReserveMm,
    decimal TagWidthMm,
    decimal TagHeightMm,
    decimal TagBottomAboveArmMm,
    int HoleSpanX,
    int HoleSpanY,
    decimal? LoadKg);

/// <summary>商品陈列参数；<c>RetailPrice</c> 取自 Product.RetailPrice（统计零售总值用）。</summary>
public sealed record LayoutSpecInput(
    int WidthMm,
    int HeightMm,
    int DepthMm,
    int HangHoleOffsetMm,
    int? UnitWeightG,
    IReadOnlyDictionary<string, int>? HookQtyOverrides,
    decimal RetailPrice);

/// <summary>
/// 一个条目。挂钩商品（<c>ItemType = 1</c>）一钩一行；
/// 层板商品（<c>ItemType = 2</c>）一个面位一行：<c>HookModelGuid</c> 为空，<c>HoleRow</c> = 所在层板的行（0 = 底板），
/// <c>HoleCol</c> = 在这一层上左起第几个（只用来排先后），<c>PerHookQty</c> = 这个面位摆几件（空 = 1）。
/// 平放的层板商品（<c>ItemType = 3</c>）字段相同，只是正面图上占的高不是包装高，见 <see cref="PlanogramLayoutValidator.DeckFootprint"/>。
/// </summary>
public sealed record LayoutItemInput(
    string Guid,
    int BayIndex,
    string ProductCode,
    string HookModelGuid,
    int HoleCol,
    int HoleRow,
    int? PerHookQty,
    int ItemType = PlanogramItemTypes.Hook);

/// <summary>一块层板：上表面对齐第 <c>HoleRow</c> 行孔，向下占 <c>ThicknessMm</c>，横向占满板面。</summary>
public sealed record LayoutDeckInput(int BayIndex, int HoleRow, decimal ThicknessMm);

/// <summary>商品间距：左右 / 上下（mm）。</summary>
public sealed record LayoutGaps(int XMm, int YMm);

/// <summary>一件商品的包装在所在节板面上的位置（mm，不含价签）；<c>ItemIndex</c> 是它在输入条目里的下标。</summary>
public sealed record LayoutPackageBox(int ItemIndex, decimal Left, decimal Top, decimal Width, decimal Height);

/// <summary>校验结果：冲突列表 + 统计。</summary>
public sealed class PlanogramLayoutResult
{
    public List<ConflictDto> Conflicts { get; init; } = new();
    public PlanogramStatsDto Stats { get; init; } = new();

    /// <summary>算得出位置的商品（方案列表的缩略图用）；缺参数、孔位越界、所在行没有层板的不在里面。</summary>
    public List<LayoutPackageBox> PackageBoxes { get; init; } = new();

    /// <summary>冲突条数过多时只返回前 <see cref="PlanogramLayoutValidator.MaxConflictsReturned"/> 条；统计里的冲突条目数仍是完整的。</summary>
    public bool Truncated { get; init; }
}

/// <summary>
/// 陈列方案几何校验器（纯函数）。规则逐条对应
/// docs/plans/2026-11-04-planogram-shelf-display-designer.md 附录 B.1，前端 engine/geometry.ts 必须与它逐条一致，
/// 两端共用 apps/web/src/pages/PosAdmin/Planogram/engine/fixtures/layout-cases.json 跑测试防止口径漂移。
///
/// 坐标系：每一节（bay）独立，原点是该节「板面」左上角，x 向右、y 向下；各节之间不互通。
/// 浮点比较容差 0.001 mm：「a &lt; b」写成「a &lt; b − 容差」，「a &gt; b」写成「a &gt; b + 容差」，所以恰好等于间距不算冲突。
///
/// 参与范围（和前端夹具一致）：
/// - BAY_OUT_OF_RANGE 只报告，不阻止该条目继续按自己的节号参与后续判定；
/// - 缺参数 / 缺挂钩型号的条目不参与任何后续判定（含承重与统计里的件数 / 金额 / 占板）；
/// - HOLE_OUT_OF_RANGE 的条目不再参与「几何判定」（占孔冲突、板边、重叠），但承重（OVERLOAD）与统计仍照常计算。
///
/// 层板摆放（二期，docs/plans/2026-12-28-planogram-deck-items.md 第 3 节）：
/// - 层板商品不用挂钩：不判 HOOK_MODEL_MISSING / HOLE_OUT_OF_RANGE / HOOK_HOLE_CLASH / OUT_OF_BOARD / EDGE_GAP / OVERLOAD；
/// - 它的位置是算出来的：同一支撑面上按（HoleCol, 输入顺序）从左到右挨着排，间隔一个左右间距，底边落在支撑面上；
/// - 所在行没有层板 → DECK_MISSING（不再参与几何判定，统计照常）；排到右边放不下 → DECK_OVERFLOW；
///   顶到上一层层板或板顶 → DECK_HEADROOM；挂着的商品压到层板 → DECK_BLOCKED；
/// - OVERLAP 对两类商品一视同仁。没有层板、没有层板商品时，结果与一期逐条相同。
/// </summary>
public static class PlanogramLayoutValidator
{
    /// <summary>浮点比较容差（mm）。</summary>
    internal const decimal Tolerance = 0.001m;

    /// <summary>单次返回的冲突条数上限：防止几千个条目叠在同一位置时成对冲突撑爆内存与响应体。</summary>
    internal const int MaxConflictsReturned = 20000;

    /// <summary>建议每钩挂数 = ⌊(臂长 − 臂端预留) ÷ 包装厚⌋；臂太短或厚度未填时为 0。</summary>
    public static int SuggestPerHookQty(LayoutHookInput hook, LayoutSpecInput spec)
    {
        if (spec.DepthMm <= 0)
        {
            return 0;
        }

        var usable = hook.ArmLengthMm - hook.TipReserveMm;
        return usable <= 0 ? 0 : (int)Math.Floor(usable / spec.DepthMm);
    }

    /// <summary>
    /// 每钩挂数：条目上的值 &gt; 规格里按挂钩型号的覆盖 &gt; 建议值。条目值与覆盖值小于 1 视为没填。
    /// </summary>
    public static int ResolvePerHookQty(LayoutItemInput item, LayoutHookInput hook, LayoutSpecInput spec)
    {
        if (item.PerHookQty is >= 1)
        {
            return item.PerHookQty.Value;
        }

        if (spec.HookQtyOverrides is not null
            && spec.HookQtyOverrides.TryGetValue(item.HookModelGuid, out var overrideQty)
            && overrideQty >= 1)
        {
            return overrideQty;
        }

        return SuggestPerHookQty(hook, spec);
    }

    /// <summary>层板商品一个面位摆几件：条目上填了就用它，没填（或小于 1）按 1 件。</summary>
    public static int ResolveDeckFacingQty(LayoutItemInput item) => item.PerHookQty is >= 1 ? item.PerHookQty.Value : 1;

    /// <summary>
    /// 平放的商品在正面图上最少画多高（mm）。片材、卡纸这类商品单件只有一两毫米厚，厚度常常也没登记，
    /// 按真实厚度画就是一条看不见的线，所以给一个下限。前端 engine/geometry.ts 的 FLAT_MIN_HEIGHT_MM 必须与它相同。
    /// </summary>
    public const int FlatMinHeightMm = 30;

    /// <summary>
    /// 层板商品在正面图上占的宽和高。立放：包装宽 × 包装高。
    /// 平放（正面朝上、宽边朝前）：宽 = 包装宽，高 = 包装厚 × 叠的件数，不到 <see cref="FlatMinHeightMm"/> 按它算。
    /// 排位、放不下、净高、重叠、占用率都用这一组宽高，立放和平放走同一套规则。
    /// </summary>
    public static (decimal WidthMm, decimal HeightMm) DeckFootprint(LayoutItemInput item, LayoutSpecInput spec)
    {
        if (item.ItemType != PlanogramItemTypes.DeckFlat)
        {
            return (spec.WidthMm, spec.HeightMm);
        }

        var stackHeight = (decimal)spec.DepthMm * ResolveDeckFacingQty(item);
        return (spec.WidthMm, Math.Max(FlatMinHeightMm, stackHeight));
    }

    public static PlanogramLayoutResult Validate(
        LayoutShelfInput shelf,
        IReadOnlyDictionary<string, LayoutHookInput> hooks,
        IReadOnlyDictionary<string, LayoutSpecInput> specs,
        IReadOnlyList<LayoutItemInput> items,
        int bayCount,
        LayoutGaps gaps,
        IReadOnlyList<LayoutDeckInput>? decks = null)
    {
        var boardW = shelf.BoardWidthMm;
        var boardH = shelf.BoardHeightMm;
        var gapX = (decimal)gaps.XMm;
        var gapY = (decimal)gaps.YMm;
        var sink = new ConflictSink(items);
        var surfaces = DeckSurfaces.Build(shelf, decks);

        // ① BAY_OUT_OF_RANGE：节号不在 1..bayCount。只报告，不排除。
        for (var i = 0; i < items.Count; i++)
        {
            if (items[i].BayIndex < 1 || items[i].BayIndex > bayCount)
            {
                sink.Add(PlanogramConflictCodes.BayOutOfRange, PlanogramSeverity.Error, i, null,
                    $"节号 {items[i].BayIndex} 超出方案的 1～{bayCount} 节");
            }
        }

        // ② 缺商品参数 / 缺挂钩型号（停用的型号仍在字典里，不算缺失）。缺失的条目不再参与后续判定。
        //    层板商品不用挂钩，只看有没有陈列参数。
        var resolved = new List<HookPlaced>(items.Count);
        var resolvedOnDeck = new List<DeckPlaced>();
        for (var i = 0; i < items.Count; i++)
        {
            var item = items[i];
            var onDeck = PlanogramItemTypes.IsOnDeck(item.ItemType);
            var hasSpec = specs.TryGetValue(item.ProductCode, out var spec);
            LayoutHookInput? hook = null;
            var hasHook = onDeck || hooks.TryGetValue(item.HookModelGuid, out hook);
            if (!hasSpec)
            {
                sink.Add(PlanogramConflictCodes.ProductSpecMissing, PlanogramSeverity.Error, i, null,
                    $"商品 {item.ProductCode} 还没有陈列参数");
            }

            if (!hasHook)
            {
                sink.Add(PlanogramConflictCodes.HookModelMissing, PlanogramSeverity.Error, i, null,
                    "挂钩型号不存在");
            }

            if (!hasSpec || !hasHook)
            {
                continue;
            }

            if (onDeck)
            {
                resolvedOnDeck.Add(new DeckPlaced(i, item, spec!));
            }
            else
            {
                resolved.Add(new HookPlaced(i, item, hook!, spec!));
            }
        }

        // ③ HOLE_OUT_OF_RANGE：锚点孔位或占孔区间超出孔阵。该条目不再参与几何判定。
        var geometric = new List<HookPlaced>(resolved.Count);
        foreach (var placed in resolved)
        {
            var item = placed.Item;
            var hook = placed.Hook;
            if (item.HoleCol < 1
                || item.HoleRow < 1
                || item.HoleCol + hook.HoleSpanX - 1 > shelf.HoleCols
                || item.HoleRow + hook.HoleSpanY - 1 > shelf.HoleRows)
            {
                sink.Add(PlanogramConflictCodes.HoleOutOfRange, PlanogramSeverity.Error, placed.Index, null,
                    $"孔位 第 {item.HoleCol} 列 / 第 {item.HoleRow} 行（占 {hook.HoleSpanX}×{hook.HoleSpanY} 孔）超出孔阵 {shelf.HoleCols}×{shelf.HoleRows}");
                continue;
            }

            placed.CalculateGeometry(shelf);
            geometric.Add(placed);
        }

        // ③ 续 DECK_MISSING：层板商品所在的行没有层板（底板 = 第 0 行，每节都有）。该条目不再参与几何判定。
        var onDeckGeometric = new List<DeckPlaced>(resolvedOnDeck.Count);
        foreach (var placed in resolvedOnDeck)
        {
            var surfaceY = surfaces.SurfaceTop(placed.Item.BayIndex, placed.Item.HoleRow, boardH);
            if (surfaceY is null)
            {
                sink.Add(PlanogramConflictCodes.DeckMissing, PlanogramSeverity.Error, placed.Index, null,
                    $"第 {placed.Item.HoleRow} 行没有层板");
                continue;
            }

            placed.StandOn(surfaceY.Value);
            onDeckGeometric.Add(placed);
        }

        // 层板商品的横向位置：同一支撑面上按（左起顺序, 输入顺序）从左到右挨着排，第一件离板面左边一个左右间距。
        foreach (var group in onDeckGeometric.GroupBy(placed => (placed.Item.BayIndex, placed.Item.HoleRow)))
        {
            var cursor = gapX;
            foreach (var placed in group.OrderBy(placed => placed.Item.HoleCol).ThenBy(placed => placed.Index))
            {
                placed.PlaceAt(cursor);
                cursor = placed.Right + gapX;
            }
        }

        // ④ HOOK_HOLE_CLASH：同一节内两个条目占孔区间在行、列上都相交。成对报，每个条目各一条。
        foreach (var (a, b) in FindClashPairs(geometric))
        {
            var message = "与另一个挂钩占用了同一个孔";
            sink.Add(PlanogramConflictCodes.HookHoleClash, PlanogramSeverity.Error, a.Index, b.Index, message);
            sink.Add(PlanogramConflictCodes.HookHoleClash, PlanogramSeverity.Error, b.Index, a.Index, message);
        }

        // ⑤ OUT_OF_BOARD：矩形越过板面左 / 右 / 顶 / 底。
        var outOfBoard = new HashSet<int>();
        foreach (var placed in geometric)
        {
            if (placed.Left < -Tolerance
                || placed.Right > boardW + Tolerance
                || placed.Top < -Tolerance
                || placed.Bottom > boardH + Tolerance)
            {
                outOfBoard.Add(placed.Index);
                sink.Add(PlanogramConflictCodes.OutOfBoard, PlanogramSeverity.Error, placed.Index, null,
                    "商品（含价签）超出了板面范围");
            }
        }

        // ⑥ EDGE_GAP：未越界，但与板面边缘的间隙小于对应间距。
        foreach (var placed in geometric)
        {
            if (outOfBoard.Contains(placed.Index))
            {
                continue;
            }

            if (placed.Left < gapX - Tolerance
                || boardW - placed.Right < gapX - Tolerance
                || placed.Top < gapY - Tolerance
                || boardH - placed.Bottom < gapY - Tolerance)
            {
                sink.Add(PlanogramConflictCodes.EdgeGap, PlanogramSeverity.Error, placed.Index, null,
                    $"离板面边缘的间隙小于间距（左右 {Format(gapX)} mm、上下 {Format(gapY)} mm）");
            }
        }

        // ⑥a DECK_OVERFLOW：层板商品排到右边放不下（右边要留一个左右间距）。
        foreach (var placed in onDeckGeometric)
        {
            if (placed.Right > boardW - gapX + Tolerance)
            {
                sink.Add(PlanogramConflictCodes.DeckOverflow, PlanogramSeverity.Error, placed.Index, null,
                    "这一层放不下了，超出了层板右边");
            }
        }

        // ⑥b DECK_HEADROOM：层板商品顶到上一层层板的下表面或板顶（上方要留一个上下间距）。
        foreach (var placed in onDeckGeometric)
        {
            var ceiling = surfaces.CeilingAbove(placed.Item.BayIndex, placed.SurfaceY);
            if (placed.Top < ceiling + gapY - Tolerance)
            {
                var room = Math.Max(0m, placed.SurfaceY - ceiling - gapY);
                sink.Add(PlanogramConflictCodes.DeckHeadroom, PlanogramSeverity.Error, placed.Index, null,
                    placed.Item.ItemType == PlanogramItemTypes.DeckFlat
                        ? $"平放后高 {Format(placed.FootprintHeightMm)} mm，这一层最多放得下 {Format(room)} mm 高"
                        : $"商品高 {placed.Spec.HeightMm} mm，这一层最多放得下 {Format(room)} mm 高");
            }
        }

        // ⑥c DECK_BLOCKED：挂着的商品压到层板，或离层板不到一个上下间距（层板横向占满板面，只看纵向）。
        foreach (var placed in geometric)
        {
            if (surfaces.Blocks(placed.Item.BayIndex, placed.Top, placed.Bottom, gapY))
            {
                sink.Add(PlanogramConflictCodes.DeckBlocked, PlanogramSeverity.Error, placed.Index, null,
                    "挂着的商品被层板挡住了（或离层板不到上下间距）");
            }
        }

        // ⑦ OVERLAP：同一节内两矩形各向外扩半个间距后相交面积 > 0（即净间隙 < 间距）。成对报。挂钩商品与层板商品一起判。
        var boxes = new List<Placed>(geometric.Count + onDeckGeometric.Count);
        boxes.AddRange(geometric);
        boxes.AddRange(onDeckGeometric);
        foreach (var (a, b) in FindOverlapPairs(boxes, gapX, gapY))
        {
            var message = $"与另一个商品的间距不足（要求左右 {Format(gapX)} mm、上下 {Format(gapY)} mm）";
            sink.Add(PlanogramConflictCodes.Overlap, PlanogramSeverity.Error, a.Index, b.Index, message);
            sink.Add(PlanogramConflictCodes.Overlap, PlanogramSeverity.Error, b.Index, a.Index, message);
        }

        // ⑧ OVERLOAD（warn）：每钩挂数 × 单件重 > 承重。承重不是几何判定，只要参数与型号都在就判。
        foreach (var placed in resolved)
        {
            var loadKg = placed.Hook.LoadKg;
            var unitWeightG = placed.Spec.UnitWeightG;
            if (loadKg is null || unitWeightG is null)
            {
                continue;
            }

            var qty = ResolvePerHookQty(placed.Item, placed.Hook, placed.Spec);
            var totalG = (decimal)qty * unitWeightG.Value;
            if (totalG > loadKg.Value * 1000m)
            {
                sink.Add(PlanogramConflictCodes.Overload, PlanogramSeverity.Warn, placed.Index, null,
                    $"每钩 {qty} 件共 {Format(totalG / 1000m)} kg，超过挂钩承重 {Format(loadKg.Value)} kg");
            }
        }

        return new PlanogramLayoutResult
        {
            Conflicts = sink.Conflicts,
            Stats = ComputeStats(items, resolved, resolvedOnDeck, bayCount, boardW, boardH, sink.ErrorItemCount),
            PackageBoxes = boxes.ConvertAll(ToPackageBox),
            Truncated = sink.Truncated,
        };
    }

    /// <summary>
    /// 正面图上画出来的包装。挂钩商品要从占位矩形里去掉价签：价签只会让占位左右对称地变宽、顶边变高，所以包装居中、贴底边；
    /// 层板商品的占位里没有价签，占位就是包装（平放的是叠起来的那一条，见 <see cref="DeckFootprint"/>）。
    /// </summary>
    private static LayoutPackageBox ToPackageBox(Placed placed) => placed is DeckPlaced
        ? new(placed.Index, placed.Left, placed.Top, placed.Right - placed.Left, placed.Bottom - placed.Top)
        : new(
            placed.Index,
            (placed.Left + placed.Right - placed.Spec.WidthMm) / 2m,
            placed.Bottom - placed.Spec.HeightMm,
            placed.Spec.WidthMm,
            placed.Spec.HeightMm);

    // ---------------------------------------------------------------- 统计

    /// <summary>
    /// 统计口径（附录 B.1 第 6 条）：itemCount / skuCount 覆盖全部条目；
    /// unitCount / retailValue / fillPercent 只统计参数与型号都在的条目（缺失的算不出件数与尺寸）。
    /// 层板商品只要有陈列参数就统计：件数取每面位件数，占板面积同样按宽 × 高。
    /// </summary>
    private static PlanogramStatsDto ComputeStats(
        IReadOnlyList<LayoutItemInput> items,
        List<HookPlaced> resolved,
        List<DeckPlaced> resolvedOnDeck,
        int bayCount,
        decimal boardW,
        decimal boardH,
        int conflictItemCount)
    {
        var unitCount = 0;
        var retailValue = 0m;
        var productArea = 0m;
        foreach (var placed in resolved)
        {
            var qty = ResolvePerHookQty(placed.Item, placed.Hook, placed.Spec);
            unitCount += qty;
            retailValue += qty * placed.Spec.RetailPrice;
            productArea += (decimal)placed.Spec.WidthMm * placed.Spec.HeightMm;
        }

        foreach (var placed in resolvedOnDeck)
        {
            var qty = ResolveDeckFacingQty(placed.Item);
            unitCount += qty;
            retailValue += qty * placed.Spec.RetailPrice;
            productArea += placed.FootprintWidthMm * placed.FootprintHeightMm;
        }

        var boardArea = boardW * boardH * bayCount;
        var fillPercent = boardArea > 0
            ? (int)Math.Round(productArea / boardArea * 100m, MidpointRounding.AwayFromZero)
            : 0;

        return new PlanogramStatsDto
        {
            ItemCount = items.Count,
            SkuCount = items.Select(item => item.ProductCode).Distinct(StringComparer.Ordinal).Count(),
            UnitCount = unitCount,
            RetailValue = Math.Round(retailValue, 2, MidpointRounding.AwayFromZero),
            FillPercent = fillPercent,
            ConflictCount = conflictItemCount,
        };
    }

    // ---------------------------------------------------------------- 成对判定（按节分组 + 扫描线，避免 O(n²)）

    /// <summary>占孔区间相交的条目对（同节）。按「左端列」排序后扫描，列区间不再相交即停止。</summary>
    private static List<(HookPlaced A, HookPlaced B)> FindClashPairs(List<HookPlaced> geometric)
    {
        var pairs = new List<(HookPlaced, HookPlaced)>();
        foreach (var group in geometric.GroupBy(placed => placed.Item.BayIndex))
        {
            var sorted = group.OrderBy(placed => placed.ColFrom).ThenBy(placed => placed.Index).ToList();
            for (var i = 0; i < sorted.Count; i++)
            {
                for (var j = i + 1; j < sorted.Count && sorted[j].ColFrom <= sorted[i].ColTo; j++)
                {
                    if (Math.Max(sorted[i].RowFrom, sorted[j].RowFrom) <= Math.Min(sorted[i].RowTo, sorted[j].RowTo))
                    {
                        pairs.Add(Ordered(sorted[i], sorted[j]));
                    }
                }
            }
        }

        return SortPairs(pairs);
    }

    /// <summary>
    /// 外扩后相交的条目对（同节）：横向相交长度 = min(右) − max(左) + gapX，纵向同理，两个方向都 &gt; 容差才算相交。
    /// 按左边缘排序后扫描：后一个条目的左边缘 ≥ 前一个右边缘 + gapX 时横向不可能再相交，直接停止。
    /// </summary>
    private static List<(Placed A, Placed B)> FindOverlapPairs(List<Placed> geometric, decimal gapX, decimal gapY)
    {
        var pairs = new List<(Placed, Placed)>();
        foreach (var group in geometric.GroupBy(placed => placed.Item.BayIndex))
        {
            var sorted = group.OrderBy(placed => placed.Left).ThenBy(placed => placed.Index).ToList();
            for (var i = 0; i < sorted.Count; i++)
            {
                for (var j = i + 1; j < sorted.Count && sorted[j].Left < sorted[i].Right + gapX - Tolerance; j++)
                {
                    var overlapX = Math.Min(sorted[i].Right, sorted[j].Right) - Math.Max(sorted[i].Left, sorted[j].Left) + gapX;
                    var overlapY = Math.Min(sorted[i].Bottom, sorted[j].Bottom) - Math.Max(sorted[i].Top, sorted[j].Top) + gapY;
                    if (overlapX > Tolerance && overlapY > Tolerance)
                    {
                        pairs.Add(Ordered(sorted[i], sorted[j]));
                    }
                }
            }
        }

        return SortPairs(pairs);
    }

    private static (T, T) Ordered<T>(T a, T b)
        where T : Placed => a.Index <= b.Index ? (a, b) : (b, a);

    /// <summary>成对结果按输入顺序排序，保证输出稳定（便于测试与前端对照）。</summary>
    private static List<(T A, T B)> SortPairs<T>(List<(T, T)> pairs)
        where T : Placed => pairs.OrderBy(pair => pair.Item1.Index).ThenBy(pair => pair.Item2.Index).ToList();

    private static string Format(decimal value) => value.ToString("0.##", CultureInfo.InvariantCulture);

    // ---------------------------------------------------------------- 内部类型

    /// <summary>参数齐全的条目 + 它的占位矩形（几何有效时才有矩形）。挂钩商品与层板商品各有一个子类。</summary>
    private abstract class Placed
    {
        protected Placed(int index, LayoutItemInput item, LayoutSpecInput spec)
        {
            Index = index;
            Item = item;
            Spec = spec;
        }

        public int Index { get; }
        public LayoutItemInput Item { get; }
        public LayoutSpecInput Spec { get; }
        public decimal Left { get; protected set; }
        public decimal Right { get; protected set; }
        public decimal Top { get; protected set; }
        public decimal Bottom { get; protected set; }
    }

    /// <summary>参数与挂钩型号都存在的挂钩商品 + 它的占孔区间与占位矩形（几何有效时才计算矩形）。</summary>
    private sealed class HookPlaced : Placed
    {
        public HookPlaced(int index, LayoutItemInput item, LayoutHookInput hook, LayoutSpecInput spec)
            : base(index, item, spec)
        {
            Hook = hook;
            ColFrom = item.HoleCol;
            ColTo = item.HoleCol + hook.HoleSpanX - 1;
            RowFrom = item.HoleRow;
            RowTo = item.HoleRow + hook.HoleSpanY - 1;
        }

        public LayoutHookInput Hook { get; }
        public int ColFrom { get; }
        public int ColTo { get; }
        public int RowFrom { get; }
        public int RowTo { get; }

        /// <summary>
        /// 占位矩形（B.1 第 1～4 条）：
        /// 孔心 x = 首孔边距 + (col−1)×孔距X，y = 首孔边距 + (row−1)×孔距Y；
        /// 挂钩中心 xc = x + (占孔X − 1)×孔距X÷2（双钩居于两孔之间）；
        /// 有效宽 = max(商品宽, 带价签臂时的价签宽)；商品顶 = y + 钩高 − 吊孔偏移，商品底 = 商品顶 + 商品高；
        /// 带价签臂时，顶边取「价签顶 = y + 钩高 − 价签底边高于挂货臂 − 价签高」与商品顶中较高（数值较小）者。
        /// </summary>
        public void CalculateGeometry(LayoutShelfInput shelf)
        {
            var holeX = shelf.FirstHoleLeftMm + (Item.HoleCol - 1) * shelf.HolePitchXMm;
            var holeY = shelf.FirstHoleTopMm + (Item.HoleRow - 1) * shelf.HolePitchYMm;
            var centerX = holeX + (Hook.HoleSpanX - 1) * shelf.HolePitchXMm / 2m;
            var effectiveWidth = Math.Max(Spec.WidthMm, Hook.HasPriceTagArm ? Hook.TagWidthMm : 0m);
            Left = centerX - effectiveWidth / 2m;
            Right = centerX + effectiveWidth / 2m;

            var productTop = holeY + Hook.DropMm - Spec.HangHoleOffsetMm;
            Bottom = productTop + Spec.HeightMm;
            Top = productTop;
            if (Hook.HasPriceTagArm)
            {
                var tagTop = holeY + Hook.DropMm - Hook.TagBottomAboveArmMm - Hook.TagHeightMm;
                Top = Math.Min(productTop, tagTop);
            }
        }
    }

    /// <summary>有陈列参数的层板商品：底边落在支撑面上，横向位置由同一层的先后顺序决定。</summary>
    private sealed class DeckPlaced : Placed
    {
        public DeckPlaced(int index, LayoutItemInput item, LayoutSpecInput spec)
            : base(index, item, spec)
        {
            (FootprintWidthMm, FootprintHeightMm) = DeckFootprint(item, spec);
        }

        /// <summary>正面图上占的宽（立放、平放都是包装宽）。</summary>
        public decimal FootprintWidthMm { get; }

        /// <summary>正面图上占的高（立放 = 包装高；平放 = 叠起来的厚度，有下限）。</summary>
        public decimal FootprintHeightMm { get; }

        /// <summary>所在支撑面（层板上表面 / 底板）的 y。</summary>
        public decimal SurfaceY { get; private set; }

        public void StandOn(decimal surfaceY)
        {
            SurfaceY = surfaceY;
            Bottom = surfaceY;
            Top = surfaceY - FootprintHeightMm;
        }

        public void PlaceAt(decimal left)
        {
            Left = left;
            Right = left + FootprintWidthMm;
        }
    }

    /// <summary>
    /// 各节的有效层板。有效 = 行号在孔阵 1..HoleRows 内；同一节同一行出现多块只认第一块。
    /// 上表面 y = 首孔边距 + (行 − 1) × 孔距Y，下表面 = 上表面 + 厚度。底板不在这里：它每节都有，y 恒为板面高。
    /// </summary>
    private sealed class DeckSurfaces
    {
        private readonly Dictionary<int, List<(int Row, decimal Top, decimal Bottom)>> _byBay = new();

        public static DeckSurfaces Build(LayoutShelfInput shelf, IReadOnlyList<LayoutDeckInput>? decks)
        {
            var result = new DeckSurfaces();
            if (decks is null)
            {
                return result;
            }

            var seen = new HashSet<(int Bay, int Row)>();
            foreach (var deck in decks)
            {
                if (deck is null || deck.HoleRow < 1 || deck.HoleRow > shelf.HoleRows || !seen.Add((deck.BayIndex, deck.HoleRow)))
                {
                    continue;
                }

                if (!result._byBay.TryGetValue(deck.BayIndex, out var list))
                {
                    list = new List<(int, decimal, decimal)>();
                    result._byBay[deck.BayIndex] = list;
                }

                var top = shelf.FirstHoleTopMm + (deck.HoleRow - 1) * shelf.HolePitchYMm;
                list.Add((deck.HoleRow, top, top + Math.Max(0m, deck.ThicknessMm)));
            }

            return result;
        }

        /// <summary>支撑面的 y：第 0 行是底板（板面底边）；其它行要有有效层板，否则 null。</summary>
        public decimal? SurfaceTop(int bayIndex, int holeRow, decimal boardHeight)
        {
            if (holeRow == 0)
            {
                return boardHeight;
            }

            if (_byBay.TryGetValue(bayIndex, out var list))
            {
                foreach (var deck in list)
                {
                    if (deck.Row == holeRow)
                    {
                        return deck.Top;
                    }
                }
            }

            return null;
        }

        /// <summary>某个支撑面上方的「天花板」：同节里上表面更高的层板的下表面取最低的一个（y 最大），没有就是板顶 0。</summary>
        public decimal CeilingAbove(int bayIndex, decimal surfaceY)
        {
            var ceiling = 0m;
            if (_byBay.TryGetValue(bayIndex, out var list))
            {
                foreach (var deck in list)
                {
                    if (deck.Top < surfaceY - Tolerance && deck.Bottom > ceiling)
                    {
                        ceiling = deck.Bottom;
                    }
                }
            }

            return ceiling;
        }

        /// <summary>纵向区间 [top, bottom] 是否压到同节的某块层板，或与它的净间隙小于上下间距。</summary>
        public bool Blocks(int bayIndex, decimal top, decimal bottom, decimal gapY)
        {
            if (!_byBay.TryGetValue(bayIndex, out var list))
            {
                return false;
            }

            foreach (var deck in list)
            {
                if (Math.Max(top, deck.Top) - Math.Min(bottom, deck.Bottom) < gapY - Tolerance)
                {
                    return true;
                }
            }

            return false;
        }
    }

    /// <summary>收集冲突，同时按条目下标记录「有 error 级冲突的条目」，用于 conflictCount 去重计数。</summary>
    private sealed class ConflictSink
    {
        private readonly IReadOnlyList<LayoutItemInput> _items;
        private readonly HashSet<int> _errorItems = new();

        public ConflictSink(IReadOnlyList<LayoutItemInput> items)
        {
            _items = items;
        }

        public List<ConflictDto> Conflicts { get; } = new();

        public bool Truncated { get; private set; }

        public int ErrorItemCount => _errorItems.Count;

        public void Add(string code, string severity, int itemIndex, int? otherIndex, string message)
        {
            if (severity == PlanogramSeverity.Error)
            {
                _errorItems.Add(itemIndex);
            }

            if (Conflicts.Count >= MaxConflictsReturned)
            {
                Truncated = true;
                return;
            }

            Conflicts.Add(new ConflictDto
            {
                ItemGuid = _items[itemIndex].Guid,
                OtherItemGuid = otherIndex is { } other ? _items[other].Guid : null,
                Code = code,
                Severity = severity,
                Message = message,
            });
        }
    }
}
