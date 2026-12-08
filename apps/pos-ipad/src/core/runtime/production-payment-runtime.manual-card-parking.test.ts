import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { CurrentCashierSession } from "./current-cashier-session";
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
 * 12-02 Kotara（POS_1028_0539）场景：手动刷卡的付款卡在 Created，购物车 lease 仍被持有。
 * 旧行为：恢复中心 store 不认 manual-card，点「移交」抛 PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH，
 * 销售页启动检查又把收银员反复拉回付款页。这里用真实 SQLite + 真实 PosDatabase 工厂 + 真实生产运行时验证。
 */

const T0 = "2026-12-02T00:00:00.000Z";
const TERMINAL = { storeCode: "S1", deviceCode: "IPAD-1" } as const;
const ACTOR = { cashierId: "cashier-1", cashierName: "Cashier", userGuid: null } as const;
const RECALL_BINDING = { kind: "recalled", scope: TERMINAL, holdId: "hold-1", recallAttemptId: "recall-1" } as const;
const PERMISSIONS = [
  "Permissions.PosTerminal.Payment.View",
  "Permissions.PosTerminal.Payment.TakeCash",
  "Permissions.PosTerminal.Payment.TakeCard",
  "Permissions.PosTerminal.Payment.TakeVoucher",
  "Permissions.PosTerminal.Payment.RemoveTender",
  "Permissions.PosTerminal.Payment.Confirm",
] as const;

test("手动刷卡移交：Kotara 场景——购物车 lease 持有时点移交不再抛 LEASE_MISMATCH，销售页探针转 false，可继续下一笔销售", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart } = h.createRuntime();
    await runtime.initializeRecovery();
    // 冷启动：手动刷卡未决 → 销售页探针为 true（会被拉回 /payment），原购物车被 lease 持有。
    assert.equal(await runtime.recoveryProbe.hasRecoveryRequired(), true);
    assert.equal(activeCart.read().cart.lines.length, 1);

    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    await center.parkCurrent();

    // 移交后：探针为 false（销售页不再重定向 /payment），购物车释放，恢复中心能看到这笔手动刷卡。
    assert.equal(await runtime.recoveryProbe.hasRecoveryRequired(), false);
    assert.equal(activeCart.read().cart.lines.length, 0);
    const records = await center.list();
    assert.equal(records.length, 1);
    assert.equal(records[0]?.provider, "manual-card");
    assert.equal(records[0]?.status, "result-unknown");
    assert.equal(records[0]?.isParked, true);

    // 下一笔销售：购物车可直接录入；新订单可建草稿，并可再发手动刷卡（卡）——不被已移交记录阻塞。
    activeCart.addItem(cartItem("line-next", 700));
    assert.equal(activeCart.read().cart.lines.length, 1);
    const nextCart = new PricingCart();
    nextCart.addItem(cartItem("line-next", 700));
    const next = await h.drafts().createOrReuseDraft({
      draftId: "draft-next-sale",
      identity: { ...TERMINAL, cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
      soldAtIso: T0,
      cart: nextCart.snapshot(),
      pricingState: nextCart.stateSnapshot(),
      recallBinding: null,
    });
    const nextAttempt = await h.attempts().prepareAttempt(manualInput(next.orderGuid, "manual-action-next", 700));
    assert.equal(nextAttempt.attempt.state, "Created");
    // 阻塞探针现在指向新订单（付款页会接管下一笔），原订单留在恢复中心。
    assert.equal((await h.drafts().findBlockingRecovery(TERMINAL))?.orderGuid, next.orderGuid);
  });
});

test("手动刷卡移交：store 不开开关（旧行为）时同一场景仍抛 PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH——这就是 12-02 的报错根因", async () => {
  await withHarness(async (h) => {
    const { runtime } = h.createRuntime({ withoutManualCardSwitch: true });
    await runtime.initializeRecovery();
    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    await assert.rejects(() => center.parkCurrent(), /PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH/u);
    assert.equal(await runtime.recoveryProbe.hasRecoveryRequired(), true);
  });
});

test("手动刷卡移交：iPad 的 paymentRecoveryCenter 工厂默认打开手动刷卡开关（运行时用真实 PosDatabase 验证）", async () => {
  await withHarness(async (h) => {
    const center = h.posDatabase().paymentRecoveryCenter(() => "factory-id");
    // 能识别 manual-card 当前候选 = 开关已打开；手持端用同一个 store 类但不传开关，保持原行为。
    assert.equal((await center.findCurrentCandidate(TERMINAL))?.orderGuid, h.orderGuid);
  });
});

test("手动刷卡移交：恢复中心里恢复该笔 = 本地重放补记刷卡 tender，重复恢复不重复入账，且不碰任何 provider / 查询", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart, providerCalls } = h.createRuntime();
    await runtime.initializeRecovery();
    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    await center.parkCurrent();
    const [record] = await center.list();
    assert.ok(record);
    assert.equal(activeCart.read().cart.lines.length, 0);

    // 第一次恢复：交回原购物车并本地重放（ManualCardPaymentAdapter.recover → Approved → 补记 tender 完成订单）。
    const first = await center.recoverOriginalPayment(record.recordId);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM order_tenders WHERE order_guid = ?", [h.orderGuid]), 1);
    assert.equal(
      await h.scalar("SELECT COUNT(*) AS count FROM local_orders WHERE order_guid = ? AND state NOT IN ('Draft', 'Completing')", [h.orderGuid]),
      1,
    );
    // 第二次恢复同一记录：订单已完成，直接视为已处理，不再产生 tender。
    const second = await center.recoverOriginalPayment(record.recordId);
    assert.equal(second, "completed");
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM order_tenders WHERE order_guid = ?", [h.orderGuid]), 1);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM outbox_messages"), 1);
    // 只有本地适配器参与；其他 provider 一次都没被取用。
    assert.deepEqual(providerCalls.nonManual, []);
    assert.ok(first === undefined || first === "completed");
    // 恢复后的记录仍是 manual-card，且已不再 parked。
    const after = (await center.list())[0];
    assert.equal(after?.provider, "manual-card");
    assert.equal(after?.isParked, false);
  });
});

test("手动刷卡移交：「已付款」等人工核实对手动刷卡明确拒绝，不弹主管授权、不写账本", async () => {
  await withHarness(async (h) => {
    let authorizeCalls = 0;
    const { runtime } = h.createRuntime({ onAuthorize: () => { authorizeCalls += 1; } });
    await runtime.initializeRecovery();
    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    await center.parkCurrent();
    const [record] = await center.list();
    assert.ok(record);

    for (const finding of ["paid", "unpaid", "uncertain"] as const) {
      await assert.rejects(
        () => center.submitManualVerification({
          recordId: record.recordId,
          finding,
          verifiedAmountCents: finding === "paid" ? record.amountCents : null,
          evidenceReference: "receipt-1",
          note: "checked",
        }),
        /PAYMENT_RECOVERY_MANUAL_CARD_FINDING_UNSUPPORTED/u,
      );
    }
    assert.equal(authorizeCalls, 0);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM payment_recovery_actions"), 0);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM order_tenders"), 0);
  });
});

test("取单订单移交：重启后不锁购物车，从恢复中心继续能放回原购物车并完成，挂单一起收尾", async () => {
  await withHarness(async (h) => {
    const first = h.createRuntime();
    first.activeCart.blockForRecallRecovery(RECALL_BINDING);
    await first.runtime.initializeRecovery();
    await first.runtime.service.recoveryCenter?.parkCurrent();
    assert.equal(await h.held().isRecallParkedForRecovery(RECALL_BINDING), true);

    // 重启：购物车是空的，也没有被取单锁住。
    const { runtime, activeCart } = h.createRuntime();
    await runtime.initializeRecovery();
    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    const [record] = await center.list();
    assert.ok(record);
    await center.recoverOriginalPayment(record.recordId);

    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM order_tenders WHERE order_guid = ?", [h.orderGuid]), 1);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM held_order_records WHERE status = 'Recalled'"), 1);
    assert.equal(await h.scalar("SELECT COUNT(*) AS count FROM terminal_cart_fences"), 0);
    assert.equal(activeCart.read().terminalRecoveryRequired, false);
  }, { recalled: true });
});

test("取单订单移交：挂单已退回待取的，恢复中心不再放回购物车，也不会锁住当前收银", async () => {
  await withHarness(async (h) => {
    const { runtime, activeCart } = h.createRuntime();
    activeCart.blockForRecallRecovery(RECALL_BINDING);
    await runtime.initializeRecovery();
    const center = runtime.service.recoveryCenter;
    assert.ok(center);
    await center.parkCurrent();
    assert.equal(await h.held().releaseRecallAfterCartCleared({ binding: RECALL_BINDING, releasedAtIso: T0 }), true);

    const [record] = await center.list();
    assert.ok(record);
    await assert.rejects(
      async () => center.recoverOriginalPayment(record.recordId),
      /PAYMENT_RECOVERY_RECALLED_HOLD_RELEASED/u,
    );
    assert.equal(activeCart.read().terminalRecoveryRequired, false);
    activeCart.addItem(cartItem("line-next", 700));
    assert.equal(activeCart.read().cart.lines.length, 1);
    assert.equal((await center.list())[0]?.isParked, true);
  }, { recalled: true });
});

type Harness = Awaited<ReturnType<typeof buildHarness>>;
type HarnessOptions = Readonly<{ recalled?: boolean }>;

async function withHarness(
  operation: (harness: Harness) => Promise<void>,
  options: HarnessOptions = {},
): Promise<void> {
  const harness = await buildHarness(options);
  try {
    await operation(harness);
  } finally {
    await harness.connection.close();
  }
}

async function buildHarness(options: HarnessOptions) {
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
  if (options.recalled) {
    // 原单来自取回的挂单：挂单处于 Recalling，并占着本机唯一的取单围栏。
    const heldBy = { cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName };
    const { scope, holdId, recallAttemptId } = RECALL_BINDING;
    await repositories.heldOrderRecords.hold({
      holdId, scope, heldBy, heldAtIso: T0,
      payload: { version: 1, pricingState: seedCart.stateSnapshot() },
      audit: { eventId: "audit-hold", eventType: "ORDER_HOLD", occurredAtIso: T0, orderGuid: null, correlationId: holdId, payload: { source: "test" } },
    });
    await repositories.heldOrderRecords.confirmHoldCartCleared({ scope, holdId });
    await repositories.heldOrderRecords.claimRecall({ holdId, scope, recalledBy: heldBy, recallAttemptId, recallingAtIso: T0 });
  }
  const draft = await drafts().createOrReuseDraft({
    draftId: "draft-kotara",
    identity: { ...TERMINAL, cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
    soldAtIso: T0,
    cart: seedCart.snapshot(),
    pricingState: seedCart.stateSnapshot(),
    recallBinding: options.recalled ? RECALL_BINDING : null,
  });
  await attempts().prepareAttempt(manualInput(draft.orderGuid, "manual-action-kotara", 1_000));

  return {
    connection,
    orderGuid: draft.orderGuid,
    drafts,
    attempts,
    posDatabase: () => posDatabase,
    held: () => repositories.heldOrderRecords,
    scalar: async (sql: string, parameters: readonly SqlValue[] = []) =>
      Number((await connection.getFirst<{ count: unknown }>(sql, parameters))?.count),
    createRuntime(options: Readonly<{ withoutManualCardSwitch?: boolean; onAuthorize?: () => void }> = {}) {
      const activeCart = new ActivePricingCartSession(new PricingCart(), () => new PricingCart());
      const providerCalls = { nonManual: [] as string[] };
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
        currentCashier: activeCashier(),
        terminal: TERMINAL,
        clock: { now: () => new Date(T0), nowIso },
        createId: () => `rt-id-${++createdIds}`,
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
      return { runtime, activeCart, providerCalls };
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
