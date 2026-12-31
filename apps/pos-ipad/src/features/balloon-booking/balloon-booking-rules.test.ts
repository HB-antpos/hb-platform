import assert from "node:assert/strict";
import test from "node:test";

import {
  appendNotePhrase,
  applyTextKey,
  formatPhone,
  isCustomerNameValid,
  isPhoneValid,
  normalizePhone,
  shouldCapitalizeNext,
} from "./balloon-booking-form";
import {
  initialPickupSelection,
  isPickupDateEnabled,
  isPickupHourEnabled,
  isPickupMinuteEnabled,
  pickupDateKeys,
  pickupWindow,
  selectionToMs,
  shiftPickup,
  withPickupDate,
  withPickupHour,
} from "./balloon-booking-pickup";
import {
  balloonBookingReminderTimes,
  canSnoozeUntil,
  currentBalloonBookingReminder,
  nextBalloonBookingReminder,
} from "./balloon-booking-reminders";
import {
  addDays,
  dateKeyOf,
  formatClock,
  formatDayClock,
  formatDuration,
  formatSlipDate,
  storeLocalToMs,
  toStoreLocal,
} from "./balloon-booking-time";

const BRISBANE = "Australia/Brisbane";
const SYDNEY = "Australia/Sydney";
const MINUTE = 60_000;
const at = (iso: string) => Date.parse(iso);

test("时区：同一刻昆士兰和悉尼夏令时差 1 小时，来回换算一致", () => {
  const time = at("2027-01-02T05:30:00Z");
  assert.equal(formatClock(time, BRISBANE), "3:30 PM");
  assert.equal(formatClock(time, SYDNEY), "4:30 PM");
  assert.equal(formatSlipDate(time, BRISBANE), "Sat 2 Jan 2027");
  for (const zone of [BRISBANE, SYDNEY]) {
    assert.equal(storeLocalToMs(toStoreLocal(time, zone), zone), time);
  }
  assert.equal(formatClock(at("2027-01-01T14:05:00Z"), BRISBANE), "12:05 AM");
  assert.equal(formatClock(at("2027-01-02T02:05:00Z"), BRISBANE), "12:05 PM");
});

test("时区：悉尼夏令时开始那天 2 点多不存在，结束那天也能换算", () => {
  const gap = { year: 2027, month: 10, day: 3, hour: 2, minute: 30 };
  assert.equal(storeLocalToMs(gap, SYDNEY), null);
  assert.equal(
    storeLocalToMs({ ...gap, hour: 3 }, SYDNEY),
    at("2027-10-02T16:30:00Z"),
  );
  const ending = storeLocalToMs(
    { year: 2027, month: 4, day: 4, hour: 9, minute: 0 },
    SYDNEY,
  );
  assert.equal(ending, at("2027-04-03T23:00:00Z"));
});

test("时区认不出来：按平板自己的时区显示，不报错", () => {
  assert.match(formatClock(at("2027-01-02T05:30:00Z"), "Mars/Base"), /^\d{1,2}:\d{2} [AP]M$/u);
  assert.match(formatClock(at("2027-01-02T05:30:00Z"), ""), /^\d{1,2}:\d{2} [AP]M$/u);
});

test("日期和时长文字", () => {
  const now = at("2026-12-31T00:44:00Z"); // 昆士兰 10:44 AM
  assert.equal(formatDayClock(at("2026-12-31T04:17:00Z"), now, BRISBANE, "zh"), "今天 2:17 PM");
  assert.equal(formatDayClock(at("2027-01-01T04:17:00Z"), now, BRISBANE, "en"), "Tomorrow 2:17 PM");
  assert.equal(formatDayClock(at("2027-01-02T05:30:00Z"), now, BRISBANE, "zh"), "周六 1月2日 3:30 PM");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(formatDuration(213, "zh"), "3 小时 33 分");
  assert.equal(formatDuration(-70, "en"), "1 h 10 min");
  assert.equal(formatDuration(60, "zh"), "1 小时");
  assert.equal(formatDuration(30, "zh"), "30 分钟");
  assert.equal(formatDuration(1440 + 125, "en"), "1 day 2 h");
});

const pending = (pickup: number, scheduled: number, snoozed: number | null = null) => ({
  status: "Pending" as const,
  pickupAtMs: pickup,
  scheduledAtMs: scheduled,
  snoozedUntilMs: snoozed,
});

test("提醒：取货前 2 小时、1 小时、30 分钟；登记时已错过的跳过", () => {
  const pickup = at("2027-01-02T05:30:00Z");
  const before = (minutes: number) => pickup - minutes * MINUTE;
  assert.deepEqual(balloonBookingReminderTimes(pending(pickup, before(300))), [
    before(120), before(60), before(30),
  ]);
  assert.deepEqual(balloonBookingReminderTimes(pending(pickup, before(50))), [before(30)]);
  // 刚好在提醒点上登记：那一次算错过，不会打完单马上弹。
  assert.deepEqual(balloonBookingReminderTimes(pending(pickup, before(60))), [before(30)]);
  // 不到 35 分钟才登记：改为提前 15 分钟。
  assert.deepEqual(balloonBookingReminderTimes(pending(pickup, before(34))), [before(15)]);
  assert.deepEqual(balloonBookingReminderTimes(pending(pickup, before(35))), [before(30)]);
  assert.deepEqual(
    balloonBookingReminderTimes({ ...pending(pickup, before(300)), status: "Completed" }),
    [],
  );
});

test("提醒：刚开机只补最近一次；没人处理就一直算到点；延后期间原定的跳过", () => {
  const pickup = at("2027-01-02T05:30:00Z");
  const before = (minutes: number) => pickup - minutes * MINUTE;
  const booking = pending(pickup, before(300));
  assert.equal(currentBalloonBookingReminder(booking, before(121)), null);
  assert.equal(currentBalloonBookingReminder(booking, before(120)), before(120));
  assert.equal(currentBalloonBookingReminder(booking, before(10)), before(30));
  assert.equal(currentBalloonBookingReminder(booking, pickup + 70 * MINUTE), before(30));

  // 还有 65 分钟时延后 15 分钟：1 小时那次跳过，延后到的那一刻提醒，之后 30 分钟那次照常。
  const snoozed = pending(pickup, before(300), before(50));
  assert.equal(currentBalloonBookingReminder(snoozed, before(60)), null);
  assert.equal(currentBalloonBookingReminder(snoozed, before(50)), before(50));
  assert.equal(currentBalloonBookingReminder(snoozed, before(30)), before(30));
  // 延后到正好是下一次提醒：只算一次。
  assert.deepEqual(
    balloonBookingReminderTimes(pending(pickup, before(300), before(60))),
    [before(60), before(30)],
  );
});

test("延后：下一次提醒是几点、哪几档能选", () => {
  const pickup = at("2027-01-02T05:30:00Z");
  const before = (minutes: number) => pickup - minutes * MINUTE;
  const booking = pending(pickup, before(300));
  assert.equal(nextBalloonBookingReminder(booking, before(118)), before(60));
  assert.equal(nextBalloonBookingReminder(booking, before(20)), pickup);
  assert.equal(nextBalloonBookingReminder(booking, pickup + MINUTE), null);
  // 取货前不能延过取货时间。
  assert.equal(canSnoozeUntil(booking, before(5), before(20)), true);
  assert.equal(canSnoozeUntil(booking, pickup + 10 * MINUTE, before(20)), false);
  // 过点后四档都能选，最多 30 分钟。
  const late = pickup + 70 * MINUTE;
  assert.equal(canSnoozeUntil(booking, late + 30 * MINUTE, late), true);
  assert.equal(canSnoozeUntil(booking, late + 31 * MINUTE, late), false);
  assert.equal(canSnoozeUntil(booking, late, late), false);
});

test("选取货时间：最早 30 分钟后、最晚 14 天后，不能选的变灰", () => {
  const now = at("2026-12-31T00:44:20Z"); // 昆士兰 10:44:20 AM
  const { earliestMs, latestMs } = pickupWindow(now);
  assert.equal(formatClock(earliestMs, BRISBANE), "11:15 AM");
  assert.equal(dateKeyOf(latestMs, BRISBANE), "2027-01-14");
  const days = pickupDateKeys(now, BRISBANE);
  assert.equal(days.length, 15);
  assert.equal(days[0], "2026-12-31");
  assert.equal(days.at(-1), "2027-01-14");
  assert.equal(isPickupHourEnabled("2026-12-31", 10, now, BRISBANE), false);
  assert.equal(isPickupHourEnabled("2026-12-31", 11, now, BRISBANE), true);
  const eleven = { dateKey: "2026-12-31", hour: 11, minute: null };
  assert.equal(isPickupMinuteEnabled(eleven, 10, now, BRISBANE), false);
  assert.equal(isPickupMinuteEnabled(eleven, 14, now, BRISBANE), false);
  assert.equal(isPickupMinuteEnabled(eleven, 15, now, BRISBANE), true);
  // 第 14 天只到同一钟点为止。
  assert.equal(isPickupHourEnabled("2027-01-14", 10, now, BRISBANE), true);
  assert.equal(isPickupHourEnabled("2027-01-14", 11, now, BRISBANE), false);
});

test("选取货时间：点钟点自动带上能选的分钟，换日期保留钟点", () => {
  const now = at("2026-12-31T00:44:20Z");
  const start = initialPickupSelection(now, BRISBANE);
  assert.deepEqual(start, { dateKey: "2026-12-31", hour: null, minute: null });
  assert.equal(selectionToMs(start, BRISBANE), null);
  const eleven = withPickupHour(start, 11, now, BRISBANE);
  assert.equal(eleven.minute, 15);
  const two = withPickupHour(eleven, 14, now, BRISBANE);
  assert.deepEqual(two, { dateKey: "2026-12-31", hour: 14, minute: 15 });
  assert.deepEqual(withPickupDate(two, "2027-01-02", now, BRISBANE), {
    dateKey: "2027-01-02", hour: 14, minute: 15,
  });
  // 最后一天 14 点已经超出 14 天：钟点清掉重选。
  assert.deepEqual(withPickupDate(two, "2027-01-14", now, BRISBANE), {
    dateKey: "2027-01-14", hour: null, minute: null,
  });
  // 9 点里 5 分一格的都太早，也要落在能选的分钟上。
  const late = at("2026-12-31T11:28:00Z"); // 9:28 PM
  assert.equal(withPickupHour(initialPickupSelection(late, BRISBANE), 21, late, BRISBANE).minute, 58);
});

test("选取货时间：晚上 10 点半以后默认停在明天", () => {
  const late = at("2026-12-31T12:31:00Z"); // 10:31 PM
  assert.equal(isPickupDateEnabled("2026-12-31", late, BRISBANE), false);
  assert.equal(initialPickupSelection(late, BRISBANE).dateKey, "2027-01-01");
});

test("−10 分 / +10 分：可以跨小时和跨天，超出范围就不给动", () => {
  const now = at("2026-12-31T00:44:20Z");
  const near = { dateKey: "2026-12-31", hour: 11, minute: 55 };
  assert.deepEqual(shiftPickup(near, 10, now, BRISBANE), {
    dateKey: "2026-12-31", hour: 12, minute: 5,
  });
  assert.equal(shiftPickup({ ...near, minute: 20 }, -10, now, BRISBANE), null);
  assert.deepEqual(
    shiftPickup({ dateKey: "2026-12-31", hour: 23, minute: 55 }, 10, now, BRISBANE),
    { dateKey: "2027-01-01", hour: 0, minute: 5 },
  );
  assert.equal(shiftPickup({ dateKey: "2026-12-31", hour: null, minute: null }, 10, now, BRISBANE), null);
});

test("电话：手机和四个区号的座机，常见写法都收", () => {
  for (const value of ["0412345678", "0412 345 678", "+61 412 345 678", "(07) 3456 7890", "02-9876-5432"]) {
    assert.equal(isPhoneValid(value), true, value);
  }
  for (const value of ["", "041234567", "04123456789", "0512345678", "1300123456", "041234567a"]) {
    assert.equal(isPhoneValid(value), false, value);
  }
  assert.equal(normalizePhone("+61 412-345-678"), "0412345678");
  assert.equal(formatPhone("0412345678"), "0412 345 678");
  assert.equal(formatPhone("0734567890"), "07 3456 7890");
  assert.equal(formatPhone("04123"), "0412 3");
});

test("姓名和备注键盘：长度、空格、自动大写、常用短语", () => {
  assert.equal(isCustomerNameValid("  "), false);
  assert.equal(isCustomerNameValid("x".repeat(40)), true);
  assert.equal(isCustomerNameValid("x".repeat(41)), false);
  assert.equal(applyTextKey("", { kind: "space" }, 40), "");
  assert.equal(applyTextKey("Amy", { kind: "space" }, 40), "Amy ");
  assert.equal(applyTextKey("Amy ", { kind: "space" }, 40), "Amy ");
  assert.equal(applyTextKey("ab", { kind: "char", char: "c" }, 2), "ab");
  assert.equal(applyTextKey("ab", { kind: "backspace" }, 2), "a");
  assert.equal(applyTextKey("ab", { kind: "clear" }, 2), "");
  assert.equal(shouldCapitalizeNext("", "note"), true);
  assert.equal(shouldCapitalizeNext("Amy ", "name"), true);
  assert.equal(shouldCapitalizeNext("pink ", "note"), false);
  assert.equal(appendNotePhrase("", "Add weight"), "Add weight");
  assert.equal(appendNotePhrase("Pink ribbon", "Add weight"), "Pink ribbon, Add weight");
  assert.equal(appendNotePhrase("add weight", "Add weight"), "add weight");
  assert.equal(appendNotePhrase("x".repeat(75), "Add weight"), "x".repeat(75));
});
