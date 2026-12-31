import assert from "node:assert/strict";
import test from "node:test";

import {
  balloonBookingSlipsToEscPosBytes,
  buildBalloonBookingSlip,
  type BalloonBookingSlipInput,
} from "./balloon-booking-slip";
import type { BalloonBooking } from "./balloon-booking-types";

const booking: BalloonBooking = {
  bookingGuid: "a", orderGuid: "b", orderNo: "8F2C41D7",
  pickupAtMs: Date.parse("2027-01-02T04:30:00Z"),
  timeZoneId: "Australia/Sydney",
  customerName: "Sarah Chen", customerPhone: "0412345678",
  note: "Numbers 3 and 0, tie together. Pink ribbon.",
  items: [
    { productCode: "1", itemNumber: "F86", name: "86CM NUMBER FOIL INFLATION", quantity: 2, lineTotalCents: 1600 },
    { productCode: "2", itemNumber: "L303", name: "3 LATEX BALLOON BOUQUET (PREMIUM HELIUM)", quantity: 2, lineTotalCents: 1100 },
    { productCode: "3", itemNumber: null, name: "PARTY PLATES 23CM 20PK", quantity: 1, lineTotalCents: 350 },
  ],
  orderTotalCents: 3050, status: "Pending",
  scheduledAtMs: 0, snoozedUntilMs: null, cancelReason: null, revision: 1,
  createdAtMs: Date.parse("2026-12-30T23:44:00Z"),
  createdByDeviceCode: "POS_1", createdByCashierName: "Mia",
  updatedAtMs: 0, updatedByDeviceCode: "POS_1", updatedByCashierName: null,
};

const slip: BalloonBookingSlipInput = {
  booking,
  soldAtMs: Date.parse("2026-12-30T23:43:00Z"),
  paper: "80mm", reprint: false,
  brandName: "", storeName: "HOT BARGAIN BANKSTOWN", storeCode: "1000",
  storePhone: "(02) 0000 0000",
};

const render = (input: BalloonBookingSlipInput, copy: "customer" | "store") =>
  buildBalloonBookingSlip(input, copy).map((line) =>
    line.kind === "barcode" ? `[BARCODE ${line.value}]` : `${line.large ? "## " : ""}${line.text}`,
  );

test("顾客联和设计图一致：取货时间双倍字号，按门店当地时间", () => {
  assert.deepEqual(render(slip, "customer"), [
    "          HOT BARGAIN BANKSTOWN",
    "         *** BALLOON BOOKING ***",
    "              CUSTOMER COPY",
    "-".repeat(42),
    "PICK UP",
    "## Sat 2 Jan 2027",
    "## 3:30 PM",
    "-".repeat(42),
    "Name    Sarah Chen",
    "Phone   0412 345 678",
    "Note    Numbers 3 and 0, tie together.",
    "        Pink ribbon.",
    "-".repeat(42),
    "Order   8F2C41D7       31/12/2026 10:43 AM",
    "",
    "2 x 86CM NUMBER FOIL INFLATION       16.00",
    "2 x 3 LATEX BALLOON BOUQUET (PREMIUM 11.00",
    "1 x PARTY PLATES 23CM 20PK            3.50",
    "-".repeat(42),
    "TOTAL PAID                          $30.50",
    "",
    "Please bring this slip when you pick up.",
    "Need another time? Call (02) 0000 0000",
    "-".repeat(42),
    "[BARCODE 8F2C41D7]",
    "    Booked by Mia  31/12/2026 10:44 AM",
    "            NOT A TAX INVOICE",
  ]);
});

test("留店联：姓名电话放大，多两行手写，没有给顾客的话", () => {
  const lines = render(slip, "store");
  assert.ok(lines.includes("## Sarah Chen"));
  assert.ok(lines.includes("## 0412 345 678"));
  assert.ok(lines.includes("[ ] Inflated     by ______  at ______"));
  assert.ok(lines.includes("[ ] Picked up    by ______  at ______"));
  assert.equal(lines.some((line) => /bring this slip/u.test(line)), false);
});

test("补打标明 REPRINT；不知道付款时间、没有门店电话时不印空的", () => {
  const lines = render({ ...slip, reprint: true, soldAtMs: null, storePhone: " " }, "customer");
  assert.ok(lines.some((line) => line.includes("*** REPRINT ***")));
  assert.ok(lines.includes("Order   8F2C41D7"));
  assert.equal(lines.some((line) => /Call/u.test(line)), false);
});

test("58mm 和最长的姓名备注：每一行都不超宽，双倍字号按两倍算", () => {
  const long: BalloonBooking = {
    ...booking,
    customerName: "Maximiliana-Alexandrina Featherstonehaugh",
    note: `${"W".repeat(60)} 中文备注`,
    createdByCashierName: "A very long cashier display name for testing",
  };
  for (const paper of ["58mm", "80mm"] as const) {
    const width = paper === "58mm" ? 32 : 42;
    for (const copy of ["customer", "store"] as const) {
      for (const line of buildBalloonBookingSlip({ ...slip, booking: long, paper }, copy)) {
        if (line.kind === "barcode") continue;
        const columns = [...line.text].reduce((sum, char) => sum + (char.charCodeAt(0) > 0x7f ? 2 : 1), 0);
        assert.ok(columns * (line.large ? 2 : 1) <= width, `${paper} ${line.text}`);
      }
    }
  }
});

test("字节：一个任务里两联各切一刀，姓名里的控制字符进不了打印机", () => {
  const bytes = [...balloonBookingSlipsToEscPosBytes({
    ...slip,
    booking: { ...booking, customerName: "Sarah\u001b@Chen" },
  })];
  const cut = [0x1d, 0x56, 0x00];
  const cuts = bytes.flatMap((_, index) =>
    cut.every((byte, offset) => bytes[index + offset] === byte) ? [index] : [],
  );
  assert.equal(cuts.length, 2);
  // 只有开头那一次初始化（ESC @），没有被姓名带进来的第二次。
  assert.equal(bytes.filter((byte, index) => byte === 0x1b && bytes[index + 1] === 0x40).length, 1);
  assert.ok(bytes.some((_, index) => bytes[index] === 0x1d && bytes[index + 1] === 0x21 && bytes[index + 2] === 0x11));
});
