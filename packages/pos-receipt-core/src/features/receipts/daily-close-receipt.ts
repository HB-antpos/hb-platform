import {
  appendEscPosInitialize,
  encodeEscPosText,
} from "./esc-pos-text-encoding";
import {
  receiptCode128,
  receiptCode128ModuleWidth,
} from "./receipt-code128";
import {
  receiptStoreHeading,
  type ReceiptLocale,
  type ReceiptPaper,
} from "./receipt-document";

import type { CashMovementSummary } from "@hb/pos-domain/core/contracts/cash-movement";
import type { DailyCloseArchive } from "@hb/pos-domain/core/contracts/daily-close";

export const DAILY_CLOSE_RECEIPT_WIDTH = 42;
export const DAILY_CLOSE_RECEIPT_NARROW_WIDTH = 32;

/** 日结条码高度（点）：与 WPF 日结单、销售小票的单号条码同为 80 点。 */
const DAILY_CLOSE_BARCODE_HEIGHT = 80;

type DailyCloseReceiptWidth =
  | typeof DAILY_CLOSE_RECEIPT_NARROW_WIDTH
  | typeof DAILY_CLOSE_RECEIPT_WIDTH;

/**
 * 紧跟在 lines[afterLineIndex]（Archive 行）之后打印的一维条码。
 * lines 是纯文本行（不允许控制字符），GS k 条码指令只能由编码器在这个位置插入，所以单独成字段。
 */
export type DailyCloseReceiptBarcode = Readonly<{
  afterLineIndex: number;
  /** 8 位日结短码（大写十六进制），既是条码内容，也是条码下方印出的可读码。 */
  code: string;
}>;

export type DailyCloseReceiptDocument = Readonly<{
  lines: readonly string[];
  paper: ReceiptPaper;
  width: DailyCloseReceiptWidth;
  /** 需要加粗打印的行下标（营业日期、核对提示等）；缺省表示全部正常字重。 */
  emphasizedLines?: readonly number[];
  /** 缺省表示不印条码，字节输出与加条码之前逐字节一致（现金存取回单也复用同一个编码器）。 */
  barcode?: DailyCloseReceiptBarcode | undefined;
}>;

export type DailyCloseReceiptInput = Readonly<{
  archive: DailyCloseArchive;
  locale: ReceiptLocale;
  paper: ReceiptPaper;
  reprint: boolean;
  brandName?: string | undefined;
  storeName: string;
  returnPolicy?: string | undefined;
  /**
   * 本期现金存入 / 取出按原因码的明细（来自 summarizePeriod 的 byReason）。
   * 存档只保存合计，所以明细行由调用方提供；缺省或与存档合计对不上时只打合计，不打可能误导的明细。
   */
  cashMovementByReason?: CashMovementSummary["byReason"] | undefined;
  /**
   * 为 true 时 Archive 行改印 8 位日结短码，并在其下新增 Code128 条码（日结单与现金单都带）。
   * 缺省 / false 保持原样（印完整 closeId、不印条码），手持端未传，所以不受影响。
   * closeId 不是标准 GUID（历史迁入记录）时无法取出可靠的短码，同样保持原文字、不印条码。
   */
  archiveBarcode?: boolean | undefined;
}>;

/**
 * 日结短码：closeId 去横杠后是 32 位十六进制才取前 8 位并转大写；否则返回 null，由调用方保持原文字。
 * 口径与 WPF 日结小票 `ShortArchiveId`（GUID 前 8 位）、Web 后台 `shortGuid`（#A3F29C01）一致；
 * 注意订单短码取的是末 8 位，不要混用。
 */
export function dailyCloseShortCode(closeId: string): string | null {
  const hex = closeId.trim().replaceAll("-", "");
  return /^[0-9a-f]{32}$/iu.test(hex) ? hex.slice(0, 8).toUpperCase() : null;
}

const DENOMINATION_LABELS = new Map<number, string>([
  [10_000, "$100"],
  [5_000, "$50"],
  [2_000, "$20"],
  [1_000, "$10"],
  [500, "$5"],
  [200, "$2"],
  [100, "$1"],
  [50, "50c"],
  [20, "20c"],
  [10, "10c"],
  [5, "5c"],
]);

export function buildDailyCloseReceipt(
  input: DailyCloseReceiptInput,
): DailyCloseReceiptDocument {
  const zh = input.locale === "zh-CN";
  const width = receiptWidth(input.paper);
  const lines: string[] = [];
  const emphasized: number[] = [];
  appendCentered(
    lines,
    receiptStoreHeading(
      input.brandName ?? "",
      input.storeName,
      input.archive.storeCode,
    ),
    width,
  );
  appendCentered(
    lines,
    zh ? "日结 / DAILY CLOSE" : "DAILY CLOSE / 日结",
    width,
  );
  if (input.reprint) {
    appendCentered(
      lines,
      zh ? "*** 补打 / REPRINT ***" : "*** REPRINT / 补打 ***",
      width,
    );
  }
  appendBusinessDateBlock(lines, emphasized, input.archive, zh, width);
  appendWrapped(
    lines,
    `${zh ? "门店/Store" : "Store"}: ${storeDisplay(
      input.storeName,
      input.archive.storeCode,
    )}`,
    width,
  );
  appendWrapped(
    lines,
    `${zh ? "终端/Terminal" : "Terminal"}: ${cleanText(input.archive.deviceCode)}`,
    width,
  );
  appendWrapped(
    lines,
    `${zh ? "收银员/Cashier" : "Cashier"}: ${cleanText(input.archive.savedCashierName)}`,
    width,
  );
  lines.push(separator(width));
  const tenderWidths = width === DAILY_CLOSE_RECEIPT_NARROW_WIDTH
    ? [8, 8, 8, 8]
    : [12, 10, 10, 10];
  lines.push(
    columns(
      [
        zh ? "方式" : "METHOD",
        zh ? "销售" : "SALES",
        zh ? "退款" : "REFUND",
        zh ? "净额" : "NET",
      ],
      tenderWidths,
    ),
  );
  for (const method of ["cash", "card", "voucher"] as const) {
    const tender = input.archive.tenders.find(
      (candidate) => candidate.method === method,
    );
    if (!tender) {
      throw new TypeError("Daily close receipt requires all tender methods.");
    }
    lines.push(
      columns(
        [
          tenderLabel(method, zh),
          money(tender.salesCents),
          money(tender.refundCents),
          money(tender.netCents),
        ],
        tenderWidths,
      ),
    );
  }
  appendInstallmentBlock(lines, input.archive, zh, width, tenderWidths);
  lines.push(separator(width));
  lines.push(
    twoColumns(
      zh ? "订单数/Orders" : "Orders",
      String(input.archive.orderCount),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "退货数量/Return Qty" : "Return Qty",
      input.archive.returnQuantity,
      width,
    ),
  );
  // 现金进位（5 分进位）单独一行：Cash 行是订单精确金额，Expected = Cash 净额 + 进位（对齐 WPF #914）。
  lines.push(
    twoColumns(
      zh ? "现金进位/Rounding" : "Cash Rounding",
      signedMoney(input.archive.cashRoundingCents),
      width,
    ),
  );
  appendCashMovementBlock(lines, input.archive, input.cashMovementByReason, zh, width);
  lines.push(
    twoColumns(
      zh ? "应有现金/Expected" : "Expected Cash",
      money(input.archive.expectedCashCents),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "实点现金/Counted" : "Counted Cash",
      money(input.archive.countedCashCents),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "差额/Variance" : "Variance",
      signedMoney(input.archive.varianceCents),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "纸币/Notes" : "Notes",
      money(input.archive.notesSubtotalCents),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "硬币/Coins" : "Coins",
      money(input.archive.coinsSubtotalCents),
      width,
    ),
  );
  lines.push(separator(width));
  lines.push(zh ? "面额明细 / DENOMINATIONS" : "DENOMINATIONS / 面额明细");
  appendDenominationLines(lines, input.archive, width);
  lines.push(separator(width));
  const barcode = appendArchiveIdentity(lines, input, zh, width);
  const returnPolicy = normalizedReturnPolicy(input.returnPolicy);
  if (returnPolicy) {
    lines.push(separator(width));
    lines.push(zh ? "退款与退货" : "Refunds and returns");
    for (const policyLine of returnPolicy.split("\n")) {
      appendWrapped(lines, policyLine.replaceAll("\t", " "), width);
    }
  }

  return Object.freeze({
    lines: Object.freeze(lines),
    paper: input.paper,
    width,
    emphasizedLines: Object.freeze(emphasized),
    ...(barcode ? { barcode } : {}),
  });
}

/**
 * 现金单（对齐 WPF）：点钞面额明细、纸币/硬币合计，加应有 / 实点 / 长短款三行对账，单独出一张纸随现金封存交接；
 * 不含销售汇总。日结单打完驱动会自动切纸，现金单作为第二个打印任务下发。
 */
export function buildDailyCloseCashSlip(
  input: DailyCloseReceiptInput,
): DailyCloseReceiptDocument {
  const zh = input.locale === "zh-CN";
  const width = receiptWidth(input.paper);
  const lines: string[] = [];
  const emphasized: number[] = [];
  appendCentered(
    lines,
    receiptStoreHeading(
      input.brandName ?? "",
      input.storeName,
      input.archive.storeCode,
    ),
    width,
  );
  appendCentered(
    lines,
    zh ? "日结现金单 / CASH SLIP" : "DAILY CLOSE CASH SLIP / 现金单",
    width,
  );
  if (input.reprint) {
    appendCentered(
      lines,
      zh ? "*** 补打 / REPRINT ***" : "*** REPRINT / 补打 ***",
      width,
    );
  }
  appendBusinessDateBlock(lines, emphasized, input.archive, zh, width);
  appendWrapped(
    lines,
    `${zh ? "门店/Store" : "Store"}: ${storeDisplay(
      input.storeName,
      input.archive.storeCode,
    )}`,
    width,
  );
  appendWrapped(
    lines,
    `${zh ? "终端/Terminal" : "Terminal"}: ${cleanText(input.archive.deviceCode)}`,
    width,
  );
  const barcode = appendArchiveIdentity(lines, input, zh, width);
  lines.push(separator(width));
  lines.push(zh ? "面额明细 / DENOMINATIONS" : "DENOMINATIONS / 面额明细");
  appendDenominationLines(lines, input.archive, width);
  lines.push(
    twoColumns(
      zh ? "纸币/Notes" : "Notes",
      money(input.archive.notesSubtotalCents),
      width,
    ),
  );
  lines.push(
    twoColumns(
      zh ? "硬币/Coins" : "Coins",
      money(input.archive.coinsSubtotalCents),
      width,
    ),
  );
  lines.push(separator(width));
  lines.push(
    twoColumns(
      zh ? "应有现金/Expected" : "Cash Expected",
      money(input.archive.expectedCashCents),
      width,
    ),
  );
  emphasized.push(lines.length);
  lines.push(
    twoColumns(
      zh ? "实点现金/Cash Counted" : "Cash Counted",
      money(input.archive.countedCashCents),
      width,
    ),
  );
  // 差额直接取存档值，与日结单同源；平账也照印 $0.00，说明已经对过账。
  emphasized.push(lines.length);
  lines.push(
    twoColumns(
      cashVarianceLabel(input.archive.varianceCents, zh),
      signedMoney(input.archive.varianceCents),
      width,
    ),
  );
  lines.push(separator(width));
  emphasized.push(lines.length);
  appendCentered(lines, "KEEP THIS SLIP", width);
  emphasized.push(lines.length);
  appendCentered(lines, "WITH THE CASH", width);
  if (zh) appendCentered(lines, "请随现金一同保存", width);
  lines.push("");
  lines.push(signatureLine(zh ? "点钞人/Counted by: " : "Counted by: ", width));
  lines.push("");
  lines.push(signatureLine(zh ? "复核人/Checked by: " : "Checked by: ", width));

  return Object.freeze({
    lines: Object.freeze(lines),
    paper: input.paper,
    width,
    emphasizedLines: Object.freeze(emphasized),
    ...(barcode ? { barcode } : {}),
  });
}

/**
 * Archive 行：开启 archiveBarcode 且 closeId 是标准 GUID 时，印 8 位短码并返回紧随其后的条码；
 * 其余情况（未开启、历史非 GUID 的 closeId）保持原样印完整 closeId，不印条码，不凭空造码。
 */
function appendArchiveIdentity(
  lines: string[],
  input: DailyCloseReceiptInput,
  zh: boolean,
  width: DailyCloseReceiptWidth,
): DailyCloseReceiptBarcode | undefined {
  const label = zh ? "归档/Archive" : "Archive";
  const shortCode =
    input.archiveBarcode === true
      ? dailyCloseShortCode(input.archive.closeId)
      : null;
  if (shortCode === null) {
    appendWrapped(lines, `${label}: ${cleanText(input.archive.closeId)}`, width);
    return undefined;
  }
  appendWrapped(lines, `${label}: ${shortCode}`, width);
  return Object.freeze({ afterLineIndex: lines.length - 1, code: shortCode });
}

export function dailyCloseReceiptToEscPosBytes(
  document: DailyCloseReceiptDocument,
): Uint8Array {
  const expectedWidth = receiptWidth(document.paper);
  if (
    document.width !== expectedWidth ||
    (document.paper !== "58mm" && document.paper !== "80mm") ||
    document.lines.length === 0 ||
    document.lines.length > 1_000
  ) {
    throw new TypeError("Daily close receipt document is invalid.");
  }
  const barcodeBytes = dailyCloseBarcodeBytes(document);
  const output: number[] = [];
  appendEscPosInitialize(output);
  const emphasized = new Set(document.emphasizedLines ?? []);
  for (const [index, line] of document.lines.entries()) {
    if (
      typeof line !== "string" ||
      /[\u0000-\u0009\u000b-\u001f\u007f]/u.test(line) ||
      dailyCloseReceiptDisplayWidth(line) > document.width
    ) {
      throw new TypeError("Daily close receipt line is invalid.");
    }
    // ESC E n：营业日期、核对提示、实盘金额等加粗行；其余行显式关闭加粗，避免状态串到下一行。
    output.push(0x1b, 0x45, emphasized.has(index) ? 1 : 0);
    output.push(...encodeEscPosText(line), 0x0a);
    // 条码紧跟 Archive 行；条码指令内部会居中，结束时必须恢复左对齐，否则后面整张单都会居中。
    if (barcodeBytes && index === document.barcode?.afterLineIndex) {
      output.push(...barcodeBytes);
    }
  }
  output.push(0x1b, 0x45, 0x00, 0x1b, 0x64, 0x03, 0x1d, 0x56, 0x00);
  if (output.length > 256 * 1_024) {
    throw new RangeError("Daily close receipt is too large.");
  }
  return Uint8Array.from(output);
}

/**
 * 日结条码的 ESC/POS 字节；没有条码、或当前纸宽放不下时返回 null（静默省略，不影响出纸）。
 * 指令序列与销售小票的订单条码一致：ESC a 1 居中；GS h 高度；GS w 模块宽；GS H 0 不用打印机自带的可读码；
 * GS k 73 Code128（Function B）；条码下方自己再印一行居中的可读短码，不依赖各机型 HRI 字体与位置；最后 ESC a 0 恢复左对齐。
 */
function dailyCloseBarcodeBytes(
  document: DailyCloseReceiptDocument,
): number[] | null {
  const barcode = document.barcode;
  if (barcode === undefined) return null;
  if (
    !/^[0-9A-F]{8}$/u.test(barcode.code) ||
    !Number.isInteger(barcode.afterLineIndex) ||
    barcode.afterLineIndex < 0 ||
    barcode.afterLineIndex >= document.lines.length
  ) {
    throw new TypeError("Daily close receipt barcode is invalid.");
  }
  const encoding = receiptCode128(barcode.code);
  // 80mm 首选 3 点模块宽（更容易扫），放不下（58mm）退到 2 点；仍放不下返回 null，整条条码省略。
  const moduleWidth = receiptCode128ModuleWidth(encoding, document.paper, 3);
  if (moduleWidth === null) return null;
  const payload = encodeEscPosText(encoding.payload);
  return [
    0x1b, 0x61, 1,
    0x1d, 0x68, DAILY_CLOSE_BARCODE_HEIGHT,
    0x1d, 0x77, moduleWidth,
    0x1d, 0x48, 0,
    0x1d, 0x6b, 73, payload.length, ...payload, 0x0a,
    0x1b, 0x61, 1, 0x1b, 0x45, 0, ...encodeEscPosText(barcode.code), 0x0a,
    0x1b, 0x61, 0,
  ];
}

export function dailyCloseReceiptDisplayWidth(value: string): number {
  return [...value].reduce(
    (width, character) => width + (isWide(character) ? 2 : 1),
    0,
  );
}

/**
 * 分期（Lay-by）区块（对齐 WPF #1196）：分期收款不属于销售订单，所以不混进上面的支付方式表，单列：
 * 销售列是收到的定金与续付，退款列是取消分期的退款。没有分期付款时整块不出现，小票与之前逐字节一致。
 * 应有现金 = 现金行 + 这里的分期现金净额 + 现金进位，所以有分期时必须让收银员看到这块，才对得上账。
 */
function appendInstallmentBlock(
  lines: string[],
  archive: DailyCloseArchive,
  zh: boolean,
  width: DailyCloseReceiptWidth,
  tenderWidths: readonly number[],
): void {
  if (archive.installmentPaymentCount <= 0) return;
  lines.push(separator(width));
  lines.push(
    twoColumns(
      zh ? "分期付款笔数/Lay-by Payments" : "Lay-by Payments",
      String(archive.installmentPaymentCount),
      width,
    ),
  );
  let netCents = 0;
  for (const method of ["cash", "card", "voucher"] as const) {
    const payment = archive.installmentPayments.find(
      (candidate) => candidate.method === method,
    );
    if (!payment) {
      throw new TypeError("Daily close receipt requires all installment methods.");
    }
    netCents += payment.netCents;
    lines.push(
      columns(
        [
          installmentLabel(method, zh),
          money(payment.salesCents),
          money(payment.refundCents),
          money(payment.netCents),
        ],
        tenderWidths,
      ),
    );
  }
  lines.push(
    twoColumns(zh ? "分期净额/Lay-by Net" : "Lay-by Net", money(netCents), width),
  );
}

/**
 * 现金存入 / 取出（Cash In / Out）区块：应有现金 = 现金净额 + 进位 + 存入 − 取出，
 * 有存入或取出时必须让收银员看到这两项，才对得上账。没有任何记录时整段不打，小票与之前逐字节一致。
 * 明细行（Change top-up / Other cash in、Safe drop / Paid out）只在调用方给了明细、
 * 且与存档合计一致时才打印。
 */
function appendCashMovementBlock(
  lines: string[],
  archive: DailyCloseArchive,
  byReason: CashMovementSummary["byReason"] | undefined,
  zh: boolean,
  width: DailyCloseReceiptWidth,
): void {
  if (archive.cashInCents <= 0 && archive.cashOutCents <= 0) return;
  const consistent =
    byReason !== undefined &&
    byReason.ChangeTopUp + byReason.OtherIn === archive.cashInCents &&
    byReason.SafeDrop + byReason.PaidOut === archive.cashOutCents;
  lines.push(
    twoColumns(zh ? "现金存入/Cash In" : "Cash In", money(archive.cashInCents), width),
  );
  if (consistent) {
    lines.push(
      twoColumns(
        zh ? "  补零钱/Change top-up" : "  Change top-up",
        money(byReason.ChangeTopUp),
        width,
      ),
    );
    lines.push(
      twoColumns(
        zh ? "  其他存入/Other cash in" : "  Other cash in",
        money(byReason.OtherIn),
        width,
      ),
    );
  }
  lines.push(
    twoColumns(zh ? "现金取出/Cash Out" : "Cash Out", money(archive.cashOutCents), width),
  );
  if (consistent) {
    lines.push(
      twoColumns(
        zh ? "  交店长/Safe drop" : "  Safe drop",
        money(byReason.SafeDrop),
        width,
      ),
    );
    lines.push(
      twoColumns(
        zh ? "  现金支出/Paid out" : "  Paid out",
        money(byReason.PaidOut),
        width,
      ),
    );
  }
}

/** 每种面额一行：面额、张数/枚数、小计。日结单与现金单共用。 */
function appendDenominationLines(
  lines: string[],
  archive: DailyCloseArchive,
  width: DailyCloseReceiptWidth,
): void {
  const denominationWidths = width === DAILY_CLOSE_RECEIPT_NARROW_WIDTH
    ? [8, 8, 16]
    : [12, 10, 20];
  for (const denomination of archive.denominations) {
    const label = DENOMINATION_LABELS.get(denomination.denominationCents);
    if (!label) {
      throw new TypeError("Daily close receipt denomination is invalid.");
    }
    lines.push(
      columns(
        [
          label,
          `x${denomination.quantity}`,
          money(denomination.subtotalCents),
        ],
        denominationWidths,
      ),
    );
  }
}

/**
 * 营业日期单独成块并加粗（对齐 WPF #478）；保存当天（设备本地日期）与营业日期不一致时追加核对提示，
 * 例如隔夜未重启按旧日期日结，店长一眼就能发现。
 */
function appendBusinessDateBlock(
  lines: string[],
  emphasized: number[],
  archive: DailyCloseArchive,
  zh: boolean,
  width: DailyCloseReceiptWidth,
): void {
  lines.push(separator(width));
  appendCentered(lines, zh ? "营业日期 / BUSINESS DATE" : "BUSINESS DATE", width);
  emphasized.push(lines.length);
  appendCentered(lines, formatBusinessDate(archive.businessDate), width);
  const savedDate = localDateKey(archive.savedAtIso);
  if (savedDate !== null && savedDate !== archive.businessDate) {
    emphasized.push(lines.length);
    appendCentered(lines, zh ? "** 请核对日期 / CHECK DATE **" : "** CHECK DATE **", width);
    appendCentered(
      lines,
      zh
        ? `保存于 ${savedDate}，不是营业日期`
        : `Saved on ${savedDate}, not the business date`,
      width,
    );
  }
  lines.push(separator(width));
}

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** yyyy-MM-dd + 星期缩写；日期不合法时原样返回，不抛错阻断打印。 */
function formatBusinessDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return cleanText(value);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return `${value} ${WEEKDAY_LABELS[date.getUTCDay()] ?? ""}`.trim();
}

/** 保存时间转设备本地日期（yyyy-MM-dd）；时间非法返回 null（不提示）。 */
function localDateKey(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 签名栏：标签后用下划线补满当前纸宽（58mm 与 80mm 都不超宽）。 */
function signatureLine(label: string, width: DailyCloseReceiptWidth): string {
  return `${label}${"_".repeat(Math.max(4, width - dailyCloseReceiptDisplayWidth(label)))}`;
}

function appendCentered(
  lines: string[],
  value: string,
  width: DailyCloseReceiptWidth,
): void {
  for (const line of wrap(value, width)) {
    const padding = Math.max(
      0,
      Math.floor(
        (width - dailyCloseReceiptDisplayWidth(line)) / 2,
      ),
    );
    lines.push(`${" ".repeat(padding)}${line}`);
  }
}

function appendWrapped(
  lines: string[],
  value: string,
  width: DailyCloseReceiptWidth,
): void {
  lines.push(...wrap(value, width));
}

function wrap(
  value: string,
  width: DailyCloseReceiptWidth,
): readonly string[] {
  const result: string[] = [];
  let current = "";
  for (const character of [...cleanText(value)]) {
    if (
      dailyCloseReceiptDisplayWidth(current) +
        dailyCloseReceiptDisplayWidth(character) >
      width
    ) {
      result.push(current);
      current = "";
    }
    current += character;
  }
  if (current || result.length === 0) result.push(current);
  return result;
}

function columns(values: readonly string[], widths: readonly number[]): string {
  if (values.length !== widths.length) {
    throw new TypeError("Daily close receipt columns are invalid.");
  }
  return values
    .map((value, index) => {
      const width = widths[index] ?? 0;
      const fitted = trimToWidth(value, width);
      return index === 0
        ? padRight(fitted, width)
        : padLeft(fitted, width);
    })
    .join("");
}

function twoColumns(
  left: string,
  right: string,
  width: DailyCloseReceiptWidth,
): string {
  const fittedRight = trimToWidth(
    right,
    width === DAILY_CLOSE_RECEIPT_NARROW_WIDTH ? 10 : 14,
  );
  const leftWidth =
    width -
    dailyCloseReceiptDisplayWidth(fittedRight) -
    1;
  const fittedLeft = trimToWidth(left, leftWidth);
  return `${fittedLeft}${" ".repeat(
    width -
      dailyCloseReceiptDisplayWidth(fittedLeft) -
      dailyCloseReceiptDisplayWidth(fittedRight),
  )}${fittedRight}`;
}

function padLeft(value: string, width: number): string {
  return `${" ".repeat(
    Math.max(0, width - dailyCloseReceiptDisplayWidth(value)),
  )}${value}`;
}

function padRight(value: string, width: number): string {
  return `${value}${" ".repeat(
    Math.max(0, width - dailyCloseReceiptDisplayWidth(value)),
  )}`;
}

function trimToWidth(value: string, width: number): string {
  let result = "";
  for (const character of [...cleanText(value)]) {
    if (
      dailyCloseReceiptDisplayWidth(result) +
        dailyCloseReceiptDisplayWidth(character) >
      width
    ) {
      break;
    }
    result += character;
  }
  return result;
}

function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

function normalizedReturnPolicy(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (
    value.length > 500 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value)
  ) {
    throw new TypeError("Daily close return policy is invalid.");
  }
  const normalized = value.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();
  return normalized || null;
}

function storeDisplay(storeName: string, storeCode: string): string {
  const name = cleanText(storeName);
  const code = cleanText(storeCode);
  return !name || name.toLocaleLowerCase() === code.toLocaleLowerCase()
    ? code
    : `${name} (${code})`;
}

function separator(width: DailyCloseReceiptWidth): string {
  return "-".repeat(width);
}

function receiptWidth(paper: ReceiptPaper): DailyCloseReceiptWidth {
  return paper === "58mm"
    ? DAILY_CLOSE_RECEIPT_NARROW_WIDTH
    : DAILY_CLOSE_RECEIPT_WIDTH;
}

function tenderLabel(
  method: "cash" | "card" | "voucher",
  zh: boolean,
): string {
  if (!zh) {
    return { cash: "Cash", card: "Card", voucher: "Voucher" }[method];
  }
  return { cash: "现金", card: "银行卡", voucher: "代金券" }[method];
}

/**
 * 长短款标签：负为短款、正为长款、0 为平账。热敏纸没有颜色，靠文字加正负号区分；
 * 状态写在左侧标签而不是金额列：58mm 的金额列只有 10 格，拼在一起会截断金额。
 */
function cashVarianceLabel(varianceCents: number, zh: boolean): string {
  if (varianceCents < 0) return zh ? "短款/Cash Short" : "CASH SHORT";
  if (varianceCents > 0) return zh ? "长款/Cash Over" : "CASH OVER";
  return zh ? "平账/Cash Balanced" : "CASH BALANCED";
}

/** 分期行的方式标签；58mm 首列只有 8 格，过长由 columns 按宽度截断。 */
function installmentLabel(
  method: "cash" | "card" | "voucher",
  zh: boolean,
): string {
  if (!zh) {
    return { cash: "LB Cash", card: "LB Card", voucher: "LB Voucher" }[method];
  }
  return { cash: "分期现金", card: "分期刷卡", voucher: "分期代金券" }[method];
}

function money(cents: number): string {
  const value = assertCents(cents);
  const sign = value < 0 ? "-" : "";
  const absolute = Math.abs(value);
  return `${sign}$${Math.floor(absolute / 100)}.${String(
    absolute % 100,
  ).padStart(2, "0")}`;
}

function signedMoney(cents: number): string {
  return cents > 0 ? `+${money(cents)}` : money(cents);
}

function assertCents(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError("Daily close receipt amount must use integer cents.");
  }
  return value;
}

function isWide(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint >= 0x2e80 ||
      codePoint >= 0x1f300)
  );
}
