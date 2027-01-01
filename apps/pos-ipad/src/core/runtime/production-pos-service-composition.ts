import type {
  AppUpdateRestartBlockDetail,
  AppUpdateRestartSafetySnapshot,
  UpdateTransitionLeaseCoordinator,
} from "../../features/app-updates";
import type { AttendanceAuditRuntimeFactory } from "../../features/attendance-audit/attendance-audit-runtime";
import { CashierLockService } from "../../features/cashier-lock";
import {
  CatalogCodeConflictSynchronizer,
  findExactCatalogCandidates,
} from "../../features/catalog/catalog-code-conflicts";
import {
  RemoteCatalogLookupRevalidationService,
} from "../../features/catalog/catalog-lookup-revalidation";
import type {
  CatalogRefreshOutcome,
  CatalogRefreshProgressObserver,
  CatalogSummary,
} from "@hb/pos-domain/features/catalog/catalog-refresh-contract";
import {
  CatalogRefreshCoordinator,
  CatalogRefreshCoordinatorError,
  type CatalogRefreshState,
} from "../../features/catalog/catalog-refresh-coordinator";
import {
  CatalogSnapshotService,
  type CatalogActivationResult,
} from "../../features/catalog/catalog-snapshot-service";
import {
  HbposCatalogPageApi,
  type CatalogPageDigest,
} from "../../features/catalog/hbpos-catalog-remote";
import { CATALOG_DOWNLOAD_PERMISSION } from "@hb/pos-domain/features/catalog/maintenance/catalog-maintenance-authorization";
import type { CatalogFileSyncPort } from "../../features/catalog/catalog-file-sync";
import { HbposCatalogLookupApi } from "../../features/catalog/remote-catalog-fallback";
import { DurableCashCheckoutService } from "../../features/checkout/cash";
import {
  CustomerDisplayAdvertisementPlayback,
  CustomerDisplayCoordinator,
  CustomerDisplayProductImageCache,
  CustomerDisplayProductImageResolver,
  CustomerDisplayPublisher,
  HbposAdvertisementApi,
  createCatalogProductImageUrlResolver,
  type AdvertisementRefreshResult,
  type CustomerDisplayAdvertisementCachePort,
  type CustomerDisplayPublishResult,
  type ProductImageCacheFileSystemPort,
} from "../../features/customer-display";
import { CustomerDisplaySensitiveContentGuard } from "../../features/customer-display/customer-display-sensitive-content-guard";
import {
  createReceiptQrRuntime,
  type PosReceiptQrRuntimeService,
} from "../../features/receipt-share/receipt-qr-runtime";
import { HbposBalloonBookingApi } from "../../features/balloon-booking/balloon-booking-api";
import type { BalloonBookingRuntimeService } from "../../features/balloon-booking/balloon-booking-runtime";
import type { PosCashMovementRuntimeService } from "../../features/cash-movement/cash-movement-runtime";
import {
  DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE,
  DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE,
  DailyClosePresenter,
} from "../../features/daily-close/daily-close-presenter";
import type { DailyCloseRuntimeFactory } from "../../features/daily-close/daily-close-runtime";
import {
  FulfilmentService,
  type FulfilmentActionResult,
  type FulfilmentAuthorizationContext,
} from "@hb/pos-domain/features/fulfilment/index";
import { MANUAL_DRAWER_BLOCK_CODES } from "../../features/fulfilment/manual-drawer-block";
import {
  type ActivePricingCartPort,
  type HeldOrderActionResult,
  type HeldOrderAuthorizationPort,
  RECALL_RESTORE_PERMISSION,
  type SharedHeldOrderLocalShareRow,
  type SharedHeldOrderShareRequestOutcome,
} from "../../features/held-orders/held-orders-domain";
import { HeldOrdersOrchestrator } from "../../features/held-orders/held-orders-orchestrator";
import { HeldOrdersPresenter } from "../../features/held-orders/held-orders-presenter";
import { HbposInstallmentsApi } from "../../features/installments/hbpos-installments-api";
import type { InstallmentsRuntimeFactory } from "../../features/installments/installment-runtime";
import type {
  LocalHistoryPort,
  LocalHistoryReceiptPreviewPort,
  LocalHistoryReprintPort,
} from "../../features/local-history/local-history-domain";
import {
  LOCAL_HISTORY_REPRINT_PERMISSION,
  LOCAL_HISTORY_VIEW_PERMISSION,
  LocalHistoryPresenter,
} from "../../features/local-history/local-history-presenter";
import type { LocalHistoryPresenterFactory } from "../../features/local-history/local-history-runtime";
import {
  OperationAuthorizationService,
  type OperationAuthorizationPublicState,
  type OperationAuthorizationServiceOptions,
  type SupervisorBarcodeScanResult,
} from "../../features/operation-authorization";
import type { PaymentConnectivityPort } from "@hb/pos-payments-core/features/payments/payment-attempt-service";
import { settleSquareDirectBeforeUpload } from "../../features/payments/square/direct";
import { SQUARE_REFUND_SETTLEMENT_CHECK_INTERVAL_MS } from "@hb/pos-payments-core/features/payments/square-refund-settlement-tracker";
import type { PaymentDiagnosticReporter } from "../../features/payments/diagnostics/payment-diagnostics";
import { ZELLER_LATE_RECHECK_POLL_INTERVAL_MS } from "../../features/payments/zeller/zeller-late-recheck";
import type { ReturnDiagnosticReporter } from "../../features/returns/diagnostics/return-diagnostics";
import type { InstallmentParkReporter } from "../logging/installment-park-log";
import type { TakeoverReporter } from "../logging/takeover-log";
import { reportSwallowedError } from "../logging/swallowed-error-log";
import {
  observeFulfilmentHardware,
  observeFulfilmentStore,
} from "./fulfilment-port-diagnostics";
import { VoucherHbposApi } from "../../features/payments/voucher";
import { createVoucherBalanceLookup } from "../../features/payments/voucher/voucher-shortfall";
import { InstallmentReceiptAutoPrintService } from "../../features/receipts/installment-receipt-auto-print-service";
import { InstallmentRefundVoucherPrintService } from "../../features/receipts/installment-refund-voucher-print-service";
import {
  CashFulfilmentPlanner,
  InstallmentReceiptReprintPreparationService,
  LocalHistoryReceiptPreviewService,
  OrderRepositoryReceiptReprintSource,
  ReceiptReprintPreparationService,
  RemoteHistoryReceiptReprintPreparationService,
  isInstallmentReceiptReprintEligible,
  isRemoteHistoryReceiptReprintEligible,
  type InstallmentReceiptSettingsSource,
  type ReceiptCompletionSettlementSource,
  type ReceiptPreviewSettingsSource,
} from "../../features/receipts";
import {
  buildDailyCloseCashSlip,
  buildDailyCloseReceipt,
  dailyCloseReceiptToEscPosBytes,
} from "@hb/pos-receipt-core/features/receipts/daily-close-receipt";
import {
  hasRefundVoucherTender,
  ProtectedRefundVoucherReceiptRenderer,
  type RefundVoucherReceiptSettingsPort,
} from "@hb/pos-receipt-core/features/receipts/refund-voucher-receipt-renderer";
import { OrderRepositoryReturnReceiptRenderer } from "@hb/pos-receipt-core/features/receipts/return-receipt-renderer";
import {
  PostSyncVoucherLatestBalanceApi,
  VoucherBalancePostSyncService,
  VoucherBalanceReceiptRenderer,
} from "../../features/receipts/voucher-balance-receipt";
import { HbposCatalogSetCodesApi } from "@hb/pos-api-client/features/catalog/hbpos-catalog-set-codes-api";
import { HbposRemoteHistoryApi } from "@hb/pos-api-client/features/remote-history/remote-history-api";
import {
  PaymentAcknowledgementService,
  type PaymentAcknowledgementLedgerPort,
  type LinklyLegacyAcknowledgementReconciler,
  type LinklyPaymentAcknowledgementPort,
} from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";
import { REMOTE_HISTORY_REPRINT_PERMISSION } from "@hb/pos-domain/features/remote-history/remote-history-presenter";
import {
  createHbposRemoteHistoryPresenterFactory,
  type RemoteHistoryPresenterFactory,
} from "../../features/remote-history/remote-history-runtime";
import { HbposReturnHistoryApi } from "../../features/returns/adapters/return-lookup-adapter";
import { PricingCart } from "../../features/sales/domain";
import {
  ACTIVE_PRICING_CART_STALE_SNAPSHOT,
  ActivePromotionSnapshotLoader,
  ActivePricingCartSession,
  createConnectedSalesPresenter,
  PromotionBackgroundRefresher,
  SALES_NEW_TRANSACTIONS_DISABLED,
  type ConnectedSalesIdentity,
  type PromotionRefreshLogEvent,
  type PromotionRefreshResult,
  type PromotionRefreshTrigger,
} from "../../features/sales/runtime";
import type {
  SalesAuthorizedOperationContext,
  SalesOperationAuthorizationPort,
} from "@hb/pos-domain/features/sales/runtime/sales-operation-security";
import type { SalesPresenter } from "../../features/sales/ui/sales-presenter";
import {
  SETTINGS_CATALOG_DOWNLOAD_PERMISSION,
  SETTINGS_CATALOG_RESET_PERMISSION,
} from "../../features/settings/settings-authorization";
import type { SettingsReceiptProfileSyncResult } from "../../features/settings/settings-presenter";
import type { SettingsRuntimeFactory } from "../../features/settings/settings-runtime";
import {
  SharedHeldOrderCoordinator,
  SharedHeldOrderCoordinatorError,
  type SharedHeldOrderOwnerReleaseResult,
  type SharedHeldOrderReconcileResult,
  type SharedHeldOrderTakeResult,
} from "../../features/shared-held-orders/shared-held-order-coordinator";
import {
  SharedHeldOrderApiError,
  SharedHeldOrderNetworkApi,
  type SharedHeldOrderNetworkApiPort,
} from "../../features/shared-held-orders/shared-held-order-network-api";
import {
  SharedHeldOrderPublicationLoop,
  type SharedHeldOrderPublicationSchedulerPort,
} from "../../features/shared-held-orders/shared-held-order-publication-loop";
import {
  SharedHeldOrderPublicationWorker,
  type SharedHeldOrderPublicationRunResult,
} from "../../features/shared-held-orders/shared-held-order-publication-worker";
import { HbposSpecialProductCategoriesApi } from "@hb/pos-api-client/features/special-products/hbpos-special-product-categories-api";
import { HbposSpecialProductsApi } from "@hb/pos-api-client/features/special-products/hbpos-special-products-api";
import {
  SPECIAL_PRODUCTS_ADD_TO_CART_PERMISSION,
  SPECIAL_PRODUCTS_MANAGE_PERMISSION,
} from "@hb/pos-domain/features/special-products/special-products-authorization";
import { SpecialProductsPresenter } from "../../features/special-products/special-products-presenter";
import type { SpecialProductsRuntimeFactory } from "../../features/special-products/special-products-runtime";
import { CatalogSetCodeSynchronizer } from "@hb/pos-sync/features/catalog/catalog-set-code-synchronizer";
import type { LocalSyncHistoryPort } from "@hb/pos-sync/features/sync-history/sync-history-domain";
import { SyncHistoryPresenter } from "@hb/pos-sync/features/sync-history/sync-history-presenter";
import {
  ReceiptProfileSyncController,
  type ReceiptProfileSyncLogEvent,
  type ReceiptProfileSyncResult,
  type ReceiptProfileSyncTrigger,
} from "@hb/pos-sync/features/receipt-profile/receipt-profile-sync-controller";
import {
  POS_SETTING_KEYS,
  PosSettingsService,
  type PosSettingsLogEvent,
  type PosSettingsSyncResult,
  type PosSettingsSyncTrigger,
} from "@hb/pos-sync/features/pos-settings/pos-settings-service";
import {
  HbposStoreApi,
  isHbposApiUnreachable,
  type HbposTransport,
} from "../api/hbpos-api";
import { createAud, type CartSnapshot } from "../contracts";
import type { NewTransactionGate } from "../contracts/app-updates";
import {
  setSaleMarkOf,
  type CatalogSetCodeKey,
  type SetSaleMark,
} from "@hb/pos-domain/core/contracts/catalog-set-codes";
import type { CashDrawerPort } from "@hb/pos-domain/core/contracts/drawer";
import type {
  CustomerDisplaySnapshot,
  DisplayStatus,
  ExternalCustomerDisplayPort,
} from "../contracts/external-display";
import type { PrinterPort } from "@hb/pos-domain/core/contracts/printer";
import type {
  RecallActiveBinding,
  TerminalCartFence,
  TerminalCartScope,
} from "@hb/pos-domain/core/contracts/terminal-cart";
import type { LocalCatalogMatch } from "../db/catalog-repository";
import { PosDatabase } from "../db/pos-database";
import {
  ReceiptProfileRejectedError,
  type ReceiptPrinterSettings,
} from "../db/pos-settings-repository";
import type { LinklyOrderSyncEnvironment } from "../db/sqlite-order-sync-material";
import type {
  PosRepositoryBundle,
  SensitivePayloadEncryptor,
} from "../db/sqlite-repositories";
import { foregroundActivityPacer } from "../performance/foreground-activity-pacer";
import type {
  CashierAuthenticationService,
} from "../security/cashier-authentication";
import { subscribeDeviceScopeChange } from "../security/device-session";
import { DailyCloseUploadService } from "@hb/pos-sync/core/sync/daily-close-upload-service";
import { HbposDailyCloseSyncAdapter } from "@hb/pos-sync/core/sync/hbpos-daily-close-sync-adapter";
import { CashMovementUploadService } from "@hb/pos-sync/core/sync/cash-movement-upload-service";
import { HbposCashMovementSyncAdapter } from "@hb/pos-sync/core/sync/hbpos-cash-movement-sync-adapter";
import {
  HbposAuditBatchAdapter,
  HbposOrderSyncAdapter,
  type HbposAuditMetadata,
} from "@hb/pos-sync/core/sync/hbpos-sync-adapters";
import {
  PosSyncCoordinator,
  SyncLifecycleController,
  type SyncSecurityPort,
} from "@hb/pos-sync/core/sync/sync-coordinator";

import {
  CurrentCashierSession,
  type PosCashierSummary,
  type TrustedCashierLease,
  type TrustedCashierSession,
} from "./current-cashier-session";
import type { PaymentProviderRuntimeBootstrap } from "./payment-provider-runtime-bootstrap";
import { isPosServerReachable, type PosLinkState } from "./pos-link-state";
import {
  createProductionAttendanceAuditRuntime,
  type ProductionAttendanceAuditRuntimeDependencies,
} from "./production-attendance-audit-runtime";
import {
  ProductionInstallmentPaymentAdapter,
  type InstallmentCardProvider,
} from "./production-installment-payment-adapter";
import { HbposInstallmentRefundProvenance } from "./production-installment-refund-provenance";
import {
  createProductionInstallmentRuntime,
  type InstallmentPerformanceRecorder,
} from "./production-installment-runtime";
import type { PaymentCartDurableRecoveryFallback } from "./payment-cart-lease-coordinator";
import {
  createProductionPaymentRuntime,
  type PosPaymentRuntimeService,
  type TenderReversalVoidAuthorization,
  type TenderReversalVoidAuthorizer,
} from "./production-payment-runtime";
import {
  ProductionReturnCashRefundAdapter,
  ProductionReturnOnlineRefundRouter,
} from "./production-return-online-refund-router";
import {
  createRecoveryCenterSummary,
  type PosRecoveryCenterSummaryService,
} from "./recovery-center-pending-count";
import { projectPaymentRecoveryRecord } from "./payment-recovery-center-adapter";
import {
  createProductionReturnRecoveryProbe,
  createProductionReturnRuntime,
  type PosReturnRuntimeService,
} from "./production-return-runtime";
import {
  createProductionSettingsComposition,
  type ProductionSettingsCompositionInput,
} from "./production-settings-composition";
import {
  appendRefundVouchersToReprint,
  drainPrintQueueAfterReturnFulfilment,
  renderRefundReceiptWithVouchers,
  ReturnFulfilmentRuntime,
} from "./return-fulfilment-runtime";
import {
  createGuardedPaymentMethodsSave,
  createPosSettingsAuditPort,
  createPosSettingsBindings,
} from "./production-pos-settings";
import { createProductionBalloonBooking } from "./production-balloon-booking";
import { createCashMovementRuntime } from "./production-cash-movement";
import { resolveTrustedReceiptPrinterSettings } from "./trusted-receipt-settings";

export type { PosCashierSummary } from "./current-cashier-session";

export type RuntimeCapability =
  | Readonly<{ status: "available" }>
  | Readonly<{ status: "unavailable"; reason: string }>;

export type PosRuntimeCapabilities = Readonly<{
  catalog: RuntimeCapability;
  cashCheckout: RuntimeCapability;
  fulfilment: RuntimeCapability;
  printerAdapter: RuntimeCapability;
  cashDrawer: RuntimeCapability;
  receiptReprint: RuntimeCapability;
  offlineReturns: RuntimeCapability;
  returns: RuntimeCapability;
  payments: RuntimeCapability;
  installments: RuntimeCapability;
  supervisorAuthorization: RuntimeCapability;
}>;

export type PosCatalogRuntimeService = Readonly<{
  findExact(lookupCode: string): Promise<LocalCatalogMatch | null>;
  /** 一码多商品：目录行在首位，其后为仍有效的冲突候选；码不在当前目录时为空。 */
  findExactCandidates?(
    lookupCode: string,
  ): Promise<readonly LocalCatalogMatch[]>;
  /** 这一行卖的是套装的哪个子项还是整套，只用来显示；不是套装、本机清单里没有都是 null。 */
  findSetSale?(line: CatalogSetCodeKey): Promise<SetSaleMark | null>;
  searchByName(
    query: string,
    limit: number,
    offset?: number,
  ): Promise<readonly LocalCatalogMatch[]>;
  getCurrentCatalog(
    input: Readonly<{
      storeCode: string;
      signal?: AbortSignal | undefined;
    }>,
  ): Promise<CatalogSummary | null>;
  getRefreshState(): CatalogRefreshState;
  subscribeRefresh(listener: () => void): () => void;
  downloadAndActivate(
    input: Readonly<{
      storeCode: string;
      onProgress?: CatalogRefreshProgressObserver | undefined;
      signal?: AbortSignal | undefined;
    }>,
  ): Promise<CatalogRefreshOutcome>;
}>;

export type PosReceiptSettingsService = Readonly<{
  get(): Promise<ReceiptPrinterSettings>;
  save(input: ReceiptPrinterSettings): Promise<ReceiptPrinterSettings>;
  /**
   * 订阅「用户保存了小票打印设置」（设置页保存、清除已保存打印机），回调拿到落盘后的设置。
   * 顶栏用它跟随打印机的连接方式；可选，旧测试桩不必补。
   */
  subscribe?(listener: (settings: ReceiptPrinterSettings) => void): () => void;
}>;

export type PosAuthorizedFulfilmentActionResult =
  | FulfilmentActionResult
  | Readonly<{
      state: "denied";
      errorCode: string | null;
    }>;

export type PosAuthorizedFulfilmentAction = Readonly<{
  status: "available";
  execute(): Promise<PosAuthorizedFulfilmentActionResult>;
}>;

export type PosFulfilmentRuntimeService = Readonly<{
  drainAutomaticQueue(): Promise<Readonly<{ printed: number; drawersOpened: number }>>;
  retryFailedPrint(jobId: string): Promise<FulfilmentActionResult>;
  retryFailedDrawer(eventId: string): Promise<FulfilmentActionResult>;
  reprintCurrentReceipt(
    orderGuid: string,
  ): Promise<PosAuthorizedFulfilmentActionResult>;
  reprint: PosAuthorizedFulfilmentAction;
  openCashDrawer: PosAuthorizedFulfilmentAction;
}>;

export type PosSalesRuntimeService = Readonly<{
  /**
   * 路由只提供已完成登录的身份摘要和权限码；目录和现金服务始终取自这个生产
   * 组合根，因而不会再退回没有持久化依赖的 disconnected presenter。
   */
  createPresenter(): SalesPresenter;
}>;

export type PosHeldOrdersRuntimeService = Readonly<{
  createPresenter(): HeldOrdersPresenter;
}>;

export type PosSharedHeldOrdersRuntimeService = Readonly<{
  api: SharedHeldOrderNetworkApiPort;
  listLocalShareState(): Promise<readonly SharedHeldOrderLocalShareRow[]>;
  requestShare(holdGuid: string): Promise<SharedHeldOrderShareRequestOutcome>;
  createCoordinator(cashierLease?: TrustedCashierLease): Readonly<{
    takeRemoteHold(holdGuid: string): Promise<SharedHeldOrderTakeResult>;
    recallLocalPublication(holdGuid: string): Promise<SharedHeldOrderTakeResult>;
    reconcileClaims(): Promise<SharedHeldOrderReconcileResult>;
    ownerRelease(holdGuid: string): Promise<SharedHeldOrderOwnerReleaseResult>;
    cancelOwnedHold(holdGuid: string): Promise<void>;
    forceRelease?(
      holdGuid: string,
      reason: string,
    ): Promise<HeldOrderActionResult>;
    runPublicationOnce(): Promise<SharedHeldOrderPublicationRunResult>;
  }>;
}>;

export type PosSyncHistoryRuntimeService = Readonly<{
  createPresenter(permissionCodes: readonly string[]): SyncHistoryPresenter;
}>;

export type PosCustomerDisplayRuntimeService =
  | Readonly<{
      status: "available";
      getStatus(): Promise<DisplayStatus>;
      setEnabled(enabled: boolean): Promise<unknown>;
      subscribe(listener: (status: DisplayStatus) => void): () => void;
      showCart(): Promise<CustomerDisplayPublishResult>;
      showPayment(): Promise<CustomerDisplayPublishResult>;
      showChange(changeCents: number): Promise<CustomerDisplayPublishResult>;
      showSuccess(changeCents: number): Promise<CustomerDisplayPublishResult>;
      clearSensitiveContent(): Promise<CustomerDisplayPublishResult>;
      setAdvert(
        advert: CustomerDisplaySnapshot["advert"],
      ): Promise<CustomerDisplayPublishResult>;
      refreshAdvertisements(
        force?: boolean,
      ): Promise<AdvertisementRefreshResult | "unavailable">;
      advanceAdvertisement(): Promise<boolean>;
      stopAdvertisements(): void;
      /**
       * 收银员登录页是否在前台。没有收银员登录时，只有它为 true 客显才播广告，
       * 首页入口、订货页等其他页面保持待机画面；有收银员登录时不受它影响。
       */
      setCashierLoginScreenActive(active: boolean): void;
    }>
  | Readonly<{
      status: "unavailable";
      reason: "EXTERNAL_DISPLAY_ADAPTER_MISSING";
    }>;

export type PosOperationAuthorizationRuntimeService =
  | Readonly<{
      status: "available";
      getState(): OperationAuthorizationPublicState;
      subscribe(
        listener: (state: OperationAuthorizationPublicState) => void,
      ): () => void;
      submitSupervisorBarcode(
        barcode: string,
      ): Promise<SupervisorBarcodeScanResult>;
      cancel(actionId?: string): boolean;
    }>
  | Readonly<{
      status: "unavailable";
      reason: string;
    }>;

export type PosReturnsRuntimeService =
  | (PosReturnRuntimeService & Readonly<{ status: "available" }>)
  | Readonly<{
      status: "unavailable";
      reason: string;
    }>;

export type PosSettingsRuntimeService =
  | SettingsRuntimeFactory
  | Readonly<{
      status: "unavailable";
      reason: "SETTINGS_ADAPTER_MISSING";
    }>;

export type PosAttendanceAuditRuntimeService =
  | AttendanceAuditRuntimeFactory
  | Readonly<{
      status: "unavailable";
      reason: "ATTENDANCE_SECURITY_ADAPTER_MISSING";
    }>;

export type PosInstallmentsRuntimeService =
  | InstallmentsRuntimeFactory
  | Readonly<{
      status: "unavailable";
      reason: "INSTALLMENT_PAYMENT_PERSISTENCE_MISSING";
    }>;

type AuthenticatedSalesSession = TrustedCashierSession &
  ConnectedSalesIdentity;

export type PosCashierSessionRuntimeService = Readonly<{
  /** 只接收条码并返回脱敏投影；设备范围、权限和 bearer token 均由组合根掌握。 */
  signIn(userBarcode: string): Promise<PosCashierSummary>;
}>;

/**
 * 这是可交给 route 的最小业务面：没有裸 SQLite、字段加密器、HTTP transport 或授权 token。
 */
export type ProductionPosRuntimeServices = Readonly<{
  appUpdateSafety: Readonly<{
    getSnapshot(): Promise<AppUpdateRestartSafetySnapshot>;
  }>;
  attendanceAudit: PosAttendanceAuditRuntimeService;
  catalog: PosCatalogRuntimeService;
  catalogRefresh: CatalogRefreshCoordinator;
  receiptSettings: PosReceiptSettingsService;
  /**
   * 总部下发小票资料的后台同步入口：壳层在设备就绪、回前台、网络恢复、每 60 秒调用。
   * 只暴露「请求一次后台同步」，写入、回执、退避都封装在组合根内；永不 reject。
   */
  receiptProfileSync: Readonly<{
    requestSync(
      trigger: Exclude<ReceiptProfileSyncTrigger, "manual">,
    ): Promise<ReceiptProfileSyncResult>;
  }>;
  /**
   * 总部「收银端设置下发」的后台同步入口（节奏与 receiptProfileSync 一致）：壳层在设备就绪、回前台、网络恢复、
   * 每 60 秒调用 requestSync；联网探测结果经 reportConnectivity 告知（总部管理项在线锁定、离线可临时修改）。永不 reject。
   */
  posSettingsSync: Readonly<{
    requestSync(
      trigger: Exclude<PosSettingsSyncTrigger, "manual">,
    ): Promise<PosSettingsSyncResult>;
    reportConnectivity(isOnline: boolean): void;
  }>;
  /** 套装码清单的后台刷新：触发点同 receiptProfileSync，多久真去问一次由它自己管；永不 reject。 */
  setCodeSync: Readonly<{ requestSync(): Promise<void> }>;
  /**
   * 促销规则的后台刷新入口：登录后、回前台、网络恢复、前台定时器调用。只拉促销、不碰商品目录；
   * 与目录刷新互斥，购物车忙（付款中）时延后装入，永不 reject（对齐 WPF 的定时促销刷新）。
   */
  promotionSync: Readonly<{
    requestSync(trigger: PromotionRefreshTrigger): Promise<PromotionRefreshResult>;
  }>;
  fulfilment: PosFulfilmentRuntimeService;
  sync: Readonly<{
    requestDrain: PosSyncCoordinator["requestDrain"];
    readPendingOrderSyncCount(): Promise<number>;
    subscribeDrainSettled: PosSyncCoordinator["subscribeDrainSettled"];
    onApplicationStarted: SyncLifecycleController["onApplicationStarted"];
    onForeground: SyncLifecycleController["onForeground"];
    onNetworkChanged: SyncLifecycleController["onNetworkChanged"];
    shutdown: SyncLifecycleController["shutdown"];
  }>;
  payments: PosPaymentRuntimeService;
  operationAuthorization: PosOperationAuthorizationRuntimeService;
  cashierSession: PosCashierSessionRuntimeService;
  localHistory: LocalHistoryPresenterFactory;
  remoteHistory: RemoteHistoryPresenterFactory;
  specialProducts: SpecialProductsRuntimeFactory;
  customerDisplay: PosCustomerDisplayRuntimeService;
  dailyClose: DailyCloseRuntimeFactory;
  /**
   * 现金存入 / 取出（钱箱弹窗）。可选字段：缺省时销售页不显示「钱箱」入口。
   * 开关 cashMovement.enabled 只控制入口是否显示，不参与记录的汇总、上传与日结。
   */
  cashMovement?: PosCashMovementRuntimeService;
  /**
   * 气球充气预定。可选字段：旧测试替身不提供时界面不出现按钮，也不弹提醒。
   * 开关 balloonBooking.enabled 由总部按店下发，默认关。
   */
  balloonBooking?: BalloonBookingRuntimeService;
  /**
   * 客显小票二维码（付款成功页「显示小票二维码」按钮）。可选字段：
   * 运行时没有注入本机小票令牌服务时缺省，付款成功页不出现该按钮。
   */
  receiptQr?: PosReceiptQrRuntimeService;
  sales: PosSalesRuntimeService;
  heldOrders: PosHeldOrdersRuntimeService;
  sharedHeldOrders: PosSharedHeldOrdersRuntimeService;
  syncHistory: PosSyncHistoryRuntimeService;
  returns: PosReturnsRuntimeService;
  installments: PosInstallmentsRuntimeService;
  /**
   * 恢复中心未结数量汇总（付款 + 分期 + 退货，只读），销售页入口角标用。
   * 可选字段：旧测试替身不提供时销售页不显示角标。
   */
  recoveryCenterSummary?: PosRecoveryCenterSummaryService;
  settings: PosSettingsRuntimeService;
  capabilities: PosRuntimeCapabilities;
}>;

/** 仅组合根持有；initialize 完成后才能把 services 交给 React route。 */
export type ProductionPosRuntimeComposition = ProductionPosRuntimeServices &
  Readonly<{
    initialize(): Promise<void>;
    shutdownBackgroundWork(): Promise<void>;
  }>;

export type RuntimeClock = Readonly<{
  now(): Date;
  nowIso(): string;
}>;

export type PaymentRuntimeConfiguration = Readonly<{
  bootstrap: PaymentProviderRuntimeBootstrap;
  /** 只用于 Linkly 订单 material；未配置时其他 tender 仍可同步。 */
  linklyEnvironment: LinklyOrderSyncEnvironment | null;
}>;

export type InstallmentRuntimeConfiguration = Readonly<{
  bootstrap: PaymentProviderRuntimeBootstrap;
}>;

export type CashierLockRuntimeConfiguration = Readonly<{
  revokeTemporaryAuthorizations?(): void;
  onLocked(): void;
}>;

export type CashierSessionSecurityConfiguration = Readonly<{
  getDeviceIdentity(): Promise<Readonly<{
    storeCode: string;
    deviceCode: string;
  }> | null>;
  clearAuthorization(): Promise<void>;
  /** 同步撤销旧 bearer，并广播无秘密的设备 scope 变更事件。 */
  invalidateAuthorizationForDeviceScope(): void;
  subscribeSessionInvalidation(listener: () => void): (() => void) | void;
}>;

export type OperationAuthorizationRuntimeConfiguration = Pick<
  OperationAuthorizationServiceOptions,
  "cashierAuthentication"
>;

export type ProductionSettingsRuntimeConfiguration = Pick<
  ProductionSettingsCompositionInput,
  | "apiBaseUrl"
  | "appVersion"
  | "updateChannel"
  | "squareDirect"
  | "squareSetup"
  | "linklySetup"
  | "readDevicePresentation"
  | "reportSnapshotFailure"
  | "reportPrinterScanIssue"
  | "paymentConfiguration"
  | "paymentMethods"
  | "apiConfiguration"
  | "runtimeReload"
  | "device"
  | "scanner"
  | "scanRepeatWindow"
  | "appUpdate"
> &
  Readonly<{
    /**
     * Settings 与履约必须拿到同一个惰性原生 adapter 实例，避免分别连接同一 BLE
     * 外设；createPrinter 仍保持旧测试所需的窄返回类型。
     */
    printer: ProductionSettingsCompositionInput["printer"];
  }>;

export type ProductionAttendanceAuditRuntimeConfiguration = Omit<
  ProductionAttendanceAuditRuntimeDependencies,
  "currentCashier" | "terminal"
>;

type FulfilmentHardwarePort = Pick<PrinterPort, "connect" | "print"> &
  Pick<CashDrawerPort, "open">;
type SalesCashCheckoutPort = Pick<DurableCashCheckoutService, "complete">;
type TerminalCartInitializer = (() => Promise<void>) &
  Readonly<{ isReady(): boolean }>;

export type ProductionPosRuntimeCompositionDependencies = Readonly<{
  /** 只在组合根使用；绝不出现在 ProductionPosRuntimeServices。 */
  database: PosDatabase;
  transport: HbposTransport;
  encryptor: SensitivePayloadEncryptor;
  syncSecurity: SyncSecurityPort;
  auditMetadata: HbposAuditMetadata;
  supportAppId: string;
  /** 总部下发小票资料同步的日志旁路（只含版本号、原因等非敏感标量）；缺省时静默。 */
  reportReceiptProfileSync?:
    | ((event: ReceiptProfileSyncLogEvent) => void)
    | undefined;
  /** 收银端设置下发同步的日志旁路（只含键名、布尔值、指纹前缀、状态码）；缺省时静默。 */
  reportPosSettingsSync?:
    | ((event: PosSettingsLogEvent) => void)
    | undefined;
  /** 促销后台刷新的日志旁路（只含触发源、规则数、异常类型等非敏感标量）；缺省时静默。 */
  reportPromotionRefresh?:
    | ((event: PromotionRefreshLogEvent) => void)
    | undefined;
  /**
   * 接收后台为本店设置的 POS API 首选入口（receipt-profile/sync 顶层 apiEntryMode 的原始取值）。
   * 每次 sync 成功都会调用，与小票 changed 无关；缺省时忽略。实现必须自行吞掉持久化错误。
   */
  applyApiEntryMode?: ((raw: unknown) => void) | undefined;
  /** 支付草稿冷启动降级为耐久购物车恢复时上报；缺省时静默。 */
  reportPaymentRecoveryFallback?:
    | ((fallback: PaymentCartDurableRecoveryFallback) => void)
    | undefined;
  /** 付款流程被改报成错误码的原始异常诊断；缺省时静默。 */
  reportPaymentDiagnostic?: PaymentDiagnosticReporter | undefined;
  /** 退货流程里被吞成「结果未知」的原始异常诊断；缺省时静默。 */
  reportReturnDiagnostic?: ReturnDiagnosticReporter | undefined;
  /**
   * 换班后另一位收银员接手前一位留下的未结退货 / 分期续付时，写一条中心日志
   * （return.takeover / installment.takeover）；缺省时静默。
   */
  reportTakeover?: TakeoverReporter | undefined;
  /** 分期移交到恢复中心 / 取回时写一条中心日志（installment.park）；缺省时静默。 */
  reportInstallmentPark?: InstallmentParkReporter | undefined;
  clock: RuntimeClock;
  systemUptimeMilliseconds?: (() => number) | undefined;
  installmentPerformanceRecorder?: InstallmentPerformanceRecorder | undefined;
  createId(): string;
  random(): number;
  sha256Hex(material: string): Promise<string>;
  /** 测试可注入 Node 摘要；生产省略时仍使用 Expo 原生 SHA256。 */
  catalogPageDigest?: CatalogPageDigest | undefined;
  /** 整文件目录下载；省略时只走分页协议（服务端开关未开时也会自动回退分页）。 */
  catalogFileSync?: CatalogFileSyncPort | undefined;
  createPrinter(): FulfilmentHardwarePort;
  /**
   * 顾客在线小票令牌（本机密钥按订单派生，见 features/receipt-share）。
   * 可选：缺省时没有「客显小票二维码」功能，订单上传也不带小票令牌。
   */
  receiptShare?:
    | Readonly<{ tokenForOrder(orderGuid: string): Promise<string> }>
    | undefined;
  externalDisplay?: ExternalCustomerDisplayPort | undefined;
  customerDisplayAdvertisementCacheRootUri?: string | undefined;
  advertisementCache?:
    | CustomerDisplayAdvertisementCachePort
    | undefined;
  /**
   * 客显商品缩略图本地缓存（可选）。缺省时客显快照不带图；
   * 提供后由组合根按需解析目录图片地址、下载到 rootUri 并在就绪后刷新客显。
   */
  customerDisplayProductImages?:
    | Readonly<{
        rootUri: string;
        files: ProductImageCacheFileSystemPort;
        /** 解析目录里相对图片地址、校验是否同源/https 所需的 API 基址。 */
        apiBaseUrl: string;
      }>
    | undefined;
  businessTimeZone?: string | undefined;
  connectivity: PaymentConnectivityPort;
  /**
   * 当前联网状态（在线 / 服务器断开 / 没有网络）；缺省按在线处理。
   * connectivity 只回答「设备有没有网络」，经我们服务器的功能（分期、退款代金券）还要看这个。
   */
  readLinkState?: (() => PosLinkState) | undefined;
  cashierAuthentication: Pick<CashierAuthenticationService, "login">;
  cashierSessionSecurity: CashierSessionSecurityConfiguration;
  /** 未获得远端或可信缓存策略时保持 unchecked，必须 fail-closed。 */
  newTransactionGate: Readonly<{
    getGate(): NewTransactionGate;
  }>;
  appUpdateTransition?: UpdateTransitionLeaseCoordinator;
  cashierLock?: CashierLockRuntimeConfiguration | undefined;
  operationAuthorization?:
    | OperationAuthorizationRuntimeConfiguration
    | undefined;
  returnCapacity?: ((cart: CartSnapshot) => Promise<boolean>) | undefined;
  payments?: PaymentRuntimeConfiguration | undefined;
  installments?: InstallmentRuntimeConfiguration | undefined;
  settings?: ProductionSettingsRuntimeConfiguration | undefined;
  attendanceAudit?:
    | ProductionAttendanceAuditRuntimeConfiguration
    | undefined;
  /** 测试可注入确定性调度器；生产默认每十秒唤醒一次耐久发布队列。 */
  sharedHeldOrderPublicationScheduler?:
    | SharedHeldOrderPublicationSchedulerPort
    | undefined;
}>;

/**
 * 生产组合根：所有能改变账本、硬件或同步状态的服务共享同一 SQLCipher 数据库、
 * 加密器、时钟和 ID 工厂。route 仅获得上面的窄业务面。
 */
export function createProductionPosRuntimeServices(
  input: ProductionPosRuntimeCompositionDependencies,
): ProductionPosRuntimeComposition {
  // 员工审计 scope 仅在组合根交给持久层；feature 继续只写业务事实，不能伪造上传身份。
  const repositories = input.database.repositories(
    input.encryptor,
    input.createId,
    input.auditMetadata,
  );
  // 客显广告的两个放行条件：有收银员登录，或收银员登录页在前台。
  // 不用 currentCashier.require() 判断：它在应急授权到期时有副作用，不能被广告轮播定时调用。
  let cashierSignedIn = false;
  let cashierLoginScreenActive = false;
  const currentCashier = new CurrentCashierSession(
    input.systemUptimeMilliseconds,
    () => {
      cashierSignedIn = false;
      // 内存 session/lease 已由 CurrentCashierSession 先失效；Keychain 清理异步收口。
      void input.cashierSessionSecurity
        .clearAuthorization()
        .catch(() => undefined);
      // 应急授权到期同样要让界面回登录页：否则界面仍显示收银员，每个操作都报
      // CURRENT_CASHIER_REQUIRED，收银员连锁屏都点不动，只能重启 App。
      input.cashierLock?.onLocked();
    },
  );
  let customerDisplayAdvertisementPlayback:
    | CustomerDisplayAdvertisementPlayback
    | null = null;
  let customerDisplayProductImageResolver:
    | CustomerDisplayProductImageResolver
    | null = null;
  let sharedHeldOrderPublicationLoop: SharedHeldOrderPublicationLoop | null =
    null;
  let reconcileSharedHeldOrdersAfterSignIn: (() => Promise<void>) | null = null;
  const operationAuthorization = input.operationAuthorization
    ? new OperationAuthorizationService({
        cashierAuthentication:
          input.operationAuthorization.cashierAuthentication,
        audit: repositories.audit,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      })
    : null;
  const invalidateCurrentCashier = () => {
    sharedHeldOrderPublicationLoop?.pause();
    cashierSignedIn = false;
    // 没有收银员时，客显只在收银员登录页在前台时播广告。
    // 登录页此刻就在前台（停在登录页时票据失效）：广告不断，只清交易内容。
    // 其他页面（收银页点锁屏的那一刻、首页入口、订货页）：照旧停播并清成待机画面；
    // 平板回到登录页后由 setCashierLoginScreenActive(true) 接着播。
    const keepAdvert = cashierLoginScreenActive;
    if (!keepAdvert) customerDisplayAdvertisementPlayback?.stop();
    currentCashier.clear();
    operationAuthorization?.clearRequestingCashier();
    try {
      void customerDisplaySensitiveContentGuard
        ?.clearSensitiveContent({ keepAdvert })
        .catch(() => {
          // 原生 producer end 仍会在 JS 销毁时清空旧快照。
        });
    } catch {
      // 客显尚未初始化也不能阻止收银员会话 fail-closed。
    }
  };
  // 401、403、手动锁屏和 runtime 退出必须始终清除可信收银员；
  // 这条安全边界不能依赖可选的主管代授权 capability。
  input.cashierSessionSecurity.subscribeSessionInvalidation(
    invalidateCurrentCashier,
  );
  const baseCashierSession = createCashierSessionFacade(
    input.cashierAuthentication,
    input.cashierSessionSecurity,
    currentCashier,
    operationAuthorization,
    input.auditMetadata,
  );
  const resolveRemoteHistoryTrustedSession = () => {
      const session = currentCashier.require();
      assertTrustedCashierScope(session, input.auditMetadata);
      return {
        trustedStoreCode: session.storeCode,
        currentDeviceCode: session.deviceCode,
        permissionCodes: session.permissionCodes,
      };
    };
  const cashierLock = input.cashierLock
    ? new CashierLockService({
        authorization: {
          clear: input.cashierSessionSecurity.clearAuthorization,
        },
        audit: repositories.audit,
        temporaryAuthorizations: {
          revokeAll: () => {
            invalidateCurrentCashier();
            input.cashierLock?.revokeTemporaryAuthorizations?.();
          },
        },
        onLocked: input.cashierLock.onLocked,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      })
    : null;
  // 与 WPF 一致，手动锁屏只更换活动收银员；共享 session 在本次 runtime 内
  // 唯一持有购物车，页面、挂单和结账都不能保存旧 PricingCart 实例。
  const activePricingCart = new ActivePricingCartSession(
    new PricingCart(),
    () => new PricingCart(),
    {
      // 自动促销每次重算都按系统时钟判断生效区间，与 WPF 一致；不再停在登录 / 刷新目录那一刻。
      nowIso: input.clock.nowIso,
      ...(input.appUpdateTransition
        ? {
            canStartMutation: () =>
              !input.appUpdateTransition?.isTransitionActive(),
          }
        : {}),
    },
  );
  let unsubscribeDeviceScopeChange: (() => void) | null = null;
  let deviceScopeListenerDisposed = false;
  const disposeDeviceScopeListener = () => {
    if (deviceScopeListenerDisposed) return;
    deviceScopeListenerDisposed = true;
    unsubscribeDeviceScopeChange?.();
  };
  const catalogRepository = input.database.catalogSnapshots();
  const catalogLookupOverlay = input.database.catalogLookupOverlay();
  const catalogCodeConflicts = input.database.catalogCodeConflicts();
  const catalogSetCodes = input.database.catalogSetCodes();
  const catalogSetCodeSync = new CatalogSetCodeSynchronizer({
    storeCode: input.auditMetadata.storeCode,
    remote: new HbposCatalogSetCodesApi(input.transport),
    storage: catalogSetCodes,
    batchPacer: foregroundActivityPacer,
    now: () => input.clock.now().getTime(),
    onFailure: (failure) =>
      console.warn("[HBPOS][iPad][CatalogSetCodes]", JSON.stringify(failure)),
  });
  // 中文注释：扫码 / 搜索的目录读取走第二条只读连接（不排在目录导入等写事务后面），
  // 不可用或出错时自动回退主连接。覆盖层写入、清理仍用上面的主连接实例。
  const localSalesCatalog = {
    findExact: (lookupCode: string) =>
      input.database.readCatalogForScan(
        ({ overlay }) =>
          overlay.findExact(input.auditMetadata.storeCode, lookupCode),
        // 单条查询自成快照，省掉 BEGIN / COMMIT 两次原生调用。
        { snapshot: false },
      ),
    // 中文注释：目录（含在线覆盖层）仍有该码时才并入冲突候选，与 WPF 合并口径一致。
    // 两条查询放在同一读事务里，不会一条读旧目录、一条读新目录。
    findExactCandidates: (lookupCode: string) =>
      input.database.readCatalogForScan(({ overlay, codeConflicts }) =>
        findExactCatalogCandidates(
          {
            findExact: (code) =>
              overlay.findExact(input.auditMetadata.storeCode, code),
            findConflicts: (storeCode, lookupCodeNormalized) =>
              codeConflicts.findCandidates(storeCode, lookupCodeNormalized),
          },
          lookupCode,
        ),
      ),
    findSetSale: (line: CatalogSetCodeKey) =>
      input.database.readCatalogForScan(
        async ({ setCodes }) =>
          setSaleMarkOf(
            await setCodes.find(input.auditMetadata.storeCode, line),
          ),
        { snapshot: false },
      ),
    searchByName: (
      query: string,
      limit: number,
      offset?: number,
    ) =>
      input.database.readCatalogForScan(
        ({ overlay }) =>
          overlay.searchByName(
            input.auditMetadata.storeCode,
            query,
            limit,
            offset,
          ),
        { snapshot: false },
      ),
  };
  const promotionSnapshotLoader = new ActivePromotionSnapshotLoader(
    activePricingCart,
    {
      loadActive: ({ storeCode }) =>
        catalogRepository.loadActivePromotions(storeCode),
    },
  );
  // 客显商品缩略图：publisher 只同步 peek 本地缓存，缺图在后台按需解析目录地址并下载，
  // 就绪后经 coordinator.refresh() 重发画面；客显层本身永不联网。
  if (input.externalDisplay && input.customerDisplayProductImages) {
    const productImages = input.customerDisplayProductImages;
    const productImageCache = new CustomerDisplayProductImageCache({
      rootUri: productImages.rootUri,
      files: productImages.files,
      sha256Hex: input.sha256Hex,
    });
    // 启动即清理遗留临时文件并恢复 LRU；失败时降级为空缓存，不影响收银。
    void productImageCache.initialize().catch(() => undefined);
    customerDisplayProductImageResolver =
      new CustomerDisplayProductImageResolver({
        cache: productImageCache,
        resolveRemoteUrl: createCatalogProductImageUrlResolver({
          apiBaseUrl: productImages.apiBaseUrl,
          findExact: localSalesCatalog.findExact,
          findExactCandidates: localSalesCatalog.findExactCandidates,
        }),
        onImageReady: () => {
          // 未登录或已锁屏时不刷新：锁屏后外屏已被清空，晚到的图片不能把购物车重新推上去。
          try {
            currentCashier.require();
          } catch {
            return;
          }
          // coordinator 已销毁时 refresh 返回 null；发布错误一律吞掉，不影响主流程。
          void customerDisplayCoordinator?.refresh()?.catch(() => undefined);
        },
      });
  }
  const customerDisplayPublisher = input.externalDisplay
    ? new CustomerDisplayPublisher(input.externalDisplay, {
        ...(input.customerDisplayAdvertisementCacheRootUri
          ? {
              advertisementCacheRootUri:
                input.customerDisplayAdvertisementCacheRootUri,
            }
          : {}),
        ...(customerDisplayProductImageResolver &&
        input.customerDisplayProductImages
          ? {
              productImageCacheRootUri:
                input.customerDisplayProductImages.rootUri,
              productImageResolver: customerDisplayProductImageResolver,
            }
          : {}),
      })
    : null;
  const customerDisplayCoordinator = customerDisplayPublisher
    ? new CustomerDisplayCoordinator(
        activePricingCart,
        customerDisplayPublisher,
      )
    : null;
  const customerDisplaySensitiveContentGuard =
    customerDisplayCoordinator && input.externalDisplay
      ? new CustomerDisplaySensitiveContentGuard(
          customerDisplayCoordinator,
          input.externalDisplay,
        )
      : null;
  customerDisplayAdvertisementPlayback =
    customerDisplayCoordinator && input.advertisementCache
      ? new CustomerDisplayAdvertisementPlayback({
          remote: new HbposAdvertisementApi(input.transport),
          cache: input.advertisementCache,
          sink: {
            // 广告上客显前的最后一道关口：没有收银员、登录页也不在前台时一律发「无广告」。
            // 停播前在途的清单刷新、清屏引起的广告位切换都会走到这里，不能只靠停定时器。
            setAdvert: (advert) =>
              customerDisplayCoordinator.setAdvert(
                cashierSignedIn || cashierLoginScreenActive ? advert : null,
              ),
          },
          now: input.clock.now,
        })
      : null;
  // 广告位（空闲全屏 / 收银右侧）由协调器按展示购物车判定，异步通知播放层换条；
  // 通知不等待播放层，播放层异常也不能影响客显发布。
  if (customerDisplayCoordinator && customerDisplayAdvertisementPlayback) {
    const advertisementPlayback = customerDisplayAdvertisementPlayback;
    customerDisplayCoordinator.setAdvertSlotListener((slot) => {
      void advertisementPlayback.setSlot(slot).catch(() => undefined);
    });
  }
  // 收银员登录页到前台、且没有收银员时开始（或接着）播广告。广告清单只认设备凭据，
  // 不依赖收银员。未注册 / 已锁定的设备读不到设备身份，保持待机画面。
  let advertisementAutoStartAllowed = true;
  const resumeAdvertisementsOnLoginScreen = async (): Promise<void> => {
    const playback = customerDisplayAdvertisementPlayback;
    if (!playback) return;
    try {
      const identity = await input.cashierSessionSecurity.getDeviceIdentity();
      // 读身份期间情况可能已变：runtime 已关闭、已离开登录页、收银员已登录（登录时自己会启动），
      // 或设备身份与本 runtime 绑定的分店 / 设备不一致（不能把别的分店的广告放上来）。
      if (
        !advertisementAutoStartAllowed ||
        !cashierLoginScreenActive ||
        cashierSignedIn ||
        identity === null ||
        identity.storeCode !== input.auditMetadata.storeCode ||
        identity.deviceCode !== input.auditMetadata.deviceCode
      ) {
        return;
      }
      playback.resume(identity.storeCode);
    } catch {
      // 读不到设备身份或分店号不合法：不播广告，不影响收银员登录。
    }
  };
  // 登录后立刻拉一次最新促销；刷新器在目录协调器之后才创建，这里先放占位，创建后再接上。
  let requestPromotionRefreshAfterLogin: () => void = () => undefined;
  const cashierSession: PosCashierSessionRuntimeService = {
    signIn: async (userBarcode) => {
      let summary: PosCashierSummary;
      try {
        summary = await baseCashierSession.signIn(userBarcode);
      } catch (error: unknown) {
        // 登录失败 / 被拒也记 CASHIER_LOGIN：只写错误码与异常类型，
        // 绝不写员工码、紧急令牌、票据或服务端原文；没有可信身份就不写 actor 字段。
        const failure = cashierLoginFailureAudit(error);
        if (failure) {
          try {
            await repositories.audit.append([{
              eventId: createOperationAuditId(),
              eventType: "CASHIER_LOGIN",
              occurredAtIso: input.clock.nowIso(),
              orderGuid: null,
              correlationId: createOperationAuditId(),
              payload: {
                outcome: failure.outcome,
                reasonCode: failure.reasonCode,
                safeMessage: failure.safeMessage,
                source: "ipad-pos",
                action: "cashier-login",
                result: failure.outcome === "Denied" ? "denied" : "failed",
              },
            }]);
          } catch {
            // 旁路审计失败（含设备未注册时的 AUDIT_SCOPE_REQUIRED）不能改变登录失败本身。
          }
        }
        throw error;
      }
      await promotionSnapshotLoader.load({
        storeCode: summary.storeCode,
        asOfIso: input.clock.nowIso(),
      });
      // 先装入本机快照（上面），再在后台拉远端最新规则；不等待它，失败不影响登录。
      requestPromotionRefreshAfterLogin();
      cashierSignedIn = true;
      customerDisplayAdvertisementPlayback?.start(summary.storeCode);
      // 锁屏期间客显只播广告、不带购物车；重新登录后把保留的购物车放回客显。
      void customerDisplayCoordinator?.revealCart()?.catch(() => undefined);
      try {
        await repositories.audit.append([{
          eventId: createOperationAuditId(),
          eventType: "CASHIER_LOGIN",
          occurredAtIso: input.clock.nowIso(),
          orderGuid: null,
          correlationId: createOperationAuditId(),
          payload: {
            outcome: "Succeeded",
            source: "ipad-pos",
            action: "cashier-login",
            requestingCashierId: summary.cashierId,
            requestingCashierName: summary.cashierName,
            requestingUserGuid: summary.userGuid,
            isOfflineCached: summary.source === "offline-cache",
            isEmergencyOverride: summary.source === "emergency-override",
          },
        }]);
      } catch {
        // 已完成的可信登录不能因旁路审计故障被回滚或重新暴露旧会话。
      }
      try {
        await reconcileSharedHeldOrdersAfterSignIn?.();
      } catch (error) {
        // 本地 OfflineOrigin 已在远端调用前恢复；claims/mine 离线或事实冲突
        // 只能保留 durable 状态等待重试，不能回滚已经成功的收银员登录。
        reportSwallowedError({
          area: "held-order",
          action: "reconcile-after-sign-in",
          error,
        });
      }
      sharedHeldOrderPublicationLoop?.resume();
      return summary;
    },
  };
  const catalogRevalidation =
    new RemoteCatalogLookupRevalidationService({
    storeCode: input.auditMetadata.storeCode,
    local: localSalesCatalog,
    remote: new HbposCatalogLookupApi(input.transport),
    overlay: catalogLookupOverlay,
    isOnline: () => input.connectivity.isOnline(),
  });
  const specialProductsRepository = input.database.specialProducts();
  const dailyCloseRepository = input.database.dailyCloses();
  const specialProductsRemote = new HbposSpecialProductsApi(input.transport);
  // 分店级特殊商品分类：独立的端口与本机仓储（不改动上面两个既有端口，手持端共用）。
  const specialProductCategoriesRepository =
    input.database.specialProductCategories();
  const specialProductCategoriesRemote =
    new HbposSpecialProductCategoriesApi(input.transport);
  const settingsRepository = input.database.settings();
  let dailyCloseReceiptSettings: ReceiptPrinterSettings | null = null;
  const offlineReturnCapacity = input.database.offlineReturnCapacity();
  const returnCapacity =
    input.returnCapacity ??
    ((cart: CartSnapshot) => offlineReturnCapacity.hasCapacity(cart));
  const fulfilmentStore = input.database.fulfilmentStore(
    input.encryptor,
    input.createId,
  );
  const voucherBalanceMaterials =
    input.database.voucherBalanceMaterials?.(input.encryptor) ?? null;
  let voucherBalancePostSync: VoucherBalancePostSyncService | null = null;
  const recoverVoucherBalancePrints = async (): Promise<void> => {
    try {
      await voucherBalancePostSync?.recoverPendingPrints();
    } catch {
      // 已同步订单不能因旁路打印恢复失败而阻止启动、前台恢复或设置保存。
    }
  };
  const baseReceiptSettings = receiptSettingsService(settingsRepository, {
    storeCode: input.auditMetadata.storeCode,
    readDevicePresentation: input.settings?.readDevicePresentation,
  });
  const receiptSettingsListeners = new Set<(settings: ReceiptPrinterSettings) => void>();
  const receiptSettings: PosReceiptSettingsService = {
    get: () => baseReceiptSettings.get(),
    save: async (settings) => {
      // 用户保存走「保留下发资料」写入：下发版本与（已下发时的）六项资料以已落盘值为准，
      // 设置页里过期的草稿不能把后台刚同步的新资料盖回旧值。
      await settingsRepository.saveReceiptPrinterSettingsPreservingProfile(settings);
      const resolved = await baseReceiptSettings.get();
      dailyCloseReceiptSettings = resolved;
      void recoverVoucherBalancePrints();
      // 通知订阅者（顶栏打印机连接方式）；订阅者出错不能让保存失败。
      for (const listener of receiptSettingsListeners) {
        try {
          listener(resolved);
        } catch {
          // 忽略：顶栏显示不是保存成败的一部分。
        }
      }
      return resolved;
    },
    subscribe: (listener) => {
      receiptSettingsListeners.add(listener);
      return () => {
        receiptSettingsListeners.delete(listener);
      };
    },
  };
  // 总部下发小票资料同步：纯 TS 控制器，本机存储/网络/时钟都从这里注入。
  const receiptProfileApi = new HbposStoreApi(input.transport);
  const receiptProfileSync = new ReceiptProfileSyncController({
    api: {
      sync: async (knownVersion, signal) => {
        const response = await receiptProfileApi.syncReceiptProfile(
          knownVersion,
          signal,
        );
        // 首选入口搭 sync 的车下发，Changed=false 时也带：这里无条件交给入口协调器。
        // 它只改内存里的入口选择并异步落盘，出任何错都不能影响小票同步与收银。
        try {
          input.applyApiEntryMode?.(response.apiEntryMode);
        } catch {
          // 忽略：入口设置不是同步成败的一部分。
        }
        return response;
      },
      ack: (version, signal) =>
        receiptProfileApi.ackReceiptProfile(version, signal),
    },
    store: {
      // 经可信读取路径：换店时先清空旧店资料与两个版本，随后的同步自动拉取新店。
      read: async () => {
        const current = await baseReceiptSettings.get();
        return {
          profileVersion: current.profileVersion,
          profileAckedVersion: current.profileAckedVersion,
        };
      },
      apply: async (profile) => {
        try {
          await settingsRepository.applyReceiptProfile(profile);
        } catch (error) {
          if (error instanceof ReceiptProfileRejectedError) return "rejected";
          throw error;
        }
        // 日结回单读取组合根缓存的设置；落盘后立刻刷新，下一张小票/回单即用新资料。
        // 刷新失败不影响已落盘的资料，缓存在下一次保存或重启时恢复一致。
        try {
          dailyCloseReceiptSettings = await baseReceiptSettings.get();
        } catch {
          // 保留旧缓存。
        }
        return "applied";
      },
      markAcked: async (version) => {
        await settingsRepository.markReceiptProfileAcked(version);
      },
    },
    boundStoreCode: () => {
      // 未注册设备的组合根以 "unregistered" 占位，没有可信门店，不发同步请求。
      const storeCode = input.auditMetadata.storeCode.trim();
      return storeCode === "" || storeCode === "unregistered" ? null : storeCode;
    },
    now: () => input.clock.now().getTime(),
    ...(input.reportReceiptProfileSync
      ? { log: input.reportReceiptProfileSync }
      : {}),
  });
  // 总部「收银端设置下发」：共享同步服务 + 本机存储 / 审计适配。总部值写穿回各开关原来的存储，消费方不改。
  const posSettingsSyncStore = input.database.posSettingsSync();
  const posSettingsPaymentMethods = input.settings?.paymentMethods;
  // 「客显小票二维码」：开关（默认关）的本机值与上面的下发快照放在同一个设置仓储里；
  // 内存值由这份运行时胶水持有，设置页手动改与总部下发改都经它写穿，
  // 付款成功页的按钮、订单上传带不带小票令牌随之立刻生效。
  const receiptQrRuntime = input.receiptShare
    ? createReceiptQrRuntime({
        tokens: input.receiptShare,
        display: customerDisplayCoordinator,
        localSwitch: {
          load: () =>
            posSettingsSyncStore.loadCustomerDisplayReceiptQrEnabled(),
          save: (enabled) =>
            posSettingsSyncStore.saveCustomerDisplayReceiptQrEnabled(enabled),
        },
        hasTrustedCashier: () => {
          // 锁屏 / 未登录时取不到可信收银员：不能再把小票二维码推上客显。
          try {
            currentCashier.require();
            return true;
          } catch {
            return false;
          }
        },
      })
    : null;
  // 气球充气预定：预定、没传的操作和充气商品清单都在本机库里；门店、设备、收银员只取可信身份。
  const balloonBookingScope = () => {
    const storeCode = input.auditMetadata.storeCode.trim();
    const deviceCode = input.auditMetadata.deviceCode.trim();
    // 未注册设备以 "unregistered" 占位，没有可信门店。
    return storeCode === "" || storeCode === "unregistered" || deviceCode === ""
      ? null
      : { storeCode, deviceCode };
  };
  const balloonBooking = createProductionBalloonBooking({
    api: new HbposBalloonBookingApi(input.transport),
    store: input.database.balloonBookings(),
    scope: balloonBookingScope,
    cashier: () => {
      try {
        const session = currentCashier.require();
        assertTrustedCashierScope(session, input.auditMetadata);
        return {
          id: session.cashierId,
          name: session.displayName ?? session.cashierName,
        };
      } catch {
        // 锁屏、没登录或会话已失效。
        return null;
      }
    },
    fallbackTimeZoneId: balloonBookingFallbackTimeZone(input.businessTimeZone),
    localSwitch: {
      load: () => posSettingsSyncStore.loadBalloonBookingEnabled(),
      save: (enabled) => posSettingsSyncStore.saveBalloonBookingEnabled(enabled),
    },
    localOrders: () => {
      const scope = balloonBookingScope();
      return scope ? input.database.balloonBookingOrders(scope) : null;
    },
    remoteOrders: () => {
      const storeCode = balloonBookingScope()?.storeCode;
      if (!storeCode) return null;
      return {
        search: async (keyword) =>
          (
            (
              await new HbposReturnHistoryApi(input.transport).search({
                storeCode,
                keyword,
                take: 20,
              })
            ).orders ?? []
          ).flatMap((order) => (order.orderGuid ? [order.orderGuid] : [])),
        getDetails: (orderGuid) =>
          new HbposRemoteHistoryApi(input.transport, storeCode).getDetails(orderGuid),
      };
    },
    now: () => input.clock.now().getTime(),
    createId: input.createId,
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    readPrinterSettings: () => baseReceiptSettings.get(),
    printer: {
      connect: (peripheralId) => printer.connect(peripheralId),
      print: (jobId, bytes) => printer.print(jobId, bytes),
    },
    reportError: (action, error) => {
      // 断网是常态，每 30 秒重试一次，不往中心日志里刷；顾客姓名电话也绝不写进日志。
      if (isHbposApiUnreachable(error)) return;
      reportSwallowedError({ area: "balloon-booking", action, error });
    },
  });
  const posSettingsService = new PosSettingsService({
    api: {
      sync: (knownHash, signal) => receiptProfileApi.syncPosSettings(knownHash, signal),
      ack: (payload, signal) => receiptProfileApi.ackPosSettings(payload, signal),
    },
    store: posSettingsSyncStore,
    // 付款方式的写入必须走原始保存回调（会刷新支付页内存快照），不能是下面的守卫包装。
    bindings: createPosSettingsBindings({
      cashMovement: {
        load: () => posSettingsSyncStore.loadCashMovementEnabled(),
        save: (enabled) => posSettingsSyncStore.saveCashMovementEnabled(enabled),
      },
      paymentMethods: posSettingsPaymentMethods,
      ...(receiptQrRuntime
        ? { customerDisplayReceiptQr: receiptQrRuntime.settingStore }
        : {}),
      balloonBooking: balloonBooking.settingStore,
    }),
    boundStoreCode: () => {
      // 与小票资料同口径：未注册设备没有可信门店，不发同步请求。
      const storeCode = input.auditMetadata.storeCode.trim();
      return storeCode === "" || storeCode === "unregistered" ? null : storeCode;
    },
    appVersion: () => input.auditMetadata.appVersion || null,
    now: () => input.clock.now().getTime(),
    audit: createPosSettingsAuditPort({
      audit: repositories.audit,
      nowIso: input.clock.nowIso,
      createId: createOperationAuditId,
      actor: () => {
        // 设置页要求已登录收银员；锁屏后取不到时审计不带身份。
        try {
          const session = currentCashier.require();
          return {
            cashierId: session.cashierId,
            cashierName: session.cashierName,
            userGuid: session.userGuid,
          };
        } catch {
          return null;
        }
      },
    }),
    ...(input.reportPosSettingsSync ? { log: input.reportPosSettingsSync } : {}),
  });
  const createCashCheckout = (cashierLease: TrustedCashierLease) =>
    createSessionCashCheckout(
      input,
      repositories,
      settingsRepository,
      returnCapacity,
      cashierLease,
      activePricingCart,
    );
  const heldCartInitialize = createTerminalCartInitializer(
    repositories.heldOrderRecords,
    activePricingCart,
    {
      storeCode: input.auditMetadata.storeCode,
      deviceCode: input.auditMetadata.deviceCode,
    },
  );
  const catalogPageApi = new HbposCatalogPageApi(
    input.transport,
    input.catalogPageDigest,
  );
  const catalogue = new CatalogSnapshotService(
    catalogRepository,
    catalogPageApi,
    {
      createSnapshotId: input.createId,
      nowIso: input.clock.nowIso,
      codeConflicts: new CatalogCodeConflictSynchronizer({
        remote: catalogPageApi,
        storage: catalogCodeConflicts,
      }),
      ...(input.catalogFileSync ? { fileSync: input.catalogFileSync } : {}),
      // 中文注释：目录导入 / 清理每批写入前给前台收银让路（扫码、加购时等安静并切小批）。
      batchPacer: foregroundActivityPacer,
    },
  );
  catalogue.resumeRetiredCleanup();
  const catalogRefreshCoordinator = new CatalogRefreshCoordinator();
  const runUpdateOperation = <T>(
    operation: () => T | Promise<T>,
  ): Promise<T> => {
    if (input.appUpdateTransition) {
      return input.appUpdateTransition.runOperation(operation);
    }
    try {
      return Promise.resolve(operation());
    } catch (error) {
      return Promise.reject(error);
    }
  };
  input.appUpdateTransition?.bindTransitionBarrier((operation) =>
    // 固定锁序：transition 已封门并等普通 operation 清零，再取原始目录门，
    // 最后等活动购物车并持锁完成最终安全快照与更新动作。
    catalogRefreshCoordinator.runExclusive(() =>
      runUpdateTransitionWithActiveCart(activePricingCart, operation),
    ),
  );
  const executeCatalogDownload = (
    cashierLease: TrustedCashierLease,
    requestedStoreCode: string,
    signal: AbortSignal,
    observer: CatalogRefreshProgressObserver,
  ) => {
    requireCatalogDownloadLease(
      cashierLease,
      input.auditMetadata,
      requestedStoreCode,
    );
    return downloadRuntimeCatalog(
      catalogue,
      catalogRepository,
      promotionSnapshotLoader,
      cashierLease,
      input.auditMetadata,
      input.clock.nowIso,
      signal,
      observer,
    ).then((outcome) => {
      // 中文注释：overlay 旧代际是一次 DELETE，同样等前台安静后再执行。
      void foregroundActivityPacer
        .beforeBatch()
        .then(() => catalogLookupOverlay.cleanupOldGenerations())
        .catch(() => undefined);
      return outcome;
    });
  };
  const startCatalogRefresh = (
    requestedStoreCode: string,
    callerSignal?: AbortSignal | undefined,
    observer?: CatalogRefreshProgressObserver | undefined,
  ) =>
    runUpdateOperation(() => {
      throwIfCatalogRequestAborted(callerSignal);
      const cashierLease = currentCashier.createLease();
      const session = requireCatalogDownloadLease(
        cashierLease,
        input.auditMetadata,
        requestedStoreCode,
      );
      return catalogRefreshCoordinator.start({
        storeCode: session.storeCode,
        execute: ({ signal, onProgress }) =>
          executeCatalogDownload(
            cashierLease,
            session.storeCode,
            signal,
            (event) => {
              onProgress(event);
              observer?.(event);
            },
          ),
      });
    });
  // 促销规则后台刷新：只拉促销、不碰商品目录。过去 iPad 只有手动下载商品目录才会拉促销，
  // 总部新建 / 修改 / 停用促销后要有人点下载才生效；WPF 则有定时刷新，这里补齐。
  const promotionRefresher = new PromotionBackgroundRefresher({
    currentStoreCode: () => {
      try {
        const session = currentCashier.require();
        assertTrustedCashierScope(session, input.auditMetadata);
        return session.storeCode;
      } catch {
        // 未登录、锁屏或会话与本机不符：没有可信门店，不发请求。
        return null;
      }
    },
    isCatalogRefreshRunning: () =>
      catalogRefreshCoordinator.getState().kind === "running",
    fetchRemote: ({ storeCode, signal }) =>
      catalogPageApi.getPromotions({ storeCode, signal }),
    loadStored: async (storeCode) => {
      const active = await catalogRepository.loadActivePromotions(storeCode);
      return active === null
        ? null
        : { snapshotId: active.snapshotId, promotions: active.promotions };
    },
    replaceStored: (snapshotId, promotions) =>
      catalogRepository.replacePromotions(snapshotId, promotions),
    applyToCart: ({ storeCode, asOfIso }) =>
      promotionSnapshotLoader.load({ storeCode, asOfIso }),
    // 与目录下载 / 重置共用协调器的互斥门闩：目录在刷新就让路，绝不排队等待。
    tryRunExclusive: async (operation) => {
      try {
        return {
          ran: true as const,
          value: await catalogRefreshCoordinator.runExclusive(operation),
        };
      } catch (error) {
        if (
          error instanceof CatalogRefreshCoordinatorError &&
          error.code === "CATALOG_REFRESH_OPERATION_CONFLICT"
        ) {
          return { ran: false as const };
        }
        throw error;
      }
    },
    nowIso: input.clock.nowIso,
    ...(input.reportPromotionRefresh
      ? { log: input.reportPromotionRefresh }
      : {}),
  });
  // 经应用更新门禁：更新切换期间不写库、不动购物车；任何异常都吞成 failed，永不 reject。
  const requestPromotionRefresh = (
    trigger: PromotionRefreshTrigger,
  ): Promise<PromotionRefreshResult> =>
    runUpdateOperation(() => promotionRefresher.request(trigger)).catch(
      (): PromotionRefreshResult => ({ status: "failed" }),
    );
  requestPromotionRefreshAfterLogin = () => {
    void requestPromotionRefresh("login");
  };
  const specialProducts: SpecialProductsRuntimeFactory = {
    createPresenter: () => {
      const cashierLease = currentCashier.createLease();
      const initialSession = cashierLease.get();
      assertTrustedCashierScope(initialSession, input.auditMetadata);
      const requireActiveSession = () => {
        const session = cashierLease.get();
        assertTrustedCashierScope(session, input.auditMetadata);
        return session;
      };
      const assertStore = (storeCode: string) => {
        const session = requireActiveSession();
        if (storeCode.trim() !== session.storeCode) {
          throw new Error(
            "Special products store does not match the current cashier.",
          );
        }
        return session;
      };
      // 主管为「加购」扫码放行的那一次操作执行期间为 true：下面 addToCart 的权限复核只在这时认主管。
      let supervisorAddToCartActive = false;
      return new SpecialProductsPresenter({
        storeCode: initialSession.storeCode,
        permissions: initialSession.permissionCodes,
        // route 会马上发布真实网络状态；默认离线可避免首帧误开放管理写操作。
        initialOnline: false,
        // 没有权限时请主管扫码（与 WPF 一致）；没配主管授权的环境保持「没权限直接拒绝」。
        authorization: operationAuthorization
          ? {
              authorizeAndRun: async (request, operation) => {
                requireActiveSession();
                const result = await operationAuthorization.authorizeAndRun(
                  {
                    actionId: input.createId(),
                    permissionCode:
                      request.permission === "manage"
                        ? SPECIAL_PRODUCTS_MANAGE_PERMISSION
                        : SPECIAL_PRODUCTS_ADD_TO_CART_PERMISSION,
                    screen: "special-products",
                    action: request.action,
                  },
                  async () => {
                    // 等主管扫码期间锁屏 / 换人：会话已变，不再执行。
                    requireActiveSession();
                    const addToCart = request.permission === "add-to-cart";
                    if (addToCart) supervisorAddToCartActive = true;
                    try {
                      await operation();
                    } finally {
                      if (addToCart) supervisorAddToCartActive = false;
                    }
                  },
                );
                if (result.authorized) return "authorized";
                return result.reason === "CANCELLED" ||
                  result.reason === "REVOKED"
                  ? "cancelled"
                  : "denied";
              },
            }
          : null,
        // 「已在购物车」标签与卡片角标：只数当前购物车里的销售行（退货行不算），同一商品多行相加。
        cartQuantities: () => {
          requireActiveSession();
          const quantities = new Map<string, number>();
          for (const line of activePricingCart.getSnapshot().lines) {
            if (line.kind !== "sale") continue;
            const quantity = Number(line.quantity);
            if (!Number.isFinite(quantity) || quantity <= 0) continue;
            quantities.set(
              line.productCode,
              (quantities.get(line.productCode) ?? 0) + quantity,
            );
          }
          return quantities;
        },
        repository: {
          list: async (storeCode, limit, offset) => {
            assertStore(storeCode);
            const result = await specialProductsRepository.list(
              storeCode,
              limit,
              offset,
            );
            requireActiveSession();
            return result;
          },
          searchCandidates: async (storeCode, query, limit) => {
            assertStore(storeCode);
            const result =
              await specialProductsRepository.searchCandidates(
                storeCode,
                query,
                limit,
              );
            requireActiveSession();
            return result;
          },
          replaceDownloaded: async (storeCode, items) => {
            assertStore(storeCode);
            await specialProductsRepository.replaceDownloaded(
              storeCode,
              items,
            );
            requireActiveSession();
          },
          applyMark: async (
            storeCode,
            productCode,
            isSpecialProduct,
            items,
          ) => {
            assertStore(storeCode);
            await specialProductsRepository.applyMark(
              storeCode,
              productCode,
              isSpecialProduct,
              items,
            );
            requireActiveSession();
          },
          saveOrder: async (storeCode, orderedProductCodes) => {
            assertStore(storeCode);
            await specialProductsRepository.saveOrder(
              storeCode,
              orderedProductCodes,
            );
            requireActiveSession();
          },
        },
        remote: {
          getPage: async (request) => {
            assertStore(request.storeCode);
            const result = await specialProductsRemote.getPage(request);
            requireActiveSession();
            return result;
          },
          mark: async (request) => {
            assertStore(request.storeCode);
            const result = await specialProductsRemote.mark(request);
            requireActiveSession();
            return result;
          },
        },
        // 与上面同口径：每个方法都先校验当前收银员门店，返回前再确认会话仍有效。
        categories: {
          repository: {
            readSnapshot: async (storeCode) => {
              assertStore(storeCode);
              const result =
                await specialProductCategoriesRepository.readSnapshot(
                  storeCode,
                );
              requireActiveSession();
              return result;
            },
            replaceSnapshot: async (snapshot) => {
              assertStore(snapshot.storeCode);
              await specialProductCategoriesRepository.replaceSnapshot(
                snapshot,
              );
              requireActiveSession();
            },
            listCategoryProducts: async (storeCode, categoryId) => {
              assertStore(storeCode);
              const result =
                await specialProductCategoriesRepository.listCategoryProducts(
                  storeCode,
                  categoryId,
                );
              requireActiveSession();
              return result;
            },
            readSelectedCategory: async (storeCode) => {
              assertStore(storeCode);
              const result =
                await specialProductCategoriesRepository.readSelectedCategory(
                  storeCode,
                );
              requireActiveSession();
              return result;
            },
            saveSelectedCategory: async (storeCode, selection) => {
              assertStore(storeCode);
              await specialProductCategoriesRepository.saveSelectedCategory(
                storeCode,
                selection,
              );
              requireActiveSession();
            },
          },
          remote: {
            getCategories: async (request) => {
              assertStore(request.storeCode);
              const result =
                await specialProductCategoriesRemote.getCategories(request);
              requireActiveSession();
              return result;
            },
            assign: async (request) => {
              assertStore(request.storeCode);
              const result =
                await specialProductCategoriesRemote.assign(request);
              requireActiveSession();
              return result;
            },
            setOrder: async (request) => {
              assertStore(request.storeCode);
              const result =
                await specialProductCategoriesRemote.setOrder(request);
              requireActiveSession();
              return result;
            },
          },
        },
        addToCart: {
          add: async (item) => {
            const session = assertStore(item.storeCode);
            // 自己有加购权限，或者这一次是主管刚扫码放行的；两者都不是就拒绝。
            if (
              !supervisorAddToCartActive &&
              !session.permissionCodes.includes(
                SPECIAL_PRODUCTS_ADD_TO_CART_PERMISSION,
              )
            ) {
              throw new Error(
                "Special products add-to-cart permission is required.",
              );
            }
            if (
              activePricingCart.getSnapshot().lines.length === 0 &&
              !input.newTransactionGate.getGate().canStartNewTransaction
            ) {
              throw Object.assign(
                new Error(
                  "New transactions are disabled by the iPad policy gate.",
                ),
                { code: SALES_NEW_TRANSACTIONS_DISABLED },
              );
            }
            return activePricingCart.addItemWithDisposition({
              lineId: input.createId(),
              productCode: item.productCode,
              itemNumber: item.itemNumber,
              lookupCode: item.lookupCode,
              displayName: item.displayName,
              quantity: item.quantityFactor,
              unitPrice: createAud(item.retailPriceCents),
              syncProvenance: {
                referenceCode: item.referenceCode,
                priceSource: item.priceSource,
              },
              priceSource: "catalog",
            });
          },
        },
      });
    },
  };
  const receiptOrderSource = new OrderRepositoryReceiptReprintSource(
    repositories.orders,
  );
  const receiptSettlements = receiptCompletionSettlementSource(input.database);
  const frozenReceiptReprintSettings = receiptReprintSettings(baseReceiptSettings);
  const receiptReprint = new ReceiptReprintPreparationService({
    orders: receiptOrderSource,
    settings: frozenReceiptReprintSettings,
    settlements: receiptSettlements,
    nowIso: input.clock.nowIso,
  });
  // 退货单补打（「重新打印上一单」/ 精确订单补打）：先出带「重打」标记的退款小票，
  // 退货单含退款券时再追加每张券面（与 WPF 对齐、与首次出票同口径）。
  // 有冻结计划却渲染不出券面时整体抛错（失败关闭），绝不只补出小票而让顾客拿不到代金券；
  // 反查不到计划（如取消分期签发的券，不走退货履约）保持原行为，只补小票。
  const reprintRefundVoucherMaterial =
    input.database.refundVoucherPrintMaterial(input.encryptor);
  const reprintRefundVoucherRenderer =
    new ProtectedRefundVoucherReceiptRenderer(
      repositories.orders,
      reprintRefundVoucherMaterial,
      returnReceiptSettings(baseReceiptSettings),
      input.clock.now,
      input.businessTimeZone,
    );
  const withRefundVouchers = <
    P extends Readonly<{
      orderGuid: string;
      printerId: string;
      receiptBytes: Uint8Array;
    }>,
  >(prepared: P | null) =>
    appendRefundVouchersToReprint(prepared, {
      hasRefundVoucherTender: async (orderGuid) =>
        hasRefundVoucherTender(await repositories.orders.getByGuid(orderGuid)),
      resolveActionId: (orderGuid) =>
        reprintRefundVoucherMaterial.resolveActionIdByReturnOrder(orderGuid),
      renderRefundVouchers: (actionId, orderGuid) =>
        reprintRefundVoucherRenderer.render(actionId, orderGuid),
    });
  const receiptReprintWithVouchers = {
    prepareLast: async () =>
      withRefundVouchers(await receiptReprint.prepareLast()),
    prepareCurrent: async (orderGuid: string) =>
      withRefundVouchers(await receiptReprint.prepareCurrent(orderGuid)),
  };
  const remoteHistoryReceiptReprint =
    new RemoteHistoryReceiptReprintPreparationService({
      history: {
        async getDetails(orderGuid) {
          const session = currentCashier.require();
          assertTrustedCashierScope(session, input.auditMetadata);
          return new HbposRemoteHistoryApi(
            input.transport,
            session.storeCode,
          ).getDetails(orderGuid);
        },
      },
      settings: frozenReceiptReprintSettings,
      trustedStoreCode: input.auditMetadata.storeCode,
    });
  // 取消分期签发的退款券：取消后自动出券面，补打已取消分期时追加券面（与 WPF 对齐）。
  const installmentRefundVoucherPrinter: InstallmentRefundVoucherPrintService | null = input.installments
    ? new InstallmentRefundVoucherPrintService({
        materials: input.database.installmentRefundVoucherPrintMaterial(
          input.encryptor,
          input.createId,
        ),
        settings: returnReceiptSettings(baseReceiptSettings),
        printQueue: fulfilmentStore,
        trustedStoreCode: input.auditMetadata.storeCode,
        now: input.clock.now,
        // 券面「Valid until」按业务时区取日历日，不用设备时区；缺省由券面渲染器沿用布里斯班。
        ...(input.businessTimeZone !== undefined
          ? { businessTimeZone: input.businessTimeZone }
          : {}),
        requestPrintDrain: (): Promise<unknown> => fulfilment.drainAutomaticQueue(),
      })
    : null;
  const installmentHistoryReceiptReprint = input.installments
    ? new InstallmentReceiptReprintPreparationService({
        installments: new HbposInstallmentsApi(
          input.transport,
          input.auditMetadata.storeCode,
        ),
        settings: frozenReceiptReprintSettings,
        trustedStoreCode: input.auditMetadata.storeCode,
        trustedDeviceCode: input.auditMetadata.deviceCode,
        nowIso: input.clock.nowIso,
        refundVouchers: installmentRefundVoucherPrinter,
      })
    : null;
  // 分期动作（新建首付、还款、取消、作废）成功后自动出分期小票（与 WPF 对齐）。渲染复用补打的
  // 准备服务，它用的冻结设置不看「打印」开关，只要求配了打印机。
  const installmentReceiptAutoPrinter = installmentHistoryReceiptReprint
    ? new InstallmentReceiptAutoPrintService({
        receipts: installmentHistoryReceiptReprint,
        printQueue: fulfilmentStore,
        requestPrintDrain: (): Promise<unknown> => fulfilment.drainAutomaticQueue(),
      })
    : null;
  const localHistoryReceiptPreview = new LocalHistoryReceiptPreviewService({
    orders: receiptOrderSource,
    settings: receiptPreviewSettings(baseReceiptSettings),
    settlements: receiptSettlements,
  });
  const printer = input.createPrinter();
  // 中文注释：pos-domain 的 FulfilmentService 会吞掉端口异常（落 Failed / Ambiguous / 恢复态），
  // 这里只给它看的端口包一层诊断观察：抛错先写中心日志再原样抛回，返回值透传。
  const observedFulfilmentHardware = observeFulfilmentHardware(printer);
  const fulfilment = new FulfilmentService({
    store: observeFulfilmentStore(fulfilmentStore),
    printer: observedFulfilmentHardware,
    drawer: observedFulfilmentHardware,
    nowIso: input.clock.nowIso,
    createAuditId: input.createId,
    createCorrelationId: input.createId,
    auditScope: {
      storeCode: input.auditMetadata.storeCode,
      deviceCode: input.auditMetadata.deviceCode,
    },
    prepareLastReceiptReprint: () => receiptReprintWithVouchers.prepareLast(),
    prepareReceiptReprint: (orderGuid, source) => {
      if (source === "remote-history") {
        return remoteHistoryReceiptReprint.prepare(orderGuid);
      }
      if (source === "installment-history") {
        return installmentHistoryReceiptReprint
          ? installmentHistoryReceiptReprint.prepare(orderGuid)
          : Promise.resolve(null);
      }
      if (source === "payment-success") {
        return receiptReprintWithVouchers.prepareCurrent(orderGuid).then((prepared) => {
          // 中文注释：普通销售优先使用本地已结账事实；仅在精确 GUID 不存在时回退可信分期详情。
          return prepared ?? (installmentHistoryReceiptReprint
            ? installmentHistoryReceiptReprint.prepare(orderGuid)
            : null);
        });
      }
      return receiptReprintWithVouchers.prepareCurrent(orderGuid);
    },
    prepareManualDrawerOpen: async () => {
      // 手动动作只能使用本次从持久设置读取并冻结的外设；配置损坏或禁用时不猜测。
      const current = await settingsRepository.getReceiptPrinterSettings();
      if (
        !current.drawerEnabled ||
        !isValidPeripheralId(current.peripheralId)
      ) {
        return null;
      }
      return Object.freeze({ printerId: current.peripheralId });
    },
    ...(input.appUpdateTransition
      ? { operationLease: input.appUpdateTransition }
      : {}),
  });
  if (voucherBalanceMaterials) {
    voucherBalancePostSync = new VoucherBalancePostSyncService({
      api: new PostSyncVoucherLatestBalanceApi(
        new VoucherHbposApi(input.transport),
      ),
      materials: voucherBalanceMaterials,
      renderer: new VoucherBalanceReceiptRenderer(
        returnReceiptSettings(baseReceiptSettings),
      ),
      printQueue: fulfilmentStore,
      nowIso: input.clock.nowIso,
      requestPrintDrain: () => fulfilment.drainAutomaticQueue(),
    });
  }
  const remoteHistory = createHbposRemoteHistoryPresenterFactory(
    input.transport,
    resolveRemoteHistoryTrustedSession,
    () => {
      const cashierLease = currentCashier.createLease();
      const assertActive = () => {
        const active = trustedSalesSession(
          cashierLease,
          input.auditMetadata,
        );
        if (
          !active.permissionCodes.includes(
            REMOTE_HISTORY_REPRINT_PERMISSION,
          )
        ) {
          throw new Error("REMOTE_HISTORY_REPRINT_PERMISSION_REQUIRED");
        }
        return active;
      };
      return {
        canReprint: isRemoteHistoryReceiptReprintEligible,
        async reprintExistingOrder(orderGuid) {
          const session = assertActive();
          const result = await fulfilment.reprintReceipt(
            orderGuid,
            "remote-history",
            {
              actionId: input.createId(),
              permissionCode: REMOTE_HISTORY_REPRINT_PERMISSION,
              authorizationMode: "current-cashier",
              requestingCashierId: session.cashierId,
              requestingCashierName: session.cashierName,
              requestingUserGuid: session.userGuid,
              authorizingCashierId: null,
            },
            assertActive,
          );
          if (result.state !== "Printed") {
            throw Object.assign(
              new Error("Remote history receipt reprint failed."),
              {
                code:
                  result.errorCode ??
                  `REPRINT_${result.state.toUpperCase().replaceAll("-", "_")}`,
              },
            );
          }
        },
      };
    },
  );
  const localHistory = createLocalHistoryRuntime(
    input,
    currentCashier,
    fulfilment,
    localHistoryReceiptPreview,
  );
  const orderSyncStatus = input.database.orderSyncStatus();
  // 日结记录上传 outbox：保存日结后与升级后的历史日结都由同一条路径上传到 POST /api/v1/daily-closes/sync。
  // 上传范围固定为当前可信终端（storeCode/deviceCode），其它范围的行保持 pending 不动。
  const dailyCloseUpload = new DailyCloseUploadService({
    repository: input.database.dailyCloseUploads(),
    sync: new HbposDailyCloseSyncAdapter(input.transport),
    scope: () => ({
      storeCode: input.auditMetadata.storeCode,
      deviceCode: input.auditMetadata.deviceCode,
    }),
    clientKind: "Ipad",
    appVersion: input.auditMetadata.appVersion,
    now: input.clock.now,
  });
  const cashMovementUpload = new CashMovementUploadService({
    repository: input.database.cashMovementUploads(),
    sync: new HbposCashMovementSyncAdapter(input.transport),
    scope: () => ({
      storeCode: input.auditMetadata.storeCode,
      deviceCode: input.auditMetadata.deviceCode,
    }),
    clientKind: "Ipad",
    appVersion: input.auditMetadata.appVersion,
    now: input.clock.now,
  });
  const coordinator = new PosSyncCoordinator({
    outbox: repositories.outbox,
    auditRepository: repositories.audit,
    auditDelivery: repositories.auditDelivery,
    dailyCloseUpload,
    // 现金存入 / 取出上传：与开关 cashMovement.enabled 无关，注入即传（关闭开关后已有记录照常上传）。
    // scope 每轮现取可信终端范围，其它范围的行保持 pending 不动。
    cashMovementUpload,
    orderSync: settleSquareDirectBeforeUpload(
      new HbposOrderSyncAdapter(
        input.transport,
        repositories.orders,
        {
          resolver: input.database.orderSyncMaterial(
            input.encryptor,
            input.createId,
          ),
          linklyEnvironment: input.payments?.linklyEnvironment ?? null,
        },
        voucherBalancePostSync,
        // 顾客在线小票令牌：只有「客显小票二维码」开关打开时才随订单上传（关闭时不带该字段）。
        receiptQrRuntime?.orderSyncTokens ?? null,
        {
          // 现金实收 / 找零：读本机收款时落库的审计，随订单上传给服务端另存，
          // 供别的收银机重打小票和顾客在线小票打印找零。刷卡或用券收尾的混合单
          // 若完成审计尚不可用，用已追加的现金记录兜底；两者都证明不了就不带。
          settlementForOrder: async (orderGuid: string) => {
            const settlements = input.database.receiptCompletionSettlements();
            return (
              (await settlements.getByOrderGuid(orderGuid)) ??
              (await settlements.getAppendedMixedCashSettlement(orderGuid))
            );
          },
        },
        {
          // 套装子项编号：本机清单查得到才带，服务端收单后会再核对一遍。
          setCodeIdForLine: async (line) =>
            (await catalogSetCodes.find(line.storeCode, line))?.setCodeId ?? null,
        },
      ),
      input.payments?.bootstrap.squareDirectUploads,
    ),
    auditUploader: new HbposAuditBatchAdapter(
      input.transport,
      repositories.orders,
      input.auditMetadata,
    ),
    security: input.syncSecurity,
    now: input.clock.now,
    random: input.random,
    ...(input.appUpdateTransition
      ? { operationLease: input.appUpdateTransition }
      : {}),
  });
  const postCommitWork = createPostCommitWorkDrain(
    () => fulfilment.drainAutomaticQueue(),
    () => coordinator.requestDrain(),
  );
  const lifecycle = new SyncLifecycleController(coordinator);
  const syncHistory = createSyncHistoryRuntime(
    input,
    coordinator,
    currentCashier,
  );
  const createSalesCashCheckout = (cashierLease: TrustedCashierLease) =>
    createPostCommitFulfilmentCashCheckout(
      createCashCheckout(cashierLease),
      postCommitWork,
    );
  const createTerminalActionAuthorization = () => {
    const cashierLease = currentCashier.createLease();
    trustedSalesSession(cashierLease, input.auditMetadata);
    return Object.freeze({
      authorization:
        operationAuthorization ??
        createCurrentCashierSalesAuthorization(
          cashierLease,
          input.auditMetadata,
        ),
      assertActive: () => {
        trustedSalesSession(cashierLease, input.auditMetadata);
      },
      actor: () => {
        const session = trustedSalesSession(
          cashierLease,
          input.auditMetadata,
        );
        return Object.freeze({
          cashierId: session.cashierId,
          cashierName: session.cashierName,
          userGuid: session.userGuid,
        });
      },
    });
  };
  const startCatalogReset = (callerSignal: AbortSignal) =>
    runUpdateOperation(() => {
      throwIfCatalogRequestAborted(callerSignal);
      const cashierLease = currentCashier.createLease();
      const session = requireSettingsCatalogSession(
        cashierLease,
        input.auditMetadata,
        input.auditMetadata.storeCode,
        SETTINGS_CATALOG_RESET_PERMISSION,
      );
      return catalogRefreshCoordinator.start({
        storeCode: session.storeCode,
        execute: async ({ signal, onProgress }) => {
          const outcome = await downloadSettingsCatalog(
            catalogue,
            catalogRepository,
            promotionSnapshotLoader,
            cashierLease,
            input.auditMetadata,
            input.clock.nowIso,
            true,
            signal,
            onProgress,
          );
          // 中文注释：overlay 旧代际是一次 DELETE，同样等前台安静后再执行。
          void foregroundActivityPacer
            .beforeBatch()
            .then(() => catalogLookupOverlay.cleanupOldGenerations())
            .catch(() => undefined);
          return outcome;
        },
      });
    });
  const reprint = createAuthorizedFulfilmentAction({
    permissionCode: "Permissions.PosTerminal.Receipt.PrintLast",
    action: "reprint-last-receipt",
    createActionId: input.createId,
    createAuthorization: createTerminalActionAuthorization,
    execute: (authorization, assertActive) =>
      fulfilment.reprintLastReceipt(authorization, assertActive),
  });
  const currentReceiptReprint = createAuthorizedFulfilmentAction<
    [orderGuid: string]
  >({
    permissionCode: "Permissions.PosTerminal.Receipt.PrintLast",
    action: "reprint-current-receipt",
    createActionId: input.createId,
    createAuthorization: createTerminalActionAuthorization,
    operationKey: (orderGuid) => orderGuid,
    execute: (authorization, assertActive, orderGuid) =>
      fulfilment.reprintCurrentReceipt(
        orderGuid,
        authorization,
        assertActive,
      ),
  });
  const openCashDrawer = createAuthorizedFulfilmentAction({
    permissionCode: "Permissions.PosTerminal.CashDrawer.Open",
    action: "open-cash-drawer",
    createActionId: input.createId,
    createAuthorization: createTerminalActionAuthorization,
    execute: async (authorization, assertActive) => {
      const result = await fulfilment.openDrawerManually(
        authorization,
        assertActive,
      );
      if (result.state !== "not-found") return result;
      // not-found 表示没有发出任何指令，只可能是本机设置挡住了；补上原因码让收银页指明去哪里改。
      const current = await settingsRepository.getReceiptPrinterSettings();
      let errorCode: string | null = null;
      if (!isValidPeripheralId(current.peripheralId)) {
        errorCode = MANUAL_DRAWER_BLOCK_CODES.printerMissing;
      } else if (!current.drawerEnabled) {
        errorCode = MANUAL_DRAWER_BLOCK_CODES.disabled;
      }
      return { state: result.state, errorCode };
    },
  });

  // 只读查券余额：付款页在发起收款前用它提示「余额不足、请混合支付」。门店号取本机可信注册信息。
  const lookupVoucherBalance = createVoucherBalanceLookup(
    new VoucherHbposApi(input.transport),
    input.auditMetadata.storeCode,
  );
  // 后台复核查到迟到的批准时，通知停在销售页的恢复中心角标重新读取。
  const zellerLateApprovalListeners = new Set<() => void>();
  const paymentRuntime = createProductionPaymentRuntime({
    onZellerLateApproval: () => {
      for (const listener of [...zellerLateApprovalListeners]) listener();
    },
    lookupVoucherBalance,
    database: input.database,
    repositories,
    encryptor: input.encryptor,
    activeCart: activePricingCart,
    currentCashier,
    terminal: input.auditMetadata,
    clock: input.clock,
    createId: input.createId,
    connectivity: input.connectivity,
    bootstrap: input.payments?.bootstrap,
    receiptSettings: {
      getReceiptPrinterSettings: () => baseReceiptSettings.get(),
    },
    reportPaymentRecoveryFallback: input.reportPaymentRecoveryFallback,
    reportPaymentDiagnostic: input.reportPaymentDiagnostic,
    drainFulfilment: postCommitWork,
    // Blocked 礼券撤券的人工作废必须走现有主管扫码授权，且强制第二人复核；
    // 主管身份只取自授权回调，绝不使用当前登录员工或 UI 勾选。
    authorizeTenderReversalVoid: operationAuthorization
      ? async <T>(
          request: Parameters<TenderReversalVoidAuthorizer>[0],
          run: (authorization: TenderReversalVoidAuthorization) => Promise<T>,
        ): Promise<T> => {
          const requesting = currentCashier.require();
          assertTrustedCashierScope(requesting, input.auditMetadata);
          const result = await operationAuthorization.authorizeAndRun(
            {
              actionId: input.createId(),
              permissionCode: request.permissionCode,
              screen: request.screen,
              action: request.action,
              forceSupervisor: true,
            },
            async (context) => {
              const active = currentCashier.require();
              assertTrustedCashierScope(active, input.auditMetadata);
              if (active !== requesting || !context.authorizingActor) {
                throw new Error("TENDER_REVERSAL_VOID_AUTHORIZATION_REVOKED");
              }
              return run({
                authorizingActor: context.authorizingActor,
                permissionCode: context.permissionCode,
              });
            },
          );
          if (!result.authorized) {
            throw new Error(`TENDER_REVERSAL_VOID_AUTHORIZATION_${result.reason}`);
          }
          return result.value;
        }
      : undefined,
    authorizeRecovery: async (request, run) => {
      const requesting = currentCashier.require();
      assertTrustedCashierScope(requesting, input.auditMetadata);
      if (!operationAuthorization) throw new Error("PAYMENT_RECOVERY_SUPERVISOR_REQUIRED");
      const authorizationId = input.createId();
      const result = await operationAuthorization.authorizeAndRun(
        { actionId: authorizationId, permissionCode: "Permissions.PosTerminal.Payment.Confirm", screen: request.screen, action: request.action, forceSupervisor: true },
        async (context) => {
          const active = currentCashier.require();
          assertTrustedCashierScope(active, input.auditMetadata);
          if (active !== requesting || !context.authorizingActor) throw new Error("PAYMENT_RECOVERY_AUTHORIZATION_REVOKED");
          return run({ authorizationId, authorizingActor: context.authorizingActor });
        },
      );
      if (!result.authorized) throw new Error(`PAYMENT_RECOVERY_AUTHORIZATION_${result.reason}`);
      return result.value;
    },
  });
  const payments = paymentRuntime.service;
  // Square 退款结算后台检查：约 10 分钟一次只读查询同一笔退款（对齐 WPF #674）；
  // 失败只记在结算记录上，下一轮自然重试。组合根关闭时清除。
  const refundSettlementTimer = paymentRuntime.refundSettlements
    ? setInterval(() => {
        void paymentRuntime.refundSettlements?.checkSettling().catch(() => undefined);
      }, SQUARE_REFUND_SETTLEMENT_CHECK_INTERVAL_MS)
    : null;
  // Node 测试环境下不让这个后台定时器拖住进程退出；RN 的定时器没有 unref。
  (refundSettlementTimer as { unref?: () => void } | null)?.unref?.();
  // Zeller 按没付款收尾约 60 秒后再只读查一次（对齐 WPF）；没查成的记在登记表上，之后自然重试。
  const zellerLateRecheckTimer = paymentRuntime.zellerLateRechecks
    ? setInterval(() => {
        void paymentRuntime.zellerLateRechecks?.checkDue().catch(() => undefined);
      }, ZELLER_LATE_RECHECK_POLL_INTERVAL_MS)
    : null;
  (zellerLateRecheckTimer as { unref?: () => void } | null)?.unref?.();
  const installmentConfiguration = input.installments;
  const installmentActionStore = installmentConfiguration
    ? input.database.installmentActions(input.encryptor)
    : null;
  const installmentRecoveryActionStore =
    installmentActionStore ??
    input.database.installmentActions(input.encryptor);
  let prepareInstallmentAcknowledgementRecovery:
    | (() => Promise<void>)
    | null = null;
  const installmentSnapshotRepository = installmentConfiguration
    ? input.database.installmentSnapshots(input.encryptor)
    : null;
  const installments: PosInstallmentsRuntimeService =
    installmentConfiguration
    ? (() => {
        const actionStore = installmentActionStore;
        if (!actionStore) {
          throw new Error(
            "Installment action persistence is unavailable.",
          );
        }
        if (!installmentSnapshotRepository) {
          throw new Error(
            "Installment snapshot persistence is unavailable.",
          );
        }
        const bootstrap = installmentConfiguration.bootstrap;
        const persistence =
          input.database.installmentPaymentPersistence(
            input.encryptor,
            input.createId,
          );
        bootstrap.bindVoucherContextProvider(
          persistence.voucherContextForAttempt,
        );
        const installmentPayments =
          new ProductionInstallmentPaymentAdapter({
            store: persistence.providerAttempts,
            providers: bootstrap.providers,
            cardProviderSelection: {
              async loadEnabledProviders() {
                return bootstrap.providers
                  .listAvailableProviders()
                  .filter(
                    (
                      provider,
                    ): provider is InstallmentCardProvider =>
                      provider === "square" ||
                      provider === "linkly-cloud" ||
                      provider === "manual-card" ||
                      provider === "zeller",
                  );
              },
            },
            provenance: new HbposInstallmentRefundProvenance(
              input.transport,
              persistence.refundProvenance,
            ),
            voucherMaterials: persistence.voucherMaterials,
            acknowledgements: installmentAcknowledgementsOrNull(
              bootstrap,
              persistence.providerAttempts,
              input.clock.nowIso,
            ),
            createId: input.createId,
            nowIso: input.clock.nowIso,
          });
        prepareInstallmentAcknowledgementRecovery =
          installmentLegacyAcknowledgementDiscoveryOrNull(
            bootstrap,
            persistence.providerAttempts,
            input.auditMetadata,
          );
        return createProductionInstallmentRuntime({
          currentCashier,
          terminal: input.auditMetadata,
          activeCart: activePricingCart,
          // 分期全程经我们的服务器：设备有网络但服务器断开时也按离线处理，
          // 收银员直接看到「需要联网」，而不是请求发出去再失败。
          connectivity: {
            isOnline: async () =>
              (await input.connectivity.isOnline()) &&
              isPosServerReachable(input.readLinkState?.() ?? "online"),
          },
          api: new HbposInstallmentsApi(
            input.transport,
            input.auditMetadata.storeCode,
          ),
          snapshotCache:
            installmentSnapshotRepository,
          snapshotRepository: installmentSnapshotRepository,
          actionStore,
          payments: installmentPayments,
          squareDirect: {
            isEnabled: () => bootstrap.isSquareDirectEnabled?.() ?? false,
            prepare: () => bootstrap.prepareSquareDirect?.(),
          },
          ...(prepareInstallmentAcknowledgementRecovery
            ? {
                prepareProviderAcknowledgementRecovery:
                  prepareInstallmentAcknowledgementRecovery,
              }
            : {}),
          refundVoucherPrinter: installmentRefundVoucherPrinter,
          installmentReceiptPrinter: installmentReceiptAutoPrinter,
          receiptReprint: {
            canReprint: isInstallmentReceiptReprintEligible,
            execute: (installmentGuid, authorization, assertActive) =>
              fulfilment.reprintReceipt(
                installmentGuid,
                "installment-history",
                authorization,
                assertActive,
              ),
          },
          voucherIntents: persistence.voucherIntents,
          lookupVoucherBalance,
          // 分期新建 / 续付 / 取消 / 作废 / 提货的员工操作审计（旁路尽力写）。
          audit: repositories.audit,
          sha256Hex: input.sha256Hex,
          createId: input.createId,
          businessTimeZone: resolveRuntimeBusinessTimeZone(
            input.businessTimeZone,
          ),
          now: input.clock.now,
          nowIso: input.clock.nowIso,
          ...(input.systemUptimeMilliseconds
            ? { monotonicNowMilliseconds: input.systemUptimeMilliseconds }
            : {}),
          ...(input.installmentPerformanceRecorder
            ? { performanceRecorder: input.installmentPerformanceRecorder }
            : {}),
          ...(input.reportTakeover
            ? { reportTakeover: input.reportTakeover }
            : {}),
          ...(input.reportInstallmentPark
            ? { reportPark: input.reportInstallmentPark }
            : {}),
        });
      })()
    : {
        status: "unavailable",
        reason: "INSTALLMENT_PAYMENT_PERSISTENCE_MISSING",
      };
  const terminalReturnRecoveryLedger =
    input.database.returnExecutionLedger(input.encryptor, {
      createTenderGuid: input.createId,
      createAuditEventId: input.createId,
    });
  const returnRecoveryProbe = createProductionReturnRecoveryProbe({
    database: input.database,
    encryptor: input.encryptor,
    currentCashier,
    terminal: input.auditMetadata,
    createId: input.createId,
  });
  const returns: PosReturnsRuntimeService = operationAuthorization
    ? createAvailableReturnRuntime({
        input,
        repositories,
        settings: settingsRepository,
        receiptSettings: baseReceiptSettings,
        currentCashier,
        authorization: operationAuthorization,
        providerRefund: paymentRuntime.returnRefund,
        acknowledgements: paymentRuntime.acknowledgements,
        supervisorAcknowledgements: paymentRuntime.supervisorAcknowledgements,
        requestOrderSyncDrain: () => coordinator.requestDrain(),
        requestPrintDrain: () => fulfilment.drainAutomaticQueue(),
        refundVoucherMaterial: reprintRefundVoucherMaterial,
      })
    : {
        status: "unavailable",
        reason: "SUPERVISOR_AUTHENTICATION_MISSING",
      };
  // 恢复中心未结数量汇总：各路来源都是只读入口，读取失败由角标侧吞掉（不显示），不影响销售。
  // 分期工厂在 unavailable 时没有 createPresenter 等方法，按「不支持」处理。
  const installmentsForSummary =
    "createPresenter" in installments ? installments : null;
  const recoveryCenterSummary = createRecoveryCenterSummary({
    payments: payments.recoveryCenter
      ? async () =>
          (await payments.recoveryCenter!.list()).map(projectPaymentRecoveryRecord)
      : undefined,
    installmentsParked: installmentsForSummary?.parkedRecovery
      ? () => installmentsForSummary.parkedRecovery!.list()
      : undefined,
    installmentsBlocking: installmentsForSummary
      ? () => installmentsForSummary.hasRecoveryRequired()
      : undefined,
    // 用独立的只读探针而不是 returns 服务：退货运行时不可用（缺主管授权）时，本机遗留的未结退货仍要计数。
    returns: () => returnRecoveryProbe.listUnfinishedForRecoveryCenter(),
    lateApprovals: payments.recoveryCenter
      ? () => payments.recoveryCenter!.listLateApprovals()
      : undefined,
    subscribe: (listener) => {
      zellerLateApprovalListeners.add(listener);
      return () => {
        zellerLateApprovalListeners.delete(listener);
      };
    },
  });
  const settings: PosSettingsRuntimeService = input.settings
    ? createProductionSettingsComposition({
        ...input.settings,
        // 用户保存付款方式先过总部策略（锁定项抛 POS_SETTING_MANAGED，不写任何内容）；
        // 守卫通过后由同步服务经 binding 调用原始保存。
        ...(input.settings.paymentMethods
          ? {
              paymentMethods: {
                load: input.settings.paymentMethods.load,
                save: createGuardedPaymentMethodsSave({
                  load: input.settings.paymentMethods.load,
                  save: input.settings.paymentMethods.save,
                  trySet: (changes) => posSettingsService.trySet(changes),
                }),
              },
            }
          : {}),
        posSettings: {
          getView: () => posSettingsService.getView(),
          subscribe: (listener) => posSettingsService.subscribe(listener),
          load: () => posSettingsService.load(),
          syncNow: () => posSettingsService.syncNow(),
          ...(receiptQrRuntime
            ? {
                // 设置页「客显小票二维码」开关：即点即存，同样先过总部策略（在线锁定时拒绝、离线修改记审计）。
                setCustomerDisplayReceiptQr: (enabled: boolean) =>
                  posSettingsService.trySet([
                    {
                      key: POS_SETTING_KEYS.customerDisplayReceiptQr,
                      value: enabled,
                    },
                  ]),
              }
            : {}),
        },
        currentCashier,
        terminal: input.auditMetadata,
        // 设置页系统操作的员工审计：普通写入用本运行时冻结的终端 scope；
        // 换绑提交后改用新终端身份另建审计仓储写入，绝不留下旧 scope 的待传事件。
        systemAudit: {
          nowIso: input.clock.nowIso,
          append: async (events, options) => {
            await repositories.audit.append(events);
            if (!options.requestUpload) return;
            try {
              void coordinator.requestDrain().catch(() => undefined);
            } catch {
              // 唤醒上传只是尽力而为；待传事件仍会在下一次 drain 时上传。
            }
          },
          appendAfterDeviceRebind: async (build) => {
            const identity =
              await input.cashierSessionSecurity.getDeviceIdentity();
            const next = identity
              ? {
                  storeCode: identity.storeCode.trim(),
                  deviceCode: identity.deviceCode.trim(),
                }
              : null;
            if (!next?.storeCode || !next.deviceCode) {
              throw new Error("SETTINGS_AUDIT_REBOUND_SCOPE_UNAVAILABLE");
            }
            const previous = {
              storeCode: input.auditMetadata.storeCode,
              deviceCode: input.auditMetadata.deviceCode,
            };
            await input.database
              .repositories(input.encryptor, input.createId, next)
              .audit.append(build({ previous, next }));
          },
        },
        activeCart: activePricingCart,
        createId: input.createId,
        catalog: {
          getActiveMetadata: () =>
            catalogRepository.getActiveMetadata(),
          getRefreshState: catalogRefreshCoordinator.getState,
          subscribeRefresh: catalogRefreshCoordinator.subscribe,
          runExclusive: (operation) =>
            runUpdateOperation(() =>
              catalogRefreshCoordinator.runExclusive(operation),
            ),
          download: async (signal) =>
            (
              await startCatalogRefresh(
                input.auditMetadata.storeCode,
                signal,
              )
            ).summary,
          reset: async (signal) =>
            (await startCatalogReset(signal)).summary,
        },
        receiptSettings,
        receiptProfile: {
          load: (signal) => new HbposStoreApi(input.transport).getCurrentReceiptProfile(signal),
          // 「立即同步」：等在途后台同步结束后再跑一轮，随后读回最新落盘资料供设置页刷新只读展示。
          sync: async () => {
            const result = await receiptProfileSync.syncNow();
            if (result.status === "updated" || result.status === "up-to-date") {
              return {
                status: result.status,
                version: result.version,
                printer: await baseReceiptSettings.get(),
              };
            }
            return settingsReceiptProfileSyncOutcome(result);
          },
        },
        paymentConfigurationTransition: {
          run: (operation) => {
            // 支付配置保存会整应用 reload，必须复用同步、履约与目录共享的全局封门。
            if (!input.appUpdateTransition) {
              return Promise.reject(
                Object.assign(
                  new Error("Payment configuration transition is unavailable."),
                  { code: "PAYMENT_CONFIGURATION_TRANSITION_UNAVAILABLE" },
                ),
              );
            }
            return input.appUpdateTransition.runTransition(operation);
          },
        },
        pendingData: {
          read: async () => {
            const durable =
              await input.database.settingsSafety().read();
            const [
              paymentRecoveryRequired,
              returnRecoveryRequired,
              installmentRecoveryRequired,
            ] = await Promise.all([
              paymentRuntime.recoveryProbe.hasRecoveryRequired(),
              returnRecoveryProbe.hasRecoveryRequired(),
              // 被移交到恢复中心的分期动作不再挡销售，但仍是未结资金事实：切换支付配置必须照常阻断。
              installmentRecoveryActionStore
                .loadBlocking(input.auditMetadata)
                .then(
                  async (action) =>
                    action !== null ||
                    (await installmentRecoveryActionStore.hasParked(
                      input.auditMetadata,
                    )),
                ),
            ]);
            return Object.freeze({
              ...durable,
              hasFulfilmentInFlight: fulfilment.isHardwareBusy(),
              hasSyncOrAuditInFlight: coordinator.isDraining(),
              // 支付配置允许普通已耐久业务继续排队，但任何支付、分期或退货恢复
              // 都可能依赖旧通道，必须统一进入支付配置专用阻断信号。
              unresolvedPaymentCount: Math.max(
                durable.unresolvedPaymentCount,
                paymentRecoveryRequired ||
                  installmentRecoveryRequired ||
                  returnRecoveryRequired
                  ? 1
                  : 0,
              ),
              pendingReturnCount: Math.max(
                durable.pendingReturnCount,
                returnRecoveryRequired ? 1 : 0,
              ),
            });
          },
        },
        // 换店检查前先立即跑一轮同步（单飞：已在跑就并入当前这轮），不等后台定时。
        pendingUploads: {
          drain: () =>
            Promise.all([
              coordinator.requestDrain(),
              input.settings?.squareDirect?.settlePending(),
            ]),
        },
        cashDrawerTest: {
          execute: () => openCashDrawer.execute(),
        },
        printer: input.settings.printer,
        ...(input.externalDisplay
          ? { externalDisplay: input.externalDisplay }
          : {}),
      })
    : {
        status: "unavailable",
        reason: "SETTINGS_ADAPTER_MISSING",
      };
  const attendanceAudit: PosAttendanceAuditRuntimeService =
    input.attendanceAudit
      ? createProductionAttendanceAuditRuntime({
          ...input.attendanceAudit,
          currentCashier,
          terminal: input.auditMetadata,
        })
      : {
          status: "unavailable",
          reason: "ATTENDANCE_SECURITY_ADAPTER_MISSING",
        };
  // 现金存入 / 取出：开关 cashMovement.enabled 只控制销售页「钱箱」入口是否显示（默认关）。
  // 关闭后已有记录照常汇总、上传、日结，所以仓储、上传与日结口径都不读这个值。
  // 总部下发视图在 load() 之前是空的，先用本机键值初始化，再随视图订阅更新。
  const cashMovementRepository = input.database.cashMovements();
  let cashMovementEnabled = false;
  const cashMovementEnabledListeners = new Set<() => void>();
  const applyCashMovementEnabled = (enabled: boolean): void => {
    if (cashMovementEnabled === enabled) return;
    cashMovementEnabled = enabled;
    for (const listener of [...cashMovementEnabledListeners]) {
      try {
        listener();
      } catch {
        // 界面订阅方出错不能影响设置同步。
      }
    }
  };
  const syncCashMovementEnabledFromView = (): void => {
    const item = posSettingsService
      .getView()
      .items.find((entry) => entry.key === POS_SETTING_KEYS.cashMovementEnabled);
    if (item) applyCashMovementEnabled(item.value);
  };
  posSettingsService.subscribe(syncCashMovementEnabledFromView);
  const initializeCashMovementEnabled = async (): Promise<void> => {
    try {
      applyCashMovementEnabled(await posSettingsSyncStore.loadCashMovementEnabled());
    } catch {
      // 读不到本机键值按默认关闭，不阻止收银启动。
    }
    try {
      await posSettingsService.load();
      syncCashMovementEnabledFromView();
    } catch {
      // 视图加载失败时保持本机键值初始化的结果。
    }
  };
  const cashMovement: PosCashMovementRuntimeService = {
    isCashMovementEnabled: () => cashMovementEnabled,
    subscribeCashMovementEnabled: (listener) => {
      cashMovementEnabledListeners.add(listener);
      return () => {
        cashMovementEnabledListeners.delete(listener);
      };
    },
    createRuntime: () => {
      assertRuntimeInitialized(initialize);
      const cashierLease = currentCashier.createLease();
      // 没有可信收银员时这里直接抛 CURRENT_CASHIER_REQUIRED。
      trustedSalesSession(cashierLease, input.auditMetadata);
      return createCashMovementRuntime({
        repository: cashMovementRepository,
        authorization: operationAuthorization,
        session: () => {
          const session = trustedSalesSession(cashierLease, input.auditMetadata);
          return {
            cashierId: session.cashierId,
            cashierName: session.cashierName,
            userGuid: session.userGuid,
            storeCode: session.storeCode,
            deviceCode: session.deviceCode,
            permissionCodes: session.permissionCodes,
          };
        },
        businessTimeZone: resolveRuntimeBusinessTimeZone(input.businessTimeZone),
        now: input.clock.now,
        createId: input.createId,
        readHardwareSettings: async () => {
          const settings = await baseReceiptSettings.get();
          return {
            printEnabled: settings.printEnabled,
            drawerEnabled: settings.drawerEnabled,
            peripheralId: settings.peripheralId,
            paper: settings.paper,
            brandName: settings.brandName,
            storeName: settings.storeName,
          };
        },
        hardware: printer,
        requestDrain: () => coordinator.requestDrain(),
      });
    },
  };
  const combinedInitialize = createCombinedTerminalInitializer(
    heldCartInitialize,
    paymentRuntime.initializeRecovery,
    async () => {
      dailyCloseReceiptSettings = await baseReceiptSettings.get();
      await initializeCashMovementEnabled();
      await receiptQrRuntime?.initialize();
      await balloonBooking.initialize();
      await customerDisplayCoordinator?.initialize();
      await recoverVoucherBalancePrints();
    },
  );
  const initialize = (() =>
    combinedInitialize().catch((error: unknown) => {
      // 中文注释：组合根在 initialize 前已订阅全局 scope；初始化失败不能把旧闭包留给重试 runtime。
      disposeDeviceScopeListener();
      throw error;
    })) as TerminalCartInitializer;
  Object.defineProperty(initialize, "isReady", {
    configurable: false,
    enumerable: false,
    value: () => combinedInitialize.isReady(),
    writable: false,
  });
  const createHeldOrdersOrchestrator = (
    cashierLease: TrustedCashierLease = currentCashier.createLease(),
  ): HeldOrdersOrchestrator => {
    const session = trustedSalesSession(cashierLease, input.auditMetadata);
    if (!operationAuthorization) {
      throw new Error("Supervisor authorization is unavailable.");
    }
    return new HeldOrdersOrchestrator({
      repository: repositories.heldOrderRecords,
      activeCart: createHeldActiveCartPort(activePricingCart),
      authorization: createHeldOrderAuthorization(
        operationAuthorization,
        input.createId,
        cashierLease,
      ),
      identity: session,
      createId: input.createId,
      nowIso: input.clock.nowIso,
      // 取单 / 删除 / 强制释放的员工审计（旁路尽力写，scope 为本运行时终端身份）。
      audit: repositories.audit,
    });
  };
  const sharedHeldOrdersApi = new SharedHeldOrderNetworkApi(input.transport);
  const sharedHeldOrderPublicationQueue =
    input.database.sharedHeldOrderPublicationQueue();
  const sharedHeldOrderPublicationWorker =
    new SharedHeldOrderPublicationWorker({
      queue: sharedHeldOrderPublicationQueue,
      api: sharedHeldOrdersApi,
      encryptor: input.encryptor,
      nowIso: input.clock.nowIso,
      scope: {
        storeCode: input.auditMetadata.storeCode,
        deviceCode: input.auditMetadata.deviceCode,
      },
    });
  sharedHeldOrderPublicationLoop = new SharedHeldOrderPublicationLoop({
    worker: sharedHeldOrderPublicationWorker,
    scheduler:
      input.sharedHeldOrderPublicationScheduler ??
      {
        every(intervalMs, task) {
          const timer = setInterval(task, intervalMs);
          return () => clearInterval(timer);
        },
      },
    intervalMs: 10_000,
  });
  const createSharedHeldOrdersCoordinator = (
    cashierLease: TrustedCashierLease = currentCashier.createLease(),
  ) => {
    const session = trustedSalesSession(cashierLease, input.auditMetadata);
    const claims = input.database.sharedHeldOrderClaims(input.encryptor);
    const localPublications =
      input.database.sharedHeldOrderLocalPublication(input.encryptor);
    const coordinator = new SharedHeldOrderCoordinator({
      api: sharedHeldOrdersApi,
      claims,
      localPublications,
      activeCart: createHeldActiveCartPort(activePricingCart),
      identity: session,
      isRecallParked: (binding) =>
        repositories.heldOrderRecords.isRecallParkedForRecovery(binding),
      createId: input.createId,
      nowIso: input.clock.nowIso,
    });
    const forceRelease = operationAuthorization
      ? async (holdGuid: string, reason: string): Promise<HeldOrderActionResult> => {
          const authorization = createHeldOrderAuthorization(
            operationAuthorization,
            input.createId,
            cashierLease,
          );
          const authorized = await authorization.authorizeAndRun(
            {
              permissionCode: RECALL_RESTORE_PERMISSION,
              action: "release",
            },
            () => coordinator.forceRelease(holdGuid, reason),
          );
          return authorized.authorized
            ? { ok: true, code: "force-released", holdId: authorized.value.holdGuid }
            : { ok: false, code: "authorization-denied", holdId: holdGuid };
        }
      : null;
    return {
      takeRemoteHold: (holdGuid: string) => coordinator.takeRemoteHold(holdGuid),
      recallLocalPublication: async (holdGuid: string) => {
        trustedSalesSession(cashierLease, input.auditMetadata);
        const publicationLoop = sharedHeldOrderPublicationLoop!;
        // 本机取回与后台发布共用屏障：先等在途 publish 完整收口，再建立
        // OfflineOrigin claim，避免迟到 publish 让已取回挂单重新出现在远端。
        await publicationLoop.pauseAndWait();
        try {
          trustedSalesSession(cashierLease, input.auditMetadata);
          return await coordinator.recallLocalPublication(holdGuid);
        } finally {
          try {
            trustedSalesSession(cashierLease, input.auditMetadata);
            publicationLoop.resume();
          } catch {
            // 换班、锁屏或 runtime 关闭后绝不复活后台发布循环。
          }
        }
      },
      reconcileClaims: () => coordinator.reconcileClaims(),
      ownerRelease: (holdGuid: string) => coordinator.ownerRelease(holdGuid),
      cancelOwnedHold: async (holdGuid: string): Promise<void> => {
        trustedSalesSession(cashierLease, input.auditMetadata);
        const publicationLoop = sharedHeldOrderPublicationLoop!;
        await publicationLoop.pauseAndWait();
        try {
          // 等待期间可能换班或锁屏；调用服务端前必须重新验证原 cashier lease。
          const activeSession = trustedSalesSession(
            cashierLease,
            input.auditMetadata,
          );
          try {
            await sharedHeldOrdersApi.cancel(holdGuid);
          } catch (error: unknown) {
            if (!isSharedHeldOrderNotFound(error)) throw error;
            const cart = await localPublications.loadDeletePending(holdGuid, {
              storeCode: activeSession.storeCode,
              deviceCode: activeSession.deviceCode,
            });
            if (!cart) throw error;

            // 404 不能直接当作已删除：旧 publish 即使客户端超时，仍可能稍后
            // 抵达服务端。用相同 HoldGuid/幂等键补建权威事实，再取消为稳定终态；
            // 后到的 publish 只会重放同一条 Cancelled，不会复活挂单。
            trustedSalesSession(cashierLease, input.auditMetadata);
            const published = await sharedHeldOrdersApi.publish({
              holdGuid,
              storeCode: activeSession.storeCode,
              deviceCode: activeSession.deviceCode,
              cart,
              idempotencyKey: holdGuid,
            });
            if (published.status === "Cancelled") return;
            if (published.status !== "Pending") {
              throw new SharedHeldOrderCoordinatorError(
                "CONFLICT",
                "服务端挂单已进入不可取消终态，本地删除保持阻断。",
              );
            }
            trustedSalesSession(cashierLease, input.auditMetadata);
            await sharedHeldOrdersApi.cancel(holdGuid);
          }
        } finally {
          try {
            trustedSalesSession(cashierLease, input.auditMetadata);
            publicationLoop.resume();
          } catch {
            // 换班、锁屏或 runtime 关闭后绝不复活后台发布循环。
          }
        }
      },
      ...(forceRelease ? { forceRelease } : {}),
      runPublicationOnce: () => {
        trustedSalesSession(cashierLease, input.auditMetadata);
        return sharedHeldOrderPublicationLoop!.runNow();
      },
    };
  };
  reconcileSharedHeldOrdersAfterSignIn = async () => {
    await createSharedHeldOrdersCoordinator().reconcileClaims();
  };
  const capabilities: PosRuntimeCapabilities = {
    catalog: { status: "available" },
    cashCheckout: { status: "available" },
    fulfilment: { status: "available" },
    // 无原生模块时 adapter 本身会返回明确失败结果，启动不触碰硬件也不会崩溃。
    printerAdapter: { status: "available" },
    // 钱箱适配器已经接通；每笔现金单的 drawerDisposition 再按冻结的登录权限决定。
    cashDrawer: { status: "available" },
    receiptReprint: { status: "available" },
    // SQLCipher 始终提供只读容量预检；最终额度仍由现金订单同一事务内的 CAS 扣减。
    offlineReturns: { status: "available" },
    returns: returns.status === "available"
      ? { status: "available" }
      : { status: "unavailable", reason: returns.reason },
    payments: payments.status === "available"
      ? { status: "available" }
      : { status: "unavailable", reason: payments.blockers.join(",") },
    installments:
      "createPresenter" in installments
        ? { status: "available" }
        : { status: "unavailable", reason: installments.reason },
    supervisorAuthorization: operationAuthorization
      ? { status: "available" }
      : {
          status: "unavailable",
          reason: "SUPERVISOR_AUTHENTICATION_MISSING",
        },
  };

  const catalog: PosCatalogRuntimeService = {
    findExact: (lookupCode) =>
      localSalesCatalog.findExact(lookupCode),
    findExactCandidates: (lookupCode) =>
      localSalesCatalog.findExactCandidates(lookupCode),
    findSetSale: (line) => localSalesCatalog.findSetSale(line),
    searchByName: (query, limit, offset) =>
      localSalesCatalog.searchByName(query, limit, offset),
    getCurrentCatalog: async (request) => {
      throwIfCatalogRequestAborted(request.signal);
      requireCatalogDownloadSession(
        currentCashier,
        input.auditMetadata,
        request.storeCode,
      );
      const summary = await catalogRepository.getActiveMetadata();
      throwIfCatalogRequestAborted(request.signal);
      return summary;
    },
    getRefreshState: catalogRefreshCoordinator.getState,
    subscribeRefresh: catalogRefreshCoordinator.subscribe,
    downloadAndActivate: (request) =>
      runUpdateOperation(() => {
        throwIfCatalogRequestAborted(request.signal);
        const cashierLease = currentCashier.createLease();
        return executeCatalogDownload(
          cashierLease,
          request.storeCode,
          request.signal ?? new AbortController().signal,
          request.onProgress ?? (() => undefined),
        );
      }),
  };

  // 所有同步组合完成后才订阅全局事件，避免后续构造异常留下不可达的旧 runtime 闭包。
  unsubscribeDeviceScopeChange = subscribeDeviceScopeChange((change) => {
    if (
      change.previous.storeCode !== input.auditMetadata.storeCode ||
      change.previous.deviceCode !== input.auditMetadata.deviceCode
    ) {
      return;
    }
    // 中文注释：外部 Keychain/bus 回调只负责收口；它异常时仍必须同步废弃旧收银员和购物车。
    try {
      input.cashierSessionSecurity.invalidateAuthorizationForDeviceScope();
    } catch {
      // 进程内 cashier/cart 的 fail-closed 边界不能依赖外部回调成功。
    }
    invalidateCurrentCashier();
    // 设备换了分店 / 设备号：旧分店的广告不能留在客显上，停播并连广告一起清。
    advertisementAutoStartAllowed = false;
    customerDisplayAdvertisementPlayback?.stop();
    try {
      void customerDisplaySensitiveContentGuard
        ?.clearSensitiveContent()
        .catch(() => undefined);
    } catch {
      // 客显尚未初始化时没有内容可清。
    }
    activePricingCart.invalidateForDeviceScope();
  });

  return {
    initialize,
    shutdownBackgroundWork: (() => {
      let shutdown: Promise<void> | null = null;
      return () => {
        // runtime 重载会重新构造组合根；先解除 scope 订阅，避免旧 cashier/cart 闭包被永久保留。
        disposeDeviceScopeListener();
        // 中止在途的下发资料同步请求，之后的触发一律跳过。
        receiptProfileSync.dispose();
        catalogSetCodeSync.dispose();
        posSettingsService.dispose();
        cashMovementEnabledListeners.clear();
        receiptQrRuntime?.dispose();
        balloonBooking.dispose();
        if (refundSettlementTimer !== null) clearInterval(refundSettlementTimer);
        if (zellerLateRecheckTimer !== null) clearInterval(zellerLateRecheckTimer);
        // 停止商品缩略图的排队与完成回调，退出后不再触发客显刷新。
        customerDisplayProductImageResolver?.dispose();
        // 广告在登录页就可能已启动（没有收银员），关闭 runtime 时必须停掉定时器，也不再允许晚到的启动。
        advertisementAutoStartAllowed = false;
        customerDisplayAdvertisementPlayback?.stop();
        shutdown ??= Promise.all([
          catalogRefreshCoordinator.shutdown(),
          sharedHeldOrderPublicationLoop!.shutdown(),
        ]).then(() => undefined);
        return shutdown;
      };
    })(),
    attendanceAudit,
    appUpdateSafety: {
      getSnapshot: async () => {
        const cartBefore = activePricingCart.getSnapshot().lines.length > 0;
        const writeBefore =
          activePricingCart.hasPendingExclusiveOperation() &&
          input.appUpdateTransition?.isCriticalSectionActive() !==
            true;
        let hasUnresolvedPayment = true;
        let hasRecoveryRequired = true;
        // 具体是哪本账在拦：只用于更新提示与中心日志，不影响上面两个布尔值的失败关闭语义。
        const blockingDetails: AppUpdateRestartBlockDetail[] = [];
        try {
          const probe = paymentRuntime.recoveryProbe;
          if (typeof probe.describeBlocking === "function") {
            const kinds = await probe.describeBlocking();
            blockingDetails.push(...kinds);
            hasUnresolvedPayment = kinds.length > 0;
          } else {
            hasUnresolvedPayment = await probe.hasRecoveryRequired();
          }
        } catch {
          // 支付耐久状态无法证明稳定时保持阻断，不影响独立核验退货状态。
          blockingDetails.push("payment-check-failed");
        }
        try {
          // 分期 legacy 发现只冻结可验证环境；不提交金融操作，随后统一检查三类耐久恢复。
          await prepareInstallmentAcknowledgementRecovery?.();
          const [payment, lifecycle, acknowledgement] =
            await Promise.all([
              installmentRecoveryActionStore.loadBlocking(
                input.auditMetadata,
              ),
              installmentRecoveryActionStore.loadLifecycleBlocking(
                input.auditMetadata,
              ),
              installmentRecoveryActionStore
                .loadProviderAcknowledgementPending?.(
                  input.auditMetadata,
                ) ?? Promise.resolve(null),
            ]);
          if (
            Number(Boolean(payment)) +
              Number(Boolean(lifecycle)) +
              Number(Boolean(acknowledgement)) >
            1
          ) {
            throw new Error(
              "Multiple installment actions require recovery.",
            );
          }
          if (payment !== null) blockingDetails.push("installment-payment");
          if (lifecycle !== null) blockingDetails.push("installment-lifecycle");
          if (acknowledgement !== null) blockingDetails.push("installment-ack");
          hasUnresolvedPayment =
            hasUnresolvedPayment ||
            payment !== null ||
            lifecycle !== null ||
            acknowledgement !== null;
          // 被移交到恢复中心的分期动作（parked）不再挡销售，但仍是未结资金事实：
          // App 更新重启必须照常阻断，不能被「移交」绕过。hasParked 只数行、不解密，保守阻断；
          // 放在上面三类明细记录之后，读取它失败时不会丢掉已经确定的阻断来源。
          if (
            await installmentRecoveryActionStore.hasParked(
              input.auditMetadata,
            )
          ) {
            blockingDetails.push("installment-parked");
            hasUnresolvedPayment = true;
          }
        } catch {
          // 分期 action、lifecycle 或 ACK 读取失败时仍按需要恢复处理。
          hasUnresolvedPayment = true;
          blockingDetails.push("installment-check-failed");
        }
        try {
          hasRecoveryRequired =
            await terminalReturnRecoveryLedger.hasRecoverableForTerminal(
              input.auditMetadata,
            );
          if (hasRecoveryRequired) blockingDetails.push("return-recovery");
        } catch {
          // 退货终端恢复读取失败同样不能当成安全。
          blockingDetails.push("return-check-failed");
        }
        return Object.freeze({
          // 只有确实被拦时才带细项，空闲快照保持原有形状。
          ...(blockingDetails.length > 0
            ? { blockingDetails: Object.freeze([...blockingDetails]) }
            : {}),
          hasActiveCart:
            cartBefore ||
            activePricingCart.getSnapshot().lines.length > 0,
          hasUnresolvedPayment,
          hasPendingDurableWrite:
            writeBefore ||
            (activePricingCart.hasPendingExclusiveOperation() &&
              input.appUpdateTransition?.isCriticalSectionActive() !==
                true),
          hasRecoveryRequired,
          hasCatalogRefreshInFlight:
            catalogRefreshCoordinator.getState().kind === "running",
          hasSyncOrAuditInFlight: coordinator.isDraining(),
          hasFulfilmentInFlight: fulfilment.isHardwareBusy(),
        });
      },
    },
    catalog,
    catalogRefresh: catalogRefreshCoordinator,
    receiptSettings,
    receiptProfileSync: {
      requestSync: (trigger) => receiptProfileSync.requestSync(trigger),
    },
    posSettingsSync: {
      requestSync: (trigger) => posSettingsService.requestSync(trigger),
      reportConnectivity: (isOnline) =>
        posSettingsService.reportConnectivity(isOnline),
    },
    setCodeSync: { requestSync: () => catalogSetCodeSync.requestSync() },
    promotionSync: {
      requestSync: (trigger) => requestPromotionRefresh(trigger),
    },
    fulfilment: {
      drainAutomaticQueue: () => fulfilment.drainAutomaticQueue(),
      retryFailedPrint: (jobId) => fulfilment.retryFailedPrint(jobId),
      retryFailedDrawer: (eventId) => fulfilment.retryFailedDrawer(eventId),
      reprintCurrentReceipt: (orderGuid) =>
        currentReceiptReprint.execute(orderGuid),
      reprint,
      openCashDrawer,
    },
    sync: {
      requestDrain: () => coordinator.requestDrain(),
      readPendingOrderSyncCount: () =>
        orderSyncStatus.readPendingOrderSyncCount(),
      subscribeDrainSettled: (listener) =>
        coordinator.subscribeDrainSettled(listener),
      onApplicationStarted: () => lifecycle.onApplicationStarted(),
      onForeground: async () => {
        await recoverVoucherBalancePrints();
        return lifecycle.onForeground();
      },
      onNetworkChanged: (isOnline) => lifecycle.onNetworkChanged(isOnline),
      shutdown: () => lifecycle.shutdown(),
    },
    payments,
    operationAuthorization: operationAuthorization
      ? {
          status: "available",
          getState: () => operationAuthorization.getState(),
          subscribe: (listener) => operationAuthorization.subscribe(listener),
          submitSupervisorBarcode: (barcode) =>
            operationAuthorization.submitSupervisorBarcode(barcode),
          cancel: (actionId) => operationAuthorization.cancel(actionId),
        }
      : {
          status: "unavailable",
          reason: "SUPERVISOR_AUTHENTICATION_MISSING",
        },
    cashierSession,
    localHistory,
    remoteHistory,
    specialProducts,
    customerDisplay:
      customerDisplayCoordinator && customerDisplayPublisher
        ? {
            status: "available",
            getStatus: () => customerDisplayPublisher.getStatus(),
            setEnabled: (enabled) =>
              customerDisplayPublisher.setEnabled(enabled),
            subscribe: (listener) =>
              customerDisplayPublisher.subscribe(listener),
            showCart: () => customerDisplayCoordinator.showCart(),
            showPayment: () => customerDisplayCoordinator.showPayment(),
            showChange: (changeCents) =>
              customerDisplayCoordinator.showChange(changeCents),
            showSuccess: (changeCents) =>
              customerDisplayCoordinator.showSuccess(changeCents),
            clearSensitiveContent: () =>
              customerDisplaySensitiveContentGuard!.clearSensitiveContent(),
            setAdvert: (advert) =>
              customerDisplayCoordinator.setAdvert(advert),
            refreshAdvertisements: (force = false) => {
              const playback =
                customerDisplayAdvertisementPlayback;
              if (!playback) return Promise.resolve("unavailable");
              const session = currentCashier.require();
              assertTrustedCashierScope(
                session,
                input.auditMetadata,
              );
              return playback.refresh(session.storeCode, force);
            },
            advanceAdvertisement: () =>
              customerDisplayAdvertisementPlayback?.advance() ??
              Promise.resolve(false),
            stopAdvertisements: () => {
              customerDisplayAdvertisementPlayback?.stop();
            },
            setCashierLoginScreenActive: (active) => {
              if (cashierLoginScreenActive === active) return;
              cashierLoginScreenActive = active;
              // 有收银员登录时广告照常播，和停在哪个页面无关。
              if (cashierSignedIn) return;
              if (active) {
                void resumeAdvertisementsOnLoginScreen();
                return;
              }
              // 没有收银员又离开了登录页（回首页入口、去网络检测等）：停播并撤下广告，客显回到待机画面。
              customerDisplayAdvertisementPlayback?.stop();
              try {
                void customerDisplayCoordinator
                  .setAdvert(null)
                  .catch(() => undefined);
              } catch {
                // 协调器已销毁（旧 runtime）时没有画面可撤。
              }
            },
          }
        : {
            status: "unavailable",
            reason: "EXTERNAL_DISPLAY_ADAPTER_MISSING",
          },
    cashMovement,
    balloonBooking: balloonBooking.runtime,
    ...(receiptQrRuntime ? { receiptQr: receiptQrRuntime.service } : {}),
    dailyClose: {
      createPresenter: () => {
        assertRuntimeInitialized(initialize);
        const cashierLease = currentCashier.createLease();
        const session = trustedSalesSession(
          cashierLease,
          input.auditMetadata,
        );
        const receipt = dailyCloseReceiptSettings;
        if (!receipt) {
          throw new Error("DAILY_CLOSE_SETTINGS_NOT_INITIALIZED");
        }
        const assertActiveScope = (
          storeCode: string,
          deviceCode: string,
        ) => {
          const active = trustedSalesSession(
            cashierLease,
            input.auditMetadata,
          );
          if (
            storeCode !== active.storeCode ||
            deviceCode !== active.deviceCode
          ) {
            throw new Error("DAILY_CLOSE_SCOPE_MISMATCH");
          }
          return active;
        };
        return new DailyClosePresenter({
          businessTimeZone: resolveRuntimeBusinessTimeZone(
            input.businessTimeZone,
          ),
          createId: input.createId,
          audit: repositories.audit,
          identity: {
            cashierId: session.cashierId,
            cashierName: session.cashierName,
            userGuid: session.userGuid,
            deviceCode: session.deviceCode,
            permissions: session.permissionCodes,
            storeCode: session.storeCode,
          },
          now: input.clock.now,
          receiptLocale: receipt.locale,
          receiptPaper: receipt.paper,
          brandName: receipt.brandName,
          storeName: receipt.storeName || session.storeCode,
          returnPolicy: receipt.returnPolicy,
          // 日结保存并打印成功后自动锁定：复用手动锁屏链路，审计原因区分为 DAILY_CLOSE_AUTO_LOCK。
          ...(cashierLock
            ? {
                autoLock: {
                  lock: () =>
                    cashierLock.lock(
                      trustedSalesSession(cashierLease, input.auditMetadata),
                      "DAILY_CLOSE_AUTO_LOCK",
                    ),
                },
              }
            : {}),
          repository: {
            async summarize(scope) {
              assertActiveScope(scope.storeCode, scope.deviceCode);
              const result =
                await dailyCloseRepository.summarize(scope);
              assertActiveScope(
                result.storeCode,
                result.deviceCode,
              );
              return result;
            },
            async saveArchive(commit) {
              const active = assertActiveScope(
                commit.archive.storeCode,
                commit.archive.deviceCode,
              );
              if (
                commit.archive.savedCashierId !== active.cashierId ||
                commit.archive.savedCashierName !== active.cashierName
              ) {
                throw new Error("DAILY_CLOSE_CASHIER_MISMATCH");
              }
              const result =
                await dailyCloseRepository.saveArchive(commit);
              // 日结已耐久归档：唤醒同步协调器上传。唤醒失败（含同步抛出）绝不能让“日结已保存”变成失败，
              // 上传由 pending 状态保证，之后的启动/前台/联网/定时唤醒仍会补传。
              try {
                void coordinator.requestDrain().catch(() => undefined);
              } catch {
                // 同步抛出的唤醒异常同样忽略。
              }
              assertActiveScope(
                result.archive.storeCode,
                result.archive.deviceCode,
              );
              return result;
            },
            async getArchive(closeId) {
              const active = trustedSalesSession(
                cashierLease,
                input.auditMetadata,
              );
              const archive =
                await dailyCloseRepository.getArchive(closeId);
              trustedSalesSession(cashierLease, input.auditMetadata);
              if (
                archive &&
                (archive.storeCode !== active.storeCode ||
                  archive.deviceCode !== active.deviceCode)
              ) {
                throw new Error("DAILY_CLOSE_SCOPE_MISMATCH");
              }
              return archive;
            },
            async listArchives(scope) {
              assertActiveScope(scope.storeCode, scope.deviceCode);
              const archives =
                await dailyCloseRepository.listArchives(scope);
              for (const archive of archives) {
                assertActiveScope(
                  archive.storeCode,
                  archive.deviceCode,
                );
              }
              return archives;
            },
          },
          printer: {
            async print(job) {
              assertActiveScope(
                job.archive.storeCode,
                job.archive.deviceCode,
              );
              const currentSettings =
                dailyCloseReceiptSettings ?? receipt;
              // 故意不看「自动打印」（printEnabled）：那个开关管的是付款、现金存取后要不要自动出票，
              // 日结是店员自己点「保存并打印」或「补打」，点了就要出纸。
              // 2026-12-13 Kotara：开关被关掉后，保存和补打都直接报失败，店员看不出原因。
              const printerId = currentSettings.peripheralId;
              if (!printerId) {
                throw Object.assign(
                  new Error(DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE),
                  { code: DAILY_CLOSE_PRINTER_NOT_SELECTED_CODE },
                );
              }
              // 有存入 / 取出时回单要打印按原因的明细：存档只存合计，明细按存档自己的营业日窗口重新汇总；
              // 读取失败只丢明细（回单只打合计），不影响日结回单本身。
              let cashMovementByReason:
                | Awaited<
                    ReturnType<typeof cashMovementRepository.summarizePeriod>
                  >["byReason"]
                | undefined;
              if (job.archive.cashInCents > 0 || job.archive.cashOutCents > 0) {
                try {
                  cashMovementByReason = (
                    await cashMovementRepository.summarizePeriod({
                      businessDate: job.archive.businessDate,
                      periodFromIso: job.archive.periodFromIso,
                      periodToIso: job.archive.periodToIso,
                      storeCode: job.archive.storeCode,
                      deviceCode: job.archive.deviceCode,
                    })
                  ).byReason;
                } catch {
                  cashMovementByReason = undefined;
                }
              }
              const receiptInput = {
                archive: job.archive,
                cashMovementByReason,
                locale: currentSettings.locale,
                paper: currentSettings.paper,
                reprint: job.reprint,
                brandName: currentSettings.brandName,
                storeName:
                  currentSettings.storeName || session.storeCode,
                returnPolicy: currentSettings.returnPolicy,
                // 平板日结单与现金单的 Archive 行改印 8 位短码并新增 Code128 条码（closeId 非 GUID 的历史记录自动保持原样）。
                // 手持端的同一段组合代码没有传这个开关，出纸内容不变。
                archiveBarcode: true,
              };
              try {
                await printer.connect(printerId);
              } catch (error) {
                throw dailyClosePrinterConnectError(error);
              }
              const result = await printer.print(
                `daily-close:${job.archive.closeId}:${input.createId()}`,
                dailyCloseReceiptToEscPosBytes(
                  buildDailyCloseReceipt(receiptInput),
                ),
              );
              if (result.status !== "printed") {
                throw Object.assign(
                  new Error("DAILY_CLOSE_PRINT_NOT_CONFIRMED"),
                  {
                    code:
                      result.errorCode ??
                      "DAILY_CLOSE_PRINT_NOT_CONFIRMED",
                  },
                );
              }
              // 日结单打完驱动会自动切纸；现金单作为第二个任务单独出一张，随现金封存交接（对齐 WPF #478）。
              // 日结单已确认打印，现金单失败时用专用错误码如实告知，不重复打印日结单。
              const cashSlipResult = await printer.print(
                `daily-close-cash-slip:${job.archive.closeId}:${input.createId()}`,
                dailyCloseReceiptToEscPosBytes(
                  buildDailyCloseCashSlip({
                    ...receiptInput,
                    returnPolicy: undefined,
                  }),
                ),
              ).catch((): { status: "failed" } => ({ status: "failed" }));
              if (cashSlipResult.status !== "printed") {
                throw Object.assign(
                  new Error("DAILY_CLOSE_CASH_SLIP_NOT_CONFIRMED"),
                  { code: "DAILY_CLOSE_CASH_SLIP_NOT_CONFIRMED" },
                );
              }
              trustedSalesSession(
                cashierLease,
                input.auditMetadata,
              );
            },
          },
        });
      },
    },
    sales: {
      createPresenter: () => {
        assertRuntimeInitialized(initialize);
        const cashierLease = currentCashier.createLease();
        const session = trustedSalesSession(cashierLease, input.auditMetadata);
        const heldOrders = operationAuthorization
          ? createHeldOrdersOrchestrator(cashierLease)
          : null;
        const sharedHeldOrders = createSharedHeldOrdersCoordinator(cashierLease);
        return createConnectedSalesPresenter({
          activeCartSession: activePricingCart,
          catalog,
          catalogRevalidation,
          cashCheckout: createSalesCashCheckout(cashierLease),
          identity: session,
          sessionGuard: {
            assertActive: () => {
              trustedSalesSession(cashierLease, input.auditMetadata);
            },
          },
          newTransactionGate: {
            canStartNewTransaction: () =>
              input.newTransactionGate.getGate()
                .canStartNewTransaction,
          },
          ...(heldOrders
            ? {
                hold: {
                  hold: (cart) =>
                    holdCurrentCart(
                      activePricingCart,
                      heldOrders,
                      cart,
                    ),
                },
              }
            : {}),
          // 优先释放共享 claim；仅明确不存在共享 claim 时，才按 legacy fence
          // 释放本地挂单。其他共享错误保持 fail-closed，避免制造孤儿状态。
          releaseRecalledCart: {
            releaseRecalledCart: async (holdGuid) => {
              try {
                await sharedHeldOrders.ownerRelease(holdGuid);
                return;
              } catch (error: unknown) {
                if (
                  !heldOrders ||
                  !(error instanceof SharedHeldOrderCoordinatorError) ||
                  error.code !== "NOT_FOUND"
                ) {
                  throw error;
                }
              }
              const result = await heldOrders.release(holdGuid);
              if (!result.ok) throw heldOrderFailure(result);
            },
          },
          ...(cashierLock
            ? {
                lock: {
                  lock: () =>
                    cashierLock.lock(
                      trustedSalesSession(cashierLease, input.auditMetadata),
                    ),
                },
              }
            : {}),
          createCheckoutIntentId: input.createId,
          createLineId: input.createId,
          operationSecurity: {
            authorization:
              operationAuthorization ??
              createCurrentCashierSalesAuthorization(
                cashierLease,
                input.auditMetadata,
              ),
            audit: repositories.audit,
            createActionId: input.createId,
            createAuditEventId: input.createId,
            nowIso: input.clock.nowIso,
          },
        });
      },
    },
    heldOrders: {
      createPresenter: () => {
        assertRuntimeInitialized(initialize);
        return new HeldOrdersPresenter(createHeldOrdersOrchestrator(), {
          ...(input.businessTimeZone !== undefined
            ? { businessTimeZone: input.businessTimeZone }
            : {}),
          currentDeviceCode: input.auditMetadata.deviceCode,
          now: input.clock.now,
        });
      },
    },
    sharedHeldOrders: {
      api: sharedHeldOrdersApi,
      listLocalShareState: () => {
        const session = currentCashier.require();
        assertTrustedCashierScope(session, input.auditMetadata);
        return sharedHeldOrderPublicationQueue.listShareStates(
          {
            storeCode: input.auditMetadata.storeCode,
            deviceCode: input.auditMetadata.deviceCode,
          },
          500,
        );
      },
      requestShare: async (holdGuid: string) => {
        assertRuntimeInitialized(initialize);
        const session = currentCashier.require();
        assertTrustedCashierScope(session, input.auditMetadata);
        const outcome = await sharedHeldOrderPublicationQueue.requestShare({
          holdId: holdGuid,
          scope: {
            storeCode: input.auditMetadata.storeCode,
            deviceCode: input.auditMetadata.deviceCode,
          },
          requestedAtIso: input.clock.nowIso(),
        });
        if (outcome === "requested" || outcome === "already-requested") {
          // 意图已耐久写入；网络失败由原发布队列的退避/重试保留，不能回滚用户点击。
          if (sharedHeldOrderPublicationLoop) {
            void sharedHeldOrderPublicationLoop.runNow().catch(() => {
              // runNow 的失败只影响本次唤醒，不影响已写入的 share_requested_at_iso。
            });
          }
        }
        return outcome;
      },
      createCoordinator: createSharedHeldOrdersCoordinator,
    },
    syncHistory,
    returns,
    installments,
    recoveryCenterSummary,
    settings,
    capabilities,
  };
}

function installmentAcknowledgementsOrNull(
  bootstrap: PaymentProviderRuntimeBootstrap,
  ledger: import("./production-installment-payment-adapter").InstallmentProviderAttemptStorePort,
  nowIso: () => string,
): PaymentAcknowledgementService | null {
  let candidate: unknown;
  try {
    candidate = bootstrap.providers.get("linkly-cloud") as unknown;
  } catch {
    // Linkly 是可选 provider；未安装时不能让分期生产组合在启动阶段失败。
    return null;
  }
  if (!candidate || typeof candidate !== "object" || !("acknowledge" in candidate) || typeof candidate.acknowledge !== "function") return null;
  const reconciler = installmentLegacyReconcilerOrNull(candidate);
  return new PaymentAcknowledgementService({
    ledger: ledger as PaymentAcknowledgementLedgerPort,
    acknowledger: candidate as LinklyPaymentAcknowledgementPort,
    ...(reconciler ? { legacyReconciler: reconciler } : {}),
    nowIso,
  });
}

function installmentLegacyReconcilerOrNull(candidate: object): LinklyLegacyAcknowledgementReconciler | null {
  if (!("reconcileLegacy" in candidate) || typeof candidate.reconcileLegacy !== "function") return null;
  const reconcile = candidate.reconcileLegacy as (attempt: import("../contracts").PaymentAttempt) => Promise<unknown>;
  return {
    async reconcileLegacy(attempt) {
      // provider 的核验会读取自身冻结的连接配置，脱离实例调用会丢失 this。
      const result = await reconcile.call(candidate, attempt);
      return result && typeof result === "object" && "environment" in result && typeof result.environment === "string" ? result.environment : null;
    },
  };
}

function installmentLegacyAcknowledgementDiscoveryOrNull(
  bootstrap: PaymentProviderRuntimeBootstrap,
  ledger: import("./production-installment-payment-adapter").InstallmentProviderAttemptStorePort,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): (() => Promise<void>) | null {
  let candidate: unknown;
  try {
    candidate = bootstrap.providers.get("linkly-cloud") as unknown;
  } catch {
    // 与 ACK 服务保持相同的可选依赖语义，缺少 Linkly 时跳过只读旧记录发现。
    return null;
  }
  if (!candidate || typeof candidate !== "object") return null;
  const list = "listUnacknowledgedSessions" in candidate
    ? candidate.listUnacknowledgedSessions
    : null;
  const reconcile = installmentLegacyReconcilerOrNull(candidate);
  const find = ledger.findLegacyLinklyAttemptForSession;
  const verify = ledger.verifyProviderEnvironment;
  if (typeof list !== "function" || !reconcile || !find || !verify) return null;
  let discovery: Promise<void> | null = null;
  return async () => {
    if (discovery) return discovery;
    // 只读后端占用会话，再以完整 session 与 CAS 冻结环境；离线时不把历史猜成 pending。
    discovery = (async () => {
      const sessions = await (list as () => Promise<readonly { sessionId: string; environment: string; idempotencyKey?: string }[]>).call(candidate);
      for (const session of sessions) {
        // 旧分期没有 session projection；必须同时有后端回传的本地稳定 UID 才可窄查。
        if (typeof session.idempotencyKey !== "string") continue;
        const attempt = await find.call(ledger, terminal, session.sessionId, session.idempotencyKey);
        if (!attempt) continue;
        const environment = await reconcile.reconcileLegacy(attempt);
        if (environment !== session.environment) continue;
        await verify.call(ledger, attempt, environment);
      }
    })().catch(() => {
      // 后端不可达保留旧事实；下次启动重试只读发现，绝不发送退款/付款。
      discovery = null;
    });
    return discovery;
  };
}

function createCurrentCashierSalesAuthorization(
  cashierLease: TrustedCashierLease,
  terminal: HbposAuditMetadata,
): SalesOperationAuthorizationPort {
  return Object.freeze({
    async authorizeAndRun<T>(
      request: Readonly<{ permissionCode: string }>,
      operation: (
        context: SalesAuthorizedOperationContext,
      ) => T | Promise<T>,
    ) {
      const session = trustedSalesSession(cashierLease, terminal);
      if (!session.permissionCodes.includes(request.permissionCode)) {
        return Object.freeze({
          authorized: false as const,
          reason: "PERMISSION_DENIED",
        });
      }
      return Object.freeze({
        authorized: true as const,
        value: await operation({
          authorizationMode: "current-cashier",
          requestingCashierId: session.cashierId,
          authorizingCashierId: null,
          permissionCode: request.permissionCode,
        }),
      });
    },
  });
}

function createAuthorizedFulfilmentAction<
  TArguments extends readonly unknown[] = [],
>(input: Readonly<{
  permissionCode: string;
  action: string;
  createActionId(): string;
  operationKey?(...args: TArguments): string;
  createAuthorization(): Readonly<{
    authorization: SalesOperationAuthorizationPort;
    assertActive(): void;
    actor(): Readonly<{
      cashierId: string;
      cashierName: string | null;
      userGuid: string | null;
    }>;
  }>;
  execute(
    authorization: FulfilmentAuthorizationContext,
    assertActive: () => void,
    ...args: TArguments
  ): Promise<FulfilmentActionResult>;
}>): Readonly<{
  status: "available";
  execute(
    ...args: TArguments
  ): Promise<PosAuthorizedFulfilmentActionResult>;
}> {
  const inFlightByOperation = new Map<
    string,
    Promise<PosAuthorizedFulfilmentActionResult>
  >();

  return Object.freeze({
    status: "available" as const,
    execute(...args: TArguments): Promise<PosAuthorizedFulfilmentActionResult> {
      // 同一 UI 动作在完成前复用同一 Promise 和 actionId，避免双击绕过履约幂等。
      const operationKey = input.operationKey?.(...args) ?? "singleton";
      const inFlight = inFlightByOperation.get(operationKey);
      if (inFlight) return inFlight;

      let started: Promise<PosAuthorizedFulfilmentActionResult>;
      try {
        const authorization = input.createAuthorization();
        const actionId = input.createActionId();
        started = authorization.authorization
          .authorizeAndRun(
            {
              actionId,
              permissionCode: input.permissionCode,
              screen: "sales",
              action: input.action,
            },
            async (context) => {
              authorization.assertActive();
              const actor = authorization.actor();
              if (actor.cashierId !== context.requestingCashierId) {
                throw new Error("FULFILMENT_REQUESTING_CASHIER_MISMATCH");
              }
              const result = await input.execute(
                {
                  actionId,
                  permissionCode: context.permissionCode,
                  authorizationMode: context.authorizationMode,
                  requestingCashierId: context.requestingCashierId,
                  requestingCashierName: actor.cashierName,
                  requestingUserGuid: actor.userGuid,
                  authorizingCashierId: context.authorizingCashierId,
                },
                authorization.assertActive,
                ...args,
              );
              // 履约终态已与审计原子落库后必须返回真实结果；此处再查旧 lease
              // 只会把不可撤销的成功伪装成失败，并诱发新 actionId 重复硬件动作。
              return result;
            },
          )
          .then((result) =>
            result.authorized
              ? result.value
              : Object.freeze({
                  state: "denied" as const,
                  errorCode: result.reason,
                }),
          );
      } catch (error) {
        reportSwallowedError({
          area: "fulfilment",
          action: input.action,
          errorCode: "NO_ACTIVE_CASHIER",
          error,
        });
        started = Promise.resolve(
          Object.freeze({
            state: "denied" as const,
            errorCode: "NO_ACTIVE_CASHIER",
          }),
        );
      }

      const tracked = started.finally(() => {
        inFlightByOperation.delete(operationKey);
      });
      inFlightByOperation.set(operationKey, tracked);
      return tracked;
    },
  });
}

async function downloadSettingsCatalog(
  service: CatalogSnapshotService,
  repository: ReturnType<PosDatabase["catalogSnapshots"]>,
  promotionSnapshotLoader: ActivePromotionSnapshotLoader,
  cashierLease: TrustedCashierLease,
  terminal: HbposAuditMetadata,
  nowIso: () => string,
  reset: boolean,
  signal: AbortSignal,
  onProgress?: CatalogRefreshProgressObserver | undefined,
): Promise<CatalogRefreshOutcome> {
  throwIfCatalogRequestAborted(signal);
  const permissionCode = reset
    ? SETTINGS_CATALOG_RESET_PERMISSION
    : SETTINGS_CATALOG_DOWNLOAD_PERMISSION;
  const session = requireSettingsCatalogSession(
    cashierLease,
    terminal,
    terminal.storeCode,
    permissionCode,
  );
  let outcome: CatalogRefreshOutcome | null = null;
  const request = {
    storeCode: session.storeCode,
    signal,
    ...(onProgress ? { onProgress } : {}),
    beforeActivate: () => {
      requireSettingsCatalogSession(
        cashierLease,
        terminal,
        session.storeCode,
        permissionCode,
      );
    },
    afterActivate: async (activation: CatalogActivationResult) => {
      const fallback = catalogSummaryFromActivation(activation);
      let active: CatalogSummary;
      try {
        const verified = await repository.getActiveMetadata();
        if (!matchesActivation(verified, activation)) {
          outcome = {
            kind: "activated-with-warning",
            summary: fallback,
            warningCode: "catalog-activation-verification-failed",
          };
          return;
        }
        active = verified;
      } catch {
        outcome = {
          kind: "activated-with-warning",
          summary: fallback,
          warningCode: "catalog-activation-verification-failed",
        };
        return;
      }
      try {
        const after = requireSettingsCatalogSession(
          cashierLease,
          terminal,
          session.storeCode,
          permissionCode,
        );
        const promotionReload = await promotionSnapshotLoader.load({
          storeCode: after.storeCode,
          asOfIso: nowIso(),
        });
        if (
          promotionReload.status !== "loaded" ||
          promotionReload.snapshotId !== active.snapshotId
        ) {
          throw new Error("Catalog promotion runtime reload failed.");
        }
        outcome = { kind: "complete", summary: active };
      } catch {
        outcome = {
          kind: "activated-with-warning",
          summary: active,
          warningCode: "catalog-runtime-reload-failed",
        };
      }
    },
  };
  let activation: CatalogActivationResult;
  if (reset) {
    activation = await service.resetAndRedownload(request);
  } else {
    activation = await service.downloadAndActivate(request);
  }
  // 中文注释：目录一旦激活，后续验证/重载异常必须显示安全告警，不能误报为旧目录仍在使用。
  return (
    outcome ?? {
      kind: "activated-with-warning",
      summary: catalogSummaryFromActivation(activation),
      warningCode: "catalog-activation-verification-failed",
    }
  );
}

/**
 * 普通目录下载统一走 runtime 级 single-flight；发起时冻结 cashier lease，并在
 * 激活前及运行时促销重载时复核，页面离开不会改变该安全边界。
 */
async function downloadRuntimeCatalog(
  service: CatalogSnapshotService,
  repository: ReturnType<PosDatabase["catalogSnapshots"]>,
  promotionSnapshotLoader: ActivePromotionSnapshotLoader,
  cashierLease: TrustedCashierLease,
  terminal: HbposAuditMetadata,
  nowIso: () => string,
  signal: AbortSignal,
  onProgress: CatalogRefreshProgressObserver,
): Promise<CatalogRefreshOutcome> {
  const session = requireCatalogDownloadLease(
    cashierLease,
    terminal,
    terminal.storeCode,
  );
  let outcome: CatalogRefreshOutcome | null = null;
  const result = await service.downloadAndActivate({
    storeCode: session.storeCode,
    signal,
    onProgress,
    beforeActivate: () => {
      throwIfCatalogRequestAborted(signal);
      requireCatalogDownloadLease(
        cashierLease,
        terminal,
        session.storeCode,
      );
    },
    afterActivate: async (activation) => {
      const fallback = catalogSummaryFromActivation(activation);
      let active: CatalogSummary;
      try {
        const verified = await repository.getActiveMetadata();
        if (!matchesActivation(verified, activation)) {
          outcome = {
            kind: "activated-with-warning",
            summary: fallback,
            warningCode: "catalog-activation-verification-failed",
          };
          return;
        }
        active = verified;
      } catch {
        outcome = {
          kind: "activated-with-warning",
          summary: fallback,
          warningCode: "catalog-activation-verification-failed",
        };
        return;
      }
      try {
        const after = requireCatalogDownloadLease(
          cashierLease,
          terminal,
          session.storeCode,
        );
        const promotionReload = await promotionSnapshotLoader.load({
          storeCode: after.storeCode,
          asOfIso: nowIso(),
        });
        if (
          promotionReload.status !== "loaded" ||
          promotionReload.snapshotId !== active.snapshotId
        ) {
          throw new Error("Catalog promotion runtime reload failed.");
        }
        outcome = { kind: "complete", summary: active };
      } catch {
        outcome = {
          kind: "activated-with-warning",
          summary: active,
          warningCode: "catalog-runtime-reload-failed",
        };
      }
    },
  });
  return outcome ?? {
    kind: "activated-with-warning",
    summary: catalogSummaryFromActivation(result),
    warningCode: "catalog-activation-verification-failed",
  };
}

function createAvailableReturnRuntime(input: Readonly<{
  input: ProductionPosRuntimeCompositionDependencies;
  repositories: PosRepositoryBundle;
  settings: ReturnType<PosDatabase["settings"]>;
  receiptSettings: Pick<PosReceiptSettingsService, "get">;
  currentCashier: CurrentCashierSession;
  authorization: OperationAuthorizationService;
  providerRefund: ReturnType<
    typeof createProductionPaymentRuntime
  >["returnRefund"];
  acknowledgements: ReturnType<
    typeof createProductionPaymentRuntime
  >["acknowledgements"];
  supervisorAcknowledgements: ReturnType<
    typeof createProductionPaymentRuntime
  >["supervisorAcknowledgements"];
  requestOrderSyncDrain: () => Promise<unknown>;
  /** 消费打印 / 钱箱队列；物化只写 Queued 任务，不会自己出纸。 */
  requestPrintDrain: () => Promise<unknown>;
  /** 与「重新打印上一单」共用同一份二次加密券面材料端口（每次组合只创建一份）。 */
  refundVoucherMaterial: ReturnType<
    PosDatabase["refundVoucherPrintMaterial"]
  >;
}>): PosReturnsRuntimeService {
  const receiptRenderer = new OrderRepositoryReturnReceiptRenderer(
    input.repositories.orders,
    returnReceiptSettings(input.receiptSettings),
  );
  const refundVoucherReceiptRenderer =
    new ProtectedRefundVoucherReceiptRenderer(
      input.repositories.orders,
      input.refundVoucherMaterial,
      returnReceiptSettings(input.receiptSettings),
      input.input.clock.now,
      // 券面「Valid until」按业务时区取日历日，不用设备时区；缺省由渲染器沿用布里斯班。
      input.input.businessTimeZone,
    );
  const fulfilment = new ReturnFulfilmentRuntime({
    plans: input.input.database.returnFulfilmentPlans(
      input.input.encryptor,
    ),
    resolveDrawerPrinterId: () =>
      resolveReturnDrawerPrinterId(input.settings),
    renderReceipt: (identity) => {
      if (identity.receiptKind === "refund-voucher") {
        // 券码只在专用渲染调用内从二次密文短暂恢复，绝不进入普通订单投影。
        return refundVoucherReceiptRenderer.render(
          identity.actionId,
          identity.returnOrderGuid,
        );
      }
      // 刷卡 + 退款券混合退款：券面追加在退货小票之后、同一 print job。
      return renderRefundReceiptWithVouchers({
        renderReceipt: () => receiptRenderer.render(identity.returnOrderGuid),
        hasRefundVoucherTender: async () =>
          hasRefundVoucherTender(
            await input.repositories.orders.getByGuid(identity.returnOrderGuid),
          ),
        renderRefundVouchers: () =>
          refundVoucherReceiptRenderer.render(
            identity.actionId,
            identity.returnOrderGuid,
          ),
      });
    },
  });
  const runtime = createProductionReturnRuntime({
    database: input.input.database,
    repositories: input.repositories,
    encryptor: input.input.encryptor,
    currentCashier: input.currentCashier,
    terminal: input.input.auditMetadata,
    authorization: input.authorization,
    historyApi: new HbposReturnHistoryApi(input.input.transport),
    connectivity: input.input.connectivity,
    cashRefund: new ProductionReturnCashRefundAdapter(),
    onlineRefund: new ProductionReturnOnlineRefundRouter({
      providerRefund: input.providerRefund,
      cashAttempts: input.input.database.returnApiAttempts(input.input.encryptor),
      nowIso: input.input.clock.nowIso,
    }),
    ...(input.acknowledgements
      ? { acknowledgements: input.acknowledgements }
      : {}),
    // 退款结果未知时的主管结案（未退款 / 继续等待）；ACK 失败只留队列。
    supervisorResolution: input.input.database.returnSupervisorResolutions({
      createResolutionId: input.input.createId,
      createAuditEventId: input.input.createId,
    }),
    ...(input.supervisorAcknowledgements
      ? { supervisorAcknowledgements: input.supervisorAcknowledgements }
      : {}),
    // 退货端口抛错 / 返回「未知」时的原始异常诊断（执行器会把它们吞成「结果未知」）。
    reportDiagnostic: input.input.reportReturnDiagnostic,
    reportTakeover: input.input.reportTakeover,
    // 中文注释：Zeller 原付款默认退回原卡，前提是本机此刻选的刷卡通道就是 Zeller（每次查单时现读）。
    // 选的是别家通道、改用手动刷卡，或这个构建不开放 Zeller 时，Zeller 原付款只能现金 / 代金券代替退款。
    // 这里不看联网状态（getSelectionAvailability）：原卡退的路由不随「服务器断开 / 没有网络」改变。
    zellerOriginalRefundAvailable: () => {
      const providers = input.input.payments?.bootstrap.providers;
      return (
        (
          providers?.getSelectionAvailability?.("zeller") ??
          providers?.getAvailability("zeller")
        )?.available === true
      );
    },
    squareOfflineRefund: input.input.payments?.bootstrap.squareOfflineRefund,
    isServerReachable: () =>
      isPosServerReachable(input.input.readLinkState?.() ?? "online"),
    fulfilment: {
      materializeAction: (actionId) =>
        fulfilment.materializeAction(actionId),
      drainPending: createPostCommitWorkDrain(
        drainPrintQueueAfterReturnFulfilment(
          () => fulfilment.drainPending(),
          input.requestPrintDrain,
        ),
        input.requestOrderSyncDrain,
      ),
    },
    sha256Hex: input.input.sha256Hex,
    createId: input.input.createId,
    nowIso: input.input.clock.nowIso,
    ...(input.input.appUpdateTransition
      ? { operationLease: input.input.appUpdateTransition }
      : {}),
  });
  return Object.freeze({
    status: "available" as const,
    ...runtime,
    createPresenter: () => {
      // 进退货页就在后台准备好令牌：断线以后再领就来不及了。
      input.input.payments?.bootstrap.prepareSquareDirect?.();
      return runtime.createPresenter();
    },
  });
}

function createTerminalCartInitializer(
  repository: PosRepositoryBundle["heldOrderRecords"],
  activeCart: ActivePricingCartSession,
  scope: TerminalCartScope,
): TerminalCartInitializer {
  let ready = false;
  let inFlight: Promise<void> | null = null;
  const normalizedScope = {
    storeCode: requiredCashierSessionText(scope.storeCode, "Terminal store code"),
    deviceCode: requiredCashierSessionText(
      scope.deviceCode,
      "Terminal device code",
    ),
  };

  const initialize = (() => {
    if (ready) return Promise.resolve();
    if (inFlight) return inFlight;
    const operation = initializeTerminalCartFence(
      repository,
      activeCart,
      normalizedScope,
    )
      .then(() => {
        ready = true;
      })
      .finally(() => {
        if (inFlight === operation) inFlight = null;
      });
    inFlight = operation;
    return operation;
  }) as TerminalCartInitializer;
  Object.defineProperty(initialize, "isReady", {
    configurable: false,
    enumerable: false,
    value: () => ready,
    writable: false,
  });
  return initialize;
}

function createCombinedTerminalInitializer(
  terminalCart: TerminalCartInitializer,
  initializePaymentRecovery: () => Promise<void>,
  initializeOptionalServices?: (() => Promise<void>) | undefined,
): TerminalCartInitializer {
  let ready = false;
  let inFlight: Promise<void> | null = null;
  const initialize = (() => {
    if (ready) return Promise.resolve();
    if (inFlight) return inFlight;
    // Held-order fence 必须先恢复；若 RecallActive 已占用购物车，支付恢复应失败关闭。
    const operation = terminalCart()
      .then(initializePaymentRecovery)
      .then(() => initializeOptionalServices?.())
      .then(() => {
        ready = true;
      })
      .finally(() => {
        if (inFlight === operation) inFlight = null;
      });
    inFlight = operation;
    return operation;
  }) as TerminalCartInitializer;
  Object.defineProperty(initialize, "isReady", {
    configurable: false,
    enumerable: false,
    value: () => ready,
    writable: false,
  });
  return initialize;
}

async function initializeTerminalCartFence(
  repository: PosRepositoryBundle["heldOrderRecords"],
  activeCart: ActivePricingCartSession,
  scope: TerminalCartScope,
): Promise<void> {
  const fence = await repository.getTerminalFence(scope);
  if (!fence) return;
  assertFenceScope(fence, scope);

  if (fence.kind === "HoldClear") {
    const confirmed = await repository.confirmHoldCartCleared({
      scope,
      holdId: fence.holdId,
    });
    if (!confirmed) {
      throw new Error("Terminal HoldClear fence could not be confirmed.");
    }
    return;
  }

  const binding = recallBindingFromFence(fence);
  // 这笔取单已随异常付款移交恢复中心：购物车不再属于它，锁车只会挡住后面的收银。
  if (await repository.isRecallParkedForRecovery(binding)) return;
  // 启动时绝不读取或展示上一位收银员的冻结购物车；只保存私有 binding 并锁住
  // 普通编辑。之后必须由已登录收银员完成双权限 recover/release 才能继续。
  activeCart.blockForRecallRecovery(binding);
}

function isSharedHeldOrderNotFound(error: unknown): boolean {
  return error instanceof SharedHeldOrderApiError &&
    (error.status === 404 || error.code === "SHARED_HELD_ORDER_NOT_FOUND");
}

function createHeldActiveCartPort(
  activeCart: ActivePricingCartSession,
): ActivePricingCartPort {
  return {
    runExclusive: (operation) =>
      activeCart.runExclusive((lease) =>
        operation({
          read: () => lease.read(),
          blockForRecallRecovery: (recallBinding) => {
            lease.blockForRecallRecovery(recallBinding);
          },
          replace: (pricingState, recallBinding) => {
            lease.replace(pricingState, recallBinding);
          },
          setRecallBinding: (recallBinding) => {
            lease.setRecallBinding(recallBinding);
          },
        }),
      ),
  };
}

function createHeldOrderAuthorization(
  service: OperationAuthorizationService,
  createId: () => string,
  cashierLease: TrustedCashierLease,
): HeldOrderAuthorizationPort {
  return {
    async authorizeAndRun(input, operation) {
      const result = await service.authorizeAndRun(
        {
          actionId: requiredCashierSessionText(
            createId(),
            "Authorization action id",
          ),
          permissionCode: input.permissionCode,
          screen: "held-orders",
          action: input.action,
        },
        () => {
          cashierLease.get();
          return operation();
        },
      );
      return result.authorized
        ? { authorized: true, value: result.value }
        : { authorized: false };
    },
  };
}

async function holdCurrentCart(
  activeCart: ActivePricingCartSession,
  heldOrders: HeldOrdersOrchestrator,
  cart: CartSnapshot,
): Promise<void> {
  if (!activeCart.isCurrentCartSnapshot(cart)) {
    throw Object.assign(
      new Error("Held order cart snapshot is stale."),
      { code: ACTIVE_PRICING_CART_STALE_SNAPSHOT },
    );
  }
  const result = await heldOrders.hold();
  if (!result.ok) throw heldOrderFailure(result);
}

function heldOrderFailure(result: HeldOrderActionResult): Error {
  return Object.assign(
    new Error(`Held order action failed: ${result.code}.`),
    { code: result.code, holdId: result.holdId },
  );
}

function assertRuntimeInitialized(initializer: TerminalCartInitializer): void {
  if (!initializer.isReady()) {
    throw new Error("POS terminal cart runtime is not initialized.");
  }
}

function trustedSalesSession(
  cashierLease: TrustedCashierLease,
  metadata: HbposAuditMetadata,
): AuthenticatedSalesSession {
  const session = cashierLease.get();
  assertTrustedCashierScope(session, metadata);
  return session;
}

function assertTrustedCashierScope(
  session: TrustedCashierSession,
  metadata: HbposAuditMetadata,
): void {
  const storeCode = requiredCashierSessionText(
    session.storeCode,
    "Cashier store code",
  );
  const deviceCode = requiredCashierSessionText(
    session.deviceCode,
    "Cashier device code",
  );
  if (
    storeCode !== metadata.storeCode ||
    deviceCode !== metadata.deviceCode
  ) {
    throw new Error("Authenticated cashier session does not match this terminal.");
  }
}

function requireCatalogDownloadSession(
  currentCashier: CurrentCashierSession,
  metadata: HbposAuditMetadata,
  requestedStoreCode: string,
): TrustedCashierSession {
  const session = currentCashier.require();
  assertTrustedCashierScope(session, metadata);
  if (!session.permissionCodes.includes(CATALOG_DOWNLOAD_PERMISSION)) {
    throw Object.assign(
      new Error("Catalog download permission is required."),
      { code: "CATALOG_DOWNLOAD_PERMISSION_REQUIRED" },
    );
  }
  if (requestedStoreCode.trim() !== session.storeCode) {
    throw new Error("Catalog download store does not match the current cashier.");
  }
  return session;
}

function requireCatalogDownloadLease(
  cashierLease: TrustedCashierLease,
  metadata: HbposAuditMetadata,
  requestedStoreCode: string,
): TrustedCashierSession {
  const session = cashierLease.get();
  assertTrustedCashierScope(session, metadata);
  if (!session.permissionCodes.includes(CATALOG_DOWNLOAD_PERMISSION)) {
    throw Object.assign(
      new Error("Catalog download permission is required."),
      { code: "CATALOG_DOWNLOAD_PERMISSION_REQUIRED" },
    );
  }
  if (requestedStoreCode.trim() !== session.storeCode) {
    throw new Error("Catalog download store does not match the current cashier.");
  }
  return session;
}

/** Settings 必须绑定原发起 cashier lease，并在每个激活边界复核其专属权限。 */
function requireSettingsCatalogSession(
  cashierLease: TrustedCashierLease,
  metadata: HbposAuditMetadata,
  requestedStoreCode: string,
  permissionCode: string,
): TrustedCashierSession {
  const session = cashierLease.get();
  assertTrustedCashierScope(session, metadata);
  if (!session.permissionCodes.includes(permissionCode)) {
    throw Object.assign(
      new Error("Settings catalog permission is required."),
      { code: "SETTINGS_CATALOG_PERMISSION_REQUIRED" },
    );
  }
  if (requestedStoreCode.trim() !== session.storeCode) {
    throw new Error("Catalog download store does not match the current cashier.");
  }
  return session;
}

function throwIfCatalogRequestAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("Catalog refresh was cancelled.");
  }
}

function catalogSummaryFromActivation(
  result: CatalogActivationResult,
): CatalogSummary {
  return {
    snapshotId: result.snapshotId,
    catalogVersion: result.catalogVersion,
    itemCount: result.itemCount,
    activatedAt: result.activatedAt,
  };
}

function matchesActivation(
  active: CatalogSummary | null,
  result: Pick<CatalogActivationResult, "snapshotId" | "catalogVersion" | "itemCount">,
): active is CatalogSummary {
  return active !== null &&
    active.snapshotId === result.snapshotId &&
    active.catalogVersion === result.catalogVersion &&
    active.itemCount === result.itemCount;
}

function assertFenceScope(
  fence: TerminalCartFence,
  scope: TerminalCartScope,
): void {
  if (
    fence.scope.storeCode !== scope.storeCode ||
    fence.scope.deviceCode !== scope.deviceCode
  ) {
    throw new Error("Terminal cart fence scope mismatch.");
  }
}

function recallBindingFromFence(
  fence: TerminalCartFence,
): RecallActiveBinding {
  if (fence.kind !== "RecallActive" || !fence.recallAttemptId) {
    throw new Error("RecallActive terminal fence is incomplete.");
  }
  return {
    kind: "recalled",
    scope: fence.scope,
    holdId: fence.holdId,
    recallAttemptId: fence.recallAttemptId,
  };
}

function createCashierSessionFacade(
  authentication: Pick<CashierAuthenticationService, "login">,
  security: CashierSessionSecurityConfiguration,
  currentCashier: CurrentCashierSession,
  operationAuthorization: OperationAuthorizationService | null,
  terminalScope: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">,
): PosCashierSessionRuntimeService {
  let inFlight: Promise<PosCashierSummary> | null = null;

  return {
    signIn(userBarcode) {
      if (inFlight) {
        return Promise.reject(
          Object.assign(
            new Error("Another cashier sign-in is already in progress."),
            { code: "CASHIER_SIGN_IN_IN_PROGRESS" },
          ),
        );
      }

      const operation = signInCashier({
        authentication,
        security,
        currentCashier,
        operationAuthorization,
        terminalScope,
        userBarcode,
      });
      inFlight = operation;
      return operation.then(
        (summary) => {
          if (inFlight === operation) inFlight = null;
          return summary;
        },
        (error: unknown) => {
          if (inFlight === operation) inFlight = null;
          throw error;
        },
      );
    },
  };
}

async function signInCashier(input: Readonly<{
  authentication: Pick<CashierAuthenticationService, "login">;
  security: CashierSessionSecurityConfiguration;
  currentCashier: CurrentCashierSession;
  operationAuthorization: OperationAuthorizationService | null;
  terminalScope: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">;
  userBarcode: string;
}>): Promise<PosCashierSummary> {
  const userBarcode = requiredCashierSessionText(
    input.userBarcode,
    "Cashier barcode",
  );
  const authenticationEpoch = input.currentCashier.beginAuthentication();
  input.operationAuthorization?.clearRequestingCashier();

  try {
    // 先撤销上一位收银员的 bearer；底层在线或离线登录成功后才会写入新票据。
    await input.security.clearAuthorization();
    const deviceIdentity = await input.security.getDeviceIdentity();
    if (!deviceIdentity) {
      throw Object.assign(
        new Error("Registered device identity is required for cashier sign-in."),
        { code: "DEVICE_IDENTITY_REQUIRED" },
      );
    }
    const expectedDevice = {
      storeCode: requiredCashierSessionText(
        deviceIdentity.storeCode,
        "Device store code",
      ),
      deviceCode: requiredCashierSessionText(
        deviceIdentity.deviceCode,
        "Device code",
      ),
    };
    if (
      expectedDevice.storeCode !== input.terminalScope.storeCode ||
      expectedDevice.deviceCode !== input.terminalScope.deviceCode
    ) {
      throw new Error("Registered device identity does not match this POS runtime.");
    }

    const result = await input.authentication.login({
      ...expectedDevice,
      userBarcode,
    });
    const summary = input.currentCashier.activate(
      authenticationEpoch,
      result,
      expectedDevice,
    );
    const session = input.currentCashier.require();
    input.operationAuthorization?.activateRequestingCashier({
      cashierId: session.cashierId,
      cashierName: session.cashierName,
      userGuid: session.userGuid,
      storeCode: session.storeCode,
      deviceCode: session.deviceCode,
      permissions: session.permissionCodes,
    });
    return summary;
  } catch (error: unknown) {
    input.currentCashier.clear();
    input.operationAuthorization?.clearRequestingCashier();
    try {
      await input.security.clearAuthorization();
    } catch {
      // 登录已经失败；二次 Keychain 清理失败不能掩盖原始拒绝，但可信 session 仍为空。
    }
    throw error;
  }
}

/**
 * 登录审计是旁路事实，不得消耗订单/支付/目录测试共用的业务 ID 序列。
 * 它只作为审计幂等键使用，不承载安全凭据或金额身份。
 */
function createOperationAuditId(): string {
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(
    /[x]/gu,
    () => Math.floor(Math.random() * 16).toString(16),
  );
}

const LOGIN_AUDIT_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;

/**
 * 「被拒」= 服务端或本机明确不允许这台设备 / 这名员工登录（设备停用、门店范围不符、403）；
 * 其余（条码无效、离线缓存缺失、网络 / 服务端故障、紧急码过期等）记 Failed。
 * 服务端对「条码无效」与「员工已停用」统一回 401 CASHIER_LOGIN_FAILED，无法再细分。
 */
const LOGIN_DENIED_CODES: ReadonlySet<string> = new Set([
  "DEVICE_LOCKED",
  "DEVICE_SCOPE_FORBIDDEN",
  "CASHIER_SESSION_SCOPE_INVALID",
  "CASHIER_SESSION_REVOKED",
  "EMERGENCY_TOKEN_WRONG_STORE",
]);

/**
 * 登录失败的审计结论。只读取错误对象上的结构化字段（code / kind / status / networkCode / name），
 * 绝不读 message：服务端原文或本地异常文本不进审计。返回 null 表示不是一次真实的登录尝试。
 */
function cashierLoginFailureAudit(error: unknown): Readonly<{
  outcome: "Failed" | "Denied";
  reasonCode: string;
  safeMessage: string;
}> | null {
  const details =
    error && typeof error === "object"
      ? (error as {
          code?: unknown;
          kind?: unknown;
          status?: unknown;
          networkCode?: unknown;
          name?: unknown;
        })
      : {};
  const code =
    typeof details.code === "string" &&
    LOGIN_AUDIT_CODE_PATTERN.test(details.code)
      ? details.code
      : null;
  // 上一次登录仍在进行时的重复提交没有触达认证，不算一次登录尝试。
  if (code === "CASHIER_SIGN_IN_IN_PROGRESS") return null;
  const kind =
    details.kind === "transport" ||
    details.kind === "http" ||
    details.kind === "envelope"
      ? details.kind
      : null;
  const status =
    typeof details.status === "number" && Number.isSafeInteger(details.status)
      ? details.status
      : null;
  const denied =
    (code !== null && LOGIN_DENIED_CODES.has(code)) ||
    (kind === "http" && status === 403);
  const reasonCode =
    code ??
    (kind === "transport"
      ? "LOGIN_NETWORK_ERROR"
      : kind === "http" && status !== null
        ? `LOGIN_HTTP_${String(status)}`
        : "LOGIN_EXCEPTION");
  const name =
    typeof details.name === "string" &&
    /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(details.name)
      ? details.name
      : "Error";
  const networkCode =
    typeof details.networkCode === "string" &&
    /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(details.networkCode)
      ? details.networkCode
      : null;
  const safeMessage = [
    name,
    ...(kind ? [`kind=${kind}`] : []),
    ...(status !== null ? [`status=${String(status)}`] : []),
    ...(networkCode ? [`network=${networkCode}`] : []),
  ].join(" ");
  return Object.freeze({
    outcome: denied ? "Denied" : "Failed",
    reasonCode,
    safeMessage,
  });
}

function requiredCashierSessionText(value: unknown, label: string): string {
  const normalized =
    typeof value === "string" && value.trim() ? value.trim() : null;
  if (!normalized) {
    throw new Error(`${label} is required in the authenticated cashier session.`);
  }
  return normalized;
}

/** 连不上打印机：换成日结页认得的错误码，原始错误码和说明留在 message 里供中心日志排查。 */
function dailyClosePrinterConnectError(error: unknown): Error {
  const nativeCode =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : "UNKNOWN";
  const detail = error instanceof Error ? error.message : String(error);
  return Object.assign(
    new Error(
      `${DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE} [${nativeCode}] ${detail}`,
    ),
    { code: DAILY_CLOSE_PRINTER_CONNECT_FAILED_CODE },
  );
}

/**
 * 销售层只在耐久事务已确认后触发履约。队列排空属于提交后的可恢复副作用，
 * 因此其失败不能改写现金成功结果、回滚订单或阻止购物车清空。
 */
export function createPostCommitFulfilmentCashCheckout(
  checkout: SalesCashCheckoutPort,
  drainFulfilment: () => Promise<unknown>,
): SalesCashCheckoutPort {
  return {
    async complete(input) {
      const result = await checkout.complete(input);
      void drainFulfilment().catch((error: unknown) => {
        // 提交后的打印 / 开箱排空失败不改写现金结果；原因只留诊断，队列稍后会重试。
        reportSwallowedError({
          area: "fulfilment",
          action: "post-commit-drain",
          error,
        });
      });
      return result;
    },
  };
}

/**
 * 三类订单都在耐久事务成功后共用该入口：上传与履约彼此独立，
 * 任一侧暂时失败都不能改写已完成的交易事实。
 */
export function createPostCommitWorkDrain<T>(
  drainFulfilment: () => Promise<T>,
  requestOrderSyncDrain: () => Promise<unknown>,
): () => Promise<T> {
  return () => {
    try {
      void requestOrderSyncDrain().catch((error: unknown) => {
        reportSwallowedError({
          area: "sales",
          action: "post-commit-order-sync-drain",
          error,
        });
      });
    } catch (error) {
      // 同步唤醒异常只保留耐久 outbox，后续定时或生命周期触发会继续处理。
      reportSwallowedError({
        area: "sales",
        action: "post-commit-order-sync-drain",
        error,
      });
    }
    return drainFulfilment();
  };
}

async function runUpdateTransitionWithActiveCart<T>(
  activeCart: ActivePricingCartSession,
  operation: () => Promise<T>,
): Promise<T> {
  // transition 已先同步关闭普通购物车入口；这里只等待此前已取得的 lease，
  // 不持有普通 operation lease，固定锁序因此不会形成 activeCart 反向等待。
  await activeCart.waitForExclusiveLeaseRelease();
  return activeCart.runUpdateTransitionExclusive(() => operation());
}

/** 把控制器的失败原因收敛成设置页能展示的几类文案。 */
function settingsReceiptProfileSyncOutcome(
  result: ReceiptProfileSyncResult,
): SettingsReceiptProfileSyncResult {
  switch (result.status) {
    case "not-published":
      return { status: "not-published" };
    case "failed":
      switch (result.reason) {
        case "offline":
          return { status: "failed", reason: "offline" };
        case "unauthorized":
          return { status: "failed", reason: "unauthorized" };
        case "unsupported":
          return { status: "failed", reason: "unsupported" };
        case "invalid-response":
        case "invalid-profile":
        case "store-mismatch":
          return { status: "failed", reason: "invalid" };
        default:
          return { status: "failed", reason: "failed" };
      }
    default:
      // skipped（设备未就绪/已关闭）与不会出现在此分支的成功态。
      return { status: "failed", reason: "failed" };
  }
}

function receiptSettingsService(
  settings: ReturnType<PosDatabase["settings"]>,
  store: Readonly<{
    storeCode: string;
    readDevicePresentation:
      | ProductionSettingsCompositionInput["readDevicePresentation"]
      | undefined;
  }>,
): PosReceiptSettingsService {
  return {
    get: async () => resolveTrustedReceiptPrinterSettings(
      await settings.getReceiptPrinterSettings(),
      store.storeCode,
      store.readDevicePresentation,
      async (next) => {
        await settings.saveReceiptPrinterSettings(next);
      },
    ),
    save: (input) => settings.saveReceiptPrinterSettings(input),
  };
}

/**
 * 重打在一次准备动作中只读一次持久化设置，并冻结该次实际使用的外设与抬头。
 * 配置缺失时由 receipt domain 返回 not-found，不能从当前 UI 或旧打印作业猜测。
 * 同时带出总部下发的分期条款正文（空串 = 未定制）；导出仅供测试核对冻结设置的字段映射。
 */
export function receiptReprintSettings(
  settings: Pick<PosReceiptSettingsService, "get">,
): InstallmentReceiptSettingsSource {
  return {
    async getFrozenReceiptSettings() {
      const current = await settings.get();
      if (!isValidPeripheralId(current.peripheralId)) {
        return null;
      }
      return {
        printerId: current.peripheralId,
        paper: current.paper,
        locale: current.locale,
        store: {
          brandName: current.brandName,
          storeName: current.storeName,
          address: current.address,
          phone: current.phone,
          abn: current.abn,
          returnPolicy: current.returnPolicy,
        },
        // 分期小票底部「LAY-BY TERMS」的自定义正文；空串 = 未定制，打印层回落默认文案。
        installmentTerms: current.installmentTerms,
      };
    },
  };
}

/** 预览只冻结纸宽、语言和公开抬头；未配置打印机不应阻止查看。 */
function receiptPreviewSettings(
  settings: Pick<PosReceiptSettingsService, "get">,
): ReceiptPreviewSettingsSource {
  return {
    async getFrozenReceiptPreviewSettings() {
      const current = await settings.get();
      return {
        paper: current.paper,
        locale: current.locale,
        store: {
          brandName: current.brandName,
          storeName: current.storeName,
          address: current.address,
          phone: current.phone,
          abn: current.abn,
          returnPolicy: current.returnPolicy,
        },
      };
    },
  };
}

/**
 * 每次退货履约物化只读取一次当前持久化设置。外设身份损坏（没配好打印机）时保持
 * plan pending，由设置页修复后人工重试，不能猜测旧打印机。
 *
 * 这里故意不看设置页的「打印」开关（printEnabled）：退款小票、退款券券面、取消分期的券面、
 * 代金券余额凭证都是顾客必须拿到的凭据，只要配了打印机就一律出票。那个开关只管普通刷卡销售。
 *
 * 同时带出总部下发的退款券使用说明正文（空串 = 未定制）；导出仅供测试核对冻结设置的字段映射。
 */
export function returnReceiptSettings(
  settings: Pick<PosReceiptSettingsService, "get">,
): RefundVoucherReceiptSettingsPort {
  return {
    async getFrozenReturnReceiptSettings() {
      const current = await settings.get();
      if (!isValidPeripheralId(current.peripheralId)) {
        return null;
      }
      return {
        printerId: current.peripheralId,
        paper: current.paper,
        locale: current.locale,
        store: {
          brandName: current.brandName,
          storeName: current.storeName,
          address: current.address,
          phone: current.phone,
          abn: current.abn,
          returnPolicy: current.returnPolicy,
        },
        // 退款券券面底部「VOUCHER TERMS」的自定义正文；空串 = 未定制，券面渲染器回落默认文案。
        voucherTerms: current.voucherTerms,
      };
    },
  };
}

async function resolveReturnDrawerPrinterId(
  settings: ReturnType<PosDatabase["settings"]>,
): Promise<string> {
  const current = await settings.getReceiptPrinterSettings();
  if (!current.drawerEnabled || !isValidPeripheralId(current.peripheralId)) {
    throw new Error("RETURN_DRAWER_SETTINGS_MISSING");
  }
  return current.peripheralId;
}

function receiptCompletionSettlementSource(
  database: PosDatabase,
): ReceiptCompletionSettlementSource {
  const settlements = database.receiptCompletionSettlements();
  return {
    getCompletionSettlement: (orderGuid) => settlements.getByOrderGuid(orderGuid),
  };
}

function receiptFulfilmentSettings(
  settings: ReturnType<PosDatabase["settings"]>,
  cashDrawerPermissionAllowed: boolean,
) {
  return {
    async getSettings() {
      const current = await settings.getReceiptPrinterSettings();
      return {
        printEnabled: current.printEnabled,
        drawerEnabled: current.drawerEnabled,
        cashDrawerPermissionAllowed,
        printerId: current.peripheralId,
        paper: current.paper,
        locale: current.locale,
        store: {
          brandName: current.brandName,
          storeName: current.storeName,
          address: current.address,
          phone: current.phone,
          abn: current.abn,
          returnPolicy: current.returnPolicy,
        },
      };
    },
  };
}

function createSessionCashCheckout(
  input: ProductionPosRuntimeCompositionDependencies,
  repositories: PosRepositoryBundle,
  settings: ReturnType<PosDatabase["settings"]>,
  returnCapacity: (cart: CartSnapshot) => Promise<boolean>,
  cashierLease: TrustedCashierLease,
  activeCart: ActivePricingCartSession,
): DurableCashCheckoutService {
  const session = trustedSalesSession(cashierLease, input.auditMetadata);
  // 创建服务时复制可信 session 的冻结权限，React/Zustand 投影无法改变钱箱授权事实。
  const permissionCodes = new Set(session.permissionCodes);
  const cashDrawerPermissionAllowed = permissionCodes.has(
    "Permissions.PosTerminal.CashDrawer.Open",
  );
  const cashPlanner = new CashFulfilmentPlanner(
    receiptFulfilmentSettings(settings, cashDrawerPermissionAllowed),
    input.createId,
  );
  return new DurableCashCheckoutService(
    input.database.cashOrderCommitter(input.encryptor),
    cashPlanner,
    {
      createId: input.createId,
      nowIso: input.clock.nowIso,
      nextLocalSequence: () => repositories.orders.nextLocalSequence(),
      returnCapacity,
    },
    {
      resolve(cart) {
        // resolver 在单飞签名、规划、序号分配和 SQLCipher 写入之前执行。
        // 401、403、锁屏或换收银员都会使旧 presenter 的 lease 立即失效。
        trustedSalesSession(cashierLease, input.auditMetadata);
        const current = activeCart.read();
        if (current.cart !== cart) {
          throw Object.assign(
            new Error("Cash checkout cart snapshot is stale."),
            { code: ACTIVE_PRICING_CART_STALE_SNAPSHOT },
          );
        }
        return current.recallBinding ?? { kind: "none" };
      },
    },
  );
}

function createSyncHistoryRuntime(
  input: ProductionPosRuntimeCompositionDependencies,
  coordinator: PosSyncCoordinator,
  currentCashier: CurrentCashierSession,
): PosSyncHistoryRuntimeService {
  const store = input.database.localSyncHistory({
    appId: input.supportAppId,
    appVersion: input.auditMetadata.appVersion,
    deviceCode: input.auditMetadata.deviceCode,
    storeCode: input.auditMetadata.storeCode,
  });
  return {
    createPresenter: (permissionCodes) => {
      const cashierLease = currentCashier.createLease();
      const session = trustedSalesSession(cashierLease, input.auditMetadata);
      assertCashierPermissionSummary(permissionCodes, session.permissionCodes);
      const port: LocalSyncHistoryPort = {
        async listLocalSyncHistory(query) {
          trustedSalesSession(cashierLease, input.auditMetadata);
          const page = await store.listLocalSyncHistory(query);
          // 401/403/锁屏期间晚到的数据不能回流到旧 presenter。
          trustedSalesSession(cashierLease, input.auditMetadata);
          return page;
        },
        async getLocalSyncHistorySupportSnapshot(query) {
          trustedSalesSession(cashierLease, input.auditMetadata);
          const snapshot =
            await store.getLocalSyncHistorySupportSnapshot(query);
          // 支持包读取完成后再次验证租约，避免旧会话取得诊断数据。
          trustedSalesSession(cashierLease, input.auditMetadata);
          return snapshot;
        },
        async getSupportContext() {
          trustedSalesSession(cashierLease, input.auditMetadata);
          const context = await store.getSupportContext();
          trustedSalesSession(cashierLease, input.auditMetadata);
          return context;
        },
        async restoreExistingOrderOutboxToPending(orderGuids) {
          trustedSalesSession(cashierLease, input.auditMetadata);
          const result =
            await store.restoreExistingOrderOutboxToPending(orderGuids);
          // 若动作执行期间会话失效，保留已完成的耐久状态但不由旧页面触发补传。
          trustedSalesSession(cashierLease, input.auditMetadata);
          if (result.restoredOrderGuids.length > 0) {
            // 历史页只恢复既有 outbox；实际补传仍由同一个同步协调器取得租约并执行。
            void coordinator.requestDrain().catch(() => undefined);
          }
          return result;
        },
      };
      return new SyncHistoryPresenter({
        permissionCodes: session.permissionCodes,
        port,
      });
    },
  };
}

function createLocalHistoryRuntime(
  input: ProductionPosRuntimeCompositionDependencies,
  currentCashier: CurrentCashierSession,
  fulfilment: FulfilmentService,
  receiptPreview: LocalHistoryReceiptPreviewPort,
): LocalHistoryPresenterFactory {
  return {
    createPresenter: () => {
      const cashierLease = currentCashier.createLease();
      const session = trustedSalesSession(
        cashierLease,
        input.auditMetadata,
      );
      const store = input.database.localHistory({
        storeCode: session.storeCode,
        deviceCode: session.deviceCode,
      });
      const requirePermission = (permissionCode: string) => {
        const active = trustedSalesSession(
          cashierLease,
          input.auditMetadata,
        );
        if (!active.permissionCodes.includes(permissionCode)) {
          throw new Error("LOCAL_HISTORY_PERMISSION_REQUIRED");
        }
        return active;
      };
      const port: LocalHistoryPort = {
        async list(query) {
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          const page = await store.list(query);
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          return page;
        },
        async getDetails(orderGuid) {
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          const details = await store.getDetails(orderGuid);
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          return details;
        },
      };
      const receiptPreviewPort: LocalHistoryReceiptPreviewPort = {
        async getPreview(orderGuid) {
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          // 中文注释：先以可信本机门店/设备 scope 验证订单，再读取原始账本渲染。
          const details = await store.getDetails(orderGuid);
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          if (!details || details.orderGuid !== orderGuid) return null;
          const document = await receiptPreview.getPreview(details.orderGuid);
          requirePermission(LOCAL_HISTORY_VIEW_PERMISSION);
          return document;
        },
      };
      const reprintPort: LocalHistoryReprintPort = {
        async reprintExistingOrder(orderGuid) {
          const session = requirePermission(LOCAL_HISTORY_REPRINT_PERMISSION);
          // 中文注释：重打前重新按可信 scope 读取，不能只相信页面曾加载过的订单号。
          const details = await store.getDetails(orderGuid);
          requirePermission(LOCAL_HISTORY_REPRINT_PERMISSION);
          if (!details) {
            throw new Error("LOCAL_HISTORY_ORDER_NOT_PRINTABLE");
          }
          const result = await fulfilment.reprintReceipt(
            details.orderGuid,
            "local-history",
            {
              actionId: input.createId(),
              permissionCode: LOCAL_HISTORY_REPRINT_PERMISSION,
              authorizationMode: "current-cashier",
              requestingCashierId: session.cashierId,
              requestingCashierName: session.cashierName,
              requestingUserGuid: session.userGuid,
              authorizingCashierId: null,
            },
            () => {
              requirePermission(LOCAL_HISTORY_REPRINT_PERMISSION);
            },
          );
          if (result.state !== "Printed") {
            throw Object.assign(
              new Error("Local history receipt reprint failed."),
              {
                code:
                  result.errorCode ??
                  `REPRINT_${result.state
                    .toUpperCase()
                    .replaceAll("-", "_")}`,
              },
            );
          }
        },
      };
      return new LocalHistoryPresenter({
        businessTimeZone: resolveRuntimeBusinessTimeZone(
          input.businessTimeZone,
        ),
        now: input.clock.now,
        permissionCodes: session.permissionCodes,
        port,
        receiptPreviewPort,
        reprintPort,
      });
    },
  };
}

function assertCashierPermissionSummary(
  publicSummary: readonly string[],
  trustedPermissions: readonly string[],
): void {
  const normalized = [...new Set(publicSummary.map((permission) => permission.trim()))]
    .filter(Boolean)
    .sort();
  if (
    normalized.length !== trustedPermissions.length ||
    normalized.some(
      (permission, index) => permission !== trustedPermissions[index],
    )
  ) {
    throw new Error("CASHIER_PERMISSION_SUMMARY_MISMATCH");
  }
}

function isValidPeripheralId(value: string | null): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

/**
 * 还没从服务器拿到本店时区之前先用平板自己的：安装包里写的时区全国一样（昆士兰），
 * 新州的店夏令时会差 1 小时。平板时区不在澳洲（多半没设对）才退回安装包里的。
 */
function balloonBookingFallbackTimeZone(value?: string): string {
  const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return deviceTimeZone?.startsWith("Australia/")
    ? deviceTimeZone
    : resolveRuntimeBusinessTimeZone(value);
}

function resolveRuntimeBusinessTimeZone(value?: string): string {
  const candidate =
    typeof value === "string" && value.trim()
      ? value.trim()
      : "Australia/Brisbane";
  if (
    candidate.length > 128 ||
    /[\u0000-\u001f\u007f]/u.test(candidate)
  ) {
    throw new TypeError("POS business time zone is invalid.");
  }
  try {
    new Intl.DateTimeFormat("en-AU", {
      timeZone: candidate,
    }).format(0);
  } catch {
    throw new TypeError("POS business time zone is invalid.");
  }
  return candidate;
}
