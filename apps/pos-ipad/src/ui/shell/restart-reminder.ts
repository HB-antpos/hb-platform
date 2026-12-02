/**
 * 「该重启平板了」提醒的纯判定逻辑。
 *
 * 依据是系统「开机至今」的单调时长（安卓 elapsedRealtime、iOS systemUptime）：
 * 设备重启后自动归零，所以不需要自己存「上次重启时间」，也不怕改系统时间。
 * 连续运行过久会出现扫码枪（USB / 蓝牙）失灵、打印变慢、卡顿，需要店员手动重启一次。
 */

/** 连续运行满这么多天开始温和提示（可当天忽略）。 */
export const RESTART_REMINDER_WARN_DAYS = 7;
/** 满这么多天升级为醒目提示（不可忽略）。 */
export const RESTART_REMINDER_URGENT_DAYS = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

export type RestartReminderSnapshot = Readonly<{
  /** warn = 建议重启（当天可忽略）；urgent = 请尽快重启（一直显示）。 */
  level: "warn" | "urgent";
  /** 已连续运行的整天数（向下取整）。 */
  days: number;
}>;

/** 运行时长不合法（NaN / 负数 / 原生层异常）时返回 null，宁可不提醒也不误报。 */
export function evaluateRestartReminder(
  uptimeMilliseconds: number,
): RestartReminderSnapshot | null {
  if (!Number.isFinite(uptimeMilliseconds) || uptimeMilliseconds < 0) {
    return null;
  }
  const days = Math.floor(uptimeMilliseconds / DAY_MS);
  if (days >= RESTART_REMINDER_URGENT_DAYS) return { level: "urgent", days };
  if (days >= RESTART_REMINDER_WARN_DAYS) return { level: "warn", days };
  return null;
}

/** 本地日历日的键（YYYY-MM-DD），用于「今日不再提醒」跨午夜自动失效。 */
export function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 是否显示提醒：urgent 永远显示；warn 在被「今日不再提醒」忽略的当天隐藏，次日恢复。
 */
export function shouldShowRestartReminder(
  snapshot: RestartReminderSnapshot | null,
  snoozedDayKey: string | null,
  now: Date,
): snapshot is RestartReminderSnapshot {
  if (!snapshot) return false;
  if (snapshot.level === "urgent") return true;
  return snoozedDayKey !== localDayKey(now);
}
