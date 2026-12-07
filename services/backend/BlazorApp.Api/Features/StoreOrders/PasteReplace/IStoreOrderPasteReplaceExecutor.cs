using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Features.StoreOrders.PasteReplace;

/// <summary>
/// 供 singleton 后台任务在新建 scope 内解析的窄执行端口。
/// </summary>
public interface IStoreOrderPasteReplaceExecutor
{
    /// <summary>不放行退货行：负数照旧过滤（等同 canRecordReturns = false）。</summary>
    Task<ApiResponse<bool>> PasteReplaceOrderLinesAsync(PasteReplaceOrderLinesDto request);

    /// <summary>
    /// 带「分店订单退货」权限快照的入口。后台任务跑在新作用域里拿不到登录人，
    /// 所以权限由建任务的请求判定好再传进来；为 true 且写入发货数量时，负数行按退货行写入。
    /// 这个值只能来自服务端的权限判定，不能取自请求体。
    /// </summary>
    Task<ApiResponse<bool>> PasteReplaceOrderLinesAsync(
        PasteReplaceOrderLinesDto request,
        bool canRecordReturns
    );
}
