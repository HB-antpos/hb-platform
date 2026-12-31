import assert from "node:assert/strict";
import test from "node:test";

import {
  InstallmentPaymentAdapterError,
  ProductionInstallmentPaymentAdapter,
  type InstallmentApprovedPaymentMaterial,
  type InstallmentCashSettlement,
  type InstallmentProviderAttemptPlan,
  type InstallmentProviderAttemptRecord,
  type InstallmentProviderAttemptStorePort,
  type InstallmentRefundProvenanceRemotePort,
  type InstallmentRefundProvenanceSnapshot,
  type InstallmentVoucherMaterialPort,
} from "./production-installment-payment-adapter";
import type { PersistedInstallmentAction } from "./production-installment-runtime";
import { ManualCardPaymentAdapter } from "@/features/payments/manual/manual-card-payment-adapter";
import { SquareDirectCredentialStore } from "@/features/payments/square/direct/square-direct-credential-store";
import { SquareDirectGateway } from "@/features/payments/square/direct/square-direct-gateway";
import {
  FakePosApi,
  FakeSquare,
  MemorySecureStore,
  MemoryState,
  offlineError,
  settleMicrotasks,
  VirtualClock,
} from "@/features/payments/square/direct/square-direct-test-support";
import { SquarePaymentAdapter } from "@/features/payments/square/square-payment-adapter";
import { ZellerPaymentAdapter } from "@/features/payments/zeller/zeller-payment-adapter";
import { ZellerTerminalRegistry } from "@/features/payments/zeller/zeller-terminal-registry";
import type {
  ZellerProbeOperation,
  ZellerProbeTerminal,
} from "@/features/zeller-probe/zeller-probe-runner";

import type { HbposTransport, HbposTransportRequest } from "@/core/api";
import type {
  CardSyncEvidenceV1,
  OnlinePaymentPort,
  PaymentAttempt,
  PaymentProvider,
  PaymentProviderResult,
} from "@/core/contracts";
import type { PaymentProviderRegistryPort } from "@hb/pos-payments-core/features/payments/payment-attempt-service";
import type { PaymentAcknowledgementRuntimePort } from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";

const ACTION_ID = "10000000-0000-4000-8000-000000000001";
const INSTALLMENT_GUID = "20000000-0000-4000-8000-000000000001";
const PAYMENT_GUID = "30000000-0000-4000-8000-000000000001";
const STORE_CODE = "STORE-1";
const DEVICE_CODE = "IPAD-1";
const NOW = "2026-07-29T01:02:03.000Z";

test("claim provider 绑定对现金、券、Square、Linkly 可耐久重放且不触发 provider", async () => {
  const cases = [
    { method: "cash" as const, cardProvider: undefined, provider: "cash" },
    { method: "voucher" as const, cardProvider: undefined, provider: "voucher" },
    { method: "card" as const, cardProvider: "square" as const, provider: "square" },
    { method: "card" as const, cardProvider: "linkly-cloud" as const, provider: "linkly-cloud" },
  ];

  for (const entry of cases) {
    const store = new MemoryAttemptStore(
      Object.freeze({
        ...paymentAction(entry.method, entry.cardProvider),
        state: "Created" as const,
      }),
    );
    const square = new ScriptedProvider("square");
    const linkly = new ScriptedProvider("linkly-cloud");
    const voucher = new ScriptedProvider("voucher");
    const adapter = createAdapter({
      store,
      providers: new ProviderRegistry(square, linkly, voucher),
      configuredCardProviders: ["square", "linkly-cloud"],
    });

    const first = await adapter.prepareRepaymentClaim(ACTION_ID);
    const second = await adapter.prepareRepaymentClaim(ACTION_ID);

    assert.equal(first.provider, entry.provider);
    assert.equal(first.providerAttemptId, second.providerAttemptId);
    assert.ok(first.providerAttemptId.length > 0);
    assert.equal(square.calls.length + linkly.calls.length + voucher.calls.length, 0);
    assert.equal(store.plans.size, 1);
  }
});

test("Created 还款 action 只能为 claim 耐久绑定 provider，未经 runtime 转为 ProviderPending 不得执行付款", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({
      ...paymentAction("cash"),
      state: "Created" as const,
    }),
  );
  const adapter = createAdapter({ store });

  const binding = await adapter.prepareRepaymentClaim(ACTION_ID);
  assert.equal(binding.provider, "cash");
  assert.equal(store.plans.size, 1);

  await assert.rejects(
    () => adapter.beginOrRecover(ACTION_ID),
    (error) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_ACTION_INVALID",
  );
  assert.equal(store.cashApprovalCalls, 0);

  store.action = Object.freeze({ ...store.action, state: "ProviderPending" });
  assert.equal((await adapter.beginOrRecover(ACTION_ID)).kind, "approved");
  assert.equal(store.cashApprovalCalls, 1);
});

test("恢复阶段缺失 provider plan 必须失败关闭且不得重建 identity", async () => {
  const states = [
    "ProviderPending",
    "Unknown",
    "Approved",
    "BackendPending",
  ] as const;
  const observations = [];

  for (const state of states) {
    const store = new MemoryAttemptStore(
      Object.freeze({
        ...paymentAction("cash"),
        state,
      }),
    );
    const ids = new StableIds();
    const adapter = createAdapter({ store, ids });
    let errorCode: string | null = null;

    try {
      await adapter.prepareRepaymentClaim(ACTION_ID);
    } catch (error) {
      errorCode =
        error instanceof InstallmentPaymentAdapterError
          ? error.code
          : "UNEXPECTED_ERROR";
    }

    observations.push({
      state,
      errorCode,
      createIdCalls: ids.calls,
      bindPlanCalls: store.events.filter((event) => event === "bind-plan").length,
      persistedPlans: store.plans.size,
    });
  }

  assert.deepEqual(
    observations,
    states.map((state) => ({
      state,
      errorCode: "INSTALLMENT_ATTEMPT_DURABILITY_REQUIRED",
      createIdCalls: 0,
      bindPlanCalls: 0,
      persistedPlans: 0,
    })),
  );
});

test("恢复阶段已有 provider plan 时所有后续状态精确复用原 identity", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({
      ...paymentAction("cash"),
      state: "Created" as const,
    }),
  );
  const ids = new StableIds();
  const adapter = createAdapter({ store, ids });
  const original = await adapter.prepareRepaymentClaim(ACTION_ID);
  const createdIdCalls = ids.calls;

  for (const state of [
    "ProviderPending",
    "Unknown",
    "Approved",
    "BackendPending",
  ] as const) {
    store.action = Object.freeze({ ...store.action, state });
    assert.deepEqual(await adapter.prepareRepaymentClaim(ACTION_ID), original);
  }

  assert.equal(ids.calls, createdIdCalls);
  assert.equal(
    store.events.filter((event) => event === "bind-plan").length,
    1,
  );
});

test("现金续付确认分两段：inspect 不批准，显式 confirm 才耐久批准", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({
      ...paymentAction("cash"),
      state: "Created" as const,
    }),
  );
  const adapter = createAdapter({ store });

  await adapter.prepareRepaymentClaim(ACTION_ID);
  store.action = Object.freeze({ ...store.action, state: "ProviderPending" });
  assert.equal(await adapter.inspectCashSettlement(ACTION_ID), "Prepared");
  assert.equal(store.cashApprovalCalls, 0);

  const approved = await adapter.confirmCashRepayment(ACTION_ID);
  assert.equal(approved.kind, "approved");
  assert.equal(store.cashApprovalCalls, 1);
  assert.equal(store.plans.get(ACTION_ID)?.cashSettlements[0]?.state, "Approved");
});

test("现金首付/续付先耐久批准并建立原付款证据，恢复返回同一 paymentGuid", async () => {
  const store = new MemoryAttemptStore(paymentAction("cash"));
  const ids = new StableIds();
  const adapter = createAdapter({ store, ids });

  const first = await adapter.beginOrRecover(ACTION_ID);
  assert.deepEqual(first, {
    kind: "approved",
    payment: {
      paymentGuid: PAYMENT_GUID,
      method: "cash",
      amountCents: 2_500,
      reference: null,
      reservationToken: null,
      cardTransactions: [],
      idempotencyKey: ACTION_ID,
    },
  });
  assert.equal(store.plans.get(ACTION_ID)?.cashSettlements[0]?.state, "Approved");
  assert.equal(store.originalTenderWrites, 1);

  const recovered = await adapter.recoverBlocking(ACTION_ID);
  assert.deepEqual(recovered, first);
  assert.equal(store.originalTenderWrites, 1);
  assert.equal(ids.calls, 2);
});

test("银行卡 provider 必须显式且唯一配置；缺失或多选均在持久化/provider 前失败关闭", async () => {
  for (const configured of [
    [],
    ["square", "linkly-cloud"],
  ] as const) {
    const store = new MemoryAttemptStore(paymentAction("card"));
    const square = new ScriptedProvider("square");
    const linkly = new ScriptedProvider("linkly-cloud");
    const adapter = createAdapter({
      store,
      configuredCardProviders: configured,
      providers: new ProviderRegistry(square, linkly),
    });

    await assert.rejects(
      () => adapter.beginOrRecover(ACTION_ID),
      (error) =>
        error instanceof InstallmentPaymentAdapterError &&
        error.code === "INSTALLMENT_CARD_PROVIDER_SELECTION_INVALID",
    );
    assert.equal(store.plans.size, 0);
    assert.equal(square.calls.length + linkly.calls.length, 0);
  }
});

test("新版 action 已冻结 Linkly 时，重启后配置切为 Square 仍绑定并执行原 adapter", async () => {
  const store = new MemoryAttemptStore(
    paymentAction("card", "linkly-cloud"),
  );
  const square = new ScriptedProvider("square");
  const linkly = new ScriptedProvider("linkly-cloud");
  linkly.submitResults.push(
    approvedCardResult(
      "linkly-cloud",
      { sessionId: "SESSION-PROTECTED", txnRef: "TXN-LINKLY" },
      cardEvidence("linkly-cloud", "purchase", 2_500),
    ),
  );
  const adapter = createAdapter({
    store,
    configuredCardProviders: ["square"],
    providers: new ProviderRegistry(square, linkly),
  });

  assert.equal((await adapter.beginOrRecover(ACTION_ID)).kind, "approved");
  assert.equal(square.calls.length, 0);
  assert.equal(linkly.calls.length, 1);
  assert.equal(
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.provider,
    "linkly-cloud",
  );
});

test("新版 action 冻结的 card provider adapter 缺失时失败关闭且不绑定 plan", async () => {
  const store = new MemoryAttemptStore(
    paymentAction("card", "linkly-cloud"),
  );
  const square = new ScriptedProvider("square");
  const adapter = createAdapter({
    store,
    configuredCardProviders: ["square"],
    providers: new ProviderRegistry(square),
  });

  await assert.rejects(
    () => adapter.beginOrRecover(ACTION_ID),
    (error) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_CARD_PROVIDER_SELECTION_INVALID",
  );
  assert.equal(store.plans.size, 0);
  assert.equal(square.calls.length, 0);
});

test("Square 扣款在 Submitted CAS 后执行，批准证据加密写入后映射 WPF payment command", async () => {
  const store = new MemoryAttemptStore(paymentAction("card"));
  const square = new ScriptedProvider("square");
  square.submitResults.push(
    approvedCardResult(
      "square",
      {
        checkoutId: "checkout-protected",
        paymentId: "payment-protected",
      },
      cardEvidence("square", "purchase", 2_500),
    ),
  );
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });

  const result = await adapter.beginOrRecover(ACTION_ID);

  assert.equal(store.events[0], "bind-plan");
  assert.equal(store.events[1], "attempt:Created->Submitted");
  assert.equal(square.calls[0]?.kind, "submit");
  assert.equal(square.calls[0]?.attempt.state, "Submitted");
  assert.deepEqual(result, {
    kind: "approved",
    payment: {
      paymentGuid: PAYMENT_GUID,
      method: "card",
      amountCents: 2_500,
      reference: "TXN-square-purchase",
      reservationToken: null,
      cardTransactions: [
        {
          processor: "Square",
          txnRef: "TXN-square-purchase",
          authCode: "AUTH-PROTECTED",
          cardType: "VISA",
          cardBin: 411111,
          maskedCardNumber: "****1111",
          merchantId: "MID-PROTECTED",
          responseCode: "00",
          responseText: "APPROVED",
          stan: "STAN-PROTECTED",
          bankDateTime: NOW,
          amount: 25,
          receiptText: "CARD RECEIPT",
          refundReference: null,
        },
      ],
      idempotencyKey: ACTION_ID,
    },
  });
  assert.equal(store.approvedMaterialWrites, 1);

  await adapter.recoverBlocking(ACTION_ID);
  assert.equal(square.calls.length, 1);
});

/** 先让 Square 提交后停在 Pending（顾客还在刷卡），返回已绑定计划的适配器与脚本通道。 */
async function pendingSquareRepayment() {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const square = new ScriptedProvider("square");
  square.submitResults.push(providerResult("Pending", { checkoutId: "checkout-pending" }));
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });
  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  const record = () => store.plans.get(ACTION_ID)!.attempts[0]!;
  assert.equal(record().attempt.state, "Pending");
  return { store, square, adapter, record };
}

test("续付刷卡取消：Pending 的 Square 尝试向通道发取消，通道回 Cancelled 才算未扣款并落账", async () => {
  const { store, square, adapter, record } = await pendingSquareRepayment();
  square.cancelResults.push(providerResult("Cancelled", { checkoutId: "checkout-pending" }));

  const result = await adapter.cancelCardRepayment(ACTION_ID);

  assert.deepEqual(result, { kind: "declined" });
  assert.equal(record().attempt.state, "Cancelled");
  assert.equal(square.calls.filter((call) => call.kind === "cancel").length, 1);
  assert.equal(square.calls.at(-1)?.attempt.state, "Pending");
  assert.equal(store.approvedMaterialWrites, 0);
});

test("续付刷卡取消：通道回已批准（顾客其实已付）时照常入账，不因点了取消丢掉已扣款", async () => {
  const { store, square, adapter, record } = await pendingSquareRepayment();
  square.cancelResults.push(
    approvedCardResult(
      "square",
      { checkoutId: "checkout-pending", paymentId: "payment-paid" },
      cardEvidence("square", "purchase", 2_500),
    ),
  );

  const result = await adapter.cancelCardRepayment(ACTION_ID);

  assert.equal(result.kind, "approved");
  if (result.kind !== "approved") throw new Error("expected approved");
  assert.equal(result.payment.method, "card");
  assert.equal(result.payment.amountCents, 2_500);
  assert.equal(record().attempt.state, "Approved");
  assert.equal(store.approvedMaterialWrites, 1);
});

test("续付刷卡取消：通道仍 Pending / 回 Unknown / 调用抛错，一律是 unknown，绝不当作未扣款", async () => {
  for (const scenario of ["still-pending", "unknown", "throws"] as const) {
    const { square, adapter, record } = await pendingSquareRepayment();
    if (scenario === "still-pending") {
      square.cancelResults.push(providerResult("Pending", { checkoutId: "checkout-pending" }));
    } else if (scenario === "unknown") {
      square.cancelResults.push(providerResult("Unknown", { checkoutId: "checkout-pending" }));
    } else {
      square.cancelErrors.push(new Error("network down"));
    }

    const result = await adapter.cancelCardRepayment(ACTION_ID);

    assert.deepEqual(result, { kind: "unknown" }, scenario);
    assert.notEqual(record().attempt.state, "Cancelled", scenario);
    assert.notEqual(record().attempt.state, "Declined", scenario);
  }
});

test("续付刷卡取消：尝试仍是 Created（请求从未发出）时本地直接结案，不碰通道", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({ ...paymentAction("card", "square"), state: "Created" as const }),
  );
  const square = new ScriptedProvider("square");
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });
  await adapter.prepareRepaymentClaim(ACTION_ID);
  // runtime 在 begin-provider 成功后才把 action 推到 ProviderPending；这里模拟那一步。
  store.action = Object.freeze({ ...store.action, state: "ProviderPending" });
  assert.equal(store.plans.get(ACTION_ID)!.attempts[0]!.attempt.state, "Created");

  assert.deepEqual(await adapter.cancelCardRepayment(ACTION_ID), { kind: "declined" });
  assert.equal(store.plans.get(ACTION_ID)!.attempts[0]!.attempt.state, "Cancelled");
  assert.equal(square.calls.length, 0);
});

test("续付刷卡取消：尝试已是 Unknown 时不自动发取消键（可能误伤已扣款交易），交主管核实", async () => {
  const { square, adapter, record } = await pendingSquareRepayment();
  record().attempt = { ...record().attempt, state: "Unknown" };
  const callsBefore = square.calls.length;

  assert.deepEqual(await adapter.cancelCardRepayment(ACTION_ID), { kind: "unknown" });
  assert.equal(square.calls.length, callsBefore);
  assert.equal(record().attempt.state, "Unknown");
});

test("续付刷卡取消：计划缺失 / 手动刷卡 / 现金 / 并发调用都失败关闭，且不产生新 provider 身份", async () => {
  // 计划缺失：取消路径绝不新建 plan。
  const missing = new MemoryAttemptStore(paymentAction("card", "square"));
  const missingAdapter = createAdapter({
    store: missing,
    providers: new ProviderRegistry(new ScriptedProvider("square")),
    configuredCardProviders: ["square"],
  });
  await assert.rejects(
    () => missingAdapter.cancelCardRepayment(ACTION_ID),
    (error: unknown) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_ATTEMPT_DURABILITY_REQUIRED",
  );
  assert.equal(missing.plans.size, 0);

  // 手动刷卡没有通道可取消（走准备-确认两阶段）。
  const manualStore = new MemoryAttemptStore(
    Object.freeze({ ...paymentAction("card", "manual-card"), state: "Created" as const }),
  );
  const manual = new SpyManualCard();
  const manualAdapter = createAdapter({
    store: manualStore,
    providers: new ProviderRegistry(manual),
    configuredCardProviders: ["manual-card"],
  });
  await manualAdapter.prepareRepaymentClaim(ACTION_ID);
  manualStore.action = Object.freeze({ ...manualStore.action, state: "ProviderPending" });
  await assert.rejects(
    () => manualAdapter.cancelCardRepayment(ACTION_ID),
    (error: unknown) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_ATTEMPT_PLAN_CONFLICT",
  );
  assert.equal(manual.calls.length, 0);

  // 现金续付根本不是刷卡。
  const cashAdapter = createAdapter({ store: new MemoryAttemptStore(paymentAction("cash")) });
  await assert.rejects(
    () => cashAdapter.cancelCardRepayment(ACTION_ID),
    (error: unknown) => error instanceof InstallmentPaymentAdapterError,
  );

  // 同一 action 已有通道调用在跑时，取消被拒（不与轮询互相踩）。
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gated = new ScriptedProvider("square");
  gated.submit = async (attempt) => {
    await gate;
    return providerResult("Pending", { checkoutId: "checkout-gated" });
  };
  const busyStore = new MemoryAttemptStore(paymentAction("card", "square"));
  const busyAdapter = createAdapter({
    store: busyStore,
    providers: new ProviderRegistry(gated),
    configuredCardProviders: ["square"],
  });
  const running = busyAdapter.beginOrRecover(ACTION_ID);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.throws(
    () => busyAdapter.cancelCardRepayment(ACTION_ID),
    (error: unknown) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_ATTEMPT_PLAN_CONFLICT",
  );
  release();
  await running;
});

class SpyManualCard extends ManualCardPaymentAdapter {
  public readonly calls: string[] = [];
  public override async submit(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.push("submit");
    return super.submit(attempt);
  }
  public override async recover(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.push("recover");
    return super.recover(attempt);
  }
}

test("手动刷卡续付：计划预置 MANUAL: 引用且不触发适配器；inspect 只读为 Prepared；显式 confirm 才批准并映射 Manual 证据", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({ ...paymentAction("card", "manual-card"), state: "Created" as const }),
  );
  const manual = new SpyManualCard();
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(manual),
    configuredCardProviders: ["manual-card"],
  });

  const binding = await adapter.prepareRepaymentClaim(ACTION_ID);
  const attempt = store.plans.get(ACTION_ID)!.attempts[0]!.attempt;
  assert.equal(binding.provider, "manual-card");
  assert.equal(binding.providerAttemptId, attempt.attemptId);
  assert.equal(attempt.state, "Created");
  // 引用在建计划时就绑定尝试号；手动刷卡适配器只认这个值，且此时不得被调用。
  assert.equal(attempt.references.txnRef, `MANUAL:${attempt.attemptId}`);
  assert.equal(manual.calls.length, 0);

  store.action = Object.freeze({ ...store.action, state: "ProviderPending" });
  assert.equal(await adapter.inspectCashSettlement(ACTION_ID), "Prepared");
  assert.equal(manual.calls.length, 0);
  assert.equal(store.approvedMaterialWrites, 0);

  const result = await adapter.confirmCashRepayment(ACTION_ID);
  assert.equal(result.kind, "approved");
  assert.deepEqual(manual.calls, ["submit"]);
  assert.equal(store.approvedMaterialWrites, 1);
  assert.equal(store.originalTenderWrites, 1);
  if (result.kind !== "approved" || !("payment" in result)) throw new Error("expected payment");
  assert.equal(result.payment.method, "card");
  assert.equal(result.payment.amountCents, 2_500);
  assert.equal(result.payment.reference, `MANUAL:${attempt.attemptId}`);
  assert.equal(result.payment.cardTransactions.length, 1);
  assert.equal(result.payment.cardTransactions[0]?.processor, "Manual");
  assert.equal(result.payment.cardTransactions[0]?.amount, 25);
  assert.equal(await adapter.inspectCashSettlement(ACTION_ID), "Approved");

  // 恢复只回放已批准的同一尝试，不会再次调用适配器、也不会产生第二套身份。
  await adapter.recoverBlocking(ACTION_ID);
  assert.deepEqual(manual.calls, ["submit"]);
  assert.equal(store.plans.get(ACTION_ID)!.attempts.length, 1);
});

test("手动刷卡确认中途中断（尝试 Submitted / Pending / Unknown）时 inspect 失败关闭，交主管核实而不是自动批准", async () => {
  for (const state of ["Submitted", "Pending", "Unknown"] as const) {
    const store = new MemoryAttemptStore(
      Object.freeze({ ...paymentAction("card", "manual-card"), state: "Created" as const }),
    );
    const manual = new SpyManualCard();
    const adapter = createAdapter({
      store,
      providers: new ProviderRegistry(manual),
      configuredCardProviders: ["manual-card"],
    });
    await adapter.prepareRepaymentClaim(ACTION_ID);
    store.action = Object.freeze({ ...store.action, state: "ProviderPending" });
    const record = store.plans.get(ACTION_ID)!.attempts[0]!;
    record.attempt = { ...record.attempt, state };

    await assert.rejects(
      () => adapter.inspectCashSettlement(ACTION_ID),
      /supervisor recovery/,
      state,
    );
    assert.equal(manual.calls.length, 0, state);
  }
});

test("手动刷卡冻结在 action 里但本机没有该适配器时，绑定计划失败关闭", async () => {
  const store = new MemoryAttemptStore(
    Object.freeze({ ...paymentAction("card", "manual-card"), state: "Created" as const }),
  );
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(new ScriptedProvider("square")),
    configuredCardProviders: ["square"],
  });
  await assert.rejects(
    () => adapter.prepareRepaymentClaim(ACTION_ID),
    (error: unknown) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_CARD_PROVIDER_SELECTION_INVALID",
  );
  assert.equal(store.plans.size, 0);
});

test("可用通道枚举包含手动刷卡，且只有注册表里真有适配器并被配置时才可用", async () => {
  const withManual = createAdapter({
    providers: new ProviderRegistry(new SpyManualCard(), new ScriptedProvider("square")),
    configuredCardProviders: ["manual-card"],
  });
  const available = new Map(
    (await withManual.listProviderAvailability()).map((entry) => [entry.provider, entry.available]),
  );
  assert.equal(available.get("manual-card"), true);
  assert.equal(available.get("square"), false);

  const withoutManual = createAdapter({
    providers: new ProviderRegistry(new ScriptedProvider("square")),
    configuredCardProviders: ["manual-card"],
  });
  const missing = new Map(
    (await withoutManual.listProviderAvailability()).map((entry) => [entry.provider, entry.available]),
  );
  assert.equal(missing.get("manual-card"), false);
});

const ZELLER_TRANSACTION_UUID = "65c4b343-03e6-49ef-a54d-012e3f2c222c";

/** 真的 Zeller 适配器接一台假刷卡机：扣款由测试决定何时结束，查询结果可改。 */
function zellerHarness() {
  const purchases: { options: unknown; resolve: (value: unknown) => void }[] = [];
  const queries: unknown[] = [];
  let queryResult: unknown = [];
  const terminal: ZellerProbeTerminal = {
    initialise: () => Promise.resolve(true) as ZellerProbeOperation,
    setup: () => Promise.resolve(true) as ZellerProbeOperation,
    refund: () => {
      throw new Error("unexpected refund");
    },
    purchase: (options) => {
      let resolve: (value: unknown) => void = () => undefined;
      const promise = new Promise<unknown>((done) => {
        resolve = done;
      });
      purchases.push({ options, resolve });
      return promise as ZellerProbeOperation;
    },
    getTransactions: (options) => {
      queries.push(options);
      return Promise.resolve(queryResult) as ZellerProbeOperation;
    },
  };
  const registry = new ZellerTerminalRegistry();
  registry.register(terminal);
  return {
    zeller: new ZellerPaymentAdapter({ terminals: registry }),
    purchases,
    queries,
    setQuery: (next: unknown) => {
      queryResult = next;
    },
  };
}

function zellerTransaction(reference: string, over: Record<string, unknown> = {}) {
  return {
    type: "PURCHASE",
    amount: 2_500,
    status: "APPROVED",
    responseCode: "00",
    responseText: "APPROVED",
    transactionUuid: ZELLER_TRANSACTION_UUID,
    externalReference: reference,
    approvalCode: "456321",
    panMasked: "1234",
    scheme: "VISA",
    bin: "411111",
    caid: "CAID-1",
    receiptText: "ZELLER RECEIPT",
    timestampLocal: "2026-11-05T11:24:01+10:00",
    ...over,
  };
}

async function nextTick(): Promise<void> {
  await new Promise((done) => setImmediate(done));
}

test("Zeller 分期付款：reference 随 Created 落库，等刷卡机给出结果再返回，上传 ZELLER:{reference}:{transactionUuid}", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "zeller"));
  const h = zellerHarness();
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(h.zeller),
    configuredCardProviders: ["zeller"],
  });

  let settled = false;
  const running = adapter.beginOrRecover(ACTION_ID).then((result) => {
    settled = true;
    return result;
  });
  await nextTick();

  const record = () => store.plans.get(ACTION_ID)!.attempts[0]!;
  const reference = `HBZ-${record().attempt.attemptId.replaceAll("-", "")}`;
  // 发给刷卡机的 reference 就是随 Created 一起落库的那一个；请求在 Submitted 落盘之后才发出。
  assert.deepEqual(store.events.slice(0, 2), ["bind-plan", "attempt:Created->Submitted"]);
  assert.equal(record().attempt.references.txnRef, reference);
  assert.deepEqual(h.purchases.map((purchase) => purchase.options), [
    { amount: 2_500, reference },
  ]);
  // 顾客还在刷卡：不返回，也不把这笔记成结果未知。
  assert.equal(settled, false);
  assert.equal(record().attempt.state, "Submitted");

  h.purchases[0]!.resolve(zellerTransaction(reference));
  const result = await running;

  assert.equal(result.kind, "approved");
  assert.ok(result.kind === "approved" && "payment" in result);
  const payment = (result as { payment: { reference: unknown; cardTransactions: readonly Record<string, unknown>[] } }).payment;
  // 与 WPF 和普通销售同格式：WPF 取消分期时要从这里取原交易号。
  assert.equal(payment.reference, `ZELLER:${reference}:${ZELLER_TRANSACTION_UUID}`);
  assert.equal(payment.cardTransactions[0]?.processor, "Zeller");
  assert.equal(payment.cardTransactions[0]?.txnRef, ZELLER_TRANSACTION_UUID);
  assert.equal(payment.cardTransactions[0]?.amount, 25);
  assert.equal(record().attempt.references.paymentId, ZELLER_TRANSACTION_UUID);
  assert.equal(store.approvedMaterialWrites, 1);

  // 已批准后的恢复不再碰刷卡机。
  await adapter.recoverBlocking(ACTION_ID);
  assert.equal(h.purchases.length, 1);
  assert.equal(h.queries.length, 0);
});

test("Zeller 分期付款：结果不明时保持未知，恢复只按 reference 查询、绝不重新扣款；被拒按未付款收尾", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "zeller"));
  const h = zellerHarness();
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(h.zeller),
    configuredCardProviders: ["zeller"],
  });
  const running = adapter.beginOrRecover(ACTION_ID);
  await nextTick();
  const reference = `HBZ-${store.plans.get(ACTION_ID)!.attempts[0]!.attempt.attemptId.replaceAll("-", "")}`;
  // 断网不代表没扣款：查到 0 笔也只能是结果未知。
  h.purchases[0]!.resolve(Object.assign(new Error(""), { type: "Network Failure" }));
  assert.deepEqual(await running, { kind: "unknown" });
  assert.deepEqual(h.queries, [{ reference }]);

  h.setQuery([zellerTransaction(reference)]);
  const recovered = await adapter.recoverBlocking(ACTION_ID);
  assert.equal(recovered.kind, "approved");
  assert.equal(h.purchases.length, 1);

  const declinedStore = new MemoryAttemptStore(paymentAction("card", "zeller"));
  const declinedHarness = zellerHarness();
  const declining = createAdapter({
    store: declinedStore,
    providers: new ProviderRegistry(declinedHarness.zeller),
    configuredCardProviders: ["zeller"],
  }).beginOrRecover(ACTION_ID);
  await nextTick();
  const declinedReference = `HBZ-${declinedStore.plans.get(ACTION_ID)!.attempts[0]!.attempt.attemptId.replaceAll("-", "")}`;
  declinedHarness.purchases[0]!.resolve(
    zellerTransaction(declinedReference, { status: "DECLINED", responseCode: "05" }),
  );
  assert.deepEqual(await declining, { kind: "declined" });
});

test("可用通道枚举包含 Zeller，且只有被配置并且注册表里真有适配器时才可用", async () => {
  const h = zellerHarness();
  const withZeller = createAdapter({
    providers: new ProviderRegistry(h.zeller, new ScriptedProvider("square")),
    configuredCardProviders: ["zeller"],
  });
  const available = new Map(
    (await withZeller.listProviderAvailability()).map((entry) => [entry.provider, entry.available]),
  );
  assert.equal(available.get("zeller"), true);
  assert.equal(available.get("square"), false);

  const notConfigured = createAdapter({
    providers: new ProviderRegistry(h.zeller, new ScriptedProvider("square")),
    configuredCardProviders: ["square"],
  });
  const other = new Map(
    (await notConfigured.listProviderAvailability()).map((entry) => [entry.provider, entry.available]),
  );
  assert.equal(other.get("zeller"), false);
});

const SQUARE_CHECKOUT_ID = "checkout-installment-1";
const SQUARE_PAYMENT_ID = "payment-installment-1";

/**
 * 真的 Square 适配器接假网络和虚拟时钟。
 *
 * 中文注释：以前分期只用 ScriptedProvider 测 Square，适配器自己的前置校验（环境必填）从没跑到，
 * 「请求根本发不出去」才会一直是绿的。这里必须用真适配器。
 */
function squareHarness(
  steps: readonly (unknown | Error)[],
  options: Readonly<{ hangOnSleep?: boolean }> = {},
) {
  const calls: HbposTransportRequest[] = [];
  const sleeps: number[] = [];
  const clock = { now: Date.parse(NOW) };
  let markSleeping: () => void = () => undefined;
  const sleeping = new Promise<void>((resolve) => {
    markSleeping = resolve;
  });
  const pendingSteps = [...steps];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      calls.push(request);
      if (pendingSteps.length === 0) throw new Error("Unexpected Square request.");
      const step = pendingSteps.shift();
      if (step instanceof Error) throw step;
      return { status: 200, data: { success: true, data: step } as T };
    },
  };
  const square = new SquarePaymentAdapter(
    transport,
    async () => ({
      environment: "Production",
      deviceId: "device:terminal-1",
      locationId: "location-1",
    }),
    "Production",
    {
      nowMs: () => clock.now,
      sleep: async (delayMs) => {
        sleeps.push(delayMs);
        clock.now += delayMs;
        markSleeping();
        if (options.hangOnSleep) await new Promise<never>(() => undefined);
      },
    },
  );
  return { square, calls, sleeps, clock, sleeping };
}

function squareCheckout(status: string, over: Record<string, unknown> = {}) {
  return {
    checkoutId: SQUARE_CHECKOUT_ID,
    environment: "Production",
    status,
    paymentIds: status === "COMPLETED" ? [SQUARE_PAYMENT_ID] : [],
    ...over,
  };
}

function squarePayment(status = "COMPLETED") {
  return {
    paymentId: SQUARE_PAYMENT_ID,
    status,
    approvedMoney: { amount: 2_500, currency: "AUD" },
    cardBrand: "VISA",
    authCode: "456321",
    updatedAt: "2026-07-29T11:02:30+10:00",
  };
}

function squareInstallmentAdapter(
  store: MemoryAttemptStore,
  square: SquarePaymentAdapter,
) {
  return createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });
}

/** 首付动作；金额、付款号与续付夹具一致，便于同一组网络脚本复用。 */
function squareDownPaymentAction(): PersistedInstallmentAction {
  const repayment = paymentAction("card", "square");
  return Object.freeze({
    ...repayment,
    action: Object.freeze({ ...repayment.action, kind: "create" as const }),
    command: Object.freeze({
      kind: "create" as const,
      installmentGuid: INSTALLMENT_GUID,
      deviceCode: DEVICE_CODE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      cardProvider: "square" as const,
      createdAtIso: NOW,
      totalCents: 10_000,
      downPaymentCents: 2_500,
      lines: Object.freeze([]),
      customerName: "Customer",
      customerPhone: "0400000000",
      note: null,
      cartFingerprint: "{}",
      draftRevision: 1,
    }),
  });
}

test("Square 分期首付（真适配器）：和续付一样写入环境、发出请求并等到批准", async () => {
  const store = new MemoryAttemptStore(squareDownPaymentAction());
  const h = squareHarness([
    squareCheckout("PENDING"),
    squareCheckout("COMPLETED"),
    squarePayment(),
  ]);

  const result = await squareInstallmentAdapter(store, h.square).beginOrRecover(ACTION_ID);

  assert.equal(result.kind, "approved");
  assert.equal(
    store.plans.get(ACTION_ID)!.attempts[0]!.attempt.providerEnvironment,
    "Production",
  );
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
});

test("Square 分期续付（真适配器）：环境随 Created 落库，请求真的发出，等顾客刷完卡再返回", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const h = squareHarness([
    squareCheckout("PENDING"),
    squareCheckout("IN_PROGRESS"),
    squareCheckout("COMPLETED"),
    squarePayment(),
  ]);
  const adapter = squareInstallmentAdapter(store, h.square);

  const result = await adapter.beginOrRecover(ACTION_ID);

  const attempt = store.plans.get(ACTION_ID)!.attempts[0]!.attempt;
  assert.equal(attempt.providerEnvironment, "Production");
  assert.equal(result.kind, "approved");
  assert.deepEqual(
    h.calls.map((call) => `${call.method} ${call.url}`),
    [
      "POST /api/v1/square/checkouts",
      `GET /api/v1/square/checkouts/${SQUARE_CHECKOUT_ID}`,
      `GET /api/v1/square/checkouts/${SQUARE_CHECKOUT_ID}`,
      `GET /api/v1/square/payments/${SQUARE_PAYMENT_ID}`,
    ],
  );
  const request = h.calls[0]!.data as Readonly<{
    environment: string;
    idempotencyKey: string;
    amountMoney: unknown;
  }>;
  assert.equal(request.environment, "Production");
  assert.equal(request.idempotencyKey, attempt.idempotencyKey);
  assert.deepEqual(request.amountMoney, { amount: 2_500, currency: "AUD" });
  assert.deepEqual(h.sleeps, [2_000, 2_000]);
  // 先落 Pending（带 checkoutId）再等结果，等待期间不落「结果未知」。
  assert.deepEqual(store.events, [
    "bind-plan",
    "attempt:Created->Submitted",
    "attempt:Submitted->Pending",
    "attempt:Pending->Approved",
  ]);
  assert.equal(attempt.references.checkoutId, SQUARE_CHECKOUT_ID);
  assert.equal(attempt.references.paymentId, SQUARE_PAYMENT_ID);

  // 已批准后的恢复不再请求 Square。
  await adapter.recoverBlocking(ACTION_ID);
  assert.equal(h.calls.length, 4);
});

/** 直连引用号要求设备号里含门店号（服务端按它核对归属），所以用真实格式的设备号。 */
const SQUARE_DIRECT_DEVICE = { storeCode: "1042", deviceCode: "POS_1042_0047" };

/** 真的直连网关 + 真的 Square 适配器，只有网络是假的。 */
async function squareDirectHarness(input: Readonly<{
  enabled: boolean;
  square: FakeSquare["handler"];
  api?: FakePosApi["handler"];
}>) {
  const clock = new VirtualClock();
  const device = SQUARE_DIRECT_DEVICE;
  const credentials = new SquareDirectCredentialStore(new MemorySecureStore(), device, clock.now);
  await credentials.save("Production", "test-square-token-value", clock.nowMs + 8 * 3_600_000);
  const state = new MemoryState();
  state.settings = { enabled: input.enabled, serverState: "enabled", serverCheckedAtIso: null };
  const square = new FakeSquare(input.square);
  const api = new FakePosApi(input.api ?? (() => ({})));
  const gateway = new SquareDirectGateway({
    api,
    http: square.client,
    credentials,
    state,
    device,
    nowMs: clock.now,
    sleep: clock.sleep,
    random: () => 0.5,
    report: () => undefined,
  });
  await gateway.initialize();
  const adapter = new SquarePaymentAdapter(
    gateway.wrap(api),
    async () => ({
      environment: "Production",
      deviceId: "device:terminal-1",
      locationId: "location-1",
    }),
    "Production",
    {
      nowMs: clock.now,
      sleep: async () => undefined,
      referenceForNewAttempt: (attemptId) => gateway.referenceForNewAttempt(attemptId),
    },
  );
  return { adapter, api, square, state, gateway };
}

const directCheckout = (status: string) => ({
  status: 200,
  body: {
    checkout: {
      id: SQUARE_CHECKOUT_ID,
      status,
      payment_ids: status === "COMPLETED" ? [SQUARE_PAYMENT_ID] : [],
      amount_money: { amount: 2_500, currency: "AUD" },
    },
  },
});
const directPayment = {
  status: 200,
  body: {
    payment: {
      id: SQUARE_PAYMENT_ID,
      status: "COMPLETED",
      approved_money: { amount: 2_500, currency: "AUD" },
      total_money: { amount: 2_500, currency: "AUD" },
      card_details: { auth_result_code: "456321", card: { card_brand: "VISA" } },
      updated_at: "2026-07-29T01:02:30Z",
    },
  },
};

test("Square 直连打开：分期首付和续付都直接向 Square 收款，引用号带设备号并随 Created 冻结", async () => {
  for (const action of [squareDownPaymentAction(), paymentAction("card", "square")]) {
    const store = new MemoryAttemptStore(action);
    let polls = 0;
    const h = await squareDirectHarness({
      enabled: true,
      square: (request) =>
        request.url.includes("/payments/")
          ? directPayment
          : directCheckout(request.method === "GET" && (polls += 1) > 1 ? "COMPLETED" : "PENDING"),
    });

    const result = await squareInstallmentAdapter(store, h.adapter).beginOrRecover(ACTION_ID);
    await settleMicrotasks();

    assert.equal(result.kind, "approved");
    const attempt = store.plans.get(ACTION_ID)!.attempts[0]!.attempt;
    const reference = h.gateway.referenceForNewAttempt(attempt.attemptId);
    assert.ok(reference?.startsWith("POS_1042_0047-"));
    assert.equal(attempt.references.txnRef, reference);
    const created = JSON.parse(h.square.calls[0]!.request.body!) as Readonly<{
      idempotency_key: string;
      checkout: Readonly<{ reference_id: string; note: string }>;
    }>;
    assert.equal(created.idempotency_key, attempt.idempotencyKey);
    assert.equal(created.checkout.reference_id, reference);
    // 备注里既有本机引用号，也有分期单号，对账时两边都能查。
    assert.ok(created.checkout.note.includes(reference!));
    assert.ok(created.checkout.note.includes(INSTALLMENT_GUID));
    // 收款全程没有经过 POS API，只在后台登记归属。
    assert.ok(!h.api.lines().includes("POST /api/v1/square/checkouts"));
    assert.equal(
      h.api.lines()[0],
      `POST /api/v1/square/checkouts/${SQUARE_CHECKOUT_ID}/origin`,
    );
    // 引用号只是发给 Square 的，上报的刷卡凭据仍以 Square 付款号为准。
    assert.ok(result.kind === "approved" && "payment" in result);
    assert.equal(result.payment.cardTransactions?.[0]?.txnRef, SQUARE_PAYMENT_ID);
  }
});

test("Square 直连创建没有回音：先用原请求问 POS API，都没结果才记未知；恢复时开关已关，内容也不变", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  let offline = true;
  const h = await squareDirectHarness({
    enabled: true,
    square: () => Promise.reject(new Error("Network request failed")),
    api: (request) => {
      if (offline) throw offlineError();
      return request.url.includes("/payments/") ? squarePayment() : squareCheckout("COMPLETED");
    },
  });
  const adapter = squareInstallmentAdapter(store, h.adapter);

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  await h.gateway.setEnabled(false);
  offline = false;
  assert.equal((await adapter.recoverBlocking(ACTION_ID)).kind, "approved");

  const creates = h.api.calls.filter((call) => call.url === "/api/v1/square/checkouts");
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[0]!.data, creates[1]!.data);
  assert.match((creates[1]!.data as { referenceId: string }).referenceId, /^POS_1042_0047-/u);
});

test("没开直连时分期照旧发分期单号；之后打开开关，恢复旧付款也不换引用号", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  let offline = true;
  const h = await squareDirectHarness({
    enabled: false,
    square: () => Promise.reject(new Error("不该请求 Square")),
    api: (request) => {
      if (offline) throw offlineError();
      return request.url.includes("/payments/") ? squarePayment() : squareCheckout("COMPLETED");
    },
  });
  const adapter = squareInstallmentAdapter(store, h.adapter);

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  assert.equal(store.plans.get(ACTION_ID)!.attempts[0]!.attempt.references.txnRef, null);
  h.state.settings = { ...h.state.settings, enabled: true };
  await h.gateway.initialize();
  offline = false;
  assert.equal((await adapter.recoverBlocking(ACTION_ID)).kind, "approved");

  const creates = h.api.calls.filter((call) => call.url === "/api/v1/square/checkouts");
  assert.equal(creates.length, 2);
  for (const call of creates) {
    assert.equal((call.data as { referenceId: string }).referenceId, INSTALLMENT_GUID);
  }
  assert.ok(h.square.calls.every(({ request }) => request.method === "GET"));
});

test("Square 分期付款：顾客在终端上取消就按未付款收尾，不进入需要恢复", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const h = squareHarness([
    squareCheckout("PENDING"),
    squareCheckout("CANCELED", { cancelReason: "BUYER_CANCELED" }),
  ]);

  assert.deepEqual(
    await squareInstallmentAdapter(store, h.square).beginOrRecover(ACTION_ID),
    { kind: "declined" },
  );
  assert.equal(
    store.plans.get(ACTION_ID)!.attempts[0]!.attempt.state,
    "Cancelled",
  );
});

test("Square 分期付款：90 秒没刷卡就停下并保留 checkoutId，恢复只查原结账，绝不重新创建", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const h = squareHarness([
    ...Array.from({ length: 46 }, () => squareCheckout("PENDING")),
    squareCheckout("COMPLETED"),
    squarePayment(),
  ]);
  const adapter = squareInstallmentAdapter(store, h.square);

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  const attempt = () => store.plans.get(ACTION_ID)!.attempts[0]!.attempt;
  // 落成 Pending（不是 Unknown）：收银员还能点恢复，也还能向 Square 发取消。
  assert.equal(attempt().state, "Pending");
  assert.equal(attempt().references.checkoutId, SQUARE_CHECKOUT_ID);
  assert.equal(h.clock.now - Date.parse(NOW), 90_000);

  const recovered = await adapter.recoverBlocking(ACTION_ID);
  assert.equal(recovered.kind, "approved");
  assert.equal(h.calls.filter((call) => call.method === "POST").length, 1);
});

test("Square 分期付款：等刷卡期间 App 被杀，重启后按已落库的 checkoutId 查询或取消，不重新创建", async () => {
  for (const ending of ["recover", "cancel"] as const) {
    const store = new MemoryAttemptStore(paymentAction("card", "square"));
    const killed = squareHarness([squareCheckout("PENDING")], { hangOnSleep: true });
    // 第一次运行停在等待里，永远不返回，相当于进程被杀。
    void squareInstallmentAdapter(store, killed.square).beginOrRecover(ACTION_ID);
    await killed.sleeping;
    const attempt = () => store.plans.get(ACTION_ID)!.attempts[0]!.attempt;
    assert.equal(attempt().state, "Pending");
    assert.equal(attempt().references.checkoutId, SQUARE_CHECKOUT_ID);

    const restarted = squareHarness(
      ending === "recover"
        ? [squareCheckout("COMPLETED"), squarePayment()]
        : [squareCheckout("CANCELED", { cancelReason: "SELLER_CANCELED" })],
    );
    const adapter = squareInstallmentAdapter(store, restarted.square);
    if (ending === "recover") {
      assert.equal((await adapter.recoverBlocking(ACTION_ID)).kind, "approved");
      assert.equal(restarted.calls[0]?.method, "GET");
    } else {
      assert.deepEqual(await adapter.cancelCardRepayment(ACTION_ID), { kind: "declined" });
      assert.equal(
        restarted.calls[0]?.url,
        `/api/v1/square/checkouts/${SQUARE_CHECKOUT_ID}/cancel`,
      );
    }
    assert.ok(restarted.calls.every((call) => call.url !== "/api/v1/square/checkouts"));
    assert.deepEqual(restarted.sleeps, []);
  }
});

test("Square 分期付款：创建请求没有回音时记为结果未知，恢复用同一个幂等键重发，不会建第二笔", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const h = squareHarness([
    new Error("socket closed"),
    squareCheckout("COMPLETED"),
    squarePayment(),
  ]);
  const adapter = squareInstallmentAdapter(store, h.square);

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  assert.equal(
    store.plans.get(ACTION_ID)!.attempts[0]!.attempt.state,
    "Unknown",
  );
  assert.equal((await adapter.recoverBlocking(ACTION_ID)).kind, "approved");

  const keys = h.calls
    .filter((call) => call.method === "POST")
    .map((call) => (call.data as Readonly<{ idempotencyKey: string }>).idempotencyKey);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test("Square 适配器没有给出环境时，分期在落库和请求之前就失败关闭", async () => {
  const store = new MemoryAttemptStore(paymentAction("card", "square"));
  const broken = new ScriptedProvider("square");
  Object.defineProperty(broken, "environment", { value: undefined });
  await assert.rejects(
    createAdapter({
      store,
      providers: new ProviderRegistry(broken),
      configuredCardProviders: ["square"],
    }).beginOrRecover(ACTION_ID),
    (error: unknown) =>
      error instanceof InstallmentPaymentAdapterError &&
      error.code === "INSTALLMENT_PROVIDER_UNAVAILABLE",
  );
  assert.equal(store.plans.size, 0);
  assert.equal(broken.calls.length, 0);
});

test("Linkly Pending/Unknown 只恢复同一 attempt，Approved 前不创建第二套身份", async () => {
  const store = new MemoryAttemptStore(paymentAction("card"));
  const linkly = new ScriptedProvider("linkly-cloud");
  linkly.submitResults.push(
    providerResult("Pending", {
      sessionId: "SESSION-PROTECTED",
      txnRef: "TXN-linkly-cloud-purchase",
    }),
  );
  linkly.recoverResults.push(
    approvedCardResult(
      "linkly-cloud",
      {
        sessionId: "SESSION-PROTECTED",
        txnRef: "TXN-linkly-cloud-purchase",
        rfn: "RFN-PROTECTED",
      },
      cardEvidence("linkly-cloud", "purchase", 2_500),
    ),
  );
  const ids = new StableIds();
  const adapter = createAdapter({
    store,
    ids,
    providers: new ProviderRegistry(linkly),
    configuredCardProviders: ["linkly-cloud"],
  });

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  const attemptId =
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.attemptId;
  assert.ok(attemptId);
  assert.equal(
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.state,
    "Pending",
  );

  const recovered = await adapter.recoverBlocking(ACTION_ID);
  assert.equal(recovered.kind, "approved");
  assert.equal(linkly.calls[1]?.kind, "recover");
  assert.equal(linkly.calls[1]?.attempt.attemptId, attemptId);
  assert.equal(ids.calls, 3);
});

test("券码和 reservation token 只由受保护材料 Port 解析，公开 attempt 仅持有 opaque handle", async () => {
  const store = new MemoryAttemptStore(paymentAction("voucher"));
  const voucher = new ScriptedProvider("voucher");
  voucher.submitResults.push(
    providerResult("Approved", {
      voucherReservationToken: "vpr_opaque_handle",
    }),
  );
  const voucherMaterials = new FakeVoucherMaterials();
  voucherMaterials.approved = {
    reference: "VOUCHER-SECRET",
    reservationToken: "TOKEN-SECRET",
  };
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(voucher),
    voucherMaterials,
  });

  const result = await adapter.beginOrRecover(ACTION_ID);

  assert.equal(voucherMaterials.prepareCalls.length, 1);
  assert.equal(voucherMaterials.resolveCalls.length, 1);
  assert.equal(
    JSON.stringify(store.plans.get(ACTION_ID)).includes("VOUCHER-SECRET"),
    false,
  );
  assert.equal(
    JSON.stringify(store.plans.get(ACTION_ID)).includes("TOKEN-SECRET"),
    false,
  );
  assert.equal(store.protectedMaterialJson.includes("VOUCHER-SECRET"), true);
  assert.deepEqual(result, {
    kind: "approved",
    payment: {
      paymentGuid: PAYMENT_GUID,
      method: "voucher",
      amountCents: 2_500,
      reference: "VOUCHER-SECRET",
      reservationToken: "TOKEN-SECRET",
      cardTransactions: [],
      idempotencyKey: ACTION_ID,
    },
  });
});

test("取消按 paymentGuid 精确绑定现金/Square/券原付款，先完成 provider 退款再批准现金退款", async () => {
  const store = new MemoryAttemptStore(cancelAction());
  const provenance = new FakeProvenance(
    provenanceSnapshot([
      originalTender("cash", 500, "01"),
      originalTender("card", 1_200, "02", "square"),
      originalTender("voucher", 800, "03", "voucher"),
    ]),
  );
  const square = new ScriptedProvider("square");
  // Square 直连打开也一样：引用号只给新收款，退款的引用由原付款凭据决定。
  Object.assign(square, { requestReferenceForNewAttempt: () => "POS_1042_0047-REF" });
  square.refundResults.push(
    approvedCardResult(
      "square",
      {
        paymentId: "ORIGINAL-SQUARE-PAYMENT",
      },
      cardEvidence("square", "refund", 1_200),
    ),
  );
  const voucher = new ScriptedProvider("voucher");
  voucher.refundResults.push(
    providerResult("Approved", {
      voucherReservationToken: "vpr_refund_handle",
    }),
  );
  const voucherMaterials = new FakeVoucherMaterials();
  voucherMaterials.approved = {
    reference: "REFUND-VOUCHER-SECRET",
    reservationToken: null,
  };
  const adapter = createAdapter({
    store,
    provenance,
    providers: new ProviderRegistry(square, voucher),
    voucherMaterials,
  });

  const result = await adapter.beginOrRecover(ACTION_ID);

  assert.equal(result.kind, "approved");
  if (result.kind !== "approved" || !("refunds" in result)) {
    assert.fail("Expected approved refunds.");
  }
  assert.equal(result.refunds.length, 3);
  assert.deepEqual(
    result.refunds.map((entry) => ({
      method: entry.refund.method,
      sourcePaymentGuid: entry.sourcePaymentGuid,
      evidenceId: entry.originalTenderEvidenceId,
      idempotencyKey: entry.refund.idempotencyKey,
    })),
    [
      {
        method: "cash",
        sourcePaymentGuid: sourcePaymentGuid("01"),
        evidenceId: "evidence-01",
        idempotencyKey: `${ACTION_ID}:refund:${sourcePaymentGuid("01")}`,
      },
      {
        method: "card",
        sourcePaymentGuid: sourcePaymentGuid("02"),
        evidenceId: "evidence-02",
        idempotencyKey: `${ACTION_ID}:refund:${sourcePaymentGuid("02")}`,
      },
      {
        method: "voucher",
        sourcePaymentGuid: sourcePaymentGuid("03"),
        evidenceId: "evidence-03",
        idempotencyKey: `${ACTION_ID}:refund:${sourcePaymentGuid("03")}`,
      },
    ],
  );
  assert.equal(square.calls[0]?.attempt.operation, "refund");
  assert.equal(square.calls[0]?.attempt.amount.cents, -1_200);
  assert.equal(
    square.calls[0]?.attempt.references.paymentId,
    "ORIGINAL-SQUARE-PAYMENT",
  );
  assert.equal(square.calls[0]?.attempt.references.txnRef, null);
  assert.equal(voucher.calls[0]?.attempt.operation, "refund");
  // 中文注释：服务端按 VOUCHER_REFUND:{券码} 核验新签发退款券；裸券码会被拒绝。
  assert.equal(
    result.refunds[2]?.refund.reference,
    "VOUCHER_REFUND:REFUND-VOUCHER-SECRET",
  );
  assert.equal(provenance.resolveInputs[0]?.refundMode, "original-route");
  assert.equal(store.cashApprovalCalls, 1);
  assert.equal(store.events.at(-1), "approve-cash");
});

test("退代金券模式：现金、刷卡、代金券原付款各签发一张同额退款券，不调卡 provider、不注入卡引用、不批准现金", async () => {
  const store = new MemoryAttemptStore(cancelAction("voucher"));
  const provenance = new FakeProvenance(
    provenanceSnapshot([
      originalTender("cash", 500, "01"),
      originalTender("card", 1_200, "02", "square"),
      originalTender("voucher", 800, "03", "voucher"),
    ]),
  );
  const square = new ScriptedProvider("square");
  const voucher = new ScriptedProvider("voucher");
  for (let index = 0; index < 3; index += 1) {
    voucher.refundResults.push(
      providerResult("Approved", {
        voucherReservationToken: `vpr_refund_handle_${index}`,
      }),
    );
  }
  const voucherMaterials = new FakeVoucherMaterials();
  voucherMaterials.approved = {
    reference: "RV-0001",
    reservationToken: null,
  };
  const adapter = createAdapter({
    store,
    provenance,
    providers: new ProviderRegistry(square, voucher),
    voucherMaterials,
  });

  const result = await adapter.beginOrRecover(ACTION_ID);

  assert.equal(result.kind, "approved");
  if (result.kind !== "approved" || !("refunds" in result)) {
    assert.fail("Expected approved refunds.");
  }
  assert.deepEqual(
    result.refunds.map((entry) => ({
      method: entry.refund.method,
      amountCents: entry.refund.amountCents,
      reference: entry.refund.reference,
      cardTransactions: entry.refund.cardTransactions.length,
      sourcePaymentGuid: entry.sourcePaymentGuid,
      idempotencyKey: entry.refund.idempotencyKey,
    })),
    ["01", "02", "03"].map((suffix, index) => ({
      method: "voucher",
      amountCents: [500, 1_200, 800][index],
      reference: "VOUCHER_REFUND:RV-0001",
      cardTransactions: 0,
      sourcePaymentGuid: sourcePaymentGuid(suffix),
      idempotencyKey: `${ACTION_ID}:refund:${sourcePaymentGuid(suffix)}`,
    })),
  );
  assert.equal(provenance.resolveInputs[0]?.refundMode, "voucher");
  assert.equal(provenance.seedCalls.length, 0);
  assert.equal(square.calls.length, 0);
  assert.deepEqual(
    voucher.calls.map((call) => [call.kind, call.attempt.amount.cents]),
    [
      ["refund", -500],
      ["refund", -1_200],
      ["refund", -800],
    ],
  );
  assert.equal(store.cashApprovalCalls, 0);
  const plan = store.plans.get(ACTION_ID);
  assert.equal(plan?.cashSettlements.length, 0);
  assert.ok(plan?.attempts.every((record) => record.attempt.provider === "voucher"));
});

test("两笔 Linkly 退款在首笔耐久 Approved 后先 ACK，释放终端 guard 再执行第二笔", async () => {
  const acknowledged = new Set<string>();
  const linkly = new GuardedLinklyRefundProvider(acknowledged);
  linkly.refundResults.push(
    approvedCardResult("linkly-cloud", { rfn: "ORIGINAL-LINKLY-RFN" }, cardEvidence("linkly-cloud", "refund", 1_200)),
    approvedCardResult("linkly-cloud", { rfn: "ORIGINAL-LINKLY-RFN" }, cardEvidence("linkly-cloud", "refund", 800)),
  );
  const acknowledgements = {
    async acknowledge(attemptId: string) {
      acknowledged.add(attemptId);
      return {
        attempt: acknowledgementAttempt(attemptId),
        acknowledged: true,
        pending: false,
        errorCode: null,
      };
    },
  } satisfies PaymentAcknowledgementRuntimePort;
  const adapter = createAdapter({
    store: new MemoryAttemptStore(cancelAction()),
    provenance: new FakeProvenance(provenanceSnapshot([
      originalTender("card", 1_200, "01", "linkly-cloud"),
      originalTender("card", 800, "02", "linkly-cloud"),
    ])),
    providers: new ProviderRegistry(linkly),
    acknowledgements,
  });

  const result = await adapter.beginOrRecover(ACTION_ID);

  assert.equal(result.kind, "approved");
  assert.equal(linkly.calls.filter((call) => call.kind === "refund").length, 2);
  assert.equal(linkly.secondRefundStartedAfterFirstAcknowledgement, true);
  assert.equal(acknowledged.size, 2);
});

test("首笔退款 ACK 失败时不发第二笔；恢复只 ACK 原 Approved 后继续", async () => {
  const acknowledged = new Set<string>();
  const linkly = new GuardedLinklyRefundProvider(acknowledged);
  linkly.refundResults.push(
    approvedCardResult("linkly-cloud", { rfn: "ORIGINAL-LINKLY-RFN" }, cardEvidence("linkly-cloud", "refund", 1_200)),
    approvedCardResult("linkly-cloud", { rfn: "ORIGINAL-LINKLY-RFN" }, cardEvidence("linkly-cloud", "refund", 800)),
  );
  let failFirstAcknowledgement = true;
  const acknowledgements = {
    async acknowledge(attemptId: string) {
      if (failFirstAcknowledgement) {
        failFirstAcknowledgement = false;
        return { attempt: acknowledgementAttempt(attemptId), acknowledged: false, pending: true, errorCode: "LINKLY_ACKNOWLEDGEMENT_PENDING" };
      }
      acknowledged.add(attemptId);
      return { attempt: acknowledgementAttempt(attemptId), acknowledged: true, pending: false, errorCode: null };
    },
  } satisfies PaymentAcknowledgementRuntimePort;
  const adapter = createAdapter({
    store: new MemoryAttemptStore(cancelAction()),
    provenance: new FakeProvenance(provenanceSnapshot([
      originalTender("card", 1_200, "01", "linkly-cloud"),
      originalTender("card", 800, "02", "linkly-cloud"),
    ])),
    providers: new ProviderRegistry(linkly), acknowledgements,
  });

  await assert.rejects(() => adapter.beginOrRecover(ACTION_ID), InstallmentPaymentAdapterError);
  assert.equal(linkly.calls.filter((call) => call.kind === "refund").length, 1);
  const recovered = await adapter.recoverBlocking(ACTION_ID);
  assert.equal(recovered.kind, "approved");
  assert.equal(linkly.calls.filter((call) => call.kind === "refund").length, 2);
  assert.equal(linkly.secondRefundStartedAfterFirstAcknowledgement, true);
});

test("远程 provenance 必须完整、同 scope、paymentGuid 唯一且金额按全部已记录付款闭合", async () => {
  const invalidSnapshots: InstallmentRefundProvenanceSnapshot[] = [
    {
      ...provenanceSnapshot([originalTender("cash", 500, "01")]),
      complete: false,
    },
    {
      ...provenanceSnapshot([originalTender("cash", 500, "01")]),
      storeCode: "OTHER-STORE",
    },
    provenanceSnapshot([
      originalTender("cash", 500, "01"),
      originalTender("voucher", 800, "01", "voucher"),
    ]),
    {
      ...provenanceSnapshot([originalTender("cash", 500, "01")]),
      paidAmountCents: 501,
    },
  ];

  for (const snapshot of invalidSnapshots) {
    const store = new MemoryAttemptStore(cancelAction());
    const provider = new ScriptedProvider("voucher");
    const adapter = createAdapter({
      store,
      provenance: new FakeProvenance(snapshot),
      providers: new ProviderRegistry(provider),
    });
    await assert.rejects(
      () => adapter.beginOrRecover(ACTION_ID),
      (error) =>
        error instanceof InstallmentPaymentAdapterError &&
        error.code === "INSTALLMENT_REFUND_PROVENANCE_INVALID" &&
        // 建计划失败发生在任何 provider 调用与计划落库之前：运行时据此可以安全释放中央占用，
        // 不必把 action 留成永久 Unknown。
        error.providerUntouched === true,
    );
    assert.equal(store.plans.size, 0);
    assert.equal(provider.calls.length, 0);
  }
});

test("部分 provider 已退款后另一笔 Declined 必须保持 Unknown，禁止释放 action 或提前现金退款", async () => {
  const store = new MemoryAttemptStore(cancelAction());
  const provenance = new FakeProvenance(
    provenanceSnapshot([
      originalTender("card", 1_000, "01", "square"),
      originalTender("voucher", 500, "02", "voucher"),
      originalTender("cash", 300, "03"),
    ]),
  );
  const square = new ScriptedProvider("square");
  square.refundResults.push(
    approvedCardResult(
      "square",
      { paymentId: "ORIGINAL-SQUARE-PAYMENT" },
      cardEvidence("square", "refund", 1_000),
    ),
  );
  const voucher = new ScriptedProvider("voucher");
  voucher.refundResults.push(providerResult("Declined"));
  const adapter = createAdapter({
    store,
    provenance,
    providers: new ProviderRegistry(square, voucher),
  });

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  assert.equal(store.cashApprovalCalls, 0);
  assert.equal(
    store.plans
      .get(ACTION_ID)
      ?.attempts.some((record) => record.attempt.state === "Approved"),
    true,
  );
});

test("取消退款的首笔 provider 退款被通道拒绝（此前没有任何一笔批准）：返回 allRefundsDeclined，运行时才能释放 action", async () => {
  // 运行时只认 allRefundsDeclined === true 才结案为 Declined；缺这个字段，任何一次退款被拒
  // 都会被当成「不能证明此前没有批准过」而永久 Unknown，取消流程再也走不出去。
  const store = new MemoryAttemptStore(cancelAction());
  const provenance = new FakeProvenance(
    provenanceSnapshot([
      originalTender("card", 1_000, "01", "square"),
      originalTender("voucher", 500, "02", "voucher"),
      originalTender("cash", 300, "03"),
    ]),
  );
  const square = new ScriptedProvider("square");
  square.refundResults.push(providerResult("Declined"));
  const voucher = new ScriptedProvider("voucher");
  const adapter = createAdapter({
    store,
    provenance,
    providers: new ProviderRegistry(square, voucher),
  });

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), {
    kind: "declined",
    allRefundsDeclined: true,
  });
  // 被拒之后既不能继续发下一笔，也不能提前批准现金退款。
  assert.equal(voucher.calls.length, 0);
  assert.equal(store.cashApprovalCalls, 0);
  assert.equal(
    store.plans
      .get(ACTION_ID)
      ?.attempts.some((record) => record.attempt.state === "Approved"),
    false,
  );
});

test("provider 传输异常先耐久 Unknown；恢复只调用同一 attempt 的 recover", async () => {
  const store = new MemoryAttemptStore(paymentAction("card"));
  const square = new ScriptedProvider("square");
  square.submitErrors.push(new Error("network secret must not escape"));
  square.recoverResults.push(
    approvedCardResult(
      "square",
      { paymentId: "payment-protected" },
      cardEvidence("square", "purchase", 2_500),
    ),
  );
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  const attemptId =
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.attemptId;
  assert.equal(
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.state,
    "Unknown",
  );

  assert.equal((await adapter.recoverBlocking(ACTION_ID)).kind, "approved");
  assert.equal(square.calls[1]?.kind, "recover");
  assert.equal(square.calls[1]?.attempt.attemptId, attemptId);
});

test("卡批准缺少受保护证据或 provider reference 冲突时保持 Unknown", async () => {
  for (const result of [
    providerResult("Approved", { paymentId: "PAYMENT-1" }),
    approvedCardResult(
      "square",
      { paymentId: "PAYMENT-1" },
      cardEvidence("square", "purchase", 2_500),
    ),
  ]) {
    const store = new MemoryAttemptStore(paymentAction("card"));
    if (result.protectedSyncEvidence) {
      const prebound = createAttemptRecord(
        paymentAction("card"),
        "square",
        "attempt-prebound",
      );
      prebound.attempt = {
        ...prebound.attempt,
        references: {
          ...prebound.attempt.references,
          paymentId: "PAYMENT-OTHER",
        },
      };
      store.plans.set(ACTION_ID, {
        actionId: ACTION_ID,
        attempts: [prebound],
        cashSettlements: [],
      });
    }
    const square = new ScriptedProvider("square");
    square.submitResults.push(result);
    square.recoverResults.push(result);
    const adapter = createAdapter({
      store,
      providers: new ProviderRegistry(square),
      configuredCardProviders: ["square"],
    });

    assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), {
      kind: "unknown",
    });
  }
});

test("非法 provider 回单不进入受保护材料或错误文本，并耐久降级为 Unknown", async () => {
  const store = new MemoryAttemptStore(paymentAction("card"));
  const square = new ScriptedProvider("square");
  square.submitResults.push({
    ...approvedCardResult(
      "square",
      { paymentId: "PAYMENT-1" },
      cardEvidence("square", "purchase", 2_500),
    ),
    receiptText: "SECRET\u0000RECEIPT",
  });
  const adapter = createAdapter({
    store,
    providers: new ProviderRegistry(square),
    configuredCardProviders: ["square"],
  });

  assert.deepEqual(await adapter.beginOrRecover(ACTION_ID), { kind: "unknown" });
  assert.equal(
    store.plans.get(ACTION_ID)?.attempts[0]?.attempt.state,
    "Unknown",
  );
  assert.equal(store.protectedMaterialJson.includes("SECRET"), false);
  assert.equal(
    JSON.stringify(store.plans.get(ACTION_ID)).includes("SECRET"),
    false,
  );
});

function createAdapter(
  overrides: Readonly<{
    store?: MemoryAttemptStore;
    ids?: StableIds;
    providers?: ProviderRegistry;
    configuredCardProviders?: readonly ("square" | "linkly-cloud" | "manual-card" | "zeller")[];
    provenance?: FakeProvenance;
    voucherMaterials?: FakeVoucherMaterials;
    acknowledgements?: PaymentAcknowledgementRuntimePort | null;
  }> = {},
): ProductionInstallmentPaymentAdapter {
  const ids = overrides.ids ?? new StableIds();
  return new ProductionInstallmentPaymentAdapter({
    store:
      overrides.store ??
      new MemoryAttemptStore(paymentAction("cash")),
    providers: overrides.providers ?? new ProviderRegistry(),
    cardProviderSelection: {
      loadEnabledProviders: async () =>
        overrides.configuredCardProviders ?? ["square"],
    },
    provenance:
      overrides.provenance ??
      new FakeProvenance(provenanceSnapshot([originalTender("cash", 1, "01")])),
    voucherMaterials:
      overrides.voucherMaterials ?? new FakeVoucherMaterials(),
    ...(overrides.acknowledgements !== undefined
      ? { acknowledgements: overrides.acknowledgements }
      : {}),
    createId: ids.create,
    nowIso: () => NOW,
  });
}

class MemoryAttemptStore implements InstallmentProviderAttemptStorePort {
  public readonly plans = new Map<string, MutablePlan>();
  public readonly approvedMaterials = new Map<
    string,
    InstallmentApprovedPaymentMaterial
  >();
  public readonly events: string[] = [];
  public originalTenderWrites = 0;
  public approvedMaterialWrites = 0;
  public cashApprovalCalls = 0;
  public protectedMaterialJson = "";

  public constructor(public action: PersistedInstallmentAction) {}

  public async loadAction(actionId: string): Promise<PersistedInstallmentAction | null> {
    return this.action.action.actionId === actionId ? this.action : null;
  }

  public async loadPlan(actionId: string): Promise<InstallmentProviderAttemptPlan | null> {
    return this.plans.get(actionId) ?? null;
  }

  public async bindPlanOrGet(
    candidate: InstallmentProviderAttemptPlan,
  ): Promise<InstallmentProviderAttemptPlan> {
    const existing = this.plans.get(candidate.actionId);
    if (existing) return existing;
    this.events.push("bind-plan");
    const mutable: MutablePlan = {
      actionId: candidate.actionId,
      attempts: candidate.attempts.map((record) => ({
        ...record,
        attempt: { ...record.attempt, references: { ...record.attempt.references } },
      })),
      cashSettlements: candidate.cashSettlements.map((entry) => ({ ...entry })),
    };
    this.plans.set(candidate.actionId, mutable);
    return mutable;
  }

  public async compareAndUpdateAttempt(input: Readonly<{
    expected: InstallmentProviderAttemptRecord;
    nextAttempt: PaymentAttempt;
    approvedMaterial?: InstallmentApprovedPaymentMaterial;
  }>): Promise<boolean> {
    const plan = this.plans.get(input.expected.actionId);
    const current = plan?.attempts.find(
      (record) => record.attempt.attemptId === input.expected.attempt.attemptId,
    );
    if (
      !current ||
      current.attempt.state !== input.expected.attempt.state ||
      JSON.stringify(current.attempt.references) !==
        JSON.stringify(input.expected.attempt.references)
    ) {
      return false;
    }
    this.events.push(
      `attempt:${current.attempt.state}->${input.nextAttempt.state}`,
    );
    current.attempt = {
      ...input.nextAttempt,
      references: { ...input.nextAttempt.references },
    };
    if (input.approvedMaterial) {
      this.approvedMaterials.set(
        current.attempt.attemptId,
        input.approvedMaterial,
      );
      this.protectedMaterialJson = JSON.stringify(input.approvedMaterial);
      this.approvedMaterialWrites += 1;
      if (current.attempt.operation === "purchase") {
        this.originalTenderWrites += 1;
      }
    }
    return true;
  }

  public async loadApprovedMaterial(
    attemptId: string,
  ): Promise<InstallmentApprovedPaymentMaterial | null> {
    return this.approvedMaterials.get(attemptId) ?? null;
  }

  public async approveCashSettlements(
    actionId: string,
  ): Promise<readonly InstallmentCashSettlement[]> {
    const plan = this.plans.get(actionId);
    if (!plan) throw new Error("plan missing");
    this.events.push("approve-cash");
    this.cashApprovalCalls += 1;
    for (const settlement of plan.cashSettlements) {
      if (settlement.state === "Prepared") {
        settlement.state = "Approved";
        if (settlement.operation === "purchase") {
          this.originalTenderWrites += 1;
        }
      }
    }
    return plan.cashSettlements;
  }
}

type MutableAttemptRecord = Omit<InstallmentProviderAttemptRecord, "attempt"> & {
  attempt: PaymentAttempt;
};
type MutableCashSettlement = Omit<InstallmentCashSettlement, "state"> & {
  state: "Prepared" | "Approved";
};
type MutablePlan = {
  actionId: string;
  attempts: MutableAttemptRecord[];
  cashSettlements: MutableCashSettlement[];
};

class ProviderRegistry implements PaymentProviderRegistryPort {
  private readonly values = new Map<PaymentProvider, OnlinePaymentPort>();

  public constructor(...providers: readonly OnlinePaymentPort[]) {
    for (const provider of providers) this.values.set(provider.provider, provider);
  }

  public get(provider: PaymentProvider): OnlinePaymentPort {
    const value = this.values.get(provider);
    if (!value) throw new Error(`provider unavailable: ${provider}`);
    return value;
  }
}

class ScriptedProvider implements OnlinePaymentPort {
  /** Linkly 新 attempt 必须在 Created 时冻结 provider 的实际环境。 */
  public readonly environment = "test";
  public readonly calls: Readonly<{
    kind: "submit" | "recover" | "cancel" | "refund";
    attempt: PaymentAttempt;
  }>[] = [];
  public readonly submitResults: PaymentProviderResult[] = [];
  public readonly recoverResults: PaymentProviderResult[] = [];
  public readonly refundResults: PaymentProviderResult[] = [];
  public readonly cancelResults: PaymentProviderResult[] = [];
  public readonly submitErrors: Error[] = [];
  public readonly cancelErrors: Error[] = [];

  public constructor(public readonly provider: PaymentProvider) {}

  public submit(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    return this.next("submit", attempt, this.submitResults, this.submitErrors);
  }

  public recover(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    return this.next("recover", attempt, this.recoverResults);
  }

  public cancel(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    return this.next("cancel", attempt, this.cancelResults, this.cancelErrors);
  }

  public refund(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    return this.next("refund", attempt, this.refundResults);
  }

  private next(
    kind: "submit" | "recover" | "cancel" | "refund",
    attempt: PaymentAttempt,
    results: PaymentProviderResult[],
    errors: Error[] = [],
  ): Promise<PaymentProviderResult> {
    this.calls.push({ kind, attempt });
    const error = errors.shift();
    if (error) return Promise.reject(error);
    const result = results.shift();
    if (!result) throw new Error(`Missing ${this.provider} ${kind} result.`);
    return Promise.resolve(result);
  }
}

/** 模拟 Linkly 服务端的单终端 guard：未确认的首笔退款会阻塞下一笔。 */
class GuardedLinklyRefundProvider extends ScriptedProvider {
  private firstRefundAttemptId: string | null = null;
  public secondRefundStartedAfterFirstAcknowledgement = false;

  public constructor(private readonly acknowledged: ReadonlySet<string>) {
    super("linkly-cloud");
  }

  public override refund(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    if (this.firstRefundAttemptId) {
      if (!this.acknowledged.has(this.firstRefundAttemptId)) {
        return Promise.reject(new Error("LINKLY_TERMINAL_GUARD_BUSY"));
      }
      this.secondRefundStartedAfterFirstAcknowledgement = true;
    } else {
      this.firstRefundAttemptId = attempt.attemptId;
    }
    return super.refund(attempt);
  }
}

class FakeProvenance implements InstallmentRefundProvenanceRemotePort {
  public readonly seedCalls: Readonly<{
    paymentGuid: string;
    attemptId: string;
  }>[] = [];

  public readonly resolveInputs: Parameters<
    InstallmentRefundProvenanceRemotePort["resolveOrImport"]
  >[0][] = [];

  public constructor(public snapshot: InstallmentRefundProvenanceSnapshot) {}

  public async resolveOrImport(
    input: Parameters<InstallmentRefundProvenanceRemotePort["resolveOrImport"]>[0],
  ): Promise<InstallmentRefundProvenanceSnapshot> {
    this.resolveInputs.push(input);
    return this.snapshot;
  }

  public async seedRefundAttempt(input: Parameters<
    InstallmentRefundProvenanceRemotePort["seedRefundAttempt"]
  >[0]): Promise<PaymentAttempt> {
    this.seedCalls.push({
      paymentGuid: input.evidence.sourcePaymentGuid,
      attemptId: input.attempt.attemptId,
    });
    if (input.evidence.provider === "square") {
      return {
        ...input.attempt,
        references: {
          ...input.attempt.references,
          paymentId: "ORIGINAL-SQUARE-PAYMENT",
        },
      };
    }
    if (input.evidence.provider === "linkly-cloud") {
      return {
        ...input.attempt,
        references: {
          ...input.attempt.references,
          rfn: "ORIGINAL-LINKLY-RFN",
        },
      };
    }
    return input.attempt;
  }
}

class FakeVoucherMaterials implements InstallmentVoucherMaterialPort {
  public readonly prepareCalls: unknown[] = [];
  public readonly resolveCalls: unknown[] = [];
  public approved: Readonly<{
    reference: string;
    reservationToken: string | null;
  }> = {
    reference: "VOUCHER",
    reservationToken: "TOKEN",
  };

  public async prepare(input: unknown): Promise<void> {
    this.prepareCalls.push(input);
  }

  public async resolveApproved(input: unknown): Promise<Readonly<{
    reference: string;
    reservationToken: string | null;
  }>> {
    this.resolveCalls.push(input);
    return this.approved;
  }
}

class StableIds {
  public calls = 0;
  public readonly create = (): string => {
    this.calls += 1;
    return `90000000-0000-4000-8000-${this.calls
      .toString()
      .padStart(12, "0")}`;
  };
}

function paymentAction(
  method: "cash" | "card" | "voucher",
  cardProvider?: "square" | "linkly-cloud" | "manual-card" | "zeller",
): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_ID,
      idempotencyKey: ACTION_ID,
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_GUID,
      paymentGuid: PAYMENT_GUID,
      method,
      amountCents: 2_500,
    }),
    command: Object.freeze({
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_GUID,
      deviceCode: DEVICE_CODE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      ...(cardProvider
        ? {
            cardProvider,
          }
        : {}),
    }),
    deviceCode: DEVICE_CODE,
    intentFingerprint: `{"method":"${method}"}`,
    state: "ProviderPending" as const,
    storeCode: STORE_CODE,
  });
}

function cancelAction(
  refundMode?: "original-route" | "voucher",
): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_ID,
      idempotencyKey: ACTION_ID,
      kind: "cancel-refund" as const,
      installmentGuid: INSTALLMENT_GUID,
      paymentGuid: null,
      method: null,
      amountCents: null,
    }),
    command: Object.freeze({
      kind: "cancel-refund" as const,
      installmentGuid: INSTALLMENT_GUID,
      deviceCode: DEVICE_CODE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      cancelledAtIso: NOW,
      reason: "Customer cancellation",
      idempotencyKey: ACTION_ID,
      ...(refundMode ? { refundMode } : {}),
    }),
    deviceCode: DEVICE_CODE,
    intentFingerprint: '{"kind":"cancel-refund"}',
    state: "ProviderPending" as const,
    storeCode: STORE_CODE,
  });
}

function createAttemptRecord(
  action: PersistedInstallmentAction,
  provider: PaymentProvider,
  attemptId: string,
): MutableAttemptRecord {
  return {
    actionId: action.action.actionId,
    paymentGuid: action.action.paymentGuid ?? PAYMENT_GUID,
    sourcePaymentGuid: null,
    originalTenderEvidenceId: "evidence-new",
    sourceAttemptId: null,
    sequence: 0,
    attempt: {
      attemptId,
      idempotencyKey: "attempt-idempotency",
      orderGuid: action.action.installmentGuid,
      provider,
      operation: "purchase",
      amount: { currency: "AUD", cents: action.action.amountCents ?? 1 },
      state: "Created",
      references: emptyReferences(),
      createdAtIso: NOW,
      updatedAtIso: NOW,
      lastErrorCode: null,
      receiptText: null,
      responseCode: null,
    },
  };
}

function acknowledgementAttempt(attemptId: string): PaymentAttempt {
  return {
    attemptId,
    idempotencyKey: `ack:${attemptId}`,
    orderGuid: INSTALLMENT_GUID,
    provider: "linkly-cloud",
    operation: "refund",
    amount: { currency: "AUD", cents: -1 },
    state: "Approved",
    references: emptyReferences(),
    createdAtIso: NOW,
    updatedAtIso: NOW,
    lastErrorCode: null,
    receiptText: null,
    responseCode: "00",
  };
}

function provenanceSnapshot(
  tenders: InstallmentRefundProvenanceSnapshot["tenders"],
): InstallmentRefundProvenanceSnapshot {
  return {
    complete: true,
    installmentGuid: INSTALLMENT_GUID,
    storeCode: STORE_CODE,
    requestingDeviceCode: DEVICE_CODE,
    paidAmountCents: tenders.reduce(
      (sum, tender) => sum + tender.amountCents,
      0,
    ),
    tenders,
  };
}

function originalTender(
  method: "cash" | "card" | "voucher",
  amountCents: number,
  suffix: string,
  provider: PaymentProvider | null = null,
): InstallmentRefundProvenanceSnapshot["tenders"][number] {
  return {
    evidenceId: `evidence-${suffix}`,
    sourceAttemptId: `source-attempt-${suffix}`,
    sourcePaymentGuid: sourcePaymentGuid(suffix),
    installmentGuid: INSTALLMENT_GUID,
    method,
    amountCents,
    provider,
    provenance: "hbpos-protected-details",
  };
}

function sourcePaymentGuid(suffix: string): string {
  return `40000000-0000-4000-8000-${suffix.padStart(12, "0")}`;
}

function approvedCardResult(
  provider: "square" | "linkly-cloud",
  references: Partial<PaymentAttempt["references"]>,
  evidence: CardSyncEvidenceV1,
): PaymentProviderResult {
  return {
    ...providerResult("Approved", references),
    protectedSyncEvidence: evidence,
  };
}

function providerResult(
  state: PaymentProviderResult["state"],
  references: Partial<PaymentAttempt["references"]> = {},
): PaymentProviderResult {
  return {
    state,
    references: {
      ...emptyReferences(),
      ...references,
    },
    receiptText: state === "Approved" ? "CARD RECEIPT" : null,
    responseCode: state,
  };
}

function cardEvidence(
  provider: "square" | "linkly-cloud",
  operation: "purchase" | "refund",
  amountCents: number,
): CardSyncEvidenceV1 {
  return {
    version: 1,
    provider,
    operation,
    processor: provider === "square" ? "Square" : "ANZ",
    txnRef: `TXN-${provider}-${operation}`,
    authCode: "AUTH-PROTECTED",
    cardType: "VISA",
    cardBin: 411111,
    maskedCardNumber: "****1111",
    merchantId: "MID-PROTECTED",
    responseCode: "00",
    responseText: "APPROVED",
    stan: "STAN-PROTECTED",
    bankDateTimeIso: NOW,
    amountCents,
    refundReference:
      operation === "refund"
        ? `REFUND-${provider}`
        : provider === "linkly-cloud"
          ? "RFN-PROTECTED"
          : null,
  };
}

function emptyReferences(): PaymentAttempt["references"] {
  return {
    checkoutId: null,
    paymentId: null,
    sessionId: null,
    txnRef: null,
    rfn: null,
    voucherReservationToken: null,
  };
}
