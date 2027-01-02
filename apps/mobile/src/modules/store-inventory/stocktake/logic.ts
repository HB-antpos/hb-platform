// 盘点各页的小算法：区域现在是什么状态、换顺序、手机上还有哪些没盘完。纯函数，不依赖 React Native 和 i18n。
import { localDateString } from "@/modules/attendance/leave-rules";
import type { InventoryStore } from "../types";
import { slotKey, waitingCount } from "./draft";
import { isFinished, type CountState, type SessionState } from "./session";
import type { MissingDecision, MissingProduct, StockArea, StocktakeOverview } from "./types";

/** 超过这么多天没盘就标出来，和网页端同一条线。 */
const OVERDUE_DAYS = 14;

export type AreaState = "counting" | "never" | "overdue" | "this-month" | "earlier";

export function areaStateOf({ openCount, lastCountedAt, daysSinceCounted = 0 }: StockArea, today: string): AreaState {
  if (openCount) return "counting";
  if (!lastCountedAt) return "never";
  if (daysSinceCounted > OVERDUE_DAYS) return "overdue";
  return lastCountedAt.slice(0, 7) === today.slice(0, 7) ? "this-month" : "earlier";
}

/** 上移、下移之后的顺序。停用的不参与；已经在头上、尾上的返回空。 */
export function movedOrder(areas: readonly StockArea[], areaGuid: string, step: -1 | 1): string[] | null {
  const order = areas.filter((area) => area.isActive).map((area) => area.areaGuid);
  const from = order.indexOf(areaGuid);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return null;
  order.splice(to, 0, ...order.splice(from, 1));
  return order;
}

/**
 * 没盘完、存在手机上的。storeCode 是空 = 连分店都取不到，不分店全列出来。
 * overview：服务器上进行中的已经在区域那几行里，不重复列；断网取不到时全部列出来。
 */
export function countsOnPhone({ counts }: SessionState, storeCode: string | null, overview?: StocktakeOverview): CountState[] {
  const open = new Set([overview?.openProductCount, ...(overview?.areas ?? []).map((area) => area.openCount)].map((count) => count?.countGuid));
  return Object.values(counts).filter((count) =>
    (storeCode === null || count.local.storeCode === storeCode) && !open.has(count.local.countGuid) && !isFinished(count));
}

/** 这台手机上、这家店的单，还有几条没传上去。 */
export function waitingOnPhone({ counts }: SessionState, storeCode: string): number {
  return Object.values(counts)
    .filter(({ local }) => local.storeCode === storeCode)
    .reduce((total, { draft }) => total + waitingCount(draft), 0);
}

/** 「上次盘到、这次没盘到」的，各选了什么。已经不在清单里的旧选择不带上去。 */
export function decisionsFor(missing: readonly MissingProduct[], choices: readonly MissingDecision[]): (MissingDecision | null)[] {
  return missing.map((item) => choices.find((choice) => slotKey(choice) === slotKey(item)) ?? null);
}

/** 断网打开、手机上又没有分店缓存时先顶着用：只够接着录，别的都当没有权限。 */
export function offlineStoreOf(storeCode: string): InventoryStore {
  return {
    storeCode,
    storeName: "",
    isEnabled: true,
    autoReceiveOnSign: false,
    today: localDateString(),
    canReceive: false,
    canCount: true,
    canAdjust: false,
  };
}
