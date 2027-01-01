using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>写库存流水。要在拿着分店锁（<see cref="StoreInventoryLock"/>）的事务里调用，库存由调用方接着重算。</summary>
internal static class StoreStockMovementWriter
{
    public static async Task InsertAsync(ISqlSugarClient db, IReadOnlyCollection<StoreStockMovement> movements)
    {
        foreach (var chunk in movements.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            await db.Insertable(chunk.ToList()).ExecuteCommandAsync();
        }
    }

    /// <summary>撤销几笔生效的流水：不删记录，各补一条反向的，再给原来那条打上「已撤销」。</summary>
    public static async Task ReverseAsync(
        ISqlSugarClient db,
        IReadOnlyCollection<StoreStockMovement> movements,
        string reason,
        string? note,
        StoreInventoryOperator op,
        DateTime utcNow,
        DateTime localNow)
    {
        var batchGuid = UuidHelper.GenerateUuid7();
        await InsertAsync(db, movements
            .Select(movement => new StoreStockMovement
            {
                MovementGuid = UuidHelper.GenerateUuid7(),
                BatchGuid = batchGuid,
                StoreCode = movement.StoreCode,
                ProductCode = movement.ProductCode,
                SetCodeId = movement.SetCodeId,
                MovementType = movement.MovementType,
                Quantity = -movement.Quantity,
                OccurredAtUtc = utcNow,
                EffectiveAt = localNow,
                SourceGuid = movement.SourceGuid,
                SourceLineGuid = movement.SourceLineGuid,
                SourceNo = movement.SourceNo,
                Method = StoreStockReceiveMethods.Manual,
                Reason = reason,
                Note = note,
                OperatorUserGuid = op.UserGuid,
                OperatorName = op.Name,
                IsReversal = true,
                ReversesMovementGuid = movement.MovementGuid,
            })
            .ToList());
        foreach (var store in movements.GroupBy(movement => movement.StoreCode, StringComparer.OrdinalIgnoreCase))
        {
            var storeCode = store.Key;
            foreach (var chunk in store.Chunk(StoreInventoryReader.CodesPerQuery))
            {
                var guids = chunk.Select(movement => movement.MovementGuid).ToList();
                await db.Updateable<StoreStockMovement>()
                    .SetColumns(movement => movement.IsReversed == true)
                    .SetColumns(movement => movement.ReversedAtUtc == utcNow)
                    .Where(movement => movement.StoreCode == storeCode && guids.Contains(movement.MovementGuid))
                    .ExecuteCommandAsync();
            }
        }
    }
}
