import assert from "node:assert/strict";
import test from "node:test";

import {
  compareDailyClose,
  groupDailyCloseDays,
  mergeArchives,
} from "./daily-close-history";

import {
  emptyDailyCloseTenders,
  type DailyCloseArchive,
  type DailyCloseSummary,
} from "@/core/contracts";

const TODAY = "2026-12-24";

test("按营业日分组：今天单独一行，其余从新到旧，同一天以最后保存的一份为准", () => {
  const days = groupDailyCloseDays({
    businessDate: TODAY,
    dayArchives: [],
    // 故意打乱：12-22 的第 2 份比 12-23 的更晚保存（补做），日期仍按营业日排。
    recentArchives: [
      archive("a22-1", "2026-12-22", "2026-12-22T07:05:00.000Z"),
      archive("a23", "2026-12-23", "2026-12-23T07:12:00.000Z"),
      archive("a22-2", "2026-12-22", "2026-12-24T01:00:00.000Z"),
    ],
    recentLimit: 60,
    today: TODAY,
  });

  assert.equal(days.today.businessDate, TODAY);
  assert.equal(days.today.latest, null);
  assert.deepEqual(
    days.earlier.map((day) => [
      day.businessDate,
      day.latest?.closeId,
      day.archiveCount,
    ]),
    [
      ["2026-12-23", "a23", 1],
      ["2026-12-22", "a22-2", 2],
    ],
  );
});

test("最近记录取满上限时，最后一份所在日期不给份数；打开那天后以当天完整记录为准", () => {
  const recentArchives = [
    archive("b2", "2026-12-23", "2026-12-23T07:00:00.000Z"),
    archive("b1", "2026-12-22", "2026-12-22T09:00:00.000Z"),
  ];
  const input = { recentArchives, recentLimit: 2, today: TODAY };

  const closed = groupDailyCloseDays({
    ...input,
    businessDate: TODAY,
    dayArchives: [],
  });
  assert.equal(closed.earlier[0]?.archiveCount, 1);
  assert.equal(closed.earlier[1]?.archiveCount, null);

  const opened = groupDailyCloseDays({
    ...input,
    businessDate: "2026-12-22",
    dayArchives: [
      recentArchives[1]!,
      archive("b0", "2026-12-22", "2026-12-22T08:00:00.000Z"),
    ],
  });
  assert.equal(opened.earlier[1]?.archiveCount, 2);
  assert.equal(opened.earlier[1]?.latest?.closeId, "b1");
});

test("用日期框打开的更早日期也会出现在记录里", () => {
  const days = groupDailyCloseDays({
    businessDate: "2026-09-01",
    dayArchives: [archive("old", "2026-09-01", "2026-09-01T07:00:00.000Z")],
    recentArchives: [archive("n", "2026-12-23", "2026-12-23T07:00:00.000Z")],
    recentLimit: 1,
    today: TODAY,
  });
  assert.deepEqual(
    days.earlier.map((day) => day.businessDate),
    ["2026-12-23", "2026-09-01"],
  );
});

test("合并归档按编号去重，新的在前", () => {
  const first = archive("c1", TODAY, "2026-12-24T07:00:00.000Z");
  const second = archive("c2", TODAY, "2026-12-24T08:00:00.000Z");
  assert.deepEqual(
    mergeArchives([first], [second, first]).map((entry) => entry.closeId),
    ["c2", "c1"],
  );
});

test("汇总与归档完全一致：没有新交易", () => {
  const change = compareDailyClose(summary(), summary(), "today");
  assert.equal(change.kind, "unchanged");
  assert.equal(change.orderDelta, 0);
  assert.equal(change.expectedCashDeltaCents, 0);
});

test("多了订单：给出多几单、应有现金差多少和逐项对比", () => {
  const change = compareDailyClose(
    summary(),
    summary({ cash: 30_573, expectedCashCents: 30_575, orderCount: 244 }),
    "today",
  );
  assert.equal(change.kind, "sales");
  assert.equal(change.orderDelta, 3);
  assert.equal(change.expectedCashDeltaCents, 3_850);
  assert.deepEqual(
    change.rows.map((row) => row.key),
    ["orders", "cash", "card", "voucher", "expectedCash"],
    "没变的进位、存取、分期不列出来",
  );
});

test("只有刷卡变化、卖一笔又退一笔、只有分期收款，都算有新交易", () => {
  assert.equal(
    compareDailyClose(summary(), summary({ card: 600_000 }), "today").kind,
    "sales",
  );
  const base = summary();
  const soldAndRefunded: DailyCloseSummary = {
    ...base,
    tenders: base.tenders.map((tender) =>
      tender.method === "card"
        ? { ...tender, refundCents: -1_000, salesCents: tender.salesCents + 1_000 }
        : tender,
    ),
  };
  assert.equal(
    compareDailyClose(base, soldAndRefunded, "today").kind,
    "sales",
    "净额相同也要认出来",
  );
  const withInstallment: DailyCloseSummary = {
    ...base,
    installmentPaymentCount: 1,
    installmentPayments: emptyDailyCloseTenders().map((tender) =>
      tender.method === "cash"
        ? { ...tender, netCents: 5_000, salesCents: 5_000 }
        : tender,
    ),
    expectedCashCents: base.expectedCashCents + 5_000,
  };
  const change = compareDailyClose(base, withInstallment, "today");
  assert.equal(change.kind, "sales");
  assert.equal(change.orderDelta, 0);
  assert.ok(change.rows.some((row) => row.key === "installments"));
});

test("只有现金存入或取出：单独归类，不说成新交易", () => {
  const change = compareDailyClose(
    summary(),
    summary({ cashOutCents: 10_000, expectedCashCents: 16_725 }),
    "today",
  );
  assert.equal(change.kind, "cash-movement");
  assert.equal(change.expectedCashDeltaCents, -10_000);
  assert.deepEqual(
    change.rows.find((row) => row.key === "cashOut"),
    { after: -10_000, before: 0, key: "cashOut", unit: "money" },
  );
});

test("以前的日期只比订单数和付款方式：早期归档补 0 的字段不误报", () => {
  const legacyArchive = summary();
  const current = summary({
    cashInCents: 5_000,
    cashRoundingCents: 7,
    expectedCashCents: 31_732,
  });
  const change = compareDailyClose(legacyArchive, current, "past");
  assert.equal(change.kind, "unchanged");
  assert.equal(change.expectedCashDeltaCents, null);
  assert.deepEqual(
    change.rows.map((row) => row.key),
    ["orders", "cash", "card", "voucher"],
  );
  assert.equal(
    compareDailyClose(legacyArchive, summary({ orderCount: 242 }), "past").kind,
    "sales",
  );
});

test("退货数量按数值比较，写法不同但相等不算变化", () => {
  assert.equal(
    compareDailyClose(
      { ...summary(), returnQuantity: "2" },
      { ...summary(), returnQuantity: "2.0" },
      "today",
    ).kind,
    "unchanged",
  );
});

function summary(
  options: Partial<{
    card: number;
    cash: number;
    cashInCents: number;
    cashOutCents: number;
    cashRoundingCents: number;
    expectedCashCents: number;
    orderCount: number;
  }> = {},
): DailyCloseSummary {
  const tender = (method: "cash" | "card" | "voucher", cents: number) => ({
    method,
    netCents: cents,
    refundCents: 0,
    salesCents: cents,
  });
  return {
    businessDate: TODAY,
    cashInCents: options.cashInCents ?? 0,
    cashOutCents: options.cashOutCents ?? 0,
    cashRoundingCents: options.cashRoundingCents ?? 2,
    deviceCode: "IPAD-1",
    expectedCashCents: options.expectedCashCents ?? 26_725,
    installmentPaymentCount: 0,
    installmentPayments: emptyDailyCloseTenders(),
    orderCount: options.orderCount ?? 241,
    periodFromIso: "2026-12-23T14:00:00.000Z",
    periodToIso: "2026-12-24T14:00:00.000Z",
    returnQuantity: "0",
    storeCode: "S1",
    tenders: [
      tender("cash", options.cash ?? 26_723),
      tender("card", options.card ?? 531_840),
      tender("voucher", 2_000),
    ],
  };
}

function archive(
  closeId: string,
  businessDate: string,
  savedAtIso: string,
): DailyCloseArchive {
  return {
    ...summary(),
    businessDate,
    closeId,
    coinsSubtotalCents: 0,
    countedCashCents: 0,
    denominations: [],
    notesSubtotalCents: 0,
    savedAtIso,
    savedCashierId: "C1",
    savedCashierName: "Mia",
    varianceCents: 0,
  };
}
