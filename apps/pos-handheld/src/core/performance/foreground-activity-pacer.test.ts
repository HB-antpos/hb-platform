import assert from "node:assert/strict";
import test from "node:test";

import {
  BACKGROUND_BUSY_BATCH_SIZE,
  BACKGROUND_IDLE_BATCH_SIZE,
  FOREGROUND_BUSY_HOLD_MS,
  FOREGROUND_MAX_DEFER_MS,
  FOREGROUND_QUIET_WINDOW_MS,
  ForegroundActivityPacer,
} from "./foreground-activity-pacer";

/** 虚拟时钟：只在所有微任务跑完后才推进到下一个定时点，结果与机器快慢无关。 */
class VirtualClock {
  private current = 0;
  private sequence = 0;
  private timers: { at: number; sequence: number; resolve: () => void }[] = [];

  public readonly now = (): number => this.current;

  public readonly sleep = (
    milliseconds: number,
    signal?: AbortSignal,
  ): Promise<void> =>
    new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = {
        at: this.current + Math.max(0, milliseconds),
        sequence: this.sequence++,
        resolve,
      };
      this.timers.push(timer);
      signal?.addEventListener(
        "abort",
        () => {
          this.timers = this.timers.filter((candidate) => candidate !== timer);
          resolve();
        },
        { once: true },
      );
    });

  public async runUntilSettled(limitMs = 60_000): Promise<void> {
    while (true) {
      await flushMicrotasks();
      if (this.timers.length === 0) return;
      this.timers.sort(
        (left, right) => left.at - right.at || left.sequence - right.sequence,
      );
      const next = this.timers.shift()!;
      this.current = Math.max(this.current, next.at);
      if (this.current > limitMs) throw new Error("virtual clock overrun");
      next.resolve();
    }
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function createPacer(clock: VirtualClock): ForegroundActivityPacer {
  return new ForegroundActivityPacer({ now: clock.now, sleep: clock.sleep });
}

test("没有前台活动时立即放行整批，不进入等待", async () => {
  const clock = new VirtualClock();
  let sleeps = 0;
  const pacer = new ForegroundActivityPacer({
    now: clock.now,
    sleep: async () => {
      sleeps += 1;
    },
  });

  assert.equal(await pacer.beforeBatch(), BACKGROUND_IDLE_BATCH_SIZE);
  assert.equal(sleeps, 0);
  assert.equal(pacer.isForegroundBusy(), false);
});

test("刚扫过码时先等前台安静，再切成小批", async () => {
  const clock = new VirtualClock();
  const pacer = createPacer(clock);
  pacer.noteForegroundActivity();

  let releasedAt: number | null = null;
  let size: number | null = null;
  void pacer.beforeBatch().then((value) => {
    releasedAt = clock.now();
    size = value;
  });
  await clock.runUntilSettled();

  assert.equal(releasedAt, FOREGROUND_QUIET_WINDOW_MS);
  assert.equal(size, BACKGROUND_BUSY_BATCH_SIZE);
});

test("等待中又来一枪会顺延安静截止时间", async () => {
  const clock = new VirtualClock();
  const pacer = createPacer(clock);
  pacer.noteForegroundActivity();

  let releasedAt: number | null = null;
  void pacer.beforeBatch().then(() => {
    releasedAt = clock.now();
  });
  void clock.sleep(500).then(() => pacer.noteForegroundActivity());
  await clock.runUntilSettled();

  assert.equal(releasedAt, 500 + FOREGROUND_QUIET_WINDOW_MS);
});

test("前台活跃期过后恢复整批", async () => {
  const clock = new VirtualClock();
  const pacer = createPacer(clock);
  pacer.noteForegroundActivity();

  let size: number | null = null;
  void clock.sleep(FOREGROUND_BUSY_HOLD_MS).then(async () => {
    size = await pacer.beforeBatch();
  });
  await clock.runUntilSettled();

  assert.equal(size, BACKGROUND_IDLE_BATCH_SIZE);
});

test("持续扫码时不会饿死：每次最多让路 maxDefer 后放行一小批", async () => {
  const clock = new VirtualClock();
  const pacer = createPacer(clock);
  let scanning = true;
  // 每 200ms 一枪，持续 12 秒：前台始终不安静。
  void (async () => {
    while (scanning && clock.now() < 12_000) {
      pacer.noteForegroundActivity();
      await clock.sleep(200);
    }
  })();

  const releases: { at: number; size: number }[] = [];
  void (async () => {
    for (let batch = 0; batch < 3; batch += 1) {
      const size = await pacer.beforeBatch();
      releases.push({ at: clock.now(), size });
    }
    scanning = false;
  })();
  await clock.runUntilSettled();

  assert.deepEqual(releases, [
    { at: FOREGROUND_MAX_DEFER_MS, size: BACKGROUND_BUSY_BATCH_SIZE },
    { at: FOREGROUND_MAX_DEFER_MS * 2, size: BACKGROUND_BUSY_BATCH_SIZE },
    { at: FOREGROUND_MAX_DEFER_MS * 3, size: BACKGROUND_BUSY_BATCH_SIZE },
  ]);
});

test("取消信号触发后立即返回，交给调用方抛出取消", async () => {
  const clock = new VirtualClock();
  const pacer = createPacer(clock);
  pacer.noteForegroundActivity();
  const controller = new AbortController();

  let releasedAt: number | null = null;
  void pacer.beforeBatch(controller.signal).then(() => {
    releasedAt = clock.now();
  });
  void clock.sleep(100).then(() => controller.abort());
  await clock.runUntilSettled();

  assert.equal(releasedAt, 100);
});

test("等待实现抛错时不再让路，避免后台任务永久卡住", async () => {
  let now = 0;
  const pacer = new ForegroundActivityPacer({
    now: () => now,
    sleep: async () => {
      throw new Error("timer unavailable");
    },
  });
  pacer.noteForegroundActivity();
  now = 10;

  assert.equal(await pacer.beforeBatch(), BACKGROUND_BUSY_BATCH_SIZE);
});
