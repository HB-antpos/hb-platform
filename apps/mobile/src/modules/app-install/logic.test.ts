import assert from "node:assert/strict";
import {
  defaultInstallPlatform,
  formatArtifactSize,
  parseAppInstallLinks,
  resolveAndroidInstallUrl,
  resolveAndroidTabletInstallUrl,
  resolveWpfInstallLink,
} from "./logic";

const parsed = parseAppInstallLinks({
  success: true,
  data: {
    ios: {
      version: "1.0.6",
      buildNumber: "50",
      appStoreUrl: "https://apps.apple.com/au/app/id1",
      appleVerifiedAtUtc: "2026-09-22T01:00:00Z",
    },
    android: {
      easBuildId: "b-1",
      appVersion: "1.0.6",
      appBuildVersion: "51",
      downloadUrl: "https://cos.example.com/a.apk",
      artifactSize: 52428800,
      completedAt: "2026-09-23T01:00:00Z",
    },
    androidTablet: {
      easBuildId: "t-4",
      appVersion: "0.2.0",
      appBuildVersion: 4,
      downloadUrl: "https://cos.example.com/tablet.apk",
      artifactSize: 185657189,
      completedAt: "2026-12-01T00:58:00Z",
    },
    wpf: {
      version: "1.0.116",
      downloadUrl: "https://cos.example.com/wpf/1.0.116/setup.exe",
      fileSize: 67318579,
      publishedAt: "2026-11-30T10:16:00Z",
    },
  },
});
assert.equal(parsed.ios?.version, "1.0.6");
assert.equal(parsed.ios?.buildNumber, "50");
assert.equal(parsed.android?.downloadUrl, "https://cos.example.com/a.apk");
assert.equal(formatArtifactSize(parsed.android?.artifactSize ?? null), "50.0 MB");

// 任一端缺失或地址不是 http(s) 时视为暂无版本，不生成二维码。
const partial = parseAppInstallLinks({
  success: true,
  data: { ios: { version: "1.0.6", appStoreUrl: "itms-apps://x" }, android: null },
});
assert.equal(partial.ios, null);
assert.equal(partial.android, null);
assert.deepEqual(parseAppInstallLinks(null), {
  ios: null,
  android: null,
  androidTablet: null,
  wpf: null,
});

// 安卓平板 POS 与员工 App 安卓包同一解析口径；WPF 取版本、大小与建版时间。
assert.equal(parsed.androidTablet?.easBuildId, "t-4");
assert.equal(parsed.androidTablet?.appBuildVersion, "4");
assert.equal(formatArtifactSize(parsed.androidTablet?.artifactSize ?? null), "177.1 MB");
assert.deepEqual(parsed.wpf, {
  version: "1.0.116",
  downloadUrl: "https://cos.example.com/wpf/1.0.116/setup.exe",
  fileSize: 67318579,
  publishedAt: "2026-11-30T10:16:00Z",
});
// 旧后端不返回这两段、或地址异常时，两个新入口按「暂无」处理。
const legacy = parseAppInstallLinks({
  success: true,
  data: {
    androidTablet: { easBuildId: "t", downloadUrl: "file:///x.apk" },
    wpf: { version: "1.0.1", downloadUrl: "javascript:alert(1)", fileSize: -1 },
  },
});
assert.equal(legacy.androidTablet, null);
assert.equal(legacy.wpf, null);
const noSize = parseAppInstallLinks({
  success: true,
  data: { wpf: { downloadUrl: "https://cos.example.com/setup.exe", fileSize: 0 } },
});
assert.deepEqual(noSize.wpf, {
  version: "—",
  downloadUrl: "https://cos.example.com/setup.exe",
  fileSize: null,
  publishedAt: null,
});

// 公网后端用稳定入口；本机/内网后端退回构建直链。
const android = parsed.android!;
assert.equal(
  resolveAndroidInstallUrl(android, "https://hotbargain.vip/api"),
  "https://hotbargain.vip/api/mobile-app-builds/android-latest/download?profile=production",
);
assert.equal(
  resolveAndroidInstallUrl(android, "http://192.168.1.8:5002/api"),
  "https://cos.example.com/a.apk",
);

// 安卓平板 POS：公网后端用 pos-ipad 分区的稳定入口，不能串到员工 App 的安装包。
const tablet = parsed.androidTablet!;
assert.equal(
  resolveAndroidTabletInstallUrl(tablet, "https://hotbargain.vip/api/"),
  "https://hotbargain.vip/api/mobile-app-builds/pos-ipad/android-latest/download?profile=production",
);
assert.equal(
  resolveAndroidTabletInstallUrl(tablet, "http://localhost:5002/api"),
  "https://cos.example.com/tablet.apk",
);
assert.equal(resolveAndroidTabletInstallUrl(tablet, undefined), "https://cos.example.com/tablet.apk");

// WPF：公网后端给站点短链 /wpf（可手输），本机/内网后端退回这一版安装程序直链、不给短地址。
const wpf = parsed.wpf!;
assert.deepEqual(resolveWpfInstallLink(wpf, "https://hotbargain.vip/api"), {
  url: "https://hotbargain.vip/wpf",
  shortLabel: "hotbargain.vip/wpf",
});
assert.deepEqual(resolveWpfInstallLink(wpf, "http://192.168.1.8:5002/api"), {
  url: "https://cos.example.com/wpf/1.0.116/setup.exe",
  shortLabel: null,
});
assert.deepEqual(resolveWpfInstallLink(wpf, "/api"), {
  url: "https://cos.example.com/wpf/1.0.116/setup.exe",
  shortLabel: null,
});

assert.equal(defaultInstallPlatform("android"), "android");
assert.equal(defaultInstallPlatform("ios"), "ios");
assert.equal(defaultInstallPlatform("web"), "ios");

console.log("app-install logic tests passed");
