# 通话转发服务（LiveKit）

员工 App 视频 / 语音通话的声音和画面由它转发。打给谁、响铃、接听、记录都在群聊服务里（`docs/runbooks/chat-service.md` 第 13 节），这里只管转发。

> 状态：**还没有部署过**。2026-12-16 在本机用 Docker 起过同一份 `compose.yml` 和 `livekit.yaml`：群聊服务能开房间、查谁在、请人出去、关房间；两个浏览器能互相收到声音和画面；拿着有效令牌进一通不存在的电话会被拒绝。没有用真手机测过。

## 1. 组成

| 项目 | 值 |
| --- | --- |
| 机器 | AWS 悉尼 `hb-edge-syd`（固定公网地址 `13.211.103.232`），和 RustDesk、收银的悉尼备用入口 `pos-syd` 共用 |
| 目录 | `/srv/hb-livekit/`：`compose.yml`、`livekit.yaml`、`.env`（600） |
| 容器 | `hb-livekit`，限 512 MB 内存、1 个 CPU |
| 域名 | `rtc.hotbargain.vip`，A 记录直接指到这台机器，**不能走 EdgeOne 等代理** |
| 数据 | 没有。不存声音、画面，也没有数据卷 |

| 端口 | 谁能连 | 用途 |
| --- | --- | --- |
| 443/TCP（Nginx） | 公网 | `/rtc`：手机进通话。`/twirp/livekit.RoomService/`：只放行群聊机器 |
| 7882/UDP | 公网 | 声音和画面 |
| 7881/TCP | 公网 | UDP 不通的网络退到这里 |
| 7880/TCP | 只绑 `127.0.0.1` | LiveKit 自己的入口，Nginx 转过来 |

没有进房令牌，连上这些端口也进不了通话。

## 2. 第一次部署

动手前先只读核对：内存和 CPU 有没有空、443 / 7880 / 7881 / 7882 有没有被占、RustDesk 和 `pos-syd` 是不是正常。

1. DNS：加 `rtc` 的 A 记录到 `13.211.103.232`，`dig +short rtc.hotbargain.vip` 确认生效。
2. 安全组：放行 7881/TCP、7882/UDP（公网）。80 和 443 已经开着。
3. 系统：把 UDP 缓冲调大，不调也能用，人多时容易丢包（LiveKit 启动时会有一条警告）。

```bash
echo 'net.core.rmem_max=5000000' | sudo tee /etc/sysctl.d/60-livekit.conf && sudo sysctl --system
```

4. 把 `compose.yml`、`livekit.yaml` 放到 `/srv/hb-livekit/`，按 `env.example` 写 `.env`（600）。密钥用 `openssl rand -hex 32` 生成。

```bash
cd /srv/hb-livekit && sudo docker compose -f compose.yml up -d
```

5. 证书：先放 `edge-nginx/rtc-acme.conf` 并重载 Nginx，再申请。续期后重载 Nginx 的钩子这台机器上已经有了。

```bash
sudo certbot certonly --webroot -w /var/www/acme -d rtc.hotbargain.vip --register-unsafely-without-email
```

6. 放 `edge-nginx/rtc.conf`，把 `<群聊机器公网出口地址>` 换成真实地址。在群聊机器上执行 `curl -4 -sS https://checkip.amazonaws.com` 能看到。
7. 在群聊机器的 `.env` 里填 `HBCHAT_CALL_*`，重建 `hb-chat`。

## 3. 怎么确认

| 在哪 | 命令 | 期望 |
| --- | --- | --- |
| 边缘机 | `curl -sS http://127.0.0.1:7880/` | `OK` |
| 任意电脑 | `curl -sS -o /dev/null -w '%{http_code}\n' https://rtc.hotbargain.vip/rtc/validate` | `401`（没带令牌） |
| 任意电脑 | `curl -sS -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -d '{}' https://rtc.hotbargain.vip/twirp/livekit.RoomService/ListRooms` | `403`（不是群聊机器） |
| 群聊机器 | 同上 | `401`（放行了，但没带令牌） |
| 边缘机 | `sudo docker logs hb-livekit` | 有 `nodeIP` 是公网地址的一行，没有报错 |
| 边缘机 | RustDesk 和 `https://pos-syd.hotbargain.vip/pos-api/api/v1/health` | 和部署前一样 |

最后用两台手机、一台走 Wi-Fi 一台走流量，真打一通。

## 4. 常见情况

| 现象 | 原因 | 怎么办 |
| --- | --- | --- |
| App 写「连接失败，请再试一次」，别的都正常 | 能进 443，但 7882/UDP 和 7881/TCP 都不通 | 查安全组；日志里 `nodeIP` 是不是公网地址（`.env` 的 `HBRTC_PUBLIC_IP`） |
| 打电话马上提示用不了，群聊日志有「通话服务器用不了」 | 群聊机器连不上管理接口 | 403 是出口地址没放行或变了；401 是两边密钥不一样；连不上看容器有没有起来 |
| 画面糊、卡 | 门店网络差，或者这台机器忙 | `docker stats hb-livekit`。CPU 长时间到 1 个核就该搬到单独的机器 |
| 远程控制或收银备用入口变慢 | 抢资源 | 先停通话：群聊机器 `HBCHAT_CALL_ENABLED=false` 并重建 `hb-chat`，再看 |

## 5. 停用、升级、搬走

- **马上停掉通话**：群聊机器 `.env` 的 `HBCHAT_CALL_ENABLED=false`，重建 `hb-chat`。App 里的通话按钮消失，群聊和对讲不受影响。
- **升级**：`compose.yml` 里版本和摘要一起改，先在本机 Docker 试，避开营业时间 `up -d`。正在打的会断。
- **搬到新机器**：新机器按第 2 节部署好，把 `rtc` 的 A 记录改过去就行，App 和群聊服务不用改。流出流量每月超过约 100 GB 就该搬（见方案「费用」）。
- 日志里有账号编号和连接地址，没有密钥和通话内容；最多留 30 MB。
