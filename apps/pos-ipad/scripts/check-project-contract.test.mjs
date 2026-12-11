import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const appRoot = new URL("../", import.meta.url);
const workspaceRoot = new URL("../../", appRoot);
const packageJson = JSON.parse(readFileSync(new URL("package.json", appRoot), "utf8"));
const packageLock = JSON.parse(
  readFileSync(new URL("package-lock.json", workspaceRoot), "utf8"),
);
const appLockEntry = packageLock.packages["apps/pos-ipad"];
const appConfigSource = readFileSync(new URL("app.config.ts", appRoot), "utf8");
const easConfig = JSON.parse(readFileSync(new URL("eas.json", appRoot), "utf8"));
const appProvidersSource = readFileSync(
  new URL("src/app-providers.tsx", appRoot),
  "utf8",
);
const appEntrySource = readFileSync(new URL("index.js", appRoot), "utf8");
function introspectablePlatforms(source) {
  const match = /platforms:\s*\[([^\]]*)\]/u.exec(source);
  return match ? [...match[1].matchAll(/"([^"]+)"/gu)].map((item) => item[1]) : [];
}
const routeFiles = readdirSync(new URL("app/", appRoot), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);

assert.equal(packageJson.name, "@hb/pos-ipad");
assert.equal(packageJson.version, "0.2.0");
assert.equal(appLockEntry.name, "@hb/pos-ipad");
assert.equal(appLockEntry.version, "0.2.0");
assert.equal(packageJson.main, "index.js");
assert.equal(
  appEntrySource.trim(),
  [
    'import "./src/core/performance/business-startup-origin";',
    'import "./src/core/performance/business-startup-clock";',
    'import "./src/core/peripherals/customer-display/native/external-display-native-module";',
    'import "./src/core/observability/sentry";',
    'import "expo-router/entry";',
  ].join("\n"),
  "自定义入口必须先捕获无依赖性能原点，再注册计时器、客显与 Sentry，最后交给 Expo Router。",
);
assert.equal(packageJson.private, true);
// 安卓平板版与 iPad 共用工程：必须有安卓启动与 prebuild 入口。
assert.match(packageJson.scripts.android ?? "", /expo run:android/);
assert.match(packageJson.scripts["prebuild:android"] ?? "", /expo prebuild --platform android/);
assert.deepEqual(introspectablePlatforms(appConfigSource), ["ios", "android"]);
assert.match(
  packageJson.scripts["test:sync-history"],
  /src\/features\/sync-history\/\*\.rntl\.test\.tsx/,
  "默认同步历史测试必须包含屏幕 RNTL 用例。",
);
assert.match(appConfigSource, /com\.hbweb\.posipad/);
assert.match(appConfigSource, /supportedInterfaceOrientations/);
// iPadOS 26+ 声明全屏的 App 被当作不可缩放，外屏只镜像、不创建客显场景，所以禁止重新声明全屏。
assert.doesNotMatch(
  appConfigSource,
  /UIRequiresFullScreen\s*:|requireFullScreen:\s*true/u,
  "HB POS 不能声明全屏，否则 iPadOS 26+ 外接客显永远拿不到外屏场景。",
);
assert.match(
  appConfigSource,
  /"expo-screen-orientation",\s*\{\s*initialOrientation:\s*"LANDSCAPE"\s*\}/u,
  "去掉全屏声明后必须由 expo-screen-orientation 在原生层锁定横屏。",
);
assert.match(
  appConfigSource,
  /isTabletOnly:\s*true/,
  "HB POS 必须生成仅支持 iPad 的原生二进制，不能要求 iPhone App Store 截图。",
);
assert.match(appConfigSource, /useSQLCipher:\s*true/);
assert.match(
  appConfigSource,
  /"expo-audio"[\s\S]*microphonePermission:\s*false[\s\S]*recordAudioAndroid:\s*false/u,
  "仅播放的 POS 音效必须显式禁用麦克风与 Android 录音权限。",
);
assert.match(
  appConfigSource,
  /"expo-camera"[\s\S]*microphonePermission:\s*false[\s\S]*recordAudioAndroid:\s*false/u,
  "仅扫码的相机插件必须显式禁用麦克风与 Android 录音权限。",
);
assert.match(appConfigSource, /\.\/plugins\/with-hb-printer/);
assert.match(appConfigSource, /\.\/plugins\/with-hb-external-display/);
assert.match(appProvidersSource, /PeripheralStatusBridge/);
assert.equal(
  routeFiles.some((name) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name)),
  false,
  "Expo Router app/ 目录不得包含测试文件，避免测试依赖进入生产 bundle。",
);
assert.equal(easConfig.build.development.developmentClient, true);
assert.equal(easConfig.build.preview.distribution, "internal");
assert.equal(easConfig.build.production.distribution, "store");
for (const profile of ["preview", "production"]) {
  assert.equal(
    easConfig.build[profile].android?.buildType,
    "apk",
    `${profile} 安卓构建必须产出签名 APK（受控安装，不上 Google Play）。`,
  );
}
assert.equal(
  easConfig.cli.appVersionSource,
  "remote",
  "动态 app.config.ts 必须使用 EAS 远程 build number，才能安全自动递增生产构建。",
);
assert.equal(
  easConfig.build.production.autoIncrement,
  true,
  "生产 Store 构建必须自动递增远程 build number。",
);
assert.equal(
  easConfig.build.production.env.EXPO_PUBLIC_HBPOS_EAS_PROJECT_ID,
  "b6491153-83a0-4fe0-9016-49e61e69ed97",
  "Production 远端构建必须能解析固定的 EAS projectId。",
);
assert.equal(
  easConfig.build.production.env.EXPO_PUBLIC_HBPOS_UPDATES_URL,
  "https://u.expo.dev/b6491153-83a0-4fe0-9016-49e61e69ed97",
  "Production 远端构建必须固定到同一 EAS Updates URL。",
);
assert.equal(
  easConfig.submit.production.ios.ascAppId,
  "6802176079",
  "HB POS 生产提交必须固定到 com.hbweb.posipad 对应的 App Store Connect 记录。",
);

const introspectedConfig = JSON.parse(
  execFileSync("npx", ["expo", "config", "--type", "introspect", "--json"], {
    cwd: fileURLToPath(appRoot),
    encoding: "utf8",
  }),
);
assert.equal(introspectedConfig.version, "0.2.0");
assert.equal(
  introspectedConfig.ios?.isTabletOnly,
  true,
  "Expo 最终配置必须把 TARGETED_DEVICE_FAMILY 收窄为 iPad。",
);
assert.deepEqual(introspectedConfig.runtimeVersion, {
  policy: "appVersion",
});
const audioPlugin = introspectedConfig.plugins?.find(
  (plugin) => Array.isArray(plugin) && plugin[0] === "expo-audio",
);
const cameraPlugin = introspectedConfig.plugins?.find(
  (plugin) => Array.isArray(plugin) && plugin[0] === "expo-camera",
);
assert.ok(Array.isArray(audioPlugin), "必须保留 expo-audio 插件。");
assert.ok(Array.isArray(cameraPlugin), "必须保留 expo-camera 插件。");
assert.equal(audioPlugin[1]?.microphonePermission, false);
assert.equal(audioPlugin[1]?.recordAudioAndroid, false);
assert.equal(cameraPlugin[1]?.microphonePermission, false);
assert.equal(cameraPlugin[1]?.recordAudioAndroid, false);

const finalInfoPlist = introspectedConfig.ios?.infoPlist ?? {};
const backgroundModes = Array.isArray(finalInfoPlist.UIBackgroundModes)
  ? finalInfoPlist.UIBackgroundModes
  : [finalInfoPlist.UIBackgroundModes].filter(Boolean);
const androidPermissions = Array.isArray(introspectedConfig.android?.permissions)
  ? introspectedConfig.android.permissions
  : [];
assert.equal(
  Object.hasOwn(finalInfoPlist, "NSMicrophoneUsageDescription"),
  false,
  "最终 iOS 配置不得包含麦克风用途说明。",
);
assert.equal(
  backgroundModes.includes("audio"),
  false,
  "最终 iOS 配置不得启用后台音频模式。",
);
assert.equal(
  androidPermissions.includes("android.permission.RECORD_AUDIO"),
  false,
  "最终 Android 配置不得申请录音权限。",
);

// BLE 扫码枪接入后仍只在前台用蓝牙：不得出现后台蓝牙模式。
assert.equal(
  backgroundModes.includes("bluetooth-central"),
  false,
  "最终 iOS 配置不得启用后台蓝牙（bluetooth-central）。",
);
assert.equal(
  backgroundModes.includes("bluetooth-peripheral"),
  false,
  "最终 iOS 配置不得启用蓝牙外设后台模式。",
);
// 系统权限弹窗要和 App 界面同一种语言：Info.plist 默认英文，中文系统由 locales 覆盖。
// 写死中文曾被 App Store 以 Guideline 4 拒审；这里看的是所有插件写完之后的最终值，新增权限也会被检查到。
const permissionPrompts = Object.fromEntries(
  Object.entries(finalInfoPlist).filter(([key]) => key.endsWith("UsageDescription")),
);
for (const key of [
  "NSBluetoothAlwaysUsageDescription",
  "NSCameraUsageDescription",
  "NSLocalNetworkUsageDescription",
  "NSFaceIDUsageDescription",
]) {
  assert.ok(permissionPrompts[key], `最终 iOS 配置缺少 ${key}。`);
}
for (const [key, value] of Object.entries(permissionPrompts)) {
  assert.doesNotMatch(value, /\p{Script=Han}/u, `${key} 默认说明必须是英文。`);
}
assert.deepEqual(
  introspectedConfig.locales?.en?.ios,
  permissionPrompts,
  "英文本地化必须与 Info.plist 默认说明完全一致。",
);
for (const locale of ["zh-Hans", "zh-Hant"]) {
  const localized = introspectedConfig.locales?.[locale]?.ios ?? {};
  assert.deepEqual(
    Object.keys(localized).sort(),
    Object.keys(permissionPrompts).sort(),
    `${locale} 必须覆盖每一条权限说明。`,
  );
  for (const [key, value] of Object.entries(localized)) {
    assert.match(value, /\p{Script=Han}/u, `${locale} 的 ${key} 必须是中文。`);
  }
}
assert.match(
  permissionPrompts.NSBluetoothAlwaysUsageDescription,
  /receipt printer.*cash drawer.*barcode scanner/u,
  "蓝牙用途说明必须覆盖小票打印机、钱箱和蓝牙扫码枪。",
);

// 明文 http 只对 TXK（澳洲供应商订货，整站没有 https）单域名放开；不得全局放开，也不得丢掉局域网放行。
assert.deepEqual(
  finalInfoPlist.NSAppTransportSecurity,
  {
    NSAllowsArbitraryLoads: false,
    NSAllowsLocalNetworking: true,
    NSExceptionDomains: {
      "txkorders.inzantsales.com": {
        NSExceptionAllowsInsecureHTTPLoads: true,
        NSIncludesSubdomains: false,
      },
    },
  },
  "ATS 只允许 TXK 单域名明文例外，并保留 NSAllowsArbitraryLoads=false、NSAllowsLocalNetworking=true。",
);

console.log("pos-ipad project contract: ok");
