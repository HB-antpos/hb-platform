// 实时连接的保持：断了重连、间隔拉长、切后台停掉。
import assert from "node:assert/strict";
import test from "node:test";
import { createChatRealtime, type ChatConnectionHandlers } from "./realtime";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const log = { states: [] as string[], events: [] as string[], stopped: 0 };
  const attempts: { handlers: ChatConnectionHandlers; open: () => Promise<void>; fail: () => Promise<void> }[] = [];
  let timer: { run: () => void; delay: number } | null = null;
  let clock = 0;
  const realtime = createChatRealtime({
    connect: (handlers) =>
      new Promise((resolve, reject) => {
        attempts.push({
          handlers,
          open: () => (resolve({ stop: async () => void (log.stopped += 1) }), settle() as Promise<void>),
          fail: () => (reject(new Error("连不上")), settle() as Promise<void>),
        });
      }),
    onEvent: (name) => log.events.push(name),
    onStateChange: (state) => log.states.push(state),
    schedule: (run, delay) => {
      const mine = { run, delay };
      timer = mine;
      return () => {
        if (timer === mine) timer = null;
      };
    },
    now: () => clock,
  });
  return {
    realtime,
    log,
    attempts,
    last: () => attempts[attempts.length - 1],
    delay: () => timer?.delay ?? null,
    advance: (ms: number) => void (clock += ms),
    fire: () => {
      const due = timer;
      timer = null;
      due?.run();
    },
  };
}

test("连不上时间隔逐步拉长，最长 30 秒", async () => {
  const run = setup();
  run.realtime.start();
  const delays: (number | null)[] = [];
  for (let index = 0; index < 6; index += 1) {
    await run.last().fail();
    delays.push(run.delay());
    run.fire();
  }
  assert.deepEqual(delays, [1_000, 2_000, 5_000, 10_000, 30_000, 30_000]);
  assert.deepEqual([...new Set(run.log.states)], ["connecting", "offline"]);
  await run.last().open();
  assert.equal(run.log.states[run.log.states.length - 1], "online");
});

test("连得好好的被断开（令牌到期）：一秒后重连，不提示断线", async () => {
  const run = setup();
  run.realtime.start();
  await run.last().open();
  run.advance(15 * 60_000);
  run.last().handlers.onClose();
  assert.deepEqual(run.log.states, ["connecting", "online", "connecting"]);
  assert.equal(run.delay(), 1_000);
});

test("一连上就断：间隔继续拉长，不会每秒重连", async () => {
  const run = setup();
  run.realtime.start();
  for (const expected of [1_000, 2_000, 5_000]) {
    await run.last().open();
    run.last().handlers.onClose();
    assert.equal(run.delay(), expected);
    assert.equal(run.log.states[run.log.states.length - 1], "offline");
    run.fire();
  }
});

test("停止以后：取消重连、关掉连接，迟到的事件和断开通知都不理", async () => {
  const run = setup();
  run.realtime.start();
  await run.last().open();
  run.last().handlers.onEvent("message", {});
  run.realtime.stop();
  run.last().handlers.onEvent("message", {});
  run.last().handlers.onClose();
  assert.deepEqual(run.log.events, ["message"]);
  assert.equal(run.log.stopped, 1);
  assert.equal(run.delay(), null);

  run.realtime.start();
  await run.last().fail();
  run.realtime.stop();
  assert.equal(run.delay(), null);
});

test("还没连好就停止：连好以后马上关掉，不留下多余的连接", async () => {
  const run = setup();
  run.realtime.start();
  const slow = run.last();
  run.realtime.stop();
  run.realtime.start();
  await slow.open();
  assert.equal(run.log.stopped, 1);
  assert.equal(run.log.states.includes("online"), false);
  await run.last().open();
  assert.equal(run.log.stopped, 1);
  assert.equal(run.attempts.length, 2);
});
