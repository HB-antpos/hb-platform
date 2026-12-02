/**
 * 受保护引用接线回归 + 「卡住退货」恢复走向评估（2026-12-02 POS_1042_0047）。
 *
 * 背景：代金券准备 / 令牌 / 分期代金券持久化三个存储要求「受保护引用」带固定前缀（vpc_ / vpr_），
 * 但生产接线（expo-pos-runtime）传入的是裸 Crypto.randomUUID()。旧测试一律用 `vpc_abcdefghijklmnop`
 * 这类假值或内存替身，所以长期没有暴露。本文件全程使用真实 SQLite 迁移库 + 真实 PosDatabase 工厂 +
 * 生产形态的裸 UUID 生成器，不使用假前缀值。
 *
 * 分三部分：
 * 1. 接线级：PosDatabase 工厂产出的存储可以用裸 UUID 生成器工作；存储自身的格式校验仍然存在（契约锁定）。
 * 2. 支付运行时级：真实 createProductionPaymentRuntime + 真实 PosDatabase 的代金券退款准备。
 * 3. 卡住退货恢复：复现旧接线下的卡单状态，评估修复后「恢复退款」的真实走向（只评估，不含任何解锁逻辑）。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  SqliteConnectionPort,
  SqliteDriverPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";
import {
  DurableReturnExecutionOrchestrator,
  type DurableReturnLine,
  type OnlineReturnRefundInput,
  type ReturnTrustedIdentityPort,
  type TrustedReturnIdentity,
} from "@hb/pos-domain/features/returns/adapters/durable-return-execution-orchestrator";
import type {
  ReturnExecutionCommand,
  ReturnExecutionOutcome,
} from "@hb/pos-domain/features/returns/return-workflow";

import { PosDatabase } from "./pos-database";
import { withProtectedReferencePrefix } from "./protected-reference";
import type { SensitivePayloadEncryptor } from "./sqlite-repositories";
import { SqliteVoucherPreparationStore } from "./sqlite-voucher-preparation-store";
import { SqliteVoucherProtectedTokenStore } from "./sqlite-voucher-protected-token-store";

import {
  HbposApiError,
  type HbposEnvelope,
  type HbposTransport,
  type HbposTransportRequest,
  type HbposTransportResponse,
} from "@/core/api";
import type {
  OnlinePaymentPort,
  PaymentAttempt,
  PaymentProvider,
  PaymentProviderResult,
} from "@/core/contracts";
import { CurrentCashierSession } from "@/core/runtime/current-cashier-session";
import type { PaymentProviderRuntimeBootstrap } from "@/core/runtime/payment-provider-runtime-bootstrap";
import { createProductionPaymentRuntime } from "@/core/runtime/production-payment-runtime";
import { ProductionReturnOnlineRefundRouter } from "@/core/runtime/production-return-online-refund-router";
import {
  VoucherHbposApi,
  VoucherPaymentAdapter,
  type VoucherPaymentContextProvider,
} from "@/features/payments/voucher";
import { PricingCart } from "@/features/sales/domain";
import { ActivePricingCartSession } from "@/features/sales/runtime";

const T0 = "2026-12-02T01:00:00.000Z";

// ───────────────────────────── 真实 SQLite 夹具 ─────────────────────────────

const encryptor: SensitivePayloadEncryptor = {
  async encrypt(plaintext) {
    return Uint8Array.from(
      new TextEncoder().encode(plaintext),
      (value) => value ^ 0xa5,
    );
  },
  async decrypt(ciphertext) {
    return new TextDecoder().decode(
      Uint8Array.from(ciphertext, (value) => value ^ 0xa5),
    );
  },
};

class AsyncSerialQueue {
  private tail: Promise<void> = Promise.resolve();
  public enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation, operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

class MemorySqliteConnection implements SqliteConnectionPort {
  private readonly database = new DatabaseSync(":memory:");
  private readonly queue = new AsyncSerialQueue();

  public constructor() {
    this.database.exec("PRAGMA foreign_keys = ON");
  }

  public exec(sql: string): Promise<void> {
    return this.queue.enqueue(async () => this.database.exec(sql));
  }

  public run(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<SqlRunResult> {
    return this.queue.enqueue(async () => runStatement(this.database, sql, parameters));
  }

  public getFirst<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<T | null> {
    // Node 内置 SQLite 不含 SQLCipher；仅为 PosDatabase.open 的精确探针提供有效版本。
    if (sql === "PRAGMA cipher_version;") {
      return Promise.resolve({ cipher_version: "4.6.1" } as unknown as T);
    }
    return this.queue.enqueue(async () =>
      (this.database.prepare(sql).get(...parameters.map(toInput)) as T | undefined) ?? null);
  }

  public getAll<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<readonly T[]> {
    return this.queue.enqueue(async () =>
      this.database.prepare(sql).all(...parameters.map(toInput)) as unknown as readonly T[]);
  }

  public withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    return this.queue.enqueue(async () => {
      this.database.exec("BEGIN IMMEDIATE");
      try {
        const result = await operation(new TransactionConnection(this.database));
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        this.database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  public close(): Promise<void> {
    return this.queue.enqueue(async () => this.database.close());
  }
}

class TransactionConnection implements SqliteConnectionPort {
  public constructor(private readonly database: DatabaseSync) {}
  public async exec(sql: string): Promise<void> { this.database.exec(sql); }
  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    return runStatement(this.database, sql, parameters);
  }
  public async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
    return (this.database.prepare(sql).get(...parameters.map(toInput)) as T | undefined) ?? null;
  }
  public async getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<readonly T[]> {
    return this.database.prepare(sql).all(...parameters.map(toInput)) as unknown as readonly T[];
  }
  public withExclusiveTransaction<T>(): Promise<T> {
    return Promise.reject(new Error("Nested test transaction."));
  }
  public close(): Promise<void> {
    return Promise.reject(new Error("Transaction cannot close database."));
  }
}

function runStatement(
  database: DatabaseSync,
  sql: string,
  parameters: readonly SqlValue[],
): SqlRunResult {
  const result = database.prepare(sql).run(...parameters.map(toInput));
  return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
}

function toInput(value: SqlValue): SQLInputValue {
  return value as SQLInputValue;
}

/** 记录 PosDatabase 打开的那条连接，测试用它做裸 SQL 断言 / 夹具；业务代码仍只经 PosDatabase 工厂。 */
class RecordingDriver implements SqliteDriverPort {
  public connection: MemorySqliteConnection | null = null;
  public async open(_databaseName: string): Promise<SqliteConnectionPort> {
    this.connection = new MemorySqliteConnection();
    return this.connection;
  }
}

/** 每次调用前进 1 秒的规范 ISO 时钟：状态机 CAS 要求 updatedAt 单调。 */
function tickingClock(): () => string {
  let tick = 0;
  return () => new Date(Date.parse(T0) + (tick++) * 1000).toISOString();
}

type Harness = Readonly<{
  database: PosDatabase;
  connection: MemorySqliteConnection;
  nowIso: () => string;
  close(): Promise<void>;
}>;

async function openHarness(): Promise<Harness> {
  const driver = new RecordingDriver();
  const nowIso = tickingClock();
  const database = await PosDatabase.open({
    databaseName: ":memory:",
    driver,
    keyProvider: { getOrCreateDatabaseKey: async () => "a".repeat(64) },
    nowIso,
  });
  const connection = driver.connection;
  assert.ok(connection);
  return {
    database,
    connection,
    nowIso,
    close: () => database.close(),
  };
}

async function withHarness(operation: (harness: Harness) => Promise<void>): Promise<void> {
  const harness = await openHarness();
  try {
    await operation(harness);
  } finally {
    await harness.close();
  }
}

async function scalar(
  connection: SqliteConnectionPort,
  sql: string,
  parameters: readonly SqlValue[] = [],
): Promise<number> {
  return Number((await connection.getFirst<{ count: unknown }>(sql, parameters))?.count);
}

async function insertOrder(
  connection: SqliteConnectionPort,
  input: Readonly<{
    orderGuid: string;
    sequence: number;
    storeCode: string;
    cashierId: string;
    amountCents: number;
  }>,
): Promise<void> {
  await connection.run(
    `INSERT INTO local_orders (
      order_guid, local_sequence, store_code, device_code,
      cashier_id, cashier_name, sold_at_iso, state,
      total_cents, discount_cents, actual_amount_cents,
      original_order_guid, created_at_iso, updated_at_iso
    ) VALUES (?, ?, ?, 'IPAD-1', ?, 'Cashier', ?, 'Draft', ?, 0, ?, NULL, ?, ?)`,
    [input.orderGuid, input.sequence, input.storeCode, input.cashierId, T0,
      input.amountCents, input.amountCents, T0, T0],
  );
  await connection.run(
    `INSERT INTO local_order_lines (
      line_id, order_guid, line_sequence, product_code, item_number,
      lookup_code, display_name, quantity, unit_price_cents,
      discount_cents, actual_amount_cents, price_source, line_kind,
      return_source_key, original_order_guid, original_order_detail_guid,
      reference_code, sync_price_source
    ) VALUES (?, ?, 1, 'P', NULL, 'P', 'Product', '1', ?, 0, ?,
      'catalog', 'sale', NULL, NULL, NULL, NULL, 0)`,
    [`line-${input.orderGuid}`, input.orderGuid, input.amountCents, input.amountCents],
  );
}

async function insertVoucherAttempt(
  connection: SqliteConnectionPort,
  input: Readonly<{ attemptId: string; idempotencyKey: string; orderGuid: string; amountCents: number }>,
): Promise<void> {
  await connection.run(
    `INSERT INTO payment_attempts (
      attempt_id, idempotency_key, order_guid, provider, operation,
      amount_cents, state, checkout_id, payment_id, session_id,
      txn_ref, rfn, provider_payload_ciphertext, provider_receipt_ciphertext,
      provider_response_code, created_at_iso, updated_at_iso, last_error_code
    ) VALUES (?, ?, ?, 'voucher', 'purchase', ?, 'Submitted', NULL, NULL, NULL,
      NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
    [input.attemptId, input.idempotencyKey, input.orderGuid, input.amountCents, T0, T0],
  );
}

// ───────────────────────── 第 1 部分：接线级（真实存储 + 工厂） ─────────────────────────

test("受保护引用接线：withProtectedReferencePrefix 裸 id 补前缀、已带前缀原样返回、会去掉首尾空白", () => {
  assert.equal(withProtectedReferencePrefix(() => "abc", "vpc_")(), "vpc_abc");
  assert.equal(withProtectedReferencePrefix(() => "vpc_abc", "vpc_")(), "vpc_abc");
  assert.equal(withProtectedReferencePrefix(() => "  vpr_abc ", "vpr_")(), "vpr_abc");
  // 前缀只认自己的：vpr_ 值交给 vpc_ 包装不会被当成已带前缀。
  assert.equal(withProtectedReferencePrefix(() => "vpr_abc", "vpc_")(), "vpc_vpr_abc");
});

test("受保护引用接线：voucherPreparationStore 经工厂 + 生产形态裸 UUID 生成器，prepare 返回 vpc_ 引用并可重放", async () => {
  await withHarness(async ({ database, connection }) => {
    await insertOrder(connection, {
      orderGuid: "order-prepare-wiring", sequence: 1, storeCode: "S1", cashierId: "cashier-1", amountCents: 500,
    });
    let generated = 0;
    const store = database.voucherPreparationStore(encryptor, () => {
      generated += 1;
      return randomUUID();
    });
    const context = {
      actionId: "action-prepare-wiring",
      orderGuid: "order-prepare-wiring",
      operation: "purchase" as const,
      storeCode: "S1",
      cashierId: "cashier-1",
      voucherCode: "SECRET-VOUCHER-CODE",
      refundReason: null,
    };
    const reference = await store.prepare(context);
    assert.match(reference, /^vpc_[0-9a-f-]{36}$/u);
    assert.equal(generated, 1);
    // 同一 (order, action) 重放：返回同一引用，且不再调用生成器。
    assert.equal(await store.prepare(context), reference);
    assert.equal(generated, 1);
    const row = await connection.getFirst<{ protected_reference: unknown }>(
      "SELECT protected_reference FROM voucher_prepared_contexts WHERE order_guid = ?",
      ["order-prepare-wiring"],
    );
    assert.equal(row?.protected_reference, reference);
  });
});

test("受保护引用接线：voucherProtectedTokens 经工厂 + 生产形态裸 UUID 生成器，save 返回 vpr_ 引用且 resolve 往返成功", async () => {
  await withHarness(async ({ database, connection }) => {
    await insertOrder(connection, {
      orderGuid: "order-token-wiring", sequence: 1, storeCode: "S1", cashierId: "cashier-1", amountCents: 500,
    });
    await insertVoucherAttempt(connection, {
      attemptId: "attempt-token-wiring", idempotencyKey: "idem-token-wiring",
      orderGuid: "order-token-wiring", amountCents: 500,
    });
    let generated = 0;
    const tokens = database.voucherProtectedTokens(encryptor, () => {
      generated += 1;
      return randomUUID();
    });
    const prepared = {
      attemptId: "attempt-token-wiring",
      idempotencyKey: "idem-token-wiring",
      orderGuid: "order-token-wiring",
      operation: "purchase" as const,
      phase: "purchase-prepared" as const,
      storeCode: "S1",
      cashierId: "cashier-1",
      voucherCode: "SECRET-VOUCHER-CODE",
      reservationToken: null,
      amountCents: 500,
      expiresAtIso: null,
      reason: null,
    };
    const reference = await tokens.save(prepared);
    assert.match(reference, /^vpr_[0-9a-f-]{36}$/u);
    assert.equal(generated, 1);
    // 同一 attempt 再保存（含阶段推进）沿用同一引用，不再调用生成器。
    assert.equal(await tokens.save({ ...prepared, phase: "lock-submitted" }), reference);
    assert.equal(generated, 1);
    // resolve 会再次校验前缀：证明落库值满足存储自身的格式闸门。
    assert.equal((await tokens.resolve(reference))?.voucherCode, "SECRET-VOUCHER-CODE");
  });
});

test("受保护引用接线：orderSyncMaterial 与 refundVoucherPrintMaterial 经工厂构造不抛，只读路径不消耗生成器", async () => {
  // 这两个对象只读已有令牌；生成器仅在「写」令牌时才会被调用，所以这里只能证明构造不抛、
  // 读不存在的记录不消耗生成器。前缀包装本身由上面两个写入用例（同一包装函数）覆盖。
  await withHarness(async ({ database }) => {
    let generated = 0;
    const createId = () => {
      generated += 1;
      return randomUUID();
    };
    assert.ok(database.orderSyncMaterial(encryptor, createId));
    assert.ok(database.refundVoucherPrintMaterial(encryptor));
    assert.ok(database.installmentRefundVoucherPrintMaterial(encryptor, createId));
    assert.equal(generated, 0);
  });
});

test("受保护引用接线：契约锁定——存储构造器直接收到裸 UUID 生成器仍抛 TypeError（前缀要求存在，必须靠接线包装满足）", async () => {
  await withHarness(async ({ connection }) => {
    // 全新订单 / attempt，库里没有任何已存在记录（已有记录时存储会复用旧引用而不再调用生成器）。
    await insertOrder(connection, {
      orderGuid: "order-contract-lock", sequence: 1, storeCode: "S1", cashierId: "cashier-1", amountCents: 500,
    });
    await insertVoucherAttempt(connection, {
      attemptId: "attempt-contract-lock", idempotencyKey: "idem-contract-lock",
      orderGuid: "order-contract-lock", amountCents: 500,
    });
    const preparation = new SqliteVoucherPreparationStore(
      connection, encryptor, () => randomUUID(), () => T0,
    );
    await assert.rejects(
      () => preparation.prepare({
        actionId: "action-contract-lock", orderGuid: "order-contract-lock", operation: "purchase",
        storeCode: "S1", cashierId: "cashier-1", voucherCode: "SECRET-VOUCHER-CODE", refundReason: null,
      }),
      (error: unknown) => error instanceof TypeError &&
        /Voucher preparation reference is invalid/u.test(error.message),
    );
    const tokens = new SqliteVoucherProtectedTokenStore(
      connection, encryptor, () => randomUUID(), () => T0,
    );
    await assert.rejects(
      () => tokens.save({
        attemptId: "attempt-contract-lock", idempotencyKey: "idem-contract-lock",
        orderGuid: "order-contract-lock", operation: "purchase", phase: "purchase-prepared",
        storeCode: "S1", cashierId: "cashier-1", voucherCode: "SECRET-VOUCHER-CODE",
        reservationToken: null, amountCents: 500, expiresAtIso: null, reason: null,
      }),
      (error: unknown) => error instanceof TypeError &&
        /Voucher protected reference is invalid/u.test(error.message),
    );
    // 失败时什么都没写入。
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM voucher_prepared_contexts"), 0);
    assert.equal(await scalar(connection, "SELECT COUNT(*) AS count FROM voucher_protected_attempt_states"), 0);
  });
});

// ───────────────────── 第 2、3 部分共用：真实支付运行时 + 退货编排夹具 ─────────────────────

const TERMINAL = { storeCode: "S1", deviceCode: "IPAD-1" } as const;
const IDENTITY: TrustedReturnIdentity = {
  storeCode: "S1",
  deviceCode: "IPAD-1",
  cashierId: "cashier-1",
  cashierName: "Cashier",
  userGuid: null,
  sessionEpoch: "epoch-1",
};
const ORIGINAL_ORDER_GUID = "original-order-1";
const CAPACITY_ID = "capacity-cash-1";
const ACTION_ID = "return-action-voucher-1";
const PAYMENT_PERMISSIONS = [
  "Permissions.PosTerminal.Payment.View",
  "Permissions.PosTerminal.Payment.TakeCash",
  "Permissions.PosTerminal.Payment.TakeCard",
  "Permissions.PosTerminal.Payment.TakeVoucher",
  "Permissions.PosTerminal.Payment.RemoveTender",
  "Permissions.PosTerminal.Payment.Confirm",
];

function activeCashier(cashierId = "cashier-1", cashierName = "Cashier"): CurrentCashierSession {
  const cashier = new CurrentCashierSession();
  const epoch = cashier.beginAuthentication();
  cashier.activate(
    epoch,
    {
      source: "online",
      session: {
        cashierId,
        cashierName,
        storeCode: TERMINAL.storeCode,
        deviceCode: TERMINAL.deviceCode,
        permissionCodes: [...PAYMENT_PERMISSIONS],
      },
    },
    { storeCode: TERMINAL.storeCode, deviceCode: TERMINAL.deviceCode },
  );
  return cashier;
}

/** 仅复现旧接线：把 voucherPreparationStore 换成「不加前缀」的存储，其余全部走真实 PosDatabase。 */
function legacyUnprefixedDatabase(harness: Harness): PosDatabase {
  return Object.create(harness.database, {
    voucherPreparationStore: {
      value: (enc: SensitivePayloadEncryptor, createId: () => string) =>
        new SqliteVoucherPreparationStore(harness.connection, enc, createId, harness.nowIso),
    },
  }) as PosDatabase;
}

class ScriptedVoucherTransport implements HbposTransport {
  public readonly calls: HbposTransportRequest[] = [];
  public constructor(private readonly steps: (HbposTransportResponse<unknown> | Error)[]) {}
  public async request<T>(request: HbposTransportRequest): Promise<HbposTransportResponse<T>> {
    this.calls.push(request);
    const step = this.steps.shift();
    if (!step) throw new Error("Unexpected voucher transport request.");
    if (step instanceof Error) throw step;
    return step as HbposTransportResponse<T>;
  }
  public get refundPosts(): readonly HbposTransportRequest[] {
    return this.calls.filter((call) => call.url === "/api/v1/vouchers/refund");
  }
}

function issued(cents = 500): HbposTransportResponse<HbposEnvelope<unknown>> {
  return {
    status: 200,
    data: {
      success: true,
      data: {
        voucherCode: "RF-ISSUED-1",
        amount: cents / 100,
        remainingAmount: cents / 100,
        status: "1",
        expiredAt: "2027-12-02T00:00:00.000Z",
      },
    },
  };
}

function lostResponse(): HbposApiError {
  return new HbposApiError("response lost", { kind: "transport" });
}

/** 包一层计数：记录 PaymentAttemptService 实际调用了 provider 的哪个方法。 */
class CountingVoucherProvider implements OnlinePaymentPort {
  public readonly provider = "voucher" as const;
  public readonly calls = { submit: 0, refund: 0, recover: 0, cancel: 0 };
  /** 置为 Error 时，refund() 在到达真实适配器之前抛错（模拟 Created→Submitted CAS 之后进程/网络异常）。 */
  public refundFailure: Error | null = null;
  public constructor(private readonly inner: OnlinePaymentPort) {}
  public submit(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.submit += 1;
    return this.inner.submit(attempt);
  }
  public recover(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.recover += 1;
    return this.inner.recover(attempt);
  }
  public cancel(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.cancel += 1;
    return this.inner.cancel(attempt);
  }
  public refund(attempt: PaymentAttempt): Promise<PaymentProviderResult> {
    this.calls.refund += 1;
    if (this.refundFailure) return Promise.reject(this.refundFailure);
    return this.inner.refund(attempt);
  }
}

type ReturnStack = Readonly<{
  orchestrator: DurableReturnExecutionOrchestrator;
  provider: CountingVoucherProvider;
  transport: ScriptedVoucherTransport;
  runtime: ReturnType<typeof createProductionPaymentRuntime>;
  /** 供 recover 之外的测试读取当前 online 状态。 */
  online: { value: boolean };
}>;

/**
 * 按生产接线装配：真实 createProductionPaymentRuntime（含 PaymentAttemptService、ProductionReturnRefundAdapter、
 * DurableVoucherPreparationService）+ 真实 VoucherPaymentAdapter（令牌存储来自 database.voucherProtectedTokens，
 * 与 expo-pos-runtime 一致）+ 真实退货账本 / 容量保险库 + ProductionReturnOnlineRefundRouter + 真实编排器。
 * 只有「Hbpos 券 API 的 HTTP 传输」是脚本化的。
 */
function buildReturnStack(input: Readonly<{
  harness: Harness;
  database: PosDatabase;
  transportSteps: (HbposTransportResponse<unknown> | Error)[];
  cashier?: CurrentCashierSession;
  allowCrossCashierRecovery?: boolean;
  trustedIdentity?: TrustedReturnIdentity;
  /** 第一次 recordAllocationOutcome 抛错（模拟 provider 已批准、账本落结果前崩溃）。 */
  failFirstOutcomeRecord?: boolean;
}>): ReturnStack {
  const { harness, database } = input;
  const createId = () => randomUUID(); // 生产形态：expo-pos-runtime 的 `() => Crypto.randomUUID()`
  const transport = new ScriptedVoucherTransport(input.transportSteps);
  let contextProvider: VoucherPaymentContextProvider | null = null;
  const adapter = new VoucherPaymentAdapter(
    new VoucherHbposApi(transport),
    // 与 expo-pos-runtime 一致：令牌存储来自 PosDatabase 工厂 + 裸 UUID createId。
    harness.database.voucherProtectedTokens(encryptor, createId),
    (attempt) => {
      if (!contextProvider) throw new Error("voucher context provider is not bound");
      return contextProvider(attempt);
    },
  );
  const provider = new CountingVoucherProvider(adapter);
  const bootstrap = {
    providers: {
      get(name: PaymentProvider) {
        if (name !== "voucher") throw new Error(`unexpected provider ${name}`);
        return provider;
      },
      getAvailability(name: PaymentProvider) {
        return { provider: name, available: name === "voucher", blocker: null };
      },
      listAvailability() {
        return [{ provider: "voucher", available: true, blocker: null }];
      },
      listAvailableProviders() {
        return ["voucher"];
      },
    } as unknown as PaymentProviderRuntimeBootstrap["providers"],
    configurationAvailability: {} as PaymentProviderRuntimeBootstrap["configurationAvailability"],
    bindVoucherContextProvider(next: VoucherPaymentContextProvider) {
      contextProvider = next;
    },
    createLinklyOperator() {
      return null;
    },
  } satisfies PaymentProviderRuntimeBootstrap;
  const online = { value: true };
  const runtime = createProductionPaymentRuntime({
    database,
    repositories: harness.database.repositories(encryptor, createId),
    encryptor,
    activeCart: new ActivePricingCartSession(new PricingCart(), () => new PricingCart()),
    currentCashier: input.cashier ?? activeCashier(),
    terminal: TERMINAL,
    clock: {
      now: () => new Date(harness.nowIso()),
      nowIso: harness.nowIso,
    },
    createId,
    connectivity: { async isOnline() { return online.value; } },
    bootstrap,
    async drainFulfilment() {},
  });
  assert.ok(runtime.returnRefund, "生产支付运行时必须暴露 returnRefund 端口");
  const router = new ProductionReturnOnlineRefundRouter({
    providerRefund: runtime.returnRefund,
    cashAttempts: harness.database.returnApiAttempts(encryptor),
    nowIso: harness.nowIso,
  });
  const identity = input.trustedIdentity ?? IDENTITY;
  const trustedIdentity: ReturnTrustedIdentityPort = {
    getTrustedIdentity: async () => identity,
  };
  let nextId = 0;
  const realLedger = harness.database.returnExecutionLedger(encryptor, {
    createTenderGuid: createId,
    createAuditEventId: createId,
  });
  let outcomeRecordFailed = false;
  const ledger = input.failFirstOutcomeRecord
    ? Object.create(realLedger, {
        recordAllocationOutcome: {
          value: (...args: Parameters<typeof realLedger.recordAllocationOutcome>) => {
            if (!outcomeRecordFailed) {
              outcomeRecordFailed = true;
              return Promise.reject(new Error("simulated crash before the outcome was recorded"));
            }
            return realLedger.recordAllocationOutcome(...args);
          },
        },
      }) as typeof realLedger
    : realLedger;
  const orchestrator = new DurableReturnExecutionOrchestrator({
    ledger,
    trustedIdentity,
    cashRefund: {
      async submit() { throw new Error("offline cash is not used"); },
      async recover() { throw new Error("offline cash is not used"); },
    },
    onlineRefund: router,
    fingerprint: { digest: async () => "fingerprint-voucher-1" },
    lineMaterial: { resolveForAction: async () => [returnLineMaterial()] },
    createOpaqueId: (kind) => `${kind}-${++nextId}`,
    nowIso: harness.nowIso,
    ...(input.allowCrossCashierRecovery ? { allowCrossCashierRecovery: true } : {}),
  });
  return { orchestrator, provider, transport, runtime, online };
}

function returnLineMaterial(): DurableReturnLine {
  return {
    lineId: "return-line-1",
    selectionKey: "selection-1",
    sourceKind: "receipt",
    returnSourceKey: "return-source-1",
    originalOrderGuid: ORIGINAL_ORDER_GUID,
    originalOrderDetailGuid: "original-detail-1",
    productCode: "P-RETURN",
    itemNumber: "I-RETURN",
    lookupCode: "LOOKUP-RETURN",
    displayName: "Returned Product",
    quantity: 1,
    unitRefundCents: 500,
    signedAmountCents: -500,
    availableQuantity: 1,
    remainingAmountCents: 500,
    syncProvenance: { referenceCode: "REF-P-RETURN", priceSource: 0 },
  };
}

/** 代金券代替现金额度退款（与 12-02 卡单同形）：method=voucher，原额度是现金，执行类型 online-refund。 */
function voucherReturnCommand(): ReturnExecutionCommand {
  return {
    actionId: ACTION_ID,
    noReceiptAuthorizationKey: null,
    plan: {
      sourceKind: "receipt",
      totalRefundCents: 500,
      lines: [
        {
          sourceKind: "receipt",
          returnSourceKey: "return-source-1",
          originalOrderGuid: ORIGINAL_ORDER_GUID,
          originalOrderDetailGuid: "original-detail-1",
          productCode: "P-RETURN",
          quantity: 1,
          signedAmountCents: -500,
          syncProvenance: { referenceCode: "REF-P-RETURN", priceSource: 0 },
        },
      ],
      allocations: [
        {
          method: "voucher",
          signedAmountCents: -500,
          originalCapacityId: CAPACITY_ID,
          originalOrderGuid: ORIGINAL_ORDER_GUID,
          offlineCashProof: null,
        },
      ],
      online: true,
    },
  };
}

async function seedCashCapacity(harness: Harness): Promise<void> {
  await harness.database.returnCapacityVault(encryptor).seedOrLoad({
    capacityId: CAPACITY_ID,
    originalOrderGuid: ORIGINAL_ORDER_GUID,
    method: "cash",
    originalAmountCents: 500,
    remainingAmountCents: 500,
    protectedContext: null,
    observedAtIso: T0,
  });
}

type StuckSnapshot = Readonly<{
  actionState: string;
  allocation: Readonly<{
    execution_kind: unknown;
    method: unknown;
    status: unknown;
    external_attempt_kind: unknown;
    external_action_id: unknown;
    durable_attempt_id: unknown;
  }>;
  attemptCount: number;
  bindingCount: number;
}>;

async function snapshot(connection: SqliteConnectionPort): Promise<StuckSnapshot> {
  const action = await connection.getFirst<{ state: unknown }>(
    "SELECT state FROM return_actions WHERE action_id = ?",
    [ACTION_ID],
  );
  const allocation = await connection.getFirst<StuckSnapshot["allocation"]>(
    `SELECT execution_kind, method, status, external_attempt_kind,
      external_action_id, durable_attempt_id
     FROM return_action_allocations WHERE action_id = ?`,
    [ACTION_ID],
  );
  assert.ok(action && allocation);
  return {
    actionState: String(action.state),
    allocation,
    attemptCount: await scalar(connection, "SELECT COUNT(*) AS count FROM payment_attempts"),
    bindingCount: await scalar(connection, "SELECT COUNT(*) AS count FROM payment_action_bindings"),
  };
}

async function attemptState(connection: SqliteConnectionPort): Promise<string | null> {
  const row = await connection.getFirst<{ state: unknown }>("SELECT state FROM payment_attempts");
  return row ? String(row.state) : null;
}

/**
 * 复现 12-02 卡单：用「旧接线」（voucherPreparationStore 不加 vpc_ 前缀）执行一笔代金券代替退款，
 * 结果必须是 unknown，且 allocation 停在 submitted、从未绑定 attempt。
 * 返回的 harness 即「卡住的那台机器」的磁盘状态。
 */
async function reproduceStuckReturn(harness: Harness): Promise<void> {
  await seedCashCapacity(harness);
  const legacy = buildReturnStack({
    harness,
    database: legacyUnprefixedDatabase(harness),
    transportSteps: [],
  });
  const outcome = await legacy.orchestrator.execute(voucherReturnCommand());
  assert.equal(outcome.status, "unknown");
  // 旧接线在准备代金券时就抛了，从未越过 provider 边界。
  assert.deepEqual(legacy.provider.calls, { submit: 0, refund: 0, recover: 0, cancel: 0 });
  assert.equal(legacy.transport.calls.length, 0);
}

// ─────────────────────── 第 2 部分：支付运行时级（真实 PosDatabase） ───────────────────────

test("受保护引用接线：真实支付运行时 + 真实 PosDatabase + 裸 UUID createId，代金券退款的 prepareAttempt 不再抛，建出 Created attempt；旧接线必抛", async () => {
  // 原组合根 / 支付运行时测试不抓这个缺陷：production-payment-runtime.test 的 database 替身里
  // voucherPreparationStore 直接返回 "protected-context"、createId 是 id-N；production-pos-service-composition.test
  // 里是 voucherPreparationStore: () => ({})。两者都不经过真实存储的格式校验。
  for (const wiring of ["legacy", "fixed"] as const) {
    await withHarness(async (harness) => {
      await seedCashCapacity(harness);
      const stack = buildReturnStack({
        harness,
        database: wiring === "legacy" ? legacyUnprefixedDatabase(harness) : harness.database,
        transportSteps: [],
      });
      // 先让账本落下退货单（prepareAttempt 的订单校验与券准备都要求这张 Draft 退货单存在）。
      const ledger = harness.database.returnExecutionLedger(encryptor, {
        createTenderGuid: randomUUID,
        createAuditEventId: randomUUID,
      });
      const draft = await ledgerDraft(ledger);
      const preparation = {
        actionId: draft.actionId,
        allocationId: draft.allocations[0]!.allocationId,
        externalAttemptId: draft.allocations[0]!.externalAttemptId!,
        returnOrderGuid: draft.returnOrderGuid,
        actor: { cashierId: "cashier-1", cashierName: "Cashier", userGuid: null },
        method: "voucher" as const,
        signedAmountCents: -500,
        capacityId: CAPACITY_ID,
        originalOrderGuid: ORIGINAL_ORDER_GUID,
      } satisfies Omit<OnlineReturnRefundInput, "attemptKind" | "externalActionId" | "durableAttemptId">;
      if (wiring === "legacy") {
        await assert.rejects(
          () => stack.runtime.returnRefund!.prepareAttempt(preparation),
          (error: unknown) => error instanceof TypeError &&
            /Voucher preparation reference is invalid/u.test(error.message),
        );
        assert.equal(await scalar(harness.connection, "SELECT COUNT(*) AS count FROM payment_attempts"), 0);
      } else {
        const prepared = await stack.runtime.returnRefund!.prepareAttempt(preparation);
        assert.equal(prepared.attemptKind, "payment-provider");
        assert.equal(await attemptState(harness.connection), "Created");
        const row = await harness.connection.getFirst<{ protected_reference: unknown }>(
          "SELECT protected_reference FROM voucher_prepared_contexts",
        );
        assert.match(String(row?.protected_reference), /^vpc_[0-9a-f-]{36}$/u);
        // prepare 不越过 provider 边界。
        assert.deepEqual(stack.provider.calls, { submit: 0, refund: 0, recover: 0, cancel: 0 });
        assert.equal(stack.transport.calls.length, 0);
      }
    });
  }
});

/** 直接经账本落一笔与 voucherReturnCommand 等价的 action（供不走 execute 的用例使用）。 */
async function ledgerDraft(ledger: ReturnType<PosDatabase["returnExecutionLedger"]>) {
  const command = voucherReturnCommand();
  const draft = {
    actionId: command.actionId,
    requestFingerprint: "fingerprint-voucher-1",
    returnOrderGuid: "return-order-direct-1",
    actionRecoveryToken: "recovery-token-direct-1",
    identity: IDENTITY,
    plan: command.plan,
    supervisorGrantKey: null,
    createdAtIso: T0,
    lines: [returnLineMaterial()],
    allocations: [
      {
        allocationId: "allocation-direct-1",
        index: 0,
        executionKind: "online-refund" as const,
        method: "voucher" as const,
        signedAmountCents: -500,
        capacityId: CAPACITY_ID,
        originalOrderGuid: ORIGINAL_ORDER_GUID,
        offlineCashProof: null,
        externalAttemptId: "external-attempt-direct-1",
        externalAttemptKind: null,
        externalActionId: null,
        durableAttemptId: null,
        status: "created" as const,
        protectedRecoveryKey: null,
      },
    ],
  };
  return ledger.prepareOrLoad(draft);
}

// ─────────────────────────── 第 3 部分：卡住退货恢复 ───────────────────────────

test("卡住退货恢复：复现——旧接线执行代金券代替退款 → unknown，allocation 停在 submitted 且从未绑定 attempt，没有 attempt / 没有调用 provider", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const stuck = await snapshot(harness.connection);
    assert.equal(stuck.actionState, "unknown");
    assert.equal(stuck.allocation.execution_kind, "online-refund");
    assert.equal(stuck.allocation.method, "voucher");
    assert.equal(stuck.allocation.status, "submitted");
    assert.equal(stuck.allocation.external_attempt_kind, null);
    assert.equal(stuck.allocation.external_action_id, null);
    assert.equal(stuck.allocation.durable_attempt_id, null);
    // 券准备在落库前就抛了：没有 attempt、没有 action binding、没有准备上下文。
    assert.equal(stuck.attemptCount, 0);
    assert.equal(stuck.bindingCount, 0);
    assert.equal(await scalar(harness.connection, "SELECT COUNT(*) AS count FROM voucher_prepared_contexts"), 0);
  });
});

test("卡住退货恢复：修复接线后点「恢复退款」——Created attempt 被首次真正发起，签发代金券，退货完成；provider.refund 恰好 1 次、HTTP 发券 POST 恰好 1 次", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const fixed = buildReturnStack({ harness, database: harness.database, transportSteps: [ok(issued())] });

    const outcome = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });

    // a) 结果：completed；attempt 最终 Approved；签发 1 次。
    assert.equal(outcome.status, "completed");
    const done = await snapshot(harness.connection);
    assert.equal(done.actionState, "completed");
    assert.equal(done.allocation.status, "completed");
    assert.equal(done.allocation.external_attempt_kind, "payment-provider");
    assert.ok(done.allocation.durable_attempt_id);
    assert.equal(await attemptState(harness.connection), "Approved");
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
    assert.equal(fixed.transport.refundPosts.length, 1);
    // 退款券码只进二次密文，没有落进明文列。
    assert.equal(
      await scalar(
        harness.connection,
        "SELECT COUNT(*) AS count FROM voucher_protected_attempt_states WHERE protected_reference LIKE 'vpr\\_%' ESCAPE '\\'",
      ),
      1,
    );
    // c) 幂等凭据：同一 attempt 的 idempotencyKey 就是发给券 API 的 idempotencyKey；只有一条 action binding / 一条 attempt。
    const attempt = await harness.connection.getFirst<{ attempt_id: unknown; idempotency_key: unknown }>(
      "SELECT attempt_id, idempotency_key FROM payment_attempts",
    );
    const post = fixed.transport.refundPosts[0]!;
    assert.equal((post.data as { idempotencyKey: string }).idempotencyKey, attempt?.idempotency_key);
    assert.equal((post.data as { orderReference: string }).orderReference.length > 0, true);
    assert.equal(done.attemptCount, 1);
    assert.equal(done.bindingCount, 1);
    // 退货单转为 PendingSync 的本地订单，待同步 outbox 同事务落库。
    assert.equal(
      await scalar(harness.connection, "SELECT COUNT(*) AS count FROM local_orders WHERE state = 'PendingSync' AND order_guid = (SELECT return_order_guid FROM return_actions)"),
      1,
    );
    assert.equal(
      await scalar(harness.connection, "SELECT COUNT(*) AS count FROM outbox_messages WHERE aggregate_id = (SELECT return_order_guid FROM return_actions)"),
      1,
    );
  });
});

test("卡住退货恢复：重复发券风险——完成后再次 recover（同进程 / 重启后）不触碰 provider 与券 API", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const first = buildReturnStack({ harness, database: harness.database, transportSteps: [ok(issued())] });
    assert.equal((await first.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null })).status, "completed");
    assert.equal(first.transport.refundPosts.length, 1);

    const again = await first.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(again.status, "completed");
    // 「App 重启」后新装配的整套栈再恢复一次：仍直接 completed，provider / HTTP 零调用。
    const restarted = buildReturnStack({ harness, database: harness.database, transportSteps: [] });
    assert.equal((await restarted.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null })).status, "completed");
    assert.deepEqual(restarted.provider.calls, { submit: 0, refund: 0, recover: 0, cancel: 0 });
    assert.equal(restarted.transport.calls.length, 0);
    assert.equal(first.transport.refundPosts.length, 1);
    assert.deepEqual(first.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
    assert.equal(await scalar(harness.connection, "SELECT COUNT(*) AS count FROM payment_attempts"), 1);
  });
});

test("卡住退货恢复：重复发券风险——券已签发（attempt Approved）但退货账本记录结果时失败 → 下次 recover 只读到 Approved 直接完成，不再 refund、不再 POST", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const first = buildReturnStack({
      harness,
      database: harness.database,
      transportSteps: [ok(issued())],
      failFirstOutcomeRecord: true,
    });
    const crashed = await first.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    // 账本没能记下结果 → 向 UI 报告 unknown；但券已经签发、attempt 已 Approved。
    assert.equal(crashed.status, "unknown");
    assert.equal(await attemptState(harness.connection), "Approved");
    const parked = await snapshot(harness.connection);
    assert.equal(parked.actionState, "unknown");
    assert.equal(parked.allocation.status, "submitted");
    assert.equal(parked.allocation.external_attempt_kind, "payment-provider", "attempt 已绑定");
    assert.deepEqual(first.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
    assert.equal(first.transport.refundPosts.length, 1);

    const second = buildReturnStack({ harness, database: harness.database, transportSteps: [] });
    const recovered = await second.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(recovered.status, "completed");
    // Approved 的 attempt 在 PaymentAttemptService 里直接返回：provider 零调用、券 API 零调用。
    assert.deepEqual(second.provider.calls, { submit: 0, refund: 0, recover: 0, cancel: 0 });
    assert.equal(second.transport.calls.length, 0);
    assert.equal(await scalar(harness.connection, "SELECT COUNT(*) AS count FROM payment_attempts"), 1);
  });
});

test("卡住退货恢复：Created→Submitted CAS 之后 provider 抛错 → attempt 停在 Unknown；之后 recover 只走 provider.recover，不再 refund，也不发券", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const fixed = buildReturnStack({ harness, database: harness.database, transportSteps: [] });
    fixed.provider.refundFailure = new Error("simulated crash after Created->Submitted CAS");

    const first = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });

    assert.equal(first.status, "unknown");
    assert.equal(await attemptState(harness.connection), "Unknown");
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
    const afterFirst = await snapshot(harness.connection);
    assert.equal(afterFirst.actionState, "unknown");
    // attempt 已绑定到 allocation（即使这次是 unknown，下一次恢复不会再新建 attempt / 券准备）。
    assert.equal(afterFirst.allocation.external_attempt_kind, "payment-provider");
    assert.equal(afterFirst.attemptCount, 1);

    // 第二次恢复：attempt 已是 Unknown，只允许 provider.recover（查询型），refund 次数保持 1。
    fixed.provider.refundFailure = null;
    const second = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 1, cancel: 0 });
    // 这次 refund 在到达真实适配器之前就失败了：没有受保护的 refund-submitted 记录，
    // 真实适配器对「Unknown 且无受保护状态」保守地继续 unknown，绝不发券。
    assert.equal(second.status, "unknown");
    assert.equal(fixed.transport.calls.length, 0);
    assert.equal(await attemptState(harness.connection), "Unknown");
    assert.equal((await snapshot(harness.connection)).attemptCount, 1);
  });
});

test("卡住退货恢复：首个发券 POST 响应丢失 → Unknown；再 recover 只走 provider.recover，用同一 idempotencyKey 重放 POST，不再 provider.refund，最终完成", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const fixed = buildReturnStack({
      harness,
      database: harness.database,
      transportSteps: [lostResponse(), ok(issued())],
    });

    const first = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(first.status, "unknown");
    assert.equal(await attemptState(harness.connection), "Unknown");
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
    assert.equal(fixed.transport.refundPosts.length, 1);

    const second = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(second.status, "completed");
    // provider.refund 仍只有 1 次；第二次是 provider.recover 内部对「refund-submitted」受保护状态的幂等重放。
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 1, cancel: 0 });
    assert.equal(fixed.transport.refundPosts.length, 2);
    const keys = fixed.transport.refundPosts.map((call) => (call.data as { idempotencyKey: string }).idempotencyKey);
    assert.equal(keys[0], keys[1], "两次 POST 必须是同一幂等键，服务端据此只签发一张券");
    const attempt = await harness.connection.getFirst<{ idempotency_key: unknown }>(
      "SELECT idempotency_key FROM payment_attempts",
    );
    assert.equal(keys[0], attempt?.idempotency_key);
    assert.equal(await attemptState(harness.connection), "Approved");
    assert.equal((await snapshot(harness.connection)).actionState, "completed");
  });
});

test("卡住退货恢复：离线时点「恢复退款」——不创建 Created attempt、不发券，仍 unknown；联网后再恢复照常完成", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const fixed = buildReturnStack({ harness, database: harness.database, transportSteps: [ok(issued())] });

    fixed.online.value = false;
    const offline = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(offline.status, "unknown");
    const parked = await snapshot(harness.connection);
    assert.equal(parked.actionState, "unknown");
    assert.equal(parked.allocation.external_attempt_kind, null);
    assert.equal(parked.attemptCount, 0, "离线时不创建会阻塞订单的 Created attempt");
    assert.equal(fixed.transport.calls.length, 0);

    fixed.online.value = true;
    const online = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(online.status, "completed");
    assert.equal(fixed.transport.refundPosts.length, 1);
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
  });
});

test("卡住退货恢复：券服务明确拒绝（HTTP 409）→ attempt Declined、退货作废；再 recover 不重复发起", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const rejected: HbposTransportResponse<unknown> = {
      status: 409,
      data: { success: false, error: { code: "VOUCHER_REFUND_REJECTED" } },
    };
    const fixed = buildReturnStack({ harness, database: harness.database, transportSteps: [rejected] });
    const outcome: ReturnExecutionOutcome = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(outcome.status, "declined");
    assert.equal(await attemptState(harness.connection), "Declined");
    assert.equal((await snapshot(harness.connection)).actionState, "declined");
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });

    const again = await fixed.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(again.status, "declined");
    assert.equal(fixed.transport.refundPosts.length, 1);
    assert.deepEqual(fixed.provider.calls, { submit: 0, refund: 1, recover: 0, cancel: 0 });
  });
});

test("卡住退货恢复：换班后另一位收银员接手恢复（#1539 跨收银员）——代金券准备按「当前收银员」解析身份，与退货单发起人不一致时被拒，保持 unknown 且不发券", async () => {
  await withHarness(async (harness) => {
    await reproduceStuckReturn(harness);
    const other = buildReturnStack({
      harness,
      database: harness.database,
      transportSteps: [ok(issued())],
      cashier: activeCashier("cashier-2", "Second Cashier"),
      allowCrossCashierRecovery: true,
      trustedIdentity: { ...IDENTITY, cashierId: "cashier-2", cashierName: "Second Cashier" },
    });
    // 直接探针：原因不在编排器的 catch 里被吞掉，而是代金券准备（DurableVoucherPreparationService）
    // 用当前收银员 cashier-2 写准备上下文，退货单 local_orders.cashier_id 是发起人 cashier-1，存储拒绝。
    const action = await harness.database.returnExecutionLedger(encryptor, {
      createTenderGuid: randomUUID, createAuditEventId: randomUUID,
    }).load(ACTION_ID);
    const allocation = action!.allocations[0]!;
    await assert.rejects(
      () => other.runtime.returnRefund!.prepareAttempt({
        actionId: action!.actionId,
        allocationId: allocation.allocationId,
        externalAttemptId: allocation.externalAttemptId!,
        returnOrderGuid: action!.returnOrderGuid,
        actor: { cashierId: "cashier-1", cashierName: "Cashier", userGuid: null },
        method: "voucher",
        signedAmountCents: allocation.signedAmountCents,
        capacityId: allocation.capacityId,
        originalOrderGuid: allocation.originalOrderGuid,
      }),
      /Voucher preparation does not match an active persisted order/u,
    );

    const outcome = await other.orchestrator.recover({ actionId: ACTION_ID, recoveryKey: null });
    assert.equal(outcome.status, "unknown");
    assert.equal(other.transport.calls.length, 0);
    assert.equal(other.provider.calls.refund, 0);
    const state = await snapshot(harness.connection);
    assert.equal(state.actionState, "unknown");
    assert.equal(state.allocation.external_attempt_kind, null);
    assert.equal(state.attemptCount, 0);
  });
});

function ok<T>(response: HbposTransportResponse<HbposEnvelope<T>>): HbposTransportResponse<HbposEnvelope<T>> {
  return response;
}
