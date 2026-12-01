# HB POS iPad

`apps/pos-ipad` 是独立的 iPad 收银应用，不复用 `apps/mobile` 的 Bundle ID、EAS Project 或审核配置。

## 本地启动

```bash
cd ../..
npm ci
npm run test --workspace=@hb/pos-ipad
npm run prebuild:ios --workspace=@hb/pos-ipad
npm run ios --workspace=@hb/pos-ipad
```

根目录 `package-lock.json` 是两个 POS App 的唯一依赖锁，根 `postinstall` 是
React Native Scheduler 与 expo-audio 补丁的唯一应用入口。不要在 App 目录建立
独立 lockfile、patch 或执行 app-only install。EAS CLI 仍从本 App 目录运行；npm
workspace discovery 会把依赖安装锚定到仓库根并执行根补丁门禁。

原生打印、SQLCipher 和外接客显必须使用 Development Build，Expo Go 不在支持范围内。

API 地址通过 `EXPO_PUBLIC_HBPOS_API_URL` 注入；可切换的备用 origin 必须在签名构建时通过
`EXPO_PUBLIC_HBPOS_TRUSTED_API_ORIGINS` 明确列出。设备注册成功后仍由 Hbpos.Api 的设备审批和门店权限控制，
持久化设置不能把设备或收银员凭据发送边界扩张到构建白名单之外。

银行卡终端必须通过 `EXPO_PUBLIC_HBPOS_CARD_PROVIDER=square|linkly`
显式选择。Square 与 Linkly 的公开配置可以同时保留，用于恢复切换前已经耐久化的
支付 attempt；未选择 provider 时禁止发起新的银行卡交易。token、密钥和 provider
交易引用不得写入 Expo public extra。

### Zeller 刷卡的开放范围

设置页的 Zeller 页签（配对、启用）在**所有构建**里开放，包括 production 正式包和正式 OTA，
iPad 与安卓平板一致。不再需要任何构建变量，正式构建、OTA 一律用 `--profile production` / production 环境。

- 以前正式版要用 EAS 档位 `production-zeller`（构建变量 `EXPO_PUBLIC_HBPOS_ENABLE_ZELLER=1`）才显示页签。
  开关跟着 JS 包走，普通 production 包或不带开关的 OTA 都会把页签藏起来，安卓平板就是这样没有 Zeller 的。
  该档位与变量已移除，`check-app-update-config.test.mjs` 防止加回来。
- 页签能否操作仍取决于登录员工有没有「设置支付终端」权限
  （`Permissions.PosTerminal.Settings.PaymentTerminal`）；没有权限时支付设置整块只读，也不会出现页签。
- SDK 仍是按需加载：只有打开 Zeller 页签或设置里启用了 Zeller 才加载，没用 Zeller 的门店不受影响。
- Zeller 验证页（`hbpos-ipad://zeller-probe`）会不建订单直接扣款，仍只在非 production 构建里开放。
- Zeller 没有测试环境，任何测试扣款都是真实扣款（最低 AUD 1.00），测完要在 Zeller 后台退款。

## App Store 与 OTA 更新

原生版本策略与 OTA 策略分别检查、缓存和失败回退。生产构建必须显式提供独立
iPad EAS 项目，缺少以下任一配置都会在解析 Expo production config 时终止：

```bash
EXPO_PUBLIC_HBPOS_EAS_PROJECT_ID=<dedicated-project-uuid>
EXPO_PUBLIC_HBPOS_UPDATES_URL=https://u.expo.dev/<dedicated-project-uuid>
```

启动自动检查固定为 `NEVER`；应用只在后台门店策略命中后覆盖受信 channel，
并在下载前后核验 `runtimeVersion` 和 iOS update ID。由于 Expo 的 request
header override 会持久化，Updates 启用时冷启动会先 best-effort 清除旧 channel，
再等待本次可信门店策略。正式发布必须为每个 release 使用独立的
`pos-ipad-release-*` channel；`pos-ipad-production` 只作为原生
bootstrap header，不承载发布内容，也不得复用 `apps/mobile` 的 `production`
channel。中央后台会拒绝重复登记已被其他 release 使用的 channel。

OTA 打包用的是发布工作区本地的 `node_modules`。发布前先在仓库根目录 `npm install`
让 `patches/` 里的依赖补丁打上（拷贝旧的 `node_modules` 会静默漏掉），再执行
`node --test apps/pos-ipad/scripts/check-zeller-display-patch.test.mjs`；漏掉 Zeller
弹层补丁会让安卓平板整屏发灰。

发布并登记 release 使用专用脚本：

```bash
read -rs HBPOS_OTA_ADMIN_JWT
printf '%s' "$HBPOS_OTA_ADMIN_JWT" | \
  HBPOS_OTA_CENTER_BASE_URL=https://<center-host> \
  EXPO_PUBLIC_HBPOS_EAS_PROJECT_ID=<dedicated-project-uuid> \
  EXPO_PUBLIC_HBPOS_UPDATES_URL=https://u.expo.dev/<dedicated-project-uuid> \
  npm run ota:publish -- \
  --runtime-version <runtime-version> \
  --release-channel pos-ipad-release-<unique-release-key> \
  --message "<release-message>" \
  --access-token-stdin
unset HBPOS_OTA_ADMIN_JWT
```

管理员 JWT 必须保持为未 `export` 的 shell 变量并仅通过 stdin 交给脚本；脚本也会
从 EAS 子进程环境中显式剔除该变量以及兼容期 token 变量。

正式流程固定为：使用管理员 JWT 调用
`POST /api/pos-ipad/ota-releases/preflight`，通过后执行
`eas channel:create <channel> --json --non-interactive`，再执行 iOS
`eas update --json`，最后只登记 `/api/pos-ipad/ota-releases`。脚本不会创建或
激活 Center rollout。EAS channel 已存在或创建失败时会在发布内容前终止，也不会
自动删除 channel；因此每次重试发布必须换用全新的 release channel。
脚本与 `eas.json` 同时锁定 EAS CLI `21.3.0`，升级 CLI 前必须先复跑发布顺序和
重复 channel 的失败测试。

可先用 `--dry-run`，并用 `--mock-output-file <path>` 验证已保存的 EAS JSON；
它只打印预期的 channel 创建命令、update 命令和登记 payload，全程不调用 Center
或 EAS。正式流程需要具备 `System.ManageAppDownloads` 权限的三段 base64url
管理员 JWT。交互执行应使用无值参数 `--access-token-stdin` 从管道读取；
自动化仍可只设置 `HBPOS_OTA_CENTER_ACCESS_TOKEN`。两种来源不能同时使用，
`--access-token <token>` 会在任何网络/EAS 调用前被拒绝，避免凭据进入 shell
history 或进程参数。只读 `hbsvc_` service token、非 JWT、空值、多行或超过
4096 bytes 的输入同样会失败，管理员 token 也不会进入 EAS 子进程或命令日志。

如果 EAS update 已成功但 Center 登记失败，脚本会打印可重试登记 payload。
此时不得重新运行发布命令；应保留已经创建的 channel，并使用打印的 payload
单独重试管理员登记接口。
`branch` 与 channel 是不同概念，脚本不会把 EAS JSON 的 `branch` 当作登记 channel；
命令、登记 payload 及 JSON 中若存在的显式 channel 必须一致。

### 安卓平板 OTA

同一个项目的安卓平板（Galaxy Tab 等）与 iPad 共用这套 OTA，但两个平台分别发布、分别登记、分别投放：

- **只有带更新地址的安卓包能收 OTA**：门店分发的 APK 必须用 `--profile production` 构建
  （`eas build -p android --profile production`），且源码已包含安卓 OTA 客户端。`preview` 档没有
  `EXPO_PUBLIC_HBPOS_UPDATES_URL`，装的是什么就一直是什么，只能再手动装新 APK。
- 发布时加 `--platform android`，channel 必须以 `pos-ipad-release-android-` 开头（iPad 发布不能用这个前缀）：

  ```bash
  npm run ota:publish -- --platform android \
    --runtime-version <runtime-version> \
    --release-channel pos-ipad-release-android-<unique-release-key> \
    --message "<release-message>" \
    --access-token-stdin
  ```

- 安卓 App 调 POS API `GET /api/v1/app-updates/pos-ipad/android-ota`（只放行 AndroidTablet 设备），
  后台的发布、全局基线、分店 / 设备覆盖都按平台隔离：iPad 的覆盖不会影响同店安卓平板，反之亦然。
  后台「App 下载」页用平台切换分别管理。
- runtimeVersion 两个平台共用 appVersion。安卓原生层变了（`modules/`、`plugins/`、`patches/`、原生依赖）
  而 appVersion 没变时，旧 APK 也会被判为兼容；发安卓 OTA 前先核对目标 APK 的源提交与本次 OTA 源提交之间
  这些目录没有差异，否则先出新 APK。
- OTA 打包固定按 `production` 档，Zeller 页签在 OTA 后隐藏（与 iPad 相同）。
