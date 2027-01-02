using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 一家店的库存同一时刻只有一处在写：点入库、撤销、自动入库、整店重算都先拿这把锁。
/// 锁跟着事务走，提交或回滚就放开；不同的店互不影响。编辑进货单、处理订单不拿这把锁，所以不会和它们互相等死。
/// </summary>
internal static class StoreInventoryLock
{
    private const int DefaultTimeoutMs = 10_000;

    private const string AcquireSql = """
        DECLARE @result int;
        EXEC @result = sys.sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
            @LockOwner = 'Transaction', @LockTimeout = @timeoutMs;
        SELECT @result;
        """;

    /// <returns>false = 等了一会儿还没轮到。</returns>
    public static Task<bool> TryAcquireAsync(ISqlSugarClient db, string storeCode, int timeoutMs = DefaultTimeoutMs) =>
        AcquireAsync(db, $"StoreInventory:{storeCode.Trim().ToUpperInvariant()}", timeoutMs);

    /// <summary>
    /// 锁住一张盘点单：录数量、提交、作废同一时刻只有一处在改。录数量只拿这把、不拿分店锁，盘点时收银和入库都不受影响；
    /// 提交和作废先拿它、再拿分店锁，顺序固定。
    /// </summary>
    public static Task<bool> TryAcquireCountAsync(ISqlSugarClient db, string countGuid) =>
        AcquireAsync(db, $"StoreStockCount:{countGuid.Trim().ToUpperInvariant()}", DefaultTimeoutMs);

    private static async Task<bool> AcquireAsync(ISqlSugarClient db, string resource, int timeoutMs)
    {
        if (!db.Ado.IsAnyTran())
        {
            throw new InvalidOperationException("分店库存锁必须在事务里申请");
        }
        // SQLite（测试）同一时刻只有一个写事务，不需要这把锁。
        if (db.CurrentConnectionConfig.DbType != DbType.SqlServer)
        {
            return true;
        }
        return await db.Ado.GetIntAsync(
            AcquireSql,
            new SugarParameter("@resource", resource),
            new SugarParameter("@timeoutMs", timeoutMs)) >= 0;
    }

    /// <summary>锁住仓库订单的表头再读，直到事务结束；没有或已删除返回空。</summary>
    public static async Task<WareHouseOrder?> LockOrderAsync(ISqlSugarClient db, string orderGuid)
    {
        if (db.CurrentConnectionConfig.DbType != DbType.SqlServer)
        {
            return await db.Queryable<WareHouseOrder>().FirstAsync(order => order.OrderGUID == orderGuid && !order.IsDeleted);
        }
        return (await db.Ado.SqlQueryAsync<WareHouseOrder>(
            """
            SELECT TOP (1) *
            FROM [dbo].[WareHouseOrder] WITH (UPDLOCK, HOLDLOCK)
            WHERE [OrderGUID] = @OrderGuid AND [IsDeleted] = 0;
            """,
            new SugarParameter("@OrderGuid", orderGuid))).SingleOrDefault();
    }
}
