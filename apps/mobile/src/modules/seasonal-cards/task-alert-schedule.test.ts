import assert from "node:assert/strict";
import {
  buildTaskAlertStorageKey,
  isTaskAlertDue,
  parseTaskAlertLog,
  recordTaskAlerts,
} from "./task-alert-schedule";
import type { SeasonalCardTask } from "./types";

const NOW = Date.UTC(2027, 0, 7, 0, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const FIRST = "2027-01-06T22:00:00Z";
const REMINDED = "2027-01-07T00:00:00Z";

function task(
  stores: { code: string; done?: boolean; daysLeft?: number; alertedAt?: string }[],
  taskGuid = "t1",
): SeasonalCardTask {
  return {
    taskGuid,
    seasonYear: 2026,
    cardType: 1,
    dueDate: "2027-01-11",
    closesOn: "2027-01-22",
    message: "",
    stores: stores.map((item) => ({
      storeCode: item.code,
      storeName: item.code,
      isCompleted: item.done ?? false,
      daysLeft: item.daysLeft ?? 4,
      alertedAt: item.alertedAt ?? FIRST,
      suppliers: [],
    })),
  };
}

assert.notEqual(buildTaskAlertStorageKey("a"), buildTaskAlertStorageKey("b"), "换账号各记各的");

// ---- 新任务：立刻弹；记下之后 4 小时内不弹 ----
const one = task([{ code: "1001" }]);
assert.equal(isTaskAlertDue(one, undefined, NOW), true, "没弹过就弹");
const log = recordTaskAlerts({}, [one], one, NOW);
assert.equal(isTaskAlertDue(one, log.t1, NOW), false, "刚弹过不连弹");
assert.equal(isTaskAlertDue(one, log.t1, NOW + 4 * HOUR - 1), false);
assert.equal(isTaskAlertDue(one, log.t1, NOW + 4 * HOUR), true, "点「稍后」4 小时后再弹");
assert.equal(
  isTaskAlertDue(one, parseTaskAlertLog(JSON.stringify(log)).t1, NOW + HOUR),
  false,
  "杀掉 App 重开：从本机读回来，不提前弹",
);

// ---- 截止当天和超期：每小时一次 ----
for (const daysLeft of [0, -3]) {
  const urgent = task([{ code: "1001", daysLeft }]);
  assert.equal(isTaskAlertDue(urgent, log.t1, NOW + 59 * MINUTE), false);
  assert.equal(isTaskAlertDue(urgent, log.t1, NOW + HOUR), true, `daysLeft=${daysLeft} 每小时一次`);
}
assert.equal(
  isTaskAlertDue(task([{ code: "1001" }, { code: "1002", done: true, daysLeft: 0 }]), log.t1, NOW + HOUR),
  false,
  "填完的店不影响节奏",
);

// ---- 催办、新加的店：立刻弹 ----
assert.equal(isTaskAlertDue(task([{ code: "1001", alertedAt: REMINDED }]), log.t1, NOW + MINUTE), true, "催办后立刻弹");
assert.equal(isTaskAlertDue(task([{ code: "1001" }, { code: "1002" }]), log.t1, NOW + MINUTE), true, "新加的店立刻弹");
assert.equal(
  isTaskAlertDue(task([{ code: "1001" }, { code: "1002", done: true, alertedAt: REMINDED }]), log.t1, NOW + MINUTE),
  false,
  "已填完的店催办时间变了也不弹",
);

// ---- 填完的店又变回没填完（后台加了供应商） ----
const partial = task([{ code: "1001" }, { code: "1002", done: true }]);
const partialLog = recordTaskAlerts({}, [partial], partial, NOW);
assert.deepEqual(partialLog.t1.alertedAt, { 1001: FIRST }, "只记没填完的店");
assert.equal(isTaskAlertDue(task([{ code: "1001" }, { code: "1002" }]), partialLog.t1, NOW + MINUTE), true);

// ---- 全部填完不弹；手机时钟往回拨 ----
assert.equal(isTaskAlertDue(task([{ code: "1001", done: true }]), undefined, NOW), false);
assert.equal(isTaskAlertDue(one, log.t1, NOW - 2 * MINUTE), false, "几分钟以内的偏差属于正常抖动");
assert.equal(isTaskAlertDue(one, log.t1, NOW - 6 * MINUTE), true, "时钟往回拨太多就当作已到点");

// ---- 记录：保留其他任务的，清掉已经结束的 ----
const second = task([{ code: "1001" }], "t2");
const merged = recordTaskAlerts({ ...log, ended: log.t1 }, [one, second], second, NOW + HOUR);
assert.deepEqual(Object.keys(merged).sort(), ["t1", "t2"]);
assert.equal(merged.t1.shownAtMs, NOW);
assert.equal(merged.t2.shownAtMs, NOW + HOUR);

// ---- 本机内容不可信 ----
for (const bad of [null, undefined, "", "abc", "[]", "1", "null", '{"t1":null}', '{"t1":{"shownAtMs":"x","alertedAt":{}}}', '{"t1":{"shownAtMs":1}}']) {
  assert.deepEqual(parseTaskAlertLog(bad), {}, `${bad} 当作没弹过`);
}

console.log("task-alert-schedule.test.ts: ok");
