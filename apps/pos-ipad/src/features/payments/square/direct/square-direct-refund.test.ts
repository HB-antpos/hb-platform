import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError } from "@/core/api";
import type { HbposTransportRequest } from "@/core/api";
import type { OrderSyncPort, PaymentAttempt } from "@/core/contracts";

import { SquarePaymentAdapter } from "../square-payment-adapter";
import { SquareDirectClaimQueue } from "./square-direct-claims";
import { SquareDirectCredentialStore } from "./square-direct-credential-store";
import { SquareDirectGateway } from "./square-direct-gateway";
import type { SquareDirectHttpResponse } from "./square-direct-http";
import type { SquareDirectEvent } from "./square-direct-log";
import { settleSquareDirectBeforeUpload } from "./square-direct-order-sync";
import type { SquareDirectPendingClaim, SquareDirectSettings } from "./square-direct-state-repository";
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
const MINUTE = 60_000;
const IDEMPOTENCY_KEY = "refund-key-1";

const refundRequest: HbposTransportRequest = {
  method: "POST",
  url: "/api/v1/square/refunds",
  data: {
    environment: "Production",
    idempotencyKey: IDEMPOTENCY_KEY,
    paymentId: "payment-1",
    amountMoney: { amount: 500, currency: "AUD" },
  },
};
/** POS API 发给 Square 的退款请求体；平板不填原因，也要带 null。 */
const REFUND_BODY = {
  idempotency_key: IDEMPOTENCY_KEY,
  payment_id: "payment-1",
  amount_money: { amount: 500, currency: "AUD" },
  reason: null,
};
const squareRefund = (overrides: Readonly<Record<string, unknown>> = {}): SquareDirectHttpResponse => ({
  status: 200,
  body: {
    refund: {
      id: "refund-1",
      status: "PENDING",
      payment_id: "payment-1",
      amount_money: { amount: 500, currency: "AUD" },
      ...overrides,
    },
  },
});
const squarePayment = (overrides: Readonly<Record<string, unknown>> = {}): SquareDirectHttpResponse => ({
  status: 200,
  body: {
    payment: {
      id: "payment-1",
      status: "COMPLETED",
      total_money: { amount: 1_250, currency: "AUD" },
      ...overrides,
    },
  },
});
/** 网关替 POS API 回的 5xx，不是我们的格式。 */
const gatewayError = (status = 503) =>
  new HbposApiError("gateway", { kind: "http", status, apiEnvelope: false });
const claimOf = (overrides: Partial<SquareDirectPendingClaim> = {}): SquareDirectPendingClaim => ({
  environment: "Production",
  refundId: "refund-1",
  paymentId: "payment-1",
  amountCents: 500,
  currency: "AUD",
  cashierId: "cashier-9",
  ...device,
  createdAtIso: "2026-12-07T00:00:00.000Z",
  ...overrides,
});

async function setup(
  input: Readonly<{
    settings?: Partial<SquareDirectSettings>;
    square?: FakeSquare["handler"];
    api?: FakePosApi["handler"];
    credential?: boolean;
    own?: boolean;
    claims?: readonly SquareDirectPendingClaim[];
    prepare?: (state: MemoryState) => void;
  }> = {},
) {
  const clock = new VirtualClock();
  const state = new MemoryState();
  state.settings = { enabled: true, serverState: "enabled", serverCheckedAtIso: null, ...input.settings };
  state.claims = input.claims ?? [];
  if (input.own !== false) state.ownPayments.add("Production:payment-1:1042:POS_1042_0047");
  state.refundCashiers.set(IDEMPOTENCY_KEY, "cashier-9");
  input.prepare?.(state);
  const secure = new MemorySecureStore();
  const credentials = new SquareDirectCredentialStore(secure, device, clock.now);
  if (input.credential !== false) await credentials.save("Production", TOKEN, clock.nowMs + 8 * 60 * MINUTE);
  const square = new FakeSquare(input.square ?? (() => squareRefund()));
  const api = new FakePosApi(
    input.api ??
      (() => {
        throw offlineError();
      }),
  );
  const events: SquareDirectEvent[] = [];
  const gateway = new SquareDirectGateway({
    api,
    http: square.client,
    credentials,
    state,
    device,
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

test("POS API 正常时退款只走 POS API；它明确拒绝、自己出错或说 Square 出错，也不改走直连", async () => {
  const online = await setup({ api: () => ({ refundId: "refund-1" }) });
  await online.transport.request(refundRequest);
  assert.equal(online.api.calls[0], refundRequest);
  assert.equal(online.square.calls.length, 0);
  assert.deepEqual(online.state.claims, [], "POS API 自己退的不用认领");

  for (const error of [
    httpError(403, "DEVICE_SCOPE_FORBIDDEN"),
    httpError(403, "CASHIER_PERMISSION_REQUIRED"),
    httpError(400, "SQUARE_IDEMPOTENCY_KEY_INVALID"),
    httpError(502, "SQUARE_UPSTREAM_ERROR"),
    httpError(500, "INTERNAL_ERROR"),
    // POS API 自己出错时回的 500 没有格式：请求已经到了，不是断线。
    gatewayError(500),
    new HbposApiError("cancelled", { kind: "transport", code: "REQUEST_ABORTED" }),
    new HbposApiError("gateway", { kind: "http", status: 404, apiEnvelope: false }),
  ]) {
    const rejected = await setup({
      api: () => {
        throw error;
      },
    });
    await assert.rejects(rejected.transport.request(refundRequest), (actual) => actual === error);
    assert.equal(rejected.square.calls.length, 0, `${String(error.status)} ${error.code ?? ""}`);
  }
});

test("POS API 连不上或网关回 5xx：用同一个幂等键和同样的请求体直接退，先记下待认领再返回", async () => {
  for (const error of [offlineError(), gatewayError(502), gatewayError(503)]) {
    let claimsWhenReturned: readonly SquareDirectPendingClaim[] = [];
    const { square, state, transport, events } = await setup({
      api: () => {
        throw error;
      },
    });
    const response = await transport.request<{ success: boolean; data: Record<string, unknown> }>(refundRequest);
    claimsWhenReturned = state.claims;
    assert.equal(response.data.success, true);
    assert.deepEqual(response.data.data, {
      refundId: "refund-1",
      environment: "Production",
      status: "PENDING",
      paymentId: "payment-1",
      amountMoney: { amount: 500, currency: "AUD" },
      updatedAt: null,
      createdAt: null,
    });
    assert.deepEqual(square.lines(), ["POST /v2/refunds"], "不先查剩余金额，POS API 可能已经退成了");
    assert.deepEqual(JSON.parse(square.calls[0]?.request.body ?? "null"), REFUND_BODY);
    assert.deepEqual(claimsWhenReturned, [claimOf()]);
    for (const value of [state, events]) assert.equal(JSON.stringify(value).includes(TOKEN), false);
  }
});

test("任一条件不满足都不直连，原样报 POS API 的错误：开关、总部、令牌、不是本机收的", async () => {
  const cases = [
    ["本机开关关着", { settings: { enabled: false } }],
    ["总部关了", { settings: { serverState: "disabled" } }],
    ["总部状态还没问过", { settings: { serverState: "unknown" } }],
    ["没有令牌", { credential: false }],
    ["别的设备收的", { own: false }],
    [
      "本机付款记录读不出来",
      {
        prepare: (state: MemoryState) => {
          state.isOwnPayment = async () => {
            throw new Error("disk");
          };
        },
      },
    ],
  ] as const;
  for (const [label, options] of cases) {
    const { square, state, transport, gateway } = await setup({ ...options, square: () => squarePayment() });
    await assert.rejects(
      transport.request(refundRequest),
      (error) => error instanceof HbposApiError && error.code === "NO_HTTP_RESPONSE",
      label,
    );
    assert.equal(
      await gateway.canRefundToCard({ environment: "Production", paymentId: "payment-1", remainingCents: 500 }),
      false,
      label,
    );
    assert.equal(square.calls.length, 0, label);
    assert.deepEqual(state.claims, [], label);
  }
  assert.equal((await setup({ settings: { serverState: "unknown" } })).gateway.isRefundEnabled(), false);
  assert.equal((await setup()).gateway.isRefundEnabled(), true);
});

test("直连没拿到对得上的结果：不当成功、不记认领，报 POS API 的原错误，留给恢复重发", async () => {
  const cases: readonly (readonly [string, FakeSquare["handler"]])[] = [
    ["断网", () => Promise.reject(new Error("offline"))],
    ["超时", () => new Promise(() => undefined)],
    ["Square 拒绝", () => ({ status: 400, body: { errors: [{ code: "REFUND_AMOUNT_INVALID" }] } })],
    ["Square 5xx", () => ({ status: 500, body: null })],
    ["读不懂", () => ({ status: 200, body: "<html>" })],
    ["没有退款号", () => squareRefund({ id: " " })],
    ["别的付款", () => squareRefund({ payment_id: "payment-2" })],
    ["金额不对", () => squareRefund({ amount_money: { amount: 501, currency: "AUD" } })],
    ["币种不对", () => squareRefund({ amount_money: { amount: 500, currency: "USD" } })],
    ["没有金额", () => squareRefund({ amount_money: undefined })],
  ];
  for (const [label, square] of cases) {
    const context = await setup({ square });
    await assert.rejects(
      run(context.clock, context.transport.request(refundRequest), 15_000),
      (error) => error instanceof HbposApiError && error.code === "NO_HTTP_RESPONSE",
      label,
    );
    assert.equal(context.square.calls.length, 1, label);
    assert.deepEqual(context.state.claims, [], label);
    assert.equal(context.secure.values.size, 1, `${label}：令牌留着`);
    // 两条路都断着，不进冷却：恢复时马上还能再直连。
    context.square.handler = () => squareRefund();
    await context.transport.request(refundRequest);
    assert.deepEqual(
      context.square.calls.map((call) => JSON.parse(call.request.body ?? "null") as unknown),
      [REFUND_BODY, REFUND_BODY],
      `${label}：重发的是同一个请求`,
    );
  }
});

test("退款回 401 才删令牌，403 可能只是缺权限，不能把断线时还能收款的令牌删掉；429 停两分钟", async () => {
  const attempt = async (status: number) => {
    const context = await setup({ square: () => ({ status, body: null }) });
    await assert.rejects(context.transport.request(refundRequest));
    await assert.rejects(context.transport.request(refundRequest));
    return { ...context, credentials: context.secure.values.size, calls: context.square.calls.length };
  };
  const unauthorized = await attempt(401);
  assert.deepEqual([unauthorized.credentials, unauthorized.calls], [0, 1]);
  const forbidden = await attempt(403);
  assert.deepEqual([forbidden.credentials, forbidden.calls], [1, 2]);
  const limited = await attempt(429);
  assert.deepEqual([limited.credentials, limited.calls], [1, 1]);
  limited.square.handler = () => squareRefund();
  await limited.clock.advance(2 * MINUTE);
  await limited.transport.request(refundRequest);
  assert.equal(limited.square.calls.length, 2);
});

test("断线核对：付款、逐笔退款都对得上、剩下的钱够，才放开退回原卡", async () => {
  const check = async (
    payment: SquareDirectHttpResponse,
    refunds: Readonly<Record<string, SquareDirectHttpResponse>> = {},
    remainingCents = 1_250,
  ) => {
    const context = await setup({
      square: (request) => {
        const refundId = /\/refunds\/(.+)$/u.exec(request.url)?.[1];
        return refundId ? (refunds[refundId] ?? { status: 404, body: null }) : payment;
      },
    });
    const allowed = await context.gateway.canRefundToCard({
      environment: "Production",
      paymentId: "payment-1",
      remainingCents,
    });
    return { ...context, allowed };
  };
  const refund = (id: string, status: string, cents: number) =>
    squareRefund({ id, status, amount_money: { amount: cents, currency: "AUD" } });

  const untouched = await check(squarePayment());
  assert.equal(untouched.allowed, true);
  assert.deepEqual(untouched.square.lines(), ["GET /v2/payments/payment-1"]);
  assert.deepEqual(untouched.api.calls, [], "核对时不碰 POS API");

  // 已退 250 的付款，本机也只剩 1000：刚好够。
  const partial = {
    payment: squarePayment({ refund_ids: ["r-1"], refunded_money: { amount: 250, currency: "AUD" } }),
    refunds: { "r-1": refund("r-1", "COMPLETED", 250) },
  };
  assert.equal((await check(partial.payment, partial.refunds, 1_000)).allowed, true);
  assert.equal((await check(partial.payment, partial.refunds, 1_001)).allowed, false, "本机少记了别处退的");

  const pending = squarePayment({ refund_ids: ["r-1"] });
  assert.equal((await check(pending, { "r-1": refund("r-1", "PENDING", 250) }, 1_250)).allowed, false, "处理中的也算已退");
  assert.equal((await check(pending, { "r-1": refund("r-1", "PENDING", 250) }, 1_000)).allowed, true);
  assert.equal((await check(pending, { "r-1": refund("r-1", "SOMETHING_NEW", 250) })).allowed, false, "看不懂的状态算已退");
  for (const status of ["FAILED", "REJECTED"]) {
    assert.equal((await check(pending, { "r-1": refund("r-1", status, 250) })).allowed, true, `${status} 的额度已经还回去`);
  }
  const two = squarePayment({ refund_ids: ["r-1", "r-2"], refunded_money: { amount: 250, currency: "AUD" } });
  const twoRefunds = { "r-1": refund("r-1", "COMPLETED", 250), "r-2": refund("r-2", "PENDING", 300) };
  assert.equal((await check(two, twoRefunds, 700)).allowed, true, "逐笔相加比付款上写的多时取多的");
  assert.equal((await check(two, twoRefunds, 701)).allowed, false);
  assert.equal(
    (await check(squarePayment({ refunded_money: { amount: 300, currency: "AUD" } }), {}, 951)).allowed,
    false,
    "付款上写的比逐笔多时取付款上的",
  );

  for (const [label, payment] of [
    ["没完成", squarePayment({ status: "APPROVED" })],
    ["必须刷原卡", squarePayment({ card_details: { refund_requires_card_presence: true } })],
    ["别的付款", squarePayment({ id: "payment-2" })],
    ["外币", squarePayment({ total_money: { amount: 1_250, currency: "USD" } })],
    ["没有总额", squarePayment({ total_money: undefined })],
    ["已退金额读不懂", squarePayment({ refunded_money: { amount: "250", currency: "AUD" } })],
    ["查不到", { status: 404, body: null }],
    ["缺读权限", { status: 403, body: null }],
    ["Square 出错", { status: 500, body: null }],
  ] as const) {
    assert.equal((await check(payment)).allowed, false, label);
  }
  for (const [label, response] of [
    ["退款查不到", { status: 404, body: null }],
    ["退款是别的付款的", squareRefund({ id: "r-1", payment_id: "payment-2" })],
    ["查回来的不是那一笔", refund("r-9", "FAILED", 250)],
    ["退款没有金额", squareRefund({ id: "r-1", status: "COMPLETED", amount_money: undefined })],
  ] as const) {
    assert.equal((await check(pending, { "r-1": response }, 100)).allowed, false, label);
  }
  const empty = await check(squarePayment(), {}, 0);
  assert.equal(empty.allowed, false);
  assert.equal(empty.square.calls.length, 0, "没有可退的不用查");

  const slow = await setup({ square: () => new Promise(() => undefined) });
  assert.equal(
    await run(
      slow.clock,
      slow.gateway.canRefundToCard({ environment: "Production", paymentId: "payment-1", remainingCents: 1 }),
      4_000,
    ),
    false,
    "最多等 4 秒，不把查单卡住",
  );
});

test("查原单时已确认断线：5 分钟内先直连，不再等一次超时；直连没成再用同一个请求走 POS API", async () => {
  let online = false;
  const { clock, square, api, transport, gateway } = await setup({
    square: (request) => (request.url.includes("/payments/") ? squarePayment() : squareRefund()),
    api: () => {
      if (!online) throw offlineError();
      return { refundId: "refund-1" };
    },
  });
  const confirm = () =>
    gateway.canRefundToCard({ environment: "Production", paymentId: "payment-1", remainingCents: 1_250 });
  const relayed = () => api.lines().filter((line) => line === "POST /api/v1/square/refunds").length;

  assert.equal(await confirm(), true);
  await transport.request(refundRequest);
  assert.equal(relayed(), 0);
  assert.equal(square.lines().at(-1), "POST /v2/refunds");

  // 直连没成：POS API 也许已经恢复，用原请求再问它一次。
  online = true;
  square.handler = () => Promise.reject(new Error("offline"));
  await transport.request(refundRequest);
  assert.equal(relayed(), 1);
  assert.equal(api.calls.find((call) => call.url === "/api/v1/square/refunds"), refundRequest);
  // POS API 通了，下一笔恢复先走 POS API。
  const before = square.calls.length;
  await transport.request(refundRequest);
  assert.equal(relayed(), 2);
  assert.equal(square.calls.length, before);

  square.handler = (request) => (request.url.includes("/payments/") ? squarePayment() : squareRefund());
  assert.equal(await confirm(), true);
  await clock.advance(5 * MINUTE);
  await transport.request(refundRequest);
  assert.equal(relayed(), 3, "过了 5 分钟先走 POS API");

  // 先直连没成、POS API 也连不上：不再直连第二次。
  assert.equal(await confirm(), true);
  online = false;
  square.handler = () => Promise.reject(new Error("offline"));
  const direct = square.calls.length;
  await assert.rejects(transport.request(refundRequest), (error) => error instanceof HbposApiError && error.code === "NO_HTTP_RESPONSE");
  assert.equal(square.calls.length, direct + 1);
});

test("自动恢复的总时限：直连只用剩下的时间，用完就不直连；调用方取消就停", async () => {
  const slowApi = (clock: () => VirtualClock, durationMs: number) => async () => {
    await clock().sleep(durationMs);
    throw offlineError();
  };
  const holder: { clock?: VirtualClock } = {};
  const context = await setup({ api: slowApi(() => holder.clock!, 4_000), square: () => new Promise(() => undefined) });
  holder.clock = context.clock;
  const task = assert.rejects(context.transport.request({ ...refundRequest, timeoutMs: 6_000 }));
  await context.clock.advance(5_999);
  assert.equal(context.square.calls.length, 1);
  await context.clock.advance(1);
  await task;

  const spent = await setup({ api: slowApi(() => holder.clock!, 6_000) });
  holder.clock = spent.clock;
  await assert.rejects(run(spent.clock, spent.transport.request({ ...refundRequest, timeoutMs: 6_000 }), 6_000));
  assert.equal(spent.square.calls.length, 0);

  const controller = new AbortController();
  const aborted = await setup({
    square: (_request, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
  });
  const pending = assert.rejects(
    aborted.transport.request({ ...refundRequest, signal: controller.signal }),
    (error) => error instanceof HbposApiError && error.code === "REQUEST_ABORTED",
  );
  await settleMicrotasks();
  controller.abort();
  await pending;
});

test("用真正的 Square 适配器：断线退款当场算已受理；恢复后先补登原付款，再认领这笔退款", async () => {
  let online = false;
  const { clock, square, state, gateway, api, transport } = await setup({
    api: (request) => {
      if (!online) throw offlineError();
      return request.method === "GET"
        ? { checkoutId: "checkout-1", status: "COMPLETED", paymentIds: ["payment-1"] }
        : { refundId: "refund-1" };
    },
    // 原付款也是断线时直接收的，归属和付款号都还没登记。
    prepare: (memory) => {
      memory.pending = [
        {
          environment: "Production",
          checkoutId: "checkout-1",
          paymentId: "payment-1",
          needsOrigin: true,
          needsPaymentLink: true,
          ...device,
          createdAtIso: "2026-12-07T00:00:00.000Z",
        },
      ];
    },
  });
  const adapter = new SquarePaymentAdapter(
    transport,
    async () => ({ environment: "Production", deviceId: "995CS397A6475287", locationId: "L1042" }),
    "Production",
    { nowMs: clock.now, sleep: clock.sleep },
  );
  const attempt: PaymentAttempt = {
    attemptId: "3b241101-e2bb-4255-8caf-4136c566a962",
    idempotencyKey: IDEMPOTENCY_KEY,
    orderGuid: "7c6d7a4e-2c1b-4f0e-9d58-0a1b2c3d4e5f",
    provider: "square",
    operation: "refund",
    amount: { currency: "AUD", cents: -500 },
    state: "Submitted",
    references: {
      checkoutId: null,
      paymentId: "payment-1",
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
  const result = await run(clock, adapter.refund(attempt), 10_000);
  assert.equal(result.state, "Approved");
  assert.equal(result.responseCode, "SQUARE_REFUND_PENDING");
  assert.deepEqual(square.lines(), ["POST /v2/refunds"]);
  assert.equal((await gateway.view("Production")).pendingClaimCount, 1);

  await clock.advance(MINUTE);
  online = true;
  const before = api.calls.length;
  await gateway.warmUp(null);
  assert.deepEqual(api.lines().slice(before), [
    "POST /api/v1/square/checkouts/checkout-1/origin",
    "GET /api/v1/square/checkouts/checkout-1",
    "POST /api/v1/square/refunds/refund-1/claim",
  ]);
  assert.deepEqual(api.calls.at(-1)?.data, {
    environment: "Production",
    paymentId: "payment-1",
    amountMoney: { amount: 500, currency: "AUD" },
    cashierId: "cashier-9",
  });
  assert.deepEqual(state.claims, []);
  assert.equal((await gateway.view("Production")).pendingClaimCount, 0);
});

test("认领结果：服务端明确说对不上才移出；还没登记、没查到、没权限都留着，同一笔隔 1 分钟再试", async () => {
  const claimWith = async (error: HbposApiError | null) => {
    const context = await setup({
      claims: [claimOf()],
      settings: { enabled: false },
      api: () => {
        if (error) throw error;
        return {};
      },
    });
    await context.gateway.warmUp(null);
    return context;
  };
  assert.deepEqual((await claimWith(null)).state.claims, [], "本机开关关着也要认领");
  for (const [status, code] of [
    [400, "SQUARE_DIRECT_REFUND_INVALID"],
    [403, "SQUARE_DIRECT_REFUND_SCOPE_MISMATCH"],
    [403, "SQUARE_DIRECT_REFUND_MISMATCH"],
  ] as const) {
    const dropped = await claimWith(httpError(status, code));
    assert.deepEqual(dropped.state.claims, [], code);
    assert.equal(dropped.events.some((event) => event.operation === "claim" && event.outcome === "dropped"), true);
  }
  for (const [status, code] of [
    [409, "SQUARE_DIRECT_REFUND_PAYMENT_NOT_REGISTERED"],
    [404, "SQUARE_DIRECT_REFUND_NOT_FOUND"],
    [404, "SQUARE_TOKEN_NOT_CONFIGURED"],
    [403, "DEVICE_SCOPE_FORBIDDEN"],
    [500, "INTERNAL_ERROR"],
  ] as const) {
    const kept = await claimWith(httpError(status, code));
    assert.deepEqual(kept.state.claims, [claimOf()], code);
    await kept.gateway.warmUp(null);
    assert.equal(kept.api.calls.length, 1, `${code}：1 分钟内不重发`);
    await kept.clock.advance(MINUTE);
    await kept.gateway.warmUp(null);
    assert.equal(kept.api.calls.length, 2, code);
  }
});

test("认领清单：POS API 连不上就停、10 秒内不再试；别的设备身份的只保留；超过 30 天的不再试", async () => {
  const foreign = claimOf({ refundId: "refund-foreign", deviceCode: "POS_1042_0001" });
  const expired = claimOf({ refundId: "refund-old", createdAtIso: "2026-10-01T00:00:00.000Z" });
  const second = claimOf({ refundId: "refund-2" });
  let online = false;
  const { clock, api, state, gateway } = await setup({
    claims: [foreign, expired, claimOf(), second],
    api: () => {
      if (!online) throw gatewayError();
      return {};
    },
  });
  assert.equal((await gateway.view(null)).pendingClaimCount, 2);
  await gateway.warmUp(null);
  await gateway.warmUp(null);
  assert.equal(api.calls.length, 1, "第一笔连不上，第二笔就不试了");
  online = true;
  await clock.advance(10_000);
  await gateway.warmUp(null);
  assert.deepEqual(api.lines().slice(1), [
    "POST /api/v1/square/refunds/refund-1/claim",
    "POST /api/v1/square/refunds/refund-2/claim",
  ]);
  assert.deepEqual(state.claims, [foreign]);
});

test("认领时 POS API 自己出错（没有格式的 500）：只推迟这一笔，不挡住后面的", async () => {
  const { clock, api, state, gateway } = await setup({
    claims: [claimOf(), claimOf({ refundId: "refund-2" })],
    api: (request) => {
      if (request.url.includes("/refund-1/")) throw gatewayError(500);
      return {};
    },
  });
  await gateway.warmUp(null);
  assert.deepEqual(api.lines(), [
    "POST /api/v1/square/refunds/refund-1/claim",
    "POST /api/v1/square/refunds/refund-2/claim",
  ]);
  assert.deepEqual(state.claims, [claimOf()]);
  await clock.advance(10_000);
  await gateway.warmUp(null);
  assert.equal(api.calls.length, 2, "这一笔要隔 1 分钟");
  await clock.advance(MINUTE);
  await gateway.warmUp(null);
  assert.equal(api.calls.length, 3);
});

test("原付款还没登记好：先登记，没登记成就不认领；登记成了接着认领", async () => {
  const state = new MemoryState();
  const api = new FakePosApi(() => ({}));
  const order: string[] = [];
  let registers = false;
  let unregistered = true;
  const queue = new SquareDirectClaimQueue({
    api,
    state,
    registrar: {
      findByPayment: () => (unregistered ? ({ checkoutId: "checkout-1" } as never) : null),
      async settleWithin() {
        order.push("register");
        if (registers) unregistered = false;
      },
    },
    device,
    nowMs: () => Date.parse("2026-12-07T00:00:00.000Z"),
    onChanged: () => undefined,
  });
  const { storeCode: _storeCode, deviceCode: _deviceCode, createdAtIso: _createdAtIso, ...claim } = claimOf();
  await queue.refunded(claim);
  await queue.flush();
  assert.deepEqual(order, ["register"]);
  assert.equal(api.calls.length, 0, "服务端不知道是谁收的，认领一定回 409");
  assert.equal(queue.pendingCount, 1);

  registers = true;
  await queue.flush();
  assert.deepEqual(api.lines(), ["POST /api/v1/square/refunds/refund-1/claim"]);
  assert.equal(queue.pendingCount, 0);
});

test("启动时没读到待认领清单：新退款不会把旧的整份覆盖掉；写不进本机也照常返回退款成功", async () => {
  const old = claimOf({ refundId: "refund-old" });
  const { state, transport } = await setup({
    claims: [old],
    prepare: (memory) => {
      memory.failLoadClaims = true;
    },
  });
  await transport.request(refundRequest);
  assert.deepEqual(state.claims, [old], "读不到旧清单时不写");
  state.failLoadClaims = false;
  await transport.request(refundRequest);
  assert.deepEqual(state.claims.map((claim) => claim.refundId).sort(), ["refund-1", "refund-old"]);

  const full = await setup({
    prepare: (memory) => {
      memory.failSave = true;
      memory.findRefundCashierId = async () => {
        throw new Error("disk");
      };
    },
  });
  const response = await full.transport.request<{ success: boolean }>(refundRequest);
  assert.equal(response.data.success, true);
  assert.equal((await full.gateway.view(null)).pendingClaimCount, 1, "内存里那份继续认领");
});

test("传订单前先认领，最多等 5 秒；订单传成功说明 POS API 恢复了，没认领成的马上再试", async () => {
  const order: string[] = [];
  let apiMode: "hang" | "offline" | "ok" = "ok";
  const { clock, gateway, state } = await setup({
    claims: [claimOf()],
    api: (request) => {
      order.push(request.url);
      if (apiMode === "hang") return new Promise(() => undefined);
      if (apiMode === "offline") throw offlineError();
      return {};
    },
  });
  let uploadResult: Awaited<ReturnType<OrderSyncPort["sync"]>> = { kind: "synced" } as never;
  const orderSync = settleSquareDirectBeforeUpload(
    {
      async sync(orderGuid, payloadJson) {
        order.push(`upload ${orderGuid} ${payloadJson}`);
        return uploadResult;
      },
    },
    gateway,
  );

  apiMode = "offline";
  uploadResult = { kind: "retry" } as never;
  assert.equal(await orderSync.sync("order-1", "{}"), uploadResult);
  assert.deepEqual(order, ["/api/v1/square/refunds/refund-1/claim", "upload order-1 {}"]);
  await settleMicrotasks();
  assert.equal(order.length, 2, "订单没传成功，不马上再认领");

  // 10 秒暂停还没过，但订单已经传上去了。
  apiMode = "ok";
  uploadResult = { kind: "synced" } as never;
  await orderSync.sync("order-1", "{}");
  await settleMicrotasks();
  assert.deepEqual(order.slice(2), ["upload order-1 {}", "/api/v1/square/refunds/refund-1/claim"]);
  assert.deepEqual(state.claims, []);

  const idle = order.length;
  await orderSync.sync("order-2", "{}");
  assert.deepEqual(order.slice(idle), ["upload order-2 {}"], "没有待办就不发别的请求");

  const slow = await setup({ claims: [claimOf()], api: () => new Promise(() => undefined) });
  let uploaded = false;
  const pending = settleSquareDirectBeforeUpload(
    {
      async sync() {
        uploaded = true;
        return uploadResult;
      },
    },
    slow.gateway,
  ).sync("order-3", "{}");
  await slow.clock.advance(4_999);
  assert.equal(uploaded, false);
  await slow.clock.advance(1);
  await pending;
  assert.equal(uploaded, true);

  const plain: OrderSyncPort = { sync: async () => uploadResult };
  assert.equal(settleSquareDirectBeforeUpload(plain, undefined), plain);
  const broken = settleSquareDirectBeforeUpload(plain, {
    settleBeforeUpload: async () => {
      throw new Error("unexpected");
    },
    uploadSucceeded: () => undefined,
  });
  assert.equal(await broken.sync("order-4", "{}"), uploadResult, "登记和认领出错不影响订单上传");
});
