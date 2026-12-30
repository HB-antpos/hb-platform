import assert from "node:assert/strict";
import test from "node:test";

import type { SquareDirectEvent } from "./square-direct-log";
import { SquareDirectRegistrar } from "./square-direct-registrar";
import type { SquareDirectPendingCheckout } from "./square-direct-state-repository";
import {
  FakePosApi,
  httpError,
  MemoryState,
  offlineError,
  settleMicrotasks,
  VirtualClock,
} from "./square-direct-test-support";

const device = { storeCode: "1042", deviceCode: "POS_1042_0047" };
const ORIGIN = "POST /api/v1/square/checkouts/checkout-1/origin";
const LINK = "GET /api/v1/square/checkouts/checkout-1";
const linked = { checkoutId: "checkout-1", status: "COMPLETED", paymentIds: ["payment-1"] };

function setup(handler: (line: string) => unknown, pending: readonly SquareDirectPendingCheckout[] = []) {
  const clock = new VirtualClock();
  const state = new MemoryState();
  state.pending = pending;
  const api = new FakePosApi((request) => handler(`${request.method} ${request.url}`));
  const events: SquareDirectEvent[] = [];
  const disabled: string[] = [];
  const registrar = new SquareDirectRegistrar({
    api,
    state,
    device,
    nowMs: clock.now,
    sleep: clock.sleep,
    onServerDisabled: (environment) => disabled.push(environment),
    report: (event) => events.push(event),
  });
  return { clock, state, api, events, disabled, registrar };
}

const pendingItem = (checkoutId: string, overrides: Partial<SquareDirectPendingCheckout> = {}) => ({
  environment: "Production" as const,
  checkoutId,
  paymentId: null,
  needsOrigin: true,
  needsPaymentLink: false,
  ...device,
  createdAtIso: "2026-12-06T00:00:00.000Z",
  ...overrides,
});

test("先把待登记落库再去登记；付款完成后补付款号，两步都成功才移出清单", async () => {
  let release: ((data: unknown) => void) | undefined;
  const { state, api, registrar } = setup((line) =>
    line === ORIGIN ? new Promise((resolve) => (release = resolve)) : linked,
  );
  await registrar.checkoutCreated("Production", "checkout-1");
  assert.equal(state.pending.length, 1);
  assert.equal(state.pending[0]?.needsOrigin, true);

  // 登记还没回来，顾客已经刷完卡。
  await registrar.checkoutCompleted("Production", "checkout-1", "payment-1");
  assert.equal(registrar.findByPayment("Production", "payment-1")?.needsPaymentLink, true);
  release?.({ checkoutId: "checkout-1" });
  await settleMicrotasks();
  assert.deepEqual(api.lines(), [ORIGIN, LINK]);
  assert.deepEqual(state.pending, []);
  assert.equal(registrar.pendingCount, 0);

  // 同一笔再看到已完成不重复补。
  await registrar.checkoutCompleted("Production", "checkout-1", "payment-1");
  await settleMicrotasks();
  assert.equal(api.calls.length, 2);
});

test("断网和 5xx 最多试 3 次，之后留在清单里；重启后从本机读回接着补", async () => {
  const first = setup(() => {
    throw offlineError();
  });
  await first.registrar.checkoutCreated("Production", "checkout-1");
  await first.clock.advance(60_000);
  assert.equal(first.api.calls.length, 3);
  assert.equal(first.state.pending.length, 1);

  const restarted = setup(() => linked, first.state.pending);
  await restarted.registrar.initialize();
  await restarted.registrar.flush();
  assert.deepEqual(restarted.api.lines(), [ORIGIN]);
  assert.deepEqual(restarted.state.pending, []);
});

test("补登一次最多 20 笔、30 秒内不重复；POS API 连不上就停，其他失败不挡后面的", async () => {
  const items = Array.from({ length: 25 }, (_, index) => pendingItem(`checkout-${index}`));
  const offline = setup(() => {
    throw offlineError();
  }, items);
  await offline.registrar.initialize();
  await offline.registrar.flush();
  assert.equal(offline.api.calls.length, 1);

  const partial = setup((line) => {
    if (line.includes("checkout-0/")) throw httpError(500);
    return null;
  }, items);
  await partial.registrar.initialize();
  await partial.registrar.flush();
  assert.equal(partial.api.calls.length, 20);
  assert.equal(partial.registrar.pendingCount, 6);
  await partial.registrar.flush();
  assert.equal(partial.api.calls.length, 20);
  await partial.clock.advance(30_000);
  await partial.registrar.flush();
  assert.equal(partial.api.calls.length, 26);
  assert.deepEqual(partial.state.pending.map((item) => item.checkoutId), ["checkout-0"]);
});

test("服务端明确说不是本机的才移出清单；没权限、登录过期留着，不反复重试", async () => {
  for (const code of ["SQUARE_DIRECT_ORIGIN_MISMATCH", "SQUARE_CHECKOUT_SCOPE_CONFLICT"]) {
    const { registrar, state, events, api } = setup(() => {
      throw httpError(403, code);
    });
    await registrar.checkoutCreated("Production", "checkout-1");
    await settleMicrotasks();
    assert.deepEqual(state.pending, [], code);
    assert.equal(api.calls.length, 1);
    assert.deepEqual(events.map((event) => [event.operation, event.outcome, event.reason]), [["origin", "dropped", code]]);
  }
  for (const error of [httpError(401), httpError(403, "PERMISSION_DENIED"), new Error("bug")]) {
    const { registrar, state, api, clock } = setup(() => {
      throw error;
    });
    await registrar.checkoutCreated("Production", "checkout-1");
    await clock.advance(60_000);
    assert.equal(state.pending.length, 1);
    assert.equal(api.calls.length, 1);
  }
});

test("登记时发现总部关了开关：通知网关停止新建，这笔留着以后补", async () => {
  const { registrar, state, disabled } = setup(() => {
    throw httpError(403, "SQUARE_DIRECT_DISABLED");
  });
  await registrar.checkoutCreated("Production", "checkout-1");
  await settleMicrotasks();
  assert.deepEqual(disabled, ["Production"]);
  assert.equal(state.pending.length, 1);
});

test("补付款号时服务端说没有归属：退回去重新登记；没带付款号的回包不算补上", async () => {
  const responses: unknown[] = [
    null,
    httpError(403, "DEVICE_SCOPE_FORBIDDEN"),
    null,
    { checkoutId: "checkout-1", status: "COMPLETED", paymentIds: [] },
    linked,
  ];
  const { registrar, state, api, clock } = setup(() => {
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  await registrar.checkoutCreated("Production", "checkout-1");
  await registrar.checkoutCompleted("Production", "checkout-1", "payment-1");
  await clock.advance(10_000);
  assert.deepEqual(api.lines(), [ORIGIN, LINK, ORIGIN, LINK, LINK]);
  assert.deepEqual(state.pending, []);
});

test("别的设备身份留下的记录只保留不处理，超过 30 天的不再试", async () => {
  const foreign = pendingItem("checkout-old-device", { deviceCode: "POS_1013_0001", storeCode: "1013" });
  const expired = pendingItem("checkout-expired", { createdAtIso: "2026-11-01T00:00:00.000Z" });
  const { registrar, state, api } = setup(() => null, [foreign, expired, pendingItem("checkout-1")]);
  await registrar.initialize();
  assert.equal(registrar.pendingCount, 1);
  await registrar.flush();
  assert.deepEqual(api.lines(), [ORIGIN]);
  assert.deepEqual(state.pending, [foreign]);
});

test("启动时没读到旧清单：不会被新付款整份覆盖，读得到之后两笔都补登", async () => {
  const old = pendingItem("checkout-old");
  const { registrar, state, clock } = setup(() => new Promise(() => undefined), [old]);
  state.failLoadPending = true;
  await assert.rejects(registrar.initialize());
  await registrar.checkoutCreated("Production", "checkout-new");
  assert.deepEqual(state.pending, [old], "还没读到旧的，就先不写");

  state.failLoadPending = false;
  await registrar.checkoutCompleted("Production", "checkout-new", "payment-new");
  assert.deepEqual(new Set(state.pending.map((item) => item.checkoutId)), new Set(["checkout-old", "checkout-new"]));
  assert.equal(registrar.pendingCount, 2);

  // 之后没有新付款，进付款页也会再读一次。
  const idle = setup(() => null, [pendingItem("checkout-1")]);
  idle.state.failLoadPending = true;
  await assert.rejects(idle.registrar.initialize());
  idle.state.failLoadPending = false;
  await idle.registrar.flush();
  assert.deepEqual(idle.api.lines(), [ORIGIN]);
  assert.deepEqual(idle.state.pending, []);
  await clock.advance(0);
});

test("等登记有上限；刚试过的 10 秒内不重发；本机写不进清单也照常登记", async () => {
  const { registrar, clock, api, state } = setup(() => new Promise(() => undefined));
  state.failSave = true;
  await registrar.checkoutCreated("Production", "checkout-1");
  const item = registrar.findByCheckout("Production", "checkout-1");
  assert.ok(item);
  let done = false;
  void registrar.settleWithin(item, 4_000).then(() => (done = true));
  await clock.advance(3_999);
  assert.equal(done, false);
  await clock.advance(1);
  await settleMicrotasks();
  assert.equal(done, true);
  assert.equal(api.calls.length, 1);

  const failing = setup(() => {
    throw httpError(401);
  });
  await failing.registrar.checkoutCreated("Production", "checkout-1");
  await settleMicrotasks();
  const failed = failing.registrar.findByCheckout("Production", "checkout-1");
  assert.ok(failed);
  await failing.registrar.settleWithin(failed, 4_000);
  assert.equal(failing.api.calls.length, 1);
  await failing.clock.advance(10_000);
  await failing.registrar.settleWithin(failed, 4_000);
  assert.equal(failing.api.calls.length, 2);
});
