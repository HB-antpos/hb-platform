import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { SerializedSqliteConnection } from "@hb/pos-db/core/db/serialized-sqlite-connection";
import { SqlitePaymentRecoveryCenterStore } from "@hb/pos-db/core/db/sqlite-payment-recovery-center-store";
import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";

import { PricingCart } from "../../features/sales/domain/pricing-cart";

import { applyMigrations } from "./migrations";
import {
  SqliteApprovedPaymentOrderCommitter,
  SqliteAtomicCashOrderCommitter,
} from "./pos-database";
import { SqliteMixedPaymentTenderStore } from "./sqlite-mixed-payment-tender-store";
import { SqlitePaymentDraftRecoveryStore } from "./sqlite-payment-draft-recovery-store";
import { createSqliteRepositories } from "./sqlite-repositories";

/**
 * 取回一张挂单去刷卡，结果未知后移交恢复中心：挂单仍占着本机唯一的取单围栏，购物车却已经清空。
 * 原来普通单入账只要看到围栏就拒绝，于是后面每一单都写不进账（刷卡已扣款、现金已收）。
 */

const T0 = "2026-12-08T00:00:00.000Z";
const SCOPE = { storeCode: "S1", deviceCode: "POS-1" } as const;
const ACTOR = { cashierId: "cashier-1", cashierName: "Cashier", userGuid: "user-1" } as const;
const BINDING = {
  kind: "recalled",
  scope: SCOPE,
  holdId: "hold-1",
  recallAttemptId: "recall-1",
} as const;
const HELD_CENTS = 1_000;
const NEXT_CENTS = 700;

const COMPLETIONS = [
  ["现金", completeNextByCash],
  ["刷卡", completeNextByCard],
  ["付款页现金", completeNextByMixedCash],
] as const;

for (const [name, completeNext] of COMPLETIONS) {
  test(`取单单子移交恢复中心后，下一单能用${name}入账，挂单和围栏保持原样`, async () => {
    await withDatabase(async (connection) => {
      const parkedOrderGuid = await recallThenLoseCardResult(connection);
      await park(connection, parkedOrderGuid);

      await completeNext(connection);

      assert.equal(await orderState(connection, "order-next"), "PendingSync");
      assert.equal(await orderState(connection, parkedOrderGuid), "Draft");
      assert.deepEqual(await holdAndFence(connection), { status: "Recalling", fences: 1 });
    });
  });

  test(`取单单子还没移交时，普通单仍不能用${name}入账`, async () => {
    await withDatabase(async (connection) => {
      await recallThenLoseCardResult(connection);
      await assert.rejects(completeNext(connection), /blocked by an active terminal cart fence/u);
      assert.notEqual(await orderState(connection, "order-next"), "PendingSync");
    });
  });
}

test("移交的取单单子从恢复中心继续后又占用购物车，普通单恢复拦截", async () => {
  await withDatabase(async (connection) => {
    const orderGuid = await recallThenLoseCardResult(connection);
    const record = await park(connection, orderGuid);
    const held = repositories(connection).heldOrderRecords;
    assert.equal(await held.isRecallParkedForRecovery(BINDING), true);

    await recoveryCenter(connection).resumeExact(SCOPE, record.recordId);

    assert.equal(await held.isRecallParkedForRecovery(BINDING), false);
    await assert.rejects(completeNextByCash(connection), /blocked by an active terminal cart fence/u);
  });
});

test("只认本次取单：别的挂单、别次取单或已退回待取的都不算已移交", async () => {
  await withDatabase(async (connection) => {
    await park(connection, await recallThenLoseCardResult(connection));
    const held = repositories(connection).heldOrderRecords;
    assert.equal(await held.isRecallParkedForRecovery({ ...BINDING, holdId: "hold-other" }), false);
    assert.equal(await held.isRecallParkedForRecovery({ ...BINDING, recallAttemptId: "recall-other" }), false);

    assert.equal(await held.releaseRecallAfterCartCleared({ binding: BINDING, releasedAtIso: T0 }), true);
    assert.equal(await held.isRecallParkedForRecovery(BINDING), false);
    await completeNextByCash(connection);
  });
});

test("同一单先被拒、再未知并移交后，另一单仍能移交，不会报有多张当前订单", async () => {
  await withDatabase(async (connection) => {
    const orderGuid = await recallThenLoseCardResult(connection);
    await insertAttempt(connection, "attempt-earlier-declined", orderGuid, HELD_CENTS, "Declined");
    await park(connection, orderGuid);
    // 已移交的单只剩已有结论的刷卡记录，不再是「当前订单」。
    assert.equal(await recoveryCenter(connection).findCurrentCandidate(SCOPE), null);

    const next = await drafts(connection).createOrReuseDraft(draftInput("draft-next", NEXT_CENTS, null));
    await insertAttempt(connection, "attempt-next-unknown", next.orderGuid, NEXT_CENTS, "Unknown");
    const candidate = await recoveryCenter(connection).findCurrentCandidate(SCOPE);
    assert.equal(candidate?.orderGuid, next.orderGuid);
    assert.equal(candidate?.attemptId, "attempt-next-unknown");
  });
});

/** 挂单 → 取回 → 建付款草稿 → 刷卡结果未知。 */
async function recallThenLoseCardResult(connection: SqliteConnectionPort): Promise<string> {
  const held = repositories(connection).heldOrderRecords;
  await held.hold({
    holdId: BINDING.holdId,
    scope: SCOPE,
    heldBy: { cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
    payload: { version: 1, pricingState: cart(HELD_CENTS).stateSnapshot() },
    heldAtIso: T0,
    audit: {
      eventId: "audit-hold", eventType: "ORDER_HOLD", occurredAtIso: T0,
      orderGuid: null, correlationId: BINDING.holdId, payload: { source: "test" },
    },
  });
  assert.equal(await held.confirmHoldCartCleared({ scope: SCOPE, holdId: BINDING.holdId }), true);
  assert.ok(await held.claimRecall({
    holdId: BINDING.holdId,
    scope: SCOPE,
    recalledBy: { cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
    recallAttemptId: BINDING.recallAttemptId,
    recallingAtIso: T0,
  }));
  const draft = await drafts(connection).createOrReuseDraft(draftInput("draft-recalled", HELD_CENTS, BINDING));
  await insertAttempt(connection, "attempt-recalled", draft.orderGuid, HELD_CENTS, "Unknown");
  return draft.orderGuid;
}

function park(connection: SqliteConnectionPort, orderGuid: string) {
  return recoveryCenter(connection).parkExact({
    ...SCOPE, orderGuid, attemptId: "attempt-recalled", actionId: "park-1", actor: ACTOR,
  });
}

async function completeNextByCash(connection: SqliteConnectionPort): Promise<void> {
  const line = cart(NEXT_CENTS).snapshot().lines[0];
  assert.ok(line);
  await new SqliteAtomicCashOrderCommitter(connection, encryptor, () => T0).completeDurableCashOrder({
    intent: { checkoutIntentId: "intent-next", requestSignature: "signature-next", cashDueCents: NEXT_CENTS, changeCents: 0 },
    command: {
      order: {
        orderGuid: "order-next", localSequence: 900, ...SCOPE,
        cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName, soldAtIso: T0, state: "PendingSync",
        total: aud(NEXT_CENTS), discount: aud(0), actualAmount: aud(NEXT_CENTS),
        lines: [{
          ...line, kind: "sale", returnSourceKey: null, originalOrderGuid: null, originalOrderDetailGuid: null,
        }],
        tenders: [{ tenderGuid: "tender-next", method: "cash", amount: aud(NEXT_CENTS), reference: null, reservationToken: null }],
        originalOrderGuid: null,
      },
      auditEvents: [{
        eventId: "audit-next", eventType: "SALE_COMPLETE", occurredAtIso: T0,
        orderGuid: "order-next", correlationId: "order-next", payload: { amountCents: NEXT_CENTS },
      }],
      outbox: outbox(),
      requiresDrawer: false,
      printPolicy: "never",
    },
    fulfilment: { print: null, drawer: null },
    terminalContext: { kind: "none" },
    recalledHoldCompletion: null,
  });
}

async function completeNextByCard(connection: SqliteConnectionPort): Promise<void> {
  await insertNextOrder(connection);
  await insertAttempt(connection, "attempt-next", "order-next", NEXT_CENTS, "Approved");
  await new SqliteApprovedPaymentOrderCommitter(connection, encryptor, () => T0).completeApprovedPaymentOrder({
    attemptId: "attempt-next",
    orderGuid: "order-next",
    tenderGuid: "tender-next",
    completionAuditEvents: [completionAudit("attempt-next")],
    outbox: outbox(),
    fulfilment: { print: null, drawer: null },
    recalledHoldCompletion: null,
  });
}

async function completeNextByMixedCash(connection: SqliteConnectionPort): Promise<void> {
  await insertNextOrder(connection);
  await new SqliteMixedPaymentTenderStore(
    connection,
    { createTenderGuid: () => "tender-next", createAuditEventId: () => "audit-next-tender" },
    () => T0,
    {
      planner: {
        async planFinalCash() {
          return {
            completionAuditEvents: [completionAudit("cash-next")],
            outbox: outbox(),
            fulfilment: { print: null, drawer: null },
          };
        },
      },
      encryptor,
      recallCompletion: { async resolve() { return null; } },
    },
  ).appendCashTenderAtomically({
    actionId: "cash-next",
    orderGuid: "order-next",
    actor: ACTOR,
    amount: aud(NEXT_CENTS),
    tenderedAmount: aud(NEXT_CENTS),
    change: aud(0),
  });
}

async function insertNextOrder(connection: SqliteConnectionPort): Promise<void> {
  await connection.run(
    `INSERT INTO local_orders (
      order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name,
      sold_at_iso, state, total_cents, discount_cents, actual_amount_cents,
      original_order_guid, created_at_iso, updated_at_iso
    ) VALUES ('order-next', 900, ?, ?, ?, ?, ?, 'Draft', ?, 0, ?, NULL, ?, ?)`,
    [SCOPE.storeCode, SCOPE.deviceCode, ACTOR.cashierId, ACTOR.cashierName, T0, NEXT_CENTS, NEXT_CENTS, T0, T0],
  );
}

async function insertAttempt(
  connection: SqliteConnectionPort,
  attemptId: string,
  orderGuid: string,
  amountCents: number,
  state: string,
): Promise<void> {
  await connection.run(
    `INSERT INTO payment_attempts (
      attempt_id, idempotency_key, order_guid, provider, operation, amount_cents, state,
      checkout_id, payment_id, session_id, txn_ref, rfn, provider_payload_ciphertext,
      provider_receipt_ciphertext, provider_response_code, created_at_iso, updated_at_iso, last_error_code
    ) VALUES (?, ?, ?, 'square', 'purchase', ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
    [attemptId, `key-${attemptId}`, orderGuid, amountCents, state, T0, T0],
  );
}

function completionAudit(correlationId: string) {
  return {
    eventId: "audit-next-complete", eventType: "PAYMENT_COMPLETE" as const, occurredAtIso: T0,
    orderGuid: "order-next", correlationId, payload: { source: "test" },
  };
}

function outbox() {
  return {
    messageId: "outbox-next", aggregateId: "order-next", kind: "order-sync" as const,
    payloadJson: JSON.stringify({ orderGuid: "order-next" }), nextAttemptAtIso: T0,
  };
}

function draftInput(draftId: string, cents: number, recallBinding: typeof BINDING | null) {
  const current = cart(cents);
  return {
    draftId,
    identity: { ...SCOPE, cashierId: ACTOR.cashierId, cashierName: ACTOR.cashierName },
    soldAtIso: T0,
    cart: current.snapshot(),
    pricingState: current.stateSnapshot(),
    recallBinding,
  };
}

function cart(cents: number): PricingCart {
  const current = new PricingCart();
  current.addItem({
    lineId: `line-${cents}`,
    productCode: "P-1",
    itemNumber: "1001",
    lookupCode: "930000001",
    displayName: "Tea",
    unitPrice: aud(cents),
    syncProvenance: { referenceCode: null, priceSource: 0 },
  });
  return current;
}

function aud(cents: number) {
  return { currency: "AUD" as const, cents };
}

async function orderState(connection: SqliteConnectionPort, orderGuid: string): Promise<string | null> {
  return (await connection.getFirst<{ state: string }>(
    "SELECT state FROM local_orders WHERE order_guid = ?", [orderGuid],
  ))?.state ?? null;
}

async function holdAndFence(connection: SqliteConnectionPort) {
  const row = await connection.getFirst<{ status: string; fences: number }>(
    `SELECT status, (SELECT COUNT(*) FROM terminal_cart_fences) AS fences
     FROM held_order_records WHERE hold_id = ?`,
    [BINDING.holdId],
  );
  return { ...row };
}

function repositories(connection: SqliteConnectionPort) {
  return createSqliteRepositories(connection, { nowIso: () => T0, createLeaseId: () => "lease", encryptor });
}

let generated = 0;
function drafts(connection: SqliteConnectionPort): SqlitePaymentDraftRecoveryStore {
  return new SqlitePaymentDraftRecoveryStore(connection, {
    createOrderGuid: () => `order-${++generated}`,
    createOrderLineGuid: () => `00000001-0000-4000-8000-${String(++generated).padStart(12, "0")}`,
    createAuditEventId: () => `audit-draft-${++generated}`,
  }, () => T0);
}

function recoveryCenter(connection: SqliteConnectionPort): SqlitePaymentRecoveryCenterStore {
  return new SqlitePaymentRecoveryCenterStore(
    connection,
    () => `record-${++generated}`,
    () => `audit-center-${++generated}`,
    () => T0,
  );
}

const encryptor = {
  async encrypt(value: string) { return new TextEncoder().encode(value); },
  async decrypt(value: Uint8Array) { return new TextDecoder().decode(value); },
};

async function withDatabase(operation: (connection: SqliteConnectionPort) => Promise<void>): Promise<void> {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  const connection = new SerializedSqliteConnection({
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
  try {
    await applyMigrations(connection, () => T0);
    await operation(connection);
  } finally {
    await connection.close();
  }
}
