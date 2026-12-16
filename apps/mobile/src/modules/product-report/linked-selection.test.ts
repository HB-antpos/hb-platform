import assert from "node:assert/strict";
import {
  FRESH_LINKED_SECTIONS,
  filterRowsByBranch,
  getCollapsedRowsWithSelection,
  getLinkedTransitionStaleness,
  getScopedRevenue,
  isSameLinkedCode,
  type ProductReportDisplayContext,
} from "./linked-selection";

const base: ProductReportDisplayContext = {
  scopeKey: JSON.stringify(["user-1", ["1001", "1002"]]),
  kind: "china",
  startDate: "2026-09-01",
  endDate: "2026-09-29",
  compareStartDate: "2025-09-01",
  compareEndDate: "2025-09-29",
  compareMode: "ByDate",
  branchCodes: [],
  supplierCodes: [],
  productSearch: "",
  productPage: 1,
  productPageSize: 100,
  productSort: "quantity:desc",
};
const next = (patch: Partial<ProductReportDisplayContext>) => ({ ...base, ...patch });

assert.deepEqual(
  getLinkedTransitionStaleness(base, next({ branchCodes: ["1001"] })),
  { branchTable: false, supplierTable: true, productTable: true },
  "选分店：分店表不变（只高亮），供应商表与明细重取",
);
assert.deepEqual(
  getLinkedTransitionStaleness(base, next({ supplierCodes: ["CN01"] })),
  { branchTable: true, supplierTable: false, productTable: true },
  "选供应商：分店表与明细重取，供应商表不重取（前端筛行）",
);
assert.deepEqual(
  getLinkedTransitionStaleness(next({ supplierCodes: ["CN01"] }), next({ supplierCodes: ["CN01", "CN02"] })),
  { branchTable: true, supplierTable: false, productTable: true },
  "多选时再加一家供应商，同样只重取分店表与明细",
);
assert.deepEqual(
  getLinkedTransitionStaleness(next({ supplierCodes: ["CN01", "cn02"] }), next({ supplierCodes: [" CN02 ", "CN01"] })),
  FRESH_LINKED_SECTIONS,
  "同一组供应商只差顺序、大小写或空白时视为同一选择",
);
assert.deepEqual(
  getLinkedTransitionStaleness(next({ kind: "australia" }), next({ kind: "australia", supplierCodes: ["S01"] })),
  { branchTable: false, supplierTable: false, productTable: true },
  "澳洲页签没有分店表，选供应商只影响明细",
);
assert.deepEqual(
  getLinkedTransitionStaleness(next({ branchCodes: ["1001"], supplierCodes: ["CN01"] }), next({ branchCodes: ["1001", "1002"], supplierCodes: ["CN01"] })),
  { branchTable: false, supplierTable: true, productTable: true },
  "已选供应商时增减分店：分店表数据不变",
);
assert.deepEqual(
  getLinkedTransitionStaleness(base, next({ productPage: 2 })),
  { branchTable: false, supplierTable: false, productTable: true },
  "明细翻页只影响明细，不反向影响分店表与供应商表",
);
assert.deepEqual(
  getLinkedTransitionStaleness(base, next({ productPageSize: 200 })),
  { branchTable: false, supplierTable: false, productTable: true },
  "明细切换每页条数同样只影响明细",
);
assert.deepEqual(
  getLinkedTransitionStaleness(base, next({ productSearch: "HB1", productSort: "amount:desc" })),
  { branchTable: false, supplierTable: false, productTable: true },
);
assert.deepEqual(
  getLinkedTransitionStaleness(next({ branchCodes: ["1001", "ab02"] }), next({ branchCodes: [" AB02 ", "1001"] })),
  FRESH_LINKED_SECTIONS,
  "同一组分店只差顺序、大小写或空白时视为同一选择",
);
assert.equal(getLinkedTransitionStaleness(base, next({ kind: "australia" })), null, "切页签不是同一份报告，走整页加载");
assert.equal(getLinkedTransitionStaleness(base, next({ endDate: "2026-09-28" })), null, "改日期不能沿用旧结果");
assert.equal(getLinkedTransitionStaleness(base, next({ compareMode: "ByWeek" })), null);
assert.equal(
  getLinkedTransitionStaleness(base, next({ scopeKey: JSON.stringify(["user-1", ["1001"]]) })),
  null,
  "授权分店变化代表权限边界变化，不能沿用旧结果",
);

assert.equal(isSameLinkedCode("abc", " ABC "), true);
assert.equal(isSameLinkedCode(null, undefined), true);
assert.equal(isSameLinkedCode("1001", null), false);

const branches = [
  { branchCode: "1001", branchName: "A", revenue: 100, compareRevenue: 80 },
  { branchCode: "1002", branchName: "B", revenue: 50, compareRevenue: 70 },
];
assert.deepEqual(filterRowsByBranch(branches, []), branches, "未选分店时返回全部");
assert.deepEqual(filterRowsByBranch(branches, ["1002"]).map((row) => row.branchName), ["B"]);
assert.deepEqual(filterRowsByBranch(branches, ["1002", "1001"]).map((row) => row.branchName), ["A", "B"], "多选保留原行顺序");
assert.deepEqual(filterRowsByBranch(branches, ["9999"]), [], "白名单外的分店切不出任何行");

const totalRevenue = { revenue: 160, compareRevenue: 150, branches };
assert.deepEqual(getScopedRevenue(totalRevenue, []), { revenue: 160, compareRevenue: 150 }, "未选分店沿用接口总额");
assert.deepEqual(getScopedRevenue(totalRevenue, ["1001"]), { revenue: 100, compareRevenue: 80 }, "选分店时从分店明细切片");
assert.deepEqual(getScopedRevenue(totalRevenue, ["1001", "1002"]), { revenue: 150, compareRevenue: 150 }, "多选时所选各店求和");
assert.deepEqual(getScopedRevenue(totalRevenue, ["9999"]), { revenue: 0, compareRevenue: 0 });
assert.deepEqual(getScopedRevenue(undefined, ["1001"]), { revenue: 0, compareRevenue: 0 });

const letters = ["a", "b", "c", "d", "e"];
assert.deepEqual(
  getCollapsedRowsWithSelection(letters, 3, (row) => row === "b"),
  { rows: ["a", "b", "c"], appendedSelected: false },
  "选中行在前几名内时不重复附加",
);
assert.deepEqual(
  getCollapsedRowsWithSelection(letters, 3, (row) => row === "e"),
  { rows: ["a", "b", "c", "e"], appendedSelected: true },
  "选中行不在前几名时附在折叠列表末尾",
);
assert.deepEqual(
  getCollapsedRowsWithSelection(letters, 3, (row) => row === "a" || row === "e" || row === "d"),
  { rows: ["a", "b", "c", "d", "e"], appendedSelected: true },
  "多选时前几名之外的已选行全部按原顺序附在末尾",
);
assert.deepEqual(
  getCollapsedRowsWithSelection(letters, 3, () => false),
  { rows: ["a", "b", "c"], appendedSelected: false },
);

console.log("linked-selection.test.ts: ok");
