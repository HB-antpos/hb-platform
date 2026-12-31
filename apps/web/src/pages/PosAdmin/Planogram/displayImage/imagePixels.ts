/**
 * 在浏览器里取图片的像素和原始尺寸，给系统建议框和自动贴边用。
 * 两个图片桶都允许跨域读取，所以不用后端代理；只读一张长边 240 像素的小图，不下载几 MB 的原图。
 */

import { canCropOnServer } from './displayImage'
import { ANALYSIS_SIDE, type PixelImage } from './imageAnalysis'

export interface AnalysisImage {
  /** 读不到像素时为 null（外链网站不允许跨域）：图能显示，只是给不了建议框。 */
  pixels: PixelImage | null
  /** 摆正之后的像素宽高。 */
  naturalWidth: number
  naturalHeight: number
}

/** missing 图片不存在 / failed 打不开或者不是图片。 */
export class ImageLoadError extends Error {
  readonly reason: 'missing' | 'failed'

  constructor(reason: 'missing' | 'failed') {
    super(`Image ${reason}`)
    this.name = 'ImageLoadError'
    this.reason = reason
  }
}

/** 存储桶报的宽高是没摆正之前的；小图已经摆正，横竖对不上就说明手机是横着存、竖着看的，要对调。 */
export function uprightSize(stored: { width: number; height: number }, thumbnail: { width: number; height: number }): { width: number; height: number } {
  const storedWide = stored.width > stored.height
  const storedTall = stored.width < stored.height
  const thumbWide = thumbnail.width > thumbnail.height
  const thumbTall = thumbnail.width < thumbnail.height
  return (storedWide && thumbTall) || (storedTall && thumbWide) ? { width: stored.height, height: stored.width } : stored
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url)
  if (!response.ok) throw new ImageLoadError(response.status === 404 ? 'missing' : 'failed')
  return response
}

async function fetchBitmap(url: string): Promise<ImageBitmap> {
  const blob = await (await fetchOk(url)).blob()
  return createImageBitmap(blob).catch(() => {
    throw new ImageLoadError('failed')
  })
}

/** 垫白底画到画布上再读像素：透明背景的图不垫的话会读成黑色。 */
export function readPixels(bitmap: ImageBitmap): PixelImage {
  const scale = Math.min(1, ANALYSIS_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new ImageLoadError('failed')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return { width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data }
}

/** 读完就释放位图：原图解码后有几十 MB，不能等垃圾回收。 */
function analyzeBitmap(bitmap: ImageBitmap, size: { width: number; height: number } = bitmap): AnalysisImage {
  const { width, height } = size
  const pixels = readPixels(bitmap)
  bitmap.close()
  return { pixels, naturalWidth: width, naturalHeight: height }
}

function measure(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => (image.naturalWidth > 0 ? resolve({ width: image.naturalWidth, height: image.naturalHeight }) : reject(new ImageLoadError('failed')))
    image.onerror = () => reject(new ImageLoadError('failed'))
    image.src = url
  })
}

async function load(url: string, version: string | null | undefined): Promise<AnalysisImage> {
  if (!canCropOnServer(url)) {
    try {
      return analyzeBitmap(await fetchBitmap(url))
    } catch {
      const { width, height } = await measure(url)
      return { pixels: null, naturalWidth: width, naturalHeight: height }
    }
  }
  // 版本号一定要带：处理过的图浏览器会缓存 30 天，同名覆盖后不带就会照着旧图画框
  const suffix = version ? `&v=${encodeURIComponent(version)}` : ''
  const [info, bitmap] = await Promise.all([
    fetchOk(`${url}?imageInfo${suffix}`).then((response) => response.json() as Promise<{ width?: unknown; height?: unknown }>),
    fetchBitmap(`${url}?imageMogr2/thumbnail/${ANALYSIS_SIDE}x${ANALYSIS_SIDE}/format/png${suffix}`),
  ])
  const stored = { width: Number(info.width), height: Number(info.height) }
  if (!(stored.width > 0) || !(stored.height > 0)) throw new ImageLoadError('failed')
  return analyzeBitmap(bitmap, uprightSize(stored, bitmap))
}

/** 连不上的地址浏览器要等一两分钟才报错，这期间没法给商品换图，还占着识别的名额；等这么久没结果就按打不开处理。 */
const LOAD_TIMEOUT_MS = 20_000

function withTimeout(loading: Promise<AnalysisImage>): Promise<AnalysisImage> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ImageLoadError('failed')), LOAD_TIMEOUT_MS)
  })
  return Promise.race([loading, timeout]).finally(() => clearTimeout(timer))
}

/** 最多留这么多张的像素（一张约 230 KB）：翻回上一页、打开弹窗、套用同系列时不用重新取。 */
const CACHE_LIMIT = 80
const cache = new Map<string, Promise<AnalysisImage>>()

/** 取一张图的像素和尺寸；打不开时抛 ImageLoadError。 */
export function loadAnalysisImage(url: string, version: string | null | undefined): Promise<AnalysisImage> {
  const key = `${url}|${version ?? ''}`
  const cached = cache.get(key)
  const result = cached ?? withTimeout(load(url, version))
  // 重新插到最后：Map 按插入顺序遍历，最前面的就是最久没用的
  cache.delete(key)
  cache.set(key, result)
  if (!cached) {
    // 失败的不留，下次打开还能再试
    result.catch(() => cache.delete(key))
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
  }
  return result
}
