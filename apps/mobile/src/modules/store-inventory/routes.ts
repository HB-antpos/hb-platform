import type { AdjustmentKind, ReceiptDocumentType } from "./types";

// 库存管理各页的路径和参数。纯字符串拼装，不依赖 expo-router，方便单测。

/** 菜单里的路由名，和后端菜单清单一致。 */
export const STORE_INVENTORY_ROUTE_NAME = "store-inventory";

export const STORE_INVENTORY_ROUTES = {
  home: "/store-inventory",
  stocks: "/store-inventory/stocks",
  product: "/store-inventory/product",
  movements: "/store-inventory/movements",
  receipts: "/store-inventory/receipts",
  /** 核对实收：底部有固定操作栏，外壳里登记成不显示全局底栏（primary-navigation.ts）。下面注明「隐藏底栏」的同理。 */
  receipt: "/store-inventory/receipt",
  /** 盘点：选区域 */
  stocktake: "/store-inventory/stocktake",
  /** 录数量，隐藏底栏 */
  count: "/store-inventory/count",
  /** 提交前核对，隐藏底栏 */
  countReview: "/store-inventory/count-review",
  countRecords: "/store-inventory/count-records",
  countRecord: "/store-inventory/count-record",
  /** 自用、损耗、其它出入库，隐藏底栏 */
  adjust: "/store-inventory/adjust",
} as const;

function withQuery(path: string, params: Record<string, string | null | undefined>): string {
  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return query ? `${path}?${query}` : path;
}

export function stocksHref(storeCode: string, filter?: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.stocks, { storeCode, filter });
}

/** setCodeId：直接看套装里的这一个子项；fromSet：是从整套那一页点进来的，返回就是整套，不用再给入口。 */
export function productHref(storeCode: string, productCode: string, setCodeId?: string | null, fromSet = false): string {
  return withQuery(STORE_INVENTORY_ROUTES.product, { storeCode, productCode, setCodeId, fromSet: fromSet ? "1" : null });
}

export function movementsHref(storeCode: string, productCode: string, setCodeId?: string | null): string {
  return withQuery(STORE_INVENTORY_ROUTES.movements, { storeCode, productCode, setCodeId });
}

export function receiptsHref(storeCode: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.receipts, { storeCode });
}

export function receiptHref(storeCode: string, documentType: ReceiptDocumentType, documentGuid: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.receipt, { storeCode, documentType, documentGuid });
}

export function stocktakeHref(storeCode: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.stocktake, { storeCode });
}

/** 进录数量页时直接选中这个商品。recount：这张单里录过的，重新数。 */
export interface CountProductParams {
  productCode: string;
  setCodeId?: string;
  recount?: boolean;
}

/** countGuid 空着 = 单品盘点。 */
export function countHref(storeCode: string, countGuid?: string, product?: CountProductParams): string {
  return withQuery(STORE_INVENTORY_ROUTES.count, {
    storeCode,
    countGuid,
    productCode: product?.productCode,
    setCodeId: product?.setCodeId,
    mode: product?.recount ? "set" : null,
  });
}

/** 单品盘点交了一张，回去扫下一个：那一页写明刚才交的那张改成了几件。 */
export function nextSingleCountHref(storeCode: string, submitted: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.count, { storeCode, submitted });
}

export function countReviewHref(storeCode: string, countGuid: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.countReview, { storeCode, countGuid });
}

export function countRecordsHref(storeCode: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.countRecords, { storeCode });
}

export function countRecordHref(storeCode: string, countGuid: string): string {
  return withQuery(STORE_INVENTORY_ROUTES.countRecord, { storeCode, countGuid });
}

export function adjustHref(storeCode: string, kind: AdjustmentKind, productCode?: string, setCodeId?: string | null): string {
  return withQuery(STORE_INVENTORY_ROUTES.adjust, { storeCode, kind, productCode, setCodeId });
}

/** expo-router 的参数可能是 string | string[] | undefined，统一取第一个。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

export function parseDocumentType(value: string | string[] | undefined): ReceiptDocumentType | null {
  const raw = firstParam(value);
  return raw === "invoice" || raw === "order" ? raw : null;
}
