import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type { SqliteConnectionPort, SqlValue } from "@hb/pos-db/core/db/types";

import { POS_DATABASE_MIGRATIONS } from "@/core/db/migrations";

import { SquareDirectStateRepository } from "./square-direct-state-repository";

const scope = { storeCode: "1042", deviceCode: "POS_1042_0047" };
const payment = { environment: "Production", paymentId: "payment-1", ...scope } as const;

test("真实 SQLite：只有这台设备用当前设备号收成功的 Square 销售收款，才算本机的付款", async () => {
  const { repository, insert } = open();
  insert({ attemptId: "sale", paymentId: "payment-1" });
  assert.equal(await repository.isOwnPayment(payment), true);
  // 付款记录里的环境有大小写两种写法，都要认得。
  insert({ attemptId: "lower", paymentId: "payment-lower", environment: "production" });
  assert.equal(await repository.isOwnPayment({ ...payment, paymentId: "payment-lower" }), true);

  assert.equal(await repository.isOwnPayment({ ...payment, paymentId: "payment-other" }), false);
  assert.equal(await repository.isOwnPayment({ ...payment, environment: "Sandbox" }), false);
  assert.equal(await repository.isOwnPayment({ ...payment, storeCode: "1013" }), false, "换过门店");
  assert.equal(await repository.isOwnPayment({ ...payment, deviceCode: "POS_1042_0099" }), false, "重新注册过");

  for (const [attemptId, change] of [
    ["unknown-result", { state: "Unknown" }],
    ["declined", { state: "Declined" }],
    ["linkly", { provider: "linkly-cloud" }],
    ["refund", { operation: "refund" }],
    ["no-environment", { environment: null }],
  ] as const) {
    insert({ attemptId, paymentId: `payment-${attemptId}`, ...change });
    assert.equal(
      await repository.isOwnPayment({ ...payment, paymentId: `payment-${attemptId}` }),
      false,
      attemptId,
    );
  }
});

test("真实 SQLite：退款的收银员取自退货单，查不到返回 null", async () => {
  const { repository, insert } = open();
  insert({ attemptId: "sale", paymentId: "payment-1", cashierId: "cashier-sale" });
  insert({ attemptId: "refund", paymentId: null, operation: "refund", state: "Submitted", cashierId: "cashier-return" });
  assert.equal(await repository.findRefundCashierId("key-refund"), "cashier-return");
  assert.equal(await repository.findRefundCashierId("key-missing"), null);
});

type AttemptSeed = Readonly<{
  attemptId: string;
  paymentId: string | null;
  provider?: string;
  operation?: string;
  state?: string;
  environment?: string | null;
  cashierId?: string;
}>;

function open() {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  database.exec(POS_DATABASE_MIGRATIONS.map((migration) => migration.sql).join("\n"));
  const connection = {
    async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
      return (database.prepare(sql).get(...(parameters as readonly SQLInputValue[])) as T | undefined) ?? null;
    },
  } as unknown as SqliteConnectionPort;
  let sequence = 0;
  const atIso = "2026-12-07T00:00:00.000Z";
  return {
    repository: new SquareDirectStateRepository(connection, () => atIso),
    /** 每笔付款各配一张自己的单。 */
    insert(seed: AttemptSeed): void {
      const orderGuid = `order-${seed.attemptId}`;
      sequence += 1;
      database
        .prepare(
          `INSERT INTO local_orders (
            order_guid, local_sequence, store_code, device_code, cashier_id, cashier_name, sold_at_iso, state,
            total_cents, discount_cents, actual_amount_cents, original_order_guid, created_at_iso, updated_at_iso
          ) VALUES (?, ?, ?, ?, ?, 'Cashier', ?, 'Draft', 500, 0, 500, NULL, ?, ?)`,
        )
        .run(orderGuid, sequence, scope.storeCode, scope.deviceCode, seed.cashierId ?? "cashier-1", atIso, atIso, atIso);
      database
        .prepare(
          `INSERT INTO payment_attempts (
            attempt_id, idempotency_key, order_guid, provider, operation, amount_cents, state,
            payment_id, created_at_iso, updated_at_iso, provider_environment
          ) VALUES (?, ?, ?, ?, ?, 500, ?, ?, ?, ?, ?)`,
        )
        .run(
          seed.attemptId,
          `key-${seed.attemptId}`,
          orderGuid,
          seed.provider ?? "square",
          seed.operation ?? "purchase",
          seed.state ?? "Approved",
          seed.paymentId,
          atIso,
          atIso,
          seed.environment === undefined ? "Production" : seed.environment,
        );
    },
  };
}
