import type { SupplyNoticeInput, SupplyPlan } from './supplyNotice'

export enum StoreOrderFlowStatus {
  ShoppingCart = 0,
  Submitted = 1,
  Completed = 2,
  Picking = 3,
}

export interface StoreOrderStatusOption {
  value: StoreOrderFlowStatus
  label: string
  color: string
}

export const StoreOrderStatusOptions: StoreOrderStatusOption[] = [
  { value: StoreOrderFlowStatus.ShoppingCart, label: '购物车', color: 'default' },
  { value: StoreOrderFlowStatus.Submitted, label: '已提交', color: 'processing' },
  { value: StoreOrderFlowStatus.Completed, label: '已完成', color: 'success' },
  { value: StoreOrderFlowStatus.Picking, label: '配货中', color: 'warning' },
]

export const StoreOrderStatusLabelMap = Object.fromEntries(
  StoreOrderStatusOptions.map((item) => [item.value, item.label]),
) as Record<StoreOrderFlowStatus, string>

export const StoreOrderStatusColorMap = Object.fromEntries(
  StoreOrderStatusOptions.map((item) => [item.value, item.color]),
) as Record<StoreOrderFlowStatus, string>

export interface StoreOrderBranchOption {
  guid: string
  code: string
  name: string
}

export interface StoreOrderListQuery {
  keyword?: string
  /** 商品维度关键字：按货号、条码或商品名筛选包含该商品的订单。 */
  productKeyword?: string
  storeCode?: string
  storeCodes?: string[]
  startDate?: string
  endDate?: string
  statusList?: StoreOrderFlowStatus[]
  columnFilters?: StoreOrderListColumnFilters
  pageNumber: number
  pageSize: number
  sortBy?: string
  sortDescending?: boolean
}

export interface StoreOrderListColumnFilters {
  orderNo?: string
  outboundDateStart?: string
  outboundDateEnd?: string
  totalQuantityMin?: number
  totalQuantityMax?: number
  totalOrderAmountMin?: number
  totalOrderAmountMax?: number
  totalOrderVolumeMin?: number
  totalOrderVolumeMax?: number
  totalAllocVolumeMin?: number
  totalAllocVolumeMax?: number
  totalAllocQuantityMin?: number
  totalAllocQuantityMax?: number
  importTotalAmountMin?: number
  importTotalAmountMax?: number
  remarks?: string
  createdAtStart?: string
  createdAtEnd?: string
  updatedBy?: string
  updatedAtStart?: string
  updatedAtEnd?: string
}

export interface StoreOrderListItem {
  orderGUID: string
  orderNo: string
  storeCode?: string
  storeName?: string
  orderDate?: string
  outboundDate?: string
  flowStatus: StoreOrderFlowStatus
  totalAmount: number
  oemTotalAmount: number
  importTotalAmount: number
  totalOrderAmount: number
  totalQuantity: number
  totalAllocQuantity: number
  totalOrderVolume?: number
  totalAllocVolume?: number
  remarks?: string
  /** 订单来源：不带 = 分店自己下的单；1 = 总部配货（「仓库配货」页生成）。 */
  sourceType?: number | null
  createdAt?: string
  createdBy?: string
  updatedAt?: string
  updatedBy?: string
}

/** 订单来源：总部配货。与后端 WareHouseOrderSources.HqAllocation 对应。 */
export const STORE_ORDER_SOURCE_HQ_ALLOCATION = 1

export interface StoreOrderListResult {
  items: StoreOrderListItem[]
  total: number
  page: number
  pageSize: number
}

export type StoreOrderImportPriceVarianceDirection = 'all' | 'increase' | 'decrease'

export interface StoreOrderImportPriceVarianceQuery {
  keyword?: string
  storeCode?: string
  storeCodes?: string[]
  supplierCode?: string
  orderNo?: string
  startDate?: string
  endDate?: string
  varianceDirection?: StoreOrderImportPriceVarianceDirection
  pageNumber: number
  pageSize: number
  sortBy?: string
  sortDescending?: boolean
}

export interface StoreOrderImportPriceVarianceItem {
  productCode: string
  itemNumber?: string
  productName?: string
  productImage?: string
  supplierCode?: string
  supplierName?: string
  domesticPrice?: number
  warehouseImportPrice?: number
  unitVolume?: number
  packingQuantity?: number
  firstContainerImportPrice: number
  allocQuantityTotal: number
  originalImportAmountTotal: number
  baselineImportAmountTotal: number
  varianceAmountTotal: number
  detailCount: number
  firstContainerCode?: string
  firstContainerNumber?: string
  firstContainerDate?: string
}

export interface StoreOrderImportPriceVarianceSummary {
  totalRows: number
  originalImportAmountTotal: number
  baselineImportAmountTotal: number
  varianceAmountTotal: number
}

export interface StoreOrderImportPriceVarianceSupplierSummary {
  supplierCode?: string
  supplierName?: string
  productCount: number
  detailCount: number
  originalImportAmountTotal: number
  baselineImportAmountTotal: number
  increaseVarianceAmountTotal: number
  decreaseVarianceAmountTotal: number
  varianceAmountTotal: number
}

export interface StoreOrderImportPriceVarianceResult {
  items: StoreOrderImportPriceVarianceItem[]
  total: number
  page: number
  pageSize: number
  summary: StoreOrderImportPriceVarianceSummary
  supplierSummaries: StoreOrderImportPriceVarianceSupplierSummary[]
}

export interface StoreOrderImportPriceVarianceDomesticPriceUpdatePayload {
  productCode: string
  domesticPrice: number
}

export interface StoreOrderImportPriceVarianceDomesticPriceUpdateResult {
  productCode: string
  domesticPrice: number
}

export interface StoreOrderImportPriceVarianceWarehouseImportPriceUpdatePayload {
  productCode: string
  warehouseImportPrice: number
}

export interface StoreOrderImportPriceVarianceWarehouseImportPriceUpdateResult {
  productCode: string
  warehouseImportPrice: number
}

export interface StoreOrderImportPriceVarianceWarehouseImportPriceBatchUpdatePayload {
  productCodes: string[]
  warehouseImportPrice: number
}

export interface StoreOrderImportPriceVarianceWarehouseImportPriceBatchUpdateResult {
  updatedCount: number
  warehouseImportPrice: number
  productCodes: string[]
}

export interface StoreOrderImportPriceVarianceDetailQuery extends StoreOrderImportPriceVarianceQuery {
  productCode: string
}

export interface StoreOrderImportPriceVarianceDetailItem {
  orderGUID: string
  detailGUID: string
  orderNo?: string
  orderDate?: string
  storeCode?: string
  storeName?: string
  productCode?: string
  itemNumber?: string
  productName?: string
  orderImportPrice: number
  firstContainerImportPrice: number
  allocQuantity: number
  originalImportAmount: number
  baselineImportAmount: number
  varianceAmount: number
  firstContainerCode?: string
  firstContainerNumber?: string
  firstContainerDate?: string
}

export interface StoreOrderImportPriceVarianceDetailResult {
  items: StoreOrderImportPriceVarianceDetailItem[]
  total: number
  page: number
  pageSize: number
  summary: StoreOrderImportPriceVarianceSummary
}

export interface CreateStoreOrderPayload {
  storeCode: string
  remarks?: string
}

export interface CopyStoreOrderPayload {
  sourceOrderGUID: string
  targetStoreCode: string
  copyOrderQuantity: boolean
  copyAllocQuantity: boolean
}

export interface CopyStoreOrderResult {
  orderGUID: string
  orderNo?: string
}

export interface StoreOrderStatusUpdatePayload {
  orderGUID: string
  newStatus: StoreOrderFlowStatus
}

export interface StoreOrderBatchStatusUpdatePayload {
  orderGUIDs: string[]
  newStatus: StoreOrderFlowStatus
}

export interface UnmatchedStoreOrderGroup {
  sourceStoreCode: string
  sourceStoreName?: string
  orderCount: number
  latestOrderDate?: string
}

export interface StoreOrderStoreCodeMapping {
  sourceStoreCode: string
  targetStoreCode: string
}

export interface StoreOrderBatchMapStoreCodePayload {
  mappings: StoreOrderStoreCodeMapping[]
}

export interface StoreOrderStoreCodeMappingResultItem {
  sourceStoreCode: string
  targetStoreCode: string
  updatedCount: number
  skippedCount: number
}

export interface StoreOrderBatchMapStoreCodeResult {
  updatedCount: number
  skippedCount: number
  items: StoreOrderStoreCodeMappingResultItem[]
}

export interface SyncMissingStoreOrdersResult {
  success: boolean
  message: string
  mode?: StoreOrderSyncMode
  runId?: string
  ordersSynced: number
  detailsSynced: number
  ordersUpdated: number
  detailsUpdated: number
  ordersSoftDeleted?: number
  detailsSoftDeleted?: number
  hqOrderCount?: number
  hqDetailCount?: number
  shadowRowCount?: number
  durationMs?: number
  errors?: string[]
}

export interface SyncMissingStoreOrdersPayload {
  storeCodes?: string[]
  storeCode?: string
}

export type StoreOrderSyncMode = 'Full' | 'Incremental'
export type StoreOrderSyncConflictStrategy = 'LatestWins' | 'HqWins'

export interface StoreOrderHqSyncPayload extends SyncMissingStoreOrdersPayload {
  startDate?: string
  endDate?: string
  conflictStrategy?: StoreOrderSyncConflictStrategy
}

export type StoreOrderSyncJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed'

export interface StoreOrderSyncJobResult {
  jobId: string
  status: StoreOrderSyncJobStatus
  mode?: StoreOrderSyncMode
  conflictStrategy?: StoreOrderSyncConflictStrategy
  message?: string
  success?: boolean
  storeCodes?: string[]
  startDate?: string
  endDate?: string
  ordersSynced?: number
  detailsSynced?: number
  ordersUpdated?: number
  detailsUpdated?: number
  ordersSoftDeleted?: number
  detailsSoftDeleted?: number
  skippedOrdersBecauseLocalNewer?: number
  skippedDetailsBecauseLocalNewer?: number
  hqOrderCount?: number
  hqDetailCount?: number
  shadowRowCount?: number
  durationMs?: number
  errors?: string[]
}

/** 退货原因码（与后端一致，见方案 §9）。 */
export type StoreOrderReturnReason = 'damaged' | 'wrongItem' | 'overShipped' | 'quality' | 'nearExpiry' | 'other'
/** 退货处置：0 回仓可售，1 报损不回库。 */
export type StoreOrderReturnDisposition = 0 | 1
/** 发票 / 退款单：净额 < 0 时为 creditNote。 */
export type StoreOrderDocumentType = 'invoice' | 'creditNote'

// 'return' = 退货行（allocQuantity < 0），后端 statFilter="return" 按退货行过滤。
export type StoreOrderDetailStatFilter = 'all' | 'orderedNotShipped' | 'shippedWithoutOrder' | 'return'

export type StoreOrderDetailSortField =
  | 'itemNumber'
  | 'productName'
  | 'barcode'
  | 'locationCode'
  | 'quantity'
  | 'allocQuantity'
  | 'importPrice'
  | 'importAmount'
  | 'allocatedImportAmount'
  | 'isActive'

export interface StoreOrderDetailColumnFilters {
  itemNumber?: string
  productName?: string
  barcode?: string
  locationCode?: string
  quantityMin?: number
  quantityMax?: number
  allocQuantityMin?: number
  allocQuantityMax?: number
  importPriceMin?: number
  importPriceMax?: number
  isActive?: boolean
}

export interface StoreOrderDetailQuery {
  pageNumber: number
  pageSize: number
  keyword?: string
  statFilter?: StoreOrderDetailStatFilter
  columnFilters?: StoreOrderDetailColumnFilters
  sortBy?: StoreOrderDetailSortField
  sortDescending?: boolean
}

export interface StoreOrderDetailLine {
  detailGUID: string
  productCode: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  quantity: number
  allocQuantity?: number
  price: number
  amount: number
  importPrice: number
  importAmount: number
  allocatedImportAmount?: number
  volume?: number
  totalVolume?: number
  orderVolume?: number
  allocVolume?: number
  minOrderQuantity: number
  isActive: boolean
  locationCode?: string
  rrp?: number
  /** 退货行（allocQuantity < 0）才有值：退货原因码，取值见 STORE_ORDER_RETURN_REASONS。 */
  returnReason?: StoreOrderReturnReason | null
  /** 退货处置：0 回仓可售 / 1 报损不回库；仅记录，不联动库存。 */
  returnDisposition?: StoreOrderReturnDisposition | null
  returnNote?: string | null
}

export interface StoreOrderInvoiceEmailSentInfo {
  /** 已发送邮件对应的单据类型；旧后端不返回，按发票处理。 */
  documentType?: StoreOrderDocumentType
  hasSent: boolean
  sentAt?: string
  toEmail?: string
  jobId?: string
}

export interface StoreOrderDetail {
  orderGUID: string
  orderNo?: string
  storeCode?: string
  storeName?: string
  totalAmount: number
  totalQuantity: number
  totalImportAmount: number
  totalAllocatedImportAmount?: number
  totalVolume: number
  totalOrderVolume?: number
  totalAllocVolume?: number
  remarks?: string
  shippingFee?: number
  orderDate?: string
  outboundDate?: string
  storeAddress?: string
  storeContactEmail?: string
  flowStatus?: StoreOrderFlowStatus
  totalAllocQuantity?: number
  totalSKU?: number
  itemsTotal: number
  invoiceEmailSentInfo?: StoreOrderInvoiceEmailSentInfo
  orderedNotShippedCount?: number
  shippedWithoutOrderCount?: number
  /** 正发货行 allocQuantity × importPrice 之和（≥ 0）；totalAllocatedImportAmount 仍是净额。 */
  totalShipImportAmount?: number
  /** 退货行金额之和（≤ 0）。 */
  totalReturnImportAmount?: number
  /** 退货行数。 */
  returnLineCount?: number
  /** 退回件数（正数）。 */
  totalReturnQuantity?: number
  /** 单据类型：净额 < 0 为退款单；旧后端不返回时前端按净额推导。 */
  documentType?: StoreOrderDocumentType
  items: StoreOrderDetailLine[]
}

export interface StoreOrderProductQuery {
  storeCode?: string
  itemNumber?: string
  productName?: string
  categoryGUID?: string
  localSupplierCode?: string
  supplierCode?: string
  excludeExistingWarehouseProducts?: boolean
  includeInactiveWarehouseProducts?: boolean
  excludeOrderGUID?: string
  pageNumber: number
  pageSize: number
  sortBy?: string
  sortDescending?: boolean
  grade?: string
  columnFilters?: StoreOrderProductColumnFilters
}

export interface StoreOrderProductColumnFilters {
  itemNumber?: string
  productName?: string
  supplierKeyword?: string
  barcode?: string
  stockQuantityMin?: number
  stockQuantityMax?: number
  minOrderQuantityMin?: number
  minOrderQuantityMax?: number
  importPriceMin?: number
  importPriceMax?: number
}

export interface StoreOrderProductItem {
  productCode: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  localSupplierCode?: string
  localSupplierName?: string
  domesticSupplierCode?: string
  domesticSupplierName?: string
  categoryName?: string
  warehouseCategoryGUID?: string
  oemPrice?: number
  minOrderQuantity: number
  stockQuantity: number
  isInStock: boolean
  packQty?: number
  importPrice?: number
  grade?: string
}

export interface StoreOrderDynamicData {
  productCode: string
  lastOrderDate?: string
  lastQuantity?: number
  lastAllocQuantity?: number
  cartQuantity: number
  // 最近来货日至今的销量；后端未返回或不可用时为 null/undefined，卡片据此隐藏 Sales 入口。
  salesQuantitySinceLastArrival?: number | null
  // 来货后销量的起算日（最近来货出库日期）；与 Sales 同批从 summary 接口回填。
  lastArrivalDate?: string | null
  // 最近一次送货的订单（出库最晚的那张）：送货数量、订货数量（仓库主动配送时为 0）、订货日期；与来货日期同批回填。
  lastArrivalQuantity?: number | null
  lastArrivalOrderQuantity?: number | null
  lastArrivalOrderDate?: string | null
  // 来货后销量的实际统计起点（来货日与日统计数据起点 2024-09-14 取较晚者）。
  salesStartDate?: string | null
  // 去年同期（往前推 364 天、同星期几起算）窗口起点与未来 30 / 60 天本店销量；
  // 分店未启用 POS、去年此时没数据或旧后端时为 null/undefined，卡片与工具栏开关据此隐藏。
  lastYearWindowStartDate?: string | null
  lastYearSalesQuantity30Days?: number | null
  lastYearSalesQuantity60Days?: number | null
}

export interface StoreOrderDynamicDataRequest {
  storeCode: string
  productCodes: string[]
  includeSales?: boolean
}

export interface StoreOrderProductSalesSummaryQuery {
  storeCode: string
  productCodes: string[]
}

export interface StoreOrderProductSalesSummaryItem {
  productCode: string
  salesQuantitySinceLastArrival: number | null
  lastArrivalDate: string | null
  lastArrivalQuantity: number | null
  lastArrivalOrderQuantity: number | null
  lastArrivalOrderDate: string | null
  salesStartDate: string | null
  lastYearWindowStartDate: string | null
  lastYearSalesQuantity30Days: number | null
  lastYearSalesQuantity60Days: number | null
}

export interface StoreOrderCartItem {
  detailGUID: string
  productCode: string
  itemNumber?: string
  barcode?: string
  productName?: string
  productImage?: string
  price: number
  quantity: number
  allocQuantity?: number
  amount: number
  importPrice: number
  importAmount: number
  allocatedImportAmount?: number
  volume?: number
  totalVolume?: number
  minOrderQuantity: number
  isActive: boolean
  /** 仓库登记的后续供货计划；只在已下架且有未关闭说明时有值，旧后端不返回。 */
  supplyPlan?: SupplyPlan | null
  locationCode?: string
  rrp?: number
}

/** 提交时因暂停供货而保留在购物车里的一行。 */
export interface SubmitStoreOrderKeptLine {
  detailGUID?: string
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  quantity?: number
  supplyPlan?: SupplyPlan | null
}

/** 提交订单结果：在供货的行进单，暂停供货的行保留在购物车。旧后端只返回 true，归一化后 keptLines 为空。 */
export interface SubmitStoreOrderResult {
  submitted: boolean
  orderGUID?: string | null
  orderNo?: string | null
  submittedLineCount: number
  keptLines: SubmitStoreOrderKeptLine[]
  keptCartOrderGUID?: string | null
}

export interface StoreOrderCart {
  orderGUID: string
  orderNo?: string
  storeCode?: string
  storeName?: string
  totalAmount: number
  totalQuantity: number
  totalSKU?: number
  totalImportAmount: number
  totalAllocatedImportAmount?: number
  totalVolume: number
  remarks?: string
  shippingFee?: number
  orderDate?: string
  outboundDate?: string
  storeAddress?: string
  storeContactEmail?: string
  flowStatus?: StoreOrderFlowStatus
  invoiceEmailSentInfo?: StoreOrderInvoiceEmailSentInfo
  isSummaryOnly?: boolean
  items: StoreOrderCartItem[]
}

export interface StoreOrderProductListResult {
  items: StoreOrderProductItem[]
  total: number
  page: number
  pageSize: number
}

export type StoreOrderPasteTargetField = 'quantity' | 'allocQuantity'
export type StoreOrderPasteAction = 'replace' | 'append' | 'skip'

export interface StoreOrderBatchLookupItem {
  lookupCode: string
  product?: StoreOrderProductItem
  /** 命中的是商品主档里的非仓库商品；旧后端不返回。 */
  isNonWarehouseProduct?: boolean
  /** 同一个码对应多个非仓库商品时的候选，此时 product 为空，需要用户选定。 */
  candidates?: StoreOrderProductItem[] | null
}

export interface StoreOrderScanLookupResult {
  barcode: string
  items: StoreOrderProductItem[]
}

export type StoreOrderScanStatus =
  | 'ready'
  | 'scanning'
  | 'added'
  | 'multiple'
  | 'not_found'
  | 'blocked'
  | 'error'

export interface AddStoreOrderLinePayload {
  orderGUID: string
  productCode: string
  /** 加入商品：正数按原行为；负数 = 一步建出退货行（需 Warehouse.StoreOrderReturn 且必须带 returnReason）。 */
  quantity: number
  returnReason?: StoreOrderReturnReason
  returnDisposition?: StoreOrderReturnDisposition
  returnNote?: string
}

export interface BatchAddStoreOrderLinePayload {
  orderGUID: string
  items: Array<{
    productCode: string
    quantity: number
    importPrice?: number
    returnReason?: StoreOrderReturnReason
    returnDisposition?: StoreOrderReturnDisposition
    returnNote?: string
  }>
}

export interface UpdateStoreOrderLinePayload {
  orderGUID: string
  productCode: string
  allocQuantity: number
  importPrice?: number
  syncImportPrice?: boolean
  returnReason?: StoreOrderReturnReason
  returnDisposition?: StoreOrderReturnDisposition
  returnNote?: string
}

export interface RemoveStoreOrderLinePayload {
  orderGUID: string
  detailGUID: string
}

export interface BatchUpdateStoreOrderLinePayload {
  orderGUID: string
  items: Array<{
    detailGUID?: string
    productCode: string
    /** 批量更新接口里的 quantity 表示发货数（allocQuantity）；退货行为负数。 */
    quantity?: number
    importPrice?: number
    syncImportPrice?: boolean
    /** 仅发货数为负（退货行）时携带；缺 returnReason 后端会拒绝。 */
    returnReason?: StoreOrderReturnReason
    returnDisposition?: StoreOrderReturnDisposition
    returnNote?: string
  }>
}

export interface RefreshStoreOrderImportPricesPayload {
  orderGUID: string
  detailGUIDs?: string[]
}

export interface RefreshStoreOrderImportPricesResult {
  updatedCount: number
  unchangedCount: number
  skippedCount: number
  missingWarehousePriceCount: number
}

export interface UpdateStoreOrderProductStatusPayload {
  productCode: string
  isActive: boolean
  /** 下架时随请求登记的供货说明；上架时不传。 */
  supplyNotice?: SupplyNoticeInput
}

export interface BatchUpdateStoreOrderProductStatusPayload {
  productCodes: string[]
  isActive: boolean
  /** 下架时随请求登记的供货说明；上架时不传。 */
  supplyNotice?: SupplyNoticeInput
}

export interface UpdateStoreOrderHeaderPayload {
  orderGUID: string
  remarks?: string
  shippingFee?: number
  storeCode?: string
  orderDate?: string
}

export interface UpdateStoreOrderOutboundDatePayload {
  orderGUID: string
  outboundDate?: string
  completeOrder?: boolean
}

export interface UpdateStoreOrderStoreContactPayload {
  orderGUID: string
  storeCode: string
  address?: string
  contactEmail?: string
}

export interface SendStoreOrderInvoiceEmailPayload {
  orderGUID: string
  toEmail: string
  subject?: string
  body?: string
  /** 发件邮箱账号 ID；不传时后端使用默认发件账号 */
  fromAccountId?: string
}

export interface TranslateStoreOrderInvoiceEmailTextPayload {
  orderGUID: string
  targetLanguage: 'zh' | 'en'
  subject?: string
  body?: string
}

export interface TranslateStoreOrderInvoiceEmailTextResult {
  subject?: string
  body?: string
}

export type StoreOrderInvoiceEmailJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed'

export interface StoreOrderInvoiceEmailJobResult {
  jobId: string
  status: StoreOrderInvoiceEmailJobStatus
  message?: string
  orderGUID?: string
  toEmail?: string
  createdAt?: string
  completedAt?: string
}

export type StoreOrderPasteReplaceJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed'

export interface StoreOrderPasteReplaceJobResult {
  jobId: string
  status: StoreOrderPasteReplaceJobStatus
  message?: string
  orderGUID?: string
  targetField?: StoreOrderPasteTargetField
  totalCount?: number
  importedCount?: number
  skippedCount?: number
  createdAt?: string
  completedAt?: string
}

export interface StoreOrderBatchLookupPayload {
  codes: string[]
}

export interface PasteReplaceStoreOrderLinesPayload {
  orderGUID: string
  targetField: StoreOrderPasteTargetField
  items: Array<{
    productCode: string
    /** 写入目标是发货数量时，负数 = 导入退货行（需 Warehouse.StoreOrderReturn 且必须带 returnReason）。 */
    quantity: number
    importPrice?: number
    action?: StoreOrderPasteAction
    /** 仅退货行（quantity < 0）携带。 */
    returnReason?: StoreOrderReturnReason
    returnDisposition?: StoreOrderReturnDisposition
    returnNote?: string
  }>
}

// 商品活动记录类型：订货发货行、销售行或区间小计行。
export type StoreOrderProductActivityRecordType = 'order' | 'sales' | 'salesSubtotal'

// 商品活动记录筛选维度；all 表示合并一张时间轴表格。
export type StoreOrderProductActivityFilter = 'all' | 'order' | 'sales'

// 商品“订货 · 发货 · 销售”合并活动历史分页查询参数。
export interface StoreOrderProductActivityHistoryQuery {
  storeCode: string
  productCode: string
  pageNumber: number
  pageSize: number
  recordType: StoreOrderProductActivityFilter
}

// 商品活动历史行。订货行带订单字段，销售行带销量字段；未知/缺失字段由服务归一化防御。
export interface StoreOrderProductActivityHistoryItem {
  recordType: StoreOrderProductActivityRecordType
  recordDate?: string
  periodStartDate?: string
  periodEndDate?: string
  orderGUID?: string
  orderNo?: string
  orderDate?: string
  outboundDate?: string
  flowStatus?: number
  quantity?: number
  allocQuantity?: number
  salesQuantity?: number
  averagePrice?: number | null
}

// 商品活动历史分页结果，含紧凑摘要。
export interface StoreOrderProductActivityHistoryResult {
  items: StoreOrderProductActivityHistoryItem[]
  total: number
  pageNumber: number
  pageSize: number
  lastArrivalDate?: string | null
  endDate?: string | null
  latestOrderQuantity?: number
  latestAllocQuantity?: number
  totalSalesQuantity?: number
}
