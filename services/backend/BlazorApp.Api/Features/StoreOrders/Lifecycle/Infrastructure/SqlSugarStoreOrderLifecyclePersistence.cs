using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreOrders.Lifecycle.Application.Ports;
using BlazorApp.Api.Features.StoreOrders.Lifecycle.Domain;
using BlazorApp.Api.Features.StoreOrders.Lifecycle.Queries;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreOrders.Lifecycle.Infrastructure;

internal sealed class SqlSugarStoreOrderLifecyclePersistence(SqlSugarContext context)
    : IStoreOrderLifecycleQueryHandler,
        IStoreOrderLifecycleCommandStore
{
    private readonly ISqlSugarClient _db = context.Db;

    public async Task<StoreOrderLifecycleSnapshot?> HandleAsync(
        GetStoreOrderLifecycleQuery query
    )
    {
        // Query 自身不开事务；批量命令调用时复用命令已经建立的唯一事务边界。
        var order = await _db.Queryable<WareHouseOrder>()
            .Where(candidate => candidate.OrderGUID == query.OrderGuid && !candidate.IsDeleted)
            .FirstAsync();
        return order == null
            ? null
            : new StoreOrderLifecycleSnapshot(
                order.OrderGUID,
                order.FlowStatus,
                order.InboundStatus,
                await OrderReceiptGuard.IsReceivedAsync(_db, order)
            );
    }

    public async Task<IReadOnlyList<StoreOrderLifecycleSnapshot>> HandleAsync(
        GetStoreOrderLifecyclesQuery query
    )
    {
        var orderGuids = query.OrderGuids.ToList();
        var orders = await _db.Queryable<WareHouseOrder>()
            .Where(candidate => orderGuids.Contains(candidate.OrderGUID) && !candidate.IsDeleted)
            .ToListAsync();
        var received = await OrderReceiptGuard.GetReceivedAsync(_db, orders);
        return orders
            .Select(order => new StoreOrderLifecycleSnapshot(
                order.OrderGUID,
                order.FlowStatus,
                order.InboundStatus,
                received.Contains(order.OrderGUID)
            ))
            .ToList();
    }

    public Task<int> CompareExchangeStatusAsync(
        string orderGuid,
        int? expectedStatus,
        int? expectedInboundStatus,
        int targetStatus,
        DateTime updatedAt,
        string updatedBy
    )
    {
        var inboundStatus = expectedInboundStatus ?? InboundStatuses.NotReceived;
        return _db.Updateable<WareHouseOrder>()
            .SetColumns(order => new WareHouseOrder
            {
                FlowStatus = targetStatus,
                UpdatedAt = updatedAt,
                UpdatedBy = updatedBy,
            })
            .Where(order =>
                order.OrderGUID == orderGuid
                && !order.IsDeleted
                && order.FlowStatus == expectedStatus
                && SqlFunc.IsNull(order.InboundStatus, InboundStatuses.NotReceived) == inboundStatus
            )
            .ExecuteCommandAsync();
    }

    public Task<int> CompareExchangeStatusGroupAsync(
        IReadOnlyList<string> orderGuids,
        int? expectedStatus,
        int? expectedInboundStatus,
        int targetStatus,
        DateTime updatedAt,
        string updatedBy
    )
    {
        var groupOrderGuids = orderGuids.ToList();
        var inboundStatus = expectedInboundStatus ?? InboundStatuses.NotReceived;
        return _db.Updateable<WareHouseOrder>()
            .SetColumns(order => new WareHouseOrder
            {
                FlowStatus = targetStatus,
                UpdatedAt = updatedAt,
                UpdatedBy = updatedBy,
            })
            .Where(order =>
                groupOrderGuids.Contains(order.OrderGUID)
                && !order.IsDeleted
                && order.FlowStatus == expectedStatus
                && SqlFunc.IsNull(order.InboundStatus, InboundStatuses.NotReceived) == inboundStatus
            )
            .ExecuteCommandAsync();
    }

    public async Task<StoreOrderLifecycleTransactionResult> ExecuteInTransactionAsync(
        Func<Task> command
    )
    {
        var transaction = await _db.Ado.UseTranAsync(command);
        return new StoreOrderLifecycleTransactionResult(
            transaction.IsSuccess,
            transaction.ErrorException
        );
    }
}
