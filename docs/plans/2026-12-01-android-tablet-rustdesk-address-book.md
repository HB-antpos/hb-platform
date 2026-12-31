# 安卓平板 POS 远程协助二期：自动登记进公司地址簿

> 状态：第 0 步真机验证已于 12-01 在 1042 Tab S10+（SM-X820，安卓 15 / One UI 7）完成大部分，结果见「第 0 步结果」；录屏授权问题已由公司版 RustDesk hb4 修正。重启后的表现尚未测。

## 目标

和 Windows 收银机一样：平板装好公司版 RustDesk 后，收银 App 自动把 **RustDesk ID + 固定密码** 提交到中心（加密保存），总部在 RustDesk 里登录公司账号后，地址簿出现「分店名 设备号」，**点一下直接连**，不用店员报 ID 和一次性密码。

## 结论先行

| 问题 | 结论 |
|---|---|
| 能不能像 WPF 一样存 ID 和密码、地址簿点击即连 | **能**。中心的加密保存与地址簿下发已经有了，只是现在只认 Windows。 |
| 店员每次都要点同意吗 | **原版要，hb4 起不用**。上游在会话结束时 `setSurface(null)` 暂停虚拟屏，安卓 14 起再接上会被判为新的采集，平板重新弹录屏授权，没人点就黑屏（真机实测）。hb4 改为会话之间保持采集，实测连续连接不再询问。 |
| 能不能完全无人值守 | **基本能，有两个缺口**：① 平板重启或服务被系统杀掉后，要有人同意一次录屏（hb4 未测重启）；② 锁屏设了 PIN 时，PIN 输入框是系统安全窗口，远程只能看到黑色、无法解锁，所以**收银平板锁屏统一改为滑动解锁**。 |
| 收银 App 能直接读写 RustDesk 的配置吗 | **不能**，安卓应用之间互相隔离。要在公司版 RustDesk 里加一个只允许收银 App 调用的接口。 |
| 用 RustDesk 自带的 `rustdesk://password/…` 链接设密码行不行 | **不用**。它默认关闭（`allow-deep-link-password`），打开后平板上任何应用或网页都能改密码。 |

## 现状对照

| 环节 | Windows 收银机（已上线） | 安卓平板（一期，现状） |
|---|---|---|
| 装客户端 | WPF 静默安装 | 收银 App 下载 APK，店员在系统安装器确认 |
| 服务器地址 / 公钥 | 安装时写配置 | 编译进 APK |
| 固定密码 | WPF 本地随机生成，经 `commit` 交中心加密保存 | 无 |
| 登记 ID | `prepare` / `commit` | 无 |
| 在线状态 | 状态服务 agent 心跳 | 无 |
| 地址簿 | 管理员登录后显示并带密码 | 不出现 |
| 有人点同意 | 不需要 | 原版每次连接都要；hb4 起只在服务启动时同意一次 |

中心只认 Windows 的位置（都要放开 `AndroidTablet`）：

- `RemoteMaintenanceService.ResolveEnabledWindowsPosAsync`（prepare / commit / 设备下载）
- `RemoteMaintenanceRegistrationResolver`（心跳、管理端列表、地址簿都靠它判断记录是否仍有效）
- `RustDeskCompatService.GetPeerPageAsync` 的平台字段写死 `Windows`

## 设计

### 1. 公司版 RustDesk：加「登记接口」（构建号 hb5）

已完成（hb4，`HB-antpos/rustdesk-hb` #3）：会话之间保持采集。拿到录屏授权就建好虚拟屏，没有会话时停放在丢弃画面的 160×100 输出上，会话结束不再 `setSurface(null)`；换授权时重建虚拟屏；系统收回授权时标为未就绪。

hb5 要做的：

新增一个导出的后台服务 `com.hbweb.rustdesk/…HbProvisioningService`，用 `Messenger` 通信，没有界面。

**调用方校验**：每条消息取 `Message.sendingUid`（不能用 `Binder.getCallingUid()`，`Messenger` 的处理函数跑在本进程的线程上，取到的是自己），查出包名必须是 `com.hbweb.posipad`，且当前签名证书 SHA-256 在编译期白名单里（新增仓库变量 `HB_TRUSTED_CALLER_CERT_SHA256`，填收银 App 安卓签名证书；预览包与正式包同一证书）。不符一律拒绝且不返回任何信息。

**两个操作**：

| 操作 | 入参 | 做什么 | 返回 |
|---|---|---|---|
| `status` | 无 | 只读 | `id`、`versionCode`、`configReady`、`serviceRunning`、`screenCaptureReady`、`inputEnabled`、`startOnBoot`、`permanentPasswordSet`（只给是否，不给值） |
| `provision` | `password` | 设固定密码；`verification-method=use-permanent-password`；`approve-mode=password`；打开开机自启偏好 | `id` |

实现要点（1.4.9 源码事实）：

- 现有 JNI 没有取 ID、设密码的入口（`ffi.kt` 只有 `startServer` 等），要在 `src/flutter_ffi.rs` 的 `server_side` 里新增两个 `Java_ffi_FFI_hb*` 函数，直接调 `Config::get_id()` / `Config::set_option` / `Config::set_permanent_password`。
- **配置目录要先有**：`MainService` 从 SharedPreferences 的 `KEY_APP_DIR_CONFIG_PATH` 读配置目录，这个值是 Flutter 界面**第一次打开**时写的。没打开过 RustDesk 时 `status` 返回 `configReady=false`，收银 App 提示店员先点「打开」一次。
- **更正**：`Config::set_permanent_password` 本身也会检查 `disable-change-permanent-password`（读 `hbb_common` 源码确认），所以不能用这个开关锁界面，否则登记接口也写不进去。要锁就只在 Flutter 界面上隐藏相关菜单；hb5 先不锁，由 `status` 带回当前验证方式与接受方式，被改了就由收银 App 重新 `provision`。
- `rustdesk://password/` 与 `rustdesk://config/` 保持关闭。
- 关掉上游的检查更新：首页「下载新版本」横幅会引导店员去下官方版（连官方服务器）。Rust 侧 `check_software_update` 在安卓直接返回，Flutter 侧不显示横幅。

### 2. 收银 App（`apps/pos-ipad`，**需重建安卓平板原生包**）

- 原生模块 `hb-remote-assist` 加 `getProvisioningStatus()` / `provision(password)`：绑定前先核对已装的 `com.hbweb.rustdesk` 签名证书等于中心下发的 `signingCertificateSha256`（防止有人装了同包名的假 App 来收密码），再显式绑定服务。`<queries>` 已有该包，不用加权限。
- JS 侧在 `RemoteAssistService` 加 `ensureRegistered()`，在收银员已登录、远程协助卡片加载或 App 回到前台时执行：
  1. `status`；`configReady=false` 时停在提示，不往下走。
  2. 本机没有登记记录 → 生成随机固定密码，和新的 `operationId` 一起存 SecureStore（与 WPF 的 journal 同理）。
  3. `provision(password)` 拿到 `id`。
  4. 调 POS API `android-register` 提交 `operationId`、`id`、版本、密码、机型；保存返回的 `deviceId` 与 `monitorToken`。
  5. 之后每次 `status` 的 `id` 变了（RustDesk 被卸载重装或清了数据），用同一密码重新 `provision` 并以同一 `operationId` 重新提交，中心沿用 WPF 已有的「重装后刷新 ID」逻辑。
- 收银 App 在前台时每 30 秒发一次心跳（经 POS API 转发到中心现有心跳接口），状态取自 `status`：服务没跑 / 录屏未授权 / 远程控制未开分别上报。
- 卡片改成检查清单：已登记到总部、服务运行中、录屏已授权、远程控制（无障碍）已开、开机自启、**锁屏未设密码**；没就绪的项给按钮打开 RustDesk 或对应系统设置页。锁屏用 `KeyguardManager.isDeviceSecure()` 判断，设了 PIN / 密码 / 图案时提示「总部无法远程解锁，请改为滑动解锁」。

### 3. 中心主 API

| 改动 | 说明 |
|---|---|
| 新接口 `POST api/remote-maintenance/android-register` | 内部密钥 + 硬件号，和 `android-client` 同样只认启用中的 AndroidTablet POS。一步完成登记（安卓不需要 WPF 的「先 prepare、装完再 commit」）。按 `DeviceRegistrationId` 一台一行，复用 `RemoteMaintenanceDevice` 表，**不需要迁移**。 |
| 同一 `operationId` 重放 | 幂等；ID 变化时按 WPF 重装路径刷新（密码须一致）。 |
| 同一台平板换了 `operationId` | 收银 App 数据被清后会出现。**建议允许覆盖**密码与 ID 并轮换 monitor token、记日志：这台设备已用硬件绑定的设备凭据 + 收银员票据证明身份。WPF 在这里更严格（报冲突），差异要在评审时确认。 |
| `RemoteMaintenanceRegistrationResolver` | 放开 `AndroidTablet`：注册仍须是该硬件号最新一条、启用、POS；改绑授权那一段只对 Windows 生效。 |
| 地址簿 | 安卓行平台写 `Android`，显示名同 Windows：「分店名 设备号」，标签为分店代码。 |
| 总开关 | 新增 `RemoteMaintenance:AndroidRegistrationEnabled`（默认关）：关闭时拒绝 `android-register`，地址簿不出安卓行。 |

### 4. POS API 与 Web

- POS API：转发 `android-register` 和安卓心跳两个接口，更新 OpenAPI 快照与 `@hb/pos-api-client`。
- Web「远程维护」列表：加设备系统列和筛选；「RustDesk 版本偏离」对安卓行改为对照安卓安装包版本；查看密码沿用现有管理员接口。

## 安全

- 固定密码明文只在三处：平板 SecureStore、平板上的 RustDesk 配置、管理员登录后的地址簿。中心用现有 DataProtection 加密，地址簿每次下发都记日志。
- 两个方向都校验签名：RustDesk 只接受收银 App 调用；收银 App 只把密码交给签名正确的 RustDesk。
- **这是对收银台的无人值守访问**：连接时平板上会有 RustDesk 的常驻通知与悬浮窗，但店员不需要同意。上线前要定好内部规则（何时可以连、是否先告知门店）。
- 撤销：Web 删除该设备记录后地址簿不再出现；平板上的密码要等下一次重新登记才会换。

## 上线顺序

0. **真机验证**：已做，见下方「第 0 步结果」。剩余：重启后开机自启是否生效、是否只弹一次录屏授权；状态栏是否常驻共享提示；耗电。
1. 公司版 RustDesk hb5：登记接口 + JNI + 关掉检查更新；真机用收银 App 的开发包联调。
2. 中心 + POS API + Web：只增不改，总开关默认关。
3. 收银 App：**重建安卓平板原生包**（原生模块变化，不能 OTA）。
4. 1042 打开总开关试运行，再放全部分店。

### 第 0 步结果（12-01，Tab S10+，安卓 15）

| 场景 | 原版 hb3 | hb4 |
|---|---|---|
| 连续多次连接 | 第二次起平板重新弹录屏授权（系统日志 `Reusing token: Reshow dialog … due to invalid projection`），被取消后停止录屏，之后全是黑屏 | 每次都有画面，`Reusing token` 0 次 |
| 亮屏停在锁屏界面时连接 | — | 有画面 |
| 熄屏时连接 | — | 黑屏（物理屏关闭，正常）；远程点一下能点亮（`Turn on Screen`） |
| 熄屏 5 分钟后再连 | — | 点亮、上滑正常进入 |
| 锁屏设 PIN | — | PIN 输入框（系统 `Bouncer`）是安全窗口，远程只见黑色，无法解锁 |
| 锁屏改滑动 | — | 点亮后上滑直接进入 |

另外：服务启动后 hbbs 库（`peer` 表）立即出现该 ID，确认连的是公司服务器；设置页「ID/中继服务器」输入框为空是正常的（编译进的默认值不显示）。

## 风险与待验证

| 项 | 影响 | 处理 |
|---|---|---|
| 重启后要确认录屏 | 不能完全无人值守 | 待测；必要时装机时用 `appops` 预授权（逐台、卸载重装即失效），否则收银 App 顶栏提示「远程协助未就绪」 |
| 会话之间保持采集 | 可能常驻共享提示、多耗电 | 停放输出只有 160×100，画面只在屏幕变化时产生；待实测耗电 |
| 收银平板设了锁屏密码 | 总部无法远程解锁 | 统一改滑动解锁；收银 App 卡片检测并提示 |
| 三星杀后台 | 地址簿显示离线 | 引导加入「从不休眠的应用」；心跳上报服务状态 |
| 配置目录未初始化 | 登记接口不可用 | 先打开一次 RustDesk，收银 App 引导 |
| 店员在界面改掉接受方式或密码 | 地址簿连不上 | `status` 带回当前设置，收银 App 发现不符就重新 `provision` |
| 中心「换 operationId 允许覆盖」比 WPF 宽松 | 拿到设备凭据和收银员票据的人能改密码 | 评审确认；记审计日志 |
| 签名证书 | 公司版 RustDesk 证书一旦换掉，已装平板只能卸载重装 | 证书文件与密码另外备份，不放进任何仓库 |

## 不在本期

- 完全不需要店员在场的首次装机（系统安装器确认、无障碍开关都要人点）。
- 用 Android Enterprise / MDM 静默授权。
- iPad（iOS 不能被远程控制）。

## 相关

- 一期方案：[`2026-11-29-android-tablet-rustdesk-remote-assist.md`](2026-11-29-android-tablet-rustdesk-remote-assist.md)
- 中心协议：[`../remote-maintenance-contract.md`](../remote-maintenance-contract.md)
