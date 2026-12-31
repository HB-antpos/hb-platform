import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

import type {
  PersistedInstallmentAction,
  PersistedInstallmentLifecycleAction,
} from "../runtime/production-installment-runtime";

import { applyMigrations, POS_DATABASE_MIGRATIONS } from "./migrations";
import { SqliteInstallmentActionStore } from "./sqlite-installment-action-store";
import type { SensitivePayloadEncryptor } from "./sqlite-repositories";

import { InstallmentParkError } from "@/features/installments/installment-parking";

/**
 * 分期移交（M62 + store park/unpark）。所有用例名统一前缀「分期移交：」。
 * 全部跑在真实 SQLite（node:sqlite）上：唯一索引、触发器与 CHECK 都是真实执行的，不是替身。
 */

const NOW = "2026-12-02T00:00:00.000Z";
const LATER = "2026-12-02T01:00:00.000Z";
const STORE = "STORE-1";
const DEVICE = "IPAD-1";
const TERMINAL = { storeCode: STORE, deviceCode: DEVICE } as const;
const ACTION_A = "10000000-0000-4000-8000-000000000001";
const ACTION_B = "10000000-0000-4000-8000-000000000002";
const ACTION_C = "10000000-0000-4000-8000-000000000003";
const LIFECYCLE_A = "11000000-0000-4000-8000-000000000001";
const INSTALLMENT_1 = "20000000-0000-4000-8000-000000000001";
const INSTALLMENT_2 = "20000000-0000-4000-8000-000000000002";
const PAYMENT_A = "30000000-0000-4000-8000-000000000001";
const PAYMENT_B = "30000000-0000-4000-8000-000000000002";
const LINE = "40000000-0000-4000-8000-000000000001";

const migrationsThrough = (version: number) =>
  POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= version);

function m62() {
  const migration = POS_DATABASE_MIGRATIONS.find((item) => item.version === 62);
  assert.ok(migration, "M62 必须存在");
  return migration;
}

// ───────────────────────── 迁移 ─────────────────────────

test("分期移交：M62 不重建表，带数据从 M61 升级后旧记录 parked=0 且阻断语义不变", async () => {
  await withDatabase(async (connection) => {
    await applyMigrations(connection, () => NOW, migrationsThrough(61));
    // M61 的 schema 还没有 parked 列：用原始 SQL 造「旧版本留下的」数据。
    await rawInsertAction(connection, { actionId: ACTION_A, installmentGuid: INSTALLMENT_1 });
    await rawInsertAction(connection, {
      actionId: ACTION_B,
      installmentGuid: INSTALLMENT_2,
      resolved: true,
    });
    await rawInsertLifecycle(connection, { operationGuid: LIFECYCLE_A, deviceCode: "IPAD-OTHER" });
    const tableSqlBefore = await tableSql(connection, "installment_actions");
    assert.equal(tableSqlBefore.includes("parked"), false);
    const rootPageBefore = await rootPage(connection, "installment_actions");

    await applyMigrations(connection, () => NOW);

    // 不是表重建：表的 rootpage 不变（重建会换新 rootpage），外键引用方无需处理。
    assert.equal(await rootPage(connection, "installment_actions"), rootPageBefore);
    for (const table of ["installment_actions", "installment_lifecycle_actions"]) {
      const column = (await connection.getAll<{ name: string; type: string; notnull: number; dflt_value: string }>(
        `PRAGMA table_info(${table})`,
      )).find((item) => item.name === "parked");
      assert.ok(column, `${table}.parked`);
      assert.equal(column.notnull, 1);
      assert.equal(String(column.dflt_value), "0");
    }
    // 旧记录全部是未移交。
    assert.deepEqual(
      (await connection.getAll<{ id: string; parked: number }>(
        "SELECT action_id AS id, parked FROM installment_actions ORDER BY action_id",
      )).map((row) => [row.id, row.parked]),
      [[ACTION_A, 0], [ACTION_B, 0]],
    );
    assert.equal(
      Number((await connection.getFirst<{ parked: number }>(
        "SELECT parked FROM installment_lifecycle_actions WHERE operation_guid = ?",
        [LIFECYCLE_A],
      ))?.parked),
      0,
    );
    // 唯一阻断索引仍挡第二条「未结且未移交」，已结案的不占位。
    await assert.rejects(
      () => rawInsertAction(connection, { actionId: ACTION_C, installmentGuid: INSTALLMENT_2 }),
      /UNIQUE constraint failed/,
    );
    await assert.rejects(
      () => rawInsertLifecycle(connection, { operationGuid: "11000000-0000-4000-8000-000000000002", deviceCode: "IPAD-OTHER" }),
      /UNIQUE constraint failed/,
    );
    assert.match(await indexSql(connection, "ux_installment_actions_terminal_blocking"), /parked = 0/);
    assert.match(await indexSql(connection, "ux_installment_lifecycle_terminal_blocking"), /parked = 0/);
  });
});

test("分期移交：parked 触发器只允许非 create 且未结案的 action 置 1", async () => {
  await withMigratedDatabase(async (connection) => {
    // create 与已结案的 repayment 都不允许置 parked=1。
    await rawInsertAction(connection, { actionId: ACTION_A, installmentGuid: INSTALLMENT_1, kind: "create" });
    await assert.rejects(
      () => connection.run("UPDATE installment_actions SET parked = 1 WHERE action_id = ?", [ACTION_A]),
      /INSTALLMENT_ACTION_PARK_INVALID/,
    );
    await rawInsertAction(connection, {
      actionId: ACTION_B,
      installmentGuid: INSTALLMENT_2,
      deviceCode: "IPAD-RESOLVED",
      resolved: true,
    });
    await assert.rejects(
      () => connection.run("UPDATE installment_actions SET parked = 1 WHERE action_id = ?", [ACTION_B]),
      /INSTALLMENT_ACTION_PARK_INVALID/,
    );
    // 以 parked=1 直接插入也被拒。
    await assert.rejects(
      () => connection.run(
        `INSERT INTO installment_actions (
          action_id, store_code, device_code, installment_guid, action_kind, idempotency_key,
          payment_guid, payment_method, amount_cents, state, resolution, payload_revision,
          command_ciphertext, created_at_iso, updated_at_iso, resolved_at_iso, parked
        ) VALUES (?, ?, 'IPAD-X', ?, 'repayment', ?, ?, 'cash', 100, 'Created', NULL, 1, ?, ?, ?, NULL, 1)`,
        [ACTION_C, STORE, INSTALLMENT_1, ACTION_C, PAYMENT_A, new Uint8Array([1]), NOW, NOW],
      ),
      /INSTALLMENT_ACTION_PARK_INVALID/,
    );
    // 值域：只能 0 / 1。
    await rawInsertAction(connection, {
      actionId: ACTION_C,
      installmentGuid: INSTALLMENT_2,
      deviceCode: "IPAD-RANGE",
    });
    await assert.rejects(
      () => connection.run("UPDATE installment_actions SET parked = 2 WHERE action_id = ?", [ACTION_C]),
      /CHECK constraint failed/,
    );
    // 合法：未结 repayment 可 0 -> 1 -> 0；不可变触发器不会拦 parked 更新。
    await connection.run("UPDATE installment_actions SET parked = 1 WHERE action_id = ?", [ACTION_C]);
    await connection.run("UPDATE installment_actions SET parked = 0 WHERE action_id = ?", [ACTION_C]);
    // 不能「置 parked=1 的同时结案」。
    await assert.rejects(
      () => connection.run(
        `UPDATE installment_actions
         SET parked = 1, resolution = 'Declined', resolved_at_iso = ?
         WHERE action_id = ?`,
        [NOW, ACTION_C],
      ),
      /INSTALLMENT_ACTION_PARK_INVALID|INSTALLMENT_ACTION_RESOLUTION_INVALID/,
    );

    // lifecycle 同口径。
    await rawInsertLifecycle(connection, { operationGuid: LIFECYCLE_A });
    await connection.run("UPDATE installment_lifecycle_actions SET parked = 1 WHERE operation_guid = ?", [LIFECYCLE_A]);
    await connection.run("UPDATE installment_lifecycle_actions SET parked = 0 WHERE operation_guid = ?", [LIFECYCLE_A]);
    await connection.run(
      `UPDATE installment_lifecycle_actions
       SET resolution = 'Completed', resolved_at_iso = ? WHERE operation_guid = ?`,
      [NOW, LIFECYCLE_A],
    );
    await assert.rejects(
      () => connection.run("UPDATE installment_lifecycle_actions SET parked = 1 WHERE operation_guid = ?", [LIFECYCLE_A]),
      /INSTALLMENT_LIFECYCLE_PARK_INVALID/,
    );
    await assert.rejects(
      () => connection.run(
        `INSERT INTO installment_lifecycle_actions (
          operation_guid, store_code, device_code, installment_guid, action_kind, idempotency_key,
          resolution, payload_revision, command_ciphertext, created_at_iso, updated_at_iso, resolved_at_iso, parked
        ) VALUES (?, ?, 'IPAD-X', ?, 'void', ?, NULL, 1, ?, ?, ?, NULL, 1)`,
        ["11000000-0000-4000-8000-000000000009", STORE, INSTALLMENT_1, "11000000-0000-4000-8000-000000000009", new Uint8Array([1]), NOW, NOW],
      ),
      /INSTALLMENT_LIFECYCLE_PARK_INVALID/,
    );
  });
});

test("分期移交：移交后唯一索引放行新的未结 action，取回撞上占位时是裸约束错误（store 会预检）", async () => {
  await withMigratedDatabase(async (connection) => {
    await rawInsertAction(connection, { actionId: ACTION_A, installmentGuid: INSTALLMENT_1 });
    await connection.run("UPDATE installment_actions SET parked = 1 WHERE action_id = ?", [ACTION_A]);
    // 阻断位已腾出：同一终端可再插一条未结。
    await rawInsertAction(connection, { actionId: ACTION_B, installmentGuid: INSTALLMENT_2 });
    // 再来第三条未结 parked=0 依然被挡。
    await assert.rejects(
      () => rawInsertAction(connection, { actionId: ACTION_C, installmentGuid: INSTALLMENT_2 }),
      /UNIQUE constraint failed/,
    );
    // 直接取回会撞唯一索引——这正是 store.unpark 必须先预检并给出清晰错误码的原因。
    await assert.rejects(
      () => connection.run("UPDATE installment_actions SET parked = 0 WHERE action_id = ?", [ACTION_A]),
      /UNIQUE constraint failed/,
    );
  });
});

test("分期移交：旧代码兼容——不带 parked 的 INSERT 走默认值，旧式阻断查询把已移交的未结当作阻断；库里有更高版本记录时 applyMigrations 不报错", async () => {
  await withMigratedDatabase(async (connection) => {
    // 「旧 JS」的 INSERT 不带 parked 列。
    await rawInsertAction(connection, { actionId: ACTION_A, installmentGuid: INSTALLMENT_1 });
    assert.equal(
      Number((await connection.getFirst<{ parked: number }>("SELECT parked FROM installment_actions"))?.parked),
      0,
    );
    // 移交后：旧式 loadBlocking（没有 parked 条件）仍能看到它——保守、安全，旧 JS 会按原样要求恢复。
    await connection.run("UPDATE installment_actions SET parked = 1 WHERE action_id = ?", [ACTION_A]);
    const legacyRows = await connection.getAll(
      `SELECT action_id FROM installment_actions
       WHERE store_code = ? AND device_code = ? AND resolution IS NULL LIMIT 2`,
      [STORE, DEVICE],
    );
    assert.equal(legacyRows.length, 1);
    // 已知回退边界：此时若又有一条「未结且未移交」，旧式查询看到两条（旧 JS 会按「唯一性被破坏」失败关闭）。
    await rawInsertAction(connection, { actionId: ACTION_B, installmentGuid: INSTALLMENT_2 });
    assert.equal(
      (await connection.getAll(
        `SELECT action_id FROM installment_actions
         WHERE store_code = ? AND device_code = ? AND resolution IS NULL LIMIT 2`,
        [STORE, DEVICE],
      )).length,
      2,
    );

    // 「库版本高于代码已知版本」（OTA 回退到旧 JS）：applyMigrations 只补缺失版本，不报错、不改动。
    await connection.run(
      "INSERT INTO schema_migrations (version, name, applied_at_iso) VALUES (999, 'FUTURE', ?)",
      [NOW],
    );
    await applyMigrations(connection, () => LATER, migrationsThrough(61));
    assert.equal(
      Number((await connection.getFirst<{ count: number }>(
        "SELECT COUNT(*) AS count FROM schema_migrations WHERE version IN (62, 999)",
      ))?.count),
      2,
    );
  });
});

test("分期移交：M62 中途失败整笔回滚，版本号不推进；修好后重跑成功且再次运行幂等", async () => {
  await withDatabase(async (connection) => {
    await applyMigrations(connection, () => NOW, migrationsThrough(61));
    await rawInsertAction(connection, { actionId: ACTION_A, installmentGuid: INSTALLMENT_1 });
    const broken = { ...m62(), sql: `${m62().sql}\nCREATE TABL parked_broken;` };
    await assert.rejects(
      () => applyMigrations(connection, () => NOW, [...migrationsThrough(61), broken]),
      /syntax|near/i,
    );
    assert.equal(
      Number((await connection.getFirst<{ version: number }>("SELECT MAX(version) AS version FROM schema_migrations"))?.version),
      61,
    );
    // ADD COLUMN / 索引重建 / 触发器全部回滚。
    assert.equal((await tableSql(connection, "installment_actions")).includes("parked"), false);
    assert.equal((await tableSql(connection, "installment_lifecycle_actions")).includes("parked"), false);
    assert.equal((await indexSql(connection, "ux_installment_actions_terminal_blocking")).includes("parked"), false);
    assert.equal(
      Number((await connection.getFirst<{ count: number }>(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_installment_%parked%'",
      ))?.count),
      0,
    );
    // 旧数据完好。
    assert.equal(
      Number((await connection.getFirst<{ count: number }>("SELECT COUNT(*) AS count FROM installment_actions"))?.count),
      1,
    );

    await applyMigrations(connection, () => NOW);
    await applyMigrations(connection, () => NOW);
    assert.equal(
      Number((await connection.getFirst<{ count: number }>(
        "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 62",
      ))?.count),
      1,
    );
  });
});

// ───────────────────────── store ─────────────────────────

test("分期移交：park 后 loadBlocking 不再返回，资金事实原样保留，阻断位让给新 action", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(repaymentCandidate(ACTION_A, INSTALLMENT_1));
    assert.equal((await store.loadBlocking(TERMINAL))?.action.actionId, ACTION_A);

    await store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });
    assert.equal(await store.loadBlocking(TERMINAL), null);
    assert.equal(await store.hasParked(TERMINAL), true);
    // 资金事实原样保留：仍是未结、状态不变。
    const row = await connection.getFirst<{ resolution: unknown; state: string; parked: number }>(
      "SELECT resolution, state, parked FROM installment_actions WHERE action_id = ?",
      [ACTION_A],
    );
    assert.deepEqual({ ...row }, { resolution: null, state: "Created", parked: 1 });

    // 阻断位已空出：另一分期单的新 action 可创建，且成为唯一阻断。
    const created = await store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2));
    assert.equal(created.created, true);
    assert.equal((await store.loadBlocking(TERMINAL))?.action.actionId, ACTION_B);
    // 新的未结 action 占着阻断位时，已移交的那笔仍保持移交（不会被偷偷放回）。
    assert.equal(await store.hasParked(TERMINAL), true);
  });
});

test("分期移交：同一分期单已有被移交动作时，payment 与 lifecycle 两本账都拒绝新建", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(repaymentCandidate(ACTION_A, INSTALLMENT_1));
    await store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });

    await assert.rejects(
      () => store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_1)),
      (error: unknown) =>
        error instanceof InstallmentParkError &&
        error.code === "INSTALLMENT_PARKED_FOR_SAME_INSTALLMENT",
    );
    await assert.rejects(
      () => store.createLifecycleIfNone(lifecycleCandidate(LIFECYCLE_A, INSTALLMENT_1, "void")),
      (error: unknown) =>
        error instanceof InstallmentParkError &&
        error.code === "INSTALLMENT_PARKED_FOR_SAME_INSTALLMENT",
    );
    // 别的分期单不受影响。
    assert.equal(
      (await store.createLifecycleIfNone(lifecycleCandidate(LIFECYCLE_A, INSTALLMENT_2, "pickup"))).created,
      true,
    );
  });
});

test("分期移交：create 一律拒绝移交且仍阻塞；已移交 / 已结案 / 别的终端 / 不存在都给清晰错误码", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(createCandidate(ACTION_A, INSTALLMENT_1));
    await assertParkCode(
      () => store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL }),
      "INSTALLMENT_PARK_CREATE_NOT_ALLOWED",
    );
    // 仍是阻断位的占用者。
    assert.equal((await store.loadBlocking(TERMINAL))?.action.actionId, ACTION_A);
    assert.equal(await store.hasParked(TERMINAL), false);

    // 已结案：先走 ProviderPending 再 decline。
    await store.transition({ actionId: ACTION_A, expectedState: "Created", nextState: "ProviderPending", terminal: TERMINAL });
    await store.decline({ actionId: ACTION_A, expectedState: "ProviderPending", terminal: TERMINAL });
    await assertParkCode(
      () => store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL }),
      "INSTALLMENT_PARK_NOT_FOUND",
    );

    await store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2));
    await assertParkCode(
      () => store.park({ ledger: "payment", id: ACTION_B, terminal: { storeCode: STORE, deviceCode: "IPAD-OTHER" } }),
      "INSTALLMENT_PARK_NOT_FOUND",
    );
    await assertParkCode(
      () => store.park({ ledger: "payment", id: ACTION_C, terminal: TERMINAL }),
      "INSTALLMENT_PARK_NOT_FOUND",
    );
    await store.park({ ledger: "payment", id: ACTION_B, terminal: TERMINAL });
    await assertParkCode(
      () => store.park({ ledger: "payment", id: ACTION_B, terminal: TERMINAL }),
      "INSTALLMENT_PARK_ALREADY_PARKED",
    );
  });
});

test("分期移交：unpark 在已有未结 action 时给清晰错误码，否则放回阻断位；未移交的 unpark 被拒", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(repaymentCandidate(ACTION_A, INSTALLMENT_1));
    await assertParkCode(
      () => store.unpark({ ledger: "payment", id: ACTION_A, terminal: TERMINAL }),
      "INSTALLMENT_UNPARK_NOT_PARKED",
    );
    await store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });
    await store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2));

    // 本终端已有另一笔未结：拒绝，且是业务错误码而不是裸 SQLite 约束错误。
    await assertParkCode(
      () => store.unpark({ ledger: "payment", id: ACTION_A, terminal: TERMINAL }),
      "INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE",
    );
    assert.equal(await store.hasParked(TERMINAL), true);
    assert.equal((await store.loadBlocking(TERMINAL))?.action.actionId, ACTION_B);

    // 先把 B 结案，再取回 A。
    await store.transition({ actionId: ACTION_B, expectedState: "Created", nextState: "ProviderPending", terminal: TERMINAL });
    await store.decline({ actionId: ACTION_B, expectedState: "ProviderPending", terminal: TERMINAL });
    await store.unpark({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });
    assert.equal((await store.loadBlocking(TERMINAL))?.action.actionId, ACTION_A);
    assert.equal(await store.hasParked(TERMINAL), false);
  });
});

test("分期移交：lifecycle（作废 / 提货）同样可移交、列出与取回，且与 payment 互斥语义只看未移交", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createLifecycleIfNone(lifecycleCandidate(LIFECYCLE_A, INSTALLMENT_1, "pickup"));
    // 未移交时仍挡 payment 创建。
    await assert.rejects(
      () => store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2)),
      /lifecycle action blocks payment creation/,
    );
    await store.park({ ledger: "lifecycle", id: LIFECYCLE_A, terminal: TERMINAL });
    assert.equal(await store.loadLifecycleBlocking(TERMINAL), null);
    // 移交后放行 payment 创建。
    assert.equal((await store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2))).created, true);

    const parked = await store.listParked(TERMINAL);
    assert.equal(parked.length, 1);
    assert.equal(parked[0]?.ledger, "lifecycle");
    assert.equal(parked[0]?.createdAtIso, NOW);

    await assertParkCode(
      () => store.unpark({ ledger: "lifecycle", id: LIFECYCLE_A, terminal: TERMINAL }),
      "INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE",
    );
    await store.transition({ actionId: ACTION_B, expectedState: "Created", nextState: "ProviderPending", terminal: TERMINAL });
    await store.decline({ actionId: ACTION_B, expectedState: "ProviderPending", terminal: TERMINAL });
    await store.unpark({ ledger: "lifecycle", id: LIFECYCLE_A, terminal: TERMINAL });
    assert.equal((await store.loadLifecycleBlocking(TERMINAL))?.operationGuid, LIFECYCLE_A);
    assert.equal(await store.hasParked(TERMINAL), false);
  });
});

test("分期移交：listParked 解密并按创建时间排序，只含本终端的未结已移交动作；resolved 后不再列出", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(repaymentCandidate(ACTION_A, INSTALLMENT_1));
    await store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });
    await store.createLifecycleIfNone(lifecycleCandidate(LIFECYCLE_A, INSTALLMENT_2, "void"));
    await store.park({ ledger: "lifecycle", id: LIFECYCLE_A, terminal: TERMINAL });
    // 另一终端的移交不会出现在本终端的列表里。
    const other = { storeCode: STORE, deviceCode: "IPAD-OTHER" };
    await store.createIfNone(repaymentCandidate(ACTION_B, INSTALLMENT_2, "IPAD-OTHER"));
    await store.park({ ledger: "payment", id: ACTION_B, terminal: other });

    const parked = await store.listParked(TERMINAL);
    assert.deepEqual(
      parked.map((item) => [item.ledger, item.ledger === "payment" ? item.action.action.actionId : item.action.operationGuid]),
      [["payment", ACTION_A], ["lifecycle", LIFECYCLE_A]],
    );
    assert.equal(parked[0]?.ledger === "payment" && parked[0].action.command.cashierName, "Alice");

    // 写入类 CAS 按 actionId 精确更新、不看 parked：被移交的 action 一旦结案就不再列出，也不再算 hasParked。
    await store.transition({ actionId: ACTION_A, expectedState: "Created", nextState: "ProviderPending", terminal: TERMINAL });
    await store.decline({ actionId: ACTION_A, expectedState: "ProviderPending", terminal: TERMINAL });
    assert.deepEqual(
      (await store.listParked(TERMINAL)).map((item) => item.ledger),
      ["lifecycle"],
    );
  });
});

test("分期移交：坏密文不能被移交；hasParked 只数行不解密，密文损坏也保守阻断", async () => {
  await withMigratedDatabase(async (connection) => {
    const store = newStore(connection);
    await store.createIfNone(repaymentCandidate(ACTION_A, INSTALLMENT_1));
    // 用另一个 encryptor 读：解密失败，必须失败关闭且不改 parked。
    const wrong = new SqliteInstallmentActionStore(connection, new RecordingEncryptor(), () => NOW);
    await assert.rejects(
      () => wrong.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL }),
      /ciphertext or binding is invalid/,
    );
    assert.equal(
      Number((await connection.getFirst<{ parked: number }>("SELECT parked FROM installment_actions"))?.parked),
      0,
    );

    await store.park({ ledger: "payment", id: ACTION_A, terminal: TERMINAL });
    assert.equal(await wrong.hasParked(TERMINAL), true);
    await assert.rejects(() => wrong.listParked(TERMINAL), /ciphertext or binding is invalid/);
  });
});

// ───────────────────────── helpers ─────────────────────────

async function assertParkCode(
  operation: () => Promise<unknown>,
  code: InstallmentParkError["code"],
): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof InstallmentParkError, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

function newStore(connection: SqliteConnectionPort): SqliteInstallmentActionStore {
  return new SqliteInstallmentActionStore(connection, sharedEncryptor, () => NOW);
}

function createCandidate(actionId: string, installmentGuid: string): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId,
      idempotencyKey: actionId,
      kind: "create" as const,
      installmentGuid,
      paymentGuid: PAYMENT_A,
      method: "card" as const,
      amountCents: 2_000,
    }),
    command: Object.freeze({
      deviceCode: DEVICE,
      cashierId: "cashier-1",
      cashierName: "Alice",
      kind: "create" as const,
      installmentGuid,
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

function repaymentCandidate(
  actionId: string,
  installmentGuid: string,
  deviceCode = DEVICE,
): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId,
      idempotencyKey: actionId,
      kind: "repayment" as const,
      installmentGuid,
      paymentGuid: actionId === ACTION_A ? PAYMENT_A : PAYMENT_B,
      method: "cash" as const,
      amountCents: 500,
    }),
    command: Object.freeze({
      deviceCode,
      cashierId: "cashier-1",
      cashierName: "Alice",
      kind: "repayment" as const,
      installmentGuid,
    }),
    deviceCode,
    intentFingerprint: '{"kind":"repayment"}',
    state: "Created" as const,
    storeCode: STORE,
  });
}

function lifecycleCandidate(
  operationGuid: string,
  installmentGuid: string,
  kind: "void" | "pickup",
): PersistedInstallmentLifecycleAction {
  const common = {
    deviceCode: DEVICE,
    cashierId: "cashier-1",
    cashierName: "Alice",
    installmentGuid,
    operationGuid,
    idempotencyKey: operationGuid,
  } as const;
  return Object.freeze({
    operationGuid,
    idempotencyKey: operationGuid,
    kind,
    installmentGuid,
    storeCode: STORE,
    deviceCode: DEVICE,
    originalDeviceCode: DEVICE,
    command:
      kind === "void"
        ? Object.freeze({ ...common, voidedAtIso: NOW, reason: "reason" })
        : Object.freeze({ ...common, confirmedAtIso: NOW, note: null }),
    intentFingerprint: `sha256:${"b".repeat(64)}`,
  });
}

/** 旧 schema（M61）下的原始插入：不带 parked 列，模拟旧版本留下的数据。 */
async function rawInsertAction(
  connection: SqliteConnectionPort,
  input: Readonly<{
    actionId: string;
    installmentGuid: string;
    kind?: "create" | "repayment";
    deviceCode?: string;
    resolved?: boolean;
  }>,
): Promise<void> {
  const kind = input.kind ?? "repayment";
  await connection.run(
    `INSERT INTO installment_actions (
      action_id, store_code, device_code, installment_guid, action_kind, idempotency_key,
      payment_guid, payment_method, amount_cents, state, resolution, payload_revision,
      command_ciphertext, created_at_iso, updated_at_iso, resolved_at_iso
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'cash', 500, ?, ?, 1, ?, ?, ?, ?)`,
    [
      input.actionId,
      STORE,
      input.deviceCode ?? DEVICE,
      input.installmentGuid,
      kind,
      input.actionId,
      PAYMENT_A,
      input.resolved ? "ProviderPending" : "Created",
      input.resolved ? "Declined" : null,
      new Uint8Array([1]),
      NOW,
      NOW,
      input.resolved ? NOW : null,
    ],
  );
}

async function rawInsertLifecycle(
  connection: SqliteConnectionPort,
  input: Readonly<{ operationGuid: string; deviceCode?: string }>,
): Promise<void> {
  await connection.run(
    `INSERT INTO installment_lifecycle_actions (
      operation_guid, store_code, device_code, installment_guid, action_kind, idempotency_key,
      resolution, payload_revision, command_ciphertext, created_at_iso, updated_at_iso, resolved_at_iso
    ) VALUES (?, ?, ?, ?, 'void', ?, NULL, 1, ?, ?, ?, NULL)`,
    [
      input.operationGuid,
      STORE,
      input.deviceCode ?? DEVICE,
      INSTALLMENT_1,
      input.operationGuid,
      new Uint8Array([1]),
      NOW,
      NOW,
    ],
  );
}

async function tableSql(connection: SqliteConnectionPort, name: string): Promise<string> {
  return String(
    (await connection.getFirst<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      [name],
    ))?.sql,
  );
}

async function indexSql(connection: SqliteConnectionPort, name: string): Promise<string> {
  return String(
    (await connection.getFirst<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
      [name],
    ))?.sql,
  );
}

async function rootPage(connection: SqliteConnectionPort, name: string): Promise<number> {
  return Number(
    (await connection.getFirst<{ rootpage: number }>(
      "SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = ?",
      [name],
    ))?.rootpage,
  );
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

/** 同一个用例里创建 / 读取共用的 encryptor（密文只是序号，换一个实例就解不开）。 */
const sharedEncryptor = new RecordingEncryptor();

class SystemSqliteConnection implements SqliteConnectionPort {
  private transactionTail: Promise<void> = Promise.resolve();

  public constructor(private readonly database: DatabaseSync) {
    this.database.exec("PRAGMA foreign_keys = ON;");
  }

  public async exec(sql: string): Promise<void> {
    this.database.exec(sql);
  }

  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    const result = this.database.prepare(sql).run(...parameters.map(toSqliteValue));
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  }

  public async getFirst<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<T | null> {
    return (
      (this.database.prepare(sql).get(...parameters.map(toSqliteValue)) as T | undefined) ?? null
    );
  }

  public async getAll<T extends object>(sql: string, parameters: readonly SqlValue[] = []): Promise<readonly T[]> {
    return this.database.prepare(sql).all(...parameters.map(toSqliteValue)) as T[];
  }

  public withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    const execute = async (): Promise<T> => {
      this.database.exec("BEGIN IMMEDIATE;");
      try {
        const result = await operation(new TransactionConnection(this.database));
        this.database.exec("COMMIT;");
        return result;
      } catch (error) {
        this.database.exec("ROLLBACK;");
        throw error;
      }
    };
    const result = this.transactionTail.then(execute, execute);
    this.transactionTail = result.then(() => undefined, () => undefined);
    return result;
  }

  public async close(): Promise<void> {
    this.database.close();
  }
}

class TransactionConnection extends SystemSqliteConnection {
  public override withExclusiveTransaction<T>(): Promise<T> {
    throw new Error("Nested transaction is not supported.");
  }

  public override async close(): Promise<void> {
    throw new Error("Transaction cannot close the database.");
  }
}

function toSqliteValue(value: SqlValue): SQLInputValue {
  return value;
}

async function withMigratedDatabase(
  operation: (connection: SystemSqliteConnection) => Promise<void>,
): Promise<void> {
  await withDatabase(async (connection) => {
    await applyMigrations(connection, () => NOW);
    await operation(connection);
  });
}

async function withDatabase(
  operation: (connection: SystemSqliteConnection) => Promise<void>,
): Promise<void> {
  const connection = new SystemSqliteConnection(new DatabaseSync(":memory:"));
  try {
    await operation(connection);
  } finally {
    await connection.close();
  }
}
