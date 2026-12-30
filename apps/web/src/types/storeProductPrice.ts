export interface StoreProductPriceListDto {
  productCode?: string
  productName?: string
  productImage?: string
  itemNumber?: string
  barcode?: string
  localSupplierCode?: string
  localSupplierName?: string
  productType?: number
  middlePackageQuantity?: number
  isActive: boolean
  updatedAt?: string
  updatedBy?: string
  storeCode?: string
  storePurchasePrice?: number
  storeRetailPrice?: number
  isStoreAutoPricing: boolean
  isStoreSpecialProduct: boolean
  discountRate?: number
  /** 未删除的子码数量（多码条码 / 套装子项，含停用） */
  setCodeCount?: number
  /** 关键字只通过子项条码命中本商品时的命中条码；按货号、名称、主条码命中时为空 */
  matchedSetBarcode?: string
  /** 命中子码类型：1 = 套装子项，2 = 多码条码 */
  matchedSetType?: number
  matchedSetActive?: boolean
  /** 命中的子码总数（含 matchedSetBarcode） */
  matchedSetCount?: number
}

export interface StoreProductPriceQueryDto {
  storeCode?: string
  /** 多选分店；与 storeCode 合并去重，多个分店时每个商品在每个分店各占一行 */
  storeCodes?: string[]
  search?: string
  localSupplierCode?: string
  pageNumber: number
  pageSize: number
  sortBy?: string
  sortOrder?: string
  productName?: string
  productCode?: string
  itemNumber?: string
  barcode?: string
  productType?: number
  isActive?: boolean
  isSpecialProduct?: boolean
  purchasePriceGt?: number
  purchasePriceLt?: number
  retailPriceGt?: number
  retailPriceLt?: number
}

export interface BatchUpdateStoreRetailPriceDto {
  productCodes: string[]
  storeCode?: string
  purchasePrice?: number
  storeRetailPriceValue?: number
  isAutoPricing?: boolean
  isSpecialProduct?: boolean
  discountRate?: number
}

export interface SyncToOtherStoresDto {
  productCodes: string[]
  sourceStoreCode: string
  targetStoreCodes: string[]
  syncPurchasePrice: boolean
  syncRetailPrice: boolean
  syncIsAutoPricing: boolean
  syncIsSpecialProduct: boolean
  syncDiscountRate: boolean
  syncMode: 'Overwrite' | 'OnlyUpdateNull'
}

export interface CopyStoreDataDto {
  sourceStoreCode: string
  targetStoreCodes: string[]
  mode: 'Overwrite' | 'OnlyUpdateNull'
  syncPurchasePrice: boolean
  syncRetailPrice: boolean
  syncIsAutoPricing: boolean
  syncIsSpecialProduct: boolean
  syncDiscountRate: boolean
  syncMultiCode: boolean
  syncMultiCodeRetailPrice: boolean
}

export interface CopyStoreDataResultDto {
  storeRetailPriceCopied: number
  storeMultiCodeProductCopied: number
}

export interface CopyProgressDto {
  eventType: 'store_started' | 'store_completed' | 'batch_completed' | 'completed' | 'error'
  storeCode?: string
  storeIndex: number
  totalStores: number
  retailPriceCopied: number
  multiCodeCopied: number
  message: string
  batchCount?: number
  timestamp: string
}

export interface SyncFromHqRequest {
  selectedStoreCodes?: string[]
  startDate?: string
  endDate?: string
}

export interface SyncFromHqResult {
  addedCount: number
  updatedCount: number
  totalProcessed: number
  durationMs: number
  errors: string[]
}
