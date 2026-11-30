import assert from "node:assert/strict";
import test from "node:test";

import {
  formatStatusClock,
  millisecondsToNextMinute,
} from "./status-clock-format";

// 用本地时间构造，结果与运行机器的时区无关。
const tuesday = new Date(2026, 11, 1, 7, 5, 30, 0);

test("中文显示 24 小时时间与「月日 周几」", () => {
  assert.deepEqual(formatStatusClock(tuesday, "zh-CN"), {
    time: "07:05",
    date: "12月1日 周二",
  });
});

test("英文显示「星期 日 月」", () => {
  assert.deepEqual(formatStatusClock(tuesday, "en"), {
    time: "07:05",
    date: "Tue 1 Dec",
  });
});

test("下午时间不换算成 12 小时制", () => {
  assert.equal(
    formatStatusClock(new Date(2026, 11, 6, 23, 59), "zh").time,
    "23:59",
  );
});

test("定时器对齐到下一个整分钟，且至少等 1 秒", () => {
  assert.equal(millisecondsToNextMinute(tuesday), 30_000);
  assert.equal(millisecondsToNextMinute(new Date(2026, 11, 1, 7, 6, 0, 0)), 60_000);
  assert.equal(millisecondsToNextMinute(new Date(2026, 11, 1, 7, 5, 59, 900)), 1000);
});
