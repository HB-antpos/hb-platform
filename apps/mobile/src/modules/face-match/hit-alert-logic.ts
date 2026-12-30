// 「疑似匹配」照片弹层的纯逻辑：从未读命中里挑出现在该弹的那一条。不依赖 React Native。
import type { FaceHitResult } from "./types";

/** 抓拍超过这个时长就不再弹（人多半已经走了），仍留在「人脸比对 · 命中」里；与服务端 30 分钟后自动确认同一口径。 */
export const HIT_ALERT_MAX_AGE_MS = 30 * 60 * 1000;
/** 一次最多看几条未读：同一个人 30 分钟内服务端只提醒一次，正常只会有一两条。 */
export const HIT_ALERT_PAGE_SIZE = 10;

/** 可以弹的命中，最新的在前：未读、抓拍图还在、30 分钟内、这次登录里还没弹过。 */
export function selectAlertCandidates(items: readonly FaceHitResult[], handled: ReadonlySet<string>, nowMs: number): FaceHitResult[] {
  return items
    .filter((hit) => {
      const capturedMs = Date.parse(hit.capturedAtUtc);
      return hit.unread && hit.imageAvailable && !handled.has(hit.taskId) && Number.isFinite(capturedMs) && nowMs - capturedMs <= HIT_ALERT_MAX_AGE_MS;
    })
    .sort((a, b) => Date.parse(b.capturedAtUtc) - Date.parse(a.capturedAtUtc));
}
