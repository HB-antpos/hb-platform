import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { readPackingError } from "./api-normalization";

const KNOWN_ERROR_CODES = new Set([
  "INVALID_REQUEST",
  "PACKING_NOT_ALLOWED",
  "OWNER_REQUIRED",
  "OWNER_NOT_ALLOWED",
  "CARTON_NOT_FOUND",
  "PALLET_NOT_FOUND",
  "CODE_NOT_FOUND",
  "CODE_AMBIGUOUS",
  "CASE_CODE_NEEDS_QUANTITY",
  "CARTON_NOT_PACKING",
  "CARTON_NOT_SEALED",
  "CARTON_EMPTY",
  "CARTON_ON_PALLET",
  "CARTON_ON_OTHER_PALLET",
  "CARTON_IN_TRANSIT",
  "DESTINATION_MISMATCH",
  "DESTINATION_INVALID",
  "PALLET_NOT_BUILDING",
  "PALLET_NOT_SEALED",
  "PALLET_EMPTY",
  "PALLET_NOT_EMPTY",
  "PALLET_IN_TRANSIT",
  "ORDER_NOT_FOUND",
  "LOCATION_NOT_FOUND",
  "LOCATION_NAME_TAKEN",
  "CARRIER_NOT_FOUND",
  "CARRIER_NAME_TAKEN",
  "QUANTITY_OUT_OF_RANGE",
  "NOT_SHIPPABLE",
  "NOT_IN_TRANSIT",
  "NOT_FOR_YOU",
  "COUNT_MISMATCH",
  "BATCH_NOT_FOUND",
  "CARTON_NOT_BLANK",
]);

/**
 * 分店库存带来的错误码（套装分子项、撤销发出 / 撤销签收、发出前要先入库），只有启用了库存的分店才会遇到。
 * 服务端的中文说明里带着具体的订单号、件数或原因，中文界面直接显示它；英文界面显示这里对应的固定文案。
 */
const DETAILED_ERROR_CODES = new Set([
  "SET_CHILDREN_EXCEED",
  "UNDO_NOT_AVAILABLE",
  "NOT_RECEIVED",
  "CHANGED_AFTER_RECEIVE",
  "PALLET_PARTLY_RECEIVED",
  "ORDER_RECEIVED_IN_STOCK",
  "ORDER_NOT_RECEIVED_IN_STOCK",
  // 撤销签收时箱在一个不是「签收后原样」的托盘上（签收后放上了本店的托盘，或整托签收后重新开过托）：要先把箱移出托盘。
  "CARTON_ON_CHANGED_PALLET",
]);

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 业务错误码优先映射本地文案（中英一致），其余交给通用错误本地化。 */
export function packingErrorMessage(error: unknown, t: Translate, language: string) {
  const { code, blankLimit } = readPackingError(error);
  if (code === "BLANK_LIMIT_EXCEEDED") {
    // 带着已有张数 / 上限时说清楚还能建几张；没带就用不含数字的通用说法。
    return blankLimit
      ? t("errors.BLANK_LIMIT_EXCEEDED", { existing: blankLimit.existing, limit: blankLimit.limit, remaining: Math.max(0, blankLimit.limit - blankLimit.existing) })
      : t("errors.BLANK_LIMIT_EXCEEDED_PLAIN");
  }
  if (code && KNOWN_ERROR_CODES.has(code)) {
    return t(`errors.${code}`);
  }
  // 其余错误码和原来一样走通用本地化；只有上面那几个新错误码把兜底文案换成各自的那一句。
  const fallbackKey = code && DETAILED_ERROR_CODES.has(code) ? `errors.${code}` : "errors.generic";
  return resolveLocalizedErrorMessage(error, { t, language, fallbackKey });
}

/**
 * 撤销发出 / 撤销签收失败时的提示。有三个错误码和别的操作共用、原来的文案说的是别的事
 * （「不在路上，不能签收」「请先把箱移出托盘」「没有这项打包操作的权限」），撤销时换成说撤销的那一句；其余和平时一样。
 */
export function undoErrorMessage(error: unknown, t: Translate, language: string) {
  const { code, status, message } = readPackingError(error);
  const key =
    code === "NOT_IN_TRANSIT"
      ? "undo.errors.notInTransit"
      : code === "CARTON_ON_PALLET"
        ? "undo.errors.cartonOnPallet"
        : code === "PACKING_NOT_ALLOWED" || status === 403
          ? "undo.errors.denied"
          : null;
  if (!key) return packingErrorMessage(error, t, language);
  // 服务端的中文说明写明了是撤销发出还是撤销签收，中文界面直接用；没带业务错误码的 403 只有英文技术信息，用固定文案。
  return code && message && language.toLowerCase().startsWith("zh") ? message : t(key);
}

/**
 * 按子项装套装、按子项改件数失败时的提示。界面上的子项过期了（子项被停用、这个地点不再记子项）时，
 * 服务端用的是通用的 INVALID_REQUEST，平时的文案「请求内容不完整」说的不是这回事：
 * 这里中文直接用服务端那一句（写明了要刷新还是按整套装），英文用一句固定文案；其余错误码和平时一样。
 */
export function setChildErrorMessage(error: unknown, t: Translate, language: string) {
  const { code, message } = readPackingError(error);
  if (code !== "INVALID_REQUEST") return packingErrorMessage(error, t, language);
  return message && language.toLowerCase().startsWith("zh") ? message : t("setChild.stale");
}

/** 打印失败的提示：打印模块抛的是英文技术信息，这里只取一句给用户，主文案由调用方决定。 */
export function printErrorDetail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.trim().slice(0, 120);
}
