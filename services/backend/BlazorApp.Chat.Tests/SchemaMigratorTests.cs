using BlazorApp.Chat.Database;
using BlazorApp.Chat.Tests.Infrastructure;
using Npgsql;

namespace BlazorApp.Chat.Tests;

public sealed class SchemaMigratorTests
{
    [Fact]
    public async Task 空库检查不通过_执行后建好全部表_再执行什么都不做()
    {
        await using var database = await ChatTestDatabase.CreateAsync(migrate: false);
        var migrator = new SchemaMigrator(database.DataSource);

        var outdated = await Assert.ThrowsAsync<InvalidOperationException>(() => migrator.CheckAsync());
        Assert.Contains("CHAT_SCHEMA_OUTDATED", outdated.Message);
        // 检查是只读的，不能顺手建表。
        Assert.Equal(0L, await database.ScalarAsync<long>("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"));

        var all = SchemaMigrator.LoadEmbedded().Select(migration => migration.Version).ToList();
        Assert.Equal(all, await migrator.MigrateAsync());
        Assert.Empty(await migrator.MigrateAsync());
        Assert.Equal(all[^1], await migrator.CheckAsync());

        Assert.Equal(
            "attachment,audit_log,call,call_device,call_participant,chat_store,chat_user,chat_user_store,conversation,conversation_member,intercom_choice,intercom_session,intercom_talk_log,message,message_mention,message_pin,push_throttle,schema_migration,store_roster",
            await database.ScalarAsync<string>(
                "SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables WHERE schemaname = 'public'"));
    }

    [Fact]
    public async Task 两个进程同时执行_只跑一遍_都不报错()
    {
        await using var database = await ChatTestDatabase.CreateAsync(migrate: false);

        var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => new SchemaMigrator(database.DataSource).MigrateAsync()));

        Assert.Single(results, executed => executed.Count > 0);
        Assert.Equal(SchemaMigrator.LoadEmbedded().Count, await database.ScalarAsync<long>("SELECT count(*) FROM schema_migration"));
    }

    [Fact]
    public async Task 中途失败_整个编号回滚_也不登记_前面成功的保留()
    {
        await using var database = await ChatTestDatabase.CreateAsync(migrate: false);
        var first = SchemaMigration.Create("0001_first.sql", "CREATE TABLE a (id int);");
        var broken = SchemaMigration.Create("0002_broken.sql", "CREATE TABLE b (id int); SELECT 1 / 0;");

        await Assert.ThrowsAsync<PostgresException>(() => new SchemaMigrator(database.DataSource, [first, broken]).MigrateAsync());

        Assert.True(await database.ScalarAsync<bool>("SELECT to_regclass('a') IS NOT NULL AND to_regclass('b') IS NULL"));
        Assert.Equal(1L, await database.ScalarAsync<long>("SELECT count(*) FROM schema_migration"));

        // 改好以后能接着跑，锁也已经放开。
        var repaired = SchemaMigration.Create("0002_broken.sql", "CREATE TABLE b (id int);");
        Assert.Equal([2], await new SchemaMigrator(database.DataSource, [first, repaired]).MigrateAsync());
    }

    [Fact]
    public async Task 执行过的文件被改_检查和执行都拒绝_只差换行不算()
    {
        await using var database = await ChatTestDatabase.CreateAsync(migrate: false);
        await new SchemaMigrator(database.DataSource, [SchemaMigration.Create("0001_first.sql", "CREATE TABLE a\n(id int);")]).MigrateAsync();

        var crlf = new SchemaMigrator(database.DataSource, [SchemaMigration.Create("0001_first.sql", "CREATE TABLE a\r\n(id int);")]);
        Assert.Equal(1, await crlf.CheckAsync());

        var edited = new SchemaMigrator(database.DataSource, [SchemaMigration.Create("0001_first.sql", "CREATE TABLE a (id bigint);")]);
        Assert.Contains("CHAT_SCHEMA_CHANGED", (await Assert.ThrowsAsync<InvalidOperationException>(() => edited.CheckAsync())).Message);
        Assert.Contains("CHAT_SCHEMA_CHANGED", (await Assert.ThrowsAsync<InvalidOperationException>(() => edited.MigrateAsync())).Message);
    }

    [Fact]
    public async Task 库比程序新_允许启动_方便回滚镜像()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        await database.ExecuteAsync("INSERT INTO schema_migration (version, name, checksum) VALUES (999, 'future', 'x')");

        Assert.Equal(999, await new SchemaMigrator(database.DataSource).CheckAsync());
    }

    [Theory]
    [InlineData("1_first.sql")]
    [InlineData("0001-first.sql")]
    [InlineData("0001_First.sql")]
    public void 文件名不合规_直接报错(string fileName) =>
        Assert.Throws<InvalidOperationException>(() => SchemaMigration.Create(fileName, "SELECT 1"));
}
