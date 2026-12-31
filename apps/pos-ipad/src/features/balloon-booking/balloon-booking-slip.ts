import { dailyCloseReceiptDisplayWidth as displayWidth } from "@hb/pos-receipt-core/features/receipts/daily-close-receipt";
import {
  appendEscPosInitialize,
  encodeEscPosText,
} from "@hb/pos-receipt-core/features/receipts/esc-pos-text-encoding";
import {
  receiptCode128,
  receiptCode128ModuleWidth,
} from "@hb/pos-receipt-core/features/receipts/receipt-code128";
import {
  isReceiptOrderShortCode,
  receiptStoreHeading,
  type ReceiptPaper,
} from "@hb/pos-receipt-core/features/receipts/receipt-document";

import { formatPhone } from "./balloon-booking-form";
import {
  dateKeyOf,
  formatClock,
  formatSlipDate,
  parseDateKey,
} from "./balloon-booking-time";
import type { BalloonBooking } from "./balloon-booking-types";

/**
 * 充气预定单（英文，纯文本 ESC/POS，80mm 42 列、58mm 32 列）：
 * 第 1 联给顾客，第 2 联留店贴在气球上。取货时间在两联上都是双倍字号，留店联的姓名、电话也放大。
 * 这张不是税务小票，底部写明 NOT A TAX INVOICE。
 */
export type BalloonBookingCopy = "customer" | "store";

export type BalloonBookingSlipInput = Readonly<{
  booking: BalloonBooking;
  /** 原订单的付款时间；补打别的收银机登记的预定时不知道，就不印。 */
  soldAtMs: number | null;
  paper: ReceiptPaper;
  reprint: boolean;
  brandName: string;
  storeName: string;
  storeCode: string;
  storePhone: string;
}>;

export type BalloonBookingSlipLine =
  | Readonly<{
      kind: "text";
      text: string;
      bold: boolean;
      /** 双倍宽高：一行只放得下一半的字。 */
      large: boolean;
    }>
  | Readonly<{ kind: "barcode"; value: string }>;

export function buildBalloonBookingSlip(
  input: BalloonBookingSlipInput,
  copy: BalloonBookingCopy,
): readonly BalloonBookingSlipLine[] {
  const { booking } = input;
  const zone = booking.timeZoneId;
  const width = input.paper === "58mm" ? 32 : 42;
  const lines: BalloonBookingSlipLine[] = [];
  const text = (value: string, bold = false) =>
    lines.push({ kind: "text", text: value, bold, large: false });
  const large = (value: string) => {
    for (const line of wrap(value, Math.floor(width / 2))) {
      lines.push({ kind: "text", text: line, bold: true, large: true });
    }
  };
  const separator = () => text("-".repeat(width));
  /** 左边固定 8 列的栏目名，右边换行时对齐。 */
  const field = (label: string, value: string, bold = false) => {
    wrap(value, width - FIELD_LABEL_WIDTH).forEach((line, index) =>
      text(`${(index === 0 ? label : "").padEnd(FIELD_LABEL_WIDTH)}${line}`, bold),
    );
  };

  for (const line of wrap(
    clean(receiptStoreHeading(input.brandName, input.storeName, input.storeCode)),
    width,
  )) {
    text(center(line, width));
  }
  const brand = clean(input.brandName);
  const store = clean(input.storeName);
  // 抬头是品牌时再补一行店名，看得出是哪家店（两个一样就不重复）。
  if (brand && store && brand.toLowerCase() !== store.toLowerCase()) {
    for (const line of wrap(store, width)) text(center(line, width));
  }
  text(center("*** BALLOON BOOKING ***", width), true);
  text(center(copy === "customer" ? "CUSTOMER COPY" : "STORE COPY", width));
  if (input.reprint) text(center("*** REPRINT ***", width));
  separator();

  text("PICK UP");
  large(formatSlipDate(booking.pickupAtMs, zone));
  large(formatClock(booking.pickupAtMs, zone));
  separator();

  const name = clean(booking.customerName);
  const phone = formatPhone(booking.customerPhone);
  if (copy === "customer") {
    field("Name", name, true);
    field("Phone", phone, true);
  } else {
    large(name);
    large(phone);
  }
  if (booking.note) field("Note", clean(booking.note));
  separator();

  text(
    twoColumns(
      `${"Order".padEnd(FIELD_LABEL_WIDTH)}${clean(booking.orderNo)}`,
      input.soldAtMs === null ? "" : formatDateTime(input.soldAtMs, zone),
      width,
    ),
  );
  text("");
  for (const item of booking.items) {
    text(
      twoColumns(
        `${formatQuantity(item.quantity)} x ${clean(item.name)}`,
        item.lineTotalCents === null ? "" : money(item.lineTotalCents),
        width,
      ),
    );
  }
  separator();
  if (booking.orderTotalCents !== null) {
    text(twoColumns("TOTAL PAID", `$${money(booking.orderTotalCents)}`, width), true);
    text("");
  }

  if (copy === "customer") {
    for (const line of wrap("Please bring this slip when you pick up.", width)) text(line);
    const storePhone = clean(input.storePhone);
    // 没填门店电话就不印这句，免得印出一个空号码。
    if (storePhone) {
      for (const line of wrap(`Need another time? Call ${storePhone}`, width)) text(line);
    }
  } else {
    // 谁充的、谁交给顾客的，手写就行。
    text(width === 42 ? "[ ] Inflated     by ______  at ______" : "[ ] Inflated  by _____ at _____");
    text(width === 42 ? "[ ] Picked up    by ______  at ______" : "[ ] Picked up by _____ at _____");
  }
  separator();

  // 条码是原订单号，退货时可以照常扫。
  if (isReceiptOrderShortCode(booking.orderNo)) {
    lines.push({ kind: "barcode", value: booking.orderNo.trim().toUpperCase() });
  }
  for (const line of wrap(
    `Booked by ${clean(booking.createdByCashierName)}  ${formatDateTime(booking.createdAtMs, zone)}`,
    width,
  )) {
    text(center(line, width));
  }
  text(center("NOT A TAX INVOICE", width));
  return lines;
}

const FIELD_LABEL_WIDTH = 8;
/** 订单条码高度（点）：和销售小票一致。 */
const BARCODE_HEIGHT = 80;

/** 两联放在一个打印任务里，中间切一刀：不会出现只打出一联就被别的小票插队。 */
export function balloonBookingSlipsToEscPosBytes(
  input: BalloonBookingSlipInput,
): Uint8Array {
  const output: number[] = [];
  appendEscPosInitialize(output);
  for (const copy of ["customer", "store"] as const) {
    for (const line of buildBalloonBookingSlip(input, copy)) {
      if (line.kind === "barcode") {
        output.push(...barcodeBytes(line.value, input.paper));
        continue;
      }
      // ESC E 加粗，GS ! 双倍宽高；每行都写全，状态不会串到下一行。
      output.push(
        0x1b, 0x45, line.bold ? 1 : 0,
        0x1d, 0x21, line.large ? 0x11 : 0x00,
        ...encodeEscPosText(line.text),
        0x0a,
      );
    }
    output.push(0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x64, 3, 0x1d, 0x56, 0);
  }
  return Uint8Array.from(output);
}

/** 指令与销售小票的订单条码一致：居中、Code128、下方自己印一行可读短码，最后恢复左对齐。 */
function barcodeBytes(value: string, paper: ReceiptPaper): readonly number[] {
  const encoding = receiptCode128(value);
  const readable = [
    0x1b, 0x61, 1, 0x1b, 0x45, 0, 0x1d, 0x21, 0,
    ...encodeEscPosText(value), 0x0a, 0x1b, 0x61, 0,
  ];
  const moduleWidth = receiptCode128ModuleWidth(encoding, paper, 3);
  if (moduleWidth === null) return readable;
  const payload = encodeEscPosText(encoding.payload);
  return [
    0x1b, 0x61, 1,
    0x1d, 0x68, BARCODE_HEIGHT,
    0x1d, 0x77, moduleWidth,
    0x1d, 0x48, 0,
    0x1d, 0x6b, 73, payload.length, ...payload, 0x0a,
    ...readable,
  ];
}

/** 控制字符会打乱打印机状态：换成空格，压成一行。 */
function clean(value: string): string {
  return value.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, " ").trim();
}

function center(line: string, width: number): string {
  return `${" ".repeat(Math.max(0, Math.floor((width - displayWidth(line)) / 2)))}${line}`;
}

/** 按词换行；单个词比一行还长就硬拆。中文按 2 列算。 */
function wrap(value: string, width: number): readonly string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of value.split(" ")) {
    const candidate = current ? `${current} ${word}` : word;
    if (displayWidth(candidate) <= width) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = "";
    for (const character of word) {
      if (displayWidth(current + character) > width) {
        lines.push(current);
        current = "";
      }
      current += character;
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/** 左右两栏；左边太长就截断，右边的金额、时间始终完整。 */
function twoColumns(left: string, right: string, width: number): string {
  if (!right) return truncate(left, width);
  const room = width - displayWidth(right) - 1;
  const text = truncate(left, room);
  return `${text}${" ".repeat(width - displayWidth(text) - displayWidth(right))}${right}`;
}

function truncate(value: string, width: number): string {
  let text = "";
  for (const character of value) {
    if (displayWidth(text + character) > width) break;
    text += character;
  }
  return text;
}

function money(cents: number): string {
  const absolute = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

function formatQuantity(quantity: number): string {
  return Number.isInteger(quantity)
    ? String(quantity)
    : String(Math.round(quantity * 1000) / 1000);
}

/** 31/12/2026 10:43 AM。 */
function formatDateTime(timeMs: number, zone: string): string {
  const { day, month, year } = parseDateKey(dateKeyOf(timeMs, zone));
  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year} ${formatClock(timeMs, zone)}`;
}
