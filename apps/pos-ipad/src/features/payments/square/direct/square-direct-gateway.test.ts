import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError } from "@/core/api";

import type { HbposTransportRequest } from "@/core/api";
import type { PaymentAttempt } from "@/core/contracts";

import { SquarePaymentAdapter } from "../square-payment-adapter";
import { SquareDirectCredentialStore } from "./square-direct-credential-store";
import { SquareDirectGateway } from "./square-direct-gateway";
import type { SquareDirectHttpResponse } from "./square-direct-http";
import type { SquareDirectEvent } from "./square-direct-log";
import type { SquareDirectSettings } from "./square-direct-state-repository";
import {
  FakePosApi,
  FakeSquare,
  httpError,
  MemorySecureStore,
  MemoryState,
  offlineError,
  settleMicrotasks,
  VirtualClock,
} from "./square-direct-test-support";

const device = { storeCode: "1042", deviceCode: "POS_1042_0047" };
const TOKEN = "test-square-token-value";
const REFERENCE = "POS_1042_0047-89bd9d8d69a248038f8d830ec6";
const MINUTE = 60_000;

const createRequest = (overrides: Readonly<Record<string, unknown>> = {}): HbposTransportRequest => ({
  method: "POST",
  url: "/api/v1/square/checkouts",
  data: {
    environment: "Production",
    idempotencyKey: "idem-1",
    deviceId: "995CS397A6475287",
    locationId: "L1042",
    amountMoney: { amount: 1_250, currency: "AUD" },
    referenceId: REFERENCE,
    note: `HB POS iPad ${REFERENCE} order-1`,
    ...overrides,
  },
});
const getCheckout: HbposTransportRequest = {
  method: "GET",
  url: "/api/v1/square/checkouts/checkout-1",
  params: { environment: "Production" },
};
const getPayment: HbposTransportRequest = {
  method: "GET",
  url: "/api/v1/square/payments/payment-1",
  params: { environment: "Production" },
};
const cancelCheckout: HbposTransportRequest = {
  method: "POST",
  url: "/api/v1/square/checkouts/checkout-1/cancel",
  data: { environment: "Production" },
};
const dismissCheckout: HbposTransportRequest = { ...cancelCheckout, url: "/api/v1/square/checkouts/checkout-1/dismiss" };

const squareCheckout = (status: string, paymentIds: readonly string[] = []): SquareDirectHttpResponse => ({
  status: 200,
  body: {
    checkout: {
      id: "checkout-1",
      status,
      payment_ids: paymentIds,
      amount_money: { amount: 1_250, currency: "AUD" },
    },
  },
});
const squarePayment = (status: string): SquareDirectHttpResponse => ({
  status: 200,
  body: {
    payment: {
      id: "payment-1",
      status,
      approved_money: { amount: 1_250, currency: "AUD" },
      total_money: { amount: 1_250, currency: "AUD" },
    },
  },
});

async function setup(
  input: Readonly<{
    settings?: Partial<SquareDirectSettings>;
    square?: FakeSquare["handler"];
    api?: FakePosApi["handler"];
    credential?: boolean;
    device?: typeof device | null;
    previous?: Readonly<{ state: MemoryState; secure: MemorySecureStore; clock: VirtualClock }>;
  }> = {},
) {
  const clock = input.previous?.clock ?? new VirtualClock();
  const state = input.previous?.state ?? new MemoryState();
  const secure = input.previous?.secure ?? new MemorySecureStore();
  if (!input.previous || input.settings) {
    state.settings = { enabled: true, serverState: "enabled", serverCheckedAtIso: null, ...input.settings };
  }
  const currentDevice = input.device === undefined ? device : input.device;
  const credentials = new SquareDirectCredentialStore(secure, currentDevice, clock.now);
  if (!input.previous && input.credential !== false) {
    await credentials.save("Production", TOKEN, clock.nowMs + 8 * 60 * MINUTE);
  }
  const square = new FakeSquare(input.square ?? (() => squareCheckout("PENDING")));
  const api = new FakePosApi(input.api ?? (() => ({ checkoutId: "checkout-1", status: "PENDING", relayed: true })));
  const events: SquareDirectEvent[] = [];
  const gateway = new SquareDirectGateway({
    api,
    http: square.client,
    credentials,
    state,
    device: currentDevice,
    nowMs: clock.now,
    sleep: clock.sleep,
    random: () => 0.5,
    report: (event) => events.push(event),
  });
  await gateway.initialize();
  return { clock, state, secure, square, api, events, gateway, transport: gateway.wrap(api) };
}

async function run<T>(clock: VirtualClock, task: Promise<T>, durationMs: number): Promise<T> {
  const settled = task.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await clock.advance(durationMs);
  const result = await settled;
  if ("error" in result) throw result.error;
  return result.value;
}

test("本机开关没开：同一个请求对象原样交给 POS API，一个请求都不发往 Square，也不给新引用号", async () => {
  const { square, api, transport, gateway, secure } = await setup({ settings: { enabled: false } });
  const requests = [createRequest(), getCheckout, getPayment, cancelCheckout, dismissCheckout];
  for (const request of requests) await transport.request(request);
  assert.equal(square.calls.length, 0);
  assert.equal(api.calls.length, requests.length);
  api.calls.forEach((call, index) => assert.equal(call, requests[index]));
  assert.equal(gateway.referenceForNewAttempt("3b241101-e2bb-4255-8caf-4136c566a962"), null);
  assert.equal(gateway.isEnabled(), false);
  assert.equal((await setup()).gateway.isEnabled(), true);
  assert.equal((await setup({ device: null })).gateway.isEnabled(), false, "设备号不合规时开关打开也不会直连");
  assert.equal(secure.values.size, 0, "关着的设备启动时顺手清掉残留令牌");
  await gateway.warmUp("Production");
  assert.equal(api.calls.length, requests.length, "关着时不领令牌");
});

test("直连成功：五种请求都直接发给 Square，返回 POS API 同样格式，归属在后台登记", async () => {
  const { clock, square, api, state, transport } = await setup({
    square: (request) => (request.url.includes("/payments/") ? squarePayment("COMPLETED") : squareCheckout("PENDING")),
  });
  const created = await transport.request<{ success: boolean; data: { checkoutId: string; environment: string } }>(createRequest());
  assert.equal(created.status, 200);
  assert.equal(created.data.success, true);
  assert.equal(created.data.data.checkoutId, "checkout-1");
  assert.equal(created.data.data.environment, "Production");
  assert.equal(state.pending[0]?.checkoutId, "checkout-1", "返回之前已经落库");
  for (const request of [getCheckout, cancelCheckout, dismissCheckout, getPayment]) await transport.request(request);
  await clock.advance(0);
  assert.deepEqual(square.lines(), [
    "POST /v2/terminals/checkouts",
    "GET /v2/terminals/checkouts/checkout-1",
    "POST /v2/terminals/checkouts/checkout-1/cancel",
    "POST /v2/terminals/checkouts/checkout-1/dismiss",
    "GET /v2/payments/payment-1",
  ]);
  assert.ok(square.calls.every((call) => call.accessToken === TOKEN));
  assert.deepEqual(api.lines(), ["POST /api/v1/square/checkouts/checkout-1/origin"]);
  assert.deepEqual(state.pending, []);
});

test("创建时断网、超时、5xx、读不懂：用同一个请求改走 POS API，网络类失败冷却 2 分钟", async () => {
  const cases: readonly Readonly<{ name: string; handler: FakeSquare["handler"]; cooldown: boolean; waitMs: number }>[] = [
    { name: "断网", handler: () => Promise.reject(new Error("Network request failed")), cooldown: true, waitMs: 0 },
    { name: "超时", handler: () => new Promise(() => undefined), cooldown: true, waitMs: 8_000 },
    { name: "5xx", handler: () => ({ status: 503, body: null }), cooldown: true, waitMs: 0 },
    { name: "2xx 读不懂", handler: () => ({ status: 200, body: null }), cooldown: false, waitMs: 0 },
    { name: "400", handler: () => ({ status: 400, body: { errors: [] } }), cooldown: false, waitMs: 0 },
  ];
  for (const { name, handler, cooldown, waitMs } of cases) {
    const { clock, square, api, state, transport } = await setup({ square: handler });
    const request = createRequest();
    const response = await run(clock, transport.request<{ data: { relayed: boolean } }>(request), waitMs);
    assert.equal(response.data.data.relayed, true, name);
    assert.equal(api.calls[0], request, `${name}：幂等键和请求体一个字不变`);
    assert.deepEqual(state.pending, [], `${name}：POS API 自己建的，不用登记`);

    await run(clock, transport.request(getCheckout), 0);
    const expected = cooldown ? 1 : 2;
    assert.equal(square.calls.length, expected, name);
    square.handler = () => squareCheckout("PENDING");
    await clock.advance(2 * MINUTE);
    await transport.request(getCheckout);
    assert.equal(square.calls.length, expected + 1, `${name}：冷却结束恢复直连`);
  }
});

test("Square 回的不是要查的那一笔：不采用，用原请求问 POS API", async () => {
  const other = await setup({
    square: (request) =>
      request.url.includes("/payments/")
        ? { status: 200, body: { payment: { id: "payment-9", status: "COMPLETED" } } }
        : { status: 200, body: { checkout: { id: "checkout-9", status: "COMPLETED", payment_ids: ["payment-9"] } } },
    api: () => ({ checkoutId: "checkout-1", status: "PENDING", relayed: true }),
  });
  for (const request of [getCheckout, getPayment]) {
    const response = await other.transport.request<{ data: { relayed?: boolean } }>(request);
    assert.equal(response.data.data.relayed, true);
  }
  assert.deepEqual(other.state.pending, []);
});

test("被限流时：查询这一轮跳过，不马上压到 POS API；取消随机等一两秒再走 POS API", async () => {
  const { clock, square, api, transport } = await setup({ square: () => ({ status: 429, body: null }) });
  await assert.rejects(transport.request(getCheckout), (error: unknown) => {
    assert.ok(error instanceof HbposApiError);
    assert.equal(error.status, 429);
    return true;
  });
  assert.equal(api.calls.length, 0);
  await transport.request(getCheckout);
  assert.equal(api.calls.length, 1, "冷却期内的下一轮走 POS API");

  await clock.advance(2 * MINUTE);
  let finished = false;
  const cancelling = transport.request(cancelCheckout).then(() => (finished = true));
  await clock.advance(1_499);
  assert.equal(finished, false);
  await clock.advance(1);
  await cancelling;
  assert.equal(api.calls.at(-1), cancelCheckout);
  assert.equal(square.calls.length, 2);
});

test("Square 不认令牌就删掉并停 5 分钟；查付款和关闭回 403 只是缺权限，不删", async () => {
  for (const [request, status, removed] of [
    [createRequest(), 401, true],
    [createRequest(), 403, true],
    [getCheckout, 403, true],
    [cancelCheckout, 403, true],
    [getPayment, 401, true],
    [getPayment, 403, false],
    [dismissCheckout, 403, false],
  ] as const) {
    const { secure, api, transport } = await setup({ square: () => ({ status, body: null }) });
    await transport.request(request);
    assert.equal(api.calls[0], request);
    assert.equal(secure.values.size, removed ? 0 : 1, `${request.method} ${request.url} ${status}`);
  }
});

test("旧格式引用号和总部已关的不直连创建，但已经建好的照样可以直连查", async () => {
  const legacy = await setup();
  await legacy.transport.request(createRequest({ referenceId: "7c6d7a4e-2c1b-4f0e-9d58-0a1b2c3d4e5f" }));
  await legacy.transport.request(createRequest({ referenceId: "POS_1042_00471-89bd9d8d69a248038f8d830ec" }));
  assert.equal(legacy.square.calls.length, 0);
  await legacy.transport.request(getCheckout);
  assert.equal(legacy.square.calls.length, 1);
});

test("顾客正在刷卡时改走 POS API：归属没登记好的 403 当瞬时错误，登记成功后恢复正常", async () => {
  let registered = false;
  const { clock, square, api, transport } = await setup({
    api: (request) => {
      if (request.url.endsWith("/origin")) {
        if (!registered) throw httpError(500);
        return { checkoutId: "checkout-1" };
      }
      if (!registered) throw httpError(403, "DEVICE_SCOPE_FORBIDDEN");
      return { checkoutId: "checkout-1", environment: "Production", status: "IN_PROGRESS" };
    },
  });
  await transport.request(createRequest());
  square.handler = () => Promise.reject(new Error("offline"));
  await assert.rejects(run(clock, transport.request(getCheckout), 4_000), (error: unknown) => {
    assert.ok(error instanceof HbposApiError);
    assert.equal(error.status, 503);
    assert.equal(error.code, "SQUARE_DIRECT_ORIGIN_PENDING");
    return true;
  });
  registered = true;
  await clock.advance(10_000);
  const response = await run(clock, transport.request<{ data: { status: string } }>(getCheckout), 4_000);
  assert.equal(response.data.data.status, "IN_PROGRESS");
  assert.equal(api.lines().at(-2), "POST /api/v1/square/checkouts/checkout-1/origin");

  // 不是本机直连建的结账，403 原样抛出，照旧判未知。
  const foreign = await setup({
    settings: { enabled: true },
    credential: false,
    api: () => {
      throw httpError(403, "DEVICE_SCOPE_FORBIDDEN");
    },
  });
  await assert.rejects(foreign.transport.request(getCheckout), (error: unknown) => {
    assert.ok(error instanceof HbposApiError);
    assert.equal(error.status, 403);
    return true;
  });
});

test("登记刚好在查询途中完成：之前判的 403 仍当瞬时错误，不把正在刷卡的付款送进恢复中心", async () => {
  let finishOrigin: () => void = () => undefined;
  const { clock, square, transport, gateway } = await setup({
    api: async (request) => {
      if (request.url.endsWith("/origin")) {
        await new Promise<void>((resolve) => (finishOrigin = resolve));
        return { checkoutId: "checkout-1" };
      }
      // 服务端判 403 时还没有归属；登记成功的响应比这个 403 先回到平板。
      finishOrigin();
      await settleMicrotasks();
      throw httpError(403, "DEVICE_SCOPE_FORBIDDEN");
    },
  });
  await transport.request(createRequest());
  square.handler = () => Promise.reject(new Error("offline"));
  await assert.rejects(run(clock, transport.request(getCheckout), 4_000), (error: unknown) => {
    assert.ok(error instanceof HbposApiError);
    assert.equal(error.code, "SQUARE_DIRECT_ORIGIN_PENDING");
    return true;
  });
  assert.equal((await gateway.view("Production")).pendingCount, 0, "登记确实已经完成");
});

test("POS API 也连不上：结束网络冷却，下一次查询先直连；冷却中点取消，马上补试一次直连", async () => {
  const gatewayError = (status: number) => () =>
    new HbposApiError("gateway", { kind: "http", status, apiEnvelope: false });
  // 查结果时 POS API 自己出错也算这条路走不通，同样要结束冷却。
  for (const failure of [offlineError, gatewayError(503), gatewayError(500)]) {
    const { square, api, transport } = await setup({
      api: () => {
        throw failure();
      },
    });
    square.handler = () => Promise.reject(new Error("offline"));
    await assert.rejects(transport.request(getCheckout));
    square.handler = () => squareCheckout("IN_PROGRESS");
    const response = await transport.request<{ data: { status: string } }>(getCheckout);
    assert.equal(response.data.data.status, "IN_PROGRESS");
    assert.equal(api.calls.length, 1, "第二次查询直接问 Square，没有再等 POS API");
  }

  // 先进入冷却（当时 POS API 还通），然后 POS API 断线，收银员点取消。
  let online = true;
  const cancelling = await setup({
    api: () => {
      if (!online) throw offlineError();
      return { checkoutId: "checkout-1", status: "PENDING" };
    },
  });
  cancelling.square.handler = () => Promise.reject(new Error("offline"));
  await cancelling.transport.request(getCheckout);
  online = false;
  cancelling.square.handler = () => squareCheckout("CANCEL_REQUESTED");
  const response = await cancelling.transport.request<{ data: { status: string } }>(cancelCheckout);
  assert.equal(response.data.data.status, "CANCEL_REQUESTED");
  assert.equal(cancelling.square.lines().at(-1), "POST /v2/terminals/checkouts/checkout-1/cancel");
});

test("POS API 连不上，但 Square 是在限流或不认令牌：照样等到冷却结束，不提前重试", async () => {
  for (const status of [429, 401]) {
    const { clock, square, transport } = await setup({
      square: () => ({ status, body: null }),
      api: () => {
        throw offlineError();
      },
    });
    await assert.rejects(transport.request(getCheckout));
    square.handler = () => squareCheckout("PENDING");
    await assert.rejects(transport.request(getCheckout));
    await assert.rejects(transport.request(cancelCheckout));
    assert.equal(square.calls.length, 1, String(status));
    await clock.advance(2 * MINUTE);
    if (status === 429) await transport.request(getCheckout);
    assert.equal(square.calls.length, status === 429 ? 2 : 1);
  }
});

test("重新领到令牌就恢复直连，不等冷却结束", async () => {
  for (const failure of [
    () => Promise.reject(new Error("offline")),
    () => ({ status: 429, body: null }),
  ]) {
    const { clock, square, transport, gateway } = await setup({
      square: failure,
      api: (request) =>
        request.url.endsWith("/direct-credential")
          ? { environment: "Production", accessToken: "new-token", validUntil: new Date(clock.nowMs + 60 * MINUTE).toISOString() }
          : { checkoutId: "checkout-1", status: "PENDING" },
    });
    await transport.request(getCheckout).catch(() => undefined);
    square.handler = () => squareCheckout("PENDING");
    await transport.request(getCheckout);
    assert.equal(square.calls.length, 1, "冷却中");
    assert.equal((await gateway.refresh("Production")).outcome, "refreshed");
    await transport.request(getCheckout);
    assert.equal(square.calls.at(-1)?.accessToken, "new-token");
  }
});

test("POS API 明确回了错误（我们自己的格式）：冷却照旧，不因此改回直连", async () => {
  const { square, transport } = await setup({
    api: () => {
      throw httpError(502, "SQUARE_UPSTREAM_REQUEST_FAILED");
    },
  });
  square.handler = () => Promise.reject(new Error("offline"));
  await assert.rejects(transport.request(getCheckout));
  await assert.rejects(transport.request(getCheckout));
  assert.equal(square.calls.length, 1);
});

test("总时限快用完时的短超时不算 Square 有问题，下一次照常直连；给足时间的超时才冷却", async () => {
  for (const [timeoutMs, cooled] of [
    [2_000, false],
    [20_000, true],
  ] as const) {
    const { clock, square, transport } = await setup({ square: () => new Promise(() => undefined) });
    await run(clock, transport.request({ ...getCheckout, timeoutMs }), 4_000);
    square.handler = () => squareCheckout("PENDING");
    await transport.request(getCheckout);
    assert.equal(square.calls.length, cooled ? 1 : 2, String(timeoutMs));
  }
});

test("付款中途总部关了开关：停止新建，手上这笔照样直连查完，有结果后删令牌", async () => {
  const { square, secure, state, transport, gateway, api } = await setup({
    api: (request) => {
      if (request.url.endsWith("/origin") || request.url.endsWith("/direct-credential")) {
        throw httpError(403, "SQUARE_DIRECT_DISABLED");
      }
      return { checkoutId: "checkout-1", status: "PENDING", relayed: true };
    },
  });
  await transport.request(createRequest());
  await settleMicrotasks();
  assert.equal(state.settings.serverState, "disabled");
  assert.equal(state.settings.enabled, true, "本机开关是人设的，不替人改");
  assert.equal(secure.values.size, 1, "手上还有一笔，先不删");

  const second = createRequest({ idempotencyKey: "idem-2" });
  await transport.request(second);
  assert.equal(api.calls.at(-1), second);
  assert.equal(square.calls.length, 1);

  square.handler = (request) =>
    request.url.includes("/payments/") ? squarePayment("COMPLETED") : squareCheckout("COMPLETED", ["payment-1"]);
  await transport.request(getCheckout);
  assert.equal(secure.values.size, 1);
  await transport.request(getPayment);
  await settleMicrotasks();
  assert.equal(secure.values.size, 0);
  assert.equal((await gateway.view("Production")).pendingCount, 1, "归属留着，24 小时内还能补");
});

test("退款前先把归属和付款号补上，再把原请求交给 POS API；和直连无关的退款不等", async () => {
  const refund: HbposTransportRequest = {
    method: "POST",
    url: "/api/v1/square/refunds",
    data: {
      environment: "Production",
      idempotencyKey: "refund-1",
      paymentId: "payment-1",
      amountMoney: { amount: 500, currency: "AUD" },
    },
  };
  let online = false;
  const { clock, square, api, transport } = await setup({
    square: () => squareCheckout("COMPLETED", ["payment-1"]),
    api: (request) => {
      if (!online) throw offlineError();
      return request.method === "GET"
        ? { checkoutId: "checkout-1", status: "COMPLETED", paymentIds: ["payment-1"] }
        : { refundId: "r-1" };
    },
  });
  await transport.request(createRequest());
  await clock.advance(MINUTE);
  online = true;
  const before = api.calls.length;
  await run(clock, transport.request(refund), 10_000);
  assert.deepEqual(api.lines().slice(before), [
    "POST /api/v1/square/checkouts/checkout-1/origin",
    "GET /api/v1/square/checkouts/checkout-1",
    "POST /api/v1/square/refunds",
  ]);
  assert.equal(api.calls.at(-1), refund);
  assert.equal(square.calls.length, 1, "POS API 通的时候退款不直连");
  const other = { ...refund, data: { ...(refund.data as object), paymentId: "payment-other" } };
  await transport.request(other);
  assert.equal(api.calls.at(-1), other);
});

test("恢复有总时限：直连最多用一半，剩下的才给 POS API；调用方取消就不再往下走", async () => {
  const { clock, api, transport } = await setup({ square: () => new Promise(() => undefined) });
  await run(clock, transport.request({ ...getCheckout, timeoutMs: 6_000 }), 3_000);
  assert.equal(api.calls[0]?.timeoutMs, 3_000);

  const aborted = await setup({ square: (_request, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))) });
  const controller = new AbortController();
  const pending = assert.rejects(
    aborted.transport.request({ ...getCheckout, signal: controller.signal }),
    (error: unknown) => {
      assert.ok(error instanceof HbposApiError);
      assert.equal(error.code, "REQUEST_ABORTED");
      return true;
    },
  );
  await settleMicrotasks();
  controller.abort();
  await pending;
  assert.equal(aborted.api.calls.length, 0);
});

test("领令牌：进付款页后台领，没过半小时不重领，失败后 10 分钟内不再自动领；手动领不受限", async () => {
  let fail = false;
  const { clock, api, gateway, secure, state, square, transport } = await setup({
    credential: false,
    settings: { serverState: "unknown" },
    api: () => {
      if (fail) throw offlineError();
      return {
        environment: "Production",
        accessToken: TOKEN,
        validUntil: new Date(clockNow() + 8 * 60 * MINUTE).toISOString(),
      };
    },
  });
  function clockNow() {
    return clock.nowMs;
  }
  await Promise.all([gateway.warmUp("Production"), gateway.refresh("Production")]);
  assert.deepEqual(api.lines(), ["POST /api/v1/square/direct-credential"]);
  assert.deepEqual(api.calls[0]?.data, { environment: "Production" });
  assert.equal(secure.values.size, 1);
  assert.equal(state.settings.serverState, "enabled");
  await transport.request(createRequest());
  assert.equal(square.calls.length, 1);

  const credentialCalls = () => api.lines().filter((line) => line.endsWith("/direct-credential")).length;
  await clock.advance(29 * MINUTE);
  await gateway.warmUp("Production");
  assert.equal(credentialCalls(), 1);
  await clock.advance(MINUTE);
  fail = true;
  await gateway.warmUp("Production");
  assert.equal(credentialCalls(), 2);
  assert.equal(secure.values.size, 1, "领不到时旧令牌没过期就继续用");
  await clock.advance(9 * MINUTE);
  await gateway.warmUp("Production");
  assert.equal(credentialCalls(), 2);
  assert.deepEqual(await gateway.refresh("Production"), { outcome: "failed", code: "NO_HTTP_RESPONSE" });
  assert.equal(credentialCalls(), 3);
});

test("领令牌时总部已关：记下状态并删令牌；领取途中本机关掉开关，领回来的也不留", async () => {
  const disabled = await setup({
    api: () => {
      throw httpError(403, "SQUARE_DIRECT_DISABLED");
    },
  });
  assert.equal((await disabled.gateway.refresh("Production")).outcome, "disabled");
  assert.equal(disabled.state.settings.serverState, "disabled");
  assert.equal(disabled.secure.values.size, 0);

  let release: (value: unknown) => void = () => undefined;
  const racing = await setup({ credential: false, api: () => new Promise((resolve) => (release = resolve)) });
  const refreshing = racing.gateway.refresh("Production");
  await settleMicrotasks();
  await racing.gateway.setEnabled(false);
  release({
    environment: "Production",
    accessToken: TOKEN,
    validUntil: new Date(racing.clock.nowMs + 60 * MINUTE).toISOString(),
  });
  assert.equal((await refreshing).outcome, "failed");
  assert.equal(racing.secure.values.size, 0);
  assert.equal(racing.state.settings.enabled, false);
});

test("关掉本机开关立即删令牌；设备号不合规打不开；没关之前留下的待登记，关了也继续补", async () => {
  const first = await setup({
    api: () => {
      throw offlineError();
    },
  });
  await first.transport.request(createRequest());
  await first.clock.advance(MINUTE);
  await first.gateway.setEnabled(false);
  assert.equal(first.secure.values.size, 0);
  assert.equal(first.state.settings.enabled, false);

  const restarted = await setup({ previous: first, api: () => ({ checkoutId: "checkout-1" }) });
  assert.equal((await restarted.gateway.view("Production")).pendingCount, 1);
  await restarted.gateway.warmUp("Production");
  assert.deepEqual(restarted.api.lines(), ["POST /api/v1/square/checkouts/checkout-1/origin"]);
  assert.equal(restarted.square.calls.length, 0);
  assert.equal((await restarted.gateway.view("Production")).pendingCount, 0);

  for (const unsupported of [null, { storeCode: "1042", deviceCode: "IPAD-OLD" }]) {
    const { gateway } = await setup({ device: unsupported, settings: { enabled: false }, credential: false });
    assert.equal((await gateway.view("Production")).supported, false);
    await assert.rejects(gateway.setEnabled(true), /SQUARE_DIRECT_DEVICE_UNSUPPORTED/);
  }
});

test("POS API 完全连不上时，用真正的 Square 适配器也能收完一笔；恢复联网后补上归属和付款号", async () => {
  let online = false;
  const { clock, square, state, gateway, api, transport, events } = await setup({
    api: (request) => {
      if (!online) throw offlineError();
      return request.method === "GET"
        ? { checkoutId: "checkout-1", status: "COMPLETED", paymentIds: ["payment-1"] }
        : { checkoutId: "checkout-1" };
    },
  });
  const adapter = new SquarePaymentAdapter(
    transport,
    async () => ({ environment: "Production", deviceId: "995CS397A6475287", locationId: "L1042" }),
    "Production",
    { nowMs: clock.now, sleep: clock.sleep, referenceForNewAttempt: (id) => gateway.referenceForNewAttempt(id) },
  );
  const attemptId = "89bd9d8d-69a2-4803-8f8d-830ec6b1a2c3";
  const reference = adapter.requestReferenceForNewAttempt(attemptId);
  assert.equal(reference, REFERENCE);
  const attempt: PaymentAttempt = { ...baseAttempt, attemptId, providerRequestReference: reference };

  const submitted = await adapter.submit(attempt);
  assert.equal(submitted.state, "Pending");
  const body = JSON.parse(square.calls[0]?.request.body ?? "{}") as { checkout: Record<string, unknown> };
  assert.equal(body.checkout.reference_id, REFERENCE);
  assert.equal(body.checkout.note, `HB POS iPad ${REFERENCE} ${attempt.orderGuid}`);

  square.handler = (request) =>
    request.url.includes("/payments/") ? squarePayment("COMPLETED") : squareCheckout("COMPLETED", ["payment-1"]);
  const settled = await adapter.getStatus({ ...attempt, state: "Pending", references: submitted.references });
  assert.equal(settled.state, "Approved");
  assert.equal(settled.references.paymentId, "payment-1");
  await clock.advance(MINUTE);
  assert.equal(state.pending.length, 1);

  online = true;
  const before = api.calls.length;
  await gateway.warmUp("Production");
  await settleMicrotasks();
  assert.deepEqual(api.lines().slice(before), [
    "POST /api/v1/square/checkouts/checkout-1/origin",
    "GET /api/v1/square/checkouts/checkout-1",
  ]);
  assert.deepEqual(state.pending, []);
  // 令牌不进本机数据库、日志，也不发给 POS API。
  for (const value of [state, events, api.calls]) assert.equal(JSON.stringify(value).includes(TOKEN), false);
});

test("开关打开前建的付款没有引用号：恢复时按旧格式重放，只走 POS API", async () => {
  const { square, api, transport, gateway } = await setup({
    api: () => ({ checkoutId: "checkout-1", environment: "Production", status: "PENDING" }),
  });
  const adapter = new SquarePaymentAdapter(
    transport,
    async () => ({ environment: "Production", deviceId: "995CS397A6475287", locationId: "L1042" }),
    "Production",
    { referenceForNewAttempt: (id) => gateway.referenceForNewAttempt(id) },
  );
  assert.equal((await adapter.recover(baseAttempt)).state, "Pending");
  assert.equal(square.calls.length, 0);
  const data = api.calls[0]?.data as Readonly<Record<string, unknown>>;
  assert.equal(data.referenceId, baseAttempt.orderGuid);
  assert.equal(data.note, `HB POS iPad ${baseAttempt.orderGuid}`);
});

const baseAttempt: PaymentAttempt = {
  attemptId: "3b241101-e2bb-4255-8caf-4136c566a962",
  idempotencyKey: "idem-1",
  orderGuid: "7c6d7a4e-2c1b-4f0e-9d58-0a1b2c3d4e5f",
  provider: "square",
  operation: "purchase",
  amount: { currency: "AUD", cents: 1_250 },
  state: "Submitted",
  references: {
    checkoutId: null,
    paymentId: null,
    sessionId: null,
    txnRef: null,
    rfn: null,
    voucherReservationToken: null,
  },
  createdAtIso: "2026-12-07T00:00:00.000Z",
  updatedAtIso: "2026-12-07T00:00:00.000Z",
  lastErrorCode: null,
  providerEnvironment: "Production",
};

test("服务器断开时还能不能刷 Square：开关打开、总部没关、手里有没过期的令牌才行；只看内存，不发请求", async () => {
  const ready = await setup();
  assert.equal(ready.gateway.canChargeWithoutServer("Production"), true);
  assert.equal(ready.gateway.canChargeWithoutServer("Sandbox"), false, "没有这个环境的令牌");
  assert.equal(ready.gateway.canChargeWithoutServer(null), false, "本机没配置 Square");
  assert.equal(ready.square.calls.length + ready.api.calls.length, 0, "判断本身不发任何请求");

  // 重启后令牌只在系统加密存储里：启动时读进内存，之后同步判断才看得到。
  const restarted = await setup({ previous: ready });
  assert.equal(restarted.gateway.canChargeWithoutServer("Production"), true);

  // 令牌过期（本机保存 8 小时）。
  await ready.clock.advance(8 * 60 * MINUTE);
  assert.equal(ready.gateway.canChargeWithoutServer("Production"), false);

  assert.equal(
    (await setup({ settings: { enabled: false } })).gateway.canChargeWithoutServer("Production"),
    false,
    "本机开关没开",
  );
  assert.equal(
    (await setup({ settings: { serverState: "disabled" } })).gateway.canChargeWithoutServer("Production"),
    false,
    "总部已关",
  );
  assert.equal((await setup({ credential: false })).gateway.canChargeWithoutServer("Production"), false, "没领到令牌");
  assert.equal((await setup({ device: null })).gateway.canChargeWithoutServer("Production"), false, "设备号不合规");
});
