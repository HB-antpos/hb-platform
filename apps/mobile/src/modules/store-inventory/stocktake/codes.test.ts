// 在手机上认码：和后端 StockCodeFinder 同样的先后和结果，断网时录的才不会和联网时不一样。
import assert from "node:assert/strict";
import test from "node:test";
import { lookupKnownCode } from "./codes";
import { childOf, productOf } from "./test-data";

const MUG = productOf("P1", { itemNumber: "KI092310", barcode: "9336573142310", codes: ["9336573142310", "KI092310", "P1", "9336573142999"] });
const SET = productOf("P2", {
  itemNumber: "SET-9",
  barcode: "9300000000200",
  children: [
    childOf("s1", { itemNumber: "SET-9-R", codes: ["9300000000217", "SET-9-R"] }),
    childOf("s2", { itemNumber: "SET-9-B", codes: ["9300000000224", "SET-9-B"] }),
  ],
});
const PRODUCTS = [MUG, SET];

/** 认成什么：状态、商品、哪一格。 */
const brief = (code: string, products = PRODUCTS) => {
  const found = lookupKnownCode(products, code);
  return found && [found.status, found.product?.productCode ?? found.candidates.map((product) => product.productCode), found.setCodeId];
};

test("主条码、货号、商品编码、多码的副码都认成同一个商品，不分大小写和前后空格", () => {
  for (const code of ["9336573142310", "ki092310", "P1", "9336573142999", "  KI092310 "]) {
    assert.deepEqual(brief(code), ["found", "P1", ""], code);
  }
});

test("套装：扫主码要选子项，扫子项的码直接认到那一个，两个子项共用的码也要选", () => {
  assert.deepEqual(brief("9300000000200"), ["choose-child", "P2", undefined]);
  assert.deepEqual(brief("set-9"), ["choose-child", "P2", undefined]);
  assert.deepEqual(brief("9300000000224"), ["found", "P2", "s2"]);
  assert.deepEqual(brief("SET-9-R"), ["found", "P2", "s1"]);
  const shared = productOf("P3", { children: [childOf("a", { codes: ["777"] }), childOf("b", { codes: ["777"] })] });
  assert.deepEqual(brief("777", [shared]), ["choose-child", "P3", undefined]);
  // 子项的码同时也是主码的，按整套算，和后端一样。
  const main = productOf("P4", { barcode: "888", children: [childOf("a", { codes: ["888"] }), childOf("b", { codes: ["889"] })] });
  assert.deepEqual(brief("888", [main]), ["choose-child", "P4", undefined]);
});

test("一个码是几个商品的：列出来让人选；主码对上的优先，不再看副码", () => {
  const twin = productOf("P5", { barcode: "9336573142310" });
  assert.deepEqual(brief("9336573142310", [MUG, twin]), ["choose-product", ["P1", "P5"], undefined]);
  const other = productOf("P6", { codes: ["KI092310"] });
  assert.deepEqual(brief("KI092310", [other, MUG]), ["found", "P1", ""]);
});

test("相机把 EAN-13 的前导 0 去掉了也认得出；两种写法分属两个商品时，以扫到的为准", () => {
  const padded = productOf("P7", { barcode: "0012345678905" });
  assert.deepEqual(brief("012345678905", [padded]), ["found", "P7", ""]);
  const short = productOf("P8", { barcode: "012345678905" });
  assert.deepEqual(brief("012345678905", [padded, short]), ["found", "P8", ""]);
  assert.deepEqual(brief("0012345678905", [padded, short]), ["found", "P7", ""]);
});

test("整箱的码换算回单件的条码，写明扫到的是箱；只比条码，不比货号", () => {
  const boxed = productOf("P9", { barcode: "9333527854094", itemNumber: "B1" });
  const found = lookupKnownCode([boxed], "19333527854091");
  assert.deepEqual([found?.status, found?.product?.productCode, found?.isCaseCode], ["found", "P9", true]);
  assert.equal(brief("19333527854091", [productOf("P10", { barcode: "1", itemNumber: "9333527854094" })]), null);
});

test("手机上没有的商品、空的码：认不出，交给服务器", () => {
  assert.equal(brief("9999999999994"), null);
  assert.equal(brief("   "), null);
});
