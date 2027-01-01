import type { ReceiptDocumentType } from "./types";

// 库存管理各页的路径和参数。纯字符串拼装，不依赖 expo-router，方便单测。

/** 菜单里的路由名，和后端菜单清单一致。 */
export const STORE_INVENTORY_ROUTE_NAME = "store-inventory";

export const STORE_INVENTORY_ROUTES = {
  home: "/store-inventory",
  stocks: "/store-inventory/stocks",
  product: "/store-inventory/product",
  movements: "/store-inventory/movements",
  receipts: "/store-inventory/receipts",
  /** 核对实收：底部有固定操作栏，外壳里登记成不显示全局底栏（primary-navigation.ts）。 */
  receipt: "/store-inventory/receipt",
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

/** expo-router 的参数可能是 string | string[] | undefined，统一取第一个。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

export function parseDocumentType(value: string | string[] | undefined): ReceiptDocumentType | null {
  const raw = firstParam(value);
  return raw === "invoice" || raw === "order" ? raw : null;
}
