-- 按人禁言、置顶消息。
-- 只加列、加表，上一版程序不读它们，回滚镜像时不用退表结构。

-- ------------------------------------------------------------------ 角色等级

-- 主后台角色管理里的等级（一个人有多个角色时取最高）。禁言只能禁等级比自己低的人。
-- 主后台还没给等级时是 0：谁也不比谁高，谁也禁言不了。
ALTER TABLE chat_user
    ADD COLUMN role_level integer NOT NULL DEFAULT 0;

-- ------------------------------------------------------------------ 按人禁言

-- 只管这一个群。被移出群再拉回来，这几列原样留着，没到期的禁言还在。
ALTER TABLE conversation_member
    -- 什么时候禁的。空 = 没被禁言。
    ADD COLUMN muted_at       timestamptz,
    -- 禁到什么时候；空 = 直到有人解除。过了这个时间就算没禁言，这一行不用清。
    ADD COLUMN muted_until    timestamptz,
    ADD COLUMN muted_by       text REFERENCES chat_user (user_guid),
    -- 总部禁的只有总部能解除。存当时的身份：禁的人后来不是总部了，也还按总部禁的算。
    ADD COLUMN muted_by_admin boolean NOT NULL DEFAULT false,
    -- 对讲也不能说（照样能听）。禁言的人自己选的，默认不禁。
    ADD COLUMN muted_intercom boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT ck_conversation_member_mute CHECK (
        (muted_at IS NULL) = (muted_by IS NULL)
        AND (muted_at IS NOT NULL OR (muted_until IS NULL AND NOT muted_by_admin AND NOT muted_intercom))),
    ADD CONSTRAINT ck_conversation_member_mute_until CHECK (muted_until > muted_at);

-- ------------------------------------------------------------------ 置顶消息

-- 一个群最多几条由程序限制。
CREATE TABLE message_pin (
    conversation_id uuid        NOT NULL,
    seq             bigint      NOT NULL,
    pinned_by       text        NOT NULL REFERENCES chat_user (user_guid),
    pinned_at       timestamptz NOT NULL,
    PRIMARY KEY (conversation_id, seq),
    -- 消息到期被清理、群被删掉时，置顶跟着没。
    FOREIGN KEY (conversation_id, seq) REFERENCES message (conversation_id, seq) ON DELETE CASCADE
);
