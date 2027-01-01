namespace BlazorApp.Api.Features.StoreOrders.Lifecycle.Application.Ports;

internal readonly record struct StoreOrderLifecycleTransactionResult(
    bool IsSuccess,
    Exception? ErrorException
);

internal interface IStoreOrderLifecycleCommandStore
{
    /// <summary>
    /// 流程状态、入库状态都还和读到的一样才改。检查过「没入库」之后、真正改状态之前，分店可能正好点了入库，
    /// 只比流程状态的话订单照样退回，退回后能改数量，而库存已经按原来的实发数加过了。
    /// </summary>
    Task<int> CompareExchangeStatusAsync(
        string orderGuid,
        int? expectedStatus,
        int? expectedInboundStatus,
        int targetStatus,
        DateTime updatedAt,
        string updatedBy
    );

    Task<int> CompareExchangeStatusGroupAsync(
        IReadOnlyList<string> orderGuids,
        int? expectedStatus,
        int? expectedInboundStatus,
        int targetStatus,
        DateTime updatedAt,
        string updatedBy
    );

    Task<StoreOrderLifecycleTransactionResult> ExecuteInTransactionAsync(
        Func<Task> command
    );
}
