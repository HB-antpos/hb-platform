import { useState, type ReactNode } from 'react'
import { cropImageSource, croppedPixelSize, placeInPackage, type DisplayImage, type PlacedRect } from '../displayImage/displayImage'
import PackageImage from '../displayImage/PackageImage'

interface CroppedThumbProps {
  image: DisplayImage | undefined
  maxWidth: number
  maxHeight: number
  /** 大图到之前先垫着的小图宽度（像素）：取画布上用过的那一档，多半已经下载过，立刻看得到。 */
  previewWidth?: number
  /** 没校对过、或者图加载失败时显示的内容。 */
  fallback: ReactNode
}

/** 校对过的商品图：只有裁剪框里的部分，等比放到最大。 */
export default function CroppedThumb({ image, maxWidth, maxHeight, previewWidth, fallback }: CroppedThumbProps) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!image?.url || !image.crop) return fallback
  const { url, crop, version } = image
  const size = croppedPixelSize(crop)
  const { width, height } = placeInPackage(size.width, size.height, { x: 0, y: 0, width: maxWidth, height: maxHeight })
  const box: PlacedRect = { x: 0, y: 0, width, height }
  const source = cropImageSource(url, crop, width * (window.devicePixelRatio || 1), version)
  if (failed === source.href) return fallback
  return (
    <svg className="planogram-designer-cropped" width={width} height={height} aria-hidden="true">
      {previewWidth ? <PackageImage {...cropImageSource(url, crop, previewWidth, version)} crop={crop} box={box} /> : null}
      <PackageImage {...source} crop={crop} box={box} onError={() => setFailed(source.href)} />
    </svg>
  )
}
