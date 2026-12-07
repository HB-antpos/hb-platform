import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  CardSyncEvidenceV1,
  PaymentAttempt,
} from "@hb/pos-domain/core/contracts/payment";
import type { LocalOrderState } from "@hb/pos-domain/core/contracts/state-machines";

import { POS_DATABASE_MIGRATIONS } from "./migrations";
import { SqlitePaymentProtectedMaterialReader } from "@hb/pos-db/core/db/sqlite-payment-protected-material";
import { SqliteSquareRefundSettlementStore } from "@hb/pos-db/core/db/sqlite-square-refund-settlement-store";
import { createSqliteRepositories } from "./sqlite-repositories";
import type { SqliteConnectionPort, SqlRunResult, SqlValue } from "@hb/pos-db/core/db/types";

class SystemSqliteConnection implements SqliteConnectionPort {
  private readonly database: DatabaseSync;
  private readonly queue = new AsyncSerialQueue();

  public constructor(databasePath: string) {
    this.database = new DatabaseSync(databasePath);
    this.database.exec("PRAGMA foreign_keys = ON");
  }

  public exec(sql: string): Promise<void> {
    return this.queue.enqueue(async () => {
      this.database.exec(sql);
    });
  }

  public run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    return this.queue.enqueue(async () =>
      runStatement(this.database, sql, parameters));
  }

  public getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
    return this.queue.enqueue(async () =>
      getFirst<T>(this.database, sql, parameters));
  }

  public getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<readonly T[]> {
    return this.queue.enqueue(async () =>
      getAll<T>(this.database, sql, parameters));
  }

  public withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    return this.queue.enqueue(async () => {
      this.database.exec("BEGIN IMMEDIATE");
      const transaction = new NodeSqliteTransactionConnection(this.database);
      try {
        const result = await operation(transaction);
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        this.database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  public close(): Promise<void> {
    return this.queue.enqueue(async () => {
      this.database.close();
    });
  }
}

class NodeSqliteTransactionConnection implements SqliteConnectionPort {
  public constructor(private readonly database: DatabaseSync) {}

  public async exec(sql: string): Promise<void> {
    this.database.exec(sql);
  }

  public async run(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<SqlRunResult> {
    return runStatement(this.database, sql, parameters);
  }

  public async getFirst<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<T | null> {
    return getFirst<T>(this.database, sql, parameters);
  }

  public async getAll<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<readonly T[]> {
    return getAll<T>(this.database, sql, parameters);
  }

  public withExclusiveTransaction<T>(): Promise<T> {
    return Promise.reject(new Error("Nested test transaction."));
  }

  public close(): Promise<void> {
    return Promise.reject(new Error("Transaction connection cannot close the database."));
  }
}

class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();

  public enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function payment(overrides: Partial<PaymentAttempt> = {}): PaymentAttempt {
  return {
    attemptId: "attempt-1",
    idempotencyKey: "idempotency-1",
    orderGuid: "order-1",
    provider: "square",
    operation: "purchase",
    amount: { currency: "AUD", cents: 500 },
    state: "Created",
    references: { checkoutId: null, paymentId: null, sessionId: null, txnRef: null, rfn: null, voucherReservationToken: null },
    createdAtIso: "2026-07-28T00:00:00.000Z",
    updatedAtIso: "2026-07-28T00:00:00.000Z",
    lastErrorCode: null,
    ...overrides,
  };
}

test("真实 SQLite：支付尝试保留身份、Approved 仅匹配正确 tender 解锁，并且重开连接后仍然成立", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-payment-db-"));
  const databasePath = join(folder, "payment.db");
  const connection = new SystemSqliteConnection(databasePath);
  let reopenedConnection: SystemSqliteConnection | undefined;
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await insertDraftOrder(connection, "order-1", 1, 500);
    const encryptor = {
      async encrypt(plaintext: string) { return new TextEncoder().encode(plaintext); },
      async decrypt(ciphertext: Uint8Array) { return new TextDecoder().decode(ciphertext); },
    };
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-1",
      encryptor,
    });

    const created = payment();
    const [firstResult, secondResult] = await Promise.all([
      repositories.payments.insertIfUnblocked(created),
      repositories.payments.insertIfUnblocked(payment({ attemptId: "attempt-2", idempotencyKey: "idempotency-2" })),
    ]);
    assert.equal(firstResult, null);
    assert.equal(secondResult?.attemptId, "attempt-1");

    assert.equal(
      await repositories.payments.compareAndUpdate(
        created,
        payment({ orderGuid: "another-order", state: "Submitted", updatedAtIso: "2026-07-28T00:00:30.000Z" }),
      ),
      false,
    );
    assert.equal((await repositories.payments.get("attempt-1"))?.orderGuid, "order-1");

    const approved = payment({ state: "Approved", updatedAtIso: "2026-07-28T00:01:00.000Z", receiptText: "CARD RECEIPT", responseCode: "APPROVED" });
    assert.equal(await repositories.payments.compareAndUpdate(created, approved), true);
    assert.equal((await repositories.payments.findBlocking("order-1"))?.state, "Approved");

    // 重开连接模拟批准回执已落库、应用在写 tender 前被杀；金额不同仍不能解除阻塞。
    const reopened = new SystemSqliteConnection(databasePath);
    reopenedConnection = reopened;
    await connection.run(
      "INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)",
      ["wrong-amount", "order-1", "card", 499, "attempt-1", "2026-07-28T00:01:00.000Z"],
    );
    const reopenedRepositories = createSqliteRepositories(reopened, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-1",
      encryptor,
    });
    assert.equal((await reopenedRepositories.payments.findBlocking("order-1"))?.attemptId, "attempt-1");
    assert.deepEqual(await reopenedRepositories.payments.get("attempt-1"), approved);

    await insertDraftOrder(reopened, "order-method", 2, 500);
    const methodAttempt = payment({ attemptId: "attempt-method", idempotencyKey: "idempotency-method", orderGuid: "order-method", provider: "voucher" });
    assert.equal(await reopenedRepositories.payments.insertIfUnblocked(methodAttempt), null);
    assert.equal(await reopenedRepositories.payments.compareAndUpdate(methodAttempt, { ...methodAttempt, state: "Approved", updatedAtIso: "2026-07-28T00:01:00.000Z" }), true);
    await reopened.run("INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)", ["wrong-method", "order-method", "card", 500, "attempt-method", "2026-07-28T00:01:00.000Z"]);
    assert.equal((await reopenedRepositories.payments.findBlocking("order-method"))?.attemptId, "attempt-method");

    await insertDraftOrder(reopened, "order-mismatch", 3, 500);
    await insertDraftOrder(reopened, "another-order", 4, 500);
    const mismatchAttempt = payment({ attemptId: "attempt-mismatch", idempotencyKey: "idempotency-mismatch", orderGuid: "order-mismatch" });
    assert.equal(await reopenedRepositories.payments.insertIfUnblocked(mismatchAttempt), null);
    assert.equal(await reopenedRepositories.payments.compareAndUpdate(mismatchAttempt, { ...mismatchAttempt, state: "Approved", updatedAtIso: "2026-07-28T00:01:00.000Z" }), true);
    await reopened.run("INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)", ["wrong-order", "another-order", "card", 500, "attempt-mismatch", "2026-07-28T00:01:00.000Z"]);
    assert.equal((await reopenedRepositories.payments.findBlocking("order-mismatch"))?.attemptId, "attempt-mismatch");

    await insertDraftOrder(reopened, "order-correct", 5, 500);
    const correctAttempt = payment({ attemptId: "attempt-correct", idempotencyKey: "idempotency-correct", orderGuid: "order-correct", provider: "linkly-cloud" });
    assert.equal(await reopenedRepositories.payments.insertIfUnblocked(correctAttempt), null);
    assert.equal(await reopenedRepositories.payments.compareAndUpdate(correctAttempt, { ...correctAttempt, state: "Approved", updatedAtIso: "2026-07-28T00:01:00.000Z" }), true);
    await reopened.run("INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)", ["correct", "order-correct", "card", 500, "attempt-correct", "2026-07-28T00:01:00.000Z"]);
    assert.equal(await reopenedRepositories.payments.findBlocking("order-correct"), null);
    await assert.rejects(
      () => reopened.run("INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)", ["duplicate", "order-correct", "card", 500, "attempt-correct", "2026-07-28T00:01:00.000Z"]),
      /UNIQUE constraint failed: order_tenders\.payment_attempt_id/,
    );

    // M44：真实 SQLite 必须先保存准确 tender 才允许 ACK marker；marker 是同一
    // attempt 的耐久状态，重开连接后仍能证明不该重放确认。
    await insertDraftOrder(reopened, "order-linkly-ack", 6, 500);
    const ackAttempt = payment({
      attemptId: "attempt-linkly-ack",
      idempotencyKey: "idempotency-linkly-ack",
      orderGuid: "order-linkly-ack",
      provider: "linkly-cloud",
      providerEnvironment: "production",
    });
    assert.equal(await reopenedRepositories.payments.insertIfUnblocked(ackAttempt), null);
    const ackApproved = { ...ackAttempt, state: "Approved" as const, updatedAtIso: "2026-07-28T00:03:00.000Z" };
    assert.equal(await reopenedRepositories.payments.compareAndUpdate(ackAttempt, ackApproved), true);
    const marker = reopenedRepositories.payments.markProviderAcknowledged;
    assert.ok(marker);
    assert.equal(await marker.call(reopenedRepositories.payments, ackApproved, "2026-07-28T00:03:01.000Z"), false);
    await reopened.run("INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)", ["ack-tender", "order-linkly-ack", "card", 500, "attempt-linkly-ack", "2026-07-28T00:03:00.000Z"]);
    assert.equal(await marker.call(reopenedRepositories.payments, ackApproved, "2026-07-28T00:03:01.000Z"), true);
    assert.equal((await reopenedRepositories.payments.get("attempt-linkly-ack"))?.providerAcknowledgedAtIso, "2026-07-28T00:03:01.000Z");
    assert.equal(await marker.call(reopenedRepositories.payments, ackApproved, "2026-07-28T00:03:02.000Z"), false);

    await insertDraftOrder(reopened, "order-linkly-declined", 7, 500);
    const declined = payment({ attemptId: "attempt-linkly-declined", idempotencyKey: "idempotency-linkly-declined", orderGuid: "order-linkly-declined", provider: "linkly-cloud", providerEnvironment: "production", state: "Declined", updatedAtIso: "2026-07-28T00:04:00.000Z" });
    // 直接插入终态只为验证 SQL marker gate；真实流程仍由 PaymentAttemptService 先 CAS 持久化。
    await reopened.run("INSERT INTO payment_attempts (attempt_id,idempotency_key,order_guid,provider,operation,amount_cents,state,checkout_id,payment_id,session_id,txn_ref,rfn,created_at_iso,updated_at_iso,last_error_code,provider_environment) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [declined.attemptId, declined.idempotencyKey, declined.orderGuid, declined.provider, declined.operation, declined.amount.cents, declined.state, null, null, null, null, null, declined.createdAtIso, declined.updatedAtIso, null, declined.providerEnvironment ?? null]);
    assert.equal(await marker.call(reopenedRepositories.payments, declined, "2026-07-28T00:04:01.000Z"), true);

    await insertDraftOrder(reopened, "order-linkly-legacy", 8, 500);
    const legacy = payment({ attemptId: "attempt-linkly-legacy", idempotencyKey: "idempotency-linkly-legacy", orderGuid: "order-linkly-legacy", provider: "linkly-cloud", state: "Declined", updatedAtIso: "2026-07-28T00:05:00.000Z" });
    await reopened.run("INSERT INTO payment_attempts (attempt_id,idempotency_key,order_guid,provider,operation,amount_cents,state,checkout_id,payment_id,session_id,txn_ref,rfn,created_at_iso,updated_at_iso,last_error_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [legacy.attemptId, legacy.idempotencyKey, legacy.orderGuid, legacy.provider, legacy.operation, legacy.amount.cents, legacy.state, null, null, null, null, null, legacy.createdAtIso, legacy.updatedAtIso, null]);
    assert.equal(await marker.call(reopenedRepositories.payments, legacy, "2026-07-28T00:05:01.000Z"), false);

    // 退货动作仍 processing 时，首笔已批准退款也必须能凭 allocation、不可变
    // binding 与受保护卡证据逐笔 ACK；不能等待整张 return action 才释放终端。
    await insertDraftOrder(reopened, "return-order-linkly", 9, 100);
    await reopened.run("INSERT INTO return_actions (action_id,request_fingerprint,return_order_guid,action_recovery_token,source_kind,total_refund_cents,online,store_code,device_code,cashier_id,cashier_name,session_epoch,supervisor_grant_id,plan_json,state,created_at_iso,completed_at_iso,updated_at_iso) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ["return-action-linkly", "fingerprint", "return-order-linkly", "return-token", "receipt", 100, 1, "S1", "IPAD1", "cashier-1", "Cashier", "epoch", null, "{}", "processing", "2026-07-28T00:06:00.000Z", null, "2026-07-28T00:06:00.000Z"]);
    await reopened.run("INSERT INTO payment_action_bindings (order_guid,action_id,request_signature,attempt_id,idempotency_key,created_at_iso,audit_actor_json) VALUES (?,?,?,?,?,?,?)", ["return-order-linkly", "external-return-linkly", "signature", "attempt-linkly-refund", "idempotency-linkly-refund", "2026-07-28T00:06:00.000Z", '{"requestingCashierId":"cashier-1","requestingCashierName":"Cashier","requestingUserGuid":null}']);
    await reopened.run("INSERT INTO payment_attempts (attempt_id,idempotency_key,order_guid,provider,operation,amount_cents,state,checkout_id,payment_id,session_id,txn_ref,rfn,provider_payload_ciphertext,created_at_iso,updated_at_iso,last_error_code,provider_environment) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ["attempt-linkly-refund", "idempotency-linkly-refund", "return-order-linkly", "linkly-cloud", "refund", -100, "Approved", null, null, "linkly-session", "sync-txn-1", null, new TextEncoder().encode('{"version":1,"voucherReservationToken":null,"cardSyncEvidence":null}'), "2026-07-28T00:06:00.000Z", "2026-07-28T00:06:00.000Z", null, "production"]);
    await reopened.run("INSERT INTO return_action_allocations (action_id,allocation_id,allocation_index,execution_kind,method,signed_amount_cents,capacity_id,original_order_guid,offline_evidence_id,offline_evidence_remaining_cents,external_attempt_id,external_attempt_kind,external_action_id,durable_attempt_id,status,protected_recovery_ciphertext,capacity_reservation_state,created_at_iso,updated_at_iso) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", ["return-action-linkly", "return-allocation-linkly", 0, "online-refund", "card", -100, null, "original-order", null, null, "external-return-linkly", "payment-provider", "external-return-linkly", "attempt-linkly-refund", "completed", null, "None", "2026-07-28T00:06:00.000Z", "2026-07-28T00:06:00.000Z"]);
    const refundAttempt = await reopenedRepositories.payments.get("attempt-linkly-refund");
    assert.ok(refundAttempt);
    // 空 envelope 不是卡支付证据，不能仅凭任意密文字节释放 Linkly server guard。
    assert.equal(await reopenedRepositories.payments.canProviderAcknowledged?.(refundAttempt), false);
    assert.equal(await marker.call(reopenedRepositories.payments, refundAttempt, "2026-07-28T00:06:01.000Z"), false);
    const refundEvidence = cardSyncEvidence({
      provider: "linkly-cloud",
      operation: "refund",
      processor: "ANZ",
      amountCents: 100,
    });
    // 即使 provider、退款类型和金额相同，另一笔交易的加密证据也不能放行。
    await reopened.run("UPDATE payment_attempts SET provider_payload_ciphertext = ? WHERE attempt_id = ?", [new TextEncoder().encode(JSON.stringify({ version: 1, voucherReservationToken: null, cardSyncEvidence: { ...refundEvidence, txnRef: "another-refund" } })), "attempt-linkly-refund"]);
    assert.equal(await reopenedRepositories.payments.canProviderAcknowledged?.(refundAttempt), false);
    assert.equal(await marker.call(reopenedRepositories.payments, refundAttempt, "2026-07-28T00:06:01.000Z"), false);
    assert.equal((await reopenedRepositories.payments.get("attempt-linkly-refund"))?.providerAcknowledgedAtIso ?? null, null);
    await reopened.run("UPDATE payment_attempts SET provider_payload_ciphertext = ? WHERE attempt_id = ?", [new TextEncoder().encode(JSON.stringify({ version: 1, voucherReservationToken: null, cardSyncEvidence: refundEvidence })), "attempt-linkly-refund"]);
    const provenRefundAttempt = await reopenedRepositories.payments.get("attempt-linkly-refund");
    assert.ok(provenRefundAttempt);
    assert.equal(await reopenedRepositories.payments.canProviderAcknowledged?.(provenRefundAttempt), true);
    assert.equal(await marker.call(reopenedRepositories.payments, provenRefundAttempt, "2026-07-28T00:06:01.000Z"), true);

    for (const state of ["Created", "Submitted", "Pending", "Unknown"] as const) {
      const orderGuid = `legacy-${state}`;
      const attemptId = `legacy-${state}`;
      await insertDraftOrder(reopened, orderGuid, 20 + ["Created", "Submitted", "Pending", "Unknown"].indexOf(state), 100);
      await reopened.run("INSERT INTO payment_attempts (attempt_id,idempotency_key,order_guid,provider,operation,amount_cents,state,checkout_id,payment_id,session_id,txn_ref,rfn,created_at_iso,updated_at_iso,last_error_code) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [attemptId, `key-${attemptId}`, orderGuid, "linkly-cloud", "purchase", 100, state, null, null, "legacy-session", "legacy-txn", null, "2026-07-28T00:07:00.000Z", "2026-07-28T00:07:00.000Z", null]);
      const current = await reopenedRepositories.payments.get(attemptId);
      assert.ok(current);
      const verify = reopenedRepositories.payments.verifyProviderEnvironment;
      assert.ok(verify);
      if (state === "Created") {
        assert.equal(await verify.call(reopenedRepositories.payments, current, "production"), false);
        assert.equal((await reopenedRepositories.payments.get(attemptId))?.providerEnvironment ?? null, null);
        continue;
      }
      // 所有错配都在数据库环境仍为 NULL 时验证，防止已有环境的短路掩盖 CAS 漏洞。
      const mismatches: readonly PaymentAttempt[] = [
        { ...current, references: { ...current.references, sessionId: "wrong-session" } },
        { ...current, references: { ...current.references, txnRef: "wrong-txn" } },
        { ...current, state: state === "Submitted" ? "Pending" : "Submitted" },
        { ...current, idempotencyKey: "wrong-key" },
        { ...current, orderGuid: "wrong-order" },
        { ...current, provider: "square" },
        { ...current, operation: "refund" },
        { ...current, amount: { ...current.amount, cents: 101 } },
      ];
      for (const mismatch of mismatches) {
        assert.equal(await verify.call(reopenedRepositories.payments, mismatch, "production"), false);
        assert.equal((await reopenedRepositories.payments.get(attemptId))?.providerEnvironment ?? null, null);
      }
      assert.equal(await verify.call(reopenedRepositories.payments, current, "production"), true);
      const frozen = await reopenedRepositories.payments.get(attemptId);
      assert.ok(frozen);
      assert.equal(frozen.providerEnvironment, "production");
      assert.equal(await verify.call(reopenedRepositories.payments, frozen, "sandbox"), false);
      assert.equal(await verify.call(reopenedRepositories.payments, current, "sandbox"), false);
      assert.equal((await reopenedRepositories.payments.get(attemptId))?.providerEnvironment, "production");
    }

    const stale = payment({ state: "Submitted", updatedAtIso: "2026-07-28T00:02:00.000Z" });
    assert.equal(await repositories.payments.compareAndUpdate(created, stale), false);
    assert.equal((await repositories.payments.get("attempt-1"))?.state, "Approved");
  } finally {
    await reopenedConnection?.close();
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：Created attempt 仅允许绑定 Draft/Completing 订单，缺单和所有完成态均失败关闭", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-payment-order-gate-"));
  const databasePath = join(folder, "payment-order-gate.db");
  const connection = new SystemSqliteConnection(databasePath);
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-gate",
      encryptor: {
        async encrypt(plaintext) { return new TextEncoder().encode(plaintext); },
        async decrypt(ciphertext) { return new TextDecoder().decode(ciphertext); },
      },
    });
    const cases = [
      ["Draft", true],
      ["Completing", true],
      ["CompletedLocal", false],
      ["PendingSync", false],
      ["Syncing", false],
      ["Synced", false],
      ["Blocked403", false],
      ["Rejected", false],
    ] as const satisfies readonly (readonly [LocalOrderState, boolean])[];

    for (const [index, [state, allowed]] of cases.entries()) {
      const orderGuid = `order-gate-${state}`;
      const attemptId = `attempt-gate-${state}`;
      await insertDraftOrder(connection, orderGuid, index + 100, 500, state);
      const candidate = payment({
        attemptId,
        idempotencyKey: `idempotency-gate-${state}`,
        orderGuid,
      });

      if (allowed) {
        assert.equal(await repositories.payments.insertIfUnblocked(candidate), null);
      } else {
        await assert.rejects(
          () => repositories.payments.insertIfUnblocked(candidate),
          /Draft or Completing local order/,
        );
      }
      assert.equal(
        await countAttempts(connection, attemptId),
        allowed ? 1 : 0,
        `${state} must ${allowed ? "" : "not "}persist a Created attempt`,
      );
    }

    const missing = payment({
      attemptId: "attempt-gate-missing",
      idempotencyKey: "idempotency-gate-missing",
      orderGuid: "order-gate-missing",
    });
    await assert.rejects(
      () => repositories.payments.insertIfUnblocked(missing),
      /Draft or Completing local order/,
    );
    assert.equal(await countAttempts(connection, missing.attemptId), 0);
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite 竞态：订单完成先提交时，Created attempt 持久门拒绝且外部支付调用保持为零", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-payment-race-"));
  const databasePath = join(folder, "payment-race.db");
  const connection = new SystemSqliteConnection(databasePath);
  let releaseEncryption!: () => void;
  let reportEncryptionStarted!: () => void;
  const encryptionStarted = new Promise<void>((resolve) => {
    reportEncryptionStarted = resolve;
  });
  const encryptionMayFinish = new Promise<void>((resolve) => {
    releaseEncryption = resolve;
  });

  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await insertDraftOrder(connection, "order-race", 200, 500, "Draft");
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-race",
      encryptor: {
        async encrypt(plaintext) {
          reportEncryptionStarted();
          await encryptionMayFinish;
          return new TextEncoder().encode(plaintext);
        },
        async decrypt(ciphertext) { return new TextDecoder().decode(ciphertext); },
      },
    });
    let externalPaymentCalls = 0;
    const startPayment = async (): Promise<void> => {
      await repositories.payments.insertIfUnblocked(payment({
        attemptId: "attempt-race",
        idempotencyKey: "idempotency-race",
        orderGuid: "order-race",
        provider: "voucher",
        references: {
          checkoutId: null,
          paymentId: null,
          sessionId: null,
          txnRef: null,
          rfn: null,
          voucherReservationToken: "reservation-race",
        },
      }));
      externalPaymentCalls += 1;
    };

    const paymentStart = startPayment();
    await encryptionStarted;
    await connection.withExclusiveTransaction(async (transaction) => {
      const completing = await transaction.run(
        "UPDATE local_orders SET state = 'Completing' WHERE order_guid = ? AND state = 'Draft'",
        ["order-race"],
      );
      const completed = await transaction.run(
        "UPDATE local_orders SET state = 'PendingSync' WHERE order_guid = ? AND state = 'Completing'",
        ["order-race"],
      );
      assert.equal(completing.changes, 1);
      assert.equal(completed.changes, 1);
    });
    releaseEncryption();

    await assert.rejects(paymentStart, /Draft or Completing local order/);
    assert.equal(await countAttempts(connection, "attempt-race"), 0);
    assert.equal(externalPaymentCalls, 0);
  } finally {
    releaseEncryption();
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：订单读取只从同订单 Approved attempt 恢复可证明的支付引用", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-order-tender-db-"));
  const databasePath = join(folder, "order-tender.db");
  const connection = new SystemSqliteConnection(databasePath);
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    const encryptor = {
      async encrypt(plaintext: string) { return new TextEncoder().encode(plaintext); },
      async decrypt(ciphertext: Uint8Array) { return new TextDecoder().decode(ciphertext); },
    };
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-tender",
      encryptor,
    });

    await insertDraftOrder(connection, "order-square-sale", 10, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-square-sale",
      orderGuid: "order-square-sale",
      provider: "square",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      paymentId: "payment-stable-1",
      receiptCiphertext: new TextEncoder().encode("PAN 4111111111111111"),
    });
    await insertTender(connection, "tender-square-sale", "order-square-sale", "card", 500, "attempt-square-sale");
    assert.equal(
      (await repositories.orders.getByGuid("order-square-sale"))?.tenders[0]?.reference,
      "SQ:payment-stable-1",
    );

    await insertDraftOrder(connection, "order-square-refund", 11, -500);
    // DB/committer 的退款账本使用负分币；PaymentAttemptService/Provider 尚待上游统一
    // operation-aware 符号与 provider 绝对值，本用例只证明落库后的引用恢复，不代表端到端退款已开放。
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-square-refund",
      orderGuid: "order-square-refund",
      provider: "square",
      operation: "refund",
      amountCents: -500,
      state: "Approved",
      paymentId: "payment-original",
      responseCode: "refund-1",
    });
    await insertTender(connection, "tender-square-refund", "order-square-refund", "card", -500, "attempt-square-refund");
    // 退款的引用不在这里给：Square 的退款号只在加密的卡证据里，响应码不是退款号。
    // 上传前由订单同步解析器从卡证据生成（见 sqlite-order-sync-material 的测试）。
    assert.equal(
      (await repositories.orders.getByGuid("order-square-refund"))?.tenders[0]?.reference,
      null,
    );

    await insertDraftOrder(connection, "order-missing-reference", 12, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-missing-reference",
      orderGuid: "order-missing-reference",
      provider: "square",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      paymentId: null,
      receiptCiphertext: new TextEncoder().encode("receipt must never become a reference"),
    });
    await insertTender(connection, "tender-missing-reference", "order-missing-reference", "card", 500, "attempt-missing-reference");
    assert.equal(
      (await repositories.orders.getByGuid("order-missing-reference"))?.tenders[0]?.reference,
      null,
    );

    await insertDraftOrder(connection, "order-pending-attempt", 13, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-pending",
      orderGuid: "order-pending-attempt",
      provider: "square",
      operation: "purchase",
      amountCents: 500,
      state: "Pending",
      paymentId: "payment-must-not-hydrate",
    });
    await insertTender(connection, "tender-pending", "order-pending-attempt", "card", 500, "attempt-pending");
    assert.equal(
      (await repositories.orders.getByGuid("order-pending-attempt"))?.tenders[0]?.reference,
      null,
    );

    await insertDraftOrder(connection, "order-attempt-owner", 14, 500);
    await insertDraftOrder(connection, "order-cross-binding", 15, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-cross-order",
      orderGuid: "order-attempt-owner",
      provider: "square",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      paymentId: "payment-cross-order",
    });
    await insertTender(connection, "tender-cross-order", "order-cross-binding", "card", 500, "attempt-cross-order");
    assert.equal(
      (await repositories.orders.getByGuid("order-cross-binding"))?.tenders[0]?.reference,
      null,
    );
    await assert.rejects(
      () => insertTender(connection, "tender-duplicate-binding", "order-attempt-owner", "card", 500, "attempt-cross-order"),
      /UNIQUE constraint failed: order_tenders\.payment_attempt_id/,
    );

    await insertDraftOrder(connection, "order-linkly-gated", 16, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-linkly-gated",
      orderGuid: "order-linkly-gated",
      provider: "linkly-cloud",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      sessionId: "session-1",
      txnRef: "txn-1",
      rfn: "rfn-1",
    });
    await insertTender(connection, "tender-linkly-gated", "order-linkly-gated", "card", 500, "attempt-linkly-gated");
    assert.equal(
      (await repositories.orders.getByGuid("order-linkly-gated"))?.tenders[0]?.reference,
      null,
    );

    await insertDraftOrder(connection, "order-voucher-gated", 17, 500);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-voucher-gated",
      orderGuid: "order-voucher-gated",
      provider: "voucher",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      providerPayloadCiphertext: new TextEncoder().encode(JSON.stringify({
        voucherReservationToken: "vpr_attempt_voucher_gated",
      })),
    });
    await insertTender(connection, "tender-voucher-gated", "order-voucher-gated", "voucher", 500, "attempt-voucher-gated");
    assert.deepEqual(
      (await repositories.orders.getByGuid("order-voucher-gated"))?.tenders[0],
      {
        tenderGuid: "tender-voucher-gated",
        method: "voucher",
        amount: { currency: "AUD", cents: 500 },
        reference: null,
        reservationToken: null,
      },
    );
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：支付 CAS 原子合并卡同步证据并保持公开 PaymentAttempt 脱敏", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-payment-protected-cas-"));
  const databasePath = join(folder, "payment-protected-cas.db");
  const connection = new SystemSqliteConnection(databasePath);
  const encryptor = {
    async encrypt(plaintext: string) {
      return new TextEncoder().encode(plaintext);
    },
    async decrypt(ciphertext: Uint8Array) {
      return new TextDecoder().decode(ciphertext);
    },
  };
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await insertDraftOrder(connection, "order-protected", 300, 500);
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-protected",
      encryptor,
    });
    const reader = new SqlitePaymentProtectedMaterialReader(
      connection,
      encryptor,
    );
    const created = payment({
      attemptId: "attempt-protected",
      idempotencyKey: "idempotency-protected",
      orderGuid: "order-protected",
      references: {
        checkoutId: null,
        paymentId: null,
        sessionId: null,
        txnRef: null,
        rfn: null,
        voucherReservationToken: "reservation-protected",
      },
    });
    assert.equal(await repositories.payments.insertIfUnblocked(created), null);
    assert.deepEqual(
      await readProtectedPayload(connection, encryptor, created.attemptId),
      {
        version: 1,
        voucherReservationToken: "reservation-protected",
        cardSyncEvidence: null,
      },
    );

    const evidence = cardSyncEvidence({
      txnRef: "sync-txn-protected",
      authCode: "AUTH-PROTECTED",
      maskedCardNumber: "411111******1111",
    });
    const approved = payment({
      ...created,
      state: "Approved",
      updatedAtIso: "2026-07-28T00:01:00.000Z",
      references: {
        ...created.references,
        paymentId: "square-payment-protected",
      },
    });
    assert.equal(
      await repositories.payments.compareAndUpdate(
        created,
        approved,
        evidence,
      ),
      true,
    );
    assert.deepEqual(
      await readProtectedPayload(connection, encryptor, created.attemptId),
      {
        version: 1,
        voucherReservationToken: "reservation-protected",
        cardSyncEvidence: evidence,
      },
    );

    const publicAttempt = await repositories.payments.get(created.attemptId);
    assert.equal(publicAttempt?.references.voucherReservationToken, "reservation-protected");
    assert.equal(publicAttempt === null ? false : "cardSyncEvidence" in publicAttempt, false);
    assert.equal(JSON.stringify(publicAttempt).includes("AUTH-PROTECTED"), false);
    const publicBlockingAttempt = await repositories.payments.findBlocking(
      created.orderGuid,
    );
    assert.equal(
      publicBlockingAttempt === null
        ? false
        : "cardSyncEvidence" in publicBlockingAttempt,
      false,
    );
    assert.equal(
      JSON.stringify(publicBlockingAttempt).includes("AUTH-PROTECTED"),
      false,
    );
    assert.deepEqual(
      await reader.read({
        attemptId: created.attemptId,
        orderGuid: created.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      evidence,
    );

    const preserved = {
      ...approved,
      updatedAtIso: "2026-07-28T00:02:00.000Z",
    };
    assert.equal(
      await repositories.payments.compareAndUpdate(approved, preserved),
      true,
    );
    assert.deepEqual(
      await reader.read({
        attemptId: created.attemptId,
        orderGuid: created.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      evidence,
    );

    const replacement = cardSyncEvidence({
      txnRef: "sync-txn-must-not-win",
      authCode: "AUTH-MUST-NOT-WIN",
    });
    assert.equal(
      await repositories.payments.compareAndUpdate(
        approved,
        {
          ...approved,
          updatedAtIso: "2026-07-28T00:03:00.000Z",
        },
        replacement,
      ),
      false,
    );
    assert.deepEqual(
      await reader.read({
        attemptId: created.attemptId,
        orderGuid: created.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      evidence,
    );

    await insertDraftOrder(connection, "order-stale-evidence", 301, 500);
    const noEvidence = payment({
      attemptId: "attempt-stale-evidence",
      idempotencyKey: "idempotency-stale-evidence",
      orderGuid: "order-stale-evidence",
    });
    assert.equal(await repositories.payments.insertIfUnblocked(noEvidence), null);
    assert.equal(
      await repositories.payments.compareAndUpdate(
        { ...noEvidence, updatedAtIso: "2026-07-28T00:00:01.000Z" },
        {
          ...noEvidence,
          state: "Approved",
          updatedAtIso: "2026-07-28T00:01:00.000Z",
        },
        evidence,
      ),
      false,
    );
    assert.equal(
      await reader.read({
        attemptId: noEvidence.attemptId,
        orderGuid: noEvidence.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      null,
    );

    const forgedExpected = {
      ...noEvidence,
      orderGuid: "order-forged-caller",
    };
    assert.equal(
      await repositories.payments.compareAndUpdate(
        forgedExpected,
        {
          ...forgedExpected,
          state: "Approved",
          updatedAtIso: "2026-07-28T00:03:00.000Z",
        },
        evidence,
      ),
      false,
    );
    assert.equal(
      await reader.read({
        attemptId: noEvidence.attemptId,
        orderGuid: noEvidence.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      null,
    );
    assert.equal(
      await reader.read({
        attemptId: "attempt-does-not-exist",
        orderGuid: "order-does-not-exist",
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      null,
    );

    const approvedWithoutEvidence = {
      ...noEvidence,
      state: "Approved" as const,
      updatedAtIso: "2026-07-28T00:04:00.000Z",
    };
    await assert.rejects(
      () => repositories.payments.compareAndUpdate(
        noEvidence,
        approvedWithoutEvidence,
        {
          ...evidence,
          pan: "4111111111111111",
        } as CardSyncEvidenceV1,
      ),
      /unsupported field: pan/,
    );
    await assert.rejects(
      () => repositories.payments.compareAndUpdate(
        noEvidence,
        approvedWithoutEvidence,
        {
          ...evidence,
          rawPayload: { approved: true },
        } as CardSyncEvidenceV1,
      ),
      /unsupported field: rawPayload/,
    );
    await assert.rejects(
      () => repositories.payments.compareAndUpdate(
        noEvidence,
        approvedWithoutEvidence,
        {
          ...evidence,
          responseText: "{\"approved\":true,\"pan\":\"4111111111111111\"}",
        },
      ),
      /unmasked PAN/,
    );
    await assert.rejects(
      () => repositories.payments.compareAndUpdate(
        noEvidence,
        approvedWithoutEvidence,
        {
          ...evidence,
          maskedCardNumber: "4111111111111111",
        },
      ),
      /masked card number is invalid/,
    );
    assert.equal(
      await reader.read({
        attemptId: noEvidence.attemptId,
        orderGuid: noEvidence.orderGuid,
        provider: "square",
        operation: "purchase",
        amountCents: 500,
      }),
      null,
    );
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：legacy 券 token 可读，并在下一次 CAS 升级为 voucher 与卡证据并存的 v1 envelope", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-payment-protected-legacy-"));
  const databasePath = join(folder, "payment-protected-legacy.db");
  const connection = new SystemSqliteConnection(databasePath);
  const encryptor = {
    async encrypt(plaintext: string) {
      return new TextEncoder().encode(plaintext);
    },
    async decrypt(ciphertext: Uint8Array) {
      return new TextDecoder().decode(ciphertext);
    },
  };
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await insertDraftOrder(connection, "order-legacy-protected", 302, -700);
    await insertPaymentAttemptRow(connection, {
      attemptId: "attempt-legacy-protected",
      orderGuid: "order-legacy-protected",
      provider: "square",
      operation: "refund",
      amountCents: -700,
      state: "Created",
      providerPayloadCiphertext: new TextEncoder().encode(JSON.stringify({
        voucherReservationToken: "reservation-legacy",
      })),
    });
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-legacy",
      encryptor,
    });
    const reader = new SqlitePaymentProtectedMaterialReader(
      connection,
      encryptor,
    );
    const legacy = await repositories.payments.get("attempt-legacy-protected");
    assert.ok(legacy);
    assert.equal(legacy.references.voucherReservationToken, "reservation-legacy");
    assert.equal(
      await reader.read({
        attemptId: legacy.attemptId,
        orderGuid: legacy.orderGuid,
        provider: "square",
        operation: "refund",
        amountCents: -700,
      }),
      null,
    );

    const evidence = cardSyncEvidence({
      operation: "refund",
      amountCents: 700,
      txnRef: "legacy-refund-txn",
      refundReference: "legacy-refund-reference",
    });
    const approved = {
      ...legacy,
      state: "Approved" as const,
      updatedAtIso: "2026-07-28T00:02:00.000Z",
    };
    assert.equal(
      await repositories.payments.compareAndUpdate(
        legacy,
        approved,
        evidence,
      ),
      true,
    );
    assert.deepEqual(
      await readProtectedPayload(
        connection,
        encryptor,
        legacy.attemptId,
      ),
      {
        version: 1,
        voucherReservationToken: "reservation-legacy",
        cardSyncEvidence: evidence,
      },
    );
    assert.deepEqual(
      await reader.read({
        attemptId: legacy.attemptId,
        orderGuid: legacy.orderGuid,
        provider: "square",
        operation: "refund",
        amountCents: -700,
      }),
      evidence,
    );
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：M52 已移交的异常刷卡不再挡任何 provider 的下一单，未移交仍挡", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-m52-unblock-"));
  const databasePath = join(folder, "payment.db");
  const connection = new SystemSqliteConnection(databasePath);
  try {
    // 先停在 M51，确认旧行为：已移交的同 provider 异常记录会挡住下一单。
    await connection.exec(
      POS_DATABASE_MIGRATIONS
        .filter((migration) => migration.version <= 51)
        .map((migration) => migration.sql)
        .join("\n"),
    );
    const orders = ["m52-unknown", "m52-next", "m52-next-linkly"];
    for (const [index, orderGuid] of orders.entries()) {
      await insertDraftOrder(connection, orderGuid, index + 1, 500);
      await connection.run(
        `INSERT INTO payment_order_draft_bindings (
          draft_id, request_fingerprint, pricing_state_json, order_guid,
          store_code, device_code, state, created_at_iso
        ) VALUES (?, ?, ?, ?, 'S1', 'IPAD1', 'Active', ?)`,
        [`draft-${orderGuid}`, `fingerprint-${orderGuid}`, "{}", orderGuid, "2026-07-28T00:00:00.000Z"],
      );
    }
    await insertPaymentAttemptRow(connection, {
      attemptId: "m52-unknown-attempt",
      orderGuid: "m52-unknown",
      provider: "square",
      operation: "purchase",
      amountCents: 500,
      state: "Unknown",
    });
    const nextSquare = {
      attemptId: "m52-next-square",
      orderGuid: "m52-next",
      provider: "square" as const,
      operation: "purchase" as const,
      amountCents: 500,
      state: "Created" as const,
    };
    // 未移交：同一设备真并发的防线保留。
    await assert.rejects(() => insertPaymentAttemptRow(connection, nextSquare), /PAYMENT_TERMINAL_BLOCKING_ATTEMPT_EXISTS/);
    await connection.run(
      `INSERT INTO payment_recovery_cases (
        record_id, order_guid, attempt_id, store_code, device_code, state,
        is_parked, park_action_id, opened_at_iso, updated_at_iso
      ) VALUES ('m52-case', 'm52-unknown', 'm52-unknown-attempt', 'S1', 'IPAD1', 'pending', 1, 'm52-park', ?, ?)`,
      ["2026-07-28T00:02:00.000Z", "2026-07-28T00:02:00.000Z"],
    );
    // M51：已移交但同为 square，仍按“同一物理通道”失败关闭。
    await assert.rejects(() => insertPaymentAttemptRow(connection, nextSquare), /PAYMENT_TERMINAL_BLOCKING_ATTEMPT_EXISTS/);

    const M52 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 52);
    assert.ok(M52);
    await connection.exec(M52.sql);

    // M52：已移交的记录不再挡同 provider 的下一单。
    await insertPaymentAttemptRow(connection, nextSquare);
    await connection.run("UPDATE payment_attempts SET state = 'Cancelled' WHERE attempt_id = 'm52-next-square'");
    // 其它 provider 同样放行。
    await insertPaymentAttemptRow(connection, {
      attemptId: "m52-next-linkly",
      orderGuid: "m52-next-linkly",
      provider: "linkly-cloud",
      operation: "purchase",
      amountCents: 500,
      state: "Created",
    });
    assert.equal(await countAttempts(connection, "m52-next-linkly"), 1);
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：M58 已完成的 Zeller 销售不再挡下一单，批准了却没入单的仍挡", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-m58-zeller-blocking-"));
  const databasePath = join(folder, "payment.db");
  const connection = new SystemSqliteConnection(databasePath);
  try {
    // 先停在 M57，确认问题确实存在：正常完成的 Zeller 销售被当成「批准了但没入单」，挡住下一单。
    await connection.exec(
      POS_DATABASE_MIGRATIONS
        .filter((migration) => migration.version <= 57)
        .map((migration) => migration.sql)
        .join("\n"),
    );
    const orders = ["m58-zeller-done", "m58-next", "m58-zeller-orphan", "m58-after-orphan"];
    for (const [index, orderGuid] of orders.entries()) {
      await insertDraftOrder(connection, orderGuid, index + 1, 500);
      // 订单完成后草稿绑定仍是 Active，这正是「已消费」判断不可缺少的原因。
      await connection.run(
        `INSERT INTO payment_order_draft_bindings (
          draft_id, request_fingerprint, pricing_state_json, order_guid,
          store_code, device_code, state, created_at_iso
        ) VALUES (?, ?, ?, ?, 'S1', 'IPAD1', 'Active', ?)`,
        [`draft-${orderGuid}`, `fingerprint-${orderGuid}`, "{}", orderGuid, "2026-07-28T00:00:00.000Z"],
      );
    }
    await insertPaymentAttemptRow(connection, {
      attemptId: "m58-zeller-done-attempt",
      orderGuid: "m58-zeller-done",
      provider: "zeller",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
      txnRef: "HBZ-799287a33dc24df1bca3d33eea19b35a",
      paymentId: "65c4b343-03e6-49ef-a54d-012e3f2c222c",
    });
    await connection.run(
      "INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)",
      ["m58-zeller-done-tender", "m58-zeller-done", "card", 500, "m58-zeller-done-attempt", "2026-07-28T00:01:00.000Z"],
    );
    const nextSquare = {
      attemptId: "m58-next-square",
      orderGuid: "m58-next",
      provider: "square" as const,
      operation: "purchase" as const,
      amountCents: 500,
      state: "Created" as const,
    };
    await assert.rejects(() => insertPaymentAttemptRow(connection, nextSquare), /PAYMENT_TERMINAL_BLOCKING_ATTEMPT_EXISTS/);

    const M52 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 52);
    const M58 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 58);
    assert.ok(M52);
    assert.ok(M58);
    // M58 与 M52 只差刷卡通道列表里的 zeller，其余逐字相同。
    assert.equal(M58.sql.replaceAll(", 'zeller'", ""), M52.sql);
    assert.equal(M58.sql.split("'zeller'").length - 1, 2);
    await connection.exec(M58.sql);
    assert.deepEqual(
      (await connection.getAll<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_payment_attempts_single_terminal_blocking_%' ORDER BY name",
      )).map((row) => row.name),
      [
        "trg_payment_attempts_single_terminal_blocking_insert",
        "trg_payment_attempts_single_terminal_blocking_update",
      ],
    );

    // M58：已入单的 Zeller 销售不再挡下一单；insert 和 update 两个触发器都要放行。
    await insertPaymentAttemptRow(connection, nextSquare);
    await connection.run("UPDATE payment_attempts SET state = 'Submitted' WHERE attempt_id = 'm58-next-square'");
    await connection.run("UPDATE payment_attempts SET state = 'Cancelled' WHERE attempt_id = 'm58-next-square'");

    // 仓储层的同一条判断（发起付款前先查有没有阻塞）也要认识 zeller。
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-m58",
      encryptor: {
        async encrypt(plaintext: string) { return new TextEncoder().encode(plaintext); },
        async decrypt(ciphertext: Uint8Array) { return new TextDecoder().decode(ciphertext); },
      },
    });
    assert.equal(await repositories.payments.findBlocking("m58-zeller-done"), null);

    // 批准了却没有入单的 Zeller 付款（钱收了、单没建）必须继续挡住下一单，不能因为认识了 zeller 就放过。
    await insertPaymentAttemptRow(connection, {
      attemptId: "m58-zeller-orphan-attempt",
      orderGuid: "m58-zeller-orphan",
      provider: "zeller",
      operation: "purchase",
      amountCents: 500,
      state: "Approved",
    });
    assert.equal(
      (await repositories.payments.findBlocking("m58-zeller-orphan"))?.attemptId,
      "m58-zeller-orphan-attempt",
    );
    await assert.rejects(
      () => insertPaymentAttemptRow(connection, {
        attemptId: "m58-after-orphan-attempt",
        orderGuid: "m58-after-orphan",
        provider: "zeller",
        operation: "purchase",
        amountCents: 500,
        state: "Created",
      }),
      /PAYMENT_TERMINAL_BLOCKING_ATTEMPT_EXISTS/,
    );
    // 金额对不上的入单记录不算已消费。
    await connection.run(
      "INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)",
      ["m58-zeller-orphan-wrong", "m58-zeller-orphan", "card", 499, "m58-zeller-orphan-attempt", "2026-07-28T00:02:00.000Z"],
    );
    assert.equal(
      (await repositories.payments.findBlocking("m58-zeller-orphan"))?.attemptId,
      "m58-zeller-orphan-attempt",
    );
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：M53 Square 退款 PENDING 批准时同事务登记结算跟踪，按状态机推进且不可删除", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-m53-refund-settlement-"));
  const databasePath = join(folder, "payment.db");
  const connection = new SystemSqliteConnection(databasePath);
  try {
    await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
    await insertDraftOrder(connection, "m53-return-pending", 1, 500);
    await insertDraftOrder(connection, "m53-return-completed", 2, 500);
    const encryptor = {
      async encrypt(plaintext: string) { return new TextEncoder().encode(plaintext); },
      async decrypt(ciphertext: Uint8Array) { return new TextDecoder().decode(ciphertext); },
    };
    const repositories = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-m53",
      encryptor,
    });
    const refundEvidence = (refundId: string, responseText: string) => ({
      version: 1 as const, provider: "square" as const, operation: "refund" as const, processor: "Square" as const,
      txnRef: "payment-original", authCode: null, cardType: null, cardBin: null, maskedCardNumber: null,
      merchantId: null, responseCode: null, responseText, stan: null, bankDateTimeIso: null,
      amountCents: 500, refundReference: refundId,
    });
    const approveRefund = async (orderGuid: string, refundId: string, responseCode: string | null, responseText: string) => {
      const created = payment({
        attemptId: `${orderGuid}-attempt`,
        idempotencyKey: `${orderGuid}-idempotency`,
        orderGuid,
        operation: "refund",
        amount: { currency: "AUD", cents: -500 },
        references: { checkoutId: null, paymentId: "payment-original", sessionId: null, txnRef: null, rfn: null, voucherReservationToken: null },
        providerEnvironment: "Sandbox",
      });
      assert.equal(await repositories.payments.insertIfUnblocked(created), null);
      const submitted = { ...created, state: "Submitted" as const, updatedAtIso: "2026-07-28T00:00:01.000Z" };
      assert.equal(await repositories.payments.compareAndUpdate(created, submitted), true);
      const approved = { ...submitted, state: "Approved" as const, updatedAtIso: "2026-07-28T00:00:02.000Z", responseCode };
      assert.equal(await repositories.payments.compareAndUpdate(submitted, approved, refundEvidence(refundId, responseText)), true);
      return approved;
    };

    const pendingAttempt = await approveRefund("m53-return-pending", "refund-pending", "SQUARE_REFUND_PENDING", "PENDING");
    // 当场 COMPLETED 的退款不需要跟踪。
    await approveRefund("m53-return-completed", "refund-completed", null, "COMPLETED");

    const store = new SqliteSquareRefundSettlementStore(connection, encryptor, () => "2026-07-28T01:00:00.000Z");
    const scope = { storeCode: "S1", deviceCode: "IPAD1" };
    const listed = await store.list(scope);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.attemptId, pendingAttempt.attemptId);
    assert.equal(listed[0]?.returnOrderGuid, "m53-return-pending");
    assert.equal(listed[0]?.amountCents, 500);
    assert.equal(listed[0]?.status, "settling");
    assert.equal(listed[0]?.providerEnvironment, "Sandbox");
    assert.equal(await store.readRefundId(pendingAttempt.attemptId), "refund-pending");
    assert.equal(await store.list({ storeCode: "S1", deviceCode: "OTHER" }).then((rows) => rows.length), 0);

    assert.equal(await store.recordObservation(pendingAttempt.attemptId, { kind: "check-failed", errorCode: "SQUARE_HTTP_502" }), true);
    assert.equal((await store.listSettling(scope))[0]?.lastErrorCode, "SQUARE_HTTP_502");
    assert.equal(await store.recordObservation(pendingAttempt.attemptId, { kind: "rejected", squareStatus: "REJECTED" }), true);
    assert.equal(await store.countUnresolvedRejected(scope), 1);
    assert.equal((await store.listSettling(scope)).length, 0);
    // 终态之后的迟到检查不能覆盖结论。
    assert.equal(await store.recordObservation(pendingAttempt.attemptId, { kind: "settled", squareStatus: "COMPLETED" }), false);

    const actor = { cashierId: "supervisor-1", cashierName: "Supervisor", userGuid: "supervisor-guid", storeCode: "S1", deviceCode: "IPAD1" };
    await assert.rejects(
      () => store.resolveRejected({ ...scope, attemptId: pendingAttempt.attemptId, note: "   ", actor }),
      /SQUARE_REFUND_SETTLEMENT_NOTE_REQUIRED/,
    );
    const resolved = await store.resolveRejected({ ...scope, attemptId: pendingAttempt.attemptId, note: "Refunded $5.00 cash", actor });
    assert.equal(resolved.status, "refunded-otherwise");
    assert.equal(resolved.resolutionNote, "Refunded $5.00 cash");
    assert.equal(await store.countUnresolvedRejected(scope), 0);
    await assert.rejects(
      () => store.resolveRejected({ ...scope, attemptId: pendingAttempt.attemptId, note: "again", actor }),
      /SQUARE_REFUND_SETTLEMENT_NOT_REJECTED/,
    );
    await assert.rejects(
      () => connection.run("UPDATE square_refund_settlements SET status = 'settling' WHERE attempt_id = ?", [pendingAttempt.attemptId]),
      /SQUARE_REFUND_SETTLEMENT_INVALID_TRANSITION/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM square_refund_settlements WHERE attempt_id = ?", [pendingAttempt.attemptId]),
      /SQUARE_REFUND_SETTLEMENT_IMMUTABLE/,
    );
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("真实 SQLite：M63 升级前的付款引用号为空；新付款的引用号只在插入时写一次，状态更新不改它", async () => {
  const folder = mkdtempSync(join(tmpdir(), "hb-pos-m63-request-reference-"));
  const connection = new SystemSqliteConnection(join(folder, "payment.db"));
  try {
    const m63 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 63);
    assert.ok(m63);
    await connection.exec(
      POS_DATABASE_MIGRATIONS.filter((migration) => migration.version < 63).map((migration) => migration.sql).join("\n"),
    );
    await insertDraftOrder(connection, "m63-legacy", 1, 500);
    await insertDraftOrder(connection, "m63-direct", 2, 500);
    await connection.run(
      "INSERT INTO payment_attempts (attempt_id,idempotency_key,order_guid,provider,operation,amount_cents,state,created_at_iso,updated_at_iso,provider_environment) VALUES (?,?,?,?,?,?,?,?,?,?)",
      ["m63-legacy-attempt", "m63-legacy-key", "m63-legacy", "square", "purchase", 500, "Submitted", "2026-07-28T00:00:00.000Z", "2026-07-28T00:00:00.000Z", "Production"],
    );
    await connection.exec(m63.sql);

    const { payments } = createSqliteRepositories(connection, {
      nowIso: () => "2026-07-28T00:00:00.000Z",
      createLeaseId: () => "lease-m63",
      encryptor: {
        async encrypt(plaintext: string) { return new TextEncoder().encode(plaintext); },
        async decrypt(ciphertext: Uint8Array) { return new TextDecoder().decode(ciphertext); },
      },
    });
    const legacy = await payments.get("m63-legacy-attempt");
    assert.ok(legacy);
    assert.equal("providerRequestReference" in legacy, false);
    const reference = "POS_1042_0047-89bd9d8d69a248038f8d830ec6";
    const created = payment({
      attemptId: "m63-direct-attempt",
      idempotencyKey: "m63-direct-key",
      orderGuid: "m63-direct",
      providerEnvironment: "Production",
      providerRequestReference: reference,
    });
    // 引用号不合规的记录不能落库，避免恢复时发出和首次不一样的内容。
    await assert.rejects(payments.insertIfUnblocked({ ...created, providerRequestReference: "x".repeat(41) }), /request reference is invalid/);
    // 旧付款没有结果前挡住同一台终端的下一笔；先结束它。
    assert.equal(
      await payments.compareAndUpdate(legacy, { ...legacy, state: "Cancelled", updatedAtIso: "2026-07-28T00:00:01.000Z" }),
      true,
    );
    assert.equal(await payments.insertIfUnblocked(created), null);
    const stored = await payments.get(created.attemptId);
    assert.equal(stored?.providerRequestReference, reference);
    const submitted = { ...created, state: "Submitted" as const, updatedAtIso: "2026-07-28T00:00:02.000Z", providerRequestReference: "changed" };
    assert.equal(await payments.compareAndUpdate(created, submitted), true);
    const updated = await payments.get(created.attemptId);
    assert.equal(updated?.state, "Submitted");
    assert.equal(updated.providerRequestReference, reference);
    assert.equal(updated.references.txnRef, null, "订单上传要求 Square 付款的 txn_ref 为空");
  } finally {
    await connection.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

async function insertDraftOrder(
  connection: SqliteConnectionPort,
  orderGuid: string,
  sequence: number,
  amountCents: number,
  state: LocalOrderState = "Draft",
): Promise<void> {
  await connection.run(
    "INSERT INTO local_orders (order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name, sold_at_iso, state, total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [orderGuid, sequence, "S1", "IPAD1", "cashier-1", "Cashier", "2026-07-28T00:00:00.000Z", state, amountCents, 0, amountCents, null, "2026-07-28T00:00:00.000Z", "2026-07-28T00:00:00.000Z"],
  );
}

async function countAttempts(
  connection: SqliteConnectionPort,
  attemptId: string,
): Promise<number> {
  const row = await connection.getFirst<{ count: number }>(
    "SELECT COUNT(*) AS count FROM payment_attempts WHERE attempt_id = ?",
    [attemptId],
  );
  return Number(row?.count ?? 0);
}

async function insertPaymentAttemptRow(
  connection: SqliteConnectionPort,
  input: Readonly<{
    attemptId: string;
    orderGuid: string;
    provider: PaymentAttempt["provider"];
    operation: PaymentAttempt["operation"];
    amountCents: number;
    state: PaymentAttempt["state"];
    paymentId?: string | null;
    sessionId?: string | null;
    txnRef?: string | null;
    rfn?: string | null;
    providerPayloadCiphertext?: Uint8Array | null;
    receiptCiphertext?: Uint8Array | null;
    responseCode?: string | null;
  }>,
): Promise<void> {
  await connection.run(
    `INSERT INTO payment_attempts (
      attempt_id, idempotency_key, order_guid, provider, operation, amount_cents,
      state, checkout_id, payment_id, session_id, txn_ref, rfn,
      provider_payload_ciphertext, provider_receipt_ciphertext,
      provider_response_code, created_at_iso, updated_at_iso, last_error_code
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    [
      input.attemptId,
      `idempotency-${input.attemptId}`,
      input.orderGuid,
      input.provider,
      input.operation,
      input.amountCents,
      input.state,
      input.paymentId ?? null,
      input.sessionId ?? null,
      input.txnRef ?? null,
      input.rfn ?? null,
      input.providerPayloadCiphertext ?? null,
      input.receiptCiphertext ?? null,
      input.responseCode ?? null,
      "2026-07-28T00:00:00.000Z",
      "2026-07-28T00:01:00.000Z",
    ],
  );
}

async function insertTender(
  connection: SqliteConnectionPort,
  tenderGuid: string,
  orderGuid: string,
  method: "cash" | "card" | "voucher",
  amountCents: number,
  attemptId: string | null,
): Promise<void> {
  await connection.run(
    "INSERT INTO order_tenders (tender_guid, order_guid, method, amount_cents, payment_attempt_id, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)",
    [tenderGuid, orderGuid, method, amountCents, attemptId, "2026-07-28T00:02:00.000Z"],
  );
}

async function readProtectedPayload(
  connection: SqliteConnectionPort,
  encryptor: Readonly<{
    decrypt(ciphertext: Uint8Array): Promise<string>;
  }>,
  attemptId: string,
): Promise<unknown> {
  const row = await connection.getFirst<{ provider_payload_ciphertext: unknown }>(
    "SELECT provider_payload_ciphertext FROM payment_attempts WHERE attempt_id = ?",
    [attemptId],
  );
  assert.ok(row?.provider_payload_ciphertext instanceof Uint8Array);
  return JSON.parse(
    await encryptor.decrypt(row.provider_payload_ciphertext),
  ) as unknown;
}

function cardSyncEvidence(
  overrides: Partial<CardSyncEvidenceV1> = {},
): CardSyncEvidenceV1 {
  return {
    version: 1,
    provider: "square",
    operation: "purchase",
    processor: "Square",
    txnRef: "sync-txn-1",
    authCode: null,
    cardType: "VISA",
    cardBin: 411111,
    maskedCardNumber: "411111******1111",
    merchantId: "merchant-1",
    responseCode: "00",
    responseText: "APPROVED",
    stan: "123456",
    bankDateTimeIso: "2026-07-28T00:00:00.000Z",
    amountCents: 500,
    refundReference: null,
    ...overrides,
  };
}

function runStatement(
  database: DatabaseSync,
  sql: string,
  parameters: readonly SqlValue[],
): SqlRunResult {
  const result = database
    .prepare(sql)
    .run(...parameters as readonly SQLInputValue[]);
  return {
    changes: Number(result.changes),
    lastInsertRowId: Number(result.lastInsertRowid),
  };
}

function getFirst<T extends object>(
  database: DatabaseSync,
  sql: string,
  parameters: readonly SqlValue[],
): T | null {
  const row = database
    .prepare(sql)
    .get(...parameters as readonly SQLInputValue[]);
  return row === undefined ? null : row as unknown as T;
}

function getAll<T extends object>(
  database: DatabaseSync,
  sql: string,
  parameters: readonly SqlValue[],
): readonly T[] {
  return database
    .prepare(sql)
    .all(...parameters as readonly SQLInputValue[]) as unknown as readonly T[];
}
