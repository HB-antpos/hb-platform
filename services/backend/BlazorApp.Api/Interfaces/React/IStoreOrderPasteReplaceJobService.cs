using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React
{
    /// <summary>
    /// Excel 粘贴导入后台 job 服务。
    /// </summary>
    public interface IStoreOrderPasteReplaceJobService
    {
        /// <summary>
        /// 创建 Excel 粘贴导入 job。
        /// </summary>
        Task<StoreOrderPasteReplaceJobDto> StartJobAsync(
            PasteReplaceOrderLinesDto request,
            CancellationToken cancellationToken = default
        );

        /// <summary>
        /// 创建 Excel 粘贴导入 job，并带上建任务时判定好的「分店订单退货」权限快照。
        /// 任务在后台新作用域里执行，拿不到登录人，所以权限必须由发起请求的一方判定后传入；
        /// 为 true 且写入发货数量时，负数行按退货行导入。不带快照的重载等同 false。
        /// </summary>
        Task<StoreOrderPasteReplaceJobDto> StartJobAsync(
            PasteReplaceOrderLinesDto request,
            bool canRecordReturns,
            CancellationToken cancellationToken = default
        );

        /// <summary>
        /// 获取 Excel 粘贴导入 job 状态。
        /// </summary>
        Task<StoreOrderPasteReplaceJobDto?> GetJobAsync(
            string jobId,
            CancellationToken cancellationToken = default
        );
    }
}
