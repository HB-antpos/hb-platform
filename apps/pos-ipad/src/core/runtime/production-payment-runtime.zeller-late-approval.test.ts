import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { SerializedSqliteConnection } from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";

import { CurrentCashierSession } from "./current-cashier-session";
import { createProductionPaymentRuntime } from "./production-payment-runtime";

import { POS_DATABASE_MIGRATIONS } from "@/core/db/migrations";
import { PosDatabase } from "@/core/db/pos-database";
import { createSqliteRepositories, type PosRepositoryBundle } from "@/core/db/sqlite-repositories";
import type { PaymentProviderRuntimeBootstrap } from "@/core/runtime/payment-provider-runtime-bootstrap";
import { ZellerTerminalRegistry } from "@/features/payments/zeller/zeller-terminal-registry";
import { PricingCart } from "@/features/sales/domain";
import { ActivePricingCartSession } from "@/features/sales/runtime";
import type { ZellerProbeOperation } from "@/features/zeller-probe/zeller-probe-runner";

// 真实 SQLite + 真实 PosDatabase + 真实运行时：从「按没付款收尾」到「主管结案」走一遍。
// 门店实况（1028，2026-12-14）：断网时刷卡机显示通过、系统显示失败，钱可能已经扣了却没人知道。

const CLOSED_AT = "2026-12-14T00:57:00.000Z";
const ATTEMPT = "799287a3-3dc2-4df1-bca3-d33eea19b35a";
const REFERENCE = "HBZ-799287a33dc24df1bca3d33eea19b35a";
const TERMINAL = { storeCode: "1028", deviceCode: "PAD-1" } as const;

test("迟到的批准：收尾 60 秒后查到已扣款 → 进恢复中心并通知角标，不拦下一单；主管填写说明后结案", async () => {
  const h = await createHarness();
  try {
    await h.runtime.initializeRecovery();
    h.closeAsNotPaid();
    h.setNow("2026-12-14T00:57:30.000Z");
    await h.runtime.zellerLateRechecks!.checkDue();
    assert.equal(h.queries.length, 0, "没到 60 秒不查");

    h.setNow("2026-12-14T00:58:05.000Z");
    await h.runtime.zellerLateRechecks!.checkDue();
    assert.deepEqual(h.queries, [REFERENCE]);
    assert.equal(h.notified(), 1);

    if (h.runtime.service.status !== "available") assert.fail("payment runtime should be available");
    const center = h.runtime.service.recoveryCenter!;
    const [record] = await center.listLateApprovals();
    assert.equal(record?.attemptId, ATTEMPT);
    assert.equal(record?.amountCents, 299);
    assert.equal(record?.reference, REFERENCE);
    // 只是提示：付款阻断探针和原有的待恢复列表都不受影响。
    assert.equal(await h.runtime.service.hasRecoveryRequired(), false);
    assert.deepEqual(await center.list(), []);

    await center.acknowledgeLateApproval({ attemptId: ATTEMPT, note: "Refunded in Zeller" });
    assert.deepEqual(h.authorizations, [
      { action: "payment-recovery-zeller-late-approval", screen: "payment-recovery", orderGuid: "order-1", attemptId: ATTEMPT },
    ]);
    assert.deepEqual(await center.listLateApprovals(), []);
    await assert.rejects(
      center.acknowledgeLateApproval({ attemptId: ATTEMPT, note: "again" }),
      /PAYMENT_RECOVERY_RECORD_NOT_FOUND/,
    );
    const attempt = h.database.prepare("SELECT state FROM payment_attempts WHERE attempt_id = ?").get(ATTEMPT);
    assert.equal(attempt?.state, "Cancelled", "原付款记录不改");
  } finally {
    await h.connection.close();
  }
});

test("迟到的批准：没有收银员登录时后台照样能复核；主管拒绝授权则不结案", async () => {
  const h = await createHarness({ signedIn: false, denySupervisor: true });
  try {
    h.closeAsNotPaid();
    h.setNow("2026-12-14T00:58:05.000Z");
    await h.runtime.zellerLateRechecks!.checkDue();
    assert.equal(h.notified(), 1);
    if (h.runtime.service.status !== "available") assert.fail("payment runtime should be available");
    const center = h.runtime.service.recoveryCenter!;
    await assert.rejects(center.listLateApprovals(), "没登录不给看");

    h.signIn();
    await assert.rejects(
      center.acknowledgeLateApproval({ attemptId: ATTEMPT, note: "Refunded" }),
      /SUPERVISOR_DENIED/,
    );
    assert.equal((await center.listLateApprovals()).length, 1);
  } finally {
    await h.connection.close();
  }
});

async function createHarness(options: Readonly<{ signedIn?: boolean; denySupervisor?: boolean }> = {}) {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  for (const migration of POS_DATABASE_MIGRATIONS) database.exec(migration.sql);
  const connection: SqliteConnectionPort = new SerializedSqliteConnection({
    async exec(sql) { database.exec(sql); },
    async run(sql, parameters) {
      const result = database.prepare(sql).run(...parameters as readonly SQLInputValue[]);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[]) {
      return (database.prepare(sql).get(...parameters as readonly SQLInputValue[]) as T | undefined) ?? null;
    },
    async getAll<T extends object>(sql: string, parameters: readonly SqlValue[]) {
      return database.prepare(sql).all(...parameters as readonly SQLInputValue[]) as unknown as readonly T[];
    },
    async close() { database.close(); },
  });
  let now = CLOSED_AT;
  const nowIso = () => now;
  // PosDatabase 构造器仅 TS 层私有；直接用同一连接构造真实实例。
  const posDatabase = new (PosDatabase as unknown as new (
    connection: SqliteConnectionPort,
    nowIso: () => string,
  ) => PosDatabase)(connection, nowIso);
  const encryptor = {
    async encrypt(value: string) { return new TextEncoder().encode(value); },
    async decrypt(value: Uint8Array) { return new TextDecoder().decode(value); },
  };
  const repositories = createSqliteRepositories(connection, {
    nowIso,
    createLeaseId: () => "lease-late-approval",
    encryptor,
  }) as unknown as PosRepositoryBundle;

  const queries: string[] = [];
  const unexpected = (): ZellerProbeOperation => {
    throw new Error("复核绝不能发起扣款或退款");
  };
  const zellerTerminals = new ZellerTerminalRegistry();
  zellerTerminals.register({
    initialise: unexpected,
    setup: unexpected,
    purchase: unexpected,
    refund: unexpected,
    getTransactions: ({ reference }) => {
      queries.push(reference);
      return Promise.resolve([{
        status: "APPROVED",
        type: "PURCHASE",
        amount: 299,
        responseCode: "00",
        responseText: "APPROVED",
        transactionUuid: "65c4b343-03e6-49ef-a54d-012e3f2c222c",
        externalReference: REFERENCE,
      }]) as unknown as ZellerProbeOperation;
    },
  });

  const cashier = new CurrentCashierSession();
  const signIn = () => {
    cashier.activate(cashier.beginAuthentication(), {
      source: "online",
      session: {
        cashierId: "cashier-1",
        cashierName: "Cashier",
        ...TERMINAL,
        permissionCodes: ["Permissions.PosTerminal.Payment.View", "Permissions.PosTerminal.Payment.Confirm"],
      },
    }, TERMINAL);
  };
  if (options.signedIn !== false) signIn();

  const authorizations: unknown[] = [];
  let notified = 0;
  let ids = 0;
  const runtime = createProductionPaymentRuntime({
    database: posDatabase,
    repositories,
    encryptor,
    activeCart: new ActivePricingCartSession(new PricingCart(), () => new PricingCart()),
    currentCashier: cashier,
    terminal: TERMINAL,
    clock: { now: () => new Date(now), nowIso },
    createId: () => `00000002-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    connectivity: { async isOnline() { return true; } },
    bootstrap: emptyBootstrap(),
    zellerTerminals,
    onZellerLateApproval: () => { notified += 1; },
    async drainFulfilment() {},
    authorizeRecovery: async (request, run) => {
      if (options.denySupervisor) throw new Error("SUPERVISOR_DENIED");
      authorizations.push(request);
      return run({
        authorizationId: "authorization-1",
        authorizingActor: { cashierId: "supervisor-1", cashierName: "Supervisor", userGuid: null },
      } as never);
    },
  });

  return {
    runtime,
    connection,
    database,
    queries,
    authorizations,
    signIn,
    notified: () => notified,
    setNow: (next: string) => { now = next; },
    closeAsNotPaid() {
      database.prepare(
        `INSERT INTO local_orders (
          order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name, sold_at_iso, state,
          total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso
        ) VALUES ('order-1', 1, ?, ?, 'cashier-1', 'Cashier', ?, 'Cancelled', 299, 0, 299, NULL, ?, ?)`,
      ).run(TERMINAL.storeCode, TERMINAL.deviceCode, CLOSED_AT, CLOSED_AT, CLOSED_AT);
      database.prepare(
        `INSERT INTO payment_attempts (
          attempt_id, idempotency_key, order_guid, provider, operation, amount_cents, state, created_at_iso, updated_at_iso
        ) VALUES (?, 'idempotency-1', 'order-1', 'zeller', 'purchase', 299, 'Created', ?, ?)`,
      ).run(ATTEMPT, CLOSED_AT, CLOSED_AT);
      for (const state of ["Submitted", "Cancelled"]) {
        database.prepare("UPDATE payment_attempts SET state = ?, updated_at_iso = ? WHERE attempt_id = ?")
          .run(state, CLOSED_AT, ATTEMPT);
      }
    },
  };
}

function emptyBootstrap(): PaymentProviderRuntimeBootstrap {
  return {
    providers: {
      get() { throw new Error("provider must not be used"); },
      getAvailability: (provider: string) => ({ provider, available: false, blocker: "PAYMENT_PROVIDER_UNKNOWN" }),
      listAvailability: () => [],
      listAvailableProviders: () => [],
    } as unknown as PaymentProviderRuntimeBootstrap["providers"],
    configurationAvailability: {} as PaymentProviderRuntimeBootstrap["configurationAvailability"],
    bindVoucherContextProvider() {},
    createLinklyOperator() { return null; },
  };
}
