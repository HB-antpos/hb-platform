import type { SupplierReportKind, SupplierReportRow } from "@/modules/product-report/api";
import { isSameStoreSelection, isStoreSelected, toggleStoreSelection } from "@/modules/reports/store-selection";
import { sortByName } from "@/shared/utils/name-sort";

/**
 * 商品报告供应商多选的选择集工具。约定与分店多选完全一致：空数组代表「全部供应商」，
 * 代码比较忽略大小写与首尾空白，所以直接复用分店选择集的实现，不另写一套规则。
 */
export const isSupplierSelected = isStoreSelected;
export const isSameSupplierSelection = isSameStoreSelection;
export const toggleSupplierSelection = toggleStoreSelection;

/** 澳洲与中国两个页签各记各的：两边的供应商代码互不通用，切换页签时不能互相带过去。 */
export type SupplierSelections = Readonly<Record<SupplierReportKind, readonly string[]>>;

export const EMPTY_SUPPLIER_SELECTIONS: SupplierSelections = Object.freeze({
  australia: Object.freeze([]) as readonly string[],
  china: Object.freeze([]) as readonly string[],
});

/** 写回某个页签的选择；代码统一排序，同一组供应商无论勾选先后都命中同一份查询缓存。 */
export function withSupplierSelection(
  selections: SupplierSelections,
  kind: SupplierReportKind,
  supplierCodes: readonly string[],
): SupplierSelections {
  return { ...selections, [kind]: [...supplierCodes].sort() };
}

export interface RankedSupplierRow {
  row: SupplierReportRow;
  /** 在全部供应商里的名次（从 1 开始），筛选后保持不变。 */
  rank: number;
}

/**
 * 供应商表要显示的行：未选时是全部；选了供应商只留所选的几行。
 * 名次先按全部供应商排好再筛，筛到一家也能看出它原本排第几。
 */
export function getVisibleSupplierRows(
  sortedRows: readonly SupplierReportRow[],
  selection: readonly string[],
): RankedSupplierRow[] {
  const ranked = sortedRows.map((row, index) => ({ row, rank: index + 1 }));
  return selection.length === 0
    ? ranked
    : ranked.filter(({ row }) => isSupplierSelected(selection, row.supplierCode));
}

/** 已选但在当前日期、分店范围内没有销售的供应商。 */
export function getMissingSupplierCodes(
  rows: readonly Pick<SupplierReportRow, "supplierCode">[],
  selection: readonly string[],
): string[] {
  return selection.filter((code) => !isSupplierSelected(rows.map((row) => row.supplierCode), code));
}

export interface SupplierPickerOption {
  code: string;
  /** 名称为空时退回代码。 */
  name: string;
  /** 当前范围内的销售额；null 表示已选但本期无销售。 */
  revenue: number | null;
}

/**
 * 选择弹层的选项：已选的排在最前（含本期无销售的，否则用户没法在弹层里取消它），其余在后；
 * 两段都按名字排序，与其他「选一个」的列表一致。
 */
export function buildSupplierPickerOptions(
  rows: readonly Pick<SupplierReportRow, "supplierCode" | "supplierName" | "revenue">[],
  selection: readonly string[],
  getSupplierName: (code: string) => string,
  language?: string,
): SupplierPickerOption[] {
  // 没有代码的行无法作为筛选条件，不列出。
  const options = rows.filter((row) => row.supplierCode.trim()).map<SupplierPickerOption>((row) => ({
    code: row.supplierCode,
    name: row.supplierName.trim() || row.supplierCode,
    revenue: row.revenue,
  }));
  const missing = getMissingSupplierCodes(rows, selection).map<SupplierPickerOption>((code) => ({
    code,
    name: getSupplierName(code),
    revenue: null,
  }));
  const isSelected = (option: SupplierPickerOption) => isSupplierSelected(selection, option.code);
  const byName = (items: readonly SupplierPickerOption[]) => sortByName(items, (item) => item, language);
  return [
    ...byName([...options.filter(isSelected), ...missing]),
    ...byName(options.filter((option) => !isSelected(option))),
  ];
}

/** 按名称或代码搜索，忽略大小写与首尾空白。 */
export function filterSupplierPickerOptions(
  options: readonly SupplierPickerOption[],
  keyword: string,
): readonly SupplierPickerOption[] {
  const needle = keyword.trim().toLocaleLowerCase();
  if (!needle) return options;
  return options.filter((option) =>
    option.name.toLocaleLowerCase().includes(needle) || option.code.toLocaleLowerCase().includes(needle));
}
