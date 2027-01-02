import type { StockConfidence, StockSource } from './storeInventory'

/**
 * 供应商订货推荐的接口类型（/api/react/v1/store-inventory/reorder）。
 * 数量按订货单位（套装是套）；日期是分店当地的 yyyy-MM-dd，时间是分店当地时间、不带时区。
 * 进货价和按进货价算的金额只在 canSeeCost 时返回：打卡上班的店员拿到的是空。
 */

/** due 该订了 / wait 可以等 / ordered 已订够了 / no-stock 无库存数据 */
export type ReorderStatus = 'due' | 'wait' | 'ordered' | 'no-stock'

export interface ReorderStore {
  storeCode: string
  storeName: string
  isEnabled: boolean
}

/** 账号能看哪几家店的订货推荐；没启用库存的也在里面，页面上不能选。 */
export interface ReorderStores {
  canManage: boolean
  canSeeCost: boolean
  stores: ReorderStore[]
}

export interface ReorderSupplier {
  supplierCode: string
  supplierName?: string | null
  /** 仓库（中国货）：走订货购物车，不用标「已下单」 */
  isWarehouse: boolean
  dueCount: number
  canWaitCount: number
  orderedCount: number
  noStockDataCount: number
  opportunityCount: number
  dueQuantity: number
  dueAmount?: number | null
  suggestedQuantity: number
  suggestedAmount?: number | null
  /** 最紧的那个商品还能卖几天 */
  minDaysOfCover?: number | null
  lastReceivedDate?: string | null
  openPlacedOrderCount: number
  openPlacedOrderDate?: string | null
  orderCycleDays: number
  leadTimeDays: number
  safetyDays: number
  coverDays: number
  minOrderAmount?: number | null
  hasStoreOverride: boolean
}

export interface ReorderOverview {
  storeCode: string
  storeName: string
  /** 这一版是按哪一天算的；空 = 这家店还没算过 */
  runDate?: string | null
  calculatedAt?: string | null
  /** 这家店当地的今天 */
  today: string
  /** 最近一次重算没成功时的大类：timeout / error；只给能改参数的人 */
  lastError?: string | null
  lastFailedAt?: string | null
  canSeeCost: boolean
  canManage: boolean
  dueCount: number
  canWaitCount: number
  orderedCount: number
  noStockDataCount: number
  opportunityCount: number
  suppliers: ReorderSupplier[]
}

export interface ReorderItem {
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  productName?: string | null
  productImage?: string | null
  supplierCode: string
  status: ReorderStatus
  /** 无库存数据为空；套装是折合的套数 */
  stockQuantity?: number | null
  stockSource: StockSource
  stockConfidence?: StockConfidence | null
  lastCountedAt?: string | null
  /** 套装有几个子项；不是套装为 0 */
  childCount: number
  outOfStockChildCount: number
  sales28Days: number
  /** 去年同期往后 28 天的销量；没有去年的数为空 */
  lastYearSales28Days?: number | null
  recentDailySales: number
  lastYearDailySales?: number | null
  yearOverYearRatio?: number | null
  forecastDailySales: number
  coverDays: number
  daysOfCover?: number | null
  onOrderQuantity: number
  onOrderDate?: string | null
  targetQuantity: number
  minOrderQuantity: number
  suggestedQuantity: number
  purchasePrice?: number | null
  suggestedAmount?: number | null
  retailPrice?: number | null
}

export interface ReorderItemPage {
  storeCode: string
  supplierCode?: string | null
  supplierName?: string | null
  items: ReorderItem[]
  total: number
  page: number
  pageSize: number
}

export interface ReorderOpportunity {
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  productName?: string | null
  productImage?: string | null
  supplierCode: string
  /** recommended 推荐 / added 已加入订货 */
  status: 'recommended' | 'added'
  sellingStoreCount: number
  averageStoreSales28Days: number
  averageStoreDailySales: number
  storeScaleFactor: number
  coverDays: number
  minOrderQuantity: number
  firstOrderQuantity: number
  addedQuantity?: number | null
  /** 建档不满一年 */
  isNewProduct: boolean
  /** 去年同期往后 28 天全公司的销量是近 28 天的几成（0.86 = 86%） */
  lastYearForwardRatio?: number | null
  purchasePrice?: number | null
  firstOrderAmount?: number | null
  retailPrice?: number | null
}

export interface ReorderOpportunityList {
  storeCode: string
  supplierCode: string
  items: ReorderOpportunity[]
  /** 这个供应商一共有几个；items 先给前面的 */
  total: number
}

export type ReorderPlacedOrderStatus = 'open' | 'arrived' | 'expired' | 'cancelled'

export interface ReorderPlacedOrderLine {
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  productName?: string | null
  quantity: number
  arrivedQuantity: number
  isOpen: boolean
}

export interface ReorderPlacedOrder {
  placedOrderGuid: string
  supplierCode: string
  supplierName?: string | null
  placedDate: string
  /** 到这天还没到货就自动失效 */
  expiresDate: string
  status: ReorderPlacedOrderStatus
  lineCount: number
  totalQuantity: number
  note?: string | null
  createdByName: string
  createdAt: string
  lines: ReorderPlacedOrderLine[]
}

export interface PlaceReorderLine {
  productCode: string
  quantity: number
}

/** 订货参数；空 = 这一级没单独设，用上一级的。 */
export interface ReorderParameters {
  orderCycleDays?: number | null
  leadTimeDays?: number | null
  safetyDays?: number | null
  minOrderAmount?: number | null
}

export interface ReorderSetting {
  supplierCode: string
  supplierName?: string | null
  storeCode?: string | null
  supplierDefault: ReorderParameters
  storeOverride?: ReorderParameters | null
  effective: ReorderParameters
}

export interface ReorderThresholds {
  minStores: number
  minAverageSales: number
  dismissDays: number
}

export interface ReorderExclusion {
  exclusionGuid: string
  /** 空 = 总部排除（全部分店） */
  storeCode?: string | null
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  productName?: string | null
  reason?: string | null
  /** 到这天为止不再推荐；空 = 一直 */
  expiresDate?: string | null
  createdByName: string
  createdAt: string
}

/** invoice 进货单 / order 仓库订单 / archive 仓库档案 / none */
export type ReorderInnerSource = 'invoice' | 'order' | 'archive' | 'none'

export interface ReorderInnerHistory {
  quantity: number
  count: number
  source: ReorderInnerSource
}

/** 一个商品的最小订货量是怎么来的（全公司一个值）。 */
export interface ReorderInner {
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  productName?: string | null
  effectiveQuantity: number
  /** 从历史订货里推出来的；没有订货记录为空 */
  historyQuantity?: number | null
  source: ReorderInnerSource
  orderLineCount: number
  matchedLineCount: number
  /** 仓库档案里填的 */
  archiveQuantity?: number | null
  /** 总部手工改的；夜里重算不会改回去 */
  manualQuantity?: number | null
  manualByName?: string | null
  manualAt?: string | null
  history: ReorderInnerHistory[]
}

export interface ReorderInnerMismatchPage {
  items: ReorderInner[]
  total: number
  page: number
  pageSize: number
}
