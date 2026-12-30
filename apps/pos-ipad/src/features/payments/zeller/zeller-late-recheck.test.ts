import assert from "node:assert/strict";
import test from "node:test";

import type { PaymentAttempt } from "@hb/pos-domain/core/contracts/payment";

import {
  ZellerLateRecheckRunner,
  type ZellerLateRecheckCandidate,
  type ZellerLateRecheckObservation,
} from "./zeller-late-recheck";
import { ZellerPaymentAdapter } from "./zeller-payment-adapter";
import { ZellerTerminalRegistry } from "./zeller-terminal-registry";

import type {
  ZellerProbeOperation,
  ZellerProbeTerminal,
} from "@/features/zeller-probe/zeller-probe-runner";

// Zeller 按没付款收尾之后的迟到批准复核。共享分类器本身的规则由 zeller-result-classifier.test.ts 覆盖，
// 这里只验证：什么时候查、查到后怎么记、绝不动钱，以及和收款共用 SDK 时谁让谁。

const FIRST = "799287a3-3dc2-4df1-bca3-d33eea19b35a";
const FIRST_REFERENCE = "HBZ-799287a33dc24df1bca3d33eea19b35a";
const SECOND = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SECOND_REFERENCE = "HBZ-0f8fad5bd9cb469fa16570867728950e";

function candidate(over: Partial<ZellerLateRecheckCandidate> = {}): ZellerLateRecheckCandidate {
  return { attemptId: FIRST, operation: "purchase", amountCents: 299, ...over };
}

function approval(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "APPROVED",
    type: "PURCHASE",
    amount: 299,
    responseCode: "00",
    responseText: "APPROVED",
    transactionUuid: "65c4b343-03e6-49ef-a54d-012e3f2c222c",
    externalReference: FIRST_REFERENCE,
    ...over,
  };
}

async function flush(): Promise<void> {
  await new Promise((done) => setImmediate(done));
}

function harness(due: readonly ZellerLateRecheckCandidate[], queryTimeoutMs?: number) {
  const queries: string[] = [];
  const moneyCalls: string[] = [];
  const recorded: [string, ZellerLateRecheckObservation][] = [];
  const flagged: [string, string][] = [];
  let answer: (reference: string) => unknown = () => [];
  let requested = 0;
  const terminal: ZellerProbeTerminal = {
    initialise: () => Promise.resolve(true) as ZellerProbeOperation,
    setup: () => {
      throw new Error("unexpected SDK call");
    },
    purchase: () => {
      moneyCalls.push("purchase");
      return new Promise(() => undefined) as ZellerProbeOperation;
    },
    refund: () => {
      moneyCalls.push("refund");
      return new Promise(() => undefined) as ZellerProbeOperation;
    },
    getTransactions: ({ reference }) => {
      queries.push(reference);
      return Promise.resolve(answer(reference)) as ZellerProbeOperation;
    },
  };
  const registry = new ZellerTerminalRegistry();
  registry.subscribe(() => {
    requested += 1;
  });
  const remaining = new Map(due.map((item) => [item.attemptId, item]));
  const runner = new ZellerLateRecheckRunner({
    store: {
      listDue: async () => [...remaining.values()],
      recordObservation: async (attemptId, observation) => {
        recorded.push([attemptId, observation]);
        remaining.delete(attemptId);
        return true;
      },
    },
    terminals: registry,
    onFlagged: (item, reason) => flagged.push([item.attemptId, reason]),
    ...(queryTimeoutMs === undefined ? {} : { queryTimeoutMs }),
  });
  return {
    runner,
    registry,
    terminal,
    queries,
    moneyCalls,
    recorded,
    flagged,
    requested: () => requested,
    setAnswer: (next: (reference: string) => unknown) => {
      answer = next;
    },
  };
}

function purchaseAttempt(attemptId: string, txnRef: string): PaymentAttempt {
  return {
    attemptId,
    idempotencyKey: "2c1f1b0a-5f3e-4f7d-9c56-1d2e3f4a5b6c",
    orderGuid: "order-1",
    provider: "zeller",
    operation: "purchase",
    amount: { currency: "AUD", cents: 1_250 },
    state: "Submitted",
    createdAtIso: "2026-12-14T00:00:00.000Z",
    updatedAtIso: "2026-12-14T00:00:00.000Z",
    references: {
      checkoutId: null,
      paymentId: null,
      sessionId: null,
      txnRef,
      rfn: null,
      voucherReservationToken: null,
    },
    lastErrorCode: null,
  } as PaymentAttempt;
}

test("迟到批准复核：按原单号查到批准就记下并通知一次，只查询、绝不发起扣款或退款", async () => {
  const h = harness([candidate()]);
  h.registry.register(h.terminal);
  h.setAnswer(() => [approval()]);

  await h.runner.checkDue();

  assert.deepEqual(h.queries, [FIRST_REFERENCE]);
  assert.deepEqual(h.recorded, [[FIRST, { kind: "flagged", reason: "LateApproval" }]]);
  assert.deepEqual(h.flagged, [[FIRST, "LateApproval"]]);
  assert.deepEqual(h.moneyCalls, []);
});

test("迟到批准复核：查到 0 笔或明确被拒，说明确实没收到钱，收尾且不通知", async () => {
  for (const answer of [[], [approval({ status: "DECLINED" })]]) {
    const h = harness([candidate()]);
    h.registry.register(h.terminal);
    h.setAnswer(() => answer);
    await h.runner.checkDue();
    assert.deepEqual(h.recorded, [[FIRST, { kind: "cleared" }]]);
    assert.deepEqual(h.flagged, []);
  }
});

test("迟到批准复核：金额对不上、同一单号两笔批准也要人核对，不当成没付款放过", async () => {
  const mismatch = harness([candidate()]);
  mismatch.registry.register(mismatch.terminal);
  mismatch.setAnswer(() => [approval({ amount: 300 })]);
  await mismatch.runner.checkDue();
  assert.deepEqual(mismatch.flagged, [[FIRST, "AmountMismatch"]]);

  const twice = harness([candidate()]);
  twice.registry.register(twice.terminal);
  twice.setAnswer(() => [approval(), approval({ transactionUuid: SECOND })]);
  await twice.runner.checkDue();
  assert.deepEqual(twice.flagged, [[FIRST, "MultipleApproved"]]);
});

test("迟到批准复核：退款按退款单号查，查到退款批准同样记下", async () => {
  const h = harness([candidate({ operation: "refund", amountCents: 500 })]);
  h.registry.register(h.terminal);
  const reference = "HBZR-799287a33dc24df1bca3d33eea19b35a";
  h.setAnswer(() => [approval({ type: "REFUND", amount: 500, externalReference: reference })]);
  await h.runner.checkDue();
  assert.deepEqual(h.queries, [reference]);
  assert.deepEqual(h.flagged, [[FIRST, "LateApproval"]]);
});

test("迟到批准复核：断网没查成时不下结论，这一轮不再查后面的", async () => {
  const h = harness([candidate(), candidate({ attemptId: SECOND })]);
  h.registry.register(h.terminal);
  h.setAnswer(() => Object.assign(new Error("network"), { type: "Network Failure" }));
  await h.runner.checkDue();
  assert.deepEqual(h.queries, [FIRST_REFERENCE]);
  assert.equal(h.recorded.length, 1);
  assert.equal(h.recorded[0]![1].kind, "check-failed");
  assert.deepEqual(h.flagged, []);
});

test("迟到批准复核：SDK 还没加载时通知界面去加载，不算没查成；没有到期记录时不去加载", async () => {
  const idle = harness([]);
  await idle.runner.checkDue();
  assert.equal(idle.requested(), 0);

  const h = harness([candidate()]);
  await h.runner.checkDue();
  assert.equal(h.requested(), 1);
  assert.deepEqual(h.recorded, []);

  h.registry.register(h.terminal);
  h.setAnswer(() => [approval()]);
  await h.runner.checkDue();
  assert.deepEqual(h.flagged, [[FIRST, "LateApproval"]]);
});

test("迟到批准复核：收银员正在刷卡时让路，不查询也不记", async () => {
  const h = harness([candidate()]);
  h.registry.register(h.terminal);
  const adapter = new ZellerPaymentAdapter({ terminals: h.registry });
  const submitted = await adapter.submit(purchaseAttempt(SECOND, SECOND_REFERENCE));
  assert.equal(submitted.state, "Pending");

  await h.runner.checkDue();
  assert.deepEqual(h.queries, []);
  assert.deepEqual(h.recorded, []);
});

test("迟到批准复核：复核查询途中收银员发起刷卡，等查询让出来后照常发出，不会被判成刷卡机忙", async () => {
  const h = harness([candidate()]);
  h.registry.register(h.terminal);
  let finishQuery: (value: unknown) => void = () => undefined;
  h.setAnswer(() => new Promise((resolve) => {
    finishQuery = resolve;
  }));
  const checking = h.runner.checkDue();
  await flush();
  assert.equal(h.queries.length, 1);

  const adapter = new ZellerPaymentAdapter({ terminals: h.registry });
  const submitting = adapter.submit(purchaseAttempt(SECOND, SECOND_REFERENCE));
  await flush();
  assert.deepEqual(h.moneyCalls, [], "查询还占着 SDK，扣款先不发");

  finishQuery([]);
  const submitted = await submitting;
  await checking;
  assert.equal(submitted.state, "Pending");
  assert.equal(submitted.responseCode, "ZELLER_AWAITING_TERMINAL");
  assert.deepEqual(h.moneyCalls, ["purchase"]);
});

test("迟到批准复核：查询卡住到点就让出 SDK，按没查成记，收银员照常能刷卡", async () => {
  const h = harness([candidate()], 20);
  h.registry.register(h.terminal);
  h.setAnswer(() => new Promise(() => undefined));

  await h.runner.checkDue();
  assert.deepEqual(h.recorded, [[FIRST, { kind: "check-failed", errorCode: "ZELLER_QUERY_TIMEOUT" }]]);

  const adapter = new ZellerPaymentAdapter({ terminals: h.registry });
  const submitted = await adapter.submit(purchaseAttempt(SECOND, SECOND_REFERENCE));
  assert.equal(submitted.state, "Pending");
});

test("迟到批准复核：上一轮没结束时再次触发，复用同一轮，不并发查询", async () => {
  const h = harness([candidate()]);
  h.registry.register(h.terminal);
  h.setAnswer(() => [approval()]);
  await Promise.all([h.runner.checkDue(), h.runner.checkDue()]);
  assert.equal(h.queries.length, 1);
  assert.equal(h.flagged.length, 1);
});
