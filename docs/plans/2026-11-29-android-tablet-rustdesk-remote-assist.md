# 安卓平板 POS「远程协助」（公司版 RustDesk）一期

## 范围与限制

- 只做**安卓平板**（大屏收银 App 的安卓构建，设备系统 `AndroidTablet`）。iPad 不做：RustDesk 在 iOS / iPadOS 上只能当主控端，不能被远程控制（苹果平台限制）。
- 一期是**有人在场的协助**：原版 RustDesk 在安卓 14 起**每次新连接都要店员重新同意「屏幕录制」**（12-01 Tab S10+ 实测）；公司版 hb4 起改为只在服务启动（含平板重启后）同意一次；远程点按还要打开 RustDesk Input 无障碍服务。店员打开 RustDesk → 启动服务 → 把 ID 与一次性密码告诉总部。
- 不登记到中心「远程维护」设备列表（安卓应用之间读不到对方的 RustDesk ID），二期方案见 [`2026-12-01-android-tablet-rustdesk-address-book.md`](2026-12-01-android-tablet-rustdesk-address-book.md)。

## 组成

| 部分 | 位置 | 说明 |
|---|---|---|
| 公司版 APK | 私有仓库 `HB-antpos/rustdesk-hb` 的 `.github/workflows/hb-android-arm64.yml`（已合入 `main`，只能手动触发） | 写死 `rd.hotbargain.vip` + hbbs 公钥，包名 `com.hbweb.rustdesk`，公司证书签名；`versionCode = 67 × 100 + hb 号` |
| 中心配置 | `RemoteMaintenance:AndroidRustdeskArtifact` | 可选；不配时 Windows 远程维护完全不受影响。`PackageName` 必须是 `com.hbweb.rustdesk` |
| 中心接口 | `GET api/remote-maintenance/android-client`、`GET api/remote-maintenance/artifacts/rustdesk-android` | 内部密钥 + 硬件码，只认启用中的 AndroidTablet POS；管理端 manifest 多一项 `rustdeskAndroid` |
| POS API | 同名两个接口 | 透传中心；APK 下载透传 `Range`（平板按 4 MB 分段续传） |
| 平板原生模块 | `apps/pos-ipad/modules/hb-remote-assist`（仅 Android） | 检测 / 安装 / 打开固定包名；安装前核对 SHA-256、versionCode、versionName、签名证书，再交给系统安装器 |
| 平板界面 | 设置 › 设备注册 › 远程协助 | 未安装 → 下载并安装；有新版 → 更新；已是最新 → 打开 RustDesk；签名不同 → 提示先卸载 |
| Web | 系统 › App 下载 › RustDesk | 多一行「RustDesk 安卓版（平板 POS）」下载 |

## 上线顺序

1. **fork 出 APK**：仓库变量 `HB_RS_PUB_KEY`（hbbs `id_ed25519.pub`）、四个签名 secret（见 fork `hb/README.md`），手动运行「HB RustDesk Android arm64」。签名证书一旦发出不能换。
2. **1042 测试平板手动验证**：手动装 APK，确认 ID/中继服务器显示 `rd.hotbargain.vip`、Mac 能连进去控制。
3. **部署中心 + POS API + Web**：APK 放到服务器 `ArtifactRootPath` 下，按产物 `android-artifact.json` 在主 API 的 `.env` 填 `REMOTE_MAINTENANCE_ANDROID_*`（对照表见 [`remote-maintenance-contract.md`](../remote-maintenance-contract.md) 的启用步骤），服务器 `docker-compose.yml` 须带这组映射，改完重建 `hb-api`。只增不改，旧客户端不受影响。
4. **重建安卓平板原生包**（新增原生模块与 `REQUEST_INSTALL_PACKAGES`，不能走 OTA）。iPad 原生包不受影响。
5. 平板上走一遍：设置 › 设备注册 › 远程协助 → 下载并安装 → 打开 → 总部连入。

## 回滚

- 中心 `.env` 删掉 `REMOTE_MAINTENANCE_ANDROID_*` 并重建 `hb-api` 即停止下发（平板显示「总部尚未发布」），已装的 RustDesk 仍可打开。
- 平板原生包回退到上一版即无该入口。
