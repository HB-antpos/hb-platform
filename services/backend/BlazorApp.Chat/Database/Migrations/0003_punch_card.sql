-- 打卡卡片：员工打卡后，主后台往这家店的门店群里发一张。
-- 只放宽约束、加一个可空列，上一版程序照样能读写，回滚镜像时不用退表结构。

ALTER TABLE message
    DROP CONSTRAINT ck_message_kind,
    ADD CONSTRAINT ck_message_kind
        CHECK (kind IN ('text', 'image', 'voice', 'product', 'order', 'system', 'punch')),
    -- 打卡卡片和系统消息一样没有发送人，谁打的卡写在 payload 里：打卡的人不一定能用群聊。
    DROP CONSTRAINT ck_message_sender,
    ADD CONSTRAINT ck_message_sender CHECK ((kind IN ('system', 'punch')) = (sender_guid IS NULL)),
    DROP CONSTRAINT ck_message_client_id,
    ADD CONSTRAINT ck_message_client_id CHECK ((kind IN ('system', 'punch')) = (client_message_id IS NULL)),
    -- 主后台给每张卡片的编号，重发时靠它认出是同一张。
    ADD COLUMN source_key text,
    ADD CONSTRAINT ck_message_source_key CHECK ((kind = 'punch') = (source_key IS NOT NULL));

CREATE UNIQUE INDEX ux_message_source_key ON message (source_key) WHERE source_key IS NOT NULL;

-- 打卡卡片不算未读，算未读数时要扣掉。
CREATE INDEX ix_message_punch ON message (conversation_id, seq) WHERE kind = 'punch';
