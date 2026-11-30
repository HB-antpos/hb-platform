import { Platform } from "react-native";

/** 原生 HBAppInstaller.downloadApk 的请求；只下载到本应用专用缓存目录。 */
export type DownloadApkRequest = Readonly<{
  url: string;
  destinationFileUri: string;
  expectedSizeBytes: number;
  trustedOrigins: readonly string[];
}>;

/** 原生下载进度事件；destinationFileUri 原样回传 JS 发起下载时的目标 URI。 */
export type ApkDownloadProgressEvent = Readonly<{
  destinationFileUri: string;
  bytesWritten: number;
  totalBytes: number;
}>;

export type DownloadedApkResult = Readonly<{
  fileUri: string;
  sizeBytes: number;
  finalUrl: string;
}>;

/** Android 当前包是否被系统允许发起 APK 安装（「安装未知应用」开关）。 */
export type InstallPermissionStatus = "granted" | "denied";

export type InstallVerifiedApkRequest = Readonly<{
  fileUri: string;
  expectedSha256Hex: string;
  expectedPackageName: string;
  expectedVersionCode: number;
  expectedVersionName: string;
  expectedSigningCertificateSha256: string;
}>;

export type InstallVerifiedApkResult = Readonly<{
  launched: true;
  packageName: string;
  versionCode: number;
}>;

export type VerifyDownloadedApkRequest = InstallVerifiedApkRequest;

/** 本机已装 HB POS 的身份；签名多于一个或读不出时为 null。 */
export type InstalledApkIdentity = Readonly<{
  packageName: string;
  versionCode: number;
  versionName: string | null;
  signingCertificateSha256: string | null;
}>;

/** 原生模块 HBAppInstaller（modules/hb-app-installer）的 JS 视图。 */
export type AndroidApkInstallerNativePort = Readonly<{
  /** 新原生包才会发出 onDownloadProgress；测试替身可能没有。 */
  addListener?(
    eventName: "onDownloadProgress",
    listener: (event: ApkDownloadProgressEvent) => void,
  ): Readonly<{ remove(): void }>;
  getInstalledIdentity(): Promise<InstalledApkIdentity>;
  getInstallPermissionStatus(): Promise<InstallPermissionStatus>;
  openInstallPermissionSettings(): Promise<void>;
  getDownloadDirectory(): Promise<string>;
  downloadApk(request: DownloadApkRequest): Promise<DownloadedApkResult>;
  removeDownloadedApk(fileUri: string): Promise<void>;
  installVerifiedApk(
    request: InstallVerifiedApkRequest,
  ): Promise<InstallVerifiedApkResult>;
  verifyDownloadedApk(request: VerifyDownloadedApkRequest): Promise<void>;
}>;

/**
 * 只有带 HBAppInstaller 模块的安卓平板原生包能在 App 内下载并安装新 APK。
 * iPad 一律返回 null（走 App Store / TestFlight）；更早的安卓原生包同样拿不到模块，
 * 这时 APK 更新整条链路静默关闭，只能像以前一样在浏览器里手动下载安装一次。
 */
export function loadAndroidApkInstallerNativeModule(): AndroidApkInstallerNativePort | null {
  if (Platform.OS !== "android") return null;
  // 同步 require：Node / Jest 测试不触碰 expo 原生入口。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { requireOptionalNativeModule } = require("expo") as typeof import("expo");
  return requireOptionalNativeModule<AndroidApkInstallerNativePort>(
    "HBAppInstaller",
  );
}
