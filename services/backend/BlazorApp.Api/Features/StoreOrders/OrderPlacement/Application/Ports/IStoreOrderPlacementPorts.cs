using BlazorApp.Api.Features.StoreOrders.OrderPlacement.Domain;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Features.StoreOrders.OrderPlacement.Application.Ports;

internal interface IStoreOrderPlacementGateCoordinator
{
    Task<ApiResponse<T>> ExecuteWithProcessGateAsync<T>(
        string storeCode,
        bool bypassPreorderGate,
        string entryPoint,
        Func<StoreOrderPlacementGateContext, Task<ApiResponse<T>>> command,
        // 调用方请求令牌：只用于识别客户端中止（此时门禁不 fail-open，取消原样上抛），不传给数据库调用。
        CancellationToken requestAborted = default
    );

    Task<StoreOrderPlacementGateDecision> IsBlockedInsideTransactionAsync(
        StoreOrderPlacementGateContext context,
        string storeCode,
        string entryPoint,
        CancellationToken requestAborted = default
    );
}

internal interface IStoreOrderPlacementOrderStore
{
    Task<ApiResponse<T>> ExecuteInTransactionAsync<T>(
        Func<Task<ApiResponse<T>>> command
    );

    Task<string> InsertCreatedOrderAsync(
        string storeCode,
        string? remarks,
        string orderNo,
        DateTime now,
        string actorName
    );

    Task<StoreOrderCopySource?> GetCopySourceAsync(string sourceOrderGuid);

    Task<CopyOrderResultDto> InsertCopiedOrderAsync(
        StoreOrderCopySource source,
        string targetStoreCode,
        bool copyOrderQuantity,
        bool copyAllocQuantity,
        string orderNo,
        DateTime now,
        string actorName
    );
}

/// <summary>
/// 订单提交成功之后的后续动作：调用时提交的事务已经结束、门禁已经放开。
/// 实现不得抛异常，也不得让已经成功的提交变成失败。
/// 现在只有一个实现：把订货推荐里这张单上的商品当场刷新（StoreReorderOrderSubmittedListener）。
/// </summary>
internal interface IStoreOrderSubmittedListener
{
    Task OrderSubmittedAsync(string storeCode, string orderGuid);
}

internal interface IStoreOrderPlacementExecutionContext
{
    string ActorName { get; }

    DateTime LocalNow { get; }

    Task<bool> CanBypassPreorderCompletionAsync();
}
