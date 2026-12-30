-- 群聊库第一版表结构。时间一律 timestamptz（UTC）。
-- 已经在任何环境执行过的迁移文件不能再改（启动时会核对校验值），要改表就新加一个编号。

-- ------------------------------------------------------------------ 人员目录（来源是主后台，这里只是一份副本）

CREATE TABLE chat_store (
    store_code  text        PRIMARY KEY,
    store_name  text        NOT NULL,
    synced_at   timestamptz NOT NULL
);

-- 账号停用或删除时只把 is_enabled 置为 false，行不删：历史消息还要显示他的名字。
CREATE TABLE chat_user (
    user_guid              text        PRIMARY KEY,
    display_name           text        NOT NULL,
    is_enabled             boolean     NOT NULL,
    can_use                boolean     NOT NULL,
    can_manage_members     boolean     NOT NULL,
    can_manage_store_group boolean     NOT NULL,
    is_admin               boolean     NOT NULL,
    synced_at              timestamptz NOT NULL
);

-- 分店代码不设外键：主后台给的账号可能挂在已停用、不在分店清单里的店。
CREATE TABLE chat_user_store (
    user_guid  text    NOT NULL REFERENCES chat_user (user_guid) ON DELETE CASCADE,
    store_code text    NOT NULL,
    is_primary boolean NOT NULL,
    PRIMARY KEY (user_guid, store_code)
);

-- 选人时按分店筛。
CREATE INDEX ix_chat_user_store_store ON chat_user_store (store_code);

-- ------------------------------------------------------------------ 会话和成员

CREATE TABLE conversation (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    kind              text        NOT NULL,
    store_code        text,
    name              text        NOT NULL,
    notice            text,
    notice_updated_by text        REFERENCES chat_user (user_guid),
    notice_updated_at timestamptz,
    muted_all         boolean     NOT NULL DEFAULT false,
    -- 最新一条消息的序号。发消息时先在同一个事务里把它加一，行锁保证同一个群的序号不重不漏。
    last_seq          bigint      NOT NULL DEFAULT 0,
    -- 公司公告群是系统自带的，没有创建人。
    created_by        text        REFERENCES chat_user (user_guid),
    created_at        timestamptz NOT NULL DEFAULT now(),
    dissolved_by      text        REFERENCES chat_user (user_guid),
    dissolved_at      timestamptz,
    CONSTRAINT ck_conversation_kind CHECK (kind IN ('store', 'group', 'announcement')),
    CONSTRAINT ck_conversation_store CHECK ((kind = 'store') = (store_code IS NOT NULL)),
    CONSTRAINT ck_conversation_name CHECK (char_length(btrim(name)) BETWEEN 1 AND 50),
    CONSTRAINT ck_conversation_notice CHECK (char_length(notice) <= 2000),
    CONSTRAINT ck_conversation_last_seq CHECK (last_seq >= 0)
);

-- 一家店只能有一个没解散的门店群；公司公告群全公司只有一个。
CREATE UNIQUE INDEX ux_conversation_store ON conversation (store_code)
    WHERE kind = 'store' AND dissolved_at IS NULL;
CREATE UNIQUE INDEX ux_conversation_announcement ON conversation (kind)
    WHERE kind = 'announcement' AND dissolved_at IS NULL;

CREATE TABLE conversation_member (
    conversation_id uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    user_guid       text        NOT NULL REFERENCES chat_user (user_guid),
    -- added：被人拉进来；auto：公司公告群自动包含。
    joined_via      text        NOT NULL,
    added_by        text        REFERENCES chat_user (user_guid),
    last_read_seq   bigint      NOT NULL DEFAULT 0,
    notify_muted    boolean     NOT NULL DEFAULT false,
    pinned          boolean     NOT NULL DEFAULT false,
    joined_at       timestamptz NOT NULL DEFAULT now(),
    -- 退群、被移出后保留这一行，再进群时清空。查「我在哪些群」必须带 left_at IS NULL。
    left_at         timestamptz,
    PRIMARY KEY (conversation_id, user_guid),
    CONSTRAINT ck_conversation_member_joined_via CHECK (joined_via IN ('added', 'auto')),
    CONSTRAINT ck_conversation_member_last_read CHECK (last_read_seq >= 0)
);

CREATE INDEX ix_conversation_member_user ON conversation_member (user_guid)
    WHERE left_at IS NULL;

-- ------------------------------------------------------------------ 消息

CREATE TABLE message (
    conversation_id   uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    seq               bigint      NOT NULL,
    id                uuid        NOT NULL DEFAULT gen_random_uuid(),
    kind              text        NOT NULL,
    -- 系统消息（谁把谁拉进群）没有发送人，相关的人写在 payload 里。
    sender_guid       text        REFERENCES chat_user (user_guid),
    -- App 给每条消息生成的编号；网络重试时靠它认出是同一条。
    client_message_id text,
    body              text,
    -- 图片、语音、商品卡片、订货单、系统消息的附加数据。商品卡片不存价格和库存。
    payload           jsonb,
    reply_to_seq      bigint,
    created_at        timestamptz NOT NULL DEFAULT now(),
    recalled_by       text        REFERENCES chat_user (user_guid),
    recalled_at       timestamptz,
    PRIMARY KEY (conversation_id, seq),
    CONSTRAINT ux_message_id UNIQUE (id),
    CONSTRAINT ux_message_client_id UNIQUE (sender_guid, client_message_id),
    CONSTRAINT fk_message_reply FOREIGN KEY (conversation_id, reply_to_seq)
        REFERENCES message (conversation_id, seq) ON DELETE SET NULL (reply_to_seq),
    CONSTRAINT ck_message_seq CHECK (seq > 0),
    CONSTRAINT ck_message_kind CHECK (kind IN ('text', 'image', 'voice', 'product', 'order', 'system')),
    CONSTRAINT ck_message_sender CHECK ((kind = 'system') = (sender_guid IS NULL)),
    CONSTRAINT ck_message_client_id CHECK ((kind = 'system') = (client_message_id IS NULL)),
    CONSTRAINT ck_message_body CHECK (char_length(body) <= 2000),
    CONSTRAINT ck_message_reply CHECK (reply_to_seq < seq),
    -- 撤回以后库里不能再留着内容。
    CONSTRAINT ck_message_recalled CHECK (recalled_at IS NULL OR (body IS NULL AND payload IS NULL))
);

-- 删消息时要查「谁引用了它」，没有这个索引会整表扫描。
CREATE INDEX ix_message_reply ON message (conversation_id, reply_to_seq)
    WHERE reply_to_seq IS NOT NULL;

-- 清理任务按时间删旧消息。消息按时间顺序写入，BRIN 索引只占几十 KB。
CREATE INDEX ix_message_created ON message USING brin (created_at);

CREATE TABLE message_mention (
    user_guid       text   NOT NULL REFERENCES chat_user (user_guid),
    conversation_id uuid   NOT NULL,
    seq             bigint NOT NULL,
    PRIMARY KEY (user_guid, conversation_id, seq),
    FOREIGN KEY (conversation_id, seq) REFERENCES message (conversation_id, seq) ON DELETE CASCADE
);

CREATE INDEX ix_message_mention_message ON message_mention (conversation_id, seq);

-- ------------------------------------------------------------------ 图片和语音（文件在对象存储，这里只有记录）

CREATE TABLE attachment (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    uploaded_by     text        NOT NULL REFERENCES chat_user (user_guid),
    kind            text        NOT NULL,
    object_key      text        NOT NULL UNIQUE,
    content_type    text        NOT NULL,
    size_bytes      bigint      NOT NULL,
    width           integer,
    height          integer,
    duration_ms     integer,
    -- 上传后还没发出去时为空。
    message_seq     bigint,
    created_at      timestamptz NOT NULL DEFAULT now(),
    -- 对象存储里的文件已经删掉（撤回或超过保留期）。
    file_deleted_at timestamptz,
    FOREIGN KEY (conversation_id, message_seq) REFERENCES message (conversation_id, seq)
        ON DELETE SET NULL (message_seq),
    CONSTRAINT ck_attachment_kind CHECK (kind IN ('image', 'voice')),
    CONSTRAINT ck_attachment_size CHECK (size_bytes > 0),
    CONSTRAINT ck_attachment_duration CHECK ((kind = 'voice') = (duration_ms IS NOT NULL))
);

CREATE INDEX ix_attachment_message ON attachment (conversation_id, message_seq);
-- 清理任务按时间找还没删文件的附件。
CREATE INDEX ix_attachment_cleanup ON attachment (created_at)
    WHERE file_deleted_at IS NULL;

-- ------------------------------------------------------------------ 推送限频

CREATE TABLE push_throttle (
    user_guid       text        NOT NULL REFERENCES chat_user (user_guid),
    conversation_id uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    last_pushed_at  timestamptz NOT NULL,
    PRIMARY KEY (user_guid, conversation_id)
);

-- ------------------------------------------------------------------ 管理操作记录

-- 故意不设外键：被操作的群和人以后怎么变，都不影响已经写下的记录。
CREATE TABLE audit_log (
    id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at     timestamptz NOT NULL DEFAULT now(),
    actor_guid      text        NOT NULL,
    action          text        NOT NULL,
    conversation_id uuid,
    target_guid     text,
    detail          jsonb
);

CREATE INDEX ix_audit_log_conversation ON audit_log (conversation_id, occurred_at);

-- 只增不改，由数据库兜底，程序写错了也改不动。
CREATE FUNCTION audit_log_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_log 只能新增，不能修改或删除';
END;
$$;

CREATE TRIGGER tr_audit_log_append_only
    BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION audit_log_reject_change();
