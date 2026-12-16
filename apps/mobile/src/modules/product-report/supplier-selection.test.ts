import assert from "node:assert/strict";
import type { SupplierReportRow } from "./api";
import {
  EMPTY_SUPPLIER_SELECTIONS,
  buildSupplierPickerOptions,
  filterSupplierPickerOptions,
  getMissingSupplierCodes,
  getVisibleSupplierRows,
  isSupplierSelected,
  toggleSupplierSelection,
  withSupplierSelection,
} from "./supplier-selection";

const row = (supplierCode: string, supplierName: string, revenue: number) =>
  ({ id: supplierCode, supplierCode, supplierName, revenue }) as SupplierReportRow;
// 已按金额降序排好，等同主页面传进来的排行。
const rows = [row("S03", "Cobalt Toys", 300), row("S01", "Aster Gifts", 200), row("S02", "", 100), row("S10", "Birch Homewares", 50)];
const names = new Map([["S99", "Zinnia Trading"]]);
const getName = (code: string) => names.get(code) ?? code;

// —— 两个页签各记各的 ——
const australia = withSupplierSelection(EMPTY_SUPPLIER_SELECTIONS, "australia", ["S03", "S01"]);
assert.deepEqual(australia.australia, ["S01", "S03"], "代码统一排序，勾选先后不影响查询缓存");
assert.deepEqual(australia.china, [], "改澳洲页签不影响中国页签");
const both = withSupplierSelection(australia, "china", ["CN1"]);
assert.deepEqual([both.australia, both.china], [["S01", "S03"], ["CN1"]], "切到中国页签再选，澳洲的选择仍在");
assert.deepEqual(EMPTY_SUPPLIER_SELECTIONS, { australia: [], china: [] }, "写入返回新对象，不改原值");

// —— 点选 ——
assert.deepEqual(toggleSupplierSelection(["S01"], "S03"), ["S01", "S03"]);
assert.deepEqual(toggleSupplierSelection(["S01", "S03"], " s01 "), ["S03"], "再点一次取消，忽略大小写与空白");
assert.equal(isSupplierSelected([], "S01"), false, "全部供应商不等于选中某一家");

// —— 供应商表 ——
assert.deepEqual(getVisibleSupplierRows(rows, []).map(({ row: item, rank }) => [item.supplierCode, rank]),
  [["S03", 1], ["S01", 2], ["S02", 3], ["S10", 4]], "未选时显示全部");
assert.deepEqual(getVisibleSupplierRows(rows, ["S10", "S01"]).map(({ row: item, rank }) => [item.supplierCode, rank]),
  [["S01", 2], ["S10", 4]], "只留所选供应商，名次仍是全部供应商里的名次");
assert.deepEqual(getVisibleSupplierRows(rows, ["S99"]), [], "所选供应商本期无销售时没有行");
assert.deepEqual(getMissingSupplierCodes(rows, ["S01", "S99"]), ["S99"]);
assert.deepEqual(getMissingSupplierCodes(rows, []), []);

// —— 选择弹层 ——
assert.deepEqual(
  buildSupplierPickerOptions(rows, [], getName, "zh").map((option) => option.name),
  ["Aster Gifts", "Birch Homewares", "Cobalt Toys", "S02"],
  "按名字排序，名称为空时退回代码",
);
const options = buildSupplierPickerOptions(rows, ["S99", "S03"], getName, "en");
assert.deepEqual(
  options.map((option) => [option.code, option.name, option.revenue]),
  [["S03", "Cobalt Toys", 300], ["S99", "Zinnia Trading", null], ["S01", "Aster Gifts", 200], ["S10", "Birch Homewares", 50], ["S02", "S02", 100]],
  "已选的排最前；本期无销售的已选供应商也要列出，否则无法在弹层里取消",
);
assert.deepEqual(buildSupplierPickerOptions([row("  ", "No code", 1)], [], getName), [], "没有代码的行不能作为筛选条件");
assert.deepEqual(filterSupplierPickerOptions(options, "  toys ").map((option) => option.code), ["S03"], "按名称搜索，忽略大小写与首尾空白");
assert.deepEqual(filterSupplierPickerOptions(options, "s1").map((option) => option.code), ["S10"], "按代码搜索");
assert.deepEqual(filterSupplierPickerOptions(options, "nothing"), []);
assert.equal(filterSupplierPickerOptions(options, " "), options, "空关键字返回全部");

console.log("supplier-selection.test.ts: ok");
