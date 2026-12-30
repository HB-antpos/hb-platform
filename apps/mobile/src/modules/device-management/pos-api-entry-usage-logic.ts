/**
 * 设备管理页「线路用量」视图的类型与纯逻辑，口径与 Web 后台保持一致
 * （对照 apps/web 的 types/posApiEntry.ts、posApiEntryUsageLogic.ts 与 PosApiEntryUsagePanel.tsx）：
 * 日期运算、范围校验、预设区间、数字格式化、堆叠柱图的几何计算、明细排序。全部是无副作用函数，便于单测。
 */
import type { PosApiEntryMode } from "@/modules/device-management/runtime-presentation";

// ---------- 类型（字段与后端 PosApiEntryUsageDtos / MainApiEntryUsageDtos 一一对应） ----------

/** 统计粒度：日 / 周（周一起算）/ 月（自然月），周和月由后端对日表汇总。 */
export type PosApiEntryUsageGranularity = "day" | "week" | "month";

/** 用量统计里的线路：三条线路 + 识别不出的 unknown（没带线路标记，例如绕过入口服务器的直连）。 */
export type PosApiEntryUsageEntry = PosApiEntryMode | "unknown";

export interface PosApiEntryUsageCounts {
  requests: number;
  /** 4xx 请求数（requests 的子集） */
  status4xx: number;
  /** 5xx 请求数（requests 的子集） */
  status5xx: number;
}

export interface PosApiEntryUsageEntryItem extends PosApiEntryUsageCounts {
  entry: PosApiEntryUsageEntry;
  /** 该线路请求数 / 范围内总请求数，0~1；总数为 0 时为 0 */
  share: number;
}

export interface PosApiEntryUsageBucket {
  /** 桶起始日 yyyy-MM-dd（日=当天，周=周一，月=1 号），也是桶的唯一键 */
  bucketStart: string;
  /** 桶结束日（含） */
  bucketEnd: string;
  /** 首尾不完整的周 / 月：只汇总了查询范围内的日期 */
  partial: boolean;
  total: PosApiEntryUsageCounts;
  /** 固定四项：edge / aws / direct / unknown */
  entries: PosApiEntryUsageEntryItem[];
}

export interface PosApiEntryUsageStore {
  /** 空串＝未归属分店（未鉴权请求，如健康检查） */
  storeCode: string;
  storeName: string;
  total: PosApiEntryUsageCounts;
  entries: PosApiEntryUsageEntryItem[];
}

export interface PosApiEntryUsageResult {
  startDate: string;
  endDate: string;
  granularity: PosApiEntryUsageGranularity;
  timeZone: string;
  storeCode: string;
  total: PosApiEntryUsageCounts;
  entries: PosApiEntryUsageEntryItem[];
  buckets: PosApiEntryUsageBucket[];
  stores: PosApiEntryUsageStore[];
}

export interface PosApiEntryUsageQuery {
  /** yyyy-MM-dd（悉尼日期，含） */
  startDate: string;
  /** yyyy-MM-dd（悉尼日期，含） */
  endDate: string;
  granularity: PosApiEntryUsageGranularity;
  /** 不传＝全部可见分店 */
  storeCode?: string;
}

/** 主 API 请求的客户端类别（后端按 User-Agent 粗分）：web＝浏览器，app＝员工 App，other＝脚本 / 监控 / 其余。 */
export type MainApiClientKind = "web" | "app" | "other";

/** 某一客户端类别在范围内的合计；share＝占范围内总请求数（0~1），entries 里的 share 以该类别自身请求数为分母。 */
export interface MainApiEntryUsageClientKindItem {
  clientKind: MainApiClientKind;
  total: PosApiEntryUsageCounts;
  share: number;
  entries: PosApiEntryUsageEntryItem[];
}

export interface MainApiEntryUsageResult {
  startDate: string;
  endDate: string;
  granularity: PosApiEntryUsageGranularity;
  timeZone: string;
  /** 生效的客户端类别筛选；空串＝全部 */
  clientKind: string;
  total: PosApiEntryUsageCounts;
  entries: PosApiEntryUsageEntryItem[];
  buckets: PosApiEntryUsageBucket[];
  /** 固定三项：web / app / other */
  clientKinds: MainApiEntryUsageClientKindItem[];
}

export interface MainApiEntryUsageQuery {
  startDate: string;
  endDate: string;
  granularity: PosApiEntryUsageGranularity;
  /** 不传＝全部类别 */
  clientKind?: MainApiClientKind;
}

// ---------- 常量 ----------

export const USAGE_GRANULARITIES: readonly PosApiEntryUsageGranularity[] = ["day", "week", "month"];

/** 线路的固定输出 / 堆叠顺序（自下而上）：三条线路在前，识别不出的 unknown 最后。 */
export const POS_API_ENTRY_USAGE_ENTRIES: readonly PosApiEntryUsageEntry[] = ["edge", "aws", "direct", "unknown"];

/** 客户端类别的固定输出顺序（与后端 MainApiClientKinds.All 一致）。 */
export const MAIN_API_CLIENT_KINDS: readonly MainApiClientKind[] = ["web", "app", "other"];

/** 与后端 PosApiEntryUsageService.MaxRangeDays 一致：查询范围（含首尾）最多 400 天。 */
export const POS_API_ENTRY_USAGE_MAX_RANGE_DAYS = 400;

/** 自动刷新间隔，与 Web 一致（数据约每分钟更新一次）。 */
export const POS_API_ENTRY_USAGE_REFRESH_INTERVAL_MS = 60_000;

/** 明细每次多显示多少行（Web 表格每页 20 行）。 */
export const USAGE_DETAIL_PAGE_SIZE = 20;

// ---------- 日期（全部按 yyyy-MM-dd 日历日运算，不碰设备本地时区） ----------

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** 解析成 UTC 零点的毫秒数：用 UTC 做日历运算，避开夏令时和设备时区造成的 ±1 天误差；非法日期返回 null。 */
function parseIsoDay(value: string): number | null {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  // 2026-02-30 会被 Date 滚动成 3 月 2 日：往回比对一次年月日，滚动过的就是非法日期
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? time : null;
}

function formatIsoDay(time: number): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function isValidIsoDate(value: string): boolean {
  return parseIsoDay(value) !== null;
}

export function addDays(value: string, days: number): string {
  const time = parseIsoDay(value);
  return time === null ? value : formatIsoDay(time + days * MS_PER_DAY);
}

/** 含首尾的天数；任一端非法返回 0。 */
export function countDaysInclusive(start: string, end: string): number {
  const from = parseIsoDay(start);
  const to = parseIsoDay(end);
  return from === null || to === null ? 0 : Math.round((to - from) / MS_PER_DAY) + 1;
}

/** 周一起算的周起始日（与后端一致）。 */
export function startOfWeek(value: string): string {
  const time = parseIsoDay(value);
  if (time === null) return value;
  const dayOfWeek = new Date(time).getUTCDay(); // 0=周日
  return formatIsoDay(time - ((dayOfWeek + 6) % 7) * MS_PER_DAY);
}

export function startOfMonth(value: string): string {
  return isValidIsoDate(value) ? `${value.slice(0, 7)}-01` : value;
}

function addMonths(value: string, months: number): string {
  const time = parseIsoDay(value);
  if (time === null) return value;
  const date = new Date(time);
  return formatIsoDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

let sydneyDateFormatter: Intl.DateTimeFormat | null | undefined;

/**
 * 悉尼「今天」：整个面板的日期口径与后端一致，不用设备本地日期。
 * 运行环境的 Intl 不支持时区时按固定 UTC+10 估算（夏令时期间午夜后的 1 小时内会少算一天，只影响默认范围的结束日）。
 */
export function getSydneyToday(now: Date = new Date()): string {
  if (sydneyDateFormatter === undefined) {
    try {
      sydneyDateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {
      sydneyDateFormatter = null;
    }
  }
  if (sydneyDateFormatter) {
    try {
      const parts: Record<string, string> = {};
      for (const part of sydneyDateFormatter.formatToParts(now)) parts[part.type] = part.value;
      const text = `${parts.year}-${parts.month}-${parts.day}`;
      if (isValidIsoDate(text)) return text;
    } catch {
      // 落到下面的固定偏移估算
    }
  }
  return formatIsoDay(now.getTime() + 10 * 3_600_000);
}

// ---------- 范围 ----------

export interface UsageRange {
  startDate: string;
  endDate: string;
}

/**
 * 各粒度的默认范围（结束日都是悉尼「今天」）：
 * 日＝最近 30 天；周＝最近 12 个周（起点对齐到周一，首周是完整周）；月＝最近 12 个月（起点对齐到月初）。
 */
export function getDefaultUsageRange(granularity: PosApiEntryUsageGranularity, today: string): UsageRange {
  if (granularity === "week") return { startDate: addDays(startOfWeek(today), -11 * 7), endDate: today };
  if (granularity === "month") return { startDate: addMonths(startOfMonth(today), -11), endDate: today };
  return { startDate: addDays(today, -29), endDate: today };
}

export type UsageRangeProblem = "invalid" | "reversed" | "tooLarge";

/** 校验起止日期：格式、先后、跨度（含首尾不超过 400 天，与后端一致）；通过返回 null。 */
export function validateUsageRange(startDate: string, endDate: string): UsageRangeProblem | null {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) return "invalid";
  if (startDate > endDate) return "reversed";
  return countDaysInclusive(startDate, endDate) > POS_API_ENTRY_USAGE_MAX_RANGE_DAYS ? "tooLarge" : null;
}

export type UsagePresetKey = "last7" | "last30" | "last90" | "thisMonth" | "lastMonth" | "last12Months";

export interface UsagePreset extends UsageRange {
  key: UsagePresetKey;
}

/** 快捷区间，结束日不超过悉尼今天。last12Months 取最近 365 天，仍在 400 天上限内。 */
export function buildUsagePresets(today: string): UsagePreset[] {
  const thisMonthStart = startOfMonth(today);
  const lastMonthStart = addMonths(thisMonthStart, -1);
  return [
    { key: "last7", startDate: addDays(today, -6), endDate: today },
    { key: "last30", startDate: addDays(today, -29), endDate: today },
    { key: "last90", startDate: addDays(today, -89), endDate: today },
    { key: "thisMonth", startDate: thisMonthStart, endDate: today },
    { key: "lastMonth", startDate: lastMonthStart, endDate: addDays(thisMonthStart, -1) },
    { key: "last12Months", startDate: addDays(today, -364), endDate: today },
  ];
}

/** 当前范围正好等于哪个快捷区间（用来点亮对应的快捷项）；都不等返回 null。 */
export function findMatchingPreset(range: UsageRange, presets: readonly UsagePreset[]): UsagePresetKey | null {
  return presets.find((preset) => preset.startDate === range.startDate && preset.endDate === range.endDate)?.key ?? null;
}

// ---------- 格式化 ----------

/** 千分位整数（1,234,567）；不依赖 Intl.NumberFormat，各端输出一致。 */
export function formatCount(value: number): string {
  const rounded = Number.isFinite(value) ? Math.round(value) : 0;
  const digits = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return rounded < 0 ? `-${digits}` : digits;
}

/** 占比：0 显示「0%」；非 0 但不足 0.1% 显示「<0.1%」，避免一条真实存在的线路被四舍五入成 0。 */
export function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return "0%";
  if (share < 0.001) return "<0.1%";
  const percent = share * 100;
  return `${percent >= 99.95 ? "100" : percent.toFixed(1).replace(/\.0$/, "")}%`;
}

/** 5xx 占请求数的比例，沿用占比格式；没有请求时为「—」。 */
export function formatErrorRate(counts: PosApiEntryUsageCounts): string {
  return counts.requests > 0 ? formatShare(counts.status5xx / counts.requests) : "—";
}

/** 图表横轴短标签：日/周＝MM-DD，月＝YYYY-MM。 */
export function formatBucketAxisLabel(bucketStart: string, granularity: PosApiEntryUsageGranularity): string {
  return granularity === "month" ? bucketStart.slice(0, 7) : bucketStart.slice(5);
}

/** 明细 / 提示里的完整桶名：日＝完整日期，周＝「起 ~ 止」，月＝YYYY-MM。 */
export function formatBucketTitle(
  bucket: Pick<PosApiEntryUsageBucket, "bucketStart" | "bucketEnd">,
  granularity: PosApiEntryUsageGranularity,
): string {
  if (granularity === "day") return bucket.bucketStart;
  if (granularity === "month") return bucket.bucketStart.slice(0, 7);
  return `${bucket.bucketStart} ~ ${bucket.bucketEnd}`;
}

/** 取某条线路的用量；后端 / 归一化保证四项齐全，缺失时按 0 兜底。 */
export function findUsageEntry(entries: readonly PosApiEntryUsageEntryItem[], entry: PosApiEntryUsageEntry): PosApiEntryUsageEntryItem {
  return entries.find((item) => item.entry === entry) ?? { entry, requests: 0, status4xx: 0, status5xx: 0, share: 0 };
}

// ---------- 明细排序（对应 Web 表格各列的排序） ----------

/** 可排序的列：合计 / 4xx / 5xx / 某条线路的请求数；kindShare 只用于客户端明细的「占总请求」。 */
export type UsageSortKey = "total" | "status4xx" | "status5xx" | "kindShare" | PosApiEntryUsageEntry;

export interface UsageSort {
  key: UsageSortKey;
  direction: "desc" | "asc";
}

interface UsageSortableRow {
  total: PosApiEntryUsageCounts;
  entries: readonly PosApiEntryUsageEntryItem[];
  share?: number;
}

function getUsageSortValue(row: UsageSortableRow, key: UsageSortKey): number {
  if (key === "total") return row.total.requests;
  if (key === "status4xx") return row.total.status4xx;
  if (key === "status5xx") return row.total.status5xx;
  if (key === "kindShare") return row.share ?? 0;
  return findUsageEntry(row.entries, key).requests;
}

/** 按某一列排序；sort 为 null 时保持传入顺序。数值相同的行保持原有先后（稳定排序）。 */
export function sortUsageRows<T extends UsageSortableRow>(rows: readonly T[], sort: UsageSort | null): T[] {
  if (!sort) return [...rows];
  const sign = sort.direction === "asc" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: getUsageSortValue(row, sort.key) }))
    .sort((left, right) => (left.value - right.value) * sign || left.index - right.index)
    .map((item) => item.row);
}

/** 点排序项：没选 → 从大到小 → 从小到大 → 取消（回到默认顺序）；点别的列从「从大到小」重新开始。 */
export function cycleUsageSort(current: UsageSort | null, key: UsageSortKey): UsageSort | null {
  if (!current || current.key !== key) return { key, direction: "desc" };
  return current.direction === "desc" ? { key, direction: "asc" } : null;
}

// ---------- 堆叠柱图几何 ----------

export interface ChartSegment {
  entry: PosApiEntryUsageEntry;
  requests: number;
  y: number;
  height: number;
}

export interface ChartBar {
  bucketStart: string;
  total: number;
  x: number;
  width: number;
  segments: ChartSegment[];
  /** 是否在横轴上标注日期（桶很多时隔几个标一个，避免文字叠在一起） */
  showLabel: boolean;
}

export interface ChartTick {
  value: number;
  y: number;
}

export interface StackedChartModel {
  bars: ChartBar[];
  ticks: ChartTick[];
  /** 纵轴上限（刻度间隔 × 4） */
  max: number;
  plot: { left: number; top: number; width: number; height: number };
}

export interface StackedChartLayout {
  width: number;
  height: number;
  padLeft?: number;
  padRight?: number;
  padTop?: number;
  padBottom?: number;
  /** 横轴最多标多少个日期（默认 12；手机上图窄，按每个标签占用的宽度另算） */
  maxLabels?: number;
}

/** 向上取整到 1 / 2 / 5 × 10^k（至少为 1）：用作纵轴刻度间隔，保证刻度都是整数且好读。 */
export function niceStep(value: number): number {
  if (!Number.isFinite(value) || value <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

/**
 * 把时间桶换算成堆叠柱的矩形。纵轴从 0 起分 4 格，刻度间隔取 1 / 2 / 5 × 10^k（所以刻度都是整数），上限＝间隔 × 4；
 * 每根柱子按 POS_API_ENTRY_USAGE_ENTRIES 自下而上叠，高度为 0 的线路不产生矩形；
 * 横轴标签最多 maxLabels 个（桶多时隔几根标一个，从第一根起），避免文字叠在一起。
 */
export function buildStackedChart(buckets: readonly PosApiEntryUsageBucket[], layout: StackedChartLayout): StackedChartModel {
  const padLeft = layout.padLeft ?? 48;
  const padRight = layout.padRight ?? 12;
  const padTop = layout.padTop ?? 12;
  const padBottom = layout.padBottom ?? 28;
  const plot = {
    left: padLeft,
    top: padTop,
    width: Math.max(1, layout.width - padLeft - padRight),
    height: Math.max(1, layout.height - padTop - padBottom),
  };
  const maxRequests = Math.max(0, ...buckets.map((bucket) => bucket.total.requests));
  const tickStep = niceStep(maxRequests / 4);
  const max = tickStep * 4;
  const step = buckets.length > 0 ? plot.width / buckets.length : plot.width;
  const barWidth = Math.max(1, step * 0.72);
  const labelEvery = Math.max(1, Math.ceil(buckets.length / Math.max(1, layout.maxLabels ?? 12)));

  const bars = buckets.map<ChartBar>((bucket, index) => {
    let stacked = 0;
    const segments: ChartSegment[] = [];
    for (const entry of POS_API_ENTRY_USAGE_ENTRIES) {
      const requests = bucket.entries.find((item) => item.entry === entry)?.requests ?? 0;
      if (requests <= 0) continue;
      const height = (requests / max) * plot.height;
      stacked += requests;
      // y 是矩形上边缘：柱顶位置减去本段高度
      segments.push({ entry, requests, y: plot.top + plot.height - (stacked / max) * plot.height, height });
    }
    return {
      bucketStart: bucket.bucketStart,
      total: bucket.total.requests,
      x: plot.left + index * step + (step - barWidth) / 2,
      width: barWidth,
      segments,
      showLabel: index % labelEvery === 0,
    };
  });

  const ticks = [0, 1, 2, 3, 4].map<ChartTick>((i) => {
    const value = tickStep * i;
    return { value, y: plot.top + plot.height - (value / max) * plot.height };
  });
  return { bars, ticks, max, plot };
}

/** 手机上每根柱子至少占多宽：再窄就点不中了。 */
// 取 8：默认的「近 30 天」在 375pt 宽的手机上也能一屏铺满，不用横滑就看得到今天；
// 点选按整格换算（不是按柱子本身），柱子细一点不影响点中。
export const USAGE_CHART_MIN_BAR_STEP = 8;

/**
 * 图表画布宽度：桶少时铺满容器；桶多（如按日查 90 天）时按每根柱子的最小宽度撑开，外层横向滚动
 * （对应 Web 窄屏下图表自身横向滚动）。
 */
export function getUsageChartWidth(containerWidth: number, bucketCount: number, horizontalPadding: number): number {
  return Math.max(containerWidth, Math.ceil(horizontalPadding + bucketCount * USAGE_CHART_MIN_BAR_STEP));
}
