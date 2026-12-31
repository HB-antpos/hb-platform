# HB 设备管家（安卓）

门店安卓平板上的「设备所有者」应用：替总部静默安装收银 App 和公司版 RustDesk、套用基线设置、定时上报状态。
方案与真机实测见 [`docs/plans/2026-12-05-android-device-agent-device-owner.md`](../../docs/plans/2026-12-05-android-device-agent-device-owner.md)。

这是方案里的**管家 App 部分**。主后台接口在 `services/backend/BlazorApp.Api/Services/DeviceAgent/`，Web 页面在「设备与远程 › 设备管家」；管家调用的接口约定写在下面，改接口时两边一起改。

## 一句话结构

- 包名 `com.hbweb.deviceagent`，设备管理员组件 `com.hbweb.deviceagent/.AdminReceiver`。这两个名字写进开通二维码和 adb 命令，**发出去之后不能改**。
- 纯 Kotlin、普通 Gradle 工程，不用 React Native / Expo，运行时不引入任何第三方库。压缩后的正式包约 200 KB（含第 3 期锁机与查找设备第 1 期）。
- 最低安卓 12（门店平板都是安卓 14 及以上）。

| 目录 | 内容 |
|---|---|
| `core/` | 不引用任何安卓类的判断逻辑：受管应用白名单、策略解析、要不要装、提交前四项校验、失败后的退避、接口报文。全部有单元测试 |
| `install/` | 读已装应用与安装包的事实；用安装会话静默安装 / 卸载 |
| `policy/` | 把策略里的基线（防卸载、运行时权限、系统更新窗口、用户限制、关锁屏、插电常亮）套到本机 |
| `sync/` | 一轮同步的流程，每 15 分钟一次的定时任务，以及温控压住任务时补同步的看门狗；有人在页面上按出来的那一轮（`PageSync`） |
| `kiosk/` | 锁机（第 3 期）：把策略里的 `kiosk` 落到本机的控制器、锁机时的桌面页、「总部解锁」页、维护模式到期的定时任务。判断逻辑（状态机、应答码、崩溃自救）在 `core/Kiosk*.kt`、`core/UnlockCode.kt` |
| `finddevice/` | 查找设备（第 1 期）：定位采集、远程响铃（前台服务 + 全屏页）、唤醒通道（长轮询前台服务）；远程拍照（相机前台服务 + Camera2 拍照、本机待传队列、拍完提示页）。判断逻辑（Wi-Fi 规整、指令结果、退避节奏、响铃记录、蜂鸣合成）在 `core/FindDevice.kt`，拍照的判断逻辑（前置检查、尺寸与压缩、方向、判黑、队列、上传结果分类、心跳 `camera` 一节）在 `core/Photo.kt`；权限、定位开关与相机开关锁在 `policy/BaselineApplier.kt`。见下文「查找设备」「远程拍照」 |
| `battery/` | 电池监控（第 1 期）：读电池状态、本机样本缓冲、采样闹钟。判断逻辑（策略解析、采样间隔、读数规整、环形缓冲、心跳 `battery` 一节）在 `core/Battery.kt`。见下文「电池监控」 |
| `lostmode/` | 丢失模式（第 1 期）：设 PIN / 留言 / 锁屏的系统动作、高频定位的前台服务、位置队列的落盘、丢失全屏页（`LostNotice`）、解除提示页。判断逻辑（策略解析与抹掉 PIN、本机状态、进入 / 解除的步骤、心跳 `lostMode` 一节）在 `core/LostMode.kt`，位置队列与补传在 `core/LostLocations.kt`，锁屏与全屏页上的文字在 `core/LostNoticeText.kt`。见下文「丢失模式」 |
| `provisioning/` | 扫码开通时开机向导调起的两个页面；登记页的扫码页（`ScanCodeActivity`）和它的相机、二维码识别（`QrCamera`）。认开通码、取景尺寸在 `core/SetupCode.kt` |
| `ui/` | 各页面共用的零件：配色、字号与等比换算、系统栏（`AgentUi`），顶栏（`TopBar`），要按住 2 秒的按钮（`HoldButton`），开通与登记共用的版面（`SetupPage`）。见下文「界面」 |
| `link/` | 收银 App 报门店号与设备号的本机接口（见下文「收银 App 报收银机身份」） |
| `StatusActivity` | 「检查这台平板」页（下文有的地方仍叫状态页）；还没登记的平板在这里扫码或填开通码登记 |

## 界面

12-07 重新设计：平时的页面（桌面、检查这台平板、总部解锁、拍照提示、开通、登记、解除丢失的提示）用「收银同款」，和收银 App 同一套藏青、米白、橙；响铃和丢失全屏页用「门店路牌」，隔着货架也看得见。

- **尺寸**：设计图按 1400×875（联想平板横屏）画，`AgentUi.px()` 按屏幕等比换算，其他尺寸的平板不用另做。字最多跟系统放大到 1.1 倍，再大会把按钮挤出屏幕。
- **字体**：联想 ZUI 把系统默认字体换成了只有一种粗细的主题字体，所以直接读 `/system/fonts/Roboto-Regular.ttf` 设字重轴；中文由系统补字。
- **危险操作**用 `HoldButton`：按住 2 秒才生效，点一下只提示要按住。读屏用户用「长按」动作触发，不用真的按 2 秒。
- **图标**：`mipmap-anydpi/ic_launcher.xml`（自适应图标，含单色层），和收银、员工 App 同一家族。
- **文案**在 `values/strings_ui.xml` 和 `values-zh/strings_ui.xml`；中英文同屏的页面用 `translatable="false"` 的 `_en` / `_zh` 成对文案。
- 键盘一类要连着点的页面不能每按一下就重建控件，会丢点击：只更新变了的格子，按钮叠放后切换显示。

- **盖在锁屏上的页面**用 `OverLockScreen` 主题（不要系统启动画面，原因写在 `values/styles.xml`）。

**检查这台平板**（`StatusActivity`，判断在 `core/TabletCheck.kt`）：最上面一句结论只说最要紧的一件事，下面五行（网络、上次联系上总部、收银 App、远程协助、电池）各有一个对 / 等 / 错。没有网络时右边换成怎么连 Wi-Fi 的步骤。打电话给总部要念的内容（序列号、管家版本、策略版本、问题代号）单独一块。

- 一小时没联系上总部才算「联系不上」；这种情况每次打开这一页会自动检查一次。
- 「再检查一次」走 `PageSync`，进度放在进程里：转屏、切语言、离开页面都不中断。这一轮和定时同步有两处不同（`PolicySync.run(byHand = true)`）：**网络原因的下载失败不等退避**，别的失败照样等；**不等新定位**（室内多半取不到，白等 30 秒），下一轮定时同步照常取。

**首次开通**（`PolicyComplianceActivity`，清单在 `core/SyncProgress.kt`）：五行清单，哪一步没成、怎么办就写在那一行。全部完成自动放行；没成可以「再试一次」或「先完成」，绝不让开机向导失败。

**登记页**（`StatusActivity`，是设备所有者但还没登记时显示）：只要开通码，不填门店——开通码是给哪家店生成的，就登记到哪家店。

- 「扫二维码」打开 `ScanCodeActivity`，扫到就直接登记。认两种内容（`core/SetupCode.kt`）：单独一串开通码，和开机向导用的那个二维码（从附加参数里取）。别的二维码只提示一句，不发给总部。也可以手填，或用 USB 扫码枪打进输入框。
- 画面只在内存里过，不存、不上传。没有相机的平板不显示「扫二维码」。
- `CAMERA` 平时是收回的：点了「扫二维码」才由设备所有者给自己开，不弹系统授权框（开通时选了不允许管理员代授的，弹系统的授权框问人）。远程拍照没开的话，登记后由定时同步收回（`BaselineApplier.releaseCamera`）。**系统收回正开着的权限时会立刻结束管家进程**，所以放在一轮定时同步全部做完之后，而且有管家页面开着时不收、等下一轮；进程约 1 秒后由唤醒通道拉起。
- 二维码解码用 ZXing core，是管家唯一的运行时第三方库，原因写在 `app/build.gradle`。

## 几条不能破的规矩

1. **白名单写死在管家里。** 只认三个包：收银 App、公司版 RustDesk、管家自己；前两个的签名证书也写死（`core/ManagedPackages.kt`）。策略里出现别的包一律忽略并上报。新增受管应用必须发新版管家。
2. **提交安装前四项全核**：文件 SHA-256、包名、版本号（与策略一致且不降级）、签名证书。先核文件再解析安装包。
3. **不声明安装来源**（不调 `setPackageSource`）。声明了「本地文件」来源，即使是设备所有者装的也会被「受限制的设置」限制。
4. **对收银 App 只覆盖安装，任何情况下都不卸载。**「先卸再装」只对 RustDesk 开放，而且要策略里明确打开 `reinstallIfForeignInstaller`。
5. **被 Play 保护机制拦、或安装会话一直没有回调，是正常结果不是异常。** 管家不会替用户点确认，也不立刻重试：间隔从 1 小时起翻倍、最长一天一次，原因随心跳上报（见 `core/InstallLedger.kt`）。
6. **权限申报保持最小。** 不碰短信、通知监听、无障碍，也不申请 `REQUEST_INSTALL_PACKAGES` / `REQUEST_DELETE_PACKAGES`（设备所有者不需要）。查找设备为定位、常驻服务与远程拍照新增的几项（含 `CAMERA`、`FOREGROUND_SERVICE_CAMERA`）见下文「查找设备 › 权限与前台服务」；丢失模式再加 `FOREGROUND_SERVICE_LOCATION` 与 `WAKE_LOCK`（唤醒锁只在丢失期间拿，一律带超时）；不申请精确闹钟、改音频设置这类权限。`CAMERA` 只在策略 `findDevice.photo` 开着时由管家自授，关着时固定为拒绝（登记页扫开通码时临时开一下，见「界面 › 登记页」）；它和策略里收银 App 的 `runtimePermissions` 里的 `CAMERA` 是两回事（那是收银 App 扫码用的）。
7. **通用限制项不能关调试功能**：`restrictions` 里的 `no_debugging_features` 一律拒收并上报，`restrictions` 只认 `core/DevicePolicy.kt` 里 `SUPPORTED_RESTRICTIONS` 那 14 条。锁机门店要禁 USB 调试走 `kiosk.blockDebugging`：跟着锁走、解锁即撤，而且**调试包不执行**（`BuildConfig.ENFORCE_DEBUG_BLOCK`），试验平板永远留着 adb 这条退路。
8. **丢失模式的 PIN 只在内存里用一次。** 不落盘（缓存策略前先抹掉）、不进日志、不进心跳、不在状态页显示。`lostMode` 读不懂时维持现状，只有策略里明确的 `active: false` 才解除。

## 构建与测试

```bash
bash apps/device-agent-android/gradlew -p apps/device-agent-android :app:testDebugUnitTest :app:assembleDebug
```

PR 检查里对应的组件是 `device-agent-android`（`scripts/ci/run-android-component.sh`）：PR 跑单元测试并编译调试包，每周全量再加 lint。

两种包：

- **调试包**带 `android:testOnly="true"`，并允许明文流量、允许用开通参数改服务器地址。只能 `adb install -t` 安装，好处是试验平板上可以用 `dpm remove-active-admin` 解除设备所有者，不用恢复出厂。**开机向导的扫码开通装不上调试包。**
- **正式包**在出包的机器上签名，步骤见下一节。仓库里没有、也不新增出正式包的 CI。

## 正式签名证书与出正式包

正式签名证书已于 2026-12-05 生成（RSA 4096，自签，`CN=HB Device Agent, O=HB Group, C=AU`，有效期到 2076 年）。**它一旦随第一台平板发出去就永远不能换**——换了等于所有受管平板恢复出厂重新开通；密钥库或口令丢了也是同样的后果。密钥库与口令由负责人保管，不入库、不放进工程目录，另留一份不随云盘同步的离线备份。

下面两个值是公开信息，可以写进二维码、文档和配置：

| 用途 | 值 |
|---|---|
| 证书 SHA-256（`apksigner verify --print-certs` 打出来的那一行） | `7658bb33e263bcb86e67b1b6caa095aca1deaca303a0e9a14f4df407b6bcc664` |
| 扫码开通二维码里的 `PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM`（上面那个值的 URL 安全 Base64，去掉填充） | `dli7M-JjvLhuZ7G2yqCVrKHerKMDoOmhT030B7a8xmQ` |

出包：

1. 在密钥库旁边放一个 `keystore.properties`（四行：`storeFile` / `storePassword` / `keyAlias` / `keyPassword`；`storeFile` 写相对路径时按这个文件所在目录算）。里面是明文口令，权限设成仅本人可读。
2. 定版本号。默认值写在 `app/build.gradle` 里，发新版时随提交改；同一份源码要出两个版本号（验证升级路径）时用参数临时覆盖。**版本号只能往上走**：管家是设备所有者，安卓不允许降级，发坏一版没有回滚手段。
3. 构建并核对：

```bash
bash apps/device-agent-android/gradlew -p apps/device-agent-android :app:assembleRelease -PagentKeystoreProperties=<keystore.properties 的绝对路径> -PagentVersionCode=<版本号> -PagentVersionName=<版本名>
```

```bash
bash apps/device-agent-android/scripts/release-apk-info.sh apps/device-agent-android/app/build/outputs/apk/release/app-release.apk
```

   第二条先核对「验签通过、只有一个签名者、证书就是上表那张、包名对、不是调试包」，全部通过才打印要抄进服务器 `.env` 的四个值。指了 `-PagentKeystoreProperties` 却找不到文件时构建直接失败；完全不指、工程根目录也没有 `keystore.properties` 时编出来的是未签名包（`app-release-unsigned.apk`），核对脚本会拒绝它。

放到服务器（给已受管的平板升级管家用，见下文「管家升级自己」）：

1. 把安装包按核对脚本给的文件名放进服务器的 `/www/HBWeb/remote-maintenance/artifacts/`（与公司版 RustDesk 的包同一个目录，容器里只读挂载）。
2. 把那四行（`DEVICE_AGENT_APK_VERSION_CODE` / `_FILE` / `_SHA256` / `_SIZE`）写进主后台的 `.env`。compose 里的映射在 `services/backend/docker-compose.yml`，一项都不写等于没放安装包。
3. 重建主后台容器。Web 策略页「设备管家自身」里出现新的版本号，才说明主后台认了这个包（文件大小或 SHA-256 对不上时它当作没放）。
4. 在策略页指定门店放量。先一两家，确认心跳里的管家版本变了再放开。

## 在试验平板上联调（adb 开通）

前提：平板上没有任何账号、没有别的设备所有者。

```bash
adb install -t apps/device-agent-android/app/build/outputs/apk/debug/app-debug.apk
```

```bash
adb shell dpm set-device-owner com.hbweb.deviceagent/.AdminReceiver
```

然后带开通参数打开状态页（这三个参数只有调试包会读）：

```bash
adb shell am start -n com.hbweb.deviceagent/.StatusActivity --es enrollToken <开通码> --es storeCode <门店号> --es serverBaseUrl http://<本机地址>:<端口>
```

测完解除管理并卸载：

```bash
adb shell dpm remove-active-admin com.hbweb.deviceagent/.AdminReceiver
```

```bash
adb uninstall com.hbweb.deviceagent
```

解除之前最好先下发一份「没有限制、不防卸载」的策略让管家自己撤干净。

## 管家调用的接口（主后台已实现）

管家直连主后台（正式包固定 `https://hotbargain.vip`），不经收银后台。主后台的实现在 `services/backend/BlazorApp.Api/Services/DeviceAgent/`，响应正文统一包在 `data` 里（管家两种形状都认）。

| 接口 | 认证 | 说明 |
|---|---|---|
| `POST /api/device-agent/enroll` | 无（凭一次性开通码，有限流） | 请求 `{ token, storeCode, device }`，`device` 与心跳同形。成功返回 `{ deviceId, deviceKey, storeCode }`；失败一律 400 |
| `GET /api/device-agent/policy` | 本机凭据 | 返回这台平板的策略。总部还没保存过策略回 404；策略指定的安装包现在解析不出来回 503 |
| `POST /api/device-agent/heartbeat` | 本机凭据 | 上报现状，正文不超过 32 KB |
| `GET /api/device-agent/artifacts/{包名}` | 本机凭据 | 策略里没给 `url` 的应用从这里下载：公司版 RustDesk 和管家自己，别的包名回 404。支持断点续传 |
| `GET /api/device-agent/provisioning/agent.apk` | 无 | 扫码开通时开机向导从这里下载管家（向导不带任何凭据）。发的就是服务器配置里那个管家安装包，没放包回 404。只有管家这一个包可以匿名下载 |
| `GET /api/device-agent/commands/wait?after={已处理到的指令编号}&lostRev={案件号}.{版本}` | 本机凭据 | 查找设备的唤醒通道（长轮询）：有编号更大、待执行、没过期的指令就立刻回 `hasCommands=true`，没有最多挂 25 秒回 `false`；不在查找设备范围内立刻回 `enabled=false`。`lostRev` 是本机已处理到的丢失案件与版本（没有为 `0.0`），和总部不一致就立刻回 `syncNow=true`。见下文「查找设备 › 唤醒通道」 |
| `PUT /api/device-agent/photos/{commandId}/{lens}` | 本机凭据 | 远程拍照（第 1 期，与主后台同期开发，**还没联调**）：上传一张照片，`lens` 为 `front` / `back`，正文是 JPEG 原始字节（不超过 600 KB）。见下文「远程拍照 › 上传」 |
| `POST /api/device-agent/lost-mode/locations` | 本机凭据 | 丢失模式的位置补传（与主后台同期开发，**还没联调**）：同一案件最多 100 个点，回 `{ ackSeq, active }`。见下文「丢失模式 › 高频定位」 |

- **本机凭据**放在两个请求头里：`X-Device-Agent-Id`（`deviceId`）、`X-Device-Agent-Key`（`deviceKey`）。`deviceKey` 在平板上用系统密钥库里的密钥加密保存。凭据无效或已被总部吊销时，要凭据的接口都回 401（`DEVICE_AGENT_UNAUTHORIZED`）。
- **开通码**在 Web「设备与远程 › 设备管家」里按门店生成，一次性、短时有效、绑定门店；登记成功后管家立刻从本机清掉。
- **扫码开通**：生成开通码的弹窗同时给出一个二维码（内容由主后台拼好，Web 只负责画；服务器没放管家安装包时不给）。全新或恢复出厂的平板在开机欢迎页空白处连点 6 次、连上 Wi-Fi 后扫它，系统下载管家、核对签名、设为设备所有者，管家再用二维码里带的开通码自己登记。二维码里是五个系统标准字段：管理员组件名、上面那个匿名下载地址、签名校验值、保留系统自带应用、附加参数（`enrollToken`、`storeCode`）。**不带 Wi-Fi**，由开通的人在向导里选。设置过、没装管家的平板要先恢复出厂才能扫（恢复出厂前先移除平板上的账号）。
- **扫码登记**：同一个弹窗下面还有一个只含开通码的二维码，给已经装好管家、还没登记的平板在登记页扫。上面那个有 80 多个点宽，斜着拿不好认；这个只有 25 个点宽。登记页两个都认，开机向导只认上面那个。
- 匿名下载不放松安全：安装包里没有任何密钥；系统装之前按二维码里的校验值核对签名证书，换过的包装不上；登记仍然要凭一次性开通码。校验值由 `DeviceAgentProvisioning.ReleaseCertificateSha256` 换算，测试把它和 `scripts/release-apk-info.sh` 里的指纹锁在一起。
  - 形状是 20 位、显示成 `XXXXX-XXXXX-XXXXX-XXXXX`，字母表去掉了容易看错的 `0`、`1`、`I`、`O`；输入时大小写、连字符、空格都不影响。
  - `storeCode` **可以不带**：开通码本身已经绑定门店，登记成功的响应里会带回门店号。带了但与开通码绑定的门店不一致，回 `DEVICE_AGENT_ENROLL_STORE_MISMATCH`。
  - 其余失败原因：`DEVICE_AGENT_ENROLL_TOKEN_INVALID`（形状不对或查无此码）、`DEVICE_AGENT_ENROLL_TOKEN_EXPIRED`、`DEVICE_AGENT_ENROLL_TOKEN_USED`（用过了，包括上一次登记其实已成功、平板没收到响应的情况——这时要在 Web 上吊销那条登记并重新生成开通码）。
- **换门店**：平板搬到另一家店，在 Web 列表上点「改门店」（管理端 `POST /api/device-agent/admin/devices/{deviceId}/store`，正文 `{"storeCode":"1012"}`，权限同吊销）。只改总部登记的门店号：凭据不变，平板上不用恢复出厂、不用重新扫码；下一次取策略起按新门店算收银试点版本和管家自升级范围。心跳只写心跳那几列，改完之后到的心跳不会把门店改回去。已吊销的平板不能改（409 `DEVICE_AGENT_DEVICE_REVOKED`）。收银 App 自己的门店绑定要到店换绑；平板屏幕上的门店号（顶栏、解锁页）跟着策略里的 `storeCode` 在下一次同步时更新，只用于显示；0.1.6 及更早的管家不认识这一项，一直显示开通时的门店号。库里不存改门店历史，主后台日志里记一行（谁、哪台、从哪家改到哪家）。
- **取策略的两种失败**管家都按「这一轮取不到新策略」处理：照上一份维持基线、不装东西，原因显示在状态页并随下一次同步重试。
  - 404 `DEVICE_AGENT_POLICY_NOT_CONFIGURED`：总部还没保存过策略。新登记的平板在这之前什么都不会做。
  - 503 `DEVICE_AGENT_POLICY_UNRESOLVED`：策略指定的收银包版本在版本中心里找不到，或公司版 RustDesk / 管家自己的安装包没就绪。Web 策略页顶部会列出同样的问题。
- **下载来源**只认两处：主后台自己、版本中心用的对象存储桶。凭据只发给主后台；跳转到桶之后不再带凭据，跳到别处一律拒绝。下载支持断点续传（`Range`）。

策略正文：

```json
{
  "policyVersion": 3,
  "storeCode": "1042",
  "storeName": "TestStore",
  "apps": [
    { "package": "com.hbweb.posipad", "versionCode": 22, "sha256": "…", "url": "…",
      "blockUninstall": true,
      "runtimePermissions": ["android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA"],
      "upgradeWindow": { "startMinutes": 1320, "endMinutes": 60 } },
    { "package": "com.hbweb.rustdesk", "versionCode": 6707, "sha256": "…",
      "blockUninstall": true, "reinstallIfForeignInstaller": false }
  ],
  "systemUpdate": { "type": "windowed", "startMinutes": 120, "endMinutes": 240 },
  "restrictions": ["no_factory_reset"],
  "screen": { "keyguardDisabled": true, "stayOnWhilePluggedIn": true },
  "kiosk": {
    "enabled": true, "notBeforeMs": 0,
    "settingsAccess": "full",
    "systemUi": ["systemInfo", "home", "overview", "powerMenu"],
    "autoLaunchCashier": true, "blockDebugging": true,
    "browser": { "enabled": true, "packageName": "com.android.chrome",
                 "startUrl": "https://hotbargain.vip/", "allowedUrls": [] },
    "extraPackages": [], "maintenancePackages": []
  },
  "findDevice": { "enabled": true, "photo": { "enabled": false, "noticeAfterCapture": true } },
  "battery": { "sampleIntervalMinutes": 5 },
  "lostMode": { "active": false }
}
```

`kiosk` 的字段含义见下文「锁机」；`findDevice` 见下文「查找设备」（没带、为 `null` 或 `enabled` 不是明确的 `true` 都等于不启用），其中 `photo` 见下文「远程拍照」；`battery` 见下文「电池监控」；`lostMode` 见下文「丢失模式」（**没带不等于不在丢失中**：管家维持现状并上报）。

- `storeCode`：这台平板在总部登记的门店号，每份策略都带，管家只用它更新屏幕上显示的门店。没带、为 `null` 或不是字符串时沿用本机记着的。各种门店范围都由主后台按登记的门店算好再下发，管家不拿它做判断。
- `storeName`：这家门店现在的名称，主后台每次取策略时现查，只用于显示（顶栏大字写名称、小字写门店号，别处写成「Orion · 1013」）。跟着 `storeCode` 一起换：没带或为 `null`（门店已删、没填名称）就只显示门店号，不会留着上一家的名称。
- `systemUpdate.type`：`windowed` / `automatic` / `postpone` / `none`。
- **`screen`（关锁屏、插电常亮）**：为远程协助而设。安卓 16 一上锁屏，系统就强制结束所有录屏（日志 `Stopping MediaProjection due to reason: STOP_REASON_KEYGUARD`），RustDesk 随即黑屏，锁屏状态下也不准重新开始录屏。
  - `keyguardDisabled`：设备所有者 `setKeyguardDisabled`。**平板设了锁屏密码 / PIN 时安卓不允许**，管家把「关锁屏 失败」放进 `policyProblems`。
  - `stayOnWhilePluggedIn`：全局设置 `stay_on_while_plugged_in` 设为交流 / USB / 无线（安卓 13 起加底座）都常亮。
  - 两项都只撤销管家自己改过的：策略关掉后恢复锁屏；插电常亮还原成管家第一次改之前的原值。没带或为 `null` 表示两项都不管；旧版管家不认识这一项，会直接忽略。
- 策略整体结构不对时管家拒收并继续用上一份；单个应用或单条限制有问题只忽略那一项，原因放进心跳的 `policyProblems`。
- 取不到新策略时，管家照上一份维持基线，但这一轮不装东西。
- **升级时间段（收银中不升级）**：应用项里的 `upgradeWindow` 表示「已经装着的这个应用，只在每天这个时间段里动」。覆盖安装会直接结束正在运行的收银进程，而管家不知道是否正在交易，所以用时间段把升级挡在营业时间之外。
  - 分钟数从零点算起，含开始、不含结束，允许跨午夜（上面的样例是 22:00 到次日 01:00）。**按平板本机时间**，各门店按自己的时区理解。
  - 只限制会打断正在运行的应用的动作：覆盖升级、先卸再装。**全新安装不受限**（开通新平板不用等到夜里）。
  - 时间段以外安装包照常下载并校验，只是不提交安装；到了时间段里的那一轮同步只剩安装这一步（实测约 2 秒）。等待不记失败、不进退避，心跳里那个应用的 `waitingForUpgradeWindow` 为 `true`，Web 上显示「等升级时间段」。
  - 没带或为 `null` 表示不限制。**带了但读不懂时按「永远不在时间段内」处理**（升级暂停、全新安装照常），并在 `policyProblems` 里上报——配错了宁可不升级，也不能在收银中升级。
  - 现在主后台只给收银 App 下发这一项（Web 策略页收银 App 卡片里的「只在指定时间段升级」，至少 60 分钟）；RustDesk 和管家自己不受限。
  - **选时间段时注意**：很多门店闭店会关平板，时间段要选「平板开着但不在收银」的时候（开店前、刚闭店），否则一直等不到。不带这一项的旧版管家不认识它，会立即升级。
- **管家升级自己**：策略的 `apps` 里出现 `com.hbweb.deviceagent` 就是「把自己升到这一版」，不带 `url`（走上面的 artifacts 接口），永远排在最后一项。管家只接受与自己同一张证书签的包，并且只升不降。
  - 升到哪一版不在 Web 上填：永远是主后台配置里的那个管家安装包（配置节 `DeviceAgent:AgentArtifact`；生产由 compose 把服务器 `.env` 的 `DEVICE_AGENT_APK_*` 映射进来，本地示例见 `services/backend/BlazorApp.Api/appsettings.DeviceAgent.example.json`）。主后台只核对文件大小与 SHA-256 和配置一致，不解析 APK。
  - 发给哪些平板由 Web 策略页的「设备管家自身」决定：指定门店，或明确打开「全部受管平板都升级」；门店留空不代表全部。**管家升级后不能退回旧版**，先在一两家门店试。
  - 放新包的顺序：先把 APK 放到服务器并改配置（重建主后台容器生效），在 Web 策略页看到新的版本号后，再保存策略放量。具体步骤见上文「正式签名证书与出正式包」。

心跳正文（登记请求里的 `device` 同形）：

```json
{
  "agentVersionCode": 1, "agentVersionName": "0.1.0", "isDeviceOwner": true,
  "appliedPolicyVersion": 3,
  "androidRelease": "16", "sdkInt": 36, "securityPatch": "2026-09-05",
  "manufacturer": "LENOVO", "model": "TB373FU", "serialNumber": "…",
  "apps": [
    { "package": "com.hbweb.posipad", "installedVersionCode": 20, "installerPackage": "com.hbweb.deviceagent",
      "targetVersionCode": 21, "lastOutcome": "BLOCKED_BY_VERIFIER", "lastDetail": "…",
      "failures": 2, "nextAttemptAtMs": 0,
      "upgradeWindow": { "startMinutes": 1320, "endMinutes": 60 }, "waitingForUpgradeWindow": true }
  ],
  "policyProblems": [],
  "sentAtMs": 0,
  "cashier": { "storeCode": "1042", "deviceCode": "POS_1042_0047", "reportedAtMs": 0 },
  "kiosk": {
    "desired": true, "state": "LOCKED", "lockTaskMode": "LOCKED", "homeIsAgent": true,
    "settingsAccess": "full", "packages": ["com.hbweb.posipad", "…"], "browser": "READY",
    "screenLockSet": false, "rustdeskAccessibilityOn": true, "debuggingBlocked": true,
    "maintenanceUntilMs": 0, "lastChange": { "atMs": 0, "reason": "POLICY" }, "detail": null
  },
  "location": {
    "reason": "periodic", "capturedAtMs": 1765000000000,
    "latitude": -32.9283, "longitude": 151.7817, "accuracyMeters": 35.0, "provider": "fused",
    "stale": false, "error": null,
    "wifi": { "ssid": "HB-Store", "bssid": "aa:bb:cc:dd:ee:ff" },
    "battery": { "percent": 87, "charging": true }
  },
  "sound": {
    "dnd": "OFF", "ringing": false,
    "lastRing": { "startedAtMs": 1765000000000, "endedAtMs": 1765000060000, "endedBy": "TIMEOUT" },
    "media": { "volume": 7, "maxVolume": 15, "muted": false, "masterMuted": false, "outputs": ["SPEAKER"] }
  },
  "wakeChannel": { "state": "CONNECTED", "lastOkAtMs": 1765000000000 }
}
```

`sound.media` 是媒体音量现状（收银提示音走媒体音量，店里说「没声音」先看这里），整节读不到为 `null`，vc9 及更早的管家没有这个键。安卓按输出设备分别记音量，所以 `volume` / `maxVolume` 是**当前出声那一路**的档位，接着外接屏时不是平板喇叭的档位；`outputs` 是当前从哪里出声（`SPEAKER`、`HDMI`、`BLUETOOTH`、`WIRED`、`USB`、`OTHER`），安卓 12 读不到为 `null`；`muted` 是媒体这一路静音，`masterMuted` 是整机静音。只读不改。收银 App 自己的音效开关在它的「设置」里，管家读不到。

`location`、`sound`、`wakeChannel` 三节只在策略 `findDevice.enabled=true` 且平板已解锁时带，关着时连键都没有（不是 `null`），字段含义见下文「查找设备」。

顶层 `camera` 一节只在 `findDevice.enabled` 与 `findDevice.photo.enabled` 都为 `true` 且平板已解锁时带，否则连键都没有；形状见下文「远程拍照 › 心跳」。

同步发的心跳（含未解锁时）还带顶层 `battery` 一节，登记请求里的 `device` 不带；形状见下文「电池监控」。

顶层 `lostMode` 一节**每次都带**（未解锁、不在丢失中、登记请求里也带），主后台据此判断这台平板的管家支不支持丢失模式；形状见下文「丢失模式 › 心跳」。

`cashier` 是本机收银 App 报上来的收银机身份（见下一节）；没报过时为 `null`。

`upgradeWindow` 是策略给这个应用定的升级时间段（没有限制为 `null`）；`waitingForUpgradeWindow` 为 `true` 表示新版本要装、但发心跳时不在时间段里。它与 `lastOutcome` 无关：等时间段不是一次安装尝试，不会改 `lastOutcome`。

`lastOutcome` 的取值：`SUCCESS`、`IN_FLIGHT`（已提交、还没等到结果）、`DOWNLOAD_FAILED`、`ARTIFACT_REJECTED`（四项校验没过）、`BLOCKED_BY_VERIFIER`（被 Play 保护机制拦）、`TIMED_OUT`（提交后一直没有回调）、`NEEDS_USER_ACTION`、`INSTALL_FAILED`、`UNINSTALL_FAILED`。

## 收银 App 报收银机身份（本机接口）

总部要把「受管平板」和收银机对上号（列表显示、选放量范围），但管家读不到收银 App 的私有存储，所以由收银 App 主动报：

- 管家导出一个只有 `call` 入口的 ContentProvider：authority `com.hbweb.deviceagent.cashierlink`，方法 `linkCashier`，参数 `storeCode`、`deviceCode`（字母、数字、下划线、连字符，最长 64）。成功回 `{ ok: true }`，被拒回 `{ ok: false, error }`。**authority 和方法名写进了收银 App 的原生层，不能改。**
- 调用方身份在代码里核对（`core/CashierLink.kt`）：系统核对过的调用方包名必须是收银 App，且它当前的签名证书在 `core/ManagedPackages.kt` 的内置名单里。别的包、同名但签名不对的包一律 `CALLER_REJECTED`。
- 收银 App 那一侧（`apps/pos-ipad/modules/hb-remote-assist`）只在系统认定管家是本机设备所有者时才发，并先确认这个 authority 确实由管家这个包提供。
- 这份关联**只用于显示与选择放量范围，不是任何授权依据**；接口不返回任何本机信息，也不触发安装、同步等管理动作。管家把它记在本机，随下一次心跳带给总部。
- 需要带这个接口的收银 App 原生包（versionCode 22 起）。旧版收银 App 不会报，心跳里 `cashier` 为 `null`。
- 显示：网页端和员工 App 的设备管家都有「收银端」一项，可按 ID 搜索，点 ID 打开「设备管理」。主后台拿这个 `deviceCode` 对照收银端登记表，给出登记状态（正常、门店不一致、停用、锁定、待确认、登记表里没有）；没有 ID 时写明原因（收银 App 太旧、没装、没注册或没人登录过）。判定见主后台 `DeviceAgentService.CashierRegister.cs`。

## 远程重置锁屏密码（管家端与主后台已做，Web 按钮未做）

店员忘了平板锁屏密码时，总部下一条指令，管家在下一次同步时清空密码，不用恢复出厂。

- **令牌**：管家解锁状态下同步时向系统登记一个随机的重置令牌（`LockScreenReset.ensureToken`）。令牌只存在本机、不上传。平板还没设密码时登记立即生效，所以**开通要排在设锁屏密码之前**；已有密码的平板要等有人用旧密码解锁一次才生效。
- **未解锁也能跑**：`AdminReceiver`、`BootReceiver`、`PolicySyncJobService`、`SyncWatchdogReceiver` 标了 `directBootAware`，本机状态放在开机即可读的存储里（0.1.x 的旧状态在解锁后的第一次读取时自动搬过去）。未解锁时一轮同步只做「取策略 → 执行指令 → 发心跳」，不装应用、不套基线。
- **指令**：取策略接口的响应里可选带 `commands: [{ "id": 12, "type": "reset_lock_password" }]`。`id` 在同一台平板上必须只增不减：管家只执行比「已处理到的编号」大的，执行过（包括失败、不认识）的不再执行，要再试得下一条新编号的指令。主后台这边：指令存在 `DeviceAgentCommand` 表（迁移 `20261206.001-device-agent-command`，编号是自增列），管理端接口 `POST /api/device-agent/admin/devices/{deviceId}/reset-lock-password`，权限码 `DeviceRegistration.DeviceAgent.ResetLockPassword`（随迁移入库，不授予任何角色）。平板没有生效的令牌、已吊销、或已有一条在等执行时拒绝下达；下达后 24 小时没被平板取走就不再下发。
- **回报**：心跳多三项——`lockReset: { tokenRegistered, tokenActive }`、`lastCommandId`、`commandResults: [{ id, type, outcome: DONE | FAILED | UNSUPPORTED, detail, finishedAtMs }]`（最近 5 条，每次都带，按 `id` 去重）。`tokenActive` 为 false 的平板下了指令也会失败（`detail` = `TOKEN_NOT_ACTIVE`）。
- **丢失模式也用这个令牌**设 PIN 和清 PIN（`LockScreenReset.setPassword`，`flags` 固定 0）。丢失期间这条指令执行成功后，本机的 PIN 记录跟着改成「已不在」。

实测依据（2026-12-05，三星 SM-X820 / 安卓 16，一次性试验包，不是管家本身）：重启后不解锁，开机 12 秒收到未解锁开机广播，要求网络的定时任务 15 秒起跑，17 秒联网成功并清空密码，19 秒系统自动转为已解锁；清空后令牌仍然有效。

**管家本身还没上过真机**，下面几项要在试验平板上走一遍：未解锁时能否解开系统密钥库加密的凭据与令牌；从 0.1.x 覆盖升级后旧状态是否完整搬过来；未解锁那一轮同步的心跳；联想平板。

## 锁机（第 3 期，12-06 联想调试包实测，正式包未验）

方案见 [`docs/plans/2026-12-05-android-device-agent-kiosk.md`](../../docs/plans/2026-12-05-android-device-agent-kiosk.md)。管家用安卓的锁定任务模式（lock task）把平板锁在「收银 App + 几个放行的入口」里，默认主屏换成管家自己的桌面页（`kiosk/KioskHomeActivity`）。

**桌面页版式**（12-07 用户选的设计图 A「收银同款」，只用系统自带控件，不引入任何库）：藏青顶栏放门店、大时钟、网络与上次同步、中 / 英文切换；下面左边橙色「开始收银」大块，自动回收银时写「N 秒后自动打开」并走一条细进度（没接电源时不自动回，写「点这里开始收银」）；右边一列远程协助、浏览器、设置，维护期间临时放行的 App 用它自己的图标、标「临时」（放不下时上下滑动）。竖屏时大块在上、入口在下。最底下左边「检查这台平板」（打开状态页），右边「总部解锁」要按住 2 秒。有两种情况会在大块上方横一条说明：没有网络满 3 秒（告诉店员去哪里连 Wi-Fi；策略没放行设置时改成打电话给总部），以及维护中（写几点结束）。收银没装好时大块变灰，写「请打电话给总部」。管家版本、序列号、锁机状态这些给总部看的内容只在状态页上。时间都跟系统的 12/24 小时制走：系统没设时按语言默认，澳洲英文默认 12 小时制，大时钟后面会跟一个小号 am/pm，「已同步」也写成 12 小时制，跨天时月份用缩写（日月顺序因语言而异，不写数字月份）。

**底部的系统任务栏**（`kiosk/KioskTaskbar.kt`）：平板底部那条 Dock 是原厂桌面画的，默认主屏换成管家、锁定任务开着，从别的 App 上滑回桌面时它照样被手势带出来；`systemUi` 管不到它。谷歌原版几秒后自己收回，联想的不收（12-07 真机）。锁机且手势导航时，桌面页、总部解锁页、检查页请求隐藏导航栏，把它和手势条一起收走；刚带出来的几秒里系统强制显示，过后才藏得住；被手势再叫出来，3 秒后再收。上滑回桌面、上滑停住开最近任务、侧滑返回照常一次生效。三键导航不藏（返回和最近任务的按钮就在这条栏上）。

**只管管家自己的页面**：收银、浏览器、设置里由它们自己的窗口说了算，在联想上这条栏会一直压着。要彻底不出现，就在平板「设置 › 通用设置 › 任务栏」关掉（12-07 真机：关掉后立即消失，上滑回桌面和最近任务照常）；要逐台手动关，店员能再打开，安卓没有给设备所有者代改它的接口。

**中 / 英文切换**（`AgentLocale`、`core/AgentLanguage`）：桌面页顶栏、状态页右上角各一个按钮，照收银 App 顶栏——按钮上写要切到的语言（现在中文显示「EN」，现在英文显示「中」），点一下立即切换。只改管家自己的语言，不改系统语言：用安卓 13 起的应用语言接口（`LocaleManager`），选择由系统保存，重启管家、重启平板后都在；管家所有页面、解锁页、提示和通知一起变，桌面页的日期和 12/24 小时制默认值也按新语言算。切英文时系统本身是英文就沿用系统地区，否则用澳洲英文；切中文固定简体中文（中国）。清单里声明了 `android:localeConfig`（`res/xml/locales_config.xml`）：安卓 14 起应用升级后，系统会把名单外的应用语言重置成跟随系统。安卓 12（minSdk 31–32）没有这个接口，按钮不显示、界面跟系统语言走（门店平板都是安卓 14 及以上）。与调试时用的 `adb shell cmd locale set-app-locales com.hbweb.deviceagent --user 0 --locales <语言>` 是同一份设置，传 `""` 恢复跟随系统。换语言、转屏时页面由系统重建，自动回收银按「有人在用」重新从 60 秒倒计时；只有开机和崩溃后重新拉起才是 10 秒。

**策略字段**（`kiosk`；没带、为 `null` 或 `enabled` 不是明确的 `true` 都等于不锁）：

| 字段 | 含义 | 没带 / 读不懂时 |
|---|---|---|
| `enabled` | 总开关 | 不锁 |
| `notBeforeMs` | 这个时刻之前不锁（给门店留的宽限期），已经锁着的不受影响 | 0（立即） |
| `settingsAccess` | `full`：系统设置整包放行；`none`：不放行 | 按 `full` 并上报 |
| `systemUi` | 锁定时保留的系统界面：`systemInfo`、`home`、`overview`、`notifications`、`powerMenu` | 保留 `systemInfo` + `home` + `overview` + `powerMenu`（最近任务用来在名单内的 App 之间直接切换）；没有 `home` 时 `overview`、`notifications` 也去掉（安卓的要求） |
| `autoLaunchCashier` | 桌面页上没人碰时自动回收银（开机后第一次 10 秒，之后 60 秒）。**只在接着电源时**：没接电源停在桌面页，要收银点「开始收银」；停在桌面页时插上电源从 60 秒开始倒计时，拔掉马上停。看的是接没接电源，充满了也算接着；系统没给出电源状态时照旧自动回 | `true` |
| `blockDebugging` | 锁着时禁 USB 调试（调试包不执行）；默认不禁（用户 12-06 定） | 按 `false` 并上报 |
| `browser` | `{ enabled, packageName, startUrl, allowedUrls }`；`allowedUrls` 非空时只认 Chrome，用 Chrome 受管配置「全部屏蔽 + 名单放行」并关登录与密码管理 | 任何一处不对就不放行浏览器并上报 |
| `extraPackages` | 额外放行的包（最多 16 个） | 受管三个包自动跳过；设置、应用商店、安装器不许出现在这里（系统安装器由管家自己固定放行，见下） |
| `maintenancePackages` | 只在维护模式里放行的包（最多 8 个），可以包含设置和应用商店 | — |

**一轮判定**（`core/KioskState.kt` 的 `KioskDecider`，越靠前越优先，解开的路都排在「要锁」前面）：连续 4 轮取策略收到 401（被吊销）→ 解除；策略关掉 → 解除；应答码「解除锁机」→ 解除，**最长 24 小时**（按本机时钟，从解除那一刻算），到点后的下一轮判定照策略重新锁；总部改动策略（同步取到的版本与解除时记下的不同，且这一轮是解除之后才开始的）时提前结束——状态页「立即同步」或周期同步取到同一版策略不会结束解除（12-06 联想实测旧规则下解除 10 秒就被一轮同步锁回）；完全没网时周期同步不跑，满 24 小时也要等联网后的第一轮；桌面页崩溃自救过、策略版本没变 → 不锁；已经锁着 → 照锁（维护模式里显示维护）；宽限期内 → 不锁；前置检查（是设备所有者、收银 App 已装、`no_safe_boot` 已套用、平板没有锁屏密码）不过 → 不锁并在心跳 `detail` 里说明原因；都过了 → 锁。

**锁上时依次做**：关锁屏（`setKeyguardDisabled`）→ 准备浏览器 → 设锁定任务名单与系统界面选项 → 启用桌面页并设为默认主屏 → 禁止用户停用收银 App 和 RustDesk → 无障碍只许 RustDesk → 拉起桌面页。桌面页进入锁定任务后再禁 USB 调试，并清掉锁着时被人设上的锁屏密码（用 #1620 的重置令牌，心跳的 `policyProblems` 里报一条，24 小时内）；**丢失模式设的 PIN 不清**，丢失期间这几步还有别的不同，见下文「丢失模式 › 和锁机的关系」。解开时倒着撤，只撤锁机自己改过的：锁屏只在策略的 `screen.keyguardDisabled` 不要求时才恢复；锁定任务名单清不掉时保留「锁着」的记录，下一轮再试。

**离线解锁（应答码）**：在桌面页的「总部解锁」上按住 2 秒，打开解锁页 `KioskUnlockActivity`，左边小票上是 8 位口令（字母表 `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`，10 分钟有效，用一次就换，过期时页面自己换新并提示），每个字符下面写着电话里怎么念（`core/SpellOut`，字母用 Alfa / Bravo 这套读法）；右边是数字键盘。总部在 Web 上按设备算出 8 位数字应答码，应答码里编着动作：维护 15 / 60 / 240 分钟，或解除锁机。连错 5 次冷却 10 分钟。应答码是「解除锁机」时不会立刻解除：先出一页说明后果，要再按住 2 秒才解除，应答码到这时才用掉；选「保持锁机」或返回都不解除。

- 算法（`core/UnlockCode.kt`，主后台 `DeviceAgentSupport.cs` 的 `DeviceAgentKioskUnlock` 必须逐字一致）：key = SHA-256(本机 `deviceKey` 的 UTF-8)，消息 = `"hb-kiosk-unlock:v1:" + 口令 + ":" + 动作`，HMAC-SHA256 后按 RFC 4226 动态截取，对 10⁸ 取模补零到 8 位。动作的线上写法：`maintenance15`、`maintenance60`、`maintenance240`、`suspend`。两边的单元测试锁着同一组测试向量。
- 总部这一侧：Web 设备详情里的「生成应答码」，接口 `POST /api/device-agent/admin/devices/{deviceId}/kiosk-unlock-code`（正文 `{ challenge, action }`，返回 `{ code }`，权限 `DeviceRegistration.Manage`，响应 `no-store`）。应答码不落库，主后台日志只记谁给哪台平板生成了什么动作。已吊销的平板也能生成（它可能正锁着又连不上总部）。
- 维护模式到点收回，不要求联网：排一个跨重启保留的任务（`KioskTimerJobService`）和一个闹钟（`KioskAlarmReceiver`，按 `core/ConvergingAlarm` 分几步逼近，不申请精确闹钟权限也不会晚于到点），谁先到谁收回；桌面页每次回到前台也结算一次。只靠任务不够：平板温控到 2 级时系统不让后台任务跑（联想实测）。

**兜底**：

- 桌面页 5 分钟内崩 3 次，下一次进程启动时在 `AgentApplication.onCreate` 里直接解除锁机（只认这一个策略版本）。
- 锁机期间管家崩溃**不走系统的崩溃处理**：记日志（标签 `DeviceAgent`）、排一个 5 秒后重新锁上的闹钟，然后自己结束进程；同一窗口里超过 5 次才交还系统。系统的处理在联想上会弹「已停止运行」并挂住进程、结束被锁的任务，一分钟内连崩两次还会把管家标成「坏进程」，之后闹钟和任务都叫不起它。实测崩一次后系统 33 毫秒内重新拉起桌面页、仍锁着；连崩约 2 秒自动解除，都不弹框。
- 调试包的两个崩溃开关：`adb shell am start -n com.hbweb.deviceagent/.StatusActivity --ez kioskCrashTest true`（桌面页一启动就崩，验连崩自救）；`--ez kioskCrashOnce true`（下次回到桌面页时崩一次，验崩一次后自动锁回）。`am crash` 对设备所有者的包无效。
- 调试包不禁 USB 调试，`dpm remove-active-admin` 永远可用。

**心跳**的 `kiosk` 一节见上文心跳正文：`state` 取 `OFF` / `LOCKED` / `GRACE` / `PENDING_HOME`（已设好、等桌面页进入锁定任务）/ `MAINTENANCE` / `SUSPENDED` / `SELF_RELEASED` / `BLOCKED` / `FAILED`；`lockTaskMode` 是系统实际状态 `NONE` / `LOCKED` / `PINNED`；`browser` 取 `OFF` / `READY` / `MISSING` / `BLOCKED`。旧版主后台不认识这一节，会直接忽略。

## 查找设备（第 1 期：定位上报、远程响铃、唤醒通道；只在本机单元测试里验过，没上真机）

方案见 [`docs/plans/2026-12-06-android-device-agent-locate-ring.md`](../../docs/plans/2026-12-06-android-device-agent-locate-ring.md)。总开关是策略里的 `findDevice.enabled`（服务端按门店范围算好，每份策略都带；不在范围内的平板收到 `false`）。旧版管家不认识这一项，直接忽略。

**开着时管家做的事**（每轮同步，`policy/BaselineApplier.kt` 与 `finddevice/`）：

- 设备所有者给自己授 `ACCESS_FINE_LOCATION` → `ACCESS_COARSE_LOCATION` → `ACCESS_BACKGROUND_LOCATION`（策略固定的「允许」，店员改不了；后台定位必须排在后面），安卓 13 起再授 `POST_NOTIFICATIONS`（前台服务的通知要显示出来）。授不上（比如开通时选了不允许管理员授传感器权限）进心跳 `policyProblems`。
- 系统定位关着就 `setLocationEnabled(true)`，并记下「是管家打开的」；加用户限制 `no_config_location` 不让店员关定位（锁机整包放行了系统设置，必须加），也记下「是管家加的」。这条限制不在策略 `restrictions` 的白名单里，通用限制的对账不会把它当成「策略没要求的」撤掉（`FindDeviceRules.restrictionsToClear`）。
- 按开关启停唤醒通道；在发心跳之前取一次位置，心跳带 `location`、`sound`、`wakeChannel` 三节。

**关掉时**：只撤销管家自己改过的（`no_config_location`、定位开关）；停唤醒通道；正在响就停（记 `REMOTE_STOP`）；心跳三节都不带。自己的三项定位权限**不收回**：收回正开着的定位权限，系统会立刻结束管家进程，而这一步排在发心跳之前，精确定位那一项每轮都来不及收回，平板从此发不出心跳（12-07 斑马 TC26 安卓 10、安卓 16 模拟器实测）。关掉后不取位置由同步（不取）和 `locate`（回 `FAILED` / `DISABLED`）保证；丢失中的平板主后台会强制打开查找设备，不受影响。

**平板重启后还没解锁时**：查找设备不工作——两个前台服务和响铃页面都不在未解锁时运行，这一轮也不取位置，心跳三节都不带。这时收到的 `locate` / `ring` 回 `FAILED` / `NOT_UNLOCKED`（约定之外新增的 detail 值），`stop_ring` 照常回 `NOT_RINGING`。

### 指令

复用现有的 `commands`（形状不变 `{ id, type }`，编号单调、执行后落盘、结果随心跳回报最近 5 条）：

| type | 管家做什么 | `outcome` / `detail` |
|---|---|---|
| `locate` | 立即重新取一次位置（不复用），这一轮心跳 `location.reason = "locate"` | 拿到新位置 `DONE` / `fused 35m`（提供者 + 四舍五入的精度）；只拿到系统缓存的旧位置也是 `DONE`，detail 末尾加 ` stale`；拿不到 `FAILED` / `NO_FIX`、`LOCATION_OFF`、`PERMISSION_DENIED` |
| `ring` | 响 60 秒（已经在响就重新计满 60 秒） | 开始响 `DONE` / `STARTED`；音轨建不起来或放不出来 `FAILED` / `AUDIO_ERROR` |
| `stop_ring` | 停止响铃（记 `REMOTE_STOP`） | `DONE` / `STOPPED`；没在响 `DONE` / `NOT_RINGING` |
| `photo` | 前后摄像头各拍一张，见下文「远程拍照」 | 见下文「远程拍照 › 指令结果」 |

查找设备关着时三种都回 `FAILED` / `DISABLED`。先执行后落盘：执行到一半进程被结束的话这条会再执行一次（响铃会再响一次；总部的响铃指令 10 分钟就过期）。

### 定位怎么取（`finddevice/LocationCollector.kt`）

- 只用系统 `LocationManager`，不引入谷歌 Play 服务库。前台定位（精确或大概）+ 后台定位都有才取，否则 `PERMISSION_DENIED`；系统定位关着是 `LOCATION_OFF`。
- 依次 `getCurrentLocation`：`fused` → `network` → `gps`，系统没有或没开的跳过；**总共最多等 30 秒**，剩下的时间平分给还没试的提供者（第一个很快放弃时后面的多分）。都拿不到时取各提供者 `getLastKnownLocation` 里最新的一个，标 `stale: true`（`error` 为 `null`）；连缓存都没有是 `NO_FIX`。
- 周期上报（`reason = periodic`）2 分钟内试过就不再取：上次取到了就复用那个位置，上次没取到就只看系统缓存的旧位置。`locate` 一律重新取。
- **周期上报只有定时同步会等新位置。** 唤醒通道叫起的、人在平板前按的那几轮不等（`PolicySync.run` 的 `waitForFix = false`），报系统缓存的旧位置。定时同步正在等、又有别的同步要进来时（`SyncGate.someoneWaiting`），半秒内放弃等待，发完心跳让它进来。`locate` 和丢失模式的高频定位不受影响，照样等满。
- 同时读当前连着的 Wi-Fi（老接口 `WifiManager.getConnectionInfo`，安卓 12 起没有不过时的同步读法）：SSID 去掉安卓加的引号、`<unknown ssid>` 当 `null`；BSSID 小写、形状不对或 `02:00:00:00:00:00` 当 `null`；两项都没有时整节 `null`。不扫描周边 Wi-Fi。电量与是否充电读 `BatteryManager`。拿不到位置时 Wi-Fi 与电量照样带。
- 字段：`capturedAtMs` 是系统记下的定位时刻；`provider` 最长 20 字符；`accuracyMeters` 系统没给为 `null`。

### 远程响铃（`finddevice/RingController.kt`、`RingActivity.kt`）

- 声音：管家现场合成的蜂鸣（`core/FindDevice.kt` 的 `BeepPattern`：2.4 kHz 三声一组、1 秒一循环，没有音频文件），`AudioTrack` 静态缓冲无限循环，用途 `USAGE_ALARM`，**用 `setPreferredDevice` 指定机身扬声器**（接 HDMI 客显时声音默认全走 HDMI）。整机静音先取消（`setMasterVolumeMuted(false)`），闹钟音量调到最大；结束时都还原。原值先落盘再改，响到一半进程被结束的话，下次进程起来时还原音量并把那次记成 `ERROR`（结束时刻取「现在」与「开始后 60 秒」较早的）。
- 进程：响铃期间挂一个前台服务（`RingService`，安卓 14 起类型 `systemExempted`，更旧的不带类型），通知上有「停止」按钮。前台服务拉不起来也照样响。
- 界面：亮屏、锁屏上可见的全屏页 `RingActivity`。版式是 12-07 用户选的设计图 B「门店路牌」：大字「Over here! / 我在这里！」中英文同屏，黑黄底色每秒交替一次（远低于每秒三次，不会诱发光敏反应），角上写还剩几秒，整条底边是停止键「Found it. Stop the sound / 找到了，停止响铃」；按停（或按返回）记 `LOCAL_STOP`，结束整个任务，下面的收银 App 回到前台。页面单独一个任务、不进最近任务，不会把管家状态页带出来。
- 固定 60 秒，到点记 `TIMEOUT`。结束原因存在本机，随 `sound.lastRing` 上报。
- 勿扰：设备所有者没有标准接口关勿扰。`sound.dnd` 由 `NotificationManager.getCurrentInterruptionFilter()` 映射：`OFF` / `PRIORITY` / `ALARMS` / `NONE`（完全静音，闹钟也不响）/ `UNKNOWN`。
- 锁机：`RingActivity` 属于管家包，管家包本来就在锁定任务名单里，可以在锁定状态下弹出（新任务，按停后回到原来的任务）。桌面页离开前台时会取消「自动回收银」，不会把全屏页顶掉。已知的边角：锁机还在 `PENDING_HOME`（没真正锁上）时，同步会重新拉起桌面页盖住全屏页，声音照响、通知仍可停；锁机被解除时系统会结束锁定中的任务（包括全屏页），声音响到 60 秒或从通知停。

### 唤醒通道（`finddevice/WakeChannel.kt`）

- 只在「是设备所有者 + 已登记 + 已解锁 + 当前策略 `findDevice.enabled=true`」时运行。常驻前台服务 `WakeChannelService`（安卓 14 起类型 `systemExempted`，更旧的不带类型），低优先级通知渠道，文案「HB 设备管家：查找设备已开启」。每轮同步套完策略后按开关启停；进程起来、开机解锁后（`BOOT_COMPLETED`）、管家升级后按缓存的策略恢复；被系统结束后由 `START_STICKY` 拉起，拉起时不再符合条件就自己结束。
- 循环调 `GET /api/device-agent/commands/wait?after={lastHandledId}`，读超时 40 秒。节奏全部由 `core/FindDevice.kt` 的 `WakeLoopPlanner` 算（有单元测试）：
  - 出错退避 5 → 10 → 20 → 40 → 60 秒封顶；连续 401 时封顶 5 分钟。
  - `hasCommands=true`：直接在服务线程里跑一轮 `PolicySync.run`，不等新定位——这个线程在等的时候没人在听下一条指令，响铃之后半分钟内点「停止响铃」就送不到。返回 `BUSY`（另一轮正在跑）时等 2 秒再发等待请求；两次唤醒触发的同步之间至少隔 5 秒；一轮唤醒同步没有让 `lastHandledId` 前进（例如取策略失败）时从 10 秒起翻倍退避，最长 5 分钟。
  - `hasCommands=false`：立刻再发下一次。**约定之外加了一条防空转**：「没有新指令」却不到 1 秒就回来（服务端或代理不按约定挂起）时歇 2 秒再问；按约定服务端会挂满 25 秒，正常碰不到。
  - `syncNow=true`（丢失模式的状态和总部不一致）：和 `hasCommands=true` 一样处理，排在 `enabled=false` 前面看。「有进展」= `lastHandledId` 前进，或者本机 `lostRev` 变了；都没变照样从 10 秒起退避，不会紧循环。旧版主后台不回这个字段，按 `false`。
  - `enabled=false`：停掉通道，等下一份策略说 `enabled=true` 再开。
- 心跳 `wakeChannel.state`：`CONNECTED`（挂着等指令）/ `BACKOFF`（出错或无进展在退避）/ `OFF`；`lastOkAtMs` 是本进程里最近一次等待接口成功返回的时间（只在内存里，进程重来后到下一次成功之前为 `null`）。
- 已知：唤醒同步与定时同步共用一道门（`sync/SyncGate.kt`），同一时刻只跑一轮。定时同步在等新定位时会让路，指令晚两三秒；在下大安装包时（几分钟）不让，指令要等它跑完，期间每 2 秒问一次。指令按编号一条一条执行，所以「立即定位」等位置的那 30 秒里再下的指令，要等它定位完。

### 权限与前台服务

| 申报 | 为什么 |
|---|---|
| `ACCESS_FINE_LOCATION`、`ACCESS_COARSE_LOCATION` | 取位置 |
| `ACCESS_BACKGROUND_LOCATION` | 管家取位置时总在后台（定时同步、唤醒通道） |
| `ACCESS_WIFI_STATE` | 读当前 Wi-Fi 的名称与 BSSID |
| `FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_SYSTEM_EXEMPTED` | 唤醒通道常驻、响铃期间的两个前台服务（安卓 14 起类型 `systemExempted`，官方允许名单里有设备所有者） |
| `POST_NOTIFICATIONS` | 前台服务的通知显示出来 |
| `CAMERA` | 远程拍照。只在 `findDevice.photo` 开着时自授（策略固定的「允许」），关着时固定为「拒绝」。登记页扫开通码也用它，见「界面 › 登记页」 |
| `FOREGROUND_SERVICE_CAMERA` | 拍照的前台服务 `PhotoService`（类型 `camera`，安卓 14 起要申报）。`systemExempted` 类型不给相机访问权，所以不和响铃 / 唤醒通道共用服务 |
| `FOREGROUND_SERVICE_LOCATION` | 丢失模式的高频定位服务 `LostModeService`（类型 `location`，安卓 14 起要申报）。没有前台服务时，安卓每小时只给后台应用几次位置 |
| `WAKE_LOCK` | 熄屏后 CPU 会睡，高频定位的循环就停了。只在丢失期间拿，带超时、每轮续期；`lockNow` 熄屏那一下另拿一个 60 秒的，撑到「已锁」的心跳发出去 |

lint 按接口注解认为 `systemExempted` 还要精确闹钟权限（`ForegroundServicePermission`），设备所有者本身在允许名单里，不需要，清单里对这两个服务压掉了这条检查。**这一点要真机验证。** `camera` 类型要求申报 `FOREGROUND_SERVICE_CAMERA` 并持有 `CAMERA`，两项都有，lint 不报，没有压任何检查；但设备所有者从后台把它拉起来、并在后台拿到相机，**同样要真机验证**（见下文「远程拍照」）。

清单里还把 `android.hardware.camera`、`camera.front`、`camera.autofocus` 都标成 `required="false"`：申报 `CAMERA` 会隐含「必须有相机 / 自动对焦」，标成可选后没有某只镜头的平板照样能装（拍照回 `NO_CAMERA`）。

## 远程拍照（第 1 期；只在本机单元测试里验过，没上真机）

方案见 [`docs/plans/2026-12-06-android-device-agent-remote-photo.md`](../../docs/plans/2026-12-06-android-device-agent-remote-photo.md)（七条全按推荐拍板：拍完提示默认开、指令有效期 30 分钟、断线重连不自动拍）。**开策略之前必须先做完方案「合规前置」**（法务确认、至少提前 14 天书面告知全体员工）。这里只写管家这一侧。

**开关**：策略 `findDevice.photo`，挂在查找设备下面，`findDevice.enabled=false` 时管家自己再取一次「且」，等于关。

```json
"findDevice": { "enabled": true, "photo": { "enabled": true, "noticeAfterCapture": true } }
```

- 没有 `photo` 或为 `null`：拍照关、拍完提示按开，不算问题。`photo` 不是对象：拍照关，`policyProblems` 里报「findDevice.photo：格式不对，已按不启用处理」。
- `enabled` 只认明确的 `true`；`noticeAfterCapture` 缺失或不是布尔按 `true`，只有明确的 `false` 才不提示。其它字段（Web 策略正文里的门店范围等）忽略。
- 判断逻辑在 `core/Photo.kt` 的 `PhotoPolicyParser`，有单元测试。

**开着时管家做的事**（每轮同步，`policy/BaselineApplier.kt` 的 `applyPhoto`）：

- 设备所有者给自己授 `CAMERA`（策略固定的「允许」）。授不上（开通时选了不允许管理员授传感器权限）进 `policyProblems`，心跳 `camera.permission` 为 `NOT_ADMIN_GRANTABLE`。
- 加用户限制 `disallow_camera_toggle`（`UserManager.DISALLOW_CAMERA_TOGGLE` 的真实取值；方案里写的 `no_camera_toggle` 不是这个常量的值），不让店员在快捷设置里关「相机访问」，并记下「是管家加的」。和 `no_config_location` 一样不在策略 `restrictions` 白名单里，通用限制的对账在拍照开着时不撤它（`FindDeviceRules.restrictionsToClear` 的 `photoEnabled`）。
- 只读 `DevicePolicyManager.getCameraDisabled(null)`，**不调 `setCameraDisabled`**。

**关掉时**：`CAMERA` 固定为「拒绝」（正开着的等这一轮全部做完、没有管家页面开着时再收，见「界面 › 登记页」）；只撤销管家自己加的 `disallow_camera_toggle`（策略 `restrictions` 里也要的话留着）；删掉本机所有没传的照片（`noBackupFilesDir/photos/` 里只删管家自己命名的文件）；心跳不带 `camera`。平板未解锁时这些都不做，等解锁后的那一轮。

### 指令结果

复用现有 `commands`，`type = "photo"`。在同步线程里同步执行：先做前置检查，不过就直接回失败、不起服务；过了就起拍照的宿主，同步线程阻塞等结果（宿主报到最多等 10 秒，两只镜头最多再等 25 秒），然后回报。

| 情况 | `outcome` / `detail` |
|---|---|
| 前置检查（按这个顺序，前一项不过不看后面的）：拍照没开 / 平板未解锁 / `CAMERA` 没授 / 相机被策略停用 / 一只镜头都没有 | `FAILED` / `DISABLED`、`NOT_UNLOCKED`、`PERMISSION_DENIED`、`CAMERA_DISABLED`、`NO_CAMERA` |
| 上一次拍照还没结束（同步线程等超时放弃后，拍照线程可能还在拍） | `FAILED` / `BUSY` |
| 宿主起不来：前台服务抛 `ForegroundServiceStartNotAllowedException` / `SecurityException`、转前台失败、或 10 秒内没报到（备用路线页面没弹出来也算这一种） | `FAILED` / `FGS_NOT_ALLOWED` |
| 拍了：至少一张拍到 `DONE`，一张都没拍到 `FAILED` | `front:{结果} back:{结果}`，结果取 `OK` / `CAMERA_IN_USE` / `CAMERA_ERROR` / `TIMEOUT` / `NO_CAMERA`；拍到但画面太黑写 `OK,dark`，例如 `front:OK,dark back:CAMERA_IN_USE` |

- 相机被占用（收银 App 在扫码）记 `CAMERA_IN_USE`，不重试、不抢。`CameraAccessException` 的 `CAMERA_IN_USE` / `MAX_CAMERAS_IN_USE` / `CAMERA_DISCONNECTED` 和设备回调的 `onDisconnected`（被优先级更高的应用抢走）都算占用，其它算 `CAMERA_ERROR`。
- 先执行后落盘：执行到一半进程被结束的话这条会再执行一次（总部的拍照指令 30 分钟过期）。不在断线重连时自动拍。
- 「最近一次远程拍照」（指令编号、开始拍的时刻、前后两只的结果）存在本机，状态页显示一行「总部最近一次远程拍照：时间」（只写「总部」，不显示发起人；没拍过时只在拍照开着时显示「从未」），心跳 `camera.lastCapture` 带同样的内容。前置检查就没过、宿主没起来的不记。

### 怎么拍（`finddevice/PhotoCapture.kt`、`CameraShooter.kt`）

- **两条路线，共用同一套拍照代码**（`PhotoJob` + `CameraShooter`），由代码常量 `core/Photo.kt` 的 `PhotoRoute.USE_ACTIVITY_ROUTE` 选（改它要出新包）：
  - 主路线（`false`，默认）：前台服务 `PhotoService`，**只带** `camera` 类型（`systemExempted` 不给相机访问权），通知「HB 设备管家：查找设备正在拍照」，渠道 `find_device_photo` 静音、低优先级。转前台成功后才开始拍，拍完立刻收起，`START_NOT_STICKY`。
  - 备用路线（`true`）：先弹全屏页 `PhotoActivity`（亮屏、锁屏上可见、黑底中英文「总部正在拍照，用来查找这台平板」），页面到了最上层才拍，拍完自己关。代价是拍之前平板亮屏、盖住收银。有人按返回或主屏键离开不拦，这只镜头如实记失败。
  - 两条路线都只在收到指令时启动，**开机 / 升级恢复流程里不碰**（安卓 15 起开机广播不能起 `camera` 类型前台服务）。
- 先前摄、后后摄（拿着平板的人通常正对屏幕）。一只镜头：Camera2 开相机 → 小尺寸 YUV 流（长边至少 320 的最小一档）重复请求预热，自动曝光 / 对焦 / 白平衡都收敛且满 1 秒就拍，不收敛最多等 1.5 秒 → 对 JPEG `ImageReader` 拍一张 → 关相机。单只封顶 8 秒，两只合计封顶 20 秒，剩下不到 2 秒就不开下一只（记 `TIMEOUT`）。不用 CameraX，不引入任何库。
- 不开闪光灯（`FLASH_MODE_OFF`）、不写 GPS 标签、不要缩略图；`JPEG_ORIENTATION` 按镜头安装角度与当前屏幕方向算（前摄方向相反）。
- 尺寸与大小：JPEG 取长边不超过 1600 的最大一档，质量 80。超过 600 KB（或没有合适的档、只能拍更大的）就用 `Bitmap` 解码、按 EXIF 方向转正、缩到长边 1280 质量 80 重新压；还超就依次退到 1280/70、1280/60、1024/60、800/60、640/50，保证上传的每张都不超过 600 KB，压不下来记 `CAMERA_ERROR`。EXIF 方向用 `core/Photo.kt` 自己的小解析器读（不引 `androidx.exifinterface`）。
- 判黑：预热最后一帧 YUV 的 Y 平面隔 4 点取样求平均，低于 20 记 `dark`（扣在桌上、关了灯）。照片照样传。

### 本机队列与上传（`finddevice/PhotoQueueStore.kt`）

- 照片写进 `noBackupFilesDir/photos/{commandId}-{front|back}.jpg`（不进系统备份、不进相册，其他应用读不到），先写临时文件再改名；清单 `queue.json`（`AtomicFile`）记每张的拍摄时刻、是否太黑、入队时刻。读清单时对账：清单里有、文件没了的出队；不在清单里的照片和临时文件删掉。
- 最多留 4 张，超出删最旧的；入队满 24 小时还没传上去就放弃删除（平板时钟往回拨超过一天也按过期）。
- 每轮同步（已解锁时，含唤醒通道触发的那几轮）**发完心跳之后**按入队先后逐张传：`PUT /api/device-agent/photos/{commandId}/{lens}`，带本机凭据两个请求头、`Content-Type: image/jpeg`、`X-Photo-Captured-At-Ms`（拍摄时刻）、`X-Photo-Dark`（`true` / `false`），正文是 JPEG 原始字节。
  - 2xx：删掉。
  - 网络错、401、408、429、5xx：留着，这一轮到此为止，下一轮同步再试（24 小时后自然放弃）。约定没提到的 1xx / 3xx 也按重试。
  - 其它 4xx：永久失败，删掉不再试。
- 拍照指令所在那一轮里，照片在同一轮心跳之后上传。唤醒通道叫起的那一轮不等新定位，心跳发完就传；由定时同步执行的（唤醒通道没连着时），心跳之前取位置最多要等 30 秒，照片相应晚到。

### 拍完提示（`finddevice/PhotoActivity.kt` 的 `PhotoNoticeActivity`）

`noticeAfterCapture=true` 且至少拍到一张时，拍完立刻亮屏弹全屏页，中英文同屏，小票上写原因、实际拍到的镜头（前后各一张 / 只有前摄 / 只有后摄）和拍照时间，按「知道了 / OK」、按返回或 10 秒后自动关。写法照响铃页：锁屏上可见、单独一个任务、不进最近任务，关掉后下面的收银 App（或锁机桌面页）回到前台；管家包在锁定任务名单里，锁机时也能弹。

### 心跳

```json
"camera": {
  "permission": "GRANTED",
  "lenses": { "front": true, "back": true },
  "disabledByPolicy": false,
  "toggleLocked": true,
  "pendingUploads": 0,
  "lastCapture": { "commandId": 123, "atMs": 1765000000000, "front": "OK", "back": "CAMERA_IN_USE" }
}
```

- `permission`：`GRANTED` / `DENIED` / `NOT_ADMIN_GRANTABLE`（没授上、而且开通时不允许管理员授传感器权限）。已授就是 `GRANTED`。
- `lenses`：系统里有没有朝前 / 朝后的镜头；`disabledByPolicy`：`getCameraDisabled(null)`；`toggleLocked`：`disallow_camera_toggle` 现在是否生效（不论是谁加的）；`pendingUploads`：本机还没传的张数；`lastCapture`：从没拍过为 `null`。
- 只在 `findDevice.enabled && photo.enabled` 且已解锁时带，否则连键都没有。旧版主后台不认识这一节，会直接忽略。

### 要在真机上看的

全部没上过真机。方案「真机验证清单」13 项都要过，重点：

1. **后台起相机前台服务**（第 1、2 项）：收银 App 在前台、息屏（插电 / 不插电）时下 `photo`，`PhotoService` 能不能起来、相机能不能打开、图是不是黑的。不通就把 `PhotoRoute.USE_ACTIVITY_ROUTE` 改成 `true` 出包验备用路线（第 10 项）。
2. `CAMERA` 自授是否 granted + policy fixed，`canAdminGrantSensorsPermissions()` 的值（第 3 项）。
3. 联想 TB373FU 前后摄的朝向与 JPEG 尺寸（第 4 项）；预热 1–1.5 秒够不够曝光收敛，单张大小、总耗时（第 7 项）。
4. 加 `disallow_camera_toggle` 后快捷设置的「相机访问」是否变灰；先关掉再加限制，系统是否自动打开（第 5 项）。如果关着的开关不会被自动打开，拍到的会是黑图或报错。
5. 绿色指示点（第 6 项）；收银 App 扫码时下 `photo` 报什么、收银会不会被打断（第 8 项）；锁机时拍完提示页能否弹出并亮屏（第 9 项）。
6. 经 EdgeOne → nginx → 主后台传 600 KB 是否成功，断网补传（第 11 项）；关掉子开关后三项是否撤回（第 12 项）；新包自升级时 Play 保护机制（第 13 项）。
7. 代码里的一个边角：主路线的服务如果在 `startForeground` 上抛异常，服务随即 `stopSelf`，系统有可能报「没有及时调用 startForeground」把管家进程结束；指令那边仍回 `FGS_NOT_ALLOWED`。

## 电池监控（第 1 期；只在本机单元测试里验过，没上真机）

方案见 [`docs/plans/2026-12-06-device-agent-battery-monitoring.md`](../../docs/plans/2026-12-06-device-agent-battery-monitoring.md)。**和查找设备无关**：对所有受管平板常开，不看 `findDevice` 开关，不需要任何新权限，不弹框、不改系统设置；未解锁时也照常采、照常报。`location.battery {percent, charging}` 保持原样，查找设备照旧用它。

**采什么**（`battery/BatteryReader.kt`，每项单独 try/catch，一项出错不影响其它项）：

- 粘性广播 `ACTION_BATTERY_CHANGED`（`registerReceiver(null, …)` 只取一次，不常驻监听）：电量（`level × 100 ÷ scale` 四舍五入）、`status`、`plugged`（位掩码）、`health`、温度（0.1 ℃）、电压（mV）、电池技术、在位；安卓 14 起循环次数、充电状态（`EXTRA_CHARGING_STATUS`），安卓 16 起容量等级。
- `BatteryManager.getIntProperty`：充电计数（µAh）、瞬时电流（µA）。健康百分比用数值 10 试读，**每 24 小时最多试一次**，结果（值或原因）缓存在本机；安卓 14–16 上第三方 App 多半拿到 `SecurityException`（报 `PERMISSION_DENIED`）。
- `PowerManager.getCurrentThermalStatus()`：系统温控级别 0–6。
- `HardwarePropertiesManager.getDeviceTemperatures(SKIN, CURRENT)`（只有设备所有者能调）：机身表面温度，多个传感器取最高，保留 1 位小数。
- 读不到的字段一律为 `null`；能力类字段（循环次数、充电状态、容量等级、充电计数、电流、机身温度、健康百分比）另在 `unavailable` 里写原因：`UNSUPPORTED_SDK` / `NOT_REPORTED` / `PERMISSION_DENIED` / `ERROR`。

**多久采一次**（`battery/BatterySampler.kt`）：

- 闹钟 `AlarmManager.set(ELAPSED_REALTIME, …)`：非唤醒、不精确，不申请精确闹钟权限。插着电每 `sampleIntervalMinutes` 分钟，没插电每 `max(15, sampleIntervalMinutes)` 分钟，按刚采的那条的插电状态排下一次。平板息屏睡着时闹钟顺延到下次醒来，不额外叫醒设备，所以间隔不一定均匀。
- 每轮同步发心跳前也采一条（这一条也算一次采样，闹钟从这时起重新计时）。
- 只有「设备所有者 + 已登记」才采、才排闹钟。闹钟在重启、管家升级后被系统清掉：开机（含未解锁开机）、升级后由 `BootReceiver` 重排，每轮同步结束再确认一次（记着的那次还在将来、又不晚于现在该有的间隔，就不动它）。

**缓冲**（`battery/BatteryStore.kt`，设备加密存储区里单独的 `battery` 文件，写入一律 `commit`，进程内一把锁保护闹钟线程与同步线程）：

- 环形缓冲最多 576 条（插着电约 48 小时），满了丢最旧的并累计 `dropped`（不清零）。每条样本只留 10 个字段：`seq, atMs, level, status, plugged, temperatureDeciC, voltageMv, health, chargingState, thermalStatus`。
- `seq` 管家本地自增，从 1 起，跨重启、跨升级只增不减。和样本数组分开存：样本数组读坏了按空缓冲处理，`seq` 与 `dropped` 不受影响（恢复时还取「存着的值」与「已有最大 seq + 1」的较大者）。
- 每次心跳带缓冲里最早的最多 96 条；主后台回 2xx 后删掉 seq ≤ 本批最大 seq 的样本，失败就留着下一次再带。主后台按（设备、seq）去重，重发无害。

**策略项** `battery.sampleIntervalMinutes`：0–60 的整数，默认 5；0 表示不排闹钟、只在同步发心跳前采。没有这一节或为 `null` 按 5、不算问题；不是对象按 5 并上报「battery：格式不对，已按默认 5 分钟采样」；值不是 0–60 的整数（含缺失、字符串、小数）按 5 并上报「battery：sampleIntervalMinutes 无效，已按默认 5 分钟采样」。间隔变了立刻按新间隔重排闹钟。

**心跳 `battery` 一节**（`current` 17 个键全部出现，读不到为 `null`；全都读到时 `unavailable` 是 `{}`；没有样本时 `rows` 是 `[]`）：

```json
"battery": {
  "schema": 1,
  "current": {
    "atMs": 1765000000000,
    "level": 87, "status": 2, "plugged": 1, "health": 2,
    "temperatureDeciC": 345, "voltageMv": 4310,
    "technology": "Li-ion", "present": true,
    "cycleCount": 132, "chargingState": 1, "capacityLevel": null,
    "chargeCounterUah": 8750000, "currentNowUa": 1250000,
    "thermalStatus": 0, "skinTemperatureC": null, "stateOfHealthPercent": null
  },
  "unavailable": { "capacityLevel": "NOT_REPORTED", "skinTemperatureC": "NOT_REPORTED", "stateOfHealthPercent": "PERMISSION_DENIED" },
  "samples": {
    "fields": ["seq", "atMs", "level", "status", "plugged", "temperatureDeciC", "voltageMv", "health", "chargingState", "thermalStatus"],
    "rows": [[1201, 1764999700000, 88, 2, 1, 344, 4312, 2, 1, 0]],
    "dropped": 0
  }
}
```

要在真机上看的（方案「真机验证清单」）：各字段在联想 TB373FU、三星上实际给不给、温度是否固定值、电流正负号与单位；设备所有者能否读机身温度；息屏时闹钟实际间隔；未解锁时采样与上报；采样耗电。

## 丢失模式（第 1 期；只在本机单元测试里验过，没上真机）

方案见 [`docs/plans/2026-12-06-android-device-agent-lost-mode.md`](../../docs/plans/2026-12-06-android-device-agent-lost-mode.md)（10 项全按推荐拍板）。总部把一台平板标记丢失后，管家给它设锁屏 PIN、在锁屏上显示留言和电话、锁屏，并每 2 分钟报一次位置；标「已找回」后全部收回。自动拍照是总部下的普通 `photo` 指令，管家这边没有另做。

**策略 `lostMode`**（每份策略都带；不在丢失中是 `{ "active": false }`）：

```json
"lostMode": {
  "active": true, "caseId": 42, "rev": 3,
  "message": "This tablet has been reported lost. …", "phone": "+61 2 9000 0000",
  "titleEn": "Lost tablet", "titleZh": "丢失的平板",
  "pin": "…", "trackLocation": true,
  "locationIntervalSeconds": 120, "lowBatteryIntervalSeconds": 600, "lowBatteryPercent": 20
}
```

- **读不懂就维持现状**：没有这一节、不是对象、`active` 不是布尔值、`active=true` 但 `caseId` 不是正整数，都既不进也不出，`policyProblems` 报一条。所以**主后台要先上线**：旧版主后台不带这一节，新管家每次心跳都会报「lostMode：策略里没有这一节，维持现状」，不影响别的功能。
- `pin` 只在平板确认之前带，4–16 位数字，别的一律不设并报 `ILLEGAL_ARGUMENT`（空串在系统那里等于清掉密码）。
- `titleEn` / `titleZh`（可不带）：丢失全屏页的大标题。没带或为空用默认的，报失是「Lost tablet / 丢失的平板」，员工未归还是「Please call us / 请联系我们」。旧版管家不认识，直接忽略。主后台按案件理由从策略的 `findDevice.lostNotice` 取（网页端和员工 App 的「查找设备」里改）；只改标题时 `rev` 不变，长连接不会叫醒平板，等下一轮常规同步（约 15 分钟）换上。
- `trackLocation` 不是明确的 `true` 就不定位（「员工未归还」只锁屏和留言）。间隔不在 30–3600 秒用默认 120 / 600，百分比默认 20。

### 进入、改留言、解除（`core/LostMode.kt` 的 `LostModeReconciler`）

每轮同步在执行指令之后核对一次，做过的不重做、没做成的再试。**未解锁（重启后还没输密码）的那一轮也做**，只有高频定位要等解锁。取不到新策略时按缓存的策略走同一套（缓存里没有 PIN，自然不会重设密码）。

1. **进入**：先把案件落盘，再依次设 PIN → 设锁屏留言 → 锁机里允许出锁屏 → 起定位服务 → `lockNow`。只有平板此刻真有锁屏密码才锁、才记时刻，没有密码时 `lockNow` 只是熄屏。每个案件只锁一次：门店凭 PIN 解锁之后不反复锁。
   - 锁屏文字依次是留言、电话、`If found, please call the number above. This device may be recording its location and taking photos.`、「本设备可能正在定位和拍照」；不定位的案件（员工未归还）后两行改成「This tablet is locked. …」「本设备已锁定，请拨打上面的电话」。
   - **平板原来有锁屏密码的会被这个 PIN 换掉**，解除后是没有密码，不会恢复成原来的。
2. **改留言 / 电话**（`rev` 变了）：只重设留言，不重锁、不重设 PIN。
3. **解除**（明确的 `active: false`）：停定位 → 清留言 → 清 PIN → 去掉锁机里的「出锁屏」，锁机与屏幕策略在同一轮里恢复原样（未解锁时解除的，等解锁后的那一轮），再弹一个 10 秒的提示页（`LostReleasedActivity`；未解锁时解除的不弹）。管家没设过 PIN 的案件不碰密码。
   - **PIN 清不掉**：定位和留言照样收，案件号和 PIN 记录留着（锁机不会去碰这个 PIN，锁屏照样出得来），心跳报 `state=ACTIVE, pinCleared=false, pinError=…`，下一轮再试。
   - 总部标「已找回」时会顺带下一条 `reset_lock_password` 兜底。它先执行成功的话，解除时不再清第二次，也不会误报失败。
4. **直接换案件**（先结案再标记，平板没赶上中间那一步）：按新案件重设 PIN、重新锁；新 PIN 没设上之前，平板上旧案件的 PIN 仍由丢失模式管着。
5. 这一轮丢失状态有变化时，跳过装应用、取位置不等新定位，让「已锁 / 已解除」的心跳尽快发出去。

本机状态（`LostRuntime`）存在设备加密存储里，重启后未解锁也能读，里面没有 PIN。状态页在案时多一行案件号和 PIN 设上没有，**不显示 PIN**；状态页上没有能解除丢失模式或清 PIN 的入口。

### 丢失全屏页（`lostmode/LostNotice.kt`，12-07 用户要求加）

在案期间平板一锁屏，就有一张全屏页盖在系统锁屏上面：大标题、留言、横贯屏幕的电话号码，中英文同屏。报失是红底，写明「可能正在定位和拍照」；「员工未归还」是蓝底，不写丢失、也不写定位拍照。这一句按 `trackLocation` 自动显示，总部改不掉。整条底边是「店员：输入 PIN 解锁」，按了由系统出 PIN 键盘，这一页碰不到 PIN。

- **不亮屏、不常亮**，有人自己点亮屏幕才看得到，不多耗电。返回键不收起。
- 系统锁屏上的文字照样设着：全屏页因为任何原因没出来，它就是退路。搭不出来时这一页自己关掉，不让管家崩溃（锁机期间连崩会触发自救、解除锁机）。
- 什么时候弹：熄屏时放到最前面；亮屏时还锁着再放一次；每轮核对后、管家进程起来时补一次。刚开机时要等「开机完成」之后，太早弹系统锁屏的时钟会叠在上面。
- 全屏页盖着时 `KioskController` 不拉桌面页（锁着屏反正锁不上，只会把全屏页挤到后面）；凭 PIN 解锁的那一刻再核对一轮锁机。
- 听「已解锁」的接收器必须是 `RECEIVER_EXPORTED`：这条广播是系统界面发的，标成不导出收不到。

### 和锁机的关系

锁机照常开着，桌面页、应答码、维护模式都能用；下面几处丢失期间不一样，解除后的下一次判定自动恢复：

| 平时 | 丢失期间 | 在哪 |
|---|---|---|
| 锁着时发现有锁屏密码就清掉 | 丢失模式的 PIN 不清，心跳 `kiosk.detail` 写「丢失模式中，保留锁屏 PIN」 | `KioskController.afterLocked` |
| 锁机时关锁屏（`setKeyguardDisabled`） | 不关 | `KioskController.enter` |
| 锁定任务里不出锁屏 | 加 `LOCK_TASK_FEATURE_KEYGUARD` | `KioskRules.lockTaskFeatures` |
| 没锁着、要锁 | 不新锁（前置检查「平板没有锁屏密码」必然不过），`state=BLOCKED`、`detail`「丢失模式中」，不是故障 | `KioskDecider` |
| 策略 `screen.keyguardDisabled` 关锁屏 | 不关，也不报「关锁屏 失败」 | `BaselineApplier.applyScreen` |

应答码「解除锁机」只解开锁机，不碰 PIN：锁屏照样要输。策略开着「插电常亮」时，凭 PIN 解锁后插着电不会自动再锁屏。

### 高频定位（`lostmode/LostTracker.kt`、`core/LostLocations.kt`）

- 前台服务 `LostModeService`（类型 `location`，通知常驻），循环期间持带超时的唤醒锁。每 `locationIntervalSeconds` 取一次；电量低于 `lowBatteryPercent` 且没插电时用 `lowBatteryIntervalSeconds`。取法同「查找设备 › 定位怎么取」，每次都重新取。取不到坐标也记一条（Wi-Fi 和电量同样是线索），`errorCode` 写原因。
- 进程起来、开机解锁后、管家升级后按本机状态恢复；被系统结束后由 `START_STICKY` 拉起。**重启后未解锁时不定位**（服务不支持解锁前运行），心跳 `service=NOT_STARTED`。
- 本机队列最多 2000 条，满了丢最旧的；`seq` 从 1 起，跨案件、跨重启只增不减。取到就传；断网攒着，**重新联网立刻补传**，不等下一次定位。解除后剩下的由之后的同步补传。
- 一批最多 100 条、同一案件、正文不超过 60000 字节，一次最多传 5 批。回 2xx 按 `ackSeq` 删；网络错、401、408、429、5xx 留着下次再传；其它 4xx 丢掉这一批，免得一条坏数据堵死整个队列。
- 主后台回 `active=false` 且说的就是当前案件：只停定位，锁屏和 PIN 不动。
- 起不来不影响别的：缺权限、系统定位关着、被系统拒绝分别报 `NO_PERMISSION`、`LOCATION_OFF`、`FGS_NOT_ALLOWED`，下一轮同步再试。
- **熄屏久了进入 Doze 时的退路闹钟这一期没做**：前台服务在 Doze 里还能不能联网、取位置，要等真机验证清单第 7 条的结果再定。

### 心跳

不在丢失中：`{ "state": "NONE", "userUnlocked": true, "releasedCaseId": 42, "pinCleared": true }`（没解除过时后两项为 `null`）。丢失中：

```json
"lostMode": {
  "state": "ACTIVE", "caseId": 42, "rev": 3, "userUnlocked": true,
  "pinApplied": true, "pinError": null,
  "lockInfoApplied": true, "keyguardInLockTask": true, "lockedAtMs": 1765000000000,
  "service": "RUNNING", "intervalSeconds": 120, "queued": 37, "oldestQueuedAtMs": 1764990000000,
  "lastFixAtMs": 1765000000000, "releasedCaseId": null, "pinCleared": null
}
```

- `pinError`：`NO_TOKEN` / `TOKEN_NOT_ACTIVE` / `REJECTED_BY_SYSTEM` / `SECURITY_EXCEPTION` / `ILLEGAL_STATE` / `ILLEGAL_ARGUMENT`。重置令牌没生效的平板设不上 PIN（见上文「远程重置锁屏密码」）。
- `keyguardInLockTask` 从系统现读，没在锁机时为 `null`；`intervalSeconds` 不定位时为 `null`。
- `service`：`RUNNING` / `NOT_STARTED` / `NO_PERMISSION` / `LOCATION_OFF` / `FGS_NOT_ALLOWED` / `DISABLED`（这个案件不定位）。

### 要在真机上看的

全部没上过真机。丢失全屏页在安卓 16 模拟器上验过（锁机中标记、凭 PIN 解锁、熄屏再亮、覆盖安装、重启后未解锁、现场改文字、横竖屏、解除）；联想 ZUI 和三星 One UI 上能不能盖住锁屏、按钮能不能出 PIN 键盘还要看。方案「真机验证清单」17 项（第 15 项 FRP 这一期不做），重点：

1. 锁机中、未锁机两种情况下设 PIN 是否成功，设完令牌是否仍有效（第 1 项）。
2. **锁定任务里加 `LOCK_TASK_FEATURE_KEYGUARD` 后 `lockNow` 是否真出 PIN 锁屏，输对后是否回到锁机桌面**；已在锁定任务里时改这个功能位能否立即生效（第 2、3 项）。代码在改完后歇 500 毫秒再锁，够不够也在这里看。不通就退到方案 B：丢失期间解除锁机。
3. 锁屏留言在 ZUI、One UI 上显示几行、会不会截断，未解锁时显不显示（第 4 项）。
4. 从同步作业、唤醒通道、开机解锁后拉起 `location` 前台服务会不会被拒（第 5 项）。
5. 亮屏、熄屏、插电、不插电时的实际间隔与耗电；Doze 里还能不能定位和联网（第 6、7 项）。
6. 断网一小时后的补传（第 8 项）；回桌面页、手动同步后 PIN 还在（第 9 项）。
7. 解除：在线、离线凭 PIN 解锁后联网、重启后未解锁三种情况；联想上未解锁时能否清掉 PIN（第 10 项）。
8. 有 PIN、熄屏时远程拍照能否出图，拍完提示与解除提示页能否盖在锁屏上（第 11 项）。
9. 不输 PIN 能否在锁屏的快捷设置里关 Wi-Fi、开飞行模式、关机（第 12 项）；未解锁时同步和心跳是否照常（第 13 项）；输错 PIN 的等待时间（第 14 项）。
10. 正式包自升级时 Play 保护机制会不会拦（第 16 项）；标记、已找回后 `syncNow` 几秒内让平板同步（第 17 项）。

## 已验证与未验证

12-05 在联想 Idea Tab Pro（安卓 16）上用调试包 + 本机模拟接口，经 adb 开通实测通过：

- 登记 → 取策略 → 静默装收银 App（vc20）和 RustDesk（hb7）→ 套基线 → 心跳，全程没有任何确认框，两个应用的安装者都是管家。
- 运行时权限、防卸载、系统更新窗口、用户限制都生效；策略去掉某条限制后会撤销。
- RustDesk 先用 adb 装（安装者不是管家），策略打开 `reinstallIfForeignInstaller` 后被卸载并由管家重装。
- 策略版本号与安装包不符时被拒（`ARTIFACT_REJECTED / VERSION_MISMATCH`），已装版本不动，进入 60 分钟退避，退避期内不再下载。

12-05 晚主后台与 Web 上线后，同一台联想用调试包（adb 开通）连**生产主后台**又走了一遍，登记在测试门店 1042，全部通过：

- Web 生成开通码 → 管家登记 → 取策略 → 静默装收银 App（vc15，约 31 秒）和 RustDesk → 心跳；Web 的列表、详情、保存策略、吊销显示与行为都对。没保存策略之前平板显示「取不到策略：HTTP 404」。
- 覆盖升级 vc15 → vc20 成功。全新安装与覆盖升级都没有被 Play 保护机制拦（这两个版本都是已经装到门店的包）。
- **升级时间段**：目标 vc20、时间段设在当前时间之外时，收银 App 停在 vc15，心跳里 `waitingForUpgradeWindow` 为 `true`、连续失败 0，Web 显示「15 → 20 / 等升级时间段」且不算需处理；把时间段改成包含当前时间后，下一轮同步约 11 秒装上（安装包在等待期间已经下好）。
- 测完下发一份全部关闭的策略、解除管理、卸载、在 Web 上吊销。

还没有验证的：

- **扫码开通这条路**（两个开通页在开机向导里的实际表现）。匿名下载地址和二维码入口已经做了，正式包还没有在真机上扫过一次。两个页面的写法照搬已在联想上通过的试验代码。
- 三星平板。
- 被 Play 保护机制拦下、会话挂起超时这两种结局只有单元测试（按 12-05 实测到的回调原样构造），没有用新包在真机上再触发一次。
- 管家升级自己：12-05 已用正式包在联想上验过（adb 开通装版本 1 → 策略打开自升级 → 自己升到版本 2，设备所有者与登记身份都保留，没有弹 Play 保护机制的框）。调试包带 `testOnly`，设备所有者用安装会话装这类包会不会被系统拒绝没有试过，不能假定可以用调试包验。
- 定时任务被系统叫停后的断点续传。
- 收银 App 报收银机身份的本机接口：规则有单元测试，两个 App 之间的真实调用要等带这个接口的收银 App 原生包出来才能在真机上验。
- **锁机**：12-06 在联想上用调试包验过方案验证清单第 1、3、6、14、17、19、21 项和第 2 项的正常重启（结果、发现的同任务口子和本轮修掉的问题见方案「12-06 联想实测」）。还没验的：禁 USB 调试（要正式包）、蓝牙 / USB / HDMI / Zeller 等外设、换 Wi-Fi、收银 App 里的跳转（收银要先注册）、长按电源与安全模式、管家与收银 App 在锁机下的升级、三星。
- **查找设备（第 1 期）全部没上过真机**，只有本机单元测试（策略解析、Wi-Fi 规整、心跳三节的形状、指令结果、唤醒退避 / 最小间隔 / 无进展退避、位置复用、响铃记录与中断恢复、蜂鸣合成）和编译、lint。要在真机上看的：
  - 有没有 GPS（`adb shell pm has-feature android.hardware.location.gps`）；没有 GPS 的纯 Wi-Fi 平板只靠网络定位。
  - 设备所有者能否给自己授定位三项（尤其后台定位）：`dumpsys package com.hbweb.deviceagent` 里精确、后台定位都是 granted 且带 policy fixed。
  - `setLocationEnabled` 是否生效；加 `no_config_location` 后设置里的定位开关是否变灰；关掉查找设备后两项是否撤回。
  - 室内精度：总部与门店各取 10 次，记下提供者与精度；「谷歌位置信息准确度」默认开没开、关了之后网络定位还能不能用。
  - 后台单次定位：每 15 分钟那一次拿到的是新位置，还是系统只给缓存（`stale`）。
  - 读 Wi-Fi 名称与 BSSID 的老接口在安卓 16 上是否还给真实值。
  - `systemExempted` 前台服务能否从后台拉起（两个服务），通知是否显示。
  - 响铃：插着 HDMI 客显时声音是否从机身出；锁机时全屏页能否弹出、按停后是否回到收银；收银 App 在前台时；开着勿扰（尤其「完全静音」）时；店员把音量调到 0、整机静音时；响完音量是否还原；锁屏（有密码）时全屏页是否盖在锁屏上。
  - 长轮询：主后台重启 / 换容器后能否自动重连；EdgeOne 回源超时的实际值（服务端挂 25 秒是否被提前掐断）；温控 2 级时唤醒通道是否照常；前台服务被系统结束后是否被拉起。
- **远程拍照（第 1 期）全部没上过真机**，只有本机单元测试（策略解析、前置检查顺序、指令结果与 detail、相机错误映射、时序预算、尺寸选择与重压缩档位、JPEG 方向、EXIF 方向解析、判黑、队列淘汰 / 过期 / 清单读写、上传结果分类、心跳 `camera` 一节的形状）和编译、lint。要在真机上看的见上文「远程拍照 › 要在真机上看的」。
- **丢失模式（第 1 期）全部没上过真机，也没和主后台联调过**，只有本机单元测试（策略解析与抹掉 PIN、进入 / 改留言 / 解除 / 解除失败重试 / 换案件的步骤、锁机判定与锁定任务功能位的丢失分支、唤醒通道的 `syncNow` 与退避、位置队列与补传、低电间隔、心跳 `lostMode` 一节的形状）和编译、lint。要在真机上看的见上文「丢失模式 › 要在真机上看的」。

## 这一版没有做的

- **按交易状态放行收银 App 的升级。** 现在的保护是时间段（见上文「升级时间段」），管家仍然不知道是否正在交易：时间段里还在收银的门店（延长营业、24 小时店）照样会被打断，时间段也要靠人选对。**给正在营业的门店下发新的收银 App 目标版本之前，先确认策略里已经打开升级时间段。** 更彻底的做法是由收银 App 在空闲时放行，还没做。
- 收银 App 自己的「发现新版本」提示在受管平板上没有改（仍会提示用户自己升级）。**锁着时它能用**：系统安装器固定在锁定任务名单里（`KioskRules.SYSTEM_INSTALLER_PACKAGES` + 平板上解析到的系统安装器；12-07 用户要求「锁机模式不能阻拦 App 自己更新」，之前名单里没有它，点更新被系统拦下、没反应）。管家静默安装被 Play 保护机制拦下时，这条店员点「安装」的路就是兜底；**锁着时经安装器升级还没上过真机**。策略里**别开** `no_install_unknown_sources`（现行策略没开）：开了收银 App 不是特权应用，安装器会直接显示「管理员已禁止」。
- 二维码里带门店 Wi-Fi。现在由开通的人在向导里自己选网络、输密码。

- 远程命令（重启、锁屏、立即检查更新、解除管理）——第 4 期。**正式包目前没有远程解除管理的办法**，开通后要退出只能恢复出厂。
- 把日志送到主后台的日志接口——等接口那边给管家开了项目码再接。
- 丢失模式里没做的：Doze 退路闹钟、重启后未解锁时的定位、室内定位、恢复出厂保护（FRP）、远程抹除。
- 锁机里没做的：主管码临时解锁（只做了总部应答码）；系统设置只能整包放行或不放行，不能只放几页；联网时远程下达「维护 / 解除」指令（现在靠改策略或应答码）。
