using Npgsql;

namespace BlazorApp.Chat.Database;

/// <summary>手写 SQL 用的几个小工具。参数一律用 $1、$2 占位，不拼进语句；值可能为空时在 SQL 里写明类型（$1::text）。</summary>
internal static class DatabaseExtensions
{
    public static async Task<int> ExecuteAsync(
        this NpgsqlConnection connection, string sql, object?[] args, CancellationToken cancellationToken)
    {
        await using var command = Create(connection, sql, args);
        return await command.ExecuteNonQueryAsync(cancellationToken);
    }

    public static async Task<List<T>> QueryAsync<T>(
        this NpgsqlConnection connection,
        string sql,
        object?[] args,
        Func<NpgsqlDataReader, T> map,
        CancellationToken cancellationToken)
    {
        await using var command = Create(connection, sql, args);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var rows = new List<T>();
        while (await reader.ReadAsync(cancellationToken))
        {
            rows.Add(map(reader));
        }

        return rows;
    }

    public static async Task<T?> QuerySingleAsync<T>(
        this NpgsqlConnection connection,
        string sql,
        object?[] args,
        Func<NpgsqlDataReader, T> map,
        CancellationToken cancellationToken)
        where T : class
    {
        var rows = await connection.QueryAsync(sql, args, map, cancellationToken);
        return rows.Count == 0 ? null : rows[0];
    }

    public static string? GetNullableString(this NpgsqlDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);

    public static T? GetNullable<T>(this NpgsqlDataReader reader, int ordinal)
        where T : struct =>
        reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<T>(ordinal);

    /// <summary>LIKE 的通配符要转义，否则搜「%」会匹配全部。</summary>
    public static string ToLikePattern(string text) =>
        $"%{text.Replace(@"\", @"\\").Replace("%", @"\%").Replace("_", @"\_")}%";

    private static NpgsqlCommand Create(NpgsqlConnection connection, string sql, object?[] args)
    {
        var command = new NpgsqlCommand(sql, connection);
        foreach (var arg in args)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = arg ?? DBNull.Value });
        }

        return command;
    }
}
