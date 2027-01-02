# 员工 App 群聊服务运维手册

> 状态：12-14 起在生产上跑，机器是 `HB-Chat`（腾讯云新加坡轻量应用服务器，2 核 4 GB，Ubuntu 24.04）。各项功能开给谁，看各节开头的状态。
> 方案见 `docs/plans/2026-12-09-mobile-group-chat.md`。对讲的服务端见第 11 节，**还没有和真手机联调过**。

## 1. 组成

| 项目 | 值 |
| --- | --- |
| 源码 | `services/backend/BlazorApp.Chat`（不进 `BlazorApp.sln`，不引用主后台代码） |
| 机器 | 单独一台，腾讯云新加坡，和主服务器走内网 |
| compose | `docker-compose.chat.yml`，项目名固定 `hbweb_chat` |
| 容器 | `hb-chat`（5005 端口，只绑内网地址）、`hb-chat-postgres`（不映射端口） |
| 数据 | Docker 卷 `hbweb_chat_chat-postgres-data`，**只有这一份** |
| 公网入口 | 主服务器 Nginx 的 `/chat-api/`，片段 `scripts/ops/nginx/hotbargain-chat-api.location.conf` |
| 健康检查 | `GET /chat-api/health`，只看自己的数据库；主后台连不上时仍是 200 |

**禁止**对这个项目执行 `docker compose down -v`、`--remove-orphans`、`docker volume prune`：会删掉全部聊天记录。

## 2. 目录

| 路径 | 内容 |
| --- | --- |
| `/srv/hb-chat/BlazorApp.Chat/` | 源码和 compose，升级时整个覆盖 |
| `/srv/hb-chat/.env` | 密钥，权限 600。**不能放进源码目录**，升级的 `rsync --delete` 会删掉它 |
| `/srv/hb-chat/backup_chat_db.py`、`backup.env` | 备份脚本和 COS 密钥（600） |
| `/srv/hb-chat/backups/` | 本机备份，权限 700 |
| `/srv/hb-chat/config/` | 服务器上补充的翻译词表 `translate-glossary.txt`，可以没有（第 15 节） |

`.env` 的字段见 `services/backend/BlazorApp.Chat/env.example`。图片、语音和文件要用的 COS 桶见第 5 节；四项都不填也能启动，只是不能收发图片、语音和文件，填一半会拒绝启动。

**机器上的 `.env` 已经存在，里面的 COS 密钥没有别的副本，不能用 `env.example` 覆盖。** 部署时在原文件里补其余五项：`HBCHAT_BIND_ADDRESS`、`HBCHAT_DB_PASSWORD`、`HBCHAT_DB_SUPERUSER_PASSWORD`、`HBCHAT_MAIN_API_BASE_URL`、`HBCHAT_MAIN_API_TOKEN`。`backup.env` 也一样，已填好。

数据库的两个密码只在第一次建库时生效，以后改 `.env` 不会改库里的密码。

## 3. 防火墙

- 5005 只允许主服务器的内网地址，PostgreSQL 不开放，SSH 只允许固定来源。
- 在云控制台的防火墙里配。**Docker 映射的端口会绕过 ufw**，所以 compose 里必须绑内网地址，`HBCHAT_BIND_ADDRESS` 不能填 `0.0.0.0`。
- 主服务器的 5002 要允许群聊机器的内网地址（12-14 实测已通）。主服务器到群聊机器 5005 这个方向还没测，加好规则后要测。
- SSH 只对管理员的固定地址和主服务器内网开放。管理员换了网络会连不上，要先在云控制台改规则。

## 4. 第一次部署

前提：主后台已经部署了群聊内部接口并跑过迁移。

1. 在主后台网页「服务令牌」里创建一个，用途选「群聊服务」，把令牌直接写进群聊机器的 `.env`。
2. 在群聊机器上确认目录权限，放好源码，在原来的 `.env` 里补齐其余几项（见第 2 节，不要覆盖）：

```bash
sudo install -d -m 755 /srv/hb-chat
sudo install -d -m 700 /srv/hb-chat/backups
```

3. 从群聊机器确认能连到主后台（换成真实内网地址，期望输出 401）：

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://<主服务器内网地址>:5002/api/internal/v1/chat/tokens/verify
```

4. 在 `/srv/hb-chat/BlazorApp.Chat` 里依次执行：构建、起数据库、跑迁移、起服务。

```bash
sudo docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml build
```

```bash
sudo docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml up -d postgres
```

```bash
sudo docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml run --rm chat --schema=migrate
```

```bash
sudo docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml up -d chat
```

5. 按 Nginx 片段文件头的说明，在主服务器给**两个入口域名**都加上转发，并做里面的自测。
6. 配好第 7 节的备份，手动跑一次，再做一次第 8 节的恢复演练。

## 5. 图片、语音和文件的 COS 桶

桶和子账号 12-14 已按下面的要求建好，和数据库备份共用一个桶；还没实测过预签名上传。

- 新加坡地域的**私有桶**，只给群聊用。**不要开版本控制**：开了以后「删除」只是盖一层，撤回和过期的文件其实还在。
- 子账号密钥只授这个桶 `chat/` 前缀的 `PutObject`、`GetObject`、`HeadObject`、`DeleteObject`，和备份用的那个密钥分开。
- 过期文件由群聊服务自己删（图片、语音和文件 90 天），不用给 `chat/` 配生命周期规则。
- `.env` 的 `HBCHAT_COS_*` 四项已填好，以后改动要重新 `up -d chat`。启动日志里不应再有「没有配置对象存储」。

## 6. 升级和回滚

避开营业时间：在机器上构建镜像会占满 CPU。

1. 先留住现在的镜像：

```bash
sudo docker tag hb-chat:local "hb-chat:rollback-$(date +%Y%m%d%H%M%S)"
```

2. 手动跑一次备份（第 7 节）。
3. 覆盖源码目录，重复第 4 节第 4 步里的构建、迁移、`up -d chat`。迁移没有新内容时会写「没有需要执行的迁移」。
4. 检查 `/chat-api/health`。

服务启动时只检查表结构，不会自动改：

| 日志里的代码 | 意思 | 怎么办 |
| --- | --- | --- |
| `CHAT_SCHEMA_OUTDATED` | 有迁移没执行 | 跑 `--schema=migrate` |
| `CHAT_SCHEMA_CHANGED` | 执行过的迁移文件被改了 | 恢复原文件，改动另开新编号。不要去改库里的登记 |

**回滚**：把回滚标签重新打成 `hb-chat:local`，再 `up -d --no-build chat`。表结构不跟着退，旧程序遇到更新的表结构允许启动，所以每个新迁移都必须保证上一版程序还能用：先加列，下一版再删列。

**文件消息**：要先跑迁移 `0010_file_message`（放宽两个种类约束、附件表加可空的 `file_name`）、换群聊服务，App 才发热更新。App 从 `GET /api/v1/me` 的 `maxFileBytes` 知道能不能发、最大多大（20 MB），旧服务不带这一项时「+」面板里没有「文件」。旧版 App 收到文件显示「这个版本看不了，请更新 App」。回滚群聊服务后，已经发出去的文件消息照样能看、能下载，只是不能再发。

**手机上存的聊天记录**（方案：`docs/plans/2026-12-27-chat-local-history-6m.md`）：要先跑迁移 `0009_message_recalled`（只加一个索引）、换群聊服务，App 才发热更新。App 每次连上会问 `GET /api/v1/message-changes`，接口不存在（404）时 App 就不在手机上存，已经存的也删掉，所以回滚群聊服务不用动 App。

## 7. 每晚备份

`scripts/ops/chat/backup_chat_db.py`（只用 Python 标准库，3.10 以上）：导出 → 核对 → 传 COS 私有桶的 `db-backups/` → 删掉本机 7 天前的。COS 上保留 30 天，用桶的生命周期规则配，前缀 `db-backups/`。

桶的 30 天规则和 `backup.env` 12-14 已配好，备份脚本还没在机器上跑过，定时任务也没装。

`/srv/hb-chat/backup.env`（权限 600），子账号密钥只授这个前缀的 `PutObject`：

```text
HBCHAT_BACKUP_COS_BUCKET=
HBCHAT_BACKUP_COS_REGION=ap-singapore
HBCHAT_BACKUP_COS_SECRET_ID=
HBCHAT_BACKUP_COS_SECRET_KEY=
```

`/etc/cron.d/hb-chat-backup`。cron 按机器时区算，机器时区是 UTC（先用 `timedatectl` 确认）。17:30 UTC 是悉尼夏令时凌晨 4:30、冬令时 3:30：

```text
30 17 * * * root python3 /srv/hb-chat/backup_chat_db.py >> /var/log/hb-chat-backup.log 2>&1
```

**备份失败现在没有自动提醒**，只写在日志里。上线后每周看一次：

```bash
sudo tail -n 20 /var/log/hb-chat-backup.log
```

机器坏了要从前一晚的备份恢复，最多丢一天的聊天记录。

## 8. 恢复演练

恢复到一个临时库里核对，不动正在用的库：

```bash
sudo docker exec hb-chat-postgres createdb -U postgres -O hbchat hbchat_restore_check
```

```bash
sudo docker exec -i hb-chat-postgres pg_restore -U postgres --exit-on-error -d hbchat_restore_check < /srv/hb-chat/backups/<备份文件名>
```

```bash
sudo docker exec hb-chat-postgres psql -U postgres -d hbchat_restore_check -c "SELECT count(*), max(created_at) FROM message"
```

```bash
sudo docker exec hb-chat-postgres dropdb -U postgres hbchat_restore_check
```

真要用备份替换正式库时，先停 `hb-chat`、再导一份当前的库，然后恢复到新库名，核对无误后再改名切换，旧库留到确认没问题为止。

## 9. 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 提示「暂时无法确认登录状态」，接口 503 `CHAT_AUTH_UNAVAILABLE` | 群聊服务连不上主后台，或服务令牌被撤销 | 看 `hb-chat` 日志里的原因。HTTP 401 / 403 是令牌问题；`HttpRequestException` 是网络不通。已经确认过登录的人不受影响，直到他的令牌到期 |
| 停用的账号还能用几分钟 | 登录结论缓存 5 分钟 | 正常。要立刻生效就重启 `hb-chat` |
| 后台刚授权的人，选人页里搜不到 | 名单每小时整份同步一次；选人页每次打开会先补一次（半分钟内只补一次，主后台 5 秒内没回就先用旧名单） | 关掉选人页再打开。还搜不到，看日志有没有「人员目录同步失败」或「选人先用现有名单」 |
| 日志反复出现「人员目录同步失败」 | 连不上主后台，或主后台返回的名单明显不对（空的、一次要停用一大半人）而被拒绝 | 聊天不受影响，沿用上一份。每 5 分钟自动重试。真的要一次停用一大半人时，先核对主后台的账号，再联系开发 |
| 不能收发图片、语音和文件，接口 503 `CHAT_STORAGE_UNAVAILABLE` | COS 没配，或连不上、被拒绝 | 启动日志有「没有配置对象存储」就是没配。日志里「对象存储返回 HTTP 403」是密钥或授权不对。文字聊天不受影响 |
| 日志「清理过期文件失败」 | COS 连不上或没有删除权限 | 一小时后自动再试，没删掉的不会漏。一直失败就查子账号有没有 `DeleteObject` |
| 有人收不到推送 | 他正连着实时通道、开了免打扰、2 分钟内推过一条、手机没有谷歌服务，或主后台推送总开关关着 | 日志「主后台拒绝了推送」是请求不被接受，要联系开发；「推送暂时发不出去」会自动再试，超过 2 分钟放弃 |
| 健康检查 503 | 数据库连不上 | 看 `hb-chat-postgres` 的状态和日志 |

日志里不写消息内容、登录令牌和密钥；排障时也不要临时加上。

## 10. 本机跑测试

需要 Docker。脚本会起一个临时 PostgreSQL，跑完删掉：

```bash
scripts/ci/with-chat-postgres.sh dotnet test services/backend/BlazorApp.Chat.Tests
```

## 11. 对讲

服务端 12-15 写好，测试只在本机跑过。App 那一半（原生层和界面）还没写，所以现在部署上去也没有人能用；先部署不会影响群聊。

### 部署时要多做的

1. **跑迁移**：有一个新迁移 `0002_intercom`，只加表、加列、放宽一个约束。上一版程序不读这些，回滚镜像不用动库。
2. **共享密钥**：用 `openssl rand -hex 32` 生成一个，分别写进群聊机器 `.env` 的 `HBCHAT_INTERNAL_KEY` 和主服务器 `master-Vite/.env` 的 `CHAT_SERVICE_INTERNAL_KEY`；主服务器同时把 `CHAT_SERVICE_BASE_URL` 填成 `http://<群聊机器内网地址>:5005`。主后台改完要重建容器才生效。两项没配齐时主后台什么都不发，群聊服务靠每分钟重查兜底。
3. **苹果推送**：`HBCHAT_APNS_*` 四项。密钥要有 APNs 权限，`com.hbweb.expo` 的 App ID 要先开 Push to Talk 能力。
4. **安卓推送**：`HBCHAT_FCM_SERVICE_ACCOUNT`，Firebase 项目里新建一个只有「发送消息」权限的服务账号。
5. 群聊机器要能出外网连 `api.push.apple.com`、`api.sandbox.push.apple.com`、`oauth2.googleapis.com`、`fcm.googleapis.com` 的 443。
6. 主服务器 Nginx 不用改（见片段文件头第 5 条）。

密钥和服务账号只放在群聊机器的 `.env`，不进仓库、不发到聊天里。

### 怎么确认

| 看什么 | 期望 |
| --- | --- |
| 启动日志 | 没有「对讲的叫醒推送没配齐」「没有配置 Chat:Intercom:InternalKey」 |
| 在主服务器上不带密钥调 `http://<群聊机器内网地址>:5005/internal/on-shift-changed` | 404 |
| `curl -sS -o /dev/null -w '%{http_code}\n' https://<入口域名>/chat-api/v1/intercom/rt/current` | 401 |

### 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 提示暂时无法确认在不在班，接口 503 `CHAT_INTERCOM_UNCONFIRMED` | 群聊服务连不上主后台 | 同「暂时无法确认登录状态」。已经开着的对讲先照旧，10 分钟还没恢复就全部关掉，日志有「主后台连不上，没法确认谁还在班」 |
| 管理员 / 店长没打卡，对讲却开着 | 是手动开的，不算故障 | `intercom_session.clock_in_punch_guid = 'manual'`。不跟上班卡关，开满 12 小时自动关（结束原因 `manualExpired`）；之后在同一家店打卡，这一栏会改成真的上班卡 |
| 打了下班卡，对讲过了一分钟才关 | 主后台的打卡通知没到 | 看主后台日志有没有通知失败；两边密钥是不是同一个值、`CHAT_SERVICE_BASE_URL` 对不对 |
| 锁屏的手机听不到，App 开着的听得到 | 叫醒推送没发出去 | 日志「对讲推送没发出去」。苹果回 403 多半是密钥或包名不对，410 是手机那边令牌换了（重新开一次对讲）；安卓没有谷歌服务的手机收不到 |
| 声音一顿一顿，或者说完才一下子全放出来 | 中间有一层把长响应攒着 | 取声音的接口另有分次取的用法（`poll=true`），App 原生层遇到这种线路改用它。要是所有人都这样，查入口有没有加缓冲 |
| 重启群聊服务 | 正在说的那一句会断，对讲本身不会关 | 手机下次请求照常，令牌还有效。发版避开营业时间 |

查「为什么没听到」：`intercom_talk_log` 记了谁、哪家店、几点、说了多久、当时几个人开着、几个人真的来取过声音，保留 30 天。里面没有声音。

## 12. 按人禁言、置顶消息、门店群顶上的排班

方案和接口约定：`docs/plans/2026-12-15-chat-mute-pin-roster.md`。

### 部署时要多做的

1. **跑迁移**：`0004_member_mute_and_pins`（成员表加禁言的几列、人员表加角色等级、新表 `message_pin`）和 `0005_store_roster`（新表 `store_roster`）。都只加表、加列；上一版程序不读这些，回滚镜像不用动库。
2. **顺序**：主后台先上（人员目录多带一个角色等级，群聊服务靠它判断「不能禁言等级不低于自己的人」；旧群聊服务不认识这个字段也没事），再跑迁移、换群聊服务。反过来的话，新群聊服务拿到的等级全是 0，店长谁都禁言不了，但别的不受影响。
3. **排班的开关在主后台**，默认关。主服务器 `master-Vite/.env`：

   | 变量 | 意思 |
   | --- | --- |
   | `CHAT_SERVICE_ROSTER_PIN_ENABLED` | `true` 才把已发布的排班同步到门店群 |
   | `CHAT_SERVICE_ROSTER_PIN_STORE_CODES` | 只同步这几家店，分店代码用逗号隔开；留空 = 所有分店 |

   改完要重建主后台容器才生效。地址和密钥用的还是 `CHAT_SERVICE_BASE_URL`、`CHAT_SERVICE_INTERNAL_KEY`。
4. 员工 App 也要更新到带这几项的版本。旧版 App 不认识置顶和排班的灰字提示，会显示成「群信息有变化」，收发消息不受影响。

### 怎么确认

| 看什么 | 期望 |
| --- | --- |
| 在主服务器上不带密钥调 `http://<群聊机器内网地址>:5005/internal/roster-pin` | 404 |
| 开关打开约 1 分钟后，群聊库 `SELECT store_code, week_start, published, version, synced_at FROM store_roster ORDER BY synced_at DESC LIMIT 10;` | 有用过排班的分店的本周、下周，`synced_at` 每 30 分钟刷新一次 |
| 店长在网页上改一格已发布的班 | 约 1 分钟后门店群顶上那一行变了；被改到的人收到一条推送 |

### 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| 门店群顶上没有排班那一行 | 这家店没开（开关或名单）、这周和下周都没有已发布的排班、或者超过 3 小时没对上账 | 查 `store_roster` 里这家店的 `synced_at`。很久没动：看主后台日志有没有「排班没发到群聊服务」「排班对账失败」，再查两边密钥和 `CHAT_SERVICE_BASE_URL` |
| 排班改了，群里过了一会儿才变 | 正常：改完要等 1 分钟没有新改动才发（店长一格一格保存，免得群里刷屏）；请假批准、周一换周靠每 30 分钟的对账，最多晚 30 分钟 | 不用处理 |
| 群里的排班和考勤页不一样 | 群里只有已发布的班，已批准请假的那天不显示 | 以考勤页为准；确实不一样就等一轮对账，还不对再查日志 |
| 想马上停掉排班同步 | | 把 `CHAT_SERVICE_ROSTER_PIN_ENABLED` 改回 `false` 重建主后台；群里那一行最多 3 小时后自己消失。要立刻消失：群聊库 `UPDATE store_roster SET synced_at = now() - interval '1 day' WHERE store_code = '<分店代码>';`（先确认连的是群聊库、分店代码对，这条不删数据，下次对账会恢复） |
| 想解除某个人的禁言但找不到操作的人 | | 总部的人（有 `Chat.Admin`，并且角色等级比被禁言的人高）在 App 群成员页里可以解除；店长解除不了总部禁的 |

禁言、解除禁言、置顶、取消置顶都记在 `audit_log`（`member_muted`、`member_unmuted`、`message_pinned`、`message_unpinned`），保留时间同其他记录。

### 批量建门店群

平时建群是管理员在 App 里点；一次要给很多家店建群时，在群聊机器上调内部接口 `POST /internal/store-groups`。规则和 App 里建群是同一份：一家店只能有一个门店群、选的人必须已开通群聊、群里会有一句「某某创建了群」、写审计、在线的人马上看到新群。

| 项 | 说明 |
| --- | --- |
| `actorGuid` | 以哪位管理员的名义建，必须是在用的管理员账号；他不会自动进群，要进就写进 `memberGuids` |
| `storeCode`、`name` | 分店代码和群名（现有的群都直接用店名） |
| `memberGuids` | 至少一个人 |

请求头带 `X-Chat-Internal-Key`（值是 `.env` 的 `HBCHAT_INTERNAL_KEY`，从容器的环境变量里取，不要打印出来）。

| 返回 | 意思 |
| --- | --- |
| 200 | 建好了，带群编号和人数 |
| 409 `CHAT_STORE_GROUP_EXISTS` | 这家店已经有群，没有动它；重复跑是安全的 |
| 400 | 群名、分店、成员有一项不对，消息里写了是哪一项 |
| 403 | `actorGuid` 不是在用的管理员 |
| 404 | 密钥不对 |

群建好以后：排班开关开着、这家店近 8 周发布过排班的，下一轮对账（最多 30 分钟）群顶上就有排班；打卡卡片、对讲也从这时起对这家店生效。

## 13. 视频和语音通话

方案和接口约定：`docs/plans/2026-12-16-chat-video-call.md`。声音和画面由悉尼的 LiveKit 转发，部署见 `scripts/ops/livekit/README.md`；群聊服务管谁能打、响铃、接听、记录和进房令牌。

> 状态：12-16 已部署，悉尼的 LiveKit 也装好了，**还没有用真手机测过**。

### 部署时要多做的

1. **顺序**：主后台先上并跑迁移 `20261216.001-chat-call-permission`（新权限码 `Chat.Call`，不自动授给任何角色）→ 悉尼装 LiveKit → 群聊服务跑迁移 `0006_calls`、填 `.env`、重建。迁移只加表、加列，上一版程序不读，回滚镜像不用动库。
2. **`.env`**：`HBCHAT_CALL_LIVEKIT_URL=wss://rtc.hotbargain.vip`，`HBCHAT_CALL_API_KEY`、`HBCHAT_CALL_API_SECRET` 和悉尼 `/srv/hb-livekit/.env` 的那一组相同。三项要么都填，要么都不填。
3. **推送用的是对讲那两组**（`HBCHAT_APNS_*`、`HBCHAT_FCM_SERVICE_ACCOUNT`），不用另外加。苹果来电推送的主题是 `com.hbweb.expo.voip`，同一个 `.p8` 密钥就能发。
4. 群聊机器要能连到 `https://rtc.hotbargain.vip`，它的公网出口地址要在悉尼 Nginx 里放行。
5. 主服务器 Nginx 不用改（见片段文件头第 6 条）。
6. 员工 App 要装新的安装包（1.0.18 起）。旧版 App 没有通话按钮，别人打给他会看到「对方的 App 需要更新」。

### 怎么确认

| 看什么 | 期望 |
| --- | --- |
| 启动日志 | 没有「视频和语音通话不可用」「叫醒推送没配齐」 |
| `curl -sS -o /dev/null -w '%{http_code}\n' https://<入口域名>/chat-api/v1/calls/rt/current` | 401 |
| 授权后的账号调 `GET /chat-api/v1/me` | `canCall` 是 `true` |
| App「我的」→「来电检查」→「试响一次」，点完马上锁屏 | 10 秒后响 |

### 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 里没有通话按钮 | 没授 `Chat.Call`、App 太旧、总开关关着，或 LiveKit 没配 | 按这个顺序查。后台刚授权的最多晚一小时，打开一次选人页会马上补 |
| 打给某人提示「对方的 App 需要更新」 | 他没装新版，或者装了但没登录过，或者 60 天没打开 | 查 `call_device` 里有没有他。让他打开一次 App |
| 锁屏不响 | 看日志「来电推送没发出去」「来电推送出错」 | 没有这两条：手机那边的事，让他做「来电检查」。有：苹果多半是密钥或包名，安卓看 Firebase |
| PDA（没有谷歌服务）锁屏不响 | 靠一条一直挂着的连接，省电限制会把它断掉 | 「来电检查」里打开「不受省电限制」；通知栏要有「HB · 通话　可以接听来电」 |
| 打电话提示用不了，日志「通话服务器用不了，这通电话没打出去」 | 连不上 LiveKit | 见 LiveKit 手册第 4 节 |
| 通话自己断了 | 满 60 分钟、断线 30 秒没连回来、被移出群、权限被收回 | `SELECT state, joined_at, left_at FROM call_participant WHERE call_id = '…'` |
| 日志反复「问不到谁还在通话里」 | 连不上 LiveKit 的管理接口 | 正在打的不会因此断；但有人掉线后别人看不到他离开 |
| 重启群聊服务 | 正在打的不断，断线重连也照常 | 重启那几秒打出去的电话会失败，让他再打一次 |

**马上停掉通话**：`.env` 改 `HBCHAT_CALL_ENABLED=false`，重建 `hb-chat`。正在打的不会断，App 里的按钮下次打开时消失。

记录在 `call` 和 `call_participant`，保留 30 天：谁打给谁、几点、接没接、多久。没有声音和画面。

## 14. 私聊

方案：`docs/plans/2026-12-16-chat-direct-message.md`。两个人之间的聊天，走的还是群聊这一套表和接口，没有新的服务和端口，主后台不用改。

> 状态：12-16 已部署，先只给测试店 1042 开。12-22 用户定：安卓正式版 1.0.18 发布时取消「只开 1042」的限制，所有店都开（`HBCHAT_DIRECT_STORE_CODES` 留空），不再等律师确认。能用的人仍以「使用群聊」权限为准。

### 部署时要多做的

1. **先关着部署**。跑迁移 `0007_direct`，`HBCHAT_DIRECT_ENABLED` 保持 `false`，重建 `hb-chat`。迁移只加列、放宽约束，上一版程序照样能启动。
2. **把这一版留作回滚镜像**（第 6 节第 1 步的办法，标签写明「带私聊」），关着跑两天没问题再往下走。
   **有人用过私聊以后，不能退回比这一版更早的镜像**：更早的程序不认识私聊，按「总部能看所有会话」处理，总部就能打开别人的私聊。
3. App 先更新，再打开开关。旧版 App 列表里看不到私聊，推送收得到、看得见内容，但点开进不去。
4. **试用**：`.env` 改成下面这样，重新 `up -d chat`。

   | 变量 | 意思 |
   | --- | --- |
   | `HBCHAT_DIRECT_ENABLED=true` | 总开关 |
   | `HBCHAT_DIRECT_STORE_CODES=1042` | 只开给这几家店的人，分店代码用逗号隔开。**两个人都要是名单里的店的人**，总部和别店店长也一样。留空 = 所有店 |

### 怎么确认

| 看什么 | 期望 |
| --- | --- |
| 启动日志 | `私聊：总开关关着`、`私聊：只开 1042` 或 `私聊：所有店都开` |
| 1042 的账号调 `GET /chat-api/v1/me` | `canDirect` 是 `true`；别的店的账号是 `false` |
| 两个 1042 的账号互发一条，再用总部账号打开 App | 两个人的列表里有，总部的列表里没有，搜他们的名字也搜不出来 |

### 调取两个人的私聊（处理投诉、依法需要时）

App 里对员工写明了「每次都会留记录」，所以**只用这条命令，不要直接查 `message` 表**。命令先往 `audit_log` 写记录（`direct_exported`：谁操作、谁批准、原因、范围、哪两个人），再导出。开关关着也能用。建议一个人批准、另一个人操作。

```bash
sudo docker compose -p hbweb_chat --env-file ../.env -f docker-compose.chat.yml run --rm -T chat --direct-export --user-a='<账号编号或姓名>' --user-b='<账号编号或姓名>' --from=2026-12-01 --to=2026-12-16 --reason='<原因>' --approved-by='<谁批准的>' --operator='<谁操作的>' > export.txt
```

- 日期按悉尼时间，两头都包含。内容进 `export.txt`，提示和错误显示在屏幕上。
- 有同名的人时不会替你选，会列出账号编号和分店，换成编号再跑一次。
- 图片、语音和文件给的是下载地址，**一小时内有效**，要留证据就马上下载。
- 取不到的：已经撤回的、超过 12 个月的文字、超过 90 天的图片、语音和文件。其中一方在自己那边删除了聊天，不影响调取。
- `export.txt` 里是员工的私人谈话：交给处理的人以后，从服务器上删掉。

查以前调取过哪些：

```sql
SELECT occurred_at, actor_guid, target_guid, detail FROM audit_log WHERE action = 'direct_exported' ORDER BY id DESC;
```

### 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 里没有「发消息」「发起私聊」 | 总开关关着、他的店不在试用名单里，或 App 太旧 | 看启动日志那一行，再看他的分店 |
| 选人页找不到某个人 | 店员只找得到同店和同群的人，店长只找得到自己管理的分店和同群的人（公司公告群都不算）；账号停用的不列 | 店长少了一家店的人：看人员管理里那家店是不是「可管理」，「仅查看」不算。其他情况让总部先找他，说过话以后两边都能随时打开 |
| 某个人在选人页是灰的 | 他没开通群聊 | 后台授「使用群聊」，重新打开选人页 |
| 输入栏是一行灰字，发不了 | 对方停用、没开通群聊、调去了没开放的店，或者有一边关掉了接收 | 灰字写了原因。关掉接收是员工自己的选择，后台不替他改 |
| 有人说私聊不见了 | 他自己删除了聊天，只删他这边 | 对方再发一条就重新出现，以前的找不回来 |
| 想单独停掉某个人的私聊 | 没有这个开关 | 只能收回「使用群聊」，群和私聊一起停 |

**马上停掉私聊**：`.env` 改 `HBCHAT_DIRECT_ENABLED=false`，重新 `up -d chat`。列表里消失、打不开，记录都留着，再打开就恢复。

## 15. 聊天翻译

方案：`docs/plans/2026-12-16-chat-translate.md`。长按一条消息翻成中文或英文；打中文时实时出英文，看过再发。群聊服务直接调 Claude 官方接口，主后台不参与。不加表，不跑迁移。

> 状态：12-17 已部署并打开，**只给管理员用**，App 要 1.0.18 以上。真手机还没试过。律师确认怎么告知员工之前，不开给其他人。

### 部署时要多做的

1. 在现有的 Claude 账号里**单独建一个密钥**，设好每月上限。不和主后台的看图翻译共用：费用分开看，出事也能单独停。
2. 用这个密钥试翻 50 句编的门店对话，看质量和快慢（Sonnet 和 Haiku 并排）。在自己的电脑上跑，密钥输入时不显示，也不存下来：

```bash
scripts/ops/chat/translate-trial.sh
```

3. 在群聊机器上确认能连到 Claude（期望输出 401；连不上就看云防火墙的出口规则）：

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://api.anthropic.com/v1/models
```

4. 建词表目录，然后**先关着部署**，重建 `hb-chat`：

```bash
sudo install -d -m 755 /srv/hb-chat/config
```

5. App 发了热更新以后，`.env` 改成下面这样，重新 `up -d chat`。

   | 变量 | 意思 |
   | --- | --- |
   | `HBCHAT_TRANSLATE_ENABLED=true` | 总开关 |
   | `HBCHAT_TRANSLATE_ADMIN_ONLY` | 不填是 `true`：只有主后台的管理员角色能用，店长、仓库经理、单独授了 `Chat.Admin` 的人都不行。改成 `false` 才开给其他人 |
   | `HBCHAT_TRANSLATE_STORE_CODES=1042` | 开给其他人时，只开给这几家店的人，分店代码用逗号隔开。留空 = 所有店。只给管理员用时不看这一项 |
   | `HBCHAT_TRANSLATE_API_KEY` | 第 1 步建的密钥。由管密钥的人直接写进文件；没填也等于关着，填错格式会拒绝启动 |
   | `HBCHAT_TRANSLATE_MODEL` | 不填是 `claude-sonnet-5-5`；嫌贵或嫌慢可以换成 `claude-haiku-5-5`，便宜约 20 倍 |
   | `HBCHAT_TRANSLATE_DAILY_LIMIT` | 全公司一天最多翻多少次，不填是 15000。每人每天 300 次写在程序里 |

### 加词、改词

在 `/srv/hb-chat/config/translate-glossary.txt` 里一行写一个「中文=英文」，`#` 开头的是说明。和自带的重复时以这份为准。改完重启 `chat` 才生效。哪一行写错了，启动日志会说第几行，那一行跳过，别的照用。自带的词在 `services/backend/BlazorApp.Chat/Translation/glossary.txt`。

### 怎么确认

| 看什么 | 期望 |
| --- | --- |
| 启动日志 | 写明翻译开没开、开给哪些店、用哪个模型；不会出现密钥 |
| 管理员账号调 `GET /chat-api/v1/me` | `canTranslate` 是 `true`；店长和店员是 `false` |
| 管理员在 App 里翻一条，再看日志 | 有一行「翻译消息：谁，几个字，翻成什么，多少毫秒，成功」，**没有原文和译文** |

### 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 里没有翻译 | 总开关关着、没填密钥、他不是管理员（开给其他人以后：他的店不在试用名单里），或 App 太旧 | 看启动日志，再看他的角色和分店 |
| 都显示「没翻译成」 | 看日志那一行最后写的原因 | `HTTP 401` 是密钥不对或被删了；`HTTP 429` 是对方限流或每月上限到了；`连不上 Claude` 看出口规则；`超时` 是对方太慢 |
| 「今天的翻译次数用完了」 | 一个人翻了 300 次，或者全公司到了每天的上限 | 第二天恢复；重启 `chat` 也会清零，所以真正兜底的是 Claude 后台的每月上限 |
| 某个词总是翻错 | 词表里没有 | 加进上面那份词表 |
| 重新打开 App 译文没了 | 译文不存数据库，也不存手机 | 再点一次；同一条 24 小时内翻过的不再花钱 |

**马上停掉翻译**：`.env` 改 `HBCHAT_TRANSLATE_ENABLED=false`，重新 `up -d chat`。菜单和开关消失，聊天不受影响。怀疑密钥泄漏时，同时在 Claude 后台删掉它。
