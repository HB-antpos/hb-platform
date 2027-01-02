using BlazorApp.Shared.Models;
using Microsoft.Data.SqlClient;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 盘点、自用损耗写库的外壳：一次操作 = 一个事务，要么全成要么全败。
/// 被数据库挑中当死锁牺牲方的，事务已经整个退回，自动从头再来一次；连着几次都这样、或者等锁超时，才当成「正忙」，由人再点一次。
/// </summary>
internal static class StoreInventoryTransaction
{
    private const int DeadlockVictim = 1205;
    private const int LockTimeout = 1222;
    private const int MaxAttempts = 3;

    /// <summary>
    /// 按主键批量更新盘点行、流水，或者写完以后还要再读这些行时带上：只许按索引找。光在条件里写上分店还不够，
    /// 表小或者统计信息旧的时候，优化器会改成从头扫整张表，扫到别的店、别的单正在写的行就要等，互相等就是死锁。
    /// 更新时只能用在「按列表更新」上（那种写法是 UPDATE … FROM … JOIN，直接 UPDATE 一张表 SQL Server 不让带）；SQLite 会忽略。
    /// </summary>
    public const string SeekOnly = "WITH(FORCESEEK)";

    /// <param name="write">可能会跑几遍：要用的数据在里面读，别改外面传进来的东西。</param>
    public static async Task<StoreInventoryResult<T>> RunAsync<T>(ISqlSugarClient db, Func<Task<StoreInventoryResult<T>>> write)
    {
        for (var attempt = 1; ; attempt++)
        {
            await db.Ado.BeginTranAsync();
            try
            {
                var result = await write();
                if (result.Success)
                {
                    await db.Ado.CommitTranAsync();
                }
                else
                {
                    await db.Ado.RollbackTranAsync();
                }
                return result;
            }
            catch (Exception exception)
            {
                await db.Ado.RollbackTranAsync();
                switch (FindSqlErrorNumber(exception))
                {
                    case DeadlockVictim when attempt < MaxAttempts:
                        continue;
                    case DeadlockVictim or LockTimeout:
                        return StoreInventoryResult<T>.Fail(Busy);
                    default:
                        throw;
                }
            }
        }
    }

    /// <summary>拿分店锁，再重读设置：等锁的时候可能有人把库存关了，或者整店重算换了「算到哪一天」。</summary>
    public static async Task<(StoreStockSetting? Setting, StoreInventoryError? Error)> LockStoreAsync(ISqlSugarClient db, string storeCode)
    {
        if (!await StoreInventoryLock.TryAcquireAsync(db, storeCode))
        {
            return (null, Busy);
        }
        return await db.Queryable<StoreStockSetting>().FirstAsync(setting => setting.StoreCode == storeCode) is { IsEnabled: true } setting
            ? (setting, null)
            : (null, new StoreInventoryError(409, StoreInventoryErrorCodes.NotEnabled, "这家店还没有启用库存"));
    }

    public static readonly StoreInventoryError Busy = new(409, StoreInventoryErrorCodes.Busy, "这家店的库存正在更新，请稍后再试");

    private static int? FindSqlErrorNumber(Exception? exception)
    {
        for (; exception != null; exception = exception.InnerException)
        {
            if (exception is SqlException sql)
            {
                return sql.Number;
            }
        }
        return null;
    }
}
