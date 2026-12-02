import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateRestartReminder,
  localDayKey,
  shouldShowRestartReminder,
} from "./restart-reminder";

const DAY_MS = 24 * 60 * 60 * 1000;

test("运行不满 7 天不提醒，满 7 天温和提示，满 10 天升级为醒目提示", () => {
  assert.equal(evaluateRestartReminder(0), null);
  assert.equal(evaluateRestartReminder(7 * DAY_MS - 1), null);
  assert.deepEqual(evaluateRestartReminder(7 * DAY_MS), {
    level: "warn",
    days: 7,
  });
  assert.deepEqual(evaluateRestartReminder(9 * DAY_MS + 5 * 3_600_000), {
    level: "warn",
    days: 9,
  });
  assert.deepEqual(evaluateRestartReminder(10 * DAY_MS), {
    level: "urgent",
    days: 10,
  });
  assert.deepEqual(evaluateRestartReminder(30 * DAY_MS), {
    level: "urgent",
    days: 30,
  });
});

test("运行时长不合法时不提醒，避免原生层异常造成误报", () => {
  assert.equal(evaluateRestartReminder(Number.NaN), null);
  assert.equal(evaluateRestartReminder(-1), null);
  assert.equal(evaluateRestartReminder(Number.POSITIVE_INFINITY), null);
});

test("「今日不再提醒」只压住 warn 且次日自动恢复；urgent 一直显示", () => {
  const warn = evaluateRestartReminder(8 * DAY_MS);
  const urgent = evaluateRestartReminder(11 * DAY_MS);
  const today = new Date(2026, 11, 2, 20, 0, 0);
  const tomorrow = new Date(2026, 11, 3, 8, 0, 0);

  assert.equal(shouldShowRestartReminder(null, null, today), false);
  assert.equal(shouldShowRestartReminder(warn, null, today), true);
  assert.equal(shouldShowRestartReminder(warn, localDayKey(today), today), false);
  assert.equal(
    shouldShowRestartReminder(warn, localDayKey(today), tomorrow),
    true,
  );
  assert.equal(
    shouldShowRestartReminder(urgent, localDayKey(today), today),
    true,
  );
});

test("localDayKey 按本地日历日补零", () => {
  assert.equal(localDayKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});
