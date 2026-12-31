// 「疑似匹配」照片弹层的纯逻辑：从未读命中里挑出现在该弹的那一条。不依赖 React Native。
import { REVIEW_STATUS_PENDING } from "./constants";
import type { FaceHitResult } from "./types";

/**
 * 抓拍超过这个时长就不再弹，仍留在「人脸比对 · 命中」里。
 * 2026-12-31 起是两周：打开 App 时，两周内还没看的命中都弹（原来只弹 30 分钟内的，
 * 人不在手机旁边就整条错过，只剩红色数字）。超过 30 分钟的多半已被系统自动确认，弹出来只能看、不能判断。
 */
export const HIT_ALERT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** 一次最多看几条未读：最新的先弹，点「知道了」标成已读后，下一次刷新再取后面的。 */
export const HIT_ALERT_PAGE_SIZE = 10;

/** 可以弹的命中，最新的在前：未读、抓拍图还在、两周内、这次登录里还没弹过。 */
export function selectAlertCandidates(items: readonly FaceHitResult[], handled: ReadonlySet<string>, nowMs: number): FaceHitResult[] {
  return items
    .filter((hit) => {
      const capturedMs = Date.parse(hit.capturedAtUtc);
      return hit.unread && hit.imageAvailable && !handled.has(hit.taskId) && Number.isFinite(capturedMs) && nowMs - capturedMs <= HIT_ALERT_MAX_AGE_MS;
    })
    .sort((a, b) => Date.parse(b.capturedAtUtc) - Date.parse(a.capturedAtUtc));
}

/** 弹层里为什么只能看、不能判断。 */
export type HitAlertReadOnlyReason = "autoConfirmed" | "reviewed" | "noPermission";

/**
 * 能判断时返回 null（只看服务端算好的 canReview）；否则说明原因，弹层按原因写提示：
 * 补弹的旧命中大多已由系统自动确认或同事处理过，不能再笼统写成「你没有权限」。
 */
export function resolveReadOnlyReason(hit: Pick<FaceHitResult, "canReview" | "reviewStatus" | "autoConfirmed">): HitAlertReadOnlyReason | null {
  if (hit.canReview) return null;
  if (hit.autoConfirmed) return "autoConfirmed";
  if (hit.reviewStatus !== REVIEW_STATUS_PENDING) return "reviewed";
  return "noPermission";
}
