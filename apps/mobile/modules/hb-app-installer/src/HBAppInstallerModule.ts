// Expo SDK 58 起 expo-modules-core 只作为 expo 的内部依赖安装（不再提升到顶层 node_modules），
// 原生模块 API 统一从 expo 主包导入（expo 原样再导出同一实现）。
import { requireOptionalNativeModule } from "expo";

import type {
  ApkDownloadProgressEvent,
  DownloadApkRequest,
  DownloadedApkResult,
  InstallPermissionStatus,
  InstallVerifiedApkRequest,
  InstallVerifiedApkResult,
} from "./HBAppInstaller.types";

export type HBAppInstallerNativeModule = {
  /**
   * 本安装包能否自己下载安装 APK。商店版（Google Play）为 false；
   * 旧原生包没有该常量（undefined），按支持处理。
   */
  readonly selfUpdateSupported?: boolean;
  /** 新原生包才会发出 onDownloadProgress；旧包或测试替身可能收不到事件。 */
  addListener?(
    eventName: "onDownloadProgress",
    listener: (event: ApkDownloadProgressEvent) => void,
  ): { remove(): void };
  getInstallPermissionStatus(): Promise<InstallPermissionStatus>;
  openInstallPermissionSettings(): Promise<void>;
  getDownloadDirectory(): Promise<string>;
  downloadApk(request: DownloadApkRequest): Promise<DownloadedApkResult>;
  verifyApk(request: InstallVerifiedApkRequest): Promise<{
    verified: true;
    packageName: string;
    versionCode: number;
  }>;
  removeDownloadedApk(fileUri: string): Promise<void>;
  installVerifiedApk(request: InstallVerifiedApkRequest): Promise<InstallVerifiedApkResult>;
};

/**
 * 新包可选发现原生安装器；旧原生包没有该模块时，JS 必须安全降级到兼容下载器。
 */
export default requireOptionalNativeModule<HBAppInstallerNativeModule>("HBAppInstaller");
