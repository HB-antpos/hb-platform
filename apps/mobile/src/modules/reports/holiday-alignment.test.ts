import assert from "node:assert/strict";
import {
  getHolidayAlignment,
  getPairedCompareDate,
  getPlainCompareNote,
  getReportNamedDay,
  getSpanDays,
} from "./holiday-alignment";
import { formatDateKey } from "./periods";

const alignDay = (date: string) => getHolidayAlignment({ startDate: date, endDate: date }, "day");

// ===== 日：节日前 7 天内严格倒数，7 天以外取最近的同星期几 =====
const dayCases: [string, string, string, string, number?][] = [
  ["2026-03-10", "2025-03-25", "weeksBefore", "easter", 4],
  ["2026-04-03", "2025-04-18", "sameDay", "goodFriday"],
  ["2026-04-05", "2025-04-20", "sameDay", "easter"],
  ["2026-04-06", "2025-04-21", "sameDay", "easterMonday"],
  ["2026-04-20", "2025-04-21", "collision", "easterMonday"],
  ["2026-07-14", "2025-07-15", "weeksBefore", "fathersDay", 8],
  ["2026-10-23", "2025-10-24", "oneWeekBefore", "halloween"],
  ["2026-10-24", "2025-10-24", "daysBefore", "halloween", 7],
  ["2026-10-31", "2025-10-31", "sameDay", "halloween"],
  ["2026-11-01", "2025-11-02", "weeksBefore", "christmas", 8],
  ["2026-11-20", "2025-11-21", "weeksBefore", "christmas", 5],
  ["2026-12-17", "2025-12-18", "oneWeekBefore", "christmas"],
  ["2026-12-24", "2025-12-24", "oneDayBefore", "christmas"],
  ["2026-12-25", "2025-12-25", "sameDay", "christmas"],
  ["2026-12-26", "2025-12-26", "daysBefore", "newYear", 6],
  ["2027-01-01", "2026-01-01", "sameDay", "newYear"],
  ["2027-01-02", "2026-01-03", "weeksBefore", "australiaDay", 3],
  ["2027-01-26", "2026-01-26", "sameDay", "australiaDay"],
];
for (const [date, compare, key, holiday, count] of dayCases) {
  assert.deepEqual(
    alignDay(date),
    { startDate: compare, endDate: compare, note: count === undefined ? { key, holiday } : { key, holiday, count } },
    date,
  );
}

// ===== 周：整周严格倒推，每段的首尾都要对上 =====
const weekCases: [string, string, string, string, string][] = [
  ["2026-01-05", "2026-02-01", "2025-01-06", "2025-02-02", "australiaDay"],
  ["2026-02-02", "2026-02-15", "2025-02-02", "2025-02-15", "valentinesDay"],
  ["2026-02-16", "2026-04-12", "2025-03-03", "2025-04-27", "easter"],
  ["2026-04-13", "2026-05-10", "2025-04-14", "2025-05-11", "mothersDay"],
  ["2026-05-11", "2026-09-06", "2025-05-12", "2025-09-07", "fathersDay"],
  ["2026-09-07", "2026-11-01", "2025-09-07", "2025-11-01", "halloween"],
  ["2026-11-02", "2026-12-27", "2025-11-02", "2025-12-27", "christmas"],
  ["2026-12-28", "2027-01-03", "2025-12-28", "2026-01-03", "newYear"],
];
const addDays = (dateKey: string, days: number) => {
  const [year, month, day] = dateKey.split("-").map(Number);
  return formatDateKey(new Date(year, month - 1, day + days));
};
for (const [firstMonday, lastSunday, compareFirst, compareLast, holiday] of weekCases) {
  const first = getHolidayAlignment({ startDate: firstMonday, endDate: addDays(firstMonday, 6) }, "week");
  const last = getHolidayAlignment({ startDate: addDays(lastSunday, -6), endDate: lastSunday }, "week");
  assert.equal(first.startDate, compareFirst, firstMonday);
  assert.equal(last.endDate, compareLast, lastSunday);
  assert.deepEqual([first.note, last.note], [{ key: "week", holiday }, { key: "week", holiday }], firstMonday);
}
// 进行中的周只到今天；从周中开始的自定义区间也按那一周的周一找节日。
assert.deepEqual(getHolidayAlignment({ startDate: "2026-12-21", endDate: "2026-12-24" }, "week"), {
  startDate: "2025-12-21",
  endDate: "2025-12-24",
  note: { key: "week", holiday: "christmas" },
});
assert.equal(getHolidayAlignment({ startDate: "2026-12-26", endDate: "2026-12-27" }, "week").note.holiday, "christmas");

// ===== 逐日 / 逐周核对 2025–2035 年的不变量 =====
const weekday = (dateKey: string) => new Date(`${dateKey}T00:00:00Z`).getUTCDay();
for (let date = "2025-01-01"; date <= "2035-12-31"; date = addDays(date, 1)) {
  const { startDate: compare, note } = alignDay(date);
  assert.equal(Number(date.slice(0, 4)) - Number(compare.slice(0, 4)) <= 1, true, date);
  assert.equal(compare < date, true, date);
  const named = getReportNamedDay(date);
  if (named) {
    assert.equal(getReportNamedDay(compare), named, `${date} 是节日，同期必须是去年同一个节日`);
    assert.equal(note.key, "sameDay", date);
  }
  if (note.key === "weeksBefore" || note.key === "oneWeekBefore") {
    assert.equal(weekday(compare), weekday(date), `${date} 离节日 7 天以外必须同星期几`);
  }
  if (weekday(date) === 1) {
    const week = getHolidayAlignment({ startDate: date, endDate: addDays(date, 6) }, "week");
    assert.equal(getSpanDays(week), 7, date);
  }
}

// ===== 节日日期 =====
assert.equal(getReportNamedDay("2027-03-28"), "easter");
assert.equal(getReportNamedDay("2028-04-16"), "easter");
assert.equal(getReportNamedDay("2025-01-27"), "australiaDay", "2025-01-26 是周日，顺延到周一");
assert.equal(getReportNamedDay("2025-01-26"), null);
assert.equal(getReportNamedDay("2026-05-10"), "mothersDay");
assert.equal(getReportNamedDay("2026-09-06"), "fathersDay");
assert.equal(getReportNamedDay("2026-12-24"), null);

// ===== 关闭时的提示与每日明细配对 =====
assert.deepEqual(getPlainCompareNote({ startDate: "2025-12-25", endDate: "2025-12-25" }), {
  key: "lastYearHoliday",
  holiday: "christmas",
});
assert.equal(getPlainCompareNote({ startDate: "2025-11-01", endDate: "2025-11-01" }), null);
assert.equal(getPlainCompareNote({ startDate: "2025-12-25", endDate: "2025-12-31" }), null);
assert.equal(getPairedCompareDate("2026-12-24", "2026-12-21", "2025-12-21"), "2025-12-24");
assert.equal(getPairedCompareDate("2027-01-02", "2026-12-28", "2025-12-28"), "2026-01-02");

console.log("holiday-alignment.test.ts: ok");
