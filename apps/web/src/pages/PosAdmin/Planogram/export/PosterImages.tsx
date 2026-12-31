import { useMemo } from 'react'
import { PRINT_FONT_FAMILY, type ItemView } from '../Designer/BoardCanvas'
import { wrapLabel } from '../Designer/designerLogic'
import type { ItemPicture } from '../displayImage/displayImage'
import { formatNumber } from '../planogramLogic'
import { closeupSize, CloseupSvg, printViews } from './CloseupBoard'
import { bayWindows, itemExtents, type CloseupWindow } from './closeupLayout'
import { buildHeaderInfo, makePdfText, type PdfModel, type PdfOptions, type PdfText, type PdfTranslate } from './sheetLogic'

/**
 * 高清成品图：每节一张图片，发到门店群里用手机放大看。
 * 画法和 PDF 的放大图是同一套，只是不分页、不标序号和孔位号，标题写在图里（图片转发以后还看得出是哪份方案、哪个版本）。
 * 整张图就是一个 <svg>，直接画到 canvas 上存成图片，不用整页截图，所以能比 PDF 更清楚。
 */

/** 图里 1 mm 画多少逻辑像素：和 A3 放大图差不多，价签、名称的字和商品的大小比例也就差不多。 */
const POSTER_SCALE = 0.9
/** 出图时再放大的倍数：一节 1.2 米宽约 2200 像素，手机上放大还能看清价签。 */
export const POSTER_PIXEL_RATIO = 2
/** 成品图里 1 mm 实际有多少像素：取商品图时按它取。 */
export const POSTER_PX_PER_MM = POSTER_SCALE * POSTER_PIXEL_RATIO

export const POSTER_CLASS = 'planogram-poster'

const PADDING = 20
/** 只摆了一两件商品时图很窄，标题会折成很多行：至少留这么宽。 */
const MIN_BOARD_WIDTH = 600
const TITLE_FONT = 22
const TITLE_LINE = 29
const META_FONT = 13
const META_LINE = 20

interface PosterSvgProps {
  model: PdfModel
  options: PdfOptions
  views: readonly ItemView[]
  window: CloseupWindow
  images: ReadonlyMap<string, ItemPicture>
  text: PdfText
}

function PosterSvg({ model, options, views, window: view, images, text }: PosterSvgProps) {
  if (!model.ctx) return null
  const board = closeupSize(view, POSTER_SCALE, false)
  const content = Math.max(MIN_BOARD_WIDTH, board.width)
  const info = buildHeaderInfo(model, text)
  // 图片没有自动折行，要在这里折好
  const title = wrapLabel(info.title, content, TITLE_FONT, 3)
  const bayLabel = (bay: number) => text.joined('planogram.pdf.closeup.bay', { bay })
  const meta = [bayLabel(view.bayFrom), info.shelf, info.version].flatMap((line) => wrapLabel(line, content, META_FONT, 2))
  const boardTop = PADDING + title.length * TITLE_LINE + meta.length * META_LINE + 8
  const width = content + 2 * PADDING
  const height = boardTop + board.height + PADDING
  return (
    <svg className={POSTER_CLASS} data-bay={view.bayFrom} width={width} height={height} viewBox={`0 0 ${width} ${height}`} xmlns="http://www.w3.org/2000/svg" fontFamily={PRINT_FONT_FAMILY}>
      <rect width={width} height={height} fill="#fff" />
      {title.map((line, index) => (
        <text key={`t${index}`} x={PADDING} y={PADDING + index * TITLE_LINE + 21} fontSize={TITLE_FONT} fontWeight={700} fill="#1f1f1f">{line}</text>
      ))}
      {meta.map((line, index) => (
        <text key={`m${index}`} x={PADDING} y={PADDING + title.length * TITLE_LINE + index * META_LINE + 14} fontSize={META_FONT} fontWeight={index === 0 ? 700 : 400} fill={index === 0 ? '#1f1f1f' : '#444'}>{line}</text>
      ))}
      <g transform={`translate(${PADDING + (content - board.width) / 2} ${boardTop})`}>
        <CloseupSvg
          ctx={model.ctx}
          views={views}
          window={view}
          scale={POSTER_SCALE}
          numbers={null}
          prices={options.prices}
          rowLabel={null}
          images={images}
          lang={options.lang}
          baseLabel={text.joined('planogram.pdf.base', { depth: formatNumber(model.source.snapshot.shelfModel.baseDepthMm) })}
          bayLabel={bayLabel}
        />
      </g>
    </svg>
  )
}

/** 整份方案的成品图：有商品的每一节一张。 */
export default function PosterImages({ model, options, images, translate }: { model: PdfModel; options: PdfOptions; images: ReadonlyMap<string, ItemPicture>; translate: PdfTranslate }) {
  const text = useMemo(() => makePdfText(options.lang, translate), [options.lang, translate])
  const views = useMemo(() => printViews(model, options.lang), [model, options.lang])
  const windows = useMemo(() => bayWindows(itemExtents(views), model.source.snapshot.shelfModel), [model, views])
  return (
    <>
      {windows.map((view) => <PosterSvg key={view.bayFrom} model={model} options={options} views={views} window={view} images={images} text={text} />)}
    </>
  )
}
