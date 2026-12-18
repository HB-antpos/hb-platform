import assert from "node:assert/strict";
import {
  changeWheelDatePart,
  clampWheelDate,
  countWheelRangeDays,
  daysInMonth,
  getWheelDayOptions,
  getWheelEndOfNextYear,
  getWheelMonthOptions,
  getWheelToday,
  getWheelWeekday,
  getWheelYearOptions,
  parseWheelDate,
  pickWheelRangeEdge,
  widenWheelBounds,
} from "./wheel-date";

// 商品报告：2020-01-01 到今天（这里假定今天是 2026-12-18）。
const bounds = { minDate: "2020-01-01", maxDate: "2026-12-18" };

// 解析：拒绝 2 月 30 日这类不存在的日期。
assert.deepEqual(parseWheelDate("2026-11-10"), { year: 2026, month: 11, day: 10 });
assert.equal(parseWheelDate("2026-02-30"), null);
assert.equal(parseWheelDate("2026-13-01"), null);
assert.equal(parseWheelDate("2026-1-01"), null);

// 每月天数，含闰年。
assert.equal(daysInMonth(2026, 2), 28);
assert.equal(daysInMonth(2024, 2), 29);
assert.equal(daysInMonth(2026, 4), 30);
assert.equal(daysInMonth(2026, 12), 31);

// 年：只列到今年。
assert.deepEqual(getWheelYearOptions(bounds), [2020, 2021, 2022, 2023, 2024, 2025, 2026]);

// 月：今年还没到的月份不列出；最早那年从起始月开始。
assert.deepEqual(getWheelMonthOptions(2026, { minDate: "2020-01-01", maxDate: "2026-03-05" }), [1, 2, 3]);
assert.deepEqual(getWheelMonthOptions(2025, { minDate: "2025-06-18", maxDate: "2026-12-18" }), [6, 7, 8, 9, 10, 11, 12]);
assert.deepEqual(getWheelMonthOptions(2024, bounds).length, 12);
assert.deepEqual(getWheelMonthOptions(2019, bounds), []);

// 日：全部列出，今天以后不可选。
const decemberDays = getWheelDayOptions(2026, 12, bounds);
assert.equal(decemberDays.length, 31);
assert.deepEqual(decemberDays[17], { day: 18, disabled: false });
assert.deepEqual(decemberDays[18], { day: 19, disabled: true });
assert.equal(getWheelDayOptions(2025, 6, { minDate: "2025-06-18", maxDate: "2026-12-18" })[16].disabled, true, "最早日期之前也不可选");
assert.equal(getWheelDayOptions(2024, 2, bounds).length, 29);

// 收进范围。
assert.equal(clampWheelDate("2027-01-01", bounds), "2026-12-18");
assert.equal(clampWheelDate("2019-12-31", bounds), "2020-01-01");
assert.equal(clampWheelDate("2026-11-10", bounds), "2026-11-10");
assert.equal(clampWheelDate("坏值", bounds), "2026-12-18");

// 滚动某一列：日超过当月天数落到月末，越界回到范围内。
assert.equal(changeWheelDatePart("2026-01-31", "month", 2, bounds), "2026-02-28");
assert.equal(changeWheelDatePart("2024-01-31", "month", 2, bounds), "2024-02-29");
assert.equal(changeWheelDatePart("2026-10-31", "month", 11, bounds), "2026-11-30");
assert.equal(changeWheelDatePart("2026-12-18", "day", 25, bounds), "2026-12-18", "停在今天以后弹回今天");
assert.equal(changeWheelDatePart("2025-12-31", "year", 2026, bounds), "2026-12-18", "换到今年超出今天也弹回今天");
assert.equal(changeWheelDatePart("2024-02-29", "year", 2025, bounds), "2025-02-28", "闰日换到平年落到 28 日");
assert.equal(changeWheelDatePart("2026-11-10", "day", 3, bounds), "2026-11-03");
assert.equal(changeWheelDatePart("2020-03-01", "month", 1, { minDate: "2020-02-15", maxDate: "2026-12-18" }), "2020-02-15", "早于最早日期收回最早日期");

// 开始 / 结束联动（与日历版规则一致）。
const november = { startDate: "2026-11-01", endDate: "2026-11-30" };
assert.deepEqual(pickWheelRangeEdge("start", "2026-11-10", november), { startDate: "2026-11-10", endDate: "2026-11-30" });
assert.deepEqual(pickWheelRangeEdge("end", "2026-11-20", november), { startDate: "2026-11-01", endDate: "2026-11-20" });
assert.deepEqual(pickWheelRangeEdge("start", "2026-12-10", november), { startDate: "2026-12-10", endDate: "2026-12-10" }, "开始晚于结束，结束跟过去");
assert.deepEqual(pickWheelRangeEdge("end", "2026-10-15", november), { startDate: "2026-10-15", endDate: "2026-10-15" }, "结束早于开始，开始跟过去");

// 天数含首尾。
assert.equal(countWheelRangeDays("2026-11-10", "2026-12-15"), 36);
assert.equal(countWheelRangeDays("2026-11-10", "2026-12-18"), 39);
assert.equal(countWheelRangeDays("2026-12-18", "2026-12-18"), 1);
assert.equal(countWheelRangeDays("2026-04-01", "2026-04-30"), 30, "跨夏令时结束日（悉尼 4 月）不少算一天");
assert.equal(countWheelRangeDays("2026-10-01", "2026-10-31"), 31, "跨夏令时开始日（悉尼 10 月）不多算一天");

// 星期：0 = 周日。
assert.equal(getWheelWeekday("2026-11-10"), 2, "2026-11-10 是周二");
assert.equal(getWheelWeekday("2026-12-18"), 5, "2026-12-18 是周五");
assert.equal(getWheelWeekday("2026-12-20"), 0, "2026-12-20 是周日");
assert.equal(getWheelWeekday("坏值"), null);

assert.equal(getWheelToday(new Date(2026, 11, 8)), "2026-12-08");

// 放宽范围：已有值在范围外时滚轮仍能显示原值；空值、坏值不参与。
assert.deepEqual(widenWheelBounds(bounds, ["2019-06-30", ""]), { minDate: "2019-06-30", maxDate: "2026-12-18" });
assert.deepEqual(widenWheelBounds(bounds, ["2027-03-01", "坏值"]), { minDate: "2020-01-01", maxDate: "2027-03-01" });
assert.deepEqual(widenWheelBounds(bounds, ["2026-11-10"]), bounds);

assert.equal(getWheelEndOfNextYear(new Date(2026, 11, 18)), "2027-12-31");

console.log("wheel-date.test.ts: ok");
