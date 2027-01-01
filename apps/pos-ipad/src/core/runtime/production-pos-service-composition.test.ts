import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { mock } from "node:test";

import {
  UPDATE_TRANSITION_IN_PROGRESS,
  UpdateTransitionLeaseCoordinator,
} from "../../features/app-updates/update-transition-lease-coordinator";
import { getCustomerDisplayReceiptQr } from "../peripherals/customer-display/receipt-qr-store";
import {
  calculateCatalogPageChecksum,
  type CatalogPageDigest,
  type CatalogLookupItem,
} from "../../features/catalog/hbpos-catalog-remote";
import { CATALOG_DOWNLOAD_PERMISSION } from "@hb/pos-domain/features/catalog/maintenance/catalog-maintenance-authorization";
import type { CashCheckoutResult } from "../../features/checkout/cash";
import type {
  CustomerDisplayAdvertisementCachePort,
  ProductImageCacheFile,
  ProductImageCacheFileSystemPort,
} from "../../features/customer-display";
import {
  HOLD_ORDER_PERMISSION,
  RECALL_LIST_PERMISSION,
  RECALL_RESTORE_PERMISSION,
} from "../../features/held-orders/held-orders-domain";
import {
  INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
  INSTALLMENTS_VIEW_PERMISSION,
} from "@hb/pos-domain/features/installments/installment-authorization";
import {
  type LocalHistoryDetails,
  type LocalHistoryPage,
  type LocalHistoryQuery,
} from "../../features/local-history/local-history-domain";
import {
  LOCAL_HISTORY_REPRINT_PERMISSION,
  LOCAL_HISTORY_VIEW_PERMISSION,
} from "../../features/local-history/local-history-presenter";
import { PAYMENT_PERMISSION } from "../../features/payments/runtime/payment-checkout-runtime";
import { installmentRepaymentPaymentEntry } from "../../features/payments/ui/unified-payment-entry";
import {
  REMOTE_HISTORY_REPRINT_PERMISSION,
  REMOTE_HISTORY_VIEW_PERMISSION,
} from "@hb/pos-domain/features/remote-history/remote-history-presenter";
import { PricingCart } from "../../features/sales/domain";
import { SALES_PERMISSIONS } from "@hb/pos-domain/features/sales/runtime/sales-operation-security";
import {
  SETTINGS_APP_UPDATE_PERMISSION,
  SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
  SETTINGS_CATALOG_RESET_PERMISSION,
  SETTINGS_CUSTOMER_DISPLAY_PERMISSION,
  SETTINGS_DEVICE_REGISTRATION_PERMISSION,
  SETTINGS_PAYMENT_TERMINAL_PERMISSION,
  SETTINGS_RECEIPT_PRINTER_PERMISSION,
  SETTINGS_VIEW_PERMISSION,
} from "../../features/settings/settings-authorization";
import type { SharedHeldOrderPublicationSchedulerPort } from "../../features/shared-held-orders/shared-held-order-publication-loop";
import { normalizeSharedSaleCartV1 } from "@hb/pos-domain/features/shared-held-orders/shared-sale-cart-v1";
import type {
  LocalSyncHistoryOrder,
  LocalSyncHistorySupportContext,
} from "../../features/sync-history";
import {
  SYNC_HISTORY_EXPORT_PERMISSION,
  SYNC_HISTORY_MANUAL_SYNC_PERMISSION,
  SYNC_HISTORY_VIEW_PERMISSION,
} from "@hb/pos-sync/features/sync-history/sync-history-authorization";
import type {
  HbposTransport,
  HbposTransportRequest,
} from "../api/hbpos-api";
import { HbposApiError } from "../api/hbpos-api";
import type {
  AuditEventDraft,
  CustomerDisplaySnapshot,
  DailyCloseArchiveCommit,
  DailyCloseRepositoryPort,
  DailyCloseScope,
  DailyCloseSummary,
  DisplayStatus,
  ExternalCustomerDisplayPort,
  HeldOrderRecordRepositoryPort,
  OutboxLease,
  SpecialProductItem,
  TerminalCartFence,
} from "../contracts";
import type {
  DurableCashOrderCommit,
  LocalOrder,
} from "@hb/pos-domain/core/contracts/order";
import type {
  SpecialProductCategoriesRepositoryPort,
  SpecialProductCategorySnapshot,
} from "@hb/pos-domain/core/contracts/special-product-categories";
import type {
  CatalogSetCodeKey,
  CatalogSetCodeList,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";
import type {
  ActiveCatalogMetadata,
  ActiveCatalogPromotions,
  LocalCatalogMatch,
} from "../db/catalog-repository";
import { PosDatabase } from "../db/pos-database";
import type {
  DailyCloseUploadLease,
  DailyCloseUploadRepositoryPort,
  DailyCloseUploadScope,
  DailyCloseUploadState,
} from "@hb/pos-domain/core/contracts/daily-close-upload";
import { PosSyncCoordinator } from "@hb/pos-sync/core/sync/sync-coordinator";
import { validateAgainstServerRules } from "@hb/pos-sync/testing/daily-close-server-rules";
import {
  PosSettingsRepository,
  type ReceiptPrinterSettings,
} from "../db/pos-settings-repository";
import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "@hb/pos-db/core/db/types";
import type { ApplicationLogDraft } from "../logging/application-log";
import { installSwallowedErrorSink } from "../logging/swallowed-error-log";
import type { ReceiptProfileSyncLogEvent } from "@hb/pos-sync/features/receipt-profile/receipt-profile-sync-controller";
import type { SqliteInstallmentSnapshotRepository } from "../db/sqlite-installment-snapshot-repository";
import type {
  ManualPaymentRecoveryFindingInput,
} from "../db/sqlite-payment-recovery-center-store";
import type { SensitivePayloadEncryptor } from "../db/sqlite-repositories";
import {
  DeviceSessionCoordinator,
  type DeviceSessionApi,
} from "../security/device-session";
import {
  DeviceLockStore,
  DeviceCredentialStore,
  InMemorySecureStore,
  InstallationIdentityStore,
  PendingDeviceActivationCodeStore,
  PendingDeviceRegistrationStore,
} from "../security/secure-storage";

import { reregisterSettingsDevice } from "./expo-settings-configuration";
import { CASH_MOVEMENT_PERMISSIONS } from "./production-cash-movement";
import { MemoryCashMovementStore } from "./test-support/memory-cash-movement-store";
import { cashMovementFixture } from "@hb/pos-sync/testing/cash-movement-fixtures";
import type { PaymentProviderRuntimeBootstrap } from "./payment-provider-runtime-bootstrap";
import type {
  InstallmentProviderAttemptPlan,
  InstallmentProviderAttemptStorePort,
} from "./production-installment-payment-adapter";
import type {
  InstallmentActionStorePort,
  InstallmentPerformanceEvent,
  PersistedInstallmentAction,
} from "./production-installment-runtime";
import { createApiEntryModeCoordinator } from "@hb/pos-api-client/api-entry-mode-coordinator";
import { ApiTransportSelector } from "@hb/pos-api-client/transport-failover";

import {
  createPostCommitWorkDrain,
  createPostCommitFulfilmentCashCheckout,
  createProductionPosRuntimeServices,
  receiptReprintSettings,
  returnReceiptSettings,
  type ProductionSettingsRuntimeConfiguration,
} from "./production-pos-service-composition";

const ids = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
  "00000000-0000-4000-8000-000000000004",
  "00000000-0000-4000-8000-000000000005",
  "00000000-0000-4000-8000-000000000006",
  "00000000-0000-4000-8000-000000000007",
  "00000000-0000-4000-8000-000000000008",
] as const;

const nodeCatalogPageDigest: CatalogPageDigest = async (payload) =>
  createHash("sha256").update(payload, "utf8").digest("hex");

function deferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
}> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

class RecordingUpdateTransitionLeaseCoordinator extends UpdateTransitionLeaseCoordinator {
  public operationCalls = 0;

  public override runOperation<T>(
    operation: () => T | Promise<T>,
  ): Promise<T> {
    this.operationCalls += 1;
    return super.runOperation(operation);
  }
}

/**
 * 收银员登录后，组合根会在后台经同一个传输拉一次促销规则（对齐 WPF 的促销刷新）。
 * 下面这些用例要断言的是别的请求 / 别的流程，这条后台请求与它们无关，统一在假传输里分流。
 */
const BACKGROUND_PROMOTIONS_URL = "/api/v1/catalog/promotions";

test("生产组合只暴露 route 所需业务面，并以 DurableCashCheckoutService 提交现金订单", async () => {
  let nextId = 0;
  const durableCommits: DurableCashOrderCommit[] = [];
  let hardwareCalls = 0;
  let frozenSettingsReads = 0;
  let cashierAuthorizationClears = 0;
  let cashierLockNotifications = 0;
  let preparedReprint: Readonly<{
    orderGuid: string;
    printerId: string;
    receiptBytes: Uint8Array;
  }> | null = null;
  const services = createProductionPosRuntimeServices({
    database: databaseFor(durableCommits, {
      lastOrder: lastCashOrder(),
      onFrozenSettingsRead: () => { frozenSettingsReads += 1; },
      onReprintPrepared: (input) => { preparedReprint = input; },
    }),
    transport: {} as HbposTransport,
    encryptor: encryptor(),
    syncSecurity: { async lockDevice() {} },
    auditMetadata: {
      storeCode: "S001",
      deviceCode: "IPAD-1",
      appVersion: "0.1.0-test",
      instanceId: ids[0],
    },
    supportAppId: "com.hbweb.posipad",
    clock: {
      now: () => new Date("2026-07-28T00:00:00.000Z"),
      nowIso: () => "2026-07-28T00:00:00.000Z",
    },
    createId: () =>
      ids[nextId++] ??
      `00000000-0000-4000-8000-${String(nextId).padStart(12, "0")}`,
    random: () => 0.5,
    sha256Hex: async (material) => `sha256:${material}`,
    catalogPageDigest: nodeCatalogPageDigest,
    createPrinter: () => ({
      async connect() {
        hardwareCalls += 1;
      },
      async print() {
        hardwareCalls += 1;
        return { status: "printed", errorCode: null } as const;
      },
      async open() {
        hardwareCalls += 1;
        return { status: "completed", errorCode: null } as const;
      },
    }),
    connectivity: { async isOnline() { return true; } },
    cashierAuthentication: {
      async login(request) {
        const canOpenDrawer = request.userBarcode === "cashier-drawer";
        return {
          source: "online",
          session: {
            authorizationToken: "cashier-session-secret",
            authorizationExpiresAtUtc: "2026-07-29T00:00:00.000Z",
            emergencyGrantId: "must-not-leak",
            cashierId: canOpenDrawer ? "cashier-2" : "cashier-1",
            userGuid: "user-1",
            cashierName: canOpenDrawer ? "Next Cashier" : "Cashier",
            storeCode: request.storeCode,
            deviceCode: request.deviceCode,
            permissionCodes: canOpenDrawer
              ? [
                  "Permissions.PosTerminal.CashDrawer.Open",
                  SALES_PERMISSIONS.view,
                  SALES_PERMISSIONS.addItem,
                  PAYMENT_PERMISSION.view,
                  PAYMENT_PERMISSION.takeCash,
                  PAYMENT_PERMISSION.confirm,
                ]
              : [
                  "Permissions.PosTerminal.Receipt.PrintLast",
                  SALES_PERMISSIONS.view,
                  SALES_PERMISSIONS.addItem,
                  SALES_PERMISSIONS.changePrice,
                  PAYMENT_PERMISSION.view,
                  PAYMENT_PERMISSION.takeCash,
                  PAYMENT_PERMISSION.confirm,
                ],
          },
        };
      },
    },
    cashierSessionSecurity: {
      async getDeviceIdentity() {
        return { storeCode: "S001", deviceCode: "IPAD-1" };
      },
      async clearAuthorization() {
        cashierAuthorizationClears += 1;
      },
      invalidateAuthorizationForDeviceScope() {
        cashierAuthorizationClears += 1;
      },
      subscribeSessionInvalidation() {
        return () => undefined;
      },
    },
    newTransactionGate: {
      getGate: () => ({
        state: "enabled",
        canStartNewTransaction: true,
        canContinueRecovery: true,
      }),
    },
    operationAuthorization: {
      cashierAuthentication: {
        async login() {
          throw new Error("supervisor scan is not used in this test");
        },
      },
    },
    cashierLock: {
      onLocked() {
        cashierLockNotifications += 1;
      },
    },
  });

  assert.equal(hardwareCalls, 0, "组合根启动不得连接或操作硬件");
  await services.initialize();
  assert.equal("database" in services, false);
  assert.equal("encryptor" in services, false);
  assert.equal("transport" in services, false);
  assert.equal(services.payments.status, "unavailable");
  if (services.payments.status === "unavailable") {
    assert.deepEqual(services.payments.blockers, [
      "SQUARE_TERMINAL_CONFIGURATION_MISSING",
      "LINKLY_ENVIRONMENT_MISSING",
      "VOUCHER_PROTECTED_TOKEN_STORE_MISSING",
      "APPROVED_PAYMENT_COMPLETION_PLANNER_MISSING",
    ]);
  }
  assert.equal(services.capabilities.cashCheckout.status, "available");
  assert.equal(services.capabilities.offlineReturns.status, "available");
  assert.equal(services.capabilities.returns.status, "available");
  assert.equal(services.capabilities.cashDrawer.status, "available");
  assert.equal(services.capabilities.receiptReprint.status, "available");
  assert.equal(
    services.capabilities.supervisorAuthorization.status,
    "available",
  );
  assert.equal(services.operationAuthorization.status, "available");
  assert.equal(
    services.operationAuthorization.status === "available" &&
      "service" in services.operationAuthorization,
    false,
    "route 不能取得原始授权服务或会话激活入口",
  );
  assert.equal("cashierAuthentication" in services, false);
  assert.equal(services.returns.status, "available");
  assert.equal(
    services.returns.status === "available" &&
      ("database" in services.returns ||
        "ledger" in services.returns ||
        "authorization" in services.returns),
    false,
    "route 不能取得退货数据库、账本或原始授权服务",
  );
  assert.throws(
    () => services.remoteHistory.createPresenter({ online: true }),
    /CURRENT_CASHIER_REQUIRED/,
    "远程历史不得接受 route 伪造的门店、终端或权限身份",
  );
  const cashierSummary = await services.cashierSession.signIn(
    "cashier-no-drawer",
  );
  assert.deepEqual(cashierSummary, {
    cashierId: "cashier-1",
    userGuid: "user-1",
    cashierName: "Cashier",
    displayName: "Cashier",
    storeCode: "S001",
    deviceCode: "IPAD-1",
    permissions: [
      PAYMENT_PERMISSION.confirm,
      PAYMENT_PERMISSION.takeCash,
      PAYMENT_PERMISSION.view,
      "Permissions.PosTerminal.Receipt.PrintLast",
      SALES_PERMISSIONS.addItem,
      SALES_PERMISSIONS.changePrice,
      SALES_PERMISSIONS.view,
    ],
    source: "online",
  });
  assert.doesNotMatch(
    JSON.stringify(cashierSummary),
    /session|token|expires|emergencyGrant/i,
  );
  const remoteHistoryWithoutTrustedPermission =
    services.remoteHistory.createPresenter({ online: false });
  assert.equal(
    remoteHistoryWithoutTrustedPermission.getState().kind,
    "unauthorized",
  );
  assert.equal(
    remoteHistoryWithoutTrustedPermission.getState().filters.deviceCode,
    null,
  );
  remoteHistoryWithoutTrustedPermission.destroy();
  const syncHistoryPresenter = services.syncHistory.createPresenter(
    cashierSummary.permissions,
  );
  assert.equal(syncHistoryPresenter.getState().kind, "empty");
  assert.equal(syncHistoryPresenter.getState().access.canView, false);
  await assert.rejects(
    () => syncHistoryPresenter.createSupportExport(),
    /permission-required/,
  );
  syncHistoryPresenter.destroy();
  assert.equal(services.fulfilment.reprint.status, "available");
  const settingsReadsBeforeReprint = frozenSettingsReads;
  const reprintResult = await services.fulfilment.reprint.execute();
  const capturedReprint = preparedReprint as Readonly<{
    orderGuid: string;
    printerId: string;
    receiptBytes: Uint8Array;
  }> | null;
  assert.deepEqual(reprintResult, { state: "Printed", errorCode: null });
  assert.equal(
    frozenSettingsReads,
    settingsReadsBeforeReprint + 1,
    "重打单次准备只能读取一次持久设置",
  );
  assert.equal(capturedReprint?.orderGuid, "receipt-order-1");
  assert.equal(capturedReprint?.printerId, "printer-1");
  assert.match(
    new TextDecoder().decode(capturedReprint?.receiptBytes),
    /\*\*\* REPRINT \*\*\*/,
  );

  const presenter = services.sales.createPresenter();
  assert.deepEqual(presenter.getState().capabilities, {
    catalog: true,
    cartEditing: true,
    cashCheckout: true,
    hold: true,
    lock: true,
  });
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  assert.equal(presenter.getState().cart.lines.length, 1);

  assert.equal(await presenter.openCash(), true);
  presenter.setExactCash();
  assert.equal(await presenter.submitCash(), true);
  assert.equal(durableCommits.length, 1);
  assert.equal(
    presenter.getState().success?.drawerDisposition,
    "permission-denied",
  );
  assert.equal(presenter.startNewSale(), true);
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  const clearsBeforeLock = cashierAuthorizationClears;
  assert.equal(await presenter.lockTerminal(), true);
  assert.equal(cashierAuthorizationClears, clearsBeforeLock + 1);
  assert.equal(cashierLockNotifications, 1);
  assert.deepEqual(
    services.operationAuthorization.status === "available"
      ? services.operationAuthorization.getState()
      : null,
    { kind: "idle" },
  );
  assert.throws(
    () => services.sales.createPresenter(),
    /CURRENT_CASHIER_REQUIRED/,
  );
  assert.equal(await presenter.openCash(), false);
  presenter.setExactCash();
  assert.equal(await presenter.submitCash(), false);
  assert.equal(durableCommits.length, 1, "旧 presenter 不得在锁屏后继续收款");
  presenter.destroy();

  await services.cashierSession.signIn("cashier-drawer");
  const unlockedPresenter = services.sales.createPresenter();
  assert.equal(
    unlockedPresenter.getState().cart.lines.length,
    1,
    "锁屏后重新认证必须保留当前购物车",
  );
  assert.equal(await unlockedPresenter.openCash(), true);
  unlockedPresenter.setExactCash();
  assert.equal(await unlockedPresenter.submitCash(), true);
  assert.equal(durableCommits.length, 2);
  assert.equal(unlockedPresenter.getState().success?.drawerDisposition, "queued");
  assert.equal(
    durableCommits[0]?.terminalContext.kind,
    "none",
    "普通销售必须由共享 terminal session 注入 none 上下文",
  );
  assert.equal("checkout" in services, false, "route 不得绕过共享购物车直接提交");
  unlockedPresenter.destroy();
  await services.shutdownBackgroundWork();
});

test("生产组合向状态桥只暴露轻量订单同步计数与 drain 完成订阅", async () => {
  const services = createTestComposition(
    databaseFor([], { pendingOrderSyncCount: 7 }),
  );

  assert.equal(await services.sync.readPendingOrderSyncCount(), 7);
  const unsubscribe = services.sync.subscribeDrainSettled(() => undefined);
  assert.equal(typeof unsubscribe, "function");
  unsubscribe();
});

test("销售履约 facade 缺少主管服务时按当前收银员权限 fail-closed", async () => {
  let drawerOpens = 0;
  const services = createTestComposition(databaseFor([]), {
    onDrawerOpen() {
      drawerOpens += 1;
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  assert.deepEqual(
    await services.fulfilment.openCashDrawer.execute(),
    {
      state: "denied",
      errorCode: "PERMISSION_DENIED",
    },
  );
  assert.equal(drawerOpens, 0);
});

test("手动开箱被本机设置挡住时返回原因码且不发指令，打开钱箱开关后照常开箱", async () => {
  let drawerOpens = 0;
  const services = createTestComposition(databaseFor([]), {
    cashierPermissions: ["Permissions.PosTerminal.CashDrawer.Open"],
    onDrawerOpen() {
      drawerOpens += 1;
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const currentSettings = await services.receiptSettings.get();

  // 新装机默认值：打印机还没配置。
  await services.receiptSettings.save({
    ...currentSettings,
    drawerEnabled: false,
    peripheralId: null,
  });
  assert.deepEqual(await services.fulfilment.openCashDrawer.execute(), {
    state: "not-found",
    errorCode: "DRAWER_PRINTER_NOT_CONFIGURED",
  });

  // 打印机已连接保存，但「钱箱」开关没打开（连接打印机不会自动打开它）。
  await services.receiptSettings.save({
    ...currentSettings,
    drawerEnabled: false,
    peripheralId: "ble:28:D4:1E:51:50:C5",
  });
  assert.deepEqual(await services.fulfilment.openCashDrawer.execute(), {
    state: "not-found",
    errorCode: "DRAWER_DISABLED",
  });
  assert.equal(drawerOpens, 0);

  await services.receiptSettings.save({
    ...currentSettings,
    drawerEnabled: true,
    peripheralId: "ble:28:D4:1E:51:50:C5",
  });
  assert.deepEqual(await services.fulfilment.openCashDrawer.execute(), {
    state: "Completed",
    errorCode: null,
  });
  assert.equal(drawerOpens, 1);
});

test("关闭自动打印后，最后小票与支付成功精确订单仍可经正式授权手动重打", async () => {
  const order = lastCashOrder();
  const preparedOrderGuids: string[] = [];
  const printedJobIds: string[] = [];
  const services = createTestComposition(
    databaseFor([], {
      lastOrder: order,
      onReprintPrepared(input) {
        preparedOrderGuids.push(input.orderGuid);
      },
    }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.Receipt.PrintLast",
      ],
      onPrint(jobId) {
        printedJobIds.push(jobId);
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const currentSettings = await services.receiptSettings.get();
  await services.receiptSettings.save({
    ...currentSettings,
    printEnabled: false,
  });

  const lastResult = await services.fulfilment.reprint.execute();
  const currentResult = await services.fulfilment.reprintCurrentReceipt(
    order.orderGuid,
  );

  assert.deepEqual(lastResult, { state: "Printed", errorCode: null });
  assert.deepEqual(currentResult, { state: "Printed", errorCode: null });
  assert.deepEqual(preparedOrderGuids, [order.orderGuid, order.orderGuid]);
  assert.equal(printedJobIds.length, 2);
});

test("支付成功重打在本地普通订单缺失时回退可信分期详情", async () => {
  const installmentGuid = "10000000-0000-4000-8000-000000000001";
  const ordinaryOrder = lastCashOrder();
  const installmentRequests: HbposTransportRequest[] = [];
  const printedBytes: Uint8Array[] = [];
  const database = databaseFor([], { lastOrder: ordinaryOrder });
  Object.assign(database, {
    installmentSnapshots: () => ({
      async upsertForStore() {},
      async listForStore() {
        return [];
      },
    }),
    installmentActions: () => ({
      async loadBlocking() {
        return null;
      },
    }),
    installmentRefundVoucherPrintMaterial: () => ({
      async listApprovedRefundVouchers() {
        return [];
      },
    }),
    installmentPaymentPersistence: () => ({
      providerAttempts: {},
      voucherIntents: {},
      voucherProtectedTokens: {},
      voucherContextForAttempt: async () => {
        throw new Error("not called by this composition test");
      },
      voucherMaterials: {},
      refundProvenance: {},
    }),
  });
  const configuredAvailability = {
    getAvailability(provider: "square" | "linkly-cloud" | "voucher") {
      return {
        provider,
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
      };
    },
    listAvailability() {
      return [];
    },
  };
  const bootstrap = {
    providers: {
      ...configuredAvailability,
      get() {
        throw new Error("provider is outside this composition test");
      },
      listAvailableProviders() {
        return [];
      },
      getVoucherApprovedPurchaseReleasePort() {
        return {
          status: "unavailable" as const,
          reason: "PAYMENT_PROVIDER_UNKNOWN" as const,
        };
      },
    },
    configurationAvailability: configuredAvailability,
    bindVoucherContextProvider() {},
    createLinklyOperator() {
      return null;
    },
  } as PaymentProviderRuntimeBootstrap;
  const services = createTestComposition(database, {
    cashierPermissions: ["Permissions.PosTerminal.Receipt.PrintLast"],
    installmentBootstrap: bootstrap,
    transport: {
      async request<T>(request: HbposTransportRequest) {
        installmentRequests.push(request);
        return {
          status: 200,
          data: {
            success: true,
            data: {
              installmentGuid,
              installmentNumber: "INS-100",
              storeCode: "S001",
              deviceCode: "IPAD-1",
              cashierId: "cashier-1",
              cashierName: "Cashier",
              customerName: "Customer One",
              customerPhone: "0400000000",
              createdAt: "2026-08-01T01:00:00Z",
              updatedAt: "2026-08-04T00:00:00Z",
              totalAmount: 10,
              minimumDownPayment: 2,
              downPaymentAmount: 4,
              paidAmount: 6,
              balanceAmount: 4,
              status: 1,
              lines: [{
                installmentLineGuid:
                  "30000000-0000-4000-8000-000000000001",
                productCode: "P-1",
                referenceCode: null,
                displayName: "Spring water",
                lookupCode: "930000000001",
                quantity: 1,
                unitPrice: 10,
                discountAmount: 0,
                actualAmount: 10,
                itemNumber: "SKU-1",
              }],
              payments: [{
                paymentGuid: "20000000-0000-4000-8000-000000000001",
                method: 1,
                amount: 6,
                reference: null,
                status: 1,
                recordedAt: "2026-08-04T00:00:00Z",
                cashierId: "cashier-1",
                deviceCode: "IPAD-1",
                idempotencyKey: "test-idempotency-key",
                cardTransactions: [],
              }],
              pickupInfo: null,
              cancellationInfo: null,
              note: null,
            },
          } as T,
        };
      },
    },
    onPrint(_jobId, bytes) {
      printedBytes.push(bytes);
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const result = await services.fulfilment.reprintCurrentReceipt(
    installmentGuid,
  );

  assert.deepEqual(result, { state: "Printed", errorCode: null });
  const installmentRequestUrls = installmentRequests
    .map((request) => request.url)
    .filter((url) => url.startsWith("/api/v1/installments/"));
  assert.deepEqual(installmentRequestUrls, [
    `/api/v1/installments/${installmentGuid}`,
  ]);
  assert.equal(printedBytes.length, 1);
  assert.match(new TextDecoder().decode(printedBytes[0]), /INS-100/u);

  assert.deepEqual(
    await services.fulfilment.reprintCurrentReceipt(ordinaryOrder.orderGuid),
    { state: "Printed", errorCode: null },
  );
  assert.equal(
    installmentRequests.filter((request) =>
      request.url.startsWith("/api/v1/installments/"),
    ).length,
    1,
  );
  assert.equal(printedBytes.length, 2);
});

test("支付成功精确订单重打复用在途动作，并只接受 PrintLast 主管授权", async () => {
  const order = lastCashOrder();
  const printedJobIds: string[] = [];
  const services = createTestComposition(
    databaseFor([], { lastOrder: order }),
    {
      supervisorPermissions: [
        "Permissions.PosTerminal.Receipt.PrintLast",
      ],
      onPrint(jobId) {
        printedJobIds.push(jobId);
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (services.operationAuthorization.status !== "available") {
    throw new Error("operation authorization must be available");
  }

  const first = services.fulfilment.reprintCurrentReceipt(order.orderGuid);
  const duplicate = services.fulfilment.reprintCurrentReceipt(order.orderGuid);
  assert.strictEqual(duplicate, first);
  const authorization = services.operationAuthorization.getState();
  assert.equal(authorization.kind, "awaiting-supervisor");
  if (authorization.kind !== "awaiting-supervisor") {
    throw new Error("current receipt authorization must be pending");
  }
  assert.equal(
    authorization.permissionCode,
    "Permissions.PosTerminal.Receipt.PrintLast",
  );
  assert.equal(authorization.action, "reprint-current-receipt");

  assert.equal(
    (
      await services.operationAuthorization.submitSupervisorBarcode(
        "supervisor",
      )
    ).outcome,
    "authorized",
  );
  assert.deepEqual(await first, { state: "Printed", errorCode: null });
  assert.deepEqual(await duplicate, { state: "Printed", errorCode: null });
  assert.equal(printedJobIds.length, 1);
});

test("销售履约 facade 复用并发动作的 Promise 和 actionId，并通过主管授权后只触发一次硬件", async () => {
  let drawerOpens = 0;
  let printCalls = 0;
  let settingsReads = 0;
  const services = createTestComposition(
    databaseFor([], {
      lastOrder: lastCashOrder(),
      onFrozenSettingsRead() {
        settingsReads += 1;
      },
    }),
    {
      supervisorPermissions: [
        "Permissions.PosTerminal.CashDrawer.Open",
        "Permissions.PosTerminal.Receipt.PrintLast",
      ],
      onDrawerOpen() {
        drawerOpens += 1;
      },
      onPrint() {
        printCalls += 1;
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (services.operationAuthorization.status !== "available") {
    throw new Error("operation authorization must be available");
  }

  const readsBeforeDrawer = settingsReads;
  const drawerFirst = services.fulfilment.openCashDrawer.execute();
  const drawerDuplicate = services.fulfilment.openCashDrawer.execute();
  assert.strictEqual(
    drawerDuplicate,
    drawerFirst,
    "并发开箱必须复用同一个在途 Promise",
  );
  const drawerAuthorization =
    services.operationAuthorization.getState();
  assert.equal(drawerAuthorization.kind, "awaiting-supervisor");
  if (drawerAuthorization.kind !== "awaiting-supervisor") {
    throw new Error("drawer authorization must be pending");
  }
  assert.equal(
    drawerAuthorization.permissionCode,
    "Permissions.PosTerminal.CashDrawer.Open",
  );
  assert.equal(drawerAuthorization.action, "open-cash-drawer");
  assert.equal(
    (
      await services.operationAuthorization.submitSupervisorBarcode(
        "supervisor",
      )
    ).outcome,
    "authorized",
  );
  assert.deepEqual(await drawerFirst, {
    state: "Completed",
    errorCode: null,
  });
  assert.deepEqual(await drawerDuplicate, {
    state: "Completed",
    errorCode: null,
  });
  assert.equal(drawerOpens, 1);
  assert.equal(
    settingsReads,
    readsBeforeDrawer + 1,
    "单次手动开箱只能读取一次持久设置",
  );

  const readsBeforeReprint = settingsReads;
  const reprintFirst = services.fulfilment.reprint.execute();
  const reprintDuplicate = services.fulfilment.reprint.execute();
  assert.strictEqual(
    reprintDuplicate,
    reprintFirst,
    "并发重打必须复用同一个在途 Promise",
  );
  const reprintAuthorization =
    services.operationAuthorization.getState();
  assert.equal(reprintAuthorization.kind, "awaiting-supervisor");
  if (reprintAuthorization.kind !== "awaiting-supervisor") {
    throw new Error("reprint authorization must be pending");
  }
  assert.equal(
    reprintAuthorization.permissionCode,
    "Permissions.PosTerminal.Receipt.PrintLast",
  );
  assert.equal(reprintAuthorization.action, "reprint-last-receipt");
  assert.equal(
    (
      await services.operationAuthorization.submitSupervisorBarcode(
        "supervisor",
      )
    ).outcome,
    "authorized",
  );
  assert.deepEqual(await reprintFirst, {
    state: "Printed",
    errorCode: null,
  });
  assert.deepEqual(await reprintDuplicate, {
    state: "Printed",
    errorCode: null,
  });
  assert.equal(printCalls, 1);
  assert.equal(
    settingsReads,
    readsBeforeReprint + 1,
    "单次最后小票重打只能读取一次持久设置",
  );
});

test("销售履约把 cashier lease 守卫传入硬件队列，失效后排队开箱不读取设置、不落任务也不发脉冲", async () => {
  let invalidate!: () => void;
  let releasePrint!: () => void;
  const printReleased = new Promise<void>((resolve) => {
    releasePrint = resolve;
  });
  let settingsReads = 0;
  let printCalls = 0;
  let drawerOpens = 0;
  const services = createTestComposition(
    databaseFor([], {
      lastOrder: lastCashOrder(),
      onFrozenSettingsRead() {
        settingsReads += 1;
      },
    }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.Receipt.PrintLast",
        "Permissions.PosTerminal.CashDrawer.Open",
      ],
      captureInvalidation(listener) {
        invalidate = listener;
      },
      onPrint() {
        printCalls += 1;
      },
      waitForPrint: () => printReleased,
      onDrawerOpen() {
        drawerOpens += 1;
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const readsBeforeReprint = settingsReads;

  const reprint = services.fulfilment.reprint.execute();
  while (printCalls === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  const drawer = services.fulfilment.openCashDrawer.execute();
  invalidate();
  releasePrint();

  const settled = await Promise.allSettled([reprint, drawer]);
  assert.deepEqual(
    settled.map((result) => result.status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(
    settled[0]?.status === "fulfilled"
      ? settled[0].value
      : null,
    { state: "Printed", errorCode: null },
  );
  assert.equal(printCalls, 1);
  assert.equal(drawerOpens, 0);
  assert.equal(
    settingsReads,
    readsBeforeReprint + 1,
    "排队开箱在取得 hardwareTail 后先复核 lease，不能读取设置或创建 Requested 事件",
  );
});

test("履约硬件与终态已成功后 lease 才失效，facade 保留真实结果且并发调用不创建第二动作", async () => {
  let invalidate!: () => void;
  let reprintJobs = 0;
  let drawerEvents = 0;
  let printCalls = 0;
  let drawerOpens = 0;
  const terminalOrder: ("reprint" | "drawer")[] = [];
  const services = createTestComposition(
    databaseFor([], {
      lastOrder: lastCashOrder(),
      onReprintPrepared() {
        reprintJobs += 1;
      },
      onManualDrawerCreated() {
        drawerEvents += 1;
      },
      onFulfilmentTerminalPersisted(kind) {
        terminalOrder.push(kind);
        invalidate();
      },
    }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.Receipt.PrintLast",
        "Permissions.PosTerminal.CashDrawer.Open",
      ],
      captureInvalidation(listener) {
        invalidate = listener;
      },
      onPrint() {
        printCalls += 1;
      },
      onDrawerOpen() {
        drawerOpens += 1;
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const reprint = services.fulfilment.reprint.execute();
  const duplicateReprint = services.fulfilment.reprint.execute();
  assert.strictEqual(duplicateReprint, reprint);
  assert.deepEqual(await reprint, {
    state: "Printed",
    errorCode: null,
  });
  assert.deepEqual(await duplicateReprint, {
    state: "Printed",
    errorCode: null,
  });
  assert.equal(reprintJobs, 1);
  assert.equal(printCalls, 1);

  await services.cashierSession.signIn("cashier");
  const drawer = services.fulfilment.openCashDrawer.execute();
  const duplicateDrawer =
    services.fulfilment.openCashDrawer.execute();
  assert.strictEqual(duplicateDrawer, drawer);
  assert.deepEqual(await drawer, {
    state: "Completed",
    errorCode: null,
  });
  assert.deepEqual(await duplicateDrawer, {
    state: "Completed",
    errorCode: null,
  });
  assert.equal(drawerEvents, 1);
  assert.equal(drawerOpens, 1);
  assert.deepEqual(terminalOrder, ["reprint", "drawer"]);
});

test("生产销售本地目录未命中且在线时使用可信门店做远程精确回退", async () => {
  const requests: HbposTransportRequest[] = [];
  const lookupCode = "930000000999";
  let markRemoteLookupStarted!: () => void;
  const remoteLookupStarted = new Promise<void>((resolve) => {
    markRemoteLookupStarted = resolve;
  });
  let releaseRemoteLookup!: () => void;
  const remoteLookupReleased = new Promise<void>((resolve) => {
    releaseRemoteLookup = resolve;
  });
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        // 登录后的后台促销刷新：立即应答空规则，不算远程精确回退，也不参与下面的竞态断言。
        return {
          status: 200,
          data: { success: true, data: remotePromotionsBody(false) } as T,
        };
      }
      requests.push(request);
      markRemoteLookupStarted();
      await remoteLookupReleased;
      return {
        status: 200,
        data: {
          success: true,
          data: {
            storeCode: "S001",
            lookupCode,
            lookupCodeNormalized: lookupCode,
            found: true,
            item: {
              storeCode: "S001",
              productCode: "P-REMOTE",
              referenceCode: "REF-REMOTE",
              displayName: "Remote tea",
              lookupCode,
              lookupCodeNormalized: lookupCode,
              itemNumber: "I-REMOTE",
              barcode: lookupCode,
              retailPrice: 2.5,
              priceSource: 1,
              priceSourceLabel: "Store retail",
              quantityFactor: 1,
              updatedAt: "2026-07-28T00:00:00.000Z",
              rowVersion: "remote-row-1",
              productImage: null,
              discountRate: null,
              isSpecialProduct: false,
            },
          },
        } as T,
      };
    },
  };
  const services = createTestComposition(databaseFor([]), {
    transport,
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.sales.createPresenter();

  presenter.setQuery(lookupCode);
  const addCompletion = presenter.addLookupCode();
  const firstCompletedPhase = await Promise.race([
    addCompletion.then(() => "local-cart" as const),
    remoteLookupStarted.then(() => "remote-lookup" as const),
  ]);
  if (firstCompletedPhase === "remote-lookup") {
    releaseRemoteLookup();
  }
  assert.equal(firstCompletedPhase, "local-cart");
  assert.equal(presenter.getState().query, "");
  assert.equal(presenter.getState().pendingLookupCount, 1);
  await remoteLookupStarted;

  assert.deepEqual(
    requests.map((request) => ({
      url: request.url,
      params: request.params,
    })),
    [
      {
        url: "/api/v1/catalog/sellable-items/lookup",
        params: { storeCode: "S001", lookupCode },
      },
    ],
  );
  const catalogWorkSettled = new Promise<void>((resolve) => {
    let unsubscribe: () => void = () => undefined;
    const finishIfSettled = () => {
      const state = presenter.getState();
      if (
        state.pendingLookupCount === 0 &&
        state.cart.lines.length > 0
      ) {
        unsubscribe();
        resolve();
      }
    };
    unsubscribe = presenter.subscribe(finishIfSettled);
    finishIfSettled();
  });
  releaseRemoteLookup();
  await catalogWorkSettled;
  const checkoutCart = presenter.getState().cart;
  assert.equal(
    checkoutCart.lines[0]?.productCode,
    "P-REMOTE",
  );
  assert.equal(
    checkoutCart.lines[0]?.unitPrice.cents,
    250,
  );
  assert.equal(
    (await services.catalog.findExact(lookupCode))?.productCode,
    "P-REMOTE",
  );
  presenter.destroy();
});

test("收银员登录从当前门店 active 目录装载完整促销快照并重算共享购物车", async () => {
  const loadedStores: string[] = [];
  const services = createTestComposition(
    databaseFor([], {
      activeCatalogPromotions: {
        snapshotId: "catalog-active-1",
        storeCode: "S001",
        promotions: [
          {
            promotionId: "PROMO-2-FOR-1.50",
            definitionJson: JSON.stringify({
              promotionId: "PROMO-2-FOR-1.50",
              name: "2 for 1.50",
              effectiveStart: "2026-07-27T00:00:00.000Z",
              effectiveEnd: "2026-07-29T00:00:00.000Z",
              isExclusive: false,
              priority: 10,
              applyQuantity: 2,
              fixedPrice: 1.5,
              maxApplicationsPerOrder: null,
              products: [{ productCode: "P-1", unitWeight: 1 }],
            }),
          },
        ],
      },
      onActivePromotionsLoad(storeCode) {
        loadedStores.push(storeCode);
      },
    }),
  );

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.sales.createPresenter();
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);

  assert.deepEqual(loadedStores, ["S001"]);
  assert.equal(presenter.getState().cart.actualAmount.cents, 150);
  assert.equal(presenter.getState().cart.discount.cents, 50);
  presenter.destroy();
});

test("终端启动门禁并发只执行一次，崩溃遗留 HoldClear 必须确认后才开放销售", async () => {
  let confirmations = 0;
  const scope = { storeCode: "S001", deviceCode: "IPAD-1" } as const;
  const fence: TerminalCartFence = {
    scope,
    kind: "HoldClear",
    holdId: "hold-clear-1",
    recallAttemptId: null,
    boundOrderGuid: null,
    createdAtIso: "2026-07-28T00:00:00.000Z",
  };
  const services = createTestComposition(
    databaseFor([], {
      heldOrderRecords: {
        async getTerminalFence() {
          return fence;
        },
        async confirmHoldCartCleared(input) {
          confirmations += 1;
          assert.deepEqual(input, { scope, holdId: fence.holdId });
          return true;
        },
      },
    }),
  );

  assert.throws(
    () => services.sales.createPresenter(),
    /not initialized/i,
  );
  await Promise.all([services.initialize(), services.initialize()]);
  assert.equal(confirmations, 1);
  await services.cashierSession.signIn("cashier");
  const presenter = services.sales.createPresenter();
  assert.equal(presenter.getState().cart.lines.length, 0);
  presenter.destroy();
});

test("分期生产服务使用独立支付账本和第二套 provider 上下文，blocking action 同时阻止安全重启", async () => {
  let boundVoucherContext = false;
  let hasBlockingAction = true;
  const installmentRequests: HbposTransportRequest[] = [];
  const database = databaseFor([]);
  Object.assign(database, {
    installmentSnapshots: () => ({
      async upsertForStore() {},
      async listForStore() {
        return [];
      },
    }),
    installmentActions: () => ({
      async loadBlocking() {
        return hasBlockingAction ? { actionId: "blocking-installment" } : null;
      },
      async loadLifecycleBlocking() {
        return null;
      },
      async hasParked() {
        return false;
      },
    }),
    installmentRefundVoucherPrintMaterial: () => ({
      async listApprovedRefundVouchers() {
        return [];
      },
    }),
    installmentPaymentPersistence: () => ({
      providerAttempts: {},
      voucherIntents: {},
      voucherProtectedTokens: {},
      voucherContextForAttempt: async () => {
        throw new Error("not called by this composition test");
      },
      voucherMaterials: {},
      refundProvenance: {},
    }),
  });
  const configuredAvailability = {
    getAvailability(provider: "square" | "linkly-cloud" | "voucher") {
      return {
        provider,
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
      };
    },
    listAvailability() {
      return [];
    },
  };
  const bootstrap = {
    providers: {
      ...configuredAvailability,
      get() {
        throw new Error("provider is outside this composition test");
      },
      listAvailableProviders() {
        return [];
      },
      getVoucherApprovedPurchaseReleasePort() {
        return {
          status: "unavailable" as const,
          reason: "PAYMENT_PROVIDER_UNKNOWN" as const,
        };
      },
    },
    configurationAvailability: configuredAvailability,
    bindVoucherContextProvider() {
      boundVoucherContext = true;
    },
    createLinklyOperator() {
      return null;
    },
  } as PaymentProviderRuntimeBootstrap;
  const services = createTestComposition(database, {
    cashierPermissions: [INSTALLMENTS_VIEW_PERMISSION],
    installmentBootstrap: bootstrap,
    transport: {
      async request<T>(request: HbposTransportRequest) {
        installmentRequests.push(request);
        return {
          status: 200,
          data: { success: true, data: { orders: [] } } as T,
        };
      },
    },
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");

  assert.equal(boundVoucherContext, true);
  assert.equal("createPresenter" in services.installments, true);
  const blockedSnapshot = await services.appUpdateSafety.getSnapshot();
  assert.equal(blockedSnapshot.hasUnresolvedPayment, true);
  // 更新提示与中心日志据此写明「卡在分期付款」，而不是笼统的「先完成交易」。
  assert.equal(
    blockedSnapshot.blockingDetails?.includes("installment-payment"),
    true,
  );

  hasBlockingAction = false;
  if (!("createPresenter" in services.installments)) {
    assert.fail("installment runtime should be available");
  }
  const presenter = services.installments.createPresenter();
  await presenter.setDateFilter({
    preset: "today",
    fromDate: null,
    toDate: null,
  });
  assert.deepEqual(installmentRequests.at(-1)?.params, {
    storeCode: "S001",
    createdFrom: "2026-07-27T14:00:00.000Z",
    createdTo: "2026-07-28T13:59:59.999Z",
    skip: 0,
    take: 51,
  });
  presenter.destroy();
});

test("分期生产组合以服务端 scoped Linkly DTO 冻结旧 pending 与 final attempt 的环境", async () => {
  for (const kind of ["pending", "final"] as const) {
    const uid = kind === "pending"
      ? "00112233445566778899aabbccddeeff"
      : "ffeeddccbbaa99887766554433221100";
    const sessionId = `legacy-${kind}-session`;
    const calls = { list: 0, find: 0, reconcile: 0, freeze: 0, financial: 0, acknowledgement: 0 };
    let frozen = false;
    const attempt = { attemptId: `legacy-${kind}`, provider: "linkly-cloud" };
    const provider = {
      provider: "linkly-cloud" as const,
      async submit(): Promise<never> {
        calls.financial += 1;
        return assert.fail("legacy discovery must not submit a financial operation");
      },
      async recover(): Promise<never> {
        calls.financial += 1;
        return assert.fail("legacy discovery must not recover a financial operation");
      },
      async cancel(): Promise<never> {
        calls.financial += 1;
        return assert.fail("legacy discovery must not cancel a financial operation");
      },
      async refund(): Promise<never> {
        calls.financial += 1;
        return assert.fail("legacy discovery must not refund a financial operation");
      },
      async acknowledge() {
        calls.acknowledgement += 1;
        return { acknowledged: true };
      },
      async listUnacknowledgedSessions() {
        calls.list += 1;
        return [{ sessionId, environment: "production", idempotencyKey: uid }];
      },
      async reconcileLegacy() {
        // 回归真实 provider 实例绑定；脱离实例调用会在此失去 this。
        assert.equal(this, provider);
        calls.reconcile += 1;
        return { environment: "production" };
      },
      async recoverWithControl() {
        calls.financial += 1;
        return assert.fail("legacy discovery must not use controlled financial recovery");
      },
    };
    const database = databaseFor([]);
    Object.assign(database, {
      installmentSnapshots: () => ({ async upsertForStore() {}, async listForStore() { return []; } }),
      installmentActions: () => ({
        async loadBlocking() {
          return kind === "pending" && frozen ? { actionId: "pending-recovery" } : null;
        },
        async loadLifecycleBlocking() { return null; },
        async loadProviderAcknowledgementPending() {
          return kind === "final" && frozen ? { actionId: "final-ack" } : null;
        },
      }),
      installmentRefundVoucherPrintMaterial: () => ({
        async listApprovedRefundVouchers() {
          return [];
        },
      }),
      installmentPaymentPersistence: () => ({
        providerAttempts: {
          async findLegacyLinklyAttemptForSession(scope: unknown, foundSession: string, foundUid: string) {
            calls.find += 1;
            assert.deepEqual(scope, { storeCode: "S001", deviceCode: "IPAD-1", appVersion: "0.1.0-test", instanceId: "test-instance" });
            return foundSession === sessionId && foundUid === uid ? attempt : null;
          },
          async verifyProviderEnvironment(foundAttempt: unknown, environment: string) {
            assert.equal(foundAttempt, attempt);
            assert.equal(environment, "production");
            calls.freeze += 1;
            frozen = true;
            return attempt;
          },
        },
        voucherIntents: {}, voucherProtectedTokens: {},
        voucherContextForAttempt: async () => { throw new Error("not called"); },
        voucherMaterials: {}, refundProvenance: {},
      }),
    });
    const availability = {
      getAvailability(providerName: "square" | "linkly-cloud" | "voucher") {
        return { provider: providerName, available: providerName === "linkly-cloud", blocker: null };
      },
      listAvailability() { return []; },
    };
    const bootstrap = {
      providers: {
        ...availability,
        get(providerName: string) { if (providerName === "linkly-cloud") return provider; throw new Error("unexpected provider"); },
        listAvailableProviders() { return ["linkly-cloud"]; },
        getVoucherApprovedPurchaseReleasePort() { return { status: "unavailable", reason: "PAYMENT_PROVIDER_UNKNOWN" as const }; },
      },
      configurationAvailability: availability,
      bindVoucherContextProvider() {},
      createLinklyOperator() { return null; },
    } as PaymentProviderRuntimeBootstrap;
    const services = createTestComposition(database, { cashierPermissions: [INSTALLMENTS_VIEW_PERMISSION], installmentBootstrap: bootstrap });
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    assert.equal((await services.appUpdateSafety.getSnapshot()).hasUnresolvedPayment, true, kind);
    assert.deepEqual(calls, { list: 1, find: 1, reconcile: 1, freeze: 1, financial: 0, acknowledgement: 0 }, kind);
  }
});

test("分期生产组合注入现金原子 finalizer 并在渲染前上报四阶段指标", async () => {
  const installmentGuid = "10000000-0000-4000-8000-000000000001";
  let persistedAction: PersistedInstallmentAction | null = null;
  let providerPlan: InstallmentProviderAttemptPlan | null = null;
  let snapshotUpsertCalls = 0;
  let atomicFinalizerCalls = 0;
  let preparedOperationGuid = "";
  let preparedPaymentGuid = "";
  let preparedAttemptId = "";
  const performanceEvents: InstallmentPerformanceEvent[] = [];
  const installmentUrls: string[] = [];
  const durableSteps: string[] = [];

  const snapshotRepository = {
    async upsertForStore() {
      snapshotUpsertCalls += 1;
    },
    async listForStore() {
      return [];
    },
  } as unknown as SqliteInstallmentSnapshotRepository;
  const actionStore: InstallmentActionStorePort = {
    async loadBlocking() {
      durableSteps.push("load-blocking");
      return persistedAction;
    },
    async createIfNone(candidate) {
      durableSteps.push("create-action");
      if (persistedAction) {
        return { created: false, action: persistedAction };
      }
      persistedAction = candidate;
      return { created: true, action: candidate };
    },
    async loadLifecycleBlocking() {
      durableSteps.push("load-lifecycle-blocking");
      return null;
    },
    async createLifecycleIfNone() {
      throw new Error("lifecycle action is outside this test");
    },
    async completeLifecycle() {
      throw new Error("lifecycle action is outside this test");
    },
    async finalizeCreatedFailure() {
      persistedAction = null;
    },
    async transition(input) {
      const current = persistedAction;
      if (
        !current ||
        current.action.actionId !== input.actionId ||
        current.state !== input.expectedState
      ) {
        throw new Error("unexpected installment action transition");
      }
      persistedAction = Object.freeze({
        ...current,
        state: input.nextState,
      });
      return persistedAction;
    },
    async decline() {
      persistedAction = null;
    },
    async complete() {
      throw new Error("cash repayment must use the atomic finalizer");
    },
    async completeCommittedRepaymentWithSnapshot(input, repository) {
      assert.strictEqual(repository, snapshotRepository);
      assert.equal(persistedAction?.state, input.expectedState);
      assert.equal(
        persistedAction?.action.installmentGuid,
        input.snapshot.installmentGuid,
      );
      atomicFinalizerCalls += 1;
      persistedAction = null;
    },
  };
  const providerAttempts: InstallmentProviderAttemptStorePort = {
    async loadAction(actionId) {
      return persistedAction?.action.actionId === actionId
        ? persistedAction
        : null;
    },
    async loadPlan(actionId) {
      return providerPlan?.actionId === actionId ? providerPlan : null;
    },
    async bindPlanOrGet(candidate) {
      providerPlan ??= candidate;
      return providerPlan;
    },
    async compareAndUpdateAttempt() {
      throw new Error("cash repayment has no card attempt");
    },
    async loadApprovedMaterial() {
      return null;
    },
    async approveCashSettlements(actionId) {
      if (!providerPlan || providerPlan.actionId !== actionId) {
        throw new Error("cash settlement plan was not prepared");
      }
      providerPlan = Object.freeze({
        ...providerPlan,
        cashSettlements: Object.freeze(
          providerPlan.cashSettlements.map((settlement) =>
            Object.freeze({ ...settlement, state: "Approved" as const }),
          ),
        ),
      });
      return providerPlan.cashSettlements;
    },
  };
  const database = databaseFor([]);
  Object.assign(database, {
    installmentSnapshots: () => snapshotRepository,
    installmentActions: () => actionStore,
    installmentRefundVoucherPrintMaterial: () => ({
      async listApprovedRefundVouchers() {
        return [];
      },
    }),
    installmentPaymentPersistence: () => ({
      providerAttempts,
      voucherIntents: { async stage() {} },
      voucherProtectedTokens: {},
      voucherContextForAttempt: async () => {
        throw new Error("voucher context is outside this test");
      },
      voucherMaterials: {
        async prepare() {
          throw new Error("voucher material is outside this test");
        },
        async resolveApproved() {
          throw new Error("voucher material is outside this test");
        },
      },
      refundProvenance: {},
    }),
  });
  const configuredAvailability = {
    getAvailability(provider: "square" | "linkly-cloud" | "voucher") {
      return {
        provider,
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
      };
    },
    listAvailability() {
      return [];
    },
  };
  const bootstrap = {
    providers: {
      ...configuredAvailability,
      get() {
        throw new Error("cash repayment has no remote provider");
      },
      listAvailableProviders() {
        return [];
      },
      getVoucherApprovedPurchaseReleasePort() {
        return {
          status: "unavailable" as const,
          reason: "PAYMENT_PROVIDER_UNKNOWN" as const,
        };
      },
    },
    configurationAvailability: configuredAvailability,
    bindVoucherContextProvider() {},
    createLinklyOperator() {
      return null;
    },
  } as PaymentProviderRuntimeBootstrap;
  const initialDetails = installmentDetailsPayload({
    installmentGuid,
    paidAmount: 20,
    balanceAmount: 80,
    payments: [],
  });
  const services = createTestComposition(database, {
    cashierPermissions: [
      INSTALLMENTS_VIEW_PERMISSION,
      INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
      PAYMENT_PERMISSION.view,
      PAYMENT_PERMISSION.confirm,
      PAYMENT_PERMISSION.takeCash,
    ],
    installmentBootstrap: bootstrap,
    installmentPerformanceRecorder: {
      record(event) {
        performanceEvents.push(event);
      },
    },
    createId: uuidSequence(),
    sha256Hex: async (material) =>
      createHash("sha256").update(material, "utf8").digest("hex"),
    transport: {
      async request<T>(request: HbposTransportRequest) {
        installmentUrls.push(request.url);
        if (request.url === "/api/v1/installments/capabilities") {
          return {
            status: 200,
            data: {
              success: true,
              data: {
                repaymentClaimsSupported: true,
                repaymentClaimsRequired: true,
                repaymentClaimPrepareProviderV1: true,
                cardRepaymentSupported: false,
                crossDeviceRepaymentEnabled: false,
                crossDeviceCancelRefundEnabled: false,
                crossDeviceVoidEnabled: false,
                crossDevicePickupEnabled: false,
                preparedClaimTtlSeconds: 300,
                cancelClaimsSupported: true,
                cancelClaimsRequired: true,
                cancelPreparedClaimTtlSeconds: 300,
              },
            } as T,
          };
        }
        if (request.url === `/api/v1/installments/${installmentGuid}`) {
          return {
            status: 200,
            data: { success: true, data: initialDetails } as T,
          };
        }
        if (request.url.endsWith("/prepare-provider")) {
          const payload = request.data as Readonly<Record<string, unknown>>;
          preparedOperationGuid =
            request.url.split("/repayment-claims/")[1]?.split("/")[0] ?? "";
          preparedPaymentGuid = String(payload.paymentGuid ?? "");
          preparedAttemptId = String(payload.providerAttemptId ?? "");
          return {
            status: 200,
            data: {
              success: true,
              data: repaymentClaimPayload({
                installmentGuid,
                operationGuid: preparedOperationGuid,
                paymentGuid: preparedPaymentGuid,
                providerAttemptId: preparedAttemptId,
                status: 2,
                commit: null,
              }),
            } as T,
          };
        }
        if (request.url.endsWith("/commit")) {
          const committedDetails = installmentDetailsPayload({
            installmentGuid,
            paidAmount: 30,
            balanceAmount: 70,
            payments: [installmentPaymentPayload(preparedPaymentGuid)],
          });
          return {
            status: 200,
            data: {
              success: true,
              data: repaymentClaimPayload({
                installmentGuid,
                operationGuid: preparedOperationGuid,
                paymentGuid: preparedPaymentGuid,
                providerAttemptId: preparedAttemptId,
                status: 3,
                commit: {
                  details: committedDetails,
                  alreadyRecorded: false,
                },
              }),
            } as T,
          };
        }
        throw new Error(`Unexpected installment URL: ${request.url}`);
      },
    },
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (!("createCheckoutPresenter" in services.installments)) {
    assert.fail("installment runtime should be available");
  }
  const presenter = services.installments.createCheckoutPresenter(
    installmentRepaymentPaymentEntry(installmentGuid),
  );
  assert.equal(await presenter.initialize(), true);
  assert.equal(presenter.selectMethod("cash"), true);
  presenter.setAmountText("10.00");
  assert.equal(
    await presenter.submitSelected(),
    true,
    JSON.stringify({
      state: presenter.getState(),
      installmentUrls,
      durableSteps,
    }),
  );
  assert.equal(await presenter.confirm(), true);

  assert.equal(atomicFinalizerCalls, 1);
  assert.equal(snapshotUpsertCalls, 0);
  assert.deepEqual(
    performanceEvents.map((event) => event.name),
    [
      "prepare",
      "cash-durable",
      "commit",
      "local-finalize",
    ],
  );
  assert.equal(
    performanceEvents.some((event) => event.name === "presenter-success"),
    false,
  );
  assert.equal(
    performanceEvents.every((event) =>
      event.operationHash.startsWith("sha256:")),
    true,
  );
  presenter.destroy();
});

test("RecallActive 启动只建立隐藏门禁，登录后仍需双权限 recover 才恢复并成交", async () => {
  const durableCommits: DurableCashOrderCommit[] = [];
  let recallLoads = 0;
  const pricingCart = new PricingCart();
  pricingCart.addItem({
    lineId: "recalled-line-1",
    productCode: "P-1",
    itemNumber: "I-1",
    lookupCode: "930000000001",
    displayName: "Milk",
    unitPrice: { currency: "AUD", cents: 100 },
    syncProvenance: { referenceCode: null, priceSource: 0 },
  });
  const scope = { storeCode: "S001", deviceCode: "IPAD-1" } as const;
  const binding = {
    kind: "recalled" as const,
    scope,
    holdId: "hold-recalled-1",
    recallAttemptId: "recall-attempt-1",
  };
  const fence: TerminalCartFence = {
    scope,
    kind: "RecallActive",
    holdId: binding.holdId,
    recallAttemptId: binding.recallAttemptId,
    boundOrderGuid: null,
    createdAtIso: "2026-07-28T00:00:00.000Z",
  };
  const heldAtIso = "2026-07-27T23:00:00.000Z";
  const services = createTestComposition(
    databaseFor(durableCommits, {
      heldOrderRecords: {
        async getTerminalFence() {
          return fence;
        },
        async loadRecallForFence(input) {
          recallLoads += 1;
          assert.deepEqual(input, binding);
          return {
            hold: {
              holdId: binding.holdId,
              localSequence: 7,
              scope,
              heldBy: { cashierId: "cashier-1", cashierName: "Cashier" },
              status: "Recalling",
              itemCount: 1,
              subtotalCents: 100,
              discountCents: 0,
              actualAmountCents: 100,
              heldAtIso,
              recallingAtIso: "2026-07-28T00:00:00.000Z",
            },
            recallAttemptId: binding.recallAttemptId,
            payload: {
              version: 1,
              pricingState: pricingCart.stateSnapshot(),
            },
          };
        },
      },
    }),
    {
      cashierPermissions: [
        RECALL_LIST_PERMISSION,
        RECALL_RESTORE_PERMISSION,
        PAYMENT_PERMISSION.view,
        PAYMENT_PERMISSION.takeCash,
        PAYMENT_PERMISSION.confirm,
      ],
      supervisorPermissions: [],
    },
  );
  await services.initialize();
  assert.equal(recallLoads, 0, "启动阶段不得读取或暴露上一位收银员的挂单内容");
  await services.cashierSession.signIn("cashier");

  const presenter = services.sales.createPresenter();
  assert.equal(presenter.getState().cart.lines.length, 0);
  presenter.setQuery("930000000001");
  assert.equal(
    await presenter.addLookupCode(),
    false,
    "隐藏恢复门禁解除前普通编辑必须 fail-closed",
  );

  const heldPresenter = services.heldOrders.createPresenter();
  assert.deepEqual(await heldPresenter.recover(binding.holdId), {
    ok: true,
    code: "recovered",
    holdId: binding.holdId,
  });
  assert.equal(recallLoads, 1);
  assert.equal(presenter.getState().cart.lines[0]?.lineId, "recalled-line-1");
  assert.equal(await presenter.openCash(), true);
  presenter.setExactCash();
  assert.equal(await presenter.submitCash(), true);

  assert.equal(durableCommits.length, 1);
  assert.deepEqual(durableCommits[0]?.terminalContext, binding);
  assert.deepEqual(
    durableCommits[0]?.recalledHoldCompletion?.binding,
    binding,
  );
  assert.equal(presenter.getState().cart.lines.length, 0);
  heldPresenter.destroy();
  presenter.destroy();
});

test("RecallActive 已随异常付款移交恢复中心：启动不锁购物车，普通销售照常收现金", async () => {
  const durableCommits: DurableCashOrderCommit[] = [];
  const asked: unknown[] = [];
  const scope = { storeCode: "S001", deviceCode: "IPAD-1" } as const;
  const services = createTestComposition(
    databaseFor(durableCommits, {
      heldOrderRecords: {
        async getTerminalFence() {
          return {
            scope,
            kind: "RecallActive",
            holdId: "hold-parked-1",
            recallAttemptId: "recall-parked-1",
            boundOrderGuid: null,
            createdAtIso: "2026-07-28T00:00:00.000Z",
          };
        },
        async isRecallParkedForRecovery(binding) {
          asked.push(binding);
          return true;
        },
      },
    }),
    {
      cashierPermissions: [
        PAYMENT_PERMISSION.view,
        PAYMENT_PERMISSION.takeCash,
        PAYMENT_PERMISSION.confirm,
      ],
      supervisorPermissions: [],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const presenter = services.sales.createPresenter();
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  assert.equal(await presenter.openCash(), true);
  presenter.setExactCash();
  assert.equal(await presenter.submitCash(), true);

  assert.deepEqual(asked[0], {
    kind: "recalled",
    scope,
    holdId: "hold-parked-1",
    recallAttemptId: "recall-parked-1",
  });
  assert.equal(durableCommits.length, 1);
  assert.equal(durableCommits[0]?.recalledHoldCompletion ?? null, null);
  presenter.destroy();
});

test("本地挂单取回后从销售页清空会释放 legacy fence，不误走不存在的共享 claim", async () => {
  let releaseCalls = 0;
  const pricingCart = new PricingCart();
  pricingCart.addItem({
    lineId: "legacy-recalled-line-1",
    productCode: "P-1",
    itemNumber: "I-1",
    lookupCode: "930000000001",
    displayName: "Milk",
    unitPrice: { currency: "AUD", cents: 100 },
    syncProvenance: { referenceCode: null, priceSource: 0 },
  });
  const scope = { storeCode: "S001", deviceCode: "IPAD-1" } as const;
  const binding = {
    kind: "recalled" as const,
    scope,
    holdId: "legacy-hold-1",
    recallAttemptId: "legacy-recall-attempt-1",
  };
  let fence: TerminalCartFence | null = {
    scope,
    kind: "RecallActive",
    holdId: binding.holdId,
    recallAttemptId: binding.recallAttemptId,
    boundOrderGuid: null,
    createdAtIso: "2026-07-28T00:00:00.000Z",
  };
  const services = createTestComposition(
    databaseFor([], {
      heldOrderRecords: {
        async getTerminalFence() {
          return fence;
        },
        async loadRecallForFence(input) {
          assert.deepEqual(input, binding);
          return {
            hold: {
              holdId: binding.holdId,
              localSequence: 8,
              scope,
              heldBy: { cashierId: "cashier-1", cashierName: "Cashier" },
              status: "Recalling",
              itemCount: 1,
              subtotalCents: 100,
              discountCents: 0,
              actualAmountCents: 100,
              heldAtIso: "2026-07-27T23:00:00.000Z",
              recallingAtIso: "2026-07-28T00:00:00.000Z",
            },
            recallAttemptId: binding.recallAttemptId,
            payload: {
              version: 1,
              pricingState: pricingCart.stateSnapshot(),
            },
          };
        },
        async releaseRecallAfterCartCleared(input) {
          releaseCalls += 1;
          assert.deepEqual(input.binding, binding);
          fence = null;
          return true;
        },
      },
    }),
    {
      cashierPermissions: [
        SALES_PERMISSIONS.clearCart,
        RECALL_LIST_PERMISSION,
        RECALL_RESTORE_PERMISSION,
      ],
      supervisorPermissions: [],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const presenter = services.sales.createPresenter();
  const heldPresenter = services.heldOrders.createPresenter();
  assert.deepEqual(await heldPresenter.recover(binding.holdId), {
    ok: true,
    code: "recovered",
    holdId: binding.holdId,
  });
  assert.equal(presenter.getState().cart.lines.length, 1);

  assert.equal(await presenter.clearCart(), true);
  assert.equal(releaseCalls, 1);
  assert.equal(fence, null);
  assert.equal(presenter.getState().cart.lines.length, 0);
  assert.equal(presenter.getState().errorCode, null);

  heldPresenter.destroy();
  presenter.destroy();
  await services.shutdownBackgroundWork();
});

test("销售挂单使用全局主管授权且只执行一次，会话失效取消待授权动作", async () => {
  let fence: TerminalCartFence | null = null;
  let holdCalls = 0;
  const invalidationCapture: { listener?: () => void } = {};
  const scope = { storeCode: "S001", deviceCode: "IPAD-1" } as const;
  const services = createTestComposition(
    databaseFor([], {
      heldOrderRecords: {
        async getTerminalFence() {
          return fence;
        },
        async hold(command) {
          holdCalls += 1;
          fence = {
            scope,
            kind: "HoldClear",
            holdId: command.holdId,
            recallAttemptId: null,
            boundOrderGuid: null,
            createdAtIso: command.heldAtIso,
          };
          return {
            holdId: command.holdId,
            localSequence: holdCalls,
            scope,
            heldBy: command.heldBy,
            status: "Pending",
            itemCount: command.payload.pricingState.lines.length,
            subtotalCents: 100,
            discountCents: 0,
            actualAmountCents: 100,
            heldAtIso: command.heldAtIso,
            recallingAtIso: null,
          };
        },
        async confirmHoldCartCleared(input) {
          if (
            fence?.kind !== "HoldClear" ||
            fence.holdId !== input.holdId ||
            input.scope.storeCode !== scope.storeCode ||
            input.scope.deviceCode !== scope.deviceCode
          ) {
            return false;
          }
          fence = null;
          return true;
        },
      },
    }),
    {
      supervisorPermissions: [HOLD_ORDER_PERMISSION],
      captureInvalidation(listener) {
        invalidationCapture.listener = listener;
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.sales.createPresenter();
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);

  const pending = presenter.holdCart();
  await Promise.resolve();
  assert.equal(services.operationAuthorization.status, "available");
  if (services.operationAuthorization.status !== "available") {
    throw new Error("operation authorization must be available");
  }
  const authorizationState = services.operationAuthorization.getState();
  assert.equal(authorizationState.kind, "awaiting-supervisor");
  if (authorizationState.kind !== "awaiting-supervisor") {
    throw new Error("supervisor authorization must be pending");
  }
  assert.ok(authorizationState.actionId);
  assert.equal(authorizationState.permissionCode, HOLD_ORDER_PERMISSION);
  assert.equal(authorizationState.screen, "held-orders");
  assert.equal(authorizationState.action, "hold");
  assert.equal(authorizationState.verifying, false);
  const firstScan =
    services.operationAuthorization.submitSupervisorBarcode("supervisor");
  const duplicateScan =
    services.operationAuthorization.submitSupervisorBarcode("supervisor");
  assert.equal((await duplicateScan).outcome, "duplicate-ignored");
  assert.equal((await firstScan).outcome, "authorized");
  assert.equal(await pending, true);
  assert.equal(holdCalls, 1);
  assert.equal(presenter.getState().cart.lines.length, 0);

  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  const cancelled = presenter.holdCart();
  await Promise.resolve();
  const invalidateSession = invalidationCapture.listener;
  if (typeof invalidateSession !== "function") {
    throw new Error("session invalidation listener was not captured");
  }
  invalidateSession();
  assert.equal(await cancelled, false);
  assert.equal(holdCalls, 1);
  assert.equal(presenter.getState().cart.lines.length, 1);
  presenter.destroy();
});

test("共享挂单运行时在可信收银员下可创建协调器，API 走生产 transport", async () => {
  const calls: string[] = [];
  const claimsMineUrl =
    "/api/v1/held-orders/claims/mine?supportedPayloadVersions=1&supportedPayloadVersions=2";
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      calls.push(request.url);
      return {
        status: 200,
        data: {
          success: true,
          data: [],
        } as unknown as T,
      };
    },
  };
  const services = createTestComposition(databaseFor([]), {
    forwardSharedHeldOrderClaimsMine: true,
    transport,
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  assert.equal(
    calls.filter((url) => url === claimsMineUrl).length,
    1,
  );
  assert.equal(typeof services.sharedHeldOrders.api.getCapabilities, "function");
  assert.deepEqual(await services.sharedHeldOrders.listLocalShareState(), []);
  const coordinator = services.sharedHeldOrders.createCoordinator();
  const reconcile = await coordinator.reconcileClaims();
  assert.deepEqual(reconcile.restoredClaimIds, []);
  assert.deepEqual(reconcile.mismatches, []);
  assert.ok(calls.includes(claimsMineUrl));
  await services.shutdownBackgroundWork();
});

test("共享请求写入意图后立即唤醒一次发布循环", async () => {
  let publicationRuns = 0;
  const database = databaseFor([]);
  const baseQueue = database.sharedHeldOrderPublicationQueue();
  Object.assign(database, {
    sharedHeldOrderPublicationQueue: () => ({
      ...baseQueue,
      async requestShare() {
        return "requested" as const;
      },
      async listNeedsEvaluation() {
        publicationRuns += 1;
        return [];
      },
    }),
  });
  const services = createTestComposition(database);
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  // 登录自动唤醒可能仍在本测试断言前飞行；先让它完成，再验证点击产生新一轮。
  await new Promise((resolve) => setImmediate(resolve));
  const before = publicationRuns;

  await assert.doesNotReject(async () => {
    assert.equal(
      await services.sharedHeldOrders.requestShare("hold-1"),
      "requested",
    );
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(publicationRuns > before);
  await services.shutdownBackgroundWork();
});

test("取消共享挂单先暂停发布并等待在途轮次，确认服务端终态后才恢复周期", async () => {
  const publicationEntered = deferred<void>();
  const releasePublication = deferred<void>();
  let publicationRuns = 0;
  let scheduled = 0;
  let cancelled = 0;
  let cancelRequests = 0;
  const database = databaseFor([]);
  const baseQueue = database.sharedHeldOrderPublicationQueue();
  Object.assign(database, {
    sharedHeldOrderPublicationQueue: () => ({
      ...baseQueue,
      async listNeedsEvaluation() {
        publicationRuns += 1;
        if (publicationRuns === 1) {
          publicationEntered.resolve();
          await releasePublication.promise;
        }
        return [];
      },
    }),
  });
  const services = createTestComposition(database, {
    transport: {
      async request<T>(request: HbposTransportRequest) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, "/api/v1/held-orders/hold-1/cancel");
        cancelRequests += 1;
        return {
          status: 200,
          data: {
            success: true,
            data: {
              holdGuid: "hold-1",
              status: 4,
              revision: 8,
              updatedAtUtc: "2026-07-28T00:00:00.000Z",
              alreadyCancelled: false,
            },
          } as T,
        };
      },
    },
    sharedHeldOrderPublicationScheduler: {
      every(_intervalMs, _task) {
        scheduled += 1;
        return () => {
          cancelled += 1;
        };
      },
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  await publicationEntered.promise;

  const cancel = services.sharedHeldOrders
    .createCoordinator()
    .cancelOwnedHold("hold-1");
  await Promise.resolve();
  assert.equal(cancelled, 1);
  assert.equal(cancelRequests, 0, "必须先等待已经开始的发布退出");

  releasePublication.resolve();
  await cancel;
  assert.equal(cancelRequests, 1);
  assert.equal(scheduled, 2, "服务端取消成功且 cashier 仍可信时恢复发布周期");
  await services.shutdownBackgroundWork();
});

test("本机共享挂单取回先等待在途发布退出，再建立 OfflineOrigin claim", async () => {
  const publicationEntered = deferred<void>();
  const releasePublication = deferred<void>();
  let publicationRuns = 0;
  let scheduled = 0;
  let cancelled = 0;
  let localRecallStarted = false;
  const database = databaseFor([]);
  const baseQueue = database.sharedHeldOrderPublicationQueue();
  Object.assign(database, {
    sharedHeldOrderPublicationQueue: () => ({
      ...baseQueue,
      async listNeedsEvaluation() {
        publicationRuns += 1;
        if (publicationRuns === 1) {
          publicationEntered.resolve();
          await releasePublication.promise;
        }
        return [];
      },
    }),
    sharedHeldOrderLocalPublication: () => ({
      async loadEligible() {
        localRecallStarted = true;
        return { eligible: false as const, reason: "not-found" as const };
      },
      async loadDeletePending() {
        return null;
      },
    }),
  });
  const services = createTestComposition(database, {
    sharedHeldOrderPublicationScheduler: {
      every() {
        scheduled += 1;
        return () => {
          cancelled += 1;
        };
      },
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  await publicationEntered.promise;

  const recall = services.sharedHeldOrders
    .createCoordinator()
    .recallLocalPublication("hold-1");
  await Promise.resolve();
  assert.equal(cancelled, 1);
  assert.equal(localRecallStarted, false, "必须先等待已经开始的发布退出");

  releasePublication.resolve();
  await assert.rejects(recall);
  assert.equal(localRecallStarted, true);
  assert.equal(scheduled, 2, "本机取回结束且 cashier 仍可信时恢复发布周期");
  await services.shutdownBackgroundWork();
});

test("取消等待期间 cashier 会话失效时不调用服务端，也不复活发布周期", async () => {
  const publicationEntered = deferred<void>();
  const releasePublication = deferred<void>();
  let invalidate!: () => void;
  let scheduled = 0;
  let cancelRequests = 0;
  const database = databaseFor([]);
  const baseQueue = database.sharedHeldOrderPublicationQueue();
  Object.assign(database, {
    sharedHeldOrderPublicationQueue: () => ({
      ...baseQueue,
      async listNeedsEvaluation() {
        publicationEntered.resolve();
        await releasePublication.promise;
        return [];
      },
    }),
  });
  const services = createTestComposition(database, {
    captureInvalidation(listener) {
      invalidate = listener;
    },
    transport: {
      async request(request: HbposTransportRequest) {
        // 登录后的后台促销刷新发生在会话失效之前，不是「取消」请求，不计数（让它安静失败即可）。
        if (request.url !== BACKGROUND_PROMOTIONS_URL) cancelRequests += 1;
        throw new Error("cancel must not be called after cashier invalidation");
      },
    },
    sharedHeldOrderPublicationScheduler: {
      every() {
        scheduled += 1;
        return () => undefined;
      },
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  await publicationEntered.promise;

  const cancellation = services.sharedHeldOrders
    .createCoordinator()
    .cancelOwnedHold("hold-1");
  await Promise.resolve();
  invalidate();
  releasePublication.resolve();

  await assert.rejects(cancellation);
  assert.equal(cancelRequests, 0);
  assert.equal(scheduled, 1, "失效的 cashier lease 不能恢复发布循环");
  await services.shutdownBackgroundWork();
});

test("取消返回 NOT_FOUND 时用删除中冻结快照建立服务端终态后重试取消", async () => {
  const cart = normalizeSharedSaleCartV1({
    version: 1,
    pricingState: {
      revision: 4,
      mode: "sale",
      asOfIso: "2026-07-28T00:00:00.000Z",
      promotions: [],
      lines: [
        {
          lineId: "line-1",
          productCode: "P-1",
          itemNumber: "I-1",
          lookupCode: "930000000001",
          displayName: "Milk",
          quantity: 1,
          unitPriceCents: 100,
          basePriceSource: "catalog",
          syncProvenance: { referenceCode: null, priceSource: 0 },
          kind: "sale",
          returnSourceKey: null,
          originalOrderGuid: null,
          originalOrderDetailGuid: null,
          discountState: { mode: "none" },
        },
      ],
    },
  });
  const database = databaseFor([]);
  Object.assign(database, {
    sharedHeldOrderLocalPublication: () => ({
      async loadEligible() {
        return { eligible: false as const, reason: "not-shareable" as const };
      },
      async loadDeletePending(holdGuid: string) {
        return holdGuid === "hold-1" ? cart : null;
      },
    }),
  });
  let cancelRequests = 0;
  let publishRequests = 0;
  const services = createTestComposition(database, {
    transport: {
      async request<T>(request: HbposTransportRequest) {
        if (request.url === "/api/v1/held-orders/hold-1/cancel") {
          cancelRequests += 1;
          if (cancelRequests === 1) {
            throw new HbposApiError("not found", {
              kind: "http",
              status: 404,
              code: "SHARED_HELD_ORDER_NOT_FOUND",
            });
          }
          return {
            status: 200,
            data: {
              success: true,
              data: {
                holdGuid: "hold-1",
                status: 4,
                revision: 2,
                updatedAtUtc: "2026-07-28T00:00:00.000Z",
                alreadyCancelled: false,
              },
            } as T,
          };
        }
        if (request.url === "/api/v1/held-orders") {
          publishRequests += 1;
          assert.equal(request.method, "POST");
          assert.equal(
            (request.data as { idempotencyKey?: string }).idempotencyKey,
            "hold-1",
          );
          return {
            status: 200,
            data: {
              success: true,
              data: {
                holdGuid: "hold-1",
                status: 1,
                revision: 1,
                createdAtUtc: "2026-07-28T00:00:00.000Z",
                alreadyExists: false,
              },
            } as T,
          };
        }
        throw new Error(`unexpected request: ${request.url}`);
      },
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  await services.sharedHeldOrders.createCoordinator().cancelOwnedHold("hold-1");

  assert.equal(publishRequests, 1);
  assert.equal(cancelRequests, 2);
  await services.shutdownBackgroundWork();
});

test("取消返回 NOT_FOUND 且没有删除中冻结快照时保持 fail-closed", async () => {
  for (const testCase of [
    { code: undefined },
    { code: "SHARED_HELD_ORDER_NOT_FOUND" },
  ] as const) {
    const services = createTestComposition(databaseFor([]), {
      transport: {
        async request() {
          throw new HbposApiError("not found", {
            kind: "http",
            status: 404,
            ...(testCase.code ? { code: testCase.code } : {}),
          });
        },
      },
    });
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    const cancellation = services.sharedHeldOrders
      .createCoordinator()
      .cancelOwnedHold("hold-1");

    await assert.rejects(cancellation);
    await services.shutdownBackgroundWork();
  }
});

test("同步历史 presenter 只使用可信收银员 lease，会话失效后拒绝读取、导出和补传", async () => {
  let restoreCalls = 0;
  const invalidationCapture: { listener?: () => void } = {};
  const order = pendingSyncHistoryOrder();
  const services = createTestComposition(
    databaseFor([], {
      syncHistoryOrders: [order],
      onSyncHistoryRestore() {
        restoreCalls += 1;
      },
    }),
    {
      cashierPermissions: [
        SYNC_HISTORY_EXPORT_PERMISSION,
        SYNC_HISTORY_MANUAL_SYNC_PERMISSION,
        SYNC_HISTORY_VIEW_PERMISSION,
      ],
      captureInvalidation(listener) {
        invalidationCapture.listener = listener;
      },
    },
  );
  await services.initialize();
  assert.throws(
    () => services.syncHistory.createPresenter([]),
    /CURRENT_CASHIER_REQUIRED/,
  );

  const cashier = await services.cashierSession.signIn("cashier");
  const presenter = services.syncHistory.createPresenter(
    cashier.permissions,
  );
  await presenter.refresh();
  assert.equal(presenter.getState().rows.length, 1);
  presenter.setSelected(order.orderGuid, true);

  const invalidate = invalidationCapture.listener;
  if (!invalidate) throw new Error("session invalidation listener was not captured");
  invalidate();

  assert.deepEqual(await presenter.requestRetransmitSelected(), {
    kind: "failed",
    requestedCount: 0,
    skippedCount: 0,
    reauthenticationRequiredCount: 0,
    supervisorRequiredCount: 0,
    errorCode: "retransmit-failed",
  });
  assert.equal(restoreCalls, 0, "失效后的旧 presenter 不得恢复 outbox");
  await assert.rejects(
    () => presenter.createSupportExport(),
    /CURRENT_CASHIER_REQUIRED/,
  );
  await presenter.refresh();
  assert.equal(presenter.getState().kind, "failed");
  presenter.destroy();
});

test("同店跨终端非现金远程历史重打会重新读取后端详情并进入耐久打印状态机", async () => {
  const orderGuid = "10000000-0000-4000-8000-000000000001";
  const soldAtIso = "2026-07-28T01:02:03.000Z";
  const preparedOrderGuids: string[] = [];
  const printedJobIds: string[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === "/api/v1/orders/history") {
        return {
          status: 200,
          data: {
            success: true,
            data: {
              orders: [
                {
                  orderGuid,
                  storeCode: "S001",
                  deviceCode: "IPAD-2",
                  cashierName: "Cashier",
                  soldAt: soldAtIso,
                  totalAmount: 1,
                  discountAmount: 0,
                  actualAmount: 1,
                  lineCount: 1,
                  paymentSummary: "Card",
                  statusLabel: "Synced",
                },
              ],
            },
          } as T,
        };
      }
      return {
        status: 200,
        data: {
          success: true,
          data: {
            orderGuid,
            storeCode: "S001",
            deviceCode: "IPAD-2",
            cashierName: "Cashier",
            soldAt: soldAtIso,
            totalAmount: 1,
            discountAmount: 0,
            actualAmount: 1,
            lines: [
              {
                orderLineGuid:
                  "20000000-0000-4000-8000-000000000001",
                productCode: "P-1",
                displayName: "Milk",
                quantity: 1,
                unitPrice: 1,
                discountAmount: 0,
                actualAmount: 1,
                kind: 1,
              },
            ],
            payments: [
              {
                paymentGuid:
                  "30000000-0000-4000-8000-000000000001",
                method: 2,
                amount: 1,
                reference: null,
                cardTransactions: [],
              },
            ],
          },
        } as T,
      };
    },
  };
  const services = createTestComposition(
    databaseFor([], {
      onReprintPrepared(input) {
        preparedOrderGuids.push(input.orderGuid);
      },
    }),
    {
      cashierPermissions: [
        REMOTE_HISTORY_REPRINT_PERMISSION,
        REMOTE_HISTORY_VIEW_PERMISSION,
      ],
      onPrint(jobId) {
        printedJobIds.push(jobId);
      },
      transport,
    },
  );

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.remoteHistory.createPresenter({
    online: true,
  });
  await presenter.refresh();
  assert.equal(presenter.capabilities.reprint, true);

  await presenter.reprintSelected();

  assert.deepEqual(preparedOrderGuids, [orderGuid]);
  assert.deepEqual(printedJobIds, ["reprint-job-1"]);
  assert.deepEqual(presenter.getState().reprint, {
    kind: "succeeded",
    orderGuid,
  });
  presenter.destroy();
});

test("本机历史组合只按可信终端读取，并从选中订单账本进入本机来源重打", async () => {
  const order = lastCashOrder();
  const scopes: {
    storeCode: string;
    deviceCode: string;
  }[] = [];
  const queries: LocalHistoryQuery[] = [];
  const preparedOrderGuids: string[] = [];
  const printedJobIds: string[] = [];
  const page: LocalHistoryPage = {
    orders: [
      {
        orderGuid: order.orderGuid,
        localSequence: order.localSequence,
        soldAtIso: order.soldAtIso,
        cashierName: order.cashierName,
        state: "PendingSync",
        totalCents: order.total.cents,
        discountCents: order.discount.cents,
        actualAmountCents: order.actualAmount.cents,
        lineCount: order.lines.length,
        paymentSummary: "Cash",
      },
    ],
    nextCursor: null,
  };
  const details: LocalHistoryDetails = {
    ...page.orders[0]!,
    lines: order.lines.map((line) => ({
      lineId: line.lineId,
      productCode: line.productCode,
      itemNumber: line.itemNumber,
      lookupCode: line.lookupCode,
      displayName: line.displayName,
      quantity: line.quantity,
      unitPriceCents: line.unitPrice.cents,
      discountCents: line.discount.cents,
      actualAmountCents: line.actualAmount.cents,
      kind: line.kind,
    })),
    tenders: order.tenders.map((tender) => ({
      method: tender.method,
      amountCents: tender.amount.cents,
    })),
  };
  const database = databaseFor([], {
    lastOrder: order,
    onReprintPrepared(input) {
      preparedOrderGuids.push(input.orderGuid);
    },
  });
  Object.assign(database as object, {
    localHistory(scope: { storeCode: string; deviceCode: string }) {
      scopes.push(scope);
      return {
        async list(query: LocalHistoryQuery) {
          queries.push(query);
          return page;
        },
        async getDetails(orderGuid: string) {
          return orderGuid === order.orderGuid ? details : null;
        },
      };
    },
  });
  const services = createTestComposition(database, {
    cashierPermissions: [
      LOCAL_HISTORY_VIEW_PERMISSION,
      LOCAL_HISTORY_REPRINT_PERMISSION,
    ],
    settings: settingsRuntimeConfiguration(),
    onPrint(jobId) {
      printedJobIds.push(jobId);
    },
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const receiptSettings = await services.receiptSettings.get();
  await services.receiptSettings.save({
    ...receiptSettings,
    printEnabled: false,
    peripheralId: null,
  });
  const presenter = services.localHistory.createPresenter();
  await presenter.refresh();
  await presenter.selectOrder(order.orderGuid);

  const preview = presenter.getState().receiptPreview;
  assert.equal(preview.kind, "ready");
  if (preview.kind !== "ready") {
    throw new Error("local history receipt preview was not ready");
  }
  assert.ok(preview.document.lines.some(
    (line) => line.kind === "text" && line.text === order.orderGuid,
  ));
  assert.equal(preview.document.lines.some(
    (line) => line.kind === "text" && /Order:|#\d+/.test(line.text),
  ), false);
  assert.ok(preview.document.lines.some(
    (line) => line.kind === "text" && line.text === "Brisbane",
  ));
  assert.ok(preview.document.lines.some(
    (line) => line.kind === "text" && line.text === "Store: Brisbane (S001)",
  ));
  // 对齐 WPF：不再有底部完整 GUID 的 QR / 条码。夹具订单号不是标准 GUID、截不出 8 位短码，
  // 所以回退印完整文本（见上面的文本断言）；标准 GUID 的短码条码由 receipt-document 测试覆盖。
  assert.equal(preview.document.lines.some((line) => line.kind === "qr" || line.kind === "barcode"), false);

  // 预览不需要外设；真实重打仍须重新配置并冻结有效 printerId。
  await services.receiptSettings.save({
    ...receiptSettings,
    printEnabled: false,
    peripheralId: "printer-1",
  });
  await presenter.reprintSelected();

  assert.deepEqual(scopes, [
    { storeCode: "S001", deviceCode: "IPAD-1" },
  ]);
  assert.equal(queries.length, 1);
  assert.equal(queries[0]?.limit, 50);
  assert.deepEqual(preparedOrderGuids, [order.orderGuid]);
  assert.deepEqual(printedJobIds, ["reprint-job-1"]);
  assert.deepEqual(presenter.getState().reprint, {
    kind: "succeeded",
    orderGuid: order.orderGuid,
  });
  presenter.destroy();
});

test("本机历史异步读取期间收银会话失效时，不发布旧 scope 数据", async () => {
  const pendingPage = deferred<LocalHistoryPage>();
  const invalidationCapture: { listener?: () => void } = {};
  const database = databaseFor([]);
  Object.assign(database as object, {
    localHistory() {
      return {
        list() {
          return pendingPage.promise;
        },
        async getDetails() {
          throw new Error("details must not be read");
        },
      };
    },
  });
  const services = createTestComposition(database, {
    cashierPermissions: [LOCAL_HISTORY_VIEW_PERMISSION],
    captureInvalidation(listener) {
      invalidationCapture.listener = listener;
    },
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.localHistory.createPresenter();
  const refresh = presenter.refresh();
  await Promise.resolve();
  const invalidate = invalidationCapture.listener;
  if (!invalidate) {
    throw new Error("session invalidation listener was not captured");
  }
  invalidate();
  pendingPage.resolve({ orders: [], nextCursor: null });
  await refresh;

  assert.equal(presenter.getState().kind, "failed");
  assert.deepEqual(presenter.getState().rows, []);
  presenter.destroy();
});

test("现金提交耐久化成功后立即触发履约，履约失败不改变成功结果", async () => {
  const expected: CashCheckoutResult = {
    completed: true,
    canClearCart: true,
    orderGuid: "cash-order-1",
    cashDueCents: 100,
    changeCents: 0,
    postCommit: {
      requestDrawer: false,
      drawerDisposition: "not-required",
      printPolicy: "never",
    },
  };
  const trace: string[] = [];
  const postCommitWork = createPostCommitWorkDrain(
    async () => {
      trace.push("drain-started");
      throw new Error("printer is temporarily unavailable");
    },
    async () => {
      trace.push("sync-wake-started");
      throw new Error("network is temporarily unavailable");
    },
  );
  const checkout = createPostCommitFulfilmentCashCheckout(
    {
      async complete() {
        trace.push("committed");
        return expected;
      },
    },
    postCommitWork,
  );

  const result = await checkout.complete({} as never);

  assert.equal(result, expected);
  assert.deepEqual(trace, [
    "committed",
    "sync-wake-started",
    "drain-started",
  ]);
});

test("Square 直连接进退货和订单上传：进退货页先准备令牌；网关 5xx 时问能不能断线退卡；传订单前先登记和认领", async () => {
  const trace: string[] = [];
  const dailyCloseUploads = new MemoryDailyCloseUploadRepository(new MemoryDailyCloseRepository());
  const services = createTestComposition(
    databaseFor([], {
      dailyCloseUploads,
      orderSyncLeases: [
        {
          messageId: "message-1",
          aggregateId: "order-1",
          kind: "order-sync",
          payloadJson: JSON.stringify({ orderGuid: "order-1" }),
          attemptCount: 1,
          leaseId: "lease-1",
        },
      ],
    }),
    {
      cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
      supervisorPermissions: [],
      paymentBootstrap: {
        ...emptyPaymentBootstrap(),
        prepareSquareDirect: () => { trace.push("prepare"); },
        squareOfflineRefund: {
          isEnabled: () => { trace.push("offline-refund"); return true; },
          canRefundToCard: async () => false,
        },
        squareDirectUploads: {
          settleBeforeUpload: async () => { trace.push("settle"); },
          uploadSucceeded: () => { trace.push("uploaded"); },
        },
      },
      transport: {
        async request() {
          throw new HbposApiError("bad gateway", { kind: "http", status: 502, apiEnvelope: false });
        },
      } as HbposTransport,
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (services.returns.status !== "available") throw new Error("returns runtime should be available");
  trace.length = 0;

  const presenter = await services.returns.createPresenter();
  assert.deepEqual(trace, ["prepare"]);
  await presenter.loadReceipt("receipt-1");
  assert.ok(trace.includes("offline-refund"), trace.join());

  trace.length = 0;
  await services.sync.requestDrain();
  assert.deepEqual(trace, ["settle"], "没传成功就不算 POS API 已恢复");
});

test("生产退货服务按可信收银员作用域启用，缺少主管授权时明确不可用", async () => {
  const available = createTestComposition(databaseFor([]), {
    cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
    supervisorPermissions: [],
  });
  await available.initialize();
  await available.cashierSession.signIn("cashier");
  assert.equal(available.returns.status, "available");
  if (available.returns.status !== "available") {
    throw new Error("returns runtime should be available");
  }
  assert.equal(await available.returns.hasRecoveryRequired(), false);
  const presenter = await available.returns.createPresenter();
  assert.equal(presenter.getState().mode, "receipt");

  const unavailable = createTestComposition(databaseFor([]));
  await unavailable.initialize();
  await unavailable.cashierSession.signIn("cashier");
  assert.deepEqual(unavailable.returns, {
    status: "unavailable",
    reason: "SUPERVISOR_AUTHENTICATION_MISSING",
  });
});

test("恢复中心角标：组合根提供只读未结汇总，干净终端为 0，退货账本读取失败时整体失败（不显示角标）", async () => {
  const clean = createTestComposition(databaseFor([]), {
    cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
    supervisorPermissions: [],
  });
  await clean.initialize();
  await clean.cashierSession.signIn("cashier");
  assert.ok(clean.recoveryCenterSummary, "组合根应暴露 recoveryCenterSummary");
  assert.equal(await clean.recoveryCenterSummary.countPending(), 0);

  const broken = createTestComposition(
    databaseFor([], { recoveryProbeFailure: "return" }),
    {
      cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
      supervisorPermissions: [],
    },
  );
  await broken.initialize();
  await broken.cashierSession.signIn("cashier");
  await assert.rejects(
    broken.recoveryCenterSummary!.countPending(),
    /return recovery storage unavailable/,
  );
});

test("恢复中心角标：迟到的 Zeller 批准计入未结数量，但不算付款阻断（不拦下一单）", async () => {
  const scopes: unknown[] = [];
  const database = Object.assign(databaseFor([]), {
    zellerLateRechecks: (scope: unknown) => {
      scopes.push(scope);
      return {
        listDue: async () => [],
        recordObservation: async () => true,
        acknowledge: async () => undefined,
        listFlagged: async () => [{
          attemptId: "attempt-late",
          sourceKind: "order",
          sourceGuid: "order-late",
          operation: "purchase",
          amountCents: 299,
          closedAtIso: "2026-12-14T00:57:00.000Z",
          reason: "LateApproval",
          reference: null,
        }],
      };
    },
  }) as unknown as PosDatabase;
  const services = createTestComposition(database, {
    cashierPermissions: ["Permissions.PosTerminal.Payment.View"],
    paymentBootstrap: emptyPaymentBootstrap(),
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  assert.deepEqual(scopes, [{ storeCode: "S001", deviceCode: "IPAD-1" }], "只管本店本机的刷卡");
  assert.equal(await services.recoveryCenterSummary!.countPending(), 1);
  if (services.payments.status !== "available") assert.fail("payment runtime should be available");
  assert.equal(await services.payments.hasRecoveryRequired(), false);
});

test("生产更新安全快照把可信门店作用域内的退货恢复标记为阻断", async () => {
  const services = createTestComposition(
    databaseFor([], { returnRecoveryRequired: true }),
    {
      cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
      supervisorPermissions: [],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const snapshot = await services.appUpdateSafety.getSnapshot();
  assert.equal(snapshot.hasRecoveryRequired, true);
});

test("未登录更新安全快照从终端耐久状态判定恢复风险", async (context) => {
  const availableBootstrap = emptyPaymentBootstrap();
  const cases = [
    {
      name: "干净终端允许更新",
      database: {},
      runtimeAvailable: true,
      expectedPayment: false,
      expectedReturn: false,
    },
    {
      name: "支付草稿阻断更新",
      database: { paymentDraftRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      name: "支付 ACK-only 阻断更新",
      database: { paymentAcknowledgementRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      name: "其他收银员在同一终端留下的退货恢复阻断更新",
      database: {
        terminalReturnRecoveries: [
          { storeCode: "S001", deviceCode: "IPAD-1", cashierId: "OTHER" },
        ],
      },
      expectedPayment: false,
      expectedReturn: true,
    },
    {
      name: "分期 action 阻断更新",
      database: { installmentRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      name: "分期 ACK-only 阻断更新",
      database: { installmentAcknowledgementRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      name: "分期 lifecycle 阻断更新",
      database: { installmentLifecycleRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      // 移交只让销售不被打断，不代表资金事实已处理完：App 更新重启必须照常阻断。
      name: "分期移交：已移交到恢复中心的分期动作仍阻断更新",
      database: { installmentParkedRecoveryRequired: true },
      expectedPayment: true,
      expectedReturn: false,
    },
    {
      name: "其他终端的退货恢复不阻断当前终端",
      database: {
        terminalReturnRecoveries: [
          { storeCode: "S001", deviceCode: "IPAD-2", cashierId: "OTHER" },
        ],
      },
      expectedPayment: false,
      expectedReturn: false,
    },
  ] as const;

  for (const scenario of cases) {
    await context.test(scenario.name, async () => {
      const services = createTestComposition(
        databaseFor([], scenario.database),
        "runtimeAvailable" in scenario && scenario.runtimeAvailable
          ? {
              paymentBootstrap: availableBootstrap,
              // 有主管认证配置时 returns runtime 与真机一样为 available；此处仍未登录。
              supervisorPermissions: [],
            }
          : {},
      );
      await services.initialize();

      const snapshot = await services.appUpdateSafety.getSnapshot();
      assert.equal(
        snapshot.hasUnresolvedPayment,
        scenario.expectedPayment,
      );
      assert.equal(
        snapshot.hasRecoveryRequired,
        scenario.expectedReturn,
      );
    });
  }
});

test("未登录更新安全的各耐久探针读取失败时分别保持阻断", async (context) => {
  for (const scenario of [
    { failure: "payment", expectedPayment: true, expectedReturn: false },
    { failure: "installment", expectedPayment: true, expectedReturn: false },
    { failure: "return", expectedPayment: false, expectedReturn: true },
  ] as const) {
    await context.test(scenario.failure, async () => {
      const services = createTestComposition(
        databaseFor([], { recoveryProbeFailure: scenario.failure }),
      );
      await services.initialize();

      const snapshot = await services.appUpdateSafety.getSnapshot();
      assert.equal(snapshot.hasUnresolvedPayment, scenario.expectedPayment);
      assert.equal(snapshot.hasRecoveryRequired, scenario.expectedReturn);
    });
  }
});

// 新硬要求：「退货等任何未处理订单都不能影响继续下一个收银」。此前付款运行时有一道 RETURN_RECOVERY_REQUIRED
// 财务封门，探针按收银员过滤时只挡发起人；退货恢复改为整台范围后它会变成挡所有收银员，所以整体移除。
test("本机有未结退货时，任何收银员都能正常开始并完成下一笔现金销售；付款 / 分期恢复探针不受退货影响", async () => {
  const durableCommits: DurableCashOrderCommit[] = [];
  const services = createTestComposition(
    databaseFor(durableCommits, { returnRecoveryRequired: true }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.Returns.View",
        PAYMENT_PERMISSION.view,
        PAYMENT_PERMISSION.takeCash,
        PAYMENT_PERMISSION.confirm,
      ],
      supervisorPermissions: [],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  // 更新 / 支付配置的安全快照仍认得未结退货（只影响更新与换配置，不影响收银）。
  assert.equal((await services.appUpdateSafety.getSnapshot()).hasRecoveryRequired, true);
  // 付款恢复探针（销售页启动检查用）不包含退货：销售页不会被重定向到 /payment。
  if (services.payments.status === "available") {
    assert.equal(await services.payments.hasRecoveryRequired(), false);
  }

  const presenter = services.sales.createPresenter();
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  assert.equal(await presenter.openCash(), true);
  presenter.setExactCash();
  assert.equal(await presenter.submitCash(), true);
  assert.equal(durableCommits.length, 1, "未结退货没有挡住现金收银");
  presenter.destroy();
});

test("支付配置切换仍阻断需要恢复的退货，不把普通待同步退货误作恢复", async () => {
  let saveCalls = 0;
  let reloadCalls = 0;
  const baseSettings = settingsRuntimeConfiguration();
  const services = createTestComposition(
    databaseFor([], { returnRecoveryRequired: true }),
    {
      appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
      cashierPermissions: [
        "Permissions.PosTerminal.Returns.View",
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_PAYMENT_TERMINAL_PERMISSION,
      ],
      supervisorPermissions: [],
      settings: {
        ...baseSettings,
        paymentConfiguration: {
          current: {
            provider: "linkly",
            square: null,
            linkly: { environment: "Production" },
          },
          availability: {
            square: { available: false, blockerCode: "not-configured" },
            linkly: { available: true, blockerCode: null },
          },
          test: async () => undefined,
          save: async () => {
            saveCalls += 1;
          },
        },
        runtimeReload: {
          reload: async () => {
            reloadCalls += 1;
          },
        },
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  presenter.setLinklyEnvironment("Sandbox");
  await presenter.savePaymentSettings();
  await presenter.confirmDangerousAction();

  assert.equal(presenter.getState().statusCode, "pending-local-data");
  assert.equal(saveCalls, 0);
  assert.equal(reloadCalls, 0);
  presenter.destroy();
});

test("硬件任务在途时重新注册预检仍阻断，任务结束后放行", async (context) => {
  // 安全仓储不再计 Sending / Requested，正在执行的打印与开箱只靠这条在途门禁拦截。
  let releasePrint!: () => void;
  const printReleased = new Promise<void>((resolve) => {
    releasePrint = resolve;
  });
  let printCalls = 0;
  const baseSettings = settingsRuntimeConfiguration();
  const services = createTestComposition(
    databaseFor([], { lastOrder: lastCashOrder() }),
    {
      appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
      cashierPermissions: [
        "Permissions.PosTerminal.Receipt.PrintLast",
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_DEVICE_REGISTRATION_PERMISSION,
      ],
      onPrint() {
        printCalls += 1;
      },
      waitForPrint: () => printReleased,
      settings: {
        ...baseSettings,
        device: {
          ...baseSettings.device,
          previewActivationCode: async () => ({
            isAllowed: true,
            storeCode: "S002",
            storeName: "Target store",
            deviceSystem: "iPadOS",
            expiresAtUtc: "2026-08-28T00:00:00.000Z",
          }),
        },
      },
    },
  );
  context.after(() => services.shutdownBackgroundWork());
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  presenter.setDeviceActivationCode(
    "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ",
  );
  await presenter.previewDeviceReregistration();

  const reprint = services.fulfilment.reprint.execute();
  while (printCalls === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  await presenter.requestDeviceReregistration();

  const blocked = presenter.getState().deviceReregistrationPreflight;
  assert.equal(blocked.kind, "blocked");
  assert.deepEqual(
    blocked.kind === "blocked" ? blocked.blockers.map(({ code }) => code) : [],
    ["fulfilment-in-flight"],
  );

  releasePrint();
  await reprint;
  await presenter.requestDeviceReregistration();

  assert.equal(presenter.getState().deviceReregistrationPreflight.kind, "ready");
  presenter.destroy();
});

test("换店门禁独立读取未启用功能的耐久恢复状态并在读取失败时 fail closed", async (context) => {
  const cases = [
    {
      name: "支付 bootstrap 缺失但支付草稿待恢复",
      database: { paymentDraftRecoveryRequired: true },
      unavailableService: "payments",
      expectedStatus: "pending-local-data",
    },
    {
      name: "支付 bootstrap 缺失但礼券 tender reversal 待恢复",
      database: { voucherTenderReversalRecoveryRequired: true },
      unavailableService: "payments",
      expectedStatus: "pending-local-data",
    },
    {
      name: "主管授权缺失但退货执行账本待恢复",
      database: { returnRecoveryRequired: true },
      unavailableService: "returns",
      expectedStatus: "pending-local-data",
    },
    {
      name: "分期配置缺失但分期 action 待恢复",
      database: { installmentRecoveryRequired: true },
      unavailableService: "installments",
      expectedStatus: "pending-local-data",
    },
    {
      // 移交不能绕过支付配置切换 / 换店门禁：被移交的分期动作仍是未结资金事实。
      name: "分期移交：分期配置缺失但已移交的分期动作仍待恢复",
      database: { installmentParkedRecoveryRequired: true },
      unavailableService: "installments",
      expectedStatus: "pending-local-data",
    },
    {
      name: "恢复探针读取失败",
      database: { recoveryProbeFailure: "payment" },
      unavailableService: "payments",
      expectedStatus: "safety-check-failed",
    },
    {
      name: "退货执行账本存在多条非法恢复记录",
      database: { returnRecoveryCount: 2 },
      unavailableService: "returns",
      expectedStatus: "safety-check-failed",
    },
  ] as const;

  for (const scenario of cases) {
    await context.test(scenario.name, async (scenarioContext) => {
      let reregisterCalls = 0;
      let reloadCalls = 0;
      const baseSettings = settingsRuntimeConfiguration();
      const services = createTestComposition(
        databaseFor([], scenario.database),
        {
          appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
          cashierPermissions: [
            SETTINGS_VIEW_PERMISSION,
            SETTINGS_DEVICE_REGISTRATION_PERMISSION,
          ],
          settings: {
            ...baseSettings,
            device: {
              ...baseSettings.device,
              previewActivationCode: async () => ({
                isAllowed: true,
                storeCode: "S002",
                storeName: "Target store",
                deviceSystem: "iPadOS",
                expiresAtUtc: "2026-08-28T00:00:00.000Z",
              }),
              reregister: async () => {
                reregisterCalls += 1;
              },
            },
            runtimeReload: {
              reload: async () => {
                reloadCalls += 1;
              },
            },
          },
        },
      );
      scenarioContext.after(() => services.shutdownBackgroundWork());
      const unavailableService: unknown =
        services[scenario.unavailableService];
      assert.equal(
        typeof unavailableService === "object" &&
          unavailableService !== null &&
          "status" in unavailableService
          ? unavailableService.status
          : null,
        "unavailable",
      );
      await services.initialize();
      await services.cashierSession.signIn("cashier");
      assert.equal("createPresenter" in services.settings, true);
      if (!("createPresenter" in services.settings)) return;
      const presenter = services.settings.createPresenter();
      await presenter.load();
      presenter.setDeviceActivationCode(
        "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ",
      );
      await presenter.previewDeviceReregistration();
      await presenter.requestDeviceReregistration();

      assert.equal(presenter.getState().statusCode, scenario.expectedStatus);
      assert.equal(reregisterCalls, 0);
      assert.equal(reloadCalls, 0);
      presenter.destroy();
    });
  }
});

test("生产组合绑定全局 transition：自身 cart lease 不误报 durable write，封门期间拒绝新同步", async () => {
  const transition = new UpdateTransitionLeaseCoordinator();
  const services = createTestComposition(databaseFor([]), {
    appUpdateTransition: transition,
  });
  await services.initialize();

  const release = deferred<void>();
  const action = transition.runTransition(async () => {
    const snapshot = await services.appUpdateSafety.getSnapshot();
    assert.equal(snapshot.hasPendingDurableWrite, false);
    await assert.rejects(
      services.sync.requestDrain(),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code ===
          UPDATE_TRANSITION_IN_PROGRESS,
    );
    await release.promise;
  });
  await Promise.resolve();
  assert.equal(transition.isTransitionActive(), true);
  release.resolve();
  await action;
  assert.equal(transition.isTransitionActive(), false);
  assert.equal(
    await transition.runOperation(async () => "released"),
    "released",
  );
});

test("支付配置保存等待既有 operation，封门拒绝新 operation，释放后才保存并重载", async () => {
  const transition = new UpdateTransitionLeaseCoordinator();
  const existingRelease = deferred<void>();
  const existing = transition.runOperation(() => existingRelease.promise);
  let saveCalls = 0;
  let reloadCalls = 0;
  const baseSettings = settingsRuntimeConfiguration();
  const services = createTestComposition(databaseFor([]), {
    appUpdateTransition: transition,
    cashierPermissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_PAYMENT_TERMINAL_PERMISSION,
    ],
    settings: {
      ...baseSettings,
      paymentConfiguration: {
        current: {
          provider: "linkly",
          square: null,
          linkly: { environment: "Production" },
        },
        availability: {
          square: { available: false, blockerCode: "not-configured" },
          linkly: { available: true, blockerCode: null },
        },
        test: async () => undefined,
        save: async () => {
          saveCalls += 1;
        },
      },
      runtimeReload: {
        reload: async () => {
          reloadCalls += 1;
        },
      },
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  presenter.setLinklyEnvironment("Sandbox");
  await presenter.savePaymentSettings();

  const confirmation = presenter.confirmDangerousAction();
  await Promise.resolve();
  assert.equal(transition.isTransitionActive(), true);
  assert.equal(saveCalls, 0);
  assert.equal(reloadCalls, 0);
  await assert.rejects(
    transition.runOperation(async () => undefined),
    (error: unknown) =>
      error instanceof Error &&
      (error as Error & { code?: string }).code ===
        UPDATE_TRANSITION_IN_PROGRESS,
  );

  existingRelease.resolve();
  await existing;
  await confirmation;

  assert.equal(saveCalls, 1);
  assert.equal(reloadCalls, 1);
  assert.equal(transition.isTransitionActive(), false);
  presenter.destroy();
});

test("目录刷新登记覆盖完整生命周期，transition 等完成后才在双独占锁内重读安全快照", async () => {
  const transition = new UpdateTransitionLeaseCoordinator();
  const catalogEntered = deferred<void>();
  const catalogRelease = deferred<void>();
  const transitionEntered = deferred<void>();
  const transitionRelease = deferred<void>();
  const services = createTestComposition(databaseFor([]), {
    appUpdateTransition: transition,
    cashierPermissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
    ],
    settings: settingsRuntimeConfiguration(),
    transport: await catalogDownloadTransport({
      beforePromotions: async () => {
        catalogEntered.resolve();
        await catalogRelease.promise;
      },
    }),
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  const download = presenter.downloadCatalog();
  await catalogEntered.promise;
  assert.equal(
    (await services.appUpdateSafety.getSnapshot())
      .hasCatalogRefreshInFlight,
    true,
  );

  const update = transition.runTransition(async () => {
    const snapshot = await services.appUpdateSafety.getSnapshot();
    assert.equal(snapshot.hasCatalogRefreshInFlight, false);
    assert.equal(snapshot.hasPendingDurableWrite, false);
    transitionEntered.resolve();
    await transitionRelease.promise;
  });
  await Promise.resolve();
  assert.equal(transition.isTransitionActive(), true);
  let entered = false;
  void transitionEntered.promise.then(() => {
    entered = true;
  });
  await Promise.resolve();
  assert.equal(entered, false);

  catalogRelease.resolve();
  await download;
  await transitionEntered.promise;
  assert.equal(entered, true);

  transitionRelease.resolve();
  await update;
  assert.equal(transition.isTransitionActive(), false);
  presenter.destroy();
});

test("四个目录顶层入口各登记一次，Settings 重启直接进入 transition 不发生嵌套自锁", async () => {
  const transition = new RecordingUpdateTransitionLeaseCoordinator();
  const settingsConfiguration = settingsRuntimeConfiguration();
  const services = createTestComposition(databaseFor([]), {
    appUpdateTransition: transition,
    cashierPermissions: [
      CATALOG_DOWNLOAD_PERMISSION,
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      SETTINGS_CATALOG_RESET_PERMISSION,
      SETTINGS_DEVICE_REGISTRATION_PERMISSION,
      SETTINGS_APP_UPDATE_PERMISSION,
    ],
    settings: {
      ...settingsConfiguration,
      appUpdate: {
        ...settingsConfiguration.appUpdate,
        restart: async () => {
          await transition.runTransition(async () => undefined);
          return true;
        },
      },
    },
    transport: await catalogDownloadTransport(),
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  const baseline = transition.operationCalls;

  await services.catalog.downloadAndActivate({ storeCode: "S001" });
  assert.equal(transition.operationCalls, baseline + 1);

  await presenter.downloadCatalog();
  assert.equal(transition.operationCalls, baseline + 2);

  assert.equal(presenter.requestCatalogReset(), true);
  await presenter.confirmDangerousAction();
  assert.equal(transition.operationCalls, baseline + 3);

  presenter.setApiAddressDraft("https://next.example.test/pos");
  assert.equal(presenter.requestApiAddressChange(), true);
  await presenter.confirmDangerousAction();
  assert.equal(transition.operationCalls, baseline + 4);

  assert.equal(presenter.requestAppRestart(), true);
  await presenter.confirmDangerousAction();
  assert.equal(transition.operationCalls, baseline + 4);
  assert.equal(transition.isTransitionActive(), false);
  presenter.destroy();
});

test("Settings 钱箱测试复用受权限、lease 与审计保护的正式开箱动作", async () => {
  const savedPeripheralIds: (string | null)[] = [];
  let drawerOpens = 0;
  const services = createTestComposition(
    databaseFor([], {
      onReceiptSettingsSave(settings) {
        savedPeripheralIds.push(settings.peripheralId);
      },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_RECEIPT_PRINTER_PERMISSION,
        "Permissions.PosTerminal.CashDrawer.Open",
      ],
      settings: settingsRuntimeConfiguration(),
      onDrawerOpen() {
        drawerOpens += 1;
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  presenter.setDrawerEnabled(true);

  await presenter.testCashDrawer();

  assert.deepEqual(savedPeripheralIds, ["printer-1"]);
  assert.equal(drawerOpens, 1);
  assert.equal(presenter.getState().statusCode, "cash-drawer-test-passed");
  presenter.destroy();
});

/**
 * 用真实 PosSettingsRepository 跑在内存连接上：下发资料的原子写入、比较并设置回执、
 * 用户保存时保留下发资料，走的都是生产同一份 SQL 合并逻辑，而不是测试替身。
 */
class InMemorySettingsConnection implements SqliteConnectionPort {
  private value: string | null;
  private tail: Promise<void> = Promise.resolve();

  public constructor(initial: ReceiptPrinterSettings) {
    this.value = JSON.stringify(initial);
  }

  public async exec(): Promise<void> {}

  public async run(sql: string, parameters: readonly SqlValue[] = []): Promise<SqlRunResult> {
    if (!/INSERT INTO app_settings/u.test(sql)) throw new Error(`unexpected SQL: ${sql}`);
    this.value = String(parameters[1]);
    return { changes: 1, lastInsertRowId: 0 };
  }

  public async getFirst<T extends object>(): Promise<T | null> {
    return this.value === null ? null : ({ setting_value: this.value } as unknown as T);
  }

  public async getAll<T extends object>(): Promise<readonly T[]> {
    return [];
  }

  public async withExclusiveTransaction<T>(
    operation: (transaction: SqliteConnectionPort) => Promise<T>,
  ): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation(this);
    } finally {
      release();
    }
  }

  public async close(): Promise<void> {}
}

const BASE_RECEIPT_SETTINGS: ReceiptPrinterSettings = {
  printEnabled: true,
  drawerEnabled: true,
  peripheralId: "printer-1",
  paper: "80mm",
  locale: "en",
  brandName: "Manual brand",
  storeName: "Manual store",
  address: "1 Manual St",
  phone: "0712345678",
  abn: "12 345 678 901",
  returnPolicy: "Manual policy",
  voucherTerms: "",
  installmentTerms: "",
  profileStoreCode: "S001",
  profileVersion: 0,
  profileAckedVersion: 0,
};

function receiptProfileRepository(
  initial: ReceiptPrinterSettings = BASE_RECEIPT_SETTINGS,
): PosSettingsRepository {
  return new PosSettingsRepository(
    new InMemorySettingsConnection(initial),
    () => "2026-07-28T00:00:00.000Z",
  );
}

function hqProfile(version: number, overrides: Record<string, unknown> = {}) {
  return {
    storeCode: "S001",
    storeName: `HQ Store v${version}`,
    brandName: "Hot Bargain",
    address: "9 HQ Road\nSydney NSW",
    phone: "02 9000 0000",
    abn: "99 999 999 999",
    returnPolicy: `HQ policy v${version}`,
    version,
    publishedAt: "2026-10-07T00:00:00Z",
    ...overrides,
  };
}

/** 按脚本应答 sync / ack，并记录请求；其余 URL 一律报错，防止误打别的接口。 */
function receiptProfileTransport(script: Readonly<{
  sync(knownVersion: number): unknown;
  ack?(version: number): unknown;
}>): Readonly<{ transport: HbposTransport; requests: HbposTransportRequest[] }> {
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      // 登录后的后台促销刷新与小票资料同步无关：不记录，让它安静失败（刷新器会吞掉）。
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        throw new Error("promotions are not part of this scenario");
      }
      requests.push(request);
      if (request.url === "/api/v1/stores/current/receipt-profile/sync") {
        const known = Number((request.params as { knownVersion: number }).knownVersion);
        const data = script.sync(known);
        if (data instanceof Error) throw data;
        return { status: 200, data: { success: true, data } as T };
      }
      if (request.url === "/api/v1/stores/current/receipt-profile/ack") {
        const version = Number((request.data as { version: number }).version);
        const data = script.ack ? script.ack(version) : { appliedVersion: version };
        if (data instanceof Error) throw data;
        return { status: 200, data: { success: true, data } as T };
      }
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  return { transport, requests };
}

test("收银端设置下发：总部值写穿本机存储并回执；在线锁定、未受管项可改；离线临时修改写审计，恢复联网后被总部值覆盖", async () => {
  const requests: HbposTransportRequest[] = [];
  let syncData: unknown = {
    changed: true,
    hash: "h1",
    settings: {
      "payment.manualCard": { value: true, source: "store" },
      "cashMovement.enabled": { value: true, source: "global" },
    },
  };
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        throw new Error("promotions are not part of this scenario");
      }
      requests.push(request);
      if (request.url === "/api/v1/stores/current/pos-settings/sync") {
        return { status: 200, data: { success: true, data: syncData } as T };
      }
      if (request.url === "/api/v1/stores/current/pos-settings/ack") {
        return { status: 200, data: { success: true, data: {} } as T };
      }
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  const payment = {
    persisted: { useManualCard: false, giftCardEnabled: false },
    saves: [] as { useManualCard: boolean; giftCardEnabled: boolean }[],
  };
  const localStore = new MemoryPosSettingsSync();
  const auditEvents: AuditEventDraft[] = [];
  const services = createTestComposition(
    databaseFor([], { posSettingsSync: localStore, auditEvents }),
    {
      transport,
      appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_PAYMENT_TERMINAL_PERMISSION],
      settings: {
        ...settingsRuntimeConfiguration(),
        paymentMethods: {
          load: async () => payment.persisted,
          save: async (next) => {
            payment.saves.push(next);
            payment.persisted = next;
          },
        },
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  // 1) 启动同步：总部值写穿（付款方式读后合并、现金进出本机键），并带实际值回执。
  const first = await services.posSettingsSync.requestSync("startup");
  assert.equal(first.status, "updated");
  assert.deepEqual(payment.persisted, { useManualCard: true, giftCardEnabled: false });
  assert.equal(localStore.cashMovementEnabled, true);
  assert.equal(localStore.state?.hash, "h1");
  const ack = requests.find((request) => request.url.endsWith("/pos-settings/ack"));
  assert.deepEqual(ack?.data, {
    hash: "h1",
    applied: {
      "cashMovement.enabled": true,
      "payment.manualCard": true,
      "payment.voucher": false,
      // 总部没下发的项报本机现在的值：充气预定默认关。
      "balloonBooking.enabled": false,
    },
    appVersion: "0.1.0-test",
    offlineOverrideCount: 0,
  });

  // 2) 设置页：手动刷卡被总部锁定（草稿忽略修改），券未受管可改，保存只落券。
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  const manualItem = () =>
    presenter.getState().posSettings?.items.find((item) => item.key === "payment.manualCard");
  assert.equal(manualItem()?.isLocked, true);
  presenter.setUseManualCard(false);
  assert.equal(presenter.getState().paymentMethodsDraft.useManualCard, true);
  presenter.setGiftCardEnabled(true);
  await presenter.savePaymentMethods();
  assert.equal(presenter.getState().statusCode, "payment-settings-saved");
  assert.deepEqual(payment.persisted, { useManualCard: true, giftCardEnabled: true });

  // 3) 离线：手动刷卡可临时修改，写本机存储并登记审计。
  services.posSettingsSync.reportConnectivity(false);
  assert.equal(manualItem()?.isLocked, false);
  presenter.setUseManualCard(false);
  await presenter.savePaymentMethods();
  assert.deepEqual(payment.persisted, { useManualCard: false, giftCardEnabled: true });
  assert.equal(manualItem()?.isOfflineOverride, true);
  const overrideAudits = auditEvents.filter((event) => event.eventType === "POS_SETTING_OFFLINE_OVERRIDE");
  assert.equal(overrideAudits.length, 1);
  assert.deepEqual(overrideAudits[0]?.payload, {
    source: "pos-settings",
    action: "payment.manualCard",
    status: "off",
    reason: "OFFLINE",
    requestingCashierId: "cashier-1",
    requestingCashierName: "Cashier",
    requestingUserGuid: "user-1",
  });

  // 4) 恢复联网：指纹没变也会把总部值核对写回，并带累计离线修改次数回执。
  syncData = { changed: false, hash: "h1", settings: null };
  services.posSettingsSync.reportConnectivity(true);
  const second = await services.posSettingsSync.requestSync("network");
  assert.equal(second.status, "up-to-date");
  assert.deepEqual(payment.persisted, { useManualCard: true, giftCardEnabled: true });
  assert.equal(manualItem()?.isLocked, true);
  assert.equal(manualItem()?.isOfflineOverride, false);
  assert.equal(presenter.getState().paymentMethods.useManualCard, true);
  const lastAck = requests.filter((request) => request.url.endsWith("/pos-settings/ack")).at(-1);
  assert.equal((lastAck?.data as { offlineOverrideCount: number }).offlineOverrideCount, 1);
  presenter.destroy();
});

test("收银端设置下发：服务端未部署接口（404）时不锁任何项，也不改本机设置", async () => {
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === BACKGROUND_PROMOTIONS_URL) throw new Error("not in scenario");
      throw new HbposApiError("not found", { kind: "http", status: 404 });
    },
  };
  const payment = { persisted: { useManualCard: false, giftCardEnabled: true }, saves: 0 };
  const services = createTestComposition(databaseFor([]), {
    transport,
    settings: {
      ...settingsRuntimeConfiguration(),
      paymentMethods: {
        load: async () => payment.persisted,
        save: async () => { payment.saves += 1; },
      },
    },
  });
  await services.initialize();
  const result = await services.posSettingsSync.requestSync("startup");
  assert.deepEqual(result, { status: "failed", reason: "unsupported" });
  assert.equal(payment.saves, 0);
});

test("下发资料后台同步（无需收银员登录）：拉取→原子写入→回执→记录已回执版本；下一轮以新版本号轮询且不重复回执", async () => {
  const repository = receiptProfileRepository();
  const { transport, requests } = receiptProfileTransport({
    sync: (known) =>
      known === 3
        ? { changed: false, version: 3 }
        : { changed: true, version: 3, profile: hqProfile(3) },
  });
  const logs: ReceiptProfileSyncLogEvent[] = [];
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport, reportReceiptProfileSync: (event) => logs.push(event) },
  );
  await services.initialize();

  const first = await services.receiptProfileSync.requestSync("startup");

  assert.deepEqual(first, { status: "updated", version: 3 });
  assert.deepEqual(
    requests.map(({ method, url, params, data }) => ({ method, url, params, data })),
    [
      {
        method: "GET",
        url: "/api/v1/stores/current/receipt-profile/sync",
        params: { knownVersion: 0 },
        data: undefined,
      },
      {
        method: "POST",
        url: "/api/v1/stores/current/receipt-profile/ack",
        params: undefined,
        data: { version: 3 },
      },
    ],
  );
  const settings = await services.receiptSettings.get();
  assert.equal(settings.storeName, "HQ Store v3");
  assert.equal(settings.brandName, "Hot Bargain");
  assert.equal(settings.address, "9 HQ Road\nSydney NSW");
  assert.equal(settings.phone, "02 9000 0000");
  assert.equal(settings.abn, "99 999 999 999");
  assert.equal(settings.returnPolicy, "HQ policy v3");
  assert.equal(settings.profileStoreCode, "S001");
  assert.equal(settings.profileVersion, 3);
  assert.equal(settings.profileAckedVersion, 3);
  // 硬件设置不受影响
  assert.equal(settings.printEnabled, true);
  assert.equal(settings.peripheralId, "printer-1");
  // 日志只含版本号，不含资料内容
  assert.match(JSON.stringify(logs), /"version":3/);
  assert.equal(JSON.stringify(logs).includes("HQ Road"), false);

  requests.length = 0;
  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "up-to-date",
    version: 3,
  });
  assert.deepEqual(
    requests.map(({ url, params }) => ({ url, params })),
    [{ url: "/api/v1/stores/current/receipt-profile/sync", params: { knownVersion: 3 } }],
  );
});

test("首选入口随 receipt-profile/sync 下发：changed=true 与 changed=false 都交给入口协调器；null / 缺失 / 未知值原样传递", async () => {
  const repository = receiptProfileRepository();
  const { transport } = receiptProfileTransport({
    sync: (known) => {
      // 第一轮拉新资料并带 aws；之后一直 changed=false，分别带 direct / null / 缺失 / 未知值。
      switch (known) {
        case 0:
          return { changed: true, version: 3, profile: hqProfile(3), apiEntryMode: "aws" };
        default:
          return syncRound.next();
      }
    },
  });
  const rounds: unknown[] = [
    { changed: false, version: 3, apiEntryMode: "direct" },
    { changed: false, version: 3, apiEntryMode: null },
    { changed: false, version: 3 },
    { changed: false, version: 3, apiEntryMode: "cloudflare" },
  ];
  const syncRound = { next: () => rounds.shift() };
  const received: unknown[] = [];
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport, applyApiEntryMode: (raw) => received.push(raw) },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "updated",
    version: 3,
  });
  for (let index = 0; index < 4; index += 1) {
    assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
      status: "up-to-date",
      version: 3,
    });
  }
  // 缺失字段时回调收到 undefined（协调器按「未设置」处理），其余原样。
  assert.deepEqual(received, ["aws", "direct", null, undefined, "cloudflare"]);
});

test("首选入口：回调抛错 / 本机持久化失败都不影响小票同步；未知值保持当前设置；null 回到 edge", async () => {
  const repository = receiptProfileRepository();
  const sent: unknown[] = ["direct", "weird", null];
  const { transport } = receiptProfileTransport({
    sync: (known) =>
      known === 0
        ? { changed: true, version: 3, profile: hqProfile(3), apiEntryMode: sent.shift() }
        : { changed: false, version: 3, apiEntryMode: sent.shift() },
  });
  const selector = new ApiTransportSelector();
  const coordinator = createApiEntryModeCoordinator({
    selector,
    storage: {
      read: async () => null,
      write: async () => {
        throw new Error("secure store unavailable");
      },
    },
  });
  let throwNext = false;
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    {
      transport,
      applyApiEntryMode: (raw) => {
        coordinator.apply(raw);
        if (throwNext) throw new Error("callback exploded");
      },
    },
  );
  await services.initialize();

  // 持久化失败（write 抛错）：同步照常 updated，选择器已采用 direct。
  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "updated",
    version: 3,
  });
  await coordinator.flush();
  assert.equal(selector.getPreferredMode(), "direct");

  // 未知值：保持 direct。回调本身抛错也不影响同步结果。
  throwNext = true;
  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "up-to-date",
    version: 3,
  });
  assert.equal(selector.getPreferredMode(), "direct");

  // null：后台取消设置 → edge。
  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "up-to-date",
    version: 3,
  });
  assert.equal(selector.getPreferredMode(), "edge");
});

test("下发资料后台同步：券使用说明与分期条款随资料落盘，冻结设置（退款券/分期补打）据此带出；总部清空后回到未定制", async () => {
  const repository = receiptProfileRepository();
  const { transport } = receiptProfileTransport({
    sync: (known) =>
      known === 0
        ? {
            changed: true,
            version: 1,
            profile: hqProfile(1, {
              voucherTerms: "HQ voucher rule.\nSecond line.",
              installmentTerms: "HQ installment rule.",
            }),
          }
        : known === 1
          ? {
              changed: true,
              version: 2,
              // 总部清空两个文本：服务端返回 null，等价于未定制。
              profile: hqProfile(2, { voucherTerms: null, installmentTerms: null }),
            }
          : { changed: false, version: known },
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "updated",
    version: 1,
  });
  const settings = await services.receiptSettings.get();
  assert.equal(settings.voucherTerms, "HQ voucher rule.\nSecond line.");
  assert.equal(settings.installmentTerms, "HQ installment rule.");
  assert.equal(settings.profileVersion, 1);
  assert.equal(settings.profileAckedVersion, 1);

  // 冻结设置：退款券面（退货首次打印 + 取消分期后打印共用）带券使用说明，分期补打带分期条款。
  const returnFrozen = await returnReceiptSettings(services.receiptSettings).getFrozenReturnReceiptSettings();
  assert.equal(returnFrozen?.voucherTerms, "HQ voucher rule.\nSecond line.");
  assert.equal(returnFrozen?.store.returnPolicy, "HQ policy v1", "退货政策行为不变");
  const reprintFrozen = await receiptReprintSettings(services.receiptSettings).getFrozenReceiptSettings();
  assert.equal(reprintFrozen?.installmentTerms, "HQ installment rule.");
  assert.equal(reprintFrozen?.store.returnPolicy, "HQ policy v1");

  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "updated",
    version: 2,
  });
  const cleared = await services.receiptSettings.get();
  assert.equal(cleared.voucherTerms, "");
  assert.equal(cleared.installmentTerms, "");
  assert.equal(
    (await returnReceiptSettings(services.receiptSettings).getFrozenReturnReceiptSettings())?.voucherTerms,
    "",
  );
  assert.equal(
    (await receiptReprintSettings(services.receiptSettings).getFrozenReceiptSettings())?.installmentTerms,
    "",
  );
});

test("下发资料后台同步：条款字段不合规（超过 600）整份丢弃，不写入、不回执，本机条款保持原样", async () => {
  const repository = receiptProfileRepository({
    ...BASE_RECEIPT_SETTINGS,
    voucherTerms: "Manual voucher rule.",
  });
  const { transport, requests } = receiptProfileTransport({
    sync: () => ({
      changed: true,
      version: 4,
      profile: hqProfile(4, { voucherTerms: "x".repeat(601) }),
    }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "failed",
    reason: "invalid-profile",
  });

  assert.equal(requests.some(({ url }) => url.endsWith("/ack")), false);
  const settings = await services.receiptSettings.get();
  assert.equal(settings.voucherTerms, "Manual voucher rule.");
  assert.equal(settings.profileVersion, 0);
});

test("设置页本机填写券使用说明与分期条款（未下发）→ 保存后冻结设置带出；未填写时冻结设置为空串（走默认文案）", async () => {
  const repository = receiptProfileRepository();
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    {
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
      settings: settingsRuntimeConfiguration(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal(
    (await returnReceiptSettings(services.receiptSettings).getFrozenReturnReceiptSettings())?.voucherTerms,
    "",
  );
  if (!("createPresenter" in services.settings)) throw new Error("settings unavailable");
  const presenter = services.settings.createPresenter();
  await presenter.load();

  presenter.setReceiptVoucherTerms("Local voucher rule.");
  presenter.setReceiptInstallmentTerms("Local installment rule.");
  await presenter.savePrinterSettings();

  assert.equal(presenter.getState().statusCode, "printer-settings-saved");
  const saved = await services.receiptSettings.get();
  assert.equal(saved.voucherTerms, "Local voucher rule.");
  assert.equal(saved.installmentTerms, "Local installment rule.");
  assert.equal(
    (await returnReceiptSettings(services.receiptSettings).getFrozenReturnReceiptSettings())?.voucherTerms,
    "Local voucher rule.",
  );
  assert.equal(
    (await receiptReprintSettings(services.receiptSettings).getFrozenReceiptSettings())?.installmentTerms,
    "Local installment rule.",
  );
  presenter.destroy();
});

test("冻结设置映射：退款 / 退款券设置不看打印开关，外设损坏时为 null（保持 plan pending）；外设损坏时分期补打设置为 null", async () => {
  const frozenFor = (overrides: Partial<ReceiptPrinterSettings>) => ({
    get: async (): Promise<ReceiptPrinterSettings> => ({
      ...BASE_RECEIPT_SETTINGS,
      voucherTerms: "Voucher rule.",
      installmentTerms: "Installment rule.",
      ...overrides,
    }),
  });

  // 「打印」开关关着：退款小票、退款券券面、余额凭证照样拿得到冻结设置（一律出票）。
  const switchedOff = await returnReceiptSettings(
    frozenFor({ printEnabled: false }),
  ).getFrozenReturnReceiptSettings();
  assert.equal(switchedOff?.printerId, "printer-1");
  assert.equal(switchedOff?.voucherTerms, "Voucher rule.");
  // 没配好打印机才拿不到设置：不能猜测旧打印机。
  assert.equal(
    await returnReceiptSettings(
      frozenFor({ printEnabled: true, peripheralId: null }),
    ).getFrozenReturnReceiptSettings(),
    null,
  );
  assert.equal(
    await receiptReprintSettings(frozenFor({ peripheralId: null })).getFrozenReceiptSettings(),
    null,
  );
  const ok = await returnReceiptSettings(frozenFor({})).getFrozenReturnReceiptSettings();
  assert.equal(ok?.voucherTerms, "Voucher rule.");
  assert.equal(ok?.printerId, "printer-1");
});

test("下发资料后台同步：新版本落盘后，已创建的日结回单立即使用新资料（组合根缓存同步刷新）", async () => {
  const repository = receiptProfileRepository();
  const { transport } = receiptProfileTransport({
    sync: () => ({
      changed: true,
      version: 2,
      profile: hqProfile(2, { returnPolicy: "HQ refund within 7 days." }),
    }),
  });
  const printed: Uint8Array[] = [];
  const services = createTestComposition(
    databaseFor([], { dailyClose: new MemoryDailyCloseRepository(), receiptSettingsRepository: repository }),
    {
      transport,
      cashierPermissions: [
        "Permissions.PosTerminal.DailyClose.View",
        "Permissions.PosTerminal.DailyClose.Save",
        "Permissions.PosTerminal.DailyClose.Reprint",
      ],
      onPrint(_jobId, bytes) {
        printed.push(bytes);
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  // 先创建日结 presenter（它捕获创建时的设置），再同步到新资料
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  await services.receiptProfileSync.requestSync("foreground");

  assert.equal(presenter.setCount(100, 10), true);
  await presenter.saveAndPrint();

  // 日结单 + 单独的现金单；退货政策只出现在日结单上。
  assert.equal(printed.length, 2);
  const text = new TextDecoder().decode(printed[0]);
  assert.match(text, /HQ refund within 7 days\./);
  assert.equal(text.includes("Manual policy"), false);
  presenter.destroy();
});

test("下发资料后台同步：服务端 404 视为尚未支持，后台退避不再发请求，本机设置原样不变", async () => {
  const repository = receiptProfileRepository();
  const { transport, requests } = receiptProfileTransport({
    sync: () =>
      Object.assign(new Error("not found"), { name: "HbposApiError", kind: "http", status: 404 }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "failed",
    reason: "unsupported",
  });
  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "skipped",
    reason: "backoff",
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(await services.receiptSettings.get(), BASE_RECEIPT_SETTINGS);
});

test("下发资料后台同步：资料没通过本机校验（电话超长）整份丢弃，不写入、不回执、同一版本不再重试写入", async () => {
  const repository = receiptProfileRepository();
  const { transport, requests } = receiptProfileTransport({
    sync: () => ({ changed: true, version: 2, profile: hqProfile(2, { phone: "1".repeat(61) }) }),
  });
  const logs: ReceiptProfileSyncLogEvent[] = [];
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport, reportReceiptProfileSync: (event) => logs.push(event) },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "failed",
    reason: "invalid-profile",
  });
  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "failed",
    reason: "invalid-profile",
  });

  assert.equal(
    requests.some(({ url }) => url.endsWith("/ack")),
    false,
    "未写入的版本不能回执",
  );
  assert.deepEqual(await services.receiptSettings.get(), BASE_RECEIPT_SETTINGS);
  assert.equal(logs.length, 1, "同一个不合规版本只记一次日志");
  assert.equal(JSON.stringify(logs).includes("111111"), false, "日志不含资料内容");
});

test("下发资料后台同步：回执返回 400 时已写入的资料保留，本进程内不再对同一版本重试回执", async () => {
  const repository = receiptProfileRepository();
  const { transport, requests } = receiptProfileTransport({
    sync: (known) =>
      known >= 3 ? { changed: false, version: 3 } : { changed: true, version: 3, profile: hqProfile(3) },
    ack: () =>
      Object.assign(new Error("bad version"), {
        name: "HbposApiError",
        kind: "http",
        status: 400,
        code: "RECEIPT_PROFILE_VERSION_INVALID",
      }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();

  assert.deepEqual(await services.receiptProfileSync.requestSync("startup"), {
    status: "updated",
    version: 3,
  });
  await services.receiptProfileSync.requestSync("timer");
  await services.receiptProfileSync.requestSync("timer");

  const acks = requests.filter(({ url }) => url.endsWith("/ack"));
  assert.equal(acks.length, 1, "同一版本回执被拒后不再重试");
  const settings = await services.receiptSettings.get();
  assert.equal(settings.profileVersion, 3, "不回滚已写入的本机资料");
  assert.equal(settings.profileAckedVersion, 0);
  assert.equal(settings.storeName, "HQ Store v3");
});

test("设置页立即同步：已应用下发资料后走 sync 接口、刷新只读资料与版本，且旧载入接口不再调用", async () => {
  const repository = receiptProfileRepository({
    ...BASE_RECEIPT_SETTINGS,
    storeName: "HQ Store v1",
    returnPolicy: "HQ policy v1",
    profileVersion: 1,
    profileAckedVersion: 1,
  });
  const { transport, requests } = receiptProfileTransport({
    sync: (known) =>
      known === 1
        ? { changed: true, version: 2, profile: hqProfile(2) }
        : { changed: false, version: known },
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    {
      transport,
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
      settings: settingsRuntimeConfiguration(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  assert.equal(presenter.getState().printer.profileVersion, 1);

  // 已下发：六项资料只读
  presenter.setReceiptStoreName("Hacked");
  assert.equal(presenter.getState().printer.storeName, "HQ Store v1");

  await presenter.loadReceiptProfile();

  assert.equal(presenter.getState().statusCode, "receipt-profile-synced");
  assert.equal(presenter.getState().printer.storeName, "HQ Store v2");
  assert.equal(presenter.getState().printer.profileVersion, 2);
  assert.equal(presenter.getState().printer.profileAckedVersion, 2);
  assert.deepEqual(
    requests.map(({ method, url }) => `${method} ${url}`),
    [
      "GET /api/v1/stores/current/receipt-profile/sync",
      "POST /api/v1/stores/current/receipt-profile/ack",
    ],
  );

  // 再点一次：已是最新
  await presenter.syncReceiptProfile();
  assert.equal(presenter.getState().statusCode, "receipt-profile-up-to-date");
  presenter.destroy();
});

test("设置页立即同步的失败原因按网络/设备认证/服务器未支持归类；总部从未下发时提示未下发且不覆盖本机手工设置", async () => {
  const failures: Array<[unknown, string]> = [
    [Object.assign(new Error("offline"), { name: "HbposApiError", kind: "transport", code: "NO_HTTP_RESPONSE" }), "receipt-profile-sync-offline"],
    // 现在 sync/ack 只要求设备认证：401/403 表示设备认证本身有问题（如设备被撤销或尚未授权）
    [Object.assign(new Error("device auth rejected"), { name: "HbposApiError", kind: "http", status: 403 }), "receipt-profile-sync-forbidden"],
    [Object.assign(new Error("gone"), { name: "HbposApiError", kind: "http", status: 404 }), "receipt-profile-sync-unsupported"],
    [Object.assign(new Error("boom"), { name: "HbposApiError", kind: "http", status: 500 }), "receipt-profile-sync-failed"],
  ];
  for (const [error, expected] of failures) {
    const repository = receiptProfileRepository({
      ...BASE_RECEIPT_SETTINGS,
      profileVersion: 1,
      profileAckedVersion: 1,
    });
    const { transport } = receiptProfileTransport({ sync: () => error });
    const services = createTestComposition(
      databaseFor([], { receiptSettingsRepository: repository }),
      {
        transport,
        cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
        settings: settingsRuntimeConfiguration(),
      },
    );
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    if (!("createPresenter" in services.settings)) throw new Error("settings unavailable");
    const presenter = services.settings.createPresenter();
    await presenter.load();
    await presenter.syncReceiptProfile();
    assert.equal(presenter.getState().statusCode, expected);
    presenter.destroy();
  }

  // 总部还没下发过：提示未下发，本机手工设置原样保留
  const repository = receiptProfileRepository();
  const { transport } = receiptProfileTransport({ sync: () => ({ changed: false, version: 0 }) });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    {
      transport,
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
      settings: settingsRuntimeConfiguration(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (!("createPresenter" in services.settings)) throw new Error("settings unavailable");
  const presenter = services.settings.createPresenter();
  await presenter.load();
  await presenter.syncReceiptProfile();
  assert.equal(presenter.getState().statusCode, "receipt-profile-not-published");
  assert.equal((await services.receiptSettings.get()).storeName, "Manual store");
  presenter.destroy();
});

test("用户在设置页保存硬件设置时，后台刚同步的下发资料不会被过期草稿盖回旧值", async () => {
  const repository = receiptProfileRepository();
  const { transport } = receiptProfileTransport({
    sync: () => ({ changed: true, version: 5, profile: hqProfile(5) }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    {
      transport,
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_RECEIPT_PRINTER_PERMISSION],
      settings: settingsRuntimeConfiguration(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  if (!("createPresenter" in services.settings)) throw new Error("settings unavailable");
  const presenter = services.settings.createPresenter();
  // 设置页在下发前加载（草稿里是手工资料、版本 0），用户改了纸宽
  await presenter.load();
  presenter.setPrinterPaper("58mm");

  // 保存之前后台同步到了新资料
  await services.receiptProfileSync.requestSync("timer");
  await presenter.savePrinterSettings();

  const saved = await services.receiptSettings.get();
  assert.equal(saved.paper, "58mm", "硬件改动照常保存");
  assert.equal(saved.storeName, "HQ Store v5", "下发资料不被过期草稿盖回旧值");
  assert.equal(saved.returnPolicy, "HQ policy v5");
  assert.equal(saved.profileVersion, 5);
  assert.equal(saved.profileAckedVersion, 5);
  presenter.destroy();
});

test("换店：本机绑定门店与已存下发资料不一致时先清空资料与版本，同步再按新店重新拉取（knownVersion 回到 0）", async () => {
  const repository = receiptProfileRepository({
    ...BASE_RECEIPT_SETTINGS,
    profileStoreCode: "OLD-STORE",
    storeName: "Old store HQ",
    profileVersion: 9,
    profileAckedVersion: 9,
  });
  const { transport, requests } = receiptProfileTransport({
    sync: (known) => ({
      changed: known === 0,
      version: 1,
      ...(known === 0 ? { profile: hqProfile(1) } : {}),
    }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();

  const result = await services.receiptProfileSync.requestSync("startup");

  assert.deepEqual(result, { status: "updated", version: 1 });
  assert.deepEqual(
    requests.map(({ params }) => params),
    [{ knownVersion: 0 }, undefined],
  );
  const settings = await services.receiptSettings.get();
  assert.equal(settings.profileStoreCode, "S001");
  assert.equal(settings.storeName, "HQ Store v1");
  assert.equal(settings.profileVersion, 1);
});

test("同步控制器随组合根关闭而中止：关闭后不再发请求", async () => {
  const repository = receiptProfileRepository();
  const { transport, requests } = receiptProfileTransport({
    sync: () => ({ changed: false, version: 0 }),
  });
  const services = createTestComposition(
    databaseFor([], { receiptSettingsRepository: repository }),
    { transport },
  );
  await services.initialize();
  await services.shutdownBackgroundWork();

  assert.deepEqual(await services.receiptProfileSync.requestSync("timer"), {
    status: "skipped",
    reason: "disposed",
  });
  assert.equal(requests.length, 0);
});

test("Settings 钱箱测试缺少 CashDrawer.Open 权限时失败且不触发硬件", async () => {
  let drawerOpens = 0;
  const services = createTestComposition(databaseFor([]), {
    cashierPermissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_RECEIPT_PRINTER_PERMISSION,
    ],
    settings: settingsRuntimeConfiguration(),
    onDrawerOpen() {
      drawerOpens += 1;
    },
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  await presenter.testCashDrawer();

  assert.equal(drawerOpens, 0);
  assert.equal(presenter.getState().statusCode, "cash-drawer-test-failed");
  presenter.destroy();
});

test("生产退货组合必须取得二次加密退款券材料端口，不能保留不可用占位渲染器", async () => {
  let protectedMaterialFacadeCalls = 0;
  const services = createTestComposition(
    databaseFor([], {
      onRefundVoucherPrintMaterialCreated() {
        protectedMaterialFacadeCalls += 1;
      },
    }),
    {
      cashierPermissions: ["Permissions.PosTerminal.Returns.View"],
      supervisorPermissions: [],
    },
  );

  await services.initialize();
  assert.equal(services.returns.status, "available");
  assert.equal(protectedMaterialFacadeCalls, 1);
});

test("特殊商品只从可信收银员作用域加载，并将服务端价格来源原值带入共享购物车", async () => {
  const item: SpecialProductItem = {
    storeCode: "S001",
    productCode: "SPECIAL-1",
    referenceCode: "REF-SPECIAL-1",
    itemNumber: "ITEM-SPECIAL-1",
    displayName: "Special item",
    barcode: "930000000099",
    lookupCode: "930000000099",
    retailPriceCents: 275,
    priceSource: 3,
    quantityFactor: 1,
    productImage: null,
    discountRate: null,
    sortOrder: 0,
  };
  const services = createTestComposition(
    databaseFor([], { specialProductItems: [item] }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.SpecialProducts.View",
        "Permissions.PosTerminal.SpecialProducts.AddToCart",
      ],
    },
  );
  await services.initialize();
  assert.throws(
    () => services.specialProducts.createPresenter(),
    /CURRENT_CASHIER_REQUIRED/,
  );
  await services.cashierSession.signIn("cashier");

  const specialProducts = services.specialProducts.createPresenter();
  await specialProducts.load();
  assert.equal(specialProducts.getState().items.length, 1);
  await specialProducts.addToCart("SPECIAL-1");

  const cart = services.sales.createPresenter().getState().cart;
  assert.deepEqual(cart.lines[0]?.syncProvenance, {
    referenceCode: "REF-SPECIAL-1",
    priceSource: 3,
  });
  assert.equal(cart.lines[0]?.unitPrice.cents, 275);
  specialProducts.destroy();
});

test("特殊商品分类：组合根把分类拉取与落库绑定到当前收银员门店，并按服务端快照派生分类视图", async () => {
  const replaced: SpecialProductCategorySnapshot[] = [];
  const requests: string[] = [];
  const item = (productCode: string): SpecialProductItem => ({
    storeCode: "S001",
    productCode,
    referenceCode: null,
    itemNumber: `ITEM-${productCode}`,
    displayName: `Special ${productCode}`,
    barcode: null,
    lookupCode: productCode,
    retailPriceCents: 100,
    priceSource: 0,
    quantityFactor: 1,
    productImage: null,
    discountRate: null,
    sortOrder: 0,
  });
  const services = createTestComposition(
    databaseFor([], {
      specialProductItems: [item("P1"), item("P2")],
      specialProductCategories: {
        async replaceSnapshot(snapshot) {
          replaced.push(snapshot);
        },
      },
    }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.SpecialProducts.View",
        "Permissions.PosTerminal.SpecialProducts.Manage",
      ],
      transport: {
        async request<T>(request: HbposTransportRequest) {
          requests.push(`${request.method} ${request.url} ${JSON.stringify(request.params ?? request.data)}`);
          return {
            status: 200,
            data: {
              success: true,
              data: {
                storeCode: "S001",
                generatedAt: "2026-11-11T00:00:00.000Z",
                revision: "1",
                categories: [
                  { categoryId: "C1", name: "Balloons", color: null, sortOrder: 0 },
                ],
                assignments: [
                  { productCode: "P1", categoryId: "C1", sortOrder: 0 },
                ],
              },
            } as T,
          };
        },
      } as HbposTransport,
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const presenter = services.specialProducts.createPresenter();
  await presenter.load();
  presenter.setOnline(true);
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  // 登录时还有促销后台刷新等请求，这里只关心特殊商品分类。
  assert.deepEqual(
    requests.filter((entry) => entry.includes("/special-products/")),
    ['GET /api/v1/catalog/special-products/categories {"storeCode":"S001"}'],
  );
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0]?.storeCode, "S001");
  assert.deepEqual(presenter.getState().categoryCounts, {
    all: 2,
    byCategory: { C1: 1 },
    uncategorized: 1,
  });
  presenter.destroy();
});

test("特殊商品：没有权限的收银员加购 / 管理时请主管扫码，取消不执行，通过才执行", async () => {
  const specialItem = (productCode: string, sortOrder: number): SpecialProductItem => ({
    storeCode: "S001",
    productCode,
    referenceCode: null,
    itemNumber: `ITEM-${productCode}`,
    displayName: `Special ${productCode}`,
    barcode: `93000000${productCode}`,
    lookupCode: `93000000${productCode}`,
    retailPriceCents: 300,
    priceSource: 0,
    quantityFactor: 1,
    productImage: null,
    discountRate: null,
    sortOrder,
  });
  const services = createTestComposition(
    databaseFor([], {
      specialProductItems: [specialItem("A1", 0), specialItem("B2", 1)],
    }),
    {
      cashierPermissions: ["Permissions.PosTerminal.SpecialProducts.View"],
      supervisorPermissions: [
        "Permissions.PosTerminal.SpecialProducts.AddToCart",
        "Permissions.PosTerminal.SpecialProducts.Manage",
      ],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal(services.operationAuthorization.status, "available");
  if (services.operationAuthorization.status !== "available") return;
  const authorization = services.operationAuthorization;
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  const presenter = services.specialProducts.createPresenter();
  await presenter.load();
  assert.equal(presenter.getState().access.canManage, false);
  assert.equal(presenter.getState().supervisorAvailable, true);

  // 管理操作：弹主管扫码，动作名与 WPF 一致；收银员取消则不执行、不提示。
  const cancelled = presenter.moveToFront("B2");
  await tick();
  const awaitingMove = authorization.getState();
  assert.equal(awaitingMove.kind, "awaiting-supervisor");
  if (awaitingMove.kind !== "awaiting-supervisor") return;
  assert.equal(awaitingMove.screen, "special-products");
  assert.equal(awaitingMove.action, "move-front");
  assert.equal(
    awaitingMove.permissionCode,
    "Permissions.PosTerminal.SpecialProducts.Manage",
  );
  authorization.cancel(awaitingMove.actionId);
  await cancelled;
  assert.equal(presenter.getState().statusCode, null);
  assert.equal(presenter.getState().busy, false);

  // 再来一次，主管扫码通过：执行。
  const moved = presenter.moveToFront("B2");
  await tick();
  const moveScan = await authorization.submitSupervisorBarcode("supervisor-barcode");
  assert.equal(moveScan.consumed && moveScan.outcome, "authorized");
  await moved;
  assert.equal(presenter.getState().statusCode, "reorder-complete");

  // 加购：没有加购权限也能点，主管通过后才进购物车。
  const added = presenter.addToCart("A1");
  await tick();
  const awaitingAdd = authorization.getState();
  assert.equal(awaitingAdd.kind, "awaiting-supervisor");
  if (awaitingAdd.kind !== "awaiting-supervisor") return;
  assert.equal(awaitingAdd.action, "add-to-cart");
  assert.equal(
    awaitingAdd.permissionCode,
    "Permissions.PosTerminal.SpecialProducts.AddToCart",
  );
  const addScan = await authorization.submitSupervisorBarcode("supervisor-barcode");
  assert.equal(addScan.consumed && addScan.outcome, "authorized");
  await added;
  assert.equal(presenter.getState().statusCode, "added-to-cart");
  presenter.destroy();

  // 主管放行只管那一次：新进页面再点，仍然要扫码。
  const again = services.specialProducts.createPresenter();
  await again.load();
  const second = again.addToCart("B2");
  await tick();
  const awaitingSecond = authorization.getState();
  assert.equal(awaitingSecond.kind, "awaiting-supervisor");
  if (awaitingSecond.kind !== "awaiting-supervisor") return;
  authorization.cancel(awaitingSecond.actionId);
  await second;
  assert.equal(again.getState().statusCode, null);
  again.destroy();
});

test("生产更新门禁阻止空车开始普通或特殊商品交易，但不截断已有购物车", async () => {
  let canStartNewTransaction = false;
  const specialItem: SpecialProductItem = {
    storeCode: "S001",
    productCode: "SPECIAL-GATE",
    referenceCode: null,
    itemNumber: "ITEM-GATE",
    displayName: "Gated item",
    barcode: "930000000088",
    lookupCode: "930000000088",
    retailPriceCents: 300,
    priceSource: 0,
    quantityFactor: 1,
    productImage: null,
    discountRate: null,
    sortOrder: 0,
  };
  const services = createTestComposition(
    databaseFor([], { specialProductItems: [specialItem] }),
    {
      canStartNewTransaction: () => canStartNewTransaction,
      cashierPermissions: [
        "Permissions.PosTerminal.SpecialProducts.View",
        "Permissions.PosTerminal.SpecialProducts.AddToCart",
      ],
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const sales = services.sales.createPresenter();
  assert.deepEqual(await services.appUpdateSafety.getSnapshot(), {
    hasActiveCart: false,
    hasUnresolvedPayment: false,
    hasPendingDurableWrite: false,
    hasRecoveryRequired: false,
    hasCatalogRefreshInFlight: false,
    hasSyncOrAuditInFlight: false,
    hasFulfilmentInFlight: false,
  });
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), false);
  assert.equal(sales.getState().errorCode, "new-transactions-disabled");

  const specials = services.specialProducts.createPresenter();
  await specials.load();
  await specials.addToCart("SPECIAL-GATE");
  assert.equal(specials.getState().statusCode, "add-to-cart-failed");
  assert.equal(sales.getState().cart.lines.length, 0);

  canStartNewTransaction = true;
  await specials.addToCart("SPECIAL-GATE");
  assert.equal(specials.getState().statusCode, "added-to-cart");
  assert.equal(sales.getState().cart.lines.length, 1);
  assert.deepEqual(await services.appUpdateSafety.getSnapshot(), {
    hasActiveCart: true,
    hasUnresolvedPayment: false,
    hasPendingDurableWrite: false,
    hasRecoveryRequired: false,
    hasCatalogRefreshInFlight: false,
    hasSyncOrAuditInFlight: false,
    hasFulfilmentInFlight: false,
  });

  // 加购成功后本页保持防连点锁定（WPF 28f2f0833），路由会返回收银台；
  // 再次加购对应重新进入特殊商品页，即新的 presenter 实例。
  specials.destroy();
  const reenteredSpecials = services.specialProducts.createPresenter();
  await reenteredSpecials.load();
  canStartNewTransaction = false;
  await reenteredSpecials.addToCart("SPECIAL-GATE");
  assert.equal(reenteredSpecials.getState().statusCode, "added-to-cart");
  assert.equal(sales.getState().cart.lines[0]?.quantity, "2");

  reenteredSpecials.destroy();
  sales.destroy();
});

test("生产组合把共享购物车发布到只读客显，支付清车后仍可显示原交易找零", async () => {
  const display = new RecordingExternalDisplay();
  const invalidationCapture: { listener?: () => void } = {};
  const services = createTestComposition(databaseFor([]), {
    externalDisplay: display,
    cashierPermissions: [
      PAYMENT_PERMISSION.view,
      PAYMENT_PERMISSION.takeCash,
      PAYMENT_PERMISSION.confirm,
    ],
    captureInvalidation(listener) {
      invalidationCapture.listener = listener;
    },
  });

  await services.initialize();
  assert.deepEqual(
    display.snapshots.map((snapshot) => snapshot.mode),
    ["idle"],
  );

  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);
  assert.equal(display.snapshots.at(-1)?.mode, "cart");
  assert.equal(display.snapshots.at(-1)?.items[0]?.name, "Milk");

  assert.equal(services.customerDisplay.status, "available");
  if (services.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  await services.customerDisplay.showPayment();
  await sales.openCash();
  sales.setExactCash();
  assert.equal(await sales.submitCash(), true);
  await services.customerDisplay.showSuccess(25);

  const success = display.snapshots.at(-1);
  assert.equal(success?.mode, "success");
  assert.equal(success?.items[0]?.name, "Milk");
  assert.equal(success?.total.cents, 100);
  assert.equal(success?.change.cents, 25);
  assert.doesNotMatch(
    JSON.stringify(success),
    /cashier|token|customer|provider|authorization|reference/i,
  );

  const snapshotCountBeforeInvalidation = display.snapshots.length;
  invalidationCapture.listener?.();
  await display.waitForCount(snapshotCountBeforeInvalidation + 1);
  const cleared = display.snapshots.at(-1);
  assert.equal(cleared?.mode, "idle");
  assert.deepEqual(cleared?.items, []);
  assert.equal(cleared?.change.cents, 0);
  assert.equal(cleared?.advert, null);
  sales.destroy();
});

test("客显小票二维码：没有注入本机令牌服务时不提供该服务，下发设置也不绑定这个键", async () => {
  const services = createTestComposition(databaseFor([]), {
    externalDisplay: new RecordingExternalDisplay(),
  });
  await services.initialize();
  assert.equal(services.receiptQr, undefined);
});

test("客显小票二维码：开关打开后点击才把本单明细 + 二维码推上客显，链接不进快照；再点收起；锁屏清空并拒绝再显示", async () => {
  const ORDER_GUID = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
  const display = new RecordingExternalDisplay();
  const invalidationCapture: { listener?: () => void } = {};
  const localStore = new MemoryPosSettingsSync();
  localStore.customerDisplayReceiptQrEnabled = true;
  const tokenRequests: string[] = [];
  const services = createTestComposition(
    databaseFor([], { posSettingsSync: localStore }),
    {
      externalDisplay: display,
      cashierPermissions: [
        PAYMENT_PERMISSION.view,
        PAYMENT_PERMISSION.takeCash,
        PAYMENT_PERMISSION.confirm,
      ],
      captureInvalidation(listener) {
        invalidationCapture.listener = listener;
      },
      receiptShare: {
        tokenForOrder: async (orderGuid) => {
          tokenRequests.push(orderGuid);
          return "PVB5A3S1KCWH";
        },
      },
    },
  );
  const receiptQr = services.receiptQr;
  assert.ok(receiptQr, "注入令牌服务后提供小票二维码服务");
  assert.equal(receiptQr.isEnabled(), false, "initialize 之前是默认关闭");
  await services.initialize();
  assert.equal(receiptQr.isEnabled(), true, "启动时读入本机开关");

  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);
  await sales.openCash();
  sales.setExactCash();
  assert.equal(await sales.submitCash(), true);
  await display.waitForCount(3);
  // 不点按钮：付款清车后客显直接回 idle，与原来一致。
  assert.equal(display.snapshots.at(-1)?.mode, "idle");
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(receiptQr.isShowing(), false);
  assert.deepEqual(tokenRequests, [], "没点按钮不派生令牌");

  // 金额与本单不符（例如别的订单）：不显示。
  assert.equal(
    await receiptQr.show({ orderGuid: ORDER_GUID, changeCents: 0, totalCents: 999 }),
    "unavailable",
  );
  assert.equal(display.snapshots.at(-1)?.mode, "idle");

  assert.equal(
    await receiptQr.show({ orderGuid: ORDER_GUID, changeCents: 25, totalCents: 100 }),
    "shown",
  );
  const shown = display.snapshots.at(-1);
  assert.equal(shown?.mode, "success");
  assert.equal(shown?.items[0]?.name, "Milk");
  assert.equal(shown?.total.cents, 100);
  assert.equal(shown?.change.cents, 25);
  // 链接 / 令牌只走 JS 侧通道，绝不进入发给原生层的快照。
  assert.doesNotMatch(JSON.stringify(shown), /hotbargain|PVB5A3S1KCWH/u);
  assert.deepEqual(getCustomerDisplayReceiptQr(), {
    url: "https://hotbargain.vip/r/PVB5A3S1KCWH",
    shortCode: "7F3A9C2E",
  });
  assert.equal(receiptQr.isShowing(), true);
  assert.deepEqual(tokenRequests.at(-1), ORDER_GUID);

  // 再点一次收起：客显回到 idle。
  await receiptQr.hide();
  assert.equal(display.snapshots.at(-1)?.mode, "idle");
  assert.equal(getCustomerDisplayReceiptQr(), null);
  assert.equal(receiptQr.isShowing(), false);

  // 显示中锁屏：清屏同时清空侧通道；之后没有可信收银员，不能再推上客显。
  assert.equal(
    await receiptQr.show({ orderGuid: ORDER_GUID, changeCents: 25, totalCents: 100 }),
    "shown",
  );
  invalidationCapture.listener?.();
  assert.equal(getCustomerDisplayReceiptQr(), null, "锁屏同步清空二维码");
  assert.equal(receiptQr.isShowing(), false);
  assert.equal(
    await receiptQr.show({ orderGuid: ORDER_GUID, changeCents: 25, totalCents: 100 }),
    "unavailable",
  );
  sales.destroy();
});

test("客显小票二维码开关：总部下发写穿并回执；设置页在线锁定改不动、离线可临时关掉，关掉后按钮服务随之关闭", async () => {
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        throw new Error("promotions are not part of this scenario");
      }
      requests.push(request);
      if (request.url === "/api/v1/stores/current/pos-settings/sync") {
        return {
          status: 200,
          data: {
            success: true,
            data: {
              changed: true,
              hash: "h1",
              settings: { "customerDisplay.receiptQr": { value: true, source: "store" } },
            },
          } as T,
        };
      }
      if (request.url === "/api/v1/stores/current/pos-settings/ack") {
        return { status: 200, data: { success: true, data: {} } as T };
      }
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  const localStore = new MemoryPosSettingsSync();
  const services = createTestComposition(
    databaseFor([], { posSettingsSync: localStore, auditEvents: [] }),
    {
      transport,
      appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
      cashierPermissions: [SETTINGS_VIEW_PERMISSION, SETTINGS_CUSTOMER_DISPLAY_PERMISSION],
      settings: settingsRuntimeConfiguration(),
      receiptShare: { tokenForOrder: async () => "PVB5A3S1KCWH" },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const receiptQr = services.receiptQr!;
  assert.equal(receiptQr.isEnabled(), false);
  let notified = 0;
  receiptQr.subscribeEnabled(() => {
    notified += 1;
  });

  // 总部下发开启：写穿本机键值与内存值，回执带上这个键的实际值。
  assert.equal((await services.posSettingsSync.requestSync("startup")).status, "updated");
  assert.equal(localStore.customerDisplayReceiptQrEnabled, true);
  assert.equal(receiptQr.isEnabled(), true);
  assert.equal(notified, 1);
  const ack = requests.find((request) => request.url.endsWith("/pos-settings/ack"));
  assert.equal(
    (ack?.data as { applied: Record<string, boolean> }).applied["customerDisplay.receiptQr"],
    true,
  );

  // 设置页：在线被总部锁定，改不动。
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();
  const item = () =>
    presenter.getState().posSettings?.items.find((entry) => entry.key === "customerDisplay.receiptQr");
  assert.equal(item()?.value, true);
  assert.equal(item()?.isLocked, true);
  await presenter.setCustomerDisplayReceiptQrEnabled(false);
  assert.equal(presenter.getState().statusCode, "pos-settings-managed");
  assert.equal(localStore.customerDisplayReceiptQrEnabled, true);

  // 离线：可临时关掉，本机键值与按钮服务立刻跟着关。
  services.posSettingsSync.reportConnectivity(false);
  assert.equal(item()?.isLocked, false);
  await presenter.setCustomerDisplayReceiptQrEnabled(false);
  assert.equal(presenter.getState().statusCode, "display-setting-saved");
  assert.equal(localStore.customerDisplayReceiptQrEnabled, false);
  assert.equal(receiptQr.isEnabled(), false);
  assert.equal(item()?.value, false);
  assert.equal(item()?.isOfflineOverride, true);
  assert.equal(notified, 2);
  presenter.destroy();
});

test("会话失效时客显清屏发布连续失败会有界重试并触发原生安全清屏，且不阻塞内存会话失效", async () => {
  const display = new RecordingExternalDisplay();
  const invalidationCapture: { listener?: () => void } = {};
  const services = createTestComposition(databaseFor([]), {
    externalDisplay: display,
    captureInvalidation(listener) {
      invalidationCapture.listener = listener;
    },
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);
  assert.equal(display.snapshots.at(-1)?.mode, "cart");

  display.failNextPublishes = 3;
  invalidationCapture.listener?.();

  assert.throws(
    () => services.sales.createPresenter(),
    /CURRENT_CASHIER_REQUIRED/,
    "外屏 I/O 仍在处理时，可信收银员必须已同步失效",
  );
  await display.waitForForceBlank(1);

  assert.equal(display.failedPublishCalls, 3);
  assert.equal(display.forceBlankCalls, 1);
  assert.equal(display.disableCalls, 0);
  sales.destroy();
});

test("可信收银员登录后缓存当前门店广告，并只向客显发布本地素材 URI", async () => {
  const display = new RecordingExternalDisplay();
  const requestedUrls: string[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      // 登录后的后台促销刷新不是广告请求：不记录，让它安静失败（刷新器会吞掉）。
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        throw new Error("promotions are not part of this scenario");
      }
      requestedUrls.push(request.url);
      return {
        status: 200,
        data: {
          success: true,
          data: {
            storeCode: "S001",
            generatedAt: "2026-07-28T00:00:00.000Z",
            items: [
              {
                id: "ad-1",
                title: "Weekend",
                description: null,
                mediaType: "image",
                mediaUrl: "https://cdn.example.com/ad.png",
                thumbnailUrl: null,
                objectKey: "ads/ad.png",
                originalFileName: "ad.png",
                contentType: "image/png",
                fileSize: 1_024,
                effectiveStart: "2026-07-27T00:00:00.000Z",
                effectiveEnd: "2026-07-29T00:00:00.000Z",
                sortOrder: 0,
              },
            ],
          },
        } as T,
      };
    },
  };
  const advertisementCache: CustomerDisplayAdvertisementCachePort = {
    async cache(items) {
      return items.map((item) => ({
        ...item,
        localUri: "file:///cache/customer-display/ad.png",
      }));
    },
  };
  const services = createTestComposition(databaseFor([]), {
    advertisementCache,
    customerDisplayAdvertisementCacheRootUri:
      "file:///cache/customer-display/",
    externalDisplay: display,
    transport,
  });

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  await display.waitForCount(2);

  assert.deepEqual(requestedUrls, ["/api/v1/advertisements/active"]);
  assert.deepEqual(display.snapshots.at(-1)?.advert, {
    kind: "image",
    localUri: "file:///cache/customer-display/ad.png",
  });
  assert.doesNotMatch(
    JSON.stringify(display.snapshots.at(-1)),
    /cdn\.example\.com|cashier-session-secret/,
  );

  if (services.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  assert.equal(
    await services.customerDisplay.refreshAdvertisements(),
    "unchanged",
  );
  services.customerDisplay.stopAdvertisements();
});

test("没有收银员时客显只在收银员登录页在前台时播广告，离开登录页即停；读不到设备身份时不请求广告", async () => {
  const display = new RecordingExternalDisplay();
  let requests = 0;
  const services = createTestComposition(databaseFor([]), {
    advertisementCache: loginPageAdvertisementCache,
    customerDisplayAdvertisementCacheRootUri: "file:///cache/customer-display/",
    externalDisplay: display,
    transport: loginPageAdvertisementTransport(() => {
      requests += 1;
    }),
  });
  if (services.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  const customerDisplay = services.customerDisplay;
  try {
    // 只是启动完成（停在首页入口 / 订货页）：不拉广告，客显保持待机画面。
    await services.initialize();
    await settleLoginPageAdvertisements();
    assert.equal(requests, 0);
    assert.equal(display.snapshots.at(-1)?.advert, null);

    // 收银员登录页到前台：没有任何收银员登录，客显在空闲全屏位播横版广告。
    customerDisplay.setCashierLoginScreenActive(true);
    await waitForLoginPageAdvert(display, "land");
    assert.equal(requests, 1);
    assert.equal(display.snapshots.at(-1)?.mode, "idle");
    assert.equal(display.snapshots.at(-1)?.items.length, 0);

    // 离开登录页（回首页入口、去订货）：撤下广告。之后晚到的广告帧也上不了客显。
    customerDisplay.setCashierLoginScreenActive(false);
    await settleLoginPageAdvertisements();
    assert.equal(display.snapshots.at(-1)?.advert, null);
    await customerDisplay.advanceAdvertisement();
    assert.equal(display.snapshots.at(-1)?.advert, null);

    // 再回到登录页：接着播，清单还新鲜就不重新拉。
    customerDisplay.setCashierLoginScreenActive(true);
    await waitForLoginPageAdvert(display, "land");
    assert.equal(requests, 1);
  } finally {
    // 断言失败也要停掉广告定时器，否则测试进程不会退出。
    await services.shutdownBackgroundWork();
  }

  // 未注册 / 已锁定：读不到设备身份，登录页在前台也不请求广告。
  const unregisteredDisplay = new RecordingExternalDisplay();
  let unregisteredRequests = 0;
  const unregistered = createTestComposition(databaseFor([]), {
    advertisementCache: loginPageAdvertisementCache,
    customerDisplayAdvertisementCacheRootUri: "file:///cache/customer-display/",
    externalDisplay: unregisteredDisplay,
    transport: loginPageAdvertisementTransport(() => {
      unregisteredRequests += 1;
    }),
    deviceIdentity: () => null,
  });
  if (unregistered.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  try {
    await unregistered.initialize();
    unregistered.customerDisplay.setCashierLoginScreenActive(true);
    await settleLoginPageAdvertisements();
    assert.equal(unregisteredRequests, 0);
    assert.equal(
      unregisteredDisplay.snapshots.every((snapshot) => snapshot.advert === null),
      true,
    );
  } finally {
    await unregistered.shutdownBackgroundWork();
  }
});

test("收银页锁屏先清成待机画面，回到登录页后接着播广告且不带保留的购物车，重新登录后购物车回到客显", async () => {
  const display = new RecordingExternalDisplay();
  const invalidationCapture: { listener?: () => void } = {};
  let requests = 0;
  const services = createTestComposition(databaseFor([]), {
    advertisementCache: loginPageAdvertisementCache,
    customerDisplayAdvertisementCacheRootUri: "file:///cache/customer-display/",
    externalDisplay: display,
    transport: loginPageAdvertisementTransport(() => {
      requests += 1;
    }),
    captureInvalidation(listener) {
      invalidationCapture.listener = listener;
    },
  });
  if (services.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  const customerDisplay = services.customerDisplay;
  const last = () => display.snapshots.at(-1);

  try {
    await services.initialize();
    // 登录页登录，然后进入收银页（登录页离开前台）。
    customerDisplay.setCashierLoginScreenActive(true);
    await services.cashierSession.signIn("cashier");
    customerDisplay.setCashierLoginScreenActive(false);
    const sales = services.sales.createPresenter();
    sales.setQuery("930000000001");
    assert.equal(await sales.addLookupCode(), true);
    // 有收银员：离开登录页不影响广告。购物车有商品，收银右侧位播竖版。
    await waitForLoginPageAdvert(display, "port");
    assert.equal(last()?.mode, "cart");
    assert.equal(last()?.items.length, 1);

    // 收银页点锁屏：收银员失效，购物车保留（与 WPF 一致）。此刻登录页还没到前台，
    // 客显清成待机画面；清屏引起的广告位切换也不能把广告带回来。
    invalidationCapture.listener?.();
    assert.throws(
      () => services.sales.createPresenter(),
      /CURRENT_CASHIER_REQUIRED/,
    );
    await settleLoginPageAdvertisements();
    assert.equal(last()?.mode, "idle");
    assert.equal(last()?.items.length, 0);
    assert.equal(last()?.advert, null);

    // 平板回到登录页：接着播（不重新拉清单），空闲全屏位的横版，不带保留的购物车。
    const requestsBeforeLoginScreen = requests;
    customerDisplay.setCashierLoginScreenActive(true);
    await waitForLoginPageAdvert(display, "land");
    assert.equal(requests, requestsBeforeLoginScreen);
    assert.equal(last()?.items.length, 0);

    // 登录页期间继续轮播：每一帧都有广告、都不带购物车。
    const countBeforeRotation = display.snapshots.length;
    assert.equal(await customerDisplay.advanceAdvertisement(), true);
    for (const snapshot of display.snapshots.slice(countBeforeRotation - 1)) {
      assert.notEqual(snapshot.advert, null);
      assert.equal(snapshot.items.length, 0);
    }

    // 停在登录页时票据再次失效（例如 401）：广告不断，仍然不带购物车。
    invalidationCapture.listener?.();
    await settleLoginPageAdvertisements();
    assert.notEqual(last()?.advert, null);
    assert.equal(last()?.items.length, 0);

    // 重新登录：保留的购物车回到客显，广告回到收银右侧位。
    await services.cashierSession.signIn("cashier");
    await waitForLoginPageAdvert(display, "port");
    assert.equal(last()?.mode, "cart");
    assert.equal(last()?.items.length, 1);
    sales.destroy();
  } finally {
    // 断言失败也要停掉广告定时器，否则测试进程不会退出。
    await services.shutdownBackgroundWork();
  }
});

test("广告位随购物车变化：空闲播横版，加商品后立即换成竖版", async () => {
  const display = new RecordingExternalDisplay();
  const adItem = (id: string, sortOrder: number, orientation: string) => ({
    id,
    title: id,
    description: null,
    mediaType: "image",
    mediaUrl: `https://cdn.example.com/${id}.png`,
    thumbnailUrl: null,
    objectKey: `ads/${id}.png`,
    originalFileName: `${id}.png`,
    contentType: "image/png",
    fileSize: 1_024,
    effectiveStart: "2026-07-27T00:00:00.000Z",
    effectiveEnd: "2026-07-29T00:00:00.000Z",
    sortOrder,
    orientation,
  });
  const transport: HbposTransport = {
    async request<T>() {
      return {
        status: 200,
        data: {
          success: true,
          data: {
            storeCode: "S001",
            generatedAt: "2026-07-28T00:00:00.000Z",
            items: [adItem("land", 0, "landscape"), adItem("port", 1, "portrait")],
          },
        } as T,
      };
    },
  };
  const advertisementCache: CustomerDisplayAdvertisementCachePort = {
    async cache(items) {
      return items.map((item) => ({
        ...item,
        localUri: `file:///cache/customer-display/${item.id}.png`,
      }));
    },
  };
  const services = createTestComposition(databaseFor([]), {
    advertisementCache,
    customerDisplayAdvertisementCacheRootUri:
      "file:///cache/customer-display/",
    externalDisplay: display,
    transport,
  });
  const waitForAdvert = async (name: string) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (display.snapshots.at(-1)?.advert?.localUri.endsWith(`/${name}.png`)) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail(`advert ${name} was not published`);
  };

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  await waitForAdvert("land");

  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await waitForAdvert("port");
  assert.equal(display.snapshots.at(-1)?.mode, "cart");

  if (services.customerDisplay.status !== "available") {
    assert.fail("customer display should be available");
  }
  services.customerDisplay.stopAdvertisements();
  sales.destroy();
});

test("客显商品缩略图：先发无图快照，下载就绪后刷新为本地 file URI", async () => {
  const display = new RecordingExternalDisplay();
  const files = new MemoryProductImageFiles();
  const gate = deferredPromise<void>();
  files.beforeDownload = () => gate.promise;
  const services = createTestComposition(
    databaseFor([], { baseProductImage: "/media/milk.jpg" }),
    {
      externalDisplay: display,
      customerDisplayProductImages: {
        rootUri: PRODUCT_IMAGE_ROOT,
        files,
        apiBaseUrl: "https://api.example.com/",
      },
      sha256Hex: async (material) =>
        createHash("sha256").update(material).digest("hex"),
    },
  );

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);
  assert.equal(display.snapshots.at(-1)?.items[0]?.imageUri, undefined);

  const countBeforeReady = display.snapshots.length;
  gate.resolve();
  await display.waitForCount(countBeforeReady + 1);
  const withImage = display.snapshots.at(-1);
  assert.equal(withImage?.mode, "cart");
  assert.match(
    withImage?.items[0]?.imageUri ?? "",
    new RegExp(`^${PRODUCT_IMAGE_ROOT}[a-f0-9]{64}\\.jpg$`, "u"),
  );
  assert.deepEqual(files.downloads, ["https://api.example.com/media/milk.jpg"]);
  assert.doesNotMatch(
    JSON.stringify(withImage),
    /api\.example\.com|cashier-session-secret/,
  );

  sales.destroy();
});

test("客显商品缩略图：锁屏清屏后才完成的下载不会把购物车重新推回外屏", async () => {
  const display = new RecordingExternalDisplay();
  const invalidationCapture: { listener?: () => void } = {};
  const files = new MemoryProductImageFiles();
  const gate = deferredPromise<void>();
  files.beforeDownload = () => gate.promise;
  const services = createTestComposition(
    databaseFor([], { baseProductImage: "https://cdn.example.com/milk.png" }),
    {
      externalDisplay: display,
      captureInvalidation(listener) {
        invalidationCapture.listener = listener;
      },
      customerDisplayProductImages: {
        rootUri: PRODUCT_IMAGE_ROOT,
        files,
        apiBaseUrl: "https://api.example.com/",
      },
      sha256Hex: async (material) =>
        createHash("sha256").update(material).digest("hex"),
    },
  );

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);

  const countBeforeLock = display.snapshots.length;
  invalidationCapture.listener?.();
  await display.waitForCount(countBeforeLock + 1);
  const cleared = display.snapshots.at(-1);
  assert.equal(cleared?.mode, "idle");

  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(display.snapshots.at(-1), cleared, "锁屏后不应再有新快照");
  assert.equal(files.downloads.length, 1);
  sales.destroy();
});

test("客显商品缩略图：目录图片地址不可信或下载内容不是图片时快照保持无图", async () => {
  const display = new RecordingExternalDisplay();
  const files = new MemoryProductImageFiles();
  files.content = new TextEncoder().encode("<html>not an image</html>");
  const services = createTestComposition(
    databaseFor([], { baseProductImage: "https://cdn.example.com/milk.png" }),
    {
      externalDisplay: display,
      customerDisplayProductImages: {
        rootUri: PRODUCT_IMAGE_ROOT,
        files,
        apiBaseUrl: "https://api.example.com/",
      },
      sha256Hex: async (material) =>
        createHash("sha256").update(material).digest("hex"),
    },
  );

  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const sales = services.sales.createPresenter();
  sales.setQuery("930000000001");
  assert.equal(await sales.addLookupCode(), true);
  await display.waitForCount(2);
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(files.downloads.length, 1);
  assert.equal(
    display.snapshots.every((snapshot) =>
      snapshot.items.every((item) => item.imageUri === undefined),
    ),
    true,
  );
  assert.deepEqual(files.uris(), []);
  sales.destroy();
});

test("本地目录摘要只向具备下载权限的可信同店收银员公开", async () => {
  const summary: ActiveCatalogMetadata = {
    snapshotId: "catalog-active-1",
    catalogVersion: "catalog-v3",
    itemCount: 42,
    activatedAt: "2026-07-28T00:00:00.000Z",
  };
  const services = createTestComposition(
    databaseFor([], { activeCatalogMetadata: summary }),
    { cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION] },
  );
  await services.initialize();

  await assert.rejects(
    () => services.catalog.getCurrentCatalog({ storeCode: "S001" }),
    /CURRENT_CASHIER_REQUIRED/,
  );

  await services.cashierSession.signIn("cashier");
  assert.deepEqual(
    await services.catalog.getCurrentCatalog({ storeCode: "S001" }),
    summary,
  );
  await assert.rejects(
    () => services.catalog.getCurrentCatalog({ storeCode: "OTHER" }),
    /store/i,
  );

  const withoutPermission = createTestComposition(
    databaseFor([], { activeCatalogMetadata: summary }),
  );
  await withoutPermission.initialize();
  await withoutPermission.cashierSession.signIn("cashier");
  await assert.rejects(
    () => withoutPermission.catalog.getCurrentCatalog({ storeCode: "S001" }),
    /permission/i,
  );
});

test("下载期间会话失效会在激活前拒绝，既不覆盖 active 也不报告成功", async () => {
  let invalidate: (() => void) | undefined;
  let activations = 0;
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() { activations += 1; },
    }),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      captureInvalidation(listener) { invalidate = listener; },
      transport: await catalogDownloadTransport(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  await assert.rejects(
    () => services.catalog.downloadAndActivate({
      storeCode: "S001",
      onProgress(event) {
        if (event.step === "products" && event.percent === 100) {
          invalidate?.();
        }
      },
    }),
    /CURRENT_CASHIER_REQUIRED/,
  );
  assert.equal(activations, 0);
});

test("激活后没有同快照促销状态时返回告警，并仍返回新 active 目录摘要", async () => {
  const services = createTestComposition(
    databaseFor([]),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      transport: await catalogDownloadTransport(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const outcome = await services.catalog.downloadAndActivate({
    storeCode: "S001",
  });

  assert.deepEqual(outcome, {
    kind: "activated-with-warning",
    summary: {
      snapshotId: "test-id-1",
      catalogVersion: "catalog-v3",
      itemCount: 1,
      activatedAt: "2026-07-28T00:00:00.000Z",
    },
    warningCode: "catalog-runtime-reload-failed",
  });
});

test("激活后促销快照与目录不一致时返回告警", async () => {
  const services = createTestComposition(
    databaseFor([], {
      activeCatalogPromotions: {
        snapshotId: "another-active-snapshot",
        storeCode: "S001",
        promotions: [],
      },
    }),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      transport: await catalogDownloadTransport(),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const outcome = await services.catalog.downloadAndActivate({
    storeCode: "S001",
  });

  assert.equal(outcome.kind, "activated-with-warning");
  assert.equal(outcome.warningCode, "catalog-runtime-reload-failed");
});

test("运行时目录下载在旧后端 sync-plan 404 时回退首包固定版本 full", async () => {
  const services = createTestComposition(
    databaseFor([]),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      transport: await catalogDownloadTransport({ syncPlanStatus: 404 }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const outcome = await services.catalog.downloadAndActivate({
    storeCode: "S001",
  });

  assert.equal(outcome.kind, "activated-with-warning");
  assert.equal(outcome.summary.catalogVersion, "catalog-v3");
});

test("目录下载成功后刷新码冲突候选，扫码精确查询返回目录胜出项与其它商品", async () => {
  const conflict = (
    overrides: Partial<CatalogLookupItem>,
  ): CatalogLookupItem => ({
    storeCode: "S001",
    productCode: "P-1",
    referenceCode: null,
    displayName: "Milk",
    lookupCode: "930000000001",
    lookupCodeNormalized: "930000000001",
    itemNumber: "I-1",
    barcode: "930000000001",
    retailPrice: 1,
    priceSource: 2,
    priceSourceLabel: "set",
    quantityFactor: 1,
    updatedAt: "2026-07-28T00:00:00.000Z",
    rowVersion: "row-conflict",
    productImage: null,
    discountRate: null,
    isSpecialProduct: false,
    ...overrides,
  });
  let conflictRequests = 0;
  const services = createTestComposition(
    databaseFor([]),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      transport: await catalogDownloadTransport({
        codeConflicts: [
          conflict({}),
          conflict({
            productCode: "P-FLOWER",
            displayName: "flower",
            itemNumber: "FLW-1",
            retailPrice: 2.99,
            priceSource: 0,
            priceSourceLabel: "product",
          }),
        ],
        onCodeConflictsRequest: () => {
          conflictRequests += 1;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.deepEqual(
    (await services.catalog.findExactCandidates?.("930000000001"))?.map(
      (candidate) => candidate.productCode,
    ),
    ["P-1"],
  );

  await services.catalog.downloadAndActivate({ storeCode: "S001" });

  assert.equal(conflictRequests, 1);
  assert.deepEqual(
    (await services.catalog.findExactCandidates?.(" 930000000001 "))?.map(
      (candidate) => [candidate.productCode, candidate.retailPriceCents],
    ),
    [
      ["P-1", 100],
      ["P-FLOWER", 299],
    ],
  );
});

test("旧服务端没有码冲突接口时目录下载结果不变", async () => {
  let conflictRequests = 0;
  const services = createTestComposition(
    databaseFor([]),
    {
      cashierPermissions: [CATALOG_DOWNLOAD_PERMISSION],
      transport: await catalogDownloadTransport({
        codeConflicts: "legacy-404",
        onCodeConflictsRequest: () => {
          conflictRequests += 1;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  const outcome = await services.catalog.downloadAndActivate({
    storeCode: "S001",
  });

  assert.equal(conflictRequests, 1);
  assert.equal(outcome.summary.catalogVersion, "catalog-v3");
  assert.equal(outcome.summary.itemCount, 1);
  assert.deepEqual(
    (await services.catalog.findExactCandidates?.("930000000001"))?.map(
      (candidate) => candidate.productCode,
    ),
    ["P-1"],
  );
});

test("套装码清单：后台拉回来后查得到是哪个子项，订单上传带上子项编号；runtime 关闭时叫停", async () => {
  const listRequests: HbposTransportRequest[] = [];
  const uploads: unknown[] = [];
  // 上传前会核对编号格式和每一行的来源，示例小票的假编号过不了。
  const cashOrder = lastCashOrder();
  const order: LocalOrder = {
    ...cashOrder,
    orderGuid: "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d01",
    lines: cashOrder.lines.map((line) => ({
      ...line,
      lineId: "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d02",
      syncProvenance: { referenceCode: null, priceSource: 1 },
    })),
    tenders: cashOrder.tenders.map((tender) => ({
      ...tender,
      tenderGuid: "018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d03",
    })),
  };
  const respond = <T>(data: unknown) => ({
    status: 200,
    data: { success: true, data } as T,
  });
  const services = createTestComposition(
    databaseFor([], {
      lastOrder: order,
      dailyCloseUploads: new MemoryDailyCloseUploadRepository(
        new MemoryDailyCloseRepository(),
      ),
      orderSyncLeases: [
        {
          messageId: "message-1",
          aggregateId: order.orderGuid,
          kind: "order-sync",
          payloadJson: JSON.stringify({ orderGuid: order.orderGuid }),
          attemptCount: 1,
          leaseId: "lease-1",
        },
      ],
    }),
    {
      transport: {
        async request<T>(request: HbposTransportRequest) {
          if (request.url === "/api/v1/catalog/sellable-items/set-codes") {
            listRequests.push(request);
            return respond<T>({
              storeCode: "S001",
              version: "v1",
              changed: true,
              items: [
                {
                  lookupCode: "930000000001",
                  productCode: "P-1",
                  setCodeId: "CHILD-1",
                  setItemNumber: "KI-01",
                },
              ],
            });
          }
          if (request.url === "/api/v1/orders/sync") {
            uploads.push(request.data);
            return respond<T>({
              orderGuid: order.orderGuid,
              accepted: true,
              alreadySynced: false,
            });
          }
          throw new HbposApiError("not used", { kind: "http", status: 404 });
        },
      },
    },
  );
  await services.initialize();
  const line = {
    lookupCode: "930000000001",
    productCode: "P-1",
    referenceCode: null,
    manualPrice: false,
  };
  assert.equal(await services.catalog.findSetSale?.(line), null);

  await services.setCodeSync.requestSync();

  assert.deepEqual(await services.catalog.findSetSale?.(line), {
    kind: "child",
    itemNumber: "KI-01",
  });
  await services.sync.requestDrain();
  const [upload] = uploads as readonly { lines: readonly object[] }[];
  assert.equal(
    (upload?.lines[0] as { setCodeId?: string } | undefined)?.setCodeId,
    "CHILD-1",
  );

  await services.shutdownBackgroundWork();
  assert.deepEqual(
    listRequests.map((request) => request.signal?.aborted),
    [true],
  );
});

test("settings 与维护页共享目录重载告警，已切换目录保持可用", async () => {
  const cases: readonly Readonly<{
    name: string;
    database: NonNullable<Parameters<typeof databaseFor>[1]>;
  }>[] = [
    { name: "missing", database: {} },
    {
      name: "fallback",
      database: {
        onActivePromotionsLoad() {
          throw new Error("promotion reload failed");
        },
      },
    },
    {
      name: "mismatch",
      database: {
        activeCatalogPromotions: {
          snapshotId: "other-snapshot",
          storeCode: "S001",
          promotions: [],
        },
      },
    },
  ];

  for (const scenario of cases) {
    let activations = 0;
    const services = createTestComposition(
      databaseFor([], {
        ...scenario.database,
        onCatalogActivate() { activations += 1; },
      }),
      {
        cashierPermissions: [
          SETTINGS_VIEW_PERMISSION,
          SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
        ],
        settings: settingsRuntimeConfiguration(),
        transport: await catalogDownloadTransport(),
      },
    );
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    assert.equal("createPresenter" in services.settings, true, scenario.name);
    if (!("createPresenter" in services.settings)) continue;
    const presenter = services.settings.createPresenter();
    await presenter.load();
    await presenter.downloadCatalog();

    assert.equal(activations, 1, scenario.name);
    assert.equal(
      presenter.getState().statusCode,
      "catalog-downloaded",
      scenario.name,
    );
    assert.equal(
      presenter.getState().catalogRefresh.kind,
      "warning",
      scenario.name,
    );
    assert.equal(
      services.catalogRefresh.getState().kind,
      "warning",
      scenario.name,
    );
  }
});

test("销毁 settings 页面后目录继续刷新，重新进入仍可读取完成状态", async () => {
  let activateCount = 0;
  let discardCount = 0;
  let promotionsEntered!: () => void;
  let releasePromotions!: () => void;
  const entered = new Promise<void>((resolve) => { promotionsEntered = resolve; });
  const release = new Promise<void>((resolve) => { releasePromotions = resolve; });
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() { activateCount += 1; },
      onCatalogDiscard() { discardCount += 1; },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      ],
      settings: settingsRuntimeConfiguration(),
      transport: await catalogDownloadTransport({
        beforePromotions: async () => {
          promotionsEntered();
          await release;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  const download = presenter.downloadCatalog();
  await entered;
  presenter.destroy();
  assert.equal(services.catalogRefresh.getState().kind, "running");
  releasePromotions();
  await download;

  assert.equal(activateCount, 1);
  assert.equal(discardCount, 0);
  assert.equal(services.catalogRefresh.getState().kind, "warning");

  const reopened = services.settings.createPresenter();
  assert.equal(reopened.getState().catalogRefresh.kind, "warning");
  await reopened.load();
  assert.equal(reopened.getState().catalog.snapshotId, "test-id-1");
  reopened.destroy();
});

test("设置中确认重置后改由共享后台任务执行，离页不会中止且返回仍见结果", async () => {
  let activateCount = 0;
  let discardCount = 0;
  let promotionsEntered!: () => void;
  let releasePromotions!: () => void;
  const entered = new Promise<void>((resolve) => {
    promotionsEntered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releasePromotions = resolve;
  });
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() {
        activateCount += 1;
      },
      onCatalogDiscard() {
        discardCount += 1;
      },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_CATALOG_RESET_PERMISSION,
      ],
      settings: settingsRuntimeConfiguration(),
      transport: await catalogDownloadTransport({
        beforePromotions: async () => {
          promotionsEntered();
          await release;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  assert.equal(presenter.requestCatalogReset(), true);
  const reset = presenter.confirmDangerousAction();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(services.catalogRefresh.getState().kind, "running");
  await entered;
  presenter.destroy();

  releasePromotions();
  await reset;

  assert.equal(activateCount, 1);
  assert.equal(discardCount, 0);
  assert.equal(services.catalogRefresh.getState().kind, "warning");
  const reopened = services.settings.createPresenter();
  assert.equal(reopened.getState().catalogRefresh.kind, "warning");
  await reopened.load();
  assert.equal(reopened.getState().catalog.snapshotId, "test-id-1");
  reopened.destroy();
});

test("settings 与目录维护入口加入同一后台任务且只激活一次", async () => {
  let activateCount = 0;
  let promotionsEntered!: () => void;
  let releasePromotions!: () => void;
  const entered = new Promise<void>((resolve) => {
    promotionsEntered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releasePromotions = resolve;
  });
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() { activateCount += 1; },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      ],
      settings: settingsRuntimeConfiguration(),
      transport: await catalogDownloadTransport({
        beforePromotions: async () => {
          promotionsEntered();
          await release;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const settingsPresenter = services.settings.createPresenter();
  await settingsPresenter.load();

  const settingsDownload = settingsPresenter.downloadCatalog();
  await entered;
  const maintenanceJoin = services.catalogRefresh.start({
    storeCode: "S001",
    execute: ({ signal, onProgress }) =>
      services.catalog.downloadAndActivate({
        storeCode: "S001",
        signal,
        onProgress,
      }),
  });
  assert.equal(services.catalogRefresh.getState().kind, "running");

  releasePromotions();
  await Promise.all([settingsDownload, maintenanceJoin]);

  assert.equal(activateCount, 1);
  assert.equal(services.catalogRefresh.getState().kind, "warning");
  settingsPresenter.destroy();
});

test("runtime 关闭会取消并等待后台目录清理后再结束", async () => {
  let activateCount = 0;
  let discardCount = 0;
  let promotionsEntered!: () => void;
  let releasePromotions!: () => void;
  const entered = new Promise<void>((resolve) => {
    promotionsEntered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releasePromotions = resolve;
  });
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() { activateCount += 1; },
      onCatalogDiscard() { discardCount += 1; },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      ],
      settings: settingsRuntimeConfiguration(),
      transport: await catalogDownloadTransport({
        beforePromotions: async () => {
          promotionsEntered();
          await release;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  const download = presenter.downloadCatalog();
  await entered;
  let shutdownFinished = false;
  const shutdown = services.shutdownBackgroundWork().then(() => {
    shutdownFinished = true;
  });
  await Promise.resolve();
  assert.equal(shutdownFinished, false);

  releasePromotions();
  await Promise.all([download, shutdown]);

  assert.equal(activateCount, 0);
  assert.equal(discardCount, 1);
  assert.equal(services.catalogRefresh.getState().kind, "idle");
  presenter.destroy();
});

test("共享挂单发布只在可信登录期间周期运行，并在会话失效及 runtime 关闭时停止", async () => {
  let publicationRuns = 0;
  let intervalTask: (() => void) | null = null;
  let cancelled = 0;
  let invalidate!: () => void;
  const database = databaseFor([]);
  const baseQueue = database.sharedHeldOrderPublicationQueue();
  Object.assign(database, {
    sharedHeldOrderPublicationQueue: () => ({
      ...baseQueue,
      async listNeedsEvaluation() {
        publicationRuns += 1;
        return [];
      },
    }),
  });
  const services = createTestComposition(database, {
    captureInvalidation(listener) {
      invalidate = listener;
    },
    sharedHeldOrderPublicationScheduler: {
      every(intervalMs, task) {
        assert.equal(intervalMs, 10_000);
        intervalTask = task;
        return () => {
          cancelled += 1;
          intervalTask = null;
        };
      },
    },
  });

  await services.initialize();
  assert.equal(publicationRuns, 0, "无可信收银员时不能调用共享 API");

  await services.cashierSession.signIn("cashier-1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publicationRuns, 1);
  (intervalTask as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publicationRuns, 2);

  invalidate();
  assert.equal(cancelled, 1);
  (intervalTask as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publicationRuns, 2);

  await services.cashierSession.signIn("cashier-2");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publicationRuns, 3);
  const staleTick = intervalTask;
  await services.shutdownBackgroundWork();
  assert.equal(cancelled, 2);
  (staleTick as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(publicationRuns, 3);
});

test("settings 目录下载绑定原 cashier lease，换班到同店身份也不能激活", async () => {
  let activateCount = 0;
  let discardCount = 0;
  let promotionsEntered!: () => void;
  let releasePromotions!: () => void;
  const entered = new Promise<void>((resolve) => { promotionsEntered = resolve; });
  const release = new Promise<void>((resolve) => { releasePromotions = resolve; });
  const services = createTestComposition(
    databaseFor([], {
      onCatalogActivate() { activateCount += 1; },
      onCatalogDiscard() { discardCount += 1; },
    }),
    {
      cashierPermissions: [
        SETTINGS_VIEW_PERMISSION,
        SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
      ],
      settings: settingsRuntimeConfiguration(),
      transport: await catalogDownloadTransport({
        beforePromotions: async () => {
          promotionsEntered();
          await release;
        },
      }),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier-1");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  const download = presenter.downloadCatalog();
  await entered;
  await services.cashierSession.signIn("cashier-2");
  releasePromotions();
  await download;

  assert.equal(activateCount, 0);
  assert.equal(discardCount, 1);
});

test("日结只使用可信收银员作用域，先耐久归档再通过同一打印适配器输出 ESC/POS", async () => {
  const printed: Readonly<{
    jobId: string;
    bytes: Uint8Array;
  }>[] = [];
  const dailyClose = new MemoryDailyCloseRepository();
  const services = createTestComposition(
    databaseFor([], { dailyClose }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.DailyClose.View",
        "Permissions.PosTerminal.DailyClose.Save",
        "Permissions.PosTerminal.DailyClose.Reprint",
      ],
      onPrint(jobId, bytes) {
        printed.push({ jobId, bytes });
      },
    },
  );
  await services.initialize();

  assert.throws(
    () => services.dailyClose.createPresenter(),
    /CURRENT_CASHIER_REQUIRED/,
  );
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  assert.equal(presenter.getState().summary?.storeCode, "S001");
  assert.equal(presenter.setCount(100, 10), true);
  await presenter.saveAndPrint();

  assert.equal(dailyClose.saved.length, 1);
  assert.equal(dailyClose.saved[0]?.archive.storeCode, "S001");
  assert.equal(dailyClose.saved[0]?.archive.deviceCode, "IPAD-1");
  assert.equal(dailyClose.saved[0]?.archive.savedCashierId, "cashier-1");
  assert.equal(presenter.getState().statusCode, "saved-printed");
  // 日结单打完驱动自动切纸，现金单作为第二个任务单独出一张（对齐 WPF #478）。
  assert.equal(printed.length, 2);
  assert.match(printed[0]?.jobId ?? "", /^daily-close:/);
  assert.match(printed[1]?.jobId ?? "", /^daily-close-cash-slip:/);
  for (const item of printed) {
    assert.deepEqual([...item.bytes.slice(-3)], [0x1d, 0x56, 0x00]);
  }
  assert.match(new TextDecoder().decode(printed[1]?.bytes), /CASH SLIP/);
  // 这里 closeId 是测试默认的非 GUID（test-id-N）：取不出可靠短码，Archive 保持原文字、不印条码（GS k）。
  for (const item of printed) {
    assert.equal(countByteSequence(item.bytes, [0x1d, 0x6b]), 0);
    assert.match(new TextDecoder().decode(item.bytes), /Archive: test-id-\d+/);
  }
  presenter.destroy();
});

function countByteSequence(bytes: Uint8Array, pattern: readonly number[]): number {
  let count = 0;
  for (let start = 0; start + pattern.length <= bytes.length; start += 1) {
    if (pattern.every((value, offset) => bytes[start + offset] === value)) count += 1;
  }
  return count;
}

test("日结单与现金单在 closeId 是 GUID 时 Archive 行改印 8 位短码，并各带一条 Code128 条码（GS k 73），条码在切纸之前", async () => {
  const printed: Readonly<{ jobId: string; bytes: Uint8Array }>[] = [];
  const dailyClose = new MemoryDailyCloseRepository();
  const services = createTestComposition(
    databaseFor([], { dailyClose }),
    {
      cashierPermissions: [
        "Permissions.PosTerminal.DailyClose.View",
        "Permissions.PosTerminal.DailyClose.Save",
        "Permissions.PosTerminal.DailyClose.Reprint",
      ],
      createId: uuidFactory(),
      onPrint(jobId, bytes) {
        printed.push({ jobId, bytes });
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  assert.equal(presenter.setCount(100, 10), true);
  await presenter.saveAndPrint();

  const closeId = dailyClose.saved[0]?.archive.closeId ?? "";
  assert.match(closeId, /^00000000-0000-4000-8000-\d{12}$/);
  assert.equal(presenter.getState().statusCode, "saved-printed");
  assert.equal(printed.length, 2);
  for (const item of printed) {
    const text = new TextDecoder().decode(item.bytes);
    // 恰好一条条码；Archive 行是 8 位短码（GUID 前 8 位），整串 GUID 不再出现在小票上。
    assert.equal(countByteSequence(item.bytes, [0x1d, 0x6b, 73]), 1);
    assert.match(text, /Archive: 00000000\n/);
    assert.equal(text.includes(closeId), false);
    // 条码居中，结束后恢复左对齐；条码之后仍以走纸 + 切纸结尾。
    assert.equal(countByteSequence(item.bytes, [0x1b, 0x61, 0x01]), 2);
    assert.equal(countByteSequence(item.bytes, [0x1b, 0x61, 0x00]), 1);
    assert.deepEqual([...item.bytes.slice(-3)], [0x1d, 0x56, 0x00]);
  }
  presenter.destroy();
});

test("日结保存打印与补打不看「自动打印」开关：关着也照常出票", async () => {
  const printed: string[] = [];
  const dailyClose = new MemoryDailyCloseRepository();
  const services = createTestComposition(
    databaseFor([], {
      dailyClose,
      receiptSettingsRepository: receiptProfileRepository({
        ...BASE_RECEIPT_SETTINGS,
        printEnabled: false,
      }),
    }),
    {
      cashierPermissions: GUID_PERMISSIONS,
      onPrint: (jobId) => printed.push(jobId),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  assert.equal(presenter.setCount(100, 10), true);

  await presenter.saveAndPrint();
  assert.equal(presenter.getState().statusCode, "saved-printed");
  assert.equal(printed.length, 2);

  await presenter.reprintSelected();
  assert.equal(presenter.getState().statusCode, "reprint-printed");
  assert.equal(printed.length, 4);
  presenter.destroy();
});

test("日结打印失败区分原因：没选打印机不碰硬件，连不上时保留原始错误", async () => {
  const connects: string[] = [];
  const printed: string[] = [];
  const run = async (
    settings: ReceiptPrinterSettings,
    connectError?: Error,
  ): Promise<string | null> => {
    const services = createTestComposition(
      databaseFor([], {
        dailyClose: new MemoryDailyCloseRepository(),
        receiptSettingsRepository: receiptProfileRepository(settings),
      }),
      {
        cashierPermissions: GUID_PERMISSIONS,
        onPrint: (jobId) => printed.push(jobId),
        onConnect(peripheralId) {
          connects.push(peripheralId);
          if (connectError) throw connectError;
        },
      },
    );
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    connects.length = 0;
    const presenter = services.dailyClose.createPresenter();
    await presenter.load();
    assert.equal(presenter.setCount(100, 10), true);
    await presenter.saveAndPrint();
    const { statusCode } = presenter.getState();
    presenter.destroy();
    return statusCode;
  };

  assert.equal(
    await run({ ...BASE_RECEIPT_SETTINGS, peripheralId: null }),
    "saved-printer-not-selected",
  );
  assert.deepEqual(connects, []);

  // 中心日志里要能看到原始错误码，才分得清超时、被占用还是蓝牙没开。
  const logged: ApplicationLogDraft[] = [];
  const uninstall = installSwallowedErrorSink((draft) => logged.push(draft));
  try {
    assert.equal(
      await run(
        BASE_RECEIPT_SETTINGS,
        Object.assign(new Error("timed out"), { code: "PRINTER_CONNECT_TIMEOUT" }),
      ),
      "saved-printer-connect-failed",
    );
  } finally {
    uninstall();
  }
  const failure = logged.find((draft) => draft.category === "daily-close.diagnostic");
  assert.equal(failure?.properties?.errorCode, "saved-printer-connect-failed");
  assert.match((failure?.error as Error).message, /PRINTER_CONNECT_TIMEOUT/);
  assert.deepEqual(connects, ["printer-1"]);
  assert.deepEqual(printed, []);
});

/** 轮询等待后台唤醒的上传把日结推进到目标状态；超时说明保存后没有唤醒上传。 */
async function waitForDailyCloseState(
  uploads: MemoryDailyCloseUploadRepository,
  closeId: string,
  expected: DailyCloseUploadState,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (uploads.stateOf(closeId) === expected) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(uploads.stateOf(closeId), expected, "保存日结后应由唤醒的协调器完成上传");
}

const GUID_PERMISSIONS = [
  "Permissions.PosTerminal.DailyClose.View",
  "Permissions.PosTerminal.DailyClose.Save",
  "Permissions.PosTerminal.DailyClose.Reprint",
] as const;

function uuidFactory(): () => string {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
}

test("日结保存成功后唤醒同步协调器：只按当前终端范围上传到 POST /api/v1/daily-closes/sync，请求通过服务端校验", async () => {
  const dailyClose = new MemoryDailyCloseRepository();
  const uploads = new MemoryDailyCloseUploadRepository(dailyClose);
  const requests: HbposTransportRequest[] = [];
  const services = createTestComposition(
    databaseFor([], { dailyClose, dailyCloseUploads: uploads }),
    {
      cashierPermissions: GUID_PERMISSIONS,
      createId: uuidFactory(),
      transport: {
        async request(input: HbposTransportRequest) {
          requests.push(input);
          return {
            status: 200,
            data: { accepted: true, alreadySynced: false, replacedPlaceholder: false },
          };
        },
      } as HbposTransport,
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  assert.equal(presenter.setCount(100, 10), true);
  await presenter.saveAndPrint();
  // 这里刻意不手动触发 drain：上传必须由保存路径里的“唤醒协调器”自己完成（保存本身不等待上传）。
  const closeId = dailyClose.saved[0]?.archive.closeId ?? "";
  await waitForDailyCloseState(uploads, closeId, "synced");

  const uploaded = requests.filter(
    (request) => request.url === "/api/v1/daily-closes/sync",
  );
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0]?.method, "POST");
  const body = uploaded[0]?.data as Record<string, unknown>;
  assert.equal(body.dailyCloseGuid, closeId);
  assert.equal(body.clientKind, "Ipad");
  assert.equal(body.appVersion, "0.1.0-test");
  assert.equal(body.storeCode, "S001");
  assert.equal(body.deviceCode, "IPAD-1");
  assert.deepEqual(
    validateAgainstServerRules(body, { storeCode: "S001", deviceCode: "IPAD-1" }),
    { ok: true },
  );
  assert.equal(uploads.stateOf(closeId), "synced");
  // 上传范围固定为组合根里的可信终端，不接受调用方传入。
  assert.deepEqual(uploads.listDueScopes[0], { storeCode: "S001", deviceCode: "IPAD-1" });
  presenter.destroy();
});

test("日结 id 不是 GUID 时不发请求，直接标记 skipped", async () => {
  const dailyClose = new MemoryDailyCloseRepository();
  const uploads = new MemoryDailyCloseUploadRepository(dailyClose);
  const requests: HbposTransportRequest[] = [];
  const services = createTestComposition(
    databaseFor([], { dailyClose, dailyCloseUploads: uploads }),
    {
      cashierPermissions: GUID_PERMISSIONS,
      transport: {
        async request(input: HbposTransportRequest) {
          requests.push(input);
          return { status: 200, data: { accepted: true } };
        },
      } as HbposTransport,
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  presenter.setCount(100, 10);
  await presenter.saveAndPrint();
  await services.sync.requestDrain();

  const closeId = dailyClose.saved[0]?.archive.closeId ?? "";
  assert.match(closeId, /^test-id-/);
  assert.equal(uploads.stateOf(closeId), "skipped");
  assert.equal(
    requests.some((request) => request.url === "/api/v1/daily-closes/sync"),
    false,
  );
  presenter.destroy();
});

test("唤醒同步协调器同步抛出或异步拒绝，都不会让“日结已保存”变成失败", async (context) => {
  for (const scenario of [
    {
      name: "同步抛出",
      requestDrain: () => {
        throw new Error("drain unavailable");
      },
    },
    {
      name: "异步拒绝",
      requestDrain: () => Promise.reject(new Error("drain rejected")),
    },
  ]) {
    await context.test(scenario.name, async () => {
      const dailyClose = new MemoryDailyCloseRepository();
      const services = createTestComposition(
        databaseFor([], { dailyClose }),
        { cashierPermissions: GUID_PERMISSIONS, createId: uuidFactory() },
      );
      await services.initialize();
      await services.cashierSession.signIn("cashier");
      const presenter = services.dailyClose.createPresenter();
      await presenter.load();
      presenter.setCount(100, 10);
      const wake = mock.method(
        PosSyncCoordinator.prototype,
        "requestDrain",
        scenario.requestDrain as unknown as PosSyncCoordinator["requestDrain"],
      );
      try {
        await presenter.saveAndPrint();
        // 让可能的未处理拒绝有机会冒出来（若实现没有吞掉，测试进程会因 unhandledRejection 失败）。
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.ok(wake.mock.callCount() >= 1, "保存成功后确实唤醒了协调器");
      } finally {
        wake.mock.restore();
      }

      assert.equal(dailyClose.saved.length, 1, "日结已耐久归档");
      assert.equal(presenter.getState().statusCode, "saved-printed");
      presenter.destroy();
    });
  }
});

test("换店凭据提交并 reload 后废弃旧 cashier/cart，提交前失败不误杀", async (context) => {
  const activationCode =
    "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ";
  const cases = [
    { name: "正常 reload", afterCommit: "success" },
    { name: "重新注册失败", afterCommit: "reregister-failed" },
  ] as const;

  for (const scenario of cases) {
    await context.test(scenario.name, async (scenarioContext) => {
      let reregisterCalls = 0;
      let reloadCalls = 0;
      const secureStore = new InMemorySecureStore();
      const installation = new InstallationIdentityStore(
        secureStore,
        () => "INSTALL-001",
      );
      const credentials = new DeviceCredentialStore(secureStore);
      await credentials.save({
        deviceCode: "IPAD-1",
        storeCode: "S001",
        hardwareId: "INSTALL-001",
        authorizationCode: "old-device-secret",
      });
      const api: DeviceSessionApi = {
        async register() {
          throw new Error("not used");
        },
        async verify() {
          throw new Error("not used");
        },
        async reregister() {
          throw new Error("not used");
        },
        async rebindActivationCode() {
          reregisterCalls += 1;
          if (scenario.afterCommit === "reregister-failed") {
            throw new Error("reregister failed before credentials save");
          }
          return {
            deviceCode: "IPAD-2",
            storeCode: "S002",
            deviceStatus: 1,
            isAllowed: true,
            reasonCode: "ACTIVATED",
            authorizationCode: "new-device-secret",
          };
        },
      };
      const coordinator = new DeviceSessionCoordinator(
        api,
        installation,
        credentials,
      );
      const settings = settingsRuntimeConfiguration();
      const services = createTestComposition(databaseFor([]), {
        appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
        cashierPermissions: [
          SETTINGS_VIEW_PERMISSION,
          SETTINGS_DEVICE_REGISTRATION_PERMISSION,
        ],
        settings: {
          ...settings,
          device: {
            previewActivationCode: async () => ({
              isAllowed: true,
              storeCode: "S002",
              storeName: "Target store",
              deviceSystem: "iPadOS",
              expiresAtUtc: "2026-08-28T00:00:00.000Z",
            }),
            reregister: async (request, signal, onCredentialsCommitted) => {
              await reregisterSettingsDevice(
                request,
                signal,
                (nextRequest, markCommitted) =>
                  coordinator.rebindActivationCode(nextRequest, markCommitted),
                onCredentialsCommitted,
              );
            },
            resetRegistration: async () => "completed",
          },
          runtimeReload: {
            reload: async () => {
              reloadCalls += 1;
            },
          },
        },
      });
      scenarioContext.after(() => services.shutdownBackgroundWork());
      await services.initialize();
      await services.cashierSession.signIn("cashier");
      assert.equal("createPresenter" in services.settings, true);
      if (!("createPresenter" in services.settings)) return;
      const presenter = services.settings.createPresenter();
      await presenter.load();
      presenter.setDeviceActivationCode(activationCode);
      await presenter.previewDeviceReregistration();
      await presenter.requestDeviceReregistration();
      assert.equal(
        presenter.getState().confirmation?.kind,
        "reregister-device",
      );
      await presenter.confirmDangerousAction();

      if (scenario.afterCommit === "reregister-failed") {
        assert.equal(
          presenter.getState().statusCode,
          "device-reregister-failed",
        );
        assert.equal(reregisterCalls, 1);
        assert.equal(reloadCalls, 0);
        assert.doesNotThrow(() => services.dailyClose.createPresenter());
        return;
      }

      assert.equal(
        presenter.getState().statusCode,
        "device-reregister-started",
      );
      await presenter.confirmDangerousAction();
      assert.equal(reregisterCalls, 1);
      assert.equal(reloadCalls, 1);

      assert.equal(
        await coordinator.getRequestHeaders().then((headers) =>
          headers?.["X-HBPOS-Store-Code"],
        ),
        "S002",
      );
      assert.throws(
        () => services.dailyClose.createPresenter(),
        /CURRENT_CASHIER_REQUIRED/,
      );
    });
  }
});

test("换店已提交但 reload 失败时持续封锁旧 runtime 写入", async () => {
  const activationCode =
    "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ";
  const transition = new UpdateTransitionLeaseCoordinator();
  const reloadAttempted = deferred<void>();
  let reregisterCalls = 0;
  let reloadCalls = 0;
  const secureStore = new InMemorySecureStore();
  const installation = new InstallationIdentityStore(
    secureStore,
    () => "INSTALL-001",
  );
  const credentials = new DeviceCredentialStore(secureStore);
  const lockStore = new DeviceLockStore(secureStore);
  const pendingRegistration = new PendingDeviceRegistrationStore(secureStore);
  const pendingActivation = new PendingDeviceActivationCodeStore(secureStore);
  pendingRegistration.clear = async () => {
    throw new Error("post-save pending registration clear failed");
  };
  await credentials.save({
    deviceCode: "IPAD-1",
    storeCode: "S001",
    hardwareId: "INSTALL-001",
    authorizationCode: "old-device-secret",
  });
  const coordinator = new DeviceSessionCoordinator(
    {
      async register() { throw new Error("not used"); },
      async verify() { throw new Error("not used"); },
      async reregister() { throw new Error("not used"); },
      async rebindActivationCode() {
        reregisterCalls += 1;
        return {
          deviceCode: "IPAD-2",
          storeCode: "S002",
          deviceStatus: 1,
          isAllowed: true,
          reasonCode: "ACTIVATED",
          authorizationCode: "new-device-secret",
        };
      },
    },
    installation,
    credentials,
    lockStore,
    pendingRegistration,
    undefined,
    pendingActivation,
  );
  const settings = settingsRuntimeConfiguration();
  const services = createTestComposition(databaseFor([]), {
    appUpdateTransition: transition,
    cashierPermissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_DEVICE_REGISTRATION_PERMISSION,
    ],
    settings: {
      ...settings,
      device: {
        previewActivationCode: async () => ({
          isAllowed: true,
          storeCode: "S002",
          storeName: "Target store",
          deviceSystem: "iPadOS",
          expiresAtUtc: "2026-08-28T00:00:00.000Z",
        }),
        reregister: async (request, signal, onCredentialsCommitted) => {
          await reregisterSettingsDevice(
            request,
            signal,
            (nextRequest, markCommitted) =>
              coordinator.rebindActivationCode(nextRequest, markCommitted),
            onCredentialsCommitted,
          );
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          reloadCalls += 1;
          reloadAttempted.resolve();
          throw new Error("runtime reload failed");
        },
      },
    },
  });

  try {
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    const sales = services.sales.createPresenter();
    sales.setQuery("930000000001");
    assert.equal("createPresenter" in services.settings, true);
    if (!("createPresenter" in services.settings)) return;
    const presenter = services.settings.createPresenter();
    await presenter.load();
    presenter.setDeviceActivationCode(activationCode);
    await presenter.previewDeviceReregistration();
    await presenter.requestDeviceReregistration();

    let confirmationSettled = false;
    const confirmation = presenter.confirmDangerousAction();
    void confirmation.then(
      () => { confirmationSettled = true; },
      () => { confirmationSettled = true; },
    );
    await reloadAttempted.promise;
    await new Promise<void>((resolve) => { setImmediate(resolve); });

    assert.equal(confirmationSettled, false);
    assert.equal(transition.isTransitionActive(), true);
    assert.equal(presenter.getState().busy, true);
    assert.equal(
      presenter.getState().statusCode,
      "device-reregister-restart-required",
    );
    await presenter.confirmDangerousAction();
    assert.equal(reregisterCalls, 1);
    assert.equal(reloadCalls, 1);
    assert.equal(
      await coordinator.getRequestHeaders().then((headers) =>
        headers?.["X-HBPOS-Store-Code"],
      ),
      "S002",
    );
    assert.equal(await sales.addLookupCode(), false);
    assert.throws(
      () => services.dailyClose.createPresenter(),
      /CURRENT_CASHIER_REQUIRED/,
    );
    await assert.rejects(
      services.sync.requestDrain(),
      (error: unknown) =>
        error instanceof Error &&
        (error as Error & { code?: string }).code ===
          UPDATE_TRANSITION_IN_PROGRESS,
    );
    sales.destroy();
    presenter.destroy();
  } finally {
    // terminal fence 故意让 catalog exclusive 永不完成；真实进程由 reload/restart
    // 丢弃整个 runtime，测试只触发同步退订和 timer 清理，不能等待该 fence。
    void services.shutdownBackgroundWork();
  }
});

test("初始化失败收尾后解除 device scope listener，不让重试 runtime 重复失效", async () => {
  let oldClearCalls = 0;
  let retryClearCalls = 0;
  const failed = createTestComposition(
    databaseFor([], {
      heldOrderRecords: {
        async getTerminalFence() {
          throw new Error("terminal fence initialization failed");
        },
      },
    }),
    { onClearAuthorization: () => { oldClearCalls += 1; } },
  );
  await assert.rejects(
    () => failed.initialize(),
    /terminal fence initialization failed/,
  );
  await failed.cashierSession.signIn("old-cashier");
  oldClearCalls = 0;

  const retry = createTestComposition(databaseFor([]), {
    onClearAuthorization: () => { retryClearCalls += 1; },
  });
  await retry.initialize();
  await retry.cashierSession.signIn("retry-cashier");

  const secureStore = new InMemorySecureStore();
  const installation = new InstallationIdentityStore(
    secureStore,
    () => "INSTALL-001",
  );
  const credentials = new DeviceCredentialStore(secureStore);
  await credentials.save({
    deviceCode: "IPAD-1",
    storeCode: "S001",
    hardwareId: "INSTALL-001",
    authorizationCode: "old-device-secret",
  });
  const coordinator = new DeviceSessionCoordinator(
    {
      async register() { throw new Error("not used"); },
      async verify() { throw new Error("not used"); },
      async reregister() {
        return {
          deviceCode: "IPAD-2",
          storeCode: "S002",
          deviceStatus: 1,
          isAllowed: true,
          authorizationCode: "new-device-secret",
        };
      },
    },
    installation,
    credentials,
  );

  await coordinator.reregister({ targetStoreCode: "S002" });
  assert.equal(oldClearCalls, 0, "失败 runtime 的旧闭包必须已退订");
  assert.equal(
    retryClearCalls,
    2,
    "仅重试 runtime 响应一次 scope 撤销及一次旧会话清理",
  );
  await failed.shutdownBackgroundWork();
  await failed.shutdownBackgroundWork();
  await retry.shutdownBackgroundWork();
});

test("device scope 外部撤销回调异常时仍同步废弃旧 cashier 与购物车", async () => {
  const secureStore = new InMemorySecureStore();
  const installation = new InstallationIdentityStore(
    secureStore,
    () => "INSTALL-001",
  );
  const credentials = new DeviceCredentialStore(secureStore);
  await credentials.save({
    deviceCode: "IPAD-1",
    storeCode: "S001",
    hardwareId: "INSTALL-001",
    authorizationCode: "device-token-1",
  });
  const coordinator = new DeviceSessionCoordinator(
    {
      async register() { throw new Error("not used"); },
      async verify() { throw new Error("not used"); },
      async reregister() {
        return {
          deviceCode: "IPAD-2",
          storeCode: "S002",
          deviceStatus: 1,
          isAllowed: true,
          authorizationCode: "device-token-2",
        };
      },
    },
    installation,
    credentials,
  );
  const services = createTestComposition(databaseFor([]), {
    throwOnScopeInvalidation: true,
  });
  try {
    await services.initialize();
    await services.cashierSession.signIn("cashier");
    const sales = services.sales.createPresenter();
    sales.setQuery("930000000001");
    assert.equal(await sales.addLookupCode(), true);
    assert.equal(sales.getState().cart.lines.length, 1);

    await coordinator.reregister({ targetStoreCode: "S002" });

    // scope invalidation 保留只读购物车快照供 UI 收尾，但旧 presenter 不得再写入。
    assert.equal(await sales.addLookupCode(), false);
    assert.throws(
      () => services.dailyClose.createPresenter(),
      /CURRENT_CASHIER_REQUIRED/,
    );
    sales.destroy();
  } finally {
    await services.shutdownBackgroundWork();
  }
});

test("组合根同步构造失败时不遗留 device scope listener", async () => {
  let staleRuntimeInvalidations = 0;
  const database = databaseFor([]);
  Object.assign(database, {
    catalogSnapshots() {
      throw new Error("catalog composition failed");
    },
  });
  assert.throws(
    () =>
      createTestComposition(database, {
        onClearAuthorization: () => { staleRuntimeInvalidations += 1; },
      }),
    /catalog composition failed/,
  );

  const secureStore = new InMemorySecureStore();
  const installation = new InstallationIdentityStore(
    secureStore,
    () => "INSTALL-001",
  );
  const credentials = new DeviceCredentialStore(secureStore);
  await credentials.save({
    deviceCode: "IPAD-1",
    storeCode: "S001",
    hardwareId: "INSTALL-001",
    authorizationCode: "old-device-secret",
  });
  const coordinator = new DeviceSessionCoordinator(
    {
      async register() { throw new Error("not used"); },
      async verify() { throw new Error("not used"); },
      async reregister() {
        return {
          deviceCode: "IPAD-2",
          storeCode: "S002",
          deviceStatus: 1,
          isAllowed: true,
          authorizationCode: "new-device-secret",
        };
      },
    },
    installation,
    credentials,
  );

  await coordinator.reregister({ targetStoreCode: "S002" });
  assert.equal(staleRuntimeInvalidations, 0);
});

/** 登录页广告测试用：一条横版（空闲全屏位）、一条竖版（收银右侧位）。 */
function loginPageAdvertisementTransport(onAdvertRequest?: () => void): HbposTransport {
  const adItem = (id: string, sortOrder: number, orientation: string) => ({
    id,
    title: id,
    description: null,
    mediaType: "image",
    mediaUrl: `https://cdn.example.com/${id}.png`,
    thumbnailUrl: null,
    objectKey: `ads/${id}.png`,
    originalFileName: `${id}.png`,
    contentType: "image/png",
    fileSize: 1_024,
    effectiveStart: "2026-07-27T00:00:00.000Z",
    effectiveEnd: "2026-07-29T00:00:00.000Z",
    sortOrder,
    orientation,
  });
  return {
    async request<T>(request: HbposTransportRequest) {
      // 登录后的后台促销刷新不是广告请求：让它安静失败（刷新器会吞掉）。
      if (request.url === BACKGROUND_PROMOTIONS_URL) {
        throw new Error("promotions are not part of this scenario");
      }
      onAdvertRequest?.();
      return {
        status: 200,
        data: {
          success: true,
          data: {
            storeCode: "S001",
            generatedAt: "2026-07-28T00:00:00.000Z",
            items: [adItem("land", 0, "landscape"), adItem("port", 1, "portrait")],
          },
        } as T,
      };
    },
  };
}

const loginPageAdvertisementCache: CustomerDisplayAdvertisementCachePort = {
  async cache(items) {
    return items.map((item) => ({
      ...item,
      localUri: `file:///cache/customer-display/${item.id}.png`,
    }));
  },
};

/** 没有可等待的事件时用：给后台的身份读取、广告位切换、清屏发布留出足够的轮次。 */
function settleLoginPageAdvertisements(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

async function waitForLoginPageAdvert(
  display: RecordingExternalDisplay,
  name: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (display.snapshots.at(-1)?.advert?.localUri.endsWith(`/${name}.png`)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`advert ${name} was not published`);
}

function createTestComposition(
  database: PosDatabase,
  options: Readonly<{
    canStartNewTransaction?: () => boolean;
    cashierPermissions?: readonly string[];
    supervisorPermissions?: readonly string[];
    captureInvalidation?(listener: () => void): void;
    onClearAuthorization?(): void;
    throwOnScopeInvalidation?: boolean;
    externalDisplay?: ExternalCustomerDisplayPort;
    forwardSharedHeldOrderClaimsMine?: boolean;
    advertisementCache?: CustomerDisplayAdvertisementCachePort;
    customerDisplayAdvertisementCacheRootUri?: string;
    customerDisplayProductImages?: ProductImageCompositionOptions;
    transport?: HbposTransport;
    onPrint?(jobId: string, bytes: Uint8Array): void;
    /** 连接打印机时调用；抛错即模拟连不上。 */
    onConnect?(peripheralId: string): void;
    waitForPrint?(): Promise<void>;
    onDrawerOpen?(actionId: string): void;
    installmentBootstrap?: PaymentProviderRuntimeBootstrap;
    paymentBootstrap?: PaymentProviderRuntimeBootstrap;
    installmentPerformanceRecorder?: Readonly<{
      record(event: InstallmentPerformanceEvent): void | Promise<void>;
    }>;
    createId?: () => string;
    sha256Hex?: (material: string) => Promise<string>;
    settings?: ProductionSettingsRuntimeConfiguration;
    appUpdateTransition?: UpdateTransitionLeaseCoordinator;
    sharedHeldOrderPublicationScheduler?: SharedHeldOrderPublicationSchedulerPort;
    reportReceiptProfileSync?(event: ReceiptProfileSyncLogEvent): void;
    applyApiEntryMode?(raw: unknown): void;
    /** 返回非 undefined 时收银员登录按该错误失败（用于验证登录失败审计）。 */
    cashierLoginError?(): unknown;
    /** 换绑后读取设备身份的替身；缺省固定返回 S001 / IPAD-1。 */
    deviceIdentity?(): Readonly<{ storeCode: string; deviceCode: string }> | null;
    /** 本机小票令牌服务替身；提供时组合根才接上「客显小票二维码」。 */
    receiptShare?: Readonly<{ tokenForOrder(orderGuid: string): Promise<string> }>;
  }> = {},
) {
  let nextId = 0;
  const supervisorPermissions = options.supervisorPermissions;
  const transport = options.transport ?? ({} as HbposTransport);
  return createProductionPosRuntimeServices({
    database,
    transport: options.forwardSharedHeldOrderClaimsMine
      ? transport
      : {
          async request<T>(request: HbposTransportRequest) {
            if (
              request.url === "/api/v1/held-orders/claims/mine" ||
              request.url.startsWith("/api/v1/held-orders/claims/mine?")
            ) {
              return {
                status: 200,
                data: {
                  success: true,
                  data: [],
                } as T,
              };
            }
            return transport.request<T>(request);
          },
        },
    encryptor: encryptor(),
    syncSecurity: { async lockDevice() {} },
    auditMetadata: {
      storeCode: "S001",
      deviceCode: "IPAD-1",
      appVersion: "0.1.0-test",
      instanceId: "test-instance",
    },
    supportAppId: "com.hbweb.posipad",
    clock: {
      now: () => new Date("2026-07-28T00:00:00.000Z"),
      nowIso: () => "2026-07-28T00:00:00.000Z",
    },
    createId: options.createId ?? (() => `test-id-${++nextId}`),
    random: () => 0.5,
    sha256Hex:
      options.sha256Hex ?? (async (material) => `sha256:${material}`),
    ...(options.installmentPerformanceRecorder
      ? {
          installmentPerformanceRecorder:
            options.installmentPerformanceRecorder,
        }
      : {}),
    catalogPageDigest: nodeCatalogPageDigest,
    createPrinter: () => ({
      async connect(peripheralId) {
        options.onConnect?.(peripheralId);
      },
      async print(jobId, bytes) {
        options.onPrint?.(jobId, bytes);
        await options.waitForPrint?.();
        return { status: "printed", errorCode: null } as const;
      },
      async open(actionId) {
        options.onDrawerOpen?.(actionId);
        return { status: "completed", errorCode: null } as const;
      },
    }),
    connectivity: { async isOnline() { return true; } },
    ...(options.receiptShare ? { receiptShare: options.receiptShare } : {}),
    ...(options.externalDisplay
      ? { externalDisplay: options.externalDisplay }
      : {}),
    ...(options.advertisementCache
      ? { advertisementCache: options.advertisementCache }
      : {}),
    ...(options.customerDisplayAdvertisementCacheRootUri
      ? {
          customerDisplayAdvertisementCacheRootUri:
            options.customerDisplayAdvertisementCacheRootUri,
        }
      : {}),
    ...(options.customerDisplayProductImages
      ? { customerDisplayProductImages: options.customerDisplayProductImages }
      : {}),
    cashierAuthentication: {
      async login(request) {
        const loginError = options.cashierLoginError?.();
        if (loginError !== undefined) throw loginError;
        return {
          source: "online",
          session: {
            authorizationToken: "cashier-session-secret",
            authorizationExpiresAtUtc: "2026-07-29T00:00:00.000Z",
            cashierId: "cashier-1",
            userGuid: "user-1",
            cashierName: "Cashier",
            storeCode: request.storeCode,
            deviceCode: request.deviceCode,
            permissionCodes: [
              SALES_PERMISSIONS.view,
              SALES_PERMISSIONS.addItem,
              ...(options.cashierPermissions ?? []),
            ],
          },
        };
      },
    },
    cashierSessionSecurity: {
      async getDeviceIdentity() {
        return options.deviceIdentity
          ? options.deviceIdentity()
          : { storeCode: "S001", deviceCode: "IPAD-1" };
      },
    async clearAuthorization() {
      options.onClearAuthorization?.();
    },
    invalidateAuthorizationForDeviceScope() {
      options.onClearAuthorization?.();
      if (options.throwOnScopeInvalidation) {
        throw new Error("scope invalidation callback failed");
      }
    },
    subscribeSessionInvalidation(listener) {
        options.captureInvalidation?.(listener);
        return () => undefined;
      },
    },
    newTransactionGate: {
      getGate: () => ({
        state:
          (options.canStartNewTransaction?.() ?? true)
            ? "enabled"
            : "disabled",
        canStartNewTransaction:
          options.canStartNewTransaction?.() ?? true,
        canContinueRecovery: true,
      }),
    },
    ...(options.appUpdateTransition
      ? { appUpdateTransition: options.appUpdateTransition }
      : {}),
    sharedHeldOrderPublicationScheduler:
      options.sharedHeldOrderPublicationScheduler ??
      {
        every() {
          return () => undefined;
        },
      },
    ...(supervisorPermissions
      ? {
          operationAuthorization: {
            cashierAuthentication: {
              async login(request: Readonly<{
                storeCode: string;
                deviceCode: string;
                userBarcode: string;
              }>) {
                return {
                  source: "online" as const,
                  session: {
                    authorizationToken: "supervisor-session-secret",
                    authorizationExpiresAtUtc:
                      "2026-07-29T00:00:00.000Z",
                    cashierId: "supervisor-1",
                    userGuid: "supervisor-user-1",
                    cashierName: "Supervisor",
                    storeCode: request.storeCode,
                    deviceCode: request.deviceCode,
                    permissionCodes: [...supervisorPermissions],
                  },
                };
              },
            },
          },
        }
      : {}),
    ...(options.installmentBootstrap
      ? {
          installments: {
            bootstrap: options.installmentBootstrap,
          },
        }
      : {}),
    ...(options.paymentBootstrap
      ? {
          payments: {
            bootstrap: options.paymentBootstrap,
            linklyEnvironment: null,
          },
        }
      : {}),
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.applyApiEntryMode
      ? { applyApiEntryMode: options.applyApiEntryMode }
      : {}),
    ...(options.reportReceiptProfileSync
      ? { reportReceiptProfileSync: options.reportReceiptProfileSync }
      : {}),
  });
}

function emptyPaymentBootstrap(): PaymentProviderRuntimeBootstrap {
  const availability = {
    getAvailability(provider: "square" | "linkly-cloud" | "voucher") {
      return {
        provider,
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
      };
    },
    listAvailability() {
      return [];
    },
  };
  return {
    providers: {
      ...availability,
      get() {
        throw new Error("provider is unavailable in this test");
      },
      listAvailableProviders() {
        return [];
      },
      getVoucherApprovedPurchaseReleasePort() {
        return {
          status: "unavailable" as const,
          reason: "PAYMENT_PROVIDER_UNKNOWN" as const,
        };
      },
    },
    configurationAvailability: availability,
    bindVoucherContextProvider() {},
    createLinklyOperator() {
      return null;
    },
  } as PaymentProviderRuntimeBootstrap;
}

function settingsRuntimeConfiguration(): ProductionSettingsRuntimeConfiguration {
  return {
    apiBaseUrl: "https://pos.example.test",
    appVersion: "0.1.0-test",
    updateChannel: "preview",
    readDevicePresentation: async () => ({
      deviceCode: "IPAD-1",
      storeCode: "S001",
      storeName: "Test Store",
      terminalName: "Test Terminal",
    }),
    paymentConfiguration: {
      current: null,
      availability: {
        square: { available: false, blockerCode: "not-configured" },
        linkly: { available: false, blockerCode: "not-configured" },
      },
      test: async () => undefined,
      save: async () => undefined,
    },
    apiConfiguration: {
      probe: async () => true,
      save: async () => undefined,
      runSwitchGuarded: async (operation) => ({
        blocked: false as const,
        value: await operation(),
      }),
    },
    runtimeReload: { reload: async () => undefined },
    device: {
      reregister: async () => undefined,
      resetRegistration: async () => "completed",
      hasRegistrationRecoveryRisk: async () => false,
    },
    printer: {
      getStatus: async () => "ready",
      scan: async () => [],
      connect: async () => undefined,
      disconnect: async () => undefined,
      print: async () => ({ status: "printed", errorCode: null }),
      subscribe: () => () => undefined,
      open: async () => ({ status: "completed", errorCode: null }),
    },
    scanner: {
      status: "ready",
      test: async () => ({ source: "hid", value: "SKU-1" }),
    },
    appUpdate: {
      snapshot: () => ({
        channel: "preview",
        currentVersion: "0.1.0-test",
        availableVersion: null,
        updateRequired: false,
        restartAvailable: true,
      }),
      check: async () => ({
        channel: "preview",
        currentVersion: "0.1.0-test",
        availableVersion: null,
        updateRequired: false,
        restartAvailable: true,
      }),
      restart: async () => true,
    },
  };
}

async function catalogDownloadTransport(
  options: Readonly<{
    beforePromotions?(): void | Promise<void>;
    syncPlanStatus?: 404 | 501;
    codeConflicts?: readonly CatalogLookupItem[] | "legacy-404";
    onCodeConflictsRequest?(): void;
  }> = {},
): Promise<HbposTransport> {
  const item: CatalogLookupItem = {
    storeCode: "S001",
    productCode: "P-001",
    referenceCode: null,
    displayName: "Milk",
    lookupCode: "930000000001",
    lookupCodeNormalized: "930000000001",
    itemNumber: "I-001",
    barcode: null,
    retailPrice: 12.34,
    priceSource: 0,
    priceSourceLabel: "product",
    quantityFactor: 1,
    updatedAt: "2026-07-28T00:00:00.000Z",
    rowVersion: "row-1",
    productImage: null,
    discountRate: null,
    isSpecialProduct: false,
  };
  const pageChecksum = await calculateCatalogPageChecksum(
    [item],
    nodeCatalogPageDigest,
    2,
  );
  // 登录后的后台促销刷新也会请求 /catalog/promotions；它发生在任何目录下载之前。
  // 钩子只对「目录下载已开始」之后的促销请求生效，避免后台刷新抢先触发钩子。
  let downloadStarted = false;
  return {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === "/api/v1/catalog/sync-plan") {
        downloadStarted = true;
        if (options.syncPlanStatus) {
          throw new HbposApiError("legacy catalog backend", {
            kind: "http",
            status: options.syncPlanStatus,
          });
        }
        return {
          status: 200,
          data: {
            success: true,
            data: {
              storeCode: "S001",
              generatedAt: "2026-07-28T00:00:00.000Z",
              mode: "full",
              baseCatalogVersion:
                request.params?.baseCatalogVersion ?? null,
              targetCatalogVersion: "catalog-v3",
              targetTotal: 1,
            },
          } as T,
        };
      }
      if (request.url === "/api/v1/catalog/sellable-items/page") {
        downloadStarted = true;
        return {
          status: 200,
          data: {
            success: true,
            data: {
              storeCode: "S001",
              generatedAt: "2026-07-28T00:00:00.000Z",
              cursor: null,
              items: [item],
              deletedLookups: [],
              nextCursor: null,
              hasMore: false,
              totalCount: 1,
              catalogVersion: "catalog-v3",
              pageChecksum,
            },
          } as T,
        };
      }
      if (request.url === "/api/v1/catalog/promotions") {
        if (downloadStarted) await options.beforePromotions?.();
        return {
          status: 200,
          data: {
            success: true,
            data: {
              storeCode: "S001",
              generatedAt: "2026-07-28T00:00:00.000Z",
              promotions: [],
            },
          } as T,
        };
      }
      if (request.url === "/api/v1/catalog/sellable-items/code-conflicts") {
        options.onCodeConflictsRequest?.();
        if (options.codeConflicts === "legacy-404") {
          throw new HbposApiError("legacy catalog backend", {
            kind: "http",
            status: 404,
          });
        }
        return {
          status: 200,
          data: {
            success: true,
            data: {
              storeCode: "S001",
              generatedAt: "2026-07-28T00:00:00.000Z",
              available: true,
              items: options.codeConflicts ?? [],
            },
          } as T,
        };
      }
      throw new Error(`Unexpected catalog URL: ${request.url}`);
    },
  };
}

const PRODUCT_IMAGE_ROOT = "file:///cache/customer-display-product-images/";
type ProductImageCompositionOptions = NonNullable<
  Parameters<typeof createProductionPosRuntimeServices>[0]["customerDisplayProductImages"]
>;

function deferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** 内存版商品图文件系统：download 可被门闩阻塞，内容默认是合法 JPEG 头。 */
class MemoryProductImageFiles implements ProductImageCacheFileSystemPort {
  public readonly downloads: string[] = [];
  public beforeDownload: (() => Promise<void>) | null = null;
  public content: Uint8Array = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 1, 2, 3, 4,
  ]);
  private readonly store = new Map<string, Uint8Array>();

  public uris(): string[] {
    return [...this.store.keys()];
  }

  public async ensureDirectory(): Promise<void> {}

  public async getSize(uri: string): Promise<number | null> {
    return this.store.get(uri)?.length ?? null;
  }

  public async download(remoteUrl: string, destinationUri: string): Promise<void> {
    this.downloads.push(remoteUrl);
    await this.beforeDownload?.();
    this.store.set(destinationUri, this.content);
  }

  public async readHeader(uri: string, length: number): Promise<Uint8Array | null> {
    return this.store.get(uri)?.slice(0, length) ?? null;
  }

  public async move(sourceUri: string, destinationUri: string): Promise<void> {
    const data = this.store.get(sourceUri);
    if (!data) throw new Error("missing source");
    this.store.delete(sourceUri);
    this.store.set(destinationUri, data);
  }

  public async deleteIfExists(uri: string): Promise<void> {
    this.store.delete(uri);
  }

  public async listFiles(): Promise<readonly ProductImageCacheFile[]> {
    return [...this.store.keys()].map((uri) => ({ uri, modifiedAtMs: null }));
  }
}

class RecordingExternalDisplay implements ExternalCustomerDisplayPort {
  public disableCalls = 0;
  public failedPublishCalls = 0;
  public failNextPublishes = 0;
  public forceBlankCalls = 0;
  public readonly snapshots: CustomerDisplaySnapshot[] = [];
  private readonly forceBlankWaiters: Readonly<{
    count: number;
    resolve(): void;
    timeout: ReturnType<typeof setTimeout>;
  }>[] = [];
  private readonly waiters: Readonly<{
    count: number;
    resolve(): void;
  }>[] = [];

  public async getStatus(): Promise<DisplayStatus> {
    return "ready";
  }

  public async setEnabled(enabled: boolean): Promise<void> {
    if (!enabled) this.disableCalls += 1;
  }

  public async publish(snapshot: CustomerDisplaySnapshot): Promise<void> {
    if (this.failNextPublishes > 0) {
      this.failNextPublishes -= 1;
      this.failedPublishCalls += 1;
      throw new Error("external display publish failed");
    }
    this.snapshots.push(snapshot);
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index];
      if (waiter && this.snapshots.length >= waiter.count) {
        this.waiters.splice(index, 1);
        waiter.resolve();
      }
    }
  }

  public async forceBlank(): Promise<void> {
    this.forceBlankCalls += 1;
    for (let index = this.forceBlankWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.forceBlankWaiters[index];
      if (waiter && this.forceBlankCalls >= waiter.count) {
        this.forceBlankWaiters.splice(index, 1);
        clearTimeout(waiter.timeout);
        waiter.resolve();
      }
    }
  }

  public subscribe(): () => void {
    return () => undefined;
  }

  public waitForCount(count: number): Promise<void> {
    if (this.snapshots.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push({ count, resolve }));
  }

  public waitForForceBlank(count: number): Promise<void> {
    if (this.forceBlankCalls >= count) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        const index = this.forceBlankWaiters.findIndex(
          (waiter) => waiter.timeout === timeout,
        );
        if (index >= 0) this.forceBlankWaiters.splice(index, 1);
        reject(new Error("forceBlank was not called"));
      }, 100);
      this.forceBlankWaiters.push({ count, resolve, timeout });
    });
  }
}

function unavailableHeldOrderRecords(): HeldOrderRecordRepositoryPort {
  return {
    async hold() {
      throw new Error("held order hold is not configured");
    },
    async listPending() {
      return [];
    },
    async stageDeletePending() {
      return null;
    },
    async deleteStagedPending() {
      return false;
    },
    async claimRecall() {
      return null;
    },
    async getTerminalFence() {
      return null;
    },
    async isRecallParkedForRecovery() {
      return false;
    },
    async loadRecallForFence() {
      return null;
    },
    async confirmHoldCartCleared() {
      return false;
    },
    async releaseRecallAfterCartCleared() {
      return false;
    },
    async listRecoverable() {
      return [];
    },
  };
}

/** 总部设置下发本机存储的内存替身（与真实 PosSettingsSyncRepository 同接口）。 */

// ───────────────────────── 现金存入 / 取出 ─────────────────────────

const CASH_SEED_AT = "2026-07-28T00:00:00.000Z";

function cashMovementTransport(requests: HbposTransportRequest[]): HbposTransport {
  return {
    async request<T>(request: HbposTransportRequest) {
      requests.push(request);
      if (request.url === "/api/v1/cash-movements/sync") {
        const movements = (request.data as { movements: { movementGuid: string }[] }).movements;
        return {
          status: 200,
          data: {
            results: movements.map((movement) => ({ movementGuid: movement.movementGuid, status: "Accepted" })),
          } as T,
        };
      }
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
}

async function waitUntil(condition: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.ok(condition(), message);
}

test("现金进出：开关关闭（默认）时入口为 false，但已有记录照常上传、列表与汇总不被过滤", async () => {
  const store = new MemoryCashMovementStore();
  store.rows.push(
    cashMovementFixture({
      movementGuid: "6f9619ff-8b86-4011-b42d-00c04fc96401",
      storeCode: "S001",
      deviceCode: "IPAD-1",
      occurredAtIso: CASH_SEED_AT,
      businessDate: "2026-07-28",
    }),
    // 其它终端范围的记录保持 pending，不被这台上传。
    cashMovementFixture({
      movementGuid: "6f9619ff-8b86-4011-b42d-00c04fc96402",
      storeCode: "S001",
      deviceCode: "IPAD-2",
      occurredAtIso: CASH_SEED_AT,
      businessDate: "2026-07-28",
    }),
  );
  const requests: HbposTransportRequest[] = [];
  const services = createTestComposition(
    databaseFor([], { cashMovements: store, dailyCloseUploads: new IdleDailyCloseUploadRepository() }),
    { cashierPermissions: GUID_PERMISSIONS, createId: uuidFactory(), transport: cashMovementTransport(requests) },
  );
  await services.initialize();
  assert.equal(services.cashMovement?.isCashMovementEnabled(), false);

  await services.sync.requestDrain();
  const uploads = requests.filter((request) => request.url === "/api/v1/cash-movements/sync");
  assert.equal(uploads.length, 1, "关闭开关不影响现金进出上传");
  const body = uploads[0]!.data as Record<string, unknown>;
  assert.equal(body.clientKind, "Ipad");
  assert.equal(body.storeCode, "S001");
  assert.equal(body.deviceCode, "IPAD-1");
  assert.equal(store.rows[0]?.uploadState, "synced");
  assert.equal(store.rows[1]?.uploadState, "pending", "其它终端的记录不动");
  assert.deepEqual(store.claimScopes[0], { storeCode: "S001", deviceCode: "IPAD-1" });

  // 开关关闭时今日列表与汇总照常包含记录。
  await services.cashierSession.signIn("cashier");
  const view = await services.cashMovement!.createRuntime().listToday();
  assert.equal(view.movements.length, 1);
  assert.equal(view.cashInCents, 5_000);
});

test("现金进出开关：启动时先用本机键值初始化；总部下发改变后订阅方收到通知（开 → 关），记录不受影响", async () => {
  const localStore = new MemoryPosSettingsSync();
  localStore.cashMovementEnabled = true;
  let syncData: unknown = { changed: true, hash: "h1", settings: { "cashMovement.enabled": { value: true, source: "global" } } };
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      if (request.url === BACKGROUND_PROMOTIONS_URL) throw new Error("promotions are not part of this scenario");
      if (request.url === "/api/v1/stores/current/pos-settings/sync") {
        return { status: 200, data: { success: true, data: syncData } as T };
      }
      if (request.url === "/api/v1/stores/current/pos-settings/ack") {
        return { status: 200, data: { success: true, data: {} } as T };
      }
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  const store = new MemoryCashMovementStore();
  const services = createTestComposition(
    databaseFor([], { posSettingsSync: localStore, cashMovements: store }),
    { transport, createId: uuidFactory() },
  );
  assert.equal(services.cashMovement?.isCashMovementEnabled(), false, "initialize 之前是默认关闭");
  await services.initialize();
  assert.equal(services.cashMovement?.isCashMovementEnabled(), true, "本机键值为开启");

  let notified = 0;
  const unsubscribe = services.cashMovement!.subscribeCashMovementEnabled(() => {
    notified += 1;
  });
  syncData = { changed: true, hash: "h2", settings: { "cashMovement.enabled": { value: false, source: "global" } } };
  await services.posSettingsSync.requestSync("startup");
  assert.equal(localStore.cashMovementEnabled, false);
  assert.equal(services.cashMovement?.isCashMovementEnabled(), false);
  assert.equal(notified, 1);
  unsubscribe();
  syncData = { changed: true, hash: "h3", settings: { "cashMovement.enabled": { value: true, source: "global" } } };
  await services.posSettingsSync.requestSync("startup");
  assert.equal(services.cashMovement?.isCashMovementEnabled(), true);
  assert.equal(notified, 1, "取消订阅后不再通知");
});

test("现金进出：没有可信收银员时不能创建运行时", async () => {
  const services = createTestComposition(databaseFor([]), { createId: uuidFactory() });
  await services.initialize();
  assert.throws(() => services.cashMovement!.createRuntime(), /CURRENT_CASHIER_REQUIRED/u);
});

test("现金进出保存：本人有权限时无授权人；开钱箱 + 打印凭条；并唤醒协调器完成上传", async () => {
  const store = new MemoryCashMovementStore();
  const requests: HbposTransportRequest[] = [];
  const events: string[] = [];
  const printed: string[] = [];
  const services = createTestComposition(
    databaseFor([], { cashMovements: store, dailyCloseUploads: new IdleDailyCloseUploadRepository() }),
    {
      cashierPermissions: [CASH_MOVEMENT_PERMISSIONS.cashIn],
      supervisorPermissions: [CASH_MOVEMENT_PERMISSIONS.cashOut],
      createId: uuidFactory(),
      transport: cashMovementTransport(requests),
      onDrawerOpen: () => events.push("drawer"),
      onPrint: (jobId, bytes) => {
        events.push("print");
        printed.push(`${jobId}|${new TextDecoder().decode(bytes)}`);
      },
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const runtime = services.cashMovement!.createRuntime();
  const result = await runtime.submit({
    movementGuid: "50000000-0000-4000-8000-000000000001",
    reasonCode: "ChangeTopUp",
    amountCents: 5_000,
    note: null,
  });
  assert.equal(result.kind, "saved");
  const row = store.rows[0]!;
  assert.equal(row.authorizedById, null);
  assert.equal(row.cashierId, "cashier-1");
  assert.equal(row.businessDate, "2026-07-28");
  assert.deepEqual(events, ["drawer", "print"]);
  assert.match(printed[0]!, /^cash-movement:50000000-0000-4000-8000-000000000001:.*CASH IN/su);
  // 保存路径自己唤醒上传（不手动 drain）。
  await waitUntil(() => store.rows[0]?.uploadState === "synced", "保存后应由唤醒的协调器完成上传");
  assert.equal(requests.filter((request) => request.url === "/api/v1/cash-movements/sync").length, 1);
});

test("现金进出保存：无权限时主管扫码授权，授权人写入记录；扫码前不落库", async () => {
  const store = new MemoryCashMovementStore();
  const services = createTestComposition(
    databaseFor([], { cashMovements: store, dailyCloseUploads: new IdleDailyCloseUploadRepository() }),
    {
      cashierPermissions: [],
      supervisorPermissions: [CASH_MOVEMENT_PERMISSIONS.cashOut],
      createId: uuidFactory(),
      transport: cashMovementTransport([]),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const runtime = services.cashMovement!.createRuntime();
  const pending = runtime.submit({
    movementGuid: "50000000-0000-4000-8000-000000000002",
    reasonCode: "SafeDrop",
    amountCents: 20_000,
    note: null,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(services.operationAuthorization.status, "available");
  if (services.operationAuthorization.status !== "available") return;
  assert.equal(services.operationAuthorization.getState().kind, "awaiting-supervisor");
  assert.equal(store.rows.length, 0, "授权前不落库");
  const scan = await services.operationAuthorization.submitSupervisorBarcode("supervisor-barcode");
  assert.equal(scan.consumed && scan.outcome, "authorized");
  const result = await pending;
  assert.equal(result.kind, "saved");
  assert.equal(store.rows[0]?.cashierId, "cashier-1");
  assert.equal(store.rows[0]?.authorizedById, "supervisor-1");
  assert.equal(store.rows[0]?.authorizedByName, "Supervisor");
  assert.equal(store.audits[0]?.payload.authorizingCashierId, "supervisor-1");
  assert.equal(store.audits[0]?.eventType, "CASH_OUT");
});

test("现金进出保存：落库失败不开钱箱不打印；打印失败不回滚记录", async () => {
  const failing = new MemoryCashMovementStore();
  failing.appendError = new Error("disk full");
  const effects: string[] = [];
  const services = createTestComposition(
    databaseFor([], { cashMovements: failing }),
    {
      cashierPermissions: [CASH_MOVEMENT_PERMISSIONS.cashIn],
      createId: uuidFactory(),
      onDrawerOpen: () => effects.push("drawer"),
      onPrint: () => effects.push("print"),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const failed = await services.cashMovement!.createRuntime().submit({
    movementGuid: "50000000-0000-4000-8000-000000000003",
    reasonCode: "ChangeTopUp",
    amountCents: 100,
    note: null,
  });
  assert.deepEqual(failed, { kind: "failed" });
  assert.deepEqual(effects, [], "落库失败时没有任何硬件动作");

  const kept = new MemoryCashMovementStore();
  const second = createTestComposition(databaseFor([], { cashMovements: kept }), {
    cashierPermissions: [CASH_MOVEMENT_PERMISSIONS.cashIn],
    createId: uuidFactory(),
    onPrint: () => {
      throw new Error("printer jammed");
    },
  });
  await second.initialize();
  await second.cashierSession.signIn("cashier");
  const result = await second.cashMovement!.createRuntime().submit({
    movementGuid: "50000000-0000-4000-8000-000000000004",
    reasonCode: "ChangeTopUp",
    amountCents: 100,
    note: null,
  });
  assert.equal(result.kind, "saved");
  assert.equal(result.kind === "saved" && result.print, "failed");
  assert.equal(result.kind === "saved" && result.drawer, "opened");
  assert.equal(kept.rows.length, 1, "打印失败不回滚记录");
});

test("日结回单带现金存入 / 取出按原因的明细（取自 summarizePeriod），日结汇总含存取", async () => {
  const store = new MemoryCashMovementStore();
  store.rows.push(
    cashMovementFixture({
      movementGuid: "6f9619ff-8b86-4011-b42d-00c04fc96411",
      storeCode: "S001",
      deviceCode: "IPAD-1",
      reasonCode: "ChangeTopUp",
      amountCents: 5_000,
      occurredAtIso: CASH_SEED_AT,
      businessDate: "2026-07-28",
    }),
    cashMovementFixture({
      movementGuid: "6f9619ff-8b86-4011-b42d-00c04fc96412",
      storeCode: "S001",
      deviceCode: "IPAD-1",
      direction: "Out",
      reasonCode: "SafeDrop",
      amountCents: 2_000,
      occurredAtIso: CASH_SEED_AT,
      businessDate: "2026-07-28",
    }),
  );
  const dailyClose = new MemoryDailyCloseRepository(store);
  const printed: string[] = [];
  const services = createTestComposition(
    databaseFor([], { dailyClose, cashMovements: store }),
    {
      cashierPermissions: GUID_PERMISSIONS,
      createId: uuidFactory(),
      onPrint: (_jobId, bytes) => printed.push(new TextDecoder().decode(bytes)),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  assert.equal(presenter.getState().summary?.cashInCents, 5_000);
  assert.equal(presenter.getState().summary?.cashOutCents, 2_000);
  assert.equal(presenter.getState().summary?.expectedCashCents, 4_000);
  presenter.setCount(100, 40);
  await presenter.saveAndPrint();
  assert.equal(presenter.getState().statusCode, "saved-printed");
  const report = printed[0]!;
  assert.match(report, /Cash In/u);
  assert.match(report, /Change top-up/u);
  assert.match(report, /Safe drop/u);
  assert.match(report, /Cash Out/u);
  presenter.destroy();
});

test("日结回单没有存取时不带明细段（与旧回单一致）", async () => {
  const store = new MemoryCashMovementStore();
  const printed: string[] = [];
  const services = createTestComposition(
    databaseFor([], { dailyClose: new MemoryDailyCloseRepository(store), cashMovements: store }),
    {
      cashierPermissions: GUID_PERMISSIONS,
      createId: uuidFactory(),
      onPrint: (_jobId, bytes) => printed.push(new TextDecoder().decode(bytes)),
    },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  const presenter = services.dailyClose.createPresenter();
  await presenter.load();
  presenter.setCount(100, 10);
  await presenter.saveAndPrint();
  assert.doesNotMatch(printed[0]!, /Cash In|Change top-up/u);
  presenter.destroy();
});

class MemoryPosSettingsSync {
  public state: import("@hb/pos-sync/features/pos-settings/pos-settings-service").PosSettingsLocalState | null = null;
  public cashMovementEnabled = false;
  public async load() { return this.state; }
  public async save(state: NonNullable<MemoryPosSettingsSync["state"]>) { this.state = state; }
  public async loadCashMovementEnabled() { return this.cashMovementEnabled; }
  public async saveCashMovementEnabled(enabled: boolean) { this.cashMovementEnabled = enabled; }
  public customerDisplayReceiptQrEnabled = false;
  public async loadCustomerDisplayReceiptQrEnabled() { return this.customerDisplayReceiptQrEnabled; }
  public async saveCustomerDisplayReceiptQrEnabled(enabled: boolean) { this.customerDisplayReceiptQrEnabled = enabled; }
  public balloonBookingEnabled = false;
  public async loadBalloonBookingEnabled() { return this.balloonBookingEnabled; }
  public async saveBalloonBookingEnabled(enabled: boolean) { this.balloonBookingEnabled = enabled; }
}

function databaseFor(
  durableCommits: DurableCashOrderCommit[],
  options: Readonly<{
    lastOrder?: LocalOrder;
    onFrozenSettingsRead?(): void;
    onReceiptSettingsSave?(settings: ReceiptPrinterSettings): void;
    onReprintPrepared?(input: Readonly<{
      orderGuid: string;
      printerId: string;
      receiptBytes: Uint8Array;
    }>): void;
    onManualDrawerCreated?(): void;
    onFulfilmentTerminalPersisted?(
      kind: "reprint" | "drawer",
    ): void;
    heldOrderRecords?: Partial<HeldOrderRecordRepositoryPort>;
    syncHistoryOrders?: readonly LocalSyncHistoryOrder[];
    specialProductItems?: readonly SpecialProductItem[];
    specialProductCategories?: Partial<SpecialProductCategoriesRepositoryPort>;
    dailyClose?: DailyCloseRepositoryPort;
    dailyCloseUploads?: DailyCloseUploadRepositoryPort;
    /** 配合 dailyCloseUploads 跑完整 drain 时，第一轮取到的待传订单。 */
    orderSyncLeases?: OutboxLease[];
    /** 现金存入 / 取出仓储与上传端口的内存替身；缺省为各用例独立的空实例。 */
    cashMovements?: MemoryCashMovementStore;
    onSyncHistoryRestore?(): void;
    onRefundVoucherPrintMaterialCreated?(): void;
    returnRecoveryRequired?: boolean;
    returnRecoveryCount?: number;
    paymentDraftRecoveryRequired?: boolean;
    voucherTenderReversalRecoveryRequired?: boolean;
    installmentRecoveryRequired?: boolean;
    installmentAcknowledgementRecoveryRequired?: boolean;
    installmentLifecycleRecoveryRequired?: boolean;
    /** 已移交到恢复中心的分期动作：不阻断销售，但仍阻断 App 更新 / 支付配置切换。 */
    installmentParkedRecoveryRequired?: boolean;
    paymentAcknowledgementRecoveryRequired?: boolean;
    recoveryProbeFailure?: "payment" | "return" | "installment";
    terminalReturnRecoveries?: readonly Readonly<{
      storeCode: string;
      deviceCode: string;
      cashierId: string;
    }>[];
    pendingOrderSyncCount?: number;
    activeCatalogPromotions?: ActiveCatalogPromotions | null;
    /**
     * 可变的 active 促销存储：提供时 replacePromotions 会写入它、loadActivePromotions 读回它，
     * 用来验证促销后台刷新「拉取 → 落库 → 装入购物车」整条链路（优先于 activeCatalogPromotions）。
     */
    promotionsStore?: { value: ActiveCatalogPromotions | null };
    activeCatalogMetadata?: ActiveCatalogMetadata | null;
    onCatalogActivate?(): void;
    onCatalogDiscard?(): void;
    onActivePromotionsLoad?(storeCode: string): void;
    /** 提供时用真实设置仓库（内存连接）代替简易替身，验证下发资料的原子合并语义。 */
    receiptSettingsRepository?: PosSettingsRepository;
    /** 基础目录商品（930000000001）的图片地址；缺省为无图。 */
    baseProductImage?: string | null;
    /** 提供时员工审计 append 记录到这里（用于验证离线临时修改审计）。 */
    auditEvents?: AuditEventDraft[];
    /** 总部设置下发的本机存储替身（快照 + 现金进出开关）；缺省为内存实现。 */
    posSettingsSync?: MemoryPosSettingsSync;
  }> = {},
): PosDatabase {
  let activeCatalogMetadata = options.activeCatalogMetadata ?? null;
  const posSettingsSyncStore = options.posSettingsSync ?? new MemoryPosSettingsSync();
  const cashMovementStore = options.cashMovements ?? new MemoryCashMovementStore();
  const lookupOverlays = new Map<string, LocalCatalogMatch | null>();
  const codeConflicts = new Map<string, readonly LocalCatalogMatch[]>();
  let setCodeList: CatalogSetCodeList | null = null;
  let stagingCatalog: Readonly<{
    snapshotId: string;
    catalogVersion: string;
    itemCount: number;
  }> | null = null;
  const findBaseCatalogMatch = (
    lookupCode: string,
  ): LocalCatalogMatch | null =>
    lookupCode === "930000000001"
      ? {
          storeCode: "S001",
          productCode: "P-1",
          referenceCode: null,
          itemNumber: "I-1",
          displayName: "Milk",
          barcode: "930000000001",
          lookupCode: "930000000001",
          lookupCodeNormalized: "930000000001",
          retailPriceCents: 100,
          priceSource: 0,
          priceSourceLabel: "Retail",
          quantityFactor: 1,
          taxRateBasisPoints: 1_000,
          updatedAtIso: null,
          rowVersion: "1",
          productImage: options.baseProductImage ?? null,
          discountRate: null,
          isSpecialProduct: false,
        }
      : null;
  let receiptPrinterSettings: ReceiptPrinterSettings = {
    printEnabled: true,
    drawerEnabled: true,
    peripheralId: "printer-1",
    paper: "80mm",
    locale: "en",
    brandName: "Hot Bargain",
    storeName: "Brisbane",
    address: "1 Queen St",
    phone: "0712345678",
    abn: "12 345 678 901",
    returnPolicy: "",
    voucherTerms: "",
    installmentTerms: "",
    profileStoreCode: "S001",
    profileVersion: 0,
    profileAckedVersion: 0,
  };
  const settings = options.receiptSettingsRepository ?? {
    async getReceiptPrinterSettings() {
      options.onFrozenSettingsRead?.();
      return receiptPrinterSettings;
    },
    async saveReceiptPrinterSettings(input: ReceiptPrinterSettings) {
      receiptPrinterSettings = input;
      options.onReceiptSettingsSave?.(input);
      return input;
    },
    // 用户保存入口走「保留下发资料」写入；测试替身没有下发资料，与整体保存等价。
    async saveReceiptPrinterSettingsPreservingProfile(input: ReceiptPrinterSettings) {
      return this.saveReceiptPrinterSettings(input);
    },
  };
  const repositories = {
    orders: {
      async nextLocalSequence() { return 1; },
      async getByGuid(orderGuid: string) {
        return options.lastOrder?.orderGuid === orderGuid
          ? options.lastOrder
          : null;
      },
      async listLocal() {
        return options.lastOrder ? [options.lastOrder] : [] as LocalOrder[];
      },
    },
    payments: {},
    // 只有日结上传用例（注入 dailyCloseUploads）会真正跑完整 drain：此时订单 outbox 与员工审计需要“空队列”替身；
    // 其余用例保持原状（未实现的队列接口），日结唤醒的拒绝由组合根吞掉。
    outbox: options.dailyCloseUploads
      ? {
          async enqueue() {},
          async leaseReady() { return options.orderSyncLeases?.splice(0) ?? []; },
          async nextReadyAtIso() { return null; },
          async markSucceeded() {},
          async releaseRetry() {},
          async markBlocked403() {},
          async markRejected() {},
        }
      : {},
    audit: options.auditEvents
      ? {
          async append(events: readonly AuditEventDraft[]) {
            options.auditEvents!.push(...events);
          },
          async listPending() { return []; },
          async markUploaded() {},
        }
      : options.dailyCloseUploads
      ? {
          async append() {},
          async listPending() { return []; },
          async markUploaded() {},
        }
      : {},
    heldOrderRecords: {
      ...unavailableHeldOrderRecords(),
      ...options.heldOrderRecords,
    },
  };

  return {
    repositories: () => repositories,
    orderSyncMaterial: () => ({
      async resolve(order: LocalOrder) {
        return order;
      },
      async resolveForSync(order: LocalOrder) {
        return { order, cardSyncEvidenceByTenderGuid: new Map() };
      },
    }),
    orderSyncStatus: () => ({
      async readPendingOrderSyncCount() {
        return options.pendingOrderSyncCount ?? 0;
      },
    }),
    catalogSnapshots: () => ({
      async getActiveMetadata() {
        return activeCatalogMetadata;
      },
      async beginStaging(input: Readonly<{
        snapshotId: string;
        catalogVersion: string;
      }>) {
        stagingCatalog = {
          snapshotId: input.snapshotId,
          catalogVersion: input.catalogVersion,
          itemCount: 0,
        };
      },
      async appendPage(snapshotId: string, items: readonly unknown[]) {
        if (!stagingCatalog || stagingCatalog.snapshotId !== snapshotId) {
          throw new Error("unexpected catalog staging page");
        }
        stagingCatalog = {
          ...stagingCatalog,
          itemCount: stagingCatalog.itemCount + items.length,
        };
      },
      async replacePromotions(
        snapshotId: string,
        promotions: readonly Readonly<{
          promotionId: string;
          definitionJson: string;
        }>[],
      ) {
        const holder = options.promotionsStore;
        if (holder?.value && holder.value.snapshotId === snapshotId) {
          holder.value = {
            ...holder.value,
            promotions: promotions.map(({ promotionId, definitionJson }) => ({
              promotionId,
              definitionJson,
            })),
          };
        }
      },
      async activate(
        snapshotId: string,
        expectedItemCount: number,
        activatedAt: string,
      ) {
        if (
          !stagingCatalog ||
          stagingCatalog.snapshotId !== snapshotId ||
          stagingCatalog.itemCount !== expectedItemCount
        ) {
          throw new Error("unexpected catalog activation");
        }
        activeCatalogMetadata = {
          snapshotId,
          catalogVersion: stagingCatalog.catalogVersion,
          itemCount: expectedItemCount,
          activatedAt,
        };
        options.onCatalogActivate?.();
        stagingCatalog = null;
      },
      async discardStaging(snapshotId: string) {
        if (stagingCatalog?.snapshotId === snapshotId) stagingCatalog = null;
        options.onCatalogDiscard?.();
      },
      async loadActivePromotions(storeCode: string) {
        options.onActivePromotionsLoad?.(storeCode);
        if (options.promotionsStore) return options.promotionsStore.value;
        return options.activeCatalogPromotions ?? null;
      },
      async findExact(lookupCode: string) {
        return findBaseCatalogMatch(lookupCode);
      },
      async searchByName() {
        return [];
      },
    }),
    catalogLookupOverlay: () => ({
      async getActiveSnapshotId() {
        return activeCatalogMetadata?.snapshotId ?? null;
      },
      async upsert(input: Readonly<{
        baseSnapshotId: string | null;
        item: LocalCatalogMatch;
      }>) {
        if (
          input.baseSnapshotId !==
          (activeCatalogMetadata?.snapshotId ?? null)
        ) {
          return "stale-generation" as const;
        }
        lookupOverlays.set(
          `${input.item.storeCode}\0${input.item.lookupCodeNormalized}`,
          input.item,
        );
        return "applied" as const;
      },
      async tombstone(input: Readonly<{
        baseSnapshotId: string | null;
        storeCode: string;
        lookupCodeNormalized: string;
      }>) {
        if (
          input.baseSnapshotId !==
          (activeCatalogMetadata?.snapshotId ?? null)
        ) {
          return "stale-generation" as const;
        }
        lookupOverlays.set(
          `${input.storeCode}\0${input.lookupCodeNormalized}`,
          null,
        );
        return "applied" as const;
      },
      async findExact(storeCode: string, lookupCode: string) {
        const normalized = lookupCode.trim().toUpperCase();
        const key = `${storeCode}\0${normalized}`;
        return lookupOverlays.has(key)
          ? lookupOverlays.get(key) ?? null
          : findBaseCatalogMatch(normalized);
      },
      async searchByName(
        storeCode: string,
        query: string,
        limit: number,
        offset = 0,
      ) {
        const normalizedQuery = query.trim().toLowerCase();
        return [...lookupOverlays.values()]
          .filter(
            (item): item is LocalCatalogMatch =>
              item !== null &&
              item.storeCode === storeCode &&
              item.displayName.toLowerCase().includes(normalizedQuery),
          )
          .slice(offset, offset + limit);
      },
      async cleanupOldGenerations() {
        return 0;
      },
    }),
    catalogCodeConflicts: () => ({
      async replaceStoreConflicts(
        storeCode: string,
        items: readonly LocalCatalogMatch[],
      ) {
        for (const key of [...codeConflicts.keys()]) {
          if (key.startsWith(`${storeCode}\0`)) codeConflicts.delete(key);
        }
        for (const conflict of items) {
          const key = `${storeCode}\0${conflict.lookupCodeNormalized}`;
          codeConflicts.set(key, [...(codeConflicts.get(key) ?? []), conflict]);
        }
        return {
          storeCode,
          itemCount: items.length,
          lookupCodeCount: new Set(
            items.map((conflict) => conflict.lookupCodeNormalized),
          ).size,
        };
      },
      async findCandidates(storeCode: string, lookupCode: string) {
        return (
          codeConflicts.get(`${storeCode}\0${lookupCode.trim().toUpperCase()}`) ??
          []
        );
      },
    }),
    catalogSetCodes: () => ({
      async getVersion() {
        return setCodeList?.version ?? null;
      },
      async replace(
        list: CatalogSetCodeList,
        beforeWrite: () => Promise<void>,
      ) {
        await beforeWrite();
        setCodeList = list;
      },
      async find(storeCode: string, key: CatalogSetCodeKey) {
        if (setCodeList?.storeCode !== storeCode) return null;
        return (
          setCodeList.items.find(
            (item) =>
              item.lookupCode === key.lookupCode &&
              item.productCode === key.productCode,
          ) ?? null
        );
      },
    }),
    // 与生产 PosDatabase.readCatalogForScan 同形：替身没有第二条只读连接，
    // 直接用上面的覆盖层 / 一码多商品替身（等同生产上只读连接不可用时回退主连接）。
    readCatalogForScan<T>(
      this: Readonly<{
        catalogLookupOverlay(): unknown;
        catalogCodeConflicts(): unknown;
        catalogSetCodes(): unknown;
      }>,
      operation: (
        reader: Readonly<{
          overlay: unknown;
          codeConflicts: unknown;
          setCodes: unknown;
        }>,
      ) => Promise<T>,
    ): Promise<T> {
      return operation({
        overlay: this.catalogLookupOverlay(),
        codeConflicts: this.catalogCodeConflicts(),
        setCodes: this.catalogSetCodes(),
      });
    },
    specialProducts: () => ({
      async list(storeCode: string, limit: number, offset: number) {
        return (options.specialProductItems ?? [])
          .filter((item) => item.storeCode === storeCode)
          .slice(offset, offset + limit);
      },
      async searchCandidates() {
        return [];
      },
      async replaceDownloaded() {},
      async applyMark() {},
      async saveOrder() {},
    }),
    // 分店级特殊商品分类：组合根创建 presenter 时会取用本机快照仓储，空实现即可。
    specialProductCategories: () => ({
      async readSnapshot() {
        return { assignments: [], categories: [] };
      },
      async replaceSnapshot() {},
      async listCategoryProducts() {
        return [];
      },
      async readSelectedCategory() {
        return null;
      },
      async saveSelectedCategory() {},
      ...(options.specialProductCategories ?? {}),
    }),
    dailyCloses: () =>
      options.dailyClose ?? new MemoryDailyCloseRepository(),
    dailyCloseUploads: () =>
      options.dailyCloseUploads ?? new IdleDailyCloseUploadRepository(),
    cashMovements: () => cashMovementStore,
    cashMovementUploads: () => cashMovementStore,
    // 充气预定：组合根只要求能读写，行为在 balloon-booking 自己的测试里用真库验证。
    balloonBookings: () => ({
      async load() { return { rows: [], actions: [], lastSeq: 0 }; },
      async apply() {},
      async purgeBefore() {},
      async loadInflationItems() { return null; },
      async saveInflationItems() {},
    }),
    balloonBookingOrders: () => ({
      async find() { return null; },
      async findByShortCode() { return null; },
      async list() { return []; },
    }),
    settings: () => settings,
    posSettingsSync: () => posSettingsSyncStore,
    settingsSafety: () => ({
      async read() {
        return {
          paymentConfigurationSensitiveOrderCount: 0,
          pendingDurableWriteCount: 0,
          pendingReturnCount: 0,
          pendingSaleCount: 0,
          unresolvedPaymentCount: 0,
        };
      },
    }),
    offlineReturnCapacity: () => ({
      async hasCapacity() {
        return false;
      },
    }),
    fulfilmentStore: () => reprintStore(options),
    receiptCompletionSettlements: () => ({
      async getByOrderGuid() {
        return options.lastOrder ? { cashChangeCents: 0 } : null;
      },
    }),
    cashOrderCommitter: () => ({
      async completeDurableCashOrder(input: DurableCashOrderCommit) {
        durableCommits.push(input);
        return {
          replayed: false,
          orderGuid: input.command.order.orderGuid,
          cashDueCents: input.intent.cashDueCents,
          changeCents: input.intent.changeCents,
        };
      },
    }),
    paymentDraftRecovery: () => ({
      async findBlockingRecovery() {
        if (options.recoveryProbeFailure === "payment") {
          throw new Error("payment recovery storage unavailable");
        }
        return options.paymentDraftRecoveryRequired
          ? ({ draftId: "payment-draft-recovery" } as never)
          : null;
      },
      // 正常组合 fake 明确表示没有 Linkly ACK/legacy 记录；专项故障用例仍由上面的抛错覆盖。
      async findPendingLinklyAcknowledgement() {
        return options.paymentAcknowledgementRecoveryRequired
          ? "payment-acknowledgement"
          : null;
      },
      async hasLegacyLinklyRecovery() { return false; },
      async findLegacyLinklyAttemptForSession() { return null; },
    }),
    paymentRecoveryCenter: () => ({
      async list() { return []; },
      async findCurrentCandidate() { return null; },
      async getExact() { return null; },
      async parkExact() {},
      async resumeExact() {},
      async getManualPaidCommitContext() { return null; },
      async recordManualFinding(_input: ManualPaymentRecoveryFindingInput) {
        throw new Error("manual payment recovery is not configured");
      },
    }),
    manualPaymentOrderCommitter: () => ({
      async completeManualPaymentOrder() {
        throw new Error("manual payment commit is not configured");
      },
    }),
    voucherTenderReversals: () => ({
      async findBlocking() {
        return options.voucherTenderReversalRecoveryRequired
          ? ({ actionId: "voucher-reversal-recovery" } as never)
          : null;
      },
    }),
    installmentActions: () => ({
      async loadBlocking() {
        if (options.recoveryProbeFailure === "installment") {
          throw new Error("installment recovery storage unavailable");
        }
        return options.installmentRecoveryRequired
          ? ({ actionId: "installment-recovery" } as never)
          : null;
      },
      async loadLifecycleBlocking() {
        return options.installmentLifecycleRecoveryRequired
          ? ({ actionId: "installment-lifecycle" } as never)
          : null;
      },
      async loadProviderAcknowledgementPending() {
        return options.installmentAcknowledgementRecoveryRequired
          ? ({ actionId: "installment-acknowledgement" } as never)
          : null;
      },
      // loadBlocking 只返回「未移交」的；已移交的只经 hasParked 暴露（保守阻断，不解密）。
      async hasParked() {
        if (options.recoveryProbeFailure === "installment") {
          throw new Error("installment recovery storage unavailable");
        }
        return options.installmentParkedRecoveryRequired === true;
      },
    }),
    paymentOrderCommitter: () => ({}),
    paymentActionBindings: () => ({}),
    voucherPreparationStore: () => ({}),
    mixedPaymentOrderTruth: () => ({}),
    mixedPaymentTenders: () => ({}),
    returnCapacityVault: () => ({
      async protect() {
        throw new Error("return capacity protect is not used");
      },
    }),
    returnSupervisorResolutions: () => ({
      async resolve() {
        throw new Error("return supervisor resolution is not used");
      },
    }),
    paymentSupervisorAckQueue: () => ({
      async listPending() {
        return [];
      },
      async markAcknowledged() {
        return false;
      },
      async recordFailure() {},
    }),
    returnExecutionLedger: () => ({
      async hasRecoverableForTerminal(
        scope: Readonly<{ storeCode: string; deviceCode: string }>,
      ) {
        if (options.recoveryProbeFailure === "return") {
          throw new Error("return recovery storage unavailable");
        }
        if (
          options.returnRecoveryRequired &&
          scope.storeCode === "S001" &&
          scope.deviceCode === "IPAD-1"
        ) {
          return true;
        }
        return (options.terminalReturnRecoveries ?? []).some(
          (record) =>
            record.storeCode === scope.storeCode &&
            record.deviceCode === scope.deviceCode,
        );
      },
      async listRecoverable() {
        if (options.recoveryProbeFailure === "return") {
          throw new Error("return recovery storage unavailable");
        }
        return Array.from(
          {
            length:
              options.returnRecoveryCount ??
              (options.returnRecoveryRequired ? 1 : 0),
          },
          () => ({} as never),
        );
      },
    }),
    returnApiAttempts: () => ({
      async get() {
        return null;
      },
      async prepareOrLoad() {
        throw new Error("return API attempt prepare is not used");
      },
      async compareAndSetState() {
        throw new Error("return API attempt transition is not used");
      },
    }),
    returnFulfilmentPlans: () => ({
      async get() {
        return null;
      },
      async listPending() {
        return [];
      },
      async materialize() {
        throw new Error("return fulfilment materialize is not used");
      },
    }),
    refundVoucherPrintMaterial: () => {
      options.onRefundVoucherPrintMaterialCreated?.();
      return {
        async resolveApprovedRefundVouchers() {
          return null;
        },
      };
    },
    localSyncHistory: (
      supportContext: LocalSyncHistorySupportContext,
    ) => ({
      async listLocalSyncHistory() {
        const orders = options.syncHistoryOrders ?? [];
        return {
          orders,
          nextBeforeLocalSequence: null,
          pendingCount: orders.filter(
            (order) => order.outbox?.state === "pending",
          ).length,
        };
      },
      async restoreExistingOrderOutboxToPending(orderGuids: readonly string[]) {
        options.onSyncHistoryRestore?.();
        const available = new Set(
          (options.syncHistoryOrders ?? []).map((order) => order.orderGuid),
        );
        return {
          restoredOrderGuids: orderGuids.filter((orderGuid) =>
            available.has(orderGuid),
          ),
          skippedOrderGuids: orderGuids.filter(
            (orderGuid) => !available.has(orderGuid),
          ),
        };
      },
      async getSupportContext() {
        return supportContext;
      },
    }),
    sharedHeldOrderClaims: () => ({
      async prepareClaim() {
        throw new Error("shared held order claim is not configured");
      },
      async activatePreparedClaim() {
        return false;
      },
      async bindOrderToActiveClaim() {
        return false;
      },
      async completeActiveClaim() {
        return false;
      },
      async releaseClaim() {
        return false;
      },
      async repairLegacyClearedOfflineOriginClaim() {
        return false;
      },
      async ensureRestoredOfflineOriginClaimFence() {
        return false;
      },
      async supersedeClaim() {
        return false;
      },
      async getClaim() {
        return null;
      },
      async getOpenClaim() {
        return null;
      },
      async listOpenClaims() {
        return [];
      },
      async getLatestClaimForHold() {
        return null;
      },
      async listMine() {
        return [];
      },
    }),
    sharedHeldOrderPublicationQueue: () => ({
      async listShareStates() {
        return [];
      },
      async listNeedsEvaluation() {
        return [];
      },
      async applyShareEvaluation() {
        return "not-found";
      },
      async listDue() {
        return [];
      },
      async markPublished() {
        return false;
      },
      async recordPublishFailure() {
        return false;
      },
      async blockPublication() {
        return false;
      },
    }),
    sharedHeldOrderLocalPublication: () => ({
      async loadEligible() {
        return { eligible: false, reason: "not-found" };
      },
      async loadDeletePending() {
        return null;
      },
    }),
  } as unknown as PosDatabase;
}

/** 默认替身：没有任何待传日结，也不记录调用；只有日结上传相关用例才注入 Memory 版本。 */
class IdleDailyCloseUploadRepository implements DailyCloseUploadRepositoryPort {
  public async recoverExpiredUploading() {
    return 0;
  }
  public async listDue() {
    return [];
  }
  public async tryClaim() {
    return null;
  }
  public async readArchive() {
    return null;
  }
  public async markSucceeded() {}
  public async markPending() {}
  public async releaseWithoutAttempt() {}
  public async markRejected() {}
  public async markSkipped() {}
  public async nextReadyAtIso() {
    return null;
  }
}

/** 以 MemoryDailyCloseRepository 里已保存的日结为待传队列的内存上传仓储：按状态机记录结果与调用范围。 */
class MemoryDailyCloseUploadRepository implements DailyCloseUploadRepositoryPort {
  public readonly states = new Map<string, DailyCloseUploadState>();
  public readonly listDueScopes: DailyCloseUploadScope[] = [];

  public constructor(private readonly source: MemoryDailyCloseRepository) {}

  public stateOf(closeId: string): DailyCloseUploadState {
    return this.states.get(closeId) ?? "pending";
  }

  public async recoverExpiredUploading() {
    return 0;
  }

  public async listDue(scope: DailyCloseUploadScope) {
    this.listDueScopes.push(scope);
    return this.source.saved
      .map((commit) => commit.archive)
      .filter(
        (archive) =>
          archive.storeCode === scope.storeCode &&
          archive.deviceCode === scope.deviceCode &&
          this.stateOf(archive.closeId) === "pending",
      )
      .map((archive) => archive.closeId);
  }

  public async tryClaim(
    closeId: string,
    scope: DailyCloseUploadScope,
  ): Promise<DailyCloseUploadLease | null> {
    const archive = await this.source.getArchive(closeId);
    if (
      !archive ||
      archive.storeCode !== scope.storeCode ||
      archive.deviceCode !== scope.deviceCode ||
      this.stateOf(closeId) !== "pending"
    ) {
      return null;
    }
    this.states.set(closeId, "uploading");
    return { closeId, attemptCount: 1 };
  }

  public readArchive(closeId: string) {
    return this.source.getArchive(closeId);
  }

  public async markSucceeded(closeId: string) {
    this.states.set(closeId, "synced");
  }

  public async markPending(closeId: string) {
    this.states.set(closeId, "pending");
  }

  public async releaseWithoutAttempt(closeId: string) {
    this.states.set(closeId, "pending");
  }

  public async markRejected(closeId: string) {
    this.states.set(closeId, "rejected");
  }

  public async markSkipped(closeId: string) {
    this.states.set(closeId, "skipped");
  }

  public async nextReadyAtIso() {
    return null;
  }
}

class MemoryDailyCloseRepository implements DailyCloseRepositoryPort {
  public readonly saved: DailyCloseArchiveCommit[] = [];
  private readonly archives: DailyCloseArchiveCommit["archive"][] = [];

  /** 提供现金进出替身时，汇总的存入 / 取出 / 应有现金按它计算（与真实仓储同口径）。 */
  public constructor(private readonly cashMovements?: MemoryCashMovementStore) {}

  public async summarize(scope: DailyCloseScope): Promise<DailyCloseSummary> {
    const cash = this.cashMovements
      ? await this.cashMovements.summarizePeriod(scope)
      : { cashInCents: 0, cashOutCents: 0 };
    return {
      ...scope,
      orderCount: 1,
      returnQuantity: "0",
    // 分期默认没有：与分期计入日结之前的口径一致。
    installmentPayments: [
      { method: "cash", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "card", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "voucher", salesCents: 0, refundCents: 0, netCents: 0 },
    ],
    installmentPaymentCount: 0,
      tenders: [
        {
          method: "cash",
          salesCents: 1_000,
          refundCents: 0,
          netCents: 1_000,
        },
        {
          method: "card",
          salesCents: 0,
          refundCents: 0,
          netCents: 0,
        },
        {
          method: "voucher",
          salesCents: 0,
          refundCents: 0,
          netCents: 0,
        },
      ],
      cashRoundingCents: 0,
      cashInCents: cash.cashInCents,
      cashOutCents: cash.cashOutCents,
      expectedCashCents: 1_000 + cash.cashInCents - cash.cashOutCents,
    };
  }

  public async saveArchive(input: DailyCloseArchiveCommit) {
    this.saved.push(input);
    this.archives.unshift(input.archive);
    return { replayed: false, archive: input.archive };
  }

  public async getArchive(closeId: string) {
    return (
      this.archives.find((archive) => archive.closeId === closeId) ??
      null
    );
  }

  public async listArchives(
    scope: Readonly<{
      storeCode: string;
      deviceCode: string;
      businessDate?: string | null;
      limit: number;
    }>,
  ) {
    return this.archives
      .filter(
        (archive) =>
          archive.storeCode === scope.storeCode &&
          archive.deviceCode === scope.deviceCode &&
          (!scope.businessDate ||
            archive.businessDate === scope.businessDate),
      )
      .slice(0, scope.limit);
  }
}

function reprintStore(
  options: Parameters<typeof databaseFor>[1],
) {
  let reprint: Readonly<{
    jobId: string;
    orderGuid: string;
    printerId: string;
    isReprint: true;
    bytes: Uint8Array;
    state: "Queued" | "Sending" | "Printed" | "Failed" | "Ambiguous";
    retryCount: number;
  }> | null = null;
  let drawer: Readonly<{
    eventId: string;
    orderGuid: null;
    printerId: string;
    state: "Requested" | "Completed" | "Failed" | "Unknown";
    reason: "MANUAL";
    retryCount: number;
  }> | null = null;
  return {
    async listQueuedPrintJobs() {
      return [];
    },
    async listRequiredDrawerEvents() {
      return [];
    },
    async beginManualDrawerOpen(input: Readonly<{
      eventId: string;
      printerId: string;
      reason: "MANUAL";
    }>) {
      if (drawer?.eventId === input.eventId) {
        return { kind: "existing" as const, event: drawer };
      }
      drawer = {
        ...input,
        orderGuid: null,
        state: "Requested",
        retryCount: 0,
      };
      options?.onManualDrawerCreated?.();
      return { kind: "created" as const, event: drawer };
    },
    async finishDrawerEvent(
      eventId: string,
      _expected: "Requested",
      state: "Completed" | "Failed" | "Unknown",
    ) {
      if (!drawer || drawer.eventId !== eventId) return false;
      drawer = { ...drawer, state };
      options?.onFulfilmentTerminalPersisted?.("drawer");
      return true;
    },
    async createLastReceiptReprint(input: Readonly<{
      orderGuid: string;
      printerId: string;
      receiptBytes: Uint8Array;
    }>) {
      options?.onReprintPrepared?.(input);
      reprint = {
        jobId: "reprint-job-1",
        orderGuid: input.orderGuid,
        printerId: input.printerId,
        isReprint: true,
        bytes: input.receiptBytes,
        state: "Queued",
        retryCount: 0,
      };
      return reprint;
    },
    async claimQueuedPrintJob(jobId: string) {
      if (reprint?.jobId !== jobId || reprint.state !== "Queued") {
        return null;
      }
      reprint = { ...reprint, state: "Sending" };
      return reprint;
    },
    async finishPrintJob(
      jobId: string,
      _expected: "Sending",
      state: "Printed" | "Failed" | "Ambiguous",
    ) {
      if (!reprint || reprint.jobId !== jobId) return false;
      reprint = { ...reprint, state };
      options?.onFulfilmentTerminalPersisted?.("reprint");
      return true;
    },
  };
}

function uuidSequence(): () => string {
  let sequence = 0;
  return () =>
    `90000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

function installmentDetailsPayload(input: Readonly<{
  installmentGuid: string;
  paidAmount: number;
  balanceAmount: number;
  payments: readonly ReturnType<typeof installmentPaymentPayload>[];
}>) {
  return {
    installmentGuid: input.installmentGuid,
    installmentNumber: "INS-CASH-100",
    storeCode: "S001",
    deviceCode: "IPAD-1",
    cashierId: "cashier-1",
    cashierName: "Cashier",
    customerName: "Cash Customer",
    customerPhone: "0400000000",
    createdAt: "2026-07-27T01:02:03Z",
    updatedAt: "2026-07-28T00:00:00Z",
    totalAmount: 100,
    minimumDownPayment: 20,
    downPaymentAmount: 20,
    paidAmount: input.paidAmount,
    balanceAmount: input.balanceAmount,
    status: 1,
    lines: [],
    payments: input.payments,
    pickupInfo: null,
    cancellationInfo: null,
    note: null,
  };
}

function installmentPaymentPayload(paymentGuid: string) {
  return {
    paymentGuid,
    method: 1,
    amount: 10,
    reference: null,
    status: 1,
    recordedAt: "2026-07-28T00:00:00Z",
    cashierId: "cashier-1",
    deviceCode: "IPAD-1",
    idempotencyKey: paymentGuid,
    cardTransactions: [],
  };
}

function repaymentClaimPayload(input: Readonly<{
  installmentGuid: string;
  operationGuid: string;
  paymentGuid: string;
  providerAttemptId: string;
  status: 2 | 3;
  commit: unknown;
}>) {
  return {
    installmentGuid: input.installmentGuid,
    operationGuid: input.operationGuid,
    paymentGuid: input.paymentGuid,
    amount: 10,
    method: 1,
    idempotencyKey: input.operationGuid,
    status: input.status,
    provider: "cash",
    providerAttemptId: input.providerAttemptId,
    createdAtUtc: "2026-07-28T00:00:00Z",
    updatedAtUtc: "2026-07-28T00:00:00Z",
    expiresAtUtc: null,
    commit: input.commit,
    alreadyExists: false,
  };
}

function lastCashOrder(): LocalOrder {
  return {
    orderGuid: "receipt-order-1",
    localSequence: 7,
    storeCode: "S001",
    deviceCode: "IPAD-1",
    cashierId: "cashier-1",
    cashierName: "Cashier",
    soldAtIso: "2026-07-28T00:00:00.000Z",
    state: "PendingSync",
    total: { currency: "AUD", cents: 100 },
    discount: { currency: "AUD", cents: 0 },
    actualAmount: { currency: "AUD", cents: 100 },
    lines: [{
      lineId: "receipt-line-1",
      productCode: "P-1",
      itemNumber: "I-1",
      lookupCode: "930000000001",
      displayName: "Milk",
      quantity: "1",
      unitPrice: { currency: "AUD", cents: 100 },
      discount: { currency: "AUD", cents: 0 },
      actualAmount: { currency: "AUD", cents: 100 },
      priceSource: "catalog",
      kind: "sale",
      returnSourceKey: null,
      originalOrderGuid: null,
      originalOrderDetailGuid: null,
    }],
    tenders: [{
      tenderGuid: "receipt-tender-1",
      method: "cash",
      amount: { currency: "AUD", cents: 100 },
      reference: null,
      reservationToken: null,
    }],
    originalOrderGuid: null,
  };
}

function pendingSyncHistoryOrder(): LocalSyncHistoryOrder {
  return {
    orderGuid: "pending-sync-order-1",
    localSequence: 8,
    storeCode: "S001",
    deviceCode: "IPAD-1",
    soldAtIso: "2026-07-28T00:00:00.000Z",
    state: "PendingSync",
    totalCents: 100,
    discountCents: 0,
    actualAmountCents: 100,
    tenders: [{ method: "cash", amountCents: 100 }],
    outbox: {
      state: "pending",
      attemptCount: 1,
      lastErrorCode: "NETWORK",
      nextAttemptAtIso: "2026-07-28T00:01:00.000Z",
    },
  };
}

function encryptor(): SensitivePayloadEncryptor {
  return {
    async encrypt(plaintext: string) {
      return new TextEncoder().encode(plaintext);
    },
    async decrypt(ciphertext: Uint8Array) {
      return new TextDecoder().decode(ciphertext);
    },
  } as SensitivePayloadEncryptor;
}

/** 远端 /catalog/promotions 的应答：一条「2 件 1.50」规则（商品 P-1，原价 1.00）。 */
function remotePromotionsBody(withRule: boolean) {
  return {
    storeCode: "S001",
    generatedAt: "2026-07-28T00:00:00.000Z",
    promotions: withRule
      ? [
          {
            promotionId: "PROMO-2-FOR-1.50",
            name: "2 for 1.50",
            isExclusive: false,
            priority: 10,
            applyQuantity: 2,
            fixedPrice: 1.5,
            maxApplicationsPerOrder: null,
            effectiveStart: "2026-07-27T00:00:00.000Z",
            effectiveEnd: "2026-07-29T00:00:00.000Z",
            updatedAt: null,
            products: [{ productCode: "P-1", unitWeight: 1 }],
          },
        ]
      : [],
  };
}

test("促销后台刷新：总部新增促销后一轮刷新就落库并重算共享购物车；停用后折扣随之消失；不碰商品目录", async () => {
  const promotionsStore = {
    value: {
      snapshotId: "catalog-active-1",
      storeCode: "S001",
      promotions: [],
    } as ActiveCatalogPromotions | null,
  };
  let withRule = false;
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      requests.push(request);
      if (request.url === "/api/v1/catalog/promotions") {
        return {
          status: 200,
          data: { success: true, data: remotePromotionsBody(withRule) } as T,
        };
      }
      // 只允许拉促销：任何商品目录接口都不该被碰。
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  const services = createTestComposition(
    databaseFor([], { promotionsStore }),
    { transport },
  );
  await services.initialize();
  await services.cashierSession.signIn("cashier");

  // 登录会在后台触发一轮刷新（单飞）：等它结束，之后每次调用都是一轮新的刷新。
  const settle = async () => {
    for (;;) {
      const result = await services.promotionSync.requestSync("timer");
      if (result.status === "skipped" && result.reason === "in-flight") {
        await new Promise((resolve) => setImmediate(resolve));
        continue;
      }
      return result;
    }
  };
  await settle();

  const presenter = services.sales.createPresenter();
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  presenter.setQuery("930000000001");
  assert.equal(await presenter.addLookupCode(), true);
  // 本机还没有这条促销：两件原价 2.00，没有折扣。
  assert.equal(presenter.getState().cart.discount.cents, 0);

  // 总部新增促销 → 一轮刷新：落库并立刻重算正在编辑的购物车（2 件 1.50，优惠 0.50）。
  withRule = true;
  assert.deepEqual(await settle(), { status: "applied", ruleCount: 1 });
  assert.equal(promotionsStore.value?.promotions.length, 1);
  assert.equal(presenter.getState().cart.discount.cents, 50);
  assert.equal(presenter.getState().cart.actualAmount.cents, 150);

  // 规则没变：下一轮什么都不做。
  assert.deepEqual(await settle(), { status: "unchanged" });

  // 总部停用 → 折扣随之消失。
  withRule = false;
  assert.deepEqual(await settle(), { status: "applied", ruleCount: 0 });
  assert.equal(presenter.getState().cart.discount.cents, 0);

  assert.ok(requests.length > 0);
  assert.ok(requests.every((request) => request.url === "/api/v1/catalog/promotions"));
  presenter.destroy();
});

test("促销后台刷新：未登录不发请求", async () => {
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest): Promise<never> {
      requests.push(request);
      throw new Error(`Unexpected URL: ${request.url}`);
    },
  };
  const services = createTestComposition(
    databaseFor([], {
      promotionsStore: {
        value: { snapshotId: "catalog-active-1", storeCode: "S001", promotions: [] },
      },
    }),
    { transport },
  );
  await services.initialize();

  assert.deepEqual(await services.promotionSync.requestSync("timer"), {
    status: "skipped",
    reason: "no-session",
  });
  assert.equal(requests.length, 0);
});

// ───────────────────────── 登录失败与设置系统操作员工审计 ─────────────────────────

const OPERATION_AUDIT_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

test("收银员登录失败记 CASHIER_LOGIN：凭据错误 Failed、设备停用 Denied，不写员工码与服务端原文", async () => {
  let loginError: unknown;
  const auditEvents: AuditEventDraft[] = [];
  const services = createTestComposition(databaseFor([], { auditEvents }), {
    cashierLoginError: () => loginError,
  });
  await services.initialize();

  const cases: readonly Readonly<{
    error: unknown;
    outcome: string;
    reasonCode: string;
    safeMessage: string;
  }>[] = [
    {
      error: new HbposApiError("收银员条码无效或已停用 EMP-BARCODE-9", {
        kind: "http",
        status: 401,
        code: "CASHIER_LOGIN_FAILED",
      }),
      outcome: "Failed",
      reasonCode: "CASHIER_LOGIN_FAILED",
      safeMessage: "HbposApiError kind=http status=401",
    },
    {
      error: new HbposApiError("Device is disabled.", {
        kind: "http",
        status: 403,
        code: "DEVICE_LOCKED",
      }),
      outcome: "Denied",
      reasonCode: "DEVICE_LOCKED",
      safeMessage: "HbposApiError kind=http status=403",
    },
    {
      error: new HbposApiError("connect ECONNREFUSED https://pos.example.test", {
        kind: "transport",
        networkCode: "ECONNREFUSED",
      }),
      outcome: "Failed",
      reasonCode: "LOGIN_NETWORK_ERROR",
      safeMessage: "HbposApiError kind=transport network=ECONNREFUSED",
    },
    {
      error: new Error("token EMERGENCY-SECRET could not be parsed"),
      outcome: "Failed",
      reasonCode: "LOGIN_EXCEPTION",
      safeMessage: "Error",
    },
  ];
  for (const scenario of cases) {
    loginError = scenario.error;
    await assert.rejects(
      () => services.cashierSession.signIn("EMP-BARCODE-9"),
      (error: unknown) => error === scenario.error,
    );
  }

  const loginAudits = auditEvents.filter(
    (event) => event.eventType === "CASHIER_LOGIN",
  );
  assert.equal(loginAudits.length, cases.length);
  loginAudits.forEach((event, index) => {
    const scenario = cases[index]!;
    assert.equal(event.orderGuid, null);
    assert.match(event.eventId, OPERATION_AUDIT_UUID);
    assert.match(event.correlationId, OPERATION_AUDIT_UUID);
    assert.deepEqual(event.payload, {
      outcome: scenario.outcome,
      reasonCode: scenario.reasonCode,
      safeMessage: scenario.safeMessage,
      source: "ipad-pos",
      action: "cashier-login",
      result: scenario.outcome === "Denied" ? "denied" : "failed",
    });
  });
  assert.doesNotMatch(
    JSON.stringify(loginAudits),
    /EMP-BARCODE-9|EMERGENCY-SECRET|ECONNREFUSED https|停用/u,
  );

  // 成功登录仍只写一条 Succeeded（不重复记失败）。
  loginError = undefined;
  await services.cashierSession.signIn("cashier");
  const afterSuccess = auditEvents.filter(
    (event) => event.eventType === "CASHIER_LOGIN",
  );
  assert.equal(afterSuccess.length, cases.length + 1);
  assert.equal(afterSuccess.at(-1)?.payload.outcome, "Succeeded");
});

test("登录失败审计写入失败时原样抛出登录错误", async () => {
  const loginError = new HbposApiError("rejected", {
    kind: "http",
    status: 401,
    code: "CASHIER_LOGIN_FAILED",
  });
  const database = databaseFor([]);
  const repositories = database.repositories(encryptor(), () => "id");
  let appendCalls = 0;
  (repositories as { audit: unknown }).audit = {
    async append() {
      appendCalls += 1;
      throw new Error("AUDIT_SCOPE_REQUIRED");
    },
    async listPending() {
      return [];
    },
    async markUploaded() {},
  };
  const services = createTestComposition(database, {
    cashierLoginError: () => loginError,
  });
  await services.initialize();
  await assert.rejects(
    () => services.cashierSession.signIn("EMP-BARCODE-9"),
    (error: unknown) => error === loginError,
  );
  assert.equal(appendCalls, 1);
});

test("设置重置目录与换绑经组合根写系统审计：换绑按新终端身份另建审计仓储", async (context) => {
  const auditEvents: AuditEventDraft[] = [];
  const base = databaseFor([], { auditEvents });
  const repositoryScopes: unknown[] = [];
  const database = {
    ...base,
    repositories: (...args: Parameters<PosDatabase["repositories"]>) => {
      repositoryScopes.push(args[2]);
      return base.repositories(...args);
    },
  } as unknown as PosDatabase;
  let committedIdentity: Readonly<{ storeCode: string; deviceCode: string }> = {
    storeCode: "S001",
    deviceCode: "IPAD-1",
  };
  const settings = settingsRuntimeConfiguration();
  let squareDirectSettles = 0;
  const services = createTestComposition(database, {
    appUpdateTransition: new UpdateTransitionLeaseCoordinator(),
    cashierPermissions: [
      SETTINGS_VIEW_PERMISSION,
      SETTINGS_CATALOG_RESET_PERMISSION,
      SETTINGS_DEVICE_REGISTRATION_PERMISSION,
    ],
    deviceIdentity: () => committedIdentity,
    settings: {
      ...settings,
      squareDirect: {
        load: async () => ({
          supported: true,
          enabled: false,
          serverState: "unknown",
          serverCheckedAtIso: null,
          credentialValidUntilIso: null,
          pendingCount: 0,
          pendingClaimCount: 0,
        }),
        subscribe: () => () => undefined,
        setEnabled: async () => undefined,
        refresh: async () => ({ outcome: "failed", code: null }),
        settlePending: async () => { squareDirectSettles += 1; },
      },
      device: {
        previewActivationCode: async () => ({
          isAllowed: true,
          storeCode: "S002",
          storeName: "Target store",
          deviceSystem: "iPadOS",
          expiresAtUtc: "2026-08-28T00:00:00.000Z",
        }),
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          committedIdentity = { storeCode: "S002", deviceCode: "IPAD-2" };
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
        hasRegistrationRecoveryRisk: async () => false,
      },
    },
  });
  context.after(() => services.shutdownBackgroundWork());
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.load();

  presenter.setDeviceActivationCode(
    "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ",
  );
  await presenter.previewDeviceReregistration();
  await presenter.requestDeviceReregistration();
  // 换店检查前补登一次 Square 直连归属；换了店就登记不上了。
  assert.equal(squareDirectSettles, 1);
  assert.equal(presenter.getState().confirmation?.kind, "reregister-device");
  await presenter.confirmDangerousAction();
  presenter.destroy();

  const reregister = auditEvents.filter(
    (event) => event.eventType === "DEVICE_REREGISTER",
  );
  assert.equal(reregister.length, 1);
  assert.equal(reregister[0]!.payload.outcome, "Succeeded");
  assert.equal(reregister[0]!.payload.reasonCode, "ACTIVATION_REBIND");
  assert.equal(reregister[0]!.payload.safeMessage, "S001/IPAD-1 -> S002/IPAD-2");
  assert.equal(reregister[0]!.payload.requestingCashierId, "cashier-1");
  // 组合根最初一次为本运行时 scope，换绑审计另建新 scope 的仓储。
  assert.deepEqual(repositoryScopes.at(-1), {
    storeCode: "S002",
    deviceCode: "IPAD-2",
  });
});

test("设置页远程协助安装审计经 presenter → 运行时 → 控制面写入当前终端 scope", async () => {
  const auditEvents: AuditEventDraft[] = [];
  const services = createTestComposition(databaseFor([], { auditEvents }), {
    cashierPermissions: [SETTINGS_VIEW_PERMISSION],
    settings: settingsRuntimeConfiguration(),
  });
  await services.initialize();
  await services.cashierSession.signIn("cashier");
  assert.equal("createPresenter" in services.settings, true);
  if (!("createPresenter" in services.settings)) return;
  const presenter = services.settings.createPresenter();
  await presenter.recordRemoteMaintenanceInstall({
    outcome: "Succeeded",
    result: "installer-opened",
  });
  presenter.destroy();
  const installs = auditEvents.filter(
    (event) => event.eventType === "REMOTE_MAINTENANCE_INSTALL",
  );
  assert.equal(installs.length, 1);
  assert.equal(installs[0]!.payload.outcome, "Succeeded");
  assert.equal(installs[0]!.payload.reasonCode, "SETTINGS");
  assert.equal(installs[0]!.payload.requestingCashierId, "cashier-1");
});
