using BlazorApp.Api.Features.StoreInventory;

namespace BlazorApp.Api.Features.StoreOrders.Lifecycle.Domain;

/// <param name="InboundStatus">读到的入库状态；改流程状态时和它比对，中间变过就算冲突。</param>
/// <param name="IsReceived">分店已经按这张订单入库、还没撤销；分店没启用库存的永远是 false。</param>
internal sealed record StoreOrderLifecycleSnapshot(
    string OrderGuid,
    int? FlowStatus,
    int? InboundStatus = null,
    bool IsReceived = false
);

internal sealed record StoreOrderLifecycleFailure(string? ErrorCode, string Message);

internal static class StoreOrderLifecycleFailures
{
    internal static readonly StoreOrderLifecycleFailure OrderNotFound =
        new(null, "订单不存在");

    internal static readonly StoreOrderLifecycleFailure OrderNotFoundEnglish =
        new(null, "Order not found");

    internal static readonly StoreOrderLifecycleFailure BatchOrderNotFound =
        new("ORDER_NOT_FOUND", "部分订单不存在或已删除");

    internal static readonly StoreOrderLifecycleFailure NoOrdersSpecified =
        new(null, "No orders specified");

    internal static readonly StoreOrderLifecycleFailure OrderStatusConflict =
        new("ORDER_STATUS_CONFLICT", "订单状态已被其他操作更新，请刷新后重试");

    internal static readonly StoreOrderLifecycleFailure OrderReceived =
        new(OrderReceiptGuard.ErrorCode, OrderReceiptGuard.Message);

    internal static readonly StoreOrderLifecycleFailure BatchUpdateFailed =
        new(null, "批量更新订单状态失败");
}

internal sealed class StoreOrderStatusConcurrencyException : Exception
{
    internal StoreOrderStatusConcurrencyException()
        : base("订单状态已被其他操作更新") { }
}
