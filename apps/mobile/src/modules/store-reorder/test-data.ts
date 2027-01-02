// 订货推荐各测试共用的样例：只写和用例有关的字段，其余给中性的默认值。商品、供应商和数字都是编的。
import type { PlacedOrder, ReorderItem, ReorderOpportunity, ReorderOverview, ReorderStore, ReorderSupplier } from "./types";

export const TODAY = "2027-01-02";

export function storeOf(storeCode: string, patch: Partial<ReorderStore> = {}): ReorderStore {
  return { storeCode, storeName: `店${storeCode}`, isEnabled: true, ...patch };
}

export function supplierOf(supplierCode: string, patch: Partial<ReorderSupplier> = {}): ReorderSupplier {
  return {
    supplierCode,
    supplierName: `Demo Supplier ${supplierCode}`,
    isWarehouse: false,
    dueCount: 0,
    canWaitCount: 0,
    orderedCount: 0,
    noStockDataCount: 0,
    opportunityCount: 0,
    dueQuantity: 0,
    suggestedQuantity: 0,
    openPlacedOrderCount: 0,
    orderCycleDays: 14,
    leadTimeDays: 7,
    safetyDays: 7,
    coverDays: 28,
    hasStoreOverride: false,
    ...patch,
  };
}

export function overviewOf(suppliers: ReorderSupplier[], patch: Partial<ReorderOverview> = {}): ReorderOverview {
  const total = (value: (supplier: ReorderSupplier) => number) => suppliers.reduce((sum, supplier) => sum + value(supplier), 0);
  return {
    storeCode: "1013",
    storeName: "店1013",
    runDate: TODAY,
    calculatedAt: `${TODAY}T05:00:00`,
    today: TODAY,
    canSeeCost: true,
    canManage: false,
    dueCount: total((supplier) => supplier.dueCount),
    canWaitCount: total((supplier) => supplier.canWaitCount),
    orderedCount: total((supplier) => supplier.orderedCount),
    noStockDataCount: total((supplier) => supplier.noStockDataCount),
    opportunityCount: total((supplier) => supplier.opportunityCount),
    suppliers,
    ...patch,
  };
}

/**
 * 默认是方案里的验收例子：库存 4（预测）、预计日均 1.5、覆盖 28 天 → 目标库存 42，
 * 还差 38，按最小订货量 12 向上取整 → 建议订 48。
 */
export function itemOf(productCode: string, patch: Partial<ReorderItem> = {}): ReorderItem {
  return {
    productCode,
    supplierCode: "S1",
    status: "due",
    stockQuantity: 4,
    stockSource: "predicted",
    stockConfidence: "reference",
    childCount: 0,
    outOfStockChildCount: 0,
    sales28Days: 42,
    recentDailySales: 1.5,
    forecastDailySales: 1.5,
    coverDays: 28,
    daysOfCover: 2.67,
    onOrderQuantity: 0,
    targetQuantity: 42,
    minOrderQuantity: 12,
    suggestedQuantity: 48,
    ...patch,
  };
}

/** 默认是方案里的验收例子：店均日销 1.5 × 本店规模系数 1.2 × 28 天 = 50.4，按最小订货量 12 向上取整 → 首批 60。 */
export function opportunityOf(productCode: string, patch: Partial<ReorderOpportunity> = {}): ReorderOpportunity {
  return {
    productCode,
    supplierCode: "S1",
    status: "recommended",
    sellingStoreCount: 12,
    averageStoreSales28Days: 42,
    averageStoreDailySales: 1.5,
    storeScaleFactor: 1.2,
    coverDays: 28,
    minOrderQuantity: 12,
    firstOrderQuantity: 60,
    isNewProduct: false,
    ...patch,
  };
}

export function placedOf(placedOrderGuid: string, patch: Partial<PlacedOrder> = {}): PlacedOrder {
  return {
    placedOrderGuid,
    supplierCode: "S1",
    supplierName: "Demo Supplier S1",
    placedDate: "2026-12-30",
    expiresDate: "2027-01-29",
    status: "open",
    lineCount: 3,
    totalQuantity: 96,
    createdByName: "Emma",
    createdAt: "2026-12-30T10:15:00",
    lines: [],
    ...patch,
  };
}
