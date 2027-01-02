namespace BlazorApp.Api.Services;

/// <summary>
/// 补充退货（sales_return_record）和销售明细重复记账的判定规则。
///
/// 旧收银在「同一张小票又卖又退」时，同一件退货会记两遍：销售明细里一行负数，退货表里又一行，
/// 而且两边的行号不一样，所以只按行号（ReturnDetailGuid）排重排不掉这种重复。
/// 这类小票的付款金额已经是扣掉退货之后的净额，明细里的负数行已经把这件退货冲减过一次；
/// 再按退货表补减一次，这个商品的数量和金额就都被多减一遍。
///
/// 口径：退货记录所在小票的明细里，同一个商品已经有负数行，这条退货记录就是重复的，不再补减。
/// 只按「同一张单 + 同一个商品」判断，不按整张单判断：
/// 同一张单上别的商品的退货可能只记在退货表里，仍然要补减。
///
/// 每日商品统计（写入和对账摘要）与批量货号销量的事实 SQL 必须用同一口径，否则两边互相核对时对不上。
/// SQL 版本在 BatchProductSalesAnalysisFactReader 的 ReturnFacts 里，改这里要同步改那里。
/// </summary>
internal static class SupplementalReturnDuplicateRules
{
    /// <summary>不做这项排重时传入的空集合（例如已冻结、只能按当时口径核对的历史日期）。</summary>
    internal static readonly IReadOnlySet<(string OrderGuid, string ProductCode)> None =
        new HashSet<(string OrderGuid, string ProductCode)>();

    /// <summary>从销售明细里收集「负数行」的（小票, 商品）。</summary>
    internal static HashSet<(string OrderGuid, string ProductCode)> BuildNegativeDetailKeys<TDetail>(
        IEnumerable<TDetail> details,
        Func<TDetail, string?> orderGuid,
        Func<TDetail, string?> productCode,
        Func<TDetail, decimal?> quantity)
    {
        var keys = new HashSet<(string OrderGuid, string ProductCode)>();
        foreach (var detail in details)
        {
            // 数量为空或不是负数的行不是退货行。
            if (!(quantity(detail) < 0m))
                continue;

            var key = Key(orderGuid(detail), productCode(detail));
            // 小票号或商品编码为空的行无法确认是同一件退货，不参与判断。
            if (key.OrderGuid.Length > 0 && key.ProductCode.Length > 0)
                keys.Add(key);
        }

        return keys;
    }

    /// <summary>这条退货记录是否已经在所在小票的明细里记成了负数行。</summary>
    internal static bool IsRecordedAsNegativeDetail(
        IReadOnlySet<(string OrderGuid, string ProductCode)> negativeDetailKeys,
        string? returnOrderGuid,
        string? returnProductCode) =>
        negativeDetailKeys.Count > 0
        && negativeDetailKeys.Contains(Key(returnOrderGuid, returnProductCode));

    // 与事实 SQL 一致：去掉首尾空格、不区分大小写。
    private static (string OrderGuid, string ProductCode) Key(string? orderGuid, string? productCode) =>
        ((orderGuid ?? string.Empty).Trim().ToUpperInvariant(),
            (productCode ?? string.Empty).Trim().ToUpperInvariant());
}
