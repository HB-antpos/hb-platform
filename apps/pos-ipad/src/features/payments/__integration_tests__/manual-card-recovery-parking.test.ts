import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { POS_DATABASE_MIGRATIONS } from "@/core/db/migrations";
import { SqliteApprovedPaymentOrderCommitter } from "@/core/db/pos-database";
import { SqliteMixedPaymentOrderTruthStore } from "@/core/db/sqlite-mixed-payment-order-truth-store";
import { SqlitePaymentActionBindingStore } from "@/core/db/sqlite-payment-action-binding-store";
import { SqlitePaymentRecoveryCenterStore } from "@/core/db/sqlite-payment-recovery-center-store";
import { createSqliteRepositories } from "@/core/db/sqlite-repositories";
import type { SqliteConnectionPort, SqlRunResult, SqlValue } from "@hb/pos-db/core/db/types";
import { ApprovedPaymentOrderCompletionService } from "@/features/payments/approved-payment-order-completion";
import { ManualCardPaymentAdapter } from "@/features/payments/manual/manual-card-payment-adapter";
import { MixedPaymentCoordinator } from "@/features/payments/mixed";
import { PaymentAttemptService } from "@hb/pos-payments-core/features/payments/payment-attempt-service";

/**
 * 手动刷卡移交恢复中心（真实 SQLite）：
 * 手动刷卡 = 顾客在独立刷卡机上刷卡，收银员在 POS 里确认；本机没有 provider 可查。
 * 本文件覆盖 store 的 allowManualCardParking 开关、移交后不再阻塞下一单、本地重放不重复入账、
 * 以及「已付款」等人工结论对手动刷卡明确关闭。
 */

const T0 = "2026-12-02T00:00:00.000Z";
const SCOPE = { storeCode: "S1", deviceCode: "IPAD1" } as const;
const ACTOR = { cashierId: "cashier-1", cashierName: "Cashier", userGuid: "user-1" } as const;
const SUPERVISOR = { cashierId: "supervisor-1", cashierName: "Supervisor", userGuid: "user-sup" } as const;

test("手动刷卡移交：开关打开时可被识别、移交并列出，移交后同机下一单不再被它阻塞", async () => {
  await withSqlite(async (connection) => {
    const harness = createHarness(connection);
    await insertDraftOrder(connection, "order-manual-1", 1);
    const first = await harness.service.prepareAttempt(manualInput("order-manual-1", "manual-action-1"));
    assert.equal(first.attempt.provider, "manual-card");
    assert.equal(first.attempt.state, "Created");

    const center = recoveryCenter(connection, { allowManualCardParking: true });
    const candidate = await center.findCurrentCandidate(SCOPE);
    assert.equal(candidate?.orderGuid, "order-manual-1");
    assert.equal(candidate?.attemptId, first.attempt.attemptId);

    // 移交前：同机第二单起手动刷卡会被未决 attempt 挡住（单终端阻塞）。
    await insertDraftOrder(connection, "order-manual-2", 2);
    await assert.rejects(
      () => harness.service.prepareAttempt(manualInput("order-manual-2", "manual-action-2")),
      /PAYMENT_TERMINAL_BLOCKING_ATTEMPT_EXISTS|blocked|blocking/iu,
    );

    const parked = await center.parkExact({
      ...SCOPE,
      orderGuid: "order-manual-1",
      attemptId: first.attempt.attemptId,
      actionId: "park-manual-1",
      actor: ACTOR,
    });
    assert.equal(parked.provider, "manual-card");
    assert.equal(parked.isParked, true);
    assert.equal(parked.status, "result-unknown");
    assert.equal(parked.amountCents, 500);
    // 移交以 actionId 幂等；再次移交同一动作返回同一条记录。
    const replayed = await center.parkExact({
      ...SCOPE,
      orderGuid: "order-manual-1",
      attemptId: first.attempt.attemptId,
      actionId: "park-manual-1",
      actor: ACTOR,
    });
    assert.equal(replayed.recordId, parked.recordId);
    assert.deepEqual((await center.list(SCOPE)).map((record) => record.provider), ["manual-card"]);
    // 已移交的记录不再是「当前可移交」候选。
    assert.equal(await center.findCurrentCandidate(SCOPE), null);

    // 移交后：下一单可以正常发起手动刷卡（与其他通道一样不被已移交记录阻塞）。
    const second = await harness.service.prepareAttempt(manualInput("order-manual-2", "manual-action-2"));
    assert.equal(second.attempt.orderGuid, "order-manual-2");
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM payment_recovery_cases"), 1);
  });
});

test("手动刷卡移交：开关默认关闭时行为不变——manual-card 不被识别也不能移交，已有记录读投影照旧拒绝", async () => {
  await withSqlite(async (connection) => {
    const harness = createHarness(connection);
    await insertDraftOrder(connection, "order-manual-1", 1);
    const attempt = (await harness.service.prepareAttempt(manualInput("order-manual-1", "manual-action-1"))).attempt;

    // 默认（不传选项）与显式 false 都等同于改动前。
    for (const center of [recoveryCenter(connection, undefined), recoveryCenter(connection, { allowManualCardParking: false })]) {
      assert.equal(await center.findCurrentCandidate(SCOPE), null);
      await assert.rejects(
        () => center.parkExact({
          ...SCOPE, orderGuid: "order-manual-1", attemptId: attempt.attemptId, actionId: "park-default", actor: ACTOR,
        }),
        /PAYMENT_RECOVERY_PARK_TRUTH_MISMATCH/u,
      );
    }
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM payment_recovery_cases"), 0);

    // 另一台开了开关的 store 移交后，默认 store（如手持端）读到这条记录时仍按原规则拒绝识别该 provider。
    await recoveryCenter(connection, { allowManualCardParking: true }).parkExact({
      ...SCOPE, orderGuid: "order-manual-1", attemptId: attempt.attemptId, actionId: "park-enabled", actor: ACTOR,
    });
    await assert.rejects(() => recoveryCenter(connection, undefined).list(SCOPE), /PAYMENT_RECOVERY_PROVIDER_INVALID/u);
  });
});

test("手动刷卡移交：只有 prepared、没有 attempt 行时无法移交（payment_recovery_cases.attempt_id 必须引用 payment_attempts）", async () => {
  await withSqlite(async (connection) => {
    await insertDraftOrder(connection, "order-manual-1", 1);
    // 手动刷卡的 action 绑定先于 attempt 落库（崩溃窗口）：这里直接模拟「只有绑定」，签名与 PaymentAttemptService 写出的一致。
    await connection.run(
      `INSERT INTO payment_action_bindings (order_guid, action_id, request_signature, attempt_id, idempotency_key,
         created_at_iso, audit_actor_json)
       VALUES ('order-manual-1', 'manual-action-only', ?, 'attempt-prepared-only', 'idempotency-prepared-only', ?, ?)`,
      [
        JSON.stringify(["manual-card", "purchase", "AUD", 500, "confirmed"]),
        T0,
        JSON.stringify({ requestingCashierId: "cashier-1", requestingCashierName: "Cashier", requestingUserGuid: "user-1" }),
      ],
    );
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM payment_attempts"), 0);

    const center = recoveryCenter(connection, { allowManualCardParking: true });
    assert.equal(await center.findCurrentCandidate(SCOPE), null);
    await assert.rejects(
      () => center.parkExact({
        ...SCOPE, orderGuid: "order-manual-1", attemptId: "attempt-prepared-only", actionId: "park-prepared-only", actor: ACTOR,
      }),
      /PAYMENT_RECOVERY_PARK_TRUTH_MISMATCH/u,
    );
    // 即使绕过 store 直接写，表的外键也拒绝没有 attempt 行的 case。
    await assert.rejects(() => connection.run(
      `INSERT INTO payment_recovery_cases (record_id, order_guid, attempt_id, store_code, device_code, state, is_parked,
        park_action_id, opened_at_iso, updated_at_iso)
       VALUES ('rec-x', 'order-manual-1', 'attempt-prepared-only', 'S1', 'IPAD1', 'pending', 1, 'park-x', ?, ?)`,
      [T0, T0],
    ), /FOREIGN KEY/iu);
  });
});

test("手动刷卡移交：恢复为本地重放，重复恢复不重复入账（同一 attempt 的 tender 只有一条）", async () => {
  await withSqlite(async (connection) => {
    const harness = createHarness(connection);
    await insertDraftOrder(connection, "order-manual-1", 1);
    const prepared = await harness.service.prepareAttempt(manualInput("order-manual-1", "manual-action-1"));
    const center = recoveryCenter(connection, { allowManualCardParking: true });
    const parked = await center.parkExact({
      ...SCOPE, orderGuid: "order-manual-1", attemptId: prepared.attempt.attemptId, actionId: "park-manual-1", actor: ACTOR,
    });

    // 「继续原订单」：解除移交，交回支付运行时；重复调用幂等。
    const resumed = await center.resumeExact(SCOPE, parked.recordId);
    assert.equal(resumed.isParked, false);
    assert.equal((await center.resumeExact(SCOPE, parked.recordId)).isParked, false);

    const committer = new SqliteApprovedPaymentOrderCommitter(connection, testEncryptor, () => T0);
    const coordinator = new MixedPaymentCoordinator({
      actor: ACTOR,
      orderTruth: new SqliteMixedPaymentOrderTruthStore(connection),
      paymentAttempts: harness.service,
      approvedCompletion: new ApprovedPaymentOrderCompletionService({
        planner: { async plan() { return {
          tenderGuid: "manual-tender-1", completionAuditEvents: [],
          outbox: { messageId: "manual-outbox-1", aggregateId: "order-manual-1", kind: "order-sync", payloadJson: JSON.stringify({ orderGuid: "order-manual-1" }), nextAttemptAtIso: T0 },
          fulfilment: { print: null, drawer: null },
        }; } },
        committer,
      }),
    });
    const recoverInput = { orderGuid: "order-manual-1", attemptId: prepared.attempt.attemptId };
    assert.equal((await coordinator.recoverOnlineAttempt(recoverInput)).status, "completed");
    // 再恢复两次（含恢复中心里重复点「继续」）：不再产生新 tender / outbox。
    assert.equal((await coordinator.recoverOnlineAttempt(recoverInput)).status, "completed");
    assert.equal((await coordinator.recoverOnlineAttempt(recoverInput)).status, "completed");
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM order_tenders WHERE order_guid = 'order-manual-1'"), 1);
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM outbox_messages"), 1);
    // 唯一索引兜底：即便越过上层，同一 attempt 也写不进第二条 tender。
    await assert.rejects(() => connection.run(
      `INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso)
       VALUES ('manual-tender-dup', 'order-manual-1', 'card', 500, ?, ?)`,
      [prepared.attempt.attemptId, T0],
    ), /UNIQUE/iu);

    // 订单已完成后，原恢复记录仍可读，且重复「继续」不再改动状态。
    const after = await center.getExact(SCOPE, parked.recordId);
    assert.equal(after?.provider, "manual-card");
    assert.equal(after?.attemptState, "Approved");
    assert.equal(after?.status, "provider-recovered");
    assert.equal((await center.resumeExact(SCOPE, parked.recordId)).isParked, false);
  });
});

test("手动刷卡移交：「已付款」等人工结论与对账对手动刷卡明确关闭（没有 provider 可查）", async () => {
  await withSqlite(async (connection) => {
    const harness = createHarness(connection);
    await insertDraftOrder(connection, "order-manual-1", 1);
    const prepared = await harness.service.prepareAttempt(manualInput("order-manual-1", "manual-action-1"));
    const center = recoveryCenter(connection, { allowManualCardParking: true });
    const parked = await center.parkExact({
      ...SCOPE, orderGuid: "order-manual-1", attemptId: prepared.attempt.attemptId, actionId: "park-manual-1", actor: ACTOR,
    });

    for (const finding of ["paid", "unpaid", "uncertain"] as const) {
      await assert.rejects(
        () => center.recordManualFinding({
          ...SCOPE,
          recordId: parked.recordId,
          actionId: `manual-finding-${finding}`,
          finding,
          verifiedAmountCents: finding === "paid" ? 500 : null,
          evidenceReference: "receipt-1",
          note: "checked",
          authorizationId: `auth-${finding}`,
          supervisorActor: SUPERVISOR,
          requestingActor: ACTOR,
        }),
        /PAYMENT_RECOVERY_MANUAL_CARD_FINDING_UNSUPPORTED/u,
      );
    }
    await assert.rejects(
      () => center.recordProviderReconciliation({ ...SCOPE, recordId: parked.recordId, reconciliationId: "reconciliation-1" }),
      /PAYMENT_RECOVERY_MANUAL_CARD_FINDING_UNSUPPORTED/u,
    );
    // 表层也拒绝：对账表的 provider CHECK 不含 manual-card（M59）。
    await assert.rejects(() => connection.run(
      `INSERT INTO payment_recovery_reconciliations (reconciliation_id, record_id, order_guid, attempt_id, provider, observed_state, observed_at_iso)
       VALUES ('reconciliation-raw', ?, 'order-manual-1', ?, 'manual-card', 'Unknown', ?)`,
      [parked.recordId, prepared.attempt.attemptId, T0],
    ), /CHECK/iu);
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM payment_recovery_actions"), 0);
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM payment_recovery_reconciliations"), 0);
  });
});

function recoveryCenter(
  connection: SqliteConnectionPort,
  options: { allowManualCardParking?: boolean } | undefined,
): SqlitePaymentRecoveryCenterStore {
  let record = 0;
  let audit = 0;
  return new SqlitePaymentRecoveryCenterStore(
    connection,
    () => `recovery-record-${++record}`,
    () => `recovery-audit-${++audit}`,
    () => T0,
    ...(options === undefined ? [] : [options]),
  );
}

function createHarness(connection: SqliteConnectionPort) {
  const repositories = createSqliteRepositories(connection, {
    nowIso: () => T0,
    createLeaseId: () => "lease-manual-parking",
    encryptor: testEncryptor,
  });
  let id = 0;
  const service = new PaymentAttemptService({
    ledger: repositories.payments,
    actionBindings: new SqlitePaymentActionBindingStore(connection),
    drafts: {
      async assertPersisted(orderGuid) {
        assert.ok(await repositories.orders.getByGuid(orderGuid), "payment must retain its local order draft");
      },
    },
    providers: { get: () => new ManualCardPaymentAdapter() },
    connectivity: { isOnline: async () => false },
    createAttemptId: () => `attempt-manual-${++id}`,
    createIdempotencyKey: () => `idempotency-manual-${id}`,
    nowIso: () => T0,
  });
  return { service, repositories };
}

function manualInput(orderGuid: string, actionId: string) {
  return {
    actionId,
    orderGuid,
    provider: "manual-card" as const,
    operation: "purchase" as const,
    manualConfirmed: true,
    amount: { currency: "AUD" as const, cents: 500 },
    actor: ACTOR,
  };
}

const testEncryptor = {
  async encrypt(value: string) { return new TextEncoder().encode(value); },
  async decrypt(value: Uint8Array) { return new TextDecoder().decode(value); },
};

class NodeSqliteConnection implements SqliteConnectionPort {
  public constructor(private readonly database: DatabaseSync) {}
  public async exec(sql: string): Promise<void> { this.database.exec(sql); }
  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const result = this.database.prepare(sql).run(...parameters as readonly SQLInputValue[]);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }
  public async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
    const row = this.database.prepare(sql).get(...parameters as readonly SQLInputValue[]);
    return row === undefined ? null : row as T;
  }
  public async getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<readonly T[]> {
    return this.database.prepare(sql).all(...parameters as readonly SQLInputValue[]) as unknown as readonly T[];
  }
  public async withExclusiveTransaction<T>(operation: (transaction: SqliteConnectionPort) => Promise<T>): Promise<T> {
    this.database.exec("BEGIN IMMEDIATE");
    try { const result = await operation(this); this.database.exec("COMMIT"); return result; }
    catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }
  public async close(): Promise<void> { this.database.close(); }
}

async function withSqlite(operation: (connection: NodeSqliteConnection) => Promise<void>): Promise<void> {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const connection = new NodeSqliteConnection(database);
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await operation(connection);
  } finally {
    await connection.close();
  }
}

/** 草稿订单 + 一行商品 + Active 草稿绑定（恢复中心的读投影要求三者齐全）。 */
async function insertDraftOrder(connection: SqliteConnectionPort, orderGuid: string, sequence: number): Promise<void> {
  await connection.run(
    `INSERT INTO local_orders (order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name, sold_at_iso, state,
       total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso)
     VALUES (?, ?, 'S1', 'IPAD1', 'cashier-1', 'Cashier', ?, 'Draft', 500, 0, 500, NULL, ?, ?)`,
    [orderGuid, sequence, T0, T0, T0],
  );
  await connection.run(
    `INSERT INTO local_order_lines (line_id, order_guid, line_sequence, product_code, item_number, lookup_code, display_name,
       quantity, unit_price_cents, discount_cents, actual_amount_cents, price_source, line_kind,
       return_source_key, original_order_guid, original_order_detail_guid, reference_code, sync_price_source)
     VALUES (?, ?, 1, 'P', NULL, 'P', 'Product', '1', 500, 0, 500, 'catalog', 'sale', NULL, NULL, NULL, NULL, 4)`,
    [`line-${orderGuid}`, orderGuid],
  );
  await connection.run(
    `INSERT INTO payment_order_draft_bindings (draft_id, request_fingerprint, pricing_state_json, order_guid,
       store_code, device_code, state, created_at_iso)
     VALUES (?, '{}', '{}', ?, 'S1', 'IPAD1', 'Active', ?)`,
    [`draft-${orderGuid}`, orderGuid, T0],
  );
}

async function scalar(connection: SqliteConnectionPort, sql: string, parameters: readonly SqlValue[] = []): Promise<number> {
  const row = await connection.getFirst<{ count: unknown }>(sql, parameters);
  return Number(row?.count ?? 0);
}
