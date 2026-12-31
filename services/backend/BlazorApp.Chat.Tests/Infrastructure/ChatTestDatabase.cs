using BlazorApp.Chat.Database;
using Npgsql;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>每个测试一个随机名字的库，跑完删掉。没有测试库时直接失败，不跳过：跳过会让 CI 显示假的通过。</summary>
public sealed class ChatTestDatabase : IAsyncDisposable
{
    private const string ConnectionVariable = "HBCHAT_TEST_PG_CONNECTION";
    private readonly string _name;

    private ChatTestDatabase(string name, string connectionString)
    {
        _name = name;
        ConnectionString = connectionString;
        DataSource = NpgsqlDataSource.Create(connectionString);
    }

    public string ConnectionString { get; }

    public NpgsqlDataSource DataSource { get; }

    public static async Task<ChatTestDatabase> CreateAsync(bool migrate = true)
    {
        var name = $"hbchat_test_{Guid.NewGuid():N}";
        await ExecuteOnServerAsync($"CREATE DATABASE {name}");
        // 关掉连接池：每个测试一个库，池子里留着连接会挡住删库，也会很快用完服务器的连接数。
        var database = new ChatTestDatabase(
            name,
            new NpgsqlConnectionStringBuilder(ServerConnectionString) { Database = name, Pooling = false }.ConnectionString);
        if (migrate)
        {
            await new SchemaMigrator(database.DataSource).MigrateAsync();
        }

        return database;
    }

    public async Task<int> ExecuteAsync(string sql)
    {
        await using var command = DataSource.CreateCommand(sql);
        return await command.ExecuteNonQueryAsync();
    }

    public async Task<T> ScalarAsync<T>(string sql)
    {
        await using var command = DataSource.CreateCommand(sql);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    public async ValueTask DisposeAsync()
    {
        await DataSource.DisposeAsync();
        await ExecuteOnServerAsync($"DROP DATABASE IF EXISTS {_name} WITH (FORCE)");
    }

    private static string ServerConnectionString =>
        Environment.GetEnvironmentVariable(ConnectionVariable) is { Length: > 0 } value
            ? value
            : throw new InvalidOperationException(
                $"没有配置 {ConnectionVariable}。请用 scripts/ci/with-chat-postgres.sh 运行这组测试，不要指向任何正式库。");

    private static async Task ExecuteOnServerAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(
            new NpgsqlConnectionStringBuilder(ServerConnectionString) { Pooling = false }.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}
