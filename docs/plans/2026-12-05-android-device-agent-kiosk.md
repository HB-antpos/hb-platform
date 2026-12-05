# 安卓平板「设备管家」第 3 期：锁机（只能打开指定 App 和必要的系统设置）

> 状态：**方案，未开工，没有一行功能代码**。本文是 [`2026-12-05-android-device-agent-device-owner.md`](2026-12-05-android-device-agent-device-owner.md)（下称「总方案」）第 5 节的展开。
>
> **除一条模拟器观察外，本文所有行为都没有在真机上验证过。** 唯一的实测是总方案「第 0 步结果」里的那一条：原生安卓 16 模拟器上，锁定任务名单里不放系统界面，录屏授权框照常弹出、授权后锁定不退出。其余结论来自安卓官方文档、AOSP 源码和本仓库代码，逐条标了出处；标「未核实」的是没找到官方说法、只能靠真机定论的。

## 要解决的问题

用户原话：「如何让安卓 tab 只能打开指定 app 和设置」。

落到门店平板上是三件事：

1. 店员**只能用**收银 App、公司版 RustDesk，以及连 Wi-Fi、配蓝牙这类必要的系统设置；别的 App、浏览器、应用商店都打不开。
2. 平板断电、重启、收银 App 升级之后，**自己回到**这个状态，不需要人操作。
3. 总部能远程解开；平板离线、或者锁出了问题时，**店里也有办法解**，不至于只能恢复出厂。

## 结论先行

| 问题 | 结论 |
|---|---|
| 用什么锁 | 安卓标准的「锁定任务模式」（lock task mode）。只有设备所有者能把包加进名单，名单外的包开不了新界面。三星、联想用同一套接口。 |
| 谁当桌面、谁启动锁机 | **管家**。管家新增一个很小的「桌面页」，设成默认主屏，由它进入锁定。收银 App 不改原生层、不调锁机接口。总方案原先写的「把收银 App 设为默认桌面」改掉，理由见「总体做法」。 |
| 白名单放哪些包 | 常驻三个：管家、收银 App、公司版 RustDesk。Zeller 刷卡、HDMI 客显、相机扫码都在收银 App 自己的进程里，不需要额外放行。 |
| 「允许打开设置」怎么做 | **推荐：系统设置不进常驻名单，管家桌面页给「Wi-Fi」「蓝牙」等几个入口**，点进去只到那一页；确实需要完整设置时用「维护模式」临时放行。备选是整包放行系统设置再靠限制项兜底。两种做法的漏洞见「允许打开设置怎么做」。哪种在联想 / 三星上走得通，要等真机验证第 4、6 项。 |
| 怎么退出 | 四条路：总部在策略里关（平板在线，15 分钟内生效）；店里凭总部给的一次性应答码进维护模式或解除（平板离线也行）；桌面页连续崩溃时管家自动解除；最后才是 adb 或恢复出厂。 |
| 要不要数据库迁移 | 不要。策略正文和心跳原文都是整段 JSON。 |
| 要不要重建收银 App 原生包 | 第一版不要。收银 App 只需要一处纯 JS 的文案调整（可走热更新）。 |
| 最大的未知数 | 蓝牙扫码枪**新配对**时的系统配对框、USB 打印机的授权框，在锁机下能不能弹出来；Play 保护机制拦安装时的弹框在锁机下点不到。前两项决定「设置」用哪种做法，第三项决定锁机门店的新包怎么下发。 |

## 现状

- 管家（`apps/device-agent-android/`）里只有一行占位：`core/DevicePolicy.kt` 的 `PolicyParser.parse` 见到 `kiosk.enabled == true` 就往 `problems` 里记一句「这一版管家还不支持锁机，已忽略」，随心跳的 `policyProblems` 报给总部。
- 主后台**没有**锁机字段：`DeviceAgentPolicyDocument`（总部保存的策略）和 `DeviceAgentWirePolicy`（下发给管家的策略）里都没有 `kiosk`。所以生产上现在不可能下发出「打开锁机」。
- Web 策略页（`apps/web/src/pages/PosAdmin/DeviceAgent/PolicyPanel.tsx`）没有锁机相关的控件。员工 App 里没有设备管家页面。
- 收银 App 里没有任何锁机相关调用（`startLockTask`、`getLockTaskModeState`、`lockTaskMode` 清单属性都没有）；唯一相关的是 `hb-remote-assist` 模块里用 `isDeviceOwnerApp("com.hbweb.deviceagent")` 判断本机是否受管（`managedByDeviceAgent`）。

## 用到的系统能力

都是安卓标准接口（`android.app.admin.DevicePolicyManager`，下称 DPM），安卓 14–16 上的要求相同。出处的缩写见文末「出处」。标「AOSP」的是官方文档没写、从 AOSP 主分支源码读出来的，不保证与三星 / 联想的系统一致。

| # | 能力 | 管什么 | 要求与已知限制 | 出处 |
|---|---|---|---|---|
| 1 | `setLockTaskPackages` | 哪些包可以进入锁定任务模式。这就是白名单 | 设备所有者可调。**把包移出名单，属于它的被锁任务会被结束**；最后一个被锁任务结束时锁定任务模式随之退出——所以清空名单就是远程退出的办法。与名单内的包共用 uid 的包也算在内。安卓 14 起名单和第 5 条的界面选项绑成一条策略，一个设不上另一个也失败，结果经 `PolicyUpdateReceiver` 回调 | DPM `setLockTaskPackages`；指南「Stop lock task mode」；AOSP `LockTaskController` |
| 2 | 锁定任务模式下的启动规则 | 锁着的时候什么界面打得开 | 官方指南：锁定任务中的 App 可以打开新界面，**只要不开新任务**；开新任务只允许名单内的包。也就是：名单外的包以**新任务**启动一律被拦（没有提示，调用方收到失败）；在名单内 App 的**同一个任务**里打开名单外的界面，默认放行。`LOCK_TASK_FEATURE_BLOCK_ACTIVITY_START_IN_TASK`（安卓 11 起）是把后一条也堵上的开关，文档对它只有一句话。输入法、对话框、`Presentation` 是窗口不是界面，不走这条规则（AOSP） | 指南「Start lock task mode」；DPM `LOCK_TASK_FEATURE_BLOCK_ACTIVITY_START_IN_TASK`；AOSP `LockTaskController.isActivityAllowed` |
| 3 | 进入：清单属性 `android:lockTaskMode="if_whitelisted"`，或 `Activity.startLockTask()`，或 `ActivityOptions.setLockTaskEnabled(true)` | 让某个界面进入锁定状态 | `if_whitelisted`：包在名单里时，以这个界面为根的任务**一启动就自动锁**；不在名单里时和普通界面一样。`startLockTask()`：界面必须在前台；包不在名单里会变成普通的「屏幕固定」（用户自己能退）。`setLockTaskEnabled`（安卓 9 起）：设备所有者把另一个名单内的 App 直接启动进锁定状态，对已经在运行的界面无效。官方提醒：平板处于锁屏时不要进入锁定任务 | 清单 `lockTaskMode`；`Activity.startLockTask()`；`ActivityOptions.setLockTaskEnabled`；指南 |
| 4 | 退出：`Activity.stopLockTask()`，或第 1 条的移出名单 | 解开 | `stopLockTask()` **只对启动锁定任务的那个界面有效**；别的界面调它只会结束自己的任务，平板仍然锁着。`if_whitelisted` 自动进入的，由那个任务所属的 App 来停（AOSP） | 指南「Stop lock task mode」；`Activity.stopLockTask()` |
| 5 | `setLockTaskFeatures`（安卓 9 起） | 锁着的时候保留哪些系统界面 | 一次也没调过时只开电源菜单；调过之后没列的全关。可选项：`SYSTEM_INFO` 状态栏上的时间、电量、信号；`HOME` 主屏键（要配第 6 条，否则按了没反应）；`OVERVIEW` 最近任务；`NOTIFICATIONS` 通知与下拉栏（**快捷设置开关仍然禁用**）；`GLOBAL_ACTIONS` 长按电源的菜单（不开的话用户没法正常关机）；`KEYGUARD` 锁屏；`BLOCK_ACTIVITY_START_IN_TASK` 见第 2 条。`OVERVIEW`、`NOTIFICATIONS` 必须和 `HOME` 一起开，否则抛 `IllegalArgumentException`。已经锁着的时候改动立即生效 | DPM `setLockTaskFeatures` 与各 `LOCK_TASK_FEATURE_*`；指南「Customize the UI」 |
| 6 | `addPersistentPreferredActivity` / `clearPackagePersistentPreferredActivities` | 把管家的桌面页设成默认主屏，不弹选择框 | 设备所有者可调。用户重置应用偏好后仍然保持；目标包被卸载时回到系统默认，装回来自动恢复。自定义桌面要同时在锁定任务名单里。有磁盘读写，不在主线程调 | DPM 对应方法、`LOCK_TASK_FEATURE_HOME`；专用设备手册「Be the home app」 |
| 7 | 重启之后 | 开机自动回到锁定 | **官方文档没有写锁定状态本身是否跨重启保持。** 官方给的做法是：设成默认主屏（第 6 条），开机时系统自动拉起它，它再进入锁定（第 3 条）。安卓兼容性测试里有一条正是这么测的：设备所有者设名单 + `if_whitelisted` 的界面设为默认主屏，重启后断言处于锁定状态。安全模式下系统不会拉起第三方的桌面，所以要配 `no_safe_boot` | 专用设备手册「Be the home app」「Lock down the device」；CTS `LockTaskHostDrivenTest` |
| 8 | `setKeyguardDisabled` / `setStatusBarDisabled` | 去掉滑动解锁那一屏；锁定任务以外的时候禁用状态栏 | `setKeyguardDisabled`：平板已经设了密码 / 图案时无效并返回 `false`。`setStatusBarDisabled`：**在锁定任务模式下无效**，那时状态栏听第 5 条的；它管的是锁定任务以外的时间（比如开机到锁上之间） | DPM 对应方法 |
| 9 | `setApplicationHidden` / `setPackagesSuspended` | 把某个已装的 App 藏起来（数据保留）/ 挂起（打不开、通知不显示） | 设备所有者可调。挂起对设备管理员、当前桌面、安装器、包校验器、权限控制器等无效，返回值是没设成的包。**第一版不用**：锁定任务名单已经是白名单制，再逐个去藏名单外的包只会多出一份要维护的清单；它们的用处在锁定任务以外（比如不锁机的受管平板上藏掉应用商店），不在本期 | DPM 对应方法 |
| 10 | `addUserRestriction`、`setUserControlDisabledPackages`（安卓 11 起） | 挡住系统设置里的危险操作；不让用户对指定的包强行停止、清数据 | 见「用户限制」一节 | `UserManager` 各 `DISALLOW_*`；DPM `setUserControlDisabledPackages` |
| 11 | 从后台拉起界面 | 管家在定时同步里（后台）想把桌面页拉到前台 | 安卓 10 起后台不能随意启动界面。官方当前的说明页列出的豁免里**没有**设备所有者（12-05 逐条看过）；AOSP 主分支源码里有：调用方是设备所有者时放行（注释原文 `don't abort if the callingUid is the device owner`）。两处说法不一，厂商系统也可能不同，**要真机确认**（验证清单第 1、14 项顺带看）。设计上不依赖它 | 「Restrictions on starting activities from the background」；AOSP `BackgroundActivityStartController` |
| 12 | 管家自己开关 Wi-Fi / 蓝牙、加 Wi-Fi 网络 | 做法 C 才用得上 | `WifiManager.setWifiEnabled` / `addNetwork` / `enableNetwork`、`BluetoothAdapter.enable` / `disable` 对普通应用早已失效，文档的豁免名单里有设备所有者。扫描 Wi-Fi 要定位权限且定位开着。**蓝牙配对没有任何免确认的公开接口**，DPM 里也没有；`createBond()` 的确认由系统服务处理 | `WifiManager`、`BluetoothAdapter`、`BluetoothDevice.createBond()` 参考页 |

两条直接决定了设计：

- 第 3、7 条：桌面页用 `if_whitelisted` + 默认主屏，这是官方手册和兼容性测试走的路。桌面页的 `onResume` 里再补一个 `startLockTask()`，只为覆盖「桌面页已经开着、名单是后来才下发的」这一种情况。
- 第 1、4 条：退出不依赖桌面页还活着。清空名单，系统自己结束被锁的任务。

## 总体做法

### 结构

```
开机 / 按主屏键
      │
      ▼
管家「桌面页」KioskHomeActivity ── 一启动就进入锁定任务模式
      │  （默认主屏；页面上只有下面这些入口）
      ├─ 收银（大按钮；无人操作时自动进入）      → com.hbweb.posipad
      ├─ 远程协助                               → com.hbweb.rustdesk
      ├─ Wi-Fi / 蓝牙（等几个设置入口）          → 系统设置里的那一页
      ├─ 设备状态 / 立即同步                     → 管家状态页
      └─ 管理员解锁（长按，凭一次性应答码）
```

管家新增的东西（都在 `apps/device-agent-android/`）：

| 部件 | 做什么 |
|---|---|
| `kiosk/KioskHomeActivity` | 桌面页。清单里带 `HOME` 分类，**默认停用**（`android:enabled="false"`），锁机打开时管家才启用它并设为默认主屏；否则没锁机的平板按主屏键会弹「选择主屏幕应用」 |
| `kiosk/KioskController` | 把策略里的锁机要求套到本机：进入、退出、维护模式、自救。每一步单独容错，失败原因进心跳（与 `policy/BaselineApplier` 同一个写法） |
| `core/KioskPolicy` + `PolicyParser` 里的解析 | 不引用安卓类的判断逻辑：名单怎么算、读不懂时按什么处理。全部单元测试 |
| `core/UnlockCode` | 一次性应答码的生成与校验，纯 Kotlin，单元测试 |

桌面页只用系统自带控件，不联网、不做耗时操作，原因见「退出与救援」第 3 条：它一旦起不来，整台平板就没有主屏。

### 为什么桌面是管家而不是收银 App

总方案第 5 节原先写「把收银 App 设为默认桌面」。改成管家当桌面，理由：

1. **收银 App 起不来时不会锁死。** 收银 App 是 186 MB 的 React Native 应用，热更新、原生升级、本地数据都可能让它启动失败。它当桌面，启动失败就是整机循环崩溃；管家当桌面，店员看到的是桌面页，远程协助、Wi-Fi、解锁入口都还在。
2. **「设置入口」和「解锁入口」需要一个不属于收银 App 的地方放。** 这正是用户要的「指定 App 和设置」的那张清单。
3. **收银 App 不用重建原生包。** 当桌面要在它的清单里加 `HOME` 分类；自己调 `startLockTask()` 也要加原生函数。
4. **谁启动的锁机，谁才能停。** 官方指南写明 `stopLockTask()` 只对启动锁定任务的那个界面有效。由管家启动，退出逻辑就只在管家一处。

代价：管家多了一个页面，不再是「几乎不需要改」。所以桌面页要做到最小，并且有崩溃自救。

### 进入锁机的顺序

每轮同步（15 分钟一次、开机、状态页「立即同步」）算一次「应该是什么状态」，与现状不同才动。进入时按这个顺序，前一步不成功就停下并上报：

1. **前置检查**，任一不满足就不锁、记问题：管家是设备所有者；收银 App 已经装上；`no_safe_boot` 已经套用（安全模式下第三方应用包括管家都不运行，等于后门）；还在登记宽限期内的不锁（见「策略字段」的 `enrollGraceMinutes`）。
2. `setKeyguardDisabled(true)`：去掉滑动解锁那一屏。平板设了锁屏密码时这一步会失败——那就不锁并上报，因为官方提醒不要在锁屏状态下进入锁定任务。
3. `setLockTaskPackages`：写入名单。
4. `setLockTaskFeatures`：写入保留哪些系统界面。
5. 启用 `KioskHomeActivity` 组件，`addPersistentPreferredActivity` 把它设成默认主屏。
6. 拉起桌面页。它的清单属性是 `lockTaskMode="if_whitelisted"`，包在名单里时一启动就自动锁；`onResume` 里另有一个 `startLockTask()` 兜底。
7. 桌面页按策略自动打开收银 App。

第 6 步如果发生在后台（定时同步），能不能直接拉起页面取决于系统对「后台启动界面」的限制是否豁免设备所有者——AOSP 源码里有这条豁免，官方文档页没列，真机没验（见「用到的系统能力」第 11 条）。设计上不依赖它：拉不起来时，状态记为「等回到主屏」，下一次按主屏键或重启时锁上，心跳如实上报。

退出：清掉默认主屏 → 清空名单（系统随即结束被锁的任务，锁定任务模式退出，回到系统原来的桌面；不需要桌面页还活着）→ 停用桌面页组件 → 恢复锁屏设置。

### 开机之后

平板没有锁屏密码时，系统开机直接启动默认主屏，也就是桌面页，桌面页一起来就锁。这条路不等开机广播（联想实测开机广播要等约 55 秒）。断电重启、系统更新后的自动重启都走这条路。**未验证**，是验证清单第 2 项。

### 主屏键与自动回收银

默认保留主屏键：店员按主屏键回到桌面页，才够得着 Wi-Fi、蓝牙、远程协助。桌面页上 60 秒没人碰就自动回到收银 App；开机、收银 App 升级完成后也是先到桌面页再自动进收银。

不保留主屏键也行（策略里可选），那样店员彻底离不开收银 App，设置入口就要由收银 App 提供一个「打开设备管家」的按钮——要改收银 App。第一版不这么做。

## 白名单

### 常驻

| 包 | 为什么 |
|---|---|
| `com.hbweb.deviceagent` | 桌面页与状态页 |
| `com.hbweb.posipad` | 收银 App |
| `com.hbweb.rustdesk` | 远程协助。收银 App 会用显式意图打开它的主界面和 `HbSetupActivity`（`apps/pos-ipad/modules/hb-remote-assist/.../HBRemoteAssistModule.kt`） |

这三个正好是管家内置的受管应用名单（`core/ManagedPackages.kt`），锁机时固定加入，不由策略决定。

### 收银 App 会调起的外部界面

逐项核对了 `apps/pos-ipad`（12-05）。「同任务」「新任务」的区别见「用到的系统能力」第 2 条：名单外的包开**新任务**一定被拦；在名单内 App 的**同一个任务**里打开，默认放行。

| 场景 | 调起的是什么 | 怎么启动的 | 锁机下预计 | 处理 |
|---|---|---|---|---|
| Zeller 刷卡、登录、配对终端 | 收银 App 内的 WebView（`@zeller-public/payments-sdk-react-native`，加载 `https://sdk.myzeller.com`），没有独立 App | 本包内 | 不受影响 | 验证清单第 8 项 |
| Linkly、Square | 走自家后端 | 本包内 | 不受影响 | — |
| HDMI 客显 | `android.app.Presentation`，挂在收银 App 当前页面的窗口上（`modules/hb-external-display`），不是独立界面 | 本包内 | 预计不受影响 | 验证清单第 7 项 |
| 相机扫码 | `expo-camera` 的 `CameraView` | 本包内 | 不受影响 | — |
| 运行时权限框（蓝牙、相机） | `com.google.android.permissioncontroller` | 同任务 | 预计能弹；而且管家已经按策略预先授好 | — |
| 蓝牙打印机、扫码枪（BLE） | 收银 App 自己扫描、直接连，不配对 | 本包内 | 不受影响 | 验证清单第 4、9 项 |
| 蓝牙打印机、扫码枪（经典蓝牙 SPP）、键盘模式（HID）扫码枪的**首次配对** | 系统蓝牙设置：`Linking.sendIntent("android.settings.BLUETOOTH_SETTINGS")`（`settings-screen.tsx:5508`、`spp-scanner-settings.tsx:404`） | **新任务** | 系统设置不在名单里就**打不开** | 入口改到管家桌面页的「蓝牙」；收银 App 的按钮改成提示（见「需要配合的改动」） |
| 缺蓝牙权限 / 蓝牙没开时的「去设置」 | `Linking.openSettings()`（`ble-scanner-settings.tsx:219`、`:695`，`settings-screen.tsx:4016`） | 新任务 | 同上，打不开 | 权限由管家预授；蓝牙开关在桌面页入口里 |
| USB 打印机 / 钱箱首次授权 | 系统 USB 授权框（`UsbManager.requestPermission`，`HbPrinterModule.kt:937`）；清单里另有 `USB_DEVICE_ATTACHED` + 打印机类设备过滤，勾「始终」后不再弹 | 系统以新任务启动 | **未核实**，可能弹不出来 | 验证清单第 9 项。弹不出来就在锁机前、或维护模式里授一次 |
| 远程协助向导：无障碍设置、RustDesk 应用信息页 | `Settings.ACTION_ACCESSIBILITY_SETTINGS`、`ACTION_APPLICATION_DETAILS_SETTINGS`（`HBRemoteAssistModule.kt:179`、`:193`） | 新任务 | 打不开 | 这些是开通时做一次的步骤，**在锁机之前做完**；之后要重做就进维护模式 |
| 远程协助：RustDesk 弹的悬浮窗设置页、电池优化框 | 系统设置，由 RustDesk 的 `HbSetupActivity` 发起 | 未核实 | 未核实 | 同上 |
| 远程协助：录屏授权框 | 系统界面 | 由 RustDesk 发起 | 模拟器实测能弹 | 真机验证清单第 10 项 |
| 收银 App 自己下载安装新版（`hb-app-installer`）、自己装 RustDesk | 系统安装器、「安装未知应用」设置页 | 新任务 | 打不开 | 受管平板上本来就该由管家静默安装（总方案第 4 节）。受管时收银 App 已经收起 RustDesk 的「下载并安装」；自己的「发现新版本」提示还没改（管家 README「这一版没有做的」） |
| 分享面板：网络检测报告、同步历史导出、更新诊断导出 | 系统分享面板和目标 App | 新任务 | 打不开，按钮点了没反应 | 锁机时隐藏这几个按钮或改成 App 内上传；不影响收银 |
| WebView 里的 `tel:`、`mailto:` 等链接（供应商助手、订货页、Zeller 页） | 交给系统找 App 打开 | 新任务 | 打不开 | 可以接受 |
| 系统软键盘 | 输入法是窗口不是界面 | — | 预计不受影响 | 验证清单第 13 项 |

### 维护名单（只在维护模式期间临时加入）

| 包 | 为什么 |
|---|---|
| `com.android.settings` | 完整的系统设置：蓝牙配对框、无障碍、悬浮窗、应用信息 |
| 系统安装器、Play 商店、谷歌服务 | Play 保护机制拦安装时的弹框在它们里面；不临时放行就点不到「仍要安装」。具体包名以真机上弹框的归属为准（未核实） |

### 额外放行

策略里留一个 `extraPackages`，给真机验证中发现的厂商专有包用（比如三星把某一页设置放在别的包里）。它只影响「能显示哪些已装的包」，装包仍然只认管家内置的三个。管家内置一份拒绝名单：应用商店、系统安装器、浏览器不能通过这一项常驻放行。

## 允许打开设置怎么做

三种做法：

| | A. 整包放行系统设置 + 限制项 | B. 桌面页入口（推荐） | C. 管家自己做 Wi-Fi / 蓝牙页面 |
|---|---|---|---|
| 做法 | `com.android.settings` 进常驻名单，桌面页放一个「设置」图标；靠用户限制挡危险项 | 系统设置**不进**常驻名单。桌面页的「Wi-Fi」「蓝牙」按钮在管家自己的任务里打开那一页设置（同任务，不开新任务） | 管家用 `WifiManager`、蓝牙接口自己画页面 |
| 店员能到哪 | 系统设置里**所有**页面，除了被限制项挡掉的 | 设计上只到那一页；实际上那一页里还能点到设置包内的别的页（见漏洞） | 只有管家画的那几项 |
| 蓝牙新配对的确认框 | 能弹（设置包在名单里） | **可能弹不出来**（配对框由设置包另开新任务，未核实） | 同 B，配对框仍然是设置包的 |
| 收银 App 里现有的「去系统设置」按钮 | 继续能用 | 失效，要改成提示 | 失效 |
| 管家要多申报的权限 | 无 | 无 | 定位、蓝牙扫描与连接、改 Wi-Fi 状态。与「权限申报保持最小」冲突，增加被 Play 保护机制 / DPC 白名单盯上的可能 |
| 工作量 | 最小 | 小 | 大，而且两个品牌都要适配 |

**各自的漏洞**

A（整包放行）：
- 设置包内的页面全部可达。靠限制项能挡的：恢复出厂、安全模式、加用户、改账号、清收银 App 数据 / 强行停止、未知来源、重置网络、改时间。**挡不住的**：改语言与字体、开 TalkBack 之类的无障碍功能、关掉 RustDesk 的无障碍开关、**给平板设锁屏密码**（设了以后每次开机都要输密码才进得了系统，桌面页也要等解锁后才起得来）。
- 收银 App 的「去设置」按钮是以新任务打开设置的，平板上会带出左侧完整菜单（未核实，见 B 的第二条）。
- 开发者选项连点版本号就能打开；一期策略明确不允许关调试功能（保留 adb 救急）。
- 厂商在设置里加的入口（三星账号、联想服务等）可能通到名单外的包（会被拦）或设置包内的网页视图（拦不住）。

B（桌面页入口）：
- **依赖「同任务里打开名单外界面默认放行」这条规则**。官方指南写了这条规则（「用到的系统能力」第 2 条），但三星、联想的设置页会不会自己另开新任务（那就被拦，页面打不开）**未验证**。
- 安卓 12L 起，平板上的系统设置是左右两栏。以新任务打开某一页时会带出左侧完整菜单；在别人的任务里打开时按 AOSP 源码应当只显示那一页（凭源码印象，未核实，厂商可能改过）。如果真机上带出了左侧菜单，B 就退化成 A。
- 即使只显示一页，页面里的搜索、返回上级、「更多设置」仍可能走到设置包内别的页。所以 **B 也要配限制项**，只是暴露面小得多。
- 蓝牙配对确认框、Wi-Fi 的登录门户页（`com.android.captiveportallogin`）是另开新任务的，可能弹不出来。免确认的配对（多数 BLE 设备、部分键盘模式扫码枪）不受影响；已配对设备的自动重连不经过任何界面，不受影响。

C：不推荐。权限申报变多，而且蓝牙配对框的问题一样存在。

**推荐 B，配一个「维护模式」兜底**：

- 日常：桌面页的「Wi-Fi」「蓝牙」入口够用（换网、开关蓝牙、重连、免确认的配对）。
- 入口做不了的事（要确认框的蓝牙配对、重开无障碍、USB 授权、Play 保护机制的弹框）：进维护模式，临时放行完整的系统设置，到点自动收回。维护模式要总部给一次性应答码，等于每次都有人知情。
- 真机验证第 4、6 项如果表明 B 在联想或三星上走不通（设置页打不开，或者带出了完整菜单），就改用 A，策略里是同一个字段换个取值，管家不用重新发版。

为什么不直接选 A：用户要的是「只能打开指定 App 和**必要的**设置」。A 等于把整个系统设置交给店员，挡不住的那几项（尤其是设锁屏密码、关 RustDesk 无障碍）都会变成要总部远程处理的工单，而远程协助本身又依赖其中一项。

## 用户限制

一期管家只接受三条（`PolicyParser.SUPPORTED_RESTRICTIONS`）。锁机需要再放开几条，仍然是「管家内置可接受的名单，策略在名单内勾选」。

名字就是安卓的限制键，出处是 `UserManager` 参考页的同名常量。

| 限制键 | 加入的安卓版本 | 挡住什么 | 建议 |
|---|---|---|---|
| `no_safe_boot` | 6 | 重启进安全模式（安全模式下第三方应用不运行，管家和桌面页都不在） | 已支持。**打开锁机时必选**，保存时校验 |
| `no_factory_reset` | 5 | 在设置里恢复出厂（恢复模式里用按键恢复出厂挡不住） | 已支持。锁机门店建议开 |
| `no_add_user` | 5 | 添加用户 | 已支持。建议开 |
| `no_control_apps` | 5 | 在设置里卸载、停用、强行停止、清缓存、**清数据** | **新增**。只要系统设置够得着（做法 A，或维护模式期间）就该开：清掉收银 App 的数据等于丢收银机注册和没同步的单据。它会不会连管家自己对 RustDesk 的「先卸再装」一起挡，没有核实，上线前在联想上确认 |
| `no_modify_accounts` | 4.3 | 增删账号 | **新增**。防止有人登录谷歌账号——登录后恢复出厂会被账号锁，Play 保护机制的行为也可能变（总方案里「有账号时是否不同」至今没有结论） |
| `no_install_unknown_sources` | 4.3 | 用户打开「安装未知应用」 | **新增**。官方文档没有明说它是否影响设备所有者自己的静默安装；按 AOSP 源码不影响（会影响的是另一条 `no_install_apps`，那条不能开）。上线前在联想上确认一次 |
| `no_config_date_time` | 9 | 在设置里改日期、时间、时区 | **新增**。小票和交易时间依赖平板时钟 |
| `no_network_reset` | 6 | 在设置里重置网络设置 | **新增** |
| `no_usb_file_transfer` | 4.3 | USB 传文件 | 新增，可选 |

**不提供**（管家解析时拒收，和现在对 `no_debugging_features` 的处理一样）：

| 限制键 | 为什么不给 |
|---|---|
| `no_config_wifi`、`no_change_wifi_state`、`no_add_wifi_config` | 店员要能自己换 Wi-Fi |
| `no_config_bluetooth`、`no_bluetooth` | 店员要能自己配扫码枪、开关蓝牙 |
| `no_adjust_volume` | 按文档，设了以后**整机静音**，收银的按键声和提示音都没了 |
| `no_create_windows` | 会挡掉悬浮窗和提示条，公司版 RustDesk 的悬浮窗在内 |
| `no_install_apps` | 文档写明连设备所有者的安装也一起挡 |
| `no_debugging_features` | 一期的决定不变：保留 adb 作为救急手段。见「需要拍板的选择」第 5 条 |

另外，锁机打开时管家对收银 App 和公司版 RustDesk 调 `setUserControlDisabledPackages`：用户在任何地方都不能对这两个包强行停止或清数据。它按包生效，比 `no_control_apps` 窄，两者一起用。

## 策略字段

风格与现有字段一致：总部保存的是「要什么」（`DeviceAgentPolicyDocument`），下发时由服务端按平板所在门店算成「这台平板该怎样」（`DeviceAgentWirePolicy`）；范围必须明确选出来，名单留空不代表全部（同 `DeviceAgentSelfUpdatePolicy`）。

### 总部保存的策略：`DeviceAgentPolicyDocument.Kiosk`

```json
"kiosk": {
  "enabled": false,
  "allStores": false,
  "storeCodes": [],
  "settingsAccess": "shortcuts",
  "settingsShortcuts": ["wifi", "bluetooth"],
  "systemUi": ["systemInfo", "home", "powerMenu"],
  "autoLaunchCashier": true,
  "enrollGraceMinutes": 120,
  "extraPackages": [],
  "maintenancePackages": ["com.android.settings"]
}
```

| 字段 | 含义 | 默认 |
|---|---|---|
| `enabled` | 总开关 | **`false`**。旧策略正文里没有这一节，按不启用处理 |
| `allStores` / `storeCodes` | 对哪些门店生效。`allStores` 为 `false` 时只对名单里的门店生效 | `false` / 空 |
| `settingsAccess` | `none`：不给任何设置入口；`shortcuts`：桌面页入口（做法 B）；`full`：整包放行系统设置（做法 A） | `shortcuts` |
| `settingsShortcuts` | `shortcuts` 模式下桌面页显示哪些入口。取值固定：`wifi`、`bluetooth`、`display`、`sound` | `wifi`、`bluetooth` |
| `systemUi` | 锁机时保留哪些系统界面。取值固定：`systemInfo`（状态栏上的时间、电量、信号，只读）、`home`（主屏键）、`overview`（最近任务）、`notifications`（通知与下拉栏）、`powerMenu`（长按电源键的菜单） | `systemInfo`、`home`、`powerMenu` |
| `autoLaunchCashier` | 桌面页无人操作时自动进收银 | `true` |
| `enrollGraceMinutes` | 新登记的平板在这段时间内不锁，留给开通向导里要进系统设置的步骤（无障碍、悬浮窗） | 120 |
| `extraPackages` | 额外常驻放行的包名 | 空 |
| `maintenancePackages` | 维护模式期间临时放行的包名（「白名单」一节的维护名单）。放在策略里而不是写死在管家里，是因为 Play 保护机制弹框归属的包名要真机上才能确定，不想为了改一个包名再发一版不能回退的管家 | `com.android.settings` |

保存时的校验（`DeviceAgentService.NormalizeDocumentAsync`，失败回 `DEVICE_AGENT_POLICY_INVALID` 并带中文原因）：

1. `enabled` 且 `allStores` 为假且 `storeCodes` 为空 → 拒绝：「启用锁机时要选门店，或明确选择全部门店」。
2. `storeCodes` 最多 200 家（`MaxPilotStores`），逐个核对门店存在并规范成库里的写法（`CanonicalizeStoreCodesAsync`）。
3. `enabled` 时收银 App 管理必须已启用（`cashier.enabled`）：锁机后只有管家能装收银 App。
4. `enabled` 时 `restrictions` 必须含 `no_safe_boot`。
5. `settingsAccess` 只能是三个取值之一；`shortcuts` 时 `settingsShortcuts` 至少一项，且都在固定取值内。
6. `systemUi` 都在固定取值内；`overview`、`notifications` 要求同时有 `home`（系统接口本身的要求，不满足会抛异常）；`settingsAccess` 不是 `none` 时要求有 `home`（否则到不了桌面页）。
7. `enrollGraceMinutes` 在 0 到 1440 之间。
8. `extraPackages` 最多 16 个，形状是合法包名，不能是三个受管包，不能是 `com.android.settings`（要放行它请用 `settingsAccess: "full"`），不能在拒绝名单里。
9. `maintenancePackages` 最多 8 个，形状是合法包名，不能是三个受管包。
10. `enabled` 为假时各字段照样校验、原样保留（方便先配好名单再开），只是不下发。

### 下发给管家的策略：`DeviceAgentWirePolicy.Kiosk`

```json
"kiosk": {
  "enabled": true,
  "notBeforeMs": 0,
  "settingsAccess": "shortcuts",
  "settingsShortcuts": ["wifi", "bluetooth"],
  "systemUi": ["systemInfo", "home", "powerMenu"],
  "autoLaunchCashier": true,
  "extraPackages": [],
  "maintenancePackages": ["com.android.settings"]
}
```

- 不在范围内的平板收到 `"kiosk": { "enabled": false }`。范围判断与 `IsAgentUpdateInScope` 同一个写法。
- `notBeforeMs`：服务端用登记时间（`EnrolledAtUtc`）加 `enrollGraceMinutes` 算出来；在此之前管家不锁，状态报「登记宽限期内」。已过或不适用为 0。
- 名单里的三个受管包不下发，管家自己加。

管家的解析规则（`PolicyParser`，与现有的「单项有问题只忽略那一项并上报」一致）：

| 情况 | 处理 |
|---|---|
| 没有 `kiosk`，或 `enabled` 不是 `true` | 不锁；已经锁着的按退出顺序解开 |
| `settingsAccess` 读不懂 | 按 `shortcuts` + `wifi`、`bluetooth` 处理并上报 |
| `systemUi` / `settingsShortcuts` / `extraPackages` 里有不认识或不合规的项 | 忽略那一项并上报 |
| 前置检查不过（收银 App 没装上、`no_safe_boot` 没套用、不是设备所有者） | 不锁并上报 |
| 这一轮取不到新策略 | 照上一份维持现状（已锁的继续锁）。与现有的「断网不松基线」一致 |

方向上的取舍：升级时间段读不懂时按「永远不升级」处理，因为错升级的代价大。锁机相反——**读不懂总开关时不锁**，因为错锁的代价（店里收不了银、够不着设置）比漏锁大。

旧版管家（不认识这些字段）收到 `enabled: true` 会按现在的占位逻辑报「这一版管家还不支持锁机，已忽略」，Web 上显示为需处理。这正好当作「这台平板的管家还没升级」的提示，不需要服务端再按管家版本过滤。

### 管家上报：心跳里加 `kiosk`

```json
"kiosk": {
  "desired": true,
  "state": "LOCKED",
  "lockTaskMode": "LOCKED",
  "homeIsAgent": true,
  "settingsAccess": "shortcuts",
  "packages": ["com.hbweb.deviceagent", "com.hbweb.posipad", "com.hbweb.rustdesk"],
  "maintenanceUntilMs": 0,
  "lastChange": { "atMs": 0, "reason": "POLICY" },
  "detail": null
}
```

`state` 的取值：

| 值 | 含义 | Web 上算不算「需处理」 |
|---|---|---|
| `OFF` | 策略没要求锁，也没锁 | 否 |
| `LOCKED` | 按策略锁着 | 否 |
| `GRACE` | 策略要求锁，还在登记宽限期内 | 否 |
| `PENDING_HOME` | 已经准备好，等下一次回到主屏或重启时锁上 | 超过 24 小时算 |
| `MAINTENANCE` | 维护模式中，`maintenanceUntilMs` 是到期时间 | 否（到期后仍是这个状态才算） |
| `SUSPENDED` | 店里凭应答码解除了，等下一次成功同步后按策略恢复 | 是 |
| `SELF_RELEASED` | 桌面页连续崩溃，管家自动解除了 | 是 |
| `BLOCKED` | 策略要求锁，前置检查不过，`detail` 写原因 | 是 |
| `FAILED` | 调系统接口失败，`detail` 写原因 | 是 |

- `lockTaskMode` 是系统自己报的状态（`ActivityManager.getLockTaskModeState()`），与 `state` 分开报，对不上时以它为准排查。
- `lastChange.reason`：`POLICY`、`UNLOCK_CODE`、`MAINTENANCE_EXPIRED`、`SELF_RELEASE`、`UNAUTHORIZED`、`BOOT`。
- 心跳原文整段存在 `DeviceAgentDevice.LastHeartbeat`，不用改表。心跳正文上限 32 KB，这一节很小。

### 生成应答码的接口

`POST /api/device-agent/admin/devices/{deviceId}/kiosk-unlock-code`（路径前缀跟现有的 `DeviceAgentAdminController` 走），权限用现有的 `Permissions.DeviceRegistration.Manage`。请求 `{ challenge, action }`，`action` 是 `maintenance15` / `maintenance60` / `maintenance240` / `suspend`；返回 `{ code }`。服务端不落库，日志记操作人、设备、动作（与现有的吊销、保存策略同一种记法）。算法见「退出与救援」。

### Web 策略页

`PolicyPanel.tsx` 加一张卡片「锁机」，放在「设备管家自身」之后：

| 控件 | 对应字段 | 说明 |
|---|---|---|
| 开关「把平板锁成只能用收银」 | `kiosk.enabled` | 默认关 |
| 门店多选 + 开关「全部受管平板都锁」 | `storeCodes` / `allStores` | 与「设备管家自身」卡片同一种交互：选了全部就禁用门店多选 |
| 单选「系统设置」：不提供 / 桌面页入口（推荐） / 完整的系统设置 | `settingsAccess` | 选「完整的系统设置」时在下面用警示色列出挡不住的几项 |
| 多选「桌面页入口」 | `settingsShortcuts` | 只在「桌面页入口」时显示 |
| 多选「保留的系统界面」 | `systemUi` | 每项一句说明；勾「最近任务」「通知」时自动带上「主屏键」 |
| 开关「无人操作时自动回到收银」 | `autoLaunchCashier` | |
| 数字「新登记后多久开始锁（分钟）」 | `enrollGraceMinutes` | |
| 标签输入「额外放行的包名」 | `extraPackages` | 折叠在「高级」里 |

- 「使用限制」卡片增加本文「用户限制」一节里新放开的几条；打开锁机时如果没勾 `no_safe_boot`，保存前在对应位置报错（前端 `validateDeviceAgentPolicyDocument` 与后端各校验一遍，同现有做法）。
- 保存确认框：范围变大（新增门店、或打开「全部」）时，把新增的门店列出来，并写明「这些门店的平板会在 15 分钟内锁上；店里要解开需要向总部要应答码」。
- 设备列表加一列「锁机」，显示上表的状态；详情抽屉显示完整的 `kiosk` 一节，并有一个「生成应答码」按钮：输入平板上显示的口令、选动作，得到应答码。
- 吊销设备的确认框加一句：这台平板如果正锁着，吊销后管家会自动解除锁机（见「退出与救援」第 4 条）。
- 文案放在同目录的 `deviceAgentMessages.zh.json` / `.en.json`，逻辑与测试放 `logic.ts` / `logic.test.ts`，类型放 `types/deviceAgent`。

## 退出与救援

| 场景 | 怎么解 | 生效时间 | 依赖 |
|---|---|---|---|
| 1. 平板在线，总部要解 | Web 策略页把门店移出范围或关掉开关 | 下一轮同步，最长 15 分钟；店员在桌面页点「立即同步」则马上 | 平板能连上主后台 |
| 2. 平板离线，或等不了 15 分钟 | 店员在桌面页长按「管理员解锁」，把屏幕上的口令报给总部；总部在 Web 上生成应答码；店员输入 | 立即 | 能打通电话；总部的人能登录 Web。**平板不需要联网** |
| 3. 桌面页自己坏了 | 管家自动解除 | 连续崩溃 3 次后 | 无 |
| 4. 这台平板被总部吊销了 | 管家自动解除 | 连续几轮同步都被拒之后 | 平板在线 |
| 5. 以上都不行 | adb（调试包可直接撤销设备所有者；正式包要平板上已经开过并授权过 USB 调试）；再不行就在恢复模式里恢复出厂 | — | 恢复出厂会丢掉收银 App 没同步的单据 |

### 2. 一次性应答码

- 桌面页长按入口后显示一串 8 位口令（字母表与开通码相同，去掉 `0`、`1`、`I`、`O`），10 分钟内有效，用一次就换。
- 应答码 = `HMAC-SHA256(本机凭据的 SHA-256, "hb-kiosk-unlock:v1:" + 口令 + ":" + 动作)` 取前 8 位十进制数字。总部库里存的正是本机凭据的 SHA-256（`DeviceAgentDevice.KeyHash`），管家手里有凭据原文、自己能算出同一个值，所以**两边不用新增任何密钥，也不用联网**。哈希的算法以服务端的 `MobileDeviceCredentialCodec.HashCredentialToHex` 为准（凭据按 UTF-8 取字节后做 SHA-256）。
- 动作四选一，编进应答码里（店员改不了）：
  - 维护模式 15 分钟 / 1 小时 / 4 小时：**锁不退**，临时把「维护名单」加进白名单，桌面页多出「系统设置」入口；到点自动收回，届时还开着的设置页会被系统结束（「用到的系统能力」第 1 条）。
  - 解除：完全退出锁机，直到下一次成功同步后按总部策略恢复。给「平板离线、又必须用名单外的东西」的情况用。
- 连输错 5 次后冷却 10 分钟。
- 为什么不用固定的管理员口令：固定口令在店里传开只是时间问题，换一次要改策略并通知所有门店；应答码每次都要总部的人经手，Web 上留有谁在什么时候给哪台平板开过的记录。代价是总部没人接电话时店里解不开——所以第 5 条的最后手段要写进门店手册。

### 3. 桌面页崩溃自救

桌面页是默认主屏，它起不来，系统会反复重启它，平板就废了。做法：桌面页在进程里记「最近 5 分钟崩溃了几次」（未捕获异常处理器里写一个本地计数）；管家进程每次启动先看这个计数，达到 3 次就在显示任何界面之前**本机解除锁机**（清名单、清默认主屏、停用桌面页组件），状态报 `SELF_RELEASED`，直到策略版本变化才再试。

收银 App 崩溃不需要自救：它不是桌面，崩了回到桌面页。

### 4. 被吊销

现在的管家在凭据被拒（401）时维持上一份策略。锁机后这会变成「总部已经不管这台平板，它却永远锁着」。所以：连续 4 轮（约 1 小时）取策略都是 `DEVICE_AGENT_UNAUTHORIZED` → 管家解除锁机，其余基线不动，状态页写明原因。HTTPS 下门店网络伪造不出这个响应。Web 上吊销一台锁着的平板时给出提示；应答码在吊销后仍然能生成（那一行和 `KeyHash` 都还在）。

### 调试包

试验平板上的调试包带 `testOnly`，随时可以 `adb shell dpm remove-active-admin com.hbweb.deviceagent/.AdminReceiver`，锁机随之消失。所以**所有真机验证都先用调试包做**。

## 与升级怎么共存

| 事情 | 锁机下的行为 | 要注意的 |
|---|---|---|
| 管家静默升级收银 App | 覆盖安装会结束收银进程，店员回到桌面页；安装成功后桌面页自动重新打开收银 | 升级时间段照旧生效。**未验证**（验证清单第 11 项） |
| 被 Play 保护机制拦 | 弹框属于 Play 商店 / 谷歌服务，以新任务启动，**锁机下显示不出来**；安装会话挂到超时（180 秒），记 `TIMED_OUT`，按现有规则退避（1 小时起翻倍） | 管家已经把这当正常结果处理，不会死循环。但没人能点「仍要安装」，所以**对锁机门店只下发 Play 保护机制已经认识的包**：新版本先在没锁机的测试平板上静默装成功，再对锁机门店放量。确实要点的时候进维护模式，再点桌面页的「立即同步」 |
| 管家升级自己 | 管家进程被结束，桌面页所在的任务随之消失；升级完成后管家收到 `MY_PACKAGE_REPLACED`，重新套用锁机 | 中间这几秒锁机是否保持、默认主屏的设定在升级后是否还在，**未验证**（第 12 项）。锁机门店的管家升级排在未锁机门店之后 |
| 系统更新窗口 | 系统在窗口内自己重启，重启后走「开机之后」那条路 | 未验证 |
| 收银 App 的 JS 热更新 | 进程内重载，不离开收银 App | 不受影响 |
| 收银 App 自己的「发现新版本」提示 | 点了以后调系统安装器，打不开 | 受管平板上这个提示本来就该改（总方案第 4 节，尚未做） |

## 需要配合的改动

**收银 App**（第一版只有纯 JS，可走热更新，不需要重建原生包）：

- 受管（`managedByDeviceAgent`）时，「去系统蓝牙设置配对」「去设置」这几个按钮改成提示：「按主屏键回到设备管家桌面，点『蓝牙』」。涉及 `settings-screen.tsx`、`spp-scanner-settings.tsx`、`ble-scanner-settings.tsx`。按钮本身在锁机下只是点了没反应，不改也不会出错，但店员会以为坏了。
- 受管时隐藏三个导出 / 分享按钮（网络检测、同步历史、更新诊断），或改成 App 内上传。

**以后可以做的**（需要重建原生包，PR 标题按规范注明；不在第一版）：

- 原生层暴露 `getLockTaskModeState()`，让收银 App 知道「现在真的锁着」而不只是「受管」。
- 主管码临时解锁：收银 App 里用现有的 `OperationAuthorizationService` 走一次主管授权，通过后经本机接口（`CashierLinkProvider` 加一个方法）请管家进维护模式。比应答码方便，但要求收银 App 能正常运行，所以只能是补充，不能替代应答码。

**公司版 RustDesk**：不需要改。它的一键设置（`HbSetupActivity`）里要跳系统设置的步骤，在锁机之前或维护模式里做。

**开通流程**：新平板开通后，店员走完远程协助向导（无障碍、悬浮窗、录屏授权）、收银 App 注册完，才到锁机时间。`enrollGraceMinutes` 默认给 2 小时；不够就在 Web 上临时把门店移出范围，或者用维护模式。

## 真机验证清单

**下面每一项都还没有验证。** 顺序按风险排：越靠前，不通过时对方案的影响越大。全部先在联想 Idea Tab Pro（序列号 HA2PLL59，测试门店 1042）上用调试包经 adb 开通来做；三星 Tab S10+ 在联想通过之后做同一遍（用哪台三星要先定，见「需要拍板的选择」）。门店在用的平板不碰。

每项记录：系统版本、管家版本、策略内容、现象、`adb shell dumpsys activity activities | grep -i locktask` 的输出。

| # | 验什么 | 怎么验 | 通过标准 | 不通过怎么办 |
|---|---|---|---|---|
| 1 | 基本锁定与退出 | 下发锁机策略；试主屏键、最近任务、下拉通知栏、长按电源、从收银 App 里点各个会跳出去的按钮；再从策略里关掉 | 只到得了桌面页上的入口；名单外的界面一个都打不开；关掉后 15 分钟内恢复成普通平板，原来的桌面回来 | 这是地基，不通过就不往下做 |
| 2 | 重启后自动回到锁机 | 正常重启、长按电源强制关机再开、拔电到没电再充、管家调 `reboot()` | 每次开机不经任何操作直接到桌面页并已锁定，随后自动进收银；开机过程中下拉不出通知栏、进不了设置 | 有空窗期：加 `setStatusBarDisabled`，或把「开机到锁上」之间能做的事列出来评估 |
| 3 | 不会把自己锁死 | 人为让桌面页一启动就崩（调试开关）；卸载收银 App 后重启；在 Web 上吊销这台平板 | 桌面页崩 3 次后回到系统桌面并上报；没有收银 App 时停在桌面页、其余入口可用；吊销后约 1 小时自动解除 | 不通过不上门店 |
| 4 | 蓝牙扫码枪 | 分三种枪（BLE、经典蓝牙 SPP、键盘模式 HID），各做：已配对的开机后自动重连；关开蓝牙后重连；删掉配对后**重新配对**。在「桌面页入口」「维护模式」「整包放行」三种状态下各做一遍 | 重连在任何状态下都成功；新配对至少在维护模式下成功。记录桌面页入口状态下配对框弹不弹 | 桌面页入口下配不了：门店手册写「配新枪要向总部要应答码」，或改用整包放行 |
| 5 | Wi-Fi | 从桌面页入口换到另一个网络、输密码、忘记网络、连一个要网页登录的网络 | 换网成功；网页登录的情况记录现象 | 换不了网：改整包放行，或在维护模式里做 |
| 6 | 桌面页入口到底能走到哪 | 从「Wi-Fi」「蓝牙」入口进去后，试返回、搜索、页面里所有能点的东西；看有没有带出左侧完整菜单 | 到不了应用管理、账号、恢复出厂、开发者选项 | 带出了完整菜单：等同整包放行，按 A 的限制项配 |
| 7 | HDMI 客显 | 锁机状态下插拔 HDMI；开机前就插着；三星上看 DeX 会不会自己启动 | 客显画面正常，插拔后恢复；DeX 不出现或出现后不影响锁定 | DeX 抢屏：查能不能用标准接口关；不能就写进三星的限制 |
| 8 | Zeller 刷卡 | 锁机状态下登录 Zeller、选终端、完成一笔测试交易、退款 | 全程在收银 App 内完成，没有界面被拦 | 记录被拦的包名，评估加进 `extraPackages` |
| 9 | 打印与钱箱 | BLE、SPP、USB 三种打印机各打一张、弹一次钱箱；USB 打印机拔掉重插；清掉 USB 授权后重新授权 | 已授权 / 已配对的设备都正常；记录 USB 授权框在锁机下弹不弹 | 弹不出来：USB 授权放在锁机前或维护模式里做 |
| 10 | RustDesk 远程协助 | 重启后启动服务、点录屏授权；总部连入后操作收银 App、回桌面页、进设置入口；确认无障碍开关没被关 | 能看能点；录屏授权框能弹能点 | 授权框弹不出来：把它所在的包加进名单再试 |
| 11 | 收银 App 静默升级 | 锁机状态下由管家从一个已认识的旧版本升到另一个已认识的版本；带升级时间段再做一次；再用一个 Play 保护机制不认识的新包做一次 | 前两次：升级成功，店员不用操作就回到收银。第三次：没有界面弹出，约 3 分钟后记超时并进入退避，已装版本不动；进维护模式后点「立即同步」能看到并点掉弹框 | 维护模式下也点不到：确认弹框属于哪个包，加进维护名单 |
| 12 | 管家升级自己 | 锁机状态下让管家从版本 N 升到 N+1（**调试包带 `testOnly`，设备所有者能不能用安装会话装它还没试过**，可能要用正式签名的试验包） | 升级后仍是默认主屏、仍锁着；中间即使短暂解开也会在几秒内恢复 | 记录空窗有多长、期间能做什么；锁机门店的管家升级放在闭店后 |
| 13 | 输入与权限 | 软键盘在收银 App 各输入框里弹出；接着扫码枪时的表现；撤掉一个权限后看权限框；相机扫码 | 与不锁机时一致 | 记录差异 |
| 14 | 应答码与维护模式 | 断网状态下取口令、生成应答码、进 15 分钟维护模式；到点；输错 5 次；「解除」后联网 | 维护期间完整设置可用，到点自动收回且设置页被关；冷却生效；解除后联网一轮同步即重新锁上 | 到点收不回：记录设置页所在的任务有没有被系统结束；备选是到点后由管家把桌面页拉回前台（依赖「用到的系统能力」第 11 条） |
| 15 | 电源与安全模式 | 长按电源关机、重启；按进安全模式的组合键 | 能关机重启；进不了安全模式 | 进得了安全模式：不上门店 |
| 16 | 厂商特有的入口 | 三星：侧键、Edge 面板、任务栏、S Pen 悬浮菜单、双击电源键；联想：任务栏、分屏手势、生产力模式 | 都到不了名单外的界面 | 逐项记录，找对应的关闭办法 |

## 分步上线与回退

| 步 | 做什么 | 回退 |
|---|---|---|
| 0 | **真机验证**：先写一个只含锁机接口调用的最小试验（或管家调试包里的调试入口），在联想上跑完验证清单第 1–7、15 项，确认「桌面页入口」走不走得通 | 调试包随时 `dpm remove-active-admin` |
| 1 | 定下「需要拍板的选择」 | — |
| 2 | 管家新版：锁机、自救、应答码、心跳上报，全部单元测试；调试包在联想上跑完整张验证清单 | 代码没合入前无影响 |
| 3 | 主后台 + Web：策略字段、校验、应答码接口、策略页卡片、列表状态。**不含数据库迁移**。上线后默认关，线上行为不变 | 回滚主后台与 Web 到上一版；库里的策略正文多出的 `kiosk` 一节，旧版服务端读的时候会忽略 |
| 4 | 收银 App 的纯 JS 文案调整，随下一次热更新 | 热更新回滚 |
| 5 | 管家正式包放量（管家自升级，按门店）：先 1042 | **管家不能降级**。所以锁机代码默认全关，出问题在策略里关掉，不靠回退管家 |
| 6 | 1042 的测试平板打开锁机，用一周，期间故意做：断网、断电、换 Wi-Fi、配枪、升级收银 App | 策略里把 1042 移出范围 |
| 7 | 三星补做整张验证清单 | 同上 |
| 8 | 第一家真实门店：选离总部近、当天有人能到场的；闭店后打开，第二天开店时有人在场；门店手册先发下去（怎么要应答码、最后手段是什么） | 策略里移出该门店，15 分钟内解开；离线就用应答码 |
| 9 | 逐店放量，每批之间至少隔两个营业日 | 同上 |

任何一步发现「解不开」的情况，停止放量，先补救援手段。

## 需要拍板的选择

| # | 问题 | 选项 | 推荐 |
|---|---|---|---|
| 1 | 「设置」怎么放 | A 整包放行系统设置 + 限制项；B 桌面页只给 Wi-Fi、蓝牙等入口，其余靠维护模式 | **B**，真机验证走不通再退到 A。理由见「允许打开设置怎么做」 |
| 2 | 店里离线时怎么解 | 一次性应答码（每次找总部要）；固定的管理员口令；两个都做 | **只做应答码**。固定口令迟早在店里传开 |
| 3 | 保不保留主屏键 | 保留（店员能回到桌面页，够得着 Wi-Fi、蓝牙、远程协助）；不保留（彻底离不开收银） | **保留**，桌面页无人操作 60 秒自动回收银 |
| 4 | 保不保留长按电源的关机菜单 | 保留；不保留（只能长按强制关机） | **保留**。很多门店闭店会关平板；配 `no_safe_boot` |
| 5 | 锁机门店要不要禁 USB 调试 | 禁（更严）；不禁（保留 adb 这条最后的救援路） | **暂时不禁**，等第 4 期远程命令（重启、解除管理）上线、并且锁机稳定运行一段时间后再评估 |
| 6 | 三星真机用哪台验 | POS_1042_0047（已注册的测试收银机，验的时候要经 adb 开通，需要先移除账号）；另找一台三星 | 需要你定。0047 走 adb 开通不用恢复出厂，但要移除平板上的账号 |
| 7 | 第一家真实门店和时间 | — | 需要你定。建议在 1042 跑满一周、三星验完之后 |
| 8 | 要不要做「主管码临时解锁」 | 做（收银 App 要重建原生包）；先不做 | **先不做**，应答码够用；等门店反馈再定 |

## 风险

1. **全部未在真机验证**（见验证清单）。模拟器不能代表真机，总方案「第 0 步结果」已经吃过一次这个亏。
2. **锁死**。最坏的情况是桌面页起不来，同时 adb 没开，只能恢复出厂，丢掉收银 App 没同步的单据。对策是桌面页做到最小、崩溃自救、先调试包后正式包、先 1042 后门店；但这条风险不能降到零。
3. **管家不能降级**。锁机逻辑有问题只能发更高的版本去修，而发版本身又要经过「管家升级自己」这条在锁机下还没验证的路。所以远程总开关必须先于一切。
4. **Play 保护机制**。锁机后它的弹框点不到，新包只能等它认识之后再下发，或者进维护模式人工点。它多久认识一个新包，总方案里至今没有测出来。
5. **蓝牙新配对、USB 授权**在推荐做法（B）下可能要进维护模式才能做。门店换枪、换打印机会变成要打电话给总部的事。
6. **三星、联想各自加的系统界面**（DeX、任务栏、侧键、Edge 面板）可能绕开或干扰锁定任务，只能逐项实测。
7. **应答码依赖总部有人**。总部联系不上时店里解不开锁，只剩最后手段。
8. **平板上有人设了锁屏密码**（只在整包放行设置时可能）：每次开机要先输密码，桌面页在解锁前起不来。
9. **谷歌侧的两条约束还在**（总方案「Play 保护机制与 DPC 白名单」）：DPC 白名单这条与锁机无关；Play 保护机制这条在锁机下更难处理（上面第 4 条）。

## 出处

安卓官方文档（12-05 查阅）：

- 指南：[Lock task mode](https://developer.android.com/work/dpc/dedicated-devices/lock-task-mode)
- 专用设备手册：[Dedicated devices cookbook](https://developer.android.com/work/dpc/dedicated-devices/cookbook)
- [`DevicePolicyManager`](https://developer.android.com/reference/android/app/admin/DevicePolicyManager)（`setLockTaskPackages`、`setLockTaskFeatures`、`LOCK_TASK_FEATURE_*`、`addPersistentPreferredActivity`、`setKeyguardDisabled`、`setStatusBarDisabled`、`setApplicationHidden`、`setPackagesSuspended`、`setUserControlDisabledPackages`）
- [`UserManager`](https://developer.android.com/reference/android/os/UserManager)（各 `DISALLOW_*`）
- [`Activity`](https://developer.android.com/reference/android/app/Activity)（`startLockTask()`、`stopLockTask()`）、[`ActivityOptions.setLockTaskEnabled`](https://developer.android.com/reference/android/app/ActivityOptions)、[`ActivityManager.getLockTaskModeState`](https://developer.android.com/reference/android/app/ActivityManager)
- 清单属性 [`android:lockTaskMode`](https://developer.android.com/guide/topics/manifest/activity-element#ltmode)
- [Restrictions on starting activities from the background](https://developer.android.com/guide/components/activities/background-starts)
- [`WifiManager`](https://developer.android.com/reference/android/net/wifi/WifiManager)、[`BluetoothAdapter`](https://developer.android.com/reference/android/bluetooth/BluetoothAdapter)、[`BluetoothDevice.createBond()`](https://developer.android.com/reference/android/bluetooth/BluetoothDevice#createBond())

AOSP 源码（主分支，不等于各厂商的系统）：

- [`LockTaskController.java`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/wm/LockTaskController.java)
- [`BackgroundActivityStartController.java`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/wm/BackgroundActivityStartController.java)
- 兼容性测试 [`LockTaskHostDrivenTest.java`](https://android.googlesource.com/platform/cts/+/fd2e77fdb155ae42682d4350091557b1ac5843a4/hostsidetests/devicepolicy/app/DeviceOwner/src/com/android/cts/deviceowner/LockTaskHostDrivenTest.java)
- 系统设置的清单 [`packages/apps/Settings/AndroidManifest.xml`](https://android.googlesource.com/platform/packages/apps/Settings/+/refs/heads/main/AndroidManifest.xml)

<!-- KIOSK-SOURCES-MORE -->

本仓库：

- 管家：`apps/device-agent-android/`（`core/DevicePolicy.kt`、`policy/BaselineApplier.kt`、`sync/PolicySync.kt`、`core/ManagedPackages.kt`、`README.md`）
- 主后台：`services/backend/BlazorApp.Api/Services/DeviceAgent/`（`DeviceAgentContracts.cs`、`DeviceAgentService.cs`）、`Controllers/DeviceAgentAdminController.cs`、`Models/DeviceAgentEntities.cs`
- Web：`apps/web/src/pages/PosAdmin/DeviceAgent/`（`PolicyPanel.tsx`、`logic.ts`、`deviceAgentMessages.*.json`）
- 收银 App：`apps/pos-ipad/modules/`（`hb-remote-assist`、`hb-app-installer`、`hb-printer`、`hb-external-display`、`hb-spp-scanner`）、`src/features/settings/`、`src/features/operation-authorization/`
