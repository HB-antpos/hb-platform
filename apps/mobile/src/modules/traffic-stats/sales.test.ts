// 营业额 / 客单数口径：只比收银统计完整的小时 / 已结束的日子，没统计的小时显示「—」，曲线横轴不随切换跳动。
import assert from "node:assert/strict";
import { dayOverview, monthOverview, weekOverview, withDailySales, withDaySales } from "./fixtures";
import {
  averageOrderValue,
  buildMetricDailyChart,
  buildMetricHourlyChart,
  completedSalesHourCount,
  formatAverageOrderValue,
  formatMetricValue,
  formatMoneyTick,
  hourSalesDisplay,
  isSalesHourComplete,
  ordersPer100Visits,
  resolveSalesCompare,
  salesUpdatedParts,
  trendOf,
} from "./sales";

// ── 今天：门店 14:32，收银统计 14:02 发布 → 0–13 点完整 ──
{
  const overview = withDaySales(dayOverview());
  assert.equal(completedSalesHourCount(overview), 14);
  const compare = resolveSalesCompare(overview);
  assert.ok(compare);
  assert.deepEqual(compare.basis, { kind: "hours", throughHour: 14 });
  // 8–13 点：60+1300+2200+1400+1400+2400 = 8760；对照日同时段 100+1400+1900+3700+2400+1800 = 11300
  assert.deepEqual(compare.amount, { current: 8760, previous: 11300, percent: -22 });
  assert.deepEqual(compare.orders, { current: 477, previous: 470, percent: 1 });
  // 「每 100 人次成交几单」用同一段时间的人次
  assert.deepEqual([compare.visits.current, compare.visits.previous], [234, 229]);

  assert.equal(hourSalesDisplay(overview, 13, "sales"), 2400);
  assert.equal(hourSalesDisplay(overview, 14, "sales"), null, "进行中的小时还没统计 → —");
  assert.equal(hourSalesDisplay(overview, 15, "orders"), null, "还没到的小时 → —");
  assert.equal(hourSalesDisplay(overview, 3, "sales"), 0, "已统计、没生意的小时是 0");
  assert.equal(isSalesHourComplete(overview, 13), true);
  assert.equal(isSalesHourComplete(overview, 14), false);
  assert.deepEqual(salesUpdatedParts(overview), { sameDay: true, date: "2026-10-24", hour: 14, minute: 2 });

  // 曲线：横轴与人次一致（8–20 点），营业额画到 13 点；14 点没数 → 没有虚线末段
  const chart = buildMetricHourlyChart(overview, "sales");
  assert.deepEqual(chart.window, { start: 8, end: 20 });
  assert.deepEqual(chart.current.slice(0, 7), [60, 1300, 2200, 1400, 1400, 2400, null]);
  assert.equal(chart.partialIndex, null);
  assert.equal(chart.previous[3], 3700);
  assert.equal(buildMetricHourlyChart(overview, "visits").partialIndex, 6, "人次的进行中小时照旧画虚线");
  assert.deepEqual(buildMetricHourlyChart(overview, "orders").window, chart.window, "切换数据横轴不变");
}

// 14:00 那次统计还没跑完（最近发布 13:32）：13 点只算了一半 → 不比涨跌，曲线 13 点画虚线末段
{
  const overview = withDaySales(dayOverview(), "2026-10-24T13:32");
  assert.equal(completedSalesHourCount(overview), 13);
  assert.equal(hourSalesDisplay(overview, 13, "sales"), 2400);
  assert.equal(isSalesHourComplete(overview, 13), false);
  assert.deepEqual(resolveSalesCompare(overview)?.basis, { kind: "hours", throughHour: 13 });
  assert.equal(buildMetricHourlyChart(overview, "sales").partialIndex, 5);
}

// 今天还没发布过（统计停更、或读不到发布时刻）：不比涨跌，有数的小时照样显示
{
  for (const updated of ["2026-10-23T23:32", null]) {
    const overview = withDaySales(dayOverview(), updated);
    assert.equal(completedSalesHourCount(overview), 0);
    assert.equal(resolveSalesCompare(overview), null);
    assert.equal(hourSalesDisplay(overview, 10, "sales"), 2200);
    assert.equal(hourSalesDisplay(overview, 3, "sales"), null);
  }
  assert.equal(salesUpdatedParts(withDaySales(dayOverview(), "2026-10-23T23:32"))?.sameDay, false);
}

// 历史日：整天都完整
{
  const overview = withDaySales(dayOverview({ isCurrent: false, from: "2026-10-14", to: "2026-10-14" }), null);
  assert.equal(completedSalesHourCount(overview), 24);
  assert.deepEqual(resolveSalesCompare(overview)?.basis, { kind: "full" });
  assert.equal(hourSalesDisplay(overview, 20, "sales"), 0);
}

// 没有营业额权限：不比、曲线回到只看人次
{
  const overview = dayOverview();
  assert.equal(resolveSalesCompare(overview), null);
  assert.deepEqual(buildMetricHourlyChart(overview, "sales").current, buildMetricHourlyChart(overview, "visits").current);
}

// ── 本周：只比已结束的 5 天（周一到周五），今天至今不比 ──
{
  const overview = withDailySales(weekOverview());
  const compare = resolveSalesCompare(overview);
  assert.ok(compare);
  assert.deepEqual(compare.basis, { kind: "days", days: 5 });
  assert.deepEqual(compare.amount, { current: 12710, previous: 12240, percent: 4 });
  assert.deepEqual(compare.orders, { current: 636, previous: 613, percent: 4 });
  const chart = buildMetricDailyChart(overview, "sales");
  assert.deepEqual(chart.current, [2310, 2140, 2460, 2680, 3120, 2650, null]);
  assert.equal(chart.partialIndex, 5);
  assert.equal(chart.previous[6], 3410);
  assert.deepEqual(buildMetricDailyChart(overview, "visits").current.slice(0, 2), [231, 214]);
}

// 本月：与人次同一组已结束日子
{
  const overview = withDailySales(monthOverview());
  assert.deepEqual(resolveSalesCompare(overview)?.basis, { kind: "days", days: 23 });
}

// ── 比率与格式 ──
assert.equal(ordersPer100Visits(486, 948), 51);
assert.equal(ordersPer100Visits(5, 0), null);
assert.equal(formatAverageOrderValue(averageOrderValue(8830, 486) ?? 0), "$18.17");
assert.equal(averageOrderValue(100, 0), null);
assert.equal(formatMetricValue("sales", 8830.4), "$8,830");
assert.equal(formatMetricValue("orders", 1234), "1,234");
assert.equal(formatMetricValue("visits", 953), "953");
assert.deepEqual([0, 500, 1000, 2500, 30000].map(formatMoneyTick), ["0", "$500", "$1k", "$2.5k", "$30k"]);
assert.equal(trendOf(10.4, 10.2), null, "显示一样的数不画箭头");
assert.equal(trendOf(11, 10), "up");
assert.equal(trendOf(9, 10), "down");
assert.equal(trendOf(null, 10), null);

console.log("traffic-stats sales tests passed");
