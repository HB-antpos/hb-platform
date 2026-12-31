using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Npgsql;

namespace BlazorApp.Chat.Database;

/// <summary>一个编号的迁移文件。<paramref name="Checksum"/> 按统一成 LF 的内容计算，检出时换行不同不算改动。</summary>
public sealed record SchemaMigration(int Version, string Name, string Sql, string Checksum)
{
    public static SchemaMigration Create(string fileName, string sql)
    {
        var match = Regex.Match(fileName, @"^(\d{4})_([a-z0-9_]+)\.sql$");
        if (!match.Success)
        {
            throw new InvalidOperationException($"迁移文件名不对：{fileName}，应为四位编号加下划线，例如 0002_add_table.sql。");
        }

        var normalized = sql.ReplaceLineEndings("\n");
        return new SchemaMigration(
            int.Parse(match.Groups[1].Value),
            match.Groups[2].Value,
            normalized,
            Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(normalized))));
    }
}

/// <summary>
/// 群聊库的表结构只由编号的 SQL 文件决定，必须用 <c>--schema=migrate</c> 显式执行。
/// 服务启动时只检查，缺了或对不上就拒绝启动，绝不自动改表。
/// </summary>
public sealed class SchemaMigrator(NpgsqlDataSource dataSource, IReadOnlyList<SchemaMigration> migrations)
{
    /// <summary>随便取的固定数字：同一时刻只允许一个进程跑迁移。</summary>
    private const long AdvisoryLockKey = 7_203_110_001;

    public SchemaMigrator(NpgsqlDataSource dataSource)
        : this(dataSource, LoadEmbedded())
    {
    }

    public static IReadOnlyList<SchemaMigration> LoadEmbedded()
    {
        const string prefix = "migrations/";
        var assembly = Assembly.GetExecutingAssembly();
        var loaded = assembly.GetManifestResourceNames()
            .Where(name => name.StartsWith(prefix, StringComparison.Ordinal))
            .Select(name =>
            {
                using var reader = new StreamReader(assembly.GetManifestResourceStream(name)!, Encoding.UTF8);
                return SchemaMigration.Create(name[prefix.Length..], reader.ReadToEnd());
            })
            .OrderBy(migration => migration.Version)
            .ToList();

        for (var index = 0; index < loaded.Count; index++)
        {
            if (loaded[index].Version != index + 1)
            {
                throw new InvalidOperationException($"迁移编号必须从 1 开始连续、不重复，第 {index + 1} 个却是 {loaded[index].Version}。");
            }
        }

        return loaded;
    }

    /// <summary>按顺序执行还没跑过的迁移，每个一个事务。返回这次执行的编号。</summary>
    public async Task<IReadOnlyList<int>> MigrateAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 会话级锁：连接关闭时自动释放，进程中途被杀也不会留下死锁。
        await ExecuteAsync(connection, null, $"SELECT pg_advisory_lock({AdvisoryLockKey})", cancellationToken);
        try
        {
            await ExecuteAsync(
                connection,
                null,
                """
                CREATE TABLE IF NOT EXISTS schema_migration (
                    version    integer     PRIMARY KEY,
                    name       text        NOT NULL,
                    checksum   text        NOT NULL,
                    applied_at timestamptz NOT NULL DEFAULT now()
                )
                """,
                cancellationToken);

            var applied = await ReadAppliedAsync(connection, cancellationToken);
            EnsureUnchanged(applied);

            var executed = new List<int>();
            foreach (var migration in migrations.Where(migration => !applied.ContainsKey(migration.Version)))
            {
                await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
                await ExecuteAsync(connection, transaction, migration.Sql, cancellationToken);
                await using var record = new NpgsqlCommand(
                    "INSERT INTO schema_migration (version, name, checksum) VALUES ($1, $2, $3)", connection, transaction)
                {
                    Parameters =
                    {
                        new() { Value = migration.Version },
                        new() { Value = migration.Name },
                        new() { Value = migration.Checksum },
                    },
                };
                await record.ExecuteNonQueryAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                executed.Add(migration.Version);
            }

            return executed;
        }
        finally
        {
            await ExecuteAsync(connection, null, $"SELECT pg_advisory_unlock({AdvisoryLockKey})", CancellationToken.None);
        }
    }

    /// <summary>
    /// 只读检查，返回库里的最新编号。库比程序新是允许的：回滚到上一个镜像时表结构不会跟着退，
    /// 所以新迁移必须保证上一版程序还能用。
    /// </summary>
    public async Task<int> CheckAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var applied = await ReadAppliedAsync(connection, cancellationToken);
        EnsureUnchanged(applied);
        var missing = migrations.Where(migration => !applied.ContainsKey(migration.Version)).Select(migration => migration.Version).ToList();
        if (missing.Count > 0)
        {
            throw new InvalidOperationException(
                $"CHAT_SCHEMA_OUTDATED: 群聊库缺少迁移 {string.Join(", ", missing)}，请先执行 --schema=migrate。");
        }

        return applied.Count == 0 ? 0 : applied.Keys.Max();
    }

    private void EnsureUnchanged(IReadOnlyDictionary<int, string> applied)
    {
        foreach (var migration in migrations)
        {
            if (applied.TryGetValue(migration.Version, out var checksum) && checksum != migration.Checksum)
            {
                throw new InvalidOperationException(
                    $"CHAT_SCHEMA_CHANGED: 迁移 {migration.Version:D4}_{migration.Name} 执行后文件又被改过。请恢复原文件，改动另开一个新编号。");
            }
        }
    }

    private static async Task<Dictionary<int, string>> ReadAppliedAsync(NpgsqlConnection connection, CancellationToken cancellationToken)
    {
        var applied = new Dictionary<int, string>();
        await using (var exists = new NpgsqlCommand("SELECT to_regclass('schema_migration') IS NOT NULL", connection))
        {
            if (await exists.ExecuteScalarAsync(cancellationToken) is not true)
            {
                return applied;
            }
        }

        await using var command = new NpgsqlCommand("SELECT version, checksum FROM schema_migration", connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            applied[reader.GetInt32(0)] = reader.GetString(1);
        }

        return applied;
    }

    private static async Task ExecuteAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        string sql,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(sql, connection, transaction) { CommandTimeout = 300 };
        await command.ExecuteNonQueryAsync(cancellationToken);
    }
}
