import type { StockConfidence, StockSource } from "@/modules/store-inventory/types";

/**
 * 订货推荐接口（/react/v1/store-inventory/reorder）的数据结构，字段和后端 StoreReorderDtos 一一对应。
 * - 后端不返回值为 null 的字段，所以可空字段都写成可选；
 * - 日期（yyyy-MM-dd）和时间（yyyy-MM-ddTHH:mm:ss）都是分店当地的，按字面显示，不做时区换算；
 * - 数量按订货单位（套装是套）；
 * - 进货价和按进货价算的金额只有正式持有订货推荐权限的人拿得到，打卡上班的店员拿到的是空。
 */

/** due 该订了 / wait 可以等 / ordered 已订够了 / no-stock 库存没数 */
export type ReorderStatus = "due" | "wait" | "ordered" | "no-stock";
/** recommended 推荐 / added 已加入订货 */
export type OpportunityStatus = "recommended" | "added";
/** open 等到货 / arrived 已到货 / expired 没到货、已失效 / cancelled 已取消 */
export type PlacedOrderStatus = "open" | "arrived" | "expired" | "cancelled";

export interface ReorderStore {
  storeCode: string;
  storeName: string;
  /** 这家店启用了库存没有；没启用的不能选 */
  isEnabled: boolean;
}

export interface ReorderStores {
  canManage: boolean;
  canSeeCost: boolean;
  stores: ReorderStore[];
}

export interface ReorderSupplier {
  supplierCode: string;
  supplierName?: string;
  /** 仓库（中国货）：走订货购物车，不用标「已下单」 */
  isWarehouse: boolean;
  dueCount: number;
  canWaitCount: number;
  orderedCount: number;
  noStockDataCount: number;
  /** 别店好卖、本店没有的商品有几个 */
  opportunityCount: number;
  dueQuantity: number;
  dueAmount?: number;
  suggestedQuantity: number;
  suggestedAmount?: number;
  /** 最紧的那个商品还能卖几天 */
  minDaysOfCover?: number;
  lastReceivedDate?: string;
  /** 还在等到货的「已下单」有几笔，最近一笔是哪天下的 */
  openPlacedOrderCount: number;
  openPlacedOrderDate?: string;
  orderCycleDays: number;
  leadTimeDays: number;
  safetyDays: number;
  coverDays: number;
  /** 整单起订金额 */
  minOrderAmount?: number;
  hasStoreOverride: boolean;
}

export interface ReorderOverview {
  storeCode: string;
  storeName: string;
  /** 这一版是按哪一天算的；没有 = 这家店还没算过 */
  runDate?: string;
  calculatedAt?: string;
  /** 这家店当地的今天 */
  today: string;
  canSeeCost: boolean;
  canManage: boolean;
  dueCount: number;
  canWaitCount: number;
  orderedCount: number;
  noStockDataCount: number;
  opportunityCount: number;
  suppliers: ReorderSupplier[];
}

export interface ReorderItem {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  supplierCode: string;
  status: ReorderStatus;
  /** 当前库存；库存没数的没有。套装是折合的套数 */
  stockQuantity?: number;
  stockSource: StockSource;
  stockConfidence?: StockConfidence;
  lastCountedAt?: string;
  /** 套装有几个子项；不是套装为 0 */
  childCount: number;
  outOfStockChildCount: number;
  sales28Days: number;
  /** 去年同期往后 28 天的销量；没有去年的数就没有 */
  lastYearSales28Days?: number;
  recentDailySales: number;
  lastYearDailySales?: number;
  /** 今年同比（0.5–2） */
  yearOverYearRatio?: number;
  forecastDailySales: number;
  coverDays: number;
  /** 还能卖几天 */
  daysOfCover?: number;
  onOrderQuantity: number;
  onOrderDate?: string;
  targetQuantity: number;
  minOrderQuantity: number;
  suggestedQuantity: number;
  purchasePrice?: number;
  suggestedAmount?: number;
  retailPrice?: number;
}

export interface ReorderItemPage {
  storeCode: string;
  supplierCode?: string;
  supplierName?: string;
  items: ReorderItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ReorderOpportunity {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  productImage?: string;
  supplierCode: string;
  status: OpportunityStatus;
  sellingStoreCount: number;
  averageStoreSales28Days: number;
  averageStoreDailySales: number;
  storeScaleFactor: number;
  coverDays: number;
  minOrderQuantity: number;
  firstOrderQuantity: number;
  /** 加入订货时定的数量 */
  addedQuantity?: number;
  /** 建档不满一年 */
  isNewProduct: boolean;
  /** 去年同期往后 28 天全公司的销量是近 28 天的几成（0.86 = 86%） */
  lastYearForwardRatio?: number;
  purchasePrice?: number;
  firstOrderAmount?: number;
  retailPrice?: number;
}

export interface ReorderOpportunityList {
  storeCode: string;
  supplierCode: string;
  /** 先给前面的几个；已加入订货的一定都在 */
  items: ReorderOpportunity[];
  /** 这个供应商一共有几个 */
  total: number;
}

export interface PlacedOrderLine {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  quantity: number;
  arrivedQuantity: number;
  isOpen: boolean;
}

export interface PlacedOrder {
  placedOrderGuid: string;
  supplierCode: string;
  supplierName?: string;
  placedDate: string;
  /** 到这天还没到货就自动失效 */
  expiresDate: string;
  status: PlacedOrderStatus;
  lineCount: number;
  totalQuantity: number;
  note?: string;
  createdByName: string;
  createdAt: string;
  lines: PlacedOrderLine[];
}

/** 标「已下单」、加进购物车时的一行。 */
export interface OrderLineInput {
  productCode: string;
  quantity: number;
}
