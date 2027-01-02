import type { ReceiptListKind, StockListFilters } from "./logic";
import type { CountStatus } from "./stocktake/types";
import type { AdjustmentKind, ReceiptDocumentType } from "./types";

/**
 * 库存的缓存键都挂在 ["store-inventory"] 下；入库、撤销之后按这个前缀整组作废，
 * 首页的数、列表、商品页、单据、工作台角标一起跟上。登出和换账号时 auth-store 会清空全部缓存。
 */
export const storeInventoryKeys = {
  all: ["store-inventory"] as const,
  stores: () => ["store-inventory", "stores"] as const,
  summary: (storeCode: string) => ["store-inventory", "summary", storeCode] as const,
  stocks: (storeCode: string, filters: StockListFilters) => ["store-inventory", "stocks", storeCode, filters] as const,
  product: (storeCode: string, productCode: string) => ["store-inventory", "product", storeCode, productCode] as const,
  /** 商品查询页的库存卡片 */
  brief: (storeCode: string, productCode: string) => ["store-inventory", "brief", storeCode, productCode] as const,
  movements: (storeCode: string, productCode: string, setCodeId: string) =>
    ["store-inventory", "movements", storeCode, productCode, setCodeId] as const,
  tickets: (storeCode: string, productCode: string, setCodeId: string, date: string) =>
    ["store-inventory", "tickets", storeCode, productCode, setCodeId, date] as const,
  /** 从流水里点开的那张小票 */
  order: (orderGuid: string) => ["store-inventory", "order", orderGuid] as const,
  receiptSummary: (storeCode: string) => ["store-inventory", "receipt-summary", storeCode] as const,
  receipts: (storeCode: string, kind: ReceiptListKind, keyword: string) =>
    ["store-inventory", "receipts", storeCode, kind, keyword] as const,
  receipt: (documentType: ReceiptDocumentType, documentGuid: string) =>
    ["store-inventory", "receipt", documentType, documentGuid] as const,
  /** 盘点的区域和进度 */
  overview: (storeCode: string) => ["store-inventory", "overview", storeCode] as const,
  counts: (storeCode: string, status: CountStatus | null) => ["store-inventory", "counts", storeCode, status] as const,
  count: (countGuid: string) => ["store-inventory", "count", countGuid] as const,
  /** 录数量时那一句「今天卖过几件」 */
  salesToday: (storeCode: string, productCode: string, setCodeId: string) =>
    ["store-inventory", "sales-today", storeCode, productCode, setCodeId] as const,
  /** 某一天登记的自用、损耗、其它出入库 */
  adjustments: (storeCode: string, date: string, kinds: readonly AdjustmentKind[]) =>
    ["store-inventory", "adjustments", storeCode, date, kinds] as const,
};
