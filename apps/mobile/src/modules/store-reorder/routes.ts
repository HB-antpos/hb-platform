// 订货推荐各页的路径和参数。纯字符串拼装，不依赖 expo-router，方便单测。

/** 菜单里的路由名，和后端菜单清单一致。 */
export const STORE_REORDER_ROUTE_NAME = "store-reorder";
/** 订货购物车的路由名：菜单里有它的账号才给「加进购物车」。 */
export const ORDER_CART_ROUTE_NAME = "cart";

export const STORE_REORDER_ROUTES = {
  home: "/store-reorder",
  /** 供应商明细：底部有固定操作栏，外壳里登记成不显示全局底栏（primary-navigation.ts）。 */
  supplier: "/store-reorder/supplier",
} as const;

export function supplierHref(storeCode: string, supplierCode: string): string {
  return `${STORE_REORDER_ROUTES.supplier}?storeCode=${encodeURIComponent(storeCode)}&supplierCode=${encodeURIComponent(supplierCode)}`;
}
