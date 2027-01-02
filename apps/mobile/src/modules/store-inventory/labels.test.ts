// 界面上的句子：用真正的 i18next 加中英文案跑，单复数、漏传的参数都测得到。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import commonEn from "@/locales/en/common.json";
import en from "@/locales/en/screens/storeInventory.json";
import commonZh from "@/locales/zh/common.json";
import zh from "@/locales/zh/screens/storeInventory.json";
import {
  adjustKindLabel,
  adjustReasonLabel,
  asOfLabel,
  cartonsLabel,
  childName,
  coverLabel,
  dateLabel,
  dayLabel,
  documentDateLabel,
  documentLine,
  documentTitle,
  forecastGapLabel,
  itemLine,
  methodLabel,
  momentLabel,
  movementDocumentLabel,
  movementLabel,
  movementOperatorLabel,
  movementReasonLabel,
  paceLine,
  receiptActionLabel,
  receiptHint,
  receiptStatusLabel,
  receivedCardLine,
  receivedLine,
  retiredLabel,
  reversedLabel,
  sourceLabel,
  stepLabel,
  stepNote,
  stockFilterLabel,
  stockSortLabel,
  structureLabel,
  supplierLabel,
  ticketLabel,
  totalNote,
  undoneLabel,
  undoReasonLabel,
  type Tr,
} from "./labels";
import { ADJUSTMENT_REASONS, STOCK_LIST_FILTERS, STOCK_SORTS } from "./logic";
import { childOf, documentOf, itemOf, TODAY } from "./test-data";
import type { AdjustmentKind, StockCountInfo, StockMovement, StockStep } from "./types";

function translateOf(lng: "zh" | "en"): Tr {
  const i18n = createInstance();
  void i18n.init({
    lng,
    resources: { zh: { storeInventory: zh, common: commonZh }, en: { storeInventory: en, common: commonEn } },
    ns: ["storeInventory", "common"],
    defaultNS: "storeInventory",
    interpolation: { escapeValue: false },
  });
  return (key, options) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");

test("时间：今天的写「今天」，更早的写日期", () => {
  assert.equal(momentLabel("2027-01-01T11:06:00", TODAY, t), "今天 11:06");
  assert.equal(momentLabel("2026-12-28T11:06:00", TODAY, t), "12-28 11:06");
  assert.equal(dayLabel("2027-01-01T00:00:00", TODAY, tEn), "Today");
  assert.equal(asOfLabel("2027-01-01T14:30:00", TODAY, t), "截至 14:30");
  assert.equal(asOfLabel("2026-12-31T22:55:00", TODAY, t), "截至 12-31 22:55", "隔了一天的要写日期");
  assert.equal(asOfLabel(undefined, TODAY, t), null, "刚启用、还没算完");
});

test("日期按字面切，不做时区换算；英文写月份的名字，离今天快一年的才带年份", () => {
  assert.equal(dateLabel("2026-12-28T23:59:00", TODAY, t), "12-28");
  assert.equal(dateLabel("2026-01-05", TODAY, t), "2026-01-05");
  assert.equal(dateLabel(undefined, TODAY, t), "—");
  // 澳洲习惯日在前：写 01-05 会被看成 5 月 1 日。
  assert.equal(dateLabel("2027-01-05", TODAY, tEn), "5 Jan");
  assert.equal(dateLabel("2026-01-05", TODAY, tEn), "5 Jan 2026");
  assert.equal(momentLabel("2026-12-28T11:06:00", TODAY, tEn), "28 Dec 11:06");
  for (let month = 1; month <= 12; month += 1) {
    const day = `2027-${String(month).padStart(2, "0")}-09`;
    assert.match(dateLabel(day, "2027-06-15", tEn), /^9 [A-Z][a-z]{2}$/, day);
  }
});

test("商品第二行：货号 · 供应商名称 · 结构；供应商不写编码，仓库的货写「仓库」", () => {
  const set = itemOf("SET", {
    itemNumber: "KI093120", supplierCode: "112", supplierName: "Demo Supplier", children: [childOf("a"), childOf("b"), childOf("c")],
  });
  assert.equal(itemLine(set, t), "KI093120 · 套装 3 个子项 · Demo Supplier");
  assert.equal(itemLine(set, tEn), "KI093120 · Set of 3 items · Demo Supplier");
  const shared = itemOf("M", { barcode: "941", supplierCode: "200", supplierName: "HB WAREHOUSE", barcodeCount: 3 });
  assert.equal(itemLine(shared, t), "941 · 3 个码共用 · 仓库");
  assert.equal(structureLabel(itemOf("P"), t), null, "普通商品不写结构");
  const retired = childOf("d", { isActive: false });
  assert.equal(structureLabel({ ...set, children: [...set.children, retired] }, t), "套装 3 个子项", "停用的子项在下面另外列，不算在内");
  assert.equal(supplierLabel("112", undefined, t), null, "没有名称就不写，不拿编码顶替");
});

test("来源：实盘带日期，预测分较可信和参考", () => {
  const label = (patch: Parameters<typeof sourceLabel>[0]) => sourceLabel(patch, TODAY, t);
  assert.equal(label({ source: "counted", lastCountedAt: "2026-12-28T09:00:00" }), "实盘 12-28");
  assert.equal(label({ source: "counted" }), "实盘");
  assert.equal(label({ source: "accumulated" }), "入库累计");
  assert.equal(label({ source: "predicted", confidence: "credible" }), "预测 · 较可信");
  assert.equal(label({ source: "predicted", confidence: "reference" }), "预测 · 参考");
  assert.equal(label({ source: "none" }), "无库存数据");
});

test("商品第三行：日均和还能卖几天；没有库存数据的只写销量；卖超的不再写「没货」", () => {
  const selling = itemOf("P", { quantity: 20, averageDailySales: 1.26, sales28Days: 35, daysOfCover: 15.9 });
  assert.equal(paceLine(selling, t), "日均 1.3 · 还能卖 15 天");
  assert.equal(paceLine({ ...selling, daysOfCover: 1.2 }, tEn), "1.3 a day · 1 day left");
  assert.equal(paceLine({ ...selling, daysOfCover: 2.9 }, tEn), "1.3 a day · 2 days left");
  assert.equal(paceLine({ ...selling, quantity: 0, daysOfCover: 0 }, t), "日均 1.3 · 没货");
  assert.equal(paceLine({ ...selling, quantity: -4, daysOfCover: 0, isOversold: true }, t), "日均 1.3");
  assert.equal(paceLine(itemOf("P", { quantity: 5 }), t), "近 28 天没卖过");
  assert.equal(
    paceLine(itemOf("P", { source: "none", sales28Days: 1234, averageDailySales: 44.07 }), t),
    "近 28 天卖了 1,234 件 · 日均 44.1",
  );
  assert.equal(coverLabel({}, t), null);
  assert.equal(childName({ itemNumber: "KI093120-02", barcode: "941" }), "KI093120-02");
  assert.equal(childName({ barcode: "941" }), "941");
  assert.equal(childName({}), "—");
});

test("怎么算出来的：每一步的说法和结余", () => {
  const step = (patch: Partial<StockStep>): StockStep =>
    ({ kind: "sales", date: "2026-11-02", quantity: -20, balance: 4, resetToZero: false, ...patch });
  const label = (patch: Partial<StockStep>) => stepLabel(step(patch), TODAY, t);
  assert.equal(label({ kind: "start" }), "11-02 启用，从 0 开始");
  assert.equal(label({ kind: "receipt" }), "11-02 进货");
  assert.equal(label({ kind: "out" }), "11-02 退货等减少");
  assert.equal(label({ kind: "out", quantity: 6 }), "11-02 其它入库等增加", "这一步是净数，其它入库多的那天是加");
  assert.equal(label({ through: "2026-12-01" }), "11-02 到 12-01 卖出");
  assert.equal(label({ through: "2026-11-02" }), "11-02 卖出");
  assert.equal(label({}), "11-02 卖出", "接口没给到哪天就按当天");
  assert.equal(label({ through: TODAY }), "11-02 到今天卖出");
  assert.equal(label({ date: TODAY, through: TODAY }), "今天卖出");
  assert.equal(stepNote(step({}), false, "accumulated", t), "结余 4");
  assert.equal(stepNote(step({}), false, "predicted", t), "结余 ≈4", "预测的结余也是估的");
  assert.equal(stepNote(step({}), true, "predicted", t), null, "最后一步的结余就是下面的合计");
  assert.equal(stepNote(step({ kind: "receipt" }), false, "predicted", t), null);
  assert.equal(
    stepNote(step({ balance: -4, resetToZero: true }), true, "predicted", t),
    "结余 ≈−4，按 0 接着算",
    "卖超归零的最后一步也要写清楚",
  );
});

test("盘过的从盘点那一步算起：写清楚这个数是怎么凑出来的", () => {
  const count: StockCountInfo = {
    countGuid: "c", areaName: "过道 3", countedAt: `${TODAY}T14:32:08.123`, countedByName: "Emma",
    shelfQuantity: 10, boxQuantity: 24, otherAreas: [], countedQuantity: 34, soldBefore: 1,
  };
  const step = (patch: Partial<StockCountInfo> = {}): StockStep =>
    ({ kind: "count", date: TODAY, quantity: 34, balance: 34, resetToZero: false, count: { ...count, ...patch } });
  const area = (remaining: number) => ({ areaGuid: "a", countedAt: TODAY, countedQuantity: 9, soldQuantity: 0, movedQuantity: 0, remaining });
  assert.equal(stepLabel(step(), TODAY, t), "14:32 盘点：货架 10 ＋ 存放的箱 24");
  assert.equal(stepLabel(step({ boxQuantity: 0, otherAreas: [area(3), area(2)] }), TODAY, t), "14:32 盘点：货架 10 ＋ 其它区域 5");
  assert.equal(stepLabel(step({ shelfQuantity: 0, boxQuantity: 0, otherAreas: [area(0)] }), TODAY, t), "14:32 盘点：货架 0", "没有的那几项不写");
  assert.equal(stepLabel(step({ countedAt: "2026-12-28T09:05:00", boxQuantity: 0 }), TODAY, t), "12-28 09:05 盘点：货架 10");
  assert.equal(stepLabel(step(), TODAY, tEn), "Counted 14:32: shelf 10 + stored cartons 24");
  assert.equal(stepNote(step(), false, "counted", t), null, "右边写的就是结余");

  const counted = itemOf("P", { source: "counted" });
  assert.equal(totalNote(counted, [step()], t), "盘点之前当天卖过 1 件，已经不在货架上，不再扣");
  assert.equal(totalNote(counted, [step({ soldBefore: 0 })], t), null);
  assert.equal(forecastGapLabel(38, 34, t), "多估 4");
  assert.equal(forecastGapLabel(30.5, 34, t), "少估 3.5");
  assert.equal(forecastGapLabel(34, 34, t), "和实盘一样");
});

test("合计下面那句：预测有几次进货、多可信", () => {
  const receipts = [1, 2, 3].map((): StockStep => ({ kind: "receipt", date: TODAY, quantity: 24, balance: 24, resetToZero: false }));
  assert.equal(totalNote(itemOf("P", { source: "predicted", confidence: "credible" }), receipts, t), "半年内有 3 次进货：较可信");
  assert.equal(totalNote(itemOf("P", { source: "predicted", confidence: "reference" }), receipts.slice(0, 1), t), "半年内只有 1 次进货：只作参考");
  assert.equal(totalNote(itemOf("P"), receipts, t), "从启用那天起按入库累加");
  assert.equal(totalNote(itemOf("P", { source: "counted" }), receipts, t), null);
});

test("已停用的子项单独列出来，预测的带「≈」", () => {
  const children = [
    childOf("a", { itemNumber: "A-01", quantity: 5 }),
    childOf("b", { itemNumber: "A-02", quantity: 3, isActive: false }),
    childOf("c", { itemNumber: "A-03", quantity: 2, source: "predicted", isActive: false }),
  ];
  assert.equal(retiredLabel(children, t), "已停用的子项，库存留着、不再计算：A-02 3 · A-03 ≈2");
  assert.equal(retiredLabel(children.slice(0, 1), t), null);
});

test("流水：单据、销售、撤销，谁入的", () => {
  const movement = (patch: Partial<StockMovement>): StockMovement =>
    ({ id: "1", kind: "invoice", at: `${TODAY}T09:52:00`, quantity: 24, isReversal: false, isReversed: false, isBeforeEnabled: false, ...patch });
  assert.equal(movementLabel(movement({}), t), "进货入库");
  assert.equal(movementLabel(movement({ kind: "order" }), t), "仓库订单入库");
  assert.equal(movementLabel(movement({ isBeforeEnabled: true }), t), "进货单", "启用前的没有入过库，不能写「入库」");
  assert.equal(movementLabel(movement({ kind: "order", isBeforeEnabled: true }), t), "仓库订单");
  assert.equal(movementLabel(movement({ kind: "sale", quantity: -20 }), t), "销售");
  assert.equal(movementLabel(movement({ kind: "unresolved-sale", quantity: -1 }), t), "销售，没分出子项");
  assert.equal(movementLabel(movement({ isReversal: true, quantity: -24 }), t), "撤销入库");
  assert.equal(movementLabel(movement({ kind: "transfer-in" }), t), "其它");
  const invoice = { documentType: "invoice", documentNo: "B-1", supplierName: "Demo Supplier" } as const;
  assert.equal(movementDocumentLabel(movement(invoice), t), "Demo Supplier · B-1");
  assert.equal(movementDocumentLabel(movement({ ...invoice, documentType: "order" }), t), "B-1");
  assert.equal(movementDocumentLabel(movement({ kind: "sale" }), t), null);
  assert.equal(movementReasonLabel(movement({ isReversal: true, reason: "other", note: "送错店" }), t), "其它 · 送错店");
  assert.equal(reversedLabel(movement({ isReversed: true }), t), "已撤销");
  assert.equal(reversedLabel(movement({}), t), null);
  assert.equal(movementOperatorLabel(movement({ method: "manual", operatorName: "Emma" }), t), "Emma");
  assert.equal(movementOperatorLabel(movement({ method: "on-sign" }), t), "系统 · 签收时自动");
  assert.equal(movementOperatorLabel(movement({ method: "overdue" }), t), "系统 · 自动 · 超期没点");
  assert.equal(movementOperatorLabel(movement({ kind: "sale" }), t), null);
});

test("流水：盘点和登记；作废、撤销没有原因可选，接口给的 other 不写出来", () => {
  const movement = (patch: Partial<StockMovement>): StockMovement =>
    ({ id: "1", kind: "count", at: `${TODAY}T14:32:00`, quantity: -4, isReversal: false, isReversed: false, isBeforeEnabled: false, ...patch });
  assert.equal(movementLabel(movement({}), t), "盘点");
  assert.equal(movementDocumentLabel(movement({ documentNo: "过道 3" }), t), "过道 3");
  assert.equal(movementDocumentLabel(movement({}), t), "单品盘点", "没有区域的就是单品盘点");
  assert.equal(reversedLabel(movement({ isReversed: true }), t), "已作废");
  const voided = movement({ isReversal: true, reason: "other", note: "数错了" });
  assert.equal(movementLabel(voided, t), "作废盘点");
  assert.equal(movementReasonLabel(voided, t), "数错了");

  const use = movement({ kind: "store-use", reason: "cleaning", note: "擦玻璃" });
  assert.equal(movementLabel(use, t), "自用");
  assert.equal(movementDocumentLabel(use, t), null);
  assert.equal(movementReasonLabel(use, t), "清洁用 · 擦玻璃");
  assert.equal(movementReasonLabel(movement({ kind: "write-off", reason: "other" }), t), "其它");
  const undone = movement({ kind: "store-use", isReversal: true, reason: "other" });
  assert.equal(movementLabel(undone, t), "撤销自用");
  assert.equal(movementLabel(undone, tEn), "Store use undone");
  assert.equal(movementReasonLabel(undone, t), null);
  assert.equal(reversedLabel(movement({ kind: "store-use", isReversed: true }), t), "已撤销");
  // 第 4 批的调货撤销先把说法配上。
  assert.equal(movementReasonLabel(movement({ kind: "transfer-in", isReversal: true, reason: "transfer-receive-undone" }), t), "撤销签收");
});

test("小票上卖的是哪一个：不是套装的不写", () => {
  const ticket = { orderGuid: "o", soldAt: `${TODAY}T10:00:00`, quantity: 1 };
  assert.equal(ticketLabel({ ...ticket, kind: "child", itemNumber: "KI093120-02" }, t), "子项 KI093120-02");
  assert.equal(ticketLabel({ ...ticket, kind: "child" }, t), "子项");
  assert.equal(ticketLabel({ ...ticket, kind: "whole" }, t), "整套");
  assert.equal(ticketLabel({ ...ticket, kind: "unresolved" }, t), "没分出子项");
  assert.equal(ticketLabel(ticket, t), null);
});

test("单据卡：标题、件数、箱数、日期", () => {
  const invoice = documentOf();
  const order = documentOf({ documentType: "order", documentNo: "WH-2291", supplierCode: "200", cartonCount: 5, signedCartonCount: 2 });
  assert.equal(documentTitle(invoice, t), "Demo Supplier");
  assert.equal(documentTitle(documentOf({ supplierName: undefined }), t), "进货单");
  assert.equal(documentTitle(order, t), "WH-2291");
  assert.equal(documentTitle({ ...order, documentNo: undefined }, t), "仓库订单");
  assert.equal(documentLine(invoice, t), "发票 B-271845 · 46 行 · 612 件");
  assert.equal(documentLine(order, t), "46 行 · 612 件 · 5 箱已签收 2 箱", "订单号已经在标题上");
  assert.equal(documentLine(documentOf({ documentNo: undefined, lineCount: 1, quantity: 1 }), tEn), "1 line · 1 pcs");
  assert.equal(cartonsLabel(invoice, t), null);
  assert.equal(documentDateLabel(invoice, TODAY, t), "12-30");
  assert.equal(documentDateLabel(order, TODAY, t), "12-30 出库");
});

test("单据卡最下面那句：接下来怎么进库存", () => {
  const store = { autoReceiveOnSign: true };
  const order = documentOf({ documentType: "order", cartonCount: 5, signedCartonCount: 2 });
  assert.equal(receiptHint(documentOf(), store, t), "货到了点一下，库存就加上");
  assert.equal(receiptHint(order, store, t), "签收时自动入库");
  assert.equal(receiptHint({ ...order, signedCartonCount: 5 }, store, t), "箱都签收了，一小时内自动入库");
  // 撤销过的、有人手动入过的，后台不再自动补：不能让人干等。
  const undone = { ...order, signedCartonCount: 5, undoneAt: "2026-12-31T10:00:00" };
  assert.equal(receiptHint(undone, store, t), "货到了点一下，库存就加上");
  assert.equal(receiptHint({ ...order, method: "manual" }, store, t), "货到了点一下，库存就加上");
  assert.equal(receiptHint(order, { autoReceiveOnSign: false }, t), "货到了点一下，库存就加上");
  assert.equal(receiptHint(documentOf({ status: "partial" }), store, t), "还有没入的，补上就完整了");
  assert.equal(receiptHint(documentOf({ canReceive: false }), store, t), null, "只能看的账号不说怎么入");
});

test("入过库的：什么时候、谁、入了多少；自动入的写方式不写人", () => {
  const received = documentOf({
    status: "received", receivedAt: `${TODAY}T09:52:00`, method: "manual", operatorName: "Emma", receivedLineCount: 44, receivedQuantity: 570,
  });
  assert.equal(receivedLine(received, TODAY, t), "今天 09:52 · Emma · 44 行 · 570 件");
  assert.equal(receivedCardLine(received, TODAY, t), "发票 B-271845 · 今天 09:52 · Emma · 44 行 · 570 件");
  assert.equal(receivedLine({ ...received, method: "on-sign", operatorName: undefined }, TODAY, t), "今天 09:52 · 签收时自动 · 44 行 · 570 件");
  assert.equal(receivedLine({ ...received, operatorName: undefined }, TODAY, t), "今天 09:52 · 系统 · 44 行 · 570 件");
  assert.equal(undoneLabel(documentOf({ undoneAt: "2026-12-30T11:06:00", undoReason: "wrong-document" }), TODAY, t), "12-30 11:06 撤销过：点错单据");
  assert.equal(undoneLabel(documentOf(), TODAY, t), null);
});

test("每个筛选、排序、状态、方式、原因、按钮都有中英文说法", () => {
  const labels = (tr: Tr) => [
    ...STOCK_LIST_FILTERS.map((filter) => stockFilterLabel(filter, tr)),
    ...STOCK_SORTS.map((sort) => stockSortLabel(sort, tr)),
    ...(["pending", "partial", "received"] as const).map((status) => receiptStatusLabel(status, tr)),
    ...(["manual", "on-sign", "overdue"] as const).map((method) => methodLabel(method, tr)),
    ...([
      "wrong-document", "wrong-quantity", "goods-returned", "document-removed", "transfer-dispatch-undone", "transfer-receive-undone", "other",
    ] as const).map((reason) => undoReasonLabel(reason, tr)),
    ...(Object.keys(ADJUSTMENT_REASONS) as AdjustmentKind[])
      .flatMap((kind) => [adjustKindLabel(kind, tr), ...ADJUSTMENT_REASONS[kind].map((reason) => adjustReasonLabel(reason, tr))]),
    ...(["sign", "receive", "receiveRest", "view"] as const).map((action) => receiptActionLabel(action, tr)),
  ];
  for (const label of [...labels(t), ...labels(tEn)]) {
    assert.doesNotMatch(label, /^[a-zA-Z]+\.[a-zA-Z.]+$|\{\{/, `没翻译：${label}`);
  }
  for (const label of labels(tEn)) assert.doesNotMatch(label, /[㐀-鿿＀-￯]/, `英文里有中文：${label}`);
});
