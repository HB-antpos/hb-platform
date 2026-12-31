/**
 * 后台任务在 App 里的纯逻辑：谁用任务版页面、默认停在哪家店、弹窗显示什么、日期怎么写。
 * 不依赖 React / 原生模块，便于用 tsx 直接测试。
 */
import { parseIsoDay } from "@/modules/seasonal-cards/holiday-window";
import type { SeasonalCardTask, SeasonalCardTaskStore } from "@/modules/seasonal-cards/types";

const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * 店长按任务填报；管理员、仓库经理和 PDA 没有任务（服务端也只返回空），仍用自己选节日和供应商的老页面。
 * iOS 审核账号是管理员角色，但要让审核人员看到店长用的页面，所以单独放行。
 */
export function usesSeasonalCardTasks(input: {
  isDeviceMode: boolean;
  isAdmin: boolean;
  isWarehouseManager: boolean;
  isReviewSession: boolean;
}): boolean {
  if (input.isDeviceMode) return false;
  return input.isReviewSession || (!input.isAdmin && !input.isWarehouseManager);
}

/** 首页红色数字：没填完的「任务 × 分店」数。 */
export function countPendingTaskStores(tasks: readonly SeasonalCardTask[] | undefined): number {
  return (tasks ?? []).reduce(
    (sum, task) => sum + task.stores.filter((store) => !store.isCompleted).length,
    0
  );
}

export function getTaskStoreProgress(store: Pick<SeasonalCardTaskStore, "suppliers">) {
  return {
    done: store.suppliers.filter((supplier) => supplier.isDone).length,
    total: store.suppliers.length,
  };
}

function isSameCode(left: string, right: string) {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function findTaskStore(task: SeasonalCardTask | null | undefined, storeCode: string) {
  return task?.stores.find((store) => isSameCode(store.storeCode, storeCode)) ?? null;
}

export function findTaskSupplier(store: SeasonalCardTaskStore | null | undefined, supplierCode: string) {
  return store?.suppliers.find((supplier) => isSameCode(supplier.localSupplierCode, supplierCode)) ?? null;
}

/** 其他还没填完的分店（按任务顺序，同一家店只列一次）。 */
export function listOtherPendingStores(
  tasks: readonly SeasonalCardTask[],
  storeCode: string
): SeasonalCardTaskStore[] {
  const result: SeasonalCardTaskStore[] = [];
  for (const store of tasks.flatMap((task) => task.stores)) {
    if (store.isCompleted || isSameCode(store.storeCode, storeCode)) continue;
    if (!result.some((item) => isSameCode(item.storeCode, store.storeCode))) result.push(store);
  }
  return result;
}

/**
 * 打开贺卡页先停在哪家店：弹窗或通知指定的 → 当前分店还没填完就用当前分店 → 第一家没填完的 → 当前分店。
 * 不这样挑的话，首页写着「1」、点进来却停在一家已经填完的店。
 */
export function resolveTaskDefaultStoreCode(input: {
  tasks: readonly SeasonalCardTask[];
  requestedStoreCode: string;
  currentStoreCode: string;
}): string {
  if (input.requestedStoreCode) return input.requestedStoreCode;
  const pending = input.tasks.flatMap((task) => task.stores).filter((store) => !store.isCompleted);
  if (input.currentStoreCode && pending.some((store) => isSameCode(store.storeCode, input.currentStoreCode))) {
    return input.currentStoreCode;
  }
  return pending[0]?.storeCode ?? input.currentStoreCode;
}

export interface SeasonalCardAlertModel {
  task: SeasonalCardTask;
  /** 只管一家店列供应商；管几家店列分店。 */
  variant: "single" | "multi";
  /** 没填完的在前，填完的排最后。 */
  stores: SeasonalCardTaskStore[];
  pendingStoreCount: number;
  /** 主按钮进哪家店：第一家没填完的。 */
  primaryStore: SeasonalCardTaskStore;
  /** 没填完的分店里最紧的一家还剩几天。 */
  daysLeft: number;
}

/** 弹窗内容；这个任务已经没有要填的店时返回 null。 */
export function buildSeasonalCardAlertModel(
  task: SeasonalCardTask | null | undefined
): SeasonalCardAlertModel | null {
  const pending = task?.stores.filter((store) => !store.isCompleted) ?? [];
  if (!task || !pending.length) return null;
  return {
    task,
    variant: task.stores.length === 1 ? "single" : "multi",
    stores: [...pending, ...task.stores.filter((store) => store.isCompleted)],
    pendingStoreCount: pending.length,
    primaryStore: pending[0],
    daysLeft: Math.min(...pending.map((store) => store.daysLeft)),
  };
}

const isChinese = (language: string) => language.toLowerCase().startsWith("zh");

/** 日期：英文 Mon 11 Jan，中文 1月11日。只按年月日算，不受手机时区影响。 */
export function formatSeasonalCardTaskDay(isoDay: string, language: string): string {
  const time = parseIsoDay(isoDay);
  if (time == null) return "";
  const date = new Date(time);
  return isChinese(language)
    ? `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`
    : `${EN_WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${EN_MONTHS[date.getUTCMonth()]}`;
}

/** 提交时间（手机本地时区）：英文 5 Jan, 2:10 pm，中文 1月5日 14:10。 */
export function formatSeasonalCardTaskTime(utcIso: string, language: string): string {
  const date = new Date(utcIso);
  if (!utcIso || Number.isNaN(date.getTime())) return "";
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return isChinese(language)
    ? `${date.getMonth() + 1}月${date.getDate()}日 ${String(hours).padStart(2, "0")}:${minutes}`
    : `${date.getDate()} ${EN_MONTHS[date.getMonth()]}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? "am" : "pm"}`;
}
