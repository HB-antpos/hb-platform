# 安卓平板「设备管家」：查找设备 · 远程拍照（方案）

> 状态：**第 1 期已写代码（12-06，见文末「第 1 期实现记录」）：未部署、未出管家安装包、未发 OTA、没在真机上验证过任何一条，线上策略没改（`findDevice.photo` 默认关）**。系统行为逐条标了出处；标「未核实」的要在真机上定论，已列进文末「真机验证清单」。法规部分是工程侧对条文的整理，**不是法律意见**，上线前要法务确认。
>
> 起因：12-06 晚在联想 HA2PLL59 上验了查找设备第 1 期。室内「立即定位」回 `NO_FIX`：谷歌「位置信息准确度」在设备所有者开通的平板上默认关着，只剩 GPS。所以光靠定位找不回丢失的平板，用户想加远程拍照。
>
> 前文：[`2026-12-06-android-device-agent-locate-ring.md`](2026-12-06-android-device-agent-locate-ring.md)（定位、响铃、唤醒通道）。本功能并进「查找设备」，不另起一个功能。

## 为什么单独写一份，而不是在定位 / 响铃方案里加一期

- **功能上是并进去的。** 同一个「查找设备」区块、同一张指令表、同一条唤醒通道、策略也挂在 `findDevice` 下面。
- **文档单独成篇，有三个理由：**
  - 定位 / 响铃那份已经有「第 1 期实现记录」，状态写的是「已写代码」。再往里加一期「只有方案」，状态行就说不清了。
  - 拍照有一整节法规与隐私要请法务看。单独一份，法务只看这一份就够。
  - 定位方案里的「第 2 期」已经给了丢失模式。拍照和丢失模式互不依赖，可以先做。拍照里「重新联网自动拍」这类要等丢失模式的部分，放在本文第 2 期。

## 结论先行

| 问题 | 建议 |
|---|---|
| 系统能不能做 | **能，前提是走「相机类型的前台服务」。** 管家是设备所有者，官方文档把「设备所有者模式下的 DPC」列为「使用中权限」限制的豁免，可以从后台启动相机类前台服务，不用人点。但文档只明确说豁免后「应用在前台时」能用相机，**后台、息屏时能不能真拍到，要真机定论**。不行就退到备用路线：弹一个全屏页再拍。响铃页 12-06 已证明能从后台弹出、能盖住锁机桌面。 |
| 拍什么 | 一条指令，前摄、后摄**各拍一张**。不录像、不录音、不连拍，也不做人脸识别。 |
| 多久能看到 | 唤醒通道送达 1–2 秒，两只镜头各需开相机加测光约 2 秒，上传 1–2 秒，**合计约 10 秒（估算，未核实）**。 |
| 平板上提示不提示 | 系统的绿色相机指示点**关不掉**，也不应该去关。推荐**拍完再提示**：拍完立刻亮屏弹 10 秒提示「总部刚才用这台平板拍了照片」。拍之前不提示，免得拿着平板的人先把镜头挡住；拍之后提示，店员知道总部拍过，总部也就不敢随便拿它看员工。 |
| 照片存哪 | 平板本机只临时存在管家的私有目录，传完就删。服务器上存腾讯云 COS，**私有读写**，库里只记索引。浏览器和员工 App 只能经主后台的鉴权接口取图，每看一次都记审计。 |
| 保留多久 | **30 天自动删。**要交警方的可以「保全」，保全的不自动删。 |
| 权限 | 新增两个权限码：**拍照**、**看照片**，不授给任何角色。下拍照指令必须填理由，每台平板每 24 小时最多 3 次。 |
| 策略 | 放进 `findDevice` 下面，做一个**子开关 `photo`，带自己的门店范围，默认关**。先只开 1042。 |
| 合规 | 开之前要做三件事：法务确认；按 NSW《Workplace Surveillance Act 2005》第 10 条，**提前至少 14 天书面告知员工**；按第 11 条，门店每个入口都有「可能被监控」的告示。最大的不确定点是**平板被员工带回家时拍到员工**，见第 16 条。 |

## 先说清楚：能做到和做不到的

**能做到**

- 平板联网、管家在运行、已解锁过一次（开机后至少解锁过）时，总部一点按钮，十秒左右就能看到前后两张照片。锁机、息屏、收银 App 在前台都不影响。息屏能不能拍还要真机确认。
- 照片拍到的是黑的，也是一条信息：可能在包里、扣着放，或者关了灯。管家会标出来。
- 每张照片都带拍照时刻，并且和同一时刻的 Wi-Fi、公网 IP、位置记录对得上。位置记录是第 1 期已有的。

**做不到**

- **离线拍不了。** 平板没网时，指令送不到。指令有效期 30 分钟，过了就作废。「重新联网自动拍」要等丢失模式（本文第 2 期）。
- **关机、没电、被刷机之后都拍不了**，和定位一样。
- **收银 App 正在用相机扫码时，可能抢不到相机。** 前台应用优先，失败会如实回报。
- **店员能挡镜头。** 拍之前不提示，可以减少这种情况，但挡不住刻意遮挡的人。
- **重启后没人解锁过时拍不了**：照片目录和相机服务都不在未解锁时运行，这一点和响铃一样。

## 系统能不能做（逐条出处）

管家 `targetSdk 36`、`minSdk 31`。两台测试机都是安卓 16。

| # | 问题 | 结论 | 出处 | 核实情况 |
|---|---|---|---|---|
| 1 | 后台应用能不能用相机 | **不能。** 从安卓 9 起，后台应用（空闲 UID）用不了麦克风和相机。 | 安卓 9 行为变更「Limited access to sensors in background」：<https://developer.android.com/about/versions/pie/android-9.0-changes-all> | 文档。失败时拿到什么错误，文档没写，真机看 |
| 2 | 前台服务里用相机要什么 | 安卓 11 起，前台服务要用相机，必须声明 `camera` 类型。应用在后台时启动的前台服务**不能用相机**（使用中权限限制）。 | 安卓 11「Camera and microphone foreground service types」「Restrictions to access while in use」：<https://developer.android.com/about/versions/11/privacy/foreground-services> | 文档 |
| 3 | `camera` 类型的前提 | 清单要申报 `FOREGROUND_SERVICE_CAMERA`。运行时必须已授 `CAMERA`。启动时传 `FOREGROUND_SERVICE_TYPE_CAMERA`。 | 前台服务类型「Camera」：<https://developer.android.com/develop/background-work/services/fgs/service-types> | 文档 |
| 4 | **设备所有者能不能从后台启动相机前台服务** | **能（文档层面）。** 「使用中权限」限制的豁免清单里，有一条就是由设备所有者模式下的 DPC 启动的服务。另外，一般的后台启动限制对设备所有者也豁免。**但要注意**：同一节说，豁免情形下服务能在「应用处于前台时」访问相机。后台、息屏时能不能拍，原文没有明说。 | 「Restrictions on starting foreground services that need while-in-use permissions」与「Exemptions from background start restrictions」：<https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start> | **未核实**，真机第 1、2 条 |
| 5 | 现有唤醒通道（`systemExempted`）能不能顺带拍照 | **不能。** 一个服务可以声明多个类型，但必须同时满足所有类型的要求。`systemExempted` 不会给相机访问权；文档里也没有任何一处说它有这个作用。拍照要用单独的、带 `camera` 类型的服务。 | 「Include foreground service type at runtime」：<https://developer.android.com/about/versions/14/changes/fgs-types-required>；「System exempted」一节（同第 3 行链接） | 文档 |
| 6 | 开机广播里能不能起相机服务 | **不能。** 安卓 15 起，`BOOT_COMPLETED` 广播接收器不能启动 `camera` 等类型的前台服务。拍照服务只在收到指令时启动，开机恢复流程里不碰它。 | 安卓 15「Restrictions on BOOT_COMPLETED broadcast receivers launching foreground services」：<https://developer.android.com/about/versions/15/behavior-changes-15> | 文档 |
| 7 | 设备所有者能不能给自己授 `CAMERA` | **预期能。** 定位与相机同属「传感器权限」。安卓 12 起，工作资料里不能再代授这类权限。完全托管设备的设备所有者仍然可以授，除非开通时用户选了不允许（`EXTRA_PROVISIONING_SENSORS_PERMISSION_GRANT_OPT_OUT`）。旁证：12-06 晚联想上，管家给自己授定位成功了（读得到 Wi-Fi 名称和 BSSID 就要定位权限）。 | Android 12 企业变更：<https://developer.android.com/work/versions/android-12>；定位方案「定位怎么取 › 权限」 | `CAMERA` 本身**未核实**，真机第 3 条 |
| 8 | 绿色相机指示点能不能关 | **不能，也不该关。** 安卓 12 起，应用用相机时状态栏出指示点，沉浸模式下在右上角。没有任何一页文档给应用或设备管理员提供关掉它的途径。锁机隐藏了状态栏时还显不显示，ZUI 上表现如何，都要真机看。 | 「Indicators」：<https://developer.android.com/training/permissions/explaining-access> | 文档未提供关闭途径。锁机 / ZUI 下表现**未核实**，真机第 6 条 |
| 9 | 店员在快捷设置里关掉「相机访问」会怎样 | 应用会**收到黑画面**，不报错。设备所有者可以加用户限制 `disallow_camera_toggle`（`DISALLOW_CAMERA_TOGGLE`），不让店员用这个开关。加这条限制时，如果相机访问正被关着，系统会自动重新打开。这条限制只有设备所有者能设。 | 「Toggles」（同上一行链接）；`UserManager.DISALLOW_CAMERA_TOGGLE`：<https://developer.android.com/reference/android/os/UserManager> | 文档。真机第 5 条 |
| 10 | `setCameraDisabled` 的影响 | 管理员调用后，「这个用户下所有相机」都停用。文档没写管理员自己是否例外，按「连管家自己也用不了」设计。管家现在**没有用**这个接口（代码里搜不到）。以后如果有策略要禁相机，拍照会回 `CAMERA_DISABLED`，不偷偷临时解禁。 | `DevicePolicyManager.setCameraDisabled`：<https://developer.android.com/reference/android/app/admin/DevicePolicyManager> | 对管理员自己是否生效**未核实**（暂不涉及） |
| 11 | 没有界面能不能拍（Camera2 + ImageReader） | **接口层面可以。** Camera2 的拍照会话只要求输出是受支持的 Surface 组合，不要求预览。用一个小尺寸的 YUV `ImageReader` 先跑约 1 秒，让自动曝光、对焦、白平衡收敛，再对 JPEG `ImageReader` 拍一张。不收敛直接拍，前几帧多半偏暗。不引入 CameraX，管家保持零第三方依赖。 | Camera2 接口文档（`CameraDevice.createCaptureSession`、`ImageReader`） | 收敛要多久、ZUI 上的表现**未核实**，真机第 1、7 条 |
| 12 | 锁机（lock task）下 | 走前台服务的话没有界面，不受锁定任务名单影响。备用路线和「拍完提示」用的是管家自己的页面，管家包本来就在名单里。12-06 真机上，响铃页已经证明能从后台弹出、盖住锁机桌面。 | 定位方案「远程响铃 › 界面」；12-06 晚联想 HA2PLL59 真机验证 | 拍照页面本身未验 |

**两条路线**

- **主路线：相机前台服务，没有界面。** 收到指令后，管家启动 `PhotoService`（类型只有 `camera`），在服务里依次拍前摄、后摄，拍完立即停服务。
- **备用路线：全屏页。** 主路线在联想上拍不到时（第 4 行那条「应用处于前台时」的限定成真），改为先弹出管家自己的全屏页 `PhotoActivity`，再拍。管家有可见页面在最上层，就是普通的前台应用，相机一定能用。代价是拍之前平板会亮屏、盖住收银，拿着平板的人能看见。**真机验完再定走哪条，代码两条都留。**

## 拍照怎么做（管家）

**流程**（一条 `photo` 指令）

1. 先做前置检查，任何一项不满足就直接回失败，不启动服务。检查顺序：
   - 策略 `findDevice.photo` 开着；
   - 平板已解锁；
   - `CAMERA` 已授权；
   - 相机没被策略停用；
   - 至少有一只镜头。
2. 启动 `PhotoService`（前台服务，类型 `camera`），通知文案「HB 设备管家：查找设备正在拍照」。通知渠道静音、低优先级。
3. **先前摄、后后摄。**拿着平板的人通常正对屏幕，所以前摄更有用。每只镜头的步骤：
   1. 开相机；
   2. 用小尺寸 YUV 流跑 1 秒左右，等曝光收敛，最多 1.5 秒；
   3. 拍一张 JPEG；
   4. 关相机。
   - 单只镜头最多等 8 秒，两只合计不超过 20 秒。
4. 照片写进管家的私有目录 `noBackupFilesDir/photos/`。这个目录不进系统备份，也不进相册，其他应用读不到。
5. 回报指令结果，见下文「指令与时序」。照片在同一轮同步发完心跳后立即上传。
6. 按策略决定拍完提示不提示（拍板第 1 条）。推荐方案是：拍完立即亮屏弹 `PhotoNoticeActivity`，显示 10 秒，中英文同屏，按「知道了」或到时间自动关。

**图像参数**

- 尺寸：从相机支持的 JPEG 尺寸里，选长边不超过 1600 像素的最大一档（约 190 万像素）。认人、认地方都够用，单张估计 150–400 KB（**未核实**）。
- 质量：`JPEG_QUALITY` 设 80。超过 600 KB 时，缩到长边 1280 重新压缩，保证每次上传都在 600 KB 以内。
- 方向：按镜头的安装角度和当前屏幕方向设 `JPEG_ORIENTATION`。
- **不写 GPS 标签**（不设 `JPEG_GPS_LOCATION`）。位置走第 1 期的位置记录，不塞进照片。
- **不开闪光灯。**平板多半没有闪光灯；有的话也不开，免得惊动人、照到人眼。
- 判断「黑」：用收敛阶段最后一帧 YUV 的平均亮度。低于 20 / 255 记 `dark=true`，随照片上报。

**和其它功能的关系**

- **收银 App 正在用相机扫码：**前台应用的优先级更高，管家多半开不了相机。这时这只镜头记 `CAMERA_IN_USE`，不重试、不去抢。
- **正在响铃时收到拍照：**可以照拍。响铃走声音通道，和相机不冲突。
- **拍照期间又来一条 `photo`：**主后台不会让同类指令同时在等，所以正常碰不到。万一碰到，回 `BUSY`。
- **关掉拍照子开关时：**
  - 管家把自己的 `CAMERA` 权限固定为「拒绝」；
  - 撤销自己加的 `disallow_camera_toggle`；
  - 删掉本机还没传的照片。

## 指令与时序

**指令**

- 新增类型 **`photo`**，复用 `DeviceAgentCommand` 表，形状仍是 `{ id, type }`，**指令表不改结构**。一条指令固定拍前后两张，不带参数。
- 旧版管家收到 `photo` 会记 `UNSUPPORTED`，和第 1 期加 `locate` / `ring` 时一样安全。不过主后台会先拦住，旧版管家根本收不到这条指令（见下文「主后台先拦」）。

**送达与有效期**

- 经第 1 期的唤醒通道送达。12-06 真机实测送达多为 0.7–1.5 秒，有一次 5.6 秒。唤醒通道断着时，等下一轮定时同步（最长 15 分钟）。
- **有效期 30 分钟**，和 `locate` 一样。过期没取走就不再下发。离线后重新联网再拍，放到第 2 期，跟丢失模式一起做。理由：指令拖得越久，平板所处的场景越可能已经变了。比如平板早就找回来了，这时再拍，拍到的是正在上班的员工。

**主后台先拦**（照 `RequestFindDeviceCommandAsync` 的写法，拦下的不留指令记录）

| 情况 | 回什么 |
|---|---|
| 平板已吊销 | 409 `DEVICE_AGENT_DEVICE_REVOKED`（已有） |
| 策略的查找设备或拍照子开关没覆盖这台；或者心跳里没有 `camera` 一节（管家太旧，或还没同步到新策略）；或者 `camera.permission` 不是 `GRANTED`；或者两只镜头都没有 | 409 `DEVICE_AGENT_PHOTO_UNAVAILABLE`（新） |
| 已经有一条 `photo` 在等 | 409 `DEVICE_AGENT_COMMAND_PENDING`（已有） |
| 这台平板 24 小时内已经下过 3 条 `photo`（按下达时间滚动计算，失败的也算） | 409 `DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED`（新） |
| 没填理由，或者理由选了「其它」但说明少于 10 个字 | 400 `DEVICE_AGENT_INVALID_REQUEST`（已有） |

**指令结果**（随心跳回报，沿用 `outcome` / `detail`）

- 至少拍到一张：`DONE`，`detail` 形如 `front:OK back:OK`、`front:OK back:CAMERA_IN_USE`、`front:OK,dark back:OK`。
- 一张都没拍到：`FAILED`，`detail` 取值：

| detail | 含义 |
|---|---|
| `DISABLED` | 查找设备或拍照子开关关着 |
| `NOT_UNLOCKED` | 重启后还没解锁 |
| `PERMISSION_DENIED` | `CAMERA` 没授上（比如开通时选了不允许管理员代授传感器权限） |
| `CAMERA_DISABLED` | 相机被策略停用 |
| `NO_CAMERA` | 系统里一只镜头都没有 |
| `FGS_NOT_ALLOWED` | 相机前台服务起不来（真机第 1 条要看的就是这个） |
| `BUSY` | 上一次拍照还没结束 |
| 每只镜头各自的原因 | 两只都失败时，`detail` 照样写成 `front:… back:…`，每只取 `CAMERA_IN_USE`、`CAMERA_ERROR`、`TIMEOUT` 之一 |

**上传结果**不放进指令结果。照片到没到，以主后台照片表为准。Web 的显示规则是：指令 `DONE`，但照片还没到，显示「已拍到，等平板上传」。

**为什么拍照在同步线程里同步做、不像响铃那样只回 `STARTED`**

- 拍完两张最多 20 秒，第 1 期的 `locate` 也会在同步线程里等最多 30 秒，量级相同。
- 好处是指令结果能直接说清哪只镜头拍到了，不用再加一套「拍照任务状态」上报。
- 代价是这 20 秒里，唤醒通道上的下一条指令（比如停止响铃）要等这一轮跑完。唤醒通道每 2 秒问一次，最坏晚 20 秒左右。可以接受。

## 照片存哪

### 平板本机

- 位置：`noBackupFilesDir/photos/{commandId}-{front|back}.jpg`，再加一份小清单记拍照时刻、`dark` 标记、上传重试次数。
- 本机最多留 4 张（两条指令的量）。超出时删最旧的。
- **传成功就删。**还没传成功的，每轮同步（包括唤醒通道触发的）都重试一次，24 小时后放弃并删除。子开关关掉时立刻全部删除。
- 不放共享存储，不进相册，不进系统备份。

### 上传

- 新接口：`PUT /api/device-agent/photos/{commandId}/{lens}`。
  - `lens` 取 `front` 或 `back`。
  - 鉴权用平板本机凭据（`X-Device-Agent-Id` / `X-Device-Agent-Key`），和心跳一样。
  - 正文是 `image/jpeg` 原始字节。
  - 拍照时刻放在 `X-Photo-Captured-At-Ms` 头里，`dark` 标记放在 `X-Photo-Dark` 头里。
- **大小：**`[RequestSizeLimit(600 KB)]`。管家这边已经保证每张不超过 600 KB。**每张单独一个请求**，单个请求不超过 nginx 默认的 1 MB 上限。生产 nginx 对 `/api` 的 `client_max_body_size` 实际配了多少，仓库里查不到，所以按默认值设计。
- **主后台校验：**
  - 指令属于这台平板，类型是 `photo`；
  - 在下发后 24 小时内（迟到的补传也收）；
  - 开头是 JPEG 的 SOI 标记，读得出宽高，宽高都不超过 2048。
  - 不合格回 4xx，管家这一张不再重试。
- **幂等：**同一条指令、同一只镜头只收第一张。管家没收到响应、重传时，主后台直接回 200 和原来那张的编号，不覆盖。
- **限流：**新加一个按设备限流的策略，每台每分钟 10 次，照 `DeviceAgentRateLimits` 现有写法。

### 服务器

- **文件放腾讯云 COS，私有读写。**照「未成年员工签署原件」的做法（`CosEmployeeMinorDocumentStore`）：
  - 主后台服务端直接 PUT；
  - `x-cos-acl: private` 参与签名，不依赖桶的默认权限；
  - `Cache-Control: no-store`。
- 对象键：`device-agent/photos/{yyyy}/{MM}/{deviceId}/{commandId}-{lens}-{随机 8 位}.jpg`。加随机段，是为了即使有人知道指令编号，也猜不出对象键。
- **不给平板发 COS 预签名地址。**平板的凭据只发给主后台，这是管家既定的下载来源规则。上传同样只经主后台。
- **不放数据库，也不放主后台本机磁盘。**12-02 生产库所在的 E 盘满过一次；容器本机磁盘重新部署就没了。
- **COS 桶在哪个地域，要查服务器 `.env`（未核实）。**照片属于个人信息。桶如果不在澳洲，涉及澳洲隐私原则第 8 条（跨境披露），请法务一并看。COS 没配置时，下拍照指令直接回 409 `DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE`，不让平板白拍。
- 库里新建两张表（迁移见下文「上线」）：
  - **`DeviceAgentPhoto`**，一张照片一行。列：
    - `Id`（bigint 自增）、`PhotoGuid`（对外用这个，不暴露自增号）；
    - `CommandId`、`DeviceRowId`、`DeviceId`、`StoreCode`、`Lens`；
    - `CapturedAtUtc`、`ReceivedAtUtc`；
    - `Width`、`Height`、`Bytes`、`Sha256`、`IsDark`；
    - `ObjectKey`、`ExpiresAtUtc`；
    - `HeldBy` / `HeldAtUtc` / `HoldReason`（保全）；
    - `PurgedAtUtc`（COS 对象已删）；
    - 再加 `BaseEntity` 的审计列。
    - 唯一索引 (`CommandId`, `Lens`)，普通索引 (`DeviceRowId`, `CapturedAtUtc`)。
  - **`DeviceAgentPhotoEvent`**，审计流水，只增不改。列：
    - `Id`、`AtUtc`、`EventType`、`Actor`、`ClientIp`；
    - `CommandId`、`PhotoId`（可空）、`DeviceRowId`、`StoreCode`；
    - `ReasonCode`、`Detail`（nvarchar 200）。
    - 事件类型：`REQUESTED`（带理由）、`UPLOADED`、`VIEWED`、`DOWNLOADED`、`HELD`、`UNHELD`、`DELETED`（手动）、`PURGED`（到期自动）。

### 保留与清理

- **默认 30 天**（`ExpiresAtUtc = 收到时刻 + 30 天`）。到期时先删 COS 对象，删成功再写 `PurgedAtUtc`；删失败的第二天再试。
- **保全：**有看照片权限的人可以点「保全」，必须填理由，比如「已报警，事件号 …」。保全的照片不自动删，Web 上单独列出来。建议每季度人工复核一次。
- 清理任务的放法：
  - 电池监控的 #1636 先合入的话，挂在它的每日任务 `DeviceAgentBatteryDailyWorker` 上（悉尼 04:10，已经在清 90 天前的位置记录）；
  - 否则单独起一个同样写法的每日任务。
  - 两种做法都不进定时任务中心，只写日志。
- 数据量：每条指令两张，约 0.5 MB。就算每月 100 条，也才 50 MB。成本可以忽略。

### 谁能看、怎么看

- **只经主后台的鉴权接口取图：**`GET /api/device-agent/admin/photos/{photoGuid}`，要「看照片」权限。
  - 主后台从 COS 读出字节，原样回给调用方，响应头带 `Cache-Control: no-store`。
  - 每次调用记一条 `VIEWED`。带 `?download=1` 时记 `DOWNLOADED`，并加 `Content-Disposition: attachment`。
  - **不给浏览器发 COS 预签名地址。**预签名地址会留在浏览器历史和代理日志里，也没法按次审计。
- 列表接口：`GET /api/device-agent/admin/devices/{deviceId}/photos?days=30` 只回元数据（不含图片字节），要「看照片」权限。吊销的平板仍能查。
- 保全 / 取消保全 / 删除：`POST .../photos/{photoGuid}/hold`、`.../unhold`、`DELETE .../photos/{photoGuid}`，要「看照片」权限，都必须填理由。
- **不进人脸比对。**这些照片不送进现有的人脸服务，也不做任何识别。一旦做了识别，就成了生物特征信息，属于澳洲隐私法里的敏感信息，要求更高。
- 照片只在设备管家页面里出现，不出现在门店看板、通知、邮件里。

## 新权限码

拍照比定位敏感，单独设两个码，**随迁移入库，不授给任何角色**：

| 代码 | 名称 | 管什么 |
|---|---|---|
| `DeviceRegistration.DeviceAgent.TakePhoto` | 远程拍照（受管平板） | 下 `photo` 指令 |
| `DeviceRegistration.DeviceAgent.ViewPhoto` | 查看受管平板远程照片 | 列表、看图、下载、保全、删除 |

**入库与同步要求**（都是吃过亏的）

- **启动流程不跑权限种子。**新码要随本功能的迁移幂等写进 `HbwebSysPermissions`，照 `DeviceAgentLocationSchema` 的写法。名称和描述要与 `PermissionSeedData` 一致。
- **同一个 PR 里补员工 App 的两份文案**：`apps/mobile/src/locales/{zh,en}/accessPermissions.json`。移动端有测试要求文案里的权限码集合与 `PermissionSeedData` 完全一致；只改后端的 PR 不跑这条测试，合入后会把 main 弄红。
- 员工 App `modules/device-agent/access.ts` 加 `canTakePhoto` / `canViewPhoto`。Web 照现有写法，用 `hasPermission` 判断，不自己比对权限列表。
- **注意：`Admin` / `管理员` / `SuperAdmin` / `超级管理员` 这几个角色前后端都直接放行所有权限。**这两个新码一上线，这几个角色的账号（12-06 生产有 2 个在用）就自动有拍照和看照片的权限。不建议为此去改超级管理员的设计，靠下面三条兜住：
  - 必须填理由；
  - 每台每天最多 3 次；
  - 平板上拍完有提示，全程审计。
  - 是否接受，见拍板第 4 条。

## 策略

**放进现有 `findDevice` 一节，做子开关，默认关：**

```json
"findDevice": {
  "enabled": true, "allStores": true, "storeCodes": [],
  "photo": { "enabled": false, "allStores": false, "storeCodes": ["1042"],
             "noticeAfterCapture": true }
}
```

- **生效条件**：`findDevice` 覆盖这家店，并且 `photo` 也覆盖这家店。
  - `photo` 要有自己的门店范围，因为查找设备已经开到全部门店（线上第 15 版），而拍照要先只在 1042 试。
  - 范围的写法和第 1 期一致：启用时必须选门店，或者明确勾选全部门店。
- **下发给平板**的只有 `findDevice { enabled, photo: { enabled, noticeAfterCapture } }`。旧版管家只认 `enabled`，不认识的字段直接忽略（`FindDevicePolicyParser`）。
- 不单独开一个顶层开关，原因有二：
  - 拍照离不开查找设备的唤醒通道和指令通路；
  - Web 上放在同一张卡片里，管理员一眼就能看到「查找设备开着，其中拍照只开了 1042」。
- **Web 与主后台要同版部署。**旧版 Web 保存策略时不认识 `photo`，会把它丢掉。丢掉的结果是拍照被关掉，方向是安全的，但会让人困惑。
- 策略页打开拍照、或者范围变大时，保存前弹确认框，逐条列出下文「合规前置」的三件事，要勾选「已完成」才能保存。

## 心跳

只在 `findDevice.photo.enabled=true` 且平板已解锁时，带顶层的 **`camera`** 一节。其它时候连键都没有，做法和第 1 期的 `location` 一样。另外，#1636 的电池监控已经占用顶层 `battery` 键，这里不用它。

```json
"camera": {
  "permission": "GRANTED",
  "lenses": { "front": true, "back": true },
  "disabledByPolicy": false,
  "toggleLocked": true,
  "pendingUploads": 0,
  "lastCapture": { "commandId": 123, "atMs": 1765000000000, "front": "OK", "back": "OK" }
}
```

- `permission` 取 `GRANTED` / `DENIED` / `NOT_ADMIN_GRANTABLE`；`toggleLocked` 表示 `disallow_camera_toggle` 已加上。
- `NOT_ADMIN_GRANTABLE`：`DevicePolicyManager.canAdminGrantSensorsPermissions()` 回 false，也就是开通时选了不允许管理员代授传感器权限。这个接口名出自文档摘要，**未逐字核对**。
- 主后台的「主后台先拦」用的就是这一节。设备列表接口照第 1 期删 `location` 的做法，把 `camera.lastCapture` 删掉，只保留能力字段。

## 三端界面

### Web（`/system/device-agent` 平板详情抽屉 › 查找设备一节，`FindDeviceSection.tsx`）

- **「拍照」按钮**，和「立即定位 / 响铃 / 停止响铃」放在一排。
  - 显示条件：有 TakePhoto 权限，平板在拍照范围内，并且 `camera.permission=GRANTED`。
  - 不满足时按钮置灰，悬停说明原因（不在范围 / 管家太旧 / 相机权限没授上 / 相机被策略停用）。
- **确认框**（必须填，才能下指令）：
  - 说明：「前后摄像头各拍一张，约 10 秒后可看。平板上会出现相机指示点，拍完后会提示店员。」
  - 理由（单选）：店内找不到 / 疑似被盗或被带走 / 其它。选「其它」时，说明至少 10 个字。
  - 勾选：「我知道照片可能拍到员工或顾客，只用于查找这台平板。」
  - 显示今天还剩几次（3 次 / 24 小时）。
- **「远程照片」小节**：有 ViewPhoto 权限才请求、才显示。没有权限时只显示指令状态，比如「已拍到 2 张」，不显示缩略图。
  - 按指令分组，每组显示：时间、发起人、理由、当时的门店 / Wi-Fi / 位置（链到第 1 期的位置记录）、前后两张缩略图、黑图标记、到期日。
  - 点开看大图。图片用带鉴权的 `fetch` 取，转成 `blob:` 地址显示，关掉时释放。
  - 按钮：保全 / 取消保全 / 删除 / 下载，每个都要填理由，并记审计。
- 策略页「查找设备」卡片里加「远程拍照」子开关：门店范围、拍完提示（默认开），附带上文的保存前确认框。
- 中英文案进 `deviceAgentMessages.{zh,en}.json`。

### 员工 App（`apps/mobile/src/modules/device-agent/find-device-tab.tsx`）

- **「拍照」按钮**，放在定位 / 响铃那一排，显示条件同 Web。确认用底部弹层（照 `unlock-code-sheet.tsx` 的写法），因为系统 `Alert` 填不了理由；理由和勾选项同 Web。
- **「远程照片」**：有 ViewPhoto 权限才显示。缩略图点开全屏看。
  - 取图用带令牌的 `fetch`，转成内存里的 base64 地址给 `<Image>`。不直接把带鉴权头的地址交给 `<Image>`，因为 iOS 可能把图片缓存到磁盘，**未核实**。
  - **第 1 期手机上只能看，不能下载、保全、删除。**这几项去 Web 做，免得照片落进手机相册。
- 纯 JS，可以走 OTA。和 Web 一样，要等主后台部署后才可用。

### 平板上（管家）

- 拍照时：系统绿色相机指示点，加一条静音的前台服务通知「HB 设备管家：查找设备正在拍照」。
- 拍完（`noticeAfterCapture=true`，推荐）：亮屏弹 10 秒提示页，中英文同屏，文案：「总部刚才用这台平板的前后摄像头各拍了一张照片，用于查找这台平板。/ HQ just took one photo with each camera of this tablet to help locate it.」按「知道了」关闭，或到时间自动关。
- 管家状态页加一行「最近一次远程拍照：时间」。不显示发起人，只写「总部」。

## 隐私与合规

> 下面是工程侧对条文的摘录和理解，**不是法律意见**。条文是 12-06 从 NSW 官方法规网站（legislation.nsw.gov.au，现行版）读的原文。澳洲联邦隐私法部分没能打开 OAIC 原页，只有二手资料，已标注。

### NSW《Workplace Surveillance Act 2005》（职场监控法）

- **适用范围。**
  - 第 3 条：「camera surveillance」指用摄像头监看或记录场所内活动的影像，平板摄像头符合这个定义。
  - 第 5 条：员工身处雇主的工作场所时，不论当时是否在干活，都算「at work」。
  - 所以平板在店里拍到员工，就是对员工的摄像监控。
- **事先书面告知**（第 10 条）。
  - 开始前至少提前 **14 天**书面告知；员工可以同意缩短。
  - 告知必须写明五项：
    1. 监控类型（这里是 camera）；
    2. 怎么做；
    3. 何时开始；
    4. 连续还是间歇（这里是间歇，按需远程触发）；
    5. 限期还是长期。
  - **电子邮件算书面。**
  - 新员工要在上岗前告知。
- **摄像监控的额外要求**（第 11 条）：
  - 摄像头或其外壳要在现场清楚可见（平板摄像头就在机身上）；
  - 该场所的**每个入口**都要有清楚可见的告示，说明可能受到监控。
  - 门店现有的监控告示能不能覆盖，要逐店核对（**未核实**）。
- **不合规就是「隐蔽监控」**（第 3 条定义、第 19 条）。隐蔽监控只能凭地方法院法官签发的授权进行，而且只能用于查明特定员工在工作中是否有违法行为（第 20、23 条）。我们**不走这条路**，只做告知过的监控。
- **禁区**（第 15 条）：不得在更衣室、厕所、淋浴或其它洗浴设施里监控员工。平板被人带进这些地方时，我们不可能知道。这一点写进告知，说明照片只用于找平板，拍到这些场合的，**查看人立即删除**。
- **⚠ 员工不在工作时**（第 16 条）：雇主不得用「工作监控设备」监控**不在工作中的员工**。唯一的例外是对雇主提供的设备的「计算机监控」，摄像不在例外之内。平板一旦用于在店里的摄像监控，就成了这里说的工作监控设备。**所以平板被员工带回家时远程拍照，拍到的恰好是这名员工，可能触犯第 16 条（最高 50 个罚金单位）。**这是本方案最大的法律不确定点。工程侧能做的只有两件事：
  - 确认框里理由分得细，「疑似被盗或被带走」单独一项；
  - 平板离店（不在门店 Wi-Fi）时，确认框加一句红字提醒。
  - 能不能拍、什么条件下拍，请法务给口径。
- **记录的用途和披露**（第 18 条）：告知过的监控所得记录，只能用于这几类用途：
  1. 与雇佣或正当业务有关的用途；
  2. 交给执法机构，用于侦查、起诉犯罪；
  3. 与民事或刑事诉讼有关的用途；
  4. 为避免迫在眉睫的严重暴力或重大财产损失。
  - 我们的做法：照片只用于找平板和交给警方，不在内部传阅，不发到社交媒体。

### NSW《Surveillance Devices Act 2007》（监控设备法）

- **第 8 条：**未经同意安装或使用光学监控设备的禁令，只针对两种情形：
  - 需要未经同意进入他人的场所或车辆；
  - 需要未经合法占有人同意，动他人的车辆或物品。
  - 平板是公司自己的物品，拍照不需要进入任何人的场所。按字面看，这一条不太容易被触发。
- 另外，第 8(2)(c) 条明确规定，**仅为定位和找回该设备本身而使用光学监控设备的**，不适用第 8(1) 条。这和本功能的用途完全吻合，所以确认框和告知里都要把用途写死为「找回这台平板」。
- **第 11 条：**违反本部分所得的记录，不得发布或传播。只要我们不违反第 8 条，这一条就不涉及。即便如此，照片也只交给警方。
- **不录音。**录音属于「listening device」，规则严得多。本方案明确不碰麦克风。

### 澳洲联邦隐私法（Privacy Act 1988）

- 照片能认出人，就是**个人信息**。公司年营业额超过小企业豁免线（一般认为是 300 万澳元，**未核实**，OAIC 原页没能打开）的话，要守《澳洲隐私原则》（APP）：
  - 收集要必要（APP 3）；
  - 要告知（APP 5），隐私政策里加一段；
  - 要妥善保管和按期销毁（APP 11），本方案的私有存储、30 天自动删、按次审计就是为了这一条；
  - 跨境披露（APP 8）：COS 桶的地域见上文。
- **严重侵犯隐私的法定侵权之诉，2025-06-10 起生效。**构成要件是故意或轻率、严重侵犯隐私，而且隐私利益大于其它公共利益。可以判非经济损失赔偿。
  - 出处只有二手资料：OAIC「Statutory tort for serious invasions of privacy」页标题，以及律所解读，原文没打开。
  - 风险主要来自**滥用**，比如总部有人拿拍照看员工。本方案用理由必填、次数上限、拍完提示、按次审计四道措施防住。
- **顾客，包括未成年人，可能被拍到。**照片分辨率限在够用就好，30 天自动删，不做识别。

### 合规前置（开策略之前必须做完）

1. **法务确认**本方案，特别是第 16 条那一点，以及 COS 桶的地域。
2. **书面告知全体员工**，可以发邮件。至少提前 14 天，写明第 10 条要求的五项。新员工入职时一并告知。建议同时更新员工手册里的监控政策。
3. **逐店核对入口告示**能覆盖「可能被摄像监控」。平板背面贴标签：「本设备装有防丢功能（定位、响铃、远程拍照）」。第 1 期方案已经建议过定位标签，这次合并成一张。
4. 隐私政策（面向顾客）加一句，说明收银平板在查找丢失设备时可能拍照。

### 审计

- 每次拍照指令写 `DeviceAgentPhotoEvent` 的 `REQUESTED`，记下谁、何时、哪家店哪台平板、理由。指令表本身也照旧有 `RequestedBy`。
- 每次看图、下载、保全、取消保全、删除，以及到期自动清理，各写一条事件。
- Web 详情里每组照片下面显示「被谁看过几次」，事件明细放在第 2 期。主后台日志同时记一行。
- 审计流水保留 2 年。只是文字行，量很小。**保留年限请法务定。**

## 上线

- **涉及：**管家新版本（出包后经自升级下发，**需出新版设备管家安装包**）、主后台（含迁移）、Web、员工 App（纯 JS，可以走 OTA）。不涉及收银 App。
- **迁移** `2026120x.00x-device-agent-photo`：
  - 新建 `DeviceAgentPhoto`、`DeviceAgentPhotoEvent` 两张表及其索引，幂等插入两个权限码；不改任何现有表。
  - 照 `DeviceAgentLocationSchema` 的写法，带只读门禁。实体不进自动建表清单。
  - **错误号用 54950–54959**：54930–54938 设备管家已用、54939 是测试自检、54940–54949 留给了 #1636 电池监控。
  - 生产要先显式执行 `--schema=migrate`，再部署主后台。
- **上线顺序：**
  1. 合规前置四件事做完；
  2. 迁移；
  3. 主后台；
  4. Web；
  5. 管家安装包放到服务器，策略里只给 1042 开管家自升级；
  6. 策略打开 `findDevice.photo`，只开 1042；
  7. 联想真机验证；
  8. 员工 App 走 OTA；
  9. 再逐店放量。
- **合并不等于部署。**每一步部署、出包都要用户另行明确指示。

## 分期、工作量、风险

### 分期

**第 1 期（本文主体）**

- 范围：
  - `photo` 指令、前后摄各一张；
  - 拍完提示；
  - 私有存储，30 天自动删加保全；
  - 两个权限码，理由必填、次数上限、审计；
  - Web 完整功能，员工 App 只能看和拍；
  - 策略子开关，只开 1042。
- 主路线和备用路线两套代码都写。按真机结果，在管家里用一个常量切换，不进策略。

**第 2 期（跟丢失模式一起做）**

- 丢失模式与「重新联网自动拍」的方案见 [`2026-12-06-android-device-agent-lost-mode.md`](2026-12-06-android-device-agent-lost-mode.md)。
- 标记丢失后，平板每次重新联网自动拍一组。同一台每小时最多一组，丢失模式期间不计入每天 3 次。
- 有新照片时推送给发起人。
- Web 审计明细页。

**不做**：录像、录音、连拍、人脸识别、让店员自己在平板上查看照片。

### 工作量（粗估，按人日）

| 端 | 内容 | 估计 |
|---|---|---|
| 管家 | 拍照（Camera2 + 曝光收敛 + 方向）、相机前台服务、备用全屏页、拍完提示页、本机队列与上传重传、策略解析、权限与 `disallow_camera_toggle`、心跳 `camera` 节、单元测试 | 2.5 |
| 主后台 | 迁移（两张表 + 两个权限码）、上传接口与校验、COS 私有存取、看 / 下载 / 保全 / 删除接口、指令类型与拦截、次数上限、策略结构、每日清理、审计 | 2 |
| Web | 按钮与确认框、远程照片小节、策略子开关与确认、中英文案、测试 | 1.5 |
| 员工 App | 按钮与理由弹层、照片列表与大图、权限、两份权限文案 | 1 |
| 真机 | 验证清单与修补 | 1 |
| **合计** | | **约 8 人日** |

### 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| 「使用中权限」豁免只管「应用在前台时」，后台、息屏时拍不到 | 主路线失效 | 备用路线（先弹全屏页再拍）已写进方案，真机第 1、2 条定论 |
| ZUI 对后台相机另有限制 | 同上 | 同上；三星上另验 |
| 收银 App 正在扫码，相机被占 | 这一只镜头拍不到 | 如实回报 `CAMERA_IN_USE`；Web 提示「稍后再试」 |
| Play 保护机制：侧载的设备管理应用加上相机与后台权限，可能被判为可疑 | 新版管家装不上，停在旧版（功能不受影响，平板不会坏） | 和定位方案第 9 条一样，用正式签名的新包在联想上走一次自升级看会不会弹框 |
| 被总部滥用来看员工 | 违法（第 16 条、法定侵权之诉）、伤士气 | 理由必填、每天 3 次、拍完提示、按次审计；权限默认不授任何角色 |
| 员工把平板带回家时被拍 | 可能触犯第 16 条 | 法务口径；确认框红字提醒 |
| 被盗后拔电、息屏、进入 Doze，唤醒通道被压 | 指令送不到，30 分钟过期 | 本期接受；第 2 期丢失模式解决 |
| 生产 nginx 的请求体上限比 600 KB 还小 | 上传全部失败 | 联想真机验证时看主后台日志；必要时调 nginx（运维另行授权） |
| COS 桶在海外 | 跨境披露 | 法务确认；必要时换澳洲地域的桶 |

## 真机验证清单

在联想 HA2PLL59 上用管家调试包验。**碰平板前要先问用户**：两台联想都在 1042，HA2PLL59 连着 adb，可能有别的会话或用户本人在用。

| # | 项目 | 看什么 |
|---|---|---|
| 1 | 后台启动相机前台服务 | 管家没有任何页面在前台、收银 App 在前台时下 `photo`：`PhotoService` 能不能起来，有没有抛 `ForegroundServiceStartNotAllowedException` 或 `SecurityException`；相机打不打得开；拍出的图是不是黑的 |
| 2 | 息屏 | 先息屏（按电源键，插电和不插电两种），再下 `photo`：能不能拍，拍出来是否正常 |
| 3 | `CAMERA` 自授 | `dumpsys package com.hbweb.deviceagent` 里 `android.permission.CAMERA` 是 granted 且带 policy fixed；`canAdminGrantSensorsPermissions()` 的值 |
| 4 | 镜头 | `CameraManager.getCameraIdList()` 有几只镜头、朝向、JPEG 支持哪些尺寸。联想 TB373FU 前后摄的规格**未核实** |
| 5 | 相机访问开关 | 加 `disallow_camera_toggle` 后，快捷设置里的「相机访问」是否变灰；先关掉再加限制，系统是否自动打开 |
| 6 | 指示点 | 锁机（`systemInfo` 开和关两种）时绿色指示点在不在、位置在哪；ZUI 的隐私信息中心有没有记录 |
| 7 | 画质与时长 | 室内开灯、关灯、扣在桌上三种情况下，曝光收敛时间、单张大小、总耗时（从点按钮到 Web 上看到） |
| 8 | 相机冲突 | 收银 App 正在扫码时下 `photo`：管家这边报什么错，收银扫码会不会被打断 |
| 9 | 拍完提示页 | 锁机时能否弹出并亮屏；10 秒后自动关掉，收银 App 回到前台 |
| 10 | 备用路线 | 第 1 条不通时：`PhotoActivity` 从后台弹出后，相机能不能用；按主屏键离开时，拍照是否中止并如实回报 |
| 11 | 上传 | 经 EdgeOne → nginx → 主后台传 600 KB 的图是否成功；断网时本机留存，联网后自动补传 |
| 12 | 关掉子开关 | `CAMERA` 是否变成拒绝，`disallow_camera_toggle` 是否撤销，本机没传的照片是否删掉 |
| 13 | Play 保护机制 | 正式签名的新包自升级时会不会弹拦截框 |

## 需要拍板的选择

1. **平板上的提示方式**（推荐 B）
   - A：静默，只有系统绿点；
   - **B：拍完立刻弹 10 秒提示**（推荐）；
   - C：先弹提示，倒计时 3 秒再拍。C 最透明，但拿着平板的人会先挡镜头。
2. **策略放哪**（推荐前者）
   - **`findDevice` 下面的子开关 `photo`，带自己的门店范围，默认关，先只开 1042**（推荐）；
   - 另开一个顶层开关。
3. **照片保留多久**（推荐 30 天）
   - 7 天 / **30 天 + 可保全**（推荐）/ 90 天。
4. **权限**（推荐前者）
   - **新增 TakePhoto、ViewPhoto 两个码，不授任何角色。超级管理员自动拥有这一点照现状接受，靠理由、次数、提示、审计兜底**（推荐）；
   - 要求改超级管理员的设计，把这两项排除在外。这会动到全站的权限判断，不推荐。
5. **下发门槛**（推荐前者）
   - **理由必填 + 每台每 24 小时最多 3 次**（推荐）；
   - 在此之上，再要求两人审批。等丢失模式做好后，还可以要求先「标记丢失」。
6. **离线时的指令**（推荐前者）
   - **30 分钟过期**（推荐）。「重新联网自动拍」放到第 2 期丢失模式；
   - 现在就把有效期拉长到 24 小时。
7. **合规前置**（推荐前者）
   - **法务确认 + 提前 14 天书面告知员工 + 入口告示核对 + 机身标签都做完，才打开策略**（推荐）；
   - 先在总部 1042 小范围试，同时补告知。即便只在 1042 试，也要先对 1042 的员工书面告知。

## 第 1 期实现记录（12-06）

用户 12-06 晚拍板，「需要拍板的选择」7 条全按推荐：

1. 拍完立刻亮屏弹 10 秒提示（`noticeAfterCapture` 默认 true），不事先提示；
2. 策略放在 `findDevice.photo {enabled, allStores, storeCodes, noticeAfterCapture}`，带门店范围，默认关；
3. 照片 30 天自动删，可保全；
4. 新权限码 TakePhoto / ViewPhoto，不授任何角色；
5. 理由必填，每台每 24 小时最多 3 条；
6. 指令有效期 30 分钟，「重新联网自动拍」不做；
7. 开线上策略前要法务确认，并提前 14 天书面告知员工。

管家、主后台、Web、员工 App 四端一个 PR。**本次只写代码：未部署、未出管家安装包、未发 OTA、没碰平板、线上策略没改。**

### 四端约定

任何一端改字段名，四端一起改。JSON 一律 camelCase。

- **策略（主后台 → 管家）：**`"findDevice": { "enabled": true, "photo": { "enabled": true, "noticeAfterCapture": true } }`。
  - `photo.enabled` 由主后台按「查找设备范围 ∧ 拍照范围」算好。`findDevice.enabled=false` 时它一定是 false。
  - 管家遇到缺失、null、不是对象、或 `enabled` 不是明确的 true，都按拍照关处理；再与 `findDevice.enabled` 取「且」。
  - `noticeAfterCapture` 缺失或不是布尔时按 true。
- **指令 `photo`：**复用 commands 表，形状 `{ id, type }`，不带参数。一条指令先前摄、后后摄，各拍一张。有效期 30 分钟。
  - 至少拍到一张回 `DONE`；一张没拍到回 `FAILED`。
  - detail 的格式是 `front:<S>[,dark] back:<S>[,dark]`。`<S>` 取 `OK` / `CAMERA_IN_USE` / `CAMERA_ERROR` / `TIMEOUT` / `NO_CAMERA`。
  - 拍之前就被拦下的，FAILED 的 detail 取 `DISABLED` / `NOT_UNLOCKED` / `PERMISSION_DENIED` / `CAMERA_DISABLED` / `NO_CAMERA` / `FGS_NOT_ALLOWED` / `BUSY`。
- **上传（管家 → 主后台）：**`PUT /api/device-agent/photos/{commandId}/{front|back}`。
  - 凭据请求头同心跳；另带 `Content-Type: image/jpeg`、`X-Photo-Captured-At-Ms`、`X-Photo-Dark`。正文是 JPEG 原始字节，≤ 614400 字节。
  - 成功回 200 `{photoId, duplicate}`。同一指令同一镜头重复上传，回原来那张，不覆盖。
  - 管家的处理：
    - 2xx：删本机文件；
    - 网络错误、401 / 408 / 429 / 5xx：留着，下一轮重试；
    - 其它 4xx：删掉，不再重试。
  - 主后台的返回：
    - 永久拒收回 400 `DEVICE_AGENT_PHOTO_UPLOAD_REJECTED`；
    - 不是 JPEG 回 415；
    - 超大回 413；
    - COS 写失败回 503；
    - 每台每分钟超过 10 次回 429。
- **心跳顶层 `camera`：**`{permission, lenses{front,back}, disabledByPolicy, toggleLocked, pendingUploads, lastCapture}`。只在「查找设备开 ∧ 拍照开 ∧ 已解锁」时带。
  - `permission` 取 `GRANTED` / `DENIED` / `NOT_ADMIN_GRANTABLE`。
  - 主后台给管理端的心跳原文会删掉 `camera.lastCapture`。
- **管理端接口（前缀 `/api/device-agent/admin`）：**
  - `GET devices/{id}/photo-precheck`（TakePhoto）：返回能不能拍、剩余次数与下次可拍时间、有没有一条在等，以及 `network`（`STORE` / `AWAY` / `UNKNOWN`）。`network` 只给结论，不给坐标或 Wi-Fi 名。
  - `POST devices/{id}/photo`（TakePhoto）：请求 `{reasonCode, reasonNote, acknowledged}`。
    - `OTHER` 时说明去掉首尾空格后至少 10 个字，任何时候最多 200 字；`acknowledged` 必须为 true。
  - `GET devices/{id}/photos?days=30`（ViewPhoto）：按指令分组。days 取 1–90，最多 200 组，带「谁看过、看过几次」。
  - `GET photos/{photoId}`（ViewPhoto）：返回 `image/jpeg` 字节，`no-store`，每次记一条 `VIEWED`。加 `?download=1` 记 `DOWNLOADED`，并作附件下载。
  - `POST photos/{photoId}/hold`、`/unhold`、`/delete`（ViewPhoto）：理由 4–200 字。保全中的照片不能删（409）。
- **设备 DTO 新增字段：**`photoInScope`、`photoReporting`、`canTakePhoto`、`photoUnavailableReason`、`latestPhotoCommand`、`latestPhotoUploadedCount`。
  - `photoUnavailableReason` 取 `REVOKED` / `NOT_IN_SCOPE` / `NOT_REPORTING` / `PERMISSION_NOT_GRANTED` / `CAMERA_DISABLED` / `NO_CAMERA`。
- **审计事件：**`REQUESTED`（带理由）、`UPLOADED`、`VIEWED`、`DOWNLOADED`、`HELD`、`UNHELD`、`DELETED`、`PURGED`。

### 主后台

- **迁移 `20261206.004-device-agent-photo`：**排在主库迁移链末尾。上线前须显式跑 `--schema=migrate`。
  - 新建 `DeviceAgentPhoto` 表，索引有 `UX_DeviceAgentPhoto_PhotoGuid`、`UX_DeviceAgentPhoto_Command`（CommandId + Lens 唯一）、`IX_DeviceAgentPhoto_Device`。
  - 新建 `DeviceAgentPhotoEvent` 表，索引 `IX_DeviceAgentPhotoEvent_Command`。
  - 幂等插入两个权限码，不改任何现有表。
  - 只读门禁错误号 54950–54955（54956–54958 预留没用），54959 是集成测试自检。
- **下拍照指令：**拦截顺序固定：设备不存在 → 已吊销 → 不能拍 → 已有一条在等 → 24 小时次数用完 → 理由不合格 → 服务器没配存储。
  - 次数按下达时间滚动计算，失败的也算。
  - 指令和 `REQUESTED` 审计在同一个事务里写，写完唤醒长轮询。
- **收照片：**依次校验镜头、指令归属与类型；已经收过的回 duplicate；再校验 24 小时接收窗口、大小、JPEG 宽高（≤ 2048）。
  - 校验通过后写 COS（私有对象，`x-cos-acl: private` 参与签名），再插表。
  - 两个并发重传撞唯一索引时，输的那个删掉自己刚写的对象，回胜出那张。
- **照片存储：**照片只存在腾讯云 COS 私有对象里，字节只经主后台进出，不给预签名地址。
- **到期清理：**接在电池日任务后面，每天跑一次。
  - 每次最多 500 张，跳过保全中的。
  - COS 删除失败的留到第二天再删。
  - 清理有失败不算任务失败，免得电池任务被每 30 分钟重跑一遍。
- **限流：**新策略 `device-agent-photo-upload`，每台每分钟 10 次。按形状合法的设备编号分区，不合法的按 IP 分区。超限回 429 `RATE_LIMITED`，全局默认是 503。

### 管家

- **新增文件：**`core/Photo.kt`（纯 Kotlin：策略解析、前置检查、结果格式、尺寸与重压缩、上传分类、心跳 `camera`、提示文案选择）；`finddevice/` 下的 `CameraShooter.kt`（Camera2）、`PhotoCapture.kt`（编排与上传）、`PhotoActivity.kt`（备用全屏页与拍完提示页）、`PhotoQueueStore.kt`（本机队列）；测试 `PhotoTest.kt`。
- **清单：**加 `CAMERA`、`FOREGROUND_SERVICE_CAMERA`。`uses-feature` 一律 `required=false`。`PhotoService` 的类型是 `foregroundServiceType="camera"`。
- **策略开时：**给自己授 `CAMERA` 并固定，加 `disallow_camera_toggle`。
- **策略关时：**`CAMERA` 固定为拒绝，只撤销管家自己加的那条限制，并删掉本机还没传的照片。
- **照片大小：**长边 ≤ 1600、质量 80。超过 600 KB 时转正方向，缩到长边 1280，质量依次降到 70、60 重压。压不下来记 `CAMERA_ERROR`。

### Web

- 平板详情抽屉 › 查找设备一节加「远程拍照」按钮（要 TakePhoto）。点了先调 precheck，再弹 `TakePhotoModal`：
  - 选理由、填说明，勾「我知道照片可能拍到员工或顾客」。
  - 显示剩余次数。`AWAY` 时红字提醒，`UNKNOWN` 时灰字提示。
  - 策略关了「拍完提示平板」时，换成「店员不会看到提示」的文案。
- 「远程照片」小节（`RemotePhotosSection`，要 ViewPhoto）：
  - 按指令分组，显示理由、谁下的、谁看过几次。天数可选 7 / 30 / 90，默认 30。
  - **每组要点「显示照片」才取图**：服务端每取一张就记一条 `VIEWED`，自动加载会把审计记乱。
  - 取图用带鉴权的 blob → `URL.createObjectURL`，关掉时 revoke。大图复用缩略图的 blob。下载每次都带 `?download=1` 重新取，让服务端记 `DOWNLOADED`。
  - 保全 / 取消保全 / 删除都要填理由（4–200 字）。
  - 小节静态引入，留在设备管家页面自己的 chunk 里，不单独 lazy 拆块：单独拆会让 manifest 丢掉页面入口，包体门禁不认。
- 策略页「查找设备」下加「远程拍照」子开关：门店范围、全部门店、拍完提示平板。
  - 保存前，如果实际生效范围（查找设备范围 ∩ 拍照范围）变大，或拍照从关变开，就弹合规确认框。
  - 确认框有四项：法务确认、提前 14 天书面告知员工、入口告示与机身标签、隐私政策。四项全勾才能保存。
- 中英文案各 860 个键，两边一致。

### 员工 App

- 平板详情的「查找设备」页签加「远程拍照」：
  - 先调 precheck，再弹确认单：选理由、填说明，并勾选「我知道照片可能拍到员工或顾客」。`AWAY` 时红字提醒，`UNKNOWN` 时灰字提示。
  - 照片按指令分组，按需加载。
- 取图带令牌取字节，校验是 JPEG 后转成内存里的 `data:` 地址。不写文件、不进 react-query 缓存、不存相册。
- 第 1 期只看不下载，不做保全 / 删除。权限码 `canTakePhoto` / `canViewPhoto` 两个都有文案。
- 纯 JS，可以走 OTA。

### 与方案的差异

1. **用户限制名：**实际值是 `disallow_camera_toggle`（`UserManager.DISALLOW_CAMERA_TOGGLE`），方案原写 `no_camera_toggle`。正文与真机清单已一并改正。
2. **删除接口改成 `POST photos/{id}/delete`：**方案写的是 `DELETE`。改成 POST 是为了和 hold / unhold 一样带理由正文。
3. **新增「拍照前查一下」接口 `photo-precheck`：**方案没有。确认框要显示剩余次数和「在不在门店」，所以加了它。
4. **审计流水不自动清：**方案写保留 2 年。年限要等法务定，第 1 期先不清。照片本身照方案 30 天删。
5. **拍照要求查找设备已开：**策略保存时，启用拍照必须同时启用查找设备；拍照范围也得选门店，或明确勾「全部门店」。
6. **`acknowledged` 由服务端强制：**不只是前端勾选，服务端也校验必须为 true。
7. **设备列表加拍照字段：**见上面「设备 DTO」。`photo` 指令不进 `latestFindCommand`，也不进查找设备的指令类型数组。
8. **`photo` 不是对象时：**管家照 findDevice 的写法，在 `policyProblems` 报一条，同时按关处理。
9. **`camera.permission` 的取值口径：**实际已授就报 `GRANTED`；没授时，系统明确说管理员代授不了才报 `NOT_ADMIN_GRANTABLE`，其余报 `DENIED`。
10. **`FGS_NOT_ALLOWED` 的覆盖面更大：**宿主起不来、转不了前台、10 秒内没报到，都归这一类。
11. **镜头错误归类：**`CameraAccessException` 的 DISCONNECTED / IN_USE / MAX_CAMERAS_IN_USE 和 `onError` 的「被占用」两种记 `CAMERA_IN_USE`，其余记 `CAMERA_ERROR`。
12. **上传节奏：**一轮上传遇到第一张要重试的就停（后面的多半也一样）；1xx / 3xx 也按重试，24 小时后服务端拒收，自然放弃。照片在心跳之后才上传，Web 上可能晚约 30 秒才看到。
13. **存不进本机队列：**照片存不进本机队列（磁盘满 / 写失败）时，那只镜头报 `CAMERA_ERROR`，不报 `OK`。
14. **自动对焦：**`camera.autofocus` 标为 optional。
15. **`lastCapture.atMs`：**记的是开始拍的时刻，不是拍完的时刻。
16. **状态页：**拍过照或拍照开着时，才显示「最近一次远程拍照」。
17. **Web 缩略图不自动加载：**每组要点「显示照片」才取，原因见上面 Web 一节。下载不复用缩略图的 blob，每次重新取。
18. **Web 每组的「当时位置」：**从已经加载的位置记录里，挑拍照时刻前后一段时间内最近的一条，显示当时连的 Wi-Fi，可点开看位置。要有 ViewLocation 权限才有；没有时不显示，也不为此单独请求。
19. **员工 App「指令记录」页签：**不列拍照指令。拍照指令只在「远程拍照」一节里显示。

### 测试

- **主后台：**
  - 全量单测（不含 `Category=SQL`）全部通过。新增 `DeviceAgentPhotoTests` 16 条，覆盖规则、策略、下指令、上传、管理端、清理和控制器，已加进 csproj 的 Compile 清单。
  - 本机 SQL Server 容器跑设备管家相关的集成测试 6/6 通过。新增照片迁移的门禁 / 重跑 / 权限行用例，真表跑通「心跳 → 远程拍照 → 上传 → 列表 → 取图 → 保全 → 删除 → 清理 → 吊销」。
- **管家：**`testDebugUnitTest` 186 条、0 失败；`assembleDebug`、`lintDebug` 通过。新增 `PhotoTest`，只覆盖纯逻辑。用到安卓类的部分（Camera2、前台服务、全屏页、本机队列）只编译过，没有单测；备用路线没跑过。
- **Web：**`typecheck`、`test:ci`（web-esbuild 573 个文件，含新增的 `photoLogic.test.ts` 与 `deviceAgentPhotoService.test.ts`）、`build:ci --manifest`、`verify:bundle` 都通过。没在浏览器里目测。
- **员工 App：**`tsc`、`eslint`（0 错误）、`test:ci` 都通过，含新增的 `photo-images.test.ts` 和补充的 logic / api-normalization / routes-access 用例。没在模拟器里点过。
- GitNexus 索引里没有设备管家的 Kotlin 符号，管家侧的影响面改用 `rg` 与调用点核对。

### 上线前

- 「合规前置」一节的四件事都做完，才打开策略：法务确认、提前 14 天书面告知员工、入口告示核对、机身标签。
- 顺序照「上线」一节：迁移（显式 `--schema=migrate`）→ 主后台 → Web → 管家安装包（只给 1042 开自升级）→ 策略只给 1042 开 `findDevice.photo` → 联想真机验证 → 员工 App OTA → 逐店放量。
- 「真机验证清单」13 条一条都没验。碰平板前要先问用户。

## 第 2 期实现记录：不依赖丢失模式的两项（12-06）

12-06 晚用户定第 2 期做「两项代码 + 丢失模式方案」：

- 这里只记两项代码：照片传回推送给发起人、Web 拍照审计明细。
- 「重新联网自动拍」跟丢失模式走，另写方案 [`2026-12-06-android-device-agent-lost-mode.md`](2026-12-06-android-device-agent-lost-mode.md)，待拍板。

**不加迁移、不加权限码、不出管家安装包。** 改动在主后台、Web、员工 App 三端；员工 App 是纯 JS，可以走 OTA。

### 照片传回推送（`device-agent.photo-uploaded`）

- **何时发：**某条拍照指令的第一张照片入库成功时发一次。
  - 幂等键 `device-agent-photo:{commandId}`：第二只镜头也会交给发布器，但同键只保留第一条。
  - 同一镜头重传直接回 duplicate，不会走到推送。
- **发给谁：**只发给下指令的人。
  - 指令表只记了登录名（`RequestedBy` = `User.Identity.Name` = `User.Username`），推送时按登录名反查账号，只认启用、未删除、并且唯一的那一个。
  - 查不到或匹配到多个就不发，只记 Information 日志，不猜人。
- **出错不影响上传：**照片已经存好，推送失败只记 Warning。推送不跟随请求的取消令牌，否则管家断开连接这次推送就丢了，而重传会回 duplicate、不会再走到推送。
- **站内通知内容：**
  - 标题 `Remote photo received`，正文 `Tablet {序列号} (store {门店}) has uploaded the remote photo.`。
  - 和其他业务通知一样，标题正文是后端固定的英文，员工 App 中英文界面都原样显示。
  - 没有序列号时，正文退回设备编号前 8 位。
  - Data 只带 `deviceId` 与 `commandId`，不含照片；30 天后过期。
- **锁屏推送：**`device-agent.` 加进 `ExpoPushOptions.DefaultSensitiveTypePrefixes`（原有 `face.`、`approval.`），示例配置和 runbook 已同步。
  - 锁屏只显示通用文案，推送 data 只有 `notificationId` 与 `type`。
  - **生产如果显式配置了 `Push:Expo:SensitiveTypePrefixes`，会整个替换默认值，上线前要手动补上 `device-agent.`**（runbook 已写明）。
- **员工 App：**
  - 点系统推送照旧进通知收件箱，因为推送 data 里没有 deviceId，定位不到是哪台平板。
  - 在收件箱里点这条通知，读站内通知的 `data.deviceId`，先校验是 32 位十六进制，再进该平板详情的「查找设备」页签（路由带 `tab=find`）。
  - 当前账号进不了设备管家，或 deviceId 不合法，就只标已读、不跳转。
  - 有设备管家权限但没有看照片权限的照样跳过去，照片区由页签自己按权限隐藏。
- **Web：**没有通知中心，不改。

### 拍照审计明细（`GET /api/device-agent/admin/photo-events`）

- **权限：**沿用 ViewPhoto，不加新权限码。响应 `Cache-Control: no-store`。查审计本身不再记审计。
- **筛选：**全部可选。不合法回 400 `DEVICE_AGENT_INVALID_REQUEST`。

| 参数 | 规则 |
|---|---|
| `days` | 1–366，默认 30 |
| `storeCode` | 门店 |
| `deviceId` | 设备编号（不分大小写）或序列号都认，含已吊销的平板 |
| `eventType` | 8 种事件之一，不分大小写 |
| `actor` | 操作人，精确匹配、不分大小写 |
| `commandId` | 指令号 |
| `page` / `pageSize` | 每页 1–200 条，默认 50 |

- **排序：**时间倒序，同一时刻按流水号倒序。
- **补查：**每行补上设备编号、序列号、照片编号和镜头。流水里只存内部主键，一页最多补查两次。
- **Web：**设备管家页顶部「拍照审计」按钮（有 ViewPhoto 才显示）打开抽屉，不加新路由。
  - 抽屉里可按天数、门店、平板（编号或序列号）、事件类型、操作人、指令号筛选，服务端分页。
  - 「门店 / 平板」列优先显示序列号，没有才显示设备编号。
  - 从照片组打开时，按该组下达时间自动选能覆盖它的最小天数（7 / 30 / 90 / 366），免得太早的组查不到下达记录。
  - 远程照片每组有「审计」链接，打开同一个抽屉并预填指令号。
  - 中英文案同步。

### 测试

- **主后台：**
  - 新增 4 条单测：首张推送 / 重传不推 / 同键去重；发起人账号不唯一、已停用或已删除时不推，推送抛错不影响上传；审计的默认范围、排序、补查、各筛选与分页；参数校验与 `no-store`。
  - 敏感前缀的默认值、示例配置断言已更新。
  - 本机 SQL Server 容器里，真表用例加了审计查询：分页、`LOWER()` 比较、按平板 `IN` 筛都能正确翻译。
- **Web：**`typecheck`、`test:ci`、`build:ci --manifest`、`verify:bundle` 都通过。服务层的白名单与截断、筛选转查询参数、理由码与上传说明的翻译都有用例；还加了路由契约检查：没有权限不显示入口、抽屉不单独 lazy、不加新路由。没在浏览器里目测。
- **员工 App：**`typecheck`、`eslint`、`test:ci` 都通过。补了收件箱跳转、推送去向、详情页签参数、设备编号格式的用例；类型常量和设备编号格式都有读后端源码的契约检查。没在模拟器里点过。

### 上线前

- 主后台和 Web 一起部署。没有迁移，审计按钮复用已有的 ViewPhoto。
- 核对生产的 `Push:Expo:SensitiveTypePrefixes`：如果显式配置了，要补上 `device-agent.`，否则锁屏会显示带平板序列号的正文。
- 员工 App 走 OTA。没更新的旧版收件箱把这类通知当未知类型，只标已读、不跳转，不会出错。
- 推送只在有人真的下拍照指令时才会发；策略开关和合规前置照第 1 期不变。
