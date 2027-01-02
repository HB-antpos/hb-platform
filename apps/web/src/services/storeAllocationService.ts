import type { ApiResponse } from '../types/api'
import type {
  AllocationBatch,
  AllocationBatchPage,
  AllocationChildren,
  AllocationItem,
  AllocationMatrix,
  AllocationMatrixQuery,
  AllocationOptions,
  AllocationSuggestions,
  CreateAllocationRequest,
} from '../types/storeAllocation'
import request, { unwrapApiData } from '../utils/request'

/**
 * 仓库配货接口。失败时 HTTP 是 4xx，由 request 抛 RequestError，payload 里有 errorCode 和可以直接显示的中文 message。
 * 这里只解包、给数组字段兜底，不改任何数字。
 */

export const STORE_ALLOCATION_API_BASE = '/api/react/v1/store-allocation'

/** 矩阵一页最多几个商品（后端上限）。 */
export const ALLOCATION_MATRIX_PAGE_LIMIT = 100
/** 一次最多提交几行（后端上限）。 */
export const ALLOCATION_MAX_LINES = 5000
/** 一格最多填多少（后端上限）。 */
export const ALLOCATION_MAX_QUANTITY = 99999
/** 备注最多几个字（后端上限）。 */
export const ALLOCATION_MAX_REMARKS = 500

function url(path: string) {
  return `${STORE_ALLOCATION_API_BASE}/${path}`
}

function arrayOf<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

async function get<T>(path: string, params: object | undefined, signal?: AbortSignal): Promise<T> {
  return unwrapApiData(await request.get<ApiResponse<T>>(url(path), { params: params as Record<string, unknown> | undefined, signal }))
}

function withCells(item: AllocationItem): AllocationItem {
  return { ...item, cells: arrayOf(item.cells) }
}

function withOrders(batch: AllocationBatch): AllocationBatch {
  return { ...batch, orders: arrayOf(batch.orders) }
}

/** 页面打开时要的：分店（矩阵的列）、仓库类别、可选的货柜。 */
export async function getAllocationOptions(signal?: AbortSignal): Promise<AllocationOptions> {
  const raw = await get<AllocationOptions>('options', undefined, signal)
  return { ...raw, stores: arrayOf(raw.stores), categories: arrayOf(raw.categories), containers: arrayOf(raw.containers) }
}

/** 一页仓库商品和它们在各店的库存。没有库存数据的格子不返回。 */
export async function getAllocationMatrix(query: AllocationMatrixQuery, signal?: AbortSignal): Promise<AllocationMatrix> {
  const raw = await get<AllocationMatrix>('matrix', query, signal)
  return { ...raw, stores: arrayOf(raw.stores), items: arrayOf(raw.items).map(withCells) }
}

/** 展开一行套装：各店每个子项还剩多少。 */
export async function getAllocationChildren(productCode: string, signal?: AbortSignal): Promise<AllocationChildren> {
  const raw = await get<AllocationChildren>('matrix/children', { productCode }, signal)
  return {
    ...raw,
    children: arrayOf(raw.children).map((child) => ({ ...child, cells: arrayOf(child.cells) })),
  }
}

/**
 * 矩阵这一页商品的建议配货量、已订未到和「别店好卖」。和矩阵分开取：这一步慢一些，取不到也不影响手填。
 * 用 POST 只是因为一页最多 100 个商品编码放不进网址；只读，不改任何东西。
 */
export async function getAllocationSuggestions(productCodes: readonly string[], signal?: AbortSignal): Promise<AllocationSuggestions> {
  const raw = unwrapApiData(
    await request.post<ApiResponse<AllocationSuggestions>>(url('matrix/suggestions'), { productCodes: [...productCodes] }, { signal }),
  )
  return { stores: arrayOf(raw.stores), products: arrayOf(raw.products), suggestions: arrayOf(raw.suggestions) }
}

/** 生成配货单：每家店一张已提交的仓库订单。同一个 clientRequestId 只生成一批，重试拿回的是同一批。 */
export async function createAllocationOrders(payload: CreateAllocationRequest, signal?: AbortSignal): Promise<AllocationBatch> {
  return withOrders(unwrapApiData(await request.post<ApiResponse<AllocationBatch>>(url('orders'), payload, { signal })))
}

/** 最近生成过的配货单，新的在前。 */
export async function getAllocationBatches(page: number, pageSize: number, signal?: AbortSignal): Promise<AllocationBatchPage> {
  const raw = await get<AllocationBatchPage>('batches', { page, pageSize }, signal)
  return { ...raw, items: arrayOf(raw.items).map(withOrders) }
}
