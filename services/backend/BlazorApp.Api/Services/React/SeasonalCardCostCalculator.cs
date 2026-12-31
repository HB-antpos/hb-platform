using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 贺卡剩余的估算成本：数量 × 该供应商该价格档的成本价。
    /// 每一行先四舍五入到分再相加，分店、供应商、总计各处合计才能互相对上。
    /// 没设成本价的数量单独计数（UncostedQuantity），不按 0 混进成本。
    /// </summary>
    internal sealed class SeasonalCardCostCalculator
    {
        private readonly Dictionary<(string Supplier, SeasonalCardPriceOptionType Option), decimal> _costs;

        public SeasonalCardCostCalculator(IEnumerable<SeasonalCardCostPrice> prices)
        {
            _costs = prices.ToDictionary(
                item => (Key(item.LocalSupplierCode), item.PriceOption),
                item => item.UnitCost
            );
        }

        /// <summary>
        /// Amount：有成本价的那部分合计；有剩余数量却一张都没有成本价时为 null（页面显示「未设置」）。
        /// </summary>
        public (decimal? Amount, int UncostedQuantity) Sum(IEnumerable<SeasonalCardRemainingSubmission> lines)
        {
            var amount = 0m;
            var costedQuantity = 0;
            var uncostedQuantity = 0;
            foreach (var line in lines)
            {
                if (_costs.TryGetValue((Key(line.LocalSupplierCode), line.PriceOption), out var unitCost))
                {
                    amount += decimal.Round(line.RemainingQuantity * unitCost, 2, MidpointRounding.AwayFromZero);
                    costedQuantity += line.RemainingQuantity;
                }
                else
                {
                    uncostedQuantity += line.RemainingQuantity;
                }
            }

            return (uncostedQuantity > 0 && costedQuantity == 0 ? null : amount, uncostedQuantity);
        }

        private static string Key(string? supplierCode) =>
            SeasonalCardBatchResolver.SupplierKey(supplierCode).ToUpperInvariant();
    }
}
