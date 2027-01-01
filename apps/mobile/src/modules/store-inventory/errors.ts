import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import type { Tr } from "./labels";

/** 后端错误码 → 英文界面用的文案；中文界面直接显示后端给的中文说明（可能带具体数字）。 */
const ERROR_KEYS: Readonly<Record<string, string>> = {
  INVALID_REQUEST: "errors.invalidRequest",
  INVENTORY_NOT_ALLOWED: "errors.notAllowed",
  INVENTORY_STORE_NOT_ALLOWED: "errors.notAllowed",
  INVENTORY_NOT_ENABLED: "errors.notEnabled",
  INVENTORY_BUSY: "errors.busy",
  PRODUCT_NOT_FOUND: "errors.productNotFound",
  DOCUMENT_NOT_FOUND: "errors.documentNotFound",
  DOCUMENT_BEFORE_ENABLED: "errors.beforeEnabled",
  DOCUMENT_ALREADY_RECEIVED: "errors.alreadyReceived",
  DOCUMENT_CHANGED: "errors.documentChanged",
  DOCUMENT_NOT_RECEIVED: "errors.notReceived",
  ORDER_NOT_COMPLETED: "errors.orderNotCompleted",
  NOTHING_TO_RECEIVE: "errors.nothingToReceive",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** 错误码和说明：HTTP 4xx 的在 response.data 里，200 但 success=false 的直接在错误对象上。 */
function errorBody(error: unknown): Record<string, unknown> | null {
  const record = asRecord(error);
  return asRecord(asRecord(record?.response)?.data) ?? record;
}

export function inventoryErrorCode(error: unknown): string | null {
  const body = errorBody(error);
  const code = body?.errorCode ?? body?.code;
  return typeof code === "string" && code in ERROR_KEYS ? code : null;
}

/** 单据在别处被动过（别人刚入了库、撤了、改了、删了）：屏幕上这份已经不对，要重新取。 */
const CHANGED_ELSEWHERE: ReadonlySet<string> = new Set([
  "INVENTORY_NOT_ENABLED",
  "DOCUMENT_NOT_FOUND",
  "DOCUMENT_BEFORE_ENABLED",
  "DOCUMENT_ALREADY_RECEIVED",
  "DOCUMENT_CHANGED",
  "DOCUMENT_NOT_RECEIVED",
  "ORDER_NOT_COMPLETED",
  "NOTHING_TO_RECEIVE",
]);

export function isChangedElsewhere(error: unknown): boolean {
  const code = inventoryErrorCode(error);
  return code !== null && CHANGED_ELSEWHERE.has(code);
}

/** 网络、登录失效这类通用错误交给公用的说法。 */
export function inventoryErrorMessage(error: unknown, t: Tr, language: string): string {
  const code = inventoryErrorCode(error);
  if (!code) return resolveLocalizedErrorMessage(error, { t, language, fallbackKey: "storeInventory:errors.unknown" });
  const message = errorBody(error)?.message;
  return language.toLowerCase().startsWith("zh") && typeof message === "string" && message.trim()
    ? message.trim()
    : t(`storeInventory:${ERROR_KEYS[code]}`);
}
