-- 群图标。三列都空是默认图标：App 按分店名称或群名的首字自己画，这里不存。
--
-- 只加可以为空的列，上一版程序照常能用，退回去不用动数据库。

ALTER TABLE conversation
    ADD COLUMN icon_text   text,
    ADD COLUMN icon_symbol text,
    -- 颜色和图案存名称，不存色值，以后调颜色不用改数据。认哪些名称由程序管（ConversationIcon.cs）。
    ADD COLUMN icon_color  text,
    -- 换过的图标：一定有颜色，文字和图案二选一，而且只有门店群和普通群能换。
    ADD CONSTRAINT ck_conversation_icon CHECK (
        num_nonnulls(icon_text, icon_symbol, icon_color) = 0
        OR (icon_color IS NOT NULL AND num_nonnulls(icon_text, icon_symbol) = 1 AND kind IN ('store', 'group')));
