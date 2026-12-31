/**
 * 贺卡任务弹窗的节奏（纯函数）。每个任务在本机记一条：上次什么时候弹的、当时各分店的 alertedAt。
 * - 没弹过，或某家没填完的店 alertedAt 变了（新任务、催办、新加的店）→ 立刻弹；
 * - 点了「稍后」→ 4 小时后再弹；截止当天和超期后 → 每小时一次。
 */
import type { SeasonalCardTask } from "@/modules/seasonal-cards/types";

export const TASK_ALERT_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const TASK_ALERT_DUE_INTERVAL_MS = 60 * 60 * 1000;
/** 前台期间每分钟检查一次是否到点。 */
export const TASK_ALERT_TICK_MS = 60 * 1000;
/**
 * 数据或页面变化后等一下再判断：回到前台时先让刷新请求发出去，不拿旧数据弹；
 * 和价格提醒同时到点时，让价格提醒先占住位置。
 */
export const TASK_ALERT_SETTLE_MS = 800;
/** 刚打开 App 时价格提醒的数据还没回来：最多等这么久，让它有机会先弹。 */
export const TASK_ALERT_PRICE_WAIT_MS = 8_000;
/** 任务数据超过这么久没更新（断网、接口故障）就不弹：可能同店的人已经填完了。 */
export const TASK_ALERT_MAX_DATA_AGE_MS = 10 * 60 * 1000;
/** 本机时钟被往回拨时，上次弹出时间会跑到「未来」；超过这个容差就当作已到点。 */
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

export interface TaskAlertRecord {
  shownAtMs: number;
  /** 分店编码 → 弹出时的 alertedAt。 */
  alertedAt: Record<string, string>;
}

export type TaskAlertLog = Record<string, TaskAlertRecord>;

export const buildTaskAlertStorageKey = (userGuid: string) => `seasonalCardTask:alerts:${userGuid}`;

/** 本机存的内容不可信（被清理、写坏）：认不出的条目当作没弹过。 */
export function parseTaskAlertLog(raw: string | null | undefined): TaskAlertLog {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, Partial<TaskAlertRecord> | null>).flatMap(([taskGuid, record]) =>
        typeof record?.shownAtMs === "number" && record.alertedAt && typeof record.alertedAt === "object"
          ? [[taskGuid, { shownAtMs: record.shownAtMs, alertedAt: record.alertedAt }]]
          : []
      )
    );
  } catch {
    return {};
  }
}

export function isTaskAlertDue(
  task: SeasonalCardTask,
  record: TaskAlertRecord | undefined,
  nowMs: number
): boolean {
  const pending = task.stores.filter((store) => !store.isCompleted);
  if (!pending.length) return false;
  if (!record || pending.some((store) => record.alertedAt[store.storeCode] !== store.alertedAt)) return true;
  const elapsed = nowMs - record.shownAtMs;
  if (elapsed < -CLOCK_SKEW_TOLERANCE_MS) return true;
  const isDueOrOverdue = pending.some((store) => store.daysLeft <= 0);
  return elapsed >= (isDueOrOverdue ? TASK_ALERT_DUE_INTERVAL_MS : TASK_ALERT_INTERVAL_MS);
}

/** 记下刚弹过的任务，同时清掉已经不在列表里的旧任务，避免本机记录越积越多。 */
export function recordTaskAlerts(
  log: TaskAlertLog,
  tasks: readonly SeasonalCardTask[],
  shown: SeasonalCardTask,
  nowMs: number
): TaskAlertLog {
  const next: TaskAlertLog = {};
  for (const task of tasks) {
    if (task.taskGuid === shown.taskGuid) {
      next[task.taskGuid] = {
        shownAtMs: nowMs,
        // 只记没填完的店：填完的店以后又变回没填完（后台加了供应商）时，会当成新提醒立刻弹。
        alertedAt: Object.fromEntries(
          task.stores.filter((store) => !store.isCompleted).map((store) => [store.storeCode, store.alertedAt])
        ),
      };
    } else if (log[task.taskGuid]) {
      next[task.taskGuid] = log[task.taskGuid];
    }
  }
  return next;
}
