import { useId, type ReactNode } from 'react'
import type { ImageCrop, PlacedRect } from './displayImage'
import PackageImage from './PackageImage'

export type FrameTone = 'confirmed' | 'confident' | 'unsure' | 'reference'

interface SourceFigureProps {
  href: string
  /** 边长（像素）；整张图等比放进这个正方形。 */
  side: number
  crop?: ImageCrop | null
  tone?: FrameTone
  ariaLabel: string
  onError?: () => void
}

/** 整张原图，上面画出裁剪框。 */
export function SourceFigure({ href, side, crop, tone = 'confirmed', ariaLabel, onError }: SourceFigureProps) {
  // 有框就知道图片的像素比例，框才能画在准确的位置上；没有框时交给浏览器居中
  const scale = crop ? Math.min(side / crop.naturalWidth, side / crop.naturalHeight) : 1
  const picture: PlacedRect = crop
    ? { x: (side - crop.naturalWidth * scale) / 2, y: (side - crop.naturalHeight * scale) / 2, width: crop.naturalWidth * scale, height: crop.naturalHeight * scale }
    : { x: 0, y: 0, width: side, height: side }
  return (
    <svg className="planogram-image-source" width={side} height={side} viewBox={`0 0 ${side} ${side}`} role="img" aria-label={ariaLabel}>
      <image href={href} {...picture} preserveAspectRatio={crop ? 'none' : 'xMidYMid meet'} onError={onError} />
      {crop ? (
        <rect
          className={`planogram-image-frame is-${tone}`}
          x={picture.x + crop.x * picture.width}
          y={picture.y + crop.y * picture.height}
          width={crop.width * picture.width}
          height={crop.height * picture.height}
        />
      ) : null}
    </svg>
  )
}

interface PackageFigureProps {
  widthMm: number
  heightMm: number
  maxWidth: number
  maxHeight: number
  /** 没有就只画包装框。 */
  picture?: { href: string; whole: boolean; crop: ImageCrop } | null
  problem?: boolean
  ariaLabel: string
  /** 盖在框上的文字或标签。 */
  children?: ReactNode
}

/** 虚线包装框，里面是裁剪后的商品：货架上就是这个样子。 */
export function PackageFigure({ widthMm, heightMm, maxWidth, maxHeight, picture, problem = false, ariaLabel, children }: PackageFigureProps) {
  const scale = Math.min((maxWidth - 2) / widthMm, (maxHeight - 2) / heightMm)
  const box: PlacedRect = { x: 1, y: 1, width: widthMm * scale, height: heightMm * scale }
  return (
    <div className="planogram-image-package">
      <svg width={box.width + 2} height={box.height + 2} role="img" aria-label={ariaLabel}>
        {picture ? <PackageImage {...picture} box={box} /> : null}
        <rect className={`planogram-image-package-frame${problem ? ' is-problem' : ''}`} {...box} />
      </svg>
      {children}
    </div>
  )
}

const HOLE_PITCH_MM = 25
/** 挂上之后商品上沿在孔下面多少毫米；价签挡在中间。 */
const PACKAGE_BELOW_HOLE_MM = 40
const TAG_MM = { width: 50, height: 26 }

interface ShelfFigureProps {
  widthMm: number
  heightMm: number
  price: number
  /** 图的大小（像素）；商品大时整体缩小，价签和孔位跟着缩，看得出比例。 */
  width: number
  height: number
  picture: { href: string; whole: boolean; crop: ImageCrop } | null
  ariaLabel: string
}

/** 放到货架上的效果：孔位、价签、包装框和裁剪后的商品按同一个比例画。 */
export function ShelfFigure({ widthMm, heightMm, price, width, height, picture, ariaLabel }: ShelfFigureProps) {
  const patternId = useId()
  const holeY = 18
  const scale = Math.min(2.2, (width - 24) / Math.max(widthMm, TAG_MM.width), (height - holeY - 14) / (PACKAGE_BELOW_HOLE_MM + heightMm))
  const pitch = HOLE_PITCH_MM * scale
  const center = width / 2
  const box: PlacedRect = { x: center - (widthMm * scale) / 2, y: holeY + PACKAGE_BELOW_HOLE_MM * scale, width: widthMm * scale, height: heightMm * scale }
  const tag = { width: TAG_MM.width * scale, height: TAG_MM.height * scale }
  return (
    <svg className="planogram-image-shelf" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
      <defs>
        <pattern id={patternId} width={pitch} height={pitch} x={center} y={holeY - pitch / 2} patternUnits="userSpaceOnUse">
          <circle className="planogram-image-hole" cx={pitch / 2} cy={pitch / 2} r={1.4 * scale} />
        </pattern>
      </defs>
      <rect width={width} height={height} fill={`url(#${patternId})`} />
      <circle className="planogram-image-hook" cx={center - pitch / 2} cy={holeY} r={2 * scale} />
      <circle className="planogram-image-hook" cx={center + pitch / 2} cy={holeY} r={2 * scale} />
      {picture ? <PackageImage {...picture} box={box} /> : null}
      <rect className="planogram-image-shelf-frame" {...box} />
      <rect className="planogram-image-tag" x={center - tag.width / 2} y={box.y - tag.height} width={tag.width} height={tag.height} rx={2 * scale} />
      <text className="planogram-image-price" x={center} y={box.y - tag.height / 2} fontSize={tag.height * 0.5}>{`$${price.toFixed(2)}`}</text>
    </svg>
  )
}
