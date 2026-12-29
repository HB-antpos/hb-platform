/**
 * PDF 里的商品实拍图加载：勾选「商品实拍图」时，截图之前先把每张图取成 data URL（嵌进 SVG），
 * 这样 SVG 被 html2canvas 序列化成独立图片时图片还在（独立 SVG 图片不能再去加载外链），也不会污染 canvas（跨域）。
 * - 用哪张图、裁剪框还有没有效，和画布用同一套规则（displayImage.ts）；取图之前先等图片修改时间查回来，免得按失效的框裁；
 * - 先取存储桶裁好、缩好的图：大小刚好够印，也允许跨域直接读；外链图或者没取到，再取原图；
 * - 原图地址经 exportService.getImageDownloadCandidates 换成「同源直连 / image-proxy / 带缓存参数直连」候选，依次尝试；
 *   供应商网站上的图（Dats）只走 image-proxy；代理用陈列图自己那条，不要求仓库角色；
 * - 每张图总共最多等 timeoutMs（默认 8 秒），超时 / 失败就放弃这张（页面回退成色块），不拖垮整个导出；
 * - 并发 concurrency 张（默认 6）同时取；
 * - 每件商品只取一次，另缩一张小图给整架图和清单用。取到的是整张原图时，先裁好、缩到够印的大小再用：
 *   外链原图一张就有几 MB，十几张塞进同一个 SVG 会截不出来。
 */

import type { PlanogramSnapshotProductDto } from '../../../../types/planogram'
import {
  canCropOnServer,
  croppedImageUrl,
  croppedPixelSize,
  currentImageUrl,
  placeInPackage,
  resolveDisplayImage,
  wholeImagePlacement,
  wholeImageUrl,
  type DisplayImage,
  type ItemPicture,
} from '../displayImage/displayImage'
import { getImageLastModified, loadImageLastModified } from '../displayImage/imageLastModified'

export const PDF_IMAGE_TIMEOUT_MS = 8000
export const PDF_IMAGE_CONCURRENCY = 6
/** 单张图超过这个大小就不嵌（几 MB 的原图嵌进 SVG 会让截图慢得离谱）。 */
export const PDF_IMAGE_MAX_BYTES = 4 * 1024 * 1024
/** 小图的长边（像素）：整架图上一件商品、清单里一格，都用不到更大的。 */
export const PDF_THUMB_SIDE = 160
/** 缩过的图用 webp，清晰度和体积都比 JPEG 好；不支持的浏览器会自己换成 PNG。 */
const SHRUNK_IMAGE_TYPE = 'image/webp'
const SHRUNK_IMAGE_QUALITY = 0.9

export type PdfImageSource = Pick<PlanogramSnapshotProductDto, 'productCode' | 'productImage' | 'spec'>

export interface PdfImageLoadOptions {
  timeoutMs?: number
  concurrency?: number
  /** 调用方取消（关闭弹窗）：未开始的不再取，进行中的中止。 */
  signal?: AbortSignal
  /** 图片地址 → 候选下载地址（默认 pdfImageCandidates，测试时注入）。 */
  candidatesOf?: (url: string) => string[] | Promise<string[]>
  fetcher?: typeof fetch
  /** Blob → data URL（默认 FileReader，测试时注入）。 */
  readBlob?: (blob: Blob) => Promise<string>
  onProgress?: (done: number, total: number) => void
}

interface PixelSize {
  width: number
  height: number
}

export interface PdfImagesLoadOptions extends PdfImageLoadOptions {
  /** 包装的 1 mm 在成品里占多少像素：只取印得出来的大小。只要小图时传 0。 */
  pxPerMm: number
  /** 平放在层板上的商品（编码）：图会压扁铺满整条，按整条的宽取。 */
  flatCodes?: ReadonlySet<string>
  /** 裁好并缩到 max 以内，返回新的 data URL（默认用 canvas，测试时注入）；处理不了返回 null，接着用原来的图。 */
  shrink?: (picture: ItemPicture, max: PixelSize) => Promise<string | null>
}

export interface PdfImageLoadResult {
  /** 商品编码 → 画在版面图上的图（地址是 data URL）。 */
  images: Map<string, ItemPicture>
  /** 同一批图的小图，都已经裁好：整架图、执行清单用。 */
  thumbs: Map<string, ItemPicture>
  /** 加载失败 / 超时的商品编码。 */
  failed: string[]
}

/** 后台代取图片的地址：按陈列图权限放行，能看方案的人都取得到。 */
const PLANOGRAM_IMAGE_PROXY = '/api/react/v1/image-proxy/planogram'
/** 商品图放在供应商自己网站上的：对方不允许跨站读取，只能由后台代取（后台允许的网站见 ReactImageProxyController）。 */
const SUPPLIER_IMAGE_PREFIXES = ['https://www.dats.com.au/']

export async function pdfImageCandidates(url: string): Promise<string[]> {
  if (SUPPLIER_IMAGE_PREFIXES.some((prefix) => url.startsWith(prefix))) return [`${PLANOGRAM_IMAGE_PROXY}?url=${encodeURIComponent(url)}`]
  // 动态引入：exportService 体积不小，只在勾选实拍图时才需要
  const { getImageDownloadCandidates } = await import('../../../../services/exportService')
  return getImageDownloadCandidates(url, PLANOGRAM_IMAGE_PROXY)
}

function defaultReadBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('read failed')))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

/** 取一张图（总时限 timeoutMs，含所有候选地址）；失败返回 null。 */
export async function loadOnePdfImage(url: string, options: PdfImageLoadOptions = {}): Promise<string | null> {
  const timeoutMs = options.timeoutMs ?? PDF_IMAGE_TIMEOUT_MS
  const fetcher = options.fetcher ?? fetch
  const readBlob = options.readBlob ?? defaultReadBlob
  const candidates = await (options.candidatesOf ?? pdfImageCandidates)(url)
  if (candidates.length === 0) return null

  const deadline = Date.now() + timeoutMs
  for (const candidate of candidates) {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || options.signal?.aborted) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), remaining)
    const onOuterAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      const response = await fetcher(candidate, { signal: controller.signal })
      if (!response.ok) continue
      const blob = await response.blob()
      if (blob.size === 0 || blob.size > PDF_IMAGE_MAX_BYTES) continue
      if (blob.type && !blob.type.startsWith('image/')) continue
      // 读 Blob 也受同一个时限约束：超时 abort 之后 reader 仍可能卡住，所以和超时竞速
      const dataUrl = await Promise.race([
        readBlob(blob),
        new Promise<never>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })),
      ])
      if (dataUrl) return dataUrl
    } catch {
      // 时限用完或者调用方取消：整体放弃（计时器可能比时钟早跳 1 毫秒，不能只看上面算的剩余时间）；别的失败换下一个候选
      if (controller.signal.aborted) return null
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onOuterAbort)
    }
  }
  return null
}

/** 在页面里裁剪、缩小一张图。只缩小不放大。 */
async function shrinkOnCanvas(picture: ItemPicture, max: PixelSize): Promise<string | null> {
  const image = new Image()
  image.src = picture.href
  await image.decode()
  // 已经裁好的图、没有裁剪框的图，整张就是要用的部分
  const crop = picture.whole ? picture.crop : null
  const source = crop ? croppedPixelSize(crop) : { width: image.naturalWidth, height: image.naturalHeight }
  const scale = Math.min(1, max.width / source.width, max.height / source.height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.width * scale))
  canvas.height = Math.max(1, Math.round(source.height * scale))
  const context = canvas.getContext('2d')
  if (!context) return null
  const box = { x: 0, y: 0, width: canvas.width, height: canvas.height }
  if (crop) {
    const full = wholeImagePlacement(crop, box)
    context.translate(full.centerX, full.centerY)
    context.rotate((full.rotation * Math.PI) / 180)
    context.drawImage(image, full.x - full.centerX, full.y - full.centerY, full.width, full.height)
  } else {
    context.drawImage(image, 0, 0, box.width, box.height)
  }
  return canvas.toDataURL(SHRUNK_IMAGE_TYPE, SHRUNK_IMAGE_QUALITY)
}

/** 缩好的图；浏览器处理不了（图坏了、内存不够）就还用原来那张。 */
async function shrunk(picture: ItemPicture, max: PixelSize, shrink: NonNullable<PdfImagesLoadOptions['shrink']>): Promise<ItemPicture> {
  const href = await shrink(picture, max).catch(() => null)
  return href ? { href, whole: false, crop: picture.crop } : picture
}

/**
 * 一件商品的图要取多大：版面图上占多大就取多大；小图也从这张缩出来，所以长边不小于小图。
 * 平放的图压扁后铺满整条：宽要够，高不限（不然窄高的图按包装的高缩完，横着拉开就糊了）。
 */
function neededSize({ spec }: PdfImageSource, pxPerMm: number, flat: boolean): PixelSize {
  const scale = Math.max(pxPerMm, PDF_THUMB_SIDE / Math.max(spec.widthMm, spec.heightMm))
  return { width: spec.widthMm * scale, height: flat ? Infinity : spec.heightMm * scale }
}

/** 存储桶裁好、缩好的图的地址，大小刚好够印。 */
function processedImageUrl(url: string, image: DisplayImage, box: PixelSize): string {
  if (!image.crop) return wholeImageUrl(url, Math.ceil(Number.isFinite(box.height) ? Math.max(box.width, box.height) : box.width), image.version)
  const size = croppedPixelSize(image.crop)
  return croppedImageUrl(url, image.crop, placeInPackage(size.width, size.height, { x: 0, y: 0, ...box }).width, image.version)
}

/** 取一件商品的图：先取处理好的，不行再取原图、在页面里裁；两次共用同一个时限。外链图存储桶处理不了，直接取原图。 */
async function loadPicture(url: string, image: DisplayImage, size: PixelSize, options: PdfImagesLoadOptions): Promise<ItemPicture | null> {
  const timeoutMs = options.timeoutMs ?? PDF_IMAGE_TIMEOUT_MS
  const started = Date.now()
  if (canCropOnServer(url)) {
    const processed = processedImageUrl(url, image, size)
    const href = await loadOnePdfImage(processed, { ...options, candidatesOf: () => [processed] })
    if (href) return { href, whole: false, crop: image.crop }
  }
  const href = await loadOnePdfImage(url, { ...options, timeoutMs: timeoutMs - (Date.now() - started) })
  return href ? { href, whole: true, crop: image.crop } : null
}

/** 并发取一批商品图；没有图片地址的商品直接跳过（不算失败）。 */
export async function loadPdfImages(products: readonly PdfImageSource[], options: PdfImagesLoadOptions): Promise<PdfImageLoadResult> {
  await loadImageLastModified(products.map(currentImageUrl))
  const targets = products.flatMap((product) => {
    const image = resolveDisplayImage(product, getImageLastModified)
    return image.url ? [{ product, image, url: image.url }] : []
  })
  const images = new Map<string, ItemPicture>()
  const thumbs = new Map<string, ItemPicture>()
  const failed: string[] = []
  const shrink = options.shrink ?? shrinkOnCanvas
  let cursor = 0
  let done = 0
  const concurrency = Math.max(1, Math.min(options.concurrency ?? PDF_IMAGE_CONCURRENCY, targets.length || 1))

  const worker = async () => {
    while (cursor < targets.length) {
      const { product, image, url } = targets[cursor]
      cursor += 1
      if (options.signal?.aborted) return
      const size = neededSize(product, options.pxPerMm, options.flatCodes?.has(product.productCode) ?? false)
      const loaded = await loadPicture(url, image, size, options)
      if (loaded) {
        const picture = loaded.whole ? await shrunk(loaded, size, shrink) : loaded
        images.set(product.productCode, picture)
        thumbs.set(product.productCode, await shrunk(picture, { width: PDF_THUMB_SIDE, height: PDF_THUMB_SIDE }, shrink))
      } else failed.push(product.productCode)
      done += 1
      options.onProgress?.(done, targets.length)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return { images, thumbs, failed }
}
