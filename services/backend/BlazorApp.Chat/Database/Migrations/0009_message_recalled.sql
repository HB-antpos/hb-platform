-- App 把聊天文字加密存在手机上，每次连上都要问一次「离开期间撤回了哪些」。撤回的很少，只给它们建索引。
--
-- 只加索引，不改数据，上一版程序照常能用，退回去不用动数据库。

CREATE INDEX ix_message_recalled ON message (conversation_id, recalled_at) WHERE recalled_at IS NOT NULL;
