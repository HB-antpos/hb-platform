# 安卓平板「设备管家」：用设备所有者（Device Owner）管理门店平板

> 状态：方案，**未实现**。第 0 步真机验证已于 12-05 完成（原生安卓 16 模拟器、三星 Tab S10+、联想 Idea Tab Pro），结果见「第 0 步结果」。二维码开通已于 12-05 在联想实测通过（见「二维码开通实测」），三星未测。同日发现 **Play 保护机制会拦 DO 的静默安装**，并且谷歌对开通用的 DPC 有一份白名单（见「Play 保护机制与 DPC 白名单」），**路线要据此重新拍板**。分期待拍板。

## 目标

门店安卓平板（三星、联想都要覆盖）开通一次之后：

- 收银 App 与公司版 RustDesk 的**安装、升级不再需要店员点确认**；
- 公司版 RustDesk 装上后**不被「受限制的设置」拦**；
- 运行时权限预先授好，系统更新只在凌晨装，店员不能卸载收银 App、不能恢复出厂；
- 后续可以把平板锁成只能用收银，并支持总部远程重启。

做法是新增一个很小的独立 App「HB 设备管家」，让它成为平板的**设备所有者**（Android Enterprise 的 Device Owner，下称 DO）。

## 结论先行

| 问题 | 结论 |
|---|---|
| DO 能不能让 RustDesk 不被「受限制的设置」拦 | **能，但只有一种装法有效**：由 DO **亲自全新安装**，并且不声明「本地文件 / 下载文件」来源。三星、联想真机都验证了。 |
| 收银 App 继续自己装 RustDesk 行不行 | **不行**。带谷歌服务的安卓 16 真机上，普通 App 安装一律受限，改来源声明没用；平板已受管但由别的 App 安装也照样受限；系统也不提供「委托安装」。 |
| 已经装好且受限的 RustDesk 能不能靠 DO 覆盖安装解除 | **不能**（三星实测）。要么先卸再由 DO 全新装，要么人工放行一次。恢复出厂重新开通的平板没有这个问题。 |
| DO 能不能替店员打开无障碍、悬浮窗、电池优化、录屏授权 | **都不能**。这四项仍要人点（录屏授权每次重启后都要再点）；其中电池优化可以改公司版 RustDesk 绕开。 |
| DO 静默安装会不会被 Play 保护机制拦 | **会**（联想实测）。收银 App 被拦，要人点「仍要安装」才装得上，而且不记住这次选择；RustDesk 和替身包没被拦，原因没查清。没有查到 DO 能关掉它的接口。 |
| DO 能做什么 | 静默装 / 升级 / 防卸载、授运行时权限、系统更新窗口、禁恢复出厂、锁定任务模式（锁机）、远程重启与锁屏。 |
| 三星和联想要不要两套 | **不用**。两台真机行为一致，用的都是安卓标准接口。 |
| 怎么成为 DO | 只能在**恢复出厂后的开机向导**里设（扫二维码），或在没有任何账号的平板上用 adb 设。存量平板要逐台恢复出厂。 |

## 现状对照

| 环节 | 现在 | 上设备管家之后 |
|---|---|---|
| 装 / 升级收银 App | 收银 App 下载，店员在系统安装器点确认 | 管家静默安装 |
| 装 / 升级公司版 RustDesk | 收银 App 下载，店员点确认；装完被受限设置拦，要去「应用信息 › 允许受限制的设置」放行 | 管家静默安装，不受限 |
| RustDesk Input 无障碍开关 | 店员手动打开 | 仍要手动打开一次 |
| 悬浮窗、电池优化 | 向导引导店员逐项点 | 悬浮窗仍要点；电池优化改 fork 免掉（待做） |
| 录屏授权 | 服务启动时点一次，重启后再点 | 不变 |
| 通知、蓝牙、相机等运行时权限 | 店员逐个同意 | 管家预先授好 |
| 系统更新 | 随时弹，12-02 盖住过录屏授权框 | 只在凌晨窗口安装 |
| 卸载收银 App、恢复出厂 | 店员可以做 | 禁止 |
| 退出收银、乱改设置 | 可以 | 三期锁机后不可以 |
| 远程重启 | 不能 | 可以 |

## 路线选择

| | 自建 DO（本方案） | 谷歌托管（Android Management API） | 商用 MDM |
|---|---|---|---|
| 谁当 DO | 自己的「设备管家」 | 谷歌的 Android Device Policy | 厂商的 App |
| 装自家 APK | 复用版本中心，自己静默装 | 要上架企业版应用商店的私有应用，或接入其自定义应用 SDK（仍需先从企业版商店装一个扩展 App） | 上传厂商后台 |
| 设备登记 | 复用现有设备身份与门店归属 | 谷歌一套、我们一套，要同步 | 手工对应 |
| 三星 + 联想 | 一套 | 一套 | Knox 只管三星 |
| 成本 | 开发与维护 | 免费，但要绑定谷歌企业 | 按台按月收费 |
| Play 保护机制与 DPC 白名单 | 自建 DPC 不在谷歌的白名单里；DO 装的包会被 Play 保护机制拦（12-05 实测） | DPC 是谷歌自己的，应用经企业版商店分发（未实测） | 看厂商的 DPC 是否在白名单；自家 APK 同样可能被拦 |

选自建。理由：门店平板数量少、品牌混用、版本中心与设备登记都是现成的，自建能把「装包、策略、设备清单」收在一处。

**12-05 之后这个选择要重新看。** 当天查到两条谷歌侧的约束（详见「Play 保护机制与 DPC 白名单」）：开通时只放行谷歌批准过的 DPC，自建的不在名单里；DO 装的包照样过 Play 保护机制，收银 App 已经被拦。按谷歌的说法，这两条在谷歌托管路线上都不构成问题，但我们没有实测过。动手做第 1 期之前建议先做三件事，再拍板：

1. 测完三星的扫码开通。
2. 给「收银 App 被拦」找到一个验证过的解法。
3. 花半天把谷歌托管路线实际跑一遍：开通一台、装上私有应用、看 RustDesk 是否受限。

**何时重新评估**：平板数量明显变多、需要无人值守的远程画面（只有厂商 SDK 做得到）、三星实测发现它的开机向导不接受自建 DO 的二维码（联想已通过，见「风险与待验证」第 1 条）、或上面两条谷歌侧约束找不到稳定解法。

## 设计

### 1. 设备管家 App（新建，纯 Kotlin）

- 位置 `apps/device-agent-android/`，包名 `com.hbweb.deviceagent`，显示名「HB 设备管家」。**不放进收银 App**：DO 身份不恢复出厂换不掉，不能让收银 App 的发版节奏、签名或崩溃拖垮管理通道；开机向导要下载 DO 的安装包，186 MB 的收银包也太大。
- 不用 React Native / Expo，没有业务界面，只有开通页和一个只读状态页。目标是安装包几百 KB、几乎不需要改。
- 独立签名证书，**一旦发出永远不能换**（换了只能恢复出厂）。证书与口令的保管方式同公司版 RustDesk。
- 构建两种：正式包；调试包带 `android:testOnly="true"`，可用 `dpm remove-active-admin` 撤掉，不必每次恢复出厂（第 0 步就是这么测的）。

组成：

| 部件 | 做什么 |
|---|---|
| `DeviceAdminReceiver` + `device_admin.xml` | 承载 DO 身份 |
| 开通页（响应 `GET_PROVISIONING_MODE`、`ADMIN_POLICY_COMPLIANCE`） | 开机向导里被系统调起：向中心登记本机、装好收银 App 与 RustDesk、套用基线策略，全部完成才放行向导 |
| 策略执行 | 定时向中心拉策略（默认 15 分钟一次），比对后只做差异 |
| 安装器 | `PackageInstaller` 会话。**不调用 `setPackageSource`**；先核对 SHA-256、包名、版本号、签名证书，再提交。允许安装的包名与对应的签名证书**写死在管家里**（收银 App、RustDesk、管家自己），中心只能在这个名单内指定版本。校验逻辑照搬 `hb-app-installer` 的 `HBAppInstallerSignerPolicy` |
| 命令执行 | 重启、锁屏、立即检查更新、解除管理（`clearDeviceOwnerApp`） |
| 上报 | 心跳带：管家版本、是否 DO、已套用的策略版本、各受管应用的版本、系统版本与补丁日期、最近一次安装结果 |

安装规则（都来自第 0 步实测）：

1. 受管应用一律由管家**全新安装**；发现某应用是别的安装者装的且需要受限设置（目前只有 RustDesk），策略里标 `reinstallIfForeignInstaller`，管家先卸再装。卸载会丢掉 RustDesk 的 ID 与配置，所以这一步只在开通时或总部明确下发时做，不自动做。
2. 不声明安装来源。
3. 管家自己的升级也走同一条路（同签名覆盖安装）。**管家升级必须按设备灰度**，先 1042。
4. 对收银 App 只做覆盖安装，**任何情况下都不卸载**：收银机注册用的安装标识和未同步的本地数据都在它的私有存储里，卸载即丢。

构建与发布：

- 普通 Gradle 工程，不走 EAS（EAS 面向 Expo / React Native 工程，版本中心的 webhook 也只登记收银 App 的包）。
- PR 检查：在 `scripts/ci/plan.mjs` 与 `scripts/ci/run-android-component.sh` 里加一个安卓组件，做法同 `pos-handheld-android`（编译调试包 + 单元测试）。
- 正式包在本机用正式证书签出，上传到制品目录后改配置生效。仓库里目前没有任何出正式安卓包的 CI，本方案不新增。

### 2. 开通

**新平板或恢复出厂后的平板**：欢迎页连点 6 次 → 扫二维码 → 系统连 Wi-Fi、下载管家、设为 DO → 管家的开通页接手。

二维码内容（都是系统标准字段）：

| 字段 | 值 |
|---|---|
| `android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME` | `com.hbweb.deviceagent/.AdminReceiver` |
| `…PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION` | 管家安装包的 HTTPS 地址，必须能匿名下载（向导不带凭据） |
| `…PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM` | 管家签名证书的 SHA-256（URL 安全的 Base64，不是十六进制） |
| `…PROVISIONING_WIFI_SSID` / `_PASSWORD` / `_SECURITY_TYPE` | 门店 Wi-Fi |
| `…PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED` | `true` |
| `…PROVISIONING_ADMIN_EXTRAS_BUNDLE` | 一次性开通令牌、门店号 |

- 二维码在 Web 管理端按门店**临时生成**：里面有门店 Wi-Fi 密码和开通令牌，令牌短时有效、只能用一次，页面不落库、不提供下载。
- 不设置 `PROVISIONING_SENSORS_PERMISSION_GRANT_OPT_OUT`，否则管家不能预授相机这类权限。
- 恢复出厂前**必须先移除平板上的谷歌 / 三星账号**，否则重置后会被账号锁（要求登录原账号）。

**不想恢复出厂的平板**：移除全部账号后 `adb shell dpm set-device-owner com.hbweb.deviceagent/.AdminReceiver`。第 0 步两台真机都是这样设的；有账号时系统直接拒绝（`Not allowed to set the device owner because there are already some accounts on the device`）。这条路要接电脑，只适合总部手里的平板。

### 3. 中心接口

管家**直连主 API**，不经过 POS API。收银 App 查安装包版本本来就是这么做的（平板能访问这个域名）；而远程协助那条「平板 → POS API → 中心」的通路要求先有收银机身份——开通时收银 App 还没注册，管家手里没有设备授权码，过不了 POS API 的设备认证。

**现有部件对照**（12-05 逐项核对过代码）：

| 需要的东西 | 现有的 | 管家怎么用 |
|---|---|---|
| 收银 App 安装包 | `MobileAppBuild` 表，由 EAS webhook 登记；`GET api/mobile-app-builds/pos-ipad/android-latest` 匿名返回下载地址、SHA-256、构建号；文件在腾讯云 COS | 直接复用。下载地址只认收银 App 现有白名单里的那个 COS 桶 |
| 收银 App 的签名证书 | 服务端**没有配置**；收银 App 自更新时只要求「与本机已装的签名一致」 | 恢复出厂的平板上没有已装的可比，所以证书指纹写死在管家里（见第 1 节） |
| RustDesk 安装包 | `RemoteMaintenance:AndroidRustdeskArtifact`（版本号、SHA-256、包名、证书指纹）；下载接口要内部密钥，只有 POS API 能调 | 元数据复用这份配置；下载新增一个凭管家凭据的接口 |
| 管家自己的安装包 | 无 | 新增，照 RustDesk 的做法：文件放制品目录，配置里写版本号与 SHA-256。另需一个**匿名**下载地址给开机向导用（向导不带任何凭据，完整性靠二维码里的证书校验值） |
| 设备身份 | `POSM_设备注册信息表` + `AppUpdateDeviceIdentityValidator`，认的是设备授权码和收银 App 自己生成、存在私有安全存储里的安装标识 | 用不上（管家读不到收银 App 的私有存储）。新建「受管平板」表，管家用自己的凭据 |
| 按门店 / 单台放量 | `MobileAndroidNativeUpdatePolicy` 与它的目标表：`TargetScope`（all / stores / devices）、`PolicyVersion` + `ExpectedPolicyVersion`（不一致回 409） | 表新建，建模与并发做法照搬 |
| 日志 | `POST api/system/logs/ingest`，请求头 `X-Log-Project` + `X-Log-Key` | 在 `ApplicationLogging:Projects` 加一个项目码 |
| 管理端页面 | 无 | 新增 |

**新增的接口**（都在主 API）：

- 管家用：登记、取策略、心跳、取命令与回执、下载 RustDesk 安装包。
- 管理端用：受管平板列表、生成开通二维码、改策略、发命令。

**登记**：管家拿二维码里的一次性令牌换本机凭据，凭据存本机密钥库，此后的请求用它证明身份。系统在开通时会把硬件序列号直接交给管家（联想实测），登记时一并上报，用来在恢复出厂后认出同一台平板。

**与收银机对上号**：收银 App 注册成功后，经一个只认对方签名证书的本机接口把门店号与设备号告诉管家，管家随心跳上报，中心据此把「受管平板」和 `POSM_设备注册信息表` 里的收银机对上。这个关联只用于列表显示和选择放量范围，不作为任何授权依据。

**策略**：中心按「全局 → 门店 → 单台」算出每台平板的生效策略，下发一份带版本号的 JSON；管家比对后只做差异。

```json
{
  "policyVersion": 3,
  "apps": [
    { "package": "com.hbweb.posipad", "versionCode": 22, "sha256": "…", "url": "…",
      "blockUninstall": true, "runtimePermissions": ["android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA"] },
    { "package": "com.hbweb.rustdesk", "versionCode": 6707, "sha256": "…",
      "blockUninstall": true, "reinstallIfForeignInstaller": false }
  ],
  "systemUpdate": { "type": "windowed", "startMinutes": 120, "endMinutes": 240 },
  "restrictions": ["no_factory_reset"],
  "kiosk": { "enabled": false }
}
```

- 策略里不带签名证书：证书以管家内置名单为准，中心只能在名单内指定版本。
- 收银 App 的目标版本默认跟随版本中心最新的正式包，也可以钉到某个构建号；现有的「最低支持构建号」强制升级策略不变，继续作为兜底。

**命令**：每条带编号与过期时间，管家执行后回执。一期只做重启、锁屏、立即检查、解除管理。**不做远程抹除**。

**Web 管理端**：受管平板列表（门店、型号、管家版本、策略版本、各应用版本、最后在线）、生成开通二维码、改策略、发命令。新权限码按现有规矩补数据库行与移动端文案。

### 4. 收银 App 与公司版 RustDesk 的配合

**收银 App**（原生模块要加函数，**需要重建原生包**，PR 标题按规范注明）：

- 用 `DevicePolicyManager.isDeviceOwnerApp("com.hbweb.deviceagent")` 判断本机是否受管。
- 注册成功后把门店号与设备号告诉管家（见第 3 节）。
- 受管时：远程协助卡片不再提供「下载并安装」，只显示版本与「由设备管家管理」；向导只保留仍要人点的步骤（无障碍、悬浮窗、录屏授权）；收银 App 自己的「发现新版本」提示改成「将由设备管家自动更新」。
- 不受管时：一切照旧，包括 #1590 / #1595 的放行引导。两种状态长期并存，直到存量平板迁完。
- 顺带更正：`HBRemoteAssistModule.commitInstallSession` 的注释写增强确认模式「在系统未配置可信安装器名单（AOSP 默认为空）时同样放行」，这只在纯 AOSP 上成立，与两台真机不符，实现时改掉。

**公司版 RustDesk**（fork，构建号 hb8）：

- 登记接口的可信调用方加上管家的签名证书，使管家能在开通页直接调「启动服务」。
- 开机自启不再要求「忽略电池优化」（DO 给不了这一项），或在受管时跳过这项检查。
- 目标系统版本从 33 提到当前版本。12-05 一个目标版本为 33 的测试包被 Play 保护机制以「针对旧版 Android 开发」直接拦掉，报错与 12-02 那次 RustDesk 安装被拦一字不差。

### 5. 锁机（三期）

- 管家把收银 App、RustDesk、管家自己加入锁定任务名单，把收银 App 设为默认桌面。
- 模拟器实测：名单里不放系统界面，录屏授权框照常弹出、能选「整个屏幕」、授权后锁定不退出。
- **必须留后门**：主管码在收银 App 里申请临时退出（收银 App 通知管家解除若干分钟）；总部下发命令解除；收银 App 连续启动失败时管家自动解除。
- 锁机后店员进不了系统设置。蓝牙扫码枪配对、Wi-Fi 切换、HDMI 客显这几件事要先确认在锁机下还能做，再决定名单与放行项。

## 安全

- DO 权力很大：管家只做上面列出的事，不读业务数据、不采集个人信息，日志只进中心日志。
- 装包前四项全核：SHA-256、包名、版本号（不允许降级）、签名证书。任何一项不符都不提交安装会话。签名证书以管家内置名单为准，中心即使被攻破也换不了证书、装不了名单外的包。
- 开通令牌一次性、短时有效、绑定门店；二维码不落库。
- 取策略、取命令都要求本机凭据；管理端改策略、发命令都记录操作人与时间。
- 管家安装包的匿名下载地址不算泄密（安装包本身不含凭据），但日志写入密钥会随包分发，权限只能是「写入本项目日志」。
- 一期**不开**「禁用调试功能」，保留 adb 作为排障与救急手段；门店全部迁完后再评估。
- 管家有能力远程打开无线调试（联想实测），配对过的电脑随后可以直接连。这等于一条远程控制通道：正式的管家要么不提供这个能力，要么把它做成一条有审计、会自动关闭的命令，不能默认开着。
- 策略与管家升级都先 1042，再逐店放量。

## 存量平板迁移

每台平板一次现场操作：

1. 确认收银 App 没有待同步单据。
2. 移除平板上的谷歌 / 三星账号。
3. 恢复出厂 → 扫二维码开通 → 管家装好收银 App 与 RustDesk。
4. 收银 App 重新注册；走向导点完无障碍、悬浮窗、录屏授权。
5. 总部从地址簿连一次，确认能看能点。

顺序：0047 → 1042 其余测试机 → Glendale（联想）→ Kotara、Waratah。

恢复出厂的连带影响：

- RustDesk ID 会变，旧地址簿条目要清。
- 收银机的设备号按注册时刻生成（`POS_门店_时分`），重新注册会换号。钉到单台的热更新、安装包灰度目标都要跟着改；能把旧登记换绑到新安装就优先换绑（见「风险与待验证」第 6 条）。

## 分期

| 期 | 内容 | 验收 |
|---|---|---|
| 0（已完成） | 真机验证 | 见下节 |
| 1 | 管家 App：开通、静默装 / 升级三个包、授运行时权限、系统更新窗口、防卸载、禁恢复出厂、心跳；中心登记 / 策略 / 安装包接口；Web 最小页面；构建与签名 | 一台三星、一台联想从恢复出厂到收银可用，全程不出现安装确认框；RustDesk Input 可直接打开 |
| 2 | 收银 App 识别受管状态（要重建原生包）；RustDesk hb8 | 受管平板上向导只剩三步；重启后 RustDesk 自动恢复到「等录屏授权」 |
| 3 | 锁机 | 店员退不出收银；后门三条都验证过 |
| 4 | 命令；存量平板迁移 | 各店迁完 |

第 1 期的验收有一个已知障碍：收银 App 会被 Play 保护机制拦（见「Play 保护机制与 DPC 白名单」）。不先解决，「全程不出现安装确认框」做不到。

## 第 0 步结果（12-05）

环境：原生安卓 16 模拟器（纯 AOSP 镜像）；三星 Tab S10+（SM-X820，安卓 16 / One UI 8.5，POS_1042_0047）；联想 Idea Tab Pro（TB373FU，安卓 16 / ZUI 17.5.10.095）。DO 用一个带 `testOnly` 的最小测试 App，经 adb 设定；测完全部撤销并卸载。三星上用一个带空无障碍服务的替身包，没有动平板上真正的 RustDesk；模拟器与联想上装的是真 RustDesk hb7。

**受限制的设置**（「—」表示没测）：

| 安装方式 | 模拟器 | 三星 | 联想 |
|---|---|---|---|
| 普通 App 安装，不声明来源 | 不受限 | 受限 | 受限 |
| 普通 App 安装，声明「商店」或「其他」 | — | 受限 | — |
| **DO 全新安装，不声明来源** | 静默，不受限 | 静默，不受限 | 静默，不受限 |
| DO 全新安装，声明「本地文件」 | 受限 | 受限 | — |
| 平板已有 DO，由另一个普通 App 安装 | — | 受限 | — |
| 已受限的包被 DO 覆盖安装 | — | 仍受限 | — |

- **模拟器不能代表真机**：纯 AOSP 镜像对「不声明来源」放行，两台带谷歌服务的真机都不放行。两台真机的 `/system/etc/sysconfig/enhanced-confirmation.xml` 都是空名单，相关开关与模拟器一致，AOSP 的判定源码（`EnhancedConfirmationService`，android16-qpr2）里也没有任何设备所有者逻辑。推断差别来自谷歌随系统更新单独下发的权限模块，未进一步证实。
- 委托安装不可用：公开接口里没有对应的委托范围，硬传会报 `Unexpected delegation scopes`。

**其他能力**：

| 能力 | 结果 | 在哪测的 |
|---|---|---|
| 授运行时权限（通知、录音） | 能，直接变为已授予 | 模拟器、联想（通知） |
| 授悬浮窗 | 不能，接口返回 false | 模拟器 |
| 直接打开无障碍服务 | 不能，`Device owners cannot update enabled_accessibility_services` | 模拟器 |
| 免电池优化 | 不能，没有公开接口；设「禁止用户管控」后仍不算 | 模拟器 |
| 系统更新限定窗口、防卸载、禁恢复出厂 | 能 | 模拟器 |
| 锁机下弹录屏授权 | 能弹，仍要人点 | 模拟器 |
| 有账号时设 DO | 系统拒绝；移除账号后一次成功 | 三星 |

**Play 保护机制**：三星上普通 App 安装一个目标版本为 33 的新包被直接拦掉；同样的包目标版本改为 36 后变成「建议扫描」，扫描通过即可安装。之后 DO 静默安装另一个目标版本为 33 的包没被拦，但随后普通 App 装它也没被拦（当时谷歌账号已移除），**这项对照没有结论**，不能认为 DO 能绕过 Play 保护机制。同日稍后在联想上有了结论：DO 绕不过，见「Play 保护机制与 DPC 白名单」。

## 二维码开通实测（12-05，联想）

联想 Idea Tab Pro 恢复出厂 → 欢迎页连点 6 次 → 扫码。测试用的 DPC 不带 `testOnly`、不可调试，带 `GET_PROVISIONING_MODE` 与 `ADMIN_POLICY_COMPLIANCE` 两个页面；安装包放在同一局域网的一台电脑上（HTTP）。二维码只带组件名、下载地址、签名校验值、保留系统应用、附加参数，没带 Wi-Fi。

| 观察点 | 结果 |
|---|---|
| 向导是否接受自建 DPC | 接受。向导用系统下载器从二维码里的地址取包，装上并设为 DO（没有测校验值不符的情况） |
| 下载地址用 HTTP | 可以。三星、联想的开通组件都声明允许明文，校验文案是「Only HTTP and HTTPS URLs are allowed」。正式环境仍用 HTTPS |
| 附加参数 | 开通页、合规页都收到了二维码里的全部字段 |
| 序列号 | 开通页的参数里直接带 `PROVISIONING_SERIAL_NUMBER`；成为 DO 后 `Build.getSerial()` 也能读到，两者一致 |
| 合规页里静默装包 | 替身包约 1 秒、真 RustDesk hb7（28 MB）约 3 秒，都是 `INSTALL_SUCCEEDED`，没有确认框；不需要「安装未知应用」权限 |
| 合规页里授运行时权限 | RustDesk 通知权限授予成功 |
| 耗时 | 从向导开始下载到合规页放行约 22 秒 |
| 开通后 RustDesk 是否受限 | **不受限**。无障碍设置里 RustDesk Input 显示「已关闭」，点进去是正常的开关页；安装者记为测试 DPC、来源为未声明 |
| Play 保护机制 | 开着（平板无谷歌账号）。这一次没有拦测试 DPC、替身包和目标版本为 33 的 RustDesk；同日用 adb 开通的预演里收银 App 被拦，见「Play 保护机制与 DPC 白名单」。有谷歌账号时是否不同仍无结论 |
| 向导结束后的状态 | 无账号、向导完成、DO 为测试 DPC；系统应用按二维码要求保留 |

开通后继续在这台平板上测的：

| 能力 | 结果 |
|---|---|
| 管家静默升级自己 | 成功（同签名会话安装，版本 1 → 3），DO 身份保留 |
| 远程重启 | `reboot()` 成功 |
| 开机自启 | 重启后约 55 秒收到开机广播，DO 身份仍在 |
| 重启后重新打开无线调试 | 可以。系统每次开机都会关掉无线调试；管家用 `setGlobalSetting` 把它打开后，之前配对过的电脑不用重新配对就能连上 |
| 锁屏 | `lockNow()` 可用 |
| 解除管理 | 不带 `testOnly` 的 DO 自己调 `clearDeviceOwnerApp()` 成功，之后可正常卸载 |
| 恢复出厂前后的标识 | `getEnrollmentSpecificId()` 是同一个值 |

测完已解除管理并卸载全部测试包，平板无账号、无设备所有者。

## Play 保护机制与 DPC 白名单（12-05）

### 实测：DO 的静默安装会被 Play 保护机制拦

联想 Idea Tab Pro（安卓 16，Play 商店 54.7.11，谷歌服务 25.38.30，无谷歌账号，Play 保护机制开着）。这一轮是给三星实测做的预演：用 adb 把测试 DPC 设为 DO，再让它依次静默安装三个包。

| 安装包 | 目标版本 | 清单里申报的敏感项 | 结果 |
|---|---|---|---|
| 替身包（9 KB） | 36 | 无 | 没拦 |
| RustDesk hb7（28 MB） | 33 | 无障碍服务、悬浮窗 | 没拦 |
| 收银 App vc21（186 MB） | 36 | 安装未知应用、悬浮窗 | **被拦** |

被拦时 Play 商店弹出「Google Play 保护机制」对话框：「为了保护您的设备，系统已屏蔽应用 / HB POS / Play 保护机制之前未检测到此开发者提供的应用，它可能不安全。」明面上只有「知道了」一个按钮，「仍要安装」藏在「更多详情」里。

| 操作 | 结果 |
|---|---|
| 不点 | 安装会话一直挂着，DO 收不到任何回调（测试包等满 240 秒后按超时处理） |
| 更多详情 → 仍要安装 | `INSTALL_SUCCEEDED`，安装者记为 DO |
| 知道了 | 会话以 `-22`（`INSTALL_FAILED_VERIFICATION_FAILURE`，「Install not allowed」）结束 |
| 卸载后由 DO 再装同一个包 | **又弹一次**，不记住上次的「仍要安装」 |

没测的：覆盖升级（平板上已装着旧版）时是否再弹；平板登录谷歌账号后是否不同；三星上是否一样；在开机向导的合规页里弹出来是什么样。

为什么只拦收银 App，没查清。谷歌开发者指南列出的触发条件里，「侧载来源 + 申报短信 / 通知监听 / 无障碍」和「目标版本过低」这两类都对不上：申报了无障碍、目标版本 33 的 RustDesk 没被拦，没申报这些、目标版本 36 的收银 App 反而被拦。对话框文案指向的是「没见过这个开发者」。

### 谷歌的书面规则

- **Play 保护机制扫描设备上所有已装应用，包括经 EMM 安装的**（[Android Enterprise 帮助：Google Play Protect](https://support.google.com/work/android/answer/15162069)）。与上面的实测一致。这一页只说管理端可以强制开启它，没有说可以关；我们也没有查到 DO 能关掉它的接口。
- **开通时只放行谷歌批准过的 DPC**：没获批准的 DPC 在开通安装那一步会被拦，提示同样是「App blocked to protect your device」（[Approved Android Enterprise device policy controllers allowlist](https://support.google.com/work/android/answer/16694822)、[Developer Guidance for Google Play Protect Warnings](https://developers.google.com/android/play-protect/warning-dev-guidance)）。页面没写从哪个版本开始执行，没写公司自用的 DPC 是否豁免，也没给申请入口，只给了一个申诉表。
- 社区里的情况：2025 年 5 月起有人报告安卓 15、随后三星安卓 14 上自建 DPC 扫码开通被拦；有人去掉通知监听 / 短信权限后恢复，有人申诉后被放行但没收到任何通知（[讨论一](https://www.androidenterprise.community/android-enterprise-general-discussions-3/play-protect-blocking-custom-dpc-apps-how-to-get-approval-or-alternatives-1271)、[讨论二](https://www.androidenterprise.community/android-enterprise-general-discussions-3/issue-play-protect-blocks-dpc-installation-during-qr-provisioning-on-android-14-one-ui-6-1-1592)、[Bayton 的说明](https://bayton.org/android/android-enterprise-faq/play-protect-blocked-my-dpc-why/)）。点名报告过被拦的品牌只有三星。
- 申诉：[Play Protect 申诉表](https://support.google.com/googleplay/android-developer/contact/protectappeals)，要填安装包的 SHA-256；据表单页说明，提交后不会收到回复。
- 相关的另一件事：2026-09-30 起执行的「开发者身份验证」，对受管设备（完全托管或工作资料）上由 EMM 分发的私有应用豁免（[Android developer verification for private apps](https://support.google.com/work/android/answer/17266330)）。它和 Play 保护机制的拦截是两回事。

### 对方案的影响

1. **自建 DPC 的扫码开通今天在联想能过，但按书面规则它属于没获批准的 DPC。** 测试 DPC 只申报了联网、读序列号、开机自启三项权限，没碰谷歌点名的敏感权限，这可能是它没被拦的原因（推断，没证实）。谷歌随时可以收紧；一旦收紧，新平板和恢复出厂的平板都开通不了。用 adb 开通是否受同一份白名单约束，没有查到说法；12-05 三台设备上用 adb 开通都成功。
2. **管家装收银 App 会被拦**，所以第 1 期验收里的「全程不出现安装确认框」目前做不到。锁机之后（第 3 期）更麻烦：弹窗可能根本点不到，别家 MDM 的论坛里有同类报告（[Hexnode](https://www.hexnode.com/forums/topic/android-enterprise-apk-stuck-at-initiated-in-kiosk-mode-due-to-play-protect/)）。不管最后怎么解，管家都要把「会话挂起、没有回调」当成一种正常结果来处理：超时、上报、不能重试成死循环。
3. 可能的解法，**都没验证过**：
   - 提交申诉表，请谷歌放行收银 App。按安装包哈希提交，每个新版本是否都要重提不清楚。
   - 用同一把签名把收银 App 上到 Google Play（哪怕只是内部测试轨道），让 Play 认识这个开发者。
   - 改走谷歌托管路线：DPC 是谷歌自己的，应用以私有应用经企业版商店分发。
   - 逐台手动关掉 Play 保护机制。不建议：它是整台平板的防线，而且恢复出厂后又会自己打开。

## 风险与待验证

1. **二维码开通只在联想实测过**（通过，见上一节），三星没测。三星的开通组件（`com.android.managedprovisioning`）与联想是同一个安卓 16 标准组件，但向导外壳是三星自己的，要实测才算数；0047 是已注册的收银机，恢复出厂有代价。不通过的话退到「总部用 adb 开通后再发往门店」，或改走谷歌托管路线。
2. 锁机、防卸载、系统更新窗口、禁恢复出厂只在模拟器上测过。
3. 「DO 覆盖安装不解除受限」只在三星测过。
4. 管家静默升级自己、远程重启、锁屏、`clearDeviceOwnerApp` 解除管理：12-05 在联想实测可用，三星未测。管家开机后拉起 RustDesk 服务没有实测（只验证了管家自己能收到开机广播）。
5. 蓝牙、相机权限的预授只是按接口推断，没有实测。
6. 收银 App 的「硬件识别码」是它自己生成的安装标识，恢复出厂即丢，收银机要重新注册。POS API 已有 `api/v1/devices/reregister` 和激活码的 `rebind` 接口，是否正好能把旧登记换绑过来、设备号能否保留，语义还没核对。
7. 恢复出厂前后认出同一台平板：联想实测 DO 能读硬件序列号，`getEnrollmentSpecificId()` 也保持不变。三星未测。
8. 管家出问题的后果比普通 App 重：升级装坏了没有别的 App 能救，只能 adb 或恢复出厂。所以管家要小、少改、灰度发。
9. **Play 保护机制会拦管家的静默安装**：12-05 联想实测，收银 App 被拦，要人点「仍要安装」，而且不记住选择（见「Play 保护机制与 DPC 白名单」）。解法都没验证过；覆盖升级时是否再弹、三星是否一样也没测。
10. 管家的正式包不走 EAS，构建、签名、上传、改配置是一条新的手工流程，要写进发布手册。
11. **谷歌的 DPC 白名单**：按书面规则，没获批准的自建 DPC 不该通过扫码开通。联想 12-05 能过，不代表三星能过，也不代表以后一直能过。没有查到公司自用 DPC 的申请入口。

## 不在本期

- 无人值守的远程画面（录屏授权免点）：标准接口做不到。
- iPad、手持端、Windows 收银机。
- 远程抹除。
- 替代热更新：JS 热更新照旧，管家只管原生包。

## 相关

- [`2026-11-29-android-tablet-rustdesk-remote-assist.md`](2026-11-29-android-tablet-rustdesk-remote-assist.md)、[`2026-12-01-android-tablet-rustdesk-address-book.md`](2026-12-01-android-tablet-rustdesk-address-book.md)
- #1590（会话安装）、#1595（安卓 16 受限设置判定）、#1545（安卓安装包按门店 / 单台灰度）
- 现有实现：`services/backend/BlazorApp.Api/Controllers/MobileAppBuildsController.cs`、`Services/MobileAndroidNativeUpdatePolicyService.cs`、`Services/RemoteMaintenanceOptions.cs`；`apps/pos-wpf/src/Hbpos.Api/Services/AppUpdateDeviceIdentityValidator.cs`、`Services/DeviceService.cs`；`apps/pos-ipad/src/features/app-updates/android-apk-update-service.ts`、`modules/hb-app-installer/`、`modules/hb-remote-assist/`
- 安卓文档：DevicePolicyManager、Provision a fully managed device、Lock task mode
