using BlazorApp.Api.Utils;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Packing;

/// <summary>
/// 打包明细记套装子项（分店库存第 4 批，方案 docs/plans/2026-12-31-store-inventory.md 第 11 节）。
/// 只有箱现在属于「开了库存的分店」、商品是 2 个及以上子项的套装时才记、才在返回里带子项；
/// 总仓、没开库存的分店、不是套装的商品，这里的每个方法都返回「不记」，装箱的请求和结果和原来一样。
/// 箱到了没开库存的地点以后，已经记下的分布原样留在行上（数量改到对不上时清掉），再转给开了库存的店时还能用。
/// </summary>
internal sealed partial class PackingService
{
    private static readonly IReadOnlyList<PackSetChild> NoChildren = [];

    private static readonly IReadOnlyDictionary<string, IReadOnlyList<PackSetChild>> NoTrackedChildren =
        new Dictionary<string, IReadOnlyList<PackSetChild>>();

    /// <summary>调用方明确给出的新分布；Json 为空 = 这一行不分子项。</summary>
    private readonly record struct ChildChange(string? Json);

    /// <summary>Change 为空 = 子项分布不用改。</summary>
    private sealed record ChildResolution(PackingResult<PackingCartonDetailDto>? Error, ChildChange? Change);

    private sealed record QuantityChange(PackingResult<PackingCartonDetailDto>? Error, int Total, ChildChange? Change);

    /// <summary>这个地点要记子项的套装，各有哪些子项。地点没开库存、或这些商品都不是套装时为空。</summary>
    private async Task<IReadOnlyDictionary<string, IReadOnlyList<PackSetChild>>> LoadTrackedChildrenAsync(
        string ownerCode, IReadOnlyCollection<string> productCodes)
    {
        if (transferStock == null || productCodes.Count == 0 || await transferStock.FindEnabledStoreAsync(ownerCode) == null)
        {
            return NoTrackedChildren;
        }

        return await transferStock.LoadSetChildrenAsync(productCodes);
    }

    private async Task<IReadOnlyList<PackSetChild>> LoadTrackedChildrenAsync(string ownerCode, string productCode) =>
        (await LoadTrackedChildrenAsync(ownerCode, [productCode])).GetValueOrDefault(productCode) ?? NoChildren;

    /// <summary>
    /// 扫到的码是不是某个子项自己的码。主码同时也是某个子项的码时算那个子项：
    /// 手里拿的是一件实物，和收银、盘点的认法一致（方案 3.1）。选了商品没带码、或码不是任何子项的，按整套。
    /// </summary>
    private static PackSetChild? MatchScannedChild(IReadOnlyList<PackSetChild> children, string? scannedCode)
    {
        var code = scannedCode?.Trim();
        if (children.Count == 0 || string.IsNullOrEmpty(code))
        {
            return null;
        }

        // iOS 相机会把 0 开头的 EAN-13 去成 12 位，和按码找商品时一样再试一次另一种写法。
        var variant = BarcodeVariants.GetLeadingZeroVariant(code);
        return children.FirstOrDefault(child => IsChildCode(child, code))
            ?? (variant == null ? null : children.FirstOrDefault(child => IsChildCode(child, variant)));
    }

    private static bool IsChildCode(PackSetChild child, string code) =>
        SameCode(child.Barcode, code) || SameCode(child.ItemNumber, code) || SameCode(child.SetProductCode, code);

    /// <summary>扫码装入时，这几件记在哪个子项上。</summary>
    private async Task<ChildResolution> ResolveScannedChildrenAsync(
        PackCarton carton,
        PackCartonItem? existing,
        string productCode,
        PackingScanRequestDto request,
        int quantity
    )
    {
        var children = await LoadTrackedChildrenAsync(carton.OwnerCode, productCode);
        if (children.Count == 0)
        {
            return new ChildResolution(null, null);
        }

        PackSetChild? target;
        if (request.SetCodeId == null)
        {
            target = MatchScannedChild(children, request.Code);
        }
        else if (string.IsNullOrWhiteSpace(request.SetCodeId))
        {
            // 界面明确选了「整套」。
            target = null;
        }
        else
        {
            target = children.FirstOrDefault(child => SameCode(child.SetCodeId, request.SetCodeId.Trim()));
            if (target == null)
            {
                return new ChildResolution(CartonFail(400, PackingErrorCodes.InvalidRequest, "这个子项不属于该套装，请刷新后重试"), null);
            }
        }

        if (target == null)
        {
            return new ChildResolution(null, null);
        }

        var assigned = CopyChildren(existing);
        assigned[target.SetCodeId] = assigned.GetValueOrDefault(target.SetCodeId) + quantity;
        return ToChildResolution(assigned);
    }

    /// <summary>
    /// 改数量时，合计和子项分布各变成什么。
    /// 带子项：只改那个子项的件数，合计跟着变，没分子项的那部分不动。
    /// 不带子项（改合计）：新的合计装得下已经分到子项的件数就原样留着；装不下时，
    /// 开了库存的店要人先按子项减（不知道该减哪个子项），没开库存的地点把分布清掉、按整套算。
    /// 「已经分到子项的件数」只算现在还是子项的：子项停用之后，分给它的那几件按子项改不了，
    /// 不拿它们拦人，新的合计装不下时从它们身上裁。
    /// </summary>
    private async Task<QuantityChange> ResolveQuantityChangeAsync(PackCarton carton, PackCartonItem existing, int quantity, string? setCodeId)
    {
        if (setCodeId != null)
        {
            var target = (await LoadTrackedChildrenAsync(carton.OwnerCode, existing.ProductCode))
                .FirstOrDefault(child => SameCode(child.SetCodeId, setCodeId));
            if (target == null)
            {
                return new QuantityChange(CartonFail(400, PackingErrorCodes.InvalidRequest, "这个商品不能按子项改数量，请刷新后重试"), 0, null);
            }

            var assigned = CopyChildren(existing);
            // long 运算避免溢出后绕过上限。
            var total = (long)existing.Quantity - assigned.GetValueOrDefault(target.SetCodeId) + quantity;
            if (total > MaxPiecesPerItem)
            {
                return new QuantityChange(CartonFail(400, PackingErrorCodes.QuantityOutOfRange, "单个商品数量超出上限"), 0, null);
            }

            assigned[target.SetCodeId] = quantity;
            var resolved = ToChildResolution(assigned);
            return new QuantityChange(resolved.Error, (int)total, resolved.Change);
        }

        var distribution = PackSetChildren.Parse(existing.ChildQuantities, existing.Quantity);
        var children = distribution.Count == 0 || quantity <= 0
            ? NoChildren
            : await LoadTrackedChildrenAsync(carton.OwnerCode, existing.ProductCode);
        if (children.Count == 0)
        {
            // 没分过子项、数量改成 0、或这个地点不记子项：交给 UpsertItemAsync，分布还对得上就留着，对不上就清掉。
            return new QuantityChange(null, quantity, null);
        }

        // 只算现在还是子项的：分给「已经停用的子项」的那几件按子项改不了，不能拿它们卡住改合计。
        var live = children
            .Where(child => distribution.ContainsKey(child.SetCodeId))
            .ToDictionary(child => child.SetCodeId, child => distribution[child.SetCodeId], StringComparer.OrdinalIgnoreCase);
        var assignedNow = live.Values.Sum();
        if (quantity < assignedNow)
        {
            return new QuantityChange(
                CartonFail(409, PackingErrorCodes.SetChildrenExceed, $"这个套装已经分到子项的有 {assignedNow} 件，请先按子项减少"),
                0,
                null);
        }

        if (PackSetChildren.Sum(distribution) <= quantity)
        {
            return new QuantityChange(null, quantity, null);
        }

        // 新的合计装得下现有子项的件数，只是装不下停用子项的那几件：现有子项的原样留着，停用子项的按编号顺序裁到装得下为止。
        // 不整个清掉：清掉等于把人分好的子项全改成整套。
        var room = quantity - assignedNow;
        foreach (var stale in distribution
            .Where(child => !live.ContainsKey(child.Key))
            .OrderBy(child => child.Key, StringComparer.Ordinal))
        {
            var kept = Math.Min(stale.Value, room);
            if (kept > 0)
            {
                live[stale.Key] = kept;
            }

            room -= kept;
        }

        var trimmed = ToChildResolution(live);
        return new QuantityChange(trimmed.Error, quantity, trimmed.Change);
    }

    private static Dictionary<string, int> CopyChildren(PackCartonItem? existing) =>
        new(PackSetChildren.Parse(existing?.ChildQuantities, existing?.Quantity ?? 0), StringComparer.OrdinalIgnoreCase);

    private static ChildResolution ToChildResolution(Dictionary<string, int> assigned)
    {
        var json = PackSetChildren.Serialize(assigned);
        return json is { Length: > PackSetChildren.MaxJsonLength }
            ? new ChildResolution(CartonFail(409, PackingErrorCodes.InvalidRequest, "这个套装的子项太多，记不下各子项的件数，请按整套装箱"), null)
            : new ChildResolution(null, new ChildChange(json));
    }

    /// <summary>返回里的子项清单：套装的全部子项，以及这一行里分给它的件数（没分的是 0）。</summary>
    private static List<PackingCartonItemChildDto> BuildChildDtos(IReadOnlyList<PackSetChild> children, PackCartonItem? item)
    {
        var assigned = PackSetChildren.Parse(item?.ChildQuantities, item?.Quantity ?? 0);
        return children
            .Select(child => new PackingCartonItemChildDto
            {
                SetCodeId = child.SetCodeId,
                ItemNumber = child.ItemNumber,
                Barcode = child.Barcode,
                Quantity = assigned.GetValueOrDefault(child.SetCodeId),
            })
            .ToList();
    }

    /// <summary>这一行里没分子项、按整套算的件数。分给「已经不是子项」的那几件不算在任何一边。</summary>
    private static int UnassignedQuantity(PackCartonItem item) =>
        item.Quantity - PackSetChildren.Sum(PackSetChildren.Parse(item.ChildQuantities, item.Quantity));
}
