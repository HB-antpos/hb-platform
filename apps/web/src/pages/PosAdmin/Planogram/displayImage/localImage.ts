/**
 * 从电脑里选的陈列专用图：先在浏览器里摆正、缩成预览，用来画框；点确认时才上传原文件，取消不会在存储桶里留下没人用的图。
 */

import { ImageLoadError, readPixels, type AnalysisImage } from './imagePixels'

/** 与后端 PlanogramDisplayImageService 接受的格式和大小一致。 */
export const DISPLAY_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const DISPLAY_IMAGE_MAX_BYTES = 8 * 1024 * 1024

export interface LocalImage {
  file: File
  /** 预览图的本地地址；不用了要 URL.revokeObjectURL。 */
  previewUrl: string
  image: AnalysisImage
}

export function checkDisplayImageFile(file: Pick<File, 'type' | 'size'>): 'type' | 'size' | null {
  if (!DISPLAY_IMAGE_TYPES.includes(file.type)) return 'type'
  return file.size > DISPLAY_IMAGE_MAX_BYTES ? 'size' : null
}

/** 打不开时抛 ImageLoadError。手机照片在解码时就按方向信息摆正，和存储桶处理后的结果一致。 */
export async function openLocalImage(file: File, previewSide: number): Promise<LocalImage> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new ImageLoadError('failed')
  })
  try {
    const { width, height } = bitmap
    const scale = Math.min(1, previewSide / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92))
    if (!blob) throw new ImageLoadError('failed')
    return { file, previewUrl: URL.createObjectURL(blob), image: { pixels: readPixels(bitmap), naturalWidth: width, naturalHeight: height } }
  } finally {
    bitmap.close()
  }
}
