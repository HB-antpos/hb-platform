import { sortSuppliersByName } from "@/shared/utils/name-sort";
import { DEFAULT_INVOICE_DATE_RANGE_DAYS, getDefaultInvoiceDateFilters } from "./date-range";
import {
  DEFAULT_INVOICE_DATE_FIELD,
  type InvoiceGridFilters,
  type InvoiceGridSort,
  type LocalSupplierInvoice,
  type LocalSupplierOption,
} from "./types";

/** 列表页的展示规则：日期分组、日期预设、待办页签、供应商搜索与字母索引。全部是纯函数，便于单测。 */

function pad2(value: number) {
  return value.toString().padStart(2, "0");
}

function formatLocalDate(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 创建时间是 UTC 时刻，按设备本地时区取日期；无法解析返回空串。 */
export function getCreatedLocalDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : formatLocalDate(date);
}

/** 订单日期是业务日期，直接取前 10 位，不能过时区换算，否则会差一天。 */
export function getOrderDate(value?: string | null) {
  return /^\d{4}-\d{2}-\d{2}/.exec(value ?? "")?.[0] ?? "";
}

export type InvoiceDateGroupKind = "today" | "yesterday" | "month" | "none";

export interface InvoiceDateGroup {
  key: string;
  kind: InvoiceDateGroupKind;
  /** today / yesterday 为 YYYY-MM-DD，month 为 YYYY-MM，none 为空串。 */
  date: string;
  data: LocalSupplierInvoice[];
}

/**
 * 按当前排序用的日期分组：今天、昨天单独一组，更早（以及未来）的按月。
 * 只合并相邻的行，绝不改变后端给的顺序；按单号 / 分店 / 供应商排序时日期是乱的，不分组。
 */
export function groupInvoicesByDate(
  items: readonly LocalSupplierInvoice[],
  sortColId: InvoiceGridSort["colId"],
  now: Date = new Date(),
): InvoiceDateGroup[] {
  if (!items.length) return [];
  if (sortColId !== "CreatedAt" && sortColId !== "OrderDate") {
    return [{ key: "none", kind: "none", date: "", data: [...items] }];
  }
  const today = formatLocalDate(now);
  const yesterday = formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const groups: InvoiceDateGroup[] = [];
  for (const invoice of items) {
    const date = sortColId === "OrderDate" ? getOrderDate(invoice.orderDate) : getCreatedLocalDate(invoice.createdAt);
    const kind: InvoiceDateGroupKind = !date ? "none" : date === today ? "today" : date === yesterday ? "yesterday" : "month";
    const groupDate = kind === "month" ? date.slice(0, 7) : date;
    const last = groups[groups.length - 1];
    if (last && last.kind === kind && last.date === groupDate) {
      last.data.push(invoice);
    } else {
      groups.push({ key: `${groups.length}-${kind}-${groupDate}`, kind, date: groupDate, data: [invoice] });
    }
  }
  return groups;
}

export type InvoiceDatePreset = 7 | 30 | 90 | "all" | "custom";
export const INVOICE_DATE_PRESETS: readonly Exclude<InvoiceDatePreset, "custom">[] = [7, 30, DEFAULT_INVOICE_DATE_RANGE_DAYS, "all"];

type DateRange = Pick<InvoiceGridFilters, "dateFrom" | "dateTo">;

export function getInvoiceDatePresetRange(preset: Exclude<InvoiceDatePreset, "custom">, now: Date = new Date()): DateRange {
  if (preset === "all") return {};
  return {
    dateFrom: formatLocalDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (preset - 1))),
    dateTo: formatLocalDate(now),
  };
}

export function detectInvoiceDatePreset(range: DateRange, now: Date = new Date()): InvoiceDatePreset {
  return INVOICE_DATE_PRESETS.find((preset) => {
    const expected = getInvoiceDatePresetRange(preset, now);
    return (range.dateFrom || undefined) === expected.dateFrom && (range.dateTo || undefined) === expected.dateTo;
  }) ?? "custom";
}

/** 日期是否仍是默认条件（创建日期、近 90 天）。 */
export function isDefaultInvoiceDate(filters: InvoiceGridFilters, now: Date = new Date()) {
  const defaults = getDefaultInvoiceDateFilters(now);
  return (filters.dateField ?? DEFAULT_INVOICE_DATE_FIELD) === defaults.dateField
    && filters.dateFrom === defaults.dateFrom
    && filters.dateTo === defaults.dateTo;
}

/** 有没有可以「清除」的条件；设备绑定的分店清不掉，不算。 */
export function hasActiveInvoiceFilters(filters: InvoiceGridFilters, deviceBoundStoreCode?: string | null, now: Date = new Date()) {
  return Boolean(
    (filters.storeCode && filters.storeCode !== deviceBoundStoreCode)
    || filters.supplierCode
    || filters.invoiceNo?.trim()
    || filters.productKeyword?.trim()
    || filters.inboundStatus !== undefined
    || filters.productChecked !== undefined
    || filters.hasUncreatedProducts
  ) || !isDefaultInvoiceDate(filters, now);
}

export type InvoiceTodoTab = "all" | "checkPending" | "uncreated";

export function getInvoiceTodoTab(filters: InvoiceGridFilters): InvoiceTodoTab {
  if (filters.hasUncreatedProducts) return "uncreated";
  return filters.productChecked === false ? "checkPending" : "all";
}

/** 三个页签互斥：切换时把另一个待办条件一并清掉，页签高亮才和实际查询一致。 */
export function getInvoiceTodoTabFilters(tab: InvoiceTodoTab): Pick<InvoiceGridFilters, "productChecked" | "hasUncreatedProducts"> {
  return {
    productChecked: tab === "checkPending" ? false : undefined,
    hasUncreatedProducts: tab === "uncreated" ? true : undefined,
  };
}

export type InvoiceSearchField = "invoiceNo" | "productKeyword";

/** 发票号与商品二选一：写入当前字段并清掉另一个，避免看不见的条件还在起作用。 */
export function getInvoiceSearchFilters(field: InvoiceSearchField, text: string): Pick<InvoiceGridFilters, InvoiceSearchField> {
  const value = text.trim() || undefined;
  return {
    invoiceNo: field === "invoiceNo" ? value : undefined,
    productKeyword: field === "productKeyword" ? value : undefined,
  };
}

/** 主数据里的名称常带连续空格（如 "Art Wrap ( IG  design )"），显示与搜索前统一合并。 */
export function getSupplierDisplayName(supplier: LocalSupplierOption) {
  return supplier.supplierName.replace(/\s+/g, " ").trim() || supplier.supplierCode;
}

/** 按名称或编码搜索，忽略大小写；名称开头匹配的排最前，其余保持原来的名字顺序。 */
export function searchSuppliers(suppliers: readonly LocalSupplierOption[], keyword: string): LocalSupplierOption[] {
  const needle = keyword.replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return [...suppliers];
  const leading: LocalSupplierOption[] = [];
  const others: LocalSupplierOption[] = [];
  for (const supplier of suppliers) {
    const name = getSupplierDisplayName(supplier).toLowerCase();
    if (name.startsWith(needle)) leading.push(supplier);
    else if (name.includes(needle) || supplier.supplierCode.toLowerCase().includes(needle)) others.push(supplier);
  }
  return [...leading, ...others];
}

export type SupplierListRow =
  | { type: "letter"; key: string; letter: string }
  | { type: "supplier"; key: string; supplier: LocalSupplierOption };

/** 带字母分组的供应商列表；数字、符号、中文开头的统一归到末尾的 #。 */
export function buildSupplierRows(suppliers: readonly LocalSupplierOption[], language?: string) {
  const buckets = new Map<string, LocalSupplierOption[]>();
  for (const supplier of sortSuppliersByName(suppliers, language)) {
    const first = getSupplierDisplayName(supplier).charAt(0).toUpperCase();
    const letter = /^[A-Z]$/.test(first) ? first : "#";
    buckets.set(letter, [...(buckets.get(letter) ?? []), supplier]);
  }
  const letters = [...buckets.keys()].sort((a, b) => (a === "#" ? 1 : b === "#" ? -1 : a < b ? -1 : 1));
  const rows = letters.flatMap<SupplierListRow>((letter) => [
    { type: "letter", key: `letter-${letter}`, letter },
    ...(buckets.get(letter) ?? []).map((supplier) => ({ type: "supplier" as const, key: supplier.supplierCode, supplier })),
  ]);
  return { letters, rows };
}

export const RECENT_SUPPLIER_LIMIT = 6;

export function addRecentSupplierCode(codes: readonly string[], supplierCode: string) {
  return [supplierCode, ...codes.filter((code) => code !== supplierCode)].slice(0, RECENT_SUPPLIER_LIMIT);
}
