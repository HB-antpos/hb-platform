import type { StocktakeOtherArea, StockConfidence, StockSource } from './storeInventory'

/**
 * 盘点和预测校验接口（api/react/v1/store-inventory/stocktake、forecast-check）的数据结构。
 * 约定同 types/storeInventory.ts：空字段不返回，日期时间都是分店当地的字面值。
 */

export interface StocktakeOpenCount {
  countGuid: string
  startedAt: string
  counterName: string
  lineCount: number
}

export interface StocktakeArea {
  areaGuid: string
  name: string
  sortOrder: number
  /** false = 停用了；排在最后，名字仍然占着 */
  isActive: boolean
  /** 没盘过的没有 */
  lastCountedAt?: string
  lastLineCount?: number
  daysSinceCounted?: number
  /** 正在盘、还没提交的那张单 */
  openCount?: StocktakeOpenCount
}

export interface StocktakeOverview {
  storeCode: string
  storeName: string
  today: string
  /** 没有 = 刚启用，整店还没算完 */
  stockDate?: string
  canCount: boolean
  /** 能盘点的人、管理分店库存的人都行 */
  canEditAreas: boolean
  canEditThresholds: boolean
  areas: StocktakeArea[]
  areaCount: number
  countedAreaCountThisMonth: number
  /** 超过 14 天没盘的；从没盘过的另外算 */
  overdueAreaCount: number
  neverCountedAreaCount: number
  /** 有库存数据的商品 */
  productCount: number
  countedProductCount: number
  /** 本月提交的单，盘盈、盘亏各合计几件，都是正数 */
  overQuantityThisMonth: number
  shortQuantityThisMonth: number
  storedCartonCount: number
  storedCartonQuantity: number
  pendingUnclaimedCount: number
  /** 半年内卖过、但没有库存数据的商品 */
  untrackedProductCount: number
}

export type StocktakeStatus = 'in-progress' | 'submitted' | 'voided'

export interface StocktakeTotals {
  matchedCount: number
  overCount: number
  overQuantity: number
  shortCount: number
  /** 正数 */
  shortQuantity: number
  /** 原来没有库存数据、没得比的 */
  noDataCount: number
  largeCount: number
}

export interface StocktakeCountSummary {
  countGuid: string
  storeCode: string
  /** 没有 = 单品盘点 */
  areaGuid?: string
  areaName?: string
  status: StocktakeStatus
  startedAt: string
  counterName: string
  submittedAt?: string
  submittedByName?: string
  voidedAt?: string
  voidedByName?: string
  voidReason?: string
  lineCount: number
  /** 提交过的才有；提交之后又作废的也留着 */
  totals?: StocktakeTotals
}

export interface StocktakeCountQuery {
  storeCode: string
  areaGuid?: string
  status?: StocktakeStatus
  from?: string
  to?: string
  page?: number
  pageSize?: number
}

export interface StocktakeCountPage {
  items: StocktakeCountSummary[]
  total: number
  page: number
  pageSize: number
}

export interface StocktakeLineResult {
  otherAreaQuantity: number
  otherAreas: StocktakeOtherArea[]
  /** 实盘库存 = 货架 + 存放的箱 + 其它区域 */
  countedQuantity: number
  /** 盘点那一刻系统里的数；当时没有库存数据的没有 */
  systemQuantity?: number
  systemSource: StockSource
  systemCountedAt?: string
  /** 实盘 − 系统；没得比的没有 */
  difference?: number
  /** 提交时按当时的门槛判断的，之后改门槛不影响 */
  isLarge: boolean
  predictedQuantity?: number
  predictedConfidence?: StockConfidence
  soldBefore: number
  soldAfter: number
  /** 没录进货价、或没权限看金额的没有 */
  differenceAmount?: number
}

export interface StocktakeLine {
  lineGuid: string
  productCode: string
  /** 套装子项编号；其余商品是空串 */
  setCodeId: string
  itemNumber?: string
  childItemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  shelfQuantity: number
  boxQuantity: number
  boxCount: number
  countedAt: string
  countedByName?: string
  /** 提交时选了「没货，记 0」补出来的 */
  isZeroFill: boolean
  /** 商品删了、套装改过子项：要删掉这一行才能提交；只在进行中有 */
  isInvalid: boolean
  /** 提交过的才有 */
  result?: StocktakeLineResult
}

export type StocktakeUnclaimedStatus = 'pending' | 'claimed' | 'dismissed'

/** 盘点时扫到、系统不认识的码。认领只是记下是什么商品，不改库存。 */
export interface StocktakeUnclaimed {
  unclaimedGuid: string
  countGuid: string
  areaName?: string
  code: string
  quantity?: number
  /** 带签名的地址，一两天内有效 */
  photoUrl?: string
  note?: string
  status: StocktakeUnclaimedStatus
  claimedProductCode?: string
  claimedSetCodeId?: string
  claimedItemNumber?: string
  claimedProductName?: string
  resolvedAt?: string
  resolvedByName?: string
  createdAt: string
  createdByName?: string
}

export interface StocktakeUnclaimedPage {
  items: StocktakeUnclaimed[]
  total: number
  page: number
  pageSize: number
}

export type ResolveStocktakeUnclaimed =
  | { action: 'claim'; productCode: string; setCodeId: string }
  | { action: 'dismiss' }

export interface StocktakeCountDetail {
  count: StocktakeCountSummary
  /** 提交过的按差异从大到小排；进行中的按录入时间 */
  lines: StocktakeLine[]
  unclaimed: StocktakeUnclaimed[]
}

/** 「差得多」的门槛：差几件、或按进货价差多少钱，过了一个就算。 */
export interface StocktakeThresholds {
  storeCode: string
  largeQuantity: number
  largeAmount: number
  isDefault: boolean
}

// ---- 预测校验 ----

/** under 少估（预测比实盘少）/ over 多估；10、30 是百分比。 */
export type ForecastBand = 'under-30' | 'under-10' | 'within' | 'over-10' | 'over-30'
/** trusted 可以信 / high 偏高 / low 偏低 / few 盘过的还太少，看不出来 */
export type ForecastVerdict = 'trusted' | 'high' | 'low' | 'few'
/** unrecorded-receipt 的那些，盘点时预测已经卖超（显示 0） */
export type ForecastReason = 'unrecorded-receipt' | 'older-stock' | 'loss-or-use'

export interface ForecastSupplier {
  supplierCode?: string
  supplierName?: string
  comparedCount: number
  withinCount: number
  overCount: number
  underCount: number
  /** 平均偏差 %，正数 = 预测偏高 */
  averageDeviation?: number
  verdict: ForecastVerdict
}

export interface ForecastItem {
  productCode: string
  setCodeId: string
  itemNumber?: string
  childItemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  supplierCode?: string
  supplierName?: string
  countGuid: string
  areaName?: string
  countedAt: string
  predictedQuantity: number
  countedQuantity: number
  /** 预测 − 实盘：正数是多估，负数是少估 */
  difference: number
  /** 差占实盘的 %；实盘是 0 的没有 */
  deviation?: number
  likelyReason?: ForecastReason
}

export interface ForecastCheck {
  storeCode: string
  from: string
  /** 下面四个数、bands、items 都跟着选中的供应商走；suppliers 始终是全部 */
  comparedCount: number
  withinCount: number
  overCount: number
  underCount: number
  bands: { band: ForecastBand; count: number }[]
  suppliers: ForecastSupplier[]
  /** 差得最多的前 50 个，不含差在 ±10% 以内的 */
  items: ForecastItem[]
}
