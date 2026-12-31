import {
  computeRequiredVoucherRefundCents,
  selectedLineAmountCents,
  type ReturnErrorCode,
  type ReturnSourceKind,
  type ReturnTenderMethod,
} from "./return-domain";
import {
  ReturnWorkflow,
  returnErrorCode,
  type ReturnExecutionOutcome,
  type ReturnSupervisorFinding,
  type ReturnWorkflowSnapshot,
} from "./return-workflow";

import type { UpdateOperationLeasePort } from "../../core/contracts/update-operation-lease";

export type ReturnPresenterPhase =
  | "search"
  | "loading"
  | "selecting"
  | "submitting"
  | "unknown"
  | "success"
  | "failed";

export type ReturnPresenterLine = Readonly<{
  id: string;
  sourceKind: ReturnSourceKind;
  displayName: string;
  itemNumber: string | null;
  availableQuantity: number;
  selectedQuantity: number;
  amountCents: number;
}>;

export type ReturnPresenterCapacity = Readonly<{
  method: ReturnTenderMethod;
  remainingCents: number;
  /** 该方式下至少有一笔额度可原路退回；全部为代替退款额度时为 false。 */
  originalRefundAvailable: boolean;
}>;

export type ReturnPresenterState = Readonly<{
  phase: ReturnPresenterPhase;
  mode: "receipt" | "no-receipt";
  busy: boolean;
  orderSummary: string | null;
  /** 原单售出时间（ISO）与收银员，摘要第二行“时间 · 收银员”用；缺失为 null。 */
  orderSoldAtIso?: string | null;
  orderCashierName?: string | null;
  loadedFrom: "remote" | "local" | null;
  returnRecordsMayBeStale: boolean;
  lines: readonly ReturnPresenterLine[];
  capacities: readonly ReturnPresenterCapacity[];
  /** 为 null 表示未显式选择（有单退货默认按原支付方式退回）。 */
  preferredMethod: ReturnTenderMethod | null;
  selectedTotalCents: number;
  /** 代金券买的部分必须退代金券的最低金额（只读提示，计划阶段同口径强制）。 */
  requiredVoucherRefundCents: number;
  canConfirm: boolean;
  /** unknown 阶段是否开放主管结案（未退款 / 继续等待）；该端未接线时为 false。 */
  supervisorResolutionAvailable: boolean;
  /** 主管选择“继续等待”并已记录审计；仍保持锁定，用于给出明确反馈。 */
  supervisorWaitingRecorded: boolean;
  /** unknown 阶段由另一位收银员接手时，原发起人姓名（页面提示「此退款由 X 发起」）；无则缺省。 */
  recoveryInitiatorName?: string;
  errorCode: ReturnErrorCode | null;
  result: Readonly<{
    returnOrderSummary: string;
    refundAmountCents: number;
  }> | null;
}>;

const INITIAL_STATE: ReturnPresenterState = {
  phase: "search",
  mode: "receipt",
  busy: false,
  orderSummary: null,
  loadedFrom: null,
  returnRecordsMayBeStale: false,
  lines: [],
  capacities: [],
  preferredMethod: null,
  selectedTotalCents: 0,
  requiredVoucherRefundCents: 0,
  canConfirm: false,
  supervisorResolutionAvailable: false,
  supervisorWaitingRecorded: false,
  errorCode: null,
  result: null,
};

export type ReturnPresenterOptions = Readonly<{
  operationLease?: UpdateOperationLeasePort;
}>;

/**
 * Screen 只消费此脱敏状态。可信订单、明细、容量和恢复键仅留在 workflow 私有图中。
 */
export class ReturnPresenter {
  private state: ReturnPresenterState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly publicIdBySelectionKey = new Map<string, string>();
  private readonly selectionKeyByPublicId = new Map<string, string>();
  private actionInFlight: Promise<boolean> | null = null;
  private destroyed = false;
  private nextPublicLineId = 1;

  public constructor(
    private readonly workflow: ReturnWorkflow,
    private readonly options: ReturnPresenterOptions = {},
  ) {
    const snapshot = workflow.getSnapshot();
    if (snapshot.status === "unknown") {
      this.syncDraft(snapshot, "unknown");
      this.patch({
        errorCode: "RETURN_UNKNOWN_RECOVERY_REQUIRED",
      });
    }
  }

  public readonly getState = (): ReturnPresenterState => this.state;

  public readonly subscribe = (listener: () => void): (() => void) => {
    if (this.destroyed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
    this.publicIdBySelectionKey.clear();
    this.selectionKeyByPublicId.clear();
  }

  public loadReceipt(query: string): Promise<boolean> {
    return this.runExclusive(async () => {
      this.patch({ phase: "loading", errorCode: null, result: null });
      try {
        const snapshot = await this.workflow.loadReceipt(query);
        this.syncDraft(snapshot, "selecting");
        return true;
      } catch (error) {
        this.patch({
          phase: "search",
          errorCode: returnErrorCode(error, "RETURN_LOOKUP_FAILED"),
        });
        return false;
      }
    });
  }

  public beginNoReceipt(): boolean {
    if (this.actionInFlight || this.destroyed) return false;
    try {
      const snapshot = this.workflow.beginNoReceipt();
      this.resetPublicLineIds();
      this.syncDraft(snapshot, "selecting");
      return true;
    } catch (error) {
      this.patch({
        errorCode: returnErrorCode(error, "RETURN_SESSION_EXPIRED"),
      });
      return false;
    }
  }

  public addNoReceiptProduct(query: string): Promise<boolean> {
    return this.runExclusive(async () => {
      try {
        const snapshot = await this.workflow.addNoReceiptProduct(query);
        this.syncDraft(snapshot, "selecting");
        return true;
      } catch (error) {
        this.patch({
          phase: "selecting",
          errorCode: returnErrorCode(error, "RETURN_LOOKUP_FAILED"),
        });
        return false;
      }
    });
  }

  public addNoReceiptOpenItem(
    displayName: string,
    unitRefundCents: number,
  ): Promise<boolean> {
    return this.runExclusive(async () => {
      try {
        const snapshot = await this.workflow.addNoReceiptOpenItem({
          displayName,
          unitRefundCents,
        });
        this.syncDraft(snapshot, "selecting");
        return true;
      } catch (error) {
        this.patch({
          phase: "selecting",
          errorCode: returnErrorCode(error, "RETURN_OPEN_ITEM_INVALID"),
        });
        return false;
      }
    });
  }

  public incrementLine(publicLineId: string): boolean {
    const line = this.state.lines.find((candidate) => candidate.id === publicLineId);
    if (!line) return this.fail("RETURN_LINE_NOT_FOUND");
    return this.setLineQuantity(publicLineId, line.selectedQuantity + 1);
  }

  public decrementLine(publicLineId: string): boolean {
    const line = this.state.lines.find((candidate) => candidate.id === publicLineId);
    if (!line) return this.fail("RETURN_LINE_NOT_FOUND");
    return this.setLineQuantity(
      publicLineId,
      Math.max(0, line.selectedQuantity - 1),
    );
  }

  public setLineQuantity(
    publicLineId: string,
    quantity: number,
  ): boolean {
    if (this.actionInFlight || this.destroyed) {
      return this.fail("RETURN_OPERATION_IN_PROGRESS");
    }
    const selectionKey = this.selectionKeyByPublicId.get(publicLineId);
    if (!selectionKey) return this.fail("RETURN_LINE_NOT_FOUND");
    try {
      const snapshot = this.workflow.setQuantity(selectionKey, quantity);
      this.syncDraft(snapshot, "selecting");
      return true;
    } catch (error) {
      return this.fail(returnErrorCode(error, "RETURN_QUANTITY_INVALID"));
    }
  }

  public selectMethod(method: ReturnTenderMethod): boolean {
    if (this.actionInFlight || this.destroyed) {
      return this.fail("RETURN_OPERATION_IN_PROGRESS");
    }
    try {
      const snapshot = this.workflow.setPreferredMethod(method);
      this.syncDraft(snapshot, "selecting");
      return true;
    } catch (error) {
      return this.fail(returnErrorCode(error, "RETURN_SESSION_EXPIRED"));
    }
  }

  public confirm(): Promise<boolean> {
    return this.runExclusive(async () => {
      this.patch({ phase: "submitting", errorCode: null });
      try {
        const outcome = await this.workflow.confirm();
        this.applyOutcome(outcome);
        return outcome.status === "completed";
      } catch (error) {
        const code = returnErrorCode(error, "RETURN_EXECUTION_FAILED");
        const workflowStatus = this.workflow.getSnapshot().status;
        this.patch({
          phase:
            workflowStatus === "unknown"
              ? "unknown"
              : isExecutionFailure(code)
                ? "failed"
                : "selecting",
          errorCode: code,
          // 本会话内确认退款失败会直接冻结为 Unknown：必须同步结案入口，
          // 否则页面整页锁定却没有任何出口（只能杀进程后靠恢复重建才出现）。
          supervisorResolutionAvailable:
            this.supervisorResolutionOffered(workflowStatus),
        });
        return false;
      }
    });
  }

  public recoverUnknown(): Promise<boolean> {
    return this.runExclusive(async () => {
      this.patch({ phase: "submitting", errorCode: null });
      try {
        const outcome = await this.workflow.recoverUnknown();
        this.applyOutcome(outcome);
        return outcome.status === "completed";
      } catch (error) {
        const workflowStatus = this.workflow.getSnapshot().status;
        this.patch({
          phase: workflowStatus === "unknown" ? "unknown" : "failed",
          errorCode: returnErrorCode(error, "RETURN_RECOVERY_FAILED"),
          supervisorResolutionAvailable:
            this.supervisorResolutionOffered(workflowStatus),
        });
        return false;
      }
    });
  }

  /**
   * 主管对“退款结果未知”的结案：未退款（作废本次退货并释放额度）/ 继续等待（只留审计）。
   * 返回 true 表示 Unknown 锁已解除（本次退货已作废，或恢复时发现 provider 已有明确结果）。
   */
  public resolveBySupervisor(
    input: Readonly<{
      finding: ReturnSupervisorFinding;
      evidenceReference: string;
      note: string;
    }>,
  ): Promise<boolean> {
    return this.runExclusive(async () => {
      this.patch({ phase: "submitting", errorCode: null, supervisorWaitingRecorded: false });
      try {
        const outcome = await this.workflow.resolveUnknownBySupervisor(input);
        this.applyOutcome(outcome);
        if (outcome.status === "declined" && input.finding === "not-refunded") {
          this.patch({ errorCode: "RETURN_SUPERVISOR_NOT_REFUNDED" });
        }
        if (outcome.status === "unknown") {
          this.patch({ supervisorWaitingRecorded: input.finding === "keep-waiting" });
        }
        return outcome.status !== "unknown";
      } catch (error) {
        const workflowStatus = this.workflow.getSnapshot().status;
        this.patch({
          phase: workflowStatus === "unknown" ? "unknown" : "failed",
          errorCode: returnErrorCode(error, "RETURN_RECOVERY_FAILED"),
          supervisorResolutionAvailable:
            this.supervisorResolutionOffered(workflowStatus),
        });
        return false;
      }
    });
  }

  public reset(): boolean {
    if (this.actionInFlight || this.destroyed) return false;
    try {
      const snapshot = this.workflow.reset();
      this.resetPublicLineIds();
      this.state = {
        ...INITIAL_STATE,
        mode: snapshot.caseKind,
      };
      this.emit();
      return true;
    } catch (error) {
      return this.fail(returnErrorCode(error, "RETURN_SESSION_EXPIRED"));
    }
  }

  private runExclusive(operation: () => Promise<boolean>): Promise<boolean> {
    if (this.destroyed || this.actionInFlight) return Promise.resolve(false);
    this.patch({ busy: true });
    const execute = () => operation();
    const pending = (
      this.options.operationLease
        ? this.options.operationLease.runOperation(execute)
        : execute()
    )
      .catch(() => {
        this.patch({
          phase: "failed",
          errorCode: "RETURN_EXECUTION_FAILED",
        });
        return false;
      })
      .finally(() => {
        if (this.actionInFlight === pending) {
          this.actionInFlight = null;
          if (!this.destroyed) this.patch({ busy: false });
        }
      });
    this.actionInFlight = pending;
    return pending;
  }

  private applyOutcome(outcome: ReturnExecutionOutcome): void {
    const snapshot = this.workflow.getSnapshot();
    if (outcome.status === "unknown") {
      this.syncDraft(snapshot, "unknown");
      this.patch({ errorCode: "RETURN_UNKNOWN_RECOVERY_REQUIRED" });
      return;
    }
    if (outcome.status === "declined") {
      this.syncDraft(snapshot, "failed");
      this.patch({ errorCode: "RETURN_EXECUTION_DECLINED" });
      return;
    }
    this.syncDraft(snapshot, "success");
    this.patch({
      result: {
        returnOrderSummary: maskIdentifier(outcome.returnOrderGuid),
        refundAmountCents: snapshot.selectedTotalCents,
      },
      errorCode: null,
    });
  }

  private syncDraft(
    snapshot: ReturnWorkflowSnapshot,
    phase: ReturnPresenterPhase,
  ): void {
    const lines = snapshot.lines.map((line) => {
      const id = this.publicLineId(line.selectionKey);
      return {
        id,
        sourceKind: line.sourceKind,
        displayName: line.displayName,
        itemNumber: line.itemNumber,
        availableQuantity: line.availableQuantity,
        selectedQuantity: line.selectedQuantity,
        amountCents: selectedLineAmountCents(
          line,
          line.selectedQuantity,
        ),
      };
    });
    const capacities = aggregateCapacities(snapshot);
    this.state = {
      phase,
      mode: snapshot.caseKind,
      busy: this.state.busy,
      orderSummary: snapshot.receiptLabel
        ? shortOrderNumber(snapshot.receiptLabel)
        : null,
      orderSoldAtIso: snapshot.receiptSoldAtIso ?? null,
      orderCashierName: snapshot.receiptCashierName ?? null,
      loadedFrom: snapshot.loadedFrom,
      returnRecordsMayBeStale: snapshot.returnRecordsMayBeStale,
      lines,
      capacities,
      // 无单退货默认现金；有单退货未选择时保持 null（按原支付方式退回）。
      preferredMethod:
        snapshot.preferredMethod ??
        (snapshot.caseKind === "no-receipt" ? "cash" : null),
      selectedTotalCents: snapshot.selectedTotalCents,
      requiredVoucherRefundCents:
        snapshot.caseKind === "receipt"
          ? computeRequiredVoucherRefundCents(
              snapshot.selectedTotalCents,
              snapshot.voucherFundedBasis,
            )
          : 0,
      canConfirm:
        snapshot.selectedTotalCents > 0 &&
        snapshot.status === "draft",
      supervisorResolutionAvailable:
        snapshot.status === "unknown" && this.workflow.supportsSupervisorResolution(),
      supervisorWaitingRecorded: false,
      // 有值才带，避免改变没有发起人的端（手持）的状态形状。
      ...(snapshot.recoveryInitiatorName
        ? { recoveryInitiatorName: snapshot.recoveryInitiatorName }
        : {}),
      errorCode: snapshot.lastErrorCode,
      result: this.state.result,
    };
    this.emit();
  }

  private publicLineId(selectionKey: string): string {
    const existing = this.publicIdBySelectionKey.get(selectionKey);
    if (existing) return existing;
    const publicId = `return-line-${this.nextPublicLineId}`;
    this.nextPublicLineId += 1;
    this.publicIdBySelectionKey.set(selectionKey, publicId);
    this.selectionKeyByPublicId.set(publicId, selectionKey);
    return publicId;
  }

  private resetPublicLineIds(): void {
    this.publicIdBySelectionKey.clear();
    this.selectionKeyByPublicId.clear();
    this.nextPublicLineId = 1;
  }

  /** 工作流处于 Unknown 且该端接了主管结案端口时，才展示结案入口。 */
  private supervisorResolutionOffered(
    workflowStatus: ReturnWorkflowSnapshot["status"],
  ): boolean {
    return (
      workflowStatus === "unknown" &&
      this.workflow.supportsSupervisorResolution()
    );
  }

  private fail(code: ReturnErrorCode): false {
    this.patch({ errorCode: code });
    return false;
  }

  private patch(patch: Partial<ReturnPresenterState>): void {
    if (this.destroyed) return;
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // 已卸载页面不能阻止其他订阅者观察退款状态。
      }
    }
  }
}

function aggregateCapacities(
  snapshot: ReturnWorkflowSnapshot,
): readonly ReturnPresenterCapacity[] {
  const totals = new Map<ReturnTenderMethod, number>();
  const originalRefundable = new Set<ReturnTenderMethod>();
  for (const capacity of snapshot.tenderCapacities) {
    const next = (totals.get(capacity.method) ?? 0) + capacity.remainingCents;
    if (!Number.isSafeInteger(next)) continue;
    totals.set(capacity.method, next);
    if (capacity.substituteOnly !== true) originalRefundable.add(capacity.method);
  }
  return (["cash", "card", "voucher", "installment"] as const)
    .filter((method) => totals.has(method))
    .map((method) => ({
      method,
      remainingCents: totals.get(method) ?? 0,
      originalRefundAvailable: originalRefundable.has(method),
    }));
}

/** 单号摘要：“#”+ 末 8 位大写（与移动端历史页同口径），收银员据此与小票核对，完整单号不进入页面状态。 */
function shortOrderNumber(value: string): string {
  const normalized = value.trim().replace(/\s+/g, "");
  return normalized ? `#${normalized.slice(-8).toUpperCase()}` : "#--------";
}

function maskIdentifier(value: string): string {
  const normalized = value.trim().replace(/\s+/g, "");
  const suffix = normalized.slice(-6);
  return suffix ? `••••${suffix}` : "••••••";
}

function isExecutionFailure(code: ReturnErrorCode): boolean {
  return (
    code === "RETURN_EXECUTION_DECLINED" ||
    code === "RETURN_EXECUTION_FAILED" ||
    code === "RETURN_SESSION_EXPIRED"
  );
}
