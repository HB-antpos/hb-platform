/**
 * 「收银入口」修改与「线路用量」查询的接口层，路由与后端
 * PosApiEntryController / PosApiEntryUsageController / MainApiEntryUsageController 一致（移动端 baseURL 已含 /api）。
 * 查看权限 DeviceRegistration.View，修改权限 DeviceRegistration.Manage。
 * 读取分店列表的 fetchPosApiEntryStores 在 api.ts（设备卡片也在用），这里不重复。
 */
import {
  MAIN_API_CLIENT_KINDS,
  POS_API_ENTRY_USAGE_ENTRIES,
  type MainApiClientKind,
  type MainApiEntryUsageClientKindItem,
  type MainApiEntryUsageQuery,
  type MainApiEntryUsageResult,
  type PosApiEntryUsageBucket,
  type PosApiEntryUsageCounts,
  type PosApiEntryUsageEntry,
  type PosApiEntryUsageEntryItem,
  type PosApiEntryUsageGranularity,
  type PosApiEntryUsageQuery,
  type PosApiEntryUsageResult,
  type PosApiEntryUsageStore,
} from "@/modules/device-management/pos-api-entry-usage-logic";
import { normalizePosApiEntryMode, type PosApiEntryMode } from "@/modules/device-management/runtime-presentation";

async function getApiClient() {
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 后端统一包一层 { success, data }；兼容直接返回数据体的情况。 */
function unwrapData(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload);
  const data = root.data ?? root.Data;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : root;
}

/** 计数：只认正数并取整，缺失 / 负数 / 非数字一律按 0。 */
function count(value: unknown): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ---------- 修改首选入口 ----------

export interface PosApiEntryUpdateResult {
  /** 实际写库的分店数（首选与原值不同的） */
  updated: number;
  /** 本来就是目标线路而跳过的分店数 */
  skipped: number;
}

/** PUT 请求体，对应后端 PosApiEntryUpdateRequestDto：{ storeGuids: string[], mode: "edge" | "aws" | "direct" }。 */
export function buildPosApiEntryUpdateBody(storeGuids: readonly string[], mode: PosApiEntryMode) {
  return { storeGuids: [...storeGuids], mode };
}

export function normalizePosApiEntryUpdateResult(payload: unknown): PosApiEntryUpdateResult {
  const data = unwrapData(payload);
  return { updated: count(data.updated ?? data.Updated), skipped: count(data.skipped ?? data.Skipped) };
}

/** 批量设置首选入口（整批原子：任何一家越权 / 不存在都会整批失败）；返回实际更新与跳过的家数。 */
export async function updatePosApiEntryStores(
  storeGuids: readonly string[],
  mode: PosApiEntryMode,
): Promise<PosApiEntryUpdateResult> {
  const apiClient = await getApiClient();
  const response = await apiClient.put("/react/v1/pos-api-entry/stores", buildPosApiEntryUpdateBody(storeGuids, mode));
  return normalizePosApiEntryUpdateResult(response.data);
}

// ---------- 线路用量 ----------

/** 未知值并入 unknown，保证展示的请求总数与后端一致。 */
export function normalizePosApiEntryUsageEntry(value: unknown): PosApiEntryUsageEntry {
  return normalizePosApiEntryMode(value) ?? "unknown";
}

function normalizeGranularity(value: unknown, fallback: PosApiEntryUsageGranularity): PosApiEntryUsageGranularity {
  return value === "day" || value === "week" || value === "month" ? value : fallback;
}

function normalizeCounts(raw: unknown): PosApiEntryUsageCounts {
  const record = asRecord(raw);
  return { requests: count(record.requests), status4xx: count(record.status4xx), status5xx: count(record.status5xx) };
}

/**
 * 把后端返回的 entries 规整成固定四项（缺的补 0、重复的 / 未知的并入对应项），
 * 这样图表和明细永远拿到「edge, aws, direct, unknown」四个格子，不用再判空。
 */
function normalizeUsageEntries(raw: unknown): PosApiEntryUsageEntryItem[] {
  const merged = new Map<PosApiEntryUsageEntry, PosApiEntryUsageCounts>(
    POS_API_ENTRY_USAGE_ENTRIES.map((entry) => [entry, { requests: 0, status4xx: 0, status5xx: 0 }]),
  );
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const target = merged.get(normalizePosApiEntryUsageEntry(record.entry))!;
      const counts = normalizeCounts(record);
      target.requests += counts.requests;
      target.status4xx += counts.status4xx;
      target.status5xx += counts.status5xx;
    }
  }
  const total = [...merged.values()].reduce((sum, counts) => sum + counts.requests, 0);
  return POS_API_ENTRY_USAGE_ENTRIES.map((entry) => {
    const counts = merged.get(entry)!;
    // share 以规整后的数据为准重新计算，不信任后端传来的值（并入 unknown 后后端的 share 可能对不上）
    return { entry, ...counts, share: total > 0 ? counts.requests / total : 0 };
  });
}

function normalizeUsageBucket(raw: unknown): PosApiEntryUsageBucket | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const bucketStart = text(record.bucketStart);
  if (!bucketStart) return null;
  return {
    bucketStart,
    bucketEnd: text(record.bucketEnd) || bucketStart,
    partial: record.partial === true,
    total: normalizeCounts(record.total),
    entries: normalizeUsageEntries(record.entries),
  };
}

function normalizeUsageBuckets(raw: unknown): PosApiEntryUsageBucket[] {
  return (Array.isArray(raw) ? raw : [])
    .map(normalizeUsageBucket)
    .filter((bucket): bucket is PosApiEntryUsageBucket => bucket !== null);
}

function normalizeUsageStore(raw: unknown): PosApiEntryUsageStore | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  return {
    storeCode: text(record.storeCode),
    storeName: text(record.storeName),
    total: normalizeCounts(record.total),
    entries: normalizeUsageEntries(record.entries),
  };
}

export function normalizePosApiEntryUsage(payload: unknown, query: PosApiEntryUsageQuery): PosApiEntryUsageResult {
  const record = unwrapData(payload);
  return {
    // 后端回显实际生效的起止日期与粒度；旧后端没回显时用请求值
    startDate: text(record.startDate) || query.startDate,
    endDate: text(record.endDate) || query.endDate,
    granularity: normalizeGranularity(record.granularity, query.granularity),
    timeZone: text(record.timeZone) || "Australia/Sydney",
    storeCode: text(record.storeCode),
    total: normalizeCounts(record.total),
    entries: normalizeUsageEntries(record.entries),
    buckets: normalizeUsageBuckets(record.buckets),
    stores: (Array.isArray(record.stores) ? record.stores : [])
      .map(normalizeUsageStore)
      .filter((store): store is PosApiEntryUsageStore => store !== null),
  };
}

/** 查询参数：没选分店时不带 storeCode（后端按「全部可见分店」处理）。 */
export function buildPosApiEntryUsageParams(query: PosApiEntryUsageQuery) {
  return {
    startDate: query.startDate,
    endDate: query.endDate,
    granularity: query.granularity,
    ...(query.storeCode ? { storeCode: query.storeCode } : {}),
  };
}

/** 收银端 POS API：按日 / 周 / 月汇总各线路的请求数、4xx、5xx 与占比，另含分店明细；日期为悉尼日期。 */
export async function fetchPosApiEntryUsage(query: PosApiEntryUsageQuery): Promise<PosApiEntryUsageResult> {
  const apiClient = await getApiClient();
  const response = await apiClient.get("/react/v1/pos-api-entry/usage", { params: buildPosApiEntryUsageParams(query) });
  return normalizePosApiEntryUsage(response.data, query);
}

// ---------- 主 API（Web 后台 + 员工 App）线路用量 ----------
// 与收银端用量同构，但没有分店维度，改为按客户端类别拆分。

/** 未知值并入 other：旧后端或后端新增类别时不崩，请求数也不丢。 */
export function normalizeMainApiClientKind(value: unknown): MainApiClientKind {
  if (typeof value !== "string") return "other";
  const normalized = value.trim().toLowerCase();
  return normalized === "web" || normalized === "app" ? normalized : "other";
}

/** 规整成固定 web / app / other 三项（缺的补 0、重复 / 未知的并入对应项）；share 以规整后的总请求数重新计算。 */
function normalizeClientKinds(raw: unknown): MainApiEntryUsageClientKindItem[] {
  const merged = new Map<MainApiClientKind, { total: PosApiEntryUsageCounts; entries: unknown[] }>(
    MAIN_API_CLIENT_KINDS.map((kind) => [kind, { total: { requests: 0, status4xx: 0, status5xx: 0 }, entries: [] }]),
  );
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const target = merged.get(normalizeMainApiClientKind(record.clientKind))!;
      const counts = normalizeCounts(record.total);
      target.total.requests += counts.requests;
      target.total.status4xx += counts.status4xx;
      target.total.status5xx += counts.status5xx;
      if (Array.isArray(record.entries)) target.entries.push(...record.entries);
    }
  }
  const grandTotal = [...merged.values()].reduce((sum, item) => sum + item.total.requests, 0);
  return MAIN_API_CLIENT_KINDS.map((clientKind) => {
    const item = merged.get(clientKind)!;
    return {
      clientKind,
      total: item.total,
      share: grandTotal > 0 ? item.total.requests / grandTotal : 0,
      entries: normalizeUsageEntries(item.entries),
    };
  });
}

export function normalizeMainApiEntryUsage(payload: unknown, query: MainApiEntryUsageQuery): MainApiEntryUsageResult {
  const record = unwrapData(payload);
  return {
    startDate: text(record.startDate) || query.startDate,
    endDate: text(record.endDate) || query.endDate,
    granularity: normalizeGranularity(record.granularity, query.granularity),
    timeZone: text(record.timeZone) || "Australia/Sydney",
    clientKind: text(record.clientKind),
    total: normalizeCounts(record.total),
    entries: normalizeUsageEntries(record.entries),
    buckets: normalizeUsageBuckets(record.buckets),
    clientKinds: normalizeClientKinds(record.clientKinds),
  };
}

/** 查询参数：没选客户端类别时不带 clientKind（后端按「全部类别」处理）。 */
export function buildMainApiEntryUsageParams(query: MainApiEntryUsageQuery) {
  return {
    startDate: query.startDate,
    endDate: query.endDate,
    granularity: query.granularity,
    ...(query.clientKind ? { clientKind: query.clientKind } : {}),
  };
}

/** 主 API：按日 / 周 / 月汇总各线路的请求数、4xx、5xx 与占比，另按客户端类别拆分；日期为悉尼日期。 */
export async function fetchMainApiEntryUsage(query: MainApiEntryUsageQuery): Promise<MainApiEntryUsageResult> {
  const apiClient = await getApiClient();
  const response = await apiClient.get("/react/v1/main-api-entry/usage", { params: buildMainApiEntryUsageParams(query) });
  return normalizeMainApiEntryUsage(response.data, query);
}
