import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";

import { POS_DATABASE_MIGRATIONS } from "./migrations";
import {
  SqliteZellerLateRecheckStore,
  type ZellerLateApprovalRecord,
} from "./sqlite-zeller-late-recheck-store";

// 真实 SQLite：登记靠触发器，和收尾在同一事务里完成，所以这里直接改付款账本的状态来验证。

const SCOPE = { storeCode: "S1", deviceCode: "IPAD1" } as const;
const ATTEMPT = "799287a3-3dc2-4df1-bca3-d33eea19b35a";
const REFUND = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CLOSED_AT = "2026-12-14T00:00:00.000Z";
const ACTOR = {
  cashierId: "supervisor-1",
  cashierName: "Supervisor",
  userGuid: "supervisor-guid",
  storeCode: "S1",
  deviceCode: "IPAD1",
} as const;

test("迟到批准复核登记：发出去过的 Zeller 刷卡收尾为没付款就登记，满 60 秒才到期", async () => {
  await withDatabase(async (db) => {
    await db.order("order-1");
    await db.attempt({ attemptId: ATTEMPT, orderGuid: "order-1" });
    await db.move(ATTEMPT, "Submitted");
    await db.move(ATTEMPT, "Cancelled", CLOSED_AT);

    assert.deepEqual(await db.store("2026-12-14T00:00:59.000Z").listDue(), []);
    assert.deepEqual(await db.store("2026-12-14T00:01:00.000Z").listDue(), [
      { attemptId: ATTEMPT, operation: "purchase", amountCents: 299 },
    ]);
    // 别的机器不查这台的记录。
    assert.deepEqual(
      await db.store("2026-12-14T00:01:00.000Z", { storeCode: "S1", deviceCode: "OTHER" }).listDue(),
      [],
    );
  });
});

test("迟到批准复核登记：没发出去、被拒、其它刷卡通道都不登记；退款登记为正数金额", async () => {
  await withDatabase(async (db) => {
    await db.order("order-1");
    const cases = [
      { attemptId: "never-sent", states: ["Cancelled"] },
      { attemptId: "declined", states: ["Submitted", "Declined"] },
      { attemptId: "square", provider: "square", states: ["Submitted", "Cancelled"] },
    ] as const;
    for (const item of cases) {
      await db.order(`order-${item.attemptId}`);
      await db.attempt({
        attemptId: item.attemptId,
        orderGuid: `order-${item.attemptId}`,
        provider: "provider" in item ? item.provider : "zeller",
      });
      for (const state of item.states) await db.move(item.attemptId, state, CLOSED_AT);
    }
    await db.attempt({ attemptId: REFUND, orderGuid: "order-1", operation: "refund", amountCents: -500 });
    await db.move(REFUND, "Submitted");
    await db.move(REFUND, "Unknown");
    await db.move(REFUND, "Cancelled", CLOSED_AT);

    assert.deepEqual(await db.store("2026-12-14T00:05:00.000Z").listDue(), [
      { attemptId: REFUND, operation: "refund", amountCents: 500 },
    ]);
  });
});

test("迟到批准复核登记：分期刷卡收尾为没付款同样登记，来源记分期单号", async () => {
  await withDatabase(async (db) => {
    await db.installmentAttempt(ATTEMPT, "Cancelled");
    const store = db.store("2026-12-14T00:05:00.000Z");
    assert.deepEqual(await store.listDue(), [
      { attemptId: ATTEMPT, operation: "purchase", amountCents: 299 },
    ]);
    assert.equal(await store.recordObservation(ATTEMPT, { kind: "flagged", reason: "LateApproval" }), true);
    const [record] = await store.listFlagged();
    assert.equal(record?.sourceKind, "installment");
    assert.equal(record?.sourceGuid, "00000000-0000-4000-8000-000000000200");
  });
});

test("迟到批准复核：没查成的越等越久、最多 10 分钟一次，7 天后不再查", async () => {
  await withDatabase(async (db) => {
    await db.closedAttempt(ATTEMPT);
    let nowMs = Date.parse("2026-12-14T00:01:00.000Z");
    for (const minutes of [1, 2, 4, 8, 10, 10]) {
      const store = db.store(new Date(nowMs).toISOString());
      assert.equal((await store.listDue()).length, 1);
      assert.equal(
        await store.recordObservation(ATTEMPT, { kind: "check-failed", errorCode: "Network Failure" }),
        true,
      );
      nowMs += minutes * 60_000;
      assert.equal((await db.store(new Date(nowMs - 1).toISOString()).listDue()).length, 0, `${minutes} 分钟内不重查`);
    }
    assert.equal((await db.store("2026-12-20T23:59:00.000Z").listDue()).length, 1);
    assert.equal((await db.store("2026-12-21T00:00:01.000Z").listDue()).length, 0);
  });
});

test("迟到批准复核：查到批准进待处理，主管填写说明后结案；结论不可被后来的查询覆盖，也不可删除", async () => {
  await withDatabase(async (db) => {
    await db.closedAttempt(ATTEMPT);
    const store = db.store("2026-12-14T00:01:05.000Z");
    assert.equal(await store.recordObservation(ATTEMPT, { kind: "flagged", reason: "LateApproval" }), true);
    const expected: ZellerLateApprovalRecord = {
      attemptId: ATTEMPT,
      sourceKind: "order",
      sourceGuid: `order-${ATTEMPT}`,
      operation: "purchase",
      amountCents: 299,
      closedAtIso: CLOSED_AT,
      reason: "LateApproval",
      reference: "HBZ-799287a33dc24df1bca3d33eea19b35a",
    };
    assert.deepEqual(await store.listFlagged(), [expected]);
    assert.deepEqual(await store.listDue(), []);
    assert.equal(await store.recordObservation(ATTEMPT, { kind: "cleared" }), false);

    await assert.rejects(
      store.acknowledge({ attemptId: ATTEMPT, note: "  ", actor: ACTOR }),
      /ZELLER_LATE_APPROVAL_NOTE_REQUIRED/,
    );
    await store.acknowledge({ attemptId: ATTEMPT, note: " 已在后台退回 $2.99 ", actor: ACTOR });
    assert.deepEqual(await store.listFlagged(), []);
    const row = await db.connection.getFirst<{ status: string; resolution_note: string; resolution_actor_json: string }>(
      "SELECT status, resolution_note, resolution_actor_json FROM zeller_late_rechecks WHERE attempt_id = ?",
      [ATTEMPT],
    );
    assert.equal(row?.status, "acknowledged");
    assert.equal(row?.resolution_note, "已在后台退回 $2.99");
    assert.match(row?.resolution_actor_json ?? "", /supervisor-1/);

    await assert.rejects(
      store.acknowledge({ attemptId: ATTEMPT, note: "again", actor: ACTOR }),
      /ZELLER_LATE_APPROVAL_NOT_OPEN/,
    );
    await assert.rejects(
      db.connection.run("UPDATE zeller_late_rechecks SET amount_cents = 1 WHERE attempt_id = ?", [ATTEMPT]),
      /ZELLER_LATE_RECHECK_INVALID_TRANSITION/,
    );
    await assert.rejects(
      db.connection.run("DELETE FROM zeller_late_rechecks WHERE attempt_id = ?", [ATTEMPT]),
      /ZELLER_LATE_RECHECK_IMMUTABLE/,
    );
    // 付款记录本身始终是「没付款」，复核和结案都不改它。
    const attempt = await db.connection.getFirst<{ state: string }>(
      "SELECT state FROM payment_attempts WHERE attempt_id = ?",
      [ATTEMPT],
    );
    assert.equal(attempt?.state, "Cancelled");
  });
});

test("迟到批准复核：查到确实没收钱就收尾，不进待处理", async () => {
  await withDatabase(async (db) => {
    await db.closedAttempt(ATTEMPT);
    const store = db.store("2026-12-14T00:01:05.000Z");
    assert.equal(await store.recordObservation(ATTEMPT, { kind: "cleared" }), true);
    assert.deepEqual(await store.listDue(), []);
    assert.deepEqual(await store.listFlagged(), []);
  });
});

test("M65 升级：升级前已经收尾的刷卡不补登记，升级后的照常登记", async () => {
  await withDatabase(async (db) => {
    await db.closedAttempt(REFUND);
    await db.upgradeToLatest();
    await db.closedAttempt(ATTEMPT);
    const due = await db.store("2026-12-14T00:05:00.000Z").listDue();
    assert.deepEqual(due.map((item) => item.attemptId), [ATTEMPT]);
  }, 64);
});

async function withDatabase(
  operation: (harness: ReturnType<typeof createHarness>) => Promise<void>,
  throughVersion = Number.MAX_SAFE_INTEGER,
): Promise<void> {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const migration of POS_DATABASE_MIGRATIONS) {
    if (migration.version <= throughVersion) database.exec(migration.sql);
  }
  try {
    await operation(createHarness(database, throughVersion));
  } finally {
    database.close();
  }
}

function createHarness(database: DatabaseSync, throughVersion: number) {
  const connection = {
    async exec(sql: string) {
      database.exec(sql);
    },
    async run(sql: string, parameters: readonly SqlValue[] = []) {
      const result = database.prepare(sql).run(...(parameters as readonly SQLInputValue[]));
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []) {
      return (database.prepare(sql).get(...(parameters as readonly SQLInputValue[])) as T | undefined) ?? null;
    },
    async getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []) {
      return database.prepare(sql).all(...(parameters as readonly SQLInputValue[])) as unknown as readonly T[];
    },
  } as unknown as SqliteConnectionPort;
  let sequence = 0;
  const order = async (orderGuid: string) => {
    sequence += 1;
    await connection.run(
      `INSERT INTO local_orders (
        order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name, sold_at_iso, state,
        total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso
      ) VALUES (?, ?, 'S1', 'IPAD1', 'cashier-1', 'Cashier', ?, 'Draft', 299, 0, 299, NULL, ?, ?)`,
      [orderGuid, sequence, CLOSED_AT, CLOSED_AT, CLOSED_AT],
    );
  };
  const attempt = async (
    input: Readonly<{
      attemptId: string;
      orderGuid: string;
      provider?: string;
      operation?: "purchase" | "refund";
      amountCents?: number;
    }>,
  ) => {
    await connection.run(
      `INSERT INTO payment_attempts (
        attempt_id, idempotency_key, order_guid, provider, operation, amount_cents, state, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, 'Created', ?, ?)`,
      [
        input.attemptId,
        `idempotency-${input.attemptId}`,
        input.orderGuid,
        input.provider ?? "zeller",
        input.operation ?? "purchase",
        input.amountCents ?? 299,
        CLOSED_AT,
        CLOSED_AT,
      ],
    );
  };
  const move = async (attemptId: string, state: string, atIso = CLOSED_AT) => {
    await connection.run(
      "UPDATE payment_attempts SET state = ?, updated_at_iso = ? WHERE attempt_id = ?",
      [state, atIso, attemptId],
    );
  };
  return {
    connection,
    order,
    attempt,
    move,
    store: (nowIso: string, scope: Readonly<{ storeCode: string; deviceCode: string }> = SCOPE) =>
      new SqliteZellerLateRecheckStore(connection, scope, () => nowIso),
    async closedAttempt(attemptId: string) {
      await order(`order-${attemptId}`);
      await attempt({ attemptId, orderGuid: `order-${attemptId}` });
      await move(attemptId, "Submitted");
      await move(attemptId, "Cancelled", CLOSED_AT);
    },
    async upgradeToLatest() {
      for (const migration of POS_DATABASE_MIGRATIONS) {
        if (migration.version > throughVersion) database.exec(migration.sql);
      }
    },
    async installmentAttempt(attemptId: string, finalState: string) {
      const actionId = "00000000-0000-4000-8000-000000000100";
      const installmentGuid = "00000000-0000-4000-8000-000000000200";
      const paymentGuid = "00000000-0000-4000-8000-000000000300";
      const evidenceId = "00000000-0000-4000-8000-000000000400";
      await connection.run(
        `INSERT INTO installment_actions (
          action_id, store_code, device_code, installment_guid, action_kind, idempotency_key, payment_guid,
          payment_method, amount_cents, state, resolution, payload_revision, command_ciphertext,
          created_at_iso, updated_at_iso, resolved_at_iso
        ) VALUES (?, 'S1', 'IPAD1', ?, 'repayment', ?, ?, 'card', 299, 'ProviderPending', 'Declined', 1, x'01', ?, ?, ?)`,
        [actionId, installmentGuid, actionId, paymentGuid, CLOSED_AT, CLOSED_AT, CLOSED_AT],
      );
      await connection.run(
        "INSERT INTO installment_provider_plans (action_id, created_at_iso) VALUES (?, ?)",
        [actionId, CLOSED_AT],
      );
      await connection.run(
        `INSERT INTO installment_original_tender_evidence (
          evidence_id, origin_action_id, store_code, device_code, installment_guid, payment_guid, source_attempt_id,
          method, amount_cents, provider, provenance, payload_revision, protected_payload_ciphertext, created_at_iso
        ) VALUES (?, ?, 'S1', 'IPAD1', ?, ?, ?, 'card', 299, 'zeller', 'local-approved-attempt', 1, x'01', ?)`,
        [evidenceId, actionId, installmentGuid, paymentGuid, attemptId, CLOSED_AT],
      );
      await connection.run(
        `INSERT INTO installment_provider_attempts (
          attempt_id, action_id, payment_guid, source_payment_guid, original_tender_evidence_id, source_attempt_id,
          sequence, provider, operation, amount_cents, state, idempotency_key, payload_revision,
          protected_payload_ciphertext, created_at_iso, updated_at_iso
        ) VALUES (?, ?, ?, NULL, ?, NULL, 0, 'zeller', 'purchase', 299, 'Created', ?, 1, x'01', ?, ?)`,
        [attemptId, actionId, paymentGuid, evidenceId, attemptId, CLOSED_AT, CLOSED_AT],
      );
      for (const state of ["Submitted", finalState]) {
        await connection.run(
          "UPDATE installment_provider_attempts SET state = ?, updated_at_iso = ? WHERE attempt_id = ?",
          [state, CLOSED_AT, attemptId],
        );
      }
    },
  };
}
