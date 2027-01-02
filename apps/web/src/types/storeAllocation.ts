/**
 * 仓库配货（/warehouse/store-allocation）的接口结构，和后端 Features/StoreAllocation/StoreAllocationContracts.cs 一一对应。
 * 后端不输出值为空的字段，所以可空的都写成可选。日期是不带时区的 yyyy-MM-dd；createdAtUtc 是带 Z 的 UTC 时间。
 */

/** 库存数字从哪来的：实盘 / 入库累计（新店）/ 预测。没有库存数据的格子接口不返回。 */
export type AllocationStockSource = 'counted' | 'accumulated' | 'predicted'

/** 矩阵的一列：一家在营业的分店。 */
export interface AllocationStore {
  storeCode: string
  storeName: string
  /** 这家店启用了库存没有；没启用的整列都是「无库存数据」，只能手填 */
  stockEnabled: boolean
  /** 新店模式：库存从 0 累加，不给建议量 */
  isNewStore: boolean
  /** 库存算到哪一天；启用了但还没算完时没有 */
  stockDate?: string
}

export interface AllocationCategory {
  categoryGuid: string
  /** 英文名 */
  name: string
  chineseName?: string
  parentGuid?: string
}

export interface AllocationContainer {
  containerCode: string
  /** 没有「查看完整货柜编号」权限的账号只拿到后 4 位 */
  containerNumber?: string
  /** 实际到仓日期；还没到的是预计日期 */
  arrivalDate: string
  arrived: boolean
  productCount: number
}

export interface AllocationOptions {
  stores: AllocationStore[]
  categories: AllocationCategory[]
  containers: AllocationContainer[]
  /** 总仓当地的今天 */
  today: string
}

export interface AllocationMatrixQuery {
  categoryGuid?: string
  /** 只看这个货柜里的商品；和 arrivedWithinDays 同时传时以它为准 */
  containerCode?: string
  /** 只看近多少天到仓的货柜里的商品；不传 = 全部仓库商品 */
  arrivedWithinDays?: number
  keyword?: string
  /** 仓库已下架（暂停供货）的也列出来 */
  includePaused?: boolean
  page: number
  pageSize: number
}

/** 某个商品最近一次到仓的货柜，只作参考：总仓库存没人维护。 */
export interface AllocationArrival {
  containerNumber?: string
  date: string
  arrived: boolean
  quantity: number
}

/** 矩阵的一格：一个商品在一家店的库存。 */
export interface AllocationCell {
  storeCode: string
  source: AllocationStockSource
  /** 当前库存；套装是折合的套数 */
  quantity: number
  /** 还能卖几天；近 28 天没卖过的算不出 */
  daysOfCover?: number
  averageDailySales: number
  isOversold?: boolean
  /** 套装里几个子项没货了 */
  outOfStockChildCount?: number
  /** 建议配货量：等订货推荐（第 3 批）接上之后才有 */
  suggestedQuantity?: number
  /** 这家店没有、别的店好卖：同样等第 3 批 */
  sellsElsewhere?: boolean
}

/** 矩阵的一行：一个仓库商品。 */
export interface AllocationItem {
  productCode: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  /** 2 个及以上子项的套装：数量按套填，可以展开看每个子项 */
  isSet?: boolean
  childCount?: number
  /** 仓库已下架（暂停供货） */
  isPaused?: boolean
  minOrderQuantity?: number
  arrival?: AllocationArrival
  cells: AllocationCell[]
}

export interface AllocationMatrix {
  stores: AllocationStore[]
  items: AllocationItem[]
  total: number
  page: number
  pageSize: number
}

export interface AllocationChildCell {
  storeCode: string
  source: AllocationStockSource
  quantity: number
  daysOfCover?: number
  averageDailySales: number
}

export interface AllocationChild {
  setCodeId: string
  itemNumber?: string
  barcode?: string
  cells: AllocationChildCell[]
}

/** 展开一行套装：各店每个子项还剩多少。 */
export interface AllocationChildren {
  productCode: string
  children: AllocationChild[]
}

export interface AllocationLine {
  productCode: string
  storeCode: string
  /** 正整数；套装按套 */
  quantity: number
}

export interface CreateAllocationRequest {
  /** 防重复提交号：同一份内容重试、连点都带同一个 */
  clientRequestId: string
  remarks?: string
  lines: AllocationLine[]
}

export interface AllocationOrder {
  storeCode: string
  storeName?: string
  orderGuid: string
  orderNo?: string
  lineCount: number
  quantity: number
}

/** 一次「生成配货单」的结果；duplicate = 这个提交号之前已经生成过，这次什么都没建。 */
export interface AllocationBatch {
  batchGuid: string
  duplicate: boolean
  storeCount: number
  lineCount: number
  totalQuantity: number
  createdByName: string
  createdAtUtc: string
  orders: AllocationOrder[]
}

export interface AllocationBatchPage {
  items: AllocationBatch[]
  total: number
  page: number
  pageSize: number
}
