import assert from "node:assert/strict";
import {
  addRecentSupplierCode,
  buildSupplierRows,
  detectInvoiceDatePreset,
  getInvoiceDatePresetRange,
  getInvoiceSearchFilters,
  getInvoiceTodoTab,
  getInvoiceTodoTabFilters,
  getOrderDate,
  groupInvoicesByDate,
  hasActiveInvoiceFilters,
  isDefaultInvoiceDate,
  searchSuppliers,
} from "./list-view";
import { getDefaultInvoiceDateFilters } from "./date-range";
import type { LocalSupplierInvoice } from "./types";

const now = new Date(2026, 11, 23, 15, 0);
const invoice = (id: string, created: Date, orderDate = "2026-12-01T00:00:00") =>
  ({ invoiceGuid: id, createdAt: created.toISOString(), orderDate }) as LocalSupplierInvoice;
const shape = (items: LocalSupplierInvoice[], col: Parameters<typeof groupInvoicesByDate>[1]) =>
  groupInvoicesByDate(items, col, now).map((group) => [group.kind, group.date, group.data.map((row) => row.invoiceGuid).join("")]);

// 今天、昨天单独成组，更早按月；创建时间按设备本地日期归组。
const rows = [
  invoice("a", new Date(2026, 11, 23, 0, 5), "2027-01-01T00:00:00"),
  invoice("b", new Date(2026, 11, 22, 23, 55)),
  invoice("c", new Date(2026, 11, 1, 9)),
  invoice("d", new Date(2026, 10, 30, 9)),
];
assert.deepEqual(shape(rows, "CreatedAt"), [
  ["today", "2026-12-23", "a"], ["yesterday", "2026-12-22", "b"], ["month", "2026-12", "c"], ["month", "2026-11", "d"],
]);
// 按订单日期排序用订单日期分组，未来的订单日期归到它自己的月份。
assert.deepEqual(shape(rows, "OrderDate"), [["month", "2027-01", "a"], ["month", "2026-12", "bcd"]]);
// 其他排序不分组，也不改变顺序。
assert.deepEqual(shape([rows[2], rows[0]], "SupplierName"), [["none", "", "ca"]]);
assert.deepEqual(shape([], "CreatedAt"), []);
// 月初的「昨天」要跨月。
assert.equal(groupInvoicesByDate([invoice("x", new Date(2026, 10, 30, 9))], "CreatedAt", new Date(2026, 11, 1, 9))[0].kind, "yesterday");
assert.equal(getOrderDate("2026-12-16T00:00:00"), "2026-12-16");
assert.equal(getOrderDate(""), "");

// 日期预设：能算出来，也能反过来认出来。
assert.deepEqual(getInvoiceDatePresetRange(7, now), { dateFrom: "2026-12-17", dateTo: "2026-12-23" });
for (const preset of [7, 30, 90, "all"] as const) {
  assert.equal(detectInvoiceDatePreset(getInvoiceDatePresetRange(preset, now), now), preset);
}
assert.equal(detectInvoiceDatePreset({ dateFrom: "2026-12-01" }, now), "custom");
const defaults = getDefaultInvoiceDateFilters(now);
assert.equal(detectInvoiceDatePreset(defaults, now), 90, "默认区间就是近 90 天");
assert.equal(isDefaultInvoiceDate(defaults, now), true);
assert.equal(isDefaultInvoiceDate({ ...defaults, dateField: "orderDate" }, now), false);

// 是否显示「清除筛选」：设备绑定的分店清不掉，不算筛选；「未入库」的值是 0，「待检测」的值是 false，都算。
assert.equal(hasActiveInvoiceFilters({ ...defaults, storeCode: "1004" }, "1004", now), false);
assert.equal(hasActiveInvoiceFilters({ ...defaults, storeCode: "1004" }, null, now), true);
assert.equal(hasActiveInvoiceFilters({ ...defaults, inboundStatus: 0 }, null, now), true);
assert.equal(hasActiveInvoiceFilters({ ...defaults, productChecked: false }, null, now), true);
assert.equal(hasActiveInvoiceFilters({}, null, now), true, "全部日期不是默认条件");

for (const tab of ["all", "checkPending", "uncreated"] as const) {
  assert.equal(getInvoiceTodoTab(getInvoiceTodoTabFilters(tab)), tab);
}
assert.equal(getInvoiceTodoTab({ productChecked: true }), "all");
assert.deepEqual(getInvoiceSearchFilters("invoiceNo", " 726 "), { invoiceNo: "726", productKeyword: undefined });
assert.deepEqual(getInvoiceSearchFilters("productKeyword", "  "), { invoiceNo: undefined, productKeyword: undefined });

const suppliers = [
  { supplierCode: "SP002", supplierName: "12" },
  { supplierCode: "245", supplierName: "Bartel Calender" },
  { supplierCode: "SP009", supplierName: "aura" },
  { supplierCode: "250", supplierName: "Art Wrap ( IG  design )" },
  { supplierCode: "SP2501030001", supplierName: "partymaker(Smiling Life)" },
];
const codes = (list: { supplierCode: string }[]) => list.map((row) => row.supplierCode);
assert.deepEqual(codes(searchSuppliers(suppliers, "ART")), ["250", "245", "SP2501030001"], "名称开头匹配的排最前");
assert.deepEqual(codes(searchSuppliers(suppliers, "250")), ["250", "SP2501030001"], "编码也能搜");
assert.deepEqual(codes(searchSuppliers(suppliers, "ig design")), ["250"], "主数据里的连续空格不影响搜索");
const built = buildSupplierRows(suppliers, "zh");
assert.deepEqual(built.letters, ["A", "B", "P", "#"], "大小写归同一字母，数字开头归到末尾");
assert.deepEqual(built.rows.map((row) => row.key), ["letter-A", "250", "SP009", "letter-B", "245", "letter-P", "SP2501030001", "letter-#", "SP002"]);

assert.deepEqual(addRecentSupplierCode(["a", "b", "c"], "b"), ["b", "a", "c"]);
assert.equal(addRecentSupplierCode(["1", "2", "3", "4", "5", "6"], "7").length, 6);
console.log("list-view.test.ts: ok");
