import assert from "node:assert/strict";
import test from "node:test";

import type { DailyCloseArchive } from "@hb/pos-domain/core/contracts/daily-close";

import {
  buildDailyCloseCashSlip,
  buildDailyCloseReceipt,
  dailyCloseReceiptDisplayWidth,
  dailyCloseReceiptToEscPosBytes,
  dailyCloseShortCode,
  type DailyCloseReceiptDocument,
  type DailyCloseReceiptInput,
} from "./daily-close-receipt";
import { receiptCode128 } from "./receipt-code128";
import { receiptOrderShortCodeFromGuid } from "./receipt-document";

/** 固定 GUID：前 8 位 a3f29c01 → 日结短码 A3F29C01；末 8 位是 2f6b04c7（订单短码口径，不能用在日结上）。 */
const GUID = "a3f29c01-7b5e-4d62-9c1a-5e8d2f6b04c7";
const SHORT_CODE = "A3F29C01";

function archive(overrides: Partial<DailyCloseArchive> = {}): DailyCloseArchive {
  const values = [10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50, 20, 10, 5] as const;
  const quantities = new Map<number, number>([[10_000, 1], [500, 1], [200, 1]]);
  return {
    businessDate: "2026-10-26",
    periodFromIso: "2026-10-25T13:00:00.000Z",
    periodToIso: "2026-10-26T13:00:00.000Z",
    storeCode: "S1",
    deviceCode: "IPAD-1",
    orderCount: 4,
    returnQuantity: "0",
    tenders: [
      { method: "cash", salesCents: 1_200, refundCents: 0, netCents: 1_200 },
      { method: "card", salesCents: 2_000, refundCents: 0, netCents: 2_000 },
      { method: "voucher", salesCents: 0, refundCents: 0, netCents: 0 },
    ],
    installmentPayments: [
      { method: "cash", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "card", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "voucher", salesCents: 0, refundCents: 0, netCents: 0 },
    ],
    installmentPaymentCount: 0,
    cashRoundingCents: 0,
    cashInCents: 0,
    cashOutCents: 0,
    expectedCashCents: 1_200,
    closeId: GUID,
    savedCashierId: "C1",
    savedCashierName: "Alice",
    savedAtIso: new Date(2026, 9, 26, 12, 0, 0).toISOString(),
    denominations: values.map((denominationCents) => {
      const quantity = quantities.get(denominationCents) ?? 0;
      return { denominationCents, quantity, subtotalCents: denominationCents * quantity };
    }),
    notesSubtotalCents: 10_500,
    coinsSubtotalCents: 200,
    countedCashCents: 10_700,
    varianceCents: 9_500,
    ...overrides,
  };
}

function input(overrides: Partial<DailyCloseReceiptInput> = {}): DailyCloseReceiptInput {
  return {
    archive: archive(),
    locale: "en",
    paper: "80mm",
    reprint: false,
    brandName: "Hot Bargain",
    storeName: "Sunnybank Plaza",
    ...overrides,
  };
}

const builders = [
  ["日结单", buildDailyCloseReceipt],
  ["现金单", buildDailyCloseCashSlip],
] as const;

function indexOfSequence(bytes: readonly number[], pattern: readonly number[], from = 0): number {
  for (let start = from; start + pattern.length <= bytes.length; start += 1) {
    if (pattern.every((value, offset) => bytes[start + offset] === value)) return start;
  }
  return -1;
}

const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

test("dailyCloseShortCode：标准 GUID 取去横杠后的前 8 位并转大写，不是订单短码的末 8 位", () => {
  assert.equal(dailyCloseShortCode(GUID), SHORT_CODE);
  assert.equal(dailyCloseShortCode(GUID.toUpperCase()), SHORT_CODE);
  assert.equal(dailyCloseShortCode(`  ${GUID}  `), SHORT_CODE);
  assert.equal(dailyCloseShortCode(GUID.replaceAll("-", "")), SHORT_CODE);
  assert.notEqual(dailyCloseShortCode(GUID), receiptOrderShortCodeFromGuid(GUID));
  assert.equal(receiptOrderShortCodeFromGuid(GUID), "2F6B04C7");
});

test("dailyCloseShortCode：非标准 GUID（历史迁入记录、测试夹具）返回 null，不凭空造码", () => {
  for (const value of [
    "close-1",
    "",
    "a3f29c01-7b5e-4d62-9c1a-5e8d2f6b04c", // 31 位
    "a3f29c01-7b5e-4d62-9c1a-5e8d2f6b04c78", // 33 位
    "g3f29c01-7b5e-4d62-9c1a-5e8d2f6b04c7", // 非十六进制
  ]) {
    assert.equal(dailyCloseShortCode(value), null, value);
  }
});

for (const [name, build] of builders) {
  test(`${name}：未开启 archiveBarcode 时 Archive 仍印完整 closeId、没有条码，字节里没有任何条码指令`, () => {
    const document = build(input());

    assert.equal(document.barcode, undefined);
    assert.ok(document.lines.join("\n").includes(`Archive: ${GUID.slice(0, 33)}`));
    const bytes = [...dailyCloseReceiptToEscPosBytes(document)];
    assert.equal(indexOfSequence(bytes, [0x1d, 0x6b]), -1, "不应出现 GS k");
    assert.equal(indexOfSequence(bytes, [0x1b, 0x61]), -1, "不应出现 ESC a 对齐指令");
    // 显式 false 与缺省完全一致。
    assert.deepEqual(build(input({ archiveBarcode: false })), document);
  });

  test(`${name}：开启 archiveBarcode 且 closeId 是 GUID 时，Archive 行改印 8 位短码，条码紧跟其后`, () => {
    const document = build(input({ archiveBarcode: true }));

    const archiveIndex = document.lines.findIndex((line) => line.startsWith("Archive: "));
    assert.equal(document.lines[archiveIndex], `Archive: ${SHORT_CODE}`);
    assert.deepEqual(document.barcode, { afterLineIndex: archiveIndex, code: SHORT_CODE });
    assert.equal(document.lines.join("\n").includes(GUID.slice(0, 20)), false, "完整 GUID 不再印出");
    assert.ok(document.lines.every((line) => dailyCloseReceiptDisplayWidth(line) <= document.width));
  });

  test(`${name}：开启 archiveBarcode 但 closeId 不是 GUID 时与未开启完全一致（不印条码）`, () => {
    const legacy = archive({ closeId: "close-1" });

    assert.deepEqual(
      build(input({ archive: legacy, archiveBarcode: true })),
      build(input({ archive: legacy })),
    );
    assert.equal(build(input({ archive: legacy, archiveBarcode: true })).barcode, undefined);
  });
}

test("ESC/POS：80mm 条码用 3 点宽、80 点高、关闭打印机 HRI，紧跟 Archive 行，下方自印可读码，再恢复左对齐", () => {
  const document = buildDailyCloseReceipt(input({ archiveBarcode: true }));
  const bytes = [...dailyCloseReceiptToEscPosBytes(document)];
  const payload = ascii(receiptCode128(SHORT_CODE).payload);

  const archiveLine = [...ascii(`Archive: ${SHORT_CODE}`), 0x0a];
  const archiveAt = indexOfSequence(bytes, archiveLine);
  assert.ok(archiveAt >= 0);
  const expectedBarcode = [
    0x1b, 0x61, 1,
    0x1d, 0x68, 80,
    0x1d, 0x77, 3,
    0x1d, 0x48, 0,
    0x1d, 0x6b, 73, payload.length, ...payload, 0x0a,
    0x1b, 0x61, 1, 0x1b, 0x45, 0, ...ascii(SHORT_CODE), 0x0a,
    0x1b, 0x61, 0,
  ];
  // 条码字节紧贴在 Archive 行（含换行）之后，一字节不差。
  assert.deepEqual(
    bytes.slice(archiveAt + archiveLine.length, archiveAt + archiveLine.length + expectedBarcode.length),
    expectedBarcode,
  );
  // 整张单只有这一条条码；仍以走纸 + 切纸结尾。
  assert.equal(indexOfSequence(bytes, [0x1d, 0x6b], indexOfSequence(bytes, [0x1d, 0x6b]) + 1), -1);
  assert.deepEqual(bytes.slice(-9), [0x1b, 0x45, 0x00, 0x1b, 0x64, 0x03, 0x1d, 0x56, 0x00]);
});

test("ESC/POS：去掉条码段后与不带条码的同一张单逐字节一致（条码不影响其它行）", () => {
  for (const [, build] of builders) {
    const withBarcode = build(input({ archiveBarcode: true }));
    const withoutBarcode: DailyCloseReceiptDocument = { ...withBarcode, barcode: undefined };
    const on = [...dailyCloseReceiptToEscPosBytes(withBarcode)];
    const off = [...dailyCloseReceiptToEscPosBytes(withoutBarcode)];

    const start = indexOfSequence(on, [0x1b, 0x61, 1, 0x1d, 0x68, 80]);
    const endMarker = [0x1b, 0x61, 0];
    const end = indexOfSequence(on, endMarker, start) + endMarker.length;
    assert.ok(start > 0 && end > start);
    assert.deepEqual([...on.slice(0, start), ...on.slice(end)], off);
  }
});

test("ESC/POS：58mm 放不下 3 点模块宽，退到 2 点宽，仍印条码", () => {
  const document = buildDailyCloseReceipt(input({ paper: "58mm", archiveBarcode: true }));
  const bytes = [...dailyCloseReceiptToEscPosBytes(document)];

  const widthAt = indexOfSequence(bytes, [0x1d, 0x77]);
  assert.equal(bytes[widthAt + 2], 2);
  assert.ok(indexOfSequence(bytes, [0x1d, 0x6b, 73]) > widthAt);
});

test("ESC/POS：纯数字短码（如 00000000）走 Code C 压缩，Archive 行与条码内容仍是同一个码", () => {
  const document = buildDailyCloseReceipt(
    input({ archive: archive({ closeId: "00000000-0000-4000-8000-000000000001" }), archiveBarcode: true }),
  );
  const bytes = [...dailyCloseReceiptToEscPosBytes(document)];
  const payload = ascii(receiptCode128("00000000").payload);

  assert.equal(document.barcode?.code, "00000000");
  // ESC/POS Function B 的载荷以集合选择符开头：纯数字走 Code C（{C），含字母的 A3F29C01 走 Code B（{B）。
  assert.equal(receiptCode128("00000000").payload.startsWith("{C"), true);
  assert.equal(receiptCode128(SHORT_CODE).payload.startsWith("{B"), true);
  assert.ok(indexOfSequence(bytes, [0x1d, 0x6b, 73, payload.length, ...payload]) > 0);
});

test("ESC/POS：条码字段非法时直接拒绝（下标越界、非 8 位大写十六进制）", () => {
  const document = buildDailyCloseReceipt(input({ archiveBarcode: true }));

  for (const barcode of [
    { afterLineIndex: document.lines.length, code: SHORT_CODE },
    { afterLineIndex: -1, code: SHORT_CODE },
    { afterLineIndex: 0, code: "a3f29c01" },
    { afterLineIndex: 0, code: "A3F29C0" },
    { afterLineIndex: 0, code: "A3F29C01\n" },
  ]) {
    assert.throws(
      () => dailyCloseReceiptToEscPosBytes({ ...document, barcode }),
      /barcode is invalid/,
    );
  }
});
