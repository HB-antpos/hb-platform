/**
 * 设备管理页「收银入口」视图的纯逻辑，口径与 Web 后台保持一致
 * （对照 apps/web/src/pages/PosAdmin/DeviceRegistration/posApiEntryLogic.ts 与 PosApiEntryPanel.tsx）。
 * 只放无副作用函数，方便用 tsx 直接测；文案键由组件自己取。
 */
import type { PosApiEntryMode, PosApiEntryStorePreference } from "@/modules/device-management/runtime-presentation";
import { parseUtcTimestamp } from "@/modules/device-management/version-state";

/** 某分店设备最近一段时间实际走的入口分布（由服务器按请求来源识别，收银端无需上报）。 */
export interface PosApiEntryDeviceStats {
  /** 该店启用的收银设备数 */
  total: number;
  /** 其中在线的设备数 */
  online: number;
  /** 在线设备按实际入口分组；unknown＝在线但入口未知 / 已过期 */
  byEntry: Record<PosApiEntryMode | "unknown", number>;
  /** 实际入口与首选不一致（回退中）的设备数 */
  fallbackCount: number;
  /** 客户端版本过低、不认后台设置的设备数 */
  unsupportedCount: number;
}

/** 接口 GET /react/v1/pos-api-entry/stores 的一行；设备卡片只用其中的 storeCode / effectiveMode。 */
export interface PosApiEntryStoreItem extends PosApiEntryStorePreference {
  /** 修改首选时提交给后端的分店标识；旧后端没给时为空串，这样的行不能进入「收银入口」视图。 */
  storeGuid: string;
  storeName: string;
  /** 后台显式设置的首选；null＝从未设置，按 EdgeOne 默认 */
  mode: PosApiEntryMode | null;
  updatedAt: string | null;
  updatedBy: string | null;
  devices: PosApiEntryDeviceStats;
}

/** 展示与确认弹层里的固定顺序。 */
export const POS_API_ENTRY_MODES: readonly PosApiEntryMode[] = ["edge", "aws", "direct"];

/** 三条入口对应的域名（客户端写死，后台只下发「选哪个」）。 */
export const POS_API_ENTRY_HOSTS: Record<PosApiEntryMode, string> = {
  edge: "pos.hotbargain.vip",
  aws: "pos-syd.hotbargain.vip",
  direct: "hotbargain.vip",
};

/**
 * 一次最多改多少家分店：与后端 PosApiEntryService.MaxStoresPerRequest、Web 面板的 MAX_STORES_PER_UPDATE 同为 200
 * （整批原子，超出后端直接 400）。
 */
export const POS_API_ENTRY_MAX_STORES_PER_UPDATE = 200;

/** 刚修改后多久内显示「等待生效」（设置经 receipt-profile/sync 约 1 分钟下发，夜间更慢）。 */
export const ENTRY_SETTING_PENDING_WINDOW_MS = 2 * 60_000;

/** 列表自动刷新间隔，与 Web 一致。 */
export const POS_API_ENTRY_POLL_INTERVAL_MS = 30_000;

/**
 * 备用顺序（三端一致，固定规则）：去掉首选后按 aws → edge → direct。
 * 首选 edge → [aws, direct]；首选 aws → [edge, direct]；首选 direct → [aws, edge]。
 */
export function getFallbackOrder(preferred: PosApiEntryMode): PosApiEntryMode[] {
  return (["aws", "edge", "direct"] as const).filter((entry) => entry !== preferred);
}

export interface PosApiEntrySummary {
  storeCount: number;
  /** 各线路作为首选的分店数（未设置按 EdgeOne 计入） */
  preferred: Record<PosApiEntryMode, number>;
  /** 各线路实际承载的设备数 */
  actual: Record<PosApiEntryMode, number>;
  /** 各线路承载的设备里，属于「回退过来的」台数 */
  fallbackOn: Record<PosApiEntryMode, number>;
  unsupportedTotal: number;
}

export function summarizeStores(items: readonly PosApiEntryStoreItem[]): PosApiEntrySummary {
  const summary: PosApiEntrySummary = {
    storeCount: items.length,
    preferred: { edge: 0, aws: 0, direct: 0 },
    actual: { edge: 0, aws: 0, direct: 0 },
    fallbackOn: { edge: 0, aws: 0, direct: 0 },
    unsupportedTotal: 0,
  };
  for (const item of items) {
    summary.preferred[item.effectiveMode] += 1;
    summary.unsupportedTotal += item.devices.unsupportedCount;
    for (const entry of POS_API_ENTRY_MODES) {
      const devices = item.devices.byEntry[entry];
      summary.actual[entry] += devices;
      // 走的不是首选线路的设备，都算作「回退到这条线路」
      if (entry !== item.effectiveMode) summary.fallbackOn[entry] += devices;
    }
  }
  return summary;
}

export interface PosApiEntryStoreFilters {
  keyword: string;
  /** 按生效首选筛选 */
  mode?: PosApiEntryMode;
  onlyFallback: boolean;
}

export function filterStores(items: readonly PosApiEntryStoreItem[], filters: PosApiEntryStoreFilters): PosApiEntryStoreItem[] {
  const needle = filters.keyword.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.mode && item.effectiveMode !== filters.mode) return false;
    if (filters.onlyFallback && item.devices.fallbackCount <= 0) return false;
    return !needle || `${item.storeCode} ${item.storeName}`.toLowerCase().includes(needle);
  });
}

export type EntrySegmentKind = "preferred" | "fallback" | "unsupported" | "unknown";

export interface EntrySegment {
  kind: EntrySegmentKind;
  /** preferred 为首选线路；fallback 为回退到的线路；其余为空 */
  entry?: PosApiEntryMode;
  count: number;
}

/**
 * 「设备实际线路」分布条的分段：首选 → 回退到的各线路（按备用顺序）→ 版本过低 → 未上报。
 * 空分段不返回；全部为空时返回空数组（页面显示「—」）。
 */
export function getEntrySegments(item: PosApiEntryStoreItem): EntrySegment[] {
  const preferred = item.effectiveMode;
  const { byEntry, unsupportedCount } = item.devices;
  const segments: EntrySegment[] = [
    { kind: "preferred", entry: preferred, count: byEntry[preferred] },
    ...getFallbackOrder(preferred).map((entry) => ({ kind: "fallback" as const, entry, count: byEntry[entry] })),
    { kind: "unsupported", count: unsupportedCount },
    { kind: "unknown", count: byEntry.unknown },
  ];
  return segments.filter((segment) => segment.count > 0);
}

/** 解析后端的 UTC 时间：没带时区后缀的按 UTC 处理（后端 datetime2 存 UTC）。无效返回 null。 */
export function parseEntryTimestamp(value: string | null | undefined): number | null {
  const iso = parseUtcTimestamp(value);
  if (!iso) return null;
  const timestamp = Date.parse(iso);
  return Number.isNaN(timestamp) ? null : timestamp;
}

export type StoreAttentionKind = "fallback" | "unsupported" | "offline" | "pending";

export interface StoreAttention {
  kind: StoreAttentionKind;
  count?: number;
}

/** 「需要关注」：回退中 / 版本过低 / 离线 / 刚修改等待生效，可同时出现多项。 */
export function getStoreAttention(item: PosApiEntryStoreItem, now: number): StoreAttention[] {
  const result: StoreAttention[] = [];
  if (item.devices.fallbackCount > 0) result.push({ kind: "fallback", count: item.devices.fallbackCount });
  if (item.devices.unsupportedCount > 0) result.push({ kind: "unsupported", count: item.devices.unsupportedCount });
  const offline = item.devices.total - item.devices.online;
  if (offline > 0) result.push({ kind: "offline", count: offline });
  const updatedAt = parseEntryTimestamp(item.updatedAt);
  if (updatedAt !== null && now - updatedAt >= 0 && now - updatedAt < ENTRY_SETTING_PENDING_WINDOW_MS) {
    result.push({ kind: "pending" });
  }
  return result;
}

/** 确认弹层里「N 台均已支持 / 其中 M 台版本过低」所需的合计。 */
export function summarizeTargets(items: readonly PosApiEntryStoreItem[]) {
  const total = items.reduce((sum, item) => sum + item.devices.total, 0);
  const unsupported = items.reduce((sum, item) => sum + item.devices.unsupportedCount, 0);
  return { total, unsupported, supported: Math.max(total - unsupported, 0) };
}

/** 弹层副标题里的分店名：最多列前 3 家，其余折叠成「等 N 家」。 */
export function previewStoreNames(items: readonly PosApiEntryStoreItem[], limit = 3) {
  return {
    names: items.slice(0, limit).map((item) => item.storeName || item.storeCode),
    rest: Math.max(items.length - limit, 0),
  };
}

export type EntryUpdatedLabel =
  /** 今天修改的只显示时间，由界面套「今天 {{time}}」文案 */
  | { kind: "today"; time: string }
  | { kind: "date"; text: string };

/** 「今天 10:42」/「10-23 16:05」：按设备本地时区显示（Web 按浏览器本地时区，同一口径）。 */
export function getEntryUpdatedLabel(value: string | null | undefined, now: number = Date.now()): EntryUpdatedLabel | null {
  const timestamp = parseEntryTimestamp(value);
  if (timestamp === null) return null;
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === new Date(now).toDateString()) return { kind: "today", time };
  return { kind: "date", text: `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}` };
}

// ---------- 勾选与提交前校验 ----------

/** 勾选 / 取消勾选一家分店。 */
export function toggleStoreSelection(selected: readonly string[], storeGuid: string): string[] {
  return selected.includes(storeGuid) ? selected.filter((guid) => guid !== storeGuid) : [...selected, storeGuid];
}

/**
 * 列表刷新后剔除已不存在的勾选，避免批量操作作用到已经不在列表里的分店。
 * 没有变化时返回原数组（引用不变），调用方可以直接拿来做 setState 而不触发多余渲染。
 */
export function pruneStoreSelection(selected: readonly string[], items: readonly PosApiEntryStoreItem[]): readonly string[] {
  if (selected.length === 0) return selected;
  const known = new Set(items.map((item) => item.storeGuid));
  const next = selected.filter((guid) => known.has(guid));
  return next.length === selected.length ? selected : next;
}

export type UpdateTargetProblem = "empty" | "tooMany";

/** 打开确认弹层前的校验：没选分店不处理；超过单次上限要提示分批（与 Web 同一流程）。 */
export function checkUpdateTargets(storeGuids: readonly string[]): UpdateTargetProblem | null {
  if (storeGuids.length === 0) return "empty";
  return storeGuids.length > POS_API_ENTRY_MAX_STORES_PER_UPDATE ? "tooMany" : null;
}
