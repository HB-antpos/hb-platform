import { createFailoverFetch } from "@hb/pos-api-client/transport-failover";
import {
  RuntimeStatusReporter,
} from "@hb/pos-sync/core/sync/runtime-status-reporter";
import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as ExpoNetwork from "expo-network";
import Storage from "expo-sqlite/kv-store";
import * as Updates from "expo-updates";
import { AppState, Linking, Platform } from "react-native";

import { loadAndroidApkInstallerNativeModule } from "../../features/app-updates/android-apk-installer-native";
import {
  ANDROID_TABLET_APK_TRUSTED_ORIGINS,
  AndroidApkUpdateService,
  androidApkHardwareIdSha256,
  androidTabletApkRequirementRequestUrl,
  androidTabletApkRequirementUrl,
  androidTabletLatestApkUrl,
} from "../../features/app-updates/android-apk-update-service";
import { AppUpdateCoordinator } from "../../features/app-updates/app-update-coordinator";
import { AppUpdateOrchestrator } from "../../features/app-updates/app-update-orchestrator";
import {
  type AppUpdateRecoveryRuntimePort,
  createAppUpdateRecoveryRuntimeSnapshot,
} from "../../features/app-updates/app-update-recovery-contract";
import { createExpoOtaChannelBindingStore } from "../../features/app-updates/expo-ota-channel-binding";
import { createExpoOtaDownloadProgressSubscriber } from "../../features/app-updates/expo-ota-download-progress";
import { ExpoOtaUpdatePort } from "../../features/app-updates/expo-ota-update-port";
import { HbposPosIpadOtaUpdateApi } from "../../features/app-updates/hbpos-pos-ipad-ota-update-api";
import { HbposPosIpadUpdateApi } from "../../features/app-updates/hbpos-pos-ipad-update-api";
import {
  OtaUpdateCoordinator,
  shouldCheckOtaPolicy,
} from "../../features/app-updates/ota-update-coordinator";
import { hasSafeRuntimeReload } from "../../features/app-updates/safe-runtime-reload";
import { UpdateTransitionLeaseCoordinator } from "../../features/app-updates/update-transition-lease-coordinator";
import {
  HbposAttendanceSecurityApi,
  HbposOperationAuditReadApi,
} from "../../features/attendance-audit";
import {
  CustomerDisplayAdvertisementCache,
} from "../../features/customer-display";
import { HbposCatalogFileSync } from "../../features/catalog/catalog-file-sync";
import { ExpoCatalogFileStore } from "../../features/catalog/expo-catalog-file-store";
import { toPaymentDiagnosticLogDraft } from "../../features/payments/diagnostics/payment-diagnostics";
import {
  clearSquareDirectCredentials,
  clearSquareDirectCredentialsIfLocked,
  createSquareDirectHttpClient,
  SquareDirectCredentialStore,
  SquareDirectGateway,
  toSquareDirectLogDraft,
} from "../../features/payments/square/direct";
import { installSwallowedErrorSink } from "../logging/swallowed-error-log";
import { ReceiptShareTokenService } from "../../features/receipt-share/receipt-share-token";
import { toReturnDiagnosticLogDraft } from "../../features/returns/diagnostics/return-diagnostics";
import { startInputDeviceLogging } from "../logging/input-device-log";
import { toInstallmentParkLogDraft } from "../logging/installment-park-log";
import { toTakeoverLogDraft } from "../logging/takeover-log";
import { createBalloonBookingPolling } from "../../features/balloon-booking/balloon-booking-polling";
import { loadRemoteAssistNativeModule } from "../../features/remote-assist/remote-assist-native";
import { RemoteAssistRegistrar } from "../../features/remote-assist/remote-assist-registrar";
import { RemoteAssistService } from "../../features/remote-assist/remote-assist-service";
import {
  HbposScreenMessageApi,
  type ScreenMessageAckInput,
  type ScreenMessageRuntimeService,
} from "../../features/screen-messages/screen-message-api";
import type { SettingsPaymentSettingsInput } from "../../features/settings";
import { getApiEntryModeCoordinator } from "../api/api-entry-mode-store";
import {
  createAxiosHbposTransport,
  createFreshCashierAxiosHbposTransport,
  type HbposAuthenticationFailureHandler,
  type HbposRequestCredentialProvider,
  type HbposRequestCredentials,
} from "../api/axios-transport";
import {
  HBPOS_DEVICE_SYSTEM,
  HbposCashierApi,
  HbposDeviceApi,
} from "../api/hbpos-api";
import type { ExternalCustomerDisplayPort } from "../contracts/external-display";
import { otaUpdatePlatformForDeviceSystem } from "../contracts/ota-app-updates";
import { createExpoKeychainDatabaseKeyProvider } from "../db/expo-keychain-database-key-provider";
import { ExpoSqliteDriver } from "../db/expo-sqlite-driver";
import { PosDatabase } from "../db/pos-database";
import {
  ApplicationLogActorBinding,
  ApplicationLogger,
  ApplicationLogRuntime,
  ApplicationLogUploader,
  resolveApplicationLogCenterConfig,
} from "../logging/application-log";
import { businessStartupClock } from "../performance/business-startup-clock";
import {
  ClientMetricRuntime,
  clientMetrics,
} from "../performance/client-metrics";
import { createExpoClientMetricRuntime } from "../performance/expo-client-metric-runtime";
import {
  createExpoAttendanceSecurityAdapter,
} from "../peripherals/attendance-security/native";
import {
  customerDisplayAdvertisementCacheRootUri,
  customerDisplayProductImageCacheRootUri,
  ExpoAdvertisementFileSystem,
  ExpoProductImageFileSystem,
  externalDisplay,
} from "../peripherals/customer-display/native";
import { HidScannerRouter } from "../peripherals/scanner";
import { reloadWithBleScannerReleased } from "../peripherals/scanner/ble/ble-scanner-reload";
import type { BleScannerService } from "../peripherals/scanner/ble/ble-scanner-service";
import { createBleScannerService } from "../peripherals/scanner/ble/create-ble-scanner-service";
import { createSppScannerService } from "../peripherals/scanner/spp/create-spp-scanner-service";
import { pauseBleWhileSerial } from "../peripherals/scanner/spp/pause-ble-while-serial";
import {
  loadInputDevicesNativeModule,
  loadScanKeyStatsSource,
} from "../peripherals/scanner/native-input-devices";
import { ScanRepeatLogThrottle } from "../peripherals/scanner/scan-repeat-guard";
import { ScanRepeatWindowSetting } from "../peripherals/scanner/scan-repeat-window-setting";
import { SecurityApiCredentialProvider } from "../security/api-credential-provider";
import { CashierAuthenticationService } from "../security/cashier-authentication";
import { CashierSessionInvalidationBus } from "@hb/pos-domain/core/security/cashier-session-invalidation";
import { DeviceRegistrationResetCoordinator } from "../security/device-registration-reset";
import { DeviceRegistrationApiPartitionGuard } from "../security/device-registration-api-partition-guard";
import { DeviceSessionCoordinator } from "../security/device-session";
import { ExpoSecureStoreAdapter } from "../security/expo-secure-store";
import {
  mergePosPaymentPublicConfiguration,
  normalizeTrustedApiOrigins,
  PosPublicRuntimeConfigurationStore,
} from "../security/pos-public-runtime-configuration";
import {
  CashierAuthorizationStore,
  CashierSessionCache,
  DeviceCredentialStore,
  DeviceLockStore,
  DevicePresentationStore,
  DeviceRegistrationResetMarkerStore,
  InstallationIdentityStore,
  PendingDeviceActivationCodeStore,
  PendingDeviceRegistrationStore,
} from "../security/secure-storage";
import { SensitivePayloadEncryptor } from "../security/sensitive-payload-encryptor";

import { createEmergencyCashierRuntime } from "./emergency-cashier-runtime";
import { createExpoAttendanceRuntimeConfiguration } from "./expo-attendance-runtime-configuration";
import { createLazyExpoPrinterAdapter } from "./expo-printer-adapter";
import {
  createSettingsApiHealthProbe,
  reloadSettingsRuntimeTerminally,
  reregisterSettingsDevice,
  settingsAppUpdateSnapshot,
  settingsPaymentConfiguration,
} from "./expo-settings-configuration";
import { readCurrentUpdateGroupId } from "./expo-update-identity";
import { resolveExpoUpdateRuntimeVersion } from "./expo-update-runtime-version";
import type { PrinterStatusObserver } from "./lazy-printer-adapter";
import { resolveLocalDeviceState } from "./local-device-state";
import {
  type NativeAppVersion,
  resolveNativeAppVersion,
} from "./native-app-version";
import { createPaymentProviderRuntimeBootstrap } from "./payment-provider-runtime-bootstrap";
import {
  configuredLinklyEnvironment,
  type PosPaymentPublicExtra,
} from "./payment-runtime-config";
import { posLinkStateStore } from "./pos-link-state";
import {
  PosRuntimeController,
  type PosRuntimeServices,
} from "./pos-runtime";
import { PreloginServerConnectionControl } from "./prelogin-server-connection-control";
import { PrinterAutoReconnect } from "./printer-auto-reconnect";
import {
  createProductionPosRuntimeServices,
  type PosCashierSessionRuntimeService,
  type ProductionPosRuntimeServices,
} from "./production-pos-service-composition";
import {
  createPublicCashierInvalidation,
  type PosCashierInvalidationRuntimeService,
} from "./public-cashier-invalidation";
import {
  createPublicDeviceSession,
  type PosDeviceSessionRuntimeService,
} from "./public-device-session";
import { resolveHbposApiUrl } from "./runtime-config";
import { formatIpadHeartbeatAppVersion } from "./runtime-heartbeat-version";
import { HbposSettingsLinklySetupApi } from "./settings-linkly-setup-api";
import { HbposSettingsPaymentTestApi } from "./settings-payment-test-api";
import { SettingsScannerTestCoordinator } from "./settings-scanner-test";
import { HbposSettingsSquareSetupApi } from "./settings-square-setup-api";
import { reloadWithSoundsReleased } from "./sound-reload";
import { resolveStartupDeviceGate } from "./startup-device-gate";

const POS_DATABASE_NAME = "hb-pos-ipad.db";
const POS_APP_ID = "com.hbweb.posipad";

type HbposExtraConfig = Readonly<{
  hbpos?: Readonly<{
    apiBaseUrl?: string;
    automaticOtaChecks?: boolean;
    buildProfile?: string;
    businessTimeZone?: string;
    logCenter?: Readonly<{
      enabled?: boolean;
      ingestUrl?: string;
      writeKey?: string;
      environment?: string;
    }>;
    trustedApiOrigins?: readonly string[];
  }>;
  payments?: PosPaymentPublicExtra;
}>;

export type ExpoPosUpdateIdentity = Readonly<{
  runtimeVersion: string;
  updateId: string | null;
  isEmbeddedLaunch: boolean;
}>;

export type ExpoPosRuntimeServices = PosRuntimeServices &
  ProductionPosRuntimeServices &
  Readonly<{
    apiBaseUrl: string;
    deviceSession: PosDeviceSessionRuntimeService;
    cashierSessionInvalidation: PosCashierInvalidationRuntimeService;
    externalDisplay: ExternalCustomerDisplayPort;
    appUpdates: AppUpdateOrchestrator;
    /**
     * 安卓平板 APK 自更新（后台下载 + 安装）；iPad、开发包与没带 HBAppInstaller 的旧安卓原生包为 null。
     * 可选字段，避免旧测试桩全部要补。
     */
    apkUpdates?: AndroidApkUpdateService | null;
    /**
     * 安卓平板「远程协助」（装公司版 RustDesk 并登记进地址簿）；iPad 为 null。
     * 必填：漏挂时类型检查直接报错（曾经静默丢失，真机上卡片从未出现）。
     */
    remoteAssist: RemoteAssistService | null;
    appUpdateRecovery: AppUpdateRecoveryRuntimePort;
    serverConnection: PreloginServerConnectionControl;
    /**
     * ble：App 内直连的 BLE 扫码枪服务；旧原生包（没有 ble-plx）为 null，
     * 设置页据此隐藏「蓝牙扫码枪」卡片。可选字段，避免旧测试桩全部要补。
     */
    scanner: Readonly<{
      router: HidScannerRouter;
      ble?: BleScannerService | null;
      /** 经典蓝牙串口扫码枪服务；只有带 hb-spp-scanner 的安卓平板原生包有值。 */
      spp?: BleScannerService | null;
      /** 扫码枪重复读码过滤窗口（设置页可调）；可选，旧测试桩不必补。 */
      repeatWindow?: ScanRepeatWindowSetting;
    }>;
    /**
     * 小票打印机连接状态，只供顶栏显示：只观察不加载原生模块，等自动重连、打印、设置页等真正用到打印机后才开始推送。
     * 可选字段，避免旧测试桩全部要补。
     */
    printerStatus?: PrinterStatusObserver;
    applicationLog: ApplicationLogRuntime;
    updateIdentity: ExpoPosUpdateIdentity;
    /** 设备运行状态心跳（在线、应用版本），由运行时工作桥按节奏触发；失败由调用方吞掉。 */
    runtimeStatus: Pick<RuntimeStatusReporter, "report">;
    /**
     * 收银屏消息（总部 / 店长发给收银设备的常驻消息）：拉取待确认消息、回执确认。
     * 只认设备凭据，收银员登录页也能调。可选字段，避免旧测试桩全部要补。
     */
    screenMessages?: ScreenMessageRuntimeService;
    /** 原生壳版本号与 build 号，供登录页、收银页显示，路由层无需直接加载原生模块。 */
    nativeAppVersion: NativeAppVersion;
  }>;

type ExpoSettingsDevicePresentation = Readonly<{
  deviceCode: string;
  storeCode: string;
  storeName: string;
  terminalName: string;
}>;

export async function readSettingsDevicePresentation(
  deviceSession: Pick<
    PosDeviceSessionRuntimeService,
    "getDevicePresentation"
  >,
): Promise<ExpoSettingsDevicePresentation> {
  const presentation = await deviceSession.getDevicePresentation();
  if (!presentation) {
    throw new Error("SETTINGS_DEVICE_IDENTITY_REQUIRED");
  }
  return Object.freeze({
    deviceCode: presentation.deviceCode,
    storeCode: presentation.storeCode,
    storeName: presentation.storeName ?? "",
    terminalName: "",
  });
}

/**
 * 收银员条码和会话票据只留在收银域。日志仅在可信登录成功后接收身份投影，
 * 登录失败、锁屏、401/403 都会先清空旧投影，避免把 Alice 的日志归给 Bob。
 */
export function bindCashierSessionToApplicationLog(
  cashierSession: PosCashierSessionRuntimeService,
  actor: ApplicationLogActorBinding,
): PosCashierSessionRuntimeService {
  return Object.freeze({
    signIn: async (userBarcode) => {
      actor.clear();
      const summary = await cashierSession.signIn(userBarcode);
      actor.bind({
        userId: summary.userGuid ?? summary.cashierId,
        userName: summary.cashierName,
      });
      return summary;
    },
  });
}

/** 初始化异常必须保持原始抛出语义；这里只在关闭 SQLite 前尽力留下诊断。 */
export async function recordRuntimeInitializationFailure(
  applicationLog: Pick<ApplicationLogRuntime, "logger" | "shutdown"> | null,
  error: unknown,
  closeDatabase: () => Promise<void>,
): Promise<void> {
  try {
    await applicationLog?.logger.record({
      level: "Critical",
      message: "POS runtime initialization failed.",
      category: "runtime.initialization",
      error,
    });
  } catch {
    // 日志旁路自身故障不能覆盖初始化异常或阻止 SQLite 收尾。
  }
  try {
    await applicationLog?.shutdown();
  } catch {
    // 保留既有 database.close 错误与上层恢复语义。
  }
  try {
    await closeDatabase();
  } catch {
    // close 同样属于失败收尾；caller 必须最终重抛原始初始化异常。
  }
}

/** 初始化失败的收尾必须优先释放组合根订阅，并无条件关闭 SQLite。 */
export async function shutdownCompositionBeforeDatabaseClose(
  shutdownComposition: (() => Promise<void>) | null,
  closeDatabase: () => Promise<void>,
): Promise<void> {
  try {
    await shutdownComposition?.();
  } finally {
    // 中文注释：后台目录清理失败也不能把打开的 SQLite 句柄遗留给下一次启动。
    await closeDatabase();
  }
}

type ExpoPosRuntimeShutdownDependencies = Readonly<{
  beforeShutdown?: readonly (() => void | Promise<void>)[];
  sync: Pick<ProductionPosRuntimeServices["sync"], "shutdown">;
  applicationLog: Pick<ApplicationLogRuntime, "logger" | "shutdown">;
  shutdownBackgroundWork(): Promise<void>;
  closeDatabase(): Promise<void>;
}>;

/** 正常关闭按固定顺序尽力收尾，后续清理错误不能覆盖第一个真实失败。 */
export async function shutdownExpoPosRuntimeServices(
  dependencies: ExpoPosRuntimeShutdownDependencies,
): Promise<void> {
  let firstError: unknown;
  let hasFirstError = false;
  const attempt = async (operation: () => void | Promise<void>) => {
    try {
      await operation();
    } catch (error) {
      if (!hasFirstError) {
        hasFirstError = true;
        firstError = error;
      }
    }
  };

  // 中文注释：SQLite 关闭前必须取消旧服务后台任务；任一步失败也继续执行后续收尾。
  for (const operation of dependencies.beforeShutdown ?? []) {
    await attempt(operation);
  }
  await attempt(() => dependencies.sync.shutdown());
  await attempt(() =>
    dependencies.applicationLog.logger.record({
      level: "Information",
      message: "POS runtime shutting down.",
      category: "runtime.shutdown",
    }),
  );
  await attempt(() => dependencies.applicationLog.shutdown());
  await attempt(dependencies.shutdownBackgroundWork);
  await attempt(dependencies.closeDatabase);

  if (hasFirstError) {
    throw firstError;
  }
}

class ExpoNetworkStatus {
  private online = false;

  public async isOnline(): Promise<boolean> {
    const state = await ExpoNetwork.getNetworkStateAsync();
    this.online =
      state.isConnected === true &&
      state.isInternetReachable !== false;
    return this.online;
  }

  public currentOnline(): boolean {
    return this.online;
  }
}

/**
 * 解决 DeviceSessionCoordinator 与 Axios credential provider 的组合环：
 * 注册 API 先构造，但所有请求发生前真实安全提供者必定已绑定。
 */
class DeferredSecurityBridge
  implements HbposRequestCredentialProvider, HbposAuthenticationFailureHandler
{
  private delegate: SecurityApiCredentialProvider | undefined;

  public bind(delegate: SecurityApiCredentialProvider): void {
    if (this.delegate) {
      throw new Error("Security credential bridge is already bound.");
    }
    this.delegate = delegate;
  }

  public getCredentials(): Promise<HbposRequestCredentials> {
    return this.requireDelegate().getCredentials();
  }

  public onUnauthorized(): Promise<void> {
    return this.requireDelegate().onUnauthorized();
  }

  public onForbidden(): Promise<void> {
    return this.requireDelegate().onForbidden();
  }

  private requireDelegate(): SecurityApiCredentialProvider {
    if (!this.delegate) {
      throw new Error("Security credential bridge is not initialized.");
    }
    return this.delegate;
  }
}

export async function createExpoPosRuntimeServices(): Promise<ExpoPosRuntimeServices> {
  try {
    return await createExpoPosRuntimeServicesCore();
  } catch (error) {
    // 覆盖数据库打开等内部清理 try 之前的启动失败；计时器自身严格一次。
    businessStartupClock.fail();
    throw error;
  }
}

async function createExpoPosRuntimeServicesCore(): Promise<ExpoPosRuntimeServices> {
  const publicExtra =
    Constants.expoConfig?.extra as HbposExtraConfig | undefined;
  const secureStore = new ExpoSecureStoreAdapter();
  // POS API 首选入口：先从本机（AsyncStorage）读取记住的值喂给共享选择器（失败静默，保持默认 edge），
  // 必须赶在第一个 API 请求之前；之后每次 receipt-profile/sync 的服务端取值会覆盖它
  // （设置页的「本机手动指定」例外：存在时优先于后台值，规则见协调器）。
  const apiEntryMode = getApiEntryModeCoordinator();
  await apiEntryMode.restore();
  const attendanceSecurity =
    createExpoAttendanceSecurityAdapter();
  const trustedApiOrigins = normalizeTrustedApiOrigins([
    ...(publicExtra?.hbpos?.trustedApiOrigins ?? []),
    ...(publicExtra?.hbpos?.apiBaseUrl
      ? [publicExtra.hbpos.apiBaseUrl]
      : [resolveHbposApiUrl(undefined)]),
  ]);
  const publicConfigurationStore =
    new PosPublicRuntimeConfigurationStore(
      secureStore,
      trustedApiOrigins,
    );
  const persistedPublicConfiguration =
    await publicConfigurationStore.load();
  const configuredApiUrl =
    persistedPublicConfiguration.apiBaseUrl ??
    publicExtra?.hbpos?.apiBaseUrl;
  const apiBaseUrl = resolveHbposApiUrl(configuredApiUrl);
  const paymentPublicConfiguration =
    mergePosPaymentPublicConfiguration(
      publicExtra?.payments,
      persistedPublicConfiguration.payments,
    );
  const installation = new InstallationIdentityStore(
    secureStore,
    () => Crypto.randomUUID(),
  );
  const deviceCredentials = new DeviceCredentialStore(secureStore);
  const devicePresentation = new DevicePresentationStore(secureStore);
  const pendingRegistration = new PendingDeviceRegistrationStore(secureStore);
  const pendingActivation = new PendingDeviceActivationCodeStore(secureStore);
  const deviceLock = new DeviceLockStore(secureStore);
  const deviceRegistrationResetMarker =
    new DeviceRegistrationResetMarkerStore(secureStore);
  const cashierAuthorization = new CashierAuthorizationStore(
    secureStore,
    {
      getSystemUptimeMilliseconds: () =>
        attendanceSecurity.getSystemUptimeMilliseconds(),
      nowEpochMs: Date.now,
    },
  );
  const cashierSessionInvalidation = new CashierSessionInvalidationBus();
  const publicCashierSessionInvalidation = createPublicCashierInvalidation(
    cashierSessionInvalidation,
  );
  const applicationLogActor = new ApplicationLogActorBinding();
  cashierSessionInvalidation.subscribe(() => applicationLogActor.clear());
  const securityBridge = new DeferredSecurityBridge();
  const transport = createAxiosHbposTransport(
    apiBaseUrl,
    securityBridge,
    undefined,
    securityBridge,
  );
  const anonymousDeviceTransport = createAxiosHbposTransport(apiBaseUrl, {
    getCredentials: async () => Object.freeze({}),
  });
  const deviceApi = new HbposDeviceApi(transport, anonymousDeviceTransport);
  const deviceResetApi = new HbposDeviceApi(
    createFreshCashierAxiosHbposTransport(
      apiBaseUrl,
      securityBridge,
      undefined,
      securityBridge,
    ),
    anonymousDeviceTransport,
  );
  const apiPartitionGuard = new DeviceRegistrationApiPartitionGuard();
  const deviceSession = new DeviceSessionCoordinator(
    deviceApi,
    installation,
    deviceCredentials,
    deviceLock,
    pendingRegistration,
    devicePresentation,
    pendingActivation,
    apiBaseUrl,
    apiPartitionGuard,
  );
  const publicDeviceSession = createPublicDeviceSession(
    deviceSession,
    () => deviceApi.listRegistrationStores(),
  );
  const lockRuntimeDevice = async (reason: string): Promise<void> => {
    await deviceSession.lockFromAuthorizationFailure(reason);
    // 锁定已经耐久化后才通知 React 重建 runtime；锁机失败必须保留原始异常。
    cashierSessionInvalidation.notify("forbidden");
  };
  securityBridge.bind(
    new SecurityApiCredentialProvider(
      deviceSession,
      cashierAuthorization,
      cashierSessionInvalidation,
    ),
  );

  const network = new ExpoNetworkStatus();
  const cashierApi = new HbposCashierApi(transport);
  const resetRecovery = new DeviceRegistrationResetCoordinator({
    api: deviceResetApi,
    authenticateOnline: async () => {
      throw new Error("Device reset authentication is unavailable during startup recovery.");
    },
    credentials: deviceCredentials,
    presentation: devicePresentation,
    pendingRegistration,
    lock: deviceLock,
    marker: deviceRegistrationResetMarker,
    cashierAuthorization,
    installation,
    createOperationId: () => Crypto.randomUUID(),
    nowIso: () => new Date().toISOString(),
    invalidateCurrentCashier: () => {
      cashierSessionInvalidation.notify("device-scope-change");
    },
    clearPaymentSecrets: () => clearSquareDirectCredentials(secureStore),
    apiPartitionGuard,
  });
  await resetRecovery.recover();
  const cashierCache = new CashierSessionCache(secureStore, {
    sha256Hex: async (material) =>
      Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        `${await installation.getOrCreate()}\n${material}`,
        { encoding: Crypto.CryptoEncoding.HEX },
      ),
  }, {
    getAuthorizationFingerprint: async () => {
      const current = await deviceCredentials.load();
      if (!current?.authorizationCode) {
        throw new Error("Cashier cache device authorization is unavailable.");
      }
      return Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        current.authorizationCode,
        { encoding: Crypto.CryptoEncoding.HEX },
      );
    },
  });
  const [
    locked,
    credentials,
    pending,
    resetPending,
    installationId,
    online,
  ] = await Promise.all([
    deviceLock.isLocked(),
    deviceCredentials.load(),
    pendingRegistration.load(),
    resetRecovery.isResetRecoveryPending(),
    installation.getOrCreate(),
    network.isOnline(),
  ]);
  const localDevice = resolveLocalDeviceState({
    locked,
    registrationResetPending: resetPending,
    credentials,
    pending,
    installationId,
  });
  const startupGate = await resolveStartupDeviceGate({
    internetReachable: online,
    registrationResetPending: resetPending,
    readPendingDeviceActivation: () =>
      deviceSession.restorePendingActivationCode(),
    verifyCurrentDevice: () => deviceSession.poll(),
    readLocalDevice: async () => {
      const [
        currentLocked,
        currentCredentials,
        currentPending,
        currentResetPending,
        currentInstallationId,
      ] =
        await Promise.all([
          deviceLock.isLocked(),
          deviceCredentials.load(),
          pendingRegistration.load(),
          resetRecovery.isResetRecoveryPending(),
          installation.getOrCreate(),
        ]);
      return resolveLocalDeviceState({
        locked: currentLocked,
        registrationResetPending: currentResetPending,
        credentials: currentCredentials,
        pending: currentPending,
        installationId: currentInstallationId,
      });
    },
    lockDevice: lockRuntimeDevice,
  });
  // startup gate 的 verify 可能刚把 pending 设备批准并写入 Keychain；
  // 组合根必须重新读取，不能继续捕获启动前的 unregistered 身份。
  const runtimeCredentials = await deviceCredentials.load();
  const database = await PosDatabase.open({
    databaseName: POS_DATABASE_NAME,
    driver: new ExpoSqliteDriver(),
    keyProvider: createExpoKeychainDatabaseKeyProvider(secureStore),
    nowIso: () => new Date().toISOString(),
  });
  const now = () => new Date();
  const createId = () => Crypto.randomUUID();
  // 安全：日志与操作审计会连同门店码、设备码一起上传，其中的实例标识不能是设备认证用的安装 UUID
  // （它就是 hardwareId，配合门店码 + 设备码可向 verify 换出设备授权码）。
  // 与 WPF 一致，每次组合启动随机生成一个，只用于区分同一设备的不同进程。
  const processInstanceId = createId();
  const appVersion =
    Constants.nativeAppVersion ??
    Constants.expoConfig?.version ??
    "0.0.0";
  const applicationLogCenterConfig = resolveApplicationLogCenterConfig({
    enabled: publicExtra?.hbpos?.logCenter?.enabled,
    ingestUrl: publicExtra?.hbpos?.logCenter?.ingestUrl,
    writeKey: publicExtra?.hbpos?.logCenter?.writeKey,
    environment: publicExtra?.hbpos?.logCenter?.environment,
  });
  let applicationLog: ApplicationLogRuntime | null = null;
  // 各处 catch 里被吞掉的异常统一写中心日志的出口；关闭 / 初始化失败时卸载。
  let uninstallSwallowedErrorSink: (() => void) | null = null;
  let clientMetricRuntime: ClientMetricRuntime | null = null;
  let releaseClientMetricBinding: (() => void) | null = null;
  let shutdownComposition: (() => Promise<void>) | null = null;

  try {
    // 数据库一旦可用立即创建日志器；后续任一组合步骤失败都可在关闭前持久记录。
    applicationLog = new ApplicationLogRuntime(
      new ApplicationLogger(
        database.applicationLogOutbox(),
        () => {
          const actor = applicationLogActor.read();
          return {
            storeCode: runtimeCredentials?.storeCode ?? null,
            deviceCode: runtimeCredentials?.deviceCode ?? null,
            userId: actor?.userId ?? null,
            userName: actor?.userName ?? null,
            appVersion,
            instanceId: processInstanceId,
          };
        },
        createId,
        () => now().toISOString(),
      ),
      new ApplicationLogUploader(
        database.applicationLogOutbox(),
        applicationLogCenterConfig,
        fetch,
        now,
      ),
    );
    const swallowedErrorLog = applicationLog;
    uninstallSwallowedErrorSink = installSwallowedErrorSink((draft) =>
      swallowedErrorLog.record(draft),
    );
    const sha256Hex = (material: string) =>
      Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        material,
        { encoding: Crypto.CryptoEncoding.HEX },
      );
    const encryptor = new SensitivePayloadEncryptor(secureStore, {
      getRandomBytes: (length) => Crypto.getRandomBytesAsync(length),
    });
    // 顾客在线小票令牌：本机密钥首次需要时生成并写入系统安全存储（与上面的字段加密密钥同一种存放方式），
    // 之后按订单 GUID 派生令牌。上传订单与客显二维码共用这一个实例，保证两边是同一把密钥。
    const receiptShare = new ReceiptShareTokenService(secureStore, {
      random: {
        getRandomBytes: (length) => Crypto.getRandomBytesAsync(length),
      },
      // 原生摘要要求入参底层是普通 ArrayBuffer：拷一份再传（最多一百多字节）。
      sha256: async (bytes) =>
        new Uint8Array(
          await Crypto.digest(
            Crypto.CryptoDigestAlgorithm.SHA256,
            new Uint8Array(bytes),
          ),
        ),
    });
    const attendanceCredentials =
      runtimeCredentials?.hardwareId === installationId
        ? runtimeCredentials
        : null;
    const attendanceAuthorizationMarker = attendanceCredentials
      ? (
          await sha256Hex(attendanceCredentials.authorizationCode)
        ).toUpperCase()
      : null;
    const attendanceRemote = attendanceCredentials
      ? new HbposAttendanceSecurityApi(transport)
      : null;
    const attendanceCrypto = attendanceCredentials
      ? attendanceSecurity
      : null;
    const attendancePersistence =
      attendanceCredentials && attendanceAuthorizationMarker
        ? database.attendanceSecurity(encryptor, {
            apiPartition: apiBaseUrl,
            storeCode: attendanceCredentials.storeCode,
            deviceCode: attendanceCredentials.deviceCode,
            hardwareId: attendanceCredentials.hardwareId,
            authorizationMarker: attendanceAuthorizationMarker,
          })
        : null;
    const emergencyCashier =
      attendanceRemote &&
      attendanceCrypto &&
      attendancePersistence
        ? createEmergencyCashierRuntime({
            authorization: cashierAuthorization,
            cache:
              attendancePersistence.emergencyPublicKeyCache,
            crypto: attendanceCrypto,
            remote: attendanceRemote,
            systemUptime: attendanceCrypto,
            trustedTime:
              attendancePersistence.emergencyTrustedTime,
          })
        : null;
    const cashierAuthentication = new CashierAuthenticationService(
      cashierApi,
      cashierCache,
      network,
      cashierAuthorization,
      deviceLock,
      emergencyCashier?.authentication,
    );
    const deviceRegistrationReset =
      new DeviceRegistrationResetCoordinator({
        api: deviceResetApi,
        authenticateOnline: (input) =>
          cashierAuthentication.loginOnlineOnly(input),
        credentials: deviceCredentials,
        presentation: devicePresentation,
        pendingRegistration,
        lock: deviceLock,
        marker: deviceRegistrationResetMarker,
        cashierAuthorization,
        installation,
        createOperationId: () => Crypto.randomUUID(),
        nowIso: () => new Date().toISOString(),
        invalidateCurrentCashier: () => {
          cashierSessionInvalidation.notify("device-scope-change");
        },
        clearPaymentSecrets: () => clearSquareDirectCredentials(secureStore),
        apiPartitionGuard,
      });
    // 主管代授权复用同一加密离线缓存，但紧急二维码不得替换当前收银员或主管票据。
    const supervisorAuthentication =
      new CashierAuthenticationService(
        cashierApi,
        cashierCache,
        network,
        undefined,
        deviceLock,
      );
    const paymentMethodSettingsRepository = database.paymentMethodSettings();
    let paymentMethods = await paymentMethodSettingsRepository.load();
    // Square 直连默认关闭；销售和分期共用这一个实例，令牌、冷却和待登记清单才一致。
    const squareDirectDevice = runtimeCredentials
      ? { storeCode: runtimeCredentials.storeCode, deviceCode: runtimeCredentials.deviceCode }
      : null;
    // 启动验证时发现设备被停用，或运行中收到「设备无权」：都已锁机，顺手删掉 Square 令牌。
    await clearSquareDirectCredentialsIfLocked(deviceLock, secureStore);
    cashierSessionInvalidation.subscribe(
      () => void clearSquareDirectCredentialsIfLocked(deviceLock, secureStore),
    );
    const squareDirect = new SquareDirectGateway({
      api: transport,
      http: createSquareDirectHttpClient(),
      credentials: new SquareDirectCredentialStore(secureStore, squareDirectDevice, Date.now),
      state: database.squareDirectState(),
      device: squareDirectDevice,
      report: (event) => applicationLog?.record(toSquareDirectLogDraft(event)),
    });
    await squareDirect.initialize();
    const paymentBootstrap =
      await createPaymentProviderRuntimeBootstrap({
        transport,
        squareDirect,
        extra: paymentPublicConfiguration,
        readPaymentMethods: () => paymentMethods,
        readLinkState: posLinkStateStore.get,
        voucherProtectedTokens: database.voucherProtectedTokens(
          encryptor,
          createId,
        ),
      });
    const squareDirectEnvironment = paymentBootstrap.squareEnvironment ?? null;
    const installmentPaymentPersistence =
      database.installmentPaymentPersistence(encryptor, createId);
    const installmentPaymentBootstrap =
      await createPaymentProviderRuntimeBootstrap({
        transport,
        squareDirect,
        extra: paymentPublicConfiguration,
        readPaymentMethods: () => paymentMethods,
        readLinkState: posLinkStateStore.get,
        // 中文注释：分期续付支持手动刷卡（独立刷卡机收款、收银员确认，对齐 WPF #1195）；
        // 是否真正可用仍由「手动刷卡」设置开关和服务端放开的通道共同决定。
        allowManualCard: true,
        voucherProtectedTokens:
          installmentPaymentPersistence.voucherProtectedTokens,
      });
    const runtimeVersion = resolveExpoUpdateRuntimeVersion(
      Updates.runtimeVersion,
      appVersion,
    );
    const updateIdentity = Object.freeze({
      runtimeVersion,
      updateId: Updates.updateId,
      isEmbeddedLaunch: Updates.isEmbeddedLaunch,
    });
    let appUpdateSafety:
      | ProductionPosRuntimeServices["appUpdateSafety"]
      | null = null;
    const updateCacheScope = Object.freeze({
      apiOrigin: new URL(apiBaseUrl).origin,
      storeCode: runtimeCredentials?.storeCode ?? "unregistered",
      runtimeVersion,
      installedVersion: appVersion,
    });
    const nativeAppUpdates = new AppUpdateCoordinator({
      metadata: {
        version: appVersion,
        build: Constants.nativeBuildVersion ?? "0",
        runtimeVersion,
      },
      policyStore: database.appUpdatePolicy(updateCacheScope),
      remote: new HbposPosIpadUpdateApi(transport),
    });
    const otaInstaller = new ExpoOtaUpdatePort({
      enabled: Updates.isEnabled,
      runtimeVersion: Updates.runtimeVersion,
      launchChannel: Updates.channel ?? null,
      nativeBuild: Constants.nativeBuildVersion ?? "0",
      channelBinding: createExpoOtaChannelBindingStore(Storage),
      platform: otaUpdatePlatformForDeviceSystem(HBPOS_DEVICE_SYSTEM),
      updates: {
        setUpdateRequestHeadersOverride: (headers) =>
          Updates.setUpdateRequestHeadersOverride(headers),
        checkForUpdateAsync: () => Updates.checkForUpdateAsync(),
        fetchUpdateAsync: () => Updates.fetchUpdateAsync(),
      },
    });
    const otaAppUpdates = new OtaUpdateCoordinator({
      automaticChecksEnabled: shouldCheckOtaPolicy({
        automaticChecksConfigured:
          publicExtra?.hbpos?.automaticOtaChecks === true,
        updatesEnabled: Updates.isEnabled,
        deviceSystem: HBPOS_DEVICE_SYSTEM,
      }),
      metadata: {
        runtimeVersion,
        currentUpdateId: Updates.updateId,
        currentUpdateGroupId: readCurrentUpdateGroupId(
          Updates.manifest,
        ),
      },
      policyStore: database.otaUpdatePolicy(updateCacheScope),
      remote: new HbposPosIpadOtaUpdateApi(
        transport,
        otaUpdatePlatformForDeviceSystem(HBPOS_DEVICE_SYSTEM),
      ),
      installer: otaInstaller,
    });
    const appUpdateTransition =
      new UpdateTransitionLeaseCoordinator();
    // 安卓平板：OTA 发现即后台下载、顶栏显示进度，下完给「立即重启」。iPad 一律维持原流程。
    const isAndroidTablet = HBPOS_DEVICE_SYSTEM === "AndroidTablet";
    // 安卓平板 APK 自更新：只在带 HBAppInstaller 的安卓原生包、production / preview 档位启用。
    // 新包来源是版本中心匿名接口（与 POS API 同域的主 API），只从可信 COS 下载；安装与 OTA 重启共用同一更新租约。
    const latestApkUrl = isAndroidTablet
      ? androidTabletLatestApkUrl(apiBaseUrl, publicExtra?.hbpos?.buildProfile)
      : null;
    const apkInstallerNative = latestApkUrl
      ? loadAndroidApkInstallerNativeModule()
      : null;
    // 后台「安卓 Pad POS 最低支持构建号」判定（主 API 匿名接口）；读不到时 APK 服务沿用上次结果。
    const apkRequirementUrl = isAndroidTablet
      ? androidTabletApkRequirementUrl(
          apiBaseUrl,
          publicExtra?.hbpos?.buildProfile,
        )
      : null;
    // 后台可按门店 / 设备灰度强制安装：带上本机身份让后端分流。已注册设备取门店码、设备码，
    // 硬件识别码只发 SHA-256（匿名 GET 的查询串会进访问日志，原文能换出设备授权码）。
    // 未注册设备没有身份，只会命中全量策略；身份在组合启动时读一次，换店 / 重新注册会重启组合。
    const apkRequirementIdentity = apkRequirementUrl
      ? {
          storeCode: runtimeCredentials?.storeCode ?? null,
          deviceCode: runtimeCredentials?.deviceCode ?? null,
          hardwareIdSha256: await androidApkHardwareIdSha256(
            runtimeCredentials?.hardwareId,
            sha256Hex,
          ),
        }
      : null;
    const apkUpdates =
      latestApkUrl && apkInstallerNative
        ? new AndroidApkUpdateService({
            native: apkInstallerNative,
            fetchLatest: () => fetchAnonymousJson(latestApkUrl, "android-latest"),
            ...(apkRequirementUrl
              ? {
                  fetchRequirement: (installedVersionCode: number) =>
                    fetchAnonymousJson(
                      androidTabletApkRequirementRequestUrl(
                        apkRequirementUrl,
                        installedVersionCode,
                        apkRequirementIdentity,
                      ),
                      "pos-ipad-android requirement",
                    ),
                }
              : {}),
            trustedDownloadOrigins: ANDROID_TABLET_APK_TRUSTED_ORIGINS,
            transition: appUpdateTransition,
            getSafetySnapshot: () => {
              if (!appUpdateSafety) {
                throw new Error("App update safety is not initialized.");
              }
              return appUpdateSafety.getSnapshot();
            },
          })
        : null;
    const appUpdates = new AppUpdateOrchestrator({
      installedVersion: appVersion,
      native: nativeAppUpdates,
      ota: otaAppUpdates,
      transition: appUpdateTransition,
      appStore: {
        open: (url) => Linking.openURL(url),
      },
      // iPad：只有带 reload 修复补丁的原生包（build ≥ 23）才提供「立即重启」，旧包仍提示上滑重开。
      // 安卓：iPad 闪退的根源是 iOS 版 SharedObjectRegistry 拆运行时后异步析构，
      // 安卓 expo-modules-core 没有这条异步清理路径，所以直接提供；reload 失败时界面仍提示手动重开。
      restart: {
        isAvailable: () =>
          Updates.isEnabled && (isAndroidTablet || hasSafeRuntimeReload()),
        // 必须包一层：reloadAppRuntime 在下面蓝牙扫码服务组装后才定义，这里只在用户点「立即重启」时调用。
        reload: () => reloadAppRuntime(),
      },
      ...(isAndroidTablet
        ? {
            backgroundDownload: {
              subscribeProgress: createExpoOtaDownloadProgressSubscriber(
                Updates,
              ),
            },
          }
        : {}),
      // 安卓平板强制安装 APK：新包就绪后关闭新交易门禁（推迟期内照常收银）。
      ...(apkUpdates
        ? {
            apkRequirement: {
              isInstallEnforced: () => apkUpdates.isInstallEnforced(),
              subscribe: (listener: () => void) =>
                apkUpdates.subscribe(() => listener()),
            },
          }
        : {}),
      safety: {
        getSafetySnapshot: () => {
          if (!appUpdateSafety) {
            throw new Error(
              "App update safety is not initialized.",
            );
          }
          return appUpdateSafety.getSnapshot();
        },
      },
    });
    // 蓝牙小票打印机自动重连包在惰性适配器外面；所有使用方都拿包好的这一个，后台重连才能与打印、开钱箱排队。
    const printerReconnect = new PrinterAutoReconnect({
      printer: createLazyExpoPrinterAdapter(),
      record: (draft) => applicationLog?.record(draft),
    });
    const printer = printerReconnect.printer;
    // 扫码枪同码连读过滤窗口：先按默认 600ms 生效，运行时就绪后再读本机保存的值。
    const scanRepeatWindow = new ScanRepeatWindowSetting(
      database.scanRepeatWindowSettings(),
    );
    const scanRepeatLogThrottle = new ScanRepeatLogThrottle();
    const scannerRouter = new HidScannerRouter({
      repeatWindowMs: () => scanRepeatWindow.currentMs,
      // 只记长度、来源与间隔，不记条码内容；开头 10 条全记，之后每分钟最多一条。
      onRepeatSuppressed: (event) => {
        const take = scanRepeatLogThrottle.take(event.at);
        if (!take) return;
        applicationLog?.record({
          level: "Information",
          message: "Scanner repeat read suppressed.",
          category: "peripherals.scanner",
          properties: {
            source: event.source,
            previousSource: event.previousSource,
            context: event.context,
            gapMs: Math.round(event.gapMs),
            windowMs: event.windowMs,
            valueLength: event.valueLength,
            skippedSinceLastLog: take.skippedSinceLast,
          },
        });
      },
    });
    const scannerTest =
      new SettingsScannerTestCoordinator(scannerRouter);
    // BLE 扫码枪：只组装不启动，等运行时初始化成功后再 start，避免启动失败后蓝牙连接还挂着。
    const bleScanner = createBleScannerService({
      router: scannerRouter,
      storage: database.bleScannerSettings(),
      // 搜索时排除已保存的小票打印机，免得把打印机当扫码枪连走。
      loadExcludedPeripheralIds: async () => {
        const receipt = await database.settings().getReceiptPrinterSettings();
        return receipt.peripheralId ? [receipt.peripheralId] : [];
      },
      log: (event) => {
        applicationLog?.record({
          level: event === "ble-start-failed" ? "Warning" : "Information",
          message:
            event === "ble-start-failed"
              ? "BLE scanner start failed."
              : "BLE scan dropped: no screen is accepting scans.",
          category: "peripherals.ble-scanner",
        });
      },
    });
    // 安卓平板的经典蓝牙串口扫码枪：同样只组装不启动；iPad 与旧安卓原生包为 null。
    const sppScanner = createSppScannerService({
      router: scannerRouter,
      storage: database.sppScannerSettings(),
      // 已配对列表里不列已保存的经典蓝牙小票打印机。
      loadExcludedPeripheralIds: async () => {
        const receipt = await database.settings().getReceiptPrinterSettings();
        const id = receipt.peripheralId ?? "";
        return id.toLowerCase().startsWith("spp:") ? [id.slice("spp:".length)] : [];
      },
      log: (event) => {
        applicationLog?.record({
          level: event === "ble-start-failed" ? "Warning" : "Information",
          message:
            event === "ble-start-failed"
              ? "SPP scanner start failed."
              : "SPP scan dropped: no screen is accepting scans.",
          category: "peripherals.spp-scanner",
        });
      },
    });
    // 应用内重载的唯一入口（支付配置切换、OTA「立即重启」）：先释放蓝牙扫码枪和提示音再换 JS，
    // 否则安卓上旧连接、旧音轨会一直叠着（见 ble-scanner-reload.ts、sound-reload.ts）。新增重载入口请走这里。
    const reloadAppRuntime = (): Promise<void> =>
      reloadWithBleScannerReleased(bleScanner, () =>
        reloadWithBleScannerReleased(sppScanner, () =>
          reloadWithSoundsReleased(() => Updates.reloadAsync()),
        ),
      );
    const paymentTestApi =
      new HbposSettingsPaymentTestApi(transport);
    const squareSetupApi =
      new HbposSettingsSquareSetupApi(transport);
    const linklySetupApi =
      new HbposSettingsLinklySetupApi(transport);
    const currentPaymentSettings =
      settingsPaymentConfiguration(paymentPublicConfiguration);
    const updateChannel = Updates.channel?.trim() || "embedded";
    try {
      clientMetricRuntime = await createExpoClientMetricRuntime({
        appVersion,
        channel: updateChannel,
        store: runtimeCredentials?.storeCode ?? null,
        sessionId: createId(),
        logCenter: applicationLogCenterConfig,
        createId,
        getRequestHeaders: () => deviceSession.getRequestHeaders(),
      });
      releaseClientMetricBinding = clientMetrics.bind(clientMetricRuntime);
      clientMetricRuntime.start();
    } catch (error) {
      applicationLog.record({
        level: "Warning",
        message: "POS client metric runtime initialization failed.",
        category: "runtime.performance",
        error,
      });
    }
    const readUpdateSnapshot = () =>
      settingsAppUpdateSnapshot({
        channel: updateChannel,
        currentVersion: appVersion,
        policy: appUpdates.getPolicy(),
        restartAvailable: Updates.isEnabled,
      });
    // 设置页 / 登录前连接检查的健康探测：经入口感知的 fetch，边缘入口不通时改探直连。
    const probeApiHealth = createSettingsApiHealthProbe(
      createFailoverFetch((url, init) => fetch(url, init)),
    );
    const attendanceAudit =
      attendanceCredentials &&
      attendanceAuthorizationMarker &&
      attendanceRemote &&
      attendanceCrypto &&
      attendancePersistence
        ? createExpoAttendanceRuntimeConfiguration({
            attendanceSecurity: attendanceRemote,
            authorizationMarker: attendanceAuthorizationMarker,
            connectivity: network,
            credentials: attendanceCredentials,
            localAudit: database.operationAudits({
              storeCode: attendanceCredentials.storeCode,
              deviceCode: attendanceCredentials.deviceCode,
            }),
            qrCache: attendancePersistence.attendanceQrCache,
            qrCrypto: attendanceCrypto,
            readCurrentCredentials: () =>
              deviceSession.getTransportCredentials(),
            readStoreName: async () => {
              const receipt =
                await database.settings().getReceiptPrinterSettings();
              return receipt.storeName;
            },
            remoteAudit: new HbposOperationAuditReadApi(
              transport,
              attendanceCredentials.storeCode,
              attendanceCredentials.deviceCode,
            ),
            scheduler: {
              every(intervalMs, task) {
                const timer = setInterval(task, intervalMs);
                return () => clearInterval(timer);
              },
            },
            sha256Hex,
          })
        : null;
    const composition = createProductionPosRuntimeServices({
      database,
      transport,
      encryptor,
      syncSecurity: {
        lockDevice: lockRuntimeDevice,
      },
      auditMetadata: {
        storeCode: runtimeCredentials?.storeCode ?? "unregistered",
        deviceCode: runtimeCredentials?.deviceCode ?? "unregistered",
        appVersion,
        instanceId: processInstanceId,
      },
      supportAppId: POS_APP_ID,
      // 总部下发小票资料同步只上报版本号、触发源与失败原因，绝不带地址/电话/ABN 等资料内容。
      applyApiEntryMode: (raw) => {
        apiEntryMode.apply(raw);
      },
      reportReceiptProfileSync(event) {
        applicationLog?.record({
          level: event.level,
          message: event.message,
          category: "settings.receipt-profile",
          properties: event.properties,
        });
      },
      // 收银端设置下发：只含键名、布尔值、指纹前缀、触发源与状态码，不含任何收银员或顾客信息。
      reportPosSettingsSync(event) {
        applicationLog?.record({
          level: event.level,
          message: event.message,
          category: "settings.pos-settings",
          properties: event.properties,
        });
      },
      // 促销后台刷新：只记触发源、规则数与异常类型，不带规则内容；失败 / 延后只在进入该状态时记一条。
      reportPromotionRefresh(event) {
        applicationLog?.record({
          level: event.kind === "applied" ? "Information" : "Warning",
          message:
            event.kind === "applied"
              ? "Promotion rules refreshed from headquarters."
              : event.kind === "deferred"
                ? "Promotion rules refreshed but not applied to the busy cart yet."
                : "Promotion rules background refresh failed.",
          category: "catalog.promotion-refresh",
          properties: {
            trigger: event.trigger,
            ...(event.ruleCount === undefined
              ? {}
              : { ruleCount: event.ruleCount }),
            ...(event.error === undefined
              ? {}
              : {
                  errorName:
                    event.error instanceof Error ? event.error.name : "unknown",
                }),
          },
        });
      },
      reportPaymentRecoveryFallback(fallback) {
        // 设备仍可启动，但说明耐久草稿已无法被当前代码重算；须人工在支付页完成恢复或安全取消。
        applicationLog?.record({
          level: "Warning",
          message: "Payment recovery fell back to the durable cart.",
          category: "runtime.payment-recovery",
          properties: {
            checkoutIntentId: fallback.checkoutIntentId,
            differences: fallback.differences.join(","),
          },
        });
      },
      // 付款卡单（如恢复失败只显示 PAYMENT_RECOVERY_FAILED）时，把被吞掉的原始异常写进中心日志。
      reportPaymentDiagnostic(event) {
        applicationLog?.record(toPaymentDiagnosticLogDraft(event));
      },
      // 退货卡在「结果未知」（恢复 / 主管结案也失败）时，把被吞掉的原始异常写进中心日志。
      reportReturnDiagnostic(event) {
        applicationLog?.record(toReturnDiagnosticLogDraft(event));
      },
      // 换班后另一位收银员接手未结退货 / 分期续付时，记一条谁接手了谁的哪一笔（不含金额与凭据）。
      reportTakeover(event) {
        applicationLog?.record(toTakeoverLogDraft(event));
      },
      // 分期续付 / 取消退款 / 作废 / 提货被移交到恢复中心或取回时记一条（不含金额与客户资料）。
      reportInstallmentPark(event) {
        applicationLog?.record(toInstallmentParkLogDraft(event));
      },
      clock: {
        now,
        nowIso: () => now().toISOString(),
      },
      systemUptimeMilliseconds: () =>
        attendanceSecurity.getSystemUptimeMilliseconds(),
      installmentPerformanceRecorder: {
        record(event) {
          applicationLog?.record({
            level: "Information",
            message: "Cash installment repayment performance stage recorded.",
            category: "payment.installment.cash-repayment.performance",
            traceId: event.operationHash,
            properties: {
              stage: event.name,
              elapsedMs: event.elapsedMs,
              path: event.path,
              outcome: event.outcome,
            },
          });
        },
      },
      createId,
      random: Math.random,
      sha256Hex,
      // 整文件目录下载：残片放在缓存目录，跨重启续传；服务端开关未开时自动回退分页。
      catalogFileSync: new HbposCatalogFileSync({
        transport,
        store: new ExpoCatalogFileStore("catalog-files"),
        digest: async (bytes) =>
          bytesToLowerHex(new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes))),
      }),
      // 仅返回惰性 adapter；requireNativeModule("HbPrinter") 要到实际硬件动作才会调用。
      createPrinter: () => printer,
      receiptShare,
      externalDisplay,
      customerDisplayAdvertisementCacheRootUri,
      advertisementCache: new CustomerDisplayAdvertisementCache({
        rootUri: customerDisplayAdvertisementCacheRootUri,
        files: new ExpoAdvertisementFileSystem(),
        sha256Hex,
      }),
      // 客显商品缩略图：专用缓存目录 + 与销售页同口径的受信任地址解析。
      customerDisplayProductImages: {
        rootUri: customerDisplayProductImageCacheRootUri,
        files: new ExpoProductImageFileSystem(),
        apiBaseUrl,
      },
      ...(publicExtra?.hbpos?.businessTimeZone
        ? {
            businessTimeZone:
              publicExtra.hbpos.businessTimeZone,
          }
        : {}),
      connectivity: network,
      readLinkState: posLinkStateStore.get,
      cashierAuthentication,
      cashierSessionSecurity: {
        getDeviceIdentity: () => deviceSession.getDeviceIdentity(),
        clearAuthorization: () => cashierAuthorization.clear(),
        invalidateAuthorizationForDeviceScope: () => {
          cashierAuthorization.invalidateForDeviceScope();
          cashierSessionInvalidation.notify("device-scope-change");
        },
        subscribeSessionInvalidation: (listener) =>
          cashierSessionInvalidation.subscribe(() => listener()),
      },
      newTransactionGate: appUpdates,
      appUpdateTransition,
      operationAuthorization: {
        cashierAuthentication: supervisorAuthentication,
      },
      ...(attendanceAudit ? { attendanceAudit } : {}),
      cashierLock: {
        onLocked: () => {
          cashierSessionInvalidation.notify("manual-lock");
        },
      },
      payments: {
        bootstrap: paymentBootstrap,
        linklyEnvironment: configuredLinklyEnvironment(
          paymentPublicConfiguration,
        ),
      },
      installments: {
        bootstrap: installmentPaymentBootstrap,
      },
      settings: {
        paymentMethods: {
          load: () => paymentMethodSettingsRepository.load(),
          save: async (settings) => {
            // 全局写租约内先耐久保存，再同步发布新快照；无需重启重建 provider。
            paymentMethods = await paymentMethodSettingsRepository.save(settings);
          },
        },
        apiBaseUrl,
        appVersion,
        updateChannel,
        squareSetup: squareSetupApi,
        squareDirect: {
          load: () => squareDirect.view(squareDirectEnvironment),
          subscribe: (listener) => squareDirect.subscribe(listener),
          setEnabled: (enabled) => squareDirect.setEnabled(enabled),
          refresh: async () => {
            // 顺便补登遗留的结账；不等它，登记完页面会自己更新笔数。
            void squareDirect.warmUp(null).catch(() => undefined);
            return squareDirectEnvironment
              ? squareDirect.refresh(squareDirectEnvironment)
              : { outcome: "failed", code: null };
          },
          settlePending: () => squareDirect.warmUp(null),
        },
        linklySetup: linklySetupApi,
        printer,
        // 设置页「扫码枪重复读码过滤」保存时写收银设置变更审计（观察者由设置组合登记，同一运行时只组合一次）。
        scanRepeatWindow,
        readDevicePresentation: () =>
          readSettingsDevicePresentation(publicDeviceSession),
        // 设置页读取失败原本只显示 load-failed；把失败阶段与异常写入中心日志。
        reportSnapshotFailure: (stage, error) => {
          applicationLog?.record({
            level: "Error",
            message: "Settings snapshot load failed.",
            category: "settings.load",
            error,
            properties: { stage },
          });
        },
        // 打印机扫描失败、或个别设备名被清洗/坏 ID 被跳过时留痕；只记计数，不记设备名与地址。
        reportPrinterScanIssue: (issue) => {
          if (issue.kind === "failed") {
            applicationLog?.record({
              level: "Warning",
              message: "Printer scan failed.",
              category: "settings.printer-scan",
              error: issue.error,
              properties: { kind: issue.kind },
            });
            return;
          }
          applicationLog?.record({
            level: "Information",
            message: "Printer scan results sanitized.",
            category: "settings.printer-scan",
            properties: {
              kind: issue.kind,
              sanitizedCount: issue.sanitizedCount,
              skippedCount: issue.skippedCount,
              totalCount: issue.totalCount,
            },
          });
        },
        paymentConfiguration: {
          current: currentPaymentSettings,
          availability: {
            square: paymentAvailability(
              paymentBootstrap.configurationAvailability.getAvailability(
                "square",
              ),
            ),
            linkly: paymentAvailability(
              paymentBootstrap.configurationAvailability.getAvailability(
                "linkly-cloud",
              ),
            ),
          },
          test: async (
            provider: "square" | "linkly",
            configuration: SettingsPaymentSettingsInput,
            signal: AbortSignal,
            terminals?: import("../../features/settings/settings-presenter").SettingsLinklyTerminalSelectionSnapshot | null,
          ) => {
            throwIfRuntimeAborted(signal);
            await paymentTestApi.test(
              provider,
              configuration,
              signal,
              terminals,
            );
            throwIfRuntimeAborted(signal);
          },
          save: (configuration) =>
            publicConfigurationStore.savePayments(configuration),
        },
        apiConfiguration: {
          allowSwitchWithPendingLocalData: __DEV__,
          probe: probeApiHealth,
          save: (nextApiBaseUrl) =>
            publicConfigurationStore.saveApiBaseUrl(nextApiBaseUrl),
          runSwitchGuarded: (operation) =>
            apiPartitionGuard.runSwitch(operation),
        },
        runtimeReload: {
          reload: async (signal) => {
            throwIfRuntimeAborted(signal);
            return reloadSettingsRuntimeTerminally(reloadAppRuntime);
          },
        },
        device: {
          previewActivationCode: async (activationCode, signal) => {
            throwIfRuntimeAborted(signal);
            const response = await deviceSession.previewActivationCode(
              activationCode,
            );
            throwIfRuntimeAborted(signal);
            if (
              response.isAllowed !== true ||
              response.deviceSystem !== HBPOS_DEVICE_SYSTEM
            ) {
              throw new Error("SETTINGS_DEVICE_ACTIVATION_PREVIEW_REJECTED");
            }
            return response;
          },
          reregister: async (request, signal, onCredentialsCommitted) => {
            await reregisterSettingsDevice(
              request,
              signal,
              (nextRequest, markCommitted) =>
                deviceSession.rebindActivationCode(nextRequest, markCommitted),
              onCredentialsCommitted,
            );
          },
          resetRegistration: async (employeeBarcode, signal) => {
            throwIfRuntimeAborted(signal);
            try {
              await deviceRegistrationReset.reset(employeeBarcode);
              return "completed" as const;
            } catch (error) {
              // 由 coordinator 做类型明确的失败后恢复判定：marker 存在或读取失败
              // 都按 pending 处理（读取失败时已失效收银员并锁定），
              // 显式拒绝且 marker 确认不存在才抛原错误。
              if (await deviceRegistrationReset.isResetRecoveryPending()) {
                return "pending-recovery" as const;
              }
              throw error;
            }
          },
          hasRegistrationRecoveryRisk: async () => {
            const [activationPending, resetPendingNow] = await Promise.all([
              deviceSession.hasActivationRecoveryRisk(),
              deviceRegistrationReset.isResetRecoveryPending(),
            ]);
            return activationPending || resetPendingNow;
          },
        },
        scanner: {
          status: "ready",
          test: (signal) => scannerTest.test(signal),
        },
        appUpdate: {
          snapshot: readUpdateSnapshot,
          check: async (signal) => {
            throwIfRuntimeAborted(signal);
            // 安卓平板同时手动检查新 APK：可能触发约 186 MB 的后台下载，所以不等它，进度看顶栏胶囊。
            void apkUpdates?.check("manual").catch(() => undefined);
            await appUpdates.refreshOnForeground();
            throwIfRuntimeAborted(signal);
            return readUpdateSnapshot();
          },
          restart: async (signal) => {
            throwIfRuntimeAborted(signal);
            const decision = await appUpdates.restartIfSafe();
            throwIfRuntimeAborted(signal);
            return decision.canRestart;
          },
        },
      },
    });
    shutdownComposition = composition.shutdownBackgroundWork;
    const serverConnection = new PreloginServerConnectionControl({
      currentApiBaseUrl: apiBaseUrl,
      trustedApiOrigins,
      allowSwitchWithPendingLocalData: __DEV__,
      runExclusive: (operation) =>
        composition.catalogRefresh.runExclusive(operation),
      readPendingData: async (signal) => {
        throwIfRuntimeAborted(signal);
        const [durable, runtimeSafety] = await Promise.all([
          database.settingsSafety().read(),
          composition.appUpdateSafety.getSnapshot(),
        ]);
        throwIfRuntimeAborted(signal);
        return Object.freeze({
          ...durable,
          hasActiveCart: runtimeSafety.hasActiveCart,
          hasFulfilmentInFlight:
            runtimeSafety.hasFulfilmentInFlight,
          hasSyncOrAuditInFlight:
            runtimeSafety.hasSyncOrAuditInFlight,
          pendingDurableWriteCount: Math.max(
            durable.pendingDurableWriteCount,
            runtimeSafety.hasPendingDurableWrite ? 1 : 0,
          ),
          pendingReturnCount: Math.max(
            durable.pendingReturnCount,
            runtimeSafety.hasRecoveryRequired ? 1 : 0,
          ),
          unresolvedPaymentCount: Math.max(
            durable.unresolvedPaymentCount,
            runtimeSafety.hasUnresolvedPayment ? 1 : 0,
          ),
        });
      },
      probe: probeApiHealth,
      save: (nextApiBaseUrl) =>
        publicConfigurationStore.saveApiBaseUrl(nextApiBaseUrl),
      runSwitchGuarded: (operation) =>
        apiPartitionGuard.runSwitch(operation),
      hasRegistrationRecoveryRisk: async () => {
        const [activationPending, resetPendingNow] = await Promise.all([
          deviceSession.hasActivationRecoveryRisk(),
          deviceRegistrationReset.isResetRecoveryPending(),
        ]);
        return activationPending || resetPendingNow;
      },
    });
    appUpdateSafety = composition.appUpdateSafety;
    // 销售路由拿到 runtime 前必须先处理崩溃遗留的 HoldClear/RecallActive fence。
    // 初始化失败保持数据库可恢复并让启动 fail-closed，绝不开放普通收银。
    await composition.initialize();
    businessStartupClock.markRuntimeReady();
    applicationLog.record({
      level: "Information",
      message: "POS runtime initialized.",
      category: "runtime.startup",
      properties: { backend: startupGate.backend, device: startupGate.device },
    });
    if (online) {
      // 公钥同步失败只关闭紧急登录；普通在线/离线收银登录保持原有路径。
      void emergencyCashier?.syncPublicKeys();
    }
    const {
      initialize: _initialize,
      shutdownBackgroundWork,
      ...services
    } = composition;
    void _initialize;
    const cashierSession = bindCashierSessionToApplicationLog(
      services.cashierSession,
      applicationLogActor,
    );
    // `applicationLog` 仅为 catch 路径保留可空状态；返回的 runtime 闭包固定使用已构造实例。
    const activeApplicationLog = applicationLog;
    // 运行时已就绪：读已保存的扫码枪并挂起连接（蓝牙失败只记日志，不影响收银）。
    // 同一把双模扫码枪改用串口后，停掉它的 BLE 重连；要在 start 之前订阅，别漏掉首批状态。
    const stopPausingBle = pauseBleWhileSerial(bleScanner, sppScanner);
    bleScanner?.start();
    sppScanner?.start();
    // 已保存的蓝牙打印机：启动、回到前台、断开后自动连回；没保存打印机时不加载蓝牙模块（iPad 加载即弹授权框）。
    printerReconnect.start({
      loadPrinterId: async () => (await services.receiptSettings.get()).peripheralId,
      subscribeSettingsSaved: services.receiptSettings.subscribe,
      subscribeAppActive: (listener) => {
        const subscription = AppState.addEventListener("change", (state) =>
          listener(state === "active"),
        );
        return () => subscription.remove();
      },
    });
    // 安卓平板：记输入设备 / USB 插拔与扫码按键的放行、丢弃次数，排查「付款后扫码枪失效须插拔」。
    // iPad 与旧安卓原生包没有对应原生能力，什么都不记。
    const stopInputDeviceLog = startInputDeviceLogging({
      native: loadInputDevicesNativeModule(),
      keyStats: loadScanKeyStatsSource(),
      record: (draft) => activeApplicationLog.record(draft),
      subscribeForeground: (listener) => {
        const subscription = AppState.addEventListener("change", (state) => {
          if (state === "active") listener();
        });
        return () => subscription.remove();
      },
    });
    // 读本机保存的重复读码过滤窗口；失败只记日志，继续按默认 600ms 过滤。
    void scanRepeatWindow.load().catch((error: unknown) => {
      activeApplicationLog.record({
        level: "Warning",
        message: "Scanner repeat window load failed; using default.",
        category: "peripherals.scanner",
        error,
      });
    });
    // 安卓平板：启动 30 秒后首查新 APK（避开开机目录同步与登录），之后每次回到前台再查（服务内 30 分钟节流）。
    const stopApkUpdateChecks =
      apkUpdates?.startAutomaticChecks({
        startupDelayMs: 30_000,
        subscribeForeground: (listener) => {
          const subscription = AppState.addEventListener("change", (state) => {
            if (state === "active") listener();
          });
          return () => subscription.remove();
        },
      }) ?? null;

    // 安卓平板「远程协助」：装 / 开公司定制版 RustDesk（默认连自建服务器）；iPad 不提供（RustDesk 在 iOS 不能被控）。
    // 直接挂到返回的服务对象上：生产组合函数只传出它认识的服务，经它转交会被静默丢掉。
    const remoteAssist =
      Platform.OS === "android"
        ? new RemoteAssistService({
            transport,
            // 旧安卓原生包没有该模块时为 null，设置页提示更新安装包。
            native: loadRemoteAssistNativeModule(),
            files: new ExpoCatalogFileStore("hb-remote-assist"),
            // 自动登记进公司地址簿并发心跳；固定密码只存本机安全存储。
            registrar: new RemoteAssistRegistrar({
              transport,
              secrets: secureStore,
              createId,
              randomBytes: (length) => Crypto.getRandomBytesAsync(length),
              now: () => Date.now(),
            }),
            // 记住最近一次拉到的服务器配置：登录页没有收银员票据时，远程协助对话框靠它读 RustDesk 状态。
            secrets: secureStore,
            // 受管平板上把门店号与设备号报给设备管家；每次现读，注册 / 换店后不用重启也能报对。
            cashierIdentity: async () => {
              const credentials = await deviceCredentials.load();
              return credentials
                ? { storeCode: credentials.storeCode, deviceCode: credentials.deviceCode }
                : null;
            },
          })
        : null;

    // 心跳和收银屏消息回执报同一个版本号串，后台看到的两处版本一致。
    const heartbeatAppVersion = formatIpadHeartbeatAppVersion(
      appVersion,
      Application.nativeBuildVersion ?? Constants.nativeBuildVersion,
      updateIdentity,
    );
    // 收银屏消息：和远程协助一样直接挂到返回的服务对象上（生产组合函数只传出它认识的服务）。
    const screenMessageApi = new HbposScreenMessageApi(transport);
    const screenMessages: ScreenMessageRuntimeService = Object.freeze({
      appVersion: heartbeatAppVersion,
      // 充气预定搭同一条轮询：开关打开的店才多要这一份。
      fetchPending: services.balloonBooking
        ? createBalloonBookingPolling({
            fetchPending: (knownHash, options) =>
              screenMessageApi.fetchPending(knownHash, options),
            balloonBooking: services.balloonBooking,
            now: () => Date.now(),
          })
        : (knownHash: string) => screenMessageApi.fetchPending(knownHash),
      acknowledge: (id: string, input: ScreenMessageAckInput) =>
        screenMessageApi.acknowledge(id, input),
    });

    return {
      ...services,
      cashierSession,
      remoteAssist,
      screenMessages,
      apiBaseUrl,
      deviceSession: publicDeviceSession,
      cashierSessionInvalidation: publicCashierSessionInvalidation,
      externalDisplay,
      appUpdates,
      apkUpdates,
      serverConnection,
      appUpdateRecovery: Object.freeze({
        readSnapshot: () =>
          Promise.resolve(
            createAppUpdateRecoveryRuntimeSnapshot({
              appVersion,
              buildNumber:
                Application.nativeBuildVersion ?? "unknown",
              runtimeVersion,
              channel: updateChannel,
              apiOrigin: updateCacheScope.apiOrigin,
            }),
          ),
      }),
      scanner: Object.freeze({
        router: scannerRouter,
        ble: bleScanner,
        spp: sppScanner,
        repeatWindow: scanRepeatWindow,
      }),
      // 与收银、设置页共用同一个惰性打印适配器，顶栏才能收到同一条蓝牙连接的状态。
      printerStatus: printer,
      applicationLog: activeApplicationLog,
      updateIdentity,
      runtimeStatus: new RuntimeStatusReporter({
        api: deviceApi,
        appVersion: heartbeatAppVersion,
      }),
      nativeAppVersion: resolveNativeAppVersion({
        applicationVersion: Application.nativeApplicationVersion,
        constantsVersion: Constants.nativeAppVersion,
        configVersion: Constants.expoConfig?.version,
        applicationBuild: Application.nativeBuildVersion,
        constantsBuild: Constants.nativeBuildVersion,
      }),
      shutdown: async () => {
        releaseClientMetricBinding?.();
        await clientMetricRuntime?.shutdown();
        await shutdownExpoPosRuntimeServices({
          beforeShutdown: [
            () => {
              if (services.customerDisplay.status === "available") {
                services.customerDisplay.stopAdvertisements();
              }
            },
            () =>
              services.customerDisplay.status === "available"
                ? services.customerDisplay.clearSensitiveContent()
                : undefined,
            // 与 401/403/手动锁屏使用同一可信桥撤销可信会话。
            () => cashierSessionInvalidation.notify("manual-lock"),
            () => appUpdates.dispose(),
            () => stopApkUpdateChecks?.(),
            // 关闭运行时（换店、重新注册等）时断开扫码枪会话、退订前台监听。
            // 先退订协调器，释放过程里的状态变化不应再触发断开 / 重连。
            () => stopPausingBle(),
            () => bleScanner?.dispose(),
            () => sppScanner?.dispose(),
            () => printerReconnect.dispose(),
            // 在日志器关闭前取走最后一段按键计数并拆掉插拔监听。
            () => stopInputDeviceLog(),
            // 日志器关闭前拆掉被吞异常的诊断出口，之后的上报静默丢弃。
            () => uninstallSwallowedErrorSink?.(),
          ],
          sync: services.sync,
          applicationLog: activeApplicationLog,
          // 页面离开不会取消目录刷新；只有 runtime 关闭会先中止并等待 staging 清理。
          shutdownBackgroundWork,
          closeDatabase: () => database.close(),
        });
      },
      backend: startupGate.backend,
      device:
        startupGate.backend === "unverified"
          ? localDevice
          : startupGate.device,
    };
  } catch (error) {
    businessStartupClock.fail();
    uninstallSwallowedErrorSink?.();
    releaseClientMetricBinding?.();
    await clientMetricRuntime?.shutdown();
    await recordRuntimeInitializationFailure(
      applicationLog,
      error,
      () =>
        shutdownCompositionBeforeDatabaseClose(
          shutdownComposition,
          () => database.close(),
        ),
    );
    throw error;
  }
}

export function createExpoPosRuntimeController(): PosRuntimeController<ExpoPosRuntimeServices> {
  return new PosRuntimeController(createExpoPosRuntimeServices);
}

function paymentAvailability(input: Readonly<{
  available: boolean;
  blocker: string | null;
}>): Readonly<{ available: boolean; blockerCode: string | null }> {
  return Object.freeze({
    available: input.available,
    blockerCode: input.blocker,
  });
}

function throwIfRuntimeAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw Object.assign(
      new Error("Runtime settings operation aborted."),
      { name: "AbortError" },
    );
  }
}

function bytesToLowerHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** 读主 API 的匿名 JSON 接口（APK 最新包 / 最低构建号判定）：15 秒超时，非 2xx 一律当作读失败。 */
async function fetchAnonymousJson(url: string, label: string): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`${label} HTTP ${response.status}`);
    }
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timeout);
  }
}
