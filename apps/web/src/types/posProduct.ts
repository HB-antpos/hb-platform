import type { SupplierCategorySource, SupplierCategoryUpdatePayload } from './localSupplierCategory'

export interface PosProductDto {
  productCode: string
  barcode: string
  productName: string
  productNameCn?: string
  itemNumber?: string
  localSupplierCode?: string
  localSupplierName?: string
  categoryGuid?: string
  categoryName?: string
  warehouseCategoryGuid?: string
  /** 供应商分类：非 200 来自网站采集或人工指定；200 由服务端用仓库分类填充。 */
  supplierCategoryGuid?: string
  supplierCategoryName?: string
  /** 完整路径，形如 "A > B > C"。 */
  supplierCategoryPath?: string
  supplierCategorySource?: SupplierCategorySource
  domesticSupplierCode?: string
  domesticSupplierName?: string
  purchasePrice: number
  retailPrice: number
  unitWeight?: number
  isActive: boolean
  isSet?: boolean
  setCount?: number
  storeCode?: string
  storeName?: string
  hqProductCode?: string
  productImage?: string
  productType?: number
  middlePackageQuantity?: number
  isAutoPricing?: boolean
  isSpecialProduct?: boolean
  storeRecordCount?: number
  createdAt?: string
  updatedAt?: string
}

export interface ProductStoreRecordDto {
  storeCode?: string
  storeName?: string
  storeProductCode?: string
  purchasePrice?: number
  storeRetailPriceValue?: number
  discountRate?: number
  isActive: boolean
  isAutoPricing: boolean
  isSpecialProduct: boolean
  updatedAt?: string
  updatedBy?: string
}

export interface PosProductFilterParams {
  pageIndex?: number
  pageSize?: number
  keyword?: string
  supplierCode?: string
  categoryGuid?: string
  warehouseCategoryGuid?: string
  /** 供应商分类筛选（服务端展开子树）；200 的分类走 warehouseCategoryGuid。 */
  supplierCategoryGuid?: string
  /** 只看当前供应商下未归类的商品。 */
  supplierCategoryUnassignedOnly?: boolean
  isActive?: boolean
  isSet?: boolean
  storeRecordCountMin?: number
  storeRecordCountMax?: number
  storeCode?: string
  sortBy?: string
  sortOrder?: 'ascend' | 'descend'
  columnFilters?: PosProductColumnFilters
}

export type PosProductTextFilterOperator = 'contains' | 'equals' | 'startsWith' | 'endsWith'
export type PosProductNumberFilterOperator = 'equals' | 'between' | 'gte' | 'lte'
export type PosProductDateFilterOperator = 'equals' | 'between' | 'gte' | 'lte'
export type PosProductColumnFilters = Record<string, string[]>

// 供应商分类三态字段（supplierCategoryGUID / clearSupplierCategory）见 SupplierCategoryUpdatePayload。
export interface BatchUpdatePosProductDto extends SupplierCategoryUpdatePayload {
  productCode: string
  retailPrice?: number
  purchasePrice?: number
  middlePackageQuantity?: number
  isAutoPricing?: boolean | null
  isSpecialProduct?: boolean | null
  isActive?: boolean | null
  categoryGuid?: string
  localSupplierCode?: string
  productName?: string
  englishName?: string
  unitWeight?: number
}

export interface CreateProductWithPricesDto {
  productName: string
  productCategoryGUID?: string
  productImage?: string
  barcode?: string
  itemNumber?: string
  localSupplierCode?: string
  purchasePrice?: number
  retailPrice?: number
  isAutoPricing: boolean
  isSpecialProduct: boolean
  isActive?: boolean
  productType?: 0
}

export interface CreateProductWithPricesResultDto {
  productCode: string
  storeProductCodes: Record<string, string>
  product?: PosProductDto
}

/**
 * 同步到分店的两种模式：
 * - DirectUpdate 直接改价：立即写分店价，价格变了的分店收到「待换标签」；
 * - NotifyStores 通知分店改价：零售价 / 折扣不写，价格不同的分店收到「需改价」。
 */
export type SyncProductsToStoresMode = 'DirectUpdate' | 'NotifyStores'

export interface SyncProductsToStoresRequest {
  productCodes: string[]
  storeCodes: string[]
  overwrite?: boolean
  fields: SyncProductsToStoresField[]
  mode?: SyncProductsToStoresMode
  /** 只补空值（仅直接改价有效）：分店已有值的字段不改。 */
  onlyFillEmpty?: boolean
  /** 跳过分店标为「特殊商品」的记录，后端默认 true。 */
  skipSpecialProducts?: boolean
  /** 为价格变化的分店创建换标签 / 改价任务，后端默认 true。 */
  createPriceTasks?: boolean
}

export type SyncProductsToStoresField =
  | 'purchasePrice'
  | 'retailPrice'
  | 'discountRate'
  | 'isAutoPricing'
  | 'isSpecialProduct'

export interface SyncProductsToStoresPriceTaskSummary {
  labelOnlyCreated: number
  priceUpdateCreated: number
  refreshed: number
  convertedToLabelOnly: number
  closed: number
  unchanged: number
  notNotified: number
  labelOnlyStoreCodes: string[]
  priceUpdateStoreCodes: string[]
}

export interface SyncProductsToStoresResult {
  createdCount: number
  updatedCount: number
  failedCount: number
  successCount?: number
  errors: string[]
  message?: string
  mode?: SyncProductsToStoresMode
  storeRetailPriceCreatedCount?: number
  storeRetailPriceUpdatedCount?: number
  skippedSpecialCount?: number
  failedStoreCodes?: string[]
  priceTasks?: SyncProductsToStoresPriceTaskSummary | null
  priceTaskError?: string | null
}

export type SyncProductsToStoresPreviewOutcome =
  | 'LabelOnly'
  | 'PriceUpdate'
  | 'Unchanged'
  | 'Updated'
  | 'Created'
  | 'SkippedSpecial'
  | 'SpecialNoTask'
  | 'NotNotified'
  | 'TaskClosed'

export interface SyncProductsToStoresPreviewRow {
  storeCode: string
  storeName?: string | null
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  hasRecord: boolean
  retailPriceBefore?: number | null
  retailPriceAfter?: number | null
  purchasePriceBefore?: number | null
  purchasePriceAfter?: number | null
  discountRateBefore?: number | null
  discountRateAfter?: number | null
  isAutoPricingBefore?: boolean | null
  isAutoPricingAfter?: boolean | null
  outcome: SyncProductsToStoresPreviewOutcome
  existingTaskKind?: string | null
}

export interface SyncProductsToStoresPreviewProduct {
  productCode: string
  itemNumber?: string | null
  productName?: string | null
  purchasePrice?: number | null
  /** 要同步的零售价：仓库零售价优先，其次商品主档（与价格任务同一口径）。 */
  retailPrice?: number | null
  /** 商品管理里的零售价，和 retailPrice 不同时提示「按仓库零售价同步」。 */
  productRetailPrice?: number | null
  isAutoPricing: boolean
  suggestedDiscountRate?: number | null
}

export interface SyncProductsToStoresPreview {
  mode: SyncProductsToStoresMode
  totalProducts: number
  totalStores: number
  totalRows: number
  labelOnlyCount: number
  priceUpdateCount: number
  unchangedCount: number
  updatedCount: number
  createdCount: number
  skippedSpecialCount: number
  specialNoTaskCount: number
  notNotifiedCount: number
  taskClosedCount: number
  retailChangedStoreCount: number
  priceTasksAvailable: boolean
  rowsTruncated: boolean
  rows: SyncProductsToStoresPreviewRow[]
  products: SyncProductsToStoresPreviewProduct[]
  /** 各店已有记录的选中商品数（不在里面 = 0）。 */
  storeRecordCounts: Record<string, number>
}

export type SyncProductsToStoresJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed' | (string & {})

export interface SyncProductsToStoresJobResult {
  jobId: string
  status: SyncProductsToStoresJobStatus
  operationId?: string
  result?: SyncProductsToStoresResult
  message?: string
  isDuplicateRequest?: boolean
  errors?: string[]
}

export interface BatchUpdateProductStoreRecordsChanges {
  purchasePrice?: number
  storeRetailPriceValue?: number
  discountRate?: number
  isAutoPricing?: boolean
  isSpecialProduct?: boolean
  isActive?: boolean
}

export interface BatchUpdateProductStoreRecordsRequest {
  storeCodes: string[]
  changes: BatchUpdateProductStoreRecordsChanges
}

export interface BatchUpdateProductStoreRecordsResult {
  successCount: number
  failedCount: number
  errors: string[]
}

export interface PushProductsToHqItem {
  productCode?: string
  localSupplierCode?: string
  itemNumber?: string
  productName?: string
  englishName?: string
  barcode?: string
  imageUrl?: string
  domesticPrice?: number
  importPrice?: number
  oemPrice?: number
  isNewProduct: boolean
  warehouseIsActive?: boolean
}

export interface PushProductsToHqStoreOption {
  storeCode: string
  storeName?: string
}

export type PushProductsToHqUpdateField =
  | 'itemNumber'
  | 'barcode'
  | 'productName'
  | 'englishName'
  | 'productType'
  | 'image'
  | 'purchasePrice'
  | 'retailPrice'
  | 'middlePackQuantity'
  | 'supplierCode'
  | 'storePurchasePrice'
  | 'storeRetailPrice'
  | 'inventoryDomesticPrice'
  | 'inventoryImportPrice'
  | 'inventoryOemPrice'
  | 'productSetCodes'
  | 'storeMultiCodes'

export interface PushProductsToHqUpdateFieldOption {
  value: PushProductsToHqUpdateField
  labelKey: string
  fallbackLabel: string
}

// 发送到 HQ 的字段弹窗在多个页面复用，集中维护可以避免新增字段后页面清单不一致。
export const pushProductsToHqUpdateFieldOptions = [
  { value: 'itemNumber', labelKey: 'containers.updateFields.hqItemNumber', fallbackLabel: '货号' },
  { value: 'barcode', labelKey: 'containers.updateFields.hqBarcode', fallbackLabel: '条码' },
  { value: 'productName', labelKey: 'containers.updateFields.hqProductName', fallbackLabel: '商品名称' },
  { value: 'englishName', labelKey: 'containers.updateFields.hqEnglishName', fallbackLabel: '英文名称' },
  { value: 'productType', labelKey: 'containers.updateFields.hqProductType', fallbackLabel: '商品类型' },
  { value: 'image', labelKey: 'containers.updateFields.hqImage', fallbackLabel: '商品图片' },
  { value: 'purchasePrice', labelKey: 'containers.updateFields.hqPurchasePrice', fallbackLabel: '商品字典进货价' },
  { value: 'retailPrice', labelKey: 'containers.updateFields.hqRetailPrice', fallbackLabel: '商品字典零售价' },
  { value: 'middlePackQuantity', labelKey: 'containers.updateFields.hqMiddlePackQuantity', fallbackLabel: '中包数量' },
  { value: 'supplierCode', labelKey: 'containers.updateFields.hqSupplierCode', fallbackLabel: '供应商编码' },
  { value: 'storePurchasePrice', labelKey: 'containers.updateFields.hqStorePurchasePrice', fallbackLabel: 'HQ 分店进货价' },
  { value: 'storeRetailPrice', labelKey: 'containers.updateFields.hqStoreRetailPrice', fallbackLabel: 'HQ 分店零售价' },
  { value: 'inventoryDomesticPrice', labelKey: 'containers.updateFields.hqInventoryDomesticPrice', fallbackLabel: 'HQ 库存国内价' },
  { value: 'inventoryImportPrice', labelKey: 'containers.updateFields.hqInventoryImportPrice', fallbackLabel: 'HQ 库存进口价' },
  { value: 'inventoryOemPrice', labelKey: 'containers.updateFields.hqInventoryOemPrice', fallbackLabel: 'HQ 库存零售价' },
  { value: 'productSetCodes', labelKey: 'containers.updateFields.hqProductSetCodes', fallbackLabel: 'HQ 一品多码' },
  { value: 'storeMultiCodes', labelKey: 'containers.updateFields.hqStoreMultiCodes', fallbackLabel: 'HQ 分店一品多码' },
] as const satisfies readonly PushProductsToHqUpdateFieldOption[]

type PushProductsToHqUpdateFieldOptionValue = (typeof pushProductsToHqUpdateFieldOptions)[number]['value']
type MissingPushProductsToHqUpdateFieldOption = Exclude<PushProductsToHqUpdateField, PushProductsToHqUpdateFieldOptionValue>
const assertAllPushProductsToHqUpdateFieldsCovered: Record<MissingPushProductsToHqUpdateFieldOption, never> = {}
void assertAllPushProductsToHqUpdateFieldsCovered

export const defaultPushProductsToHqUpdateFields: PushProductsToHqUpdateField[] = pushProductsToHqUpdateFieldOptions.map((field) => field.value)

export interface PushProductsToHqRequest {
  productCodes: string[]
  items?: PushProductsToHqItem[]
  updateFields?: PushProductsToHqUpdateField[]
  targetStoreCodes?: string[]
}

export interface SyncSelectedProductsFromHqRequest {
  productCodes: string[]
}

export interface PushProductsToHqResult {
  successCount: number
  failedCount: number
  totalCount: number
  affectedRowCount?: number
  productsAdded?: number
  productsUpdated?: number
  warehouseInventoriesCreated?: number
  warehouseInventoriesUpdated?: number
  storeRetailPricesCreated?: number
  storeRetailPricesUpdated?: number
  productSetCodesCreated?: number
  productSetCodesUpdated?: number
  storeMultiCodesCreated?: number
  storeMultiCodesUpdated?: number
  errors: string[]
  message?: string
}

export interface BatchUpdateSupplierImagesRequest {
  localSupplierCode: string
  urlTemplate: string
  updateHbweb: boolean
  updateHq: boolean
  saveSupplierImageBaseUrl?: boolean
  productCodes?: string[]
}

export interface BatchUpdateSupplierImagesJobRequest extends BatchUpdateSupplierImagesRequest {
  operationId: string
}

export interface BatchUpdateSupplierImagesResult {
  totalCount: number
  hbwebUpdatedCount: number
  hqUpdatedCount: number
  hbwebSkippedExistingImageCount?: number
  hqSkippedExistingImageCount?: number
  skippedCount: number
  hqFailedCount: number
  errors: string[]
  message?: string
}

export type BatchUpdateSupplierImagesJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed'

export interface BatchUpdateSupplierImagesJobResult {
  jobId: string
  operationId?: string
  status: BatchUpdateSupplierImagesJobStatus
  request?: Partial<BatchUpdateSupplierImagesJobRequest>
  result?: BatchUpdateSupplierImagesResult
  message?: string
  errorMessage?: string
  errors?: string[]
  createdAt?: string
  startedAt?: string
  completedAt?: string
}

export interface HqProductSyncResult {
  addedCount?: number
  updatedCount?: number
  deletedCount?: number
  totalCount?: number
  errorCount?: number
  message?: string
  totalHqProducts?: number
  totalLocalProducts?: number
  productsAdded?: number
  productsUpdated?: number
  productsDeleted?: number
  productsSoftDeleted?: number
  storeRetailPricesCreated?: number
  storeRetailPricesUpdated?: number
  storeRetailPricesDeleted?: number
  productSetCodesCreated?: number
  productSetCodesAdded?: number
  productSetCodesUpdated?: number
  productSetCodesDeleted?: number
  productSetCodesSoftDeleted?: number
  storeMultiCodesCreated?: number
  storeMultiCodesUpdated?: number
  storeMultiCodesDeleted?: number
  errors?: string[]
  durationMs?: number
}

export interface HqProductIncrementalSyncRequest {
  startDate?: string
}

export type HqProductSyncJobStatus = 'Queued' | 'Running' | 'Succeeded' | 'Failed'

export type HqProductSyncMode = 'Full' | 'Incremental'

export interface HqProductFullSyncJobRequest {
  operationId: string
}

export interface HqProductIncrementalSyncJobRequest extends HqProductIncrementalSyncRequest {
  operationId: string
}

export interface HqProductSyncJobResult extends HqProductSyncResult {
  jobId: string
  status: HqProductSyncJobStatus
  mode?: HqProductSyncMode
  operationId?: string
  success?: boolean
  startDate?: string
  result?: HqProductSyncResult
}
