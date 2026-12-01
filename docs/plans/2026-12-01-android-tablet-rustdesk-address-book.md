# 安卓平板 POS 远程协助二期：自动登记进公司地址簿

> 状态：方案，未开工。依据 12-01 阅读公司版 RustDesk（`HB-antpos/rustdesk-hb` main，上游 1.4.9）与本仓库源码，**所有「安卓端行为」结论都还没在真机上验证**，见「第 0 步」。

## 目标

和 Windows 收银机一样：平板装好公司版 RustDesk 后，收银 App 自动把 **RustDesk ID + 固定密码** 提交到中心（加密保存），总部在 RustDesk 里登录公司账号后，地址簿出现「分店名 设备号」，**点一下直接连**，不用店员报 ID 和一次性密码。

## 结论先行

| 问题 | 结论 |
|---|---|
| 能不能像 WPF 一样存 ID 和密码、地址簿点击即连 | **能**。中心的加密保存与地址簿下发已经有了，只是现在只认 Windows。 |
| 店员每次都要点同意吗 | **不用**。录屏授权在 RustDesk 服务启动时要一次，服务不停则之后的连接复用同一授权（`MainService.kt` 在 SDK > 33 时用 `setSurface(null)` 保留虚拟屏）。 |
| 能不能完全无人值守 | **基本能，有一个缺口**：平板重启或服务被系统杀掉后，要有人点一次「立即开始」。能否用 `appops` 预授权免掉，要真机验证。 |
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
| 有人点同意 | 不需要 | 服务每次启动要同意一次录屏 |

中心只认 Windows 的位置（都要放开 `AndroidTablet`）：

- `RemoteMaintenanceService.ResolveEnabledWindowsPosAsync`（prepare / commit / 设备下载）
- `RemoteMaintenanceRegistrationResolver`（心跳、管理端列表、地址簿都靠它判断记录是否仍有效）
- `RustDeskCompatService.GetPeerPageAsync` 的平台字段写死 `Windows`

## 设计

### 1. 公司版 RustDesk：加「登记接口」（构建号 hb4）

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
- `ui_interface::set_permanent_password_with_result` 在 `disable-change-permanent-password` 时拒绝，但 `Config::set_permanent_password` 本身不查。所以可以在 fork 里把「改固定密码」「验证方式」「接受方式」在界面上锁住，而登记接口照样能写。锁定的具体做法（启动时写 `OVERWRITE_SETTINGS` 还是改界面）要在 fork 里验证。
- `rustdesk://password/` 与 `rustdesk://config/` 保持关闭。

### 2. 收银 App（`apps/pos-ipad`，**需重建安卓平板原生包**）

- 原生模块 `hb-remote-assist` 加 `getProvisioningStatus()` / `provision(password)`：绑定前先核对已装的 `com.hbweb.rustdesk` 签名证书等于中心下发的 `signingCertificateSha256`（防止有人装了同包名的假 App 来收密码），再显式绑定服务。`<queries>` 已有该包，不用加权限。
- JS 侧在 `RemoteAssistService` 加 `ensureRegistered()`，在收银员已登录、远程协助卡片加载或 App 回到前台时执行：
  1. `status`；`configReady=false` 时停在提示，不往下走。
  2. 本机没有登记记录 → 生成随机固定密码，和新的 `operationId` 一起存 SecureStore（与 WPF 的 journal 同理）。
  3. `provision(password)` 拿到 `id`。
  4. 调 POS API `android-register` 提交 `operationId`、`id`、版本、密码、机型；保存返回的 `deviceId` 与 `monitorToken`。
  5. 之后每次 `status` 的 `id` 变了（RustDesk 被卸载重装或清了数据），用同一密码重新 `provision` 并以同一 `operationId` 重新提交，中心沿用 WPF 已有的「重装后刷新 ID」逻辑。
- 收银 App 在前台时每 30 秒发一次心跳（经 POS API 转发到中心现有心跳接口），状态取自 `status`：服务没跑 / 录屏未授权 / 远程控制未开分别上报。
- 卡片改成检查清单：已登记到总部、服务运行中、录屏已授权、远程控制（无障碍）已开、开机自启；没就绪的项给按钮打开 RustDesk 或对应系统设置页。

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

0. **真机验证（不写代码，先做）**：在 1042 测试平板手动装 hb3，逐项记录：
   - 同意一次录屏后，断开再连接多次是否不再询问；锁屏、熄屏后还能不能连。
   - 重启后开机自启是否生效、是否弹录屏确认；`adb shell appops set com.hbweb.rustdesk PROJECT_MEDIA allow` 能否免掉这个确认（Galaxy Tab 是 Android 14 / 15）。
   - 手动设固定密码 + 「仅密码接受」后，从 Mac 用密码连接是否完全不需要平板上点任何东西。
   - 三星电池管理会不会杀掉 RustDesk（「从不休眠的应用」是否必须加）；无障碍服务重启后是否保持开启。
   
   这一步决定二期是「完全无人值守」还是「重启后要店员点一次」，也决定第 2 节检查清单要放哪些项。
1. 公司版 RustDesk hb4：登记接口 + JNI + 界面锁定；真机用收银 App 的开发包联调。
2. 中心 + POS API + Web：只增不改，总开关默认关。
3. 收银 App：**重建安卓平板原生包**（原生模块变化，不能 OTA）。
4. 1042 打开总开关试运行，再放全部分店。

## 风险与待验证

| 项 | 影响 | 处理 |
|---|---|---|
| 重启后要确认录屏 | 不能完全无人值守 | 第 0 步验证 `appops`；不行就在收银 App 顶栏提示「远程协助未就绪」 |
| 三星杀后台 | 地址簿显示离线 | 引导加入「从不休眠的应用」；心跳上报服务状态 |
| 配置目录未初始化 | 登记接口不可用 | 先打开一次 RustDesk，收银 App 引导 |
| 锁定设置的写法 | 店员可能在界面改掉接受方式 | fork 里验证 `OVERWRITE_SETTINGS`；心跳带回当前设置，不符就报警 |
| 中心「换 operationId 允许覆盖」比 WPF 宽松 | 拿到设备凭据和收银员票据的人能改密码 | 评审确认；记审计日志 |
| 签名证书 | 公司版 RustDesk 证书一旦换掉，已装平板只能卸载重装 | 证书文件与密码另外备份，不放进任何仓库 |

## 不在本期

- 完全不需要店员在场的首次装机（系统安装器确认、无障碍开关都要人点）。
- 用 Android Enterprise / MDM 静默授权。
- iPad（iOS 不能被远程控制）。

## 相关

- 一期方案：[`2026-11-29-android-tablet-rustdesk-remote-assist.md`](2026-11-29-android-tablet-rustdesk-remote-assist.md)
- 中心协议：[`../remote-maintenance-contract.md`](../remote-maintenance-contract.md)
