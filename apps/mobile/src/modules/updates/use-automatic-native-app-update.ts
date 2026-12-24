import { useEffect, useRef, useState } from "react";
import { Alert, AppState, Platform, type AppStateStatus } from "react-native";
import { toByteArray } from "base64-js";
import { i18n } from "@/shared/i18n/i18n";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import HBAppInstaller, {
  type HBAppInstallerNativeModule,
} from "../../../modules/hb-app-installer/src/HBAppInstallerModule";
import {
  fetchAndroidNativeUpdateDecision,
  isAndroidNativeUpdateRequired,
  parseInstalledAndroidBuildNumber,
  resolveAndroidNativeUpdateDecision,
  shouldCheckAndroidNativeRequiredUpdate,
  type AndroidNativeUpdateDecision,
} from "./android-native-required-update";
import {
  appUpdateMutualExclusion,
  createUpdateLaneRetryGate,
} from "./app-update-mutual-exclusion";
import {
  BACKGROUND_DOWNLOAD_BANDWIDTH_SHARE,
  backgroundDownloadGate,
} from "./background-download-gate";
import { useForegroundUpdateCheckInterval } from "./foreground-update-interval";
import {
  checkAndDownloadNativeAppUpdate,
  getBuildBoundNativeAppDownloadUrl,
  type NativeAppBuildInfo,
  type NativeAppDownloadProgress,
  type NativeAppUpdatePhase,
} from "./native-app-update";

const APK_MIME_TYPE = "application/vnd.android.package-archive";

type RequiredDownload = {
  build: NativeAppBuildInfo;
  fileUri: string;
  nativeInstaller: HBAppInstallerNativeModule | null;
};

/** OTA 强制门只在没有原生强制更新时拦安装；原生 required 时必须允许打开安装器。 */
function isInstallBlockedByOtaGate() {
  return appUpdateMutualExclusion.isOtaRequiredGateActive()
    && !appUpdateMutualExclusion.isNativeRequiredGateActive();
}
const FLAG_GRANT_READ_URI_PERMISSION = 1;

function toTrustedHttpsOrigin(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

async function getExpoConstants() {
  return (await import("expo-constants")).default;
}

async function getNativeAppBuildProfile() {
  const Constants = await getExpoConstants();
  const value = Constants.expoConfig?.extra?.nativeAppBuildProfile;
  return typeof value === "string" && value.trim() ? value.trim() : "production";
}

async function getNativeAppInstallerEnabled() {
  // 商店版只能由 Google Play 更新。必须先看原生常量：热更新包的 extra 固定为「开启」，会盖掉构建时的配置。
  if (HBAppInstaller?.selfUpdateSupported === false) return false;
  const Constants = await getExpoConstants();
  const value = Constants.expoConfig?.extra?.nativeAppInstallerEnabled;
  return value !== false && value !== "false" && value !== "0";
}

async function getConfiguredNativeAppInstallerOrigins() {
  const Constants = await getExpoConstants();
  const configured = Constants.expoConfig?.extra?.nativeAppInstallerTrustedOrigins;
  return Array.isArray(configured) ? configured : [];
}

function getNativeAppInstallerTrustedOrigins(
  apiBaseUrl: string | undefined,
  configured: unknown[],
) {
  const values = [
    apiBaseUrl,
    ...configured,
  ];
  return Array.from(new Set(values.map(toTrustedHttpsOrigin).filter((value): value is string => Boolean(value))));
}

export function useAutomaticNativeAppUpdate(options: {
  enabled: boolean;
  /**
   * 设置页「自动更新」开关（默认 true）。false 时仍检查并处理强制更新，
   * 但不自动检查 / 下载 / 提醒可选安装包。
   */
  autoUpdate?: boolean;
}) {
  const [phase, setPhaseState] = useState<NativeAppUpdatePhase | "failed" | null>(null);
  const [progress, setProgress] = useState<NativeAppDownloadProgress | null>(null);
  // 同步记录最近一次阶段：catch 里要据此判断失败发生在「还没确认有新版」还是「已在下载/校验」。
  const phaseRef = useRef<NativeAppUpdatePhase | "failed" | null>(null);
  // 进度只属于当前这次下载：任何阶段切换都先清空，等新下载的进度事件再填。
  const setPhase = (next: NativeAppUpdatePhase | "failed" | null) => {
    phaseRef.current = next;
    setProgress(null);
    setPhaseState(next);
  };
  const optionsRef = useRef(options);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState as AppStateStatus);
  const inFlightRef = useRef(false);
  const promptedBuildIdRef = useRef<string | null>(null);
  const operationRetryGateRef = useRef(createUpdateLaneRetryGate());
  const [requiredDecision, setRequiredDecision] = useState<AndroidNativeUpdateDecision | null>(null);
  const [readyToInstall, setReadyToInstall] = useState(false);
  const requiredRef = useRef(false);
  const requiredDownloadRef = useRef<RequiredDownload | null>(null);
  // 可选安装包因「登录后空闲」闸门未开而被挡下：闸门打开时据此自动重试。
  const deferredByIdleGateRef = useRef(false);

  function applyRequiredDecision(decision: AndroidNativeUpdateDecision | null) {
    const required = isAndroidNativeUpdateRequired(decision);
    requiredRef.current = required;
    setRequiredDecision(required ? decision : null);
    if (!required) {
      requiredDownloadRef.current = null;
      setReadyToInstall(false);
    }
    // 开门后被 OTA 挡住的原生检查会经 subscribe + retry gate 自动重跑。
    appUpdateMutualExclusion.setNativeRequiredGate(required);
  }

  async function refreshRequiredDecision(
    apiClient: typeof import("@/shared/api/client").apiClient,
    buildProfile: string,
    nativeBuildVersion: string | null,
  ) {
    if (!shouldCheckAndroidNativeRequiredUpdate(buildProfile)) {
      applyRequiredDecision(null);
      return;
    }
    const installedBuild = parseInstalledAndroidBuildNumber(nativeBuildVersion);
    const apiBaseUrl = apiClient.defaults.baseURL?.trim();
    if (installedBuild === null || !apiBaseUrl) {
      applyRequiredDecision(null);
      return;
    }
    const resolution = await resolveAndroidNativeUpdateDecision({
      fetchDecision: () => fetchAndroidNativeUpdateDecision(apiClient, installedBuild),
      storage: AppAsyncStorage,
      scope: { apiBaseUrl, installedBuild },
    });
    if (resolution.decision === null && requiredRef.current) {
      // 本次运行已确认必须更新时，网络抖动不能把拦截页放开。
      return;
    }
    applyRequiredDecision(resolution.decision);
  }

  useEffect(() => {
    optionsRef.current = options;
  }, [options.enabled, options.autoUpdate]);

  async function openDownloadedApk(
    build: NativeAppBuildInfo,
    fileUri: string,
    nativeInstaller: HBAppInstallerNativeModule | null,
  ) {
    try {
      if (nativeInstaller) {
        const Application = await import("expo-application");
        const packageName = Application.applicationId?.trim();
        const expectedVersionCode = Number(build.appBuildVersion);
        if (!packageName || !Number.isSafeInteger(expectedVersionCode) || expectedVersionCode <= 0) {
          throw new Error("APK 安装身份元数据无效");
        }
        await nativeInstaller.installVerifiedApk({
          fileUri,
          expectedSizeBytes: build.artifactSize,
          expectedSha256Hex: build.artifactSha256,
          expectedPackageName: packageName,
          expectedVersionCode,
          expectedVersionName: build.appVersion,
        });
      } else {
        const FileSystem = await import("expo-file-system/legacy");
        const IntentLauncher = await import("expo-intent-launcher");
        const contentUri = await FileSystem.getContentUriAsync(fileUri);

        await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
          data: contentUri,
          type: APK_MIME_TYPE,
          flags: FLAG_GRANT_READ_URI_PERMISSION,
        });
      }
    } catch (error) {
      appUpdateMutualExclusion.clearNativeInstaller();
      promptedBuildIdRef.current = null;
      console.warn("[updates] open APK installer failed", error);
      if (!appUpdateMutualExclusion.tryOwnPrompt("native")) {
        return;
      }
      Alert.alert(
        i18n.t("settings:dialogs.nativeUpdateInstallFailedTitle"),
        i18n.t("settings:dialogs.nativeUpdateInstallFailedMessage"),
        [
          {
            text: i18n.t("settings:dialogs.nativeUpdateLaterAction"),
            style: "cancel",
            onPress: () => appUpdateMutualExclusion.releasePrompt("native"),
          },
          {
            text: i18n.t("settings:dialogs.nativeUpdateOpenSettingsAction"),
            onPress: () => {
              if (isInstallBlockedByOtaGate()) {
                appUpdateMutualExclusion.releasePrompt("native");
                return;
              }
              appUpdateMutualExclusion.activateNativeInstaller();
              const settingsAction = nativeInstaller
                ? nativeInstaller.openInstallPermissionSettings()
                : openUnknownSourceSettings();
              void settingsAction.catch((settingsError) => {
                appUpdateMutualExclusion.clearNativeInstaller();
                console.warn("[updates] open unknown app source settings failed", settingsError);
              });
            },
          },
        ],
        { cancelable: false },
      );
    }
  }

  async function openUnknownSourceSettings() {
    const [IntentLauncher, Application] = await Promise.all([
      import("expo-intent-launcher"),
      import("expo-application"),
    ]);
    const packageName = Application.applicationId ? `package:${Application.applicationId}` : undefined;
    await IntentLauncher.startActivityAsync(IntentLauncher.ActivityAction.MANAGE_UNKNOWN_APP_SOURCES, {
      data: packageName,
    });
  }

  function promptInstall(
    build: NativeAppBuildInfo,
    fileUri: string,
    nativeInstaller: HBAppInstallerNativeModule | null,
  ) {
    // 自动更新关闭：已下载好的可选安装包不弹安装提醒（强制更新走拦截页，不经过这里）。
    if (optionsRef.current.autoUpdate === false) {
      return false;
    }
    if (!appUpdateMutualExclusion.tryOwnPrompt("native")) {
      return false;
    }
    const versionText = [build.appVersion, build.appBuildVersion ? `(${build.appBuildVersion})` : null]
      .filter(Boolean)
      .join(" ");

    Alert.alert(
      i18n.t("settings:dialogs.nativeUpdateReadyTitle"),
      i18n.t("settings:dialogs.nativeUpdateReadyMessage", { version: versionText || build.easBuildId }),
      [
        {
          text: i18n.t("settings:dialogs.nativeUpdateLaterAction"),
          style: "cancel",
          onPress: () => appUpdateMutualExclusion.releasePrompt("native"),
        },
        {
          text: i18n.t("settings:dialogs.nativeUpdateInstallAction"),
          onPress: () => {
            if (isInstallBlockedByOtaGate()) {
              appUpdateMutualExclusion.releasePrompt("native");
              return;
            }
            appUpdateMutualExclusion.activateNativeInstaller();
            void openDownloadedApk(build, fileUri, nativeInstaller);
          },
        },
      ],
      { cancelable: false },
    );
    return true;
  }

  async function check(options: { enabled: boolean; autoUpdate?: boolean }) {
    if (!options.enabled || inFlightRef.current) {
      return;
    }
    if (Platform.OS !== "android") return;

    inFlightRef.current = true;
    let updateLease: ReturnType<typeof appUpdateMutualExclusion.tryStartOperation> = null;
    try {
      const { apiClient } = await import("@/shared/api/client");
      const buildProfile = await getNativeAppBuildProfile();
      const nativeInstallerEnabled = await getNativeAppInstallerEnabled();

      if (!nativeInstallerEnabled) {
        // 显式关闭时完全停用自动 APK 更新；人工下载只允许从后台受控入口发起。
        applyRequiredDecision(null);
        setPhase(null);
        return;
      }

      const Application = await import("expo-application");
      // 强制判定只是一次只读 GET，先于互斥锁执行：required 时打开原生强制门，
      // 才能在 OTA 初始化或 OTA required 期间继续下载 APK，避免两边互相卡死。
      await refreshRequiredDecision(apiClient, buildProfile, Application.nativeBuildVersion);

      // 自动更新关闭：强制判定已刷新，非强制就到此为止，不检查也不下载可选安装包。
      if (!requiredRef.current && options.autoUpdate === false) {
        deferredByIdleGateRef.current = false;
        return;
      }

      // 可选安装包等登录完成并空闲后再检查与下载，不和开机、登录抢带宽；强制更新照常立即进行。
      if (!requiredRef.current && !backgroundDownloadGate.isOpen()) {
        deferredByIdleGateRef.current = true;
        return;
      }
      deferredByIdleGateRef.current = false;

      updateLease = appUpdateMutualExclusion.tryStartOperation("native");
      if (!updateLease) {
        operationRetryGateRef.current.markBlocked();
        return;
      }
      operationRetryGateRef.current.clear();
      setPhase("checking");

      const FileSystem = await import("expo-file-system/legacy");
      const nativeInstaller = HBAppInstaller;
      const configuredTrustedOrigins = await getConfiguredNativeAppInstallerOrigins();
      const downloadDirectory = nativeInstaller
        ? await nativeInstaller.getDownloadDirectory()
        : (FileSystem.cacheDirectory ?? FileSystem.documentDirectory ?? null);
      const result = await checkAndDownloadNativeAppUpdate({
        apiClient,
        platform: Platform.OS,
        getCurrentBuildVersion: () => Application.nativeBuildVersion,
        getCurrentPackageName: () => Application.applicationId,
        getBuildProfile: () => buildProfile,
        getDownloadDirectory: () => downloadDirectory,
        getDownloadUrl: (build) => getBuildBoundNativeAppDownloadUrl(apiClient.defaults.baseURL, build, buildProfile),
        getFileInfo: FileSystem.getInfoAsync,
        downloadFile: async (url, fileUri, onBytesWritten) => {
          if (!onBytesWritten) {
            return FileSystem.downloadAsync(url, fileUri);
          }
          // 兼容下载器（无原生安装模块的旧包）用可续传下载拿字节进度，完成语义与 downloadAsync 一致。
          const result = await FileSystem.createDownloadResumable(
            url,
            fileUri,
            {},
            (event) => onBytesWritten(event.totalBytesWritten),
          ).downloadAsync();
          if (!result) {
            throw new Error("APK 下载未完成");
          }
          return result;
        },
        deleteFile: (fileUri) => FileSystem.deleteAsync(fileUri, { idempotent: true }),
        moveFile: (from, to) => FileSystem.moveAsync({ from, to }),
        readFileChunk: async (fileUri, position, length) => {
          const value = await FileSystem.readAsStringAsync(fileUri, {
            encoding: FileSystem.EncodingType.Base64,
            position,
            length,
          });
          return toByteArray(value);
        },
        readTextFile: FileSystem.readAsStringAsync,
        writeTextFile: (fileUri, value) => FileSystem.writeAsStringAsync(fileUri, value),
        readDirectory: FileSystem.readDirectoryAsync,
        getTrustedOrigins: () => getNativeAppInstallerTrustedOrigins(
          apiClient.defaults.baseURL,
          configuredTrustedOrigins,
        ),
        nativeInstaller,
        onPhase: setPhase,
        onProgress: setProgress,
        // 后台（可选）下载只占一部分带宽；强制更新时用户被拦着等，全速下载。
        getDownloadBandwidthShare: () => (requiredRef.current ? null : BACKGROUND_DOWNLOAD_BANDWIDTH_SHARE),
      });
      setPhase(null);

      if (requiredRef.current) {
        // 强制更新不弹「稍后」框：安装包就绪后由拦截页提供「立即安装」。
        const promptNativeInstaller = result.status === "downloaded" && result.verification === "native"
          ? nativeInstaller
          : null;
        requiredDownloadRef.current = result.status === "downloaded"
          ? { build: result.build, fileUri: result.fileUri, nativeInstaller: promptNativeInstaller }
          : null;
        setReadyToInstall(result.status === "downloaded");
        return;
      }

      if (result.status !== "downloaded" || promptedBuildIdRef.current === result.build.easBuildId) {
        return;
      }

      // 同一个安装包一次运行只提示一次；下次打开 App 仍会继续提醒未安装的新包。
      const promptNativeInstaller = result.verification === "native" ? nativeInstaller : null;
      if (promptInstall(result.build, result.fileUri, promptNativeInstaller)) {
        promptedBuildIdRef.current = result.build.easBuildId;
      }
    } catch (error) {
      // 关键逻辑：只有确认有新安装包（强制更新，或已进入下载/校验）后失败才提示「更新暂未完成」。
      // 还在检查阶段就失败（多为门店网络抖动、请求没连上服务器）时，设备多半已是最新版，
      // 弹这条横幅会误导门店以为安装失败；静默清除，下次启动/回前台/定时补查会自动重试。
      const updateKnownPending = requiredRef.current
        || phaseRef.current === "downloading"
        || phaseRef.current === "verifying";
      setPhase(updateKnownPending ? "failed" : null);
      console.warn("[updates] automatic APK update check failed", error);
    } finally {
      inFlightRef.current = false;
      updateLease?.finish();
    }
  }

  function installRequired() {
    const download = requiredDownloadRef.current;
    if (!requiredRef.current) {
      return;
    }
    if (!download) {
      void check(optionsRef.current);
      return;
    }
    appUpdateMutualExclusion.activateNativeInstaller();
    void openDownloadedApk(download.build, download.fileUri, download.nativeInstaller);
  }

  useEffect(() => {
    if (!options.enabled) {
      if (requiredRef.current) applyRequiredDecision(null);
      return;
    }

    // 登录态恢复之前也执行检查，保证未登录设备能收到重新下载安装提示。
    void check(options);
  }, [options.enabled]);

  // 自动更新从关到开：立即补查一次可选安装包。
  const previousAutoUpdateRef = useRef(options.autoUpdate !== false);
  useEffect(() => {
    const enabledNow = options.autoUpdate !== false;
    const wasEnabled = previousAutoUpdateRef.current;
    previousAutoUpdateRef.current = enabledNow;
    if (enabledNow && !wasEnabled && options.enabled) {
      void check(options);
    }
  }, [options.autoUpdate]);

  useEffect(() => {
    const unsubscribe = appUpdateMutualExclusion.subscribe(() => {
      if (
        optionsRef.current.enabled
        && operationRetryGateRef.current.consumeRetry()
      ) {
        void check(optionsRef.current);
      }
    });
    const unsubscribeIdleGate = backgroundDownloadGate.subscribe(() => {
      if (
        optionsRef.current.enabled
        && deferredByIdleGateRef.current
        && backgroundDownloadGate.isOpen()
      ) {
        deferredByIdleGateRef.current = false;
        void check(optionsRef.current);
      }
    });
    const subscription = AppState.addEventListener("change", (nextState) => {
      const previousState = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === "active") {
        // 从系统安装器/浏览器返回后才允许 OTA 下载或 reload。
        appUpdateMutualExclusion.clearNativeInstaller();
      }
      if (previousState === "active" || nextState !== "active") {
        return;
      }

      void check(optionsRef.current);
    });

    return () => {
      unsubscribe();
      unsubscribeIdleGate();
      subscription.remove();
      operationRetryGateRef.current.clear();
      appUpdateMutualExclusion.releasePrompt("native");
      appUpdateMutualExclusion.clearNativeInstaller();
      appUpdateMutualExclusion.setNativeRequiredGate(false);
    };
  }, []);

  // 常驻前台的设备也要定时发现新 APK；同一安装包每次运行仍只提示一次。
  useForegroundUpdateCheckInterval(() => {
    void check(optionsRef.current);
  }, { enabled: options.enabled });

  const androidEnabled = options.enabled && Platform.OS === "android";
  return {
    phase: androidEnabled ? phase : null,
    progress: androidEnabled && phase === "downloading" ? progress : null,
    retry: () => { void check(optionsRef.current); },
    dismiss: () => setPhase(null),
    requiredDecision: androidEnabled ? requiredDecision : null,
    readyToInstall: androidEnabled && readyToInstall,
    installRequired,
  };
}
