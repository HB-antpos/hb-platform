import assert from "node:assert/strict";
import test from "node:test";

import {
  InstallmentReceiptReprintPreparationService,
  isInstallmentReceiptReprintEligible,
  type FrozenInstallmentReceiptSettings,
  type InstallmentReceiptSettingsSource,
} from "./installment-receipt-reprint-service";
import { receiptCode128 } from "@hb/pos-receipt-core/features/receipts/receipt-code128";
import type { FrozenReceiptReprintSettings } from "@hb/pos-receipt-core/features/receipts/receipt-reprint-service";

import type { InstallmentDetails, InstallmentsRemotePort } from "@/features/installments/installment-models";

const decoder = new TextDecoder();
const installmentGuid = "12345678-1234-1234-1234-abcdef47c164";

const settings: FrozenReceiptReprintSettings = {
  printerId: "printer-installment",
  paper: "80mm",
  locale: "en",
  store: {
    brandName: "Hot Bargain",
    storeName: "Brisbane",
    address: "1 Queen St",
    phone: "0712345678",
    abn: "12 345 678 901",
    returnPolicy: "",
  },
};

function payment(
  paymentGuid: string,
  amountCents: number,
  recordedAtIso: string,
  overrides: Partial<InstallmentDetails["payments"][number]> = {},
): InstallmentDetails["payments"][number] {
  return {
    paymentGuid,
    method: "card",
    amountCents,
    status: "Recorded",
    recordedAtIso,
    cashierId: "cashier-1",
    deviceCode: "POS-1",
    cardType: "VISA",
    maskedCardNumber: "****4321",
    ...overrides,
  };
}

function details(overrides: Partial<InstallmentDetails> = {}): InstallmentDetails {
  return {
    installmentGuid,
    installmentNumber: "INS-100",
    storeCode: "BNE",
    deviceCode: "POS-1",
    cashierId: "cashier-1",
    cashierName: "Alice",
    customerName: "Customer One",
    customerPhone: "0400000000",
    createdAtIso: "2026-08-01T01:00:00.000Z",
    updatedAtIso: "2026-08-02T01:00:00.000Z",
    totalCents: 10_000,
    minimumDownPaymentCents: 2_000,
    downPaymentCents: 4_000,
    paidCents: 10_000,
    balanceCents: 0,
    status: "PaidOff",
    lines: [{
      installmentLineGuid: "12345678-1234-1234-1234-000000000001",
      productCode: "P-1",
      referenceCode: null,
      displayName: "Spring water",
      lookupCode: "930000000001",
      quantity: "2",
      unitPriceCents: 5_000,
      discountCents: 0,
      actualAmountCents: 10_000,
      itemNumber: "SKU-1",
    }],
    payments: [
      payment("12345678-1234-1234-1234-000000000003", 6_000, "2026-08-02T02:00:00.000Z"),
      payment("12345678-1234-1234-1234-000000000002", 4_000, "2026-08-01T02:00:00.000Z"),
      payment("12345678-1234-1234-1234-000000000004", 999, "2026-08-03T02:00:00.000Z", {
        status: "Voided",
        maskedCardNumber: "****9999",
      }),
    ],
    pickupInfo: null,
    cancellationInfo: null,
    note: null,
    ...overrides,
  };
}

function createService(input: Readonly<{
  response?: InstallmentDetails | null;
  getDetails?: InstallmentsRemotePort["getDetails"];
  settingValue?: FrozenInstallmentReceiptSettings | null;
  trustedStoreCode?: string;
  trustedDeviceCode?: string;
  refundVouchers?: Readonly<{
    renderVouchers(installmentGuid: string, orderLabel: string): Promise<Readonly<{ printerId: string; receiptBytes: Uint8Array }> | null>;
  }>;
}>) {
  const detailCalls: string[] = [];
  let settingsCalls = 0;
  const installments: Pick<InstallmentsRemotePort, "getDetails"> = {
    async getDetails(requestedGuid) {
      detailCalls.push(requestedGuid);
      return input.getDetails
        ? input.getDetails(requestedGuid)
        : (input.response ?? null);
    },
  };
  const settingSource: InstallmentReceiptSettingsSource = {
    async getFrozenReceiptSettings() {
      settingsCalls += 1;
      return input.settingValue === undefined ? settings : input.settingValue;
    },
  };
  return {
    detailCalls,
    get settingsCalls() {
      return settingsCalls;
    },
    service: new InstallmentReceiptReprintPreparationService({
      installments,
      settings: settingSource,
      trustedStoreCode: input.trustedStoreCode ?? "BNE",
      trustedDeviceCode: input.trustedDeviceCode ?? "POS-1",
      nowIso: () => "2026-08-03T03:04:05.000Z",
      ...(input.refundVouchers ? { refundVouchers: input.refundVouchers } : {}),
    }),
  };
}

test("分期重打纯资格与 prepare 共用金额和状态约束", () => {
  assert.equal(isInstallmentReceiptReprintEligible(details()), true);
  assert.equal(isInstallmentReceiptReprintEligible(details({
    lines: [{ ...details().lines[0]!, actualAmountCents: 9_999 }],
  })), false);
  assert.equal(isInstallmentReceiptReprintEligible(details({
    paidCents: 9_999,
  })), false);
  assert.equal(isInstallmentReceiptReprintEligible(details({
    customerName: "Customer\u001b@",
  })), false);
});

test("合法 VoidCancel 保留原定金和未付余额时仍可重打", async () => {
  const voided = details({
    totalCents: 8_000,
    minimumDownPaymentCents: 2_000,
    downPaymentCents: 2_000,
    paidCents: 2_000,
    balanceCents: 6_000,
    status: "Cancelled",
    lines: [{
      ...details().lines[0]!,
      unitPriceCents: 4_000,
      actualAmountCents: 8_000,
    }],
    payments: [payment(
      "12345678-1234-1234-1234-000000000002",
      2_000,
      "2026-08-01T02:00:00.000Z",
      { method: "cash", cardType: null, maskedCardNumber: null },
    )],
    cancellationInfo: {
      kind: "VoidCancel",
      cancelledAtIso: "2026-08-03T01:02:03.000Z",
      cancelledBy: "Alice",
      reason: "Entered by mistake",
    },
  });

  assert.equal(isInstallmentReceiptReprintEligible(voided), true);
  const prepared = await createService({ response: voided }).service.prepare(installmentGuid);
  const receipt = decoder.decode(prepared?.receiptBytes);
  assert.equal(prepared?.orderGuid, installmentGuid);
  assert.match(receipt, /\*\*\* Lay-by Cancelled \*\*\*/u);
  assert.match(receipt, /Deposit paid: \$20\.00/u);
  assert.match(receipt, /Balance due: \$60\.00/u);
  assert.match(receipt, /Cash\s+\$20\.00/u);
});

test("合法 RefundCancel 使用正定金与负退款的 Recorded 净额归零", () => {
  const refunded = details({
    totalCents: 8_000,
    minimumDownPaymentCents: 2_000,
    downPaymentCents: 2_000,
    paidCents: 0,
    balanceCents: 0,
    status: "Cancelled",
    lines: [{
      ...details().lines[0]!,
      unitPriceCents: 4_000,
      actualAmountCents: 8_000,
    }],
    payments: [
      payment(
        "12345678-1234-1234-1234-000000000002",
        2_000,
        "2026-08-01T02:00:00.000Z",
        { method: "cash", cardType: null, maskedCardNumber: null },
      ),
      payment(
        "12345678-1234-1234-1234-000000000005",
        -2_000,
        "2026-08-03T01:02:03.000Z",
        { method: "cash", cardType: null, maskedCardNumber: null },
      ),
    ],
    cancellationInfo: {
      kind: "RefundCancel",
      cancelledAtIso: "2026-08-03T01:02:03.000Z",
      cancelledBy: "Alice",
      reason: "Customer request",
    },
  });

  assert.equal(isInstallmentReceiptReprintEligible(refunded), true);
});

test("退代金券取消：现金与刷卡原付款以退款券按合计抵平仍可补打，混入非券退款则不可", () => {
  const cancelled = (refunds: InstallmentDetails["payments"]) =>
    details({
      totalCents: 8_000,
      minimumDownPaymentCents: 2_000,
      downPaymentCents: 2_000,
      paidCents: 0,
      balanceCents: 0,
      status: "Cancelled",
      lines: [{
        ...details().lines[0]!,
        unitPriceCents: 4_000,
        actualAmountCents: 8_000,
      }],
      payments: [
        payment(
          "12345678-1234-1234-1234-000000000002",
          2_000,
          "2026-08-01T02:00:00.000Z",
          { method: "cash", cardType: null, maskedCardNumber: null },
        ),
        payment(
          "12345678-1234-1234-1234-000000000003",
          6_000,
          "2026-08-02T02:00:00.000Z",
        ),
        ...refunds,
      ],
      cancellationInfo: {
        kind: "RefundCancel",
        cancelledAtIso: "2026-08-03T01:02:03.000Z",
        cancelledBy: "Alice",
        reason: "Customer request",
      },
    });
  const voucherRefund = (paymentGuid: string, amountCents: number) =>
    payment(paymentGuid, amountCents, "2026-08-03T01:02:03.000Z", {
      method: "voucher",
      cardType: null,
      maskedCardNumber: null,
    });

  assert.equal(
    isInstallmentReceiptReprintEligible(
      cancelled([
        voucherRefund("12345678-1234-1234-1234-000000000005", -2_000),
        voucherRefund("12345678-1234-1234-1234-000000000006", -6_000),
      ]),
    ),
    true,
  );
  // 合计抵平但退款里混入现金：既不满足按方式逐项抵平，也不满足"全为代金券"。
  assert.equal(
    isInstallmentReceiptReprintEligible(
      cancelled([
        voucherRefund("12345678-1234-1234-1234-000000000005", -6_000),
        payment(
          "12345678-1234-1234-1234-000000000006",
          -2_000,
          "2026-08-03T01:02:03.000Z",
          { method: "card" },
        ),
      ]),
    ),
    false,
  );
  // 全为代金券但合计未抵平。
  assert.equal(
    isInstallmentReceiptReprintEligible(
      cancelled([
        voucherRefund("12345678-1234-1234-1234-000000000005", -2_000),
        voucherRefund("12345678-1234-1234-1234-000000000006", -5_000),
      ]),
    ),
    false,
  );
});

test("补打已取消分期时在小票后追加本机退款券券面；无券、打印机不一致或券面异常时只补打小票", async () => {
  const cancelled = details({
    paidCents: 0,
    balanceCents: 0,
    status: "Cancelled",
    payments: [
      payment(
        "12345678-1234-1234-1234-000000000002",
        10_000,
        "2026-08-01T02:00:00.000Z",
        { method: "cash", cardType: null, maskedCardNumber: null },
      ),
      payment(
        "12345678-1234-1234-1234-000000000005",
        -10_000,
        "2026-08-03T01:02:03.000Z",
        { method: "voucher", cardType: null, maskedCardNumber: null },
      ),
    ],
    cancellationInfo: {
      kind: "RefundCancel",
      cancelledAtIso: "2026-08-03T01:02:03.000Z",
      cancelledBy: "Alice",
      reason: "Customer request",
    },
  });
  const labels: string[] = [];
  const render = async (rendered: Readonly<{ printerId: string; receiptBytes: Uint8Array }> | null | "throw") => {
    const harness = createService({
      response: cancelled,
      refundVouchers: {
        async renderVouchers(guid, label) {
          assert.equal(guid, installmentGuid);
          labels.push(label);
          if (rendered === "throw") throw new Error("material broken");
          return rendered;
        },
      },
    });
    const prepared = await harness.service.prepare(installmentGuid);
    return decoder.decode(prepared?.receiptBytes);
  };
  const voucherBytes = new TextEncoder().encode("REFUND VOUCHER APPENDIX");

  const appended = await render({ printerId: "printer-installment", receiptBytes: voucherBytes });
  assert.match(appended, /\*\*\* REPRINT \*\*\*/u);
  assert.ok(appended.endsWith("REFUND VOUCHER APPENDIX"));
  assert.deepEqual(labels, ["INS-100"]);

  for (const variant of [null, { printerId: "printer-other", receiptBytes: voucherBytes }, "throw"] as const) {
    const receiptOnly = await render(variant);
    assert.match(receiptOnly, /\*\*\* REPRINT \*\*\*/u);
    assert.doesNotMatch(receiptOnly, /REFUND VOUCHER APPENDIX/u);
  }

  // 未取消的分期补打不读取退款券。
  const active = createService({
    response: details(),
    refundVouchers: {
      async renderVouchers() {
        throw new Error("must not be called");
      },
    },
  });
  assert.ok(await active.service.prepare(installmentGuid));
});

test("prepare 点击时重读可信分期并按 WPF 字段生成带 REPRINT 的票据", async () => {
  const harness = createService({ response: details() });

  const prepared = await harness.service.prepare(installmentGuid);
  const receipt = decoder.decode(prepared?.receiptBytes);

  assert.deepEqual(harness.detailCalls, [installmentGuid]);
  assert.equal(harness.settingsCalls, 1);
  assert.equal(prepared?.orderGuid, installmentGuid);
  assert.equal(
    (prepared as (typeof prepared & { externalOrderGuid?: string }))
      ?.externalOrderGuid,
    installmentGuid,
  );
  assert.equal(prepared?.printerId, "printer-installment");
  assert.match(receipt, /\*\*\* REPRINT \*\*\*/u);
  assert.match(receipt, /\*\*\* Paid - Pickup Pending \*\*\*/u);
  assert.match(receipt, /Order: INS-100/u);
  assert.match(receipt, /Lay-by No: INS-100/u);
  assert.match(receipt, /Customer: Customer One/u);
  assert.match(receipt, /Phone: 0400000000/u);
  assert.match(receipt, /Deposit paid: \$40\.00/u);
  assert.match(receipt, /Balance due: \$0\.00/u);
  assert.match(receipt, /Payment history:/u);
  assert.ok(receipt.indexOf("$40.00") < receipt.indexOf("$60.00"));
  assert.match(receipt, /VISA/u);
  assert.match(receipt, /\*\*\*\*4321/u);
  assert.doesNotMatch(receipt, /\*\*\*\*9999/u);
  // 对齐 WPF：底部不再印完整 GUID 条码 / QR。
  assert.doesNotMatch(receipt, new RegExp(installmentGuid, "u"));
});

test("分期小票只给最近一笔已入账的现金付款印实收和找零，紧跟在它的付款行后面", async () => {
  const cashLatest = details({
    payments: [
      payment("12345678-1234-1234-1234-000000000002", 4_000, "2026-08-01T02:00:00.000Z", {
        method: "cash",
        cardType: null,
        maskedCardNumber: null,
        cashTenderedCents: 5_000,
        cashChangeCents: 1_000,
      }),
      payment("12345678-1234-1234-1234-000000000003", 6_000, "2026-08-02T02:00:00.000Z", {
        method: "cash",
        cardType: null,
        maskedCardNumber: null,
        cashTenderedCents: 10_000,
        cashChangeCents: 4_000,
      }),
    ],
  });
  const receipt = decoder.decode(
    (await createService({ response: cashLatest }).service.prepare(installmentGuid))
      ?.receiptBytes,
  );

  // 只印最近一笔（实收 100、找零 40），更早那笔的实收 50 / 找零 10 不印。
  // 小票字节里夹着打印机控制码，所以按整段文本匹配：60 元付款行 → 实收 → 找零三行相邻。
  assert.match(
    receipt,
    /\$60\.00[^\n]*\n[^\n]*Cash Tendered\s+\$100\.00[^\n]*\n[^\n]*Change\s+\$40\.00/u,
  );
  assert.equal(receipt.match(/Cash Tendered/gu)?.length, 1);
  assert.equal(receipt.match(/Change\s+\$/gu)?.length, 1);
  assert.doesNotMatch(receipt, /\$50\.00|\$10\.00/u);

  // 实收证明不了（null）时只印找零。
  const changeOnly = decoder.decode(
    (await createService({
      response: details({
        payments: [
          payment("12345678-1234-1234-1234-000000000002", 10_000, "2026-08-01T02:00:00.000Z", {
            method: "cash",
            cardType: null,
            maskedCardNumber: null,
            cashTenderedCents: null,
            cashChangeCents: 0,
          }),
        ],
      }),
    }).service.prepare(installmentGuid))?.receiptBytes,
  );
  assert.doesNotMatch(changeOnly, /Cash Tendered/u);
  assert.match(changeOnly, /Change\s+\$0\.00/u);
});

test("最近一笔付款不是现金、或服务端没存过找零时，分期小票与原来逐字节一致", async () => {
  const earlierCash = payment("12345678-1234-1234-1234-000000000002", 4_000, "2026-08-01T02:00:00.000Z", {
    method: "cash",
    cardType: null,
    maskedCardNumber: null,
  });
  const laterCard = payment("12345678-1234-1234-1234-000000000003", 6_000, "2026-08-02T02:00:00.000Z");
  const render = async (payments: InstallmentDetails["payments"]) =>
    decoder.decode(
      (await createService({ response: details({ payments }) }).service.prepare(installmentGuid))
        ?.receiptBytes,
    );

  const baseline = await render([earlierCash, laterCard]);
  // 更早的现金付款带着找零，但最近一笔是刷卡：不印。
  const earlierCashWithChange = await render([
    { ...earlierCash, cashTenderedCents: 5_000, cashChangeCents: 1_000 },
    laterCard,
  ]);

  assert.doesNotMatch(baseline, /Cash Tendered|Change/u);
  assert.equal(earlierCashWithChange, baseline);

  // 最近一笔是现金但没有找零数据（旧单、旧版本）：不印。
  const cashWithoutChange = await render([laterCard, { ...earlierCash, recordedAtIso: "2026-08-03T02:00:00.000Z" }]);
  assert.doesNotMatch(cashWithoutChange, /Cash Tendered|Change/u);
});

test("分期补打顶部印单号末 8 位条码（对齐 WPF #1207），在「Order:」行之前，完整单号仍照印", async () => {
  const installmentNumber = "IP-1013-0d4c2c7e9a8b4f7c8e6a5b4c3d2e1f00";
  const harness = createService({ response: details({ installmentNumber }) });

  const prepared = await harness.service.prepare(installmentGuid);
  assert.ok(prepared);
  const receipt = decoder.decode(prepared.receiptBytes);

  // 条码载荷是 Code128 编码后的 "3D2E1F00"；它出现在「Order:」行之前，且只出现一次。
  const payload = receiptCode128("3D2E1F00").payload;
  const barcodeAt = receipt.indexOf(payload);
  // 完整单号约 47 个字符，超过 80mm 的 42 字符行宽，「Order:」行会按单词边界硬换行，所以只比对行首与尾部。
  const orderAt = receipt.indexOf("Order: IP-1013-");
  assert.ok(barcodeAt > receipt.indexOf("REPRINT"), "条码在状态与重打标记之后");
  assert.ok(barcodeAt >= 0 && orderAt > barcodeAt, "条码在「Order:」行之前");
  assert.equal(receipt.split(payload).length - 1, 1);
  assert.ok(receipt.indexOf(installmentNumber.slice(-8), orderAt) > orderAt, "完整单号的尾部仍印在「Order:」行里");
  assert.ok(receipt.includes("Lay-by No: IP-1013-"), "分期信息行仍带分期单号");
  // 对齐 WPF：80mm 下 Code128 用高 80、条宽 3 点的命令，条码下方紧跟一行可读短码；且没有 QR 命令。
  const bytes = prepared.receiptBytes;
  const hasSequence = (sequence: readonly number[]) =>
    Array.from({ length: bytes.length - sequence.length + 1 }, (_, i) => i).some(
      (i) => sequence.every((value, offset) => bytes[i + offset] === value),
    );
  assert.ok(hasSequence([0x1d, 0x68, 80, 0x1d, 0x77, 3]));
  assert.ok(receipt.indexOf("3D2E1F00", barcodeAt + payload.length) > barcodeAt, "条码下方印可读短码");
  assert.equal(hasSequence([0x1d, 0x28, 0x6b]), false);
});

test("prepare 对四种分期状态使用 WPF 状态与提货语义", async () => {
  const scenarios = [
    {
      value: details({
        status: "Active",
        paidCents: 4_000,
        balanceCents: 6_000,
        payments: [payment("12345678-1234-1234-1234-000000000002", 4_000, "2026-08-01T02:00:00.000Z")],
      }),
      expected: "*** Deposit Received ***",
      showsTerms: true,
    },
    { value: details(), expected: "*** Paid - Pickup Pending ***", showsTerms: false },
    {
      value: details({
        status: "PickedUp",
        pickupInfo: {
          pickedUpAtIso: "2026-08-03T01:02:03.000Z",
          pickedUpBy: "Bob",
          note: "Back door",
        },
      }),
      expected: "*** Paid - Picked Up ***",
      showsTerms: false,
    },
    {
      value: details({
        status: "Cancelled",
        paidCents: 0,
        balanceCents: 0,
        payments: [
          payment(
            "12345678-1234-1234-1234-000000000002",
            10_000,
            "2026-08-01T02:00:00.000Z",
          ),
          payment(
            "12345678-1234-1234-1234-000000000005",
            -10_000,
            "2026-08-03T01:02:03.000Z",
          ),
        ],
        cancellationInfo: {
          kind: "RefundCancel",
          cancelledAtIso: "2026-08-03T01:02:03.000Z",
          cancelledBy: "Alice",
          reason: "Customer request",
        },
      }),
      expected: "*** Lay-by Cancelled ***",
      showsTerms: false,
    },
  ] as const;

  for (const scenario of scenarios) {
    const prepared = await createService({ response: scenario.value }).service.prepare(installmentGuid);
    const receipt = decoder.decode(prepared?.receiptBytes);
    assert.match(receipt, new RegExp(scenario.expected.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
    // 分期条款只在进行中（Active）的补打小票上打印；已付清、已提货、已取消都不带。
    if (scenario.showsTerms) {
      assert.match(receipt, /LAY-BY TERMS/u, scenario.expected);
    } else {
      assert.doesNotMatch(receipt, /LAY-BY TERMS/u, scenario.expected);
      assert.doesNotMatch(receipt, /Order total: \$50\.00 minimum\./u, scenario.expected);
    }
  }
  const pickedUp = decoder.decode(
    (await createService({ response: scenarios[2].value }).service.prepare(installmentGuid))?.receiptBytes,
  );
  assert.match(pickedUp, /Pickup: Confirmed/u);
  assert.match(pickedUp, /Picked up by: Bob/u);
  assert.match(pickedUp, /Pickup note: Back door/u);
});

function activeInstallment(overrides: Partial<InstallmentDetails> = {}): InstallmentDetails {
  return details({
    status: "Active",
    paidCents: 4_000,
    balanceCents: 6_000,
    payments: [payment("12345678-1234-1234-1234-000000000002", 4_000, "2026-08-01T02:00:00.000Z")],
    ...overrides,
  });
}

test("进行中分期补打在退货政策之后、条码之前追加英文分期条款，80mm 按纸宽换行", async () => {
  const harness = createService({
    response: activeInstallment(),
    settingValue: { ...settings, store: { ...settings.store, returnPolicy: "Refunds within 14 days with proof of purchase." } },
  });

  const receipt = decoder.decode((await harness.service.prepare(installmentGuid))?.receiptBytes);

  const policy = receipt.indexOf("Refunds and returns");
  const title = receipt.indexOf("LAY-BY TERMS");
  // 对齐 WPF：条款之后只有分隔线与页脚，底部不再有条码 / QR。
  const printTime = receipt.indexOf("Print Time:");
  assert.ok(policy >= 0 && title > policy, "条款在退货政策之后");
  assert.ok(printTime > title, "条款在页脚之前");
  assert.match(receipt, /Order total: \$50\.00 minimum\./u);
  assert.match(receipt, /First payment: \$20\.00 minimum\./u);
  // 第三条在 80mm（42 字符）下于单词边界换成两行，不是手工拆行。
  assert.match(receipt, /Each later payment: \$5\.00 minimum, or the[\s\S]{1,12}remaining balance if it is lower\./u);
  assert.equal(receipt.split("LAY-BY TERMS").length - 1, 1);
});

test("进行中分期在 zh-CN 与 58mm 下仍原样打印英文条款并按 32 字符换行", async () => {
  const harness = createService({
    response: activeInstallment(),
    settingValue: { ...settings, locale: "zh-CN", paper: "58mm" },
  });

  const receipt = decoder.decode((await harness.service.prepare(installmentGuid))?.receiptBytes);

  assert.match(receipt, /LAY-BY TERMS/u);
  assert.match(receipt, /Order total: \$50\.00 minimum\./u);
  assert.match(receipt, /First payment: \$20\.00 minimum\./u);
  assert.match(receipt, /Each later payment: \$5\.00[\s\S]{1,12}minimum, or the remaining[\s\S]{1,12}balance if it is lower\./u);
});

test("状态为进行中但带提货信息的不一致数据不打印分期条款", async () => {
  const receipt = decoder.decode((await createService({
    response: activeInstallment({
      pickupInfo: { pickedUpAtIso: "2026-08-03T01:02:03.000Z", pickedUpBy: "Bob", note: null },
    }),
  }).service.prepare(installmentGuid))?.receiptBytes);

  assert.doesNotMatch(receipt, /LAY-BY TERMS/u);
});

test("总部下发了分期条款正文：进行中补打标题仍是 LAY-BY TERMS，正文换成自定义行（空行丢弃、逐行 trim），默认条款不再出现", async () => {
  const harness = createService({
    response: activeInstallment(),
    settingValue: {
      ...settings,
      store: { ...settings.store, returnPolicy: "Refunds within 14 days with proof of purchase." },
      installmentTerms: "  Deposit $30 minimum.  \r\n\r\n   \nLater payments from $10.\rBalance due within 90 days.",
    },
  });

  const receipt = decoder.decode((await harness.service.prepare(installmentGuid))?.receiptBytes);

  const policy = receipt.indexOf("Refunds and returns");
  const title = receipt.indexOf("LAY-BY TERMS");
  assert.ok(policy >= 0 && title > policy, "条款仍在退货政策之后");
  assert.ok(receipt.indexOf("Print Time:") > title, "条款仍在页脚之前");
  assert.equal(receipt.split("LAY-BY TERMS").length - 1, 1);
  // 三行正文依次紧跟标题，空行被丢弃、行首尾空白被去掉。
  assert.ok(receipt.indexOf("Deposit $30 minimum.", title) > title);
  assert.ok(receipt.indexOf("Later payments from $10.", title) > receipt.indexOf("Deposit $30 minimum.", title));
  assert.ok(receipt.indexOf("Balance due within 90 days.", title) > receipt.indexOf("Later payments from $10.", title));
  assert.doesNotMatch(receipt, /Order total: \$50\.00 minimum\./u);
  assert.doesNotMatch(receipt, /First payment: \$20\.00 minimum\./u);
  assert.doesNotMatch(receipt, /Each later payment/u);
});

test("分期条款未定制（缺省 / null / 空串 / 纯空白）时与不带该字段的补打小票逐字节一致，仍是默认条款", async () => {
  const baseline = (await createService({ response: activeInstallment() }).service.prepare(installmentGuid))?.receiptBytes;
  assert.ok(baseline);
  assert.match(decoder.decode(baseline), /Order total: \$50\.00 minimum\./u);

  for (const blank of [undefined, null, "", "   ", "\r\n \t\n"]) {
    const prepared = await createService({
      response: activeInstallment(),
      settingValue: { ...settings, installmentTerms: blank },
    }).service.prepare(installmentGuid);
    assert.deepEqual(prepared?.receiptBytes, baseline, JSON.stringify(blank));
  }
});

test("分期条款自定义正文不合规（含 ESC 等控制字符、超过 600）时整份丢弃回退默认条款，补打不失败", async () => {
  const baseline = (await createService({ response: activeInstallment() }).service.prepare(installmentGuid))?.receiptBytes;
  assert.ok(baseline);

  for (const installmentTerms of [
    "Deposit $30 minimum.\u001b@\u001b!\u0001",
    "Bell\u0007",
    "C1\u009b",
    "x".repeat(601),
  ]) {
    const prepared = await createService({
      response: activeInstallment(),
      settingValue: { ...settings, installmentTerms },
    }).service.prepare(installmentGuid);
    assert.deepEqual(prepared?.receiptBytes, baseline, JSON.stringify(installmentTerms).slice(0, 30));
  }

  // 恰好 600 个字符仍生效。
  const atLimit = await createService({
    response: activeInstallment(),
    settingValue: { ...settings, installmentTerms: "y".repeat(600) },
  }).service.prepare(installmentGuid);
  assert.notDeepEqual(atLimit?.receiptBytes, baseline);
  assert.match(decoder.decode(atLimit?.receiptBytes), /yyyyyyyyyyyyyyyyyyyy/u);
});

test("自定义分期条款同样只印在进行中的分期上：已付清、已取消的补打小票不带条款也不带自定义正文", async () => {
  const customSettings = { ...settings, installmentTerms: "Custom installment rule." };
  for (const response of [
    details({ status: "PaidOff" }),
    details({
      status: "Cancelled",
      paidCents: 0,
      balanceCents: 0,
      payments: [payment("12345678-1234-1234-1234-000000000002", 10_000, "2026-08-01T02:00:00.000Z")],
      cancellationInfo: {
        kind: "RefundCancel",
        cancelledAtIso: "2026-08-03T01:02:03.000Z",
        cancelledBy: "Alice",
        reason: "Customer request",
      },
    }),
  ]) {
    const receipt = decoder.decode(
      (await createService({ response, settingValue: customSettings }).service.prepare(installmentGuid))?.receiptBytes,
    );
    assert.doesNotMatch(receipt, /LAY-BY TERMS/u);
    assert.doesNotMatch(receipt, /Custom installment rule\./u);
  }
});

test("58mm 下自定义分期条款长句按 32 字符在单词边界换行，zh-CN 小票标题仍为英文", async () => {
  const harness = createService({
    response: activeInstallment(),
    settingValue: {
      ...settings,
      paper: "58mm",
      locale: "zh-CN",
      installmentTerms: "Installment deposits are non-refundable once goods are set aside.",
    },
  });

  const receipt = decoder.decode((await harness.service.prepare(installmentGuid))?.receiptBytes);

  assert.match(receipt, /LAY-BY TERMS/u);
  // 32 字符纸宽下在单词边界换行：不会把 non-refundable 拆开。
  assert.match(receipt, /Installment deposits are[\s\S]{1,12}non-refundable once goods are[\s\S]{1,12}set aside\./u);
  assert.doesNotMatch(receipt, /Order total/u);
});

test("自动出票直接用传入的分期事实渲染：不重读远程、不带 REPRINT 标记，字段与补打一致", async () => {
  const active = activeInstallment();
  const harness = createService({ response: null });
  const prepared = await harness.service.prepareAutomatic(active);
  assert.equal(prepared?.orderGuid, installmentGuid);
  assert.equal(prepared?.externalOrderGuid, installmentGuid);
  assert.equal(prepared?.printerId, "printer-installment");
  // 动作刚提交成功，手里就是服务端返回的事实：不再多请求一次。
  assert.deepEqual(harness.detailCalls, []);
  assert.equal(harness.settingsCalls, 1);
  const receipt = decoder.decode(prepared?.receiptBytes);
  assert.doesNotMatch(receipt, /REPRINT/u);
  assert.match(receipt, /Lay-by No: INS-100/u);
  assert.match(receipt, /Balance due: \$60\.00/u);
  assert.match(receipt, /\*\*\* Deposit Received \*\*\*/u);
  assert.match(receipt, /LAY-BY TERMS/u);

  // 同一份事实走补打：只多出 REPRINT 标记。
  const reprinted = decoder.decode(
    (await createService({ response: active }).service.prepare(installmentGuid))?.receiptBytes,
  );
  assert.match(reprinted, /\*\*\* REPRINT \*\*\*/u);
});

test("已取消分期自动出票只出分期小票，不追加退款券券面（券面由取消流程另行入队）", async () => {
  const cancelled = details({
    paidCents: 0,
    balanceCents: 0,
    status: "Cancelled",
    payments: [
      payment(
        "12345678-1234-1234-1234-000000000002",
        10_000,
        "2026-08-01T02:00:00.000Z",
        { method: "cash", cardType: null, maskedCardNumber: null },
      ),
      payment(
        "12345678-1234-1234-1234-000000000005",
        -10_000,
        "2026-08-03T01:02:03.000Z",
        { method: "voucher", cardType: null, maskedCardNumber: null },
      ),
    ],
    cancellationInfo: {
      kind: "RefundCancel",
      cancelledAtIso: "2026-08-03T01:02:03.000Z",
      cancelledBy: "Alice",
      reason: "Customer request",
    },
  });
  let voucherRenders = 0;
  const harness = createService({
    response: null,
    refundVouchers: {
      async renderVouchers() {
        voucherRenders += 1;
        return {
          printerId: "printer-installment",
          receiptBytes: new TextEncoder().encode("REFUND VOUCHER APPENDIX"),
        };
      },
    },
  });
  const receipt = decoder.decode(
    (await harness.service.prepareAutomatic(cancelled))?.receiptBytes,
  );
  assert.match(receipt, /\*\*\* Lay-by Cancelled \*\*\*/u);
  assert.doesNotMatch(receipt, /REFUND VOUCHER APPENDIX/u);
  assert.doesNotMatch(receipt, /REPRINT/u);
  assert.equal(voucherRenders, 0);
});

test("自动出票对门店不一致、金额不一致、没配打印机同样 fail closed", async () => {
  assert.equal(
    await createService({}).service.prepareAutomatic(details({ storeCode: "SYD" })),
    null,
  );
  assert.equal(
    await createService({}).service.prepareAutomatic(details({ paidCents: 9_999 })),
    null,
  );
  assert.equal(
    await createService({ settingValue: null }).service.prepareAutomatic(details()),
    null,
  );
  // 同门店其他设备开的分期（A 机开单、B 机续付）照样自动出票。
  assert.notEqual(
    await createService({}).service.prepareAutomatic(details({ deviceCode: "POS-2" })),
    null,
  );
});

test("prepare 对 GUID 或门店不一致 fail closed 且不读取设置", async () => {
  for (const response of [
    details({ installmentGuid: `${installmentGuid}-other` }),
    details({ storeCode: "SYD" }),
  ]) {
    const harness = createService({ response });
    assert.equal(await harness.service.prepare(installmentGuid), null);
    assert.deepEqual(harness.detailCalls, [installmentGuid]);
    assert.equal(harness.settingsCalls, 0);
  }
});

test("prepare 允许同门店其他设备开的分期（A 机开单、B 机续付后在续付完成页补打）", async () => {
  const harness = createService({ response: details({ deviceCode: "POS-2" }) });
  const prepared = await harness.service.prepare(installmentGuid);
  assert.notEqual(prepared, null);
  assert.equal(prepared?.orderGuid, installmentGuid);
  assert.equal(harness.settingsCalls, 1);
});

test("prepare 对金额不一致、无效设置、控制字符和远程异常保守拒绝", async () => {
  const rejected = [
    details({ lines: [{ ...details().lines[0]!, actualAmountCents: 9_999 }] }),
    details({ paidCents: 9_999 }),
    details({ customerName: "Customer\u001b@" }),
  ];
  for (const response of rejected) {
    assert.equal(await createService({ response }).service.prepare(installmentGuid), null);
  }
  assert.equal(await createService({
    response: details(),
    settingValue: { ...settings, printerId: " " },
  }).service.prepare(installmentGuid), null);
  assert.equal(await createService({
    getDetails: async () => {
      throw new Error("network unavailable");
    },
  }).service.prepare(installmentGuid), null);
});
