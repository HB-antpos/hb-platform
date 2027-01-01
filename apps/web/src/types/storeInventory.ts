/**
 * 分店库存接口（api/react/v1/store-inventory）的数据结构。
 * - 后端不返回值为 null 的字段，所以可空字段都写成可选；
 * - 日期（yyyy-MM-dd）和时间（yyyy-MM-ddTHH:mm:ss）都是分店当地的，不带时区，按字面显示，不做时区换算。
 */

/** counted 实盘 / accumulated 入库累计 / predicted 预测 / none 无库存数据 */
export type StockSource = 'counted' | 'accumulated' | 'predicted' | 'none'
export type StockConfidence = 'credible' | 'reference'

/** 一个商品、或套装一个子项的库存数字。 */
export interface StockFigures {
  source: StockSource
  confidence?: StockConfidence
  /** 没有库存数据时不返回 */
  quantity?: number
  isOversold: boolean
  /** 有几件销量没分出是哪个子项；不为 0 要核对 */
  unresolvedSalesQuantity: number
  salesToday: number
  sales28Days: number
  averageDailySales: number
  /** 近 28 天没卖过的算不出 */
  daysOfCover?: number
  lastCountedAt?: string
  lastReceivedAt?: string
  /** 套装那一行是几套 */
  lastReceivedQuantity?: number
}

export interface StockChild extends StockFigures {
  setCodeId: string
  itemNumber?: string
  barcode?: string
  /** false = 子项已停用，不算进合计 */
  isActive: boolean
}

export interface StockItem extends StockFigures {
  productCode: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  supplierCode?: string
  supplierName?: string
  /** 几个条码共用这一个库存 */
  barcodeCount: number
  /** 套装折合几套 */
  setQuantity?: number
  outOfStockChildCount: number
  /** 2 个及以上子项的套装才有 */
  children: StockChild[]
}

export type StockStatusFilter = 'low' | 'attention' | 'out'
export type StockSort = 'cover' | 'quantity' | 'sales' | 'received'

export interface StockListQuery {
  storeCode: string
  supplierCode?: string
  source?: StockSource
  status?: StockStatusFilter
  keyword?: string
  sort?: StockSort
  descending?: boolean
  page?: number
  pageSize?: number
}

export interface StockPage {
  storeCode: string
  /** 库存算到哪一天；没有 = 刚启用，还没算完 */
  stockDate?: string
  salesSyncedAt?: string
  items: StockItem[]
  total: number
  page: number
  pageSize: number
}

export interface StockSupplierOption {
  supplierCode: string
  supplierName?: string
  productCount: number
}

export interface StockSummary {
  storeCode: string
  stockDate?: string
  salesSyncedAt?: string
  productCount: number
  countedCount: number
  accumulatedCount: number
  predictedCount: number
  lowStockCount: number
  lowStockPredictedCount: number
  attentionCount: number
  untrackedCount: number
  suppliers: StockSupplierOption[]
}

/** start 新店从 0 开始 / receipt 进货 / sales 卖出 / out 返仓等其它减少 */
export type StockStepKind = 'start' | 'receipt' | 'sales' | 'out'

export interface StockStep {
  kind: StockStepKind
  date: string
  through?: string
  quantity: number
  /** 这一步之后的结余，归零之前的数，可能为负 */
  balance: number
  /** 这一段卖超了，从 0 接着往后算 */
  resetToZero: boolean
}

export interface StockExplanation {
  /** 套装是子项编号，其余商品是空串 */
  setCodeId: string
  steps: StockStep[]
}

export interface StockDetail {
  storeCode: string
  storeName: string
  stockDate?: string
  salesSyncedAt?: string
  enabledDate: string
  isNewStoreMode: boolean
  item: StockItem
  explanations: StockExplanation[]
}

/** 按商品批量取库存；enabled=false = 这家店没启用库存，页面什么都不显示。 */
export interface StockQueryResult {
  storeCode: string
  enabled: boolean
  stockDate?: string
  salesSyncedAt?: string
  items: StockItem[]
}

export type ReceiptDocumentType = 'invoice' | 'order'
export type ReceiveMethod = 'manual' | 'on-sign' | 'overdue'
/** document-removed 不能选：库存关着的时候单据删了、退回或换了分店，重新打开时系统替它撤的 */
export type UndoReason = 'wrong-document' | 'wrong-quantity' | 'goods-returned' | 'document-removed' | 'other'

export type StockMovementKind =
  | 'invoice'
  | 'order'
  | 'sale'
  | 'unresolved-sale'
  | 'transfer-in'
  | 'transfer-out'
  | 'other-in'
  | 'other-out'
  | 'store-use'
  | 'write-off'
  | 'count'

export interface StockMovement {
  id: string
  kind: StockMovementKind
  /** 销售和启用前的单据只有日期，时间是 0 点 */
  at: string
  /** 从哪天起算；和 at 不是同一天才有 */
  effectiveDate?: string
  quantity: number
  documentType?: ReceiptDocumentType
  documentGuid?: string
  documentNo?: string
  supplierName?: string
  method?: ReceiveMethod
  operatorName?: string
  isReversal: boolean
  reason?: UndoReason
  note?: string
  isReversed: boolean
  /** 启用日之前的单据：没有入库，只参与预测 */
  isBeforeEnabled: boolean
}

export interface StockMovementPage {
  items: StockMovement[]
  total: number
  page: number
  pageSize: number
}

export interface StockTicket {
  orderGuid: string
  soldAt: string
  quantity: number
  barcode?: string
  kind?: 'child' | 'whole' | 'unresolved'
  setCodeId?: string
  itemNumber?: string
}

export type ReceiptStatus = 'pending' | 'partial' | 'received'

export interface ReceiptDocument {
  documentType: ReceiptDocumentType
  documentGuid: string
  documentNo?: string
  supplierCode?: string
  supplierName?: string
  documentDate: string
  status: ReceiptStatus
  lineCount: number
  quantity: number
  unmatchedCount: number
  receivedLineCount: number
  receivedQuantity: number
  cartonCount?: number
  signedCartonCount?: number
  receivedAt?: string
  method?: ReceiveMethod
  operatorName?: string
  /** 入过库又撤销、现在还没重新入库的才有 */
  undoneAt?: string
  undoReason?: UndoReason
  canReceive: boolean
  canUndo: boolean
}

export interface ReceiptListQuery {
  storeCode: string
  documentType?: ReceiptDocumentType
  status?: ReceiptStatus
  from?: string
  to?: string
  keyword?: string
  page?: number
  pageSize?: number
}

export interface ReceiptPage {
  items: ReceiptDocument[]
  total: number
  page: number
  pageSize: number
}

export interface ReceiptSummary {
  pendingInvoiceCount: number
  pendingOrderCount: number
  partialCount: number
  receivedTodayQuantity: number
  receivedTodayInvoiceCount: number
  receivedTodayOrderCount: number
  undoneLast30DaysCount: number
  undoneLast30DaysByReason: Partial<Record<UndoReason, number>>
}

/** ready 待入库 / received 已入库 / unmatched 没匹配到商品 / ignored 不用入库 */
export type ReceiptLineState = 'ready' | 'received' | 'unmatched' | 'ignored'

export interface ReceiptLineChild {
  setCodeId: string
  itemNumber?: string
  barcode?: string
  documentQuantity: number
  receivedQuantity: number
  remainingQuantity: number
}

export interface ReceiptLine {
  lineGuid: string
  state: ReceiptLineState
  productCode?: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  documentQuantity: number
  receivedQuantity: number
  /** 不改实收、直接点入库时会加多少 */
  remainingQuantity: number
  /** 套装展开的子项；不是套装为空数组 */
  children: ReceiptLineChild[]
}

export interface ReceiptDetail {
  document: ReceiptDocument
  storeCode: string
  /** 这份明细是哪一版：入库时原样带回去，核对之后单据变过的，接口不入，要重新核对 */
  version: string
  lines: ReceiptLine[]
}

/** 改过实收的行；没列出来的行按单据数量入库。 */
export interface ReceiveLineInput {
  lineGuid: string
  quantity?: number
  children?: { setCodeId: string; quantity: number }[]
}

export interface ReceiptOutcome {
  documentType: ReceiptDocumentType
  documentGuid: string
  status: ReceiptStatus
  lineCount: number
  quantity: number
  unmatchedCount: number
}

/** 进货单列表、仓库订单列表用：没启用库存的分店、没完成的订单不在结果里。 */
export interface ReceiptStatusInfo {
  documentGuid: string
  /** before-enabled = 启用日之前的单据，只参与预测，不能入库 */
  status: ReceiptStatus | 'before-enabled'
  receivedAt?: string
  method?: ReceiveMethod
  operatorName?: string
  canReceive: boolean
  canUndo: boolean
}

export interface StoreInventorySetting {
  storeCode: string
  storeName: string
  canReceive: boolean
  isEnabled: boolean
  enabledDate?: string
  /** 新店：从 0 开始按入库累加，不做预测 */
  isNewStoreMode: boolean
  autoReceiveOnSign: boolean
  /** 进货单超过几天没点就自动入库；没有 = 不自动 */
  autoReceiveInvoiceDays?: number
  /** 启用了但没有 = 正在算 */
  stockDate?: string
  salesSyncedAt?: string
  lastRecalculatedAt?: string
  updatedAt?: string
  updatedByName?: string
  /** 该店当地今天；启用日最晚选到这天 */
  today: string
}

export interface StoreInventoryStores {
  canManage: boolean
  stores: StoreInventorySetting[]
}

export interface SaveStoreInventorySetting {
  isEnabled: boolean
  enabledDate?: string
  isNewStoreMode: boolean
  autoReceiveOnSign: boolean
  autoReceiveInvoiceDays?: number | null
}
