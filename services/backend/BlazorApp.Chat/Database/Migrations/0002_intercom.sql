-- 对讲：在门店群里按住说话。不保存录音，这里只有开关、会话和「谁说了几秒」。
-- 上一版程序不读这些表和新列，回滚镜像时不用退表结构。

-- ------------------------------------------------------------------ 打卡当天临时进群

-- shift：不在这家店门店群里的人（借调、新员工）打上班卡后临时进群，第二天自动退出，进出都不发系统消息。
ALTER TABLE conversation_member
    DROP CONSTRAINT ck_conversation_member_joined_via,
    ADD CONSTRAINT ck_conversation_member_joined_via CHECK (joined_via IN ('added', 'auto', 'shift')),
    -- 临时进群的人只看得到这个序号之后的消息；正式成员是 0。
    ADD COLUMN visible_after_seq bigint NOT NULL DEFAULT 0,
    ADD CONSTRAINT ck_conversation_member_visible_after CHECK (visible_after_seq >= 0);

-- 每十分钟要找一遍还在群里的临时成员。
CREATE INDEX ix_conversation_member_shift ON conversation_member (user_guid)
    WHERE joined_via = 'shift' AND left_at IS NULL;

-- ------------------------------------------------------------------ 这张上班卡选了开还是关

-- 按「人 + 上班卡」记，换手机、重装 App 都不会忘，也不会带到下一张卡。没有记录 = 还没问过，App 弹一次提示。
CREATE TABLE intercom_choice (
    user_guid           text        NOT NULL REFERENCES chat_user (user_guid),
    clock_in_punch_guid text        NOT NULL,
    is_open             boolean     NOT NULL,
    updated_at          timestamptz NOT NULL,
    PRIMARY KEY (user_guid, clock_in_punch_guid)
);

CREATE INDEX ix_intercom_choice_updated ON intercom_choice (updated_at);

-- ------------------------------------------------------------------ 每次开启

CREATE TABLE intercom_session (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_guid           text        NOT NULL REFERENCES chat_user (user_guid),
    store_code          text        NOT NULL,
    conversation_id     uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    clock_in_punch_guid text        NOT NULL,
    device_id           text        NOT NULL,
    platform            text        NOT NULL,
    -- 对讲令牌的 SHA-256。锁屏时登录令牌早已过期，手机的原生层靠它收听和说话；原文只在开启时返回一次。
    token_hash          bytea       NOT NULL,
    -- 叫醒这台手机用的推送令牌：苹果是加入频道后拿到的临时对讲令牌，安卓是 FCM 令牌。结束时清空。
    push_kind           text,
    push_token          text,
    -- 苹果开发包的令牌要发到沙盒地址。
    push_sandbox        boolean     NOT NULL DEFAULT false,
    started_at          timestamptz NOT NULL,
    -- 最近一次向主后台确认「还在班」的时间。主后台连不上时沿用，超过 10 分钟就关。
    verified_at         timestamptz NOT NULL,
    ended_at            timestamptz,
    end_reason          text,
    CONSTRAINT ck_intercom_session_platform CHECK (platform IN ('ios', 'android')),
    CONSTRAINT ck_intercom_session_push_kind CHECK (push_kind IN ('apns-ptt', 'fcm')),
    CONSTRAINT ck_intercom_session_push CHECK ((push_kind IS NULL) = (push_token IS NULL)),
    CONSTRAINT ck_intercom_session_end CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
    CONSTRAINT ck_intercom_session_ended_push CHECK (ended_at IS NULL OR push_token IS NULL)
);

-- 同一个账号只有一台手机能开着，后开的顶掉先开的。
CREATE UNIQUE INDEX ux_intercom_session_user ON intercom_session (user_guid)
    WHERE ended_at IS NULL;
CREATE UNIQUE INDEX ux_intercom_session_token ON intercom_session (token_hash);
CREATE INDEX ix_intercom_session_store ON intercom_session (store_code)
    WHERE ended_at IS NULL;
CREATE INDEX ix_intercom_session_ended ON intercom_session (ended_at)
    WHERE ended_at IS NOT NULL;

-- ------------------------------------------------------------------ 谁说了几秒（没有声音，保留 30 天，用来查「为什么没听到」）

CREATE TABLE intercom_talk_log (
    id             uuid        PRIMARY KEY,
    store_code     text        NOT NULL,
    user_guid      text        NOT NULL,
    started_at     timestamptz NOT NULL,
    duration_ms    integer     NOT NULL,
    -- 开始说话时，这家店还有多少人开着对讲。
    listener_count integer     NOT NULL,
    -- 其中真的来取过声音的人数。
    heard_count    integer     NOT NULL,
    end_reason     text        NOT NULL,
    CONSTRAINT ck_intercom_talk_log_duration CHECK (duration_ms >= 0)
);

CREATE INDEX ix_intercom_talk_log_started ON intercom_talk_log (started_at);
