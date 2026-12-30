import assert from "node:assert/strict";
import {
  applySavedOvertime,
  buildOvertimeShiftTimeline,
  getManagerOvertimeErrorKey,
  initialOvertimeMinutes,
  isOvertimeDurationValid,
  isOvertimeEditable,
  normalizeManagerOvertimePreview,
  normalizeManagerOvertimeShifts,
  overtimeShiftEmployees,
  parseOvertimeDuration,
  punchedOvertimeOptions,
  quickOvertimeOptions,
  remainingOvertimeMinutes,
  selectOvertimeShifts,
  splitOvertimeDuration,
} from "./manager-overtime";

const rawShift = (patch: Record<string, unknown> = {}) => ({
  scheduleGuid: "s1",
  storeCode: "1042",
  userGuid: "u1",
  userName: "Sarah",
  workDate: "2026-12-21T00:00:00",
  scheduleStart: "09:00",
  scheduleEnd: "17:00",
  segments: [{ start: "09:00", end: "13:00" }, { start: "13:30", end: "17:45" }],
  outsideScheduleMinutes: 45,
  earlyOutsideMinutes: 0,
  lateOutsideMinutes: 45,
  overtimeMinutes: 0,
  paidMinutes: 450,
  canCreateOvertime: true,
  suggestOvertime: true,
  isPeriodLocked: false,
  overtimes: [],
  ...patch,
});
const shiftOf = (patch: Record<string, unknown> = {}) => normalizeManagerOvertimeShifts([rawShift(patch)])[0];
const record = (patch: Record<string, unknown> = {}) => ({ approvalGuid: "a1", minutes: 60, status: "Approved", isManagerCreated: true, ...patch });

// ── 归一化：旧后端 / 异常返回不抛错 ──
assert.deepEqual(normalizeManagerOvertimeShifts(undefined), []);
assert.deepEqual(normalizeManagerOvertimeShifts([{ storeCode: "1042" }]), [], "没有 scheduleGuid 的不能用");
assert.equal(shiftOf().workDate, "2026-12-21");
assert.equal(normalizeManagerOvertimePreview({}).maxMinutes, 240);

// ── 时长：精确到分钟，1–240 ──
assert.equal(parseOvertimeDuration("", ""), undefined);
assert.equal(parseOvertimeDuration("1", ""), 60);
assert.equal(parseOvertimeDuration("", "7"), 7);
assert.equal(parseOvertimeDuration("0", "90"), 90);
assert.equal(parseOvertimeDuration("1.5", "0"), undefined);
assert.deepEqual(splitOvertimeDuration(83), { hours: "1", minutes: "23" });
assert.deepEqual(splitOvertimeDuration(0), { hours: "", minutes: "" });
assert.equal(isOvertimeDurationValid(240, 240), true);
assert.equal(isOvertimeDurationValid(241, 240), false);
assert.equal(isOvertimeDurationValid(0, 240), false);
assert.equal(isOvertimeDurationValid(undefined, 240), false);
const quick = (early: number, late: number, max = 240) =>
  quickOvertimeOptions(
    punchedOvertimeOptions(shiftOf({ outsideScheduleMinutes: early + late, earlyOutsideMinutes: early, lateOutsideMinutes: late })),
    max,
  ).map((option) => `${option.kind}:${option.minutes}`);
assert.deepEqual(quick(20, 45), ["early:20", "late:45", "total:65", "fixed:30", "fixed:60", "fixed:120"], "早到、晚走、合计分开给");
assert.deepEqual(quick(0, 45), ["late:45", "fixed:30", "fixed:60", "fixed:120"], "只有晚走时不重复给合计");
assert.deepEqual(quick(60, 0), ["early:60", "fixed:30", "fixed:120"], "与固定项相同时不重复");
assert.deepEqual(quick(0, 0, 60), ["fixed:30", "fixed:60"], "没有超出就只有固定项，超上限的去掉");
assert.deepEqual(quickOvertimeOptions([{ kind: "requested", minutes: 45 }], 45).map((option) => option.minutes), [45, 30], "审核按申请时长封顶");

// ── 剩余额度：其他已计薪和待审都占用，正在修改的那条不占 ──
assert.equal(remainingOvertimeMinutes(shiftOf()), 240);
const withOvertime = shiftOf({ overtimeMinutes: 60, overtimes: [record()] });
assert.equal(remainingOvertimeMinutes(withOvertime), 180);
assert.equal(remainingOvertimeMinutes(withOvertime, "a1"), 240);
assert.equal(remainingOvertimeMinutes(shiftOf({ overtimes: [record({ status: "Pending", minutes: 100 })] })), 140);
assert.equal(initialOvertimeMinutes(shiftOf()), 45);
assert.equal(initialOvertimeMinutes(shiftOf({ outsideScheduleMinutes: 300 })), 240);
assert.equal(initialOvertimeMinutes(withOvertime, "a1"), 60);

// ── 按钮：锁定（canCreateOvertime = false）或历史加班都不能改 ──
assert.equal(isOvertimeEditable(withOvertime, withOvertime.overtimes[0]), true);
const locked = shiftOf({ canCreateOvertime: false, isPeriodLocked: true, overtimes: [record()] });
assert.equal(isOvertimeEditable(locked, locked.overtimes[0]), false);
const legacy = shiftOf({ overtimes: [record({ isManagerCreated: false })] });
assert.equal(isOvertimeEditable(legacy, legacy.overtimes[0]), false);

// ── 选班次：默认只列超出排班的；选员工后没超出的也能选 ──
const shifts = normalizeManagerOvertimeShifts([
  rawShift(),
  rawShift({ scheduleGuid: "s2", suggestOvertime: false, outsideScheduleMinutes: 0 }),
  rawShift({ scheduleGuid: "s3", userGuid: "u2", userName: "Emma", suggestOvertime: false }),
  rawShift({ scheduleGuid: "s4", userGuid: "u3", userName: "Jack", suggestOvertime: false, canCreateOvertime: false }),
]);
assert.deepEqual(selectOvertimeShifts(shifts).map((item) => item.scheduleGuid), ["s1"]);
assert.deepEqual(selectOvertimeShifts(shifts, "u1").map((item) => item.scheduleGuid), ["s1", "s2"]);
assert.deepEqual(overtimeShiftEmployees(shifts), [{ userGuid: "u2", name: "Emma" }, { userGuid: "u1", name: "Sarah" }]);

// ── 时间轴：跨午夜的下班算到第二天，不会变成负时长 ──
const timeline = buildOvertimeShiftTimeline(shiftOf());
assert.deepEqual(timeline.segments.map((segment) => [segment.start, segment.end]), [[540, 780], [810, 1065]]);
const overnight = buildOvertimeShiftTimeline(shiftOf({ scheduleStart: "18:00", scheduleEnd: "23:30", segments: [{ start: "18:00", end: "00:20" }] }));
assert.deepEqual(overnight.segments.map((segment) => [segment.start, segment.end]), [[1080, 1460]]);
const autoOut = buildOvertimeShiftTimeline(shiftOf({ segments: [{ start: "09:00", end: "24:00" }] }));
assert.deepEqual(autoOut.segments.map((segment) => [segment.start, segment.end]), [[540, 1440]]);

// ── 保存后本地更新：修改是替换；待审的不加工时 ──
const preview = normalizeManagerOvertimePreview({ minutes: 90, paidMinutesBefore: 510, paidMinutesAfter: 540 });
const edited = applySavedOvertime({ ...withOvertime, paidMinutes: 510 }, { ...withOvertime.overtimes[0], approvalGuid: "a2", minutes: 90 }, preview, "a1");
assert.deepEqual(edited.overtimes.map((item) => item.approvalGuid), ["a2"]);
assert.equal(edited.overtimeMinutes, 90);
assert.equal(edited.paidMinutes, 540);
const pending = applySavedOvertime(shiftOf(), { ...withOvertime.overtimes[0], status: "Pending" }, preview);
assert.equal(pending.paidMinutes, 450);
assert.equal(pending.suggestOvertime, false);

assert.equal(getManagerOvertimeErrorKey("PERIOD_LOCKED"), "managerOvertime.errors.periodLocked");
assert.equal(getManagerOvertimeErrorKey("UNKNOWN"), undefined);

console.log("manager-overtime.test.ts: ok");
