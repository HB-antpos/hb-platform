import {
  INSTALLMENTS_ADD_REPAYMENT_PERMISSION,
  INSTALLMENTS_CANCEL_PERMISSION,
  INSTALLMENTS_CREATE_PERMISSION,
} from "@hb/pos-domain/features/installments/installment-authorization";
import {
  appendInstallmentAudit,
  createInstallmentAuditCorrelationId,
  installmentAuditFailureCode,
  installmentCreateMethodLabel,
  installmentMethodLabel,
  isRepaymentFailureAuditedByActionStore,
  isUnexpectedInstallmentFailure,
  type InstallmentAuditPort,
  type InstallmentAuditRecord,
} from "./installment-audit";
import type { InstallmentCardRepaymentCancellation } from "./installment-models";
import {
  INSTALLMENT_CUSTOMER_NAME_MAX_LENGTH,
  INSTALLMENT_CUSTOMER_PHONE_MAX_LENGTH,
  INSTALLMENT_MINIMUM_DOWN_PAYMENT_CENTS,
  INSTALLMENT_MINIMUM_TOTAL_CENTS,
  InstallmentWorkflowError,
  type InstallmentCreateDraftPort,
  type InstallmentWorkflowPort,
} from "./installment-presenter";

import type { Money, PaymentProvider } from "@/core/contracts";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { LinklySafeOperatorKey } from "@/features/payments/runtime/linkly-operator-runtime";
import { PAYMENT_PERMISSION } from "@/features/payments/runtime/payment-checkout-runtime";
import type { PaymentProviderAvailability } from "@/features/payments/runtime/payment-provider-registry";
import { ZELLER_MINIMUM_PURCHASE_CENTS } from "@/features/payments/zeller/zeller-payment-adapter";
import {
  parseAudInput,
  type PaymentCheckoutPresentation,
  type PaymentConfirmOptions,
  type PaymentPresenterState,
  type PaymentScreenPresenter,
  type PaymentUiMethod,
} from "@/features/payments/ui/payment-presenter";
import type {
  InstallmentCreatePaymentEntry,
  InstallmentRepaymentPaymentEntry,
} from "@/features/payments/ui/unified-payment-entry";
import {
  previewVoucherShortfall,
  type VoucherBalanceLookup,
  type VoucherShortfallPreview,
} from "@/features/payments/voucher/voucher-shortfall";

type InstallmentCheckoutEntry =
  | InstallmentCreatePaymentEntry
  | InstallmentRepaymentPaymentEntry;

export type InstallmentCheckoutPresenterOptions = Readonly<{
  entry: InstallmentCheckoutEntry | null;
  /** 只读查券余额，用于收款前的「余额不足」提示；缺省时不预查。 */
  lookupVoucherBalance?: VoucherBalanceLookup;
  /** 员工操作审计（旁路尽力写）；缺省不写，旧测试 / 非生产实现不受影响。 */
  audit?: InstallmentAuditPort | null;
  createDrafts: InstallmentCreateDraftPort;
  initialOnline: boolean;
  permissions: readonly string[];
  workflow: InstallmentWorkflowPort;
  createTenderId(): string;
  monotonicNowMilliseconds?: () => number;
  performanceRecorder?: InstallmentPresenterMetricRecorder;
}>;

type InstallmentPresenterMetricRecorder = Readonly<{
  record(event: Readonly<{
    name: "presenter-success";
    elapsedMs: number;
    operationHash: string;
    path: "prepare-provider-v1" | "legacy-create-begin" | "recovery";
    outcome: "success" | "recovery" | "failure";
  }>): void | Promise<void>;
}>;

/**
 * 本 presenter 内一次确认失败（结果未知）后转入恢复的尝试；恢复 / 取消时据此补记结论，
 * 与失败那条共用关联号。只记录本页亲手发起的尝试，别处遗留的阻断动作无法归属，不补记。
 */
type PendingAuditAttempt = Readonly<{
  kind: "create" | "repayment";
  installmentGuid: string | null;
  methodLabel: string;
  provider: string | null;
  tenderAmountCents: number;
  itemCount: number | null;
  correlationId: string | null;
}>;

const ZERO_AUD: Money = Object.freeze({ currency: "AUD", cents: 0 });
const EMPTY_PROVIDERS = Object.freeze([
  unavailable("square"),
  unavailable("linkly-cloud"),
  unavailable("zeller"),
  unavailable("manual-card"),
  unavailable("voucher"),
]);

/**
 * 分期付款只复用 PaymentScreen 的展示契约，不复用普通订单的 payment attempt
 * 账本。单一 tender 在本 presenter 暂存，确认时才写入分期专用耐久 action。
 */
export class InstallmentCheckoutPresenter implements PaymentScreenPresenter {
  private readonly listeners = new Set<() => void>();
  private readonly granted: ReadonlySet<string>;
  private state: PaymentPresenterState;
  private voucherReference = "";
  private destroyed = false;
  private actionInFlight: Promise<boolean> | null = null;
  private cashOperationHash: string | null = null;
  /** 当前恢复态下可向刷卡通道取消的续付刷卡（由 workflow 只读查询得出）；null = 不可取消。 */
  private cancellableCard: InstallmentCardRepaymentCancellation | null = null;
  private cashPath: "prepare-provider-v1" | "legacy-create-begin" | "recovery" = "recovery";
  private cashConfirmationStartedAt: number | null = null;
  private cashSuccessRecordedOperationHash: string | null = null;
  private pendingAuditAttempt: PendingAuditAttempt | null = null;
  /** 当前已登记的现金 / 手动刷卡续付所属分期单（prepare 或恢复探测得到），供审计关联。 */
  private preparedInstallmentGuid: string | null = null;
  /** 移交可用性刷新的序号：只采纳最新一次的结果，避免乱序回包把按钮状态覆盖回旧值。 */
  private parkRefreshSequence = 0;

  public constructor(
    private readonly options: InstallmentCheckoutPresenterOptions,
  ) {
    this.granted = new Set(options.permissions.map((value) => value.trim()));
    this.state = initialState(
      options.entry,
      this.granted.has(PAYMENT_PERMISSION.takeCash),
    );
  }

  public readonly getState = (): PaymentPresenterState => this.state;

  public readonly subscribe = (listener: () => void): (() => void) => {
    if (this.destroyed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public initialize(): Promise<boolean> {
    if (this.state.initialized) return Promise.resolve(true);
    return this.runExclusive("initialize", async () => {
      if (!this.options.initialOnline) {
        this.patch({
          initialized: true,
          phase: "recovery-required",
          runtimeErrorCode: "ONLINE_REQUIRED",
        });
        return false;
      }

      const providersPromise = this.loadProviders();
      const entry = this.options.entry;
      if (!entry) {
        const providers = await providersPromise;
        this.patch({
          initialized: true,
          phase: "recovery-required",
          providers,
          allowedActions: allowedActions({ recover: true }),
          checkout: checkoutPresentation("installment-recovery"),
        });
        return true;
      }
      if (entry.kind === "installment-create") {
        const providers = await providersPromise;
        const draft = this.options.createDrafts.getSnapshot();
        if (
          !draft ||
          draft.revision !== entry.expectedCartRevision ||
          draft.lines.length === 0
        ) {
          this.patch({
            initialized: true,
            phase: "recovery-required",
            providers,
            runtimeErrorCode: "PAYMENT_DRAFT_CONFLICT",
          });
          return false;
        }
        if (draft.totalCents < INSTALLMENT_MINIMUM_TOTAL_CENTS) {
          this.patch({
            initialized: true,
            phase: "ready",
            providers,
            total: aud(draft.totalCents),
            remaining: aud(draft.totalCents),
            fieldIssue: "installment-total-below-minimum",
            checkout: Object.freeze({
              ...checkoutPresentation("installment-create"),
              lines: Object.freeze([...draft.lines]),
              installmentCustomer: customerPresentation(true),
            }),
          });
          return false;
        }
        if (draft.lines.some((line) => line.actualAmountCents <= 0)) {
          // 服务端不接受金额为 0 的商品行，而首付会先于提交扣下；
          // 有这种行时不开放收款，提示先在销售页删除或改价。
          this.patch({
            initialized: true,
            phase: "ready",
            providers,
            total: aud(draft.totalCents),
            remaining: aud(draft.totalCents),
            fieldIssue: "installment-lines-invalid",
            checkout: Object.freeze({
              ...checkoutPresentation("installment-create"),
              lines: Object.freeze([...draft.lines]),
              installmentCustomer: customerPresentation(true),
            }),
          });
          return false;
        }
        if (!this.canCreate()) {
          return this.initializeForbidden(providers);
        }
        this.patch({
          initialized: true,
          phase: "ready",
          providers,
          selectedMethod: this.firstMethod(providers),
          amountText: centsText(
            Math.min(draft.totalCents, INSTALLMENT_MINIMUM_DOWN_PAYMENT_CENTS),
          ),
          total: aud(draft.totalCents),
          remaining: aud(draft.totalCents),
          allowedActions: allowedActions({
            start: true,
            addCash: this.has(PAYMENT_PERMISSION.takeCash),
          }),
          checkout: Object.freeze({
            ...checkoutPresentation("installment-create"),
            lines: Object.freeze([...draft.lines]),
            installmentCustomer: customerPresentation(true),
          }),
        });
        return true;
      }

      if (!this.canRepay()) return this.initializeForbidden(await providersPromise);
      const [providers, details] = await Promise.all([
        providersPromise,
        this.options.workflow.getDetails({
          installmentGuid: entry.installmentGuid,
          online: true,
        }),
        this.options.workflow.getRepaymentCapabilities?.().catch((error: unknown) => {
          // 能力读取失败按「无能力」继续；原始异常留给中心日志排查。
          reportSwallowedError({
            area: "installment",
            action: "load-repayment-capabilities",
            error,
            context: { installmentGuid: entry.installmentGuid },
          });
          return null;
        }),
      ]).then(([loadedProviders, loadedDetails]) => [loadedProviders, loadedDetails] as const);
      if (!details || details.status !== "Active" || details.balanceCents <= 0) {
        this.patch({
          initialized: true,
          phase: "recovery-required",
          providers,
          runtimeErrorCode: "PAYMENT_CHECKOUT_FAILED",
        });
        return false;
      }
      this.patch({
        initialized: true,
        phase: "ready",
        providers,
        selectedMethod: this.firstMethod(providers),
        amountText: centsText(details.balanceCents),
        total: aud(details.balanceCents),
        remaining: aud(details.balanceCents),
        allowedActions: allowedActions({
          start: true,
          addCash: this.has(PAYMENT_PERMISSION.takeCash),
        }),
        checkout: Object.freeze({
          ...checkoutPresentation("installment-repayment"),
          lines: Object.freeze(
            details.lines.map((line) =>
              Object.freeze({
                lineKey: line.installmentLineGuid,
                displayName: line.displayName,
                quantity: line.quantity,
                actualAmountCents: line.actualAmountCents,
              }),
            ),
          ),
          installmentCustomer: Object.freeze({
            ...customerPresentation(false),
            name: details.customerName,
            phone: details.customerPhone ?? "",
            draftName: details.customerName,
            draftPhone: details.customerPhone ?? "",
            installmentNumber: details.installmentNumber,
          }),
        }),
      });
      return true;
    });
  }

  public destroy(): void {
    this.destroyed = true;
    this.voucherReference = "";
    this.listeners.clear();
  }

  public selectMethod(method: PaymentUiMethod): boolean {
    if (!this.methodAvailable(method) || this.state.tenders.length > 0) {
      this.patch({ fieldIssue: "method-unavailable" });
      return false;
    }
    if (method !== "voucher") this.clearVoucher();
    this.patch({
      selectedMethod: method,
      fieldIssue: null,
      checkout: Object.freeze({
        ...this.state.checkout,
        cash:
          method === "cash"
            ? this.state.checkout.cash
            : Object.freeze({
                tenderedCents: 0,
                appliedCents: 0,
                changeCents: 0,
              }),
      }),
    });
    return true;
  }

  public setAmountText(value: string): void {
    if (this.destroyed || this.state.busy || this.state.tenders.length > 0) return;
    this.patch({ amountText: value, fieldIssue: null });
  }

  public setVoucherCode(value: string): void {
    if (this.destroyed || this.state.busy) return;
    this.voucherReference = value.trim();
    this.patch({
      voucherCaptured: this.voucherReference.length > 0,
      fieldIssue: null,
    });
  }

  public previewVoucherShortfall(): Promise<VoucherShortfallPreview> {
    return previewVoucherShortfall({
      lookup: this.options.lookupVoucherBalance,
      readVoucherCode: () => this.voucherReference,
      // 分期每单只能有一笔付款；已有付款时让提交校验自行拒绝。
      requested:
        this.state.selectedMethod === "voucher" && this.state.tenders.length === 0
          ? parseAudInput(this.state.amountText)
          : null,
      remaining: this.state.remaining,
      isActive: () => !this.destroyed,
    });
  }

  public dismissError(): void {
    this.patch({ runtimeErrorCode: null });
  }

  public submitSelected(): Promise<boolean> {
    const method = this.state.selectedMethod;
    if (
      !method ||
      !this.methodAvailable(method) ||
      this.state.tenders.length > 0
    ) {
      this.patch({ fieldIssue: "method-unavailable" });
      return Promise.resolve(false);
    }
    const tendered = parseAudInput(this.state.amountText);
    if (!this.state.amountText.trim()) {
      this.patch({ fieldIssue: "amount-required" });
      return Promise.resolve(false);
    }
    if (!tendered) {
      this.patch({ fieldIssue: "amount-invalid" });
      return Promise.resolve(false);
    }
    if (method !== "cash" && tendered.cents > this.state.remaining.cents) {
      this.patch({ fieldIssue: "amount-exceeds-remaining" });
      return Promise.resolve(false);
    }
    if (method === "voucher" && !this.voucherReference) {
      this.patch({ fieldIssue: "voucher-required" });
      return Promise.resolve(false);
    }
    const appliedCents =
      method === "cash"
        ? Math.min(tendered.cents, this.state.remaining.cents)
        : tendered.cents;
    if (
      this.state.checkout.flow === "installment-create" &&
      appliedCents < INSTALLMENT_MINIMUM_DOWN_PAYMENT_CENTS
    ) {
      this.patch({
        fieldIssue: "installment-down-payment-below-minimum",
      });
      return Promise.resolve(false);
    }
    // Zeller 不收低于 1.00 澳元的款：在登记续付占用之前就拦下，让收银员换一种方式或改金额。
    if (method === "zeller" && appliedCents < ZELLER_MINIMUM_PURCHASE_CENTS) {
      this.patch({ fieldIssue: "zeller-amount-below-minimum" });
      return Promise.resolve(false);
    }

    if (
      this.state.checkout.flow === "installment-repayment" &&
      (method === "cash" || method === "manual-card")
    ) {
      // 现金和手动刷卡都没有机器自动判定结果：先登记 claim 并建立耐久 fence，再由收银员确认。
      return this.prepareCashRepayment(tendered.cents, method);
    }

    const tenderMethod =
      method === "cash" ? "cash" : method === "voucher" ? "voucher" : "card";
    this.patch({
      tenders: Object.freeze([
        Object.freeze({
          tenderGuid: this.options.createTenderId(),
          method: tenderMethod,
          amount: aud(appliedCents),
          reversible: true,
          provider:
            method === "square" || method === "linkly-cloud" || method === "zeller"
              ? method
              : null,
        }),
      ]),
      remaining: aud(Math.max(0, this.state.total.cents - appliedCents)),
      allowedActions: allowedActions({ removeTender: true }),
      checkout: Object.freeze({
        ...this.state.checkout,
        canConfirm: true,
        fullInstallmentConfirmationRequired:
          this.state.checkout.flow === "installment-create" &&
          appliedCents === this.state.total.cents,
        cash: Object.freeze({
          tenderedCents: method === "cash" ? tendered.cents : 0,
          appliedCents: method === "cash" ? appliedCents : 0,
          changeCents:
            method === "cash" ? Math.max(0, tendered.cents - appliedCents) : 0,
        }),
      }),
      fieldIssue: null,
    });
    return Promise.resolve(true);
  }

  public confirm(options?: PaymentConfirmOptions): Promise<boolean> {
    const entry = this.options.entry;
    const tender = this.state.tenders[0];
    const preparedCashConfirmation =
      isPreparedCollectionTender(tender) &&
      this.state.tenders.length === 1 &&
      this.state.checkout.canConfirm &&
      this.state.checkout.flow === "installment-repayment" &&
      this.state.checkout.cashRepaymentStatus === "ready";
    if (preparedCashConfirmation) {
      return this.confirmPreparedCashRepayment();
    }
    if (
      !entry ||
      !tender ||
      this.state.tenders.length !== 1 ||
      !this.state.checkout.canConfirm
    ) {
      return Promise.resolve(false);
    }
    const method = tender.method;
    const cardProvider =
      tender.provider === "square" ||
      tender.provider === "linkly-cloud" ||
      tender.provider === "zeller"
        ? tender.provider
        : undefined;
    const paymentSelection =
      method === "card" && cardProvider
        ? Object.freeze({ cardProvider })
        : method === "cash"
          ? Object.freeze({
              cashTenderedCents:
                this.state.checkout.cash.tenderedCents,
            })
          : Object.freeze({});
    const customer = this.state.checkout.installmentCustomer;
    if (
      entry.kind === "installment-create" &&
      (!customer?.name.trim() || !customer.phone.trim())
    ) {
      this.patch({ fieldIssue: "installment-customer-required" });
      return Promise.resolve(false);
    }
    if (
      entry.kind === "installment-create" &&
      this.state.checkout.fullInstallmentConfirmationRequired &&
      options?.acknowledgeFullInstallmentPayment !== true
    ) {
      return Promise.resolve(false);
    }
    const voucherReference =
      method === "voucher" ? this.voucherReference : null;
    if (method === "voucher") this.clearVoucher();
    const attempt: PendingAuditAttempt = Object.freeze({
      kind: entry.kind === "installment-create" ? "create" : "repayment",
      installmentGuid:
        entry.kind === "installment-repayment" ? entry.installmentGuid : null,
      methodLabel:
        entry.kind === "installment-create"
          ? installmentCreateMethodLabel(method)
          : installmentMethodLabel(method),
      provider: cardProvider ?? null,
      tenderAmountCents: tender.amount.cents,
      itemCount:
        entry.kind === "installment-create"
          ? this.state.checkout.lines.length
          : null,
      correlationId: createInstallmentAuditCorrelationId(this.options.audit),
    });

    return this.runExclusive("checkout-submit", async () => {
      try {
        const details =
          entry.kind === "installment-create"
            ? await this.options.workflow.create({
                draftRevision: entry.expectedCartRevision,
                customerName: customer!.name.trim(),
                customerPhone: customer!.phone.trim(),
                note: null,
                downPaymentCents: tender.amount.cents,
                method,
                voucherReference,
                voucherReservationToken: null,
                ...paymentSelection,
              })
            : await this.options.workflow.addRepayment({
                installmentGuid: entry.installmentGuid,
                amountCents: tender.amount.cents,
                method,
                voucherReference,
                voucherReservationToken: null,
                ...paymentSelection,
              });
        // 续付返回的不是本单时说明 workflow 实际恢复了另一笔阻断动作，不能记成本次成功。
        if (
          attempt.kind === "create" ||
          details.installmentGuid === attempt.installmentGuid
        ) {
          await this.appendAttemptAudit(attempt, "Succeeded", {
            installmentGuid: details.installmentGuid,
            installmentNumber: details.installmentNumber,
          });
        }
        this.pendingAuditAttempt = null;
        this.patch({
          phase: "success",
          orderGuid: details.installmentGuid,
          remaining: aud(Math.max(0, details.balanceCents)),
          allowedActions: allowedActions({}),
          checkout: Object.freeze({
            ...withoutPreparedCollection(this.state.checkout),
            canConfirm: false,
            fullInstallmentConfirmationRequired: false,
            cashRepaymentStatus: "idle",
          }),
        });
        return true;
      } catch (error) {
        const failureCode = repaymentSubmitFailureCode(error);
        // 界面只显示固定错误码、审计只记失败码；原始异常写中心日志，门店卡单时才查得到真因。
        reportSwallowedError({
          area: "installment",
          action: "checkout-submit",
          errorCode: failureCode,
          error,
          level: "Error",
          context: {
            entryKind: entry.kind,
            installmentGuid: attempt.installmentGuid,
            method,
            provider: cardProvider ?? null,
          },
        });
        // 续付 claim 的确定性失败已由本地 action 仓储写过审计，这里不重复。
        if (
          attempt.kind === "create" ||
          !isRepaymentFailureAuditedByActionStore(error)
        ) {
          await this.appendAttemptAudit(attempt, "Failed", {
            installmentGuid: attempt.installmentGuid,
            safeMessage: installmentAuditFailureCode(error),
            ...(attempt.kind === "create" && isUnexpectedInstallmentFailure(error)
              ? { reasonCode: "INSTALLMENT_CREATE_EXCEPTION" }
              : {}),
          });
        }
        let recoveryRequired = true;
        try {
          recoveryRequired =
            (await this.options.workflow.hasRecoveryRequired?.()) ??
            true;
        } catch (probeError) {
          // 本地耐久事实无法核实时必须 fail closed，禁止切换账本。
          reportSwallowedError({
            area: "installment",
            action: "checkout-submit-recovery-check",
            error: probeError,
          });
        }
        // 结果未知：恢复 / 取消成功时再按同一关联号补记结论。
        this.pendingAuditAttempt = recoveryRequired ? attempt : null;
        if (!recoveryRequired) {
          this.patch({
            phase: "ready",
            runtimeErrorCode: failureCode,
          });
          return false;
        }
        const cardCancel = await this.refreshCardCancellation();
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode: failureCode,
          allowedActions: allowedActions({ recover: true, cancel: cardCancel }),
        });
        return false;
      }
    });
  }

  public recover(): Promise<boolean> {
    if (!this.state.allowedActions.recover) return Promise.resolve(false);
    return this.runExclusive("recover", async () => {
      const workflow = this.options.workflow;
      try {
        const details = await workflow.recoverBlocking();
        await this.appendRecoveredAttemptAudit(details.installmentGuid, {
          installmentNumber: details.installmentNumber,
          mode: "recovery",
        });
        this.patch({
          phase: "success",
          orderGuid: details.installmentGuid,
          total: aud(details.totalCents),
          remaining: aud(Math.max(0, details.balanceCents)),
          allowedActions: allowedActions({}),
        });
        return true;
      } catch (error) {
        // 恢复失败后会落到下面三种界面结果之一；每处在 patch 前带上实际显示的错误码上报原始异常。
        const reportRecoverFailure = (
          errorCode: string,
          level: "Warning" | "Error" = "Error",
        ): void => {
          reportSwallowedError({
            area: "installment",
            action: "recover",
            errorCode,
            error,
            level,
            context: { phase: this.state.phase },
          });
        };
        if (
          error instanceof InstallmentWorkflowError &&
          error.code === "cash-confirmation-required"
        ) {
          let prepared = null;
          try {
            prepared = await workflow.inspectPreparedCashRepayment?.();
          } catch (inspectError) {
            // 当前 cashier 无法恢复确认时，仍可继续检查主管取消边界。
            reportSwallowedError({
              area: "installment",
              action: "recover-inspect-prepared-collection",
              error: inspectError,
            });
          }
          if (prepared) {
            const appliedCents = prepared.amountCents;
            const collection = prepared.collection ?? "cash";
            // 待收银员确认收款属正常恢复分支，按 Warning 记录。
            reportRecoverFailure(
              collection === "manual-card"
                ? "INSTALLMENT_MANUAL_CARD_CONFIRMATION_REQUIRED"
                : "INSTALLMENT_CASH_CONFIRMATION_REQUIRED",
              "Warning",
            );
            this.cashOperationHash = prepared.operationHash;
            this.cashPath = prepared.path ?? "recovery";
            this.preparedInstallmentGuid = prepared.installmentGuid;
            this.patch({
              phase: "recovery-required",
              runtimeErrorCode:
                collection === "manual-card"
                  ? "INSTALLMENT_MANUAL_CARD_CONFIRMATION_REQUIRED"
                  : "INSTALLMENT_CASH_CONFIRMATION_REQUIRED",
              allowedActions: allowedActions({
                recover: true,
                cancel: this.canCancelPreparedCashRepayment(collection),
              }),
              total: aud(appliedCents),
              remaining: ZERO_AUD,
              tenders: Object.freeze([
                this.preparedTender(collection, appliedCents),
              ]),
              checkout: Object.freeze({
                ...this.state.checkout,
                flow: "installment-repayment",
                canConfirm: true,
                cashRepaymentStatus: "ready",
                preparedCollection: collection,
                ...(prepared.initiatorName
                  ? { preparedInitiatorName: prepared.initiatorName }
                  : {}),
                cash: Object.freeze({
                  tenderedCents: appliedCents,
                  appliedCents,
                  changeCents: 0,
                }),
              }),
            });
            return false;
          }
        }

        if (
          this.canCancelPreparedCashRepayment() &&
          workflow.inspectCancellablePreparedCashRepayment
        ) {
          try {
            const prepared =
              await workflow.inspectCancellablePreparedCashRepayment();
            if (prepared) {
              const appliedCents = prepared.amountCents;
              const collection = prepared.collection ?? "cash";
              reportRecoverFailure("PAYMENT_RECOVERY_FAILED");
              this.cashOperationHash = prepared.operationHash;
              this.cashPath = prepared.path ?? "recovery";
              this.preparedInstallmentGuid = prepared.installmentGuid;
              this.patch({
                phase: "recovery-required",
                runtimeErrorCode: "PAYMENT_RECOVERY_FAILED",
                allowedActions: allowedActions({
                  changeProvider: false,
                  cancel: true,
                }),
                total: aud(appliedCents),
                remaining: ZERO_AUD,
                tenders: Object.freeze([
                  this.preparedTender(collection, appliedCents),
                ]),
                checkout: Object.freeze({
                  ...this.state.checkout,
                  flow: "installment-repayment",
                  canConfirm: false,
                  fullInstallmentConfirmationRequired: false,
                  cashRepaymentStatus: "idle",
                  preparedCollection: collection,
                  cash: Object.freeze({
                    tenderedCents: appliedCents,
                    appliedCents,
                    changeCents: 0,
                  }),
                }),
              });
              return false;
            }
          } catch (inspectError) {
            // 主管取消探测失败时保留恢复阻断，不伪造可取消事实。
            reportSwallowedError({
              area: "installment",
              action: "recover-inspect-cancellable-collection",
              error: inspectError,
            });
          }
        }
        reportRecoverFailure(
          error instanceof InstallmentWorkflowError &&
            error.code === "online-required"
            ? "ONLINE_REQUIRED"
            : "PAYMENT_RECOVERY_FAILED",
        );
        const cardCancel = await this.refreshCardCancellation();
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode:
            error instanceof InstallmentWorkflowError &&
            error.code === "online-required"
              ? "ONLINE_REQUIRED"
              : "PAYMENT_RECOVERY_FAILED",
          allowedActions: allowedActions({ recover: true, cancel: cardCancel }),
          checkout: Object.freeze({
            ...this.state.checkout,
            canConfirm: false,
            cashRepaymentStatus: "idle",
          }),
        });
        return false;
      }
    });
  }

  private confirmPreparedCashRepayment(): Promise<boolean> {
    const attempt = this.preparedCollectionAttempt();
    return this.runExclusive("confirm-prepared-collection", async () => {
      this.cashConfirmationStartedAt = this.monotonicNowMilliseconds();
      const workflow = this.options.workflow;
      try {
        if (!workflow.confirmPreparedCashRepayment) {
          throw new InstallmentWorkflowError(
            "cash-confirmation-required",
            "Cash confirmation is unavailable.",
          );
        }
        this.patch({
          phase: "cash-confirming",
          checkout: Object.freeze({
            ...this.state.checkout,
            cashRepaymentStatus: "confirming",
          }),
        });
        const details = await workflow.confirmPreparedCashRepayment();
        const appliedCents = this.state.tenders[0]?.amount.cents ?? 0;
        // 收银员确认已收现金 / 手动刷卡且服务端已入账：这才是续付完成（对齐 WPF REPAYMENT）。
        await this.appendAttemptAudit(attempt, "Succeeded", {
          installmentGuid: details.installmentGuid,
          installmentNumber: details.installmentNumber,
        });
        this.pendingAuditAttempt = null;
        this.preparedInstallmentGuid = null;
        this.patch({
          phase: "success",
          orderGuid: details.installmentGuid,
          total: aud(appliedCents + Math.max(0, details.balanceCents)),
          remaining: aud(Math.max(0, details.balanceCents)),
          allowedActions: allowedActions({}),
          checkout: Object.freeze({
            ...withoutPreparedCollection(this.state.checkout),
            canConfirm: false,
            cashRepaymentStatus: "idle",
          }),
        });
        return true;
      } catch (error) {
        // 钱已在手但入账失败：收银员被卡在恢复态，原始异常必须进中心日志。
        reportSwallowedError({
          area: "installment",
          action: "confirm-prepared-collection",
          errorCode:
            error instanceof InstallmentWorkflowError &&
            error.code === "online-required"
              ? "ONLINE_REQUIRED"
              : "PAYMENT_CHECKOUT_FAILED",
          error,
          level: "Error",
          context: {
            installmentGuid: attempt?.installmentGuid ?? null,
            collection: this.state.checkout.preparedCollection ?? null,
          },
        });
        // 钱已在手但入账失败：记失败，并留待恢复成功时按同一关联号补记成功。
        await this.appendAttemptAudit(attempt, "Failed", {
          installmentGuid: attempt?.installmentGuid ?? null,
          safeMessage: installmentAuditFailureCode(error),
        });
        this.pendingAuditAttempt = attempt;
        // 中文注释：一旦操作员点击“已收现金”，任何后续失败都只能恢复原
        // operation，绝不能再次展示收款确认按钮，避免人工重复收现。
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode:
            error instanceof InstallmentWorkflowError &&
            error.code === "online-required"
              ? "ONLINE_REQUIRED"
              : "PAYMENT_CHECKOUT_FAILED",
          allowedActions: allowedActions({ recover: true }),
          checkout: Object.freeze({
            ...this.state.checkout,
            canConfirm: false,
            cashRepaymentStatus: "idle",
          }),
        });
        return false;
      }
    });
  }

  public cancel(): Promise<boolean> {
    const workflow = this.options.workflow;
    const preparedCashTender =
      this.state.checkout.flow === "installment-repayment" &&
      this.state.tenders.length === 1 &&
      isPreparedCollectionTender(this.state.tenders[0]);
    if (
      !preparedCashTender &&
      this.cancellableCard !== null &&
      this.state.allowedActions.cancel &&
      workflow.cancelPendingCardRepayment
    ) {
      return this.cancelPendingCardRepayment();
    }
    const cancelledCollection = this.state.checkout.preparedCollection ?? "cash";
    if (
      !preparedCashTender ||
      !this.state.allowedActions.cancel ||
      !workflow.cancelPreparedCashRepayment
    ) {
      return Promise.resolve(false);
    }
    const attempt = this.preparedCollectionAttempt();
    return this.runExclusive("cancel-prepared-collection", async () => {
      try {
        await workflow.cancelPreparedCashRepayment!();
        // 确认未收款后释放已登记的现金 / 手动刷卡续付 = 取消还款。
        await this.appendRepaymentCancelAudit(attempt, "Succeeded");
        this.pendingAuditAttempt = null;
        this.preparedInstallmentGuid = null;
        const canRestart =
          this.options.entry?.kind === "installment-repayment";
        this.cashOperationHash = null;
        this.cashConfirmationStartedAt = null;
        this.cashSuccessRecordedOperationHash = null;
        this.patch({
          phase: canRestart ? "ready" : "cancelled",
          runtimeErrorCode: null,
          fieldIssue: null,
          orderGuid: null,
          remaining: aud(this.state.total.cents),
          tenders: Object.freeze([]),
          allowedActions: canRestart
            ? allowedActions({
                start: true,
                addCash: this.has(PAYMENT_PERMISSION.takeCash),
              })
            : allowedActions({}),
          checkout: Object.freeze({
            ...withoutPreparedCollection(this.state.checkout),
            canConfirm: false,
            fullInstallmentConfirmationRequired: false,
            cashRepaymentStatus: "idle",
            cash: Object.freeze({
              tenderedCents: 0,
              appliedCents: 0,
              changeCents: 0,
            }),
          }),
        });
        return true;
      } catch (error) {
        // 取消结果不明确、收银员停在恢复态：上报原始异常（审计只记失败码）。
        reportSwallowedError({
          area: "installment",
          action: "cancel-prepared-collection",
          errorCode:
            cancelledCollection === "manual-card"
              ? "INSTALLMENT_MANUAL_CARD_CANCELLATION_FAILED"
              : "INSTALLMENT_CASH_CANCELLATION_FAILED",
          error,
          level: "Error",
          context: {
            installmentGuid: attempt?.installmentGuid ?? null,
            collection: cancelledCollection,
          },
        });
        await this.appendRepaymentCancelAudit(
          attempt,
          "Failed",
          installmentAuditFailureCode(error),
        );
        // 取消结果不明确时保留原现金 fence，只允许用同一 operation 重试
        // cancel；runtime 会先 GET 并对已 Released 结果完成本地幂等收口。
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode:
            cancelledCollection === "manual-card"
              ? "INSTALLMENT_MANUAL_CARD_CANCELLATION_FAILED"
              : "INSTALLMENT_CASH_CANCELLATION_FAILED",
          allowedActions: allowedActions({
            changeProvider: false,
            cancel: true,
          }),
          checkout: Object.freeze({
            ...this.state.checkout,
            canConfirm: false,
            fullInstallmentConfirmationRequired: false,
            cashRepaymentStatus: "idle",
          }),
        });
        return false;
      }
    });
  }

  /**
   * 刷新「恢复态下能否向刷卡通道取消」：只读查询，失败一律按不可取消处理（失败关闭）。
   */
  private async refreshCardCancellation(): Promise<boolean> {
    const workflow = this.options.workflow;
    if (!workflow.inspectCancellableCardRepayment || !workflow.cancelPendingCardRepayment) {
      this.cancellableCard = null;
      return false;
    }
    try {
      this.cancellableCard = await workflow.inspectCancellableCardRepayment();
    } catch (error) {
      // 失败关闭（按不可取消），但原始异常要留痕：否则「取消按钮不出现」无从排查。
      reportSwallowedError({
        area: "installment",
        action: "inspect-cancellable-card-repayment",
        error,
      });
      this.cancellableCard = null;
    }
    return this.cancellableCard !== null;
  }

  /**
   * 取消进行中的刷卡续付：由 runtime 向刷卡通道发取消并按通道结论收尾。
   * 通道证明未扣款 → 回到可重新收款；顾客其实已付 → 按成功展示；无法证明 → 保持恢复态，
   * 并明确提示「可能已扣款，不要重复收款」。
   */
  private cancelPendingCardRepayment(): Promise<boolean> {
    const card = this.cancellableCard;
    const attempt: PendingAuditAttempt | null = card
      ? Object.freeze({
          kind: "repayment",
          installmentGuid: card.installmentGuid,
          methodLabel: installmentMethodLabel("card"),
          provider: card.provider,
          tenderAmountCents: card.amountCents,
          itemCount: null,
          correlationId:
            this.pendingAuditAttempt?.correlationId ??
            createInstallmentAuditCorrelationId(this.options.audit),
        })
      : null;
    return this.runExclusive("cancel-card-repayment", async () => {
      const workflow = this.options.workflow;
      try {
        const result = await workflow.cancelPendingCardRepayment!();
        this.cancellableCard = null;
        this.pendingAuditAttempt = null;
        if (result.outcome === "approved") {
          const details = result.details;
          // 取消时顾客其实已付：续付照常入账，记续付成功而不是取消。
          await this.appendAttemptAudit(attempt, "Succeeded", {
            installmentGuid: details.installmentGuid,
            installmentNumber: details.installmentNumber,
            result: "approved-on-cancel",
          });
          this.patch({
            phase: "success",
            orderGuid: details.installmentGuid,
            total: aud(details.totalCents),
            remaining: aud(Math.max(0, details.balanceCents)),
            runtimeErrorCode: null,
            allowedActions: allowedActions({}),
            checkout: Object.freeze({
              ...withoutPreparedCollection(this.state.checkout),
              canConfirm: false,
              fullInstallmentConfirmationRequired: false,
              cashRepaymentStatus: "idle",
            }),
          });
          return false;
        }
        // 通道证明未扣款、占用已释放 = 取消还款。
        await this.appendRepaymentCancelAudit(attempt, "Succeeded");
        const canRestart =
          this.options.entry?.kind === "installment-repayment";
        this.patch({
          phase: canRestart ? "ready" : "cancelled",
          runtimeErrorCode: null,
          fieldIssue: null,
          orderGuid: null,
          remaining: aud(this.state.total.cents),
          tenders: Object.freeze([]),
          allowedActions: canRestart
            ? allowedActions({
                start: true,
                addCash: this.has(PAYMENT_PERMISSION.takeCash),
              })
            : allowedActions({}),
          checkout: Object.freeze({
            ...withoutPreparedCollection(this.state.checkout),
            canConfirm: false,
            fullInstallmentConfirmationRequired: false,
            cashRepaymentStatus: "idle",
            cash: Object.freeze({
              tenderedCents: 0,
              appliedCents: 0,
              changeCents: 0,
            }),
          }),
        });
        return true;
      } catch (error) {
        // 无法证明刷卡未扣款，收银员被阻断：原始异常（通道 / 网络错误）写中心日志。
        reportSwallowedError({
          area: "installment",
          action: "cancel-card-repayment",
          errorCode: "INSTALLMENT_CARD_CANCELLATION_UNCONFIRMED",
          error,
          level: "Error",
          context: {
            installmentGuid: card?.installmentGuid ?? null,
            provider: card?.provider ?? null,
          },
        });
        await this.appendRepaymentCancelAudit(
          attempt,
          "Failed",
          installmentAuditFailureCode(error),
        );
        // 无法证明未扣款：保持阻断，允许重试取消或走恢复核实，绝不当作未扣款。
        const stillCancellable = await this.refreshCardCancellation();
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode: "INSTALLMENT_CARD_CANCELLATION_UNCONFIRMED",
          allowedActions: allowedActions({
            recover: true,
            cancel: stillCancellable,
          }),
        });
        return false;
      }
    });
  }

  /**
   * 收银员在「首付已可结清整单」二次确认里选了取消：不改任何收款状态，只留审计
   * （对齐 WPF INSTALLMENT_REPAYMENT_CANCEL + FULL_FIRST_PAYMENT_CANCELLED）。由支付页取消按钮调用。
   */
  public declineFullInstallmentPayment(): Promise<void> {
    const tender = this.state.tenders[0];
    if (
      this.destroyed ||
      this.options.entry?.kind !== "installment-create" ||
      !tender ||
      !this.state.checkout.fullInstallmentConfirmationRequired
    ) {
      return Promise.resolve();
    }
    return appendInstallmentAudit(this.options.audit, {
      eventType: "INSTALLMENT_REPAYMENT_CANCEL",
      action: "installment-full-first-payment-cancel",
      screen: "payment",
      outcome: "Succeeded",
      reasonCode: "FULL_FIRST_PAYMENT_CANCELLED",
      installmentGuid: null,
      methodLabel: installmentMethodLabel(tender.method),
      provider: tender.provider ?? null,
      tenderAmountCents: tender.amount.cents,
      itemCount: this.state.checkout.lines.length,
    });
  }

  /** 新建分期记 SALE_COMPLETE + INSTALLMENT_CREATE，续付记 INSTALLMENT_REPAYMENT_COMPLETE + REPAYMENT（对齐 WPF）。 */
  private appendAttemptAudit(
    attempt: PendingAuditAttempt | null,
    outcome: "Succeeded" | "Failed",
    detail: Readonly<{
      installmentGuid: string | null;
      installmentNumber?: string | null;
      mode?: string;
      result?: string;
      safeMessage?: string;
      reasonCode?: string;
    }>,
  ): Promise<void> {
    if (!attempt) return Promise.resolve();
    const create = attempt.kind === "create";
    const record: InstallmentAuditRecord = {
      eventType: create ? "SALE_COMPLETE" : "INSTALLMENT_REPAYMENT_COMPLETE",
      action: create ? "installment-create" : "installment-repayment",
      screen: "payment",
      outcome,
      reasonCode: detail.reasonCode ?? (create ? "INSTALLMENT_CREATE" : "REPAYMENT"),
      installmentGuid: detail.installmentGuid,
      installmentNumber: detail.installmentNumber ?? null,
      methodLabel: attempt.methodLabel,
      provider: attempt.provider,
      tenderAmountCents: attempt.tenderAmountCents,
      itemCount: attempt.itemCount,
      mode: detail.mode ?? null,
      result: detail.result ?? null,
      safeMessage: detail.safeMessage ?? null,
      correlationId: attempt.correlationId,
    };
    return appendInstallmentAudit(this.options.audit, record);
  }

  /** 取消还款（释放已登记的现金 / 手动刷卡续付，或向刷卡通道取消续付）：INSTALLMENT_REPAYMENT_CANCEL。 */
  private appendRepaymentCancelAudit(
    attempt: PendingAuditAttempt | null,
    outcome: "Succeeded" | "Failed",
    safeMessage: string | null = null,
  ): Promise<void> {
    if (!attempt) return Promise.resolve();
    return appendInstallmentAudit(this.options.audit, {
      eventType: "INSTALLMENT_REPAYMENT_CANCEL",
      action: "installment-repayment-cancel",
      screen: "payment",
      outcome,
      reasonCode: "REPAYMENT_CANCELLED",
      installmentGuid: attempt.installmentGuid,
      methodLabel: attempt.methodLabel,
      provider: attempt.provider,
      tenderAmountCents: attempt.tenderAmountCents,
      safeMessage,
      correlationId: attempt.correlationId,
    });
  }

  /**
   * 恢复成功时补记本页此前失败（结果未知）的那次尝试。续付只在恢复出的是同一张分期单时补记；
   * 本页没有亲手发起过的阻断动作（别处遗留）无法归属动作类型与金额，不补记。
   */
  private async appendRecoveredAttemptAudit(
    installmentGuid: string,
    detail: Readonly<{ installmentNumber: string; mode: string }>,
  ): Promise<void> {
    const attempt = this.pendingAuditAttempt;
    this.pendingAuditAttempt = null;
    if (
      !attempt ||
      (attempt.kind === "repayment" && attempt.installmentGuid !== installmentGuid)
    ) {
      return;
    }
    await this.appendAttemptAudit(attempt, "Succeeded", {
      installmentGuid,
      installmentNumber: detail.installmentNumber,
      mode: detail.mode,
    });
  }

  /** 当前已登记、等收银员确认的现金 / 手动刷卡续付；关联号沿用本页结果未知的那次尝试。 */
  private preparedCollectionAttempt(): PendingAuditAttempt | null {
    const tender = this.state.tenders[0];
    const installmentGuid =
      this.preparedInstallmentGuid ??
      (this.options.entry?.kind === "installment-repayment"
        ? this.options.entry.installmentGuid
        : null);
    if (!tender || installmentGuid === null) return null;
    const manualCard = tender.provider === "manual-card";
    return Object.freeze({
      kind: "repayment",
      installmentGuid,
      methodLabel: installmentMethodLabel(manualCard ? "card" : "cash"),
      provider: manualCard ? "manual-card" : null,
      tenderAmountCents: tender.amount.cents,
      itemCount: null,
      correlationId:
        this.pendingAuditAttempt?.correlationId ??
        createInstallmentAuditCorrelationId(this.options.audit),
    });
  }

  public removeTender(tenderGuid: string): Promise<boolean> {
    const tender = this.state.tenders[0];
    if (
      !tender ||
      tender.tenderGuid !== tenderGuid ||
      !tender.reversible ||
      this.state.busy
    ) {
      return Promise.resolve(false);
    }
    this.patch({
      tenders: Object.freeze([]),
      remaining: aud(this.state.total.cents),
      allowedActions: allowedActions({
        start: true,
        addCash: this.has(PAYMENT_PERMISSION.takeCash),
      }),
      checkout: Object.freeze({
        ...this.state.checkout,
        canConfirm: false,
        fullInstallmentConfirmationRequired: false,
        cash: Object.freeze({
          tenderedCents: 0,
          appliedCents: 0,
          changeCents: 0,
        }),
      }),
    });
    return Promise.resolve(true);
  }

  public sendLinklyKey(_key: LinklySafeOperatorKey): Promise<boolean> {
    return Promise.resolve(false);
  }

  public markLinklyReceiptPrinted(): Promise<boolean> {
    return Promise.resolve(false);
  }

  public acknowledgeLinkly(): Promise<boolean> {
    return Promise.resolve(false);
  }

  public openInstallmentCustomerEditor(): void {
    const customer = this.state.checkout.installmentCustomer;
    if (!customer?.editable || this.state.busy) return;
    this.patchCustomer({ editorOpen: true });
  }

  public setInstallmentCustomerDraftName(value: string): void {
    this.patchCustomer({
      draftName: value.slice(0, INSTALLMENT_CUSTOMER_NAME_MAX_LENGTH),
    });
  }

  public setInstallmentCustomerDraftPhone(value: string): void {
    this.patchCustomer({
      draftPhone: value.slice(0, INSTALLMENT_CUSTOMER_PHONE_MAX_LENGTH),
    });
  }

  public saveInstallmentCustomer(): void {
    const customer = this.state.checkout.installmentCustomer;
    if (!customer?.editable) return;
    const name = customer.draftName.trim();
    const phone = customer.draftPhone.trim();
    if (!name || !phone) {
      this.patch({ fieldIssue: "installment-customer-required" });
      return;
    }
    this.patchCustomer({ name, phone, editorOpen: false });
    this.patch({ fieldIssue: null });
  }

  public cancelInstallmentCustomerEditor(): void {
    const customer = this.state.checkout.installmentCustomer;
    if (!customer?.editable) return;
    this.patchCustomer({
      draftName: customer.name,
      draftPhone: customer.phone,
      editorOpen: false,
    });
  }

  private initializeForbidden(
    providers: readonly PaymentProviderAvailability[],
  ): false {
    this.patch({
      initialized: true,
      phase: "ready",
      providers,
      fieldIssue: "checkout-unavailable",
      allowedActions: allowedActions({}),
    });
    return false;
  }

  private prepareCashRepayment(
    tenderedCents: number,
    collection: "cash" | "manual-card" = "cash",
  ): Promise<boolean> {
    const entry = this.options.entry;
    if (!entry || entry.kind !== "installment-repayment") {
      return Promise.resolve(false);
    }
    const manualCollection = collection === "manual-card";
    const prepareAttempt: PendingAuditAttempt = Object.freeze({
      kind: "repayment",
      installmentGuid: entry.installmentGuid,
      methodLabel: installmentMethodLabel(manualCollection ? "card" : "cash"),
      provider: manualCollection ? "manual-card" : null,
      tenderAmountCents: Math.min(tenderedCents, this.state.remaining.cents),
      itemCount: null,
      correlationId: null,
    });
    return this.runExclusive("prepare-collection", async () => {
      const workflow = this.options.workflow;
      if (!workflow.prepareCashRepayment) {
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode: "INSTALLMENT_CASH_CONFIRMATION_REQUIRED",
        });
        return false;
      }
      this.patch({ phase: "submitting", allowedActions: allowedActions({}) });
      try {
        const manualCard = collection === "manual-card";
        const prepared = await workflow.prepareCashRepayment({
          installmentGuid: entry.installmentGuid,
          amountCents: Math.min(tenderedCents, this.state.remaining.cents),
          method: manualCard ? "card" : "cash",
          ...(manualCard
            ? { cardProvider: "manual-card" as const }
            : { cashTenderedCents: tenderedCents }),
          voucherReference: null,
          voucherReservationToken: null,
        });
        this.cashOperationHash = prepared.operationHash;
        this.cashPath = prepared.path ?? "recovery";
        this.preparedInstallmentGuid = prepared.installmentGuid;
        const appliedCents = Math.min(prepared.amountCents, this.state.remaining.cents);
        this.patch({
          phase: "cash-collection-ready",
          tenders: Object.freeze([this.preparedTender(collection, appliedCents)]),
          remaining: aud(Math.max(0, this.state.total.cents - appliedCents)),
          allowedActions: allowedActions({
            cancel: this.canCancelPreparedCashRepayment(collection),
          }),
          checkout: Object.freeze({
            ...this.state.checkout,
            canConfirm: true,
            cashRepaymentStatus: "ready",
            preparedCollection: collection,
            cash: Object.freeze({
              // 手动刷卡没有实收 / 找零的概念，现金口径全部为 0。
              tenderedCents: manualCard ? 0 : tenderedCents,
              appliedCents: manualCard ? 0 : appliedCents,
              changeCents: manualCard
                ? 0
                : Math.max(0, tenderedCents - appliedCents),
            }),
          }),
          fieldIssue: null,
        });
        return true;
      } catch (error) {
        // 登记失败界面只给固定错误码；原始异常写中心日志（审计只有失败码）。
        reportSwallowedError({
          area: "installment",
          action: "prepare-collection",
          errorCode: repaymentSubmitFailureCode(error),
          error,
          level: "Error",
          context: {
            installmentGuid: entry.installmentGuid,
            collection,
          },
        });
        // 登记阶段失败 = 本次续付未成功（未收款）；claim 确定性失败已由 action 仓储写过审计。
        if (!isRepaymentFailureAuditedByActionStore(error)) {
          await this.appendAttemptAudit(prepareAttempt, "Failed", {
            installmentGuid: entry.installmentGuid,
            safeMessage: installmentAuditFailureCode(error),
          });
        }
        // 中文注释：占用中 / 通道未放开要给出明确提示（本次未收款），不再一律“结账失败”。
        const runtimeErrorCode = repaymentSubmitFailureCode(error);
        let recoveryRequired = true;
        try {
          recoveryRequired =
            (await workflow.hasRecoveryRequired?.()) ?? true;
        } catch (probeError) {
          // 本地耐久事实无法核实时必须 fail closed，禁止开始新操作。
          reportSwallowedError({
            area: "installment",
            action: "prepare-collection-recovery-check",
            error: probeError,
          });
        }
        if (!recoveryRequired) {
          this.patch({
            phase: "ready",
            runtimeErrorCode,
            allowedActions: allowedActions({
              start: true,
              addCash: this.has(PAYMENT_PERMISSION.takeCash),
            }),
            checkout: Object.freeze({
              ...this.state.checkout,
              canConfirm: false,
              cashRepaymentStatus: "idle",
            }),
          });
          return false;
        }
        this.patch({
          phase: "recovery-required",
          runtimeErrorCode,
          allowedActions: allowedActions({ recover: true }),
        });
        return false;
      }
    });
  }

  public recordSuccessRendered(): void {
    const startedAt = this.cashConfirmationStartedAt;
    const operationHash = this.cashOperationHash;
    if (
      this.state.phase !== "success" ||
      startedAt === null ||
      operationHash === null ||
      this.cashSuccessRecordedOperationHash === operationHash
    ) {
      return;
    }
    // 先标记再写旁路指标，确保重复 render 或指标异常都不会重复上报。
    this.cashSuccessRecordedOperationHash = operationHash;
    this.cashConfirmationStartedAt = null;
    this.recordPresenterSuccess(startedAt);
  }

  private monotonicNowMilliseconds(): number {
    try {
      const injected = this.options.monotonicNowMilliseconds?.();
      if (injected !== undefined && Number.isFinite(injected)) return injected;
    } catch {
      // 性能时钟是旁路；原生 uptime 不可用时不能中断现金确认。
    }
    const performanceNow = globalThis.performance?.now();
    return performanceNow !== undefined && Number.isFinite(performanceNow)
      ? performanceNow
      : Date.now();
  }

  private recordPresenterSuccess(startedAt: number): void {
    try {
      const result = this.options.performanceRecorder?.record({
        name: "presenter-success",
        elapsedMs: Math.max(0, this.monotonicNowMilliseconds() - startedAt),
        operationHash: this.cashOperationHash ?? "sha256:unknown",
        path: this.cashPath,
        outcome: "success",
      });
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // 指标失败不得改变支付结果。
    }
  }

  private async loadProviders(): Promise<readonly PaymentProviderAvailability[]> {
    if (!this.options.workflow.listPaymentProviderAvailability) {
      return EMPTY_PROVIDERS;
    }
    try {
      return Object.freeze(
        (await this.options.workflow.listPaymentProviderAvailability()).map(
          (entry) =>
            this.providerPermission(entry.provider)
              ? Object.freeze({ ...entry })
              : Object.freeze({
                  provider: entry.provider,
                  available: false,
                  blocker: "PAYMENT_PROVIDER_UNKNOWN" as const,
                }),
        ),
      );
    } catch (error) {
      // 读取失败时所有刷卡通道都不可选；上报原始异常，方便排查「没有刷卡按钮」。
      reportSwallowedError({
        area: "installment",
        action: "load-providers",
        error,
      });
      return EMPTY_PROVIDERS;
    }
  }

  private firstMethod(
    providers: readonly PaymentProviderAvailability[],
  ): PaymentUiMethod | null {
    if (this.has(PAYMENT_PERMISSION.takeCash)) return "cash";
    for (const provider of providers) {
      if (provider.available && this.providerPermission(provider.provider)) {
        return provider.provider;
      }
    }
    return null;
  }

  private methodAvailable(method: PaymentUiMethod): boolean {
    if (
      this.destroyed ||
      this.state.busy ||
      !this.state.allowedActions.start
    ) {
      return false;
    }
    if (method === "cash") return this.has(PAYMENT_PERMISSION.takeCash);
    return (
      this.providerPermission(method) &&
      this.state.providers.some(
        (entry) => entry.provider === method && entry.available,
      )
    );
  }

  private providerPermission(provider: PaymentProvider): boolean {
    return this.has(
      provider === "voucher"
        ? PAYMENT_PERMISSION.takeVoucher
        : PAYMENT_PERMISSION.takeCard,
    );
  }

  private canCreate(): boolean {
    return (
      this.has(INSTALLMENTS_CREATE_PERMISSION) &&
      this.has(PAYMENT_PERMISSION.view) &&
      this.has(PAYMENT_PERMISSION.confirm)
    );
  }

  private canRepay(): boolean {
    return (
      this.has(INSTALLMENTS_ADD_REPAYMENT_PERMISSION) &&
      this.has(PAYMENT_PERMISSION.view) &&
      this.has(PAYMENT_PERMISSION.confirm)
    );
  }

  private has(permission: string): boolean {
    return this.granted.has(permission);
  }

  private canCancelPreparedCashRepayment(
    collection: "cash" | "manual-card" = "cash",
  ): boolean {
    // 中文注释：现金取消需要取消权限（钱可能已进钱箱）；手动刷卡的“未付款，返回”由原收银员直接完成
    // （对齐 WPF #1195），运行时会再核对是否原收银员、尝试是否从未被确认过。
    return (
      (collection === "manual-card" || this.has(INSTALLMENTS_CANCEL_PERMISSION)) &&
      Boolean(this.options.workflow.cancelPreparedCashRepayment)
    );
  }

  private preparedTender(
    collection: "cash" | "manual-card",
    appliedCents: number,
  ): PaymentPresenterState["tenders"][number] {
    return Object.freeze(
      collection === "manual-card"
        ? {
            tenderGuid: this.options.createTenderId(),
            method: "card" as const,
            amount: aud(appliedCents),
            reversible: false,
            provider: "manual-card" as const,
          }
        : {
            tenderGuid: this.options.createTenderId(),
            method: "cash" as const,
            amount: aud(appliedCents),
            reversible: false,
            provider: null,
          },
    );
  }

  private clearVoucher(): void {
    this.voucherReference = "";
    this.patch({
      voucherCaptured: false,
      sensitiveInputRevision: this.state.sensitiveInputRevision + 1,
    });
  }

  private patchCustomer(
    patch: Partial<NonNullable<PaymentCheckoutPresentation["installmentCustomer"]>>,
  ): void {
    const customer = this.state.checkout.installmentCustomer;
    if (!customer) return;
    this.patch({
      checkout: Object.freeze({
        ...this.state.checkout,
        installmentCustomer: Object.freeze({ ...customer, ...patch }),
      }),
    });
  }

  /**
   * @param action 动作名，只用于诊断上报（如 checkout-submit），不参与任何判断。
   */
  private runExclusive(
    action: string,
    operation: () => Promise<boolean>,
  ): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    if (this.actionInFlight) return Promise.resolve(false);
    this.patch({ busy: true });
    const pending = Promise.resolve()
      .then(operation)
      .catch((error: unknown) => {
        // 兜底：动作内未预料的异常只会变成 PAYMENT_CHECKOUT_FAILED，收银员无法继续收款；
        // 原始异常连同当时的阶段写进中心日志，否则门店卡单时无从查起。
        reportSwallowedError({
          area: "installment",
          action,
          errorCode: "PAYMENT_CHECKOUT_FAILED",
          error,
          level: "Error",
          context: {
            phase: this.state.phase,
            entryKind: this.options.entry?.kind ?? "none",
            orderGuid: this.state.orderGuid,
          },
        });
        this.patch({ runtimeErrorCode: "PAYMENT_CHECKOUT_FAILED" });
        return false;
      })
      .finally(() => {
        if (this.actionInFlight === pending) {
          this.actionInFlight = null;
          this.patch({ busy: false });
        }
      });
    this.actionInFlight = pending;
    return pending;
  }

  /**
   * 进入恢复态时顺带探测「能否移交到恢复中心」：按钮只在 create 以外的可移交动作上出现。
   * 探测是只读且尽力而为的，失败一律当作不可移交；结果没变化时不触发额外刷新。
   */
  private async refreshParkable(): Promise<void> {
    const workflow = this.options.workflow;
    const sequence = ++this.parkRefreshSequence;
    let parkable = false;
    try {
      parkable = (await workflow.canParkBlocking?.()) === true;
    } catch (error) {
      // 探测失败按不可移交处理；上报以便排查「移交恢复中心」按钮缺失。
      reportSwallowedError({
        area: "installment",
        action: "probe-parkable",
        error,
      });
      parkable = false;
    }
    if (
      this.destroyed ||
      sequence !== this.parkRefreshSequence ||
      this.state.phase !== "recovery-required" ||
      (this.state.checkout.parkable ?? false) === parkable
    ) {
      return;
    }
    this.patch({
      checkout: Object.freeze({ ...this.state.checkout, parkable }),
    });
  }

  /**
   * 把当前未结的分期动作移交到恢复中心，之后可继续收下一单。
   * 纯本地操作：不调用 provider、不改动 action 状态；取回后仍走既有恢复入口（含现金钱箱核对）。
   */
  public parkForRecoveryCenter(): Promise<boolean> {
    if (
      this.state.phase !== "recovery-required" ||
      this.state.checkout.parkable !== true ||
      !this.options.workflow.parkBlockingForRecoveryCenter
    ) {
      return Promise.resolve(false);
    }
    return this.runExclusive("park-for-recovery-center", async () => {
      try {
        await this.options.workflow.parkBlockingForRecoveryCenter!();
      } catch (error) {
        // 失败（无权限 / 已被处理 / 存储不支持）时留在恢复态，不改任何资金事实。
        reportSwallowedError({
          area: "installment",
          action: "park-for-recovery-center",
          errorCode: "INSTALLMENT_PARK_FAILED",
          error,
        });
        this.patch({ runtimeErrorCode: "INSTALLMENT_PARK_FAILED" });
        return false;
      }
      this.parkRefreshSequence += 1;
      this.patch({
        runtimeErrorCode: null,
        checkout: Object.freeze({ ...this.state.checkout, parkable: false }),
      });
      return true;
    });
  }

  private patch(patch: Partial<PaymentPresenterState>): void {
    if (this.destroyed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
    if (patch.phase === "recovery-required") void this.refreshParkable();
  }
}

function initialState(
  entry: InstallmentCheckoutEntry | null,
  cashAvailable: boolean,
): PaymentPresenterState {
  return {
    phase: "loading",
    busy: false,
    initialized: false,
    providers: EMPTY_PROVIDERS,
    cashAvailable,
    selectedMethod: null,
    amountText: "",
    voucherCaptured: false,
    sensitiveInputRevision: 0,
    fieldIssue: null,
    runtimeErrorCode: null,
    orderGuid: null,
    total: ZERO_AUD,
    remaining: ZERO_AUD,
    tenders: Object.freeze([]),
    attemptId: null,
    // 分期没有 PaymentAttempt 窗口身份，但仍必须履行统一公开状态契约。
    attemptCreatedAtIso: null,
    provider: null,
    runtimeStatus: null,
    allowedActions: allowedActions({}),
    tenderReversalRecovery: null,
    checkout: checkoutPresentation(
      entry?.kind ?? "installment-recovery",
    ),
    linkly: Object.freeze({
      status: null,
      errorCode: null,
      allowedKeys: Object.freeze([]),
    }),
  };
}

function checkoutPresentation(
  flow: PaymentCheckoutPresentation["flow"],
): PaymentCheckoutPresentation {
  return Object.freeze({
    flow,
    lines: Object.freeze([]),
    installmentCustomer: null,
    cash: Object.freeze({
      tenderedCents: 0,
      appliedCents: 0,
      changeCents: 0,
    }),
    canConfirm: false,
    fullInstallmentConfirmationRequired: false,
    cashRepaymentStatus: "idle",
  });
}

/**
 * 续付提交失败时支付页展示的错误码。占用中与通道未放开都发生在任何 provider 调用之前、
 * 本地 action 已终结，明确告诉收银员「本次未收款」；其余失败保持原来的通用提示。
 */
/** 已登记、等待收银员确认的收款 tender：现金，或手动刷卡（provider=manual-card）；且不可撤销。 */
function isPreparedCollectionTender(
  tender: PaymentPresenterState["tenders"][number] | undefined,
): boolean {
  return (
    tender !== undefined &&
    tender.reversible === false &&
    (tender.method === "cash" || tender.provider === "manual-card")
  );
}

function withoutPreparedCollection(
  checkout: PaymentCheckoutPresentation,
): PaymentCheckoutPresentation {
  const {
    preparedCollection: _preparedCollection,
    preparedInitiatorName: _preparedInitiatorName,
    ...rest
  } = checkout;
  return rest;
}

function repaymentSubmitFailureCode(
  error: unknown,
):
  | "ONLINE_REQUIRED"
  | "INSTALLMENT_REPAYMENT_BUSY"
  | "INSTALLMENT_REPAYMENT_METHOD_UNSUPPORTED"
  | "PAYMENT_CHECKOUT_FAILED" {
  if (!(error instanceof InstallmentWorkflowError)) {
    return "PAYMENT_CHECKOUT_FAILED";
  }
  switch (error.code) {
    case "online-required":
      return "ONLINE_REQUIRED";
    case "claim-busy":
      return "INSTALLMENT_REPAYMENT_BUSY";
    case "payment-method-unsupported":
      return "INSTALLMENT_REPAYMENT_METHOD_UNSUPPORTED";
    default:
      return "PAYMENT_CHECKOUT_FAILED";
  }
}

function customerPresentation(
  editable: boolean,
): NonNullable<PaymentCheckoutPresentation["installmentCustomer"]> {
  return Object.freeze({
    name: "",
    phone: "",
    editable,
    editorOpen: false,
    draftName: "",
    draftPhone: "",
    installmentNumber: null,
  });
}

function allowedActions(
  input: Partial<PaymentPresenterState["allowedActions"]>,
): PaymentPresenterState["allowedActions"] {
  return Object.freeze({
    start: false,
    changeProvider: true,
    recover: false,
    cancel: false,
    addCash: false,
    removeTender: false,
    ...input,
  });
}

function unavailable(
  provider: PaymentProvider,
): PaymentProviderAvailability {
  return Object.freeze({
    provider,
    available: false,
    blocker: "PAYMENT_PROVIDER_UNKNOWN",
  });
}

function aud(cents: number): Money {
  return Object.freeze({ currency: "AUD", cents });
}

function centsText(cents: number): string {
  return (cents / 100).toFixed(2);
}
