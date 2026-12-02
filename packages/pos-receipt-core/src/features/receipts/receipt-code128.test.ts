import assert from "node:assert/strict";
import test from "node:test";

import {
  receiptCode128,
  receiptCode128ModuleWidth,
} from "./receipt-code128";

const guid = "10000000-0000-4000-8000-000000000042";

test("Code 128 自动在 B/C 集合间选择，载荷仍解码为完整 GUID", () => {
  const encoded = receiptCode128(guid);

  assert.equal(decodeEscPosCode128Payload(encoded.payload), guid);
  assert.ok(encoded.payload.includes("{C"));
  assert.ok(encoded.payload.includes("{B"));
  assert.ok(encoded.moduleCount + 20 <= 384);
  assert.equal(receiptCode128ModuleWidth(encoded, "58mm"), null);
  assert.equal(receiptCode128ModuleWidth(encoded, "80mm"), null);
});

test("回归：订单短码 C8A16203 的集合 C 数字对必须是数值字节（6203 → 62、03），不能发成 ASCII '6203'", () => {
  const encoded = receiptCode128("C8A16203");

  // 事故现场：把 "6203" 当 ASCII 发出，打印机按数值解读，条码实际编码成 C8A154504851。
  assert.equal(encoded.payload, "{BC8A1{C" + String.fromCharCode(62) + String.fromCharCode(3));
  assert.equal(decodeEscPosCode128Payload(encoded.payload), "C8A16203");
  assert.notEqual(decodeEscPosCode128Payload(encoded.payload), "C8A154504851");
});

test("纯数字码、全 0 码和数字夹字母的码按规范解码都还原原值，集合 C 字节都在 0–99", () => {
  for (const value of ["00000000", "12345678", "99999999", "0A123456", "1234ABCD", "AB123456", "A1B2C3D4"]) {
    const encoded = receiptCode128(value);
    assert.equal(decodeEscPosCode128Payload(encoded.payload), value, value);
  }
});

test("随机 8 位十六进制短码（含大量数字串）按规范解码全部还原原值", () => {
  let seed = 20261203;
  const next = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed;
  };
  for (let index = 0; index < 3000; index += 1) {
    const value = next().toString(16).padStart(8, "0").toUpperCase();
    assert.equal(decodeEscPosCode128Payload(receiptCode128(value).payload), value, value);
  }
});

test("完整 GUID 只有在标准双点模块及静区都装入纸宽时才允许输出", () => {
  const worstCase = receiptCode128("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  const shortValue = receiptCode128("ORDER-42");

  assert.ok((worstCase.moduleCount + 20) * 2 > 576);
  assert.equal(receiptCode128ModuleWidth(worstCase, "58mm"), null);
  assert.equal(receiptCode128ModuleWidth(worstCase, "80mm"), null);
  assert.equal(receiptCode128ModuleWidth(shortValue, "58mm"), 2);
  assert.equal(receiptCode128ModuleWidth(shortValue, "80mm"), 2);
});

function decodeEscPosCode128Payload(payload: string): string {
  let set: "B" | "C" | null = null;
  let output = "";
  for (let index = 0; index < payload.length;) {
    if (payload[index] === "{" && payload[index + 1] === "{") {
      output += "{";
      index += 2;
      continue;
    }
    if (payload[index] === "{" && (payload[index + 1] === "B" || payload[index + 1] === "C")) {
      set = payload[index + 1] as "B" | "C";
      index += 2;
      continue;
    }
    if (set === "C") {
      // ESC/POS Function B 规范：集合 C 里每个字节是 0–99 的数值 = 两位数字（不是 ASCII 数字）。
      const value = payload.charCodeAt(index);
      assert.ok(value >= 0 && value <= 99, `集合 C 字节必须是 0–99：${value}`);
      output += String(value).padStart(2, "0");
      index += 1;
      continue;
    }
    output += payload[index];
    index += 1;
  }
  return output;
}
