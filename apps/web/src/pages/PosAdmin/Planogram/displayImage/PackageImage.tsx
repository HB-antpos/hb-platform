import type { SVGProps } from 'react'
import { croppedPixelSize, placeInPackage, wholeImagePlacement, type ImageCrop, type PlacedRect } from './displayImage'

interface PackageImageProps extends Omit<SVGProps<SVGImageElement>, 'crop' | 'x' | 'y' | 'width' | 'height' | 'href'> {
  href: string
  /** href 是整张图，要在这里裁；false = 存储桶已经裁好。见 cropImageSource。 */
  whole: boolean
  crop: ImageCrop
  /** 包装框的位置，单位跟着外层坐标系。 */
  box: PlacedRect
  /**
   * 平放的商品：不按比例，把商品正面压扁铺满整个框。
   * 从正前方看平放的商品，看到的就是被压扁的一面（片材架上一层一个颜色）；等比缩进去只剩一个看不清的小点。
   */
  stretch?: boolean
}

/** 把裁剪后的商品画进包装框（SVG 片段）：等比、靠上、左右居中（平放的压扁铺满）。画布、全屏、PDF、校对页都用它，效果才会一致。 */
export default function PackageImage({ href, whole, crop, box, stretch = false, ...imageProps }: PackageImageProps) {
  const size = croppedPixelSize(crop)
  if (stretch) {
    if (!whole) return <image {...imageProps} href={href} x={box.x} y={box.y} width={box.width} height={box.height} preserveAspectRatio="none" />
    // 页面里裁剪：内层坐标系就是「裁剪并旋转之后的像素」，整张图等比摆好；压扁交给这层 svg 的 preserveAspectRatio="none"
    const inner = wholeImagePlacement(crop, { x: 0, y: 0, width: size.width, height: size.height })
    return (
      <svg x={box.x} y={box.y} width={box.width} height={box.height} viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" overflow="hidden">
        <image
          {...imageProps}
          href={href}
          x={inner.x}
          y={inner.y}
          width={inner.width}
          height={inner.height}
          preserveAspectRatio="none"
          transform={inner.rotation ? `rotate(${inner.rotation} ${inner.centerX} ${inner.centerY})` : undefined}
        />
      </svg>
    )
  }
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
