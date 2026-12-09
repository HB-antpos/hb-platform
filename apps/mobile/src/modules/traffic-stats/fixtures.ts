// 仅供测试与预览使用的样例数据（全部虚构）。生产代码不要引用本文件。
import { addDays, weekdayIndex } from "./period";
import type { TrafficCounts, TrafficOverview, TrafficPeriod, TrafficPeriodData, TrafficSales } from "./types";

export function counts(visit: number, extra: Partial<TrafficCounts> = {}): TrafficCounts {
  const staff = extra.staffMatchCount ?? 0;
  const low = extra.lowQualityCount ?? 0;
  const fail = extra.apiFailureCount ?? 0;
  return {
    visitCount: visit,
    captureCount: extra.captureCount ?? visit + staff + low + fail,
    staffMatchCount: staff,
    uniqueVisitorCount: extra.uniqueVisitorCount ?? 0,
    repeatCount: extra.repeatCount ?? 0,
    lowQualityCount: low,
    apiFailureCount: fail,
  };
}

export function hoursFrom(visits: readonly number[]): TrafficPeriodData["hours"] {
  return Array.from({ length: 24 }, (_, hour) => ({ hour, counts: counts(visits[hour] ?? 0), sales: null }));
}

export function sales(amount: number, orderCount: number): TrafficSales {
  return { amount, orderCount };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** 昨天整天（8–20 点）。 */
export const YESTERDAY_VISITS = [0, 0, 0, 0, 0, 0, 0, 0, 8, 20, 31, 49, 66, 55, 44, 48, 57, 41, 22, 9, 3, 0, 0, 0] as const;
/** 今天到 14:32 为止（14 点进行中）。 */
export const TODAY_VISITS = [0, 0, 0, 0, 0, 0, 0, 0, 6, 21, 38, 55, 64, 50, 31, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const;

function periodData(visits: readonly number[]): TrafficPeriodData {
  const total = sum(visits);
  return {
    days: [],
    hours: hoursFrom(visits),
    total: counts(total),
    salesTotal: null,
    hourlyDays: total > 0 ? 1 : 0,
  };
}

const BASE = {
  storeCode: "1008",
  storeName: "Bankstown",
  timeZoneId: "Australia/Sydney",
  countingEnabled: true,
  trafficDedupEnabled: true,
  salesIncluded: false,
  salesUpdatedLocal: null,
} as const;

/** 今天（2026-10-24 周六，门店本地 14:32）+ 昨天。 */
export function dayOverview(overrides: Partial<TrafficOverview> = {}): TrafficOverview {
  const current = periodData(TODAY_VISITS);
  current.total = counts(sum(TODAY_VISITS), { uniqueVisitorCount: 198, repeatCount: 67, staffMatchCount: 30, lowQualityCount: 9, apiFailureCount: 2 });
  current.days = [{ date: "2026-10-24", counts: current.total, sales: null }];
  const previous = periodData(YESTERDAY_VISITS);
  previous.days = [{ date: "2026-10-23", counts: counts(sum(YESTERDAY_VISITS)), sales: null }];
  return {
    ...BASE,
    period: "day",
    from: "2026-10-24",
    to: "2026-10-24",
    prevFrom: "2026-10-23",
    prevTo: "2026-10-23",
    today: "2026-10-24",
    asOfLocal: "2026-10-24T14:32",
    isCurrent: true,
    current,
    previous,
    ...overrides,
  };
}

function daysBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** 本周（10-19 周一 … 10-25 周日，今天周六 10-24 进行中）与上周。 */
export function weekOverview(overrides: Partial<TrafficOverview> = {}): TrafficOverview {
  const currentVisits = [231, 214, 246, 268, 312, 265, 0];
  const previousVisits = [218, 225, 232, 251, 298, 389, 341];
  const dates = daysBetween("2026-10-19", "2026-10-25");
  const prevDates = daysBetween("2026-10-12", "2026-10-18");
  const avg = [0, 0, 0, 0, 0, 0, 0, 0, 4, 11, 20, 30, 36, 29, 24, 27, 31, 23, 12, 5, 2, 0, 0, 0].map((value) => value * 5);
  return {
    ...BASE,
    period: "week",
    from: "2026-10-19",
    to: "2026-10-25",
    prevFrom: "2026-10-12",
    prevTo: "2026-10-18",
    today: "2026-10-24",
    asOfLocal: "2026-10-24T14:32",
    isCurrent: true,
    current: {
      days: dates.map((date, i) => ({ date, counts: counts(currentVisits[i], { uniqueVisitorCount: Math.round(currentVisits[i] * 0.72) }), sales: null })),
      hours: hoursFrom(avg),
      total: counts(sum(currentVisits)),
      salesTotal: null,
      hourlyDays: 5,
    },
    previous: {
      days: prevDates.map((date, i) => ({ date, counts: counts(previousVisits[i]), sales: null })),
      hours: hoursFrom(avg),
      total: counts(sum(previousVisits)),
      salesTotal: null,
      hourlyDays: 7,
    },
    ...overrides,
  };
}

/** 本月（2026-10，今天 24 日进行中）与上月（9 月 30 天）：每天固定值，便于断言。 */
export function monthOverview(overrides: Partial<TrafficOverview> = {}): TrafficOverview {
  const dates = daysBetween("2026-10-01", "2026-10-31");
  const prevDates = daysBetween("2026-09-01", "2026-09-30");
  const value = (date: string) => 100 + weekdayIndex(date) * 10;
  return {
    ...BASE,
    period: "month",
    from: "2026-10-01",
    to: "2026-10-31",
    prevFrom: "2026-09-01",
    prevTo: "2026-09-30",
    today: "2026-10-24",
    asOfLocal: "2026-10-24T14:32",
    isCurrent: true,
    current: {
      days: dates.map((date) => ({ date, counts: counts(date <= "2026-10-24" ? value(date) : 0), sales: null })),
      hours: hoursFrom([]),
      total: counts(sum(dates.filter((date) => date <= "2026-10-24").map(value))),
      salesTotal: null,
      hourlyDays: 0,
    },
    previous: {
      days: prevDates.map((date) => ({ date, counts: counts(value(date)), sales: null })),
      hours: hoursFrom([]),
      total: counts(sum(prevDates.map(value))),
      salesTotal: null,
      hourlyDays: 0,
    },
    ...overrides,
  };
}

/** 今天 8–13 点的营业额 / 客单数（14 点进行中、还没统计）。 */
export const TODAY_SALES: Readonly<Record<number, readonly [number, number]>> = {
  8: [60, 5],
  9: [1300, 90],
  10: [2200, 120],
  11: [1400, 80],
  12: [1400, 90],
  13: [2400, 92],
};
/** 对照日整天。 */
export const PREVIOUS_SALES: Readonly<Record<number, readonly [number, number]>> = {
  8: [100, 10],
  9: [1400, 70],
  10: [1900, 90],
  11: [3700, 120],
  12: [2400, 92],
  13: [1800, 88],
  14: [2300, 100],
  15: [1900, 88],
  16: [2300, 100],
  17: [1700, 60],
};

function withHourSales(data: TrafficPeriodData, table: Readonly<Record<number, readonly [number, number]>>): TrafficPeriodData {
  const hours = data.hours.map((item) => ({ ...item, sales: sales(table[item.hour]?.[0] ?? 0, table[item.hour]?.[1] ?? 0) }));
  const total = sales(
    hours.reduce((sum, item) => sum + (item.sales?.amount ?? 0), 0),
    hours.reduce((sum, item) => sum + (item.sales?.orderCount ?? 0), 0),
  );
  return { ...data, hours, salesTotal: total, days: data.days.map((day) => ({ ...day, sales: total })) };
}

/** 日视图加营业额：收银统计 14:02 发布（0–13 点完整）。 */
export function withDaySales(overview: TrafficOverview, salesUpdatedLocal: string | null = "2026-10-24T14:02"): TrafficOverview {
  return {
    ...overview,
    salesIncluded: true,
    salesUpdatedLocal,
    current: withHourSales(overview.current, TODAY_SALES),
    previous: withHourSales(overview.previous, PREVIOUS_SALES),
  };
}

/** 周 / 月视图加营业额：每天营业额 = 人次 × 10，客单数 = 人次 ÷ 2（便于断言）。 */
export function withDailySales(overview: TrafficOverview): TrafficOverview {
  const attach = (data: TrafficPeriodData, futureFrom: string | null): TrafficPeriodData => {
    const days = data.days.map((day) => ({
      ...day,
      sales: futureFrom !== null && day.date > futureFrom ? sales(0, 0) : sales(day.counts.visitCount * 10, Math.round(day.counts.visitCount / 2)),
    }));
    return {
      ...data,
      days,
      salesTotal: sales(
        days.reduce((sum, day) => sum + (day.sales?.amount ?? 0), 0),
        days.reduce((sum, day) => sum + (day.sales?.orderCount ?? 0), 0),
      ),
    };
  };
  return {
    ...overview,
    salesIncluded: true,
    salesUpdatedLocal: overview.isCurrent ? `${overview.today}T14:02` : null,
    current: attach(overview.current, overview.isCurrent ? overview.today : null),
    previous: attach(overview.previous, null),
  };
}

export function overviewFor(period: TrafficPeriod): TrafficOverview {
  return period === "day" ? dayOverview() : period === "week" ? weekOverview() : monthOverview();
}
