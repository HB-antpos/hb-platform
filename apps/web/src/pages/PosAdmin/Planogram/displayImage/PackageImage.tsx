import type { SVGProps } from 'react'
import { croppedPixelSize, placeInPackage, wholeImagePlacement, type ImageCrop, type PlacedRect } from './displayImage'

interface PackageImageProps extends Omit<SVGProps<SVGImageElement>, 'crop' | 'x' | 'y' | 'width' | 'height' | 'href'> {
  href: string
  /** href 是整张图，要在这里裁；false = 存储桶已经裁好。见 cropImageSource。 */
  whole: boolean
  crop: ImageCrop
  /** 包装框的位置，单位跟着外层坐标系。 */
  box: PlacedRect
}

/** 把裁剪后的商品画进包装框（SVG 片段）：等比、靠上、左右居中。画布、全屏、PDF、校对页都用它，效果才会一致。 */
export default function PackageImage({ href, whole, crop, box, ...imageProps }: PackageImageProps) {
  const size = croppedPixelSize(crop)
  const placed = placeInPackage(size.width, size.height, box)
  if (!whole) return <image {...imageProps} href={href} x={placed.x} y={placed.y} width={placed.width} height={placed.height} preserveAspectRatio="none" />
  const full = wholeImagePlacement(crop, placed)
  return (
    <svg x={placed.x} y={placed.y} width={placed.width} height={placed.height} viewBox={`${placed.x} ${placed.y} ${placed.width} ${placed.height}`} overflow="hidden">
      <image
        {...imageProps}
        href={href}
        x={full.x}
        y={full.y}
        width={full.width}
        height={full.height}
        preserveAspectRatio="none"
        transform={full.rotation ? `rotate(${full.rotation} ${full.centerX} ${full.centerY})` : undefined}
      />
    </svg>
  )
}
