using System.Text.Json;

namespace BlazorApp.Api.Features.Packing;

/// <summary>
/// 打包明细行上「套装分到各子项的件数」（PackCartonItem.ChildQuantities）的读写，以及把一行货折算到各子项。
/// 口径（方案 docs/plans/2026-12-31-store-inventory.md 3.1）：一套 = 每个子项各 1 件。
/// 一行的合计（Quantity）减去分到各子项的件数 = 没分子项的部分，按整套算，每个子项各这么多。
/// 调货流水、盘点读「本店存放」箱里的数量都从 <see cref="Spread"/> 取，口径只有这一处。
/// </summary>
internal static class PackSetChildren
{
    /// <summary>和列宽一致（迁移 20270102.003）。</summary>
    public const int MaxJsonLength = 4000;

    private static readonly IReadOnlyDictionary<string, int> Empty = new Dictionary<string, int>();

    /// <summary>
    /// 读出分到各子项的件数。为空、不是合法的「子项编号 → 正整数」、或各子项之和超过这一行的合计，一律当作没分：
    /// 宁可按整套算，也不拿一份对不上的分布去改库存。
    /// </summary>
    public static IReadOnlyDictionary<string, int> Parse(string? json, int quantity)
    {
        if (string.IsNullOrWhiteSpace(json) || quantity <= 0)
        {
            return Empty;
        }

        Dictionary<string, int>? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<Dictionary<string, int>>(json);
        }
        catch (JsonException)
        {
            return Empty;
        }

        if (parsed == null || parsed.Count == 0)
        {
            return Empty;
        }

        var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        foreach (var (setCodeId, pieces) in parsed)
        {
            if (string.IsNullOrWhiteSpace(setCodeId) || pieces <= 0 || !result.TryAdd(setCodeId.Trim(), pieces))
            {
                return Empty;
            }

            total += pieces;
        }

        return total > quantity ? Empty : result;
    }

    /// <summary>写回列里的样子：去掉 0 和负数，按子项编号排序（同样的内容每次写出来都一样）；一个都没有时为空。</summary>
    public static string? Serialize(IReadOnlyDictionary<string, int> children)
    {
        var kept = children
            .Where(child => child.Value > 0 && !string.IsNullOrWhiteSpace(child.Key))
            .OrderBy(child => child.Key, StringComparer.Ordinal)
            .ToDictionary(child => child.Key, child => child.Value);
        return kept.Count == 0 ? null : JsonSerializer.Serialize(kept);
    }

    /// <summary>各子项合计的件数。</summary>
    public static int Sum(IReadOnlyDictionary<string, int> children) => children.Values.Sum();

    /// <summary>
    /// 一行货进到哪几格、各多少件。slotCodes 是这个商品的库存格子（StockProduct.SlotCodes）：
    /// 套装一个子项一格，其余只有空串那一格。
    /// 套装：每个子项 = 没分子项的部分 + 分给它的件数；分给「现在已经不是子项」的那几件不计（子项停用后不再管库存）。
    /// 只返回数量不是 0 的格子。
    /// </summary>
    public static IReadOnlyList<KeyValuePair<string, int>> Spread(IReadOnlyList<string> slotCodes, int quantity, string? json)
    {
        if (quantity <= 0 || slotCodes.Count == 0)
        {
            return [];
        }

        if (slotCodes.Count == 1 && slotCodes[0].Length == 0)
        {
            return [new KeyValuePair<string, int>(string.Empty, quantity)];
        }

        var children = Parse(json, quantity);
        var wholeSets = quantity - Sum(children);
        return slotCodes
            .Select(slot => new KeyValuePair<string, int>(slot, wholeSets + children.GetValueOrDefault(slot)))
            .Where(slot => slot.Value != 0)
            .ToList();
    }
}
