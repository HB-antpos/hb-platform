import type { StockAdjustmentKind, StockAdjustmentReason, StockItem } from './storeInventory'

/**
 * 自用、损耗、其它入库和出库接口（api/react/v1/store-inventory/adjustments）的数据结构。
 * 约定同 types/storeInventory.ts：空字段不返回，日期时间都是分店当地的字面值。
 */

export interface StockAdjustment {
  adjustmentGuid: string
  storeCode: string
  kind: StockAdjustmentKind
  productCode: string
  /** 套装子项编号；其余商品是空串 */
  setCodeId: string
  itemNumber?: string
  childItemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  /** 都是正数，加还是减看 kind */
  quantity: number
  reason: StockAdjustmentReason
  note?: string
  /** 带签名的地址，一两天内有效 */
  photoUrls: string[]
  /** 按进货价算；没录进货价、或没权限看金额的没有 */
  amount?: number
  occurredAt: string
  operatorName?: string
  isReversed: boolean
  reversedAt?: string
  reversedByName?: string
}

export interface StockAdjustmentQuery {
  storeCode: string
  /** 英文逗号隔开；不传 = 四种都要 */
  kinds?: string
  reason?: StockAdjustmentReason
  from?: string
  to?: string
  keyword?: string
  page?: number
  pageSize?: number
}

export interface StockAdjustmentPage {
  items: StockAdjustment[]
  total: number
  page: number
  pageSize: number
}

export interface StockAdjustmentSummaryRow {
  storeCode: string
  storeName: string
  kind: StockAdjustmentKind
  reason: StockAdjustmentReason
  count: number
  quantity: number
  /** 没权限看金额的没有 */
  amount?: number
  /** 几笔没录进货价、没算进金额 */
  missingCostCount: number
}

export interface StockAdjustmentSummary {
  from: string
  to: string
  /** 撤销的不算 */
  rows: StockAdjustmentSummaryRow[]
}

/**
 * found 认出来了 / choose-child 扫的是套装主码，要说是哪个子项 / choose-product 一个码对上几个商品 /
 * not-tracked 是无码商品，不管库存 / not-found 不认识
 */
export type StockLookupStatus = 'found' | 'choose-child' | 'choose-product' | 'not-tracked' | 'not-found'

export interface StockLookup {
  status: StockLookupStatus
  product?: StockItem
  /** 认到的是套装的哪个子项；不是套装的是空串 */
  setCodeId?: string
  /** 扫的是整箱码 */
  isCaseCode: boolean
  candidates: StockItem[]
}

export interface CreateStockAdjustment {
  storeCode: string
  /** 一份草稿一个；同一个编号再提交，接口给回上次的结果，不会记两次 */
  requestId: string
  kind: StockAdjustmentKind
  productCode: string
  /** 不是套装的一条、setCodeId 是空串；套装填了几个子项就几条 */
  items: { setCodeId: string; quantity: number }[]
  reason: StockAdjustmentReason
  note?: string
  photoKeys: string[]
}

export interface StockAdjustmentOutcome {
  adjustments: StockAdjustment[]
  /** 登记或撤销之后的库存；没有库存数据的商品也会返回，source 是 none */
  stock?: StockItem
}

export interface StockPhoto {
  photoKey: string
  photoUrl: string
}
