import assert from "node:assert/strict";
import { normalizeCasePieces } from "./normalize-case-pieces";
import { createQuantityPadState, looksLikeCaseCode, pressQuantityPadKey, quantityPadValue, type QuantityPadKey } from "./quantity-pad";

const type = (initial: number | null, keys: string) =>
  [...keys].reduce(
    (state, key) => pressQuantityPadKey(state, key === "C" ? "clear" : key === "<" ? "backspace" : (key as QuantityPadKey)),
    createQuantityPadState(initial),
  );

// 预填的数按第一个数字就整个换掉，之后接着往后加。
assert.deepEqual(type(1, ""), { text: "1", pristine: true });
assert.equal(quantityPadValue(type(1, "24")), 24, "默认 1 件时按 2、4 是 24，不是 124");
// 退格：预填的整个清掉，自己输的逐位删。
assert.equal(type(12, "<").text, "");
assert.equal(type(1, "245<").text, "24");
assert.equal(type(1, "24C").text, "");
// 空、0 都不算数，确认按钮据此禁用。
assert.equal(quantityPadValue(createQuantityPadState(null)), null, "箱码没有预填件数");
assert.equal(quantityPadValue(createQuantityPadState(0)), null);
assert.equal(quantityPadValue(type(null, "00")), null);
assert.equal(quantityPadValue(type(null, "05")), 5);
assert.equal(type(null, "10000000").text, "100000", "最多 6 位");

assert.equal(looksLikeCaseCode(" 19333527854091 "), true);
assert.equal(looksLikeCaseCode("19333527854092"), false, "校验位不对");
assert.equal(looksLikeCaseCode("9333527854094"), false, "单件条码");
assert.equal(looksLikeCaseCode("BX2612230004"), false);

assert.equal(normalizeCasePieces({ success: true, data: { caseCode: "1", piecesPerCase: 24 } }), 24);
assert.equal(normalizeCasePieces({ caseCode: "1", piecesPerCase: 24 }), 24);
for (const payload of [null, undefined, {}, "", { data: null }, { data: { piecesPerCase: null } }, { piecesPerCase: 0 }, { piecesPerCase: 1.5 }]) {
  assert.equal(normalizeCasePieces(payload), null);
}

console.log("quantity-pad.test.ts: ok");
