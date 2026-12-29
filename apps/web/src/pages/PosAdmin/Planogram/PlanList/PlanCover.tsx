import { useState, type CSSProperties } from 'react'
import type { PlanogramCoverDto, PlanogramCoverItemDto } from '../../../../types/planogram'
import {
  cropImageSource,
  croppedPixelSize,
  placeInPackage,
  resolveDisplayImage,
  wholeImagePlacement,
  wholeImageUrl,
  type PlacedRect,
} from '../displayImage/displayImage'
import { getImageLastModified } from '../displayImage/imageLastModified'

/** 缩略图宽多少像素；高由样式定，两者的比例和后端取的那一块一致（3:2）。 */
const COVER_WIDTH = 96
/** 没校对过的图取多大（长边，像素）：和 PDF 清单里的小图同一档，能共用浏览器缓存。 */
const WHOLE_IMAGE_SIDE = 160

const at = (rect: PlacedRect): CSSProperties => ({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })

function CoverItem({ item, scale }: { item: PlanogramCoverItemDto; scale: number }) {
  const [failed, setFailed] = useState(false)
  const box: PlacedRect = { x: item.x * scale, y: item.y * scale, width: item.width * scale, height: item.height * scale }
  // 只用已经查到的修改时间，不为缩略图再去问一遍存储桶；图换过、框过期的，打开方案就会按没校对显示
  const image = resolveDisplayImage({ productImage: item.productImage, spec: item }, getImageLastModified)
  if (!image.url || failed) return <span className="planogram-plan-cover-blank" style={at(box)} />
  // 滚到才加载：一页最多 100 个方案，外链图又只能整张取
  const common = { alt: '', loading: 'lazy', decoding: 'async', onError: () => setFailed(true) } as const
  if (!image.crop) return <img {...common} className={item.flat ? undefined : 'is-whole'} src={wholeImageUrl(image.url, WHOLE_IMAGE_SIDE, image.version)} style={at(box)} />
  const size = croppedPixelSize(image.crop)
  // 平放的商品从正面看只有一条：图先按原来的比例铺满宽，再整个压扁到那么高，和画布上一样（PackageImage 的 stretch）
  const placed = item.flat ? { ...box, height: (box.width * size.height) / size.width } : placeInPackage(size.width, size.height, box)
  const style: CSSProperties = item.flat ? { ...at(placed), transform: `scaleY(${box.height / placed.height})`, transformOrigin: '0 0' } : at(placed)
  const source = cropImageSource(image.url, image.crop, placed.width * (window.devicePixelRatio || 1), image.version)
  if (!source.whole) return <img {...common} src={source.href} style={style} />
  // 拿到的是整张图：挪到裁剪框正好对准商品的位置，多出来的由外层裁掉
  const full = wholeImagePlacement(image.crop, placed)
  return (
    <span className="planogram-plan-cover-crop" style={style}>
      <img
        {...common}
        src={source.href}
        style={{
          ...at({ x: full.x - placed.x, y: full.y - placed.y, width: full.width, height: full.height }),
          transform: full.rotation ? `rotate(${full.rotation}deg)` : undefined,
          transformOrigin: `${full.centerX - full.x}px ${full.centerY - full.y}px`,
        }}
      />
    </span>
  )
}

/** 方案列表的缩略图：货架上商品最密的一块。没有内容的方案留一个空框，名称才对得齐。 */
export default function PlanCover({ cover }: { cover: PlanogramCoverDto | null | undefined }) {
  const scale = cover ? COVER_WIDTH / cover.widthMm : 0
  return (
    <span className="planogram-plan-cover" aria-hidden="true">
      {cover?.items.map((item, index) => <CoverItem key={index} item={item} scale={scale} />)}
    </span>
  )
}
