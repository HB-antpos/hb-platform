using System.Data;
using Microsoft.Data.SqlClient;
using SqlSugar;
using DbType = SqlSugar.DbType;

namespace BlazorApp.Api.Data;

/// <summary>
/// 结束 SNAPSHOT 事务，并把连接的隔离级别改回 READ COMMITTED。
/// SQL Server 的隔离级别跟着连接走，提交、回滚、连接池复用都不会复位。不改回来，下一个借到这条连接的
/// 普通写入也按快照执行，和别人同时改同一行就报更新冲突（3960）：2026-12-14 的每日全量刷新因此没跑。
/// </summary>
internal static class SnapshotTransaction
{
    internal const string ResetSql = "SET TRANSACTION ISOLATION LEVEL READ COMMITTED;";

    /// <summary>提交前复位：SqlSugar 提交后会立刻把连接还回连接池，之后就不保证还是同一条连接。</summary>
    internal static async Task CommitAsync(ISqlSugarClient db)
    {
        await WithoutCancellationAsync(db, async () =>
        {
            if (IsSqlServer(db))
                await db.Ado.ExecuteCommandAsync(ResetSql);
            await db.Ado.CommitTranAsync();
        });
    }

    internal static async Task RollbackAsync(ISqlSugarClient db)
    {
        await WithoutCancellationAsync(db, async () =>
        {
            var reset = !IsSqlServer(db);
            try
            {
                if (!reset)
                    await db.Ado.ExecuteCommandAsync(ResetSql);
                reset = true;
            }
            catch
            {
                // 事务已被数据库中止或连接已断时复位不了，下面改为作废连接池。
            }

            try
            {
                await db.Ado.RollbackTranAsync();
            }
            finally
            {
                if (!reset && db.Ado.Connection is SqlConnection connection)
                    SqlConnection.ClearPool(connection);
            }
        });
    }

    internal static async Task CommitAsync(SqlTransaction transaction, CancellationToken cancellationToken)
    {
        await using (var command = new SqlCommand(ResetSql, transaction.Connection, transaction))
            await command.ExecuteNonQueryAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>回滚并复位。不接受业务取消令牌：已取消的令牌会让回滚和复位也跟着取消。失败不抛出，以免盖住原始异常。</summary>
    internal static async Task RollbackAsync(SqlConnection connection, SqlTransaction transaction)
    {
        try
        {
            await transaction.RollbackAsync(CancellationToken.None);
        }
        catch
        {
            // 事务已被数据库中止或连接已断时无需再回滚；隔离级别仍要在下面复位。
        }

        try
        {
            await using var command = new SqlCommand(ResetSql, connection);
            await command.ExecuteNonQueryAsync(CancellationToken.None);
        }
        catch
        {
            SqlConnection.ClearPool(connection);
        }
    }

    private static bool IsSqlServer(ISqlSugarClient db) =>
        db.CurrentConnectionConfig.DbType == DbType.SqlServer;

    /// <summary>业务令牌取消后仍要能结束事务，否则事务和快照级别会留在共享的 SqlSugar 连接上。</summary>
    private static async Task WithoutCancellationAsync(ISqlSugarClient db, Func<Task> action)
    {
        var previousToken = db.Ado.CancellationToken;
        db.Ado.RemoveCancellationToken();
        try
        {
            await action();
        }
        finally
        {
            if (previousToken.HasValue)
                db.Ado.CancellationToken = previousToken.Value;
        }
    }
}
