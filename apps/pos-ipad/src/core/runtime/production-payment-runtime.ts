import {
  CurrentCashierSession,
  type TrustedCashierLease,
  type TrustedCashierSession,
} from "./current-cashier-session";
import {
  ActivePricingCartPaymentLeaseCoordinator,
  type PaymentCartDurableRecoveryFallback,
  type PaymentCartRecoveryMaterial,
  type PaymentCartRecoveryMaterialPort,
} from "./payment-cart-lease-coordinator";
import {
  OrderRepositoryPaymentCompletionProjection,
  OrderRepositoryPaymentReceiptRenderer,
  PersistedPaymentCompletionSettings,
  type PaymentReceiptSettingsPort,
} from "./payment-completion-runtime";
import type { PaymentProviderRuntimeBootstrap } from "./payment-provider-runtime-bootstrap";
import {
  autoParkReasonOf,
  isCurrentCashierRequiredError,
  type AutoParkOutcome,
} from "./interrupted-recovery-auto-park";
import { ProductionReturnRefundAdapter } from "./production-return-refund-adapter";
import { withPersistedLinklyAcknowledgementRecovery } from "@/features/payments/runtime/linkly-acknowledgement-recovery-runtime";
import { createPaymentAttemptAuditObserver } from "@/features/payments/runtime/payment-attempt-audit";

import {
  auditActorPayload,
  type AuditActorSnapshot,
  type CartSnapshot,
  type Money,
  type OrderTender,
  type PaymentAttempt,
  type PaymentProviderResult,
} from "@/core/contracts";
import type { PosDatabase } from "@/core/db/pos-database";
import type {
  PaymentDraftRecovery,
  PaymentRecoveryScope,
  SqlitePaymentDraftRecoveryStore,
} from "@/core/db/sqlite-payment-draft-recovery-store";
import type {
  ManualPaymentRecoveryFindingInput,
  PaymentRecoveryCenterRecord,
} from "@/core/db/sqlite-payment-recovery-center-store";
import type {
  PosRepositoryBundle,
  SensitivePayloadEncryptor,
} from "@/core/db/sqlite-repositories";
import type {
  VoucherTenderReversalDispositionStorePort,
  VoucherTenderReversalRecord,
  VoucherTenderReversalRecoveryStorePort,
  VoucherTenderReversalStorePort,
} from "@/core/db/sqlite-voucher-tender-reversal-store";
import type { ZellerLateApprovalRecord } from "@/core/db/sqlite-zeller-late-recheck-store";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import { instrumentPaymentPresenter } from "@/core/performance/payment-performance";
import type { HbposAuditMetadata } from "@hb/pos-sync/core/sync/hbpos-sync-adapters";
import {
  ApprovedPaymentOrderCompletionService,
} from "@/features/payments/approved-payment-order-completion";
import type { PaymentDiagnosticReporter } from "@/features/payments/diagnostics/payment-diagnostics";
import {
  MixedPaymentCoordinator,
  type MixedPaymentOrderTruthPort,
  type MixedTenderReversalPort,
} from "@/features/payments/mixed";
import {
  VoucherTenderReversalService,
} from "@/features/payments/mixed/voucher-tender-reversal-service";
import {
  PaymentAttemptService,
  PaymentAttemptOfflineError,
  hasInFlightOrderAction,
  type PaymentConnectivityPort,
  type PersistedOrderDraftPort,
  type PaymentProviderRegistryPort,
  type PaymentRecoveryControl,
} from "@hb/pos-payments-core/features/payments/payment-attempt-service";
import {
  PaymentAcknowledgementService,
  type LinklyLegacyAcknowledgementReconciler,
  type LinklyPaymentAcknowledgementPort,
  type PaymentAcknowledgementRuntimePort,
} from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";
import {
  SupervisorResolutionAcknowledgementService,
  type LinklySupervisorResolvedAcknowledger,
} from "@hb/pos-payments-core/features/payments/supervisor-resolution-acknowledgement-service";
import {
  SquareRefundSettlementTracker,
  type SquareRefundStatusPort,
} from "@hb/pos-payments-core/features/payments/square-refund-settlement-tracker";
import type { SquareRefundSettlementRecord } from "@hb/pos-db/core/db/sqlite-square-refund-settlement-store";
import {
  PaymentCheckoutRuntime,
  PaymentCheckoutRuntimeError,
  type PaymentCheckoutDraft,
  type PaymentCheckoutDraftPort,
  type PaymentCheckoutPublicSnapshot,
  type PaymentCheckoutRecoveryRecord,
  type PaymentCheckoutRuntimePort,
  type PaymentPermissionCode,
} from "@/features/payments/runtime/payment-checkout-runtime";
import {
  PaymentFinalCompletionPlanner,
  SafeApprovedPaymentCompletionPlanner,
} from "@/features/payments/runtime/payment-completion-planner";
import type {
  VoucherApprovedPurchaseReleasePort,
} from "@/features/payments/runtime/payment-provider-registry";
import type { PaymentStatusQueryResult } from "@/features/payments/runtime/payment-status-query-result";
import { DurableVoucherPreparationService } from "@/features/payments/runtime/voucher-preparation";
import {
  PaymentPresenter,
  type PaymentCheckoutEntryContext,
} from "@/features/payments/ui/payment-presenter";
import type { VoucherBalanceLookup } from "@/features/payments/voucher/voucher-shortfall";
import { ZellerLateRecheckRunner } from "@/features/payments/zeller/zeller-late-recheck";
import {
  zellerTerminalRegistry,
  type ZellerTerminalSource,
} from "@/features/payments/zeller/zeller-terminal-registry";
import type {
  DurableOnlineReturnRefundPort,
} from "@hb/pos-domain/features/returns/adapters/durable-return-execution-orchestrator";
import type { ActivePricingCartSession } from "@/features/sales/runtime";

const CASH_DRAWER_PERMISSION =
  "Permissions.PosTerminal.CashDrawer.Open";
/** 作废 Blocked 礼券撤券需要主管具备移除 tender 权限，且必须是另一名员工。 */
export const VOUCHER_REVERSAL_VOID_PERMISSION =
  "Permissions.PosTerminal.Payment.RemoveTender";

export type TenderReversalVoidAuthorization = Readonly<{
  /** 主管扫码核验后冻结的真实身份；不得由 UI 或当前会话拼接。 */
  authorizingActor: AuditActorSnapshot;
  permissionCode: string;
}>;

/**
 * 组合根把现有 operationAuthorization 主管授权流程注入这里；run 只能在授权
 * 成功的回调内执行，授权失败或取消必须抛错且不执行 run。
 */
export type TenderReversalVoidAuthorizer = <T>(
  request: Readonly<{
    action: "payment-tender-void-unreleased";
    screen: "payment";
    orderGuid: string;
    tenderGuid: string;
    permissionCode: string;
  }>,
  run: (authorization: TenderReversalVoidAuthorization) => Promise<T>,
) => Promise<T>;

export type PosPaymentRuntimeService =
  | Readonly<{
      status: "available";
      /**
       * entry 只用于首次页面展示；真实订单、金额和 revision 始终由 SQLCipher
       * draft 与独占购物车 lease 复核。
       */
      createPresenter(
        entry: PaymentCheckoutEntryContext | null,
      ): PaymentPresenter;
      /** 仅返回脱敏布尔值，供登录后的路由把崩溃恢复导向支付页。 */
      hasRecoveryRequired(): Promise<boolean>;
      /**
       * 销售页入口专用：把「中断遗留」的未结付款自动移交到恢复中心（不含进行中的支付）。
       * 付款页仍开着 / 进程内有支付动作在跑时拒绝；失败返回 reason，供销售页回落并记日志。
       */
      autoParkInterrupted?(): Promise<AutoParkOutcome>;
      recoveryCenter?: ProductionPaymentRecoveryCenterService;
    }>
  | Readonly<{
      status: "unavailable";
      blockers: readonly string[];
      recoveryCenter?: ProductionPaymentRecoveryCenterService;
    }>;

export type PaymentRecoveryAuthorizationAction =
  | "payment-recovery-paid"
  | "payment-recovery-unpaid"
  | "payment-recovery-uncertain"
  | "payment-recovery-square-refund-otherwise"
  | "payment-recovery-zeller-late-approval";

export type PaymentRecoveryAuthorization = Readonly<{
  authorizationId: string;
  authorizingActor: AuditActorSnapshot;
}>;

export type ProductionPaymentRecoveryCenterService = Readonly<{
  list(): Promise<readonly PaymentRecoveryCenterRecord[]>;
  parkCurrent(): Promise<void>;
  recoverOriginalPayment(recordId: string): Promise<void | "completed">;
  submitManualVerification(input: Omit<ManualPaymentRecoveryFindingInput,
    "storeCode" | "deviceCode" | "actionId" | "authorizationId" |
    "supervisorActor" | "requestingActor" | "reconciliationId">): Promise<void>;
  /** Square 已受理（PENDING）后在后台跟踪结算的退款，含已到账/已结案记录。 */
  listRefundSettlements(): Promise<readonly SquareRefundSettlementRecord[]>;
  /** 立即只读检查结算中的退款（GET 同一笔退款，绝不重发）。 */
  checkRefundSettlements(): Promise<void>;
  /** 被 Square 拒绝的退款：主管授权确认已改用其他方式退给顾客。 */
  acknowledgeRefundSettlementFailure(input: Readonly<{ attemptId: string; note: string }>): Promise<void>;
  /** 本机按没付款收尾、之后 Zeller 却查到批准（或需要核对）的刷卡，只含还没处理的。 */
  listLateApprovals(): Promise<readonly ZellerLateApprovalRecord[]>;
  /** 主管授权确认已对照 Zeller 后台处理；只记处理说明，不改付款记录和订单。 */
  acknowledgeLateApproval(input: Readonly<{ attemptId: string; note: string }>): Promise<void>;
}>;

export type ProductionPaymentRuntime = Readonly<{
  service: PosPaymentRuntimeService;
  /** 不依赖 provider bootstrap 的窄恢复探针，只暴露当前终端是否存在阻断状态。 */
  recoveryProbe: Readonly<{
    hasRecoveryRequired(): Promise<boolean>;
    /** 同一组检查，但说明是哪几类记录在阻断（供更新提示与中心日志诊断）；空数组 = 不阻断。 */
    describeBlocking(): Promise<readonly PaymentRecoveryBlockingKind[]>;
  }>;
  /** 仅供生产组合根接入退货编排；不会进入 route 可见的 payments service。 */
  returnRefund: DurableOnlineReturnRefundPort | null;
  /** 仅供组合根在退货账本完成后确认，禁止暴露到页面。 */
  acknowledgements: PaymentAcknowledgementRuntimePort | null;
  /** 主管结案 ACK 的补发入口，仅供组合根在退货主管结案后触发；失败只保留队列。 */
  supervisorAcknowledgements: Readonly<{ drain(): Promise<unknown> }> | null;
  /** Square 退款结算的后台检查入口，仅供组合根定时调用；Square 未配置时为 null。 */
  refundSettlements: Readonly<{ checkSettling(): Promise<unknown> }> | null;
  /** Zeller 迟到批准复核的后台入口，仅供组合根定时调用；没有付款通道时为 null。 */
  zellerLateRechecks: Readonly<{ checkDue(): Promise<void> }> | null;
  initializeRecovery(): Promise<void>;
}>;

export type PaymentRecoveryBlockingKind =
  | "payment-draft-recovery"
  | "payment-voucher-reversal"
  | "payment-linkly-ack";

export type ProductionPaymentRuntimeDependencies = Readonly<{
  database: PosDatabase;
  repositories: PosRepositoryBundle;
  encryptor: SensitivePayloadEncryptor;
  activeCart: ActivePricingCartSession;
  currentCashier: CurrentCashierSession;
  terminal: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">;
  clock: Readonly<{
    now(): Date;
    nowIso(): string;
  }>;
  createId(): string;
  connectivity: PaymentConnectivityPort;
  bootstrap?: PaymentProviderRuntimeBootstrap | undefined;
  receiptSettings?: PaymentReceiptSettingsPort | undefined;
  /** 只读查券余额，用于收款前的「余额不足」提示；缺省时不预查。 */
  lookupVoucherBalance?: VoucherBalanceLookup | undefined;
  /** 缺失时 Blocked 撤券仍保持阻断（失败关闭），不提供人工作废入口。 */
  authorizeTenderReversalVoid?: TenderReversalVoidAuthorizer | undefined;
  /** 冷启动支付草稿无法精确重算、已改按耐久购物车恢复时的诊断旁路（只含字段路径）。 */
  reportPaymentRecoveryFallback?:
    | ((fallback: PaymentCartDurableRecoveryFallback) => void)
    | undefined;
  /** 付款协调器把被改报成错误码的原始异常交给中心日志；缺省时静默，不影响付款结果。 */
  reportPaymentDiagnostic?: PaymentDiagnosticReporter | undefined;
  drainFulfilment(): Promise<unknown>;
  /** Zeller 终端来源；缺省用界面层登记的进程内登记处，必须与收款适配器是同一个。测试可注入。 */
  zellerTerminals?: ZellerTerminalSource | undefined;
  /** 后台复核查到迟到的批准并落库后调用，供销售页刷新恢复中心角标。 */
  onZellerLateApproval?: (() => void) | undefined;
  /** 人工支付结论必须在回调内完成；UI checkbox 永远不能作为主管身份。 */
  authorizeRecovery?<T>(
    request: Readonly<{
      action: PaymentRecoveryAuthorizationAction;
      screen: "payment-recovery";
      orderGuid: string;
      attemptId: string;
    }>,
    run: (authorization: PaymentRecoveryAuthorization) => Promise<T>,
  ): Promise<T>;
}>;

/**
 * 支付生产组合根。公开面只有 presenter 工厂与恢复布尔值；attempt service、
 * provider registry、数据库、可信会话及 Linkly session 均留在闭包内。
 */
export function createProductionPaymentRuntime(
  input: ProductionPaymentRuntimeDependencies,
): ProductionPaymentRuntime {
  const terminalScope = normalizeScope(input.terminal);
  const drafts = input.database.paymentDraftRecovery({
    createOrderGuid: input.createId,
    createOrderLineGuid: input.createId,
    createAuditEventId: input.createId,
  });
  const recoveryCenterStore = input.database.paymentRecoveryCenter(input.createId);
  // 只提供部分仓储的组合（如窄测试替身）没有结算工厂时降级为“无结算记录”，不影响支付主流程。
  const refundSettlementStore = typeof input.database.squareRefundSettlements === "function"
    ? input.database.squareRefundSettlements(input.encryptor)
    : null;
  const zellerLateRecheckStore = typeof input.database.zellerLateRechecks === "function"
    ? input.database.zellerLateRechecks(terminalScope)
    : null;
  // Square provider 可用时才由 bootstrap 段赋值；恢复中心列表不依赖它。
  let checkRefundSettlementsNow: (() => Promise<unknown>) | null = null;
  const manualPaymentCommitter = input.database.manualPaymentOrderCommitter();
  const completeManualPaid = async (completion: Readonly<{
    record: PaymentRecoveryCenterRecord;
    actionId: string;
    authorizationId: string;
    supervisorActor: AuditActorSnapshot;
    tenderGuid?: string | null;
  }>) => {
    const occurredAtIso = input.clock.nowIso();
    const tenderGuid = completion.tenderGuid ?? input.createId();
    return manualPaymentCommitter.completeManualPaymentOrder({
      recordId: completion.record.recordId,
      actionId: completion.actionId,
      orderGuid: completion.record.orderGuid,
      attemptId: completion.record.attemptId,
      ...terminalScope,
      authorizationId: completion.authorizationId,
      tenderGuid,
      completionAuditEvent: {
        eventId: input.createId(), eventType: "PAYMENT_COMPLETE", occurredAtIso,
        orderGuid: completion.record.orderGuid, correlationId: completion.actionId,
        payload: {
          source: "manual-card-verification",
          attemptId: completion.record.attemptId,
          tenderGuid,
          amountCents: completion.record.amountCents,
          authorizationId: completion.authorizationId,
          cashierId: completion.supervisorActor.cashierId,
          cashierName: completion.supervisorActor.cashierName,
          userGuid: completion.supervisorActor.userGuid,
        },
      },
      outbox: {
        messageId: input.createId(), aggregateId: completion.record.orderGuid,
        kind: "order-sync",
        payloadJson: JSON.stringify({ orderGuid: completion.record.orderGuid }),
        nextAttemptAtIso: occurredAtIso,
      },
      // 取单订单的最后一笔人工已收款要与取单收尾（挂单置 Recalled、删围栏、共享 claim）同事务完成。
      // 是不是取单订单由提交器从草稿指纹里的取单绑定判断，不看活动购物车（恢复中心场景下它可能早已不在）；
      // 这里只提供取单审计的事件号、时刻和操作人（与完成审计同为主管）。
      recallStamp: {
        eventId: input.createId(),
        recalledAtIso: occurredAtIso,
        actor: completion.supervisorActor,
      },
    });
  };
  const cartLease = new ActivePricingCartPaymentLeaseCoordinator(
    input.activeCart,
    paymentCartRecovery(drafts, terminalScope),
    input.createId,
    input.reportPaymentRecoveryFallback,
  );
  /**
   * 把移交的原订单放回购物车。取单订单要先确认挂单仍归这次取单：挂单退回待取后，
   * 原订单已无法连同挂单一起入账，放回来只会刷了卡却写不进账。
   */
  const prepareParkedCart = async (
    recovery: PaymentCartRecoveryMaterial,
    assertRecoveryLease: () => void,
  ): Promise<void> => {
    const binding = recovery.recallBinding;
    if (binding) {
      const fence = await input.repositories.heldOrderRecords.getTerminalFence(terminalScope);
      assertRecoveryLease();
      if (
        fence?.kind !== "RecallActive" ||
        fence.holdId !== binding.holdId ||
        fence.recallAttemptId !== binding.recallAttemptId
      ) {
        throw new Error("PAYMENT_RECOVERY_RECALLED_HOLD_RELEASED");
      }
    }
    await cartLease.prepareParkedRecovery(recovery, assertRecoveryLease);
  };
  let recoveryInitialized = false;
  // 主管结案 ACK 的补发入口：bootstrap（含 Linkly provider）就绪后才绑定；未绑定时队列行原样保留。
  let drainSupervisorAcknowledgements: (() => Promise<unknown>) | null = null;
  const kickSupervisorAcknowledgements = (): void => {
    void drainSupervisorAcknowledgements?.().catch((error: unknown) => {
      // 主管结案 ACK 补发失败会让后端会话一直挂着；未登录收银员属正常跳过，不上报。
      if (isCurrentCashierRequiredError(error)) return undefined;
      reportSwallowedError({ area: "payment", action: "supervisor-ack-drain", error });
      return undefined;
    });
  };
  // 恢复中心「继续收款」把暂存的异常单交回收银车：记一次 ORDER_RECALL（原因码 PAYMENT_RECOVERY_RESUME）。
  // 员工审计是旁路，写失败不影响继续收款。
  const recordRecoveryResume = async (record: Readonly<{
    orderGuid: string;
    attemptId: string;
    status: string;
    provider: string;
    amountCents: number;
  }>): Promise<void> => {
    try {
      const actor = paymentAuditActor(requireScopedCurrentCashier(input));
      await input.repositories.audit.append([{
        eventId: input.createId(),
        eventType: "ORDER_RECALL",
        occurredAtIso: input.clock.nowIso(),
        orderGuid: record.orderGuid,
        correlationId: record.attemptId,
        payload: {
          source: "ipad-pos",
          action: "payment-recovery-resume",
          reasonCode: "PAYMENT_RECOVERY_RESUME",
          result: record.status,
          provider: record.provider,
          methodLabel: "Card",
          tenderAmountCents: record.amountCents,
          ...auditActorPayload(actor),
        },
      }]);
    } catch {
      // 本地库或 scope 异常时放弃这条旁路记录。
    }
  };
  let recoverParkedPayment: ((recordId: string) => Promise<void | "completed">) | null = null;
  recoverParkedPayment = async (recordId) => {
    if (!recoveryInitialized) throw new Error("PAYMENT_RUNTIME_NOT_INITIALIZED");
    const recoveryLease = input.currentCashier.createLease();
    const assertRecoveryLease = () => requireScopedLease(recoveryLease, input.terminal);
    assertRecoveryLease();
    let record = await recoveryCenterStore.getExact(terminalScope, recordId);
    assertRecoveryLease();
    if (!record) throw new Error("PAYMENT_RECOVERY_RECORD_NOT_FOUND");
    if (record.status === "review-required") return "completed";
    let manualPaidRecovery = false;
    if (record.status === "charged-order-incomplete") {
      const manual = await recoveryCenterStore.getManualPaidCommitContext(terminalScope, record.recordId);
      assertRecoveryLease();
      if (manual) {
        if (record.attemptState === "Approved") {
          throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
        }
        manualPaidRecovery = true;
        if (!manual.tenderGuid) {
          await completeManualPaid(manual);
          assertRecoveryLease();
        }
        record = (await recoveryCenterStore.getExact(terminalScope, record.recordId)) ?? record;
        assertRecoveryLease();
        if (!["Draft", "Completing"].includes(record.orderState)) return "completed";
      }
    }
    if (record.status !== "manual-unpaid" && record.status !== "payment-failed" && !manualPaidRecovery) {
      throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
    }
    const recovery = await drafts.readRecoveryCart(record.orderGuid, terminalScope);
    assertRecoveryLease();
    if (!recovery) throw new Error("PAYMENT_RECOVERY_EXACT_ORDER_MISMATCH");
    await prepareParkedCart(recovery, assertRecoveryLease);
    assertRecoveryLease();
    await recoveryCenterStore.resumeExact(terminalScope, record.recordId);
    assertRecoveryLease();
    await recordRecoveryResume(record);
  };
  // 付款页 presenter 的存活计数：只要付款页还开着（presenter 未 destroy），用户就在「进行中」的收款里，
  // 销售页入口绝不能把它自动移交走。冷启动后恒为 0，所以只有「中断遗留」才可能被自动移交；
  // presenter 泄漏（忘了 destroy）只会让自动移交回落到旧行为，方向安全。
  let livePaymentPresenters = 0;
  /**
   * 把当前异常付款移交到恢复中心的唯一实现。
   * - 默认（恢复中心页 / 付款页主动点「移交」）：行为与以前完全一致。
   * - interrupted = true（销售页入口自动移交）：先做「进行中 vs 中断遗留」保护，并且「没有可移交的 attempt」
   *   不再静默返回而是抛错，让销售页明确回落到付款页（例如现金 / 券未结、没有 attempt 行的 prepared-only 手动刷卡）。
   */
  const parkCurrentExact = async (
    options: Readonly<{ interrupted?: boolean }> = {},
  ): Promise<void> => {
    requireScopedCurrentCashier(input);
    if (options.interrupted && livePaymentPresenters > 0) {
      throw new Error("PAYMENT_AUTO_PARK_PAYMENT_PAGE_ACTIVE");
    }
    const candidate = await recoveryCenterStore.findCurrentCandidate(terminalScope);
    if (!candidate) {
      const heldIntent = cartLease.heldCheckoutIntentId();
      if (!heldIntent) {
        if (options.interrupted) throw new Error("PAYMENT_AUTO_PARK_NOTHING_PARKABLE");
        return;
      }
      const parked = (await recoveryCenterStore.list(terminalScope))
        .find((record) => record.checkoutIntentId === heldIntent);
      if (!parked) throw new Error("PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH");
      await cartLease.clearAfterRecoveryParked(parked.checkoutIntentId, parked.orderGuid);
      return;
    }
    if (options.interrupted) {
      // 进程内仍有支付动作在跑（provider 调用 / 恢复 / 取消）= 进行中的支付，不是中断遗留；
      // 这张表由 PaymentAttemptService 维护，冷启动后为空。紧贴 parkExact 之前再查一次，缩小竞态窗口。
      if (livePaymentPresenters > 0) throw new Error("PAYMENT_AUTO_PARK_PAYMENT_PAGE_ACTIVE");
      if (hasInFlightOrderAction(candidate.orderGuid)) throw new Error("PAYMENT_AUTO_PARK_ACTION_IN_FLIGHT");
    }
    const actor = paymentAuditActor(requireScopedCurrentCashier(input));
    await recoveryCenterStore.parkExact({
      ...terminalScope,
      orderGuid: candidate.orderGuid,
      attemptId: candidate.attemptId,
      actionId: input.createId(),
      actor,
    });
    await cartLease.clearAfterRecoveryParked(candidate.checkoutIntentId, candidate.orderGuid);
  };
  const autoParkInterrupted = async (): Promise<AutoParkOutcome> => {
    try {
      await parkCurrentExact({ interrupted: true });
      return { parked: true, kind: "payment" };
    } catch (error) {
      // 会话失效必须原样上抛，由销售页回登录；其余一律返回原因让销售页回落并记日志。
      if (isCurrentCashierRequiredError(error)) throw error;
      return { parked: false, kind: "payment", reason: autoParkReasonOf(error) };
    }
  };
  const recoveryCenter: ProductionPaymentRecoveryCenterService = Object.freeze({
    async list() {
      requireScopedCurrentCashier(input);
      // 打开恢复中心顺带补发尚未确认的主管结案 ACK；网络失败只留队列，不影响列表展示。
      kickSupervisorAcknowledgements();
      return recoveryCenterStore.list(terminalScope);
    },
    async parkCurrent() {
      return parkCurrentExact();
    },
    async listRefundSettlements() {
      requireScopedCurrentCashier(input);
      return refundSettlementStore ? refundSettlementStore.list(terminalScope) : [];
    },
    async checkRefundSettlements() {
      requireScopedCurrentCashier(input);
      if (!checkRefundSettlementsNow) throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
      await checkRefundSettlementsNow();
    },
    async acknowledgeRefundSettlementFailure(command) {
      const commandSnapshot = Object.freeze({ ...command });
      requireScopedCurrentCashier(input);
      if (!refundSettlementStore) throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
      const store = refundSettlementStore;
      const current = (await store.list(terminalScope))
        .find((record) => record.attemptId === commandSnapshot.attemptId);
      if (!current) throw new Error("PAYMENT_RECOVERY_RECORD_NOT_FOUND");
      if (current.status !== "rejected") throw new Error("SQUARE_REFUND_SETTLEMENT_NOT_REJECTED");
      const authorize = input.authorizeRecovery;
      if (!authorize) throw new Error("PAYMENT_RECOVERY_SUPERVISOR_REQUIRED");
      // 主管必须在回调内授权；结案只改本地结算状态，不调用 Square、不改退货账本。
      await authorize({
        action: "payment-recovery-square-refund-otherwise",
        screen: "payment-recovery",
        orderGuid: current.returnOrderGuid,
        attemptId: current.attemptId,
      }, async (authorization) => {
        requireScopedCurrentCashier(input);
        await store.resolveRejected({
          ...terminalScope,
          attemptId: current.attemptId,
          note: commandSnapshot.note,
          actor: authorization.authorizingActor,
        });
      });
    },
    async listLateApprovals() {
      requireScopedCurrentCashier(input);
      return zellerLateRecheckStore ? zellerLateRecheckStore.listFlagged() : [];
    },
    async acknowledgeLateApproval(command) {
      const commandSnapshot = Object.freeze({ ...command });
      requireScopedCurrentCashier(input);
      const store = zellerLateRecheckStore;
      const current = (await store?.listFlagged())
        ?.find((record) => record.attemptId === commandSnapshot.attemptId);
      if (!store || !current) throw new Error("PAYMENT_RECOVERY_RECORD_NOT_FOUND");
      const authorize = input.authorizeRecovery;
      if (!authorize) throw new Error("PAYMENT_RECOVERY_SUPERVISOR_REQUIRED");
      // 主管必须在回调内授权；这里只记处理说明，退款和补单都由店员按 Zeller 后台的结果另行处理。
      await authorize({
        action: "payment-recovery-zeller-late-approval",
        screen: "payment-recovery",
        orderGuid: current.sourceGuid,
        attemptId: current.attemptId,
      }, async (authorization) => {
        requireScopedCurrentCashier(input);
        await store.acknowledge({
          attemptId: current.attemptId,
          note: commandSnapshot.note,
          actor: authorization.authorizingActor,
        });
      });
    },
    async recoverOriginalPayment(recordId) {
      if (!recoverParkedPayment) throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
      return recoverParkedPayment(recordId);
    },
    async submitManualVerification(command) {
      const commandSnapshot = Object.freeze({ ...command });
      requireScopedCurrentCashier(input);
      const current = await recoveryCenterStore.getExact(terminalScope, commandSnapshot.recordId);
      if (!current) throw new Error("PAYMENT_RECOVERY_RECORD_NOT_FOUND");
      // 手动刷卡没有支付方可查（M59 对账 CHECK 也不含 manual-card），明确关闭「已付款 / 未付款 / 仍不确定」
      // 全部人工结论，不弹主管授权；只能走 recoverOriginalPayment 的本地重放补记原已确认的刷卡 tender。
      if (current.provider === "manual-card") throw new Error("PAYMENT_RECOVERY_MANUAL_CARD_FINDING_UNSUPPORTED");
      const authorize = input.authorizeRecovery;
      if (!authorize) throw new Error("PAYMENT_RECOVERY_SUPERVISOR_REQUIRED");
      const action = `payment-recovery-${commandSnapshot.finding}` as PaymentRecoveryAuthorizationAction;
      await authorize({ action, screen: "payment-recovery", orderGuid: current.orderGuid, attemptId: current.attemptId }, async (authorization) => {
        requireScopedCurrentCashier(input);
        let reconciliationId: string | undefined;
        if (commandSnapshot.finding === "paid") {
          if (!input.bootstrap) throw new Error("PAYMENT_RECOVERY_PROVIDER_UNAVAILABLE");
          const attempt = await input.repositories.payments.get(current.attemptId);
          requireScopedCurrentCashier(input);
          if (!attempt || attempt.orderGuid !== current.orderGuid || attempt.provider !== current.provider) {
            throw new Error("PAYMENT_RECOVERY_EXACT_ORDER_MISMATCH");
          }
          // Created 尚未向支付方提交，不能借只读适配器的提交异常伪造 Unknown。
          if (!["Submitted", "Pending", "Unknown"].includes(attempt.state)) {
            throw new Error("PAYMENT_RECOVERY_RECONCILIATION_NOT_UNRESOLVED");
          }
          // 只有 purchase 才有“已扣款”可言；缺少会话 / 结账标识时无法只读查询，按人工确认为准继续。
          if (attempt.operation !== "purchase") {
            throw new Error("PAYMENT_RECOVERY_QUERY_ONLY_IDENTITY_REQUIRED");
          }
          // Zeller 没有环境之分，按提交前落库的 reference（txnRef）查询原交易。
          const canQuery = attempt.provider === "zeller"
            ? Boolean(attempt.references.txnRef?.trim())
            : Boolean(attempt.providerEnvironment?.trim()) &&
              Boolean(attempt.provider === "square" ? attempt.references.checkoutId?.trim()
                : attempt.provider === "linkly-cloud" ? attempt.references.sessionId?.trim() : false);
          let queryCompleted = false;
          let queryUnresolved = false;
          if (canQuery) {
            try {
              // 主管确认已扣款前先只读查询原 attempt；provider 终态会先进入账本并阻断人工 tender。
              await createQueryOnlyAttempts((result) => {
                queryCompleted = true;
                queryUnresolved = result.state === "Unknown" || result.state === "Pending";
              }).recoverAttempt(current.attemptId);
            } catch (error) {
              // 按主管结论继续（不改行为），但记下支付方查询为何失败，事后核对「已收款」结论时要用。
              reportSwallowedError({
                area: "payment",
                action: "supervisor-reconcile-query",
                error,
                context: {
                  orderGuid: current.orderGuid,
                  attemptId: current.attemptId,
                  provider: current.provider,
                },
              });
              // 人工确认为准（用户 10-24 决定）：刷卡机 / 支付方离线或查询报错不再拦住主管的“已收款”结论。
              queryCompleted = false;
              queryUnresolved = false;
            }
          }
          requireScopedCurrentCashier(input);
          // 只有支付方明确给出终态（批准 / 拒绝）时才拒绝：那是要由系统直接采用的事实，不是失败的核验。
          // 查询没做成（离线、报错、缺标识）或仍在处理 / 未知，都按主管的人工结论继续，只冻结本地状态快照。
          if (queryCompleted && !queryUnresolved) throw new Error("PAYMENT_RECOVERY_RECONCILIATION_NOT_UNRESOLVED");
          reconciliationId = await recoveryCenterStore.recordProviderReconciliation({
            ...terminalScope,
            recordId: current.recordId,
            reconciliationId: input.createId(),
          });
          requireScopedCurrentCashier(input);
        }
        const findingResult = await recoveryCenterStore.recordManualFinding({
          ...commandSnapshot,
          ...terminalScope,
          actionId: input.createId(),
          authorizationId: authorization.authorizationId,
          supervisorActor: authorization.authorizingActor,
          requestingActor: paymentAuditActor(requireScopedCurrentCashier(input)),
          ...(reconciliationId ? { reconciliationId } : {}),
        });
        if (commandSnapshot.finding === "paid") {
          await completeManualPaid({
            record: current,
            actionId: findingResult.actionId,
            authorizationId: findingResult.authorizationId,
            supervisorActor: authorization.authorizingActor,
          });
        }
        // “未扣款”只形成独立人工结论；provider attempt 保持原状态，迟到 Approved 才能被识别为冲突。
      });
      // 人工结论（含 paid 的 tender 提交）已耐久，再关闭后端会话。ACK 失败不回滚结论，
      // 队列会在打开恢复中心或冷启动时继续重试。
      await drainSupervisorAcknowledgements?.().catch((error: unknown) => {
        // 结论已耐久，ACK 失败只留待重试；记下失败原因。
        if (isCurrentCashierRequiredError(error)) return undefined;
        reportSwallowedError({ area: "payment", action: "supervisor-ack-drain", error });
        return undefined;
      });
    },
  });
  const voucherReversalStore = voucherTenderReversalStore(input);
  // legacy 发现只在冷启动/显式恢复时执行一次；普通 read 不应触发 provider 查询。
  let discoverLegacyForRecoveryProbe:
    ((retry?: boolean) => Promise<void>) | null = null;
  const describeBlocking = async (): Promise<readonly PaymentRecoveryBlockingKind[]> => {
    await discoverLegacyForRecoveryProbe?.();
    const [draftRecovery, voucherReversal, pendingAcknowledgement] = await Promise.all([
      drafts.findBlockingRecovery(terminalScope),
      voucherReversalStore.findBlocking(terminalScope),
      drafts.findPendingLinklyAcknowledgement(terminalScope),
    ]);
    const kinds: PaymentRecoveryBlockingKind[] = [];
    if (draftRecovery !== null) kinds.push("payment-draft-recovery");
    if (voucherReversal !== null) kinds.push("payment-voucher-reversal");
    if (pendingAcknowledgement !== null) kinds.push("payment-linkly-ack");
    return Object.freeze(kinds);
  };
  const recoveryProbe = Object.freeze({
    async hasRecoveryRequired(): Promise<boolean> {
      return (await describeBlocking()).length > 0;
    },
    describeBlocking,
  });

  if (!input.bootstrap) {
    return {
      initializeRecovery: async () => {
        recoveryInitialized = true;
      },
      recoveryProbe,
      returnRefund: null,
      acknowledgements: null,
      supervisorAcknowledgements: null,
      refundSettlements: null,
      zellerLateRechecks: null,
      service: {
        status: "unavailable",
        recoveryCenter,
        blockers: [
          "SQUARE_TERMINAL_CONFIGURATION_MISSING",
          "LINKLY_ENVIRONMENT_MISSING",
          "VOUCHER_PROTECTED_TOKEN_STORE_MISSING",
          "APPROVED_PAYMENT_COMPLETION_PLANNER_MISSING",
        ],
      },
    };
  }

  const receiptSettings: PaymentReceiptSettingsPort = input.receiptSettings ?? {
    getReceiptPrinterSettings: () =>
      input.database.settings().getReceiptPrinterSettings(),
  };
  const voucherRelease = availableVoucherRelease(input.bootstrap);
  let returnRefund: ProductionReturnRefundAdapter | null = null;
  const linklyAcknowledger = input.bootstrap.linklyTerminals
    ? requireLinklyAcknowledger(input.bootstrap.providers)
    : null;
  const legacyReconciler = linklyAcknowledger
    ? legacyReconcilerOrNull(linklyAcknowledger)
    : null;
  // 中文注释：退货退款的 attempt 也走 PaymentAttemptService，其订单是「退货单」而不是支付草稿；
  // 退货单没有支付草稿绑定，原样用 drafts.assertPersisted 会让卡 / 券退款在第一步必然被拒。
  // 这里对「进行中的退货单」放行（耐久事实由退货执行账本持有），其余订单仍要求支付草稿。
  const attemptDrafts: PersistedOrderDraftPort = {
    async assertPersisted(orderGuid) {
      if (
        typeof drafts.isActiveReturnRefundOrder === "function" &&
        (await drafts.isActiveReturnRefundOrder(orderGuid))
      ) {
        return;
      }
      await drafts.assertPersisted(orderGuid);
    },
  };
  // 卡 / 手动刷卡 / 礼券每次进入终态（批准、拒绝、取消、结果未知）都记员工操作审计；
  // 正常收款与恢复中心只读查询共用同一观察者，同一次状态变化只会记一次。
  const attemptAudit = createPaymentAttemptAuditObserver({
    audit: input.repositories.audit,
    createId: input.createId,
    nowIso: input.clock.nowIso,
  });
  const attempts = new PaymentAttemptService({
    ledger: input.repositories.payments,
    actionBindings: input.database.paymentActionBindings(),
    drafts: attemptDrafts,
    providers: input.bootstrap.providers,
    connectivity: input.connectivity,
    createAttemptId: input.createId,
    createIdempotencyKey: input.createId,
    nowIso: input.clock.nowIso,
    onAttemptTransition: attemptAudit,
    ...(legacyReconciler
      ? { legacyPaymentRecoveryEnvironment: legacyReconciler.reconcileLegacy }
      : {}),
    trustedRefundReferenceSeed: (request) => {
      if (!returnRefund) {
        throw new Error("RETURN_REFUND_RUNTIME_NOT_INITIALIZED");
      }
      return returnRefund.trustedRefundReferenceSeed(request);
    },
  });
  const recoveryProviders = input.bootstrap.providers;
  const refundSettlementTracker = refundSettlementStore
    ? new SquareRefundSettlementTracker(
        refundSettlementStore,
        lazySquareRefundStatusPort(input.bootstrap.providers),
      )
    : null;
  if (refundSettlementTracker) {
    checkRefundSettlementsNow = () => refundSettlementTracker.checkSettling(terminalScope);
  }
  // 迟到批准复核与收款适配器共用同一个终端来源，也就共用同一个 SDK 闸门，两边不会同时占用 SDK。
  const zellerLateRechecks = zellerLateRecheckStore
    ? new ZellerLateRecheckRunner({
        store: zellerLateRecheckStore,
        terminals: input.zellerTerminals ?? zellerTerminalRegistry,
        onFlagged: (candidate, reason) => {
          // 写中心日志，总部不用等门店报就能看到；单号可由 attemptId 推出，不带任何卡资料。
          reportSwallowedError({
            area: "payment",
            action: "zeller-late-recheck",
            errorCode: "ZELLER_LATE_APPROVAL_FOUND",
            error: new Error(`ZELLER_LATE_APPROVAL_FOUND:${reason}`),
            level: "Error",
            context: {
              attemptId: candidate.attemptId,
              operation: candidate.operation,
              amountCents: candidate.amountCents,
            },
          });
          input.onZellerLateApproval?.();
        },
      })
    : null;
  const createQueryOnlyAttempts = (onQueryCompleted?: (result: PaymentStatusQueryResult) => void) => new PaymentAttemptService({
    ledger: input.repositories.payments,
    actionBindings: input.database.paymentActionBindings(),
    drafts: attemptDrafts,
    providers: queryOnlyPaymentProviders(recoveryProviders, onQueryCompleted),
    connectivity: input.connectivity,
    createAttemptId: input.createId,
    createIdempotencyKey: input.createId,
    nowIso: input.clock.nowIso,
    onAttemptTransition: attemptAudit,
    trustedRefundReferenceSeed: () => {
      throw new Error("PAYMENT_RECOVERY_QUERY_ONLY_REFUND_FORBIDDEN");
    },
  });
  const queryOnlyAttempts = createQueryOnlyAttempts();
  if (linklyAcknowledger && isSupervisorResolvedAcknowledger(linklyAcknowledger)) {
    const supervisorAcks = new SupervisorResolutionAcknowledgementService({
      queue: input.database.paymentSupervisorAckQueue(),
      ledger: input.repositories.payments,
      acknowledger: linklyAcknowledger,
      nowIso: input.clock.nowIso,
    });
    drainSupervisorAcknowledgements = () => supervisorAcks.drain();
  }
  const acknowledgements = linklyAcknowledger
    ? new PaymentAcknowledgementService({
        ledger: input.repositories.payments,
        acknowledger: linklyAcknowledger,
        ...(legacyReconciler
          ? { legacyReconciler }
          : {}),
        nowIso: input.clock.nowIso,
      })
    : null;
  let legacyDiscovery: Promise<void> | null = null;
  let legacyDiscoveryAttempted = false;
  const discoverLegacy = (retry = false): Promise<void> => {
    if (retry) legacyDiscoveryAttempted = false;
    if (legacyDiscovery) return legacyDiscovery;
    if (legacyDiscoveryAttempted) return Promise.resolve();
    const list = linklyAcknowledger?.listUnacknowledgedSessions;
    if (typeof list !== "function" || !legacyReconciler) {
      legacyDiscoveryAttempted = true;
      return Promise.resolve();
    }
    legacyDiscoveryAttempted = true;
    // 只从后端当前未确认会话反查本机旧记录；不扫描全部历史，也不发送金融请求。
    legacyDiscovery = (async () => {
      requireScopedCurrentCashier(input);
      // 新库没有旧环境缺失的 Linkly attempt 时，不触发 active/resumable 的
      // 240 秒网络探针；先用本地阻断记录确认存在候选，再查询后端当前会话。
      if (!await drafts.hasLegacyLinklyRecovery(terminalScope)) return;
      const sessions = await list.call(linklyAcknowledger) as readonly { sessionId: string; environment: string; idempotencyKey?: string }[];
      requireScopedCurrentCashier(input);
      for (const session of sessions) {
        if (typeof session.idempotencyKey !== "string") continue;
        const id = await drafts.findLegacyLinklyAttemptForSession(terminalScope, session.sessionId, session.idempotencyKey);
        if (!id) continue;
        const attempt = await input.repositories.payments.get(id);
        if (!attempt) continue;
        const environment = await legacyReconciler.reconcileLegacy(attempt);
        requireScopedCurrentCashier(input);
        if (environment !== session.environment) continue;
        await input.repositories.payments.verifyProviderEnvironment?.(attempt, environment);
      }
    })().catch((error: unknown) => {
      // 网络 / 本地库失败时记下原因；未登录收银员属正常等待，不上报。
      if (!isCurrentCashierRequiredError(error)) {
        reportSwallowedError({ area: "payment", action: "linkly-legacy-discovery", error });
      }
      // 权限/网络失败不是“已完成发现”；登录后 probe 必须允许重试。
      legacyDiscoveryAttempted = false;
    }).finally(() => {
      legacyDiscovery = null;
    });
    return legacyDiscovery;
  };
  discoverLegacyForRecoveryProbe = discoverLegacy;
  const voucherPreparation = new DurableVoucherPreparationService(
    input.database.voucherPreparationStore(
      input.encryptor,
      input.createId,
    ),
    {
      resolve: async () => {
        const session = requireScopedCurrentCashier(input);
        return {
          storeCode: session.storeCode,
          cashierId: session.cashierId,
        };
      },
    },
    {
      assertActive: async () => {
        requireScopedCurrentCashier(input);
      },
    },
  );
  returnRefund = new ProductionReturnRefundAdapter({
    paymentAttempts: attempts,
    capacityVault: input.database.returnCapacityVault(input.encryptor),
    providers: input.bootstrap.providers,
    voucherPreparation,
  });

  // Registry 构造早于可信收银员；这里只绑定一次动态、带 epoch 复核的受保护上下文。
  input.bootstrap.bindVoucherContextProvider(async (attempt) => {
    const lease = input.currentCashier.createLease();
    const before = requireScopedLease(lease, input.terminal);
    const context = await voucherPreparation.contextForAttempt(attempt);
    const after = requireScopedLease(lease, input.terminal);
    if (
      before !== after ||
      context.storeCode !== after.storeCode ||
      context.cashierId !== after.cashierId
    ) {
      throw new PaymentCheckoutRuntimeError(
        "VOUCHER_CONTEXT_NOT_PREPARED",
      );
    }
    return context;
  });

  const createContext = () => {
    if (!recoveryInitialized) {
      throw new Error("PAYMENT_RUNTIME_NOT_INITIALIZED");
    }
    const cashierLease = input.currentCashier.createLease();
    const actor = paymentAuditActor(
      requireScopedLease(cashierLease, input.terminal),
    );
    const guard = paymentSessionGuard(cashierLease, input.terminal);
    const draftPort = paymentDraftPort(
      drafts,
      terminalScope,
      cashierLease,
      actor,
      input,
      voucherRelease !== null,
    );
    const finalPlanner = new PaymentFinalCompletionPlanner({
      settings: new PersistedPaymentCompletionSettings(
        receiptSettings,
        {
          canOpenCashDrawer: () =>
            requireScopedLease(cashierLease, input.terminal)
              .permissionCodes.includes(CASH_DRAWER_PERMISSION),
        },
      ),
      renderer: new OrderRepositoryPaymentReceiptRenderer(
        input.repositories.orders,
        receiptSettings,
        {
          // 惰性取仓储：只在真要出混合单小票时才读，读不到由渲染器按「不印实收 / 找零」处理。
          getAppendedMixedCashSettlement: (orderGuid) =>
            input.database
              .receiptCompletionSettlements()
              .getAppendedMixedCashSettlement(orderGuid),
        },
      ),
      createId: input.createId,
      nowIso: input.clock.nowIso,
    });
    const approvedCompletion = new ApprovedPaymentOrderCompletionService({
      planner: new SafeApprovedPaymentCompletionPlanner({
        projection: new OrderRepositoryPaymentCompletionProjection(
          input.repositories.orders,
        ),
        finalPlanner,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      }),
      committer: input.database.paymentOrderCommitter(input.encryptor),
      recallCompletion: {
        // 支付 lease 持有期间 active cart 是唯一可信的恢复挂单绑定。
        resolveBinding: () => input.activeCart.read().recallBinding,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      },
    });
    const orderTruth = input.database.mixedPaymentOrderTruth();
    const tenders = input.database.mixedPaymentTenders(
      {
        createTenderGuid: input.createId,
        createAuditEventId: input.createId,
      },
      {
        planner: finalPlanner,
        encryptor: input.encryptor,
        recallCompletion: {
          async resolve(orderGuid, actor) {
            const binding = input.activeCart.read().recallBinding;
            if (!binding) return null;
            const recalledAtIso = input.clock.nowIso();
            return {
              binding,
              recalledAtIso,
              recallAudit: {
                eventId: input.createId(),
                eventType: "ORDER_RECALL",
                occurredAtIso: recalledAtIso,
                orderGuid,
                correlationId: binding.holdId,
                payload: {
                  source: "ipad-pos",
                  action: "recall",
                  result: "completed",
                  storeCode: binding.scope.storeCode,
                  deviceCode: binding.scope.deviceCode,
                  cashierId: actor.cashierId,
                  cashierName: actor.cashierName,
                  userGuid: actor.userGuid,
                },
              },
            };
          },
        },
      },
    );
    const voucherReversal = voucherRelease
      ? new VoucherTenderReversalService({
          store: voucherReversalStore,
          paymentAttempts: attempts,
          release: voucherRelease,
        })
      : null;
    const mixed = new MixedPaymentCoordinator({
      actor,
      orderTruth,
      paymentAttempts: attempts,
      approvedCompletion,
      cashTender: tenders,
      tenderReversal: createProductionTenderReversalRouter({
        orderTruth,
        cash: tenders,
        voucher: voucherReversal,
      }),
      ...(input.reportPaymentDiagnostic
        ? { diagnostics: input.reportPaymentDiagnostic }
        : {}),
      // 发起即失败、现金入账失败、撤销抛错：没有账本事实的失败也要留员工审计。
      audit: {
        store: input.repositories.audit,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      },
    });
    const runtime = new PaymentCheckoutRuntime({
      mixed,
      attempts,
      drafts: draftPort,
      cartLease,
      providers: input.bootstrap!.providers,
      trustedSession: guard,
      permissions: guard,
      ...(input.bootstrap!.linklyPaymentSelection
        ? {
            linklyPaymentSelection:
              input.bootstrap!.linklyPaymentSelection,
          }
        : {}),
      voucherPreparation: {
        async preparePurchase(request) {
          await guard.assertActive();
          const prepared =
            await voucherPreparation.preparePurchase(request);
          await guard.assertActive();
          return prepared;
        },
      },
      // 收银员取消收款（部分已付取消、取消失败、结果未明时点取消）写 PAYMENT_CANCEL。
      cancelAudit: {
        audit: input.repositories.audit,
        actor,
        createId: input.createId,
        nowIso: input.clock.nowIso,
      },
    });
    // 履约基于本地完成事实触发；ACK 网络故障不能推迟已入队的小票，也不能在 ACK-only 重试时重放履约。
    const committedRuntime = withPostCommitFulfilment(runtime, input.drainFulfilment);
    // 注意：未结退货（Unknown / 处理中）不再封门付款：「退货等任何未处理订单都不能影响继续下一个收银」。
    // 此前这里有一道 RETURN_RECOVERY_REQUIRED 财务封门，只要本机有未结退货，start / startCash / addCash /
    // removeTender 等全部抛错，连现金收银也被挡；退货恢复探针去掉收银员条件后它会变成对所有收银员生效，故整体移除。
    // 提供方级别的冲突（如同一台刷卡机上在途退款与新付款）应表现为付款页上的可恢复错误，现金路径始终可用。
    const financialGuardedRuntime = committedRuntime;
    const acknowledgedRuntime = acknowledgements
      ? withPersistedLinklyAcknowledgementRecovery({
          runtime: financialGuardedRuntime,
          acknowledgements,
          assertView: async () => {
            await guard.assertActive();
            await guard.assert("Permissions.PosTerminal.Payment.View");
          },
          assertAcknowledge: async () => {
            await guard.assertActive();
            await guard.assert("Permissions.PosTerminal.Payment.View");
            await guard.assert("Permissions.PosTerminal.Payment.TakeCard");
            await guard.assert("Permissions.PosTerminal.Payment.Confirm");
          },
          async findPendingAttempt() {
            const id = await drafts.findPendingLinklyAcknowledgement(terminalScope);
            return id ? input.repositories.payments.get(id) : null;
          },
          getAttempt: (id) => input.repositories.payments.get(id),
          canAcknowledge: async (attempt) =>
            input.repositories.payments.canProviderAcknowledged?.(attempt) ?? false,
          async readFinalSnapshot(attempt) {
            await guard.assertActive();
            const order = await input.repositories.orders.getByGuid(attempt.orderGuid);
            await guard.assertActive();
            if (!order || order.storeCode !== terminalScope.storeCode || order.deviceCode !== terminalScope.deviceCode) {
              throw new PaymentCheckoutRuntimeError("PAYMENT_ATTEMPT_ORDER_MISMATCH");
            }
            const draft = await draftPort.read(attempt.orderGuid);
            const base = draft ? await runtime.read(attempt.orderGuid) : null;
            const status = attempt.state === "Declined" ? "declined"
              : attempt.state === "Cancelled" ? "cancelled"
                : order.state !== "Draft" && order.state !== "Completing" ? "completed" : "partial";
            return {
              ...(base ?? {
                orderGuid: order.orderGuid,
                total: { currency: "AUD" as const, cents: Math.abs(order.actualAmount.cents) },
                remaining: { currency: "AUD" as const, cents: 0 },
                tenders: [],
                allowedActions: { start: false, changeProvider: false, recover: false, cancel: false, addCash: false, removeTender: false },
              }),
              status,
              errorCode: null,
              attemptId: attempt.attemptId,
              attemptCreatedAtIso: attempt.createdAtIso,
              provider: attempt.provider,
              ...(status === "completed" ? { allowedActions: { start: false, changeProvider: false, recover: false, cancel: false, addCash: false, removeTender: false } } : {}),
            };
          },
        })
      : financialGuardedRuntime;
    return {
      runtime: withPersistedVoucherTenderReversalRecovery({
        runtime: acknowledgedRuntime,
        store: voucherReversalStore,
        scope: terminalScope,
        retryAvailable: voucherReversal !== null,
        voidBlocked: input.authorizeTenderReversalVoid
          ? createBlockedTenderReversalVoider({
              authorize: input.authorizeTenderReversalVoid,
              store: voucherReversalStore,
              scope: terminalScope,
              requestingActor: actor,
              assertActive: () => guard.assertActive(),
            })
          : null,
      }),
      linkly: acknowledgements
        ? input.bootstrap!.createLinklyOperator({
            attempts,
            acknowledgements,
            trustedSession: guard,
            permissions: guard,
          })
        : null,
    };
  };

  recoverParkedPayment = async (recordId: string): Promise<void | "completed"> => {
    if (!recoveryInitialized) throw new Error("PAYMENT_RUNTIME_NOT_INITIALIZED");
    const recoveryLease = input.currentCashier.createLease();
    const assertRecoveryLease = () => requireScopedLease(recoveryLease, input.terminal);
    assertRecoveryLease();
    let record = await recoveryCenterStore.getExact(terminalScope, recordId);
    assertRecoveryLease();
    if (!record) throw new Error("PAYMENT_RECOVERY_RECORD_NOT_FOUND");
    if (record.status === "review-required") return "completed";
    // 人工“未扣款”不得调用通用 recover：Created 会触发 submit，Linkly recover 也可能执行 POST。
    // 若 provider 结果已由既有会话/ACK 通道写回，下面的动态状态会保持 review-required。
    if ((record.status === "manual-unpaid" || record.status === "manual-uncertain") &&
        record.attemptState !== "Created") {
      try {
        await queryOnlyAttempts.recoverAttempt(record.attemptId);
      } catch (error) {
        // 明确离线发生在 provider 边界前，可按主管结论恢复现金；其余持久化/状态错误必须失败关闭。
        if (!(error instanceof PaymentAttemptOfflineError)) throw error;
      }
      assertRecoveryLease();
      record = (await recoveryCenterStore.getExact(terminalScope, record.recordId)) ?? record;
      assertRecoveryLease();
    }
    // “仍未知”只允许查询既有交易；没有最终 provider 事实时继续 parked，避免支付页
    // 将 Created/Unknown 交给通用恢复并意外发起扣款或终端 recover。
    if (record.status === "manual-uncertain") return "completed";
    if (record.status === "review-required") return "completed";
    if (!["Draft", "Completing"].includes(record.orderState)) {
      // 手动刷卡的结果完全由本机已耐久的人工确认决定，没有 provider 可查：订单已完成时直接视为已处理，
      // 绝不进入只读查询（queryExistingPayment 不存在，会抛 PAYMENT_RECOVERY_QUERY_ONLY_UNAVAILABLE）。
      if (record.provider !== "manual-card" &&
          record.attemptState !== "Created" &&
          !["Approved", "Declined", "Cancelled"].includes(record.attemptState)) {
        await queryOnlyAttempts.recoverAttempt(record.attemptId);
        assertRecoveryLease();
        record = (await recoveryCenterStore.getExact(terminalScope, record.recordId)) ?? record;
        assertRecoveryLease();
      }
      if (record.status === "review-required") return "completed";
      if (record.provider === "linkly-cloud" && record.attemptState === "Approved" && acknowledgements) {
        assertRecoveryLease();
        const acknowledgement = await acknowledgements.acknowledge(record.attemptId);
        assertRecoveryLease();
        // 已完成订单仍可能占用 Linkly 终端；ACK 未耐久前必须留在恢复中心重试。
        if (!acknowledgement.acknowledged || acknowledgement.pending) {
          throw new Error(
            acknowledgement.errorCode ?? "LINKLY_ACKNOWLEDGEMENT_PENDING",
          );
        }
      }
      return "completed";
    }
    let manualPaidRecovery = false;
    const manual = await recoveryCenterStore.getManualPaidCommitContext(
      terminalScope,
      record.recordId,
    );
    if (manual) {
      if (record.status === "charged-order-incomplete" && record.attemptState !== "Approved") {
        manualPaidRecovery = true;
        if (!manual.tenderGuid) {
          await completeManualPaid(manual);
          assertRecoveryLease();
        }
        record = (await recoveryCenterStore.getExact(terminalScope, record.recordId)) ?? record;
        if (!["Draft", "Completing"].includes(record.orderState)) return "completed";
      }
    }
    const recovery = await drafts.readRecoveryCart(record.orderGuid, terminalScope);
    assertRecoveryLease();
    if (!recovery) {
      throw new Error("PAYMENT_RECOVERY_EXACT_ORDER_MISMATCH");
    }
    // 先验证当前销售车为空并取得原购物车 lease，再解除 parked；失败时不会重新污染全局阻断。
    await prepareParkedCart({
      checkoutIntentId: recovery.checkoutIntentId,
      cart: recovery.cart,
      pricingState: recovery.pricingState,
      recallBinding: recovery.recallBinding,
    }, assertRecoveryLease);
    assertRecoveryLease();
    await recoveryCenterStore.resumeExact(terminalScope, record.recordId);
    assertRecoveryLease();
    await recordRecoveryResume(record);
    // 明确失败及人工结论只恢复原订单继续付款；绝不重试原失败/人工确认的 provider attempt。
    if (record.status === "manual-unpaid" || record.status === "manual-uncertain" ||
        record.status === "payment-failed" || manualPaidRecovery) {
      return;
    }
    const blocking = await drafts.findBlockingRecovery(terminalScope);
    if (blocking?.kind !== "AttemptBlocking" || blocking.orderGuid !== record.orderGuid ||
        blocking.attemptId !== record.attemptId) {
      throw new Error("PAYMENT_RECOVERY_EXACT_ATTEMPT_MISMATCH");
    }
    assertRecoveryLease();
    const context = createContext();
    // 手动刷卡的「本地重放」就是这一步：ManualCardPaymentAdapter 只重放收银员已耐久确认的外部付款，
    // 不联网、不查支付方（attemptService 对 manual-card 也跳过 assertOnline），把 attempt 置 Approved 后补记 tender；
    // 同一 attempt 的 tender 受 ux_order_tenders_payment_attempt 唯一索引约束，重复恢复不会重复入账。
    await context.runtime.recover({
      orderGuid: record.orderGuid,
      attemptId: record.attemptId,
    });
  };

  return {
    returnRefund,
    acknowledgements,
    supervisorAcknowledgements: drainSupervisorAcknowledgements
      ? Object.freeze({ drain: () => drainSupervisorAcknowledgements!() })
      : null,
    refundSettlements: refundSettlementTracker
      ? Object.freeze({
          checkSettling: async () => {
            // 没有当前收银员（锁屏/登出）时跳过：Square 代理路由需要收银员认证。
            try { requireScopedCurrentCashier(input); } catch { return null; }
            return refundSettlementTracker.checkSettling(terminalScope);
          },
        })
      : null,
    zellerLateRechecks,
    recoveryProbe,
    initializeRecovery: async () => {
      await cartLease.initializeRecovery();
      recoveryInitialized = true;
      kickSupervisorAcknowledgements();
      await discoverLegacy(true);
    },
    service: {
      status: "available",
      recoveryCenter,
      autoParkInterrupted,
      createPresenter(entry) {
        const context = createContext();
        input.bootstrap!.prepareSquareDirect?.();
        const presenter = instrumentPaymentPresenter(new PaymentPresenter({
          runtime: context.runtime,
          ...(context.linkly
            ? { linklyOperator: context.linkly }
            : {}),
          ...(input.bootstrap!.linklyTerminals
            ? { linklyTerminals: input.bootstrap!.linklyTerminals }
            : {}),
          entry: normalizeEntry(entry, input.activeCart.getSnapshot()),
          createActionId: input.createId,
          ...(input.lookupVoucherBalance
            ? { lookupVoucherBalance: input.lookupVoucherBalance }
            : {}),
          // 付款页动作失败（界面多为兜底的 PAYMENT_CHECKOUT_FAILED）时把原始异常写进中心日志。
          ...(input.reportPaymentDiagnostic
            ? { reportDiagnostic: input.reportPaymentDiagnostic }
            : {}),
        }));
        // 登记存活：destroy 时恰好注销一次（页面卸载 / 切换绑定都会走 destroy）。
        livePaymentPresenters += 1;
        const destroy = presenter.destroy.bind(presenter);
        let released = false;
        Object.defineProperty(presenter, "destroy", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: (): void => {
            if (!released) {
              released = true;
              livePaymentPresenters -= 1;
            }
            destroy();
          },
        });
        return presenter;
      },
      async hasRecoveryRequired() {
        const context = createContext();
        return (await context.runtime.findRecoveryRequired()) !== null;
      },
    },
  };
}

function requireLinklyAcknowledger(
  providers: PaymentProviderRuntimeBootstrap["providers"],
): LinklyPaymentAcknowledgementPort & Readonly<{ reconcileLegacy?: unknown; listUnacknowledgedSessions?: unknown }> {
  const provider = providers.get("linkly-cloud") as unknown;
  if (
    !provider ||
    typeof provider !== "object" ||
    !("acknowledge" in provider) ||
    typeof provider.acknowledge !== "function"
  ) {
    throw new Error("LINKLY_ACKNOWLEDGEMENT_PORT_MISSING");
  }
  return provider as LinklyPaymentAcknowledgementPort &
    Readonly<{ reconcileLegacy?: unknown; listUnacknowledgedSessions?: unknown }>;
}

function isSupervisorResolvedAcknowledger(
  provider: object,
): provider is LinklySupervisorResolvedAcknowledger {
  return "acknowledgeSupervisorResolved" in provider &&
    typeof provider.acknowledgeSupervisorResolved === "function";
}

function legacyReconcilerOrNull(
  provider: Readonly<{ reconcileLegacy?: unknown; listUnacknowledgedSessions?: unknown }>,
): LinklyLegacyAcknowledgementReconciler | null {
  if (typeof provider.reconcileLegacy !== "function") return null;
  const reconcile = provider.reconcileLegacy as (
    attempt: PaymentAttempt,
    control?: PaymentRecoveryControl,
  ) => Promise<unknown>;
  return {
    async reconcileLegacy(attempt, control) {
      const verified = await reconcile.call(provider, attempt, control);
      if (
        !verified ||
        typeof verified !== "object" ||
        !("environment" in verified) ||
        typeof verified.environment !== "string"
      ) return null;
      return verified.environment;
    },
  };
}

function paymentAuditActor(
  session: TrustedCashierSession,
): AuditActorSnapshot {
  return Object.freeze({
    cashierId: session.cashierId,
    cashierName: session.cashierName,
    userGuid: session.userGuid,
  });
}

/**
 * Square 只读退款查询：真正检查时才从 provider 注册表取 Square（构造运行时不触碰 provider）。
 * Square 未配置或不支持时抛错，由跟踪器记为该条检查失败，下一轮再试。
 */
function lazySquareRefundStatusPort(
  providers: PaymentProviderRuntimeBootstrap["providers"],
): SquareRefundStatusPort {
  return {
    async getRefundStatus(environment, refundId) {
      const square = providers.get("square") as Partial<SquareRefundStatusPort>;
      if (typeof square.getRefundStatus !== "function") {
        throw Object.assign(new Error("Square refund status is unsupported."), {
          code: "SQUARE_REFUND_STATUS_UNSUPPORTED",
        });
      }
      return square.getRefundStatus.call(square, environment, refundId);
    },
  };
}

function paymentCartRecovery(
  drafts: SqlitePaymentDraftRecoveryStore,
  scope: PaymentRecoveryScope,
): PaymentCartRecoveryMaterialPort {
  return {
    async findBlockingCart() {
      const recovery = await drafts.findBlockingRecovery(scope);
      if (!recovery) return null;
      if (!recovery.draftId) {
        throw new Error("PAYMENT_RECOVERY_DRAFT_BINDING_MISSING");
      }
      return {
        checkoutIntentId: recovery.draftId,
        cart: recovery.cart,
        pricingState: recovery.pricingState,
        recallBinding: recovery.recallBinding,
      };
    },
  };
}

function paymentDraftPort(
  store: SqlitePaymentDraftRecoveryStore,
  scope: PaymentRecoveryScope,
  cashierLease: TrustedCashierLease,
  actor: AuditActorSnapshot,
  input: ProductionPaymentRuntimeDependencies,
  voucherReversalAvailable: boolean,
): PaymentCheckoutDraftPort {
  const assertActive = () =>
    requireScopedLease(cashierLease, input.terminal);
  const read = async (orderGuid: string) => {
    assertActive();
    const draft = await store.readDraft(orderGuid, scope);
    assertActive();
    return draft
      ? publicDraft(draft, voucherReversalAvailable)
      : null;
  };
  const readAfterDurableCompletion = async (orderGuid: string) => {
    // 不可逆支付已提交后只能使用组合根冻结的原 scope 读取耐久真相，绝不重新读取收银员或终端身份。
    const draft = await store.readDraft(orderGuid, scope);
    return draft
      ? publicDraft(draft, voucherReversalAvailable)
      : null;
  };

  return {
    async createOrReuse(request) {
      const identity = assertActive();
      const mutation = await store.createOrReuseDraft({
        draftId: request.checkoutIntentId,
        cart: request.lease.cart,
        pricingState: request.lease.pricingState,
        // 支付 lease 独占期间 binding 不可改变；与草稿同事务写入后可安全跨崩溃恢复。
        recallBinding: input.activeCart.read().recallBinding,
        identity: {
          storeCode: identity.storeCode,
          deviceCode: identity.deviceCode,
          cashierId: identity.cashierId,
          cashierName: identity.cashierName,
        },
        soldAtIso: input.clock.nowIso(),
      });
      assertActive();
      if (mutation.draftId !== request.checkoutIntentId) {
        throw new PaymentCheckoutRuntimeError(
          "PAYMENT_DRAFT_CONFLICT",
        );
      }
      const draft = await read(mutation.orderGuid);
      if (!draft) {
        throw new PaymentCheckoutRuntimeError(
          "PAYMENT_DRAFT_NOT_FOUND",
        );
      }
      return draft;
    },
    read,
    readAfterDurableCompletion,
    async findBlockingRecovery() {
      assertActive();
      const recovery = await store.findBlockingRecovery(scope);
      assertActive();
      if (!recovery) return null;
      return toCheckoutRecovery(
        store,
        scope,
        recovery,
        assertActive,
        voucherReversalAvailable,
      );
    },
    async abandonPrepared(request) {
      assertActive();
      const draft = await read(request.orderGuid);
      if (!draft) {
        throw new PaymentCheckoutRuntimeError(
          "PAYMENT_DRAFT_NOT_FOUND",
        );
      }
      const command = {
        ...scope,
        orderGuid: draft.orderGuid,
        draftId: draft.checkoutIntentId,
        actionId: request.actionId,
        actor,
      };
      const result = draft.cancellableAfterReversal
        ? await store.closeFullyReversedDraft(command)
        : await store.abandonPreparedDraft(command);
      // store resolve 即 durable commit；之后不再读取或复核可能已过期的收银员会话。
      return { replayed: result.replayed };
    },
    async closeCancelled(request) {
      assertActive();
      const result = await store.closeCancelledDraft({
        ...scope,
        orderGuid: request.orderGuid,
        actionId: request.actionId,
        actor,
      });
      assertActive();
      return {
        draft: publicDraft(
          result.draft,
          voucherReversalAvailable,
        ),
        replayed: result.replayed,
      };
    },
  };
}

async function toCheckoutRecovery(
  store: SqlitePaymentDraftRecoveryStore,
  scope: PaymentRecoveryScope,
  recovery: PaymentDraftRecovery,
  assertActive: () => TrustedCashierSession,
  voucherReversalAvailable: boolean,
): Promise<PaymentCheckoutRecoveryRecord> {
  const draft = await store.readDraft(recovery.orderGuid, scope);
  assertActive();
  if (!draft) {
    throw new PaymentCheckoutRuntimeError("PAYMENT_DRAFT_NOT_FOUND");
  }
  const action = recovery.boundAction;
  if (action && action.operation !== "purchase") {
    throw new PaymentCheckoutRuntimeError(
      "PAYMENT_ATTEMPT_IDENTITY_MISMATCH",
    );
  }
  return {
    draft: publicDraft(draft, voucherReversalAvailable),
    attemptId:
      recovery.kind === "AttemptBlocking"
        ? recovery.attemptId
        : null,
    preparedAction: action
      ? {
          actionId: action.actionId,
          provider: action.provider,
          operation: "purchase",
          amount: copyMoney(action.amount),
          ...(action.manualConfirmed === undefined ? {} : { manualConfirmed: action.manualConfirmed }),
        }
      : null,
  };
}

function publicDraft(
  draft: PaymentCheckoutDraft,
  voucherReversalAvailable: boolean,
): PaymentCheckoutDraft {
  const canReverse = draft.state === "Draft" || draft.state === "Completing";
  return Object.freeze({
    ...draft,
    total: copyMoney(draft.total),
    remaining: copyMoney(draft.remaining),
    // 卡 reversal 未提供生产恢复语义；礼券只在窄 release capability 可用时开放。
    tenders: Object.freeze(
      draft.tenders.map((tender) =>
        Object.freeze({
          ...tender,
          amount: copyMoney(tender.amount),
          reversible:
            canReverse &&
            (tender.method === "cash" ||
              (tender.method === "voucher" &&
                voucherReversalAvailable)) &&
            tender.reversible,
        }),
      ),
    ),
  });
}

export function createProductionTenderReversalRouter(
  options: Readonly<{
    orderTruth: MixedPaymentOrderTruthPort;
    cash: MixedTenderReversalPort;
    voucher: MixedTenderReversalPort | null;
  }>,
): MixedTenderReversalPort {
  return {
    async reverseTender(command) {
      const order = await options.orderTruth.getPaymentTruth(
        command.orderGuid,
      );
      const source = order?.tenders.find(
        (tender: OrderTender) =>
          tender.tenderGuid === command.tenderGuid,
      );
      if (
        !source ||
        source.amount.currency !== "AUD" ||
        source.amount.cents <= 0
      ) {
        throw new Error("TENDER_REVERSAL_UNAVAILABLE");
      }
      if (source.method === "cash") {
        return options.cash.reverseTender(command);
      }
      if (source.method === "voucher" && options.voucher) {
        return options.voucher.reverseTender(command);
      }
      // 银行卡以及缺少 release capability 的礼券都不会落到任何 provider。
      throw new Error("TENDER_REVERSAL_UNAVAILABLE");
    },
  };
}

type AvailableVoucherRelease = Extract<
  VoucherApprovedPurchaseReleasePort,
  { status: "available" }
>;

function availableVoucherRelease(
  bootstrap: PaymentProviderRuntimeBootstrap,
): AvailableVoucherRelease | null {
  const candidate = (
    bootstrap as PaymentProviderRuntimeBootstrap &
      Partial<{
        voucherApprovedPurchaseRelease:
          VoucherApprovedPurchaseReleasePort;
      }>
  ).voucherApprovedPurchaseRelease;
  return candidate?.status === "available" ? candidate : null;
}

function voucherTenderReversalStore(
  input: Pick<
    ProductionPaymentRuntimeDependencies,
    "database" | "encryptor" | "createId"
  >,
): VoucherTenderReversalStorePort &
  VoucherTenderReversalRecoveryStorePort &
  VoucherTenderReversalDispositionStorePort {
  return input.database.voucherTenderReversals(
    input.encryptor,
    {
      createReversalTenderGuid: input.createId,
      createAuditEventId: input.createId,
    },
  );
}

type BlockedTenderReversalVoider = (
  blocking: VoucherTenderReversalRecord,
) => Promise<void>;

/**
 * 主管作废 Blocked 撤券：授权回调内再次复核可信会话，再由 store 在独占事务里
 * 校验 Blocked/来源绑定并追加负 tender + 审计。全程不调用 provider。
 */
function createBlockedTenderReversalVoider(
  options: Readonly<{
    authorize: TenderReversalVoidAuthorizer;
    store: VoucherTenderReversalDispositionStorePort;
    scope: PaymentRecoveryScope;
    requestingActor: AuditActorSnapshot;
    assertActive(): void;
  }>,
): BlockedTenderReversalVoider {
  return async (blocking) => {
    options.assertActive();
    let authorized = false;
    try {
      await options.authorize(
        {
          action: "payment-tender-void-unreleased",
          screen: "payment",
          orderGuid: blocking.orderGuid,
          tenderGuid: blocking.sourceTenderGuid,
          permissionCode: VOUCHER_REVERSAL_VOID_PERMISSION,
        },
        async (authorization) => {
          authorized = true;
          // 授权期间可能换班或锁屏；必须仍是同一可信收银员租约才落账。
          options.assertActive();
          await options.store.voidBlockedUnreleased({
            scope: options.scope,
            actionId: blocking.actionId,
            orderGuid: blocking.orderGuid,
            sourceTenderGuid: blocking.sourceTenderGuid,
            requestingActor: options.requestingActor,
            authorizingActor: authorization.authorizingActor,
            permissionCode: authorization.permissionCode,
          });
        },
      );
    } catch (error) {
      // 授权取消/拒绝时 run 从未执行，账本保持 Blocked；只暴露稳定错误码。
      if (!authorized) {
        throw new PaymentCheckoutRuntimeError(
          "TENDER_REVERSAL_VOID_NOT_AUTHORIZED",
        );
      }
      throw error;
    }
  };
}

function withPersistedVoucherTenderReversalRecovery(
  options: Readonly<{
    runtime: PaymentCheckoutRuntimePort;
    store: VoucherTenderReversalRecoveryStorePort;
    scope: PaymentRecoveryScope;
    retryAvailable: boolean;
    voidBlocked: BlockedTenderReversalVoider | null;
  }>,
): PaymentCheckoutRuntimePort {
  const readBlocking = () => options.store.findBlocking(options.scope);
  const voidAvailable = options.voidBlocked !== null;
  const projectCurrent = async (
    snapshot: PaymentCheckoutPublicSnapshot,
  ): Promise<PaymentCheckoutPublicSnapshot> => {
    const blocking = await readBlocking();
    if (!blocking) return snapshot;
    if (blocking.orderGuid !== snapshot.orderGuid) {
      throw new PaymentCheckoutRuntimeError(
        "TENDER_REVERSAL_RECOVERY_REQUIRED",
      );
    }
    return persistedVoucherReversalSnapshot(
      snapshot,
      blocking,
      options.retryAvailable,
      voidAvailable,
    );
  };
  const assertNoBlocking = async (
    orderGuid: string,
  ): Promise<void> => {
    // 先走公开 read，重新复核当前收银员、门店和 View 权限。
    await options.runtime.read(orderGuid);
    const blocking = await readBlocking();
    if (blocking) {
      throw new PaymentCheckoutRuntimeError(
        blocking.state === "Blocked"
          ? "TENDER_REVERSAL_BLOCKED"
          : "TENDER_REVERSAL_RECOVERY_REQUIRED",
      );
    }
  };
  const assertNoScopedBlocking = async (): Promise<void> => {
    const blocking = await readBlocking();
    if (blocking) {
      // start 尚无 orderGuid；先用持久 action 找回订单，再经公开 read
      // 复核当前收银员、门店和 View 权限，随后才返回稳定阻断。
      await options.runtime.read(blocking.orderGuid);
      throw new PaymentCheckoutRuntimeError(
        blocking.state === "Blocked"
          ? "TENDER_REVERSAL_BLOCKED"
          : "TENDER_REVERSAL_RECOVERY_REQUIRED",
      );
    }
  };

  return {
    listProviderAvailability: () =>
      options.runtime.listProviderAvailability(),
    canTakeCash: () => options.runtime.canTakeCash?.() === true,
    async read(orderGuid) {
      return projectCurrent(await options.runtime.read(orderGuid));
    },
    async findRecoveryRequired() {
      // 即使普通 payment recovery 误把 Approved source 视为已结清，
      // M16 action 仍是最终恢复真相。
      const blocking = await readBlocking();
      if (blocking) {
        return persistedVoucherReversalSnapshot(
          await options.runtime.read(blocking.orderGuid),
          blocking,
          options.retryAvailable,
          voidAvailable,
        );
      }
      return options.runtime.findRecoveryRequired();
    },
    async resumeCurrent(prepared) {
      const blocking = await readBlocking();
      if (blocking) {
        return persistedVoucherReversalSnapshot(
          await options.runtime.read(blocking.orderGuid),
          blocking,
          options.retryAvailable,
          voidAvailable,
        );
      }
      return options.runtime.resumeCurrent(prepared);
    },
    async start(request) {
      await assertNoScopedBlocking();
      return options.runtime.start(request);
    },
    ...(options.runtime.startCash
      ? {
          async startCash(request) {
            await assertNoScopedBlocking();
            return options.runtime.startCash!(request);
          },
        }
      : {}),
    async recover(request) {
      await assertNoBlocking(request.orderGuid);
      return options.runtime.recover(request);
    },
    async cancel(request) {
      await assertNoBlocking(request.orderGuid);
      return options.runtime.cancel(request);
    },
    async abandonPrepared(request) {
      await assertNoBlocking(request.orderGuid);
      return options.runtime.abandonPrepared(request);
    },
    async addCash(request) {
      await assertNoBlocking(request.orderGuid);
      return options.runtime.addCash(request);
    },
    async removeTender(request) {
      await assertNoBlocking(request.orderGuid);
      return projectCurrent(
        await options.runtime.removeTender(request),
      );
    },
    ...(options.voidBlocked
      ? {
          async voidBlockedTenderReversal(request: {
            orderGuid: string;
            tenderGuid: string;
          }) {
            // read 先复核可信会话、门店与 View 权限，再以私有 durable record 为准。
            const base = await options.runtime.read(request.orderGuid);
            const blocking = await readBlocking();
            if (!blocking) {
              // 幂等：已处置后不再有阻断，直接返回当前真实快照。
              return projectCurrent(base);
            }
            if (
              blocking.state !== "Blocked" ||
              blocking.orderGuid !== request.orderGuid ||
              blocking.sourceTenderGuid !== request.tenderGuid
            ) {
              throw new PaymentCheckoutRuntimeError(
                "TENDER_REVERSAL_UNAVAILABLE",
              );
            }
            await options.voidBlocked!(blocking);
            return projectCurrent(
              await options.runtime.read(request.orderGuid),
            );
          },
        }
      : {}),
    async retryTenderReversal(request) {
      // read 先完成可信会话与 View 权限复核；真正 removeTender 仍会复核
      // RemoveTender 权限并使用下面从私有 durable record 取得的原 actionId。
      const base = await options.runtime.read(request.orderGuid);
      const blocking = await readBlocking();
      if (
        !blocking ||
        blocking.orderGuid !== request.orderGuid ||
        blocking.sourceTenderGuid !== request.tenderGuid
      ) {
        throw new PaymentCheckoutRuntimeError(
          "TENDER_REVERSAL_UNAVAILABLE",
        );
      }
      if (blocking.state === "Blocked" || !options.retryAvailable) {
        return persistedVoucherReversalSnapshot(
          base,
          blocking,
          options.retryAvailable,
          voidAvailable,
        );
      }
      const result = await options.runtime.removeTender({
        orderGuid: blocking.orderGuid,
        actionId: blocking.actionId,
        tenderGuid: blocking.sourceTenderGuid,
      });
      return projectCurrent(result);
    },
  };
}

function persistedVoucherReversalSnapshot(
  snapshot: PaymentCheckoutPublicSnapshot,
  record: VoucherTenderReversalRecord,
  retryAvailable: boolean,
  voidAvailable: boolean,
): PaymentCheckoutPublicSnapshot {
  const source = snapshot.tenders.find(
    (tender) => tender.tenderGuid === record.sourceTenderGuid,
  );
  if (
    snapshot.orderGuid !== record.orderGuid ||
    record.truth.orderGuid !== record.orderGuid ||
    record.truth.state !== "Completing" ||
    !source ||
    source.method !== "voucher" ||
    source.amount.currency !== "AUD" ||
    source.amount.cents !== record.amount.cents ||
    record.amount.currency !== "AUD" ||
    !Number.isSafeInteger(record.amount.cents) ||
    record.amount.cents <= 0 ||
    record.state === "Reversed"
  ) {
    throw new PaymentCheckoutRuntimeError(
      "TENDER_REVERSAL_TRUTH_MISMATCH",
    );
  }
  const recoveryStatus =
    record.state === "Blocked"
      ? "blocked"
      : record.state === "Unknown"
        ? "unknown"
        : "pending";
  const canRetry =
    retryAvailable && record.state !== "Blocked";
  return Object.freeze({
    ...snapshot,
    tenders: Object.freeze(
      snapshot.tenders.map((tender) =>
        Object.freeze({
          ...tender,
          amount: copyMoney(tender.amount),
          reversible: false,
        }),
      ),
    ),
    status:
      record.state === "Unknown"
        ? "unknown"
        : "recovery-required",
    errorCode:
      record.state === "Blocked"
        ? "TENDER_REVERSAL_BLOCKED"
        : retryAvailable
          ? "TENDER_REVERSAL_RECOVERY_REQUIRED"
          : "TENDER_REVERSAL_UNAVAILABLE",
    tenderReversalRecovery: Object.freeze({
      tenderGuid: record.sourceTenderGuid,
      status: recoveryStatus,
      // 只有 Blocked（不会自动重试）才开放主管作废；Unknown 等仍按原 action 恢复。
      ...(record.state === "Blocked" && voidAvailable
        ? { voidAvailable: true }
        : {}),
    }),
    allowedActions: Object.freeze({
      start: false,
      changeProvider: false,
      recover: canRetry,
      cancel: false,
      addCash: false,
      removeTender: false,
    }),
  });
}

function paymentSessionGuard(
  lease: TrustedCashierLease,
  terminal: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">,
) {
  return {
    assertActive(): void {
      requireScopedLease(lease, terminal);
    },
    assert(code: PaymentPermissionCode): void {
      const session = requireScopedLease(lease, terminal);
      if (!session.permissionCodes.includes(code)) {
        throw new PaymentCheckoutRuntimeError(
          "PAYMENT_CHECKOUT_FAILED",
        );
      }
    },
    can(code: PaymentPermissionCode): boolean {
      return requireScopedLease(lease, terminal).permissionCodes.includes(code);
    },
  };
}

function withPostCommitFulfilment(
  runtime: PaymentCheckoutRuntimePort,
  drain: () => Promise<unknown>,
): PaymentCheckoutRuntimePort {
  const after = async (
    operation: Promise<PaymentCheckoutPublicSnapshot | null>,
  ) => {
    const snapshot = await operation;
    if (snapshot?.status === "completed") {
      void drain().catch((error: unknown) => {
        // 付款已完成，打印 / 开钱箱的后续任务失败不影响结果，但门店会问「为什么没出小票 / 钱箱没弹」。
        reportSwallowedError({
          area: "payment",
          action: "post-commit-fulfilment-drain",
          error,
          context: { orderGuid: snapshot.orderGuid },
        });
        return undefined;
      });
    }
    return snapshot;
  };
  return {
    listProviderAvailability: () =>
      runtime.listProviderAvailability(),
    canTakeCash: () => runtime.canTakeCash?.() === true,
    read: (orderGuid) => runtime.read(orderGuid),
    findRecoveryRequired: () =>
      runtime.findRecoveryRequired(),
    resumeCurrent: (prepared) =>
      after(runtime.resumeCurrent(prepared)),
    start: (request) => after(runtime.start(request)).then(requireSnapshot),
    ...(runtime.startCash
      ? {
          startCash: (request) =>
            after(runtime.startCash!(request)).then(requireSnapshot),
        }
      : {}),
    recover: (request) =>
      after(runtime.recover(request)).then(requireSnapshot),
    cancel: (request) =>
      after(runtime.cancel(request)).then(requireSnapshot),
    abandonPrepared: (request) =>
      runtime.abandonPrepared(request),
    addCash: (request) =>
      after(runtime.addCash(request)).then(requireSnapshot),
    removeTender: (request) =>
      after(runtime.removeTender(request))
        .then(requireSnapshot)
        .then(hardenUnresolvedReversalSnapshot),
    ...(runtime.retryTenderReversal
      ? {
          retryTenderReversal: (request) =>
            after(runtime.retryTenderReversal!(request))
              .then(requireSnapshot)
              .then(hardenUnresolvedReversalSnapshot),
        }
      : {}),
  };
}

function hardenUnresolvedReversalSnapshot(
  snapshot: PaymentCheckoutPublicSnapshot,
): PaymentCheckoutPublicSnapshot {
  if (
    snapshot.status !== "pending" &&
    snapshot.status !== "unknown" &&
    snapshot.status !== "declined" &&
    snapshot.status !== "recovery-required"
  ) {
    return snapshot;
  }
  // 撤券未形成 Reversed 事实时，页面只能读当前真相；不能换 provider、补现金或再撤。
  return Object.freeze({
    ...snapshot,
    allowedActions: Object.freeze({
      start: false,
      changeProvider: false,
      recover:
        snapshot.tenderReversalRecovery !== undefined &&
        snapshot.tenderReversalRecovery.status !== "blocked" &&
        snapshot.allowedActions.recover,
      cancel: false,
      addCash: false,
      removeTender: false,
    }),
  });
}

function requireSnapshot(
  snapshot: PaymentCheckoutPublicSnapshot | null,
): PaymentCheckoutPublicSnapshot {
  if (!snapshot) {
    throw new PaymentCheckoutRuntimeError(
      "PAYMENT_CHECKOUT_FAILED",
    );
  }
  return snapshot;
}

function requireScopedCurrentCashier(
  input: Pick<
    ProductionPaymentRuntimeDependencies,
    "currentCashier" | "terminal"
  >,
): TrustedCashierSession {
  const session = input.currentCashier.require();
  assertScope(session, input.terminal);
  return session;
}

function requireScopedLease(
  lease: TrustedCashierLease,
  terminal: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">,
): TrustedCashierSession {
  const session = lease.get();
  assertScope(session, terminal);
  return session;
}

function assertScope(
  session: Pick<TrustedCashierSession, "storeCode" | "deviceCode">,
  terminal: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">,
): void {
  if (
    session.storeCode !== terminal.storeCode ||
    session.deviceCode !== terminal.deviceCode
  ) {
    throw new PaymentCheckoutRuntimeError(
      "PAYMENT_CHECKOUT_FAILED",
    );
  }
}

function normalizeScope(
  scope: Pick<HbposAuditMetadata, "storeCode" | "deviceCode">,
): PaymentRecoveryScope {
  return {
    storeCode: requiredText(scope.storeCode),
    deviceCode: requiredText(scope.deviceCode),
  };
}

function normalizeEntry(
  entry: PaymentCheckoutEntryContext | null,
  activeCart: CartSnapshot,
): PaymentCheckoutEntryContext | null {
  if (!entry) return null;
  const checkoutIntentId = requiredText(entry.checkoutIntentId);
  if (
    !Number.isSafeInteger(entry.expectedCartRevision) ||
    entry.expectedCartRevision < 0 ||
    entry.total.currency !== "AUD" ||
    !Number.isSafeInteger(entry.total.cents) ||
    entry.total.cents <= 0
  ) {
    throw new PaymentCheckoutRuntimeError(
      "PAYMENT_DRAFT_CONFLICT",
    );
  }
  // 路由只携带定位字段；展示明细必须来自组合根当前持有的可信购物车。
  // revision 或金额已变化时不展示可能过期的行，后续独占 lease 仍会失败关闭。
  const trustedLines =
    activeCart.revision === entry.expectedCartRevision &&
    activeCart.actualAmount.currency === entry.total.currency &&
    activeCart.actualAmount.cents === entry.total.cents
      ? activeCart.lines
      : [];
  return Object.freeze({
    checkoutIntentId,
    expectedCartRevision: entry.expectedCartRevision,
    total: copyMoney(entry.total),
    lines: Object.freeze(
      trustedLines.map((line) =>
        Object.freeze({
          lineKey: requiredText(line.lineId),
          displayName: requiredText(line.displayName),
          quantity: requiredText(line.quantity),
          actualAmountCents: line.actualAmount.cents,
        }),
      ),
    ),
  });
}

function copyMoney(value: Money): Money {
  return { currency: value.currency, cents: value.cents };
}

function queryOnlyPaymentProviders(
  providers: PaymentProviderRuntimeBootstrap["providers"],
  onQueryCompleted?: (result: PaymentStatusQueryResult) => void,
): PaymentProviderRegistryPort {
  return {
    get(providerName) {
      const provider = providers.get(providerName) as ReturnType<typeof providers.get> & Readonly<{
        queryExistingPayment?: (
          attempt: PaymentAttempt,
          control?: PaymentRecoveryControl,
        ) => Promise<PaymentStatusQueryResult>;
      }>;
      const query = provider.queryExistingPayment;
      const forbidden = async (): Promise<PaymentProviderResult> => {
        throw new Error("PAYMENT_RECOVERY_QUERY_ONLY_FINANCIAL_ACTION_FORBIDDEN");
      };
      const queryExisting = async (attempt: PaymentAttempt, control?: PaymentRecoveryControl) => {
        if (!query) throw new Error("PAYMENT_RECOVERY_QUERY_ONLY_UNAVAILABLE");
        const result = await query.call(provider, attempt, control);
        if (result.queryVerified) onQueryCompleted?.(result);
        return result;
      };
      return {
        provider: provider.provider,
        submit: forbidden,
        refund: forbidden,
        cancel: forbidden,
        recover: queryExisting,
        recoverWithControl: queryExisting,
      };
    },
  };
}

function requiredText(value: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new PaymentCheckoutRuntimeError(
      "PAYMENT_DRAFT_CONFLICT",
    );
  }
  return normalized;
}
