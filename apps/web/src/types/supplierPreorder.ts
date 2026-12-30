// 供应商节日预订单接口类型；与后端 BlazorApp.Shared/DTOs/SupplierPreorderDtos.cs 一一对应（camelCase）。

export type SupplierPreorderHolidayType = 'Christmas' | 'Halloween' | 'Easter' | 'Diaries' | 'Custom'
export type SupplierPreorderFormStatus = 'Draft' | 'Open' | 'Closed'
/** 分店订单状态：None 未开始 / Draft 草稿（含提交后又改过）/ Submitted 已提交 */
export type SupplierPreorderStoreOrderStatus = 'None' | 'Draft' | 'Submitted'
export type SupplierPreorderMatchMethod = 'Barcode' | 'ItemNumber' | 'PrevYearItemCode' | 'None'
export type SupplierPreorderPreviewStatus = 'Matched' | 'New' | 'Warning' | 'Invalid'
/** 填回原表时写入的数量单位：箱数 / 件数（Dats 原表各店列是件数） */
export type SupplierPreorderExportQtyUnit = 'Cartons' | 'Pieces'

// ---------- 导入 ----------

/** 列映射：值为 rows[].cells 的列下标（0 起）；null 表示没有这一列 */
export interface SupplierPreorderColumnMapping {
  itemCode: number | null
  name: number | null
  price: number | null
  cartonQty: number | null
  /** 进价备用列：主进价列为空时按行退回（Dats：PNP 为空用 BULK） */
  priceFallback: number | null
  /** 箱规备用列：主箱规列为空时按行退回（Dats：Inner 为空用 Outer） */
  cartonQtyFallback: number | null
  barcode: number | null
  unit: number | null
  cartonCbm: number | null
  image: number | null
  category: number | null
  prevYearItemCode: number | null
  notes: number | null
  seq: number | null
  /** 原表里填下单数量的列（填回原表时写合计） */
  orderQty: number | null
}

export interface SupplierPreorderParsedColumn {
  index: number
  letter?: string | null
  header: string
  sampleValues: string[]
}

export interface SupplierPreorderParsedRow {
  rowNo: number
  cells: (string | null)[]
}

export interface SupplierPreorderHeaderInfo {
  title?: string | null
  quoteNo?: string | null
  offerDate?: string | null
  /** 原表写的截止日期（只有日期） */
  deadlineDate?: string | null
  priceTerms?: string | null
  containerType?: string | null
  seasonYear?: number | null
  holidayType?: SupplierPreorderHolidayType | null
}

export interface SupplierPreorderParseResult {
  sourceFileGuid?: string | null
  fileName?: string | null
  sheetName: string
  headerRowNo: number
  headerSignature: string
  columns: SupplierPreorderParsedColumn[]
  suggestedMapping: SupplierPreorderColumnMapping
  suggestedExportQtyUnit: SupplierPreorderExportQtyUnit
  mappingFromProfile: boolean
  rows: SupplierPreorderParsedRow[]
  skippedRowCount: number
  skippedSamples: string[]
  headerInfo: SupplierPreorderHeaderInfo
  warnings: string[]
}

export interface SupplierPreorderPreviewItem {
  rowNo: number
  seq: number
  supplierItemCode: string
  barcode?: string | null
  name: string
  unit?: string | null
  cartonQty: number
  cartonCbm?: number | null
  price: number
  category?: string | null
  prevYearItemCode?: string | null
  imageUrl?: string | null
  notes?: string | null
  matchMethod: SupplierPreorderMatchMethod
  matchedProductCode?: string | null
  matchedItemNumber?: string | null
  matchedProductName?: string | null
  lastPurchasePrice?: number | null
  /** 与商品表进价相比的变动比例（0.059 = 上涨 5.9%） */
  priceChangeRate?: number | null
  status: SupplierPreorderPreviewStatus
  issues: string[]
}

export interface SupplierPreorderPreviewCounts {
  total: number
  matched: number
  new: number
  warning: number
  invalid: number
  priceChanged: number
}

export interface SupplierPreorderPreviewResult {
  items: SupplierPreorderPreviewItem[]
  counts: SupplierPreorderPreviewCounts
}

export interface SupplierPreorderFormHeaderFields {
  holidayType: SupplierPreorderHolidayType
  seasonYear: number
  title: string
  quoteNo?: string | null
  offerDate?: string | null
  /** UTC ISO 字符串；前端按悉尼时间选日期后换算 */
  deadlineAtUtc?: string | null
  containerType?: string | null
  containerCapacityCbm?: number | null
  priceTerms?: string | null
  historyFrom?: string | null
  historyTo?: string | null
  exportQtyUnit: SupplierPreorderExportQtyUnit
  notes?: string | null
}

export interface SupplierPreorderCreateFormPayload extends SupplierPreorderFormHeaderFields {
  localSupplierCode: string
  sourceFileGuid?: string | null
  sheetName?: string | null
  headerRowNo: number
  headerSignature?: string | null
  mapping: SupplierPreorderColumnMapping
  rows: SupplierPreorderParsedRow[]
  /** 导入校对页人工指定的参考商品（按原表行号）；productCode 为 null 表示「不要参考」 */
  refOverrides?: SupplierPreorderRefOverride[] | null
}

export interface SupplierPreorderRefOverride {
  rowNo: number
  productCode: string | null
}

// ---------- 订单表（管理） ----------

export interface SupplierPreorderFormSummary {
  formGuid: string
  localSupplierCode: string
  supplierName: string
  holidayType: SupplierPreorderHolidayType
  seasonYear: number
  title: string
  quoteNo?: string | null
  status: SupplierPreorderFormStatus
  deadlineAtUtc?: string | null
  itemCount: number
  enabledStoreCount: number
  submittedStoreCount: number
  draftStoreCount: number
  totalCartons: number
  totalAmount: number
  totalCbm: number
  hasSourceFile: boolean
  exportQtyUnit: SupplierPreorderExportQtyUnit
  createdAtUtc: string
  createdBy?: string | null
}

export interface SupplierPreorderFormDetail {
  summary: SupplierPreorderFormSummary
  offerDate?: string | null
  containerType?: string | null
  containerCapacityCbm?: number | null
  priceTerms?: string | null
  historyFrom?: string | null
  historyTo?: string | null
  notes?: string | null
  matchedCount: number
  newCount: number
  warningCount: number
  categories: string[]
  /** 去年历史快照的计算状态与窗口 */
  history: SupplierPreorderHistoryStatus
  /** 本品自己在窗口内有销量的款数 */
  ownHistoryCount: number
  refAutoCount: number
  refManualCount: number
  /** 本品没有销量、也没有参考商品的款数 */
  needRefCount: number
  /** 新品图片转存 COS 的进度 */
  imageCopy: SupplierPreorderImageCopyStatus
  /** 修订版次数（0 = 原始导入）与最近一次修订时间 */
  revision: number
  revisedAtUtc?: string | null
  /** 已下架（修订版里被删掉）的款数 */
  removedCount: number
}

/** 新品图片转存进度：total = 原表有图片的款数（地址或直接贴在表里）；skipped = 有我方商品图不需转存；pending = 待处理或失败后等重试 */
export interface SupplierPreorderImageCopyStatus {
  total: number
  done: number
  skipped: number
  pending: number
  /** 已失败 3 次、不再自动重试 */
  failed: number
  /** 后台没配 COS 图片桶时为 false（页面继续用原表图片地址） */
  configured: boolean
}

export interface SupplierPreorderFormQuery {
  page?: number
  pageSize?: number
  keyword?: string
  status?: SupplierPreorderFormStatus | ''
}

export type SupplierPreorderUpdateFormPayload = SupplierPreorderFormHeaderFields

export interface SupplierPreorderFormItemQuery {
  page?: number
  pageSize?: number
  keyword?: string
  /** revised = 最近一次修订有变动；removed = 已下架 */
  match?: 'all' | 'matched' | 'new' | 'warning' | 'needRef' | 'ref' | 'revised' | 'removed'
}

export interface SupplierPreorderFormItem {
  itemGuid: string
  seq: number
  supplierItemCode: string
  barcode?: string | null
  name: string
  unit?: string | null
  cartonQty: number
  cartonCbm?: number | null
  price: number
  category?: string | null
  /** 优先我方商品图（COS），没有时为原表图片地址 */
  imageUrl?: string | null
  imageSourceUrl?: string | null
  matchMethod: SupplierPreorderMatchMethod
  matchedProductCode?: string | null
  matchNote?: string | null
  totalCartons: number
  /** 本品自己在历史窗口内（全部分店）的销量；快照未算出时为 null */
  ownSalesQty?: number | null
  ref?: SupplierPreorderItemRef | null
  /** false = 已下架（修订版里被删掉，已下的箱数保留但不计入汇总） */
  isActive: boolean
  revisionMark?: SupplierPreorderRevisionMark | null
}

export interface SupplierPreorderStoreRef {
  storeGuid: string
  storeCode: string
  storeName: string
}

export interface SupplierPreorderFormStoreStatus extends SupplierPreorderStoreRef {
  enabled: boolean
  orderStatus: SupplierPreorderStoreOrderStatus
  submittedAtUtc?: string | null
  submittedBy?: string | null
  lastEditedAtUtc?: string | null
  lastEditedBy?: string | null
  itemCount: number
  cartons: number
  pieces: number
  amount: number
  cbm: number
  /** 下单人员授权里能替这家店下单的人 */
  orderers: string[]
}

export interface SupplierPreorderCopyStoresResult {
  sourceFormGuid?: string | null
  sourceTitle?: string | null
  stores: SupplierPreorderFormStoreStatus[]
}

/** 订货汇总页筛选：all 全部 / ordered 已下单 / missed 去年有销量今年没订 / adjusted 总部改过 */
export type SupplierPreorderMatrixFilter = 'all' | 'ordered' | 'missed' | 'adjusted'

export interface SupplierPreorderMatrixQuery {
  page?: number
  pageSize?: number
  keyword?: string
  onlyOrdered?: boolean
  /** 传了就以它为准（忽略 onlyOrdered） */
  filter?: SupplierPreorderMatrixFilter
  category?: string
  /** 排序，不传 = seq（原表序号）；没有数据的商品一律排最后，同值按序号 */
  sort?: SupplierPreorderMatrixSort
  /** sort 为 storeCartonsDesc / storeCartonsAsc 时必填：按这家店的箱数排 */
  sortStoreGuid?: string
}

/**
 * seq 原表序号 / totalCartonsDesc 今年合计箱数 / lastYearSalesDesc 去年全店销量 / sellThroughDesc 去年售罄率 /
 * ratioAsc 今年÷去年销量（订得最少的在前，找漏订）/ priceAsc、priceDesc 进价 / codeAsc 货号 /
 * storeCartonsDesc、storeCartonsAsc 某家分店的箱数
 */
export type SupplierPreorderMatrixSort =
  | 'seq'
  | 'totalCartonsDesc'
  | 'lastYearSalesDesc'
  | 'sellThroughDesc'
  | 'ratioAsc'
  | 'priceAsc'
  | 'priceDesc'
  | 'codeAsc'
  | 'storeCartonsDesc'
  | 'storeCartonsAsc'

/** 订货汇总「添加分店」下拉里的未开启分店 */
export interface SupplierPreorderStoreCandidate {
  storeGuid: string
  storeCode: string
  storeName: string
  /** 能替这家店下单的人；空 = 没人能替它下单 */
  orderers: string[]
  /** 去年历史窗口内，本订单表商品在该店的销量合计（件） */
  lastYearSalesQty: number
  /** 去年在该店有记录的商品款数 */
  lastYearItemCount: number
}

/** 总部改过某店某商品数量留下的标记；分店自己再改这一行后清除 */
export interface SupplierPreorderLineMark {
  /** 总部第一次调整前（分店自己填的）的箱数 */
  originalCartons: number
  adjustedBy?: string | null
  adjustedAtUtc: string
}

/** 矩阵一行「去年全店」摘要：本品自己的销量，本品没有记录时借参考商品 */
export interface SupplierPreorderMatrixLastYear {
  source: 'Own' | 'Ref'
  productCode: string
  /** Source = Ref 时标「参考 XXX」 */
  refDisplayCode?: string | null
  purchaseQty: number
  salesQty: number
  sellThrough?: number | null
  /** 全部分店合计的稀疏日销 */
  daily: SupplierPreorderDailyPoint[]
}

export interface SupplierPreorderMatrixRow {
  itemGuid: string
  seq: number
  supplierItemCode: string
  barcode?: string | null
  name: string
  category?: string | null
  imageUrl?: string | null
  price: number
  /** 最近一次修订前的进价；没改价为 null */
  prevPrice?: number | null
  isNew: boolean
  cartonQty: number
  cartonCbm?: number | null
  /** 键为 storeGuid，值为箱数；没下单的分店不出现 */
  storeCartons: Record<string, number>
  totalCartons: number
  totalPieces: number
  totalAmount: number
  totalCbm: number
  /** 去年全店摘要；没有记录为 null */
  lastYear?: SupplierPreorderMatrixLastYear | null
  /** 键为 storeGuid，值为这家店去年销量（件）；该店去年没记录的不出现 */
  storeLastYearSales: Record<string, number>
  /** 键为 storeGuid；总部改过且分店没再改的格子才有 */
  storeMarks: Record<string, SupplierPreorderLineMark>
}

/** 筛选芯片计数（不受当前筛选与分页影响） */
export interface SupplierPreorderMatrixCounts {
  total: number
  ordered: number
  /** 去年有销量、今年所有开启分店都没订 */
  missed: number
  adjusted: number
}

/** 总部改某店某商品箱数的结果：不改分店订单的提交状态 */
export interface SupplierPreorderAdminSaveLineResult {
  itemGuid: string
  storeGuid: string
  cartons: number
  /** 保存后这一格的标记；改回分店原值则为 null */
  mark?: SupplierPreorderLineMark | null
  rowTotalCartons: number
  rowTotalPieces: number
  rowTotalAmount: number
  rowTotalCbm: number
  /** 保存后全表合计（含每店合计） */
  totals: SupplierPreorderMatrixTotals
  adjustedCount: number
}

export interface SupplierPreorderMatrixTotals {
  storeCartons: Record<string, number>
  storePieces: Record<string, number>
  storeAmount: Record<string, number>
  storeCbm: Record<string, number>
  orderedItemCount: number
  totalCartons: number
  totalPieces: number
  totalAmount: number
  totalCbm: number
}

export interface SupplierPreorderMatrix {
  stores: SupplierPreorderStoreRef[]
  rows: { items: SupplierPreorderMatrixRow[]; total: number; page: number; pageSize: number }
  totals: SupplierPreorderMatrixTotals
  /** 键为 storeGuid：None 未开始 / Draft 草稿 / Submitted 已提交 */
  storeStatuses: Record<string, SupplierPreorderStoreOrderStatus>
  counts: SupplierPreorderMatrixCounts
  categories: string[]
  /** 订单表还是草稿时为 false：只能看，不能改数量 */
  editable: boolean
  history: SupplierPreorderHistoryStatus
}

export interface SupplierPreorderSupplierOption {
  code: string
  name: string
}

// ---------- 下单人员授权 ----------

export interface SupplierPreorderOrderer {
  userGuid: string
  userName: string
  fullName?: string | null
  isActive: boolean
  primaryStoreName?: string | null
  canViewOtherStores: boolean
  stores: SupplierPreorderStoreRef[]
  /** 是否有「预订单下单」入口权限；没有时看不到菜单 */
  hasOrderEntryPermission: boolean
  updatedAtUtc: string
  updatedBy?: string | null
}

export interface SupplierPreorderOrderersOverview {
  orderers: SupplierPreorderOrderer[]
  storesWithoutOrderer: SupplierPreorderStoreRef[]
}

export interface SupplierPreorderSaveOrdererPayload {
  storeGuids: string[]
  canViewOtherStores: boolean
}

export interface SupplierPreorderUserCandidate {
  userGuid: string
  userName: string
  fullName?: string | null
  primaryStoreName?: string | null
  alreadyOrderer: boolean
}

export interface SupplierPreorderAuthLog {
  logGuid: string
  scope: 'Orderer' | 'FormStore' | 'Order'
  targetUserName?: string | null
  formGuid?: string | null
  action: string
  detail?: string | null
  operatorName?: string | null
  createdAtUtc: string
}

export interface SupplierPreorderAuthLogQuery {
  page?: number
  pageSize?: number
  userGuid?: string
  formGuid?: string
  /** 不传 = 管理类记录（授权、开关分店、发布等）；'Order' = 只看订货数量变更与提交订单（量大，单独查看） */
  scope?: 'Order'
  /** 在内容（分店 / 货号 / 商品名 / 箱数）和操作账号里模糊匹配 */
  keyword?: string
}

// ---------- 下单 ----------

export interface SupplierPreorderMyStore extends SupplierPreorderStoreRef {
  canEdit: boolean
  /** 不能编辑时的原因（中文） */
  readOnlyReason?: string | null
  orderStatus: SupplierPreorderStoreOrderStatus
  submittedAtUtc?: string | null
  lastEditedAtUtc?: string | null
  lastEditedBy?: string | null
  cartons: number
  amount: number
}

export interface SupplierPreorderOrderingForm {
  formGuid: string
  title: string
  supplierName: string
  holidayType: SupplierPreorderHolidayType
  seasonYear: number
  status: SupplierPreorderFormStatus
  quoteNo?: string | null
  offerDate?: string | null
  deadlineAtUtc?: string | null
  containerType?: string | null
  containerCapacityCbm?: number | null
  priceTerms?: string | null
  itemCount: number
  /** 对普通下单人是否已锁定 */
  isLocked: boolean
  myStores: SupplierPreorderMyStore[]
}

export interface SupplierPreorderOrderingContext {
  form: SupplierPreorderOrderingForm
  isManager: boolean
  canViewOtherStores: boolean
  categories: string[]
  serverNowUtc: string
  /** 去年历史快照状态、窗口与节日关键日期 */
  history: SupplierPreorderHistoryStatus
}

export interface SupplierPreorderStoreCbm {
  storeName: string
  cbm: number
}

export interface SupplierPreorderOrderingSummary {
  /** 本店下过、但已被修订版下架的商品（箱数保留，不计入汇总） */
  removedLines: SupplierPreorderRemovedLine[]
  storeGuid: string
  orderStatus: SupplierPreorderStoreOrderStatus
  itemCount: number
  cartons: number
  pieces: number
  amount: number
  cbm: number
  lastEditedAtUtc?: string | null
  lastEditedBy?: string | null
  submittedAtUtc?: string | null
  allStoresCbm: number
  /** 只有可查看其他分店的人才有，否则为 null */
  storeCbms?: SupplierPreorderStoreCbm[] | null
}

/** lastYearSold / lastYearDiscounted 只看本品自己的去年本店数据，不含参考商品 */
/** revised：最近一次修订有变动（改价、改箱规、新增等） */
export type SupplierPreorderOrderingFilter = 'all' | 'mine' | 'others' | 'new' | 'matched' | 'lastYearSold' | 'lastYearDiscounted' | 'revised'
/** lastYearSalesDesc：去年本店销量从高到低（含参考商品） */
export type SupplierPreorderOrderingSort = 'seq' | 'priceAsc' | 'priceDesc' | 'othersDesc' | 'lastYearSalesDesc'

export interface SupplierPreorderOrderingItemQuery {
  storeGuid: string
  page?: number
  pageSize?: number
  keyword?: string
  category?: string
  filter?: SupplierPreorderOrderingFilter
  sort?: SupplierPreorderOrderingSort
}

export interface SupplierPreorderOtherStoreCartons {
  storeName: string
  cartons: number
}

export interface SupplierPreorderOrderingItem {
  itemGuid: string
  seq: number
  supplierItemCode: string
  barcode?: string | null
  name: string
  unit?: string | null
  cartonQty: number
  cartonCbm?: number | null
  price: number
  category?: string | null
  imageUrl?: string | null
  imageSourceUrl?: string | null
  isNew: boolean
  myCartons: number
  /** 不能查看其他分店时为 null */
  otherStores?: SupplierPreorderOtherStoreCartons[] | null
  /** 去年本店数据（本品或参考商品）；null = 无去年记录（或快照还没算出来） */
  history?: SupplierPreorderItemHistory | null
  /** 最近一次修订的改动；没有为 null */
  revisionMark?: SupplierPreorderRevisionMark | null
}

export interface SupplierPreorderSaveLineResult {
  itemGuid: string
  cartons: number
  summary: SupplierPreorderOrderingSummary
}

/** 分页大小：50 / 100 / 200 / 500，默认 50 */
export const SUPPLIER_PREORDER_PAGE_SIZES = [50, 100, 200, 500] as const

// ---------- 去年历史与参考商品（PR 2） ----------

export type SupplierPreorderKeyDateKey = 'Halloween' | 'BlackFriday' | 'ChristmasEve' | 'Christmas' | 'BoxingDay' | 'Easter'

export interface SupplierPreorderKeyDate {
  /** yyyy-MM-ddT00:00:00（按日期看，不做时区换算） */
  date: string
  key: SupplierPreorderKeyDateKey
}

export interface SupplierPreorderDateRange {
  from: string
  to: string
}

/** None 还没排队 / Queued 排队中 / Running 计算中 / Ready 已完成 / Failed 失败 / NoWindow 没有历史窗口 */
export type SupplierPreorderHistoryState = 'None' | 'Queued' | 'Running' | 'Ready' | 'Failed' | 'NoWindow'

export interface SupplierPreorderHistoryStatus {
  status: SupplierPreorderHistoryState
  computedAtUtc?: string | null
  requestedAtUtc?: string | null
  error?: string | null
  windowFrom?: string | null
  windowTo?: string | null
  keyDates: SupplierPreorderKeyDate[]
}

/** Auto 系统推荐 / Manual 人工指定 / Cleared 人工清除（productCode 为空） */
export type SupplierPreorderRefSource = 'Auto' | 'Manual' | 'Cleared'

export interface SupplierPreorderItemRef {
  source: SupplierPreorderRefSource
  productCode?: string | null
  itemNumber?: string | null
  barcode?: string | null
  name?: string | null
  purchasePrice?: number | null
  imageUrl?: string | null
  score?: number | null
  setBy?: string | null
  setAtUtc?: string | null
  /** 参考商品在历史窗口内（全部分店）的销量 */
  salesQty?: number | null
}

export type SupplierPreorderDiscountStatus = 'complete' | 'partial' | 'unknown' | 'none'

/** 稀疏日销：[距窗口起点天数, 当天净销量, 当天折扣销量] */
export type SupplierPreorderDailyPoint = [number, number, number]

/**
 * 下单列表一行商品的去年本店数据。source = Own 本品 / Ref 借用参考商品（整格紫色、标「参考 XXX」）。
 * hasStoreData = false：这个商品去年在别的分店有记录、本店没有。
 */
export interface SupplierPreorderItemHistory {
  source: 'Own' | 'Ref'
  productCode: string
  ref?: SupplierPreorderItemRef | null
  hasStoreData: boolean
  purchaseFirst?: string | null
  purchaseLast?: string | null
  purchaseBatches: number
  purchaseQty: number
  salesFirst?: string | null
  salesLast?: string | null
  salesQty: number
  sellThrough?: number | null
  discountStatus: SupplierPreorderDiscountStatus
  hasDiscount: boolean
  discountShare?: number | null
  discountRanges: SupplierPreorderDateRange[]
  daily: SupplierPreorderDailyPoint[]
}

export interface SupplierPreorderHistoryBatch {
  date: string
  /** warehouse 总仓配货 / supplier 供应商直送 */
  source: 'warehouse' | 'supplier'
  quantity: number
  documentNo?: string | null
}

export interface SupplierPreorderStoreHistory {
  /** 订单表开启的分店才有；全店合计行与没开启的分店为 null */
  storeGuid?: string | null
  storeCode: string
  storeName: string
  isCurrent: boolean
  hasData: boolean
  purchaseFirst?: string | null
  purchaseLast?: string | null
  purchaseBatches: number
  purchaseQty: number
  warehouseQty: number
  supplierQty: number
  salesFirst?: string | null
  salesLast?: string | null
  salesQty: number
  sellThrough?: number | null
  discountStatus: SupplierPreorderDiscountStatus
  hasDiscount: boolean
  discountShare?: number | null
  retailPrice?: number | null
  discountPriceMin?: number | null
  discountRanges: SupplierPreorderDateRange[]
  /** 只有本店（展开大图）有 */
  daily: SupplierPreorderDailyPoint[]
  /** 只有本店（展开大图）有 */
  batches: SupplierPreorderHistoryBatch[]
  /** 今年这家店已订箱数（只算开启分店） */
  thisYearCartons?: number | null
}

/** 展开行：本店大图 + 小结 + 各分店去年对比（不能看其他分店时 stores 为 null） */
export interface SupplierPreorderItemHistoryDetail {
  itemGuid: string
  source: 'Own' | 'Ref' | 'None'
  productCode?: string | null
  ref?: SupplierPreorderItemRef | null
  windowFrom?: string | null
  windowTo?: string | null
  keyDates: SupplierPreorderKeyDate[]
  store?: SupplierPreorderStoreHistory | null
  /** 去年本店销量 ÷ 箱规（只作参考） */
  suggestedCartons?: number | null
  stores?: SupplierPreorderStoreHistory[] | null
}

export interface SupplierPreorderRefCandidate {
  productCode: string
  itemNumber?: string | null
  barcode?: string | null
  name: string
  purchasePrice?: number | null
  imageUrl?: string | null
  localSupplierCode?: string | null
  salesQty: number
  purchaseQty: number
  score: number
  nameScore: number
  priceScore: number
  /** 是否过了两个硬门槛（名称 ≥ 0.5、进价差 < 30%） */
  eligible: boolean
  /** 窗口内没有销量也没有进货：选它也看不到数据 */
  hasHistory: boolean
}

export interface SupplierPreorderRefCandidates {
  windowFrom?: string | null
  windowTo?: string | null
  /** 同供应商、窗口内有记录、过了门槛的前 3 个（没有关键词时） */
  recommended: SupplierPreorderRefCandidate[]
  /** 按货号 / 条码 / 名称搜索的结果（不限供应商） */
  searchResults: SupplierPreorderRefCandidate[]
}

/** Manual 指定（productCode 必填）/ Clear 清除且不再自动带上 / Auto 交回系统推荐 */
export interface SupplierPreorderSetRefPayload {
  mode: 'Manual' | 'Clear' | 'Auto'
  productCode?: string | null
}

export interface SupplierPreorderImportRefCandidatesPayload {
  localSupplierCode: string
  holidayType: SupplierPreorderHolidayType
  seasonYear: number
  historyFrom?: string | null
  historyTo?: string | null
  name: string
  price: number
  keyword?: string | null
  excludeProductCodes?: string[] | null
}

// ---------- 修订版与提醒（PR 3） ----------

/** Added 新增 / Restored 重新上架 / Removed 下架 / Price 改价 / Carton 改箱规 / Name 改名 / Barcode 改条码 / Image 换图 / Cbm / Category */
export type SupplierPreorderRevisionChange = 'Added' | 'Restored' | 'Removed' | 'Price' | 'Carton' | 'Name' | 'Barcode' | 'Image' | 'Cbm' | 'Category'

/** 最近一次修订对这款商品的改动（只标最近一次） */
export interface SupplierPreorderRevisionMark {
  revision: number
  changes: SupplierPreorderRevisionChange[]
  prevPrice?: number | null
  prevCartonQty?: number | null
}

export interface SupplierPreorderRemovedLine {
  itemGuid: string
  supplierItemCode: string
  name: string
  cartons: number
}

/** 上传修订版：parse-file / parse-pasted 的结果 + 列映射；sourceFileGuid 为空（粘贴）时不再支持填回原表 */
export interface SupplierPreorderRevisionPayload {
  sourceFileGuid?: string | null
  sheetName?: string | null
  headerRowNo: number
  headerSignature?: string | null
  mapping: SupplierPreorderColumnMapping
  rows: SupplierPreorderParsedRow[]
}

export type SupplierPreorderRevisionKind = 'Added' | 'Removed' | 'Restored' | 'Changed' | 'Unchanged'

export interface SupplierPreorderRevisionEntry {
  kind: SupplierPreorderRevisionKind
  supplierItemCode: string
  name: string
  itemGuid?: string | null
  rowNo?: number | null
  changes: SupplierPreorderRevisionChange[]
  oldPrice?: number | null
  newPrice?: number | null
  oldCartonQty?: number | null
  newCartonQty?: number | null
  oldName?: string | null
  /** 各开启分店已订合计箱数 */
  orderedCartons: number
  orderedStores: string[]
}

export interface SupplierPreorderRevisionCounts {
  total: number
  added: number
  removed: number
  restored: number
  changed: number
  priceChanged: number
  cartonChanged: number
  unchanged: number
  invalid: number
  /** 下架的商品里已有分店下单的款数 */
  removedWithOrders: number
}

export interface SupplierPreorderRevisionPreview {
  currentRevision: number
  counts: SupplierPreorderRevisionCounts
  /** 只列有变化的，按原表顺序 */
  entries: SupplierPreorderRevisionEntry[]
  warnings: string[]
}

export interface SupplierPreorderRemindResult {
  pendingStoreCount: number
  notifiedUserCount: number
  /** 没提交、但没人被授权替它下单的分店（提醒不到） */
  storesWithoutOrderers: string[]
}
