import type { AppUpdateRestartDecision } from "./app-update-coordinator";

/** 只是后台在同步 / 更新目录：几秒内自然结束，不算「被拦住」，不上报。 */
const TRANSIENT_REASONS = new Set<string>([
  "catalog-refresh-in-flight",
  "sync-audit-in-flight",
]);

export type RestartBlockLogPort = Readonly<{
  record(entry: Readonly<{
    level: "Warning";
    message: string;
    category: string;
    properties: Readonly<Record<string, string>>;
  }>): void;
}>;

export type RestartBlockSource = "ota-card" | "apk-card" | "ota-restart" | "ota-install" | "apk-install";

// 更新卡片每 3 秒核验一次；只在拦截原因变化时写一条，避免中心日志被刷屏。
// 两张卡片（OTA / APK）共用这一份状态，同一原因不会各写一遍。
let lastReportedSignature: string | null = null;

/**
 * 「立即重启 / 安装」被安全检查拦下时把具体原因写进中心日志，
 * 门店说「一直提示先完成交易、却找不到没完成的交易」时，按设备号查 app-update.restart-blocked 即可定位。
 * 日志失败绝不影响更新卡片。
 */
export function reportRestartBlock(
  log: RestartBlockLogPort | null | undefined,
  decision: AppUpdateRestartDecision,
  source: RestartBlockSource,
): void {
  if (decision.canRestart) {
    lastReportedSignature = null;
    return;
  }
  if (TRANSIENT_REASONS.has(decision.reason)) return;
  const detail = decision.detail ?? "none";
  const signature = `${decision.reason}|${detail}`;
  if (signature === lastReportedSignature) return;
  lastReportedSignature = signature;
  try {
    log?.record({
      level: "Warning",
      message: "App update restart blocked by terminal safety check.",
      category: "app-update.restart-blocked",
      properties: { reason: decision.reason, detail, source },
    });
  } catch {
    // 只丢这条诊断。
  }
}

/** 仅供测试复位去重状态。 */
export function resetRestartBlockReportForTest(): void {
  lastReportedSignature = null;
}
