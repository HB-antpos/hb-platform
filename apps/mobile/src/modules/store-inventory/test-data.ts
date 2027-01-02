// 库存各测试共用的样例：只写和用例有关的字段，其余给中性的默认值。
import type { InventoryStore, ReceiptDetail, ReceiptDocument, ReceiptLine, ReceiptLineChild, StockChild, StockFigures, StockItem } from "./types";

export const TODAY = "2027-01-01";

const FIGURES: StockFigures = {
  source: "accumulated",
  isOversold: false,
  unresolvedSalesQuantity: 0,
  salesToday: 0,
  sales28Days: 0,
  averageDailySales: 0,
};

export function itemOf(productCode: string, patch: Partial<StockItem> = {}): StockItem {
  return { ...FIGURES, productCode, barcodeCount: 1, outOfStockChildCount: 0, children: [], ...patch };
}

export function childOf(setCodeId: string, patch: Partial<StockChild> = {}): StockChild {
  return { ...FIGURES, setCodeId, isActive: true, ...patch };
}

export function storeOf(storeCode: string, patch: Partial<InventoryStore> = {}): InventoryStore {
  return {
    storeCode,
    storeName: `店${storeCode}`,
    canReceive: true,
    canCount: true,
    canAdjust: true,
    isEnabled: true,
    autoReceiveOnSign: true,
    stockDate: TODAY,
    today: TODAY,
    ...patch,
  };
}

export function documentOf(patch: Partial<ReceiptDocument> = {}): ReceiptDocument {
  return {
    documentType: "invoice",
    documentGuid: "doc-1",
    documentNo: "B-271845",
    supplierCode: "112",
    supplierName: "Demo Supplier",
    documentDate: "2026-12-30",
    status: "pending",
    lineCount: 46,
    quantity: 612,
    unmatchedCount: 0,
    receivedLineCount: 0,
    receivedQuantity: 0,
    canReceive: true,
    canUndo: false,
    ...patch,
  };
}

export function lineOf(lineGuid: string, patch: Partial<ReceiptLine> = {}): ReceiptLine {
  return { lineGuid, state: "ready", documentQuantity: 24, receivedQuantity: 0, remainingQuantity: 24, children: [], ...patch };
}

/** 套装的一个子项，单据写 12 套。 */
export function partOf(setCodeId: string, remainingQuantity: number): ReceiptLineChild {
  return { setCodeId, documentQuantity: 12, receivedQuantity: 12 - remainingQuantity, remainingQuantity };
}

export function detailOf(lines: ReceiptLine[]): ReceiptDetail {
  return { document: documentOf(), storeCode: "1013", version: "v1", lines };
}
