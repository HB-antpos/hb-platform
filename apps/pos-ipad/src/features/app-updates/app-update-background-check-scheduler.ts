/** 一轮检查的结果：ok = 拿到了可信结果，按正常间隔排下一轮；retry = 没连上，按快速重试间隔再查。 */
export type AppUpdateBackgroundCheckResult = "ok" | "retry";

/** 正常检查间隔：30 分钟（WPF 是 60 分钟；OTA 是急修通道，且每轮只是一次轻量的策略请求）。 */
export const APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS = 30 * 60 * 1_000;
/** 没连上（离线、服务端暂时不可用、还没拿到任何策略）时的快速重试间隔。 */
export const APP_UPDATE_BACKGROUND_CHECK_RETRY_INTERVAL_MS = 5 * 60 * 1_000;
/** 基础节拍：只用短定时器唤醒、按时间戳判断是否到期，不挂几十分钟的长定时器。 */
export const APP_UPDATE_BACKGROUND_CHECK_TICK_MS = 60 * 1_000;
/** 随机延迟上限：间隔的 1/5、最多 10 分钟（与 WPF 一致），把同时开机的门店终端错开。 */
const MAX_JITTER_CAP_MS = 10 * 60 * 1_000;

export type AppUpdateBackgroundCheckSchedulerOptions = Readonly<{
  /** 执行一轮检查。实现自己负责单飞与「刚查过就跳过」的节流。 */
  check(): Promise<AppUpdateBackgroundCheckResult>;
  /** 本轮能否检查（App 在前台）。不能时保持到期状态，下一个节拍再看。 */
  canCheck(): boolean;
  intervalMs?: number;
  retryIntervalMs?: number;
  tickMs?: number;
  maxJitterMs?: number;
  now?: () => number;
  random?: () => number;
  setInterval?: (callback: () => void, delayMs: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  /** 单轮检查抛错只记录，循环继续。 */
  onError?: (error: unknown) => void;
}>;

/**
 * 运行期间定时在后台检查更新（对齐 WPF AppUpdateBackgroundCheckScheduler）。
 *
 * 收银平板整天开在收银页、几乎不切后台，只靠「启动 / 回到前台 / 联网恢复」检查时，
 * 发了新版本门店要等到重开 App 才知道。这里每 30 分钟（加 0–6 分钟随机延迟）检查一次：
 * - 用 60 秒的基础节拍按时间戳判断是否到期，系统时钟回拨时视为到期；
 * - 同一时刻只跑一轮，上一轮（可能包含后台下载）没结束不会叠加；
 * - 检查结果为 retry 或抛错时改用 5 分钟快速重试，单轮异常不会终止循环。
 */
export class AppUpdateBackgroundCheckScheduler {
  private handle: unknown = null;
  private stopped = false;
  private running = false;
  /** 下一轮到期时刻与排定它的时刻（后者用来识别时钟回拨）。 */
  private nextDueAt = 0;
  private scheduledAt = 0;
  private readonly intervalMs: number;
  private readonly retryIntervalMs: number;
  private readonly tickMs: number;
  private readonly maxJitterMs: number;

  public constructor(
    private readonly options: AppUpdateBackgroundCheckSchedulerOptions,
  ) {
    this.intervalMs = positiveOr(
      options.intervalMs,
      APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS,
    );
    this.retryIntervalMs = positiveOr(
      options.retryIntervalMs,
      APP_UPDATE_BACKGROUND_CHECK_RETRY_INTERVAL_MS,
    );
    this.tickMs = positiveOr(options.tickMs, APP_UPDATE_BACKGROUND_CHECK_TICK_MS);
    this.maxJitterMs = Math.max(
      0,
      options.maxJitterMs ??
        Math.min(Math.floor(this.intervalMs / 5), MAX_JITTER_CAP_MS),
    );
  }

  /** 开始计时：第一轮在一个完整间隔之后（启动、回前台、联网恢复各自另有立即检查）。 */
  public start(): void {
    if (this.handle !== null || this.stopped) return;
    this.planNext(this.now(), this.nextRegularDelay());
    const setTimer =
      this.options.setInterval ??
      ((callback: () => void, delayMs: number) => setInterval(callback, delayMs));
    this.handle = setTimer(() => {
      void this.tick();
    }, this.tickMs);
  }

  public stop(): void {
    this.stopped = true;
    if (this.handle === null) return;
    const clearTimer =
      this.options.clearInterval ??
      ((handle: unknown) =>
        clearInterval(handle as ReturnType<typeof setInterval>));
    clearTimer(this.handle);
    this.handle = null;
  }

  /** 一个基础节拍：未到期、正在跑或 App 不在前台时什么都不做。 */
  public async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    const now = this.now();
    // 时钟回拨（now 早于排定时刻）时视为到期，避免回拨后很久都不检查。
    if (now >= this.scheduledAt && now < this.nextDueAt) return;
    if (!this.safeCanCheck()) return;
    this.running = true;
    let result: AppUpdateBackgroundCheckResult = "retry";
    try {
      result = await this.options.check();
    } catch (error) {
      this.reportError(error);
    } finally {
      this.running = false;
    }
    if (this.stopped) return;
    this.planNext(
      this.now(),
      result === "ok" ? this.nextRegularDelay() : this.retryIntervalMs,
    );
  }

  private planNext(now: number, delayMs: number): void {
    this.scheduledAt = now;
    this.nextDueAt = now + delayMs;
  }

  private nextRegularDelay(): number {
    if (this.maxJitterMs <= 0) return this.intervalMs;
    const random = this.options.random?.() ?? Math.random();
    const fraction = Number.isFinite(random)
      ? Math.min(Math.max(random, 0), 1)
      : 0;
    return this.intervalMs + Math.floor(fraction * this.maxJitterMs);
  }

  private safeCanCheck(): boolean {
    try {
      return this.options.canCheck();
    } catch (error) {
      this.reportError(error);
      return false;
    }
  }

  private reportError(error: unknown): void {
    try {
      this.options.onError?.(error);
    } catch {
      // 日志出错不能打断定时检查。
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}
