-- 群聊里的视频和语音通话。声音和画面走 LiveKit，不经过这里、也不保存；这里只有谁能响、谁在哪通电话里、几点到几点。
-- 只加列、加表，上一版程序不读它们，回滚镜像时不用退表结构。

-- ------------------------------------------------------------------ 能不能通话

-- 主后台的 Chat.Call。主后台还没给时是 false：打不了，也响不了。
ALTER TABLE chat_user
    ADD COLUMN can_call boolean NOT NULL DEFAULT false;

-- ------------------------------------------------------------------ 哪台手机能响

-- App 登录后登记，退出登录时删。一条都没有 = 他的 App 太旧，打给他的人马上看到「对方的 App 需要更新」。
CREATE TABLE call_device (
    -- App 给这台手机生成的固定编号。一台手机同时只登着一个账号，换人登录就换成新的人。
    device_id       text        PRIMARY KEY,
    user_guid       text        NOT NULL REFERENCES chat_user (user_guid),
    platform        text        NOT NULL,
    -- 叫醒这台手机用的推送令牌：苹果是来电推送（VoIP）令牌，安卓是 FCM 令牌。没有谷歌服务的 PDA 是空的，靠下面的等来电令牌。
    push_kind       text,
    push_token      text,
    -- 苹果开发包的令牌要发到沙盒地址。
    push_sandbox    boolean     NOT NULL DEFAULT false,
    -- 等来电令牌的 SHA-256。没有谷歌服务的 PDA 在后台一直挂着一条连接等来电，那时登录令牌早已过期，靠它认。
    wait_token_hash bytea,
    updated_at      timestamptz NOT NULL,
    CONSTRAINT ck_call_device_platform CHECK (platform IN ('ios', 'android')),
    CONSTRAINT ck_call_device_push_kind CHECK (push_kind IN ('apns-voip', 'fcm')),
    CONSTRAINT ck_call_device_push CHECK ((push_kind IS NULL) = (push_token IS NULL))
);

CREATE INDEX ix_call_device_user ON call_device (user_guid);
CREATE UNIQUE INDEX ux_call_device_wait_token ON call_device (wait_token_hash);

-- ------------------------------------------------------------------ 每一通电话

CREATE TABLE call (
    -- 同时是 LiveKit 的房间名。
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid        NOT NULL REFERENCES conversation (id) ON DELETE CASCADE,
    kind            text        NOT NULL,
    started_by      text        NOT NULL REFERENCES chat_user (user_guid),
    started_at      timestamptz NOT NULL,
    -- 第一次有两个人都在通话里的时间；空 = 没接通过。
    answered_at     timestamptz,
    ended_at        timestamptz,
    end_reason      text,
    CONSTRAINT ck_call_kind CHECK (kind IN ('video', 'voice')),
    CONSTRAINT ck_call_end CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);

-- 每秒要看一遍还没结束的；清理任务按时间删旧的。
CREATE INDEX ix_call_active ON call (started_at) WHERE ended_at IS NULL;
CREATE INDEX ix_call_ended ON call (ended_at) WHERE ended_at IS NOT NULL;

CREATE TABLE call_participant (
    call_id      uuid        NOT NULL REFERENCES call (id) ON DELETE CASCADE,
    user_guid    text        NOT NULL REFERENCES chat_user (user_guid),
    -- ringing 响着、joined 在通话里、left 走了、declined 拒接、missed 没接到、busy 打来时他正在别的通话里。
    state        text        NOT NULL,
    -- 谁叫他进来的；发起的人自己是空。
    invited_by   text        REFERENCES chat_user (user_guid),
    invited_at   timestamptz NOT NULL,
    -- 响到什么时候。
    ring_until   timestamptz,
    joined_at    timestamptz,
    left_at      timestamptz,
    -- 在哪台手机上接的：同一个账号几台手机一起响，一台接了其他的停。
    device_id    text,
    -- 最近一次确认他还连着 LiveKit。断线重连超过时限就当他走了。
    last_seen_at timestamptz,
    PRIMARY KEY (call_id, user_guid),
    CONSTRAINT ck_call_participant_state CHECK (state IN ('ringing', 'joined', 'left', 'declined', 'missed', 'busy')),
    CONSTRAINT ck_call_participant_ringing CHECK (state <> 'ringing' OR ring_until IS NOT NULL),
    CONSTRAINT ck_call_participant_joined CHECK (
        state <> 'joined' OR (joined_at IS NOT NULL AND device_id IS NOT NULL AND last_seen_at IS NOT NULL))
);

-- 同一个人同时只能在一通电话里（响着也算）。程序写错了也由数据库挡住。
CREATE UNIQUE INDEX ux_call_participant_active ON call_participant (user_guid)
    WHERE state IN ('ringing', 'joined');
-- 通话记录按人查。
CREATE INDEX ix_call_participant_user ON call_participant (user_guid, invited_at);
