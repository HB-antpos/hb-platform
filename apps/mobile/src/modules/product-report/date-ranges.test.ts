import assert from "node:assert/strict";
import {
  getDefaultProductReportRange,
  getCustomProductReportRange,
  getProductReportCompareRange,
  getProductReportHolidayRule,
  getProductReportMaxDate,
  PRODUCT_REPORT_MIN_DATE,
  getProductReportQuickRange,
  isValidProductReportDateRange,
} from "./date-ranges";

const anchor = new Date(2026, 6, 4);

assert.deepEqual(getDefaultProductReportRange(anchor), {
  key: "today",
  mode: "day",
  startDate: "2026-07-04",
  endDate: "2026-07-04",
});

assert.deepEqual(getProductReportQuickRange("yesterday", anchor), {
  key: "yesterday",
  mode: "day",
  startDate: "2026-07-03",
  endDate: "2026-07-03",
});

assert.deepEqual(getProductReportQuickRange("thisWeek", anchor), {
  key: "thisWeek",
  mode: "week",
  startDate: "2026-06-29",
  endDate: "2026-07-04",
});

assert.deepEqual(getProductReportQuickRange("lastWeek", anchor), {
  key: "lastWeek",
  mode: "week",
  startDate: "2026-06-22",
  endDate: "2026-06-28",
});

assert.deepEqual(getProductReportQuickRange("thisMonth", anchor), {
  key: "thisMonth",
  mode: "month",
  startDate: "2026-07-01",
  endDate: "2026-07-04",
});

assert.deepEqual(getProductReportQuickRange("lastMonth", anchor), {
  key: "lastMonth",
  mode: "month",
  startDate: "2026-06-01",
  endDate: "2026-06-30",
});

assert.deepEqual(getProductReportCompareRange(getProductReportQuickRange("today", anchor)), {
  mode: "day",
  startDate: "2025-07-05",
  endDate: "2025-07-05",
});

assert.deepEqual(getProductReportCompareRange(getProductReportQuickRange("thisMonth", anchor)), {
  mode: "month",
  startDate: "2025-07-01",
  endDate: "2025-07-04",
});

assert.deepEqual(getProductReportCompareRange(getProductReportQuickRange("thisWeek", anchor)), {
  mode: "week",
  startDate: "2025-06-30",
  endDate: "2025-07-05",
});

assert.deepEqual(getProductReportCompareRange(getProductReportQuickRange("lastMonth", anchor)), {
  mode: "month",
  startDate: "2025-06-01",
  endDate: "2025-06-30",
});

const midMonthAnchor = new Date(2026, 6, 17);
assert.deepEqual(getProductReportQuickRange("thisMonth", midMonthAnchor), {
  key: "thisMonth",
  mode: "month",
  startDate: "2026-07-01",
  endDate: "2026-07-17",
});
assert.deepEqual(getProductReportCompareRange(getProductReportQuickRange("thisMonth", midMonthAnchor)), {
  mode: "month",
  startDate: "2025-07-01",
  endDate: "2025-07-17",
});

assert.equal(isValidProductReportDateRange("2026-07-01", "2026-07-04"), true);
assert.equal(isValidProductReportDateRange("2026-7-01", "2026-07-04"), false);
assert.equal(isValidProductReportDateRange("2026-02-30", "2026-07-04"), false);
assert.equal(isValidProductReportDateRange("2026-07-04", "2026-07-01"), false);

// 滚轮选日期：今天是最晚可选日期，最早从 2020-01-01 起。
assert.equal(getProductReportMaxDate(new Date(2026, 11, 8)), "2026-12-08");
assert.equal(PRODUCT_REPORT_MIN_DATE, "2020-01-01");
assert.equal(isValidProductReportDateRange(PRODUCT_REPORT_MIN_DATE, getProductReportMaxDate(anchor)), true);

// ===== 按节日对比同期：按原始快捷键 + 天数判断规则 =====
const custom = (startDate: string, endDate: string) => {
  const range = getCustomProductReportRange(startDate, endDate);
  assert.ok(range);
  return range;
};
assert.equal(getProductReportHolidayRule("today", custom("2026-12-24", "2026-12-24")), "day");
assert.equal(getProductReportHolidayRule("custom", custom("2026-12-24", "2026-12-24")), "day");
assert.equal(getProductReportHolidayRule("thisWeek", custom("2026-12-21", "2026-12-21")), "week", "周一点本周只有一天，仍按周");
assert.equal(getProductReportHolidayRule("lastWeek", custom("2026-12-14", "2026-12-20")), "week");
assert.equal(getProductReportHolidayRule("custom", custom("2026-12-20", "2026-12-26")), "week");
assert.equal(getProductReportHolidayRule("custom", custom("2026-12-20", "2026-12-27")), null, "超过 7 天不对齐");
assert.equal(getProductReportHolidayRule("thisMonth", custom("2026-12-01", "2026-12-03")), null, "月初点本月不能误当成一周");
assert.equal(getProductReportHolidayRule("lastMonth", custom("2026-11-01", "2026-11-30")), null);
assert.deepEqual(getProductReportCompareRange(custom("2026-12-21", "2026-12-24"), "week"), {
  mode: "day",
  startDate: "2025-12-21",
  endDate: "2025-12-24",
});
assert.deepEqual(
  getProductReportCompareRange(custom("2026-12-21", "2026-12-24"), null),
  getProductReportCompareRange(custom("2026-12-21", "2026-12-24")),
  "关闭时与原来的普通同期一致",
);

console.log("date-ranges.test.ts: ok");
