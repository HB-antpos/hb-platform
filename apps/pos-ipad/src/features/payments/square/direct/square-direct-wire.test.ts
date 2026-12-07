import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  buildSquareDirectRequest,
  createSquareDirectReference,
  mapSquareCheckoutResponse,
  mapSquarePaymentResponse,
  mapSquareRefundablePayment,
  mapSquareRefundResponse,
  parseSquareDirectRefund,
  parseSquareDirectRoute,
  SQUARE_API_VERSION,
  squareEnvironmentName,
} from "./square-direct-wire";

type Vectors = Readonly<{
  squareVersion: string;
  createCheckout: readonly Readonly<{ name: string; request: object; url: string; body: object }>[];
  checkouts: readonly Readonly<{ name: string; environment: string; response: object; expected: Record<string, unknown> }>[];
  payments: readonly Readonly<{ name: string; response: object; expected: Record<string, unknown> }>[];
  createRefund: readonly Readonly<{ name: string; request: object; url: string; body: object }>[];
  refunds: readonly Readonly<{ name: string; environment: string; response: object; expected: Record<string, unknown> }>[];
}>;

const vectors = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../test-fixtures/square-direct/vectors.json"), "utf8"),
) as Vectors;

test("创建结账的请求体和 POS API 逐字段相同（共用样例，含 null 字段和沙盒终端号）", () => {
  assert.equal(SQUARE_API_VERSION, vectors.squareVersion);
  assert.ok(vectors.createCheckout.length >= 5);
  for (const vector of vectors.createCheckout) {
    const route = parseSquareDirectRoute({
      method: "POST",
      url: "/api/v1/square/checkouts",
      data: vector.request,
    });
    assert.ok(route, vector.name);
    const request = buildSquareDirectRequest(route);
    assert.equal(request.method, "POST", vector.name);
    assert.equal(request.url, vector.url, vector.name);
    assert.deepEqual(JSON.parse(request.body ?? "null"), vector.body, vector.name);
  }
});

test("结账和付款响应转出的结果和 POS API 相同（共用样例）", () => {
  for (const vector of vectors.checkouts) {
    const environment = squareEnvironmentName(vector.environment);
    assert.ok(environment);
    assertMapped(mapSquareCheckoutResponse(environment, vector.response), vector.expected, vector.name);
  }
  for (const vector of vectors.payments) {
    assertMapped(mapSquarePaymentResponse(vector.response), vector.expected, vector.name);
  }
});

test("退款的请求体和响应结果和 POS API 相同（共用样例，没有原因也发 null）", () => {
  assert.ok(vectors.createRefund.length >= 2);
  for (const vector of vectors.createRefund) {
    const route = parseSquareDirectRefund({ method: "POST", url: "/api/v1/square/refunds", data: vector.request });
    assert.ok(route, vector.name);
    const request = buildSquareDirectRequest(route);
    assert.equal(request.method, "POST", vector.name);
    assert.equal(request.url, vector.url, vector.name);
    assert.deepEqual(JSON.parse(request.body ?? "null"), vector.body, vector.name);
  }
  assert.ok(vectors.refunds.length >= 2);
  for (const vector of vectors.refunds) {
    const environment = squareEnvironmentName(vector.environment);
    assert.ok(environment);
    assertMapped(mapSquareRefundResponse(environment, vector.response), vector.expected, vector.name);
  }
});

test("退款请求缺付款号、幂等键、环境，或金额不是正整数：不直连", () => {
  const data = {
    environment: "Production",
    idempotencyKey: "key-1",
    paymentId: "payment-1",
    amountMoney: { amount: 250, currency: "AUD" },
  };
  const parse = (change: object, request: object = {}) =>
    parseSquareDirectRefund({
      method: "POST",
      url: "/api/v1/square/refunds",
      data: { ...data, ...change },
      ...request,
    });
  assert.equal(parse({})?.amountMoney.amount, 250);
  for (const change of [
    { environment: "Other" },
    { idempotencyKey: "" },
    { idempotencyKey: null },
    { paymentId: "" },
    { paymentId: null },
    { amountMoney: null },
    { amountMoney: { amount: 0, currency: "AUD" } },
    { amountMoney: { amount: -250, currency: "AUD" } },
    { amountMoney: { amount: 2.5, currency: "AUD" } },
    { amountMoney: { amount: "250", currency: "AUD" } },
  ]) {
    assert.equal(parse(change), null, JSON.stringify(change));
  }
  assert.equal(parse({}, { data: null }), null);
  assert.equal(parse({}, { method: "GET" }), null);
  assert.equal(parse({}, { url: "/api/v1/square/refunds/r1" }), null);
  assert.equal(parse({}, { url: "/api/v1/square/refunds/r1/claim" }), null);
});

test("核对付款：已退金额没有这一项是 0，有却读不懂就不算核对通过", () => {
  const payment = {
    id: "payment-1",
    status: "completed",
    total_money: { amount: 1000, currency: "aud" },
  };
  assert.deepEqual(mapSquareRefundablePayment({ payment }), {
    paymentId: "payment-1",
    status: "COMPLETED",
    currency: "AUD",
    totalCents: 1000,
    refundedCents: 0,
    refundIds: [],
    requiresCard: false,
  });
  const refunded = mapSquareRefundablePayment({
    payment: {
      ...payment,
      refunded_money: { amount: 300, currency: "AUD" },
      refund_ids: ["refund-1"],
      card_details: { refund_requires_card_presence: true },
    },
  });
  assert.equal(refunded?.refundedCents, 300);
  assert.deepEqual(refunded?.refundIds, ["refund-1"]);
  assert.equal(refunded?.requiresCard, true);
  for (const body of [
    null,
    {},
    { payment: { ...payment, id: " " } },
    { payment: { ...payment, total_money: null } },
    { payment: { ...payment, refunded_money: { amount: "300" } } },
    { payment: { ...payment, refunded_money: "300" } },
  ]) {
    assert.equal(mapSquareRefundablePayment(body), null, JSON.stringify(body));
  }
});

test("响应里没有结账号、付款号或退款号时返回 null，不当成功", () => {
  for (const body of [null, "", "<html>", [], {}, { checkout: null }, { checkout: {} }, { checkout: { id: " " } }]) {
    assert.equal(mapSquareCheckoutResponse("Production", body), null);
  }
  for (const body of [null, "<html>", { payment: {} }, { payment: { id: 1 } }]) {
    assert.equal(mapSquarePaymentResponse(body), null);
  }
  for (const body of [null, "<html>", {}, { refund: {} }, { refund: { id: " ", status: "COMPLETED" } }]) {
    assert.equal(mapSquareRefundResponse("Production", body), null);
  }
});

test("只认五种收款请求，其余（退款、设置页、环境不对）都不直连", () => {
  const params = { environment: "Sandbox" };
  assert.deepEqual(
    parseSquareDirectRoute({ method: "GET", url: "/api/v1/square/checkouts/c%2F1", params }),
    { kind: "get-checkout", environment: "Sandbox", checkoutId: "c/1" },
  );
  assert.deepEqual(
    parseSquareDirectRoute({ method: "POST", url: "/api/v1/square/checkouts/c1/cancel", data: params }),
    { kind: "cancel", environment: "Sandbox", checkoutId: "c1" },
  );
  assert.deepEqual(
    parseSquareDirectRoute({ method: "POST", url: "/api/v1/square/checkouts/c1/dismiss", data: params }),
    { kind: "dismiss", environment: "Sandbox", checkoutId: "c1" },
  );
  assert.deepEqual(
    parseSquareDirectRoute({ method: "GET", url: "/api/v1/square/payments/p1", params }),
    { kind: "get-payment", environment: "Sandbox", paymentId: "p1" },
  );
  for (const request of [
    { method: "POST", url: "/api/v1/square/refunds", data: params },
    { method: "GET", url: "/api/v1/square/refunds/r1", params },
    { method: "POST", url: "/api/v1/square/checkouts/c1/origin", data: params },
    { method: "POST", url: "/api/v1/square/direct-credential", data: params },
    { method: "GET", url: "/api/v1/square/locations", params },
    { method: "GET", url: "/api/v1/square/checkouts/c1", params: { environment: "Other" } },
    { method: "GET", url: "/api/v1/square/checkouts/c1" },
    { method: "POST", url: "/api/v1/square/checkouts/c1", data: params },
    { method: "GET", url: "/api/v1/square/checkouts/%E0%A4%A", params },
    { method: "POST", url: "/api/v1/square/checkouts", data: null },
  ] as const) {
    assert.equal(parseSquareDirectRoute(request), null, request.url);
  }
});

test("查询、取消、关闭的地址和请求体与 POS API 相同", () => {
  const base = "https://connect.squareupsandbox.com/v2/";
  assert.deepEqual(
    buildSquareDirectRequest({ kind: "get-checkout", environment: "Sandbox", checkoutId: "c/1" }),
    { method: "GET", url: `${base}terminals/checkouts/c%2F1`, body: null },
  );
  assert.deepEqual(
    buildSquareDirectRequest({ kind: "cancel", environment: "Sandbox", checkoutId: "c1" }),
    { method: "POST", url: `${base}terminals/checkouts/c1/cancel`, body: "{}" },
  );
  assert.deepEqual(
    buildSquareDirectRequest({ kind: "dismiss", environment: "Sandbox", checkoutId: "c1" }),
    { method: "POST", url: `${base}terminals/checkouts/c1/dismiss`, body: "{}" },
  );
  assert.deepEqual(
    buildSquareDirectRequest({ kind: "get-payment", environment: "Production", paymentId: "p1" }),
    { method: "GET", url: "https://connect.squareup.com/v2/payments/p1", body: null },
  );
  assert.deepEqual(
    buildSquareDirectRequest({ kind: "get-refund", environment: "Production", refundId: "r/1" }),
    { method: "GET", url: "https://connect.squareup.com/v2/refunds/r%2F1", body: null },
  );
});

test("引用号以「设备号-」开头、含门店号、不超过 40 字；老设备号不合规时不生成", () => {
  const attemptId = "89bd9d8d-69a2-4803-8f8d-830ec69be3a0";
  const reference = createSquareDirectReference({ storeCode: "1042", deviceCode: "POS_1042_0047", attemptId });
  assert.equal(reference, "POS_1042_0047-89bd9d8d69a248038f8d830ec6");
  assert.equal(reference?.length, 40);
  const long = createSquareDirectReference({
    storeCode: "1042",
    deviceCode: "POS_1042_202612070102030",
    attemptId,
  });
  assert.equal(long, "POS_1042_202612070102030-89bd9d8d69a2480");
  for (const input of [
    { storeCode: "1042", deviceCode: "POS_1042_20261207010203000000", attemptId },
    { storeCode: "1042", deviceCode: "IPAD-7", attemptId },
    { storeCode: "1042", deviceCode: "POS 1042 0047", attemptId },
    { storeCode: "", deviceCode: "POS_1042_0047", attemptId },
    { storeCode: "1042", deviceCode: "", attemptId },
    { storeCode: "1042", deviceCode: "POS_1042_0047", attemptId: "short" },
  ]) {
    assert.equal(createSquareDirectReference(input), null, JSON.stringify(input));
  }
});

function assertMapped(
  actual: object | null,
  expected: Readonly<Record<string, unknown>>,
  name: string,
): void {
  assert.ok(actual, name);
  // 样例里金额缺失写成 null（和 C# 的可空对象一致），TS 侧是不带这个字段。
  const present = Object.fromEntries(
    Object.entries(expected).filter(([key, value]) => value !== null || !key.endsWith("Money")),
  );
  assert.deepEqual(actual, present, name);
}
