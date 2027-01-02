import type {
  CreateStockAdjustment,
  StockAdjustment,
  StockAdjustmentOutcome,
  StockAdjustmentPage,
  StockAdjustmentQuery,
  StockAdjustmentSummary,
  StockLookup,
  StockPhoto,
} from '../types/storeStockAdjustment'
import { arrayOf, getInventory, postInventory, withChildren } from './storeInventoryService'

/** 自用、损耗、其它入库和出库的登记、撤销、统计。报错约定同 storeInventoryService。 */

/** 登记记录一页最多几条（导出按它分页取）。 */
export const ADJUSTMENT_PAGE_LIMIT = 500
/** 统计一次最多看几天。 */
export const ADJUSTMENT_SUMMARY_MAX_DAYS = 400
/** 一张照片最大几字节、能传哪几种，和接口的限制一致。 */
export const STOCK_PHOTO_MAX_BYTES = 8 * 1024 * 1024
export const STOCK_PHOTO_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp']

function withPhotos(item: StockAdjustment): StockAdjustment {
  return { ...item, photoUrls: arrayOf(item.photoUrls) }
}

function toOutcome(raw: StockAdjustmentOutcome): StockAdjustmentOutcome {
  return { adjustments: arrayOf(raw.adjustments).map(withPhotos), stock: raw.stock && withChildren(raw.stock) }
}

/** 扫到或输入的码是什么商品，现在有几件。 */
export async function lookupStockProduct(storeCode: string, code: string, signal?: AbortSignal): Promise<StockLookup> {
  const raw = await getInventory<StockLookup>('adjustments/lookup', { storeCode, code }, signal)
  return {
    ...raw,
    product: raw.product && withChildren(raw.product),
    isCaseCode: raw.isCaseCode === true,
    candidates: arrayOf(raw.candidates).map(withChildren),
  }
}

export async function createStockAdjustment(input: CreateStockAdjustment): Promise<StockAdjustmentOutcome> {
  return toOutcome(await postInventory<StockAdjustmentOutcome>('adjustments', input))
}

export async function undoStockAdjustment(adjustmentGuid: string): Promise<StockAdjustmentOutcome> {
  return toOutcome(await postInventory<StockAdjustmentOutcome>(`adjustments/${encodeURIComponent(adjustmentGuid)}/undo`, undefined))
}

export async function getStockAdjustments(query: StockAdjustmentQuery, signal?: AbortSignal): Promise<StockAdjustmentPage> {
  const raw = await getInventory<StockAdjustmentPage>('adjustments', query, signal)
  return { ...raw, items: arrayOf(raw.items).map(withPhotos) }
}

/** 按分店、类型、原因统计，撤销的不算；不给 storeCode = 能看的全部启用了库存的店。 */
export async function getStockAdjustmentSummary(
  query: { storeCode?: string; from: string; to: string },
  signal?: AbortSignal,
): Promise<StockAdjustmentSummary> {
  const raw = await getInventory<StockAdjustmentSummary>('adjustments/summary', query, signal)
  return { ...raw, rows: arrayOf(raw.rows) }
}

/** 先传照片，拿到编号再放进登记里。正文就是图片本身，不是表单。 */
export function uploadStockPhoto(storeCode: string, photo: Blob): Promise<StockPhoto> {
  return postInventory(`photos?storeCode=${encodeURIComponent(storeCode)}`, photo)
}
