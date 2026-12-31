using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React
{
    /// <summary>后台「节日贺卡填报统计」：全部分店口径，由控制器的 SeasonalCards.Remaining.ViewAllStores 策略把关。</summary>
    public interface ISeasonalCardStatsReactService
    {
        Task<ApiResponse<SeasonalCardStatsSummaryDto>> GetSummaryAsync(SeasonalCardStatsQueryDto query);
        Task<ApiResponse<SeasonalCardStatsStoreDetailDto>> GetStoreDetailAsync(
            string storeCode,
            SeasonalCardStatsStoreDetailQueryDto query
        );

        /// <summary>各供应商各价格档的估算成本价：列出填报过或已设过成本价的供应商。</summary>
        Task<ApiResponse<List<SeasonalCardSupplierCostDto>>> GetCostPricesAsync();

        /// <summary>保存改动过的成本价（控制器限定管理员），返回保存后的完整列表。</summary>
        Task<ApiResponse<List<SeasonalCardSupplierCostDto>>> SaveCostPricesAsync(SaveSeasonalCardCostPricesDto request);
    }
}
