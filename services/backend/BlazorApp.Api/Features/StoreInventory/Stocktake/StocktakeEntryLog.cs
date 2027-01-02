using System.Text.Encodings.Web;
using System.Text.Json;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>
/// 一行盘点的录入记录（方案 3.5「断网先存手机、联网补传、重复提交不重复计数」）。
/// 每次录入是一条事件，数量由它们按先后重放得出：补传晚到、几台手机的先后乱了、同一条到了两遍，数量都一样。
/// 同一台手机录的，先后看它报的序号；不同手机之间看录入时刻。
/// </summary>
internal static class StocktakeEntryLog
{
    /// <summary>重放之后这一行的样子。</summary>
    /// <param name="BoxQuantity">人填的箱内件数；没填过为空，按打包记录自动算。</param>
    /// <param name="CountedAtUtc">最后一次录入的时刻。</param>
    internal sealed record Replayed(
        decimal ShelfQuantity, decimal? BoxQuantity, DateTime CountedAtUtc, string? CountedByName, bool IsRemoved);

    // 存的是中文姓名，不转成 \uXXXX，查库时看得懂。
    private static readonly JsonSerializerOptions Options = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    public static List<StoreStockCountEntry> Parse(string? json) =>
        string.IsNullOrWhiteSpace(json) ? [] : JsonSerializer.Deserialize<List<StoreStockCountEntry>>(json, Options) ?? [];

    public static string Serialize(IReadOnlyCollection<StoreStockCountEntry> entries) => JsonSerializer.Serialize(entries, Options);

    public static bool Contains(IEnumerable<StoreStockCountEntry> entries, string entryId) =>
        entries.Any(entry => string.Equals(entry.Id, entryId, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// 记进一条。倒推出来的时刻和同一份草稿里的序号对不上时，以序号为准：时刻挪到前后两条之间，位置排在后录的前面。
    /// 这样同一份草稿的在记录里始终越录越晚，重放时只按时刻排就行。已经记下的不再动，所以挪到几点要看谁先到，数量不受影响。
    /// </summary>
    public static void Add(List<StoreStockCountEntry> history, StoreStockCountEntry entry)
    {
        bool IsSameDraft(StoreStockCountEntry other) => entry.DraftId != null && other.DraftId == entry.DraftId;
        // 序号不该重；万一重了，按先到先排。
        var earlier = history.FindLast(other => IsSameDraft(other) && other.Sequence <= entry.Sequence);
        var laterIndex = history.FindIndex(other => IsSameDraft(other) && other.Sequence > entry.Sequence);
        var at = entry.AtUtc;
        if (earlier != null && at < earlier.AtUtc)
        {
            at = earlier.AtUtc;
        }
        if (laterIndex >= 0 && at > history[laterIndex].AtUtc)
        {
            at = history[laterIndex].AtUtc;
        }
        history.Insert(laterIndex < 0 ? history.Count : laterIndex, entry with { AtUtc = at });
    }

    /// <param name="entries"><see cref="Add"/> 出来的记录，至少一条；同一时刻的按记录里的先后。</param>
    public static Replayed Replay(IReadOnlyList<StoreStockCountEntry> entries)
    {
        var shelf = 0m;
        decimal? box = null;
        var removed = false;
        var ordered = entries.OrderBy(entry => entry.AtUtc).ToList();
        foreach (var entry in ordered)
        {
            if (entry.Mode == StoreStockCountEntryModes.Remove)
            {
                (shelf, box, removed) = (0m, null, true);
                continue;
            }
            shelf = entry.Mode == StoreStockCountEntryModes.Set ? entry.Quantity : shelf + entry.Quantity;
            box = entry.BoxQuantity ?? box;
            removed = false;
        }
        return new Replayed(shelf, box, ordered[^1].AtUtc, ordered[^1].ByName, removed);
    }
}
