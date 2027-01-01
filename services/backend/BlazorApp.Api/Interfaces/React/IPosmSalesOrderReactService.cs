using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React
{
    public interface IPosmSalesOrderReactService
    {
        /// <summary>
        /// 收银记录分页列表与按状态汇总；关键词解析出的商品过多时抛出 PosmSalesOrderQueryRejectedException。
        /// </summary>
        Task<PosmSalesOrderListResultDto> GetSalesOrderListAsync(PosmSalesOrderQueryParams queryParams);
        Task<ApiResponse<PosmSalesOrderDetailResponse>> GetSalesOrderDetailAsync(string orderGuid);

        /// <summary>
        /// 导出：和列表同样的筛选、同样的顺序，一次给出全部订单的逐行明细（不含支付）。
        /// 超过 PosmSalesOrderListRules.MaxExportOrders 单时抛出 PosmSalesOrderQueryRejectedException，不会只给一部分。
        /// </summary>
        Task<List<PosmSalesOrderDetailResponse>> GetSalesOrderExportAsync(PosmSalesOrderQueryParams queryParams);

        /// <summary>
        /// 查询一批订单中被关键词命中的明细商品（货号 / 条码 / 商品名），按订单分组。
        /// 只针对当前页订单执行，不参与列表本身的过滤与分页。
        /// </summary>
        Task<Dictionary<string, List<PosmSalesOrderMatchedProductDto>>> GetMatchedProductsAsync(
            IReadOnlyCollection<string> orderGuids,
            string keyword
        );
    }
}
