/**
 * 套用到同系列：同一批拍的图版式一样，框好一个就能套到其余的，再在框附近自动贴边。
 */

import type { ProductImageBatchItemInput, ProductSpecListItemDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_CONFIRMED } from '../../../../types/planogram'
import { resolveDisplayImage, seriesPrefixOf, toCropDto, type DisplayImageState, type ImageCrop, type ImageLastModifiedLookup } from './displayImage'
import { snapSeries, type PixelImage, type SnapResult } from './imageAnalysis'
import type { AnalysisResult } from './useAnalysisImages'

/** 不能套用的原因：图片尺寸不同 / 已有陈列专用图 / 没有图片 / 图片打不开。 */
export type SeriesExclusion = 'size' | 'dedicated' | 'none' | 'broken'

export interface SeriesEntry {
  row: ProductSpecListItemDto
  url: string | null
  version: string | null
  /** 图片设置的版本标记，保存时带回去。 */
  imageRevision: string | null
  state: DisplayImageState
  /** 用户刚才框的那个商品。 */
  isReference: boolean
  /** 图片还在取，能不能套用还不知道。 */
  loading: boolean
  excluded: SeriesExclusion | null
  size: { width: number; height: number } | null
  /** 贴边用的像素；读不到时为 null，只能套参考框。 */
  pixels: PixelImage | null
  crop: ImageCrop | null
  snapped: boolean
}

/**
 * 用户刚框好的商品。图片地址、修改时间和版本标记都是画框那一刻的：
 * 弹窗会重新取一遍商品，期间别处可能刚换过它的图，不能拿新图配旧框。
 */
export interface SeriesReference {
  productCode: string
  crop: ImageCrop
  url: string
  version: string | null
  imageRevision: string | null
}

/** 关键字搜索是包含匹配，会带出别的系列，要按前缀再过滤一遍。 */
export function sameSeries(rows: readonly ProductSpecListItemDto[], prefix: string): ProductSpecListItemDto[] {
  return rows.filter((row) => row.spec && seriesPrefixOf(row.itemNumber) === prefix)
}

/** 能不能套用、套上参考框是什么样；还没贴边。 */
export function toSeriesEntry(
  row: ProductSpecListItemDto,
  reference: SeriesReference,
  lastModifiedOf: ImageLastModifiedLookup,
  analysis: AnalysisResult | undefined,
): SeriesEntry {
  const image = resolveDisplayImage(row, lastModifiedOf)
  const lastModified = image.url ? lastModifiedOf(image.url) : undefined
  const isReference = row.productCode === reference.productCode
  const entry: SeriesEntry = {
    row, url: image.url, version: lastModified ?? null, imageRevision: row.imageRevision ?? null,
    state: image.state, isReference, loading: false, excluded: null, size: null, pixels: null, crop: null, snapped: false,
  }
  // 参考商品就用用户画的框，不贴边：人工框的比算法准
  if (isReference) {
    const { url, version, imageRevision, crop } = reference
    return { ...entry, url, version, imageRevision, crop, pixels: analysis?.status === 'ready' ? analysis.image.pixels : null, snapped: true }
  }
  if (!image.url) return { ...entry, excluded: 'none' }
  if (image.dedicated) return { ...entry, excluded: 'dedicated' }
  if (lastModified === null || (analysis && analysis.status !== 'ready')) return { ...entry, excluded: 'broken' }
  if (!analysis || analysis.status !== 'ready') return { ...entry, loading: true }
  const { pixels, naturalWidth, naturalHeight } = analysis.image
  const size = { width: naturalWidth, height: naturalHeight }
  // 尺寸不同就不是同一个版式，框套过去对不上
  if (naturalWidth !== reference.crop.naturalWidth || naturalHeight !== reference.crop.naturalHeight) return { ...entry, size, excluded: 'size' }
  return { ...entry, size, pixels, crop: reference.crop }
}

/** 整个系列一起贴边，返回每个商品的结果。要和大多数比，所以等图都读完了再算；参考商品也算一票。 */
export function snapEntries(entries: readonly SeriesEntry[], reference: SeriesReference): ReadonlyMap<string, SnapResult> {
  const usable = entries.flatMap(({ row, crop, pixels }) => (crop && pixels ? [{ productCode: row.productCode, pixels }] : []))
  const results = snapSeries(usable.map((entry) => entry.pixels), reference.crop)
  return new Map(usable.map((entry, index) => [entry.productCode, results[index]]))
}

export function applySnap(entry: SeriesEntry, results: ReadonlyMap<string, SnapResult>): SeriesEntry {
  const result = results.get(entry.row.productCode)
  if (entry.isReference || !entry.crop || !result) return entry
  return { ...entry, crop: { ...entry.crop, ...result.box }, snapped: result.snapped }
}

/** 默认要不要勾上：没贴上边的、已经确认过的、标了需换图的，都等用户自己勾。 */
export function isPickedByDefault(entry: SeriesEntry, snap: boolean): boolean {
  if (entry.isReference) return true
  if (!entry.crop || entry.state === 'confirmed' || entry.state === 'replace') return false
  return entry.snapped || !snap
}

export function seriesConfirmInput(entry: SeriesEntry): ProductImageBatchItemInput | null {
  if (!entry.url || !entry.crop) return null
  return {
    productCode: entry.row.productCode,
    imageCrop: toCropDto(entry.crop, entry.url, entry.version),
    imageStatus: PRODUCT_IMAGE_CONFIRMED,
    imageRevision: entry.imageRevision,
  }
}
