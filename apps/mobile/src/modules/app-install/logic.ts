import { unwrapApiEnvelope } from "@/shared/api/api-envelope";
import {
  buildStableAndroidDownloadUrl,
  isPrivateHost,
} from "@/modules/app-downloads/logic";

export type AppInstallPlatform = "ios" | "android";
/** 「装到哪种设备」三选一：员工 App（手机）、安卓平板 POS（门店平板）、WPF 收银端（Windows 电脑）。 */
export type AppInstallTarget = "mobile" | "androidTablet" | "wpf";

export interface AppInstallIos {
  version: string;
  buildNumber: string;
  appStoreUrl: string;
  verifiedAt: string | null;
}

export interface AppInstallAndroid {
  easBuildId: string;
  appVersion: string | null;
  appBuildVersion: string | null;
  downloadUrl: string;
  artifactSize: number | null;
  completedAt: string | null;
}

export interface AppInstallWpf {
  version: string;
  downloadUrl: string;
  fileSize: number | null;
  publishedAt: string | null;
}

export interface AppInstallLinks {
  ios: AppInstallIos | null;
  android: AppInstallAndroid | null;
  androidTablet: AppInstallAndroid | null;
  wpf: AppInstallWpf | null;
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim() || null
    : null;
/** 二维码只接受 http(s) 地址，避免把异常数据编码成无法打开的内容。 */
const httpUrl = (value: unknown) => {
  const url = text(value);
  return url && /^https?:\/\//i.test(url) ? url : null;
};
const positiveSize = (value: unknown) => {
  const size = Number(value);
  return value != null && Number.isFinite(size) && size > 0 ? size : null;
};

/** 员工 App 安卓包与安卓平板 POS 包字段相同，共用一个解析。 */
function parseAndroid(value: unknown): AppInstallAndroid | null {
  const android = record(value);
  const downloadUrl = httpUrl(android?.downloadUrl);
  if (!android || !downloadUrl) return null;
  return {
    easBuildId: text(android.easBuildId) ?? "",
    appVersion: text(android.appVersion),
    appBuildVersion: text(android.appBuildVersion),
    downloadUrl,
    artifactSize: positiveSize(android.artifactSize),
    completedAt: text(android.completedAt),
  };
}

function parseWpf(value: unknown): AppInstallWpf | null {
  const wpf = record(value);
  const downloadUrl = httpUrl(wpf?.downloadUrl);
  if (!wpf || !downloadUrl) return null;
  return {
    version: text(wpf.version) ?? "—",
    downloadUrl,
    fileSize: positiveSize(wpf.fileSize),
    publishedAt: text(wpf.publishedAt),
  };
}

export function parseAppInstallLinks(payload: unknown): AppInstallLinks {
  const root = record(unwrapApiEnvelope(payload)) ?? {};
  const ios = record(root.ios);
  const appStoreUrl = httpUrl(ios?.appStoreUrl);
  return {
    ios:
      ios && appStoreUrl
        ? {
            version: text(ios.version) ?? "—",
            buildNumber: text(ios.buildNumber) ?? "",
            appStoreUrl,
            verifiedAt: text(ios.appleVerifiedAtUtc),
          }
        : null,
    android: parseAndroid(root.android),
    // 旧后端没有这两段：字段缺失按「暂无可下载版本」处理。
    androidTablet: parseAndroid(root.androidTablet),
    wpf: parseWpf(root.wpf),
  };
}

/**
 * 安卓二维码地址：优先后端匿名稳定入口（每次扫码都跳到最新正式包，截图转发也不会过期），
 * 连接本机/内网调试后端时稳定入口别的手机访问不到，退回本次构建的直接下载地址。
 */
export function resolveAndroidInstallUrl(
  android: AppInstallAndroid,
  apiBaseUrl: string | null | undefined,
) {
  return (
    buildStableAndroidDownloadUrl(apiBaseUrl, "mobile", "production") ??
    android.downloadUrl
  );
}

/** 公网 API 基址（去掉末尾斜杠）；本机/内网调试后端返回 null，别的设备访问不到。 */
function publicApiBase(apiBaseUrl: string | null | undefined) {
  const base = apiBaseUrl?.trim().replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(base)) return null;
  try {
    return isPrivateHost(new URL(base).hostname) ? null : base;
  } catch {
    return null;
  }
}

/** 安卓平板 POS 二维码地址：规则同员工 App，稳定入口在 pos-ipad 分区（只登记安卓平板 APK）。 */
export function resolveAndroidTabletInstallUrl(
  tablet: AppInstallAndroid,
  apiBaseUrl: string | null | undefined,
) {
  const base = publicApiBase(apiBaseUrl);
  return base
    ? `${base}/mobile-app-builds/pos-ipad/android-latest/download?profile=production`
    : tablet.downloadUrl;
}

export interface WpfInstallLink {
  /** 复制 / 分享出去的地址。 */
  url: string;
  /** 适合在电脑浏览器手输的短地址（不带协议）；连本机调试后端时没有短地址，为 null。 */
  shortLabel: string | null;
}

/**
 * WPF 安装地址：公网后端用 Web 站点的短链 /wpf（免登录页面，跳到当前生产策略的安装程序，
 * 发新版也不用换链接）；连本机/内网调试后端时退回这一版安装程序的直接地址。
 */
export function resolveWpfInstallLink(
  wpf: AppInstallWpf,
  apiBaseUrl: string | null | undefined,
): WpfInstallLink {
  const base = publicApiBase(apiBaseUrl);
  if (!base) return { url: wpf.downloadUrl, shortLabel: null };
  // Web 站点与 API 同域（API 挂在 /api 下），短链取站点根地址。
  const site = new URL(base);
  return { url: `${site.origin}/wpf`, shortLabel: `${site.host}/wpf` };
}

/** 默认展示当前设备所在平台，其他系统（如 web）落到 iOS。 */
export function defaultInstallPlatform(os: string): AppInstallPlatform {
  return os === "android" ? "android" : "ios";
}

export function formatArtifactSize(bytes: number | null) {
  if (!bytes) return null;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
