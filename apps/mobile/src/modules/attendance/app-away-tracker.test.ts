import assert from "node:assert/strict";
import test from "node:test";
import { createAppAwayTracker } from "./app-away-tracker";

test("一直在前台时次数和时长都是 0", () => {
  let now = 0;
  const tracker = createAppAwayTracker(() => now);
  tracker.reset("active");
  now += 9_000;
  assert.deepEqual(tracker.snapshot(), { count: 0, inactiveMs: 0, backgroundMs: 0 });
});

test("锁屏：inactive 再到 background 只算离开一次，时长分开记", () => {
  let now = 0;
  const tracker = createAppAwayTracker(() => now);
  tracker.reset("active");
  now += 2_000;
  tracker.onChange("inactive");
  now += 300;
  tracker.onChange("background");
  now += 120_000;
  tracker.onChange("active");
  now += 1_000;
  assert.deepEqual(tracker.snapshot(), { count: 1, inactiveMs: 300, backgroundMs: 120_000 });
});

test("还在后台时取读数，也要算上到此刻为止的时长", () => {
  let now = 0;
  const tracker = createAppAwayTracker(() => now);
  tracker.reset("active");
  tracker.onChange("background");
  now += 5_000;
  assert.deepEqual(tracker.snapshot(), { count: 1, inactiveMs: 0, backgroundMs: 5_000 });
  now += 5_000;
  assert.equal(tracker.snapshot().backgroundMs, 10_000);
});

test("系统弹框只让 App 变 inactive，不算进后台时长", () => {
  let now = 0;
  const tracker = createAppAwayTracker(() => now);
  tracker.reset("active");
  tracker.onChange("inactive");
  now += 4_000;
  tracker.onChange("active");
  assert.deepEqual(tracker.snapshot(), { count: 1, inactiveMs: 4_000, backgroundMs: 0 });
});

test("每次扫码开始 reset 后不带上一次的读数，重复的状态通知不重复计数", () => {
  let now = 0;
  const tracker = createAppAwayTracker(() => now);
  tracker.onChange("background");
  now += 3_000;
  tracker.onChange("active");
  tracker.reset("active");
  tracker.onChange("active");
  now += 1_000;
  assert.deepEqual(tracker.snapshot(), { count: 0, inactiveMs: 0, backgroundMs: 0 });
});
