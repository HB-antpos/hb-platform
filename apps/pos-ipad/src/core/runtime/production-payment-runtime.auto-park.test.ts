import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { CurrentCashierSession } from "./current-cashier-session";
import { autoParkInterruptedRecovery } from "./interrupted-recovery-auto-park";
import { createProductionPaymentRuntime } from "./production-payment-runtime";

import type { Money, PaymentProvider } from "@/core/contracts";
import { POS_DATABASE_MIGRATIONS } from "@/core/db/migrations";
import { PosDatabase } from "@/core/db/pos-database";
import { SqlitePaymentActionBindingStore } from "@/core/db/sqlite-payment-action-binding-store";
import { SqlitePaymentDraftRecoveryStore } from "@/core/db/sqlite-payment-draft-recovery-store";
import { SqlitePaymentRecoveryCenterStore } from "@/core/db/sqlite-payment-recovery-center-store";
import { createSqliteRepositories, type PosRepositoryBundle } from "@/core/db/sqlite-repositories";
import type { PaymentProviderRuntimeBootstrap } from "@/core/runtime/payment-provider-runtime-bootstrap";
import { ManualCardPaymentAdapter } from "@/features/payments/manual/manual-card-payment-adapter";
import { PricingCart } from "@/features/sales/domain";
import { ActivePricingCartSession } from "@/features/sales/runtime";
import { SerializedSqliteConnection } from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";
import { PaymentAttemptService } from "@hb/pos-payments-core/features/payments/payment-attempt-service";

/**
 * 自动暂存：销售页入口自动移交「中断遗留」的未结付款（Kotara 场景），用真实 SQLite + 真实 PosDatabase +
 * 真实生产运行时验证。夹具沿用 manual-card-parking 测试的做法（复制而非引用，便于两个 PR 独立拆分）。
 * 所有用例名统一前缀「自动暂存：」。
 */

const T0 = "2026-12-02T00:00:00.000Z";
const TERMINAL = { storeCode: "S1", deviceCode: "IPAD-1" } as const;
const ACTOR = { cashierId: "cashier-1", cashierName: "Cashier", userGuid: null } as const;
const PERMISSIONS = [
  "Permissions.PosTerminal.Payment.View",
  "Permissions.PosTerminal.Payment.TakeCash",
  "Permissions.PosTerminal.Payment.TakeCard",
  "Permissions.PosTerminal.Payment.TakeVoucher",
  "Permissions.PosTerminal.Payment.RemoveTender",
  "Permissions.PosTerminal.Payment.Confirm",
] as const;

test("自动暂存：Kotara 手动刷卡中断遗留（购物车 lease 持有）→ 自动移交，探针转 false，恢复中心可见，可继续下一笔现金销售", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart } = h.createRuntime();
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("payment runtime should be available");
    // 冷启动：中断遗留，探针为 true，原购物车被 lease 持有。
    assert.equal(await runtime.service.hasRecoveryRequired(), true);
    assert.equal(activeCart.read().cart.lines.length, 1);

    const outcome = await runtime.service.autoParkInterrupted!();
    assert.deepEqual(outcome, { parked: true, kind: "payment" });

    assert.equal(await runtime.service.hasRecoveryRequired(), false);
    assert.equal(await runtime.recoveryProbe.hasRecoveryRequired(), false);
    assert.equal(activeCart.read().cart.lines.length, 0);
    const records = await runtime.service.recoveryCenter!.list();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.provider, "manual-card");
    assert.equal(records[0]?.isParked, true);

    // 继续下一笔：购物车可编辑，现金销售走到支付完成（订单终态 + 现金 tender 落库）。
    activeCart.addItem(cartItem("line-next", 700));
    assert.equal(activeCart.read().cart.lines.length, 1);
    const presenter = runtime.service.createPresenter({
      checkoutIntentId: "next-sale-checkout",
      expectedCartRevision: activeCart.getSnapshot().revision,
      total: aud(700),
    });
    assert.equal(await presenter.initialize(), true);
    assert.equal(presenter.selectMethod("cash"), true);
    presenter.setAmountText("7.00");
    await presenter.submitSelected();
    assert.equal(presenter.getState().runtimeErrorCode, null);
    assert.equal(presenter.getState().phase, "success");
    assert.equal(
      await h.scalar("SELECT COUNT(*) AS count FROM order_tenders WHERE method = 'cash' AND amount_cents = 700"),
      1,
    );
    presenter.destroy();
    // 原手动刷卡那笔仍安静地留在恢复中心，未被动过。
    assert.equal((await runtime.service.recoveryCenter!.list()).filter((r) => r.isParked).length, 1);
  });
});

test("自动暂存：幂等——编排器二次调用什么都不做；移交后再直接调用服务返回「无可移交」而不是误报成功", async () => {
  await withHarness(async (h) => {
    const { runtime } = h.createRuntime();
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("available");
    const ports = { payments: runtime.service, installments: null };
    const first = await autoParkInterruptedRecovery(ports);
    assert.equal(first.parked, true);
    assert.deepEqual(first.parkedKinds, ["payment"]);
    const second = await autoParkInterruptedRecovery(ports);
    assert.equal(second.parked, true);
    assert.deepEqual(second.parkedKinds, []);
    // 没有阻断时直接调服务：不静默成功，明确说没有可移交。
    assert.deepEqual(await runtime.service.autoParkInterrupted!(), {
      parked: false,
      kind: "payment",
      reason: "PAYMENT_AUTO_PARK_NOTHING_PARKABLE",
    });
    assert.equal((await runtime.service.recoveryCenter!.list()).length, 1);
  });
});

test("自动暂存：没有 attempt 行的 prepared-only 付款不可移交 → 回落旧行为（阻断保留、原因写明），不丢单", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart } = h.createRuntime();
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("available");
    assert.equal(await runtime.service.hasRecoveryRequired(), true);

    const result = await autoParkInterruptedRecovery({ payments: runtime.service, installments: null });
    assert.equal(result.parked, false);
    assert.equal(result.kind, "payment");
    assert.equal(result.stage, "park");
    assert.equal(result.reason, "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH");
    // 回落：阻断仍在（销售页会照旧送回付款页），购物车 lease 与订单原样保留。
    assert.equal(await runtime.service.hasRecoveryRequired(), true);
    assert.equal(activeCart.read().cart.lines.length, 1);
    assert.equal((await runtime.service.recoveryCenter!.list()).length, 0);
  }, { seedAttempt: false });
});

test("自动暂存：store 没打开手动刷卡开关（旧行为）时手动刷卡不可自动移交 → 回落", async () => {
  await withHarness(async (h) => {
    const { runtime } = h.createRuntime({ withoutManualCardSwitch: true });
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("available");
    const result = await autoParkInterruptedRecovery({ payments: runtime.service, installments: null });
    assert.equal(result.parked, false);
    assert.equal(result.reason, "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH");
    assert.equal(await runtime.service.hasRecoveryRequired(), true);
  });
});

test("自动暂存：付款页仍开着（presenter 未 destroy）= 进行中的支付，拒绝自动移交；页面关闭后才可移交", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart } = h.createRuntime();
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("available");
    const presenter = runtime.service.createPresenter({
      checkoutIntentId: "draft-kotara",
      expectedCartRevision: activeCart.getSnapshot().revision,
      total: aud(1_000),
    });

    const blocked = await runtime.service.autoParkInterrupted!();
    assert.deepEqual(blocked, {
      parked: false,
      kind: "payment",
      reason: "PAYMENT_AUTO_PARK_PAYMENT_PAGE_ACTIVE",
    });
    // 什么都没动：阻断仍在，恢复中心为空，购物车仍被持有。
    assert.equal(await runtime.service.hasRecoveryRequired(), true);
    assert.equal((await runtime.service.recoveryCenter!.list()).length, 0);
    assert.equal(activeCart.read().cart.lines.length, 1);

    // destroy 重复调用只注销一次。
    presenter.destroy();
    presenter.destroy();
    assert.deepEqual(await runtime.service.autoParkInterrupted!(), { parked: true, kind: "payment" });
    assert.equal(await runtime.service.hasRecoveryRequired(), false);
  });
});

test("自动暂存：同一进程内该订单仍有支付动作在跑（provider 调用未返回）= 进行中，拒绝；返回后才可移交", async () => {
  await withHarness(async (h) => {
    const { runtime } = h.createRuntime();
    await runtime.initializeRecovery();
    if (runtime.service.status !== "available") assert.fail("available");

    // 用一个会挂起的 provider 让 startAttempt 停在「已提交、provider 未返回」。
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const providerEntered = new Promise<void>((resolve) => { entered = resolve; });
    const manual = new ManualCardPaymentAdapter();
    const slow = new PaymentAttemptService({
      ledger: h.repositories.payments,
      actionBindings: new SqlitePaymentActionBindingStore(h.connection),
      drafts: { async assertPersisted() {} },
      providers: {
        get: () => ({
          provider: "manual-card" as const,
          submit: async (attempt) => { entered(); await gate; return manual.submit(attempt); },
          recover: (attempt) => manual.recover(attempt),
          cancel: (attempt) => manual.cancel(attempt),
          refund: (attempt) => manual.refund(attempt),
        }),
      },
      connectivity: { isOnline: async () => false },
      createAttemptId: () => "attempt-slow",
      createIdempotencyKey: () => "idem-slow",
      nowIso: () => T0,
    });
    const inFlight = slow.startAttempt(manualInput(h.orderGuid, "manual-action-kotara", 1_000));
    await providerEntered;

    const refused = await runtime.service.autoParkInterrupted!();
    assert.deepEqual(refused, {
      parked: false,
      kind: "payment",
      reason: "PAYMENT_AUTO_PARK_ACTION_IN_FLIGHT",
    });
    assert.equal((await runtime.service.recoveryCenter!.list()).length, 0);

    release();
    await inFlight;
    // provider 返回后不再是「进行中」：Approved 未入账的订单可被移交到恢复中心。
    assert.deepEqual(await runtime.service.autoParkInterrupted!(), { parked: true, kind: "payment" });
    assert.equal(await runtime.service.hasRecoveryRequired(), false);
  });
});

test("自动暂存：收银员会话失效时原样抛出 CURRENT_CASHIER_REQUIRED，不当作移交失败", async () => {
  await withHarness(async (h) => {
    const { runtime, cashier } = h.createRuntime();
    await runtime.initializeRecovery();
    const service = runtime.service;
    if (service.status !== "available") assert.fail("available");
    cashier.clear();
    await assert.rejects(
      () => service.autoParkInterrupted!(),
      (error: unknown) => (error as { code?: string }).code === "CURRENT_CASHIER_REQUIRED",
    );
  });
});

type Harness = Awaited<ReturnType<typeof buildHarness>>;

async function withHarness(
  operation: (harness: Harness) => Promise<void>,
  options: Readonly<{ seedAttempt?: boolean }> = {},
): Promise<void> {
  const harness = await buildHarness(options);
  try {
    await operation(harness);
  } finally {
    await harness.connection.close();
  }
}

async function buildHarness(options: Readonly<{ seedAttempt?: boolean }> = {}) {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const connection = createSerializedConnection(database);
  await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
  const nowIso = () => T0;
  // PosDatabase 构造器仅 TS 层私有；测试直接用同一连接构造真实实例，让 paymentRecoveryCenter 等工厂走真实装配。
  const posDatabase = new (PosDatabase as unknown as new (
    connection: SqliteConnectionPort,
    nowIso: () => string,
  ) => PosDatabase)(connection, nowIso);
  const repositories = createSqliteRepositories(connection, {
    nowIso,
    createLeaseId: () => "lease-runtime-manual-card",
    encryptor: testEncryptor,
  }) as unknown as PosRepositoryBundle;

  let order = 0;
  let line = 0;
  let audit = 0;
  const draftIds = {
    createOrderGuid: () => `order-runtime-${++order}`,
    createOrderLineGuid: () => `00000001-0000-4000-8000-${String(++line).padStart(12, "0")}`,
    createAuditEventId: () => `audit-seed-${++audit}`,
  };
  const drafts = () => new SqlitePaymentDraftRecoveryStore(connection, draftIds, nowIso);
  let attemptSeq = 0;
  const attempts = () => new PaymentAttemptService({
    ledger: repositories.payments,
    actionBindings: new SqlitePaymentActionBindingStore(connection),
    drafts: { async assertPersisted() {} },
    providers: { get: () => new ManualCardPaymentAdapter() },
    connectivity: { isOnline: async () => false },
    createAttemptId: () => `attempt-runtime-${++attemptSeq}`,
    createIdempotencyKey: () => `idempotency-runtime-${attemptSeq}`,
    nowIso,
  });

  // 种子：Kotara 场景——一张 Draft 订单（1 件商品）+ 手动刷卡 attempt 卡在 Created。
  const seedCart = new PricingCart();
  seedCart.addItem(cartItem("line-1", 1_000));
  const draft = await drafts().createOrReuseDraft({
    draftId: "draft-kotara",
    identity: { ...TERMINAL, cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
    soldAtIso: T0,
    cart: seedCart.snapshot(),
    pricingState: seedCart.stateSnapshot(),
    recallBinding: null,
  });
  if (options.seedAttempt !== false) {
    await attempts().prepareAttempt(manualInput(draft.orderGuid, "manual-action-kotara", 1_000));
  }

  return {
    connection,
    repositories,
    orderGuid: draft.orderGuid,
    drafts,
    attempts,
    posDatabase: () => posDatabase,
    scalar: async (sql: string, parameters: readonly SqlValue[] = []) =>
      Number((await connection.getFirst<{ count: unknown }>(sql, parameters))?.count),
    createRuntime(options: Readonly<{ withoutManualCardSwitch?: boolean; onAuthorize?: () => void }> = {}) {
      const activeCart = new ActivePricingCartSession(new PricingCart(), () => new PricingCart());
      const providerCalls = { nonManual: [] as string[] };
      const cashier = activeCashier();
      let createdIds = 0;
      // withoutManualCardSwitch：复刻改动前的 store（不传开关），用来证明旧报错的根因。
      const runtimeDatabase = options.withoutManualCardSwitch
        ? Object.create(posDatabase, {
            paymentRecoveryCenter: {
              value: (createId: () => string) =>
                new SqlitePaymentRecoveryCenterStore(connection, createId, createId, nowIso),
            },
          }) as PosDatabase
        : posDatabase;
      const runtime = createProductionPaymentRuntime({
        database: runtimeDatabase,
        repositories,
        encryptor: testEncryptor,
        activeCart,
        currentCashier: cashier,
        terminal: TERMINAL,
        clock: { now: () => new Date(T0), nowIso },
        // 运行时拿它生成订单行 guid 等，必须是合法 UUID。
        createId: () => `00000002-0000-4000-8000-${String(++createdIds).padStart(12, "0")}`,
        connectivity: { async isOnline() { return false; } },
        bootstrap: manualOnlyBootstrap(providerCalls),
        async drainFulfilment() {},
        authorizeRecovery: async (_request, run) => {
          options.onAuthorize?.();
          return run({
            authorizationId: "authorization-1",
            authorizingActor: { cashierId: "supervisor-1", cashierName: "Supervisor", userGuid: null },
          } as never);
        },
      });
      return { runtime, activeCart, providerCalls, cashier };
    },
  };
}

function cartItem(lineId: string, cents: number) {
  return {
    lineId,
    productCode: `P-${lineId}`,
    itemNumber: "1001",
    lookupCode: `93000000${lineId.length}`,
    displayName: "Tea",
    unitPrice: aud(cents),
    syncProvenance: { referenceCode: null, priceSource: 0 as const },
  };
}

function manualInput(orderGuid: string, actionId: string, cents: number) {
  return {
    actionId,
    orderGuid,
    provider: "manual-card" as const,
    operation: "purchase" as const,
    manualConfirmed: true,
    amount: aud(cents),
    actor: ACTOR,
  };
}

function aud(cents: number): Money {
  return { currency: "AUD", cents };
}

/** 只有手动刷卡本地适配器可用；任何其他 provider 被取用都记入 nonManual 并抛错。 */
function manualOnlyBootstrap(calls: { nonManual: string[] }): PaymentProviderRuntimeBootstrap {
  const manual = new ManualCardPaymentAdapter();
  return {
    providers: {
      get(provider: PaymentProvider) {
        if (provider === "manual-card") return manual;
        calls.nonManual.push(provider);
        throw new Error(`provider ${provider} must not be used`);
      },
      getAvailability(provider: PaymentProvider) {
        return provider === "manual-card"
          ? { provider, available: true, blocker: null }
          : { provider, available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" };
      },
      listAvailability() {
        return [
          { provider: "manual-card", available: true, blocker: null },
          { provider: "square", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
          { provider: "linkly-cloud", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
          { provider: "voucher", available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" },
        ];
      },
      listAvailableProviders() { return ["manual-card"]; },
    } as unknown as PaymentProviderRuntimeBootstrap["providers"],
    configurationAvailability: {} as PaymentProviderRuntimeBootstrap["configurationAvailability"],
    bindVoucherContextProvider() {},
    createLinklyOperator() { return null; },
  };
}

function activeCashier(): CurrentCashierSession {
  const cashier = new CurrentCashierSession();
  const epoch = cashier.beginAuthentication();
  cashier.activate(
    epoch,
    {
      source: "online",
      session: {
        cashierId: ACTOR.cashierId,
        cashierName: ACTOR.cashierName,
        storeCode: TERMINAL.storeCode,
        deviceCode: TERMINAL.deviceCode,
        permissionCodes: [...PERMISSIONS],
      },
    },
    TERMINAL,
  );
  return cashier;
}

const testEncryptor = {
  async encrypt(value: string) { return new TextEncoder().encode(value); },
  async decrypt(value: Uint8Array) { return new TextDecoder().decode(value); },
};

/**
 * 生产运行时会并发读多个恢复探针（Promise.all），所以必须用与生产一致的串行化连接，
 * 事务之外的查询不会闯进别人的 BEGIN IMMEDIATE。
 */
function createSerializedConnection(database: DatabaseSync): SqliteConnectionPort {
  return new SerializedSqliteConnection({
    async exec(sql) { database.exec(sql); },
    async run(sql, parameters) {
      const result = database.prepare(sql).run(...parameters as readonly SQLInputValue[]);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[]) {
      const row = database.prepare(sql).get(...parameters as readonly SQLInputValue[]);
      return row === undefined ? null : row as T;
    },
    async getAll<T extends object>(sql: string, parameters: readonly SqlValue[]) {
      return database.prepare(sql).all(...parameters as readonly SQLInputValue[]) as unknown as readonly T[];
    },
    async close() { database.close(); },
  });
}
