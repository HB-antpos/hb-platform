# 安卓平板「设备管家」：查找设备 · 丢失模式（方案）

> 状态：**已拍板（12-06 晚，用户：10 项全按推荐，见文末「拍板结果」）；12-07 四端代码已写完（第 1 期与自动拍照一起，见文末「实现记录」），没上过真机、没部署、没改线上策略**。系统行为逐条标了出处；标「未核实」的要在真机上定论，已列进文末「真机验证清单」。法规部分是工程侧对条文的整理，**不是法律意见**，上线前要法务确认。
>
> 起因：12-06 晚用户定，丢失模式先出方案拍板，不写代码。远程拍照第 2 期里「标记丢失后，平板每次重新联网自动拍一组」要靠丢失模式，一并写在这里。
>
> 前文：
>
> - [`2026-12-06-android-device-agent-locate-ring.md`](2026-12-06-android-device-agent-locate-ring.md)：「第 2 期：丢失模式」是最初的设想，本文把它展开；
> - [`2026-12-06-android-device-agent-remote-photo.md`](2026-12-06-android-device-agent-remote-photo.md)：远程拍照，第 1 期 #1641 已合入 main；
> - [`2026-12-05-android-device-agent-kiosk.md`](2026-12-05-android-device-agent-kiosk.md)：锁机，和本文冲突最多。
>
> 文中代码行号以 main `791f6b04b`（#1641 合入后）为准。之后 #1643（远程拍照第 2 期）、#1645（单台锁机设置）合入，主后台 `DeviceAgentService.cs`、`DeviceAgentService.Photo.cs` 的行号有移动，实现时按函数名重新定位；管家的 Kotlin 没动过。

## 本文管什么

| 管 | 不管（以后再说） |
|---|---|
| 丢失模式本身：标记、锁屏、高频定位、重新联网提醒、解除 | 门店位置与离店提醒（定位方案里的 `DeviceAgentStoreSite`） |
| 重新联网自动拍（远程拍照第 2 期剩下的那一项） | 谷歌「查找中心」、远程抹除 |
| FRP（恢复出厂保护），只作可选项 | 收银 App 的任何改动 |

## 结论先行

| 问题 | 建议 |
|---|---|
| 系统能不能做 | **能。**设 PIN（#1620 的重置令牌）、锁屏留言、立即锁屏、定位前台服务，都是设备所有者现成的接口。**最大的坑在锁机**：锁定任务模式下，不开 `LOCK_TASK_FEATURE_KEYGUARD`，有 PIN 也不出锁屏；锁机还会把 PIN 清掉。几处都要改，见「和锁机的冲突」。 |
| 放哪 | 放进**这台平板的下发策略**，单独一节 `lostMode`，不用指令。它带留言、电话、PIN，而且要一直维持到总部解除。 |
| PIN | 总部生成 8 位随机数字，用 DataProtection 单独的用途串加密存库。管家设好后，策略里就不再带 PIN；管家本机不存 PIN。只有新权限码「看解锁 PIN」能看，每看一次记审计。 |
| 定位 | 定位类型的前台服务，每 2 分钟一次；电量低于 20% 且没插电时，降到 10 分钟一次。离线先存本机，联网后批量补传。丢失期间的位置行不进 90 天清理。 |
| 重新联网 | **主后台判定**：案件开着时，距上一次联系满 10 分钟后的第一次联系，算一次「重新联网」。列表标红，推送。 |
| 自动拍照 | 复用第 1 期的 `photo` 指令、上传、存储、审计。每台每小时最多一组，不计入每天 3 次。**标记时单独勾，默认不勾**；72 小时后自动停，要人续期。平板在门店网络上时不拍；理由是「员工未归还」时不能勾。 |
| 解除 | 「已找回」= 下发现有的 `reset_lock_password`，同时策略里关掉 `lostMode`。平板离线时到不了，店员凭 PIN 解锁。 |
| 权限 | 新增两个码：**丢失模式**（标记、解除、看案件）和**看解锁 PIN**，不授任何角色。勾自动拍照还要有第 1 期的「拍照」。 |
| FRP | 可选，推荐第 1 期不做。 |
| 合规 | 远程拍照的四件前置照做。告知书和机身标签里加上「丢失模式：高频定位、自动拍照」。自动拍照没有人逐次下令，单独一节。 |
| 工作量 | 约 12 人日（丢失模式本身约 10.5，自动拍照约 1.5）。**需出新版设备管家安装包**，主后台含迁移。 |

## 先说清楚：能做到和做不到的

**能做到**

- 平板在线时，标记后几秒内锁屏（经唤醒通道），屏上显示留言和电话。不知道 PIN 的人用不了这台平板。
- 在门店或其它保存过的 Wi-Fi 范围内，每 2 分钟报一次位置。室外有 GPS 时有坐标；室内多半只有 Wi-Fi 和公网 IP。
- 离线期间取到的位置存在本机，联网后补传。
- 重新联网时列表标红、推送；勾了自动拍照的，再自动拍一组。
- 找回后一键解除。平板离线也能先凭 PIN 解锁使用。

**做不到**

- **平板只有 Wi-Fi。**设了 PIN 以后，拿到平板的人不解锁就连不上新的 Wi-Fi。所以「重新联网」多半只发生在两种情况：
  - 回到门店，或其它保存过的 Wi-Fi 范围；
  - 被带走之前就已经连上的网络。
  - 被偷回家、家里的 Wi-Fi 没存过的，就一直离线，什么都报不上来。
- **关机、没电、刷机之后都不行。**从设置里恢复出厂已被 `no_factory_reset` 挡住；从恢复模式（recovery）刷机挡不住，刷完管家就没了。FRP 能让刷完的平板激活不了，是可选项。
- **重启后没人输 PIN（BFU，开机后未解锁）**：只有同步、指令、心跳在跑，因为只有它们支持解锁前运行。定位、拍照、唤醒通道都不跑，主后台只能看到公网 IP。
- **熄屏久了（Doze）**：前台服务能不能照常联网，官方两张表说法不一，**未核实**。不能的话，熄屏后只在系统的维护窗口里报。
- **离线时，「已找回」到不了平板。**店员只能凭 PIN 解锁。之后每次锁屏都要再输 PIN，直到平板联网收到解除。
- **BFU 状态拍不了照**：第 1 期拍照会回 `NOT_UNLOCKED`。

## 系统能不能做（逐条出处）

管家 `targetSdk 36`、`minSdk 31`，两台测试机（三星 SM-X820、联想 TB373FU）都是安卓 16。DPM = <https://developer.android.com/reference/android/app/admin/DevicePolicyManager>。

| # | 问题 | 结论 | 出处 | 核实情况 |
|---|---|---|---|---|
| 1 | 能不能用 #1620 的令牌**设**一个 PIN | **能。**`resetPasswordWithToken(admin, pin, token, flags)` 可以在用户解锁前调用。新密码要满足当前的密码质量和最短长度要求，否则返回 false。传 null 或空串是清掉密码。令牌无效时抛 `IllegalStateException`。我们没设任何密码质量要求，8 位数字应当能过。 | DPM `resetPasswordWithToken` | 文档。两台机器上设 8 位数字 PIN **未核实**，真机第 1 条 |
| 2 | flags 用哪个 | **用 0。**`RESET_PASSWORD_REQUIRE_ENTRY` 的意思是「用户输过一次之前，不让其它管理员再改密码」。我们没有其它管理员；它会不会连我们自己清密码也挡住，原文没说，不冒这个险。**绝不能用** `RESET_PASSWORD_DO_NOT_ASK_CREDENTIALS_ON_BOOT`：它让平板开机不要密码。 | 同上 | 文档 |
| 3 | 令牌这时还有效吗 | 平板没有密码时登记的令牌立即生效；生效以后，改密码、清密码都不影响它。没生效的令牌只在内存里，重启就丢。锁机的平板进锁机时必然没有密码。心跳 `lockReset.tokenActive` 能看到。 | DPM `setResetPasswordToken`；锁机方案「用到的系统能力」第 14 条 | 文档。#1620 在三星上验过清密码 |
| 4 | 锁屏留言 | `setDeviceOwnerLockScreenInfo` 设备所有者可调，会覆盖用户自己设的锁屏信息，用户不能再改。传 null 或空串就清掉。 | DPM `setDeviceOwnerLockScreenInfo` | 文档。ZUI 和 One UI 锁屏上怎么显示、多长会被截断、BFU 时显不显示，**未核实**，真机第 4 条 |
| 5 | 立即锁屏 | `lockNow` 原文就说它是给「设备丢失或被盗」这类紧急情况用的。**没有设锁屏方式时只熄屏、不锁**，所以必须先设 PIN、再 `lockNow`。 | DPM `lockNow` | 文档 |
| 6 | **锁定任务模式下出不出锁屏** | **不开 `LOCK_TASK_FEATURE_KEYGUARD` 就不出。**原文：不设这个标志，就算用户有锁屏密码，锁屏也不显示。另外，已经用 `setKeyguardDisabled` 关掉锁屏的，设这个标志也没用。我们锁机时没设这个标志（`kiosk/KioskController.kt:562-570`），所以**不改的话，PIN 设了等于没设**。 | DPM `LOCK_TASK_FEATURE_KEYGUARD` | 文档。加上标志以后，`lockNow` 能不能在锁机桌面上出锁屏、输 PIN 后能不能回到锁机桌面，**未核实**，真机第 2、3 条 |
| 7 | `setKeyguardDisabled` 与 PIN | 有密码时，这个调用不起作用。关掉锁屏以后再设了密码，锁屏就不再处于关闭状态。安卓 9 起，它还会收起正在显示的锁屏。 | DPM `setKeyguardDisabled` | 文档 |
| 8 | 定位前台服务 | 类型 `location`；清单要申报 `FOREGROUND_SERVICE_LOCATION`；启动时传 `FOREGROUND_SERVICE_TYPE_LOCATION`；系统定位要开着，并已授 COARSE 或 FINE。从后台启动时，要有 `ACCESS_BACKGROUND_LOCATION`，管家第 1 期已经给自己授了。这个类型没有 `mediaProcessing` 那样的时长上限。 | <https://developer.android.com/develop/background-work/services/fgs/service-types> | 文档 |
| 9 | 设备所有者能不能从后台起前台服务 | **能（文档层面）。**后台启动限制对设备所有者豁免，「使用中权限」限制也豁免设备所有者。 | <https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start> | 联想上实际起不起得来**未核实**，真机第 5 条 |
| 10 | 不用前台服务行不行 | **不行。**安卓 8 起，后台应用每小时只能拿到几次位置，`LocationManager` 也一样。前台服务不受这个限制。官方同时提醒耗电。 | <https://developer.android.com/about/versions/oreo/background-location-limits> | 文档 |
| 11 | 熄屏久了（Doze）还报不报 | **说不准。** Doze 页：暂停网络、忽略唤醒锁、推迟普通闹钟和作业、不扫 Wi-Fi；`setExactAndAllowWhileIdle` 闹钟在 Doze 里照响，但每个应用每 9 分钟最多一次；有前台服务的应用不进「应用待机」。耗电细节页有两张表：设备状态表写「熄屏且 Doze 时，网络受限」；应用状态表写「运行前台服务的应用，网络不受限」。两者叠加时以哪个为准，没写。另有一份「部分豁免 Doze」的名单，在名单里的应用 Doze 时能联网；设备所有者在不在名单里，没写。 | <https://developer.android.com/training/monitoring-device-state/doze-standby> ；<https://developer.android.com/topic/performance/power/power-details> | **未核实**，真机第 7 条 |
| 12 | 重启后没人解锁（BFU）能跑什么 | 没声明支持解锁前运行（`directBootAware`）的组件不运行；凭据加密存储在解锁前不可用。`lockNow` 不重启，平板仍是「开机后解锁过」（AFU），一切照常；重启以后才进 BFU。管家现在支持解锁前运行的只有开机接收器、看门狗、电池采样、同步作业（`AndroidManifest.xml`）；唤醒通道、响铃、拍照都不支持。 | <https://developer.android.com/privacy-and-security/direct-boot> | 文档 |
| 13 | BFU 下能不能定位 | 要把定位服务也声明成支持解锁前运行，并在锁定开机广播里起它。安卓 15 起，开机广播不能起部分类型的前台服务（远程拍照方案第 6 条引过，camera 在名单里）；`location` 在不在名单里，这次没核对。融合定位在 BFU 下能不能用，也不清楚。 | <https://developer.android.com/about/versions/15/behavior-changes-15> | **未核实**，真机第 13 条。第 1 期不做 |
| 14 | FRP | `setFactoryResetProtectionPolicy` 设备所有者可调；传 null 清掉；不支持时抛 `UnsupportedOperationException`。它只管「不受信任的恢复出厂」（比如恢复模式）。原文说，从设置里恢复出厂一般不触发 FRP，设备所有者设了策略也一样。`setFactoryResetProtectionAccounts` 会关掉普通的解锁流程，只有名单里的账号能激活。账号字符串怎么解释，由 FRP 管理代理决定。 | DPM；<https://developer.android.com/reference/android/app/admin/FactoryResetProtectionPolicy> ；<https://developer.android.com/reference/android/app/admin/FactoryResetProtectionPolicy.Builder> | 谷歌账号该填什么格式、两台机器支不支持，**未核实**，真机第 15 条 |
| 15 | 锁屏时能不能拍照 | 第 1 期拍照只要求「开机后解锁过」：`unlocked` 就是 `isUserUnlocked`（`core/Photo.kt:157-163`），不要求屏幕此刻没锁。所以 `lockNow` 以后照样下得了指令。安全锁屏盖在上面时，相机前台服务能不能出图，第 1 期没验过。 | `finddevice/PhotoCapture.kt:66-80` | **未核实**，真机第 11 条 |

## 总部怎么操作

### 标记丢失

入口有两个：Web 设备详情抽屉 › 查找设备一节「标记丢失」；员工 App 平板详情「查找设备」页签。要有「丢失模式」权限。

1. **先调预检（`lost-precheck`）**，确认框里显示：
   - 管家版本支不支持：心跳里有 `lostMode` 一节才算支持，不支持的不能标；
   - 查找设备在不在范围：不在的不能标。拍照在不在范围：不在时，自动拍照勾不了；
   - 能不能设 PIN（`lockReset.tokenActive`）。不能时显示红字：「这台平板设不了锁屏 PIN，标记后只能定位，锁不住」。仍允许标记；
   - 最近一次联系的时刻；
   - 在不在门店网络：复用第 1 期的 `DeviceAgentPhotoRules.NetworkHint`，取 `STORE` / `AWAY` / `UNKNOWN`；
   - 锁机状态。
2. **填写：**
   - 理由（必选）：`STOLEN` 疑似被盗 / `MISSING` 店里找不到 / `NOT_RETURNED` 员工未归还 / `OTHER` 其它（说明至少 10 字）；
   - 联系电话（必填，按澳洲号码格式校验）；
   - 锁屏留言（必填，预填模板，最多 120 字，中英文都行）；
   - 自动拍照（默认不勾）。勾的条件见「自动拍照」。
3. **二次确认：**
   - 输入平板序列号的后 4 位；
   - 勾「我知道平板会立刻锁上，门店不能再用它收银，直到总部解除」；
   - 平板在门店网络上（`STORE`）、而且 10 分钟内联系过时，显示红字「这台平板此刻在门店网络上，很可能正在使用」，要多勾一项。
4. **提交后：**建案件，生成 PIN，唤醒平板。详情里显示「等平板确认」，确认后变成「已锁」。

### 丢失期间

- **列表**：丢失的平板带红色「丢失」标签。有没处理的「重新联网」时，整行标红，排在最前。
- **详情「丢失模式」一节**：
  - 案件信息和状态时间线；
  - 轨迹（要「看位置」权限）；
  - 自动拍的照片（要「看照片」权限）；
  - 按钮：看 PIN、确认已看到、改留言、续期或停止自动拍照、已找回。
- **看 PIN**：要「看解锁 PIN」权限。点开显示 30 秒，每次记审计。用途是电话里告诉门店。

### 已找回

- 点「已找回」，理由选「已找回」或「误标」，说明可不填。
- 主后台下发 `reset_lock_password`，同时把策略里的 `lostMode` 关掉。
- **平板在线**：几秒内清掉 PIN 和锁屏留言、停高频定位，回到原来的锁机状态。
- **平板离线**：门店先凭 PIN 解锁使用。连上门店 Wi-Fi 后，平板自动收尾。
- 平板确认清掉 PIN 后，案件结案，库里的 PIN 密文清空。
- 误标也走「已找回」，不另设「撤销」，少一条路径。

## 平板上怎么走（管家）

### 本机状态

- 新增 `AgentStore.lostRuntime`，放在设备加密存储里，解锁前也能读。记这几项：`caseId`、`rev`、`pinSetByAgent`、`pinSetAtMs`、`lockInfoSet`、`lockedAtMs`、`releasedCaseId`。
- **锁机、基线这些模块只看本机状态，不看缓存的策略。**断网取不到策略时，判断照样可靠。
- **PIN 不落盘。**设好就丢掉。缓存策略之前，先把 `lostMode.pin` 抹掉：现在是原样存 `store.policyJson = body`（`sync/PolicySync.kt:127`），那是明文。

### 进入丢失模式（每轮同步都核对一遍，幂等）

时机：同步拿到 `lostMode.active = true` 之后。放在执行指令之后（`PolicySync.kt:157`），在「未解锁就提前返回」之前（`:159`），所以解锁前、解锁后两条路都会走；也在套基线、对锁机（`:175-179`）之前。

1. 先把 `lostRuntime.caseId` 落盘。这样后面哪一步失败、或者进程被杀，锁机都不会去清 PIN。
2. 策略带了 PIN，而且本机还没为这个案件设过：调 `resetPasswordWithToken(admin, pin, token, 0)`。
   - 成功：记 `pinSetByAgent = true`。
   - 失败：原因报进心跳，取值沿用 `NO_TOKEN` / `TOKEN_NOT_ACTIVE` / `REJECTED_BY_SYSTEM` / `SECURITY_EXCEPTION` / `ILLEGAL_STATE` / `ILLEGAL_ARGUMENT`。
3. 调 `setDeviceOwnerLockScreenInfo`，内容是：留言、电话、一行固定英文，再加一行「本设备可能正在定位和拍照」。`rev` 变了（总部改了留言或电话）就重设。
4. 锁机开着：锁定任务功能加上 `LOCK_TASK_FEATURE_KEYGUARD`，见下一节。
5. 开机后解锁过（AFU）：起 `LostModeService`。
6. 这个案件第一次进入时调 `lockNow()`，之后不反复锁。店员凭 PIN 解锁后，屏幕超时会自然锁上。
7. 立刻发心跳，报 `lostMode.pinApplied` 等字段。

**读不懂就维持现状。**`lostMode` 一节缺失、不是对象、或 `active` 不是明确的布尔值时，管家不改变本机状态，并在 `policyProblems` 里报一条。只有明确的 `active: false` 才解除。这样一份写坏的策略不会把丢失的平板放开。

### 高频定位

- `LostModeService`：类型为 `location` 的前台服务，常驻通知「此设备已报失，正在定位」。
- **每 2 分钟取一次。**沿用 `LocationCollector.capture` 的取法：融合定位 → 网络定位 → GPS，每次 30 秒预算。新加一种原因 `lost`，不复用 2 分钟内的旧结果（`LocationPlanning.mayReuse` 只对 periodic 复用）。
- **电量低于 20% 且没插电时，改成 10 分钟一次。**这两个数随策略下发，主后台改常量就行，不用出包。
- 取不到坐标也记一条：Wi-Fi 的 BSSID 和 SSID、电量、错误码。公网 IP 由主后台在收到时记。
- **本机队列**放设备加密存储，最多 2000 条，满了丢最早的。按 2 分钟一条算，约 2.7 天。每条带递增的 `seq`。
- **上传**：服务自己调新接口 `POST /api/device-agent/lost-mode/locations`，一次最多 100 条。主后台回「已收到的最大 seq」，管家删到那里为止；失败就留着下次再传。写法照电池样本的「按 seq 确认」。
- 回答里带 `active`：主后台说案件已结，服务自己停掉。
- **熄屏退路**：如果真机证明 Doze 时前台服务联不上网，就加一个 `setExactAndAllowWhileIdle` 闹钟，Doze 时每 9 分钟以上醒一次，取位置、上传。要不要做，看真机第 7 条。

### 重新联网与自动拍照（平板这边）

- **平板不判定「重新联网」**，只负责尽快联系主后台。唤醒通道断网时，退避时间最长 60 秒（`core/FindDevice.kt:513-514`）；所以联网后 1 分钟内，主后台就能看到它。定位服务联网后也会立刻补传。
- 主后台判定这次算「重新联网」、而且要自动拍时，插一条 `photo` 指令，再唤醒平板。平板按第 1 期的流程拍和传，和人下的指令没有区别。
- BFU 时，第 1 期拍照会回 `NOT_UNLOCKED`。主后台看到心跳里 `lostMode.userUnlocked = false`，就不下自动拍照，也不占每小时的名额。

### 解除

- 主后台同时做两件事：下发 `reset_lock_password`；把策略里的 `lostMode.active` 改成 false。
- **先执行指令。**`PolicySync.kt:261-264` 调 `lockReset.clearPassword()` 清掉 PIN。指令在解锁前也能跑；#1620 在三星上验过，解锁前清掉以后，平板会变成已解锁。
- **再套策略。**看到 `active = false`，而本机 `lostRuntime.caseId` 还在：
  1. `pinSetByAgent` 为真、平板仍有密码：再清一次，兜住指令没到的情况；
  2. 清锁屏留言（传 null）；
  3. 去掉 `LOCK_TASK_FEATURE_KEYGUARD`；
  4. 补传队列，然后停 `LostModeService`；
  5. 清 `lostRuntime`，记下 `releasedCaseId`；
  6. 心跳报 `lostMode.state = NONE`、`pinCleared = true`。
- 之后锁机和基线恢复原样：「锁着时清密码」的规则恢复，`setKeyguardDisabled(true)` 重新生效。

## 和锁机的冲突（现有代码与改法）

锁机方案里写着：「锁屏密码没有限制键可挡……对策是事后清」（锁机方案「每轮同步、每次回到桌面页，管家看一眼平板有没有锁屏密码」）。联想真机第 19 条测过：设了 PIN，回到桌面页约 2 秒就被清掉。**丢失模式设的 PIN 会被同一条规则清掉**，另外还有几处会和 PIN 打架。

| # | 位置 | 现在 | 丢失模式下的问题 | 改法 |
|---|---|---|---|---|
| 1 | `kiosk/KioskController.kt:427-435` `afterLocked` | 平板有密码（`keyguard.isDeviceSecure`）就 `lockReset.clearPassword()`。它从 `enter()`（`:405`，锁着时每轮同步都走）和 `markLocked()`（`:213`）进来；后者又从 `settleLocked()`（`:151`）和 `onHomeResumed()`（`:204`，每次回到桌面页）进来 | PIN 活不过一轮同步，或下一次回到桌面页 | 加一个条件：本机 `lostRuntime` 设了 PIN 时不清，也不报问题。锁机提示改成「丢失模式中，保留锁屏 PIN」。见下面代码 |
| 2 | `kiosk/KioskController.kt:354` `enter()` | `check(manager.setKeyguardDisabled(admin, true)) { "平板设了锁屏密码" }` | 有 PIN 时每轮都失败，每轮报一条问题 | 丢失期间跳过这一步；解除后恢复 |
| 3 | `kiosk/KioskController.kt:370`、`:562-570` `lockTaskFeatures` | 只映射系统信息、主屏、最近任务、通知、电源菜单，没有 `LOCK_TASK_FEATURE_KEYGUARD` | 锁定任务中不出锁屏，PIN 白设 | 改成 `lockTaskFeatures(policy.systemUi, keyguard = lost)`，丢失期间加上 KEYGUARD。`enter()` 每轮都重写一次功能，下一轮就生效；进入丢失模式的第 4 步再立即写一次 |
| 4 | `core/KioskState.kt:207` `KioskDecider` | 还没锁上的平板，有密码就判 `BLOCKED`：「平板设了锁屏密码，先清掉再锁」 | 丢失期间会被当成锁机故障报出来 | `facts` 加一项 `lostMode`：丢失期间不进锁机（官方也建议不要在锁屏状态下进锁定任务），原因写「丢失模式中」。已经锁着的（`:195-197`）不受影响 |
| 5 | `policy/BaselineApplier.kt:177-181` `applyScreen` | 策略要关锁屏时 `check(manager.setKeyguardDisabled(admin, true))`，失败报「平板设了锁屏密码或 PIN，安卓不允许关锁屏」 | 有 PIN 时每轮都报 | 丢失期间跳过，不动 `store.keyguardDisabledByAgent`；解除后下一轮自然重新关掉锁屏 |
| 6 | `sync/PolicySync.kt:127` | `store.policyJson = body`，原样缓存 | PIN 明文落进本机偏好 | 先 `LostModePolicy.redact(body)` 抹掉 `lostMode.pin`，再缓存 |
| 7 | `sync/PolicySync.kt:159-163` | 未解锁时只发心跳就返回 | 丢失模式的处理要放在它前面，解锁前也要跑 | 放在 `:157` 执行指令之后、`:159` 之前 |
| 8 | `policy/LockScreenReset.kt:49-62` | 只有 `clearPassword()` | 没有「设密码」 | 加 `setPassword(pin)`，错误取值同 `clearPassword()` |
| 9 | `AndroidManifest.xml` | 有 `FOREGROUND_SERVICE_SYSTEM_EXEMPTED`、`FOREGROUND_SERVICE_CAMERA`，没有定位类型 | 起不了定位前台服务 | 加 `FOREGROUND_SERVICE_LOCATION` 和 `LostModeService`（`foregroundServiceType="location"`）。第 1 期不标 `directBootAware` |

第 1 条的改法：

```kotlin
// 锁屏密码没有限制键可挡，整包放行系统设置之后随时可能有人设：事后用重置令牌清掉。
// 例外：丢失模式设的 PIN 不清。看本机 lostRuntime（不看缓存策略，断网也可靠）。
if (keyguard.isDeviceSecure && !store.lostRuntime.holdsPin) {
  val failure = lockReset.clearPassword()
  ...（原逻辑不变）
}
```

`holdsPin` 的定义：`caseId != null && pinSetByAgent`。另外，如果第 2 步设 PIN 失败了（`pinSetByAgent = false`），平板上本来就没有 PIN，规则照常跑也没关系。

**备用办法**：如果真机第 2 条证明「锁定任务 + KEYGUARD」不出锁屏，或者输完 PIN 回不到锁机桌面，就退到拍板第 3 条的 B：丢失期间整个解除锁机，交给系统锁屏。

**和单台锁机设置（#1645）的关系**：

- #1645 的「跟随策略 / 强制锁机 / 强制不锁」由主后台折算进下发的 `kiosk.enabled`，管家只看到最终结果。所以上面几处改法照旧，按管家此刻是否真的在锁机来判断，不用管它是策略开的还是单台强制的。
- 「强制不锁」的平板本来就不在锁机里，丢失模式直接走系统锁屏，等同于拍板第 3 条的 B。
- 丢失模式**不改**单台锁机设置。标记、解除都不动它，免得找回后锁机状态和标记前不一样。

## 指令与时序

**标记、重新联网、解除的顺序**

```
总部（Web / App）         主后台                               管家（平板）
标记丢失 ─POST lost─▶ 建案件，生成 PIN，加密存库
                        唤醒信号 ──────────────────────▶ 唤醒通道回 syncNow
                                                         取策略（带 lostMode 和 pin）
                                                         设 PIN → 留言 → 锁定任务加 KEYGUARD
                                                         → 起定位服务 → lockNow
                        ◀──────────── 心跳 lostMode.pinApplied
                        停发 pin，案件记「已锁」
                        ◀──── 每 2 分钟 POST lost-mode/locations
            …… 断网 ……
                        ◀──── 再次联系（距上次满 10 分钟）
                        记「重新联网」，标红，推送
                        符合条件：插 photo 指令 + 唤醒 ──▶ 前后各拍一张，上传
已找回 ──POST found──▶ 下 reset_lock_password，lostMode.active=false，唤醒
                                                         清 PIN → 清留言 → 去 KEYGUARD → 停服务
                        ◀──────────── 心跳 lostMode.state=NONE, pinCleared
                        结案，清空 PIN 密文
```

**要多久**

| 环节 | 在线（唤醒通道挂着） | 离线 |
|---|---|---|
| 标记 → 平板收到 | 1–2 秒 | 联网后 1 分钟内，或下一次定时同步 |
| 设 PIN、留言、`lockNow` | 约 1 秒（估算，未核实） | — |
| Web 显示「已锁」 | 同一轮同步的心跳，几秒 | — |
| 位置 → Web | 每 2 分钟 | 联网后批量补 |
| 重新联网 → 标红 | 联系上的那一刻 | — |
| 重新联网 → 手机收到推送 | 走 Expo 发送队列，通常几秒到 1 分钟（估算） | — |
| 自动拍照 → 看到照片 | 拍约 10 秒；照片在心跳之后上传，再晚约 30 秒（第 1 期实现记录第 12 条） | — |
| 已找回 → 平板解除 | 1–2 秒，加一轮同步 | 联网以后 |

**唤醒通道要补一个字段。**丢失模式是策略变化，不是指令，现在的唤醒通道只在「有新指令」时叫醒平板。

- 管家等的时候带上 `lostRev`：本机已套用的案件号和 `rev`。
- 主后台看到它和库里的不一致，就回 `syncNow: true`。管家立刻同步一轮。
- 同步完两边一致，不会来回空转。旧版管家不带 `lostRev`，主后台就不回 `syncNow`；反正旧版也不支持丢失模式。

**`reset_lock_password` 的有效期。**现在是 24 小时（`DeviceAgentService.cs:154`）。「已找回」下的那一条改成「案件结案前一直有效，最长 30 天」。离线的平板过几天才回来，也能收到。

## 策略

在这台平板的下发策略里加一节 `lostMode`：

```json
"lostMode": {
  "active": true,
  "caseId": 42,
  "rev": 3,
  "message": "This tablet has been reported lost. 此平板已报失。",
  "phone": "+61 2 0000 0000",
  "pin": "48302917",
  "locationIntervalSeconds": 120,
  "lowBatteryIntervalSeconds": 600,
  "lowBatteryPercent": 20
}
```

- **不在丢失中**：只发 `{"active": false}`。
- **`pin` 只在平板确认之前带。**心跳里 `lostMode.caseId` 等于本案、`pinApplied = true` 以后，主后台就不再带这个字段（序列化时为 null 不写出）。
- **`rev`**：改留言、改电话时加 1，管家据此重设锁屏留言。
- **不改全局的 `policyVersion`。**丢失模式是这一台的事。副作用：锁机「解除锁机」的 24 小时暂停按版本号结束（`PolicySync.kt:131`），标记丢失不会提前结束它。这没关系：丢失模式的锁屏不靠锁机。
- **查找设备按开算。**案件开着时，这台平板的 `findDevice.enabled` 一律下发 true，不受之后改门店范围的影响。否则基线会把定位权限改成拒绝，定位服务就起不来。改两处：`GetDevicePolicyAsync`（`DeviceAgentService.cs:419`），和唤醒通道里的范围判断（`:706`，否则会回 `Enabled=false`，把唤醒通道停掉）。
- **拍照不强开。**拍照的门店范围是合规边界（只对告知过的门店开），丢失模式不扩大它。
- 平板端的解析规则见上文「读不懂就维持现状」。

## 心跳

顶层新增 `lostMode` 一节。支持丢失模式的管家**每次都带**，不在丢失中就是 `{"state": "NONE"}`。主后台据此判断这台平板支不支持。

```json
"lostMode": {
  "state": "ACTIVE",
  "caseId": 42,
  "rev": 3,
  "userUnlocked": true,
  "pinApplied": true,
  "pinError": null,
  "lockInfoApplied": true,
  "keyguardInLockTask": true,
  "lockedAtMs": 1765000000000,
  "service": "RUNNING",
  "intervalSeconds": 120,
  "queued": 37,
  "oldestQueuedAtMs": 1764990000000,
  "lastFixAtMs": 1765000000000,
  "releasedCaseId": null,
  "pinCleared": null
}
```

- `state`：`NONE` / `ACTIVE`。
- `service`：`RUNNING` / `NOT_STARTED` / `NO_PERMISSION` / `LOCATION_OFF` / `FGS_NOT_ALLOWED`。BFU 时是 `NOT_STARTED`。
- 解锁前、解锁后两条路径都带。解锁前的数据从设备加密存储里读。
- **心跳里永远没有 PIN。**
- 现有的 `lockReset.tokenActive` 照旧，预检用它。

## 主后台

### 表

**`DeviceAgentLostCase`（丢失案件）**

| 列 | 说明 |
|---|---|
| `Id` | bigint 自增 |
| `DeviceRowId`、`DeviceId`、`StoreCode` | 哪台平板、标记时在哪家店 |
| `IsOpen` | bit。过滤唯一索引 `(DeviceRowId) WHERE IsOpen = 1`，保证一台最多一个开着的案件 |
| `Status` | `OPEN` / `RELEASING`（点了已找回、等平板确认）/ `CLOSED` |
| `ReasonCode`、`ReasonNote` | 标记理由 |
| `ContactPhone`、`Message`、`Rev` | 锁屏上显示的内容 |
| `PinCipher` | nvarchar(max)，可空。DataProtection 密文，结案后清空 |
| `PinAppliedAtUtc`、`LockedAtUtc` | 平板确认的时刻 |
| `AutoPhoto`、`AutoPhotoUntilUtc`、`LastAutoPhotoAtUtc` | 自动拍照开关、截止时刻、最近一次 |
| `LastContactAtUtc`、`LastReconnectAtUtc`、`ReconnectCount`、`ReconnectUnacknowledged` | 重新联网判定与标红 |
| `MarkedBy`、`MarkedAtUtc`、`FoundBy`、`FoundAtUtc`、`FoundReason`、`ClosedAtUtc` | 谁标、谁解 |
| `RetainUntilUtc` | 结案后，位置与照片留到何时（拍板第 9 条） |

加上 `BaseEntity` 的审计列。

**`DeviceAgentLostEvent`（案件事件）**

- 列：`Id`、`CaseId`、`DeviceRowId`、`EventType`、`Actor`、`ClientIp`、`Detail`（nvarchar(400)）、`AtUtc`。索引 `(CaseId, AtUtc)`。
- 事件类型：`MARKED`、`PIN_APPLIED`、`PIN_FAILED`、`LOCKED`、`EDITED`、`RECONNECTED`、`NOTIFIED`、`AUTO_PHOTO_REQUESTED`、`AUTO_PHOTO_SKIPPED`、`AUTO_PHOTO_EXTENDED`、`AUTO_PHOTO_STOPPED`、`PIN_VIEWED`、`ACKNOWLEDGED`、`FOUND`、`RELEASED`、`PIN_ERASED`。

**`DeviceAgentLocation`（现有的位置表）**

- 加一列 `LostCaseId`（bigint，可空），再加过滤索引 `(LostCaseId, CapturedAtUtc) WHERE LostCaseId IS NOT NULL`。
- `Reason` 新增取值 `lost`。列宽 nvarchar(20) 够用，实体注释（`Models/DeviceAgentEntities.cs:201`）要改。
- 为什么不另建一张表：定位方案当初就写了「每条都写进位置表，丢失模式期间的记录不删」；放在同一张表里，现有的位置历史和地图能直接看到丢失期间的轨迹。

### PIN 怎么生成、怎么存

- `RandomNumberGenerator` 生成 8 位数字，剔掉全同、顺序（如 12345678、87654321）这类弱码。
- 用 `IDataProtector` 加密，用途串 `HB.Platform.DeviceAgent.LostModePin.v1`。写法照 `Security/RemoteMaintenanceDataProtection.cs`（那边是 `HB.Platform.RemoteMaintenance.Password.v1`），密钥环沿用现有配置。
- 只在两处解密：下发策略（平板确认之前）；`POST lost-cases/{id}/pin`。
- 平板确认清掉 PIN 后，`PinCipher` 置空，记 `PIN_ERASED`。平板一直不确认（比如再没联过网），案件就不结、密文就留着，因为店员可能还要凭它解锁。
- 日志、心跳原文、DTO、推送里都不出现 PIN。

### 迁移

- **迁移号 `20261206.007-device-agent-lost-mode`。**
  - 原定的 `.006` 已被 #1645（单台锁机设置，`20261206.006-device-agent-kiosk-override`）占用。
  - 12-06 晚的迁移链是 `.004` 远程拍照 → `.006` 单台锁机 → `.005` 电池第 2 期（#1642，待合入，按约定追加到末尾）。
  - 实现时如果已经过了 12-06，就按当天日期另起号。一律追加到合入时迁移链的末尾。
- 内容：
  - 建两张表和索引；
  - `DeviceAgentLocation` 加一列、一个过滤索引。这是**改现有表**，只加可空列，不动旧数据；
  - 幂等插入两个权限码。
- 照 `DeviceAgentLocationSchema` / `DeviceAgentPhotoSchema` 的写法带只读门禁，实体不进自动建表清单。
- **错误号用 54980–54988，54989 留给集成测试自检。**理由：
  - 54950–54959 是远程拍照，54960、54961 是电池第 2 期（#1642）；
  - 原定的 54970 一段已被 #1645 占用（54970–54973，自检 54979）；
  - 从整十的 54980 另开一段，不和别人交错。
- 生产要先显式执行 `--schema=migrate`，再部署主后台。

### 接口

管理端，前缀 `/api/device-agent/admin`：

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `devices/{id}/lost-precheck` | 丢失模式 | 支不支持、能不能设 PIN、查找设备与拍照在不在范围、最近联系、`network`、锁机状态 |
| POST | `devices/{id}/lost` | 丢失模式；勾自动拍照还要「拍照」 | `{reasonCode, reasonNote, contactPhone, message, autoPhoto, serialLast4, acknowledged, acknowledgedInStore}`，返回案件（不含 PIN） |
| GET | `lost-cases?status=open&days=90` | 丢失模式 | 案件列表，给 Web 横幅和 App 列表用 |
| GET | `lost-cases/{caseId}` | 丢失模式 | 案件详情和事件 |
| POST | `lost-cases/{caseId}/edit` | 丢失模式 | 改留言、电话，`rev` 加 1 |
| POST | `lost-cases/{caseId}/pin` | 看解锁 PIN | 返回 PIN，`Cache-Control: no-store`，记 `PIN_VIEWED` |
| POST | `lost-cases/{caseId}/acknowledge` | 丢失模式 | 取消「重新联网」的红标 |
| POST | `lost-cases/{caseId}/auto-photo` | 丢失模式 + 拍照 | `{action: "extend" \| "stop"}`；续期要再勾一次确认 |
| POST | `lost-cases/{caseId}/found` | 丢失模式 | `{reasonCode: "FOUND" \| "MISTAKEN", note}` |
| GET | `lost-cases/{caseId}/locations` | 看位置 | 丢失期间的轨迹，最多 5000 点 |

平板端：

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/api/device-agent/lost-mode/locations` | 设备凭据，同心跳 | `{caseId, points:[{seq, capturedAtMs, latitude, longitude, accuracyMeters, provider, wifiSsid, wifiBssid, batteryPercent, charging, errorCode}]}`，一次最多 100 条。回 `{ackSeq, active}`。限流每台每分钟 10 次 |
| GET | 现有唤醒通道 | 同上 | 请求加 `lostRev`，回答加 `syncNow` |

设备 DTO 新增：`lostCase`（摘要：案件号、状态、标记时刻、最近联系、是否有没看的重新联网、自动拍照截止）、`canMarkLost`、`lostUnavailableReason`（`NOT_SUPPORTED` / `NOT_IN_SCOPE` / `REVOKED` / `ALREADY_LOST`）。

### 权限码

| 码 | 中文名 | 能做什么 |
|---|---|---|
| `DeviceRegistration.DeviceAgent.LostMode` | 设备管家 · 丢失模式 | 标记丢失、改留言、确认已看到、已找回、看案件和事件、收推送 |
| `DeviceRegistration.DeviceAgent.ViewLostPin` | 设备管家 · 看解锁 PIN | 看 PIN，每次审计 |

- 两个码都不授任何角色。超级管理员自动拥有，照第 1 期的做法接受。
- 勾自动拍照、续期，还要有 `TakePhoto`；看照片要 `ViewPhoto`；看轨迹要 `ViewLocation`。
- 新码要登记的地方：`Permissions.cs`（设备管家一节在 `:594` 起）、`PermissionSeedData`、`PermissionSurfaceCatalog`、员工 App `accessPermissions.json` 中英两份、Web `types/permissions.ts`，库里的行由迁移插入。

### 重新联网怎么判定

- **谁算「联系」**：平板凭设备凭据发来的四种请求——取策略、心跳、唤醒通道、上传丢失位置。解锁前的同步和心跳也算。
- **判定**：案件开着，且 `now - LastContactAtUtc ≥ 10 分钟`，就记一次 `RECONNECTED`：`ReconnectCount` 加 1，`ReconnectUnacknowledged = true`，发推送，再看要不要自动拍照。
- **10 分钟怎么来的**：在线时唤醒通道每 25 秒一次、定位每 2 分钟一次，断了 10 分钟就一定是真离线。
- `LastContactAtUtc` 每次联系都更新，但距上次写库不到 60 秒的不写，免得唤醒通道每 25 秒写一次库。
- **为什么放在主后台判定**：
  - 只有一个说了算的地方；
  - 名额、频率都在主后台卡，平板骗不出多余的照片；
  - 不依赖平板的时钟准不准；
  - 解锁前（BFU）也能判定，因为同步和心跳在跑。
- **标记时本来就离线的平板**：`LastContactAtUtc` 初始取标记前最后一次心跳的时刻，所以标记后第一次联系就算一次「重新联网」。

### 自动拍照怎么下

重新联网时，下面几条**全满足**才下：

1. 案件勾了自动拍照，而且还没过 `AutoPhotoUntilUtc`；
2. 这台平板在拍照范围内，第 1 期的 `photoUnavailableReason` 为空；
3. 最新心跳 `lostMode.userUnlocked = true`（不是 BFU）；
4. 网络判断（`NetworkHint`，含丢失期间的位置行）**不是 `STORE`**；
5. 距上一次自动拍照满 60 分钟；
6. 没有一条拍照指令正在等（`HasPendingPhotoCommandAsync`，`DeviceAgentService.Photo.cs:649-655`）。

满足时：

- 插一条 `photo` 指令，`RequestedBy = "lost-mode"`（常量，不是任何人的登录名）；
- 写第 1 期的 `REQUESTED` 事件：`ReasonCode = LOST_MODE_AUTO`，操作人 `system`，说明里写案件号；
- 写案件事件 `AUTO_PHOTO_REQUESTED`，更新 `LastAutoPhotoAtUtc`；
- 唤醒平板。

不满足时，写 `AUTO_PHOTO_SKIPPED`，带原因（没勾自动拍照的不写）。

### 现有代码要改的地方

| 位置 | 现在 | 要改成 |
|---|---|---|
| `DeviceAgentService.cs:317-435` `GetDevicePolicyAsync` | 没有 `lostMode` | 加 `lostMode` 一节；案件开着时 `findDevice.enabled` 按开算（`:419`） |
| `DeviceAgentService.cs:706` 唤醒通道 | 不在查找设备范围就回 `Enabled=false` | 案件开着时按开算；加 `lostRev` / `syncNow` |
| `DeviceAgentService.cs:1006-1068` `RequestLockPasswordResetAsync` | 有「重置锁屏密码」权限就能下；有效 24 小时（`:154`、`:1056`）；**不唤醒平板**（全文只有查找设备 `:1225` 和拍照 `DeviceAgentService.Photo.cs:158` 调 `_commandSignal.Notify`） | 案件开着时**拒绝**，回 `DEVICE_AGENT_LOST_MODE_ACTIVE`「请用『已找回』」，免得别人顺手把 PIN 清了。「已找回」走一个内部版本：权限由「丢失模式」管，有效期到结案为止（最长 30 天），下完要唤醒 |
| `DeviceAgentService.cs:655-685` `RecordLocationAsync` | 按 `ShouldRecord` 去重；写完顺带删这一台 90 天前的行（`:676-679`） | 案件开着时：写 `LostCaseId`，不去重。顺带删的条件加 `item.LostCaseId == null` |
| `DeviceAgentFindDevice.cs:128` `Parse` | 原因不是 locate 的一律当 periodic | 认 `lost` |
| `DeviceAgentFindDevice.cs:148-175` `ShouldRecord` | 100 米 / BSSID / IP / 60 分钟去重 | 丢失期间不走它 |
| `DeviceAgentService.Battery.cs:376-377` 每日清理，`PurgeAsync`（`:414-440`） | **SQL Server 分支不看传进来的条件**，只拼 `WHERE [{column}] < @cutoff`（`:432`） | **只在 lambda 里加 `LostCaseId == null` 是不够的**：单测走 SQLite，用的是 lambda，会通过；生产走 SQL Server，照删。要给 `PurgeAsync` 加一个额外 SQL 条件参数（代码常量），位置表传 `AND [LostCaseId] IS NULL`。另加一段：清掉 `RetainUntilUtc` 已过的案件的位置行 |
| `DeviceAgentService.Photo.cs:658-672` `LoadPhotoQuotaAsync` | 24 小时内所有 `photo` 指令都计入 3 次 | 排除 `RequestedBy == "lost-mode"` |
| `DeviceAgentService.Photo.cs` 下拍照指令 | 门槛：理由、次数、`acknowledged` | 抽出「插指令 + `REQUESTED` 事件 + 唤醒」这一段给自动拍照复用，跳过理由、次数和确认 |
| 照片 30 天清理（接在电池日任务后面） | 跳过保全中的 | 自动拍的照片在案件开着时，由系统自动保全（`HELD`，操作人 `system`）；结案后保全到 `RetainUntilUtc`，到期由系统取消保全，之后按第 1 期规则清理 |
| `Features/Notifications/NotificationContracts.cs:18-20` | main 上只有 `ForUsers` / `ForStore` | 「发给所有持某权限码的人」要用 #1642 加的 `ForPermissionHolders`（那边 `:29`）。#1642 没合入就只能发给标记人 |
| `Features/Notifications/ExpoPushOptions.cs:52` | 敏感类型前缀默认只有 `face.`、`approval.` | 远程拍照第 2 期 #1643 已加 `device-agent.`；它没合入的话由本功能加。生产如果显式配置了 `Push:Expo:SensitiveTypePrefixes`，上线前要手动补上 |

### 推送

| 类型 | 何时 | 发给谁 | 去重 |
|---|---|---|---|
| `device-agent.lost-locked` | 平板确认已设 PIN、已锁 | 标记人 | 每案件一次 |
| `device-agent.lost-reconnected` | 判定重新联网 | 见拍板第 5 条 | 每案件每小时最多一次：`lost:{caseId}:reconnect:{yyyyMMddHH}` |
| `device-agent.lost-photo-uploaded` | 自动拍的照片第一张入库 | 上一行的人里持 `ViewPhoto` 的 | 每条指令一次 |

- 锁屏推送只显示通用英文，不带平板、门店、坐标。收件箱里的文案带序列号和门店。
- 第 1 期 / 第 2 期的 `device-agent.photo-uploaded` 按 `RequestedBy` 反查登录名，`lost-mode` 查不到人，自然不发，不会重复。

## 三端界面

### Web（`/system/device-agent`）

- **设备列表**：丢失的平板带红色「丢失」标签；有没看的「重新联网」时整行标红、排最前。页顶加横幅「N 台平板处于丢失模式」，点开就是案件列表。
- **设备详情抽屉 › 查找设备一节**：
  - 加「标记丢失」按钮，确认框见「总部怎么操作」；
  - 丢失中时，在最上面加「丢失模式」小节：状态时间线、留言与电话、最近联系、平板上报的 `lostMode`（PIN 设上没有、定位服务状态、队列条数）、轨迹、自动拍的照片（复用 `RemotePhotosSection`，标「丢失模式自动拍」）、事件列表；
  - 按钮：看 PIN（30 秒后自动隐藏）、确认已看到、改留言、续期或停止自动拍照、已找回。
- 「重置锁屏密码」按钮在丢失期间置灰，提示「请用『已找回』」。
- 中英文案一起加。

### 员工 App（`apps/mobile/src/modules/device-agent/`）

- 列表：同样的红标签和整行标红。
- 平板详情「查找设备」页签加「丢失模式」卡片：标记丢失（字段同 Web）、已找回、看 PIN、最近位置、重新联网提示。
- 推送点开进收件箱；收件箱里点这条，读 `data.deviceId` 跳到该平板详情，照远程拍照第 2 期的跳转写法。
- 两个新权限码各加中英文案。
- 纯 JS，可以走 OTA。

### 平板上（管家）

- 锁屏：留言、电话，一行英文，一行「本设备可能正在定位和拍照」。
- 解锁后：常驻通知「此设备已报失，正在定位」。
- 状态页：显示「丢失模式（案件 #42）」和 PIN 设上没有，**不显示 PIN**。
- 平板上没有任何退出丢失模式的入口。输 PIN 只解锁屏幕，不解除丢失模式。
- 解除后弹 10 秒提示「总部已解除丢失模式」。

## 隐私与合规

> 下面是工程侧对条文的摘录和理解，**不是法律意见**。条文是 12-06 从 NSW 官方法规网站读的现行版原文：
>
> - 《Workplace Surveillance Act 2005》，现行版自 2026-03-28 起：<https://legislation.nsw.gov.au/view/html/inforce/current/act-2005-047>
> - 《Surveillance Devices Act 2007》，现行版自 2026-08-14 起：<https://legislation.nsw.gov.au/view/html/inforce/current/act-2007-064>
>
> 联邦隐私法部分和远程拍照方案一样，只有二手资料。

### NSW《Workplace Surveillance Act 2005》（职场监控法）

- **定位就是「tracking surveillance」。**第 3 条的定义：用主要用途是监看或记录地理位置、移动的电子设备进行监控。所以丢失模式的高频定位、平板本来的定位上报都属于这一类；自动拍照属于「camera surveillance」，第 1 期方案已经写过。
- **事先书面告知**（第 10 条）：
  - 至少提前 14 天，电子邮件算书面；
  - 要写明监控类型（这里是 tracking 和 camera）、怎么做、何时开始、连续还是间歇、限期还是长期；
  - 查找设备已有的告知里要补一段：「平板被标记丢失后，每 2 分钟定位一次，并可能在每次重新联网时自动拍照，每小时最多一次。」
- **定位的额外要求**（第 13 条）：对员工做的定位，如果是通过定位某件物品来做的，物品上要有清楚可见的告示，说明它受定位监控。远程拍照方案建议的机身标签合并成一张：「本设备装有防丢功能（定位、响铃、远程拍照、丢失锁定）」。
- **⚠ 员工不在工作时**（第 16 条）：雇主不得用「工作监控设备」监控不在工作中的员工，例外只有对雇主所给设备的「计算机监控」。定位和拍照都不在例外里，最高 50 个罚金单位。所以：
  - 理由选「员工未归还」时，推荐只锁屏和留言，**不高频定位、不能勾自动拍照**，等法务给口径（拍板第 10 条）；
  - 理由选「被盗」「找不到」时，拿着平板的人也可能其实是员工。这是本方案最大的法律不确定点，请法务看。
- **记录的用途**（第 18 条）：只用于找回平板，以及交给警方、用于诉讼。轨迹和照片不在内部传阅。

### NSW《Surveillance Devices Act 2007》（监控设备法）

- **第 9 条（定位设备）**：不得在未经同意的情况下，安装、使用或维护定位设备，来确定：
  - (a) 一个**人**的位置——要那个人同意；
  - (b) 一件**物品**的位置——要合法占有或控制该物品的人同意。
  - 公司对小偷拿走的平板仍有合法控制，(b) 由公司自己同意即可。
  - 但如果拿着平板的是员工，定位平板就等于定位这个人，落到 (a)。
  - 第 9(2)(c) 条把「for a lawful purpose」排除在外。找回自己的财产算不算，请法务确认。
  - 公司违反最高 500 个罚金单位。
- **第 8 条（光学设备，即自动拍照）**：同第 1 期方案。第 8(2)(c) 条明确排除「仅为定位和找回该设备本身」而使用的光学设备。自动拍照只在丢失案件里发生，用途写死为找回这台平板。
- **第 11 条**：违法所得的记录不得发布、传播。照片和轨迹只交警方。
- **不录音**，同第 1 期。

### 澳洲联邦隐私法（Privacy Act 1988）

- 能对应到具体人的位置和照片，都是个人信息。超过小企业豁免线（一般认为年营业额 300 万澳元，**未核实**）就要守《澳洲隐私原则》：
  - APP 3：收集要必要——只在案件开着时高频收集；
  - APP 5：要告知——隐私政策加一句；
  - APP 11：妥善保管、按期销毁——轨迹和照片结案后按拍板第 9 条的期限删，PIN 结案即删；
  - APP 8：跨境披露——照片存的 COS 桶地域，同第 1 期。
- 严重侵犯隐私的法定侵权之诉，2025-06-10 起生效（二手资料）。风险主要来自**滥用**：拿丢失模式盯员工。对策是单独权限、理由必填、自动拍照限时限频、全程审计。

### 自动拍照的额外合规（没有人逐次下令）

第 1 期的每次拍照，都有一个人当场选理由、勾确认、为这一次负责。自动拍照没有。所以要另加几道门槛：

1. **谁负责**：勾自动拍照的人。勾的时候要再确认一句（文案请法务定）：「我确认这台平板很可能已不在员工手里，自动拍照只用于找回它。」续期时再确认一次。
2. **限时**：72 小时自动停。续期每次 72 小时，次数不限，但每次都记 `AUTO_PHOTO_EXTENDED`，写明谁续的。
3. **限频**：每台每小时最多一组，主后台卡死，平板端改不了。
4. **限场景**：
   - 平板在门店网络上（`STORE`）时不拍：在店里拍到的多半是上班的员工和顾客，在店里找平板也用不着照片，响铃、定位就够；
   - BFU 不拍；
   - 「员工未归还」不能勾。
5. **透明**：锁屏留言写明「本设备可能正在定位和拍照」；第 1 期的「拍完提示」照策略 `noticeAfterCapture` 弹。
6. **可追溯**：每一组自动照片都有 `REQUESTED` 事件（操作人 `system`、理由 `LOST_MODE_AUTO`、案件号）；没拍的也写 `AUTO_PHOTO_SKIPPED` 及原因。看照片照旧要 `ViewPhoto`，每看一次审计。
7. **随时能停**：「停止自动拍照」按钮；结案即停。
8. **告知书单独写一句**，见上文第 10 条。

### 合规前置（开放这项功能之前）

1. 法务确认本方案，特别是第 16 条、第 9(1)(a) 条，以及「员工未归还」时能做什么。
2. 书面告知全体员工，至少提前 14 天，内容加上丢失模式那一段。可以和远程拍照的告知合并发。
3. 机身标签换成合并后的那一张。
4. 面向顾客的隐私政策加一句。
5. 自动拍照另外要求：门店已在拍照范围内（拍照范围本身已经要求第 1 期的四件前置做完）。

### 审计

- 案件的每一步都写 `DeviceAgentLostEvent`：谁、何时、哪台、做了什么、IP。
- 看 PIN 每次写 `PIN_VIEWED`。
- 自动拍照写进第 1 期的 `DeviceAgentPhotoEvent`，照第 2 期的「拍照审计」抽屉也查得到。
- 保留年限等法务定，第 1 期先不自动清，同远程拍照的做法。

## 上线

- **涉及**：管家新版本（**需出新版设备管家安装包**，经自升级下发）、主后台（含迁移）、Web、员工 App（纯 JS，可以走 OTA）。不涉及收银 App。
- **前置依赖**：
  - 电池第 2 期 #1642（`ForPermissionHolders`，以及迁移号 `.005`）；
  - 远程拍照第 2 期 #1643（`device-agent.` 敏感前缀、收件箱跳转）。
  - 没合入时的替代办法见上文。
- **开关就是权限**：丢失模式没有策略开关，两个权限码不授任何角色。先只授给总部一两个人。
- **上线顺序：**
  1. 合规前置做完；
  2. 迁移（显式 `--schema=migrate`）；
  3. 主后台；
  4. Web；
  5. 管家安装包放到服务器，策略里只给 1042 开自升级；
  6. 1042 的测试平板走一遍真机验证清单：标记、锁屏、定位、断网重连、解除。**碰平板前要先问用户**；
  7. 员工 App 走 OTA；
  8. 其它门店随管家自升级逐步放开；
  9. 自动拍照最后开：本来就是逐个案件勾选。
- **合并不等于部署。**每一步部署、出包都要用户另行明确指示。

## 分期、工作量、风险

### 分期

**第 1 期：丢失模式本身**

- 标记、二次确认、PIN 生成与加密、锁屏留言、`lockNow`；
- 锁机的四处改动；
- 定位前台服务、本机队列、批量补传；
- 重新联网判定、标红、推送；
- 已找回、结案；
- 两个权限码，Web 和员工 App 界面。

**第 2 期：重新联网自动拍**

- 自动下拍照指令，含名额与六个条件；
- 自动保全与结案后的保留；
- 续期、停止、确认文案；
- Web / App 上的「丢失模式自动拍」标签。

两期代码可以一起写、一起合，但自动拍照要等合规前置和法务口径到位，才允许勾。

**以后再说**

- BFU 下定位（真机第 13 条通了才做）；
- FRP（拍板第 7 条）；
- 门店位置与离店提醒；
- 谷歌查找中心、远程抹除。

### 工作量（粗估，按人日）

| 端 | 内容 | 估计 |
|---|---|---|
| 管家 | `lostRuntime`、设 PIN、留言、`lockNow`、锁机四处改动、`LostModeService` + 队列 + 上传、策略解析与脱敏缓存、心跳、解除收尾、单元测试 | 3.5 |
| 主后台 | 迁移（两张表 + 加一列 + 两个码）、案件服务、PIN 加密、策略下发、`syncNow`、重新联网判定、位置批量接口、两处清理改造、重置指令拦截、推送、接口与 DTO、测试 | 3 |
| Web | 标记确认框、丢失模式小节、列表标红与横幅、轨迹、看 PIN、中英文案 | 1.5 |
| 员工 App | 标记、已找回、看 PIN、标红、推送跳转、文案 | 1 |
| 自动拍照 | 自动下指令与名额、自动保全、续期与停止、标签 | 1.5 |
| 真机 | 验证清单与修补 | 1.5 |
| **合计** | | **约 12 人日** |

### 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 锁定任务加 KEYGUARD 后不出锁屏，或输完 PIN 回不到锁机桌面 | 锁不住，或门店解锁后卡住 | 真机第 2、3 条；不通就退到「丢失期间解除锁机」 |
| 误标正在使用的平板 | 门店整台平板停用 | 二次确认、门店网络上红字、PIN 随时可查、一键已找回 |
| 平板离线时点了已找回 | 平板仍锁着 | 店员凭 PIN 解锁；联网后自动收尾 |
| PIN 泄漏 | 拿到平板的人能解锁 | 只有「看解锁 PIN」能看，每次审计，结案即删 |
| 有人顺手「重置锁屏密码」 | PIN 被清，丢失模式形同虚设 | 案件开着时拒绝 |
| 每日清理按原样执行 | 丢失期间的轨迹被删 | 改 `PurgeAsync` 的 SQL，不能只改 lambda；集成测试走真 SQL Server |
| Doze 下前台服务联不上网 | 熄屏后只在维护窗口报 | 真机第 7 条；退路是 9 分钟一次的允许空闲闹钟 |
| 2 分钟一次 GPS 太耗电 | 丢失平板很快没电 | 低电量降频；真机第 6 条看电池曲线 |
| Doze 维护窗口造成「断断续续」 | 「重新联网」太多、推送刷屏 | 推送每案件每小时最多一次；自动拍照每小时最多一组 |
| 员工把平板带回家 | 可能触犯 WSA 第 16 条、SDA 第 9(1)(a) 条 | 「员工未归还」只锁屏；法务口径 |
| 从恢复模式刷机 | 管家没了，平板被转卖 | FRP（可选）；机身标签起威慑作用 |
| Play 保护机制拦截带定位前台服务的新版管家 | 新版装不上，停在旧版 | 真机第 16 条 |
| 依赖的 #1642、#1643（远程拍照第 2 期）没合入 | 推送只能发给标记人；锁屏推送可能露出平板信息 | 上线前核对；本功能自带替代办法 |

## 真机验证清单

在 1042 的测试平板上，用管家调试包验。**碰平板前要先问用户**：两台联想都在 1042，HA2PLL59 连着 adb，可能有别的会话或用户本人在用。

| # | 项目 | 看什么 |
|---|---|---|
| 1 | 设 PIN | 锁机中、未锁机两种情况：`resetPasswordWithToken` 设 8 位数字 PIN，返回 true；`isDeviceSecure` 变成 true；令牌仍然有效 |
| 2 | 锁定任务里出锁屏 | 加 `LOCK_TASK_FEATURE_KEYGUARD` 后 `lockNow`：亮屏是不是 PIN 锁屏；输 PIN 后是不是回到锁机桌面；不加这个标志时确实不出锁屏（印证文档） |
| 3 | 锁定任务中改功能 | 已在锁定任务里时，`setLockTaskFeatures` 加上、去掉 KEYGUARD 能不能立即生效 |
| 4 | 锁屏留言 | ZUI、One UI 上显示的位置、行数、截断长度；中文、英文、电话号码的显示；BFU 时显不显示 |
| 5 | 定位前台服务 | 从同步作业和唤醒通道（后台）起 `location` 类型的服务：有没有 `ForegroundServiceStartNotAllowedException` / `SecurityException`；通知是否出现 |
| 6 | 频率与耗电 | 亮屏、熄屏、插电、不插电四种情况下，是不是每 2 分钟一条；一小时掉多少电（看电池监控曲线）；低电量是否降到 10 分钟 |
| 7 | Doze | `dumpsys deviceidle force-idle` 以后，前台服务还能不能取位置、联网上传；`dumpsys deviceidle whitelist` 里有没有管家；退路闹钟要不要做 |
| 8 | 断网与重连 | 关 Wi-Fi 一小时：本机积了多少条；开 Wi-Fi 后多久补传完、顺序对不对；主后台多久判定「重新联网」，标红和推送是否到；一小时内第二次重连不再自动拍 |
| 9 | 锁机不清 PIN | 丢失期间回桌面页、手动同步：PIN 还在；`policyProblems` 里没有「关锁屏」失败的报错 |
| 10 | 解除 | 在线：PIN、留言、KEYGUARD、定位服务全部收掉，锁机和「关锁屏」恢复。离线：凭 PIN 解锁后，连网自动收尾。BFU：重启后不解锁，下「已找回」，联想上解锁前能不能清掉 PIN（三星 #1620 验过，联想没验） |
| 11 | 锁屏下拍照 | 丢失模式、AFU、熄屏时下 `photo`：相机前台服务能不能出图；拍完提示能不能盖在锁屏上 |
| 12 | 锁屏上的快捷设置 | 不输 PIN 能不能关 Wi-Fi、开飞行模式（策略里的 `no_airplane_mode` 生不生效）、关机 |
| 13 | BFU | 重启后不解锁：同步和心跳是否照常；把定位服务标成解锁前运行、从锁定开机广播起，能不能起来、能不能取到位置（以后做的前置） |
| 14 | 输错 PIN | ZUI 和 One UI 输错几次后要等多久；确认没有输错若干次就抹掉数据的设置 |
| 15 | FRP（选做时） | 两台机器支不支持 `setFactoryResetProtectionPolicy`；只在备用平板上、经用户明确同意后，试一次恢复模式刷机。这一步不可恢复 |
| 16 | Play 保护机制 | 正式签名、带定位前台服务的新包自升级时，会不会弹拦截框 |
| 17 | 唤醒 | 标记、已找回后，`syncNow` 几秒内让平板同步 |

## 需要拍板的选择

**拍板结果（12-06 晚）：用户「按照推荐走」，10 项全按推荐。**

| # | 项目 | 定了 |
|---|---|---|
| 1 | 权限码 | B：两个码，「丢失模式」（标记、解除、看案件）和「看解锁 PIN」，都不授任何角色 |
| 2 | PIN | B：DataProtection 加密存库；持「看解锁 PIN」的人能看，30 秒后隐藏，每看一次记审计，结案清空 |
| 3 | 锁机 | A：锁机照常，暂停「清密码」，锁定任务加 KEYGUARD，跳过两处关锁屏；真机第 2、3 条不通再退到 B（丢失期间解除锁机） |
| 4 | 定位频率 | B：每 2 分钟；电量低于 20% 且没插电时每 10 分钟；两个数随策略下发 |
| 5 | 重新联网推送 | B：标记人加所有持「丢失模式」码的人（要 #1642 的 `ForPermissionHolders`），每个案件每小时最多一条 |
| 6 | 自动拍照 | A：标记时单独勾、默认不勾、要有「拍照」权限；72 小时自动停，可续期；门店网络上不拍、BFU 不拍、「员工未归还」不能勾；每台每小时最多一组，不计入每天 3 次 |
| 7 | FRP | A：第 1 期不做。12-07 另写了方案，推荐改成平时就开着，等拍板：[`2026-12-07-android-device-agent-reset-protection.md`](2026-12-07-android-device-agent-reset-protection.md) |
| 8 | 防误标 | A：理由必填 + 输序列号后 4 位 + 门店网络上红字、多勾一项 + 一键已找回 + PIN 随时可查 |
| 9 | 数据保留 | B：案件开着时位置和照片都不删；结案后位置和自动拍的照片再留 90 天 |
| 10 | 员工未归还 | A：只锁屏和留言，不高频定位、不能勾自动拍照，等法务口径 |

实现前仍要做的：自动拍照照远程拍照的合规前置（法务确认、提前 14 天书面告知、入口告示、机身标签），并在告知书和标签里加上丢失模式；第 10 条的法务口径到位前，「员工未归还」只能锁屏。

以下是拍板前的原选项，留作记录。


1. **权限码怎么拆**（推荐 B）
   - A：一个码「丢失模式」全包，含看 PIN；
   - **B：两个码——「丢失模式」（标记、解除、看案件）+「看解锁 PIN」，都不授任何角色**（推荐）。和第 1 期「拍照 / 看照片」分开的做法一致；
   - C：三个码——标记、解除、看 PIN 各一个。分得最细，但解除比标记更常用也更急，再拆一道没有必要。
2. **PIN 谁能看、怎么存**（推荐 B）
   - A：不存库，只在标记时给标记人看一次。平板离线时如果标记人不在，门店就解不开；
   - **B：DataProtection 加密存库，持「看解锁 PIN」的人随时能看，30 秒后隐藏，每次审计，结案即清空**（推荐）；
   - C：在 B 的基础上，看 PIN 还要第二个人批准。更严，但门店急着收银时要等人。
3. **丢失期间锁机怎么改**（推荐 A）
   - **A：锁机照常，暂停「清密码」，锁定任务加 KEYGUARD，跳过两处关锁屏**（推荐）。解锁后回到锁机桌面，店员只能用收银；真机第 2、3 条不通再退到 B；
   - B：丢失期间整个解除锁机，交给系统锁屏。改动少、系统行为确定，但输 PIN 解锁后，整台平板是开放的。
4. **定位频率与电量**（推荐 B）
   - A：固定每 2 分钟；
   - **B：每 2 分钟；电量低于 20% 且没插电时，每 10 分钟**（推荐）。两个数随策略下发，可以不出包调整；
   - C：固定每 5 分钟。省电，但移动中的轨迹会很稀。
5. **重新联网的推送发给谁**（推荐 B）
   - A：只发给标记人；
   - **B：标记人 + 所有持「丢失模式」码的人（要 #1642 的 `ForPermissionHolders`），每个案件每小时最多一次**（推荐）。标记人可能下班了；
   - C：在 B 的基础上，再发给平板所在门店的店长。门店的人也可能就是拿走平板的人，不推荐。
6. **自动拍照的频率与门槛**（推荐 A）
   - **A：标记时单独勾，默认不勾；要同时有「拍照」权限；72 小时自动停，可续期；门店网络上不拍；BFU 不拍；「员工未归还」不能勾；每台每小时最多一组，不计入每天 3 次**（推荐）；
   - B：一标记丢失就自动拍，不用勾、不限时；
   - C：不做自动拍照，丢失期间只能手动拍（手动拍也不计入每天 3 次）。
7. **FRP 做不做**（推荐 A）
   - **A：第 1 期不做**（推荐）。理由：
     - 要一个公司谷歌账号，还要它的账号 ID，格式未核实；
     - 我们自己从恢复模式刷机（比如测试）时，也得登这个账号；
     - 设置里的恢复出厂已被 `no_factory_reset` 挡住，剩下的只有恢复模式刷机；
     - 刷完管家就没了，FRP 只能让平板没法转卖，找不回来。
   - B：只在丢失期间设、找回时清。日常没有负担，被偷后刷机就激活不了。真机第 15 条通了以后，做的话推荐这个；
   - C：所有平板常设。防护最全，但所有恢复出厂都要公司账号，运维负担最大。
8. **防误标**（推荐 A）
   - **A：理由必填 + 输序列号后 4 位 + 在门店网络上时红字、多勾一项 + 一键已找回 + PIN 随时可查**（推荐）；
   - B：在 A 的基础上，标记要第二个人审批。更稳，但真被偷时会耽误几分钟到几小时；
   - C：标记后延迟 5 分钟才生效，期间可以撤销。这会给拿着平板的人留出关机的时间，不推荐。
9. **丢失期间的位置和照片留多久**（推荐 B）
   - A：和平时一样，位置 90 天、照片 30 天；
   - **B：案件开着时都不删；结案后，位置和自动拍的照片再留 90 天**（推荐）。够报警和后续处理用；
   - C：结案后留 1 年。
10. **「员工未归还」时能做什么**（推荐 A）
    - **A：只锁屏和留言，不高频定位、不能勾自动拍照，等法务口径**（推荐）。WSA 第 16 条、SDA 第 9(1)(a) 条风险最大的就是这种情况；
    - B：照常高频定位，但不能勾自动拍照。

## 实现记录（12-07）

四端一起写完：管家、主后台（含迁移）、Web、员工 App。10 项拍板逐条落实。**没上过真机、没部署、没出管家安装包、没改线上策略**；`findDevice.photo` 在生产仍然关着，自动拍照因此勾不了。

### 实际的编号

- 迁移 `20261207.001-device-agent-lost-mode`，接在 `20261206.005-device-agent-battery-alert` 后面；错误号 54980–54988，54989 留给集成测试自检。
- 两个权限码按方案：`DeviceRegistration.DeviceAgent.LostMode`、`DeviceRegistration.DeviceAgent.ViewLostPin`，随迁移入库，不授任何角色。

### 表比方案多出的列

| 列 | 用途 |
|---|---|
| `DeviceAgentLostCase.LastLocationSeq` | 已收位置的最大序号，平板没收到响应重传时不重复写 |
| `DeviceAgentLostCase.AutoPhotoCheckedAtUtc` | 这一次重新联网判过自动拍照没有，一次联网只判一次 |
| `DeviceAgentLostCase.FoundNote` | 点「已找回」时的说明 |
| `DeviceAgentLostEvent.CommandId` | 自动拍照、解除时清密码的指令编号，从指令找回案件 |

### 和方案不一样的地方

1. **策略多一个 `trackLocation`**：「员工未归还」只锁屏和留言，用明确的布尔值告诉平板不要高频定位。
2. **重新联网的阈值分两种**：平时 10 分钟；平板重启后没解锁时 40 分钟。没解锁时唤醒通道不跑，只剩 15 分钟一轮的同步，按 10 分钟算每一轮都会误报。
3. **自动拍照在心跳、唤醒通道、位置上传时才判定**：取策略那一次不知道平板解没解锁，只记「重新联网」。
4. **门店常用网络不算丢失期间的位置**：丢失的平板每 2 分钟一条，几小时就会把别人家的网络刷成「门店网络」。另外，同店别的平板近 7 天用过的公网 IP 也算在门店（门店可能有两条宽带）。
5. **案件事件不记平板的公网 IP**：公网 IP 归「看位置」权限管，案件详情只要「丢失模式」就能看。离线攒下的点也不记 IP，上传时的 IP 说明不了当时在哪。
6. **停止自动拍照只要「丢失模式」权限**：勾选和续期仍然要「拍照」权限。停下来不该被权限卡住。
7. **管家记「PIN 是为哪个案件设的」，不是一个布尔值**，另加「正在设」标记：先落盘再设，锁机不会在中间那一瞬间把 PIN 清掉。
8. **管家多申请了 `WAKE_LOCK`**：只在丢失期间用，带超时。没有它，熄屏后定位循环会停。
9. **丢失状态有变化的那一轮同步不装应用、不等新定位**，让「已锁 / 已解除」的心跳尽快发出去。
10. **看 PIN 用 POST，不用 GET**：iOS 会把 GET 的小响应写进系统缓存文件，带 `no-store` 也一样（员工 App 10-13 实测过），PIN 会留在手机上。
11. **吊销丢失中的平板不禁止，只在确认框里提醒**：吊销后总部不能再定位它，也不能远程解除 PIN。

### 强制结案（用户 12-07 同意加，单独一个 PR）

平板被吊销，或从恢复模式刷机后重新登记（设备编号会变），点「已找回」后永远等不到确认，案件、PIN、位置和照片会一直留着。所以加 `POST lost-cases/{caseId}/force-close`，请求体 `{note, acknowledged}`：

- 权限是「丢失模式」。只收「等平板确认」的案件，所以一定先点过「已找回」或「误标」。
- 原因必填（最多 200 字）；还要勾一项「平板已经解锁，或者不再需要解锁」。
- 效果和平板确认一样：清掉 PIN、结案，位置和自动拍的照片再留 90 天。时间线记 `FORCE_CLOSED`（说明是填的原因）和 `PIN_ERASED`。
- 没吊销、只是离线的平板不受影响：没有开着的案件，策略发的就是 `active: false`，它联网后照样自己解除。「已找回」时下的清密码指令也不作废，重新标记丢失时才作废。
- 结案后马上重新标记、平板还停在旧案件的：管家按换案件处理，直接换成新 PIN（管家原来就支持，有单测）。
- 没有迁移，不用改管家。

### 已知限制

- 已吊销的平板只能靠 PIN 解锁：它取不到策略，收不到解除。强制结案会删掉 PIN，所以要先解锁再结案。
- 等平板确认期间不能重新标记丢失；等不到确认的，强制结案后可以再标。
- 策略本身解析不出来（例如安装包没就绪、整份策略回错误）时，`lostMode` 也发不下去，平板维持现状。
- 平板原来有锁屏密码的会被 PIN 换掉，解除后没有密码。
- PIN 设上之后被人在平板上自行去掉的，总部不会再发一次。
- 策略开着「插电常亮」时，凭 PIN 解锁后插着电不会自动再锁屏。
- Doze 下的退路闹钟没做，等真机第 7 条的结果。
- **「员工未归还」的锁屏文字不准**：按方案，锁屏上固定写「本设备可能正在定位和拍照」，预填留言写「已报失」，没有区分理由；而这种案件不高频定位、也不自动拍照。后续 PR 改（见下）。

### 后续 PR（用户 12-07 提出，不在这次范围）

- 丢失模式加一个全屏页，盖在系统锁屏上；系统锁屏文字保留作退路。
- 锁屏文字和联系电话可以在后台设默认值，报失、员工未归还各一套。

### 上线顺序

1. 主后台：先跑迁移（`--schema=migrate`；手工用 `sqlcmd` 要加 `-I`，有过滤索引），再发新版。
2. Web、员工 App OTA。
3. 用户同意后出新版管家安装包。新管家碰到旧主后台会每次心跳报一条「策略里没有 lostMode」，所以主后台必须在前。
4. 真机验证清单走完，再给人授「丢失模式」「看解锁 PIN」两个码。超级管理员（Admin）自动拥有，不用等授权：平板装上新管家后，Admin 就能标记丢失。

有开着的案件时不要回滚主后台：旧版不下发 `lostMode`，平板会维持丢失状态，总部没有入口解除。
