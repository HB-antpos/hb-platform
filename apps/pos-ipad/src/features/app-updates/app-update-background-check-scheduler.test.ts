import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS,
  APP_UPDATE_BACKGROUND_CHECK_RETRY_INTERVAL_MS,
  APP_UPDATE_BACKGROUND_CHECK_TICK_MS,
  AppUpdateBackgroundCheckScheduler,
  type AppUpdateBackgroundCheckResult,
} from "./app-update-background-check-scheduler";

const MINUTE = 60 * 1_000;

/** 手动驱动的调度器：节拍由测试调用 tick()，时钟与随机数可控。 */
function harness(
  options: {
    result?: () => AppUpdateBackgroundCheckResult | Promise<AppUpdateBackgroundCheckResult>;
    canCheck?: () => boolean;
    random?: number;
  } = {},
) {
  let now = 0;
  let checks = 0;
  const errors: unknown[] = [];
  const timers: { delayMs: number; cleared: boolean }[] = [];
  const scheduler = new AppUpdateBackgroundCheckScheduler({
    check: async () => {
      checks += 1;
      return options.result ? options.result() : "ok";
    },
    canCheck: options.canCheck ?? (() => true),
    now: () => now,
    random: () => options.random ?? 0,
    setInterval: (_callback, delayMs) => {
      const timer = { delayMs, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearInterval: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
    onError: (error) => errors.push(error),
  });
  return {
    scheduler,
    timers,
    errors,
    checks: () => checks,
    async at(value: number) {
      now = value;
      await scheduler.tick();
    },
  };
}

test("默认每 30 分钟检查一次、快速重试 5 分钟、基础节拍 60 秒（不挂长定时器）", () => {
  assert.equal(APP_UPDATE_BACKGROUND_CHECK_INTERVAL_MS, 30 * MINUTE);
  assert.equal(APP_UPDATE_BACKGROUND_CHECK_RETRY_INTERVAL_MS, 5 * MINUTE);
  assert.equal(APP_UPDATE_BACKGROUND_CHECK_TICK_MS, MINUTE);
  const env = harness();
  env.scheduler.start();
  assert.deepEqual(env.timers, [{ delayMs: MINUTE, cleared: false }]);
  // 重复 start 不会挂第二个节拍。
  env.scheduler.start();
  assert.equal(env.timers.length, 1);
});

test("启动后满一个间隔才第一次检查，之后按间隔继续；随机延迟最多 6 分钟", async () => {
  const env = harness({ random: 1 });
  env.scheduler.start();
  await env.at(29 * MINUTE);
  await env.at(35 * MINUTE);
  assert.equal(env.checks(), 0);
  await env.at(36 * MINUTE);
  assert.equal(env.checks(), 1);
  await env.at(71 * MINUTE);
  assert.equal(env.checks(), 1);
  await env.at(72 * MINUTE);
  assert.equal(env.checks(), 2);
});

test("没连上（retry）或抛错时改用 5 分钟快速重试；抛错只记录不终止循环", async () => {
  let result: AppUpdateBackgroundCheckResult | "throw" = "retry";
  const env = harness({
    result: () => {
      if (result === "throw") throw new Error("boom");
      return result;
    },
  });
  env.scheduler.start();
  await env.at(30 * MINUTE);
  assert.equal(env.checks(), 1);
  await env.at(34 * MINUTE);
  assert.equal(env.checks(), 1);
  result = "throw";
  await env.at(35 * MINUTE);
  assert.equal(env.checks(), 2);
  assert.equal(env.errors.length, 1);
  result = "ok";
  await env.at(40 * MINUTE);
  assert.equal(env.checks(), 3);
  await env.at(60 * MINUTE);
  assert.equal(env.checks(), 3);
  await env.at(70 * MINUTE);
  assert.equal(env.checks(), 4);
});

test("App 不在前台时不检查，回到前台后的第一个节拍立即补查", async () => {
  let active = false;
  const env = harness({ canCheck: () => active });
  env.scheduler.start();
  await env.at(30 * MINUTE);
  await env.at(45 * MINUTE);
  assert.equal(env.checks(), 0);
  active = true;
  await env.at(46 * MINUTE);
  assert.equal(env.checks(), 1);
});

test("上一轮（可能在后台下载）没结束时不叠加；停止后不再检查并清掉节拍", async () => {
  let release!: () => void;
  const pending = new Promise<AppUpdateBackgroundCheckResult>((resolve) => {
    release = () => resolve("ok");
  });
  const env = harness({ result: () => pending });
  env.scheduler.start();
  const first = env.at(30 * MINUTE);
  await env.at(31 * MINUTE);
  assert.equal(env.checks(), 1);
  release();
  await first;

  env.scheduler.stop();
  assert.equal(env.timers[0]?.cleared, true);
  await env.at(200 * MINUTE);
  assert.equal(env.checks(), 1);
  // 停止后再 start 也不会复活。
  env.scheduler.start();
  assert.equal(env.timers.length, 1);
});

test("系统时钟回拨时视为到期，不会因回拨长时间不检查", async () => {
  const env = harness();
  env.scheduler.start();
  await env.at(30 * MINUTE);
  assert.equal(env.checks(), 1);
  await env.at(-24 * 60 * MINUTE);
  assert.equal(env.checks(), 2);
});
