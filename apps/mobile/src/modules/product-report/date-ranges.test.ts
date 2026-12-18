import assert from "node:assert/strict";
import {
  getDefaultProductReportRange,
  getProductReportCompareRange,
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
