/**
 * 顶栏时钟文字（跟随设备时区）。手写格式化而不用 Intl：
 * zh-CN 的 Intl 合并格式化会输出「12/1」，Hermes 各版本的 Intl 结果也可能不同。
 */
const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const EN_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export type StatusClockText = Readonly<{ time: string; date: string }>;

/** 24 小时制时间 + 日期：中文「12月1日 周二」，英文「Tue 1 Dec」。 */
export function formatStatusClock(
  now: Date,
  language: string,
): StatusClockText {
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const weekday = now.getDay();
  const day = now.getDate();
  const date = language.toLowerCase().startsWith("zh")
    ? `${now.getMonth() + 1}月${day}日 ${ZH_WEEKDAYS[weekday]}`
    : `${EN_WEEKDAYS[weekday]} ${day} ${EN_MONTHS[now.getMonth()]}`;
  return { time, date };
}

/** 距离下一个整分钟还有多少毫秒（至少 1 秒，避免定时器提前一点触发后原地打转）。 */
export function millisecondsToNextMinute(now: Date): number {
  const elapsed = now.getSeconds() * 1000 + now.getMilliseconds();
  return Math.max(1000, 60_000 - elapsed);
}
