import type { Tr } from "@/modules/store-inventory/labels";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";

/**
 * 后端错误码 → 英文界面用的文案；中文界面直接显示后端给的中文说明（可能带具体的商品、分钟数）。
 * 前几个是库存通用的（订货推荐和库存过同一道关），REORDER_ 开头的是订货推荐自己的。
 */
const ERROR_KEYS: Readonly<Record<string, string>> = {
  INVALID_REQUEST: "errors.invalidRequest",
  INVENTORY_NOT_ALLOWED: "errors.notAllowed",
  INVENTORY_STORE_NOT_ALLOWED: "errors.notAllowed",
  INVENTORY_NOT_ENABLED: "errors.notEnabled",
  INVENTORY_BUSY: "errors.busy",
  PRODUCT_NOT_FOUND: "errors.productNotFound",
  REORDER_STOCK_NOT_READY: "errors.stockNotReady",
  REORDER_SALES_REFRESHING: "errors.salesRefreshing",
  REORDER_JUST_REFRESHED: "errors.justRefreshed",
  REORDER_WAREHOUSE_SUPPLIER: "errors.warehouseSupplier",
  REORDER_ORDER_NOT_FOUND: "errors.orderNotFound",
  REORDER_ORDER_CLOSED: "errors.orderClosed",
  REORDER_OPPORTUNITY_NOT_FOUND: "errors.opportunityNotFound",
  REORDER_EXCLUSION_NOT_FOUND: "errors.exclusionNotFound",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** 错误码和说明：HTTP 4xx 的在 response.data 里，200 但 success=false 的直接在错误对象上。 */
function errorBody(error: unknown): Record<string, unknown> | null {
  const record = asRecord(error);
  return asRecord(asRecord(record?.response)?.data) ?? record;
}

export function reorderErrorCode(error: unknown): string | null {
  const body = errorBody(error);
  const code = body?.errorCode ?? body?.code;
  return typeof code === "string" && code in ERROR_KEYS ? code : null;
}

/** 屏幕上这份已经不对了（别人先动过、刚重算过、这家店关了库存）：报完错要重新取。 */
const CHANGED_ELSEWHERE: ReadonlySet<string> = new Set([
  "INVENTORY_NOT_ENABLED",
  "PRODUCT_NOT_FOUND",
  "REORDER_ORDER_NOT_FOUND",
  "REORDER_ORDER_CLOSED",
  "REORDER_OPPORTUNITY_NOT_FOUND",
]);

export function isChangedElsewhere(error: unknown): boolean {
  const code = reorderErrorCode(error);
  return code !== null && CHANGED_ELSEWHERE.has(code);
}

/** 这个账号做不了这件事（没登录、没权限）。后面同样的请求也一样，不用再一个个试。 */
export function isRefused(error: unknown): boolean {
  const status = asRecord(asRecord(error)?.response)?.status;
  return status === 401 || status === 403;
}

/** 网络、登录失效这类通用错误交给公用的说法；购物车接口的失败没有错误码，也走这里。 */
export function reorderErrorMessage(error: unknown, t: Tr, language: string): string {
  const code = reorderErrorCode(error);
  if (!code) return resolveLocalizedErrorMessage(error, { t, language, fallbackKey: "storeReorder:errors.unknown" });
  const message = errorBody(error)?.message;
  return language.toLowerCase().startsWith("zh") && typeof message === "string" && message.trim()
    ? message.trim()
    : t(`storeReorder:${ERROR_KEYS[code]}`);
}
