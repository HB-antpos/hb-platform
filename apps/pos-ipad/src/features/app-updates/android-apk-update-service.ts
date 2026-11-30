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

export type AndroidApkUpdateCheckReason = "startup" | "foreground" | "network";

export type AndroidApkUpdateServiceOptions = Readonly<{
  native: AndroidApkInstallerNativePort | null;
  /** 读取版本中心匿名接口 pos-ipad/android-latest 的原始 JSON（ApiResponse 包络）。 */
  fetchLatest(): Promise<unknown>;
  /** 允许的 APK 下载 origin（只认腾讯 COS 镜像）。 */
  trustedDownloadOrigins: readonly string[];
  transition: Readonly<{
    runTransition<T>(operation: () => Promise<T>): Promise<T>;
  }>;
  getSafetySnapshot():
    | AppUpdateRestartSafetySnapshot
    | Promise<AppUpdateRestartSafetySnapshot>;
  now?: () => number;
  /** 回到前台 / 联网时的最短检查间隔；启动与失败重试不受限。默认 30 分钟。 */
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

const IDLE: AndroidApkUpdateState = Object.freeze({ state: "idle" });
const DEFAULT_MINIMUM_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** 与原生下载器上限一致；安卓平板正式包约 186 MB。 */
const MAX_APK_SIZE_BYTES = 512 * 1024 * 1024;
const MAX_VERSION_CODE = 2_100_000_000;

/**
 * 安卓平板 APK 自更新：发现版本中心有更高 versionCode 的正式包就在后台下载（原生下载、离开 Expo 共享队列，
 * 不卡收银），下完由原生层校验 SHA-256、包名、版本与「和本机同一签名」后进入 ready，等店员点「安装」。
 * 安装时在更新租约里核验交易安全，通过才交给系统安装器；系统安装器仍会让店员再确认一次。
 */
export class AndroidApkUpdateService {
  private state: AndroidApkUpdateState = IDLE;
  private prepared: Readonly<{
    target: AndroidApkUpdateTarget;
    request: InstallVerifiedApkRequest;
  }> | null = null;
  private inFlight: Promise<void> | null = null;
  private lastCheckedAt: number | null = null;
  private readonly listeners = new Set<AndroidApkUpdateListener>();
  private readonly trustedOrigins: ReadonlySet<string>;

  public constructor(private readonly options: AndroidApkUpdateServiceOptions) {
    this.trustedOrigins = new Set(
      options.trustedDownloadOrigins.map(requiredHttpsOrigin),
    );
  }

  /** 本机原生包是否带 HBAppInstaller（iPad 与更早的安卓包为 false）。 */
  public isAvailable(): boolean {
    return this.options.native !== null;
  }

  public getState(): AndroidApkUpdateState {
    return this.state;
  }

  public subscribe(listener: AndroidApkUpdateListener): () => void {
    this.listeners.add(listener);
    this.notify(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public check(reason: AndroidApkUpdateCheckReason): Promise<void> {
    if (!this.options.native) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    const now = this.now();
    const interval =
      this.options.minimumCheckIntervalMs ?? DEFAULT_MINIMUM_CHECK_INTERVAL_MS;
    if (
      reason !== "startup" &&
      this.state.state !== "failed" &&
      this.lastCheckedAt !== null &&
      now - this.lastCheckedAt < interval
    ) {
      return Promise.resolve();
    }
    return this.runExclusive(() => this.checkOnce());
  }

  /**
   * 自动检查节奏：启动后延迟 startupDelayMs 首检（避开开机目录同步与登录抢带宽），之后每次回到前台再查
   * （按 minimumCheckIntervalMs 节流）。返回停止函数，运行时关闭时调用。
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
      try {
        unsubscribe();
      } catch {
        // 退订失败时 stopped 标记仍会挡住后续检查。
      }
    };
  }

  /** 顶栏「更新失败 · 重试」：只在失败时重新检查并下载。 */
  public retry(): Promise<void> {
    if (this.state.state !== "failed" || this.inFlight) {
      return this.inFlight ?? Promise.resolve();
    }
    return this.runExclusive(() => this.checkOnce());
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

  private runExclusive(operation: () => Promise<void>): Promise<void> {
    const running = operation().finally(() => {
      if (this.inFlight === running) this.inFlight = null;
    });
    this.inFlight = running;
    return running;
  }

  private async checkOnce(): Promise<void> {
    const native = this.options.native;
    if (!native) return;
    this.lastCheckedAt = this.now();
    let target: AndroidApkUpdateTarget | null;
    try {
      target = normalizeAndroidLatestBuild(
        await this.options.fetchLatest(),
        this.trustedOrigins,
      );
    } catch {
      // 版本中心暂时不可达：保留当前状态（已下载好的包照样可装、失败仍显示可重试），下次再查。
      return;
    }
    let identity: InstalledApkIdentity;
    try {
      identity = await native.getInstalledIdentity();
    } catch {
      return;
    }
    if (
      target === null ||
      target.versionCode <= identity.versionCode ||
      !identity.signingCertificateSha256 ||
      !identity.packageName
    ) {
      // 没有更高版本、包已撤回，或本机签名读不出（无法证明同一签名）：不自动更新。
      this.prepared = null;
      this.setState(IDLE);
      return;
    }
    if (
      this.prepared?.target.key === target.key &&
      this.state.state === "ready"
    ) {
      return;
    }
    await this.prepare(native, target, identity);
  }

  private async prepare(
    native: AndroidApkInstallerNativePort,
    target: AndroidApkUpdateTarget,
    identity: InstalledApkIdentity,
  ): Promise<void> {
    this.prepared = null;
    let directory: string;
    try {
      directory = await native.getDownloadDirectory();
    } catch {
      this.setState(Object.freeze({ state: "failed", target }));
      return;
    }
    const fileUri = `${directory.replace(/\/+$/u, "")}/hb-pos-ipad-${target.versionCode}-${target.sha256.slice(0, 16)}.apk`;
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
      this.setState(Object.freeze({ state: "ready", target }));
    } catch {
      await bestEffortRemove(native, fileUri);
      this.setState(Object.freeze({ state: "failed", target }));
    } finally {
      try {
        subscription?.remove();
      } catch {
        // 取消订阅失败只会多收几次无人处理的进度事件。
      }
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private setState(next: AndroidApkUpdateState): void {
    this.state = next;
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
