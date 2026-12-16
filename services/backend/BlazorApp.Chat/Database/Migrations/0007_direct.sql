-- 两个人之间的私聊。消息、图片、已读、免打扰都用群聊现有的表，私聊只是一种新的会话。
--
-- 回滚要注意：结构上只加列、放宽约束，上一版程序照样能启动；但它不认识私聊，会按「总部能看所有会话」处理。
-- 所以先关着总开关（Chat:Direct:Enabled）部署这一版，留作以后的回滚镜像，再打开开关。
-- 有人用过私聊以后，不能再退回比这一版更早的镜像。

-- ------------------------------------------------------------------ 会话

ALTER TABLE conversation
    -- 私聊的两个人，编号小的在前，这样同一对人只有一种写法。其他会话是空的。
    ADD COLUMN direct_user_a text REFERENCES chat_user (user_guid),
    ADD COLUMN direct_user_b text REFERENCES chat_user (user_guid),
    DROP CONSTRAINT ck_conversation_kind,
    ADD CONSTRAINT ck_conversation_kind CHECK (kind IN ('store', 'group', 'announcement', 'direct')),
    ADD CONSTRAINT ck_conversation_direct CHECK (
        (kind = 'direct') = (direct_user_a IS NOT NULL) AND (kind = 'direct') = (direct_user_b IS NOT NULL)),
    -- 固定按字节比大小：数据库默认的排序规则和程序里的可能不一样，排反了就会建出第二个。
    ADD CONSTRAINT ck_conversation_direct_order CHECK (direct_user_a COLLATE "C" < direct_user_b COLLATE "C");

-- 同一对人只有一个私聊；两边同时点「发消息」也只建得出一个。
CREATE UNIQUE INDEX ux_conversation_direct ON conversation (direct_user_a, direct_user_b)
    WHERE kind = 'direct';

-- 私聊的 name 列固定写 'direct'，不显示给任何人：显示的是对方的名字，按看的人现取。
-- 没有改成可以为空，是因为上一版程序读到空值会报错。

-- ------------------------------------------------------------------ 不接收某个人的消息

ALTER TABLE conversation_member
    -- 从什么时候起不接收对方的消息；空 = 照常接收。只有私聊用。
    ADD COLUMN refused_at timestamptz;

-- 删除私聊只删自己这边，用的是现有的 visible_after_seq（只看得到这个序号之后的消息），不用加列。
