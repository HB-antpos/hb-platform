import type { PrinterStatus } from "@hb/pos-domain/core/contracts/printer";

import type { ApplicationLogDraft } from "../logging/application-log";

import type { LazyRuntimePrinterAdapter } from "./lazy-printer-adapter";

/**
 * 蓝牙小票打印机自动重连。包在惰性打印适配器外面，打印、开钱箱、日结、现金存取、设置页都经过它：
 *
 * 1. 后台重连：启动、回到前台、链路断开后，App 在前台时按退避间隔把已保存的打印机连回来；
 * 2. 操作前补连：打印 / 开钱箱前的连接失败时再试一次。连接阶段还没发出任何字节，不会重复出纸或重复开箱。
 *
 * 原生层同一时刻只允许一次连接（否则 PRINTER_CONNECT_IN_PROGRESS），安卓发起连接时还会先断开旧连接、
 * 把进行中的打印记成「结果未知」。所以两边必须在这里排队：有人在操作打印机时后台绝不发起连接；
 * 后台正在连同一台时，操作接着等它的结果，不另开一次。
 *
 * 只管蓝牙：USB 打印机连接可能弹系统授权框，后台反复重试会一直弹窗，仍由操作时连接。
 * 断线期间失败的小票不在这里补打，避免迟到的小票给错顾客。
 */

/** 启动或回到前台后稍等再连：让扫码枪先恢复，也避开启动高峰。 */
export const PRINTER_RECONNECT_START_DELAY_MS = 2_000;
/** 断线后的重试间隔，之后一直按最后一档。每次尝试会占用蓝牙数秒，不能太密以免拖慢扫码枪。 */
export const PRINTER_RECONNECT_DELAYS_MS = [
  3_000, 5_000, 10_000, 20_000, 30_000, 60_000,
] as const;
/** 这么久都连不上多半是打印机关机或收起来了：放慢重试；操作时仍会立即连接。 */
export const PRINTER_RECONNECT_IDLE_AFTER_MS = 30 * 60_000;
export const PRINTER_RECONNECT_IDLE_DELAY_MS = 5 * 60_000;
export const PRINTER_CONNECT_TIMEOUT_MS = 12_000;
/** 打印 / 开钱箱前两次连接合计的上限，收银员最多等这么久。 */
export const PRINTER_CONNECT_BUDGET_MS = 15_000;
/** 原生适配器接受的最短超时；剩余时间不够就不再试。 */
const MIN_CONNECT_TIMEOUT_MS = 3_000;

/** 链路反复抖动时每个时间窗最多记这么多条日志。 */
export const PRINTER_RECONNECT_LOG_WINDOW_MS = 5 * 60_000;
export const PRINTER_RECONNECT_LOG_WINDOW_LIMIT = 10;

const CANCELLED_CODE = "PRINTER_CONNECT_CANCELLED";
/** 值得立刻再试一次的连接失败；未配对、蓝牙关闭、缺权限等重试也没用，直接报错。 */
const TRANSIENT_CONNECT_CODES: ReadonlySet<string> = new Set([
  "PRINTER_CONNECT_FAILED",
  "PRINTER_CONNECT_TIMEOUT",
  "PRINTER_CONNECT_INTERRUPTED",
  "PRINTER_SERVICE_DISCOVERY_FAILED",
  "PRINTER_CHARACTERISTIC_DISCOVERY_FAILED",
  CANCELLED_CODE,
]);

type ConnectAttempt = Readonly<{
  peripheralId: string;
  background: boolean;
  promise: Promise<void>;
}>;

/** 一段断线：从发现断开（或开始尝试）算起，连上即清空。 */
type OfflineSpell = {
  readonly peripheralId: string;
  readonly since: number;
  failures: number;
  reported: boolean;
};

export type PrinterAutoReconnectOptions = Readonly<{
  printer: LazyRuntimePrinterAdapter;
  record?: (draft: ApplicationLogDraft) => void;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}>;

export type PrinterAutoReconnectStartInput = Readonly<{
  /** 已保存且启用的打印机；没有则返回 null。每次尝试前现读，换打印机后不会连旧的。 */
  loadPrinterId: () => Promise<string | null>;
  /** 用户保存了打印机设置。 */
  subscribeSettingsSaved?: ((listener: () => void) => () => void) | undefined;
  subscribeAppActive: (listener: (active: boolean) => void) => () => void;
}>;

export class PrinterAutoReconnect {
  /** 对外的打印适配器：与原适配器同一接口，所有使用方都应拿这一个。 */
  readonly printer: LazyRuntimePrinterAdapter;

  private readonly inner: LazyRuntimePrinterAdapter;
  private readonly record: (draft: ApplicationLogDraft) => void;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private loadPrinterId: (() => Promise<string | null>) | null = null;
  private unsubscribes: (() => void)[] = [];
  private appActive = true;
  /** 当前安装包没有打印原生模块：重试没有意义。 */
  private unsupported = false;
  private status: PrinterStatus | null = null;
  private attempt: ConnectAttempt | null = null;
  /** 正在进行的打印、开钱箱、搜索、手动连接等操作数；大于 0 时后台不发起连接。 */
  private operations = 0;
  private timer: unknown = null;
  private connectedId: string | null = null;
  private offline: OfflineSpell | null = null;
  /** 只决定重试快慢；回到前台或改了设置后重新按快节奏找。 */
  private pace: { since: number; failures: number } | null = null;
  private logWindow = { since: 0, count: 0 };

  constructor(options: PrinterAutoReconnectOptions) {
    const inner = options.printer;
    this.inner = inner;
    this.record = options.record ?? (() => undefined);
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.printer = {
      getStatus: () => inner.getStatus(),
      scan: (timeoutMs) =>
        this.runOperation(async () => {
          // 连接会打断安卓的蓝牙搜索，先让后台停手。
          await this.yieldBackground(null);
          return inner.scan(timeoutMs);
        }),
      connect: (peripheralId) =>
        this.runOperation(() => this.connectForOperation(peripheralId)),
      disconnect: () => this.runOperation(() => inner.disconnect()),
      print: (jobId, bytes) => this.runOperation(() => inner.print(jobId, bytes)),
      open: (eventId) => this.runOperation(() => inner.open(eventId)),
      subscribe: (listener) => inner.subscribe(listener),
      observeStatus: (listener) => inner.observeStatus(listener),
    };
  }

  start(input: PrinterAutoReconnectStartInput): void {
    if (this.loadPrinterId) return;
    this.loadPrinterId = input.loadPrinterId;
    this.unsubscribes = [
      this.inner.observeStatus((status) => this.handleStatus(status)),
      input.subscribeAppActive((active) => this.handleAppActive(active)),
      ...(input.subscribeSettingsSaved
        ? [input.subscribeSettingsSaved(() => this.restartPace())]
        : []),
    ];
    this.restartPace();
  }

  dispose(): void {
    this.loadPrinterId = null;
    this.cancelTimer();
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
    // 换店等场景会在同一进程里重建运行时：不留下半截连接，否则新运行时的第一次连接会被原生层拒绝。
    if (this.attempt?.background) void this.inner.disconnect().catch(() => undefined);
  }

  private async runOperation<T>(operation: () => Promise<T>): Promise<T> {
    this.operations += 1;
    this.cancelTimer();
    try {
      return await operation();
    } finally {
      this.operations -= 1;
      this.schedule();
    }
  }

  /** 打印、开钱箱等操作前的连接：失败再补一次，两次合计不超过 PRINTER_CONNECT_BUDGET_MS。 */
  private async connectForOperation(peripheralId: string): Promise<void> {
    const startedAt = this.now();
    const remaining = () =>
      PRINTER_CONNECT_BUDGET_MS - Math.max(0, this.now() - startedAt);
    // 后台或上一次操作刚确认连不上（多半是关机）：只试一次，不让收银员多等。
    const knownOffline =
      this.offline?.peripheralId === peripheralId && this.offline.failures > 0;

    await this.yieldBackground(peripheralId);
    const joined = this.attempt?.peripheralId === peripheralId ? this.attempt : null;
    try {
      await (joined?.promise ?? this.begin(peripheralId, PRINTER_CONNECT_TIMEOUT_MS, false));
      return;
    } catch (error) {
      const worthRetry =
        transportOf(peripheralId) !== "usb" &&
        TRANSIENT_CONNECT_CODES.has(codeOf(error)) &&
        // 接着等后台那次不算操作自己试过，总要亲自连一次。
        (joined !== null || !knownOffline) &&
        remaining() >= MIN_CONNECT_TIMEOUT_MS;
      if (!worthRetry) throw error;
    }
    // 两个操作同时等到失败时，后一个接着等前一个发起的补连。
    const retry = this.attempt?.peripheralId === peripheralId ? this.attempt : null;
    await (retry?.promise ??
      this.begin(
        peripheralId,
        Math.min(PRINTER_CONNECT_TIMEOUT_MS, remaining()),
        false,
      ));
  }

  /** 后台正在连别的打印机（或操作要独占蓝牙）时取消它；正在连同一台则保留，由操作接着等。 */
  private async yieldBackground(peripheralId: string | null): Promise<void> {
    const attempt = this.attempt;
    if (!attempt?.background || attempt.peripheralId === peripheralId) return;
    await this.inner.disconnect().catch(() => undefined);
    await attempt.promise.catch(() => undefined);
  }

  private begin(peripheralId: string, timeoutMs: number, background: boolean): Promise<void> {
    // 推迟到登记 attempt 之后再真正连接：连接途中的状态事件必须看得到「正在连接」。
    const promise = Promise.resolve().then(() =>
      this.inner.connect(peripheralId, timeoutMs),
    );
    const attempt: ConnectAttempt = { peripheralId, background, promise };
    this.attempt = attempt;
    // 先于任何等待方执行：等待方继续时，本次尝试已经收尾。
    promise.then(
      () => {
        if (this.attempt === attempt) this.attempt = null;
        this.connectedId = peripheralId;
      },
      (error: unknown) => {
        if (this.attempt === attempt) this.attempt = null;
        this.noteFailure(attempt, error);
      },
    );
    return promise;
  }

  private async reconnect(): Promise<void> {
    if (!this.canReconnect()) return;
    let peripheralId: string | null;
    try {
      peripheralId = (await this.loadPrinterId?.())?.trim() || null;
    } catch {
      // 本机库暂时读不到：按退避下轮再读。
      this.slowDown();
      this.schedule();
      return;
    }
    // 读设置期间可能有人开始操作或 App 进了后台；条件恢复时那边会重新安排，这里直接让出。
    if (!this.canReconnect()) return;
    if (!peripheralId || transportOf(peripheralId) === "usb") {
      this.offline = null;
      return;
    }
    if (this.offline?.peripheralId !== peripheralId) {
      this.offline = this.newOffline(peripheralId);
    }
    await this.begin(peripheralId, PRINTER_CONNECT_TIMEOUT_MS, true).catch(() => undefined);
    // 以原生当前状态为准收尾：没连上就安排下一次，连上则停。
    this.handleStatus(
      await this.inner.getStatus().catch((): PrinterStatus => "disconnected"),
      true,
    );
  }

  private handleStatus(
    status: PrinterStatus,
    automatic = this.attempt?.background === true && this.operations === 0,
  ): void {
    const previous = this.status;
    this.status = status;
    if (status === "ready") {
      this.cancelTimer();
      const offline = this.offline;
      this.offline = null;
      this.pace = null;
      if (offline) {
        this.log("Information", "Printer link restored.", offline.peripheralId, {
          trigger: automatic ? "automatic" : "operation",
          failures: offline.failures,
          offlineMs: Math.max(0, this.now() - offline.since),
        });
      }
      return;
    }
    // 正在发起连接时的「断开」是切换打印机前的清理，不是链路掉了。
    if (previous === "ready" && this.attempt === null && this.connectedId) {
      this.offline = this.newOffline(this.connectedId);
      this.pace = null;
      this.log("Information", "Printer link lost.", this.connectedId, {
        status,
        duringOperation: this.operations > 0,
      });
    }
    this.schedule();
  }

  private noteFailure(attempt: ConnectAttempt, error: unknown): void {
    const code = codeOf(error);
    if (code === "PRINTER_NATIVE_UNAVAILABLE") {
      this.unsupported = true;
      return;
    }
    if (code === CANCELLED_CODE || transportOf(attempt.peripheralId) === "usb") return;
    this.slowDown();
    if (this.offline?.peripheralId !== attempt.peripheralId) {
      this.offline = this.newOffline(attempt.peripheralId);
    }
    this.offline.failures += 1;
    // 每段断线只记后台的第一次失败；操作时的失败由履约诊断另行记录。
    if (attempt.background && !this.offline.reported) {
      this.offline.reported = true;
      this.log(
        "Warning",
        "Printer automatic reconnect failed; retrying.",
        attempt.peripheralId,
        { errorCode: code },
      );
    }
  }

  private handleAppActive(active: boolean): void {
    if (active === this.appActive) return;
    this.appActive = active;
    if (active) this.restartPace();
    else this.cancelTimer();
  }

  private restartPace(): void {
    this.pace = null;
    this.cancelTimer();
    this.schedule(PRINTER_RECONNECT_START_DELAY_MS);
  }

  private slowDown(): void {
    this.pace ??= { since: this.now(), failures: 0 };
    this.pace.failures += 1;
  }

  /** 任何让 canReconnect 变回 true 的地方都必须调用它，否则重连会停住。 */
  private schedule(delayMs = this.nextDelayMs()): void {
    if (this.timer !== null || !this.canReconnect()) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.reconnect();
    }, delayMs);
  }

  private nextDelayMs(): number {
    if (!this.pace) return PRINTER_RECONNECT_DELAYS_MS[0];
    if (this.now() - this.pace.since >= PRINTER_RECONNECT_IDLE_AFTER_MS) {
      return PRINTER_RECONNECT_IDLE_DELAY_MS;
    }
    const last = PRINTER_RECONNECT_DELAYS_MS.length - 1;
    return PRINTER_RECONNECT_DELAYS_MS[Math.min(this.pace.failures, last)]!;
  }

  private canReconnect(): boolean {
    return (
      this.loadPrinterId !== null &&
      this.appActive &&
      !this.unsupported &&
      this.operations === 0 &&
      this.attempt === null &&
      this.status !== "ready"
    );
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }

  private newOffline(peripheralId: string): OfflineSpell {
    return { peripheralId, since: this.now(), failures: 0, reported: false };
  }

  private log(
    level: ApplicationLogDraft["level"],
    message: string,
    printerId: string,
    properties: Readonly<Record<string, string | number | boolean>>,
  ): void {
    const now = this.now();
    if (now - this.logWindow.since >= PRINTER_RECONNECT_LOG_WINDOW_MS) {
      this.logWindow = { since: now, count: 0 };
    }
    this.logWindow.count += 1;
    if (this.logWindow.count > PRINTER_RECONNECT_LOG_WINDOW_LIMIT) return;
    this.record({
      level,
      message,
      category: "peripherals.printer",
      properties: { printerId, transport: transportOf(printerId), ...properties },
    });
  }
}

/** 安卓原生层用标识前缀区分通道；iPad 的标识是外设 UUID，只有低功耗蓝牙。 */
function transportOf(peripheralId: string): "usb" | "spp" | "ble" {
  const id = peripheralId.trim().toLowerCase();
  if (id.startsWith("usb:")) return "usb";
  return id.startsWith("spp:") ? "spp" : "ble";
}

function codeOf(error: unknown): string {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : "PRINTER_NATIVE_ERROR";
}
