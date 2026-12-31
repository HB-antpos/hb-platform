import assert from "node:assert/strict";
import test from "node:test";

import {
  PAYMENT_ATTEMPT_RESULT_EVENT_TYPE,
  createPaymentAttemptAuditObserver,
} from "./payment-attempt-audit";

import type { AuditEventDraft, PaymentAttempt } from "@/core/contracts";

const actor = { cashierId: "cashier-7", cashierName: "Kim", userGuid: "user-7" } as const;

function attempt(overrides: Partial<PaymentAttempt> = {}): PaymentAttempt {
  return {
    attemptId: "8f0d6a54-4f3c-4c8e-9a51-2d1f1d0b7a11",
    idempotencyKey: "key-1",
    orderGuid: "1d3c0f9e-0a39-4b42-8f8d-2b1b5c2c4d21",
    provider: "linkly-cloud",
    operation: "purchase",
    amount: { currency: "AUD", cents: 499 },
    state: "Submitted",
    references: {
      checkoutId: null,
      paymentId: null,
      sessionId: "secret-session",
      txnRef: "HB-TXN",
      rfn: null,
      voucherReservationToken: null,
    },
    createdAtIso: "2026-12-02T00:00:00.000Z",
    updatedAtIso: "2026-12-02T00:00:01.000Z",
    lastErrorCode: null,
    ...overrides,
  };
}

function harness() {
  const appended: AuditEventDraft[] = [];
  let id = 0;
  const observer = createPaymentAttemptAuditObserver({
    audit: { append: async (events) => void appended.push(...events) },
    createId: () => `00000000-0000-4000-8000-00000000000${++id}`,
    nowIso: () => "2026-12-02T01:02:03.000Z",
  });
  return { appended, observer };
}

test("刷卡被拒写一条 PAYMENT_ATTEMPT_RESULT：冻结收银员、金额、响应码，不含任何 provider 引用", async () => {
  const { appended, observer } = harness();
  await observer({
    before: attempt(),
    after: attempt({ state: "Declined", responseCode: "05", lastErrorCode: "05" }),
    actor,
  });

  assert.equal(appended.length, 1);
  const event = appended[0]!;
  assert.equal(event.eventType, PAYMENT_ATTEMPT_RESULT_EVENT_TYPE);
  assert.equal(event.orderGuid, "1d3c0f9e-0a39-4b42-8f8d-2b1b5c2c4d21");
  assert.equal(event.correlationId, "8f0d6a54-4f3c-4c8e-9a51-2d1f1d0b7a11");
  assert.equal(event.occurredAtIso, "2026-12-02T01:02:03.000Z");
  assert.deepEqual(event.payload, {
    source: "ipad-pos",
    action: "payment-purchase",
    provider: "linkly-cloud",
    operation: "purchase",
    state: "Declined",
    previousState: "Submitted",
    amountCents: 499,
    errorCode: "05",
    responseCode: "05",
    requestingCashierId: "cashier-7",
    requestingCashierName: "Kim",
    requestingUserGuid: "user-7",
  });
  assert.doesNotMatch(JSON.stringify(event.payload), /secret-session|HB-TXN/u);
});

test("只记有结论的终态；过程状态、同状态与退款批准都不记", async () => {
  const { appended, observer } = harness();
  await observer({ before: attempt({ state: "Created" }), after: attempt(), actor });
  await observer({ before: attempt(), after: attempt({ state: "Pending" }), actor });
  await observer({
    before: attempt({ state: "Unknown" }),
    after: attempt({ state: "Unknown", lastErrorCode: "AGAIN" }),
    actor,
  });
  await observer({
    before: attempt({ operation: "refund", amount: { currency: "AUD", cents: -499 } }),
    after: attempt({ operation: "refund", amount: { currency: "AUD", cents: -499 }, state: "Approved" }),
    actor,
  });
  assert.equal(appended.length, 0);

  await observer({
    before: attempt({ operation: "refund", amount: { currency: "AUD", cents: -499 } }),
    after: attempt({ operation: "refund", amount: { currency: "AUD", cents: -499 }, state: "Unknown", lastErrorCode: "TIMEOUT" }),
    actor,
  });
  await observer({
    before: attempt({ provider: "manual-card", state: "Created" }),
    after: attempt({ provider: "manual-card", state: "Approved" }),
    actor: null,
  });
  assert.deepEqual(
    appended.map((event) => [event.payload.action, event.payload.state, event.payload.amountCents]),
    [["payment-refund", "Unknown", -499], ["payment-purchase", "Approved", 499]],
  );
  // 读不到冻结身份时不写 actor 字段，由上传端整体回退到订单收银员。
  assert.equal("requestingCashierId" in appended[1]!.payload, false);
});
