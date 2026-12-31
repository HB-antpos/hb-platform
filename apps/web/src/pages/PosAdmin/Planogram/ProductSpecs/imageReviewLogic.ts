/**
 * 「图片校对」的规则：一个商品现在该显示什么、哪些能一起确认、保存时提交什么、翻页会不会漏。
 */

import type { ProductImageBatchItemInput, ProductImageStatus, ProductSpecListItemDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_CONFIRMED, PRODUCT_IMAGE_NEEDS_REPLACEMENT, PRODUCT_IMAGE_PENDING } from '../../../../types/planogram'
import { resolveDisplayImage, toCropDto, wholeImageCrop, type ImageCrop, type ImageLastModifiedLookup } from '../displayImage/displayImage'
import { suggestionFor, type AnalysisResult } from '../displayImage/useAnalysisImages'
import type { ImageReviewFilter } from '../planogramLogic'

/** 每页 15 个：每行 5 个或 3 个都能排满。 */
export const REVIEW_PAGE_SIZE = 15

/**
 * none 没有图片 / loading 图片还在取 / broken 图片打不开 / confirmed 已确认 / replace 需换图 /
 * confident 待校对、系统建议把握大 / unsure 待校对、要人工看。
 */
export type ReviewStatus = 'none' | 'loading' | 'broken' | 'confirmed' | 'replace' | 'confident' | 'unsure'

export interface ReviewItem {
  row: ProductSpecListItemDto
  url: string | null
  /** 图片的修改时间：取图和保存框都要带，同名覆盖后才不会看到旧图、存错框。 */
  version: string | null
  status: ReviewStatus
  /** 确认之后图片又换过，要重新看。 */
  changed: boolean
  /** 已确认的框或系统建议；没有建议时是整张图。 */
  crop: ImageCrop | null
  /** 原图像素。 */
  size: { width: number; height: number } | null
  problem: 'missing' | 'failed' | null
}

export interface ReviewItemContext {
  lastModifiedOf: ImageLastModifiedLookup
  /** 修改时间查过了没有：没查完先不取图，否则可能取到缓存里的旧图。 */
  settled: boolean
  analysis: AnalysisResult | undefined
}

export function toReviewItem(row: ProductSpecListItemDto, { lastModifiedOf, settled, analysis }: ReviewItemContext): ReviewItem {
  const image = resolveDisplayImage(row, lastModifiedOf)
  const lastModified = image.url ? lastModifiedOf(image.url) : undefined
  const analyzed = analysis?.status === 'ready' ? analysis.image : null
  const item: ReviewItem = {
    row,
    url: image.url,
    version: lastModified ?? null,
    status: 'loading',
    changed: image.state === 'changed',
    crop: null,
    size: analyzed ? { width: analyzed.naturalWidth, height: analyzed.naturalHeight } : null,
    problem: lastModified === null ? 'missing' : analysis && analysis.status !== 'ready' ? analysis.status : null,
  }
  // 已经标了需换图的，图打不打得开都一样要换
  if (image.state === 'replace') return { ...item, status: 'replace' }
  if (!image.url) return { ...item, status: 'none' }
  if (item.problem) return { ...item, status: 'broken' }
  if (image.crop) return { ...item, status: 'confirmed', crop: image.crop, size: { width: image.crop.naturalWidth, height: image.crop.naturalHeight } }
  if (!settled || !analyzed || !row.spec) return item
  const suggestion = suggestionFor(analyzed, row.spec.widthMm, row.spec.heightMm)
  const whole = wholeImageCrop(analyzed.naturalWidth, analyzed.naturalHeight)
  return { ...item, status: suggestion?.confident ? 'confident' : 'unsure', crop: suggestion ? { ...whole, ...suggestion.box } : whole }
}

export interface ReviewSummary {
  pending: number
  confident: number
  /** 要逐个看的：把握不大、没有图片或打不开。 */
  attention: number
  loading: number
}

export function summarizeReview(items: readonly ReviewItem[]): ReviewSummary {
  const count = (...statuses: ReviewStatus[]) => items.filter((item) => statuses.includes(item.status)).length
  const confident = count('confident')
  const attention = count('unsure', 'broken', 'none')
  const loading = count('loading')
  return { pending: confident + attention + loading, confident, attention, loading }
}

/** 按卡片上显示的框确认。 */
export function confirmInput(item: ReviewItem): ProductImageBatchItemInput | null {
  if (!item.url || !item.crop) return null
  return {
    productCode: item.row.productCode,
    imageCrop: toCropDto(item.crop, item.url, item.version),
    imageStatus: PRODUCT_IMAGE_CONFIRMED,
    imageRevision: item.row.imageRevision ?? null,
  }
}

/** 标为需换图：记下是哪张图要换，图片换掉之后会自动回到待校对。 */
export function needsReplacementInput(item: Pick<ReviewItem, 'row' | 'url' | 'version'>, note = ''): ProductImageBatchItemInput {
  return {
    productCode: item.row.productCode,
    imageCrop: { sourceUrl: item.url, sourceVersion: item.version, note: note.trim() || null },
    imageStatus: PRODUCT_IMAGE_NEEDS_REPLACEMENT,
    imageRevision: item.row.imageRevision ?? null,
  }
}

const FILTER_STATUS: Record<Exclude<ImageReviewFilter, 'all'>, ProductImageStatus> = {
  pending: PRODUCT_IMAGE_PENDING,
  confirmed: PRODUCT_IMAGE_CONFIRMED,
  replace: PRODUCT_IMAGE_NEEDS_REPLACEMENT,
}

export function reviewFilterStatus(filter: ImageReviewFilter): ProductImageStatus | undefined {
  return filter === 'all' ? undefined : FILTER_STATUS[filter]
}

/**
 * 本页有没有商品已经不符合当前筛选（比如在「待校对」里确认了几个）。
 * 有的话后面的商品会往前补，直接翻到下一页就会漏掉补上来的那几个，要重新取本页。
 */
export function hasLeftFilter(rows: readonly ProductSpecListItemDto[], filter: ImageReviewFilter): boolean {
  const wanted = reviewFilterStatus(filter)
  return wanted !== undefined && rows.some((row) => (row.spec?.imageStatus ?? PRODUCT_IMAGE_PENDING) !== wanted)
}
