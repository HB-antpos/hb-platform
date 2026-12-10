import {
  reportInstallmentPark,
  type InstallmentParkReporter,
} from "@/core/logging/installment-park-log";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import {
  reportTakeover,
  type TakeoverReporter,
} from "@/core/logging/takeover-log";
import {
  CurrentCashierSession,
  type TrustedCashierLease,
  type TrustedCashierSession,
} from "./current-cashier-session";
import {
  autoParkReasonOf,
  isCurrentCashierRequiredError,
  type AutoParkOutcome,
} from "./interrupted-recovery-auto-park";
import type { InstallmentVoucherIntentVaultPort } from "./production-installment-payment-adapter";

import { HbposApiError } from "@/core/api/hbpos-api";
import type {
  AuditRepositoryPort,
  InstallmentSnapshot,
  InstallmentStatus,
  InstallmentSummary,
} from "@/core/contracts";
import type { CartSnapshot } from "@hb/pos-domain/core/contracts/cart";
import {
  INSTALLMENT_SENSITIVE_PAYLOAD_REVISION,
  type SqliteInstallmentSnapshotRepository,
} from "@/core/db/sqlite-installment-snapshot-repository";
import type {
  FulfilmentActionResult,
  FulfilmentAuthorizationContext,
  FulfilmentLeaseGuard,
} from "@hb/pos-domain/features/fulfilment/index";
import {
  INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
  INSTALLMENTS_CANCEL_PERMISSION,
  INSTALLMENTS_CONFIRM_PICKUP_PERMISSION,
  INSTALLMENTS_CREATE_PERMISSION,
  INSTALLMENTS_REPRINT_PERMISSION,
  INSTALLMENTS_VIEW_PERMISSION,
} from "@hb/pos-domain/features/installments/installment-authorization";
import type { InstallmentAuditPort } from "@/features/installments/installment-audit";
import { InstallmentCheckoutPresenter } from "@/features/installments/installment-checkout-presenter";
import { resolveInstallmentDateRange } from "@/features/installments/installment-date-filter";
import type {
  InstallmentAppendPaymentCommand,
  InstallmentCancelCommand,
  InstallmentCreateCommand,
  InstallmentDateFilter,
  InstallmentDetails,
  InstallmentDeviceScope,
  InstallmentLine,
  InstallmentPaymentCommand,
  InstallmentPaymentMethod,
  InstallmentCardProvider,
  InstallmentPendingCardRepayment,
  InstallmentSupervisorDecision,
  InstallmentPickupCommand,
  InstallmentRepaymentCapabilities,
  InstallmentCardRepaymentCancelOutcome,
  InstallmentCardRepaymentCancellation,
  InstallmentCashRepaymentPreparation,
  InstallmentRepaymentClaim,
  InstallmentCancelClaim,
  InstallmentCancelRefundMode,
  InstallmentRefundCommand,
  InstallmentsRemotePort,
  InstallmentVoidCommand,
} from "@/features/installments/installment-models";
import {
  INSTALLMENT_CUSTOMER_NAME_MAX_LENGTH,
  INSTALLMENT_CUSTOMER_PHONE_MAX_LENGTH,
  INSTALLMENT_NOTE_MAX_LENGTH,
  InstallmentPresenter,
  InstallmentWorkflowError,
  type InstallmentCreateDraft,
  type InstallmentCreateDraftPort,
  type InstallmentReprintPort,
  type InstallmentWorkflowCreateInput,
  type InstallmentWorkflowPort,
  type InstallmentWorkflowRepaymentInput,
} from "@/features/installments/installment-presenter";
import {
  InstallmentParkError,
  isInstallmentParkError,
  type InstallmentParkedRecoveryService,
  type ParkableInstallmentKind,
  type ParkableInstallmentLedger,
  type ParkedInstallmentRecord,
} from "@/features/installments/installment-parking";
import type { InstallmentsRuntimeFactory } from "@/features/installments/installment-runtime";
import { PAYMENT_PERMISSION } from "@/features/payments/runtime/payment-checkout-runtime";
import { ZELLER_MINIMUM_PURCHASE_CENTS } from "@/features/payments/zeller/zeller-payment-adapter";
import {
  installmentCreatePaymentEntry,
  type InstallmentCreatePaymentEntry,
  type InstallmentRepaymentPaymentEntry,
} from "@/features/payments/ui/unified-payment-entry";
import type { VoucherBalanceLookup } from "@/features/payments/voucher/voucher-shortfall";
import type {
  ActivePricingCartSession,
  ActivePricingCartLease,
  ActivePricingCartSessionSnapshot,
} from "@/features/sales/runtime";

type TerminalScope = Readonly<{ storeCode: string; deviceCode: string }>;

type CartPort = Pick<
  ActivePricingCartSession,
  "read" | "runExclusive" | "subscribe"
>;

type VoucherIntentStageInput = Parameters<
  InstallmentVoucherIntentVaultPort["stage"]
>[0];

type InstallmentActionCandidate = Readonly<{
  persisted: PersistedInstallmentAction;
  voucherIntent: VoucherIntentStageInput | null;
}>;

/** 运行时安全边界：只有组合根才能读取连通性真相。 */
export interface InstallmentConnectivityPort {
  isOnline(): Promise<boolean>;
}

/** SQLCipher 快照 port 只缓存浏览投影，不提供任何离线业务写入。 */
export interface InstallmentSnapshotCachePort {
  /**
   * 事务 upsert 当前页或单条 mutation 投影，绝不删除本次未返回的历史。
   * 只有未来带服务端完整版本的全量分页协议才允许另设 replace。
   */
  upsertForStore(
    storeCode: string,
    snapshots: readonly InstallmentSnapshot[],
  ): Promise<void>;
  listForStore(
    storeCode: string,
    limit: number,
    offset: number,
  ): Promise<readonly InstallmentSnapshot[]>;
}

export type InstallmentPaymentAction = Readonly<{
  actionId: string;
  idempotencyKey: string;
  kind: "create" | "repayment" | "cancel-refund";
  installmentGuid: string;
  paymentGuid: string | null;
  method: InstallmentPaymentMethod | null;
  amountCents: number | null;
}>;

export type InstallmentActionState =
  | "Created"
  | "ProviderPending"
  | "Unknown"
  | "Approved"
  | "BackendPending";

type InstallmentCreateActionCommand = Omit<
  InstallmentCreateCommand,
  "downPayment"
> &
  Readonly<{
    kind: "create";
    cartFingerprint: string;
    draftRevision: number;
    cardProvider?: InstallmentCardProvider;
    cashTenderedCents?: number;
  }>;

type InstallmentRepaymentActionCommand = Omit<
  InstallmentAppendPaymentCommand,
  "payment"
> &
  Readonly<{
    kind: "repayment";
    cardProvider?: InstallmentCardProvider;
    cashTenderedCents?: number;
  }>;

type InstallmentCancelActionCommand = Omit<
  InstallmentCancelCommand,
  "refunds"
> &
  Readonly<{ kind: "cancel-refund"; refundPlanFingerprint?: string }>;

export type InstallmentActionCommand =
  | Readonly<InstallmentCreateActionCommand>
  | Readonly<InstallmentRepaymentActionCommand>
  | Readonly<InstallmentCancelActionCommand>;

export type PersistedInstallmentAction = Readonly<{
  action: InstallmentPaymentAction;
  command: InstallmentActionCommand;
  deviceCode: string;
  intentFingerprint: string;
  state: InstallmentActionState;
  storeCode: string;
}>;

type FrozenInstallmentVoidCommand = InstallmentVoidCommand &
  Readonly<{ operationGuid: string; idempotencyKey: string }>;

type FrozenInstallmentPickupCommand = InstallmentPickupCommand &
  Readonly<{ operationGuid: string; idempotencyKey: string }>;

export type PersistedInstallmentLifecycleAction = Readonly<{
  operationGuid: string;
  idempotencyKey: string;
  kind: "void" | "pickup";
  installmentGuid: string;
  storeCode: string;
  /** 本次动作实际执行终端；command.deviceCode 必须与其一致。 */
  deviceCode: string;
  /** 服务端分期详情所属的原始终端，用于校验幂等回放结果。 */
  originalDeviceCode: string;
  command: FrozenInstallmentVoidCommand | FrozenInstallmentPickupCommand;
  intentFingerprint: string;
}>;

type PersistedInstallmentBlockingOperation =
  | Readonly<{ type: "payment"; action: PersistedInstallmentAction }>
  | Readonly<{ type: "acknowledgement"; action: PersistedInstallmentAction }>
  | Readonly<{
      type: "lifecycle";
      action: PersistedInstallmentLifecycleAction;
    }>;

/** 被移交到恢复中心、仍未结案的分期动作（含创建时间，供恢复中心展示日期）。 */
export type ParkedInstallmentOperation =
  | Readonly<{
      ledger: "payment";
      createdAtIso: string;
      action: PersistedInstallmentAction;
    }>
  | Readonly<{
      ledger: "lifecycle";
      createdAtIso: string;
      action: PersistedInstallmentLifecycleAction;
    }>;

export interface InstallmentActionStorePort {
  /** 只返回「未结且未移交」的支付 action；被移交的（parked）不再占用本机阻断位。 */
  loadBlocking(
    terminal: TerminalScope,
  ): Promise<PersistedInstallmentAction | null>;
  loadProviderAcknowledgementPending?(
    terminal: TerminalScope,
  ): Promise<PersistedInstallmentAction | null>;
  /**
   * 必须在单一事务内执行 terminal-scope compare-and-insert；
   * 若已有 blocking action，则返回旧 action，禁止插入 candidate。
   */
  createIfNone(
    candidate: PersistedInstallmentAction,
  ): Promise<Readonly<{
    created: boolean;
    action: PersistedInstallmentAction;
  }>>;
  loadLifecycleBlocking(
    terminal: TerminalScope,
  ): Promise<PersistedInstallmentLifecycleAction | null>;
  createLifecycleIfNone(
    candidate: PersistedInstallmentLifecycleAction,
  ): Promise<Readonly<{
    created: boolean;
    action: PersistedInstallmentLifecycleAction;
  }>>;
  completeLifecycle(input: Readonly<{
    operationGuid: string;
    terminal: TerminalScope;
  }>): Promise<void>;
  /**
   * 移交到恢复中心：把未结的续付 / 取消退款 / 作废 / 提货挪出本机唯一阻断位。
   * create 必须拒绝（InstallmentParkError INSTALLMENT_PARK_CREATE_NOT_ALLOWED）。旧实现可省略，运行时会失败关闭。
   */
  park?(input: Readonly<{
    ledger: ParkableInstallmentLedger;
    id: string;
    terminal: TerminalScope;
  }>): Promise<void>;
  /** 从恢复中心取回；本机已有另一笔未结时抛 INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE。 */
  unpark?(input: Readonly<{
    ledger: ParkableInstallmentLedger;
    id: string;
    terminal: TerminalScope;
  }>): Promise<void>;
  listParked?(
    terminal: TerminalScope,
  ): Promise<readonly ParkedInstallmentOperation[]>;
  /**
   * 是否存在被移交的未结动作（不解密）。App 更新 / 支付配置切换等安全检查必须把它当作阻断：
   * 移交只让销售不被打断，不代表资金事实已经处理完。
   */
  hasParked?(terminal: TerminalScope): Promise<boolean>;
  /**
   * claim 在 provider 前确定性拒绝时，原子地终结 Created；实现必须保证不存在
   * 可观察的 ProviderPending 中间态，也不得删除审计事实。
   */
  finalizeCreatedFailure?(input: Readonly<{
    actionId: string;
    reason:
      | "ClaimBusy"
      | "ClaimMismatch"
      | "ClaimReleased"
      | "PaymentMethodUnsupported";
    terminal: TerminalScope;
  }>): Promise<void>;
  transition(input: Readonly<{
    actionId: string;
    expectedState: InstallmentActionState;
    nextState: InstallmentActionState;
    terminal: TerminalScope;
  }>): Promise<PersistedInstallmentAction>;
  decline(input: Readonly<{
    actionId: string;
    expectedState: "ProviderPending" | "Unknown";
    terminal: TerminalScope;
  }>): Promise<void>;
  complete(input: Readonly<{
    actionId: string;
    expectedState: "BackendPending";
    terminal: TerminalScope;
  }>): Promise<void>;
  /** 波1 SQLCipher 实现：snapshot 与 action completion 必须同一事务提交。 */
  completeCommittedRepaymentWithSnapshot?(
    input: Readonly<{
      actionId: string;
      expectedState: "BackendPending";
      terminal: TerminalScope;
      snapshot: InstallmentSnapshot;
    }>,
    snapshotRepository: SqliteInstallmentSnapshotRepository,
  ): Promise<void>;
}

export type InstallmentApprovedRefund = Readonly<{
  refund: InstallmentRefundCommand;
  originalTenderEvidenceId: string;
  refundAttemptId: string;
  sourceAttemptId: string;
  sourcePaymentGuid: string;
}>;

/**
 * 该 port 是支付 provider 的唯一入口。它持有耐久 attempt、受保护卡引用和券 token；
 * action 已由 InstallmentActionStorePort 持久化，因此这里只接受 persistedActionId。
 */
export interface InstallmentMutationPaymentPort {
  listProviderAvailability?(): Promise<
    readonly import("@/features/payments/runtime/payment-provider-registry").PaymentProviderAvailability[]
  >;
  /**
   * 只耐久绑定 provider plan，不调用 provider。claim 的 begin-provider 成功后，
   * runtime 才能进入 beginOrRecover；恢复必须复用这里返回的同一 attempt 身份。
   */
  prepareRepaymentClaim(
    persistedActionId: string,
  ): Promise<Readonly<{ provider: string; providerAttemptId: string }>>;
  /** 只读现金 settlement 状态；Prepared 绝不能由恢复路径自动批准。 */
  inspectCashSettlement(
    persistedActionId: string,
  ): Promise<"Prepared" | "Approved">;
  /** 仅由用户明确确认已收现金后的第二阶段调用。 */
  confirmCashRepayment(
    persistedActionId: string,
  ): Promise<
    | Readonly<{ kind: "approved"; payment: InstallmentPaymentCommand }>
    | Readonly<{
        kind: "approved";
        refunds: readonly InstallmentApprovedRefund[];
      }>
    | Readonly<{ kind: "unknown" }>
    | Readonly<{ kind: "declined"; allRefundsDeclined?: boolean }>
  >;
  beginOrRecover(
    persistedActionId: string,
  ): Promise<
    | Readonly<{ kind: "approved"; payment: InstallmentPaymentCommand }>
    | Readonly<{
        kind: "approved";
        refunds: readonly InstallmentApprovedRefund[];
      }>
    | Readonly<{ kind: "declined"; allRefundsDeclined?: boolean }>
    | Readonly<{ kind: "unknown" }>
  >;
  recoverBlocking(
    persistedActionId: string,
  ): Promise<
    | Readonly<{ kind: "approved"; payment: InstallmentPaymentCommand }>
    | Readonly<{
        kind: "approved";
        refunds: readonly InstallmentApprovedRefund[];
      }>
    | Readonly<{ kind: "declined"; allRefundsDeclined?: boolean }>
    | Readonly<{ kind: "unknown" }>
  >;
  acknowledgeProviderAttempts?(persistedActionId: string): Promise<boolean>;
  /**
   * 续付刷卡进行中的取消：向 Square / Linkly 发取消并按通道结论落账。
   * declined = 通道证明未扣款；approved = 顾客其实已付，照常入账；unknown = 无法证明，交主管。
   * 旧测试 / 非生产实现可省略，运行时会失败关闭。
   */
  cancelCardRepayment?(
    persistedActionId: string,
  ): Promise<
    | Readonly<{ kind: "approved"; payment: InstallmentPaymentCommand }>
    | Readonly<{ kind: "declined" }>
    | Readonly<{ kind: "unknown" }>
  >;
}

/**
 * 组合根持有真实 fulfilment 服务；分期运行时只负责把同一可信 cashier lease
 * 绑定到授权上下文和发送前复核，Presenter 不能注入打印机或票据字节。
 */
export type InstallmentReceiptReprintRuntimePort = Readonly<{
  canReprint(details: InstallmentDetails): boolean;
  execute(
    installmentGuid: string,
    authorization: FulfilmentAuthorizationContext,
    assertActive: FulfilmentLeaseGuard,
  ): Promise<FulfilmentActionResult>;
}>;

export type InstallmentPerformanceEvent = Readonly<{
  name: "prepare" | "cash-durable" | "commit" | "local-finalize" | "presenter-success";
  elapsedMs: number;
  operationHash: string;
  path: "prepare-provider-v1" | "legacy-create-begin" | "recovery";
  outcome: "success" | "recovery" | "failure";
}>;

export interface InstallmentPerformanceRecorder {
  record(event: InstallmentPerformanceEvent): void | Promise<void>;
}

export type ProductionInstallmentRuntimeDependencies = Readonly<{
  currentCashier: CurrentCashierSession;
  terminal: TerminalScope;
  activeCart: CartPort;
  connectivity: InstallmentConnectivityPort;
  api: InstallmentsRemotePort;
  snapshotCache: InstallmentSnapshotCachePort;
  snapshotRepository?: SqliteInstallmentSnapshotRepository;
  actionStore: InstallmentActionStorePort;
  payments: InstallmentMutationPaymentPort;
  /** Square 直连；缺省表示刷卡一定经过 POS API。 */
  squareDirect?: Readonly<{
    isEnabled(): boolean;
    /** 进分期付款页时在后台领令牌、补登归属；不等结果、不抛异常。 */
    prepare(): void;
  }>;
  /** 仅将服务端当前未确认 session 强匹配到旧账本，绝不重放金融操作。 */
  prepareProviderAcknowledgementRecovery?: () => Promise<void>;
  receiptReprint?: InstallmentReceiptReprintRuntimePort | null;
  /** 取消退款成功后打印本机签发的退款代金券券面；只是收尾，失败不影响取消结果。 */
  refundVoucherPrinter?: Readonly<{
    printAfterCancel(installmentGuid: string, orderLabel: string): Promise<unknown>;
  }> | null;
  /**
   * 新建首付、还款、取消、作废提交成功后自动出一张分期小票；只是收尾，失败不影响动作结果。
   * actionKey 是本次动作的标识，同一动作重放时不会重复出票。
   */
  installmentReceiptPrinter?: Readonly<{
    printAfterAction(details: InstallmentDetails, actionKey: string): Promise<unknown>;
  }> | null;
  voucherIntents: InstallmentVoucherIntentVaultPort;
  /** 只读查券余额，用于收款前的「余额不足」提示；缺省时不预查。 */
  lookupVoucherBalance?: VoucherBalanceLookup;
  /** 员工操作审计仓储；缺省时分期页 / 分期支付页不写员工操作审计。 */
  audit?: Pick<AuditRepositoryPort, "append"> | null;
  sha256Hex(material: string): Promise<string>;
  createId(): string;
  businessTimeZone: string;
  now(): Date;
  nowIso(): string;
  monotonicNowMilliseconds?: () => number;
  performanceRecorder?: InstallmentPerformanceRecorder;
  /** 换班后另一位收银员接手续付时写一条中心日志（installment.takeover）；缺省时静默。 */
  reportTakeover?: TakeoverReporter | undefined;
  /** 分期移交到恢复中心 / 从恢复中心取回时写一条中心日志（installment.park）；缺省时静默。 */
  reportPark?: InstallmentParkReporter | undefined;
}>;

/**
 * 生产组合根只暴露零参数 presenter factory。可信身份、门店、支付 attempt、缓存和
 * 独占购物车 lease 均封装在闭包内，route 不能伪造任一输入。
 */
export function createProductionInstallmentRuntime(
  rawInput: ProductionInstallmentRuntimeDependencies,
): InstallmentsRuntimeFactory {
  // 「进行中 vs 中断遗留」保护（销售页入口自动移交用）：
  // 1) 分期页 / 分期付款页 presenter 的存活计数：页面还开着就是用户正在操作，不能自动移交；
  // 2) 经 payments 端口发出且尚未返回的调用数：presenter 已卸载但 provider 调用仍在跑时同样拒绝。
  // 两者冷启动后恒为 0，因此「中断遗留」才会被自动移交；计数泄漏只会让自动移交回落旧行为，方向安全。
  const liveInstallmentPresenters = { count: 0 };
  const inFlightPaymentCalls = { count: 0 };
  const input: ProductionInstallmentRuntimeDependencies = rawInput.payments
    ? {
        ...rawInput,
        payments: trackInFlightPaymentCalls(rawInput.payments, inFlightPaymentCalls),
      }
    : rawInput;
  const terminal = normalizeTerminal(input.terminal);
  const capabilityCache = new Map<
    string,
    Promise<InstallmentRepaymentCapabilities>
  >();
  const cachedCapabilities = (
    session: TrustedCashierSession,
  ): Promise<InstallmentRepaymentCapabilities> => {
    const key = [
      session.epoch,
      session.cashierId,
      session.storeCode,
      session.deviceCode,
    ].join("|");
    const cached = capabilityCache.get(key);
    if (cached) return cached;
    const pending = input.api
      .getCapabilities()
      .then(validateRepaymentCapabilities)
      .catch((error: unknown) => {
        capabilityCache.delete(key);
        throw error;
      });
    capabilityCache.set(key, pending);
    return pending;
  };

  return Object.freeze({
    createPresenter(): InstallmentPresenter {
      const lease = input.currentCashier.createLease();
      const session = requireScopedLease(lease, terminal);
      input.squareDirect?.prepare();
      const workflow = new LeaseBoundInstallmentWorkflow({
        input,
        lease,
        terminal,
        capabilities: () => cachedCapabilities(session),
      });
      return trackLivePresenter(
        new InstallmentPresenter({
          audit: installmentAuditPort(input, session),
          createDrafts: new ActiveCartInstallmentDraftPort(input.activeCart),
          // 实际请求仍会调用 connectivity；这个初值仅避免 route 注入不可信状态。
          initialOnline: true,
          permissions: session.permissionCodes,
          reprintPort: createInstallmentReprintPort(input, lease, terminal),
          trustedDeviceCode: terminal.deviceCode,
          trustedStoreCode: terminal.storeCode,
          workflow,
        }),
        liveInstallmentPresenters,
      );
    },
    prepareCreateCheckout(): InstallmentCreatePaymentEntry {
      const session = requireScopedLease(
        input.currentCashier.createLease(),
        terminal,
      );
      requirePermission(session, INSTALLMENTS_CREATE_PERMISSION);
      const draft = createDraft(input.activeCart.read());
      if (!draft || draft.lines.length === 0) {
        throw workflowError("conflict", "Installment cart is empty.");
      }
      return installmentCreatePaymentEntry({
        checkoutIntentId: runtimeId(input),
        expectedCartRevision: draft.revision,
      });
    },
    createCheckoutPresenter(
      entry: InstallmentCreatePaymentEntry | InstallmentRepaymentPaymentEntry | null,
    ): InstallmentCheckoutPresenter {
      const lease = input.currentCashier.createLease();
      const session = requireScopedLease(lease, terminal);
      input.squareDirect?.prepare();
      const workflow = new LeaseBoundInstallmentWorkflow({
        input,
        lease,
        terminal,
        capabilities: () => cachedCapabilities(session),
      });
      return trackLivePresenter(
        new InstallmentCheckoutPresenter({
          entry,
          ...(input.lookupVoucherBalance
            ? { lookupVoucherBalance: input.lookupVoucherBalance }
            : {}),
          audit: installmentAuditPort(input, session),
          createDrafts: new ActiveCartInstallmentDraftPort(input.activeCart),
          initialOnline: true,
          permissions: session.permissionCodes,
          workflow,
          createTenderId: input.createId,
          ...(input.monotonicNowMilliseconds
            ? { monotonicNowMilliseconds: input.monotonicNowMilliseconds }
            : {}),
          ...(input.performanceRecorder
            ? { performanceRecorder: input.performanceRecorder }
            : {}),
        }),
        liveInstallmentPresenters,
      );
    },
    async hasRecoveryRequired(): Promise<boolean> {
      const lease = input.currentCashier.createLease();
      requireScopedLease(lease, terminal);
      await input.prepareProviderAcknowledgementRecovery?.();
      requireScopedLease(lease, terminal);
      const [payment, lifecycle, acknowledgement] = await Promise.all([
        input.actionStore.loadBlocking(terminal),
        input.actionStore.loadLifecycleBlocking(terminal),
        input.actionStore.loadProviderAcknowledgementPending?.(terminal),
      ]);
      requireScopedLease(lease, terminal);
      if (Number(Boolean(payment)) + Number(Boolean(lifecycle)) + Number(Boolean(acknowledgement)) > 1) {
        throw new Error("Multiple installment actions require recovery.");
      }
      return payment !== null || lifecycle !== null || acknowledgement != null;
    },
    /**
     * 销售页入口专用：把「中断遗留」的未结分期动作（续付 / 取消退款 / 作废 / 提货）自动移交到恢复中心。
     * 复用 workflow 的 parkBlockingForRecoveryCenter：新建分期首付（create）仍然不可移交（抛
     * INSTALLMENT_PARK_CREATE_NOT_ALLOWED），只剩 provider ACK、当前收银员无权限等同样回落旧行为。
     * 页面还开着 / 有 provider 调用在跑时拒绝（进行中，不是中断遗留）。永不抛出（收银员会话失效除外）。
     */
    async autoParkInterrupted(): Promise<AutoParkOutcome> {
      try {
        const lease = input.currentCashier.createLease();
        const session = requireScopedLease(lease, terminal);
        if (liveInstallmentPresenters.count > 0) {
          throw new Error("INSTALLMENT_AUTO_PARK_PAGE_ACTIVE");
        }
        if (inFlightPaymentCalls.count > 0) {
          throw new Error("INSTALLMENT_AUTO_PARK_ACTION_IN_FLIGHT");
        }
        const workflow = new LeaseBoundInstallmentWorkflow({
          input,
          lease,
          terminal,
          capabilities: () => cachedCapabilities(session),
        });
        await workflow.parkBlockingForRecoveryCenter();
        return { parked: true, kind: "installment" };
      } catch (error: unknown) {
        // 会话失效必须原样上抛，由销售页回登录；其余一律返回原因让销售页回落并记日志。
        if (isCurrentCashierRequiredError(error)) throw error;
        return {
          parked: false,
          kind: "installment",
          reason: autoParkReasonOf(error),
        };
      }
    },
    /**
     * 分期支付完成页「打印小票」：复用分期管理页同一条补打链路（同一可信 lease、Installments.Reprint 权限、
     * 重新读取服务端分期事实后按冻结设置打印），不经过按订单补打。没有补打能力时抛稳定错误码，页面显示打印失败。
     */
    async reprintInstallmentReceipt(installmentGuid: string): Promise<void> {
      const lease = input.currentCashier.createLease();
      requireScopedLease(lease, terminal);
      const port = createInstallmentReprintPort(input, lease, terminal);
      if (!port) {
        throw Object.assign(new Error("Installment receipt reprint is unavailable."), {
          code: "REPRINT_UNAVAILABLE",
        });
      }
      await port.reprintExistingInstallment(installmentGuid);
    },
    /**
     * 恢复中心「分期」分组：列出被移交的动作，并允许把其中一笔取回本机阻断位。
     * 取回之后真正的恢复仍走付款页既有入口，不绕过 requireRepaymentHandler / 钱箱核对。
     */
    parkedRecovery: createParkedRecoveryService(input, terminal),
  });
}

/** 给 payments 端口套一层「在途调用计数」：只计数，不改任何参数 / 返回值 / 异常语义。导出仅供单测。 */
export function trackInFlightPaymentCalls(
  payments: InstallmentMutationPaymentPort,
  counter: { count: number },
): InstallmentMutationPaymentPort {
  return new Proxy(payments, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        const result: unknown = (value as (...a: unknown[]) => unknown).apply(
          target,
          args,
        );
        if (
          typeof result === "object" &&
          result !== null &&
          typeof (result as { then?: unknown }).then === "function"
        ) {
          counter.count += 1;
          return (result as PromiseLike<unknown>).then(
            (resolved) => {
              counter.count -= 1;
              return resolved;
            },
            (error: unknown) => {
              counter.count -= 1;
              throw error;
            },
          );
        }
        return result;
      };
    },
  });
}

/** 登记 presenter 存活，destroy 时恰好注销一次（页面卸载 / 重新绑定都会走 destroy）。 */
function trackLivePresenter<T extends { destroy(): void }>(
  presenter: T,
  counter: { count: number },
): T {
  counter.count += 1;
  const destroy = presenter.destroy.bind(presenter);
  let released = false;
  Object.defineProperty(presenter, "destroy", {
    configurable: true,
    enumerable: false,
    writable: true,
    value: (): void => {
      if (!released) {
        released = true;
        counter.count -= 1;
      }
      destroy();
    },
  });
  return presenter;
}

/** 与移交 / 取回共用的授权规则：原收银员本人，或持有该类动作对应权限者。 */
function requireParkAuthorization(
  session: TrustedCashierSession,
  kind: ParkableInstallmentKind,
  initiatorCashierId: string,
): void {
  if (session.cashierId === initiatorCashierId) return;
  requirePermission(
    session,
    kind === "repayment"
      ? INSTALLMENTS_ADD_REPAYMENT_PERMISSION
      : kind === "pickup"
        ? INSTALLMENTS_CONFIRM_PICKUP_PERMISSION
        : INSTALLMENTS_CANCEL_PERMISSION,
  );
}

function parkedOperationKind(
  operation: ParkedInstallmentOperation,
): ParkableInstallmentKind | null {
  if (operation.ledger === "lifecycle") return operation.action.kind;
  const kind = operation.action.action.kind;
  // create 不应出现在被移交列表里（迁移触发器也禁止）；防御性地不当作可恢复项展示。
  return kind === "create" ? null : kind;
}

function parkedOperationId(operation: ParkedInstallmentOperation): string {
  return operation.ledger === "lifecycle"
    ? operation.action.operationGuid
    : operation.action.action.actionId;
}

function toParkedInstallmentRecord(
  operation: ParkedInstallmentOperation,
): ParkedInstallmentRecord | null {
  const kind = parkedOperationKind(operation);
  if (kind === null) return null;
  // 展示行只取类型 / 金额 / 方式 / 原收银员姓名 / 日期；客户资料、冻结命令一律不外露。
  return Object.freeze({
    id: parkedOperationId(operation),
    ledger: operation.ledger,
    kind,
    amountCents:
      operation.ledger === "payment" ? operation.action.action.amountCents : null,
    method:
      operation.ledger === "payment" ? operation.action.action.method : null,
    cashierName: operation.action.command.cashierName,
    createdAtIso: operation.createdAtIso,
  });
}

function createParkedRecoveryService(
  input: ProductionInstallmentRuntimeDependencies,
  terminal: TerminalScope,
): InstallmentParkedRecoveryService {
  const store = input.actionStore;
  const loadParked = async (
    lease: TrustedCashierLease,
  ): Promise<readonly ParkedInstallmentOperation[]> => {
    if (!store.listParked) return [];
    const parked = await store.listParked(terminal);
    requireScopedLease(lease, terminal);
    return parked;
  };
  return Object.freeze({
    async list() {
      const lease = input.currentCashier.createLease();
      requireScopedLease(lease, terminal);
      const records: ParkedInstallmentRecord[] = [];
      for (const operation of await loadParked(lease)) {
        const record = toParkedInstallmentRecord(operation);
        if (record !== null) records.push(record);
      }
      return Object.freeze(records);
    },
    async recover(id: string) {
      const lease = input.currentCashier.createLease();
      const session = requireScopedLease(lease, terminal);
      if (!store.unpark) {
        throw new InstallmentParkError("INSTALLMENT_PARK_UNAVAILABLE");
      }
      const target = (await loadParked(lease)).find(
        (operation) => parkedOperationId(operation) === id,
      );
      const kind = target ? parkedOperationKind(target) : null;
      if (!target || kind === null) {
        throw new InstallmentParkError("INSTALLMENT_PARK_NOT_FOUND");
      }
      // 取回同样要求：原收银员本人或持对应动作权限；取回后的恢复入口还会再各自复核一次。
      requireParkAuthorization(session, kind, target.action.command.cashierId);
      await store.unpark({ ledger: target.ledger, id, terminal });
      requireScopedLease(lease, terminal);
      reportInstallmentPark(input.reportPark, {
        stage: "unpark",
        actionKind: kind,
        actionId: id,
        cashierId: session.cashierId,
      });
    },
  });
}

/** 审计身份取创建 presenter 时的同一可信会话；会话失效后 workflow 自身会拒绝写动作。 */
function installmentAuditPort(
  input: ProductionInstallmentRuntimeDependencies,
  session: TrustedCashierSession,
): InstallmentAuditPort | null {
  const audit = input.audit;
  if (!audit) return null;
  return Object.freeze({
    audit,
    createId: input.createId,
    nowIso: input.nowIso,
    actor: Object.freeze({
      cashierId: session.cashierId,
      cashierName: session.cashierName,
      userGuid: session.userGuid,
    }),
  });
}

function createInstallmentReprintPort(
  input: ProductionInstallmentRuntimeDependencies,
  lease: TrustedCashierLease,
  terminal: TerminalScope,
): InstallmentReprintPort | null {
  const receiptReprint = input.receiptReprint;
  if (!receiptReprint) return null;

  const assertActive = (): TrustedCashierSession => {
    const active = requireScopedLease(lease, terminal);
    requirePermission(active, INSTALLMENTS_VIEW_PERMISSION);
    requirePermission(active, INSTALLMENTS_REPRINT_PERMISSION);
    return active;
  };

  return Object.freeze({
    canReprint(details: InstallmentDetails): boolean {
      try {
        const active = assertActive();
        return (
          details.storeCode === active.storeCode &&
          details.deviceCode === active.deviceCode &&
          receiptReprint.canReprint(details)
        );
      } catch {
        // capability 是渲染期只读查询；会话已失效时必须隐藏动作，不能让页面崩溃。
        return false;
      }
    },
    async reprintExistingInstallment(installmentGuid: string): Promise<void> {
      const active = assertActive();
      const result = await receiptReprint.execute(
        installmentGuid,
        {
          actionId: input.createId(),
          permissionCode: INSTALLMENTS_REPRINT_PERMISSION,
          authorizationMode: "current-cashier",
          requestingCashierId: active.cashierId,
          requestingCashierName: active.cashierName,
          requestingUserGuid: active.userGuid,
          authorizingCashierId: null,
        },
        () => {
          assertActive();
        },
      );
      if (result.state !== "Printed") {
        throw Object.assign(
          new Error("Installment receipt reprint failed."),
          {
            code:
              result.errorCode ??
              `REPRINT_${result.state.toUpperCase().replaceAll("-", "_")}`,
          },
        );
      }
    },
  });
}

class ActiveCartInstallmentDraftPort implements InstallmentCreateDraftPort {
  public constructor(private readonly activeCart: CartPort) {}

  public getSnapshot(): InstallmentCreateDraft | null {
    return createDraft(this.activeCart.read());
  }

  public subscribe(listener: () => void): () => void {
    return this.activeCart.subscribe(listener);
  }
}

class LeaseBoundInstallmentWorkflow implements InstallmentWorkflowPort {
  private preparedCashActionId: string | null = null;
  private preparedCashClaim: InstallmentRepaymentClaim | null = null;
  private preparedCashPath:
    | "prepare-provider-v1"
    | "legacy-create-begin"
    | "recovery"
    | null = null;

  public constructor(
    private readonly context: Readonly<{
      input: ProductionInstallmentRuntimeDependencies;
      lease: TrustedCashierLease;
      terminal: TerminalScope;
      capabilities: () => Promise<InstallmentRepaymentCapabilities>;
    }>,
  ) {}

  public async getRepaymentCapabilities(): Promise<InstallmentRepaymentCapabilities> {
    await this.assertOnlineAndScoped();
    this.requireCurrentPermission(INSTALLMENTS_VIEW_PERMISSION);
    try {
      const capabilities = validateRepaymentCapabilities(
        await this.context.capabilities(),
      );
      requireScopedLease(this.context.lease, this.context.terminal);
      return capabilities;
    } catch (error) {
      throw mapRemoteError(error);
    }
  }

  public async listPaymentProviderAvailability() {
    requireScopedLease(this.context.lease, this.context.terminal);
    const availability =
      await this.context.input.payments.listProviderAvailability?.();
    requireScopedLease(this.context.lease, this.context.terminal);
    const serverEnabled = await this.serverEnabledCardProviders();
    return Object.freeze(
      (availability ?? []).map((entry) =>
        // 服务端明确只放开部分通道时，本机即使配置了也不展示未放开的刷卡通道（否则点了只会被 begin-provider 400 拒绝）。
        serverEnabled !== null &&
        (entry.provider === "square" ||
          entry.provider === "linkly-cloud" ||
          entry.provider === "manual-card" ||
          entry.provider === "zeller") &&
        !serverEnabled.has(cardProviderFamily(entry.provider))
          ? Object.freeze({
              ...entry,
              available: false,
              blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
            })
          : entry,
      ),
    );
  }

  /**
   * 服务端放开的刷卡续付通道集合；旧服务端没有该字段、或能力位读取失败时返回 null（不收紧）：
   * 读取失败不在这里放大成不可用，真正续付时会重新读取能力位并 fail closed。
   */
  private async serverEnabledCardProviders(): Promise<ReadonlySet<string> | null> {
    try {
      const capabilities = validateRepaymentCapabilities(
        await this.context.capabilities(),
      );
      return capabilities.cardRepaymentProviders === undefined
        ? null
        : new Set(capabilities.cardRepaymentProviders.map(cardProviderFamily));
    } catch (error) {
      // 能力读取失败按「不限制通道」处理；上报原始异常。
      reportSwallowedError({
        area: "installment",
        action: "load-card-provider-capabilities",
        error,
      });
      return null;
    }
  }

  /**
   * 占用该分期、卡状态不明的刷卡续付（任意收银机发起的），供主管结案。
   * 这是辅助查询：离线、服务端不支持、没有占用、占用不是「卡 + 状态不明」或任何读取失败都返回 null，
   * 不抛错——界面只是不展示结案入口，不能因此挡住分期详情。
   */
  public async getPendingCardRepayment(
    installmentGuid: string,
  ): Promise<InstallmentPendingCardRepayment | null> {
    try {
      const session = requireScopedLease(
        this.context.lease,
        this.context.terminal,
      );
      requirePermission(session, INSTALLMENTS_VIEW_PERMISSION);
      if (!(await this.context.input.connectivity.isOnline())) return null;
      const capabilities = validateRepaymentCapabilities(
        await this.context.capabilities(),
      );
      if (capabilities.cardRepaymentSupervisorResolveSupported !== true) {
        return null;
      }
      const claim = await this.context.input.api.getBlockingRepaymentClaim(
        requiredText(installmentGuid, "installment guid"),
      );
      requireScopedLease(this.context.lease, this.context.terminal);
      if (
        !claim ||
        claim.method !== "card" ||
        (claim.status !== "ProviderPending" && claim.status !== "Unknown") ||
        !claim.provider
      ) {
        return null;
      }
      return Object.freeze({
        installmentGuid: claim.installmentGuid,
        operationGuid: claim.operationGuid,
        amountCents: claim.amountCents,
        provider: claim.provider,
        claimantDeviceCode: claim.claimantDeviceCode ?? null,
        status: claim.status,
        updatedAtIso: claim.updatedAtIso,
      });
    } catch (error) {
      // 读不到占用时按「没有」处理，主管结案入口不出现；上报原始异常便于排查。
      reportSwallowedError({
        area: "installment",
        action: "load-pending-card-repayment",
        error,
        context: { installmentGuid },
      });
      return null;
    }
  }

  /**
   * 主管结案卡状态不明的刷卡续付：「已扣款」按 claim 金额入账，「未扣款」释放占用。
   * 资金结论由服务端落账并留痕（写入卡对账异常表供财务复核）；这里只做本机侧的前置复核与收尾：
   * 在线、当前收银员须有分期取消权限（服务端也会复核）、原因必填。
   * 结案成功后，若本机正好是发起续付的收银机，尽力按中央结论把本地锁定的 action 收尾；
   * 收尾失败不影响已落账的结论（下次恢复会重试）。最后回读最新详情返回。
   */
  public async resolvePendingCardRepayment(
    input: Readonly<{
      installmentGuid: string;
      operationGuid: string;
      decision: InstallmentSupervisorDecision;
      reason: string;
      reference: string | null;
    }>,
  ): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    this.requireCurrentPermission(INSTALLMENTS_CANCEL_PERMISSION);
    const installmentGuid = requiredText(input.installmentGuid, "installment guid");
    const operationGuid = requiredText(input.operationGuid, "operation guid");
    const reason = input.reason.trim();
    const reference = input.reference?.trim() || null;
    if (
      (input.decision !== "charged" && input.decision !== "not-charged") ||
      reason.length === 0 ||
      reason.length > 200 ||
      (reference !== null && reference.length > 100)
    ) {
      throw workflowError("conflict", "Supervisor resolution input is invalid.");
    }
    const capabilities = await this.getRequiredRepaymentCapabilities();
    if (capabilities.cardRepaymentSupervisorResolveSupported !== true) {
      throw workflowError(
        "conflict",
        "This server does not support supervisor resolution of card repayments.",
      );
    }

    try {
      await this.context.input.api.supervisorResolveRepaymentClaim({
        installmentGuid,
        operationGuid,
        decision: input.decision,
        reason,
        reference,
      });
    } catch (error) {
      throw mapRemoteError(error);
    }
    requireScopedLease(this.context.lease, this.context.terminal);

    // 中文注释：服务端结论已落账。本机若是发起方，把本地锁定的 action 按中央结论收尾；失败只留待下次恢复。
    try {
      const blocking = await this.loadBlockingOperation();
      if (blocking) await this.recoverBlockingOperation(blocking);
    } catch (error) {
      // 不吞掉资金事实：中央结论已生效，本机残留 action 由 hasRecoveryRequired / recoverBlocking 继续处理。
      reportSwallowedError({
        area: "installment",
        action: "supervisor-resolve-local-finalize",
        error,
        context: { installmentGuid },
      });
    }

    try {
      const details = await this.context.input.api.getDetails(installmentGuid);
      requireScopedLease(this.context.lease, this.context.terminal);
      if (!details) {
        throw workflowError("conflict", "Installment details are unavailable.");
      }
      return details;
    } catch (error) {
      throw mapRemoteError(error);
    }
  }

  public async list(input: Readonly<{
    dateFilter: InstallmentDateFilter;
    deviceScope: InstallmentDeviceScope;
    keyword: string | null;
    online: boolean;
    skip: number;
    status: InstallmentStatus | null;
    take: 51;
  }>): Promise<readonly InstallmentSummary[]> {
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    requirePermission(session, INSTALLMENTS_VIEW_PERMISSION);
    let online = false;
    try {
      online =
        input.online &&
        (await this.context.input.connectivity.isOnline());
    } catch (error) {
      reportSwallowedError({
        area: "installment",
        action: "history-connectivity-check",
        errorCode: "online-required",
        error,
      });
      throw workflowError(
        "online-required",
        "Installment history requires an online connection.",
      );
    }
    requireScopedLease(this.context.lease, this.context.terminal);

    if (!online) {
      throw workflowError(
        "online-required",
        "Installment history requires an online connection.",
      );
    }

    try {
      const blocking = await this.loadBlockingOperation();
      if (blocking) {
        await this.recoverBlockingOperation(blocking);
      }
      const range = resolveInstallmentDateRange(
        input.dateFilter,
        this.context.input.now(),
        this.context.input.businessTimeZone,
      );
      if (!range) {
        throw workflowError(
          "conflict",
          "Installment date filter is invalid.",
        );
      }
      const orders = await this.context.input.api.list({
        createdFromIso: range.createdFromIso,
        createdToIso: range.createdToIso,
        deviceCode: deviceCodeForScope(
          input.deviceScope,
          this.context.terminal,
        ),
        keyword: input.keyword,
        skip: input.skip,
        status: input.status,
        take: input.take,
      });
      requireScopedLease(this.context.lease, this.context.terminal);
      return Object.freeze([...orders]);
    } catch (error) {
      throw mapRemoteError(error);
    }
  }

  public async getDetails(input: Readonly<{
    installmentGuid: string;
    online: boolean;
  }>): Promise<InstallmentDetails | null> {
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    requirePermission(session, INSTALLMENTS_VIEW_PERMISSION);
    let online = false;
    try {
      online =
        input.online &&
        (await this.context.input.connectivity.isOnline());
    } catch (error) {
      reportSwallowedError({
        area: "installment",
        action: "details-connectivity-check",
        errorCode: "online-required",
        error,
      });
      throw workflowError(
        "online-required",
        "Installment details require an online connection.",
      );
    }
    if (!online) {
      requireScopedLease(this.context.lease, this.context.terminal);
      throw workflowError(
        "online-required",
        "Installment details require an online connection.",
      );
    }
    try {
      const details = await this.context.input.api.getDetails(
        input.installmentGuid,
      );
      requireScopedLease(this.context.lease, this.context.terminal);
      return details;
    } catch (error) {
      throw mapRemoteError(error);
    }
  }

  public async recoverBlocking(): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (!blocking) {
      throw workflowError("conflict", "No installment action requires recovery.");
    }
    return this.recoverBlockingOperation(blocking);
  }

  public async hasRecoveryRequired(): Promise<boolean> {
    return (await this.loadBlockingOperation()) !== null;
  }

  /**
   * 当前阻断动作能否移交到恢复中心：仅续付 / 取消退款 / 作废 / 提货，且当前收银员是原收银员或持对应权限。
   * 新建分期首付（create）、只剩 provider ACK、无阻断动作一律 false。页面只用它决定是否显示按钮。
   */
  public async canParkBlocking(): Promise<boolean> {
    try {
      await this.resolveParkTarget();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 移交：把当前阻断动作耐久地挪出本机阻断位，销售页随即不再被拉回付款页。
   * 这是纯本地操作（不需要在线）：既不调用 provider 也不改动 action 状态，资金事实原样保留，
   * 恢复时（取回后）仍走 recoverBlocking 的既有入口——接手守卫与现金钱箱核对都不会被绕过。
   * 现金 Prepared（钱箱未核对）也允许移交；内存里「已核对过 / 已持有 claim」的确认凭据一并清掉，
   * 保证取回后必须重新核对，不会凭移交前的内存状态直接确认收款。
   */
  public async parkBlockingForRecoveryCenter(): Promise<void> {
    const target = await this.resolveParkTarget();
    await target.store.park({
      ledger: target.ledger,
      id: target.id,
      terminal: this.context.terminal,
    });
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    this.preparedCashActionId = null;
    this.preparedCashClaim = null;
    this.preparedCashPath = null;
    reportInstallmentPark(this.context.input.reportPark, {
      stage: "park",
      actionKind: target.kind,
      actionId: target.id,
      cashierId: session.cashierId,
    });
  }

  private async resolveParkTarget(): Promise<
    Readonly<{
      store: Required<Pick<InstallmentActionStorePort, "park">>;
      ledger: ParkableInstallmentLedger;
      id: string;
      kind: ParkableInstallmentKind;
    }>
  > {
    const store = this.context.input.actionStore;
    if (!store.park) {
      throw new InstallmentParkError("INSTALLMENT_PARK_UNAVAILABLE");
    }
    const blocking = await this.loadBlockingOperation();
    if (!blocking || blocking.type === "acknowledgement") {
      throw new InstallmentParkError("INSTALLMENT_PARK_NOTHING_TO_PARK");
    }
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    if (blocking.type === "lifecycle") {
      requireParkAuthorization(
        session,
        blocking.action.kind,
        blocking.action.command.cashierId,
      );
      return {
        store: { park: store.park.bind(store) },
        ledger: "lifecycle",
        id: blocking.action.operationGuid,
        kind: blocking.action.kind,
      };
    }
    const kind = blocking.action.action.kind;
    if (kind === "create") {
      // 新建分期首付绑定冻结购物车指纹且首付已扣：只保证它在原页稳定恢复，不允许移交。
      throw new InstallmentParkError("INSTALLMENT_PARK_CREATE_NOT_ALLOWED");
    }
    requireParkAuthorization(session, kind, blocking.action.command.cashierId);
    return {
      store: { park: store.park.bind(store) },
      ledger: "payment",
      id: blocking.action.action.actionId,
      kind,
    };
  }

  public create(input: InstallmentWorkflowCreateInput): Promise<InstallmentDetails> {
    return this.context.input.activeCart.runExclusive(async (cartLease) => {
      await this.assertOnlineAndScoped();
      const blocking = await this.loadBlockingOperation();
      if (blocking) {
        return blocking.type === "payment" && blocking.action.action.kind === "create"
          ? this.executePersistedAction(blocking.action, cartLease)
          : this.recoverBlockingOperation(blocking);
      }
      this.requireCurrentPermission(INSTALLMENTS_CREATE_PERMISSION);
      this.requireTenderPermissions(input.method);
      const cart = cartLease.read();
      if (
        cart.cart.revision !== input.draftRevision ||
        cart.pricingState.revision !== input.draftRevision ||
        cart.cart.lines.length === 0
      ) {
        throw workflowError("conflict", "Installment cart revision changed.");
      }
      // 首付在提交服务端之前就会扣下：开单内容必须先过服务端同样的拒收规则，
      // 否则被拒的分期单会永久停在待提交状态，并拦住整机收银。
      assertCreateAcceptedByServer(input, cart.cart);

      const candidate = await this.createCreateAction(input, cart.cart);
      await this.assertDirectDepositCanCommit(candidate.persisted);
      const persisted = await this.persistCandidate(candidate);
      return this.executePersistedAction(persisted, cartLease, true);
    });
  }

  public async addRepayment(
    input: InstallmentWorkflowRepaymentInput,
  ): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    // 中文注释：现金只能走 prepare + confirm 两阶段；必须在恢复旧 action、
    // 创建新 action、绑定 plan 或访问远程 claim 前失败关闭。
    if (input.method === "cash") {
      throw workflowError(
        "cash-confirmation-required",
        "Cash repayment must use the prepared confirmation flow.",
      );
    }
    // 中文注释：手动刷卡和现金一样没有机器自动判定结果，必须先登记 claim、再由收银员确认；
    // 直接走普通卡路径会在没人确认时就把手动刷卡适配器的“一律批准”当成收款。
    if (input.method === "card" && input.cardProvider === "manual-card") {
      throw workflowError(
        "cash-confirmation-required",
        "Manual card repayment must use the prepared confirmation flow.",
      );
    }
    const blocking = await this.loadBlockingOperation();
    if (blocking) return this.recoverBlockingOperation(blocking);
    this.requireCurrentPermission(INSTALLMENTS_ADD_REPAYMENT_PERMISSION);
    this.requireTenderPermissions(input.method);
    const capabilities = await this.getRequiredRepaymentCapabilities();
    if (input.method === "card" && !capabilities.cardRepaymentSupported) {
      throw workflowError(
        "conflict",
        "Card installment repayment is not supported by this server.",
      );
    }
    await this.assertInitialMutationScope(
      requiredText(input.installmentGuid, "installment guid"),
      capabilities.crossDeviceRepaymentEnabled,
    );
    const candidate = await this.createRepaymentAction(input);
    const persisted = await this.persistCandidate(candidate);
    return this.executePersistedAction(persisted);
  }

  /**
   * 现金续付第一阶段：action 先落 Created，再绑定本地 cash plan，再由 claim
   * endpoint 进入 ProviderPending；这里绝不 approve、beginOrRecover 或 commit。
   */
  public async prepareCashRepayment(
    input: InstallmentWorkflowRepaymentInput,
  ): Promise<InstallmentCashRepaymentPreparation> {
    const prepareStartedAt = monotonicNowMilliseconds(this.context.input);
    await this.assertOnlineAndScoped();
    // 中文注释：本入口同时服务现金和手动刷卡两种“先登记、后由收银员确认”的续付；
    // 手动刷卡由 method=card + cardProvider=manual-card 标识，其余一律按现金处理（沿用旧行为）。
    const manualCard =
      input.method === "card" && input.cardProvider === "manual-card";
    const blocking = await this.loadBlockingOperation();
    if (blocking) {
      if (
        blocking.type === "payment" &&
        collectedKindOf(blocking.action) !== null
      ) {
        throw workflowError(
          "cash-confirmation-required",
          "A repayment is already waiting for collection confirmation.",
        );
      }
      throw paymentRecoveryError("Another installment action requires recovery.");
    }
    this.requireCurrentPermission(INSTALLMENTS_ADD_REPAYMENT_PERMISSION);
    this.requireTenderPermissions(manualCard ? "card" : "cash");
    const installmentGuid = requiredText(input.installmentGuid, "installment guid");
    // 中文注释：跨设备 capability 必须在任何 durable action 产生前生效；
    // 否则被服务端拒绝后会留下永远无法恢复的 Created action。
    const capabilities = await this.getRequiredRepaymentCapabilities();
    if (!capabilities.repaymentClaimsSupported) {
      throw workflowError(
        "conflict",
        "Cash installment repayment claims are not supported by this server.",
      );
    }
    if (
      manualCard &&
      (!capabilities.cardRepaymentSupported ||
        (capabilities.cardRepaymentProviders !== undefined &&
          !capabilities.cardRepaymentProviders
            .map(cardProviderFamily)
            .includes("manual")))
    ) {
      // 中文注释：服务端没放开 manual 通道时，登记 claim 只会被拒；在产生任何耐久 action 之前就失败关闭。
      throw workflowError(
        "payment-method-unsupported",
        "Manual card installment repayment is not enabled on this server.",
      );
    }
    await this.assertInitialMutationScope(
      installmentGuid,
      capabilities.crossDeviceRepaymentEnabled,
    );
    const candidate = await this.createRepaymentAction({
      ...input,
      method: manualCard ? "card" : "cash",
      ...(manualCard ? { cardProvider: "manual-card" as const } : {}),
      installmentGuid,
      voucherReference: null,
      voucherReservationToken: null,
    });
    const persisted = await this.persistCandidate(candidate);
    const prepared = await this.prepareCashRepaymentClaim(persisted, {
      capabilities,
      recovery: false,
    });
    if (prepared.claim.status !== "ProviderPending") {
      throw paymentRecoveryError(
        "Cash repayment claim was not prepared for collection.",
      );
    }
    if (prepared.persisted.state !== "ProviderPending") {
      throw paymentRecoveryError(
        "Cash repayment action is not ready to establish the collection fence.",
      );
    }
    // 中文注释：在页面开放“确认已收现金”之前先耐久写入 Unknown，作为
    // CashCollectionStarted fence。若这一步失败，调用方不会拿到 preparation，
    // 因而不能开始实体现金交接；一旦成功，重启后也不会重新开放确认按钮。
    const armed = await this.transitionAction(prepared.persisted, "Unknown");
    const operationHash = operationHashFor(armed);
    this.preparedCashPath = capabilities.repaymentClaimPrepareProviderV1
      ? "prepare-provider-v1"
      : "legacy-create-begin";
    recordInstallmentMetric(this.context.input, {
      name: "prepare",
      elapsedMs: elapsedMilliseconds(this.context.input, prepareStartedAt),
      operationHash,
      path: this.preparedCashPath,
      outcome: "success",
    });
    this.preparedCashActionId = armed.action.actionId;
    this.preparedCashClaim = prepared.claim;
    return Object.freeze({
      installmentGuid,
      amountCents: armed.action.amountCents ?? input.amountCents,
      operationHash,
      path: this.preparedCashPath,
      collection: manualCard ? ("manual-card" as const) : ("cash" as const),
    });
  }

  public async inspectPreparedCashRepayment(): Promise<
    InstallmentCashRepaymentPreparation | null
  > {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (
      !blocking ||
      blocking.type !== "payment" ||
      blocking.action.action.kind !== "repayment" ||
      collectedKindOf(blocking.action) === null
    ) {
      return null;
    }
    const initiatorName = this.requireRepaymentHandler(
      blocking.action,
      "inspect-cash-repayment",
    );
    let settlementState: Awaited<
      ReturnType<InstallmentMutationPaymentPort["inspectCashSettlement"]>
    >;
    try {
      // 中文注释：inspection 必须先证明原 settlement plan 已存在；plan 缺失
      // 时直接失败关闭，绝不能借恢复页面创建新的 attempt。
      settlementState = await this.context.input.payments.inspectCashSettlement(
        blocking.action.action.actionId,
      );
    } catch (error) {
      reportSwallowedError({
        area: "installment",
        action: "inspect-prepared-collection",
        error,
      });
      return null;
    }
    if (
      settlementState !== "Prepared" ||
      blocking.action.state !== "ProviderPending"
    ) {
      return null;
    }
    const prepared = await this.prepareCashRepaymentClaim(blocking.action, {
      recovery: true,
    });
    if (prepared.claim.status !== "ProviderPending") return null;
    if (prepared.persisted.state !== "ProviderPending") return null;
    // 中文注释：遗留的 ProviderPending + Prepared 只有在先写入耐久 fence
    // 后才重新开放原收银员确认；Unknown + Prepared 始终进入主管核对。
    const armed = await this.transitionAction(prepared.persisted, "Unknown");
    this.preparedCashActionId = armed.action.actionId;
    this.preparedCashClaim = prepared.claim;
    this.preparedCashPath = "recovery";
    return Object.freeze({
      installmentGuid: armed.action.installmentGuid,
      amountCents: armed.action.amountCents!,
      operationHash: operationHashFor(armed),
      path: "recovery" as const,
      collection: collectedKindOf(armed) ?? ("cash" as const),
      ...(initiatorName ? { initiatorName } : {}),
    });
  }

  public async confirmPreparedCashRepayment(): Promise<InstallmentDetails> {
    const blocking = await this.loadBlockingOperation();
    if (
      !blocking ||
      blocking.type !== "payment" ||
      blocking.action.action.kind !== "repayment" ||
      collectedKindOf(blocking.action) === null
    ) {
      throw workflowError(
        "conflict",
        "No prepared repayment requires confirmation.",
      );
    }
    this.requireRepaymentHandler(blocking.action, "confirm-cash-repayment");
    const metricPath = this.preparedCashPath ?? "recovery";
    let persisted = blocking.action;
    let approvedPayment: InstallmentPaymentCommand | undefined;
    const settlementState = await this.context.input.payments.inspectCashSettlement(
      persisted.action.actionId,
    );
    if (settlementState === "Prepared") {
      if (
        persisted.state !== "Unknown" ||
        this.preparedCashActionId !== persisted.action.actionId ||
        this.preparedCashClaim === null
      ) {
        throw paymentRecoveryError(
          "Cash collection was already started and requires supervisor recovery.",
        );
      }
      // 中文注释：Unknown fence 已在确认按钮出现前耐久落盘；点击后不再依赖
      // 另一笔前置状态写入，现金批准失败或进程崩溃都只允许主管恢复。
      const cashDurableStartedAt = monotonicNowMilliseconds(this.context.input);
      let confirmation: Awaited<
        ReturnType<InstallmentMutationPaymentPort["confirmCashRepayment"]>
      >;
      try {
        confirmation = await this.context.input.payments.confirmCashRepayment(
          persisted.action.actionId,
        );
      } catch (error) {
        // 现金已收但入账确认失败，只能走主管恢复；改抛的固定错误丢了原因，这里上报原始异常。
        reportSwallowedError({
          area: "installment",
          action: "confirm-cash-repayment",
          errorCode: "payment-recovery-required",
          error,
          level: "Error",
        });
        throw paymentRecoveryError(
          "Cash receipt confirmation requires supervisor recovery.",
        );
      }
      if (!("payment" in confirmation)) {
        throw paymentRecoveryError(
          "Cash receipt confirmation did not produce a durable payment.",
        );
      }
      approvedPayment = validateApprovedPayment(
        persisted.action,
        confirmation.payment,
      );
      recordInstallmentMetric(this.context.input, {
        name: "cash-durable",
        elapsedMs: elapsedMilliseconds(
          this.context.input,
          cashDurableStartedAt,
        ),
        operationHash: operationHashFor(persisted),
        path: metricPath,
        outcome: "success",
      });
    } else if (settlementState !== "Approved") {
      throw paymentRecoveryError(
        "Cash settlement state requires supervisor recovery.",
      );
    }

    // 现金已先在原 operation 耐久批准；从这里开始即使掉线也只能恢复 commit。
    await this.assertOnlineAndScoped();
    const samePreparedAction =
      persisted.action.actionId === this.preparedCashActionId
        ? this.preparedCashClaim
        : null;
    const recoveredPreparation = samePreparedAction
      ? null
      : await this.prepareCashRepaymentClaim(persisted, { recovery: true });
    const claim = samePreparedAction ?? recoveredPreparation!.claim;
    const persistedForClaim = recoveredPreparation?.persisted ?? persisted;
    if (claim.status === "Committed") {
      return this.finishCommittedRepayment(
        persistedForClaim,
        claim,
        undefined,
        metricPath,
      );
    }
    return this.executeRepaymentClaimAction(persistedForClaim, {
      recovery: true,
      allowCashApproval: true,
      singleCommit: true,
      knownClaim: claim,
      ...(approvedPayment ? { knownApprovedPayment: approvedPayment } : {}),
      metricPath,
    });
  }

  public async inspectCancellablePreparedCashRepayment(): Promise<
    InstallmentCashRepaymentPreparation | null
  > {
    await this.assertOnlineAndScoped();
    this.requireCurrentPermission(INSTALLMENTS_CANCEL_PERMISSION);
    const blocking = await this.loadBlockingOperation();
    if (
      !blocking ||
      blocking.type !== "payment" ||
      blocking.action.action.kind !== "repayment" ||
      collectedKindOf(blocking.action) === null
    ) {
      return null;
    }
    const persisted = blocking.action;
    const kind = collectedKindOf(persisted)!;
    if (persisted.state !== "ProviderPending" && persisted.state !== "Unknown") {
      return null;
    }

    let settlementState: Awaited<
      ReturnType<InstallmentMutationPaymentPort["inspectCashSettlement"]>
    >;
    try {
      settlementState = await this.context.input.payments.inspectCashSettlement(
        persisted.action.actionId,
      );
    } catch (error) {
      // 中文注释：plan 缺失或无法证明仍为 Prepared 时，只返回不可取消；
      // inspection 不得补建 plan、attempt 或改变任何 action 状态。
      reportSwallowedError({
        area: "installment",
        action: "inspect-cancellable-collection-settlement",
        error,
      });
      return null;
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    if (settlementState !== "Prepared") return null;

    let binding: Readonly<{ provider: string; providerAttemptId: string }>;
    try {
      // 中文注释：仅在本地状态与 settlement 双重证明安全后读取原 durable
      // binding；生产 adapter 对缺失 binding 失败关闭，绝不生成新身份。
      binding = await this.context.input.payments.prepareRepaymentClaim(
        persisted.action.actionId,
      );
      validateClaimBinding(binding);
    } catch (error) {
      reportSwallowedError({
        area: "installment",
        action: "inspect-cancellable-collection-binding",
        error,
      });
      return null;
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    if (binding.provider !== collectedProviderName(kind)) return null;

    const identity = Object.freeze({
      installmentGuid: persisted.action.installmentGuid,
      operationGuid: persisted.action.actionId,
    });
    let claim: InstallmentRepaymentClaim;
    try {
      claim = await this.context.input.api.getRepaymentClaim(identity);
    } catch (error) {
      throw mapRemoteError(error);
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    validateRepaymentClaim(claim, persisted.action, binding);
    if (
      claim.status !== "ProviderPending" &&
      claim.status !== "Unknown" &&
      claim.status !== (kind === "cash" ? "Released" : "Declined")
    ) {
      return null;
    }

    // 中文注释：这里只返回 recovery 路径所需的脱敏摘要；不 transition、
    // approve、commit、resolve 或 release，也不要求原收银员仍在班。
    return Object.freeze({
      installmentGuid: persisted.action.installmentGuid,
      amountCents: persisted.action.amountCents!,
      operationHash: operationHashFor(persisted),
      path: "recovery" as const,
      collection: kind,
    });
  }

  public async cancelPreparedCashRepayment(): Promise<void> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (
      !blocking ||
      blocking.type !== "payment" ||
      blocking.action.action.kind !== "repayment" ||
      collectedKindOf(blocking.action) === null
    ) {
      throw workflowError(
        "conflict",
        "No prepared repayment can be cancelled.",
      );
    }
    const persisted = blocking.action;
    const kind = collectedKindOf(persisted)!;
    // 中文注释：现金取消一律要取消权限（钱可能已经进了钱箱）。手动刷卡则不同：收银员在独立刷卡机上
    // 没收到款就是“未付款，返回”（对齐 WPF #1195），原收银员不需要主管权限；
    // 但其他人接手取消别人准备好的手动刷卡，仍要取消权限。下面还会证明尝试仍是 Created，即从未被确认过。
    if (
      kind === "cash" ||
      persisted.command.cashierId !==
        requireScopedLease(this.context.lease, this.context.terminal).cashierId
    ) {
      this.requireCurrentPermission(INSTALLMENTS_CANCEL_PERMISSION);
    }
    if (persisted.state !== "ProviderPending" && persisted.state !== "Unknown") {
      throw paymentRecoveryError(
        "Only an unapproved cash repayment can be released.",
      );
    }

    let settlementState: Awaited<
      ReturnType<InstallmentMutationPaymentPort["inspectCashSettlement"]>
    >;
    try {
      // 中文注释：先只读证明钱箱 settlement 仍为 Prepared；Approved 或 plan
      // 缺失都可能代表现金事实已发生，禁止继续远程 release。
      settlementState = await this.context.input.payments.inspectCashSettlement(
        persisted.action.actionId,
      );
    } catch (error) {
      throw paymentRecoveryError(
        error instanceof Error
          ? error.message
          : "Cash repayment settlement requires supervisor recovery.",
      );
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    if (settlementState !== "Prepared") {
      throw paymentRecoveryError(
        "Cash may already have been collected and cannot be released.",
      );
    }

    let binding: Readonly<{ provider: string; providerAttemptId: string }>;
    try {
      // 中文注释：后续 action 只允许读取已耐久的原 binding；adapter 会在 plan
      // 缺失时失败关闭，绝不能在取消路径生成新的 provider identity。
      binding = await this.context.input.payments.prepareRepaymentClaim(
        persisted.action.actionId,
      );
      validateClaimBinding(binding);
    } catch (error) {
      throw paymentRecoveryError(
        error instanceof Error
          ? error.message
          : "Cash repayment provider binding requires recovery.",
      );
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    if (binding.provider !== collectedProviderName(kind)) {
      throw workflowError(
        "conflict",
        "Repayment provider binding does not match the prepared collection.",
      );
    }

    const identity = Object.freeze({
      installmentGuid: persisted.action.installmentGuid,
      operationGuid: persisted.action.actionId,
    });
    let claim: InstallmentRepaymentClaim;
    try {
      claim = await this.context.input.api.getRepaymentClaim(identity);
    } catch (error) {
      throw mapRemoteError(error);
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    validateRepaymentClaim(claim, persisted.action, binding);

    // 中文注释：现金按服务端规则结案为 Released（需显式“未收现”证明）；手动刷卡结案为 Declined，
    // 服务端只允许从 ProviderPending 走 Declined，claim 已是 Unknown 时说明确认动作可能发生过，只能主管结案。
    const releasedStatus = kind === "cash" ? "Released" : "Declined";
    if (claim.status !== releasedStatus) {
      if (
        claim.status !== "ProviderPending" &&
        !(kind === "cash" && claim.status === "Unknown")
      ) {
        throw workflowError(
          "conflict",
          `Repayment claim cannot be released from ${claim.status}.`,
        );
      }
      try {
        claim = await this.context.input.api.resolveRepaymentClaim(
          kind === "cash"
            ? {
                ...identity,
                outcome: "Released",
                cashNotCollectedConfirmed: true,
                providerAttemptId: binding.providerAttemptId,
              }
            : {
                ...identity,
                outcome: "Declined",
                providerAttemptId: binding.providerAttemptId,
              },
        );
      } catch (error) {
        // 中文注释：resolve 回包丢失时保留 blocking action；重试必须先 GET，
        // 若服务端其实已 Released，再仅完成本地 release。
        throw mapRemoteError(error);
      }
      requireScopedLease(this.context.lease, this.context.terminal);
      validateRepaymentClaim(claim, persisted.action, binding);
      if (claim.status !== releasedStatus) {
        throw paymentRecoveryError(
          "Repayment release was not confirmed by the server.",
        );
      }
    }

    await this.releaseUnapprovedRepayment(persisted);
    if (this.preparedCashActionId === persisted.action.actionId) {
      this.preparedCashActionId = null;
      this.preparedCashClaim = null;
      this.preparedCashPath = null;
    }
  }

  /**
   * 只读判断：本机阻断的是否是「当前收银员自己发起、仍在等顾客刷卡或结果待确认」的 Square / Linkly 续付刷卡。
   * 这是界面开关用的辅助查询，任何读取失败都返回 null，不抛错也不改任何状态。
   */
  public async inspectCancellableCardRepayment(): Promise<InstallmentCardRepaymentCancellation | null> {
    try {
      const session = requireScopedLease(
        this.context.lease,
        this.context.terminal,
      );
      const blocking = await this.loadBlockingOperation();
      if (!blocking || blocking.type !== "payment") return null;
      const persisted = blocking.action;
      const provider = cancellableCardProviderOf(persisted);
      if (provider === null) return null;
      // 中文注释：别的收银机占用的卡续付走主管结案（A4，loadBlockingOperation 已是本机范围）。
      // 同一台机器上，原发起人本人可取消；换班后的另一位收银员需持「添加续付」权限才可接手取消。
      const takeover = persisted.command.cashierId !== session.cashierId;
      if (takeover && !session.permissionCodes.includes(INSTALLMENTS_ADD_REPAYMENT_PERMISSION)) {
        return null;
      }
      requireScopedLease(this.context.lease, this.context.terminal);
      return Object.freeze({
        installmentGuid: persisted.action.installmentGuid,
        amountCents: persisted.action.amountCents ?? 0,
        provider,
      });
    } catch (error) {
      // 只读探测失败关闭（按不可取消）；上报以便排查「取消刷卡」按钮缺失。
      reportSwallowedError({
        area: "installment",
        action: "inspect-cancellable-card-repayment",
        error,
      });
      return null;
    }
  }

  /**
   * 取消进行中的续付刷卡（对齐 WPF #1199）：向刷卡通道发取消，再按通道结论收尾。
   * - 通道证明未扣款 → 服务端占用 Declined、本机 action 结案 → 返回 cancelled，可立即重新收款；
   * - 顾客其实已付 → 照常入账 → 返回 approved；
   * - 其余（取消键被拒、传输歧义、尝试本身 Unknown）→ 抛恢复错误，保持阻断，只能再试或交主管。
   * 取消只作用于通道调用这一步：占用、登记通道、入账提交都不因取消中断。
   */
  public async cancelPendingCardRepayment(): Promise<InstallmentCardRepaymentCancelOutcome> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (!blocking || blocking.type !== "payment") {
      throw workflowError("conflict", "No pending card repayment can be cancelled.");
    }
    const persisted = blocking.action;
    if (cancellableCardProviderOf(persisted) === null) {
      throw workflowError("conflict", "No pending card repayment can be cancelled.");
    }
    this.requireRepaymentHandler(persisted, "cancel-card-repayment");
    this.requireCurrentPermission(INSTALLMENTS_ADD_REPAYMENT_PERMISSION);
    if (!this.context.input.payments.cancelCardRepayment) {
      throw workflowError(
        "conflict",
        "Card repayment cancellation is not supported by this runtime.",
      );
    }
    try {
      const details = await this.executeRepaymentClaimAction(persisted, {
        recovery: true,
        cancelProvider: true,
      });
      return Object.freeze({ outcome: "approved" as const, details });
    } catch (error) {
      if (error instanceof CardRepaymentCancelledSignal) {
        return Object.freeze({ outcome: "cancelled" as const });
      }
      throw error;
    }
  }

  /** 取消专用的通道调用：端口缺失时失败关闭，由调用方记为结果未知。 */
  private cancelCardAtProvider(
    actionId: string,
  ): ReturnType<NonNullable<InstallmentMutationPaymentPort["cancelCardRepayment"]>> {
    const payments = this.context.input.payments;
    if (!payments.cancelCardRepayment) {
      throw paymentRecoveryError("Card repayment cancellation is unavailable.");
    }
    return payments.cancelCardRepayment(actionId);
  }

  public async cancelWithRefund(input: Readonly<{
    installmentGuid: string;
    reason: string | null;
    refundMode?: InstallmentCancelRefundMode;
  }>): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (blocking) return this.recoverBlockingOperation(blocking);
    // 中文注释：两种退款方式沿用同一取消权限，不另设权限码。
    this.requireCurrentPermission(INSTALLMENTS_CANCEL_PERMISSION);
    const refundMode = normalizeCancelRefundMode(input.refundMode);
    const capabilities = await this.getRequiredCancelClaimCapabilities();
    const details = await this.assertInitialMutationScope(
      requiredText(input.installmentGuid, "installment guid"),
      capabilities.crossDeviceCancelRefundEnabled,
    );
    if (
      refundMode === "original-route" &&
      details.payments.some(
        (payment) =>
          payment.status === "Recorded" &&
          payment.amountCents > 0 &&
          payment.method === "card",
      )
    ) {
      // 中文注释：服务端原路退对刷卡原付款一律 409 拒绝；在建 action/claim 前失败关闭。
      throw workflowError(
        "refund-method-unsupported",
        "Card payments cannot be refunded through the original route.",
      );
    }
    const candidate = await this.createCancelAction(
      {
        installmentGuid: input.installmentGuid,
        reason: input.reason,
        refundMode,
      },
      details,
    );
    const persisted = await this.persistCandidate(candidate);
    return this.executePersistedAction(persisted);
  }

  public async void(input: Readonly<{
    installmentGuid: string;
    reason: string;
  }>): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (blocking) return this.recoverBlockingOperation(blocking);
    this.requireCurrentPermission(INSTALLMENTS_CANCEL_PERMISSION);
    const installmentGuid = requiredText(
      input.installmentGuid,
      "installment guid",
    );
    const details = await this.assertInitialMutationScope(
      installmentGuid,
      true,
    );
    if (details.deviceCode !== this.context.terminal.deviceCode) {
      const capabilities = await this.getRepaymentCapabilities();
      if (!capabilities.crossDeviceVoidEnabled) {
        throw workflowError(
          "conflict",
          "Installment payment scope does not match the current terminal.",
        );
      }
    }
    const operationGuid = runtimeId(this.context.input);
    const command: FrozenInstallmentVoidCommand = Object.freeze({
      ...identityFor(this.context.lease, this.context.terminal),
      installmentGuid,
      voidedAtIso: runtimeIso(this.context.input),
      reason: requiredText(input.reason, "void reason"),
      operationGuid,
      idempotencyKey: operationGuid,
    });
    const persisted = await this.persistLifecycleCandidate(
      "void",
      details.deviceCode,
      command,
    );
    return this.executePersistedLifecycleAction(persisted);
  }

  public async confirmPickup(input: Readonly<{
    installmentGuid: string;
    note: string | null;
  }>): Promise<InstallmentDetails> {
    await this.assertOnlineAndScoped();
    const blocking = await this.loadBlockingOperation();
    if (blocking) return this.recoverBlockingOperation(blocking);
    this.requireCurrentPermission(INSTALLMENTS_CONFIRM_PICKUP_PERMISSION);
    const installmentGuid = requiredText(
      input.installmentGuid,
      "installment guid",
    );
    const details = await this.assertInitialMutationScope(
      installmentGuid,
      true,
    );
    if (details.deviceCode !== this.context.terminal.deviceCode) {
      const capabilities = await this.getRepaymentCapabilities();
      if (!capabilities.crossDevicePickupEnabled) {
        throw workflowError(
          "conflict",
          "Installment payment scope does not match the current terminal.",
        );
      }
    }
    const operationGuid = runtimeId(this.context.input);
    const command: FrozenInstallmentPickupCommand = Object.freeze({
      ...identityFor(this.context.lease, this.context.terminal),
      installmentGuid,
      confirmedAtIso: runtimeIso(this.context.input),
      note: optionalText(input.note),
      operationGuid,
      idempotencyKey: operationGuid,
    });
    const persisted = await this.persistLifecycleCandidate(
      "pickup",
      details.deviceCode,
      command,
    );
    return this.executePersistedLifecycleAction(persisted);
  }

  private async assertOnlineAndScoped(): Promise<void> {
    const online = await this.context.input.connectivity.isOnline();
    if (!online) {
      throw workflowError("online-required", "Installment write requires online.");
    }
    requireScopedLease(this.context.lease, this.context.terminal);
  }

  private async getRequiredRepaymentCapabilities(): Promise<InstallmentRepaymentCapabilities> {
    const capabilities = await this.getRepaymentCapabilities();
    if (
      !capabilities.repaymentClaimsSupported
    ) {
      throw workflowError(
        "service-unavailable",
        "Repayment claims are not available on this server.",
      );
    }
    return capabilities;
  }

  private async getRequiredCancelClaimCapabilities(): Promise<InstallmentRepaymentCapabilities> {
    const capabilities = await this.getRepaymentCapabilities();
    if (capabilities.cancelClaimsSupported !== true) {
      throw workflowError(
        "service-unavailable",
        "Cancellation claims are not available on this server.",
      );
    }
    return capabilities;
  }

  private requireCurrentPermission(permission: string): void {
    const session = requireScopedLease(this.context.lease, this.context.terminal);
    requirePermission(session, permission);
  }

  private requireTenderPermissions(method: InstallmentPaymentMethod): void {
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    requirePermission(session, PAYMENT_PERMISSION.view);
    requirePermission(session, PAYMENT_PERMISSION.confirm);
    requirePermission(
      session,
      method === "cash"
        ? PAYMENT_PERMISSION.takeCash
        : method === "voucher"
          ? PAYMENT_PERMISSION.takeVoucher
          : PAYMENT_PERMISSION.takeCard,
    );
  }

  private async loadBlockingAction(): Promise<PersistedInstallmentAction | null> {
    const action = await this.context.input.actionStore.loadBlocking(
      this.context.terminal,
    );
    requireScopedLease(this.context.lease, this.context.terminal);
    return action ? validatePersistedAction(action, this.context.terminal) : null;
  }

  private async loadBlockingOperation(): Promise<PersistedInstallmentBlockingOperation | null> {
    await this.context.input.prepareProviderAcknowledgementRecovery?.();
    requireScopedLease(this.context.lease, this.context.terminal);
    const [payment, lifecycle, acknowledgement] = await Promise.all([
      this.loadBlockingAction(),
      this.context.input.actionStore.loadLifecycleBlocking(
        this.context.terminal,
      ),
      this.context.input.actionStore.loadProviderAcknowledgementPending?.(
        this.context.terminal,
      ),
    ]);
    requireScopedLease(this.context.lease, this.context.terminal);
    if (Number(Boolean(payment)) + Number(Boolean(lifecycle)) + Number(Boolean(acknowledgement)) > 1) {
      throw paymentRecoveryError(
        "Multiple persisted installment actions require recovery.",
      );
    }
    if (payment) return Object.freeze({ type: "payment", action: payment });
    if (acknowledgement) return Object.freeze({ type: "acknowledgement", action: acknowledgement });
    if (lifecycle) {
      return Object.freeze({
        type: "lifecycle",
        action: validatePersistedLifecycleAction(
          lifecycle,
          this.context.terminal,
        ),
      });
    }
    return null;
  }

  private recoverBlockingOperation(
    blocking: PersistedInstallmentBlockingOperation,
  ): Promise<InstallmentDetails> {
    if (blocking.type === "acknowledgement") {
      return this.recoverAcknowledgementOnly(blocking.action);
    }
    if (blocking.type === "lifecycle") {
      return this.executePersistedLifecycleAction(blocking.action);
    }
    if (
      blocking.action.action.kind === "repayment" &&
      collectedKindOf(blocking.action) !== null
    ) {
      return this.recoverCashRepayment(blocking.action);
    }
    return this.recoverPersistedAction(blocking.action);
  }

  private async recoverCashRepayment(
    blocking: PersistedInstallmentAction,
  ): Promise<InstallmentDetails> {
    const prepared = await this.prepareCashRepaymentClaim(blocking, {
      recovery: true,
    });
    if (prepared.claim.status === "Committed") {
      return this.finishCommittedRepayment(
        prepared.persisted,
        prepared.claim,
        undefined,
        "recovery",
      );
    }
    const settlementState = await this.context.input.payments.inspectCashSettlement(
      blocking.action.actionId,
    );
    if (settlementState === "Prepared") {
      if (prepared.persisted.state !== "ProviderPending") {
        throw paymentRecoveryError(
          "Cash collection may have started and requires supervisor recovery.",
        );
      }
      throw workflowError(
        "cash-confirmation-required",
        "Cash was prepared but not confirmed. Verify the cash drawer before confirming receipt.",
      );
    }
    return this.executeRepaymentClaimAction(prepared.persisted, {
      recovery: true,
      allowCashApproval: true,
      knownClaim: prepared.claim,
    });
  }

  private recoverPersistedAction(
    blocking: PersistedInstallmentAction,
  ): Promise<InstallmentDetails> {
    if (blocking.action.kind === "create") {
      return this.context.input.activeCart.runExclusive((cartLease) =>
        this.executePersistedAction(blocking, cartLease),
      );
    }
    return this.executePersistedAction(blocking);
  }

  private async persistLifecycleCandidate(
    kind: PersistedInstallmentLifecycleAction["kind"],
    originalDeviceCode: string,
    command: FrozenInstallmentVoidCommand | FrozenInstallmentPickupCommand,
  ): Promise<PersistedInstallmentLifecycleAction> {
    const candidate = Object.freeze({
      operationGuid: command.operationGuid,
      idempotencyKey: command.idempotencyKey,
      kind,
      installmentGuid: command.installmentGuid,
      storeCode: this.context.terminal.storeCode,
      deviceCode: this.context.terminal.deviceCode,
      originalDeviceCode,
      command,
      intentFingerprint: await sha256Digest(
        this.context.input,
        lifecycleIntentFingerprintMaterial({
          kind,
          originalDeviceCode,
          storeCode: this.context.terminal.storeCode,
          command,
        }),
      ),
    }) satisfies PersistedInstallmentLifecycleAction;
    const result = await this.context.input.actionStore
      .createLifecycleIfNone(candidate)
      .catch((error: unknown) => {
        throw mapParkedInstallmentConflict(error);
      });
    requireScopedLease(this.context.lease, this.context.terminal);
    return validatePersistedLifecycleAction(
      result.action,
      this.context.terminal,
    );
  }

  private async executePersistedLifecycleAction(
    persistedInput: PersistedInstallmentLifecycleAction,
  ): Promise<InstallmentDetails> {
    const persisted = validatePersistedLifecycleAction(
      persistedInput,
      this.context.terminal,
    );
    this.requireCurrentPermission(
      persisted.kind === "void"
        ? INSTALLMENTS_CANCEL_PERMISSION
        : INSTALLMENTS_CONFIRM_PICKUP_PERMISSION,
    );
    let details: InstallmentDetails;
    try {
      details =
        persisted.kind === "void"
          ? await this.context.input.api.void(
              persisted.command as FrozenInstallmentVoidCommand,
            )
          : await this.context.input.api.confirmPickup(
              persisted.command as FrozenInstallmentPickupCommand,
            );
    } catch (error) {
      // 中文注释：只有真实的远程请求失败才映射为网络、授权或服务端错误。
      throw mapRemoteError(error);
    }
    validateLifecycleMutationResult(details, persisted);
    try {
      // 中文注释：服务端已确认提交成功后，本地快照缓存与 lifecycle CAS 是恢复必需步骤。
      // 这两步失败绝不能伪装成普通远程错误，必须标记 payment-recovery-required，
      // 否则 presenter 不会进入 recoveryRequired，操作会永远卡住。
      await this.cacheDetails(details);
      await this.context.input.actionStore.completeLifecycle({
        operationGuid: persisted.operationGuid,
        terminal: this.context.terminal,
      });
    } catch (error) {
      // 服务端已提交、本地收尾失败：改抛的固定错误丢了本地存储的真实原因，这里上报。
      reportSwallowedError({
        area: "installment",
        action: "lifecycle-local-settlement",
        errorCode: "payment-recovery-required",
        error,
        level: "Error",
        context: { operationGuid: persisted.operationGuid },
      });
      throw paymentRecoveryError(
        "Installment lifecycle committed remotely but local settlement failed; recovery is required.",
      );
    }
    if (persisted.kind === "void") {
      // 作废后出一张标着已取消的分期小票；单独的「确认取货」不出票（与 WPF 一致）。
      await this.printInstallmentReceiptAfterAction(details, persisted.operationGuid);
    }
    return details;
  }

  private async persistCandidate(
    candidate: InstallmentActionCandidate,
  ): Promise<PersistedInstallmentAction> {
    if (candidate.voucherIntent) {
      try {
        // 中文注释：券材料必须先按候选 actionId 耐久化；竞争失败只留下孤儿，
        // 绝不能把 losing candidate 的材料重绑到 terminal scope 的 winning action。
        await this.context.input.voucherIntents.stage(candidate.voucherIntent);
      } catch (error) {
        // 券材料无法耐久化会直接挡住本次分期；改抛的固定错误丢了存储层原因，这里上报。
        reportSwallowedError({
          area: "installment",
          action: "stage-voucher-intent",
          error,
          level: "Error",
        });
        throw new Error("Installment voucher intent could not be protected.");
      }
      requireScopedLease(this.context.lease, this.context.terminal);
    }
    const result = await this.context.input.actionStore
      .createIfNone(candidate.persisted)
      .catch((error: unknown) => {
        throw mapParkedInstallmentConflict(error);
      });
    requireScopedLease(this.context.lease, this.context.terminal);
    return validatePersistedAction(result.action, this.context.terminal);
  }

  private async createCreateAction(
    input: InstallmentWorkflowCreateInput,
    cart: CartSnapshot,
  ): Promise<InstallmentActionCandidate> {
    const action = createPaymentAction(
      this.context.input,
      "create",
      runtimeId(this.context.input),
      input.method,
      input.downPaymentCents,
    );
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    const fingerprint = cartFingerprint(cart);
    const command: InstallmentCreateActionCommand = Object.freeze({
      ...identityFromSession(session),
      kind: "create",
      installmentGuid: action.installmentGuid,
      createdAtIso: runtimeIso(this.context.input),
      totalCents: cart.actualAmount.cents,
      downPaymentCents: input.downPaymentCents,
      lines: createLines(
        cart,
        cart.lines.map(() => runtimeId(this.context.input)),
      ),
      customerName: requiredText(input.customerName, "customer name"),
      customerPhone: requiredText(input.customerPhone, "customer phone"),
      note: input.note,
      cartFingerprint: fingerprint,
      draftRevision: input.draftRevision,
      ...paymentCommandMetadata(input),
    });
    return this.createActionCandidate({
      action,
      command,
      intentMaterial: createActionKey(input, fingerprint),
      voucherReference: input.voucherReference,
      voucherReservationToken: input.voucherReservationToken,
      cashierId: session.cashierId,
    });
  }

  private async createRepaymentAction(
    input: InstallmentWorkflowRepaymentInput,
  ): Promise<InstallmentActionCandidate> {
    const installmentGuid = requiredText(
      input.installmentGuid,
      "installment guid",
    );
    const action = createPaymentAction(
      this.context.input,
      "repayment",
      installmentGuid,
      input.method,
      input.amountCents,
    );
    const command: InstallmentRepaymentActionCommand = Object.freeze({
      ...identityFor(this.context.lease, this.context.terminal),
      kind: "repayment",
      installmentGuid,
      ...paymentCommandMetadata(input),
    });
    return this.createActionCandidate({
      action,
      command,
      intentMaterial: repaymentActionKey(input),
      voucherReference: input.voucherReference,
      voucherReservationToken: input.voucherReservationToken,
      cashierId: command.cashierId,
    });
  }

  private async createActionCandidate(input: Readonly<{
    action: InstallmentPaymentAction;
    command: InstallmentActionCommand;
    intentMaterial: string;
    voucherReference: string | null;
    voucherReservationToken: string | null;
    cashierId: string;
  }>): Promise<InstallmentActionCandidate> {
    const voucherIntent = createVoucherIntent({
      action: input.action,
      terminal: this.context.terminal,
      cashierId: input.cashierId,
      voucherReference: input.voucherReference,
      voucherReservationToken: input.voucherReservationToken,
    });
    const voucherMaterialDigest = voucherIntent
      ? await sha256Digest(
          this.context.input,
          voucherIntentDigestMaterial(voucherIntent, input.action),
        )
      : null;
    const intentFingerprint = await sha256Digest(
      this.context.input,
      actionIntentFingerprintMaterial({
        action: input.action,
        intentMaterial: input.intentMaterial,
        terminal: this.context.terminal,
        voucherMaterialDigest,
      }),
    );
    return Object.freeze({
      persisted: persistedCandidate(
        input.action,
        input.command,
        this.context.terminal,
        intentFingerprint,
      ),
      voucherIntent,
    });
  }

  private async createCancelAction(input: Readonly<{
    installmentGuid: string;
    reason: string | null;
    refundMode: InstallmentCancelRefundMode;
  }>, details: InstallmentDetails): Promise<InstallmentActionCandidate> {
    const installmentGuid = requiredText(
      input.installmentGuid,
      "installment guid",
    );
    const action = createPaymentAction(
      this.context.input,
      "cancel-refund",
      installmentGuid,
      null,
      null,
    );
    const command: InstallmentCancelActionCommand = Object.freeze({
      ...identityFor(this.context.lease, this.context.terminal),
      kind: "cancel-refund",
      installmentGuid,
      cancelledAtIso: runtimeIso(this.context.input),
      reason: input.reason,
      idempotencyKey: action.idempotencyKey,
      // 中文注释：指纹始终按原付款方式计算（服务端同口径），与退款方式无关。
      refundPlanFingerprint: await createCancelRefundPlanFingerprint(
        this.context.input,
        details,
      ),
      refundMode: input.refundMode,
    });
    return this.createActionCandidate({
      action,
      command,
      intentMaterial: cancelActionKey(input),
      voucherReference: null,
      voucherReservationToken: null,
      cashierId: command.cashierId,
    });
  }

  private async prepareCashRepaymentClaim(
    persistedInput: PersistedInstallmentAction,
    options: Readonly<{
      capabilities?: InstallmentRepaymentCapabilities;
      recovery: boolean;
    }>,
  ): Promise<Readonly<{
    persisted: PersistedInstallmentAction;
    claim: InstallmentRepaymentClaim;
    binding: Readonly<{ provider: string; providerAttemptId: string }>;
  }>> {
    let persisted = validatePersistedAction(
      persistedInput,
      this.context.terminal,
    );
    const action = persisted.action;
    const kind = collectedKindOf(persisted);
    if (
      action.kind !== "repayment" ||
      kind === null ||
      action.paymentGuid === null ||
      action.amountCents === null
    ) {
      throw paymentRecoveryError("Cash repayment action identity is incomplete.");
    }
    // 中文注释：服务端 claim 的 method 是 cash / card；手动刷卡登记为 card + provider=manual-card。
    const claimMethod = kind === "cash" ? ("cash" as const) : ("card" as const);
    const identity = Object.freeze({
      installmentGuid: action.installmentGuid,
      operationGuid: action.actionId,
    });
    let capabilities = options.capabilities ?? null;
    let binding: Readonly<{ provider: string; providerAttemptId: string }>;
    try {
      binding = await this.context.input.payments.prepareRepaymentClaim(
        action.actionId,
      );
      validateClaimBinding(binding);
    } catch (error) {
      throw paymentRecoveryError(
        error instanceof Error
          ? error.message
          : "Cash repayment provider binding requires recovery.",
      );
    }
    if (binding.provider !== collectedProviderName(kind)) {
      throw workflowError(
        "conflict",
        "Repayment provider binding does not match the prepared collection.",
      );
    }

    let claim: InstallmentRepaymentClaim | null = null;
    if (this.preparedCashClaim && this.preparedCashActionId === action.actionId) {
      claim = this.preparedCashClaim;
    }
    if (!claim && (options.recovery || persisted.state !== "Created")) {
      try {
        claim = await this.context.input.api.getRepaymentClaim(identity);
        validateRepaymentClaim(claim, action);
      } catch (error) {
        if (!repaymentClaimNotFound(error)) throw mapRemoteError(error);
      }
    }

    // 接手别人的续付：claim 为 Prepared / 不存在时不得走下面的 prepare / begin（见 assertTakeoverClaimRegistered）。
    this.assertTakeoverClaimRegistered(persisted, claim);

    const prepareProvider = async () => {
      capabilities ??= await this.getRequiredRepaymentCapabilities();
      if (capabilities.repaymentClaimPrepareProviderV1) {
        const prepared = await this.context.input.api.prepareRepaymentClaimProvider({
            ...identity,
            paymentGuid: action.paymentGuid as string,
            amountCents: action.amountCents as number,
            method: claimMethod,
            idempotencyKey: action.idempotencyKey,
            provider: binding.provider,
            providerAttemptId: binding.providerAttemptId,
          });
        validateRepaymentClaim(prepared, action, binding);
        return prepared;
      }
      const created = claim ??
        (await this.context.input.api.createRepaymentClaim({
          ...identity,
          paymentGuid: action.paymentGuid as string,
          amountCents: action.amountCents as number,
          method: claimMethod,
          idempotencyKey: action.idempotencyKey,
        }));
      if (created.status === "Prepared" || created.status === "Unknown") {
        const begun = await this.context.input.api.beginRepaymentClaimProvider({
            ...identity,
            provider: binding.provider,
            providerAttemptId: binding.providerAttemptId,
          });
        validateRepaymentClaim(begun, action, binding);
        return begun;
      }
      validateRepaymentClaim(created, action, binding);
      return created;
    };

    if (!claim || claim.status === "Prepared" || claim.status === "Unknown") {
      try {
        claim = await prepareProvider();
      } catch (error) {
        throw mapRemoteError(error);
      }
    } else {
      validateRepaymentClaim(claim, action, binding);
    }
    if (!claim || (claim.status !== "ProviderPending" && claim.status !== "Committed")) {
      throw workflowError(
        "conflict",
        "Cash repayment claim is not ready for confirmation.",
      );
    }
    if (claim.status === "ProviderPending" && persisted.state === "Created") {
      persisted = await this.transitionAction(persisted, "ProviderPending");
    }
    return Object.freeze({ persisted, claim, binding });
  }

  /**
   * 首付在建分期单之前就会扣下。刷卡走 POS API 时，断线自然扣不了款；
   * Square 直连打开后断线也能扣到款，分期单却建不了，收银台会一直锁到 POS API 恢复。
   * 所以扣款前先问一次 POS API，没有回应就不扣。续付不用问：刷卡前本来就要向 POS API 占用。
   */
  private async assertDirectDepositCanCommit(
    { action, command }: PersistedInstallmentAction,
  ): Promise<void> {
    if (
      command.kind !== "create" ||
      action.method !== "card" ||
      (command.cardProvider !== undefined && command.cardProvider !== "square") ||
      !this.context.input.squareDirect?.isEnabled()
    ) {
      return;
    }
    try {
      // 不用缓存的能力位，那是进页面时读的，证明不了现在连得上。
      await this.context.input.api.getCapabilities();
    } catch (error) {
      throw mapRemoteError(error);
    }
    requireScopedLease(this.context.lease, this.context.terminal);
  }

  private async executePersistedAction(
    persistedInput: PersistedInstallmentAction,
    cartLease?: ActivePricingCartLease,
    depositCanCommit = false,
  ): Promise<InstallmentDetails> {
    let persisted = validatePersistedAction(
      persistedInput,
      this.context.terminal,
    );
    await this.assertOnlineAndScoped();
    this.requireCurrentPermission(permissionForAction(persisted.action.kind));
    if (persisted.action.method) {
      this.requireTenderPermissions(persisted.action.method);
    }

    if (persisted.action.kind === "repayment") {
      return this.executeRepaymentClaimAction(persisted);
    }
    if (persisted.action.kind === "cancel-refund") {
      return this.executeCancelClaimAction(persisted);
    }
    // 上次记下了首付、还没开始扣款就中断：现在接着扣，同样要先确认。
    if (persisted.state === "Created" && !depositCanCommit) {
      await this.assertDirectDepositCanCommit(persisted);
    }

    let result: Awaited<
      ReturnType<InstallmentMutationPaymentPort["beginOrRecover"]>
    >;
    try {
      if (persisted.state === "Created") {
        persisted = await this.transitionAction(
          persisted,
          "ProviderPending",
        );
        result = await this.context.input.payments.beginOrRecover(
          persisted.action.actionId,
        );
      } else {
        result = await this.context.input.payments.recoverBlocking(
          persisted.action.actionId,
        );
      }
    } catch (error) {
      // 支付通道请求失败统一改成「须恢复」；通道 / 网络的原始异常只能从这里留痕。
      reportSwallowedError({
        area: "installment",
        action: "provider-request",
        errorCode: "payment-recovery-required",
        error,
        level: "Error",
        context: { actionState: persisted.state },
      });
      throw paymentRecoveryError(
        "Payment provider request must be recovered before another action.",
      );
    }

    requireScopedLease(this.context.lease, this.context.terminal);
    if (result.kind === "unknown") {
      if (persisted.state === "ProviderPending") {
        persisted = await this.transitionAction(persisted, "Unknown");
      }
      throw paymentRecoveryError("Installment payment outcome is unknown.");
    }

    if (result.kind === "declined") {
      if (persisted.state !== "ProviderPending" && persisted.state !== "Unknown") {
        throw paymentRecoveryError(
          "Provider declined an action already recorded as approved.",
        );
      }
      try {
        await this.context.input.actionStore.decline({
          actionId: persisted.action.actionId,
          expectedState: persisted.state,
          terminal: this.context.terminal,
        });
        await this.acknowledgeCompletedAction(persisted.action.actionId);
      } catch (error) {
        reportSwallowedError({
          area: "installment",
          action: "release-declined-payment",
          errorCode: "payment-recovery-required",
          error,
          level: "Error",
        });
        throw paymentRecoveryError(
          "Declined payment could not be released from durable recovery.",
        );
      }
      throw workflowError("authorization-declined", "Payment was declined.");
    }

    let payment: InstallmentPaymentCommand | null = null;
    let refunds: readonly InstallmentRefundCommand[] | null = null;
    if (
      (persisted.action.kind === "create" ||
        persisted.action.kind === "repayment") &&
      "payment" in result
    ) {
      payment = validateApprovedPayment(persisted.action, result.payment);
    } else if (
      persisted.action.kind === "cancel-refund" &&
      "refunds" in result
    ) {
      refunds = validateApprovedRefunds(
        persisted.action,
        result.refunds,
        persisted.command.kind === "cancel-refund"
          ? persistedCancelRefundMode(persisted.command)
          : "original-route",
      );
    } else {
      throw paymentRecoveryError(
        "Payment adapter returned an action of the wrong kind.",
      );
    }

    if (persisted.state === "ProviderPending" || persisted.state === "Unknown") {
      persisted = await this.transitionAction(persisted, "Approved");
    }
    if (persisted.state === "Approved") {
      persisted = await this.transitionAction(persisted, "BackendPending");
    }

    try {
      await this.assertOnlineAndScoped();
      this.requireCurrentPermission(permissionForAction(persisted.action.kind));
      const details = await this.submitFrozenAction(
        persisted,
        payment,
        refunds,
      );
      validatePaymentMutationResult(
        details,
        persisted,
        payment,
        refunds,
      );
      await this.cacheDetails(details);

      if (
        cartLease &&
        persisted.command.kind === "create" &&
        isFrozenCreateCartCurrent(cartLease.read(), persisted.command)
      ) {
        // 中文注释：只清除与冻结 action 完全相同的购物车；恢复期间的新购物车绝不受影响。
        cartLease.clearAfterCommittedOrder(persisted.action.installmentGuid);
      }
      await this.context.input.actionStore.complete({
        actionId: persisted.action.actionId,
        expectedState: "BackendPending",
        terminal: this.context.terminal,
      });
      await this.acknowledgeCompletedAction(persisted.action.actionId);
      requireScopedLease(this.context.lease, this.context.terminal);
      await this.printInstallmentReceiptAfterAction(details, persisted.action.actionId);
      return details;
    } catch (error) {
      if (
        error instanceof InstallmentWorkflowError &&
        error.code === "payment-recovery-required"
      ) {
        throw error;
      }
      throw paymentRecoveryError(
        error instanceof Error
          ? error.message
          : "Approved installment action requires backend recovery.",
      );
    }
  }

  private async executeRepaymentClaimAction(
    persistedInput: PersistedInstallmentAction,
    options: Readonly<{
      recovery?: boolean;
      allowCashApproval?: boolean;
      explicitCashConfirmation?: boolean;
      singleCommit?: boolean;
      knownClaim?: InstallmentRepaymentClaim;
      knownApprovedPayment?: InstallmentPaymentCommand;
      metricPath?: InstallmentPerformanceEvent["path"];
      /** 取消刷卡续付：用通道“取消”代替“恢复查询”；只有通道证明未扣款才会结案。 */
      cancelProvider?: boolean;
    }> = {},
  ): Promise<InstallmentDetails> {
    let persisted = persistedInput;
    const action = persisted.action;
    if (
      action.kind !== "repayment" ||
      action.paymentGuid === null ||
      action.method === null ||
      action.amountCents === null
    ) {
      throw paymentRecoveryError("Repayment action identity is incomplete.");
    }
    // 中文注释：现金批准默认关闭。只有 confirm/recovery 已先证明 settlement
    // 为 Approved，或传入同 operation 的 knownApprovedPayment，才显式放行。
    if (collectedKindOf(persisted) !== null && options.allowCashApproval !== true) {
      throw workflowError(
        "cash-confirmation-required",
        "Cash must be explicitly confirmed before approval.",
      );
    }
    const identity = Object.freeze({
      installmentGuid: action.installmentGuid,
      operationGuid: action.actionId,
    });

    const loadedClaim =
      options.knownClaim ??
      (this.isTakeover(persisted)
        ? await this.loadExistingClaimForTakeover(identity, action)
        : await this.loadOrCreateRepaymentClaim(persisted, identity));
    // 守卫必须在 begin / finalizeCreatedClaimFailure 之前：Prepared claim 只能由创建者开始。
    this.assertTakeoverClaimRegistered(persisted, loadedClaim);
    if (loadedClaim === null) {
      // 仅防御：非接手路径 loadOrCreate 总会返回 claim。
      throw workflowError("conflict", "Repayment claim is unavailable.");
    }
    let claim: InstallmentRepaymentClaim = loadedClaim;
    const metricPath =
      options.metricPath ??
      (options.recovery
        ? "recovery"
        : this.preparedCashPath ?? "legacy-create-begin");

    if (claim.status === "Committed") {
      return this.finishCommittedRepayment(
        persisted,
        claim,
        undefined,
        metricPath,
      );
    }
    if (claim.status === "Released" || claim.status === "Declined") {
      await this.releaseUnapprovedRepayment(persisted);
      // 中文注释：取消流程里服务端已是 Declined = 另一边已证明未扣款，本机收尾后按“已取消”返回。
      if (options.cancelProvider === true && claim.status === "Declined") {
        throw new CardRepaymentCancelledSignal();
      }
      throw workflowError(
        claim.status === "Declined" ? "authorization-declined" : "conflict",
        `Repayment claim is ${claim.status.toLowerCase()}.`,
      );
    }

    let binding: Readonly<{ provider: string; providerAttemptId: string }>;
    try {
      binding = await this.context.input.payments.prepareRepaymentClaim(
        action.actionId,
      );
      validateClaimBinding(binding);
    } catch (error) {
      if (claim.status === "Prepared" && persisted.state === "Created") {
        try {
          const released = await this.context.input.api.resolveRepaymentClaim({
            ...identity,
            outcome: "Released",
          });
          validateRepaymentClaim(released, action);
          if (released.status === "Released") {
            await this.releaseUnapprovedRepayment(persisted);
          }
        } catch (releaseError) {
          // 释放失败时保留本地阻塞 action，避免不确定的 claim 被其他操作越过。
          reportSwallowedError({
            area: "installment",
            action: "release-prepared-repayment-claim",
            error: releaseError,
          });
        }
      }
      throw paymentRecoveryError(
        error instanceof Error
          ? error.message
          : "Repayment provider binding requires recovery.",
      );
    }

    if (claim.provider !== null || claim.providerAttemptId !== null) {
      if (
        claim.provider !== binding.provider ||
        claim.providerAttemptId !== binding.providerAttemptId
      ) {
        if (persisted.state === "Created") {
          await this.finalizeCreatedClaimFailure(
            persisted,
            "ClaimMismatch",
          );
          throw workflowError(
            "claim-review-required",
            "Repayment claim provider binding mismatch requires review.",
          );
        }
        throw workflowError(
          "conflict",
          "Repayment claim provider binding does not match this device.",
        );
      }
    }

    try {
      if (claim.status === "Prepared" || claim.status === "Unknown") {
        claim = await this.context.input.api.beginRepaymentClaimProvider({
          ...identity,
          ...binding,
        });
        validateRepaymentClaim(claim, action, binding);
      }
      if (claim.status !== "ProviderPending") {
        throw workflowError(
          "conflict",
          "Repayment claim is not ready for provider recovery.",
        );
      }
    } catch (error) {
      const deterministic =
        repaymentClaimDeterministicFailure(error) ??
        (repaymentClaimLocalMismatch(error) ? "ClaimMismatch" : null);
      if (deterministic && persisted.state === "Created") {
        await this.finalizeCreatedClaimFailure(persisted, deterministic);
        throw deterministicClaimWorkflowError(
          deterministic,
          "Repayment claim binding mismatch requires review.",
        );
      }
      throw mapRemoteError(error);
    }

    const authorize = persisted.state === "Created";
    if (persisted.state === "Created") {
      persisted = await this.transitionAction(persisted, "ProviderPending");
    }

    let result: Awaited<
      ReturnType<InstallmentMutationPaymentPort["beginOrRecover"]>
    >;
    const cashDurableStartedAt = monotonicNowMilliseconds(this.context.input);
    try {
      result = options.knownApprovedPayment
        ? Object.freeze({
            kind: "approved" as const,
            payment: options.knownApprovedPayment,
          })
        : options.explicitCashConfirmation
          ? await this.context.input.payments.confirmCashRepayment(action.actionId)
          : options.cancelProvider
            ? await this.cancelCardAtProvider(action.actionId)
            : options.recovery
            ? await this.context.input.payments.recoverBlocking(action.actionId)
            : authorize
              ? await this.context.input.payments.beginOrRecover(action.actionId)
              : await this.context.input.payments.recoverBlocking(action.actionId);
    } catch (error) {
      // 刷卡 / 现金通道失败被改成「须恢复」，原始通道异常只能从这里留痕。
      reportSwallowedError({
        area: "installment",
        action: "repayment-provider-request",
        errorCode: "payment-recovery-required",
        error,
        level: "Error",
        context: { operationGuid: identity.operationGuid },
      });
      await this.markRepaymentUnknown(
        persisted,
        identity,
        action,
        binding,
      );
      throw paymentRecoveryError(
        "Payment provider request must be recovered before another action.",
      );
    }
    requireScopedLease(this.context.lease, this.context.terminal);
    if (action.method === "cash" && options.explicitCashConfirmation) {
      recordInstallmentMetric(this.context.input, {
        name: "cash-durable",
        elapsedMs: elapsedMilliseconds(
          this.context.input,
          cashDurableStartedAt,
        ),
        operationHash: operationHashFor(persisted),
        path: this.preparedCashPath ?? "recovery",
        outcome: "success",
      });
    }

    if (result.kind === "unknown") {
      await this.markRepaymentUnknown(persisted, identity, action, binding);
      throw paymentRecoveryError("Installment payment outcome is unknown.");
    }

    if (result.kind === "declined") {
      try {
        const declined = await this.context.input.api.resolveRepaymentClaim({
          ...identity,
          outcome: "Declined",
        });
        validateRepaymentClaim(declined, action, binding);
        if (declined.status !== "Declined") {
          throw paymentRecoveryError("Repayment claim decline was not recorded.");
        }
        await this.context.input.actionStore.decline({
          actionId: action.actionId,
          expectedState:
            persisted.state === "Unknown" ? "Unknown" : "ProviderPending",
          terminal: this.context.terminal,
        });
        await this.acknowledgeCompletedAction(action.actionId);
      } catch (error) {
        throw paymentRecoveryError(
          error instanceof Error
            ? error.message
            : "Declined repayment requires recovery.",
        );
      }
      // 中文注释：占用与本机 action 都已释放；取消流程用专用信号告诉调用方“已取消”，
      // 避免把“权限被撤销 / 终端变更”这类同名 authorization-declined 误当成取消成功。
      if (options.cancelProvider === true) {
        throw new CardRepaymentCancelledSignal();
      }
      throw workflowError("authorization-declined", "Payment was declined.");
    }

    if (!("payment" in result)) {
      throw paymentRecoveryError(
        "Payment adapter returned an action of the wrong kind.",
      );
    }
    const payment = validateApprovedPayment(action, result.payment);
    if (persisted.state === "ProviderPending" || persisted.state === "Unknown") {
      persisted = await this.transitionAction(persisted, "Approved");
    }
    if (persisted.state === "Approved") {
      persisted = await this.transitionAction(persisted, "BackendPending");
    }
    const commitStartedAt = monotonicNowMilliseconds(this.context.input);
    try {
      claim = await this.commitRepaymentClaimWithRecovery(
        persisted,
        payment,
        binding,
        options.singleCommit !== true,
      );
      recordInstallmentMetric(this.context.input, {
        name: "commit",
        elapsedMs: elapsedMilliseconds(this.context.input, commitStartedAt),
        operationHash: operationHashFor(persisted),
        path: metricPath,
        outcome: "success",
      });
    } catch (error) {
      recordInstallmentMetric(this.context.input, {
        name: "commit",
        elapsedMs: elapsedMilliseconds(this.context.input, commitStartedAt),
        operationHash: operationHashFor(persisted),
        path: metricPath,
        outcome: "recovery",
      });
      throw error;
    }
    return this.finishCommittedRepayment(
      persisted,
      claim,
      payment,
      metricPath,
    );
  }

  /**
   * 查看 / 确认 / 取消「已准备的续付」的执行人校验。
   * - 原收银员本人：行为不变，返回 null；
   * - 换班后的另一位收银员（同一台机器，blocking 查询本就是整台范围）：持有「添加续付」权限才可接手，
   *   没有权限抛 authorization-declined。接手时返回原发起人姓名供页面提示，并写一条 installment.takeover 中心日志。
   * 注意：接手后提交给服务端的 claim / 付款记录仍使用冻结在 persisted.command 里的原收银员身份
   * （本类所有校验与服务端回包比对都取 persisted.command.cashierId），实际操作人只进审计 / 中心日志。
   * 服务端契约的真实边界（InstallmentRepaymentClaimService）：claim 已登记通道（ProviderPending / Unknown /
   * Committed）后，同店同设备的别的收银员才能做恢复重放，付款记录记 claim 创建者；但 claim 仍是 **Prepared**
   * （尚未登记通道）时，begin / prepare-provider 只允许创建者，别人会收到 409 CLAIM_MISMATCH。
   * 所以 Prepared claim 不能被别人完成，由 assertTakeoverClaimRegistered 在调用服务端之前拒绝（见该方法）。
   */
  private requireRepaymentHandler(
    persisted: PersistedInstallmentAction,
    stage: string,
  ): string | null {
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    if (persisted.command.cashierId === session.cashierId) return null;
    requirePermission(session, INSTALLMENTS_ADD_REPAYMENT_PERMISSION);
    reportTakeover(this.context.input.reportTakeover, {
      domain: "installment",
      stage,
      actionId: persisted.action.actionId,
      takeoverCashierId: session.cashierId,
      initiatorCashierId: persisted.command.cashierId,
    });
    return persisted.command.cashierName;
  }

  /** 当前收银员是否在接手别人（冻结命令里的原收银员）留下的续付。 */
  private isTakeover(persisted: PersistedInstallmentAction): boolean {
    const session = requireScopedLease(
      this.context.lease,
      this.context.terminal,
    );
    return persisted.command.cashierId !== session.cashierId;
  }

  /**
   * 接手路径守卫：只有 claim 已登记通道（ProviderPending / Unknown / Committed / 已结案）才允许别人继续。
   * claim 仍是 Prepared，或服务端还没有 claim（接手人去创建会让 claim 归接手人，与冻结的原收银员对不上），
   * 一律在调用服务端之前抛清晰的冲突错误，**不 begin、不 finalize**：若放任到 begin，服务端 409
   * CLAIM_MISMATCH 会被当成确定性失败，把原收银员准备好的续付在本地收尾为失败（现金可能已进钱箱）。
   * 释放别人准备的续付只能走取消 / 释放路径（持 INSTALLMENTS_CANCEL_PERMISSION）。
   */
  private assertTakeoverClaimRegistered(
    persisted: PersistedInstallmentAction,
    claim: InstallmentRepaymentClaim | null,
  ): void {
    if (!this.isTakeover(persisted)) return;
    if (claim === null || claim.status === "Prepared") {
      throw workflowError(
        "conflict",
        `This repayment was prepared by ${persisted.command.cashierName}; only that cashier can complete it. ` +
          "Ask them to sign in, or have someone with cancel permission release it and collect again.",
      );
    }
  }

  /** 接手路径只读取已有 claim，绝不创建（创建会让 claim 归接手人）；不存在返回 null。 */
  private async loadExistingClaimForTakeover(
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
    action: PersistedInstallmentAction["action"],
  ): Promise<InstallmentRepaymentClaim | null> {
    try {
      const claim = await this.context.input.api.getRepaymentClaim(identity);
      validateRepaymentClaim(claim, action);
      return claim;
    } catch (error) {
      if (repaymentClaimNotFound(error)) return null;
      throw mapRemoteError(error);
    }
  }

  private async loadOrCreateRepaymentClaim(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
  ): Promise<InstallmentRepaymentClaim> {
    const action = persisted.action;
    const validate = (claim: InstallmentRepaymentClaim) => {
      requireScopedLease(this.context.lease, this.context.terminal);
      validateRepaymentClaim(claim, action);
      return claim;
    };
    if (persisted.state !== "Created") {
      try {
        return validate(
          await this.context.input.api.getRepaymentClaim(identity),
        );
      } catch (error) {
        throw mapRemoteError(error);
      }
    }

    try {
      // Created 可能来自上次 create 回包丢失；先 GET 同 operation，404 才创建。
      return validate(
        await this.context.input.api.getRepaymentClaim(identity),
      );
    } catch (error) {
      if (
        repaymentClaimLocalMismatch(error) ||
        repaymentClaimDeterministicFailure(error) === "ClaimMismatch"
      ) {
        await this.finalizeCreatedClaimFailure(
          persisted,
          "ClaimMismatch",
        );
        throw workflowError(
          "claim-review-required",
          "Repayment claim mismatch requires review.",
        );
      }
      if (!repaymentClaimNotFound(error)) throw mapRemoteError(error);
    }

    if (
      action.paymentGuid === null ||
      action.method === null ||
      action.amountCents === null
    ) {
      throw paymentRecoveryError("Repayment action identity is incomplete.");
    }
    try {
      return validate(
        await this.context.input.api.createRepaymentClaim({
          ...identity,
          paymentGuid: action.paymentGuid,
          amountCents: action.amountCents,
          method: action.method,
          idempotencyKey: action.idempotencyKey,
        }),
      );
    } catch (error) {
      const deterministic =
        repaymentClaimDeterministicFailure(error) ??
        (repaymentClaimLocalMismatch(error) ? "ClaimMismatch" : null);
      if (deterministic) {
        await this.finalizeCreatedClaimFailure(persisted, deterministic);
        throw deterministicClaimWorkflowError(
          deterministic,
          "Repayment claim mismatch requires review.",
        );
      }
      if (repaymentClaimCreateAmbiguous(error)) {
        try {
          return validate(
            await this.context.input.api.getRepaymentClaim(identity),
          );
        } catch (recoveryError) {
          if (repaymentClaimLocalMismatch(recoveryError)) {
            await this.finalizeCreatedClaimFailure(
              persisted,
              "ClaimMismatch",
            );
            throw workflowError(
              "claim-review-required",
              "Repayment claim mismatch requires review.",
            );
          }
          // GET 也未确认 claim；保留 Created，下一轮仍以同 operation GET/create。
        }
      }
      throw mapRemoteError(error);
    }
  }

  private async finalizeCreatedClaimFailure(
    persisted: PersistedInstallmentAction,
    reason:
      | "ClaimBusy"
      | "ClaimMismatch"
      | "ClaimReleased"
      | "PaymentMethodUnsupported",
  ): Promise<void> {
    const finalize = this.context.input.actionStore.finalizeCreatedFailure;
    if (!finalize) {
      throw paymentRecoveryError(
        "Created repayment failure cannot be durably finalized.",
      );
    }
    await finalize.call(this.context.input.actionStore, {
      actionId: persisted.action.actionId,
      reason,
      terminal: this.context.terminal,
    });
    requireScopedLease(this.context.lease, this.context.terminal);
  }

  private async markRepaymentUnknown(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
    action: InstallmentPaymentAction,
    binding: Readonly<{ provider: string; providerAttemptId: string }>,
  ): Promise<void> {
    if (persisted.state === "ProviderPending") {
      await this.transitionAction(persisted, "Unknown");
    } else if (persisted.state !== "Unknown") {
      throw paymentRecoveryError(
        "Provider uncertainty cannot be recorded from the current state.",
      );
    }
    try {
      const unknown = await this.context.input.api.resolveRepaymentClaim({
        ...identity,
        outcome: "Unknown",
      });
      validateRepaymentClaim(unknown, action, binding);
    } catch (error) {
      // 本地 Unknown 已先耐久化；远端失败留待同一 action 的下一轮恢复。
      reportSwallowedError({
        area: "installment",
        action: "mark-repayment-claim-unknown",
        error,
        context: { operationGuid: identity.operationGuid },
      });
    }
  }

  private async commitRepaymentClaimWithRecovery(
    persisted: PersistedInstallmentAction,
    payment: InstallmentPaymentCommand,
    binding: Readonly<{ provider: string; providerAttemptId: string }>,
    recovery: boolean,
  ): Promise<InstallmentRepaymentClaim> {
    // 中文注释：现金还款把本机存下的实收和算出的找零随提交带给服务端，只用于分期小票；
    // 恢复重发用的是同一条已落盘的动作，所以带上去的值不变。
    const settled = withCashSettlement(
      payment,
      persisted.command.kind === "repayment"
        ? persisted.command.cashTenderedCents
        : undefined,
    );
    const command = Object.freeze({
      installmentGuid: persisted.action.installmentGuid,
      operationGuid: persisted.action.actionId,
      reference: payment.reference,
      reservationToken: payment.reservationToken,
      cardTransactions: payment.cardTransactions,
      ...(settled.cashChangeCents === undefined
        ? {}
        : {
            cashTenderedCents: settled.cashTenderedCents,
            cashChangeCents: settled.cashChangeCents,
          }),
    });
    const validate = (claim: InstallmentRepaymentClaim) => {
      validateRepaymentClaim(claim, persisted.action, binding);
      return claim;
    };
    try {
      return validate(
        await this.context.input.api.commitRepaymentClaim(command),
      );
    } catch (firstError) {
      if (!recovery) {
        throw paymentRecoveryError(
          firstError instanceof Error
            ? firstError.message
            : "Repayment claim commit requires recovery.",
        );
      }
      let observed: InstallmentRepaymentClaim;
      try {
        observed = validate(
          await this.context.input.api.getRepaymentClaim({
            installmentGuid: command.installmentGuid,
            operationGuid: command.operationGuid,
          }),
        );
      } catch (observeError) {
        // 抛出的恢复错误只带首次提交的消息；回查失败的原因在这里单独上报。
        reportSwallowedError({
          area: "installment",
          action: "repayment-claim-commit-observe",
          errorCode: "payment-recovery-required",
          error: observeError,
          level: "Error",
          context: { operationGuid: command.operationGuid },
        });
        throw paymentRecoveryError(
          firstError instanceof Error
            ? firstError.message
            : "Repayment claim commit requires recovery.",
        );
      }
      if (observed.status === "Committed") return observed;
      if (observed.status !== "ProviderPending") {
        throw paymentRecoveryError(
          `Repayment claim commit requires recovery from ${observed.status}.`,
        );
      }
      try {
        return validate(
          await this.context.input.api.commitRepaymentClaim(command),
        );
      } catch (error) {
        throw paymentRecoveryError(
          error instanceof Error
            ? error.message
            : "Repayment claim commit requires recovery.",
        );
      }
    }
  }

  private async finishCommittedRepayment(
    persistedInput: PersistedInstallmentAction,
    claim: InstallmentRepaymentClaim,
    approvedPayment?: InstallmentPaymentCommand,
    metricPath: InstallmentPerformanceEvent["path"] = "recovery",
  ): Promise<InstallmentDetails> {
    if (claim.status !== "Committed" || !claim.commit) {
      throw paymentRecoveryError(
        "Committed repayment claim is missing its server result.",
      );
    }
    let persisted = persistedInput;
    const action = persisted.action;
    const payment =
      approvedPayment ??
      Object.freeze({
        paymentGuid: claim.paymentGuid,
        method: claim.method,
        amountCents: claim.amountCents,
        reference: null,
        reservationToken: null,
        cardTransactions: Object.freeze([]),
        idempotencyKey: claim.idempotencyKey,
      });
    validatePaymentMutationResult(claim.commit.details, persisted, payment, null);
    if (persisted.state === "Created") {
      persisted = await this.transitionAction(persisted, "ProviderPending");
    }
    if (persisted.state === "ProviderPending" || persisted.state === "Unknown") {
      persisted = await this.transitionAction(persisted, "Approved");
    }
    if (persisted.state === "Approved") {
      persisted = await this.transitionAction(persisted, "BackendPending");
    }
    if (persisted.state !== "BackendPending") {
      throw paymentRecoveryError("Committed repayment action state is invalid.");
    }
    const localFinalizeStartedAt = monotonicNowMilliseconds(this.context.input);
    const atomicFinalize =
      this.context.input.actionStore.completeCommittedRepaymentWithSnapshot;
    if (
      action.method === "cash" &&
      atomicFinalize &&
      this.context.input.snapshotRepository
    ) {
      // 中文注释：生产路径必须把 snapshot 与 action completion 交给波1同一事务；
      // 不得先 cacheDetails 再单独 complete，否则崩溃会留下半完成事实。
      await atomicFinalize.call(
        this.context.input.actionStore,
        {
          actionId: action.actionId,
          expectedState: "BackendPending",
          terminal: this.context.terminal,
          snapshot: toSnapshot(claim.commit.details),
        },
        this.context.input.snapshotRepository,
      );
    } else {
      await this.cacheDetails(claim.commit.details);
      await this.context.input.actionStore.complete({
        actionId: action.actionId,
        expectedState: "BackendPending",
        terminal: this.context.terminal,
      });
    }
    recordInstallmentMetric(this.context.input, {
      name: "local-finalize",
      elapsedMs: elapsedMilliseconds(this.context.input, localFinalizeStartedAt),
      operationHash: operationHashFor(persisted),
      path: metricPath,
      outcome: "success",
    });
    requireScopedLease(this.context.lease, this.context.terminal);
    await this.acknowledgeCompletedAction(action.actionId);
    await this.printInstallmentReceiptAfterAction(claim.commit.details, action.actionId);
    return claim.commit.details;
  }

  private async releaseUnapprovedRepayment(
    persistedInput: PersistedInstallmentAction,
  ): Promise<void> {
    let persisted = persistedInput;
    if (persisted.state === "Created") {
      await this.finalizeCreatedClaimFailure(persisted, "ClaimReleased");
      return;
    }
    if (persisted.state !== "ProviderPending" && persisted.state !== "Unknown") {
      throw paymentRecoveryError("Approved repayment cannot be released.");
    }
    await this.context.input.actionStore.decline({
      actionId: persisted.action.actionId,
      expectedState: persisted.state,
      terminal: this.context.terminal,
    });
  }

  private async executeCancelClaimAction(
    persistedInput: PersistedInstallmentAction,
  ): Promise<InstallmentDetails> {
    let persisted = persistedInput;
    const action = persisted.action;
    if (action.kind !== "cancel-refund" || persisted.command.kind !== "cancel-refund") {
      throw paymentRecoveryError("Cancel action identity is incomplete.");
    }
    const cancelCommand = persisted.command;
    const identity = Object.freeze({
      installmentGuid: action.installmentGuid,
      operationGuid: action.actionId,
    });
    let claim = await this.loadOrCreateCancelClaim(persisted, identity);
    if (claim.status === "Committed") {
      return this.finishCommittedCancel(persisted, claim, null);
    }
    if (claim.status === "Released" || claim.status === "Declined") {
      await this.releaseUnapprovedRepayment(persisted);
      throw workflowError("conflict", `Cancel claim is ${claim.status.toLowerCase()}.`);
    }
    try {
      if (claim.status === "Prepared" || claim.status === "Unknown") {
        claim = await this.context.input.api.beginCancelClaimRefund(identity);
        validateCancelClaim(claim, action, cancelCommand);
      }
      if (claim.status !== "RefundPending") {
        throw workflowError("conflict", "Cancel claim is not ready for refund recovery.");
      }
    } catch (error) {
      if (cancelClaimDeterministicFailure(error) && persisted.state === "Created") {
        await this.finalizeCreatedClaimFailure(
          persisted,
          cancelRefundMethodUnsupported(error)
            ? "PaymentMethodUnsupported"
            : "ClaimBusy",
        );
      }
      throw mapRemoteError(error);
    }

    const authorize = persisted.state === "Created";
    if (authorize) persisted = await this.transitionAction(persisted, "ProviderPending");
    let result: Awaited<ReturnType<InstallmentMutationPaymentPort["beginOrRecover"]>>;
    try {
      result = authorize
        ? await this.context.input.payments.beginOrRecover(action.actionId)
        : await this.context.input.payments.recoverBlocking(action.actionId);
    } catch (error) {
      if (isProviderUntouchedFailure(error)) {
        // 中文注释：建退款计划（取原付款凭据并校验）就确定性失败，provider 一次都没被调用、
        // 计划也没落库，退款确定没发生。若仍按 Unknown 处理，中央 claim 已是 RefundPending，
        // 两边都卡死（Unknown 只能由发起机恢复且不会超时，还会让整台设备卖不了货）。
        // 这里干净地结案：释放中央占用 + 本地 action 置 Declined，让原开单设备还能正常取消。
        await this.declineCancelClaim(persisted, identity, cancelCommand);
        throw workflowError(
          "refund-unavailable",
          "Original payment provenance is unavailable on this device; nothing was refunded.",
        );
      }
      await this.markCancelUnknown(persisted, identity);
      throw paymentRecoveryError("Refund provider request must be recovered before another action.");
    }
    if (result.kind === "unknown") {
      await this.markCancelUnknown(persisted, identity);
      throw paymentRecoveryError("Installment refund outcome is unknown.");
    }
    if (result.kind === "declined") {
      if (result.allRefundsDeclined !== true) {
        await this.markCancelUnknown(persisted, identity);
        throw paymentRecoveryError(
          "Refund decline does not prove that no earlier refund was approved.",
        );
      }
      await this.declineCancelClaim(persisted, identity, cancelCommand);
      throw workflowError("authorization-declined", "Refund was declined.");
    }
    if (!("refunds" in result)) throw paymentRecoveryError("Payment adapter returned an action of the wrong kind.");
    const refunds = validateApprovedRefunds(
      action,
      result.refunds,
      persistedCancelRefundMode(cancelCommand),
    );
    claim = await this.commitCancelClaimWithRecovery(persisted, refunds);
    return this.finishCommittedCancel(persisted, claim, refunds);
  }

  private async loadOrCreateCancelClaim(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
  ): Promise<InstallmentCancelClaim> {
    const command = persisted.command;
    if (command.kind !== "cancel-refund") throw paymentRecoveryError("Cancel command is invalid.");
    const refundPlanFingerprint = command.refundPlanFingerprint;
    if (!refundPlanFingerprint) {
      throw paymentRecoveryError("Cancel action predates the required central claim plan.");
    }
    const validate = (claim: InstallmentCancelClaim) => {
      validateCancelClaim(claim, persisted.action, command);
      return claim;
    };
    const validateOrReleaseMode = async (claim: InstallmentCancelClaim) => {
      if (claim.refundMode !== persistedCancelRefundMode(command)) {
        await this.rejectCancelClaimRefundMode(persisted, identity, claim);
      }
      return validate(claim);
    };
    try {
      return await validateOrReleaseMode(
        await this.context.input.api.getCancelClaim(identity),
      );
    } catch (error) {
      if (
        error instanceof InstallmentWorkflowError &&
        error.code === "refund-mode-unsupported"
      ) {
        throw error;
      }
      if (!repaymentClaimNotFound(error)) {
        if (cancelClaimDeterministicFailure(error) && persisted.state === "Created") {
          await this.finalizeCreatedClaimFailure(persisted, "ClaimBusy");
        }
        throw mapRemoteError(error);
      }
    }
    if (persisted.state !== "Created") {
      throw paymentRecoveryError(
        "Cancel claim is missing during provider recovery; creating a new claim is unsafe.",
      );
    }
    let created: InstallmentCancelClaim;
    try {
      created = await this.context.input.api.createCancelClaim({
        ...identity,
        idempotencyKey: persisted.action.idempotencyKey,
        reason: command.reason,
        refundPlanFingerprint,
        refundMode: persistedCancelRefundMode(command),
      });
    } catch (error) {
      if (cancelClaimDeterministicFailure(error) && persisted.state === "Created") {
        await this.finalizeCreatedClaimFailure(
          persisted,
          cancelRefundMethodUnsupported(error)
            ? "PaymentMethodUnsupported"
            : "ClaimBusy",
        );
      }
      throw mapRemoteError(error);
    }
    return validateOrReleaseMode(created);
  }

  /**
   * 回包 claim 的退款方式与本地冻结选择不一致（典型：旧服务端丢弃 refundMode 而按原路退建 claim）。
   * 此时尚未 begin-refund、未签发任何退款券：仅在本地 action 仍为 Created 时释放远端 Prepared claim
   * 并终结本地 action，随后失败关闭；其它状态说明退款可能已开始，必须保持阻塞等待人工恢复。
   */
  private async rejectCancelClaimRefundMode(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
    claim: InstallmentCancelClaim,
  ): Promise<never> {
    if (
      persisted.state !== "Created" ||
      (claim.status !== "Prepared" &&
        claim.status !== "Released" &&
        claim.status !== "Declined")
    ) {
      throw paymentRecoveryError(
        "Cancel claim refund mode does not match the durable action.",
      );
    }
    if (claim.status === "Prepared") {
      try {
        await this.context.input.api.resolveCancelClaim({
          ...identity,
          outcome: "Released",
        });
      } catch (error) {
        // 远端 Prepared claim 会按 TTL 过期；本地未调用任何退款 provider，可安全终结。
        reportSwallowedError({
          area: "installment",
          action: "release-prepared-cancel-claim",
          error,
        });
      }
    }
    await this.finalizeCreatedClaimFailure(persisted, "ClaimMismatch");
    throw workflowError(
      "refund-mode-unsupported",
      "The server did not accept the selected cancellation refund mode.",
    );
  }

  /**
   * 退款确定没有发生（全部被拒，或根本没碰过 provider）时的结案：
   * 先在中央把 claim 置 Declined，再把本地 action 置 Declined 并确认完成。
   * 任一步失败都转成可恢复错误，由后续恢复继续，绝不吞掉。
   */
  private async declineCancelClaim(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
    cancelCommand: InstallmentCancelActionCommand,
  ): Promise<void> {
    const action = persisted.action;
    try {
      const declined = await this.context.input.api.resolveCancelClaim({ ...identity, outcome: "Declined" });
      validateCancelClaim(declined, action, cancelCommand);
      if (declined.status !== "Declined") throw paymentRecoveryError("Cancel claim decline was not recorded.");
      await this.context.input.actionStore.decline({
        actionId: action.actionId,
        expectedState: persisted.state === "Unknown" ? "Unknown" : "ProviderPending",
        terminal: this.context.terminal,
      });
      await this.acknowledgeCompletedAction(action.actionId);
    } catch (error) {
      throw paymentRecoveryError(error instanceof Error ? error.message : "Declined refund requires recovery.");
    }
  }

  private async markCancelUnknown(
    persisted: PersistedInstallmentAction,
    identity: Readonly<{ installmentGuid: string; operationGuid: string }>,
  ): Promise<void> {
    if (persisted.state === "ProviderPending") {
      persisted = await this.transitionAction(persisted, "Unknown");
    }
    try {
      await this.context.input.api.resolveCancelClaim({ ...identity, outcome: "Unknown" });
    } catch (error) {
      // 本地 Unknown 已先耐久化，远端锁由同一发起机恢复时继续处理。
      reportSwallowedError({
        area: "installment",
        action: "mark-cancel-claim-unknown",
        error,
        context: { operationGuid: identity.operationGuid },
      });
    }
  }

  private async commitCancelClaimWithRecovery(
    persisted: PersistedInstallmentAction,
    refunds: readonly InstallmentRefundCommand[],
  ): Promise<InstallmentCancelClaim> {
    const command = Object.freeze({
      installmentGuid: persisted.action.installmentGuid,
      operationGuid: persisted.action.actionId,
      refunds,
    });
    const validate = (claim: InstallmentCancelClaim) => {
      if (persisted.command.kind !== "cancel-refund") throw paymentRecoveryError("Cancel command is invalid.");
      validateCancelClaim(claim, persisted.action, persisted.command);
      return claim;
    };
    try {
      return validate(await this.context.input.api.commitCancelClaim(command));
    } catch (firstError) {
      let observed: InstallmentCancelClaim;
      try {
        observed = validate(await this.context.input.api.getCancelClaim(command));
      } catch (observeError) {
        // 抛出的恢复错误只带首次提交的消息；回查失败的原因在这里单独上报。
        reportSwallowedError({
          area: "installment",
          action: "cancel-claim-commit-observe",
          errorCode: "payment-recovery-required",
          error: observeError,
          level: "Error",
          context: { operationGuid: command.operationGuid },
        });
        throw paymentRecoveryError(firstError instanceof Error ? firstError.message : "Cancel claim commit requires recovery.");
      }
      if (observed.status === "Committed") return observed;
      if (observed.status !== "RefundPending") {
        throw paymentRecoveryError(`Cancel claim commit requires recovery from ${observed.status}.`);
      }
      try {
        return validate(await this.context.input.api.commitCancelClaim(command));
      } catch (error) {
        throw paymentRecoveryError(error instanceof Error ? error.message : "Cancel claim commit requires recovery.");
      }
    }
  }

  private async finishCommittedCancel(
    persistedInput: PersistedInstallmentAction,
    claim: InstallmentCancelClaim,
    refunds: readonly InstallmentRefundCommand[] | null,
  ): Promise<InstallmentDetails> {
    if (claim.status !== "Committed" || !claim.commit) throw paymentRecoveryError("Committed cancel claim is missing its server result.");
    let persisted = persistedInput;
    const details = claim.commit.details;
    if (
      details.installmentGuid !== persisted.action.installmentGuid ||
      details.storeCode !== persisted.storeCode ||
      details.status !== "Cancelled" ||
      details.cancellationInfo?.kind !== "RefundCancel"
    ) {
      throw paymentRecoveryError("Refund cancellation was not confirmed.");
    }
    if (refunds) validatePaymentMutationResult(details, persisted, null, refunds);
    if (persisted.state === "Created") persisted = await this.transitionAction(persisted, "ProviderPending");
    if (persisted.state === "ProviderPending" || persisted.state === "Unknown") persisted = await this.transitionAction(persisted, "Approved");
    if (persisted.state === "Approved") persisted = await this.transitionAction(persisted, "BackendPending");
    if (persisted.state !== "BackendPending") throw paymentRecoveryError("Committed cancel action state is invalid.");
    await this.cacheDetails(details);
    await this.context.input.actionStore.complete({ actionId: persisted.action.actionId, expectedState: "BackendPending", terminal: this.context.terminal });
    await this.acknowledgeCompletedAction(persisted.action.actionId);
    // 先出取消后的分期小票，再出退款券券面（与 WPF 顺序一致）；原路退没有券面，也有这张小票。
    await this.printInstallmentReceiptAfterAction(details, persisted.action.actionId);
    await this.printRefundVouchersAfterCancel(details);
    return details;
  }

  // 与 WPF 对齐：分期动作成功后自动出分期小票；打印失败只能补打，绝不回滚或改写动作结果。
  private async printInstallmentReceiptAfterAction(
    details: InstallmentDetails,
    actionKey: string,
  ): Promise<void> {
    const printer = this.context.input.installmentReceiptPrinter;
    if (!printer) return;
    try {
      await printer.printAfterAction(details, actionKey);
    } catch (error) {
      // 动作已提交；打印异常留给分期管理补打，不向动作流程抛出。原始异常要进中心日志。
      reportSwallowedError({
        area: "installment",
        action: "print-receipt-after-action",
        error,
        context: { installmentGuid: details.installmentGuid },
      });
    }
  }

  // 与 WPF 对齐：取消（含恢复后完成）成功后自动出退款券；打印失败只能补打，绝不回滚或改写取消结果。
  private async printRefundVouchersAfterCancel(details: InstallmentDetails): Promise<void> {
    const printer = this.context.input.refundVoucherPrinter;
    if (!printer) return;
    try {
      await printer.printAfterCancel(details.installmentGuid, details.installmentNumber);
    } catch (error) {
      // 券已签发且取消已提交；打印异常留给交易记录补打，不向取消流程抛出。
      // 门店会反映「取消后没出券」，原始打印异常要进中心日志。
      reportSwallowedError({
        area: "installment",
        action: "print-refund-after-cancel",
        error,
        context: { installmentGuid: details.installmentGuid },
      });
    }
  }

  private async acknowledgeCompletedAction(actionId: string): Promise<void> {
    const acknowledge = this.context.input.payments.acknowledgeProviderAttempts;
    if (!acknowledge) return;
    if (!(await acknowledge.call(this.context.input.payments, actionId))) {
      throw paymentRecoveryError("Linkly acknowledgement requires recovery.");
    }
  }

  private async recoverAcknowledgementOnly(action: PersistedInstallmentAction): Promise<InstallmentDetails> {
    await this.acknowledgeCompletedAction(action.action.actionId);
    // 中文注释：ACK-only 恢复只读回填，不得重新提交销售、还款或退款。
    const details = await this.context.input.api.getDetails(action.action.installmentGuid);
    if (!details) throw paymentRecoveryError("Completed installment details are unavailable after acknowledgement.");
    await this.cacheDetails(details);
    return details;
  }

  private async assertInitialMutationScope(
    installmentGuid: string,
    crossDeviceRepaymentAllowed: boolean,
  ): Promise<InstallmentDetails> {
    let details: InstallmentDetails;
    try {
      // 中文注释：跨设备详情可只读，但首次还款/退款必须在 candidate、券材料
      // 和 durable action 产生前复核 scope；失败不能留下不可恢复的 Created action。
      const loaded = await this.context.input.api.getDetails(
        installmentGuid,
      );
      if (!loaded) {
        throw workflowError(
          "conflict",
          "Installment details are unavailable for payment scope validation.",
        );
      }
      details = loaded;
    } catch (error) {
      throw mapRemoteError(error);
    }
    requireScopedLease(this.context.lease, this.context.terminal);

    if (
      details.installmentGuid !== installmentGuid ||
      details.storeCode !== this.context.terminal.storeCode ||
      (details.deviceCode !== this.context.terminal.deviceCode &&
        !crossDeviceRepaymentAllowed)
    ) {
      throw workflowError(
        "conflict",
        "Installment payment scope does not match the current terminal.",
      );
    }
    return details;
  }

  private async transitionAction(
    persisted: PersistedInstallmentAction,
    nextState: InstallmentActionState,
  ): Promise<PersistedInstallmentAction> {
    const transitioned = await this.context.input.actionStore.transition({
      actionId: persisted.action.actionId,
      expectedState: persisted.state,
      nextState,
      terminal: this.context.terminal,
    });
    requireScopedLease(this.context.lease, this.context.terminal);
    return validatePersistedAction(transitioned, this.context.terminal);
  }

  private submitFrozenAction(
    persisted: PersistedInstallmentAction,
    payment: InstallmentPaymentCommand | null,
    refunds: readonly InstallmentRefundCommand[] | null,
  ): Promise<InstallmentDetails> {
    if (persisted.command.kind === "create" && payment) {
      const {
        kind: _kind,
        cartFingerprint: _cartFingerprint,
        draftRevision: _draftRevision,
        cardProvider: _cardProvider,
        cashTenderedCents,
        ...command
      } =
        persisted.command;
      return this.context.input.api.create(
        Object.freeze({
          ...command,
          downPayment: withCashSettlement(payment, cashTenderedCents),
        }),
      );
    }
    if (persisted.command.kind === "repayment" && payment) {
      const {
        kind: _kind,
        cardProvider: _cardProvider,
        cashTenderedCents,
        ...command
      } = persisted.command;
      return this.context.input.api.appendPayment(
        Object.freeze({
          ...command,
          payment: withCashSettlement(payment, cashTenderedCents),
        }),
      );
    }
    if (persisted.command.kind === "cancel-refund" && refunds) {
      const { kind: _kind, ...command } = persisted.command;
      return this.context.input.api.cancelWithRefund(
        Object.freeze({ ...command, refunds }),
      );
    }
    throw paymentRecoveryError("Frozen action does not match provider approval.");
  }

  private async cacheDetails(details: InstallmentDetails): Promise<void> {
    const storeCode = this.context.terminal.storeCode;
    await this.context.input.snapshotCache.upsertForStore(storeCode, [
      toSnapshot(details),
    ]);
    requireScopedLease(this.context.lease, this.context.terminal);
  }
}

function createPaymentAction(
  input: Pick<ProductionInstallmentRuntimeDependencies, "createId">,
  kind: InstallmentPaymentAction["kind"],
  installmentGuid: string,
  method: InstallmentPaymentMethod | null,
  amountCents: number | null,
): InstallmentPaymentAction {
  const actionId = runtimeId(input);
  if (kind === "cancel-refund") {
    if (method !== null || amountCents !== null) {
      throw new Error("Cancel/refund action cannot contain a new tender.");
    }
    return Object.freeze({
      actionId,
      idempotencyKey: actionId,
      kind,
      installmentGuid: requiredText(installmentGuid, "installment guid"),
      paymentGuid: null,
      method: null,
      amountCents: null,
    });
  }
  if (!method || amountCents === null) {
    throw new Error("Payment action requires method and amount.");
  }
  return Object.freeze({
    actionId,
    idempotencyKey: actionId,
    kind,
    installmentGuid: requiredText(installmentGuid, "installment guid"),
    paymentGuid: runtimeId(input),
    method,
    amountCents: positiveInteger(amountCents, "payment amount"),
  });
}

function createVoucherIntent(input: Readonly<{
  action: InstallmentPaymentAction;
  terminal: TerminalScope;
  cashierId: string;
  voucherReference: string | null;
  voucherReservationToken: string | null;
}>): VoucherIntentStageInput | null {
  if (input.action.method !== "voucher") {
    if (
      input.voucherReference !== null ||
      input.voucherReservationToken !== null
    ) {
      throw new Error(
        "Voucher material is invalid for the selected payment method.",
      );
    }
    return null;
  }
  if (
    input.action.paymentGuid === null ||
    input.action.amountCents === null
  ) {
    throw new Error("Voucher action identity is incomplete.");
  }
  const voucherReservationToken =
    input.voucherReservationToken === null
      ? null
      : requiredText(
          input.voucherReservationToken,
          "voucher reservation token",
        );
  return Object.freeze({
    actionId: input.action.actionId,
    installmentGuid: input.action.installmentGuid,
    paymentGuid: input.action.paymentGuid,
    storeCode: input.terminal.storeCode,
    deviceCode: input.terminal.deviceCode,
    cashierId: requiredText(input.cashierId, "cashier id"),
    amountCents: input.action.amountCents,
    voucherReference: requiredText(
      input.voucherReference ?? "",
      "voucher reference",
    ),
    voucherReservationToken,
  });
}

function voucherIntentDigestMaterial(
  intent: VoucherIntentStageInput,
  action: InstallmentPaymentAction,
): string {
  return JSON.stringify({
    domain: "hb-pos/installment/voucher-intent/v1",
    scope: {
      storeCode: intent.storeCode,
      deviceCode: intent.deviceCode,
      cashierId: intent.cashierId,
    },
    action: {
      actionId: intent.actionId,
      kind: action.kind,
      installmentGuid: intent.installmentGuid,
      paymentGuid: intent.paymentGuid,
      method: action.method,
      amountCents: intent.amountCents,
    },
    voucher: {
      reference: intent.voucherReference,
      reservationToken: intent.voucherReservationToken,
    },
  });
}

function actionIntentFingerprintMaterial(input: Readonly<{
  action: InstallmentPaymentAction;
  intentMaterial: string;
  terminal: TerminalScope;
  voucherMaterialDigest: string | null;
}>): string {
  return JSON.stringify({
    domain: "hb-pos/installment/action-intent/v2",
    scope: {
      storeCode: input.terminal.storeCode,
      deviceCode: input.terminal.deviceCode,
    },
    action: {
      actionId: input.action.actionId,
      kind: input.action.kind,
      installmentGuid: input.action.installmentGuid,
      paymentGuid: input.action.paymentGuid,
      method: input.action.method,
      amountCents: input.action.amountCents,
    },
    intentMaterial: input.intentMaterial,
    voucherMaterialDigest: input.voucherMaterialDigest,
  });
}

function lifecycleIntentFingerprintMaterial(input: Readonly<{
  kind: PersistedInstallmentLifecycleAction["kind"];
  originalDeviceCode: string;
  storeCode: string;
  command: FrozenInstallmentVoidCommand | FrozenInstallmentPickupCommand;
}>): string {
  return JSON.stringify({
    domain: "hb-pos/installment/lifecycle-intent/v1",
    kind: input.kind,
    scope: {
      storeCode: input.storeCode,
      executingDeviceCode: input.command.deviceCode,
      originalDeviceCode: input.originalDeviceCode,
    },
    command: input.command,
  });
}

async function sha256Digest(
  input: Pick<ProductionInstallmentRuntimeDependencies, "sha256Hex">,
  material: string,
): Promise<string> {
  let digest: string;
  try {
    digest = (await input.sha256Hex(material)).trim().toLowerCase();
  } catch (error) {
    reportSwallowedError({
      area: "installment",
      action: "intent-digest",
      error,
      level: "Error",
    });
    throw new Error("Installment intent digest could not be created.");
  }
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error("Installment intent digest could not be created.");
  }
  return `sha256:${digest}`;
}

function persistedCandidate(
  action: InstallmentPaymentAction,
  command: InstallmentActionCommand,
  terminal: TerminalScope,
  intentFingerprint: string,
): PersistedInstallmentAction {
  return Object.freeze({
    action,
    command,
    deviceCode: terminal.deviceCode,
    intentFingerprint: requiredText(intentFingerprint, "intent fingerprint"),
    state: "Created",
    storeCode: terminal.storeCode,
  });
}

function validatePersistedAction(
  persisted: PersistedInstallmentAction,
  terminal: TerminalScope,
): PersistedInstallmentAction {
  if (
    persisted.storeCode !== terminal.storeCode ||
    persisted.deviceCode !== terminal.deviceCode ||
    persisted.command.deviceCode !== terminal.deviceCode
  ) {
    throw paymentRecoveryError("Persisted action terminal scope is invalid.");
  }
  const action = persisted.action;
  recoveryUuid(action.actionId, "persisted action id");
  if (
    action.idempotencyKey !== action.actionId ||
    action.installmentGuid !== persisted.command.installmentGuid ||
    action.kind !== persisted.command.kind
  ) {
    throw paymentRecoveryError("Persisted action identity is invalid.");
  }
  recoveryText(persisted.command.cashierId, "persisted cashier id");
  recoveryText(persisted.command.cashierName, "persisted cashier name");

  if (action.kind === "cancel-refund") {
    if (
      action.paymentGuid !== null ||
      action.method !== null ||
      action.amountCents !== null ||
      persisted.command.kind !== "cancel-refund" ||
      persisted.command.idempotencyKey !== action.idempotencyKey
    ) {
      throw paymentRecoveryError("Persisted refund action is invalid.");
    }
  } else {
    if (
      action.paymentGuid === null ||
      action.method === null ||
      action.amountCents === null ||
      persisted.command.kind === "cancel-refund"
    ) {
      throw paymentRecoveryError("Persisted payment action is invalid.");
    }
    recoveryUuid(action.paymentGuid, "persisted payment guid");
    if (!Number.isSafeInteger(action.amountCents) || action.amountCents <= 0) {
      throw paymentRecoveryError("Persisted payment amount is invalid.");
    }
    const command = persisted.command;
    const validSelection =
      action.method === "card"
        ? command.cashTenderedCents === undefined &&
          (command.cardProvider === undefined ||
            command.cardProvider === "square" ||
            command.cardProvider === "linkly-cloud" ||
            command.cardProvider === "manual-card" ||
            command.cardProvider === "zeller")
        : action.method === "cash"
          ? command.cardProvider === undefined &&
            (command.cashTenderedCents === undefined ||
              (Number.isSafeInteger(command.cashTenderedCents) &&
                command.cashTenderedCents >= action.amountCents))
          : command.cardProvider === undefined &&
            command.cashTenderedCents === undefined;
    if (!validSelection) {
      throw paymentRecoveryError(
        "Persisted payment selection is invalid.",
      );
    }
  }
  return persisted;
}

function validatePersistedLifecycleAction(
  persisted: PersistedInstallmentLifecycleAction,
  terminal: TerminalScope,
): PersistedInstallmentLifecycleAction {
  if (
    persisted.storeCode !== terminal.storeCode ||
    persisted.deviceCode !== terminal.deviceCode ||
    persisted.command.deviceCode !== terminal.deviceCode
  ) {
    throw paymentRecoveryError(
      "Persisted lifecycle action terminal scope is invalid.",
    );
  }
  recoveryUuid(persisted.operationGuid, "lifecycle operation guid");
  if (
    persisted.idempotencyKey !== persisted.operationGuid ||
    persisted.command.operationGuid !== persisted.operationGuid ||
    persisted.command.idempotencyKey !== persisted.idempotencyKey ||
    persisted.command.installmentGuid !== persisted.installmentGuid
  ) {
    throw paymentRecoveryError(
      "Persisted lifecycle action identity is invalid.",
    );
  }
  recoveryText(persisted.installmentGuid, "lifecycle installment guid");
  recoveryText(persisted.originalDeviceCode, "original device code");
  recoveryText(persisted.command.cashierId, "persisted cashier id");
  recoveryText(persisted.command.cashierName, "persisted cashier name");
  if (!/^sha256:[0-9a-f]{64}$/iu.test(persisted.intentFingerprint)) {
    throw paymentRecoveryError(
      "Persisted lifecycle action fingerprint is invalid.",
    );
  }
  if (persisted.kind === "void") {
    const command = persisted.command as FrozenInstallmentVoidCommand;
    recoveryText(command.reason, "persisted void reason");
    if (!Number.isFinite(Date.parse(command.voidedAtIso))) {
      throw paymentRecoveryError("Persisted void timestamp is invalid.");
    }
  } else if (persisted.kind === "pickup") {
    const command = persisted.command as FrozenInstallmentPickupCommand;
    if (!Number.isFinite(Date.parse(command.confirmedAtIso))) {
      throw paymentRecoveryError("Persisted pickup timestamp is invalid.");
    }
    if (command.note !== null) {
      recoveryText(command.note, "persisted pickup note");
    }
  } else {
    throw paymentRecoveryError("Persisted lifecycle action kind is invalid.");
  }
  return persisted;
}

function permissionForAction(kind: InstallmentPaymentAction["kind"]): string {
  if (kind === "create") return INSTALLMENTS_CREATE_PERMISSION;
  if (kind === "repayment") return INSTALLMENTS_ADD_REPAYMENT_PERMISSION;
  return INSTALLMENTS_CANCEL_PERMISSION;
}

function identityFromSession(
  session: TrustedCashierSession,
): Readonly<{ deviceCode: string; cashierId: string; cashierName: string }> {
  return Object.freeze({
    deviceCode: session.deviceCode,
    cashierId: session.cashierId,
    cashierName: session.cashierName,
  });
}

function cartFingerprint(cart: CartSnapshot): string {
  return JSON.stringify({
    mode: cart.mode,
    totalCents: cart.actualAmount.cents,
    lines: cart.lines.map((line) => ({
      lineId: line.lineId,
      productCode: line.productCode,
      referenceCode: line.syncProvenance?.referenceCode ?? null,
      displayName: line.displayName,
      lookupCode: line.lookupCode,
      quantity: line.quantity,
      unitPriceCents: line.unitPrice.cents,
      discountCents: line.discount.cents,
      actualAmountCents: line.actualAmount.cents,
      itemNumber: line.itemNumber,
    })),
  });
}

function isFrozenCreateCartCurrent(
  snapshot: ActivePricingCartSessionSnapshot,
  command: InstallmentCreateActionCommand,
): boolean {
  return (
    snapshot.cart.revision === command.draftRevision &&
    snapshot.pricingState.revision === command.draftRevision &&
    cartFingerprint(snapshot.cart) === command.cartFingerprint
  );
}

function createDraft(
  snapshot: ActivePricingCartSessionSnapshot,
): InstallmentCreateDraft | null {
  const cart = snapshot.cart;
  if (cart.mode !== "installment" && cart.mode !== "sale") return null;
  return Object.freeze({
    revision: cart.revision,
    totalCents: cart.actualAmount.cents,
    lines: Object.freeze(
      cart.lines.map((line) =>
        Object.freeze({
          lineKey: line.lineId,
          displayName: line.displayName,
          quantity: line.quantity,
          actualAmountCents: line.actualAmount.cents,
        }),
      ),
    ),
  });
}

/**
 * 对齐服务端 InstallmentService.NormalizeCreateRequest 与实体列宽，在扣首付前拦住
 * 服务端必然拒收 / 截断的开单内容：商品行数量、单价、行金额必须为正，行金额合计必须等于总额，
 * 客户姓名 / 电话 / 备注与商品行文本不得超过列宽。
 * 只读校验，不产生任何持久化副作用；失败时本次未收款、没有 action。
 */
function assertCreateAcceptedByServer(
  input: InstallmentWorkflowCreateInput,
  cart: CartSnapshot,
): void {
  const reject = (reason: string): never => {
    throw workflowError(
      "invalid-create-input",
      `Installment create input would be rejected by the server (${reason}).`,
    );
  };
  const textWithin = (value: string | null, max: number): boolean =>
    (value?.trim().length ?? 0) <= max;
  const requiredWithin = (value: string | null, max: number): boolean => {
    const length = value?.trim().length ?? 0;
    return length > 0 && length <= max;
  };

  if (
    !requiredWithin(input.customerName, INSTALLMENT_CUSTOMER_NAME_MAX_LENGTH) ||
    !requiredWithin(input.customerPhone, INSTALLMENT_CUSTOMER_PHONE_MAX_LENGTH) ||
    !textWithin(input.note, INSTALLMENT_NOTE_MAX_LENGTH)
  ) {
    reject("customer fields");
  }
  let lineTotalCents = 0;
  for (const line of cart.lines) {
    // 数量在购物车里是十进制字符串；服务端要求 > 0。
    const quantity = Number(line.quantity);
    if (
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      line.unitPrice.cents <= 0 ||
      line.actualAmount.cents <= 0
    ) {
      reject("line amount");
    }
    if (
      !requiredWithin(line.productCode, SERVER_LINE_CODE_MAX_LENGTH) ||
      !requiredWithin(line.lookupCode, SERVER_LINE_CODE_MAX_LENGTH) ||
      !requiredWithin(line.displayName, SERVER_LINE_NAME_MAX_LENGTH) ||
      !textWithin(line.itemNumber, SERVER_LINE_CODE_MAX_LENGTH) ||
      !textWithin(
        line.syncProvenance?.referenceCode ?? null,
        SERVER_LINE_CODE_MAX_LENGTH,
      )
    ) {
      reject("line text");
    }
    lineTotalCents += line.actualAmount.cents;
  }
  if (lineTotalCents !== cart.actualAmount.cents) reject("line total");
}

// InstallmentOrderLine 列宽（ProductCode / LookupCode / ReferenceCode / ItemNumber 50，DisplayName 255）。
const SERVER_LINE_CODE_MAX_LENGTH = 50;
const SERVER_LINE_NAME_MAX_LENGTH = 255;

function createLines(
  cart: CartSnapshot,
  lineGuids: readonly string[],
): readonly InstallmentLine[] {
  if (cart.lines.length !== lineGuids.length) {
    throw workflowError("conflict", "Installment cart lines changed.");
  }
  return Object.freeze(
    cart.lines.map((line, index) =>
      Object.freeze({
        installmentLineGuid: lineGuids[index] ?? "",
        productCode: line.productCode,
        referenceCode: line.syncProvenance?.referenceCode ?? null,
        displayName: line.displayName,
        lookupCode: line.lookupCode,
        quantity: line.quantity,
        unitPriceCents: line.unitPrice.cents,
        discountCents: line.discount.cents,
        actualAmountCents: line.actualAmount.cents,
        itemNumber: line.itemNumber,
      }),
    ),
  );
}

function toSnapshot(summary: InstallmentSummary): InstallmentSnapshot {
  return Object.freeze({
    ...toSummary(summary),
    note: null,
    encryptedSensitiveRevision: INSTALLMENT_SENSITIVE_PAYLOAD_REVISION,
  });
}

function operationHashFor(persisted: PersistedInstallmentAction): string {
  // intentFingerprint 已是 action material 的 sha256；只记录短标识，绝不记录 GUID、
  // payment reference 或 provider material。
  return persisted.intentFingerprint.slice(0, 23);
}

function monotonicNowMilliseconds(
  input: Pick<ProductionInstallmentRuntimeDependencies, "monotonicNowMilliseconds">,
): number {
  try {
    const injected = input.monotonicNowMilliseconds?.();
    if (injected !== undefined && Number.isFinite(injected)) return injected;
  } catch {
    // 指标读取失败只能降级计时，不能改变现金操作状态机。
  }
  const performanceNow = globalThis.performance?.now();
  return performanceNow !== undefined && Number.isFinite(performanceNow)
    ? performanceNow
    : Date.now();
}

function elapsedMilliseconds(
  input: Pick<ProductionInstallmentRuntimeDependencies, "monotonicNowMilliseconds">,
  startedAt: number,
): number {
  return Math.max(0, monotonicNowMilliseconds(input) - startedAt);
}

function recordInstallmentMetric(
  input: Pick<
    ProductionInstallmentRuntimeDependencies,
    "performanceRecorder"
  >,
  event: InstallmentPerformanceEvent,
): void {
  try {
    const result = input.performanceRecorder?.record(event);
    if (result && typeof (result as Promise<void>).catch === "function") {
      void (result as Promise<void>).catch(() => undefined);
    }
  } catch {
    // 指标写入失败不得阻塞支付或改变 durable recovery 事实。
  }
}

function toSummary(value: InstallmentSummary): InstallmentSummary {
  return Object.freeze({
    installmentGuid: value.installmentGuid,
    installmentNumber: value.installmentNumber,
    storeCode: value.storeCode,
    deviceCode: value.deviceCode,
    cashierName: value.cashierName,
    customerName: value.customerName,
    customerPhone: value.customerPhone,
    createdAtIso: value.createdAtIso,
    totalCents: value.totalCents,
    downPaymentCents: value.downPaymentCents,
    paidCents: value.paidCents,
    balanceCents: value.balanceCents,
    status: value.status,
    updatedAtIso: value.updatedAtIso,
  });
}

function identityFor(
  lease: TrustedCashierLease,
  terminal: TerminalScope,
): Readonly<{ deviceCode: string; cashierId: string; cashierName: string }> {
  const session = requireScopedLease(lease, terminal);
  return Object.freeze({
    deviceCode: session.deviceCode,
    cashierId: session.cashierId,
    cashierName: session.cashierName,
  });
}

function requireScopedLease(
  lease: TrustedCashierLease,
  terminal: TerminalScope,
): TrustedCashierSession {
  const session = lease.get();
  if (
    session.storeCode !== terminal.storeCode ||
    session.deviceCode !== terminal.deviceCode
  ) {
    throw workflowError("authorization-declined", "Cashier terminal scope changed.");
  }
  return session;
}

/** 同一分期单已有被移交的未结动作：按「冲突」告诉收银员先去恢复中心处理，其余错误原样抛出。 */
function mapParkedInstallmentConflict(error: unknown): unknown {
  if (
    isInstallmentParkError(error) &&
    error.code === "INSTALLMENT_PARKED_FOR_SAME_INSTALLMENT"
  ) {
    return workflowError(
      "conflict",
      "This installment has a parked action in the recovery center; finish it there first.",
    );
  }
  return error;
}

function requirePermission(
  session: TrustedCashierSession,
  permission: string,
): void {
  if (!session.permissionCodes.includes(permission)) {
    throw workflowError("authorization-declined", "Installment permission was revoked.");
  }
}

function validateApprovedPayment(
  action: InstallmentPaymentAction,
  payment: InstallmentPaymentCommand,
): InstallmentPaymentCommand {
  if (
    action.paymentGuid === null ||
    action.method === null ||
    action.amountCents === null ||
    payment.paymentGuid !== action.paymentGuid ||
    payment.method !== action.method ||
    payment.amountCents !== action.amountCents ||
    payment.idempotencyKey !== action.idempotencyKey
  ) {
    throw workflowError(
      "payment-recovery-required",
      "Payment adapter returned a command outside the allow-list.",
    );
  }
  return payment;
}

function validateRepaymentCapabilities(
  capabilities: InstallmentRepaymentCapabilities,
): InstallmentRepaymentCapabilities {
  if (
    typeof capabilities.repaymentClaimsSupported !== "boolean" ||
    typeof capabilities.repaymentClaimsRequired !== "boolean" ||
    (capabilities.repaymentClaimPrepareProviderV1 !== undefined &&
      typeof capabilities.repaymentClaimPrepareProviderV1 !== "boolean") ||
    typeof capabilities.cardRepaymentSupported !== "boolean" ||
    (capabilities.cardRepaymentSupervisorResolveSupported !== undefined &&
      typeof capabilities.cardRepaymentSupervisorResolveSupported !==
        "boolean") ||
    (capabilities.cardRepaymentProviders !== undefined &&
      (!Array.isArray(capabilities.cardRepaymentProviders) ||
        capabilities.cardRepaymentProviders.some(
          (provider) => typeof provider !== "string",
        ))) ||
    typeof capabilities.crossDeviceRepaymentEnabled !== "boolean" ||
    typeof capabilities.crossDeviceCancelRefundEnabled !== "boolean" ||
    typeof capabilities.crossDeviceVoidEnabled !== "boolean" ||
    typeof capabilities.crossDevicePickupEnabled !== "boolean" ||
    !Number.isSafeInteger(capabilities.preparedClaimTtlSeconds) ||
    capabilities.preparedClaimTtlSeconds < 0
  ) {
    throw new Error("Installment repayment capabilities are invalid.");
  }
  return Object.freeze({
    ...capabilities,
    repaymentClaimPrepareProviderV1:
      capabilities.repaymentClaimPrepareProviderV1 === true,
  });
}

async function createCancelRefundPlanFingerprint(
  input: Pick<ProductionInstallmentRuntimeDependencies, "sha256Hex">,
  details: InstallmentDetails,
): Promise<string> {
  const payments = details.payments
    .filter((payment) => payment.status === "Recorded" && payment.amountCents > 0)
    .map((payment) => [payment.paymentGuid, payment.method, payment.amountCents])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  if (payments.length === 0) throw workflowError("conflict", "Installment has no refundable payments.");
  return sha256Digest(input, JSON.stringify({ installmentGuid: details.installmentGuid, payments }));
}

function validateCancelClaim(
  claim: InstallmentCancelClaim,
  action: InstallmentPaymentAction,
  command: InstallmentCancelActionCommand,
): void {
  if (
    action.kind !== "cancel-refund" ||
    claim.installmentGuid !== action.installmentGuid ||
    claim.operationGuid !== action.actionId ||
    claim.idempotencyKey !== action.idempotencyKey ||
    !command.refundPlanFingerprint ||
    claim.refundPlanFingerprint !== command.refundPlanFingerprint ||
    // 中文注释：退款方式必须与本地冻结选择严格一致，旧服务端丢弃 refundMode 时失败关闭。
    claim.refundMode !== persistedCancelRefundMode(command)
  ) {
    throw workflowError("conflict", "Cancel claim does not match the durable action.");
  }
}

/** 旧版本落盘的取消 action 没有 refundMode，一律视为原路退（与服务端旧 claim 口径一致）。 */
function persistedCancelRefundMode(
  command: Pick<InstallmentCancelActionCommand, "refundMode">,
): InstallmentCancelRefundMode {
  return command.refundMode ?? "original-route";
}

function normalizeCancelRefundMode(
  value: InstallmentCancelRefundMode | undefined,
): InstallmentCancelRefundMode {
  if (value === undefined) return "original-route";
  if (value !== "original-route" && value !== "voucher") {
    throw workflowError("conflict", "Cancellation refund mode is invalid.");
  }
  return value;
}

function cancelRefundMethodUnsupported(error: unknown): boolean {
  return (
    error instanceof HbposApiError &&
    error.code?.trim().toUpperCase() ===
      "INSTALLMENT_CANCEL_REFUND_METHOD_UNSUPPORTED"
  );
}

function cancelClaimDeterministicFailure(error: unknown): boolean {
  if (!(error instanceof HbposApiError) || error.kind !== "http") return false;
  return error.status === 409 || error.status === 400;
}

function validateClaimBinding(
  binding: Readonly<{ provider: string; providerAttemptId: string }>,
): void {
  recoveryText(binding.provider, "repayment claim provider");
  recoveryText(
    binding.providerAttemptId,
    "repayment claim provider attempt id",
  );
}

function validateRepaymentClaim(
  claim: InstallmentRepaymentClaim,
  action: InstallmentPaymentAction,
  binding?: Readonly<{ provider: string; providerAttemptId: string }>,
): void {
  if (
    action.kind !== "repayment" ||
    action.paymentGuid === null ||
    action.method === null ||
    action.amountCents === null ||
    claim.installmentGuid !== action.installmentGuid ||
    claim.operationGuid !== action.actionId ||
    claim.paymentGuid !== action.paymentGuid ||
    claim.amountCents !== action.amountCents ||
    claim.method !== action.method ||
    claim.idempotencyKey !== action.idempotencyKey
  ) {
    throw workflowError(
      "conflict",
      "Repayment claim does not match the durable action.",
    );
  }
  if (
    (claim.provider === null) !== (claim.providerAttemptId === null) ||
    (binding &&
      (claim.provider !== binding.provider ||
        claim.providerAttemptId !== binding.providerAttemptId))
  ) {
    throw workflowError(
      "conflict",
      "Repayment claim provider binding is invalid.",
    );
  }
  if (
    claim.status === "Prepared" &&
    (claim.provider !== null || claim.providerAttemptId !== null)
  ) {
    throw workflowError(
      "conflict",
      "Prepared repayment claim cannot contain a provider binding.",
    );
  }
  if (
    (claim.status === "ProviderPending" || claim.status === "Unknown") &&
    (claim.provider === null || claim.providerAttemptId === null)
  ) {
    throw workflowError(
      "conflict",
      "Repayment claim provider binding is missing.",
    );
  }
}

function validateApprovedRefunds(
  action: InstallmentPaymentAction,
  approvedRefunds: readonly InstallmentApprovedRefund[],
  refundMode: InstallmentCancelRefundMode,
): readonly InstallmentRefundCommand[] {
  if (action.kind !== "cancel-refund" || approvedRefunds.length === 0) {
    throw workflowError(
      "payment-recovery-required",
      "Refund adapter returned no recoverable commands.",
    );
  }
  const refundPaymentGuids = new Set<string>();
  const refundIdempotencyKeys = new Set<string>();
  const refundAttemptIds = new Set<string>();
  const sourceAttemptIds = new Set<string>();
  const sourcePaymentGuids = new Set<string>();
  const evidenceIds = new Set<string>();
  for (const approved of approvedRefunds) {
    const refund = approved.refund;
    if (
      !Number.isSafeInteger(refund.amountCents) ||
      refund.amountCents <= 0
    ) {
      throw workflowError(
        "payment-recovery-required",
        "Refund command is outside the action allow-list.",
      );
    }
    if (!["cash", "card", "voucher"].includes(refund.method)) {
      throw paymentRecoveryError("Refund method is invalid.");
    }
    // 中文注释：退代金券模式下每笔原付款都必须以新签发的退款券退回；
    // 任一代金券退款都必须带服务端核验所需的 VOUCHER_REFUND: 前缀。
    if (refundMode === "voucher" && refund.method !== "voucher") {
      throw paymentRecoveryError(
        "Voucher refund mode requires every refund to be a voucher.",
      );
    }
    if (
      refund.method === "voucher" &&
      !isVoucherRefundReference(refund.reference)
    ) {
      throw paymentRecoveryError("Voucher refund reference is invalid.");
    }
    const paymentGuid = recoveryUuid(
      refund.paymentGuid,
      "refund payment guid",
    );
    const refundAttemptId = recoveryText(
      approved.refundAttemptId,
      "refund attempt id",
    );
    const sourceAttemptId = recoveryText(
      approved.sourceAttemptId,
      "source attempt id",
    );
    const sourcePaymentGuid = recoveryUuid(
      approved.sourcePaymentGuid,
      "source payment guid",
    );
    const expectedIdempotencyKey = `${recoveryUuid(
      action.actionId,
      "cancel operation guid",
    )}:refund:${sourcePaymentGuid}`;
    const evidenceId = recoveryText(
      approved.originalTenderEvidenceId,
      "original tender evidence id",
    );
    if (
      refundPaymentGuids.has(paymentGuid) ||
      refund.idempotencyKey !== expectedIdempotencyKey ||
      refundIdempotencyKeys.has(refund.idempotencyKey) ||
      refundAttemptIds.has(refundAttemptId) ||
      sourceAttemptIds.has(sourceAttemptId) ||
      sourcePaymentGuids.has(sourcePaymentGuid) ||
      evidenceIds.has(evidenceId)
    ) {
      throw workflowError(
        "payment-recovery-required",
        "Refund recovery evidence contains duplicate tenders.",
      );
    }
    refundPaymentGuids.add(paymentGuid);
    refundIdempotencyKeys.add(refund.idempotencyKey);
    refundAttemptIds.add(refundAttemptId);
    sourceAttemptIds.add(sourceAttemptId);
    sourcePaymentGuids.add(sourcePaymentGuid);
    evidenceIds.add(evidenceId);
  }
  return Object.freeze(
    approvedRefunds.map((approved) =>
      Object.freeze({
        ...approved.refund,
        originalPaymentGuid: approved.sourcePaymentGuid,
      }),
    ),
  );
}

function validatePaymentMutationResult(
  details: InstallmentDetails,
  persisted: PersistedInstallmentAction,
  payment: InstallmentPaymentCommand | null,
  refunds: readonly InstallmentRefundCommand[] | null,
): void {
  if (
    details.installmentGuid !== persisted.action.installmentGuid ||
    details.storeCode !== persisted.storeCode
  ) {
    throw paymentRecoveryError(
      "Installment response does not match the frozen action scope.",
    );
  }

  if (persisted.command.kind === "create" && payment) {
    if (
      (details.status !== "Active" && details.status !== "PaidOff") ||
      details.deviceCode !== persisted.deviceCode ||
      details.cashierId !== persisted.command.cashierId ||
      details.cashierName !== persisted.command.cashierName ||
      details.customerName !== persisted.command.customerName ||
      details.customerPhone !== persisted.command.customerPhone ||
      details.totalCents !== persisted.command.totalCents ||
      details.downPaymentCents !== persisted.command.downPaymentCents ||
      !sameInstallmentLines(details.lines, persisted.command.lines)
    ) {
      throw paymentRecoveryError(
        "Create response does not match the frozen installment command.",
      );
    }
    requireRecordedPayment(
      details,
      payment,
      persisted.command.cashierId,
      persisted.deviceCode,
      payment.amountCents,
    );
    return;
  }

  if (persisted.command.kind === "repayment" && payment) {
    if (details.status !== "Active" && details.status !== "PaidOff") {
      throw paymentRecoveryError("Repayment response has an invalid status.");
    }
    requireRecordedPayment(
      details,
      payment,
      persisted.command.cashierId,
      persisted.deviceCode,
      payment.amountCents,
    );
    return;
  }

  if (persisted.command.kind === "cancel-refund" && refunds) {
    if (
      details.status !== "Cancelled" ||
      details.cancellationInfo?.kind !== "RefundCancel"
    ) {
      throw paymentRecoveryError("Refund cancellation was not confirmed.");
    }
    const recordedRefunds = details.payments.filter(
      (payment) =>
        payment.status === "Recorded" && payment.amountCents < 0,
    );
    if (recordedRefunds.length !== refunds.length) {
      throw paymentRecoveryError(
        "Refund response contains uncorrelated refund tenders.",
      );
    }
    if (
      persistedCancelRefundMode(persisted.command) === "voucher" &&
      recordedRefunds.some((payment) => payment.method !== "voucher")
    ) {
      throw paymentRecoveryError(
        "Voucher refund cancellation recorded a non-voucher refund.",
      );
    }
    for (const refund of refunds) {
      requireRecordedPayment(
        details,
        refund,
        persisted.command.cashierId,
        persisted.deviceCode,
        -refund.amountCents,
      );
    }
    return;
  }

  throw paymentRecoveryError(
    "Installment response cannot be correlated with provider approval.",
  );
}

function requireRecordedPayment(
  details: InstallmentDetails,
  command: Pick<
    InstallmentPaymentCommand,
    "paymentGuid" | "method" | "amountCents"
  >,
  cashierId: string,
  deviceCode: string,
  responseAmountCents: number,
): void {
  const matched = details.payments.find(
    (payment) =>
      payment.paymentGuid === command.paymentGuid &&
      payment.method === command.method &&
      payment.amountCents === responseAmountCents &&
      payment.status === "Recorded" &&
      payment.cashierId === cashierId &&
      payment.deviceCode === deviceCode,
  );
  if (!matched) {
    throw paymentRecoveryError(
      "Installment response is missing the approved tender.",
    );
  }
}

function sameInstallmentLines(
  actual: readonly InstallmentLine[],
  expected: readonly InstallmentLine[],
): boolean {
  if (actual.length !== expected.length) return false;
  return expected.every((line, index) => {
    const candidate = actual[index];
    return (
      candidate?.installmentLineGuid === line.installmentLineGuid &&
      candidate.productCode === line.productCode &&
      candidate.referenceCode === line.referenceCode &&
      candidate.displayName === line.displayName &&
      candidate.lookupCode === line.lookupCode &&
      candidate.quantity === line.quantity &&
      candidate.unitPriceCents === line.unitPriceCents &&
      candidate.discountCents === line.discountCents &&
      candidate.actualAmountCents === line.actualAmountCents &&
      candidate.itemNumber === line.itemNumber
    );
  });
}

/**
 * 服务端把 DateTime 参数写进 SQL Server `datetime` 列，精度只有 1/300 秒（毫秒尾数只会是 0 / 3 / 7），
 * 回包读到的时间与本机冻结命令里的毫秒值最多差 2~3 ms（同一根因见 WPF LinklySettlementRepository 的 #600）。
 * 严格相等会让约 7 成的提货 / 作废回包被误判为不一致：服务端已经提交，本机却抛错进入恢复，
 * 而 lifecycle 动作只有 Completed 一种结案，重试拿到的是同一个舍入值，整台 iPad 因此卡在付款恢复页。
 * 所以按服务端精度做容差比较；10 ms 远小于任何真实的「不是同一次操作」的时间差。
 */
const SERVER_TIMESTAMP_TOLERANCE_MS = 10;

function isSameInstantWithinServerPrecision(
  serverIso: string | null | undefined,
  frozenIso: string,
): boolean {
  if (typeof serverIso !== "string") return false;
  if (serverIso === frozenIso) return true;
  const server = Date.parse(serverIso);
  const frozen = Date.parse(frozenIso);
  return (
    Number.isFinite(server) &&
    Number.isFinite(frozen) &&
    Math.abs(server - frozen) <= SERVER_TIMESTAMP_TOLERANCE_MS
  );
}

function validateLifecycleMutationResult(
  details: InstallmentDetails,
  persisted: PersistedInstallmentLifecycleAction,
): void {
  const commonMatches =
    details.installmentGuid === persisted.installmentGuid &&
    details.storeCode === persisted.storeCode &&
    details.deviceCode === persisted.originalDeviceCode;
  if (persisted.kind === "void") {
    const command = persisted.command as FrozenInstallmentVoidCommand;
    const cancellation = details.cancellationInfo;
    if (
      !commonMatches ||
      details.status !== "Cancelled" ||
      cancellation?.kind !== "VoidCancel" ||
      !isSameInstantWithinServerPrecision(
        cancellation.cancelledAtIso,
        command.voidedAtIso,
      ) ||
      cancellation.reason !== command.reason
    ) {
      throw paymentRecoveryError(
        "Void response does not match the frozen lifecycle command.",
      );
    }
    return;
  }

  const command = persisted.command as FrozenInstallmentPickupCommand;
  const pickup = details.pickupInfo;
  if (
    !commonMatches ||
    details.status !== "PickedUp" ||
    !pickup ||
    !isSameInstantWithinServerPrecision(
      pickup.pickedUpAtIso,
      command.confirmedAtIso,
    ) ||
    pickup.note !== command.note
  ) {
    throw paymentRecoveryError(
      "Pickup response does not match the frozen lifecycle command.",
    );
  }
}

/**
 * 远程错误映射成工作流错误码时，原始 HbposApiError（HTTP 状态、服务端错误码、网络错误码）会被丢弃，
 * InstallmentWorkflowError 也不支持 cause。所以在映射处把原始异常写进中心日志，错误码与消息保持不变。
 * 已经是工作流错误的直接透传，不重复上报。
 */
function mapRemoteError(error: unknown): Error {
  const mapped = mapRemoteErrorUnreported(error);
  if (mapped !== error) {
    reportSwallowedError({
      area: "installment",
      action: "remote-request",
      errorCode:
        mapped instanceof InstallmentWorkflowError
          ? mapped.code
          : "remote-request-failed",
      error,
      context:
        error instanceof HbposApiError
          ? {
              apiErrorKind: error.kind,
              httpStatus: error.status,
              networkCode: error.networkCode,
              apiEnvelope: error.apiEnvelope,
            }
          : undefined,
    });
  }
  return mapped;
}

function mapRemoteErrorUnreported(error: unknown): Error {
  if (error instanceof InstallmentWorkflowError) return error;
  if (error instanceof HbposApiError) {
    const code = error.code?.trim().toLowerCase() ?? "";
    if (code === "device_scope_forbidden") {
      return workflowError(
        "conflict",
        "Installment device scope does not match the current terminal.",
      );
    }
    if (code === "installment_cancel_refund_method_unsupported") {
      // 中文注释：原路退遇到刷卡原付款，服务端拒绝；提示改选"全部退代金券"。
      return workflowError(
        "refund-method-unsupported",
        "Original-route refund is unsupported for these payments; choose voucher refund.",
      );
    }
    if (error.status === 401 || error.status === 403) {
      return workflowError(
        "authorization-declined",
        "Installment permission is unavailable.",
      );
    }
    if (error.status === 409 || error.code?.toLowerCase().includes("conflict")) {
      return workflowError(
        "conflict",
        "Installment request conflicted with current state.",
      );
    }
    if (error.kind === "transport") {
      return workflowError(
        "online-required",
        "Installment requires an online connection.",
      );
    }
    if (
      (error.status !== undefined && error.status >= 500) ||
      code.includes("service_unavailable") ||
      code.includes("service-unavailable")
    ) {
      return workflowError(
        "service-unavailable",
        "Installment service is temporarily unavailable.",
      );
    }
  }
  return new Error("Installment remote request failed.");
}

function repaymentClaimNotFound(error: unknown): boolean {
  return (
    error instanceof HbposApiError &&
    (error.status === 404 ||
      error.code?.trim().toUpperCase() === "CLAIM_NOT_FOUND")
  );
}

/**
 * 把续付 claim 的确定性失败映射成界面可区分的工作流错误。三种情况都发生在任何 provider 调用之前、
 * 本地 action 已终结，所以都是「本次未收款」：占用中（可稍后重试 / 请主管核对）、
 * 服务端未放开该通道（改用现金或其他方式）、占用信息不一致（须主管查看审计记录）。
 */
function deterministicClaimWorkflowError(
  deterministic: "ClaimBusy" | "ClaimMismatch" | "PaymentMethodUnsupported",
  mismatchMessage: string,
): InstallmentWorkflowError {
  if (deterministic === "ClaimMismatch") {
    return workflowError("claim-review-required", mismatchMessage);
  }
  if (deterministic === "PaymentMethodUnsupported") {
    return workflowError(
      "payment-method-unsupported",
      "Card installment repayment is not supported by this server.",
    );
  }
  return workflowError("claim-busy", "Another repayment claim is active.");
}

/** 服务端通道名归一：anz / linkly-cloud 都算 linkly（对齐服务端 NormalizeFamily）。 */
/** 现金与手动刷卡共用“先登记 claim、再由收银员确认”的两阶段；其余续付返回 null。 */
type CollectedRepaymentKind = "cash" | "manual-card";

function collectedKindOf(
  persisted: PersistedInstallmentAction,
): CollectedRepaymentKind | null {
  const action = persisted.action;
  if (action.kind !== "repayment") return null;
  if (action.method === "cash") return "cash";
  if (
    action.method === "card" &&
    persisted.command.kind !== "cancel-refund" &&
    persisted.command.cardProvider === "manual-card"
  ) {
    return "manual-card";
  }
  return null;
}

/**
 * 可向通道取消的续付刷卡：只认 Square / Linkly / Zeller 的卡续付，且本机 action 仍是 ProviderPending / Unknown。
 * 手动刷卡走“准备-确认”两阶段（它没有通道可取消），代金券 / 现金 / 其它 action 一律不是。
 */
function cancellableCardProviderOf(
  persisted: PersistedInstallmentAction,
): "square" | "linkly-cloud" | "zeller" | null {
  const action = persisted.action;
  if (action.kind !== "repayment" || action.method !== "card") return null;
  if (persisted.state !== "ProviderPending" && persisted.state !== "Unknown") {
    return null;
  }
  if (persisted.command.kind === "cancel-refund") return null;
  const provider = persisted.command.cardProvider;
  return provider === "square" || provider === "linkly-cloud" || provider === "zeller"
    ? provider
    : null;
}

/** 取消刷卡续付已完成收尾（占用释放 + 本机结案）的内部信号，只在 cancelPendingCardRepayment 内部使用。 */
class CardRepaymentCancelledSignal extends Error {
  public constructor() {
    super("Card repayment was cancelled with provider proof of no charge.");
    this.name = "CardRepaymentCancelledSignal";
  }
}

function collectedProviderName(kind: CollectedRepaymentKind): string {
  return kind === "cash" ? "cash" : "manual-card";
}

function cardProviderFamily(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  // 服务端把 manual-card / manualcard 归为 manual 族（与 InstallmentCardRepaymentProviders.NormalizeFamily 一致）。
  if (normalized === "linkly-cloud" || normalized === "anz") return "linkly";
  if (normalized === "manual-card" || normalized === "manualcard") return "manual";
  return normalized;
}

function repaymentClaimDeterministicFailure(
  error: unknown,
): "ClaimBusy" | "ClaimMismatch" | "PaymentMethodUnsupported" | null {
  if (!(error instanceof HbposApiError)) return null;
  const code = error.code?.trim().toUpperCase();
  if (
    error.status === 400 &&
    code === "INSTALLMENT_REPAYMENT_PAYMENT_METHOD_UNSUPPORTED"
  ) {
    return "PaymentMethodUnsupported";
  }
  if (error.status !== 409) return null;
  if (code === "INSTALLMENT_REPAYMENT_BUSY") return "ClaimBusy";
  if (code === "INSTALLMENT_REPAYMENT_CLAIM_MISMATCH") {
    return "ClaimMismatch";
  }
  return null;
}

function repaymentClaimCreateAmbiguous(error: unknown): boolean {
  return (
    error instanceof HbposApiError &&
    (error.kind === "transport" ||
      (error.status !== undefined && error.status >= 500))
  );
}

function repaymentClaimLocalMismatch(error: unknown): boolean {
  return (
    error instanceof InstallmentWorkflowError && error.code === "conflict"
  );
}

function deviceCodeForScope(
  scope: InstallmentDeviceScope,
  terminal: TerminalScope,
): string | null {
  if (scope === "store") return null;
  if (scope === "device") return terminal.deviceCode;
  throw workflowError("conflict", "Installment device scope is invalid.");
}

function workflowError(
  code: ConstructorParameters<typeof InstallmentWorkflowError>[0],
  message: string,
): InstallmentWorkflowError {
  return new InstallmentWorkflowError(code, message);
}

function normalizeTerminal(terminal: TerminalScope): TerminalScope {
  return Object.freeze({
    storeCode: requiredText(terminal.storeCode, "store code"),
    deviceCode: requiredText(terminal.deviceCode, "device code"),
  });
}

function runtimeId(
  input: Pick<ProductionInstallmentRuntimeDependencies, "createId">,
): string {
  return runtimeUuid(input.createId(), "runtime action id");
}

function runtimeIso(
  input: Pick<ProductionInstallmentRuntimeDependencies, "nowIso">,
): string {
  const value = requiredText(input.nowIso(), "runtime timestamp");
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error("runtime timestamp must be an ISO timestamp.");
  }
  return new Date(timestamp).toISOString();
}

function runtimeUuid(value: string, label: string): string {
  const normalized = requiredText(value, label).toLowerCase();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      normalized,
    )
  ) {
    throw new Error(`${label} must be a UUID.`);
  }
  return normalized;
}

function recoveryUuid(value: string, label: string): string {
  try {
    return runtimeUuid(value, label);
  } catch {
    throw paymentRecoveryError(`${label} is invalid.`);
  }
}

function recoveryText(value: string, label: string): string {
  try {
    return requiredText(value, label);
  } catch {
    throw paymentRecoveryError(`${label} is invalid.`);
  }
}

function requiredText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

function optionalText(value: string | null): string | null {
  const normalized = value?.trim() ?? "";
  return normalized.length === 0 ? null : normalized;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return value;
}

/**
 * 适配器已声明「失败发生在任何 provider 调用与计划落库之前」。只认这个显式标记：
 * 缺失 / 为 false（含普通网络错误）一律视为无法证明，保持 Unknown 交恢复流程。
 */
function isProviderUntouchedFailure(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, "providerUntouched") === true;
}

function paymentRecoveryError(message: string): InstallmentWorkflowError {
  return workflowError("payment-recovery-required", message);
}

/**
 * 现金付款时，把顾客递来的金额和找零（实收 − 入账金额）附到付款命令上，随请求带给服务端供分期小票打印。
 * 只是小票上的辅助信息：不是现金、没有实收（旧版动作）、或实收小于入账金额时原样返回，不影响收款。
 */
function withCashSettlement(
  payment: InstallmentPaymentCommand,
  cashTenderedCents: number | undefined,
): InstallmentPaymentCommand {
  if (
    payment.method !== "cash" ||
    cashTenderedCents === undefined ||
    !Number.isSafeInteger(cashTenderedCents) ||
    cashTenderedCents < payment.amountCents
  ) {
    return payment;
  }
  return Object.freeze({
    ...payment,
    cashTenderedCents,
    cashChangeCents: cashTenderedCents - payment.amountCents,
  });
}

function paymentCommandMetadata(
  input: Pick<
    InstallmentWorkflowCreateInput,
    "method" | "downPaymentCents" | "cardProvider" | "cashTenderedCents"
  > |
    Pick<
      InstallmentWorkflowRepaymentInput,
      "method" | "amountCents" | "cardProvider" | "cashTenderedCents"
    >,
): Readonly<{
  cardProvider?: InstallmentCardProvider;
  cashTenderedCents?: number;
}> {
  const amountCents =
    "downPaymentCents" in input
      ? input.downPaymentCents
      : input.amountCents;
  if (input.method === "card") {
    if (
      input.cashTenderedCents !== undefined ||
      (input.cardProvider !== undefined &&
        input.cardProvider !== "square" &&
        input.cardProvider !== "linkly-cloud" &&
        input.cardProvider !== "zeller" &&
        // 手动刷卡只用于续付（input 带 amountCents）；创建分期的首付不接受。
        !(input.cardProvider === "manual-card" && !("downPaymentCents" in input)))
    ) {
      throw workflowError("conflict", "Installment card provider is invalid.");
    }
    // 中文注释：Zeller 不收低于 1.00 澳元的款。必须在登记中央续付占用之前拦下（与 WPF 一致），
    // 否则占用登记了、刷卡机却不会收，只能白白走一遍释放。页面已先拦一道，这里防绕过。
    if (
      input.cardProvider === "zeller" &&
      amountCents < ZELLER_MINIMUM_PURCHASE_CENTS
    ) {
      throw workflowError(
        "conflict",
        "Zeller card payments must be at least AUD 1.00.",
      );
    }
    return input.cardProvider === undefined
      ? Object.freeze({})
      : Object.freeze({ cardProvider: input.cardProvider });
  }
  if (input.method === "cash") {
    if (input.cardProvider !== undefined) {
      throw workflowError("conflict", "Installment cash selection is invalid.");
    }
    if (input.cashTenderedCents === undefined) return Object.freeze({});
    const cashTenderedCents = positiveInteger(
      input.cashTenderedCents,
      "cash tendered amount",
    );
    if (cashTenderedCents < amountCents) {
      throw workflowError("conflict", "Installment cash amount is invalid.");
    }
    return Object.freeze({ cashTenderedCents });
  }
  if (
    input.cardProvider !== undefined ||
    input.cashTenderedCents !== undefined
  ) {
    throw workflowError("conflict", "Installment voucher selection is invalid.");
  }
  return Object.freeze({});
}

function createActionKey(
  input: InstallmentWorkflowCreateInput,
  fingerprint: string,
): string {
  return JSON.stringify({
    kind: "create",
    cartFingerprint: fingerprint,
    draftRevision: input.draftRevision,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    note: input.note,
    downPaymentCents: input.downPaymentCents,
    method: input.method,
    cardProvider: input.cardProvider,
    cashTenderedCents: input.cashTenderedCents,
  });
}

function repaymentActionKey(input: InstallmentWorkflowRepaymentInput): string {
  return JSON.stringify({
    kind: "repayment",
    installmentGuid: input.installmentGuid,
    amountCents: input.amountCents,
    method: input.method,
    cardProvider: input.cardProvider,
    cashTenderedCents: input.cashTenderedCents,
  });
}

function cancelActionKey(input: Readonly<{
  installmentGuid: string;
  reason: string | null;
  refundMode: InstallmentCancelRefundMode;
}>): string {
  // 中文注释：退款方式纳入意图原材料，同一单换退款方式即为不同意图。
  return JSON.stringify({
    kind: "cancel-refund",
    installmentGuid: input.installmentGuid,
    reason: input.reason,
    refundMode: input.refundMode,
  });
}

function isVoucherRefundReference(reference: string | null): boolean {
  const prefix = "VOUCHER_REFUND:";
  return (
    typeof reference === "string" &&
    reference.startsWith(prefix) &&
    reference.slice(prefix.length).trim().length > 0
  );
}
