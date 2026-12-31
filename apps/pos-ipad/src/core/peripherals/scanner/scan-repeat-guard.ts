/**
 * 扫码枪「同码连读」过滤，窗口对齐 WPF 的 ScannerInputDuplicateGuard（Raw 通道重复窗口）。
 *
 * 中文注释：
 * 1. 扫码枪对着条码多停一会儿、或开着连续 / 感应模式时，会把同一个码连着读好几次，
 *    每次都带回车收尾，到 App 这里就是好几次完整扫码，购物车被连加好几件。
 * 2. WPF 生产日志（10-17～10-24）里同商品连续加购的间隔在 100～500ms 有一个重复读码小峰（峰值约 250ms），
 *    500ms 之后才是人工重扫；所以默认窗口 600ms，门店可在设置页 100～1000ms 内调。
 * 3. 每个码各自计时：换了别的码一律放行，不影响连续扫不同商品；但中间夹着别的码也不清掉前一个码的计时。
 *    桌面扫描平台的视野里有两个条码时会来回读（A、B、A、B…），只和上一次比就永远判不出重复，
 *    会一直加件（2026-12-13 实测 T27HDWB）。WPF 目前仍只和上一次比，这一条是本端特有的。
 * 4. 轮流重读另用更长的窗口：视野里有几个码时，感应扫码平台隔 1～3 秒才轮回同一个码，比第 2 条的窗口（最多 1000ms）长。
 *    特征是两次读到同一个码之间夹着别的码，只有这种情况才按 SCAN_ALTERNATING_REREAD_WINDOW_MS 判重复；
 *    同一个码连着读（连扫两件同款、漏了补扫）仍按设置的窗口，不会少加。
 *    代价：3 秒内真的按 A、B、A 扫三件时第三件不加，要补扫一次（用户 2026-12-13 定）。这种扫法很少：
 *    Windows 收银 12-11、12-12 六家店 14,271 次扫码加购里只有 15 次（0.1%），而 3 秒内连着扫同款有 1,414 次。
 *    不分接法：门店大多是感应扫码，同一台平台可能接蓝牙，也可能接 USB / 键盘模式。
 */

export const SCAN_REPEAT_WINDOW_DEFAULT_MS = 600;
export const SCAN_REPEAT_WINDOW_MIN_MS = 100;
export const SCAN_REPEAT_WINDOW_MAX_MS = 1000;
/** 扫码枪轮流重读几个码时的重复窗口，不随设置页调整。 */
export const SCAN_ALTERNATING_REREAD_WINDOW_MS = 3000;
/** 设置页每点一次 −/+ 的步长。 */
export const SCAN_REPEAT_WINDOW_STEP_MS = 100;

/** 任意输入规整成合法窗口：非数字回落默认值，按步长取整后夹到允许范围内。 */
export function normalizeScanRepeatWindowMs(value: number): number {
  if (!Number.isFinite(value)) return SCAN_REPEAT_WINDOW_DEFAULT_MS;
  const stepped =
    Math.round(value / SCAN_REPEAT_WINDOW_STEP_MS) * SCAN_REPEAT_WINDOW_STEP_MS;
  return Math.min(
    SCAN_REPEAT_WINDOW_MAX_MS,
    Math.max(SCAN_REPEAT_WINDOW_MIN_MS, stepped),
  );
}

/**
 * 读本机保存的值：只认范围内、落在步长上的整数（字符串或数字）；
 * 其余（没存过、损坏、被改成离谱的值）返回 null，由调用方按默认值处理。
 */
export function parseScanRepeatWindowMs(raw: unknown): number | null {
  const value =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d{1,5}$/u.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isInteger(value)) return null;
  if (value < SCAN_REPEAT_WINDOW_MIN_MS || value > SCAN_REPEAT_WINDOW_MAX_MS) {
    return null;
  }
  return value % SCAN_REPEAT_WINDOW_STEP_MS === 0 ? value : null;
}

export type ScanRepeatDecision =
  | Readonly<{ accepted: true }>
  | Readonly<{
      accepted: false;
      /** 距上一次读到同一个码的毫秒数。 */
      gapMs: number;
      /** 本次判断用的窗口。 */
      windowMs: number;
      /** 这一串连读里第一次被丢弃（日志只记这一次，避免一直对着条码时刷屏）。 */
      firstInRun: boolean;
      /** 上一次读到这个码的来源，与本次来源不同说明是同一把枪键盘 / BLE 两种模式都开着。 */
      previousSource: string;
    }>;

type ScanRepeatEntry = Readonly<{
  source: string;
  at: number;
  suppressedInRun: number;
  /** 上次读到这个码之后（含同一条粘连数据里），又读到过别的码。 */
  othersReadSince: boolean;
}>;

export class ScanRepeatGuard {
  /** 窗口内读到过的码 → 最近一次读码；过期的在每次检查时清掉，不会越积越多。 */
  private readonly recent = new Map<string, ScanRepeatEntry>();

  constructor(
    private readonly windowMs: () => number = () => SCAN_REPEAT_WINDOW_DEFAULT_MS,
  ) {}

  /** droppedCodes：同一条粘连数据里被丢掉的其它码，说明它们还在视野里，但不算扫到。 */
  check(
    value: string,
    source: string,
    at: number,
    droppedCodes: readonly string[] = [],
  ): ScanRepeatDecision {
    const baseWindowMs = normalizeScanRepeatWindowMs(this.windowMs());
    const keepMs = Math.max(baseWindowMs, SCAN_ALTERNATING_REREAD_WINDOW_MS);
    // 时钟回拨（gap 为负）也按过期清掉，即按新扫码放行：
    // 宁可多加一件让收银员看到，也不能悄悄吞掉一次真实扫码。
    for (const [code, entry] of this.recent) {
      const gapMs = at - entry.at;
      if (gapMs < 0 || gapMs > keepMs) this.recent.delete(code);
    }
    const previous = this.recent.get(value);
    const windowMs = previous?.othersReadSince ? keepMs : baseWindowMs;
    const last = previous && at - previous.at <= windowMs ? previous : undefined;
    this.noteOthersRead(value, at, droppedCodes);
    // 关键逻辑：被丢弃的这次也刷新基准时间。扫码枪一直对着条码时每次间隔都在窗口内，
    // 整串连读只放行第一次；只有两次读到同一个码之间真正停顿超过窗口，才算一次新的扫码。
    this.recent.set(value, {
      source,
      at,
      suppressedInRun: last ? last.suppressedInRun + 1 : 0,
      othersReadSince: droppedCodes.length > 0,
    });
    if (!last) return { accepted: true };
    return {
      accepted: false,
      gapMs: at - last.at,
      windowMs,
      firstInRun: last.suppressedInRun === 0,
      previousSource: last.source,
    };
  }

  /**
   * 读到 value 时，把其它码标成「之后夹过别的码」；其中在 droppedCodes 里露过面的再刷新时间。
   * 只处理登记过的码：没加过的码不能因为在粘连数据里露过面就登记，否则单独读到它时会被当成重复而漏加。
   */
  private noteOthersRead(value: string, at: number, droppedCodes: readonly string[]): void {
    for (const [code, entry] of this.recent) {
      if (code === value) continue;
      this.recent.set(code, {
        ...entry,
        at: droppedCodes.includes(code) ? at : entry.at,
        othersReadSince: true,
      });
    }
  }

  reset(): void {
    this.recent.clear();
  }
}

/**
 * 被丢弃连读的中心日志限流：开头几条全记（现场排查要能对上），之后每段时间最多一条，
 * 并带上这段时间里没记下的条数。只管「记不记」，不影响过滤本身。
 */
export class ScanRepeatLogThrottle {
  private logged = 0;
  private lastLoggedAt: number | null = null;
  private skipped = 0;

  constructor(
    private readonly burst = 10,
    private readonly minIntervalMs = 60_000,
  ) {}

  /** 返回 null 表示这次不记；否则返回自上次记录以来被跳过的条数。 */
  take(at: number): Readonly<{ skippedSinceLast: number }> | null {
    if (
      this.logged >= this.burst &&
      this.lastLoggedAt !== null &&
      at - this.lastLoggedAt >= 0 &&
      at - this.lastLoggedAt < this.minIntervalMs
    ) {
      this.skipped += 1;
      return null;
    }
    const skippedSinceLast = this.skipped;
    this.skipped = 0;
    this.logged += 1;
    this.lastLoggedAt = at;
    return { skippedSinceLast };
  }
}
