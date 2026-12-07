import type { PaymentMethodSettings } from "./payment-method-settings";
import type {
  SettingsLinklyTerminalAssignmentInput,
  SettingsPaymentSettingsInput,
} from "./settings-presenter";
import { describeSettingsAuditError } from "./settings-system-audit";

import {
  auditActorPayload,
  type AuditActorInput,
  type AuditEventDraft,
} from "@/core/contracts";

/**
 * 收银设置变更（POS_SETTING_CHANGE）：在设置页保存付款方式 / 付款终端 / 打印机 / 扫码枪等本机设置。
 * 需要 POS API 先登记该类型（否则上传被判 INVALID_OPERATION_TYPE 永久拒收），所以上线顺序是
 * 先部署 POS API 再发客户端。分区（ReasonCode）服务端只做结构化清洗、不设白名单，新增分区不用改服务端。
 *
 * 摘要（safeMessage）规则：开关、枚举、数值写「旧值->新值」；门店资料文本、设备标识等只写「哪些字段变了」，
 * 绝不写值；付款凭据（PairCode、令牌）根本不进入本模块。
 */
export const POS_SETTING_CHANGE_EVENT_TYPE = "POS_SETTING_CHANGE";

export type PosSettingChangeSection =
  | "PAYMENT_METHODS"
  | "PAYMENT_TERMINAL"
  | "PRINTER"
  /** 扫码枪重复读码过滤窗口等扫码设置。 */
  | "SCANNER";

export type PosSettingChangeRecord = Readonly<{
  section: PosSettingChangeSection;
  /** 本机动作名，作为 properties.action 上传。 */
  action:
    | "save-payment-methods"
    | "save-payment-terminal"
    | "save-square-direct"
    | "pair-linkly"
    | "assign-linkly-terminal"
    | "select-linkly-terminal"
    | "save-printer"
    | "save-scan-repeat-window";
  outcome: "Succeeded" | "Failed";
  /** properties.result：saved / failed / unknown 等。 */
  result: string;
  /** properties.mode：付款通道（square / linkly / zeller）。 */
  mode?: string | null;
  summary: string | null;
}>;

/** 打印机设置里参与摘要的字段（与 ReceiptPrinterSettings 同名，结构化引用避免 feature 依赖 db 层）。 */
export type PrinterSettingsLike = Readonly<{
  printEnabled: boolean;
  drawerEnabled: boolean;
  peripheralId: string | null;
  paper: string;
  locale: string;
  brandName: string;
  storeName: string;
  address: string;
  phone: string;
  abn: string;
  returnPolicy: string;
  voucherTerms: string;
  installmentTerms: string;
}>;

const MAX_SUMMARY_LENGTH = 500;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,63}$/u;

export function buildPosSettingChangeEvent(
  input: Readonly<{
    createId(): string;
    nowIso(): string;
    actor: AuditActorInput | null;
    record: PosSettingChangeRecord;
  }>,
): AuditEventDraft {
  const { record } = input;
  return {
    eventId: input.createId(),
    eventType: POS_SETTING_CHANGE_EVENT_TYPE,
    occurredAtIso: input.nowIso(),
    orderGuid: null,
    correlationId: input.createId(),
    payload: Object.freeze({
      source: "ipad-pos",
      screen: "settings",
      action: record.action,
      outcome: record.outcome,
      reasonCode: record.section,
      result: record.result,
      ...(record.mode ? { mode: record.mode } : {}),
      ...(record.summary
        ? { safeMessage: record.summary.slice(0, MAX_SUMMARY_LENGTH) }
        : {}),
      ...(input.actor ? auditActorPayload(input.actor) : {}),
    }),
  };
}

/** 付款方式只有两个公开布尔开关：写出变化的开关及其旧值->新值。 */
export function paymentMethodsChangeSummary(
  before: PaymentMethodSettings | null,
  after: PaymentMethodSettings,
): string {
  const parts: string[] = [];
  for (const key of ["useManualCard", "giftCardEnabled"] as const) {
    if (!before) {
      parts.push(`${key}=${String(after[key])}`);
    } else if (before[key] !== after[key]) {
      parts.push(`${key}=${String(before[key])}->${String(after[key])}`);
    }
  }
  return parts.length ? parts.join("; ") : "unchanged";
}

/** 付款终端：通道与环境写旧值->新值；Square 设备 / 门店标识只写「已变更」。 */
export function paymentTerminalChangeSummary(
  before: SettingsPaymentSettingsInput | null,
  after: SettingsPaymentSettingsInput,
): string {
  const parts = [
    `provider=${before ? `${before.provider}->` : ""}${after.provider}`,
  ];
  const environment = (value: SettingsPaymentSettingsInput | null) =>
    value?.provider === "square"
      ? value.square.environment
      : value?.provider === "linkly"
        ? value.linkly.environment
        : null;
  const nextEnvironment = environment(after);
  const previousEnvironment = environment(before);
  if (nextEnvironment) {
    parts.push(
      previousEnvironment && previousEnvironment !== nextEnvironment
        ? `environment=${previousEnvironment}->${nextEnvironment}`
        : `environment=${nextEnvironment}`,
    );
  }
  if (after.provider === "square") {
    const previous = before?.provider === "square" ? before.square : null;
    if (!previous || previous.deviceId !== after.square.deviceId) {
      parts.push("squareDevice=changed");
    }
    if (!previous || previous.locationId !== after.square.locationId) {
      parts.push("squareLocation=changed");
    }
  }
  return parts.join("; ");
}

export function linklyPairSummary(
  environment: string,
  terminalId: string,
): string {
  // PairCode 是一次性配对凭据，调用方不得传入；这里只记环境与终端号。
  return [`environment=${safeToken(environment)}`, `terminal=${safeToken(terminalId)}`].join("; ");
}

export function linklyAssignmentSummary(
  environment: string,
  input: SettingsLinklyTerminalAssignmentInput,
): string {
  return [
    `environment=${safeToken(environment)}`,
    `terminal=${safeToken(input.terminalId)}`,
    `device=${safeToken(input.assignedDeviceCode ?? "none")}->${safeToken(input.targetDeviceCode ?? "none")}`,
  ].join("; ");
}

/** 打印机：开关 / 纸宽 / 语言写旧值->新值；打印机标识与门店资料文本只写字段名。 */
export function printerChangeSummary(
  before: PrinterSettingsLike | null,
  after: PrinterSettingsLike,
): string {
  const parts: string[] = [];
  for (const key of ["printEnabled", "drawerEnabled", "paper", "locale"] as const) {
    if (!before) parts.push(`${key}=${String(after[key])}`);
    else if (before[key] !== after[key]) {
      parts.push(`${key}=${String(before[key])}->${String(after[key])}`);
    }
  }
  if (!before || before.peripheralId !== after.peripheralId) {
    parts.push(`printer=${after.peripheralId ? "changed" : "cleared"}`);
  }
  const textKeys = [
    "brandName",
    "storeName",
    "address",
    "phone",
    "abn",
    "returnPolicy",
    "voucherTerms",
    "installmentTerms",
  ] as const;
  const changedText = before
    ? textKeys.filter((key) => before[key] !== after[key])
    : [];
  if (changedText.length) parts.push(`profileChanged=${changedText.join(",")}`);
  return parts.length ? parts.join("; ") : "unchanged";
}

/** 扫码枪重复读码过滤窗口（毫秒，整数）：写旧值->新值；相同时为 unchanged，调用方据此不记。 */
export function scanRepeatWindowChangeSummary(
  beforeMs: number,
  afterMs: number,
): string {
  const format = (value: number) =>
    Number.isInteger(value) ? String(value) : "invalid";
  return beforeMs === afterMs
    ? "unchanged"
    : `repeatWindowMs=${format(beforeMs)}->${format(afterMs)}`;
}

/** 失败的保存：result=failed，摘要追加异常类型与错误码（不写 message）。 */
export function failedSettingChange(
  record: Omit<PosSettingChangeRecord, "outcome" | "result">,
  error: unknown,
): PosSettingChangeRecord {
  const description = describeSettingsAuditError(error);
  return {
    ...record,
    outcome: "Failed",
    result: "failed",
    summary: [record.summary, description].filter(Boolean).join("; ") || null,
  };
}

function safeToken(value: string): string {
  const trimmed = value.trim();
  return SAFE_TOKEN.test(trimmed) ? trimmed : "invalid";
}
