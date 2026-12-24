/** 发送时间按本机时区显示成 HH:mm（24 小时制，补零）。 */
export function formatScreenMessageClock(timeMs: number): string {
  const date = new Date(timeMs);
  if (Number.isNaN(date.getTime())) return "--:--";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** 抓拍时间按本机时区显示成 MM-dd HH:mm:ss。 */
export function formatScreenMessageCaptureTime(timeMs: number): string {
  const date = new Date(timeMs);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatScreenMessageClock(timeMs)}:${pad(date.getSeconds())}`;
}

/** 消息条上正文只显示一行：把换行和连续空白压成一个空格。 */
export function toSingleLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** 当前路径是不是付款页：在付款页一律不算空闲，新消息只显示消息条。 */
export function isPaymentPath(pathname: string | null | undefined): boolean {
  const normalized = (pathname ?? "").replace(/\/+$/u, "") || "/";
  return normalized === "/payment" || normalized === "/payment-recovery";
}
