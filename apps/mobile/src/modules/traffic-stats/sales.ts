// 营业额 / 客单数的口径（纯函数，Node 下可测）。
//
// - 只有 overview.salesIncluded 为 true（后端按「营业额报表」权限决定）时页面才出现这些数字。
// - 收银统计整点和半点才刷新，比客流慢：今天只把「收银统计最近一次发布时刻所在小时之前」的小时算作完整
//   （14:02 发布 → 0–13 点完整），且不晚于客流已结束的小时；没统计完整的小时页面显示「—」，不拿去比涨跌。
// - 周 / 月与客流用同一组「已结束的日子」比；对照值旁边放的是对照期整段的合计（上周二全天 / 上周全周）。
import { formatMoney, formatWholeMoney } from "@/modules/reports/format";
import {
  HOURS_PER_DAY,
  buildDailyChart,
  buildHourlyChart,
  buildHourlyChartFrom,
  completedDayIndexes,
  completedHourCount,
  formatCount,
  hourlyVisits,
  toPercent,
  visibleHourlyVisits,
  type CompareBasis,
  type DailyChartModel,
  type HourlyChartModel,
} from "./metrics";
import { isFutureDate, parseAsOf } from "./period";
import type { TrafficDay, TrafficHour, TrafficOverview, TrafficSales } from "./types";

export type TrafficMetric = "visits" | "sales" | "orders";
export const TRAFFIC_METRICS: readonly TrafficMetric[] = ["visits", "sales", "orders"];

function salesValue(sales: TrafficSales | null, metric: "sales" | "orders"): number {
  if (!sales) return 0;
  return metric === "sales" ? sales.amount : sales.orderCount;
}

/** 这一项有没有收银记录（有金额或有单）：用来区分「真没生意」和「还没统计」。 */
function hasSales(sales: TrafficSales | null): boolean {
  return sales !== null && (sales.amount !== 0 || sales.orderCount > 0);
}

export function hourMetricValue(item: TrafficHour, metric: TrafficMetric): number {
  return metric === "visits" ? item.counts.visitCount : salesValue(item.sales, metric);
}

export function dayMetricValue(day: TrafficDay, metric: TrafficMetric): number {
  return metric === "visits" ? day.counts.visitCount : salesValue(day.sales, metric);
}

/**
 * 今天营业额已统计完整的小时数（0–N-1 点完整）。历史日为 24。
 * 取「收银统计最近一次发布时刻的小时」与「客流已结束的小时」中较小的；今天还没发布过（或读不到发布时刻）则为 0。
 */
export function completedSalesHourCount(overview: TrafficOverview): number {
  const visits = completedHourCount(overview);
  if (overview.period !== "day" || !overview.isCurrent) return visits;
  const updated = overview.salesUpdatedLocal ? parseAsOf(overview.salesUpdatedLocal) : null;
  if (!updated || updated.date !== overview.today) return 0;
  return Math.min(visits, updated.hour);
}

/**
 * 今天第 hour 点在表格 / 曲线上显示的营业额或客单数：
 * 已统计完整 → 数值（没有记录就是 0）；还没统计完整、但已有部分数 → 数值（不比涨跌）；否则 null（显示「—」）。
 * 历史日全部按完整处理。
 */
export function hourSalesDisplay(overview: TrafficOverview, hour: number, metric: "sales" | "orders"): number | null {
  const item = overview.current.hours[hour];
  if (!item) return null;
  if (!overview.isCurrent) return salesValue(item.sales, metric);
  if (hour < completedSalesHourCount(overview)) return salesValue(item.sales, metric);
  const liveHour = parseAsOf(overview.asOfLocal)?.hour ?? -1;
  if (hour > liveHour) return null;
  return hasSales(item.sales) ? salesValue(item.sales, metric) : null;
}

/** 今天这一小时的营业额是否已统计完整（完整才画涨跌箭头）。 */
export function isSalesHourComplete(overview: TrafficOverview, hour: number): boolean {
  return !overview.isCurrent || hour < completedSalesHourCount(overview);
}

/** 周 / 月某一天的营业额或客单数：今天之后为 null；今天是「至今」（不比涨跌）。 */
export function daySalesDisplay(overview: TrafficOverview, day: TrafficDay, metric: "sales" | "orders"): number | null {
  if (overview.isCurrent && isFutureDate(day.date, overview.today)) return null;
  return salesValue(day.sales, metric);
}

// ───────────── 曲线 ─────────────

/**
 * 按所选数据画的「今天」分时曲线。横轴由人次与营业额两组一起决定（切换时不跳）；
 * 营业额 / 客单数只画到已有数的小时：还没统计完整但已有部分数的那一小时画成虚线末段。
 */
export function buildMetricHourlyChart(overview: TrafficOverview, metric: TrafficMetric): HourlyChartModel {
  if (!overview.salesIncluded) return buildHourlyChart(overview);
  const visits = visibleHourlyVisits(overview);
  const visitsPrevious = hourlyVisits(overview.previous.hours);
  const amounts = overview.current.hours.map((item) => hourSalesDisplay(overview, item.hour, "sales"));
  const amountsPrevious = overview.previous.hours.map((item) => salesValue(item.sales, "sales"));
  const windowSeries = [visits, visitsPrevious, amounts, amountsPrevious];
  if (metric === "visits") {
    const liveHour = overview.isCurrent ? (parseAsOf(overview.asOfLocal)?.hour ?? null) : null;
    return buildHourlyChartFrom(overview, visits, visitsPrevious, liveHour, windowSeries);
  }
  const current = overview.current.hours.map((item) => hourSalesDisplay(overview, item.hour, metric));
  const previous = overview.previous.hours.map((item) => salesValue(item.sales, metric));
  const through = completedSalesHourCount(overview);
  const partialHour = overview.isCurrent && current[through] != null ? through : null;
  return buildHourlyChartFrom(overview, current, previous, partialHour, windowSeries);
}

/** 按所选数据画的周 / 月每日曲线：今天是「至今」（虚线末段），今天之后为空。 */
export function buildMetricDailyChart(overview: TrafficOverview, metric: TrafficMetric): DailyChartModel {
  const base = buildDailyChart(overview);
  if (metric === "visits" || !overview.salesIncluded) return base;
  return {
    ...base,
    current: overview.current.days.map((day) => daySalesDisplay(overview, day, metric)),
    previous: overview.current.days.map((_, index) => {
      const day = overview.previous.days[index];
      return day ? salesValue(day.sales, metric) : null;
    }),
  };
}

// ───────────── 汇总卡 ─────────────

export interface CompareValue {
  current: number;
  previous: number;
  /** 对照为 0 时为 null（不显示百分比）。 */
  percent: number | null;
}

export interface SalesCompare {
  /** 与营业额同一段时间的进店人次（算「每 100 人次成交几单」用，不是汇总卡上的人次涨跌）。 */
  visits: CompareValue;
  amount: CompareValue;
  orders: CompareValue;
  basis: CompareBasis;
}

function compareValue(current: number, previous: number): CompareValue {
  return { current, previous, percent: toPercent(current, previous) };
}

/** 营业额 / 客单数涨跌：今天比到收银统计完整的小时；周 / 月比已结束的日子（与客流同一组）。没有可比的时间返回 null。 */
export function resolveSalesCompare(overview: TrafficOverview): SalesCompare | null {
  if (!overview.salesIncluded) return null;

  if (overview.period === "day") {
    const through = completedSalesHourCount(overview);
    if (through <= 0) return null;
    const sum = (hours: readonly TrafficHour[], metric: TrafficMetric) =>
      hours.slice(0, through).reduce((total, item) => total + hourMetricValue(item, metric), 0);
    const { current, previous } = overview;
    return {
      visits: compareValue(sum(current.hours, "visits"), sum(previous.hours, "visits")),
      amount: compareValue(sum(current.hours, "sales"), sum(previous.hours, "sales")),
      orders: compareValue(sum(current.hours, "orders"), sum(previous.hours, "orders")),
      basis: overview.isCurrent && through < HOURS_PER_DAY ? { kind: "hours", throughHour: through } : { kind: "full" },
    };
  }

  const indexes = completedDayIndexes(overview).filter((index) => index < overview.previous.days.length);
  if (indexes.length === 0) return null;
  const sum = (days: readonly TrafficDay[], metric: TrafficMetric) =>
    indexes.reduce((total, index) => total + dayMetricValue(days[index], metric), 0);
  const { current, previous } = overview;
  return {
    visits: compareValue(sum(current.days, "visits"), sum(previous.days, "visits")),
    amount: compareValue(sum(current.days, "sales"), sum(previous.days, "sales")),
    orders: compareValue(sum(current.days, "orders"), sum(previous.days, "orders")),
    basis: overview.isCurrent ? { kind: "days", days: indexes.length } : { kind: "full" },
  };
}

/** 每 100 人次成交几单（取整）；没有人次返回 null。人次是摄像机估算，这个数只适合看趋势。 */
export function ordersPer100Visits(orders: number, visits: number): number | null {
  return visits > 0 ? Math.round((orders / visits) * 100) : null;
}

/** 客单价；没有单返回 null。 */
export function averageOrderValue(amount: number, orders: number): number | null {
  return orders > 0 ? amount / orders : null;
}

// ───────────── 格式 ─────────────

/** 明细表 / 提示框里的数值：人次、客单数用千分位整数，营业额到元。 */
export function formatMetricValue(metric: TrafficMetric, value: number): string {
  return metric === "sales" ? formatWholeMoney(value) : formatCount(value);
}

/** 客单价到分：$18.17。 */
export function formatAverageOrderValue(value: number): string {
  return formatMoney(value);
}

/** 营业额纵轴刻度：0 / $500 / $1k / $2.5k / $30k。 */
export function formatMoneyTick(value: number): string {
  if (value === 0) return "0";
  if (Math.abs(value) >= 1000) return `$${Math.round((value / 1000) * 10) / 10}k`;
  return `$${Math.round(value)}`;
}

/** 两个已取整的数比大小：明细表的涨跌箭头（显示一样的数就不画箭头）。 */
export function trendOf(current: number | null, previous: number | null): "up" | "down" | null {
  if (current === null || previous === null) return null;
  const a = Math.round(current);
  const b = Math.round(previous);
  return a > b ? "up" : a < b ? "down" : null;
}

/** 收银统计最近发布时刻的展示：今天只写时间，否则带日期（统计停更时能看出来）。 */
export function salesUpdatedParts(overview: TrafficOverview): { sameDay: boolean; date: string; hour: number; minute: number } | null {
  const parsed = overview.salesUpdatedLocal ? parseAsOf(overview.salesUpdatedLocal) : null;
  if (!parsed) return null;
  return { sameDay: parsed.date === overview.today, ...parsed };
}
