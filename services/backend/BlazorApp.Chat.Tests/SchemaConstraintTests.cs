using BlazorApp.Chat.Tests.Infrastructure;
using Npgsql;

namespace BlazorApp.Chat.Tests;

/// <summary>数据库自己要守住的规则：就算程序写错了，也写不进坏数据。</summary>
public sealed class SchemaConstraintTests : IAsyncLifetime
{
    private const string Group = "00000000-0000-0000-0000-000000000001";
    private ChatTestDatabase _database = null!;

    public async Task InitializeAsync()
    {
        _database = await ChatTestDatabase.CreateAsync();
        await _database.ExecuteAsync(
            $"""
            INSERT INTO chat_user (user_guid, display_name, is_enabled, can_use, can_manage_members, can_manage_store_group, is_admin, synced_at)
            SELECT guid, guid, true, true, false, false, false, now() FROM unnest(ARRAY['mia', 'ava']) AS guid;
            INSERT INTO conversation (id, kind, name) VALUES ('{Group}', 'group', '理货小组');
            INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body) VALUES ('{Group}', 1, 'text', 'mia', 'm-1', '价签打好了');
            INSERT INTO call (conversation_id, kind, started_by, started_at) SELECT '{Group}', 'video', 'mia', now() FROM generate_series(1, 2);
            """);
    }

    public async Task DisposeAsync() => await _database.DisposeAsync();

    [Fact]
    public async Task 一家店只有一个没解散的门店群_公告群全公司只有一个()
    {
        const string storeGroup = "INSERT INTO conversation (kind, store_code, name) VALUES ('store', '1042', '1042 门店群')";
        const string announcement = "INSERT INTO conversation (kind, name) VALUES ('announcement', '公司公告')";
        await _database.ExecuteAsync(storeGroup);
        await _database.ExecuteAsync(announcement);

        await AssertRejectedAsync(storeGroup, "ux_conversation_store");
        await AssertRejectedAsync(announcement, "ux_conversation_announcement");

        // 解散以后可以重新建。
        await _database.ExecuteAsync("UPDATE conversation SET dissolved_at = now() WHERE store_code = '1042'");
        await _database.ExecuteAsync(storeGroup);
    }

    [Theory]
    [InlineData("INSERT INTO conversation (kind, name) VALUES ('store', '没写分店')", "ck_conversation_store")]
    [InlineData("INSERT INTO conversation (kind, store_code, name) VALUES ('group', '1042', '普通群')", "ck_conversation_store")]
    [InlineData("INSERT INTO conversation (kind, name) VALUES ('group', '  ')", "ck_conversation_name")]
    [InlineData("INSERT INTO conversation (kind, name, direct_user_a) VALUES ('direct', 'direct', 'ava')", "ck_conversation_direct")]
    [InlineData("INSERT INTO conversation (kind, name, direct_user_a, direct_user_b) VALUES ('group', '普通群', 'ava', 'mia')", "ck_conversation_direct")]
    [InlineData("INSERT INTO conversation (kind, name, direct_user_a, direct_user_b) VALUES ('direct', 'direct', 'mia', 'ava')", "ck_conversation_direct_order")]
    [InlineData("INSERT INTO conversation (kind, name, direct_user_a, direct_user_b) VALUES ('direct', 'direct', 'ava', 'ava')", "ck_conversation_direct_order")]
    [InlineData("INSERT INTO conversation (kind, name, direct_user_a, direct_user_b) SELECT 'direct', 'direct', 'ava', 'mia' FROM generate_series(1, 2)", "ux_conversation_direct")]
    [InlineData("UPDATE conversation SET icon_text = 'K' WHERE kind = 'group'", "ck_conversation_icon")]
    [InlineData("UPDATE conversation SET icon_color = 'teal' WHERE kind = 'group'", "ck_conversation_icon")]
    [InlineData("UPDATE conversation SET icon_text = 'K', icon_symbol = 'warehouse', icon_color = 'teal' WHERE kind = 'group'", "ck_conversation_icon")]
    [InlineData("INSERT INTO conversation (kind, name, icon_text, icon_color) VALUES ('announcement', '公司公告', '公', 'teal')", "ck_conversation_icon")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body) VALUES ('" + Group + "', 2, 'text', 'mia', 'm-1', '重发')", "ux_message_client_id")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body) VALUES ('" + Group + "', 1, 'text', 'ava', 'a-1', '同一个序号')", "message_pkey")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, client_message_id, body) VALUES ('" + Group + "', 2, 'text', 'x', '没有发送人')", "ck_message_sender")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body, reply_to_seq) VALUES ('" + Group + "', 3, 'text', 'mia', 'm-3', '引用不存在的', 2)", "fk_message_reply")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, payload) VALUES ('" + Group + "', 2, 'punch', '{}')", "ck_message_source_key")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body, source_key) VALUES ('" + Group + "', 2, 'text', 'mia', 'm-2', 'x', 'k')", "ck_message_source_key")]
    [InlineData("INSERT INTO message (conversation_id, seq, kind, payload, source_key) SELECT '" + Group + "', n, 'punch', '{}', 'k' FROM generate_series(2, 3) n", "ux_message_source_key")]
    [InlineData("UPDATE message SET recalled_at = now() WHERE seq = 1", "ck_message_recalled")]
    [InlineData("INSERT INTO call_participant (call_id, user_guid, state, invited_at, ring_until) SELECT id, 'ava', 'ringing', now(), now() FROM call", "ux_call_participant_active")]
    [InlineData("INSERT INTO call_participant (call_id, user_guid, state, invited_at) SELECT id, 'mia', 'ringing', now() FROM call LIMIT 1", "ck_call_participant_ringing")]
    [InlineData("INSERT INTO call_participant (call_id, user_guid, state, invited_at) SELECT id, 'mia', 'joined', now() FROM call LIMIT 1", "ck_call_participant_joined")]
    [InlineData("UPDATE call SET ended_at = now()", "ck_call_end")]
    [InlineData("INSERT INTO call_device (device_id, user_guid, platform, push_kind, updated_at) VALUES ('d', 'mia', 'ios', 'apns-voip', now())", "ck_call_device_push")]
    public async Task 不合规的数据写不进去(string sql, string constraint) => await AssertRejectedAsync(sql, constraint);

    [Fact]
    public async Task 另一个人可以用相同的客户端编号_撤回清空内容后可以保存()
    {
        await _database.ExecuteAsync(
            $"INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body) VALUES ('{Group}', 2, 'text', 'ava', 'm-1', '收到')");
        Assert.Equal(1, await _database.ExecuteAsync(
            "UPDATE message SET recalled_at = now(), recalled_by = 'mia', body = NULL, payload = NULL WHERE seq = 1"));
    }

    [Fact]
    public async Task 清理旧消息_引用它的消息和附件记录留着_提到谁的记录一起删()
    {
        await _database.ExecuteAsync(
            $"""
            INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body, reply_to_seq) VALUES ('{Group}', 2, 'text', 'ava', 'a-1', '收到', 1);
            INSERT INTO message_mention (user_guid, conversation_id, seq) VALUES ('ava', '{Group}', 1);
            INSERT INTO attachment (conversation_id, uploaded_by, kind, object_key, content_type, size_bytes, message_seq) VALUES ('{Group}', 'mia', 'image', 'k', 'image/jpeg', 1, 1);
            DELETE FROM message WHERE seq = 1;
            """);

        Assert.Equal("收到", await _database.ScalarAsync<string>("SELECT body FROM message WHERE reply_to_seq IS NULL"));
        Assert.Equal(0L, await _database.ScalarAsync<long>("SELECT count(*) FROM message_mention"));
        // 附件记录要留着，清理任务才知道对象存储里还有文件没删。
        Assert.Equal(1L, await _database.ScalarAsync<long>(
            "SELECT count(*) FROM attachment WHERE message_seq IS NULL AND conversation_id IS NOT NULL"));
    }

    [Theory]
    [InlineData("UPDATE audit_log SET action = 'x'")]
    [InlineData("DELETE FROM audit_log")]
    [InlineData("TRUNCATE audit_log")]
    public async Task 管理操作记录只能新增(string sql)
    {
        await _database.ExecuteAsync("INSERT INTO audit_log (actor_guid, action) VALUES ('boss', 'conversation.create')");

        await Assert.ThrowsAsync<PostgresException>(() => _database.ExecuteAsync(sql));

        Assert.Equal(1L, await _database.ScalarAsync<long>("SELECT count(*) FROM audit_log WHERE action = 'conversation.create'"));
    }

    private async Task AssertRejectedAsync(string sql, string constraint)
    {
        var error = await Assert.ThrowsAsync<PostgresException>(() => _database.ExecuteAsync(sql));
        Assert.Equal(constraint, error.ConstraintName);
    }
}
