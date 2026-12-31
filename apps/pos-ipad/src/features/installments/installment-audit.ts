import type { InstallmentPaymentMethod } from "./installment-models";

import {
  auditActorPayload,
  type AuditActorInput,
  type AuditRepositoryPort,
} from "@/core/contracts";

/**
 * 分期员工操作审计的注入依赖。由组合根在创建 presenter 时一次性冻结；
 * presenter 未拿到它（旧测试 / 非生产实现）时一律不写审计，业务行为不变。
 */
export type InstallmentAuditPort = Readonly<{
  audit: Pick<AuditRepositoryPort, "append">;
  /** 生产为 Crypto.randomUUID：eventId / correlationId 上传时要求 UUID。 */
  createId(): string;
  nowIso(): string;
  /** 与 workflow lease 同一会话的可信收银员身份；动作发生时原样冻结进载荷。 */
  actor: AuditActorInput;
}>;

/** 后端只接受这几类分期相关操作类型；作废 / 取消整张分期单照 WPF 记为 INSTALLMENT_REPAYMENT_CANCEL。 */
export type InstallmentAuditEventType =
  | "SALE_COMPLETE"
  | "INSTALLMENT_REPAYMENT_COMPLETE"
  | "INSTALLMENT_REPAYMENT_CANCEL"
  | "INSTALLMENT_PICKUP_CONFIRM";

export type InstallmentAuditRecord = Readonly<{
  eventType: InstallmentAuditEventType;
  /** 本机动作名（kebab-case），作为 properties.action 上传。 */
  action: string;
  screen: "payment" | "installments";
  outcome: "Succeeded" | "Failed";
  /** 大写下划线原因码，口径对齐 WPF（INSTALLMENT_CREATE / REPAYMENT / VOID / PICKUP 等）。 */
  reasonCode: string;
  /** 分期单 Guid；分期单是服务端订单，只能放进 payload.linkedOrderGuid，不能填 orderGuid。 */
  installmentGuid: string | null;
  installmentNumber?: string | null;
  /** 付款方式文本（≤32），如 "Cash" / "Card" / "Installment+Cash"。 */
  methodLabel?: string | null;
  /** 刷卡通道（square / linkly-cloud / zeller / manual-card），只留本地排障。 */
  provider?: string | null;
  tenderAmountCents?: number | null;
  itemCount?: number | null;
  mode?: string | null;
  result?: string | null;
  /** 简短排障文本：只放错误码 / 异常类型名，绝不放卡号、券码、令牌、顾客电话。 */
  safeMessage?: string | null;
  /** 同一次尝试的失败与后续恢复成功共用一个关联号；缺省新生成。 */
  correlationId?: string | null;
}>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const METHOD_LABEL_MAX_LENGTH = 32;
const SAFE_MESSAGE_MAX_LENGTH = 500;

/**
 * 旁路尽力写一条分期审计：任何失败（端口缺省、身份无效、SQLite 写失败）都吞掉，
 * 绝不能改变已经发生的业务结果（钱已收 / 单已取消都是不可逆事实）。
 */
export async function appendInstallmentAudit(
  port: InstallmentAuditPort | null | undefined,
  record: InstallmentAuditRecord | null,
): Promise<void> {
  // record 为 null 表示这次结果不归属本动作（例如 workflow 实际恢复的是另一笔阻断动作），不写。
  if (!port || !record) return;
  try {
    const eventId = port.createId();
    const correlationId = record.correlationId ?? port.createId();
    await port.audit.append([
      {
        eventId,
        eventType: record.eventType,
        occurredAtIso: port.nowIso(),
        // 分期单不在本机 local_orders：填了会让 append 回查订单 scope 失败。
        orderGuid: null,
        correlationId,
        payload: installmentAuditPayload(port.actor, record),
      },
    ]);
  } catch {
    // 中文注释：员工操作审计是旁路事实，写入失败只能放弃本条，不能把业务结果改成失败。
  }
}

/** 预先生成一次尝试的关联号（失败与随后的恢复成功共用）；端口缺省或生成失败返回 null。 */
export function createInstallmentAuditCorrelationId(
  port: InstallmentAuditPort | null | undefined,
): string | null {
  if (!port) return null;
  try {
    return port.createId();
  } catch {
    return null;
  }
}

/**
 * 载荷键名必须避开审计仓储的敏感键检查（payment / card / voucher / reference 等子串），
 * 所以金额用 tenderAmountCents、通道用 provider，不出现 paymentMethod / cardProvider 之类的键。
 */
function installmentAuditPayload(
  actor: AuditActorInput,
  record: InstallmentAuditRecord,
): Readonly<Record<string, unknown>> {
  if (!REASON_CODE_PATTERN.test(record.reasonCode)) {
    throw new TypeError("Installment audit reason code is invalid.");
  }
  const linkedOrderGuid =
    record.installmentGuid !== null && UUID_PATTERN.test(record.installmentGuid)
      ? record.installmentGuid.toLowerCase()
      : null;
  const methodLabel = optionalText(record.methodLabel, METHOD_LABEL_MAX_LENGTH);
  const safeMessage = optionalText(record.safeMessage, SAFE_MESSAGE_MAX_LENGTH);
  const tenderAmountCents =
    typeof record.tenderAmountCents === "number" &&
    Number.isSafeInteger(record.tenderAmountCents) &&
    record.tenderAmountCents >= 0
      ? record.tenderAmountCents
      : null;
  const itemCount =
    typeof record.itemCount === "number" &&
    Number.isSafeInteger(record.itemCount) &&
    record.itemCount >= 0
      ? record.itemCount
      : null;
  return Object.freeze({
    source: "ipad-pos",
    action: record.action,
    screen: record.screen,
    outcome: record.outcome,
    reasonCode: record.reasonCode,
    ...(linkedOrderGuid ? { linkedOrderGuid } : {}),
    ...(optionalText(record.installmentNumber, 64)
      ? { installmentNumber: optionalText(record.installmentNumber, 64) }
      : {}),
    ...(methodLabel ? { methodLabel } : {}),
    ...(optionalText(record.provider, 32)
      ? { provider: optionalText(record.provider, 32) }
      : {}),
    ...(tenderAmountCents !== null ? { tenderAmountCents } : {}),
    ...(itemCount !== null ? { itemCount } : {}),
    ...(optionalText(record.mode, 64) ? { mode: optionalText(record.mode, 64) } : {}),
    ...(optionalText(record.result, 64)
      ? { result: optionalText(record.result, 64) }
      : {}),
    ...(safeMessage ? { safeMessage } : {}),
    ...auditActorPayload(actor),
  });
}

/** WPF 的 PaymentMethodKind.ToString()：Cash / Card / Voucher。 */
export function installmentMethodLabel(
  method: InstallmentPaymentMethod,
): "Cash" | "Card" | "Voucher" {
  if (method === "card") return "Card";
  if (method === "voucher") return "Voucher";
  return "Cash";
}

/** 新建分期的付款方式文本，对齐 WPF 的 $"Installment+{Method}"。 */
export function installmentCreateMethodLabel(
  method: InstallmentPaymentMethod,
): string {
  return `Installment+${installmentMethodLabel(method)}`;
}

/**
 * 失败排障码：工作流错误用其稳定错误码（如 payment-recovery-required）；
 * 其他异常只取类型名（对齐 WPF 的 ex.GetType().Name），不带可能含敏感内容的 message。
 */
export function installmentAuditFailureCode(error: unknown): string {
  const code = workflowErrorCode(error);
  if (code !== null) return code;
  if (error instanceof Error && error.name.trim().length > 0) {
    return error.name.trim().slice(0, 64);
  }
  return "UnknownError";
}

/** 非工作流错误 = 未预期异常；新建分期据此区分 INSTALLMENT_CREATE 与 INSTALLMENT_CREATE_EXCEPTION。 */
export function isUnexpectedInstallmentFailure(error: unknown): boolean {
  return workflowErrorCode(error) === null;
}

/**
 * 续付登记 claim 阶段的这两类确定性失败，本地 action 仓储已在终结 action 的同一事务里写过
 * INSTALLMENT_REPAYMENT_PAYMENT_METHOD_UNSUPPORTED / INSTALLMENT_REPAYMENT_CLAIM_REVIEW
 * （上传为 INSTALLMENT_REPAYMENT_COMPLETE + Failed），presenter 不再重复写。
 */
export function isRepaymentFailureAuditedByActionStore(error: unknown): boolean {
  const code = workflowErrorCode(error);
  return (
    code === "payment-method-unsupported" || code === "claim-review-required"
  );
}

/**
 * 按 InstallmentWorkflowError 的 name + code 识别工作流错误。
 * 不 import presenter 里的类，避免 presenter ↔ 审计模块循环依赖。
 */
function workflowErrorCode(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== "InstallmentWorkflowError") {
    return null;
  }
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function optionalText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized.slice(0, maxLength);
}
