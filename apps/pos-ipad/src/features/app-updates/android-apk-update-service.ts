import type {
  AndroidApkInstallerNativePort,
  InstallVerifiedApkRequest,
  InstalledApkIdentity,
} from "./android-apk-installer-native";
import {
  decideAppUpdateRestart,
  type AppUpdateRestartDecision,
  type AppUpdateRestartSafetySnapshot,
} from "./app-update-coordinator";

/** 版本中心登记的一个可下载安卓平板 APK（来自匿名 android-latest，已逐项校验）。 */
export type AndroidApkUpdateTarget = Readonly<{
  /** versionCode + SHA-256：同一版本号换了包也算新目标。 */
  key: string;
  versionName: string;
  versionCode: number;
  sha256: string;
  sizeBytes: number;
  downloadUrl: string;
}>;

/**
 * idle = 没有更新 / 尚未检查 / 本机模块不可用；downloading = 后台下载中（bytesWritten 为 null 表示进度未知）；
 * ready = 已下载并通过原生校验，等店员点「安装」；failed = 下载或校验失败，等重试。
 */
export type AndroidApkUpdateState =
  | Readonly<{ state: "idle" }>
  | Readonly<{
      state: "downloading";
      target: AndroidApkUpdateTarget;
      bytesWritten: number | null;
    }>
  | Readonly<{ state: "ready"; target: AndroidApkUpdateTarget }>
  | Readonly<{ state: "failed"; target: AndroidApkUpdateTarget }>;

export type AndroidApkInstallResult =
  /** 已交给系统安装器；店员在系统弹窗里确认后覆盖安装，HB POS 进程会被替换。 */
  | Readonly<{ action: "launched" }>
  | Readonly<{
      action: "blocked";
      reason: Exclude<AppUpdateRestartDecision, { canRestart: true }>["reason"];
    }>
  /** 系统还没允许 HB POS「安装未知应用」：已打开设置页，店员打开开关后回来再点「安装」。 */
  | Readonly<{ action: "permission-required" }>
  | Readonly<{ action: "unavailable" }>
  | Readonly<{ action: "failed" }>;

/**
 * 检查触发来源：timer = 运行期间定时检查；manual = 设置页「检查更新」或顶栏「重试」。
 * startup / manual 不受节流限制；manual 还会跳过下载失败后的退避等待。
 */
export type AndroidApkUpdateCheckReason =
  | "startup"
  | "foreground"
  | "network"
  | "timer"
  | "manual";

/**
 * 一次检查的结果：fresh = 刚查过（节流跳过）；checked = 已拿到版本中心结果；
 * unreachable = 版本中心或本机安装信息读不到（定时检查据此快速重试）；unavailable = 本机没有安装器模块。
 */
export type AndroidApkCheckOutcome =
  | "fresh"
  | "checked"
  | "unreachable"
  | "unavailable";

/** 后台「安卓 Pad POS 最低支持构建号」判定（主 API 匿名 pos-ipad-android，已逐项校验）。 */
export type AndroidApkRequirement =
  | Readonly<{ state: "none" }>
  | Readonly<{
      state: "required";
      minimumVersionCode: number;
      policyVersion: string;
      releaseMessage: string | null;
    }>;

/**
 * 强制安装的执行状态（新交易门禁与提示卡据此决定）：
 * - none：不强制（没有策略、本机已达标，或没有能满足最低构建号的可装包——宁可放行也不锁死在装不上的版本前）；
 * - pending：要强制，但新包还在下载 / 下载失败，照常收银；
 * - postponed：收银员点了「推迟」，到点前照常收银；
 * - enforced：新包已下载核验好，关闭新交易门禁，当前交易收完后弹必须安装的卡片。
 */
export type AndroidApkEnforcement =
  | Readonly<{ state: "none" }>
  | Readonly<{ state: "pending" }>
  | Readonly<{ state: "postponed"; until: number; postponesLeft: number }>
  | Readonly<{ state: "enforced"; postponesLeft: number }>;

export type AndroidApkUpdateServiceOptions = Readonly<{
  native: AndroidApkInstallerNativePort | null;
  /** 读取版本中心匿名接口 pos-ipad/android-latest 的原始 JSON（ApiResponse 包络）。 */
  fetchLatest(): Promise<unknown>;
  /**
   * 读取主 API 匿名接口 app-updates/pos-ipad-android?build= 的原始 JSON（ApiResponse 包络）。
   * 不传 = 不支持强制安装；读失败时沿用上次拿到的判定（冷启动读不到按不强制处理）。
   */
  fetchRequirement?(installedVersionCode: number): Promise<unknown>;
  /** 强制安装时「推迟」的间隔与次数（默认 30 分钟、最多 3 次，与 WPF 一致）。 */
  postpone?: Readonly<{ intervalMs?: number; maxCount?: number }>;
  /** 推迟到点后重新封门用的短节拍定时器；只为测试注入。 */
  setInterval?: (callback: () => void, delayMs: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  /** 允许的 APK 下载 origin（只认腾讯 COS 镜像）。 */
  trustedDownloadOrigins: readonly string[];
  transition: Readonly<{
    runTransition<T>(operation: () => Promise<T>): Promise<T>;
  }>;
  getSafetySnapshot():
    | AppUpdateRestartSafetySnapshot
    | Promise<AppUpdateRestartSafetySnapshot>;
  now?: () => number;
  /**
   * 回到前台 / 联网 / 定时检查的最短间隔（从上次成功读到版本中心起算）；启动与手动检查不受限。默认 30 分钟。
   */
  minimumCheckIntervalMs?: number;
}>;

type AndroidApkUpdateListener = (state: AndroidApkUpdateState) => void;

/** 版本中心把 EAS 构建镜像到这个腾讯 COS 桶；APK 只允许从这里下载（与手持端同一桶）。 */
export const ANDROID_TABLET_APK_TRUSTED_ORIGINS: readonly string[] = Object.freeze([
  "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com",
]);

/**
 * 版本中心「安卓 Pad POS」分区的匿名最新包接口（主 API，与 POS API 同域）。
 * 只开放 production / preview 两个档位；其他档位（开发包）不做 App 内自更新。
 */
export function androidTabletLatestApkUrl(
  apiBaseUrl: string,
  buildProfile: string | undefined,
): string | null {
  if (buildProfile !== "production" && buildProfile !== "preview") return null;
  let origin: string;
  try {
    origin = new URL(apiBaseUrl).origin;
  } catch {
    return null;
  }
  return `${origin}/api/mobile-app-builds/pos-ipad/android-latest?profile=${buildProfile}`;
}

/**
 * 「安卓 Pad POS 最低支持构建号」的匿名判定接口（主 API，与 android-latest 同域）。
 * 只在能 App 内自更新的 production / preview 档位启用；调用时再拼上 ?build=<本机 versionCode>。
 */
export function androidTabletApkRequirementUrl(
  apiBaseUrl: string,
  buildProfile: string | undefined,
): string | null {
  if (buildProfile !== "production" && buildProfile !== "preview") return null;
  let origin: string;
  try {
    origin = new URL(apiBaseUrl).origin;
  } catch {
    return null;
  }
  return `${origin}/api/app-updates/pos-ipad-android`;
}

/**
 * 后台按门店 / 设备灰度强制安装时，用来分流的设备身份（均已就绪的值）。
 * 硬件识别码只以 SHA-256 出现：判定接口是匿名 GET，查询串会进访问日志，
 * 而硬件识别码配合门店码与设备码可换出设备授权码，原文绝不能进 URL。
 */
export type AndroidApkRequirementIdentity = Readonly<{
  storeCode: string | null;
  deviceCode: string | null;
  hardwareIdSha256: string | null;
}>;

const UNREGISTERED_IDENTITY_VALUES: ReadonlySet<string> = new Set(["", "unregistered"]);

function usableIdentityValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && !UNREGISTERED_IDENTITY_VALUES.has(trimmed.toLowerCase())
    ? trimmed
    : null;
}

/**
 * 硬件识别码的 SHA-256：对 trim 并转小写后的原文取 UTF-8，输出小写 hex。
 * 必须与后端 AndroidNativeUpdatePolicyServiceBase.HardwareIdSha256 同一口径。
 * digest 由调用方注入（运行时用 expo-crypto），保持本文件无原生依赖、可直接单测。
 */
export async function androidApkHardwareIdSha256(
  hardwareId: string | null | undefined,
  digest: (material: string) => Promise<string>,
): Promise<string | null> {
  const normalized = usableIdentityValue(hardwareId)?.toLowerCase();
  if (!normalized) return null;
  return (await digest(normalized)).toLowerCase();
}

/**
 * 某台设备的判定请求地址：始终带 build；有身份时再带上灰度分流用的字段。
 * - 门店编号有就带；
 * - 设备编号与硬件识别码哈希必须成对出现，缺任何一个就都不带（后端也只在成对时才做设备匹配）；
 * - 未注册（空值 / "unregistered"）视同没有。
 * 没有身份的设备只会命中全量策略，灰度范围内的设备才会被强制，不会误伤。
 */
export function androidTabletApkRequirementRequestUrl(
  requirementUrl: string,
  installedVersionCode: number,
  identity?: AndroidApkRequirementIdentity | null,
): string {
  const query = [`build=${encodeURIComponent(String(installedVersionCode))}`];
  const storeCode = usableIdentityValue(identity?.storeCode);
  if (storeCode) query.push(`storeCode=${encodeURIComponent(storeCode)}`);
  const deviceCode = usableIdentityValue(identity?.deviceCode);
  const hardwareIdSha256 = usableIdentityValue(identity?.hardwareIdSha256);
  if (deviceCode && hardwareIdSha256) {
    query.push(`deviceCode=${encodeURIComponent(deviceCode)}`);
    query.push(`hardwareIdSha256=${encodeURIComponent(hardwareIdSha256)}`);
  }
  return `${requirementUrl}?${query.join("&")}`;
}

const IDLE: AndroidApkUpdateState = Object.freeze({ state: "idle" });
const NOT_ENFORCED: AndroidApkEnforcement = Object.freeze({ state: "none" });
const ENFORCEMENT_PENDING: AndroidApkEnforcement = Object.freeze({
  state: "pending",
});
const NO_REQUIREMENT: AndroidApkRequirement = Object.freeze({ state: "none" });
const DEFAULT_MINIMUM_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** 下载失败后的自动重试退避：30、60、120 分钟封顶（每次重下约 186 MB）；手动重试不受限。 */
const DOWNLOAD_RETRY_BASE_MS = 30 * 60 * 1000;
const DOWNLOAD_RETRY_MAX_MS = 120 * 60 * 1000;
/** 强制更新「推迟」的默认值：每次 30 分钟、同一目标最多 3 次（与 WPF 一致）；强制 OTA 共用。 */
export const DEFAULT_POSTPONE_INTERVAL_MS = 30 * 60 * 1000;
export const DEFAULT_POSTPONE_MAX_COUNT = 3;
/** 推迟期间用短节拍检查是否到点，不挂 30 分钟的长定时器。 */
export const POSTPONE_TICK_MS = 60 * 1000;
/** 与原生下载器上限一致；安卓平板正式包约 186 MB。 */
const MAX_APK_SIZE_BYTES = 512 * 1024 * 1024;
const MAX_VERSION_CODE = 2_100_000_000;

/**
 * 安卓平板 APK 自更新：发现版本中心有更高 versionCode 的正式包就在后台下载（原生下载、离开 Expo 共享队列，
 * 不卡收银），下完由原生层校验 SHA-256、包名、版本与「和本机同一签名」后进入 ready，等店员点「安装」。
 * 安装时在更新租约里核验交易安全，通过才交给系统安装器；系统安装器仍会让店员再确认一次。
 *
 * 后台设了「最低支持构建号」且本机低于它时进入强制安装：新包就绪后关闭新交易门禁，
 * 当前交易收完弹出必须安装的卡片，可推迟有限次数；没有能满足最低构建号的可装包时一律放行。
 */
export class AndroidApkUpdateService {
  private state: AndroidApkUpdateState = IDLE;
  private prepared: Readonly<{
    target: AndroidApkUpdateTarget;
    request: InstallVerifiedApkRequest;
  }> | null = null;
  private inFlight: Promise<AndroidApkCheckOutcome> | null = null;
  /** 上次成功读到版本中心的时刻；读失败不记，下一次触发可以立即重试。 */
  private lastCheckedAt: number | null = null;
  private requirement: AndroidApkRequirement = NO_REQUIREMENT;
  private installedVersionCode: number | null = null;
  private enforcement: AndroidApkEnforcement = NOT_ENFORCED;
  /** 同一目标连续下载失败的次数与下次允许自动重下的时刻。 */
  private downloadFailure: Readonly<{
    key: string;
    count: number;
    retryAt: number;
  }> | null = null;
  /** 强制安装的推迟记录（按安装包区分，只在本进程内有效，与 WPF「本次运行」一致）。 */
  private postponement: Readonly<{
    key: string;
    count: number;
    at: number;
    until: number;
  }> | null = null;
  private postponeTicker: unknown = null;
  private stopped = false;
  private readonly listeners = new Set<AndroidApkUpdateListener>();
  private readonly trustedOrigins: ReadonlySet<string>;
  private readonly postponeIntervalMs: number;
  private readonly postponeMaxCount: number;

  public constructor(private readonly options: AndroidApkUpdateServiceOptions) {
    this.trustedOrigins = new Set(
      options.trustedDownloadOrigins.map(requiredHttpsOrigin),
    );
    const interval = options.postpone?.intervalMs;
    this.postponeIntervalMs =
      typeof interval === "number" && Number.isFinite(interval) && interval > 0
        ? interval
        : DEFAULT_POSTPONE_INTERVAL_MS;
    const maxCount = options.postpone?.maxCount;
    this.postponeMaxCount =
      typeof maxCount === "number" && Number.isInteger(maxCount) && maxCount >= 0
        ? maxCount
        : DEFAULT_POSTPONE_MAX_COUNT;
  }

  /** 本机原生包是否带 HBAppInstaller（iPad 与更早的安卓包为 false）。 */
  public isAvailable(): boolean {
    return this.options.native !== null;
  }

  public getState(): AndroidApkUpdateState {
    return this.state;
  }

  public getRequirement(): AndroidApkRequirement {
    return this.requirement;
  }

  public getEnforcement(): AndroidApkEnforcement {
    return this.enforcement;
  }

  /** 新交易门禁用：只有新包已就绪、且没在推迟期内时才强制。 */
  public isInstallEnforced(): boolean {
    return this.enforcement.state === "enforced";
  }

  /** 状态、强制判定或推迟到点任何一个变化都会通知（立即先推一次当前状态）。 */
  public subscribe(listener: AndroidApkUpdateListener): () => void {
    this.listeners.add(listener);
    this.notify(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public check(reason: AndroidApkUpdateCheckReason): Promise<AndroidApkCheckOutcome> {
    if (!this.options.native) return Promise.resolve("unavailable");
    if (this.inFlight) return this.inFlight;
    const now = this.now();
    const interval =
      this.options.minimumCheckIntervalMs ?? DEFAULT_MINIMUM_CHECK_INTERVAL_MS;
    if (
      reason !== "startup" &&
      reason !== "manual" &&
      this.state.state !== "failed" &&
      this.lastCheckedAt !== null &&
      now >= this.lastCheckedAt &&
      now - this.lastCheckedAt < interval
    ) {
      return Promise.resolve("fresh");
    }
    return this.runExclusive(() => this.checkOnce(reason === "manual"));
  }

  /**
   * 自动检查节奏：启动后延迟 startupDelayMs 首检（避开开机目录同步与登录抢带宽），之后每次回到前台再查
   * （按 minimumCheckIntervalMs 节流）。运行期间的定时检查与联网恢复检查由运行时后台工作统一触发。
   * 返回停止函数，运行时关闭时调用（同时停掉推迟计时）。
   */
  public startAutomaticChecks(
    options: Readonly<{
      startupDelayMs: number;
      subscribeForeground(listener: () => void): () => void;
    }>,
  ): () => void {
    if (!this.options.native) return () => undefined;
    let stopped = false;
    const runCheck = (reason: AndroidApkUpdateCheckReason) => {
      if (stopped) return;
      this.check(reason).catch(() => undefined);
    };
    const timer = setTimeout(() => runCheck("startup"), options.startupDelayMs);
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe = options.subscribeForeground(() => runCheck("foreground"));
    } catch {
      // 前台监听挂不上只影响「回到前台再查」，启动检查照常。
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
      this.stop();
      try {
        unsubscribe();
      } catch {
        // 退订失败时 stopped 标记仍会挡住后续检查。
      }
    };
  }

  /** 运行时关闭：停掉推迟计时，之后不再自动重新封门。 */
  public stop(): void {
    this.stopped = true;
    this.stopPostponeTicker();
  }

  /** 顶栏「更新失败 · 重试」：只在失败时重新检查并下载，不受下载失败退避限制。 */
  public retry(): Promise<AndroidApkCheckOutcome> {
    if (this.state.state !== "failed" || this.inFlight) {
      return this.inFlight ?? Promise.resolve("fresh");
    }
    return this.runExclusive(() => this.checkOnce(true));
  }

  /**
   * 强制安装卡片上的「推迟」：只在强制生效且还有次数时有用，返回是否推迟成功。
   * 推迟期间照常收银，到点后重新关闭新交易门禁。
   */
  public postpone(): boolean {
    const enforcement = this.enforcement;
    const state = this.state;
    if (
      enforcement.state !== "enforced" ||
      enforcement.postponesLeft <= 0 ||
      state.state !== "ready"
    ) {
      return false;
    }
    const key = state.target.key;
    const used = this.postponement?.key === key ? this.postponement.count : 0;
    const now = this.now();
    this.postponement = Object.freeze({
      key,
      count: used + 1,
      at: now,
      until: now + this.postponeIntervalMs,
    });
    this.updateEnforcement();
    return true;
  }

  public async install(): Promise<AndroidApkInstallResult> {
    const native = this.options.native;
    const prepared = this.prepared;
    if (
      !native ||
      !prepared ||
      this.state.state !== "ready" ||
      this.state.target.key !== prepared.target.key
    ) {
      return Object.freeze({ action: "unavailable" });
    }
    return this.options.transition.runTransition(async () => {
      // 租约内再核验一次：有未完成交易 / 支付恢复时绝不把 App 交给系统安装器（安装会结束当前进程）。
      let decision: AppUpdateRestartDecision;
      try {
        decision = decideAppUpdateRestart(
          await this.options.getSafetySnapshot(),
        );
      } catch {
        decision = Object.freeze({
          canRestart: false,
          reason: "invalid-safety-snapshot",
        });
      }
      if (!decision.canRestart) {
        return Object.freeze({ action: "blocked", reason: decision.reason });
      }
      let permission: string;
      try {
        permission = await native.getInstallPermissionStatus();
      } catch {
        permission = "denied";
      }
      if (permission !== "granted") {
        try {
          await native.openInstallPermissionSettings();
        } catch {
          // 打不开设置页时界面仍提示去系统设置里手动打开。
        }
        return Object.freeze({ action: "permission-required" });
      }
      try {
        const result = await native.installVerifiedApk(prepared.request);
        if (
          result?.launched !== true ||
          result.packageName !== prepared.request.expectedPackageName ||
          result.versionCode !== prepared.request.expectedVersionCode
        ) {
          throw new Error("Android installer returned a mismatched identity.");
        }
        return Object.freeze({ action: "launched" });
      } catch {
        // 安装前原生复验失败（文件被清理 / 损坏）：删掉坏包，等下一次检查重新下载。
        await bestEffortRemove(native, prepared.request.fileUri);
        this.prepared = null;
        this.setState(Object.freeze({ state: "failed", target: prepared.target }));
        return Object.freeze({ action: "failed" });
      }
    });
  }

  private runExclusive(
    operation: () => Promise<AndroidApkCheckOutcome>,
  ): Promise<AndroidApkCheckOutcome> {
    const running = operation().finally(() => {
      if (this.inFlight === running) this.inFlight = null;
    });
    this.inFlight = running;
    return running;
  }

  private async checkOnce(manual: boolean): Promise<AndroidApkCheckOutcome> {
    const native = this.options.native;
    if (!native) return "unavailable";
    let target: AndroidApkUpdateTarget | null;
    try {
      target = normalizeAndroidLatestBuild(
        await this.options.fetchLatest(),
        this.trustedOrigins,
      );
    } catch {
      // 版本中心暂时不可达：保留当前状态（已下载好的包照样可装、失败仍显示可重试），下次再查。
      return "unreachable";
    }
    let identity: InstalledApkIdentity;
    try {
      identity = await native.getInstalledIdentity();
    } catch {
      return "unreachable";
    }
    this.lastCheckedAt = this.now();
    this.installedVersionCode =
      Number.isSafeInteger(identity.versionCode) && identity.versionCode > 0
        ? identity.versionCode
        : null;
    if (this.installedVersionCode !== null) {
      await this.refreshRequirement(this.installedVersionCode);
    }
    if (
      target !== null &&
      identity.signingCertificateSha256 &&
      identity.packageName &&
      target.versionCode <= identity.versionCode
    ) {
      // 本机已装到（或高于）这个包：多半是刚通过 App 内更新装上的，删掉留在下载目录里的安装包。
      await bestEffortRemoveTargetFile(native, target);
    }
    if (
      target === null ||
      target.versionCode <= identity.versionCode ||
      !identity.signingCertificateSha256 ||
      !identity.packageName
    ) {
      // 没有更高版本、包已撤回，或本机签名读不出（无法证明同一签名）：不自动更新。
      this.prepared = null;
      this.downloadFailure = null;
      this.setState(IDLE);
      return "checked";
    }
    if (
      this.prepared?.target.key === target.key &&
      this.state.state === "ready"
    ) {
      // 包已就绪：只需按最新判定重算强制状态（例如后台刚开启强制更新）。
      this.updateEnforcement();
      return "checked";
    }
    const failure = this.downloadFailure;
    if (
      !manual &&
      failure?.key === target.key &&
      this.now() < failure.retryAt
    ) {
      // 退避期内不自动重下，顶栏保持「更新失败 · 重试」，店员可随时手动重试。
      if (this.state.state !== "failed" || this.state.target.key !== target.key) {
        this.setState(Object.freeze({ state: "failed", target }));
      } else {
        this.updateEnforcement();
      }
      return "checked";
    }
    await this.prepare(native, target, identity);
    return "checked";
  }

  private async refreshRequirement(installedVersionCode: number): Promise<void> {
    const fetchRequirement = this.options.fetchRequirement;
    if (!fetchRequirement) return;
    try {
      this.requirement = normalizeAndroidApkRequirement(
        await fetchRequirement(installedVersionCode),
      );
    } catch {
      // 读不到判定：沿用上次结果（冷启动时为不强制），不因网络抖动放开或收紧。
    }
  }

  private async prepare(
    native: AndroidApkInstallerNativePort,
    target: AndroidApkUpdateTarget,
    identity: InstalledApkIdentity,
  ): Promise<void> {
    const previous = this.prepared;
    this.prepared = null;
    if (previous && previous.target.key !== target.key) {
      // 版本中心换了新包：旧包不会再装，先删掉，免得每个约 186 MB 的安装包越积越多。
      await bestEffortRemove(native, previous.request.fileUri);
    }
    let directory: string;
    try {
      directory = await native.getDownloadDirectory();
    } catch {
      this.recordDownloadFailure(target);
      this.setState(Object.freeze({ state: "failed", target }));
      return;
    }
    const fileUri = apkFileUri(directory, target);
    const request: InstallVerifiedApkRequest = Object.freeze({
      fileUri,
      expectedSha256Hex: target.sha256,
      expectedPackageName: identity.packageName,
      expectedVersionCode: target.versionCode,
      expectedVersionName: target.versionName,
      // 版本中心不下发签名指纹：以本机已装 HB POS 的签名为准，只装同一证书签出的包。
      expectedSigningCertificateSha256: identity.signingCertificateSha256!,
    });
    try {
      // 上次已下载好（例如下完后 App 被重开）：原生复验通过就直接可装，不重复下 186 MB。
      await native.verifyDownloadedApk(request);
      this.prepared = Object.freeze({ target, request });
      this.downloadFailure = null;
      this.setState(Object.freeze({ state: "ready", target }));
      return;
    } catch {
      // 文件不存在或已失效才重新下载；下载器会原子覆盖同名目标。
    }
    this.setState(
      Object.freeze({ state: "downloading", target, bytesWritten: null }),
    );
    let lastPercent = -1;
    let subscription: Readonly<{ remove(): void }> | null = null;
    try {
      subscription =
        native.addListener?.("onDownloadProgress", (event) => {
          if (event?.destinationFileUri !== fileUri) return;
          const written = Number(event.bytesWritten);
          if (!Number.isFinite(written)) return;
          const clamped = Math.min(Math.max(written, 0), target.sizeBytes);
          const percent = Math.floor((clamped * 100) / target.sizeBytes);
          // 原生已按 200ms 节流，这里再按整数百分比兜一层，一次下载最多约 101 次界面更新。
          if (percent <= lastPercent) return;
          lastPercent = percent;
          this.setState(
            Object.freeze({ state: "downloading", target, bytesWritten: clamped }),
          );
        }) ?? null;
    } catch {
      // 旧原生包没有进度事件：保持不确定状态，不伪造百分比。
    }
    try {
      const downloaded = await native.downloadApk({
        url: target.downloadUrl,
        destinationFileUri: fileUri,
        expectedSizeBytes: target.sizeBytes,
        trustedOrigins: Object.freeze([...this.trustedOrigins]),
      });
      if (
        downloaded?.fileUri !== fileUri ||
        downloaded.sizeBytes !== target.sizeBytes
      ) {
        throw new Error("Downloaded APK identity does not match the target.");
      }
      await native.verifyDownloadedApk(request);
      this.prepared = Object.freeze({ target, request });
      this.downloadFailure = null;
      this.setState(Object.freeze({ state: "ready", target }));
    } catch {
      await bestEffortRemove(native, fileUri);
      this.recordDownloadFailure(target);
      this.setState(Object.freeze({ state: "failed", target }));
    } finally {
      try {
        subscription?.remove();
      } catch {
        // 取消订阅失败只会多收几次无人处理的进度事件。
      }
    }
  }

  /** 同一目标连续失败时退避加倍（30 → 60 → 120 分钟封顶）；换了目标重新计数。 */
  private recordDownloadFailure(target: AndroidApkUpdateTarget): void {
    const count =
      this.downloadFailure?.key === target.key
        ? this.downloadFailure.count + 1
        : 1;
    const delay = Math.min(
      DOWNLOAD_RETRY_BASE_MS * 2 ** (count - 1),
      DOWNLOAD_RETRY_MAX_MS,
    );
    this.downloadFailure = Object.freeze({
      key: target.key,
      count,
      retryAt: this.now() + delay,
    });
  }

  private computeEnforcement(): AndroidApkEnforcement {
    const requirement = this.requirement;
    const installed = this.installedVersionCode;
    if (
      requirement.state !== "required" ||
      installed === null ||
      installed >= requirement.minimumVersionCode
    ) {
      return NOT_ENFORCED;
    }
    const state = this.state;
    if (
      state.state === "idle" ||
      state.target.versionCode < requirement.minimumVersionCode
    ) {
      // 没有能满足最低构建号的可装包：宁可放行，也不把收银锁死在一个装不上的版本前。
      return NOT_ENFORCED;
    }
    if (state.state !== "ready") return ENFORCEMENT_PENDING;
    const record =
      this.postponement?.key === state.target.key ? this.postponement : null;
    const postponesLeft = Math.max(
      0,
      this.postponeMaxCount - (record?.count ?? 0),
    );
    const now = this.now();
    // 时钟回拨到推迟之前时视为推迟已结束，避免回拨后长期不封门。
    if (record && now >= record.at && now < record.until) {
      return Object.freeze({
        state: "postponed",
        until: record.until,
        postponesLeft,
      });
    }
    return Object.freeze({ state: "enforced", postponesLeft });
  }

  /** 重算强制状态并维护推迟计时；返回是否有变化。 */
  private recalculateEnforcement(): boolean {
    const next = this.computeEnforcement();
    const changed = !sameEnforcement(this.enforcement, next);
    if (changed) this.enforcement = next;
    if (this.enforcement.state === "postponed") {
      this.startPostponeTicker();
    } else {
      this.stopPostponeTicker();
    }
    return changed;
  }

  private updateEnforcement(): void {
    if (this.recalculateEnforcement()) this.emit();
  }

  private startPostponeTicker(): void {
    if (this.postponeTicker !== null || this.stopped) return;
    const setTimer =
      this.options.setInterval ??
      ((callback: () => void, delayMs: number) => setInterval(callback, delayMs));
    this.postponeTicker = setTimer(() => {
      this.updateEnforcement();
    }, POSTPONE_TICK_MS);
  }

  private stopPostponeTicker(): void {
    if (this.postponeTicker === null) return;
    const clearTimer =
      this.options.clearInterval ??
      ((handle: unknown) =>
        clearInterval(handle as ReturnType<typeof setInterval>));
    clearTimer(this.postponeTicker);
    this.postponeTicker = null;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private setState(next: AndroidApkUpdateState): void {
    this.state = next;
    this.recalculateEnforcement();
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) this.notify(listener);
  }

  private notify(listener: AndroidApkUpdateListener): void {
    try {
      listener(this.state);
    } catch {
      // 界面订阅故障不能影响下载与安装。
    }
  }
}

/**
 * 校验主 API 匿名接口 app-updates/pos-ipad-android 的返回；任何一项不合格都按「不强制」处理：
 * 只有 state = required 且最低构建号是合法正整数时才算强制。
 */
export function normalizeAndroidApkRequirement(
  envelope: unknown,
): AndroidApkRequirement {
  if (!isRecord(envelope) || envelope.success !== true) return NO_REQUIREMENT;
  const data = envelope.data;
  if (!isRecord(data) || data.state !== "required") return NO_REQUIREMENT;
  const minimumVersionCode = positiveInteger(data.minimumSupportedBuildNumber);
  if (minimumVersionCode === null || minimumVersionCode > MAX_VERSION_CODE) {
    return NO_REQUIREMENT;
  }
  const releaseMessage = text(data.releaseMessage);
  return Object.freeze({
    state: "required",
    minimumVersionCode,
    policyVersion: text(data.policyVersion) ?? "unknown",
    releaseMessage:
      releaseMessage !== null && releaseMessage.length <= 1_000
        ? releaseMessage
        : null,
  });
}

function sameEnforcement(
  left: AndroidApkEnforcement,
  right: AndroidApkEnforcement,
): boolean {
  if (left.state !== right.state) return false;
  if (left.state === "enforced" && right.state === "enforced") {
    return left.postponesLeft === right.postponesLeft;
  }
  if (left.state === "postponed" && right.state === "postponed") {
    return (
      left.until === right.until && left.postponesLeft === right.postponesLeft
    );
  }
  return true;
}

function apkFileUri(directory: string, target: AndroidApkUpdateTarget): string {
  return `${directory.replace(/\/+$/u, "")}/hb-pos-ipad-${target.versionCode}-${target.sha256.slice(0, 16)}.apk`;
}

async function bestEffortRemoveTargetFile(
  native: AndroidApkInstallerNativePort,
  target: AndroidApkUpdateTarget,
): Promise<void> {
  let directory: string;
  try {
    directory = await native.getDownloadDirectory();
  } catch {
    return;
  }
  await bestEffortRemove(native, apkFileUri(directory, target));
}

/**
 * 校验版本中心匿名接口 android-latest 的返回；任何一项不合格都当作「暂无可用更新」（返回 null）：
 * 只认已镜像到可信 COS 的 HTTPS 地址、64 位 SHA-256、合理大小与正整数 versionCode。
 * 构建刚登记、COS 镜像还没完成时也会落到 null，等下一次检查再下载。
 */
export function normalizeAndroidLatestBuild(
  envelope: unknown,
  trustedOrigins: ReadonlySet<string>,
): AndroidApkUpdateTarget | null {
  if (!isRecord(envelope) || envelope.success !== true) return null;
  const data = envelope.data;
  if (!isRecord(data)) return null;
  const versionName = text(data.appVersion);
  const versionCode = positiveInteger(data.appBuildVersion);
  const sha256 = text(data.artifactSha256)?.toLowerCase() ?? null;
  const sizeBytes = positiveInteger(data.artifactSize);
  const downloadUrl = text(data.cosArtifactUrl);
  if (
    versionName === null ||
    !/^\d+(?:\.\d+){0,3}$/u.test(versionName) ||
    versionCode === null ||
    versionCode > MAX_VERSION_CODE ||
    sha256 === null ||
    !/^[0-9a-f]{64}$/u.test(sha256) ||
    sizeBytes === null ||
    sizeBytes > MAX_APK_SIZE_BYTES ||
    downloadUrl === null
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !trustedOrigins.has(parsed.origin)
  ) {
    return null;
  }
  return Object.freeze({
    key: `${versionCode}:${sha256}`,
    versionName,
    versionCode,
    sha256,
    sizeBytes,
    downloadUrl: parsed.toString(),
  });
}

function requiredHttpsOrigin(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:") {
    throw new TypeError("Trusted APK origin must use HTTPS.");
  }
  return parsed.origin;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 2_048 ? trimmed : null;
}

function positiveInteger(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{1,12}$/u.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function bestEffortRemove(
  native: AndroidApkInstallerNativePort,
  fileUri: string,
): Promise<void> {
  try {
    await native.removeDownloadedApk(fileUri);
  } catch {
    // 清理失败不影响结果；下次下载会原子覆盖同名文件。
  }
}
