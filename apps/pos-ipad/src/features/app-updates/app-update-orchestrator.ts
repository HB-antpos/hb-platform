import {
  DEFAULT_POSTPONE_INTERVAL_MS,
  DEFAULT_POSTPONE_MAX_COUNT,
  POSTPONE_TICK_MS,
} from "./android-apk-update-service";
import {
  decideAppUpdateRestart,
  type AppUpdateRefreshReason,
  type AppUpdateRestartDecision,
  type AppUpdateRestartSafetySnapshot,
} from "./app-update-coordinator";
import type {
  ExpoOtaBeforeDownloadDecision,
  ExpoOtaUpdateApplyResult,
} from "./expo-ota-update-port";

import type {
  NewTransactionGate,
  PosIpadUpdatePolicy,
} from "@/core/contracts/app-updates";
import {
  otaPolicyUpdateId,
  type PosIpadOtaUpdatePolicy,
} from "@/core/contracts/ota-app-updates";

export type AppUpdatePresentation = Readonly<{
  key: string;
  kind: "none" | "native" | "ota";
  /** 当前实际生效的要求：强制 OTA 在推迟期内、或下载失败放行期间按 optional 处理（key 不变）。 */
  requirement: "optional" | "required" | null;
  phase:
    | "unchecked"
    | "hidden"
    | "prompt"
    | "waiting-for-safe"
    | "blocking"
    // OTA 已下载并核验，等店员关闭并重新打开 App 由冷启动加载（不在进程内 reload）。
    | "restart-pending";
  blocking: boolean;
  releaseMessage: string | null;
  appStoreUrl: string | null;
  /** 还能推迟几次；只有正在强制的 OTA 才有值。 */
  postponesLeft?: number;
}>;

export type AppUpdateActionResult =
  | Readonly<{ action: "none"; reason: "unchecked" | "no-update" }>
  | Readonly<{
      action: "blocked";
      reason:
        | Exclude<
            AppUpdateRestartDecision,
            { canRestart: true }
          >["reason"]
        | "selection-changed";
    }>
  | Readonly<{ action: "open-app-store"; url: string }>
  | Readonly<{ action: "ota"; result: ExpoOtaUpdateApplyResult }>;

/**
 * 安卓平板 OTA 后台下载状态。高频进度走这条独立通道，不触发门禁与展示重算。
 * percent 为 null 表示进度未知（原生还没上报），界面保持不确定状态，不伪造百分比。
 */
export type AppUpdateBackgroundDownload =
  | Readonly<{ state: "idle" }>
  | Readonly<{ state: "downloading"; key: string; percent: number | null }>
  | Readonly<{ state: "failed"; key: string }>;

const DEFAULT_RELOAD_WATCHDOG_MS = 30_000;

const IDLE_BACKGROUND_DOWNLOAD: AppUpdateBackgroundDownload = Object.freeze({
  state: "idle",
});

/** 「立即重启」的结果；成功时进程会被替换，Promise 不再返回。 */
export type AppUpdateRestartActionResult = Readonly<{
  action: "blocked";
  reason:
    | Exclude<AppUpdateRestartDecision, { canRestart: true }>["reason"]
    | "selection-changed"
    | "not-downloaded";
}>;

/**
 * 定时后台检查的结果：fresh = 距上次成功拿到远端策略不足最短间隔，本轮跳过；
 * refreshed = 原生与 OTA 策略都已从远端刷新；stale = 有一边没连上（沿用内存 / 缓存），调度器据此快速重试。
 */
export type AppUpdateTimerRefreshResult = "fresh" | "refreshed" | "stale";

/**
 * 这几种情况要人工恢复付款 / 退货才能解除，期间更新根本装不上：强制 OTA 先不停新单，
 * 免得「既不能更新、又不能卖」。打印、上传、写库这类几秒就过的忙碌不在内，否则连续收银时永远停不下来。
 */
const UPDATE_IMPOSSIBLE_REASONS: ReadonlySet<
  AppUpdateRestartDecision["reason"]
> = new Set<AppUpdateRestartDecision["reason"]>([
  "unresolved-payment",
  "recovery-required",
  "invalid-safety-snapshot",
]);

/** 定时器节拍抖动容差：略早于目标间隔的唤醒也视为到期（与 background-polling 一致）。 */
const TIMER_REFRESH_TOLERANCE_MS = 1_000;

type NativeUpdateCoordinatorPort = Readonly<{
  getPolicy(): PosIpadUpdatePolicy | null;
  getGate(): NewTransactionGate;
  subscribe(listener: (gate: NewTransactionGate) => void): () => void;
  refreshOnStartup(): Promise<unknown>;
  refreshOnForeground(): Promise<unknown>;
  refreshOnNetworkAvailable(): Promise<unknown>;
  /** 定时检查入口；旧组合没有时按回到前台刷新处理。 */
  refreshOnTimer?(): Promise<unknown>;
}>;

type OtaUpdateCoordinatorPort = Readonly<{
  getPolicy(): PosIpadOtaUpdatePolicy | null;
  subscribe(
    listener: (policy: PosIpadOtaUpdatePolicy | null) => void,
  ): () => void;
  refreshOnStartup(): Promise<unknown>;
  refreshOnForeground(): Promise<unknown>;
  refreshOnNetworkAvailable(): Promise<unknown>;
  refreshOnTimer?(): Promise<unknown>;
  apply(
    policy: PosIpadOtaUpdatePolicy,
    beforeDownload: () =>
      | ExpoOtaBeforeDownloadDecision
      | Promise<ExpoOtaBeforeDownloadDecision>,
  ): Promise<ExpoOtaUpdateApplyResult>;
}>;

export type AppUpdateOrchestratorOptions = Readonly<{
  installedVersion: string;
  native: NativeUpdateCoordinatorPort;
  ota: OtaUpdateCoordinatorPort;
  safety: Readonly<{
    getSafetySnapshot():
      | AppUpdateRestartSafetySnapshot
      | Promise<AppUpdateRestartSafetySnapshot>;
  }>;
  transition: Readonly<{
    isTransitionActive(): boolean;
    subscribe(listener: () => void): () => void;
    runTransition<T>(operation: () => Promise<T>): Promise<T>;
  }>;
  appStore: Readonly<{
    open(url: string): Promise<void>;
  }>;
  /**
   * App 内重启（Updates.reloadAsync）。只有原生包带了 reload 修复补丁时 isAvailable 才为 true；
   * 不传或不可用时，已下载的 OTA 只能靠店员上滑关闭后重开生效。
   */
  restart?: Readonly<{
    isAvailable(): boolean;
    reload(): Promise<void>;
  }>;
  /**
   * reload 之后（或 reload 一直不返回）超过这个时长进程仍未被替换，就判定重启失败、释放租约重新开门。
   * 默认 30 秒；只为测试可调。
   */
  reloadWatchdogMs?: number;
  /**
   * 安卓平板专用：发现 OTA 就在后台自动下载。下载不进更新租约、不封新交易、也不要求当前无交易，
   * 只有「立即重启」才在租约里核验交易安全。下载完成后即使不重启，下次冷启动也会生效。
   * 不传 = iPad 现有行为：店员点「安装更新」才在租约内、确认无交易后下载。
   */
  backgroundDownload?: Readonly<{
    /** 订阅原生下载进度（0–1）；返回取消订阅。不传则界面只显示不确定状态。 */
    subscribeProgress?(listener: (fraction: number) => void): () => void;
  }>;
  /**
   * 安卓平板「强制安装新 APK」：低于后台最低支持构建号、且新安装包已下载核验好时为 true，
   * 此时关闭新交易门禁（当前交易照常收完），由 APK 提示卡在交易结束后弹出必须安装的卡片。
   * iPad 与没有安装器模块的安卓包不传。
   */
  apkRequirement?: Readonly<{
    isInstallEnforced(): boolean;
    subscribe(listener: () => void): () => void;
  }>;
  /** 强制 OTA「推迟」的间隔与次数（默认 30 分钟、最多 3 次，与强制安装 APK 一致）。 */
  postpone?: Readonly<{ intervalMs?: number; maxCount?: number }>;
  /** 只为测试注入时钟与推迟计时。 */
  now?: () => number;
  setInterval?: (callback: () => void, delayMs: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}>;

type GateListener = (gate: NewTransactionGate) => void;
type PresentationListener = (presentation: AppUpdatePresentation) => void;
type BackgroundDownloadListener = (
  download: AppUpdateBackgroundDownload,
) => void;

/**
 * 原生与 OTA 各自刷新、缓存和失败回退；这里只合并交易准入与用户展示优先级。
 * required 在已有交易未安全前仅阻止下一单，安全后才升级为全局阻断门（OTA 已下载好也一样要等）。
 * 强制 OTA 可推迟有限次数；下载失败、或本机要先恢复付款 / 退货而更新不了时，先放行收银。
 */
export class AppUpdateOrchestrator {
  private presentation: AppUpdatePresentation;
  private gate: NewTransactionGate;
  private safeSelectionKey: string | null = null;
  private safeForCompletion: boolean | null = null;
  /** 当前强制目标最近一次安全核验没通过的原因。 */
  private unsafeReason: AppUpdateRestartDecision["reason"] = null;
  /** 下载失败、先放行收银的强制 OTA 目标；直到下载成功（iPad 为下次连上后台）才重新强制。 */
  private failedOtaKey: string | null = null;
  /** 强制 OTA 的推迟记录（按目标区分，只在本进程内有效，与强制安装 APK 一致）。 */
  private otaPostponement: Readonly<{
    key: string;
    count: number;
    at: number;
    until: number;
  }> | null = null;
  private postponeTicker: unknown = null;
  /** 本进程已下载完成的 OTA 展示 key；同一目标不再重复安装，只提示重开。 */
  private downloadedOtaKey: string | null = null;
  private safetyInFlight: Promise<AppUpdatePresentation> | null = null;
  private refreshInFlight: Promise<AppUpdatePresentation> | null = null;
  private backgroundDownload: AppUpdateBackgroundDownload =
    IDLE_BACKGROUND_DOWNLOAD;
  private backgroundDownloadInFlight: Promise<void> | null = null;
  /** 最近一次原生与 OTA 策略都从远端刷新成功的时刻；定时检查据此跳过刚查过的轮次。 */
  private lastFreshRefreshAt: number | null = null;
  private readonly gateListeners = new Set<GateListener>();
  private readonly presentationListeners =
    new Set<PresentationListener>();
  private readonly backgroundDownloadListeners =
    new Set<BackgroundDownloadListener>();
  private readonly unsubscribeNative: () => void;
  private readonly unsubscribeOta: () => void;
  private readonly unsubscribeTransition: () => void;
  private readonly unsubscribeApkRequirement: () => void;

  public constructor(private readonly options: AppUpdateOrchestratorOptions) {
    this.presentation = chooseAppUpdatePresentation(
      options.native.getPolicy(),
      options.ota.getPolicy(),
      options.installedVersion,
    );
    this.gate = this.calculateGate();
    this.unsubscribeNative = options.native.subscribe(() => {
      this.recompute();
    });
    this.unsubscribeOta = options.ota.subscribe(() => {
      this.recompute();
    });
    this.unsubscribeTransition = options.transition.subscribe(() => {
      this.recomputeGate();
      for (const listener of this.gateListeners) this.notifyGate(listener);
    });
    // APK 状态（含下载进度）变化很频繁：只在门禁真的变了时才通知收银页。
    this.unsubscribeApkRequirement =
      options.apkRequirement?.subscribe(() => {
        const before = this.gate;
        this.recomputeGate();
        if (this.gate === before) return;
        for (const listener of this.gateListeners) this.notifyGate(listener);
      }) ?? (() => undefined);
  }

  public getPolicy(): PosIpadUpdatePolicy | null {
    return this.options.native.getPolicy();
  }

  public getOtaPolicy(): PosIpadOtaUpdatePolicy | null {
    return this.options.ota.getPolicy();
  }

  public getPresentation(): AppUpdatePresentation {
    return this.presentation;
  }

  public getGate(): NewTransactionGate {
    return this.gate;
  }

  private calculateGate(): NewTransactionGate {
    const nativeGate = this.options.native.getGate();
    if (this.options.transition.isTransitionActive()) {
      return requiredGate(
        this.presentation.kind === "ota"
          ? "ota-update"
          : "force-update",
      );
    }
    if (this.isApkInstallEnforced()) {
      // 强制安装 APK：新安装包已就绪，不再开新单；当前交易照常收完后由 APK 卡片要求安装。
      return requiredGate("force-update");
    }
    if (
      this.presentation.requirement === "required" &&
      this.presentation.kind === "native"
    ) {
      return requiredGate("force-update");
    }
    if (
      this.presentation.requirement === "required" &&
      this.presentation.kind === "ota" &&
      !UPDATE_IMPOSSIBLE_REASONS.has(this.unsafeReason)
    ) {
      return requiredGate("ota-update");
    }
    if (nativeGate.state === "disabled") {
      return Object.freeze({
        state: nativeGate.state,
        canStartNewTransaction: nativeGate.canStartNewTransaction,
        canContinueRecovery: nativeGate.canContinueRecovery,
      });
    }
    if (
      nativeGate.state === "unchecked" ||
      this.options.ota.getPolicy() === null
    ) {
      return Object.freeze({
        state: "unchecked",
        canStartNewTransaction: true,
        canContinueRecovery: true,
      });
    }
    return Object.freeze({
      state: nativeGate.state,
      canStartNewTransaction: nativeGate.canStartNewTransaction,
      canContinueRecovery: nativeGate.canContinueRecovery,
    });
  }

  public subscribe(listener: GateListener): () => void {
    this.gateListeners.add(listener);
    this.notifyGate(listener);
    return () => {
      this.gateListeners.delete(listener);
    };
  }

  public subscribePresentation(
    listener: PresentationListener,
  ): () => void {
    this.presentationListeners.add(listener);
    this.notifyPresentation(listener);
    return () => {
      this.presentationListeners.delete(listener);
    };
  }

  /** 是否启用了安卓平板的 OTA 后台下载（iPad 恒为 false，界面据此决定是否显示顶栏更新胶囊）。 */
  public isBackgroundDownloadEnabled(): boolean {
    return this.options.backgroundDownload !== undefined;
  }

  public getBackgroundDownload(): AppUpdateBackgroundDownload {
    return this.backgroundDownload;
  }

  public subscribeBackgroundDownload(
    listener: BackgroundDownloadListener,
  ): () => void {
    this.backgroundDownloadListeners.add(listener);
    this.notifyBackgroundDownload(listener);
    return () => {
      this.backgroundDownloadListeners.delete(listener);
    };
  }

  /** 顶栏「更新失败 · 重试」：只重试当前目标；成功、进行中或目标已变时什么都不做。 */
  public retryBackgroundDownload(): void {
    if (this.backgroundDownload.state !== "failed") return;
    this.setBackgroundDownload(IDLE_BACKGROUND_DOWNLOAD);
    this.startBackgroundDownloadIfNeeded();
  }

  /**
   * 只读一次交易安全判定（不进租约、不改任何状态），供界面决定「交易结束后再弹提示卡」。
   * 读失败按不安全处理。
   */
  public readApplySafety(): Promise<AppUpdateRestartDecision> {
    return this.readSafetyDecision();
  }

  public refreshOnStartup(): Promise<AppUpdatePresentation> {
    return this.refresh("startup");
  }

  public refreshOnForeground(): Promise<AppUpdatePresentation> {
    return this.refresh("foreground");
  }

  public refreshOnNetworkAvailable(): Promise<AppUpdatePresentation> {
    return this.refresh("network");
  }

  /**
   * 运行期间的定时后台检查：距上次成功刷新（不论启动、回前台、联网还是定时触发）不足
   * minimumIntervalMs 就跳过，避免回前台刚查完定时器又查一遍。
   * 与其他触发共用单飞；返回 stale 表示有一边没连上，调度器会改用快速重试。
   */
  public async refreshOnTimer(
    minimumIntervalMs: number,
  ): Promise<AppUpdateTimerRefreshResult> {
    const startedAt = this.now();
    const last = this.lastFreshRefreshAt;
    if (
      last !== null &&
      startedAt >= last &&
      startedAt - last < minimumIntervalMs - TIMER_REFRESH_TOLERANCE_MS
    ) {
      return "fresh";
    }
    await this.refresh("timer");
    const refreshedAt = this.lastFreshRefreshAt;
    return refreshedAt !== null && refreshedAt >= startedAt
      ? "refreshed"
      : "stale";
  }

  public refreshSafety(): Promise<AppUpdatePresentation> {
    if (this.safetyInFlight) return this.safetyInFlight;
    const operation = this.refreshSafetyOnce().finally(() => {
      if (this.safetyInFlight === operation) this.safetyInFlight = null;
    });
    this.safetyInFlight = operation;
    return operation;
  }

  public async performSelectedUpdate(): Promise<AppUpdateActionResult> {
    const selected = this.presentation;
    if (selected.phase === "unchecked") {
      return Object.freeze({ action: "none", reason: "unchecked" });
    }
    if (selected.kind === "none") {
      return Object.freeze({ action: "none", reason: "no-update" });
    }
    if (this.isDownloadedOta(selected)) {
      // 已下载过：再点也只是等重开，不重复设置 channel 覆盖或下载。
      return Object.freeze({
        action: "ota",
        result: Object.freeze({ state: "downloaded", reason: null }),
      });
    }
    const selectedOtaPolicy =
      selected.kind === "ota" ? this.options.ota.getPolicy() : null;
    return this.options.transition.runTransition(async () => {
      const safety = await this.readSafetyDecision();
      if (!this.selectionMatches(selected, selectedOtaPolicy)) {
        return Object.freeze({
          action: "blocked",
          reason: "selection-changed",
        });
      }
      if (!safety.canRestart) {
        return Object.freeze({
          action: "blocked",
          reason: safety.reason,
        });
      }
      if (selected.kind === "native") {
        if (!selected.appStoreUrl) {
          return Object.freeze({
            action: "blocked",
            reason: "restart-unavailable",
          });
        }
        if (!this.selectionMatches(selected, selectedOtaPolicy)) {
          return Object.freeze({
            action: "blocked",
            reason: "selection-changed",
          });
        }
        await this.options.appStore.open(selected.appStoreUrl);
        return Object.freeze({
          action: "open-app-store",
          url: selected.appStoreUrl,
        });
      }
      if (!selectedOtaPolicy || selectedOtaPolicy.state === "none") {
        return Object.freeze({
          action: "blocked",
          reason: "selection-changed",
        });
      }
      let result: ExpoOtaUpdateApplyResult;
      try {
        result = await this.options.ota.apply(
          selectedOtaPolicy,
          async () => {
            if (!this.selectionMatches(selected, selectedOtaPolicy)) {
              return "selection-changed";
            }
            const finalSafety = await this.readSafetyDecision();
            if (!this.selectionMatches(selected, selectedOtaPolicy)) {
              return "selection-changed";
            }
            return finalSafety.canRestart ? true : "restart-unsafe";
          },
        );
      } catch (error) {
        this.noteOtaDownloadFailed(selected.key);
        throw error;
      }
      if (result.state === "downloaded") {
        this.noteOtaDownloaded(selected.key);
        // 租约内刚核验过交易安全，不必再等下一轮核验才显示「请重启」。
        this.safeSelectionKey = selected.key;
        this.safeForCompletion = true;
        this.unsafeReason = null;
        this.recompute();
      } else if (
        result.reason !== "selection-changed" &&
        result.reason !== "restart-unsafe"
      ) {
        this.noteOtaDownloadFailed(selected.key);
      }
      return Object.freeze({ action: "ota", result });
    });
  }

  /**
   * 强制 OTA 卡片上的「30 分钟后再提醒」：只在强制生效、还有次数、且没在安装 / 重启时有用，返回是否推迟成功。
   * 推迟期间照常收银，到点后等当前交易收完再次要求更新。
   */
  public postponeRequiredUpdate(): boolean {
    const selected = this.presentation;
    if (
      selected.kind !== "ota" ||
      selected.requirement !== "required" ||
      this.options.transition.isTransitionActive()
    ) {
      return false;
    }
    if (this.postponesLeft(selected.key) <= 0) return false;
    const now = this.now();
    this.otaPostponement = Object.freeze({
      key: selected.key,
      count: this.postponesUsed(selected.key) + 1,
      at: now,
      until:
        now +
        (this.options.postpone?.intervalMs ?? DEFAULT_POSTPONE_INTERVAL_MS),
    });
    this.recompute();
    return true;
  }

  /** 当前原生包能否在 App 内重启来应用已下载的 OTA（决定提示卡给不给「立即重启」）。 */
  public canRestartInProcess(): boolean {
    try {
      return this.options.restart?.isAvailable() === true;
    } catch {
      return false;
    }
  }

  /**
   * 「立即重启」：只对本进程已下载、仍是当前选择的 OTA 生效。
   * 在更新租约里重新核验交易安全（有未完成交易 / 支付恢复就拒绝），通过后才 reload。
   * reload 成功后旧 JS 不保证立即停止，所以保持 Promise pending、租约一直封门，直到新运行时接管；
   * reload 失败照常抛出，由界面提示改为手动重开。
   */
  public async restartToApplyDownloadedUpdate(): Promise<AppUpdateRestartActionResult> {
    const selected = this.presentation;
    const restart = this.options.restart;
    if (!restart || !this.canRestartInProcess()) {
      return Object.freeze({
        action: "blocked",
        reason: "restart-unavailable",
      });
    }
    if (selected.phase !== "restart-pending") {
      return Object.freeze({
        action: "blocked",
        reason: "not-downloaded",
      });
    }
    return this.options.transition.runTransition(async () => {
      const safety = await this.readSafetyDecision();
      if (!samePresentation(this.presentation, selected)) {
        return Object.freeze({
          action: "blocked",
          reason: "selection-changed",
        });
      }
      if (!safety.canRestart) {
        return Object.freeze({
          action: "blocked",
          reason: safety.reason,
        });
      }
      // reload 成功时进程会被替换，下面的看门狗永远等不到；期间租约保持封门，旧 JS 不会再开新单。
      // 但若 reload 一直不返回、或返回后进程没被替换，不能让新交易门禁永久关闭：
      // 超时就抛错，由 runTransition 的 finally 释放租约，界面提示「重启失败、请手动重开」。
      const watchdogMs =
        this.options.reloadWatchdogMs ?? DEFAULT_RELOAD_WATCHDOG_MS;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, watchdogMs);
        // Node 测试里别让看门狗拖住进程退出；RN 的定时器没有 unref。
        (timer as { unref?: () => void }).unref?.();
        restart.reload().then(
          () => undefined,
          (error: unknown) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
      throw Object.assign(
        new Error("App did not reload after the restart request."),
        { code: "APP_UPDATE_RELOAD_TIMEOUT" },
      );
    });
  }

  /** 保留设置组合现有窄接口；实际动作仍由独立 OTA 状态机执行。 */
  public async restartIfSafe(): Promise<AppUpdateRestartDecision> {
    const action = await this.performSelectedUpdate();
    if (
      action.action === "ota" &&
      action.result.state === "downloaded"
    ) {
      return Object.freeze({ canRestart: true, reason: null });
    }
    if (action.action === "blocked") {
      return Object.freeze({
        canRestart: false,
        reason:
          action.reason === "selection-changed"
            ? "restart-unavailable"
            : action.reason,
      });
    }
    return Object.freeze({
      canRestart: false,
      reason: "restart-unavailable",
    });
  }

  public dispose(): void {
    this.unsubscribeNative();
    this.unsubscribeOta();
    this.unsubscribeTransition();
    this.unsubscribeApkRequirement();
    this.stopPostponeTicker();
    this.gateListeners.clear();
    this.presentationListeners.clear();
    this.backgroundDownloadListeners.clear();
  }

  private refresh(
    reason: AppUpdateRefreshReason,
  ): Promise<AppUpdatePresentation> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const operation = this.refreshOnce(reason).finally(() => {
      if (this.refreshInFlight === operation) this.refreshInFlight = null;
    });
    this.refreshInFlight = operation;
    return operation;
  }

  private async refreshOnce(
    reason: AppUpdateRefreshReason,
  ): Promise<AppUpdatePresentation> {
    const startedAt = this.now();
    const [nativeResult, otaResult] = await Promise.all([
      refreshPort(this.options.native, reason),
      refreshPort(this.options.ota, reason),
    ]);
    if (isFreshRefreshResult(nativeResult) && isFreshRefreshResult(otaResult)) {
      this.lastFreshRefreshAt = startedAt;
    }
    if (!this.options.backgroundDownload && isFreshRefreshResult(otaResult)) {
      // iPad 不会自动重下：既然又连上后台了，就重新要求店员安装；再失败仍会先放行。
      this.failedOtaKey = null;
    }
    this.recompute();
    // 安卓后台下载失败后，启动 / 回到前台 / 网络恢复 / 定时检查时自动再试一次当前目标。
    this.retryBackgroundDownload();
    if (this.presentation.requirement === "required") {
      return this.refreshSafety();
    }
    return this.presentation;
  }

  private async refreshSafetyOnce(): Promise<AppUpdatePresentation> {
    const selected = this.presentation;
    if (selected.requirement !== "required") return selected;
    const decision = await this.readSafetyDecision();
    if (
      this.presentation.key !== selected.key ||
      this.presentation.requirement !== "required"
    ) {
      return this.presentation;
    }
    this.safeSelectionKey = selected.key;
    this.safeForCompletion = decision.canRestart;
    this.unsafeReason = decision.reason;
    this.recompute();
    return this.presentation;
  }

  private isApkInstallEnforced(): boolean {
    try {
      return this.options.apkRequirement?.isInstallEnforced() === true;
    } catch {
      // 读不出强制状态时不封门：强制安装只是督促升级，不能因故障把收银锁死。
      return false;
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private async readSafetyDecision(): Promise<AppUpdateRestartDecision> {
    try {
      return decideAppUpdateRestart(
        await this.options.safety.getSafetySnapshot(),
      );
    } catch {
      return Object.freeze({
        canRestart: false,
        reason: "invalid-safety-snapshot",
      });
    }
  }

  private selectionMatches(
    selected: AppUpdatePresentation,
    selectedOtaPolicy: PosIpadOtaUpdatePolicy | null,
  ): boolean {
    if (!samePresentation(this.presentation, selected)) return false;
    if (selected.kind !== "ota") return true;
    return sameOtaPolicy(
      this.options.ota.getPolicy(),
      selectedOtaPolicy,
    );
  }

  private recompute(): void {
    const next = this.applyOtaEnforcement(
      chooseAppUpdatePresentation(
        this.options.native.getPolicy(),
        this.options.ota.getPolicy(),
        this.options.installedVersion,
      ),
    );
    const required = next.requirement === "required";
    if (next.key !== this.safeSelectionKey || !required) {
      // 推迟 / 放行期间 key 不变，也要清掉旧的「已安全」：到点时店员可能正在收下一单。
      this.safeSelectionKey = null;
      this.safeForCompletion = null;
      this.unsafeReason = null;
    }
    const blocking = required && this.safeForCompletion === true;
    // 已下载的目标保持「请重开」。强制更新必须等当前交易收完才整页阻断：
    // 安卓在后台下载，完成时可能正在收银，直接盖住会让店员既收不完单、又因车里有商品重启不了。
    this.presentation =
      this.isDownloadedOta(next) && (blocking || !required)
        ? Object.freeze({ ...next, phase: "restart-pending", blocking })
        : blocking
          ? Object.freeze({ ...next, phase: "blocking", blocking })
          : next;
    this.recomputeGate();
    for (const listener of this.gateListeners) this.notifyGate(listener);
    for (const listener of this.presentationListeners) {
      this.notifyPresentation(listener);
    }
    this.startBackgroundDownloadIfNeeded();
  }

  /** 强制 OTA 在推迟期内或下载失败后按可选更新处理（门禁随之打开）；否则带上剩余推迟次数。 */
  private applyOtaEnforcement(
    next: AppUpdatePresentation,
  ): AppUpdatePresentation {
    const requiredOta = next.kind === "ota" && next.requirement === "required";
    const postponed = requiredOta && this.isOtaPostponed(next.key);
    if (postponed) this.startPostponeTicker();
    else this.stopPostponeTicker();
    if (!requiredOta) return next;
    if (postponed || this.failedOtaKey === next.key) {
      return Object.freeze({
        ...next,
        requirement: "optional",
        phase: "prompt",
      });
    }
    return Object.freeze({
      ...next,
      postponesLeft: this.postponesLeft(next.key),
    });
  }

  private isOtaPostponed(key: string): boolean {
    const record = this.otaPostponement;
    if (record?.key !== key) return false;
    const now = this.now();
    // 时钟回拨到推迟之前时视为推迟已结束，避免回拨后长期不再要求更新。
    return now >= record.at && now < record.until;
  }

  private postponesUsed(key: string): number {
    return this.otaPostponement?.key === key ? this.otaPostponement.count : 0;
  }

  private postponesLeft(key: string): number {
    const maxCount =
      this.options.postpone?.maxCount ?? DEFAULT_POSTPONE_MAX_COUNT;
    return Math.max(0, maxCount - this.postponesUsed(key));
  }

  private startPostponeTicker(): void {
    if (this.postponeTicker !== null) return;
    const setTimer =
      this.options.setInterval ??
      ((callback: () => void, delayMs: number) =>
        setInterval(callback, delayMs));
    this.postponeTicker = setTimer(() => {
      const record = this.otaPostponement;
      if (!record || !this.isOtaPostponed(record.key)) this.recompute();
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

  private isDownloadedOta(presentation: AppUpdatePresentation): boolean {
    return (
      presentation.kind === "ota" && presentation.key === this.downloadedOtaKey
    );
  }

  private noteOtaDownloaded(key: string): void {
    this.downloadedOtaKey = key;
    if (this.failedOtaKey === key) this.failedOtaKey = null;
  }

  private noteOtaDownloadFailed(key: string): void {
    this.failedOtaKey = key;
    this.recompute();
  }

  /**
   * 安卓平板：当前选中的是尚未下载的 OTA 时，在后台下载它。
   * 同一时刻只跑一个下载；跑完后再看一次当前选择（期间后台改投了新目标就接着下新的）。
   * 刻意不进更新租约：租约会把新交易门禁关掉，下载期间必须能照常收银。
   */
  private startBackgroundDownloadIfNeeded(): void {
    if (!this.options.backgroundDownload) return;
    const selected = this.presentation;
    const current = this.backgroundDownload;
    if (current.state === "failed" && current.key !== selected.key) {
      // 失败的是旧目标（已改投或已撤回）：不再显示「更新失败」。
      this.setBackgroundDownload(IDLE_BACKGROUND_DOWNLOAD);
    }
    if (this.backgroundDownloadInFlight) return;
    if (selected.kind !== "ota" || this.isDownloadedOta(selected)) return;
    if (
      this.backgroundDownload.state === "failed" &&
      this.backgroundDownload.key === selected.key
    ) {
      // 失败后不自动连环重试，等店员点「重试」或下一次启动 / 前台 / 联网刷新。
      return;
    }
    const policy = this.options.ota.getPolicy();
    if (!policy || policy.state === "none") return;
    const operation = this.runBackgroundDownload(selected.key, policy).finally(
      () => {
        if (this.backgroundDownloadInFlight === operation) {
          this.backgroundDownloadInFlight = null;
        }
        this.startBackgroundDownloadIfNeeded();
      },
    );
    this.backgroundDownloadInFlight = operation;
  }

  private async runBackgroundDownload(
    key: string,
    policy: PosIpadOtaUpdatePolicy,
  ): Promise<void> {
    this.setBackgroundDownload(
      Object.freeze({ state: "downloading", key, percent: null }),
    );
    let lastPercent = -1;
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe =
        this.options.backgroundDownload?.subscribeProgress?.((fraction) => {
          if (!Number.isFinite(fraction)) return;
          const percent = Math.min(
            100,
            Math.max(0, Math.floor(fraction * 100)),
          );
          // 只在整数百分比前进时推送，一次下载最多约 101 次界面更新。
          if (percent <= lastPercent) return;
          const download = this.backgroundDownload;
          if (download.state !== "downloading" || download.key !== key) return;
          lastPercent = percent;
          this.setBackgroundDownload(
            Object.freeze({ state: "downloading", key, percent }),
          );
        }) ?? (() => undefined);
    } catch {
      // 进度订阅失败只影响展示，下载照常进行。
    }
    let result: ExpoOtaUpdateApplyResult | null = null;
    try {
      result = await this.options.ota.apply(policy, () =>
        // fetch 前最后确认：仍是同一目标才下载；不核验交易安全（下载不打断收银）。
        this.presentation.key === key &&
        sameOtaPolicy(this.options.ota.getPolicy(), policy)
          ? true
          : "selection-changed",
      );
    } catch {
      result = null;
    } finally {
      try {
        unsubscribe();
      } catch {
        // 取消订阅失败只会多收几次无人处理的进度事件。
      }
    }
    if (result?.state === "downloaded") {
      this.noteOtaDownloaded(key);
      this.setBackgroundDownload(IDLE_BACKGROUND_DOWNLOAD);
      this.recompute();
      return;
    }
    if (result?.state === "rejected" && result.reason === "selection-changed") {
      // 目标在下载前变了：不算失败，finally 里会按新目标重新开始。
      this.setBackgroundDownload(IDLE_BACKGROUND_DOWNLOAD);
      return;
    }
    this.setBackgroundDownload(Object.freeze({ state: "failed", key }));
    this.noteOtaDownloadFailed(key);
  }

  private setBackgroundDownload(next: AppUpdateBackgroundDownload): void {
    if (sameBackgroundDownload(this.backgroundDownload, next)) return;
    this.backgroundDownload = next;
    for (const listener of this.backgroundDownloadListeners) {
      this.notifyBackgroundDownload(listener);
    }
  }

  private notifyBackgroundDownload(
    listener: BackgroundDownloadListener,
  ): void {
    try {
      listener(this.backgroundDownload);
    } catch {
      // 顶栏胶囊订阅故障不能影响下载或交易准入。
    }
  }

  private notifyGate(listener: GateListener): void {
    try {
      listener(this.getGate());
    } catch {
      // 单个 route 订阅故障不能改变交易准入。
    }
  }

  private recomputeGate(): void {
    const next = this.calculateGate();
    if (!sameGate(this.gate, next)) this.gate = next;
  }

  private notifyPresentation(listener: PresentationListener): void {
    try {
      listener(this.presentation);
    } catch {
      // 单个 UI bridge 订阅故障不能改变更新策略。
    }
  }
}

export function chooseAppUpdatePresentation(
  nativePolicy: PosIpadUpdatePolicy | null,
  otaPolicy: PosIpadOtaUpdatePolicy | null,
  installedVersion: string,
): AppUpdatePresentation {
  if (nativePolicy?.forceUpdate) {
    return nativePresentation(nativePolicy, "required");
  }
  if (otaPolicy?.state === "required") {
    return otaPresentation(otaPolicy, "required");
  }
  if (nativePolicy === null || otaPolicy === null) {
    return hiddenPresentation("unchecked");
  }
  if (isNewerVersion(nativePolicy.latestVersion, installedVersion)) {
    return nativePresentation(nativePolicy, "optional");
  }
  if (otaPolicy.state === "optional") {
    return otaPresentation(otaPolicy, "optional");
  }
  return hiddenPresentation("hidden");
}

function nativePresentation(
  policy: PosIpadUpdatePolicy,
  requirement: "optional" | "required",
): AppUpdatePresentation {
  const version = policy.latestVersion ?? policy.minimumSupportedVersion ?? "unknown";
  return Object.freeze({
    key: `native:${requirement}:${version}`,
    kind: "native",
    requirement,
    phase: requirement === "required" ? "waiting-for-safe" : "prompt",
    blocking: false,
    releaseMessage: policy.releaseMessage,
    appStoreUrl: policy.appStoreUrl,
  });
}

function otaPresentation(
  policy: Extract<PosIpadOtaUpdatePolicy, { state: "optional" | "required" }>,
  requirement: "optional" | "required",
): AppUpdatePresentation {
  return Object.freeze({
    // iPad 的 key 与改造前逐字相同（update ID 取值不变），已展示过的提示不会因升级重新弹出。
    key: `ota:${requirement}:${policy.policyVersion}:${otaPolicyUpdateId(policy)}`,
    kind: "ota",
    requirement,
    phase: requirement === "required" ? "waiting-for-safe" : "prompt",
    blocking: false,
    releaseMessage: policy.releaseMessage,
    appStoreUrl: null,
  });
}

function hiddenPresentation(
  phase: "unchecked" | "hidden",
): AppUpdatePresentation {
  return Object.freeze({
    key: phase,
    kind: "none",
    requirement: null,
    phase,
    blocking: false,
    releaseMessage: null,
    appStoreUrl: null,
  });
}

function refreshPort(
  port: NativeUpdateCoordinatorPort | OtaUpdateCoordinatorPort,
  reason: AppUpdateRefreshReason,
): Promise<unknown> {
  switch (reason) {
    case "startup":
      return port.refreshOnStartup();
    case "foreground":
      return port.refreshOnForeground();
    case "network":
      return port.refreshOnNetworkAvailable();
    case "timer":
      return port.refreshOnTimer?.() ?? port.refreshOnForeground();
  }
}

/** 协调器结果里 source 为 remote（远端刷新成功）或 disabled（本包不检查 OTA）才算拿到了最新策略。 */
function isFreshRefreshResult(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  const source = (result as { source?: unknown }).source;
  return source === "remote" || source === "disabled";
}

function requiredGate(
  state: "force-update" | "ota-update",
): NewTransactionGate {
  return Object.freeze({
    state,
    canStartNewTransaction: false,
    canContinueRecovery: true,
  });
}

function isNewerVersion(
  latestVersion: string | null,
  installedVersion: string,
): boolean {
  if (!latestVersion) return false;
  const latest = numericVersion(latestVersion);
  const installed = numericVersion(installedVersion);
  if (!latest || !installed) return latestVersion !== installedVersion;
  const length = Math.max(latest.length, installed.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (latest[index] ?? 0) - (installed[index] ?? 0);
    if (delta !== 0) return delta > 0;
  }
  return false;
}

function numericVersion(value: string): readonly number[] | null {
  const normalized = value.trim().replace(/^v/iu, "");
  if (!/^\d+(?:\.\d+){0,3}$/u.test(normalized)) return null;
  return normalized.split(".").map(Number);
}

function samePresentation(
  left: AppUpdatePresentation,
  right: AppUpdatePresentation,
): boolean {
  return (
    left.key === right.key &&
    left.kind === right.kind &&
    left.requirement === right.requirement &&
    left.phase === right.phase &&
    left.blocking === right.blocking &&
    left.releaseMessage === right.releaseMessage &&
    left.appStoreUrl === right.appStoreUrl &&
    left.postponesLeft === right.postponesLeft
  );
}

function sameGate(left: NewTransactionGate, right: NewTransactionGate): boolean {
  return (
    left.state === right.state &&
    left.canStartNewTransaction === right.canStartNewTransaction &&
    left.canContinueRecovery === right.canContinueRecovery
  );
}

function sameBackgroundDownload(
  left: AppUpdateBackgroundDownload,
  right: AppUpdateBackgroundDownload,
): boolean {
  if (left.state !== right.state) return false;
  if (left.state === "idle" || right.state === "idle") return true;
  if (left.key !== right.key) return false;
  if (left.state === "downloading" && right.state === "downloading") {
    return left.percent === right.percent;
  }
  return true;
}

function sameOtaPolicy(
  left: PosIpadOtaUpdatePolicy | null,
  right: PosIpadOtaUpdatePolicy | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.state === right.state &&
    left.policyVersion === right.policyVersion &&
    left.channel === right.channel &&
    left.runtimeVersion === right.runtimeVersion &&
    otaPolicyUpdateId(left) === otaPolicyUpdateId(right) &&
    left.updateGroupId === right.updateGroupId &&
    left.releaseMessage === right.releaseMessage
  );
}
