import assert from "node:assert/strict";
import { findItemNumberMatch, hasItemNumberKeyword, matchesItemNumber, resolveScannedItemNumber } from "./item-number-filter";

const highlighted = (itemNumber: string, keyword: string) => {
  const match = findItemNumberMatch(itemNumber, keyword);
  return match ? itemNumber.slice(match.start, match.end) : null;
};

// 包含匹配：开头、中间、结尾都算，不只是前缀
assert.equal(highlighted("HB138-066", "HB138"), "HB138");
assert.equal(highlighted("HB138-066", "138"), "138");
assert.equal(highlighted("HB213-138", "138"), "138");
assert.equal(highlighted("HB138-066", "067"), null);

// 忽略大小写、空格、横杠；高亮落在货号原文上，跨过横杠时把横杠一起标出来
assert.equal(highlighted("HB138-066", "hb138066"), "HB138-066");
assert.equal(highlighted("HB138-066", "138 06"), "138-06");
assert.equal(highlighted("HB138066", "138-066"), "138066");
for (const dash of ["‐", "–", "—", "−", "－"]) {
  assert.equal(highlighted("HB138-066", `138${dash}066`), "138-066", `横杠写成 ${dash} 也应匹配`);
}

// 只输空格或横杠当作没输：不筛选，也不高亮
for (const keyword of ["", "  ", "-", " — "]) {
  assert.equal(hasItemNumberKeyword(keyword), false);
  assert.equal(matchesItemNumber({ hbProductNo: "HB138-066" }, keyword), true);
  assert.equal(matchesItemNumber({ hbProductNo: null }, keyword), true);
  assert.equal(findItemNumberMatch("HB138-066", keyword), null);
}

// 输了关键字后，没有货号的商品不显示
assert.equal(matchesItemNumber({ hbProductNo: null }, "138"), false);
assert.equal(matchesItemNumber({ hbProductNo: "HB138-066" }, "138"), true);

// 扫码：条码 → 货号
const items = [
  { barcode: "9350138066005", hbProductNo: "HB138-066" },
  { barcode: "9350138066005", hbProductNo: "hb138-066" },
  { barcode: "012345678905", hbProductNo: "HB022-109" },
  { barcode: "9350000000001", hbProductNo: null },
  { barcode: "9350000000002", hbProductNo: "HB001-001" },
  { barcode: "9350000000002", hbProductNo: "HB001-002" },
  { barcode: null, hbProductNo: "HB999-001" },
];
// 同一商品分在两个货柜里仍是一个货号
assert.deepEqual(resolveScannedItemNumber(items, " 9350138066005 "), { kind: "found", itemNumber: "HB138-066" });
// 12 位 UPC 读成补 0 的 13 位，或者少读了前导 0，都能对上
assert.deepEqual(resolveScannedItemNumber(items, "0012345678905"), { kind: "found", itemNumber: "HB022-109" });
assert.deepEqual(resolveScannedItemNumber(items, "12345678905"), { kind: "found", itemNumber: "HB022-109" });
assert.deepEqual(resolveScannedItemNumber(items, "9350000000001"), { kind: "noItemNumber" });
assert.deepEqual(resolveScannedItemNumber(items, "9350000000002"), { kind: "multiple", itemNumbers: ["HB001-001", "HB001-002"] });
assert.deepEqual(resolveScannedItemNumber(items, "9999999999999"), { kind: "notFound" });
// 空条码不能对上「没有条码」的商品
assert.deepEqual(resolveScannedItemNumber(items, "  "), { kind: "notFound" });

console.log("container-new-products item number filter tests passed");
