import assert from "node:assert/strict";
import test from "node:test";

import { CurrentCashierSession } from "./current-cashier-session";
import {
  POS_RETURN_PERMISSIONS,
  PosReturnRuntimeError,
  createProductionReturnRuntime,
  type PosReturnAuthorizationPort,
  type ProductionReturnRuntimeDependencies,
} from "./production-return-runtime";

import {
  HbposApiError,
  type CashierSessionDto,
} from "@/core/api/hbpos-api";
import type { AuditEventDraft } from "@/core/contracts";
import type { ReturnDiagnosticEvent } from "@/features/returns/diagnostics/return-diagnostics";
import type { TakeoverEvent } from "@/core/logging/takeover-log";
import type { ApplicationLogDraft } from "@/core/logging/application-log";
import { installSwallowedErrorSink } from "@/core/logging/swallowed-error-log";
import type { LocalOrder } from "@hb/pos-domain/core/contracts/order";
import type { LocalCatalogMatch } from "@/core/db/catalog-repository";
import type { SensitivePayloadEncryptor } from "@/core/db/sqlite-repositories";
import type { PaymentAcknowledgementResult, PaymentAcknowledgementRuntimePort } from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";
import {
  OperationAuthorizationService,
  type AuthorizedOperationContext,
  type OperationAuthorizationRequest,
  type OperationAuthorizationResult,
} from "@/features/operation-authorization";
import type {
  CompleteDurableReturnAction,
  DurableReturnAction,
  DurableReturnAllocation,
  PrepareDurableReturnAction,
  ReturnAllocationExternalOutcome,
  ReturnSupervisorResolutionRecord,
  ReturnExecutionLedgerPort,
  ReturnRecoveryScope,
} from "@hb/pos-domain/features/returns/adapters/durable-return-execution-orchestrator";

const NOW_ISO = "2026-07-28T08:00:00.000Z";
const STORE_CODE = "STORE-1";
const DEVICE_CODE = "IPAD-1";
const ORDER_GUID = "11111111-1111-4111-8111-111111111111";
const ALL_RETURN_PERMISSIONS = Object.freeze(
  Object.values(POS_RETURN_PERMISSIONS),
);

test("公开服务只提供异步 presenter 工厂、脱敏恢复信号与恢复中心只读列表，View 当前收银员可直通", async () => {
  const harness = createHarness();

  assert.deepEqual(
    Object.keys(harness.runtime).sort(),
    ["createPresenter", "hasRecoveryRequired", "listUnfinishedForRecoveryCenter"],
  );
  const [presenter, recoveryRequired] = await Promise.all([
    harness.runtime.createPresenter(),
    harness.runtime.hasRecoveryRequired(),
  ]);

  assert.equal(presenter.getState().phase, "search");
  assert.equal(recoveryRequired, false);
  assert.equal(harness.recoveryScopes.length, 2);
  for (const scope of harness.recoveryScopes) {
    assert.deepEqual(scope, {
      storeCode: STORE_CODE,
      deviceCode: DEVICE_CODE,
      cashierId: "CASHIER-1",
      sessionEpoch: "1",
    });
  }
  assert.deepEqual(
    permissionRequests(harness, POS_RETURN_PERMISSIONS.view).length,
    1,
  );
  assert.equal(harness.supervisorBarcodes.length, 0);
});

test("Returns.View 支持同店同设备主管覆盖；拒绝后不创建 presenter", async () => {
  const allowed = createHarness({
    cashierPermissions: [],
    supervisorPermissions: [POS_RETURN_PERMISSIONS.view],
  });
  const creating = allowed.runtime.createPresenter();
  await flush();
  assert.equal(
    allowed.authorizationService.getState().kind,
    "awaiting-supervisor",
  );
  assert.deepEqual(
    await allowed.authorizationService.submitSupervisorBarcode(
      "VIEW-SUPERVISOR",
    ),
    { consumed: true, outcome: "authorized" },
  );
  assert.equal((await creating).getState().phase, "search");

  const denied = createHarness({
    cashierPermissions: [],
    supervisorPermissions: [],
  });
  const rejected = denied.runtime.createPresenter();
  await flush();
  assert.deepEqual(
    await denied.authorizationService.submitSupervisorBarcode(
      "DENIED-VIEW-BARCODE",
    ),
    {
      consumed: true,
      outcome: "denied",
      reason: "PERMISSION_DENIED",
    },
  );
  assert.equal(denied.authorizationService.cancel(), true);
  await assert.rejects(
    rejected,
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_VIEW_FORBIDDEN",
  );
  assert.equal(denied.ledger.prepared.length, 0);
});

test("presenter 捕获收银员 epoch；锁屏后旧实例不能查询、授权或执行", async () => {
  const harness = createHarness();
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.beginNoReceipt(), true);

  harness.currentCashier.clear();
  assert.equal(await presenter.addNoReceiptProduct("P1"), false);
  assert.equal(
    presenter.getState().errorCode,
    "RETURN_SESSION_EXPIRED",
  );
  assert.equal(
    permissionRequests(
      harness,
      POS_RETURN_PERMISSIONS.addNoReceiptItem,
    ).length,
    0,
  );
  assert.equal(harness.ledger.prepared.length, 0);
});

test("恢复列表查询前后 session 失效均失败关闭，不返回旧作用域 presenter", async () => {
  const before = createHarness();
  before.currentCashier.clear();
  await assert.rejects(
    before.runtime.createPresenter(),
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_SESSION_UNAVAILABLE",
  );
  assert.equal(before.recoveryScopes.length, 0);

  const after = createHarness();
  const listGate = deferred<void>();
  after.ledger.listBarrier = listGate.promise;
  const creating = after.runtime.createPresenter();
  await waitUntil(() => after.recoveryScopes.length === 1);
  after.currentCashier.clear();
  listGate.resolve(undefined);
  await assert.rejects(
    creating,
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_SESSION_UNAVAILABLE",
  );
});

test("恢复中心退货：别的收银员留下的未结退货，当前收银员能在列表里看到发起人 / 金额 / 状态，且投影脱敏", async () => {
  const harness = createHarness({
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: "SECRET-RECOVERY-KEY" }],
  });
  await unknownNoReceiptPresenter(harness);
  const actionId = harness.ledger.prepared[0]?.actionId ?? "";

  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, [], {
    cashierId: "CASHIER-2",
    cashierName: "Cashier Two",
  });
  // 只读列表不要求 Returns.View：这里的当前收银员一个退货权限都没有，也能看到。
  const entries = await harness.runtime.listUnfinishedForRecoveryCenter!();

  assert.equal(entries.length, 1);
  const entry = entries[0]!;
  assert.equal(entry.initiatorName, "Cashier One");
  assert.equal(entry.initiatedByCurrentCashier, false);
  assert.equal(entry.status, "unknown");
  assert.equal(entry.totalRefundCents, harness.ledger.actions()[0]?.plan.totalRefundCents);
  assert.equal(entry.displayId, actionId.slice(-8));
  // 脱敏：只有这 5 个字段，没有完整 actionId、恢复密钥、行明细或支付引用。
  assert.deepEqual(
    Object.keys(entry).sort(),
    ["displayId", "initiatedByCurrentCashier", "initiatorName", "status", "totalRefundCents"],
  );
  const serialized = JSON.stringify(entries);
  assert.equal(serialized.includes(actionId), false, "不含完整 actionId");
  assert.equal(serialized.includes("SECRET-RECOVERY-KEY"), false, "不含恢复密钥");
  assert.equal(serialized.includes("Blue"), false, "不含行明细");

  // 发起人本人看到的标记为「本人」。
  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, []);
  const own = await harness.runtime.listUnfinishedForRecoveryCenter!();
  assert.equal(own[0]?.initiatedByCurrentCashier, true);
});

test("恢复中心退货：没有未结退货时列表为空", async () => {
  const harness = createHarness();
  assert.deepEqual(await harness.runtime.listUnfinishedForRecoveryCenter!(), []);
});

test("恢复中心退货：无会话失败关闭（不读账本）；读取期间会话失效也失败关闭", async () => {
  const before = createHarness();
  before.currentCashier.clear();
  await assert.rejects(
    before.runtime.listUnfinishedForRecoveryCenter!(),
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_SESSION_UNAVAILABLE",
  );
  assert.equal(before.recoveryScopes.length, 0);

  const after = createHarness();
  const gate = deferred<void>();
  after.ledger.listBarrier = gate.promise;
  const listing = after.runtime.listUnfinishedForRecoveryCenter!();
  await waitUntil(() => after.recoveryScopes.length === 1);
  after.currentCashier.clear();
  gate.resolve(undefined);
  await assert.rejects(
    listing,
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_SESSION_UNAVAILABLE",
  );
});

test("恢复中心退货：同一台机器出现多条未结退货时失败关闭（RETURN_RECOVERY_STATE_INVALID）", async () => {
  const harness = createHarness();
  const row = {
    actionId: "action-a-00000001",
    returnOrderGuid: ORDER_GUID,
    sourceKind: "no-receipt" as const,
    totalRefundCents: 100,
    status: "unknown" as const,
    initiator: { cashierId: "CASHIER-1", cashierName: "Cashier One" },
    lines: [],
  };
  harness.ledger.listRecoverable = async () => [row, { ...row, actionId: "action-b-00000002" }];
  await assert.rejects(
    harness.runtime.listUnfinishedForRecoveryCenter!(),
    (error: unknown) =>
      error instanceof PosReturnRuntimeError &&
      error.code === "RETURN_RECOVERY_STATE_INVALID",
  );
});

test("小票退货当前收银员直通；完整非敏感行冻结入 ledger，履约失败不翻转 completed", async () => {
  const harness = createHarness({
    online: false,
    fulfilmentFailure: true,
  });
  const presenter = await harness.runtime.createPresenter();
  assert.equal(await presenter.loadReceipt(ORDER_GUID), true);
  const publicLine = presenter.getState().lines[0];
  assert.ok(publicLine);
  assert.equal(presenter.setLineQuantity(publicLine.id, 1), true);

  assert.equal(await presenter.confirm(), true);
  assert.equal(presenter.getState().phase, "success");
  assert.equal(harness.ledger.prepared.length, 1);
  assert.deepEqual(harness.ledger.prepared[0]?.lines, [
    {
      lineId: harness.ledger.prepared[0]?.lines[0]?.lineId,
      selectionKey: `local-receipt-line:${ORDER_GUID}:detail-1`,
      sourceKind: "receipt",
      returnSourceKey: `receipt:${ORDER_GUID}:detail-1`,
      originalOrderGuid: ORDER_GUID,
      originalOrderDetailGuid: "detail-1",
      productCode: "P1",
      itemNumber: "ITEM-1",
      lookupCode: "LOOKUP-1",
      displayName: "Receipt Product",
      quantity: 1,
      unitRefundCents: 250,
      signedAmountCents: -250,
      availableQuantity: 2,
      remainingAmountCents: 500,
      syncProvenance: {
        referenceCode: "RECEIPT-REF",
        priceSource: 2,
      },
    },
  ]);
  assert.deepEqual(
    harness.fulfilmentCalls.map((call) => call.kind),
    ["materialize", "drain"],
  );
  assert.equal(harness.ledger.actions()[0]?.status, "completed");

  const publicJson = JSON.stringify(presenter.getState());
  for (const seed of harness.capacitySeeds) {
    assert.equal(
      publicJson.includes(String(seed.capacityId)),
      false,
      "公开 presenter state 不得包含 capacityId",
    );
  }
  assert.equal(publicJson.includes("SUPERVISOR-TICKET"), false);
  assert.equal(publicJson.includes("BARCODE"), false);
});

test("断线退货：Square 核对通过就原路退卡；核对不上时不会发出退卡", async () => {
  for (const verified of [true, false]) {
    const asked: unknown[] = [];
    const harness = createHarness({
      squareOfflineRefund: {
        isEnabled: () => true,
        canRefundToCard: async (input) => {
          asked.push(input);
          return verified;
        },
      },
    });
    const presenter = await harness.runtime.createPresenter();
    assert.equal(await presenter.loadReceipt(ORDER_GUID), true);
    assert.deepEqual(asked, [{ paymentId: "payment-1", remainingCents: 500 }]);
    const line = presenter.getState().lines[0];
    assert.ok(line);
    assert.equal(presenter.setLineQuantity(line.id, 1), true);
    assert.equal(
      presenter.getState().capacities.find((capacity) => capacity.method === "card")?.originalRefundAvailable,
      verified,
    );

    await presenter.confirm();
    assert.deepEqual(
      harness.onlineSubmits.filter((submit) => submit.method === "card").length,
      verified ? 1 : 0,
      String(verified),
    );
  }
});

test("小票确认按 AddReceiptLine → Confirm 两步主管授权，之后才允许 ledger/provider", async () => {
  const harness = createHarness({
    cashierPermissions: [POS_RETURN_PERMISSIONS.view],
    supervisorPermissions: [
      POS_RETURN_PERMISSIONS.addReceiptLine,
      POS_RETURN_PERMISSIONS.confirm,
    ],
    online: false,
  });
  const presenter = await selectedReceiptPresenter(harness);
  const confirming = presenter.confirm();
  await flush();

  assert.deepEqual(
    authorizationState(harness),
    {
      permissionCode: POS_RETURN_PERMISSIONS.addReceiptLine,
      action: "add-receipt-line",
    },
  );
  assert.equal(harness.ledger.prepared.length, 0);
  await harness.authorizationService.submitSupervisorBarcode(
    "RECEIPT-SUPERVISOR-ONE",
  );
  await flush();
  assert.deepEqual(
    authorizationState(harness),
    {
      permissionCode: POS_RETURN_PERMISSIONS.confirm,
      action: "confirm-return",
    },
  );
  assert.equal(harness.ledger.prepared.length, 0);
  await harness.authorizationService.submitSupervisorBarcode(
    "RECEIPT-SUPERVISOR-TWO",
  );

  assert.equal(await confirming, true);
  assert.equal(harness.ledger.prepared.length, 1);
  const requests = harness.authorizationRequests.filter(
    (request) =>
      request.permissionCode !== POS_RETURN_PERMISSIONS.view,
  );
  assert.deepEqual(
    requests.map((request) => request.permissionCode),
    [
      POS_RETURN_PERMISSIONS.addReceiptLine,
      POS_RETURN_PERMISSIONS.confirm,
    ],
  );
  assert.notEqual(requests[0]?.actionId, requests[1]?.actionId);
});

test("AddReceiptLine 或 Confirm 任一步拒绝都停在 selecting，不产生 Unknown/ledger/退款", async () => {
  const firstDenied = createHarness({
    cashierPermissions: [POS_RETURN_PERMISSIONS.view],
    supervisorPermissions: [POS_RETURN_PERMISSIONS.confirm],
    online: false,
  });
  const firstPresenter =
    await selectedReceiptPresenter(firstDenied);
  const firstConfirm = firstPresenter.confirm();
  await flush();
  assert.deepEqual(
    await firstDenied.authorizationService.submitSupervisorBarcode(
      "NO-ADD-RECEIPT",
    ),
    {
      consumed: true,
      outcome: "denied",
      reason: "PERMISSION_DENIED",
    },
  );
  firstDenied.authorizationService.cancel();
  assert.equal(await firstConfirm, false);
  assert.deepEqual(
    {
      phase: firstPresenter.getState().phase,
      errorCode: firstPresenter.getState().errorCode,
    },
    {
      phase: "selecting",
      errorCode: "RETURN_SUPERVISOR_REQUIRED",
    },
  );
  assert.equal(firstDenied.ledger.prepared.length, 0);
  assert.equal(firstDenied.onlineSubmits.length, 0);

  const secondDenied = createHarness({
    cashierPermissions: [POS_RETURN_PERMISSIONS.view],
    supervisorPermissions: [
      POS_RETURN_PERMISSIONS.addReceiptLine,
    ],
    online: false,
  });
  const secondPresenter =
    await selectedReceiptPresenter(secondDenied);
  const secondConfirm = secondPresenter.confirm();
  await flush();
  await secondDenied.authorizationService.submitSupervisorBarcode(
    "ALLOW-ADD-RECEIPT",
  );
  await flush();
  const confirmActionId =
    authorizationPendingActionId(secondDenied);
  assert.deepEqual(
    await secondDenied.authorizationService.submitSupervisorBarcode(
      "DENY-CONFIRM",
    ),
    {
      consumed: true,
      outcome: "denied",
      reason: "PERMISSION_DENIED",
    },
  );
  secondDenied.authorizationService.cancel();
  assert.equal(await secondConfirm, false);
  assert.equal(secondPresenter.getState().phase, "selecting");
  assert.equal(
    secondPresenter.getState().errorCode,
    "RETURN_SUPERVISOR_REQUIRED",
  );
  assert.equal(secondDenied.ledger.prepared.length, 0);

  // 相同 presenter 的重试沿用稳定 actionId，不能换 ID 绕过拒绝结论。
  assert.equal(await secondPresenter.confirm(), false);
  const confirmRequests = permissionRequests(
    secondDenied,
    POS_RETURN_PERMISSIONS.confirm,
  );
  assert.equal(confirmRequests.length, 2);
  assert.equal(confirmRequests[0]?.actionId, confirmActionId);
  assert.equal(confirmRequests[1]?.actionId, confirmActionId);
});

test("无票 AddNoReceiptItem 只授权一次并生成独立 opaque grant；两条 lookup material 均完整", async () => {
  const harness = createHarness();
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.beginNoReceipt(), true);
  assert.equal(await presenter.addNoReceiptProduct("P1"), true);
  assert.equal(await presenter.addNoReceiptProduct("P2"), true);
  assert.equal(await presenter.confirm(), true);

  assert.equal(
    permissionRequests(
      harness,
      POS_RETURN_PERMISSIONS.addNoReceiptItem,
    ).length,
    1,
  );
  const prepared = harness.ledger.prepared[0];
  assert.ok(prepared?.supervisorGrantKey);
  assert.equal(
    prepared.supervisorGrantKey.includes("BARCODE"),
    false,
  );
  assert.equal(
    prepared.supervisorGrantKey.includes("SUPERVISOR-TICKET"),
    false,
  );
  assert.deepEqual(
    prepared.lines.map((line) => ({
      sourceKind: line.sourceKind,
      productCode: line.productCode,
      itemNumber: line.itemNumber,
      lookupCode: line.lookupCode,
      displayName: line.displayName,
      quantity: line.quantity,
      unitRefundCents: line.unitRefundCents,
      signedAmountCents: line.signedAmountCents,
      availableQuantity: line.availableQuantity,
      remainingAmountCents: line.remainingAmountCents,
      syncProvenance: line.syncProvenance,
    })),
    [
      {
        sourceKind: "no-receipt-product",
        productCode: "P1",
        itemNumber: "ITEM-P1",
        lookupCode: "P1",
        displayName: "Catalog P1",
        quantity: 1,
        unitRefundCents: 300,
        signedAmountCents: -300,
        availableQuantity: null,
        remainingAmountCents: null,
        syncProvenance: {
          referenceCode: "CATALOG-REF",
          priceSource: 3,
        },
      },
      {
        sourceKind: "no-receipt-product",
        productCode: "P2",
        itemNumber: "ITEM-P2",
        lookupCode: "P2",
        displayName: "Catalog P2",
        quantity: 1,
        unitRefundCents: 300,
        signedAmountCents: -300,
        availableQuantity: null,
        remainingAmountCents: null,
        syncProvenance: {
          referenceCode: "CATALOG-REF",
          priceSource: 3,
        },
      },
    ],
  );
  assert.equal(
    JSON.stringify(presenter.getState()).includes(
      prepared.supervisorGrantKey,
    ),
    false,
  );
});

test("无票退货选银行卡：在写退货账本之前就被拒绝，不留下未知动作，也不锁住之后的退货", async () => {
  const harness = createHarness();
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.beginNoReceipt(), true);
  assert.equal(await presenter.addNoReceiptProduct("P1"), true);
  assert.equal(presenter.selectMethod("card"), true);

  assert.equal(await presenter.confirm(), false);

  // 无小票没有原支付可追溯；生产退款适配器会在账本 CAS 之后才报缺原额度，把退货永久卡成 Unknown。
  // 回到选择页并给出原因（不是失败终态），且没有写任何账本 / 调任何通道。
  assert.equal(presenter.getState().phase, "selecting");
  assert.equal(presenter.getState().errorCode, "RETURN_NO_RECEIPT_CASH_ONLY");
  assert.equal(harness.ledger.prepared.length, 0);
  assert.equal(harness.ledger.actions().length, 0);
  assert.equal(harness.onlinePrepares.length, 0);
  assert.equal(harness.onlineSubmits.length, 0);

  // 没有未知动作 = 不会拦住之后的退货：按提示在同一页改选现金即可完成，无需重新授权 / 重选商品。
  assert.equal(presenter.selectMethod("cash"), true);
  assert.equal(await presenter.confirm(), true);
  assert.equal(harness.ledger.actions()[0]?.status, "completed");
  assert.equal(harness.ledger.actions().length, 1);
});

test("有网络但服务器断开：要退购物券的退货在授权和写账本之前就提示需要联网；改退现金照常，服务器恢复后可以退购物券", async () => {
  let serverReachable = false;
  const harness = createHarness({ isServerReachable: () => serverReachable });
  const presenter = await selectedReceiptPresenter(harness);
  assert.equal(presenter.selectMethod("voucher"), true);
  // 查单本身也走一次授权，所以只比较「点确认」前后有没有多出授权请求。
  const authorizationsBeforeConfirm = harness.authorizationRequests.length;

  assert.equal(await presenter.confirm(), false);
  // 回到选择页并说明原因；没有授权、没有写账本、没有碰任何退款通道，所以不会卡成「结果未知」。
  assert.equal(presenter.getState().phase, "selecting");
  assert.equal(presenter.getState().errorCode, "RETURN_ONLINE_REQUIRED");
  assert.equal(harness.authorizationRequests.length, authorizationsBeforeConfirm);
  assert.equal(harness.ledger.prepared.length, 0);
  assert.equal(harness.ledger.actions().length, 0);
  assert.equal(harness.onlinePrepares.length, 0);
  assert.equal(harness.onlineSubmits.length, 0);

  // 服务器恢复：同一页再点确认就能退购物券。
  serverReachable = true;
  assert.equal(await presenter.confirm(), true);
  assert.deepEqual(harness.onlineSubmits.map((submit) => submit.method), ["voucher"]);

  // 服务器断开时退现金不受影响。
  serverReachable = false;
  const cashHarness = createHarness({ isServerReachable: () => serverReachable });
  const cashPresenter = await selectedReceiptPresenter(cashHarness);
  assert.equal(cashPresenter.selectMethod("cash"), true);
  assert.equal(await cashPresenter.confirm(), true);
  assert.equal(cashHarness.ledger.actions()[0]?.status, "completed");
  // 设备有网络时现金也走「在线退款」端口，但它只写本机、不访问服务器。
  assert.deepEqual(cashHarness.onlineSubmits.map((submit) => submit.method), ["cash"]);
});

test("在线退款的本地 action/allocation 完成后才确认其耐久支付 attempt", async () => {
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => undefined,
  });
  const presenter = await selectedReceiptPresenter(harness);

  assert.equal(await presenter.confirm(), true);

  const action = harness.ledger.actions()[0];
  const durableAttemptId = action?.allocations[0]?.durableAttemptId;
  assert.equal(action?.status, "completed");
  assert.ok(durableAttemptId);
  assert.deepEqual(
    action?.allocations.map((allocation) => ({
      status: allocation.status,
      executionKind: allocation.executionKind,
      externalAttemptKind: allocation.externalAttemptKind,
      durableAttemptId: allocation.durableAttemptId,
    })),
    [{
      status: "completed",
      executionKind: "online-refund",
      externalAttemptKind: "payment-provider",
      durableAttemptId,
    }],
  );
  assert.deepEqual(harness.acknowledgementCalls, [durableAttemptId]);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
});

test("在线现金退款（hbpos-api attempt）不走 Linkly ACK：支付账本里没有它的 attempt，不能因此判成 Unknown", async () => {
  // 生产里配了 Linkly 环境就会有 ACK 服务；它按 attemptId 去支付账本取记录，
  // 现金退款的 attempt 只在 return_api_attempts，取不到会抛 NotFound。
  const harness = createHarness({
    acknowledgementImpl: async (attemptId) => {
      throw new Error(`PAYMENT_ATTEMPT_NOT_FOUND:${attemptId}`);
    },
  });
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.beginNoReceipt(), true);
  assert.equal(await presenter.addNoReceiptProduct("P1"), true);
  assert.equal(presenter.selectMethod("cash"), true);

  assert.equal(await presenter.confirm(), true);

  const allocation = harness.ledger.actions()[0]?.allocations[0];
  assert.equal(harness.ledger.actions()[0]?.status, "completed");
  assert.equal(allocation?.executionKind, "online-refund");
  assert.equal(allocation?.externalAttemptKind, "hbpos-api");
  // 一次 ACK 都不该发：它不是支付通道 attempt。
  assert.deepEqual(harness.acknowledgementCalls, []);
  assert.equal(presenter.getState().phase, "success");
});

test("退货 ACK pending 暂停 action；恢复只确认原退款，不重放 provider", async () => {
  let failOnce = true;
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Linkly acknowledgement unavailable");
      }
    },
  });
  const presenter = await selectedReceiptPresenter(harness);

  assert.equal(await presenter.confirm(), false);

  assert.equal(presenter.getState().phase, "unknown");
  assert.equal(harness.ledger.actions()[0]?.status, "unknown");
  assert.equal(harness.acknowledgementCalls.length, 1);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);

  const recovered = await harness.runtime.createPresenter();
  assert.equal(await recovered.recoverUnknown(), true);
  assert.equal(harness.ledger.actions()[0]?.status, "completed");
  assert.equal(harness.acknowledgementCalls.length, 2);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
});

test("退货 ACK 返回缺失结果时暂停 action，不继续提交退款", async () => {
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => undefined,
    malformedAcknowledgementResult: true,
  });
  const presenter = await selectedReceiptPresenter(harness);

  // ACK 结果不完整时必须停在可恢复状态，不能把下一笔金融动作当作已获确认。
  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "unknown");
  assert.equal(harness.ledger.actions()[0]?.status, "unknown");
  assert.equal(harness.acknowledgementCalls.length, 1);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
});

test("Unknown 退货恢复完成后只确认原 durable attempt，不再次 submit", async () => {
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => undefined,
    onlineSubmitOutcomes: [
      { status: "unknown", protectedRecoveryKey: "PROTECTED-RECOVERY" },
    ],
  });
  const first = await selectedReceiptPresenter(harness);
  assert.equal(await first.confirm(), false);
  assert.equal(first.getState().phase, "unknown");

  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, ALL_RETURN_PERMISSIONS);
  const recovered = await harness.runtime.createPresenter();
  assert.equal(await recovered.recoverUnknown(), true);

  const action = harness.ledger.actions()[0];
  assert.equal(action?.status, "completed");
  assert.deepEqual(harness.acknowledgementCalls, [
    action?.allocations[0]?.durableAttemptId,
  ]);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 1);
});

test("在线退款端口抛错：执行器照常把它吞成「未知」，同时原始异常被诊断旁路上报（界面行为不变）", async () => {
  const events: ReturnDiagnosticEvent[] = [];
  const providerFailure = Object.assign(new Error("zeller terminal unreachable"), {
    code: "ZELLER_UNREACHABLE",
  });
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => undefined,
    onlineSubmitError: providerFailure,
    reportDiagnostic: (event) => {
      events.push(event);
    },
  });
  const presenter = await selectedReceiptPresenter(harness);

  // 与没有诊断旁路时完全一致：确认失败，页面冻结为 unknown，只能走恢复。
  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "unknown");

  const thrown = events.find((event) => event.stage === "onlineRefund.submit");
  assert.ok(thrown, "端口抛出的原始异常必须被上报");
  assert.equal(thrown.error, providerFailure);
  assert.ok(thrown.context.actionId);
  // 执行器吞掉异常后返回的「未知」结果同样记一笔，便于对照。
  assert.ok(
    events.some(
      (event) => event.stage === "execution.execute" && event.outcomeStatus === "unknown",
    ),
  );
  // 受保护的恢复密钥等不在白名单内的资料不会出现在诊断里。
  assert.equal(JSON.stringify(events.map((event) => event.context)).includes("PROTECTED"), false);
});

test("查单端口抛错：共享工作流照常改判 RETURN_LOOKUP_FAILED，同时原始异常经 lookup 端口包装上报", async () => {
  const events: ReturnDiagnosticEvent[] = [];
  const harness = createHarness({
    online: false,
    reportDiagnostic: (event) => {
      events.push(event);
    },
  });
  const presenter = await harness.runtime.createPresenter();

  // 远程查单传输失败、本机也找不到 → 端口抛原始传输异常，工作流把它吞成固定错误码（界面行为不变）。
  assert.equal(await presenter.loadReceipt("NO-SUCH-RECEIPT"), false);
  assert.equal(presenter.getState().errorCode, "RETURN_LOOKUP_FAILED");

  const thrown = events.find((event) => event.stage === "lookup.lookupReceipt");
  assert.ok(thrown, "lookup 端口抛出的原始异常必须被上报");
  assert.ok(thrown.error instanceof Error);
  assert.notEqual((thrown.error as { code?: unknown }).code, "RETURN_LOOKUP_FAILED");
});

test("履约失败不翻转 completed，同时原始异常写进 return.diagnostic", async () => {
  const drafts: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => drafts.push(draft));
  try {
    const harness = createHarness({ online: false, fulfilmentFailure: true });
    const presenter = await harness.runtime.createPresenter();
    assert.equal(await presenter.loadReceipt(ORDER_GUID), true);
    const publicLine = presenter.getState().lines[0];
    assert.ok(publicLine);
    assert.equal(presenter.setLineQuantity(publicLine.id, 1), true);

    assert.equal(await presenter.confirm(), true);
    assert.equal(presenter.getState().phase, "success");
    const actions = drafts
      .filter((draft) => draft.category === "return.diagnostic")
      .map((draft) => draft.properties?.action);
    assert.ok(actions.includes("materialize-fulfilment"), `实际上报：${actions.join(",")}`);
    assert.ok(drafts.every((draft) => draft.error instanceof Error));
  } finally {
    uninstall();
  }
});

test("诊断上报器自己抛错不影响退货：仍冻结为「未知」，恢复照常走通", async () => {
  const harness = createHarness({
    remoteCardReceipt: true,
    acknowledgementImpl: async () => undefined,
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: "PROTECTED-RECOVERY" }],
    reportDiagnostic: () => {
      throw new Error("log down");
    },
  });
  const first = await selectedReceiptPresenter(harness);
  assert.equal(await first.confirm(), false);
  assert.equal(first.getState().phase, "unknown");

  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, ALL_RETURN_PERMISSIONS);
  const recovered = await harness.runtime.createPresenter();
  assert.equal(await recovered.recoverUnknown(), true);
});

test("同一 cashier 新 epoch 自动 hydrate 原 action；显式 Confirm 恢复且不再次 prepare/submit", async () => {
  const harness = createHarness({
    onlineSubmitOutcomes: [
      {
        status: "unknown",
        protectedRecoveryKey: "PROTECTED-RECOVERY",
      },
    ],
  });
  const presenter = await harness.runtime.createPresenter();
  presenter.beginNoReceipt();
  await presenter.addNoReceiptProduct("P1");

  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "unknown");
  const actionId = harness.ledger.prepared[0]?.actionId;
  assert.ok(actionId);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
  assert.equal(
    JSON.stringify(presenter.getState()).includes(
      "PROTECTED-RECOVERY",
    ),
    false,
  );

  const originalReturnOrderGuid =
    harness.ledger.actions()[0]?.returnOrderGuid;
  harness.currentCashier.clear();
  activateCashier(
    harness.currentCashier,
    ALL_RETURN_PERMISSIONS,
    {
      cashierName: "Cashier One Renamed",
    },
  );
  assert.equal(await harness.runtime.hasRecoveryRequired(), true);
  const recoveredPresenter =
    await harness.runtime.createPresenter();
  assert.deepEqual(
    {
      phase: recoveredPresenter.getState().phase,
      displayName: recoveredPresenter.getState().lines[0]?.displayName,
      selectedTotalCents:
        recoveredPresenter.getState().selectedTotalCents,
      canConfirm: recoveredPresenter.getState().canConfirm,
    },
    {
      phase: "unknown",
      displayName: "Catalog P1",
      selectedTotalCents: 300,
      canConfirm: false,
    },
  );
  assert.equal(harness.ledger.prepared.length, 1);
  assert.equal(harness.onlinePrepares.length, 1);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);

  const confirmBeforeRecovery = permissionRequests(
    harness,
    POS_RETURN_PERMISSIONS.confirm,
  );
  assert.equal(await recoveredPresenter.recoverUnknown(), true);
  assert.equal(recoveredPresenter.getState().phase, "success");
  assert.equal(harness.ledger.prepared.length, 1);
  assert.equal(harness.onlinePrepares.length, 1);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 1);
  assert.equal(harness.onlineSubmits[0]?.actionId, actionId);
  assert.equal(harness.onlineRecovers[0]?.actionId, actionId);
  assert.equal(
    harness.ledger.actions()[0]?.returnOrderGuid,
    originalReturnOrderGuid,
  );
  const confirmAfterRecovery = permissionRequests(
    harness,
    POS_RETURN_PERMISSIONS.confirm,
  );
  assert.equal(
    confirmAfterRecovery.length,
    confirmBeforeRecovery.length + 1,
  );
  assert.equal(
    confirmAfterRecovery.at(-1)?.action,
    "recover-return",
  );
  assert.notEqual(
    confirmAfterRecovery.at(-1)?.actionId,
    confirmBeforeRecovery.at(-1)?.actionId,
  );
  assert.deepEqual(
    harness.fulfilmentCalls.map((call) => call.kind),
    ["materialize", "drain"],
  );
});

// 原断言「别的收银员看不到 / 不能恢复旧 action」已按新行为改写：每台机器同时只允许一笔未结退货
// （账本唯一索引不分收银员），旧人留下的未结退货必须对换班后的收银员可见并可接手，否则新收银员
// 看不到它、发起新退货又撞索引（2026-12-02 POS_1042_0047 假「未知」死循环）。
test("不同 cashier 打开时直接 hydrate 为 unknown 并显示发起人；有 Confirm 权限可接手恢复，退货单仍记原收银员", async () => {
  const harness = createHarness({
    onlineSubmitOutcomes: [
      {
        status: "unknown",
        protectedRecoveryKey: "PROTECTED-RECOVERY",
      },
    ],
  });
  const presenter = await harness.runtime.createPresenter();
  presenter.beginNoReceipt();
  await presenter.addNoReceiptProduct("P1");
  assert.equal(await presenter.confirm(), false);
  // 发起人本人看到的页面不带「由 X 发起」提示。
  assert.equal(presenter.getState().recoveryInitiatorName, undefined);
  const actionId = harness.ledger.prepared[0]?.actionId;
  assert.ok(actionId);

  harness.currentCashier.clear();
  activateCashier(
    harness.currentCashier,
    ALL_RETURN_PERMISSIONS,
    { cashierId: "CASHIER-2", cashierName: "Cashier Two" },
  );
  assert.equal(await harness.runtime.hasRecoveryRequired(), true);
  const otherCashierPresenter =
    await harness.runtime.createPresenter();
  const hydrated = otherCashierPresenter.getState();
  assert.equal(hydrated.phase, "unknown");
  assert.equal(hydrated.recoveryInitiatorName, "Cashier One");
  assert.equal(hydrated.selectedTotalCents, 300);
  // 创建 presenter 不触发 provider，也不写新账本。
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
  assert.equal(harness.ledger.prepared.length, 1);

  assert.equal(await otherCashierPresenter.recoverUnknown(), true);
  assert.equal(otherCashierPresenter.getState().phase, "success");
  assert.equal(harness.onlineRecovers.length, 1);
  assert.equal(harness.onlineRecovers[0]?.actionId, actionId);
  assert.equal(harness.onlineSubmits.length, 1, "绝不重新提交退款");
  // 退货单仍记在 action 冻结的原收银员名下（落单 / 对账都取 action.identity）。
  assert.equal(harness.ledger.actions()[0]?.identity.cashierId, "CASHIER-1");
  assert.equal(harness.ledger.actions()[0]?.status, "completed");
  // 接管动作写一条中心日志：只含内部 id，不含金额与恢复密钥。
  assert.deepEqual(harness.takeoverEvents, [
    {
      domain: "return",
      stage: "recover",
      actionId,
      takeoverCashierId: "CASHIER-2",
      initiatorCashierId: "CASHIER-1",
    },
  ]);
  assert.equal(
    JSON.stringify(harness.takeoverEvents).includes("PROTECTED-RECOVERY"),
    false,
  );
});

test("不同 cashier 没有 Returns.Confirm 权限：能看到未知，但恢复被拒绝，绝不调用 provider recover", async () => {
  const harness = createHarness({
    supervisorPermissions: [],
    onlineSubmitOutcomes: [
      { status: "unknown", protectedRecoveryKey: "PROTECTED-RECOVERY" },
    ],
  });
  await unknownNoReceiptPresenter(harness);

  harness.currentCashier.clear();
  activateCashier(
    harness.currentCashier,
    [POS_RETURN_PERMISSIONS.view],
    { cashierId: "CASHIER-2", cashierName: "Cashier Two" },
  );
  const otherCashierPresenter = await harness.runtime.createPresenter();
  assert.equal(otherCashierPresenter.getState().phase, "unknown");

  const recovering = otherCashierPresenter.recoverUnknown();
  await flush();
  assert.deepEqual(authorizationState(harness), {
    permissionCode: POS_RETURN_PERMISSIONS.confirm,
    action: "recover-return",
  });
  assert.deepEqual(
    await harness.authorizationService.submitSupervisorBarcode("DENY-RETURN-RECOVERY"),
    { consumed: true, outcome: "denied", reason: "PERMISSION_DENIED" },
  );
  harness.authorizationService.cancel();
  assert.equal(await recovering, false);
  assert.equal(otherCashierPresenter.getState().phase, "unknown");
  assert.equal(harness.onlineRecovers.length, 0);
  assert.equal(harness.takeoverEvents.length, 0, "被拒绝时没有发生接管");
});

test("本机已有别人留下的未结退货时发起新退货：撞唯一索引明确提示并回到草稿，不再冻结成假「未知」", async () => {
  const harness = createHarness({
    onlineSubmitOutcomes: [
      { status: "unknown", protectedRecoveryKey: null },
    ],
  });
  // 先于未结退货创建的页面（模拟页面打开后才出现占名额的记录）。
  const stalePresenter = await harness.runtime.createPresenter();
  assert.equal(stalePresenter.getState().phase, "search");
  await unknownNoReceiptPresenter(harness);

  stalePresenter.beginNoReceipt();
  await stalePresenter.addNoReceiptProduct("P1");
  assert.equal(await stalePresenter.confirm(), false);
  const state = stalePresenter.getState();
  assert.equal(state.errorCode, "RETURN_TERMINAL_RECOVERY_BLOCKED");
  assert.notEqual(state.phase, "unknown");
  assert.notEqual(state.phase, "failed");
  // 账本里只有真实那一笔；没有任何东西为这次尝试写入，也没有动钱。
  assert.equal(harness.ledger.prepared.length, 1);
  assert.equal(harness.onlineSubmits.length, 1);
  assert.equal(harness.onlineRecovers.length, 0);
});

test("恢复 Confirm 权限拒绝保持 Unknown，绝不调用 provider recover", async () => {
  const harness = createHarness({
    supervisorPermissions: [],
    onlineSubmitOutcomes: [
      {
        status: "unknown",
        protectedRecoveryKey: "PROTECTED-RECOVERY",
      },
    ],
  });
  const presenter = await harness.runtime.createPresenter();
  presenter.beginNoReceipt();
  await presenter.addNoReceiptProduct("P1");
  assert.equal(await presenter.confirm(), false);

  harness.currentCashier.clear();
  activateCashier(
    harness.currentCashier,
    [POS_RETURN_PERMISSIONS.view],
  );
  const recoveredPresenter =
    await harness.runtime.createPresenter();
  assert.equal(recoveredPresenter.getState().phase, "unknown");
  assert.equal(harness.onlineRecovers.length, 0);

  const recovering = recoveredPresenter.recoverUnknown();
  await flush();
  assert.deepEqual(
    authorizationState(harness),
    {
      permissionCode: POS_RETURN_PERMISSIONS.confirm,
      action: "recover-return",
    },
  );
  assert.deepEqual(
    await harness.authorizationService.submitSupervisorBarcode(
      "DENY-RETURN-RECOVERY",
    ),
    {
      consumed: true,
      outcome: "denied",
      reason: "PERMISSION_DENIED",
    },
  );
  harness.authorizationService.cancel();
  assert.equal(await recovering, false);
  assert.equal(recoveredPresenter.getState().phase, "unknown");
  assert.equal(harness.onlineRecovers.length, 0);
  assert.equal(harness.ledger.prepared.length, 1);
});

test("恢复前后清除 session 均失败关闭，provider 完成事实不触发第二次恢复", async () => {
  const before = createHarness({
    onlineSubmitOutcomes: [
      { status: "unknown", protectedRecoveryKey: null },
    ],
  });
  await unknownNoReceiptPresenter(before);
  before.currentCashier.clear();
  activateCashier(before.currentCashier, ALL_RETURN_PERMISSIONS);
  const beforeRecoveryPresenter =
    await before.runtime.createPresenter();
  before.currentCashier.clear();
  assert.equal(
    await beforeRecoveryPresenter.recoverUnknown(),
    false,
  );
  assert.equal(before.onlineRecovers.length, 0);

  const recoveryGate = deferred<ReturnAllocationExternalOutcome>();
  const after = createHarness({
    onlineSubmitOutcomes: [
      { status: "unknown", protectedRecoveryKey: null },
    ],
    onlineRecoverImpl: async () => recoveryGate.promise,
  });
  await unknownNoReceiptPresenter(after);
  after.currentCashier.clear();
  activateCashier(after.currentCashier, ALL_RETURN_PERMISSIONS);
  const afterRecoveryPresenter =
    await after.runtime.createPresenter();
  const recovering = afterRecoveryPresenter.recoverUnknown();
  await waitUntil(() => after.onlineRecovers.length === 1);
  after.currentCashier.clear();
  recoveryGate.resolve({ status: "completed" });

  assert.equal(await recovering, false);
  assert.equal(after.onlineRecovers.length, 1);
  assert.equal(after.onlineSubmits.length, 1);
  assert.equal(after.ledger.actions()[0]?.status, "completed");
  assert.equal(
    await afterRecoveryPresenter.recoverUnknown(),
    false,
  );
  assert.equal(after.onlineRecovers.length, 1);
});

// 原用例断言「持 Confirm 权限的当前收银员也必须转交另一名主管」，已按新规则改写：
// 持 Returns.Confirm 的当前收银员直接放行，不再要求第二个人（负责人已确认并接受该风险）。
test("H9：持 Returns.Confirm 的当前收银员直接结案，不再要求第二个人，冻结身份并补发 ACK", async () => {
  let drained = 0;
  const resolved: Record<string, unknown>[] = [];
  const harness = createHarness({
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: null }],
    onlineRecoverImpl: async () => ({ status: "unknown", protectedRecoveryKey: null }),
    supervisorResolve: async (record) => {
      resolved.push({ ...record });
      return "declined";
    },
    supervisorDrain: async () => { drained += 1; },
  });
  const presenter = await unknownNoReceiptPresenter(harness);
  assert.equal(presenter.getState().supervisorResolutionAvailable, true);
  const recoversBefore = harness.onlineRecovers.length;

  const resolving = presenter.resolveBySupervisor({
    finding: "not-refunded",
    evidenceReference: "terminal receipt 8841",
    note: "Checked terminal and portal",
  });
  assert.equal(await resolving, true);
  // 没有进入「等待主管扫码」，也没有强制主管。
  assert.equal(harness.authorizationService.getState().kind, "idle");
  assert.notEqual(harness.authorizationRequests.at(-1)?.forceSupervisor, true);
  assert.equal(harness.authorizationRequests.at(-1)?.action, "resolve-unknown-refund");
  assert.equal(harness.supervisorBarcodes.length, 0);
  assert.equal(presenter.getState().errorCode, "RETURN_SUPERVISOR_NOT_REFUNDED");

  // provider 真实结果优先：结案前先按原 attempt 恢复一次。
  assert.equal(harness.onlineRecovers.length, recoversBefore + 1);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.finding, "not-refunded");
  assert.equal(resolved[0]?.evidenceReference, "terminal receipt 8841");
  // 直接放行时没有「另一位授权人」：授权人兜底为请求人自己，真实操作人完整落入结案记录。
  assert.equal((resolved[0]?.supervisorActor as { cashierId: string }).cashierId, "CASHIER-1");
  assert.equal((resolved[0]?.requestingActor as { cashierId: string }).cashierId, "CASHIER-1");
  assert.deepEqual(resolved[0]?.scope, { storeCode: STORE_CODE, deviceCode: DEVICE_CODE });
  assert.equal(
    resolved[0]?.authorizationId,
    harness.authorizationRequests.at(-1)?.actionId,
  );
  assert.equal(drained, 1, "结论耐久后补发后端会话 ACK");
  assert.equal(harness.onlineSubmits.length, 1, "绝不重新提交退款");
});

test("H9：换班后的另一位收银员（持 Confirm）可直接结案，退货仍记原收银员，并写接管日志", async () => {
  const resolved: Record<string, unknown>[] = [];
  const harness = createHarness({
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: null }],
    onlineRecoverImpl: async () => ({ status: "unknown", protectedRecoveryKey: null }),
    supervisorResolve: async (record) => {
      resolved.push({ ...record });
      return "declined";
    },
  });
  await unknownNoReceiptPresenter(harness);
  const actionId = harness.ledger.prepared[0]?.actionId;

  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, ALL_RETURN_PERMISSIONS, {
    cashierId: "CASHIER-2",
    cashierName: "Cashier Two",
  });
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.getState().recoveryInitiatorName, "Cashier One");
  assert.equal(
    await presenter.resolveBySupervisor({
      finding: "not-refunded",
      evidenceReference: "terminal receipt 9001",
      note: "Checked by the next shift",
    }),
    true,
  );
  assert.equal((resolved[0]?.requestingActor as { cashierId: string }).cashierId, "CASHIER-2");
  assert.equal(harness.ledger.actions()[0]?.identity.cashierId, "CASHIER-1");
  const stages = harness.takeoverEvents.map((event) => event.stage);
  assert.deepEqual(stages, ["resolve:not-refunded"]);
  assert.equal(harness.takeoverEvents[0]?.actionId, actionId);
  assert.equal(harness.takeoverEvents[0]?.takeoverCashierId, "CASHIER-2");
  assert.equal(harness.takeoverEvents[0]?.initiatorCashierId, "CASHIER-1");
});

test("H9：当前收银员没有 Returns.Confirm 才走主管扫码，授权人是扫码的主管", async () => {
  const resolved: Record<string, unknown>[] = [];
  const harness = createHarness({
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: null }],
    onlineRecoverImpl: async () => ({ status: "unknown", protectedRecoveryKey: null }),
    supervisorResolve: async (record) => {
      resolved.push({ ...record });
      return "declined";
    },
  });
  await unknownNoReceiptPresenter(harness);
  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, [POS_RETURN_PERMISSIONS.view]);
  const presenter = await harness.runtime.createPresenter();

  const resolving = presenter.resolveBySupervisor({
    finding: "not-refunded",
    evidenceReference: "terminal receipt 8841",
    note: "Checked terminal and portal",
  });
  await flush();
  assert.equal(harness.authorizationService.getState().kind, "awaiting-supervisor");
  assert.deepEqual(
    await harness.authorizationService.submitSupervisorBarcode("RETURN-RESOLVE-SUPERVISOR"),
    { consumed: true, outcome: "authorized" },
  );
  assert.equal(await resolving, true);
  assert.equal((resolved[0]?.supervisorActor as { cashierId: string }).cashierId, "SUPERVISOR-1");
  assert.equal((resolved[0]?.requestingActor as { cashierId: string }).cashierId, "CASHIER-1");
});

test("H9：没有 Returns.Confirm 且主管拒绝/取消时不落结论、不补发 ACK，Unknown 锁定不变", async () => {
  let drained = 0;
  let resolveCalls = 0;
  const harness = createHarness({
    supervisorPermissions: [],
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: null }],
    onlineRecoverImpl: async () => ({ status: "unknown", protectedRecoveryKey: null }),
    supervisorResolve: async () => { resolveCalls += 1; return "declined"; },
    supervisorDrain: async () => { drained += 1; },
  });
  await unknownNoReceiptPresenter(harness);
  // 原收银员持 Confirm 会被直接放行；此处换成只有 View 权限的同一收银员，才会进入主管扫码。
  harness.currentCashier.clear();
  activateCashier(harness.currentCashier, [POS_RETURN_PERMISSIONS.view]);
  const presenter = await harness.runtime.createPresenter();
  const resolving = presenter.resolveBySupervisor({
    finding: "not-refunded",
    evidenceReference: "receipt",
    note: "note",
  });
  await flush();
  assert.deepEqual(
    await harness.authorizationService.submitSupervisorBarcode("NO-PERMISSION"),
    { consumed: true, outcome: "denied", reason: "PERMISSION_DENIED" },
  );
  harness.authorizationService.cancel();
  assert.equal(await resolving, false);
  assert.equal(presenter.getState().phase, "unknown");
  assert.equal(presenter.getState().errorCode, "RETURN_SUPERVISOR_REQUIRED");
  assert.equal(resolveCalls, 0);
  assert.equal(drained, 0);
});

test("H9：未配置结案落点的组合根不展示结案入口，resolveUnknown 失败关闭", async () => {
  const harness = createHarness({
    onlineSubmitOutcomes: [{ status: "unknown", protectedRecoveryKey: null }],
  });
  const presenter = await unknownNoReceiptPresenter(harness);
  assert.equal(presenter.getState().supervisorResolutionAvailable, false);
  assert.equal(await presenter.resolveBySupervisor({ finding: "not-refunded", evidenceReference: "r", note: "n" }), false);
  assert.equal(presenter.getState().phase, "unknown");
  assert.equal(harness.authorizationRequests.some((request) => request.action === "resolve-unknown-refund"), false);
});

type HarnessOptions = Readonly<{
  cashierPermissions?: readonly string[];
  supervisorPermissions?: readonly string[];
  online?: boolean;
  /** 设备有网络时我们的服务器通不通；每次确认都重新读。缺省不传，等同旧行为。 */
  isServerReachable?(): boolean;
  fulfilmentFailure?: boolean;
  onlineSubmitOutcomes?: readonly ReturnAllocationExternalOutcome[];
  onlineRecoverImpl?(
    input: Record<string, unknown>,
  ): Promise<ReturnAllocationExternalOutcome>;
  acknowledgementImpl?(attemptId: string): Promise<void>;
  acknowledgementPending?: boolean;
  malformedAcknowledgementResult?: boolean;
  /** 查单走远程并返回一张带银行卡原支付的小票：生产里只有这种退货会产生 payment-provider 退款。 */
  remoteCardReceipt?: boolean;
  /** 本机原单用 Square 刷卡付款，断线时由它回答能不能退回原卡。 */
  squareOfflineRefund?: ProductionReturnRuntimeDependencies["squareOfflineRefund"];
  supervisorResolve?(record: ReturnSupervisorResolutionRecord): Promise<"declined" | "waiting">;
  supervisorDrain?(): Promise<unknown>;
  /** 在线退款 submit 直接抛错（模拟提供方 / 适配器异常，执行器会把它吞成「未知」）。 */
  onlineSubmitError?: Error;
  reportDiagnostic?(event: ReturnDiagnosticEvent): void;
}>;

type Harness = ReturnType<typeof createHarness>;

function createHarness(options: HarnessOptions = {}) {
  const cashierPermissions =
    options.cashierPermissions ?? ALL_RETURN_PERMISSIONS;
  const supervisorPermissions =
    options.supervisorPermissions ?? ALL_RETURN_PERMISSIONS;
  const currentCashier = new CurrentCashierSession();
  activateCashier(currentCashier, cashierPermissions);

  const authorizationRequests: OperationAuthorizationRequest[] = [];
  const supervisorBarcodes: string[] = [];
  const audits: AuditEventDraft[] = [];
  const authorizationService = new OperationAuthorizationService({
    cashierAuthentication: {
      async login(input) {
        supervisorBarcodes.push(input.userBarcode);
        return {
          source: "online",
          session: supervisor(supervisorPermissions),
        };
      },
    },
    audit: {
      async append(events) {
        audits.push(...events);
      },
    },
    createId: sequence("authorization-audit"),
    nowIso: () => NOW_ISO,
  });
  const authorization: PosReturnAuthorizationPort = {
    activateRequestingCashier(identity) {
      authorizationService.activateRequestingCashier(identity);
    },
    authorizeAndRun<T>(
      request: OperationAuthorizationRequest,
      operation: (
        context: AuthorizedOperationContext,
      ) => T | Promise<T>,
    ): Promise<OperationAuthorizationResult<T>> {
      authorizationRequests.push(request);
      return authorizationService.authorizeAndRun(
        request,
        operation,
      );
    },
  };

  const recoveryScopes: ReturnRecoveryScope[] = [];
  const ledger = new MemoryReturnLedger(recoveryScopes);
  const capacitySeeds: Record<string, unknown>[] = [];
  const fulfilmentCalls: Readonly<{
    kind: "materialize" | "drain";
    actionId?: string;
  }>[] = [];
  const onlineSubmits: Record<string, unknown>[] = [];
  const onlineRecovers: Record<string, unknown>[] = [];
  const onlinePrepares: Record<string, unknown>[] = [];
  const acknowledgementCalls: string[] = [];
  const takeoverEvents: TakeoverEvent[] = [];
  const acknowledgements: PaymentAcknowledgementRuntimePort | undefined =
    options.acknowledgementImpl
      ? {
          async acknowledge(attemptId) {
            acknowledgementCalls.push(attemptId);
            await options.acknowledgementImpl?.(attemptId);
            if (options.malformedAcknowledgementResult) return undefined as unknown as PaymentAcknowledgementResult;
            return { attempt: {} as never, acknowledged: false, pending: options.acknowledgementPending ?? false, errorCode: null };
          },
        }
      : undefined;
  const submitOutcomes = [
    ...(options.onlineSubmitOutcomes ?? []),
  ];
  const createId = sequence("return-runtime");
  const database = {
    catalogSnapshots: () => ({
      async findExact(query: string) {
        return catalogMatch(query);
      },
      async searchByName(query: string) {
        const match = catalogMatch(query);
        return match ? [match] : [];
      },
    }),
    returnCapacityVault: () => ({
      async seedOrLoad(seed: Record<string, unknown>) {
        capacitySeeds.push(seed);
        return seed;
      },
    }),
    returnExecutionLedger: () => ledger,
  } as unknown as ProductionReturnRuntimeDependencies["database"];
  const localOrder = (): LocalOrder => {
    const order = receiptOrder();
    return options.squareOfflineRefund
      ? {
          ...order,
          tenders: [{ ...order.tenders[0]!, tenderGuid: "card-tender", method: "card", reference: "SQ:payment-1" }],
        }
      : order;
  };
  const repositories = {
    orders: {
      async getByGuid(guid: string) {
        return guid === ORDER_GUID ? localOrder() : null;
      },
      async listLocal() {
        return [localOrder()];
      },
    },
  } as unknown as ProductionReturnRuntimeDependencies["repositories"];
  const encryptor: SensitivePayloadEncryptor = {
    async encrypt(value) {
      return new TextEncoder().encode(value);
    },
    async decrypt(value) {
      return new TextDecoder().decode(value);
    },
  };

  const runtime = createProductionReturnRuntime({
    database,
    repositories,
    encryptor,
    currentCashier,
    terminal: {
      storeCode: STORE_CODE,
      deviceCode: DEVICE_CODE,
    },
    authorization,
    historyApi: {
      async search() {
        throw transportFailure();
      },
      async getReturnContext() {
        if (options.remoteCardReceipt) return remoteCardReceiptContext();
        throw transportFailure();
      },
    },
    connectivity: {
      async isOnline() {
        return options.online ?? true;
      },
    },
    ...(options.isServerReachable ? { isServerReachable: options.isServerReachable } : {}),
    cashRefund: {
      async submit() {
        return { status: "completed" };
      },
      async recover() {
        return { status: "completed" };
      },
    },
    onlineRefund: {
      async prepareAttempt(input) {
        onlinePrepares.push({ ...input });
        return {
          attemptKind:
            input.method === "card" ||
            input.method === "voucher"
              ? "payment-provider"
              : "hbpos-api",
          externalActionId: input.externalAttemptId,
          durableAttemptId: `attempt-${input.externalAttemptId}`,
        };
      },
      async submit(input) {
        onlineSubmits.push({ ...input });
        if (options.onlineSubmitError) throw options.onlineSubmitError;
        return (
          submitOutcomes.shift() ?? { status: "completed" }
        );
      },
      async recover(input) {
        onlineRecovers.push({ ...input });
        return options.onlineRecoverImpl
          ? options.onlineRecoverImpl({ ...input })
          : { status: "completed" };
      },
    },
    fulfilment: {
      async materializeAction(actionId) {
        fulfilmentCalls.push({
          kind: "materialize",
          actionId,
        });
        if (options.fulfilmentFailure) {
          throw new Error("printer unavailable");
        }
        return { actionId, status: "materialized" };
      },
      async drainPending() {
        fulfilmentCalls.push({ kind: "drain" });
        if (options.fulfilmentFailure) {
          throw new Error("printer unavailable");
        }
        return {
          materialized: 0,
          failed: 0,
          materializedActionIds: [],
          failedActionIds: [],
        };
      },
    },
    acknowledgements,
    squareOfflineRefund: options.squareOfflineRefund,
    ...(options.supervisorResolve
      ? { supervisorResolution: { resolve: options.supervisorResolve } }
      : {}),
    ...(options.supervisorDrain
      ? { supervisorAcknowledgements: { drain: options.supervisorDrain } }
      : {}),
    ...(options.reportDiagnostic
      ? { reportDiagnostic: options.reportDiagnostic }
      : {}),
    reportTakeover: (event) => {
      takeoverEvents.push(event);
    },
    sha256Hex: async (material) =>
      `digest-${material.length}`,
    createId,
    nowIso: () => NOW_ISO,
  });

  return {
    runtime,
    currentCashier,
    authorizationService,
    authorizationRequests,
    supervisorBarcodes,
    audits,
    ledger,
    capacitySeeds,
    fulfilmentCalls,
    onlinePrepares,
    onlineSubmits,
    onlineRecovers,
    acknowledgementCalls,
    recoveryScopes,
    takeoverEvents,
  };
}

class MemoryReturnLedger implements ReturnExecutionLedgerPort {
  public readonly prepared: PrepareDurableReturnAction[] = [];
  public listBarrier: Promise<void> | null = null;
  private readonly byAction = new Map<string, DurableReturnAction>();

  public constructor(
    private readonly recoveryScopes: ReturnRecoveryScope[],
  ) {}

  public actions(): readonly DurableReturnAction[] {
    return [...this.byAction.values()];
  }

  public async prepareOrLoad(
    draft: PrepareDurableReturnAction,
  ): Promise<DurableReturnAction> {
    const existing = this.byAction.get(draft.actionId);
    if (existing) return existing;
    // 对齐真实账本的部分唯一索引 ux_return_actions_terminal_blocking：
    // 每台机器同时只允许一笔 processing / unknown 的未结退货，不分收银员。
    const blocking = [...this.byAction.values()].find(
      (action) =>
        (action.status === "processing" || action.status === "unknown") &&
        action.identity.storeCode === draft.identity.storeCode &&
        action.identity.deviceCode === draft.identity.deviceCode,
    );
    if (blocking) {
      throw new Error(
        "UNIQUE constraint failed: return_actions.store_code, return_actions.device_code",
      );
    }
    this.prepared.push(draft);
    const action: DurableReturnAction = {
      ...draft,
      lines: draft.lines.map((line) => ({ ...line })),
      allocations: draft.allocations.map((allocation) => ({
        ...allocation,
      })),
      status: "processing",
      completedAtIso: null,
    };
    this.byAction.set(action.actionId, action);
    return action;
  }

  public async load(
    actionId: string,
  ): Promise<DurableReturnAction | null> {
    return this.byAction.get(actionId) ?? null;
  }

  public async listRecoverable(
    scope: ReturnRecoveryScope,
  ) {
    this.recoveryScopes.push({ ...scope });
    if (this.listBarrier) await this.listBarrier;
    const matching = [...this.byAction.values()].filter(
      (action) =>
        (action.status === "processing" ||
          action.status === "unknown") &&
        action.identity.storeCode === scope.storeCode &&
        // 对齐真实账本：只按「店 + 设备」查，不再按收银员过滤（换班后别人也能接手）。
        action.identity.deviceCode === scope.deviceCode,
    );
    if (matching.length > 1) {
      throw new Error("multiple active return actions");
    }
    return matching.map((action) => ({
      actionId: action.actionId,
      returnOrderGuid: action.returnOrderGuid,
      sourceKind: action.plan.sourceKind,
      totalRefundCents: action.plan.totalRefundCents,
      status: action.status as "processing" | "unknown",
      initiator: {
        cashierId: action.identity.cashierId,
        cashierName: action.identity.cashierName,
      },
      lines: action.lines.map((line) => ({
        sourceKind: line.sourceKind,
        itemNumber: line.itemNumber,
        displayName: line.displayName,
        quantity: line.quantity,
        unitRefundCents: line.unitRefundCents,
        signedAmountCents: line.signedAmountCents,
        syncProvenance: line.syncProvenance,
      })),
    }));
  }

  public async markAllocationSubmitted(input: Readonly<{
    actionId: string;
    allocationId: string;
  }>): Promise<boolean> {
    return this.updateAllocation(
      input.actionId,
      input.allocationId,
      (allocation) =>
        allocation.status === "created"
          ? { ...allocation, status: "submitted" }
          : null,
    );
  }

  public async bindAllocationAttempt(input: Readonly<{
    actionId: string;
    allocationId: string;
    attemptKind: "payment-provider" | "hbpos-api";
    externalActionId: string;
    durableAttemptId: string;
  }>): Promise<boolean> {
    return this.updateAllocation(
      input.actionId,
      input.allocationId,
      (allocation) => ({
        ...allocation,
        externalAttemptKind: input.attemptKind,
        externalActionId: input.externalActionId,
        durableAttemptId: input.durableAttemptId,
      }),
    );
  }

  public async recordAllocationOutcome(input: Readonly<{
    actionId: string;
    allocationId: string;
    expectedStatuses: readonly ("submitted" | "unknown")[];
    status: "completed" | "declined" | "unknown";
    protectedRecoveryKey: string | null;
  }>): Promise<boolean> {
    return this.updateAllocation(
      input.actionId,
      input.allocationId,
      (allocation) =>
        input.expectedStatuses.includes(
          allocation.status as "submitted" | "unknown",
        )
          ? {
              ...allocation,
              status: input.status,
              protectedRecoveryKey:
                input.protectedRecoveryKey,
            }
          : null,
    );
  }

  public async markActionUnknown(input: Readonly<{
    actionId: string;
  }>): Promise<void> {
    this.updateAction(input.actionId, (action) => ({
      ...action,
      status: "unknown",
    }));
  }

  public async resumeUnknownAction(input: Readonly<{
    actionId: string;
  }>): Promise<boolean> {
    const action = this.byAction.get(input.actionId);
    if (!action || action.status !== "unknown") return false;
    this.byAction.set(input.actionId, {
      ...action,
      status: "processing",
    });
    return true;
  }

  public async markActionDeclined(input: Readonly<{
    actionId: string;
  }>): Promise<void> {
    this.updateAction(input.actionId, (action) => ({
      ...action,
      status: "declined",
    }));
  }

  public async completeAtomically(
    input: CompleteDurableReturnAction,
  ): Promise<DurableReturnAction> {
    const action = this.requireAction(input.actionId);
    const completed: DurableReturnAction = {
      ...action,
      status: "completed",
      completedAtIso: input.completedAtIso,
    };
    this.byAction.set(input.actionId, completed);
    return completed;
  }

  private updateAllocation(
    actionId: string,
    allocationId: string,
    update: (
      allocation: DurableReturnAllocation,
    ) => DurableReturnAllocation | null,
  ): boolean {
    const action = this.byAction.get(actionId);
    if (!action) return false;
    let changed = false;
    const allocations = action.allocations.map((allocation) => {
      if (allocation.allocationId !== allocationId) {
        return allocation;
      }
      const next = update(allocation);
      if (!next) return allocation;
      changed = true;
      return next;
    });
    if (changed) {
      this.byAction.set(actionId, {
        ...action,
        allocations,
      });
    }
    return changed;
  }

  private updateAction(
    actionId: string,
    update: (
      action: DurableReturnAction,
    ) => DurableReturnAction,
  ): void {
    this.byAction.set(actionId, update(this.requireAction(actionId)));
  }

  private requireAction(actionId: string): DurableReturnAction {
    const action = this.byAction.get(actionId);
    if (!action) throw new Error("missing action");
    return action;
  }
}

async function selectedReceiptPresenter(harness: Harness) {
  const presenter = await harness.runtime.createPresenter();
  assert.equal(await presenter.loadReceipt(ORDER_GUID), true);
  const line = presenter.getState().lines[0];
  assert.ok(line);
  assert.equal(presenter.setLineQuantity(line.id, 1), true);
  return presenter;
}

async function unknownNoReceiptPresenter(harness: Harness) {
  const presenter = await harness.runtime.createPresenter();
  assert.equal(presenter.beginNoReceipt(), true);
  assert.equal(await presenter.addNoReceiptProduct("P1"), true);
  assert.equal(await presenter.confirm(), false);
  assert.equal(presenter.getState().phase, "unknown");
  return presenter;
}

function activateCashier(
  session: CurrentCashierSession,
  permissionCodes: readonly string[],
  identity: Readonly<{
    cashierId?: string;
    cashierName?: string;
  }> = {},
): void {
  const epoch = session.beginAuthentication();
  session.activate(
    epoch,
    {
      source: "online",
      session: {
        cashierId: identity.cashierId ?? "CASHIER-1",
        userGuid: "cashier-user",
        cashierName: identity.cashierName ?? "Cashier One",
        storeCode: STORE_CODE,
        deviceCode: DEVICE_CODE,
        permissionCodes: [...permissionCodes],
        isEmergencyOverride: false,
        authorizationToken: null,
        authorizationExpiresAtUtc: null,
      },
    },
    {
      storeCode: STORE_CODE,
      deviceCode: DEVICE_CODE,
    },
  );
}

function supervisor(
  permissionCodes: readonly string[],
): CashierSessionDto {
  return {
    cashierId: "SUPERVISOR-1",
    userGuid: "supervisor-user",
    cashierName: "Supervisor",
    storeCode: STORE_CODE,
    deviceCode: DEVICE_CODE,
    permissionCodes: [...permissionCodes],
    isEmergencyOverride: false,
    authorizationToken: "SUPERVISOR-TICKET",
    authorizationExpiresAtUtc:
      "2026-07-28T09:00:00.000Z",
  };
}

function receiptOrder(): LocalOrder {
  return {
    orderGuid: ORDER_GUID,
    localSequence: 7,
    storeCode: STORE_CODE,
    deviceCode: DEVICE_CODE,
    cashierId: "ORIGINAL-CASHIER",
    cashierName: "Original Cashier",
    soldAtIso: NOW_ISO,
    state: "Synced",
    total: money(500),
    discount: money(0),
    actualAmount: money(500),
    originalOrderGuid: null,
    lines: [
      {
        lineId: "detail-1",
        productCode: "P1",
        itemNumber: "ITEM-1",
        lookupCode: "LOOKUP-1",
        displayName: "Receipt Product",
        quantity: "2",
        unitPrice: money(250),
        discount: money(0),
        actualAmount: money(500),
        priceSource: "catalog",
        syncProvenance: {
          referenceCode: "RECEIPT-REF",
          priceSource: 2,
        },
        kind: "sale",
        returnSourceKey: null,
        originalOrderGuid: null,
        originalOrderDetailGuid: null,
      },
    ],
    tenders: [
      {
        tenderGuid: "cash-tender",
        method: "cash",
        amount: money(500),
        reference: null,
        reservationToken: null,
      },
    ],
  };
}

function catalogMatch(queryInput: string): LocalCatalogMatch | null {
  const query = queryInput.trim().toUpperCase();
  if (query === "OPENITEM") {
    return {
      ...catalogBase(),
      productCode: "OPEN-PRODUCT",
      itemNumber: "OPENITEM",
      lookupCode: "OPENITEM",
      lookupCodeNormalized: "OPENITEM",
      displayName: "Open Item",
    };
  }
  if (query !== "P1" && query !== "P2") return null;
  return {
    ...catalogBase(),
    productCode: query,
    itemNumber: `ITEM-${query}`,
    lookupCode: query,
    lookupCodeNormalized: query,
    displayName: `Catalog ${query}`,
  };
}

function catalogBase(): LocalCatalogMatch {
  return {
    storeCode: STORE_CODE,
    productCode: "P1",
    referenceCode: "CATALOG-REF",
    itemNumber: "ITEM-P1",
    displayName: "Catalog P1",
    barcode: null,
    lookupCode: "P1",
    lookupCodeNormalized: "P1",
    retailPriceCents: 300,
    priceSource: 3,
    priceSourceLabel: "catalog",
    quantityFactor: 1,
    taxRateBasisPoints: null,
    updatedAtIso: null,
    rowVersion: null,
    productImage: null,
    discountRate: null,
    isSpecialProduct: false,
  };
}

function permissionRequests(
  harness: Harness,
  permissionCode: string,
): readonly OperationAuthorizationRequest[] {
  return harness.authorizationRequests.filter(
    (request) => request.permissionCode === permissionCode,
  );
}

function authorizationState(harness: Harness): Readonly<{
  permissionCode: string;
  action: string;
}> | null {
  const state = harness.authorizationService.getState();
  return state.kind === "awaiting-supervisor"
    ? {
        permissionCode: state.permissionCode,
        action: state.action,
      }
    : null;
}

function authorizationPendingActionId(harness: Harness): string {
  const state = harness.authorizationService.getState();
  assert.equal(state.kind, "awaiting-supervisor");
  return state.actionId;
}

/** 一张 $5.00 的小票，只有一笔 Square 银行卡原支付：整行退回 = 原路退卡（payment-provider）。 */
function remoteCardReceiptContext(): never {
  return {
    order: {
      orderGuid: ORDER_GUID,
      storeCode: STORE_CODE,
      deviceCode: DEVICE_CODE,
      cashierName: "Original Cashier",
      actualAmount: 5,
      lines: [
        {
          orderLineGuid: "detail-1",
          productCode: "P1",
          displayName: "Receipt Product",
          lookupCode: "LOOKUP-1",
          itemNumber: "ITEM-1",
          quantity: 1,
          actualAmount: 5,
          kind: 1,
          referenceCode: "RECEIPT-REF",
        },
      ],
      payments: [],
    },
    returnRecords: [],
    lineCapacities: [
      {
        originalOrderLineGuid: "detail-1",
        originalAmount: 5,
        returnedAmount: 0,
        remainingAmount: 5,
      },
    ],
    paymentCapacities: [
      {
        method: 2,
        originalAmount: 5,
        refundedAmount: 0,
        remainingAmount: 5,
        originalOrderGuid: ORDER_GUID,
        reference: "SQ:card-payment",
        cardTransactions: [{ processor: "Square" }],
      },
    ],
  } as never;
}

function transportFailure(): HbposApiError {
  return new HbposApiError("offline", { kind: "transport" });
}

function sequence(prefix: string): () => string {
  let value = 0;
  return () => `${prefix}-${++value}`;
}

function money(cents: number) {
  return { currency: "AUD" as const, cents };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error("condition not reached");
}
