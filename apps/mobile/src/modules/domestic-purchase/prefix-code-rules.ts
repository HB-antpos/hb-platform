// 前缀管理的纯逻辑：校验、请求体整理、列表合并与显示文本。
// 与 Web 的 apps/web/src/pages/DomesticPurchase/ProductPrefixCodeManagement/prefixCodeRules.ts、prefixListLogic.ts 同口径，
// 「国内采购 → 前缀」页签和创建向导里的「管理前缀」共用这一份，避免两处各写一套校验。
import type { ProductPrefixCodeItem, SavePrefixCodePayload } from "./types";

/** 前缀长度上限，与后端 CreateProductPrefixCodeDto / UpdateProductPrefixCodeDto 的 StringLength(10) 一致。 */
export const PREFIX_CODE_MAX_LENGTH = 10;
/** 说明长度上限，与后端 StringLength(200) 一致。 */
export const PREFIX_DESCRIPTION_MAX_LENGTH = 200;
/** 排序号上限：后端是 int。 */
export const PREFIX_SORT_ORDER_MAX = 2147483647;
// 与后端 RegularExpression(@"^[A-Za-z0-9]+$") 一致：只允许字母和数字。
const PREFIX_CODE_PATTERN = /^[A-Za-z0-9]+$/;

export type PrefixCodeRuleError = "required" | "pattern" | "tooLong";

/** 保存前统一整理前缀：去首尾空白并转大写，避免大小写不同的同名前缀并存。 */
export function normalizePrefixCode(value: unknown): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

/** 先整理再校验，所以首尾空白和小写都是可接受的输入。通过时返回 null。 */
export function validatePrefixCode(value: unknown): PrefixCodeRuleError | null {
  const normalized = normalizePrefixCode(value);
  if (!normalized) return "required";
  if (!PREFIX_CODE_PATTERN.test(normalized)) return "pattern";
  if (normalized.length > PREFIX_CODE_MAX_LENGTH) return "tooLong";
  return null;
}

/** 说明按去首尾空白后的长度判断是否超长。 */
export function isPrefixDescriptionTooLong(value: string | undefined | null): boolean {
  return (value ?? "").trim().length > PREFIX_DESCRIPTION_MAX_LENGTH;
}

/** 排序号只接受不小于 0 的整数；空值或非法值一律视为「未填」，交给后端按空值处理，不悄悄补成 0。 */
export function normalizeSortOrder(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const integer = Math.trunc(value);
  if (integer < 0) return undefined;
  return Math.min(integer, PREFIX_SORT_ORDER_MAX);
}

/** 手机上排序号是文本框：只保留数字（数字键盘也可能粘贴进其他字符）。 */
export function sanitizeSortOrderInput(text: string): string {
  return text.replace(/\D/g, "").slice(0, 10);
}

export function parseSortOrderInput(text: string): number | undefined {
  const digits = sanitizeSortOrderInput(text);
  return digits ? normalizeSortOrder(Number(digits)) : undefined;
}

export interface PrefixCodeFormValues {
  supplierCode?: string;
  prefixName: string;
  prefixDescription: string;
  /** 文本框原文；空串表示未填。 */
  sortOrder: string;
  isActive: boolean;
}

/** 新增时的默认值与 Web 一致：启用、排序 0。 */
export function emptyPrefixForm(supplierCode?: string): PrefixCodeFormValues {
  return { supplierCode, prefixName: "", prefixDescription: "", sortOrder: "0", isActive: true };
}

export function prefixFormFromRecord(record: ProductPrefixCodeItem): PrefixCodeFormValues {
  return {
    supplierCode: record.supplierCode,
    prefixName: record.prefixName,
    prefixDescription: record.prefixDescription ?? "",
    sortOrder: record.sortOrder == null ? "" : String(record.sortOrder),
    isActive: record.isActive,
  };
}

/**
 * 表单 → 请求体：前缀转大写；说明去首尾空白，清空后传 undefined（后端即清除说明）；
 * 编辑时不带 supplierCode（后端 Update 不改供应商）。
 */
export function buildPrefixPayload(values: PrefixCodeFormValues, supplierCode?: string): SavePrefixCodePayload {
  return {
    ...(supplierCode ? { supplierCode } : {}),
    prefixName: normalizePrefixCode(values.prefixName),
    prefixDescription: values.prefixDescription.trim() || undefined,
    isActive: values.isActive,
    sortOrder: parseSortOrderInput(values.sortOrder),
  };
}

/**
 * 列表里直接切换启用状态用的请求体：新接口没有单独的状态接口，只能 PUT 全量更新。
 * 必须原样带回前缀、说明和排序，只改 isActive；排序为空时保持为空，不能顺手写成 0。
 */
export function buildStatusTogglePayload(
  record: Pick<ProductPrefixCodeItem, "prefixName" | "prefixDescription" | "sortOrder">,
  nextActive: boolean,
): SavePrefixCodePayload {
  return {
    prefixName: record.prefixName,
    prefixDescription: record.prefixDescription ?? undefined,
    isActive: nextActive,
    sortOrder: record.sortOrder ?? undefined,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

/**
 * 后端业务错误码（如 PREFIX_NAME_EXISTS / PREFIX_IN_USE）。
 * 409 时码在 response.data.errorCode；200 + success:false 时由 unwrapApiEnvelope 挂在 error.code 上。
 * axios 自己的 code（ERR_BAD_REQUEST 等）不是业务码，要排除。
 */
export function getPrefixApiErrorCode(error: unknown): string | undefined {
  const source = asRecord(error);
  const payload = asRecord(asRecord(source?.response)?.data);
  const fromPayload = payload?.errorCode ?? payload?.ErrorCode;
  if (typeof fromPayload === "string" && fromPayload.trim()) return fromPayload.trim();
  const code = source?.code;
  return typeof code === "string" && /^PREFIX_/.test(code) ? code : undefined;
}

// ---- 列表 ----

/** 状态分段：全部 / 启用 / 停用。 */
export type PrefixStatusFilter = "all" | "active" | "inactive";

export function statusFilterToIsActive(value: PrefixStatusFilter): boolean | undefined {
  return value === "all" ? undefined : value === "active";
}

export interface PrefixListQuery {
  page: number;
  pageSize: number;
  search?: string;
  supplierCode?: string;
  isActive?: boolean;
}

/** 是否有筛选条件生效（分页不算），用来区分「还没有前缀」和「没有符合条件的前缀」。 */
export function hasActivePrefixFilters(query: Pick<PrefixListQuery, "search" | "supplierCode" | "isActive">): boolean {
  return Boolean(query.search) || Boolean(query.supplierCode) || query.isActive !== undefined;
}

/**
 * 「加载更多」把下一页接到已有列表后面：按主键去重，
 * 翻页期间别处新增 / 删除导致的行位移不会让同一前缀出现两次。
 */
export function appendPrefixPage<T extends { prefixCode: string }>(current: readonly T[], next: readonly T[]): T[] {
  const seen = new Set(current.map((item) => item.prefixCode));
  return [...current, ...next.filter((item) => !seen.has(item.prefixCode))];
}

/** 乐观更新一行的启用状态，其他行保持引用不变。 */
export function patchPrefixActive<T extends { prefixCode: string; isActive: boolean }>(items: readonly T[], prefixCode: string, isActive: boolean): T[] {
  return items.map((item) => item.prefixCode === prefixCode ? { ...item, isActive } : item);
}

/**
 * 更新时间文本：后端返回不带时区的本地时间文本，只做文本整理，不做时区换算（与 Web 一致）。
 * 当年显示 `MM-DD HH:mm`，跨年显示完整日期。
 */
export function formatPrefixTimestamp(value?: string | null, currentYear: number = new Date().getFullYear()): string {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return value || "--";
  const [, year, month, day, hour, minute] = match;
  return Number(year) === currentYear ? `${month}-${day} ${hour}:${minute}` : `${year}-${month}-${day} ${hour}:${minute}`;
}

/** 关联商品的国内价。 */
export function formatPrefixProductPrice(value?: number | null): string {
  return typeof value === "number" && Number.isFinite(value) ? `¥ ${value.toFixed(2)}` : "--";
}
