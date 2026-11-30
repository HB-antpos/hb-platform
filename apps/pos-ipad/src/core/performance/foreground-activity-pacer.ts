/**
 * 后台批量写入（目录导入、目录清理）给前台收银让路的节奏器。
 *
 * 背景：SQLCipher 的 key 只属于打开它的连接，全 App 只有一条数据库连接，
 * 所有读写都走同一个先进先出的串行队列。目录导入每批是一个独占事务，
 * 一旦先入队，扫码查商品就只能排在它后面；一枪要多次读写时，每次都可能再排到
 * 下一批导入后面，等待叠加成秒级卡顿。
 *
 * 节奏器不改队列本身，只在每批后台写入「开始前」做决定：
 * - 最近 quietWindowMs 内有前台活动（扫码、加购、搜索）→ 先等前台安静再写；
 * - 防饿死：单次等待不超过 maxDeferMs，持续扫码时也定期放行一小批，导入不会停摆；
 * - 前台活跃期（busyHoldMs 内有过活动）批大小降到 busyBatchSize，
 *   让下一枪最多只排在一小批后面；空闲时恢复 idleBatchSize，导入总时长基本不变。
 *
 * 只记录单调时间戳，不保存条码、商品或员工信息。
 */

export type ForegroundActivityPacerOptions = Readonly<{
  now?: () => number;
  /** 等待实现；收到取消信号时必须尽快返回，交由调用方抛出取消。 */
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  /** 最近一次前台活动后，需要安静多久才放行后台批次。 */
  quietWindowMs?: number;
  /** 单批最长让路时间，超过即放行一小批（防饿死）。 */
  maxDeferMs?: number;
  /** 最近一次前台活动后，多久内仍按「前台活跃」使用小批。 */
  busyHoldMs?: number;
  idleBatchSize?: number;
  busyBatchSize?: number;
}>;

/** 后台批量写入方只依赖这个最小接口，测试可注入不等待的实现。 */
export interface BackgroundBatchPacer {
  /**
   * 每批写入前调用：需要让路时先等待，然后返回本批建议的最大行数。
   * 不会 reject；取消信号触发后立即返回，由调用方自行检查取消。
   */
  beforeBatch(signal?: AbortSignal): Promise<number>;
}

export const FOREGROUND_QUIET_WINDOW_MS = 800;
export const FOREGROUND_MAX_DEFER_MS = 3_000;
export const FOREGROUND_BUSY_HOLD_MS = 5_000;
export const BACKGROUND_IDLE_BATCH_SIZE = 500;
export const BACKGROUND_BUSY_BATCH_SIZE = 100;

export class ForegroundActivityPacer implements BackgroundBatchPacer {
  private readonly now: () => number;
  private readonly sleep: (
    milliseconds: number,
    signal?: AbortSignal,
  ) => Promise<void>;
  private readonly quietWindowMs: number;
  private readonly maxDeferMs: number;
  private readonly busyHoldMs: number;
  private readonly idleBatchSize: number;
  private readonly busyBatchSize: number;
  private lastActivityAt: number | null = null;

  public constructor(options: ForegroundActivityPacerOptions = {}) {
    this.now = options.now ?? monotonicNow;
    this.sleep = options.sleep ?? sleepWithSignal;
    this.quietWindowMs = options.quietWindowMs ?? FOREGROUND_QUIET_WINDOW_MS;
    this.maxDeferMs = options.maxDeferMs ?? FOREGROUND_MAX_DEFER_MS;
    this.busyHoldMs = options.busyHoldMs ?? FOREGROUND_BUSY_HOLD_MS;
    this.idleBatchSize = options.idleBatchSize ?? BACKGROUND_IDLE_BATCH_SIZE;
    this.busyBatchSize = options.busyBatchSize ?? BACKGROUND_BUSY_BATCH_SIZE;
  }

  /** 扫码入口、加购、商品搜索开始时调用；只更新时间戳，开销可忽略。 */
  public noteForegroundActivity(): void {
    this.lastActivityAt = this.now();
  }

  /** 前台是否仍处于活跃期（用于决定批大小，也便于诊断）。 */
  public isForegroundBusy(): boolean {
    const last = this.lastActivityAt;
    return last !== null && this.now() - last < this.busyHoldMs;
  }

  public async beforeBatch(signal?: AbortSignal): Promise<number> {
    const waitStartedAt = this.now();
    // 中文注释：循环等待是因为等待期间可能又来了新的扫码，安静截止时间会被推后。
    while (!signal?.aborted) {
      const last = this.lastActivityAt;
      if (last === null) break;
      const now = this.now();
      const quietAt = last + this.quietWindowMs;
      if (now >= quietAt) break;
      const deferDeadline = waitStartedAt + this.maxDeferMs;
      // 防饿死：持续扫码时最多让路 maxDeferMs，随后放行一小批。
      if (now >= deferDeadline) break;
      try {
        await this.sleep(
          Math.max(1, Math.min(quietAt, deferDeadline) - now),
          signal,
        );
      } catch {
        // 中文注释：等待实现异常时不再让路，避免把后台任务永久卡住。
        break;
      }
    }
    return this.isForegroundBusy() ? this.busyBatchSize : this.idleBatchSize;
  }
}

/** 全 App 共用一个节奏器：扫码层、收银运行时与目录导入看到同一份前台活动。 */
export const foregroundActivityPacer = new ForegroundActivityPacer();

function monotonicNow(): number {
  const performanceNow = globalThis.performance?.now;
  return typeof performanceNow === "function"
    ? performanceNow.call(globalThis.performance)
    : Date.now();
}

function sleepWithSignal(
  milliseconds: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
