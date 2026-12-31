-- 文件消息：从手机里选一个文件发出去，和图片、语音一样存在对象存储。
-- 只放宽约束、加一个可空列，上一版程序照样能读写，回滚镜像时不用退表结构。

ALTER TABLE message
    DROP CONSTRAINT ck_message_kind,
    ADD CONSTRAINT ck_message_kind
        CHECK (kind IN ('text', 'image', 'voice', 'file', 'product', 'order', 'system', 'punch'));

ALTER TABLE attachment
    -- 原来的文件名，只有文件有。对象路径里不带它：名字里可能有人名、供应商名。
    ADD COLUMN file_name text,
    DROP CONSTRAINT ck_attachment_kind,
    ADD CONSTRAINT ck_attachment_kind CHECK (kind IN ('image', 'voice', 'file')),
    ADD CONSTRAINT ck_attachment_file_name CHECK ((kind = 'file') = (file_name IS NOT NULL));
