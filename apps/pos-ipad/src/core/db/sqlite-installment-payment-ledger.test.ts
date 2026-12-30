import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import type {
  InstallmentApprovedPaymentMaterial,
  InstallmentOriginalTenderEvidence,
  InstallmentProviderAttemptPlan,
  InstallmentProviderAttemptRecord,
} from "../runtime/production-installment-payment-adapter";
import type { InstallmentProtectedProvenanceImport } from "../runtime/production-installment-refund-provenance";
import type { PersistedInstallmentAction } from "../runtime/production-installment-runtime";

import { applyMigrations, POS_DATABASE_MIGRATIONS } from "./migrations";

/**
 * 这些「升级到 M43 / M55 / M57」用例会在旧 schema 上通过当前 SqliteInstallmentActionStore 造数据，
 * 而 store 的阻断查询带 parked 条件（M62）。生产上迁移总是整套跑完才用 store；
 * 这里只把与升级目标无关的 M62（仅改 installment_actions / installment_lifecycle_actions）提前一并应用。
 */
const PARKING_MIGRATION_VERSION = 62;
import { PosDatabase } from "./pos-database";
import { SqliteInstallmentActionStore } from "./sqlite-installment-action-store";
import { SqliteInstallmentPaymentPersistenceFacade } from "./sqlite-installment-payment-persistence";
import { SqliteInstallmentProviderAttemptStore } from "./sqlite-installment-provider-attempt-store";
import { SqliteInstallmentRefundProvenanceVault } from "./sqlite-installment-refund-provenance-vault";
import {
  SqliteInstallmentVoucherContext,
  SqliteInstallmentVoucherIntentVault,
  SqliteInstallmentVoucherMaterialStore,
  SqliteInstallmentVoucherProtectedTokenStore,
} from "./sqlite-installment-voucher-persistence";
import type { SensitivePayloadEncryptor } from "./sqlite-repositories";
import type {
  SqliteConnectionPort,
  SqliteDriverPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";

const NOW = "2026-07-29T01:00:00.000Z";
const ACTION_ID = "10000000-0000-4000-8000-000000000001";
const INSTALLMENT_GUID = "20000000-0000-4000-8000-000000000001";
const PAYMENT_GUID = "30000000-0000-4000-8000-000000000001";
const STORE_CODE = "STORE-1";
const DEVICE_CODE = "IPAD-1";
const CASHIER_ID = "cashier-1";
const ATTEMPT_ID = "40000000-0000-4000-8000-000000000001";
const EVIDENCE_ID = "50000000-0000-4000-8000-000000000001";
const REFUND_PAYMENT_GUID =
  "30000000-0000-4000-8000-000000000010";

test("M22 原子建立独立分期支付、券和退款来源账本，失败不推进版本", async () => {
  await withDatabase(async (connection) => {
    const throughM21 = POS_DATABASE_MIGRATIONS.filter(
      (migration) => migration.version <= 21,
    );
    await applyMigrations(connection, () => NOW, throughM21);
    assert.equal(await schemaVersion(connection), 21);

    const m22 = POS_DATABASE_MIGRATIONS.find(
      (migration) => migration.version === 22,
    );
    assert.ok(m22);

    await assert.rejects(
      () =>
        applyMigrations(connection, () => NOW, [
          ...throughM21,
          {
            ...m22,
            sql: `${m22.sql}\nCREATE TABL invalid_m22;`,
          },
        ]),
      /syntax|near/i,
    );
    assert.equal(await schemaVersion(connection), 21);
    assert.equal(
      await tableExists(connection, "installment_provider_attempts"),
      false,
    );

    await applyMigrations(connection, () => NOW);
    assert.equal(
      await schemaVersion(connection),
      POS_DATABASE_MIGRATIONS.at(-1)?.version,
    );
    for (const tableName of [
      "installment_voucher_intents",
      "installment_provider_plans",
      "installment_provider_attempts",
      "installment_cash_settlements",
      "installment_approved_materials",
      "installment_original_tender_evidence",
      "installment_refund_provenance_snapshots",
      "installment_refund_provenance_items",
      "installment_voucher_protected_states",
    ]) {
      assert.equal(await tableExists(connection, tableName), true, tableName);
    }
    for (const triggerName of [
      "trg_installment_provider_attempts_update_guard",
      "trg_installment_provider_attempts_no_delete",
      "trg_installment_cash_settlements_update_guard",
      "trg_installment_cash_settlements_no_delete",
      "trg_installment_voucher_intents_immutable",
      "trg_installment_voucher_intents_no_delete",
    ]) {
      assert.equal(
        await triggerExists(connection, triggerName),
        true,
        triggerName,
      );
    }
  });
});

test("voucher intent 按完整 action/terminal/payment 绑定，secret 仅入二次密文且冲突拒绝", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const vault = new SqliteInstallmentVoucherIntentVault(
      connection,
      encryptor,
      () => NOW,
    );
    const intent = voucherIntent();

    await vault.stage(intent);
    await vault.stage(intent);
    assert.equal(encryptor.encryptedPlaintexts.length, 1);
    assert.deepEqual(await vault.load(ACTION_ID), intent);

    const row = await connection.getFirst<Record<string, unknown>>(
      "SELECT * FROM installment_voucher_intents WHERE action_id = ?",
      [ACTION_ID],
    );
    assert.ok(row);
    assert.ok(row.intent_ciphertext instanceof Uint8Array);
    const plainColumns = JSON.stringify(row);
    assert.equal(plainColumns.includes("PRIVATE-VOUCHER-CODE"), false);
    assert.equal(plainColumns.includes("PRIVATE-LOCK-TOKEN"), false);
    const encryptedEnvelope = encryptor.encryptedPlaintexts[0] ?? "";
    assert.equal(encryptedEnvelope.includes("PRIVATE-VOUCHER-CODE"), true);
    assert.equal(encryptedEnvelope.includes("PRIVATE-LOCK-TOKEN"), false);

    for (const conflict of [
      voucherIntent({ voucherReference: "OTHER-CODE" }),
      voucherIntent({ voucherReservationToken: "PRIVATE-LOCK-TOKEN" }),
      voucherIntent({ deviceCode: "IPAD-OTHER" }),
      voucherIntent({ paymentGuid: "30000000-0000-4000-8000-000000000002" }),
      voucherIntent({ cashierId: "cashier-2" }),
      voucherIntent({ amountCents: 2_001 }),
    ]) {
      await assert.rejects(() => vault.stage(conflict), /conflict|bound|intent/i);
    }
    assert.equal(
      await scalar(
        connection,
        "SELECT COUNT(*) AS count FROM installment_voucher_intents",
      ),
      1,
    );

    await assert.rejects(
      () =>
        connection.run(
          "UPDATE installment_voucher_intents SET store_code = 'OTHER' WHERE action_id = ?",
          [ACTION_ID],
        ),
      /IMMUTABLE/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          "DELETE FROM installment_voucher_intents WHERE action_id = ?",
          [ACTION_ID],
        ),
      /DELETE_FORBIDDEN/i,
    );
  });
});

test("provider plan 按 action 原子 bind-or-get，identity 与 protected payload 不可改删", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    const action = createAction();
    await actionStore.createIfNone(action);
    const providerPending = await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });

    const store = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    assert.deepEqual(await store.loadAction(ACTION_ID), providerPending);
    const plan = purchasePlan();
    assert.deepEqual(await store.bindPlanOrGet(plan), plan);
    encryptor.failEncryption = true;
    assert.deepEqual(await store.bindPlanOrGet(plan), plan);
    encryptor.failEncryption = false;
    assert.deepEqual(await store.loadPlan(ACTION_ID), plan);

    const row = await connection.getFirst<Record<string, unknown>>(
      "SELECT * FROM installment_provider_attempts WHERE attempt_id = ?",
      [ATTEMPT_ID],
    );
    assert.ok(row);
    assert.ok(row.protected_payload_ciphertext instanceof Uint8Array);
    assert.equal(JSON.stringify(row).includes("SQ-CHECKOUT-SECRET"), false);
    assert.equal(
      encryptor.encryptedPlaintexts.some((plain) =>
        plain.includes("SQ-CHECKOUT-SECRET"),
      ),
      true,
    );

    await assert.rejects(
      () =>
        store.bindPlanOrGet(
          purchasePlan({
            paymentGuid: "30000000-0000-4000-8000-000000000099",
          }),
        ),
      /conflict|plan/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          "UPDATE installment_provider_attempts SET payment_guid = 'OTHER' WHERE attempt_id = ?",
          [ATTEMPT_ID],
        ),
      /UPDATE_INVALID/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          "DELETE FROM installment_provider_attempts WHERE attempt_id = ?",
          [ATTEMPT_ID],
        ),
      /DELETE_FORBIDDEN/i,
    );
  });
});

test("attempt 仅按合法状态与完整 expected CAS，Approved material 和原付款证据同事务提交", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const store = await createPurchaseStore(connection, encryptor);
    const created = purchasePlan().attempts[0]!;
    const submitted = withAttempt(created, {
      state: "Submitted",
      updatedAtIso: "2026-07-29T01:00:00.001Z",
    });
    assert.equal(
      await store.compareAndUpdateAttempt({
        expected: created,
        nextAttempt: submitted.attempt,
      }),
      true,
    );
    assert.equal(
      await store.compareAndUpdateAttempt({
        expected: created,
        nextAttempt: withAttempt(created, {
          state: "Cancelled",
          updatedAtIso: "2026-07-29T01:00:00.002Z",
        }).attempt,
      }),
      false,
    );

    const approved = withAttempt(submitted, {
      state: "Approved",
      updatedAtIso: "2026-07-29T01:00:00.003Z",
      receiptText: "PRIVATE RECEIPT",
      references: {
        ...submitted.attempt.references,
        paymentId: "SQ-PAYMENT-PRIVATE",
      },
    });
    const material = cardMaterial();
    await assert.rejects(
      () =>
        store.compareAndUpdateAttempt({
          expected: submitted,
          nextAttempt: approved.attempt,
          approvedMaterial: {
            ...material,
            evidence: { ...material.evidence, amountCents: 1_999 },
          },
        }),
      /material|amount|evidence/i,
    );
    assert.equal(
      (await store.loadPlan(ACTION_ID))?.attempts[0]?.attempt.state,
      "Submitted",
    );

    encryptor.failEncryption = true;
    await assert.rejects(
      () =>
        store.compareAndUpdateAttempt({
          expected: submitted,
          nextAttempt: approved.attempt,
          approvedMaterial: material,
        }),
      /TEST_ENCRYPTION_FAILURE/,
    );
    encryptor.failEncryption = false;
    assert.equal(
      (await store.loadPlan(ACTION_ID))?.attempts[0]?.attempt.state,
      "Submitted",
    );

    assert.equal(
      await store.compareAndUpdateAttempt({
        expected: submitted,
        nextAttempt: approved.attempt,
        approvedMaterial: material,
      }),
      true,
    );
    assert.deepEqual(await store.loadApprovedMaterial(ATTEMPT_ID), material);
    assert.deepEqual(
      (await store.loadPlan(ACTION_ID))?.attempts[0],
      approved,
    );

    const evidence = await connection.getFirst<Record<string, unknown>>(
      `SELECT * FROM installment_original_tender_evidence
       WHERE evidence_id = ?`,
      [EVIDENCE_ID],
    );
    assert.ok(evidence);
    assert.equal(evidence.origin_action_id, ACTION_ID);
    assert.equal(evidence.payment_guid, PAYMENT_GUID);
    assert.equal(evidence.source_attempt_id, ATTEMPT_ID);
    assert.ok(evidence.protected_payload_ciphertext instanceof Uint8Array);
    assert.equal(JSON.stringify(evidence).includes("SQ-PAYMENT-PRIVATE"), false);
    assert.equal(
      encryptor.encryptedPlaintexts.some((plain) =>
        plain.includes("SQ-PAYMENT-PRIVATE"),
      ),
      true,
    );

    await assert.rejects(
      () =>
        connection.run(
          "DELETE FROM installment_approved_materials WHERE attempt_id = ?",
          [ATTEMPT_ID],
        ),
      /DELETE_FORBIDDEN/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          "DELETE FROM installment_original_tender_evidence WHERE evidence_id = ?",
          [EVIDENCE_ID],
        ),
      /DELETE_FORBIDDEN/i,
    );
  });
});

test("Zeller 分期尝试：reference 随计划落库，批准后可原样读回，原付款证据登记为 zeller 并留底交易号", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    // action 里冻结的刷卡通道是 zeller：写得进去，也读得回来。
    const base = createAction();
    await actionStore.createIfNone(
      Object.freeze({
        ...base,
        command: Object.freeze({ ...base.command, cardProvider: "zeller" as const }),
      }),
    );
    await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const reference = `HBZ-${ATTEMPT_ID.replaceAll("-", "")}`;
    const transactionUuid = "65c4b343-03e6-49ef-a54d-012e3f2c222c";
    const square = purchasePlan().attempts[0]!;
    const created: InstallmentProviderAttemptRecord = Object.freeze({
      ...square,
      attempt: Object.freeze({
        ...square.attempt,
        provider: "zeller" as const,
        references: Object.freeze({ ...emptyReferences(), txnRef: reference }),
      }),
    });
    await store.bindPlanOrGet(
      Object.freeze({ ...purchasePlan(), attempts: Object.freeze([created]) }),
    );
    // 重启后读回：通道仍是 zeller，reference 一字不差（恢复时只能靠它查回交易）。
    const reloaded = (await store.loadPlan(ACTION_ID))?.attempts[0];
    assert.equal(reloaded?.attempt.provider, "zeller");
    assert.equal(reloaded?.attempt.references.txnRef, reference);

    const submitted = withAttempt(created, {
      state: "Submitted",
      updatedAtIso: "2026-07-29T01:00:00.001Z",
    });
    assert.equal(
      await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }),
      true,
    );
    const approved = withAttempt(submitted, {
      state: "Approved",
      updatedAtIso: "2026-07-29T01:00:00.003Z",
      receiptText: "PRIVATE RECEIPT",
      references: { ...submitted.attempt.references, paymentId: transactionUuid },
    });
    const squareMaterial = cardMaterial();
    const material = Object.freeze({
      ...squareMaterial,
      evidence: Object.freeze({
        ...squareMaterial.evidence,
        provider: "zeller" as const,
        processor: "Zeller" as const,
        txnRef: transactionUuid,
        refundReference: null,
      }),
    });
    assert.equal(
      await store.compareAndUpdateAttempt({
        expected: submitted,
        nextAttempt: approved.attempt,
        approvedMaterial: material,
      }),
      true,
    );

    const persisted = (await store.loadPlan(ACTION_ID))?.attempts[0];
    assert.equal(persisted?.attempt.state, "Approved");
    assert.equal(persisted?.attempt.references.txnRef, reference);
    assert.equal(persisted?.attempt.references.paymentId, transactionUuid);
    const evidence = await connection.getFirst<{ provider: unknown; method: unknown; amount_cents: unknown }>(
      "SELECT provider, method, amount_cents FROM installment_original_tender_evidence WHERE evidence_id = ?",
      [EVIDENCE_ID],
    );
    assert.deepEqual({ ...evidence }, { provider: "zeller", method: "card", amount_cents: 2_000 });
    // 原付款证据的密文里留了 reference 和交易号。
    assert.ok(
      encryptor.encryptedPlaintexts.some(
        (plaintext) =>
          plaintext.includes('"kind":"zeller"') &&
          plaintext.includes(reference) &&
          plaintext.includes(transactionUuid),
      ),
    );
  });
});

test("Square 分期尝试：冻结的环境随计划落库并原样读回，批准完成后不进入 Linkly ACK 门禁", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const terminal = { storeCode: STORE_CODE, deviceCode: DEVICE_CODE };
    const actions = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actions.createIfNone(createAction());
    await actions.transition({ actionId: ACTION_ID, expectedState: "Created", nextState: "ProviderPending", terminal });
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const plan = purchasePlan();
    const base = plan.attempts[0]!;
    const created: InstallmentProviderAttemptRecord = Object.freeze({
      ...base,
      attempt: Object.freeze({ ...base.attempt, providerEnvironment: "Production" }),
    });
    await store.bindPlanOrGet(Object.freeze({ ...plan, attempts: Object.freeze([created]) }));
    const submitted = withAttempt(created, { state: "Submitted", updatedAtIso: "2026-07-29T01:00:00.001Z" });
    assert.equal(await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }), true);
    const approved = withAttempt(submitted, { state: "Approved", updatedAtIso: "2026-07-29T01:00:00.002Z", receiptText: "PRIVATE RECEIPT", references: { ...submitted.attempt.references, paymentId: "SQ-PAYMENT-SECRET" } });
    assert.equal(await store.compareAndUpdateAttempt({ expected: submitted, nextAttempt: approved.attempt, approvedMaterial: cardMaterial() }), true);

    assert.equal((await store.loadPlan(ACTION_ID))?.attempts[0]?.attempt.providerEnvironment, "Production");
    assert.equal((await connection.getFirst<{ provider_environment: unknown }>("SELECT provider_environment FROM installment_provider_attempts WHERE attempt_id = ?", [ATTEMPT_ID]))?.provider_environment, "Production");
    await actions.transition({ actionId: ACTION_ID, expectedState: "ProviderPending", nextState: "Approved", terminal });
    await actions.transition({ actionId: ACTION_ID, expectedState: "Approved", nextState: "BackendPending", terminal });
    await actions.complete({ actionId: ACTION_ID, expectedState: "BackendPending", terminal });
    // ACK 是 Linkly 独有的；Square 有了环境也不能被当成「还没 ACK」挡住下一笔。
    assert.equal(await actions.loadProviderAcknowledgementPending(terminal), null);
  });
});

test("Linkly 分期 ACK 只在本地完成后写 marker，环境冻结并拒绝重复标记", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actions = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actions.createIfNone(createAction());
    await actions.transition({ actionId: ACTION_ID, expectedState: "Created", nextState: "ProviderPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const created = linklyPurchasePlan().attempts[0]!;
    await store.bindPlanOrGet(linklyPurchasePlan());
    const submitted = withAttempt(created, { state: "Submitted", updatedAtIso: "2026-07-29T01:00:00.001Z", references: { ...created.attempt.references, sessionId: "linkly-session-1" } });
    assert.equal(await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }), true);
    const approved = withAttempt(submitted, { state: "Approved", updatedAtIso: "2026-07-29T01:00:00.002Z", receiptText: "PRIVATE RECEIPT", references: { ...submitted.attempt.references, txnRef: "SQ-TXN", rfn: "LINKLY-RFN" } });
    assert.equal(await store.compareAndUpdateAttempt({ expected: submitted, nextAttempt: approved.attempt, approvedMaterial: cardMaterial("linkly-cloud") }), true);
    assert.equal((await store.get(ATTEMPT_ID))?.providerEnvironment, "production");
    assert.equal(await store.canProviderAcknowledged(approved.attempt), false);
    await actions.transition({ actionId: ACTION_ID, expectedState: "ProviderPending", nextState: "Approved", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    await actions.transition({ actionId: ACTION_ID, expectedState: "Approved", nextState: "BackendPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    await actions.complete({ actionId: ACTION_ID, expectedState: "BackendPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    assert.equal((await connection.getFirst<{ resolution: unknown }>("SELECT resolution FROM installment_actions WHERE action_id = ?", [ACTION_ID]))?.resolution, "Completed");
    assert.ok(await store.loadApprovedMaterial(ATTEMPT_ID));
    assert.equal(await store.canProviderAcknowledged(approved.attempt), true);
    assert.equal((await connection.getFirst<{ provider_session_id: unknown }>("SELECT provider_session_id FROM installment_provider_attempts WHERE attempt_id = ?", [ATTEMPT_ID]))?.provider_session_id, "linkly-session-1");
    assert.equal((await actions.loadProviderAcknowledgementPending({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }))?.action.actionId, ACTION_ID);
    const current = await store.get(ATTEMPT_ID);
    assert.ok(current);
    assert.equal(await store.markProviderAcknowledged(current, "2026-07-29T01:01:00.000Z"), true);
    assert.equal((await store.get(ATTEMPT_ID))?.providerAcknowledgedAtIso, "2026-07-29T01:01:00.000Z");
    assert.equal(await actions.loadProviderAcknowledgementPending({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }), null);
    assert.equal(await store.markProviderAcknowledged(current, "2026-07-29T01:02:00.000Z"), false);
  });
});

test("无 session 的 Linkly Declined 不建立 ACK 冷启动门禁", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actions = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actions.createIfNone(createAction());
    await actions.transition({ actionId: ACTION_ID, expectedState: "Created", nextState: "ProviderPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const created = linklyPurchasePlan().attempts[0]!;
    await store.bindPlanOrGet(linklyPurchasePlan());
    const submitted = withAttempt(created, { state: "Submitted", updatedAtIso: "2026-07-29T01:00:00.001Z" });
    assert.equal(await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }), true);
    const declined = withAttempt(submitted, { state: "Declined", updatedAtIso: "2026-07-29T01:00:00.002Z" });
    assert.equal(await store.compareAndUpdateAttempt({ expected: submitted, nextAttempt: declined.attempt }), true);
    await actions.decline({ actionId: ACTION_ID, expectedState: "ProviderPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    assert.equal(await actions.loadProviderAcknowledgementPending({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }), null);
  });
});

test("旧 Linkly Pending 仅由精确 server session 冻结环境，之后仍恢复原 attempt", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actions = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actions.createIfNone(createAction());
    await actions.transition({ actionId: ACTION_ID, expectedState: "Created", nextState: "ProviderPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const plan = legacyLinklyPurchasePlan();
    const created = plan.attempts[0]!;
    await store.bindPlanOrGet(plan);
    const submitted = withAttempt(created, { state: "Submitted", updatedAtIso: "2026-07-29T01:00:00.001Z", references: { ...created.attempt.references, sessionId: "server-active-session" } });
    assert.equal(await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }), true);
    const pending = withAttempt(submitted, { state: "Pending", updatedAtIso: "2026-07-29T01:00:00.002Z" });
    assert.equal(await store.compareAndUpdateAttempt({ expected: submitted, nextAttempt: pending.attempt }), true);
    assert.equal(await store.findLegacyLinklyAttemptForSession({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }, "other-session", created.attempt.idempotencyKey), null);
    const found = await store.findLegacyLinklyAttemptForSession({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }, "server-active-session", created.attempt.idempotencyKey);
    assert.equal(found?.attemptId, ATTEMPT_ID);
    assert.equal(await store.verifyProviderEnvironment(found!, "production"), true);
    assert.equal((await store.get(ATTEMPT_ID))?.providerEnvironment, "production");
    assert.equal((await store.get(ATTEMPT_ID))?.references.sessionId, "server-active-session");
  });
});

test("M43 升级后的旧 Linkly session 仍可窄查并 CAS 冻结环境", async () => {
  await withDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    await applyMigrations(connection, () => NOW, POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= 43 || migration.version === PARKING_MIGRATION_VERSION));
    const actions = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actions.createIfNone(createAction());
    await actions.transition({ actionId: ACTION_ID, expectedState: "Created", nextState: "ProviderPending", terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE } });
    const record = legacyLinklyPurchasePlan().attempts[0]!;
    const submitted = withAttempt(record, { state: "Submitted", updatedAtIso: "2026-07-29T01:00:00.001Z", references: { ...record.attempt.references, sessionId: "m43-active-session" } });
    await connection.run("INSERT INTO installment_provider_plans (action_id, created_at_iso) VALUES (?, ?)", [ACTION_ID, NOW]);
    await connection.run(`INSERT INTO installment_provider_attempts (attempt_id, action_id, payment_guid, source_payment_guid, original_tender_evidence_id, source_attempt_id, sequence, provider, operation, amount_cents, state, idempotency_key, payload_revision, protected_payload_ciphertext, created_at_iso, updated_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`, [record.attempt.attemptId, record.actionId, record.paymentGuid, record.sourcePaymentGuid, record.originalTenderEvidenceId, record.sourceAttemptId, record.sequence, record.attempt.provider, record.attempt.operation, record.attempt.amount.cents, record.attempt.state, record.attempt.idempotencyKey, await legacyAttemptCiphertext(encryptor, record), record.attempt.createdAtIso, record.attempt.updatedAtIso]);
    await connection.run("UPDATE installment_provider_attempts SET state = ?, protected_payload_ciphertext = ?, updated_at_iso = ? WHERE attempt_id = ?", [submitted.attempt.state, await legacyAttemptCiphertext(encryptor, submitted), submitted.attempt.updatedAtIso, ATTEMPT_ID]);
    const m44 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 44);
    assert.ok(m44);
    await applyMigrations(connection, () => NOW, [m44]);
    const store = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    const found = await store.findLegacyLinklyAttemptForSession({ storeCode: STORE_CODE, deviceCode: DEVICE_CODE }, "m43-active-session", submitted.attempt.idempotencyKey.replaceAll("-", "").toUpperCase());
    assert.equal(found?.attemptId, ATTEMPT_ID);
    assert.equal(await store.verifyProviderEnvironment(found!, "production"), true);
    assert.equal((await store.get(ATTEMPT_ID))?.providerEnvironment, "production");
  });
});

test("cash settlement 全 plan 原子 Prepared→Approved、幂等并同事务生成原付款证据", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    await actionStore.createIfNone(createCashAction());
    await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const store = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    await store.bindPlanOrGet(cashPlan());

    await assert.rejects(
      () =>
        connection.run(
          `UPDATE installment_cash_settlements
           SET state = 'Approved'
           WHERE settlement_id = ?`,
          [ATTEMPT_ID],
        ),
      /EVIDENCE_REQUIRED/i,
    );
    encryptor.failEncryption = true;
    await assert.rejects(
      () => store.approveCashSettlements(ACTION_ID),
      /TEST_ENCRYPTION_FAILURE/,
    );
    encryptor.failEncryption = false;
    assert.equal(
      (await store.loadPlan(ACTION_ID))?.cashSettlements[0]?.state,
      "Prepared",
    );

    const approved = await store.approveCashSettlements(ACTION_ID);
    assert.equal(approved[0]?.state, "Approved");
    assert.deepEqual(
      await store.approveCashSettlements(ACTION_ID),
      approved,
    );
    assert.equal(
      await scalar(
        connection,
        `SELECT COUNT(*) AS count
         FROM installment_original_tender_evidence
         WHERE evidence_id = '${EVIDENCE_ID}'`,
      ),
      1,
    );
  });
});

test("refund provenance 原子导入 Square/Linkly/券受保护来源，公开 snapshot 脱敏并安全 seed", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    await actionStore.createIfNone(createCancelAction());
    await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const vault = new SqliteInstallmentRefundProvenanceVault(
      connection,
      encryptor,
      () => NOW,
    );
    const protectedImport = refundImport();
    const snapshot = await vault.importProtected(protectedImport);
    assert.equal(snapshot.complete, true);
    assert.equal(snapshot.tenders.length, 3);
    assert.equal(
      JSON.stringify(snapshot).includes("SQ-PAYMENT-PRIVATE"),
      false,
    );
    assert.equal(
      JSON.stringify(snapshot).includes("LINKLY-RFN-PRIVATE"),
      false,
    );
    assert.equal(
      JSON.stringify(snapshot).includes("VOUCHER-CODE-PRIVATE"),
      false,
    );
    assert.deepEqual(
      await vault.resolve({
        installmentGuid: INSTALLMENT_GUID,
        storeCode: STORE_CODE,
        requestingDeviceCode: DEVICE_CODE,
      }),
      snapshot,
    );
    assert.deepEqual(
      await vault.importProtected(protectedImport),
      snapshot,
    );
    await assert.rejects(
      () =>
        vault.importProtected({
          ...protectedImport,
          tenders: Object.freeze([
            {
              ...protectedImport.tenders[0]!,
              reference: "SQ-PAYMENT-CONFLICT",
            },
            ...protectedImport.tenders.slice(1),
          ]),
        }),
      /conflict|binding|provenance/i,
    );

    const square = snapshot.tenders[0]!;
    const squareAttempt = refundAttempt(square, "square");
    const seededSquare = await vault.seedRefundAttempt({
      evidence: square,
      attempt: squareAttempt,
    });
    assert.equal(
      seededSquare.references.paymentId,
      "SQ-PAYMENT-PRIVATE",
    );
    assert.equal(seededSquare.references.rfn, null);

    const linkly = snapshot.tenders[1]!;
    const seededLinkly = await vault.seedRefundAttempt({
      evidence: linkly,
      attempt: refundAttempt(linkly, "linkly-cloud"),
    });
    assert.equal(
      seededLinkly.references.rfn,
      "LINKLY-RFN-PRIVATE",
    );
    assert.equal(seededLinkly.references.paymentId, null);

    const voucher = snapshot.tenders[2]!;
    const seededVoucher = await vault.seedRefundAttempt({
      evidence: voucher,
      attempt: refundAttempt(voucher, "voucher"),
    });
    assert.deepEqual(seededVoucher.references, emptyReferences());

    const refundPlan = Object.freeze({
      actionId: ACTION_ID,
      attempts: Object.freeze([
        refundRecord(
          square,
          seededSquare,
          0,
          "30000000-0000-4000-8000-000000000021",
        ),
        refundRecord(
          linkly,
          seededLinkly,
          1,
          "30000000-0000-4000-8000-000000000022",
        ),
        refundRecord(
          voucher,
          seededVoucher,
          2,
          "30000000-0000-4000-8000-000000000023",
        ),
      ]),
      cashSettlements: Object.freeze([]),
    });
    const providerStore = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    assert.deepEqual(
      await providerStore.bindPlanOrGet(refundPlan),
      refundPlan,
    );
    assert.deepEqual(
      await providerStore.loadPlan(ACTION_ID),
      refundPlan,
    );

    const plainRows = JSON.stringify(
      await connection.getAll<Record<string, unknown>>(
        "SELECT * FROM installment_original_tender_evidence",
      ),
    );
    assert.equal(plainRows.includes("SQ-PAYMENT-PRIVATE"), false);
    assert.equal(plainRows.includes("LINKLY-RFN-PRIVATE"), false);
    assert.equal(plainRows.includes("VOUCHER-CODE-PRIVATE"), false);
    assert.equal(
      encryptor.encryptedPlaintexts.some((plain) =>
        plain.includes("SQ-PAYMENT-PRIVATE"),
      ),
      true,
    );

    await assert.rejects(
      () =>
        vault.seedRefundAttempt({
          evidence: {
            ...square,
            sourcePaymentGuid:
              "30000000-0000-4000-8000-000000000099",
          },
          attempt: squareAttempt,
        }),
      /binding|evidence|provenance/i,
    );
    await assert.rejects(
      () =>
        vault.importProtected({
          ...protectedImport,
          requestingDeviceCode: "IPAD-OTHER",
        }),
      /action|scope|found/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          `DELETE FROM installment_refund_provenance_snapshots
           WHERE refund_action_id = ?`,
          [ACTION_ID],
        ),
      /DELETE_FORBIDDEN/i,
    );
  });
});

test("退代金券模式：原付款证据不要求卡引用/卡交易，计划只能由退款券 attempt 组成", async () => {
  // 现金、无卡材料的 Square 刷卡、代金券三笔原付款。
  const voucherModeImport = (): InstallmentProtectedProvenanceImport =>
    Object.freeze({
      installmentGuid: INSTALLMENT_GUID,
      storeCode: STORE_CODE,
      requestingDeviceCode: DEVICE_CODE,
      paidAmountCents: 3_000,
      tenders: Object.freeze([
        protectedTender({
          evidenceId: "hbpos:cash",
          sourceAttemptId: "hbpos:cash-attempt",
          sourcePaymentGuid: "30000000-0000-4000-8000-000000000011",
          method: "cash",
          provider: null,
          reference: null,
        }),
        protectedTender({
          evidenceId: "hbpos:square",
          sourceAttemptId: "hbpos:square-attempt",
          sourcePaymentGuid: "30000000-0000-4000-8000-000000000012",
          method: "card",
          provider: "square",
          reference: null,
          cardTransactions: Object.freeze([]),
        }),
        protectedTender({
          evidenceId: "hbpos:voucher",
          sourceAttemptId: "hbpos:voucher-attempt",
          sourcePaymentGuid: "30000000-0000-4000-8000-000000000013",
          method: "voucher",
          provider: "voucher",
          reference: "VOUCHER-CODE-PRIVATE",
        }),
      ]),
    });

  // 原路退仍严格要求卡材料。
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actionStore.createIfNone(createCancelAction("original-route"));
    const vault = new SqliteInstallmentRefundProvenanceVault(connection, encryptor, () => NOW);
    await assert.rejects(
      () => vault.importProtected(voucherModeImport()),
      /material|invalid/i,
    );
  });

  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actionStore.createIfNone(createCancelAction("voucher"));
    await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const vault = new SqliteInstallmentRefundProvenanceVault(connection, encryptor, () => NOW);
    const snapshot = await vault.importProtected(voucherModeImport());
    assert.equal(snapshot.complete, true);
    assert.deepEqual(
      snapshot.tenders.map((tender) => [tender.method, tender.provider]),
      [["cash", null], ["card", "square"], ["voucher", "voucher"]],
    );
    // 本地快照重读同样按 action 冻结的退代金券模式校验。
    assert.deepEqual(
      await vault.resolve({
        installmentGuid: INSTALLMENT_GUID,
        storeCode: STORE_CODE,
        requestingDeviceCode: DEVICE_CODE,
      }),
      snapshot,
    );

    const voucherPlan = Object.freeze({
      actionId: ACTION_ID,
      attempts: Object.freeze(
        snapshot.tenders.map((tender, index) =>
          refundRecord(
            tender,
            Object.freeze({
              ...refundAttempt(tender, "voucher"),
              attemptId: `refund-voucher-${index}`,
              idempotencyKey: `${ACTION_ID}:refund:${tender.sourcePaymentGuid}`,
            }),
            index,
            `30000000-0000-4000-8000-00000000002${index + 1}`,
          ),
        ),
      ),
      cashSettlements: Object.freeze([]),
    });
    const providerStore = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    // 退代金券模式不得混入现金结算。
    const cashTender = snapshot.tenders[0]!;
    await assert.rejects(
      () =>
        providerStore.bindPlanOrGet(
          Object.freeze({
            actionId: ACTION_ID,
            attempts: Object.freeze(voucherPlan.attempts.slice(1)),
            cashSettlements: Object.freeze([
              Object.freeze({
                actionId: ACTION_ID,
                settlementId: "30000000-0000-4000-8000-000000000031",
                paymentGuid: "30000000-0000-4000-8000-000000000021",
                sourcePaymentGuid: cashTender.sourcePaymentGuid,
                originalTenderEvidenceId: cashTender.evidenceId,
                sourceAttemptId: cashTender.sourceAttemptId,
                sequence: 0,
                operation: "refund" as const,
                amountCents: cashTender.amountCents,
                idempotencyKey: `${ACTION_ID}:refund:${cashTender.sourcePaymentGuid}`,
                state: "Prepared" as const,
              }),
            ]),
          }),
        ),
      /voucher refund plan|cash/i,
    );
    assert.deepEqual(await providerStore.bindPlanOrGet(voucherPlan), voucherPlan);
    assert.deepEqual(await providerStore.loadPlan(ACTION_ID), voucherPlan);
  });
});

const M55_EVIDENCE_TRIGGERS = [
  "trg_installment_original_tender_evidence_immutable",
  "trg_installment_original_tender_evidence_no_delete",
  "trg_installment_cash_settlements_approved_evidence",
  "trg_installment_provider_attempts_approved_material",
  "trg_installment_refund_item_immutable",
  "trg_installment_refund_item_binding",
  "trg_installment_refund_item_no_delete",
] as const;

/** 在 M54 结构上建立「取消分期（退代金券）」的历史数据：action、受保护导入的证据、快照与来源行。 */
async function seedPreM55RefundProvenance(
  connection: SqliteConnectionPort,
): Promise<void> {
  const encryptor = new RecordingEncryptor();
  const actionStore = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
  await actionStore.createIfNone(createCancelAction("voucher"));
  await actionStore.transition({
    actionId: ACTION_ID,
    expectedState: "Created",
    nextState: "ProviderPending",
    terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
  });
  const vault = new SqliteInstallmentRefundProvenanceVault(connection, encryptor, () => NOW);
  await vault.importProtected(refundImport());
}

async function readAll(
  connection: SqliteConnectionPort,
  sql: string,
): Promise<readonly Record<string, unknown>[]> {
  return connection.getAll<Record<string, unknown>>(sql);
}

function evidenceInsertParams(
  evidenceId: string,
  method: string,
  provider: string | null,
): SqlValue[] {
  return [
    evidenceId, "STORE-1", "IPAD-1", INSTALLMENT_GUID,
    `31000000-0000-4000-8000-${evidenceId.slice(-12).padStart(12, "0")}`,
    `attempt-${evidenceId}`, method, provider, "hbpos-protected-details", new Uint8Array([1, 2, 3]), NOW,
  ];
}

const INSERT_EVIDENCE_SQL = `INSERT INTO installment_original_tender_evidence (
  evidence_id, origin_action_id, store_code, device_code, installment_guid,
  payment_guid, source_attempt_id, method, amount_cents, provider, provenance,
  payload_revision, protected_payload_ciphertext, created_at_iso
) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 500, ?, ?, 1, ?, ?)`;

test("M55 升级：证据表重建保留历史行、索引、触发器与外键，并接受 Zeller / 手动刷卡原付款", async () => {
  await withDatabase(async (connection) => {
    const throughM54 = POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= 54 || migration.version === PARKING_MIGRATION_VERSION);
    await applyMigrations(connection, () => NOW, throughM54);
    assert.equal(await schemaVersion(connection), 54);
    await seedPreM55RefundProvenance(connection);

    const evidenceBefore = await readAll(connection, "SELECT * FROM installment_original_tender_evidence ORDER BY evidence_id");
    const itemsBefore = await readAll(connection, "SELECT * FROM installment_refund_provenance_items ORDER BY sequence");
    assert.equal(evidenceBefore.length, 3);
    assert.equal(itemsBefore.length, 3);
    // 升级前 M54 结构拒绝 Zeller 原付款（这正是要放宽的约束）。
    await assert.rejects(
      () => connection.run(INSERT_EVIDENCE_SQL, evidenceInsertParams("pre-zeller-000000000001", "card", "zeller")),
      /CHECK constraint failed/i,
    );

    await applyMigrations(connection, () => NOW);
    assert.equal(
      await schemaVersion(connection),
      POS_DATABASE_MIGRATIONS.at(-1)?.version,
    );

    // 历史行逐列原样保留（含密文字节），来源行也完整。
    assert.deepEqual(
      await readAll(connection, "SELECT * FROM installment_original_tender_evidence ORDER BY evidence_id"),
      evidenceBefore,
    );
    assert.deepEqual(
      await readAll(connection, "SELECT * FROM installment_refund_provenance_items ORDER BY sequence"),
      itemsBefore,
    );
    // 暂存表不残留；索引与 7 个触发器按原名重建；外键完好。
    assert.equal(await tableExists(connection, "installment_original_tender_evidence_m55_stash"), false);
    assert.equal(await tableExists(connection, "installment_refund_provenance_items_m55_stash"), false);
    for (const trigger of M55_EVIDENCE_TRIGGERS) {
      assert.equal(await triggerExists(connection, trigger), true, trigger);
    }
    assert.deepEqual(
      (await readAll(
        connection,
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ix_installment_original_tender_%' ORDER BY name`,
      )).map((row) => row.name),
      ["ix_installment_original_tender_installment", "ix_installment_original_tender_payment"],
    );
    assert.deepEqual(await readAll(connection, "PRAGMA foreign_key_check"), []);

    // 新允许值：Zeller 与手动刷卡可作为刷卡原付款证据登记。
    await connection.run(INSERT_EVIDENCE_SQL, evidenceInsertParams("post-zeller-000000000002", "card", "zeller"));
    await connection.run(INSERT_EVIDENCE_SQL, evidenceInsertParams("post-manual-00000000003", "card", "manual-card"));
    // 约束仍然收紧：未知通道、现金带通道、券带非券通道、刷卡带券通道都被 CHECK 拒绝。
    // （card + NULL provider 沿用 M22 原约束：SQL 的 NULL 让 CHECK 放行，由应用层 normalizeEvidence 拒绝，本迁移不改变该语义。）
    for (const [method, provider] of [
      ["card", "bogus"], ["cash", "zeller"], ["voucher", "zeller"], ["card", "voucher"],
    ] as const) {
      await assert.rejects(
        () => connection.run(INSERT_EVIDENCE_SQL, evidenceInsertParams(`bad-${method}-${provider}-0000`.slice(0, 24), method, provider)),
        /CHECK constraint failed/i,
        `${method}/${provider}`,
      );
    }

    // 不可变与禁止删除语义仍生效；来源行仍受外键与绑定触发器保护。
    await assert.rejects(
      () => connection.run("UPDATE installment_original_tender_evidence SET amount_cents = 1 WHERE evidence_id = 'post-zeller-000000000002'"),
      /INSTALLMENT_ORIGINAL_TENDER_IMMUTABLE/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM installment_original_tender_evidence WHERE evidence_id = 'post-zeller-000000000002'"),
      /INSTALLMENT_ORIGINAL_TENDER_DELETE_FORBIDDEN/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM installment_refund_provenance_items"),
      /INSTALLMENT_REFUND_ITEM_DELETE_FORBIDDEN/,
    );
    await assert.rejects(
      () => connection.run(
        `INSERT INTO installment_refund_provenance_items (refund_action_id, sequence, evidence_id, source_payment_guid, source_attempt_id)
         VALUES (?, 9, 'no-such-evidence', 'no-such-guid', 'no-such-attempt')`,
        [ACTION_ID],
      ),
      /INSTALLMENT_REFUND_ITEM_BINDING_INVALID|FOREIGN KEY/,
    );
  });
});

test("M55 中途失败整体回滚：不推进版本，历史证据与旧约束原样保留", async () => {
  await withDatabase(async (connection) => {
    const throughM54 = POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= 54 || migration.version === PARKING_MIGRATION_VERSION);
    await applyMigrations(connection, () => NOW, throughM54);
    await seedPreM55RefundProvenance(connection);
    const evidenceBefore = await readAll(connection, "SELECT * FROM installment_original_tender_evidence ORDER BY evidence_id");
    const itemsBefore = await readAll(connection, "SELECT * FROM installment_refund_provenance_items ORDER BY sequence");

    const m55 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 55);
    assert.ok(m55);
    await assert.rejects(
      () => applyMigrations(connection, () => NOW, [...throughM54, { ...m55, sql: `${m55.sql}\nCREATE TABL invalid_m55;` }]),
      /syntax|near/i,
    );

    assert.equal(await schemaVersion(connection), 54);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_original_tender_evidence ORDER BY evidence_id"), evidenceBefore);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_refund_provenance_items ORDER BY sequence"), itemsBefore);
    assert.equal(await tableExists(connection, "installment_original_tender_evidence_m55_stash"), false);
    for (const trigger of M55_EVIDENCE_TRIGGERS) {
      assert.equal(await triggerExists(connection, trigger), true, trigger);
    }
    // 旧约束仍在：回滚后依旧拒绝 Zeller。
    await assert.rejects(
      () => connection.run(INSERT_EVIDENCE_SQL, evidenceInsertParams("rolled-back-zeller-0004", "card", "zeller")),
      /CHECK constraint failed/i,
    );
  });
});

const M57_ATTEMPT_TRIGGERS = [
  "trg_installment_provider_attempts_insert_guard",
  "trg_installment_provider_attempts_update_guard",
  "trg_installment_provider_attempts_no_delete",
  "trg_installment_provider_attempts_approved_material",
  "trg_installment_approved_materials_immutable",
  "trg_installment_approved_materials_no_delete",
  "trg_installment_voucher_state_update_guard",
  "trg_installment_voucher_state_no_delete",
] as const;

/** 在 M56 结构上造一条已 Approved 的 Square 购买尝试（含材料与原付款证据）和一条券受保护状态。 */
async function seedPreM57Attempts(connection: SqliteConnectionPort): Promise<void> {
  const encryptor = new RecordingEncryptor();
  const store = await createPurchaseStore(connection, encryptor);
  const created = purchasePlan().attempts[0]!;
  const submitted = withAttempt(created, {
    state: "Submitted",
    updatedAtIso: "2026-07-29T01:00:00.001Z",
  });
  assert.equal(
    await store.compareAndUpdateAttempt({ expected: created, nextAttempt: submitted.attempt }),
    true,
  );
  const approved = withAttempt(submitted, {
    state: "Approved",
    updatedAtIso: "2026-07-29T01:00:00.003Z",
    receiptText: "PRIVATE RECEIPT",
    references: { ...submitted.attempt.references, paymentId: "SQ-PAYMENT-PRIVATE" },
  });
  assert.equal(
    await store.compareAndUpdateAttempt({
      expected: submitted,
      nextAttempt: approved.attempt,
      approvedMaterial: cardMaterial(),
    }),
    true,
  );
  await connection.run(
    `INSERT INTO installment_voucher_protected_states (
      protected_reference, attempt_id, action_id, idempotency_key,
      payload_revision, state_ciphertext, created_at_iso, updated_at_iso
    ) VALUES ('vpr_pre_m57_000000000001', ?, ?, 'voucher-state-key', 1, ?, ?, ?)`,
    [ATTEMPT_ID, ACTION_ID, new Uint8Array([9, 8, 7]), NOW, NOW],
  );
}

const INSERT_ATTEMPT_SQL = `INSERT INTO installment_provider_attempts (
  attempt_id, action_id, payment_guid, source_payment_guid,
  original_tender_evidence_id, source_attempt_id, sequence, provider,
  operation, amount_cents, state, idempotency_key, payload_revision,
  protected_payload_ciphertext, created_at_iso, updated_at_iso
) VALUES (?, ?, ?, NULL, 'evidence-x', NULL, ?, ?, 'purchase', 500, ?, ?, 1, ?, ?, ?)`;

function attemptInsertParams(
  suffix: string,
  sequence: number,
  provider: string,
  state = "Created",
): SqlValue[] {
  return [
    `attempt-m57-${suffix}`, ACTION_ID,
    `32000000-0000-4000-8000-${suffix.padStart(12, "0")}`,
    sequence, provider, state, `idem-m57-${suffix}`,
    new Uint8Array([1]), NOW, NOW,
  ];
}

test("M57 升级：尝试表重建保留历史行（含 Approved 材料与券受保护状态）、索引、触发器与外键，并接受 Zeller / 手动刷卡尝试", async () => {
  await withDatabase(async (connection) => {
    const throughM56 = POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= 56 || migration.version === PARKING_MIGRATION_VERSION);
    await applyMigrations(connection, () => NOW, throughM56);
    assert.equal(await schemaVersion(connection), 56);
    await seedPreM57Attempts(connection);

    const attemptsBefore = await readAll(connection, "SELECT * FROM installment_provider_attempts ORDER BY attempt_id");
    const materialsBefore = await readAll(connection, "SELECT * FROM installment_approved_materials ORDER BY attempt_id");
    const statesBefore = await readAll(connection, "SELECT * FROM installment_voucher_protected_states ORDER BY protected_reference");
    assert.equal(attemptsBefore.length, 1);
    assert.equal(materialsBefore.length, 1);
    assert.equal(statesBefore.length, 1);
    // 升级前 M56 结构拒绝手动刷卡 / Zeller 尝试（这正是要放宽的约束）。
    await assert.rejects(
      () => connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000001", 1, "manual-card")),
      /CHECK constraint failed/i,
    );

    await applyMigrations(connection, () => NOW);
    assert.equal(await schemaVersion(connection), POS_DATABASE_MIGRATIONS.at(-1)?.version);

    // 历史行逐列原样保留（含密文字节与 M44 后加的三列）。
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_provider_attempts ORDER BY attempt_id"), attemptsBefore);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_approved_materials ORDER BY attempt_id"), materialsBefore);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_voucher_protected_states ORDER BY protected_reference"), statesBefore);
    // 暂存表不残留；两个索引与 8 个触发器按原名重建；外键完好。
    for (const table of [
      "installment_provider_attempts_m57_stash",
      "installment_approved_materials_m57_stash",
      "installment_voucher_protected_states_m57_stash",
    ]) {
      assert.equal(await tableExists(connection, table), false, table);
    }
    for (const trigger of M57_ATTEMPT_TRIGGERS) {
      assert.equal(await triggerExists(connection, trigger), true, trigger);
    }
    assert.deepEqual(
      (await readAll(
        connection,
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ix_installment_provider_attempts_%' ORDER BY name`,
      )).map((row) => row.name),
      ["ix_installment_provider_attempts_action_state", "ix_installment_provider_attempts_linkly_ack_pending"],
    );
    assert.deepEqual(await readAll(connection, "PRAGMA foreign_key_check"), []);

    // 新允许值：手动刷卡与 Zeller 可作为尝试登记；未知通道仍被 CHECK 拒绝。
    await connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000002", 1, "manual-card"));
    await connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000003", 2, "zeller"));
    await assert.rejects(
      () => connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000004", 3, "bogus")),
      /CHECK constraint failed/i,
    );

    // 触发器语义仍生效：只能以 Created 入库、通道不可改、不可删、Approved 必须带材料。
    await assert.rejects(
      () => connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000005", 3, "manual-card", "Approved")),
      /INSTALLMENT_PROVIDER_ATTEMPT_INITIAL_STATE_INVALID/,
    );
    await assert.rejects(
      () => connection.run("UPDATE installment_provider_attempts SET provider = 'zeller' WHERE attempt_id = 'attempt-m57-000000000002'"),
      /INSTALLMENT_PROVIDER_ATTEMPT_UPDATE_INVALID/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM installment_provider_attempts WHERE attempt_id = 'attempt-m57-000000000002'"),
      /INSTALLMENT_PROVIDER_ATTEMPT_DELETE_FORBIDDEN/,
    );
    await connection.run("UPDATE installment_provider_attempts SET state = 'Submitted' WHERE attempt_id = 'attempt-m57-000000000002'");
    await assert.rejects(
      () => connection.run("UPDATE installment_provider_attempts SET state = 'Approved' WHERE attempt_id = 'attempt-m57-000000000002'"),
      /INSTALLMENT_PROVIDER_APPROVED_MATERIAL_REQUIRED/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM installment_approved_materials"),
      /INSTALLMENT_APPROVED_MATERIAL_DELETE_FORBIDDEN/,
    );
    await assert.rejects(
      () => connection.run("DELETE FROM installment_voucher_protected_states"),
      /INSTALLMENT_VOUCHER_STATE_DELETE_FORBIDDEN/,
    );
  });
});

test("M57 中途失败整体回滚：不推进版本，历史尝试与旧约束原样保留", async () => {
  await withDatabase(async (connection) => {
    const throughM56 = POS_DATABASE_MIGRATIONS.filter((migration) => migration.version <= 56 || migration.version === PARKING_MIGRATION_VERSION);
    await applyMigrations(connection, () => NOW, throughM56);
    await seedPreM57Attempts(connection);
    const attemptsBefore = await readAll(connection, "SELECT * FROM installment_provider_attempts ORDER BY attempt_id");
    const materialsBefore = await readAll(connection, "SELECT * FROM installment_approved_materials ORDER BY attempt_id");

    const m57 = POS_DATABASE_MIGRATIONS.find((migration) => migration.version === 57);
    assert.ok(m57);
    await assert.rejects(
      () => applyMigrations(connection, () => NOW, [...throughM56, { ...m57, sql: `${m57.sql}\nCREATE TABL invalid_m57;` }]),
      /syntax|near/i,
    );

    assert.equal(await schemaVersion(connection), 56);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_provider_attempts ORDER BY attempt_id"), attemptsBefore);
    assert.deepEqual(await readAll(connection, "SELECT * FROM installment_approved_materials ORDER BY attempt_id"), materialsBefore);
    assert.equal(await tableExists(connection, "installment_provider_attempts_m57_stash"), false);
    for (const trigger of M57_ATTEMPT_TRIGGERS) {
      assert.equal(await triggerExists(connection, trigger), true, trigger);
    }
    // 旧约束仍在：回滚后依旧拒绝手动刷卡。
    await assert.rejects(
      () => connection.run(INSERT_ATTEMPT_SQL, attemptInsertParams("000000000009", 1, "manual-card")),
      /CHECK constraint failed/i,
    );
  });
});

test("Zeller / 手动刷卡原付款可经 vault 登记为证据；原路退款计划不会为它们生成 provider attempt", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(connection, encryptor, () => NOW);
    await actionStore.createIfNone(createCancelAction("voucher"));
    await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const vault = new SqliteInstallmentRefundProvenanceVault(connection, encryptor, () => NOW);
    const snapshot = await vault.importProtected(Object.freeze({
      installmentGuid: INSTALLMENT_GUID,
      storeCode: STORE_CODE,
      requestingDeviceCode: DEVICE_CODE,
      paidAmountCents: 2_000,
      tenders: Object.freeze([
        protectedTender({
          evidenceId: "hbpos:zeller",
          sourceAttemptId: "hbpos:zeller-attempt",
          sourcePaymentGuid: "30000000-0000-4000-8000-000000000041",
          method: "card",
          provider: "zeller",
          reference: "ZELLER:HBZ-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00:3f2b8c1e-5d4a-4b7e-9c10-0a1b2c3d4e5f",
          cardTransactions: Object.freeze([]),
        }),
        protectedTender({
          evidenceId: "hbpos:manual",
          sourceAttemptId: "hbpos:manual-attempt",
          sourcePaymentGuid: "30000000-0000-4000-8000-000000000042",
          method: "card",
          provider: "manual-card",
          reference: "MANUAL:0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00",
          cardTransactions: Object.freeze([]),
        }),
      ]),
    }));
    assert.equal(snapshot.complete, true);
    assert.deepEqual(
      snapshot.tenders.map((tender) => [tender.method, tender.provider]),
      [["card", "zeller"], ["card", "manual-card"]],
    );
    // 公开快照只含安全描述符：原付款引用不外泄。
    assert.equal(JSON.stringify(snapshot).includes("ZELLER:HBZ-"), false);
    assert.equal(JSON.stringify(snapshot).includes("MANUAL:0d4c"), false);
    // 本地快照重读按 action 冻结的退代金券模式校验，结果一致。
    assert.deepEqual(
      await vault.resolve({ installmentGuid: INSTALLMENT_GUID, storeCode: STORE_CODE, requestingDeviceCode: DEVICE_CODE }),
      snapshot,
    );

    // 退代金券计划（provider 固定 voucher）可以绑定到这两笔原付款证据。
    const voucherPlan = Object.freeze({
      actionId: ACTION_ID,
      attempts: Object.freeze(
        snapshot.tenders.map((tender, index) =>
          refundRecord(
            tender,
            Object.freeze({
              ...refundAttempt(tender, "voucher"),
              attemptId: `refund-voucher-zm-${index}`,
              idempotencyKey: `${ACTION_ID}:refund:${tender.sourcePaymentGuid}`,
            }),
            index,
            `30000000-0000-4000-8000-00000000005${index + 1}`,
          ),
        ),
      ),
      cashSettlements: Object.freeze([]),
    });
    const providerStore = new SqliteInstallmentProviderAttemptStore(connection, encryptor, () => NOW);
    assert.deepEqual(await providerStore.bindPlanOrGet(voucherPlan), voucherPlan);

    // 原路退款 attempt 的 provider 只可能是 Square / Linkly：Zeller 证据不能 seed 出 provider attempt。
    await assert.rejects(
      () => vault.seedRefundAttempt({
        evidence: snapshot.tenders[0]!,
        attempt: refundAttempt(snapshot.tenders[0]!, "square"),
      }),
      /invalid|seed|provider/i,
    );
  });
});

test("分期专用 voucher token/context/material 绑定 provider attempt 与 action scope，secret 全部二次加密", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const intentVault = new SqliteInstallmentVoucherIntentVault(
      connection,
      encryptor,
      () => NOW,
    );
    await intentVault.stage(voucherIntent());
    const actionStore = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    await actionStore.createIfNone(createVoucherAction());
    const action = await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const providers = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    const plan = voucherPlan();
    await providers.bindPlanOrGet(plan);
    const record = plan.attempts[0]!;
    const tokens = new SqliteInstallmentVoucherProtectedTokenStore(
      connection,
      encryptor,
      () => "vpr_installment_opaque_reference_0001",
      () => NOW,
    );
    const context = new SqliteInstallmentVoucherContext(
      providers,
      intentVault,
    );
    const materials = new SqliteInstallmentVoucherMaterialStore(
      providers,
      intentVault,
      tokens,
    );

    assert.deepEqual(await context.provide(record.attempt), {
      storeCode: STORE_CODE,
      cashierId: CASHIER_ID,
      voucherCode: "PRIVATE-VOUCHER-CODE",
      refundReason: null,
    });
    await materials.prepare({ action, record });

    const protectedReference = await tokens.save(
      voucherProtectedState({
        phase: "purchase-prepared",
      }),
    );
    assert.equal(
      await tokens.save(
        voucherProtectedState({
          phase: "purchase-prepared",
        }),
      ),
      protectedReference,
    );
    await tokens.save(
      voucherProtectedState({ phase: "lock-submitted" }),
    );
    await tokens.save(
      voucherProtectedState({
        phase: "approved",
        reservationToken: "PRIVATE-LOCK-TOKEN",
        expiresAtIso: "2027-07-29T01:00:00.000Z",
      }),
    );
    const protectedState = await tokens.resolve(protectedReference);
    assert.equal(protectedState?.voucherCode, "PRIVATE-VOUCHER-CODE");
    assert.equal(
      protectedState?.reservationToken,
      "PRIVATE-LOCK-TOKEN",
    );

    const approvedRecord = withAttempt(record, {
      state: "Approved",
      updatedAtIso: "2026-07-29T01:00:00.001Z",
      references: {
        ...record.attempt.references,
        voucherReservationToken: protectedReference,
      },
    });
    assert.deepEqual(
      await materials.resolveApproved({
        action,
        record: approvedRecord,
        protectedReference,
      }),
      {
        reference: "PRIVATE-VOUCHER-CODE",
        reservationToken: "PRIVATE-LOCK-TOKEN",
      },
    );

    const plainRows = JSON.stringify(
      await connection.getAll<Record<string, unknown>>(
        "SELECT * FROM installment_voucher_protected_states",
      ),
    );
    assert.equal(plainRows.includes("PRIVATE-VOUCHER-CODE"), false);
    assert.equal(plainRows.includes("PRIVATE-LOCK-TOKEN"), false);
    await assert.rejects(
      () =>
        connection.run(
          `UPDATE installment_voucher_protected_states
           SET action_id = 'other'
           WHERE protected_reference = ?`,
          [protectedReference],
        ),
      /REBIND_FORBIDDEN/i,
    );
    await assert.rejects(
      () =>
        connection.run(
          `DELETE FROM installment_voucher_protected_states
           WHERE protected_reference = ?`,
          [protectedReference],
        ),
      /DELETE_FORBIDDEN/i,
    );
  });
});

test("voucher refund context 只取冻结 cancel reason，Approved material 不携带 reservation token", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const actionStore = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    await actionStore.createIfNone(createCancelAction());
    const action = await actionStore.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const provenance = new SqliteInstallmentRefundProvenanceVault(
      connection,
      encryptor,
      () => NOW,
    );
    const imported = refundImport();
    const voucherOnly = Object.freeze({
      ...imported,
      paidAmountCents: 1_000,
      tenders: Object.freeze([imported.tenders[2]!]),
    });
    const snapshot = await provenance.importProtected(voucherOnly);
    const evidence = snapshot.tenders[0]!;
    const seeded = await provenance.seedRefundAttempt({
      evidence,
      attempt: refundAttempt(evidence, "voucher"),
    });
    const record = refundRecord(
      evidence,
      seeded,
      0,
      REFUND_PAYMENT_GUID,
    );
    const providers = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    await providers.bindPlanOrGet({
      actionId: ACTION_ID,
      attempts: [record],
      cashSettlements: [],
    });
    const intents = new SqliteInstallmentVoucherIntentVault(
      connection,
      encryptor,
      () => NOW,
    );
    const context = new SqliteInstallmentVoucherContext(
      providers,
      intents,
    );
    assert.deepEqual(await context.provide(record.attempt), {
      storeCode: STORE_CODE,
      cashierId: CASHIER_ID,
      voucherCode: null,
      refundReason: "PRIVATE CANCEL REASON",
    });

    const tokens = new SqliteInstallmentVoucherProtectedTokenStore(
      connection,
      encryptor,
      () => "vpr_installment_refund_reference_0001",
      () => NOW,
    );
    const materials = new SqliteInstallmentVoucherMaterialStore(
      providers,
      intents,
      tokens,
    );
    await materials.prepare({ action, record });
    const protectedReference = await tokens.save(
      voucherRefundProtectedState({
        phase: "refund-submitted",
      }),
    );
    await tokens.save(
      voucherRefundProtectedState({
        phase: "approved",
        voucherCode: "PRIVATE-REFUND-VOUCHER",
        expiresAtIso: "2027-07-29T01:00:00.000Z",
      }),
    );
    const approved = withAttempt(record, {
      state: "Approved",
      updatedAtIso: "2026-07-29T01:00:00.001Z",
      references: {
        ...record.attempt.references,
        voucherReservationToken: protectedReference,
      },
    });
    assert.deepEqual(
      await materials.resolveApproved({
        action,
        record: approved,
        protectedReference,
      }),
      {
        reference: "PRIVATE-REFUND-VOUCHER",
        reservationToken: null,
      },
    );
  });
});

test("PosDatabase 只通过 installmentPaymentPersistence 暴露六个冻结窄成员", async () => {
  const database = await PosDatabase.open({
    databaseName: ":memory:",
    driver: new SystemSqliteDriver(),
    keyProvider: {
      getOrCreateDatabaseKey: async () => "a".repeat(64),
    },
    nowIso: () => NOW,
  });
  try {
    const facade = database.installmentPaymentPersistence(
      new RecordingEncryptor(),
      () => "vpr_installment_facade_reference_0001",
    );
    assert.ok(
      facade instanceof SqliteInstallmentPaymentPersistenceFacade,
    );
    assert.deepEqual(Object.keys(facade), [
      "providerAttempts",
      "voucherIntents",
      "voucherProtectedTokens",
      "voucherContextForAttempt",
      "voucherMaterials",
      "refundProvenance",
    ]);
    assert.equal(typeof facade.voucherContextForAttempt, "function");
    assert.equal("connection" in facade, false);
  } finally {
    await database.close();
  }
});

test("受保护引用接线：分期 installmentPaymentPersistence 用生产形态裸 UUID 生成器也能保存券令牌，引用带 vpr_ 前缀", async () => {
  // 回归（2026-12-02）：生产接线传裸 Crypto.randomUUID()，分期令牌存储要求 vpr_ 前缀，
  // 旧实现 save 必抛 TypeError「Voucher protected reference is invalid.」。
  const database = await PosDatabase.open({
    databaseName: ":memory:",
    driver: new SystemSqliteDriver(),
    keyProvider: {
      getOrCreateDatabaseKey: async () => "a".repeat(64),
    },
    nowIso: () => NOW,
  });
  try {
    const encryptor = new RecordingEncryptor();
    let generated = 0;
    const bareUuid = () => {
      generated += 1;
      return randomUUID();
    };
    const facade = database.installmentPaymentPersistence(encryptor, bareUuid);
    await facade.voucherIntents.stage(voucherIntent());
    const actions = database.installmentActions(encryptor);
    await actions.createIfNone(createVoucherAction());
    await actions.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    await facade.providerAttempts.bindPlanOrGet(voucherPlan());

    const reference = await facade.voucherProtectedTokens.save(
      voucherProtectedState({ phase: "purchase-prepared" }),
    );
    assert.match(reference, /^vpr_[0-9a-f-]{36}$/u);
    assert.equal(generated, 1);
    // 同一 attempt 再次保存复用已有引用，不再调用生成器。
    assert.equal(
      await facade.voucherProtectedTokens.save(
        voucherProtectedState({ phase: "purchase-prepared" }),
      ),
      reference,
    );
    assert.equal(generated, 1);
    // 往返解析：resolve 同样校验前缀，证明落库值满足存储自身的格式闸门。
    assert.equal(
      (await facade.voucherProtectedTokens.resolve(reference))?.voucherCode,
      "PRIVATE-VOUCHER-CODE",
    );
  } finally {
    await database.close();
  }
});

test("受保护引用接线：契约锁定——分期令牌存储直接收到裸 UUID 生成器仍抛 TypeError（前缀要求必须靠接线包装满足）", async () => {
  await withMigratedDatabase(async (connection) => {
    const encryptor = new RecordingEncryptor();
    const intentVault = new SqliteInstallmentVoucherIntentVault(
      connection,
      encryptor,
      () => NOW,
    );
    await intentVault.stage(voucherIntent());
    const actions = new SqliteInstallmentActionStore(
      connection,
      encryptor,
      () => NOW,
    );
    await actions.createIfNone(createVoucherAction());
    await actions.transition({
      actionId: ACTION_ID,
      expectedState: "Created",
      nextState: "ProviderPending",
      terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
    });
    const providers = new SqliteInstallmentProviderAttemptStore(
      connection,
      encryptor,
      () => NOW,
    );
    await providers.bindPlanOrGet(voucherPlan());
    // 全新 attempt、尚无令牌记录：生成器一定会被调用。
    const tokens = new SqliteInstallmentVoucherProtectedTokenStore(
      connection,
      encryptor,
      () => randomUUID(),
      () => NOW,
    );
    await assert.rejects(
      () => tokens.save(voucherProtectedState({ phase: "purchase-prepared" })),
      (error: unknown) =>
        error instanceof TypeError &&
        /Voucher protected reference is invalid/u.test(error.message),
    );
  });
});

test("受保护引用接线：installmentRefundVoucherPrintMaterial 经工厂构造不抛（只读路径不调用引用生成器）", async () => {
  // 该读材料对象只读已有令牌，生成器仅在写令牌时才会被调用，因此这里只能证明构造与只读查询不抛、
  // 且不消耗生成器；前缀包装本身由 installmentPaymentPersistence 的写入用例覆盖。
  const database = await PosDatabase.open({
    databaseName: ":memory:",
    driver: new SystemSqliteDriver(),
    keyProvider: {
      getOrCreateDatabaseKey: async () => "a".repeat(64),
    },
    nowIso: () => NOW,
  });
  try {
    let generated = 0;
    const material = database.installmentRefundVoucherPrintMaterial(
      new RecordingEncryptor(),
      () => {
        generated += 1;
        return randomUUID();
      },
    );
    assert.ok(material);
    assert.equal(generated, 0);
  } finally {
    await database.close();
  }
});

async function createPurchaseStore(
  connection: SqliteConnectionPort,
  encryptor: RecordingEncryptor,
): Promise<SqliteInstallmentProviderAttemptStore> {
  const actionStore = new SqliteInstallmentActionStore(
    connection,
    encryptor,
    () => NOW,
  );
  await actionStore.createIfNone(createAction());
  await actionStore.transition({
    actionId: ACTION_ID,
    expectedState: "Created",
    nextState: "ProviderPending",
    terminal: { storeCode: STORE_CODE, deviceCode: DEVICE_CODE },
  });
  const store = new SqliteInstallmentProviderAttemptStore(
    connection,
    encryptor,
    () => NOW,
  );
  await store.bindPlanOrGet(purchasePlan());
  return store;
}

function createCashAction(): PersistedInstallmentAction {
  const action = createAction();
  return Object.freeze({
    ...action,
    action: Object.freeze({
      ...action.action,
      method: "cash" as const,
    }),
  });
}

function createCancelAction(
  refundMode?: "original-route" | "voucher",
): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_ID,
      idempotencyKey: ACTION_ID,
      kind: "cancel-refund" as const,
      installmentGuid: INSTALLMENT_GUID,
      paymentGuid: null,
      method: null,
      amountCents: null,
    }),
    command: Object.freeze({
      deviceCode: DEVICE_CODE,
      cashierId: CASHIER_ID,
      cashierName: "Alice",
      kind: "cancel-refund" as const,
      installmentGuid: INSTALLMENT_GUID,
      cancelledAtIso: NOW,
      reason: "PRIVATE CANCEL REASON",
      idempotencyKey: ACTION_ID,
      ...(refundMode
        ? {
            refundPlanFingerprint: `sha256:${"c".repeat(64)}`,
            refundMode,
          }
        : {}),
    }),
    deviceCode: DEVICE_CODE,
    intentFingerprint: "sha256:".concat("b".repeat(64)),
    state: "Created" as const,
    storeCode: STORE_CODE,
  });
}

function createVoucherAction(): PersistedInstallmentAction {
  const action = createAction();
  return Object.freeze({
    ...action,
    action: Object.freeze({
      ...action.action,
      method: "voucher" as const,
    }),
  });
}

function withAttempt(
  record: InstallmentProviderAttemptRecord,
  overrides: Partial<
    Pick<
      InstallmentProviderAttemptRecord["attempt"],
      "state" | "updatedAtIso" | "references" | "receiptText"
    >
  >,
): InstallmentProviderAttemptRecord {
  return Object.freeze({
    ...record,
    attempt: Object.freeze({
      ...record.attempt,
      ...overrides,
      references: Object.freeze(
        overrides.references ?? record.attempt.references,
      ),
    }),
  });
}

function createAction(): PersistedInstallmentAction {
  return Object.freeze({
    action: Object.freeze({
      actionId: ACTION_ID,
      idempotencyKey: ACTION_ID,
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_GUID,
      paymentGuid: PAYMENT_GUID,
      method: "card" as const,
      amountCents: 2_000,
    }),
    command: Object.freeze({
      deviceCode: DEVICE_CODE,
      cashierId: CASHIER_ID,
      cashierName: "Alice",
      kind: "repayment" as const,
      installmentGuid: INSTALLMENT_GUID,
    }),
    deviceCode: DEVICE_CODE,
    intentFingerprint: "sha256:".concat("a".repeat(64)),
    state: "Created" as const,
    storeCode: STORE_CODE,
  });
}

function purchasePlan(
  overrides: Partial<{
    paymentGuid: string;
    state: InstallmentProviderAttemptRecord["attempt"]["state"];
  }> = {},
): InstallmentProviderAttemptPlan {
  const state = overrides.state ?? "Created";
  return Object.freeze({
    actionId: ACTION_ID,
    attempts: Object.freeze([
      Object.freeze({
        actionId: ACTION_ID,
        paymentGuid: overrides.paymentGuid ?? PAYMENT_GUID,
        sourcePaymentGuid: null,
        originalTenderEvidenceId: EVIDENCE_ID,
        sourceAttemptId: null,
        sequence: 0,
        attempt: Object.freeze({
          attemptId: ATTEMPT_ID,
          idempotencyKey: "60000000-0000-4000-8000-000000000001",
          orderGuid: INSTALLMENT_GUID,
          provider: "square" as const,
          operation: "purchase" as const,
          amount: Object.freeze({ currency: "AUD" as const, cents: 2_000 }),
          state,
          references: Object.freeze({
            checkoutId: "SQ-CHECKOUT-SECRET",
            paymentId: null,
            sessionId: null,
            txnRef: null,
            rfn: null,
            voucherReservationToken: null,
          }),
          createdAtIso: NOW,
          updatedAtIso: NOW,
          lastErrorCode: null,
          receiptText: null,
          responseCode: null,
        }),
      }),
    ]),
    cashSettlements: Object.freeze([]),
  });
}

function linklyPurchasePlan(): InstallmentProviderAttemptPlan {
  const plan = purchasePlan();
  const record = plan.attempts[0]!;
  return Object.freeze({
    ...plan,
    attempts: Object.freeze([Object.freeze({
      ...record,
      attempt: Object.freeze({ ...record.attempt, provider: "linkly-cloud", providerEnvironment: "production" }),
    })]),
  });
}

function legacyLinklyPurchasePlan(): InstallmentProviderAttemptPlan {
  const plan = purchasePlan();
  const record = plan.attempts[0]!;
  return Object.freeze({
    ...plan,
    attempts: Object.freeze([Object.freeze({
      ...record,
      attempt: Object.freeze({ ...record.attempt, provider: "linkly-cloud" }),
    })]),
  });
}

async function legacyAttemptCiphertext(
  encryptor: RecordingEncryptor,
  record: InstallmentProviderAttemptRecord,
): Promise<Uint8Array> {
  return encryptor.encrypt(JSON.stringify({
    format: "hb-pos-installment-provider-attempt-v1",
    aad: { revision: 1, actionId: record.actionId, attemptId: record.attempt.attemptId, paymentGuid: record.paymentGuid, sequence: record.sequence },
    record,
  }));
}

function cashPlan(): InstallmentProviderAttemptPlan {
  return Object.freeze({
    actionId: ACTION_ID,
    attempts: Object.freeze([]),
    cashSettlements: Object.freeze([
      Object.freeze({
        actionId: ACTION_ID,
        settlementId: ATTEMPT_ID,
        paymentGuid: PAYMENT_GUID,
        sourcePaymentGuid: null,
        originalTenderEvidenceId: EVIDENCE_ID,
        sourceAttemptId: null,
        sequence: 0,
        operation: "purchase" as const,
        amountCents: 2_000,
        idempotencyKey: ACTION_ID,
        state: "Prepared" as const,
      }),
    ]),
  });
}

function voucherPlan(): InstallmentProviderAttemptPlan {
  const plan = purchasePlan();
  const record = plan.attempts[0]!;
  return Object.freeze({
    ...plan,
    attempts: Object.freeze([
      Object.freeze({
        ...record,
        attempt: Object.freeze({
          ...record.attempt,
          provider: "voucher" as const,
          references: emptyReferences(),
        }),
      }),
    ]),
  });
}

function voucherProtectedState(
  overrides: Partial<
    Parameters<SqliteInstallmentVoucherProtectedTokenStore["save"]>[0]
  >,
): Parameters<SqliteInstallmentVoucherProtectedTokenStore["save"]>[0] {
  return Object.freeze({
    attemptId: ATTEMPT_ID,
    idempotencyKey: "60000000-0000-4000-8000-000000000001",
    orderGuid: INSTALLMENT_GUID,
    operation: "purchase" as const,
    phase: "purchase-prepared" as const,
    storeCode: STORE_CODE,
    cashierId: CASHIER_ID,
    voucherCode: "PRIVATE-VOUCHER-CODE",
    reservationToken: null,
    amountCents: 2_000,
    expiresAtIso: null,
    reason: null,
    ...overrides,
  });
}

function voucherRefundProtectedState(
  overrides: Partial<
    Parameters<SqliteInstallmentVoucherProtectedTokenStore["save"]>[0]
  >,
): Parameters<SqliteInstallmentVoucherProtectedTokenStore["save"]>[0] {
  return Object.freeze({
    attemptId: "refund-voucher",
    idempotencyKey: "refund-idempotency-voucher",
    orderGuid: INSTALLMENT_GUID,
    operation: "refund" as const,
    phase: "refund-submitted" as const,
    storeCode: STORE_CODE,
    cashierId: CASHIER_ID,
    voucherCode: null,
    reservationToken: null,
    amountCents: -1_000,
    expiresAtIso: null,
    reason: "PRIVATE CANCEL REASON",
    ...overrides,
  });
}

function refundImport(): InstallmentProtectedProvenanceImport {
  return Object.freeze({
    installmentGuid: INSTALLMENT_GUID,
    storeCode: STORE_CODE,
    requestingDeviceCode: DEVICE_CODE,
    paidAmountCents: 3_000,
    tenders: Object.freeze([
      protectedTender({
        evidenceId: "hbpos:square",
        sourceAttemptId: "hbpos:square-attempt",
        sourcePaymentGuid:
          "30000000-0000-4000-8000-000000000011",
        method: "card",
        provider: "square",
        reference: "SQ-PAYMENT-PRIVATE",
        cardTransactions: Object.freeze([
          { processor: "Square", amount: 10 },
        ]),
      }),
      protectedTender({
        evidenceId: "hbpos:linkly",
        sourceAttemptId: "hbpos:linkly-attempt",
        sourcePaymentGuid:
          "30000000-0000-4000-8000-000000000012",
        method: "card",
        provider: "linkly-cloud",
        reference: "LINKLY-RFN-PRIVATE",
        cardTransactions: Object.freeze([
          { processor: "ANZ", amount: 10 },
        ]),
      }),
      protectedTender({
        evidenceId: "hbpos:voucher",
        sourceAttemptId: "hbpos:voucher-attempt",
        sourcePaymentGuid:
          "30000000-0000-4000-8000-000000000013",
        method: "voucher",
        provider: "voucher",
        reference: "VOUCHER-CODE-PRIVATE",
        cardTransactions: Object.freeze([]),
      }),
    ]),
  });
}

function protectedTender(
  overrides: Partial<
    InstallmentProtectedProvenanceImport["tenders"][number]
  >,
): InstallmentProtectedProvenanceImport["tenders"][number] {
  return Object.freeze({
    evidenceId: "hbpos:evidence",
    sourceAttemptId: "hbpos:attempt",
    sourcePaymentGuid:
      "30000000-0000-4000-8000-000000000011",
    installmentGuid: INSTALLMENT_GUID,
    method: "card" as const,
    amountCents: 1_000,
    provider: "square" as const,
    provenance: "hbpos-protected-details" as const,
    reference: "PRIVATE-REFERENCE",
    cardTransactions: Object.freeze([]),
    ...overrides,
  });
}

function refundAttempt(
  evidence: InstallmentOriginalTenderEvidence,
  provider: "square" | "linkly-cloud" | "voucher",
): InstallmentProviderAttemptRecord["attempt"] {
  return Object.freeze({
    attemptId: `refund-${provider}`,
    idempotencyKey: `refund-idempotency-${provider}`,
    orderGuid: INSTALLMENT_GUID,
    provider,
    operation: "refund" as const,
    amount: Object.freeze({
      currency: "AUD" as const,
      cents: -evidence.amountCents,
    }),
    state: "Created" as const,
    references: emptyReferences(),
    createdAtIso: NOW,
    updatedAtIso: NOW,
    lastErrorCode: null,
    receiptText: null,
    responseCode: null,
  });
}

function refundRecord(
  evidence: InstallmentOriginalTenderEvidence,
  attempt: InstallmentProviderAttemptRecord["attempt"],
  sequence: number,
  paymentGuid: string,
): InstallmentProviderAttemptRecord {
  return Object.freeze({
    actionId: ACTION_ID,
    paymentGuid,
    sourcePaymentGuid: evidence.sourcePaymentGuid,
    originalTenderEvidenceId: evidence.evidenceId,
    sourceAttemptId: evidence.sourceAttemptId,
    sequence,
    attempt,
  });
}

function emptyReferences(): InstallmentProviderAttemptRecord["attempt"]["references"] {
  return Object.freeze({
    checkoutId: null,
    paymentId: null,
    sessionId: null,
    txnRef: null,
    rfn: null,
    voucherReservationToken: null,
  });
}

function voucherIntent(
  overrides: Partial<
    Parameters<SqliteInstallmentVoucherIntentVault["stage"]>[0]
  > = {},
): Parameters<SqliteInstallmentVoucherIntentVault["stage"]>[0] {
  return Object.freeze({
    actionId: ACTION_ID,
    installmentGuid: INSTALLMENT_GUID,
    paymentGuid: PAYMENT_GUID,
    storeCode: STORE_CODE,
    deviceCode: DEVICE_CODE,
    cashierId: CASHIER_ID,
    amountCents: 2_000,
    voucherReference: "PRIVATE-VOUCHER-CODE",
    voucherReservationToken: null,
    ...overrides,
  });
}

function cardMaterial(provider: "square" | "linkly-cloud" = "square"): Extract<
  InstallmentApprovedPaymentMaterial,
  { kind: "card" }
> {
  return Object.freeze({
    kind: "card" as const,
    evidence: Object.freeze({
      version: 1 as const,
      provider,
      operation: "purchase" as const,
      processor: provider === "linkly-cloud" ? "ANZ" as const : "Square" as const,
      txnRef: "SQ-TXN",
      authCode: "AUTH",
      cardType: "VISA",
      cardBin: 411111,
      maskedCardNumber: "****1111",
      merchantId: "MERCHANT",
      responseCode: "00",
      responseText: "APPROVED",
      stan: null,
      bankDateTimeIso: NOW,
      amountCents: 2_000,
      refundReference: "SQ-REFUND",
    }),
    receiptText: "PRIVATE RECEIPT",
  });
}

class RecordingEncryptor implements SensitivePayloadEncryptor {
  public readonly encryptedPlaintexts: string[] = [];
  public failEncryption = false;
  private readonly plaintextById = new Map<number, string>();
  private sequence = 0;

  public async encrypt(plaintext: string): Promise<Uint8Array> {
    if (this.failEncryption) {
      throw new Error("TEST_ENCRYPTION_FAILURE");
    }
    this.encryptedPlaintexts.push(plaintext);
    this.sequence += 1;
    this.plaintextById.set(this.sequence, plaintext);
    return new Uint8Array([this.sequence]);
  }

  public async decrypt(ciphertext: Uint8Array): Promise<string> {
    const id = ciphertext.length === 1 ? ciphertext[0] : undefined;
    const plaintext =
      id === undefined ? undefined : this.plaintextById.get(id);
    if (plaintext === undefined) {
      throw new Error("TEST_INVALID_CIPHERTEXT");
    }
    return plaintext;
  }
}

/**
 * 已应用的「连续」最高版本号。升级用例为了让当前 store 能在旧 schema 上造数据，会把与升级目标无关的 M62
 * 提前应用（见 PARKING_MIGRATION_VERSION）；这种乱序记录不能算作 schema 已升到 62，所以遇到缺口就停。
 */
async function schemaVersion(
  connection: SqliteConnectionPort,
): Promise<number> {
  const rows = await connection.getAll<{ version: unknown }>(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  let contiguous = 0;
  for (const row of rows) {
    if (Number(row.version) !== contiguous + 1) break;
    contiguous += 1;
  }
  return contiguous;
}

async function scalar(
  connection: SqliteConnectionPort,
  sql: string,
): Promise<number> {
  return Number(
    (await connection.getFirst<{ count: unknown }>(sql))?.count,
  );
}

async function tableExists(
  connection: SqliteConnectionPort,
  tableName: string,
): Promise<boolean> {
  return (
    Number(
      (
        await connection.getFirst<{ count: unknown }>(
          `SELECT COUNT(*) AS count
           FROM sqlite_master
           WHERE type = 'table' AND name = ?`,
          [tableName],
        )
      )?.count,
    ) === 1
  );
}

async function triggerExists(
  connection: SqliteConnectionPort,
  triggerName: string,
): Promise<boolean> {
  return (
    Number(
      (
        await connection.getFirst<{ count: unknown }>(
          `SELECT COUNT(*) AS count
           FROM sqlite_master
           WHERE type = 'trigger' AND name = ?`,
          [triggerName],
        )
      )?.count,
    ) === 1
  );
}

class SystemSqliteConnection implements SqliteConnectionPort {
  public constructor(private readonly database: DatabaseSync) {
    this.database.exec("PRAGMA foreign_keys = ON;");
  }

  public async exec(sql: string): Promise<void> {
    this.database.exec(sql);
  }

  public async run(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<SqlRunResult> {
    const result = this.database
      .prepare(sql)
      .run(...parameters.map(toSqliteValue));
    return {
      changes: Number(result.changes),
      lastInsertRowId: Number(result.lastInsertRowid),
    };
  }

  public async getFirst<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<T | null> {
    // Node 内置 SQLite 不含 SQLCipher；仅为测试的精确探针提供有效版本。
    if (sql === "PRAGMA cipher_version;") {
      return { cipher_version: "4.6.1" } as unknown as T;
    }
    return (
      (this.database
        .prepare(sql)
        .get(...parameters.map(toSqliteValue)) as T | undefined) ?? null
    );
  }

  public async getAll<T extends object>(
    sql: string,
    parameters: readonly SqlValue[] = [],
  ): Promise<readonly T[]> {
    return this.database
      .prepare(sql)
      .all(...parameters.map(toSqliteValue)) as T[];
  }

  public async withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const result = await operation(
        new TransactionConnection(this.database),
      );
      this.database.exec("COMMIT;");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
  }

  public async close(): Promise<void> {
    this.database.close();
  }
}

class SystemSqliteDriver implements SqliteDriverPort {
  public async open(_databaseName: string): Promise<SqliteConnectionPort> {
    return new SystemSqliteConnection(new DatabaseSync(":memory:"));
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

async function withDatabase(
  operation: (connection: SqliteConnectionPort) => Promise<void>,
): Promise<void> {
  const connection = new SystemSqliteConnection(
    new DatabaseSync(":memory:"),
  );
  try {
    await operation(connection);
  } finally {
    await connection.close();
  }
}

async function withMigratedDatabase(
  operation: (connection: SqliteConnectionPort) => Promise<void>,
): Promise<void> {
  await withDatabase(async (connection) => {
    await applyMigrations(connection, () => NOW);
    await operation(connection);
  });
}
