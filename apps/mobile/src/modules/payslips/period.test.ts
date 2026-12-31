import assert from "node:assert/strict";
import { isoWeekNumber } from "../attendance/payroll-hours";
import {
  addDays,
  canStepPayslipWeek,
  DEFAULT_PAYSLIP_DATE_BASIS,
  DEFAULT_PAYSLIP_PRESETS,
  fiscalYearStart,
  formatPayslipWeeks,
  isValidIsoDate,
  localTodayIso,
  matchPreset,
  normalizeCustomRange,
  PAYSLIP_DATE_BASES,
  PAYSLIP_PRESETS,
  payslipPresetStep,
  payslipPresetWeek,
  payslipRangeWeek,
  payslipWeekSpan,
  resolvePreset,
  stepPayslipWeek,
} from "./period";

// 默认按上班日期筛上周；切到发薪日期默认本周（与 Web 一致）。
assert.equal(DEFAULT_PAYSLIP_DATE_BASIS, "period");
assert.deepEqual([...PAYSLIP_DATE_BASES], ["period", "payment"]);
assert.deepEqual(DEFAULT_PAYSLIP_PRESETS, { period: "previousWeek", payment: "currentWeek" });
assert.deepEqual(PAYSLIP_PRESETS.slice(0, 3), ["previousWeek", "currentWeek", "nextWeek"]);

// 上周 / 本周 / 下周：周一到周日。2026-12-17 是周四；周一、周日当天都算在本周里
for (const today of ["2026-12-14", "2026-12-17", "2026-12-20"]) {
  assert.deepEqual(resolvePreset("previousWeek", today), { from: "2026-12-07", to: "2026-12-13" }, today);
  assert.deepEqual(resolvePreset("currentWeek", today), { from: "2026-12-14", to: "2026-12-20" }, today);
  assert.deepEqual(resolvePreset("nextWeek", today), { from: "2026-12-21", to: "2026-12-27" }, today);
}
assert.deepEqual(resolvePreset("previousWeek", "2027-01-04"), { from: "2026-12-28", to: "2027-01-03" }, "跨年的一周");

// 日期加减：跨月 / 跨年 / 闰年
assert.equal(addDays("2026-10-29", -13), "2026-10-16");
assert.equal(addDays("2026-01-03", -5), "2025-12-29");
assert.equal(addDays("2028-03-01", -1), "2028-02-29");
assert.equal(addDays("bad", 3), "bad");

// 校验：拒绝进位日期
assert.equal(isValidIsoDate("2026-02-31"), false);
assert.equal(isValidIsoDate("2026-02-28"), true);
assert.equal(isValidIsoDate("2026-2-8"), false);
assert.equal(isValidIsoDate(undefined), false);

// 澳洲财年：7/1 起；6 月仍属上一财年
assert.equal(fiscalYearStart("2026-10-29"), "2026-07-01");
assert.equal(fiscalYearStart("2026-07-01"), "2026-07-01");
assert.equal(fiscalYearStart("2026-06-30"), "2025-07-01");
assert.equal(fiscalYearStart("2026-01-15"), "2025-07-01");

// 预设：最近一周 = 今天往前 7 天（含上周同一个星期几）；最近两周 = 14 天含今天；近 3 个月 = 90 天含今天；本财年 = 财年首日至今天
assert.deepEqual(resolvePreset("oneWeek", "2026-11-02"), { from: "2026-10-26", to: "2026-11-02" });
assert.deepEqual(resolvePreset("oneWeek", "2026-10-29"), { from: "2026-10-22", to: "2026-10-29" });
assert.deepEqual(resolvePreset("twoWeeks", "2026-10-29"), { from: "2026-10-16", to: "2026-10-29" });
assert.deepEqual(resolvePreset("threeMonths", "2026-10-29"), { from: "2026-08-01", to: "2026-10-29" });
assert.deepEqual(resolvePreset("fiscalYear", "2026-10-29"), { from: "2026-07-01", to: "2026-10-29" });
assert.deepEqual(resolvePreset("custom", "2026-10-29", { from: "2026-09-01", to: "2026-09-30" }), { from: "2026-09-01", to: "2026-09-30" });
// 自定义没有区间时退回默认预设（上周）
assert.deepEqual(resolvePreset("custom", "2026-10-29"), { from: "2026-10-19", to: "2026-10-25" });

// 自定义区间：起止颠倒自动对调，缺失 / 非法返回 null
assert.deepEqual(normalizeCustomRange("2026-09-30", "2026-09-01"), { from: "2026-09-01", to: "2026-09-30" });
assert.equal(normalizeCustomRange("2026-09-01", undefined), null);
assert.equal(normalizeCustomRange("2026-13-01", "2026-09-01"), null);

// 年周：按工资周期（上班日期）算 ISO 周，周一为第一天；跨年周的年份跟着周四走
assert.deepEqual(payslipWeekSpan("2026-12-07", "2026-12-13"), { year: 2026, week: 50, endYear: 2026, endWeek: 50 });
assert.deepEqual(payslipWeekSpan("2026-12-28", "2027-01-03"), { year: 2026, week: 53, endYear: 2026, endWeek: 53 });
assert.deepEqual(payslipWeekSpan("2025-12-29", "2026-01-04"), { year: 2026, week: 1, endYear: 2026, endWeek: 1 });
assert.deepEqual(payslipWeekSpan("2026-12-28", "2027-01-10"), { year: 2026, week: 53, endYear: 2027, endWeek: 1 });
assert.deepEqual(payslipWeekSpan("2026-12-07", null), { year: 2026, week: 50, endYear: 2026, endWeek: 50 });
assert.deepEqual(payslipWeekSpan(null, "2026-12-13"), { year: 2026, week: 50, endYear: 2026, endWeek: 50 });
assert.equal(payslipWeekSpan(null, null), null);
assert.equal(payslipWeekSpan("bad", null), null);
// 周号必须与店长「工时统计」同一口径：逐日对照三年（含 53 周的 2026 年）
for (let date = "2025-01-01"; date <= "2027-12-31"; date = addDays(date, 1)) {
  assert.equal(payslipWeekSpan(date, date)?.week, isoWeekNumber(date), date);
}
// 按钮上的周号：平时连续，跨年时上周是第 53 周、本周从第 1 周重新数
const presetWeeks = (today: string) => PAYSLIP_PRESETS.slice(0, 3).map((preset) => payslipPresetWeek(preset, today));
assert.deepEqual(presetWeeks("2026-12-17"), [50, 51, 52]);
assert.deepEqual(presetWeeks("2027-01-04"), [53, 1, 2]);

// 上一周 / 下一周：占 previousWeek / nextWeek 的位置，以当前显示的那一周为基准翻页（与 Web 一致）
assert.deepEqual(PAYSLIP_PRESETS.map(payslipPresetStep), [-1, null, 1, null, null, null, null, null]);
{
  const today = "2026-12-17";
  const shown = { from: "2026-12-07", to: "2026-12-13" };
  const prev = stepPayslipWeek(shown, -1, today);
  const next = stepPayslipWeek(shown, 1, today);
  assert.deepEqual(prev, { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(next, { from: "2026-12-14", to: "2026-12-20" });
  assert.deepEqual([payslipRangeWeek(prev), payslipRangeWeek(next)], [49, 51]);
  // 翻到本周就高亮「本周」；翻到别的周没有对应预设（存成自定义区间）；翻回上周对上默认预设
  assert.equal(matchPreset(next, today), "currentWeek");
  assert.equal(matchPreset(prev, today), null);
  assert.equal(matchPreset(stepPayslipWeek(prev, 1, today), today), "previousWeek");
  // 连着点上一周：一周一周往前翻，能翻过年
  let week = shown;
  for (let i = 0; i < 50; i += 1) week = stepPayslipWeek(week, -1, today);
  assert.deepEqual(week, { from: "2025-12-22", to: "2025-12-28" });
  assert.equal(payslipRangeWeek(week), 52);
  // 不是整周（最近一周、最近两周、财年、自定义的半周）时以本周为基准，也就是日历上的上周 / 下周
  for (const preset of ["oneWeek", "twoWeeks", "threeMonths", "fiscalYear"] as const) {
    const range = resolvePreset(preset, today);
    assert.deepEqual(stepPayslipWeek(range, -1, today), resolvePreset("previousWeek", today), preset);
    assert.deepEqual(stepPayslipWeek(range, 1, today), resolvePreset("nextWeek", today), preset);
  }
  assert.deepEqual(stepPayslipWeek({ from: "2026-12-08", to: "2026-12-14" }, 1, today), resolvePreset("nextWeek", today));
  // 往后最多翻到下周：显示本周时还能点下一周，显示下周时下一周置灰；往前没有下限
  assert.equal(canStepPayslipWeek(stepPayslipWeek(resolvePreset("currentWeek", today), 1, today), today), true);
  assert.equal(canStepPayslipWeek(stepPayslipWeek(resolvePreset("nextWeek", today), 1, today), today), false);
  assert.equal(canStepPayslipWeek(stepPayslipWeek(resolvePreset("nextWeek", today), -1, today), today), true);
}
// 文案：单周 / 同年多周 / 跨年各选一个键
const weekKey = (start: string | null, end: string | null) => formatPayslipWeeks((key) => key, start, end);
assert.equal(weekKey("2026-12-07", "2026-12-13"), "weeks.single");
assert.equal(weekKey("2026-11-30", "2026-12-13"), "weeks.range");
assert.equal(weekKey("2026-12-28", "2027-01-03"), "weeks.single");
assert.equal(weekKey("2026-12-28", "2027-01-10"), "weeks.acrossYears");
assert.equal(weekKey(null, null), "");

// 设备本地「今天」
assert.equal(localTodayIso(new Date(2026, 9, 5, 23, 59)), "2026-10-05");
