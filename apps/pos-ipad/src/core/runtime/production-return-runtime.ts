import type { AuditActorSnapshot } from "@hb/pos-domain/core/contracts/audit-actor";
import {
  CurrentCashierSession,
  type TrustedCashierLease,
  type TrustedCashierSession,
} from "./current-cashier-session";
import type { ReturnFulfilmentRuntime } from "./return-fulfilment-runtime";
import type { PaymentAcknowledgementRuntimePort } from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";

import {
  normalizeLineSyncProvenance,
  type LineSyncProvenance,
} from "@hb/pos-domain/core/contracts/line-sync-provenance";
import type { PosDatabase } from "@/core/db/pos-database";
import {
  reportTakeover,
  type TakeoverReporter,
} from "@/core/logging/takeover-log";
import type {
  PosRepositoryBundle,
  SensitivePayloadEncryptor,
} from "@/core/db/sqlite-repositories";
import type { ReturnRecoveryCenterEntry } from "@/features/returns/return-recovery-center-entry";
import type { UpdateOperationLeasePort } from "@/features/app-updates/update-transition-lease-coordinator";
import {
  OperationAuthorizationService,
  type AuthorizedOperationContext,
  type OperationAuthorizationRequest,
  type OperationAuthorizationResult,
} from "@/features/operation-authorization";
import {
  DurableReturnExecutionOrchestrator,
  type ReturnSupervisorResolutionPort,
  type DurableOfflineCashRefundPort,
  type DurableOnlineReturnRefundPort,
  type DurableReturnAllocation,
  type DurableReturnLine,
  type DurableReturnRecoveryAction,
  type ReturnExecutionLedgerPort,
  type ReturnRecoveryListPort,
  type ReturnRecoveryScope,
  type ReturnTrustedIdentityPort,
  type TrustedReturnIdentity,
} from "@hb/pos-domain/features/returns/adapters/durable-return-execution-orchestrator";
import {
  CanonicalReturnFingerprint,
  CatalogLocalReturnAdapter,
  DurableCapacityVaultAdapter,
  OrderRepositoryLocalReturnLookup,
  ReturnLineMaterialCache,
} from "@/features/returns/adapters/production-return-support";
import {
  ReturnLookupAdapter,
  type ReturnHistoryApiPort,
  type SquareOfflineRefundPort,
} from "@/features/returns/adapters/return-lookup-adapter";
import {
  observeReturnPort,
  type ReturnDiagnosticReporter,
} from "@/features/returns/diagnostics/return-diagnostics";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import {
  ReturnFeatureError,
  type NoReceiptReturnItem,
  type ReceiptReturnContext,
  type ReceiptReturnLine,
  type ReturnRefundLine,
} from "@hb/pos-domain/features/returns/return-domain";
import {
  ReturnPresenter,
} from "@hb/pos-domain/features/returns/return-presenter";
import {
  ReturnWorkflow,
  type ReturnConnectivityPort,
  type ReturnExecutionCommand,
  type ReturnExecutionOutcome,
  type ReturnExecutionPort,
  type ReturnLookupPort,
  type ReturnWorkflowOptions,
  type ReturnRecoveryHydration,
  type ReturnSupervisorResolutionAuthorization,
  type ReturnSupervisorResolutionCommand,
  type ReturnWorkflowSnapshot,
} from "@hb/pos-domain/features/returns/return-workflow";

export const POS_RETURN_PERMISSIONS = Object.freeze({
  view: "Permissions.PosTerminal.Returns.View",
  addReceiptLine: "Permissions.PosTerminal.Returns.AddReceiptLine",
  addNoReceiptItem:
    "Permissions.PosTerminal.Returns.AddNoReceiptItem",
  confirm: "Permissions.PosTerminal.Returns.Confirm",
});

export interface PosReturnAuthorizationPort {
  activateRequestingCashier(
    identity: Parameters<
      OperationAuthorizationService["activateRequestingCashier"]
    >[0],
  ): void;
  authorizeAndRun<T>(
    input: OperationAuthorizationRequest,
    operation: (
      context: AuthorizedOperationContext,
    ) => T | Promise<T>,
  ): Promise<OperationAuthorizationResult<T>>;
}

export type PosReturnRuntimeService = Readonly<{
  /**
   * View 也遵循 WPF 主管覆盖流程；拒绝时 Promise 失败且绝不构造 presenter。
   */
  createPresenter(): Promise<ReturnPresenter>;
  /** route 只能读取同一可信收银员作用域下的脱敏布尔信号。 */
  hasRecoveryRequired(): Promise<boolean>;
  /**
   * 恢复中心「退货」分组专用的只读列表：本机（店 + 设备）未结的退货，脱敏投影。
   * 只要求有效的收银员会话，不要求 Returns.View 主管覆盖——它不执行任何退款 / 结案动作，
   * 真正的恢复与结案仍在退货页（createPresenter，会按 hydration 恢复并走完整授权）。
   * 旧测试替身可不提供。
   */
  listUnfinishedForRecoveryCenter?(): Promise<
    readonly ReturnRecoveryCenterEntry[]
  >;
}>;

export type ProductionReturnRuntimeDependencies = Readonly<{
  database: Pick<
    PosDatabase,
    | "catalogSnapshots"
    | "returnCapacityVault"
    | "returnExecutionLedger"
  > &
    /** 缺省时退货查单不合并本机未同步的退货（测试替身可不提供）。 */
    Partial<Pick<PosDatabase, "localReturnRecords">>;
  repositories: Pick<PosRepositoryBundle, "orders">;
  encryptor: SensitivePayloadEncryptor;
  currentCashier: CurrentCashierSession;
  terminal: Readonly<{ storeCode: string; deviceCode: string }>;
  authorization: PosReturnAuthorizationPort;
  historyApi: ReturnHistoryApiPort;
  connectivity: ReturnConnectivityPort;
  cashRefund: DurableOfflineCashRefundPort;
  onlineRefund: DurableOnlineReturnRefundPort;
  fulfilment: Pick<
    ReturnFulfilmentRuntime,
    "materializeAction" | "drainPending"
  >;
  /** 同一 payment_attempts durable ACK 队列；未配置时保留既有退货行为。 */
  acknowledgements?: PaymentAcknowledgementRuntimePort | undefined;
  /** 退款结果未知的主管结案落点；缺省时该端不开放结案（失败关闭，仍只能重试恢复）。 */
  supervisorResolution?: ReturnSupervisorResolutionPort | undefined;
  /** 主管结案后补发后端会话 supervisorResolved ACK；失败只留队列，不影响结案结果。 */
  supervisorAcknowledgements?: Readonly<{ drain(): Promise<unknown> }> | undefined;
  /** 本机此刻是否启用着 Zeller 刷卡通道；缺省时 Zeller 原付款只能代替退款。 */
  zellerOriginalRefundAvailable?: (() => boolean) | undefined;
  /** POS API 断线时能不能直接退回 Square 原卡；缺省时断线只能代替退款。 */
  squareOfflineRefund?: SquareOfflineRefundPort | undefined;
  /**
   * 我们的服务器此刻连不连得上；缺省按连得上处理。
   * 设备有网络但服务器断开时，退款代金券签发不了，要在写退货账本之前拦下。
   */
  isServerReachable?: (() => boolean) | undefined;
  /**
   * 退货各端口抛错 / 返回「未知」时的原始异常诊断（执行器会把它们吞成「结果未知」）；缺省时静默，
   * 不影响退货流程。
   */
  reportDiagnostic?: ReturnDiagnosticReporter | undefined;
  /**
   * 另一位收银员接手恢复 / 结案时写一条中心日志（return.takeover）；缺省时静默，不影响流程。
   */
  reportTakeover?: TakeoverReporter | undefined;
  sha256Hex(material: string): Promise<string>;
  createId(): string;
  nowIso(): string;
  operationLease?: UpdateOperationLeasePort;
}>;

export type ProductionReturnRecoveryProbeDependencies = Readonly<{
  database: Pick<PosDatabase, "returnExecutionLedger">;
  encryptor: SensitivePayloadEncryptor;
  currentCashier: CurrentCashierSession;
  terminal: Readonly<{ storeCode: string; deviceCode: string }>;
  createId(): string;
}>;

export type ProductionReturnRecoveryProbe = Readonly<{
  hasRecoveryRequired(): Promise<boolean>;
  /** 同 PosReturnRuntimeService.listUnfinishedForRecoveryCenter；退货运行时不可用时组合根也能汇总角标。 */
  listUnfinishedForRecoveryCenter(): Promise<
    readonly ReturnRecoveryCenterEntry[]
  >;
}>;

export class PosReturnRuntimeError extends Error {
  public constructor(
    public readonly code:
      | "RETURN_VIEW_FORBIDDEN"
      | "RETURN_SESSION_UNAVAILABLE"
      | "RETURN_RECOVERY_STATE_INVALID",
  ) {
    super(code);
    this.name = "PosReturnRuntimeError";
  }
}

/**
 * 设置与更新门禁只读取当前终端的退货恢复布尔值；不依赖主管授权、history API
 * 或完整退货 feature 是否可用，ledger 异常继续上抛给调用方 fail closed。
 */
export function createProductionReturnRecoveryProbe(
  input: ProductionReturnRecoveryProbeDependencies,
): ProductionReturnRecoveryProbe {
  const terminal = Object.freeze({
    storeCode: requiredText(input.terminal.storeCode),
    deviceCode: requiredText(input.terminal.deviceCode),
  });
  const ledger = input.database.returnExecutionLedger(input.encryptor, {
    createTenderGuid: () => runtimeId(input),
    createAuditEventId: () => runtimeId(input),
  });
  return createScopedReturnRecoveryProbe(
    ledger,
    input.currentCashier,
    terminal,
  );
}

type PendingPresenterCreation = Readonly<{
  epoch: number;
  promise: Promise<ReturnPresenter>;
}>;

/**
 * 生产退货组合根只公开 presenter factory 与恢复布尔值。SQL ledger、容量 Vault、
 * provider adapter、主管授权键及完整行材料全部留在闭包内。
 */
export function createProductionReturnRuntime(
  input: ProductionReturnRuntimeDependencies,
): PosReturnRuntimeService {
  const terminal = Object.freeze({
    storeCode: requiredText(input.terminal.storeCode),
    deviceCode: requiredText(input.terminal.deviceCode),
  });
  const localOrders = new OrderRepositoryLocalReturnLookup(
    input.repositories.orders,
  );
  const localCatalog = new CatalogLocalReturnAdapter(
    input.database.catalogSnapshots(),
  );
  const capacityVault = new DurableCapacityVaultAdapter({
    vault: input.database.returnCapacityVault(input.encryptor),
    createOpaqueId: () => runtimeId(input),
    nowIso: input.nowIso,
  });
  // 生产入口必须取得 PosDatabase 暴露的 SQLCipher ledger，而不是进程内替代品。
  const ledger: ReturnExecutionLedgerPort & ReturnRecoveryListPort =
    input.database.returnExecutionLedger(input.encryptor, {
      createTenderGuid: () => runtimeId(input),
      createAuditEventId: () => runtimeId(input),
    });
  const recoveryProbe = createScopedReturnRecoveryProbe(
    ledger,
    input.currentCashier,
    terminal,
  );

  let pendingCreation: PendingPresenterCreation | null = null;

  const service: PosReturnRuntimeService = Object.freeze({
    createPresenter(): Promise<ReturnPresenter> {
      let lease: TrustedCashierLease;
      let session: TrustedCashierSession;
      try {
        lease = input.currentCashier.createLease();
        session = requireScopedLease(lease, terminal);
      } catch {
        return Promise.reject(
          new PosReturnRuntimeError("RETURN_SESSION_UNAVAILABLE"),
        );
      }
      activateAuthorization(input.authorization, session);

      if (pendingCreation?.epoch === session.epoch) {
        return pendingCreation.promise;
      }

      const viewActionId = runtimeId(input);
      let entry: PendingPresenterCreation | null = null;
      const promise = (async () => {
        // 先让 entry 完成赋值，保证同步抛错也能精确清理本次 in-flight。
        await Promise.resolve();
        try {
          const result = await input.authorization.authorizeAndRun(
            permissionRequest(
              viewActionId,
              POS_RETURN_PERMISSIONS.view,
              "open-returns",
            ),
            () => {
              assertRuntimeLease(lease, terminal);
              return true;
            },
          );
          if (!result.authorized) {
            throw new PosReturnRuntimeError("RETURN_VIEW_FORBIDDEN");
          }
          assertRuntimeLease(lease, terminal);
          const recovery = await loadScopedRecovery(
            ledger,
            lease,
            terminal,
          );
          return createPresenterForLease({
            input,
            terminal,
            lease,
            ledger,
            localOrders,
            localCatalog,
            capacityVault,
            recovery,
          });
        } finally {
          if (entry && pendingCreation === entry) {
            pendingCreation = null;
          }
        }
      })();
      entry = Object.freeze({ epoch: session.epoch, promise });
      pendingCreation = entry;
      return promise;
    },

    async hasRecoveryRequired(): Promise<boolean> {
      return recoveryProbe.hasRecoveryRequired();
    },

    listUnfinishedForRecoveryCenter() {
      return recoveryProbe.listUnfinishedForRecoveryCenter();
    },
  });

  return service;
}

function createScopedReturnRecoveryProbe(
  ledger: ReturnRecoveryListPort,
  currentCashier: CurrentCashierSession,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): ProductionReturnRecoveryProbe {
  return Object.freeze({
    async hasRecoveryRequired(): Promise<boolean> {
      const lease = currentCashier.createLease();
      const before = requireScopedLease(lease, terminal);
      const recoverable = await ledger.listRecoverable(
        recoveryScope(before),
      );
      requireScopedLease(lease, terminal);
      if (recoverable.length > 1) {
        throw new PosReturnRuntimeError(
          "RETURN_RECOVERY_STATE_INVALID",
        );
      }
      return recoverable.length === 1;
    },

    async listUnfinishedForRecoveryCenter(): Promise<
      readonly ReturnRecoveryCenterEntry[]
    > {
      // 无会话时统一抛 RETURN_SESSION_UNAVAILABLE（与 createPresenter 一致），不读账本。
      let lease: TrustedCashierLease;
      try {
        lease = currentCashier.createLease();
      } catch {
        throw new PosReturnRuntimeError("RETURN_SESSION_UNAVAILABLE");
      }
      const before = requireScopedLease(lease, terminal);
      const recoverable = await ledger.listRecoverable(
        recoveryScope(before),
      );
      // 读完再核一次会话：期间换了收银员 / 锁屏则整次读取作废，不把旧会话的结果交给新会话。
      const after = requireScopedLease(lease, terminal);
      // 同一台机器唯一索引保证最多一笔未结退货；出现多条按既有约定失败关闭。
      if (recoverable.length > 1) {
        throw new PosReturnRuntimeError("RETURN_RECOVERY_STATE_INVALID");
      }
      return Object.freeze(
        recoverable.map((recovery) =>
          toRecoveryCenterEntry(recovery, after.cashierId),
        ),
      );
    },
  });
}

/** 把账本里的未结退货压成恢复中心可展示的脱敏投影。 */
function toRecoveryCenterEntry(
  recovery: DurableReturnRecoveryAction,
  currentCashierId: string,
): ReturnRecoveryCenterEntry {
  return Object.freeze({
    displayId: recovery.actionId.slice(-8),
    initiatorName: recovery.initiator?.cashierName ?? null,
    initiatedByCurrentCashier:
      recovery.initiator?.cashierId === currentCashierId,
    totalRefundCents: recovery.totalRefundCents,
    status: recovery.status,
  });
}

type PresenterFactoryContext = Readonly<{
  input: ProductionReturnRuntimeDependencies;
  terminal: Readonly<{ storeCode: string; deviceCode: string }>;
  lease: TrustedCashierLease;
  ledger: ReturnExecutionLedgerPort & ReturnRecoveryListPort;
  localOrders: ConstructorParameters<typeof ReturnLookupAdapter>[0]["localOrders"];
  localCatalog: ConstructorParameters<typeof ReturnLookupAdapter>[0]["localCatalog"];
  capacityVault: ConstructorParameters<typeof ReturnLookupAdapter>[0]["capacityVault"];
  recovery: DurableReturnRecoveryAction | null;
}>;

function createPresenterForLease(
  context: PresenterFactoryContext,
): ReturnPresenter {
  const { input, terminal, lease } = context;
  const materialCache = new ReturnLineMaterialCache();
  const collector = new PresenterReturnMaterialCollector(
    materialCache,
    () => runtimeId(input),
  );
  const lookup = new CollectingReturnLookup(
    new ReturnLookupAdapter({
      storeCode: terminal.storeCode,
      historyApi: input.historyApi,
      localOrders: context.localOrders,
      localCatalog: context.localCatalog,
      capacityVault: context.capacityVault,
      localReturnRecords: input.database.localReturnRecords?.(),
      zellerOriginalRefundAvailable: input.zellerOriginalRefundAvailable,
      squareOfflineRefund: input.squareOfflineRefund,
      createOpaqueId: () => runtimeId(input),
    }),
    collector,
  );
  const assertActive = () =>
    assertWorkflowLease(lease, terminal);
  const identity = new LeaseBoundReturnIdentity(
    lease,
    terminal,
  );
  // 诊断旁路：执行器会把端口抛出的异常吞成「结果未知」，这里在它吞掉之前先把原始异常上报，再原样抛出。
  const report = input.reportDiagnostic;
  const orchestrator = new DurableReturnExecutionOrchestrator({
    ledger: observeReturnPort("ledger", context.ledger, report),
    trustedIdentity: identity,
    cashRefund: observeReturnPort("cashRefund", input.cashRefund, report, {
      watchOutcome: true,
    }),
    onlineRefund: observeReturnPort("onlineRefund", input.onlineRefund, report, {
      watchOutcome: true,
    }),
    fingerprint: new CanonicalReturnFingerprint(input.sha256Hex),
    lineMaterial: observeReturnPort("lineMaterial", materialCache, report),
    createOpaqueId: () => runtimeId(input),
    nowIso: input.nowIso,
    onAllocationFinalized: (finalized) =>
      acknowledgeFinalizedReturnAllocation(
        input.acknowledgements,
        finalized.allocation,
      ),
    supervisorResolution: input.supervisorResolution
      ? observeReturnPort("supervisorResolution", input.supervisorResolution, report)
      : undefined,
    // iPad / 安卓平板：每台机器同时只允许一笔未结退货、不分收银员，所以换班后的另一位收银员
    // 也能接手恢复 / 结案（仍须 Returns.Confirm 权限）；退货单继续记在 action 冻结的原收银员名下。
    allowCrossCashierRecovery: true,
    // 新退货撞「本机已有未结退货」的唯一索引时明确提示并回到草稿，不再冻结成账本里不存在的假「未知」。
    classifyTerminalRecoveryBlocked: true,
  });
  const execution = new TakeoverReportingReturnExecution({
    delegate: observeReturnPort(
      "execution",
      new MaterializingReturnExecution({
        delegate: orchestrator,
        identity,
        collector,
        fulfilment: input.fulfilment,
        supervisorAcknowledgements: input.supervisorAcknowledgements,
      }),
      report,
      { watchOutcome: true },
    ),
    identity,
    initiator: context.recovery?.initiator ?? null,
    reporter: input.reportTakeover,
  });
  const leaseToken = runtimeId(input);
  const workflow = new AuthorizedReturnWorkflow(
    {
      // 诊断旁路：共享 ReturnWorkflow 会把查单 / 联网探测 / 主管授权端口的异常改判成固定错误码
      // （RETURN_LOOKUP_FAILED / RETURN_SUPERVISOR_REQUIRED 等），这里先上报原始异常再原样抛出。
      lookup: observeReturnPort("lookup", lookup, report),
      connectivity: observeReturnPort("connectivity", input.connectivity, report),
      supervisorAuthorization: observeReturnPort("supervisorAuthorization", {
        authorizeNoReceiptReturn: () =>
          authorizeNoReceiptReturn({
            authorization: input.authorization,
            assertActive,
            createId: () => runtimeId(input),
          }),
        ...(input.supervisorResolution
          ? {
              authorizeUnknownResolution: () =>
                authorizeUnknownResolution({
                  authorization: input.authorization,
                  assertActive,
                  createId: () => runtimeId(input),
                  requestingActor: () => requestingActorOf(identity),
                }),
            }
          : {}),
      }, report),
      sessionGuard: {
        captureLease: () => leaseToken,
        assertActive: (captured) => {
          if (captured !== leaseToken) {
            throw new ReturnFeatureError("RETURN_SESSION_EXPIRED");
          }
          assertActive();
        },
      },
      execution,
      createActionId: () => runtimeId(input),
      // 持 Returns.Confirm 的当前收银员可直接结案，不再要求第二个人（见 authorizeUnknownResolution）。
      allowSelfResolution: true,
    },
    {
      authorization: input.authorization,
      assertActive,
      createId: () => runtimeId(input),
      collector,
      isServerReachable: input.isServerReachable,
    },
  );
  if (context.recovery) {
    workflow.hydrateRecovery(
      toRecoveryHydration(context.recovery, lease.get().cashierId),
    );
  }
  return new ReturnPresenter(
    workflow,
    input.operationLease
      ? {
          // 诊断旁路：presenter 的 runExclusive 会把租约拒绝 / 意外异常吞成 RETURN_EXECUTION_FAILED。
          operationLease: observeReturnPort("operationLease", input.operationLease, report),
        }
      : {},
  );
}

type AuthorizedWorkflowDependencies = Readonly<{
  authorization: PosReturnAuthorizationPort;
  assertActive(): void;
  createId(): string;
  collector: PresenterReturnMaterialCollector;
  isServerReachable?: (() => boolean) | undefined;
}>;

/**
 * 权限拒绝必须发生在 ReturnWorkflow 的支付边界之前；否则原 workflow 会按
 * Unknown 冻结。该窄子类先完成 AddReceiptLine/Confirm，再调用 super.confirm。
 */
class AuthorizedReturnWorkflow extends ReturnWorkflow {
  private addReceiptActionId: string | null = null;
  private confirmActionId: string | null = null;
  private recoveryConfirmActionId: string | null = null;
  private authorizationInFlight:
    | Promise<ReturnExecutionOutcome>
    | null = null;
  private recoveryAuthorizationInFlight:
    | Promise<ReturnExecutionOutcome>
    | null = null;

  public constructor(
    options: ReturnWorkflowOptions,
    private readonly dependencies: AuthorizedWorkflowDependencies,
  ) {
    super(options);
  }

  public override confirm(): Promise<ReturnExecutionOutcome> {
    if (this.getSnapshot().status === "unknown") {
      return super.confirm();
    }
    if (this.authorizationInFlight) {
      return this.authorizationInFlight;
    }
    const operation = this.authorizeAndConfirm().finally(() => {
      if (this.authorizationInFlight === operation) {
        this.authorizationInFlight = null;
      }
    });
    this.authorizationInFlight = operation;
    return operation;
  }

  public override recoverUnknown(): Promise<ReturnExecutionOutcome> {
    if (this.getSnapshot().status !== "unknown") {
      return super.recoverUnknown();
    }
    if (this.recoveryAuthorizationInFlight) {
      return this.recoveryAuthorizationInFlight;
    }
    const operation = this.authorizeAndRecover().finally(() => {
      if (this.recoveryAuthorizationInFlight === operation) {
        this.recoveryAuthorizationInFlight = null;
      }
    });
    this.recoveryAuthorizationInFlight = operation;
    return operation;
  }

  public override async loadReceipt(
    query: string,
  ): Promise<ReturnWorkflowSnapshot> {
    const snapshot = await super.loadReceipt(query);
    this.rotateAuthorizationCycle();
    return snapshot;
  }

  public override beginNoReceipt(): ReturnWorkflowSnapshot {
    const snapshot = super.beginNoReceipt();
    this.dependencies.collector.reset();
    this.rotateAuthorizationCycle();
    return snapshot;
  }

  public override reset(): ReturnWorkflowSnapshot {
    const snapshot = super.reset();
    this.dependencies.collector.reset();
    this.rotateAuthorizationCycle();
    return snapshot;
  }

  /**
   * 设备有网络、但连不上我们的服务器时，退款代金券签发不了。
   * 共享工作流只看设备网络，会把这种状态当成在线：退货账本先写成「已提交」，签发失败后整笔卡成「结果未知」。
   * 所以在授权和写账本之前先看一眼退款计划，要退代金券就直接提示需要联网。
   * 退现金、退回原卡不受影响（Zeller、Square 直连的原卡退不经我们的服务器）。
   */
  private async assertVoucherRefundReachable(): Promise<void> {
    if (this.dependencies.isServerReachable?.() !== false) return;
    let needsVoucher: boolean;
    try {
      needsVoucher = (await this.previewPlan()).allocations.some(
        (allocation) => allocation.method === "voucher",
      );
    } catch {
      // 计划本身不成立（额度不足等）：交给后面的正常确认流程报原来的错误，这里不抢先改判。
      return;
    }
    if (needsVoucher) throw new ReturnFeatureError("RETURN_ONLINE_REQUIRED");
  }

  private async authorizeAndConfirm(): Promise<ReturnExecutionOutcome> {
    this.dependencies.assertActive();
    await this.assertVoucherRefundReachable();
    const snapshot = this.getSnapshot();
    const selectedReceiptLine =
      snapshot.caseKind === "receipt" &&
      snapshot.lines.some((line) => line.selectedQuantity > 0);
    if (selectedReceiptLine) {
      await this.requirePermission(
        this.addReceiptActionId ??
          (this.addReceiptActionId =
            requiredOpaque(this.dependencies.createId())),
        POS_RETURN_PERMISSIONS.addReceiptLine,
        "add-receipt-line",
        () => true,
      );
    }
    // 只有「授权已通过、super.confirm() 真的跑过」才可能是计划阶段的校验失败。
    // 主管拒绝 / 取消授权时 super.confirm() 根本没执行，必须沿用稳定 id，不能换 id 绕过拒绝结论。
    let workflowConfirmRan = false;
    try {
      return await this.requirePermission(
        this.confirmActionId ??
          (this.confirmActionId =
            requiredOpaque(this.dependencies.createId())),
        POS_RETURN_PERMISSIONS.confirm,
        "confirm-return",
        () => {
          this.dependencies.assertActive();
          workflowConfirmRan = true;
          return super.confirm();
        },
      );
    } catch (error) {
      // 计划阶段的校验类失败（需联网 / 无小票只能现金 / 额度不足等）：工作流已回到草稿，
      // 没有创建退款 actionId、没有写账本。授权服务对同一 actionId 只执行一次并复用原结果，
      // 不换新 id 的话，收银员按提示改选后重试会被原样重放同一个错误。
      // 只换 Confirm 的 id：AddReceiptLine 授权已成功，保持原 id 不必重复授权。
      if (workflowConfirmRan && this.getSnapshot().status === "draft") {
        this.confirmActionId = null;
      }
      throw error;
    }
  }

  private async authorizeAndRecover(): Promise<ReturnExecutionOutcome> {
    this.dependencies.assertActive();
    return this.requirePermission(
      this.recoveryConfirmActionId ??
        (this.recoveryConfirmActionId =
          requiredOpaque(this.dependencies.createId())),
      POS_RETURN_PERMISSIONS.confirm,
      "recover-return",
      () => {
        this.dependencies.assertActive();
        return super.recoverUnknown();
      },
    );
  }

  private async requirePermission<T>(
    actionId: string,
    permissionCode: string,
    action: string,
    operation: () => T | Promise<T>,
  ): Promise<T> {
    this.dependencies.assertActive();
    const result = await this.dependencies.authorization.authorizeAndRun(
      permissionRequest(actionId, permissionCode, action),
      () => {
        this.dependencies.assertActive();
        return operation();
      },
    );
    if (!result.authorized) {
      throw new ReturnFeatureError("RETURN_SUPERVISOR_REQUIRED");
    }
    this.dependencies.assertActive();
    return result.value;
  }

  private rotateAuthorizationCycle(): void {
    this.addReceiptActionId = null;
    this.confirmActionId = null;
    this.recoveryConfirmActionId = null;
  }
}

type NoReceiptAuthorizationContext = Readonly<{
  authorization: PosReturnAuthorizationPort;
  assertActive(): void;
  createId(): string;
}>;

async function authorizeNoReceiptReturn(
  context: NoReceiptAuthorizationContext,
): Promise<Readonly<{ authorizationKey: string }>> {
  context.assertActive();
  const result = await context.authorization.authorizeAndRun(
    permissionRequest(
      requiredOpaque(context.createId()),
      POS_RETURN_PERMISSIONS.addNoReceiptItem,
      "add-no-receipt-item",
    ),
    () => {
      context.assertActive();
      // 主管上下文和扫码票据绝不参与 grant；账本只消费独立随机不透明键。
      return Object.freeze({
        authorizationKey: requiredOpaque(context.createId()),
      });
    },
  );
  if (!result.authorized) {
    throw new ReturnFeatureError("RETURN_SUPERVISOR_REQUIRED");
  }
  context.assertActive();
  return result.value;
}

type UnknownResolutionAuthorizationContext = NoReceiptAuthorizationContext &
  Readonly<{ requestingActor(): Promise<AuditActorSnapshot> }>;

/**
 * 退款结果未知的结案授权（iPad / 安卓平板）：当前收银员持有 Returns.Confirm 就直接放行，
 * 不再要求第二个人；没有权限才走主管扫码（授权服务的常规覆盖流程）。
 * 直接放行时没有「另一位授权人」，授权人兜底为请求人自己；真实操作人仍完整写入结案记录与审计。
 * 已知风险（负责人已接受）：同一收银员既能发起又能点「确认未退款」，所以保留「先恢复、凭据与备注
 * 必填、完整日志」几道保险。
 */
async function authorizeUnknownResolution(
  context: UnknownResolutionAuthorizationContext,
): Promise<ReturnSupervisorResolutionAuthorization> {
  context.assertActive();
  const authorizationId = requiredOpaque(context.createId());
  const requestingActor = await context.requestingActor();
  const result = await context.authorization.authorizeAndRun(
    permissionRequest(
      authorizationId,
      POS_RETURN_PERMISSIONS.confirm,
      "resolve-unknown-refund",
    ),
    (authorized) => {
      context.assertActive();
      return Object.freeze({
        authorizationId,
        supervisorActor: authorized.authorizingActor ?? requestingActor,
        requestingActor,
      });
    },
  );
  if (!result.authorized) {
    throw new ReturnFeatureError("RETURN_SUPERVISOR_REQUIRED");
  }
  context.assertActive();
  return result.value;
}

async function requestingActorOf(
  identity: ReturnTrustedIdentityPort,
): Promise<AuditActorSnapshot> {
  const trusted = await identity.getTrustedIdentity();
  return Object.freeze({
    cashierId: trusted.cashierId,
    cashierName: trusted.cashierName,
    userGuid: trusted.userGuid ?? null,
  });
}

class LeaseBoundReturnIdentity implements ReturnTrustedIdentityPort {
  public constructor(
    private readonly lease: TrustedCashierLease,
    private readonly terminal: Readonly<{
      storeCode: string;
      deviceCode: string;
    }>,
  ) {}

  public async getTrustedIdentity(): Promise<TrustedReturnIdentity> {
    const session = assertWorkflowLease(this.lease, this.terminal);
    return Object.freeze({
      storeCode: session.storeCode,
      deviceCode: session.deviceCode,
      cashierId: session.cashierId,
      cashierName: session.cashierName,
      userGuid: session.userGuid,
      sessionEpoch: String(session.epoch),
    });
  }
}

type CollectedReturnMaterial =
  | Readonly<ReceiptReturnLine & { sourceKind: "receipt" }>
  | NoReceiptReturnItem;

class PresenterReturnMaterialCollector {
  private readonly materials =
    new Map<string, CollectedReturnMaterial>();
  private readonly boundPlanByAction = new Map<string, string>();

  public constructor(
    private readonly cache: ReturnLineMaterialCache,
    private readonly createId: () => string,
  ) {}

  public replaceReceipt(lines: readonly ReceiptReturnLine[]): void {
    this.materials.clear();
    for (const line of lines) {
      this.record(
        Object.freeze({
          ...line,
          sourceKind: "receipt" as const,
        }),
      );
    }
  }

  public recordNoReceipt(item: NoReceiptReturnItem): void {
    this.record(Object.freeze({ ...item }));
  }

  public reset(): void {
    this.materials.clear();
  }

  /**
   * lookup 的完整非敏感展示材料只在此转成 durable line；workflow plan 本身
   * 不含名称、lookupCode 与单价，执行边界不得补猜。
   */
  public bindAction(
    command: ReturnExecutionCommand,
    identity: TrustedReturnIdentity,
  ): void {
    const actionId = requiredOpaque(command.actionId);
    const planSignature = JSON.stringify(command.plan);
    const existing = this.boundPlanByAction.get(actionId);
    if (existing !== undefined) {
      if (existing !== planSignature) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      return;
    }

    const lines = command.plan.lines.map((line) =>
      this.toDurableLine(line),
    );
    const workflowId = requiredOpaque(this.createId());
    this.cache.record({ workflowId, identity, lines });
    this.cache.bindAction({
      workflowId,
      actionId,
      identity,
      plan: command.plan,
    });
    this.boundPlanByAction.set(actionId, planSignature);
  }

  private record(material: CollectedReturnMaterial): void {
    const sourceKey = requiredOpaque(material.returnSourceKey);
    if (this.materials.has(sourceKey)) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    this.materials.set(sourceKey, material);
  }

  private toDurableLine(line: ReturnRefundLine): DurableReturnLine {
    const material = this.materials.get(line.returnSourceKey);
    if (!material || material.sourceKind !== line.sourceKind) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    assertMaterialIdentity(line, material);
    const amountCents = selectedMaterialAmount(line.quantity, material);
    if (line.signedAmountCents !== -amountCents) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    return Object.freeze({
      // 同一 presenter reset 后可能再次退同一 source；每个 durable action
      // 必须取得新的 lineId，不能复用上一次已落库的主键。
      lineId: requiredOpaque(this.createId()),
      selectionKey: material.selectionKey,
      sourceKind: material.sourceKind,
      returnSourceKey: material.returnSourceKey,
      originalOrderGuid:
        material.sourceKind === "receipt"
          ? material.originalOrderGuid
          : null,
      originalOrderDetailGuid:
        material.sourceKind === "receipt"
          ? material.originalOrderDetailGuid
          : null,
      productCode: material.productCode,
      itemNumber: material.itemNumber,
      lookupCode: material.lookupCode,
      displayName: material.displayName,
      quantity: line.quantity,
      unitRefundCents: material.unitRefundCents,
      signedAmountCents: line.signedAmountCents,
      availableQuantity:
        material.sourceKind === "receipt"
          ? material.availableQuantity
          : null,
      remainingAmountCents:
        material.sourceKind === "receipt"
          ? material.remainingAmountCents
          : null,
      syncProvenance: normalizeReturnLineSyncProvenance(
        material.syncProvenance,
      ),
    });
  }
}

class CollectingReturnLookup implements ReturnLookupPort {
  public constructor(
    private readonly delegate: ReturnLookupPort,
    private readonly collector: PresenterReturnMaterialCollector,
  ) {}

  public async lookupReceipt(
    query: string,
  ): Promise<ReceiptReturnContext | null> {
    const context = await this.delegate.lookupReceipt(query);
    if (context) this.collector.replaceReceipt(context.lines);
    return context;
  }

  public async lookupNoReceiptProduct(
    query: string,
  ): Promise<NoReceiptReturnItem | null> {
    const item = await this.delegate.lookupNoReceiptProduct(query);
    if (item) this.collector.recordNoReceipt(item);
    return item;
  }

  public async createNoReceiptOpenItem(input: Readonly<{
    displayName: string;
    unitRefundCents: number;
  }>): Promise<NoReceiptReturnItem | null> {
    const item = await this.delegate.createNoReceiptOpenItem(input);
    if (item) this.collector.recordNoReceipt(item);
    return item;
  }
}

/**
 * 另一位收银员接手恢复 / 结案时，在委托执行前写一条 return.takeover 中心日志。
 * 只做旁路上报，不改变执行结果；上报自身失败被吞掉。原收银员 = 账本里冻结的发起人。
 */
class TakeoverReportingReturnExecution implements ReturnExecutionPort {
  public constructor(
    private readonly options: Readonly<{
      delegate: ReturnExecutionPort;
      identity: ReturnTrustedIdentityPort;
      initiator: Readonly<{ cashierId: string; cashierName: string }> | null;
      reporter: TakeoverReporter | undefined;
    }>,
  ) {}

  public execute(
    command: ReturnExecutionCommand,
  ): Promise<ReturnExecutionOutcome> {
    return this.options.delegate.execute(command);
  }

  public async recover(input: Readonly<{
    actionId: string;
    recoveryKey: string | null;
  }>): Promise<ReturnExecutionOutcome> {
    await this.reportIfTakeover(input.actionId, "recover");
    return this.options.delegate.recover(input);
  }

  public async resolveUnknown(
    command: ReturnSupervisorResolutionCommand,
  ): Promise<ReturnExecutionOutcome> {
    const delegate = this.options.delegate;
    if (!delegate.resolveUnknown) {
      throw new ReturnFeatureError("RETURN_SUPERVISOR_RESOLUTION_UNSUPPORTED");
    }
    await this.reportIfTakeover(command.actionId, `resolve:${command.finding}`);
    return delegate.resolveUnknown(command);
  }

  private async reportIfTakeover(actionId: string, stage: string): Promise<void> {
    const initiator = this.options.initiator;
    if (!initiator || !this.options.reporter) return;
    try {
      const current = await this.options.identity.getTrustedIdentity();
      if (current.cashierId === initiator.cashierId) return;
      reportTakeover(this.options.reporter, {
        domain: "return",
        stage,
        actionId,
        takeoverCashierId: current.cashierId,
        initiatorCashierId: initiator.cashierId,
      });
    } catch {
      // 中文注释：取身份失败（如会话已失效）时交给后续执行流程统一报错，这里不重复处理。
    }
  }
}

type MaterializingExecutionOptions = Readonly<{
  delegate: ReturnExecutionPort & Readonly<{
    resolveUnknown?(
      command: ReturnSupervisorResolutionCommand,
    ): Promise<ReturnExecutionOutcome>;
  }>;
  supervisorAcknowledgements?: Readonly<{ drain(): Promise<unknown> }> | undefined;
  identity: ReturnTrustedIdentityPort;
  collector: PresenterReturnMaterialCollector;
  fulfilment: Pick<
    ReturnFulfilmentRuntime,
    "materializeAction" | "drainPending"
  >;
}>;

class MaterializingReturnExecution implements ReturnExecutionPort {
  public constructor(
    private readonly options: MaterializingExecutionOptions,
  ) {}

  public async execute(
    command: ReturnExecutionCommand,
  ): Promise<ReturnExecutionOutcome> {
    const identity =
      await this.options.identity.getTrustedIdentity();
    this.options.collector.bindAction(command, identity);
    const outcome = await this.options.delegate.execute(command);
    if (outcome.status === "completed") {
      await bestEffortFulfilment(
        this.options.fulfilment,
        command.actionId,
      );
    }
    return outcome;
  }

  public async recover(input: Readonly<{
    actionId: string;
    recoveryKey: string | null;
  }>): Promise<ReturnExecutionOutcome> {
    const outcome = await this.options.delegate.recover(input);
    if (outcome.status === "completed") {
      await bestEffortFulfilment(
        this.options.fulfilment,
        input.actionId,
      );
    }
    return outcome;
  }

  public async resolveUnknown(
    command: ReturnSupervisorResolutionCommand,
  ): Promise<ReturnExecutionOutcome> {
    const delegate = this.options.delegate;
    if (!delegate.resolveUnknown) {
      throw new ReturnFeatureError("RETURN_SUPERVISOR_RESOLUTION_UNSUPPORTED");
    }
    const outcome = await delegate.resolveUnknown(command);
    if (outcome.status === "completed") {
      // provider 真实结果优先：结案前的恢复发现退款其实已批准并完成了退货。
      await bestEffortFulfilment(this.options.fulfilment, command.actionId);
    }
    try {
      // 结论已耐久；补发后端会话 ACK 失败只留队列，打开恢复中心/冷启动时继续重试。
      await this.options.supervisorAcknowledgements?.drain();
    } catch (error) {
      // 队列保留，不翻转结案结果。
      reportSwallowedError({
        area: "return",
        action: "drain-supervisor-acknowledgements",
        error,
        context: { actionId: command.actionId },
      });
    }
    return outcome;
  }
}

async function acknowledgeFinalizedReturnAllocation(
  acknowledgements: PaymentAcknowledgementRuntimePort | undefined,
  allocation: Pick<
    DurableReturnAllocation,
    "durableAttemptId" | "externalAttemptKind"
  >,
): Promise<boolean> {
  const durableAttemptId = allocation.durableAttemptId;
  if (!acknowledgements || durableAttemptId === null) return true;
  // 中文注释：ACK 服务按 attemptId 去「支付账本」取记录。只有 payment-provider 的
  // attempt 在那里；在线现金退款是 hbpos-api attempt，只存在于 return_api_attempts，
  // 配了 Linkly 环境（有 ACK 服务）时去支付账本查必抛 NotFound，会被下面的 catch
  // 当成「ACK 未完成」，整笔现金退款被判 Unknown 且恢复必再失败。它们没有通道 ACK，直接放行。
  if (allocation.externalAttemptKind !== "payment-provider") return true;
  try {
    const result = await acknowledgements.acknowledge(durableAttemptId);
    // 中文注释：Square 等非 Linkly attempt 会明确返回 pending=false，不能因它们
    // 没有 ACK marker 阻塞退款。只有 Linkly durable pending 才暂停下一笔退款。
    return result.pending === false;
  } catch (error) {
    // ACK 失败会让这笔退款被判「结果未知」、卡住收银员：记下原始异常。
    reportSwallowedError({
      area: "return",
      action: "acknowledge-allocation",
      error,
      level: "Error",
      context: { durableAttemptId },
    });
    return false;
  }
}

async function bestEffortFulfilment(
  fulfilment: Pick<
    ReturnFulfilmentRuntime,
    "materializeAction" | "drainPending"
  >,
  actionId: string,
): Promise<void> {
  try {
    await fulfilment.materializeAction(actionId);
  } catch (error) {
    // 履约失败只保留 pending plan，绝不能翻转 completed/Unknown 退款事实。
    // 退款已完成但退货单 / 小票没落下来时，中心日志要能看到原因。
    reportSwallowedError({
      area: "return",
      action: "materialize-fulfilment",
      error,
      context: { actionId },
    });
  }
  try {
    await fulfilment.drainPending();
  } catch (error) {
    // drain 是独立 best-effort；单次失败同样不触发退款重放。
    reportSwallowedError({
      area: "return",
      action: "drain-fulfilment",
      error,
      context: { actionId },
    });
  }
}

async function loadScopedRecovery(
  ledger: ReturnRecoveryListPort,
  lease: TrustedCashierLease,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): Promise<DurableReturnRecoveryAction | null> {
  const before = requireScopedLease(lease, terminal);
  const recoverable = await ledger.listRecoverable(
    recoveryScope(before),
  );
  requireScopedLease(lease, terminal);
  if (recoverable.length > 1) {
    throw new PosReturnRuntimeError("RETURN_RECOVERY_STATE_INVALID");
  }
  return recoverable[0] ?? null;
}

function recoveryScope(
  session: TrustedCashierSession,
): ReturnRecoveryScope {
  return Object.freeze({
    storeCode: session.storeCode,
    deviceCode: session.deviceCode,
    cashierId: session.cashierId,
    sessionEpoch: String(session.epoch),
  });
}

function toRecoveryHydration(
  recovery: DurableReturnRecoveryAction,
  currentCashierId: string,
): ReturnRecoveryHydration {
  return Object.freeze({
    actionId: recovery.actionId,
    sourceKind: recovery.sourceKind,
    totalRefundCents: recovery.totalRefundCents,
    // 只有「别人留下的」才提示发起人；发起人本人看自己的未结记录不需要这行。
    initiatorName:
      recovery.initiator && recovery.initiator.cashierId !== currentCashierId
        ? recovery.initiator.cashierName
        : null,
    lines: Object.freeze(
      recovery.lines.map((line) =>
        Object.freeze({
          sourceKind: line.sourceKind,
          itemNumber: line.itemNumber,
          displayName: line.displayName,
          quantity: line.quantity,
          unitRefundCents: line.unitRefundCents,
          signedAmountCents: line.signedAmountCents,
          syncProvenance: normalizeReturnLineSyncProvenance(
            line.syncProvenance,
          ),
        }),
      ),
    ),
  });
}

function activateAuthorization(
  authorization: PosReturnAuthorizationPort,
  session: TrustedCashierSession,
): void {
  authorization.activateRequestingCashier({
    cashierId: session.cashierId,
    cashierName: session.cashierName,
    userGuid: session.userGuid,
    storeCode: session.storeCode,
    deviceCode: session.deviceCode,
    permissions: session.permissionCodes,
  });
}

function permissionRequest(
  actionId: string,
  permissionCode: string,
  action: string,
): OperationAuthorizationRequest {
  return Object.freeze({
    actionId: requiredOpaque(actionId),
    permissionCode: requiredText(permissionCode),
    screen: "PosTerminal.Returns",
    action: requiredText(action),
  });
}

function requireScopedLease(
  lease: TrustedCashierLease,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): TrustedCashierSession {
  try {
    const session = lease.get();
    if (
      session.storeCode !== terminal.storeCode ||
      session.deviceCode !== terminal.deviceCode
    ) {
      throw new Error("scope mismatch");
    }
    return session;
  } catch {
    throw new PosReturnRuntimeError("RETURN_SESSION_UNAVAILABLE");
  }
}

function assertRuntimeLease(
  lease: TrustedCashierLease,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): TrustedCashierSession {
  return requireScopedLease(lease, terminal);
}

function assertWorkflowLease(
  lease: TrustedCashierLease,
  terminal: Readonly<{ storeCode: string; deviceCode: string }>,
): TrustedCashierSession {
  try {
    return requireScopedLease(lease, terminal);
  } catch {
    throw new ReturnFeatureError("RETURN_SESSION_EXPIRED");
  }
}

function assertMaterialIdentity(
  line: ReturnRefundLine,
  material: CollectedReturnMaterial,
): void {
  if (
    line.productCode !== material.productCode ||
    line.returnSourceKey !== material.returnSourceKey
  ) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  if (material.sourceKind === "receipt") {
    if (
      line.originalOrderGuid !== material.originalOrderGuid ||
      line.originalOrderDetailGuid !==
        material.originalOrderDetailGuid
    ) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    return;
  }
  if (
    line.originalOrderGuid !== null ||
    line.originalOrderDetailGuid !== null
  ) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
}

function selectedMaterialAmount(
  quantity: number,
  material: CollectedReturnMaterial,
): number {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  if (
    material.sourceKind === "receipt" &&
    quantity === material.availableQuantity
  ) {
    return material.remainingAmountCents;
  }
  const amount = material.unitRefundCents * quantity;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return amount;
}

function runtimeId(
  input: Pick<ProductionReturnRuntimeDependencies, "createId">,
): string {
  return requiredOpaque(input.createId());
}

function requiredOpaque(value: string): string {
  const normalized = requiredText(value);
  if (normalized.length > 128) {
    throw new Error("Return opaque id is invalid.");
  }
  return normalized;
}

function requiredText(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error("Return runtime text is required.");
  return normalized;
}

function normalizeReturnLineSyncProvenance(
  input: unknown,
): LineSyncProvenance {
  try {
    return normalizeLineSyncProvenance(input);
  } catch {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
}
