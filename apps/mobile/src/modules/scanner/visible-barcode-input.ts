const VISIBLE_BARCODE_PATTERN = /^\d{8,18}$/;

/**
 * 可见输入框里「一串扫码写入」的节奏参数（与浏览器订货插件 barcode-scan.js 同一套取值）。
 * 逐键发送的扫码枪相邻字符多在 80ms 内；蓝牙传输偶尔卡顿 100～300ms，一枪里最多出现一两次。
 * 卡顿不能切段：切开后前半段（够 8 位时）会被当成条码提交，后半段又成了另一个「条码」。
 */
export const VISIBLE_SCAN_FAST_GAP_MS = 80;
export const VISIBLE_SCAN_STALL_GAP_MS = 300;
export const VISIBLE_SCAN_MAX_STALLS = 2;

export interface VisibleInputBurst {
  /** 这串写入开始前输入框的值（扫码识别后恢复成它）。 */
  baseValue: string;
  changes: number;
  lastAt: number;
  stalls: number;
}

/**
 * 记一次写入：间隔在快速阈值内接着拼；超出快速阈值但不超过卡顿阈值、且这串的卡顿次数没用完，也接着拼；
 * 否则以写入前的值为基线开始新的一串。人手输入的间隔基本都超过快速阈值，两次卡顿后就断开，凑不够 8 位。
 * 这串写完后要再等 VISIBLE_SCAN_STALL_GAP_MS 没有新写入才算结束（见调用方的停顿计时）。
 */
export function continueVisibleInputBurst(
  burst: VisibleInputBurst | null,
  previousValue: string,
  changedAt: number,
  fastGapMs = VISIBLE_SCAN_FAST_GAP_MS,
): VisibleInputBurst {
  if (burst) {
    const gap = changedAt - burst.lastAt;
    if (gap <= fastGapMs) {
      return { ...burst, changes: burst.changes + 1, lastAt: changedAt };
    }
    if (gap <= VISIBLE_SCAN_STALL_GAP_MS && burst.stalls < VISIBLE_SCAN_MAX_STALLS) {
      return { ...burst, changes: burst.changes + 1, lastAt: changedAt, stalls: burst.stalls + 1 };
    }
  }
  return { baseValue: previousValue, changes: 1, lastAt: changedAt, stalls: 0 };
}

/** 一串写入停顿多久算结束：要等过卡顿阈值，否则卡顿中途就会把半截当成整码。 */
export function visibleInputBurstSettleMs(fastGapMs = VISIBLE_SCAN_FAST_GAP_MS) {
  return Math.max(fastGapMs, VISIBLE_SCAN_STALL_GAP_MS);
}

function sharedEdgeLengths(left: string, right: string) {
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(left.length, right.length) - prefix;
  while (
    suffix < maxSuffix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return { prefix, suffix };
}

/**
 * 从可见搜索框的一次 onChangeText 中提取批量写入的纯数字条码。
 * 慢速手输、删除和单字符替换都返回 null，避免输入过程中自动查询。
 */
export function extractVisibleBarcodeInput(previousValue: string, nextValue: string): string | null {
  if (previousValue === nextValue) return null;

  const { prefix, suffix } = sharedEdgeLengths(previousValue, nextValue);
  if (nextValue.length > previousValue.length && prefix + suffix === previousValue.length) {
    const inserted = nextValue.slice(prefix, nextValue.length - suffix);
    return VISIBLE_BARCODE_PATTERN.test(inserted) ? inserted : null;
  }

  // 纯删除即使留下了合法长度数字，也不是一次新的扫码输入。
  if (previousValue.length > nextValue.length && prefix + suffix === nextValue.length) return null;
  if (!VISIBLE_BARCODE_PATTERN.test(nextValue)) return null;

  if (previousValue.length === nextValue.length) {
    let changedCharacters = 0;
    for (let index = 0; index < nextValue.length; index += 1) {
      if (previousValue[index] !== nextValue[index]) changedCharacters += 1;
    }
    if (changedCharacters <= 1) return null;
  }

  return nextValue;
}
