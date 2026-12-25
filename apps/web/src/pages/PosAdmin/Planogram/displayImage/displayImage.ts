/**
 * 陈列用的商品图片：用哪张图、裁剪框还有没有效、取多大的图、放进包装框的什么位置。
 * 画布、全屏、商品库、图片校对和 PDF 都从这里取结果，规则只写这一处。
 * 方案 docs/plans/2026-12-25-planogram-display-batch1-plan.md 第 3、4 节。
 */

import type { ProductDisplaySpecDto, ProductImageCropDto } from '../../../../types/planogram'
import { PRODUCT_IMAGE_CONFIRMED, PRODUCT_IMAGE_NEEDS_REPLACEMENT } from '../../../../types/planogram'
import { isCosImageUrl } from '../../../../utils/productImageThumbnail'
import { aspectDifference, type CropBox } from './imageAnalysis'

export type CropRotation = 0 | 90 | 180 | 270

/** 能直接用来画的裁剪框：坐标是占摆正后整张图的比例，裁剪之后再顺时针转 rotation 度。 */
export interface ImageCrop extends CropBox {
  naturalWidth: number
  naturalHeight: number
  rotation: CropRotation
}

/** none 没有图 / pending 待校对 / confirmed 已确认 / replace 需换图 / changed 图片换过了，按待校对处理。 */
export type DisplayImageState = 'none' | 'pending' | 'confirmed' | 'replace' | 'changed'

export interface DisplayImage {
  /** 现在用的图：有陈列专用图就用它，否则用商品原图。 */
  url: string | null
  /** true = 用的是陈列专用图。 */
  dedicated: boolean
  state: DisplayImageState
  /** 只有「已确认」且还有效的框才有；其余状态画布和 PDF 按没裁剪的样子画。 */
  crop: ImageCrop | null
  /** 取图地址要带的版本号：图片被同名覆盖后换一个地址，浏览器才不会接着用缓存里的旧图。null = 不用带。 */
  version: string | null
}

/** 查图片在存储桶里的修改时间：字符串是 Unix 秒，null 是桶里没有这张图，undefined 是还没查到或查不了。 */
export type ImageLastModifiedLookup = (url: string) => string | null | undefined

/** 判断用哪张图需要的字段：列表行、设计器商品、PDF 快照商品都满足。 */
export interface DisplayImageProduct {
  productImage?: string | null
  spec?: Pick<ProductDisplaySpecDto, 'displayImageUrl' | 'imageCrop' | 'imageStatus'> | null
}

const inRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && value >= min && value <= max

/** 库里的框 → 能画的框；字段不全、越界时返回 null，调用方按没有框处理。 */
export function usableCrop(dto: ProductImageCropDto | null | undefined): ImageCrop | null {
  if (!dto) return null
  const { x, y, width, height, naturalWidth, naturalHeight } = dto
  const rotation = dto.rotation ?? 0
  if (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270) return null
  if (!inRange(naturalWidth, 1, Infinity) || !inRange(naturalHeight, 1, Infinity)) return null
  if (!inRange(x, 0, 1) || !inRange(y, 0, 1) || !inRange(width, 0, 1) || !inRange(height, 0, 1) || width === 0 || height === 0) return null
  if (x + width > 1.0001 || y + height > 1.0001) return null
  return { x, y, width, height, naturalWidth, naturalHeight, rotation }
}

/** 整张图当作一个框：没有系统建议时从这里开始调。 */
export function wholeImageCrop(naturalWidth: number, naturalHeight: number): ImageCrop {
  return { x: 0, y: 0, width: 1, height: 1, naturalWidth, naturalHeight, rotation: 0 }
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6

/** 画好的框 → 保存用的数据：记下是照着哪张图画的；坐标留 6 位小数，与后端一致。 */
export function toCropDto(crop: ImageCrop, sourceUrl: string, sourceVersion: string | null | undefined): ProductImageCropDto {
  const x = round6(crop.x)
  const y = round6(crop.y)
  return {
    sourceUrl,
    sourceVersion: sourceVersion || null,
    naturalWidth: crop.naturalWidth,
    naturalHeight: crop.naturalHeight,
    x,
    y,
    width: round6(Math.min(crop.width, 1 - x)),
    height: round6(Math.min(crop.height, 1 - y)),
    rotation: crop.rotation,
  }
}

/**
 * 存储桶处理过的图，浏览器会缓存 30 天。没裁剪的图只在最近 31 天换过时才带版本号：
 * 更早的旧缓存已经过期，不带就能和商品列表共用同一份缓存。
 */
const RECENT_CHANGE_MS = 31 * 24 * 60 * 60 * 1000

function recentVersion(lastModified: string | null | undefined, now: number): string | null {
  return lastModified && now - Number(lastModified) * 1000 < RECENT_CHANGE_MS ? lastModified : null
}

/** 现在用的图的地址，不管框还有没有效。 */
export function currentImageUrl(product: DisplayImageProduct): string | null {
  return product.spec?.displayImageUrl?.trim() || product.productImage?.trim() || null
}

/**
 * 现在用哪张图、框还有没有效。
 * 框是照着某一张图画的：换了地址，或者同名覆盖（修改时间变了），旧框就对不上新图，必须失效，否则会裁出错的位置。
 * 修改时间还没查到时先按有效处理：绝大多数图没换过，等结果期间不该让整个画面先退回没裁剪的样子再跳回来。
 */
export function resolveDisplayImage(product: DisplayImageProduct, lastModifiedOf: ImageLastModifiedLookup, now = Date.now()): DisplayImage {
  const spec = product.spec
  const url = currentImageUrl(product)
  const image = { url, dedicated: Boolean(spec?.displayImageUrl?.trim()) }
  const status = spec?.imageStatus
  const crop = spec?.imageCrop ?? null
  const current = url ? lastModifiedOf(url) : undefined
  const uncropped = (state: DisplayImageState): DisplayImage => ({ ...image, state, crop: null, version: recentVersion(current, now) })

  if (status === PRODUCT_IMAGE_CONFIRMED || status === PRODUCT_IMAGE_NEEDS_REPLACEMENT) {
    if ((crop?.sourceUrl?.trim() || null) !== url) return uncropped(url ? 'changed' : 'none')
    if (crop?.sourceVersion && current && current !== crop.sourceVersion) return uncropped('changed')
    if (status === PRODUCT_IMAGE_NEEDS_REPLACEMENT) return uncropped('replace')
    const usable = usableCrop(crop)
    if (usable) return { ...image, state: 'confirmed', crop: usable, version: crop?.sourceVersion || recentVersion(current, now) }
  }
  return uncropped(url ? 'pending' : 'none')
}

// ---- 取图地址 ----

/** 取图宽度档位（像素）：只取这几档，缩放时不会每变一点就重新取图。 */
export const CROP_IMAGE_TIERS = [80, 160, 320, 640, 1280]

/** 存储桶能不能临时裁剪这张图；外链和已经带参数的地址不行，只能在页面里裁。 */
export function canCropOnServer(url: string): boolean {
  return !url.includes('?') && isCosImageUrl(url)
}

/** 裁剪并旋转之后的像素宽高。 */
export function croppedPixelSize(crop: ImageCrop): { width: number; height: number } {
  const width = crop.width * crop.naturalWidth
  const height = crop.height * crop.naturalHeight
  return crop.rotation === 90 || crop.rotation === 270 ? { width: height, height: width } : { width, height }
}

const withVersion = (version: string | null | undefined) => (version ? `&v=${encodeURIComponent(version)}` : '')

/**
 * 只取商品那一块的地址：存储桶临时裁剪、缩放、旋转，原图不变。
 * targetWidthPx 是屏幕上要显示多宽（已乘像素密度），向上取到最近的档位；
 * 不超过裁剪框本身的像素宽：再大存储桶会硬放大，图更大却不更清楚。
 * 不管参数写在前面还是后面，存储桶总是先缩放再旋转：转 90° / 270° 时，显示的宽是没转之前的高，所以要按高来缩。
 */
export function croppedImageUrl(url: string, crop: ImageCrop, targetWidthPx: number, version?: string | null): string {
  const x = Math.min(crop.naturalWidth - 1, Math.round(crop.x * crop.naturalWidth))
  const y = Math.min(crop.naturalHeight - 1, Math.round(crop.y * crop.naturalHeight))
  const width = Math.max(1, Math.min(crop.naturalWidth - x, Math.round(crop.width * crop.naturalWidth)))
  const height = Math.max(1, Math.min(crop.naturalHeight - y, Math.round(crop.height * crop.naturalHeight)))
  const sideways = crop.rotation === 90 || crop.rotation === 270
  const tier = CROP_IMAGE_TIERS.find((candidate) => candidate >= targetWidthPx) ?? CROP_IMAGE_TIERS[CROP_IMAGE_TIERS.length - 1]
  const thumbnail = sideways ? `x${Math.min(tier, height)}` : `${Math.min(tier, width)}x`
  const rotate = crop.rotation ? `/rotate/${crop.rotation}` : ''
  return `${url}?imageMogr2/cut/${width}x${height}x${x}x${y}/thumbnail/${thumbnail}${rotate}/format/webp${withVersion(version)}`
}

/** 画一张商品图需要的全部信息。 */
export interface ItemPicture {
  href: string
  /** true = href 是整张图，要在页面里按 crop 裁；false = 存储桶已经裁好。 */
  whole: boolean
  /** 有裁剪框的铺满包装框，没有的整张图等比放在白底中间。 */
  crop: ImageCrop | null
}

/** 画裁剪后的商品要用的地址；whole = true 说明拿到的是整张图，要在页面里裁（外链图存储桶处理不了）。 */
export function cropImageSource(url: string, crop: ImageCrop, targetWidthPx: number, version?: string | null): { href: string; whole: boolean } {
  return canCropOnServer(url) ? { href: croppedImageUrl(url, crop, targetWidthPx, version), whole: false } : { href: url, whole: true }
}

/** 整张图、长边不超过 maxSide 的地址；「>」让存储桶只缩小、不放大。手机照片在这里也已经摆正。 */
export function wholeImageUrl(url: string, maxSide: number, version?: string | null): string {
  return canCropOnServer(url) ? `${url}?imageMogr2/thumbnail/${maxSide}x${maxSide}%3E/format/webp${withVersion(version)}` : url
}

// ---- 放进包装框 ----

export interface PlacedRect {
  x: number
  y: number
  width: number
  height: number
}

/** 等比放进包装框，不变形；放不满时靠上、左右居中（挂着的商品吊孔在上边，空出来的只能在下面）。 */
export function placeInPackage(widthPx: number, heightPx: number, box: PlacedRect): PlacedRect {
  const scale = Math.min(box.width / widthPx, box.height / heightPx)
  const width = widthPx * scale
  return { x: box.x + (box.width - width) / 2, y: box.y, width, height: heightPx * scale }
}

/**
 * 在页面里裁剪时，整张图要画在哪：返回的变换把「整张图」摆到正好让裁剪框落进 placed 的位置，再由外层按 placed 裁掉多余部分。
 * 旋转是绕裁剪框中心转的，所以 90° / 270° 时整张图的宽高仍按没转之前算。
 */
export function wholeImagePlacement(crop: ImageCrop, placed: PlacedRect): PlacedRect & { rotation: CropRotation; centerX: number; centerY: number } {
  const { width: croppedWidth } = croppedPixelSize(crop)
  const scale = placed.width / croppedWidth
  const centerX = placed.x + placed.width / 2
  const centerY = placed.y + placed.height / 2
  const width = crop.naturalWidth * scale
  const height = crop.naturalHeight * scale
  return {
    x: centerX - (crop.x + crop.width / 2) * width,
    y: centerY - (crop.y + crop.height / 2) * height,
    width,
    height,
    rotation: crop.rotation,
    centerX,
    centerY,
  }
}

/** 图里商品和登记的包装宽高比差多少（0.17 = 图里更宽 17%）；超过这个数就提示核对尺寸，不阻止保存。 */
export const ASPECT_WARNING_DIFF = 0.15

export function cropAspectDifference(crop: ImageCrop, packageWidthMm: number, packageHeightMm: number): number {
  const { width, height } = croppedPixelSize(crop)
  return aspectDifference(width, height, packageWidthMm, packageHeightMm)
}

/** 比例偏差的显示：+17% / −8%。 */
export function formatAspectDifference(difference: number): string {
  const percent = Math.round(Math.abs(difference) * 100)
  return percent === 0 ? '0%' : `${difference > 0 ? '+' : '−'}${percent}%`
}

/** 画布放大到百分之多少还清楚（1 毫米 = 1 像素是 100%），按裁剪框的像素和它在包装上占的毫米数算，取整到 10%。 */
export function clearZoomPercent(crop: ImageCrop, packageWidthMm: number, packageHeightMm: number): number {
  const { width, height } = croppedPixelSize(crop)
  const placed = placeInPackage(width, height, { x: 0, y: 0, width: packageWidthMm, height: packageHeightMm })
  return Math.max(10, Math.floor((width / placed.width) * 10) * 10)
}

// ---- 同系列 ----

/** 货号最后一个横杠前面的部分（含横杠），如 HB209-107 → HB209-；没有横杠的货号没有系列。 */
export function seriesPrefixOf(itemNumber: string | null | undefined): string | null {
  const trimmed = itemNumber?.trim() ?? ''
  const dash = trimmed.lastIndexOf('-')
  return dash > 0 && dash < trimmed.length - 1 ? trimmed.slice(0, dash + 1) : null
}
