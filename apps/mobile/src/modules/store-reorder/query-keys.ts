/**
 * 订货推荐的缓存键都挂在 ["store-reorder"] 下；标已下单、取消、加入订货、加进购物车之后按这个前缀整组作废，
 * 首页的数、明细、别店好卖一起跟上。登出和换账号时 auth-store 会清空全部缓存。
 * 每个键都带分店（和供应商）：换了一家，新的还没取到之前不会拿到上一家的数据。
 */
export const storeReorderKeys = {
  all: ["store-reorder"] as const,
  stores: () => ["store-reorder", "stores"] as const,
  overview: (storeCode: string) => ["store-reorder", "overview", storeCode] as const,
  items: (storeCode: string, supplierCode: string) => ["store-reorder", "items", storeCode, supplierCode] as const,
  opportunities: (storeCode: string, supplierCode: string) => ["store-reorder", "opportunities", storeCode, supplierCode] as const,
  placedOrders: (storeCode: string, supplierCode: string) => ["store-reorder", "placed-orders", storeCode, supplierCode] as const,
  /** 订货购物车里各商品的数量，只给仓库供应商那一页用 */
  cart: (storeCode: string) => ["store-reorder", "cart", storeCode] as const,
};
