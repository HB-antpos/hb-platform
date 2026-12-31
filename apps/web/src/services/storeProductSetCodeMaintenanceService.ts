import type { ApiResponse } from '../types/api'
import request, { unwrapApiData } from '../utils/request'

const API_BASE = '/api/react/v1/store-product-maintenance'

export type ProductCodeMode = 1 | 2

export type StoreProductMaintenanceStorePrice = {
  storeCode?: string
  storeName?: string
  /** 无「查看进货价」权限时后端会隐藏为空 */
  purchasePrice?: number | null
  retailPrice?: number | null
}

export type StoreProductMaintenanceDetail = {
  productCode: string
  productName: string
  productType?: number | null
  itemNumber?: string
  barcode?: string
  productImage?: string
  localSupplierName?: string
  /** 当前分店的主商品价格，弹窗商品卡与套装进货价分摊预估用 */
  storePrice?: StoreProductMaintenanceStorePrice
}

export type StoreProductCodeRow = {
  setCodeId: string
  productCode: string
  barcode?: string | null
  purchasePrice?: number | null
  retailPrice?: number | null
  isActive: boolean
  setType: ProductCodeMode
  /** 子项商品编码；后端分摊进货价时按它排序决定尾差归属 */
  setProductCode?: string
}

export type StoreProductCodePage = {
  items: StoreProductCodeRow[]
  totalCount: number
  page: number
  pageSize: number
  hasMore: boolean
}

export type StoreProductSetCodeSnapshotItem = {
  setCodeId?: string
  barcode: string
  retailPrice?: number
  setType: ProductCodeMode
  isActive: boolean
}

export type SaveStoreProductSetCodeSnapshotRequest = {
  productCode: string
  storeCode: string
  expectedProductType?: number | null
  productType: ProductCodeMode
  expectedItems: StoreProductSetCodeSnapshotItem[]
  items: StoreProductSetCodeSnapshotItem[]
}

export type SaveStoreProductSetCodeSnapshotResult = {
  productCode: string
  storeCode: string
  productType: ProductCodeMode
  items: StoreProductCodeRow[]
}

type RawRecord = Record<string, unknown>

function toRecord(value: unknown): RawRecord {
  return value && typeof value === 'object' ? value as RawRecord : {}
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function toOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function normalizeDetail(value: unknown): StoreProductMaintenanceDetail {
  const data = toRecord(value)
  const rawStorePrice = data.storePrice ?? data.StorePrice
  const storePrice = rawStorePrice && typeof rawStorePrice === 'object'
    ? (() => {
        const price = toRecord(rawStorePrice)
        return {
          storeCode: toOptionalString(price.storeCode ?? price.StoreCode),
          storeName: toOptionalString(price.storeName ?? price.StoreName),
          purchasePrice: toNullableNumber(price.purchasePrice ?? price.PurchasePrice),
          retailPrice: toNullableNumber(price.retailPrice ?? price.RetailPrice),
        }
      })()
    : undefined
  return {
    productCode: String(data.productCode ?? data.ProductCode ?? ''),
    productName: String(data.productName ?? data.ProductName ?? ''),
    productType: toNullableNumber(data.productType ?? data.ProductType),
    itemNumber: toOptionalString(data.itemNumber ?? data.ItemNumber),
    barcode: toOptionalString(data.barcode ?? data.Barcode),
    productImage: toOptionalString(data.productImage ?? data.ProductImage),
    localSupplierName: toOptionalString(data.localSupplierName ?? data.LocalSupplierName),
    storePrice,
  }
}

function normalizeCodeRow(value: unknown, type: ProductCodeMode): StoreProductCodeRow {
  const data = toRecord(value)
  const responseSetType = toNullableNumber(data.setType ?? data.SetType)
  return {
    setCodeId: String(data.setCodeId ?? data.SetCodeId ?? ''),
    productCode: String(data.productCode ?? data.ProductCode ?? ''),
    barcode: (data.setBarcode ?? data.SetBarcode ?? data.barcode ?? data.Barcode) as string | null | undefined,
    purchasePrice: toNullableNumber(
      data.setPurchasePrice ?? data.SetPurchasePrice ?? data.purchasePrice ?? data.PurchasePrice,
    ),
    retailPrice: toNullableNumber(
      data.setRetailPrice ?? data.SetRetailPrice ?? data.retailPrice ?? data.RetailPrice,
    ),
    isActive: Boolean(data.isActive ?? data.IsActive ?? true),
    setType: responseSetType === 1 || responseSetType === 2 ? responseSetType : type,
    // 套装返回 setProductCode，多码返回 multiCodeProductCode，两者都是子项商品编码
    setProductCode: toOptionalString(
      data.setProductCode ?? data.SetProductCode ?? data.multiCodeProductCode ?? data.MultiCodeProductCode,
    ),
  }
}

function normalizeSnapshotResult(value: unknown): SaveStoreProductSetCodeSnapshotResult {
  const data = toRecord(value)
  const rawProductType = toNullableNumber(data.productType ?? data.ProductType)
  if (rawProductType !== 1 && rawProductType !== 2) {
    throw new Error('商品条码快照返回了无效商品类型')
  }
  const rawItems = data.items ?? data.Items
  return {
    productCode: String(data.productCode ?? data.ProductCode ?? ''),
    storeCode: String(data.storeCode ?? data.StoreCode ?? ''),
    productType: rawProductType,
    items: Array.isArray(rawItems)
      ? rawItems.map((item) => normalizeCodeRow(item, rawProductType))
      : [],
  }
}

export async function getStoreProductMaintenanceDetail(
  productCode: string,
  storeCode?: string,
): Promise<StoreProductMaintenanceDetail> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/${encodeURIComponent(productCode)}`,
    { params: { storeCode, includeCodes: false } },
  )
  return normalizeDetail(unwrapApiData(response))
}

export async function getStoreProductCodePage(
  productCode: string,
  options: {
    storeCode?: string
    type: ProductCodeMode
    page: number
    pageSize: number
  },
): Promise<StoreProductCodePage> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/${encodeURIComponent(productCode)}/codes`,
    { params: options },
  )
  const data = toRecord(unwrapApiData(response))
  const rawItems = data.items ?? data.Items
  const page = Number(data.page ?? data.Page ?? options.page)
  const pageSize = Number(data.pageSize ?? data.PageSize ?? options.pageSize)
  const totalCount = Number(data.totalCount ?? data.TotalCount ?? 0)
  return {
    items: Array.isArray(rawItems) ? rawItems.map((item) => normalizeCodeRow(item, options.type)) : [],
    totalCount,
    page,
    pageSize,
    hasMore: Boolean(data.hasMore ?? data.HasMore ?? page * pageSize < totalCount),
  }
}

export async function updateStoreProductType(
  productCode: string,
  data: { productType: ProductCodeMode; storeCode?: string },
): Promise<void> {
  const response = await request.put<ApiResponse<unknown>>(
    `${API_BASE}/products/${encodeURIComponent(productCode)}/type`,
    data,
  )
  unwrapApiData(response)
}
export async function saveStoreProductSetCodeSnapshot(
  data: SaveStoreProductSetCodeSnapshotRequest,
): Promise<SaveStoreProductSetCodeSnapshotResult> {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/set-codes/save-snapshot`,
    data,
  )
  return normalizeSnapshotResult(unwrapApiData(response))
}

export async function createStoreProductSetCode(data: {
  productCode: string
  storeCode: string
  productType: ProductCodeMode
  barcode: string
  retailPrice?: number
  isActive: boolean
}): Promise<void> {
  const response = await request.post<ApiResponse<unknown>>(`${API_BASE}/set-codes`, data)
  unwrapApiData(response)
}

export async function updateStoreProductSetCode(
  setCodeId: string,
  data: { storeCode: string; barcode: string; retailPrice?: number; isActive: boolean },
): Promise<void> {
  const response = await request.put<ApiResponse<unknown>>(
    `${API_BASE}/set-codes/${encodeURIComponent(setCodeId)}`,
    data,
  )
  unwrapApiData(response)
}

export async function deleteStoreProductSetCode(setCodeId: string): Promise<void> {
  const response = await request.delete<ApiResponse<unknown>>(
    `${API_BASE}/set-codes/${encodeURIComponent(setCodeId)}`,
  )
  unwrapApiData(response)
}
