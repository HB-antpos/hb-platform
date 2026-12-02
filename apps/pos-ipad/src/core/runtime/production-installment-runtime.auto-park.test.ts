import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { CurrentCashierSession } from "./current-cashier-session";
import { autoParkInterruptedRecovery } from "./interrupted-recovery-auto-park";
import {
  createProductionInstallmentRuntime,
  trackInFlightPaymentCalls,
  type InstallmentMutationPaymentPort,
  type PersistedInstallmentAction,
  type PersistedInstallmentLifecycleAction,
} from "./production-installment-runtime";

import { POS_DATABASE_MIGRATIONS } from "@/core/db/migrations";
import { SqliteInstallmentActionStore } from "@/core/db/sqlite-installment-action-store";
import type { SensitivePayloadEncryptor } from "@/core/db/sqlite-repositories";
import { SerializedSqliteConnection } from "@hb/pos-db/core/db/serialized-sqlite-connection";
import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";

/**
 * 自动暂存（分期侧）：真实 SQLite + 真实 SqliteInstallmentActionStore + 真实分期运行时工厂。
 * repayment / lifecycle 未结可自动移交；新建分期首付（create）必须保持阻塞，回落旧行为。
 * 所有用例名统一前缀「自动暂存：」。
 */

const NOW = "2026-12-02T00:00:00.000Z";
const STORE = "STORE-1";
const DEVICE = "IPAD-1";
const TERMINAL = { storeCode: STORE, deviceCode: DEVICE } as const;
const ACTION_A = "10000000-0000-4000-8000-000000000001";
const LIFECYCLE_A = "11000000-0000-4000-8000-000000000001";
const INSTALLMENT_1 = "20000000-0000-4000-8000-000000000001";
const PAYMENT_A = "30000000-0000-4000-8000-000000000001";
const LINE = "40000000-0000-4000-8000-000000000001";

test("自动暂存：repayment 未结 → 自动移交成功，阻断位腾出，恢复中心「分期」分组可见，资金事实保留", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(repaymentCandidate());
    assert.equal(await h.factory.hasRecoveryRequired(), true);

    assert.deepEqual(await h.factory.autoParkInterrupted!(), { parked: true, kind: "installment" });

    assert.equal(await h.factory.hasRecoveryRequired(), false);
    assert.equal(await h.store.loadBlocking(TERMINAL), null);
    assert.equal(await h.store.hasParked(TERMINAL), true);
    const row = await h.connection.getFirst<{ resolution: unknown; state: string; parked: number }>(
      "SELECT resolution, state, parked FROM installment_actions WHERE action_id = ?",
      [ACTION_A],
    );
    assert.deepEqual({ ...row }, { resolution: null, state: "Created", parked: 1 });
    const parked = await h.factory.parkedRecovery!.list();
    assert.deepEqual(parked.map((item) => [item.id, item.kind]), [[ACTION_A, "repayment"]]);
    // 中心日志旁路：移交写了一条 park 事件（只含类型 / id / 收银员）。
    assert.deepEqual(h.parkEvents.map((event) => [event.stage, event.actionKind]), [["park", "repayment"]]);
  });
});

test("自动暂存：作废（lifecycle）未结同样自动移交", async () => {
  await withHarness(async (h) => {
    await h.store.createLifecycleIfNone(lifecycleCandidate());
    assert.equal(await h.factory.hasRecoveryRequired(), true);
    assert.deepEqual(await h.factory.autoParkInterrupted!(), { parked: true, kind: "installment" });
    assert.equal(await h.factory.hasRecoveryRequired(), false);
    assert.deepEqual((await h.factory.parkedRecovery!.list()).map((item) => item.kind), ["void"]);
  });
});

test("自动暂存：新建分期首付（create）必须保持阻塞 → 不移交，阻断原样保留，编排器回落", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(createCandidate());
    assert.deepEqual(await h.factory.autoParkInterrupted!(), {
      parked: false,
      kind: "installment",
      reason: "INSTALLMENT_PARK_CREATE_NOT_ALLOWED",
    });
    assert.equal(await h.factory.hasRecoveryRequired(), true);
    assert.equal(await h.store.hasParked(TERMINAL), false);
    assert.equal(h.parkEvents.length, 0);

    const result = await autoParkInterruptedRecovery({ payments: null, installments: h.factory });
    assert.equal(result.parked, false);
    assert.equal(result.kind, "installment");
    assert.equal(result.reason, "INSTALLMENT_PARK_CREATE_NOT_ALLOWED");
  });
});

test("自动暂存：编排器对分期幂等——移交后再调不重复移交", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(repaymentCandidate());
    const ports = { payments: null, installments: h.factory };
    const first = await autoParkInterruptedRecovery(ports);
    assert.deepEqual([first.parked, first.parkedKinds], [true, ["installment"]]);
    const second = await autoParkInterruptedRecovery(ports);
    assert.deepEqual([second.parked, second.parkedKinds], [true, []]);
    assert.equal(h.parkEvents.length, 1);
  });
});

test("自动暂存：他人留下的未结续付而当前收银员既非原收银员又无权限 → 不移交，回落", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(repaymentCandidate());
    const other = new CurrentCashierSession();
    activate(other, "cashier-2");
    const factory = createProductionInstallmentRuntime({
      ...h.dependencies,
      currentCashier: other,
    } as never);
    const outcome = await factory.autoParkInterrupted!();
    assert.equal(outcome.parked, false);
    assert.equal(outcome.kind, "installment");
    assert.equal(await factory.hasRecoveryRequired(), true);
    assert.equal(await h.store.hasParked(TERMINAL), false);
  });
});

test("自动暂存：分期页 presenter 仍开着 = 进行中，拒绝自动移交；关闭后才可移交", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(repaymentCandidate());
    const presenter = h.factory.createPresenter();
    assert.deepEqual(await h.factory.autoParkInterrupted!(), {
      parked: false,
      kind: "installment",
      reason: "INSTALLMENT_AUTO_PARK_PAGE_ACTIVE",
    });
    assert.equal(await h.factory.hasRecoveryRequired(), true);
    assert.equal(await h.store.hasParked(TERMINAL), false);

    presenter.destroy();
    presenter.destroy();
    assert.deepEqual(await h.factory.autoParkInterrupted!(), { parked: true, kind: "installment" });
  });
});

test("自动暂存：收银员会话失效时原样抛出 CURRENT_CASHIER_REQUIRED", async () => {
  await withHarness(async (h) => {
    await h.store.createIfNone(repaymentCandidate());
    h.cashier.clear();
    await assert.rejects(
      () => h.factory.autoParkInterrupted!(),
      (error: unknown) => (error as { code?: string }).code === "CURRENT_CASHIER_REQUIRED",
    );
  });
});

test("自动暂存：payments 端口在途调用计数——只计数不改语义，resolve / reject 都会归零", async () => {
  const counter = { count: 0 };
  let release!: (value: string) => void;
  const calls: unknown[][] = [];
  const raw = {
    owner: "raw",
    slow(this: { owner: string }, value: string) {
      calls.push([this.owner, value]);
      return new Promise<string>((resolve) => { release = resolve; });
    },
    failing: async () => { throw new Error("PROVIDER_FAILED"); },
    sync: (value: number) => value + 1,
  } as unknown as InstallmentMutationPaymentPort;
  const tracked = trackInFlightPaymentCalls(raw, counter) as unknown as typeof raw & {
    slow(value: string): Promise<string>;
    failing(): Promise<never>;
    sync(value: number): number;
  };

  const pending = tracked.slow("x");
  assert.equal(counter.count, 1);
  release("done");
  assert.equal(await pending, "done");
  assert.equal(counter.count, 0);
  assert.deepEqual(calls, [["raw", "x"]], "this 与参数原样透传");

  await assert.rejects(() => tracked.failing(), /PROVIDER_FAILED/u);
  assert.equal(counter.count, 0);
  assert.equal(tracked.sync(1), 2);
  assert.equal(counter.count, 0);
});

// ───────────────────────── 夹具 ─────────────────────────

type Harness = Awaited<ReturnType<typeof buildHarness>>;

async function withHarness(operation: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await buildHarness();
  try {
    await operation(harness);
  } finally {
    await harness.connection.close();
  }
}

async function buildHarness() {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const connection = createSerializedConnection(database);
  await connection.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
  const store = new SqliteInstallmentActionStore(connection, new RecordingEncryptor(), () => NOW);
  const cashier = new CurrentCashierSession();
  activate(cashier, "cashier-1");
  const parkEvents: { stage: string; actionKind: string }[] = [];
  const dependencies = {
    currentCashier: cashier,
    terminal: TERMINAL,
    actionStore: store,
    activeCart: {
      read: () => ({
        revision: 0,
        cart: { revision: 0, mode: "sale", lines: [], actualAmount: { currency: "AUD", cents: 0 } },
      }),
      subscribe: () => () => undefined,
      runExclusive: async (operation: (lease: unknown) => unknown) => operation({}),
    },
    reportPark: (event: { stage: string; actionKind: string }) => { parkEvents.push(event); },
    createId: () => "00000000-0000-4000-8000-000000000000",
    nowIso: () => NOW,
    now: () => new Date(NOW),
  };
  const factory = createProductionInstallmentRuntime(dependencies as never);
  return { connection, store, cashier, factory, dependencies, parkEvents };
}

function activate(session: CurrentCashierSession, cashierId: string): void {
  const epoch = session.beginAuthentication();
  session.activate(
    epoch,
    {
      source: "online",
      session: {
        cashierId,
        userGuid: null,
        cashierName: "Alice",
        storeCode: STORE,
        deviceCode: DEVICE,
        permissionCodes: [],
      },
    } as never,
    TERMINAL,
  );
}

function createCandidate(): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_A,
      idempotencyKey: ACTION_A,
      kind: "create" as const,
      installmentGuid: INSTALLMENT_1,
      paymentGuid: PAYMENT_A,
      method: "card" as const,
      amountCents: 2_000,
    }),
    command: Object.freeze({
      deviceCode: DEVICE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      kind: "create" as const,
      installmentGuid: INSTALLMENT_1,
      createdAtIso: NOW,
      totalCents: 10_000,
      downPaymentCents: 2_000,
      lines: Object.freeze([
        Object.freeze({
          installmentLineGuid: LINE,
          productCode: "P-1",
          referenceCode: null,
          displayName: "Tea",
          lookupCode: "TEA",
          quantity: "1",
          unitPriceCents: 10_000,
          discountCents: 0,
          actualAmountCents: 10_000,
          itemNumber: "I-1",
        }),
      ]),
      customerName: "Private Customer",
      customerPhone: "0400000000",
      note: "Private note",
      cartFingerprint: '{"private":"cartFingerprint"}',
      draftRevision: 1,
    }),
    deviceCode: DEVICE,
    intentFingerprint: '{"private":"intentFingerprint"}',
    state: "Created" as const,
    storeCode: STORE,
  });
}

function repaymentCandidate(): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_A,
      idempotencyKey: ACTION_A,
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_1,
      paymentGuid: PAYMENT_A,
      method: "cash" as const,
      amountCents: 500,
    }),
    command: Object.freeze({
      deviceCode: DEVICE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_1,
    }),
    deviceCode: DEVICE,
    intentFingerprint: '{"kind":"repayment"}',
    state: "Created" as const,
    storeCode: STORE,
  });
}

function lifecycleCandidate(): PersistedInstallmentLifecycleAction {
  return Object.freeze({
    operationGuid: LIFECYCLE_A,
    idempotencyKey: LIFECYCLE_A,
    kind: "void" as const,
    installmentGuid: INSTALLMENT_1,
    storeCode: STORE,
    deviceCode: DEVICE,
    originalDeviceCode: DEVICE,
    command: Object.freeze({
      deviceCode: DEVICE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      installmentGuid: INSTALLMENT_1,
      operationGuid: LIFECYCLE_A,
      idempotencyKey: LIFECYCLE_A,
      voidedAtIso: NOW,
      reason: "reason",
    }),
    intentFingerprint: `sha256:${"b".repeat(64)}`,
  });
}

class RecordingEncryptor implements SensitivePayloadEncryptor {
  private readonly plaintextById = new Map<number, string>();
  private sequence = 0;

  public async encrypt(plaintext: string): Promise<Uint8Array> {
    this.sequence += 1;
    this.plaintextById.set(this.sequence, plaintext);
    return new Uint8Array([this.sequence]);
  }

  public async decrypt(ciphertext: Uint8Array): Promise<string> {
    const id = ciphertext.length === 1 ? ciphertext[0] : undefined;
    const plaintext = id === undefined ? undefined : this.plaintextById.get(id);
    if (plaintext === undefined) throw new Error("TEST_INVALID_CIPHERTEXT");
    return plaintext;
  }
}

/** 与生产一致的串行化连接：事务之外的并发读不会闯进别人的 BEGIN IMMEDIATE。 */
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
