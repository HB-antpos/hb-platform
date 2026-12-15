-- 门店群顶上的排班那一行。
-- 只加一张表，上一版程序不读它，回滚镜像时不用退表结构。

-- 一家店一周一行，主后台每次发来的是这一周现在的全部内容，原地盖掉。
-- 丢一次、顺序乱了都不要紧：下一次会盖掉。
CREATE TABLE store_roster (
    store_code         text        NOT NULL,
    -- 这一周的周一（门店当地日期）。
    week_start         date        NOT NULL,
    -- 店长发布过这一周。整周同事都请假时 shifts 是空的，但仍然算已发布。
    published          boolean     NOT NULL,
    -- [{userGuid, displayName, date, start, end}]，日期和时间都是门店当地的。请假的人那天的班不在里面。
    shifts             jsonb       NOT NULL,
    -- 内容摘要：主后台每 30 分钟把内容重发一遍，一样的就什么都不做。
    content_hash       text        NOT NULL,
    -- 内容每变一次加一。App 靠它判断是不是看过了。
    version            integer     NOT NULL,
    -- 门店当地时间比 UTC 快多少分钟。「今天」和「本周」按它算；夏令时切换后最多晚 30 分钟跟上。
    utc_offset_minutes integer     NOT NULL,
    changed_at         timestamptz NOT NULL,
    -- 改的人是主后台的账号，不一定能用群聊，所以不挂外键；对账发现的变化没有具体的人，是空。
    changed_by         text,
    changed_by_name    text,
    -- 上一次在群里出提示的时间：同一周 30 分钟内最多一行。
    notified_at        timestamptz,
    -- 这一周第一次发布时给全群推送过的时间：只推一次。
    announced_at       timestamptz,
    -- 主后台上一次发来（包括内容没变的）的时间。太久没发来就不再显示，免得挂着过期的排班。
    synced_at          timestamptz NOT NULL,
    PRIMARY KEY (store_code, week_start)
);
