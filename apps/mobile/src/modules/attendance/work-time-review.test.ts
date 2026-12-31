import assert from "node:assert/strict";
import type { AttendanceApproval, AttendancePunchSegment, AttendanceToday } from "./types";
import {
  approvalActionHintKey,
  approvalResolutionTag,
  buildWorkTimeRows,
  changedWorkTime,
  clampWorkClock,
  currentWorkTime,
  defaultWorkTimeDraft,
  findEndedShift,
  getWorkTimeErrorKey,
  groupLatenessByWeek,
  hasWorkTimeChange,
  makeupMinutesStillNeeded,
  normalizeApprovalWorkTimeFields,
  normalizeLatenessReport,
  normalizeWeeklyMakeups,
  normalizeWorkTimeTrace,
  pairRawPunches,
  scheduleMidpoint,
  summarizeMakeupDays,
  validateWorkTimeDraft,
} from "./work-time-review";

const punch = (punchType: string, clock: string, extra: object = {}) => ({
  punchGuid: `${punchType}-${clock}`,
  punchType,
  workDate: "2026-12-23",
  punchTimeLocal: `2026-12-23T${clock}:20`,
  status: "Normal",
  ...extra,
});
const segment = (index: number, clockIn?: object, clockOut?: object) =>
  ({ segmentIndex: index, segmentNumber: index + 1, clockIn, clockOut }) as unknown as AttendancePunchSegment;
const approval = (extra: Partial<AttendanceApproval>): AttendanceApproval => ({
  approvalGuid: "a1",
  sourceGuid: "s1",
  sourceType: "NoShow",
  title: "",
  status: "Pending",
  scheduleStartTime: "09:00",
  scheduleEndTime: "17:30",
  ...extra,
} as AttendanceApproval);

// 旧后端没有新字段：不出现对照、卡片照旧。
assert.equal(normalizeWorkTimeTrace(undefined), undefined);
assert.equal(hasWorkTimeChange(undefined), false);
assert.deepEqual(normalizeApprovalWorkTimeFields({}), {
  rejectedScanAtLocal: undefined, makeupWeekStart: undefined, makeupMinutes: undefined, resolution: undefined,
});
assert.deepEqual(normalizeWeeklyMakeups(null), []);
assert.deepEqual(normalizeLatenessReport(null).records, []);

// 对照：改过的那侧还原成当时扫的时间；没打过的卡为空；自动下班两边都当作没有。
const trace = normalizeWorkTimeTrace({
  rawPunches: [{ punchGuid: "p1", punchType: "ClockIn", time: "13:42:00" }],
  edits: [
    { punchType: "ClockIn", time: "09:00", originalTime: "13:42" },
    { punchType: "ClockOut", time: "17:30", originalTime: null },
  ],
  canRestore: true,
});
assert.equal(hasWorkTimeChange(trace), true);
assert.equal(trace?.rawPunches[0].time, "13:42");
assert.deepEqual(buildWorkTimeRows([segment(0, punch("ClockIn", "09:00"), punch("ClockOut", "17:30"))], trace), [
  { rawIn: "13:42", rawOut: undefined, workIn: "09:00", workOut: "17:30", isInEdited: true, isOutEdited: true },
]);
const autoOut = [segment(0, punch("ClockIn", "13:33"), punch("ClockOut", "00:00", { isSystemAutoClockOut: true }))];
assert.equal(buildWorkTimeRows(autoOut)[0].rawOut, undefined);
assert.equal(buildWorkTimeRows(autoOut)[0].workOut, undefined);
assert.equal(currentWorkTime(autoOut).clockOut, undefined);
assert.deepEqual(pairRawPunches([
  { punchGuid: "1", punchType: "ClockIn", time: "08:58" },
  { punchGuid: "2", punchType: "ClockOut", time: "13:02" },
  { punchGuid: "3", punchType: "ClockIn", time: "13:33" },
]), [{ rawIn: "08:58", rawOut: "13:02" }, { rawIn: "13:33" }]);

// 预填：漏下班填排班结束；缺勤填整个排班、下班后扫过码的用扫码时间；打卡异常只改出问题的那张。
const current = { clockIn: "13:42", clockOut: "17:01" };
assert.deepEqual(defaultWorkTimeDraft(approval({ sourceType: "MissingClockOut" }), { clockIn: "08:58" }), { clockIn: "08:58", clockOut: "17:30" });
assert.deepEqual(defaultWorkTimeDraft(approval({}), {}), { clockIn: "09:00", clockOut: "17:30" });
assert.deepEqual(defaultWorkTimeDraft(approval({ rejectedScanAtLocal: "2026-12-23T17:41:09" }), {}), { clockIn: "09:00", clockOut: "17:41" });
const late = approval({ sourceType: "Punch", punch: { punchGuid: "p1", punchType: "ClockIn", status: "Late", hasLocation: false } });
assert.deepEqual(defaultWorkTimeDraft(late, current), { clockIn: "09:00", clockOut: "17:01" });

// 只传真正改过的时间；没改、缺下班、下班早于上班都不能保存。
assert.deepEqual(changedWorkTime({ clockIn: "09:00", clockOut: "17:01" }, current), { clockInTime: "09:00" });
assert.equal(validateWorkTimeDraft("Punch", current, current), "workTime.errors.unchanged");
assert.equal(validateWorkTimeDraft("NoShow", { clockIn: "09:00" }, {}), "workTime.errors.required");
assert.equal(validateWorkTimeDraft("NoShow", { clockIn: "09:00", clockOut: "09:00" }, {}), "workTime.errors.range");
assert.equal(validateWorkTimeDraft("NoShow", { clockIn: "09:00", clockOut: "17:00" }, {}), undefined);
// 班还开着的迟到：可以只改上班。
assert.equal(validateWorkTimeDraft("Punch", { clockIn: "09:00" }, { clockIn: "09:20" }), undefined);
assert.equal(clampWorkClock("2026-12-24T00:30", "2026-12-23"), "23:59");
assert.equal(clampWorkClock("2026-12-22T23:30", "2026-12-23"), "00:00");
assert.equal(clampWorkClock("2026-12-23T17:35", "2026-12-23"), "17:35");
assert.equal(scheduleMidpoint("09:00", "17:00"), "13:00");

// 列表动作提示与处理结果。
assert.equal(approvalActionHintKey(approval({ employmentType: "Casual" })), "workTime.hint.noShowCasual");
assert.equal(approvalActionHintKey(approval({})), "workTime.hint.noShow");
assert.equal(approvalActionHintKey(late), "workTime.hint.punch");
assert.equal(approvalActionHintKey({ ...late, punch: { ...late.punch!, status: "NoSchedule" } }), undefined, "没有排班仍是批准 / 拒绝");
assert.equal(approvalActionHintKey(approval({ sourceType: "Overtime" })), undefined);
assert.equal(approvalResolutionTag("NotAbsent")?.key, "workTime.resolution.NotAbsent");
assert.equal(approvalResolutionTag("SomethingNew"), undefined);
assert.equal(approvalResolutionTag(undefined), undefined);
assert.equal(getWorkTimeErrorKey("RESOLVE_PREVIEW_STALE"), "workTime.errors.stale");
assert.equal(getWorkTimeErrorKey("UNKNOWN"), undefined);

// 可补的必须大于缺的：58 − 25 还差 34 分钟；正好相等还差 1 分钟；够了是 0。
assert.equal(makeupMinutesStillNeeded({ shortMinutes: 58, availableMinutes: 25 }), 34);
assert.equal(makeupMinutesStillNeeded({ shortMinutes: 58, availableMinutes: 58 }), 1);
assert.equal(makeupMinutesStillNeeded({ shortMinutes: 58, availableMinutes: 82 }), 0);
assert.equal(makeupMinutesStillNeeded({ shortMinutes: 0, availableMinutes: 0 }), 0);
const [week] = normalizeWeeklyMakeups([{
  weekStart: "2026-12-14T00:00:00",
  days: [
    { scheduleGuid: "d1", lateMinutes: 18, earlyArrivalMinutes: 0, usedByOvertimeMinutes: 0 },
    { scheduleGuid: "d2", earlyLeaveMinutes: 40, lateDepartureMinutes: 30, usedByOvertimeMinutes: 30 },
  ],
}]);
assert.equal(week.weekStart, "2026-12-14");
const totals = summarizeMakeupDays(week.days);
assert.deepEqual([totals.lateMinutes, totals.earlyLeaveMinutes, totals.overtimeDays.length], [18, 40, 1]);

// 迟到早退记录按周一分组，周日归前一周，最近的在上。
const groups = groupLatenessByWeek(normalizeLatenessReport({
  records: [{ recordGuid: "r1", workDate: "2026-12-20" }, { recordGuid: "r2", workDate: "2026-12-21" }],
  weeks: [{ weekStart: "2026-12-14", minorLateCount: 3, isFrequentMinorLate: true }],
}));
assert.deepEqual(groups.map((group) => [group.weekStart, group.records.length, group.summaries.length]), [
  ["2026-12-21", 1, 0],
  ["2026-12-14", 1, 1],
]);

// 扫码被拒：说的是这家店已结束、一次卡都没打的那个班。
const today = {
  schedules: [
    { scheduleGuid: "am", storeCode: "1013", startTime: "09:00:00", endTime: "12:00:00" },
    { scheduleGuid: "pm", storeCode: "1013", startTime: "13:00:00", endTime: "15:00:00" },
    { scheduleGuid: "night", storeCode: "1013", startTime: "18:00:00", endTime: "21:00:00" },
  ],
  punches: [{ scheduleGuid: "am" }],
} as unknown as AttendanceToday;
assert.deepEqual(findEndedShift(today, "1013", "15:34"), { startTime: "13:00", endTime: "15:00" });
assert.equal(findEndedShift(today, "1025", "15:34"), undefined);

console.log("work-time-review.test.ts: ok");
