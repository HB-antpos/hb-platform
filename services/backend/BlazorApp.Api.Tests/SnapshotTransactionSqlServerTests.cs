using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using Microsoft.Data.SqlClient;
using SqlSugar;
using Xunit;
using DbType = SqlSugar.DbType;
using IsolationLevel = System.Data.IsolationLevel;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 用真实 SQL Server 核对：快照事务结束后，从连接池借到同一条连接的人拿到的是 READ COMMITTED。
/// 连接池上限设为 1，保证前后两次用的是同一条物理连接。
/// </summary>
public sealed class SnapshotTransactionSqlServerTests : IAsyncLifetime
{
    private const short ReadCommitted = 2;
    private const short Snapshot = 5;

    private readonly string _databaseName = "HbSnapshotTran_" + Guid.NewGuid().ToString("N");
    private string _master = string.Empty;
    private string _pooled = string.Empty;

    [SalesStatisticsPosmWatermarkSqlServerFact]
    [Trait("Category", "SQL")]
    public async Task 直接提交会把快照级别留给下一个使用者()
    {
        // 对照组：说明连接池确实不复位。哪天驱动或数据库改了行为，这条会先失败，复位代码就可以去掉。
        await using (var connection = await OpenAsync())
        {
            await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync(IsolationLevel.Snapshot);
            await transaction.CommitAsync();
        }

        Assert.Equal(Snapshot, await ReadPooledIsolationLevelAsync());
    }

    [SalesStatisticsPosmWatermarkSqlServerFact]
    [Trait("Category", "SQL")]
    public async Task SqlSugar快照读成功失败或取消后都复位()
    {
        using var db = CreateDb();
        Assert.Equal(1, await SqlServerSnapshotRead.ExecuteAsync(db, () => db.Ado.GetIntAsync("SELECT COUNT(*) FROM dbo.Counter")));
        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());

        await Assert.ThrowsAnyAsync<Exception>(() =>
            SqlServerSnapshotRead.ExecuteAsync(db, () => db.Ado.GetIntAsync("SELECT 1 / 0")));
        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());

        using var cancellation = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<Exception>(() => SqlServerSnapshotRead.ExecuteAsync<int>(db, () =>
        {
            db.Ado.CancellationToken = cancellation.Token;
            cancellation.Cancel();
            throw new OperationCanceledException(cancellation.Token);
        }));
        Assert.Null(db.Ado.Transaction);
        Assert.Equal(cancellation.Token, db.Ado.CancellationToken);
        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());
    }

    [SalesStatisticsPosmWatermarkSqlServerFact]
    [Trait("Category", "SQL")]
    public async Task SqlSugar事务已被更新冲突中止时仍不留下快照级别()
    {
        using (var db = CreateDb())
        {
            await db.Ado.BeginTranAsync(IsolationLevel.Snapshot);
            await db.Ado.GetIntAsync("SELECT Value FROM dbo.Counter");
            await ExecuteAsync(_master, $"UPDATE [{_databaseName}].dbo.Counter SET Value += 1");
            var conflict = await Assert.ThrowsAsync<SqlException>(() =>
                db.Ado.ExecuteCommandAsync("UPDATE dbo.Counter SET Value += 1"));
            Assert.Equal(3960, conflict.Number);
            try
            {
                await SnapshotTransaction.RollbackAsync(db);
            }
            catch (InvalidOperationException)
            {
                // 事务已由数据库结束，驱动会拒绝再次回滚；这里只关心连接有没有带着快照级别还回去。
            }
        }

        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());
    }

    [SalesStatisticsPosmWatermarkSqlServerFact]
    [Trait("Category", "SQL")]
    public async Task 原生连接提交和回滚后都复位()
    {
        await using (var connection = await OpenAsync())
        {
            await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync(IsolationLevel.Snapshot);
            await SnapshotTransaction.CommitAsync(transaction, CancellationToken.None);
        }
        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());

        await using (var connection = await OpenAsync())
        {
            await using var transaction = (SqlTransaction)await connection.BeginTransactionAsync(IsolationLevel.Snapshot);
            await using var command = new SqlCommand("WAITFOR DELAY '00:00:10'", connection, transaction);
            using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(300));
            await Assert.ThrowsAnyAsync<Exception>(() => command.ExecuteNonQueryAsync(cancellation.Token));
            await SnapshotTransaction.RollbackAsync(connection, transaction);
        }
        Assert.Equal(ReadCommitted, await ReadPooledIsolationLevelAsync());
    }

    public async Task InitializeAsync()
    {
        // 未配置真实 SQL Server 时用例已被跳过，这里只防御性返回。
        var configured = Environment.GetEnvironmentVariable("SALES_STATISTICS_RECOVERY_SQLSERVER_TEST_CONNECTION");
        if (string.IsNullOrWhiteSpace(configured))
            return;

        var builder = new SqlConnectionStringBuilder(configured) { ConnectRetryCount = 0 };
        var dataSource = builder.DataSource.Trim();
        if (dataSource.StartsWith("tcp:", StringComparison.OrdinalIgnoreCase))
            dataSource = dataSource[4..];
        // 生产硬禁止：只允许本机 SQL Server。
        Assert.Contains(dataSource.Split(',', 2)[0].Trim('[', ']'), new[] { "127.0.0.1", "localhost", "::1" }, StringComparer.OrdinalIgnoreCase);

        builder.InitialCatalog = "master";
        _master = builder.ConnectionString;
        builder.InitialCatalog = _databaseName;
        builder.MaxPoolSize = 1;
        _pooled = builder.ConnectionString;
        await ExecuteAsync(_master, $"CREATE DATABASE [{_databaseName}]");
        await ExecuteAsync(_master, $"ALTER DATABASE [{_databaseName}] SET ALLOW_SNAPSHOT_ISOLATION ON");
        await ExecuteAsync(_master, $"CREATE TABLE [{_databaseName}].dbo.Counter (Id int PRIMARY KEY, Value int); INSERT [{_databaseName}].dbo.Counter VALUES (1, 0);");
    }

    public async Task DisposeAsync()
    {
        if (_master.Length == 0)
            return;
        await ExecuteAsync(_master, $"ALTER DATABASE [{_databaseName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{_databaseName}];");
    }

    private SqlSugarClient CreateDb() => new(new ConnectionConfig
    {
        ConnectionString = _pooled,
        DbType = DbType.SqlServer,
        IsAutoCloseConnection = true,
    });

    private async Task<SqlConnection> OpenAsync()
    {
        var connection = new SqlConnection(_pooled);
        await connection.OpenAsync();
        return connection;
    }

    private async Task<short> ReadPooledIsolationLevelAsync()
    {
        await using var connection = await OpenAsync();
        await using var command = new SqlCommand(
            "SELECT transaction_isolation_level FROM sys.dm_exec_sessions WHERE session_id = @@SPID", connection);
        return (short)(await command.ExecuteScalarAsync())!;
    }

    private static async Task ExecuteAsync(string connectionString, string sql)
    {
        await using var connection = new SqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new SqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
